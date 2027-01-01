import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PROJECT_SETTINGS } from '../../src/shared/types'
import {
  buildVoiceSystemInstructions,
  GOOGLE_AUTH_TOKENS_URL,
  GOOGLE_LIVE_WS_BASE_URL,
  GoogleLiveVoiceProvider,
  OPENAI_LIVE_SESSIONS_URL,
  OPENAI_OAUTH_UNSUPPORTED_REASON,
  OpenAiLiveVoiceProvider,
  validVoiceOffer,
  VoiceProviderRegistry,
  VoiceService,
  wantsMic,
  type VoiceAuthResolver,
  type VoiceSender
} from '../../src/main/voice'

const VALID_SDP_OFFER = [
  'v=0',
  'o=- 12345 2 IN IP4 127.0.0.1',
  's=-',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel'
].join('\r\n')

const VALID_SDP_ANSWER = ['v=0', 'o=- 67890 2 IN IP4 127.0.0.1', 's=-', 'm=audio 9 UDP/TLS/RTP/SAVPF 111'].join(
  '\r\n'
)

function createMockSender(id = 1): VoiceSender & EventEmitter & { sent: Array<{ channel: string }> } {
  const emitter = new EventEmitter() as VoiceSender & EventEmitter & { sent: Array<{ channel: string }> }
  emitter.id = id
  emitter.sent = []
  emitter.isDestroyed = () => false
  emitter.send = (channel: string) => {
    emitter.sent.push({ channel })
  }
  return emitter
}

function createMockAuth(opts: {
  openaiKey?: string | null
  googleKey?: string | null
  openaiOAuth?: boolean
  googleOAuth?: boolean
}): VoiceAuthResolver {
  return {
    resolveApiKey: async (providerId) =>
      providerId === 'openai' ? opts.openaiKey ?? null : opts.googleKey ?? null,
    isUsingOAuth: async (providerId) =>
      providerId === 'openai' ? Boolean(opts.openaiOAuth) : Boolean(opts.googleOAuth)
  }
}

describe('OpenAiLiveVoiceProvider (GPT-Live only)', () => {
  it('validates WebRTC SDP offers strictly (rejects video or malformed SDP)', () => {
    expect(validVoiceOffer(VALID_SDP_OFFER)).toBe(true)
    expect(validVoiceOffer('not-sdp')).toBe(false)
    expect(validVoiceOffer(`${VALID_SDP_OFFER}\r\nm=video 9 UDP/TLS/RTP/SAVPF 96`)).toBe(false)
  })

  it('reports clear OAuth-unsupported message when OpenAI is OAuth-only', async () => {
    const provider = new OpenAiLiveVoiceProvider()
    const availability = await provider.checkAvailability(
      createMockAuth({ openaiKey: null, openaiOAuth: true })
    )
    expect(availability).toEqual({
      available: false,
      reason: OPENAI_OAUTH_UNSUPPORTED_REASON
    })
  })

  it('posts to /v1/live/sessions with client delegation and returns answer SDP', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(url).toBe(OPENAI_LIVE_SESSIONS_URL)
      expect(init?.method).toBe('POST')
      const body = JSON.parse(String(init?.body))
      expect(body.session.model).toBe('gpt-live-1.2')
      expect(body.session.speech_eagerness).toBe('low')
      expect(body.session.delegation).toEqual({ type: 'client' })
      expect(body.session.store).toBe(false)
      expect(body.transport).toEqual({ type: 'webrtc', sdp: VALID_SDP_OFFER })
      return new Response(
        JSON.stringify({
          session: { id: 'sess_live_1' },
          transport: { sdp: VALID_SDP_ANSWER }
        }),
        { status: 200 }
      )
    })

    const provider = new OpenAiLiveVoiceProvider(fetchMock)
    const result = await provider.connect(createMockAuth({ openaiKey: 'sk-test-openai' }), {
      sessionId: 'chat-1',
      model: 'gpt-live-1.2',
      voice: 'marin',
      instructions: 'Be concise.',
      offerSdp: VALID_SDP_OFFER
    })

    expect(result).toEqual({
      transport: 'webrtc-sdp',
      answerSdp: VALID_SDP_ANSWER,
      remoteSessionId: 'sess_live_1'
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('GoogleLiveVoiceProvider (Gemini Live ephemeral token)', () => {
  it('mints an ephemeral token at /v1beta/auth_tokens and builds BidiGenerateContentConstrained setup', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(url).toBe(GOOGLE_AUTH_TOKENS_URL)
      expect(init?.method).toBe('POST')
      const headers = init?.headers as Record<string, string>
      expect(headers['x-goog-api-key']).toBe('AIza-test-key')
      const body = JSON.parse(String(init?.body))
      expect(body.uses).toBe(1)
      expect(typeof body.expire_time).toBe('string')
      expect(typeof body.new_session_expire_time).toBe('string')
      return new Response(JSON.stringify({ name: 'auth_tokens/ephem-abc123' }), { status: 200 })
    })

    const provider = new GoogleLiveVoiceProvider(fetchMock)
    const result = await provider.connect(createMockAuth({ googleKey: 'AIza-test-key' }), {
      sessionId: 'chat-1',
      model: 'gemini-live-duplex-1',
      voice: 'Aoede',
      instructions: 'Delegate workspace work to Pi.'
    })

    expect(result.transport).toBe('websocket')
    if (result.transport !== 'websocket') throw new Error('expected websocket')
    expect(result.ephemeralToken).toBe('auth_tokens/ephem-abc123')
    expect(result.url).toBe(
      `${GOOGLE_LIVE_WS_BASE_URL}?access_token=${encodeURIComponent('auth_tokens/ephem-abc123')}`
    )
    const setup = (result.setupPayload as { setup: Record<string, unknown> }).setup
    expect(setup.model).toBe('models/gemini-live-duplex-1')
    expect(setup.inputAudioTranscription).toEqual({})
    expect(setup.outputAudioTranscription).toEqual({})
    expect(setup.realtimeInputConfig).toEqual({
      automaticActivityDetection: {
        disabled: false,
        endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
        silenceDurationMs: 1100
      }
    })
    const tools = setup.tools as Array<{
      functionDeclarations: Array<{ name: string; behavior: string }>
    }>
    expect(tools[0]!.functionDeclarations[0]!.name).toBe('delegate_to_agent')
    expect(tools[0]!.functionDeclarations[0]!.behavior).toBe('NON_BLOCKING')
  })
})

