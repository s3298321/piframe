/**
 * Standard Pi + piframe extension entry for `piframe-ask-questions`.
 *
 * Self-contained with zero runtime npm dependencies so it works identically in:
 * - piframe desktop app (rich inline chat block via `ctx.ui.piframe.requestChatBlock`)
 * - vanilla `pi` TUI (sequential interactive fallback via `ctx.ui.select` / `input` / `confirm`)
 * - headless / print / non-interactive sessions (clear informative message)
 */

export const ASK_QUESTIONS_TOOL_NAME = 'ask_questions'
export const ASK_QUESTIONS_REQUEST_TYPE = 'ask_questions.prompt'

export interface RawQuestionOptionObject {
  label: string
  description?: string
}

export type RawQuestionOption = string | RawQuestionOptionObject

export interface RawQuestionInput {
  id?: string
  header?: string
  question: string
  options?: RawQuestionOption[]
  multiSelect?: boolean
  allowCustom?: boolean
  placeholder?: string
  required?: boolean
}

export interface AskQuestionsParams {
  title?: string
  description?: string
  questions: RawQuestionInput[]
}

export interface NormalizedOption {
  label: string
  description?: string
}

export interface NormalizedQuestion {
  id: string
  header?: string
  question: string
  options: NormalizedOption[]
  multiSelect: boolean
  allowCustom: boolean
  placeholder?: string
  required: boolean
}

export interface AskQuestionsPromptPayload {
  title?: string
  description?: string
  questions: NormalizedQuestion[]
}

export interface RawSubmittedAnswer {
  selected?: string[]
  customText?: string
  skipped?: boolean
}

export interface AskQuestionsResponsePayload {
  answers?: Record<string, RawSubmittedAnswer | string | string[]>
}

export interface QuestionAnswer {
  questionId: string
  header?: string
  question: string
  selected: string[]
  customText?: string
  skipped?: boolean
  values: string[]
}

export interface AskQuestionsToolDetails {
  title?: string
  description?: string
  questions: NormalizedQuestion[]
  answers: QuestionAnswer[]
  cancelled: boolean
  unavailableReason?: string
}

export interface PiframeSessionUiHook {
  readonly apiVersion?: number
  readonly sessionId?: string
  requestChatBlock?: <T = unknown>(options: {
    requestType: string
    toolCallId?: string
    payload?: unknown
    signal?: AbortSignal
  }) => Promise<{ cancelled?: boolean; value?: T }>
}

export interface PiExtensionUIContext {
  select?: (
    title: string,
    options: string[],
    opts?: { signal?: AbortSignal; timeout?: number }
  ) => Promise<string | undefined>
  input?: (
    title: string,
    placeholder?: string,
    opts?: { signal?: AbortSignal; timeout?: number }
  ) => Promise<string | undefined>
  confirm?: (
    title: string,
    message: string,
    opts?: { signal?: AbortSignal; timeout?: number }
  ) => Promise<boolean>
  notify?: (message: string, type?: 'info' | 'warning' | 'error') => void
  readonly piframe?: PiframeSessionUiHook
}

export interface PiToolExecutionContext {
  hasUI?: boolean
  mode?: string
  ui?: PiExtensionUIContext
}

export interface PiToolTextContent {
  type: 'text'
  text: string
}

export interface PiToolResult<TDetails = unknown> {
  content: PiToolTextContent[]
  details: TDetails
}

export interface PiToolDefinition<TParams = unknown, TDetails = unknown> {
  name: string
  label: string
  description: string
  promptSnippet?: string
  promptGuidelines?: string[]
  parameters: Record<string, unknown>
  annotations?: {
    readOnlyHint?: boolean
    destructiveHint?: boolean
    idempotentHint?: boolean
    openWorldHint?: boolean
  }
  executionMode?: 'sequential' | 'parallel'
  execute: (
    toolCallId: string,
    params: TParams,
    signal: AbortSignal | undefined,
    onUpdate: ((partialResult: PiToolResult<TDetails>) => void) | undefined,
    ctx: PiToolExecutionContext
  ) => Promise<PiToolResult<TDetails>>
}

export interface PiExtensionAPI {
  registerTool?: (tool: PiToolDefinition<any, any>) => void
  registerCommand?: (
    name: string,
    options: {
      description?: string
      handler: (args: string, ctx: PiToolExecutionContext) => Promise<void> | void
    }
  ) => void
}

