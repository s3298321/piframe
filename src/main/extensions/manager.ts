/**
 * Unified Pi + piframe Extension Manager.
 *
 * Discovers standard Pi extensions from:
 *   1. Configured global & (if trusted) project Pi packages (`DefaultPackageManager`)
 *   2. Global `<agentDir>/extensions/`
 *   3. Project-local `<project>/.pi/extensions/` (strictly when project trust is `'approved'`)
 *
 * Parses optional `"piframe"` manifests (ignored by vanilla `pi` TUI), resolves
 * `piframe-ext://` ESM URLs for fileHandlers/workspaces/chatBlocks, loads optional
 * `piframe.main` backend modules, and installs `globalThis.__PIFRAME__` so standard
 * Pi extensions can progressively enhance piframe while staying 100% TUI-compatible.
 */

import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ResolvedPaths } from '@earendil-works/pi-coding-agent'
import type {
  ExtensionMcpCallOptions,
  ExtensionMcpServerSummary,
  ExtensionMcpToolCallResult,
  ExtensionMcpToolDescriptor,
  ExtensionSecretStatus,
  ExtensionSettingsReadScope,
  ExtensionSettingsScope,
  ExtensionSettingsTarget,
  FileBinaryWriteResult,
  FileBytesResult,
  FileStatResult,
  FileTextResult,
  FileWriteResult,
  NavigationEntry,
  PiPackageInfo,
  PiPackageScope,
  PiframeActiveWorkspaceState,
  PiframeChatBlockContribution,
  PiframeExtensionDescriptor,
  PiframeExtensionEvent,
  PiframeExtensionSettingsChangedEvent,
  PiframeFileHandlerContribution,
  PiframeFileLayerContribution,
  PiframeNavigationOptions,
  PiframeNavigationResult,
  PiframeSettingsTabContribution,
  PiframeTitleBarItemContribution,
  PiframeWorkspaceContribution,
  PiframeWorkspaceNavigationRequest,
  PiframeWorkspaceSummary,
  PiframeWorkspaceTarget,
  ProjectFileLayerStatus
} from '../../shared/types'
import { ensurePiAgentPaths } from '../pi/agent-dir'
import { McpExtensionError } from '../pi/mcp-service'
import { UNREGISTERED_FILE_LAYER_STATUS, type ProjectFileLayer } from '../project/file-layer'
import type { FileTreeContextActionProvider } from '../project/manager'
import { inspectExtensionDirectory, type ParsedPiframeManifest } from './manifest'
import { toExtensionModuleUrl } from './protocol'
import { ExtensionSettingsStore } from './settings-store'

export type {
  ExtensionMcpCallOptions,
  ExtensionMcpServerSummary,
  ExtensionMcpToolCallResult,
  ExtensionMcpToolDescriptor
}

export type BackendRpcHandler = (params: unknown) => Promise<unknown> | unknown

export interface ExtensionBackendSettingsApi {
  getAll: (
    scope?: ExtensionSettingsReadScope,
    target?: ExtensionSettingsTarget
  ) => Record<string, unknown>
  get: (
    key: string,
    scope?: ExtensionSettingsReadScope,
    target?: ExtensionSettingsTarget
  ) => unknown
  set: (
    key: string,
    value: unknown,
    scope?: ExtensionSettingsScope,
    target?: ExtensionSettingsTarget
  ) => void
  delete: (
    key: string,
    scope?: ExtensionSettingsScope,
    target?: ExtensionSettingsTarget
  ) => void
  reset: (scope?: ExtensionSettingsScope, target?: ExtensionSettingsTarget) => void
  getSecretStatus: (
    key: string,
    envVar?: string,
    target?: ExtensionSettingsTarget
  ) => ExtensionSecretStatus
  listSecrets: (target?: ExtensionSettingsTarget) => ExtensionSecretStatus[]
  setSecret: (
    key: string,
    value: string,
    target?: ExtensionSettingsTarget
  ) => ExtensionSecretStatus
  deleteSecret: (key: string, target?: ExtensionSettingsTarget) => void
  resolveSecret: (
    key: string,
    envVar?: string,
    target?: ExtensionSettingsTarget
  ) => string | undefined
  onChange: (handler: (event: PiframeExtensionSettingsChangedEvent) => void) => () => void
}

export interface ExtensionBackendFilesApi {
  stat: (relPath: string) => FileStatResult
  readText: (relPath: string) => FileTextResult
  readBytes: (relPath: string) => FileBytesResult
  writeText: (relPath: string, content: string, expectedHash?: string | null) => FileWriteResult
  writeBytes: (
    relPath: string,
    bytes: Uint8Array,
    expectedHash?: string | null
  ) => FileBinaryWriteResult
}

export type ProjectFileLayerRegistration = Omit<ProjectFileLayer, 'extensionId' | 'promptEntryUrl'> & {
  extensionId?: string
  promptEntryUrl?: string | null
}

export interface ExtensionBackendServicesApi {
  register: (name: string, handlers: Record<string, BackendRpcHandler>) => () => void
  has: (name: string) => boolean
  list: () => string[]
  call: <T = unknown>(name: string, method: string, params?: unknown) => Promise<T>
  onChanged: (cb: (services: string[]) => void) => () => void
}

