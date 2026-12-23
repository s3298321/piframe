/**
 * Reusable adapter for OpenAI-compatible `POST .../audio/transcriptions` multipart endpoints
 * (Groq, Fireworks, Together, Hugging Face, Z.AI, Z.AI Coding CN).
 */

import type { DictationModelOption } from '../../../shared/types'
import {
  combineAbortSignal,
  extractTranscriptText,
  toAudioBlob,
  type DictationAuthResolver,
  type DictationAvailability,
  type DictationFetchLike,
  type DictationProvider,
  type DictationProviderTranscribeResult,
  type DictationTranscribeRequest
} from '../provider'

export interface OpenAiCompatibleDictationConfig {
  id: string
  name: string
  endpointUrl: string
  defaultModel: string
  models: readonly DictationModelOption[]
  extraFields?: Readonly<Record<string, string>>
  extraHeaders?: Readonly<Record<string, string>>
  allowOAuthApiKey?: boolean
  timeoutMs?: number
  apiKeyRequiredReason?: string
  oauthUnsupportedReason?: string
}

const DEFAULT_TIMEOUT_MS = 30_000

export class OpenAiCompatibleDictationProvider implements DictationProvider {
  readonly id: string
  readonly name: string
  readonly transport = 'batch-audio' as const
  readonly defaultModel: string
  readonly models: readonly DictationModelOption[]

  private readonly config: OpenAiCompatibleDictationConfig
  private readonly request: DictationFetchLike

  constructor(config: OpenAiCompatibleDictationConfig, request: DictationFetchLike = fetch) {
    this.config = config
    this.id = config.id
    this.name = config.name
    this.defaultModel = config.defaultModel
    this.models = config.models
    this.request = request
  }

  private missingKeyReason(usingOAuth: boolean): string {
    if (usingOAuth && this.config.oauthUnsupportedReason) {
      return this.config.oauthUnsupportedReason
    }
    return (
      this.config.apiKeyRequiredReason ??
      `Add a ${this.name} API key in Settings to enable ${this.name} dictation.`
    )
  }

  async checkAvailability(auth: DictationAuthResolver): Promise<DictationAvailability> {
    const creds = await auth.resolveProviderCredentials(this.id, {
      allowOAuthApiKey: this.config.allowOAuthApiKey
    })
    if (creds.apiKey) {
      return { available: true }
    }
    return {
      available: false,
      reason: this.missingKeyReason(creds.usingOAuth)
    }
  }

