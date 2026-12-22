/**
 * Google Gemini Live WebSocket voice-to-voice transport (`BidiGenerateContentConstrained`).
 * Captures 16kHz PCM16 mic audio via AudioWorklet (with ScriptProcessorNode fallback),
 * streams 24kHz PCM16 responses with instant barge-in queue flushing on `interrupted`,
 * maps input/output transcriptions into timeline deltas, and bridges `delegate_to_agent`
 * NON_BLOCKING function calls to the shared Pi delegation loop.
 */

import type {
  VoiceAudioLevels,
  VoiceTransportClient,
  VoiceTransportEvent
} from './transport'

export interface GoogleGeminiWsTransportOptions {
  url: string
  protocols?: string[]
  setupPayload?: Record<string, unknown>
  connectTimeoutMs?: number
  /** Optional WebSocket factory seam for unit testing. */
  createWebSocket?: (url: string, protocols?: string[]) => WebSocket
}

const DEFAULT_CONNECT_TIMEOUT_MS = 20_000
const TARGET_INPUT_SAMPLE_RATE = 16_000
const DEFAULT_OUTPUT_SAMPLE_RATE = 24_000
const PCM_SEND_CHUNK_SAMPLES = 960 // 60ms at 16kHz
const ANALYSER_FFT_SIZE = 256
const ANALYSER_SMOOTHING = 0.7
const LEVEL_GAIN = 4.5
const LEVEL_NOISE_FLOOR = 0.012
const LEVEL_DECAY = 0.65

const CAPTURE_WORKLET_CODE = `
class PiframePcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      this.port.postMessage(new Float32Array(input[0]));
    }
    return true;
  }
}
registerProcessor('piframe-pcm-capture', PiframePcmCaptureProcessor);
`

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Downsamples arbitrary Float32 mono audio to 16kHz signed Int16 PCM. */
export function downsampleToPcm16(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate = TARGET_INPUT_SAMPLE_RATE
): Int16Array {
  if (input.length === 0) return new Int16Array(0)
  if (inputSampleRate <= 0 || inputSampleRate === targetSampleRate) {
    const out = new Int16Array(input.length)
    for (let i = 0; i < input.length; i += 1) {
      const s = Math.max(-1, Math.min(1, input[i]!))
      out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767)
    }
    return out
  }
  const ratio = inputSampleRate / targetSampleRate
  const outputLength = Math.max(1, Math.floor(input.length / ratio))
  const out = new Int16Array(outputLength)
  for (let i = 0; i < outputLength; i += 1) {
    const start = Math.floor(i * ratio)
    const end = Math.min(input.length, Math.floor((i + 1) * ratio))
    let sum = 0
    let count = 0
    for (let j = start; j < end; j += 1) {
      sum += input[j]!
      count += 1
    }
    const sample = count > 0 ? sum / count : input[start]!
    const clamped = Math.max(-1, Math.min(1, sample))
    out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767)
  }
  return out
}

export function pcm16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

export function base64ToPcm16Float32(base64: string): Float32Array<ArrayBuffer> {
  const binary = atob(base64)
  const byteLen = binary.length
  const bytes = new Uint8Array(byteLen)
  for (let i = 0; i < byteLen; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  const sampleCount = Math.floor(bytes.byteLength / 2)
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2)
  const out = new Float32Array(new ArrayBuffer(sampleCount * 4))
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = view.getInt16(i * 2, true) / 32768
  }
  return out
}

