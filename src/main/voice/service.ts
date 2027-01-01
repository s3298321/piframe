/**
 * Main-process voice-to-voice session coordinator and IPC handler.
 * Manages mic lease acquisition, macOS permission checks, provider/model/voice resolution,
 * Pi session context instructions, background child-session delegation, and canonical turn persistence.
 */

import { ipcMain, net, systemPreferences, type WebContents } from 'electron'
import { IPC_CHANNELS } from '../../shared/ipc'
import type {
  MicPermissionResult,
  PiChatMessage,
  ProjectSettings,
  VoiceConnectArgs,
  VoiceConnectResult,
  VoiceDelegationResult,
  VoiceProviderInfo,
  VoiceTurnCommit
} from '../../shared/types'
import type { PiVoiceContext } from '../pi/service'
import { holdMic } from './mic'
import { buildVoiceSystemInstructions } from './prompts'
import type { VoiceAuthResolver } from './provider'
import { VoiceProviderRegistry } from './registry'

const VALID_CAPTURE_ID = /^[\w-]{1,64}$/

export interface VoiceNavigationEvent {
  isMainFrame: boolean
  isSameDocument: boolean
}

export interface VoiceSender {
  id: number
  isDestroyed(): boolean
  send(channel: string, ...args: unknown[]): void
  once(event: 'destroyed' | 'render-process-gone', listener: () => void): unknown
  on(event: 'did-start-navigation', listener: (event: VoiceNavigationEvent) => void): unknown
  removeListener(event: string, listener: (...args: any[]) => void): unknown
}

export interface VoiceServiceDeps {
  registry?: VoiceProviderRegistry
  getAuth: () => Promise<VoiceAuthResolver | null>
  getSettings: () => ProjectSettings | null
  getVoiceContext: (sessionId: string, windowId?: number) => Promise<PiVoiceContext>
  runDelegation: (
    sessionId: string,
    callId: string,
    task: string
  ) => Promise<VoiceDelegationResult>
  cancelDelegation: (sessionId: string, callId?: string) => Promise<void>
  commitTurn: (sessionId: string, turn: VoiceTurnCommit) => Promise<PiChatMessage[]>
  askMicPermission?: () => Promise<boolean>
  platform?: NodeJS.Platform
}

interface ActiveVoiceCapture {
  id: string
  sender: VoiceSender
  controller: AbortController
  connecting: boolean
  sessionId: string | null
  release: () => void
}

export class VoiceService {
  private readonly registry: VoiceProviderRegistry
  private readonly deps: VoiceServiceDeps
  private active: ActiveVoiceCapture | undefined

  constructor(deps: VoiceServiceDeps) {
    this.deps = deps
    this.registry =
      deps.registry ??
      new VoiceProviderRegistry(undefined, (url, options) => net.fetch(url as string, options))
  }

  async listProviders(): Promise<VoiceProviderInfo[]> {
    const auth = await this.deps.getAuth()
    return this.registry.listInfo(auth)
  }

  isActive(): boolean {
    return this.active !== undefined
  }

