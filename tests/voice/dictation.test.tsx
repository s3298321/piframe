// @vitest-environment jsdom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  Dictation,
  type DictationPhase,
  type DictationTransport
} from '../../src/renderer/voice/dictation'
import {
  appendDictatedText,
  useDictation,
  type DictationState
} from '../../src/renderer/voice/useDictation'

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

function createMockWebRtcEnv() {
  const tracks: MockTrack[] = []
  const peers: MockPeer[] = []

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
        close: vi.fn(() => {
          channel.readyState = 'closed'
        })
      }
      this.channel = channel
      return channel
    })

    createOffer = vi.fn(async () => ({
      type: 'offer' as const,
      sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
    }))

    setLocalDescription = vi.fn(async (desc: { type: 'offer'; sdp: string }) => {
      this.localDescription = desc
    })

    setRemoteDescription = vi.fn(async (desc: RTCSessionDescriptionInit) => {
      this.remoteDescription = desc
    })

    close = vi.fn(() => {
      this.connectionState = 'closed'
    })

    constructor() {
      peers.push(this)
    }
  }

  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia }
  })
  vi.stubGlobal('RTCPeerConnection', FakeRTCPeerConnection)

  return { tracks, peers, getUserMedia }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('Dictation state machine', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('connects muted, enables track on open, polls audio level, commits after 180ms, and closes on completed', async () => {
    const env = createMockWebRtcEnv()
    const endedListeners = new Set<(id?: string) => void>()
    const transport: DictationTransport = {
      begin: vi.fn(async () => ({ ok: true })),
      connect: vi.fn(async () => ({ answerSdp: 'v=0\r\nanswer\r\n' })),
      end: vi.fn(async () => undefined),
      onEnded: vi.fn((listener) => {
        endedListeners.add(listener)
        return () => endedListeners.delete(listener)
      })
    }

    const phases: DictationPhase[] = []
    const drafts: string[] = []
    const speechStates: boolean[] = []
    const notices: string[] = []

    const dictation = new Dictation(transport, 500, {
      phase: (p) => phases.push(p),
      draft: (d) => drafts.push(d),
      speech: (s) => speechStates.push(s),
      done: (n) => notices.push(n)
    })

    await dictation.start()

    expect(phases).toEqual(['connecting'])
    expect(transport.begin).toHaveBeenCalledWith(dictation.id)
    expect(env.getUserMedia).toHaveBeenCalledWith({ audio: true })
    expect(env.tracks[0]?.enabled).toBe(false)
    expect(transport.connect).toHaveBeenCalledWith(
      dictation.id,
      expect.stringContaining('m=audio')
    )
    expect(env.peers[0]?.remoteDescription?.sdp).toBe('v=0\r\nanswer\r\n')

    const peer = env.peers[0]!
    const channel = peer.channel!
    expect(channel.label).toBe('oai-events')

    channel.onopen?.()
    expect(phases).toEqual(['connecting', 'listening'])
    expect(env.tracks[0]?.enabled).toBe(true)

    peer.statsLevel = 0.08
    await vi.advanceTimersByTimeAsync(180)
    expect(speechStates).toEqual([true])

    peer.statsLevel = 0.01
    await vi.advanceTimersByTimeAsync(180)
    expect(speechStates).toEqual([true, false])

    channel.onmessage?.({
      data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.delta',
        item_id: 'item-1',
        delta: 'Hello'
      })
    })
    channel.onmessage?.({
      data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.delta',
        item_id: 'item-1',
        delta: ' world'
      })
    })
    expect(drafts).toEqual(['Hello', 'Hello world'])

    dictation.stop()
    expect(phases).toEqual(['connecting', 'listening', 'finishing'])
    expect(env.tracks[0]?.stop).toHaveBeenCalledTimes(1)
    expect(transport.end).toHaveBeenCalledWith(dictation.id)
    expect(channel.sent).toEqual([])

    await vi.advanceTimersByTimeAsync(180)
    expect(channel.sent).toEqual([JSON.stringify({ type: 'input_audio_buffer.commit' })])

    channel.onmessage?.({
      data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item-1',
        transcript: 'Hello world.'
      })
    })

    expect(drafts.at(-1)).toBe('Hello world.')
    expect(notices).toEqual([''])
    expect(dictation.active).toBe(false)
    expect(peer.close).toHaveBeenCalledTimes(1)
  })

  it('closes with timeout notice when finalization does not arrive within 3000ms', async () => {
    const env = createMockWebRtcEnv()
    const transport: DictationTransport = {
      begin: vi.fn(async () => ({ ok: true })),
      connect: vi.fn(async () => ({ answerSdp: 'v=0\r\nanswer\r\n' })),
      end: vi.fn(async () => undefined)
    }
    const notices: string[] = []
    const dictation = new Dictation(transport, 500, {
      phase: () => {},
      draft: () => {},
      speech: () => {},
      done: (n) => notices.push(n)
    })

    await dictation.start()
    env.peers[0]!.channel!.onopen?.()
    dictation.stop()

    await vi.advanceTimersByTimeAsync(3000)
    expect(notices).toEqual(['Final text was delayed. You can edit your draft.'])
    expect(dictation.active).toBe(false)
  })

  it('closes with timeout notice if DataChannel never opens within 30s', async () => {
    createMockWebRtcEnv()
    const transport: DictationTransport = {
      begin: vi.fn(async () => ({ ok: true })),
      connect: vi.fn(async () => ({ answerSdp: 'v=0\r\nanswer\r\n' })),
      end: vi.fn(async () => undefined)
    }
    const notices: string[] = []
    const dictation = new Dictation(transport, 500, {
      phase: () => {},
      draft: () => {},
      speech: () => {},
      done: (n) => notices.push(n)
    })

    await dictation.start()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(notices).toEqual(['The microphone connection timed out. Try again.'])
    expect(dictation.active).toBe(false)
  })

  it('stops immediately without commit if stop() is called while connecting', async () => {
    const env = createMockWebRtcEnv()
    const transport: DictationTransport = {
      begin: vi.fn(async () => ({ ok: true })),
      connect: vi.fn(async () => ({ answerSdp: 'v=0\r\nanswer\r\n' })),
      end: vi.fn(async () => undefined)
    }
    const notices: string[] = []
    const dictation = new Dictation(transport, 500, {
      phase: () => {},
      draft: () => {},
      speech: () => {},
      done: (n) => notices.push(n)
    })

    await dictation.start()
    dictation.stop()

    expect(notices).toEqual([''])
    expect(env.peers[0]?.channel?.sent).toEqual([])
    expect(transport.end).toHaveBeenCalledWith(dictation.id)
  })

  it('clamps multi-fragment transcript to limit and auto-stops', async () => {
    const env = createMockWebRtcEnv()
    const transport: DictationTransport = {
      begin: vi.fn(async () => ({ ok: true })),
      connect: vi.fn(async () => ({ answerSdp: 'v=0\r\nanswer\r\n' })),
      end: vi.fn(async () => undefined)
    }
    const phases: DictationPhase[] = []
    const drafts: string[] = []
    const dictation = new Dictation(transport, 10, {
      phase: (p) => phases.push(p),
      draft: (d) => drafts.push(d),
      speech: () => {},
      done: () => {}
    })

    await dictation.start()
    const channel = env.peers[0]!.channel!
    channel.onopen?.()
    channel.onmessage?.({
      data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.delta',
        item_id: 'i1',
        delta: '123456'
      })
    })
    channel.onmessage?.({
      data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.delta',
        item_id: 'i2',
        delta: '789012'
      })
    })

    expect(drafts).toEqual(['123456', '123456 789'])
    expect(phases.at(-1)).toBe('finishing')
  })

  it('strips Electron IPC invoke prefix from user-facing error notices', async () => {
    createMockWebRtcEnv()
    const transport: DictationTransport = {
      begin: vi.fn(async () => {
        throw new Error(
          "Error invoking remote method 'dictation:begin': Error: Add an OpenAI API key in Settings to dictate."
        )
      }),
      connect: vi.fn(async () => ({ answerSdp: 'v=0\r\nanswer\r\n' })),
      end: vi.fn(async () => undefined)
    }
    const notices: string[] = []
    const dictation = new Dictation(transport, 500, {
      phase: () => {},
      draft: () => {},
      speech: () => {},
      done: (n) => notices.push(n)
    })

    await dictation.start()
    expect(notices).toEqual(['Add an OpenAI API key in Settings to dictate.'])
  })
})

