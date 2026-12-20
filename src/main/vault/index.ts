/**
 * Public exports for the piframe Vault, SQLite & File System backend.
 */

export {
  decodeSketchSvg,
  MAX_IMAGE_BYTES,
  MAX_SKETCH_BYTES,
  MAX_SKETCH_SIZE,
  MIN_SKETCH_SIZE,
  ORPHAN_GRACE_MS,
  type PruneOrphansOptions,
  pruneVaultOrphanAssets,
  readVaultSketch,
  renderSketchSvg,
  saveVaultImage,
  saveVaultSketch,
  validateSketchData
} from './assets'
export { ContextScopeManager, extractReferencedAssetsFromMarkdown } from './context-scope'
export {
  type RawNavigationRecord,
  type SessionMetaInput,
  type StoredVenvRecord,
  type UpsertVenvInput,
  VaultDatabase
} from './db'
export {
  atomicWriteBytes,
  BINARY_PROBE_BYTES,
  buildVaultTree,
  computeSha256,
  createVaultFile,
  createVaultFolder,
  deleteVaultEntry,
  detectBinaryBuffer,
  detectLanguage,
  getFileExtension,
  getMediaMimeType,
  importDroppedEntries,
  MAX_FORCE_UTF8_BYTES,
  MAX_NOTEBOOK_FILE_BYTES,
  MAX_TEXT_FILE_BYTES,
  moveVaultEntry,
  readVaultFile,
  readVaultFileForceUtf8,
  renameVaultEntry,
  writeVaultFile
} from './files'
export { VaultManager, type VaultManagerOptions } from './manager'
export {
  fromAssetUrl,
  fromChatMediaUrl,
  getRealVaultRoot,
  isHiddenSystemEntry,
  isInsidePiframeDir,
  isInsidePythonVenv,
  isPathInsideRoot,
  isPythonVenvDir,
  isSymlinkEscapingVault,
  isValidChatMediaFileName,
  normalizeAssetsDir,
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
