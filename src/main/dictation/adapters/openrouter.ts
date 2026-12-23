/**
 * OpenRouter Speech-to-Text dictation adapter (`POST https://openrouter.ai/api/v1/audio/transcriptions`)
 * using JSON `input_audio` base64 payload. Works with both API keys and OpenRouter OAuth PKCE keys.
 */

import type { DictationModelOption } from '../../../shared/types'
import {
  audioBytesToBase64,
  audioFormatFromMime,
  combineAbortSignal,
  extractTranscriptText,
  type DictationAuthResolver,
  type DictationAvailability,
  type DictationFetchLike,
  type DictationProvider,
  type DictationProviderTranscribeResult,
  type DictationTranscribeRequest
} from '../provider'

export const OPENROUTER_TRANSCRIPTIONS_URL =
  'https://openrouter.ai/api/v1/audio/transcriptions'

export const OPENROUTER_DICTATION_API_KEY_REQUIRED_REASON =
  'Sign in or add an OpenRouter API key in Settings to enable OpenRouter dictation.'

export const OPENROUTER_DICTATION_MODELS: readonly DictationModelOption[] = [
  {
    id: 'openai/whisper-large-v3',
    name: 'Whisper Large v3',
    description: 'Open-source multilingual Whisper via OpenRouter',
    transport: 'batch-audio'
  },
  {
    id: 'openai/whisper-1',
    name: 'Whisper 1',
    description: 'OpenAI Whisper 1 via OpenRouter',
    transport: 'batch-audio'
  },
  {
    id: 'openai/gpt-4o-transcribe',
    name: 'GPT-4o Transcribe',
    description: 'High-accuracy GPT-4o transcription via OpenRouter',
    transport: 'batch-audio'
  },
  {
    id: 'openai/gpt-4o-mini-transcribe',
    name: 'GPT-4o mini Transcribe',
    description: 'Fast GPT-4o mini transcription via OpenRouter',
    transport: 'batch-audio'
  }
] as const

export class OpenRouterDictationProvider implements DictationProvider {
  readonly id = 'openrouter' as const
  readonly name = 'OpenRouter'
  readonly transport = 'batch-audio' as const
  readonly defaultModel = 'openai/whisper-large-v3'
  readonly models: readonly DictationModelOption[] = OPENROUTER_DICTATION_MODELS

  private readonly request: DictationFetchLike

  constructor(request: DictationFetchLike = fetch) {
    this.request = request
  }

  async checkAvailability(auth: DictationAuthResolver): Promise<DictationAvailability> {
    const creds = await auth.resolveProviderCredentials('openrouter', {
      allowOAuthApiKey: true
    })
    if (creds.apiKey) {
      return { available: true }
    }
    return {
      available: false,
      reason: OPENROUTER_DICTATION_API_KEY_REQUIRED_REASON
    }
  }

  async transcribe(
    auth: DictationAuthResolver,
    req: DictationTranscribeRequest,
    signal?: AbortSignal
  ): Promise<DictationProviderTranscribeResult> {
    const creds = await auth.resolveProviderCredentials('openrouter', {
      allowOAuthApiKey: true
    })
    if (!creds.apiKey) {
      throw new Error(OPENROUTER_DICTATION_API_KEY_REQUIRED_REASON)
    }

    const abort = combineAbortSignal(signal, 30_000)
    const response = await this.request(OPENROUTER_TRANSCRIPTIONS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: req.model,
        input_audio: {
          data: audioBytesToBase64(req.audio),
          format: audioFormatFromMime(req.mimeType, req.filename)
        }
      }),
      redirect: 'error',
      signal: abort
    }).catch(() => {
      throw new Error(
        'Could not reach OpenRouter to transcribe dictation. Check your connection and try again.'
      )
    })

    if (!response.ok) {
      throw new Error(
        `OpenRouter could not transcribe dictation (${response.status}). Check your API key, credits, and access to ${req.model} in Settings.`
      )
    }

    const parsed = (await response.json().catch(() => null)) as unknown
    if (parsed === null) {
      throw new Error('OpenRouter returned an invalid transcription response.')
    }
    return { text: extractTranscriptText(parsed) }
  }
}
