import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ASK_QUESTIONS_TOOL_NAME,
  type AskQuestionsResolution,
  buildPiframeSystemPrompt,
  createAskQuestionsTool,
  extractQuestionRecordFromDetails,
  formatPartialQuestionAnswers,
  formatQuestionAnswer,
  PiHarnessService,
  validateAndFormatQuestionAnswers,
  validateQuestionBatch,
  type VaultAccessPort
} from '../../src/main/pi'
import {
  DEFAULT_VAULT_SETTINGS,
  type ContextScopeState,
  type PiSessionSummary,
  type PiStreamEvent,
  type UserQuestion,
  type UserQuestionBatch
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

const sampleQuestions: UserQuestion[] = [
  {
    id: 'goal',
    prompt: 'What is your main goal?',
    kind: 'single',
    options: [
      { id: 'speed', label: 'Fast overview' },
      { id: 'depth', label: 'Deep dive' }
    ]
  },
  {
    id: 'topics',
    prompt: 'Which areas should be covered?',
    kind: 'multiple',
    options: [
      { id: 'theory', label: 'Theory' },
      { id: 'examples', label: 'Worked examples' }
    ]
  },
  {
    id: 'notes',
    prompt: 'Any extra constraints?',
    kind: 'text'
  }
]

describe('ask_questions validation, formatting, and details reconstruction', () => {
  it('validates 1-3 questions with distinct IDs and valid options', () => {
    const batch = validateQuestionBatch(sampleQuestions, 'tc-1')
    expect(batch.id).toBe('tc-1')
    expect(batch.questions).toHaveLength(3)
    expect(batch.questions[0]?.options).toEqual([
      { id: 'speed', label: 'Fast overview' },
      { id: 'depth', label: 'Deep dive' }
    ])

    expect(() => validateQuestionBatch([], 'tc-empty')).toThrow('Ask 1–3 questions at a time.')
    expect(() =>
      validateQuestionBatch([...sampleQuestions, { id: 'q4', prompt: 'Extra', kind: 'text' }], 'tc-4')
    ).toThrow('Ask 1–3 questions at a time.')
    expect(() =>
      validateQuestionBatch(
        [
          { id: 'dup', prompt: 'First', kind: 'text' },
          { id: 'dup', prompt: 'Second', kind: 'text' }
        ],
        'tc-dup'
      )
    ).toThrow('Question IDs must be unique within a batch.')
    expect(() =>
      validateQuestionBatch(
        [{ id: 'q1', prompt: 'Pick one', kind: 'single', options: [{ id: 'only', label: 'Only one' }] }],
        'tc-one-opt'
      )
    ).toThrow('Give each choice a unique ID and label.')
  })

  it('formats single, multiple, custom, text, and skipped answers and rejects invalid combinations', () => {
    const batch: UserQuestionBatch = { id: 'tc-1', questions: sampleQuestions }

    expect(formatQuestionAnswer(sampleQuestions[0]!, { id: 'goal', selected: ['depth'] })).toBe(
      'What is your main goal?\nDeep dive'
    )
    expect(
      formatQuestionAnswer(sampleQuestions[1]!, {
        id: 'topics',
        selected: ['theory', 'examples'],
        text: 'Benchmarks'
      })
    ).toBe('Which areas should be covered?\nTheory; Worked examples; Benchmarks')
    expect(formatQuestionAnswer(sampleQuestions[2]!, { id: 'notes', skipped: true })).toBe(
      'Any extra constraints?\nSkipped. Use your judgment and state any assumptions.'
    )

    // Single-choice cannot combine an option and custom text.
    expect(() =>
      formatQuestionAnswer(sampleQuestions[0]!, { id: 'goal', selected: ['speed'], text: 'Other' })
    ).toThrow()

    // Full response formatting & skip
    const formatted = validateAndFormatQuestionAnswers(batch, {
      batchId: 'tc-1',
      answers: [
        { id: 'goal', selected: ['speed'] },
        { id: 'topics', selected: ['examples'] },
        { id: 'notes', text: 'Keep it concise' }
      ]
    })
    expect(formatted).toContain('Fast overview')
    expect(formatted).toContain('Worked examples')
    expect(formatted).toContain('Keep it concise')

    expect(validateAndFormatQuestionAnswers(batch, { batchId: 'tc-1', skip: true, answers: [] })).toBe(
      'Skip these questions. Use your judgment and state any assumptions.'
    )
  })

  it('formats partial answers and reconstructs persisted toolResult details', () => {
    const batch: UserQuestionBatch = { id: 'tc-9', questions: sampleQuestions }
    expect(formatPartialQuestionAnswers(batch, [])).toBeNull()
    const partial = formatPartialQuestionAnswers(batch, [{ id: 'goal', selected: ['depth'] }])
    expect(partial?.response).toEqual({ batchId: 'tc-9', answers: [{ id: 'goal', selected: ['depth'] }] })
    expect(partial?.text).toBe('What is your main goal?\nDeep dive')

    const record = extractQuestionRecordFromDetails({
      kind: 'user_questions',
      batch,
      response: {
        batchId: 'tc-9',
        answers: [
          { id: 'goal', selected: ['depth'] },
          { id: 'topics', skipped: true },
          { id: 'notes', text: 'Focus on Python' }
        ]
      }
    })
    expect(record).toEqual({
      batch,
      saved: {
        batchId: 'tc-9',
        answers: [
          { id: 'goal', selected: ['depth'] },
          { id: 'topics', skipped: true },
          { id: 'notes', text: 'Focus on Python' }
        ]
      }
    })
    expect(extractQuestionRecordFromDetails({ kind: 'other' })).toBeNull()
  })

  it('includes ask_questions guidance in buildPiframeSystemPrompt', () => {
    const prompt = buildPiframeSystemPrompt()
    expect(prompt).toContain('`ask_questions`')
  })
})

describe('PiHarnessService ask_questions lifecycle', () => {
  let vaultRoot: string

  beforeEach(() => {
    vaultRoot = mkdtempSync(join(tmpdir(), 'piframe-questions-vault-'))
    mkdirSync(join(vaultRoot, 'notes'), { recursive: true })
    writeFileSync(join(vaultRoot, 'notes', 'hello.md'), '# Hello\n', 'utf-8')
  })

  afterEach(() => {
    rmSync(vaultRoot, { recursive: true, force: true })
  })

  it('registers ask_questions on mounted sessions, tracks awaiting_input, steps, and submission', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)
    const events: PiStreamEvent[] = []
    const unsub = service.onEvent((event) => events.push(event))

    try {
      const session = await service.createSession('Questions Chat')
      const internal = service as unknown as {
        sessions: Map<string, { session: { state: { tools: Array<{ name: string }> } }; busy: boolean }>
        requestUserQuestions: (
          sessionId: string,
          batch: UserQuestionBatch,
          signal?: AbortSignal
        ) => Promise<AskQuestionsResolution>
      }
      const managed = internal.sessions.get(session.id)!
      expect(managed.session.state.tools.some((t) => t.name === ASK_QUESTIONS_TOOL_NAME)).toBe(true)

      managed.busy = true
      const tool = createAskQuestionsTool((batch, signal) =>
        internal.requestUserQuestions(session.id, batch, signal)
      )

      const toolPromise = tool.execute(
        'tc-ask-1',
        { questions: sampleQuestions },
        undefined,
        undefined,
        undefined as never
      )

      // Session is now awaiting_input and exposes pending questions.
      const pending = await service.getPendingQuestions(session.id)
      expect(pending?.batch.id).toBe('tc-ask-1')
      expect(pending?.progress).toEqual({ revision: 0, answers: [] })
      expect((await service.listSessions()).find((s) => s.id === session.id)?.status).toBe(
        'awaiting_input'
      )

      // Advance Q1 and Q2.
      const p1 = await service.advanceQuestion(session.id, {
        batchId: 'tc-ask-1',
        revision: 0,
        answer: { id: 'goal', selected: ['depth'] }
      })
      expect(p1).toEqual({ revision: 1, answers: [{ id: 'goal', selected: ['depth'] }] })

      // Stale revision is rejected.
      await expect(
        service.advanceQuestion(session.id, {
          batchId: 'tc-ask-1',
          revision: 0,
          answer: { id: 'topics', selected: ['theory'] }
        })
      ).rejects.toThrow('changed in another window')

      const p2 = await service.advanceQuestion(session.id, {
        batchId: 'tc-ask-1',
        revision: 1,
        answer: { id: 'topics', selected: ['theory', 'examples'] }
      })
      expect(p2.revision).toBe(2)

      // Submit final answer.
      const ok = await service.submitQuestions(
        session.id,
        {
          batchId: 'tc-ask-1',
          answers: [
            { id: 'goal', selected: ['depth'] },
            { id: 'topics', selected: ['theory', 'examples'] },
            { id: 'notes', text: 'Include diagrams' }
          ]
        },
        2
      )
      expect(ok).toBe(true)

      const result = await toolPromise
      expect(result.content[0]?.type === 'text' ? result.content[0].text : '').toContain(
        'Include diagrams'
      )
      expect(result.details?.kind).toBe('user_questions')
      expect(await service.getPendingQuestions(session.id)).toBeNull()
      expect((await service.listSessions()).find((s) => s.id === session.id)?.status).toBe('working')
      expect(events.some((e) => e.type === 'questions_answered' && e.toolCallId === 'tc-ask-1')).toBe(
        true
      )
    } finally {
      unsub()
      await service.dispose()
    }
  })

  it('supersedes pending questions when user sends a regular chat message and preserves partial answers', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)
    const events: PiStreamEvent[] = []
    const unsub = service.onEvent((event) => events.push(event))

    try {
      const session = await service.createSession('Supersede Chat')
      const internal = service as unknown as {
        sessions: Map<string, { session: { steer: (text: string) => Promise<unknown> }; busy: boolean }>
        requestUserQuestions: (
          sessionId: string,
          batch: UserQuestionBatch,
          signal?: AbortSignal
        ) => Promise<{ text: string; response: { batchId: string; answers: unknown[] } }>
      }
      const managed = internal.sessions.get(session.id)!
      const steerSpy = vi.spyOn(managed.session, 'steer').mockResolvedValue('queued' as never)
      managed.busy = true

      const batch: UserQuestionBatch = { id: 'tc-sup', questions: sampleQuestions }
      const pendingPromise = internal.requestUserQuestions(session.id, batch)

      await service.advanceQuestion(session.id, {
        batchId: 'tc-sup',
        revision: 0,
        answer: { id: 'goal', selected: ['speed'] }
      })

      await service.sendMessage(session.id, 'Actually just give me a 3-bullet summary.')

      expect(steerSpy).toHaveBeenCalledWith('Actually just give me a 3-bullet summary.')
      const resolution = await pendingPromise
      expect(resolution.text).toContain('Fast overview')
      expect(resolution.text).toContain('sent a chat message instead')
      expect(resolution.response).toEqual({
        batchId: 'tc-sup',
        answers: [{ id: 'goal', selected: ['speed'] }]
      })
      expect(await service.getPendingQuestions(session.id)).toBeNull()
      expect(events.some((e) => e.type === 'questions_answered' && e.toolCallId === 'tc-sup')).toBe(
        true
      )
    } finally {
      unsub()
      await service.dispose()
    }
  })

  it('aborts pending questions cleanly and reconstructs persisted questions on reload', async () => {
    const vault = createMockVault(vaultRoot)
    const service = new PiHarnessService(vault)

    try {
      const session = await service.createSession('Abort & History Chat')
      const internal = service as unknown as {
        sessions: Map<string, { sessionManager: { appendMessage: (msg: unknown) => void }; busy: boolean }>
        requestUserQuestions: (
          sessionId: string,
          batch: UserQuestionBatch,
          signal?: AbortSignal
        ) => Promise<unknown>
      }
      const managed = internal.sessions.get(session.id)!
      const batch: UserQuestionBatch = { id: 'tc-abort', questions: [sampleQuestions[0]!] }

      const pendingPromise = internal.requestUserQuestions(session.id, batch)
      await service.abort(session.id)
      await expect(pendingPromise).rejects.toThrow('Operation aborted')
      expect(await service.getPendingQuestions(session.id)).toBeNull()

      // Append a tool-call-only ask_questions assistant turn + toolResult + follow-up assistant turn.
      const savedBatch: UserQuestionBatch = { id: 'tc-hist-1', questions: [sampleQuestions[0]!] }
      const savedResponse = {
        batchId: 'tc-hist-1',
        answers: [{ id: 'goal', selected: ['depth'] }]
      }
      managed.sessionManager.appendMessage({
        role: 'user',
        content: 'Help me study',
        timestamp: 1000
      })
      managed.sessionManager.appendMessage({
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'tc-hist-1', name: 'ask_questions', arguments: { questions: savedBatch.questions } }],
        api: 'anthropic-messages',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: 'toolUse',
        timestamp: 1010
      })
      managed.sessionManager.appendMessage({
        role: 'toolResult',
        toolCallId: 'tc-hist-1',
        toolName: 'ask_questions',
        content: [{ type: 'text', text: 'What is your main goal?\nDeep dive' }],
        details: { kind: 'user_questions', batch: savedBatch, response: savedResponse },
        isError: false,
        timestamp: 1020
      })
      managed.sessionManager.appendMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'Great, here is a deep-dive plan.' }],
        api: 'anthropic-messages',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: 'stop',
        timestamp: 1030
      })

      const messages = await service.getSessionMessages(session.id)
      // Must preserve the tool-call-only ask_questions turn in chronological order before the final reply.
      expect(messages).toHaveLength(3)
      expect(messages[1]?.questions).toEqual([{ batch: savedBatch, saved: savedResponse }])
      expect(messages[2]?.text).toBe('Great, here is a deep-dive plan.')
    } finally {
      await service.dispose()
    }
  })
})
