/**
 * VaultManager: orchestrates opening a folder/vault with global settings/recents in
 * `~/.piframe/` (or `PIFRAME_HOME`), committable vault setting overrides in
 * `<vault>/.piframe/settings.json`, gitignored per-user UI state in `<vault>/.piframe/state.json`,
 * debounced recursive filesystem watching, and generic file primitives.
 */

import {
  existsSync,
  type FSWatcher,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  watch
} from 'node:fs'
import path from 'node:path'
import * as electron from 'electron'
import type {
  FileBinaryWriteResult,
  FileBytesResult,
  FileLayerActionResult,
  FileStatResult,
  FileTextResult,
  FileTreeContextAction,
  FileWriteContext,
  FileWriteResult,
  NavigationEntry,
  PiframeSettingKey,
  PiframeSettingsScope,
  ResolvedPiframeSettings,
  VaultFileLayerStatus,
  VaultInfo,
  VaultSettings,
  VaultState,
  VaultTreeNode,
  VaultWatchEvent
} from '../../shared/types'
import {
  UNREGISTERED_FILE_LAYER_STATUS,
  type VaultFileLayer,
  type VaultFileLayerAssetResult
} from './file-layer'
import {
  atomicWriteBytes,
  buildVaultTree,
  copyVaultEntry,
  createVaultFile,
  createVaultFolder,
  deleteVaultEntry,
  duplicateVaultEntry,
  importDroppedEntries,
  moveVaultEntry,
  readVaultBytes,
  readVaultText,
  renameVaultEntry,
  statVaultFile,
  TEMP_FILE_SUFFIX,
  writeVaultBytes,
  writeVaultText
} from './files'
import { applyGitignoreToTree } from './gitignore'
import {
  getRealVaultRoot,
  normalizeRelPath,
  resolveVaultPath,
  toAssetUrl,
  VaultPathError
} from './paths'
import {
  getRecentVaultsPath,
  getVaultSettingsPath,
  PIFRAME_VAULT_DIR,
  PiframeStateStore
} from './piframe-store'

const MAX_RECENT_VAULTS = 20
const DEFAULT_WATCH_DEBOUNCE_MS = 120
const PIFRAME_TMP_FILE_RE = /^\.piframe\/\.[^/]+\.tmp-/

export interface FileTreeContextActionProvider {
  getContextActions: (
    vaultPath: string,
    node: VaultTreeNode
  ) => FileTreeContextAction[] | Promise<FileTreeContextAction[]>
  /** Optional opt-in actions shown when right-clicking empty vault-root space in the file tree. */
  getRootContextActions?: (
    vaultPath: string
  ) => FileTreeContextAction[] | Promise<FileTreeContextAction[]>
  runContextAction: (
    vaultPath: string,
    actionId: string,
    logicalRelPath: string
  ) => Promise<FileLayerActionResult> | FileLayerActionResult
}

function namespaceContextActions(
  extensionId: string,
  actions: readonly FileTreeContextAction[]
): FileTreeContextAction[] {
  return actions.map((action) => ({
    ...action,
    id: `ext:${extensionId}:${action.id}`,
    ...(action.children ? { children: namespaceContextActions(extensionId, action.children) } : {})
  }))
}

function collectRawActionIds(actions: readonly FileTreeContextAction[], out: string[]): void {
  for (const action of actions) {
    out.push(action.id)
    if (action.children) collectRawActionIds(action.children, out)
  }
}

export interface VaultManagerOptions {
  /** Override for global piframe home directory (`PIFRAME_HOME` / `~/.piframe`). */
  piframeHomeDir?: string
  /** Debounce interval in milliseconds for `fs.watch` events. */
  watchDebounceMs?: number
  /** Optional override for `revealInFinder` (defaults to Electron `shell.showItemInFolder`). */
  showItemInFolder?: (fullPath: string) => void
}

interface ActiveVaultContext {
  vaultPath: string
  info: VaultInfo
}

function defaultShowItemInFolder(fullPath: string): void {
  const shellModule = (
    electron as unknown as { shell?: { showItemInFolder?: (p: string) => void } }
  ).shell
  if (shellModule && typeof shellModule.showItemInFolder === 'function') {
    shellModule.showItemInFolder(fullPath)
  }
}

export class VaultManager {
  private readonly piframeHomeDir?: string
  private readonly store: PiframeStateStore
  private readonly watchDebounceMs: number
  private readonly showItemInFolderFn: (fullPath: string) => void

