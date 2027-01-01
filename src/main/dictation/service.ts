/**
 * Main-process multi-provider chat dictation coordinator and IPC handlers:
 * `dictation:listProviders`, `dictation:begin`, `dictation:connect`,
 * `dictation:transcribe`, `dictation:end`, and push `dictation:ended`.
 */

import { ipcMain, net, systemPreferences, type WebContents } from 'electron'
import { IPC_CHANNELS } from '../../shared/ipc'
import type {
  DictationBeginResult,
  DictationConnectArgs,
  DictationConnectResult,
  DictationProviderInfo,
  DictationTranscribeArgs,
  DictationTranscribeResult,
  DictationTransportKind,
  ProjectSettings
} from '../../shared/types'
import { holdMic } from '../voice/mic'
import {
  validTranscriptionOffer,
  type DictationAuthResolver,
  type DictationProvider
} from './provider'
import { DictationProviderRegistry } from './registry'

export interface DictationNavigationEvent {
  isMainFrame: boolean
  isSameDocument: boolean
}

export interface DictationSender {
  readonly id: number
  isDestroyed(): boolean
  send(channel: string, ...args: unknown[]): void
  once(event: 'destroyed' | 'render-process-gone', listener: () => void): unknown
  on(event: 'did-start-navigation', listener: (event: DictationNavigationEvent) => void): unknown
  removeListener(event: 'destroyed' | 'render-process-gone', listener: () => void): unknown
  removeListener(
    event: 'did-start-navigation',
    listener: (event: DictationNavigationEvent) => void
  ): unknown
}

export interface DictationServiceDeps {
  registry?: DictationProviderRegistry
  getAuth: () => Promise<DictationAuthResolver | null>
  getSettings: () => ProjectSettings | null
  askMicPermission?: () => Promise<boolean>
  platform?: NodeJS.Platform
}

interface ActiveDictationCapture {
  id: string
  sender: DictationSender
  provider: DictationProvider
  model: string
  transport: DictationTransportKind
  controller: AbortController
  inFlight: boolean
  release: () => void
}

const VALID_CAPTURE_ID = /^[\w-]{1,64}$/
const MAX_DICTATION_AUDIO_BYTES = 20 * 1024 * 1024 // 20 MB

function normalizeAudioBytes(input: unknown): Uint8Array | null {
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) {
    const view = input as ArrayBufferView
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  }
  return null
}

export class DictationService {
  private readonly registry: DictationProviderRegistry
  private readonly deps: DictationServiceDeps
  private active: ActiveDictationCapture | undefined

  constructor(deps: DictationServiceDeps) {
    this.deps = deps
    this.registry =
      deps.registry ??
      new DictationProviderRegistry(undefined, (url, options) => net.fetch(url as string, options))
  }

  async listProviders(): Promise<DictationProviderInfo[]> {
    const auth = await this.deps.getAuth()
    return this.registry.listInfo(auth)
  }

  isActive(): boolean {
    return this.active !== undefined
  }

  async begin(
    sender: DictationSender,
    isMainFrame: boolean,
    id: string
  ): Promise<DictationBeginResult> {
    if (!isMainFrame || typeof id !== 'string' || !VALID_CAPTURE_ID.test(id)) {
      throw new Error('Invalid dictation request.')
    }

    const auth = await this.deps.getAuth()
    if (!auth) {
      throw new Error('Add a transcription-capable provider API key in Settings to dictate.')
    }

    const settings = this.deps.getSettings()
    const preferredProviderId = settings?.dictationProvider ?? null
    const resolved = await this.registry.resolveAvailable(auth, preferredProviderId, {
      fallbackOnUnavailable: true
    })
    if (!resolved.provider) {
      throw new Error(resolved.reason)
    }

    const provider = resolved.provider
    const requestedModel = settings?.dictationModel ?? null
    const selectedModelOption =
      (requestedModel ? provider.models.find((m) => m.id === requestedModel) : undefined) ??
      provider.models.find((m) => m.id === provider.defaultModel) ??
      provider.models[0]!

    const releaseMic = holdMic(sender.id)
    const ended = (): void => {
      if (this.active === capture) {
        this.stop(true)
      }
    }
    const onNavigate = (navEvent: DictationNavigationEvent): void => {
      if (navEvent.isMainFrame && !navEvent.isSameDocument) {
        ended()
      }
    }

    const capture: ActiveDictationCapture = {
      id,
      sender,
      provider,
      model: selectedModelOption.id,
      transport: selectedModelOption.transport,
      controller: new AbortController(),
      inFlight: false,
      release: () => {
        releaseMic()
        sender.removeListener('destroyed', ended)
        sender.removeListener('render-process-gone', ended)
        sender.removeListener('did-start-navigation', onNavigate)
      }
    }

    this.active = capture
    sender.once('destroyed', ended)
    sender.once('render-process-gone', ended)
    sender.on('did-start-navigation', onNavigate)

    const platform = this.deps.platform ?? process.platform
    const askMicPermission =
      this.deps.askMicPermission ?? (() => systemPreferences.askForMediaAccess('microphone'))

    try {
      if (platform === 'darwin' && !(await askMicPermission())) {
        throw new Error('Allow microphone access for piframe in System Settings.')
      }
      if (this.active !== capture) {
        throw new Error('Dictation ended.')
      }
      return {
        ok: true,
        providerId: provider.id,
        model: capture.model,
        transport: capture.transport
      }
    } catch (error) {
      if (this.active === capture) {
        this.stop(false)
      }
      throw error
    }
  }

