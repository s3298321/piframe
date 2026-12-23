/**
 * Generic speech-to-text dictation provider contract and shared helpers for the Electron main process.
 * All provider API keys remain strictly in the main process; adapters either negotiate short-lived
 * ephemeral streaming sessions (WebRTC / WebSocket) or transcribe recorded audio clips server-side.
 */

import type {
  DictationModelOption,
  DictationTransportKind
} from '../../shared/types'
import type { ProviderAuthCredentials } from '../pi/auth'

export type DictationFetchLike = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>

export interface DictationAuthResolver {
  resolveProviderCredentials(
    providerId: string,
    options?: { allowOAuthApiKey?: boolean }
  ): Promise<ProviderAuthCredentials>
}

export interface DictationAvailability {
  available: boolean
  reason?: string
}

export interface DictationConnectRequest {
  model: string
  offerSdp?: string
}

export type DictationProviderConnectResult =
  | {
      transport: 'webrtc-sdp'
      answerSdp: string
    }
  | {
      transport: 'websocket-pcm'
      url: string
      protocols?: string[]
      protocol: 'mistral-realtime'
      sampleRate: number
    }

export interface DictationTranscribeRequest {
  model: string
  audio: Uint8Array
  mimeType: string
  filename: string
}

export interface DictationProviderTranscribeResult {
  text: string
}

export interface DictationProvider {
  readonly id: string
  readonly name: string
  /** Primary transport reported for this provider (individual models may override). */
  readonly transport: DictationTransportKind
  readonly defaultModel: string
  readonly models: readonly DictationModelOption[]
  checkAvailability(auth: DictationAuthResolver): Promise<DictationAvailability>
  connect?(
    auth: DictationAuthResolver,
    req: DictationConnectRequest,
    signal?: AbortSignal
  ): Promise<DictationProviderConnectResult>
  transcribe?(
    auth: DictationAuthResolver,
    req: DictationTranscribeRequest,
    signal?: AbortSignal
  ): Promise<DictationProviderTranscribeResult>
}

/**
 * Validate a renderer-supplied WebRTC SDP offer before forwarding it to an upstream provider.
 * Trust boundary: untrusted IPC payload from renderer.
 */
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

export function combineAbortSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Extracts transcribed text from common provider JSON response shapes:
 * `{ text }`, `{ transcript }`, `{ result: { text } }`, `{ data: { text } }`.
 */
export function extractTranscriptText(payload: unknown): string {
  if (typeof payload === 'string') return payload.trim()
  if (!isRecord(payload)) return ''
  if (typeof payload.text === 'string') return payload.text.trim()
  if (typeof payload.transcript === 'string') return payload.transcript.trim()
  if (isRecord(payload.result) && typeof payload.result.text === 'string') {
    return payload.result.text.trim()
  }
  if (isRecord(payload.data) && typeof payload.data.text === 'string') {
    return payload.data.text.trim()
  }
  return ''
}

export function toAudioBlob(audio: Uint8Array, mimeType: string): Blob {
  // Copy into a dedicated ArrayBuffer so BlobPart satisfies strict TypeScript typing.
  const copy = new Uint8Array(audio.byteLength)
  copy.set(audio)
  return new Blob([copy.buffer], { type: mimeType || 'audio/wav' })
}

export function audioBytesToBase64(audio: Uint8Array): string {
  return Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength).toString('base64')
}

export function audioFormatFromMime(mimeType: string, filename?: string): string {
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (normalized === 'audio/wav' || normalized === 'audio/x-wav' || normalized === 'audio/wave') {
    return 'wav'
  }
  if (normalized === 'audio/mpeg' || normalized === 'audio/mp3') return 'mp3'
  if (normalized === 'audio/webm') return 'webm'
  if (normalized === 'audio/ogg') return 'ogg'
  if (normalized === 'audio/flac') return 'flac'
  if (normalized === 'audio/mp4' || normalized === 'audio/m4a') return 'm4a'
  const ext = filename?.split('.').pop()?.trim().toLowerCase()
  if (ext && /^[a-z0-9]{2,5}$/.test(ext)) return ext
  return 'wav'
}