/**
 * Plain JSON Schema (Draft 2020-12 / Draft 7 compatible) validated directly by
 * `@earendil-works/pi-schema` with zero runtime dependencies.
 */
export const ASK_QUESTIONS_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  required: ['questions'],
  properties: {
    title: {
      type: 'string',
      description: 'Optional short heading displayed above the questions card.'
    },
    description: {
      type: 'string',
      description: 'Optional brief context or instructions shown below the title.'
    },
    questions: {
      type: 'array',
      minItems: 1,
      description: 'One or more structured questions to ask the user in a single turn.',
      items: {
        type: 'object',
        required: ['question'],
        properties: {
          id: {
            type: 'string',
            description: 'Optional stable identifier for this question (defaults to q1, q2, ...).'
          },
          header: {
            type: 'string',
            description: 'Optional short topic chip or label (e.g. "Scope", "Framework").'
          },
          question: {
            type: 'string',
            minLength: 1,
            description: 'The question text to present to the user.'
          },
          options: {
            type: 'array',
            description:
              'Optional selectable choices (strings or { label, description } objects). Omit or leave empty for a free-text question.',
            items: {
              anyOf: [
                { type: 'string', minLength: 1 },
                {
                  type: 'object',
                  required: ['label'],
                  properties: {
                    label: {
                      type: 'string',
                      minLength: 1,
                      description: 'Concise display label for the option.'
                    },
                    description: {
                      type: 'string',
                      description: 'Optional brief explanation of this choice.'
                    }
                  }
                }
              ]
            }
          },
          multiSelect: {
            type: 'boolean',
            description: 'Allow choosing multiple options (default: false).'
          },
          allowCustom: {
            type: 'boolean',
            description:
              'Allow typing a custom "Other" answer in addition to preset options (default: true when options are provided).'
          },
          placeholder: {
            type: 'string',
            description: 'Placeholder text for the free-text or custom "Other" input.'
          },
          required: {
            type: 'boolean',
            description: 'Whether an answer is required before submitting (default: true).'
          }
        }
      }
    }
  }
}

const CUSTOM_CHOICE_LABEL = 'Other (type custom answer)…'
const SKIP_CHOICE_LABEL = 'Skip (optional)'
const INFO_SUMMARY =
  'piframe-ask-questions: Provides the ask_questions tool for structured interactive Q&A inline in piframe chat, with automatic TUI fallback in vanilla pi.'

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
  const normalized: NormalizedOption[] = []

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
    normalized.push(description ? { label, description } : { label })
  }

  return normalized
}

export function normalizeAskQuestionsParams(raw: unknown): AskQuestionsPromptPayload {
  if (!isRecord(raw)) {
    return { questions: [] }
  }

  const title = trimNonEmpty(raw.title)
  const description = trimNonEmpty(raw.description)
  const rawQuestions = Array.isArray(raw.questions) ? raw.questions : []

  const usedIds = new Set<string>()
  const questions: NormalizedQuestion[] = []

  for (let index = 0; index < rawQuestions.length; index += 1) {
    const item = rawQuestions[index]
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
    const multiSelect = hasOptions
      ? item.multiSelect === true || item.kind === 'multiple'
      : false
    const allowCustom = hasOptions ? item.allowCustom !== false : true
    const required = item.required !== false

    questions.push({
      id: uniqueId,
      ...(header ? { header } : {}),
      question: questionText,
      options,
      multiSelect,
      allowCustom,
      ...(placeholder ? { placeholder } : {}),
      required
    })
  }

  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    questions
  }
}

