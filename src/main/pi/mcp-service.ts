/**
 * Main-process MCP configuration, on-demand server probing, and Pi-compatible OAuth service.
 *
 * - `getState()` is strictly static: reads `~/.pi/agent/mcp.json`, trusted `<project>/.pi/mcp.json`,
 *   and `~/.pi/agent/mcp-auth.json` without spawning stdio processes or making network calls.
 * - `probeServers()` connects on explicit user request, inspects live state, tools, resources,
 *   and errors/stderr, then immediately closes temporary probe transports so no child processes leak.
 * - OAuth sign-in/sign-out uses `@earendil-works/pi-mcp/oauth` with Pi's exact client identity
 *   (`clientName: "pi"`, `https://pi.dev/oauth`) and `<agentDir>/mcp-auth.json` key format
 *   (`${mcpNamespace(name)}|${normalizedUrl}`), making sign-ins 100% interchangeable with `pi` CLI.
 */

import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  McpAbortError,
  McpAuthRequiredError,
  McpClient,
  McpConnectionClosedError,
  McpError,
  McpInitializeRejectedError,
  mcpNamespace,
  McpSessionExpiredError,
  McpTimeoutError,
  STATELESS_PROTOCOL_VERSION,
  StdioTransport,
  StreamableHttpTransport,
  type McpTransport
} from '@earendil-works/pi-mcp'
import {
  completeMcpSignIn,
  createMcpAuthProvider,
  listenForLoopbackSignIn,
  McpOAuthAuthorizationRequiredError,
  McpRefreshLockBusyError,
  McpSignInCancelledError,
  startMcpSignIn,
  waitForLoopbackSignIn,
  type McpOAuthServerStore,
  type McpOAuthSettings,
  type McpOAuthState,
  type OAuthChallenge
} from '@earendil-works/pi-mcp/oauth'
import { VERSION as PI_SDK_VERSION } from '@earendil-works/pi-coding-agent'
import type {
  ExtensionMcpCallOptions,
  ExtensionMcpServerSummary,
  ExtensionMcpToolCallResult,
  ExtensionMcpToolDescriptor,
  PiMcpAuthFlowEvent,
  PiMcpConnectionState,
  PiMcpServerConfigInput,
  PiMcpServerPatch,
  PiMcpServerStatus,
  PiMcpState,
  PiMcpToolInfo,
  PiPackageScope
} from '../../shared/types'

export type {
  ExtensionMcpCallOptions,
  ExtensionMcpServerSummary,
  ExtensionMcpToolCallResult,
  ExtensionMcpToolDescriptor
}
import type { PiAuthManager } from './auth'
import {
  getMcpToolExposure,
  isClientMetadataDocumentCallback,
  loadPiMcpConfig,
  patchPiMcpServer,
  rawConfigToInput,
  removePiMcpServer,
  savePiMcpServer,
  setPiMcpAutoEnableCodemode,
  type LoadedMcpServerEntry,
  type RawMcpHttpConfig,
  type RawMcpServerConfig
} from './mcp-config'
import { resolveHostPath } from './packages'

const STDERR_TAIL_CHARS = 2000
const PROBE_TIMEOUT_MS = 15_000
const REFRESH_LOCK_STALE_MS = 20_000
const REFRESH_LOCK_WAIT_MS = 25_000
const REFRESH_LOCK_RETRY_MS = 100
const FILE_LOCK_STALE_MS = 10_000
const FILE_LOCK_WAIT_MS = 10_000
const FILE_LOCK_RETRY_MS = 25
const DEFAULT_RUNTIME_POOL_IDLE_MS = 45_000
const DEFAULT_RUNTIME_TIMEOUT_MS = 60_000
const SYNC_SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4))
const PI_CLIENT_METADATA_DOCUMENTS = {
  baseUrl: 'https://pi.dev/oauth',
  listsRedirectUrl: isClientMetadataDocumentCallback
}
const PI_CLIENT_IDENTITY = {
  clientName: 'pi',
  clientMetadataDocuments: PI_CLIENT_METADATA_DOCUMENTS
}

export type McpExtensionErrorCode =
  | 'MCP_UNAVAILABLE'
  | 'MCP_SERVER_NOT_FOUND'
  | 'MCP_SERVER_DISABLED'
  | 'MCP_AUTH_REQUIRED'
  | 'MCP_TIMEOUT'
  | 'MCP_CALL_FAILED'

export class McpExtensionError extends Error {
  readonly code: McpExtensionErrorCode

  constructor(code: McpExtensionErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'McpExtensionError'
    this.code = code
  }
}

interface DirLockOptions {
  staleMs: number
  waitMs: number
  retryMs: number
}

interface ProbeSnapshot {
  connectionState: PiMcpConnectionState
  error?: string
  stderrTail?: string
  tools: Array<{ name: string; description?: string }>
  hasResources: boolean
  challenge?: OAuthChallenge
}

interface PooledClientEntry {
  key: string
  serverName: string
  client?: McpClient
  transport?: McpTransport
  connectPromise: Promise<McpClient>
  connected: boolean
  inFlight: number
  idleTimer?: ReturnType<typeof setTimeout>
  closed: boolean
  closePromise?: Promise<void>
}

interface ActiveOAuthFlow {
  flowId: string
  serverName: string
  controller: AbortController
  submitRedirect?: (url: string) => void
}

export interface PiMcpServiceOptions {
  agentDir: string
  authManager: PiAuthManager
  openExternal?: (url: string) => Promise<void> | void
  onAuthFlowEvent?: (event: PiMcpAuthFlowEvent) => void
  /** Idle TTL before pooled runtime MCP clients are closed (defaults to 45s). */
  runtimePoolIdleMs?: number
}

interface DirLockIdentity {
  dev: bigint
  ino: bigint
}

function readLockStat(
  lockPath: string
): (DirLockIdentity & { mtimeMs: number }) | undefined {
  try {
    const stat = statSync(lockPath, { bigint: true })
    return { dev: stat.dev, ino: stat.ino, mtimeMs: Number(stat.mtimeMs) }
  } catch (err) {
    const code = err instanceof Error && 'code' in err ? err.code : undefined
    if (code === 'ENOENT') return undefined
    throw err
  }
}

function sameLockIdentity(a: DirLockIdentity, b: DirLockIdentity): boolean {
  return a.dev === b.dev && a.ino === b.ino
}

