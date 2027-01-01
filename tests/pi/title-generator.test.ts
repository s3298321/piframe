import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Api, AssistantMessage, Model } from '@earendil-works/pi-ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PiframeExtensionManager } from '../../src/main/extensions'
import {
  buildTitleGenerationPrompt,
  generateThreadTitle,
  PiAuthManager,
  PiSdkService,
  sanitizeGeneratedTitle,
  type TitleGenerationRuntime
} from '../../src/main/pi'
import { ProjectManager } from '../../src/main/project'
import type { PiStreamEvent, ThreadTitleGenerationSettings } from '../../src/shared/types'

function makeModel(overrides: Partial<Model<Api>> = {}): Model<Api> {
  return {
    id: 'claude-haiku-4-5',
    name: 'Claude Haiku 4.5',
    api: 'anthropic-messages',
    provider: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    reasoning: true,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200000,
    maxTokens: 8192,
    ...overrides
  } as Model<Api>
}

function makeAssistantResponse(
  text: string,
  overrides: Partial<AssistantMessage> = {}
): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'anthropic-messages',
    provider: 'anthropic',
    model: 'claude-haiku-4-5',
    usage: {
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    },
    stopReason: 'stop',
    timestamp: Date.now(),
    ...overrides
  }
}

describe('title-generator unit tests', () => {
  it('sanitizes quotes, markdown, prefixes, multi-line extras, trailing periods, and excess length', () => {
    expect(sanitizeGeneratedTitle('  "Tesla Stock Research Sheet."  \nExtra line')).toBe(
      'Tesla Stock Research Sheet'
    )
    expect(sanitizeGeneratedTitle('Title: **Fixing Vitest JSDOM Focus**')).toBe(
      'Fixing Vitest JSDOM Focus'
    )
    expect(sanitizeGeneratedTitle('# `SQLite Migration Plan`')).toBe('SQLite Migration Plan')
    expect(sanitizeGeneratedTitle('Thread title: How does OAuth work?')).toBe(
      'How does OAuth work?'
    )
    expect(sanitizeGeneratedTitle('   \n  ')).toBeNull()

    const veryLong =
      'A remarkably verbose generated thread title that goes on well past the seventy two character maximum limit'
    const sanitized = sanitizeGeneratedTitle(veryLong)
    expect(sanitized).not.toBeNull()
    expect(sanitized!.length).toBeLessThanOrEqual(72)
    expect(sanitized!.endsWith('…')).toBe(true)
  })

  it('builds XML-delimited prompt with user message and assistant response', () => {
    const prompt = buildTitleGenerationPrompt('Compare TSLA and RIVN', 'Here is a table...')
    expect(prompt).toContain('<user_message>\nCompare TSLA and RIVN\n</user_message>')
    expect(prompt).toContain('<assistant_response>\nHere is a table...\n</assistant_response>')
  })

  it('calls completeSimple with reasoning omitted when thinkingLevel is off, and clamped reasoning when enabled', async () => {
    const reasoningModel = makeModel({ reasoning: true })
    const nonReasoningModel = makeModel({
      id: 'gpt-4o-mini',
      provider: 'openai',
      reasoning: false
    })
    const completeSimple = vi.fn<TitleGenerationRuntime['completeSimple']>(async () =>
      makeAssistantResponse('  "Tesla Stock Lookup Sheet." ')
    )
    const runtime: TitleGenerationRuntime = {
      getModel: (providerId, modelId) => {
        if (providerId === 'anthropic' && modelId === 'claude-haiku-4-5') return reasoningModel
        if (providerId === 'openai' && modelId === 'gpt-4o-mini') return nonReasoningModel
        return undefined
      },
      hasConfiguredAuth: (providerId) => providerId === 'anthropic' || providerId === 'openai',
      completeSimple
    }

    // 1. Disabled -> no call
    const disabled = await generateThreadTitle({
      userMessage: 'hello',
      assistantResponse: 'hi',
      config: { enabled: false, provider: 'anthropic', modelId: 'claude-haiku-4-5', thinkingLevel: 'off' },
      runtime
    })
    expect(disabled).toBeNull()
    expect(completeSimple).not.toHaveBeenCalled()

    // 2. Enabled with reasoning 'off' -> passes maxTokens: 100 and omits reasoning
    const offTitle = await generateThreadTitle({
      userMessage: 'can you create a new sheet and look up tesla',
      assistantResponse: 'Sure, I created a Tesla spreadsheet.',
      config: { enabled: true, provider: 'anthropic', modelId: 'claude-haiku-4-5', thinkingLevel: 'off' },
      runtime
    })
    expect(offTitle).toBe('Tesla Stock Lookup Sheet')
    expect(completeSimple).toHaveBeenCalledTimes(1)
    const firstOpts = completeSimple.mock.calls[0]![2]
    expect(firstOpts?.reasoning).toBeUndefined()
    expect(firstOpts?.maxTokens).toBe(100)
    expect(firstOpts?.cacheRetention).toBe('none')

    // 3. Enabled with reasoning 'low' on reasoning model -> passes reasoning: 'low', omits maxTokens
    await generateThreadTitle({
      userMessage: 'debug auth',
      assistantResponse: '[Model error: Rate limit]',
      config: { enabled: true, provider: 'anthropic', modelId: 'claude-haiku-4-5', thinkingLevel: 'low' },
      runtime
    })
    const secondOpts = completeSimple.mock.calls[1]![2]
    expect(secondOpts?.reasoning).toBe('low')
    expect(secondOpts?.maxTokens).toBeUndefined()

    // 4. Non-reasoning model clamps 'high' down to 'off'
    await generateThreadTitle({
      userMessage: 'summarize notes',
      assistantResponse: 'Done',
      config: { enabled: true, provider: 'openai', modelId: 'gpt-4o-mini', thinkingLevel: 'high' },
      runtime
    })
    const thirdOpts = completeSimple.mock.calls[2]![2]
    expect(thirdOpts?.reasoning).toBeUndefined()
    expect(thirdOpts?.maxTokens).toBe(100)
  })

  it('returns null gracefully on error stopReason or thrown exception', async () => {
    const model = makeModel()
    const runtimeErrorStop: TitleGenerationRuntime = {
      getModel: () => model,
      hasConfiguredAuth: () => true,
      completeSimple: async () =>
        makeAssistantResponse('', { stopReason: 'error', errorMessage: 'Upstream error' })
    }
    expect(
      await generateThreadTitle({
        userMessage: 'hi',
        assistantResponse: 'hello',
        config: { enabled: true, provider: 'anthropic', modelId: model.id, thinkingLevel: 'off' },
        runtime: runtimeErrorStop
      })
    ).toBeNull()

    const runtimeThrow: TitleGenerationRuntime = {
      getModel: () => model,
      hasConfiguredAuth: () => true,
      completeSimple: async () => {
        throw new Error('network failed')
      }
    }
    expect(
      await generateThreadTitle({
        userMessage: 'hi',
        assistantResponse: 'hello',
        config: { enabled: true, provider: 'anthropic', modelId: model.id, thinkingLevel: 'off' },
        runtime: runtimeThrow
      })
    ).toBeNull()
  })
})

