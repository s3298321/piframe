// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PiChatMessage,
  PiSessionSummary,
  PiStreamEvent,
  VoiceConnectResult,
  VoiceDelegationResult,
  VoiceTurnCommit
} from '../../src/shared/types'
import {
  OpenAiWebRtcTransport,
  type VoiceAudioLevels,
  type VoiceTransportClient,
  type VoiceTransportEvent
} from '../../src/renderer/voice/transport'
import {
  useVoiceSession,
  type VoiceSessionState
} from '../../src/renderer/voice/useVoiceSession'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const FORBIDDEN_LEGACY_EVENTS = new Set([
  'response.create',
  'conversation.item.create',
  'conversation.item.truncate',
  'output_audio_buffer.clear',
  'response.cancel'
])

function assertNoLegacyEventsSent(sent: Array<Record<string, unknown>>): void {
  for (const payload of sent) {
    expect(FORBIDDEN_LEGACY_EVENTS.has(String(payload.type))).toBe(false)
    expect(typeof payload.event_id).toBe('string')
    expect(String(payload.event_id).length).toBeGreaterThan(0)
  }
}

interface MockChannel {
  label: string
  readyState: RTCDataChannelState
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: (() => void) | null
  sent: Array<Record<string, unknown>>
  send: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
}

interface MockAnalyser {
  fftSize: number
  smoothingTimeConstant: number
  sampleValue: number
  connect: ReturnType<typeof vi.fn>
  getFloatTimeDomainData: ReturnType<typeof vi.fn>
}

interface MockAudioContext {
  state: AudioContextState
  destination: { kind: 'destination' }
  analysers: MockAnalyser[]
  sources: Array<{
    stream: MediaStream
    connect: ReturnType<typeof vi.fn>
    disconnect: ReturnType<typeof vi.fn>
  }>
  createMediaStreamSource: ReturnType<typeof vi.fn>
  createAnalyser: ReturnType<typeof vi.fn>
  resume: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
}

interface MockPeer {
  connectionState: RTCPeerConnectionState
  iceGatheringState: RTCIceGatheringState
  localDescription: { type: 'offer'; sdp: string } | null
  remoteDescription: RTCSessionDescriptionInit | null
  ontrack: ((event: { streams: MediaStream[]; track: MediaStreamTrack }) => void) | null
  onconnectionstatechange: (() => void) | null
  onicegatheringstatechange: (() => void) | null
  channel: MockChannel | null
  setRemoteDescription: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
  completeIceGathering: (sdpWithCandidates?: string) => void
}

