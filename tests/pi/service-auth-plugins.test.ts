import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deriveSessionTitle,
  PiAuthManager,
  PiHarnessService,
  PluginLoader,
  sanitizeGeneratedTitle,
  type VaultAccessPort
} from '../../src/main/pi'
import {
  type ChatQuote,
  DEFAULT_VAULT_SETTINGS,
  type ContextScopeState,
  type PiChatMessage,
  type PiSessionSummary
} from '../../src/shared/types'

function createMockVault(vaultRoot: string): VaultAccessPort {
  const sessions = new Map<string, PiSessionSummary>()
  return {
    getVaultPath: () => vaultRoot,
    getSettings: () => ({ ...DEFAULT_VAULT_SETTINGS }),
    getContextScope: (): ContextScopeState => ({
      entries: [{ path: 'notes', kind: 'folder', addedAt: 1 }],
      resolvedFiles: ['notes/hello.md']
    }),
    isPathInContext: (relPath) => relPath === 'notes/hello.md' || relPath.startsWith('notes/'),
    canCreateFileAt: (relPath) => relPath.startsWith('notes/'),
    getActiveFile: () => ({ path: 'notes/hello.md', inContext: true }),
    getNavigationHistory: () => [{ path: 'notes/hello.md', openedAt: 10, inContext: true }],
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

describe('PiAuthManager, PluginLoader, and PiHarnessService lifecycle', () => {
  let vaultRoot: string

  beforeEach(() => {
    vaultRoot = mkdtempSync(join(tmpdir(), 'piframe-service-vault-'))
    mkdirSync(join(vaultRoot, 'notes'), { recursive: true })
    writeFileSync(join(vaultRoot, 'notes', 'hello.md'), '# Hello\n', 'utf-8')
    // Excluded root AGENTS.md to verify noContextFiles keeps it out of prompts
    writeFileSync(join(vaultRoot, 'AGENTS.md'), 'SECRET_AGENTS_FILE_CONTENT\n', 'utf-8')
  })

  afterEach(() => {
    rmSync(vaultRoot, { recursive: true, force: true })
  })

  it('persists API keys per-vault in <vault>/.piframe/auth.json and supports logout', async () => {
    const auth = new PiAuthManager(vaultRoot)
    try {
      const providers = await auth.listProviders()
      expect(providers.length).toBeGreaterThan(5)
      const anthropic = providers.find((p) => p.id === 'anthropic')
      expect(anthropic).toBeDefined()

      const updated = await auth.setApiKey('anthropic', 'sk-ant-test-vault-only')
      expect(updated.configured).toBe(true)
      expect(updated.authSource).toBe('stored')

      const authFile = join(vaultRoot, '.piframe', 'auth.json')
      expect(existsSync(authFile)).toBe(true)
      const stored = JSON.parse(readFileSync(authFile, 'utf-8')) as Record<string, { key?: string }>
      expect(stored.anthropic?.key).toBe('sk-ant-test-vault-only')

      const models = await auth.listModels('anthropic')
      expect(models.length).toBeGreaterThan(0)
      expect(models.every((m) => m.available)).toBe(true)

      await auth.logoutProvider('anthropic')
      const afterLogout = JSON.parse(readFileSync(authFile, 'utf-8')) as Record<string, unknown>
      expect(afterLogout.anthropic).toBeUndefined()
    } finally {
      await auth.dispose()
    }
  })

  it('discovers vault plugins in <vault>/.piframe/plugins/ and flags folders without entrypoints', () => {
    const pluginsDir = join(vaultRoot, '.piframe', 'plugins')
    mkdirSync(join(pluginsDir, 'my-folder-plugin'), { recursive: true })
    mkdirSync(join(pluginsDir, 'broken-plugin'), { recursive: true })
    writeFileSync(join(pluginsDir, 'single-file.js'), 'export default function(pi) {}\n', 'utf-8')
    writeFileSync(join(pluginsDir, 'my-folder-plugin', 'index.js'), 'export default function(pi) {}\n', 'utf-8')

    const loader = new PluginLoader(vaultRoot)
    const discovered = loader.discover()
    expect(discovered.extensionPaths).toHaveLength(2)
    expect(discovered.manifests.map((m) => m.id)).toEqual([
      'broken-plugin',
      'my-folder-plugin',
      'single-file'
    ])
    const broken = discovered.manifests.find((m) => m.id === 'broken-plugin')
    expect(broken?.enabled).toBe(false)
    expect(broken?.error).toContain('No index.ts, index.js, or index.mjs')
  })

  it('creates, lists, renames, configures thinking level, and deletes real pi AgentSessions', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)
    const events: string[] = []
    const unsub = service.onEvent((ev) => events.push(ev.type))

    try {
      await service.setApiKey('anthropic', 'sk-ant-test-session')
      const models = await service.listModels('anthropic')
      const reasoningModel = models.find((m) => m.reasoning)
      expect(reasoningModel).toBeDefined()

      const created = await service.createSession('Research Notes')
      expect(created.title).toBe('Research Notes')
      expect(created.status).toBe('idle')
      expect(created.lastUserMessageAt).toBeNull()

      const listed = await service.listSessions()
      expect(listed.map((s) => s.id)).toContain(created.id)

      const renamed = await service.renameSession(created.id, 'Updated Title')
      expect(renamed.title).toBe('Updated Title')

      const withModel = await service.setModel(created.id, 'anthropic', reasoningModel!.id)
      expect(withModel.provider).toBe('anthropic')
      expect(withModel.modelId).toBe(reasoningModel!.id)

      const updatedThinking = await service.setThinkingLevel(created.id, 'high')
      expect(updatedThinking.thinkingLevel).toBe('high')

      const messages = await service.getSessionMessages(created.id)
      expect(messages).toEqual([])

      await service.deleteSession(created.id)
      const afterDelete = await service.listSessions()
      expect(afterDelete.find((s) => s.id === created.id)).toBeUndefined()
      expect(events).toContain('session_updated')
    } finally {
      unsub()
      await service.dispose()
    }
  })

  it('derives clean truncated session titles', () => {
    expect(deriveSessionTitle('   Explain   quantum   entanglement  ')).toBe('Explain quantum entanglement')
    expect(deriveSessionTitle('')).toBe('New chat')
    const long = deriveSessionTitle(
      'Please summarize all three chapters of the architecture proposal and highlight every security risk'
    )
    expect(long.length).toBeLessThanOrEqual(49)
    expect(long.endsWith('…')).toBe(true)
  })

  it('sanitizes LLM-generated tab titles cleanly', () => {
    expect(sanitizeGeneratedTitle('  "Quantum Tunneling Basics."  \nExtra line')).toBe(
      'Quantum Tunneling Basics'
    )
    expect(sanitizeGeneratedTitle('Title: # Vault Isolation Design!')).toBe('Vault Isolation Design')
    expect(sanitizeGeneratedTitle('   ')).toBeNull()
  })

  it('assigns the same message id to paired message_start and message_end events even across clock ticks', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)
    const emitted: Array<{ type: string; id?: string }> = []
    const unsub = service.onEvent((ev) => {
      if (ev.type === 'message_start' || ev.type === 'message_end') {
        emitted.push({ type: ev.type, id: ev.message.id })
      }
    })

    let fakeNow = 10_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => {
      fakeNow += 5
      return fakeNow
    })

    try {
      const created = await service.createSession('Tick Test')
      const managed = (
        service as unknown as {
          sessions: Map<string, unknown>
          handleSessionEvent: (managed: unknown, event: unknown, fallbackTitle: string) => void
        }
      ).sessions.get(created.id)
      const handle = (
        service as unknown as {
          handleSessionEvent: (managed: unknown, event: unknown, fallbackTitle: string) => void
        }
      ).handleSessionEvent.bind(service)

      const userMessage = { role: 'user', content: 'how about now', timestamp: 10_000 }
      handle(managed, { type: 'message_start', message: userMessage }, 'Tick Test')
      handle(managed, { type: 'message_end', message: userMessage }, 'Tick Test')

      expect(emitted).toHaveLength(2)
      expect(emitted[0]?.type).toBe('message_start')
      expect(emitted[1]?.type).toBe('message_end')
      expect(emitted[0]?.id).toBe(emitted[1]?.id)
    } finally {
      nowSpy.mockRestore()
      unsub()
      await service.dispose()
    }
  })

  it('shows a quoted user message as the user attached it, live and after a reload', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)
    const userEvents: PiChatMessage[] = []
    const unsub = service.onEvent((ev) => {
      if ((ev.type === 'message_start' || ev.type === 'message_end') && ev.message.role === 'user') {
        userEvents.push(ev.message)
      }
    })
    const quote: ChatQuote = {
      text: 'def count_primes_before(n):',
      source: 'code',
      filePath: 'private/test.ipynb',
      isPrivateFile: true,
      cell: { number: 4, part: 'source' }
    }
    const shownQuote = { text: quote.text, source: quote.source, isPrivateFile: true, cell: quote.cell }
    let sessionFile = ''
    let createdId = ''

    try {
      const created = await service.createSession('Quote Test')
      createdId = created.id
      const internal = service as unknown as {
        sessions: Map<
          string,
          {
            session: { prompt: (text: string) => Promise<void> }
            sessionManager: { appendMessage: (msg: unknown) => void; getSessionFile: () => string | undefined }
          }
        >
        handleSessionEvent: (managed: unknown, event: unknown, fallbackTitle: string) => void
      }
      const managed = internal.sessions.get(created.id)!
      // Stand-in for pi's prompt: the user message carries the formatted prompt, then an answer persists the file.
      vi.spyOn(managed.session, 'prompt').mockImplementation(async (text: string) => {
        const message = { role: 'user', content: [{ type: 'text', text }], timestamp: 2000 }
        internal.handleSessionEvent(managed, { type: 'message_start', message }, 'Quote Test')
        managed.sessionManager.appendMessage(message)
        internal.handleSessionEvent(managed, { type: 'message_end', message }, 'Quote Test')
        managed.sessionManager.appendMessage({
          role: 'assistant',
          content: [{ type: 'text', text: 'Use a sieve.' }],
          api: 'anthropic-messages',
          provider: 'anthropic',
          model: 'claude-sonnet-4-5',
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
          },
          stopReason: 'stop',
          timestamp: 2001
        })
      })

      await service.sendMessage(created.id, 'implement this function', quote)
      sessionFile = managed.sessionManager.getSessionFile() ?? ''

      expect(userEvents).toHaveLength(2)
      for (const message of userEvents) {
        expect(message.text).toBe('implement this function')
        expect(message.quote).toEqual(shownQuote)
      }
      const live = await service.getSessionMessages(created.id)
      expect(live[0]?.text).toBe('implement this function')
      expect(live[0]?.quote).toEqual(shownQuote)
    } finally {
      unsub()
      await service.dispose()
    }

    // The private file's path never reaches the session file.
    expect(readFileSync(sessionFile, 'utf-8')).not.toContain('private/test.ipynb')

    const reloaded = new PiHarnessService(vault)
    try {
      const messages = await reloaded.getSessionMessages(createdId)
      expect(messages).toHaveLength(2)
      expect(messages[0]?.text).toBe('implement this function')
      expect(messages[0]?.quote).toEqual(shownQuote)
    } finally {
      await reloaded.dispose()
    }
  })

  it('populates per-message thinkingLevel from session thinking_level_change entries and live session state', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)
    const liveMessages: Array<{ provider?: string; modelId?: string; thinkingLevel?: string }> = []
    const unsub = service.onEvent((ev) => {
      if (ev.type === 'message_end' && ev.message.role === 'assistant') {
        liveMessages.push({
          provider: ev.message.provider,
          modelId: ev.message.modelId,
          thinkingLevel: ev.message.thinkingLevel
        })
      }
    })

    try {
      await service.setApiKey('anthropic', 'sk-ant-test-session')
      const models = await service.listModels('anthropic')
      const reasoningModel = models.find((m) => m.reasoning)!
      const created = await service.createSession('Thinking Metadata')
      await service.setModel(created.id, 'anthropic', reasoningModel.id)
      await service.setThinkingLevel(created.id, 'high')

      const internal = service as unknown as {
        sessions: Map<
          string,
          {
            sessionManager: {
              appendMessage: (msg: unknown) => void
            }
          }
        >
        handleSessionEvent: (managed: unknown, event: unknown, fallbackTitle: string) => void
      }
      const managed = internal.sessions.get(created.id)!

      const assistant1 = {
        role: 'assistant',
        content: [{ type: 'text', text: 'Answer with high thinking' }],
        api: 'anthropic-messages',
        provider: 'anthropic',
        model: reasoningModel.id,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
        },
        stopReason: 'stop',
        timestamp: 20_000
      }

      internal.handleSessionEvent(
        managed,
        { type: 'message_end', message: assistant1 },
        'Thinking Metadata'
      )
      expect(liveMessages).toEqual([
        { provider: 'anthropic', modelId: reasoningModel.id, thinkingLevel: 'high' }
      ])

      managed.sessionManager.appendMessage({ role: 'user', content: 'Q1', timestamp: 19_000 })
      managed.sessionManager.appendMessage(assistant1)

      await service.setThinkingLevel(created.id, 'low')
      managed.sessionManager.appendMessage({ role: 'user', content: 'Q2', timestamp: 21_000 })
      managed.sessionManager.appendMessage({
        ...assistant1,
        content: [{ type: 'text', text: 'Answer with low thinking' }],
        timestamp: 22_000
      })

      // Realtime voice message should not inherit text thinking level
      managed.sessionManager.appendMessage({
        ...assistant1,
        api: 'openai-realtime',
        provider: 'openai',
        model: 'gpt-realtime',
        content: [{ type: 'text', text: 'Voice answer' }],
        timestamp: 23_000
      })

      const messages = await service.getSessionMessages(created.id)
      const assistantMsgs = messages.filter((m) => m.role === 'assistant')
      expect(assistantMsgs).toHaveLength(3)
      expect(assistantMsgs[0]).toMatchObject({
        provider: 'anthropic',
        modelId: reasoningModel.id,
        thinkingLevel: 'high'
      })
      expect(assistantMsgs[1]).toMatchObject({
        provider: 'anthropic',
        modelId: reasoningModel.id,
        thinkingLevel: 'low'
      })
      expect(assistantMsgs[2]).toMatchObject({
        provider: 'openai',
        modelId: 'gpt-realtime'
      })
      expect(assistantMsgs[2]?.thinkingLevel).toBeUndefined()
    } finally {
      unsub()
      await service.dispose()
    }
  })

  it('tracks visible messageCount across tool calls, renames, and backfills unloaded sessions from JSONL', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)

    try {
      const created = await service.createSession('Count Test')
      expect(created.messageCount).toBe(0)

      const internal = service as unknown as {
        sessions: Map<
          string,
          {
            sessionManager: {
              appendMessage: (msg: unknown) => void
            }
          }
        >
        handleSessionEvent: (managed: unknown, event: unknown, fallbackTitle: string) => void
      }
      const managed = internal.sessions.get(created.id)!
      const usage = {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
      }

      // User asks -> assistant invokes a tool -> toolResult -> assistant final reply (2 visible messages).
      managed.sessionManager.appendMessage({ role: 'user', content: 'What is in the vault?', timestamp: 1000 })
      managed.sessionManager.appendMessage({
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'tc-1', name: 'list_context_scope', arguments: {} }],
        api: 'anthropic-messages',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        usage,
        stopReason: 'toolUse',
        timestamp: 1001
      })
      managed.sessionManager.appendMessage({
        role: 'toolResult',
        toolCallId: 'tc-1',
        toolName: 'list_context_scope',
        content: [{ type: 'text', text: 'notes/hello.md' }],
        isError: false,
        timestamp: 1002
      })
      managed.sessionManager.appendMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'I can see notes/hello.md.' }],
        api: 'anthropic-messages',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        usage,
        stopReason: 'stop',
        timestamp: 1003
      })

      internal.handleSessionEvent(managed, { type: 'agent_end' }, 'Count Test')

      const messages = await service.getSessionMessages(created.id)
      expect(messages).toHaveLength(2)

      const listed = await service.listSessions()
      expect(listed.find((s) => s.id === created.id)?.messageCount).toBe(2)

      const renamed = await service.renameSession(created.id, 'Vault Summary')
      expect(renamed.messageCount).toBe(2)

      // Simulate an older DB row with messageCount: 0 and lastUserMessageAt: null after reopening (session not mounted in memory).
      const stored = vault.listSessionMeta().find((s) => s.id === created.id)!
      expect(existsSync(stored.sessionFile)).toBe(true)
      vault.upsertSessionMeta({ ...stored, messageCount: 0, lastUserMessageAt: null })
    } finally {
      await service.dispose()
    }

    const reloaded = new PiHarnessService(vault)
    try {
      const listed = await reloaded.listSessions()
      expect(listed).toHaveLength(1)
      expect(listed[0]?.messageCount).toBe(2)
      expect(listed[0]?.lastUserMessageAt).toBe(1000)
      // Backfilled count and lastUserMessageAt should now be persisted in vault metadata.
      expect(vault.listSessionMeta()[0]?.messageCount).toBe(2)
      expect(vault.listSessionMeta()[0]?.lastUserMessageAt).toBe(1000)
    } finally {
      await reloaded.dispose()
    }
  })

  it('tracks session status transitions (working, awaiting_input, unread, idle) and viewed-session read clearing', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)
    const statusEvents: Array<{ sessionId: string; status: string }> = []
    const unsub = service.onEvent((ev) => {
      if (ev.type === 'session_updated') {
        statusEvents.push({ sessionId: ev.session.id, status: ev.session.status })
      }
    })

    try {
      const s1 = await service.createSession('Foreground Chat')
      const s2 = await service.createSession('Background Chat')
      expect(s1.status).toBe('idle')
      expect(s2.status).toBe('idle')

      const internal = service as unknown as {
        sessions: Map<string, unknown>
        handleSessionEvent: (managed: unknown, event: unknown, fallbackTitle: string) => void
      }
      const m1 = internal.sessions.get(s1.id)!
      const m2 = internal.sessions.get(s2.id)!

      // User is actively viewing s1; s2 completes in background.
      await service.setViewedSession(s1.id)

      internal.handleSessionEvent(m1, { type: 'agent_start' }, 'Foreground Chat')
      internal.handleSessionEvent(m2, { type: 'agent_start' }, 'Background Chat')

      let listed = await service.listSessions()
      expect(listed.find((s) => s.id === s1.id)?.status).toBe('working')
      expect(listed.find((s) => s.id === s2.id)?.status).toBe('working')

      // Priority: awaiting_input takes precedence over working.
      await service.setSessionAwaitingInput(s2.id, true)
      listed = await service.listSessions()
      expect(listed.find((s) => s.id === s2.id)?.status).toBe('awaiting_input')

      // Clearing awaiting_input while still busy falls back to working.
      await service.setSessionAwaitingInput(s2.id, false)
      listed = await service.listSessions()
      expect(listed.find((s) => s.id === s2.id)?.status).toBe('working')

      // s1 finishes while viewed -> idle; s2 finishes while unviewed -> unread.
      internal.handleSessionEvent(m1, { type: 'agent_end' }, 'Foreground Chat')
      internal.handleSessionEvent(m2, { type: 'agent_end' }, 'Background Chat')

      listed = await service.listSessions()
      expect(listed.find((s) => s.id === s1.id)?.status).toBe('idle')
      expect(listed.find((s) => s.id === s2.id)?.status).toBe('unread')

      // Renaming an unread session preserves its unread status.
      const renamedS2 = await service.renameSession(s2.id, 'Background Chat Renamed')
      expect(renamedS2.status).toBe('unread')

      // Opening s2 marks it read and emits session_updated with status: idle.
      await service.setViewedSession(s2.id)
      listed = await service.listSessions()
      expect(listed.find((s) => s.id === s2.id)?.status).toBe('idle')
      expect(statusEvents.at(-1)).toEqual({ sessionId: s2.id, status: 'idle' })

      // Leaving to Sessions view (viewedSessionId = null): finishing a turn marks unread.
      await service.setViewedSession(null)
      internal.handleSessionEvent(m1, { type: 'agent_start' }, 'Foreground Chat')
      internal.handleSessionEvent(m1, { type: 'agent_end' }, 'Foreground Chat')
      listed = await service.listSessions()
      expect(listed.find((s) => s.id === s1.id)?.status).toBe('unread')

      // Starting a new turn clears unread immediately to working.
      internal.handleSessionEvent(m1, { type: 'agent_start' }, 'Foreground Chat')
      listed = await service.listSessions()
      expect(listed.find((s) => s.id === s1.id)?.status).toBe('working')
    } finally {
      unsub()
      await service.dispose()
    }
  })

  it('orders sessions by lastUserMessageAt DESC, preserves it on rename, and re-sorts after lazy JSONL backfill', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)

    const usage = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    }

    let olderId = ''
    let newerId = ''
    try {
      const older = await service.createSession('Older Session')
      const newer = await service.createSession('Newer Session')
      olderId = older.id
      newerId = newer.id

      const internal = service as unknown as {
        sessions: Map<string, { sessionManager: { appendMessage: (msg: unknown) => void } }>
        handleSessionEvent: (managed: unknown, event: unknown, fallbackTitle: string) => void
      }
      const mOlder = internal.sessions.get(older.id)!
      const mNewer = internal.sessions.get(newer.id)!

      const msg1 = { role: 'user', content: 'First question', timestamp: 10_000 }
      mOlder.sessionManager.appendMessage(msg1)
      internal.handleSessionEvent(mOlder, { type: 'message_start', message: msg1 }, 'Older Session')

      const msg2 = { role: 'user', content: 'Second question', timestamp: 20_000 }
      mNewer.sessionManager.appendMessage(msg2)
      internal.handleSessionEvent(mNewer, { type: 'message_start', message: msg2 }, 'Newer Session')

      // Now send a newer user message to `older` so it jumps to top.
      const msg3 = { role: 'user', content: 'Follow-up in older', timestamp: 30_000 }
      mOlder.sessionManager.appendMessage(msg3)
      internal.handleSessionEvent(mOlder, { type: 'message_start', message: msg3 }, 'Older Session')
      mOlder.sessionManager.appendMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'Reply' }],
        api: 'anthropic-messages',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        usage,
        stopReason: 'stop',
        timestamp: 30_500
      })
      internal.handleSessionEvent(mOlder, { type: 'agent_end' }, 'Older Session')

      // Rename `newer` (which bumps updatedAt) — must NOT change lastUserMessageAt or overtake `older`.
      const renamedNewer = await service.renameSession(newer.id, 'Renamed Newer')
      expect(renamedNewer.lastUserMessageAt).toBe(20_000)

      const listed = await service.listSessions()
      expect(listed.map((s) => s.id)).toEqual([older.id, newer.id])
      expect(listed.map((s) => s.lastUserMessageAt)).toEqual([30_000, 20_000])

      // Simulate legacy rows before backfill (lastUserMessageAt: null, older createdAt < newer createdAt).
      for (const meta of vault.listSessionMeta()) {
        vault.upsertSessionMeta({
          ...meta,
          createdAt: meta.id === older.id ? 1000 : 2000,
          lastUserMessageAt: null
        })
      }
    } finally {
      await service.dispose()
    }

    // Fresh service with unloaded sessions must backfill AND re-sort on the very first listSessions() call.
    const reloaded = new PiHarnessService(vault)
    try {
      const listed = await reloaded.listSessions()
      expect(listed.map((s) => s.id)).toEqual([olderId, newerId])
      expect(listed.map((s) => s.lastUserMessageAt)).toEqual([30_000, 20_000])
    } finally {
      await reloaded.dispose()
    }
  })

  it('searches across session titles and visible message contents (live and unloaded JSONL) with snippets and cache invalidation', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)

    const usage = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    }

    let alphaId = ''
    let betaId = ''
    try {
      const alpha = await service.createSession('Quantum Mechanics Notes')
      const beta = await service.createSession('Grocery Errands')
      alphaId = alpha.id
      betaId = beta.id

      const internal = service as unknown as {
        sessions: Map<string, { sessionManager: { appendMessage: (msg: unknown) => void } }>
        handleSessionEvent: (managed: unknown, event: unknown, fallbackTitle: string) => void
      }
      const mAlpha = internal.sessions.get(alpha.id)!
      const mBeta = internal.sessions.get(beta.id)!

      const alphaUser = { role: 'user', content: 'Explain double-slit interference', timestamp: 10_000 }
      mAlpha.sessionManager.appendMessage(alphaUser)
      internal.handleSessionEvent(mAlpha, { type: 'message_start', message: alphaUser }, alpha.title)
      mAlpha.sessionManager.appendMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'Quantum wavefunctions interfere constructively and destructively.' }],
        api: 'anthropic-messages',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        usage,
        stopReason: 'stop',
        timestamp: 10_500
      })

      const betaUser = { role: 'user', content: 'Remember to buy cardamom pods and oat milk', timestamp: 20_000 }
      mBeta.sessionManager.appendMessage(betaUser)
      internal.handleSessionEvent(mBeta, { type: 'message_start', message: betaUser }, beta.title)

      // Empty/whitespace query returns [].
      expect(await service.searchSessions('   ')).toEqual([])

      // Title-only match -> no snippet.
      const titleOnly = await service.searchSessions('Mechanics')
      expect(titleOnly).toEqual([{ sessionId: alpha.id, matchedIn: 'title' }])

      // Content-only match -> returns snippet.
      const contentOnly = await service.searchSessions('cardamom')
      expect(contentOnly).toHaveLength(1)
      expect(contentOnly[0]?.sessionId).toBe(beta.id)
      expect(contentOnly[0]?.matchedIn).toBe('content')
      expect(contentOnly[0]?.snippet).toContain('cardamom pods')

      // Both title and content match.
      const both = await service.searchSessions('quantum')
      expect(both).toHaveLength(1)
      expect(both[0]?.sessionId).toBe(alpha.id)
      expect(both[0]?.matchedIn).toBe('both')
      expect(both[0]?.snippet).toContain('Quantum wavefunctions')

      // Cross-field multi-term match (title + content).
      const crossField = await service.searchSessions('grocery cardamom')
      expect(crossField).toHaveLength(1)
      expect(crossField[0]?.sessionId).toBe(beta.id)
      expect(crossField[0]?.matchedIn).toBe('both')

      // Live cache picks up newly appended message immediately.
      mBeta.sessionManager.appendMessage({
        role: 'user',
        content: 'Also pick up saffron threads',
        timestamp: 25_000
      })
      const liveUpdated = await service.searchSessions('saffron')
      expect(liveUpdated).toHaveLength(1)
      expect(liveUpdated[0]?.sessionId).toBe(beta.id)
    } finally {
      await service.dispose()
    }

    // Reopen with unloaded sessions on disk -> searches JSONL files cleanly and respects delete invalidation.
    const reloaded = new PiHarnessService(vault)
    try {
      const diskHits = await reloaded.searchSessions('interference')
      expect(diskHits).toHaveLength(1)
      expect(diskHits[0]?.sessionId).toBe(alphaId)
      expect(diskHits[0]?.matchedIn).toBe('content')
      expect(diskHits[0]?.snippet).toContain('double-slit interference')

      // Delete beta and confirm it no longer appears in search results.
      await reloaded.deleteSession(betaId)
      expect(await reloaded.searchSessions('cardamom')).toEqual([])
    } finally {
      await reloaded.dispose()
    }
  })

  it('unsubscribes before abort in deleteSession so deleting a working session emits no stale events or re-upserts', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)

    try {
      const created = await service.createSession('Working Session')
      const internal = service as unknown as {
        sessions: Map<
          string,
          {
            busy: boolean
            session: {
              abort: () => Promise<void>
              _eventListeners?: Set<(ev: unknown) => void>
            }
          }
        >
        handleSessionEvent: (managed: unknown, event: unknown, fallbackTitle: string) => void
      }
      const managed = internal.sessions.get(created.id)!
      internal.handleSessionEvent(managed, { type: 'agent_start' }, created.title)

      const eventsAfterDeleteStart: Array<{ type: string; sessionId: string }> = []
      const unsub = service.onEvent((ev) => {
        eventsAfterDeleteStart.push({ type: ev.type, sessionId: ev.sessionId })
      })

      // Simulate AgentSession.abort() emitting agent_end to any remaining subscriber.
      const origAbort = managed.session.abort.bind(managed.session)
      managed.session.abort = async () => {
        await origAbort()
        for (const listener of managed.session._eventListeners ?? []) {
          listener({ type: 'agent_end', messages: [], willRetry: false })
        }
      }

      try {
        await service.deleteSession(created.id)
      } finally {
        unsub()
      }

      expect(eventsAfterDeleteStart).toEqual([])
      expect(vault.listSessionMeta()).toEqual([])
    } finally {
      await service.dispose()
    }
  })

  it('keeps an unloaded session rename intact after loading and updating the session', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)
    let sessionId = ''

    try {
      const created = await service.createSession('Initial')
      sessionId = created.id
      const internal = service as unknown as {
        sessions: Map<string, { sessionManager: { appendMessage: (msg: unknown) => void } }>
      }
      // Append a user message so SessionManager flushes the JSONL file, then rename so JSONL records session_info.
      internal.sessions
        .get(sessionId)!
        .sessionManager.appendMessage({ role: 'user', content: 'Hello', timestamp: 1000 })
      await service.renameSession(sessionId, 'Original JSONL Title')
    } finally {
      await service.dispose()
    }

    const reloaded = new PiHarnessService(vault)
    try {
      // Rename while unloaded in memory.
      const renamed = await reloaded.renameSession(sessionId, 'Renamed While Unloaded')
      expect(renamed.title).toBe('Renamed While Unloaded')

      // Load and mutate thinking level (triggers buildSummary from live SessionManager).
      const afterThinking = await reloaded.setThinkingLevel(sessionId, 'high')
      expect(afterThinking.title).toBe('Renamed While Unloaded')

      const listed = await reloaded.listSessions()
      expect(listed.find((s) => s.id === sessionId)?.title).toBe('Renamed While Unloaded')
    } finally {
      await reloaded.dispose()
    }
  })

  it('emits session_updated working and idle transitions around runVoiceDelegation', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)
    const statuses: string[] = []
    const unsub = service.onEvent((ev) => {
      if (ev.type === 'session_updated') {
        statuses.push(ev.session.status)
      }
    })

    try {
      const created = await service.createSession('Voice Delegation Status')
      statuses.length = 0

      await service.runVoiceDelegation(created.id, 'call-status-1', 'Check notes/hello.md')

      expect(statuses).toEqual(['working', 'idle'])
    } finally {
      unsub()
      await service.dispose()
    }
  })
})
