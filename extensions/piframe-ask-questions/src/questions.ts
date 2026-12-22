import stylesCss from './styles.css?inline'
import type {
  AskQuestionsPromptPayload,
  AskQuestionsToolDetails,
  ChatBlockContext,
  NormalizedOption,
  NormalizedQuestion,
  QuestionAnswer,
  SubmittedAnswerMap
} from './types'

const STYLE_ELEMENT_ID = 'piframe-ask-questions-styles'
const SVG_NS = 'http://www.w3.org/2000/svg'

let activeStyleMountCount = 0
let historyPanelCounter = 0

function acquireStyles(): void {
  activeStyleMountCount += 1
  if (typeof document === 'undefined') return
  if (document.getElementById(STYLE_ELEMENT_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ELEMENT_ID
  style.textContent = stylesCss
  document.head.appendChild(style)
}

function releaseStyles(): void {
  activeStyleMountCount = Math.max(0, activeStyleMountCount - 1)
  if (activeStyleMountCount > 0 || typeof document === 'undefined') return
  document.getElementById(STYLE_ELEMENT_ID)?.remove()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function trimNonEmpty(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function normalizeOptions(raw: unknown): NormalizedOption[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: NormalizedOption[] = []
  for (const item of raw) {
    let label: string | undefined
    let description: string | undefined
    if (typeof item === 'string') {
      label = trimNonEmpty(item)
    } else if (isRecord(item)) {
      label = trimNonEmpty(item.label)
      description = trimNonEmpty(item.description)
    }
    if (!label || seen.has(label)) continue
    seen.add(label)
    out.push(description ? { label, description } : { label })
  }
  return out
}

function parsePromptPayload(raw: unknown): AskQuestionsPromptPayload {
  if (!isRecord(raw)) return { questions: [] }
  const title = trimNonEmpty(raw.title)
  const description = trimNonEmpty(raw.description)
  const rawQuestions = Array.isArray(raw.questions) ? raw.questions : []
  const questions: NormalizedQuestion[] = []
  const usedIds = new Set<string>()

  for (let i = 0; i < rawQuestions.length; i += 1) {
    const item = rawQuestions[i]
    if (!isRecord(item)) continue
    const questionText = trimNonEmpty(item.question) ?? trimNonEmpty(item.prompt)
    if (!questionText) continue

    const baseId = trimNonEmpty(item.id) ?? `q${questions.length + 1}`
    let uniqueId = baseId
    let suffix = 2
    while (usedIds.has(uniqueId)) {
      uniqueId = `${baseId}-${suffix}`
      suffix += 1
    }
    usedIds.add(uniqueId)

    const options = normalizeOptions(item.options)
    const hasOptions = options.length > 0
    const header = trimNonEmpty(item.header)
    const placeholder = trimNonEmpty(item.placeholder)

    questions.push({
      id: uniqueId,
      ...(header ? { header } : {}),
      question: questionText,
      options,
      multiSelect: hasOptions ? item.multiSelect === true || item.kind === 'multiple' : false,
      allowCustom: hasOptions ? item.allowCustom !== false : true,
      ...(placeholder ? { placeholder } : {}),
      required: item.required !== false
    })
  }

  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    questions
  }
}

function parseToolDetails(raw: unknown): AskQuestionsToolDetails | null {
  if (!isRecord(raw)) return null
  const payload = parsePromptPayload(raw)
  const rawAnswers = Array.isArray(raw.answers) ? raw.answers : []
  const answers: QuestionAnswer[] = []

  for (const entry of rawAnswers) {
    if (!isRecord(entry)) continue
    const questionId = trimNonEmpty(entry.questionId) ?? ''
    const question = trimNonEmpty(entry.question) ?? ''
    const header = trimNonEmpty(entry.header)
    const skipped = entry.skipped === true
    const selected = Array.isArray(entry.selected)
      ? entry.selected.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : []
    const customText = trimNonEmpty(entry.customText) ?? trimNonEmpty(entry.text)
    const values = Array.isArray(entry.values)
      ? entry.values.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : [...selected, ...(customText ? [customText] : [])]

    answers.push({
      questionId,
      ...(header ? { header } : {}),
      question,
      selected,
      ...(customText ? { customText } : {}),
      ...(skipped ? { skipped: true } : {}),
      values
    })
  }

  const cancelled = raw.cancelled === true
  const unavailableReason = trimNonEmpty(raw.unavailableReason)

  if (payload.questions.length === 0 && answers.length === 0 && !cancelled && !unavailableReason) {
    return null
  }

  return {
    ...(payload.title ? { title: payload.title } : {}),
    ...(payload.description ? { description: payload.description } : {}),
    questions: payload.questions,
    answers,
    cancelled,
    ...(unavailableReason ? { unavailableReason } : {})
  }
}

function createBackIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', '16')
  svg.setAttribute('height', '16')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', 'm10 3-5 5 5 5')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.7')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  svg.appendChild(path)
  return svg
}

function createChevronRightIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', 'action-button-icon')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.7')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  const path = document.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', 'm9 5 7 7-7 7')
  svg.appendChild(path)
  return svg
}

function createHistoryChevronIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', 'ask-question-chevron')
  svg.setAttribute('viewBox', '0 0 20 20')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')

  const left = document.createElementNS(SVG_NS, 'path')
  left.setAttribute('class', 'chevron-left')
  left.setAttribute('d', 'M3 10H10')

  const right = document.createElementNS(SVG_NS, 'path')
  right.setAttribute('class', 'chevron-right')
  right.setAttribute('d', 'M10 10H17')

  svg.append(left, right)
  return svg
}

function createPreviousQuestionButton(
  disabled: boolean,
  onClick: () => void
): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'ask-question-back'
  btn.setAttribute('aria-label', 'Previous question')
  btn.title = 'Previous question'
  btn.disabled = disabled
  btn.appendChild(createBackIcon())
  btn.addEventListener('click', onClick)
  return btn
}

interface WizardAnswerDraft {
  selected: string[]
  customText: string
  skipped?: boolean
}

function hasDraftAnswer(draft: WizardAnswerDraft | undefined): boolean {
  if (!draft || draft.skipped) return false
  return draft.selected.length > 0 || draft.customText.trim().length > 0
}

function isReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/**
 * Interactive one-question-at-a-time wizard matching the original `UserQuestions.tsx`
 * (`QuestionWizard`) from commit `c202aa6`.
 */
