/**
 * Main-process MCP configuration, on-demand server probing, and Pi-compatible OAuth service.
 *
 * - `getState()` is strictly static: reads `~/.pi/agent/mcp.json`, trusted `<vault>/.pi/mcp.json`,
 *   and `~/.pi/agent/mcp-auth.json` without spawning stdio processes or making network calls.
 * - `probeServers()` connects on explicit user request, inspects live state, tools, resources,
 *   and errors/stderr, then immediately closes temporary probe transports so no child processes leak.
 * - OAuth sign-in/sign-out uses `@earendil-works/pi-mcp/oauth` with Pi's exact client identity
 *   (`clientName: "pi"`, `https://pi.dev/oauth`) and `<agentDir>/mcp-auth.json` key format
 *   (`${mcpNamespace(name)}|${normalizedUrl}`), making sign-ins 100% interchangeable with `pi` CLI.
 */

import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  McpAuthRequiredError,
  McpClient,
  McpError,
  McpInitializeRejectedError,
  mcpNamespace,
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
  PiMcpAuthFlowEvent,
  PiMcpConnectionState,
  PiMcpServerConfigInput,
  PiMcpServerPatch,
  PiMcpServerStatus,
  PiMcpState,
  PiMcpToolInfo,
  PiPackageScope
} from '../../shared/types'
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
const PI_CLIENT_METADATA_DOCUMENTS = {
  baseUrl: 'https://pi.dev/oauth',
  listsRedirectUrl: isClientMetadataDocumentCallback
}
const PI_CLIENT_IDENTITY = {
  clientName: 'pi',
  clientMetadataDocuments: PI_CLIENT_METADATA_DOCUMENTS
}

interface ProbeSnapshot {
  connectionState: PiMcpConnectionState
  error?: string
  stderrTail?: string
  tools: Array<{ name: string; description?: string }>
  hasResources: boolean
  challenge?: OAuthChallenge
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

/** Pi-compatible `mcp-auth.json` credential store sharing keys & format with `pi` CLI. */
export class PiMcpAuthStore {
  private readonly filePath: string

  constructor(agentDir: string) {
    this.filePath = path.join(agentDir, 'mcp-auth.json')
  }

