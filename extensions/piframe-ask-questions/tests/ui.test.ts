// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAskQuestionsToolDefinition } from '../index'
import mount from '../src/questions'
import type { AskQuestionsToolDetails, ChatBlockContext } from '../src/types'

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function makePendingContext(
  payload: unknown,
  overrides: Partial<ChatBlockContext> = {}
): {
  ctx: ChatBlockContext
  respond: ReturnType<typeof vi.fn<(value: unknown) => Promise<boolean>>>
  cancel: ReturnType<typeof vi.fn<() => Promise<boolean>>>
} {
  const respond = vi.fn(async (_value: unknown) => true)
  const cancel = vi.fn(async () => true)
  const ctx: ChatBlockContext = {
    kind: 'chatBlock',
    extensionId: 'piframe-ask-questions',
    mode: 'pending',
    sessionId: 'session-1',
    toolCallId: 'tc-1',
    request: {
      requestId: 'req-1',
      sessionId: 'session-1',
      requestType: 'ask_questions.prompt',
      toolCallId: 'tc-1',
      payload
    },
    respond,
    cancel,
    ...overrides
  }
  return { ctx, respond, cancel }
}

describe('piframe-ask-questions UI — pending interactive card', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    container.remove()
  })

  it('supports single-select options with descriptions, custom Other switching, validation, and submit', async () => {
    const { ctx, respond } = makePendingContext({
      title: 'Framework choice',
      description: 'Pick one for the new module.',
      questions: [
        {
          id: 'fw',
          header: 'UI',
          question: 'Which framework?',
          options: [
            { label: 'React', description: 'Component tree with hooks' },
            { label: 'Svelte', description: 'Compiled reactivity' }
          ],
          multiSelect: false,
          allowCustom: true,
          required: true
        }
      ]
    })

    const cleanup = mount(container, ctx)

    expect(document.getElementById('piframe-ask-questions-styles')).not.toBeNull()
    expect(container.querySelector('.paq-title')?.textContent).toBe('Framework choice')
    expect(container.querySelector('.paq-description')?.textContent).toBe(
      'Pick one for the new module.'
    )
    expect(container.textContent).toContain('Component tree with hooks')

    const submitBtn = container.querySelector<HTMLButtonElement>('.paq-btn-primary')!

    // Submitting without answering shows validation error and does not call respond
    submitBtn.click()
    await flushMicrotasks()
    expect(respond).not.toHaveBeenCalled()
    expect(container.querySelector('.paq-question')?.classList.contains('paq-invalid')).toBe(true)
    expect(container.querySelector('.paq-field-error')?.textContent).toContain(
      'Please select an option'
    )

    // Selecting a preset option clears validation error
    const reactBtn = container.querySelector<HTMLButtonElement>('[data-option-label="React"]')!
    const svelteBtn = container.querySelector<HTMLButtonElement>('[data-option-label="Svelte"]')!
    reactBtn.click()
    expect(reactBtn.dataset.selected).toBe('true')
    expect(svelteBtn.dataset.selected).toBe('false')
    expect(container.querySelector('.paq-question')?.classList.contains('paq-invalid')).toBe(false)

    // Typing in "Other" deselects preset option in single-select
    const customInput = container.querySelector<HTMLInputElement>('.paq-custom-input')!
    customInput.focus()
    customInput.value = 'SolidJS'
    customInput.dispatchEvent(new Event('input', { bubbles: true }))
    expect(reactBtn.dataset.selected).toBe('false')
    expect(container.querySelector<HTMLElement>('.paq-other-row')?.dataset.selected).toBe('true')

    // Clicking Svelte switches back from custom Other to preset option
    svelteBtn.click()
    expect(svelteBtn.dataset.selected).toBe('true')
    expect(container.querySelector<HTMLElement>('.paq-other-row')?.dataset.selected).toBe('false')

    // Submit sends clean answer payload (without stale customText)
    submitBtn.click()
    await flushMicrotasks()

    expect(respond).toHaveBeenCalledTimes(1)
    expect(respond).toHaveBeenCalledWith({
      answers: {
        fw: { selected: ['Svelte'] }
      }
    })
    expect(submitBtn.disabled).toBe(true)
    expect(submitBtn.textContent).toBe('Submitting…')

    cleanup()
    expect(container.querySelector('.paq-card')).toBeNull()
  })

  it('supports multi-select checkboxes combined with custom Other, pure free-text, optional questions, and live progress', async () => {
    const { ctx, respond } = makePendingContext({
      title: 'Project options',
      questions: [
        {
          id: 'tools',
          header: 'Tooling',
          question: 'Select tools to include',
          options: [{ label: 'TypeScript' }, { label: 'Vitest' }, { label: 'ESLint' }],
          multiSelect: true,
          allowCustom: true,
          required: true
        },
        {
          id: 'goal',
          question: 'Describe your primary goal',
          options: [],
          multiSelect: false,
          allowCustom: true,
          placeholder: 'Explain briefly…',
          required: true
        },
        {
          id: 'extra',
          question: 'Any optional notes?',
          options: [],
          multiSelect: false,
          allowCustom: true,
          required: false
        }
      ]
    })

    const cleanup = mount(container, ctx)

    const progress = container.querySelector('.paq-progress-pill')!
    expect(progress.textContent).toBe('0 / 3 answered')

    // Select 2 checkboxes + custom text on Q1
    const tsBtn = container.querySelector<HTMLButtonElement>('[data-option-label="TypeScript"]')!
    const vitestBtn = container.querySelector<HTMLButtonElement>('[data-option-label="Vitest"]')!
    tsBtn.click()
    vitestBtn.click()
    expect(tsBtn.getAttribute('aria-checked')).toBe('true')
    expect(vitestBtn.getAttribute('aria-checked')).toBe('true')

    const customInput = container.querySelector<HTMLInputElement>('.paq-custom-input')!
    customInput.value = 'Prettier'
    customInput.dispatchEvent(new Event('input', { bubbles: true }))
    expect(progress.textContent).toBe('1 / 3 answered')

    // Fill pure free-text Q2 (leave optional Q3 blank)
    const textareas = container.querySelectorAll<HTMLTextAreaElement>('.paq-textarea')
    expect(textareas).toHaveLength(2)
    textareas[0]!.value = 'Fast local-first editor'
    textareas[0]!.dispatchEvent(new Event('input', { bubbles: true }))
    expect(progress.textContent).toBe('2 / 3 answered')

    // Submit via Cmd+Enter keyboard shortcut
    const card = container.querySelector<HTMLElement>('.paq-card')!
    card.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true })
    )
    await flushMicrotasks()

    expect(respond).toHaveBeenCalledTimes(1)
    expect(respond).toHaveBeenCalledWith({
      answers: {
        tools: { selected: ['TypeScript', 'Vitest'], customText: 'Prettier' },
        goal: { selected: [], customText: 'Fast local-first editor' },
        extra: { selected: [] }
      }
    })

    cleanup()
  })

  it('supports Skip button, Escape key cancellation, and recovers UI if respond fails', async () => {
    // 1. Escape key triggers cancel
    const { ctx: escCtx, cancel: escCancel } = makePendingContext({
      questions: [{ id: 'q1', question: 'Continue?', options: [{ label: 'Yes' }, { label: 'No' }] }]
    })
    const cleanupEsc = mount(container, escCtx)
    container
      .querySelector<HTMLElement>('.paq-card')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushMicrotasks()
    expect(escCancel).toHaveBeenCalledTimes(1)
    cleanupEsc()

    // 2. Skip button triggers cancel
    const { ctx: skipCtx, cancel: skipCancel } = makePendingContext({
      questions: [{ id: 'q1', question: 'Pick?', options: [{ label: 'A' }] }]
    })
    const cleanupSkip = mount(container, skipCtx)
    container.querySelector<HTMLButtonElement>('.paq-btn-secondary')!.click()
    await flushMicrotasks()
    expect(skipCancel).toHaveBeenCalledTimes(1)
    cleanupSkip()

    // 3. Respond failure re-enables form and shows banner error
    const failRespond = vi.fn(async () => false)
    const { ctx: failCtx } = makePendingContext(
      {
        questions: [{ id: 'q1', question: 'Pick?', options: [{ label: 'A' }] }]
      },
      { respond: failRespond }
    )
    const cleanupFail = mount(container, failCtx)
    container.querySelector<HTMLButtonElement>('[data-option-label="A"]')!.click()
    const submitBtn = container.querySelector<HTMLButtonElement>('.paq-btn-primary')!
    submitBtn.click()
    await flushMicrotasks()

    expect(failRespond).toHaveBeenCalledTimes(1)
    expect(submitBtn.disabled).toBe(false)
    expect(submitBtn.textContent).toBe('Submit')
    expect(container.querySelector<HTMLElement>('.paq-banner-error')?.hidden).toBe(false)
    cleanupFail()
  })

  it('completes an end-to-end tool -> pending UI -> tool summary round-trip', async () => {
    const tool = createAskQuestionsToolDefinition()
    let pendingCleanup: (() => void) | undefined

    const toolResult = await tool.execute(
      'tc-e2e',
      {
        title: 'Release preferences',
        questions: [
          {
            id: 'channel',
            header: 'Channel',
            question: 'Which release channel?',
            options: ['Stable', 'Beta'],
            allowCustom: false
          },
          {
            id: 'changelog',
            question: 'Release summary note?'
          }
        ]
      },
      undefined,
      undefined,
      {
        hasUI: true,
        ui: {
          piframe: {
            requestChatBlock: async ({ payload }) => {
              return new Promise((resolve) => {
                const { ctx } = makePendingContext(payload, {
                  respond: async (value) => {
                    resolve({ value: value as never })
                    return true
                  },
                  cancel: async () => {
                    resolve({ cancelled: true })
                    return true
                  }
                })
                pendingCleanup = mount(container, ctx)

                // User selects Beta and types note, then clicks Submit
                container.querySelector<HTMLButtonElement>('[data-option-label="Beta"]')!.click()
                const textarea = container.querySelector<HTMLTextAreaElement>('.paq-textarea')!
                textarea.value = 'Initial v0.1.0 release'
                textarea.dispatchEvent(new Event('input', { bubbles: true }))
                container.querySelector<HTMLButtonElement>('.paq-btn-primary')!.click()
              })
            }
          }
        }
      }
    )

    pendingCleanup?.()

    expect(toolResult.details.cancelled).toBe(false)
    expect(toolResult.details.answers[0]!.selected).toEqual(['Beta'])
    expect(toolResult.details.answers[1]!.customText).toBe('Initial v0.1.0 release')

    // Now render the persisted read-only summary card in mode: 'tool'
    const summaryCleanup = mount(container, {
      kind: 'chatBlock',
      extensionId: 'piframe-ask-questions',
      mode: 'tool',
      sessionId: 'session-1',
      toolCallId: 'tc-e2e',
      toolName: 'ask_questions',
      status: 'done',
      details: toolResult.details
    })

    expect(container.querySelector('.paq-card')?.classList.contains('paq-answered')).toBe(true)
    expect(container.textContent).toContain('Release preferences')
    expect(container.textContent).toContain('2/2 answered')
    expect(container.textContent).toContain('Channel')
    expect(container.textContent).toContain('Beta')
    expect(container.textContent).toContain('Initial v0.1.0 release')
    summaryCleanup()
  })
})

