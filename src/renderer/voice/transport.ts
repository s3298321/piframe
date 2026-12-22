/**
 * Provider-agnostic renderer voice transport contract and OpenAI Live WebRTC client.
 * Preserves Chromium AEC3 by playing remote audio via HTML <audio> and tapping dual
 * AnalyserNodes unconnected to AudioContext.destination.
 */

export interface VoiceAudioLevels {
  input: number
  output: number
}

export type VoiceTransportEvent =
  | { type: 'connected' }
  | { type: 'disconnected'; reason?: string }
  | { type: 'error'; message: string; code?: string }
  | {
      type: 'input_transcript_delta'
      eventId: string
      delta: string
      startMs: number
      endMs: number
    }
  | {
      type: 'output_transcript_delta'
      eventId: string
      delta: string
      startMs: number
      endMs: number
    }
  | { type: 'delegation_created'; delegationId: string; offsetMs: number; task?: string }
  | { type: 'delegation_cancelled'; delegationId: string }
  | { type: 'usage_updated'; seconds: number }

export interface VoiceTransportClient {
  readonly connected: boolean
  connect(): Promise<void>
  onEvent(listener: (event: VoiceTransportEvent) => void): () => void
  getLevels(): VoiceAudioLevels
  setMuted(muted: boolean): void
  sendThinking(delegationId: string | null, content: string): void
  sendCommentary(delegationId: string | null, content: string): void
  sendInstructions(delegationId: string | null, content: string): void
  close(reason?: string): Promise<void> | void
}

export interface OpenAiWebRtcTransportOptions {
  /** Exchanges the local WebRTC SDP offer with the main process and returns the answer SDP. */
  exchangeSdp: (offerSdp: string) => Promise<string>
  connectTimeoutMs?: number
  iceGatheringTimeoutMs?: number
  closeTimeoutMs?: number
}

const DEFAULT_CONNECT_TIMEOUT_MS = 30_000
const DEFAULT_ICE_GATHERING_TIMEOUT_MS = 10_000
const DEFAULT_CLOSE_TIMEOUT_MS = 2_000
const MAX_APPEND_CONTENT_CHARS = 1_500
const ANALYSER_FFT_SIZE = 256
const ANALYSER_SMOOTHING = 0.7
const LEVEL_GAIN = 4.5
const LEVEL_NOISE_FLOOR = 0.012
const LEVEL_DECAY = 0.65

const IPC_ERROR_PREFIX_RE = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/

let webRtcFactoryWarmed = false

/**
 * Initializes Blink's process-wide WebRTC PeerConnectionDependencyFactory during idle time
 * without touching audio devices, microphone permissions, or network sockets, eliminating
 * the 40–120ms synchronous main-thread cold-start stall on the first voice-mode click.
 */
export function warmWebRtcFactory(): void {
  if (webRtcFactoryWarmed || typeof RTCPeerConnection !== 'function') return
  webRtcFactoryWarmed = true
  try {
    const peer = new RTCPeerConnection()
    peer.close()
  } catch {
    // Best-effort warmup; real connect() handles unsupported environments.
  }
}