function mkdirAndCaptureIdentity(lockPath: string): DirLockIdentity | undefined {
  mkdirSync(lockPath)
  const stat = readLockStat(lockPath)
  return stat ? { dev: stat.dev, ino: stat.ino } : undefined
}

function releaseDirLockIfOwned(lockPath: string, owner: DirLockIdentity): void {
  const current = readLockStat(lockPath)
  if (!current || !sameLockIdentity(current, owner)) {
    return
  }
  try {
    rmdirSync(lockPath)
  } catch (err) {
    const code = err instanceof Error && 'code' in err ? err.code : undefined
    if (code === 'ENOENT' || code === 'ENOTEMPTY' || code === 'EEXIST') return
  }
}

function tryAcquireDirLock(lockPath: string, staleMs: number): DirLockIdentity | undefined {
  try {
    return mkdirAndCaptureIdentity(lockPath)
  } catch (err) {
    const code = err instanceof Error && 'code' in err ? err.code : undefined
    if (code !== 'EEXIST') {
      throw err
    }
  }

  const observed = readLockStat(lockPath)
  if (!observed || Date.now() - observed.mtimeMs <= staleMs) {
    return undefined
  }

  // Serialize stale takeover via a sibling guard directory so two contenders
  // observing the same stale mtime cannot delete each other's newly created lock.
  const reclaimPath = `${lockPath}.reclaim`
  let reclaimOwner: DirLockIdentity | undefined
  try {
    reclaimOwner = mkdirAndCaptureIdentity(reclaimPath)
  } catch (err) {
    const code = err instanceof Error && 'code' in err ? err.code : undefined
    if (code !== 'EEXIST') throw err
    const reclaimStat = readLockStat(reclaimPath)
    if (reclaimStat && Date.now() - reclaimStat.mtimeMs > staleMs) {
      releaseDirLockIfOwned(reclaimPath, reclaimStat)
    }
    return undefined
  }
  if (!reclaimOwner) return undefined

  try {
    const current = readLockStat(lockPath)
    if (
      current &&
      sameLockIdentity(current, observed) &&
      Date.now() - current.mtimeMs > staleMs
    ) {
      releaseDirLockIfOwned(lockPath, current)
    }
    try {
      return mkdirAndCaptureIdentity(lockPath)
    } catch (retryErr) {
      const retryCode = retryErr instanceof Error && 'code' in retryErr ? retryErr.code : undefined
      if (retryCode === 'EEXIST') return undefined
      throw retryErr
    }
  } finally {
    releaseDirLockIfOwned(reclaimPath, reclaimOwner)
  }
}

function makeLockBusyError(lockPath: string): NodeJS.ErrnoException {
  const err = new Error(`Lock busy: ${lockPath}`) as NodeJS.ErrnoException
  err.code = 'ELOCKED'
  return err
}

async function acquireDirLock(lockPath: string, options: DirLockOptions): Promise<() => void> {
  const { staleMs, waitMs, retryMs } = options
  mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 })
  const deadline = Date.now() + waitMs
  let owner: DirLockIdentity | undefined
  while (!(owner = tryAcquireDirLock(lockPath, staleMs))) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      throw makeLockBusyError(lockPath)
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(retryMs, remaining)))
  }

  const acquiredOwner = owner
  let released = false
  const heartbeatIntervalMs = Math.max(100, Math.floor(staleMs / 2))
  const heartbeat = setInterval(() => {
    if (released) return
    try {
      const current = readLockStat(lockPath)
      if (!current || !sameLockIdentity(current, acquiredOwner)) {
        clearInterval(heartbeat)
        return
      }
      const now = new Date()
      utimesSync(lockPath, now, now)
    } catch {
      clearInterval(heartbeat)
    }
  }, heartbeatIntervalMs)
  heartbeat.unref?.()

  return () => {
    if (released) return
    released = true
    clearInterval(heartbeat)
    releaseDirLockIfOwned(lockPath, acquiredOwner)
  }
}

