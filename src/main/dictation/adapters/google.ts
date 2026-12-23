/**
 * Google Gemini (`google`) and Google Vertex AI Express (`google-vertex`) audio dictation adapters
 * using `generateContent` with inline audio bytes and a deterministic verbatim transcription prompt.
 */

import type { DictationModelOption } from '../../../shared/types'
import {
  audioBytesToBase64,
  combineAbortSignal,
  isRecord,
  type DictationAuthResolver,
  type DictationAvailability,
  type DictationFetchLike,
  type DictationProvider,
  type DictationProviderTranscribeResult,
  type DictationTranscribeRequest
} from '../provider'

export const GOOGLE_GEMINI_GENERATE_BASE_URL =
  'https://generativelanguage.googleapis.com/v1beta/models'

export const GOOGLE_VERTEX_EXPRESS_BASE_URL =
  'https://aiplatform.googleapis.com/v1/publishers/google/models'

export const GOOGLE_DICTATION_PROMPT =
  'Transcribe the spoken audio verbatim into plain text with natural punctuation and capitalization. Output ONLY the transcribed speech and nothing else. If there is no intelligible speech, output an empty string.'

export const GOOGLE_GEMINI_DICTATION_MODELS: readonly DictationModelOption[] = [
  {
    id: 'gemini-2.5-flash',
    name: 'Gemini 2.5 Flash',
    description: 'Fast, accurate multilingual audio transcription',
    transport: 'batch-audio'
  },
  {
    id: 'gemini-2.5-flash-lite',
    name: 'Gemini 2.5 Flash-Lite',
    description: 'Ultra-low-latency audio transcription',
    transport: 'batch-audio'
  },
  {
    id: 'gemini-3.5-flash',
    name: 'Gemini 3.5 Flash',
    description: 'Next-generation fast multimodal transcription',
    transport: 'batch-audio'
  },
  {
    id: 'gemini-flash-latest',
    name: 'Gemini Flash (Latest)',
    description: 'Latest Gemini Flash alias',
    transport: 'batch-audio'
  }
] as const

export const GOOGLE_VERTEX_DICTATION_MODELS: readonly DictationModelOption[] = [
  {
    id: 'gemini-2.5-flash',
    name: 'Gemini 2.5 Flash (Vertex)',
    description: 'Vertex AI Express audio transcription',
    transport: 'batch-audio'
  },
  {
    id: 'gemini-2.5-flash-lite',
    name: 'Gemini 2.5 Flash-Lite (Vertex)',
    description: 'Fast Vertex AI Express audio transcription',
    transport: 'batch-audio'
  }
] as const

function extractGeminiText(payload: unknown): string {
  if (!isRecord(payload) || !Array.isArray(payload.candidates)) return ''
  const parts: string[] = []
  for (const candidate of payload.candidates) {
    if (!isRecord(candidate) || !isRecord(candidate.content) || !Array.isArray(candidate.content.parts)) {
      continue
    }
    for (const part of candidate.content.parts) {
      if (isRecord(part) && typeof part.text === 'string') {
        parts.push(part.text)
      }
    }
    if (parts.length > 0) break
  }
  return parts.join('').trim()
}

