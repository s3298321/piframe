/**
 * Public exports for the piframe Vault & File System backend.
 */

export {
  EXAMPLE_VAULT_DIR_NAME,
  EXAMPLE_VAULT_SENTINEL_REL_PATH,
  scaffoldExampleVault,
  type ExampleVaultExtensionSource,
  type ScaffoldExampleVaultOptions,
  type ScaffoldExampleVaultResult
} from './example-vault'
export {
  atomicWriteBytes,
  buildSingleNode,
  buildVaultTree,
  computeSha256,
  copyVaultEntry,
  createVaultFile,
  createVaultFolder,
  deleteVaultEntry,
  duplicateVaultEntry,
  duplicateVaultFile,
  getFileExtension,
  getMediaMimeType,
  importDroppedEntries,
  moveVaultEntry,
  readVaultBytes,
  readVaultText,
  renameVaultEntry,
  splitFileNameStemAndExt,
  statVaultFile,
  TEMP_FILE_SUFFIX,
  uniqueDuplicateName,
  writeVaultBytes,
  writeVaultText
} from './files'
export {
  isFileLayerLockedError,
  PIFRAME_FILE_LAYER_LOCKED_PREFIX,
  UNREGISTERED_FILE_LAYER_STATUS,
  VaultFileLayerLockedError,
  type VaultFileLayer,
  type VaultFileLayerAssetResult,
  type VaultFileLayerStatusSnapshot
} from './file-layer'
export {
  getVaultSubframeOriginUrl,
  isAllowedVaultFrameUrl,
  isVaultSubframe,
  shouldBlockVaultFrameNavigation,
  shouldBlockVaultFrameRequest,
  VAULT_ASSET_ORIGIN,
  VaultFrameTrustTracker,
  type FrameLike,
  type RecordCommittedNavigationOptions,
  type VaultFrameIsolationOptions,
  type VaultFrameNavigationDetails,
  type VaultFrameRequestDetails,
  type VaultFrameTrustRecord
} from './frame-isolation'
export {
  applyGitignoreToTree,
  parseGitignore,
  type GitignoreRule
} from './gitignore'
export {
  VaultManager,
  type FileTreeContextActionProvider,
  type VaultManagerOptions
} from './manager'
export {
  fromAssetUrl,
  fromChatMediaUrl,
  getChatMediaStagingDir,
  getRealVaultRoot,
  isPathInsideRoot,
  isSymlinkEscapingVault,
  isValidChatMediaFileName,
  normalizeRelPath,
  peekChatMediaStagingDir,
  PIFRAME_ASSET_HOST,
  PIFRAME_ASSET_SCHEME,
  PIFRAME_CHAT_MEDIA_HOST,
  PIFRAME_CHAT_MEDIA_TEMP_SUBDIR,
  resetChatMediaStagingDir,
  resolveVaultPath,
  toAssetUrl,
  toChatMediaUrl,
  toVaultRelPath,
  validateEntryName,
  VaultPathError,
  type VaultPathErrorCode
} from './paths'
export {
  defaultGlobalSettings,
  defaultWorkspaceUiState,
  getGlobalSettingsPath,
  getRecentVaultsPath,
  getVaultGitignorePath,
  getVaultPiframeDir,
  getVaultSettingsPath,
  getVaultStatePath,
  type GlobalPiframeSettings,
  mergeVaultSettings,
  PIFRAME_GLOBAL_DIR_NAME,
  PIFRAME_HOME_ENV,
  PIFRAME_VAULT_DIR,
  PiframeStateStore,
  resolvePiframeHomeDir,
  type WorkspaceUiState
} from './piframe-store'
export {
  createPiframeAssetHandler,
  PIFRAME_ASSET_SCHEME_PRIVILEGE,
  type PiframeAssetHandlerOptions,
  type ProtectedAssetReader,
  type ProtocolLike,
  registerPiframeAssetProtocol
} from './protocol'