export interface ExtensionBackendFileLayerApi {
  getStatus: () => ProjectFileLayerStatus
  onStatusChanged: (cb: (status: ProjectFileLayerStatus) => void) => () => void
  lock: () => void
}

export interface PiframeProjectPort {
  files: ExtensionBackendFilesApi
  setFileLayer: (layer: ProjectFileLayer | null) => void
  getFileLayerStatus?: () => ProjectFileLayerStatus
  onFileLayerStatusChanged?: (listener: (status: ProjectFileLayerStatus) => void) => () => void
  lockFileLayer?: () => void
  registerContextActionProvider?: (
    extensionId: string,
    provider: FileTreeContextActionProvider
  ) => () => void
}

export interface PiframeSystemPort {
  onResume: (handler: () => void) => () => void
}

export interface ExtensionBackendMcpApi {
  listServers: () => ExtensionMcpServerSummary[]
  listTools: (
    serverName: string,
    options?: ExtensionMcpCallOptions
  ) => Promise<ExtensionMcpToolDescriptor[]>
  callTool: (
    serverName: string,
    toolName: string,
    args?: Record<string, unknown>,
    options?: ExtensionMcpCallOptions
  ) => Promise<ExtensionMcpToolCallResult>
}

export interface PiframeMcpPort {
  listServers: () => ExtensionMcpServerSummary[]
  listTools: (
    serverName: string,
    options?: ExtensionMcpCallOptions
  ) => Promise<ExtensionMcpToolDescriptor[]>
  callTool: (
    serverName: string,
    toolName: string,
    args?: Record<string, unknown>,
    options?: ExtensionMcpCallOptions
  ) => Promise<ExtensionMcpToolCallResult>
}

export interface PiframeMainContext {
  extensionId: string
  extensionDir: string
  projectPath: string | null
  registerRpc: (method: string, handler: BackendRpcHandler) => void
  emit: (event: string, payload?: unknown) => void
  settings: ExtensionBackendSettingsApi
  files: ExtensionBackendFilesApi
  services: ExtensionBackendServicesApi
  fileLayer: ExtensionBackendFileLayerApi
  mcp: ExtensionBackendMcpApi
  registerFileLayer: (layer: ProjectFileLayerRegistration) => () => void
  registerFileTreeContextActions: (provider: FileTreeContextActionProvider) => () => void
  onSystemResume: (handler: () => void) => () => void
}

export interface PiframeHostNavigationBridgeApi {
  listWorkspaces: (options?: { includeHidden?: boolean }) => PiframeWorkspaceSummary[]
  getActiveWorkspace: (options?: { sessionId?: string }) => PiframeActiveWorkspaceState | null
  openFile: (
    relPath: string,
    options?: PiframeNavigationOptions
  ) => Promise<PiframeNavigationResult<{ path: string; kind: 'file' | 'folder' }>>
  openWorkspace: (
    target: PiframeWorkspaceTarget,
    options?: PiframeNavigationOptions
  ) => Promise<
    PiframeNavigationResult<{ workspaceId: string; label: string; extensionId?: string }>
  >
  navigateWorkspace: <TState = unknown>(
    req: PiframeWorkspaceNavigationRequest,
    options?: PiframeNavigationOptions
  ) => Promise<PiframeNavigationResult<TState>>
}

export interface PiframeNavigationPort {
  getActiveFile: (options?: { sessionId?: string }) => { path: string } | null
  getNavigationHistory: (limit?: number) => NavigationEntry[]
  listWorkspaces?: (options?: { includeHidden?: boolean }) => PiframeWorkspaceSummary[]
  getActiveWorkspace?: (options?: { sessionId?: string }) => PiframeActiveWorkspaceState | null
  openFile?: (
    relPath: string,
    options?: PiframeNavigationOptions
  ) => Promise<PiframeNavigationResult<{ path: string; kind: 'file' | 'folder' }>>
  openWorkspace?: (
    target: PiframeWorkspaceTarget,
    options?: PiframeNavigationOptions
  ) => Promise<
    PiframeNavigationResult<{ workspaceId: string; label: string; extensionId?: string }>
  >
  navigateWorkspace?: <TState = unknown>(
    req: PiframeWorkspaceNavigationRequest,
    options?: PiframeNavigationOptions
  ) => Promise<PiframeNavigationResult<TState>>
}

export interface PiframeExtensionManagerOptions {
  navigation?: PiframeNavigationPort
  project?: PiframeProjectPort
  system?: PiframeSystemPort
  mcp?: PiframeMcpPort
  piframeHomeDir?: string
}

export interface PiframeGlobalHostBridge {
  readonly apiVersion: 2
  getProjectPath: () => string | null
  getActiveFile: (options?: { sessionId?: string }) => { path: string } | null
  getNavigationHistory: (limit?: number) => NavigationEntry[]
  navigation: PiframeHostNavigationBridgeApi
  registerBackend: (extensionId: string, handlers: Record<string, BackendRpcHandler>) => () => void
  emit: (extensionId: string, event: string, payload?: unknown) => void
  getSettings: (extensionId: string) => ExtensionBackendSettingsApi
}

declare global {
  // eslint-disable-next-line no-var
  var __PIFRAME__: PiframeGlobalHostBridge | undefined
}

