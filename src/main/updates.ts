/**
 * Main-process app update coordinator: checks GitHub Releases on demand or on an
 * opt-in schedule, streams and SHA-256-verifies the DMG, stages it beside the
 * running `.app` bundle, and launches the post-quit swap helper on `will-quit`.
 *
 * Opt-in by default: `automatic` in `~/.piframe/updates.json` is `false` until
 * explicitly enabled in Settings -> Updates. While off, piframe never contacts
 * GitHub on its own.
 */
import { app, net, powerMonitor } from 'electron'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import type { Readable } from 'node:stream'
import type { AppUpdateInfo, AppUpdateStatus } from '../shared/types'
import {
  allowedUpdateUrl,
  CHECK_INTERVAL_MS,
  checkDue,
  installTarget,
  installTargetMessage,
  isLoopbackHost,
  isNewer,
  notWritable,
  type InstallTarget
} from '../shared/updates/policy'
import {
  DOWNLOAD_PAGE,
  releaseFeedUrl,
  selectRelease,
  type Release
} from '../shared/updates/release'
import {
  backupPathFor,
  bundleIdentity,
  canReplace,
  helperArgs,
  stageUpdate,
  UpdateInstallError,
  writeHelper,
  type BundleIdentity,
  type HelperResult
} from './update-install'
import { resolvePiframeHomeDir } from './project/piframe-store'

const FEED_TIMEOUT_MS = 15_000
const FEED_MAX_BYTES = 1024 * 1024
/** A download may take as long as needed, but must not stall silently. */
const DOWNLOAD_IDLE_MS = 60_000
const MAX_REDIRECTS = 3
/** Delay before the first automatic check so startup settles first. */
const FIRST_CHECK_MS = 60_000
const PROGRESS_EVERY_MS = 250

export interface SpawnHelperOptions {
  pid: number
  target: string
  staged: string
  result: string
  relaunch: boolean
  version: string
}

export interface AppUpdaterDeps {
  getCurrentVersion: () => string
  getExePath: () => string
  isPackaged: () => boolean
  isDev: () => boolean
  getPiframeHomeDir: () => string
  getEnv?: () => NodeJS.ProcessEnv
  fetchFeed?: (feed: URL | null) => Promise<{ status: number; body: unknown }>
  downloadAsset?: (
    found: Release,
    file: string,
    onProgress: (received: number, total: number) => void,
    loopback: boolean
  ) => Promise<void>
  bundleIdentity?: (bundle: string) => Promise<BundleIdentity>
  stageUpdate?: (dmg: string, target: string, expect: BundleIdentity) => Promise<string>
  canReplace?: (bundle: string) => boolean
  spawnHelper?: (script: string, options: SpawnHelperOptions) => void
  quit: () => void
  whyNotNow?: () => Promise<string | null>
  onResume?: (listener: () => void) => () => void
  now?: () => number
}

export interface AppUpdater {
  getInfo: () => AppUpdateInfo
  check: (manual: boolean) => Promise<AppUpdateInfo>
  setAutomatic: (on: boolean) => AppUpdateInfo
  install: () => Promise<AppUpdateInfo>
  start: () => void
  runPendingInstall: () => void
  dispose: () => void
  onChanged: (listener: (info: AppUpdateInfo) => void) => () => void
}

