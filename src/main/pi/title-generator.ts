/**
 * Standalone thread title generator backed by Pi's `ModelRuntime.completeSimple`.
 * Feeds the initial user message and first assistant response (or error) to the
 * user-selected provider/model/reasoning level and returns a clean, concise title.
 */

import {
  type Api,
  type AssistantMessage,
  clampThinkingLevel,
  type Context,
  type Model,
  type ModelsSimpleStreamOptions
} from '@earendil-works/pi-ai'
import type { ThreadTitleGenerationSettings } from '../../shared/types'

const MAX_INPUT_SECTION_CHARS = 2000
const MAX_TITLE_CHARS = 72
const DEFAULT_TITLE_TIMEOUT_MS = 30_000

export const THREAD_TITLE_SYSTEM_PROMPT = [
  'You generate concise, descriptive titles for chat threads.',
  'Rules:',
  '- Output ONLY the title text — no surrounding quotes, no markdown formatting, no bullet points, no prefix like "Title:", and no trailing period.',
  '- Keep it short and scannable: 3 to 7 words (maximum 60 characters).',
  "- Match the language of the user's message.",
  "- Summarize the core topic or goal from the user's message, using the assistant's response for context (even if the response was an error or partial)."
].join('\n')

/** Minimal subset of `ModelRuntime` needed for title generation (easy to mock in unit tests). */
export interface TitleGenerationRuntime {
  getModel(providerId: string, modelId: string): Model<Api> | undefined
  hasConfiguredAuth(providerId: string): boolean
  completeSimple(
    model: Model<Api>,
    context: Context,
    options?: ModelsSimpleStreamOptions
  ): Promise<AssistantMessage>
}

export interface GenerateThreadTitleInput {
  userMessage: string
  assistantResponse: string
  config: ThreadTitleGenerationSettings
  runtime: TitleGenerationRuntime
  signal?: AbortSignal
  timeoutMs?: number
}

function truncateSection(text: string, maxChars: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) return trimmed
  return `${trimmed.slice(0, maxChars - 1).trimEnd()}…`
}

/** Builds the XML-delimited user prompt fed to the title generation model. */
export function buildTitleGenerationPrompt(userMessage: string, assistantResponse: string): string {
  const safeUser = truncateSection(userMessage, MAX_INPUT_SECTION_CHARS) || '[Empty message]'
  const safeAssistant =
    truncateSection(assistantResponse, MAX_INPUT_SECTION_CHARS) || '[No response]'

  return [
    '<user_message>',
    safeUser,
    '</user_message>',
    '',
    '<assistant_response>',
    safeAssistant,
    '</assistant_response>',
    '',
    'Generate a concise title for this thread.'
  ].join('\n')
}

function extractTextFromAssistantMessage(message: AssistantMessage): string {
  const parts: string[] = []
  for (const block of message.content) {
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    }
  }
  return parts.join('')
}

/** Strips formatting artifacts, quotes, labels, and excess length from model output. */
export function sanitizeGeneratedTitle(raw: string): string | null {
  const lines = raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  if (lines.length === 0) return null

  let candidate = lines[0]!
  // Strip common markdown heading/bullet prefixes.
  candidate = candidate.replace(/^#{1,6}\s+/, '').replace(/^[-*•]\s+/, '')
  // Strip common "Title:" / "Thread title:" prefixes.
  candidate = candidate.replace(/^(?:thread\s+|chat\s+|session\s+)?title\s*:\s*/iu, '')
  // Strip wrapping markdown bold/italic/code markers and quotes iteratively.
  for (let i = 0; i < 3; i += 1) {
    const prev = candidate
    candidate = candidate
      .replace(/^\*\*(.+)\*\*$/u, '$1')
      .replace(/^__(.+)__$/u, '$1')
      .replace(/^\*(.+)\*$/u, '$1')
      .replace(/^`(.+)`$/u, '$1')
      .replace(/^["'“”‘’«»](.+)["'“”‘’«»]$/u, '$1')
      .trim()
    if (candidate === prev) break
  }

  candidate = candidate.replace(/\s+/g, ' ').trim()
  // Strip trailing sentence period (keep ? or ! if present).
  candidate = candidate.replace(/\.+$/u, '').trim()

  if (!candidate) return null

  if (candidate.length > MAX_TITLE_CHARS) {
    const sliced = candidate.slice(0, MAX_TITLE_CHARS - 1)
    const lastSpace = sliced.lastIndexOf(' ')
    candidate = `${(lastSpace > 24 ? sliced.slice(0, lastSpace) : sliced).trimEnd()}…`
  }

  return candidate
}

/**
 * Generates a concise thread title using the configured provider, model, and reasoning level.
 * Returns `null` when disabled, unconfigured, aborted, or on any provider/model error.
 */
export async function generateThreadTitle(
  input: GenerateThreadTitleInput
): Promise<string | null> {
  const { config, runtime, signal, timeoutMs = DEFAULT_TITLE_TIMEOUT_MS } = input
  if (!config.enabled || !config.provider || !config.modelId) {
    return null
  }
  if (!input.userMessage.trim() && !input.assistantResponse.trim()) {
    return null
  }
  if (signal?.aborted) {
    return null
  }

  const model = runtime.getModel(config.provider, config.modelId)
  if (!model || !runtime.hasConfiguredAuth(model.provider)) {
    return null
  }

  const clampedLevel = clampThinkingLevel(model, config.thinkingLevel)
  const promptText = buildTitleGenerationPrompt(input.userMessage, input.assistantResponse)

  const controller = new AbortController()
  const onParentAbort = (): void => {
    controller.abort()
  }
  signal?.addEventListener('abort', onParentAbort, { once: true })
  const timer = setTimeout(() => {
    controller.abort()
  }, timeoutMs)

  try {
    const options: ModelsSimpleStreamOptions = {
      ...(clampedLevel !== 'off' ? { reasoning: clampedLevel } : { maxTokens: 100 }),
      cacheRetention: 'none',
      disableContinuation: true,
      signal: controller.signal
    }

    const response = await runtime.completeSimple(
      model,
      {
        systemPrompt: THREAD_TITLE_SYSTEM_PROMPT,
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: promptText }],
            timestamp: Date.now()
          }
        ]
      },
      options
    )

    if (controller.signal.aborted) {
      return null
    }
    if (response.stopReason === 'error' || response.stopReason === 'aborted') {
      return null
    }

    const rawText = extractTextFromAssistantMessage(response)
    return sanitizeGeneratedTitle(rawText)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onParentAbort)
  }
}
