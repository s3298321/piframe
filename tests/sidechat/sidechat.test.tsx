// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_VAULT_SETTINGS,
  type PiChatMessage,
  type PiSessionSummary,
  type PiStreamEvent,
  type PiToolActivity,
  type VoiceProviderInfo
} from '../../src/shared/types'
import SettingsModal from '../../src/renderer/settings/SettingsModal'
import SideChatPanel, { VoiceTurnView } from '../../src/renderer/sidechat/SideChatPanel'
import { usePiChat, type PiChatState } from '../../src/renderer/sidechat/usePiChat'
import type { VoiceLiveTurn } from '../../src/renderer/voice/useVoiceSession'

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

function makeVoiceProvider(overrides: Partial<VoiceProviderInfo> = {}): VoiceProviderInfo {
  return {
    id: 'openai',
    name: 'OpenAI',
    transport: 'webrtc-sdp',
    available: true,
    defaultModel: 'gpt-live-1.2',
    defaultVoice: 'marin',
    models: [
      { id: 'gpt-live-1.2', name: 'GPT Live 1.2' },
      { id: 'gpt-live-1.1', name: 'GPT Live 1.1' }
    ],
    voices: [
      { id: 'marin', name: 'Marin' },
      { id: 'cedar', name: 'Cedar' }
    ],
    ...overrides
  }
}

function makeChatState(overrides: Partial<PiChatState> = {}): PiChatState {
  const session = makeSession()
  const busy = overrides.busy ?? new Set<string>()
  const activeId = overrides.activeId !== undefined ? overrides.activeId : session.id
  return {
    sessions: [session],
    activeId,
    activeSession: session,
    messages: [],
    streamingText: null,
    streamingThinking: null,
    liveTools: [],
    pendingQuestions: null,
    pendingExtensionDialog: null,
    extensionNotifications: [],
    extensionStatuses: {},
    extensionWidgets: {},
    extensionCommands: [],
    busy,
    streaming: overrides.streaming ?? (activeId !== null && busy.has(activeId)),
    providers: [
      {
        id: 'anthropic',
        name: 'Anthropic',
        configured: true,
        usingOAuth: false,
        supportsOAuth: true,
        supportsApiKey: true
      }
    ],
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
    voiceProviders: [],
    loading: false,
    error: null,
    openSession: vi.fn(),
    startNew: vi.fn(),
    renameSession: vi.fn(async () => undefined),
    deleteSession: vi.fn(async () => undefined),
    send: vi.fn(async () => true),
    abort: vi.fn(async () => undefined),
    advanceQuestion: vi.fn(async () => ({ revision: 1, answers: [] })),
    submitQuestions: vi.fn(async () => true),
    respondExtensionDialog: vi.fn(async () => true),
    dismissExtensionNotification: vi.fn(),
    setModel: vi.fn(async () => undefined),
    setThinkingLevel: vi.fn(async () => undefined),
    ensureMaterialized: vi.fn(async () => session),
    syncSessionMessages: vi.fn(),
    refreshSessions: vi.fn(async () => [session]),
    searchSessions: vi.fn(async () => []),
    setViewedSession: vi.fn(async () => undefined),
    refreshCatalog: vi.fn(async () => undefined),
    clearError: vi.fn(),
    ...overrides
  }
}