function withDirLockSync<T>(lockPath: string, options: DirLockOptions, fn: () => T): T {
  const { staleMs, waitMs, retryMs } = options
  mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 })
  const deadline = Date.now() + waitMs
  let owner: DirLockIdentity | undefined
  while (!(owner = tryAcquireDirLock(lockPath, staleMs))) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      throw makeLockBusyError(lockPath)
    }
    Atomics.wait(SYNC_SLEEP_BUFFER, 0, 0, Math.max(1, Math.min(retryMs, remaining)))
  }
  try {
    return fn()
  } finally {
    releaseDirLockIfOwned(lockPath, owner)
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    return Promise.reject(new McpAbortError('MCP request aborted.'))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new McpAbortError('MCP request aborted.'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

function storeKeys(name: string, serverUrl: string): { key: string; legacyKey: string } {
  const legacyKey = String(new URL(serverUrl))
  return { key: `${mcpNamespace(name)}|${legacyKey}`, legacyKey }
}

function expandHome(value: string): string {
  if (value === '~') return os.homedir()
  if (value.startsWith('~/') || (process.platform === 'win32' && value.startsWith('~\\'))) {
    return path.join(os.homedir(), value.slice(2))
  }
  return value
}

function resolveEnvPlaceholders(value: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/gu, (_match, varName: string) => {
    const resolved = process.env[varName]
    if (resolved === undefined) {
      throw new Error(`Environment variable "${varName}" is not set.`)
    }
    return resolved
  })
}

function resolveConfigStringValue(value: string, label: string): string {
  if (value.startsWith('!')) {
    const cmd = value.slice(1).trim()
    if (!cmd) throw new Error(`${label}: empty command`)
    const shell = process.platform === 'win32' ? true : '/bin/sh'
    const res = spawnSync(cmd, {
      shell,
      encoding: 'utf8',
      timeout: 10_000,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    if (res.error) throw new Error(`${label}: ${res.error.message}`)
    if (res.status !== 0) {
      throw new Error(`${label}: command exited with status ${res.status ?? 'unknown'}`)
    }
    return (res.stdout ?? '').trimEnd()
  }
  return resolveEnvPlaceholders(value)
}

function usesOAuth(config: RawMcpServerConfig): config is RawMcpHttpConfig {
  if (!('url' in config) || config.auth) return false
  return !Object.keys(config.headers ?? {}).some((header) => header.toLowerCase() === 'authorization')
}

function describeTransport(config: RawMcpServerConfig): string {
  if ('url' in config) return config.url
  return [config.command, ...(config.args ?? [])].join(' ')
}

function firstLine(text: string): string {
  return text.split('\n', 1)[0]?.trim() ?? ''
}

function oauthSettingsFromConfig(config: RawMcpHttpConfig): McpOAuthSettings {
  const oauth = config.oauth
  return {
    ...(oauth?.clientId ? { clientId: oauth.clientId } : {}),
    ...(oauth?.clientSecret
      ? { clientSecret: resolveConfigStringValue(oauth.clientSecret, 'oauth.clientSecret') }
      : {}),
    ...(oauth?.callbackPort !== undefined ? { callbackPort: oauth.callbackPort } : {}),
    ...(oauth?.callbackUrl ? { callbackUrl: oauth.callbackUrl } : {}),
    ...(oauth?.scope ? { scope: oauth.scope } : {}),
    ...(oauth?.clientName ? { clientName: oauth.clientName } : {}),
    ...(oauth?.clientRegistration ? { clientRegistration: oauth.clientRegistration } : {}),
    ...(oauth?.authServerMetadataUrl
      ? { authServerMetadataUrl: new URL(oauth.authServerMetadataUrl) }
      : {})
  }
}

/** Pi-compatible `mcp-auth.json` credential store sharing keys, format & lockfiles with `pi` CLI. */
export class PiMcpAuthStore {
  private readonly agentDir: string
  private readonly filePath: string
  private readonly lockPath: string

  constructor(agentDir: string) {
    this.agentDir = agentDir
    this.filePath = path.join(agentDir, 'mcp-auth.json')
    this.lockPath = `${this.filePath}.lock`
  }

  private withFileLock<T>(fn: () => T): T {
    return withDirLockSync(
      this.lockPath,
      {
        staleMs: FILE_LOCK_STALE_MS,
        waitMs: FILE_LOCK_WAIT_MS,
        retryMs: FILE_LOCK_RETRY_MS
      },
      fn
    )
  }

  private readAllUnlocked(): Record<string, McpOAuthState> {
    if (!existsSync(this.filePath)) return {}
    try {
      const content = readFileSync(this.filePath, 'utf8').trim()
      if (!content) return {}
      const parsed = JSON.parse(content) as unknown
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, McpOAuthState>)
        : {}
    } catch {
      return {}
    }
  }

  private writeAllUnlocked(states: Record<string, McpOAuthState>): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 })
    const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`
    try {
      writeFileSync(tempPath, `${JSON.stringify(states, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600
      })
      renameSync(tempPath, this.filePath)
      try {
        chmodSync(this.filePath, 0o600)
      } catch {
        // Best-effort on platforms without POSIX chmod.
      }
    } catch (err) {
      rmSync(tempPath, { force: true })
      throw err
    }
  }

  private readAll(): Record<string, McpOAuthState> {
    if (!existsSync(this.filePath)) return {}
    return this.withFileLock(() => this.readAllUnlocked())
  }

  async withRefreshLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const hash = createHash('sha256').update(key).digest('hex').slice(0, 16)
    const lockPath = path.join(this.agentDir, `mcp-auth-refresh-${hash}.lock`)
    let release: () => void
    try {
      release = await acquireDirLock(lockPath, {
        staleMs: REFRESH_LOCK_STALE_MS,
        waitMs: REFRESH_LOCK_WAIT_MS,
        retryMs: REFRESH_LOCK_RETRY_MS
      })
    } catch (err) {
      if (err instanceof Error && 'code' in err && err.code === 'ELOCKED') {
        throw new McpRefreshLockBusyError()
      }
      throw err
    }
    try {
      return await fn()
    } finally {
      release()
    }
  }

  hasTokens(name: string, serverUrl: string): boolean {
    try {
      const { key, legacyKey } = storeKeys(name, serverUrl)
      const states = this.readAll()
      const state = states[key] ?? states[legacyKey]
      return Boolean(state?.tokens?.access_token)
    } catch {
      return false
    }
  }

  remove(name: string, serverUrl: string): boolean {
    if (!existsSync(this.filePath)) return false
    const { key, legacyKey } = storeKeys(name, serverUrl)
    return this.withFileLock(() => {
      const states = this.readAllUnlocked()
      const target = key in states ? key : legacyKey in states ? legacyKey : undefined
      if (!target) return false
      delete states[target]
      this.writeAllUnlocked(states)
      return true
    })
  }

  forServer(name: string, serverUrl: string): McpOAuthServerStore {
    const { key, legacyKey } = storeKeys(name, serverUrl)
    return {
      load: () => {
        if (!existsSync(this.filePath)) return undefined
        return this.withFileLock(() => {
          const states = this.readAllUnlocked()
          if (states[key] || !states[legacyKey]) {
            return states[key]
          }
          const migrated = states[legacyKey]
          states[key] = migrated
          delete states[legacyKey]
          this.writeAllUnlocked(states)
          return migrated
        })
      },
      save: (state: McpOAuthState) => {
        this.withFileLock(() => {
          const states = this.readAllUnlocked()
          states[key] = state
          this.writeAllUnlocked(states)
        })
      },
      withRefreshLock: <T>(fn: () => Promise<T>): Promise<T> => this.withRefreshLock(key, fn)
    }
  }
}

export class PiMcpService {
  private readonly agentDir: string
  private readonly authManager: PiAuthManager
  private readonly openExternal?: (url: string) => Promise<void> | void
  private readonly onAuthFlowEvent?: (event: PiMcpAuthFlowEvent) => void
  private readonly runtimePoolIdleMs: number
  private readonly authStore: PiMcpAuthStore
  private readonly probeCache = new Map<string, ProbeSnapshot>()
  private readonly activeProbeControllers = new Set<AbortController>()
  private readonly activeOAuthFlows = new Map<string, ActiveOAuthFlow>()
  private readonly runtimePool = new Map<string, PooledClientEntry>()
  private readonly pendingCloses = new Set<Promise<void>>()

  constructor(options: PiMcpServiceOptions) {
    this.agentDir = options.agentDir
    this.authManager = options.authManager
    this.openExternal = options.openExternal
    this.onAuthFlowEvent = options.onAuthFlowEvent
    this.runtimePoolIdleMs = options.runtimePoolIdleMs ?? DEFAULT_RUNTIME_POOL_IDLE_MS
    this.authStore = new PiMcpAuthStore(this.agentDir)
  }