export interface UpdateHttpResponse {
  statusCode: number
  on(event: 'data', listener: (chunk: Buffer) => void): unknown
  on(event: 'end', listener: () => void): unknown
  on(event: 'aborted', listener: () => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  pause?: () => void
  resume?: () => void
}

export interface UpdateHttpRequest {
  setHeader(name: string, value: string): void
  followRedirect(): void
  abort(): void
  end(): void
  on(
    event: 'redirect',
    listener: (statusCode: number, method: string, redirectUrl: string) => void
  ): unknown
  on(event: 'response', listener: (response: UpdateHttpResponse) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'abort', listener: () => void): unknown
}

export interface UpdateHttpOptions {
  createRequest?: (options: {
    url: string
    method: 'GET'
    redirect: 'manual'
    credentials: 'omit'
    referrerPolicy: 'no-referrer'
    cache: 'no-store'
  }) => UpdateHttpRequest
}

interface Hop {
  url: string
  loopback: boolean
}

function openRequest(
  start: Hop,
  accept: string,
  userAgent: string,
  onAbort: (abort: () => void) => void,
  httpOptions: UpdateHttpOptions = {}
): Promise<UpdateHttpResponse> {
  return new Promise((resolve, reject) => {
    if (!allowedUpdateUrl(start.url, { loopback: start.loopback })) {
      reject(new Error('That address is not one updates come from.'))
      return
    }
    let hops = 0
    const makeRequest =
      httpOptions.createRequest ??
      ((opts) => net.request(opts) as unknown as UpdateHttpRequest)
    const request = makeRequest({
      url: start.url,
      method: 'GET',
      redirect: 'manual',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store'
    })
    onAbort(() => request.abort())
    request.setHeader('Accept', accept)
    request.setHeader('User-Agent', userAgent)
    request.on('redirect', (_status, _method, location) => {
      if (++hops > MAX_REDIRECTS || !allowedUpdateUrl(location, { loopback: start.loopback })) {
        reject(new Error('The download was redirected somewhere updates do not come from.'))
        request.abort()
        return
      }
      request.followRedirect()
    })
    request.on('response', resolve)
    request.on('error', reject)
    request.on('abort', () => reject(new Error('The request was stopped.')))
    request.end()
  })
}

export async function fetchReleaseFeed(
  feed: URL | null,
  version: string,
  httpOptions: UpdateHttpOptions = {}
): Promise<{ status: number; body: unknown }> {
  let abort = (): void => {}
  const timeout = setTimeout(() => abort(), FEED_TIMEOUT_MS)
  try {
    const response = await openRequest(
      { url: feed ? feed.toString() : releaseFeedUrl(), loopback: Boolean(feed) },
      'application/vnd.github+json',
      `piframe/${version} (macOS)`,
      (fn) => {
        abort = fn
      },
      httpOptions
    )
    if (response.statusCode !== 200) {
      abort()
      return { status: response.statusCode, body: null }
    }
    const chunks: Buffer[] = []
    let size = 0
    await new Promise<void>((resolve, reject) => {
      response.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > FEED_MAX_BYTES) {
          abort()
          reject(new Error('The release feed was too large.'))
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => resolve())
      response.on('aborted', () => reject(new Error('The request was stopped.')))
      response.on('error', reject)
    })
    try {
      return { status: 200, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }
    } catch {
      return { status: 200, body: null }
    }
  } finally {
    clearTimeout(timeout)
  }
}

export async function downloadReleaseAsset(
  found: Release,
  file: string,
  version: string,
  onProgress: (received: number, total: number) => void,
  loopback: boolean,
  httpOptions: UpdateHttpOptions = {}
): Promise<void> {
  const part = `${file}.part`
  rmSync(part, { force: true })
  let abort = (): void => {}
  let idle: ReturnType<typeof setTimeout> | undefined
  const stall = (): void => {
    clearTimeout(idle)
    idle = setTimeout(() => abort(), DOWNLOAD_IDLE_MS)
  }
  stall()
  try {
    const response = await openRequest(
      { url: found.asset.url, loopback },
      'application/octet-stream',
      `piframe/${version} (macOS)`,
      (fn) => {
        abort = fn
      },
      httpOptions
    )
    if (response.statusCode !== 200) {
      abort()
      throw new Error(`GitHub answered ${response.statusCode}.`)
    }
    const hash = createHash('sha256')
    const out = createWriteStream(part)
    const stream = response as unknown as Readable
    let received = 0
    let reported = 0
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const fail = (error: Error): void => {
        if (settled) return
        settled = true
        abort()
        out.destroy()
        reject(error)
      }
      response.on('data', (chunk: Buffer) => {
        if (settled) return
        stall()
        received += chunk.length
        if (received > found.asset.size) {
          fail(new Error('The download is larger than the release says.'))
          return
        }
        hash.update(chunk)
        if (!out.write(chunk)) {
          stream.pause?.()
          out.once('drain', () => stream.resume?.())
        }
        const now = Date.now()
        if (now - reported >= PROGRESS_EVERY_MS) {
          reported = now
          onProgress(received, found.asset.size)
        }
      })
      response.on('end', () => {
        if (settled) return
        settled = true
        out.end(() => resolve())
      })
      response.on('aborted', () => fail(new Error('The download was stopped.')))
      response.on('error', fail)
      out.on('error', fail)
    })
    if (received !== found.asset.size) {
      throw new Error('The download stopped before it was complete.')
    }
    if (hash.digest('hex') !== found.asset.sha256) {
      throw new Error('The download does not match the release it came from.')
    }
    renameSync(part, file)
  } finally {
    clearTimeout(idle)
    rmSync(part, { force: true })
  }
}

