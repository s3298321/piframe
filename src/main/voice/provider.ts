/**
 * Extensible voice-to-voice provider contract for Electron main-process signaling.
 */

import type {
  VoiceModelOption,
  VoicePersonaOption,
  VoiceTransportKind
} from '../../shared/types'

export interface VoiceToolDefinition {
  type: 'function'
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface VoiceConnectRequest {
  sessionId: string
  model: string
  voice: string
  instructions: string
  tools?: VoiceToolDefinition[]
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
    }

export interface VoiceProviderAvailability {
  available: boolean
  reason?: string
}

export interface VoiceAuthResolver {
  resolveOpenAiApiKey(): Promise<string | null>
  hasOpenAiOAuth(): Promise<boolean>
}

export interface VoiceProvider {
  readonly id: string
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