  private ensureHostPath(): void {
    const hostPath = resolveHostPath()
    if (hostPath && hostPath !== process.env.PATH) {
      process.env.PATH = hostPath
    }
  }

  private cacheKey(entry: LoadedMcpServerEntry): string {
    return `${entry.name}\0${entry.source}\0${entry.overridePath ?? ''}\0${JSON.stringify(entry.config)}`
  }

  private runtimePoolKey(entry: LoadedMcpServerEntry, cwd: string): string {
    return `${entry.name}\0${cwd}\0${JSON.stringify(entry.config)}`
  }

  /** Static summary of configured MCP servers for extensions (spawns zero processes). */
  listConfiguredServers(context: {
    projectPath: string | null
    projectTrusted: boolean
  }): ExtensionMcpServerSummary[] {
    const loaded = loadPiMcpConfig({
      agentDir: this.agentDir,
      projectPath: context.projectPath,
      projectTrusted: context.projectTrusted
    })

    return loaded.servers.map((entry) => {
      const oauth = usesOAuth(entry.config)
      const hasStoredOAuthCredentials =
        oauth && 'url' in entry.config
          ? this.authStore.hasTokens(entry.name, entry.config.url)
          : false
      const authProvider = 'url' in entry.config ? entry.config.auth?.provider : undefined
      return {
        name: entry.name,
        scope: entry.scope,
        enabled: entry.config.enabled !== false,
        transport: 'url' in entry.config ? 'http' : 'stdio',
        usesOAuth: oauth,
        hasStoredOAuthCredentials,
        ...(entry.config.description ? { description: entry.config.description } : {}),
        ...(authProvider ? { authProvider } : {})
      }
    })
  }

  /** Lists tools exposed by a configured, enabled MCP server using the idle-pooled client. */
  async listToolsForServer(
    context: { projectPath: string | null; projectTrusted: boolean },
    serverName: string,
    options?: ExtensionMcpCallOptions
  ): Promise<ExtensionMcpToolDescriptor[]> {
    const entry = this.resolveEnabledServerEntry(context, serverName)
    const cwd = context.projectPath ?? this.agentDir
    return this.withPooledClient(entry, cwd, options, async (client, timeoutMs, signal) => {
      if (client.serverCapabilities?.tools === undefined) return []
      const tools = await client.listTools({ signal, timeoutMs })
      return tools.map((tool) => ({
        name: tool.name,
        ...(tool.title ? { title: tool.title } : {}),
        ...(tool.description ? { description: tool.description } : {}),
        inputSchema: tool.inputSchema
      }))
    })
  }

  /** Invokes a tool on a configured, enabled MCP server using the idle-pooled client. */
  async callToolOnServer(
    context: { projectPath: string | null; projectTrusted: boolean },
    serverName: string,
    toolName: string,
    args?: Record<string, unknown>,
    options?: ExtensionMcpCallOptions
  ): Promise<ExtensionMcpToolCallResult> {
    const entry = this.resolveEnabledServerEntry(context, serverName)
    const cwd = context.projectPath ?? this.agentDir
    return this.withPooledClient(entry, cwd, options, async (client, timeoutMs, signal) => {
      const result = await client.callTool(toolName, args, { signal, timeoutMs })
      return {
        content: result.content,
        ...(result.structuredContent !== undefined
          ? { structuredContent: result.structuredContent }
          : {}),
        ...(result.isError !== undefined ? { isError: result.isError } : {})
      }
    })
  }

  private resolveEnabledServerEntry(
    context: { projectPath: string | null; projectTrusted: boolean },
    serverName: string
  ): LoadedMcpServerEntry {
    const loaded = loadPiMcpConfig({
      agentDir: this.agentDir,
      projectPath: context.projectPath,
      projectTrusted: context.projectTrusted
    })
    const entry = loaded.servers.find((s) => s.name === serverName)
    if (!entry) {
      throw new McpExtensionError(
        'MCP_SERVER_NOT_FOUND',
        `No MCP server named "${serverName}" is configured.`
      )
    }
    if (entry.config.enabled === false) {
      throw new McpExtensionError(
        'MCP_SERVER_DISABLED',
        `MCP server "${serverName}" is disabled.`
      )
    }
    return entry
  }

  private isAuthFailure(err: unknown): boolean {
    return (
      err instanceof McpAuthRequiredError ||
      err instanceof McpOAuthAuthorizationRequiredError
    )
  }

  private isTimeoutOrAbort(err: unknown, aborted: boolean): boolean {
    return (
      aborted ||
      err instanceof McpTimeoutError ||
      err instanceof McpAbortError ||
      (err instanceof Error && err.name === 'AbortError')
    )
  }

  private toMcpExtensionError(
    err: unknown,
    serverName: string,
    aborted = false
  ): McpExtensionError {
    if (err instanceof McpExtensionError) return err
    if (this.isAuthFailure(err)) {
      return new McpExtensionError(
        'MCP_AUTH_REQUIRED',
        `MCP server "${serverName}" requires authorization.`,
        { cause: err }
      )
    }
    if (this.isTimeoutOrAbort(err, aborted)) {
      return new McpExtensionError(
        'MCP_TIMEOUT',
        `MCP server "${serverName}" request timed out or was cancelled.`,
        { cause: err }
      )
    }
    const message = err instanceof Error ? err.message : String(err)
    return new McpExtensionError(
      'MCP_CALL_FAILED',
      `MCP server "${serverName}" error: ${message}`,
      { cause: err }
    )
  }