function normalizeSingleAnswerEntry(
  question: NormalizedQuestion,
  rawEntry: unknown
): QuestionAnswer {
  let selected: string[] = []
  let customText: string | undefined
  let skipped = false

  if (typeof rawEntry === 'string') {
    const trimmed = trimNonEmpty(rawEntry)
    if (trimmed) {
      if (question.options.some((opt) => opt.label === trimmed)) {
        selected = [trimmed]
      } else {
        customText = trimmed
      }
    }
  } else if (Array.isArray(rawEntry)) {
    const optionLabels = new Set(question.options.map((opt) => opt.label))
    const customParts: string[] = []
    for (const entry of rawEntry) {
      const trimmed = trimNonEmpty(entry)
      if (!trimmed) continue
      if (optionLabels.has(trimmed)) {
        if (!selected.includes(trimmed)) selected.push(trimmed)
      } else {
        customParts.push(trimmed)
      }
    }
    if (customParts.length > 0) {
      customText = customParts.join(', ')
    }
  } else if (isRecord(rawEntry)) {
    if (rawEntry.skipped === true) {
      skipped = true
    } else {
      if (Array.isArray(rawEntry.selected)) {
        for (const entry of rawEntry.selected) {
          const trimmed = trimNonEmpty(entry)
          if (trimmed && !selected.includes(trimmed)) {
            selected.push(trimmed)
          }
        }
      }
      customText = trimNonEmpty(rawEntry.customText) ?? trimNonEmpty(rawEntry.text)
    }
  }

  if (!question.multiSelect && selected.length > 1) {
    selected = [selected[0]!]
  }

  const values = skipped ? [] : [...selected, ...(customText ? [customText] : [])]

  return {
    questionId: question.id,
    ...(question.header ? { header: question.header } : {}),
    question: question.question,
    selected: skipped ? [] : selected,
    ...(skipped ? { skipped: true } : customText ? { customText } : {}),
    values
  }
}

export function parseSubmittedAnswers(
  questions: readonly NormalizedQuestion[],
  rawValue: unknown
): QuestionAnswer[] {
  const answerMap: Record<string, unknown> = {}

  if (isRecord(rawValue)) {
    if (isRecord(rawValue.answers)) {
      Object.assign(answerMap, rawValue.answers)
    } else if (Array.isArray(rawValue.answers)) {
      for (const item of rawValue.answers) {
        if (isRecord(item) && typeof item.questionId === 'string') {
          answerMap[item.questionId] = item
        }
      }
    } else {
      Object.assign(answerMap, rawValue)
    }
  }

  return questions.map((question) => normalizeSingleAnswerEntry(question, answerMap[question.id]))
}

export function formatAnswersSummary(
  payload: AskQuestionsPromptPayload,
  answers: readonly QuestionAnswer[],
  cancelled: boolean,
  unavailableReason?: string
): string {
  if (unavailableReason) {
    const lines = [
      `Interactive user input is unavailable (${unavailableReason}).`,
      'Ask the user directly in a normal message or proceed with reasonable defaults.',
      '',
      'Unanswered questions:'
    ]
    payload.questions.forEach((q, idx) => {
      const prefix = q.header ? `[${q.header}] ` : ''
      lines.push(`${idx + 1}. ${prefix}${q.question}`)
    })
    return lines.join('\n')
  }

  if (cancelled) {
    return payload.title
      ? `User cancelled "${payload.title}" without submitting answers.`
      : 'User cancelled the questions without submitting answers.'
  }

  const lines: string[] = [
    payload.title ? `User answered "${payload.title}":` : 'User answered the questions:',
    ''
  ]

  answers.forEach((ans, idx) => {
    const headerPrefix = ans.header ? `[${ans.header}] ` : ''
    lines.push(`${idx + 1}. **${headerPrefix}${ans.question}**`)
    if (ans.skipped) {
      lines.push('   - Answer: (skipped)')
    } else if (ans.selected.length > 0 && ans.customText) {
      lines.push(`   - Selected: ${ans.selected.join(', ')}`)
      lines.push(`   - Other: ${ans.customText}`)
    } else if (ans.selected.length > 0) {
      lines.push(`   - Answer: ${ans.selected.join(', ')}`)
    } else if (ans.customText) {
      lines.push(`   - Answer: ${ans.customText}`)
    } else {
      lines.push('   - Answer: (skipped)')
    }
  })

  return lines.join('\n')
}

function buildCancelledResult(
  payload: AskQuestionsPromptPayload,
  unavailableReason?: string
): PiToolResult<AskQuestionsToolDetails> {
  return {
    content: [
      {
        type: 'text',
        text: formatAnswersSummary(payload, [], true, unavailableReason)
      }
    ],
    details: {
      ...(payload.title ? { title: payload.title } : {}),
      ...(payload.description ? { description: payload.description } : {}),
      questions: payload.questions,
      answers: [],
      cancelled: true,
      ...(unavailableReason ? { unavailableReason } : {})
    }
  }
}

