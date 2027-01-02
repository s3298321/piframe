// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PiChatMessage,
  PiframeChatBlockContribution,
  PiSessionSummary,
  PiStreamEvent
} from '../../src/shared/types'
import type {
  ChatBlockContext,
  ExtensionModuleLoader
} from '../../src/renderer/extensions/ExtensionHost'
import type { ExtensionRegistryState } from '../../src/renderer/extensions/useExtensions'
import SideChatPanel from '../../src/renderer/sidechat/SideChatPanel'
import { usePiChat, type PiChatState } from '../../src/renderer/sidechat/usePiChat'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushReact(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function makeSession(): PiSessionSummary {
  return {
    id: 'session-1',
    sessionFile: '/tmp/session-1.jsonl',
    title: 'Test chat',
    createdAt: 1000,
    updatedAt: 1000,
    lastUserMessageAt: 1000,
    messageCount: 1,
    provider: 'anthropic',
    modelId: 'claude-sonnet-4-5',
    thinkingLevel: 'medium',
    status: 'idle'
  }
}

function makeChatState(overrides: Partial<PiChatState> = {}): PiChatState {
  const session = makeSession()
  return {
    piEnvironment: {
      agentDir: '/tmp/.pi/agent',
      sdkVersion: '1.10.0',
      trust: { state: 'not_needed', detectedPaths: [] },
      loadedExtensionCount: 1,
      loadedSkillCount: 0,
      loadedPromptCount: 0,
      diagnostics: []
    },
    liveState: null,
    sessions: [session],
    activeId: session.id,
    activeSession: session,
    messages: [],
    queuedSteering: [],
    queuedFollowUp: [],
    streamingText: null,
    streamingThinking: null,
    liveTools: [],
    pendingExtensionDialog: null,
    pendingChatBlockRequest: null,
    extensionNotifications: [],
    extensionStatuses: {},
    extensionWidgets: {},
    extensionCommands: [],
    busy: new Set(),
    streaming: false,
    models: [
      {
        provider: 'anthropic',
        id: 'claude-sonnet-4-5',
        name: 'Claude Sonnet 4.5',
        reasoning: true,
        input: ['text'],
        contextWindow: 200000,
        maxTokens: 8192,
        available: true
      }
    ],
    loading: false,
    error: null,
    voiceProviders: [],
    openSession: vi.fn(),
    startNew: vi.fn(),
    ensureMaterialized: vi.fn(async () => session),
    syncSessionMessages: vi.fn(),
    renameSession: vi.fn(async () => undefined),
    deleteSession: vi.fn(async () => undefined),
    send: vi.fn(async () => true),
    abort: vi.fn(async () => undefined),
    removeQueuedFollowUp: vi.fn(async () => null),
    promoteQueuedFollowUp: vi.fn(async () => false),
    respondExtensionDialog: vi.fn(async () => true),
    respondChatBlockRequest: vi.fn(async () => true),
    dismissExtensionNotification: vi.fn(),
    setModel: vi.fn(async () => undefined),
    setThinkingLevel: vi.fn(async () => undefined),
    reloadResources: vi.fn(async () => undefined),
    setProjectTrust: vi.fn(async () => undefined),
    refreshSessions: vi.fn(async () => [session]),
    searchSessions: vi.fn(async () => []),
    setViewedSession: vi.fn(async () => undefined),
    refreshCatalog: vi.fn(async () => undefined),
    clearError: vi.fn(),
    ...overrides
  }
}

describe('SideChatPanel custom extension chat blocks', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      }
    )
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    ;(window as unknown as { piframe: unknown }).piframe = {
      extensions: {
        callBackend: vi.fn(),
        onEvent: vi.fn(() => () => {})
      }
    }
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    delete (window as unknown as { piframe?: unknown }).piframe
    vi.unstubAllGlobals()
  })

  it('mounts interactive pending chat block (ask_questions), completed tool block, and custom message block', async () => {
    const block: PiframeChatBlockContribution = {
      extensionId: 'ask-ext',
      id: 'ask-questions-card',
      toolNames: ['ask_questions'],
      requestTypes: ['ask_questions.prompt'],
      customTypes: ['quiz_summary'],
      entryUrl: 'piframe-ext://ask-ext/piframe/block.mjs?v=1'
    }

    const extensions: ExtensionRegistryState = {
      extensions: [],
      loading: false,
      workspaces: [],
      settingsTabs: [],
      titleBarItems: [],
      findFileHandler: () => null,
      findFileHandlers: () => ({
        active: null,
        defaultHandler: null,
        handlers: [],
        overrideTarget: null
      }),
      findWorkspace: () => null,
      findSettingsTab: () => null,
      findChatBlockForTool: (name) => (name === 'ask_questions' ? block : null),
      findChatBlockForCustomType: (t) => (t === 'quiz_summary' ? block : null),
      findChatBlockForRequest: (r) => (r === 'ask_questions.prompt' ? block : null),
      refresh: async () => undefined
    }

    const respondChatBlockRequest = vi.fn(async () => true)

    const messages: PiChatMessage[] = [
      {
        id: 'm1',
        role: 'assistant',
        text: 'Recorded your answers.',
        timestamp: 1000,
        toolCalls: [
          {
            toolCallId: 'tc-1',
            toolName: 'ask_questions',
            status: 'done',
            details: { chosen: 'Option A' },
            startedAt: 900,
            endedAt: 950
          }
        ]
      },
      {
        id: 'm2',
        role: 'custom',
        customType: 'quiz_summary',
        customData: { score: 95 },
        text: 'Quiz finished',
        timestamp: 1100
      }
    ]

    const chat = makeChatState({
      messages,
      pendingChatBlockRequest: {
        requestId: 'req-42',
        sessionId: 'session-1',
        requestType: 'ask_questions.prompt',
        toolCallId: 'tc-2',
        payload: { question: 'Pick a color' }
      },
      respondChatBlockRequest
    })

    const loader: ExtensionModuleLoader = async () => ({
      default: (el, rawCtx) => {
        const ctx = rawCtx as ChatBlockContext
        if (ctx.mode === 'pending') {
          const btn = document.createElement('button')
          btn.textContent = 'Submit Blue'
          btn.onclick = () => void ctx.respond?.({ color: 'blue' })
          el.appendChild(btn)
        } else if (ctx.mode === 'tool') {
          el.textContent = `ToolBlock:${(ctx.details as { chosen: string }).chosen}`
        } else if (ctx.mode === 'custom') {
          el.textContent = `CustomBlock:${(ctx.customData as { score: number }).score}`
        }
      }
    })

    await act(async () => {
      root.render(
        <SideChatPanel
          projectPath="/project"
          visible={true}
          width={380}
          textScale={1}
          chat={chat}
          quote={null}
          extensions={extensions}
          moduleLoader={loader}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })
    await flushReact()

    expect(container.textContent).toContain('ToolBlock:Option A')
    expect(container.textContent).toContain('CustomBlock:95')

    const submitBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Submit Blue'
    )
    expect(submitBtn).toBeDefined()

    await act(async () => {
      submitBtn!.click()
    })
    expect(respondChatBlockRequest).toHaveBeenCalledWith('req-42', { value: { color: 'blue' } })
  })

  it('filters duplicate liveTool pill and suppresses typing dots while pending chat block or dialog is active', async () => {
    const block: PiframeChatBlockContribution = {
      extensionId: 'ask-ext',
      id: 'ask-questions-card',
      toolNames: ['ask_questions'],
      requestTypes: ['ask_questions.prompt'],
      entryUrl: 'piframe-ext://ask-ext/piframe/block.mjs?v=1'
    }

    const extensions: ExtensionRegistryState = {
      extensions: [],
      loading: false,
      workspaces: [],
      settingsTabs: [],
      titleBarItems: [],
      findFileHandler: () => null,
      findFileHandlers: () => ({
        active: null,
        defaultHandler: null,
        handlers: [],
        overrideTarget: null
      }),
      findWorkspace: () => null,
      findSettingsTab: () => null,
      findChatBlockForTool: (name) => (name === 'ask_questions' ? block : null),
      findChatBlockForCustomType: () => null,
      findChatBlockForRequest: (r) => (r === 'ask_questions.prompt' ? block : null),
      refresh: async () => undefined
    }

    const loader: ExtensionModuleLoader = async () => ({
      default: (el, rawCtx) => {
        const ctx = rawCtx as ChatBlockContext
        el.textContent =
          ctx.mode === 'pending'
            ? 'PendingAskCard'
            : `CompletedAskCard:${(ctx.details as { answer?: string } | undefined)?.answer ?? 'none'}`
      }
    })

    const renderPanel = async (chat: PiChatState): Promise<void> => {
      await act(async () => {
        root.render(
          <SideChatPanel
            projectPath="/project"
            visible={true}
            width={380}
            textScale={1}
            chat={chat}
            quote={null}
            extensions={extensions}
            moduleLoader={loader}
            onQuoteClear={() => undefined}
            onAskAbout={() => undefined}
            onWidthChange={() => undefined}
            onOpenSettings={() => undefined}
          />
        )
      })
      await flushReact()
    }

    // 1. Active pendingChatBlockRequest matching tc-ask: filters out tc-ask from liveTools,
    // keeps unrelated live tool (read), suppresses chat-typing dots, and avoids duplicate tool block.
    await renderPanel(
      makeChatState({
        streaming: true,
        streamingText: '',
        messages: [
          {
            id: 'a-live',
            role: 'assistant',
            text: '',
            timestamp: 1000,
            toolCalls: [
              {
                toolCallId: 'tc-ask',
                toolName: 'ask_questions',
                status: 'running',
                startedAt: 1000
              }
            ]
          }
        ],
        liveTools: [
          {
            toolCallId: 'tc-ask',
            toolName: 'ask_questions',
            status: 'running',
            startedAt: 1000
          },
          {
            toolCallId: 'tc-read',
            toolName: 'read',
            status: 'running',
            startedAt: 1001
          }
        ],
        pendingChatBlockRequest: {
          requestId: 'req-1',
          sessionId: 'session-1',
          requestType: 'ask_questions.prompt',
          toolCallId: 'tc-ask',
          payload: {}
        }
      })
    )

    expect(container.textContent).toContain('PendingAskCard')
    expect(container.textContent).not.toContain('CompletedAskCard')
    const toolCards = Array.from(container.querySelectorAll('.project-tool-card'))
    expect(toolCards).toHaveLength(1)
    expect(toolCards[0]!.textContent).toContain('read')
    expect(toolCards[0]!.textContent).not.toContain('ask_questions')
    expect(container.querySelector('.chat-typing')).toBeNull()

    // 2. When only tc-ask is in liveTools while pending, no partial turn or typing dots render.
    await renderPanel(
      makeChatState({
        streaming: true,
        streamingText: '',
        liveTools: [
          {
            toolCallId: 'tc-ask',
            toolName: 'ask_questions',
            status: 'running',
            startedAt: 1000
          }
        ],
        pendingChatBlockRequest: {
          requestId: 'req-1',
          sessionId: 'session-1',
          requestType: 'ask_questions.prompt',
          toolCallId: 'tc-ask',
          payload: {}
        }
      })
    )
    expect(container.querySelector('.chat-turn.assistant.partial')).toBeNull()
    expect(container.querySelector('.chat-typing')).toBeNull()

    // 3. Once pending request resolves and tc-ask completes with details (still before agent_end),
    // the completed mode:'tool' block renders and tc-ask is not duplicated as a generic liveTool pill.
    await renderPanel(
      makeChatState({
        streaming: true,
        streamingText: '',
        messages: [
          {
            id: 'a-live',
            role: 'assistant',
            text: '',
            timestamp: 1000,
            toolCalls: [
              {
                toolCallId: 'tc-ask',
                toolName: 'ask_questions',
                status: 'done',
                details: { answer: 'Blue' },
                startedAt: 1000,
                endedAt: 1050
              }
            ]
          }
        ],
        liveTools: [
          {
            toolCallId: 'tc-ask',
            toolName: 'ask_questions',
            status: 'done',
            details: { answer: 'Blue' },
            startedAt: 1000,
            endedAt: 1050
          }
        ],
        pendingChatBlockRequest: null
      })
    )
    expect(container.textContent).toContain('CompletedAskCard:Blue')
    expect(container.querySelectorAll('.project-tool-card')).toHaveLength(0)
    expect(container.querySelector('.chat-typing')).not.toBeNull()

    // 4. Pending extension dialog also suppresses chat-typing dots.
    await renderPanel(
      makeChatState({
        streaming: true,
        streamingText: '',
        pendingExtensionDialog: {
          requestId: 'dlg-9',
          sessionId: 'session-1',
          kind: 'confirm',
          title: 'Proceed?'
        }
      })
    )
    expect(container.textContent).toContain('Proceed?')
    expect(container.querySelector('.chat-typing')).toBeNull()
  })

  it('auto-scrolls transcript when pendingChatBlockRequest or pendingExtensionDialog opens', async () => {
    const renderPanel = async (chat: PiChatState): Promise<void> => {
      await act(async () => {
        root.render(
          <SideChatPanel
            projectPath="/project"
            visible={true}
            width={380}
            textScale={1}
            chat={chat}
            quote={null}
            onQuoteClear={() => undefined}
            onAskAbout={() => undefined}
            onWidthChange={() => undefined}
            onOpenSettings={() => undefined}
          />
        )
      })
      await flushReact()
    }

    await renderPanel(makeChatState())

    const scroller = container.querySelector<HTMLDivElement>('.sidechat-scroll')!
    expect(scroller).not.toBeNull()

    let scrollHeight = 500
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 300 })
    Object.defineProperty(scroller, 'scrollHeight', {
      configurable: true,
      get: () => scrollHeight
    })
    scroller.scrollTop = 200

    // Simulate content growing when a pending chat block opens.
    scrollHeight = 900
    await renderPanel(
      makeChatState({
        pendingChatBlockRequest: {
          requestId: 'req-scroll-1',
          sessionId: 'session-1',
          requestType: 'ask_questions.prompt',
          toolCallId: 'tc-scroll',
          payload: {}
        }
      })
    )
    expect(scroller.scrollTop).toBe(900)

    // Simulate content growing further when a pending extension dialog opens.
    scrollHeight = 1200
    await renderPanel(
      makeChatState({
        pendingExtensionDialog: {
          requestId: 'dlg-scroll-2',
          sessionId: 'session-1',
          kind: 'confirm',
          title: 'Confirm scroll'
        }
      })
    )
    expect(scroller.scrollTop).toBe(1200)
  })

  it('hydrates live assistant toolCalls on tool_end in usePiChat so completed mode:tool chat blocks render before agent_end', async () => {
    let streamListener: ((event: PiStreamEvent) => void) | null = null
    const session = makeSession()

    ;(window as unknown as { piframe: unknown }).piframe = {
      extensions: {
        callBackend: vi.fn(),
        onEvent: vi.fn(() => () => {})
      },
      pi: {
        getEnvironment: vi.fn(async () => ({
          agentDir: '/tmp/.pi/agent',
          sdkVersion: '1.10.0',
          trust: { state: 'not_needed', detectedPaths: [] },
          loadedExtensionCount: 1,
          loadedSkillCount: 0,
          loadedPromptCount: 0,
          diagnostics: []
        })),
        listSessions: vi.fn(async () => [session]),
        getSessionMessages: vi.fn(async () => []),
        getPendingExtensionDialog: vi.fn(async () => null),
        getPendingChatBlockRequest: vi.fn(async () => null),
        listModels: vi.fn(async () => [
          {
            provider: 'anthropic',
            id: 'claude-sonnet-4-5',
            name: 'Claude Sonnet 4.5',
            reasoning: true,
            input: ['text'],
            contextWindow: 200000,
            maxTokens: 8192,
            available: true
          }
        ]),
        listCommands: vi.fn(async () => []),
        getLiveState: vi.fn(async () => null),
        setViewedSession: vi.fn(async () => undefined),
        respondChatBlockRequest: vi.fn(async () => true),
        onEvent: vi.fn((cb: (event: PiStreamEvent) => void) => {
          streamListener = cb
          return () => {
            streamListener = null
          }
        })
      }
    }

    const block: PiframeChatBlockContribution = {
      extensionId: 'ask-ext',
      id: 'ask-questions-card',
      toolNames: ['ask_questions'],
      requestTypes: ['ask_questions.prompt'],
      entryUrl: 'piframe-ext://ask-ext/piframe/block.mjs?v=1'
    }

    const extensions: ExtensionRegistryState = {
      extensions: [],
      loading: false,
      workspaces: [],
      settingsTabs: [],
      titleBarItems: [],
      findFileHandler: () => null,
      findFileHandlers: () => ({
        active: null,
        defaultHandler: null,
        handlers: [],
        overrideTarget: null
      }),
      findWorkspace: () => null,
      findSettingsTab: () => null,
      findChatBlockForTool: (name) => (name === 'ask_questions' ? block : null),
      findChatBlockForCustomType: () => null,
      findChatBlockForRequest: (r) => (r === 'ask_questions.prompt' ? block : null),
      refresh: async () => undefined
    }

    const loader: ExtensionModuleLoader = async () => ({
      default: (el, rawCtx) => {
        const ctx = rawCtx as ChatBlockContext
        if (ctx.mode === 'pending') {
          el.textContent = 'LivePendingCard'
        } else if (ctx.mode === 'tool') {
          el.textContent = `LiveToolCard:${ctx.status}:${(ctx.details as { picked?: string } | undefined)?.picked ?? 'none'}`
        }
      }
    })

    function Harness() {
      const chat = usePiChat('/project', true)
      return (
        <SideChatPanel
          projectPath="/project"
          visible={true}
          width={380}
          textScale={1}
          chat={chat}
          quote={null}
          extensions={extensions}
          moduleLoader={loader}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    }

    await act(async () => {
      root.render(<Harness />)
    })
    await flushReact()
    expect(streamListener).not.toBeNull()

    // Simulate live streaming sequence up through tool_end WITHOUT firing agent_end.
    await act(async () => {
      streamListener!({ sessionId: session.id, type: 'agent_start' })
      streamListener!({
        sessionId: session.id,
        type: 'message_end',
        message: {
          id: 'live-a1',
          role: 'assistant',
          text: '',
          timestamp: 1000,
          stopReason: 'toolUse',
          toolCalls: [
            {
              toolCallId: 'tc-live-1',
              toolName: 'ask_questions',
              args: { questions: [{ id: 'q1' }] },
              status: 'running',
              startedAt: 1000
            }
          ]
        }
      })
      streamListener!({
        sessionId: session.id,
        type: 'tool_start',
        activity: {
          toolCallId: 'tc-live-1',
          toolName: 'ask_questions',
          args: { questions: [{ id: 'q1' }] },
          status: 'running',
          startedAt: 1001
        }
      })
      streamListener!({
        sessionId: session.id,
        type: 'extension_chat_block_request',
        pending: {
          requestId: 'req-live-1',
          sessionId: session.id,
          requestType: 'ask_questions.prompt',
          toolCallId: 'tc-live-1',
          payload: { questions: [{ id: 'q1' }] }
        }
      })
    })
    await flushReact()

    expect(container.textContent).toContain('LivePendingCard')
    expect(container.textContent).not.toContain('LiveToolCard')
    expect(container.querySelectorAll('.project-tool-card')).toHaveLength(0)
    expect(container.querySelector('.chat-typing')).toBeNull()

    // User answers -> pending clears -> tool_end arrives with details (still NO agent_end!).
    await act(async () => {
      streamListener!({
        sessionId: session.id,
        type: 'extension_chat_block_request',
        pending: null
      })
      streamListener!({
        sessionId: session.id,
        type: 'tool_end',
        activity: {
          toolCallId: 'tc-live-1',
          toolName: 'ask_questions',
          args: { questions: [{ id: 'q1' }] },
          status: 'done',
          isError: false,
          outputPreview: 'q1: Green',
          details: { picked: 'Green' },
          startedAt: 1001,
          endedAt: 1050
        }
      })
    })
    await flushReact()

    expect(container.textContent).toContain('LiveToolCard:done:Green')
    expect(container.querySelectorAll('.project-tool-card')).toHaveLength(0)
  })
})