function defaultSpawnHelper(script: string, options: SpawnHelperOptions): void {
  const child = spawn('/bin/sh', helperArgs(script, options), {
    detached: true,
    stdio: 'ignore'
  })
  child.unref()
}

export function createAppUpdater(deps: AppUpdaterDeps): AppUpdater {
  const getEnv = deps.getEnv ?? (() => process.env)
  const nowFn = deps.now ?? (() => Date.now())
  const canReplaceFn = deps.canReplace ?? canReplace
  const bundleIdentityFn = deps.bundleIdentity ?? bundleIdentity
  const stageUpdateFn = deps.stageUpdate ?? stageUpdate
  const spawnHelperFn = deps.spawnHelper ?? defaultSpawnHelper
  const whyNotNowFn = deps.whyNotNow ?? (async () => null)

  const listeners = new Set<(info: AppUpdateInfo) => void>()

  let automatic = false
  let status: AppUpdateStatus = { state: 'idle' }
  let checkedAt: number | null = null
  let release: Release | null = null
  let pending: { target: string; staged: string; version: string; relaunch: boolean } | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight: Promise<unknown> | null = null
  let started = false
  let unsubResume: (() => void) | null = null

  function settingsFile(): string {
    return join(deps.getPiframeHomeDir(), 'updates.json')
  }

  function updatesDir(): string {
    return join(deps.getPiframeHomeDir(), 'updates')
  }

  function testFeed(): URL | null {
    const raw = getEnv()['PIFRAME_UPDATE_FEED']
    if (!raw) return null
    try {
      const url = new URL(raw)
      return (url.protocol === 'http:' || url.protocol === 'https:') &&
        isLoopbackHost(url.hostname)
        ? url
        : null
    } catch {
      return null
    }
  }

  function updatesAllowed(): boolean {
    return (!deps.isDev() && deps.isPackaged()) || testFeed() !== null
  }

  function getInfo(): AppUpdateInfo {
    return {
      status,
      automatic,
      currentVersion: deps.getCurrentVersion(),
      checkedAt,
      downloadUrl: DOWNLOAD_PAGE
    }
  }

  function emitChanged(): void {
    const snapshot = getInfo()
    for (const listener of listeners) {
      try {
        listener(snapshot)
      } catch {
        // Isolate subscriber errors.
      }
    }
  }

  function setStatus(next: AppUpdateStatus): void {
    status = next
    emitChanged()
  }

  function readSettings(): boolean {
    try {
      const parsed = JSON.parse(readFileSync(settingsFile(), 'utf8')) as { automatic?: unknown }
      return parsed.automatic === true
    } catch {
      return false
    }
  }

  function writeSettings(on: boolean): void {
    const file = settingsFile()
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify({ automatic: on }, null, 2))
    renameSync(tmp, file)
  }

  function target(): InstallTarget {
    const found = installTarget(deps.getExePath(), deps.isPackaged())
    if (!found.ok) return found
    return canReplaceFn(found.bundle) ? found : { ok: false, reason: notWritable(found.bundle) }
  }

  function schedule(delay: number): void {
    if (timer) clearTimeout(timer)
    timer = null
    if (!automatic || !updatesAllowed()) return
    timer = setTimeout(() => void check(false), delay)
    timer.unref?.()
  }

  function availableStatus(found: Release): AppUpdateStatus {
    const where = target()
    return {
      state: 'available',
      version: found.version,
      size: found.asset.size,
      notesUrl: found.notesUrl,
      installable: where.ok,
      ...(where.ok ? {} : { reason: installTargetMessage(where.reason) })
    }
  }

  async function check(manual: boolean): Promise<AppUpdateInfo> {
    if (!updatesAllowed()) return getInfo()
    if (inFlight || ['downloading', 'verifying', 'ready'].includes(status.state)) {
      return getInfo()
    }
    const quiet: AppUpdateStatus =
      status.state === 'checking' || status.state === 'error' ? { state: 'idle' } : status
    setStatus({ state: 'checking' })
    const feed = testFeed()
    try {
      const fetchFeedFn =
        deps.fetchFeed ?? ((f: URL | null) => fetchReleaseFeed(f, deps.getCurrentVersion()))
      const { status: code, body } = await fetchFeedFn(feed)
      checkedAt = nowFn()
      if (code === 404) {
        release = null
        setStatus({ state: 'current' })
      } else if (code !== 200) {
        setStatus(
          manual
            ? {
                state: 'error',
                message:
                  code === 403 || code === 429
                    ? 'GitHub asked to wait before checking again. Try later.'
                    : `GitHub answered ${code}.`
              }
            : quiet
        )
      } else {
        const found = selectRelease(body, feed ? { feedOrigin: `${feed.origin}/` } : {})
        if (!found) {
          release = null
          if (Array.isArray(body)) {
            setStatus({ state: 'current' })
          } else {
            setStatus(
              manual ? { state: 'error', message: 'The latest release could not be read.' } : quiet
            )
          }
        } else if (isNewer(deps.getCurrentVersion(), found.version)) {
          release = found
          setStatus(availableStatus(found))
        } else {
          release = null
          setStatus({ state: 'current' })
        }
      }
    } catch {
      checkedAt = nowFn()
      setStatus(
        manual
          ? { state: 'error', message: 'Could not reach GitHub to check for updates.' }
          : quiet
      )
    }
    schedule(CHECK_INTERVAL_MS)
    return getInfo()
  }

  function setAutomatic(on: boolean): AppUpdateInfo {
    automatic = on === true
    writeSettings(automatic)
    if (automatic && checkDue(checkedAt, nowFn())) {
      void check(false)
    } else {
      schedule(CHECK_INTERVAL_MS)
    }
    emitChanged()
    return getInfo()
  }

  function getArmedPending(): typeof pending {
    return pending
  }

  async function install(): Promise<AppUpdateInfo> {
    if (!updatesAllowed()) return getInfo()
    if (pending) {
      pending.relaunch = true
      deps.quit()
      return getInfo()
    }
    const found = release
    if (!found || inFlight) return getInfo()
    const where = target()
    if (!where.ok) {
      setStatus(availableStatus(found))
      return getInfo()
    }
    const blocker = await whyNotNowFn()
    if (blocker) {
      setStatus({
        state: 'blocked',
        version: found.version,
        size: found.asset.size,
        notesUrl: found.notesUrl,
        reason: blocker
      })
      return getInfo()
    }

    const work = (async () => {
      const dir = updatesDir()
      mkdirSync(dir, { recursive: true })
      const dmg = join(dir, `piframe-${found.version}.dmg`)
      try {
        setStatus({
          state: 'downloading',
          version: found.version,
          received: 0,
          total: found.asset.size
        })
        const downloadFn =
          deps.downloadAsset ??
          ((r: Release, file: string, onProgress: (rec: number, tot: number) => void, lb: boolean) =>
            downloadReleaseAsset(r, file, deps.getCurrentVersion(), onProgress, lb))
        await downloadFn(
          found,
          dmg,
          (received, total) => {
            setStatus({ state: 'downloading', version: found.version, received, total })
          },
          Boolean(testFeed())
        )
        setStatus({ state: 'verifying', version: found.version })
        const self = await bundleIdentityFn(where.bundle)
        const staged = await stageUpdateFn(dmg, where.bundle, {
          bundleId: self.bundleId,
          version: found.version,
          teamId: self.teamId
        })
        pending = { target: where.bundle, staged, version: found.version, relaunch: true }
        setStatus({ state: 'ready', version: found.version })
      } catch (error) {
        const message =
          error instanceof UpdateInstallError || error instanceof Error
            ? error.message
            : String(error)
        setStatus({ state: 'error', message, version: found.version, notesUrl: found.notesUrl })
      } finally {
        rmSync(dmg, { force: true })
      }
    })()

    inFlight = work
    try {
      await work
    } finally {
      inFlight = null
    }

    const armed = getArmedPending()
    if (armed) {
      const blockerAfter = await whyNotNowFn()
      if (blockerAfter) {
        armed.relaunch = false
        setStatus({ state: 'ready', version: armed.version })
      } else {
        deps.quit()
      }
    }
    return getInfo()
  }

  function runPendingInstall(): void {
    if (!pending || !updatesAllowed()) return
    try {
      const dir = updatesDir()
      mkdirSync(dir, { recursive: true })
      const script = writeHelper(dir)
      spawnHelperFn(script, {
        pid: process.pid,
        target: pending.target,
        staged: pending.staged,
        result: join(dir, 'result.json'),
        relaunch: pending.relaunch,
        version: pending.version
      })
    } catch {
      // Best-effort helper launch during quit.
    }
    pending = null
  }

  function settleLastInstall(): void {
    const dir = updatesDir()
    const resultFile = join(dir, 'result.json')
    const here = installTarget(deps.getExePath(), deps.isPackaged())
    if (existsSync(resultFile)) {
      let result: HelperResult | null = null
      try {
        result = JSON.parse(readFileSync(resultFile, 'utf8')) as HelperResult
      } catch {
        result = null
      }
      rmSync(resultFile, { force: true })
      if (result && !(result.ok && result.version === deps.getCurrentVersion())) {
        status = {
          state: 'error',
          version: result.version,
          message:
            result.reason === 'move-refused'
              ? 'macOS did not let piframe replace itself. Allow it under System Settings ▸ Privacy & Security ▸ App Management, or download the new version.'
              : 'The update did not finish installing. This is still the version you had.'
        }
      }
    }
    if (here.ok) {
      rmSync(backupPathFor(here.bundle), { recursive: true, force: true })
      try {
        for (const name of readdirSync(dirname(here.bundle))) {
          if (/^\.piframe-\d+\.\d+\.\d+\.app$/.test(name)) {
            rmSync(join(dirname(here.bundle), name), { recursive: true, force: true })
          }
        }
      } catch {
        // Ignore directories that cannot be listed.
      }
    }
    try {
      for (const name of readdirSync(dir)) {
        if (/\.dmg(\.part)?$/.test(name)) {
          rmSync(join(dir, name), { force: true })
        }
      }
    } catch {
      // Updates directory may not exist yet.
    }
  }

  function start(): void {
    if (started) return
    started = true
    automatic = readSettings()
    if (!updatesAllowed()) return
    settleLastInstall()
    if (status.state === 'error') emitChanged()
    schedule(FIRST_CHECK_MS)
    const registerResume =
      deps.onResume ??
      ((listener: () => void) => {
        powerMonitor.on('resume', listener)
        return () => powerMonitor.off('resume', listener)
      })
    unsubResume = registerResume(() => {
      if (automatic && checkDue(checkedAt, nowFn())) {
        schedule(FIRST_CHECK_MS)
      }
    })
  }

  function dispose(): void {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (unsubResume) {
      unsubResume()
      unsubResume = null
    }
  }

  function onChanged(listener: (info: AppUpdateInfo) => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return {
    getInfo,
    check,
    setAutomatic,
    install,
    start,
    runPendingInstall,
    dispose,
    onChanged
  }
}

export function createElectronAppUpdater(options: {
  isDev: boolean
  whyNotNow: () => Promise<string | null>
}): AppUpdater {
  return createAppUpdater({
    getCurrentVersion: () => app.getVersion(),
    getExePath: () => app.getPath('exe'),
    isPackaged: () => app.isPackaged,
    isDev: () => options.isDev,
    getPiframeHomeDir: () => resolvePiframeHomeDir(),
    quit: () => app.quit(),
    whyNotNow: options.whyNotNow
  })
}