interface DiscoveredCandidate {
  rootDir: string
  scope: PiPackageScope
  source: string
  hasPiEntryHint: boolean
}

interface LoadedBackend {
  extensionId: string
  dispose?: () => Promise<void> | void
}

export interface ExtensionDiscoveryInput {
  agentDir?: string
  piframeHomeDir?: string
  projectPath: string | null
  projectTrusted: boolean
  configuredPackages?: PiPackageInfo[]
  resolvedPaths?: ResolvedPaths | null
}

function safeRealpath(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

function isStandaloneJsTsFile(name: string): boolean {
  const lower = name.toLowerCase()
  return (
    (lower.endsWith('.ts') || lower.endsWith('.js') || lower.endsWith('.mjs')) &&
    !lower.endsWith('.d.ts')
  )
}

function collectLooseExtensionCandidates(
  dirPath: string,
  scope: PiPackageScope,
  out: DiscoveredCandidate[]
): void {
  if (!existsSync(dirPath)) return
  let entries
  try {
    entries = readdirSync(dirPath, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const full = path.join(dirPath, entry.name)
    let stat
    try {
      stat = statSync(full)
    } catch {
      continue
    }
    if (stat.isDirectory()) {
      out.push({
        rootDir: safeRealpath(full),
        scope,
        source: full,
        hasPiEntryHint: false
      })
    } else if (stat.isFile() && isStandaloneJsTsFile(entry.name)) {
      out.push({
        rootDir: safeRealpath(dirPath),
        scope,
        source: full,
        hasPiEntryHint: true
      })
    }
  }
}

function findPackageRootForResource(filePath: string, stopAtDir?: string): string {
  let current = statSync(filePath).isDirectory() ? filePath : path.dirname(filePath)
  const stopReal = stopAtDir ? safeRealpath(stopAtDir) : null

  for (let depth = 0; depth < 5; depth += 1) {
    if (
      existsSync(path.join(current, 'package.json')) ||
      existsSync(path.join(current, 'piframe.json'))
    ) {
      return safeRealpath(current)
    }
    if (stopReal && safeRealpath(current) === stopReal) {
      break
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }

  return safeRealpath(statSync(filePath).isDirectory() ? filePath : path.dirname(filePath))
}

export class PiframeExtensionManager {
  private reloadVersion = 0
  private currentProjectPath: string | null = null
  private descriptors: PiframeExtensionDescriptor[] = []
  private readonly rootDirById = new Map<string, string>()
  private readonly rpcHandlers = new Map<string, Map<string, BackendRpcHandler>>()
  private readonly loadedBackends: LoadedBackend[] = []
  private readonly fileLayerDisposers: Array<() => void> = []
  private readonly contextActionDisposers: Array<() => void> = []
  private readonly fileLayerStatusDisposers: Array<() => void> = []
  private readonly systemResumeDisposers: Array<() => void> = []
  private readonly services = new Map<
    string,
    { extensionId: string; handlers: Record<string, BackendRpcHandler> }
  >()
  private readonly serviceChangeListeners = new Set<(services: string[]) => void>()
  private readonly serviceListenerDisposers: Array<() => void> = []
  private readonly serviceDisposers: Array<() => void> = []
  private activeFileLayer: ProjectFileLayer | null = null
  private readonly eventListeners = new Set<(event: PiframeExtensionEvent) => void>()
  private readonly changeListeners = new Set<(extensions: PiframeExtensionDescriptor[]) => void>()
  private readonly settingsStore: ExtensionSettingsStore
  private navigationPort: PiframeNavigationPort | null = null
  private projectPort: PiframeProjectPort | null = null
  private systemPort: PiframeSystemPort | null = null
  private mcpPort: PiframeMcpPort | null = null
  private lifecycleQueue: Promise<void> = Promise.resolve()

  constructor(options?: PiframeExtensionManagerOptions) {
    this.navigationPort = options?.navigation ?? null
    this.projectPort = options?.project ?? null
    this.systemPort = options?.system ?? null
    this.mcpPort = options?.mcp ?? null
    this.settingsStore = new ExtensionSettingsStore({ piframeHomeDir: options?.piframeHomeDir })
    this.installGlobalHostBridge()
  }

  setNavigationPort(port: PiframeNavigationPort | null): void {
    this.navigationPort = port
  }

  setProjectPort(port: PiframeProjectPort | null): void {
    this.projectPort = port
  }

  setMcpPort(port: PiframeMcpPort | null): void {
    this.mcpPort = port
  }

  private installGlobalHostBridge(): void {
    globalThis.__PIFRAME__ = {
      apiVersion: 2,
      getProjectPath: () => this.currentProjectPath,
      getActiveFile: (options) => this.navigationPort?.getActiveFile(options) ?? null,
      getNavigationHistory: (limit) => this.navigationPort?.getNavigationHistory(limit) ?? [],
      navigation: {
        listWorkspaces: (options) => this.navigationPort?.listWorkspaces?.(options) ?? [],
        getActiveWorkspace: (options) =>
          this.navigationPort?.getActiveWorkspace?.(options) ?? null,
        openFile: async (relPath, options) => {
          if (!this.navigationPort?.openFile) {
            return { ok: false, error: 'Host navigation is unavailable.' }
          }
          return this.navigationPort.openFile(relPath, options)
        },
        openWorkspace: async (target, options) => {
          if (!this.navigationPort?.openWorkspace) {
            return { ok: false, error: 'Host navigation is unavailable.' }
          }
          return this.navigationPort.openWorkspace(target, options)
        },
        navigateWorkspace: async <TState = unknown>(
          req: PiframeWorkspaceNavigationRequest,
          options?: PiframeNavigationOptions
        ): Promise<PiframeNavigationResult<TState>> => {
          if (!this.navigationPort?.navigateWorkspace) {
            return { ok: false, error: 'Host navigation is unavailable.' }
          }
          return this.navigationPort.navigateWorkspace<TState>(req, options)
        }
      },
      registerBackend: (extensionId, handlers) => {
        const map = this.getOrCreateRpcMap(extensionId)
        for (const [method, fn] of Object.entries(handlers)) {
          map.set(method, fn)
        }
        return () => {
          const existing = this.rpcHandlers.get(extensionId)
          if (!existing) return
          for (const method of Object.keys(handlers)) {
            if (existing.get(method) === handlers[method]) {
              existing.delete(method)
            }
          }
        }
      },
      emit: (extensionId, event, payload) => {
        this.emitExtensionEvent({ extensionId, event, payload })
      },
      getSettings: (extensionId) => this.createBackendSettingsApi(extensionId)
    }
  }

  getSettingsStore(): ExtensionSettingsStore {
    return this.settingsStore
  }

  onSettingsChanged(
    handler: (event: PiframeExtensionSettingsChangedEvent) => void
  ): () => void {
    return this.settingsStore.onChange(handler)
  }

  createBackendSettingsApi(extensionId: string): ExtensionBackendSettingsApi {
    return {
      getAll: (scope, target) => this.settingsStore.getAll(extensionId, scope, target),
      get: (key, scope, target) => this.settingsStore.get(extensionId, key, scope, target),
      set: (key, value, scope, target) =>
        this.settingsStore.set(extensionId, key, value, scope, target),
      delete: (key, scope, target) => this.settingsStore.delete(extensionId, key, scope, target),
      reset: (scope, target) => this.settingsStore.reset(extensionId, scope, target),
      getSecretStatus: (key, envVar, target) =>
        this.settingsStore.getSecretStatus(extensionId, key, envVar, target),
      listSecrets: (target) => this.settingsStore.listSecrets(extensionId, target),
      setSecret: (key, value, target) =>
        this.settingsStore.setSecret(extensionId, key, value, target),
      deleteSecret: (key, target) => this.settingsStore.deleteSecret(extensionId, key, target),
      resolveSecret: (key, envVar, target) =>
        this.settingsStore.resolveSecret(extensionId, key, envVar, target),
      onChange: (handler) =>
        this.settingsStore.onChange((event) => {
          if (event.extensionId === extensionId) {
            handler(event)
          }
        })
    }
  }

  getExtensions(): PiframeExtensionDescriptor[] {
    return this.descriptors
  }

  getExtensionRootDir(extensionId: string): string | null {
    return this.rootDirById.get(extensionId) ?? null
  }

  getReloadVersion(): number {
    return this.reloadVersion
  }

  onEvent(handler: (event: PiframeExtensionEvent) => void): () => void {
    this.eventListeners.add(handler)
    return () => {
      this.eventListeners.delete(handler)
    }
  }

  onExtensionsChanged(handler: (extensions: PiframeExtensionDescriptor[]) => void): () => void {
    this.changeListeners.add(handler)
    return () => {
      this.changeListeners.delete(handler)
    }
  }

  async callBackend(extensionId: string, method: string, params?: unknown): Promise<unknown> {
    const extHandlers = this.rpcHandlers.get(extensionId)
    const handler = extHandlers?.get(method)
    if (!handler) {
      throw new Error(`Extension '${extensionId}' does not expose backend method '${method}'.`)
    }
    return await handler(params)
  }

  hasService(serviceName: string): boolean {
    return this.services.has(serviceName)
  }

  listServices(): string[] {
    return [...this.services.keys()].sort()
  }

  async callService<T = unknown>(
    serviceName: string,
    method: string,
    params?: unknown
  ): Promise<T> {
    const entry = this.services.get(serviceName)
    if (!entry) {
      throw new Error(`Service '${serviceName}' is not registered.`)
    }
    const handler = Object.prototype.hasOwnProperty.call(entry.handlers, method)
      ? entry.handlers[method]
      : undefined
    if (typeof handler !== 'function') {
      throw new Error(`Service '${serviceName}' does not expose method '${method}'.`)
    }
    return (await handler(params)) as T
  }

  onServicesChanged(listener: (services: string[]) => void): () => void {
    this.serviceChangeListeners.add(listener)
    return () => {
      this.serviceChangeListeners.delete(listener)
    }
  }

  /**
   * Re-scans global & (if trusted) project-local Pi extensions, reloads any declared `piframe.main`
   * backend modules, and notifies listeners. Concurrent calls are serialized so overlapping
   * startup/project-open reloads never interleave `disposeBackends()` and `loadMainBackend()`.
   */
  async reload(input: ExtensionDiscoveryInput): Promise<PiframeExtensionDescriptor[]> {
    return this.enqueueLifecycle(() => this.reloadInternal(input))
  }

  private enqueueLifecycle<T>(task: () => Promise<T>): Promise<T> {
    const run = this.lifecycleQueue.then(task, task)
    this.lifecycleQueue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async reloadInternal(
    input: ExtensionDiscoveryInput
  ): Promise<PiframeExtensionDescriptor[]> {
    await this.disposeBackends()
    this.reloadVersion += 1
    this.currentProjectPath = input.projectPath
    this.rootDirById.clear()
    this.settingsStore.updateContext({
      agentDir: input.agentDir,
      piframeHomeDir: input.piframeHomeDir,
      projectPath: input.projectPath,
      projectTrusted: input.projectTrusted
    })

    const { extensionsDir: globalExtDir } = ensurePiAgentPaths(input.agentDir)
    const candidates: DiscoveredCandidate[] = []

    // 1. Configured Pi packages (`installedPath` from DefaultPackageManager)
    for (const pkg of input.configuredPackages ?? []) {
      if (pkg.scope === 'project' && !input.projectTrusted) continue
      if (!pkg.installedPath || !existsSync(pkg.installedPath)) continue
      candidates.push({
        rootDir: safeRealpath(pkg.installedPath),
        scope: pkg.scope,
        source: pkg.source,
        hasPiEntryHint: true
      })
    }

    // 2. Resolved extension resources from DefaultPackageManager.resolve()
    // Collect both enabled and disabled Pi extension entries so disabled extensions stay visible
    // in Settings → Extensions (with `enabled: false`) and can be re-enabled in `settings.json`.
    const resolvedByKey = new Map<
      string,
      {
        enabledCount: number
        totalCount: number
        piResourcePaths: string[]
        origin: 'package' | 'top-level'
        packageSource?: string
      }
    >()

    const recordResolved = (
      key: string,
      res: NonNullable<ExtensionDiscoveryInput['resolvedPaths']>['extensions'][number]
    ): void => {
      const existing = resolvedByKey.get(key)
      const origin: 'package' | 'top-level' =
        res.metadata.origin === 'package' ? 'package' : 'top-level'
      const packageSource = origin === 'package' ? res.metadata.source : undefined
      if (existing) {
        existing.totalCount += 1
        if (res.enabled) existing.enabledCount += 1
        if (!existing.piResourcePaths.includes(res.path)) {
          existing.piResourcePaths.push(res.path)
        }
        if (origin === 'package' && packageSource) {
          existing.origin = 'package'
          existing.packageSource = packageSource
        }
      } else {
        resolvedByKey.set(key, {
          enabledCount: res.enabled ? 1 : 0,
          totalCount: 1,
          piResourcePaths: [res.path],
          origin,
          ...(packageSource ? { packageSource } : {})
        })
      }
    }

    for (const res of input.resolvedPaths?.extensions ?? []) {
      const scope: PiPackageScope = res.metadata.scope === 'project' ? 'project' : 'user'
      if (scope === 'project' && !input.projectTrusted) continue
      if (res.path.startsWith('builtin:') || !existsSync(res.path)) continue

      const rootDir = res.metadata.packageRoot
        ? safeRealpath(res.metadata.packageRoot)
        : findPackageRootForResource(res.path, res.metadata.baseDir)
      const realResPath = safeRealpath(res.path)
      recordResolved(rootDir, res)
      recordResolved(realResPath, res)

      candidates.push({
        rootDir,
        scope,
        source: res.metadata.source || res.path,
        hasPiEntryHint: true
      })
    }

    // 3. Global `<agentDir>/extensions/`
    collectLooseExtensionCandidates(globalExtDir, 'user', candidates)

    // 4. Project-local `<project>/.pi/extensions/` (only when trusted)
    if (input.projectPath && input.projectTrusted) {
      collectLooseExtensionCandidates(
        path.join(input.projectPath, '.pi', 'extensions'),
        'project',
        candidates
      )
    }

    // Deduplicate by rootDir (for standalone files living directly in extensions/, key by source path)
    const seenKeys = new Set<string>()
    const byId = new Map<
      string,
      {
        descriptor: PiframeExtensionDescriptor
        manifest: ParsedPiframeManifest | null
      }
    >()

    for (const candidate of candidates) {
      const isLooseFile = existsSync(candidate.source) && statSync(candidate.source).isFile()
      const dedupeKey = isLooseFile ? safeRealpath(candidate.source) : candidate.rootDir
      if (seenKeys.has(dedupeKey)) continue
      seenKeys.add(dedupeKey)

      if (isLooseFile) {
        const stem = path.basename(candidate.source, path.extname(candidate.source))
        const id = stem.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
        const resolvedMeta = resolvedByKey.get(dedupeKey)
        const enabled = resolvedMeta ? resolvedMeta.enabledCount > 0 : true
        const descriptor: PiframeExtensionDescriptor = {
          id,
          name: path.basename(candidate.source),
          scope: candidate.scope,
          source: candidate.source,
          rootDir: candidate.rootDir,
          enabled,
          ...(resolvedMeta ? { piResourcePaths: resolvedMeta.piResourcePaths } : {}),
          origin: resolvedMeta?.origin ?? 'top-level',
          ...(resolvedMeta?.packageSource ? { packageSource: resolvedMeta.packageSource } : {}),
          hasPiExtension: true,
          hasPiframeManifest: false,
          hasBackend: false,
          fileHandlers: [],
          workspaces: [],
          chatBlocks: [],
          settingsTabs: [],
          titleBarItems: []
        }
        // Project overrides user if same ID.
        if (!byId.has(id) || candidate.scope === 'project') {
          byId.set(id, { descriptor, manifest: null })
        }
        continue
      }

      const meta = inspectExtensionDirectory(candidate.rootDir)
      const hasPi = meta.hasPiExtension || candidate.hasPiEntryHint
      if (!hasPi && !meta.piframe && !meta.error) {
        continue
      }

      const fileHandlers: PiframeFileHandlerContribution[] = (meta.piframe?.fileHandlers ?? []).map(
        (fh) => ({
          extensionId: meta.id,
          id: fh.id,
          label: fh.label,
          extensions: fh.extensions,
          ...(fh.filenames ? { filenames: fh.filenames } : {}),
          ...(fh.extensionless ? { extensionless: true } : {}),
          ...(fh.priority ? { priority: fh.priority } : {}),
          entryUrl: toExtensionModuleUrl(meta.id, fh.entry, this.reloadVersion)
        })
      )

      const workspaces: PiframeWorkspaceContribution[] = (meta.piframe?.workspaces ?? []).map(
        (ws) => ({
          extensionId: meta.id,
          id: ws.id,
          label: ws.label,
          ...(ws.icon
            ? { iconUrl: toExtensionModuleUrl(meta.id, ws.icon, this.reloadVersion) }
            : {}),
          entryUrl: toExtensionModuleUrl(meta.id, ws.entry, this.reloadVersion),
          ...(ws.order !== undefined ? { order: ws.order } : {})
        })
      )

      const chatBlocks: PiframeChatBlockContribution[] = (meta.piframe?.chatBlocks ?? []).map(
        (cb) => ({
          extensionId: meta.id,
          id: cb.id,
          ...(cb.toolNames ? { toolNames: cb.toolNames } : {}),
          ...(cb.customTypes ? { customTypes: cb.customTypes } : {}),
          ...(cb.requestTypes ? { requestTypes: cb.requestTypes } : {}),
          entryUrl: toExtensionModuleUrl(meta.id, cb.entry, this.reloadVersion)
        })
      )

      const settingsTabs: PiframeSettingsTabContribution[] = (
        meta.piframe?.settingsTabs ?? []
      ).map((st) => ({
        extensionId: meta.id,
        id: st.id,
        tabKey: `ext:${meta.id}:${st.id}`,
        label: st.label,
        ...(st.icon
          ? { iconUrl: toExtensionModuleUrl(meta.id, st.icon, this.reloadVersion) }
          : {}),
        entryUrl: toExtensionModuleUrl(meta.id, st.entry, this.reloadVersion)
      }))

      const titleBarItems: PiframeTitleBarItemContribution[] = (
        meta.piframe?.titleBarItems ?? []
      ).map((tb) => ({
        extensionId: meta.id,
        id: tb.id,
        itemKey: `${meta.id}:${tb.id}`,
        label: tb.label,
        entryUrl: toExtensionModuleUrl(meta.id, tb.entry, this.reloadVersion),
        windows: tb.windows,
        ...(tb.order !== undefined ? { order: tb.order } : {})
      }))

      const fileLayer: PiframeFileLayerContribution | undefined = meta.piframe?.fileLayer
        ? {
            extensionId: meta.id,
            id: meta.piframe.fileLayer.id,
            label: meta.piframe.fileLayer.label,
            promptEntryUrl: toExtensionModuleUrl(
              meta.id,
              meta.piframe.fileLayer.promptEntry,
              this.reloadVersion
            )
          }
        : undefined

      const resolvedMeta = resolvedByKey.get(candidate.rootDir)
      const enabled = resolvedMeta ? resolvedMeta.enabledCount > 0 : true

      const descriptor: PiframeExtensionDescriptor = {
        id: meta.id,
        name: meta.name,
        ...(meta.description ? { description: meta.description } : {}),
        ...(meta.version ? { version: meta.version } : {}),
        scope: candidate.scope,
        source: candidate.source,
        rootDir: candidate.rootDir,
        enabled,
        ...(resolvedMeta ? { piResourcePaths: resolvedMeta.piResourcePaths } : {}),
        origin: resolvedMeta?.origin ?? 'top-level',
        ...(resolvedMeta?.packageSource ? { packageSource: resolvedMeta.packageSource } : {}),
        hasPiExtension: hasPi,
        hasPiframeManifest: meta.piframe !== null,
        hasBackend: Boolean(meta.piframe?.main),
        fileHandlers,
        workspaces,
        chatBlocks,
        settingsTabs,
        titleBarItems,
        ...(fileLayer ? { fileLayer } : {}),
        ...(meta.error ? { error: meta.error } : {})
      }

      if (!byId.has(meta.id) || candidate.scope === 'project') {
        byId.set(meta.id, { descriptor, manifest: meta.piframe })
      }
    }

    const nextDescriptors: PiframeExtensionDescriptor[] = []
    for (const [id, entry] of byId.entries()) {
      this.rootDirById.set(id, entry.descriptor.rootDir)

      if (entry.descriptor.enabled !== false && entry.manifest?.main) {
        try {
          await this.loadMainBackend(
            id,
            entry.descriptor.rootDir,
            entry.manifest.main,
            entry.descriptor.fileLayer?.promptEntryUrl ?? null
          )
        } catch (err) {
          entry.descriptor.error = `Backend failed to load: ${(err as Error).message}`
          entry.descriptor.hasBackend = false
        }
      }

      nextDescriptors.push(entry.descriptor)
    }

    nextDescriptors.sort((a, b) => a.name.localeCompare(b.name))
    this.descriptors = nextDescriptors

    for (const listener of this.changeListeners) {
      try {
        listener(this.descriptors)
      } catch {
        // Isolate listener failures.
      }
    }

    return this.descriptors
  }

  async dispose(): Promise<void> {
    return this.enqueueLifecycle(async () => {
      await this.disposeBackends()
      this.descriptors = []
      this.rootDirById.clear()
      this.currentProjectPath = null
      this.settingsStore.clearProjectContext()
    })
  }

  private getOrCreateRpcMap(extensionId: string): Map<string, BackendRpcHandler> {
    let map = this.rpcHandlers.get(extensionId)
    if (!map) {
      map = new Map()
      this.rpcHandlers.set(extensionId, map)
    }
    return map
  }

  private createBackendFilesApi(): ExtensionBackendFilesApi {
    const requirePort = (): ExtensionBackendFilesApi => {
      if (!this.projectPort) {
        throw new Error('Project file API is unavailable in this host runtime.')
      }
      return this.projectPort.files
    }
    return {
      stat: (relPath) => requirePort().stat(relPath),
      readText: (relPath) => requirePort().readText(relPath),
      readBytes: (relPath) => requirePort().readBytes(relPath),
      writeText: (relPath, content, expectedHash) =>
        requirePort().writeText(relPath, content, expectedHash),
      writeBytes: (relPath, bytes, expectedHash) =>
        requirePort().writeBytes(relPath, bytes, expectedHash)
    }
  }

  private createBackendMcpApi(): ExtensionBackendMcpApi {
    const requirePort = (): PiframeMcpPort => {
      if (!this.mcpPort) {
        throw new McpExtensionError(
          'MCP_UNAVAILABLE',
          'MCP service is unavailable in this host runtime.'
        )
      }
      return this.mcpPort
    }
    return {
      listServers: () => this.mcpPort?.listServers() ?? [],
      listTools: async (serverName, options) => requirePort().listTools(serverName, options),
      callTool: async (serverName, toolName, args, options) =>
        requirePort().callTool(serverName, toolName, args, options)
    }
  }

  private async loadMainBackend(
    extensionId: string,
    rootDir: string,
    mainRelPath: string,
    promptEntryUrl: string | null = null
  ): Promise<void> {
    const absPath = path.resolve(rootDir, mainRelPath)
    const moduleUrl = `${pathToFileURL(absPath).href}?v=${this.reloadVersion}`
    const mod = (await import(/* @vite-ignore */ moduleUrl)) as {
      default?: (ctx: PiframeMainContext) => Promise<(() => void | Promise<void>) | void> | (() => void | Promise<void>) | void
      activate?: (ctx: PiframeMainContext) => Promise<(() => void | Promise<void>) | void> | (() => void | Promise<void>) | void
      deactivate?: () => Promise<void> | void
    }

    const init = typeof mod.default === 'function' ? mod.default : mod.activate
    if (typeof init !== 'function') {
      throw new Error(`piframe.main module '${mainRelPath}' must export a default or activate function.`)
    }

    const ctx: PiframeMainContext = {
      extensionId,
      extensionDir: rootDir,
      projectPath: this.currentProjectPath,
      registerRpc: (method, handler) => {
        this.getOrCreateRpcMap(extensionId).set(method, handler)
      },
      emit: (event, payload) => {
        this.emitExtensionEvent({ extensionId, event, payload })
      },
      settings: this.createBackendSettingsApi(extensionId),
      files: this.createBackendFilesApi(),
      services: {
        register: (name, handlers) => this.registerServiceInternal(extensionId, name, handlers),
        has: (name) => this.hasService(name),
        list: () => this.listServices(),
        call: <T = unknown>(name: string, method: string, params?: unknown) =>
          this.callService<T>(name, method, params),
        onChanged: (cb) => {
          const unsub = this.onServicesChanged(cb)
          let disposed = false
          const cleanup = (): void => {
            if (disposed) return
            disposed = true
            unsub()
          }
          this.serviceListenerDisposers.push(cleanup)
          return cleanup
        }
      },
      fileLayer: {
        getStatus: () =>
          this.projectPort?.getFileLayerStatus?.() ?? { ...UNREGISTERED_FILE_LAYER_STATUS },
        onStatusChanged: (cb) => {
          if (!this.projectPort?.onFileLayerStatusChanged) {
            return () => {}
          }
          const unsub = this.projectPort.onFileLayerStatusChanged(cb)
          let disposed = false
          const cleanup = (): void => {
            if (disposed) return
            disposed = true
            unsub()
          }
          this.fileLayerStatusDisposers.push(cleanup)
          return cleanup
        },
        lock: () => {
          this.projectPort?.lockFileLayer?.()
        }
      },
      mcp: this.createBackendMcpApi(),
      registerFileLayer: (layerInput) => {
        const resolvedPromptUrl = layerInput.promptEntryUrl ?? promptEntryUrl
        const resolvedLayer = new Proxy(layerInput as ProjectFileLayer, {
          get(target, prop) {
            if (prop === 'extensionId') return extensionId
            if (prop === 'promptEntryUrl') return resolvedPromptUrl
            const val = Reflect.get(target, prop, target)
            return typeof val === 'function' ? val.bind(target) : val
          }
        })
        this.activeFileLayer = resolvedLayer
        this.projectPort?.setFileLayer(resolvedLayer)
        let disposed = false
        const unregister = (): void => {
          if (disposed) return
          disposed = true
          if (this.activeFileLayer === resolvedLayer) {
            this.activeFileLayer = null
            this.projectPort?.setFileLayer(null)
          }
        }
        this.fileLayerDisposers.push(unregister)
        return unregister
      },
      registerFileTreeContextActions: (provider) => {
        if (!this.projectPort?.registerContextActionProvider) {
          return () => {}
        }
        const unregister = this.projectPort.registerContextActionProvider(extensionId, provider)
        let disposed = false
        const cleanup = (): void => {
          if (disposed) return
          disposed = true
          unregister()
        }
        this.contextActionDisposers.push(cleanup)
        return cleanup
      },
      onSystemResume: (handler) => {
        if (!this.systemPort?.onResume) {
          return () => {}
        }
        const unsub = this.systemPort.onResume(handler)
        let disposed = false
        const cleanup = (): void => {
          if (disposed) return
          disposed = true
          unsub()
        }
        this.systemResumeDisposers.push(cleanup)
        return cleanup
      }
    }

    const maybeDispose = await init(ctx)
    const dispose =
      typeof maybeDispose === 'function'
        ? maybeDispose
        : typeof mod.deactivate === 'function'
          ? mod.deactivate
          : undefined

    this.loadedBackends.push({ extensionId, dispose })
  }

  private registerServiceInternal(
    extensionId: string,
    rawName: string,
    handlers: Record<string, BackendRpcHandler>
  ): () => void {
    const name = rawName.trim()
    if (!name) {
      throw new Error('Service name must be a non-empty string.')
    }
    const entry = { extensionId, handlers: { ...handlers } }
    this.services.set(name, entry)
    this.emitServicesChanged()
    let disposed = false
    const unregister = (): void => {
      if (disposed) return
      disposed = true
      if (this.services.get(name) === entry) {
        this.services.delete(name)
        this.emitServicesChanged()
      }
    }
    this.serviceDisposers.push(unregister)
    return unregister
  }

  private emitServicesChanged(): void {
    const snapshot = this.listServices()
    for (const listener of this.serviceChangeListeners) {
      try {
        listener(snapshot)
      } catch {
        // Isolate listener failures.
      }
    }
  }

  private async disposeBackends(): Promise<void> {
    const layerDisposers = this.fileLayerDisposers.splice(0, this.fileLayerDisposers.length)
    for (const unregister of layerDisposers) {
      try {
        unregister()
      } catch {
        // Best-effort cleanup.
      }
    }
    const ctxActionDisposers = this.contextActionDisposers.splice(
      0,
      this.contextActionDisposers.length
    )
    for (const unregister of ctxActionDisposers) {
      try {
        unregister()
      } catch {
        // Best-effort cleanup.
      }
    }
    const statusDisposers = this.fileLayerStatusDisposers.splice(
      0,
      this.fileLayerStatusDisposers.length
    )
    for (const unregister of statusDisposers) {
      try {
        unregister()
      } catch {
        // Best-effort cleanup.
      }
    }
    const resumeDisposers = this.systemResumeDisposers.splice(
      0,
      this.systemResumeDisposers.length
    )
    for (const unregister of resumeDisposers) {
      try {
        unregister()
      } catch {
        // Best-effort cleanup.
      }
    }
    const serviceListenerDisposers = this.serviceListenerDisposers.splice(
      0,
      this.serviceListenerDisposers.length
    )
    for (const unregister of serviceListenerDisposers) {
      try {
        unregister()
      } catch {
        // Best-effort cleanup.
      }
    }
    const toDispose = this.loadedBackends.splice(0, this.loadedBackends.length)
    for (const backend of toDispose) {
      try {
        await backend.dispose?.()
      } catch {
        // Best-effort cleanup.
      }
    }
    const svcDisposers = this.serviceDisposers.splice(0, this.serviceDisposers.length)
    for (const unregister of svcDisposers) {
      try {
        unregister()
      } catch {
        // Best-effort cleanup.
      }
    }
    this.rpcHandlers.clear()
  }

  private emitExtensionEvent(event: PiframeExtensionEvent): void {
    for (const listener of this.eventListeners) {
      try {
        listener(event)
      } catch {
        // Isolate listener failures.
      }
    }
  }
}
