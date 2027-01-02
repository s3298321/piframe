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
import SideChatPanel, { VoiceTurnView } from '../../src/renderer/sidechat/SideChatPanel'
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
          projectPath="/tmp/project"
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

  it('renders project .pi/ project trust banner and forwards approval/denial choices', () => {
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
          projectPath="/tmp/project"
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

    expect(container.textContent).toContain('Trust this project')
    expect(container.textContent).toContain('.pi/settings.json')
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea.sidechat-input')!
    expect(textarea.disabled).toBe(true)

    const trustBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Trust .pi/ config')
    )!
    act(() => {
      trustBtn.click()
    })
    expect(chat.setProjectTrust).toHaveBeenCalledWith('approved')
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
          projectPath="/tmp/project"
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
    const summaryToggle = container.querySelector<HTMLButtonElement>('.chat-tool-summary-toggle')
    expect(summaryToggle).not.toBeNull()
    expect(summaryToggle?.textContent).toContain('1 tool call')
    expect(summaryToggle?.getAttribute('aria-expanded')).toBe('false')
  })

  it('shows a collapsible tool calls row below responses and unwraps tool list and details on click', () => {
    const messages: PiChatMessage[] = [
      { id: 'u1', role: 'user', text: 'inspect project', timestamp: 1000 },
      {
        id: 'a-step-1',
        role: 'assistant',
        text: '',
        toolCalls: [
          {
            toolCallId: 'tc-read',
            toolName: 'read',
            args: { path: 'README.md' },
            status: 'done',
            outputPreview: '# Project README',
            startedAt: 1005,
            endedAt: 1010
          }
        ],
        timestamp: 1005
      },
      {
        id: 'a-step-2',
        role: 'assistant',
        text: '',
        toolCalls: [
          {
            toolCallId: 'tc-grep',
            toolName: 'grep',
            args: { pattern: 'TODO' },
            status: 'error',
            isError: true,
            outputPreview: 'No matches found',
            startedAt: 1012,
            endedAt: 1015
          }
        ],
        timestamp: 1012
      },
      {
        id: 'a-final',
        role: 'assistant',
        text: 'Checked the project README and searched for TODOs.',
        timestamp: 1020
      },
      { id: 'u2', role: 'user', text: 'thanks!', timestamp: 1030 },
      { id: 'a-no-tools', role: 'assistant', text: 'You are welcome!', timestamp: 1035 }
    ]

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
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

    // Only the first response has a tool calls summary row; the second has none.
    const toggles = Array.from(container.querySelectorAll<HTMLButtonElement>('.chat-tool-summary-toggle'))
    expect(toggles).toHaveLength(1)
    expect(toggles[0]!.textContent).toContain('2 tool calls')
    expect(toggles[0]!.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelectorAll('.project-tool-card')).toHaveLength(0)

    // Unwrap the tool calls row to reveal individual tool cards.
    act(() => {
      toggles[0]!.click()
    })
    expect(toggles[0]!.getAttribute('aria-expanded')).toBe('true')
    const cards = Array.from(container.querySelectorAll('.project-tool-card'))
    expect(cards).toHaveLength(2)
    expect(cards[0]!.textContent).toContain('read')
    expect(cards[1]!.textContent).toContain('grep')
    expect(container.querySelectorAll('.project-tool-body')).toHaveLength(0)

    // Unwrap the first tool card to inspect its arguments and output.
    const firstCardBtn = cards[0]!.querySelector<HTMLButtonElement>('.project-tool-activity')!
    expect(firstCardBtn.getAttribute('aria-expanded')).toBe('false')
    act(() => {
      firstCardBtn.click()
    })
    expect(firstCardBtn.getAttribute('aria-expanded')).toBe('true')
    const body = cards[0]!.querySelector('.project-tool-body')
    expect(body).not.toBeNull()
    expect(body!.textContent).toContain('README.md')
    expect(body!.textContent).toContain('# Project README')

    // Collapse the summary row again.
    act(() => {
      toggles[0]!.click()
    })
    expect(toggles[0]!.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelectorAll('.project-tool-card')).toHaveLength(0)
  })

  it('keeps preamble assistant tool calls on their own message and does not bleed tool calls across user turns', () => {
    const messages: PiChatMessage[] = [
      { id: 'u1', role: 'user', text: 'first question', timestamp: 1000 },
      {
        id: 'a-preamble',
        role: 'assistant',
        text: 'Let me check that file.',
        toolCalls: [
          {
            toolCallId: 'tc-1',
            toolName: 'read',
            args: { path: 'a.md' },
            status: 'done',
            startedAt: 1002,
            endedAt: 1004
          }
        ],
        timestamp: 1001
      },
      {
        id: 'a-orphan-tool',
        role: 'assistant',
        text: '',
        toolCalls: [
          {
            toolCallId: 'tc-2',
            toolName: 'bash',
            args: { command: 'ls' },
            status: 'done',
            startedAt: 1005,
            endedAt: 1006
          }
        ],
        timestamp: 1005
      },
      { id: 'u2', role: 'user', text: 'second question', timestamp: 1010 },
      { id: 'a-second', role: 'assistant', text: 'Plain answer.', timestamp: 1015 }
    ]

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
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

    const assistantTurns = Array.from(container.querySelectorAll('.chat-turn.assistant'))
    expect(assistantTurns).toHaveLength(3)
    // Turn 1: preamble text + its own 1 tool call (read)
    expect(assistantTurns[0]!.textContent).toContain('Let me check that file.')
    expect(assistantTurns[0]!.querySelector('.chat-tool-summary-toggle')?.textContent).toContain('1 tool call')
    // Turn 2: orphaned tool-only turn flushed before u2 (bash)
    expect(assistantTurns[1]!.querySelector('.chat-answer')).toBeNull()
    expect(assistantTurns[1]!.querySelector('.chat-tool-summary-toggle')?.textContent).toContain('1 tool call')
    // Turn 3: second answer has no leaked tools
    expect(assistantTurns[2]!.textContent).toContain('Plain answer.')
    expect(assistantTurns[2]!.querySelector('.chat-tool-summary-toggle')).toBeNull()
  })

  it('shows only currently running live tool calls during a turn and keeps all completed calls in the post-turn disclosure', () => {
    const doneRead1: PiToolActivity = {
      toolCallId: 'tc-r1',
      toolName: 'read',
      status: 'done',
      startedAt: 1001,
      endedAt: 1002
    }
    const errGrep: PiToolActivity = {
      toolCallId: 'tc-g1',
      toolName: 'grep',
      status: 'error',
      isError: true,
      startedAt: 1003,
      endedAt: 1004
    }
    const runningEdit: PiToolActivity = {
      toolCallId: 'tc-e1',
      toolName: 'excel_edit',
      status: 'running',
      startedAt: 1005
    }

    // Mid-turn: 2 finished tools + 1 running tool -> only running tool renders live.
    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({
            streaming: true,
            streamingText: '',
            messages: [
              { id: 'u1', role: 'user', text: 'simplify workbook', timestamp: 1000 },
              {
                id: 'a-1',
                role: 'assistant',
                text: '',
                toolCalls: [doneRead1, errGrep],
                timestamp: 1001
              }
            ],
            liveTools: [doneRead1, errGrep, runningEdit]
          })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    const liveCards = Array.from(container.querySelectorAll('.project-tool-card'))
    expect(liveCards).toHaveLength(1)
    expect(liveCards[0]!.textContent).toContain('excel_edit')
    expect(liveCards[0]!.textContent).toContain('Running')
    expect(container.querySelector('.chat-tool-summary-toggle')).toBeNull()

    // Inter-tool gap: excel_edit finishes while still answering and before next text/thinking arrives.
    const doneEdit: PiToolActivity = { ...runningEdit, status: 'done', endedAt: 1006 }
    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({
            streaming: true,
            streamingText: null,
            messages: [
              { id: 'u1', role: 'user', text: 'simplify workbook', timestamp: 1000 },
              {
                id: 'a-1',
                role: 'assistant',
                text: '',
                toolCalls: [doneRead1, errGrep],
                timestamp: 1001
              },
              {
                id: 'a-2',
                role: 'assistant',
                text: '',
                toolCalls: [doneEdit],
                timestamp: 1005
              }
            ],
            liveTools: [doneRead1, errGrep, doneEdit]
          })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    expect(container.querySelectorAll('.project-tool-card')).toHaveLength(0)
    expect(container.querySelector('.chat-typing')).not.toBeNull()
    expect(container.querySelector('.chat-tool-summary-toggle')).toBeNull()

    // Finished turn: all 3 tools appear inside the collapsible post-turn disclosure.
    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({
            streaming: false,
            streamingText: null,
            messages: [
              { id: 'u1', role: 'user', text: 'simplify workbook', timestamp: 1000 },
              {
                id: 'a-1',
                role: 'assistant',
                text: '',
                toolCalls: [doneRead1, errGrep],
                timestamp: 1001
              },
              {
                id: 'a-2',
                role: 'assistant',
                text: '',
                toolCalls: [doneEdit],
                timestamp: 1005
              },
              {
                id: 'a-final',
                role: 'assistant',
                text: 'Workbook simplified.',
                timestamp: 1010
              }
            ],
            liveTools: []
          })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    const toggle = container.querySelector<HTMLButtonElement>('.chat-tool-summary-toggle')
    expect(toggle).not.toBeNull()
    expect(toggle!.textContent).toContain('3 tool calls')
    expect(container.querySelectorAll('.project-tool-card')).toHaveLength(0)
    act(() => {
      toggle!.click()
    })
    expect(container.querySelectorAll('.project-tool-card')).toHaveLength(3)
  })

  it('filters VoiceTurnView live tools and nested childTools to currently running entries only', () => {
    act(() => {
      root.render(
        <VoiceTurnView
          thinking={false}
          turn={{
            id: 'vt-1',
            userItemId: 'u-item-1',
            userText: 'check files',
            userTranscriptFinal: true,
            assistantItemId: 'a-item-1',
            preambleText: '',
            assistantText: '',
            assistantFinal: false,
            delegating: true,
            committed: false,
            timestamp: 1000,
            tools: [
              {
                toolCallId: 'tc-done',
                toolName: 'read',
                status: 'done',
                startedAt: 1000,
                endedAt: 1001
              },
              {
                toolCallId: 'tc-parent',
                toolName: 'delegate',
                status: 'running',
                startedAt: 1002,
                childTools: [
                  {
                    toolCallId: 'tc-child-done',
                    toolName: 'ls',
                    status: 'done',
                    startedAt: 1003,
                    endedAt: 1004
                  },
                  {
                    toolCallId: 'tc-child-running',
                    toolName: 'excel_edit',
                    status: 'running',
                    startedAt: 1005
                  }
                ]
              }
            ]
          }}
        />
      )
    })

    const cards = Array.from(container.querySelectorAll('.project-tool-card'))
    expect(cards).toHaveLength(2)
    expect(container.textContent).toContain('delegate')
    expect(container.textContent).toContain('excel_edit')
    expect(container.textContent).not.toContain('read')
    expect(container.textContent).not.toContain('ls')
  })

  it('streams reasoning traces expanded while thinking and auto-collapses when answer text or a live tool starts', () => {
    const renderWith = (overrides: Partial<PiChatState>): void => {
      act(() => {
        root.render(
          <SideChatPanel
            projectPath="/tmp/project"
            visible={true}
            width={380}
            textScale={1}
            chat={makeChatState(overrides)}
            quote={null}
            onQuoteClear={() => undefined}
            onAskAbout={() => undefined}
            onWidthChange={() => undefined}
            onOpenSettings={() => undefined}
          />
        )
      })
    }

    // 1. Live thinking: expanded by default, label "Thinking…", markdown rendered, no typing dots.
    renderWith({
      streaming: true,
      streamingThinking: '**Checking** files…',
      streamingText: '',
      liveTools: []
    })

    const thinkingEl = container.querySelector('.chat-thinking')
    expect(thinkingEl).not.toBeNull()
    expect(thinkingEl!.classList.contains('streaming')).toBe(true)
    expect(thinkingEl!.classList.contains('expanded')).toBe(true)
    expect(thinkingEl!.getAttribute('data-ask')).toBe('none')
    const toggle = thinkingEl!.querySelector<HTMLButtonElement>('.chat-thinking-toggle')!
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.textContent).toContain('Thinking…')
    expect(thinkingEl!.querySelector('.chat-thinking-body')?.textContent).toContain('Checking files…')
    expect(thinkingEl!.querySelector('.chat-thinking-body strong')?.textContent).toBe('Checking')
    expect(container.querySelector('.chat-typing')).toBeNull()

    // 2. Live tool starts while streamingThinking is still present: auto-collapses to "Thought".
    renderWith({
      streaming: true,
      streamingThinking: '**Checking** files…',
      streamingText: '',
      liveTools: [
        {
          toolCallId: 'tc-run-1',
          toolName: 'read',
          status: 'running',
          startedAt: 1001
        }
      ]
    })

    const collapsedForTool = container.querySelector<HTMLButtonElement>('.chat-thinking-toggle')!
    expect(collapsedForTool.getAttribute('aria-expanded')).toBe('false')
    expect(collapsedForTool.textContent).toContain('Thought')
    expect(container.querySelector('.chat-thinking-body')).toBeNull()
    expect(container.querySelectorAll('.project-tool-card')).toHaveLength(1)

    // 3. Answer text starts arriving: stays collapsed with label "Thought", answer renders below.
    renderWith({
      streaming: true,
      streamingThinking: '**Checking** files…',
      streamingText: 'Here is the summary.',
      liveTools: []
    })

    const collapsedForText = container.querySelector<HTMLButtonElement>('.chat-thinking-toggle')!
    expect(collapsedForText.getAttribute('aria-expanded')).toBe('false')
    expect(collapsedForText.textContent).toContain('Thought')
    expect(container.querySelector('.chat-thinking-body')).toBeNull()
    expect(container.textContent).toContain('Here is the summary.')
  })

  it('respects manual user toggle of ThinkingBlock during streaming and falls back to typing dots on whitespace-only thinking', () => {
    const renderWith = (overrides: Partial<PiChatState>): void => {
      act(() => {
        root.render(
          <SideChatPanel
            projectPath="/tmp/project"
            visible={true}
            width={380}
            textScale={1}
            chat={makeChatState(overrides)}
            quote={null}
            onQuoteClear={() => undefined}
            onAskAbout={() => undefined}
            onWidthChange={() => undefined}
            onOpenSettings={() => undefined}
          />
        )
      })
    }

    // Whitespace-only thinking falls back to 3-dot indicator.
    renderWith({
      streaming: true,
      streamingThinking: '   \n  ',
      streamingText: ''
    })
    expect(container.querySelector('.chat-thinking')).toBeNull()
    expect(container.querySelector('.chat-typing')).not.toBeNull()

    // Start real thinking -> expanded.
    renderWith({
      streaming: true,
      streamingThinking: 'Step 1',
      streamingText: ''
    })
    const toggle = container.querySelector<HTMLButtonElement>('.chat-thinking-toggle')!
    expect(toggle.getAttribute('aria-expanded')).toBe('true')

    // User manually collapses while still streaming -> stays collapsed on subsequent deltas.
    act(() => {
      toggle.click()
    })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    renderWith({
      streaming: true,
      streamingThinking: 'Step 1\nStep 2',
      streamingText: ''
    })
    expect(
      container.querySelector<HTMLButtonElement>('.chat-thinking-toggle')!.getAttribute('aria-expanded')
    ).toBe('false')

    // Answer starts arriving and user expands Thought -> stays expanded on subsequent text deltas.
    renderWith({
      streaming: true,
      streamingThinking: 'Step 1\nStep 2',
      streamingText: 'Answer part 1'
    })
    const toggleAfterText = container.querySelector<HTMLButtonElement>('.chat-thinking-toggle')!
    act(() => {
      toggleAfterText.click()
    })
    expect(toggleAfterText.getAttribute('aria-expanded')).toBe('true')

    renderWith({
      streaming: true,
      streamingThinking: 'Step 1\nStep 2',
      streamingText: 'Answer part 1 and part 2'
    })
    expect(
      container.querySelector<HTMLButtonElement>('.chat-thinking-toggle')!.getAttribute('aria-expanded')
    ).toBe('true')
    expect(container.querySelector('.chat-thinking-body')?.textContent).toContain('Step 2')
  })

  it('folds intermediate reasoning traces onto the completed assistant turn without bleeding across user turns', () => {
    const messages: PiChatMessage[] = [
      { id: 'u1', role: 'user', text: 'analyze repo', timestamp: 1000 },
      {
        id: 'a-step-1',
        role: 'assistant',
        text: '',
        thinking: 'Step 1 thought',
        toolCalls: [
          {
            toolCallId: 'tc-1',
            toolName: 'read',
            status: 'done',
            startedAt: 1001,
            endedAt: 1002
          }
        ],
        timestamp: 1001
      },
      {
        id: 'a-step-2',
        role: 'assistant',
        text: '',
        thinking: 'Step 2 thought',
        toolCalls: [
          {
            toolCallId: 'tc-2',
            toolName: 'grep',
            status: 'done',
            startedAt: 1003,
            endedAt: 1004
          }
        ],
        timestamp: 1003
      },
      {
        id: 'a-final',
        role: 'assistant',
        text: 'Analysis complete.',
        thinking: 'Final thought',
        timestamp: 1010
      },
      { id: 'u2', role: 'user', text: 'follow up', timestamp: 1020 },
      { id: 'a-2', role: 'assistant', text: 'Direct reply.', timestamp: 1025 }
    ]

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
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

    const assistantTurns = Array.from(container.querySelectorAll('.chat-turn.assistant'))
    expect(assistantTurns).toHaveLength(2)

    // First assistant turn has collapsed Thought disclosure above .chat-answer, outside [data-ask="answer"].
    const firstTurn = assistantTurns[0]!
    const thinkingBlock = firstTurn.querySelector('.chat-thinking')
    expect(thinkingBlock).not.toBeNull()
    expect(thinkingBlock!.getAttribute('data-ask')).toBe('none')
    expect(thinkingBlock!.closest('[data-ask="answer"]')).toBeNull()
    const answerEl = firstTurn.querySelector('.chat-answer')!
    expect(Boolean(thinkingBlock!.compareDocumentPosition(answerEl) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)

    const toggle = thinkingBlock!.querySelector<HTMLButtonElement>('.chat-thinking-toggle')!
    expect(toggle.textContent).toContain('Thought')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(thinkingBlock!.querySelector('.chat-thinking-body')).toBeNull()

    // Expanding reveals all 3 folded thoughts in order.
    act(() => {
      toggle.click()
    })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const bodyText = thinkingBlock!.querySelector('.chat-thinking-body')?.textContent ?? ''
    expect(bodyText).toContain('Step 1 thought')
    expect(bodyText).toContain('Step 2 thought')
    expect(bodyText).toContain('Final thought')
    expect(bodyText.indexOf('Step 1 thought')).toBeLessThan(bodyText.indexOf('Step 2 thought'))
    expect(bodyText.indexOf('Step 2 thought')).toBeLessThan(bodyText.indexOf('Final thought'))

    // Second assistant turn has no thinking block (no bleed across user turn).
    expect(assistantTurns[1]!.querySelector('.chat-thinking')).toBeNull()
  })

  it('shows thinking duration on ThinkingBlock (summing folded multi-step durations and falling back to Thought when unknown)', () => {
    const messages: PiChatMessage[] = [
      { id: 'u1', role: 'user', text: 'first', timestamp: 1000 },
      {
        id: 'a1-step',
        role: 'assistant',
        text: '',
        thinking: 'Checking files',
        thinkingDurationMs: 2400,
        toolCalls: [{ toolCallId: 'tc-1', toolName: 'read', status: 'done', startedAt: 1001, endedAt: 1002 }],
        timestamp: 1001
      },
      {
        id: 'a1-final',
        role: 'assistant',
        text: 'Done.',
        thinking: 'Writing answer',
        thinkingDurationMs: 3600,
        timestamp: 1005
      },
      { id: 'u2', role: 'user', text: 'second', timestamp: 1010 },
      {
        id: 'a2',
        role: 'assistant',
        text: 'Long think.',
        thinking: 'Deep analysis',
        thinkingDurationMs: 72_000,
        timestamp: 1015
      },
      { id: 'u3', role: 'user', text: 'third', timestamp: 1020 },
      {
        id: 'a3',
        role: 'assistant',
        text: 'Legacy session.',
        thinking: 'Old trace without duration',
        timestamp: 1025
      }
    ]

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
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

    const toggles = Array.from(container.querySelectorAll<HTMLButtonElement>('.chat-thinking-toggle'))
    expect(toggles).toHaveLength(3)
    expect(toggles[0]!.textContent).toBe('Thought for 6s')
    expect(toggles[1]!.textContent).toBe('Thought for 1m 12s')
    expect(toggles[2]!.textContent).toBe('Thought')
  })

  it('auto-scrolls to bottom on send even when scrolled up, survives composer/thinking layout clamps, and pauses only on user scroll-up', async () => {
    let scrollHeight = 3000
    let clientHeight = 500
    let scrollTop = 2500

    const attachScrollMetrics = (el: HTMLElement): void => {
      Object.defineProperty(el, 'scrollHeight', {
        configurable: true,
        get: () => scrollHeight
      })
      Object.defineProperty(el, 'clientHeight', {
        configurable: true,
        get: () => clientHeight
      })
      Object.defineProperty(el, 'scrollTop', {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          const maxTop = Math.max(0, scrollHeight - clientHeight)
          scrollTop = Math.max(0, Math.min(maxTop, value))
        }
      })
    }

    const send = vi.fn(async () => true)
    const initialMessages: PiChatMessage[] = [
      { id: 'u1', role: 'user', text: 'earlier question', timestamp: 1000 },
      { id: 'a1', role: 'assistant', text: 'earlier long answer', timestamp: 1005 }
    ]

    const renderWith = (overrides: Partial<PiChatState> = {}): void => {
      act(() => {
        root.render(
          <SideChatPanel
            projectPath="/tmp/project"
            visible={true}
            width={380}
            textScale={1}
            chat={makeChatState({ messages: initialMessages, send, ...overrides })}
            quote={null}
            onQuoteClear={() => undefined}
            onAskAbout={() => undefined}
            onWidthChange={() => undefined}
            onOpenSettings={() => undefined}
          />
        )
      })
    }

    renderWith()
    const scrollEl = container.querySelector<HTMLDivElement>('.sidechat-scroll')!
    attachScrollMetrics(scrollEl)

    // Initialize at bottom of a long thread.
    act(() => {
      scrollEl.dispatchEvent(new Event('scroll'))
    })
    expect(container.querySelector('.sidechat-latest')).toBeNull()

    // Case 1: Composer shrinks when sending (clientHeight 500 -> 580 -> browser clamps scrollTop 2500 -> 2420)
    // while new message grows scrollHeight (3000 -> 3300). Must stay following and scroll to new bottom (2720).
    clientHeight = 580
    scrollTop = 2420
    scrollHeight = 3300
    renderWith({
      messages: [
        ...initialMessages,
        { id: 'u2', role: 'user', text: 'follow-up with image', timestamp: 1010 }
      ]
    })
    expect(container.querySelector('.sidechat-latest')).toBeNull()
    expect(scrollTop).toBe(2720)

    // Case 2: ThinkingBlock streams then collapses while text arrives -> stays pinned at bottom.
    scrollHeight = 3520
    renderWith({
      messages: [
        ...initialMessages,
        { id: 'u2', role: 'user', text: 'follow-up with image', timestamp: 1010 }
      ],
      streaming: true,
      streamingThinking: 'Reasoning about the sheet…',
      streamingText: ''
    })
    expect(scrollTop).toBe(2940)

    // User genuinely scrolls up while streaming -> must pause following and show jump-to-latest button.
    scrollTop = 2400
    act(() => {
      scrollEl.dispatchEvent(new Event('scroll'))
    })
    expect(container.querySelector('.sidechat-latest')).not.toBeNull()

    // New streaming text arrives while user is scrolled up -> must NOT yank user back down.
    scrollHeight = 3650
    renderWith({
      messages: [
        ...initialMessages,
        { id: 'u2', role: 'user', text: 'follow-up with image', timestamp: 1010 }
      ],
      streaming: true,
      streamingThinking: 'Reasoning about the sheet…',
      streamingText: 'Here is why the Net Worth sheet looks like that.'
    })
    expect(scrollTop).toBe(2400)
    expect(container.querySelector('.sidechat-latest')).not.toBeNull()

    // Case 3: While STILL scrolled up (scrollTop = 2400), user types and sends another message ->
    // MUST immediately jump to bottom and resume following.
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea.sidechat-input')!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(textarea, 'steering question')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const sendBtn = container.querySelector<HTMLButtonElement>('button.sidechat-send')!
    await act(async () => {
      sendBtn.click()
      await Promise.resolve()
    })

    expect(send).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.sidechat-latest')).toBeNull()
    expect(scrollTop).toBe(scrollHeight - clientHeight)
  })

  it('preserves a manually expanded ThinkingBlock when streaming finishes and transitions into a finalized ChatTurn', () => {
    const u1: PiChatMessage = { id: 'u1', role: 'user', text: 'explain this', timestamp: 1000 }
    const renderWith = (overrides: Partial<PiChatState>): void => {
      act(() => {
        root.render(
          <SideChatPanel
            projectPath="/tmp/project"
            visible={true}
            width={380}
            textScale={1}
            chat={makeChatState(overrides)}
            quote={null}
            onQuoteClear={() => undefined}
            onAskAbout={() => undefined}
            onWidthChange={() => undefined}
            onOpenSettings={() => undefined}
          />
        )
      })
    }

    // Answer is streaming; ThinkingBlock auto-collapsed to "Thought".
    renderWith({
      streaming: true,
      messages: [u1],
      streamingThinking: 'Careful reasoning trace',
      streamingText: 'Draft answer…'
    })

    const streamingToggle = container.querySelector<HTMLButtonElement>('.chat-thinking-toggle')!
    expect(streamingToggle.getAttribute('aria-expanded')).toBe('false')

    // User manually opens Thought to read while answer is still streaming.
    act(() => {
      streamingToggle.click()
    })
    expect(streamingToggle.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('.chat-thinking-body')?.textContent).toContain(
      'Careful reasoning trace'
    )

    // message_end swaps partial turn into finalized ChatTurn: must remain open (not snap shut).
    renderWith({
      streaming: false,
      messages: [
        u1,
        {
          id: 'a1-live',
          role: 'assistant',
          text: 'Final answer.',
          thinking: 'Careful reasoning trace',
          timestamp: 1005
        }
      ],
      streamingThinking: null,
      streamingText: null
    })

    const finalizedToggle = container.querySelector<HTMLButtonElement>('.chat-thinking-toggle')!
    expect(finalizedToggle.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('.chat-thinking-body')?.textContent).toContain(
      'Careful reasoning trace'
    )

    // agent_end reloads persisted message with new UUID: still stays open.
    renderWith({
      streaming: false,
      messages: [
        u1,
        {
          id: 'a1-persisted-uuid',
          role: 'assistant',
          text: 'Final answer.',
          thinking: 'Careful reasoning trace',
          timestamp: 1005
        }
      ],
      streamingThinking: null,
      streamingText: null
    })

    expect(
      container.querySelector<HTMLButtonElement>('.chat-thinking-toggle')!.getAttribute('aria-expanded')
    ).toBe('true')
  })

  it('displays provider subscription limits in the Session Stats popover and refreshes on demand', async () => {
    const now = Date.now()
    let resolveAutoRefresh: ((value: unknown) => void) | null = null
    const refreshSubscriptionLimits = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveAutoRefresh = resolve
          })
      )
      .mockResolvedValueOnce({
        providerId: 'openai-codex',
        planLabel: 'Plus',
        windows: [
          {
            id: 'primary',
            label: '5h limit',
            usedPercent: 55,
            resetAt: now + 3_600_000,
            windowSeconds: 18000,
            status: 'ok' as const
          }
        ],
        source: 'api' as const,
        updatedAt: now + 1000
      })

    ;(window as unknown as { piframe?: unknown }).piframe = {
      pi: {
        refreshSubscriptionLimits
      }
    }

    const baseLiveState = {
      sessionId: 'session-1',
      sessionFile: '/tmp/session-1.jsonl',
      model: {
        provider: 'openai-codex',
        id: 'gpt-5.1-codex',
        name: 'GPT-5.1 Codex',
        reasoning: true,
        input: ['text' as const],
        contextWindow: 200000,
        maxTokens: 16384,
        available: true
      },
      thinkingLevel: 'medium' as const,
      availableThinkingLevels: ['off' as const, 'medium' as const, 'high' as const],
      isStreaming: false,
      isCompacting: false,
      steeringMode: 'one-at-a-time' as const,
      followUpMode: 'one-at-a-time' as const,
      autoCompactionEnabled: true,
      pendingMessageCount: 0,
      stats: {
        userMessages: 2,
        assistantMessages: 2,
        toolCalls: 4,
        totalMessages: 4,
        tokens: { input: 1000, output: 500, cacheRead: 0, cacheWrite: 0, total: 1500 },
        cost: 0
      },
      canRefreshSubscriptionLimits: true,
      subscriptionLimits: {
        providerId: 'openai-codex',
        planLabel: 'Plus',
        windows: [
          {
            id: 'primary',
            label: '5h limit',
            usedPercent: 42,
            resetAt: now + 7_800_000,
            windowSeconds: 18000,
            status: 'ok' as const
          },
          {
            id: 'secondary',
            label: 'Weekly limit',
            usedPercent: 85,
            resetAt: now - 60_000, // Past timestamp must render "Resetting", never negative!
            windowSeconds: 604800,
            status: 'warning' as const
          }
        ],
        source: 'headers' as const,
        updatedAt: now
      }
    }

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({ liveState: baseLiveState })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    // Open Session Controls & Stats popover: renders cached snapshot immediately and triggers auto-refresh for expired window.
    const moreBtn = container.querySelector<HTMLButtonElement>('button.sidechat-more')!
    act(() => {
      moreBtn.click()
    })

    const popover = document.body.querySelector('.sidechat-session-popover')!
    expect(popover).not.toBeNull()
    expect(popover.textContent).toContain('Subscription Limits')
    expect(popover.textContent).toContain('Plus')
    expect(popover.textContent).toContain('5h limit')
    expect(popover.textContent).toContain('42%')
    expect(popover.textContent).toContain('Weekly limit')
    expect(popover.textContent).toContain('85%')
    expect(popover.textContent).toContain('Resetting')
    expect(popover.textContent).not.toContain('resets in -')
    expect(refreshSubscriptionLimits).toHaveBeenCalledWith('openai-codex', false)

    // Complete auto-refresh (returns null -> keeps cached snapshot, re-enables Refresh button).
    await act(async () => {
      resolveAutoRefresh!(null)
      await Promise.resolve()
    })

    // Clicking Refresh button forces a live fetch and updates displayed percentage.
    const refreshBtn = popover.querySelector<HTMLButtonElement>(
      'button[aria-label="Refresh subscription limits"]'
    )!
    expect(refreshBtn).not.toBeNull()
    await act(async () => {
      refreshBtn.click()
      await Promise.resolve()
    })
    expect(refreshSubscriptionLimits).toHaveBeenCalledWith('openai-codex', true)
    expect(popover.textContent).toContain('55%')
  })

  it('hides the Subscription Limits section when the active provider has no limits and cannot refresh', () => {
    const baseLiveState = {
      sessionId: 'session-1',
      sessionFile: '/tmp/session-1.jsonl',
      model: {
        provider: 'anthropic',
        id: 'claude-sonnet-4-5',
        name: 'Claude Sonnet 4.5',
        reasoning: true,
        input: ['text' as const],
        contextWindow: 200000,
        maxTokens: 8192,
        available: true
      },
      thinkingLevel: 'medium' as const,
      availableThinkingLevels: ['off' as const, 'medium' as const, 'high' as const],
      isStreaming: false,
      isCompacting: false,
      steeringMode: 'one-at-a-time' as const,
      followUpMode: 'one-at-a-time' as const,
      autoCompactionEnabled: true,
      pendingMessageCount: 0,
      canRefreshSubscriptionLimits: false,
      subscriptionLimits: null
    }

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({ liveState: baseLiveState })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    const moreBtn = container.querySelector<HTMLButtonElement>('button.sidechat-more')!
    act(() => {
      moreBtn.click()
    })

    const popover = document.body.querySelector('.sidechat-session-popover')!
    expect(popover).not.toBeNull()
    expect(popover.textContent).not.toContain('Subscription Limits')
  })

  it('reconciles fetchedLimits with newer live updates, logout clears, and session switches', async () => {
    const now = Date.now()
    const refreshSubscriptionLimits = vi.fn(async () => ({
      providerId: 'openai-codex',
      planLabel: 'Plus',
      windows: [
        {
          id: 'primary',
          label: '5h limit',
          usedPercent: 30,
          resetAt: now + 7_200_000,
          windowSeconds: 18000,
          status: 'ok' as const
        }
      ],
      source: 'api' as const,
      updatedAt: now + 100
    }))

    ;(window as unknown as { piframe?: unknown }).piframe = {
      pi: {
        refreshSubscriptionLimits
      }
    }

    const codexLive = (overrides: Record<string, unknown> = {}) => ({
      sessionId: 'session-1',
      sessionFile: '/tmp/session-1.jsonl',
      model: {
        provider: 'openai-codex',
        id: 'gpt-5.1-codex',
        name: 'GPT-5.1 Codex',
        reasoning: true,
        input: ['text' as const],
        contextWindow: 200000,
        maxTokens: 16384,
        available: true
      },
      thinkingLevel: 'medium' as const,
      availableThinkingLevels: ['off' as const, 'medium' as const, 'high' as const],
      isStreaming: false,
      isCompacting: false,
      steeringMode: 'one-at-a-time' as const,
      followUpMode: 'one-at-a-time' as const,
      autoCompactionEnabled: true,
      pendingMessageCount: 0,
      canRefreshSubscriptionLimits: true,
      subscriptionLimits: null,
      ...overrides
    })

    const renderWith = (chatOverrides: Partial<PiChatState>): void => {
      act(() => {
        root.render(
          <SideChatPanel
            projectPath="/tmp/project"
            visible={true}
            width={380}
            textScale={1}
            chat={makeChatState(chatOverrides)}
            quote={null}
            onQuoteClear={() => undefined}
            onAskAbout={() => undefined}
            onWidthChange={() => undefined}
            onOpenSettings={() => undefined}
          />
        )
      })
    }

    renderWith({ liveState: codexLive() })

    // Open popover -> auto-fetches 30% snapshot (updatedAt = now + 100).
    const moreBtn = container.querySelector<HTMLButtonElement>('button.sidechat-more')!
    await act(async () => {
      moreBtn.click()
      await Promise.resolve()
    })
    const popover = document.body.querySelector('.sidechat-session-popover')!
    expect(popover.textContent).toContain('30%')

    // Newer passive header update arrives via state_changed (updatedAt = now + 500, 61%) -> must NOT be shadowed by fetchedLimits.
    renderWith({
      liveState: codexLive({
        subscriptionLimits: {
          providerId: 'openai-codex',
          planLabel: 'Plus',
          windows: [
            {
              id: 'primary',
              label: '5h limit',
              usedPercent: 61,
              resetAt: now + 7_200_000,
              windowSeconds: 18000,
              status: 'ok' as const
            }
          ],
          source: 'headers' as const,
          updatedAt: now + 500
        }
      })
    })
    expect(popover.textContent).toContain('61%')
    expect(popover.textContent).not.toContain('30%')

    // Logout clears limits and sets canRefreshSubscriptionLimits: false -> must clear stale fetchedLimits too.
    renderWith({
      liveState: codexLive({
        canRefreshSubscriptionLimits: false,
        subscriptionLimits: null
      })
    })
    expect(popover.textContent).not.toContain('Subscription Limits')
    expect(popover.textContent).not.toContain('30%')
  })

  it('fetches full tool output on demand when expanding a truncated tool card and caches the result', async () => {
    const fullOutput = 'START full untruncated payload END'
    const getToolResultOutput = vi.fn(async () => fullOutput)
    ;(window as unknown as { piframe?: unknown }).piframe = {
      pi: { getToolResultOutput }
    }

    const messages: PiChatMessage[] = [
      { id: 'u1', role: 'user', text: 'run tools', timestamp: 1000 },
      {
        id: 'a-tools',
        role: 'assistant',
        text: '',
        toolCalls: [
          {
            toolCallId: 'tc-short',
            toolName: 'read',
            args: { path: 'a.md' },
            status: 'done',
            outputPreview: 'short body',
            startedAt: 1001,
            endedAt: 1002
          },
          {
            toolCallId: 'tc-long',
            toolName: 'codemode',
            args: { code: 'search()' },
            status: 'done',
            outputPreview: 'START truncated…',
            outputTruncated: true,
            startedAt: 1003,
            endedAt: 1004
          }
        ],
        timestamp: 1001
      },
      { id: 'a-done', role: 'assistant', text: 'Finished.', timestamp: 1010 }
    ]

    try {
      act(() => {
        root.render(
          <SideChatPanel
            projectPath="/tmp/project"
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

      // Unwrap tool calls summary row — should NOT fetch anything yet.
      const summaryToggle = container.querySelector<HTMLButtonElement>('.chat-tool-summary-toggle')!
      act(() => {
        summaryToggle.click()
      })
      expect(getToolResultOutput).not.toHaveBeenCalled()

      const cardBtns = Array.from(
        container.querySelectorAll<HTMLButtonElement>('.project-tool-activity')
      )
      expect(cardBtns).toHaveLength(2)

      // Expanding non-truncated tool card does NOT fetch full output.
      await act(async () => {
        cardBtns[0]!.click()
        await Promise.resolve()
      })
      expect(getToolResultOutput).not.toHaveBeenCalled()

      // Expanding truncated tool card fetches full output once and replaces the preview.
      await act(async () => {
        cardBtns[1]!.click()
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(getToolResultOutput).toHaveBeenCalledTimes(1)
      expect(getToolResultOutput).toHaveBeenCalledWith('session-1', 'tc-long')
      const longCard = container.querySelectorAll('.project-tool-card')[1]!
      expect(longCard.querySelector('.project-tool-body')?.textContent).toContain(fullOutput)

      // Collapsing and re-expanding uses the cached full output without re-fetching.
      await act(async () => {
        cardBtns[1]!.click()
      })
      await act(async () => {
        cardBtns[1]!.click()
        await Promise.resolve()
      })
      expect(getToolResultOutput).toHaveBeenCalledTimes(1)
      expect(longCard.querySelector('.project-tool-body')?.textContent).toContain(fullOutput)
    } finally {
      delete (window as unknown as { piframe?: unknown }).piframe
    }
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
          projectPath="/tmp/project"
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
        listModels: vi.fn(async () => [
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
        ]),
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
      latestChat = usePiChat('/tmp/project-voice-tools', true)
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

  it('clears stale busy, liveTools, and loader state when refreshSessions or openSession reports idle, without clobbering a newer turn', async () => {
    const session = makeSession({ id: 'session-stale-1', status: 'idle' })
    let emitEvent: ((ev: PiStreamEvent) => void) | null = null
    let listResolver: ((list: PiSessionSummary[]) => void) | null = null
    let liveStateResponse: { sessionId: string; isStreaming: boolean } | null = null

    const listSessionsMock = vi.fn(
      () =>
        new Promise<PiSessionSummary[]>((resolve) => {
          listResolver = resolve
        })
    )
    const getLiveStateMock = vi.fn(async (id?: string) =>
      liveStateResponse && (!id || id === liveStateResponse.sessionId)
        ? {
            sessionId: liveStateResponse.sessionId,
            sessionFile: session.sessionFile,
            model: null,
            thinkingLevel: 'medium' as const,
            availableThinkingLevels: ['medium' as const],
            isStreaming: liveStateResponse.isStreaming,
            isCompacting: false,
            steeringMode: 'one-at-a-time' as const,
            followUpMode: 'one-at-a-time' as const,
            autoCompactionEnabled: true,
            pendingMessageCount: 0
          }
        : null
    )

    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => makeReadyEnvironment()),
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
            input: ['text', 'image'],
            contextWindow: 200000,
            maxTokens: 8192,
            available: true
          }
        ]),
        listCommands: vi.fn(async () => []),
        getLiveState: getLiveStateMock,
        claimSession: vi.fn(async () => ({ claimed: true, ownerWindowId: 1 })),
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
      latestChat = usePiChat('/tmp/project-stale-stream', true)
      return null
    }

    await act(async () => {
      root.render(<Harness />)
      await Promise.resolve()
      await new Promise((r) => setTimeout(r, 0))
    })

    const toolDone: PiToolActivity = {
      toolCallId: 'tc-stale-1',
      toolName: 'gym_create_workout',
      status: 'done',
      startedAt: 1000,
      endedAt: 1050
    }

    // 1. Simulate a turn whose agent_end was dropped: busy + liveTools stay populated.
    await act(async () => {
      emitEvent!({ sessionId: session.id, type: 'agent_start' })
      emitEvent!({ sessionId: session.id, type: 'tool_start', activity: { ...toolDone, status: 'running' } })
      emitEvent!({ sessionId: session.id, type: 'tool_end', activity: toolDone })
    })
    expect(latestChat!.busy.has(session.id)).toBe(true)
    expect(latestChat!.streaming).toBe(true)
    expect(latestChat!.liveTools).toHaveLength(1)

    // refreshSessions returns backend status 'idle' -> must clear stale busy, liveTools, and streaming.
    await act(async () => {
      await latestChat!.refreshSessions()
    })
    expect(latestChat!.busy.has(session.id)).toBe(false)
    expect(latestChat!.streaming).toBe(false)
    expect(latestChat!.liveTools).toEqual([])
    expect(latestChat!.streamingText).toBeNull()

    // 2. Simulate openSession reconciling against getLiveState({ isStreaming: false }).
    await act(async () => {
      emitEvent!({ sessionId: session.id, type: 'agent_start' })
      emitEvent!({ sessionId: session.id, type: 'tool_end', activity: toolDone })
    })
    expect(latestChat!.liveTools).toHaveLength(1)

    liveStateResponse = { sessionId: session.id, isStreaming: false }
    await act(async () => {
      latestChat!.openSession(session.id)
      await Promise.resolve()
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(latestChat!.busy.has(session.id)).toBe(false)
    expect(latestChat!.streaming).toBe(false)
    expect(latestChat!.liveTools).toEqual([])

    // 3. Out-of-order RPC protection: if refreshSessions was in-flight BEFORE a new agent_start,
    // its stale 'idle' snapshot must NOT wipe the newly started turn.
    ;(window as unknown as { piframe: { pi: { listSessions: typeof listSessionsMock } } }).piframe.pi.listSessions =
      listSessionsMock
    let refreshPromise: Promise<PiSessionSummary[]> | null = null
    await act(async () => {
      refreshPromise = latestChat!.refreshSessions()
      emitEvent!({ sessionId: session.id, type: 'agent_start' })
      emitEvent!({ sessionId: session.id, type: 'tool_start', activity: { ...toolDone, status: 'running' } })
    })
    expect(latestChat!.busy.has(session.id)).toBe(true)
    expect(latestChat!.liveTools).toHaveLength(1)

    await act(async () => {
      listResolver!([session])
      await refreshPromise
    })
    expect(latestChat!.busy.has(session.id)).toBe(true)
    expect(latestChat!.streaming).toBe(true)
    expect(latestChat!.liveTools).toHaveLength(1)

    // 4. session_updated with idle status also clears stale liveTools.
    await act(async () => {
      emitEvent!({
        sessionId: session.id,
        type: 'session_updated',
        session: { ...session, status: 'idle' }
      })
    })
    expect(latestChat!.busy.has(session.id)).toBe(false)
    expect(latestChat!.streaming).toBe(false)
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
          projectPath="/tmp/project-dict"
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
          projectPath="/tmp/project-dict"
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

  it('opens project file links via onOpenProjectFile and keeps external links on openExternal', () => {
    const openExternal = vi.fn(async () => undefined)
    ;(window as unknown as { piframe: unknown }).piframe = {
      app: { openExternal }
    }
    const onOpenProjectFile = vi.fn()
    const messages: PiChatMessage[] = [
      {
        id: 'a-links',
        role: 'assistant',
        text: [
          'Saved [BNP-Form.pdf](BNP-Form.pdf),',
          '[Nested](./docs/note.md#L10),',
          '[Abs](/tmp/project/BNP-Form.pdf),',
          '[FileUrl](file:///tmp/project/docs/note.md),',
          '[Outside](file:///etc/hosts),',
          '[Escape](../secret.txt),',
          'and [Example](https://example.com).'
        ].join(' '),
        timestamp: 1000
      }
    ]

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({ messages })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
          onOpenProjectFile={onOpenProjectFile}
        />
      )
    })

    const clickLink = (label: string): MouseEvent => {
      const anchor = Array.from(container.querySelectorAll<HTMLAnchorElement>('.chat-answer a')).find(
        (a) => a.textContent === label
      )
      expect(anchor, `expected anchor "${label}"`).toBeDefined()
      expect(anchor!.getAttribute('href'), `expected href on "${label}"`).toBeTruthy()
      const ev = new MouseEvent('click', { bubbles: true, cancelable: true })
      act(() => {
        anchor!.dispatchEvent(ev)
      })
      return ev
    }

    expect(clickLink('BNP-Form.pdf').defaultPrevented).toBe(true)
    expect(onOpenProjectFile).toHaveBeenLastCalledWith('BNP-Form.pdf')

    expect(clickLink('Nested').defaultPrevented).toBe(true)
    expect(onOpenProjectFile).toHaveBeenLastCalledWith('docs/note.md')

    expect(clickLink('Abs').defaultPrevented).toBe(true)
    expect(onOpenProjectFile).toHaveBeenLastCalledWith('BNP-Form.pdf')

    expect(clickLink('FileUrl').defaultPrevented).toBe(true)
    expect(onOpenProjectFile).toHaveBeenLastCalledWith('docs/note.md')

    onOpenProjectFile.mockClear()

    // Outside file:// links are stripped to plain text; escaping relative/absolute links stay inert.
    expect(
      Array.from(container.querySelectorAll<HTMLAnchorElement>('.chat-answer a')).find(
        (a) => a.textContent === 'Outside'
      )
    ).toBeUndefined()
    expect(clickLink('Escape').defaultPrevented).toBe(true)
    expect(onOpenProjectFile).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()

    // External http(s) links still go to openExternal only.
    expect(clickLink('Example').defaultPrevented).toBe(true)
    expect(openExternal).toHaveBeenCalledWith('https://example.com')
    expect(onOpenProjectFile).not.toHaveBeenCalled()

    delete (window as unknown as { piframe?: unknown }).piframe
  })

  it('keeps provider, model, and reasoning menus inspectable with disabled options while the model is working', () => {
    const models = [
      {
        provider: 'anthropic',
        id: 'claude-sonnet-4-5',
        name: 'Claude Sonnet 4.5',
        reasoning: true,
        input: ['text', 'image'] as Array<'text' | 'image'>,
        contextWindow: 200000,
        maxTokens: 8192,
        available: true
      },
      {
        provider: 'anthropic',
        id: 'claude-opus-4-5',
        name: 'Claude Opus 4.5',
        reasoning: true,
        input: ['text', 'image'] as Array<'text' | 'image'>,
        contextWindow: 200000,
        maxTokens: 8192,
        available: true
      },
      {
        provider: 'openai',
        id: 'gpt-5',
        name: 'GPT-5',
        reasoning: true,
        input: ['text', 'image'] as Array<'text' | 'image'>,
        contextWindow: 200000,
        maxTokens: 8192,
        available: true
      }
    ]

    const session = makeSession({
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      thinkingLevel: 'high',
      status: 'working'
    })
    const chat = makeChatState({
      activeSession: session,
      sessions: [session],
      busy: new Set([session.id]),
      streaming: true,
      models
    })

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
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

    const providerBtn = container.querySelector<HTMLButtonElement>('button.sidechat-provider')!
    const modelBtn = container.querySelector<HTMLButtonElement>('button.sidechat-model')!
    const reasoningBtn = container.querySelector<HTMLButtonElement>('button.sidechat-reasoning')!

    // Triggers remain clickable and retain their tooltips while the model is working.
    expect(providerBtn.disabled).toBe(false)
    expect(modelBtn.disabled).toBe(false)
    expect(reasoningBtn.disabled).toBe(false)
    expect(providerBtn.title).toBe('Provider: anthropic')
    expect(modelBtn.title).toBe('Choose model')
    expect(reasoningBtn.title).toBe('Thinking level')

    // 1. Provider menu opens with all items disabled, selected provider still marked checked.
    act(() => providerBtn.click())
    let items = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.chat-menu .pf-menu-item'))
    expect(items.map((el) => el.textContent)).toEqual(['anthropic', 'openai'])
    expect(items.every((el) => el.disabled)).toBe(true)
    expect(items[0]!.classList.contains('checked')).toBe(true)
    expect(items[0]!.getAttribute('aria-checked')).toBe('true')
    expect(items[1]!.classList.contains('checked')).toBe(false)
    act(() => items[1]!.click())
    expect(chat.setModel).not.toHaveBeenCalled()

    // Scrolling the transcript while streaming does not dismiss the open menu.
    const scroller = container.querySelector('.sidechat-scroll')!
    act(() => {
      scroller.dispatchEvent(new Event('scroll', { bubbles: false }))
    })
    expect(document.body.querySelector('.chat-menu')).not.toBeNull()

    // Close provider menu, open model menu.
    act(() => providerBtn.click())
    act(() => modelBtn.click())
    items = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.chat-menu .pf-menu-item'))
    expect(items.map((el) => el.textContent)).toEqual(['Claude Sonnet 4.5', 'Claude Opus 4.5'])
    expect(items.every((el) => el.disabled)).toBe(true)
    expect(items[0]!.classList.contains('checked')).toBe(true)
    expect(items[1]!.classList.contains('checked')).toBe(false)
    act(() => items[1]!.click())
    expect(chat.setModel).not.toHaveBeenCalled()

    // Close model menu, open reasoning menu.
    act(() => modelBtn.click())
    act(() => reasoningBtn.click())
    items = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.chat-menu .pf-menu-item'))
    expect(items.length).toBeGreaterThanOrEqual(4)
    expect(items.every((el) => el.disabled)).toBe(true)
    const highItem = items.find((el) => el.textContent === 'High')!
    const lowItem = items.find((el) => el.textContent === 'Low')!
    expect(highItem.classList.contains('checked')).toBe(true)
    expect(highItem.getAttribute('aria-checked')).toBe('true')
    expect(lowItem.classList.contains('checked')).toBe(false)
    act(() => lowItem.click())
    expect(chat.setThinkingLevel).not.toHaveBeenCalled()

    // Once the model stops working, options become selectable again.
    const idleSession = makeSession({
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      thinkingLevel: 'high',
      status: 'idle'
    })
    const idleChat = makeChatState({
      activeSession: idleSession,
      sessions: [idleSession],
      busy: new Set(),
      streaming: false,
      models
    })
    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={idleChat}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    items = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.chat-menu .pf-menu-item'))
    expect(items.every((el) => !el.disabled)).toBe(true)
    const enabledLow = items.find((el) => el.textContent === 'Low')!
    act(() => enabledLow.click())
    expect(idleChat.setThinkingLevel).toHaveBeenCalledWith('low')
  })

  it('preserves typed input and pending attachments when changing reasoning, model, or provider on a new draft chat', async () => {
    const models = [
      {
        provider: 'anthropic',
        id: 'claude-sonnet-4-5',
        name: 'Claude Sonnet 4.5',
        reasoning: true,
        input: ['text', 'image'] as Array<'text' | 'image'>,
        contextWindow: 200000,
        maxTokens: 8192,
        available: true
      },
      {
        provider: 'anthropic',
        id: 'claude-opus-4-5',
        name: 'Claude Opus 4.5',
        reasoning: true,
        input: ['text', 'image'] as Array<'text' | 'image'>,
        contextWindow: 200000,
        maxTokens: 8192,
        available: true
      },
      {
        provider: 'openai',
        id: 'gpt-5',
        name: 'GPT-5',
        reasoning: true,
        input: ['text', 'image'] as Array<'text' | 'image'>,
        contextWindow: 200000,
        maxTokens: 8192,
        available: true
      }
    ]

    let createdCount = 0
    const createdSessions = new Map<string, PiSessionSummary>()
    const setThinkingLevelMock = vi.fn(async (sessionId: string, level: PiSessionSummary['thinkingLevel']) => {
      const current = createdSessions.get(sessionId) ?? makeSession({ id: sessionId })
      const updated = { ...current, thinkingLevel: level }
      createdSessions.set(sessionId, updated)
      return updated
    })
    const setModelMock = vi.fn(async (sessionId: string, provider: string, modelId: string) => {
      const current = createdSessions.get(sessionId) ?? makeSession({ id: sessionId })
      const updated = { ...current, provider, modelId }
      createdSessions.set(sessionId, updated)
      return updated
    })
    const createSessionMock = vi.fn(async () => {
      createdCount += 1
      const created = makeSession({
        id: `session-real-${createdCount}`,
        title: 'New chat',
        lastUserMessageAt: null,
        provider: 'anthropic',
        modelId: 'claude-sonnet-4-5',
        thinkingLevel: 'medium'
      })
      createdSessions.set(created.id, created)
      return created
    })

    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => makeReadyEnvironment()),
        getLiveState: vi.fn(async () => ({
          sessionId: null,
          sessionFile: null,
          sessionName: null,
          model: models[0]!,
          thinkingLevel: 'medium' as const,
          availableThinkingLevels: ['off', 'low', 'medium', 'high'] as const,
          isStreaming: false,
          isCompacting: false,
          steeringMode: 'one-at-a-time' as const,
          followUpMode: 'one-at-a-time' as const,
          autoCompactionEnabled: true,
          pendingMessageCount: 0,
          stats: {
            userMessages: 0,
            assistantMessages: 0,
            toolCalls: 0,
            toolResults: 0,
            totalMessages: 0,
            tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            cost: 0
          }
        })),
        getPendingExtensionDialog: vi.fn(async () => null),
        getPendingChatBlockRequest: vi.fn(async () => null),
        listCommands: vi.fn(async () => []),
        listSessions: vi.fn(async () => []),
        createSession: createSessionMock,
        claimSession: vi.fn(async () => ({ claimed: true, ownerWindowId: 1 })),
        getSessionMessages: vi.fn(async () => []),
        setViewedSession: vi.fn(async () => undefined),
        listModels: vi.fn(async () => models),
        setModel: setModelMock,
        setThinkingLevel: setThinkingLevelMock,
        sendMessage: vi.fn(async () => undefined),
        abort: vi.fn(async () => undefined),
        onEvent: () => () => undefined
      }
    }

    const chatRef: { current: PiChatState | null } = { current: null }
    function ConnectedPanel() {
      const chat = usePiChat('/tmp/project-draft-preserve', true)
      chatRef.current = chat
      return (
        <SideChatPanel
          projectPath="/tmp/project-draft-preserve"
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
    }

    try {
      await act(async () => {
        root.render(<ConnectedPanel />)
      })

      // Starts on a draft session before any message is sent.
      expect(chatRef.current?.activeId?.startsWith('draft:')).toBe(true)

      const textarea = container.querySelector<HTMLTextAreaElement>('textarea.sidechat-input')!
      const setNativeValue = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        'value'
      )!.set!

      const typeText = async (value: string) => {
        await act(async () => {
          setNativeValue.call(textarea, value)
          textarea.dispatchEvent(new Event('input', { bubbles: true }))
        })
      }

      await typeText('Keep this exact prompt while I adjust reasoning')
      expect(textarea.value).toBe('Keep this exact prompt while I adjust reasoning')

      // 1. Change reasoning on the draft chat (triggers materialization draft:* -> session-real-1).
      const reasoningBtn = container.querySelector<HTMLButtonElement>('button.sidechat-reasoning')!
      await act(async () => {
        reasoningBtn.click()
      })
      const highItem = Array.from(
        document.body.querySelectorAll<HTMLButtonElement>('.chat-menu .pf-menu-item')
      ).find((el) => el.textContent === 'High')!
      await act(async () => {
        highItem.click()
      })

      expect(setThinkingLevelMock).toHaveBeenCalledWith('session-real-1', 'high')
      expect(chatRef.current?.activeId).toBe('session-real-1')
      expect(textarea.value).toBe('Keep this exact prompt while I adjust reasoning')

      // 2. Change model on the materialized session — input stays intact.
      const modelBtn = container.querySelector<HTMLButtonElement>('button.sidechat-model')!
      await act(async () => {
        modelBtn.click()
      })
      const opusItem = Array.from(
        document.body.querySelectorAll<HTMLButtonElement>('.chat-menu .pf-menu-item')
      ).find((el) => el.textContent === 'Claude Opus 4.5')!
      await act(async () => {
        opusItem.click()
      })
      expect(setModelMock).toHaveBeenCalledWith('session-real-1', 'anthropic', 'claude-opus-4-5')
      expect(textarea.value).toBe('Keep this exact prompt while I adjust reasoning')

      // 3. Start a brand-new draft chat, type a different prompt, and change provider first.
      await act(async () => {
        chatRef.current!.startNew()
      })
      expect(chatRef.current?.activeId?.startsWith('draft:')).toBe(true)
      expect(textarea.value).toBe('')

      await typeText('Second draft survives provider switch')
      expect(textarea.value).toBe('Second draft survives provider switch')

      const providerBtn = container.querySelector<HTMLButtonElement>('button.sidechat-provider')!
      await act(async () => {
        providerBtn.click()
      })
      const openaiItem = Array.from(
        document.body.querySelectorAll<HTMLButtonElement>('.chat-menu .pf-menu-item')
      ).find((el) => el.textContent === 'openai')!
      await act(async () => {
        openaiItem.click()
      })
      expect(setModelMock).toHaveBeenCalledWith('session-real-2', 'openai', 'gpt-5')
      expect(chatRef.current?.activeId).toBe('session-real-2')
      expect(textarea.value).toBe('Second draft survives provider switch')

      // 4. Switching back to session-real-1 restores session-real-1's own draft without bleeding.
      await act(async () => {
        chatRef.current!.openSession('session-real-1')
      })
      expect(textarea.value).toBe('Keep this exact prompt while I adjust reasoning')
    } finally {
      act(() => {
        root.unmount()
      })
      root = createRoot(container)
      delete (window as unknown as { piframe?: unknown }).piframe
      localStorage.clear()
    }
  })

  it('falls back to a configured available model instead of displaying a stale unconfigured session model', () => {
    const staleSession = makeSession({
      id: 'session-stale-claude',
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5'
    })
    const chat = makeChatState({
      activeSession: staleSession,
      sessions: [staleSession],
      activeId: staleSession.id,
      models: [
        {
          provider: 'anthropic',
          id: 'claude-sonnet-4-5',
          name: 'Claude Sonnet 4.5',
          reasoning: true,
          input: ['text', 'image'],
          contextWindow: 200000,
          maxTokens: 8192,
          available: false
        },
        {
          provider: 'openai-codex',
          id: 'gpt-5-codex',
          name: 'GPT-5 Codex',
          reasoning: true,
          input: ['text', 'image'],
          contextWindow: 200000,
          maxTokens: 16384,
          available: true
        }
      ]
    })

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible
          width={420}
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

    const modelBtn = container.querySelector<HTMLButtonElement>('button.sidechat-model')!
    expect(modelBtn.textContent).toContain('GPT-5 Codex')
    expect(modelBtn.textContent).not.toContain('claude-sonnet-4-5')
  })

  it('hides the thinking effort dropdown and locks the composer when no provider is configured and selected', () => {
    const emptyChat = makeChatState({
      models: []
    })

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={380}
          textScale={1}
          chat={emptyChat}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    expect(container.querySelector('button.sidechat-provider')).toBeNull()
    expect(container.querySelector('button.sidechat-model')).toBeNull()
    expect(container.querySelector('button.sidechat-reasoning')).toBeNull()

    const box = container.querySelector<HTMLDivElement>('.sidechat-box')!
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea.sidechat-input')!
    const sendBtn = container.querySelector<HTMLButtonElement>('button.sidechat-send')!
    expect(box.classList.contains('disabled')).toBe(true)
    expect(box.getAttribute('aria-disabled')).toBe('true')
    expect(textarea.disabled).toBe(true)
    expect(sendBtn.disabled).toBe(true)

    // Also hide and lock when catalog models exist but none are configured/available,
    // even if the active session references a stale provider/model, has a saved draft,
    // or has voice/dictation providers listed.
    const staleSession = makeSession({ id: 'session-unconfigured-draft' })
    const draftStorageKey = 'piframe:composer:/tmp/project:composer:session-unconfigured-draft'
    localStorage.setItem(draftStorageKey, 'unsent draft text')
    const unconfiguredChat = makeChatState({
      activeSession: staleSession,
      sessions: [staleSession],
      activeId: staleSession.id,
      models: [
        {
          provider: 'anthropic',
          id: 'claude-sonnet-4-5',
          name: 'Claude Sonnet 4.5',
          reasoning: true,
          input: ['text', 'image'],
          contextWindow: 200000,
          maxTokens: 8192,
          available: false
        }
      ],
      voiceProviders: [
        {
          id: 'openai',
          name: 'OpenAI',
          transport: 'webrtc-sdp',
          available: true,
          models: [],
          voices: [],
          defaultModel: 'gpt-realtime',
          defaultVoice: 'alloy'
        }
      ],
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

    try {
      act(() => {
        root.render(
          <SideChatPanel
            projectPath="/tmp/project"
            visible={true}
            width={380}
            textScale={1}
            chat={unconfiguredChat}
            quote={null}
            onQuoteClear={() => undefined}
            onAskAbout={() => undefined}
            onWidthChange={() => undefined}
            onOpenSettings={() => undefined}
          />
        )
      })

      expect(container.querySelector('button.sidechat-provider')).toBeNull()
      expect(container.querySelector('button.sidechat-model')).toBeNull()
      expect(container.querySelector('button.sidechat-reasoning')).toBeNull()
      expect(container.querySelector('button.sidechat-voice-btn')).toBeNull()

      const lockedBox = container.querySelector<HTMLDivElement>('.sidechat-box')!
      const lockedTextarea = container.querySelector<HTMLTextAreaElement>('textarea.sidechat-input')!
      const lockedSendBtn = container.querySelector<HTMLButtonElement>('button.sidechat-send')!
      const lockedDictateBtn = container.querySelector<HTMLButtonElement>('button.sidechat-dictate')!
      expect(lockedBox.classList.contains('disabled')).toBe(true)
      expect(lockedBox.getAttribute('aria-disabled')).toBe('true')
      expect(lockedTextarea.value).toBe('unsent draft text')
      expect(lockedTextarea.disabled).toBe(true)
      expect(lockedSendBtn.disabled).toBe(true)
      expect(lockedDictateBtn.disabled).toBe(true)

      act(() => {
        lockedSendBtn.click()
      })
      expect(unconfiguredChat.send).not.toHaveBeenCalled()
    } finally {
      localStorage.removeItem(draftStorageKey)
    }
  })

  it('renders expanded 3-zone split without back button, with separate resizable sessions pane and active highlight', () => {
    const s1 = makeSession({ id: 'session-1', title: 'Alpha thread' })
    const s2 = makeSession({ id: 'session-2', title: 'Beta thread' })
    const chat = makeChatState({
      activeId: 'session-1',
      activeSession: s1,
      sessions: [s1, s2]
    })
    const onSessionsWidthChange = vi.fn()

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={420}
          expanded={true}
          sessionsWidth={300}
          textScale={1}
          chat={chat}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onSessionsWidthChange={onSessionsWidthChange}
          onOpenSettings={() => undefined}
        />
      )
    })

    const aside = container.querySelector<HTMLElement>('aside.sidechat')!
    expect(aside.classList.contains('sidechat-expanded')).toBe(true)
    expect(aside.dataset.expanded).toBe('true')
    expect(container.querySelector('.sidechat-back')).toBeNull()
    expect(container.querySelector('.sidechat-grip')).toBeNull()

    const headerTitle = container.querySelector<HTMLElement>('.sidechat-header .sidechat-title')!
    expect(headerTitle.textContent).toBe('Alpha thread')
    expect(container.querySelector('.sidechat-header .sidechat-new')).toBeTruthy()
    expect(container.querySelector('.sidechat-header .sidechat-more')).toBeTruthy()

    // Both transcript and separate sessions pane with its own header are visible simultaneously
    expect(container.querySelector('.sidechat-transcript')).toBeTruthy()
    expect(container.querySelector('.sidechat-sessions')).toBeTruthy()
    expect(container.querySelector('.sidechat-sessions-header')).toBeTruthy()

    const activeRow = container.querySelector<HTMLButtonElement>('.sidechat-session-row.is-active')!
    expect(activeRow.textContent).toContain('Alpha thread')

    // Drag-delta resize on sessions grip
    vi.spyOn(aside, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 1000,
      top: 0,
      bottom: 800,
      width: 1000,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({})
    } as DOMRect)

    const sessionsGrip = container.querySelector<HTMLDivElement>(
      '.sidechat-sessions-grip[aria-label="Resize sessions list"]'
    )!
    expect(sessionsGrip).toBeTruthy()

    act(() => {
      sessionsGrip.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 800 }))
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 760 }))
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 760 }))
    })
    expect(onSessionsWidthChange).toHaveBeenCalledWith(340)
  })

  it('resets narrow sessions view back to chat when entering expanded mode so no duplicate sessions list renders', () => {
    const s1 = makeSession({ id: 'session-1', title: 'Solo thread' })
    const chat = makeChatState({
      activeId: 'session-1',
      activeSession: s1,
      sessions: [s1]
    })

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={420}
          expanded={false}
          sessionsWidth={280}
          textScale={1}
          chat={chat}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onSessionsWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    // Switch narrow drawer into Sessions view
    const backBtn = container.querySelector<HTMLButtonElement>('.sidechat-back')!
    act(() => {
      backBtn.click()
    })
    expect(container.querySelector('.sidechat-transcript')).toBeNull()
    expect(container.querySelectorAll('.sidechat-sessions')).toHaveLength(1)

    // Enter expanded mode -> chat transcript is restored alongside a single Sessions pane
    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project"
          visible={true}
          width={420}
          expanded={true}
          sessionsWidth={280}
          textScale={1}
          chat={chat}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onSessionsWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    expect(container.querySelectorAll('.sidechat-sessions')).toHaveLength(1)
    expect(container.querySelector('.sidechat-transcript')).toBeTruthy()
  })

  it('centers the voice mode entry animation inside .sidechat-main rather than the full expanded .sidechat container', async () => {
    const s1 = makeSession({ id: 'session-1', title: 'Voice thread' })
    const chat = makeChatState({
      activeId: 'session-1',
      activeSession: s1,
      sessions: [s1],
      voiceProviders: [
        {
          id: 'openai',
          name: 'OpenAI',
          transport: 'webrtc-sdp',
          available: true,
          defaultModel: 'gpt-realtime',
          defaultVoice: 'alloy',
          models: [{ id: 'gpt-realtime', name: 'GPT Realtime' }],
          voices: [{ id: 'alloy', name: 'Alloy' }]
        }
      ]
    })

    // Ensure voice.enter stays in 'entering' without throwing on missing preload API
    ;(window as unknown as { piframe?: unknown }).piframe = {
      pi: {
        onEvent: vi.fn(() => () => undefined)
      },
      voice: {
        ensureMicPermission: vi.fn(async () => ({ granted: false, status: 'denied' })),
        createSession: vi.fn(async () => ({})),
        end: vi.fn(async () => undefined)
      }
    }

    const originalAnimate = HTMLElement.prototype.animate
    const animateCalls: Array<{ el: HTMLElement; keyframes: Keyframe[] }> = []
    HTMLElement.prototype.animate = vi.fn(function (
      this: HTMLElement,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null
    ) {
      if (Array.isArray(keyframes)) {
        animateCalls.push({ el: this, keyframes })
      }
      return { currentTime: 0, cancel: vi.fn() } as unknown as Animation
    })

    const rafQueue: Array<(now: number) => void> = []
    vi.stubGlobal('requestAnimationFrame', (cb: (now: number) => void) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())

    try {
      act(() => {
        root.render(
          <SideChatPanel
            projectPath="/tmp/project"
            visible={true}
            width={420}
            expanded={true}
            sessionsWidth={300}
            textScale={1}
            chat={chat}
            quote={null}
            onQuoteClear={() => undefined}
            onAskAbout={() => undefined}
            onWidthChange={() => undefined}
            onSessionsWidthChange={() => undefined}
            onOpenSettings={() => undefined}
          />
        )
      })

      const aside = container.querySelector<HTMLElement>('aside.sidechat')!
      const mainPane = container.querySelector<HTMLElement>('.sidechat-main')!
      const voiceBtn = container.querySelector<HTMLButtonElement>('.sidechat-voice-btn')!
      expect(voiceBtn).toBeTruthy()

      vi.spyOn(aside, 'getBoundingClientRect').mockReturnValue({
        left: 200,
        top: 40,
        width: 1000,
        height: 800,
        right: 1200,
        bottom: 840,
        x: 200,
        y: 40,
        toJSON: () => ({})
      } as DOMRect)
      vi.spyOn(mainPane, 'getBoundingClientRect').mockReturnValue({
        left: 200,
        top: 40,
        width: 700,
        height: 800,
        right: 900,
        bottom: 840,
        x: 200,
        y: 40,
        toJSON: () => ({})
      } as DOMRect)
      vi.spyOn(voiceBtn, 'getBoundingClientRect').mockReturnValue({
        left: 820,
        top: 760,
        width: 30,
        height: 30,
        right: 850,
        bottom: 790,
        x: 820,
        y: 760,
        toJSON: () => ({})
      } as DOMRect)

      act(() => {
        voiceBtn.click()
      })

      expect(aside.classList.contains('sidechat-voice-entering')).toBe(true)

      // Flush the first rAF so VoiceTransitionOverlay schedules orb/halo WAAPI animations
      act(() => {
        const frame = rafQueue.shift()
        frame?.(16)
      })

      const orbCall = animateCalls.find((c) => c.el.classList.contains('voice-transition-orb'))
      const haloCall = animateCalls.find((c) => c.el.classList.contains('voice-transition-orb-halo'))
      expect(orbCall).toBeDefined()
      expect(haloCall).toBeDefined()

      // .sidechat-main is 700x800 => center is (350, 400).
      // Orb is 40x40 (half=20) => translate3d(330.00px, 380.00px, 0) at center.
      // Halo is 120x120 (half=60) => translate3d(290.00px, 340.00px, 0) at center.
      const orbTransforms = orbCall!.keyframes.map((k) => String(k.transform ?? ''))
      const haloTransforms = haloCall!.keyframes.map((k) => String(k.transform ?? ''))
      expect(orbTransforms.some((t) => t.startsWith('translate3d(330.00px, 380.00px, 0)'))).toBe(true)
      expect(haloTransforms.some((t) => t.startsWith('translate3d(290.00px, 340.00px, 0)'))).toBe(true)
    } finally {
      await act(async () => {
        root.render(null)
        await Promise.resolve()
        await Promise.resolve()
      })
      HTMLElement.prototype.animate = originalAnimate
      delete (window as unknown as { piframe?: unknown }).piframe
    }
  })

  it('tracks queuedSteering and queuedFollowUp separately from settled messages, reconciles queue_update FIFO, and supports remove/promote', async () => {
    const session = makeSession({ id: 'session-queue-1', status: 'working' })
    let emitEvent: ((ev: PiStreamEvent) => void) | null = null
    const sendMessage = vi.fn(async () => undefined)
    const updateQueuedFollowUp = vi.fn(
      async (_sid: string, index: number, action: 'remove' | 'steer') => {
        if (action === 'remove' && index === 0) {
          return {
            removedText: 'follow-up 1',
            steering: ['steer 2'],
            followUp: ['follow-up 2']
          }
        }
        return {
          removedText: 'follow-up 2',
          steering: ['steer 2', 'follow-up 2'],
          followUp: []
        }
      }
    )

    ;(window as unknown as { piframe?: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => makeReadyEnvironment()),
        listSessions: vi.fn(async () => [session]),
        getSessionMessages: vi.fn(async () => [
          { id: 'u-init', role: 'user', text: 'start task', timestamp: 900 }
        ]),
        getPendingExtensionDialog: vi.fn(async () => null),
        getPendingChatBlockRequest: vi.fn(async () => null),
        listModels: vi.fn(async () => [
          {
            provider: 'openai',
            id: 'gpt-5',
            name: 'GPT-5',
            reasoning: true,
            input: ['text', 'image'],
            contextWindow: 200000,
            maxTokens: 8192,
            available: true
          }
        ]),
        listCommands: vi.fn(async () => []),
        getLiveState: vi.fn(async () => ({
          sessionId: session.id,
          sessionFile: session.sessionFile,
          model: null,
          thinkingLevel: 'medium' as const,
          availableThinkingLevels: ['medium' as const],
          isStreaming: true,
          isCompacting: false,
          steeringMode: 'one-at-a-time' as const,
          followUpMode: 'one-at-a-time' as const,
          autoCompactionEnabled: true,
          pendingMessageCount: 0,
          queuedSteering: [],
          queuedFollowUp: []
        })),
        claimSession: vi.fn(async () => ({ claimed: true, ownerWindowId: 1 })),
        setViewedSession: vi.fn(async () => undefined),
        sendMessage,
        updateQueuedFollowUp,
        onEvent: (cb: (ev: PiStreamEvent) => void) => {
          emitEvent = cb
          return () => {
            emitEvent = null
          }
        }
      }
    }

    let latestChat: PiChatState | null = null
    function Harness(): null {
      latestChat = usePiChat('/tmp/project-queues', true)
      return null
    }

    try {
      await act(async () => {
        root.render(<Harness />)
        await Promise.resolve()
        await new Promise((r) => setTimeout(r, 0))
      })

      expect(emitEvent).not.toBeNull()
      expect(latestChat!.messages).toHaveLength(1)
      expect(latestChat!.queuedSteering).toEqual([])
      expect(latestChat!.queuedFollowUp).toEqual([])

      // 1. Send 2 steering messages while streaming -> both sit in queuedSteering, NOT messages
      await act(async () => {
        await latestChat!.send('steer 1', undefined, undefined, 'steer')
        await latestChat!.send('steer 2', undefined, undefined, 'steer')
      })
      expect(latestChat!.messages).toHaveLength(1)
      expect(latestChat!.queuedSteering.map((m) => m.text)).toEqual(['steer 1', 'steer 2'])

      // 2. Pi drains steer 1 (one-at-a-time) via queue_update + message_end -> steer 2 stays queued
      await act(async () => {
        emitEvent!({
          sessionId: session.id,
          type: 'queue_update',
          steering: ['steer 2'],
          followUp: []
        })
        emitEvent!({
          sessionId: session.id,
          type: 'message_end',
          message: { id: 'u-steer-1', role: 'user', text: 'steer 1', timestamp: 1100 }
        })
      })
      expect(latestChat!.messages.map((m) => m.text)).toEqual(['start task', 'steer 1'])
      expect(latestChat!.queuedSteering.map((m) => m.text)).toEqual(['steer 2'])

      // 3. Send 2 follow-up messages -> both sit in queuedFollowUp, NOT messages
      await act(async () => {
        await latestChat!.send('follow-up 1', undefined, undefined, 'followUp')
        await latestChat!.send('follow-up 2', undefined, undefined, 'followUp')
      })
      expect(latestChat!.messages.map((m) => m.text)).toEqual(['start task', 'steer 1'])
      expect(latestChat!.queuedFollowUp.map((m) => m.text)).toEqual(['follow-up 1', 'follow-up 2'])

      // 4. Remove follow-up 1 -> returns its display message and updates queuedFollowUp
      await act(async () => {
        const removed = await latestChat!.removeQueuedFollowUp(0)
        expect(removed?.text).toBe('follow-up 1')
      })
      expect(updateQueuedFollowUp).toHaveBeenCalledWith(session.id, 0, 'remove')
      expect(latestChat!.queuedFollowUp.map((m) => m.text)).toEqual(['follow-up 2'])

      // 5. Promote follow-up 2 to steer -> moves to queuedSteering
      let promoted = false
      await act(async () => {
        promoted = await latestChat!.promoteQueuedFollowUp(0)
      })
      expect(promoted).toBe(true)
      expect(updateQueuedFollowUp).toHaveBeenCalledWith(session.id, 0, 'steer')
      expect(latestChat!.queuedFollowUp).toEqual([])
      expect(latestChat!.queuedSteering.map((m) => m.text)).toEqual(['steer 2', 'follow-up 2'])

      // 6. agent_end clears both queues
      await act(async () => {
        emitEvent!({ sessionId: session.id, type: 'agent_end' })
      })
      expect(latestChat!.queuedSteering).toEqual([])
      expect(latestChat!.queuedFollowUp).toEqual([])
    } finally {
      await act(async () => {
        root.render(null)
        await Promise.resolve()
      })
      delete (window as unknown as { piframe?: unknown }).piframe
    }
  })

  it('hydrates queuedSteering and queuedFollowUp from getLiveState when opening an active session', async () => {
    const s1 = makeSession({ id: 'session-idle-1', status: 'idle' })
    const s2 = makeSession({ id: 'session-queued-2', status: 'working' })

    ;(window as unknown as { piframe?: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => makeReadyEnvironment()),
        listSessions: vi.fn(async () => [s1, s2]),
        getSessionMessages: vi.fn(async () => []),
        getPendingExtensionDialog: vi.fn(async () => null),
        getPendingChatBlockRequest: vi.fn(async () => null),
        listModels: vi.fn(async () => [
          {
            provider: 'openai',
            id: 'gpt-5',
            name: 'GPT-5',
            reasoning: true,
            input: ['text', 'image'],
            contextWindow: 200000,
            maxTokens: 8192,
            available: true
          }
        ]),
        listCommands: vi.fn(async () => []),
        getLiveState: vi.fn(async (sid?: string) => ({
          sessionId: sid ?? s1.id,
          sessionFile: sid === s2.id ? s2.sessionFile : s1.sessionFile,
          model: null,
          thinkingLevel: 'medium' as const,
          availableThinkingLevels: ['medium' as const],
          isStreaming: sid === s2.id,
          isCompacting: false,
          steeringMode: 'one-at-a-time' as const,
          followUpMode: 'one-at-a-time' as const,
          autoCompactionEnabled: true,
          pendingMessageCount: sid === s2.id ? 2 : 0,
          queuedSteering: sid === s2.id ? ['keep it brief'] : [],
          queuedFollowUp: sid === s2.id ? ['then run tests'] : []
        })),
        claimSession: vi.fn(async () => ({ claimed: true, ownerWindowId: 1 })),
        setViewedSession: vi.fn(async () => undefined),
        onEvent: () => () => undefined
      }
    }

    let latestChat: PiChatState | null = null
    function Harness(): null {
      latestChat = usePiChat('/tmp/project-hydrate-queues', true)
      return null
    }

    try {
      await act(async () => {
        root.render(<Harness />)
        await Promise.resolve()
        await new Promise((r) => setTimeout(r, 0))
      })

      await act(async () => {
        latestChat!.openSession(s2.id)
        await Promise.resolve()
        await new Promise((r) => setTimeout(r, 0))
      })

      expect(latestChat!.queuedSteering.map((m) => m.text)).toEqual(['keep it brief'])
      expect(latestChat!.queuedFollowUp.map((m) => m.text)).toEqual(['then run tests'])
    } finally {
      await act(async () => {
        root.render(null)
        await Promise.resolve()
      })
      delete (window as unknown as { piframe?: unknown }).piframe
    }
  })

  it('shows steer/follow-up placeholder while streaming, submits followUp on Alt+Enter and steer on Enter, and falls back to normal send when idle', async () => {
    const send = vi.fn(async () => true)
    const renderWith = (streaming: boolean): void => {
      act(() => {
        root.render(
          <SideChatPanel
            projectPath="/tmp/project-shortcuts"
            visible={true}
            width={380}
            textScale={1}
            chat={makeChatState({ streaming, send })}
            quote={null}
            onQuoteClear={() => undefined}
            onAskAbout={() => undefined}
            onWidthChange={() => undefined}
            onOpenSettings={() => undefined}
          />
        )
      })
    }

    renderWith(true)
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea.sidechat-input')!
    expect(textarea.placeholder).toMatch(/^Enter to steer, (Opt|Alt) \+ Enter to follow-up…$/)

    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!

    // Alt+Enter while streaming -> followUp
    act(() => {
      setter.call(textarea, 'queued follow up')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true, cancelable: true })
      )
      await Promise.resolve()
    })
    expect(send).toHaveBeenLastCalledWith(
      'queued follow up',
      undefined,
      undefined,
      'followUp',
      expect.any(Function)
    )

    // Plain Enter while streaming -> steer
    act(() => {
      setter.call(textarea, 'immediate steer')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      )
      await Promise.resolve()
    })
    expect(send).toHaveBeenLastCalledWith(
      'immediate steer',
      undefined,
      undefined,
      'steer',
      expect.any(Function)
    )

    // Alt+Enter while idle -> normal send (streamingBehavior: undefined)
    renderWith(false)
    act(() => {
      setter.call(textarea, 'normal prompt')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true, cancelable: true })
      )
      await Promise.resolve()
    })
    expect(send).toHaveBeenLastCalledWith(
      'normal prompt',
      undefined,
      undefined,
      undefined,
      expect.any(Function)
    )
  })

  it('renders pending steering messages dimmed AFTER the active thinking/streaming block', () => {
    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project-steer-order"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({
            streaming: true,
            streamingThinking: 'Defining batch run state',
            streamingText: '',
            queuedSteering: [
              {
                id: 'queued-steer:1',
                role: 'user',
                text: 'keep it in expressive french',
                timestamp: 2000
              }
            ]
          })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    const partial = container.querySelector<HTMLElement>('.chat-turn.assistant.partial')
    const queuedSteer = container.querySelector<HTMLElement>('.chat-turn.user.queued')
    expect(partial).not.toBeNull()
    expect(queuedSteer).not.toBeNull()
    expect(queuedSteer!.textContent).toContain('keep it in expressive french')
    // Queued steering bubble MUST appear AFTER the active assistant thinking/partial turn in DOM order.
    expect(Boolean(partial!.compareDocumentPosition(queuedSteer!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
  })

  it('renders collapsible queued follow-up pill above composer with Steer, Edit (preserving draft), and Delete actions', async () => {
    const promoteQueuedFollowUp = vi.fn(async () => true)
    const removeQueuedFollowUp = vi.fn(async (index: number) => ({
      id: `queued-followup:${index + 1}`,
      role: 'user' as const,
      text: index === 0 ? 'first queued follow-up' : 'second queued follow-up',
      timestamp: 2000 + index
    }))

    act(() => {
      root.render(
        <SideChatPanel
          projectPath="/tmp/project-followup-pill"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({
            streaming: true,
            queuedFollowUp: [
              { id: 'queued-followup:1', role: 'user', text: 'first queued follow-up', timestamp: 2000 },
              { id: 'queued-followup:2', role: 'user', text: 'second queued follow-up', timestamp: 2001 }
            ],
            promoteQueuedFollowUp,
            removeQueuedFollowUp
          })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    const pill = container.querySelector<HTMLElement>('.sidechat-queue-pill')
    const box = container.querySelector<HTMLElement>('.sidechat-box')
    expect(pill).not.toBeNull()
    expect(box).not.toBeNull()
    expect(Boolean(pill!.compareDocumentPosition(box!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect(pill!.textContent).toContain('Queued Messages')
    expect(pill!.querySelector('.sidechat-queue-count')?.textContent).toBe('2')
    expect(pill!.textContent).toContain('Sends after agent finishes working')
    expect(pill!.querySelectorAll('.sidechat-queue-item')).toHaveLength(2)

    // Collapse & re-expand
    const headerToggle = pill!.querySelector<HTMLButtonElement>('.sidechat-queue-head')!
    expect(headerToggle.getAttribute('aria-expanded')).toBe('true')
    act(() => {
      headerToggle.click()
    })
    expect(headerToggle.getAttribute('aria-expanded')).toBe('false')
    expect(pill!.querySelectorAll('.sidechat-queue-item')).toHaveLength(0)
    act(() => {
      headerToggle.click()
    })
    expect(pill!.querySelectorAll('.sidechat-queue-item')).toHaveLength(2)

    // Steer now button on row 1
    const steerBtn = pill!.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Send as steering message"]'
    )[1]!
    await act(async () => {
      steerBtn.click()
      await Promise.resolve()
    })
    expect(promoteQueuedFollowUp).toHaveBeenCalledWith(1)

    // Delete button on row 1
    const deleteBtn = pill!.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Remove queued message"]'
    )[1]!
    await act(async () => {
      deleteBtn.click()
      await Promise.resolve()
    })
    expect(removeQueuedFollowUp).toHaveBeenCalledWith(1)

    // Edit button on row 0 while composer already has draft text -> preserves existing draft + appends with newline
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea.sidechat-input')!
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      setter.call(textarea, 'existing draft')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const editBtn = pill!.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Edit queued message"]'
    )[0]!
    await act(async () => {
      editBtn.click()
      await Promise.resolve()
    })
    expect(removeQueuedFollowUp).toHaveBeenCalledWith(0)
    expect(textarea.value).toBe('existing draft\nfirst queued follow-up')
  })

  it('reconciles middle delete and follow-up promotion cleanly when queue_update arrives BEFORE updateQueuedFollowUp resolves', async () => {
    const session = makeSession({ id: 'session-queue-race', status: 'working' })
    let emitEvent: ((ev: PiStreamEvent) => void) | null = null
    const sendMessage = vi.fn(async () => undefined)
    const updateQueuedFollowUp = vi.fn(
      async (sid: string, index: number, action: 'remove' | 'steer') => {
        if (action === 'remove' && index === 1) {
          // Real main-process ordering: queue_update arrives BEFORE IPC promise resolves!
          emitEvent?.({
            sessionId: sid,
            type: 'queue_update',
            steering: ['S1'],
            followUp: ['A', 'C']
          })
          return { removedText: 'B', steering: ['S1'], followUp: ['A', 'C'] }
        }
        // Promote index 0 ('A') from ['A', 'C'] while steering is ['S1']
        emitEvent?.({
          sessionId: sid,
          type: 'queue_update',
          steering: ['S1', 'A'],
          followUp: ['C']
        })
        return { removedText: 'A', steering: ['S1', 'A'], followUp: ['C'] }
      }
    )

    ;(window as unknown as { piframe?: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => makeReadyEnvironment()),
        listSessions: vi.fn(async () => [session]),
        getSessionMessages: vi.fn(async () => []),
        getPendingExtensionDialog: vi.fn(async () => null),
        getPendingChatBlockRequest: vi.fn(async () => null),
        listModels: vi.fn(async () => [
          {
            provider: 'openai',
            id: 'gpt-5',
            name: 'GPT-5',
            reasoning: true,
            input: ['text', 'image'],
            contextWindow: 200000,
            maxTokens: 8192,
            available: true
          }
        ]),
        listCommands: vi.fn(async () => []),
        getLiveState: vi.fn(async () => ({
          sessionId: session.id,
          sessionFile: session.sessionFile,
          model: null,
          thinkingLevel: 'medium' as const,
          availableThinkingLevels: ['medium' as const],
          isStreaming: true,
          isCompacting: false,
          steeringMode: 'one-at-a-time' as const,
          followUpMode: 'one-at-a-time' as const,
          autoCompactionEnabled: true,
          pendingMessageCount: 0,
          queuedSteering: [],
          queuedFollowUp: []
        })),
        claimSession: vi.fn(async () => ({ claimed: true, ownerWindowId: 1 })),
        setViewedSession: vi.fn(async () => undefined),
        sendMessage,
        updateQueuedFollowUp,
        onEvent: (cb: (ev: PiStreamEvent) => void) => {
          emitEvent = cb
          return () => {
            emitEvent = null
          }
        }
      }
    }

    let latestChat: PiChatState | null = null
    function Harness(): null {
      latestChat = usePiChat('/tmp/project-queue-race', true)
      return null
    }

    try {
      await act(async () => {
        root.render(<Harness />)
        await Promise.resolve()
        await new Promise((r) => setTimeout(r, 0))
      })

      await act(async () => {
        await latestChat!.send('S1', undefined, undefined, 'steer')
        await latestChat!.send('A', { text: 'quoted A', source: 'answer' }, undefined, 'followUp')
        await latestChat!.send('B', undefined, undefined, 'followUp')
        await latestChat!.send('C', { text: 'quoted C', source: 'answer' }, undefined, 'followUp')
      })

      // Delete middle item B (index 1) -> must keep A and C (NOT B and C!)
      await act(async () => {
        const removed = await latestChat!.removeQueuedFollowUp(1)
        expect(removed?.text).toBe('B')
      })
      expect(latestChat!.queuedSteering.map((m) => m.text)).toEqual(['S1'])
      expect(latestChat!.queuedFollowUp.map((m) => m.text)).toEqual(['A', 'C'])
      expect(latestChat!.queuedFollowUp[0]!.quote?.text).toBe('quoted A')
      expect(latestChat!.queuedFollowUp[1]!.quote?.text).toBe('quoted C')

      // Promote A (index 0) -> must produce steering=['S1', 'A'] (preserving A's quote) and followUp=['C'] (preserving C's quote)
      await act(async () => {
        const ok = await latestChat!.promoteQueuedFollowUp(0)
        expect(ok).toBe(true)
      })
      expect(latestChat!.queuedSteering.map((m) => m.text)).toEqual(['S1', 'A'])
      expect(latestChat!.queuedSteering[1]!.quote?.text).toBe('quoted A')
      expect(latestChat!.queuedFollowUp.map((m) => m.text)).toEqual(['C'])
      expect(latestChat!.queuedFollowUp[0]!.quote?.text).toBe('quoted C')
    } finally {
      await act(async () => {
        root.render(null)
        await Promise.resolve()
      })
      delete (window as unknown as { piframe?: unknown }).piframe
    }
  })

  it('ignores stale out-of-order getLiveState queue snapshots after newer queue_update events', async () => {
    const s1 = makeSession({ id: 'session-epoch-1', status: 'working' })
    let emitEvent: ((ev: PiStreamEvent) => void) | null = null
    let resolveSlowLiveState!: (state: unknown) => void

    ;(window as unknown as { piframe?: unknown }).piframe = {
      pi: {
        getEnvironment: vi.fn(async () => makeReadyEnvironment()),
        listSessions: vi.fn(async () => [s1]),
        getSessionMessages: vi.fn(async () => []),
        getPendingExtensionDialog: vi.fn(async () => null),
        getPendingChatBlockRequest: vi.fn(async () => null),
        listModels: vi.fn(async () => [
          {
            provider: 'openai',
            id: 'gpt-5',
            name: 'GPT-5',
            reasoning: true,
            input: ['text', 'image'],
            contextWindow: 200000,
            maxTokens: 8192,
            available: true
          }
        ]),
        listCommands: vi.fn(async () => []),
        getLiveState: vi.fn(
          () =>
            new Promise((resolve) => {
              resolveSlowLiveState = resolve
            })
        ),
        claimSession: vi.fn(async () => ({ claimed: true, ownerWindowId: 1 })),
        setViewedSession: vi.fn(async () => undefined),
        onEvent: (cb: (ev: PiStreamEvent) => void) => {
          emitEvent = cb
          return () => {
            emitEvent = null
          }
        }
      }
    }

    let latestChat: PiChatState | null = null
    function Harness(): null {
      latestChat = usePiChat('/tmp/project-queue-epoch', true)
      return null
    }

    try {
      await act(async () => {
        root.render(<Harness />)
        await Promise.resolve()
        await new Promise((r) => setTimeout(r, 0))
      })

      // Newer queue_update arrives BEFORE slow getLiveState resolves
      await act(async () => {
        emitEvent!({
          sessionId: s1.id,
          type: 'queue_update',
          steering: ['fresh steer'],
          followUp: ['fresh followUp']
        })
      })
      expect(latestChat!.queuedSteering.map((m) => m.text)).toEqual(['fresh steer'])
      expect(latestChat!.queuedFollowUp.map((m) => m.text)).toEqual(['fresh followUp'])

      // Stale getLiveState resolves with empty queues -> MUST NOT overwrite newer queue_update
      await act(async () => {
        resolveSlowLiveState({
          sessionId: s1.id,
          sessionFile: s1.sessionFile,
          model: null,
          thinkingLevel: 'medium',
          availableThinkingLevels: ['medium'],
          isStreaming: true,
          isCompacting: false,
          steeringMode: 'one-at-a-time',
          followUpMode: 'one-at-a-time',
          autoCompactionEnabled: true,
          pendingMessageCount: 0,
          queuedSteering: [],
          queuedFollowUp: []
        })
        await Promise.resolve()
      })

      expect(latestChat!.queuedSteering.map((m) => m.text)).toEqual(['fresh steer'])
      expect(latestChat!.queuedFollowUp.map((m) => m.text)).toEqual(['fresh followUp'])
    } finally {
      await act(async () => {
        root.render(null)
        await Promise.resolve()
      })
      delete (window as unknown as { piframe?: unknown }).piframe
    }
  })

  it('restores quote and pins draft to originating session when editing a queued follow-up', async () => {
    const onAskAbout = vi.fn()
    let resolveRemove!: (item: PiChatMessage | null) => void
    const removeQueuedFollowUp = vi.fn(
      () =>
        new Promise<PiChatMessage | null>((resolve) => {
          resolveRemove = resolve
        })
    )
    const s1 = makeSession({ id: 'sess-edit-1' })
    const s2 = makeSession({ id: 'sess-edit-2' })

    const renderSession = (activeSession: PiSessionSummary): void => {
      act(() => {
        root.render(
          <SideChatPanel
            projectPath="/tmp/project-edit-pin"
            visible={true}
            width={380}
            textScale={1}
            chat={makeChatState({
              sessions: [s1, s2],
              activeId: activeSession.id,
              activeSession,
              streaming: true,
              queuedFollowUp:
                activeSession.id === s1.id
                  ? [
                      {
                        id: 'qf-1',
                        role: 'user',
                        text: 'edited text',
                        quote: { text: 'important quote', source: 'answer' },
                        timestamp: 1000
                      }
                    ]
                  : [],
              removeQueuedFollowUp
            })}
            quote={null}
            onQuoteClear={() => undefined}
            onAskAbout={onAskAbout}
            onWidthChange={() => undefined}
            onOpenSettings={() => undefined}
          />
        )
      })
    }

    renderSession(s1)
    const editBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Edit queued message"]'
    )!
    act(() => {
      editBtn.click()
    })

    // User switches to session 2 while IPC is in flight
    renderSession(s2)

    await act(async () => {
      resolveRemove({
        id: 'qf-1',
        role: 'user',
        text: 'edited text',
        quote: { text: 'important quote', source: 'answer' },
        timestamp: 1000
      })
      await Promise.resolve()
    })

    // Session 2's composer MUST NOT receive session 1's edited follow-up text!
    const textareaS2 = container.querySelector<HTMLTextAreaElement>('textarea.sidechat-input')!
    expect(textareaS2.value).toBe('')
    // Switching back to session 1 shows the restored draft text
    renderSession(s1)
    const textareaS1 = container.querySelector<HTMLTextAreaElement>('textarea.sidechat-input')!
    expect(textareaS1.value).toBe('edited text')
  })
})
