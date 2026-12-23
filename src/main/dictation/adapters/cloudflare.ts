/**
 * Cloudflare Workers AI dictation adapter
 * (`POST https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/run/{model}`).
 */

import type { DictationModelOption } from '../../../shared/types'
import {
  audioBytesToBase64,
  combineAbortSignal,
  extractTranscriptText,
  type DictationAuthResolver,
  type DictationAvailability,
  type DictationFetchLike,
  type DictationProvider,
  type DictationProviderTranscribeResult,
  type DictationTranscribeRequest
} from '../provider'

export const CLOUDFLARE_WORKERS_AI_MODELS: readonly DictationModelOption[] = [
  {
    id: '@cf/openai/whisper-large-v3-turbo',
    name: 'Whisper Large v3 Turbo',
    description: 'Fast edge Whisper on Cloudflare Workers AI',
    transport: 'batch-audio'
  },
  {
    id: '@cf/openai/whisper',
    name: 'Whisper',
    description: 'Standard Whisper on Cloudflare Workers AI',
    transport: 'batch-audio'
  }
] as const

export const CLOUDFLARE_DICTATION_CREDENTIALS_REASON =
  'Configure CLOUDFLARE_API_KEY and CLOUDFLARE_ACCOUNT_ID to enable Cloudflare Workers AI dictation.'

export function buildCloudflareWorkersAiUrl(accountId: string, model: string): string {
  const safeAccount = encodeURIComponent(accountId)
  // Model IDs contain slashes like "@cf/openai/whisper-large-v3-turbo"; encode each segment safely.
  const safeModel = model
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `https://api.cloudflare.com/client/v4/accounts/${safeAccount}/ai/run/${safeModel}`
}

export class CloudflareWorkersAiDictationProvider implements DictationProvider {
  readonly id = 'cloudflare-workers-ai' as const
  readonly name = 'Cloudflare Workers AI'
  readonly transport = 'batch-audio' as const
  readonly defaultModel = '@cf/openai/whisper-large-v3-turbo'
  readonly models: readonly DictationModelOption[] = CLOUDFLARE_WORKERS_AI_MODELS

  private readonly request: DictationFetchLike

  constructor(request: DictationFetchLike = fetch) {
    this.request = request
  }

  async checkAvailability(auth: DictationAuthResolver): Promise<DictationAvailability> {
    const creds = await auth.resolveProviderCredentials('cloudflare-workers-ai')
    const accountId = creds.env['CLOUDFLARE_ACCOUNT_ID']?.trim()
    if (creds.apiKey && accountId) {
      return { available: true }
    }
    return {
      available: false,
      reason: CLOUDFLARE_DICTATION_CREDENTIALS_REASON
    }
  }

  async transcribe(
    auth: DictationAuthResolver,
    req: DictationTranscribeRequest,
    signal?: AbortSignal
  ): Promise<DictationProviderTranscribeResult> {
    const creds = await auth.resolveProviderCredentials('cloudflare-workers-ai')
    const accountId = creds.env['CLOUDFLARE_ACCOUNT_ID']?.trim()
    if (!creds.apiKey || !accountId) {
      throw new Error(CLOUDFLARE_DICTATION_CREDENTIALS_REASON)
    }

    const url = buildCloudflareWorkersAiUrl(accountId, req.model)
    const abort = combineAbortSignal(signal, 30_000)

    // `@cf/openai/whisper-large-v3-turbo` expects JSON `{ audio: base64 }`, while `@cf/openai/whisper`
    // accepts raw binary `application/octet-stream`.
    const useJsonBase64 = req.model.includes('whisper-large-v3-turbo')
    const headers: Record<string, string> = {
      Authorization: `Bearer ${creds.apiKey}`,
      'Content-Type': useJsonBase64 ? 'application/json' : 'application/octet-stream'
    }
    const body: RequestInit['body'] = useJsonBase64
      ? JSON.stringify({ audio: audioBytesToBase64(req.audio) })
      : (() => {
          const copy = new Uint8Array(req.audio.byteLength)
          copy.set(req.audio)
          return copy.buffer
        })()

    const response = await this.request(url, {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      signal: abort
    }).catch(() => {
      throw new Error(
        'Could not reach Cloudflare Workers AI to transcribe dictation. Check your connection and try again.'
      )
    })

    if (!response.ok) {
      throw new Error(
        `Cloudflare Workers AI could not transcribe dictation (${response.status}). Check your API key, account ID, and access to ${req.model}.`
      )
    }

    const parsed = (await response.json().catch(() => null)) as unknown
    if (parsed === null) {
      throw new Error('Cloudflare Workers AI returned an invalid transcription response.')
    }
    return { text: extractTranscriptText(parsed) }
  }
}