function renderPendingWizard(container: HTMLElement, ctx: ChatBlockContext): () => void {
  const payload = parsePromptPayload(ctx.request?.payload ?? ctx.args)
  const questions = payload.questions

  if (questions.length === 0) {
    const empty = document.createElement('section')
    empty.className = 'ask-questions'
    empty.setAttribute('aria-label', 'Questions')
    empty.dataset.ask = 'none'
    const msg = document.createElement('p')
    msg.className = 'ask-question-status'
    msg.textContent = 'No questions to display.'
    empty.appendChild(msg)
    container.appendChild(empty)
    return () => {
      empty.remove()
    }
  }

  let disposed = false
  let index = 0
  let moving = false
  let changing = false
  let errorText = ''
  let focusNext = false

  const drafts = new Map<string, WizardAnswerDraft>()
  for (const q of questions) {
    drafts.set(q.id, { selected: [], customText: '' })
  }

  const section = document.createElement('section')
  section.className = 'ask-questions'
  section.setAttribute('aria-label', 'Questions')
  section.dataset.ask = 'none'

  const positionEl = document.createElement('p')
  positionEl.className = 'ask-question-position'
  positionEl.setAttribute('aria-live', 'polite')

  const pageSlot = document.createElement('div')
  const actionsEl = document.createElement('div')
  actionsEl.className = 'ask-question-actions'

  const errorEl = document.createElement('p')
  errorEl.setAttribute('role', 'alert')
  errorEl.className = 'ask-question-error'
  errorEl.hidden = true

  section.append(positionEl, pageSlot, actionsEl, errorEl)
  container.appendChild(section)

  let currentFieldset: HTMLFieldSetElement | null = null
  let currentPrimaryBtn: HTMLButtonElement | null = null
  let currentSkipBtn: HTMLButtonElement | null = null
  let currentBackBtn: HTMLButtonElement | null = null

  const syncButtonsState = (): void => {
    const question = questions[index]
    const draft = question ? drafts.get(question.id) : undefined
    const canContinue = hasDraftAnswer(draft)
    if (currentFieldset) {
      currentFieldset.disabled = changing
    }
    if (currentBackBtn) {
      currentBackBtn.disabled = changing
    }
    if (currentSkipBtn) {
      currentSkipBtn.disabled = changing
    }
    if (currentPrimaryBtn) {
      currentPrimaryBtn.disabled = changing || !canContinue
    }
  }

  const syncError = (): void => {
    if (errorText) {
      errorEl.textContent = errorText
      errorEl.hidden = false
    } else {
      errorEl.textContent = ''
      errorEl.hidden = true
    }
  }

  const buildSubmittedPayload = (): { answers: SubmittedAnswerMap } => {
    const answers: SubmittedAnswerMap = {}
    for (const q of questions) {
      const draft = drafts.get(q.id) ?? { selected: [], customText: '' }
      if (draft.skipped) {
        answers[q.id] = { selected: [], skipped: true }
        continue
      }
      const trimmed = draft.customText.trim()
      answers[q.id] = {
        selected: [...draft.selected],
        ...(trimmed ? { customText: trimmed } : {})
      }
    }
    return { answers }
  }

  const move = async (
    action: 'back' | 'answer' | 'skip',
    chosenOverride?: WizardAnswerDraft
  ): Promise<void> => {
    const question = questions[index]
    if (moving || disposed || !question) return

    const last = index === questions.length - 1
    moving = true
    changing = true
    errorText = ''
    syncError()
    syncButtonsState()

    let fade: Animation | undefined
    try {
      if (
        !(last && action !== 'back') &&
        !isReducedMotion() &&
        currentFieldset &&
        typeof currentFieldset.animate === 'function'
      ) {
        fade = currentFieldset.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: 110,
          easing: 'ease-out',
          fill: 'forwards'
        })
        await fade.finished
      }
      if (disposed) return

      if (action === 'back') {
        focusNext = true
        index = Math.max(0, index - 1)
        return
      }

      if (action === 'skip') {
        drafts.set(question.id, { selected: [], customText: '', skipped: true })
      } else if (chosenOverride) {
        drafts.set(question.id, {
          selected: [...chosenOverride.selected],
          customText: chosenOverride.customText,
          skipped: false
        })
      } else {
        const existing = drafts.get(question.id) ?? { selected: [], customText: '' }
        drafts.set(question.id, { ...existing, skipped: false })
      }

      if (last) {
        if (typeof ctx.respond !== 'function') return
        const ok = await ctx.respond(buildSubmittedPayload())
        if (disposed) return
        if (ok === false) {
          errorText = 'Could not submit answers. Please try again.'
        }
        return
      }

      focusNext = true
      index += 1
    } catch (failure) {
      focusNext = false
      if (!disposed) {
        errorText = failure instanceof Error ? failure.message : String(failure)
      }
    } finally {
      fade?.cancel()
      moving = false
      changing = false
      if (!disposed) {
        renderStep()
      }
    }
  }

  const renderStep = (): void => {
    const question = questions[index]
    if (!question) return
    const last = index === questions.length - 1
    const draft = drafts.get(question.id) ?? { selected: [], customText: '' }
    if (!drafts.has(question.id)) {
      drafts.set(question.id, draft)
    }

    positionEl.textContent = `Question ${index + 1} of ${questions.length}`

    const fieldset = document.createElement('fieldset')
    fieldset.className = 'ask-question-page'
    fieldset.disabled = changing

    const legend = document.createElement('legend')
    legend.className = 'ask-question-prompt'
    legend.tabIndex = -1
    legend.textContent = question.question
    fieldset.appendChild(legend)

    const isFreeText = question.options.length === 0
    if (!isFreeText) {
      const hint = document.createElement('p')
      hint.className = 'ask-question-hint'
      hint.textContent = question.multiSelect ? 'Choose any that apply.' : 'Choose one.'
      fieldset.appendChild(hint)
    }

    if (isFreeText) {
      const textarea = document.createElement('textarea')
      textarea.rows = 3
      textarea.maxLength = 2500
      textarea.setAttribute('aria-label', question.question)
      textarea.placeholder = question.placeholder ?? 'Your answer…'
      textarea.value = draft.skipped ? '' : draft.customText
      textarea.addEventListener('input', () => {
        draft.customText = textarea.value
        draft.selected = []
        draft.skipped = false
        syncButtonsState()
      })
      fieldset.appendChild(textarea)
    } else {
      const optionsWrap = document.createElement('div')
      optionsWrap.className = 'ask-question-options'
      const multi = question.multiSelect
      const optionRows: Array<{ label: string; el: HTMLElement; checkbox?: HTMLInputElement }> = []
      let customRowEl: HTMLLabelElement | null = null
      let customInputEl: HTMLInputElement | null = null

      const syncOptionSelectionState = (): void => {
        for (const row of optionRows) {
          const selected = !draft.skipped && draft.selected.includes(row.label)
          row.el.dataset.selected = String(selected)
          if (row.checkbox) {
            row.checkbox.checked = selected
          }
        }
        if (customRowEl) {
          const customSelected = !draft.skipped && draft.customText.trim().length > 0
          customRowEl.dataset.selected = String(customSelected)
        }
      }

      question.options.forEach((opt, optIndex) => {
        if (multi) {
          const labelEl = document.createElement('label')
          labelEl.className = 'ask-question-option'
          labelEl.dataset.optionLabel = opt.label
          labelEl.dataset.selected = String(!draft.skipped && draft.selected.includes(opt.label))

          const checkbox = document.createElement('input')
          checkbox.type = 'checkbox'
          checkbox.checked = !draft.skipped && draft.selected.includes(opt.label)
          checkbox.addEventListener('change', () => {
            draft.skipped = false
            if (checkbox.checked) {
              if (!draft.selected.includes(opt.label)) {
                draft.selected = [...draft.selected, opt.label]
              }
            } else {
              draft.selected = draft.selected.filter((item) => item !== opt.label)
            }
            syncOptionSelectionState()
            syncButtonsState()
          })

          const mark = document.createElement('span')
          mark.className = 'ask-option-mark'
          mark.setAttribute('aria-hidden', 'true')

          const textWrap = document.createElement('span')
          if (opt.description) {
            textWrap.className = 'ask-option-text'
            const labelSpan = document.createElement('span')
            labelSpan.textContent = opt.label
            const descSpan = document.createElement('span')
            descSpan.className = 'ask-option-description'
            descSpan.textContent = opt.description
            textWrap.append(labelSpan, descSpan)
          } else {
            textWrap.textContent = opt.label
          }

          labelEl.append(checkbox, mark, textWrap)
          optionsWrap.appendChild(labelEl)
          optionRows.push({ label: opt.label, el: labelEl, checkbox })
        } else {
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = 'ask-question-option'
          btn.dataset.optionLabel = opt.label
          btn.dataset.selected = String(!draft.skipped && draft.selected.includes(opt.label))

          const num = document.createElement('span')
          num.className = 'ask-option-number'
          num.textContent = `${optIndex + 1}.`

          const textWrap = document.createElement('span')
          if (opt.description) {
            textWrap.className = 'ask-option-text'
            const labelSpan = document.createElement('span')
            labelSpan.textContent = opt.label
            const descSpan = document.createElement('span')
            descSpan.className = 'ask-option-description'
            descSpan.textContent = opt.description
            textWrap.append(labelSpan, descSpan)
          } else {
            textWrap.textContent = opt.label
          }

          btn.append(num, textWrap)
          btn.addEventListener('click', () => {
            const chosen: WizardAnswerDraft = {
              selected: [opt.label],
              customText: '',
              skipped: false
            }
            draft.selected = [opt.label]
            draft.customText = ''
            draft.skipped = false
            if (customInputEl) customInputEl.value = ''
            syncOptionSelectionState()
            syncButtonsState()
            void move('answer', chosen)
          })

          optionsWrap.appendChild(btn)
          optionRows.push({ label: opt.label, el: btn })
        }
      })

      if (question.allowCustom) {
        const customRow = document.createElement('label')
        customRow.className = 'ask-question-option ask-custom-option'
        customRow.dataset.selected = String(!draft.skipped && draft.customText.trim().length > 0)

        if (multi) {
          const mark = document.createElement('span')
          mark.className = 'ask-option-mark'
          mark.setAttribute('aria-hidden', 'true')
          customRow.appendChild(mark)
        } else {
          const num = document.createElement('span')
          num.className = 'ask-option-number'
          num.setAttribute('aria-hidden', 'true')
          num.textContent = `${question.options.length + 1}.`
          customRow.appendChild(num)
        }

        const input = document.createElement('input')
        input.className = 'ask-custom-input'
        input.type = 'text'
        input.setAttribute('aria-label', 'Your own answer')
        input.placeholder = question.placeholder ?? 'Your own answer…'
        input.maxLength = 2500
        input.value = draft.skipped ? '' : draft.customText
        input.addEventListener('input', () => {
          draft.skipped = false
          draft.customText = input.value
          if (!multi) {
            draft.selected = []
          }
          syncOptionSelectionState()
          syncButtonsState()
        })
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' && !event.shiftKey && hasDraftAnswer(draft)) {
            event.preventDefault()
            void move('answer')
          }
        })

        customRow.appendChild(input)
        optionsWrap.appendChild(customRow)
        customRowEl = customRow
        customInputEl = input
      }

      fieldset.appendChild(optionsWrap)
    }

    pageSlot.replaceChildren(fieldset)
    currentFieldset = fieldset

    // Action bar
    actionsEl.replaceChildren()
    currentBackBtn = null

    if (index > 0) {
      currentBackBtn = createPreviousQuestionButton(changing, () => {
        void move('back')
      })
      actionsEl.appendChild(currentBackBtn)
    }

    const skipBtn = document.createElement('button')
    skipBtn.type = 'button'
    skipBtn.className = 'action-button ghost ask-question-skip'
    skipBtn.textContent = 'Skip'
    skipBtn.disabled = changing
    skipBtn.addEventListener('click', () => {
      void move('skip')
    })
    currentSkipBtn = skipBtn

    const primaryBtn = document.createElement('button')
    primaryBtn.type = 'button'
    primaryBtn.className = 'action-button primary'
    primaryBtn.disabled = changing || !hasDraftAnswer(draft)
    if (last) {
      primaryBtn.textContent = 'Send answers'
    } else {
      primaryBtn.append(document.createTextNode('Next'), createChevronRightIcon())
    }
    primaryBtn.addEventListener('click', () => {
      void move('answer')
    })
    currentPrimaryBtn = primaryBtn

    actionsEl.append(skipBtn, primaryBtn)
    syncError()

    if (focusNext) {
      focusNext = false
      legend.focus({ preventScroll: true })
    }
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      const question = questions[index]
      if (question && hasDraftAnswer(drafts.get(question.id))) {
        event.preventDefault()
        void move('answer')
      }
    }
  }

  section.addEventListener('keydown', onKeyDown)
  renderStep()

  return () => {
    disposed = true
    section.removeEventListener('keydown', onKeyDown)
    section.remove()
  }
}