  private active: ActiveVaultContext | null = null
  private watcher: FSWatcher | null = null
  private globalSettingsWatcher: FSWatcher | null = null
  private watchDebounceTimer: ReturnType<typeof setTimeout> | null = null
  private readonly pendingWatchPaths = new Set<string>()
  private readonly lastSelfWriteMtimeMs = new Map<string, number>()
  private lastSelfVaultSettingsMtimeMs: number | null = null
  private readonly watchListeners = new Set<(event: VaultWatchEvent) => void>()
  private readonly settingsListeners = new Set<(resolved: ResolvedPiframeSettings) => void>()
  private readonly fileLayerStatusListeners = new Set<(status: VaultFileLayerStatus) => void>()
  private fileLayer: VaultFileLayer | null = null
  private unsubFileLayerChange: (() => void) | null = null
  private readonly contextActionProviders = new Map<string, FileTreeContextActionProvider[]>()
  private readonly contextActionRoutes = new Map<string, FileTreeContextActionProvider>()

  constructor(options?: VaultManagerOptions) {
    this.piframeHomeDir = options?.piframeHomeDir
    this.store = new PiframeStateStore(options?.piframeHomeDir)
    this.watchDebounceMs = options?.watchDebounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS
    this.showItemInFolderFn = options?.showItemInFolder ?? defaultShowItemInFolder
  }

  open(vaultPath: string): VaultState {
    if (typeof vaultPath !== 'string' || vaultPath.trim().length === 0) {
      throw new VaultPathError('EINVAL', 'Vault path must not be empty.')
    }
    if (!existsSync(vaultPath) || !statSync(vaultPath).isDirectory()) {
      throw new VaultPathError('ENOENT', `Vault directory does not exist: ${vaultPath}`)
    }

    const realVaultPath = getRealVaultRoot(vaultPath)
    this.close()

    const info: VaultInfo = {
      path: realVaultPath,
      name: path.basename(realVaultPath),
      lastOpenedAt: Date.now()
    }

    this.active = {
      vaultPath: realVaultPath,
      info
    }
    this.store.invalidateVaultCache(realVaultPath)

    this.store.invalidateGlobalCache()
    this.recordRecentVault(info)
    this.startWatcher(realVaultPath)

    const { settings } = this.store.getMergedSettings(realVaultPath)
    const tree = this.buildEffectiveTree(realVaultPath)

    this.emitFileLayerStatusChanged()

    return {
      vault: info,
      settings,
      tree
    }
  }

  close(): void {
    this.stopWatcher()
    try {
      this.fileLayer?.onVaultClosed?.()
    } catch {
      // Best-effort key wipe.
    }
    if (this.active !== null) {
      this.store.setProjectTrusted(this.active.vaultPath, false)
      this.store.invalidateVaultCache(this.active.vaultPath)
      this.active = null
    }
    this.lastSelfVaultSettingsMtimeMs = null
    this.contextActionRoutes.clear()
    this.emitFileLayerStatusChanged()
  }

  getVaultPath(): string | null {
    return this.active?.vaultPath ?? null
  }

  getState(): VaultState | null {
    if (this.active === null) {
      return null
    }
    const { settings } = this.store.getMergedSettings(this.active.vaultPath)
    const tree = this.buildEffectiveTree(this.active.vaultPath)
    return {
      vault: { ...this.active.info },
      settings,
      tree
    }
  }

  getSettings(): VaultSettings {
    return this.store.getMergedSettings(this.active?.vaultPath ?? null).settings
  }

  setProjectTrusted(vaultPath: string, trusted: boolean): void {
    if (!this.active || getRealVaultRoot(vaultPath) !== this.active.vaultPath) return
    if (this.store.setProjectTrusted(this.active.vaultPath, trusted)) {
      this.emitSettingsChanged(this.getScopedSettings())
    }
  }

  getScopedSettings(): ResolvedPiframeSettings {
    return this.store.getMergedSettings(this.active?.vaultPath ?? null)
  }

  updateSettings(
    patch: Partial<VaultSettings>,
    scope: PiframeSettingsScope = 'global'
  ): VaultSettings {
    const vaultPath = this.active?.vaultPath ?? null
    const resolved = this.store.updateSettings(vaultPath, patch, scope)
    if (scope === 'vault' && vaultPath) {
      this.recordSelfVaultSettingsWrite(vaultPath)
    }
    return resolved.settings
  }

  resetVaultSettingOverride(
    keys: PiframeSettingKey | readonly PiframeSettingKey[]
  ): ResolvedPiframeSettings {
    const active = this.requireActive()
    const keyList = Array.isArray(keys) ? keys : [keys]
    const resolved = this.store.resetVaultOverride(active.vaultPath, keyList)
    this.recordSelfVaultSettingsWrite(active.vaultPath)
    return resolved
  }

  onSettingsChanged(listener: (resolved: ResolvedPiframeSettings) => void): () => void {
    this.settingsListeners.add(listener)
    return () => {
      this.settingsListeners.delete(listener)
    }
  }

  getTree(): VaultTreeNode[] {
    const active = this.requireActive()
    return this.buildEffectiveTree(active.vaultPath)
  }