/** Strips Electron's `ipcRenderer.invoke` wrapper prefix from main-process error messages. */
export function cleanIpcErrorMessage(message: string): string {
  return message.replace(IPC_ERROR_PREFIX_RE, '').trim()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function truncateAppendContent(content: string, maxChars = MAX_APPEND_CONTENT_CHARS): string {
  const trimmed = content.trim()
  if (trimmed.length <= maxChars) return trimmed
  const limit = Math.max(1, maxChars - 1)
  const slice = trimmed.slice(0, limit)
  const lastSpace = slice.lastIndexOf(' ')
  const cut = lastSpace >= limit - 100 && lastSpace > 0 ? slice.slice(0, lastSpace) : slice
  return `${cut.trimEnd()}…`
}

function chunkAppendContent(content: string, maxChars = MAX_APPEND_CONTENT_CHARS): string[] {
  const trimmed = content.trim()
  if (!trimmed) return []
  if (trimmed.length <= maxChars) return [trimmed]

  const chunks: string[] = []
  let rest = trimmed
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars)
    const paraBreak = window.lastIndexOf('\n\n')
    const lineBreak = window.lastIndexOf('\n')
    const sentenceBreak = Math.max(
      window.lastIndexOf('. '),
      window.lastIndexOf('! '),
      window.lastIndexOf('? ')
    )
    const wordBreak = window.lastIndexOf(' ')

    let splitAt = maxChars
    if (paraBreak >= maxChars * 0.5) {
      splitAt = paraBreak + 2
    } else if (lineBreak >= maxChars * 0.5) {
      splitAt = lineBreak + 1
    } else if (sentenceBreak >= maxChars * 0.5) {
      splitAt = sentenceBreak + 2
    } else if (wordBreak >= maxChars * 0.5) {
      splitAt = wordBreak + 1
    }

    const piece = rest.slice(0, splitAt).trim()
    if (piece) chunks.push(piece)
    rest = rest.slice(splitAt).trimStart()
  }
  if (rest) chunks.push(rest)
  return chunks
}

function raceWithTimeout(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  if (timeoutMs <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, timeoutMs)
    void promise.then(finish, finish)
  })
}

function sampleAnalyserRms(
  analyser: AnalyserNode | undefined,
  floatBuf: Float32Array<ArrayBuffer> | undefined,
  byteBuf: Uint8Array<ArrayBuffer> | undefined
): number {
  if (!analyser) return 0
  if (typeof analyser.getFloatTimeDomainData === 'function' && floatBuf) {
    analyser.getFloatTimeDomainData(floatBuf)
    let sumSq = 0
    for (let i = 0; i < floatBuf.length; i++) {
      const v = floatBuf[i]!
      sumSq += v * v
    }
    return Math.sqrt(sumSq / floatBuf.length)
  }
  if (typeof analyser.getByteTimeDomainData === 'function' && byteBuf) {
    analyser.getByteTimeDomainData(byteBuf)
    let sumSq = 0
    for (let i = 0; i < byteBuf.length; i++) {
      const v = (byteBuf[i]! - 128) / 128
      sumSq += v * v
    }
    return Math.sqrt(sumSq / byteBuf.length)
  }
  return 0
}

function normalizeLevel(rms: number, previous: number): number {
  const scaled = rms < LEVEL_NOISE_FLOOR ? 0 : Math.min(1, rms * LEVEL_GAIN)
  const smoothed = previous * LEVEL_DECAY + scaled * (1 - LEVEL_DECAY)
  return smoothed < 0.005 ? 0 : smoothed
}

/** OpenAI Live API WebRTC transport with AEC3-safe playback and dual waveform metering. */
export class OpenAiWebRtcTransport implements VoiceTransportClient {
  private readonly exchangeSdp: (offerSdp: string) => Promise<string>
  private readonly connectTimeoutMs: number
  private readonly iceGatheringTimeoutMs: number
  private readonly closeTimeoutMs: number
  private readonly listeners = new Set<(event: VoiceTransportEvent) => void>()

  private isConnected = false
  private started = false
  private closing = false
  private disposed = false
  private remoteDescriptionApplied = false
  private serverClosed = false
  private closeSent = false
  private closeReason?: string
  private closePromise?: Promise<void>
  private muted = false

  private localStream?: MediaStream
  private localTrack?: MediaStreamTrack
  private remoteStream?: MediaStream
  private audioEl?: HTMLAudioElement
  private audioCtx?: AudioContext
  private localSource?: MediaStreamAudioSourceNode
  private remoteSource?: MediaStreamAudioSourceNode
  private localAnalyser?: AnalyserNode
  private remoteAnalyser?: AnalyserNode
  private localFloatBuf?: Float32Array<ArrayBuffer>
  private localByteBuf?: Uint8Array<ArrayBuffer>
  private remoteFloatBuf?: Float32Array<ArrayBuffer>
  private remoteByteBuf?: Uint8Array<ArrayBuffer>
  private smoothInput = 0
  private smoothOutput = 0

