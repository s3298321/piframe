/**
 * Public exports for the embedded `@earendil-works/pi-coding-agent` SDK backend.
 */

export { ensurePiAgentPaths, type PiAgentPaths, resolvePiAgentDir } from './agent-dir'
export { normalizeModelModalities, PiAuthManager, type PiAuthManagerOptions } from './auth'
export {
  deleteCustomProvider,
  discoverEndpointModels,
  getCustomProviderIds,
  listCustomProviders,
  normalizeEndpointBaseUrl,
  saveCustomProvider
} from './custom-providers'
export {
  discardChatMedia,
  MAX_CHAT_IMAGE_BYTES,
  type MediaStagingInput,
  readChatImageContents,
  stageChatMediaEntries,
  stageVaultChatMedia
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
export { SessionSearchIndex } from './session-search'
export {
  deleteSessionFileOnDisk,
  ensureVaultSessionsDir,
  getVaultSessionsDir,
  parseSessionJsonl,
  readSessionMessagesFromDisk,
  scanVaultSessions,
  summarizeSessionFile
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
  evaluateVaultTrust,
  setVaultTrustDecision
} from './trust'
export type { ImageContent, PiImageNormalizer, VaultAccessPort } from './types'
