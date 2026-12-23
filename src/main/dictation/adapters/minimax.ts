/**
 * MiniMax (`minimax`) and MiniMax CN (`minimax-cn`) speech-to-text dictation adapters
 * (`POST /v1/speech_to_text`).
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

export const MINIMAX_STT_URL = 'https://api.minimax.io/v1/speech_to_text'
export const MINIMAX_CN_STT_URL = 'https://api.minimaxi.com/v1/speech_to_text'

export const MINIMAX_DICTATION_MODELS: readonly DictationModelOption[] = [
  {
    id: 'asr-1.0',
    name: 'MiniMax ASR 1.0',
    description: 'Multilingual speech recognition',
    transport: 'batch-audio'
  }
] as const

class MiniMaxDictationProvider implements DictationProvider {
  readonly id: string
  readonly name: string
  readonly transport = 'batch-audio' as const
  readonly defaultModel = 'asr-1.0'
  readonly models: readonly DictationModelOption[] = MINIMAX_DICTATION_MODELS

  private readonly endpointUrl: string
  private readonly request: DictationFetchLike

  constructor(
    id: 'minimax' | 'minimax-cn',
    name: string,
    endpointUrl: string,
    request: DictationFetchLike = fetch
  ) {
    this.id = id
    this.name = name
    this.endpointUrl = endpointUrl
    this.request = request
  }

  async checkAvailability(auth: DictationAuthResolver): Promise<DictationAvailability> {
    const creds = await auth.resolveProviderCredentials(this.id)
    if (creds.apiKey) {
      return { available: true }
    }
    return {
      available: false,
      reason: `Add a ${this.name} API key in Settings to enable ${this.name} dictation.`
    }
  }

  async transcribe(
    auth: DictationAuthResolver,
    req: DictationTranscribeRequest,
    signal?: AbortSignal
  ): Promise<DictationProviderTranscribeResult> {
    const creds = await auth.resolveProviderCredentials(this.id)
    if (!creds.apiKey) {
      throw new Error(`Add a ${this.name} API key in Settings to enable ${this.name} dictation.`)
    }

    const form = new FormData()
    form.append('model', req.model)
    form.append('file', toAudioBlob(req.audio, req.mimeType), req.filename)

    const abort = combineAbortSignal(signal, 30_000)
    const response = await this.request(this.endpointUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.apiKey}`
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
        `${this.name} could not transcribe dictation (${response.status}). Check your API key and access to ${req.model} in Settings.`
      )
    }

    const parsed = (await response.json().catch(() => null)) as unknown
    if (parsed === null) {
      throw new Error(`${this.name} returned an invalid transcription response.`)
    }
    return { text: extractTranscriptText(parsed) }
  }
}

export function createMiniMaxDictationProvider(
  request: DictationFetchLike = fetch
): DictationProvider {
  return new MiniMaxDictationProvider('minimax', 'MiniMax', MINIMAX_STT_URL, request)
}

export function createMiniMaxCnDictationProvider(
  request: DictationFetchLike = fetch
): DictationProvider {
  return new MiniMaxDictationProvider('minimax-cn', 'MiniMax CN', MINIMAX_CN_STT_URL, request)
}
