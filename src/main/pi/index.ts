/**
 * Public exports for the embedded `@earendil-works/pi-coding-agent` SDK backend.
 */

export { ensurePiAgentPaths, type PiAgentPaths, resolvePiAgentDir } from './agent-dir'
export { normalizeModelModalities, PiAuthManager, type PiAuthManagerOptions } from './auth'
export {
  createPiBuiltInExtensions,
  type PiBuiltInExtensionsOptions
} from './builtin-extensions'
export {
  createSubscriptionLimitsObserverExtension,
  decodeJwtAccountId,
  DEFAULT_SUBSCRIPTION_LIMIT_ADAPTERS,
  formatWindowLabel,
  openAiSubscriptionAdapter,
  type SubscriptionLimitAdapter,
  type SubscriptionLimitFetchContext,
  SubscriptionLimitsTracker,
  type SubscriptionLimitsTrackerOptions
} from './subscription-limits'
export {
  createAwarenessExtension,
  createNavigationExtension
} from './workspace-extensions'
export {
  getCodemodeSettings,
  listBuiltinExtensions,
  PI_BUILTIN_EXTENSION_CATALOG,
  setBuiltinExtensionState,
  setExtensionEnabled,
  updateCodemodeSettings
} from './builtin-settings'
export {
  fetchOfficialExtensionCatalog,
  type FetchOfficialCatalogOptions,
  NPM_REGISTRY_ORIGIN,
  OFFICIAL_NPM_MAINTAINER,
  OFFICIAL_PACKAGE_PREFIX
} from './catalog'
export {
  getMcpToolExposure,
  loadPiMcpConfig,
  MCP_EXPOSURES,
  patchPiMcpServer,
  removePiMcpServer,
  savePiMcpServer,
  setPiMcpAutoEnableCodemode,
  validatePiMcpServerEntry
} from './mcp-config'
export {
  McpExtensionError,
  type McpExtensionErrorCode,
  PiMcpAuthStore,
  PiMcpService,
  type PiMcpServiceOptions
} from './mcp-service'
export {
  deleteCustomProvider,
  discoverEndpointModels,
  getCustomProviderIds,
  listCustomProviders,
  normalizeEndpointBaseUrl,
  saveCustomProvider
} from './custom-providers'
export {
  CHAT_ATTACHMENTS_DIRNAME,
  ChatMediaStore,
  cleanupAllAttachments,
  cleanupChatMediaStagingDir,
  cleanupSessionAttachments,
  type CommittedFileAttachment,
  discardChatMedia,
  getAllAttachmentStats,
  getChatAttachmentsRootDir,
  getSessionAttachmentStats,
  isValidDraftFileStorageName,
  isValidSessionAttachmentId,
  MAX_CHAT_FILE_BYTES,
  MAX_CHAT_IMAGE_BYTES,
  type MediaStagingInput,
  type PreparedFileAttachments,
  readChatImageContents,
  resolveRevealableAttachmentPath,
  sanitizeAttachmentFileName,
  stageChatMediaEntries,
  type StageChatMediaOptions,
  stageProjectChatMedia
} from './media-attachments'
export { PiPackageService, type PiPackageServiceOptions, resolveHostPath } from './packages'
export {
  mapAgentMessage,
  type PiframeExtensionUIContext,
  type PiframeSessionUiHook,
  PiSdkService,
  type PiSdkServiceOptions,
  type PiVoiceContext
} from './service'
export {
  ensureSessionsDir,
  expandTildePath,
  getPiDefaultSessionDir,
  pathsEqual,
  PI_SESSION_DIR_ENV,
  type ResolvedSessionDir,
  resolveProjectSessionsDir,
  type ResolveProjectSessionsDirOptions,
  sessionCwdMatches
} from './session-dir'
export { SessionSearchIndex } from './session-search'
export {
  deleteSessionFileOnDisk,
  findToolResultOutputInBranch,
  parseSessionJsonl,
  readLastEntryIdFromSessionFile,
  readSessionHeaderCwd,
  readSessionMessagesFromDisk,
  readToolResultOutputFromDisk,
  scanSessionsDir,
  type ScanSessionsDirOptions,
  summarizeSessionFile,
  type UnifiedDiskSessionEntry
} from './session-store'
export {
  buildTitleGenerationPrompt,
  generateThreadTitle,
  type GenerateThreadTitleInput,
  sanitizeGeneratedTitle,
  THREAD_TITLE_SYSTEM_PROMPT,
  type TitleGenerationRuntime
} from './title-generator'
export {
  detectTrustGatedResources,
  evaluateProjectTrust,
  setProjectTrustDecision
} from './trust'
export type { ImageContent, PiImageNormalizer, ProjectAccessPort } from './types'