  private async connectPooledEntry(
    pooled: PooledClientEntry,
    entry: LoadedMcpServerEntry,
    cwd: string,
    connectTimeoutMs: number
  ): Promise<McpClient> {
    const protocol = entry.config.protocol === '2026-07-28' ? '2026-07-28' : 'auto'
    const createClient = (mode: 'auto' | '2026-07-28'): McpClient =>
      new McpClient({
        name: 'pi',
        version: PI_SDK_VERSION,
        protocol: mode === '2026-07-28' ? STATELESS_PROTOCOL_VERSION : 'auto',
        requestTimeoutMs: connectTimeoutMs,
        connectTimeoutMs
      })

    const closeAndThrow = async (
      c: McpClient | undefined,
      t: McpTransport | undefined
    ): Promise<never> => {
      if (c) {
        await c.close().catch(() => undefined)
      } else if (t) {
        await t.close().catch(() => undefined)
      }
      throw new McpExtensionError(
        'MCP_UNAVAILABLE',
        `MCP server "${entry.name}" connection was closed.`
      )
    }

    const built = await this.createTransport(entry, cwd, () => undefined)
    if (pooled.closed) {
      return closeAndThrow(undefined, built.transport)
    }
    pooled.transport = built.transport
    let client = createClient(protocol)
    pooled.client = client

    try {
      await client.connect(built.transport)
    } catch (err) {
      if (pooled.closed) {
        return closeAndThrow(client, built.transport)
      }
      if (protocol === 'auto' && err instanceof McpInitializeRejectedError) {
        await client.close().catch(() => undefined)
        const retryBuilt = await this.createTransport(entry, cwd, () => undefined)
        if (pooled.closed) {
          return closeAndThrow(undefined, retryBuilt.transport)
        }
        pooled.transport = retryBuilt.transport
        client = createClient('2026-07-28')
        pooled.client = client
        await client.connect(retryBuilt.transport)
      } else {
        throw err
      }
    }

    if (pooled.closed) {
      return closeAndThrow(client, pooled.transport)
    }

    client.onClose(() => {
      if (this.runtimePool.get(pooled.key) === pooled) {
        this.runtimePool.delete(pooled.key)
      }
      if (pooled.idleTimer) {
        clearTimeout(pooled.idleTimer)
        pooled.idleTimer = undefined
      }
      pooled.closed = true
    })
    pooled.connected = true
    if (pooled.inFlight === 0 && this.runtimePool.get(pooled.key) === pooled) {
      this.armIdleTimer(pooled)
    }
    return client
  }

  private armIdleTimer(pooled: PooledClientEntry): void {
    if (pooled.idleTimer) {
      clearTimeout(pooled.idleTimer)
    }
    pooled.idleTimer = setTimeout(() => {
      if (!pooled.closed && pooled.inFlight === 0) {
        void this.evictPooledEntry(pooled)
      }
    }, this.runtimePoolIdleMs)
    pooled.idleTimer.unref?.()
  }

  private evictPooledEntry(pooled: PooledClientEntry): Promise<void> {
    if (this.runtimePool.get(pooled.key) === pooled) {
      this.runtimePool.delete(pooled.key)
    }
    if (pooled.idleTimer) {
      clearTimeout(pooled.idleTimer)
      pooled.idleTimer = undefined
    }
    if (pooled.closePromise) {
      return pooled.closePromise
    }
    pooled.closed = true
    const closePromise = (async () => {
      if (pooled.client) {
        await pooled.client.close().catch(() => undefined)
      } else if (pooled.transport) {
        await pooled.transport.close().catch(() => undefined)
      }
    })().finally(() => {
      this.pendingCloses.delete(closePromise)
    })
    pooled.closePromise = closePromise
    this.pendingCloses.add(closePromise)
    return closePromise
  }

  private async withPooledClient<T>(
    entry: LoadedMcpServerEntry,
    cwd: string,
    options: ExtensionMcpCallOptions | undefined,
    fn: (client: McpClient, timeoutMs: number, signal: AbortSignal | undefined) => Promise<T>
  ): Promise<T> {
    if (options?.signal?.aborted) {
      throw new McpExtensionError(
        'MCP_TIMEOUT',
        `MCP server "${entry.name}" request timed out or was cancelled.`
      )
    }
    this.ensureHostPath()

    const callTimeoutMs =
      options?.timeoutMs ??
      (entry.config.timeout !== undefined ? entry.config.timeout * 1000 : DEFAULT_RUNTIME_TIMEOUT_MS)
    const serverTimeoutMs =
      entry.config.timeout !== undefined ? entry.config.timeout * 1000 : DEFAULT_RUNTIME_TIMEOUT_MS
    const poolKey = this.runtimePoolKey(entry, cwd)
    let pooled = this.runtimePool.get(poolKey)
    if (!pooled || pooled.closed) {
      const next: PooledClientEntry = {
        key: poolKey,
        serverName: entry.name,
        connectPromise: undefined as unknown as Promise<McpClient>,
        connected: false,
        inFlight: 0,
        closed: false
      }
      next.connectPromise = this.connectPooledEntry(next, entry, cwd, serverTimeoutMs).catch((err) => {
        void this.evictPooledEntry(next)
        throw err
      })
      pooled = next
      this.runtimePool.set(poolKey, pooled)
    }

    if (pooled.idleTimer) {
      clearTimeout(pooled.idleTimer)
      pooled.idleTimer = undefined
    }
    pooled.inFlight += 1

    const controller = new AbortController()
    let timedOut = false
    const timer =
      callTimeoutMs > 0
        ? setTimeout(() => {
            timedOut = true
            controller.abort()
          }, callTimeoutMs)
        : undefined
    const onCallerAbort = (): void => controller.abort()
    options?.signal?.addEventListener('abort', onCallerAbort, { once: true })

    let client: McpClient | undefined
    try {
      client = await raceWithAbort(pooled.connectPromise, controller.signal)
      return await fn(client, callTimeoutMs, controller.signal)
    } catch (err) {
      const aborted = timedOut || Boolean(options?.signal?.aborted)
      if (this.isAuthFailure(err)) {
        void this.evictPooledEntry(pooled)
      } else if (this.isTimeoutOrAbort(err, aborted)) {
        if (client?.connectionState === 'closed') {
          void this.evictPooledEntry(pooled)
        }
      } else if (
        err instanceof McpConnectionClosedError ||
        err instanceof McpSessionExpiredError ||
        !(err instanceof McpError)
      ) {
        void this.evictPooledEntry(pooled)
      }
      throw this.toMcpExtensionError(err, entry.name, aborted)
    } finally {
      if (timer) clearTimeout(timer)
      options?.signal?.removeEventListener('abort', onCallerAbort)
      pooled.inFlight = Math.max(0, pooled.inFlight - 1)
      if (
        !pooled.closed &&
        pooled.connected &&
        pooled.inFlight === 0 &&
        this.runtimePool.get(poolKey) === pooled
      ) {
        this.armIdleTimer(pooled)
      }
    }
  }

