/**
 * Mistral Voxtral dictation adapter supporting:
 * - Live streaming WebSocket via ephemeral `rt_*` tokens (`POST /v1/client/sessions` ->
 *   `wss://api.mistral.ai/v1/audio/transcriptions/realtime`)
 * - Clip transcription via `POST /v1/audio/transcriptions` (`voxtral-mini-latest`)
 */

import type { DictationModelOption } from '../../../shared/types'
import {
  combineAbortSignal,
  extractTranscriptText,
  toAudioBlob,
  type DictationAuthResolver,
  type DictationAvailability,
  type DictationConnectRequest,
  type DictationFetchLike,
  type DictationProvider,
  type DictationProviderConnectResult,
  type DictationProviderTranscribeResult,
  type DictationTranscribeRequest
} from '../provider'

export const MISTRAL_CLIENT_SESSIONS_URL = 'https://api.mistral.ai/v1/client/sessions'
export const MISTRAL_REALTIME_WS_URL = 'wss://api.mistral.ai/v1/audio/transcriptions/realtime'
export const MISTRAL_TRANSCRIPTIONS_URL = 'https://api.mistral.ai/v1/audio/transcriptions'

export const MISTRAL_DICTATION_API_KEY_REQUIRED_REASON =
  'Add a Mistral API key in Settings to enable Mistral Voxtral dictation.'

export const MISTRAL_DICTATION_MODELS: readonly DictationModelOption[] = [
  {
    id: 'voxtral-mini-transcribe-realtime-3',
    name: 'Voxtral Mini Realtime 3',
    description: 'Low-latency live streaming transcription',
    transport: 'websocket-pcm'
  },
  {
    id: 'voxtral-mini-transcribe-realtime-2602',
    name: 'Voxtral Mini Realtime (2602)',
    description: 'Live streaming Voxtral transcription',
    transport: 'websocket-pcm'
  },
  {
    id: 'voxtral-mini-latest',
    name: 'Voxtral Mini (Clip)',
    description: 'Fast clip transcription via REST',
    transport: 'batch-audio'
  }
] as const

export class MistralDictationProvider implements DictationProvider {
  readonly id = 'mistral' as const
  readonly name = 'Mistral'
  readonly transport = 'websocket-pcm' as const
  readonly defaultModel = 'voxtral-mini-transcribe-realtime-3'
  readonly models: readonly DictationModelOption[] = MISTRAL_DICTATION_MODELS

  private readonly request: DictationFetchLike

  constructor(request: DictationFetchLike = fetch) {
    this.request = request
  }

  async checkAvailability(auth: DictationAuthResolver): Promise<DictationAvailability> {
    const creds = await auth.resolveProviderCredentials('mistral')
    if (creds.apiKey) {
      return { available: true }
    }
    return {
      available: false,
      reason: MISTRAL_DICTATION_API_KEY_REQUIRED_REASON
    }
  }

  async connect(
    auth: DictationAuthResolver,
    req: DictationConnectRequest,
    signal?: AbortSignal
  ): Promise<DictationProviderConnectResult> {
    const creds = await auth.resolveProviderCredentials('mistral')
    if (!creds.apiKey) {
      throw new Error(MISTRAL_DICTATION_API_KEY_REQUIRED_REASON)
    }

    const abort = combineAbortSignal(signal, 20_000)
    const response = await this.request(MISTRAL_CLIENT_SESSIONS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        purpose: 'realtime',
        model: req.model
      }),
      redirect: 'error',
      signal: abort
    }).catch(() => {
      throw new Error(
        'Could not reach Mistral to start dictation. Check your connection and try again.'
      )
    })

    if (!response.ok) {
      throw new Error(
        `Mistral could not start dictation (${response.status}). Check your API key and access to ${req.model} in Settings.`
      )
    }

    const parsed = (await response.json().catch(() => null)) as {
      client_secret?: { value?: unknown }
      value?: unknown
    } | null
    const token =
      typeof parsed?.client_secret?.value === 'string' && parsed.client_secret.value.trim()
        ? parsed.client_secret.value.trim()
        : typeof parsed?.value === 'string' && parsed.value.trim()
          ? parsed.value.trim()
          : ''

    if (!token) {
      throw new Error('Mistral could not authorize the live dictation session.')
    }

    const url = `${MISTRAL_REALTIME_WS_URL}?model=${encodeURIComponent(req.model)}`
    return {
      transport: 'websocket-pcm',
      url,
      protocols: [token],
      protocol: 'mistral-realtime',
      sampleRate: 16_000
    }
  }

  async transcribe(
    auth: DictationAuthResolver,
    req: DictationTranscribeRequest,
    signal?: AbortSignal
  ): Promise<DictationProviderTranscribeResult> {
    const creds = await auth.resolveProviderCredentials('mistral')
    if (!creds.apiKey) {
      throw new Error(MISTRAL_DICTATION_API_KEY_REQUIRED_REASON)
    }

    const form = new FormData()
    form.append('model', req.model)
    form.append('file', toAudioBlob(req.audio, req.mimeType), req.filename)

    const abort = combineAbortSignal(signal, 30_000)
    const response = await this.request(MISTRAL_TRANSCRIPTIONS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.apiKey}`
      },
      body: form,
      redirect: 'error',
      signal: abort
    }).catch(() => {
      throw new Error(
        'Could not reach Mistral to transcribe dictation. Check your connection and try again.'
      )
    })

    if (!response.ok) {
      throw new Error(
        `Mistral could not transcribe dictation (${response.status}). Check your API key and access to ${req.model} in Settings.`
      )
    }

    const parsed = (await response.json().catch(() => null)) as unknown
    if (parsed === null) {
      throw new Error('Mistral returned an invalid transcription response.')
    }
    return { text: extractTranscriptText(parsed) }
  }
}
