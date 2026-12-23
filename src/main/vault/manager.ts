/**
 * VaultManager: orchestrates opening a vault (`<vault>/.piframe/piframe.db`),
 * debounced recursive filesystem watching, recent vaults persistence,
 * generic file primitives, navigation history, and session metadata storage.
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
import {
  DEFAULT_THREAD_TITLE_GENERATION_SETTINGS,
  DEFAULT_VAULT_SETTINGS,
  type FileBinaryWriteResult,
  type FileBytesResult,
  type FileLayerActionResult,
  type FileStatResult,
  type FileTextResult,
  type FileTreeContextAction,
  type FileWriteContext,
  type FileWriteResult,
  type NavigationEntry,
  type PiSessionSummary,
  type VaultFileLayerStatus,
  type VaultInfo,
  type VaultSettings,
  type VaultState,
  type VaultTreeNode,
  type VaultWatchEvent
} from '../../shared/types'
import { type SessionMetaInput, VaultDatabase } from './db'
import {
  UNREGISTERED_FILE_LAYER_STATUS,
  type VaultFileLayer,
  type VaultFileLayerAssetResult
} from './file-layer'
import {
  atomicWriteBytes,
  buildVaultTree,
  createVaultFile,
  createVaultFolder,
  deleteVaultEntry,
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
import {
  getRealVaultRoot,
  normalizeRelPath,
  PIFRAME_DIR,
  resolveVaultPath,
  toAssetUrl,
  VaultPathError
} from './paths'

const MAX_RECENT_VAULTS = 20
const DEFAULT_WATCH_DEBOUNCE_MS = 120
const RECENT_VAULTS_FILENAME = 'recent-vaults.json'

export interface VaultManagerOptions {
  /** Directory where `recent-vaults.json` is stored (typically Electron `app.getPath('userData')`). */
  userDataDir?: string
  /** Debounce interval in milliseconds for `fs.watch` events. */
  watchDebounceMs?: number
  /** Optional override for `revealInFinder` (defaults to Electron `shell.showItemInFolder`). */
  showItemInFolder?: (fullPath: string) => void
}

interface ActiveVaultContext {
  vaultPath: string
  info: VaultInfo
  db: VaultDatabase
}

function defaultSettingsCopy(): VaultSettings {
  return {
    ...DEFAULT_VAULT_SETTINGS,
    hiddenRibbonWorkspaces: [],
    expandedFolders: [],
    fileHandlerOverrides: {},
    threadTitleGeneration: { ...DEFAULT_THREAD_TITLE_GENERATION_SETTINGS }
  }
}

