// @vitest-environment jsdom
import { act, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  Dictation,
  type DictationPhase,
  type DictationTransport
} from '../../src/renderer/dictation/dictation'
import {
  appendDictatedText,
  useDictation,
  type DictationState
} from '../../src/renderer/dictation/useDictation'
import { computeRms, encodePcm16ToWav } from '../../src/renderer/dictation/wav'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface MockTrack {
  enabled: boolean
  readyState: MediaStreamTrackState
  onended: (() => void) | null
  stop: ReturnType<typeof vi.fn>
}

interface MockChannel {
  label: string
  readyState: RTCDataChannelState
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: (() => void) | null
  sent: string[]
  send: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
}

interface MockPeer {
  connectionState: RTCPeerConnectionState
  localDescription: { type: 'offer'; sdp: string } | null
  remoteDescription: RTCSessionDescriptionInit | null
  onconnectionstatechange: (() => void) | null
  statsLevel: number
  channel: MockChannel | null
  addTrack: ReturnType<typeof vi.fn>
  createDataChannel: ReturnType<typeof vi.fn>
  createOffer: ReturnType<typeof vi.fn>
  setLocalDescription: ReturnType<typeof vi.fn>
  setRemoteDescription: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
}

function createMockMicAndWebRtc() {
  const tracks: MockTrack[] = []
  const peers: MockPeer[] = []
  let audioProcessCallback: ((event: AudioProcessingEvent) => void) | null = null

  const getUserMedia = vi.fn(async () => {
    const track: MockTrack = {
      enabled: true,
      readyState: 'live',
      onended: null,
      stop: vi.fn(() => {
        track.readyState = 'ended'
      })
    }
    tracks.push(track)
    return {
      getTracks: () => [track],
      getAudioTracks: () => [track]
    } as unknown as MediaStream
  })

  class FakeAudioContext {
    sampleRate = 16_000
    state = 'running'
    destination = {}
    audioWorklet = undefined
    resume = vi.fn(async () => undefined)
    close = vi.fn(async () => undefined)
    createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }))
    createGain = vi.fn(() => ({
      gain: { value: 1 },
      connect: vi.fn(),
      disconnect: vi.fn()
    }))
    createScriptProcessor = vi.fn(() => {
      const node = {
        connect: vi.fn(),
        disconnect: vi.fn(),
        set onaudioprocess(fn: ((event: AudioProcessingEvent) => void) | null) {
          audioProcessCallback = fn
        },
        get onaudioprocess() {
          return audioProcessCallback
        }
      }
      return node
    })
  }

  class FakeRTCPeerConnection {
    connectionState: RTCPeerConnectionState = 'new'
    localDescription: { type: 'offer'; sdp: string } | null = null
    remoteDescription: RTCSessionDescriptionInit | null = null
    onconnectionstatechange: (() => void) | null = null
    statsLevel = 0
    channel: MockChannel | null = null

    addTrack = vi.fn(() => ({
      getStats: vi.fn(async () => {
        const map = new Map<string, Record<string, unknown>>()
        map.set('src', {
          type: 'media-source',
          kind: 'audio',
          audioLevel: this.statsLevel
        })
        return map
      })
    }))

    createDataChannel = vi.fn((label: string) => {
      const channel: MockChannel = {
        label,
        readyState: 'open',
        onopen: null,
        onmessage: null,
        onclose: null,
        sent: [],
        send: vi.fn((data: string) => {
          channel.sent.push(data)
        }),
        close: vi.fn()
      }
      this.channel = channel
      return channel
    })

    createOffer = vi.fn(async () => ({
      type: 'offer' as const,
      sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel'
    }))

    setLocalDescription = vi.fn(async (desc: { type: 'offer'; sdp: string }) => {
      this.localDescription = desc
    })

    setRemoteDescription = vi.fn(async (desc: RTCSessionDescriptionInit) => {
      this.remoteDescription = desc
    })

    close = vi.fn()

    constructor() {
      peers.push(this as unknown as MockPeer)
    }
  }

  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia }
  })
  vi.stubGlobal('AudioContext', FakeAudioContext)
  vi.stubGlobal('RTCPeerConnection', FakeRTCPeerConnection)

  return {
    tracks,
    peers,
    getUserMedia,
    pushAudioFrame(samples: Float32Array) {
      audioProcessCallback?.({
        inputBuffer: {
          getChannelData: () => samples
        }
      } as unknown as AudioProcessingEvent)
    }
  }
}