describe('SideChatPanel tool-call presentation', () => {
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

  it('hides persisted tool calls, tool-call-only turns, and tool results in final assistant responses', () => {
    const toolRead: PiToolActivity = {
      toolCallId: 'tc-2',
      toolName: 'read',
      args: { path: 'test-folder/main.md' },
      status: 'done',
      outputPreview: 'dfsfsd',
      startedAt: 1020,
      endedAt: 1030
    }
    const delegationTool: PiToolActivity = {
      toolCallId: 'call-del-1',
      toolName: 'delegate_to_agent',
      label: 'Background agent · claude-sonnet-4-5',
      args: { task: 'Inspect test-folder/main.md' },
      status: 'done',
      outputPreview: 'Found one file.',
      startedAt: 1015,
      endedAt: 1035,
      childTools: [toolRead]
    }
    const messages: PiChatMessage[] = [
      { id: 'u1', role: 'user', text: 'how about now', timestamp: 1000 },
      {
        id: 'a-tool-only',
        role: 'assistant',
        text: '',
        toolCalls: [
          {
            toolCallId: 'tc-1',
            toolName: 'list_context_scope',
            status: 'done',
            startedAt: 1005,
            endedAt: 1008
          }
        ],
        timestamp: 1005
      },
      { id: 't1', role: 'toolResult', text: '["test-folder/main.md"]', timestamp: 1010 },
      {
        id: 'a3',
        role: 'assistant',
        text: 'I can now see one file: `test-folder/main.md`.',
        toolCalls: [delegationTool],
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
          chat={makeChatState({ messages })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    expect(container.querySelectorAll('.project-tool-card')).toHaveLength(0)
    expect(container.querySelectorAll('.chat-turn.user')).toHaveLength(1)
    expect(container.querySelectorAll('.chat-turn.assistant')).toHaveLength(1)
    expect(container.querySelector('.chat-answer')?.textContent).toContain('test-folder/main.md')
  })

  it('hides both Dictation and Voice Mode buttons when no OpenAI API key is configured', () => {
    const unavailableOpenAi = makeVoiceProvider({
      available: false,
      unavailableReason: 'Add an OpenAI API key in Settings to enable voice mode.'
    })

    // 1. Empty voiceProviders list -> neither dictation nor voice mode button is rendered.
    act(() => {
      root.render(
        <SideChatPanel
          vaultPath="/tmp/vault"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({ voiceProviders: [] })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    expect(container.querySelector('.sidechat-dictate')).toBeNull()
    expect(container.querySelector('.sidechat-voice-btn')).toBeNull()
    expect(container.querySelector('.sidechat-send')).not.toBeNull()

    // 2. OpenAI present but unavailable (missing API key / OAuth only) -> both hidden.
    act(() => {
      root.render(
        <SideChatPanel
          vaultPath="/tmp/vault"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({ voiceProviders: [unavailableOpenAi] })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    expect(container.querySelector('.sidechat-dictate')).toBeNull()
    expect(container.querySelector('.sidechat-voice-btn')).toBeNull()
    expect(container.querySelector('.sidechat-send')).not.toBeNull()
  })

  it('shows Dictation and Voice Mode buttons when OpenAI API key is configured and switches Voice Mode to Send on input', () => {
    const availableOpenAi = makeVoiceProvider({ available: true })

    // 1. Available OpenAI provider + empty draft -> Dictate sits directly to the left of Voice Mode.
    act(() => {
      root.render(
        <SideChatPanel
          vaultPath="/tmp/vault"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({ voiceProviders: [availableOpenAi] })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })
    const voiceBtn = container.querySelector('.sidechat-voice-btn')
    const dictateBtn = container.querySelector('.sidechat-dictate')
    expect(dictateBtn).not.toBeNull()
    expect(voiceBtn).not.toBeNull()
    expect(container.querySelector('.sidechat-send')).toBeNull()
    expect(dictateBtn?.nextElementSibling).toBe(voiceBtn)

    // 2. Typing text into composer keeps Dictate directly to the left of Send.
    const textarea = container.querySelector('textarea.sidechat-input') as HTMLTextAreaElement
    expect(textarea).not.toBeNull()
    const valueSetter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value'
    )?.set
    act(() => {
      valueSetter?.call(textarea, 'Hello pi')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const sendBtn = container.querySelector('.sidechat-send')
    expect(container.querySelector('.sidechat-voice-btn')).toBeNull()
    expect(sendBtn).not.toBeNull()
    expect(container.querySelector('.sidechat-dictate')?.nextElementSibling).toBe(sendBtn)

    // 3. Clearing text restores Voice Mode button next to Dictate.
    act(() => {
      valueSetter?.call(textarea, '')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(container.querySelector('.sidechat-voice-btn')).not.toBeNull()
    expect(container.querySelector('.sidechat-send')).toBeNull()
    expect(container.querySelector('.sidechat-dictate')?.nextElementSibling).toBe(
      container.querySelector('.sidechat-voice-btn')
    )

    // 4. Independence: selecting an unavailable voice provider hides Voice Mode but keeps OpenAI Dictate.
    act(() => {
      root.render(
        <SideChatPanel
          vaultPath="/tmp/vault"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({ voiceProviders: [availableOpenAi] })}
          voiceProvider="other-provider"
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })
    expect(container.querySelector('.sidechat-voice-btn')).toBeNull()
    expect(container.querySelector('.sidechat-dictate')).not.toBeNull()
    expect(container.querySelector('.sidechat-dictate')?.nextElementSibling).toBe(
      container.querySelector('.sidechat-send')
    )
  })

  it('shows live tools while tools run before answer text starts, then hides them once answer text streams', () => {
    const liveTools: PiToolActivity[] = [
      {
        toolCallId: 'tc-live',
        toolName: 'list_context_scope',
        status: 'running',
        startedAt: 2000
      }
    ]

    act(() => {
      root.render(
        <SideChatPanel
          vaultPath="/tmp/vault"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({ streamingText: '', liveTools })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    expect(container.querySelectorAll('.project-tool-card')).toHaveLength(1)

    act(() => {
      root.render(
        <SideChatPanel
          vaultPath="/tmp/vault"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({ streamingText: 'I can now see one file.', liveTools })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    expect(container.querySelectorAll('.project-tool-card')).toHaveLength(0)
    expect(container.querySelector('.chat-turn.assistant.partial')?.textContent).toContain(
      'I can now see one file.'
    )
  })

  it('shows time, provider, model, and reasoning level in assistant message metadata', () => {
    const messages: PiChatMessage[] = [
      { id: 'u1', role: 'user', text: 'hello', timestamp: 1700000000000 },
      {
        id: 'a1',
        role: 'assistant',
        text: 'First answer',
        provider: 'anthropic',
        modelId: 'claude-sonnet-4-5',
        thinkingLevel: 'high',
        timestamp: 1700000060000
      },
      {
        id: 'a2',
        role: 'assistant',
        text: 'Second answer',
        provider: 'openai-codex',
        modelId: 'gpt-6.2-sol',
        thinkingLevel: 'off',
        timestamp: 1700000120000
      }
    ]

    act(() => {
      root.render(
        <SideChatPanel
          vaultPath="/tmp/vault"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({ messages })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    const metas = Array.from(container.querySelectorAll('.chat-turn.assistant .chat-message-meta'))
    expect(metas).toHaveLength(2)

    const firstMeta = metas[0]!
    expect(firstMeta.querySelector('time')?.textContent?.trim()).toBeTruthy()
    const firstItems = Array.from(firstMeta.querySelectorAll('.chat-message-meta-list > .chat-message-meta-item'))
    expect(firstItems).toHaveLength(4)
    expect(firstItems[0]?.querySelector('time')?.textContent?.trim()).toBeTruthy()
    const firstGen = Array.from(firstMeta.querySelectorAll('.chat-generation-part')).map((el) => el.textContent)
    expect(firstGen).toEqual(['Anthropic', 'claude-sonnet-4-5', 'High thinking'])
    expect(firstMeta.textContent).not.toContain('·')

    const secondMeta = metas[1]!
    const secondItems = Array.from(secondMeta.querySelectorAll('.chat-message-meta-list > .chat-message-meta-item'))
    expect(secondItems).toHaveLength(4)
    const secondGen = Array.from(secondMeta.querySelectorAll('.chat-generation-part')).map((el) => el.textContent)
    expect(secondGen).toEqual(['openai-codex', 'gpt-6.2-sol', 'Thinking off'])
  })

  it('renders voice preamble before tools and final answer in both live voice mode and persisted normal chat', () => {
    const userPrompt =
      'Okay, I added another drawing. Can you check it out and see and tell me what it looks like'
    const preamble = "I'll check the markdown and the new drawing."
    const finalAnswer =
      "The newest drawing looks like a little house with a wide slanted roof, a chimney on the right, and one small window. It's sketched in white lines on a charcoal background, a bit like a chalk doodle."
    const readTool: PiToolActivity = {
      toolCallId: 'tc-read-drawing',
      toolName: 'read',
      label: 'Read drawing.md',
      status: 'running',
      startedAt: 1010
    }

    // 1. Live voice mode while delegating: User -> Preamble -> Tool card.
    const delegatingTurn: VoiceLiveTurn = {
      id: 'turn-1',
      userItemId: 'u-1',
      userText: userPrompt,
      userTranscriptFinal: true,
      assistantItemId: null,
      preambleText: preamble,
      assistantText: '',
      assistantFinal: false,
      tools: [readTool],
      delegating: true,
      committed: false,
      timestamp: 1000
    }

    act(() => {
      root.render(<VoiceTurnView turn={delegatingTurn} thinking={true} />)
    })

    const delegatingText = container.textContent ?? ''
    expect(container.querySelectorAll('.project-tool-card')).toHaveLength(1)
    expect(delegatingText.indexOf(userPrompt)).toBeGreaterThanOrEqual(0)
    expect(delegatingText.indexOf(preamble)).toBeGreaterThan(delegatingText.indexOf(userPrompt))
    expect(delegatingText.indexOf('Read drawing.md')).toBeGreaterThan(
      delegatingText.indexOf(preamble)
    )

    // 2. Live voice mode after final answer streams: User -> Preamble -> Final answer (tool card hides).
    const completedTurn: VoiceLiveTurn = {
      ...delegatingTurn,
      assistantItemId: 'a-1',
      assistantText: finalAnswer,
      tools: [{ ...readTool, status: 'done', endedAt: 1020 }],
      delegating: false
    }

    act(() => {
      root.render(<VoiceTurnView turn={completedTurn} thinking={false} />)
    })

    const liveText = container.textContent ?? ''
    expect(container.querySelectorAll('.project-tool-card')).toHaveLength(0)
    expect(liveText.indexOf(userPrompt)).toBeGreaterThanOrEqual(0)
    expect(liveText.indexOf(preamble)).toBeGreaterThan(liveText.indexOf(userPrompt))
    expect(liveText.indexOf(finalAnswer)).toBeGreaterThan(liveText.indexOf(preamble))

    // 3. Normal chat after hanging up (persisted messages from commitVoiceTurn/getSessionMessages):
    // User -> Preamble -> Final answer in strict chronological order.
    const persistedMessages: PiChatMessage[] = [
      { id: 'u1', role: 'user', text: userPrompt, timestamp: 1000 },
      {
        id: 'a-pre',
        role: 'assistant',
        text: preamble,
        toolCalls: [
          {
            toolCallId: 'del-1',
            toolName: 'delegate_to_agent',
            label: 'Background agent · claude-sonnet-4-5',
            status: 'done',
            startedAt: 1005,
            endedAt: 1020,
            childTools: [{ ...readTool, status: 'done', endedAt: 1020 }]
          }
        ],
        provider: 'openai',
        modelId: 'gpt-live-1.2',
        stopReason: 'toolUse',
        timestamp: 1001
      },
      {
        id: 'a-final',
        role: 'assistant',
        text: finalAnswer,
        provider: 'openai',
        modelId: 'gpt-live-1.2',
        stopReason: 'stop',
        timestamp: 1003
      }
    ]

    act(() => {
      root.render(
        <SideChatPanel
          vaultPath="/tmp/vault"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({ messages: persistedMessages })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    const normalText = container.textContent ?? ''
    expect(container.querySelectorAll('.project-tool-card')).toHaveLength(0)
    expect(container.querySelectorAll('.chat-turn.user')).toHaveLength(1)
    expect(container.querySelectorAll('.chat-turn.assistant')).toHaveLength(2)
    expect(normalText.indexOf(userPrompt)).toBeGreaterThanOrEqual(0)
    expect(normalText.indexOf(preamble)).toBeGreaterThan(normalText.indexOf(userPrompt))
    expect(normalText.indexOf(finalAnswer)).toBeGreaterThan(normalText.indexOf(preamble))
  })

  it('labels attached passages from private files without rendering a private-file pill', () => {
    const privateQuote = {
      text: 'one two three',
      source: 'editor' as const,
      filePath: 'private/secret.md',
      isPrivateFile: true
    }
    const messages: PiChatMessage[] = [
      {
        id: 'u-priv',
        role: 'user',
        text: 'Explain this',
        quote: privateQuote,
        timestamp: 1000
      }
    ]

    act(() => {
      root.render(
        <SideChatPanel
          vaultPath="/tmp/vault"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({ messages })}
          quote={privateQuote}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    expect(container.querySelectorAll('.chat-quote-private')).toHaveLength(0)
    expect(container.querySelector('.sidechat-composer .sidechat-quote-label')?.textContent).toBe(
      'Selected passage from private file'
    )
    // The sent message shows the same card as the composer, without the remove button.
    const sent = container.querySelector('.chat-bubble .sidechat-quote.private')
    expect(sent?.querySelector('.sidechat-quote-label')?.textContent).toBe('Selected passage from private file')
    expect(sent?.querySelector('blockquote')?.textContent).toBe('one two three')
    expect(sent?.querySelector('button')).toBeNull()
    expect(container.querySelector('.chat-bubble .chat-body')?.textContent).toBe('Explain this')
  })
})

describe('usePiChat user message deduplication', () => {
  let container: HTMLDivElement
  let root: Root
  let listeners: Set<(event: PiStreamEvent) => void>
  let persistedMessages: PiChatMessage[]
  let sendMessageMock: ReturnType<typeof vi.fn>
  let latestChat: PiChatState | null = null

  function Harness(): null {
    latestChat = usePiChat('/tmp/vault', 'anthropic', 'claude-sonnet-4-5', 'medium', true)
    return null
  }

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    listeners = new Set()
    persistedMessages = []
    latestChat = null

    const session = makeSession()
    sendMessageMock = vi.fn(async (sessionId: string, text: string) => {
      const emit = (event: PiStreamEvent): void => {
        for (const fn of listeners) fn(event)
      }
      const userMsg: PiChatMessage = {
        id: `${sessionId}-msg-1`,
        role: 'user',
        text,
        timestamp: 2000
      }
      const toolAssistantMsg: PiChatMessage = {
        id: `${sessionId}-msg-2`,
        role: 'assistant',
        text: '',
        toolCalls: [
          {
            toolCallId: 'tc-1',
            toolName: 'list_context_scope',
            status: 'done',
            startedAt: 2010
          }
        ],
        timestamp: 2010
      }
      const finalAssistantMsg: PiChatMessage = {
        id: `${sessionId}-msg-3`,
        role: 'assistant',
        text: 'Done.',
        timestamp: 2030
      }
      emit({ sessionId, type: 'agent_start' })
      emit({ sessionId, type: 'message_start', message: userMsg })
      emit({ sessionId, type: 'message_end', message: userMsg })
      emit({ sessionId, type: 'message_start', message: { ...toolAssistantMsg, toolCalls: undefined } })
      emit({ sessionId, type: 'message_end', message: toolAssistantMsg })
      emit({
        sessionId,
        type: 'tool_start',
        activity: { toolCallId: 'tc-1', toolName: 'list_context_scope', status: 'running', startedAt: 2015 }
      })
      emit({
        sessionId,
        type: 'tool_end',
        activity: {
          toolCallId: 'tc-1',
          toolName: 'list_context_scope',
          status: 'done',
          startedAt: 2015,
          endedAt: 2020
        }
      })
      emit({ sessionId, type: 'message_start', message: { ...finalAssistantMsg, text: '' } })
      emit({ sessionId, type: 'text_delta', delta: 'Done.' })
      emit({ sessionId, type: 'message_end', message: finalAssistantMsg })
      persistedMessages = [userMsg, toolAssistantMsg, finalAssistantMsg]
      emit({ sessionId, type: 'agent_end' })
    })

    Object.defineProperty(window, 'piframe', {
      configurable: true,
      value: {
        pi: {
          listSessions: vi.fn(async () => [session]),
          createSession: vi.fn(async () => session),
          getSessionMessages: vi.fn(async () => [...persistedMessages]),
          deleteSession: vi.fn(async () => undefined),
          renameSession: vi.fn(async () => session),
          searchSessions: vi.fn(async () => []),
          setViewedSession: vi.fn(async () => undefined),
          sendMessage: sendMessageMock,
          abort: vi.fn(async () => undefined),
          listProviders: vi.fn(async () => []),
          listModels: vi.fn(async () => []),
          setModel: vi.fn(async () => session),
          setThinkingLevel: vi.fn(async () => session),
          onEvent: (handler: (event: PiStreamEvent) => void) => {
            listeners.add(handler)
            return () => {
              listeners.delete(handler)
            }
          }
        }
      }
    })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    localStorage.clear()
  })

  it('keeps exactly one user message during streaming and after completion', async () => {
    await act(async () => {
      root.render(<Harness />)
    })

    expect(latestChat?.activeId).toBe('session-1')

    await act(async () => {
      const ok = await latestChat!.send('how about now')
      expect(ok).toBe(true)
    })

    const userMessages = latestChat!.messages.filter((m) => m.role === 'user')
    expect(userMessages).toHaveLength(1)
    expect(userMessages[0]?.text).toBe('how about now')
    expect(latestChat!.liveTools).toEqual([])
  })

  it('replaces the optimistic user message instead of duplicating before agent_end fires', async () => {
    sendMessageMock.mockImplementationOnce(async (sessionId: string, text: string) => {
      const emit = (event: PiStreamEvent): void => {
        for (const fn of listeners) fn(event)
      }
      const userMsg: PiChatMessage = {
        id: `${sessionId}-msg-1`,
        role: 'user',
        text,
        timestamp: 3000
      }
      emit({ sessionId, type: 'agent_start' })
      emit({ sessionId, type: 'message_start', message: userMsg })
      emit({ sessionId, type: 'message_end', message: userMsg })
    })

    await act(async () => {
      root.render(<Harness />)
    })

    await act(async () => {
      await latestChat!.send('how about now')
    })

    const userMessages = latestChat!.messages.filter((m) => m.role === 'user')
    expect(userMessages).toHaveLength(1)
    expect(userMessages[0]?.id).toBe('session-1-msg-1')
  })

  it('removes the optimistic user message if sendMessage rejects before streaming starts', async () => {
    sendMessageMock.mockRejectedValueOnce(new Error('Provider unavailable'))

    await act(async () => {
      root.render(<Harness />)
    })

    await act(async () => {
      const ok = await latestChat!.send('will fail')
      expect(ok).toBe(false)
    })

    expect(latestChat!.messages).toEqual([])
    expect(latestChat!.error).toBe('Provider unavailable')
  })

  it('ignores tool_start/tool_update/tool_end events outside an active text turn (e.g. voice delegation)', async () => {
    await act(async () => {
      root.render(<Harness />)
    })

    expect(latestChat?.activeId).toBe('session-1')
    expect(latestChat?.liveTools).toEqual([])

    act(() => {
      for (const fn of listeners) {
        fn({
          sessionId: 'session-1',
          type: 'tool_start',
          activity: {
            toolCallId: 'voice-call-1',
            toolName: 'delegate_to_agent',
            label: 'Background agent · claude-sonnet-4-5',
            status: 'running',
            startedAt: 4000
          }
        })
        fn({
          sessionId: 'session-1',
          type: 'tool_end',
          activity: {
            toolCallId: 'voice-call-1',
            toolName: 'delegate_to_agent',
            label: 'Background agent · claude-sonnet-4-5',
            status: 'done',
            startedAt: 4000,
            endedAt: 4100
          }
        })
      }
    })

    expect(latestChat!.liveTools).toEqual([])
    expect(latestChat!.streamingText).toBeNull()
  })
})

describe('SettingsModal Voice Mode and Dictation cards', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  it('renders Voice Mode and Dictation as separate .settings-model-card blocks with independent fields and OpenAI API key notices', async () => {
    const updateSettings = vi.fn(async () => undefined)
    const unavailableProvider = makeVoiceProvider({
      available: false,
      unavailableReason: 'Add an OpenAI API key in Settings to enable voice mode.'
    })

    Object.defineProperty(window, 'piframe', {
      configurable: true,
      value: {
        pi: {
          listProviders: vi.fn(async () => [
            {
              id: 'openai',
              name: 'OpenAI',
              configured: false,
              usingOAuth: false,
              supportsOAuth: true,
              supportsApiKey: true
            }
          ]),
          listModels: vi.fn(async () => []),
          onEvent: () => () => {}
        },
        plugins: {
          list: vi.fn(async () => []),
          reload: vi.fn(async () => [])
        },
        voice: {
          listProviders: vi.fn(async () => [unavailableProvider])
        }
      }
    })

    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="models"
          vaultPath="/tmp/vault"
          settings={{ ...DEFAULT_VAULT_SETTINGS }}
          theme="bond"
          onThemeChange={async () => undefined}
          onUpdateSettings={updateSettings}
          onProvidersChanged={() => undefined}
          onClose={() => undefined}
        />
      )
    })

    const dialog = document.body.querySelector('.settings-modal')
    expect(dialog).not.toBeNull()

    const modelCards = Array.from(dialog!.querySelectorAll('.settings-model-card'))
    const voiceCard = modelCards.find((card) => card.querySelector('h4')?.textContent === 'Voice Mode')
    const dictationCard = modelCards.find(
      (card) => card.querySelector('h4')?.textContent === 'Dictation'
    )

    expect(voiceCard).toBeDefined()
    expect(dictationCard).toBeDefined()
    expect(voiceCard).not.toBe(dictationCard)

    // Voice Mode card: Provider / Model / Voice only, OpenAI badge, API key notice, no dictation fields.
    expect(voiceCard!.querySelector('.settings-model-provider-badge')?.textContent).toContain('OpenAI')
    expect(voiceCard!.textContent).not.toMatch(/dictat/i)
    expect(voiceCard!.textContent).toContain('Add an OpenAI API key in Settings to enable voice mode.')
    const providerSelect = voiceCard!.querySelector(
      'select[aria-label="Voice Mode provider"]'
    ) as HTMLSelectElement
    const modelSelect = voiceCard!.querySelector(
      'select[aria-label="Voice Mode model"]'
    ) as HTMLSelectElement
    const voiceSelect = voiceCard!.querySelector(
      'select[aria-label="Voice Mode voice"]'
    ) as HTMLSelectElement
    expect(providerSelect).not.toBeNull()
    expect(modelSelect).not.toBeNull()
    expect(voiceSelect).not.toBeNull()
    expect(voiceCard!.querySelector('select[aria-label="Dictation model"]')).toBeNull()
    expect(voiceCard!.querySelector('select[aria-label="Dictation provider"]')).toBeNull()

    // Dictation card: Provider / Model only, OpenAI badge, API key notice, no voice-mode fields.
    expect(dictationCard!.querySelector('.settings-model-provider-badge')?.textContent).toContain(
      'OpenAI'
    )
    expect(dictationCard!.textContent).not.toMatch(/voice mode/i)
    expect(dictationCard!.textContent).toContain('OpenAI API key')
    const dictationProviderSelect = dictationCard!.querySelector(
      'select[aria-label="Dictation provider"]'
    ) as HTMLSelectElement
    const dictationSelect = dictationCard!.querySelector(
      'select[aria-label="Dictation model"]'
    ) as HTMLSelectElement
    expect(dictationProviderSelect).not.toBeNull()
    expect(dictationProviderSelect.value).toBe('openai')
    expect(dictationSelect).not.toBeNull()
    expect(dictationCard!.querySelector('select[aria-label="Voice Mode provider"]')).toBeNull()
    expect(dictationCard!.querySelector('select[aria-label="Voice Mode model"]')).toBeNull()
    expect(dictationCard!.querySelector('select[aria-label="Voice Mode voice"]')).toBeNull()

    const selectSetter = Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      'value'
    )?.set

    act(() => {
      selectSetter?.call(providerSelect, 'openai')
      providerSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(updateSettings).toHaveBeenCalledWith({
      voiceProvider: 'openai',
      voiceModel: null,
      voiceId: null
    })

    act(() => {
      selectSetter?.call(modelSelect, 'gpt-live-1.1')
      modelSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(updateSettings).toHaveBeenCalledWith({ voiceModel: 'gpt-live-1.1' })

    act(() => {
      selectSetter?.call(voiceSelect, 'cedar')
      voiceSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(updateSettings).toHaveBeenCalledWith({ voiceId: 'cedar' })

    act(() => {
      selectSetter?.call(dictationSelect, 'gpt-realtime-whisper')
      dictationSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(updateSettings).toHaveBeenCalledWith({ dictationModel: 'gpt-realtime-whisper' })
  })

  it('hides OpenAI API key unavailability notices on both Voice Mode and Dictation cards when OpenAI API key is configured', async () => {
    const availableProvider = makeVoiceProvider({ available: true })

    Object.defineProperty(window, 'piframe', {
      configurable: true,
      value: {
        pi: {
          listProviders: vi.fn(async () => [
            {
              id: 'openai',
              name: 'OpenAI',
              configured: true,
              usingOAuth: false,
              supportsOAuth: true,
              supportsApiKey: true
            }
          ]),
          listModels: vi.fn(async () => []),
          onEvent: () => () => {}
        },
        plugins: {
          list: vi.fn(async () => []),
          reload: vi.fn(async () => [])
        },
        voice: {
          listProviders: vi.fn(async () => [availableProvider])
        }
      }
    })

    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="models"
          vaultPath="/tmp/vault"
          settings={{ ...DEFAULT_VAULT_SETTINGS }}
          theme="bond"
          onThemeChange={async () => undefined}
          onUpdateSettings={async () => undefined}
          onProvidersChanged={() => undefined}
          onClose={() => undefined}
        />
      )
    })

    const dialog = document.body.querySelector('.settings-modal')
    const modelCards = Array.from(dialog!.querySelectorAll('.settings-model-card'))
    const voiceCard = modelCards.find((card) => card.querySelector('h4')?.textContent === 'Voice Mode')
    const dictationCard = modelCards.find(
      (card) => card.querySelector('h4')?.textContent === 'Dictation'
    )

    expect(voiceCard?.querySelector('[role="status"]')).toBeNull()
    expect(dictationCard?.querySelector('[role="status"]')).toBeNull()
  })
})
