/**
 * Main-process voice-to-voice session coordinator and IPC handler.
 * Manages mic lease acquisition, provider/model/voice selection, safe context-isolated
 * system instructions, background agent delegation, and canonical turn persistence.
 */

import { ipcMain, net, systemPreferences, type WebContents } from 'electron'
import { IPC_CHANNELS } from '../../shared/ipc'
import { DEFAULT_VOICE_SYSTEM_PROMPT } from '../../shared/prompts'
import type {
  MicPermissionResult,
  PiChatMessage,
  VaultSettings,
  VoiceConnectArgs,
  VoiceConnectResult,
  VoiceDelegationResult,
  VoiceProviderInfo,
  VoiceTurnCommit
} from '../../shared/types'
import type { PiVoiceContext } from '../pi/service'
import type { DictationNavigationEvent, DictationSender } from './dictation'
import { holdMic } from './mic'
import type { VoiceAuthResolver } from './provider'
import { VoiceProviderRegistry } from './registry'

const VALID_CAPTURE_ID = /^[\w-]{1,64}$/

/**
 * Build voice-mode system instructions for GPT-Live Client Delegation containing
 * full-duplex conversational style, delegation policy, strictly allowlisted
 * ContextScope file paths, and compact recent conversation turns.
 */
export function buildVoiceSystemInstructions(
  context: PiVoiceContext,
  customPrompt?: string
): string {
  const basePrompt = customPrompt?.trim() || DEFAULT_VOICE_SYSTEM_PROMPT
  const sections: string[] = [
    basePrompt,
    context.resolvedContextFiles.length > 0
      ? `Files currently in AI context:\n${context.resolvedContextFiles.map((p) => `- ${p}`).join('\n')}`
      : 'Files currently in AI context: (none)'
  ]

  if (context.recentTurns.length > 0) {
    const historyLines = context.recentTurns.map(
      (turn) => `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.text}`
    )
    sections.push(`Recent conversation history in this chat:\n${historyLines.join('\n')}`)
  }

  return sections.join('\n\n')
}

export interface VoiceServiceDeps {
  registry?: VoiceProviderRegistry
  getAuth: () => Promise<VoiceAuthResolver | null>
  getSettings: () => VaultSettings | null
  getVoiceContext: (sessionId: string) => Promise<PiVoiceContext>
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
  sender: DictationSender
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
      new VoiceProviderRegistry(undefined, (url, options) => net.fetch(url, options))
  }

  async listProviders(): Promise<VoiceProviderInfo[]> {
    const auth = await this.deps.getAuth()
    return this.registry.listInfo(auth)
  }

  async begin(
    sender: DictationSender,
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
    const onNavigate = (navEvent: DictationNavigationEvent): void => {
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
        if (this.active !== capture) {
          return { granted: false, status: 'cancelled', error: 'Voice session ended.' }
        }
        if (!granted) {
          await this.stopAllVoice(false)
          return {
            granted: false,
            status: 'denied',
            error: 'Allow microphone access for piframe in System Settings.'
          }
        }
      }
      if (this.active !== capture) {
        return { granted: false, status: 'cancelled', error: 'Voice session ended.' }
      }
      return { granted: true, status: 'granted' }
    } catch (err: unknown) {
      if (this.active === capture) {
        await this.stopAllVoice(false)
      }
      return {
        granted: false,
        status: 'error',
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  async connect(
    sender: DictationSender,
    id: string,
    args: VoiceConnectArgs
  ): Promise<VoiceConnectResult> {
    const capture = this.active
    if (!capture || capture.sender !== sender || capture.id !== id || capture.connecting) {
      throw new Error('Invalid voice connection.')
    }
    if (!args || typeof args.sessionId !== 'string' || !args.sessionId.trim()) {
      throw new Error('Invalid voice session.')
    }

    capture.connecting = true
    capture.sessionId = args.sessionId

    const auth = await this.deps.getAuth()
    if (!auth) {
      throw new Error('Open a vault before starting voice mode.')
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

    const voiceContext = await this.deps.getVoiceContext(args.sessionId)
    const instructions = buildVoiceSystemInstructions(voiceContext, settings?.systemPrompts.voice)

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
      protocols: connected.protocols,
      ephemeralToken: connected.ephemeralToken,
      providerId: provider.id,
      model,
      voice
    }
  }

  async end(sender: DictationSender, id: string): Promise<void> {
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
        // Best-effort cancellation during teardown
      })
    }
  }

  registerIpc(): void {
    ipcMain.handle(IPC_CHANNELS.voice.listProviders, () => this.listProviders())

    ipcMain.handle(IPC_CHANNELS.voice.begin, (event, id: string) => {
      const sender: WebContents = event.sender
      return this.begin(
        sender as unknown as DictationSender,
        event.senderFrame === sender.mainFrame,
        id
      )
    })

    ipcMain.handle(IPC_CHANNELS.voice.connect, (event, id: string, args: VoiceConnectArgs) =>
      this.connect(event.sender as unknown as DictationSender, id, args)
    )

    ipcMain.handle(IPC_CHANNELS.voice.end, (event, id: string) =>
      this.end(event.sender as unknown as DictationSender, id)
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
