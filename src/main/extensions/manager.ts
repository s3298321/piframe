/**
 * Unified Pi + piframe Extension Manager.
 *
 * Discovers standard Pi extensions from:
 *   1. Configured global & (if trusted) project Pi packages (`DefaultPackageManager`)
 *   2. Global `<agentDir>/extensions/`
 *   3. Vault-local `<vault>/.pi/extensions/` (strictly when vault trust is `'approved'`)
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
  PiPackageInfo,
  PiPackageScope,
  PiframeChatBlockContribution,
  PiframeExtensionDescriptor,
  PiframeExtensionEvent,
  PiframeFileHandlerContribution,
  PiframeWorkspaceContribution
} from '../../shared/types'
import { ensurePiAgentPaths } from '../pi/agent-dir'
import { inspectExtensionDirectory, type ParsedPiframeManifest } from './manifest'
import { toExtensionModuleUrl } from './protocol'

export type BackendRpcHandler = (params: unknown) => Promise<unknown> | unknown

export interface PiframeMainContext {
  extensionId: string
  extensionDir: string
  vaultPath: string | null
  registerRpc: (method: string, handler: BackendRpcHandler) => void
  emit: (event: string, payload?: unknown) => void
}

export interface PiframeGlobalHostBridge {
  readonly apiVersion: 1
  getVaultPath: () => string | null
  registerBackend: (extensionId: string, handlers: Record<string, BackendRpcHandler>) => () => void
  emit: (extensionId: string, event: string, payload?: unknown) => void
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
  vaultPath: string | null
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
  private currentVaultPath: string | null = null
  private descriptors: PiframeExtensionDescriptor[] = []
  private readonly rootDirById = new Map<string, string>()
  private readonly rpcHandlers = new Map<string, Map<string, BackendRpcHandler>>()
  private readonly loadedBackends: LoadedBackend[] = []
  private readonly eventListeners = new Set<(event: PiframeExtensionEvent) => void>()
  private readonly changeListeners = new Set<(extensions: PiframeExtensionDescriptor[]) => void>()
  private lifecycleQueue: Promise<void> = Promise.resolve()

  constructor() {
    this.installGlobalHostBridge()
  }

  private installGlobalHostBridge(): void {
    globalThis.__PIFRAME__ = {
      apiVersion: 1,
      getVaultPath: () => this.currentVaultPath,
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
      }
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

  /**
   * Re-scans global & (if trusted) vault-local Pi extensions, reloads any declared `piframe.main`
   * backend modules, and notifies listeners. Concurrent calls are serialized so overlapping
   * startup/vault-open reloads never interleave `disposeBackends()` and `loadMainBackend()`.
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
    this.currentVaultPath = input.vaultPath
    this.rootDirById.clear()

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
    for (const res of input.resolvedPaths?.extensions ?? []) {
      if (!res.enabled) continue
      const scope: PiPackageScope = res.metadata.scope === 'project' ? 'project' : 'user'
      if (scope === 'project' && !input.projectTrusted) continue
      if (!existsSync(res.path)) continue

      const rootDir = res.metadata.packageRoot
        ? safeRealpath(res.metadata.packageRoot)
        : findPackageRootForResource(res.path, res.metadata.baseDir)
      candidates.push({
        rootDir,
        scope,
        source: res.metadata.source || res.path,
        hasPiEntryHint: true
      })
    }

    // 3. Global `<agentDir>/extensions/`
    collectLooseExtensionCandidates(globalExtDir, 'user', candidates)

    // 4. Vault-local `<vault>/.pi/extensions/` (only when trusted)
    if (input.vaultPath && input.projectTrusted) {
      collectLooseExtensionCandidates(
        path.join(input.vaultPath, '.pi', 'extensions'),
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
        const descriptor: PiframeExtensionDescriptor = {
          id,
          name: path.basename(candidate.source),
          scope: candidate.scope,
          source: candidate.source,
          rootDir: candidate.rootDir,
          hasPiExtension: true,
          hasPiframeManifest: false,
          hasBackend: false,
          fileHandlers: [],
          workspaces: [],
          chatBlocks: []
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

      const descriptor: PiframeExtensionDescriptor = {
        id: meta.id,
        name: meta.name,
        ...(meta.version ? { version: meta.version } : {}),
        scope: candidate.scope,
        source: candidate.source,
        rootDir: candidate.rootDir,
        hasPiExtension: hasPi,
        hasPiframeManifest: meta.piframe !== null,
        hasBackend: Boolean(meta.piframe?.main),
        fileHandlers,
        workspaces,
        chatBlocks,
        ...(meta.error ? { error: meta.error } : {})
      }

      if (!byId.has(meta.id) || candidate.scope === 'project') {
        byId.set(meta.id, { descriptor, manifest: meta.piframe })
      }
    }

    const nextDescriptors: PiframeExtensionDescriptor[] = []
    for (const [id, entry] of byId.entries()) {
      this.rootDirById.set(id, entry.descriptor.rootDir)

      if (entry.manifest?.main) {
        try {
          await this.loadMainBackend(id, entry.descriptor.rootDir, entry.manifest.main)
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
      this.currentVaultPath = null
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

  private async loadMainBackend(
    extensionId: string,
    rootDir: string,
    mainRelPath: string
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
      vaultPath: this.currentVaultPath,
      registerRpc: (method, handler) => {
        this.getOrCreateRpcMap(extensionId).set(method, handler)
      },
      emit: (event, payload) => {
        this.emitExtensionEvent({ extensionId, event, payload })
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

  private async disposeBackends(): Promise<void> {
    const toDispose = this.loadedBackends.splice(0, this.loadedBackends.length)
    for (const backend of toDispose) {
      try {
        await backend.dispose?.()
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