  /** Purely static snapshot of MCP config & stored OAuth state (spawns zero processes). */
  getState(context: {
    projectPath: string | null
    projectTrusted: boolean
    builtinMcpEnabled: boolean
    replacedBy?: string
  }): PiMcpState {
    const loaded = loadPiMcpConfig({
      agentDir: this.agentDir,
      projectPath: context.projectPath,
      projectTrusted: context.projectTrusted
    })

    const servers: PiMcpServerStatus[] = loaded.servers.map((entry) => {
      const enabled = entry.config.enabled !== false
      const exposure = entry.config.exposure ?? 'codemode'
      const oauth = usesOAuth(entry.config)
      const hasStoredOAuthCredentials =
        oauth && 'url' in entry.config
          ? this.authStore.hasTokens(entry.name, entry.config.url)
          : false
      const authProvider = 'url' in entry.config ? entry.config.auth?.provider : undefined
      const cached = enabled ? this.probeCache.get(this.cacheKey(entry)) : undefined

      const connectionState: PiMcpConnectionState = !enabled
        ? 'disabled'
        : cached?.connectionState ?? 'idle'

      const tools: PiMcpToolInfo[] = (cached?.tools ?? []).map((tool) => {
        const effectiveExposure = getMcpToolExposure(entry.config, tool.name)
        return {
          name: tool.name,
          ...(tool.description ? { description: firstLine(tool.description) } : {}),
          effectiveExposure,
          overridden: effectiveExposure !== exposure
        }
      })

      return {
        name: entry.name,
        scope: entry.scope,
        source: entry.source,
        ...(entry.overridePath ? { overridePath: entry.overridePath } : {}),
        enabled,
        exposure,
        ...(entry.config.toolExposure ? { toolExposure: { ...entry.config.toolExposure } } : {}),
        ...(entry.config.description ? { description: entry.config.description } : {}),
        transportSummary: describeTransport(entry.config),
        config: rawConfigToInput(entry.config),
        connectionState,
        ...(cached?.error ? { error: cached.error } : {}),
        ...(cached?.stderrTail ? { stderrTail: cached.stderrTail } : {}),
        tools,
        hasResources: cached?.hasResources ?? false,
        usesOAuth: oauth,
        hasStoredOAuthCredentials,
        ...(authProvider ? { authProvider } : {})
      }
    })

    return {
      globalConfigPath: loaded.globalConfigPath,
      ...(loaded.projectConfigPath ? { projectConfigPath: loaded.projectConfigPath } : {}),
      hasProject: Boolean(context.projectPath),
      projectTrusted: context.projectTrusted,
      builtinMcpEnabled: context.builtinMcpEnabled,
      ...(context.replacedBy ? { replacedBy: context.replacedBy } : {}),
      autoEnableCodemode: loaded.autoEnableCodemode,
      servers,
      errors: loaded.errors
    }
  }

  /** Connects on explicit user click to check status, tools, resources, and errors. */
  async probeServers(context: {
    projectPath: string | null
    projectTrusted: boolean
    builtinMcpEnabled: boolean
    replacedBy?: string
    serverName?: string
  }): Promise<PiMcpState> {
    this.ensureHostPath()
    const loaded = loadPiMcpConfig({
      agentDir: this.agentDir,
      projectPath: context.projectPath,
      projectTrusted: context.projectTrusted
    })

    const targets = loaded.servers.filter((entry) => {
      if (entry.config.enabled === false) return false
      if (context.serverName && entry.name !== context.serverName) return false
      return true
    })

    const cwd = context.projectPath ?? this.agentDir
    await Promise.all(targets.map((entry) => this.probeSingleServer(entry, cwd)))

    return this.getState(context)
  }

  private async probeSingleServer(entry: LoadedMcpServerEntry, cwd: string): Promise<void> {
    const controller = new AbortController()
    this.activeProbeControllers.add(controller)
    const timeoutMs = (entry.config.timeout ?? 60) * 1000
    const effectiveTimeout = Math.min(timeoutMs, PROBE_TIMEOUT_MS)
    const timer = setTimeout(() => controller.abort(), effectiveTimeout)

    let challenge: OAuthChallenge | undefined
    let transport: McpTransport | undefined
    let stdioTransport: StdioTransport | undefined
    let client: McpClient | undefined

    try {
      const built = await this.createTransport(entry, cwd, (nextChallenge) => {
        challenge = nextChallenge
      })
      transport = built.transport
      stdioTransport = built.stdioTransport

      const protocol = entry.config.protocol === '2026-07-28' ? '2026-07-28' : 'auto'
      client = new McpClient({
        name: 'pi',
        version: PI_SDK_VERSION,
        protocol: protocol === '2026-07-28' ? STATELESS_PROTOCOL_VERSION : 'auto',
        requestTimeoutMs: effectiveTimeout,
        connectTimeoutMs: effectiveTimeout
      })

      try {
        await client.connect(transport)
      } catch (err) {
        if (protocol === 'auto' && err instanceof McpInitializeRejectedError) {
          await client.close().catch(() => undefined)
          const retryBuilt = await this.createTransport(entry, cwd, (nextChallenge) => {
            challenge = nextChallenge
          })
          transport = retryBuilt.transport
          stdioTransport = retryBuilt.stdioTransport
          client = new McpClient({
            name: 'pi',
            version: PI_SDK_VERSION,
            protocol: STATELESS_PROTOCOL_VERSION,
            requestTimeoutMs: effectiveTimeout,
            connectTimeoutMs: effectiveTimeout
          })
          await client.connect(transport)
        } else {
          throw err
        }
      }

      const tools: Array<{ name: string; description?: string }> = []
      if (client.serverCapabilities?.tools !== undefined) {
        const listed = await client.listTools({
          signal: controller.signal,
          timeoutMs: effectiveTimeout
        })
        for (const tool of listed) {
          tools.push({ name: tool.name, description: tool.description })
        }
      }

      let hasResources = false
      if (client.serverCapabilities?.resources !== undefined) {
        try {
          const resources = await client.listResources({
            signal: controller.signal,
            timeoutMs: effectiveTimeout
          })
          hasResources = resources.length > 0
          if (!hasResources) {
            const templates = await client
              .listResourceTemplates({
                signal: controller.signal,
                timeoutMs: effectiveTimeout
              })
              .catch(() => [])
            hasResources = templates.length > 0
          }
        } catch (err) {
          if (!(err instanceof McpError)) {
            hasResources = false
          }
        }
      }

      this.probeCache.set(this.cacheKey(entry), {
        connectionState: 'connected',
        tools,
        hasResources
      })
    } catch (err) {
      const stderr = (stdioTransport?.stderr ?? '').slice(-STDERR_TAIL_CHARS).trim()
      if (
        err instanceof McpOAuthAuthorizationRequiredError ||
        err instanceof McpAuthRequiredError
      ) {
        const provider = 'url' in entry.config ? entry.config.auth?.provider : undefined
        this.probeCache.set(this.cacheKey(entry), {
          connectionState: 'needs-auth',
          error: provider
            ? `Provider "${provider}" requires sign-in in Settings → Providers.`
            : 'Sign in to authorize this MCP server.',
          tools: [],
          hasResources: false,
          ...(challenge ? { challenge } : {})
        })
      } else {
        const message = err instanceof Error ? err.message : String(err)
        this.probeCache.set(this.cacheKey(entry), {
          connectionState: 'failed',
          error: message,
          ...(stderr ? { stderrTail: stderr } : {}),
          tools: [],
          hasResources: false
        })
      }
    } finally {
      clearTimeout(timer)
      this.activeProbeControllers.delete(controller)
      if (client) {
        await client.close().catch(() => undefined)
      } else if (transport) {
        await transport.close().catch(() => undefined)
      }
    }
  }

