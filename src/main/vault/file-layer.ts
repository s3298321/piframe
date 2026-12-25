/**
 * Generic virtual file-layer hook interface for `VaultManager` and `piframe-asset://`.
 *
 * Allows a `piframe.main` extension backend to transparently intercept vault tree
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
  VaultFileLayerStatus,
  VaultTreeNode
} from '../../shared/types'

/**
 * Deterministic prefix carried across Electron IPC error serialization so renderer callers
 * can recognize locked-file-layer failures without relying on custom Error properties.
 */
export const PIFRAME_FILE_LAYER_LOCKED_PREFIX = 'PIFRAME_FILE_LAYER_LOCKED:'

export class VaultFileLayerLockedError extends Error {
  readonly code = 'ELOCKED'

  constructor(message = 'This file requires unlocking by the active file layer.') {
    super(
      message.startsWith(PIFRAME_FILE_LAYER_LOCKED_PREFIX)
        ? message
        : `${PIFRAME_FILE_LAYER_LOCKED_PREFIX} ${message}`
    )
    this.name = 'VaultFileLayerLockedError'
  }
}

export function isFileLayerLockedError(err: unknown): boolean {
  if (err instanceof VaultFileLayerLockedError) return true
  if (err instanceof Error) {
    return err.message.includes(PIFRAME_FILE_LAYER_LOCKED_PREFIX)
  }
  if (typeof err === 'string') {
    return err.includes(PIFRAME_FILE_LAYER_LOCKED_PREFIX)
  }
  return false
}

export type VaultFileLayerAssetResult =
  | { status: 'ok'; bytes: Uint8Array; isProtected: boolean }
  | { status: 'locked' }

export interface VaultFileLayerStatusSnapshot {
  initialized: boolean
  locked: boolean
  protectedFileCount: number
}

export interface VaultFileLayer {
  readonly id: string
  readonly extensionId: string
  readonly label: string
  readonly promptEntryUrl?: string | null

  /** Filters/maps raw scanned tree nodes into logical UI nodes (e.g. lock badges, suffix stripping). */
  transformTree: (vaultPath: string, nodes: VaultTreeNode[]) => VaultTreeNode[]

  /** Returns true when `diskRelPath` is a hidden metadata file owned by this layer. */
  isMetadataPath: (diskRelPath: string) => boolean

  /** Maps a disk-relative path (from fs.watch) to its logical vault path, or null to suppress file events. */
  toLogicalPath: (diskRelPath: string) => string | null

  /** Returns true when `logicalRelPath` refers to a protected file or protected folder. */
  isProtectedPath: (vaultPath: string, logicalRelPath: string) => boolean

  /** Returns current lock/initialization state for the open vault. */
  getStatus: (vaultPath: string) => VaultFileLayerStatusSnapshot

  /** Subscribes to status/tree changes initiated by the layer. */
  onChange?: (listener: () => void) => () => void

  /** Invoked when the vault closes or switches so the layer can release vault-scoped state. */
  onVaultClosed?: () => void

  /** Releases unlocked keys/state immediately without closing the vault. */
  lock?: () => void

  /** Seals arbitrary bytes under the active layer's key material with AAD binding. */
  encryptPayload?: (vaultPath: string, plaintext: Uint8Array, aad: string) => Uint8Array

  /** Authenticates and unseals bytes previously sealed by `encryptPayload` with matching AAD. */
  decryptPayload?: (vaultPath: string, envelope: Uint8Array, aad: string) => Uint8Array

  // --- Intercepted file primitives (returning null falls through to default disk I/O) ---

  statFile?: (vaultPath: string, logicalRelPath: string) => FileStatResult | null
  readText?: (vaultPath: string, logicalRelPath: string) => FileTextResult | null
  readBytes?: (vaultPath: string, logicalRelPath: string) => FileBytesResult | null
  readAssetBytes?: (vaultPath: string, logicalRelPath: string) => VaultFileLayerAssetResult | null
  writeText?: (
    vaultPath: string,
    logicalRelPath: string,
    content: string,
    expectedHash?: string | null,
    context?: FileWriteContext
  ) => FileWriteResult | null
  writeBytes?: (
    vaultPath: string,
    logicalRelPath: string,
    bytes: Uint8Array,
    expectedHash?: string | null,
    context?: FileWriteContext
  ) => FileBinaryWriteResult | null
  createFile?: (
    vaultPath: string,
    parentRelPath: string,
    name: string,
    initialContent?: string
  ) => VaultTreeNode | null
  createFolder?: (
    vaultPath: string,
    parentRelPath: string,
    name: string
  ) => VaultTreeNode | null
  rename?: (
    vaultPath: string,
    logicalRelPath: string,
    newName: string
  ) => { oldRelPath: string; newRelPath: string; node: VaultTreeNode } | null
  duplicate?: (vaultPath: string, logicalRelPath: string) => VaultTreeNode | null
  copy?: (
    vaultPath: string,
    sourceLogicalRelPath: string,
    targetFolderRelPath: string
  ) => VaultTreeNode | null
  delete?: (vaultPath: string, logicalRelPath: string) => string | null
  move?: (
    vaultPath: string,
    sourceLogicalRelPath: string,
    targetFolderRelPath: string
  ) => { oldRelPath: string; newRelPath: string; node: VaultTreeNode } | null
  resolveRevealPath?: (vaultPath: string, logicalRelPath: string) => string | null
  importDropped?: (
    vaultPath: string,
    targetFolderRelPath: string,
    sourcePaths: string[]
  ) => VaultTreeNode[] | null

  // --- Contributed sidebar context actions ---

  getContextActions?: (vaultPath: string, node: VaultTreeNode) => FileTreeContextAction[]
  runContextAction?: (
    vaultPath: string,
    actionId: string,
    logicalRelPath: string
  ) => Promise<FileLayerActionResult>
}

export const UNREGISTERED_FILE_LAYER_STATUS: VaultFileLayerStatus = {
  registered: false,
  extensionId: null,
  label: null,
  initialized: false,
  locked: false,
  promptEntryUrl: null,
  protectedFileCount: 0
}
