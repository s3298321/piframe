/**
 * Shared contracts for `piframe-private` (backend main module and renderer UI modules).
 */

export interface ThemeState {
  theme: 'bond' | 'panda' | 'system'
  effectiveAppearance: 'dark' | 'light'
  reducedTransparency: boolean
}

export interface VaultTreeNode {
  path: string
  name: string
  kind: 'file' | 'folder'
  extension: string
  size?: number
  mtimeMs?: number
  badge?: string
  protected?: boolean
  contextActions?: FileTreeContextAction[]
  children?: VaultTreeNode[]
}

export interface FileStatResult {
  path: string
  name: string
  extension: string
  size: number
  mtimeMs: number
  hash: string
}

export interface FileTextResult extends FileStatResult {
  content: string
}

export interface FileBytesResult extends FileStatResult {
  bytes: Uint8Array
}

export interface FileWriteContext {
  sourceFilePath?: string
}

export type FileWriteResult =
  | { status: 'ok'; mtimeMs: number; hash: string }
  | { status: 'conflict'; diskContent: string; diskMtimeMs: number; diskHash: string }

export type FileBinaryWriteResult =
  | { status: 'ok'; mtimeMs: number; hash: string }
  | { status: 'conflict'; diskMtimeMs: number; diskHash: string }

export interface FileTreeContextAction {
  id: string
  label: string
  icon?: string
  separatorBefore?: boolean
}

export type FileLayerActionResult =
  | { status: 'ok' }
  | { status: 'needs_auth'; mode: 'setup' | 'unlock'; reason?: string }
  | { status: 'error'; message: string }

export type VaultFileLayerAssetResult =
  | { status: 'ok'; bytes: Uint8Array; isProtected: boolean }
  | { status: 'locked' }

export interface VaultFileLayerStatusSnapshot {
  initialized: boolean
  locked: boolean
  protectedFileCount: number
}

export interface PrivateRpcStatus extends VaultFileLayerStatusSnapshot {
  vaultPath: string | null
  algorithmSummary: string
}

export interface PrivateActionRpcResult {
  ok: boolean
  error?: string
  status?: PrivateRpcStatus
}

export interface ExtensionRpcApi {
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  onEvent?: (handler: (event: { extensionId: string; event: string; payload?: unknown }) => void) => () => void
}

export interface FileLayerPromptContext {
  readonly kind: 'fileLayerPrompt'
  readonly extensionId: string
  readonly mode: 'unlock' | 'setup'
  readonly vaultPath: string
  readonly targetPath?: string | null
  readonly reason?: string
  readonly theme: ThemeState
  readonly rpc: ExtensionRpcApi
  readonly onComplete: () => void
  readonly onCancel?: () => void
}

export interface SettingsTabExtensionContext {
  readonly kind: 'settingsTab'
  readonly extensionId: string
  readonly tabId: string
  readonly tabKey: `ext:${string}:${string}`
  readonly vaultPath: string | null
  readonly projectTrusted: boolean
  readonly theme: ThemeState
  readonly rpc: ExtensionRpcApi
  readonly onClose: () => void
}

export type BackendRpcHandler = (params: unknown) => Promise<unknown> | unknown

export interface VaultFileLayerRegistration {
  readonly id: string
  readonly label: string
  transformTree: (vaultPath: string, nodes: VaultTreeNode[]) => VaultTreeNode[]
  isMetadataPath: (diskRelPath: string) => boolean
  toLogicalPath: (diskRelPath: string) => string | null
  isProtectedPath: (vaultPath: string, logicalRelPath: string) => boolean
  getStatus: (vaultPath: string) => VaultFileLayerStatusSnapshot
  onChange?: (listener: () => void) => () => void
  lock: () => void
  onVaultClosed?: () => void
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
  getContextActions?: (vaultPath: string, node: VaultTreeNode) => FileTreeContextAction[]
  runContextAction?: (
    vaultPath: string,
    actionId: string,
    logicalRelPath: string
  ) => Promise<FileLayerActionResult>
}

export interface ExtensionBackendServicesApi {
  register: (name: string, handlers: Record<string, BackendRpcHandler>) => () => void
  has: (name: string) => boolean
  list: () => string[]
  call: <T = unknown>(name: string, method: string, params?: unknown) => Promise<T>
  onChanged: (cb: (services: string[]) => void) => () => void
}

export interface PiframeMainContext {
  extensionId: string
  extensionDir: string
  vaultPath: string | null
  registerRpc: (method: string, handler: BackendRpcHandler) => void
  emit: (event: string, payload?: unknown) => void
  services?: ExtensionBackendServicesApi
  registerFileLayer?: (layer: VaultFileLayerRegistration) => () => void
}
