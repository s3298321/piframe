/**
 * Google Gemini Live WebSocket voice-to-voice provider using server-minted
 * ephemeral tokens (`POST https://generativelanguage.googleapis.com/v1beta/auth_tokens`)
 * and the constrained BidiGenerateContent WebSocket endpoint with a single
 * asynchronous `NON_BLOCKING` `delegate_to_agent` tool for Pi coexistence.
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

export const GOOGLE_AUTH_TOKENS_URL =
  'https://generativelanguage.googleapis.com/v1beta/auth_tokens'

export const GOOGLE_LIVE_WS_BASE_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained'

export const GOOGLE_API_KEY_REQUIRED_REASON =
  'Add a Google API key in Settings to enable Gemini Live voice mode.'

export const GOOGLE_OAUTH_UNSUPPORTED_REASON =
  'Add a Google API key in Settings to use Gemini Live voice mode (OAuth is not supported).'

export const GOOGLE_LIVE_MODELS: readonly VoiceModelOption[] = [
  {
    id: 'gemini-live-duplex-1',
    name: 'Gemini Live Duplex 1',
    description: 'Full-duplex native audio with barge-in'
  },
  {
    id: 'gemini-live-1',
    name: 'Gemini Live 1',
    description: 'Production native audio voice agent'
  },
  {
    id: 'gemini-4-live',
    name: 'Gemini 4 Live',
    description: 'BidiGenerateContent live native audio'
  }
] as const

export const GOOGLE_LIVE_VOICES: readonly VoicePersonaOption[] = [
  { id: 'Aoede', name: 'Aoede' },
  { id: 'Charon', name: 'Charon' },
  { id: 'Fenrir', name: 'Fenrir' },
  { id: 'Kore', name: 'Kore' },
  { id: 'Leda', name: 'Leda' },
  { id: 'Orus', name: 'Orus' },
  { id: 'Puck', name: 'Puck' },
  { id: 'Zephyr', name: 'Zephyr' }
] as const

const TOKEN_EXPIRE_MS = 30 * 60 * 1000
const NEW_SESSION_EXPIRE_MS = 2 * 60 * 1000

export function buildGeminiLiveSetupPayload(req: {
  model: string
  voice: string
  instructions: string
}): Record<string, unknown> {
  const modelName = req.model.startsWith('models/') ? req.model : `models/${req.model}`
  return {
    setup: {
      model: modelName,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: req.voice
            }
          }
        }
      },
      systemInstruction: {
        parts: [{ text: req.instructions }]
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      realtimeInputConfig: {
        automaticActivityDetection: {
          disabled: false,
          endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
          silenceDurationMs: 1100
        }
      },
      tools: [
        {
          functionDeclarations: [
            {
              name: 'delegate_to_agent',
              description:
                'Delegate project file reads/edits, terminal commands, installed extensions/skills, or multi-step reasoning to the background Pi workspace agent.',
              behavior: 'NON_BLOCKING',
              parameters: {
                type: 'OBJECT',
                properties: {
                  task: {
                    type: 'STRING',
                    description:
                      'Clear, self-contained description of the workspace task for the background Pi agent.'
                  }
                },
                required: ['task']
              }
            }
          ]
        }
      ]
    }
  }
}

export class GoogleLiveVoiceProvider implements VoiceProvider {
  readonly id = 'google' as const
  readonly name = 'Google'
  readonly transport = 'websocket' as const
  readonly defaultModel = 'gemini-live-duplex-1'
  readonly defaultVoice = 'Aoede'
  readonly models: readonly VoiceModelOption[] = GOOGLE_LIVE_MODELS
  readonly voices: readonly VoicePersonaOption[] = GOOGLE_LIVE_VOICES

  private readonly request: FetchLike

  constructor(request: FetchLike = fetch) {
    this.request = request
  }

  async checkAvailability(auth: VoiceAuthResolver): Promise<VoiceProviderAvailability> {
    const apiKey = await auth.resolveApiKey('google')
    if (apiKey) {
      return { available: true }
    }
    const usingOAuth = await auth.isUsingOAuth('google')
    return {
      available: false,
      reason: usingOAuth ? GOOGLE_OAUTH_UNSUPPORTED_REASON : GOOGLE_API_KEY_REQUIRED_REASON
    }
  }

  async connect(
    auth: VoiceAuthResolver,
    req: VoiceConnectRequest,
    signal?: AbortSignal
  ): Promise<VoiceProviderConnectResult> {
    const apiKey = await auth.resolveApiKey('google')
    if (!apiKey) {
      const usingOAuth = await auth.isUsingOAuth('google')
      throw new Error(usingOAuth ? GOOGLE_OAUTH_UNSUPPORTED_REASON : GOOGLE_API_KEY_REQUIRED_REASON)
    }

    const now = Date.now()
    const tokenPayload = {
      uses: 1,
      expire_time: new Date(now + TOKEN_EXPIRE_MS).toISOString(),
      new_session_expire_time: new Date(now + NEW_SESSION_EXPIRE_MS).toISOString()
    }

    const timeout = AbortSignal.timeout(20000)
    const abort = signal ? AbortSignal.any([signal, timeout]) : timeout

    // Never retry on timeout to avoid minting duplicate ephemeral tokens unexpectedly.
    const response = await this.request(GOOGLE_AUTH_TOKENS_URL, {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(tokenPayload),
      redirect: 'error',
      signal: abort
    }).catch(() => {
      throw new Error(
        'Could not reach Google to start voice mode. Check your connection and try again.'
      )
    })

    if (!response.ok) {
      throw new Error(
        `Google could not start voice mode (${response.status}). Check your Google API key and access to ${req.model} in Settings.`
      )
    }

    // Trust boundary: wire JSON response from Google auth_tokens API.
    const parsed = (await response.json().catch(() => null)) as {
      name?: unknown
      token?: unknown
    } | null
    const rawToken =
      typeof parsed?.name === 'string' && parsed.name.trim().length > 0
        ? parsed.name.trim()
        : typeof parsed?.token === 'string' && parsed.token.trim().length > 0
          ? parsed.token.trim()
          : ''

    if (!rawToken) {
      throw new Error('Google returned an invalid ephemeral voice token.')
    }

    const url = `${GOOGLE_LIVE_WS_BASE_URL}?access_token=${encodeURIComponent(rawToken)}`
    const setupPayload = buildGeminiLiveSetupPayload({
      model: req.model,
      voice: req.voice,
      instructions: req.instructions
    })

    return {
      transport: 'websocket',
      url,
      ephemeralToken: rawToken,
      setupPayload
    }
  }
}
