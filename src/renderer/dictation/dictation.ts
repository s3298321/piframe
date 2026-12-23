/**
 * Renderer-side unified dictation session state machine supporting all three provider transports:
 * - `webrtc-sdp` (OpenAI Realtime live streaming transcription)
 * - `websocket-pcm` (Mistral Voxtral Realtime live streaming transcription via ephemeral `rt_*` token)
 * - `batch-audio` (Local 16kHz PCM16 -> WAV capture with live RMS speech metering & main-process upload)
 */

import type {
  DictationBeginResult,
  DictationConnectArgs,
  DictationConnectResult,
  DictationTranscribeArgs,
  DictationTranscribeResult,
  DictationTransportKind
} from '@shared/types'
import { computeRms, downsampleToPcm16, encodePcm16ToWav, pcm16ToBase64 } from './wav'

export type DictationPhase = 'idle' | 'connecting' | 'listening' | 'finishing'

export interface DictationTransport {
  begin: (id: string) => Promise<DictationBeginResult>
  connect?: (id: string, args?: DictationConnectArgs) => Promise<DictationConnectResult>
  transcribe?: (id: string, args: DictationTranscribeArgs) => Promise<DictationTranscribeResult>
  end?: (id: string) => Promise<void>
  onEnded?: (listener: (id?: string) => void) => () => void
}

export interface DictationCallbacks {
  phase: (phase: DictationPhase) => void
  draft: (text: string) => void
  speech: (audible: boolean) => void
  done: (notice: string) => void
}

export interface DictationRuntimeOptions {
  createWebSocket?: (url: string, protocols?: string[]) => WebSocket
}

const CONNECT_TIMEOUT_MS = 30_000
const LEVEL_POLL_MS = 180
const WEBRTC_AUDIO_LEVEL_THRESHOLD = 0.025
const PCM_SPEECH_RMS_THRESHOLD = 0.018
const COMMIT_DELAY_MS = 180
const WEBRTC_FINALIZE_TIMEOUT_MS = 3_000
const WS_FINALIZE_TIMEOUT_MS = 5_000
const DEFAULT_PCM_SAMPLE_RATE = 16_000
const WS_CHUNK_SAMPLES = 1_600 // 100ms at 16kHz
const MAX_BATCH_SECONDS = 300 // 5 minutes (~9.6 MB WAV at 16kHz mono PCM16)

const DICTATION_WORKLET_CODE = `
class PiframeDictationPcmProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      this.port.postMessage(new Float32Array(input[0]));
    }
    return true;
  }
}
registerProcessor('piframe-dictation-pcm', PiframeDictationPcmProcessor);
`

/** Creates a DictationTransport backed by the preload `window.piframe.dictation` bridge. */
export function createWindowDictationTransport(): DictationTransport {
  return {
    begin: (id) => window.piframe.dictation.begin(id),
    connect: (id, args) => window.piframe.dictation.connect(id, args),
    transcribe: (id, args) => window.piframe.dictation.transcribe(id, args),
    end: (id) => window.piframe.dictation.end(id),
    onEnded: (listener) => window.piframe.dictation.onEnded(() => listener())
  }
}

const IPC_ERROR_PREFIX_RE = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/