  private peer?: RTCPeerConnection
  private channel?: RTCDataChannel
  private connectTimer?: ReturnType<typeof setTimeout>
  private cancelIceWait?: () => void
  private resolveServerClosed?: () => void
  private sdpExchangePromise?: Promise<void>
  private readonly seenServerEventIds = new Set<string>()

  constructor(options: OpenAiWebRtcTransportOptions) {
    this.exchangeSdp = options.exchangeSdp
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
    this.iceGatheringTimeoutMs = options.iceGatheringTimeoutMs ?? DEFAULT_ICE_GATHERING_TIMEOUT_MS
    this.closeTimeoutMs = options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS
  }

  get connected(): boolean {
    return this.isConnected && !this.closing && !this.disposed
  }

  onEvent(listener: (event: VoiceTransportEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async connect(): Promise<void> {
    if (this.closing || this.disposed || this.started) return
    this.started = true

    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
      const message = 'Voice mode requires microphone and WebRTC support.'
      this.emit({ type: 'error', message })
      await this.close(message)
      throw new Error(message)
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1
        }
      })
      if (this.closing || this.disposed) {
        for (const track of stream.getTracks()) track.stop()
        return
      }
      this.localStream = stream

      const track = stream.getAudioTracks()[0]
      if (!track || track.readyState === 'ended') {
        throw new Error('No working microphone is available.')
      }
      this.localTrack = track
      // Keep mic muted until GPT-Live confirms session.started on oai-events.
      track.enabled = false
      track.onended = () => {
        if (this.closing || this.disposed) return
        this.emit({ type: 'error', message: 'Microphone disconnected.' })
        void this.close('Microphone disconnected.')
      }

      this.setupLocalMeter(stream)

      const peer = new RTCPeerConnection()
      this.peer = peer
      peer.addTrack(track, stream)

      peer.ontrack = (event) => {
        if (this.closing || this.disposed) return
        const remote =
          event.streams[0] ??
          (typeof MediaStream !== 'undefined' ? new MediaStream([event.track]) : undefined)
        if (!remote) return
        this.attachRemoteStream(remote)
      }

      peer.onconnectionstatechange = () => {
        if (
          peer.connectionState === 'disconnected' ||
          peer.connectionState === 'failed' ||
          peer.connectionState === 'closed'
        ) {
          this.serverClosed = true
          this.resolveServerClosed?.()
          if (!this.closing && !this.disposed) {
            void this.close('Voice connection closed.')
          }
        }
      }

      const channel = peer.createDataChannel('oai-events')
      this.channel = channel

      channel.onopen = () => {
        if (this.disposed) return
        if (this.closing && !this.serverClosed) {
          this.sendCloseIfNeeded()
        }
      }

      channel.onmessage = (event) => this.handleServerMessage(event.data)
      channel.onclose = () => {
        this.serverClosed = true
        this.resolveServerClosed?.()
        if (!this.closing && !this.disposed) {
          void this.close('Voice connection closed.')
        }
      }

      this.connectTimer = setTimeout(() => {
        if (this.closing || this.disposed || this.isConnected) return
        const message = 'Voice connection timed out. Please try again.'
        this.emit({ type: 'error', message })
        void this.close(message)
      }, this.connectTimeoutMs)

      const offer = await peer.createOffer()
      if (this.closing || this.disposed) return
      await peer.setLocalDescription(offer)
      if (this.closing || this.disposed) return

      await this.waitForIceGathering(peer)
      if (this.closing || this.disposed) return

