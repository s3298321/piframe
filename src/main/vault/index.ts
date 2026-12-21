/**
 * Public exports for the piframe Vault, SQLite & File System backend.
 */

export { type RawNavigationRecord, type SessionMetaInput, VaultDatabase } from './db'
export {
  atomicWriteBytes,
  buildSingleNode,
  buildVaultTree,
  computeSha256,
  createVaultFile,
  createVaultFolder,
  deleteVaultEntry,
  getFileExtension,
  getMediaMimeType,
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
export { VaultManager, type VaultManagerOptions } from './manager'
export {
  fromAssetUrl,
  fromChatMediaUrl,
  getRealVaultRoot,
  isHiddenSystemEntry,
  isInsidePiframeDir,
  isPathInsideRoot,
  isSymlinkEscapingVault,
  isValidChatMediaFileName,
  normalizeRelPath,
  PIFRAME_ASSET_HOST,
  PIFRAME_ASSET_SCHEME,
  PIFRAME_CHAT_MEDIA_DIR,
  PIFRAME_CHAT_MEDIA_HOST,
  PIFRAME_DIR,
  resolveVaultPath,
  toAssetUrl,
  toChatMediaUrl,
  toVaultRelPath,
  validateEntryName,
  VaultPathError,
  type VaultPathErrorCode
} from './paths'
export {
  createPiframeAssetHandler,
  PIFRAME_ASSET_SCHEME_PRIVILEGE,
  type ProtocolLike,
  registerPiframeAssetProtocol
} from './protocol'
