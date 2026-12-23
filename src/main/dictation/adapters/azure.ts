/**
 * Azure OpenAI dictation adapter (`POST {baseUrl}/deployments/{deployment}/audio/transcriptions`).
 * Respects Pi's Azure env configuration: `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_BASE_URL`,
 * `AZURE_OPENAI_RESOURCE_NAME`, `AZURE_OPENAI_API_VERSION`, and `AZURE_OPENAI_DEPLOYMENT_NAME_MAP`.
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

export const AZURE_DICTATION_MODELS: readonly DictationModelOption[] = [
  {
    id: 'gpt-4o-transcribe',
    name: 'GPT-4o Transcribe',
    description: 'Azure OpenAI GPT-4o audio transcription deployment',
    transport: 'batch-audio'
  },
  {
    id: 'gpt-4o-mini-transcribe',
    name: 'GPT-4o mini Transcribe',
    description: 'Azure OpenAI GPT-4o mini audio transcription deployment',
    transport: 'batch-audio'
  },
  {
    id: 'whisper',
    name: 'Whisper',
    description: 'Azure OpenAI Whisper deployment',
    transport: 'batch-audio'
  }
] as const

export const AZURE_DICTATION_CREDENTIALS_REASON =
  'Configure AZURE_OPENAI_API_KEY and AZURE_OPENAI_BASE_URL (or AZURE_OPENAI_RESOURCE_NAME) to enable Azure dictation.'

const DEFAULT_AZURE_TRANSCRIPTION_API_VERSION = '2025-03-01-preview'

function resolveAzureDeploymentName(modelId: string, env: Record<string, string>): string {
  const rawMap = env['AZURE_OPENAI_DEPLOYMENT_NAME_MAP']
  if (!rawMap) return modelId
  for (const entry of rawMap.split(',')) {
    const trimmed = entry.trim()
    if (!trimmed) continue
    const [key, val] = trimmed.split('=', 2)
    if (key?.trim() === modelId && val?.trim()) {
      return val.trim()
    }
  }
  return modelId
}

export function buildAzureTranscriptionUrl(
  modelId: string,
  env: Record<string, string>
): string | null {
  const rawBase = env['AZURE_OPENAI_BASE_URL']?.trim()
  const resourceName = env['AZURE_OPENAI_RESOURCE_NAME']?.trim()
  const apiVersion =
    env['AZURE_OPENAI_API_VERSION']?.trim() || DEFAULT_AZURE_TRANSCRIPTION_API_VERSION
  const deployment = resolveAzureDeploymentName(modelId, env)

  let originBase = ''
  if (rawBase) {
    try {
      const parsed = new URL(rawBase.replace(/\/+$/u, ''))
      const normalizedPath = parsed.pathname.replace(/\/+$/u, '')
      if (normalizedPath === '/openai/v1') {
        return `${parsed.origin}/openai/v1/audio/transcriptions`
      }
      originBase = parsed.origin
    } catch {
      return null
    }
  } else if (resourceName) {
    originBase = `https://${encodeURIComponent(resourceName)}.openai.azure.com`
  } else {
    return null
  }

  return `${originBase}/openai/deployments/${encodeURIComponent(deployment)}/audio/transcriptions?api-version=${encodeURIComponent(apiVersion)}`
}

export class AzureOpenAiDictationProvider implements DictationProvider {
  readonly id = 'azure' as const
  readonly name = 'Azure'
  readonly transport = 'batch-audio' as const
  readonly defaultModel = 'gpt-4o-transcribe'
  readonly models: readonly DictationModelOption[] = AZURE_DICTATION_MODELS

  private readonly request: DictationFetchLike

  constructor(request: DictationFetchLike = fetch) {
    this.request = request
  }

  async checkAvailability(auth: DictationAuthResolver): Promise<DictationAvailability> {
    const creds = await auth.resolveProviderCredentials('azure')
    const url = buildAzureTranscriptionUrl(this.defaultModel, creds.env)
    if (creds.apiKey && url) {
      return { available: true }
    }
    return {
      available: false,
      reason: AZURE_DICTATION_CREDENTIALS_REASON
    }
  }

  async transcribe(
    auth: DictationAuthResolver,
    req: DictationTranscribeRequest,
    signal?: AbortSignal
  ): Promise<DictationProviderTranscribeResult> {
    const creds = await auth.resolveProviderCredentials('azure')
    const url = buildAzureTranscriptionUrl(req.model, creds.env)
    if (!creds.apiKey || !url) {
      throw new Error(AZURE_DICTATION_CREDENTIALS_REASON)
    }

    const form = new FormData()
    form.append('model', resolveAzureDeploymentName(req.model, creds.env))
    form.append('file', toAudioBlob(req.audio, req.mimeType), req.filename)

    const abort = combineAbortSignal(signal, 30_000)
    const response = await this.request(url, {
      method: 'POST',
      headers: {
        'api-key': creds.apiKey
      },
      body: form,
      redirect: 'error',
      signal: abort
    }).catch(() => {
      throw new Error(
        'Could not reach Azure OpenAI to transcribe dictation. Check your endpoint and connection.'
      )
    })

    if (!response.ok) {
      throw new Error(
        `Azure OpenAI could not transcribe dictation (${response.status}). Check your API key, endpoint, and deployment for ${req.model}.`
      )
    }

    const parsed = (await response.json().catch(() => null)) as unknown
    if (parsed === null) {
      throw new Error('Azure OpenAI returned an invalid transcription response.')
    }
    return { text: extractTranscriptText(parsed) }
  }
}