describe('wav utilities', () => {
  it('encodes mono 16kHz PCM16 chunks into a valid RIFF/WAVE header', () => {
    const chunkA = new Int16Array([0, 16384])
    const chunkB = new Int16Array([-16384, 32767])
    const wav = encodePcm16ToWav([chunkA, chunkB], 16_000)

    expect(wav.byteLength).toBe(44 + 8)
    const view = new DataView(wav.buffer)
    expect(String.fromCharCode(wav[0]!, wav[1]!, wav[2]!, wav[3]!)).toBe('RIFF')
    expect(String.fromCharCode(wav[8]!, wav[9]!, wav[10]!, wav[11]!)).toBe('WAVE')
    expect(view.getUint16(20, true)).toBe(1) // PCM
    expect(view.getUint16(22, true)).toBe(1) // mono
    expect(view.getUint32(24, true)).toBe(16_000) // sample rate
    expect(view.getUint32(40, true)).toBe(8) // data bytes
    expect(view.getInt16(46, true)).toBe(16384)
    expect(view.getInt16(48, true)).toBe(-16384)
  })

  it('computes RMS energy accurately', () => {
    expect(computeRms(new Float32Array([]))).toBe(0)
    expect(computeRms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5, 5)
  })
})

describe('Dictation renderer state machine (WebRTC, WebSocket PCM, Batch Audio)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('handles OpenAI webrtc-sdp live streaming transcription end-to-end', async () => {
    const env = createMockMicAndWebRtc()
    const phases: DictationPhase[] = []
    const drafts: string[] = []
    const notices: string[] = []

    const transport: DictationTransport = {
      begin: vi.fn(async () => ({
        ok: true as const,
        providerId: 'openai',
        model: 'gpt-live-transcribe',
        transport: 'webrtc-sdp' as const
      })),
      connect: vi.fn(async () => ({
        transport: 'webrtc-sdp' as const,
        answerSdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111',
        providerId: 'openai',
        model: 'gpt-live-transcribe'
      })),
      end: vi.fn(async () => undefined)
    }

    const session = new Dictation(transport, 1000, {
      phase: (p) => phases.push(p),
      draft: (t) => drafts.push(t),
      speech: () => undefined,
      done: (n) => notices.push(n)
    })

    await session.start()
    const peer = env.peers[0]!
    expect(env.tracks[0]!.enabled).toBe(false)
    peer.channel!.onopen?.()
    expect(env.tracks[0]!.enabled).toBe(true)
    expect(phases).toEqual(['connecting', 'listening'])

    peer.channel!.onmessage?.({
      data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.delta',
        item_id: 'item-1',
        delta: 'Hello'
      })
    })
    expect(drafts).toEqual(['Hello'])

    session.stop()
    expect(phases).toEqual(['connecting', 'listening', 'finishing'])
    expect(env.tracks[0]!.stop).toHaveBeenCalled()

    vi.advanceTimersByTime(180)
    expect(peer.channel!.sent).toContain(JSON.stringify({ type: 'input_audio_buffer.commit' }))

    peer.channel!.onmessage?.({
      data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item-1',
        transcript: 'Hello world'
      })
    })
    expect(drafts.at(-1)).toBe('Hello world')
    expect(notices).toEqual([''])
  })

  it('handles Mistral websocket-pcm live streaming transcription end-to-end', async () => {
    const env = createMockMicAndWebRtc()
    const phases: DictationPhase[] = []
    const drafts: string[] = []
    const speech: boolean[] = []
    const notices: string[] = []

    const sentFrames: string[] = []
    const fakeWs = {
      readyState: 1,
      onopen: null as (() => void) | null,
      onmessage: null as ((ev: { data: unknown }) => void) | null,
      onerror: null as (() => void) | null,
      onclose: null as (() => void) | null,
      send: vi.fn((data: string) => {
        sentFrames.push(data)
      }),
      close: vi.fn()
    }
    vi.stubGlobal('WebSocket', { OPEN: 1 })

    const transport: DictationTransport = {
      begin: vi.fn(async () => ({
        ok: true as const,
        providerId: 'mistral',
        model: 'voxtral-mini-transcribe-realtime-3',
        transport: 'websocket-pcm' as const
      })),
      connect: vi.fn(async () => ({
        transport: 'websocket-pcm' as const,
        url: 'wss://api.mistral.ai/v1/audio/transcriptions/realtime?model=voxtral-mini-transcribe-realtime-3',
        protocols: ['rt_tok'],
        protocol: 'mistral-realtime' as const,
        sampleRate: 16_000,
        providerId: 'mistral',
        model: 'voxtral-mini-transcribe-realtime-3'
      })),
      end: vi.fn(async () => undefined)
    }

    const session = new Dictation(
      transport,
      1000,
      {
        phase: (p) => phases.push(p),
        draft: (t) => drafts.push(t),
        speech: (s) => speech.push(s),
        done: (n) => notices.push(n)
      },
      { createWebSocket: () => fakeWs as unknown as WebSocket }
    )

    await session.start()
    fakeWs.onopen?.()
    await Promise.resolve()
    await Promise.resolve()

    expect(phases).toEqual(['connecting', 'listening'])
    expect(JSON.parse(sentFrames[0]!)).toMatchObject({ type: 'session.update' })

    const loudFrame = new Float32Array(1600).fill(0.25)
    env.pushAudioFrame(loudFrame)
    expect(speech).toContain(true)
    expect(sentFrames.some((f) => JSON.parse(f).type === 'input_audio.append')).toBe(true)

    fakeWs.onmessage?.({
      data: JSON.stringify({ type: 'transcription.text.delta', text: 'Bonjour ' })
    })
    expect(drafts).toEqual(['Bonjour'])

    session.stop()
    expect(sentFrames.some((f) => JSON.parse(f).type === 'input_audio.end')).toBe(true)

    fakeWs.onmessage?.({
      data: JSON.stringify({ type: 'transcription.done', text: 'Bonjour Mistral' })
    })
    expect(drafts.at(-1)).toBe('Bonjour Mistral')
    expect(notices).toEqual([''])
  })

  it('handles batch-audio providers: meters live speech, encodes WAV on stop, and emits text', async () => {
    const env = createMockMicAndWebRtc()
    const phases: DictationPhase[] = []
    const drafts: string[] = []
    const speech: boolean[] = []
    const notices: string[] = []

    const transcribe = vi.fn(async (_id: string, args: { audio: Uint8Array; mimeType: string }) => {
      expect(args.mimeType).toBe('audio/wav')
      expect(String.fromCharCode(...args.audio.slice(0, 4))).toBe('RIFF')
      return { text: 'Fast clip transcript', providerId: 'groq', model: 'whisper-large-v3-turbo' }
    })

    const transport: DictationTransport = {
      begin: vi.fn(async () => ({
        ok: true as const,
        providerId: 'groq',
        model: 'whisper-large-v3-turbo',
        transport: 'batch-audio' as const
      })),
      transcribe,
      end: vi.fn(async () => undefined)
    }

    const session = new Dictation(transport, 1000, {
      phase: (p) => phases.push(p),
      draft: (t) => drafts.push(t),
      speech: (s) => speech.push(s),
      done: (n) => notices.push(n)
    })

    await session.start()
    expect(phases).toEqual(['connecting', 'listening'])

    env.pushAudioFrame(new Float32Array(1024).fill(0.3))
    expect(speech).toContain(true)

    session.stop()
    expect(phases).toEqual(['connecting', 'listening', 'finishing'])
    expect(env.tracks[0]!.stop).toHaveBeenCalled()

    await Promise.resolve()
    await Promise.resolve()

    expect(transcribe).toHaveBeenCalledTimes(1)
    expect(drafts).toEqual(['Fast clip transcript'])
    expect(notices).toEqual([''])
  })
})