  setFileLayer(layer: VaultFileLayer | null): void {
    if (this.unsubFileLayerChange) {
      this.unsubFileLayerChange()
      this.unsubFileLayerChange = null
    }
    if (this.fileLayer && this.fileLayer !== layer) {
      try {
        this.fileLayer.onVaultClosed?.()
      } catch {
        // Best-effort cleanup.
      }
    }
    this.fileLayer = layer
    if (layer?.onChange) {
      this.unsubFileLayerChange = layer.onChange(() => {
        this.emitFileLayerStatusChanged()
        if (this.active !== null) {
          this.emitWatchEvent({ type: 'tree-changed' })
        }
      })
    }
    this.emitFileLayerStatusChanged()
    if (this.active !== null) {
      this.emitWatchEvent({ type: 'tree-changed' })
    }
  }

  getFileLayerStatus(): VaultFileLayerStatus {
    if (!this.fileLayer) {
      return { ...UNREGISTERED_FILE_LAYER_STATUS }
    }
    if (!this.active) {
      return {
        registered: true,
        extensionId: this.fileLayer.extensionId,
        label: this.fileLayer.label,
        initialized: false,
        locked: false,
        promptEntryUrl: this.fileLayer.promptEntryUrl ?? null,
        protectedFileCount: 0
      }
    }
    const snap = this.fileLayer.getStatus(this.active.vaultPath)
    return {
      registered: true,
      extensionId: this.fileLayer.extensionId,
      label: this.fileLayer.label,
      initialized: snap.initialized,
      locked: snap.locked,
      promptEntryUrl: this.fileLayer.promptEntryUrl ?? null,
      protectedFileCount: snap.protectedFileCount
    }
  }

  onFileLayerStatusChanged(listener: (status: VaultFileLayerStatus) => void): () => void {
    this.fileLayerStatusListeners.add(listener)
    return () => {
      this.fileLayerStatusListeners.delete(listener)
    }
  }

  isProtectedPath(relPath: string): boolean {
    if (!this.active || !this.fileLayer) return false
    try {
      const normalized = normalizeRelPath(relPath)
      return this.fileLayer.isProtectedPath(this.active.vaultPath, normalized)
    } catch {
      return false
    }
  }

  isProtectedDiskPath(diskRelPath: string): boolean {
    if (!this.active || !this.fileLayer) return false
    try {
      const normalized = normalizeRelPath(diskRelPath)
      if (this.fileLayer.isMetadataPath(normalized)) return true
      if (this.fileLayer.isProtectedPath(this.active.vaultPath, normalized)) return true
      const logical = this.fileLayer.toLogicalPath(normalized)
      if (logical !== null && this.fileLayer.isProtectedPath(this.active.vaultPath, logical)) {
        return true
      }
      return false
    } catch {
      return false
    }
  }

  readAssetForProtocol(relPath: string): VaultFileLayerAssetResult | null {
    if (!this.active || !this.fileLayer?.readAssetBytes) return null
    return this.fileLayer.readAssetBytes(this.active.vaultPath, relPath)
  }

  lockFileLayer(): void {
    this.fileLayer?.lock?.()
    this.emitFileLayerStatusChanged()
  }