function buildAnsweredResult(
  payload: AskQuestionsPromptPayload,
  answers: QuestionAnswer[]
): PiToolResult<AskQuestionsToolDetails> {
  return {
    content: [
      {
        type: 'text',
        text: formatAnswersSummary(payload, answers, false)
      }
    ],
    details: {
      ...(payload.title ? { title: payload.title } : {}),
      ...(payload.description ? { description: payload.description } : {}),
      questions: payload.questions,
      answers,
      cancelled: false
    }
  }
}

async function requestWithAbort<T>(
  promise: Promise<{ cancelled?: boolean; value?: T }>,
  signal?: AbortSignal
): Promise<{ cancelled?: boolean; value?: T }> {
  if (!signal) return promise
  if (signal.aborted) return { cancelled: true }

  return new Promise<{ cancelled?: boolean; value?: T }>((resolve, reject) => {
    const onAbort = (): void => {
      resolve({ cancelled: true })
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (res) => {
        signal.removeEventListener('abort', onAbort)
        resolve(res)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

function formatTuiPromptTitle(
  question: NormalizedQuestion,
  index: number,
  total: number,
  cardTitle?: string
): string {
  const parts: string[] = []
  if (total > 1) parts.push(`[${index + 1}/${total}]`)
  if (question.header) parts.push(`${question.header}:`)
  else if (index === 0 && cardTitle) parts.push(`${cardTitle} —`)
  parts.push(question.question)
  return parts.join(' ')
}

function formatOptionChoice(opt: NormalizedOption): string {
  return opt.description ? `${opt.label} — ${opt.description}` : opt.label
}

async function askQuestionViaTui(
  ui: PiExtensionUIContext,
  question: NormalizedQuestion,
  index: number,
  total: number,
  cardTitle: string | undefined,
  signal: AbortSignal | undefined
): Promise<{ cancelled: true } | { cancelled: false; answer: QuestionAnswer }> {
  if (signal?.aborted) return { cancelled: true }

  const promptTitle = formatTuiPromptTitle(question, index, total, cardTitle)
  const opts = signal ? { signal } : undefined

  // 1. Free-text question (no options)
  if (question.options.length === 0) {
    if (typeof ui.input !== 'function') return { cancelled: true }
    const placeholder = question.placeholder ?? (question.required ? 'Type your answer…' : 'Type your answer (leave empty to skip)…')

    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (signal?.aborted) return { cancelled: true }
      const title = attempt === 0 ? promptTitle : `${promptTitle} (required)`
      const text = await ui.input(title, placeholder, opts)
      if (signal?.aborted || text === undefined) return { cancelled: true }
      const trimmed = text.trim()
      if (trimmed.length > 0 || !question.required) {
        return {
          cancelled: false,
          answer: {
            questionId: question.id,
            ...(question.header ? { header: question.header } : {}),
            question: question.question,
            selected: [],
            ...(trimmed ? { customText: trimmed } : {}),
            values: trimmed ? [trimmed] : []
          }
        }
      }
    }
    return { cancelled: true }
  }

  // 2. Fallback when `select` is absent (binary confirm or text input)
  if (typeof ui.select !== 'function') {
    if (
      question.options.length === 2 &&
      !question.multiSelect &&
      !question.allowCustom &&
      typeof ui.confirm === 'function'
    ) {
      const confirmed = await ui.confirm(
        promptTitle,
        `Confirm for "${question.options[0]!.label}", cancel for "${question.options[1]!.label}"`,
        opts
      )
      if (signal?.aborted) return { cancelled: true }
      const chosen = confirmed ? question.options[0]!.label : question.options[1]!.label
      return {
        cancelled: false,
        answer: {
          questionId: question.id,
          ...(question.header ? { header: question.header } : {}),
          question: question.question,
          selected: [chosen],
          values: [chosen]
        }
      }
    }

    if (typeof ui.input === 'function') {
      const optionHint = question.options.map((o) => o.label).join(' / ')
      const text = await ui.input(
        promptTitle,
        question.placeholder ?? `Choices: ${optionHint}`,
        opts
      )
      if (signal?.aborted || text === undefined) return { cancelled: true }
      const parsed = normalizeSingleAnswerEntry(
        question,
        question.multiSelect
          ? text
              .split(',')
              .map((part) => part.trim())
              .filter(Boolean)
          : text
      )
      return { cancelled: false, answer: parsed }
    }

    return { cancelled: true }
  }

  // 3. Single-select with `ui.select`
  if (!question.multiSelect) {
    const choiceToLabel = new Map<string, string>()
    const choices: string[] = []
    for (const opt of question.options) {
      let display = formatOptionChoice(opt)
      if (choiceToLabel.has(display)) {
        display = `${display} (${choices.length + 1})`
      }
      choiceToLabel.set(display, opt.label)
      choices.push(display)
    }

    if (question.allowCustom && typeof ui.input === 'function') {
      choices.push(CUSTOM_CHOICE_LABEL)
    }
    if (!question.required) {
      choices.push(SKIP_CHOICE_LABEL)
    }

    const picked = await ui.select(promptTitle, choices, opts)
    if (signal?.aborted || picked === undefined) return { cancelled: true }

    if (picked === SKIP_CHOICE_LABEL) {
      return {
        cancelled: false,
        answer: {
          questionId: question.id,
          ...(question.header ? { header: question.header } : {}),
          question: question.question,
          selected: [],
          values: []
        }
      }
    }

    if (picked === CUSTOM_CHOICE_LABEL && typeof ui.input === 'function') {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (signal?.aborted) return { cancelled: true }
        const customTitle = attempt === 0 ? promptTitle : `${promptTitle} (required)`
        const custom = await ui.input(
          customTitle,
          question.placeholder ?? 'Enter custom answer…',
          opts
        )
        if (signal?.aborted || custom === undefined) return { cancelled: true }
        const trimmed = custom.trim()
        if (trimmed.length > 0 || !question.required) {
          return {
            cancelled: false,
            answer: {
              questionId: question.id,
              ...(question.header ? { header: question.header } : {}),
              question: question.question,
              selected: [],
              ...(trimmed ? { customText: trimmed } : {}),
              values: trimmed ? [trimmed] : []
            }
          }
        }
      }
      return { cancelled: true }
    }

    const label = choiceToLabel.get(picked) ?? picked
    return {
      cancelled: false,
      answer: {
        questionId: question.id,
        ...(question.header ? { header: question.header } : {}),
        question: question.question,
        selected: [label],
        values: [label]
      }
    }
  }

  // 4. Multi-select toggle loop with `ui.select`
  const selectedLabels = new Set<string>()
  let customText: string | undefined
  const maxSteps = Math.max(50, (question.options.length + 5) * 4)

  for (let step = 0; step < maxSteps; step += 1) {
    if (signal?.aborted) return { cancelled: true }

    const choiceToLabel = new Map<string, string>()
    const choices: string[] = []

    for (const opt of question.options) {
      const mark = selectedLabels.has(opt.label) ? '[x]' : '[ ]'
      let display = `${mark} ${formatOptionChoice(opt)}`
      if (choiceToLabel.has(display)) {
        display = `${display} (${choices.length + 1})`
      }
      choiceToLabel.set(display, opt.label)
      choices.push(display)
    }

    const customDisplay = customText ? `[x] Other: ${customText}` : CUSTOM_CHOICE_LABEL
    if (question.allowCustom && typeof ui.input === 'function') {
      choices.push(customDisplay)
    }

    const count = selectedLabels.size + (customText ? 1 : 0)
    const canFinish = !question.required || count > 0
    const doneLabel =
      count > 0 ? `✓ Done (${count} selected)` : SKIP_CHOICE_LABEL
    if (canFinish) {
      choices.push(doneLabel)
    }

    const picked = await ui.select(`${promptTitle} (select multiple)`, choices, opts)
    if (signal?.aborted || picked === undefined) return { cancelled: true }

    if (canFinish && picked === doneLabel) {
      const orderedSelected = question.options
        .map((o) => o.label)
        .filter((label) => selectedLabels.has(label))
      const values = [...orderedSelected, ...(customText ? [customText] : [])]
      return {
        cancelled: false,
        answer: {
          questionId: question.id,
          ...(question.header ? { header: question.header } : {}),
          question: question.question,
          selected: orderedSelected,
          ...(customText ? { customText } : {}),
          values
        }
      }
    }

    if (question.allowCustom && picked === customDisplay && typeof ui.input === 'function') {
      const entered = await ui.input(
        promptTitle,
        question.placeholder ?? 'Enter custom answer (leave empty to clear)…',
        opts
      )
      if (signal?.aborted) return { cancelled: true }
      if (entered !== undefined) {
        customText = trimNonEmpty(entered)
      }
      continue
    }

    const toggled = choiceToLabel.get(picked)
    if (toggled) {
      if (selectedLabels.has(toggled)) {
        selectedLabels.delete(toggled)
      } else {
        selectedLabels.add(toggled)
      }
    }
  }

  return { cancelled: true }
}

function hasInteractiveTuiMethods(ui: PiExtensionUIContext | undefined): ui is PiExtensionUIContext {
  if (!ui) return false
  return (
    typeof ui.select === 'function' ||
    typeof ui.input === 'function' ||
    typeof ui.confirm === 'function'
  )
}

export function createAskQuestionsToolDefinition(): PiToolDefinition<
  AskQuestionsParams,
  AskQuestionsToolDetails
> {
  return {
    name: ASK_QUESTIONS_TOOL_NAME,
    label: 'Ask Questions',
    description:
      'Ask the user related clarifying questions (free text, single choice, or multiple choice; choice questions automatically allow a custom answer) and wait for their answers. The app shows them one at a time, so do not repeat the questions in chat prose.',
    promptSnippet:
      'Ask the user structured clarifying questions (text, single choice, or multiple choice) one at a time when user input is needed.',
    promptGuidelines: [
      'Use ask_questions when you need structured decisions, preferences, or clarifications from the user before proceeding.',
      'The app shows questions one at a time in a wizard, so do not repeat the questions in chat prose.',
      'Batch related clarifying questions into one ask_questions call rather than making several sequential calls.',
      'Provide concise, concrete options when choices are known; omit options for open-ended free-text questions.'
    ],
    parameters: ASK_QUESTIONS_PARAMETERS,
    annotations: {
      readOnlyHint: true,
      idempotentHint: false
    },
    executionMode: 'sequential',
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const payload = normalizeAskQuestionsParams(params)
      if (payload.questions.length === 0) {
        throw new Error('ask_questions requires at least one question with non-empty text.')
      }

      if (signal?.aborted) {
        return buildCancelledResult(payload)
      }

      // 1. piframe inline chat block mode
      const requestChatBlock = ctx?.ui?.piframe?.requestChatBlock
      if (typeof requestChatBlock === 'function') {
        const response = await requestWithAbort(
          requestChatBlock<AskQuestionsResponsePayload>({
            requestType: ASK_QUESTIONS_REQUEST_TYPE,
            toolCallId,
            payload,
            signal
          }),
          signal
        )

        if (signal?.aborted || response?.cancelled || response?.value === undefined) {
          return buildCancelledResult(payload)
        }

        const answers = parseSubmittedAnswers(payload.questions, response.value)
        return buildAnsweredResult(payload, answers)
      }

      // 2. Headless / non-interactive fallback
      if (ctx?.hasUI === false || !hasInteractiveTuiMethods(ctx?.ui)) {
        return buildCancelledResult(
          payload,
          'no interactive UI context is available in this session'
        )
      }

      // 3. Vanilla Pi TUI sequential fallback
      const answers: QuestionAnswer[] = []
      for (let i = 0; i < payload.questions.length; i += 1) {
        const outcome = await askQuestionViaTui(
          ctx.ui,
          payload.questions[i]!,
          i,
          payload.questions.length,
          payload.title,
          signal
        )
        if (outcome.cancelled) {
          return buildCancelledResult(payload)
        }
        answers.push(outcome.answer)
      }

      return buildAnsweredResult(payload, answers)
    }
  }
}

export default function piframeAskQuestionsExtension(pi: PiExtensionAPI): void {
  if (typeof pi?.registerTool === 'function') {
    pi.registerTool(createAskQuestionsToolDefinition())
  }
  if (typeof pi?.registerCommand === 'function') {
    pi.registerCommand('ask-questions', {
      description: 'Show information about the piframe-ask-questions interactive question tool',
      handler: (_args, ctx) => {
        ctx?.ui?.notify?.(INFO_SUMMARY, 'info')
      }
    })
  }
}