describe('appendDictatedText & useDictation hook', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  it('appends dictated text cleanly to existing drafts with single-space separation', () => {
    expect(appendDictatedText('', 'hello', 100)).toBe('hello')
    expect(appendDictatedText('Notes:', 'hello', 100)).toBe('Notes: hello')
    expect(appendDictatedText('Notes: ', 'hello', 100)).toBe('Notes: hello')
    expect(appendDictatedText('Notes:\n', 'hello', 100)).toBe('Notes:\nhello')
    expect(appendDictatedText('abcdef', 'ghijk', 9)).toBe('abcdef gh')
  })

  it('preserves existing draft and restores focus to end of textarea when batch dictation completes', async () => {
    const env = createMockMicAndWebRtc()
    let latestState!: DictationState
    let draftValue = 'Initial draft'
    const setDraft = vi.fn((next: string) => {
      draftValue = next
    })

    const transport: DictationTransport = {
      begin: vi.fn(async () => ({
        ok: true as const,
        providerId: 'groq',
        model: 'whisper-large-v3-turbo',
        transport: 'batch-audio' as const
      })),
      transcribe: vi.fn(async () => ({
        text: 'dictated words',
        providerId: 'groq',
        model: 'whisper-large-v3-turbo'
      })),
      end: vi.fn(async () => undefined)
    }

    function Harness() {
      const fieldRef = useRef<HTMLTextAreaElement | null>(null)
      latestState = useDictation({
        enabled: true,
        scope: 'session-1',
        draft: draftValue,
        setDraft,
        field: fieldRef,
        transport
      })
      return <textarea ref={fieldRef} defaultValue={draftValue} />
    }

    act(() => {
      root.render(<Harness />)
    })

    await act(async () => {
      latestState.toggle()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(latestState.phase).toBe('listening')

    await act(async () => {
      env.pushAudioFrame(new Float32Array(512).fill(0.2))
      latestState.toggle()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(latestState.phase).toBe('idle')
    expect(setDraft).toHaveBeenLastCalledWith('Initial draft dictated words')
  })

  it('auto-scrolls the composer textarea to the bottom as live dictated deltas append new lines and on completion', async () => {
    const env = createMockMicAndWebRtc()
    let latestState!: DictationState
    let fieldEl: HTMLTextAreaElement | null = null
    let mockScrollHeight = 120

    const transport: DictationTransport = {
      begin: vi.fn(async () => ({
        ok: true as const,
        providerId: 'openai',
        model: 'gpt-live-transcribe',
        transport: 'webrtc-sdp' as const
      })),
      connect: vi.fn(async () => ({
        transport: 'webrtc-sdp' as const,
        answerSdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111',
        providerId: 'openai',
        model: 'gpt-live-transcribe'
      })),
      end: vi.fn(async () => undefined)
    }

    function Harness() {
      const fieldRef = useRef<HTMLTextAreaElement | null>(null)
      const [draft, setDraft] = useState('Existing text')
      latestState = useDictation({
        enabled: true,
        scope: 'session-scroll',
        draft,
        setDraft,
        field: fieldRef,
        transport
      })
      return (
        <textarea
          ref={(el) => {
            fieldRef.current = el
            fieldEl = el
            if (el) {
              Object.defineProperty(el, 'scrollHeight', {
                configurable: true,
                get: () => mockScrollHeight
              })
            }
          }}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      )
    }

    act(() => {
      root.render(<Harness />)
    })

    expect(fieldEl).not.toBeNull()
    fieldEl!.scrollTop = 0

    await act(async () => {
      latestState.toggle()
      await Promise.resolve()
      await Promise.resolve()
    })

    const peer = env.peers[0]!
    act(() => {
      peer.channel!.onopen?.()
    })
    expect(latestState.phase).toBe('listening')

    // First long delta pushes textarea past max-height.
    mockScrollHeight = 280
    act(() => {
      peer.channel!.onmessage?.({
        data: JSON.stringify({
          type: 'conversation.item.input_audio_transcription.delta',
          item_id: 'item-1',
          delta: 'line one\nline two\nline three'
        })
      })
    })
    expect(fieldEl!.scrollTop).toBe(280)

    // Subsequent delta grows scrollHeight further and keeps scroll pinned to the end.
    mockScrollHeight = 420
    act(() => {
      peer.channel!.onmessage?.({
        data: JSON.stringify({
          type: 'conversation.item.input_audio_transcription.delta',
          item_id: 'item-1',
          delta: '\nline four\nline five'
        })
      })
    })
    expect(fieldEl!.scrollTop).toBe(420)

    // Completing dictation keeps scroll pinned to the final scrollHeight.
    act(() => {
      latestState.stop()
    })
    mockScrollHeight = 460
    act(() => {
      peer.channel!.onmessage?.({
        data: JSON.stringify({
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'item-1',
          transcript: 'line one\nline two\nline three\nline four\nline five\nline six'
        })
      })
    })
    expect(latestState.phase).toBe('idle')
    expect(fieldEl!.scrollTop).toBe(460)
  })

  it('scrolls the composer textarea to the bottom when batch dictation finishes with overflow text', async () => {
    const env = createMockMicAndWebRtc()
    let latestState!: DictationState
    let fieldEl: HTMLTextAreaElement | null = null
    let mockScrollHeight = 80

    const transport: DictationTransport = {
      begin: vi.fn(async () => ({
        ok: true as const,
        providerId: 'groq',
        model: 'whisper-large-v3-turbo',
        transport: 'batch-audio' as const
      })),
      transcribe: vi.fn(async () => {
        mockScrollHeight = 360
        return {
          text: 'A very long dictated paragraph that overflows the composer',
          providerId: 'groq',
          model: 'whisper-large-v3-turbo'
        }
      }),
      end: vi.fn(async () => undefined)
    }

    function Harness() {
      const fieldRef = useRef<HTMLTextAreaElement | null>(null)
      const [draft, setDraft] = useState('')
      latestState = useDictation({
        enabled: true,
        scope: 'session-batch-scroll',
        draft,
        setDraft,
        field: fieldRef,
        transport
      })
      return (
        <textarea
          ref={(el) => {
            fieldRef.current = el
            fieldEl = el
            if (el) {
              Object.defineProperty(el, 'scrollHeight', {
                configurable: true,
                get: () => mockScrollHeight
              })
            }
          }}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      )
    }

    act(() => {
      root.render(<Harness />)
    })

    await act(async () => {
      latestState.toggle()
      await Promise.resolve()
      await Promise.resolve()
    })

    fieldEl!.scrollTop = 0

    await act(async () => {
      env.pushAudioFrame(new Float32Array(512).fill(0.2))
      latestState.toggle()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(latestState.phase).toBe('idle')
    expect(fieldEl!.scrollTop).toBe(360)
  })
})
