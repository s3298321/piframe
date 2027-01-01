/**
 * ProjectManager: orchestrates opening a folder/project with global settings/recents in
 * `~/.piframe/` (or `PIFRAME_HOME`), committable project setting overrides in
 * `<project>/.piframe/settings.json`, gitignored per-user UI state in `<project>/.piframe/state.json`,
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
  ProjectFileLayerStatus,
  ProjectInfo,
  ProjectSettings,
  ProjectState,
  ProjectTreeNode,
  ProjectWatchEvent
} from '../../shared/types'
import {
  UNREGISTERED_FILE_LAYER_STATUS,
  type ProjectFileLayer,
  type ProjectFileLayerAssetResult
} from './file-layer'
import {
  atomicWriteBytes,
  buildProjectTree,
  copyProjectEntry,
  createProjectFile,
  createProjectFolder,
  deleteProjectEntry,
  duplicateProjectEntry,
  importDroppedEntries,
  moveProjectEntry,
  readProjectBytes,
  readProjectText,
  renameProjectEntry,
  statProjectFile,
  TEMP_FILE_SUFFIX,
  writeProjectBytes,
  writeProjectText
} from './files'
import { applyGitignoreToTree } from './gitignore'
import {
  getRealProjectRoot,
  normalizeRelPath,
  resolveProjectPath,
  toAssetUrl,
  ProjectPathError
} from './paths'
import {
  getRecentProjectsPath,
  resolveRecentProjectsReadPath,
  getProjectSettingsPath,
  PIFRAME_PROJECT_DIR,
  PiframeStateStore
} from './piframe-store'

const MAX_RECENT_PROJECTS = 20
const DEFAULT_WATCH_DEBOUNCE_MS = 120
const PIFRAME_TMP_FILE_RE = /^\.piframe\/\.[^/]+\.tmp-/

export interface FileTreeContextActionProvider {
  getContextActions: (
    projectPath: string,
    node: ProjectTreeNode
  ) => FileTreeContextAction[] | Promise<FileTreeContextAction[]>
  /** Optional opt-in actions shown when right-clicking empty project-root space in the file tree. */
  getRootContextActions?: (
    projectPath: string
  ) => FileTreeContextAction[] | Promise<FileTreeContextAction[]>
  runContextAction: (
    projectPath: string,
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

export interface ProjectManagerOptions {
  /** Override for global piframe home directory (`PIFRAME_HOME` / `~/.piframe`). */
  piframeHomeDir?: string
  /** Debounce interval in milliseconds for `fs.watch` events. */
  watchDebounceMs?: number
  /** Optional override for `revealInFinder` (defaults to Electron `shell.showItemInFolder`). */
  showItemInFolder?: (fullPath: string) => void
}

interface ActiveProjectContext {
  projectPath: string
  info: ProjectInfo
}

function defaultShowItemInFolder(fullPath: string): void {
  const shellModule = (
    electron as unknown as { shell?: { showItemInFolder?: (p: string) => void } }
  ).shell
  if (shellModule && typeof shellModule.showItemInFolder === 'function') {
    shellModule.showItemInFolder(fullPath)
  }
}

export class ProjectManager {
  private readonly piframeHomeDir?: string
  private readonly store: PiframeStateStore
  private readonly watchDebounceMs: number
  private readonly showItemInFolderFn: (fullPath: string) => void

  private active: ActiveProjectContext | null = null
  private watcher: FSWatcher | null = null
  private globalSettingsWatcher: FSWatcher | null = null
  private watchDebounceTimer: ReturnType<typeof setTimeout> | null = null
  private readonly pendingWatchPaths = new Set<string>()
  private readonly lastSelfWriteMtimeMs = new Map<string, number>()
  private lastSelfProjectSettingsMtimeMs: number | null = null
  private readonly watchListeners = new Set<(event: ProjectWatchEvent) => void>()
  private readonly settingsListeners = new Set<(resolved: ResolvedPiframeSettings) => void>()
  private readonly fileLayerStatusListeners = new Set<(status: ProjectFileLayerStatus) => void>()
  private fileLayer: ProjectFileLayer | null = null
  private unsubFileLayerChange: (() => void) | null = null
  private readonly contextActionProviders = new Map<string, FileTreeContextActionProvider[]>()
  private readonly contextActionRoutes = new Map<string, FileTreeContextActionProvider>()

  constructor(options?: ProjectManagerOptions) {
    this.piframeHomeDir = options?.piframeHomeDir
    this.store = new PiframeStateStore(options?.piframeHomeDir)
    this.watchDebounceMs = options?.watchDebounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS
    this.showItemInFolderFn = options?.showItemInFolder ?? defaultShowItemInFolder
  }

  open(projectPath: string): ProjectState {
    if (typeof projectPath !== 'string' || projectPath.trim().length === 0) {
      throw new ProjectPathError('EINVAL', 'Project path must not be empty.')
    }
    if (!existsSync(projectPath) || !statSync(projectPath).isDirectory()) {
      throw new ProjectPathError('ENOENT', `Project directory does not exist: ${projectPath}`)
    }

    const realProjectPath = getRealProjectRoot(projectPath)
    this.close()

    const info: ProjectInfo = {
      path: realProjectPath,
      name: path.basename(realProjectPath),
      lastOpenedAt: Date.now()
    }

    this.active = {
      projectPath: realProjectPath,
      info
    }
    this.store.invalidateProjectCache(realProjectPath)

    this.store.invalidateGlobalCache()
    this.recordRecentProject(info)
    this.startWatcher(realProjectPath)

    const { settings } = this.store.getMergedSettings(realProjectPath)
    const tree = this.buildEffectiveTree(realProjectPath)

    this.emitFileLayerStatusChanged()

    return {
      project: info,
      settings,
      tree
    }
  }

  close(): void {
    this.stopWatcher()
    try {
      this.fileLayer?.onProjectClosed?.()
    } catch {
      // Best-effort key wipe.
    }
    if (this.active !== null) {
      this.store.setProjectTrusted(this.active.projectPath, false)
      this.store.invalidateProjectCache(this.active.projectPath)
      this.active = null
    }
    this.lastSelfProjectSettingsMtimeMs = null
    this.contextActionRoutes.clear()
    this.emitFileLayerStatusChanged()
  }

  getProjectPath(): string | null {
    return this.active?.projectPath ?? null
  }

  getState(): ProjectState | null {
    if (this.active === null) {
      return null
    }
    const { settings } = this.store.getMergedSettings(this.active.projectPath)
    const tree = this.buildEffectiveTree(this.active.projectPath)
    return {
      project: { ...this.active.info },
      settings,
      tree
    }
  }

  getSettings(): ProjectSettings {
    return this.store.getMergedSettings(this.active?.projectPath ?? null).settings
  }

  setProjectTrusted(projectPath: string, trusted: boolean): void {
    if (!this.active || getRealProjectRoot(projectPath) !== this.active.projectPath) return
    if (this.store.setProjectTrusted(this.active.projectPath, trusted)) {
      this.emitSettingsChanged(this.getScopedSettings())
    }
  }

  getScopedSettings(): ResolvedPiframeSettings {
    return this.store.getMergedSettings(this.active?.projectPath ?? null)
  }

  updateSettings(
    patch: Partial<ProjectSettings>,
    scope: PiframeSettingsScope = 'global'
  ): ProjectSettings {
    const projectPath = this.active?.projectPath ?? null
    const resolved = this.store.updateSettings(projectPath, patch, scope)
    if (scope === 'project' && projectPath) {
      this.recordSelfProjectSettingsWrite(projectPath)
    }
    return resolved.settings
  }

  resetProjectSettingOverride(
    keys: PiframeSettingKey | readonly PiframeSettingKey[]
  ): ResolvedPiframeSettings {
    const active = this.requireActive()
    const keyList = Array.isArray(keys) ? keys : [keys]
    const resolved = this.store.resetProjectOverride(active.projectPath, keyList)
    this.recordSelfProjectSettingsWrite(active.projectPath)
    return resolved
  }

  onSettingsChanged(listener: (resolved: ResolvedPiframeSettings) => void): () => void {
    this.settingsListeners.add(listener)
    return () => {
      this.settingsListeners.delete(listener)
    }
  }

  getTree(): ProjectTreeNode[] {
    const active = this.requireActive()
    return this.buildEffectiveTree(active.projectPath)
  }

  setFileLayer(layer: ProjectFileLayer | null): void {
    if (this.unsubFileLayerChange) {
      this.unsubFileLayerChange()
      this.unsubFileLayerChange = null
    }
    if (this.fileLayer && this.fileLayer !== layer) {
      try {
        this.fileLayer.onProjectClosed?.()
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

  getFileLayerStatus(): ProjectFileLayerStatus {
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
    const snap = this.fileLayer.getStatus(this.active.projectPath)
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

  onFileLayerStatusChanged(listener: (status: ProjectFileLayerStatus) => void): () => void {
    this.fileLayerStatusListeners.add(listener)
    return () => {
      this.fileLayerStatusListeners.delete(listener)
    }
  }

  isProtectedPath(relPath: string): boolean {
    if (!this.active || !this.fileLayer) return false
    try {
      const normalized = normalizeRelPath(relPath)
      return this.fileLayer.isProtectedPath(this.active.projectPath, normalized)
    } catch {
      return false
    }
  }

  isProtectedDiskPath(diskRelPath: string): boolean {
    if (!this.active || !this.fileLayer) return false
    try {
      const normalized = normalizeRelPath(diskRelPath)
      if (this.fileLayer.isMetadataPath(normalized)) return true
      if (this.fileLayer.isProtectedPath(this.active.projectPath, normalized)) return true
      const logical = this.fileLayer.toLogicalPath(normalized)
      if (logical !== null && this.fileLayer.isProtectedPath(this.active.projectPath, logical)) {
        return true
      }
      return false
    } catch {
      return false
    }
  }

  readAssetForProtocol(relPath: string): ProjectFileLayerAssetResult | null {
    if (!this.active || !this.fileLayer?.readAssetBytes) return null
    return this.fileLayer.readAssetBytes(this.active.projectPath, relPath)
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
    const projectPath = this.active.projectPath
    const isRoot = typeof relPath === 'string' && relPath.trim() === ''

    const merged: FileTreeContextAction[] = []
    let node: ProjectTreeNode | null = null
    if (!isRoot) {
      const normalized = normalizeRelPath(relPath)
      node = this.findTreeNode(this.getTree(), normalized)
      if (!node) return []

      if (this.fileLayer?.getContextActions) {
        merged.push(...this.fileLayer.getContextActions(projectPath, node))
      }
    }

    const providerSnapshot = [...this.contextActionProviders.entries()].map(
      ([extensionId, providers]) => [extensionId, [...providers]] as const
    )

    for (const [extensionId, providers] of providerSnapshot) {
      for (const provider of providers) {
        if (this.active?.projectPath !== projectPath) {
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
            ? await provider.getRootContextActions!(projectPath)
            : await provider.getContextActions(projectPath, node!)
          if (this.active?.projectPath !== projectPath) {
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
          if (this.active?.projectPath !== projectPath) {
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
      return { status: 'error', message: 'No project is currently open.' }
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
      const result = await provider.runContextAction(this.active.projectPath, rawId, normalized)
      if (result.status === 'ok') {
        this.emitWatchEvent({ type: 'tree-changed' })
      }
      return result
    }

    const normalized = normalizeRelPath(relPath)
    if (!this.fileLayer?.runContextAction) {
      return { status: 'error', message: 'No file layer is active for this project.' }
    }
    const result = await this.fileLayer.runContextAction(this.active.projectPath, actionId, normalized)
    if (result.status === 'ok') {
      this.emitFileLayerStatusChanged()
      this.emitWatchEvent({ type: 'tree-changed' })
    }
    return result
  }

  getRecent(): ProjectInfo[] {
    const recentFile = resolveRecentProjectsReadPath(this.piframeHomeDir)
    if (recentFile === null || !existsSync(recentFile)) {
      return []
    }
    try {
      const raw: unknown = JSON.parse(readFileSync(recentFile, 'utf8'))
      if (!Array.isArray(raw)) {
        return []
      }
      const valid: ProjectInfo[] = []
      for (const item of raw) {
        if (
          typeof item === 'object' &&
          item !== null &&
          typeof (item as ProjectInfo).path === 'string' &&
          typeof (item as ProjectInfo).name === 'string' &&
          typeof (item as ProjectInfo).lastOpenedAt === 'number' &&
          existsSync((item as ProjectInfo).path)
        ) {
          try {
            if (statSync((item as ProjectInfo).path).isDirectory()) {
              valid.push({
                path: (item as ProjectInfo).path,
                name: (item as ProjectInfo).name,
                lastOpenedAt: (item as ProjectInfo).lastOpenedAt
              })
            }
          } catch {
            // Skip inaccessible paths.
          }
        }
      }
      return valid.sort((a, b) => b.lastOpenedAt - a.lastOpenedAt).slice(0, MAX_RECENT_PROJECTS)
    } catch {
      return []
    }
  }

  removeRecent(projectPath: string): ProjectInfo[] {
    const recentFile = this.getRecentProjectsFilePath()
    if (recentFile === null) {
      return []
    }
    let resolvedTarget = path.resolve(projectPath)
    try {
      resolvedTarget = realpathSync(resolvedTarget)
    } catch {
      // Keep resolved path when target no longer exists.
    }
    const updated = this.getRecent().filter((item) => {
      if (item.path === projectPath || item.path === resolvedTarget) {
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

  onWatchEvent(listener: (event: ProjectWatchEvent) => void): () => void {
    this.watchListeners.add(listener)
    return () => {
      this.watchListeners.delete(listener)
    }
  }

  // --- files.* ---

  statFile(relPath: string): FileStatResult {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.statFile?.(active.projectPath, relPath)
    if (intercepted) return intercepted
    return statProjectFile(active.projectPath, relPath)
  }

  readText(relPath: string): FileTextResult {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.readText?.(active.projectPath, relPath)
    if (intercepted) return intercepted
    return readProjectText(active.projectPath, relPath)
  }

  readBytes(relPath: string): FileBytesResult {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.readBytes?.(active.projectPath, relPath)
    if (intercepted) return intercepted
    return readProjectBytes(active.projectPath, relPath)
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
      active.projectPath,
      normalized,
      content,
      expectedHash,
      context
    )
    const result = intercepted ?? writeProjectText(active.projectPath, normalized, content, expectedHash)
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
      active.projectPath,
      normalized,
      bytes,
      expectedHash,
      context
    )
    const result = intercepted ?? writeProjectBytes(active.projectPath, normalized, bytes, expectedHash)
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
    resolveProjectPath(active.projectPath, normalized)
    return toAssetUrl(normalized)
  }

  createFile(parentRelPath: string, name: string, initialContent?: string): ProjectTreeNode {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.createFile?.(
      active.projectPath,
      parentRelPath,
      name,
      initialContent
    )
    if (intercepted) {
      this.emitFileLayerStatusChanged()
      return intercepted
    }
    return createProjectFile(active.projectPath, parentRelPath, name, initialContent)
  }

  createFolder(parentRelPath: string, name: string): ProjectTreeNode {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.createFolder?.(active.projectPath, parentRelPath, name)
    if (intercepted) return intercepted
    return createProjectFolder(active.projectPath, parentRelPath, name)
  }

  rename(relPath: string, newName: string): ProjectTreeNode {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.rename?.(active.projectPath, relPath, newName)
    const { oldRelPath, newRelPath, node } =
      intercepted ?? renameProjectEntry(active.projectPath, relPath, newName)
    if (oldRelPath !== newRelPath) {
      this.syncRenamedReferences(active, oldRelPath, newRelPath)
    }
    return node
  }

  duplicate(relPath: string): ProjectTreeNode {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.duplicate?.(active.projectPath, relPath)
    if (intercepted) {
      this.emitFileLayerStatusChanged()
      return intercepted
    }
    return duplicateProjectEntry(active.projectPath, relPath)
  }

  copy(sourceRelPath: string, targetFolderRelPath: string): ProjectTreeNode {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.copy?.(
      active.projectPath,
      sourceRelPath,
      targetFolderRelPath
    )
    if (intercepted) {
      this.emitFileLayerStatusChanged()
      return intercepted
    }
    return copyProjectEntry(active.projectPath, sourceRelPath, targetFolderRelPath)
  }

  delete(relPath: string): void {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.delete?.(active.projectPath, relPath)
    const deletedRelPath = intercepted ?? deleteProjectEntry(active.projectPath, relPath)
    this.syncDeletedReferences(active, deletedRelPath)
    if (intercepted !== null && intercepted !== undefined) {
      this.emitFileLayerStatusChanged()
    }
  }

  move(sourceRelPath: string, targetFolderRelPath: string): ProjectTreeNode {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.move?.(active.projectPath, sourceRelPath, targetFolderRelPath)
    const { oldRelPath, newRelPath, node } =
      intercepted ?? moveProjectEntry(active.projectPath, sourceRelPath, targetFolderRelPath)
    if (oldRelPath !== newRelPath) {
      this.syncRenamedReferences(active, oldRelPath, newRelPath)
    }
    return node
  }

  resolveAbsolutePath(relPath: string): string {
    const active = this.requireActive()
    return resolveProjectPath(active.projectPath, relPath, { mustExist: true })
  }

  validateExistingProjectPath(relPath: string): { path: string; kind: 'file' | 'folder' } {
    const active = this.requireActive()
    const normalized = normalizeRelPath(relPath)
    if (this.fileLayer?.isProtectedPath(active.projectPath, normalized)) {
      resolveProjectPath(active.projectPath, normalized)
      return { path: normalized, kind: 'file' }
    }
    const absPath = resolveProjectPath(active.projectPath, normalized, { mustExist: true })
    const st = statSync(absPath)
    if (st.isDirectory()) {
      return { path: normalized, kind: 'folder' }
    }
    if (st.isFile()) {
      return { path: normalized, kind: 'file' }
    }
    throw new ProjectPathError('EINVAL', `Path is neither a regular file nor a folder: ${relPath}`)
  }

  revealInFinder(relPath: string): void {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.resolveRevealPath?.(active.projectPath, relPath)
    const absPath =
      intercepted ??
      resolveProjectPath(active.projectPath, relPath, {
        allowEmpty: true,
        mustExist: true
      })
    this.showItemInFolderFn(absPath)
  }

  importDropped(targetFolderRelPath: string, sourcePaths: string[]): ProjectTreeNode[] {
    const active = this.requireActive()
    const intercepted = this.fileLayer?.importDropped?.(
      active.projectPath,
      targetFolderRelPath,
      sourcePaths
    )
    if (intercepted) {
      this.emitFileLayerStatusChanged()
      return intercepted
    }
    return importDroppedEntries(active.projectPath, targetFolderRelPath, sourcePaths)
  }

  // --- nav.* ---

  setActiveFile(relPath: string | null): void {
    const active = this.requireActive()
    if (relPath === null) {
      this.store.updateSettings(active.projectPath, { activeFilePath: null })
      return
    }
    const normalized = normalizeRelPath(relPath)
    resolveProjectPath(active.projectPath, normalized)
    this.store.updateSettings(active.projectPath, { activeFilePath: normalized })
    this.store.recordNavigation(active.projectPath, normalized)
  }

  getActiveFile(): { path: string } | null {
    if (this.active === null) {
      return null
    }
    const activePath = this.store.getWorkspaceState(this.active.projectPath).activeFilePath
    return activePath === null ? null : { path: activePath }
  }

  getNavigationHistory(limit?: number): NavigationEntry[] {
    if (this.active === null) {
      return []
    }
    return this.store.getNavigationHistory(this.active.projectPath, limit)
  }

  // --- unread sessions & AI hooks ---

  getUnreadSessionIds(): string[] {
    if (this.active === null) {
      return []
    }
    return this.store.getUnreadSessionIds(this.active.projectPath)
  }

  isSessionUnread(sessionId: string): boolean {
    if (this.active === null) {
      return false
    }
    return this.store.isSessionUnread(this.active.projectPath, sessionId)
  }

  setSessionUnread(sessionId: string, unread: boolean): void {
    if (this.active === null) {
      return
    }
    this.store.setSessionUnread(this.active.projectPath, sessionId, unread)
  }

  pruneUnreadSessions(validSessionIds: ReadonlySet<string>): void {
    if (this.active === null) {
      return
    }
    this.store.pruneUnreadSessions(this.active.projectPath, validSessionIds)
  }

  onFilesModifiedByAi(relPaths: string[]): void {
    if (this.active === null || relPaths.length === 0) {
      return
    }
    const projectPath = this.active.projectPath
    for (const rawPath of relPaths) {
      let normalized: string
      try {
        normalized = normalizeRelPath(rawPath)
      } catch {
        continue
      }
      const absPath = path.resolve(projectPath, normalized)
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

  private buildEffectiveTree(projectPath: string): ProjectTreeNode[] {
    const raw = buildProjectTree(projectPath)
    if (!this.fileLayer) return raw
    const transformed = applyGitignoreToTree(
      projectPath,
      this.fileLayer.transformTree(projectPath, raw)
    )
    if (!this.fileLayer.getContextActions) return transformed
    const getActions = this.fileLayer.getContextActions
    const attachActions = (nodes: ProjectTreeNode[]): ProjectTreeNode[] =>
      nodes.map((node) => {
        const actions = getActions(projectPath, node)
        const children = node.children ? attachActions(node.children) : undefined
        return {
          ...node,
          ...(actions.length > 0 ? { contextActions: actions } : {}),
          ...(children ? { children } : {})
        }
      })
    return attachActions(transformed)
  }

  private findTreeNode(nodes: ProjectTreeNode[], relPath: string): ProjectTreeNode | null {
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

  private requireActive(): ActiveProjectContext {
    if (this.active === null) {
      throw new ProjectPathError('ENOENT', 'No project is currently open.')
    }
    return this.active
  }

  private syncRenamedReferences(
    active: ActiveProjectContext,
    oldRelPath: string,
    newRelPath: string
  ): void {
    this.store.renameNavigationHistory(active.projectPath, oldRelPath, newRelPath)
    const currentSettings = this.store.getWorkspaceState(active.projectPath)
    const patch: Partial<ProjectSettings> = {}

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
      this.store.updateSettings(active.projectPath, patch)
    }
  }

  private syncDeletedReferences(active: ActiveProjectContext, deletedRelPath: string): void {
    this.store.deleteNavigationHistory(active.projectPath, deletedRelPath)
    const currentSettings = this.store.getWorkspaceState(active.projectPath)
    const patch: Partial<ProjectSettings> = {}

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
      this.store.updateSettings(active.projectPath, patch)
    }
  }

  private getRecentProjectsFilePath(): string {
    return getRecentProjectsPath(this.piframeHomeDir)
  }

  private recordSelfProjectSettingsWrite(projectPath: string): void {
    const settingsPath = getProjectSettingsPath(projectPath)
    try {
      this.lastSelfProjectSettingsMtimeMs = existsSync(settingsPath)
        ? statSync(settingsPath).mtimeMs
        : null
    } catch {
      this.lastSelfProjectSettingsMtimeMs = null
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

  private handleExternalProjectSettingsChange(projectPath: string): void {
    const settingsPath = getProjectSettingsPath(projectPath)
    let currentMtimeMs: number | null = null
    try {
      currentMtimeMs = existsSync(settingsPath) ? statSync(settingsPath).mtimeMs : null
    } catch {
      currentMtimeMs = null
    }
    if (
      currentMtimeMs !== null &&
      this.lastSelfProjectSettingsMtimeMs !== null &&
      currentMtimeMs === this.lastSelfProjectSettingsMtimeMs
    ) {
      this.lastSelfProjectSettingsMtimeMs = null
      return
    }
    this.store.invalidateProjectCache(projectPath)
    const resolved = this.store.getMergedSettings(projectPath)
    this.emitSettingsChanged(resolved)
  }

  private recordRecentProject(info: ProjectInfo): void {
    const recentFile = this.getRecentProjectsFilePath()
    try {
      mkdirSync(path.dirname(recentFile), { recursive: true })
      const existing = this.getRecent().filter((item) => item.path !== info.path)
      const updated = [info, ...existing].slice(0, MAX_RECENT_PROJECTS)
      atomicWriteBytes(recentFile, JSON.stringify(updated, null, 2))
    } catch {
      // Non-fatal.
    }
  }

  private startWatcher(realProjectPath: string): void {
    // Watch the containing directory so atomic replacements stay visible.
    try {
      this.globalSettingsWatcher = watch(this.store.getHomeDir(), (_, filename) => {
        if (filename && filename !== 'settings.json') return
        if (this.active?.projectPath !== realProjectPath) return
        this.store.invalidateGlobalCache()
        this.emitSettingsChanged(this.getScopedSettings())
      })
      this.globalSettingsWatcher.on('error', () => this.globalSettingsWatcher?.close())
    } catch {
      // The global home can be unavailable even when the project is readable.
      this.globalSettingsWatcher = null
    }
    try {
      this.watcher = watch(realProjectPath, { recursive: true }, (_eventType, filename) => {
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
          normalized === `${PIFRAME_PROJECT_DIR}/state.json` ||
          PIFRAME_TMP_FILE_RE.test(normalized)
        ) {
          return
        }
        if (normalized === `${PIFRAME_PROJECT_DIR}/settings.json`) {
          this.handleExternalProjectSettingsChange(realProjectPath)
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
    const projectPath = this.active.projectPath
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

      const absPath = path.resolve(projectPath, diskRelPath)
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

  private emitWatchEvent(event: ProjectWatchEvent): void {
    for (const listener of this.watchListeners) {
      try {
        listener(event)
      } catch {
        // Isolate listener failures.
      }
    }
  }
}
