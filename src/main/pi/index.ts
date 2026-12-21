export {
  discoverPiBinary,
  type DiscoverPiOptions,
  type PiDiscoveryResult,
  resetLoginShellPathCache
} from './discovery'
export {
  discardChatMedia,
  MAX_CHAT_IMAGE_BYTES,
  type MediaStagingInput,
  readChatImageContents,
  stageChatMediaEntries,
  stageVaultChatMedia
} from './media-attachments'
export { PiProcessPool, type PiProcessPoolOptions } from './rpc-pool'
export { PiRpcProcess, type PiRpcProcessOptions } from './rpc-process'
export {
  normalizeRpcStats,
  type RpcCommandInfo,
  type RpcExtensionUiRequestRecord,
  type RpcModel,
  type RpcResponseRecord,
  type RpcStateData,
  type RpcWireRecord
} from './rpc-types'
export { SessionSearchIndex } from './session-search'
export {
  buildMessagesFromBranch,
  convertRawAgentMessage,
  deleteSessionFileOnDisk,
  deriveFallbackTitleFromText,
  ensureVaultSessionsDir,
  extractInlineQuoteFromPrompt,
  extractTextFromContent,
  extractThinkingFromContent,
  formatToolResultPreview,
  getVaultSessionsDir,
  parseSessionJsonl,
  readSessionMessagesFromDisk,
  reconstructActiveBranch,
  scanVaultSessions,
  summarizeSessionFile
} from './session-store'
export { formatUserPromptWithQuote, PiRpcService, type PiRpcServiceOptions } from './service'
export {
  detectTrustGatedResources,
  evaluateVaultTrust,
  readPiCliTrustDecision,
  trustFlagsForStatus
} from './trust'
export type { ImageContent, PiImageNormalizer, VaultAccessPort } from './types'