  registerContextActionProvider(
    extensionId: string,
    provider: FileTreeContextActionProvider
  ): () => void {
    let list = this.contextActionProviders.get(extensionId)
    if (!list) {
      list = []
      this.contextActionProviders.set(extensionId, list)
    }
    list.push(provider)

    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      const current = this.contextActionProviders.get(extensionId)
      if (current) {
        const idx = current.indexOf(provider)
        if (idx >= 0) current.splice(idx, 1)
        if (current.length === 0) {
          this.contextActionProviders.delete(extensionId)
        }
      }
      for (const [routeKey, mapped] of this.contextActionRoutes.entries()) {
        if (mapped === provider) {
          this.contextActionRoutes.delete(routeKey)
        }
      }
    }
  }

  async getNodeContextActions(relPath: string): Promise<FileTreeContextAction[]> {
    if (!this.active) return []
    const vaultPath = this.active.vaultPath
    const isRoot = typeof relPath === 'string' && relPath.trim() === ''

    const merged: FileTreeContextAction[] = []
    let node: VaultTreeNode | null = null
    if (!isRoot) {
      const normalized = normalizeRelPath(relPath)
      node = this.findTreeNode(this.getTree(), normalized)
      if (!node) return []

      if (this.fileLayer?.getContextActions) {
        merged.push(...this.fileLayer.getContextActions(vaultPath, node))
      }
    }

    const providerSnapshot = [...this.contextActionProviders.entries()].map(
      ([extensionId, providers]) => [extensionId, [...providers]] as const
    )

    for (const [extensionId, providers] of providerSnapshot) {
      for (const provider of providers) {
        if (this.active?.vaultPath !== vaultPath) {
          return []
        }
        if (!this.contextActionProviders.get(extensionId)?.includes(provider)) {
          continue
        }
        if (isRoot && typeof provider.getRootContextActions !== 'function') {
          continue
        }
        try {
          const actions = isRoot
            ? await provider.getRootContextActions!(vaultPath)
            : await provider.getContextActions(vaultPath, node!)
          if (this.active?.vaultPath !== vaultPath) {
            return []
          }
          if (!this.contextActionProviders.get(extensionId)?.includes(provider)) {
            continue
          }
          if (!Array.isArray(actions) || actions.length === 0) continue
          const rawIds: string[] = []
          collectRawActionIds(actions, rawIds)
          for (const rawId of rawIds) {
            this.contextActionRoutes.set(`${extensionId}:${rawId}`, provider)
          }
          merged.push(...namespaceContextActions(extensionId, actions))
        } catch {
          if (this.active?.vaultPath !== vaultPath) {
            return []
          }
          // Isolate extension context action provider failures.
        }
      }
    }
    return merged
  }

  async runNodeContextAction(actionId: string, relPath: string): Promise<FileLayerActionResult> {
    if (!this.active) {
      return { status: 'error', message: 'No vault is currently open.' }
    }

    if (actionId.startsWith('ext:')) {
      const normalized = typeof relPath === 'string' && relPath.trim() === '' ? '' : normalizeRelPath(relPath)
      const rest = actionId.slice(4)
      const sep = rest.indexOf(':')
      if (sep <= 0) {
        return { status: 'error', message: `Invalid extension context action ID '${actionId}'.` }
      }
      const extensionId = rest.slice(0, sep)
      const rawId = rest.slice(sep + 1)
      const providers = this.contextActionProviders.get(extensionId) ?? []
      const routed = this.contextActionRoutes.get(`${extensionId}:${rawId}`)
      const provider =
        routed && providers.includes(routed) ? routed : providers[providers.length - 1]
      if (!provider) {
        return {
          status: 'error',
          message: `No context action provider is registered for extension '${extensionId}'.`
        }
      }
      const result = await provider.runContextAction(this.active.vaultPath, rawId, normalized)
      if (result.status === 'ok') {
        this.emitWatchEvent({ type: 'tree-changed' })
      }
      return result
    }

    const normalized = normalizeRelPath(relPath)
    if (!this.fileLayer?.runContextAction) {
      return { status: 'error', message: 'No file layer is active for this vault.' }
    }
    const result = await this.fileLayer.runContextAction(this.active.vaultPath, actionId, normalized)
    if (result.status === 'ok') {
      this.emitFileLayerStatusChanged()
      this.emitWatchEvent({ type: 'tree-changed' })
    }
    return result
  }

  getRecent(): VaultInfo[] {
    const recentFile = this.getRecentVaultsFilePath()
    if (recentFile === null || !existsSync(recentFile)) {
      return []
    }
    try {
      const raw: unknown = JSON.parse(readFileSync(recentFile, 'utf8'))
      if (!Array.isArray(raw)) {
        return []
      }
      const valid: VaultInfo[] = []
      for (const item of raw) {
        if (
          typeof item === 'object' &&
          item !== null &&
          typeof (item as VaultInfo).path === 'string' &&
          typeof (item as VaultInfo).name === 'string' &&
          typeof (item as VaultInfo).lastOpenedAt === 'number' &&
          existsSync((item as VaultInfo).path)
        ) {
          try {
            if (statSync((item as VaultInfo).path).isDirectory()) {
              valid.push({
                path: (item as VaultInfo).path,
                name: (item as VaultInfo).name,
                lastOpenedAt: (item as VaultInfo).lastOpenedAt
              })
            }
          } catch {
            // Skip inaccessible paths.
          }
        }
      }
      return valid.sort((a, b) => b.lastOpenedAt - a.lastOpenedAt).slice(0, MAX_RECENT_VAULTS)
    } catch {
      return []
    }
  }

  removeRecent(vaultPath: string): VaultInfo[] {
    const recentFile = this.getRecentVaultsFilePath()
    if (recentFile === null) {
      return []
    }
    let resolvedTarget = path.resolve(vaultPath)
    try {
      resolvedTarget = realpathSync(resolvedTarget)
    } catch {
      // Keep resolved path when target no longer exists.
    }
    const updated = this.getRecent().filter((item) => {
      if (item.path === vaultPath || item.path === resolvedTarget) {
        return false
      }
      try {
        return realpathSync(item.path) !== resolvedTarget
      } catch {
        return true
      }
    })
    try {
      mkdirSync(path.dirname(recentFile), { recursive: true })
      atomicWriteBytes(recentFile, JSON.stringify(updated, null, 2))
    } catch {
      // Non-fatal.
    }
    return updated
  }

  onWatchEvent(listener: (event: VaultWatchEvent) => void): () => void {
    this.watchListeners.add(listener)
    return () => {
      this.watchListeners.delete(listener)
    }
  }

  // --- files.* ---

  statFile(relPath: string): FileStatResult {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.statFile?.(active.vaultPath, relPath)
    if (intercepted) return intercepted
    return statVaultFile(active.vaultPath, relPath)
  }

  readText(relPath: string): FileTextResult {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.readText?.(active.vaultPath, relPath)
    if (intercepted) return intercepted
    return readVaultText(active.vaultPath, relPath)
  }

  readBytes(relPath: string): FileBytesResult {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.readBytes?.(active.vaultPath, relPath)
    if (intercepted) return intercepted
    return readVaultBytes(active.vaultPath, relPath)
  }

  writeText(
    relPath: string,
    content: string,
    expectedHash?: string | null,
    context?: FileWriteContext
  ): FileWriteResult {
    const active = this.requireActive()
    const normalized = normalizeRelPath(relPath)
    const intercepted = this.fileLayer?.writeText?.(
      active.vaultPath,
      normalized,
      content,
      expectedHash,
      context
    )
    const result = intercepted ?? writeVaultText(active.vaultPath, normalized, content, expectedHash)
    if (result.status === 'ok') {
      this.lastSelfWriteMtimeMs.set(normalized, result.mtimeMs)
      if (path.posix.basename(normalized) === '.gitignore') {
        this.emitWatchEvent({ type: 'tree-changed' })
      }
    }
    return result
  }

  writeBytes(
    relPath: string,
    bytes: Uint8Array,
    expectedHash?: string | null,
    context?: FileWriteContext
  ): FileBinaryWriteResult {
    const active = this.requireActive()
    const normalized = normalizeRelPath(relPath)
    const intercepted = this.fileLayer?.writeBytes?.(
      active.vaultPath,
      normalized,
      bytes,
      expectedHash,
      context
    )
    const result = intercepted ?? writeVaultBytes(active.vaultPath, normalized, bytes, expectedHash)
    if (result.status === 'ok') {
      this.lastSelfWriteMtimeMs.set(normalized, result.mtimeMs)
      if (path.posix.basename(normalized) === '.gitignore') {
        this.emitWatchEvent({ type: 'tree-changed' })
      }
    }
    return result
  }

  getAssetUrl(relPath: string): string {
    const active = this.requireActive()
    const normalized = normalizeRelPath(relPath)
    resolveVaultPath(active.vaultPath, normalized)
    return toAssetUrl(normalized)
  }

  createFile(parentRelPath: string, name: string, initialContent?: string): VaultTreeNode {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.createFile?.(
      active.vaultPath,
      parentRelPath,
      name,
      initialContent
    )
    if (intercepted) {
      this.emitFileLayerStatusChanged()
      return intercepted
    }
    return createVaultFile(active.vaultPath, parentRelPath, name, initialContent)
  }

  createFolder(parentRelPath: string, name: string): VaultTreeNode {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.createFolder?.(active.vaultPath, parentRelPath, name)
    if (intercepted) return intercepted
    return createVaultFolder(active.vaultPath, parentRelPath, name)
  }

  rename(relPath: string, newName: string): VaultTreeNode {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.rename?.(active.vaultPath, relPath, newName)
    const { oldRelPath, newRelPath, node } =
      intercepted ?? renameVaultEntry(active.vaultPath, relPath, newName)
    if (oldRelPath !== newRelPath) {
      this.syncRenamedReferences(active, oldRelPath, newRelPath)
    }
    return node
  }

  duplicate(relPath: string): VaultTreeNode {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.duplicate?.(active.vaultPath, relPath)
    if (intercepted) {
      this.emitFileLayerStatusChanged()
      return intercepted
    }
    return duplicateVaultEntry(active.vaultPath, relPath)
  }

  copy(sourceRelPath: string, targetFolderRelPath: string): VaultTreeNode {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.copy?.(
      active.vaultPath,
      sourceRelPath,
      targetFolderRelPath
    )
    if (intercepted) {
      this.emitFileLayerStatusChanged()
      return intercepted
    }
    return copyVaultEntry(active.vaultPath, sourceRelPath, targetFolderRelPath)
  }

  delete(relPath: string): void {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.delete?.(active.vaultPath, relPath)
    const deletedRelPath = intercepted ?? deleteVaultEntry(active.vaultPath, relPath)
    this.syncDeletedReferences(active, deletedRelPath)
    if (intercepted !== null && intercepted !== undefined) {
      this.emitFileLayerStatusChanged()
    }
  }

  move(sourceRelPath: string, targetFolderRelPath: string): VaultTreeNode {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.move?.(active.vaultPath, sourceRelPath, targetFolderRelPath)
    const { oldRelPath, newRelPath, node } =
      intercepted ?? moveVaultEntry(active.vaultPath, sourceRelPath, targetFolderRelPath)
    if (oldRelPath !== newRelPath) {
      this.syncRenamedReferences(active, oldRelPath, newRelPath)
    }
    return node
  }

  resolveAbsolutePath(relPath: string): string {
    const active = this.requireActive()
    return resolveVaultPath(active.vaultPath, relPath, { mustExist: true })
  }

  validateExistingVaultPath(relPath: string): { path: string; kind: 'file' | 'folder' } {
    const active = this.requireActive()
    const normalized = normalizeRelPath(relPath)
    if (this.fileLayer?.isProtectedPath(active.vaultPath, normalized)) {
      resolveVaultPath(active.vaultPath, normalized)
      return { path: normalized, kind: 'file' }
    }
    const absPath = resolveVaultPath(active.vaultPath, normalized, { mustExist: true })
    const st = statSync(absPath)
    if (st.isDirectory()) {
      return { path: normalized, kind: 'folder' }
    }
    if (st.isFile()) {
      return { path: normalized, kind: 'file' }
    }
    throw new VaultPathError('EINVAL', `Path is neither a regular file nor a folder: ${relPath}`)
  }

  revealInFinder(relPath: string): void {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.resolveRevealPath?.(active.vaultPath, relPath)
    const absPath =
      intercepted ??
      resolveVaultPath(active.vaultPath, relPath, {
        allowEmpty: true,
        mustExist: true
      })
    this.showItemInFolderFn(absPath)
  }

  importDropped(targetFolderRelPath: string, sourcePaths: string[]): VaultTreeNode[] {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.importDropped?.(
      active.vaultPath,
      targetFolderRelPath,
      sourcePaths
    )
    if (intercepted) {
      this.emitFileLayerStatusChanged()
      return intercepted
    }
    return importDroppedEntries(active.vaultPath, targetFolderRelPath, sourcePaths)
  }

  // --- nav.* ---

  setActiveFile(relPath: string | null): void {
    const active = this.requireActive()
    if (relPath === null) {
      this.store.updateSettings(active.vaultPath, { activeFilePath: null })
      return
    }
    const normalized = normalizeRelPath(relPath)
    resolveVaultPath(active.vaultPath, normalized)
    this.store.updateSettings(active.vaultPath, { activeFilePath: normalized })
    this.store.recordNavigation(active.vaultPath, normalized)
  }

  getActiveFile(): { path: string } | null {
    if (this.active === null) {
      return null
    }
    const activePath = this.store.getWorkspaceState(this.active.vaultPath).activeFilePath
    return activePath === null ? null : { path: activePath }
  }

  getNavigationHistory(limit?: number): NavigationEntry[] {
    if (this.active === null) {
      return []
    }
    return this.store.getNavigationHistory(this.active.vaultPath, limit)
  }

  // --- unread sessions & AI hooks ---

  getUnreadSessionIds(): string[] {
    if (this.active === null) {
      return []
    }
    return this.store.getUnreadSessionIds(this.active.vaultPath)
  }

  isSessionUnread(sessionId: string): boolean {
    if (this.active === null) {
      return false
    }
    return this.store.isSessionUnread(this.active.vaultPath, sessionId)
  }

  setSessionUnread(sessionId: string, unread: boolean): void {
    if (this.active === null) {
      return
    }
    this.store.setSessionUnread(this.active.vaultPath, sessionId, unread)
  }

  pruneUnreadSessions(validSessionIds: ReadonlySet<string>): void {
    if (this.active === null) {
      return
    }
    this.store.pruneUnreadSessions(this.active.vaultPath, validSessionIds)
  }

  onFilesModifiedByAi(relPaths: string[]): void {
    if (this.active === null || relPaths.length === 0) {
      return
    }
    const vaultPath = this.active.vaultPath
    for (const rawPath of relPaths) {
      let normalized: string
      try {
        normalized = normalizeRelPath(rawPath)
      } catch {
        continue
      }
      const absPath = path.resolve(vaultPath, normalized)
      try {
        const stat = statSync(absPath)
        if (stat.isFile()) {
          this.emitWatchEvent({
            type: 'file-changed',
            path: normalized,
            mtimeMs: stat.mtimeMs
          })
        }
      } catch {
        this.emitWatchEvent({
          type: 'file-removed',
          path: normalized
        })
      }
    }
    this.emitWatchEvent({ type: 'tree-changed' })
  }

  // --- internals ---

  private buildEffectiveTree(vaultPath: string): VaultTreeNode[] {
    const raw = buildVaultTree(vaultPath)
    if (!this.fileLayer) return raw
    const transformed = applyGitignoreToTree(vaultPath, this.fileLayer.transformTree(vaultPath, raw))
    if (!this.fileLayer.getContextActions) return transformed
    const getActions = this.fileLayer.getContextActions
    const attachActions = (nodes: VaultTreeNode[]): VaultTreeNode[] =>
      nodes.map((node) => {
        const actions = getActions(vaultPath, node)
        const children = node.children ? attachActions(node.children) : undefined
        return {
          ...node,
          ...(actions.length > 0 ? { contextActions: actions } : {}),
          ...(children ? { children } : {})
        }
      })
    return attachActions(transformed)
  }

  private findTreeNode(nodes: VaultTreeNode[], relPath: string): VaultTreeNode | null {
    for (const node of nodes) {
      if (node.path === relPath) return node
      if (node.kind === 'folder' && node.children) {
        const hit = this.findTreeNode(node.children, relPath)
        if (hit) return hit
      }
    }
    return null
  }

  private emitFileLayerStatusChanged(): void {
    const status = this.getFileLayerStatus()
    for (const listener of this.fileLayerStatusListeners) {
      try {
        listener(status)
      } catch {
        // Isolate listener failures.
      }
    }
  }

  private requireActive(): ActiveVaultContext {
    if (this.active === null) {
      throw new VaultPathError('ENOENT', 'No vault is currently open.')
    }
    return this.active
  }

  private syncRenamedReferences(
    active: ActiveVaultContext,
    oldRelPath: string,
    newRelPath: string
  ): void {
    this.store.renameNavigationHistory(active.vaultPath, oldRelPath, newRelPath)
    const currentSettings = this.store.getWorkspaceState(active.vaultPath)
    const patch: Partial<VaultSettings> = {}

    const activeFile = currentSettings.activeFilePath
    if (activeFile === oldRelPath) {
      patch.activeFilePath = newRelPath
    } else if (activeFile !== null && activeFile.startsWith(`${oldRelPath}/`)) {
      patch.activeFilePath = `${newRelPath}/${activeFile.slice(oldRelPath.length + 1)}`
    }

    let expandedChanged = false
    const nextExpanded = new Set<string>()
    for (const folder of currentSettings.expandedFolders) {
      if (folder === oldRelPath) {
        nextExpanded.add(newRelPath)
        expandedChanged = true
      } else if (folder.startsWith(`${oldRelPath}/`)) {
        nextExpanded.add(`${newRelPath}/${folder.slice(oldRelPath.length + 1)}`)
        expandedChanged = true
      } else {
        nextExpanded.add(folder)
      }
    }
    if (expandedChanged) {
      patch.expandedFolders = [...nextExpanded]
    }

    if (Object.keys(patch).length > 0) {
      this.store.updateSettings(active.vaultPath, patch)
    }
  }

  private syncDeletedReferences(active: ActiveVaultContext, deletedRelPath: string): void {
    this.store.deleteNavigationHistory(active.vaultPath, deletedRelPath)
    const currentSettings = this.store.getWorkspaceState(active.vaultPath)
    const patch: Partial<VaultSettings> = {}

    const activeFile = currentSettings.activeFilePath
    if (
      activeFile === deletedRelPath ||
      (activeFile !== null && activeFile.startsWith(`${deletedRelPath}/`))
    ) {
      patch.activeFilePath = null
    }

    const nextExpanded = currentSettings.expandedFolders.filter(
      (folder) => folder !== deletedRelPath && !folder.startsWith(`${deletedRelPath}/`)
    )
    if (nextExpanded.length !== currentSettings.expandedFolders.length) {
      patch.expandedFolders = nextExpanded
    }

    if (Object.keys(patch).length > 0) {
      this.store.updateSettings(active.vaultPath, patch)
    }
  }

  private getRecentVaultsFilePath(): string {
    return getRecentVaultsPath(this.piframeHomeDir)
  }

  private recordSelfVaultSettingsWrite(vaultPath: string): void {
    const settingsPath = getVaultSettingsPath(vaultPath)
    try {
      this.lastSelfVaultSettingsMtimeMs = existsSync(settingsPath)
        ? statSync(settingsPath).mtimeMs
        : null
    } catch {
      this.lastSelfVaultSettingsMtimeMs = null
    }
  }

  private emitSettingsChanged(resolved: ResolvedPiframeSettings): void {
    for (const listener of this.settingsListeners) {
      try {
        listener(resolved)
      } catch {
        // Isolate listener failures.
      }
    }
  }

  private handleExternalVaultSettingsChange(vaultPath: string): void {
    const settingsPath = getVaultSettingsPath(vaultPath)
    let currentMtimeMs: number | null = null
    try {
      currentMtimeMs = existsSync(settingsPath) ? statSync(settingsPath).mtimeMs : null
    } catch {
      currentMtimeMs = null
    }
    if (
      currentMtimeMs !== null &&
      this.lastSelfVaultSettingsMtimeMs !== null &&
      currentMtimeMs === this.lastSelfVaultSettingsMtimeMs
    ) {
      this.lastSelfVaultSettingsMtimeMs = null
      return
    }
    this.store.invalidateVaultCache(vaultPath)
    const resolved = this.store.getMergedSettings(vaultPath)
    this.emitSettingsChanged(resolved)
  }

  private recordRecentVault(info: VaultInfo): void {
    const recentFile = this.getRecentVaultsFilePath()
    try {
      mkdirSync(path.dirname(recentFile), { recursive: true })
      const existing = this.getRecent().filter((item) => item.path !== info.path)
      const updated = [info, ...existing].slice(0, MAX_RECENT_VAULTS)
      atomicWriteBytes(recentFile, JSON.stringify(updated, null, 2))
    } catch {
      // Non-fatal.
    }
  }

  private startWatcher(realVaultPath: string): void {
    // Watch the containing directory so atomic replacements stay visible.
    try {
      this.globalSettingsWatcher = watch(this.store.getHomeDir(), (_, filename) => {
        if (filename && filename !== 'settings.json') return
        if (this.active?.vaultPath !== realVaultPath) return
        this.store.invalidateGlobalCache()
        this.emitSettingsChanged(this.getScopedSettings())
      })
      this.globalSettingsWatcher.on('error', () => this.globalSettingsWatcher?.close())
    } catch {
      // The global home can be unavailable even when the vault is readable.
      this.globalSettingsWatcher = null
    }
    try {
      this.watcher = watch(realVaultPath, { recursive: true }, (_eventType, filename) => {
        if (typeof filename !== 'string' || filename.length === 0) {
          this.scheduleWatchFlush(null)
          return
        }
        const posixPath = filename.replaceAll('\\', '/')
        if (posixPath.endsWith(TEMP_FILE_SUFFIX)) {
          return
        }
        let normalized: string
        try {
          normalized = normalizeRelPath(posixPath)
        } catch {
          return
        }
        // Ignore per-user UI state churn and atomic temp files inside `.piframe/`
        // so opening files and resizing panes never trigger file-tree reloads.
        if (
          normalized === `${PIFRAME_VAULT_DIR}/state.json` ||
          PIFRAME_TMP_FILE_RE.test(normalized)
        ) {
          return
        }
        if (normalized === `${PIFRAME_VAULT_DIR}/settings.json`) {
          this.handleExternalVaultSettingsChange(realVaultPath)
        }
        this.scheduleWatchFlush(normalized)
      })

      this.watcher.on('error', () => {
        // Ignore transient OS watch errors.
      })
    } catch {
      this.watcher = null
    }
  }

  private stopWatcher(): void {
    this.globalSettingsWatcher?.close()
    this.globalSettingsWatcher = null
    if (this.watchDebounceTimer !== null) {
      clearTimeout(this.watchDebounceTimer)
      this.watchDebounceTimer = null
    }
    this.pendingWatchPaths.clear()
    this.lastSelfWriteMtimeMs.clear()
    if (this.watcher !== null) {
      this.watcher.close()
      this.watcher = null
    }
  }

  private scheduleWatchFlush(relPath: string | null): void {
    if (relPath !== null) {
      this.pendingWatchPaths.add(relPath)
    }
    if (this.watchDebounceTimer !== null) {
      clearTimeout(this.watchDebounceTimer)
    }
    this.watchDebounceTimer = setTimeout(() => {
      this.watchDebounceTimer = null
      this.flushPendingWatchEvents()
    }, this.watchDebounceMs)
  }

  private flushPendingWatchEvents(): void {
    if (this.active === null) {
      this.pendingWatchPaths.clear()
      return
    }
    const vaultPath = this.active.vaultPath
    const paths = [...this.pendingWatchPaths]
    this.pendingWatchPaths.clear()

    let treeAffected = paths.length === 0
    let fileLayerMetadataAffected = false

    for (const diskRelPath of paths) {
      if (this.fileLayer?.isMetadataPath(diskRelPath)) {
        treeAffected = true
        fileLayerMetadataAffected = true
        continue
      }

      const logicalPath = this.fileLayer ? this.fileLayer.toLogicalPath(diskRelPath) : diskRelPath
      if (logicalPath === null) {
        treeAffected = true
        continue
      }

      const absPath = path.resolve(vaultPath, diskRelPath)
      let stat
      try {
        stat = statSync(absPath)
      } catch {
        treeAffected = true
        this.lastSelfWriteMtimeMs.delete(logicalPath)
        this.emitWatchEvent({ type: 'file-removed', path: logicalPath })
        continue
      }

      if (stat.isDirectory()) {
        treeAffected = true
        continue
      }

      if (stat.isFile()) {
        const lastSelfMtime = this.lastSelfWriteMtimeMs.get(logicalPath)
        if (lastSelfMtime !== undefined && Math.abs(stat.mtimeMs - lastSelfMtime) < 5) {
          continue
        }
        treeAffected = true
        this.emitWatchEvent({
          type: 'file-changed',
          path: logicalPath,
          mtimeMs: stat.mtimeMs
        })
      }
    }

    if (fileLayerMetadataAffected) {
      this.emitFileLayerStatusChanged()
    }

    if (treeAffected) {
      this.emitWatchEvent({ type: 'tree-changed' })
    }
  }

  private emitWatchEvent(event: VaultWatchEvent): void {
    for (const listener of this.watchListeners) {
      try {
        listener(event)
      } catch {
        // Isolate listener failures.
      }
    }
  }
}