  async begin(
    sender: VoiceSender,
    isMainFrame: boolean,
    id: string
  ): Promise<MicPermissionResult> {
    if (!isMainFrame || typeof id !== 'string' || !VALID_CAPTURE_ID.test(id)) {
      throw new Error('Invalid voice request.')
    }

    let releaseMic: () => void
    try {
      releaseMic = holdMic(sender.id)
    } catch (err: unknown) {
      return {
        granted: false,
        status: 'busy',
        error: err instanceof Error ? err.message : String(err)
      }
    }

    const ended = (): void => {
      if (this.active === capture) {
        void this.stopAllVoice(true)
      }
    }
    const onNavigate = (navEvent: VoiceNavigationEvent): void => {
      if (navEvent.isMainFrame && !navEvent.isSameDocument) {
        ended()
      }
    }

    const capture: ActiveVoiceCapture = {
      id,
      sender,
      controller: new AbortController(),
      connecting: false,
      sessionId: null,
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
      if (platform === 'darwin') {
        const granted = await askMicPermission()
        if (!granted) {
          if (this.active === capture) {
            this.active = undefined
            capture.release()
          }
          return {
            granted: false,
            status: 'denied',
            error:
              'Microphone access is denied. Enable piframe in System Settings → Privacy & Security → Microphone.'
          }
        }
      }
      if (this.active !== capture) {
        return { granted: false, status: 'denied', error: 'Voice session was cancelled.' }
      }
      return { granted: true, status: 'granted' }
    } catch (err: unknown) {
      if (this.active === capture) {
        this.active = undefined
        capture.release()
      }
      return {
        granted: false,
        status: 'denied',
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  async connect(
    sender: VoiceSender,
    id: string,
    args: VoiceConnectArgs
  ): Promise<VoiceConnectResult> {
    const capture = this.active
    if (!capture || capture.sender !== sender || capture.id !== id) {
      throw new Error('Voice session is not active.')
    }
    if (capture.connecting) {
      throw new Error('Voice connection is already in progress.')
    }
    if (!args || typeof args.sessionId !== 'string' || !args.sessionId.trim()) {
      throw new Error('Invalid voice session ID.')
    }

    capture.connecting = true
    capture.sessionId = args.sessionId

    try {
      const auth = await this.deps.getAuth()
      if (!auth) {
        throw new Error('Configure an OpenAI or Google API key in Settings to use voice mode.')
      }

      const settings = this.deps.getSettings()
      const preferredProviderId = args.providerId ?? settings?.voiceProvider ?? null
      const resolved = await this.registry.resolveAvailable(auth, preferredProviderId)
      if (!resolved.provider) {
        throw new Error(resolved.reason)
      }

      const provider = resolved.provider
      const requestedModel = args.model ?? settings?.voiceModel ?? null
      const model =
        requestedModel && provider.models.some((m) => m.id === requestedModel)
          ? requestedModel
          : provider.defaultModel

      const requestedVoice = args.voice ?? settings?.voiceId ?? null
      const voice =
        requestedVoice && provider.voices.some((v) => v.id === requestedVoice)
          ? requestedVoice
          : provider.defaultVoice

      const voiceContext = await this.deps.getVoiceContext(args.sessionId, sender.id)
      const instructions = buildVoiceSystemInstructions(voiceContext, provider.id)

      const connected = await provider.connect(
        auth,
        {
          sessionId: args.sessionId,
          model,
          voice,
          instructions,
          offerSdp: args.offerSdp
        },
        capture.controller.signal
      )

      if (connected.transport === 'webrtc-sdp') {
        return {
          transport: 'webrtc-sdp',
          answerSdp: connected.answerSdp,
          ...(connected.remoteSessionId ? { remoteSessionId: connected.remoteSessionId } : {}),
          providerId: provider.id,
          model,
          voice
        }
      }

      return {
        transport: 'websocket',
        url: connected.url,
        ...(connected.protocols ? { protocols: connected.protocols } : {}),
        ephemeralToken: connected.ephemeralToken,
        ...(connected.setupPayload ? { setupPayload: connected.setupPayload } : {}),
        providerId: provider.id,
        model,
        voice
      }
    } finally {
      if (this.active === capture) {
        capture.connecting = false
      }
    }
  }

  async end(sender: VoiceSender, id: string): Promise<void> {
    if (this.active?.sender === sender && this.active.id === id) {
      await this.stopAllVoice(false)
    }
  }

  async delegate(args: {
    sessionId: string
    callId: string
    task: string
  }): Promise<VoiceDelegationResult> {
    if (
      !args ||
      typeof args.sessionId !== 'string' ||
      !args.sessionId.trim() ||
      typeof args.callId !== 'string' ||
      !args.callId.trim() ||
      typeof args.task !== 'string' ||
      !args.task.trim()
    ) {
      throw new Error('Invalid voice delegation arguments.')
    }
    return this.deps.runDelegation(args.sessionId, args.callId, args.task)
  }

  async cancelDelegation(args: { sessionId: string; callId?: string }): Promise<void> {
    if (!args || typeof args.sessionId !== 'string' || !args.sessionId.trim()) {
      return
    }
    await this.deps.cancelDelegation(args.sessionId, args.callId)
  }

  async commitTurn(args: {
    sessionId: string
    turn: VoiceTurnCommit
  }): Promise<PiChatMessage[]> {
    if (!args || typeof args.sessionId !== 'string' || !args.sessionId.trim() || !args.turn) {
      throw new Error('Invalid voice turn commit payload.')
    }
    return this.deps.commitTurn(args.sessionId, args.turn)
  }

  async stopAllVoice(notify = true): Promise<void> {
    const capture = this.active
    if (!capture) return
    this.active = undefined
    capture.controller.abort()
    capture.release()
    if (notify && !capture.sender.isDestroyed()) {
      capture.sender.send(IPC_CHANNELS.voice.onEnded)
    }
    if (capture.sessionId) {
      await this.deps.cancelDelegation(capture.sessionId).catch(() => {
        // Best-effort cancellation during teardown.
      })
    }
  }

  registerIpc(): void {
    ipcMain.handle(IPC_CHANNELS.voice.listProviders, () => this.listProviders())

    ipcMain.handle(IPC_CHANNELS.voice.begin, (event, id: string) => {
      const sender: WebContents = event.sender
      return this.begin(
        sender as unknown as VoiceSender,
        event.senderFrame === sender.mainFrame,
        id
      )
    })

    ipcMain.handle(IPC_CHANNELS.voice.connect, (event, id: string, args: VoiceConnectArgs) =>
      this.connect(event.sender as unknown as VoiceSender, id, args)
    )

    ipcMain.handle(IPC_CHANNELS.voice.end, (event, id: string) =>
      this.end(event.sender as unknown as VoiceSender, id)
    )

    ipcMain.handle(
      IPC_CHANNELS.voice.delegate,
      (_event, args: { sessionId: string; callId: string; task: string }) => this.delegate(args)
    )

    ipcMain.handle(
      IPC_CHANNELS.voice.cancelDelegation,
      (_event, args: { sessionId: string; callId?: string }) => this.cancelDelegation(args)
    )

    ipcMain.handle(
      IPC_CHANNELS.voice.commitTurn,
      (_event, args: { sessionId: string; turn: VoiceTurnCommit }) => this.commitTurn(args)
    )
  }
}