describe('VoiceService & VoiceProviderRegistry', () => {
  let service: VoiceService | null = null

  afterEach(async () => {
    if (service) {
      await service.stopAllVoice(false)
      service = null
    }
  })

  it('acquires exclusive mic lease, resolves Google or OpenAI provider, and cleans up on end', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      if (url === GOOGLE_AUTH_TOKENS_URL) {
        return new Response(JSON.stringify({ name: 'auth_tokens/tok-1' }), { status: 200 })
      }
      return new Response(
        JSON.stringify({ session: { id: 'oai-1' }, transport: { sdp: VALID_SDP_ANSWER } }),
        { status: 200 }
      )
    })
    const registry = new VoiceProviderRegistry(undefined, fetchMock)
    const cancelDelegation = vi.fn(async () => undefined)
    service = new VoiceService({
      registry,
      getAuth: async () => createMockAuth({ openaiKey: null, googleKey: 'AIza-only' }),
      getSettings: () => ({ ...DEFAULT_PROJECT_SETTINGS }),
      getVoiceContext: async () => ({
        projectName: 'my-project',
        loadedExtensions: ['piframe-office', 'piframe-calendar'],
        loadedSkills: ['summarize'],
        recentTurns: [{ role: 'user', text: 'Hi' }],
        backgroundProvider: 'anthropic',
        backgroundModel: 'claude-sonnet-4-5'
      }),
      runDelegation: vi.fn(),
      cancelDelegation,
      commitTurn: vi.fn(async () => []),
      platform: 'darwin',
      askMicPermission: async () => true
    })

    const providers = await service.listProviders()
    expect(providers.map((p) => [p.id, p.available])).toEqual([
      ['openai', false],
      ['google', true]
    ])

    const sender = createMockSender(42)
    const begin = await service.begin(sender, true, 'cap-1')
    expect(begin).toEqual({ granted: true, status: 'granted' })
    expect(wantsMic(42)).toBe(true)

    // Second concurrent begin is rejected while mic lease is held
    const busy = await service.begin(sender, true, 'cap-2')
    expect(busy.granted).toBe(false)
    expect(busy.status).toBe('busy')

    // Auto-select resolves Google since only Google has an API key
    const connected = await service.connect(sender, 'cap-1', { sessionId: 'sess-1' })
    expect(connected.transport).toBe('websocket')
    expect(connected.providerId).toBe('google')
    expect(connected.model).toBe('gemini-live-duplex-1')
    expect(connected.voice).toBe('Aoede')

    await service.end(sender, 'cap-1')
    expect(wantsMic(42)).toBe(false)
    expect(cancelDelegation).toHaveBeenCalledWith('sess-1')
  })

  it('releases mic lease when macOS microphone permission is denied', async () => {
    service = new VoiceService({
      registry: new VoiceProviderRegistry([]),
      getAuth: async () => createMockAuth({}),
      getSettings: () => ({ ...DEFAULT_PROJECT_SETTINGS }),
      getVoiceContext: vi.fn(),
      runDelegation: vi.fn(),
      cancelDelegation: vi.fn(async () => undefined),
      commitTurn: vi.fn(async () => []),
      platform: 'darwin',
      askMicPermission: async () => false
    })

    const sender = createMockSender(99)
    const res = await service.begin(sender, true, 'cap-denied')
    expect(res.granted).toBe(false)
    expect(res.status).toBe('denied')
    expect(wantsMic(99)).toBe(false)
  })

  it('builds voice system instructions without injecting activeFilePath and instructs delegation for open-file and UI navigation queries', () => {
    const instructions = buildVoiceSystemInstructions(
      {
        projectName: 'my-project',
        loadedExtensions: ['piframe-calendar'],
        loadedSkills: [],
        recentTurns: [],
        backgroundProvider: 'anthropic',
        backgroundModel: 'claude-sonnet-4-5'
      },
      'google'
    )
    expect(instructions).toContain('Active project: my-project')
    expect(instructions).toContain('Installed workspace extensions: piframe-calendar')
    expect(instructions).not.toContain('Currently open file:')
    expect(instructions).toMatch(/currently open file, active workspace, or recent navigation history/i)
    expect(instructions).toMatch(/open files or folders, switch workspaces, or navigate extension views/i)
    expect(instructions).toMatch(/expect natural pauses/i)
    expect(instructions).toMatch(/do not narrate routine navigation or visible ui actions/i)
  })
})
