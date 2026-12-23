export {
  audioBytesToBase64,
  audioFormatFromMime,
  combineAbortSignal,
  extractTranscriptText,
  toAudioBlob,
  validTranscriptionOffer,
  type DictationAuthResolver,
  type DictationAvailability,
  type DictationConnectRequest,
  type DictationFetchLike,
  type DictationProvider,
  type DictationProviderConnectResult,
  type DictationProviderTranscribeResult,
  type DictationTranscribeRequest
} from './provider'

export {
  AZURE_DICTATION_CREDENTIALS_REASON,
  AZURE_DICTATION_MODELS,
  AzureOpenAiDictationProvider,
  buildAzureTranscriptionUrl
} from './adapters/azure'
export {
  buildCloudflareWorkersAiUrl,
  CLOUDFLARE_DICTATION_CREDENTIALS_REASON,
  CLOUDFLARE_WORKERS_AI_MODELS,
  CloudflareWorkersAiDictationProvider
} from './adapters/cloudflare'
export {
  GOOGLE_DICTATION_PROMPT,
  GOOGLE_GEMINI_DICTATION_MODELS,
  GOOGLE_GEMINI_GENERATE_BASE_URL,
  GOOGLE_VERTEX_DICTATION_MODELS,
  GOOGLE_VERTEX_EXPRESS_BASE_URL,
  GoogleGeminiDictationProvider,
  GoogleVertexDictationProvider
} from './adapters/google'
export {
  createMiniMaxCnDictationProvider,
  createMiniMaxDictationProvider,
  MINIMAX_CN_STT_URL,
  MINIMAX_DICTATION_MODELS,
  MINIMAX_STT_URL
} from './adapters/minimax'
export {
  MISTRAL_CLIENT_SESSIONS_URL,
  MISTRAL_DICTATION_API_KEY_REQUIRED_REASON,
  MISTRAL_DICTATION_MODELS,
  MISTRAL_REALTIME_WS_URL,
  MISTRAL_TRANSCRIPTIONS_URL,
  MistralDictationProvider
} from './adapters/mistral'
export {
  OPENAI_DICTATION_API_KEY_REQUIRED_REASON,
  OPENAI_DICTATION_MODELS,
  OPENAI_DICTATION_OAUTH_UNSUPPORTED_REASON,
  OPENAI_REALTIME_BASE_URL,
  OpenAiDictationProvider
} from './adapters/openai'
export {
  createFireworksDictationProvider,
  createGroqDictationProvider,
  createHuggingFaceDictationProvider,
  createTogetherDictationProvider,
  createZaiCodingCnDictationProvider,
  createZaiDictationProvider,
  FIREWORKS_TRANSCRIPTIONS_URL,
  GROQ_TRANSCRIPTIONS_URL,
  HUGGINGFACE_TRANSCRIPTIONS_URL,
  OpenAiCompatibleDictationProvider,
  TOGETHER_TRANSCRIPTIONS_URL,
  ZAI_CN_TRANSCRIPTIONS_URL,
  ZAI_TRANSCRIPTIONS_URL,
  type OpenAiCompatibleDictationConfig
} from './adapters/openai-compatible'
export {
  OPENROUTER_DICTATION_API_KEY_REQUIRED_REASON,
  OPENROUTER_DICTATION_MODELS,
  OPENROUTER_TRANSCRIPTIONS_URL,
  OpenRouterDictationProvider
} from './adapters/openrouter'
export {
  XAI_DICTATION_API_KEY_REQUIRED_REASON,
  XAI_DICTATION_MODELS,
  XAI_DICTATION_OAUTH_UNSUPPORTED_REASON,
  XAI_STT_URL,
  XaiDictationProvider
} from './adapters/xai'

export { createBuiltinDictationProviders, DictationProviderRegistry } from './registry'
export {
  DictationService,
  type DictationNavigationEvent,
  type DictationSender,
  type DictationServiceDeps
} from './service'
