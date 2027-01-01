/**
 * Public exports for the piframe Project & File System backend.
 */

export {
  EXAMPLE_PROJECT_DIR_NAME,
  EXAMPLE_PROJECT_SENTINEL_REL_PATH,
  scaffoldExampleProject,
  type ExampleProjectExtensionSource,
  type ScaffoldExampleProjectOptions,
  type ScaffoldExampleProjectResult
} from './example-project'
export {
  atomicWriteBytes,
  buildSingleNode,
  buildProjectTree,
  computeSha256,
  copyProjectEntry,
  createProjectFile,
  createProjectFolder,
  deleteProjectEntry,
  duplicateProjectEntry,
  duplicateProjectFile,
  getFileExtension,
  getMediaMimeType,
  importDroppedEntries,
  moveProjectEntry,
  readProjectBytes,
  readProjectText,
  renameProjectEntry,
  splitFileNameStemAndExt,
  statProjectFile,
  TEMP_FILE_SUFFIX,
  uniqueDuplicateName,
  writeProjectBytes,
  writeProjectText
} from './files'
export {
  isFileLayerLockedError,
  PIFRAME_FILE_LAYER_LOCKED_PREFIX,
  UNREGISTERED_FILE_LAYER_STATUS,
  ProjectFileLayerLockedError,
  type ProjectFileLayer,
  type ProjectFileLayerAssetResult,
  type ProjectFileLayerStatusSnapshot
} from './file-layer'
export {
  getProjectSubframeOriginUrl,
  isAllowedProjectFrameUrl,
  isProjectSubframe,
  shouldBlockProjectFrameNavigation,
  shouldBlockProjectFrameRequest,
  PROJECT_ASSET_ORIGIN,
  ProjectFrameTrustTracker,
  type FrameLike,
  type RecordCommittedNavigationOptions,
  type ProjectFrameIsolationOptions,
  type ProjectFrameNavigationDetails,
  type ProjectFrameRequestDetails,
  type ProjectFrameTrustRecord
} from './frame-isolation'
export {
  applyGitignoreToTree,
  parseGitignore,
  type GitignoreRule
} from './gitignore'
export {
  ProjectManager,
  type FileTreeContextActionProvider,
  type ProjectManagerOptions
} from './manager'
export {
  fromAssetUrl,
  fromChatMediaUrl,
  getChatMediaStagingDir,
  getRealProjectRoot,
  isPathInsideRoot,
  isSymlinkEscapingProject,
  isValidChatMediaFileName,
  normalizeRelPath,
  peekChatMediaStagingDir,
  PIFRAME_ASSET_HOST,
  PIFRAME_ASSET_SCHEME,
  PIFRAME_CHAT_MEDIA_HOST,
  PIFRAME_CHAT_MEDIA_TEMP_SUBDIR,
  resetChatMediaStagingDir,
  resolveProjectPath,
  toAssetUrl,
  toChatMediaUrl,
  toProjectRelPath,
  validateEntryName,
  ProjectPathError,
  type ProjectPathErrorCode
} from './paths'
export {
  defaultGlobalSettings,
  defaultWorkspaceUiState,
  getGlobalSettingsPath,
  getRecentProjectsPath,
  resolveRecentProjectsReadPath,
  getProjectGitignorePath,
  getProjectPiframeDir,
  getProjectSettingsPath,
  getProjectStatePath,
  type GlobalPiframeSettings,
  mergeProjectSettings,
  PIFRAME_GLOBAL_DIR_NAME,
  PIFRAME_HOME_ENV,
  PIFRAME_PROJECT_DIR,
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
