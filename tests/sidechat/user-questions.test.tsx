// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PendingUserQuestions,
  PiChatMessage,
  PiSessionSummary,
  PiStreamEvent,
  UserQuestionBatch,
  UserQuestionProgress
} from '../../src/shared/types'
import SideChatPanel from '../../src/renderer/sidechat/SideChatPanel'
import UserQuestions from '../../src/renderer/sidechat/UserQuestions'
import { usePiChat, type PiChatState } from '../../src/renderer/sidechat/usePiChat'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

const batch: UserQuestionBatch = {
  id: 'batch-1',
  questions: [
    {
      id: 'q1',
      prompt: 'Choose your format',
      kind: 'single',
      options: [
        { id: 'bullets', label: 'Bullet points' },
        { id: 'prose', label: 'Short essay' }
      ]
    },
    {
      id: 'q2',
      prompt: 'What should be included?',
      kind: 'multiple',
      options: [
        { id: 'examples', label: 'Examples' },
        { id: 'summary', label: 'Summary' }
      ]
    },
    {
      id: 'q3',
      prompt: 'Any additional notes?',
      kind: 'text'
    }
  ]
}

function makeSession(overrides: Partial<PiSessionSummary> = {}): PiSessionSummary {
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
    status: 'idle',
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

describe('UserQuestions wizard and history UI', () => {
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

  it('walks through single, multiple, and text questions with back, skip, custom answer, and submit', async () => {
    let serverProgress: UserQuestionProgress = { revision: 0, answers: [] }
    const advance = vi.fn(async (step) => {
      const nextAnswers = [...serverProgress.answers]
      const idx = batch.questions.findIndex((q) => q.id === step.answer.id)
      nextAnswers[idx] = step.answer
      serverProgress = { revision: step.revision + 1, answers: nextAnswers }
      return serverProgress
    })
    const submit = vi.fn(async () => true)

    act(() => {
      root.render(
        <UserQuestions
          batch={batch}
          pending={true}
          disabled={false}
          progress={serverProgress}
          advance={advance}
          submit={submit}
        />
      )
    })

    // Q1: single choice — numbered options + custom input, Next disabled initially.
    expect(container.querySelector('.ask-question-position')?.textContent).toBe('Question 1 of 3')
    expect(container.querySelector('.ask-question-hint')?.textContent).toBe('Choose one.')
    const singleButtons = container.querySelectorAll<HTMLButtonElement>('button.ask-question-option')
    expect(singleButtons).toHaveLength(2)
    expect(singleButtons[0]?.textContent).toContain('1.')
    expect(singleButtons[0]?.textContent).toContain('Bullet points')
    expect(container.querySelector('.ask-custom-option .ask-option-number')?.textContent).toBe('3.')
    expect(container.querySelector<HTMLButtonElement>('.ask-question-actions .primary')?.disabled).toBe(true)

    // Clicking a single-choice option advances immediately to Q2.
    await act(async () => {
      singleButtons[0]!.click()
    })
    expect(advance).toHaveBeenCalledWith({
      batchId: 'batch-1',
      revision: 0,
      answer: { id: 'q1', selected: ['bullets'] }
    })
    expect(container.querySelector('.ask-question-position')?.textContent).toBe('Question 2 of 3')
    expect(container.querySelector('.ask-question-hint')?.textContent).toBe('Choose any that apply.')
    expect(container.querySelector('.ask-question-back')).not.toBeNull()

    // Q2: multiple choice — check one option and type custom text, then click Next.
    const checkboxes = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    expect(checkboxes).toHaveLength(2)
    act(() => {
      checkboxes[0]!.click()
    })
    const customInput = container.querySelector<HTMLInputElement>('input.ask-custom-input')!
    act(() => {
      setInputValue(customInput, 'Code snippets')
    })
    const nextBtn = container.querySelector<HTMLButtonElement>('.ask-question-actions .primary')!
    expect(nextBtn.disabled).toBe(false)
    await act(async () => {
      nextBtn.click()
    })
    expect(advance).toHaveBeenLastCalledWith({
      batchId: 'batch-1',
      revision: 1,
      answer: { id: 'q2', selected: ['examples'], text: 'Code snippets' }
    })

    // Q3: free text — label is "Send answers", back button works, then submit.
    expect(container.querySelector('.ask-question-position')?.textContent).toBe('Question 3 of 3')
    const sendBtn = container.querySelector<HTMLButtonElement>('.ask-question-actions .primary')!
    expect(sendBtn.textContent).toBe('Send answers')
    expect(sendBtn.disabled).toBe(true)

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!
    act(() => {
      setInputValue(textarea, 'Keep under 200 words')
    })
    expect(sendBtn.disabled).toBe(false)

    await act(async () => {
      sendBtn.click()
    })
    expect(submit).toHaveBeenCalledWith(
      {
        batchId: 'batch-1',
        answers: [
          { id: 'q1', selected: ['bullets'] },
          { id: 'q2', selected: ['examples'], text: 'Code snippets' },
          { id: 'q3', text: 'Keep under 200 words' }
        ]
      },
      2
    )
  })

  it('renders collapsed saved history and navigates between saved questions', () => {
    act(() => {
      root.render(
        <UserQuestions
          batch={batch}
          pending={false}
          disabled={false}
          saved={{
            batchId: 'batch-1',
            answers: [
              { id: 'q1', selected: ['prose'] },
              { id: 'q2', skipped: true },
              { id: 'q3', text: 'No jargon' }
            ]
          }}
        />
      )
    })

    const details = container.querySelector<HTMLDivElement>('.ask-question-history')
    expect(details).not.toBeNull()
    expect(details?.querySelector('summary')).toBeNull()
    const toggle = details!.querySelector<HTMLButtonElement>('.ask-question-history-toggle')!
    const panel = details!.querySelector<HTMLDivElement>('.ask-question-history-panel')!
    expect(toggle.textContent).toContain('Questions')
    expect(toggle.textContent).toContain('3')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(panel.getAttribute('aria-hidden')).toBe('true')
    expect(panel.hasAttribute('inert')).toBe(true)

    act(() => {
      toggle.click()
    })
    expect(details?.classList.contains('expanded')).toBe(true)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.getAttribute('aria-controls')).toBe(panel.id)
    expect(panel.getAttribute('aria-hidden')).toBe('false')
    expect(panel.hasAttribute('inert')).toBe(false)
    expect(details?.querySelector('.ask-saved-answer')?.textContent).toBe('Short essay')

    const nextBtn = details!.querySelector<HTMLButtonElement>('.ask-question-actions button:last-child')!
    act(() => {
      nextBtn.click()
    })
    expect(details?.querySelector('.ask-question-position')?.textContent).toBe('Question 2 of 3')
    expect(details?.querySelector('.ask-saved-answer')?.textContent).toBe('Skipped')

    act(() => {
      nextBtn.click()
    })
    expect(details?.querySelector('.ask-question-position')?.textContent).toBe('Question 3 of 3')
    expect(details?.querySelector('.ask-saved-answer')?.textContent).toBe('No jargon')

    act(() => {
      toggle.click()
    })
    expect(details?.classList.contains('expanded')).toBe(false)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })

  it('integrates pending and saved questions in SideChatPanel and lets normal messages supersede pending questions', async () => {
    const send = vi.fn(async () => true)
    const pending: PendingUserQuestions = {
      batch,
      progress: { revision: 0, answers: [] }
    }
    const messages: PiChatMessage[] = [
      { id: 'u1', role: 'user', text: 'Draft notes', timestamp: 1000 },
      {
        id: 'a-saved',
        role: 'assistant',
        text: '',
        questions: [
          {
            batch: { id: 'old-batch', questions: [batch.questions[0]!] },
            saved: { batchId: 'old-batch', answers: [{ id: 'q1', selected: ['bullets'] }] }
          }
        ],
        timestamp: 1010
      }
    ]

    act(() => {
      root.render(
        <SideChatPanel
          vaultPath="/tmp/vault"
          visible={true}
          width={380}
          textScale={1}
          chat={makeChatState({
            messages,
            pendingQuestions: pending,
            busy: new Set(['session-1']),
            streaming: true,
            streamingText: '',
            liveTools: [
              {
                toolCallId: 'batch-1',
                toolName: 'ask_questions',
                status: 'running',
                startedAt: 1020
              }
            ],
            send
          })}
          quote={null}
          onQuoteClear={() => undefined}
          onAskAbout={() => undefined}
          onWidthChange={() => undefined}
          onOpenSettings={() => undefined}
        />
      )
    })

    // Persisted history card renders even when assistant message text is empty.
    expect(container.querySelector('.ask-question-history')).not.toBeNull()
    // Pending wizard renders cleanly without raw ask_questions tool card or typing dots.
    expect(container.querySelector('section.ask-questions')).not.toBeNull()
    expect(container.querySelector('.project-tool-card')).toBeNull()
    expect(container.querySelector('.chat-typing')).toBeNull()
    // Empty draft while pending shows Cancel questions stop button.
    expect(container.querySelector('.sidechat-send.stop')?.getAttribute('aria-label')).toBe(
      'Cancel questions'
    )

    // Typing a normal chat message switches to Send and supersedes pending questions.
    const composer = container.querySelector<HTMLTextAreaElement>('textarea.sidechat-input')!
    act(() => {
      setInputValue(composer, 'Skip the form and use bullet points.')
    })
    const sendButton = container.querySelector<HTMLButtonElement>('button.sidechat-send:not(.stop)')
    expect(sendButton).not.toBeNull()
    expect(sendButton?.disabled).toBe(false)

    await act(async () => {
      sendButton!.click()
    })
    expect(send).toHaveBeenCalledWith('Skip the form and use bullet points.', undefined)
  })

  it('tracks questions_pending, questions_answered, and superseding send in usePiChat', async () => {
    const session = makeSession({ id: 's-live' })
    let listener: ((event: PiStreamEvent) => void) | null = null
    const advanceQuestionMock = vi.fn(async (_sessionId, step) => ({
      revision: step.revision + 1,
      answers: [step.answer]
    }))
    const submitQuestionsMock = vi.fn(async () => true)
    const sendMessageMock = vi.fn(async () => undefined)
    const getPendingQuestionsMock = vi.fn(async () => null)

    vi.stubGlobal('piframe', {
      pi: {
        listSessions: vi.fn(async () => [session]),
        createSession: vi.fn(async () => session),
        getSessionMessages: vi.fn(async () => []),
        deleteSession: vi.fn(async () => undefined),
        renameSession: vi.fn(async () => session),
        searchSessions: vi.fn(async () => []),
        setViewedSession: vi.fn(async () => undefined),
        sendMessage: sendMessageMock,
        abort: vi.fn(async () => undefined),
        getPendingQuestions: getPendingQuestionsMock,
        advanceQuestion: advanceQuestionMock,
        submitQuestions: submitQuestionsMock,
        listProviders: vi.fn(async () => []),
        listModels: vi.fn(async () => []),
        setModel: vi.fn(async () => session),
        setThinkingLevel: vi.fn(async () => session),
        onEvent: vi.fn((cb: (event: PiStreamEvent) => void) => {
          listener = cb
          return () => {
            listener = null
          }
        })
      },
      voice: {
        listProviders: vi.fn(async () => [])
      }
    })

    const latestChat: { current: PiChatState | null } = { current: null }
    function Harness() {
      latestChat.current = usePiChat('/tmp/vault-q', null, null, 'medium', true)
      return null
    }

    await act(async () => {
      root.render(<Harness />)
    })
    expect(latestChat.current?.activeId).toBe('s-live')
    expect(getPendingQuestionsMock).toHaveBeenCalledWith('s-live')

    const pending: PendingUserQuestions = {
      batch,
      progress: { revision: 0, answers: [] }
    }
    act(() => {
      listener?.({ sessionId: 's-live', type: 'agent_start' })
      listener?.({
        sessionId: 's-live',
        type: 'message_end',
        message: {
          id: 'msg-a1',
          role: 'assistant',
          text: '',
          toolCalls: [
            {
              toolCallId: 'batch-1',
              toolName: 'ask_questions',
              status: 'running',
              startedAt: 1000
            }
          ],
          timestamp: 1000
        }
      })
      listener?.({ sessionId: 's-live', type: 'questions_pending', pending })
    })

    expect(latestChat.current?.pendingQuestions).toEqual(pending)

    // Superseding via normal chat send is allowed while questions are pending.
    let sentOk = false
    await act(async () => {
      sentOk = await latestChat.current!.send('Just pick defaults for me.')
    })
    expect(sentOk).toBe(true)
    expect(sendMessageMock).toHaveBeenCalledWith('s-live', 'Just pick defaults for me.', undefined)

    // Receiving questions_pending(null) + questions_answered attaches the history record onto msg-a1.
    const saved = { batchId: 'batch-1', skip: true, answers: [] }
    act(() => {
      listener?.({ sessionId: 's-live', type: 'questions_pending', pending: null })
      listener?.({
        sessionId: 's-live',
        type: 'questions_answered',
        toolCallId: 'batch-1',
        record: { batch, saved }
      })
    })
    expect(latestChat.current?.pendingQuestions).toBeNull()
    const assistantMsg = latestChat.current?.messages.find((m) => m.id === 'msg-a1')
    expect(assistantMsg?.questions).toEqual([{ batch, saved }])
  })
})