export function parseSampleRateFromMime(mimeType: string | undefined): number {
  if (!mimeType) return DEFAULT_OUTPUT_SAMPLE_RATE
  const match = /rate=(\d+)/i.exec(mimeType)
  if (!match) return DEFAULT_OUTPUT_SAMPLE_RATE
  const parsed = Number.parseInt(match[1]!, 10)
  return Number.isFinite(parsed) && parsed >= 8000 && parsed <= 96000
    ? parsed
    : DEFAULT_OUTPUT_SAMPLE_RATE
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
    for (let i = 0; i < floatBuf.length; i += 1) {
      const v = floatBuf[i]!
      sumSq += v * v
    }
    return Math.sqrt(sumSq / floatBuf.length)
  }
  if (typeof analyser.getByteTimeDomainData === 'function' && byteBuf) {
    analyser.getByteTimeDomainData(byteBuf)
    let sumSq = 0
    for (let i = 0; i < byteBuf.length; i += 1) {
      const v = (byteBuf[i]! - 128) / 128
      sumSq += v * v
    }
    return Math.sqrt(sumSq / byteBuf.length)
  }
  return 0
}

export class GoogleGeminiWsTransport implements VoiceTransportClient {
  private readonly url: string
  private readonly protocols?: string[]
  private readonly setupPayload?: Record<string, unknown>
  private readonly connectTimeoutMs: number
  private readonly createWebSocket: (url: string, protocols?: string[]) => WebSocket

  private readonly listeners = new Set<(event: VoiceTransportEvent) => void>()

  private ws: WebSocket | undefined
  private localStream: MediaStream | undefined
  private localTrack: MediaStreamTrack | undefined
  private audioCtx: AudioContext | undefined
  private localSource: MediaStreamAudioSourceNode | undefined
  private localAnalyser: AnalyserNode | undefined
  private localFloatBuf: Float32Array<ArrayBuffer> | undefined
  private localByteBuf: Uint8Array<ArrayBuffer> | undefined
  private workletNode: AudioWorkletNode | undefined
  private scriptNode: ScriptProcessorNode | undefined
  private workletBlobUrl: string | undefined
  private muteSinkGain: GainNode | undefined

  private playbackGain: GainNode | undefined
  private playbackAnalyser: AnalyserNode | undefined
  private playbackFloatBuf: Float32Array<ArrayBuffer> | undefined
  private playbackByteBuf: Uint8Array<ArrayBuffer> | undefined
  private activePlaybackSources = new Set<AudioBufferSourceNode>()
  private nextPlaybackTime = 0

  private pcmAccum: number[] = []
  private smoothedInput = 0
  private smoothedOutput = 0
  private muted = false
  private started = false
  private isConnected = false
  private closing = false
  private disposed = false
  private sessionStartMs = 0
  private transcriptSeq = 0
  private lastInputTranscriptEndMs = 0
  private lastOutputTranscriptEndMs = 0

