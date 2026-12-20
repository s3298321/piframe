import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  net: { fetch: vi.fn() },
  systemPreferences: { askForMediaAccess: vi.fn(async () => true) }
}))

import { PiAuthManager, PiHarnessService, type VaultAccessPort } from '../../src/main/pi'
import { VaultDatabase } from '../../src/main/vault/db'
import { DictationController, type DictationSender } from '../../src/main/voice/dictation'
import { wantsMic } from '../../src/main/voice/mic'
import {
  OPENAI_LIVE_SESSIONS_URL,
  OPENAI_OAUTH_UNSUPPORTED_REASON,
  OpenAiLiveVoiceProvider
} from '../../src/main/voice/openai-live'
import type { VoiceProvider } from '../../src/main/voice/provider'
import { VoiceProviderRegistry } from '../../src/main/voice/registry'
import { buildVoiceSystemInstructions, VoiceService } from '../../src/main/voice/service'
import { DEFAULT_TRANSCRIPTION } from '../../src/main/voice/transcription'
import { IPC_CHANNELS } from '../../src/shared/ipc'
import {
  DEFAULT_VAULT_SETTINGS,
  type ContextScopeState,
  type PiSessionSummary,
  type VaultSettings
} from '../../src/shared/types'

const VALID_OFFER_SDP = [
  'v=0',
  'o=- 123456 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
  ''
].join('\r\n')

const VALID_ANSWER_SDP = [
  'v=0',
  'o=- 654321 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  ''
].join('\r\n')

class MockSender extends EventEmitter implements DictationSender {
  readonly id: number
  destroyed = false
  readonly sent: Array<{ channel: string; args: unknown[] }> = []

  constructor(id: number) {
    super()
    this.id = id
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  send(channel: string, ...args: unknown[]): void {
    this.sent.push({ channel, args })
  }
}

function createMockVault(
  vaultRoot: string,
  settingsOverride?: Partial<VaultSettings>
): VaultAccessPort {
  const sessions = new Map<string, PiSessionSummary>()
  return {
    getVaultPath: () => vaultRoot,
    getSettings: () => ({ ...DEFAULT_VAULT_SETTINGS, ...settingsOverride }),
    getContextScope: (): ContextScopeState => ({
      entries: [{ path: 'notes', kind: 'folder', addedAt: 1 }],
      resolvedFiles: ['notes/public.md']
    }),
    isPathInContext: (relPath) => relPath === 'notes/public.md' || relPath.startsWith('notes/'),
    canCreateFileAt: (relPath) => relPath.startsWith('notes/'),
    getActiveFile: () => ({ path: 'notes/public.md', inContext: true }),
    getNavigationHistory: () => [{ path: 'notes/public.md', openedAt: 10, inContext: true }],
    listSessionMeta: () => [...sessions.values()],
    upsertSessionMeta: (meta) => {
      sessions.set(meta.id, meta)
    },
    deleteSessionMeta: (id) => {
      sessions.delete(id)
    },
    onFilesModifiedByAi: () => {}
  }
}

describe('VaultDatabase voice & dictation settings whitelist', () => {
  let tmpDir: string
  let db: VaultDatabase

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'piframe-voice-db-'))
    db = new VaultDatabase(tmpDir)
  })

  afterEach(() => {
    db.close()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('persists voiceProvider, voiceModel, voiceId, and dictationModel with validation', () => {
    const initial = db.getSettings()
    expect(initial.voiceProvider).toBeNull()
    expect(initial.voiceModel).toBeNull()
    expect(initial.voiceId).toBeNull()
    expect(initial.dictationModel).toBe('gpt-live-transcribe')

    const updated = db.updateSettings({
      voiceProvider: 'openai',
      voiceModel: 'gpt-live-1.1',
      voiceId: 'cedar',
      dictationModel: 'gpt-realtime-whisper'
    })
    expect(updated.voiceProvider).toBe('openai')
    expect(updated.voiceModel).toBe('gpt-live-1.1')
    expect(updated.voiceId).toBe('cedar')
    expect(updated.dictationModel).toBe('gpt-realtime-whisper')

    // Invalid dictationModel is ignored on reload/update
    const afterInvalid = db.updateSettings({
      dictationModel: 'not-a-model' as VaultSettings['dictationModel']
    })
    expect(afterInvalid.dictationModel).toBe('gpt-realtime-whisper')
  })
})

