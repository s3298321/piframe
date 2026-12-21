/**
 * Public exports for piframe's upstream pi harness, Context Isolation layer,
 * custom workspace & browser tools, per-vault auth, and vault plugin loader.
 */

export { PiAuthManager, type PiAuthManagerOptions } from './auth'
export {
  deleteCustomProvider,
  discoverEndpointModels,
  listCustomProviders,
  normalizeEndpointBaseUrl,
  saveCustomProvider
} from './custom-providers'
export {
  createPiframeLlamaProvider,
  DEFAULT_LLAMA_SERVER_URL,
  LLAMA_PROVIDER_ID,
  LlamaRouterClient,
  llamaInferenceUrl,
  normalizeLlamaServerUrl
} from './llama'
export {
  type BrowserBackend,
  type BrowserNavigateResult,
  type BrowserScreenshotResult,
  type BrowserSnapshotElement,
  type BrowserSnapshotResult,
  type BrowserWindowConstructor,
  createBrowserTools,
  ElectronBrowserBackend,
  validateBrowserUrl
} from './browser-tools'
export {
  createIsolatedBuiltinTools,
  createIsolationExtensionFactory,
  globToRegExp,
  type IsolationExtensionOptions
} from './isolated-tools'
export {
  ExtensionStage,
  type ExtensionStageInput,
  type StagedExtensionEntry,
  type StagedExtensionSet
} from './extension-stage'
export {
  PluginPackageService,
  resolveHostPath,
  VaultAgentSettingsStorage
} from './plugin-packages'
export { SandboxedExtensionHostClient } from './extension-host/host-client'
export { createSandboxedExtensionProxy } from './extension-host/proxy-factory'
export {
  discardChatMedia,
  formatVideoMarker,
  getModelInputModalities,
  injectVideosIntoProviderPayload,
  MAX_BEDROCK_INLINE_VIDEO_BYTES,
  MAX_CHAT_IMAGE_BYTES,
  MAX_CHAT_VIDEO_BYTES,
  MAX_GOOGLE_INLINE_VIDEO_BYTES,
  type MediaStagingInput,
  modelSupportsImages,
  normalizeGoogleVideoMimeType,
  readChatImageContent,
  readChatMediaBytes,
  resolveVideoTransport,
  stageChatMediaEntries,
  stageVaultChatMedia,
  stripVideoMarkers,
  toBedrockVideoFormat,
  validateAttachmentsForModel,
  VIDEO_MISSING_PLACEHOLDER,
  VIDEO_OMITTED_PLACEHOLDER,
  type VideoPayloadTransport
} from './media-attachments'
export { formatNotebookForModel, isNotebookPath } from './notebook-format'
export { createNotebookTools } from './notebook-tools'
export { type DiscoveredPlugins, type ExtensionLoadSummary, PluginLoader } from './plugins'
export {
  ASK_QUESTIONS_TOOL_NAME,
  type AskQuestionsInput,
  type AskQuestionsResolution,
  type AskQuestionsToolDetails,
  askQuestionsSchema,
  createAskQuestionsTool,
  extractQuestionRecordFromDetails,
  formatPartialQuestionAnswers,
  formatQuestionAnswer,
  validateAndFormatQuestionAnswers,
  validateQuestionBatch
} from './question-tools'
export {
  buildPiframeSystemPrompt,
  deriveSessionTitle,
  formatUserPromptWithQuote,
  PiHarnessService,
  type PiHarnessServiceOptions,
  type PiVoiceContext,
  PRIVATE_QUOTE_PREAMBLE,
  sanitizeGeneratedTitle
} from './service'
export { SessionSearchIndex } from './session-search'
export {
  type ExtensionHostSeatbeltOptions,
  generateExtensionHostSeatbeltProfile,
  generatePackageInstallSeatbeltProfile,
  generateSeatbeltProfile,
  type PackageInstallSeatbeltOptions,
  resolveToRootRelPath,
  type ShadowExecOptions,
  type ShadowExecResult,
  ShadowWorkspace,
  VIRTUAL_WORKSPACE_LABEL
} from './shadow-workspace'
export {
  type ActiveFileInfo,
  createEnoentError,
  normalizeVaultRelPath,
  type VaultAccessPort
} from './types'
export { createWorkspaceTools } from './workspace-tools'