  private readAll(): Record<string, McpOAuthState> {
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

  private writeAll(states: Record<string, McpOAuthState>): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 })
    writeFileSync(this.filePath, `${JSON.stringify(states, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600
    })
    try {
      chmodSync(this.filePath, 0o600)
    } catch {
      // Best-effort on platforms without POSIX chmod.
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
    const { key, legacyKey } = storeKeys(name, serverUrl)
    const states = this.readAll()
    const target = key in states ? key : legacyKey in states ? legacyKey : undefined
    if (!target) return false
    delete states[target]
    this.writeAll(states)
    return true
  }

  forServer(name: string, serverUrl: string): McpOAuthServerStore {
    const { key, legacyKey } = storeKeys(name, serverUrl)
    return {
      load: () => {
        const states = this.readAll()
        if (states[key] || !states[legacyKey]) {
          return states[key]
        }
        const migrated = states[legacyKey]
        states[key] = migrated
        delete states[legacyKey]
        this.writeAll(states)
        return migrated
      },
      save: (state: McpOAuthState) => {
        const states = this.readAll()
        states[key] = state
        this.writeAll(states)
      },
      withRefreshLock: async <T>(fn: () => Promise<T>): Promise<T> => fn()
    }
  }
}

export class PiMcpService {
  private readonly agentDir: string
  private readonly authManager: PiAuthManager
  private readonly openExternal?: (url: string) => Promise<void> | void
  private readonly onAuthFlowEvent?: (event: PiMcpAuthFlowEvent) => void
  private readonly authStore: PiMcpAuthStore
  private readonly probeCache = new Map<string, ProbeSnapshot>()
  private readonly activeProbeControllers = new Set<AbortController>()
  private readonly activeOAuthFlows = new Map<string, ActiveOAuthFlow>()

  constructor(options: PiMcpServiceOptions) {
    this.agentDir = options.agentDir
    this.authManager = options.authManager
    this.openExternal = options.openExternal
    this.onAuthFlowEvent = options.onAuthFlowEvent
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

  /** Purely static snapshot of MCP config & stored OAuth state (spawns zero processes). */
  getState(context: {
    vaultPath: string | null
    projectTrusted: boolean
    builtinMcpEnabled: boolean
    replacedBy?: string
  }): PiMcpState {
    const loaded = loadPiMcpConfig({
      agentDir: this.agentDir,
      vaultPath: context.vaultPath,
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
      hasVault: Boolean(context.vaultPath),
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
    vaultPath: string | null
    projectTrusted: boolean
    builtinMcpEnabled: boolean
    replacedBy?: string
    serverName?: string
  }): Promise<PiMcpState> {
    this.ensureHostPath()
    const loaded = loadPiMcpConfig({
      agentDir: this.agentDir,
      vaultPath: context.vaultPath,
      projectTrusted: context.projectTrusted
    })

    const targets = loaded.servers.filter((entry) => {
      if (entry.config.enabled === false) return false
      if (context.serverName && entry.name !== context.serverName) return false
      return true
    })

    const cwd = context.vaultPath ?? this.agentDir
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
    vaultPath: string | null
    projectTrusted: boolean
    name: string
    scope: PiPackageScope
    config: PiMcpServerConfigInput
    previousName?: string
  }): void {
    if (options.scope === 'project') {
      if (!options.vaultPath) throw new Error('No vault is currently open.')
      if (!options.projectTrusted) {
        throw new Error('Trust this vault’s .pi/ folder before editing vault MCP servers.')
      }
    }
    const filePath =
      options.scope === 'project'
        ? path.join(options.vaultPath!, '.pi', 'mcp.json')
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
    vaultPath: string | null
    projectTrusted: boolean
    name: string
    scope: PiPackageScope
  }): boolean {
    if (options.scope === 'project') {
      if (!options.vaultPath) throw new Error('No vault is currently open.')
      if (!options.projectTrusted) {
        throw new Error('Trust this vault’s .pi/ folder before editing vault MCP servers.')
      }
    }
    const filePath =
      options.scope === 'project'
        ? path.join(options.vaultPath!, '.pi', 'mcp.json')
        : path.join(this.agentDir, 'mcp.json')

    const removed = removePiMcpServer(filePath, options.name)
    this.invalidateCacheForName(options.name)
    return removed
  }

  patchServer(options: {
    vaultPath: string | null
    projectTrusted: boolean
    name: string
    patch: PiMcpServerPatch
    asProjectOverride?: boolean
  }): void {
    const loaded = loadPiMcpConfig({
      agentDir: this.agentDir,
      vaultPath: options.vaultPath,
      projectTrusted: options.projectTrusted
    })
    const entry = loaded.servers.find((s) => s.name === options.name)
    if (!entry) {
      throw new Error(`No MCP server named "${options.name}".`)
    }

    if (options.asProjectOverride) {
      if (!options.vaultPath || !options.projectTrusted) {
        throw new Error('Trust this vault’s .pi/ folder before saving a vault override.')
      }
      const projectPath = path.join(options.vaultPath, '.pi', 'mcp.json')
      patchPiMcpServer({
        filePath: projectPath,
        name: options.name,
        patch: options.patch,
        asOverride: true
      })
    } else {
      const targetPath = entry.overridePath ?? entry.source
      if (entry.scope === 'project' && !options.projectTrusted) {
        throw new Error('Trust this vault’s .pi/ folder before editing vault MCP servers.')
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
    vaultPath: string | null
    projectTrusted: boolean
    scope: PiPackageScope
    value: boolean | null
  }): void {
    if (options.scope === 'project') {
      if (!options.vaultPath) throw new Error('No vault is currently open.')
      if (!options.projectTrusted) {
        throw new Error('Trust this vault’s .pi/ folder before editing vault MCP settings.')
      }
    }
    const filePath =
      options.scope === 'project'
        ? path.join(options.vaultPath!, '.pi', 'mcp.json')
        : path.join(this.agentDir, 'mcp.json')
    setPiMcpAutoEnableCodemode(filePath, options.value)
  }

  async startOAuthLogin(options: {
    vaultPath: string | null
    projectTrusted: boolean
    serverName: string
  }): Promise<{ flowId: string }> {
    const loaded = loadPiMcpConfig({
      agentDir: this.agentDir,
      vaultPath: options.vaultPath,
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
    vaultPath: string | null
    projectTrusted: boolean
    serverName: string
  }): boolean {
    const loaded = loadPiMcpConfig({
      agentDir: this.agentDir,
      vaultPath: options.vaultPath,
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
  }

  private invalidateCacheForName(name: string): void {
    const prefix = `${name}\0`
    for (const key of [...this.probeCache.keys()]) {
      if (key.startsWith(prefix)) {
        this.probeCache.delete(key)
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
