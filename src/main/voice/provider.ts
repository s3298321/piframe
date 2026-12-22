/**
 * Extensible voice-to-voice provider contract for Electron main-process signaling.
 */

import type {
  VoiceModelOption,
  VoicePersonaOption,
  VoiceTransportKind
} from '../../shared/types'

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>

export interface VoiceConnectRequest {
  sessionId: string
  model: string
  voice: string
  instructions: string
  offerSdp?: string
}

export type VoiceProviderConnectResult =
  | {
      transport: 'webrtc-sdp'
      answerSdp: string
      remoteSessionId?: string
    }
  | {
      transport: 'websocket'
      url: string
      protocols?: string[]
      ephemeralToken: string
      setupPayload?: Record<string, unknown>
    }

export interface VoiceProviderAvailability {
  available: boolean
  reason?: string
}

export interface VoiceAuthResolver {
  resolveApiKey(providerId: 'openai' | 'google'): Promise<string | null>
  isUsingOAuth(providerId: string): Promise<boolean>
}

export interface VoiceProvider {
  readonly id: 'openai' | 'google' | string
  readonly name: string
  readonly transport: VoiceTransportKind
  readonly defaultModel: string
  readonly defaultVoice: string
  readonly models: readonly VoiceModelOption[]
  readonly voices: readonly VoicePersonaOption[]
  checkAvailability(auth: VoiceAuthResolver): Promise<VoiceProviderAvailability>
  connect(
    auth: VoiceAuthResolver,
    req: VoiceConnectRequest,
    signal?: AbortSignal
  ): Promise<VoiceProviderConnectResult>
}
