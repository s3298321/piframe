import { describe, expect, it, vi } from 'vitest'
import {
  AZURE_DICTATION_CREDENTIALS_REASON,
  AzureOpenAiDictationProvider,
  buildAzureTranscriptionUrl,
  buildCloudflareWorkersAiUrl,
  CLOUDFLARE_DICTATION_CREDENTIALS_REASON,
  CloudflareWorkersAiDictationProvider,
  createBuiltinDictationProviders,
  createFireworksDictationProvider,
  createGroqDictationProvider,
  createHuggingFaceDictationProvider,
  createMiniMaxCnDictationProvider,
  createMiniMaxDictationProvider,
  createTogetherDictationProvider,
  createZaiCodingCnDictationProvider,
  createZaiDictationProvider,
  FIREWORKS_TRANSCRIPTIONS_URL,
  GOOGLE_GEMINI_GENERATE_BASE_URL,
  GOOGLE_VERTEX_EXPRESS_BASE_URL,
  GoogleGeminiDictationProvider,
  GoogleVertexDictationProvider,
  GROQ_TRANSCRIPTIONS_URL,
  HUGGINGFACE_TRANSCRIPTIONS_URL,
  MINIMAX_CN_STT_URL,
  MINIMAX_STT_URL,
  MISTRAL_CLIENT_SESSIONS_URL,
  MISTRAL_REALTIME_WS_URL,
  MISTRAL_TRANSCRIPTIONS_URL,
  MistralDictationProvider,
  OPENAI_DICTATION_OAUTH_UNSUPPORTED_REASON,
  OPENAI_REALTIME_BASE_URL,
  OpenAiDictationProvider,
  OPENROUTER_TRANSCRIPTIONS_URL,
  OpenRouterDictationProvider,
  TOGETHER_TRANSCRIPTIONS_URL,
  validTranscriptionOffer,
  XAI_DICTATION_OAUTH_UNSUPPORTED_REASON,
  XAI_STT_URL,
  XaiDictationProvider,
  ZAI_CN_TRANSCRIPTIONS_URL,
  ZAI_TRANSCRIPTIONS_URL,
  type DictationAuthResolver
} from '../../src/main/dictation'
import type { ProviderAuthCredentials } from '../../src/main/pi/auth'

const VALID_SDP_OFFER = [
  'v=0',
  'o=- 12345 2 IN IP4 127.0.0.1',
  's=-',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel'
].join('\r\n')

const VALID_SDP_ANSWER = [
  'v=0',
  'o=- 67890 2 IN IP4 127.0.0.1',
  's=-',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111'
].join('\r\n')

const SAMPLE_WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00])

function makeAuth(
  map: Record<string, Partial<ProviderAuthCredentials>>,
  onResolve?: (providerId: string, options?: { allowOAuthApiKey?: boolean }) => void
): DictationAuthResolver {
  return {
    resolveProviderCredentials: async (providerId, options) => {
      onResolve?.(providerId, options)
      const entry = map[providerId]
      if (!entry) {
        return { apiKey: null, env: {}, usingOAuth: false }
      }
      if (entry.usingOAuth && !options?.allowOAuthApiKey) {
        return { apiKey: null, env: entry.env ?? {}, usingOAuth: true }
      }
      return {
        apiKey: entry.apiKey ?? null,
        env: entry.env ?? {},
        usingOAuth: Boolean(entry.usingOAuth)
      }
    }
  }
}

