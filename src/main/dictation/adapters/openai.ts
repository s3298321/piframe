/**
 * OpenAI Realtime WebRTC live dictation adapter (`POST /v1/realtime/client_secrets` ->
 * `POST /v1/realtime/calls`). Runs exclusively in the main process so the OpenAI API key
 * never reaches the renderer.
 */

import type { DictationModelOption } from '../../../shared/types'
import {
  combineAbortSignal,
  validTranscriptionOffer,
  type DictationAuthResolver,
  type DictationAvailability,
  type DictationConnectRequest,
  type DictationFetchLike,
  type DictationProvider,
  type DictationProviderConnectResult
} from '../provider'

export const OPENAI_REALTIME_BASE_URL = 'https://api.openai.com/v1/realtime'

export const OPENAI_DICTATION_OAUTH_UNSUPPORTED_REASON =
  'Add an OpenAI API key in Settings to dictate (ChatGPT OAuth does not support Realtime).'

export const OPENAI_DICTATION_API_KEY_REQUIRED_REASON =
  'Add an OpenAI API key in Settings to enable OpenAI dictation.'

export const OPENAI_DICTATION_MODELS: readonly DictationModelOption[] = [
  {
    id: 'gpt-live-transcribe',
    name: 'GPT Live Transcribe',
    description: 'Low-latency live streaming transcription',
    transport: 'webrtc-sdp'
  },
  {
    id: 'gpt-realtime-whisper',
    name: 'GPT Realtime Whisper',
    description: 'Live streaming Whisper transcription',
    transport: 'webrtc-sdp'
  },
  {
    id: 'gpt-4o-transcribe',
    name: 'GPT-4o Transcribe',
    description: 'High-accuracy live Realtime transcription',
    transport: 'webrtc-sdp'
  },
  {
    id: 'gpt-4o-mini-transcribe',
    name: 'GPT-4o mini Transcribe',
    description: 'Fast, cost-efficient live Realtime transcription',
    transport: 'webrtc-sdp'
  }
] as const

const LOW_DELAY_MODELS = new Set(['gpt-live-transcribe', 'gpt-realtime-whisper'])

export class OpenAiDictationProvider implements DictationProvider {
  readonly id = 'openai' as const
  readonly name = 'OpenAI'
  readonly transport = 'webrtc-sdp' as const
  readonly defaultModel = 'gpt-live-transcribe'
  readonly models: readonly DictationModelOption[] = OPENAI_DICTATION_MODELS

  private readonly request: DictationFetchLike

  constructor(request: DictationFetchLike = fetch) {
    this.request = request
  }

  async checkAvailability(auth: DictationAuthResolver): Promise<DictationAvailability> {
    const creds = await auth.resolveProviderCredentials('openai')
    if (creds.apiKey) {
      return { available: true }
    }
    return {
      available: false,
      reason: creds.usingOAuth
        ? OPENAI_DICTATION_OAUTH_UNSUPPORTED_REASON
        : OPENAI_DICTATION_API_KEY_REQUIRED_REASON
    }
  }

  async connect(
    auth: DictationAuthResolver,
    req: DictationConnectRequest,
    signal?: AbortSignal
  ): Promise<DictationProviderConnectResult> {
    if (!validTranscriptionOffer(req.offerSdp)) {
      throw new Error('Invalid microphone connection offer.')
    }

    const creds = await auth.resolveProviderCredentials('openai')
    if (!creds.apiKey) {
      throw new Error(
        creds.usingOAuth
          ? OPENAI_DICTATION_OAUTH_UNSUPPORTED_REASON
          : OPENAI_DICTATION_API_KEY_REQUIRED_REASON
      )
    }

    const abort = combineAbortSignal(signal, 20_000)

    const post = async (
      endpointPath: string,
      credential: string,
      contentType: string,
      body: string
    ): Promise<Response> => {
      const response = await this.request(OPENAI_REALTIME_BASE_URL + endpointPath, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${credential}`,
          'Content-Type': contentType
        },
        body,
        redirect: 'error',
        signal: abort
      }).catch(() => {
        throw new Error(
          'Could not reach OpenAI to start dictation. Check your connection and try again.'
        )
      })

      if (!response.ok) {
        throw new Error(
          `OpenAI could not start dictation (${response.status}). Check your API key, credits, and access to ${req.model} in Settings.`
        )
      }

      return response
    }

    const transcriptionConfig: Record<string, unknown> = {
      model: req.model,
      ...(LOW_DELAY_MODELS.has(req.model) ? { delay: 'low' } : {})
    }

    // Bind the short-lived credential to a transcription-only session. Both
    // credentials stay in the main process; the renderer receives only the SDP answer.
    const secret = await post(
      '/client_secrets',
      creds.apiKey,
      'application/json',
      JSON.stringify({
        expires_after: { anchor: 'created_at', seconds: 60 },
        session: {
          type: 'transcription',
          audio: {
            input: {
              transcription: transcriptionConfig,
              turn_detection: null
            }
          }
        }
      })
    )

    const secretBody = (await secret.json().catch(() => null)) as { value?: unknown } | null
    const value = secretBody?.value
    if (typeof value !== 'string' || !value) {
      throw new Error('OpenAI could not authorize the microphone connection.')
    }

    const response = await post('/calls', value, 'application/sdp', req.offerSdp)
    const answerSdp = await response.text()
    if (!answerSdp.startsWith('v=0')) {
      throw new Error('OpenAI returned an invalid microphone connection.')
    }

    return {
      transport: 'webrtc-sdp',
      answerSdp
    }
  }
}
