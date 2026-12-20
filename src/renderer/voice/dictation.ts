/**
 * Renderer-side WebRTC dictation session state machine.
 * One RTCPeerConnection and one manually committed transcription turn per mic press.
 */

export type DictationPhase = 'idle' | 'connecting' | 'listening' | 'finishing'

export interface DictationTransport {
  begin?: (id: string) => Promise<unknown>
  connect: (id: string, offerSdp: string) => Promise<{ answerSdp: string }>
  end?: (id: string) => Promise<void>
  onEnded?: (listener: (id?: string) => void) => () => void
}

export interface DictationCallbacks {
  phase: (phase: DictationPhase) => void
  draft: (text: string) => void
  speech: (audible: boolean) => void
  done: (notice: string) => void
}

const CONNECT_TIMEOUT_MS = 30_000
const LEVEL_POLL_MS = 180
const AUDIO_LEVEL_THRESHOLD = 0.025
const COMMIT_DELAY_MS = 180
const FINALIZE_TIMEOUT_MS = 3_000

/** Creates a DictationTransport backed by the preload `window.piframe.dictation` bridge. */
export function createWindowDictationTransport(): DictationTransport {
  return {
    begin: (id) => window.piframe.dictation.begin(id),
    connect: (id, offerSdp) => window.piframe.dictation.connect(id, offerSdp),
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

/** Manages one WebRTC dictation session from mic capture through final transcription commit. */
export class Dictation {
  readonly id = crypto.randomUUID()
  private readonly transport: DictationTransport
  private readonly limit: number
  private readonly callbacks: DictationCallbacks
  private phase: DictationPhase = 'connecting'
  private captureReleased = false
  private stream?: MediaStream
  private peer?: RTCPeerConnection
  private channel?: RTCDataChannel
  private sender?: RTCRtpSender
  private timer?: ReturnType<typeof setTimeout>
  private commitTimer?: ReturnType<typeof setTimeout>
  private meter?: ReturnType<typeof setInterval>
  private unsubscribe?: () => void
  private readonly fragments = new Map<string, string>()

  constructor(transport: DictationTransport, limit: number, callbacks: DictationCallbacks) {
    this.transport = transport
    this.limit = limit
    this.callbacks = callbacks
  }

  get active(): boolean {
    return this.phase !== 'idle'
  }

  async start(): Promise<void> {
    const { transport } = this
    this.callbacks.phase('connecting')
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
        throw new Error('Microphone access requires a supported browser on HTTPS or localhost.')
      }

      this.unsubscribe = transport.onEnded?.((endedId) => {
        if (endedId === undefined || endedId === this.id) {
          this.close('Dictation ended.')
        }
      })

      await transport.begin?.(this.id)
      if (!this.active) {
        void transport.end?.(this.id).catch(() => {})
        return
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!this.active) {
        for (const track of stream.getTracks()) track.stop()
        return
      }
      this.stream = stream

      const track = stream.getAudioTracks()[0]
      if (!track || track.readyState === 'ended') {
        throw new Error('No working microphone is available.')
      }

      // Mute capture until the oai-events DataChannel opens so early audio is not lost.
      track.enabled = false
      track.onended = () => this.close('Microphone disconnected.')

      const peer = new RTCPeerConnection()
      this.peer = peer
      this.sender = peer.addTrack(track, stream)
      const channel = peer.createDataChannel('oai-events')
      this.channel = channel

      channel.onopen = () => {
        if (this.phase !== 'connecting') return
        if (this.timer !== undefined) {
          clearTimeout(this.timer)
          this.timer = undefined
        }
        this.phase = 'listening'
        track.enabled = true
        this.callbacks.phase(this.phase)
        this.meter = setInterval(() => {
          void this.sampleLevel()
        }, LEVEL_POLL_MS)
      }

      channel.onmessage = (event) => this.receive(event.data)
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
      const { answerSdp } = await transport.connect(this.id, offerSdp)
      if (!this.active) return
      await peer.setRemoteDescription({ type: 'answer', sdp: answerSdp })
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      this.close(
        err.name === 'NotAllowedError'
          ? 'Allow microphone access to dictate a message.'
          : cleanIpcErrorMessage(err.message)
      )
    }
  }

  stop(): void {
    if (this.phase === 'connecting') {
      this.close('')
      return
    }
    if (this.phase !== 'listening') return

    this.phase = 'finishing'
    this.releaseCapture()
    this.callbacks.speech(false)
    this.callbacks.phase(this.phase)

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
      FINALIZE_TIMEOUT_MS
    )
  }

  close(notice = ''): void {
    if (!this.active) return
    this.phase = 'idle'

    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    if (this.commitTimer !== undefined) {
      clearTimeout(this.commitTimer)
      this.commitTimer = undefined
    }

    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.releaseCapture()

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

    this.sender = undefined
    this.callbacks.done(notice)
  }

  private async sampleLevel(): Promise<void> {
    try {
      const stats = await this.sender?.getStats()
      if (this.phase !== 'listening') return
      stats?.forEach((stat: unknown) => {
        if (!isRecord(stat)) return
        if (stat.type === 'media-source' && stat.kind === 'audio' && typeof stat.audioLevel === 'number') {
          this.callbacks.speech(stat.audioLevel > AUDIO_LEVEL_THRESHOLD)
        }
      })
    } catch {
      // Metering is optional if audio-source stats are unavailable.
    }
  }

  private receive(raw: unknown): void {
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
      .filter((fragment) => fragment.length > 0)
      .join(' ')
      .trimStart()
    this.callbacks.draft(joined.slice(0, this.limit))

    if (completed && this.phase === 'finishing') {
      this.close('')
    } else if (joined.length >= this.limit) {
      this.stop()
    }
  }

  private releaseCapture(): void {
    if (this.meter !== undefined) {
      clearInterval(this.meter)
      this.meter = undefined
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null
        track.stop()
      }
      this.stream = undefined
    }
    if (!this.captureReleased) {
      this.captureReleased = true
      void this.transport.end?.(this.id).catch(() => {})
    }
  }
}