/**
 * Completed / persisted collapsible history card matching the original `SavedQuestions`
 * component from commit `c202aa6`.
 */
function renderToolSummary(container: HTMLElement, ctx: ChatBlockContext): () => void {
  const details = parseToolDetails(ctx.details)
  const fallbackPayload = parsePromptPayload(ctx.args)

  if (ctx.status === 'running') {
    const card = document.createElement('div')
    card.className = 'ask-questions'
    card.dataset.ask = 'none'
    const p = document.createElement('p')
    p.className = 'ask-question-status'
    const count = fallbackPayload.questions.length
    p.textContent =
      count > 0
        ? `Waiting for your response (${count} ${count === 1 ? 'question' : 'questions'})…`
        : 'Waiting for your response…'
    card.appendChild(p)
    container.appendChild(card)
    return () => {
      card.remove()
    }
  }

  if (ctx.status === 'error' || ctx.status === 'blocked') {
    const card = document.createElement('div')
    card.className = 'ask-questions'
    card.dataset.ask = 'none'
    const p = document.createElement('p')
    p.className = 'ask-question-status'
    p.textContent =
      ctx.status === 'blocked'
        ? 'Questions blocked before response.'
        : 'Questions tool failed before receiving answers.'
    card.appendChild(p)
    container.appendChild(card)
    return () => {
      card.remove()
    }
  }

  const questions: NormalizedQuestion[] =
    details?.questions && details.questions.length > 0
      ? details.questions
      : details?.answers && details.answers.length > 0
        ? details.answers.map((ans, idx) => ({
            id: ans.questionId || `q${idx + 1}`,
            ...(ans.header ? { header: ans.header } : {}),
            question: ans.question || `Question ${idx + 1}`,
            options: [],
            multiSelect: false,
            allowCustom: true,
            required: true
          }))
        : fallbackPayload.questions

  if (questions.length === 0) {
    const card = document.createElement('div')
    card.className = 'ask-questions'
    card.dataset.ask = 'none'
    const p = document.createElement('p')
    p.className = 'ask-question-status'
    p.textContent = details?.cancelled ? 'Skipped' : 'Questions answered'
    card.appendChild(p)
    container.appendChild(card)
    return () => {
      card.remove()
    }
  }

  const answersById = new Map<string, QuestionAnswer>()
  for (const ans of details?.answers ?? []) {
    if (ans.questionId) answersById.set(ans.questionId, ans)
  }

  let index = 0
  let expanded = false
  historyPanelCounter += 1
  const panelId = `ask-question-history-panel-${historyPanelCounter}`

  const wrapper = document.createElement('div')
  wrapper.className = 'ask-questions ask-question-history'
  wrapper.dataset.ask = 'none'

  const toggleBtn = document.createElement('button')
  toggleBtn.type = 'button'
  toggleBtn.className = 'ask-question-history-toggle'
  toggleBtn.setAttribute('aria-expanded', 'false')
  toggleBtn.setAttribute('aria-controls', panelId)

  const toggleLabel = document.createElement('span')
  toggleLabel.appendChild(document.createTextNode('Questions '))
  const countSpan = document.createElement('span')
  countSpan.className = 'ask-question-count'
  countSpan.textContent = `· ${questions.length}`
  toggleLabel.appendChild(countSpan)

  toggleBtn.append(toggleLabel, createHistoryChevronIcon())

  const panel = document.createElement('div')
  panel.id = panelId
  panel.className = 'ask-question-history-panel'
  panel.setAttribute('aria-hidden', 'true')
  ;(panel as HTMLElement & { inert?: boolean }).inert = true

  const content = document.createElement('div')
  content.className = 'ask-question-history-content'
  panel.appendChild(content)

  const renderHistoryStep = (): void => {
    const question = questions[index]
    if (!question) return
    const answer = answersById.get(question.id) ?? details?.answers?.[index]
    const parts = answer
      ? [...answer.selected, ...(answer.customText ? [answer.customText] : [])]
      : []
    const answerText =
      details?.unavailableReason
        ? `Unavailable (${details.unavailableReason})`
        : details?.cancelled || answer?.skipped
          ? 'Skipped'
          : parts.join('; ') || 'Unanswered'

    content.replaceChildren()

    const page = document.createElement('div')
    page.className = 'ask-question-page'

    const pos = document.createElement('p')
    pos.className = 'ask-question-position'
    pos.textContent = `Question ${index + 1} of ${questions.length}`

    const prompt = document.createElement('p')
    prompt.className = 'ask-question-prompt'
    prompt.textContent = question.question

    const saved = document.createElement('p')
    saved.className = 'ask-saved-answer'
    saved.textContent = answerText

    page.append(pos, prompt, saved)
    content.appendChild(page)

    if (questions.length > 1) {
      const actions = document.createElement('div')
      actions.className = 'ask-question-actions'

      const backBtn = createPreviousQuestionButton(index === 0, () => {
        if (index > 0) {
          index -= 1
          renderHistoryStep()
        }
      })

      const nextBtn = document.createElement('button')
      nextBtn.type = 'button'
      nextBtn.className = 'action-button ghost'
      nextBtn.disabled = index === questions.length - 1
      nextBtn.append(document.createTextNode('Next'), createChevronRightIcon())
      nextBtn.addEventListener('click', () => {
        if (index < questions.length - 1) {
          index += 1
          renderHistoryStep()
        }
      })

      actions.append(backBtn, nextBtn)
      content.appendChild(actions)
    }
  }

  toggleBtn.addEventListener('click', () => {
    expanded = !expanded
    wrapper.classList.toggle('expanded', expanded)
    toggleBtn.setAttribute('aria-expanded', String(expanded))
    panel.setAttribute('aria-hidden', String(!expanded))
    ;(panel as HTMLElement & { inert?: boolean }).inert = !expanded
  })

  renderHistoryStep()
  wrapper.append(toggleBtn, panel)
  container.appendChild(wrapper)

  return () => {
    wrapper.remove()
  }
}

export function mount(container: HTMLElement, ctx: ChatBlockContext): () => void {
  acquireStyles()
  let innerCleanup: (() => void) | null = null

  if (ctx.mode === 'pending') {
    innerCleanup = renderPendingWizard(container, ctx)
  } else {
    innerCleanup = renderToolSummary(container, ctx)
  }

  return () => {
    innerCleanup?.()
    innerCleanup = null
    releaseStyles()
  }
}

export default mount
