// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PiChatMessage,
  PiEnvironmentInfo,
  PiSessionSummary,
  PiStreamEvent,
  PiToolActivity
} from '../../src/shared/types'
import SideChatPanel from '../../src/renderer/sidechat/SideChatPanel'
import { usePiChat, type PiChatState } from '../../src/renderer/sidechat/usePiChat'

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

function makeReadyEnvironment(overrides: Partial<PiEnvironmentInfo> = {}): PiEnvironmentInfo {
  return {
    agentDir: '/tmp/.pi/agent',
    sdkVersion: '1.10.0',
    trust: { state: 'not_needed', detectedPaths: [] },
    loadedExtensionCount: 0,
    loadedSkillCount: 0,
    loadedPromptCount: 0,
    diagnostics: [],
    ...overrides
  }
}

function makeChatState(overrides: Partial<PiChatState> = {}): PiChatState {
  const session = overrides.activeSession ?? makeSession()
  const busy = overrides.busy ?? new Set<string>()
  const activeId = overrides.activeId !== undefined ? overrides.activeId : session.id
  return {
    piEnvironment: makeReadyEnvironment(),
    liveState: null,
    sessions: [session],
    activeId,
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
    voiceProviders: [],
    openSession: vi.fn(),
    startNew: vi.fn(),
    ensureMaterialized: vi.fn(async () => session),
    syncSessionMessages: vi.fn(),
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

  it('prompts user to configure a provider when no configured models are available', () => {
    const onOpenSettings = vi.fn()
    const chat = makeChatState({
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
          onOpenSettings={onOpenSettings}
        />
      )
    })

    expect(container.textContent).toContain('No model provider signed in')
    const cfgBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Configure Providers')
    )
    expect(cfgBtn).toBeDefined()
    act(() => {
      cfgBtn!.click()
    })
    expect(onOpenSettings).toHaveBeenCalledWith('providers')
  })

  it('renders vault .pi/ project trust banner and forwards approval/denial choices', () => {
    const chat = makeChatState({
      piEnvironment: makeReadyEnvironment({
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

  it('ignores out-of-band voice delegation tool events in usePiChat so liveTools and loader do not get stuck', async () => {
    const session = makeSession()
    let emitEvent: ((ev: PiStreamEvent) => void) | null = null

    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => makeReadyEnvironment()),
        listSessions: vi.fn(async () => [session]),
        getSessionMessages: vi.fn(async () => []),
        getPendingExtensionDialog: vi.fn(async () => null),
        getPendingChatBlockRequest: vi.fn(async () => null),
        listModels: vi.fn(async () => []),
        listCommands: vi.fn(async () => []),
        getLiveState: vi.fn(async () => null),
        setViewedSession: vi.fn(async () => undefined),
        onEvent: vi.fn((cb: (ev: PiStreamEvent) => void) => {
          emitEvent = cb
          return () => {
            emitEvent = null
          }
        })
      },
      voice: {
        listProviders: vi.fn(async () => [])
      }
    }

    let latestChat: PiChatState | null = null
    function Harness(): null {
      latestChat = usePiChat('/tmp/vault-voice-tools', true)
      return null
    }

    await act(async () => {
      root.render(<Harness />)
      await Promise.resolve()
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(emitEvent).not.toBeNull()
    expect(latestChat!.liveTools).toEqual([])

    // Out-of-band voice delegation tool events (no parent agent_start) must not pollute liveTools
    const voiceDelegationTool: PiToolActivity = {
      toolCallId: 'del-1',
      toolName: 'delegate_to_agent',
      label: 'Background agent · gpt-5',
      status: 'running',
      startedAt: 1000
    }
    await act(async () => {
      emitEvent!({ sessionId: session.id, type: 'tool_start', activity: voiceDelegationTool })
      emitEvent!({
        sessionId: session.id,
        type: 'tool_end',
        activity: { ...voiceDelegationTool, status: 'done', endedAt: 1100 }
      })
    })
    expect(latestChat!.liveTools).toEqual([])

    // Normal text run (agent_start -> tool_start -> agent_end) still populates and clears liveTools
    const textTool: PiToolActivity = {
      toolCallId: 'tool-1',
      toolName: 'read',
      status: 'running',
      startedAt: 1200
    }
    await act(async () => {
      emitEvent!({ sessionId: session.id, type: 'agent_start' })
      emitEvent!({ sessionId: session.id, type: 'tool_start', activity: textTool })
    })
    expect(latestChat!.liveTools).toHaveLength(1)

    await act(async () => {
      emitEvent!({ sessionId: session.id, type: 'agent_end' })
    })
    expect(latestChat!.liveTools).toEqual([])

    delete (window as unknown as { piframe?: unknown }).piframe
  })

  it('renders the dictation mic button only when a dictation provider is available', () => {
    const unavailableChat = makeChatState({
      dictationProviders: [
        {
          id: 'openai',
          name: 'OpenAI',
          transport: 'webrtc-sdp',
          available: false,
          unavailableReason: 'Add an OpenAI API key',
          defaultModel: 'gpt-live-transcribe',
          models: [
            { id: 'gpt-live-transcribe', name: 'GPT Live Transcribe', transport: 'webrtc-sdp' }
          ]
        }
      ]
    })

    act(() => {
      root.render(
        <SideChatPanel
          vaultPath="/tmp/vault-dict"
          visible
          width={420}
          textScale={1}
          chat={unavailableChat}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    expect(container.querySelector('.sidechat-dictate')).toBeNull()

    const availableChat = makeChatState({
      dictationProviders: [
        {
          id: 'groq',
          name: 'Groq',
          transport: 'batch-audio',
          available: true,
          defaultModel: 'whisper-large-v3-turbo',
          models: [
            {
              id: 'whisper-large-v3-turbo',
              name: 'Whisper Large v3 Turbo',
              transport: 'batch-audio'
            }
          ]
        }
      ]
    })

    act(() => {
      root.render(
        <SideChatPanel
          vaultPath="/tmp/vault-dict"
          visible
          width={420}
          textScale={1}
          chat={availableChat}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    const micBtn = container.querySelector('.sidechat-dictate') as HTMLButtonElement | null
    expect(micBtn).not.toBeNull()
    expect(micBtn?.getAttribute('data-phase')).toBe('idle')
    expect(micBtn?.getAttribute('aria-label')).toBe('Dictate')
    expect(micBtn?.disabled).toBe(false)
    expect(container.querySelector('.sidechat-box')?.getAttribute('data-dictation')).toBe('idle')
  })
})