async function transcribeViaGeminiGenerateContent(params: {
  providerName: string
  baseUrl: string
  apiKey: string
  req: DictationTranscribeRequest
  request: DictationFetchLike
  signal?: AbortSignal
}): Promise<DictationProviderTranscribeResult> {
  const { providerName, baseUrl, apiKey, req, request, signal } = params
  const url = `${baseUrl}/${encodeURIComponent(req.model)}:generateContent`
  const payload = {
    contents: [
      {
        role: 'user',
        parts: [
          { text: GOOGLE_DICTATION_PROMPT },
          {
            inlineData: {
              mimeType: req.mimeType || 'audio/wav',
              data: audioBytesToBase64(req.audio)
            }
          }
        ]
      }
    ],
    generationConfig: {
      temperature: 0
    }
  }

  const abort = combineAbortSignal(signal, 30_000)
  const response = await request(url, {
    method: 'POST',
    headers: {
      'x-goog-api-key': apiKey,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: abort
  }).catch(() => {
    throw new Error(
      `Could not reach ${providerName} to transcribe dictation. Check your connection and try again.`
    )
  })

  if (!response.ok) {
    throw new Error(
      `${providerName} could not transcribe dictation (${response.status}). Check your API key and access to ${req.model} in Settings.`
    )
  }

  const parsed = (await response.json().catch(() => null)) as unknown
  if (parsed === null) {
    throw new Error(`${providerName} returned an invalid transcription response.`)
  }
  return { text: extractGeminiText(parsed) }
}

export class GoogleGeminiDictationProvider implements DictationProvider {
  readonly id = 'google' as const
  readonly name = 'Google'
  readonly transport = 'batch-audio' as const
  readonly defaultModel = 'gemini-2.5-flash'
  readonly models: readonly DictationModelOption[] = GOOGLE_GEMINI_DICTATION_MODELS

  private readonly request: DictationFetchLike

  constructor(request: DictationFetchLike = fetch) {
    this.request = request
  }

  async checkAvailability(auth: DictationAuthResolver): Promise<DictationAvailability> {
    const creds = await auth.resolveProviderCredentials('google')
    if (creds.apiKey) {
      return { available: true }
    }
    return {
      available: false,
      reason: 'Add a Google API key in Settings to enable Google Gemini dictation.'
    }
  }

  async transcribe(
    auth: DictationAuthResolver,
    req: DictationTranscribeRequest,
    signal?: AbortSignal
  ): Promise<DictationProviderTranscribeResult> {
    const creds = await auth.resolveProviderCredentials('google')
    if (!creds.apiKey) {
      throw new Error('Add a Google API key in Settings to enable Google Gemini dictation.')
    }
    return transcribeViaGeminiGenerateContent({
      providerName: this.name,
      baseUrl: GOOGLE_GEMINI_GENERATE_BASE_URL,
      apiKey: creds.apiKey,
      req,
      request: this.request,
      signal
    })
  }
}

export class GoogleVertexDictationProvider implements DictationProvider {
  readonly id = 'google-vertex' as const
  readonly name = 'Google Vertex AI'
  readonly transport = 'batch-audio' as const
  readonly defaultModel = 'gemini-2.5-flash'
  readonly models: readonly DictationModelOption[] = GOOGLE_VERTEX_DICTATION_MODELS

  private readonly request: DictationFetchLike

  constructor(request: DictationFetchLike = fetch) {
    this.request = request
  }

  async checkAvailability(auth: DictationAuthResolver): Promise<DictationAvailability> {
    const creds = await auth.resolveProviderCredentials('google-vertex')
    if (creds.apiKey) {
      return { available: true }
    }
    return {
      available: false,
      reason:
        'Add a Google Cloud API key (GOOGLE_CLOUD_API_KEY) in Settings to enable Google Vertex AI dictation (ADC-only auth is not supported for dictation).'
    }
  }

  async transcribe(
    auth: DictationAuthResolver,
    req: DictationTranscribeRequest,
    signal?: AbortSignal
  ): Promise<DictationProviderTranscribeResult> {
    const creds = await auth.resolveProviderCredentials('google-vertex')
    if (!creds.apiKey) {
      throw new Error(
        'Add a Google Cloud API key (GOOGLE_CLOUD_API_KEY) in Settings to enable Google Vertex AI dictation.'
      )
    }
    return transcribeViaGeminiGenerateContent({
      providerName: this.name,
      baseUrl: GOOGLE_VERTEX_EXPRESS_BASE_URL,
      apiKey: creds.apiKey,
      req,
      request: this.request,
      signal
    })
  }
}
