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

import {
  buildPiframeSystemPrompt,
  PiHarnessService,
  type VaultAccessPort
} from '../../src/main/pi'
import { VaultDatabase } from '../../src/main/vault/db'
import type { DictationSender } from '../../src/main/voice/dictation'
import type { VoiceProvider } from '../../src/main/voice/provider'
import { VoiceProviderRegistry } from '../../src/main/voice/registry'
import { buildVoiceSystemInstructions, VoiceService } from '../../src/main/voice/service'
import {
  DEFAULT_CHAT_SYSTEM_PROMPT,
  DEFAULT_SYSTEM_PROMPTS,
  DEFAULT_TITLE_SYSTEM_PROMPT,
  DEFAULT_VOICE_SYSTEM_PROMPT,
  MAX_SYSTEM_PROMPT_LENGTH,
  normalizeSystemPrompts,
  validateSystemPrompts
} from '../../src/shared/prompts'
import {
  DEFAULT_VAULT_SETTINGS,
  type ContextScopeState,
  type PiSessionSummary,
  type VaultSettings
} from '../../src/shared/types'

class MockSender extends EventEmitter implements DictationSender {
  readonly id: number
  destroyed = false

  constructor(id: number) {
    super()
    this.id = id
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  send(): void {}
}

function createMutableMockVault(
  vaultRoot: string,
  initialSettings?: Partial<VaultSettings>
): { vault: VaultAccessPort; settings: VaultSettings } {
  const settings: VaultSettings = {
    ...DEFAULT_VAULT_SETTINGS,
    systemPrompts: { ...DEFAULT_SYSTEM_PROMPTS },
    ...initialSettings
  }
  const sessions = new Map<string, PiSessionSummary>()
  const vault: VaultAccessPort = {
    getVaultPath: () => vaultRoot,
    getSettings: () => settings,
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
  return { vault, settings }
}

describe('shared system prompt defaults, normalization, and validation', () => {
  it('normalizes partial or damaged inputs field by field from defaults', () => {
    const normalized = normalizeSystemPrompts({
      chat: '  Custom chat prompt  ',
      voice: '   ',
      title: 123
    })
    expect(normalized).toEqual({
      chat: 'Custom chat prompt',
      voice: DEFAULT_VOICE_SYSTEM_PROMPT,
      title: DEFAULT_TITLE_SYSTEM_PROMPT
    })
    expect(normalizeSystemPrompts(null)).toEqual(DEFAULT_SYSTEM_PROMPTS)
  })

  it('validates all prompts and rejects blank or oversized values', () => {
    const valid = validateSystemPrompts({
      chat: '  Chat A  ',
      voice: '  Voice B  ',
      title: '  Title C  '
    })
    expect(valid).toEqual({ chat: 'Chat A', voice: 'Voice B', title: 'Title C' })

    expect(() =>
      validateSystemPrompts({
        chat: '   ',
        voice: 'Voice B',
        title: 'Title C'
      })
    ).toThrow(`between 1 and ${MAX_SYSTEM_PROMPT_LENGTH}`)

    expect(() =>
      validateSystemPrompts({
        chat: 'a'.repeat(MAX_SYSTEM_PROMPT_LENGTH + 1),
        voice: 'Voice B',
        title: 'Title C'
      })
    ).toThrow(`between 1 and ${MAX_SYSTEM_PROMPT_LENGTH}`)
  })
})

describe('VaultDatabase systemPrompts persistence', () => {
  let tmpDir: string
  let db: VaultDatabase

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'piframe-prompts-db-'))
    db = new VaultDatabase(tmpDir)
  })

  afterEach(() => {
    db.close()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns default prompts initially, persists updates, and rejects invalid writes', () => {
    expect(db.getSettings().systemPrompts).toEqual(DEFAULT_SYSTEM_PROMPTS)

    const updated = db.updateSettings({
      systemPrompts: {
        chat: '  Custom chat rules  ',
        voice: 'Custom voice rules',
        title: 'Custom title rules'
      }
    })
    expect(updated.systemPrompts).toEqual({
      chat: 'Custom chat rules',
      voice: 'Custom voice rules',
      title: 'Custom title rules'
    })
    expect(db.getSettings().systemPrompts).toEqual(updated.systemPrompts)

    expect(() =>
      db.updateSettings({
        systemPrompts: {
          chat: '',
          voice: 'Custom voice rules',
          title: 'Custom title rules'
        }
      })
    ).toThrow()

    // Previous valid prompts remain intact after a rejected write.
    expect(db.getSettings().systemPrompts).toEqual(updated.systemPrompts)
  })
})