  constructor(options: GoogleGeminiWsTransportOptions) {
    this.url = options.url
    this.protocols = options.protocols
    this.setupPayload = options.setupPayload
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
    this.createWebSocket =
      options.createWebSocket ?? ((u, p) => (p ? new WebSocket(u, p) : new WebSocket(u)))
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

  private emit(event: VoiceTransportEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event)
      } catch {
        // Isolate listener failures.
      }
    }
  }

  private nowOffsetMs(): number {
    if (this.sessionStartMs <= 0) return 0
    return Math.max(0, Math.round(Date.now() - this.sessionStartMs))
  }

  async connect(): Promise<void> {
    if (this.started || this.disposed) return
    this.started = true
    this.sessionStartMs = Date.now()

    try {
      await this.startMicrophone()
      if (this.closing || this.disposed) return

      await new Promise<void>((resolve, reject) => {
        let settled = false
        const finish = (err?: Error): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (err) reject(err)
          else resolve()
        }

        const timer = setTimeout(() => {
          finish(new Error('Timed out connecting to Google Gemini Live.'))
        }, this.connectTimeoutMs)

        let ws: WebSocket
        try {
          ws = this.createWebSocket(this.url, this.protocols)
        } catch (err) {
          finish(err instanceof Error ? err : new Error(String(err)))
          return
        }
        this.ws = ws

        ws.onopen = () => {
          if (this.closing || this.disposed) {
            finish()
            return
          }
          if (this.setupPayload) {
            try {
              ws.send(JSON.stringify(this.setupPayload))
            } catch (err) {
              finish(err instanceof Error ? err : new Error(String(err)))
            }
          } else {
            this.markConnected()
            finish()
          }
        }

        ws.onmessage = (event) => {
          void this.handleIncomingFrame(event.data, () => {
            this.markConnected()
            finish()
          })
        }

        ws.onerror = () => {
          if (!settled) {
            finish(new Error('Google Gemini Live WebSocket connection failed.'))
          } else if (!this.closing && !this.disposed) {
            this.emit({ type: 'error', message: 'Google Gemini Live connection error.' })
          }
        }

        ws.onclose = (closeEvent) => {
          const reason =
            closeEvent.reason?.trim() ||
            (!this.closing && closeEvent.code !== 1000
              ? `Gemini Live disconnected (${closeEvent.code}).`
              : undefined)
          if (!settled) {
            finish(new Error(reason || 'Google Gemini Live closed before setup completed.'))
          } else if (!this.closing && !this.disposed) {
            this.teardown(reason)
          }
        }
      })
    } catch (err) {
      this.teardown()
      throw err
    }
  }

  private markConnected(): void {
    if (this.isConnected || this.closing || this.disposed) return
    this.isConnected = true
    if (this.localTrack) {
      this.localTrack.enabled = !this.muted
    }
    this.emit({ type: 'connected' })
  }

  setMuted(muted: boolean): void {
    this.muted = muted
    if (this.localTrack) {
      this.localTrack.enabled = !muted
    }
    if (muted) {
      this.pcmAccum = []
    }
  }

  getLevels(): VoiceAudioLevels {
    if (!this.isConnected || this.closing || this.disposed) {
      return { input: 0, output: 0 }
    }
    const rawIn = this.muted
      ? 0
      : sampleAnalyserRms(this.localAnalyser, this.localFloatBuf, this.localByteBuf)
    const rawOut = sampleAnalyserRms(
      this.playbackAnalyser,
      this.playbackFloatBuf,
      this.playbackByteBuf
    )

    const normIn = rawIn <= LEVEL_NOISE_FLOOR ? 0 : Math.min(1, rawIn * LEVEL_GAIN)
    const normOut = rawOut <= LEVEL_NOISE_FLOOR ? 0 : Math.min(1, rawOut * LEVEL_GAIN)

    this.smoothedInput =
      normIn > this.smoothedInput ? normIn : this.smoothedInput * LEVEL_DECAY
    this.smoothedOutput =
      normOut > this.smoothedOutput ? normOut : this.smoothedOutput * LEVEL_DECAY

    return {
      input: this.smoothedInput < 0.005 ? 0 : this.smoothedInput,
      output: this.smoothedOutput < 0.005 ? 0 : this.smoothedOutput
    }
  }

  sendThinking(_delegationId: string | null, _content: string): void {
    // Gemini Live does not require intermediate thinking frames while NON_BLOCKING toolResponse is pending.
  }

  sendCommentary(delegationId: string | null, content: string): void {
    const trimmed = content.trim()
    if (!trimmed) return
    if (delegationId) {
      this.sendJson({
        toolResponse: {
          functionResponses: [
            {
              id: delegationId,
              name: 'delegate_to_agent',
              response: {
                result: trimmed,
                scheduling: 'INTERRUPT'
              }
            }
          ]
        }
      })
      return
    }
    this.sendJson({
      clientContent: {
        turns: [{ role: 'user', parts: [{ text: trimmed }] }],
        turnComplete: true
      }
    })
  }

  sendInstructions(_delegationId: string | null, content: string): void {
    const trimmed = content.trim()
    if (!trimmed) return
    this.sendJson({
      clientContent: {
        turns: [{ role: 'user', parts: [{ text: trimmed }] }],
        turnComplete: false
      }
    })
  }

  close(reason?: string): void {
    this.teardown(reason)
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (this.disposed || this.closing) return
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
    try {
      this.ws.send(JSON.stringify(payload))
    } catch {
      // Ignore send errors on closing socket.
    }
  }

  private async startMicrophone(): Promise<void> {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      return
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1
      },
      video: false
    })
    if (this.closing || this.disposed) {
      for (const track of stream.getTracks()) track.stop()
      return
    }

    this.localStream = stream
    const audioTrack = stream.getAudioTracks()[0]
    this.localTrack = audioTrack
    if (audioTrack) {
      audioTrack.enabled = !this.muted
      audioTrack.onended = () => {
        if (!this.closing && !this.disposed) {
          this.teardown('Microphone disconnected.')
        }
      }
    }

    if (typeof AudioContext === 'undefined') return
    const ctx = new AudioContext()
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {})
    }
    this.audioCtx = ctx

    // Output playback graph: BufferSource -> playbackGain -> playbackAnalyser -> destination
    const playbackGain = ctx.createGain()
    const playbackAnalyser = ctx.createAnalyser()
    playbackAnalyser.fftSize = ANALYSER_FFT_SIZE
    playbackAnalyser.smoothingTimeConstant = ANALYSER_SMOOTHING
    playbackGain.connect(playbackAnalyser)
    playbackAnalyser.connect(ctx.destination)
    this.playbackGain = playbackGain
    this.playbackAnalyser = playbackAnalyser
    this.playbackFloatBuf = new Float32Array(new ArrayBuffer(playbackAnalyser.fftSize * 4))
    this.playbackByteBuf = new Uint8Array(new ArrayBuffer(playbackAnalyser.fftSize))

    // Input capture graph: MediaStreamSource -> localAnalyser + PCM capture processor
    const source = ctx.createMediaStreamSource(stream)
    const localAnalyser = ctx.createAnalyser()
    localAnalyser.fftSize = ANALYSER_FFT_SIZE
    localAnalyser.smoothingTimeConstant = ANALYSER_SMOOTHING
    source.connect(localAnalyser)
    this.localSource = source
    this.localAnalyser = localAnalyser
    this.localFloatBuf = new Float32Array(new ArrayBuffer(localAnalyser.fftSize * 4))
    this.localByteBuf = new Uint8Array(new ArrayBuffer(localAnalyser.fftSize))

    // Silent sink so capture processor pulls frames without looping mic audio back to speakers.
    const muteSink = ctx.createGain()
    muteSink.gain.value = 0
    muteSink.connect(ctx.destination)
    this.muteSinkGain = muteSink

    const onAudioSamples = (samples: Float32Array): void => {
      if (!this.isConnected || this.muted || this.closing || this.disposed) return
      const pcm = downsampleToPcm16(samples, ctx.sampleRate, TARGET_INPUT_SAMPLE_RATE)
      for (let i = 0; i < pcm.length; i += 1) {
        this.pcmAccum.push(pcm[i]!)
      }
      while (this.pcmAccum.length >= PCM_SEND_CHUNK_SAMPLES) {
        const chunk = new Int16Array(this.pcmAccum.splice(0, PCM_SEND_CHUNK_SAMPLES))
        const base64 = pcm16ToBase64(chunk)
        this.sendJson({
          realtimeInput: {
            audio: {
              mimeType: `audio/pcm;rate=${TARGET_INPUT_SAMPLE_RATE}`,
              data: base64
            }
          }
        })
      }
    }

    if (ctx.audioWorklet && typeof AudioWorkletNode === 'function' && typeof URL.createObjectURL === 'function') {
      try {
        const blob = new Blob([CAPTURE_WORKLET_CODE], { type: 'application/javascript' })
        const blobUrl = URL.createObjectURL(blob)
        this.workletBlobUrl = blobUrl
        await ctx.audioWorklet.addModule(blobUrl)
        if (this.closing || this.disposed) return
        const worklet = new AudioWorkletNode(ctx, 'piframe-pcm-capture')
        worklet.port.onmessage = (evt: MessageEvent) => {
          if (evt.data instanceof Float32Array) {
            onAudioSamples(evt.data)
          }
        }
        source.connect(worklet)
        worklet.connect(muteSink)
        this.workletNode = worklet
        return
      } catch {
        // Fall through to ScriptProcessorNode if AudioWorklet loading is blocked.
      }
    }

    if (typeof ctx.createScriptProcessor === 'function') {
      const processor = ctx.createScriptProcessor(2048, 1, 1)
      processor.onaudioprocess = (evt: AudioProcessingEvent) => {
        const channel = evt.inputBuffer.getChannelData(0)
        onAudioSamples(channel)
      }
      source.connect(processor)
      processor.connect(muteSink)
      this.scriptNode = processor
    }
  }

  private async handleIncomingFrame(raw: unknown, onSetupComplete: () => void): Promise<void> {
    if (this.disposed) return
    let text: string
    if (typeof raw === 'string') {
      text = raw
    } else if (typeof Blob !== 'undefined' && raw instanceof Blob) {
      text = await raw.text()
    } else if (raw instanceof ArrayBuffer) {
      text = new TextDecoder().decode(raw)
    } else {
      return
    }
    if (this.disposed) return

    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return
    }
    if (!isRecord(parsed)) return

    if ('setupComplete' in parsed) {
      onSetupComplete()
      return
    }

    if (isRecord(parsed.serverContent)) {
      this.handleServerContent(parsed.serverContent)
    }

    if (isRecord(parsed.toolCall)) {
      this.handleToolCall(parsed.toolCall)
    }

    if (isRecord(parsed.toolCallCancellation)) {
      const ids = Array.isArray(parsed.toolCallCancellation.ids)
        ? parsed.toolCallCancellation.ids
        : []
      for (const id of ids) {
        if (typeof id === 'string' && id.trim().length > 0) {
          this.emit({ type: 'delegation_cancelled', delegationId: id.trim() })
        }
      }
    }

    if (isRecord(parsed.goAway)) {
      this.emit({
        type: 'error',
        message: 'Gemini Live session is ending soon.'
      })
    }
  }

  private handleServerContent(content: Record<string, unknown>): void {
    if (this.closing) return

    if (content.interrupted === true) {
      this.flushPlaybackQueue()
    }

    if (isRecord(content.inputTranscription) && typeof content.inputTranscription.text === 'string') {
      const delta = content.inputTranscription.text
      if (delta.length > 0) {
        const now = Math.max(this.nowOffsetMs(), this.lastInputTranscriptEndMs)
        const endMs = now + 20
        this.lastInputTranscriptEndMs = endMs
        this.emit({
          type: 'input_transcript_delta',
          eventId: `gemini-in-${++this.transcriptSeq}`,
          delta,
          startMs: now,
          endMs
        })
      }
    }

    if (
      isRecord(content.outputTranscription) &&
      typeof content.outputTranscription.text === 'string'
    ) {
      const delta = content.outputTranscription.text
      if (delta.length > 0) {
        const now = Math.max(this.nowOffsetMs(), this.lastOutputTranscriptEndMs)
        const endMs = now + 20
        this.lastOutputTranscriptEndMs = endMs
        this.emit({
          type: 'output_transcript_delta',
          eventId: `gemini-out-${++this.transcriptSeq}`,
          delta,
          startMs: now,
          endMs
        })
      }
    }

    if (isRecord(content.modelTurn) && Array.isArray(content.modelTurn.parts)) {
      for (const part of content.modelTurn.parts) {
        if (!isRecord(part) || !isRecord(part.inlineData)) continue
        const mime =
          typeof part.inlineData.mimeType === 'string' ? part.inlineData.mimeType : ''
        const data = typeof part.inlineData.data === 'string' ? part.inlineData.data : ''
        if (data && mime.toLowerCase().startsWith('audio/pcm')) {
          this.enqueuePcmPlayback(data, parseSampleRateFromMime(mime))
        }
      }
    }
  }

  private handleToolCall(toolCall: Record<string, unknown>): void {
    if (this.closing) return
    const calls = Array.isArray(toolCall.functionCalls) ? toolCall.functionCalls : []
    for (const call of calls) {
      if (!isRecord(call)) continue
      const id = typeof call.id === 'string' && call.id.trim() ? call.id.trim() : ''
      const name = typeof call.name === 'string' ? call.name : ''
      if (!id || name !== 'delegate_to_agent') continue
      const args = isRecord(call.args) ? call.args : {}
      const task = typeof args.task === 'string' ? args.task.trim() : ''
      this.emit({
        type: 'delegation_created',
        delegationId: id,
        offsetMs: this.nowOffsetMs(),
        ...(task ? { task } : {})
      })
    }
  }

  private enqueuePcmPlayback(base64Pcm: string, sampleRate: number): void {
    const ctx = this.audioCtx
    const target = this.playbackGain
    if (!ctx || !target || this.closing || this.disposed) return
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {})
    }
    try {
      const floatSamples = base64ToPcm16Float32(base64Pcm)
      if (floatSamples.length === 0) return
      const buffer = ctx.createBuffer(1, floatSamples.length, sampleRate)
      buffer.copyToChannel(floatSamples, 0)
      const source = ctx.createBufferSource()
      source.buffer = buffer
      source.connect(target)
      const startTime = Math.max(ctx.currentTime + 0.01, this.nextPlaybackTime)
      this.nextPlaybackTime = startTime + buffer.duration
      this.activePlaybackSources.add(source)
      source.onended = () => {
        this.activePlaybackSources.delete(source)
      }
      source.start(startTime)
    } catch {
      // Ignore malformed audio chunks.
    }
  }

  flushPlaybackQueue(): void {
    for (const source of [...this.activePlaybackSources]) {
      try {
        source.stop()
      } catch {
        // Ignore already-stopped sources.
      }
      try {
        source.disconnect()
      } catch {
        // Ignore disconnect errors.
      }
    }
    this.activePlaybackSources.clear()
    this.nextPlaybackTime = this.audioCtx ? this.audioCtx.currentTime : 0
    this.smoothedOutput = 0
  }

  private teardown(reason?: string): void {
    if (this.disposed) return
    const wasStarted = this.started
    this.disposed = true
    this.closing = true
    this.isConnected = false
    this.pcmAccum = []

    this.flushPlaybackQueue()

    if (this.ws) {
      this.ws.onopen = null
      this.ws.onmessage = null
      this.ws.onerror = null
      this.ws.onclose = null
      try {
        if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
          this.ws.close(1000)
        }
      } catch {
        // Ignore close errors.
      }
      this.ws = undefined
    }

    if (this.workletNode) {
      this.workletNode.port.onmessage = null
      try {
        this.workletNode.disconnect()
      } catch {
        // Ignore disconnect errors.
      }
      this.workletNode = undefined
    }

    if (this.scriptNode) {
      this.scriptNode.onaudioprocess = null
      try {
        this.scriptNode.disconnect()
      } catch {
        // Ignore disconnect errors.
      }
      this.scriptNode = undefined
    }

    if (this.workletBlobUrl) {
      try {
        URL.revokeObjectURL(this.workletBlobUrl)
      } catch {
        // Ignore revoke errors.
      }
      this.workletBlobUrl = undefined
    }

    try {
      this.localSource?.disconnect()
      this.muteSinkGain?.disconnect()
      this.playbackGain?.disconnect()
      this.playbackAnalyser?.disconnect()
    } catch {
      // Ignore disconnect errors.
    }
    this.localSource = undefined
    this.localAnalyser = undefined
    this.muteSinkGain = undefined
    this.playbackGain = undefined
    this.playbackAnalyser = undefined

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.onended = null
        track.stop()
      }
      this.localStream = undefined
      this.localTrack = undefined
    }

    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {})
      this.audioCtx = undefined
    }

    if (wasStarted) {
      this.emit({ type: 'disconnected', reason })
    }
  }
}