      const offerSdp = peer.localDescription?.sdp ?? offer.sdp ?? ''
      const sdpJob = (async () => {
        const answerSdp = await this.exchangeSdp(offerSdp)
        if (this.disposed || !this.peer || this.peer.connectionState === 'closed') return
        // Apply answer even if close() arrived mid-creation so session.close can reach Live
        // and prevent leaking a billed session.
        await this.peer.setRemoteDescription({ type: 'answer', sdp: answerSdp })
        this.remoteDescriptionApplied = true
        if (this.closing && !this.disposed && !this.serverClosed) {
          this.sendCloseIfNeeded()
        }
      })()
      this.sdpExchangePromise = sdpJob
      try {
        await sdpJob
      } finally {
        if (this.sdpExchangePromise === sdpJob) {
          this.sdpExchangePromise = undefined
        }
      }
    } catch (error) {
      if (this.closing || this.disposed) return
      const err = error instanceof Error ? error : new Error(String(error))
      const message =
        err.name === 'NotAllowedError'
          ? 'Allow microphone access to use voice mode.'
          : cleanIpcErrorMessage(err.message)
      this.emit({ type: 'error', message })
      await this.close(message)
      throw new Error(message)
    }
  }

  getLevels(): VoiceAudioLevels {
    if (!this.connected) {
      this.smoothInput = 0
      this.smoothOutput = 0
      return { input: 0, output: 0 }
    }

    if (this.muted) {
      this.smoothInput = 0
    } else {
      const inputRms = sampleAnalyserRms(this.localAnalyser, this.localFloatBuf, this.localByteBuf)
      this.smoothInput = normalizeLevel(inputRms, this.smoothInput)
    }

    const outputRms = sampleAnalyserRms(
      this.remoteAnalyser,
      this.remoteFloatBuf,
      this.remoteByteBuf
    )
    this.smoothOutput = normalizeLevel(outputRms, this.smoothOutput)

    return {
      input: this.smoothInput,
      output: this.smoothOutput
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted
    if (this.localTrack && this.isConnected && !this.closing && !this.disposed) {
      this.localTrack.enabled = !muted
    }
    if (muted) {
      this.smoothInput = 0
    }
    if (this.isConnected && !this.closing && !this.disposed) {
      this.sendEvent({
        type: muted ? 'session.input_audio.mute' : 'session.input_audio.unmute'
      })
    }
  }

  sendThinking(delegationId: string | null, content: string): void {
    if (this.closing || this.disposed) return
    const safe = truncateAppendContent(content)
    if (!safe) return
    this.sendEvent({
      type: 'session.thinking.append',
      delegation_id: delegationId,
      content: safe
    })
  }

  sendCommentary(delegationId: string | null, content: string): void {
    if (this.closing || this.disposed) return
    const chunks = chunkAppendContent(content)
    for (const chunk of chunks) {
      this.sendEvent({
        type: 'session.commentary.append',
        delegation_id: delegationId,
        content: chunk
      })
    }
  }

  sendInstructions(delegationId: string | null, content: string): void {
    if (this.closing || this.disposed) return
    const safe = truncateAppendContent(content)
    if (!safe) return
    this.sendEvent({
      type: 'session.instructions.append',
      delegation_id: delegationId,
      content: safe
    })
  }

  close(reason?: string): Promise<void> {
    if (this.closePromise) return this.closePromise
    const wasStarted = this.started
    this.closing = true
    this.isConnected = false
    this.closeReason = reason

    if (this.connectTimer !== undefined) {
      clearTimeout(this.connectTimer)
      this.connectTimer = undefined
    }
    this.cancelIceWait?.()

    if (this.localTrack) {
      this.localTrack.enabled = false
    }
    if (this.audioEl) {
      this.audioEl.muted = true
      try {
        this.audioEl.pause()
      } catch {
        // Ignore pause errors during teardown.
      }
    }

    const hasOpenChannel = this.channel?.readyState === 'open' && !this.serverClosed
    const hasInFlightSdp = this.sdpExchangePromise !== undefined && !this.serverClosed
    const hasPendingHandshake =
      this.remoteDescriptionApplied &&
      this.channel?.readyState === 'connecting' &&
      !this.serverClosed

    if (!hasOpenChannel && !hasInFlightSdp && !hasPendingHandshake) {
      this.finalizeTeardown(wasStarted, this.closeReason)
      this.closePromise = Promise.resolve()
      return this.closePromise
    }

    this.closePromise = (async () => {
      try {
        const deadline = Date.now() + this.closeTimeoutMs
        if (hasInFlightSdp && this.sdpExchangePromise) {
          await raceWithTimeout(this.sdpExchangePromise, this.closeTimeoutMs)
        }
        if (!this.serverClosed && this.channel?.readyState === 'open') {
          this.sendCloseIfNeeded()
        }
        const remainingMs = Math.max(0, deadline - Date.now())
        if (
          !this.serverClosed &&
          remainingMs > 0 &&
          (this.closeSent ||
            (this.remoteDescriptionApplied && this.channel?.readyState === 'connecting'))
        ) {
          await this.waitForServerClosed(remainingMs)
        }
      } finally {
        this.finalizeTeardown(wasStarted, this.closeReason)
      }
    })()

    return this.closePromise
  }

  private waitForIceGathering(peer: RTCPeerConnection): Promise<void> {
    if (peer.iceGatheringState === 'complete' || this.closing || this.disposed) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.cancelIceWait = undefined
        peer.onicegatheringstatechange = null
        if (typeof peer.removeEventListener === 'function') {
          peer.removeEventListener('icegatheringstatechange', onStateChange)
        }
        resolve()
      }
      const onStateChange = (): void => {
        if (peer.iceGatheringState === 'complete' || this.closing || this.disposed) {
          finish()
        }
      }
      const timer = setTimeout(finish, this.iceGatheringTimeoutMs)
      this.cancelIceWait = finish
      peer.onicegatheringstatechange = onStateChange
      if (typeof peer.addEventListener === 'function') {
        peer.addEventListener('icegatheringstatechange', onStateChange)
      }
      if (peer.iceGatheringState === 'complete') {
        finish()
      }
    })
  }

  private waitForServerClosed(timeoutMs: number): Promise<void> {
    if (this.serverClosed || this.disposed) return Promise.resolve()
    return new Promise((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (this.resolveServerClosed === finish) {
          this.resolveServerClosed = undefined
        }
        resolve()
      }
      const timer = setTimeout(finish, timeoutMs)
      this.resolveServerClosed = finish
    })
  }

  private sendCloseIfNeeded(): void {
    if (this.closeSent || this.serverClosed || this.disposed) return
    if (!this.channel || this.channel.readyState !== 'open') return
    this.closeSent = true
    this.sendEvent({ type: 'session.close' })
  }

  private finalizeTeardown(wasStarted: boolean, reason?: string): void {
    if (this.disposed) return
    this.disposed = true
    this.closing = true
    this.isConnected = false
    this.cancelIceWait?.()
    this.resolveServerClosed?.()

    if (this.connectTimer !== undefined) {
      clearTimeout(this.connectTimer)
      this.connectTimer = undefined
    }

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.onended = null
        track.stop()
      }
      this.localStream = undefined
      this.localTrack = undefined
    }

    if (this.remoteStream) {
      for (const track of this.remoteStream.getTracks()) {
        track.stop()
      }
      this.remoteStream = undefined
    }

    if (this.audioEl) {
      try {
        this.audioEl.pause()
      } catch {
        // Ignore pause errors during teardown.
      }
      this.audioEl.srcObject = null
      this.audioEl.remove()
      this.audioEl = undefined
    }

    try {
      this.localSource?.disconnect()
    } catch {
      // Ignore disconnect errors.
    }
    try {
      this.remoteSource?.disconnect()
    } catch {
      // Ignore disconnect errors.
    }
    this.localSource = undefined
    this.remoteSource = undefined
    this.localAnalyser = undefined
    this.remoteAnalyser = undefined

    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {})
      this.audioCtx = undefined
    }

    if (this.channel) {
      this.channel.onopen = null
      this.channel.onmessage = null
      this.channel.onclose = null
      try {
        this.channel.close()
      } catch {
        // Ignore close errors.
      }
      this.channel = undefined
    }

    if (this.peer) {
      this.peer.ontrack = null
      this.peer.onconnectionstatechange = null
      this.peer.onicegatheringstatechange = null
      try {
        this.peer.close()
      } catch {
        // Ignore close errors.
      }
      this.peer = undefined
    }

    if (wasStarted) {
      this.emit({ type: 'disconnected', reason })
    }
  }

  private ensureAudioContext(): AudioContext | null {
    if (this.audioCtx) return this.audioCtx
    if (typeof AudioContext === 'undefined') return null
    try {
      const ctx = new AudioContext()
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {})
      }
      this.audioCtx = ctx
      return ctx
    } catch {
      return null
    }
  }

  private setupLocalMeter(stream: MediaStream): void {
    const ctx = this.ensureAudioContext()
    if (!ctx) return
    try {
      const source = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = ANALYSER_FFT_SIZE
      analyser.smoothingTimeConstant = ANALYSER_SMOOTHING
      // Intentionally NOT connected to ctx.destination to avoid loopback and preserve AEC3.
      source.connect(analyser)
      this.localSource = source
      this.localAnalyser = analyser
      this.localFloatBuf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4))
      this.localByteBuf = new Uint8Array(new ArrayBuffer(analyser.fftSize))
    } catch {
      // Metering is optional if AudioContext source creation fails.
    }
  }

  private attachRemoteStream(remote: MediaStream): void {
    this.remoteStream = remote

    // Mandatory Chromium AEC3 pattern: play remote WebRTC stream via HTML <audio>,
    // never through AudioContext.destination, so hardware/AEC3 retains its far-end reference.
    if (typeof document !== 'undefined') {
      if (!this.audioEl) {
        const el = document.createElement('audio')
        el.autoplay = true
        el.muted = false
        el.style.display = 'none'
        document.body?.appendChild(el)
        this.audioEl = el
      }
      this.audioEl.srcObject = remote
      const playPromise = this.audioEl.play?.()
      if (playPromise && typeof playPromise.catch === 'function') {
        void playPromise.catch(() => {})
      }
    }

    const ctx = this.ensureAudioContext()
    if (!ctx) return
    try {
      this.remoteSource?.disconnect()
      const source = ctx.createMediaStreamSource(remote)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = ANALYSER_FFT_SIZE
      analyser.smoothingTimeConstant = ANALYSER_SMOOTHING
      // Intentionally NOT connected to ctx.destination to preserve Chromium AEC3.
      source.connect(analyser)
      this.remoteSource = source
      this.remoteAnalyser = analyser
      this.remoteFloatBuf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4))
      this.remoteByteBuf = new Uint8Array(new ArrayBuffer(analyser.fftSize))
    } catch {
      // Metering is optional.
    }
  }

  private sendEvent(payload: Record<string, unknown>): void {
    if (this.disposed) return
    if (this.closing && payload.type !== 'session.close') return
    if (!this.channel || this.channel.readyState !== 'open') return
    try {
      this.channel.send(
        JSON.stringify({
          ...payload,
          event_id: crypto.randomUUID()
        })
      )
    } catch {
      // Ignore send errors if channel closed concurrently.
    }
  }

  private handleServerMessage(raw: unknown): void {
    if (this.disposed || typeof raw !== 'string') return

    // Trust boundary: wire JSON from OpenAI Live oai-events DataChannel.
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    if (!isRecord(parsed) || typeof parsed.type !== 'string') return

    if (typeof parsed.event_id === 'string' && parsed.event_id.length > 0) {
      if (this.seenServerEventIds.has(parsed.event_id)) return
      this.seenServerEventIds.add(parsed.event_id)
    }

    switch (parsed.type) {
      case 'session.started': {
        if (this.closing) {
          this.sendCloseIfNeeded()
          break
        }
        if (this.isConnected) break
        if (this.connectTimer !== undefined) {
          clearTimeout(this.connectTimer)
          this.connectTimer = undefined
        }
        this.isConnected = true
        if (this.localTrack) {
          this.localTrack.enabled = !this.muted
        }
        if (this.muted) {
          this.sendEvent({ type: 'session.input_audio.mute' })
        }
        this.emit({ type: 'connected' })
        break
      }

      case 'session.input_transcript.delta':
      case 'session.output_transcript.delta': {
        if (this.closing) break
        const eventId = typeof parsed.event_id === 'string' ? parsed.event_id : ''
        const delta = typeof parsed.delta === 'string' ? parsed.delta : ''
        const startMs = typeof parsed.start_ms === 'number' ? parsed.start_ms : Number.NaN
        const endMs = typeof parsed.end_ms === 'number' ? parsed.end_ms : Number.NaN
        if (
          !eventId ||
          !delta ||
          !Number.isFinite(startMs) ||
          !Number.isFinite(endMs) ||
          startMs < 0 ||
          endMs < startMs
        ) {
          break
        }
        this.emit({
          type:
            parsed.type === 'session.input_transcript.delta'
              ? 'input_transcript_delta'
              : 'output_transcript_delta',
          eventId,
          delta,
          startMs,
          endMs
        })
        break
      }

      case 'session.delegation.created': {
        if (this.closing) break
        const delegation = isRecord(parsed.delegation) ? parsed.delegation : null
        const delegationId =
          delegation && typeof delegation.id === 'string' ? delegation.id : ''
        if (!delegationId) break
        if (
          delegation &&
          typeof delegation.target === 'string' &&
          delegation.target !== 'client'
        ) {
          break
        }
        const offsetMs =
          typeof parsed.offset_ms === 'number' &&
          Number.isFinite(parsed.offset_ms) &&
          parsed.offset_ms >= 0
            ? parsed.offset_ms
            : 0
        this.emit({
          type: 'delegation_created',
          delegationId,
          offsetMs
        })
        break
      }

      case 'session.usage.updated': {
        const usage = isRecord(parsed.usage) ? parsed.usage : null
        if (usage && typeof usage.seconds === 'number' && Number.isFinite(usage.seconds)) {
          this.emit({ type: 'usage_updated', seconds: usage.seconds })
        }
        break
      }

      case 'session.closed': {
        this.serverClosed = true
        const reason = typeof parsed.reason === 'string' ? parsed.reason : undefined
        if (this.closing) {
          if (reason && !this.closeReason) {
            this.closeReason = reason
          }
          this.resolveServerClosed?.()
        } else {
          this.closing = true
          this.isConnected = false
          this.finalizeTeardown(this.started, reason)
        }
        break
      }

      case 'error': {
        const errObj = isRecord(parsed.error) ? parsed.error : null
        const message =
          errObj && typeof errObj.message === 'string' ? errObj.message : 'Voice session error.'
        const code = errObj && typeof errObj.code === 'string' ? errObj.code : undefined
        this.emit({ type: 'error', message, code })
        break
      }

      case 'session.updated':
      case 'session.thinking.appended':
      case 'session.commentary.appended':
      case 'session.instructions.appended':
      case 'session.input_audio.muted':
      case 'session.input_audio.unmuted':
        break

      default:
        break
    }
  }

  private emit(event: VoiceTransportEvent): void {
    for (const listener of this.listeners) {
      listener(event)
    }
  }
}