describe('system prompt builders and runtime wiring', () => {
  let vaultRoot: string

  beforeEach(() => {
    vaultRoot = mkdtempSync(join(tmpdir(), 'piframe-prompts-service-'))
    mkdirSync(join(vaultRoot, 'notes'), { recursive: true })
    writeFileSync(join(vaultRoot, 'notes', 'public.md'), '# Note\n', 'utf-8')
  })

  afterEach(() => {
    rmSync(vaultRoot, { recursive: true, force: true })
  })

  it('uses custom prompts in buildPiframeSystemPrompt and buildVoiceSystemInstructions while preserving voice context', () => {
    expect(buildPiframeSystemPrompt()).toBe(DEFAULT_CHAT_SYSTEM_PROMPT)
    expect(buildPiframeSystemPrompt('Custom chat instructions')).toBe('Custom chat instructions')

    const voiceInstructions = buildVoiceSystemInstructions(
      {
        resolvedContextFiles: ['notes/public.md'],
        recentTurns: [{ role: 'user', text: 'Summarize my note' }],
        backgroundProvider: null,
        backgroundModel: null
      },
      'Custom live voice prompt'
    )
    expect(voiceInstructions).toContain('Custom live voice prompt')
    expect(voiceInstructions).toContain('Files currently in AI context:\n- notes/public.md')
    expect(voiceInstructions).toContain('Recent conversation history in this chat:\nUser: Summarize my note')
  })

  it('applies configured chat prompt on mount and updates already-open sessions on before_agent_start', async () => {
    const { vault, settings } = createMutableMockVault(vaultRoot, {
      systemPrompts: {
        ...DEFAULT_SYSTEM_PROMPTS,
        chat: 'Initial custom chat system prompt'
      }
    })
    const service = new PiHarnessService(vault)

    try {
      const created = await service.createSession('Prompt Test')
      const internal = service as unknown as {
        sessions: Map<
          string,
          {
            session: {
              systemPrompt: string
              _extensionRunner: {
                emitBeforeAgentStart: (
                  trigger: { messageType: 'user'; prompt: string },
                  options: { customPrompt?: string; selectedTools: string[] }
                ) => Promise<{ systemPromptOptions: { customPrompt?: string } }>
              }
            }
          }
        >
      }
      const managed = internal.sessions.get(created.id)!
      expect(managed.session.systemPrompt).toContain('Initial custom chat system prompt')

      // Simulate user updating chat prompt in Settings while the session stays mounted.
      settings.systemPrompts = {
        ...settings.systemPrompts,
        chat: 'Updated custom chat system prompt'
      }
      const beforeStart = await managed.session._extensionRunner.emitBeforeAgentStart(
        { messageType: 'user', prompt: 'Hello' },
        { customPrompt: 'Initial custom chat system prompt', selectedTools: [] }
      )
      expect(beforeStart.systemPromptOptions.customPrompt).toBe('Updated custom chat system prompt')
    } finally {
      await service.dispose()
    }
  })

  it('passes configured title prompt to modelRuntime.completeSimple during title generation', async () => {
    const { vault } = createMutableMockVault(vaultRoot, {
      titleProvider: 'openai',
      titleModel: 'gpt-4o-mini',
      systemPrompts: {
        ...DEFAULT_SYSTEM_PROMPTS,
        title: 'Return a two-word label.'
      }
    })
    const service = new PiHarnessService(vault)

    try {
      const created = await service.createSession('New chat')
      const completeSimple = vi.fn(async () => ({
        stopReason: 'stop',
        content: [{ type: 'text', text: 'Custom Title' }]
      }))
      const internal = service as unknown as {
        sessions: Map<string, unknown>
        authManager: {
          getRuntime: () => Promise<{
            hasConfiguredAuth: (provider: string) => boolean
            getModel: (provider: string, id: string) => { provider: string; id: string }
            completeSimple: typeof completeSimple
          }>
        }
        generateAndApplySessionTitle: (
          managed: unknown,
          seedText: string,
          createdAt: number
        ) => Promise<void>
      }

      vi.spyOn(internal.authManager, 'getRuntime').mockResolvedValue({
        hasConfiguredAuth: () => true,
        getModel: (provider: string, id: string) => ({ provider, id }),
        completeSimple
      })

      await internal.generateAndApplySessionTitle(
        internal.sessions.get(created.id)!,
        'How does SQLite WAL mode work?',
        created.createdAt
      )

      expect(completeSimple).toHaveBeenCalledTimes(1)
      const [, aiContext] = completeSimple.mock.calls[0] as unknown as [
        unknown,
        { systemPrompt: string }
      ]
      expect(aiContext.systemPrompt).toBe('Return a two-word label.')
    } finally {
      await service.dispose()
    }
  })

  it('passes configured voice prompt through VoiceService.connect', async () => {
    let capturedInstructions = ''
    const mockProvider: VoiceProvider = {
      id: 'openai',
      name: 'OpenAI',
      transport: 'webrtc-sdp',
      defaultModel: 'gpt-live-1.2',
      defaultVoice: 'marin',
      models: [{ id: 'gpt-live-1.2', name: 'GPT Live 1.2' }],
      voices: [{ id: 'marin', name: 'Marin' }],
      checkAvailability: async () => ({ available: true }),
      connect: async (_auth, req) => {
        capturedInstructions = req.instructions
        return { transport: 'webrtc-sdp', answerSdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' }
      }
    }

    const voiceService = new VoiceService({
      registry: new VoiceProviderRegistry([mockProvider]),
      getAuth: async () => ({
        resolveOpenAiApiKey: async () => 'sk-test',
        hasOpenAiOAuth: async () => false
      }),
      getSettings: () => ({
        ...DEFAULT_VAULT_SETTINGS,
        systemPrompts: {
          ...DEFAULT_SYSTEM_PROMPTS,
          voice: 'Be an ultra-brief voice partner.'
        }
      }),
      getVoiceContext: async () => ({
        resolvedContextFiles: ['notes/public.md'],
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

    const sender = new MockSender(99)
    try {
      await voiceService.begin(sender, true, 'voice-prompt-test')
      await voiceService.connect(sender, 'voice-prompt-test', {
        sessionId: 'sess-1',
        offerSdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
      })
      expect(capturedInstructions).toContain('Be an ultra-brief voice partner.')
      expect(capturedInstructions).toContain('notes/public.md')
    } finally {
      await voiceService.stopAllVoice(false)
    }
  })
})
