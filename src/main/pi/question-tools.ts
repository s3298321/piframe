/**
 * Interactive ask-user-questions tool (`ask_questions`), validation, formatting,
 * and persisted session-record reconstruction.
 */

import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { type Static, Type } from 'typebox'
import type {
  UserQuestion,
  UserQuestionAnswer,
  UserQuestionAnswers,
  UserQuestionBatch,
  UserQuestionKind,
  UserQuestionOption,
  UserQuestionRecord
} from '../../shared/types'

export const ASK_QUESTIONS_TOOL_NAME = 'ask_questions'

const MAX_QUESTIONS_PER_BATCH = 3
const MAX_OPTIONS_PER_QUESTION = 12
const MIN_OPTIONS_PER_QUESTION = 2
const MAX_ID_LENGTH = 80
const MAX_PROMPT_LENGTH = 1500
const MAX_OPTION_LABEL_LENGTH = 500
const MAX_ANSWER_TEXT_LENGTH = 2500

const questionOptionSchema = Type.Object(
  {
    id: Type.String({ description: 'Unique option identifier within this question.' }),
    label: Type.String({ description: 'Human-readable option label shown to the user.' })
  },
  { additionalProperties: false }
)

const questionKindSchema = Type.Unsafe<UserQuestionKind>({
  type: 'string',
  enum: ['text', 'single', 'multiple'],
  description:
    'Question type: "text" for free-form text, "single" for single choice, or "multiple" for multiple choice. Choice questions automatically include a custom-answer input.'
})

const questionItemSchema = Type.Object(
  {
    id: Type.String({ description: 'Unique question identifier within this batch.' }),
    prompt: Type.String({ description: 'Clear question prompt shown to the user.' }),
    kind: questionKindSchema,
    options: Type.Optional(
      Type.Array(questionOptionSchema, {
        minItems: MIN_OPTIONS_PER_QUESTION,
        maxItems: MAX_OPTIONS_PER_QUESTION,
        description: 'Answer choices (required for "single" and "multiple" questions; 2 to 12 options).'
      })
    )
  },
  { additionalProperties: false }
)

export const askQuestionsSchema = Type.Object(
  {
    questions: Type.Array(questionItemSchema, {
      minItems: 1,
      maxItems: MAX_QUESTIONS_PER_BATCH,
      description: '1 to 3 related questions to ask the user.'
    })
  },
  { additionalProperties: false }
)

export type AskQuestionsInput = Static<typeof askQuestionsSchema>

export interface AskQuestionsToolDetails {
  kind: 'user_questions'
  batch: UserQuestionBatch
  response: UserQuestionAnswers
}

export interface AskQuestionsResolution {
  text: string
  response: UserQuestionAnswers
}

function isBoundedString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max
}

function hasDistinctStrings(items: readonly string[]): boolean {
  return new Set(items).size === items.length
}

/**
 * Validate raw `ask_questions` arguments and construct a normalized `UserQuestionBatch`.
 */
export function validateQuestionBatch(raw: unknown, batchId: string): UserQuestionBatch {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_QUESTIONS_PER_BATCH) {
    throw new Error('Ask 1–3 questions at a time.')
  }

  const questions: UserQuestion[] = raw.map((item) => {
    if (!item || typeof item !== 'object') {
      throw new Error('Invalid question.')
    }
    const q = item as { id?: unknown; prompt?: unknown; kind?: unknown; options?: unknown }
    if (
      !isBoundedString(q.id, MAX_ID_LENGTH) ||
      !isBoundedString(q.prompt, MAX_PROMPT_LENGTH) ||
      (q.kind !== 'text' && q.kind !== 'single' && q.kind !== 'multiple')
    ) {
      throw new Error('Invalid question.')
    }

    if (q.kind === 'text') {
      return { id: q.id, prompt: q.prompt, kind: 'text' }
    }

    if (
      !Array.isArray(q.options) ||
      q.options.length < MIN_OPTIONS_PER_QUESTION ||
      q.options.length > MAX_OPTIONS_PER_QUESTION
    ) {
      throw new Error('Give each choice a unique ID and label.')
    }

    const options: UserQuestionOption[] = q.options.map((rawOpt) => {
      if (!rawOpt || typeof rawOpt !== 'object') {
        throw new Error('Give each choice a unique ID and label.')
      }
      const opt = rawOpt as { id?: unknown; label?: unknown }
      if (
        !isBoundedString(opt.id, MAX_ID_LENGTH) ||
        !isBoundedString(opt.label, MAX_OPTION_LABEL_LENGTH)
      ) {
        throw new Error('Give each choice a unique ID and label.')
      }
      return { id: opt.id, label: opt.label }
    })

    if (!hasDistinctStrings(options.map((o) => o.id))) {
      throw new Error('Give each choice a unique ID and label.')
    }

    return { id: q.id, prompt: q.prompt, kind: q.kind, options }
  })

  if (!hasDistinctStrings(questions.map((q) => q.id))) {
    throw new Error('Question IDs must be unique within a batch.')
  }

  return { id: batchId, questions }
}

/**
 * Validate a single user answer against its question and format it as plain text for the model.
 */