  async transcribe(
    auth: DictationAuthResolver,
    req: DictationTranscribeRequest,
    signal?: AbortSignal
  ): Promise<DictationProviderTranscribeResult> {
    const creds = await auth.resolveProviderCredentials(this.id, {
      allowOAuthApiKey: this.config.allowOAuthApiKey
    })
    if (!creds.apiKey) {
      throw new Error(this.missingKeyReason(creds.usingOAuth))
    }

    const form = new FormData()
    form.append('model', req.model)
    form.append('file', toAudioBlob(req.audio, req.mimeType), req.filename)
    if (this.config.extraFields) {
      for (const [key, value] of Object.entries(this.config.extraFields)) {
        form.append(key, value)
      }
    }

    const abort = combineAbortSignal(signal, this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    const response = await this.request(this.config.endpointUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.apiKey}`,
        ...(this.config.extraHeaders ?? {})
      },
      body: form,
      redirect: 'error',
      signal: abort
    }).catch(() => {
      throw new Error(
        `Could not reach ${this.name} to transcribe dictation. Check your connection and try again.`
      )
    })

    if (!response.ok) {
      throw new Error(
        `${this.name} could not transcribe dictation (${response.status}). Check your API key, credits, and access to ${req.model} in Settings.`
      )
    }

    const contentType = response.headers.get('content-type') ?? ''
    const rawText = (await response.text()).trim()
    if (!rawText) {
      return { text: '' }
    }

    try {
      const parsed: unknown = JSON.parse(rawText)
      return { text: extractTranscriptText(parsed) }
    } catch {
      if (contentType.includes('text/plain')) {
        return { text: rawText }
      }
      throw new Error(`${this.name} returned an invalid transcription response.`)
    }
  }
}

export const GROQ_TRANSCRIPTIONS_URL = 'https://api.groq.com/openai/v1/audio/transcriptions'
export const FIREWORKS_TRANSCRIPTIONS_URL =
  'https://api.fireworks.ai/inference/v1/audio/transcriptions'
export const TOGETHER_TRANSCRIPTIONS_URL = 'https://api.together.ai/v1/audio/transcriptions'
export const HUGGINGFACE_TRANSCRIPTIONS_URL =
  'https://router.huggingface.co/v1/audio/transcriptions'
export const ZAI_TRANSCRIPTIONS_URL = 'https://api.z.ai/api/paas/v4/audio/transcriptions'
export const ZAI_CN_TRANSCRIPTIONS_URL =
  'https://open.bigmodel.cn/api/paas/v4/audio/transcriptions'

export function createGroqDictationProvider(
  request: DictationFetchLike = fetch
): DictationProvider {
  return new OpenAiCompatibleDictationProvider(
    {
      id: 'groq',
      name: 'Groq',
      endpointUrl: GROQ_TRANSCRIPTIONS_URL,
      defaultModel: 'whisper-large-v3-turbo',
      models: [
        {
          id: 'whisper-large-v3-turbo',
          name: 'Whisper Large v3 Turbo',
          description: 'Ultra-fast multilingual LPU transcription',
          transport: 'batch-audio'
        },
        {
          id: 'whisper-large-v3',
          name: 'Whisper Large v3',
          description: 'Highest accuracy multilingual Whisper',
          transport: 'batch-audio'
        }
      ]
    },
    request
  )
}

export function createFireworksDictationProvider(
  request: DictationFetchLike = fetch
): DictationProvider {
  return new OpenAiCompatibleDictationProvider(
    {
      id: 'fireworks',
      name: 'Fireworks',
      endpointUrl: FIREWORKS_TRANSCRIPTIONS_URL,
      defaultModel: 'whisper-v3-turbo',
      models: [
        {
          id: 'whisper-v3-turbo',
          name: 'Whisper v3 Turbo',
          description: 'Fast serverless Whisper transcription',
          transport: 'batch-audio'
        },
        {
          id: 'whisper-v3',
          name: 'Whisper v3',
          description: 'Full Whisper Large v3 serverless model',
          transport: 'batch-audio'
        }
      ]
    },
    request
  )
}

export function createTogetherDictationProvider(
  request: DictationFetchLike = fetch
): DictationProvider {
  return new OpenAiCompatibleDictationProvider(
    {
      id: 'together',
      name: 'Together',
      endpointUrl: TOGETHER_TRANSCRIPTIONS_URL,
      defaultModel: 'openai/whisper-large-v3',
      models: [
        {
          id: 'openai/whisper-large-v3',
          name: 'Whisper Large v3',
          description: 'Multilingual Whisper Large v3 on Together AI',
          transport: 'batch-audio'
        }
      ]
    },
    request
  )
}

export function createHuggingFaceDictationProvider(
  request: DictationFetchLike = fetch
): DictationProvider {
  return new OpenAiCompatibleDictationProvider(
    {
      id: 'huggingface',
      name: 'Hugging Face',
      endpointUrl: HUGGINGFACE_TRANSCRIPTIONS_URL,
      defaultModel: 'openai/whisper-large-v3-turbo',
      apiKeyRequiredReason:
        'Add a Hugging Face token in Settings to enable Hugging Face dictation.',
      models: [
        {
          id: 'openai/whisper-large-v3-turbo',
          name: 'Whisper Large v3 Turbo',
          description: 'Fast routed Whisper via Hugging Face Inference',
          transport: 'batch-audio'
        },
        {
          id: 'openai/whisper-large-v3',
          name: 'Whisper Large v3',
          description: 'Full Whisper Large v3 via Hugging Face Inference',
          transport: 'batch-audio'
        }
      ]
    },
    request
  )
}

export function createZaiDictationProvider(
  request: DictationFetchLike = fetch
): DictationProvider {
  return new OpenAiCompatibleDictationProvider(
    {
      id: 'zai',
      name: 'Z.AI',
      endpointUrl: ZAI_TRANSCRIPTIONS_URL,
      defaultModel: 'glm-asr-2512',
      extraFields: { stream: 'false' },
      models: [
        {
          id: 'glm-asr-2512',
          name: 'GLM-ASR 2512',
          description: 'Multilingual speech recognition (up to 30s clips)',
          transport: 'batch-audio'
        }
      ]
    },
    request
  )
}

export function createZaiCodingCnDictationProvider(
  request: DictationFetchLike = fetch
): DictationProvider {
  return new OpenAiCompatibleDictationProvider(
    {
      id: 'zai-coding-cn',
      name: 'Z.AI Coding CN',
      endpointUrl: ZAI_CN_TRANSCRIPTIONS_URL,
      defaultModel: 'glm-asr-2512',
      extraFields: { stream: 'false' },
      models: [
        {
          id: 'glm-asr-2512',
          name: 'GLM-ASR 2512',
          description: 'Multilingual speech recognition (China endpoint, up to 30s clips)',
          transport: 'batch-audio'
        }
      ]
    },
    request
  )
}
