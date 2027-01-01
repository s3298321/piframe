/**
 * Standard Pi package manager service backed directly by upstream `DefaultPackageManager`
 * and `SettingsManager` pointing at global `<agentDir>/settings.json` and project-local
 * `<project>/.pi/settings.json`.
 */

import { spawnSync } from 'node:child_process'
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  readdirSync,
  readFileSync,
  statSync
} from 'node:fs'
import os from 'node:os'
import { basename, delimiter, isAbsolute, join, resolve } from 'node:path'
import {
  DefaultPackageManager,
  type ResolvedPaths,
  SettingsManager
} from '@earendil-works/pi-coding-agent'
import type {
  PiPackageInfo,
  PiPackageProgressEvent,
  PiPackageScope
} from '../../shared/types'
import { ensurePiAgentPaths } from './agent-dir'

const PATH_SENTINEL_START = '__PIFRAME_PATH_START__'
const PATH_SENTINEL_END = '__PIFRAME_PATH_END__'
const DEFAULT_MACOS_PREFIXES = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']

let cachedShellPath: string | null = null

export interface ResolveHostPathOptions {
  platform?: NodeJS.Platform
  currentPath?: string
  shell?: string
  homeDir?: string
  commonPrefixes?: string[]
  bypassCache?: boolean
}

function isExecutableFile(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile()) return false
    accessSync(filePath, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

function findExecutableInPath(binaryName: string, pathEnv: string): string | null {
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, binaryName)
    if (isExecutableFile(candidate)) return candidate
  }
  return null
}

/**
 * Finds the best `npm` executable in `pathEnv`, preferring one co-located with `node`
 * (e.g. an nvm/volta/fnm bin dir) over an orphaned `npm` whose directory lacks `node`.
 */
export function findPreferredNpmExecutable(pathEnv: string): string | null {
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue
    const npmCandidate = join(dir, 'npm')
    const nodeCandidate = join(dir, 'node')
    if (isExecutableFile(npmCandidate) && isExecutableFile(nodeCandidate)) {
      return npmCandidate
    }
  }
  return findExecutableInPath('npm', pathEnv)
}

function hasRequiredToolchain(pathEnv: string): boolean {
  return Boolean(
    findExecutableInPath('node', pathEnv) &&
      findExecutableInPath('npm', pathEnv) &&
      findExecutableInPath('git', pathEnv)
  )
}

function mergePathSegments(...segmentLists: string[][]): string {
  const parts = new Set<string>()
  for (const list of segmentLists) {
    for (const raw of list) {
      const trimmed = raw.trim()
      if (trimmed) parts.add(trimmed)
    }
  }
  return [...parts].join(':')
}

