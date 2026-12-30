// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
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

describe('piframe-ask-questions UI — one-at-a-time QuestionWizard', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    container.remove()
  })

  it('shows only one question at a time, auto-advances on single choice, and submits on the last step', async () => {
    const { ctx, respond } = makePendingContext({
      questions: [
        {
          id: 'drink',
          question: 'What would you like to drink?',
          options: [{ label: 'Coffee' }, { label: 'Tea' }, { label: 'Water' }],
          multiSelect: false,
          allowCustom: true,
          required: true
        },
        {
          id: 'activities',
          question: 'Which weekend activities sound fun?',
          options: [{ label: 'Hiking' }, { label: 'Reading' }, { label: 'Cooking' }],
          multiSelect: true,
          allowCustom: true,
          required: true
        },
        {
          id: 'robot',
          question: 'What would you name a tiny robot?',
          options: [],
          multiSelect: false,
          allowCustom: true,
          required: false
        }
      ]
    })

    const cleanup = mount(container, ctx)

    expect(document.getElementById('piframe-ask-questions-styles')).not.toBeNull()

    // Step 1 of 3: ONLY Q1 is rendered (Q2 & Q3 are not shown at the same time)
    expect(container.querySelector('.ask-question-position')?.textContent).toBe('Question 1 of 3')
    expect(container.querySelector('.ask-question-prompt')?.textContent).toBe(
      'What would you like to drink?'
    )
    expect(container.querySelector('.ask-question-hint')?.textContent).toBe('Choose one.')
    expect(container.textContent).not.toContain('Which weekend activities sound fun?')
    expect(container.textContent).not.toContain('What would you name a tiny robot?')
    expect(container.querySelector('.ask-question-back')).toBeNull()

    // Numbered single-choice buttons + numbered "Your own answer…" row
    const numberedOptions = container.querySelectorAll('button.ask-question-option')
    expect(numberedOptions).toHaveLength(3)
    expect(numberedOptions[0]!.querySelector('.ask-option-number')?.textContent).toBe('1.')
    expect(container.querySelector('.ask-custom-option .ask-option-number')?.textContent).toBe('4.')

    // Next button disabled until answered
    const nextBtn1 = container.querySelector<HTMLButtonElement>('.ask-question-actions .pf-btn--primary')!
    expect(nextBtn1.disabled).toBe(true)
    expect(nextBtn1.textContent).toContain('Next')

    // Clicking a single-choice option picks it and immediately advances to Question 2 of 3
    const teaBtn = container.querySelector<HTMLButtonElement>('[data-option-label="Tea"]')!
    teaBtn.click()
    await flushMicrotasks()

    expect(respond).not.toHaveBeenCalled()
    expect(container.querySelector('.ask-question-position')?.textContent).toBe('Question 2 of 3')
    expect(container.querySelector('.ask-question-prompt')?.textContent).toBe(
      'Which weekend activities sound fun?'
    )
    expect(container.querySelector('.ask-question-hint')?.textContent).toBe(
      'Choose any that apply.'
    )
    expect(container.querySelector('.ask-question-back')).not.toBeNull()

    // Select two checkboxes + custom answer on Q2
    const checkboxes = container.querySelectorAll<HTMLInputElement>(
      '.ask-question-option input[type="checkbox"]'
    )
    expect(checkboxes).toHaveLength(3)
    checkboxes[0]!.click()
    checkboxes[1]!.click()
    const customInput2 = container.querySelector<HTMLInputElement>('.ask-custom-input')!
    customInput2.value = 'Cycling'
    customInput2.dispatchEvent(new Event('input', { bubbles: true }))

    const nextBtn2 = container.querySelector<HTMLButtonElement>('.ask-question-actions .pf-btn--primary')!
    expect(nextBtn2.disabled).toBe(false)
    nextBtn2.click()
    await flushMicrotasks()

    // Step 3 of 3: free-text textarea + "Send answers" primary button
    expect(container.querySelector('.ask-question-position')?.textContent).toBe('Question 3 of 3')
    expect(container.querySelector('.ask-question-prompt')?.textContent).toBe(
      'What would you name a tiny robot?'
    )
    expect(container.querySelector('.ask-question-hint')).toBeNull()

    const sendBtn = container.querySelector<HTMLButtonElement>('.ask-question-actions .pf-btn--primary')!
    expect(sendBtn.textContent).toBe('Send answers')
    expect(sendBtn.disabled).toBe(true)

    // Back button navigates back to Q2 and preserves prior selections
    container.querySelector<HTMLButtonElement>('.ask-question-back')!.click()
    await flushMicrotasks()
    expect(container.querySelector('.ask-question-position')?.textContent).toBe('Question 2 of 3')
    expect(container.querySelector<HTMLInputElement>('.ask-custom-input')?.value).toBe('Cycling')

    // Go forward again to Q3 and type answer
    container.querySelector<HTMLButtonElement>('.ask-question-actions .pf-btn--primary')!.click()
    await flushMicrotasks()

    const textarea = container.querySelector<HTMLTextAreaElement>('.ask-questions textarea')!
    textarea.value = 'Pip'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))

    const finalSendBtn = container.querySelector<HTMLButtonElement>(
      '.ask-question-actions .pf-btn--primary'
    )!
    expect(finalSendBtn.disabled).toBe(false)
    finalSendBtn.click()
    await flushMicrotasks()

    expect(respond).toHaveBeenCalledTimes(1)
    expect(respond).toHaveBeenCalledWith({
      answers: {
        drink: { selected: ['Tea'] },
        activities: { selected: ['Hiking', 'Reading'], customText: 'Cycling' },
        robot: { selected: [], customText: 'Pip' }
      }
    })

    cleanup()
    expect(container.querySelector('.ask-questions')).toBeNull()
  })

  it('supports per-question Skip, custom single-choice input with Enter, and error recovery on failed submit', async () => {
    const failRespond = vi
      .fn<(value: unknown) => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)

    const { ctx } = makePendingContext(
      {
        questions: [
          {
            id: 'q1',
            question: 'First choice?',
            options: [{ label: 'Alpha' }, { label: 'Beta' }],
            multiSelect: false,
            allowCustom: true
          },
          {
            id: 'q2',
            question: 'Optional detail?',
            options: []
          }
        ]
      },
      { respond: failRespond }
    )

    const cleanup = mount(container, ctx)

    // Type custom answer on Q1 and press Enter to advance
    const customInput = container.querySelector<HTMLInputElement>('.ask-custom-input')!
    customInput.value = 'Gamma'
    customInput.dispatchEvent(new Event('input', { bubbles: true }))
    customInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushMicrotasks()

    expect(container.querySelector('.ask-question-position')?.textContent).toBe('Question 2 of 2')

    // Click Skip on the last question -> submits with q2 skipped; first call fails and shows error
    container.querySelector<HTMLButtonElement>('.ask-question-skip')!.click()
    await flushMicrotasks()

    expect(failRespond).toHaveBeenCalledTimes(1)
    expect(failRespond).toHaveBeenLastCalledWith({
      answers: {
        q1: { selected: [], customText: 'Gamma' },
        q2: { selected: [], skipped: true }
      }
    })
    expect(container.querySelector<HTMLElement>('.ask-question-error')?.hidden).toBe(false)

    // Retry Skip succeeds
    container.querySelector<HTMLButtonElement>('.ask-question-skip')!.click()
    await flushMicrotasks()
    expect(failRespond).toHaveBeenCalledTimes(2)
    expect(container.querySelector<HTMLElement>('.ask-question-error')?.hidden).toBe(true)

    cleanup()
  })

  it('completes an end-to-end tool -> wizard -> collapsed SavedQuestions history round-trip', async () => {
    const tool = createAskQuestionsToolDefinition()
    let pendingCleanup: (() => void) | undefined

    const toolResult = await tool.execute(
      'tc-e2e',
      {
        questions: [
          {
            id: 'channel',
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

                // Step 1: click Beta -> auto-advances to Step 2
                container.querySelector<HTMLButtonElement>('[data-option-label="Beta"]')!.click()
                setTimeout(() => {
                  const textarea = container.querySelector<HTMLTextAreaElement>(
                    '.ask-questions textarea'
                  )!
                  textarea.value = 'Initial v0.1.0 release'
                  textarea.dispatchEvent(new Event('input', { bubbles: true }))
                  container
                    .querySelector<HTMLButtonElement>('.ask-question-actions .pf-btn--primary')!
                    .click()
                }, 0)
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

    // Render persisted SavedQuestions history accordion in mode: 'tool'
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

    const history = container.querySelector<HTMLElement>('.ask-question-history')!
    expect(history).not.toBeNull()
    expect(history.classList.contains('expanded')).toBe(false)

    const toggle = container.querySelector<HTMLButtonElement>('.ask-question-history-toggle')!
    expect(toggle.textContent).toContain('Questions')
    expect(toggle.textContent).toContain('· 2')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    // Expand accordion -> shows Question 1 of 2
    toggle.click()
    expect(history.classList.contains('expanded')).toBe(true)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('.ask-question-position')?.textContent).toBe('Question 1 of 2')
    expect(container.querySelector('.ask-question-prompt')?.textContent).toBe(
      'Which release channel?'
    )
    expect(container.querySelector('.ask-saved-answer')?.textContent).toBe('Beta')

    // Click Next inside history -> shows Question 2 of 2
    const historyNextBtn = container.querySelector<HTMLButtonElement>(
      '.ask-question-history .ask-question-actions button.pf-btn'
    )!
    historyNextBtn.click()
    expect(container.querySelector('.ask-question-position')?.textContent).toBe('Question 2 of 2')
    expect(container.querySelector('.ask-question-prompt')?.textContent).toBe(
      'Release summary note?'
    )
    expect(container.querySelector('.ask-saved-answer')?.textContent).toBe(
      'Initial v0.1.0 release'
    )

    summaryCleanup()
  })
})

describe('piframe-ask-questions UI — status & style lifecycle', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    container.remove()
  })

  it('renders subtle waiting, cancelled, error, and blocked cards cleanly', () => {
    const cleanupRun = mount(container, {
      kind: 'chatBlock',
      extensionId: 'piframe-ask-questions',
      mode: 'tool',
      sessionId: 's1',
      toolName: 'ask_questions',
      status: 'running',
      args: { questions: [{ question: 'Proceed?' }, { question: 'Target?' }] }
    })
    expect(container.textContent).toContain('Waiting for your response (2 questions)…')
    expect(container.querySelectorAll('button, input, textarea')).toHaveLength(0)
    cleanupRun()

    const details: AskQuestionsToolDetails = {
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
    const cleanupCancel = mount(container, {
      kind: 'chatBlock',
      extensionId: 'piframe-ask-questions',
      mode: 'tool',
      sessionId: 's1',
      status: 'done',
      details
    })
    expect(container.querySelector('.ask-saved-answer')?.textContent).toBe('Skipped')
    cleanupCancel()

    const cleanupErr = mount(container, {
      kind: 'chatBlock',
      extensionId: 'piframe-ask-questions',
      mode: 'tool',
      sessionId: 's1',
      status: 'error'
    })
    expect(container.textContent).toContain('failed')
    cleanupErr()

    const cleanupBlocked = mount(container, {
      kind: 'chatBlock',
      extensionId: 'piframe-ask-questions',
      mode: 'tool',
      sessionId: 's1',
      status: 'blocked'
    })
    expect(container.textContent).toContain('blocked')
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

  it('uses the darker --sheet-bg surface token for the question card background', () => {
    const css = readFileSync(path.resolve(__dirname, '../src/styles.css'), 'utf8')
    expect(css).toMatch(/\.ask-questions\s*\{[^}]*background:\s*var\(--sheet-bg,\s*var\(--card\)\);/)
  })
})