function setupWebRtcAndAudioMocks(options?: {
  initialIceGatheringState?: RTCIceGatheringState
  initialChannelReadyState?: RTCDataChannelState
}) {
  const initialIceState = options?.initialIceGatheringState ?? 'complete'
  const initialChannelState = options?.initialChannelReadyState ?? 'open'

  const localTracks: Array<{
    enabled: boolean
    readyState: MediaStreamTrackState
    onended: (() => void) | null
    stop: ReturnType<typeof vi.fn>
  }> = []
  const peers: MockPeer[] = []
  const audioContexts: MockAudioContext[] = []

  const getUserMedia = vi.fn(async () => {
    const track = {
      enabled: true,
      readyState: 'live' as MediaStreamTrackState,
      onended: null as (() => void) | null,
      stop: vi.fn()
    }
    localTracks.push(track)
    return {
      getTracks: () => [track],
      getAudioTracks: () => [track]
    } as unknown as MediaStream
  })

  class FakeAudioContext implements MockAudioContext {
    state: AudioContextState = 'running'
    destination = { kind: 'destination' as const }
    analysers: MockAnalyser[] = []
    sources: Array<{
      stream: MediaStream
      connect: ReturnType<typeof vi.fn>
      disconnect: ReturnType<typeof vi.fn>
    }> = []

    createMediaStreamSource = vi.fn((stream: MediaStream) => {
      const node = {
        stream,
        connect: vi.fn(),
        disconnect: vi.fn()
      }
      this.sources.push(node)
      return node
    })

    createAnalyser = vi.fn(() => {
      const analyser: MockAnalyser = {
        fftSize: 2048,
        smoothingTimeConstant: 0.8,
        sampleValue: 0,
        connect: vi.fn(),
        getFloatTimeDomainData: vi.fn((buf: Float32Array) => {
          buf.fill(analyser.sampleValue)
        })
      }
      this.analysers.push(analyser)
      return analyser
    })

    resume = vi.fn(async () => {
      this.state = 'running'
    })

    close = vi.fn(async () => {
      this.state = 'closed'
    })

    constructor() {
      audioContexts.push(this)
    }
  }

  class FakeRTCPeerConnection implements MockPeer {
    connectionState: RTCPeerConnectionState = 'new'
    iceGatheringState: RTCIceGatheringState = initialIceState
    localDescription: { type: 'offer'; sdp: string } | null = null
    remoteDescription: RTCSessionDescriptionInit | null = null
    ontrack: ((event: { streams: MediaStream[]; track: MediaStreamTrack }) => void) | null = null
    onconnectionstatechange: (() => void) | null = null
    onicegatheringstatechange: (() => void) | null = null
    channel: MockChannel | null = null

    addTrack = vi.fn()
    createDataChannel = vi.fn((label: string) => {
      const channel: MockChannel = {
        label,
        readyState: initialChannelState,
        onopen: null,
        onmessage: null,
        onclose: null,
        sent: [],
        send: vi.fn((raw: string) => {
          channel.sent.push(JSON.parse(raw) as Record<string, unknown>)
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

    completeIceGathering = (sdpWithCandidates?: string): void => {
      if (sdpWithCandidates && this.localDescription) {
        this.localDescription = { type: 'offer', sdp: sdpWithCandidates }
      }
      this.iceGatheringState = 'complete'
      this.onicegatheringstatechange?.()
    }

    constructor() {
      peers.push(this)
    }
  }

  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia }
  })
  vi.stubGlobal('RTCPeerConnection', FakeRTCPeerConnection)
  vi.stubGlobal('AudioContext', FakeAudioContext)

  return { localTracks, peers, audioContexts, getUserMedia }
}

describe('OpenAiWebRtcTransport (OpenAI Live API)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('waits for ICE gathering completion before calling exchangeSdp', async () => {
    const env = setupWebRtcAndAudioMocks({ initialIceGatheringState: 'gathering' })
    const exchangeSdp = vi.fn(async (_offerSdp: string) => 'v=0\r\nanswer\r\n')
    const transport = new OpenAiWebRtcTransport({ exchangeSdp })

    const connectPromise = transport.connect()
    // Flush microtasks through getUserMedia -> createOffer -> setLocalDescription.
    for (let i = 0; i < 6; i++) await Promise.resolve()

    expect(env.peers).toHaveLength(1)
    expect(exchangeSdp).not.toHaveBeenCalled()

    const gatheredSdp = 'v=0\r\na=candidate:1 1 udp 2122260223 192.168.1.2 54321 typ host\r\n'
    env.peers[0]!.completeIceGathering(gatheredSdp)
    await connectPromise

    expect(exchangeSdp).toHaveBeenCalledTimes(1)
    expect(exchangeSdp).toHaveBeenCalledWith(gatheredSdp)

    const channel = env.peers[0]!.channel!
    channel.readyState = 'closed'
    await transport.close()
  })

  it('falls back to current localDescription SDP when ICE gathering times out', async () => {
    vi.useFakeTimers()
    setupWebRtcAndAudioMocks({ initialIceGatheringState: 'gathering' })
    const exchangeSdp = vi.fn(async (_offerSdp: string) => 'v=0\r\nanswer\r\n')
    const transport = new OpenAiWebRtcTransport({
      exchangeSdp,
      iceGatheringTimeoutMs: 500
    })

    const connectPromise = transport.connect()
    await vi.advanceTimersByTimeAsync(100)
    expect(exchangeSdp).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(500)
    await connectPromise

    expect(exchangeSdp).toHaveBeenCalledTimes(1)
    expect(exchangeSdp.mock.calls[0]?.[0]).toContain('v=0')

    const closePromise = transport.close()
    await vi.advanceTimersByTimeAsync(2_000)
    await closePromise
  })

  it('keeps mic disabled on channel.onopen until session.started, preserves AEC3, handles Live events, mute/unmute, chunking, and graceful session.close', async () => {
    const env = setupWebRtcAndAudioMocks()
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})

    const events: VoiceTransportEvent[] = []
    const exchangeSdp = vi.fn(async (_offerSdp: string) => 'v=0\r\nanswer\r\n')
    const transport = new OpenAiWebRtcTransport({ exchangeSdp })
    transport.onEvent((event) => events.push(event))

    await transport.connect()

    expect(env.getUserMedia).toHaveBeenCalledWith({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1
      }
    })
    expect(env.localTracks[0]?.enabled).toBe(false)

    const peer = env.peers[0]!
    const channel = peer.channel!
    const ctx = env.audioContexts[0]!
    expect(channel.label).toBe('oai-events')
    expect(ctx.analysers).toHaveLength(1)
    expect(ctx.analysers[0]?.fftSize).toBe(256)
    expect(ctx.analysers[0]?.smoothingTimeConstant).toBe(0.7)
    // Analyser must never connect to destination (preserves Chromium AEC3).
    expect(ctx.analysers[0]?.connect).not.toHaveBeenCalled()

    const remoteTrack = { stop: vi.fn() } as unknown as MediaStreamTrack
    const remoteStream = { getTracks: () => [remoteTrack] } as unknown as MediaStream
    peer.ontrack?.({ streams: [remoteStream], track: remoteTrack })

    const audioEl = document.querySelector('audio')
    expect(audioEl).not.toBeNull()
    expect(audioEl?.autoplay).toBe(true)
    expect(audioEl?.muted).toBe(false)
    expect(audioEl?.srcObject).toBe(remoteStream)
    expect(ctx.analysers).toHaveLength(2)
    expect(ctx.analysers[1]?.connect).not.toHaveBeenCalled()

    // channel.onopen MUST NOT enable mic or emit connected.
    channel.onopen?.()
    expect(transport.connected).toBe(false)
    expect(env.localTracks[0]?.enabled).toBe(false)
    expect(events).toHaveLength(0)

    const emitServer = (payload: Record<string, unknown>) => {
      channel.onmessage?.({ data: JSON.stringify(payload) })
    }

    // Only session.started enables mic and emits connected.
    emitServer({ type: 'session.started', event_id: 'srv-start-1' })
    expect(transport.connected).toBe(true)
    expect(env.localTracks[0]?.enabled).toBe(true)
    expect(events).toEqual([{ type: 'connected' }])

    // Dual AnalyserNode metering works while connected.
    ctx.analysers[0]!.sampleValue = 0.2
    ctx.analysers[1]!.sampleValue = 0.1
    const levels = transport.getLevels()
    expect(levels.input).toBeGreaterThan(0)
    expect(levels.output).toBeGreaterThan(0)

    // Mute / unmute toggles track AND sends Live input audio mute/unmute events.
    transport.setMuted(true)
    expect(env.localTracks[0]?.enabled).toBe(false)
    expect(transport.getLevels().input).toBe(0)
    expect(channel.sent.at(-1)).toMatchObject({
      type: 'session.input_audio.mute',
      event_id: expect.any(String)
    })

    transport.setMuted(false)
    expect(env.localTracks[0]?.enabled).toBe(true)
    expect(channel.sent.at(-1)).toMatchObject({
      type: 'session.input_audio.unmute',
      event_id: expect.any(String)
    })

    // Transcript deltas deduplicate by event_id and pass startMs/endMs through cleanly.
    emitServer({
      type: 'session.input_transcript.delta',
      event_id: 'in-1',
      delta: 'Check my ',
      start_ms: 100,
      end_ms: 400
    })
    emitServer({
      type: 'session.input_transcript.delta',
      event_id: 'in-1',
      delta: 'Check my ',
      start_ms: 100,
      end_ms: 400
    })
    emitServer({
      type: 'session.output_transcript.delta',
      event_id: 'out-1',
      delta: 'Checking now.',
      start_ms: 500,
      end_ms: 900
    })
    emitServer({
      type: 'session.delegation.created',
      event_id: 'del-evt-1',
      offset_ms: 950,
      delegation: { id: 'del-1', type: 'delegation', target: 'client' }
    })
    emitServer({
      type: 'session.usage.updated',
      event_id: 'usage-1',
      usage: { seconds: 12.5 }
    })
    // Benign acks must be ignored cleanly without emitting errors or unknown events.
    emitServer({ type: 'session.updated', event_id: 'ack-1' })
    emitServer({ type: 'session.thinking.appended', event_id: 'ack-2' })
    emitServer({ type: 'session.commentary.appended', event_id: 'ack-3' })
    emitServer({ type: 'session.instructions.appended', event_id: 'ack-4' })
    emitServer({ type: 'session.input_audio.muted', event_id: 'ack-5' })
    emitServer({ type: 'session.input_audio.unmuted', event_id: 'ack-6' })

    // Client -> server thinking / commentary (chunked >1500 chars) / instructions.
    transport.sendThinking('del-1', 'Working '.repeat(300))
    const thinkingEvent = channel.sent.at(-1)!
    expect(thinkingEvent).toMatchObject({
      type: 'session.thinking.append',
      delegation_id: 'del-1',
      event_id: expect.any(String)
    })
    expect(String(thinkingEvent.content).length).toBeLessThanOrEqual(1500)

    const longCommentary = `${'Sentence one about your project notes. '.repeat(60)}`
    const beforeCommentaryCount = channel.sent.length
    transport.sendCommentary('del-1', longCommentary)
    const commentaryEvents = channel.sent.slice(beforeCommentaryCount)
    expect(commentaryEvents.length).toBeGreaterThanOrEqual(2)
    for (const evt of commentaryEvents) {
      expect(evt).toMatchObject({
        type: 'session.commentary.append',
        delegation_id: 'del-1',
        event_id: expect.any(String)
      })
      expect(String(evt.content).length).toBeLessThanOrEqual(1500)
    }

    transport.sendInstructions(null, 'Keep answers concise.')
    expect(channel.sent.at(-1)).toMatchObject({
      type: 'session.instructions.append',
      delegation_id: null,
      content: 'Keep answers concise.',
      event_id: expect.any(String)
    })

    // Graceful close sends session.close and waits for session.closed before tearing down.
    const closePromise = transport.close('done')
    expect(channel.sent.at(-1)).toMatchObject({
      type: 'session.close',
      event_id: expect.any(String)
    })
    expect(peer.close).not.toHaveBeenCalled()

    emitServer({ type: 'session.closed', event_id: 'srv-close-1', reason: 'client_requested' })
    await closePromise

    expect(transport.connected).toBe(false)
    expect(document.querySelector('audio')).toBeNull()
    expect(ctx.close).toHaveBeenCalledTimes(1)
    expect(peer.close).toHaveBeenCalledTimes(1)
    expect(env.localTracks[0]?.stop).toHaveBeenCalledTimes(1)
    expect(remoteTrack.stop).toHaveBeenCalledTimes(1)

    expect(events).toEqual([
      { type: 'connected' },
      { type: 'input_transcript_delta', eventId: 'in-1', delta: 'Check my ', startMs: 100, endMs: 400 },
      { type: 'output_transcript_delta', eventId: 'out-1', delta: 'Checking now.', startMs: 500, endMs: 900 },
      { type: 'delegation_created', delegationId: 'del-1', offsetMs: 950 },
      { type: 'usage_updated', seconds: 12.5 },
      { type: 'disconnected', reason: 'done' }
    ])

    assertNoLegacyEventsSent(channel.sent)

    playSpy.mockRestore()
    pauseSpy.mockRestore()
  })

  it('tears down after close timeout if session.closed never arrives', async () => {
    vi.useFakeTimers()
    const env = setupWebRtcAndAudioMocks()
    const exchangeSdp = vi.fn(async (_offerSdp: string) => 'v=0\r\nanswer\r\n')
    const transport = new OpenAiWebRtcTransport({ exchangeSdp, closeTimeoutMs: 500 })

    await transport.connect()
    const peer = env.peers[0]!
    const channel = peer.channel!
    channel.onmessage?.({ data: JSON.stringify({ type: 'session.started', event_id: 's1' }) })

    const closePromise = transport.close()
    expect(channel.sent.at(-1)).toMatchObject({ type: 'session.close' })
    expect(peer.close).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(500)
    await closePromise

    expect(peer.close).toHaveBeenCalledTimes(1)
    expect(channel.close).toHaveBeenCalledTimes(1)
    assertNoLegacyEventsSent(channel.sent)
  })

  it('applies late answer SDP and sends session.close when close() is called mid-creation', async () => {
    const env = setupWebRtcAndAudioMocks({ initialChannelReadyState: 'connecting' })
    let resolveAnswer!: (sdp: string) => void
    const exchangeSdp = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveAnswer = resolve
        })
    )
    const transport = new OpenAiWebRtcTransport({ exchangeSdp, closeTimeoutMs: 1_000 })

    const connectPromise = transport.connect()
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(exchangeSdp).toHaveBeenCalledTimes(1)

    // Close requested while POST /v1/live/sessions is still in flight.
    const closePromise = transport.close('cancelled')
    const peer = env.peers[0]!
    const channel = peer.channel!

    // Answer arrives before teardown finishes -> setRemoteDescription still runs, then session.close.
    resolveAnswer('v=0\r\nanswer-late\r\n')
    for (let i = 0; i < 6; i++) await Promise.resolve()

    expect(peer.setRemoteDescription).toHaveBeenCalledWith({
      type: 'answer',
      sdp: 'v=0\r\nanswer-late\r\n'
    })

    channel.readyState = 'open'
    channel.onopen?.()
    expect(channel.sent.at(-1)).toMatchObject({
      type: 'session.close',
      event_id: expect.any(String)
    })

    channel.onmessage?.({
      data: JSON.stringify({ type: 'session.closed', event_id: 'late-close', reason: 'client_requested' })
    })

    await Promise.all([connectPromise, closePromise])
    expect(peer.close).toHaveBeenCalledTimes(1)
    assertNoLegacyEventsSent(channel.sent)
  })

  it('waits for channel.onopen -> session.close -> session.closed when close() is called after setRemoteDescription while channel is still connecting', async () => {
    const env = setupWebRtcAndAudioMocks({ initialChannelReadyState: 'connecting' })
    const exchangeSdp = vi.fn(async (_offerSdp: string) => 'v=0\r\nanswer\r\n')
    const transport = new OpenAiWebRtcTransport({ exchangeSdp, closeTimeoutMs: 1_000 })

    await transport.connect()
    const peer = env.peers[0]!
    const channel = peer.channel!
    expect(peer.setRemoteDescription).toHaveBeenCalledTimes(1)
    expect(channel.readyState).toBe('connecting')

    // Close during DTLS/SCTP handshake after setRemoteDescription has already resolved.
    const closePromise = transport.close('cancelled-handshake')
    expect(peer.close).not.toHaveBeenCalled()

    channel.readyState = 'open'
    channel.onopen?.()
    expect(channel.sent).toEqual([
      expect.objectContaining({
        type: 'session.close',
        event_id: expect.any(String)
      })
    ])

    channel.onmessage?.({
      data: JSON.stringify({ type: 'session.closed', event_id: 'hs-close', reason: 'client_requested' })
    })
    await closePromise

    expect(peer.close).toHaveBeenCalledTimes(1)
    assertNoLegacyEventsSent(channel.sent)
  })

  it('does not send premature or duplicate session.input_audio.mute when setMuted(true) is called before session.started', async () => {
    const env = setupWebRtcAndAudioMocks({ initialChannelReadyState: 'open' })
    const exchangeSdp = vi.fn(async (_offerSdp: string) => 'v=0\r\nanswer\r\n')
    const transport = new OpenAiWebRtcTransport({ exchangeSdp })

    await transport.connect()
    const channel = env.peers[0]!.channel!
    channel.onopen?.()

    // Mute before session.started -> must NOT send yet.
    transport.setMuted(true)
    expect(channel.sent).toHaveLength(0)

    // Once session.started arrives -> keeps mic disabled and sends exactly one mute event.
    channel.onmessage?.({ data: JSON.stringify({ type: 'session.started', event_id: 'start-muted' }) })
    expect(env.localTracks[0]?.enabled).toBe(false)
    expect(channel.sent.filter((e) => e.type === 'session.input_audio.mute')).toHaveLength(1)

    const closePromise = transport.close()
    channel.onmessage?.({ data: JSON.stringify({ type: 'session.closed', event_id: 'close-muted' }) })
    await closePromise
    assertNoLegacyEventsSent(channel.sent)
  })
})

