// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import {
  base64ToPcm16Float32,
  downsampleToPcm16,
  GoogleGeminiWsTransport,
  parseSampleRateFromMime,
  pcm16ToBase64
} from '../../src/renderer/voice/google-live-transport'
import type { VoiceTransportEvent } from '../../src/renderer/voice/transport'

class FakeWebSocket {
  static OPEN = 1
  static CONNECTING = 0
  static CLOSED = 3

  readyState = FakeWebSocket.CONNECTING
  sent: string[] = []
  onopen: ((ev: Event) => void) | null = null
  onmessage: ((ev: MessageEvent) => void) | null = null
  onerror: ((ev: Event) => void) | null = null
  onclose: ((ev: CloseEvent) => void) | null = null

  constructor(readonly url: string) {}

  send(data: string): void {
    this.sent.push(data)
  }

  close(code = 1000, reason = ''): void {
    this.readyState = FakeWebSocket.CLOSED
    this.onclose?.({ code, reason } as CloseEvent)
  }

  triggerOpen(): void {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.(new Event('open'))
  }

  triggerMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent)
  }
}

describe('GoogleGeminiWsTransport & PCM helpers', () => {
  it('downsamples Float32 audio to 16kHz PCM16 and round-trips base64 cleanly', () => {
    const input = new Float32Array(480).fill(0.5)
    const pcm = downsampleToPcm16(input, 48_000, 16_000)
    expect(pcm.length).toBe(160)
    expect(pcm[0]).toBeGreaterThan(16000)

    const b64 = pcm16ToBase64(pcm)
    const decoded = base64ToPcm16Float32(b64)
    expect(decoded.length).toBe(160)
    expect(decoded[0]).toBeCloseTo(0.5, 2)
    expect(parseSampleRateFromMime('audio/pcm;rate=24000')).toBe(24000)
    expect(parseSampleRateFromMime(undefined)).toBe(24000)
  })

  it('sends setup, emits transcripts, bridges delegate_to_agent toolCall/toolResponse, and handles cancellation', async () => {
    let fakeWs: FakeWebSocket | null = null
    const setupPayload = { setup: { model: 'models/gemini-live-duplex-1' } }

    const transport = new GoogleGeminiWsTransport({
      url: 'wss://generativelanguage.googleapis.com/ws/test?access_token=tok',
      setupPayload,
      createWebSocket: (url) => {
        fakeWs = new FakeWebSocket(url)
        return fakeWs as unknown as WebSocket
      }
    })

    const events: VoiceTransportEvent[] = []
    transport.onEvent((ev) => events.push(ev))

    const connectPromise = transport.connect()
    await Promise.resolve()
    expect(fakeWs).not.toBeNull()
    fakeWs!.triggerOpen()
    expect(fakeWs!.sent).toHaveLength(1)
    expect(JSON.parse(fakeWs!.sent[0]!)).toEqual(setupPayload)

    // Server acknowledges setup
    fakeWs!.triggerMessage({ setupComplete: {} })
    await connectPromise
    expect(transport.connected).toBe(true)
    expect(events.some((e) => e.type === 'connected')).toBe(true)

    // User & assistant transcriptions
    fakeWs!.triggerMessage({
      serverContent: {
        inputTranscription: { text: 'Check the budget spreadsheet' }
      }
    })
    fakeWs!.triggerMessage({
      serverContent: {
        outputTranscription: { text: 'Sure, let me check that.' }
      }
    })

    // Model invokes NON_BLOCKING delegate_to_agent tool
    fakeWs!.triggerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'call-99',
            name: 'delegate_to_agent',
            args: { task: 'Read budget.xlsx and summarize Q4 totals.' }
          }
        ]
      }
    })

    const delegationEv = events.find((e) => e.type === 'delegation_created')
    expect(delegationEv).toBeDefined()
    if (delegationEv?.type === 'delegation_created') {
      expect(delegationEv.delegationId).toBe('call-99')
      expect(delegationEv.task).toBe('Read budget.xlsx and summarize Q4 totals.')
    }

    // Commentary returns toolResponse back to Gemini Live
    transport.sendCommentary('call-99', 'Q4 total is $42,000.')
    const responseFrame = JSON.parse(fakeWs!.sent[fakeWs!.sent.length - 1]!)
    expect(responseFrame).toEqual({
      toolResponse: {
        functionResponses: [
          {
            id: 'call-99',
            name: 'delegate_to_agent',
            response: {
              result: 'Q4 total is $42,000.',
              scheduling: 'INTERRUPT'
            }
          }
        ]
      }
    })

    // Interruption flushes playback queue cleanly
    const flushSpy = vi.spyOn(transport, 'flushPlaybackQueue')
    fakeWs!.triggerMessage({ serverContent: { interrupted: true } })
    expect(flushSpy).toHaveBeenCalledTimes(1)

    // Cancellation emits delegation_cancelled
    fakeWs!.triggerMessage({ toolCallCancellation: { ids: ['call-100'] } })
    expect(events).toContainEqual({ type: 'delegation_cancelled', delegationId: 'call-100' })

    transport.close()
    expect(transport.connected).toBe(false)
    expect(events.some((e) => e.type === 'disconnected')).toBe(true)
  })
})
