/**
 * xAI Grok Speech-to-Text dictation adapter (`POST https://api.x.ai/v1/stt`).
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

export const XAI_STT_URL = 'https://api.x.ai/v1/stt'

export const XAI_DICTATION_OAUTH_UNSUPPORTED_REASON =
  'Add an xAI API key in Settings to use xAI dictation (Grok/X subscription OAuth is not supported).'

export const XAI_DICTATION_API_KEY_REQUIRED_REASON =
  'Add an xAI API key in Settings to enable xAI dictation.'

export const XAI_DICTATION_MODELS: readonly DictationModelOption[] = [
  {
    id: 'grok-voice-transcribe-2.0',
    name: 'Grok Voice Transcribe 2.0',
    description: 'xAI speech-to-text with smart formatting',
    transport: 'batch-audio'
  }
] as const

export class XaiDictationProvider implements DictationProvider {
  readonly id = 'xai' as const
  readonly name = 'xAI'
  readonly transport = 'batch-audio' as const
  readonly defaultModel = 'grok-voice-transcribe-2.0'
  readonly models: readonly DictationModelOption[] = XAI_DICTATION_MODELS

  private readonly request: DictationFetchLike

  constructor(request: DictationFetchLike = fetch) {
    this.request = request
  }

  async checkAvailability(auth: DictationAuthResolver): Promise<DictationAvailability> {
    const creds = await auth.resolveProviderCredentials('xai')
    if (creds.apiKey) {
      return { available: true }
    }
    return {
      available: false,
      reason: creds.usingOAuth
        ? XAI_DICTATION_OAUTH_UNSUPPORTED_REASON
        : XAI_DICTATION_API_KEY_REQUIRED_REASON
    }
  }

  async transcribe(
    auth: DictationAuthResolver,
    req: DictationTranscribeRequest,
    signal?: AbortSignal
  ): Promise<DictationProviderTranscribeResult> {
    const creds = await auth.resolveProviderCredentials('xai')
    if (!creds.apiKey) {
      throw new Error(
        creds.usingOAuth
          ? XAI_DICTATION_OAUTH_UNSUPPORTED_REASON
          : XAI_DICTATION_API_KEY_REQUIRED_REASON
      )
    }

    const form = new FormData()
    form.append('model', req.model)
    form.append('format', 'true')
    form.append('file', toAudioBlob(req.audio, req.mimeType), req.filename)

    const abort = combineAbortSignal(signal, 30_000)
    const response = await this.request(XAI_STT_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.apiKey}`
      },
      body: form,
      redirect: 'error',
      signal: abort
    }).catch(() => {
      throw new Error(
        'Could not reach xAI to transcribe dictation. Check your connection and try again.'
      )
    })

    if (!response.ok) {
      throw new Error(
        `xAI could not transcribe dictation (${response.status}). Check your API key, credits, and access to ${req.model} in Settings.`
      )
    }

    const parsed = (await response.json().catch(() => null)) as unknown
    if (parsed === null) {
      throw new Error('xAI returned an invalid transcription response.')
    }
    return { text: extractTranscriptText(parsed) }
  }
}