function resolveDefaultUserDataDir(): string | null {
  const appModule = (electron as unknown as { app?: { getPath?: (name: string) => string } }).app
  if (appModule && typeof appModule.getPath === 'function') {
    try {
      return appModule.getPath('userData')
    } catch {
      return null
    }
  }
  return null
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
  private readonly userDataDir: string | null
  private readonly watchDebounceMs: number
  private readonly showItemInFolderFn: (fullPath: string) => void

  private active: ActiveVaultContext | null = null
  private watcher: FSWatcher | null = null
  private watchDebounceTimer: ReturnType<typeof setTimeout> | null = null
  private readonly pendingWatchPaths = new Set<string>()
  private readonly lastSelfWriteMtimeMs = new Map<string, number>()
  private readonly watchListeners = new Set<(event: VaultWatchEvent) => void>()
  private readonly fileLayerStatusListeners = new Set<(status: VaultFileLayerStatus) => void>()
  private fileLayer: VaultFileLayer | null = null
  private unsubFileLayerChange: (() => void) | null = null

  constructor(options?: VaultManagerOptions) {
    this.userDataDir = options?.userDataDir ?? resolveDefaultUserDataDir()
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

    const db = new VaultDatabase(realVaultPath)
    const info: VaultInfo = {
      path: realVaultPath,
      name: path.basename(realVaultPath),
      lastOpenedAt: Date.now()
    }

    this.active = {
      vaultPath: realVaultPath,
      info,
      db
    }

    this.recordRecentVault(info)
    this.startWatcher(realVaultPath)

    const settings = db.getSettings()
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
      this.active.db.close()
      this.active = null
    }
    this.emitFileLayerStatusChanged()
  }

  getVaultPath(): string | null {
    return this.active?.vaultPath ?? null
  }

  getState(): VaultState | null {
    if (this.active === null) {
      return null
    }
    const settings = this.active.db.getSettings()
    const tree = this.buildEffectiveTree(this.active.vaultPath)
    return {
      vault: { ...this.active.info },
      settings,
      tree
    }
  }

  getSettings(): VaultSettings {
    if (this.active === null) {
      return defaultSettingsCopy()
    }
    return this.active.db.getSettings()
  }

  updateSettings(patch: Partial<VaultSettings>): VaultSettings {
    const active = this.requireActive()
    return active.db.updateSettings(patch)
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

  readAssetForProtocol(relPath: string): VaultFileLayerAssetResult | null {
    if (!this.active || !this.fileLayer?.readAssetBytes) return null
    return this.fileLayer.readAssetBytes(this.active.vaultPath, relPath)
  }

  getNodeContextActions(relPath: string): FileTreeContextAction[] {
    if (!this.active || !this.fileLayer?.getContextActions) return []
    const normalized = normalizeRelPath(relPath)
    const node = this.findTreeNode(this.getTree(), normalized)
    if (!node) return []
    return this.fileLayer.getContextActions(this.active.vaultPath, node)
  }

  async runNodeContextAction(actionId: string, relPath: string): Promise<FileLayerActionResult> {
    if (!this.active || !this.fileLayer?.runContextAction) {
      return { status: 'error', message: 'No file layer is active for this vault.' }
    }
    const normalized = normalizeRelPath(relPath)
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
      active.db.updateSettings({ activeFilePath: null })
      return
    }
    const normalized = normalizeRelPath(relPath)
    resolveVaultPath(active.vaultPath, normalized)
    active.db.updateSettings({ activeFilePath: normalized })
    active.db.recordNavigation(normalized)
  }

  getActiveFile(): { path: string } | null {
    if (this.active === null) {
      return null
    }
    const activePath = this.active.db.getSettings().activeFilePath
    return activePath === null ? null : { path: activePath }
  }

  getNavigationHistory(limit?: number): NavigationEntry[] {
    if (this.active === null) {
      return []
    }
    return this.active.db.getNavigationHistory(limit).map((record) => ({
      path: record.path,
      openedAt: record.openedAt
    }))
  }

  // --- session_meta & AI hooks ---

  listSessionMeta(): PiSessionSummary[] {
    if (this.active === null) {
      return []
    }
    return this.active.db.listSessionMeta()
  }

  getSessionMeta(sessionId: string): PiSessionSummary | null {
    if (this.active === null) {
      return null
    }
    return this.active.db.getSessionMeta(sessionId)
  }

  upsertSessionMeta(meta: SessionMetaInput): void {
    const active = this.requireActive()
    active.db.upsertSessionMeta(meta)
  }

  deleteSessionMeta(sessionId: string): boolean {
    const active = this.requireActive()
    return active.db.deleteSessionMeta(sessionId)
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
    const transformed = this.fileLayer.transformTree(vaultPath, raw)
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
    active.db.renameNavigationHistory(oldRelPath, newRelPath)
    const currentSettings = active.db.getSettings()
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
      active.db.updateSettings(patch)
    }
  }

  private syncDeletedReferences(active: ActiveVaultContext, deletedRelPath: string): void {
    active.db.deleteNavigationHistory(deletedRelPath)
    const currentSettings = active.db.getSettings()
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
      active.db.updateSettings(patch)
    }
  }

  private getRecentVaultsFilePath(): string | null {
    if (this.userDataDir === null) {
      return null
    }
    return path.join(this.userDataDir, RECENT_VAULTS_FILENAME)
  }

  private recordRecentVault(info: VaultInfo): void {
    const recentFile = this.getRecentVaultsFilePath()
    if (recentFile === null) {
      return
    }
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
        // Ignore live SQLite database/WAL churn so routine settings/navigation writes
        // do not trigger spurious file-tree reloads.
        if (
          normalized === `${PIFRAME_DIR}/piframe.db` ||
          normalized === `${PIFRAME_DIR}/piframe.db-wal` ||
          normalized === `${PIFRAME_DIR}/piframe.db-shm`
        ) {
          return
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