  private async createTransport(
    entry: LoadedMcpServerEntry,
    cwd: string,
    onChallenge: (challenge: OAuthChallenge) => void
  ): Promise<{
    transport: McpTransport
    stdioTransport?: StdioTransport
  }> {
    const { config, name } = entry
    if ('url' in config) {
      const headers: Record<string, string> = {}
      for (const [key, value] of Object.entries(config.headers ?? {})) {
        headers[key] = resolveConfigStringValue(value, `MCP server "${name}" header "${key}"`)
      }

      if (config.auth?.provider) {
        const runtime = await this.authManager.getRuntime()
        const auth = await runtime.getAuth(config.auth.provider).catch(() => undefined)
        if (auth?.auth.apiKey) {
          headers.Authorization = `Bearer ${auth.auth.apiKey}`
        }
      }

      const authProvider = usesOAuth(config)
        ? createMcpAuthProvider({
            serverUrl: config.url,
            store: this.authStore.forServer(name, config.url),
            settings: () => oauthSettingsFromConfig(config),
            onChallenge,
            ...PI_CLIENT_IDENTITY
          })
        : undefined

      return {
        transport: new StreamableHttpTransport({
          url: config.url,
          headers,
          authProvider
        })
      }
    }

    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(config.env ?? {})) {
      env[key] = resolveConfigStringValue(value, `MCP server "${name}" env "${key}"`)
    }

