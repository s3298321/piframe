// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PiChatMessage,
  PiframeChatBlockContribution,
  PiSessionSummary
} from '../../src/shared/types'
import type {
  ChatBlockContext,
  ExtensionModuleLoader
} from '../../src/renderer/extensions/ExtensionHost'
import type { ExtensionRegistryState } from '../../src/renderer/extensions/useExtensions'
import SideChatPanel from '../../src/renderer/sidechat/SideChatPanel'
import type { PiChatState } from '../../src/renderer/sidechat/usePiChat'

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
    openSession: vi.fn(),
    startNew: vi.fn(),
    renameSession: vi.fn(async () => undefined),
    deleteSession: vi.fn(async () => undefined),
    send: vi.fn(async () => true),
    abort: vi.fn(async () => undefined),
    respondExtensionDialog: vi.fn(async () => true),
    respondChatBlockRequest: vi.fn(async () => true),
    dismissExtensionNotification: vi.fn(),
    setModel: vi.fn(async () => undefined),
    setThinkingLevel: vi.fn(async () => undefined),
    reloadResources: vi.fn(async () => undefined),
    setVaultTrust: vi.fn(async () => undefined),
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
      findFileHandler: () => null,
      findFileHandlers: () => ({
        active: null,
        defaultHandler: null,
        handlers: [],
        overrideTarget: null
      }),
      findWorkspace: () => null,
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
          vaultPath="/vault"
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
})