function cleanIpcErrorMessage(message: string): string {
  return message.replace(IPC_ERROR_PREFIX_RE, '').trim()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Manages one dictation session from mic capture through final transcription commit. */
export class Dictation {
  readonly id = crypto.randomUUID()
  private readonly transport: DictationTransport
  private readonly limit: number
  private readonly callbacks: DictationCallbacks
  private readonly runtime: DictationRuntimeOptions

  private phase: DictationPhase = 'connecting'
  private mode: DictationTransportKind = 'batch-audio'
  private captureReleased = false
  private remoteEnded = false
  private stream?: MediaStream

  // WebRTC state (`webrtc-sdp`)
  private peer?: RTCPeerConnection
  private channel?: RTCDataChannel
  private sender?: RTCRtpSender
  private meter?: ReturnType<typeof setInterval>
  private readonly fragments = new Map<string, string>()

  // WebSocket / PCM capture state (`websocket-pcm` & `batch-audio`)
  private ws?: WebSocket
  private wsSampleRate = DEFAULT_PCM_SAMPLE_RATE
  private wsTranscript = ''
  private wsPcmAccum: number[] = []
  private audioCtx?: AudioContext
  private audioSource?: MediaStreamAudioSourceNode
  private workletNode?: AudioWorkletNode
  private scriptNode?: ScriptProcessorNode
  private workletBlobUrl?: string
  private muteSinkGain?: GainNode
  private pcmChunks: Int16Array[] = []
  private totalBatchSamples = 0

  // Shared timers & listeners
  private timer?: ReturnType<typeof setTimeout>
  private commitTimer?: ReturnType<typeof setTimeout>
  private unsubscribe?: () => void

  constructor(
    transport: DictationTransport,
    limit: number,
    callbacks: DictationCallbacks,
    runtime: DictationRuntimeOptions = {}
  ) {
    this.transport = transport
    this.limit = limit
    this.callbacks = callbacks
    this.runtime = runtime
  }

  get active(): boolean {
    return this.phase !== 'idle'
  }

  async start(): Promise<void> {
    const { transport } = this
    this.callbacks.phase('connecting')
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Microphone access requires a supported browser on HTTPS or localhost.')
      }

      this.unsubscribe = transport.onEnded?.((endedId) => {
        if (endedId === undefined || endedId === this.id) {
          this.remoteEnded = true
          this.close('Dictation ended.')
        }
      })

      const started = await transport.begin(this.id)
      if (!this.active) {
        this.releaseRemoteCapture()
        return
      }
      this.mode = started.transport

      if (this.mode === 'webrtc-sdp' && typeof RTCPeerConnection === 'undefined') {
        throw new Error('Live WebRTC dictation requires a supported browser.')
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!this.active) {
        for (const track of stream.getTracks()) track.stop()
        this.releaseRemoteCapture()
        return
      }
      this.stream = stream

      const track = stream.getAudioTracks()[0]
      if (!track || track.readyState === 'ended') {
        throw new Error('No working microphone is available.')
      }

      track.onended = () => this.close('Microphone disconnected.')

      if (this.mode === 'webrtc-sdp') {
        await this.startWebRtc(stream, track)
      } else if (this.mode === 'websocket-pcm') {
        await this.startWebSocket(stream)
      } else {
        await this.startBatchAudio(stream)
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      this.close(
        err.name === 'NotAllowedError'
          ? 'Allow microphone access to dictate a message.'
          : cleanIpcErrorMessage(err.message)
      )
    }
  }

  private async startWebRtc(stream: MediaStream, track: MediaStreamTrack): Promise<void> {
    if (!this.transport.connect) {
      throw new Error('WebRTC dictation transport is unavailable.')
    }

    // Mute capture until the oai-events DataChannel opens so early audio is not lost.
    track.enabled = false

    const peer = new RTCPeerConnection()
    this.peer = peer
    this.sender = peer.addTrack(track, stream)
    const channel = peer.createDataChannel('oai-events')
    this.channel = channel

    channel.onopen = () => {
      if (this.phase !== 'connecting') return
      this.clearTimer()
      this.phase = 'listening'
      track.enabled = true
      this.callbacks.phase(this.phase)
      this.meter = setInterval(() => {
        void this.sampleWebRtcLevel()
      }, LEVEL_POLL_MS)
    }

    channel.onmessage = (event) => this.receiveWebRtc(event.data)
    channel.onclose = () => this.close('Dictation disconnected. Your draft is available.')
    peer.onconnectionstatechange = () => {
      if (
        peer.connectionState === 'disconnected' ||
        peer.connectionState === 'failed' ||
        peer.connectionState === 'closed'
      ) {
        this.close('Dictation disconnected. Your draft is available.')
      }
    }

    this.timer = setTimeout(
      () => this.close('The microphone connection timed out. Try again.'),
      CONNECT_TIMEOUT_MS
    )

    const offer = await peer.createOffer()
    if (!this.active) return
    await peer.setLocalDescription(offer)
    if (!this.active) return

    const offerSdp = peer.localDescription?.sdp ?? offer.sdp ?? ''
    const result = await this.transport.connect(this.id, { offerSdp })
    if (!this.active) return
    if (result.transport !== 'webrtc-sdp') {
      throw new Error('Unexpected dictation transport response.')
    }
    await peer.setRemoteDescription({ type: 'answer', sdp: result.answerSdp })
  }

  private async startWebSocket(stream: MediaStream): Promise<void> {
    if (!this.transport.connect) {
      throw new Error('WebSocket dictation transport is unavailable.')
    }

    const connected = await this.transport.connect(this.id)
    if (!this.active) return
    if (connected.transport !== 'websocket-pcm') {
      throw new Error('Unexpected dictation transport response.')
    }

    this.wsSampleRate = connected.sampleRate || DEFAULT_PCM_SAMPLE_RATE
    const createWs =
      this.runtime.createWebSocket ??
      ((url: string, protocols?: string[]) =>
        protocols && protocols.length > 0 ? new WebSocket(url, protocols) : new WebSocket(url))

    const ws = createWs(connected.url, connected.protocols)
    this.ws = ws

    this.timer = setTimeout(
      () => this.close('The microphone connection timed out. Try again.'),
      CONNECT_TIMEOUT_MS
    )

    ws.onopen = () => {
      if (this.phase !== 'connecting') return
      this.clearTimer()
      try {
        ws.send(
          JSON.stringify({
            type: 'session.update',
            session: {
              audio_format: {
                encoding: 'pcm_s16le',
                sample_rate: this.wsSampleRate
              }
            }
          })
        )
      } catch {
        this.close('Dictation disconnected. Your draft is available.')
        return
      }

      void this.attachPcmCapture(stream, (frame, sampleRate) => {
        if (this.phase !== 'listening') return
        this.callbacks.speech(computeRms(frame) > PCM_SPEECH_RMS_THRESHOLD)
        const pcm = downsampleToPcm16(frame, sampleRate, this.wsSampleRate)
        for (let i = 0; i < pcm.length; i += 1) {
          this.wsPcmAccum.push(pcm[i]!)
        }
        while (this.wsPcmAccum.length >= WS_CHUNK_SAMPLES) {
          const slice = Int16Array.from(this.wsPcmAccum.splice(0, WS_CHUNK_SAMPLES))
          this.sendWsAudioChunk(slice)
        }
      })
        .then(() => {
          if (this.phase !== 'connecting') return
          this.phase = 'listening'
          this.callbacks.phase(this.phase)
        })
        .catch((err) => {
          const error = err instanceof Error ? err : new Error(String(err))
          this.close(cleanIpcErrorMessage(error.message))
        })
    }

    ws.onmessage = (event) => this.receiveWebSocket(event.data)
    ws.onerror = () => {
      if (this.active) {
        this.close('Dictation disconnected. Your draft is available.')
      }
    }
    ws.onclose = () => {
      if (this.active) {
        this.close(
          this.phase === 'finishing'
            ? ''
            : 'Dictation disconnected. Your draft is available.'
        )
      }
    }
  }

  private async startBatchAudio(stream: MediaStream): Promise<void> {
    if (!this.transport.transcribe) {
      throw new Error('Clip dictation transport is unavailable.')
    }

    const maxSamples = DEFAULT_PCM_SAMPLE_RATE * MAX_BATCH_SECONDS
    await this.attachPcmCapture(stream, (frame, sampleRate) => {
      if (this.phase !== 'listening') return
      this.callbacks.speech(computeRms(frame) > PCM_SPEECH_RMS_THRESHOLD)
      const pcm = downsampleToPcm16(frame, sampleRate, DEFAULT_PCM_SAMPLE_RATE)
      if (pcm.length === 0) return
      this.pcmChunks.push(pcm)
      this.totalBatchSamples += pcm.length
      if (this.totalBatchSamples >= maxSamples) {
        this.stop()
      }
    })

    if (!this.active) return
    this.phase = 'listening'
    this.callbacks.phase(this.phase)
  }

  private async attachPcmCapture(
    stream: MediaStream,
    onFrame: (samples: Float32Array, inputSampleRate: number) => void
  ): Promise<void> {
    const AudioCtx =
      typeof AudioContext !== 'undefined'
        ? AudioContext
        : (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) {
      throw new Error('Audio capture is not supported in this browser.')
    }

    const audioCtx = new AudioCtx()
    this.audioCtx = audioCtx
    if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
      await audioCtx.resume().catch(() => undefined)
    }

    const source = audioCtx.createMediaStreamSource(stream)
    this.audioSource = source

    const muteSink = audioCtx.createGain()
    muteSink.gain.value = 0
    muteSink.connect(audioCtx.destination)
    this.muteSinkGain = muteSink

    let usedWorklet = false
    if (
      audioCtx.audioWorklet &&
      typeof audioCtx.audioWorklet.addModule === 'function' &&
      typeof AudioWorkletNode !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      try {
        const blob = new Blob([DICTATION_WORKLET_CODE], { type: 'application/javascript' })
        const blobUrl = URL.createObjectURL(blob)
        this.workletBlobUrl = blobUrl
        await audioCtx.audioWorklet.addModule(blobUrl)
        if (!this.active) return
        const node = new AudioWorkletNode(audioCtx, 'piframe-dictation-pcm')
        this.workletNode = node
        node.port.onmessage = (event: MessageEvent<Float32Array>) => {
          if (event.data instanceof Float32Array) {
            onFrame(event.data, audioCtx.sampleRate)
          }
        }
        source.connect(node)
        node.connect(muteSink)
        usedWorklet = true
      } catch {
        if (this.workletBlobUrl) {
          URL.revokeObjectURL(this.workletBlobUrl)
          this.workletBlobUrl = undefined
        }
      }
    }

    if (!usedWorklet && typeof audioCtx.createScriptProcessor === 'function') {
      const processor = audioCtx.createScriptProcessor(2048, 1, 1)
      this.scriptNode = processor
      processor.onaudioprocess = (event: AudioProcessingEvent) => {
        const input = event.inputBuffer.getChannelData(0)
        if (input && input.length > 0) {
          onFrame(new Float32Array(input), audioCtx.sampleRate)
        }
      }
      source.connect(processor)
      processor.connect(muteSink)
    }
  }

  private sendWsAudioChunk(chunk: Int16Array): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
    try {
      this.ws.send(
        JSON.stringify({
          type: 'input_audio.append',
          audio: pcm16ToBase64(chunk)
        })
      )
    } catch {
      this.close('Dictation disconnected. Your draft is available.')
    }
  }

  stop(): void {
    if (this.phase === 'connecting') {
      this.close('')
      return
    }
    if (this.phase !== 'listening') return

    this.phase = 'finishing'
    this.callbacks.speech(false)
    this.callbacks.phase(this.phase)

    if (this.mode === 'webrtc-sdp') {
      this.releaseLocalAudio()
      this.releaseRemoteCapture()

      // Audio and control use separate WebRTC channels. Let trailing RTP packets
      // arrive before committing, even though the microphone is already released.
      this.commitTimer = setTimeout(() => {
        this.commitTimer = undefined
        if (!this.active) return
        try {
          this.channel?.send(JSON.stringify({ type: 'input_audio_buffer.commit' }))
        } catch {
          this.close('Dictation disconnected. Your draft is available.')
        }
      }, COMMIT_DELAY_MS)

      this.timer = setTimeout(
        () => this.close('Final text was delayed. You can edit your draft.'),
        WEBRTC_FINALIZE_TIMEOUT_MS
      )
      return
    }

    if (this.mode === 'websocket-pcm') {
      this.releaseLocalAudio()
      this.releaseRemoteCapture()

      if (this.wsPcmAccum.length > 0) {
        const tail = Int16Array.from(this.wsPcmAccum.splice(0, this.wsPcmAccum.length))
        this.sendWsAudioChunk(tail)
      }
      try {
        this.ws?.send(JSON.stringify({ type: 'input_audio.end' }))
      } catch {
        this.close('Dictation disconnected. Your draft is available.')
        return
      }

      this.timer = setTimeout(
        () => this.close('Final text was delayed. You can edit your draft.'),
        WS_FINALIZE_TIMEOUT_MS
      )
      return
    }

    // `batch-audio`: release local microphone immediately, keep main-process capture active
    // until `transcribe` finishes (main process cleans up on completion).
    this.releaseLocalAudio()
    const chunks = this.pcmChunks
    this.pcmChunks = []

    if (chunks.length === 0 || this.totalBatchSamples === 0) {
      this.close('')
      return
    }

    const wavBytes = encodePcm16ToWav(chunks, DEFAULT_PCM_SAMPLE_RATE)
    const transcribe = this.transport.transcribe
    if (!transcribe) {
      this.close('Clip dictation transport is unavailable.')
      return
    }

    void transcribe(this.id, {
      audio: wavBytes,
      mimeType: 'audio/wav',
      filename: 'dictation.wav'
    })
      .then((result) => {
        if (!this.active) return
        this.remoteEnded = true
        const text = result.text.trim().slice(0, this.limit)
        if (text) {
          this.callbacks.draft(text)
        }
        this.close('')
      })
      .catch((err) => {
        if (!this.active) return
        this.remoteEnded = true
        const error = err instanceof Error ? err : new Error(String(err))
        this.close(cleanIpcErrorMessage(error.message))
      })
  }

  close(notice = ''): void {
    if (!this.active) return
    this.phase = 'idle'

    this.clearTimer()
    if (this.commitTimer !== undefined) {
      clearTimeout(this.commitTimer)
      this.commitTimer = undefined
    }

    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.releaseLocalAudio()
    this.releaseRemoteCapture()

    if (this.channel) {
      this.channel.onopen = null
      this.channel.onmessage = null
      this.channel.onclose = null
      try {
        this.channel.close()
      } catch {
        // Ignore close errors during teardown.
      }
      this.channel = undefined
    }

    if (this.peer) {
      this.peer.onconnectionstatechange = null
      try {
        this.peer.close()
      } catch {
        // Ignore close errors during teardown.
      }
      this.peer = undefined
    }

    if (this.ws) {
      this.ws.onopen = null
      this.ws.onmessage = null
      this.ws.onerror = null
      this.ws.onclose = null
      try {
        this.ws.close()
      } catch {
        // Ignore close errors during teardown.
      }
      this.ws = undefined
    }

    this.sender = undefined
    this.pcmChunks = []
    this.wsPcmAccum = []
    this.callbacks.done(notice)
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  private async sampleWebRtcLevel(): Promise<void> {
    try {
      const stats = await this.sender?.getStats()
      if (this.phase !== 'listening') return
      stats?.forEach((stat: unknown) => {
        if (!isRecord(stat)) return
        if (
          stat.type === 'media-source' &&
          stat.kind === 'audio' &&
          typeof stat.audioLevel === 'number'
        ) {
          this.callbacks.speech(stat.audioLevel > WEBRTC_AUDIO_LEVEL_THRESHOLD)
        }
      })
    } catch {
      // Metering is optional if audio-source stats are unavailable.
    }
  }

  private receiveWebRtc(raw: unknown): void {
    if (!this.active || typeof raw !== 'string') return

    // Trust boundary: wire JSON from Realtime oai-events DataChannel.
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    if (!isRecord(parsed)) return

    if (
      parsed.type === 'error' ||
      parsed.type === 'conversation.item.input_audio_transcription.failed'
    ) {
      this.close('Transcription could not finish. You can edit the text received so far.')
      return
    }

    if (typeof parsed.item_id !== 'string') return
    const completed = parsed.type === 'conversation.item.input_audio_transcription.completed'
    if (completed && typeof parsed.transcript === 'string') {
      this.fragments.set(parsed.item_id, parsed.transcript)
    } else if (
      parsed.type === 'conversation.item.input_audio_transcription.delta' &&
      typeof parsed.delta === 'string'
    ) {
      this.fragments.set(parsed.item_id, (this.fragments.get(parsed.item_id) ?? '') + parsed.delta)
    } else {
      return
    }

    const joined = Array.from(this.fragments.values())
      .map((part) => part.trim())
      .filter(Boolean)
      .join(' ')
    const text = joined.slice(0, this.limit)
    this.callbacks.draft(text)

    if (joined.length >= this.limit) {
      this.close('Draft reached the character limit.')
    } else if (completed && this.phase === 'finishing') {
      this.close('')
    }
  }

  private receiveWebSocket(raw: unknown): void {
    if (!this.active || typeof raw !== 'string') return

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    if (!isRecord(parsed)) return

    if (parsed.type === 'error') {
      this.close('Transcription could not finish. You can edit the text received so far.')
      return
    }

    if (parsed.type === 'transcription.text.delta') {
      const delta =
        typeof parsed.text === 'string'
          ? parsed.text
          : typeof parsed.delta === 'string'
            ? parsed.delta
            : ''
      if (!delta) return
      this.wsTranscript += delta
      const text = this.wsTranscript.trim().slice(0, this.limit)
      this.callbacks.draft(text)
      if (this.wsTranscript.trim().length >= this.limit) {
        this.close('Draft reached the character limit.')
      }
      return
    }

    if (parsed.type === 'transcription.done') {
      if (typeof parsed.text === 'string' && parsed.text.trim()) {
        this.wsTranscript = parsed.text.trim()
        this.callbacks.draft(this.wsTranscript.slice(0, this.limit))
      }
      if (this.phase === 'finishing') {
        this.close('')
      }
    }
  }

  private releaseLocalAudio(): void {
    if (this.meter !== undefined) {
      clearInterval(this.meter)
      this.meter = undefined
    }

    if (this.workletNode) {
      try {
        this.workletNode.port.onmessage = null
        this.workletNode.disconnect()
      } catch {
        // Ignore teardown errors.
      }
      this.workletNode = undefined
    }

    if (this.scriptNode) {
      try {
        this.scriptNode.onaudioprocess = null
        this.scriptNode.disconnect()
      } catch {
        // Ignore teardown errors.
      }
      this.scriptNode = undefined
    }

    if (this.audioSource) {
      try {
        this.audioSource.disconnect()
      } catch {
        // Ignore teardown errors.
      }
      this.audioSource = undefined
    }

    if (this.muteSinkGain) {
      try {
        this.muteSinkGain.disconnect()
      } catch {
        // Ignore teardown errors.
      }
      this.muteSinkGain = undefined
    }

    if (this.audioCtx) {
      const ctx = this.audioCtx
      this.audioCtx = undefined
      if (typeof ctx.close === 'function') {
        void ctx.close().catch(() => undefined)
      }
    }

    if (this.workletBlobUrl) {
      try {
        URL.revokeObjectURL(this.workletBlobUrl)
      } catch {
        // Ignore revoke errors.
      }
      this.workletBlobUrl = undefined
    }

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null
        track.stop()
      }
      this.stream = undefined
    }
  }

  private releaseRemoteCapture(): void {
    if (this.captureReleased || this.remoteEnded) return
    this.captureReleased = true
    void this.transport.end?.(this.id).catch(() => undefined)
  }
}