    const transport = new StdioTransport({
      command: expandHome(config.command),
      args: config.args?.map(expandHome),
      cwd: path.resolve(cwd, expandHome(config.cwd ?? '.')),
      env,
      stderr: 'pipe'
    })
    return {
      transport,
      stdioTransport: transport
    }
  }

  saveServer(options: {
    projectPath: string | null
    projectTrusted: boolean
    name: string
    scope: PiPackageScope
    config: PiMcpServerConfigInput
    previousName?: string
  }): void {
    if (options.scope === 'project') {
      if (!options.projectPath) throw new Error('No project is currently open.')
      if (!options.projectTrusted) {
        throw new Error('Trust this project’s .pi/ folder before editing project MCP servers.')
      }
    }
    const filePath =
      options.scope === 'project'
        ? path.join(options.projectPath!, '.pi', 'mcp.json')
        : path.join(this.agentDir, 'mcp.json')

    savePiMcpServer({
      filePath,
      name: options.name,
      scope: options.scope,
      config: options.config,
      previousName: options.previousName
    })
    this.invalidateCacheForName(options.name)
    if (options.previousName) this.invalidateCacheForName(options.previousName)
  }

  removeServer(options: {
    projectPath: string | null
    projectTrusted: boolean
    name: string
    scope: PiPackageScope
  }): boolean {
    if (options.scope === 'project') {
      if (!options.projectPath) throw new Error('No project is currently open.')
      if (!options.projectTrusted) {
        throw new Error('Trust this project’s .pi/ folder before editing project MCP servers.')
      }
    }
    const filePath =
      options.scope === 'project'
        ? path.join(options.projectPath!, '.pi', 'mcp.json')
        : path.join(this.agentDir, 'mcp.json')

    const removed = removePiMcpServer(filePath, options.name)
    this.invalidateCacheForName(options.name)
    return removed
  }

  patchServer(options: {
    projectPath: string | null
    projectTrusted: boolean
    name: string
    patch: PiMcpServerPatch
    asProjectOverride?: boolean
  }): void {
    const loaded = loadPiMcpConfig({
      agentDir: this.agentDir,
      projectPath: options.projectPath,
      projectTrusted: options.projectTrusted
    })
    const entry = loaded.servers.find((s) => s.name === options.name)
    if (!entry) {
      throw new Error(`No MCP server named "${options.name}".`)
    }

    if (options.asProjectOverride) {
      if (!options.projectPath || !options.projectTrusted) {
        throw new Error('Trust this project’s .pi/ folder before saving a project override.')
      }
      const projectPath = path.join(options.projectPath, '.pi', 'mcp.json')
      patchPiMcpServer({
        filePath: projectPath,
        name: options.name,
        patch: options.patch,
        asOverride: true
      })
    } else {
      const targetPath = entry.overridePath ?? entry.source
      if (entry.scope === 'project' && !options.projectTrusted) {
        throw new Error('Trust this project’s .pi/ folder before editing project MCP servers.')
      }
      patchPiMcpServer({
        filePath: targetPath,
        name: options.name,
        patch: options.patch,
        asOverride: entry.overridePath !== undefined
      })
    }

    this.invalidateCacheForName(options.name)
  }

  setAutoEnableCodemode(options: {
    projectPath: string | null
    projectTrusted: boolean
    scope: PiPackageScope
    value: boolean | null
  }): void {
    if (options.scope === 'project') {
      if (!options.projectPath) throw new Error('No project is currently open.')
      if (!options.projectTrusted) {
        throw new Error('Trust this project’s .pi/ folder before editing project MCP settings.')
      }
    }
    const filePath =
      options.scope === 'project'
        ? path.join(options.projectPath!, '.pi', 'mcp.json')
        : path.join(this.agentDir, 'mcp.json')
    setPiMcpAutoEnableCodemode(filePath, options.value)
  }

  async startOAuthLogin(options: {
    projectPath: string | null
    projectTrusted: boolean
    serverName: string
  }): Promise<{ flowId: string }> {
    const loaded = loadPiMcpConfig({
      agentDir: this.agentDir,
      projectPath: options.projectPath,
      projectTrusted: options.projectTrusted
    })
    const entry = loaded.servers.find((s) => s.name === options.serverName)
    if (!entry) {
      throw new Error(`No MCP server named "${options.serverName}".`)
    }
    if (!usesOAuth(entry.config)) {
      throw new Error(
        `MCP server "${options.serverName}" does not use OAuth (only HTTP servers without an Authorization header or provider auth use OAuth).`
      )
    }

    // Cancel any previous login flow for the same server.
    for (const existing of [...this.activeOAuthFlows.values()]) {
      if (existing.serverName === options.serverName) {
        existing.controller.abort()
        this.activeOAuthFlows.delete(existing.flowId)
      }
    }

    const flowId = randomUUID()
    const controller = new AbortController()
    const flow: ActiveOAuthFlow = {
      flowId,
      serverName: entry.name,
      controller
    }
    this.activeOAuthFlows.set(flowId, flow)

    const httpConfig = entry.config
    const cachedChallenge = this.probeCache.get(this.cacheKey(entry))?.challenge

    void (async () => {
      let callback: Awaited<ReturnType<typeof listenForLoopbackSignIn>>['callback'] | undefined
      try {
        this.emitAuthEvent({
          flowId,
          serverName: entry.name,
          type: 'status',
          message: 'Contacting authorization server…'
        })

        const settings = oauthSettingsFromConfig(httpConfig)
        const store = this.authStore.forServer(entry.name, httpConfig.url)
        const listening = await listenForLoopbackSignIn({
          serverUrl: httpConfig.url,
          store,
          settings,
          clientMetadataDocuments: PI_CLIENT_METADATA_DOCUMENTS
        })
        callback = listening.callback

        const signInOpts = {
          serverUrl: httpConfig.url,
          store,
          settings,
          redirectUrl: listening.redirectUrl,
          challenge: cachedChallenge,
          signal: controller.signal,
          ...PI_CLIENT_IDENTITY
        }

        const authorization = await startMcpSignIn(signInOpts)
        if (authorization.kind !== 'authorized') {
          this.emitAuthEvent({
            flowId,
            serverName: entry.name,
            type: 'auth_url',
            url: authorization.authorizationUrl,
            message: 'Approve access in your browser, or paste the redirected URL below.'
          })
          if (this.openExternal) {
            void Promise.resolve(this.openExternal(authorization.authorizationUrl)).catch(() => {})
          }

          const response = await waitForLoopbackSignIn({
            callback,
            authorization,
            promptForRedirectUrl: (promptSignal) =>
              new Promise<string | undefined>((resolve) => {
                if (promptSignal.aborted) {
                  resolve(undefined)
                  return
                }
                const onAbort = (): void => {
                  flow.submitRedirect = undefined
                  resolve(undefined)
                }
                promptSignal.addEventListener('abort', onAbort, { once: true })
                flow.submitRedirect = (redirectUrl: string) => {
                  promptSignal.removeEventListener('abort', onAbort)
                  flow.submitRedirect = undefined
                  resolve(redirectUrl)
                }
              }),
            signal: controller.signal
          })

          this.emitAuthEvent({
            flowId,
            serverName: entry.name,
            type: 'status',
            message: 'Exchanging authorization code…'
          })
          await completeMcpSignIn({ ...signInOpts, authorization, response })
        }

        this.invalidateCacheForName(entry.name)
        this.emitAuthEvent({
          flowId,
          serverName: entry.name,
          type: 'done',
          message: `Signed in to "${entry.name}".`
        })
      } catch (err) {
        if (controller.signal.aborted || err instanceof McpSignInCancelledError) {
          this.emitAuthEvent({
            flowId,
            serverName: entry.name,
            type: 'cancelled',
            message: 'Sign-in cancelled.'
          })
        } else {
          this.emitAuthEvent({
            flowId,
            serverName: entry.name,
            type: 'error',
            message: err instanceof Error ? err.message : String(err)
          })
        }
      } finally {
        await callback?.close().catch(() => undefined)
        if (this.activeOAuthFlows.get(flowId) === flow) {
          this.activeOAuthFlows.delete(flowId)
        }
      }
    })()

    return { flowId }
  }

  submitOAuthRedirect(flowId: string, redirectUrl: string): void {
    const flow = this.activeOAuthFlows.get(flowId)
    flow?.submitRedirect?.(redirectUrl.trim())
  }

  cancelOAuthLogin(flowId: string): void {
    const flow = this.activeOAuthFlows.get(flowId)
    if (!flow) return
    flow.controller.abort()
    this.activeOAuthFlows.delete(flowId)
  }

  logoutServer(options: {
    projectPath: string | null
    projectTrusted: boolean
    serverName: string
  }): boolean {
    const loaded = loadPiMcpConfig({
      agentDir: this.agentDir,
      projectPath: options.projectPath,
      projectTrusted: options.projectTrusted
    })
    const entry = loaded.servers.find((s) => s.name === options.serverName)
    if (!entry || !('url' in entry.config)) return false
    const removed = this.authStore.remove(entry.name, entry.config.url)
    this.invalidateCacheForName(entry.name)
    return removed
  }

  async closeProbes(): Promise<void> {
    for (const controller of [...this.activeProbeControllers]) {
      controller.abort()
    }
    this.activeProbeControllers.clear()
  }

  async dispose(): Promise<void> {
    await this.closeProbes()
    for (const flow of [...this.activeOAuthFlows.values()]) {
      flow.controller.abort()
    }
    this.activeOAuthFlows.clear()
    const evictions = [...this.runtimePool.values()].map((entry) => this.evictPooledEntry(entry))
    await Promise.all([...evictions, ...this.pendingCloses])
  }

  private invalidateCacheForName(name: string): void {
    const prefix = `${name}\0`
    for (const key of [...this.probeCache.keys()]) {
      if (key.startsWith(prefix)) {
        this.probeCache.delete(key)
      }
    }
    for (const entry of [...this.runtimePool.values()]) {
      if (entry.serverName === name) {
        void this.evictPooledEntry(entry)
      }
    }
  }

  private emitAuthEvent(event: PiMcpAuthFlowEvent): void {
    try {
      this.onAuthFlowEvent?.(event)
    } catch {
      // Isolate listener errors.
    }
  }
}