export function formatQuestionAnswer(question: UserQuestion, answer: UserQuestionAnswer): string {
  if (!answer || typeof answer !== 'object' || answer.id !== question.id) {
    throw new Error('Choose an answer for this question.')
  }

  const keys = Object.keys(answer)
  if (answer.skipped === true && keys.every((k) => k === 'id' || k === 'skipped')) {
    return `${question.prompt}\nSkipped. Use your judgment and state any assumptions.`
  }

  const selected = answer.selected ?? []
  const text = answer.text?.trim() ?? ''
  if (
    keys.some((k) => k !== 'id' && k !== 'selected' && k !== 'text') ||
    !Array.isArray(selected) ||
    selected.length > MAX_OPTIONS_PER_QUESTION ||
    !hasDistinctStrings(selected) ||
    selected.some((id) => !question.options?.some((opt) => opt.id === id)) ||
    (question.kind === 'single' && selected.length + Number(Boolean(text)) > 1) ||
    text.length > MAX_ANSWER_TEXT_LENGTH ||
    (!text && selected.length === 0)
  ) {
    throw new Error(`Check the answer to “${question.prompt}”.`)
  }

  const labels = selected.map((id) => question.options!.find((opt) => opt.id === id)!.label)
  return `${question.prompt}\n${[...labels, text].filter(Boolean).join('; ')}`
}

/**
 * Validate a complete response to a question batch and format it for the model.
 */
export function validateAndFormatQuestionAnswers(
  batch: UserQuestionBatch,
  response: UserQuestionAnswers
): string {
  if (
    !response ||
    typeof response !== 'object' ||
    response.batchId !== batch.id ||
    !Array.isArray(response.answers) ||
    response.answers.length > MAX_QUESTIONS_PER_BATCH ||
    Object.keys(response).some((k) => k !== 'batchId' && k !== 'skip' && k !== 'answers') ||
    (response.skip !== undefined && typeof response.skip !== 'boolean') ||
    (response.skip && response.answers.length > 0)
  ) {
    throw new Error('Invalid question response.')
  }

  if (response.skip === true) {
    return 'Skip these questions. Use your judgment and state any assumptions.'
  }

  if (response.answers.length !== batch.questions.length) {
    throw new Error('Answer or skip each question.')
  }

  return batch.questions
    .map((question) => {
      const answer = response.answers.find((entry) => entry?.id === question.id)
      return formatQuestionAnswer(question, answer!)
    })
    .join('\n\n')
}

/**
 * Format any already-confirmed partial answers when a normal chat message supersedes the form.
 */
export function formatPartialQuestionAnswers(
  batch: UserQuestionBatch,
  answers: readonly UserQuestionAnswer[]
): { response: UserQuestionAnswers; text: string } | null {
  if (answers.length === 0) return null
  const kept = answers.slice(0, batch.questions.length)
  const text = kept
    .map((answer, index) => formatQuestionAnswer(batch.questions[index]!, answer))
    .join('\n\n')
  return {
    response: { batchId: batch.id, answers: [...kept] },
    text
  }
}

function sanitizePersistedAnswer(raw: unknown): UserQuestionAnswer | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  if (typeof obj.id !== 'string' || !obj.id) return null
  if (obj.skipped === true) {
    return { id: obj.id, skipped: true }
  }
  const result: UserQuestionAnswer = { id: obj.id }
  if (Array.isArray(obj.selected)) {
    const selected = obj.selected.filter((item): item is string => typeof item === 'string')
    if (selected.length > 0) result.selected = selected
  }
  if (typeof obj.text === 'string' && obj.text.length > 0) {
    result.text = obj.text
  }
  return result
}

/**
 * Reconstruct a persisted `UserQuestionRecord` from a `toolResult` entry's `details` payload.
 */
export function extractQuestionRecordFromDetails(details: unknown): UserQuestionRecord | null {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return null
  const obj = details as Record<string, unknown>
  if (obj.kind !== 'user_questions') return null

  const rawBatch = obj.batch as { id?: unknown; questions?: unknown } | undefined
  if (!rawBatch || typeof rawBatch.id !== 'string' || !rawBatch.id) return null

  let batch: UserQuestionBatch
  try {
    batch = validateQuestionBatch(rawBatch.questions, rawBatch.id)
  } catch {
    return null
  }

  const rawResponse = obj.response as
    | { batchId?: unknown; skip?: unknown; answers?: unknown }
    | undefined
  let saved: UserQuestionAnswers | undefined
  if (rawResponse && typeof rawResponse === 'object' && rawResponse.batchId === batch.id) {
    const answers = Array.isArray(rawResponse.answers)
      ? rawResponse.answers
          .map(sanitizePersistedAnswer)
          .filter((entry): entry is UserQuestionAnswer => entry !== null)
      : []
    saved = {
      batchId: batch.id,
      ...(rawResponse.skip === true ? { skip: true } : {}),
      answers
    }
  }

  return { batch, saved }
}

/**
 * Create the interactive `ask_questions` custom tool definition.
 */
export function createAskQuestionsTool(
  requestAnswers: (
    batch: UserQuestionBatch,
    signal?: AbortSignal
  ) => Promise<AskQuestionsResolution>
): ToolDefinition<any, any> {
  const tool: ToolDefinition<typeof askQuestionsSchema, AskQuestionsToolDetails> = {
    name: ASK_QUESTIONS_TOOL_NAME,
    label: 'Ask Questions',
    description:
      'Ask the user 1–3 related clarifying questions (free text, single choice, or multiple choice; choice questions automatically allow a custom answer) and wait for their answers. The app shows them one at a time, so do not repeat the questions in chat prose.',
    promptSnippet:
      'Ask the user 1–3 structured clarifying questions (text, single choice, or multiple choice) when user input is needed',
    parameters: askQuestionsSchema,
    async execute(toolCallId, params: AskQuestionsInput, signal) {
      if (signal?.aborted) {
        throw new Error('Operation aborted')
      }
      const batch = validateQuestionBatch(params.questions, toolCallId)
      const resolution = await requestAnswers(batch, signal)
      return {
        content: [{ type: 'text', text: resolution.text }],
        details: {
          kind: 'user_questions',
          batch,
          response: resolution.response
        }
      }
    }
  }
  return tool
}
