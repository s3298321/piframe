// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PiChatMessage,
  PiSessionSummary,
  PiStatusSnapshot,
  PiToolActivity
} from '../../src/shared/types'
import SideChatPanel from '../../src/renderer/sidechat/SideChatPanel'
import type { PiChatState } from '../../src/renderer/sidechat/usePiChat'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeSession(overrides: Partial<PiSessionSummary> = {}): PiSessionSummary {
  return {
    id: 'session-1',
    sessionFile: '/tmp/session-1.jsonl',
    title: 'Test chat',
    createdAt: 1000,
    updatedAt: 1000,
    lastUserMessageAt: 1000,
    messageCount: 0,
    provider: 'anthropic',
    modelId: 'claude-sonnet-4-5',
    thinkingLevel: 'medium',
    status: 'idle',
    ...overrides
  }
}

function makeReadyStatus(overrides: Partial<PiStatusSnapshot> = {}): PiStatusSnapshot {
  return {
    install: {
      installed: true,
      binaryPath: '/usr/local/bin/pi',
      configuredPath: null,
      version: '1.10.0',
      source: 'path'
    },
    trust: { state: 'not_needed', detectedPaths: [] },
    ...overrides
  }
}

function makeChatState(overrides: Partial<PiChatState> = {}): PiChatState {
  const session = overrides.activeSession ?? makeSession()
  const busy = overrides.busy ?? new Set<string>()
  const activeId = overrides.activeId !== undefined ? overrides.activeId : session.id
  return {
    piStatus: makeReadyStatus(),
    liveState: null,
    sessions: [session],
    activeId,
    activeSession: session,
    messages: [],
    streamingText: null,
    streamingThinking: null,
    liveTools: [],
    pendingExtensionDialog: null,
    extensionNotifications: [],
    extensionStatuses: {},
    extensionWidgets: {},
    extensionCommands: [],
    busy,
    streaming: overrides.streaming ?? (activeId !== null && busy.has(activeId)),
    models: [
      {
        provider: 'anthropic',
        id: 'claude-sonnet-4-5',
        name: 'Claude Sonnet 4.5',
        reasoning: true,
        input: ['text', 'image'],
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
    dismissExtensionNotification: vi.fn(),
    setModel: vi.fn(async () => undefined),
    setThinkingLevel: vi.fn(async () => undefined),
    recheckPiInstall: vi.fn(async () => undefined),
    pickPiBinary: vi.fn(async () => undefined),
    setVaultTrust: vi.fn(async () => undefined),
    refreshSessions: vi.fn(async () => [session]),
    searchSessions: vi.fn(async () => []),
    setViewedSession: vi.fn(async () => undefined),
    refreshCatalog: vi.fn(async () => undefined),
    clearError: vi.fn(),
    ...overrides
  }
}

describe('SideChatPanel', () => {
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
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.unstubAllGlobals()
  })

  it('renders Pi CLI not-found onboarding card and disables composer when pi is not installed', () => {
    const chat = makeChatState({
      piStatus: {
        install: {
          installed: false,
          binaryPath: null,
          configuredPath: null,
          version: null,
          source: 'none'
        },
        trust: { state: 'not_needed', detectedPaths: [] }
      },
      models: []
    })

    act(() => {
      root.render(
        <SideChatPanel
          vaultPath="/tmp/vault"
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

    expect(container.textContent).toContain('Pi CLI not found')
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea.sidechat-input')!
    expect(textarea.disabled).toBe(true)

    const locateBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Locate pi')
    )
    expect(locateBtn).toBeDefined()
    act(() => {
      locateBtn!.click()
    })
    expect(chat.pickPiBinary).toHaveBeenCalledTimes(1)
  })

  it('renders vault .pi/ project trust banner and forwards approval/denial choices', () => {
    const chat = makeChatState({
      piStatus: makeReadyStatus({
        trust: {
          state: 'pending',
          detectedPaths: ['.pi/settings.json', '.pi/extensions']
        }
      })
    })

    act(() => {
      root.render(
        <SideChatPanel
          vaultPath="/tmp/vault"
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

    expect(container.textContent).toContain('Trust this vault')
    expect(container.textContent).toContain('.pi/settings.json')
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea.sidechat-input')!
    expect(textarea.disabled).toBe(true)

    const trustBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Trust .pi/ config')
    )!
    act(() => {
      trustBtn.click()
    })
    expect(chat.setVaultTrust).toHaveBeenCalledWith('approved')
  })

  it('hides persisted tool-call-only turns in final responses and renders live tools while streaming', () => {
    const toolRead: PiToolActivity = {
      toolCallId: 'tc-2',
      toolName: 'read',
      args: { path: 'notes/main.md' },
      status: 'running',
      startedAt: 1020
    }
    const messages: PiChatMessage[] = [
      { id: 'u1', role: 'user', text: 'summarize notes', timestamp: 1000 },
      {
        id: 'a-tool-only',
        role: 'assistant',
        text: '',
        toolCalls: [{ ...toolRead, status: 'done', endedAt: 1030 }],
        timestamp: 1005
      },
      { id: 't1', role: 'toolResult', text: 'contents', timestamp: 1010 },
      {
        id: 'a2',
        role: 'assistant',
        text: 'Summary of `notes/main.md`.',
        timestamp: 1040
      }
    ]

    act(() => {
      root.render(
        <SideChatPanel
          vaultPath="/tmp/vault"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({ messages, liveTools: [toolRead], streamingText: '' })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    expect(container.querySelectorAll('.chat-turn.user')).toHaveLength(1)
    expect(container.querySelector('.chat-answer')?.textContent).toContain('notes/main.md')
    expect(container.querySelectorAll('.project-tool-card')).toHaveLength(1)
  })

  it('renders ExtensionDialog when an RPC extension_ui_request is pending and forwards response', () => {
    const chat = makeChatState({
      pendingExtensionDialog: {
        requestId: 'dlg-1',
        sessionId: 'session-1',
        kind: 'confirm',
        title: 'Run migration?',
        message: 'This modifies local files.'
      }
    })

    act(() => {
      root.render(
        <SideChatPanel
          vaultPath="/tmp/vault"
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

    expect(container.textContent).toContain('Run migration?')
    const confirmBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Confirm'
    )!
    expect(confirmBtn).toBeDefined()
    act(() => {
      confirmBtn.click()
    })
    expect(chat.respondExtensionDialog).toHaveBeenCalledWith('dlg-1', { confirmed: true })
  })
})
