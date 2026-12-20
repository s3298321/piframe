/**
 * OpenAI Realtime WebRTC transcription session negotiation for chat dictation.
 * Runs exclusively in the Electron main process so the OpenAI API key never reaches the renderer.
 */

import type { DictationModel } from '../../shared/types'

export const TRANSCRIPTION_MODELS = ['gpt-live-transcribe', 'gpt-realtime-whisper'] as const

export interface TranscriptionConfig {
  model: DictationModel
}

export const DEFAULT_TRANSCRIPTION: TranscriptionConfig = {
  model: 'gpt-live-transcribe'
}

export type FetchLike = (url: string, options: RequestInit) => Promise<Response>

export function isTranscriptionConfig(input: unknown): input is TranscriptionConfig {
  const value = input as Partial<TranscriptionConfig> | null
  return !!value && TRANSCRIPTION_MODELS.some((model) => model === value.model)
}

export function validTranscriptionOffer(sdp: unknown): sdp is string {
  return (
    typeof sdp === 'string' &&
    sdp.length <= 65536 &&
    sdp.startsWith('v=0') &&
    /^m=audio /m.test(sdp) &&
    /^m=application /m.test(sdp) &&
    !/^m=video /m.test(sdp)
  )
}

/**
 * Negotiate an OpenAI Realtime transcription WebRTC session via
 * `POST /v1/realtime/client_secrets` -> `POST /v1/realtime/calls`.
 * Never forwards raw upstream error bodies to callers.
 */
export async function negotiateTranscription(
  key: string,
  config: TranscriptionConfig,
  sdp: string,
  request: FetchLike = fetch,
  signal?: AbortSignal
): Promise<{ answerSdp: string }> {
  if (!key) {
    throw new Error('Add an OpenAI API key in Settings to dictate.')
  }
  if (!validTranscriptionOffer(sdp)) {
    throw new Error('Invalid microphone connection offer.')
  }

  const base = 'https://api.openai.com/v1/realtime'
  const timeout = AbortSignal.timeout(20000)
  const abort = signal ? AbortSignal.any([signal, timeout]) : timeout

  async function post(
    endpointPath: string,
    credential: string,
    contentType: string,
    body: string
  ): Promise<Response> {
    const response = await request(base + endpointPath, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + credential,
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
        'OpenAI could not start dictation (' +
          response.status +
          '). Check your API key, credits, and access to ' +
          config.model +
          ' in Settings.'
      )
    }

    return response
  }

  // Bind the short-lived credential to a transcription-only session. Both
  // credentials stay in the main process; the renderer receives only the SDP answer.
  const secret = await post(
    '/client_secrets',
    key,
    'application/json',
    JSON.stringify({
      expires_after: { anchor: 'created_at', seconds: 60 },
      session: {
        type: 'transcription',
        audio: {
          input: {
            transcription: { model: config.model, delay: 'low' },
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

  const response = await post('/calls', value, 'application/sdp', sdp)
  const answerSdp = await response.text()
  if (!answerSdp.startsWith('v=0')) {
    throw new Error('OpenAI returned an invalid microphone connection.')
  }

  return { answerSdp }
}
