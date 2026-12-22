/**
 * OpenAI GPT-Live WebRTC voice-to-voice provider using JSON SDP signaling
 * (`POST https://api.openai.com/v1/live/sessions`) with Client Delegation.
 * Explicitly targets GPT-Live only (not the Realtime API).
 */

import type { VoiceModelOption, VoicePersonaOption } from '../../shared/types'
import type {
  FetchLike,
  VoiceAuthResolver,
  VoiceConnectRequest,
  VoiceProvider,
  VoiceProviderAvailability,
  VoiceProviderConnectResult
} from './provider'

export const OPENAI_LIVE_SESSIONS_URL = 'https://api.openai.com/v1/live/sessions'

export const OPENAI_OAUTH_UNSUPPORTED_REASON =
  'Add an OpenAI API key in Settings to use Voice Mode (ChatGPT OAuth does not support OpenAI GPT-Live).'

export const OPENAI_API_KEY_REQUIRED_REASON =
  'Add an OpenAI API key in Settings to enable OpenAI GPT-Live voice mode.'

export const OPENAI_LIVE_MODELS: readonly VoiceModelOption[] = [
  {
    id: 'gpt-live-1.2',
    name: 'GPT Live 1.2',
    description: 'Flagship full-duplex voice model'
  },
  {
    id: 'gpt-live-1.1',
    name: 'GPT Live 1.1',
    description: 'Multilingual full-duplex voice model'
  }
] as const

export const OPENAI_LIVE_VOICES: readonly VoicePersonaOption[] = [
  { id: 'marin', name: 'Marin' },
  { id: 'cedar', name: 'Cedar' },
  { id: 'alloy', name: 'Alloy' },
  { id: 'ash', name: 'Ash' },
  { id: 'ballad', name: 'Ballad' },
  { id: 'coral', name: 'Coral' },
  { id: 'echo', name: 'Echo' },
  { id: 'sage', name: 'Sage' },
  { id: 'shimmer', name: 'Shimmer' },
  { id: 'verse', name: 'Verse' }
] as const

/**
 * Validate a renderer-supplied WebRTC SDP offer before forwarding it to OpenAI GPT-Live.
 * Trust boundary: untrusted IPC payload from renderer.
 */
export function validVoiceOffer(sdp: unknown): sdp is string {
  return (
    typeof sdp === 'string' &&
    sdp.length <= 65536 &&
    sdp.startsWith('v=0') &&
    /^m=audio /m.test(sdp) &&
    /^m=application /m.test(sdp) &&
    !/^m=video /m.test(sdp)
  )
}

export class OpenAiLiveVoiceProvider implements VoiceProvider {
  readonly id = 'openai' as const
  readonly name = 'OpenAI'
  readonly transport = 'webrtc-sdp' as const
  readonly defaultModel = 'gpt-live-1.2'
  readonly defaultVoice = 'marin'
  readonly models: readonly VoiceModelOption[] = OPENAI_LIVE_MODELS
  readonly voices: readonly VoicePersonaOption[] = OPENAI_LIVE_VOICES

  private readonly request: FetchLike

  constructor(request: FetchLike = fetch) {
    this.request = request
  }

  async checkAvailability(auth: VoiceAuthResolver): Promise<VoiceProviderAvailability> {
    const apiKey = await auth.resolveApiKey('openai')
    if (apiKey) {
      return { available: true }
    }
    const usingOAuth = await auth.isUsingOAuth('openai')
    return {
      available: false,
      reason: usingOAuth ? OPENAI_OAUTH_UNSUPPORTED_REASON : OPENAI_API_KEY_REQUIRED_REASON
    }
  }

  async connect(
    auth: VoiceAuthResolver,
    req: VoiceConnectRequest,
    signal?: AbortSignal
  ): Promise<VoiceProviderConnectResult> {
    if (!validVoiceOffer(req.offerSdp)) {
      throw new Error('Invalid voice connection offer.')
    }

    const apiKey = await auth.resolveApiKey('openai')
    if (!apiKey) {
      const usingOAuth = await auth.isUsingOAuth('openai')
      throw new Error(usingOAuth ? OPENAI_OAUTH_UNSUPPORTED_REASON : OPENAI_API_KEY_REQUIRED_REASON)
    }

    const payload = {
      session: {
        model: req.model,
        instructions: req.instructions,
        store: false,
        speech_eagerness: 'medium',
        audio: {
          output: {
            voice: req.voice
          }
        },
        delegation: {
          type: 'client'
        }
      },
      transport: {
        type: 'webrtc',
        sdp: req.offerSdp
      }
    }

    const timeout = AbortSignal.timeout(20000)
    const abort = signal ? AbortSignal.any([signal, timeout]) : timeout

    // Never retry on timeout: a timed-out POST /v1/live/sessions may already be billing.
    const response = await this.request(OPENAI_LIVE_SESSIONS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: abort
    }).catch(() => {
      throw new Error(
        'Could not reach OpenAI to start voice mode. Check your connection and try again.'
      )
    })

    if (!response.ok) {
      throw new Error(
        `OpenAI could not start voice mode (${response.status}). Check your API key, credits, and access to ${req.model} in Settings.`
      )
    }

    // Trust boundary: wire JSON response from OpenAI GPT-Live API.
    const parsed = (await response.json().catch(() => null)) as {
      session?: { id?: unknown }
      transport?: { sdp?: unknown }
    } | null
    const answerSdp = typeof parsed?.transport?.sdp === 'string' ? parsed.transport.sdp : ''
    if (!answerSdp.startsWith('v=0')) {
      throw new Error('OpenAI returned an invalid voice connection.')
    }

    const remoteSessionId =
      typeof parsed?.session?.id === 'string' && parsed.session.id.trim()
        ? parsed.session.id.trim()
        : undefined

    return {
      transport: 'webrtc-sdp',
      answerSdp,
      ...(remoteSessionId ? { remoteSessionId } : {})
    }
  }
}