  async connect(
    sender: DictationSender,
    id: string,
    args?: DictationConnectArgs
  ): Promise<DictationConnectResult> {
    const capture = this.active
    if (!capture || capture.sender !== sender || capture.id !== id || capture.inFlight) {
      throw new Error('Invalid dictation connection.')
    }
    if (capture.transport === 'batch-audio' || !capture.provider.connect) {
      throw new Error(`Dictation provider '${capture.provider.name}' does not use live signaling.`)
    }
    if (capture.transport === 'webrtc-sdp' && !validTranscriptionOffer(args?.offerSdp)) {
      throw new Error('Invalid dictation connection.')
    }

    capture.inFlight = true
    try {
      const auth = await this.deps.getAuth()
      if (!auth) {
        throw new Error('Add a transcription-capable provider API key in Settings to dictate.')
      }
      const connected = await capture.provider.connect(
        auth,
        {
          model: capture.model,
          ...(args?.offerSdp !== undefined ? { offerSdp: args.offerSdp } : {})
        },
        capture.controller.signal
      )
      if (connected.transport === 'webrtc-sdp') {
        return {
          transport: 'webrtc-sdp',
          answerSdp: connected.answerSdp,
          providerId: capture.provider.id,
          model: capture.model
        }
      }
      return {
        transport: 'websocket-pcm',
        url: connected.url,
        ...(connected.protocols ? { protocols: connected.protocols } : {}),
        protocol: connected.protocol,
        sampleRate: connected.sampleRate,
        providerId: capture.provider.id,
        model: capture.model
      }
    } finally {
      if (this.active === capture) {
        capture.inFlight = false
      }
    }
  }

  async transcribe(
    sender: DictationSender,
    id: string,
    args: DictationTranscribeArgs
  ): Promise<DictationTranscribeResult> {
    const capture = this.active
    if (!capture || capture.sender !== sender || capture.id !== id || capture.inFlight) {
      throw new Error('Invalid dictation transcription request.')
    }
    if (capture.transport !== 'batch-audio' || !capture.provider.transcribe) {
      throw new Error(
        `Dictation provider '${capture.provider.name}' does not accept clip transcription for model '${capture.model}'.`
      )
    }

    const audio = normalizeAudioBytes(args?.audio)
    if (!audio || audio.byteLength === 0) {
      throw new Error('No audio was captured to transcribe.')
    }
    if (audio.byteLength > MAX_DICTATION_AUDIO_BYTES) {
      throw new Error('Recorded audio exceeds the 20 MB transcription limit.')
    }

    const mimeType =
      typeof args?.mimeType === 'string' && args.mimeType.trim().length > 0
        ? args.mimeType.trim()
        : 'audio/wav'
    const filename =
      typeof args?.filename === 'string' && /^[\w.-]{1,64}$/.test(args.filename.trim())
        ? args.filename.trim()
        : 'dictation.wav'

    capture.inFlight = true
    try {
      const auth = await this.deps.getAuth()
      if (!auth) {
        throw new Error('Add a transcription-capable provider API key in Settings to dictate.')
      }
      const result = await capture.provider.transcribe(
        auth,
        {
          model: capture.model,
          audio,
          mimeType,
          filename
        },
        capture.controller.signal
      )
      return {
        text: result.text,
        providerId: capture.provider.id,
        model: capture.model
      }
    } finally {
      if (this.active === capture) {
        this.stop(false)
      }
    }
  }

  end(sender: DictationSender, id: string): void {
    if (this.active?.sender === sender && this.active.id === id) {
      this.stop(false)
    }
  }

  stop(notify = true): void {
    const capture = this.active
    if (!capture) return
    this.active = undefined
    capture.controller.abort()
    capture.release()
    if (notify && !capture.sender.isDestroyed()) {
      capture.sender.send(IPC_CHANNELS.dictation.onEnded)
    }
  }

  registerIpc(): void {
    ipcMain.handle(IPC_CHANNELS.dictation.listProviders, () => this.listProviders())

    ipcMain.handle(IPC_CHANNELS.dictation.begin, (event, id: string) => {
      const sender: WebContents = event.sender
      return this.begin(
        sender as unknown as DictationSender,
        event.senderFrame === sender.mainFrame,
        id
      )
    })

    ipcMain.handle(
      IPC_CHANNELS.dictation.connect,
      (event, id: string, args?: DictationConnectArgs) =>
        this.connect(event.sender as unknown as DictationSender, id, args)
    )

    ipcMain.handle(
      IPC_CHANNELS.dictation.transcribe,
      (event, id: string, args: DictationTranscribeArgs) =>
        this.transcribe(event.sender as unknown as DictationSender, id, args)
    )

    ipcMain.handle(IPC_CHANNELS.dictation.end, (event, id: string) => {
      this.end(event.sender as unknown as DictationSender, id)
    })
  }
}