describe('piframe-ask-questions UI — read-only tool summary modes', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    container.remove()
  })

  it('renders a subtle waiting indicator when status is running without duplicating interactive inputs', () => {
    const cleanup = mount(container, {
      kind: 'chatBlock',
      extensionId: 'piframe-ask-questions',
      mode: 'tool',
      sessionId: 's1',
      toolName: 'ask_questions',
      status: 'running',
      args: {
        title: 'Quick check',
        questions: [{ question: 'Proceed?' }, { question: 'Target?' }]
      }
    })

    expect(container.querySelector('.paq-running')).not.toBeNull()
    expect(container.textContent).toContain('Waiting for your response — Quick check…')
    expect(container.textContent).toContain('2 questions')
    expect(container.querySelectorAll('button, input, textarea')).toHaveLength(0)
    cleanup()
  })

  it('renders cancelled and unavailable summary badges cleanly', () => {
    const details: AskQuestionsToolDetails = {
      title: 'Clarifications',
      questions: [
        {
          id: 'q1',
          question: 'Pick color?',
          options: [{ label: 'Red' }],
          multiSelect: false,
          allowCustom: true,
          required: true
        }
      ],
      answers: [],
      cancelled: true
    }

    const cleanup1 = mount(container, {
      kind: 'chatBlock',
      extensionId: 'piframe-ask-questions',
      mode: 'tool',
      sessionId: 's1',
      status: 'done',
      details
    })
    expect(container.querySelector('.paq-cancelled')).not.toBeNull()
    expect(container.textContent).toContain('Skipped / cancelled')
    expect(container.textContent).toContain('Pick color?')
    cleanup1()

    const cleanup2 = mount(container, {
      kind: 'chatBlock',
      extensionId: 'piframe-ask-questions',
      mode: 'tool',
      sessionId: 's1',
      status: 'done',
      details: { ...details, unavailableReason: 'headless session' }
    })
    expect(container.textContent).toContain('Interactive prompt unavailable (headless session)')
    cleanup2()
  })

  it('renders muted error and blocked status cards cleanly', () => {
    const cleanupErr = mount(container, {
      kind: 'chatBlock',
      extensionId: 'piframe-ask-questions',
      mode: 'tool',
      sessionId: 's1',
      status: 'error',
      args: { title: 'Config' }
    })
    expect(container.querySelector('.paq-error')).not.toBeNull()
    expect(container.textContent).toContain('Error')
    cleanupErr()

    const cleanupBlocked = mount(container, {
      kind: 'chatBlock',
      extensionId: 'piframe-ask-questions',
      mode: 'tool',
      sessionId: 's1',
      status: 'blocked'
    })
    expect(container.textContent).toContain('Blocked')
    cleanupBlocked()
  })

  it('ref-counts injected styles across concurrent mounts and cleans up when last instance unmounts', () => {
    const c1 = document.createElement('div')
    const c2 = document.createElement('div')
    container.append(c1, c2)

    const cleanup1 = mount(c1, {
      kind: 'chatBlock',
      extensionId: 'piframe-ask-questions',
      mode: 'tool',
      sessionId: 's1',
      status: 'running'
    })
    const cleanup2 = mount(c2, {
      kind: 'chatBlock',
      extensionId: 'piframe-ask-questions',
      mode: 'tool',
      sessionId: 's1',
      status: 'blocked'
    })

    expect(document.querySelectorAll('#piframe-ask-questions-styles')).toHaveLength(1)
    cleanup1()
    expect(document.getElementById('piframe-ask-questions-styles')).not.toBeNull()
    cleanup2()
    expect(document.getElementById('piframe-ask-questions-styles')).toBeNull()
  })
})