describe('dictation provider adapters (all 16 built-in transcription providers)', () => {
  it('registers all 16 transcription-capable built-in providers in priority order', () => {
    const providers = createBuiltinDictationProviders()
    expect(providers.map((p) => p.id)).toEqual([
      'openai',
      'mistral',
      'groq',
      'google',
      'fireworks',
      'xai',
      'together',
      'openrouter',
      'huggingface',
      'cloudflare-workers-ai',
      'azure',
      'zai',
      'zai-coding-cn',
      'minimax',
      'minimax-cn',
      'google-vertex'
    ])
  })

  it('OpenAI: validates SDP offers, rejects OAuth-only auth, and negotiates WebRTC client_secrets -> calls', async () => {
    expect(validTranscriptionOffer(VALID_SDP_OFFER)).toBe(true)
    expect(validTranscriptionOffer(`${VALID_SDP_OFFER}\r\nm=video 9 UDP 96`)).toBe(false)
    expect(validTranscriptionOffer('bad-sdp')).toBe(false)

    const oauthAuth = makeAuth({ openai: { apiKey: 'oauth-token', usingOAuth: true } })
    const provider = new OpenAiDictationProvider()
    expect(await provider.checkAvailability(oauthAuth)).toEqual({
      available: false,
      reason: OPENAI_DICTATION_OAUTH_UNSUPPORTED_REASON
    })

    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (url === `${OPENAI_REALTIME_BASE_URL}/client_secrets`) {
        const body = JSON.parse(String(init?.body))
        expect(body.session.type).toBe('transcription')
        expect(body.session.audio.input.turn_detection).toBeNull()
        expect(body.session.audio.input.transcription).toEqual({
          model: 'gpt-live-transcribe',
          delay: 'low'
        })
        return new Response(JSON.stringify({ value: 'ek_live_secret' }), { status: 200 })
      }
      if (url === `${OPENAI_REALTIME_BASE_URL}/calls`) {
        expect((init?.headers as Record<string, string>)['Authorization']).toBe(
          'Bearer ek_live_secret'
        )
        expect(init?.body).toBe(VALID_SDP_OFFER)
        return new Response(VALID_SDP_ANSWER, { status: 200 })
      }
      throw new Error(`Unexpected URL: ${String(url)}`)
    })

    const connected = await new OpenAiDictationProvider(fetchMock).connect(
      makeAuth({ openai: { apiKey: 'sk-openai-test' } }),
      { model: 'gpt-live-transcribe', offerSdp: VALID_SDP_OFFER }
    )
    expect(connected).toEqual({ transport: 'webrtc-sdp', answerSdp: VALID_SDP_ANSWER })

    // Non-low-delay model omits `delay: 'low'`.
    const fetch4o = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (url === `${OPENAI_REALTIME_BASE_URL}/client_secrets`) {
        const body = JSON.parse(String(init?.body))
        expect(body.session.audio.input.transcription).toEqual({ model: 'gpt-4o-transcribe' })
        return new Response(JSON.stringify({ value: 'ek_4o' }), { status: 200 })
      }
      return new Response(VALID_SDP_ANSWER, { status: 200 })
    })
    await new OpenAiDictationProvider(fetch4o).connect(
      makeAuth({ openai: { apiKey: 'sk-openai-test' } }),
      { model: 'gpt-4o-transcribe', offerSdp: VALID_SDP_OFFER }
    )
  })

  it('Mistral: supports both live WebSocket ephemeral tokens and batch multipart transcription', async () => {
    const auth = makeAuth({ mistral: { apiKey: 'mistral-key' } })
    const liveFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(url).toBe(MISTRAL_CLIENT_SESSIONS_URL)
      expect(JSON.parse(String(init?.body))).toEqual({
        purpose: 'realtime',
        model: 'voxtral-mini-transcribe-realtime-3'
      })
      return new Response(
        JSON.stringify({ client_secret: { value: 'rt_ephemeral_token_123' } }),
        { status: 200 }
      )
    })

    const mistral = new MistralDictationProvider(liveFetch)
    const connected = await mistral.connect(auth, { model: 'voxtral-mini-transcribe-realtime-3' })
    expect(connected).toEqual({
      transport: 'websocket-pcm',
      url: `${MISTRAL_REALTIME_WS_URL}?model=voxtral-mini-transcribe-realtime-3`,
      protocols: ['rt_ephemeral_token_123'],
      protocol: 'mistral-realtime',
      sampleRate: 16_000
    })

    const batchFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(url).toBe(MISTRAL_TRANSCRIPTIONS_URL)
      expect(init?.body).toBeInstanceOf(FormData)
      expect((init?.body as FormData).get('model')).toBe('voxtral-mini-latest')
      return new Response(JSON.stringify({ text: 'Bonjour from Voxtral' }), { status: 200 })
    })
    const batchResult = await new MistralDictationProvider(batchFetch).transcribe(auth, {
      model: 'voxtral-mini-latest',
      audio: SAMPLE_WAV,
      mimeType: 'audio/wav',
      filename: 'dictation.wav'
    })
    expect(batchResult).toEqual({ text: 'Bonjour from Voxtral' })
  })

  it('Google Gemini & Google Vertex AI: transcribe WAV inlineData via generateContent', async () => {
    const geminiFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(url).toBe(`${GOOGLE_GEMINI_GENERATE_BASE_URL}/gemini-2.5-flash:generateContent`)
      expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('g-key')
      const body = JSON.parse(String(init?.body))
      expect(body.generationConfig).toEqual({ temperature: 0 })
      expect(body.contents[0].parts[1].inlineData.mimeType).toBe('audio/wav')
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Hello from Gemini' }] } }]
        }),
        { status: 200 }
      )
    })
    const gemini = new GoogleGeminiDictationProvider(geminiFetch)
    expect(
      await gemini.transcribe(makeAuth({ google: { apiKey: 'g-key' } }), {
        model: 'gemini-2.5-flash',
        audio: SAMPLE_WAV,
        mimeType: 'audio/wav',
        filename: 'dictation.wav'
      })
    ).toEqual({ text: 'Hello from Gemini' })

    const vertexFetch = vi.fn(async (url: string | URL | Request) => {
      expect(url).toBe(`${GOOGLE_VERTEX_EXPRESS_BASE_URL}/gemini-2.5-flash:generateContent`)
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Hello from Vertex' }] } }]
        }),
        { status: 200 }
      )
    })
    const vertex = new GoogleVertexDictationProvider(vertexFetch)
    expect(
      await vertex.checkAvailability(makeAuth({ 'google-vertex': { apiKey: null } }))
    ).toMatchObject({ available: false })
    expect(
      await vertex.transcribe(makeAuth({ 'google-vertex': { apiKey: 'v-key' } }), {
        model: 'gemini-2.5-flash',
        audio: SAMPLE_WAV,
        mimeType: 'audio/wav',
        filename: 'dictation.wav'
      })
    ).toEqual({ text: 'Hello from Vertex' })
  })

  it.each([
    {
      name: 'Groq',
      id: 'groq',
      url: GROQ_TRANSCRIPTIONS_URL,
      model: 'whisper-large-v3-turbo',
      create: createGroqDictationProvider
    },
    {
      name: 'Fireworks',
      id: 'fireworks',
      url: FIREWORKS_TRANSCRIPTIONS_URL,
      model: 'whisper-v3-turbo',
      create: createFireworksDictationProvider
    },
    {
      name: 'Together',
      id: 'together',
      url: TOGETHER_TRANSCRIPTIONS_URL,
      model: 'openai/whisper-large-v3',
      create: createTogetherDictationProvider
    },
    {
      name: 'Hugging Face',
      id: 'huggingface',
      url: HUGGINGFACE_TRANSCRIPTIONS_URL,
      model: 'openai/whisper-large-v3-turbo',
      create: createHuggingFaceDictationProvider
    },
    {
      name: 'Z.AI',
      id: 'zai',
      url: ZAI_TRANSCRIPTIONS_URL,
      model: 'glm-asr-2512',
      create: createZaiDictationProvider,
      expectStreamFalse: true
    },
    {
      name: 'Z.AI Coding CN',
      id: 'zai-coding-cn',
      url: ZAI_CN_TRANSCRIPTIONS_URL,
      model: 'glm-asr-2512',
      create: createZaiCodingCnDictationProvider,
      expectStreamFalse: true
    }
  ])('$name: posts multipart audio to $url', async ({ id, url, model, create, expectStreamFalse }) => {
    const fetchMock = vi.fn(async (target: string | URL | Request, init?: RequestInit) => {
      expect(target).toBe(url)
      expect((init?.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${id}-secret`)
      const form = init?.body as FormData
      expect(form.get('model')).toBe(model)
      if (expectStreamFalse) {
        expect(form.get('stream')).toBe('false')
      }
      return new Response(JSON.stringify({ text: `Transcript from ${id}` }), { status: 200 })
    })
    const provider = create(fetchMock)
    const result = await provider.transcribe!(makeAuth({ [id]: { apiKey: `${id}-secret` } }), {
      model,
      audio: SAMPLE_WAV,
      mimeType: 'audio/wav',
      filename: 'dictation.wav'
    })
    expect(result).toEqual({ text: `Transcript from ${id}` })
  })

  it('xAI: rejects OAuth-only auth and posts multipart to /v1/stt with format=true', async () => {
    const provider = new XaiDictationProvider()
    expect(
      await provider.checkAvailability(makeAuth({ xai: { apiKey: 'sub', usingOAuth: true } }))
    ).toEqual({
      available: false,
      reason: XAI_DICTATION_OAUTH_UNSUPPORTED_REASON
    })

    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(url).toBe(XAI_STT_URL)
      const form = init?.body as FormData
      expect(form.get('model')).toBe('grok-voice-transcribe-2.0')
      expect(form.get('format')).toBe('true')
      return new Response(JSON.stringify({ text: 'Hello from Grok STT', duration: 1.2 }), {
        status: 200
      })
    })
    const result = await new XaiDictationProvider(fetchMock).transcribe(
      makeAuth({ xai: { apiKey: 'xai-key' } }),
      {
        model: 'grok-voice-transcribe-2.0',
        audio: SAMPLE_WAV,
        mimeType: 'audio/wav',
        filename: 'dictation.wav'
      }
    )
    expect(result).toEqual({ text: 'Hello from Grok STT' })
  })

  it('OpenRouter: allows OAuth PKCE API keys and posts JSON input_audio payload', async () => {
    let sawAllowOAuth = false
    const auth = makeAuth(
      { openrouter: { apiKey: 'sk-or-oauth-key', usingOAuth: true } },
      (_id, opts) => {
        sawAllowOAuth = Boolean(opts?.allowOAuthApiKey)
      }
    )
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(url).toBe(OPENROUTER_TRANSCRIPTIONS_URL)
      const body = JSON.parse(String(init?.body))
      expect(body.model).toBe('openai/whisper-large-v3')
      expect(body.input_audio.format).toBe('wav')
      expect(typeof body.input_audio.data).toBe('string')
      return new Response(JSON.stringify({ text: 'OpenRouter text' }), { status: 200 })
    })
    const provider = new OpenRouterDictationProvider(fetchMock)
    expect(await provider.checkAvailability(auth)).toEqual({ available: true })
    expect(sawAllowOAuth).toBe(true)
    const res = await provider.transcribe(auth, {
      model: 'openai/whisper-large-v3',
      audio: SAMPLE_WAV,
      mimeType: 'audio/wav',
      filename: 'dictation.wav'
    })
    expect(res).toEqual({ text: 'OpenRouter text' })
  })

  it('Cloudflare Workers AI: requires account ID and handles turbo JSON vs whisper octet-stream', async () => {
    expect(buildCloudflareWorkersAiUrl('acct-1', '@cf/openai/whisper-large-v3-turbo')).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acct-1/ai/run/%40cf/openai/whisper-large-v3-turbo'
    )

    const missingAcct = makeAuth({ 'cloudflare-workers-ai': { apiKey: 'cf-key', env: {} } })
    expect(await new CloudflareWorkersAiDictationProvider().checkAvailability(missingAcct)).toEqual(
      {
        available: false,
        reason: CLOUDFLARE_DICTATION_CREDENTIALS_REASON
      }
    )

    const validAuth = makeAuth({
      'cloudflare-workers-ai': { apiKey: 'cf-key', env: { CLOUDFLARE_ACCOUNT_ID: 'acct-1' } }
    })
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const ct = (init?.headers as Record<string, string>)['Content-Type']
      if (ct === 'application/json') {
        expect(typeof JSON.parse(String(init?.body)).audio).toBe('string')
      } else {
        expect(ct).toBe('application/octet-stream')
      }
      return new Response(JSON.stringify({ result: { text: 'Edge whisper text' } }), {
        status: 200
      })
    })
    const provider = new CloudflareWorkersAiDictationProvider(fetchMock)
    expect(
      await provider.transcribe(validAuth, {
        model: '@cf/openai/whisper-large-v3-turbo',
        audio: SAMPLE_WAV,
        mimeType: 'audio/wav',
        filename: 'dictation.wav'
      })
    ).toEqual({ text: 'Edge whisper text' })
    expect(
      await provider.transcribe(validAuth, {
        model: '@cf/openai/whisper',
        audio: SAMPLE_WAV,
        mimeType: 'audio/wav',
        filename: 'dictation.wav'
      })
    ).toEqual({ text: 'Edge whisper text' })
  })

  it('Azure OpenAI: resolves deployment map & base URL and sends api-key header', async () => {
    expect(
      buildAzureTranscriptionUrl('gpt-4o-transcribe', {
        AZURE_OPENAI_RESOURCE_NAME: 'myres',
        AZURE_OPENAI_DEPLOYMENT_NAME_MAP: 'gpt-4o-transcribe=my-transcribe-dep'
      })
    ).toBe(
      'https://myres.openai.azure.com/openai/deployments/my-transcribe-dep/audio/transcriptions?api-version=2025-03-01-preview'
    )
    expect(
      buildAzureTranscriptionUrl('whisper', {
        AZURE_OPENAI_BASE_URL: 'https://myres.openai.azure.com/openai/v1'
      })
    ).toBe('https://myres.openai.azure.com/openai/v1/audio/transcriptions')

    const missingEndpoint = makeAuth({ azure: { apiKey: 'az-key', env: {} } })
    expect(await new AzureOpenAiDictationProvider().checkAvailability(missingEndpoint)).toEqual({
      available: false,
      reason: AZURE_DICTATION_CREDENTIALS_REASON
    })

    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>)['api-key']).toBe('az-key')
      return new Response(JSON.stringify({ text: 'Azure transcript' }), { status: 200 })
    })
    const res = await new AzureOpenAiDictationProvider(fetchMock).transcribe(
      makeAuth({
        azure: { apiKey: 'az-key', env: { AZURE_OPENAI_RESOURCE_NAME: 'myres' } }
      }),
      {
        model: 'whisper',
        audio: SAMPLE_WAV,
        mimeType: 'audio/wav',
        filename: 'dictation.wav'
      }
    )
    expect(res).toEqual({ text: 'Azure transcript' })
  })

  it('MiniMax & MiniMax CN: post multipart audio to regional speech_to_text endpoints', async () => {
    const fetchGlobal = vi.fn(async (url: string | URL | Request) => {
      expect(url).toBe(MINIMAX_STT_URL)
      return new Response(JSON.stringify({ text: 'MiniMax global' }), { status: 200 })
    })
    expect(
      await createMiniMaxDictationProvider(fetchGlobal).transcribe!(
        makeAuth({ minimax: { apiKey: 'mm-key' } }),
        {
          model: 'asr-1.0',
          audio: SAMPLE_WAV,
          mimeType: 'audio/wav',
          filename: 'dictation.wav'
        }
      )
    ).toEqual({ text: 'MiniMax global' })

    const fetchCn = vi.fn(async (url: string | URL | Request) => {
      expect(url).toBe(MINIMAX_CN_STT_URL)
      return new Response(JSON.stringify({ data: { text: 'MiniMax CN' } }), { status: 200 })
    })
    expect(
      await createMiniMaxCnDictationProvider(fetchCn).transcribe!(
        makeAuth({ 'minimax-cn': { apiKey: 'mm-cn-key' } }),
        {
          model: 'asr-1.0',
          audio: SAMPLE_WAV,
          mimeType: 'audio/wav',
          filename: 'dictation.wav'
        }
      )
    ).toEqual({ text: 'MiniMax CN' })
  })

  it('sanitizes HTTP error responses without leaking raw upstream bodies', async () => {
    const fetchMock = vi.fn(
      async () => new Response('SECRET_INTERNAL_STACK_TRACE', { status: 401 })
    )
    const groq = createGroqDictationProvider(fetchMock)
    await expect(
      groq.transcribe!(makeAuth({ groq: { apiKey: 'bad-key' } }), {
        model: 'whisper-large-v3-turbo',
        audio: SAMPLE_WAV,
        mimeType: 'audio/wav',
        filename: 'dictation.wav'
      })
    ).rejects.toThrow(/Groq could not transcribe dictation \(401\)/)
    await expect(
      groq.transcribe!(makeAuth({ groq: { apiKey: 'bad-key' } }), {
        model: 'whisper-large-v3-turbo',
        audio: SAMPLE_WAV,
        mimeType: 'audio/wav',
        filename: 'dictation.wav'
      })
    ).rejects.not.toThrow(/SECRET_INTERNAL_STACK_TRACE/)
  })
})