describe('PiAuthManager.resolveOpenAiApiKey and OpenAiLiveVoiceProvider', () => {
  let vaultRoot: string
  let originalEnvKey: string | undefined

  beforeEach(() => {
    vaultRoot = mkdtempSync(join(tmpdir(), 'piframe-voice-auth-'))
    originalEnvKey = process.env.OPENAI_API_KEY
    delete process.env.OPENAI_API_KEY
  })

  afterEach(() => {
    if (originalEnvKey === undefined) {
      delete process.env.OPENAI_API_KEY
    } else {
      process.env.OPENAI_API_KEY = originalEnvKey
    }
    rmSync(vaultRoot, { recursive: true, force: true })
  })

  it('exposes gpt-live-1.2 and gpt-live-1.1 with marin default and 10 GA voices', () => {
    const provider = new OpenAiLiveVoiceProvider()
    expect(provider.id).toBe('openai')
    expect(provider.name).toBe('OpenAI')
    expect(provider.transport).toBe('webrtc-sdp')
    expect(provider.defaultModel).toBe('gpt-live-1.2')
    expect(provider.defaultVoice).toBe('marin')
    expect(provider.models.map((m) => m.id)).toEqual(['gpt-live-1.2', 'gpt-live-1.1'])
    expect(provider.voices.map((v) => v.id)).toEqual([
      'marin',
      'cedar',
      'alloy',
      'ash',
      'ballad',
      'coral',
      'echo',
      'sage',
      'shimmer',
      'verse'
    ])
  })

  it('resolves stored OpenAI API key and env fallback, and NEVER returns ChatGPT OAuth tokens', async () => {
    const auth = new PiAuthManager(vaultRoot)
    const provider = new OpenAiLiveVoiceProvider()

    try {
      // Unconfigured
      expect(await auth.resolveOpenAiApiKey()).toBeNull()
      const unconfigured = await provider.checkAvailability(auth)
      expect(unconfigured.available).toBe(false)

      // Stored OAuth credential (must NOT be accepted for OpenAI Live)
      const authFile = join(vaultRoot, '.piframe', 'auth.json')
      writeFileSync(
        authFile,
        JSON.stringify({
          openai: {
            type: 'oauth',
            access: 'oauth-access-token-should-never-leak',
            refresh: 'oauth-refresh',
            expires: Date.now() + 60_000
          }
        }),
        'utf-8'
      )

      expect(await auth.resolveOpenAiApiKey()).toBeNull()
      expect(await auth.hasOpenAiOAuth()).toBe(true)
      const oauthOnly = await provider.checkAvailability(auth)
      expect(oauthOnly).toEqual({
        available: false,
        reason: OPENAI_OAUTH_UNSUPPORTED_REASON
      })
      expect(oauthOnly.reason).toContain('ChatGPT OAuth does not support OpenAI Live')

      await expect(
        provider.connect(auth, {
          sessionId: 'sess-oauth',
          model: 'gpt-live-1.2',
          voice: 'marin',
          instructions: 'Be concise.',
          offerSdp: VALID_OFFER_SDP
        })
      ).rejects.toThrow(OPENAI_OAUTH_UNSUPPORTED_REASON)

      // Env var fallback works even if OAuth is present in auth.json
      process.env.OPENAI_API_KEY = 'sk-env-openai-key'
      expect(await auth.resolveOpenAiApiKey()).toBe('sk-env-openai-key')
      expect(await provider.checkAvailability(auth)).toEqual({ available: true })

      // Stored API key takes precedence over env var
      await auth.setApiKey('openai', 'sk-stored-openai-key')
      expect(await auth.resolveOpenAiApiKey()).toBe('sk-stored-openai-key')
    } finally {
      await auth.dispose()
    }
  })

  it('connects via POST /v1/live/sessions JSON signaling with Client Delegation and never leaks upstream errors', async () => {
    let capturedUrl = ''
    let capturedHeaders: Record<string, string> = {}
    let capturedRedirect: RequestInit['redirect']
    let capturedBodyText = ''

    const mockFetch = vi.fn(async (url: string, options: RequestInit) => {
      capturedUrl = url
      capturedHeaders = (options.headers as Record<string, string>) ?? {}
      capturedRedirect = options.redirect
      capturedBodyText = String(options.body)
      return new Response(
        JSON.stringify({
          session: { id: 'sess_live_123' },
          transport: { type: 'webrtc', sdp: VALID_ANSWER_SDP }
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }
      )
    })

    const provider = new OpenAiLiveVoiceProvider(mockFetch)
    const auth = {
      resolveOpenAiApiKey: async () => 'sk-live-test',
      hasOpenAiOAuth: async () => false
    }

    const res = await provider.connect(auth, {
      sessionId: 'sess-1',
      model: 'gpt-live-1.1',
      voice: 'cedar',
      instructions: 'Be concise.',
      offerSdp: VALID_OFFER_SDP
    })

    const capturedBody = JSON.parse(capturedBodyText) as {
      session: Record<string, unknown>
      transport: Record<string, unknown>
    }

    expect(res).toEqual({
      transport: 'webrtc-sdp',
      answerSdp: VALID_ANSWER_SDP,
      remoteSessionId: 'sess_live_123'
    })
    expect(capturedUrl).toBe(OPENAI_LIVE_SESSIONS_URL)
    expect(capturedHeaders.Authorization).toBe('Bearer sk-live-test')
    expect(capturedHeaders['Content-Type']).toBe('application/json')
    expect(capturedRedirect).toBe('error')
    expect(capturedBody).toEqual({
      session: {
        model: 'gpt-live-1.1',
        instructions: 'Be concise.',
        store: false,
        speech_eagerness: 'medium',
        audio: {
          output: { voice: 'cedar' }
        },
        delegation: { type: 'client' }
      },
      transport: {
        type: 'webrtc',
        sdp: VALID_OFFER_SDP
      }
    })

    // Verify legacy Realtime fields are completely absent
    const sessionObj = capturedBody.session
    expect(sessionObj.tools).toBeUndefined()
    expect(sessionObj.tool_choice).toBeUndefined()
    expect(sessionObj.output_modalities).toBeUndefined()
    expect(sessionObj.turn_detection).toBeUndefined()
    expect((sessionObj.audio as Record<string, unknown>).input).toBeUndefined()

    // Rejects video offers
    await expect(
      provider.connect(auth, {
        sessionId: 'sess-1',
        model: 'gpt-live-1.2',
        voice: 'marin',
        instructions: 'Be concise.',
        offerSdp: VALID_OFFER_SDP + 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\n'
      })
    ).rejects.toThrow(/Invalid voice connection offer/)

    // Rejects invalid SDP answer payload
    const badAnswerProvider = new OpenAiLiveVoiceProvider(
      vi.fn(async () => new Response(JSON.stringify({ transport: { sdp: 'not-sdp' } }), { status: 200 }))
    )
    await expect(
      badAnswerProvider.connect(auth, {
        sessionId: 'sess-1',
        model: 'gpt-live-1.2',
        voice: 'marin',
        instructions: 'Be concise.',
        offerSdp: VALID_OFFER_SDP
      })
    ).rejects.toThrow(/invalid voice connection/i)

    // Never leaks upstream error body
    const failProvider = new OpenAiLiveVoiceProvider(
      vi.fn(async () => new Response('SECRET_OPENAI_ERROR_PAYLOAD', { status: 403 }))
    )
    await expect(
      failProvider.connect(auth, {
        sessionId: 'sess-1',
        model: 'gpt-live-1.2',
        voice: 'marin',
        instructions: 'Be concise.',
        offerSdp: VALID_OFFER_SDP
      })
    ).rejects.not.toThrow(/SECRET_OPENAI_ERROR_PAYLOAD/)
  })
})

describe('VoiceService, VoiceProviderRegistry, and shared mic lease', () => {
  let voiceService: VoiceService | null = null
  let dictation: DictationController | null = null

  afterEach(async () => {
    await voiceService?.stopAllVoice(false)
    dictation?.stop(false)
    voiceService = null
    dictation = null
  })

  it('supports extensible provider registration, mic lease sharing, safe instructions, and cleanup', async () => {
    const sender = new MockSender(77)
    let capturedInstructions = ''
    const cancelDelegation = vi.fn(async () => {})

    const mockFetch = vi.fn(async (_url: string, options: RequestInit) => {
      const parsed = JSON.parse(String(options.body)) as { session: { instructions: string } }
      capturedInstructions = parsed.session.instructions
      return new Response(
        JSON.stringify({
          session: { id: 'sess_live_77' },
          transport: { type: 'webrtc', sdp: VALID_ANSWER_SDP }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    })

    const registry = new VoiceProviderRegistry([new OpenAiLiveVoiceProvider(mockFetch)])
    const futureProvider: VoiceProvider = {
      id: 'gemini-live',
      name: 'Gemini Live',
      transport: 'websocket',
      defaultModel: 'gemini-live-2.5',
      defaultVoice: 'aoede',
      models: [{ id: 'gemini-live-2.5', name: 'Gemini Live 2.5' }],
      voices: [{ id: 'aoede', name: 'Aoede' }],
      checkAvailability: async () => ({ available: false, reason: 'Add a Gemini API key.' }),
      connect: async () => ({
        transport: 'websocket',
        url: 'wss://example.invalid',
        ephemeralToken: 'tok'
      })
    }
    registry.register(futureProvider)

    const auth = {
      resolveOpenAiApiKey: async () => 'sk-voice-live',
      hasOpenAiOAuth: async () => false
    }

    voiceService = new VoiceService({
      registry,
      getAuth: async () => auth,
      getSettings: () => ({
        ...DEFAULT_VAULT_SETTINGS,
        voiceProvider: null,
        voiceModel: 'gpt-live-1.1',
        voiceId: 'sage'
      }),
      getVoiceContext: async () => ({
        resolvedContextFiles: ['notes/public.md'],
        recentTurns: [
          { role: 'user', text: 'Summarize my note.' },
          { role: 'assistant', text: 'It covers Q3 architecture milestones.' }
        ],
        backgroundProvider: 'anthropic',
        backgroundModel: 'claude-sonnet-4-5'
      }),
      runDelegation: vi.fn(async () => ({
        ok: true,
        outputForVoice: 'Done',
        fullOutput: 'Done',
        childTools: [],
        backgroundProvider: 'anthropic',
        backgroundModel: 'claude-sonnet-4-5'
      })),
      cancelDelegation,
      commitTurn: vi.fn(async () => []),
      askMicPermission: async () => true,
      platform: 'darwin'
    })

    dictation = new DictationController({
      getAuth: async () => auth,
      getConfig: () => DEFAULT_TRANSCRIPTION,
      askMicPermission: async () => true,
      platform: 'darwin'
    })

    const providers = await voiceService.listProviders()
    expect(providers.map((p) => p.id)).toEqual(['openai', 'gemini-live'])
    expect(providers[0]?.available).toBe(true)
    expect(providers[1]?.available).toBe(false)

    // Acquire mic for voice mode
    const beginRes = await voiceService.begin(sender, true, 'voice-cap-1')
    expect(beginRes).toEqual({ granted: true, status: 'granted' })
    expect(wantsMic(77)).toBe(true)

    // Dictation cannot steal the mic while voice mode holds it
    await expect(dictation.begin(sender, true, 'dict-cap-1')).rejects.toThrow(
      /Stop the current dictation or voice session first/
    )

    const connected = await voiceService.connect(sender, 'voice-cap-1', {
      sessionId: 'session-abc',
      offerSdp: VALID_OFFER_SDP
    })
    expect(connected).toEqual({
      transport: 'webrtc-sdp',
      answerSdp: VALID_ANSWER_SDP,
      remoteSessionId: 'sess_live_77',
      providerId: 'openai',
      model: 'gpt-live-1.1',
      voice: 'sage'
    })
    expect(capturedInstructions).toContain('notes/public.md')
    expect(capturedInstructions).toContain('Summarize my note.')
    expect(capturedInstructions).toContain('Delegation Policy')
    expect(capturedInstructions).not.toContain('delegate_to_agent')

    // stopAllVoice releases mic, emits voice:ended, and cancels active delegations
    await voiceService.stopAllVoice(true)
    expect(wantsMic(77)).toBe(false)
    expect(cancelDelegation).toHaveBeenCalledWith('session-abc')
    expect(sender.sent).toEqual([{ channel: IPC_CHANNELS.voice.onEnded, args: [] }])
  })

  it('falls back persisted legacy gpt-realtime settings to gpt-live-1.2 automatically', async () => {
    const sender = new MockSender(88)
    let requestedModel = ''

    const mockFetch = vi.fn(async (_url: string, options: RequestInit) => {
      const parsed = JSON.parse(String(options.body)) as { session: { model: string } }
      requestedModel = parsed.session.model
      return new Response(
        JSON.stringify({
          session: { id: 'sess_fallback_1' },
          transport: { type: 'webrtc', sdp: VALID_ANSWER_SDP }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    })

    const registry = new VoiceProviderRegistry([new OpenAiLiveVoiceProvider(mockFetch)])
    const auth = {
      resolveOpenAiApiKey: async () => 'sk-voice-live',
      hasOpenAiOAuth: async () => false
    }

    voiceService = new VoiceService({
      registry,
      getAuth: async () => auth,
      getSettings: () => ({
        ...DEFAULT_VAULT_SETTINGS,
        voiceProvider: 'openai',
        voiceModel: 'gpt-realtime',
        voiceId: 'marin'
      }),
      getVoiceContext: async () => ({
        resolvedContextFiles: [],
        recentTurns: [],
        backgroundProvider: null,
        backgroundModel: null
      }),
      runDelegation: vi.fn(),
      cancelDelegation: vi.fn(async () => {}),
      commitTurn: vi.fn(async () => []),
      askMicPermission: async () => true,
      platform: 'darwin'
    })

    await voiceService.begin(sender, true, 'voice-legacy-1')
    const connected = await voiceService.connect(sender, 'voice-legacy-1', {
      sessionId: 'session-legacy',
      offerSdp: VALID_OFFER_SDP
    })

    expect(connected.model).toBe('gpt-live-1.2')
    expect(requestedModel).toBe('gpt-live-1.2')
  })

  it('builds safe voice instructions for GPT-Live Client Delegation without leaking private files', () => {
    const instructions = buildVoiceSystemInstructions({
      resolvedContextFiles: ['notes/a.md'],
      recentTurns: [{ role: 'user', text: 'Hi' }],
      backgroundProvider: null,
      backgroundModel: null
    })
    expect(instructions).toContain('notes/a.md')
    expect(instructions).toContain('Never guess, invent, or probe excluded/private vault paths.')
    expect(instructions).toContain('NEVER fabricate, guess, or claim workspace or tool results before backend commentary arrives')
    expect(instructions).toContain('User: Hi')
  })
})

describe('PiHarnessService voice context, delegation, turn commit, and tool pairing', () => {
  let vaultRoot: string

  beforeEach(() => {
    vaultRoot = mkdtempSync(join(tmpdir(), 'piframe-pi-voice-'))
    mkdirSync(join(vaultRoot, 'notes'), { recursive: true })
    mkdirSync(join(vaultRoot, 'private'), { recursive: true })
    writeFileSync(join(vaultRoot, 'notes', 'public.md'), '# Public Note\nHello\n', 'utf-8')
    writeFileSync(join(vaultRoot, 'private', 'secret.md'), '# Secret\nTOP_SECRET\n', 'utf-8')
  })

  afterEach(() => {
    rmSync(vaultRoot, { recursive: true, force: true })
  })

  it('commits direct and delegated voice turns, pairs toolResult + childTools, folds tool-call-only bubbles, and reloads cleanly', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)

    try {
      const created = await service.createSession('Voice Session')

      // 1. Direct voice turn (empty voiceModel falls back to gpt-live-1.2 with openai-live api)
      const afterDirect = await service.commitVoiceTurn(created.id, {
        userText: 'Hey, how are you?',
        assistantText: 'Doing great! How can I help with your notes?',
        voiceProvider: 'openai',
        voiceModel: '',
        timestamp: 1000
      })
      expect(afterDirect).toHaveLength(2)
      expect(afterDirect[0]).toMatchObject({ role: 'user', text: 'Hey, how are you?' })
      expect(afterDirect[1]).toMatchObject({
        role: 'assistant',
        text: 'Doing great! How can I help with your notes?',
        provider: 'openai',
        modelId: 'gpt-live-1.2',
        stopReason: 'stop'
      })
      expect(afterDirect[1]?.thinkingLevel).toBeUndefined()

      // 2. Delegated voice turn without preamble -> tool-call-only assistant message folds onto final reply
      const afterDelegated = await service.commitVoiceTurn(created.id, {
        userText: 'Read my public note and summarize it.',
        assistantText: 'Your public note is a short greeting titled Public Note.',
        delegation: {
          callId: 'call_bg_1',
          task: 'Read notes/public.md and summarize its contents.',
          result: {
            ok: true,
            outputForVoice: 'The file notes/public.md says "# Public Note\\nHello".',
            fullOutput: 'The file notes/public.md says "# Public Note\\nHello".',
            backgroundProvider: 'anthropic',
            backgroundModel: 'claude-sonnet-4-5',
            childTools: [
              {
                toolCallId: 'child_read_1',
                toolName: 'read',
                args: { path: 'notes/public.md' },
                status: 'done',
                isError: false,
                outputPreview: '# Public Note\nHello',
                startedAt: 2001,
                endedAt: 2005
              }
            ]
          }
        },
        voiceProvider: 'openai',
        voiceModel: 'gpt-live-1.2',
        timestamp: 2000
      })

      // Expect 4 clean visible messages (2 turns x [user, assistant]), zero empty intermediate bubbles, zero raw toolResult bubbles
      expect(afterDelegated).toHaveLength(4)
      expect(afterDelegated[2]).toMatchObject({
        role: 'user',
        text: 'Read my public note and summarize it.'
      })
      const delegatedAssistant = afterDelegated[3]!
      expect(delegatedAssistant.role).toBe('assistant')
      expect(delegatedAssistant.text).toBe(
        'Your public note is a short greeting titled Public Note.'
      )
      expect(delegatedAssistant.toolCalls).toHaveLength(1)
      expect(delegatedAssistant.toolCalls?.[0]).toMatchObject({
        toolCallId: 'call_bg_1',
        toolName: 'delegate_to_agent',
        label: 'Background agent · claude-sonnet-4-5',
        status: 'done',
        isError: false,
        outputPreview: 'The file notes/public.md says "# Public Note\\nHello".'
      })
      expect(delegatedAssistant.toolCalls?.[0]?.childTools).toHaveLength(1)
      expect(delegatedAssistant.toolCalls?.[0]?.childTools?.[0]).toMatchObject({
        toolCallId: 'child_read_1',
        toolName: 'read',
        status: 'done'
      })

      // 3. Verify getVoiceContext returns ONLY allowlisted context paths + recent turns
      const voiceCtx = await service.getVoiceContext(created.id)
      expect(voiceCtx.resolvedContextFiles).toEqual(['notes/public.md'])
      expect(voiceCtx.resolvedContextFiles).not.toContain('private/secret.md')
      expect(voiceCtx.recentTurns.map((t) => t.role)).toEqual([
        'user',
        'assistant',
        'user',
        'assistant'
      ])

      // 4. Reload from disk in a brand-new PiHarnessService instance (verifies JSONL persistence)
      const reloadedService = new PiHarnessService(vault)
      try {
        const reloadedMessages = await reloadedService.getSessionMessages(created.id)
        expect(reloadedMessages).toHaveLength(4)
        expect(reloadedMessages[3]?.toolCalls?.[0]?.toolName).toBe('delegate_to_agent')
        expect(reloadedMessages[3]?.toolCalls?.[0]?.childTools?.[0]?.toolName).toBe('read')
      } finally {
        await reloadedService.dispose()
      }
    } finally {
      await service.dispose()
    }
  })

  it('emits outer delegate_to_agent tool_start and tool_end on delegation errors cleanly without corrupting parent session', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)
    const toolEvents: Array<{ type: string; toolName: string; status: string }> = []
    const unsub = service.onEvent((ev) => {
      if (ev.type === 'tool_start' || ev.type === 'tool_end') {
        toolEvents.push({
          type: ev.type,
          toolName: ev.activity.toolName,
          status: ev.activity.status
        })
      }
    })

    try {
      const created = await service.createSession('Delegation Error Test')
      // No provider API key configured -> childSession.prompt fails cleanly
      const result = await service.runVoiceDelegation(
        created.id,
        'call_err_1',
        'Inspect notes/public.md'
      )

      expect(result.ok).toBe(false)
      expect(result.error).toBeTruthy()
      expect(toolEvents[0]).toEqual({
        type: 'tool_start',
        toolName: 'delegate_to_agent',
        status: 'running'
      })
      expect(toolEvents[toolEvents.length - 1]).toEqual({
        type: 'tool_end',
        toolName: 'delegate_to_agent',
        status: 'error'
      })

      // Parent session remains completely untouched
      expect(await service.getSessionMessages(created.id)).toEqual([])
    } finally {
      unsub()
      await service.dispose()
    }
  })

  it('persists voice preamble before final assistant answer with paired delegation toolCalls and reloads in exact order', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)

    try {
      const created = await service.createSession('Voice Preamble Order')

      const afterDelegated = await service.commitVoiceTurn(created.id, {
        userText:
          'Okay, I added another drawing. Can you check it out and see and tell me what it looks like',
        preambleText: "I'll check the markdown and the new drawing.",
        assistantText:
          "The newest drawing looks like a little house with a wide slanted roof, a chimney on the right, and one small window. It's sketched in white lines on a charcoal background, a bit like a chalk doodle.",
        delegation: {
          callId: 'call_draw_1',
          task: 'Inspect the markdown and the newest drawing.',
          result: {
            ok: true,
            outputForVoice: 'A little house sketched in white lines on charcoal.',
            fullOutput: 'A little house sketched in white lines on charcoal.',
            backgroundProvider: 'anthropic',
            backgroundModel: 'claude-sonnet-4-5',
            childTools: [
              {
                toolCallId: 'child_read_draw',
                toolName: 'read',
                args: { path: 'notes/public.md' },
                status: 'done',
                isError: false,
                outputPreview: '![sketch](.assets/house.png)',
                startedAt: 3001,
                endedAt: 3005
              }
            ]
          }
        },
        voiceProvider: 'openai',
        voiceModel: 'gpt-live-1.2',
        timestamp: 3000
      })

      expect(afterDelegated).toHaveLength(3)
      expect(afterDelegated.map((m) => m.role)).toEqual(['user', 'assistant', 'assistant'])
      expect(afterDelegated[0]?.text).toContain('I added another drawing')
      expect(afterDelegated[1]?.text).toBe("I'll check the markdown and the new drawing.")
      expect(afterDelegated[1]?.toolCalls).toHaveLength(1)
      expect(afterDelegated[1]?.toolCalls?.[0]).toMatchObject({
        toolCallId: 'call_draw_1',
        toolName: 'delegate_to_agent',
        label: 'Background agent · claude-sonnet-4-5',
        status: 'done'
      })
      expect(afterDelegated[1]?.toolCalls?.[0]?.childTools?.[0]).toMatchObject({
        toolCallId: 'child_read_draw',
        toolName: 'read'
      })
      expect(afterDelegated[2]?.text).toContain('The newest drawing looks like a little house')

      // Non-delegated turn with preambleText also preserves preamble BEFORE final assistantText.
      const afterNonDelegated = await service.commitVoiceTurn(created.id, {
        userText: 'Tell me two quick things.',
        preambleText: 'First point.',
        assistantText: 'Second point.',
        voiceProvider: 'openai',
        voiceModel: 'gpt-live-1.2',
        timestamp: 4000
      })
      expect(afterNonDelegated.slice(3).map((m) => ({ role: m.role, text: m.text }))).toEqual([
        { role: 'user', text: 'Tell me two quick things.' },
        { role: 'assistant', text: 'First point.' },
        { role: 'assistant', text: 'Second point.' }
      ])

      // Reload from disk JSONL and verify identical chronological order + paired tool calls.
      const reloadedService = new PiHarnessService(vault)
      try {
        const reloaded = await reloadedService.getSessionMessages(created.id)
        expect(reloaded.map((m) => m.text)).toEqual([
          'Okay, I added another drawing. Can you check it out and see and tell me what it looks like',
          "I'll check the markdown and the new drawing.",
          "The newest drawing looks like a little house with a wide slanted roof, a chimney on the right, and one small window. It's sketched in white lines on a charcoal background, a bit like a chalk doodle.",
          'Tell me two quick things.',
          'First point.',
          'Second point.'
        ])
        expect(reloaded[1]?.toolCalls?.[0]?.toolCallId).toBe('call_draw_1')
        expect(reloaded[1]?.toolCalls?.[0]?.childTools?.[0]?.toolCallId).toBe('child_read_draw')
      } finally {
        await reloadedService.dispose()
      }
    } finally {
      await service.dispose()
    }
  })
})
