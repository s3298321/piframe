/**
 * VaultManager: orchestrates opening a vault (`<vault>/.piframe/piframe.db`),
 * debounced recursive filesystem watching, recent vaults persistence,
 * file/asset/context/navigation operations, and session metadata storage.
 */

import {
  existsSync,
  type FSWatcher,
  mkdirSync,
  readFileSync,
  statSync,
  watch
} from 'node:fs'
import path from 'node:path'
import * as electron from 'electron'
import { DEFAULT_SYSTEM_PROMPTS } from '../../shared/prompts'
import {
  DEFAULT_SKETCH_SETTINGS,
  DEFAULT_VAULT_SETTINGS,
  type ContextScopeState,
  type DocumentWritePayload,
  type FileContentResult,
  type FileWriteResult,
  type NavigationEntry,
  type OfficeSaveCopyPayload,
  type OfficeWriteResult,
  type PiSessionSummary,
  type SketchColors,
  type SketchData,
  type SpreadsheetWorkbookData,
  type TextFileContentResult,
  type VaultInfo,
  type VaultSettings,
  type VaultState,
  type VaultTreeNode,
  type VaultWatchEvent
} from '../../shared/types'
import {
  type PruneOrphansOptions,
  pruneVaultOrphanAssets,
  readVaultSketch,
  saveVaultImage,
  saveVaultSketch
} from './assets'
import { ContextScopeManager } from './context-scope'
import {
  type SessionMetaInput,
  type StoredVenvRecord,
  type UpsertVenvInput,
  VaultDatabase
} from './db'
import {
  atomicWriteBytes,
  buildSingleNode,
  buildVaultTree,
  createVaultFile,
  createVaultFolder,
  deleteVaultEntry,
  getFileExtension,
  importDroppedEntries,
  moveVaultEntry,
  readVaultFile,
  readVaultFileForceUtf8,
  renameVaultEntry,
  TEMP_FILE_SUFFIX,
  writeVaultFile
} from './files'
import {
  convertOfficeToModern,
  createEmptyOfficeFile,
  isOfficeExtension,
  readOfficeFile,
  saveOfficeCopy,
  writeOfficeDocument,
  writeOfficeSpreadsheet
} from './office'
import {
  getRealVaultRoot,
  isHiddenSystemEntry,
  isInsidePiframeDir,
  isInsidePythonVenv,
  normalizeRelPath,
  resolveVaultPath,
  toAssetUrl,
  validateEntryName,
  VaultPathError
} from './paths'

export type { StoredVenvRecord, UpsertVenvInput }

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
  scope: ContextScopeManager
}