describe('useDictation hook and draft append behavior', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.unstubAllGlobals()
  })

  it('appendDictatedText preserves existing draft with clean spacing and clamping', () => {
    expect(appendDictatedText('', 'hello world', 100)).toBe('hello world')
    expect(appendDictatedText('Existing', 'dictated', 100)).toBe('Existing dictated')
    expect(appendDictatedText('Existing ', 'dictated', 100)).toBe('Existing dictated')
    expect(appendDictatedText('Line 1\n', 'Line 2', 100)).toBe('Line 1\nLine 2')
    expect(appendDictatedText('Existing', '', 100)).toBe('Existing')
    expect(appendDictatedText('Hello', 'wonderful world', 12)).toBe('Hello wonder')
  })

  it('appends to existing draft, restores focus with caret at end, and cancels on scope change', async () => {
    const env = createMockWebRtcEnv()
    const transport: DictationTransport = {
      begin: vi.fn(async () => ({ ok: true })),
      connect: vi.fn(async () => ({ answerSdp: 'v=0\r\nanswer\r\n' })),
      end: vi.fn(async () => undefined)
    }

    let currentDraft = 'Check this:'
    const setDraft = vi.fn((next: string) => {
      currentDraft = next
    })
    let latest: DictationState | null = null

    function Harness({ scope, enabled, draft }: { scope: string | null; enabled: boolean; draft: string }) {
      const ref = useRef<HTMLTextAreaElement | null>(null)
      latest = useDictation({
        enabled,
        scope,
        draft,
        setDraft,
        field: ref,
        limit: 200,
        transport
      })
      return <textarea ref={ref} value={draft} readOnly />
    }

    const rerender = (scope: string | null, enabled = true): void => {
      act(() => {
        root.render(<Harness scope={scope} enabled={enabled} draft={currentDraft} />)
      })
    }

    rerender('tab-1', true)

    await act(async () => {
      latest!.start()
      await flushMicrotasks()
    })

    const channel = env.peers[0]!.channel!
    act(() => {
      channel.onopen?.()
    })
    expect(latest!.phase).toBe('listening')
    expect(latest!.locked()).toBe(true)

    act(() => {
      channel.onmessage?.({
        data: JSON.stringify({
          type: 'conversation.item.input_audio_transcription.delta',
          item_id: 'u-1',
          delta: 'summarize notes'
        })
      })
    })
    expect(currentDraft).toBe('Check this: summarize notes')
    rerender('tab-1', true)

    act(() => {
      latest!.stop()
      channel.onmessage?.({
        data: JSON.stringify({
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'u-1',
          transcript: 'summarize notes.'
        })
      })
    })

    rerender('tab-1', true)
    const textarea = container.querySelector('textarea')
    expect(currentDraft).toBe('Check this: summarize notes.')
    expect(latest!.phase).toBe('idle')
    expect(document.activeElement).toBe(textarea)
    expect(textarea?.selectionStart).toBe(currentDraft.length)

    // Start a second session and verify changing scope cancels cleanly.
    await act(async () => {
      latest!.toggle()
      await flushMicrotasks()
    })
    expect(latest!.locked()).toBe(true)

    rerender('tab-2', true)
    expect(latest!.phase).toBe('idle')
    expect(latest!.locked()).toBe(false)
    expect(env.peers[1]?.close).toHaveBeenCalledTimes(1)
  })
})
