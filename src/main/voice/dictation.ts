/**
 * Main-process chat dictation controller and IPC handlers (`dictation:begin`,
 * `dictation:connect`, `dictation:end`, push `dictation:ended`).
 */

import { ipcMain, net, systemPreferences, type WebContents } from 'electron'
import { IPC_CHANNELS } from '../../shared/ipc'
import { holdMic } from './mic'
import type { VoiceAuthResolver } from './provider'
import {
  DEFAULT_TRANSCRIPTION,
  type FetchLike,
  isTranscriptionConfig,
  negotiateTranscription,
  type TranscriptionConfig,
  validTranscriptionOffer
} from './transcription'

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

export interface DictationControllerDeps {
  getAuth: () => Promise<VoiceAuthResolver | null>
  getConfig: () => TranscriptionConfig
  request?: FetchLike
  askMicPermission?: () => Promise<boolean>
  platform?: NodeJS.Platform
}

interface ActiveDictationCapture {
  id: string
  sender: DictationSender
  controller: AbortController
  connecting: boolean
  release: () => void
}

const VALID_CAPTURE_ID = /^[\w-]{1,64}$/

export class DictationController {
  private readonly deps: DictationControllerDeps
  private active: ActiveDictationCapture | undefined

  constructor(deps: DictationControllerDeps) {
    this.deps = deps
  }

  async begin(
    sender: DictationSender,
    isMainFrame: boolean,
    id: string
  ): Promise<{ ok: true }> {
    if (!isMainFrame || typeof id !== 'string' || !VALID_CAPTURE_ID.test(id)) {
      throw new Error('Invalid dictation request.')
    }

    const auth = await this.deps.getAuth()
    const apiKey = auth ? await auth.resolveOpenAiApiKey() : null
    if (!apiKey) {
      const usingOAuth = auth ? await auth.hasOpenAiOAuth() : false
      throw new Error(
        usingOAuth
          ? 'Add an OpenAI API key in Settings to dictate (ChatGPT OAuth does not support Realtime).'
          : 'Add an OpenAI API key in Settings to dictate.'
      )
    }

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
      controller: new AbortController(),
      connecting: false,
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
      return { ok: true }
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
    offerSdp: string
  ): Promise<{ answerSdp: string }> {
    const capture = this.active
    if (
      !capture ||
      capture.sender !== sender ||
      capture.id !== id ||
      capture.connecting ||
      !validTranscriptionOffer(offerSdp)
    ) {
      throw new Error('Invalid dictation connection.')
    }

    capture.connecting = true

    const auth = await this.deps.getAuth()
    const apiKey = auth ? await auth.resolveOpenAiApiKey() : null
    if (!apiKey) {
      throw new Error('Add an OpenAI API key in Settings to dictate.')
    }

    const rawConfig = this.deps.getConfig()
    const config = isTranscriptionConfig(rawConfig) ? rawConfig : DEFAULT_TRANSCRIPTION
    const request: FetchLike =
      this.deps.request ?? ((url, options) => net.fetch(url, options))

    return negotiateTranscription(apiKey, config, offerSdp, request, capture.controller.signal)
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
    ipcMain.handle(IPC_CHANNELS.dictation.begin, (event, id: string) => {
      const sender: WebContents = event.sender
      return this.begin(
        sender as unknown as DictationSender,
        event.senderFrame === sender.mainFrame,
        id
      )
    })

    ipcMain.handle(IPC_CHANNELS.dictation.connect, (event, id: string, offerSdp: string) =>
      this.connect(event.sender as unknown as DictationSender, id, offerSdp)
    )

    ipcMain.handle(IPC_CHANNELS.dictation.end, (event, id: string) => {
      this.end(event.sender as unknown as DictationSender, id)
    })
  }
}