function defaultSettingsCopy(): VaultSettings {
  return {
    ...DEFAULT_VAULT_SETTINGS,
    sketch: { ...DEFAULT_SKETCH_SETTINGS },
    systemPrompts: { ...DEFAULT_SYSTEM_PROMPTS }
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
  private readonly contextListeners = new Set<(scope: ContextScopeState) => void>()

  constructor(options?: VaultManagerOptions) {
    this.userDataDir = options?.userDataDir ?? resolveDefaultUserDataDir()
    this.watchDebounceMs = options?.watchDebounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS
    this.showItemInFolderFn = options?.showItemInFolder ?? defaultShowItemInFolder
  }

  /** Opens a vault directory, initializes `.piframe/piframe.db`, and starts the debounced watcher. */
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
    const scope = new ContextScopeManager(realVaultPath, db, () => db.getSettings().assetsDir)
    const info: VaultInfo = {
      path: realVaultPath,
      name: path.basename(realVaultPath),
      lastOpenedAt: Date.now()
    }

    this.active = {
      vaultPath: realVaultPath,
      info,
      db,
      scope
    }

    this.recordRecentVault(info)
    this.startWatcher(realVaultPath)

    const settings = db.getSettings()
    const contextScope = scope.getState()
    const tree = buildVaultTree(realVaultPath, settings.assetsDir, scope)

    return {
      vault: info,
      settings,
      tree,
      contextScope
    }
  }

  /** Closes the currently active vault (stops watcher and closes SQLite DB). */
  close(): void {
    this.stopWatcher()
    if (this.active !== null) {
      this.active.db.close()
      this.active = null
    }
  }

  /** Returns the canonical path of the currently open vault, or null if none is open. */
  getVaultPath(): string | null {
    return this.active?.vaultPath ?? null
  }

  /** Returns the full VaultState for the active vault, or null if no vault is open. */
  getState(): VaultState | null {
    if (this.active === null) {
      return null
    }
    const settings = this.active.db.getSettings()
    const contextScope = this.active.scope.getState()
    const tree = buildVaultTree(this.active.vaultPath, settings.assetsDir, this.active.scope)
    return {
      vault: { ...this.active.info },
      settings,
      tree,
      contextScope
    }
  }

  /** Returns the active vault's settings (or defaults if no vault is open). */
  getSettings(): VaultSettings {
    if (this.active === null) {
      return defaultSettingsCopy()
    }
    return this.active.db.getSettings()
  }

  /** Updates active vault settings and persists them to SQLite. */
  updateSettings(patch: Partial<VaultSettings>): VaultSettings {
    const active = this.requireActive()
    return active.db.updateSettings(patch)
  }

  /** Returns the sorted VaultTreeNode[] for the active vault. */
  getTree(): VaultTreeNode[] {
    const active = this.requireActive()
    const settings = active.db.getSettings()
    return buildVaultTree(active.vaultPath, settings.assetsDir, active.scope)
  }

  /** Returns the list of recently opened vaults that still exist on disk. */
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

  /** Subscribes to debounced vault filesystem change events. Returns an unsubscribe function. */
  onWatchEvent(listener: (event: VaultWatchEvent) => void): () => void {
    this.watchListeners.add(listener)
    return () => {
      this.watchListeners.delete(listener)
    }
  }

  /** Subscribes to context scope changes. Returns an unsubscribe function. */
  onContextChanged(listener: (scope: ContextScopeState) => void): () => void {
    this.contextListeners.add(listener)
    return () => {
      this.contextListeners.delete(listener)
    }
  }

  // --- files.* ---

  async readFile(relPath: string): Promise<FileContentResult> {
    const active = this.requireActive()
    const normalized = normalizeRelPath(relPath)
    const ext = getFileExtension(path.posix.basename(normalized))
    if (isOfficeExtension(ext)) {
      return readOfficeFile(active.vaultPath, normalized)
    }
    return readVaultFile(active.vaultPath, normalized)
  }

  readFileForceUtf8(relPath: string): TextFileContentResult {
    const active = this.requireActive()
    return readVaultFileForceUtf8(active.vaultPath, relPath)
  }

  writeFile(relPath: string, content: string, expectedHash?: string | null): FileWriteResult {
    const active = this.requireActive()
    const normalized = normalizeRelPath(relPath)
    const result = writeVaultFile(active.vaultPath, normalized, content, expectedHash)
    if (result.status === 'ok') {
      this.lastSelfWriteMtimeMs.set(normalized, result.mtimeMs)
    }
    return result
  }

  async createFile(
    parentRelPath: string,
    name: string,
    initialContent?: string
  ): Promise<VaultTreeNode> {
    const active = this.requireActive()
    const assetsDir = active.db.getSettings().assetsDir
    const safeParent = normalizeRelPath(parentRelPath, { allowEmpty: true })
    const safeName = validateEntryName(name)
    const ext = getFileExtension(safeName)
    if (isOfficeExtension(ext) && (initialContent === undefined || initialContent.length === 0)) {
      const targetRel = safeParent.length > 0 ? `${safeParent}/${safeName}` : safeName
      const parentAbs = resolveVaultPath(active.vaultPath, safeParent, {
        allowEmpty: true,
        mustExist: true
      })
      if (!statSync(parentAbs).isDirectory()) {
        throw new VaultPathError('EINVAL', `Parent is not a folder: ${safeParent}`)
      }
      const targetAbs = resolveVaultPath(active.vaultPath, targetRel)
      if (existsSync(targetAbs)) {
        throw new VaultPathError('EINVAL', `File already exists: ${targetRel}`)
      }
      await createEmptyOfficeFile(targetAbs, ext)
      return buildSingleNode(active.vaultPath, targetRel, assetsDir, active.scope)
    }
    return createVaultFile(
      active.vaultPath,
      parentRelPath,
      name,
      initialContent,
      assetsDir,
      active.scope
    )
  }

  // --- office.* ---

  async writeOfficeDocument(
    relPath: string,
    payload: DocumentWritePayload,
    expectedHash?: string | null
  ): Promise<OfficeWriteResult> {
    const active = this.requireActive()
    const normalized = normalizeRelPath(relPath)
    const result = await writeOfficeDocument(active.vaultPath, normalized, payload, expectedHash)
    if (result.status === 'ok') {
      this.lastSelfWriteMtimeMs.set(normalized, result.mtimeMs)
    }
    return result
  }

  async writeOfficeSpreadsheet(
    relPath: string,
    workbook: SpreadsheetWorkbookData,
    expectedHash?: string | null
  ): Promise<OfficeWriteResult> {
    const active = this.requireActive()
    const normalized = normalizeRelPath(relPath)
    const result = await writeOfficeSpreadsheet(
      active.vaultPath,
      normalized,
      workbook,
      expectedHash
    )
    if (result.status === 'ok') {
      this.lastSelfWriteMtimeMs.set(normalized, result.mtimeMs)
    }
    return result
  }

  async convertOfficeToModern(relPath: string): Promise<VaultTreeNode> {
    const active = this.requireActive()
    const assetsDir = active.db.getSettings().assetsDir
    const converted = await convertOfficeToModern(active.vaultPath, relPath)
    return buildSingleNode(active.vaultPath, converted.relPath, assetsDir, active.scope)
  }

  async saveOfficeCopy(
    relPath: string,
    payload: OfficeSaveCopyPayload
  ): Promise<VaultTreeNode> {
    const active = this.requireActive()
    const assetsDir = active.db.getSettings().assetsDir
    const copied = await saveOfficeCopy(active.vaultPath, relPath, payload)
    return buildSingleNode(active.vaultPath, copied.relPath, assetsDir, active.scope)
  }

  createFolder(parentRelPath: string, name: string): VaultTreeNode {
    const active = this.requireActive()
    const assetsDir = active.db.getSettings().assetsDir
    return createVaultFolder(active.vaultPath, parentRelPath, name, assetsDir, active.scope)
  }

  rename(relPath: string, newName: string): VaultTreeNode {
    const active = this.requireActive()
    const assetsDir = active.db.getSettings().assetsDir
    const { oldRelPath, newRelPath, node } = renameVaultEntry(
      active.vaultPath,
      relPath,
      newName,
      assetsDir,
      active.scope
    )
    if (oldRelPath !== newRelPath) {
      this.syncRenamedReferences(active, oldRelPath, newRelPath)
      this.emitContextChanged(active.scope.getState())
    }
    return node
  }

  delete(relPath: string): void {
    const active = this.requireActive()
    const deletedRelPath = deleteVaultEntry(active.vaultPath, relPath, active.scope)
    this.syncDeletedReferences(active, deletedRelPath)
    this.emitContextChanged(active.scope.getState())
  }

  move(sourceRelPath: string, targetFolderRelPath: string): VaultTreeNode {
    const active = this.requireActive()
    const assetsDir = active.db.getSettings().assetsDir
    const { oldRelPath, newRelPath, node } = moveVaultEntry(
      active.vaultPath,
      sourceRelPath,
      targetFolderRelPath,
      assetsDir,
      active.scope
    )
    if (oldRelPath !== newRelPath) {
      this.syncRenamedReferences(active, oldRelPath, newRelPath)
      this.emitContextChanged(active.scope.getState())
    }
    return node
  }

  /** Resolves a vault-relative path to its validated canonical absolute path on disk. */
  resolveAbsolutePath(relPath: string): string {
    const active = this.requireActive()
    return resolveVaultPath(active.vaultPath, relPath, { mustExist: true })
  }

  /** Reveals a vault file, folder, or the vault root (`""`) in the OS file manager (Finder on macOS). */
  revealInFinder(relPath: string): void {
    const active = this.requireActive()
    const absPath = resolveVaultPath(active.vaultPath, relPath, {
      allowEmpty: true,
      mustExist: true
    })
    this.showItemInFolderFn(absPath)
  }

  importDropped(targetFolderRelPath: string, sourcePaths: string[]): VaultTreeNode[] {
    const active = this.requireActive()
    const assetsDir = active.db.getSettings().assetsDir
    return importDroppedEntries(
      active.vaultPath,
      targetFolderRelPath,
      sourcePaths,
      assetsDir,
      active.scope
    )
  }

  // --- assets.* ---

  saveImage(bytes: Uint8Array, mimeType?: string): string {
    const active = this.requireActive()
    const assetsDir = active.db.getSettings().assetsDir
    return saveVaultImage(active.vaultPath, assetsDir, bytes, mimeType)
  }

  readSketch(relAssetPath: string): SketchData {
    const active = this.requireActive()
    return readVaultSketch(active.vaultPath, relAssetPath)
  }

  saveSketch(relAssetPath: string, data: SketchData, colors: SketchColors): string {
    const active = this.requireActive()
    const assetsDir = active.db.getSettings().assetsDir
    return saveVaultSketch(active.vaultPath, assetsDir, relAssetPath, data, colors)
  }

  getAssetUrl(relPath: string): string {
    const active = this.requireActive()
    const normalized = normalizeRelPath(relPath)
    resolveVaultPath(active.vaultPath, normalized)
    return toAssetUrl(normalized)
  }

  pruneOrphans(options?: PruneOrphansOptions): { removedCount: number } {
    const active = this.requireActive()
    const assetsDir = active.db.getSettings().assetsDir
    return pruneVaultOrphanAssets(active.vaultPath, assetsDir, options)
  }

  // --- context.* ---

  getContextScope(): ContextScopeState {
    if (this.active === null) {
      return { entries: [], resolvedFiles: [] }
    }
    return this.active.scope.getState()
  }

  addPathToContext(relPath: string): ContextScopeState {
    const active = this.requireActive()
    const state = active.scope.addPath(relPath)
    this.emitContextChanged(state)
    return state
  }

  removePathFromContext(relPath: string): ContextScopeState {
    const active = this.requireActive()
    const state = active.scope.removePath(relPath)
    this.emitContextChanged(state)
    return state
  }

  isPathInContext(relPath: string): boolean {
    if (this.active === null) {
      return false
    }
    return this.active.scope.isPathInContext(relPath)
  }

  isFolderDirectlyInContext(relPath: string): boolean {
    if (this.active === null) {
      return false
    }
    return this.active.scope.isFolderDirectlyInContext(relPath)
  }

  canCreateFileAt(relPath: string): boolean {
    if (this.active === null) {
      return false
    }
    return this.active.scope.canCreateFileAt(relPath)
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

  getActiveFile(): { path: string; inContext: boolean } | null {
    if (this.active === null) {
      return null
    }
    const activePath = this.active.db.getSettings().activeFilePath
    if (activePath === null) {
      return null
    }
    return {
      path: activePath,
      inContext: this.active.scope.isPathInContext(activePath)
    }
  }

  getNavigationHistory(limit?: number): NavigationEntry[] {
    if (this.active === null) {
      return []
    }
    const records = this.active.db.getNavigationHistory(limit)
    return records.map((record) => ({
      path: record.path,
      openedAt: record.openedAt,
      inContext: this.active!.scope.isPathInContext(record.path)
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

  // --- python_venvs & notebook_venvs ---

  /** Lists all Python virtual environments registered in the active vault DB. */
  listVenvs(): StoredVenvRecord[] {
    if (this.active === null) {
      return []
    }
    return this.active.db.listVenvs()
  }

  /** Returns a single registered Python virtual environment by absolute path, or null. */
  getVenv(venvPath: string): StoredVenvRecord | null {
    if (this.active === null) {
      return null
    }
    return this.active.db.getVenv(venvPath)
  }

  /** Registers or updates a Python virtual environment in the active vault DB. */
  upsertVenv(input: UpsertVenvInput): StoredVenvRecord {
    const active = this.requireActive()
    return active.db.upsertVenv(input)
  }

  /** Updates `lastUsedAt` on a registered Python virtual environment. */
  touchVenv(venvPath: string, at?: number): boolean {
    const active = this.requireActive()
    return active.db.touchVenv(venvPath, at)
  }

  /** Removes a registered Python virtual environment from the active vault DB. */
  deleteVenv(venvPath: string): boolean {
    const active = this.requireActive()
    return active.db.deleteVenv(venvPath)
  }

  /** Returns the venv path bound to a vault-relative notebook path, or null. */
  getNotebookVenv(notebookPath: string): string | null {
    if (this.active === null) {
      return null
    }
    return this.active.db.getNotebookVenv(notebookPath)
  }

  /** Binds a notebook to a registered venv, or unbinds when `venvPath` is null. */
  setNotebookVenv(notebookPath: string, venvPath: string | null, at?: number): void {
    const active = this.requireActive()
    active.db.setNotebookVenv(notebookPath, venvPath, at)
  }

  /** Emits watch events when AI tools modify, create, or delete files in the vault. */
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
      if (isInsidePiframeDir(normalized)) {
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
    active.db.renameNotebookVenvPrefix(oldRelPath, newRelPath)
    const activeFile = active.db.getSettings().activeFilePath
    if (activeFile === oldRelPath) {
      active.db.updateSettings({ activeFilePath: newRelPath })
    } else if (activeFile !== null && activeFile.startsWith(`${oldRelPath}/`)) {
      const updated = `${newRelPath}/${activeFile.slice(oldRelPath.length + 1)}`
      active.db.updateSettings({ activeFilePath: updated })
    }
  }

  private syncDeletedReferences(active: ActiveVaultContext, deletedRelPath: string): void {
    active.db.deleteNavigationHistory(deletedRelPath)
    active.db.deleteNotebookVenvPrefix(deletedRelPath)
    const activeFile = active.db.getSettings().activeFilePath
    if (
      activeFile === deletedRelPath ||
      (activeFile !== null && activeFile.startsWith(`${deletedRelPath}/`))
    ) {
      active.db.updateSettings({ activeFilePath: null })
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
      // Non-fatal: failing to persist recent list should not block opening a vault.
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
        const assetsDir = this.active?.db.getSettings().assetsDir ?? DEFAULT_VAULT_SETTINGS.assetsDir
        if (
          isInsidePiframeDir(normalized) ||
          isHiddenSystemEntry(normalized, assetsDir) ||
          isInsidePythonVenv(realVaultPath, normalized)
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
      this.flushWatchEvents()
    }, this.watchDebounceMs)
  }

  private flushWatchEvents(): void {
    if (this.active === null) {
      this.pendingWatchPaths.clear()
      return
    }

    const changedPaths = [...this.pendingWatchPaths]
    this.pendingWatchPaths.clear()

    if (changedPaths.length === 0) {
      this.emitWatchEvent({ type: 'tree-changed' })
      return
    }

    const vaultPath = this.active.vaultPath
    const relevantPaths = changedPaths.filter((relPath) => !isInsidePythonVenv(vaultPath, relPath))
    if (relevantPaths.length === 0) {
      return
    }
    let emittedAny = false
    for (const relPath of relevantPaths) {
      const absPath = path.resolve(vaultPath, relPath)
      try {
        const stat = statSync(absPath)
        if (stat.isFile()) {
          if (this.lastSelfWriteMtimeMs.get(relPath) === stat.mtimeMs) {
            this.lastSelfWriteMtimeMs.delete(relPath)
            continue
          }
          this.lastSelfWriteMtimeMs.delete(relPath)
          emittedAny = true
          this.emitWatchEvent({
            type: 'file-changed',
            path: relPath,
            mtimeMs: stat.mtimeMs
          })
        }
      } catch {
        this.lastSelfWriteMtimeMs.delete(relPath)
        emittedAny = true
        this.emitWatchEvent({
          type: 'file-removed',
          path: relPath
        })
      }
    }

    if (emittedAny) {
      this.emitWatchEvent({ type: 'tree-changed' })
    }
  }

  private emitWatchEvent(event: VaultWatchEvent): void {
    for (const listener of this.watchListeners) {
      try {
        listener(event)
      } catch {
        // Isolate listener errors.
      }
    }
  }

  private emitContextChanged(scope: ContextScopeState): void {
    for (const listener of this.contextListeners) {
      try {
        listener(scope)
      } catch {
        // Isolate listener errors.
      }
    }
  }
}