class FakeVoiceTransport implements VoiceTransportClient {
  connected = false
  muted = false
  levels: VoiceAudioLevels = { input: 0, output: 0 }
  thinkingSent: Array<{ delegationId: string | null; content: string }> = []
  commentarySent: Array<{ delegationId: string | null; content: string }> = []
  instructionsSent: Array<{ delegationId: string | null; content: string }> = []
  closed = false
  private readonly listeners = new Set<(event: VoiceTransportEvent) => void>()
  private readonly exchangeSdp: (offerSdp: string) => Promise<string>

  constructor(exchangeSdp: (offerSdp: string) => Promise<string>) {
    this.exchangeSdp = exchangeSdp
  }

  async connect(): Promise<void> {
    await this.exchangeSdp('v=0\r\nm=audio 9\r\nm=application 9\r\n')
    this.connected = true
    this.emit({ type: 'connected' })
  }

  onEvent(listener: (event: VoiceTransportEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emit(event: VoiceTransportEvent): void {
    for (const listener of this.listeners) listener(event)
  }

  getLevels(): VoiceAudioLevels {
    return {
      input: this.muted ? 0 : this.levels.input,
      output: this.levels.output
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted
  }

  sendThinking(delegationId: string | null, content: string): void {
    this.thinkingSent.push({ delegationId, content })
  }

  sendCommentary(delegationId: string | null, content: string): void {
    this.commentarySent.push({ delegationId, content })
  }

  sendInstructions(delegationId: string | null, content: string): void {
    this.instructionsSent.push({ delegationId, content })
  }

  async close(): Promise<void> {
    this.closed = true
    this.connected = false
  }
}

describe('useVoiceSession hook (OpenAI Live Client Delegation)', () => {
  let container: HTMLDivElement
  let root: Root
  let piListeners: Set<(event: PiStreamEvent) => void>
  let voiceEndedListeners: Set<() => void>
  let committedTurns: Array<{ sessionId: string; turn: VoiceTurnCommit }>
  let persistedMessages: PiChatMessage[]
  let delegateMock: ReturnType<typeof vi.fn>
  let cancelDelegationMock: ReturnType<typeof vi.fn>
  let endMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    piListeners = new Set()
    voiceEndedListeners = new Set()
    committedTurns = []
    persistedMessages = []

    delegateMock = vi.fn(
      async ({
        sessionId,
        callId
      }: {
        sessionId: string
        callId: string
        task: string
      }): Promise<VoiceDelegationResult> => {
        for (const fn of piListeners) {
          fn({
            sessionId,
            type: 'tool_start',
            activity: {
              toolCallId: `${callId}-read`,
              toolName: 'read',
              label: 'Read notes.md',
              status: 'running',
              startedAt: 100
            }
          })
          fn({
            sessionId,
            type: 'tool_end',
            activity: {
              toolCallId: `${callId}-read`,
              toolName: 'read',
              label: 'Read notes.md',
              status: 'done',
              outputPreview: 'Contents of notes.md',
              startedAt: 100,
              endedAt: 120
            }
          })
        }
        return {
          ok: true,
          outputForVoice: 'Your notes mention three action items.',
          fullOutput: 'Full contents: three action items.',
          childTools: [
            {
              toolCallId: `${callId}-read`,
              toolName: 'read',
              label: 'Read notes.md',
              status: 'done',
              outputPreview: 'Contents of notes.md',
              startedAt: 100,
              endedAt: 120
            }
          ],
          backgroundProvider: 'anthropic',
          backgroundModel: 'claude-sonnet-4-5'
        }
      }
    )

    cancelDelegationMock = vi.fn(async () => undefined)
    endMock = vi.fn(async () => undefined)

    Object.defineProperty(window, 'piframe', {
      configurable: true,
      value: {
        pi: {
          onEvent: (handler: (event: PiStreamEvent) => void) => {
            piListeners.add(handler)
            return () => piListeners.delete(handler)
          },
          getSessionMessages: vi.fn(async () => [...persistedMessages])
        },
        voice: {
          begin: vi.fn(async () => ({ granted: true, status: 'granted' })),
          connect: vi.fn(
            async (): Promise<VoiceConnectResult> => ({
              transport: 'webrtc-sdp',
              answerSdp: 'v=0\r\nanswer\r\n',
              providerId: 'openai',
              model: 'gpt-live-1.2',
              voice: 'marin'
            })
          ),
          end: endMock,
          onEnded: (listener: () => void) => {
            voiceEndedListeners.add(listener)
            return () => voiceEndedListeners.delete(listener)
          },
          delegate: delegateMock,
          cancelDelegation: cancelDelegationMock,
          commitTurn: vi.fn(async (args: { sessionId: string; turn: VoiceTurnCommit }) => {
            committedTurns.push(args)
            persistedMessages = [
              ...persistedMessages,
              ...(args.turn.userText
                ? [
                    {
                      id: `u-${committedTurns.length}`,
                      role: 'user' as const,
                      text: args.turn.userText,
                      timestamp: args.turn.timestamp ?? Date.now()
                    }
                  ]
                : []),
              ...(args.turn.assistantText
                ? [
                    {
                      id: `a-${committedTurns.length}`,
                      role: 'assistant' as const,
                      text: args.turn.assistantText,
                      provider: args.turn.voiceProvider,
                      modelId: args.turn.voiceModel,
                      timestamp: (args.turn.timestamp ?? Date.now()) + 1
                    }
                  ]
                : [])
            ]
            return [...persistedMessages]
          })
        }
      }
    })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.useRealTimers()
  })

  it('materializes draft, deduplicates & groups transcript deltas, runs client delegation with thinking/commentary, and persists turns on boundary + hangUp', async () => {
    let activeId = 'draft:1'
    let latest: VoiceSessionState | null = null
    let transport: FakeVoiceTransport | null = null
    const syncedCalls: Array<{ sessionId: string; messages: PiChatMessage[] }> = []

    const materializedSession: PiSessionSummary = {
      id: 'sess-real-1',
      sessionFile: '/tmp/sess-real-1.jsonl',
      title: 'New chat',
      createdAt: 1000,
      updatedAt: 1000,
      lastUserMessageAt: null,
      messageCount: 0,
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      thinkingLevel: 'medium',
      status: 'idle'
    }

    function Harness({ tabId, visible }: { tabId: string | null; visible: boolean }) {
      latest = useVoiceSession({
        activeId: tabId,
        visible,
        projectPath: '/tmp/project',
        ensureMaterialized: async () => {
          activeId = materializedSession.id
          rerender(activeId, true)
          return materializedSession
        },
        onSessionMessagesSynced: (sessionId, messages) => {
          syncedCalls.push({ sessionId, messages })
        },
        createTransport: ({ exchangeSdp }) => {
          transport = new FakeVoiceTransport(exchangeSdp)
          return transport
        }
      })
      return null
    }

    const rerender = (tabId: string | null, visible = true): void => {
      root.render(<Harness tabId={tabId} visible={visible} />)
    }

    act(() => {
      rerender(activeId, true)
    })

    await act(async () => {
      await latest!.enter({ left: 300, top: 600, width: 30, height: 30 })
    })

    expect(latest!.mode).toBe('entering')
    expect(latest!.visualState).toBe('listening')
    expect(latest!.activeSessionId).toBe('sess-real-1')

    act(() => {
      latest!.completeTransition()
    })
    expect(latest!.mode).toBe('active')

    // Turn 1: deduplicate eventId and concatenate deltas directly without artificial spaces.
    act(() => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'in-1',
        delta: 'Hey ',
        startMs: 0,
        endMs: 250
      })
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'in-1',
        delta: 'Hey ',
        startMs: 0,
        endMs: 250
      })
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'in-2',
        delta: 'pi!',
        startMs: 250,
        endMs: 500
      })
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'out-1',
        delta: 'Hi ',
        startMs: 700,
        endMs: 900
      })
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'out-2',
        delta: 'there!',
        startMs: 900,
        endMs: 1150
      })
    })

    expect(latest!.turns).toHaveLength(1)
    expect(latest!.turns[0]?.userText).toBe('Hey pi!')
    expect(latest!.turns[0]?.assistantText).toBe('Hi there!')
    expect(committedTurns).toHaveLength(0)

    // Turn 2 starts -> commits completed Turn 1 automatically.
    await act(async () => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'in-3',
        delta: 'Check my notes',
        startMs: 2600,
        endMs: 3300
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(committedTurns).toHaveLength(1)
    expect(committedTurns[0]?.turn.userText).toBe('Hey pi!')
    expect(committedTurns[0]?.turn.assistantText).toBe('Hi there!')
    expect(committedTurns[0]?.turn.voiceModel).toBe('gpt-live-1.2')

    // Assistant speaks preamble, then triggers client delegation.
    await act(async () => {
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'out-3',
        delta: 'Checking your notes now.',
        startMs: 3500,
        endMs: 4100
      })
      transport!.emit({
        type: 'delegation_created',
        delegationId: 'del-1',
        offsetMs: 4150
      })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    // Immediate thinking append + tool_start thinking update.
    expect(transport!.thinkingSent[0]).toEqual({
      delegationId: 'del-1',
      content: 'Working on the user request with the background assistant.'
    })
    expect(transport!.thinkingSent).toContainEqual({
      delegationId: 'del-1',
      content: 'Running Read notes.md...'
    })

    // Delegation task synthesized from multi-turn transcript up to offsetMs.
    expect(delegateMock).toHaveBeenCalledTimes(1)
    expect(delegateMock.mock.calls[0]?.[0]).toMatchObject({
      sessionId: 'sess-real-1',
      callId: 'del-1'
    })
    expect(delegateMock.mock.calls[0]?.[0].task).toContain('Check my notes')

    // Commentary sent back to GPT-Live with delegation_id so it speaks the answer aloud.
    expect(transport!.commentarySent).toEqual([
      {
        delegationId: 'del-1',
        content: 'Your notes mention three action items.'
      }
    ])
    expect(latest!.turns[1]?.tools).toHaveLength(1)
    expect(latest!.turns[1]?.tools[0]?.toolName).toBe('read')

    // Post-delegation spoken answer arrives on Turn 2.
    act(() => {
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'out-4',
        delta: 'You have three action items in notes.md.',
        startMs: 6200,
        endMs: 7500
      })
    })

    // Hang up flushes Turn 2 in order and syncs all persisted messages.
    await act(async () => {
      await latest!.hangUp()
    })

    expect(latest!.mode).toBe('idle')
    expect(transport!.closed).toBe(true)
    expect(endMock).toHaveBeenCalledTimes(1)
    expect(committedTurns).toHaveLength(2)
    expect(committedTurns[1]?.turn.userText).toBe('Check my notes')
    expect(committedTurns[1]?.turn.preambleText).toBe('Checking your notes now.')
    expect(committedTurns[1]?.turn.assistantText).toBe('You have three action items in notes.md.')
    expect(committedTurns[1]?.turn.delegation?.callId).toBe('del-1')
    expect(committedTurns[1]?.turn.delegation?.result.childTools).toHaveLength(1)
    expect(syncedCalls.at(-1)?.sessionId).toBe('sess-real-1')
    expect(syncedCalls.at(-1)?.messages).toHaveLength(4)
  })

  it('derives speaking/listening/thinking visualState from audio levels with hysteresis and splits pause gaps > 1000ms', async () => {
    vi.useFakeTimers()
    let latest: VoiceSessionState | null = null
    let transport: FakeVoiceTransport | null = null

    const session: PiSessionSummary = {
      id: 'sess-2',
      sessionFile: '/tmp/sess-2.jsonl',
      title: 'Chat',
      createdAt: 1000,
      updatedAt: 1000,
      lastUserMessageAt: null,
      messageCount: 0,
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      thinkingLevel: 'medium',
      status: 'idle'
    }

    function Harness() {
      latest = useVoiceSession({
        activeId: session.id,
        visible: true,
        projectPath: '/tmp/project',
        ensureMaterialized: async () => session,
        createTransport: ({ exchangeSdp }) => {
          transport = new FakeVoiceTransport(exchangeSdp)
          return transport
        }
      })
      return null
    }

    act(() => {
      root.render(<Harness />)
    })

    await act(async () => {
      await latest!.enter(null)
    })

    expect(latest!.visualState).toBe('listening')

    // Output audio rises above threshold -> switches to speaking.
    transport!.levels = { input: 0, output: 0.2 }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(latest!.visualState).toBe('speaking')

    // Output audio drops -> stays speaking during ~350ms release hysteresis.
    transport!.levels = { input: 0, output: 0 }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(240)
    })
    expect(latest!.visualState).toBe('speaking')

    // After release window passes -> returns cleanly to listening.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(240)
    })
    expect(latest!.visualState).toBe('listening')

    // Pause gap > 1000ms splits user speech into separate turns.
    act(() => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-gap-1',
        delta: 'First thought.',
        startMs: 100,
        endMs: 600
      })
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-gap-2',
        delta: 'Second thought.',
        startMs: 2000,
        endMs: 2500
      })
    })
    expect(latest!.turns).toHaveLength(2)
    expect(latest!.turns[0]?.userText).toBe('First thought.')
    expect(latest!.turns[1]?.userText).toBe('Second thought.')

    await act(async () => {
      await latest!.hangUp()
    })
  })

  it('cancels an in-flight delegation when superseded by a newer delegation or when panel hides', async () => {
    let latest: VoiceSessionState | null = null
    let transport: FakeVoiceTransport | null = null
    let resolveFirst!: (res: VoiceDelegationResult) => void

    delegateMock
      .mockImplementationOnce(
        () =>
          new Promise<VoiceDelegationResult>((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<VoiceDelegationResult>(() => {
            // Left pending to verify panel-hide cancellation.
          })
      )

    const session: PiSessionSummary = {
      id: 'sess-3',
      sessionFile: '/tmp/sess-3.jsonl',
      title: 'Chat',
      createdAt: 1000,
      updatedAt: 1000,
      lastUserMessageAt: null,
      messageCount: 0,
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      thinkingLevel: 'medium',
      status: 'idle'
    }

    function Harness({ visible }: { visible: boolean }) {
      latest = useVoiceSession({
        activeId: session.id,
        visible,
        projectPath: '/tmp/project',
        ensureMaterialized: async () => session,
        createTransport: ({ exchangeSdp }) => {
          transport = new FakeVoiceTransport(exchangeSdp)
          return transport
        }
      })
      return null
    }

    act(() => {
      root.render(<Harness visible={true} />)
    })

    await act(async () => {
      await latest!.enter(null)
    })

    // First delegation starts.
    await act(async () => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-1',
        delta: 'Read alpha.md',
        startMs: 100,
        endMs: 600
      })
      transport!.emit({
        type: 'delegation_created',
        delegationId: 'del-old',
        offsetMs: 700
      })
      await Promise.resolve()
    })
    expect(latest!.visualState).toBe('thinking')

    // Newer delegation supersedes the older one -> cancels del-old.
    await act(async () => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-2',
        delta: 'Actually read beta.md',
        startMs: 1800,
        endMs: 2400
      })
      transport!.emit({
        type: 'delegation_created',
        delegationId: 'del-new',
        offsetMs: 2500
      })
      await Promise.resolve()
    })

    expect(cancelDelegationMock).toHaveBeenCalledWith({
      sessionId: 'sess-3',
      callId: 'del-old'
    })

    // Late resolution of superseded del-old must NOT send stale commentary.
    await act(async () => {
      resolveFirst({
        ok: true,
        outputForVoice: 'Stale alpha result',
        fullOutput: 'Stale alpha result',
        childTools: [],
        backgroundProvider: 'anthropic',
        backgroundModel: 'claude-sonnet-4-5'
      })
      await Promise.resolve()
    })
    expect(transport!.commentarySent).toHaveLength(0)

    // Hiding the sidechat panel cancels del-new and hangs up cleanly.
    await act(async () => {
      root.render(<Harness visible={false} />)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(cancelDelegationMock).toHaveBeenCalledWith({
      sessionId: 'sess-3',
      callId: 'del-new'
    })
    expect(latest!.mode).toBe('idle')
    expect(endMock).toHaveBeenCalledTimes(1)
  })

  it('strips Electron IPC error prefixes on enter failure and excludes outer delegationId from failed delegation childTools', async () => {
    let latest: VoiceSessionState | null = null
    let transport: FakeVoiceTransport | null = null

    const session: PiSessionSummary = {
      id: 'sess-4',
      sessionFile: '/tmp/sess-4.jsonl',
      title: 'Chat',
      createdAt: 1000,
      updatedAt: 1000,
      lastUserMessageAt: null,
      messageCount: 0,
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      thinkingLevel: 'medium',
      status: 'idle'
    }

    function Harness() {
      latest = useVoiceSession({
        activeId: session.id,
        visible: true,
        projectPath: '/tmp/project',
        ensureMaterialized: async () => session,
        createTransport: ({ exchangeSdp }) => {
          transport = new FakeVoiceTransport(exchangeSdp)
          return transport
        }
      })
      return null
    }

    act(() => {
      root.render(<Harness />)
    })

    // Verify IPC prefix stripping on enter() failure.
    vi.mocked(window.piframe.voice.begin).mockRejectedValueOnce(
      new Error("Error invoking remote method 'voice:begin': Error: Add an OpenAI API key in Settings.")
    )

    await act(async () => {
      await latest!.enter(null)
    })

    expect(latest!.visualState).toBe('error')
    expect(latest!.errorText).toBe('Add an OpenAI API key in Settings.')

    await act(async () => {
      await latest!.hangUp()
    })

    // Simulate a delegation failure AFTER outer + child tool_start events fire.
    delegateMock.mockImplementationOnce(
      async ({ sessionId, callId }: { sessionId: string; callId: string }) => {
        for (const fn of piListeners) {
          fn({
            sessionId,
            type: 'tool_start',
            activity: {
              toolCallId: callId,
              toolName: 'delegate_to_agent',
              label: 'Background agent · claude-sonnet-4-5',
              status: 'running',
              startedAt: 100
            }
          })
          fn({
            sessionId,
            type: 'tool_start',
            activity: {
              toolCallId: `${callId}-child-1`,
              toolName: 'read',
              label: 'Read notes.md',
              status: 'running',
              startedAt: 105
            }
          })
        }
        throw new Error(
          "Error invoking remote method 'voice:delegate': Error: Background model quota exceeded."
        )
      }
    )

    await act(async () => {
      await latest!.enter(null)
    })

    await act(async () => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-fail',
        delta: 'Read my notes',
        startMs: 100,
        endMs: 600
      })
      transport!.emit({
        type: 'delegation_created',
        delegationId: 'del-fail-1',
        offsetMs: 650
      })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(transport!.commentarySent).toEqual([
      {
        delegationId: 'del-fail-1',
        content: 'Background task failed: Background model quota exceeded.'
      }
    ])

    act(() => {
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-fail',
        delta: 'Sorry, I hit a quota limit.',
        startMs: 2000,
        endMs: 2800
      })
    })

    await act(async () => {
      await latest!.hangUp()
    })

    expect(committedTurns).toHaveLength(1)
    const delegation = committedTurns[0]?.turn.delegation
    expect(delegation?.result.ok).toBe(false)
    expect(delegation?.result.error).toBe('Background model quota exceeded.')
    expect(delegation?.result.childTools.map((t) => t.toolCallId)).toEqual(['del-fail-1-child-1'])
    expect(delegation?.result.childTools.some((t) => t.toolCallId === 'del-fail-1')).toBe(false)
    expect(delegation?.result.childTools[0]!.status).toBe('error')
    expect(delegation?.result.childTools[0]!.isError).toBe(true)
    expect(typeof delegation?.result.childTools[0]!.endedAt).toBe('number')
  })

  it('keeps multi-delta post-delegation reply on Turn 1 after an intervening user backchannel, preserves chronological commit order, and ignores cancelled delegation tool_end leaks', async () => {
    let latest: VoiceSessionState | null = null
    let transport: FakeVoiceTransport | null = null
    let resolveDel1!: (result: VoiceDelegationResult) => void
    let resolveDel2!: (result: VoiceDelegationResult) => void

    delegateMock
      .mockImplementationOnce(
        () =>
          new Promise<VoiceDelegationResult>((resolve) => {
            resolveDel1 = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<VoiceDelegationResult>((resolve) => {
            resolveDel2 = resolve
          })
      )
      .mockImplementationOnce(
        async () =>
          ({
            ok: true,
            outputForVoice: 'Beta summary ready.',
            fullOutput: 'Beta summary ready.',
            childTools: [],
            backgroundProvider: 'anthropic',
            backgroundModel: 'claude-sonnet-4-5'
          }) satisfies VoiceDelegationResult
      )

    const session: PiSessionSummary = {
      id: 'sess-5',
      sessionFile: '/tmp/sess-5.jsonl',
      title: 'Chat',
      createdAt: 1000,
      updatedAt: 1000,
      lastUserMessageAt: null,
      messageCount: 0,
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      thinkingLevel: 'medium',
      status: 'idle'
    }

    function Harness() {
      latest = useVoiceSession({
        activeId: session.id,
        visible: true,
        projectPath: '/tmp/project',
        ensureMaterialized: async () => session,
        createTransport: ({ exchangeSdp }) => {
          transport = new FakeVoiceTransport(exchangeSdp)
          return transport
        }
      })
      return null
    }

    act(() => {
      root.render(<Harness />)
    })

    await act(async () => {
      await latest!.enter(null)
    })

    // Part A: User-only Turn 0 before >1s pause must commit BEFORE Turn 1 (never out of order).
    await act(async () => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-0',
        delta: 'Quick note first.',
        startMs: 100,
        endMs: 500
      })
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-1',
        delta: 'Check alpha.md',
        startMs: 2000,
        endMs: 2500
      })
      transport!.emit({
        type: 'delegation_created',
        delegationId: 'del-1',
        offsetMs: 2600
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(committedTurns.map((c) => c.turn.userText)).toEqual(['Quick note first.'])

    // User speaks a backchannel while del-1 is running (creates Turn 2 after Turn 1).
    act(() => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-2',
        delta: 'Take your time',
        startMs: 3800,
        endMs: 4200
      })
    })
    expect(latest!.turns).toHaveLength(3)

    // del-1 finishes (awaitingPostDelegationResponse = true), then another backchannel arrives
    // BEFORE GPT-Live speaks -> Turn 1 must NOT prematurely commit raw outputForVoice!
    await act(async () => {
      resolveDel1({
        ok: true,
        outputForVoice: 'Raw alpha output',
        fullOutput: 'Raw alpha output',
        childTools: [],
        backgroundProvider: 'anthropic',
        backgroundModel: 'claude-sonnet-4-5'
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    act(() => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-3',
        delta: 'Still here',
        startMs: 5500,
        endMs: 5800
      })
    })
    expect(committedTurns).toHaveLength(1)

    // GPT-Live streams Turn 1's answer across multiple deltas -> ALL stay on Turn 1!
    act(() => {
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-1a',
        delta: 'Alpha has ',
        startMs: 6000,
        endMs: 6300
      })
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-1b',
        delta: 'two sections.',
        startMs: 6300,
        endMs: 6700
      })
    })

    expect(latest!.turns[1]?.assistantText).toBe('Alpha has two sections.')
    expect(latest!.turns[2]?.assistantText).toBe('')
    expect(latest!.turns[3]?.assistantText).toBe('')

    // Part B: Superseded delegation emits late error tool_end -> must NOT leak onto new turn!
    await act(async () => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-4',
        delta: 'Read gamma.md',
        startMs: 8200,
        endMs: 8600
      })
      transport!.emit({
        type: 'delegation_created',
        delegationId: 'del-old-2',
        offsetMs: 8700
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    // Now Turn 1, Turn 2, Turn 3 committed in strict chronological order before del-old-2 runs!
    expect(committedTurns.map((c) => c.turn.userText)).toEqual([
      'Quick note first.',
      'Check alpha.md',
      'Take your time',
      'Still here'
    ])
    expect(committedTurns[1]?.turn.assistantText).toBe('Alpha has two sections.')

    // Supersede del-old-2 with del-new-2 and simulate pi/service emitting cancelled tool_end for del-old-2.
    await act(async () => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-5',
        delta: 'Actually read beta.md',
        startMs: 10000,
        endMs: 10500
      })
      transport!.emit({
        type: 'delegation_created',
        delegationId: 'del-new-2',
        offsetMs: 10600
      })
      for (const fn of piListeners) {
        fn({
          sessionId: 'sess-5',
          type: 'tool_end',
          activity: {
            toolCallId: 'del-old-2',
            toolName: 'delegate_to_agent',
            label: 'Background agent · claude-sonnet-4-5',
            status: 'error',
            isError: true,
            outputPreview: 'Delegation cancelled.',
            startedAt: 100,
            endedAt: 200
          }
        })
      }
      resolveDel2({
        ok: false,
        outputForVoice: 'Cancelled',
        fullOutput: 'Cancelled',
        childTools: [],
        backgroundProvider: null,
        backgroundModel: null,
        error: 'Cancelled'
      })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    const newTurn = latest!.turns.at(-1)!
    expect(newTurn.userText).toBe('Actually read beta.md')
    expect(newTurn.tools.some((t) => t.toolCallId === 'del-old-2')).toBe(false)

    await act(async () => {
      await latest!.hangUp()
    })

    expect(committedTurns.map((c) => c.turn.userText)).toEqual([
      'Quick note first.',
      'Check alpha.md',
      'Take your time',
      'Still here',
      'Read gamma.md',
      'Actually read beta.md'
    ])
  })

  it('keeps preamble before final answer across trailing user deltas, backchannels, and out-of-order output_transcript_delta by startMs', async () => {
    let latest: VoiceSessionState | null = null
    let transport: FakeVoiceTransport | null = null
    let resolveDelA!: (result: VoiceDelegationResult) => void
    let resolveDelB!: (result: VoiceDelegationResult) => void
    let resolveDelC!: (result: VoiceDelegationResult) => void
    let resolveDelD!: (result: VoiceDelegationResult) => void

    delegateMock
      .mockImplementationOnce(
        () =>
          new Promise<VoiceDelegationResult>((resolve) => {
            resolveDelA = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<VoiceDelegationResult>((resolve) => {
            resolveDelB = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<VoiceDelegationResult>((resolve) => {
            resolveDelC = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<VoiceDelegationResult>((resolve) => {
            resolveDelD = resolve
          })
      )

    const session: PiSessionSummary = {
      id: 'sess-order',
      sessionFile: '/tmp/sess-order.jsonl',
      title: 'Chat',
      createdAt: 1000,
      updatedAt: 1000,
      lastUserMessageAt: null,
      messageCount: 0,
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      thinkingLevel: 'medium',
      status: 'idle'
    }

    function Harness() {
      latest = useVoiceSession({
        activeId: session.id,
        visible: true,
        projectPath: '/tmp/project',
        ensureMaterialized: async () => session,
        createTransport: ({ exchangeSdp }) => {
          transport = new FakeVoiceTransport(exchangeSdp)
          return transport
        }
      })
      return null
    }

    act(() => {
      root.render(<Harness />)
    })

    await act(async () => {
      await latest!.enter(null)
    })

    const drawingResult: VoiceDelegationResult = {
      ok: true,
      outputForVoice: 'The newest drawing is a little house in white lines on charcoal.',
      fullOutput: 'The newest drawing is a little house in white lines on charcoal.',
      childTools: [
        {
          toolCallId: 'child-read-drawing',
          toolName: 'read',
          label: 'Read drawing.md',
          status: 'done',
          startedAt: 100,
          endedAt: 150
        }
      ],
      backgroundProvider: 'anthropic',
      backgroundModel: 'claude-sonnet-4-5'
    }

    // Scenario A: delegation_created fires, then a trailing user delta + whitespace + backchannel
    // arrive BEFORE the preamble output_transcript_delta while delegation is still running.
    await act(async () => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-a1',
        delta: 'Okay, I added another drawing. Can you check it out and see and tell me what it looks',
        startMs: 10000,
        endMs: 13900
      })
      transport!.emit({
        type: 'delegation_created',
        delegationId: 'del-a',
        offsetMs: 14100
      })
      // Trailing user word + standalone whitespace delta right after delegation starts.
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-a2',
        delta: ' like',
        startMs: 13900,
        endMs: 14150
      })
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-a-space',
        delta: ' ',
        startMs: 15500,
        endMs: 15600
      })
      // Preamble arrives while del-a is running -> must attach to Turn 0 preambleText, NOT a later turn.
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-a-pre',
        delta: "I'll check the markdown and the new drawing.",
        startMs: 14200,
        endMs: 16000
      })
      await Promise.resolve()
    })

    expect(latest!.turns).toHaveLength(1)
    expect(latest!.turns[0]?.userText).toBe(
      'Okay, I added another drawing. Can you check it out and see and tell me what it looks like'
    )
    expect(latest!.turns[0]?.preambleText).toBe("I'll check the markdown and the new drawing.")
    expect(latest!.turns[0]?.assistantText).toBe('')

    await act(async () => {
      resolveDelA(drawingResult)
      await Promise.resolve()
      await Promise.resolve()
    })

    act(() => {
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-a-final',
        delta:
          "The newest drawing looks like a little house with a wide slanted roof, a chimney on the right, and one small window. It's sketched in white lines on a charcoal background, a bit like a chalk doodle.",
        startMs: 24000,
        endMs: 31000
      })
    })

    expect(latest!.turns).toHaveLength(1)
    expect(latest!.turns[0]?.preambleText).toBe("I'll check the markdown and the new drawing.")
    expect(latest!.turns[0]?.assistantText).toContain('The newest drawing looks like a little house')

    // Scenario B: Out-of-order output_transcript_delta delivery — post-delegation final answer
    // (later startMs) arrives BEFORE the preamble delta (earlier startMs)!
    await act(async () => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-b1',
        delta: 'Check the second sketch too.',
        startMs: 40000,
        endMs: 42000
      })
      transport!.emit({
        type: 'delegation_created',
        delegationId: 'del-b',
        offsetMs: 42100
      })
      await new Promise<void>((r) => setTimeout(r, 0))
      resolveDelB(drawingResult)
      await new Promise<void>((r) => setTimeout(r, 0))
    })

    act(() => {
      // Later-timestamped final answer arrives FIRST.
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-b-final',
        delta: 'The second sketch is a pine tree.',
        startMs: 52000,
        endMs: 55000
      })
      // Earlier-timestamped preamble arrives SECOND (split across two out-of-order chunks).
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-b-pre-2',
        delta: 'the second sketch.',
        startMs: 43000,
        endMs: 44000
      })
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-b-pre-1',
        delta: "I'll inspect ",
        startMs: 42200,
        endMs: 43000
      })
    })

    expect(latest!.turns).toHaveLength(2)
    expect(latest!.turns[1]?.preambleText).toBe("I'll inspect the second sketch.")
    expect(latest!.turns[1]?.assistantText).toBe('The second sketch is a pine tree.')

    // Scenario C: Preamble arrives AFTER delegation completes (awaitingPostDelegationResponse = true),
    // BEFORE the post-delegation answer, with startMs <= offsetMs + tolerance.
    await act(async () => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-c1',
        delta: 'Check the third sketch.',
        startMs: 60000,
        endMs: 61500
      })
      transport!.emit({
        type: 'delegation_created',
        delegationId: 'del-c',
        offsetMs: 61600
      })
      await new Promise<void>((r) => setTimeout(r, 0))
      resolveDelC(drawingResult)
      await new Promise<void>((r) => setTimeout(r, 0))
    })

    act(() => {
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-c-pre',
        delta: 'Checking the third sketch now.',
        startMs: 61700,
        endMs: 62800
      })
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-c-final',
        delta: 'The third sketch shows a sailboat.',
        startMs: 68000,
        endMs: 70500
      })
    })

    expect(latest!.turns).toHaveLength(3)
    expect(latest!.turns[2]?.preambleText).toBe('Checking the third sketch now.')
    expect(latest!.turns[2]?.assistantText).toBe('The third sketch shows a sailboat.')

    // Scenario D: A real user backchannel creates a later turn while delegation is still running,
    // and THEN the preamble arrives -> preamble must still attach to the active delegating turn,
    // NEVER to the later backchannel turn!
    await act(async () => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-d1',
        delta: 'Check the fourth sketch.',
        startMs: 80000,
        endMs: 81500
      })
      transport!.emit({
        type: 'delegation_created',
        delegationId: 'del-d',
        offsetMs: 81600
      })
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-d-backchannel',
        delta: 'Take your time.',
        startMs: 83000,
        endMs: 83600
      })
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-d-pre',
        delta: "I'll check the fourth sketch.",
        startMs: 81700,
        endMs: 82700
      })
      await new Promise<void>((r) => setTimeout(r, 0))
      resolveDelD(drawingResult)
      await new Promise<void>((r) => setTimeout(r, 0))
    })

    act(() => {
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-d-final',
        delta: 'The fourth sketch is a lighthouse.',
        startMs: 90000,
        endMs: 92000
      })
    })

    expect(latest!.turns).toHaveLength(5)
    expect(latest!.turns[3]?.preambleText).toBe("I'll check the fourth sketch.")
    expect(latest!.turns[3]?.assistantText).toBe('The fourth sketch is a lighthouse.')
    expect(latest!.turns[4]?.userText).toBe('Take your time.')
    expect(latest!.turns[4]?.assistantText).toBe('')

    await act(async () => {
      await latest!.hangUp()
    })

    expect(committedTurns).toHaveLength(5)
    expect(committedTurns[0]?.turn).toMatchObject({
      preambleText: "I'll check the markdown and the new drawing.",
      assistantText: expect.stringContaining('The newest drawing looks like a little house')
    })
    expect(committedTurns[1]?.turn).toMatchObject({
      preambleText: "I'll inspect the second sketch.",
      assistantText: 'The second sketch is a pine tree.'
    })
    expect(committedTurns[2]?.turn).toMatchObject({
      preambleText: 'Checking the third sketch now.',
      assistantText: 'The third sketch shows a sailboat.'
    })
    expect(committedTurns[3]?.turn).toMatchObject({
      preambleText: "I'll check the fourth sketch.",
      assistantText: 'The fourth sketch is a lighthouse.'
    })
    expect(committedTurns[4]?.turn).toMatchObject({
      userText: 'Take your time.',
      assistantText: ''
    })
  })

  it('merges late user fragment ".There\'s a new" back into Turn 1 above assistant preamble and final answer across live turns, persisted commits, and follow-up delegations', async () => {
    let latest: VoiceSessionState | null = null
    let transport: FakeVoiceTransport | null = null
    let resolveCarDel!: (result: VoiceDelegationResult) => void
    let resolvePreambleOverlapDel!: (result: VoiceDelegationResult) => void
    let resolveFollowUpDel!: (result: VoiceDelegationResult) => void

    delegateMock
      .mockImplementationOnce(
        () =>
          new Promise<VoiceDelegationResult>((resolve) => {
            resolveCarDel = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<VoiceDelegationResult>((resolve) => {
            resolvePreambleOverlapDel = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<VoiceDelegationResult>((resolve) => {
            resolveFollowUpDel = resolve
          })
      )

    const session: PiSessionSummary = {
      id: 'sess-late-user',
      sessionFile: '/tmp/sess-late-user.jsonl',
      title: 'Chat',
      createdAt: 1000,
      updatedAt: 1000,
      lastUserMessageAt: null,
      messageCount: 0,
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      thinkingLevel: 'medium',
      status: 'idle'
    }

    function Harness() {
      latest = useVoiceSession({
        activeId: session.id,
        visible: true,
        projectPath: '/tmp/project',
        ensureMaterialized: async () => session,
        createTransport: ({ exchangeSdp }) => {
          transport = new FakeVoiceTransport(exchangeSdp)
          return transport
        }
      })
      return null
    }

    act(() => {
      root.render(<Harness />)
    })

    await act(async () => {
      await latest!.enter(null)
    })

    const carResult: VoiceDelegationResult = {
      ok: true,
      outputForVoice:
        'It looks like a little cartoon car from the side, with two wheels, two square windows, and a curly puff of exhaust behind it—like a white chalk doodle on dark gray.',
      fullOutput: 'Cartoon car sketch description.',
      childTools: [],
      backgroundProvider: 'anthropic',
      backgroundModel: 'claude-sonnet-4-5'
    }

    // Case 1 (exact screenshot bug): late ".There's a new" (1820..2050) arrives AFTER both
    // the preamble (2100..3200) AND the completed post-delegation final answer (8000..11500).
    await act(async () => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-car-1',
        delta: "Okay, it's done",
        startMs: 1000,
        endMs: 1800
      })
      transport!.emit({
        type: 'delegation_created',
        delegationId: 'del-car-1',
        offsetMs: 1900
      })
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-car-pre',
        delta: "I'm checking the newest sketch now.",
        startMs: 2100,
        endMs: 3200
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    await act(async () => {
      resolveCarDel(carResult)
      await Promise.resolve()
      await Promise.resolve()
    })

    act(() => {
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-car-final',
        delta:
          'It looks like a little cartoon car from the side, with two wheels, two square windows, and a curly puff of exhaust behind it—like a white chalk doodle on dark gray.',
        startMs: 8000,
        endMs: 11500
      })
      // Late user delta arrives AFTER the final answer!
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-car-2',
        delta: ".There's a new",
        startMs: 1820,
        endMs: 2050
      })
    })

    expect(latest!.turns).toHaveLength(1)
    expect(latest!.turns[0]?.userText).toBe("Okay, it's done.There's a new")
    expect(latest!.turns[0]?.preambleText).toBe("I'm checking the newest sketch now.")
    expect(latest!.turns[0]?.assistantText).toContain('little cartoon car from the side')

    // Case 2: GPT-Live assigns a slightly later startMs (22200 during preamble 22100..23200)
    // and the late user fragment arrives after the preamble and before/after the final answer.
    // Starting Turn 2 also commits Turn 1 cleanly WITH ".There's a new" already merged!
    await act(async () => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-car2-1',
        delta: "Okay, it's done",
        startMs: 21000,
        endMs: 21800
      })
      transport!.emit({
        type: 'delegation_created',
        delegationId: 'del-car-2',
        offsetMs: 21900
      })
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-car2-pre',
        delta: "I'm checking the newest sketch now.",
        startMs: 22100,
        endMs: 23200
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    // Turn 1 committed before Turn 2 delegation ran, with full merged user text and zero trailing bubble.
    expect(committedTurns).toHaveLength(1)
    expect(committedTurns[0]?.turn).toMatchObject({
      userText: "Okay, it's done.There's a new",
      preambleText: "I'm checking the newest sketch now.",
      assistantText: expect.stringContaining('little cartoon car from the side')
    })
    // Turn 2's synthesized delegation task sees Turn 1's merged user text in context.
    expect(delegateMock.mock.calls[1]?.[0]?.task).toContain("Okay, it's done.There's a new")

    act(() => {
      // Late user delta arrives after preamble with startMs = 22200 (during preamble 22100..23200).
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-car2-2',
        delta: ".There's a new",
        startMs: 22200,
        endMs: 22500
      })
    })

    await act(async () => {
      resolvePreambleOverlapDel(carResult)
      await Promise.resolve()
      await Promise.resolve()
    })

    act(() => {
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-car2-final',
        delta: 'It looks like a little sailboat on dark gray.',
        startMs: 28000,
        endMs: 31000
      })
    })

    expect(latest!.turns).toHaveLength(2)
    expect(latest!.turns[1]?.userText).toBe("Okay, it's done.There's a new")
    expect(latest!.turns[1]?.preambleText).toBe("I'm checking the newest sketch now.")
    expect(latest!.turns[1]?.assistantText).toBe('It looks like a little sailboat on dark gray.')

    // Case 3: Follow-up Turn 3 commits Turn 2 before its delegation runs.
    await act(async () => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-car3-1',
        delta: 'Can you save that description?',
        startMs: 35000,
        endMs: 36000
      })
      transport!.emit({
        type: 'delegation_created',
        delegationId: 'del-car-3',
        offsetMs: 36100
      })
      await new Promise<void>((r) => setTimeout(r, 0))
      resolveFollowUpDel({
        ...carResult,
        outputForVoice: 'Saved to notes.md.',
        fullOutput: 'Saved to notes.md.'
      })
      await new Promise<void>((r) => setTimeout(r, 0))
    })

    act(() => {
      transport!.emit({
        type: 'output_transcript_delta',
        eventId: 'a-car3-final',
        delta: 'Done, I saved that description.',
        startMs: 39000,
        endMs: 40500
      })
    })

    await act(async () => {
      await latest!.hangUp()
    })

    expect(committedTurns).toHaveLength(3)
    expect(committedTurns.map((c) => c.turn.userText)).toEqual([
      "Okay, it's done.There's a new",
      "Okay, it's done.There's a new",
      'Can you save that description?'
    ])
    expect(committedTurns[1]?.turn).toMatchObject({
      preambleText: "I'm checking the newest sketch now.",
      assistantText: 'It looks like a little sailboat on dark gray.'
    })
  })

  it('surfaces actual child tool calls directly while hiding delegate_to_agent and tool statusText above waveform', async () => {
    let latest: VoiceSessionState | null = null
    let transport: FakeVoiceTransport | null = null
    let resolveDelegation!: (result: VoiceDelegationResult) => void

    delegateMock.mockImplementationOnce(
      () =>
        new Promise<VoiceDelegationResult>((resolve) => {
          resolveDelegation = resolve
        })
    )

    function Harness(): null {
      latest = useVoiceSession({
        activeId: 'sess-live-tools',
        visible: true,
        projectPath: '/tmp/project',
        ensureMaterialized: async (id) => ({
          id,
          sessionFile: `/tmp/${id}.jsonl`,
          title: 'Voice live tools',
          createdAt: 1,
          updatedAt: 1,
          lastUserMessageAt: null,
          messageCount: 0,
          provider: 'openai',
          modelId: 'gpt-5',
          thinkingLevel: 'medium',
          status: 'idle'
        }),
        createTransport: ({ exchangeSdp }) => {
          transport = new FakeVoiceTransport(exchangeSdp)
          return transport
        }
      })
      return null
    }

    act(() => {
      root.render(<Harness />)
    })

    await act(async () => {
      await latest!.enter(null)
    })

    expect(latest!.statusText).toBeNull()

    await act(async () => {
      transport!.emit({
        type: 'input_transcript_delta',
        eventId: 'u-cal-1',
        delta: 'List my calendar events',
        startMs: 100,
        endMs: 600
      })
      transport!.emit({
        type: 'delegation_created',
        delegationId: 'del-cal-1',
        offsetMs: 650
      })
      await Promise.resolve()
    })

    expect(latest!.visualState).toBe('thinking')
    expect(latest!.statusText).toBeNull()

    act(() => {
      for (const fn of piListeners) {
        // Even if a synthetic delegate_to_agent event arrives, it must never enter turn.tools or statusText.
        fn({
          sessionId: 'sess-live-tools',
          type: 'tool_start',
          activity: {
            toolCallId: 'del-cal-1',
            toolName: 'delegate_to_agent',
            label: 'Background agent · gpt-6.2-sol',
            status: 'running',
            startedAt: 700
          }
        })
        fn({
          sessionId: 'sess-live-tools',
          type: 'tool_start',
          activity: {
            toolCallId: 'tool-cal-1',
            toolName: 'calendar_list_events',
            status: 'running',
            startedAt: 710
          }
        })
      }
    })

    const activeTurn = latest!.turns.at(-1)!
    expect(activeTurn.tools.map((t) => t.toolName)).toEqual(['calendar_list_events'])
    expect(activeTurn.tools[0]!.status).toBe('running')
    expect(latest!.statusText).toBeNull()
    expect(transport!.thinkingSent).toContainEqual({
      delegationId: 'del-cal-1',
      content: 'Running calendar_list_events...'
    })

    act(() => {
      for (const fn of piListeners) {
        fn({
          sessionId: 'sess-live-tools',
          type: 'tool_end',
          activity: {
            toolCallId: 'tool-cal-1',
            toolName: 'calendar_list_events',
            status: 'done',
            startedAt: 710,
            endedAt: 800
          }
        })
      }
    })

    expect(latest!.turns.at(-1)!.tools.map((t) => ({ name: t.toolName, status: t.status }))).toEqual([
      { name: 'calendar_list_events', status: 'done' }
    ])
    expect(latest!.statusText).toBeNull()

    await act(async () => {
      resolveDelegation({
        ok: true,
        outputForVoice: 'You have 2 events.',
        fullOutput: 'You have 2 events.',
        childTools: [
          {
            toolCallId: 'tool-cal-1',
            toolName: 'calendar_list_events',
            status: 'done',
            startedAt: 710,
            endedAt: 800
          }
        ],
        backgroundProvider: 'openai',
        backgroundModel: 'gpt-6.2-sol'
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    await act(async () => {
      await latest!.hangUp()
    })
  })
})