function probeShellPath(shell: string, interactive: boolean): string | null {
  try {
    const isFish = basename(shell) === 'fish'
    const cmd = isFish
      ? `printf '${PATH_SENTINEL_START}%s${PATH_SENTINEL_END}' (string join : $PATH)`
      : `printf '${PATH_SENTINEL_START}%s${PATH_SENTINEL_END}' "$PATH"`
    const res = spawnSync(shell, [interactive ? '-ilc' : '-lc', cmd], {
      encoding: 'utf-8',
      timeout: interactive ? 4000 : 2000,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    if (res.status !== 0 || !res.stdout) return null
    const startIdx = res.stdout.lastIndexOf(PATH_SENTINEL_START)
    if (startIdx < 0) return null
    const valueStart = startIdx + PATH_SENTINEL_START.length
    const endIdx = res.stdout.indexOf(PATH_SENTINEL_END, valueStart)
    if (endIdx < 0) return null
    const extracted = res.stdout.slice(valueStart, endIdx).trim()
    return extracted.length > 0 ? extracted : null
  } catch {
    return null
  }
}

function parseSemverTuple(versionDir: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/u.exec(versionDir.trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function compareSemverDesc(a: string, b: string): number {
  const ta = parseSemverTuple(a)
  const tb = parseSemverTuple(b)
  if (!ta && !tb) return b.localeCompare(a)
  if (!ta) return 1
  if (!tb) return -1
  if (ta[0] !== tb[0]) return tb[0] - ta[0]
  if (ta[1] !== tb[1]) return tb[1] - ta[1]
  return tb[2] - ta[2]
}

function resolveNvmBinDirs(homeDir: string): string[] {
  const nvmDir = join(homeDir, '.nvm')
  const versionsDir = join(nvmDir, 'versions', 'node')
  if (!existsSync(versionsDir)) return []

  let installed: string[]
  try {
    installed = readdirSync(versionsDir).sort(compareSemverDesc)
  } catch {
    return []
  }
  if (installed.length === 0) return []

  const ordered: string[] = []
  const aliasFile = join(nvmDir, 'alias', 'default')
  if (existsSync(aliasFile)) {
    try {
      let target = readFileSync(aliasFile, 'utf-8').trim()
      // Follow simple one-hop aliases like `lts/*` or `lts/jod`
      for (let hop = 0; hop < 3 && target && !/^v?\d/u.test(target); hop++) {
        if (isAbsolute(target) || target.split(/[\\/]/u).includes('..')) break
        const nextAlias = join(nvmDir, 'alias', target)
        if (!existsSync(nextAlias) || !statSync(nextAlias).isFile()) break
        target = readFileSync(nextAlias, 'utf-8').trim()
      }
      if (target && target !== 'node' && target !== 'stable') {
        const normalized = target.startsWith('v') ? target : `v${target}`
        const matched = installed.find(
          (dir) => dir === normalized || dir.startsWith(`${normalized}.`)
        )
        if (matched) {
          ordered.push(join(versionsDir, matched, 'bin'))
        }
      }
    } catch {
      // Ignore unreadable alias files and fall back to highest installed version.
    }
  }

  for (const dir of installed) {
    const binDir = join(versionsDir, dir, 'bin')
    if (!ordered.includes(binDir)) ordered.push(binDir)
  }
  return ordered
}

function discoverFallbackNodeDirs(homeDir: string): string[] {
  const candidates = [
    join(homeDir, '.volta', 'bin'),
    join(homeDir, '.fnm', 'current', 'bin'),
    join(homeDir, 'Library', 'Application Support', 'fnm', 'current', 'bin'),
    join(homeDir, '.asdf', 'shims'),
    join(homeDir, '.local', 'share', 'mise', 'shims'),
    join(homeDir, '.nodenv', 'shims'),
    join(homeDir, '.nvm', 'current', 'bin'),
    ...resolveNvmBinDirs(homeDir),
    '/opt/homebrew/opt/node/bin',
    '/usr/local/opt/node/bin',
    join(homeDir, '.local', 'bin')
  ]

  // Prefer the first directory that provides both `node` and `npm`.
  for (const dir of candidates) {
    if (isExecutableFile(join(dir, 'node')) && isExecutableFile(join(dir, 'npm'))) {
      return [dir]
    }
  }
  for (const dir of candidates) {
    if (isExecutableFile(join(dir, 'node'))) {
      return [dir]
    }
  }
  return []
}

/**
 * Resolves login-shell PATH on macOS so packaged Electron apps launched from Finder can
 * locate Homebrew / nvm / fnm / volta `node`, `npm`, and `git` binaries.
 */
export function resolveHostPath(options?: ResolveHostPathOptions): string {
  const platform = options?.platform ?? process.platform
  const currentPath = options?.currentPath ?? (process.env.PATH ?? '')
  if (platform !== 'darwin') return currentPath

  const useCache =
    !options ||
    (!options.bypassCache &&
      options.platform === undefined &&
      options.currentPath === undefined &&
      options.shell === undefined &&
      options.homeDir === undefined &&
      options.commonPrefixes === undefined)

  if (useCache && cachedShellPath !== null) return cachedShellPath

  if (hasRequiredToolchain(currentPath)) {
    if (useCache) cachedShellPath = currentPath
    return currentPath
  }

  const commonPrefixes = options?.commonPrefixes ?? DEFAULT_MACOS_PREFIXES
  const homeDir = options?.homeDir ?? os.homedir()
  const requestedShell = options?.shell ?? process.env.SHELL
  const shell = requestedShell && isExecutableFile(requestedShell) ? requestedShell : '/bin/zsh'

  const loginPath = probeShellPath(shell, false)
  let merged = mergePathSegments(
    loginPath ? loginPath.split(':') : [],
    currentPath.split(':'),
    commonPrefixes
  )

  let interactivePath: string | null = null
  if (!hasRequiredToolchain(merged)) {
    interactivePath = probeShellPath(shell, true)
    if (interactivePath) {
      merged = mergePathSegments(
        interactivePath.split(':'),
        loginPath ? loginPath.split(':') : [],
        currentPath.split(':'),
        commonPrefixes
      )
    }
  }

  if (!hasRequiredToolchain(merged)) {
    const fallbackNodeDirs = discoverFallbackNodeDirs(homeDir)
    if (fallbackNodeDirs.length > 0) {
      merged = mergePathSegments(
        interactivePath ? interactivePath.split(':') : [],
        loginPath ? loginPath.split(':') : [],
        currentPath.split(':'),
        fallbackNodeDirs,
        commonPrefixes
      )
    }
  }

  if (useCache) cachedShellPath = merged
  return merged
}

function isRemotePackageSource(source: string): boolean {
  return /^(npm:|git:|https?:\/\/|ssh:\/\/|git@)/iu.test(source.trim())
}

function resolveConfiguredLocalPath(
  source: string,
  scope: PiPackageScope,
  cwd: string,
  agentDir: string
): string | undefined {
  const trimmed = source.trim()
  if (!trimmed || isRemotePackageSource(trimmed)) return undefined
  let expanded = trimmed
  if (trimmed === '~') {
    expanded = os.homedir()
  } else if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    expanded = join(os.homedir(), trimmed.slice(2))
  }
  if (isAbsolute(expanded)) return resolve(expanded)
  const baseDir = scope === 'project' ? join(cwd, '.pi') : agentDir
  return resolve(baseDir, expanded)
}

function readPackageVersion(installedPath?: string): string | undefined {
  if (!installedPath) return undefined
  const pkgJsonPath = join(installedPath, 'package.json')
  if (!existsSync(pkgJsonPath)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf-8')) as { version?: unknown }
    return typeof parsed.version === 'string' ? parsed.version : undefined
  } catch {
    return undefined
  }
}

export interface PiPackageServiceOptions {
  cwd: string
  agentDir?: string
  projectTrusted: boolean
}

export class PiPackageService {
  readonly cwd: string
  readonly agentDir: string
  private readonly settingsManager: SettingsManager
  private readonly packageManager: DefaultPackageManager
  private readonly progressListeners = new Set<(event: PiPackageProgressEvent) => void>()

  constructor(options: PiPackageServiceOptions) {
    this.cwd = options.cwd
    this.agentDir = ensurePiAgentPaths(options.agentDir).agentDir
    this.settingsManager = SettingsManager.create(this.cwd, this.agentDir, {
      projectTrusted: options.projectTrusted
    })
    this.packageManager = new DefaultPackageManager({
      cwd: this.cwd,
      agentDir: this.agentDir,
      settingsManager: this.settingsManager,
      commandOutput: 'capture'
    })
    this.packageManager.setProgressCallback((event) => {
      const forwarded: PiPackageProgressEvent = {
        type: event.type,
        action: event.action,
        source: event.source,
        message: event.message
      }
      for (const listener of this.progressListeners) {
        try {
          listener(forwarded)
        } catch {
          // Isolate listener errors.
        }
      }
    })
  }

  getSettingsManager(): SettingsManager {
    return this.settingsManager
  }

  setProjectTrusted(trusted: boolean): void {
    this.settingsManager.setProjectTrusted(trusted)
  }

  onProgress(handler: (event: PiPackageProgressEvent) => void): () => void {
    this.progressListeners.add(handler)
    return () => {
      this.progressListeners.delete(handler)
    }
  }

  private ensureHostPath(): void {
    const hostPath = resolveHostPath()
    if (hostPath && hostPath !== process.env.PATH) {
      process.env.PATH = hostPath
    }
    if (!this.settingsManager.getNpmCommand()) {
      const npmBin = findPreferredNpmExecutable(hostPath)
      if (npmBin && npmBin !== 'npm') {
        this.settingsManager.applyOverrides({ npmCommand: [npmBin] })
      }
    }
  }

  async resolveResources(): Promise<ResolvedPaths> {
    await this.settingsManager.reload()
    this.ensureHostPath()
    return this.packageManager.resolve()
  }

  listConfiguredPackages(): PiPackageInfo[] {
    const configured = this.packageManager.listConfiguredPackages()
    return configured.map((pkg) => {
      const resolvedPath =
        pkg.installedPath ??
        resolveConfiguredLocalPath(pkg.source, pkg.scope, this.cwd, this.agentDir)
      return {
        source: pkg.source,
        scope: pkg.scope,
        filtered: pkg.filtered,
        installedPath: pkg.installedPath,
        ...(resolvedPath ? { resolvedPath } : {}),
        version: readPackageVersion(pkg.installedPath)
      }
    })
  }

  async install(source: string, scope: PiPackageScope): Promise<PiPackageInfo[]> {
    const trimmed = source.trim()
    if (!trimmed) {
      throw new Error('Package source cannot be empty.')
    }
    this.ensureHostPath()
    if (scope === 'project' && !this.settingsManager.isProjectTrusted()) {
      throw new Error('Trust this project’s .pi/ folder before installing project-local packages.')
    }
    await this.packageManager.installAndPersist(trimmed, { local: scope === 'project' })
    await this.settingsManager.flush()
    return this.listConfiguredPackages()
  }

  async remove(source: string, scope: PiPackageScope): Promise<PiPackageInfo[]> {
    const trimmed = source.trim()
    if (!trimmed) {
      return this.listConfiguredPackages()
    }
    this.ensureHostPath()
    await this.packageManager.removeAndPersist(trimmed, { local: scope === 'project' })
    await this.settingsManager.flush()
    return this.listConfiguredPackages()
  }

  async update(source?: string): Promise<PiPackageInfo[]> {
    this.ensureHostPath()
    await this.packageManager.update(source?.trim() || undefined)
    await this.settingsManager.flush()
    return this.listConfiguredPackages()
  }
}
