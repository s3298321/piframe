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
let activeMountCount = 0

function acquireStyles(): () => void {
  activeMountCount += 1
  if (typeof document !== 'undefined' && !document.getElementById(STYLE_ELEMENT_ID)) {
    const style = document.createElement('style')
    style.id = STYLE_ELEMENT_ID
    style.textContent = stylesCss
    document.head.appendChild(style)
  }
  let released = false
  return () => {
    if (released) return
    released = true
    activeMountCount = Math.max(0, activeMountCount - 1)
    if (activeMountCount === 0 && typeof document !== 'undefined') {
      document.getElementById(STYLE_ELEMENT_ID)?.remove()
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function trimNonEmpty(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function normalizeOptions(rawOptions: unknown): NormalizedOption[] {
  if (!Array.isArray(rawOptions)) return []
  const seen = new Set<string>()
  const out: NormalizedOption[] = []
  for (const item of rawOptions) {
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

function normalizePayload(raw: unknown): AskQuestionsPromptPayload {
  if (!isRecord(raw)) {
    return { questions: [] }
  }

  const title = trimNonEmpty(raw.title)
  const description = trimNonEmpty(raw.description)

  // Support shorthand `{ question: '...' }` payloads defensively in addition to `{ questions: [...] }`.
  const rawQuestions: unknown[] = Array.isArray(raw.questions)
    ? raw.questions
    : trimNonEmpty(raw.question)
      ? [raw]
      : []

  const usedIds = new Set<string>()
  const questions: NormalizedQuestion[] = []

  for (const item of rawQuestions) {
    if (!isRecord(item)) continue
    const questionText = trimNonEmpty(item.question)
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
      multiSelect: hasOptions ? item.multiSelect === true : false,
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

function normalizeDetails(rawDetails: unknown, rawArgs?: Record<string, unknown>): AskQuestionsToolDetails | null {
  if (!isRecord(rawDetails)) {
    if (rawArgs) {
      const fallback = normalizePayload(rawArgs)
      if (fallback.questions.length > 0) {
        return {
          ...fallback,
          answers: [],
          cancelled: false
        }
      }
    }
    return null
  }

  const base = normalizePayload(rawDetails)
  const cancelled = rawDetails.cancelled === true
  const unavailableReason = trimNonEmpty(rawDetails.unavailableReason)
  const answers: QuestionAnswer[] = []

  if (Array.isArray(rawDetails.answers)) {
    for (const item of rawDetails.answers) {
      if (!isRecord(item)) continue
      const question = trimNonEmpty(item.question)
      const questionId = trimNonEmpty(item.questionId) ?? `q${answers.length + 1}`
      if (!question) continue
      const header = trimNonEmpty(item.header)
      const selected = Array.isArray(item.selected)
        ? item.selected.map(trimNonEmpty).filter((s): s is string => Boolean(s))
        : []
      const customText = trimNonEmpty(item.customText)
      const values = Array.isArray(item.values)
        ? item.values.map(trimNonEmpty).filter((s): s is string => Boolean(s))
        : [...selected, ...(customText ? [customText] : [])]
      answers.push({
        questionId,
        ...(header ? { header } : {}),
        question,
        selected,
        ...(customText ? { customText } : {}),
        values
      })
    }
  }

  return {
    ...(base.title ? { title: base.title } : {}),
    ...(base.description ? { description: base.description } : {}),
    questions: base.questions,
    answers,
    cancelled,
    ...(unavailableReason ? { unavailableReason } : {})
  }
}

function createCheckSvg(size = 10): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 12 12')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', 'M2.3 6.2 4.9 8.8 9.7 3.3')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.9')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  svg.appendChild(path)
  return svg
}

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || '')
}

interface QuestionDraftState {
  selected: Set<string>
  customActive: boolean
  customText: string
}

interface QuestionDomRefs {
  fieldset: HTMLFieldSetElement
  numBadge: HTMLSpanElement | null
  optionButtons: Map<string, HTMLButtonElement>
  otherRow: HTMLDivElement | null
  otherToggleBtn: HTMLButtonElement | null
  customInput: HTMLInputElement | HTMLTextAreaElement | null
  errorEl: HTMLParagraphElement
}

function isQuestionAnswered(question: NormalizedQuestion, draft: QuestionDraftState): boolean {
  if (question.options.length === 0) {
    return draft.customText.trim().length > 0
  }
  if (question.multiSelect) {
    return draft.selected.size > 0 || draft.customText.trim().length > 0
  }
  if (draft.selected.size > 0) return true
  return draft.customActive && draft.customText.trim().length > 0
}

function renderPendingCard(
  container: HTMLElement,
  ctx: ChatBlockContext
): () => void {
  const payload = normalizePayload(ctx.request?.payload ?? ctx.args)
  let disposed = false
  let submitting = false

  const card = document.createElement('div')
  card.className = 'paq-card paq-pending'
  card.setAttribute('role', 'region')
  card.setAttribute('aria-label', payload.title ?? 'Questions from assistant')

  if (payload.questions.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'paq-muted-note'
    empty.textContent = 'No questions to display.'
    card.appendChild(empty)

    const actions = document.createElement('div')
    actions.className = 'paq-actions'
    const cancelBtn = document.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.className = 'paq-btn paq-btn-secondary'
    cancelBtn.textContent = 'Dismiss'
    cancelBtn.addEventListener('click', () => {
      void ctx.cancel?.()
    })
    actions.appendChild(cancelBtn)
    card.appendChild(actions)
    container.appendChild(card)
    return () => {
      disposed = true
      card.remove()
    }
  }

  const total = payload.questions.length
  const drafts = new Map<string, QuestionDraftState>()
  const refsById = new Map<string, QuestionDomRefs>()

  for (const q of payload.questions) {
    drafts.set(q.id, {
      selected: new Set<string>(),
      customActive: false,
      customText: ''
    })
  }

  // Optional header (shown when title, description, or multiple questions)
  let progressPill: HTMLSpanElement | null = null
  if (payload.title || payload.description || total > 1) {
    const header = document.createElement('div')
    header.className = 'paq-header'

    const headerMain = document.createElement('div')
    headerMain.className = 'paq-header-main'

    const titleRow = document.createElement('div')
    titleRow.className = 'paq-title-row'

    const dot = document.createElement('span')
    dot.className = 'paq-dot'
    dot.setAttribute('aria-hidden', 'true')
    titleRow.appendChild(dot)

    const heading = document.createElement('h3')
    heading.className = 'paq-title'
    heading.textContent = payload.title ?? `${total} questions`
    titleRow.appendChild(heading)
    headerMain.appendChild(titleRow)

    if (payload.description) {
      const desc = document.createElement('p')
      desc.className = 'paq-description'
      desc.textContent = payload.description
      headerMain.appendChild(desc)
    }

    header.appendChild(headerMain)

    if (total > 1) {
      progressPill = document.createElement('span')
      progressPill.className = 'paq-progress-pill'
      progressPill.setAttribute('aria-live', 'polite')
      header.appendChild(progressPill)
    }

    card.appendChild(header)
  }

  const questionsList = document.createElement('div')
  questionsList.className = 'paq-questions'
  card.appendChild(questionsList)

  const bannerError = document.createElement('div')
  bannerError.className = 'paq-banner-error'
  bannerError.setAttribute('role', 'alert')
  bannerError.hidden = true

  const updateProgress = (): void => {
    if (!progressPill) return
    let answeredCount = 0
    for (const q of payload.questions) {
      const draft = drafts.get(q.id)!
      if (isQuestionAnswered(q, draft)) answeredCount += 1
    }
    progressPill.textContent = `${answeredCount} / ${total} answered`
  }

  const syncQuestionUi = (q: NormalizedQuestion): void => {
    const draft = drafts.get(q.id)!
    const refs = refsById.get(q.id)!
    const answered = isQuestionAnswered(q, draft)

    if (refs.numBadge) {
      refs.numBadge.classList.toggle('paq-num-done', answered)
    }

    for (const [label, btn] of refs.optionButtons.entries()) {
      const isSelected = draft.selected.has(label)
      btn.dataset.selected = isSelected ? 'true' : 'false'
      btn.setAttribute('aria-checked', isSelected ? 'true' : 'false')
    }

    if (refs.otherRow) {
      const otherSelected = q.multiSelect
        ? draft.customText.trim().length > 0
        : draft.customActive
      refs.otherRow.dataset.selected = otherSelected ? 'true' : 'false'
      refs.otherToggleBtn?.setAttribute('aria-checked', otherSelected ? 'true' : 'false')
    }

    if (answered && refs.fieldset.classList.contains('paq-invalid')) {
      refs.fieldset.classList.remove('paq-invalid')
      refs.errorEl.hidden = true
      refs.errorEl.textContent = ''
    }

    updateProgress()
  }

  for (let i = 0; i < payload.questions.length; i += 1) {
    const q = payload.questions[i]!
    const draft = drafts.get(q.id)!

    const fieldset = document.createElement('fieldset')
    fieldset.className = 'paq-question'
    fieldset.dataset.questionId = q.id

    const showMetaRow = total > 1 || Boolean(q.header) || q.multiSelect || !q.required
    let numBadge: HTMLSpanElement | null = null

    if (showMetaRow) {
      const metaRow = document.createElement('div')
      metaRow.className = 'paq-question-meta'

      if (total > 1) {
        numBadge = document.createElement('span')
        numBadge.className = 'paq-num'
        numBadge.textContent = String(i + 1)
        metaRow.appendChild(numBadge)
      }

      if (q.header) {
        const chip = document.createElement('span')
        chip.className = 'paq-topic-chip'
        chip.textContent = q.header
        metaRow.appendChild(chip)
      }

      if (q.multiSelect) {
        const tag = document.createElement('span')
        tag.className = 'paq-hint-tag'
        tag.textContent = 'Select all that apply'
        metaRow.appendChild(tag)
      }

      if (!q.required) {
        const tag = document.createElement('span')
        tag.className = 'paq-hint-tag'
        tag.textContent = 'Optional'
        metaRow.appendChild(tag)
      }

      fieldset.appendChild(metaRow)
    }

    const legend = document.createElement('legend')
    legend.className = 'paq-prompt'
    legend.textContent = q.question
    fieldset.appendChild(legend)

    const optionButtons = new Map<string, HTMLButtonElement>()
    let otherRow: HTMLDivElement | null = null
    let otherToggleBtn: HTMLButtonElement | null = null
    let customInput: HTMLInputElement | HTMLTextAreaElement | null = null

    if (q.options.length > 0) {
      const optionsWrap = document.createElement('div')
      optionsWrap.className = 'paq-options'
      optionsWrap.setAttribute('role', q.multiSelect ? 'group' : 'radiogroup')
      optionsWrap.setAttribute('aria-label', q.question)

      for (const opt of q.options) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'paq-option'
        btn.dataset.selected = 'false'
        btn.dataset.optionLabel = opt.label
        btn.setAttribute('role', q.multiSelect ? 'checkbox' : 'radio')
        btn.setAttribute('aria-checked', 'false')

        const indicator = document.createElement('span')
        indicator.className = `paq-indicator${q.multiSelect ? ' paq-checkbox' : ''}`
        indicator.appendChild(createCheckSvg(10))
        btn.appendChild(indicator)

        const body = document.createElement('span')
        body.className = 'paq-option-body'

        const labelEl = document.createElement('span')
        labelEl.className = 'paq-option-label'
        labelEl.textContent = opt.label
        body.appendChild(labelEl)

        if (opt.description) {
          const descEl = document.createElement('span')
          descEl.className = 'paq-option-desc'
          descEl.textContent = opt.description
          body.appendChild(descEl)
        }

        btn.appendChild(body)

        btn.addEventListener('click', () => {
          if (submitting) return
          if (q.multiSelect) {
            if (draft.selected.has(opt.label)) {
              draft.selected.delete(opt.label)
            } else {
              draft.selected.add(opt.label)
            }
          } else {
            if (draft.selected.has(opt.label) && !q.required) {
              draft.selected.clear()
            } else {
              draft.selected.clear()
              draft.selected.add(opt.label)
              draft.customActive = false
            }
          }
          syncQuestionUi(q)
        })

        optionButtons.set(opt.label, btn)
        optionsWrap.appendChild(btn)
      }

      if (q.allowCustom) {
        otherRow = document.createElement('div')
        otherRow.className = 'paq-other-row'
        otherRow.dataset.selected = 'false'

        otherToggleBtn = document.createElement('button')
        otherToggleBtn.type = 'button'
        otherToggleBtn.className = 'paq-other-toggle'
        otherToggleBtn.setAttribute('role', q.multiSelect ? 'checkbox' : 'radio')
        otherToggleBtn.setAttribute('aria-checked', 'false')
        otherToggleBtn.setAttribute('aria-label', 'Other custom answer')

        const indicator = document.createElement('span')
        indicator.className = `paq-indicator${q.multiSelect ? ' paq-checkbox' : ''}`
        indicator.appendChild(createCheckSvg(10))
        otherToggleBtn.appendChild(indicator)

        const input = document.createElement('input')
        input.type = 'text'
        input.className = 'paq-custom-input'
        input.placeholder = q.placeholder ?? 'Other (type your own answer)…'
        input.setAttribute('aria-label', `${q.question} — custom answer`)
        customInput = input

        otherToggleBtn.addEventListener('click', () => {
          if (submitting) return
          if (!q.multiSelect) {
            draft.selected.clear()
            draft.customActive = true
          }
          syncQuestionUi(q)
          input.focus()
        })

        input.addEventListener('focus', () => {
          if (submitting) return
          if (!q.multiSelect) {
            draft.selected.clear()
            draft.customActive = true
            syncQuestionUi(q)
          }
        })

        input.addEventListener('input', () => {
          if (submitting) return
          draft.customText = input.value
          if (!q.multiSelect) {
            if (input.value.trim().length > 0) {
              draft.selected.clear()
              draft.customActive = true
            }
          } else {
            draft.customActive = input.value.trim().length > 0
          }
          syncQuestionUi(q)
        })

        input.addEventListener('keydown', (event) => {
          if (
            total === 1 &&
            event.key === 'Enter' &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey
          ) {
            event.preventDefault()
            void handleSubmit()
          }
        })

        otherRow.appendChild(otherToggleBtn)
        otherRow.appendChild(input)
        optionsWrap.appendChild(otherRow)
      }

      fieldset.appendChild(optionsWrap)
    } else {
      const textarea = document.createElement('textarea')
      textarea.className = 'paq-textarea'
      textarea.rows = 2
      textarea.placeholder = q.placeholder ?? 'Type your answer…'
      textarea.setAttribute('aria-label', q.question)
      customInput = textarea

      textarea.addEventListener('input', () => {
        if (submitting) return
        draft.customText = textarea.value
        draft.customActive = textarea.value.trim().length > 0
        syncQuestionUi(q)
      })

      fieldset.appendChild(textarea)
    }

    const errorEl = document.createElement('p')
    errorEl.className = 'paq-field-error'
    errorEl.setAttribute('role', 'alert')
    errorEl.hidden = true
    fieldset.appendChild(errorEl)

    refsById.set(q.id, {
      fieldset,
      numBadge,
      optionButtons,
      otherRow,
      otherToggleBtn,
      customInput,
      errorEl
    })

    questionsList.appendChild(fieldset)
  }

  card.appendChild(bannerError)

  // Footer action bar
  const actions = document.createElement('div')
  actions.className = 'paq-actions'

  const shortcutHint = document.createElement('span')
  shortcutHint.className = 'paq-shortcut-hint'
  shortcutHint.textContent = isMacPlatform() ? '⌘↵ submit · Esc skip' : 'Ctrl+Enter submit · Esc skip'
  actions.appendChild(shortcutHint)

  const buttonGroup = document.createElement('div')
  buttonGroup.className = 'paq-action-buttons'

  const cancelBtn = document.createElement('button')
  cancelBtn.type = 'button'
  cancelBtn.className = 'paq-btn paq-btn-secondary'
  cancelBtn.textContent = 'Skip'

  const submitBtn = document.createElement('button')
  submitBtn.type = 'button'
  submitBtn.className = 'paq-btn paq-btn-primary'
  submitBtn.textContent = 'Submit'

  buttonGroup.appendChild(cancelBtn)
  buttonGroup.appendChild(submitBtn)
  actions.appendChild(buttonGroup)
  card.appendChild(actions)

  const setInteractiveDisabled = (disabled: boolean): void => {
    cancelBtn.disabled = disabled
    submitBtn.disabled = disabled
    for (const refs of refsById.values()) {
      for (const btn of refs.optionButtons.values()) btn.disabled = disabled
      if (refs.otherToggleBtn) refs.otherToggleBtn.disabled = disabled
      if (refs.customInput) refs.customInput.disabled = disabled
    }
  }

  const showBannerError = (message: string): void => {
    bannerError.textContent = message
    bannerError.hidden = false
  }

  const clearBannerError = (): void => {
    bannerError.textContent = ''
    bannerError.hidden = true
  }

  const validateRequired = (): NormalizedQuestion | null => {
    let firstMissing: NormalizedQuestion | null = null

    for (const q of payload.questions) {
      const draft = drafts.get(q.id)!
      const refs = refsById.get(q.id)!
      const answered = isQuestionAnswered(q, draft)

      if (q.required && !answered) {
        if (!firstMissing) firstMissing = q
        refs.fieldset.classList.add('paq-invalid')
        refs.errorEl.textContent =
          q.options.length === 0
            ? 'Please enter an answer.'
            : q.allowCustom
              ? 'Please select an option or enter a custom answer.'
              : 'Please select an option.'
        refs.errorEl.hidden = false
      } else {
        refs.fieldset.classList.remove('paq-invalid')
        refs.errorEl.hidden = true
        refs.errorEl.textContent = ''
      }
    }

    return firstMissing
  }

  const buildAnswersPayload = (): { answers: SubmittedAnswerMap } => {
    const answers: SubmittedAnswerMap = {}
    for (const q of payload.questions) {
      const draft = drafts.get(q.id)!
      const selected = q.options
        .map((o) => o.label)
        .filter((label) => draft.selected.has(label))

      const trimmedCustom = draft.customText.trim()
      const includeCustom =
        q.options.length === 0
          ? trimmedCustom.length > 0
          : q.multiSelect
            ? trimmedCustom.length > 0
            : draft.customActive && trimmedCustom.length > 0

      answers[q.id] = {
        selected,
        ...(includeCustom ? { customText: trimmedCustom } : {})
      }
    }
    return { answers }
  }

  const handleSubmit = async (): Promise<void> => {
    if (submitting || disposed) return
    clearBannerError()

    const firstMissing = validateRequired()
    if (firstMissing) {
      const refs = refsById.get(firstMissing.id)
      const firstControl =
        refs?.customInput && firstMissing.options.length === 0
          ? refs.customInput
          : refs?.optionButtons.values().next().value ?? refs?.customInput ?? null
      firstControl?.focus?.()
      return
    }

    submitting = true
    setInteractiveDisabled(true)
    submitBtn.textContent = 'Submitting…'

    try {
      const ok = ctx.respond ? await ctx.respond(buildAnswersPayload()) : false
      if (!disposed && ok === false) {
        submitting = false
        setInteractiveDisabled(false)
        submitBtn.textContent = 'Submit'
        showBannerError('Could not submit your response. Please try again.')
      }
    } catch (err) {
      if (!disposed) {
        submitting = false
        setInteractiveDisabled(false)
        submitBtn.textContent = 'Submit'
        showBannerError(err instanceof Error ? err.message : 'Failed to submit response.')
      }
    }
  }

  const handleCancel = async (): Promise<void> => {
    if (submitting || disposed) return
    clearBannerError()
    submitting = true
    setInteractiveDisabled(true)
    cancelBtn.textContent = 'Skipping…'

    try {
      const ok = ctx.cancel ? await ctx.cancel() : false
      if (!disposed && ok === false) {
        submitting = false
        setInteractiveDisabled(false)
        cancelBtn.textContent = 'Skip'
        showBannerError('Could not cancel this prompt. Please try again.')
      }
    } catch (err) {
      if (!disposed) {
        submitting = false
        setInteractiveDisabled(false)
        cancelBtn.textContent = 'Skip'
        showBannerError(err instanceof Error ? err.message : 'Failed to cancel prompt.')
      }
    }
  }

  submitBtn.addEventListener('click', () => {
    void handleSubmit()
  })

  cancelBtn.addEventListener('click', () => {
    void handleCancel()
  })

  const onCardKeyDown = (event: KeyboardEvent): void => {
    if (submitting || disposed) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      void handleCancel()
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      event.stopPropagation()
      void handleSubmit()
    }
  }

  card.addEventListener('keydown', onCardKeyDown)
  updateProgress()
  container.appendChild(card)

  return () => {
    disposed = true
    card.removeEventListener('keydown', onCardKeyDown)
    card.remove()
  }
}

function renderToolSummaryCard(
  container: HTMLElement,
  ctx: ChatBlockContext
): () => void {
  const card = document.createElement('div')
  card.setAttribute('role', 'region')

  // 1. Running state — subtle waiting indicator (does not duplicate interactive pending form)
  if (ctx.status === 'running') {
    card.className = 'paq-card paq-running'
    card.setAttribute('aria-label', 'Waiting for your response')

    const row = document.createElement('div')
    row.className = 'paq-running-row'

    const label = document.createElement('span')
    label.className = 'paq-running-label'

    const dot = document.createElement('span')
    dot.className = 'paq-dot paq-pulse'
    dot.setAttribute('aria-hidden', 'true')
    label.appendChild(dot)

    const argsPayload = normalizePayload(ctx.args)
    const text = document.createElement('span')
    text.textContent = argsPayload.title
      ? `Waiting for your response — ${argsPayload.title}…`
      : 'Waiting for your response…'
    label.appendChild(text)
    row.appendChild(label)

    if (argsPayload.questions.length > 0) {
      const count = document.createElement('span')
      count.className = 'paq-badge paq-badge-muted'
      count.textContent =
        argsPayload.questions.length === 1
          ? '1 question'
          : `${argsPayload.questions.length} questions`
      row.appendChild(count)
    }

    card.appendChild(row)
    container.appendChild(card)
    return () => {
      card.remove()
    }
  }

  // 2. Error or blocked state
  if (ctx.status === 'error' || ctx.status === 'blocked') {
    const isError = ctx.status === 'error'
    card.className = `paq-card paq-status${isError ? ' paq-error' : ''}`
    card.setAttribute('aria-label', isError ? 'Questions error' : 'Questions blocked')

    const head = document.createElement('div')
    head.className = 'paq-summary-head'

    const title = document.createElement('span')
    title.className = 'paq-summary-title'
    const argsPayload = normalizePayload(ctx.args)
    title.textContent = argsPayload.title ?? 'Questions'
    head.appendChild(title)

    const badge = document.createElement('span')
    badge.className = `paq-badge ${isError ? 'paq-badge-err' : 'paq-badge-muted'}`
    badge.textContent = isError ? 'Error' : 'Blocked'
    head.appendChild(badge)

    card.appendChild(head)

    const note = document.createElement('p')
    note.className = 'paq-muted-note'
    note.textContent = isError
      ? 'Could not complete interactive questions.'
      : 'Questions prompt was blocked.'
    card.appendChild(note)

    container.appendChild(card)
    return () => {
      card.remove()
    }
  }

  // 3. Done / historical summary state
  const details = normalizeDetails(ctx.details, ctx.args)

  if (!details) {
    card.className = 'paq-card paq-summary'
    const head = document.createElement('div')
    head.className = 'paq-summary-head'
    const title = document.createElement('span')
    title.className = 'paq-summary-title'
    title.textContent = 'Questions'
    const badge = document.createElement('span')
    badge.className = 'paq-badge paq-badge-muted'
    badge.textContent = 'Done'
    head.appendChild(title)
    head.appendChild(badge)
    card.appendChild(head)
    container.appendChild(card)
    return () => {
      card.remove()
    }
  }

  if (details.cancelled) {
    card.className = 'paq-card paq-summary paq-cancelled'
    card.setAttribute('aria-label', details.title ? `${details.title} (cancelled)` : 'Questions cancelled')

    const head = document.createElement('div')
    head.className = 'paq-summary-head'

    const title = document.createElement('span')
    title.className = 'paq-summary-title'
    title.textContent = details.title ?? 'Questions'
    head.appendChild(title)

    const badge = document.createElement('span')
    badge.className = 'paq-badge paq-badge-muted'
    badge.textContent = 'Skipped / cancelled'
    head.appendChild(badge)

    card.appendChild(head)

    if (details.unavailableReason) {
      const note = document.createElement('p')
      note.className = 'paq-muted-note'
      note.textContent = `Interactive prompt unavailable (${details.unavailableReason}).`
      card.appendChild(note)
    } else if (details.questions.length > 0) {
      const note = document.createElement('p')
      note.className = 'paq-muted-note'
      note.textContent =
        details.questions.length === 1
          ? details.questions[0]!.question
          : `${details.questions.length} questions skipped.`
      card.appendChild(note)
    }

    container.appendChild(card)
    return () => {
      card.remove()
    }
  }

  // Answered summary card
  card.className = 'paq-card paq-summary paq-answered'
  card.setAttribute('aria-label', details.title ?? 'Answered questions')

  const head = document.createElement('div')
  head.className = 'paq-summary-head'

  const title = document.createElement('span')
  title.className = 'paq-summary-title'
  title.textContent =
    details.title ?? (details.answers.length === 1 ? 'Question answered' : 'Questions answered')
  head.appendChild(title)

  const badge = document.createElement('span')
  badge.className = 'paq-badge paq-badge-ok'
  badge.appendChild(createCheckSvg(10))
  const badgeText = document.createElement('span')
  const answeredCount = details.answers.filter((a) => a.values.length > 0).length
  badgeText.textContent =
    details.answers.length <= 1 ? 'Answered' : `${answeredCount}/${details.answers.length} answered`
  badge.appendChild(badgeText)
  head.appendChild(badge)

  card.appendChild(head)

  const itemsToRender: QuestionAnswer[] =
    details.answers.length > 0
      ? details.answers
      : details.questions.map((q) => ({
          questionId: q.id,
          ...(q.header ? { header: q.header } : {}),
          question: q.question,
          selected: [],
          values: []
        }))

  if (itemsToRender.length > 0) {
    const list = document.createElement('div')
    list.className = 'paq-summary-list'

    for (const item of itemsToRender) {
      const row = document.createElement('div')
      row.className = 'paq-summary-item'

      const qRow = document.createElement('div')
      qRow.className = 'paq-summary-q'

      if (item.header) {
        const chip = document.createElement('span')
        chip.className = 'paq-topic-chip'
        chip.textContent = item.header
        qRow.appendChild(chip)
      }

      const qText = document.createElement('span')
      qText.className = 'paq-summary-q-text'
      qText.textContent = item.question
      qRow.appendChild(qText)
      row.appendChild(qRow)

      const ansWrap = document.createElement('div')
      ansWrap.className = 'paq-summary-answers'

      if (item.selected.length === 0 && !item.customText) {
        const skipped = document.createElement('span')
        skipped.className = 'paq-hint-tag'
        skipped.textContent = 'Skipped'
        ansWrap.appendChild(skipped)
      } else {
        for (const label of item.selected) {
          const chip = document.createElement('span')
          chip.className = 'paq-answer-chip'
          chip.textContent = label
          ansWrap.appendChild(chip)
        }
        if (item.customText) {
          const textEl = document.createElement('span')
          textEl.className =
            item.selected.length > 0 ? 'paq-answer-chip' : 'paq-answer-text'
          textEl.textContent = item.customText
          ansWrap.appendChild(textEl)
        }
      }

      row.appendChild(ansWrap)
      list.appendChild(row)
    }

    card.appendChild(list)
  }

  container.appendChild(card)
  return () => {
    card.remove()
  }
}

export function mount(container: HTMLElement, ctx: ChatBlockContext): () => void {
  const releaseStyles = acquireStyles()

  let innerCleanup: () => void
  if (ctx.mode === 'pending') {
    innerCleanup = renderPendingCard(container, ctx)
  } else if (ctx.mode === 'tool') {
    innerCleanup = renderToolSummaryCard(container, ctx)
  } else {
    // Defensive fallback for `custom` mode
    innerCleanup = renderToolSummaryCard(container, {
      ...ctx,
      mode: 'tool',
      status: 'done',
      details: ctx.customData ?? ctx.details
    })
  }

  return () => {
    innerCleanup()
    releaseStyles()
  }
}

export default mount
