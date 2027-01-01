/**
 * Generic virtual file-layer hook interface for `ProjectManager` and `piframe-asset://`.
 *
 * Allows a `piframe.main` extension backend to transparently intercept project tree
 * building, file I/O, asset serving, and watcher path translation while keeping
 * file viewers/editors completely decoupled and Pi tools strictly isolated.
 */

import type {
  FileBinaryWriteResult,
  FileBytesResult,
  FileLayerActionResult,
  FileStatResult,
  FileTextResult,
  FileTreeContextAction,
  FileWriteContext,
  FileWriteResult,
  ProjectFileLayerStatus,
  ProjectTreeNode
} from '../../shared/types'

/**
 * Deterministic prefix carried across Electron IPC error serialization so renderer callers
 * can recognize locked-file-layer failures without relying on custom Error properties.
 */
export const PIFRAME_FILE_LAYER_LOCKED_PREFIX = 'PIFRAME_FILE_LAYER_LOCKED:'

export class ProjectFileLayerLockedError extends Error {
  readonly code = 'ELOCKED'

  constructor(message = 'This file requires unlocking by the active file layer.') {
    super(
      message.startsWith(PIFRAME_FILE_LAYER_LOCKED_PREFIX)
        ? message
        : `${PIFRAME_FILE_LAYER_LOCKED_PREFIX} ${message}`
    )
    this.name = 'ProjectFileLayerLockedError'
  }
}

export function isFileLayerLockedError(err: unknown): boolean {
  if (err instanceof ProjectFileLayerLockedError) return true
  if (err instanceof Error) {
    return err.message.includes(PIFRAME_FILE_LAYER_LOCKED_PREFIX)
  }
  if (typeof err === 'string') {
    return err.includes(PIFRAME_FILE_LAYER_LOCKED_PREFIX)
  }
  return false
}

export type ProjectFileLayerAssetResult =
  | { status: 'ok'; bytes: Uint8Array; isProtected: boolean }
  | { status: 'locked' }

export interface ProjectFileLayerStatusSnapshot {
  initialized: boolean
  locked: boolean
  protectedFileCount: number
}

export interface ProjectFileLayer {
  readonly id: string
  readonly extensionId: string
  readonly label: string
  readonly promptEntryUrl?: string | null

  /** Filters/maps raw scanned tree nodes into logical UI nodes (e.g. lock badges, suffix stripping). */
  transformTree: (projectPath: string, nodes: ProjectTreeNode[]) => ProjectTreeNode[]

  /** Returns true when `diskRelPath` is a hidden metadata file owned by this layer. */
  isMetadataPath: (diskRelPath: string) => boolean

  /** Maps a disk-relative path (from fs.watch) to its logical project path, or null to suppress file events. */
  toLogicalPath: (diskRelPath: string) => string | null

  /** Returns true when `logicalRelPath` refers to a protected file or protected folder. */
  isProtectedPath: (projectPath: string, logicalRelPath: string) => boolean

  /** Returns current lock/initialization state for the open project. */
  getStatus: (projectPath: string) => ProjectFileLayerStatusSnapshot

  /** Subscribes to status/tree changes initiated by the layer. */
  onChange?: (listener: () => void) => () => void

  /** Invoked when the project closes or switches so the layer can release project-scoped state. */
  onProjectClosed?: () => void

  /** Releases unlocked keys/state immediately without closing the project. */
  lock?: () => void

  // --- Intercepted file primitives (returning null falls through to default disk I/O) ---

  statFile?: (projectPath: string, logicalRelPath: string) => FileStatResult | null
  readText?: (projectPath: string, logicalRelPath: string) => FileTextResult | null
  readBytes?: (projectPath: string, logicalRelPath: string) => FileBytesResult | null
  readAssetBytes?: (projectPath: string, logicalRelPath: string) => ProjectFileLayerAssetResult | null
  writeText?: (
    projectPath: string,
    logicalRelPath: string,
    content: string,
    expectedHash?: string | null,
    context?: FileWriteContext
  ) => FileWriteResult | null
  writeBytes?: (
    projectPath: string,
    logicalRelPath: string,
    bytes: Uint8Array,
    expectedHash?: string | null,
    context?: FileWriteContext
  ) => FileBinaryWriteResult | null
  createFile?: (
    projectPath: string,
    parentRelPath: string,
    name: string,
    initialContent?: string
  ) => ProjectTreeNode | null
  createFolder?: (
    projectPath: string,
    parentRelPath: string,
    name: string
  ) => ProjectTreeNode | null
  rename?: (
    projectPath: string,
    logicalRelPath: string,
    newName: string
  ) => { oldRelPath: string; newRelPath: string; node: ProjectTreeNode } | null
  duplicate?: (projectPath: string, logicalRelPath: string) => ProjectTreeNode | null
  copy?: (
    projectPath: string,
    sourceLogicalRelPath: string,
    targetFolderRelPath: string
  ) => ProjectTreeNode | null
  delete?: (projectPath: string, logicalRelPath: string) => string | null
  move?: (
    projectPath: string,
    sourceLogicalRelPath: string,
    targetFolderRelPath: string
  ) => { oldRelPath: string; newRelPath: string; node: ProjectTreeNode } | null
  resolveRevealPath?: (projectPath: string, logicalRelPath: string) => string | null
  importDropped?: (
    projectPath: string,
    targetFolderRelPath: string,
    sourcePaths: string[]
  ) => ProjectTreeNode[] | null

  // --- Contributed sidebar context actions ---

  getContextActions?: (projectPath: string, node: ProjectTreeNode) => FileTreeContextAction[]
  runContextAction?: (
    projectPath: string,
    actionId: string,
    logicalRelPath: string
  ) => Promise<FileLayerActionResult>
}

export const UNREGISTERED_FILE_LAYER_STATUS: ProjectFileLayerStatus = {
  registered: false,
  extensionId: null,
  label: null,
  initialized: false,
  locked: false,
  promptEntryUrl: null,
  protectedFileCount: 0
}
