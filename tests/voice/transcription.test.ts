import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  net: { fetch: vi.fn() },
  systemPreferences: { askForMediaAccess: vi.fn(async () => true) }
}))

import { IPC_CHANNELS } from '../../src/shared/ipc'
import { DictationController, type DictationSender } from '../../src/main/voice/dictation'
import { holdMic, wantsMic } from '../../src/main/voice/mic'
import {
  DEFAULT_TRANSCRIPTION,
  isTranscriptionConfig,
  negotiateTranscription,
  TRANSCRIPTION_MODELS,
  validTranscriptionOffer
} from '../../src/main/voice/transcription'

const VALID_OFFER_SDP = [
  'v=0',
  'o=- 123456 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
  ''
].join('\r\n')

const VALID_ANSWER_SDP = [
  'v=0',
  'o=- 987654 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  ''
].join('\r\n')

class MockSender extends EventEmitter implements DictationSender {
  readonly id: number
  destroyed = false
  readonly sent: Array<{ channel: string; args: unknown[] }> = []

  constructor(id: number) {
    super()
    this.id = id
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  send(channel: string, ...args: unknown[]): void {
    this.sent.push({ channel, args })
  }
}

describe('transcription config and SDP validation', () => {
  it('validates transcription models and defaults', () => {
    expect(TRANSCRIPTION_MODELS).toEqual(['gpt-live-transcribe', 'gpt-realtime-whisper'])
    expect(DEFAULT_TRANSCRIPTION).toEqual({ model: 'gpt-live-transcribe' })
    expect(isTranscriptionConfig({ model: 'gpt-live-transcribe' })).toBe(true)
    expect(isTranscriptionConfig({ model: 'gpt-realtime-whisper' })).toBe(true)
    expect(isTranscriptionConfig({ model: 'whisper-1' })).toBe(false)
    expect(isTranscriptionConfig(null)).toBe(false)
    expect(isTranscriptionConfig('gpt-live-transcribe')).toBe(false)
  })

  it('accepts valid audio+application SDP offers and rejects video or malformed offers', () => {
    expect(validTranscriptionOffer(VALID_OFFER_SDP)).toBe(true)
    expect(validTranscriptionOffer('m=audio 9\nm=application 9\n')).toBe(false)
    expect(validTranscriptionOffer('v=0\nm=audio 9\n')).toBe(false)
    expect(validTranscriptionOffer('v=0\nm=application 9\n')).toBe(false)
    expect(validTranscriptionOffer(VALID_OFFER_SDP + 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\n')).toBe(
      false
    )
    expect(validTranscriptionOffer(VALID_OFFER_SDP + 'a'.repeat(70000))).toBe(false)
    expect(validTranscriptionOffer(123)).toBe(false)
  })
})

describe('negotiateTranscription', () => {
  it('exchanges client_secrets then calls /v1/realtime/calls and returns answerSdp', async () => {
    const calls: Array<{ url: string; options: RequestInit }> = []
    const request = vi.fn(async (url: string, options: RequestInit) => {
      calls.push({ url, options })
      if (url.endsWith('/client_secrets')) {
        return new Response(JSON.stringify({ value: 'ek_test_secret' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      }
      return new Response(VALID_ANSWER_SDP, {
        status: 200,
        headers: { 'Content-Type': 'application/sdp' }
      })
    })

    const result = await negotiateTranscription(
      'sk-openai-live',
      { model: 'gpt-realtime-whisper' },
      VALID_OFFER_SDP,
      request
    )

    expect(result).toEqual({ answerSdp: VALID_ANSWER_SDP })
    expect(calls).toHaveLength(2)

    expect(calls[0]?.url).toBe('https://api.openai.com/v1/realtime/client_secrets')
    expect(calls[0]?.options.redirect).toBe('error')
    expect((calls[0]?.options.headers as Record<string, string>).Authorization).toBe(
      'Bearer sk-openai-live'
    )
    const secretPayload = JSON.parse(String(calls[0]?.options.body)) as {
      expires_after: { anchor: string; seconds: number }
      session: {
        type: string
        audio: {
          input: {
            transcription: { model: string; delay: string }
            turn_detection: null
          }
        }
      }
    }
    expect(secretPayload).toEqual({
      expires_after: { anchor: 'created_at', seconds: 60 },
      session: {
        type: 'transcription',
        audio: {
          input: {
            transcription: { model: 'gpt-realtime-whisper', delay: 'low' },
            turn_detection: null
          }
        }
      }
    })

    expect(calls[1]?.url).toBe('https://api.openai.com/v1/realtime/calls')
    expect((calls[1]?.options.headers as Record<string, string>).Authorization).toBe(
      'Bearer ek_test_secret'
    )
    expect((calls[1]?.options.headers as Record<string, string>)['Content-Type']).toBe(
      'application/sdp'
    )
    expect(calls[1]?.options.body).toBe(VALID_OFFER_SDP)
  })

  it('rejects upstream failures without leaking upstream error bodies', async () => {
    const request = vi.fn(
      async () =>
        new Response('SENSITIVE_UPSTREAM_INTERNAL_DETAILS', {
          status: 401
        })
    )

    await expect(
      negotiateTranscription('sk-bad', DEFAULT_TRANSCRIPTION, VALID_OFFER_SDP, request)
    ).rejects.toThrow(/401/)

    await expect(
      negotiateTranscription('sk-bad', DEFAULT_TRANSCRIPTION, VALID_OFFER_SDP, request)
    ).rejects.not.toThrow(/SENSITIVE_UPSTREAM_INTERNAL_DETAILS/)
  })

  it('rejects missing keys, invalid offers, missing ephemeral secret, and bad answer SDP', async () => {
    await expect(
      negotiateTranscription('', DEFAULT_TRANSCRIPTION, VALID_OFFER_SDP, vi.fn())
    ).rejects.toThrow(/API key/)

    await expect(
      negotiateTranscription('sk-test', DEFAULT_TRANSCRIPTION, 'invalid-sdp', vi.fn())
    ).rejects.toThrow(/Invalid microphone connection offer/)

    const badSecretRequest = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }))
    await expect(
      negotiateTranscription('sk-test', DEFAULT_TRANSCRIPTION, VALID_OFFER_SDP, badSecretRequest)
    ).rejects.toThrow(/authorize/)

    const badAnswerRequest = vi.fn(async (url: string) => {
      if (url.endsWith('/client_secrets')) {
        return new Response(JSON.stringify({ value: 'ek_ok' }), { status: 200 })
      }
      return new Response('not-sdp', { status: 200 })
    })
    await expect(
      negotiateTranscription('sk-test', DEFAULT_TRANSCRIPTION, VALID_OFFER_SDP, badAnswerRequest)
    ).rejects.toThrow(/invalid microphone connection/)
  })
})

describe('mic lease and DictationController', () => {
  let controller: DictationController | null = null

  afterEach(() => {
    controller?.stop(false)
    controller = null
  })

  it('enforces a single process-wide mic owner and releases idempotently', () => {
    expect(wantsMic()).toBe(false)
    const release = holdMic(101)
    expect(wantsMic()).toBe(true)
    expect(wantsMic(101)).toBe(true)
    expect(wantsMic(202)).toBe(false)

    expect(() => holdMic(202)).toThrow(/Stop the current dictation or voice session first/)

    release()
    release()
    expect(wantsMic()).toBe(false)
    expect(wantsMic(101)).toBe(false)
  })

  it('acquires mic, negotiates once, rejects duplicate connect, and cleans up on navigation/stop', async () => {
    const sender = new MockSender(42)
    const request = vi.fn(async (url: string) => {
      if (url.endsWith('/client_secrets')) {
        return new Response(JSON.stringify({ value: 'ek_dict' }), { status: 200 })
      }
      return new Response(VALID_ANSWER_SDP, { status: 200 })
    })

    controller = new DictationController({
      getAuth: async () => ({
        resolveOpenAiApiKey: async () => 'sk-test-dict',
        hasOpenAiOAuth: async () => false
      }),
      getConfig: () => DEFAULT_TRANSCRIPTION,
      request,
      askMicPermission: async () => true,
      platform: 'darwin'
    })

    // Non-main-frame and invalid IDs rejected
    await expect(controller.begin(sender, false, 'cap-1')).rejects.toThrow(/Invalid dictation/)
    await expect(controller.begin(sender, true, 'bad id with spaces')).rejects.toThrow(
      /Invalid dictation/
    )

    expect(await controller.begin(sender, true, 'cap-1')).toEqual({ ok: true })
    expect(wantsMic(42)).toBe(true)

    const res = await controller.connect(sender, 'cap-1', VALID_OFFER_SDP)
    expect(res.answerSdp).toBe(VALID_ANSWER_SDP)

    // Duplicate connect on same capture rejected
    await expect(controller.connect(sender, 'cap-1', VALID_OFFER_SDP)).rejects.toThrow(
      /Invalid dictation connection/
    )

    // Main-frame navigation tears down capture and notifies renderer
    sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(wantsMic(42)).toBe(false)
    expect(sender.sent).toEqual([{ channel: IPC_CHANNELS.dictation.onEnded, args: [] }])
  })

  it('rolls back mic lease when macOS microphone permission is denied', async () => {
    const sender = new MockSender(43)
    controller = new DictationController({
      getAuth: async () => ({
        resolveOpenAiApiKey: async () => 'sk-test-dict',
        hasOpenAiOAuth: async () => false
      }),
      getConfig: () => DEFAULT_TRANSCRIPTION,
      askMicPermission: async () => false,
      platform: 'darwin'
    })

    await expect(controller.begin(sender, true, 'cap-deny')).rejects.toThrow(/System Settings/)
    expect(wantsMic(43)).toBe(false)
  })

  it('rejects ChatGPT OAuth without an OpenAI API key', async () => {
    const sender = new MockSender(44)
    controller = new DictationController({
      getAuth: async () => ({
        resolveOpenAiApiKey: async () => null,
        hasOpenAiOAuth: async () => true
      }),
      getConfig: () => DEFAULT_TRANSCRIPTION,
      platform: 'linux'
    })

    await expect(controller.begin(sender, true, 'cap-oauth')).rejects.toThrow(
      /ChatGPT OAuth does not support Realtime/
    )
    expect(wantsMic(44)).toBe(false)
  })
})