describe('PiSdkService automatic thread title generation lifecycle', () => {
  let tempDir: string
  let userDataDir: string
  let projectDir: string
  let piAgentDir: string
  let vm: ProjectManager
  let authManager: PiAuthManager
  let extManager: PiframeExtensionManager

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-title-svc-')))
    userDataDir = path.join(tempDir, 'user-data')
    projectDir = path.join(tempDir, 'project')
    piAgentDir = path.join(tempDir, 'pi-agent')
    mkdirSync(userDataDir, { recursive: true })
    mkdirSync(projectDir, { recursive: true })
    mkdirSync(piAgentDir, { recursive: true })
    vm = new ProjectManager({ piframeHomeDir: userDataDir })
    vm.open(projectDir)
    authManager = new PiAuthManager({ agentDir: piAgentDir })
    extManager = new PiframeExtensionManager()
  })

  afterEach(async () => {
    await authManager.dispose()
    vm.close()
    rmSync(tempDir, { recursive: true, force: true })
  })

  const enabledConfig: ThreadTitleGenerationSettings = {
    enabled: true,
    provider: 'anthropic',
    modelId: 'claude-haiku-4-5',
    thinkingLevel: 'low'
  }

  function accessManaged(service: PiSdkService, sessionId: string) {
    const sessionsMap = (
      service as unknown as {
        sessions: Map<
          string,
          {
            session: {
              prompt: (...args: unknown[]) => Promise<void>
              messages: unknown[]
              setSessionName: (name: string) => void
            }
          }
        >
        handleAgentEvent: (managed: unknown, event: unknown) => void
      }
    )
    return {
      managed: sessionsMap.sessions.get(sessionId)!,
      emitAgentEvent: (event: unknown) =>
        sessionsMap.handleAgentEvent(sessionsMap.sessions.get(sessionId)!, event)
    }
  }

  it('sets trimmed initial message first, then generates and emits the AI title after the first response finishes (and not on the second message)', async () => {
    vm.updateSettings({ threadTitleGeneration: enabledConfig })
    const generateTitle = vi.fn(async () => 'Tesla Stock Research Sheet')
    const service = new PiSdkService(vm, {
      authManager,
      extensionManager: extManager,
      agentDir: piAgentDir,
      generateTitle
    })

    const events: PiStreamEvent[] = []
    service.onEvent((e) => events.push(e))

    try {
      const created = await service.createSession()
      const { managed, emitAgentEvent } = accessManaged(service, created.id)
      let turn = 0
      managed.session.prompt = vi.fn(async () => {
        turn += 1
        emitAgentEvent({ type: 'agent_start' })
        emitAgentEvent({
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: turn === 1 ? 'Created a sheet with TSLA data.' : 'Second reply' }],
            stopReason: 'stop',
            timestamp: Date.now()
          }
        })
        emitAgentEvent({ type: 'agent_end' })
      })

      await service.sendMessage(
        created.id,
        'can you create a new sheet, look up tesla stock price and summarize it for me'
      )

      // Wait for async prompt + async title generation microtasks.
      await vi.waitFor(() => {
        expect(generateTitle).toHaveBeenCalledTimes(1)
      })
      await vi.waitFor(() => {
        const latest = events
          .filter((e): e is Extract<PiStreamEvent, { type: 'session_updated' }> => e.type === 'session_updated')
          .at(-1)
        expect(latest?.session.title).toBe('Tesla Stock Research Sheet')
      })

      // First session_updated after sendMessage had the trimmed initial user message.
      const titleUpdates = events
        .filter((e): e is Extract<PiStreamEvent, { type: 'session_updated' }> => e.type === 'session_updated')
        .map((e) => e.session.title)
      expect(titleUpdates).toContain('can you create a new sheet, look up tesla stock')
      expect(titleUpdates.at(-1)).toBe('Tesla Stock Research Sheet')

      // Generator received both initial user message, assistant response, and configured settings.
      expect(generateTitle).toHaveBeenCalledWith(
        expect.objectContaining({
          userMessage: 'can you create a new sheet, look up tesla stock price and summarize it for me',
          assistantResponse: 'Created a sheet with TSLA data.',
          config: enabledConfig
        })
      )

      // Sending a second message does NOT re-trigger title generation.
      await service.sendMessage(created.id, 'Now add Rivian as well')
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(generateTitle).toHaveBeenCalledTimes(1)
    } finally {
      await service.dispose()
    }
  })

  it('triggers title generation even when the first model response ends with an error or prompt rejects', async () => {
    vm.updateSettings({ threadTitleGeneration: enabledConfig })
    const generateTitle = vi.fn(async () => 'API Auth Troubleshooting')
    const service = new PiSdkService(vm, {
      authManager,
      extensionManager: extManager,
      agentDir: piAgentDir,
      generateTitle
    })

    const events: PiStreamEvent[] = []
    service.onEvent((e) => events.push(e))

    try {
      // Case A: prompt rejects before agent_end
      const s1 = await service.createSession()
      const { managed: m1 } = accessManaged(service, s1.id)
      m1.session.prompt = vi.fn(async () => {
        throw new Error('401 Unauthorized')
      })

      await service.sendMessage(s1.id, 'Help me debug my API key setup')

      await vi.waitFor(() => {
        expect(generateTitle).toHaveBeenCalledTimes(1)
      })
      expect(generateTitle).toHaveBeenCalledWith(
        expect.objectContaining({
          userMessage: 'Help me debug my API key setup',
          assistantResponse: '[Model error: 401 Unauthorized]'
        })
      )
      await vi.waitFor(async () => {
        const listed = await service.listSessions()
        expect(listed.find((s) => s.id === s1.id)?.title).toBe('API Auth Troubleshooting')
      })

      // Case B: assistant message ends with stopReason: 'error' + agent_end
      const s2 = await service.createSession()
      const { managed: m2, emitAgentEvent } = accessManaged(service, s2.id)
      m2.session.prompt = vi.fn(async () => {
        emitAgentEvent({ type: 'agent_start' })
        emitAgentEvent({
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [],
            stopReason: 'error',
            errorMessage: 'Rate limit exceeded',
            timestamp: Date.now()
          }
        })
        emitAgentEvent({ type: 'agent_end' })
      })

      await service.sendMessage(s2.id, 'Analyze quarterly revenue trends')
      await vi.waitFor(() => {
        expect(generateTitle).toHaveBeenCalledTimes(2)
      })
      expect(generateTitle).toHaveBeenLastCalledWith(
        expect.objectContaining({
          userMessage: 'Analyze quarterly revenue trends',
          assistantResponse: '[Model error: Rate limit exceeded]'
        })
      )
    } finally {
      await service.dispose()
    }
  })

  it('does not generate titles when disabled by default, and never overwrites a manual rename', async () => {
    // A denied folder cannot turn title generation on or redirect the provider.
    vm.setProjectTrusted(projectDir, true)
    vm.updateSettings({ threadTitleGeneration: enabledConfig }, 'project')
    const generateTitle = vi.fn<() => Promise<string | null>>(async () => 'Should Not Apply')
    const service = new PiSdkService(vm, {
      authManager,
      extensionManager: extManager,
      agentDir: piAgentDir,
      generateTitle
    })

    try {
      await service.setProjectTrust('denied')
      const s1 = await service.createSession()
      const { managed: m1, emitAgentEvent: emit1 } = accessManaged(service, s1.id)
      m1.session.prompt = vi.fn(async () => {
        emit1({ type: 'agent_start' })
        emit1({
          type: 'message_end',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Hi!' }], stopReason: 'stop', timestamp: Date.now() }
        })
        emit1({ type: 'agent_end' })
      })
      await service.sendMessage(s1.id, 'hello there')
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(generateTitle).not.toHaveBeenCalled()
      expect((await service.listSessions()).find((s) => s.id === s1.id)?.title).toBe('hello there')

      // Now enable, but manually rename while title generation is in flight:
      vm.updateSettings({ threadTitleGeneration: enabledConfig })
      let resolveTitle!: (value: string | null) => void
      generateTitle.mockImplementationOnce(
        () =>
          new Promise<string | null>((resolve) => {
            resolveTitle = resolve
          })
      )

      const s2 = await service.createSession()
      const { managed: m2, emitAgentEvent: emit2 } = accessManaged(service, s2.id)
      m2.session.prompt = vi.fn(async () => {
        emit2({ type: 'agent_start' })
        emit2({
          type: 'message_end',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Done!' }], stopReason: 'stop', timestamp: Date.now() }
        })
        emit2({ type: 'agent_end' })
      })

      await service.sendMessage(s2.id, 'write release notes')
      await vi.waitFor(() => {
        expect(generateTitle).toHaveBeenCalledTimes(1)
      })

      // User manually renames before the async title resolves.
      await service.renameSession(s2.id, 'My Custom Title')
      resolveTitle('Late Generated Title')
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect((await service.listSessions()).find((s) => s.id === s2.id)?.title).toBe('My Custom Title')
    } finally {
      await service.dispose()
    }
  })
})
