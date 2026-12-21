/**
 * PiHarnessService — manages per-vault pi AgentSession instances, strict Context Isolation,
 * custom workspace & browser tools, vault plugins, auth flows, and streaming events.
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentMessage, ThinkingLevel } from '@earendil-works/pi-agent-core'
import type {
  AssistantMessage,
  Context as AiContext,
  ImageContent,
  JsonValue,
  ThinkingLevel as AiReasoningLevel,
  ToolResultMessage,
  Usage,
  UserMessage
} from '@earendil-works/pi-ai'
import {
  type AgentSession,
  type AgentSessionEvent,
  createAgentSession,
  DefaultResourceLoader,
  type ExtensionFactory,
  type ExtensionUIContext,
  parseSessionEntries,
  type SessionEntry,
  SessionManager,
  SettingsManager
} from '@earendil-works/pi-coding-agent'
import { DEFAULT_CHAT_SYSTEM_PROMPT, DEFAULT_TITLE_SYSTEM_PROMPT } from '../../shared/prompts'
import type {
  ChatAttachment,
  ChatQuote,
  CustomProviderApi,
  CustomProviderConfig,
  DiscoveredEndpointModel,
  ExtensionCommandInfo,
  ExtensionDialogResponse,
  LlamaRouterState,
  PendingExtensionDialog,
  PendingUserQuestions,
  PiChatMessage,
  PiModelInfo,
  PiProviderInfo,
  PiSessionSearchMatch,
  PiSessionStatus,
  PiSessionSummary,
  PiStreamEvent,
  PiThinkingLevel,
  PiToolActivity,
  PiframePluginManifest,
  PluginPackageInfo,
  PluginPackageProgressEvent,
  StagedChatMediaResult,
  UserQuestionAnswers,
  UserQuestionBatch,
  UserQuestionProgress,
  UserQuestionRecord,
  UserQuestionStep,
  VoiceDelegationResult,
  VoiceTurnCommit
} from '../../shared/types'
import { isValidChatMediaFileName, toChatMediaUrl } from '../vault/paths'
import { PiAuthManager } from './auth'
import { type BrowserBackend, createBrowserTools } from './browser-tools'
import { SandboxedExtensionHostClient } from './extension-host/host-client'
import type { HostContextSnapshot, SerializedModelSummary } from './extension-host/protocol'
import { createSandboxedExtensionProxy, type SandboxedProxyHandle } from './extension-host/proxy-factory'
import { ExtensionStage } from './extension-stage'
import { createIsolatedBuiltinTools, createIsolationExtensionFactory } from './isolated-tools'
import {
  discardChatMedia,
  formatVideoMarker,
  injectVideosIntoProviderPayload,
  type MediaStagingInput,
  readChatImageContent,
  readChatMediaBytes,
  stageChatMediaEntries,
  stageVaultChatMedia,
  stripVideoMarkers,
  validateAttachmentsForModel
} from './media-attachments'
import { createNotebookTools } from './notebook-tools'
import { PluginPackageService } from './plugin-packages'
import { type ExtensionLoadSummary, PluginLoader } from './plugins'
import {
  type AskQuestionsResolution,
  createAskQuestionsTool,
  extractQuestionRecordFromDetails,
  formatPartialQuestionAnswers,
  formatQuestionAnswer,
  validateAndFormatQuestionAnswers
} from './question-tools'
import { SessionSearchIndex } from './session-search'
import { ShadowWorkspace } from './shadow-workspace'
import type { VaultAccessPort } from './types'
import { createWorkspaceTools } from './workspace-tools'

export const PRIVATE_QUOTE_PREAMBLE =
  '[The following excerpt was selected by the user from a private file that is excluded from AI context. Do not attempt to find, open, read, or guess the path of that file.]'

/**
 * Format a user prompt with an optional selection quote.
 *
 * SECURITY: If `quote.isPrivateFile` is true OR `quote.filePath` is not verified in context,
 * `quote.filePath` is stripped completely and the private-file notice is prepended.
 */
export function formatUserPromptWithQuote(
  userText: string,
  quote: ChatQuote | undefined,
  isPathInContext: (relPath: string) => boolean
): string {
  if (!quote || !quote.text.trim()) {
    return userText
  }

  const blockquote = quote.text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')

  const isPrivate =
    quote.isPrivateFile ||
    !quote.filePath ||
    quote.source === 'answer' ||
    !isPathInContext(quote.filePath)

  if (quote.source === 'answer') {
    return `[Quoted from an earlier assistant reply]\n\n${blockquote}\n\n${userText}`
  }

  if (isPrivate) {
    return `${PRIVATE_QUOTE_PREAMBLE}\n\n${blockquote}\n\n${userText}`
  }

  const locationParts = [`file: ${quote.filePath}`]
  if (typeof quote.pageNumber === 'number') {
    locationParts.push(`page ${quote.pageNumber}`)
  }
  if (quote.cell) {
    locationParts.push(`cell ${quote.cell.number}${quote.cell.part === 'output' ? ' output' : ''}`)
  }
  if (typeof quote.lineStart === 'number') {
    const lineRange =
      typeof quote.lineEnd === 'number' && quote.lineEnd !== quote.lineStart
        ? `lines ${quote.lineStart}-${quote.lineEnd}`
        : `line ${quote.lineStart}`
    locationParts.push(lineRange)
  }

  return `[Selected excerpt from ${locationParts.join(', ')}]\n\n${blockquote}\n\n${userText}`
}

/** Custom session entry that records how a quoted prompt looked in the composer; never sent to the model. */
const QUOTE_DISPLAY_ENTRY = 'piframe.quote-display'
/** Custom session entry recording user prompt text, optional quote, and media attachments; never sent to the model. */
const MESSAGE_MEDIA_ENTRY = 'piframe.message-media'

/** A user prompt as the model receives it (`prompt`) and as the user composed it (`text`, `quote`, `attachments`). */
interface MessageDisplayRecord {
  prompt: string
  text: string
  quote?: ChatQuote
  attachments?: ChatAttachment[]
}

function matchesDisplayPrompt(messageText: string, recordedPrompt: string): boolean {
  if (messageText === recordedPrompt) return true
  // AgentSession._normalizePromptImages appends `\n\n[Image ...]` resize/conversion hints after the prompt.
  if (recordedPrompt.length === 0) {
    return messageText.trimStart().startsWith('[Image ')
  }
  return messageText.startsWith(`${recordedPrompt}\n\n[Image `)
}

/** Shows the user message as the user composed it: their clean text, optional quote, and media attachments. */
function applyMessageDisplay(
  message: PiChatMessage,
  display: MessageDisplayRecord | null
): PiChatMessage {
  if (message.role !== 'user') return message
  if (display && matchesDisplayPrompt(message.text, display.prompt)) {
    return {
      ...message,
      text: display.text,
      ...(display.quote ? { quote: display.quote } : {}),
      ...(display.attachments && display.attachments.length > 0
        ? { attachments: display.attachments }
        : {})
    }
  }
  const cleanedText = stripVideoMarkers(message.text)
  return cleanedText === message.text ? message : { ...message, text: cleanedText }
}

function parseChatAttachment(raw: unknown): ChatAttachment | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (
    typeof obj.id !== 'string' ||
    !obj.id.trim() ||
    (obj.kind !== 'image' && obj.kind !== 'video') ||
    typeof obj.name !== 'string' ||
    typeof obj.mimeType !== 'string' ||
    typeof obj.size !== 'number' ||
    !Number.isFinite(obj.size) ||
    typeof obj.storageName !== 'string' ||
    !isValidChatMediaFileName(obj.storageName)
  ) {
    return null
  }
  return {
    id: obj.id,
    kind: obj.kind,
    name: obj.name,
    mimeType: obj.mimeType,
    size: obj.size,
    storageName: obj.storageName,
    url: toChatMediaUrl(obj.storageName)
  }
}

/** Reads a recorded prompt display entry (`piframe.quote-display` or `piframe.message-media`). */
function parseMessageDisplay(data: unknown): MessageDisplayRecord | null {
  if (!data || typeof data !== 'object') return null
  const raw = data as Record<string, unknown>
  if (typeof raw.prompt !== 'string' || typeof raw.text !== 'string') return null

  let quote: ChatQuote | undefined
  if (raw.quote !== undefined) {
    if (!raw.quote || typeof raw.quote !== 'object') return null
    const rawQuote = raw.quote as Record<string, unknown>
    if (typeof rawQuote.text !== 'string' || typeof rawQuote.isPrivateFile !== 'boolean') return null
    quote = raw.quote as ChatQuote
  }

  let attachments: ChatAttachment[] | undefined
  if (Array.isArray(raw.attachments)) {
    const parsed = raw.attachments
      .map(parseChatAttachment)
      .filter((item): item is ChatAttachment => item !== null)
    if (parsed.length > 0) attachments = parsed
  }

  if (!quote && !attachments) return null
  return {
    prompt: raw.prompt,
    text: raw.text,
    ...(quote ? { quote } : {}),
    ...(attachments ? { attachments } : {})
  }
}

function collectAttachmentsFromBranch(
  branch: readonly Array<{ type: string; customType?: string; data?: unknown }>[number][]
): Map<string, ChatAttachment> {
  const map = new Map<string, ChatAttachment>()
  for (const entry of branch) {
    if (entry.type !== 'custom' || entry.customType !== MESSAGE_MEDIA_ENTRY) continue
    const display = parseMessageDisplay(entry.data)
    if (!display?.attachments) continue
    for (const att of display.attachments) {
      map.set(att.id, att)
    }
  }
  return map
}

/**
 * Derive a clean short session title from the first user prompt (fallback when LLM titling is unavailable).
 */
export function deriveSessionTitle(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  if (!cleaned) return 'New chat'
  const maxLen = 48
  if (cleaned.length <= maxLen) return cleaned
  const sliced = cleaned.slice(0, maxLen)
  const lastSpace = sliced.lastIndexOf(' ')
  return (lastSpace > 20 ? sliced.slice(0, lastSpace) : sliced).trim() + '…'
}

/**
 * Clean a raw LLM-generated tab title into a short, plain single-line label.
 */
export function sanitizeGeneratedTitle(raw: string): string | null {
  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0)
  if (!firstLine) return null
  let cleaned = firstLine
    .replace(/^[-*•]\s*/, '')
    .replace(/^(?:title|tab title)\s*:\s*/i, '')
    .replace(/^#+\s*/, '')
    .trim()
  cleaned = cleaned.replace(/^["'`“‘]+|["'`”’]+$/g, '').trim()
  cleaned = cleaned.replace(/[.!?…:;]+$/, '').trim()
  cleaned = cleaned.replace(/\s+/g, ' ')
  if (!cleaned) return null
  if (cleaned.length <= 48) return cleaned
  const sliced = cleaned.slice(0, 48)
  const lastSpace = sliced.lastIndexOf(' ')
  return (lastSpace > 20 ? sliced.slice(0, lastSpace) : sliced).trim()
}

export function buildPiframeSystemPrompt(customPrompt?: string): string {
  const trimmed = customPrompt?.trim()
  return trimmed ? trimmed : DEFAULT_CHAT_SYSTEM_PROMPT
}

interface ManagedSession {
  id: string
  sessionFile: string
  session: AgentSession
  sessionManager: SessionManager
  resourceLoader: DefaultResourceLoader
  settingsManager: SettingsManager
  shadow: ShadowWorkspace
  extensionHost: SandboxedExtensionHostClient | null
  unsubscribe: () => void
  busy: boolean
  activeTools: Map<string, PiToolActivity>
  messageSeq: number
  activeMessageId: string | null
  /** The display record for the last sent user prompt (quote and/or media attachments). */
  messageDisplay: MessageDisplayRecord | null
  /** Index of media attachments referenced in this session, used for provider video payload injection. */
  attachmentsById: Map<string, ChatAttachment>
}

export interface PiVoiceContext {
  resolvedContextFiles: string[]
  recentTurns: Array<{ role: 'user' | 'assistant'; text: string }>
  backgroundProvider: string | null
  backgroundModel: string | null
}

interface ActiveDelegation {
  sessionId: string
  callId: string
  abort: () => Promise<void>
  aborted: boolean
}

interface PendingQuestionEntry {
  batch: UserQuestionBatch
  progress: UserQuestionProgress
  resolve: (resolution: AskQuestionsResolution) => void
  reject: (error: Error) => void
  cleanupSignal: () => void
}

interface PendingExtensionDialogEntry {
  pending: PendingExtensionDialog
  resolve: (response: ExtensionDialogResponse) => void
  cleanupSignal: () => void
}

const VOICE_DELEGATION_OUTPUT_LIMIT = 1400
const VOICE_RECENT_TURNS_LIMIT = 12
const VOICE_RECENT_CHARS_LIMIT = 8000

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0
  }
}

export interface PiHarnessServiceOptions {
  browserBackend?: BrowserBackend
  openExternal?: (url: string) => Promise<void> | void
  fetchImpl?: typeof fetch
  /** Optional Electron userData directory to deny inside the extension sandbox. */
  userDataDir?: string
  /** Optional listener for package manager install/update/remove progress events. */
  onPluginProgress?: (event: PluginPackageProgressEvent) => void
  /** Optional host image normalizer (e.g. Electron nativeImage) to convert BMP/oversized images. */
  normalizeImage?: (
    bytes: Uint8Array,
    mimeType: string
  ) => { bytes: Uint8Array; mimeType: string } | null
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const typed = block as { type?: unknown; text?: unknown }
    if (typed.type === 'text' && typeof typed.text === 'string') {
      parts.push(typed.text)
    }
  }
  return parts.join('')
}

function extractThinkingFromContent(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined
  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const typed = block as { type?: unknown; thinking?: unknown }
    if (typed.type === 'thinking' && typeof typed.thinking === 'string') {
      parts.push(typed.thinking)
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined
}

function extractToolCallsFromContent(content: unknown, timestamp: number): PiToolActivity[] | undefined {
  if (!Array.isArray(content)) return undefined
  const calls: PiToolActivity[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const typed = block as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown }
    if (typed.type === 'toolCall' && typeof typed.id === 'string' && typeof typed.name === 'string') {
      calls.push({
        toolCallId: typed.id,
        toolName: typed.name,
        args:
          typed.arguments && typeof typed.arguments === 'object' && !Array.isArray(typed.arguments)
            ? (typed.arguments as Record<string, unknown>)
            : undefined,
        status: 'done',
        startedAt: timestamp
      })
    }
  }
  return calls.length > 0 ? calls : undefined
}

function previewToolResult(result: unknown): string | undefined {
  if (!result || typeof result !== 'object') return undefined
  const content = (result as { content?: unknown }).content
  const text = extractTextFromContent(content)
  if (!text) return undefined
  return text.length > 400 ? text.slice(0, 400) + '…' : text
}

function clipForVoice(text: string): string {
  return text.length > VOICE_DELEGATION_OUTPUT_LIMIT
    ? text.slice(0, VOICE_DELEGATION_OUTPUT_LIMIT - 1) + '…'
    : text
}

function previewText(text: string): string | undefined {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  return trimmed.length > 400 ? trimmed.slice(0, 400) + '…' : trimmed
}

function sanitizePersistedToolActivities(raw: unknown): PiToolActivity[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const items: PiToolActivity[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    if (typeof obj.toolCallId !== 'string' || typeof obj.toolName !== 'string') continue
    const status =
      obj.status === 'running' ||
      obj.status === 'done' ||
      obj.status === 'error' ||
      obj.status === 'blocked'
        ? obj.status
        : 'done'
    items.push({
      toolCallId: obj.toolCallId,
      toolName: obj.toolName,
      label: typeof obj.label === 'string' ? obj.label : undefined,
      args:
        obj.args && typeof obj.args === 'object' && !Array.isArray(obj.args)
          ? (obj.args as Record<string, unknown>)
          : undefined,
      status,
      outputPreview: typeof obj.outputPreview === 'string' ? obj.outputPreview : undefined,
      isError: typeof obj.isError === 'boolean' ? obj.isError : undefined,
      startedAt: typeof obj.startedAt === 'number' ? obj.startedAt : Date.now(),
      endedAt: typeof obj.endedAt === 'number' ? obj.endedAt : undefined
    })
  }
  return items.length > 0 ? items : undefined
}

interface PairedToolResult {
  outputPreview?: string
  isError: boolean
  endedAt: number
  label?: string
  childTools?: PiToolActivity[]
  questionRecord?: UserQuestionRecord
}

const VALID_THINKING_LEVELS: ReadonlySet<string> = new Set([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh'
])

function parseThinkingLevel(value: unknown): PiThinkingLevel | undefined {
  return typeof value === 'string' && VALID_THINKING_LEVELS.has(value)
    ? (value as PiThinkingLevel)
    : undefined
}

function extractFallbackImageAttachments(
  content: unknown,
  messageId: string
): ChatAttachment[] | undefined {
  if (!Array.isArray(content)) return undefined
  const attachments: ChatAttachment[] = []
  let idx = 0
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const typed = block as { type?: unknown; data?: unknown; mimeType?: unknown }
    if (
      typed.type === 'image' &&
      typeof typed.data === 'string' &&
      typed.data.length > 0 &&
      typeof typed.mimeType === 'string'
    ) {
      idx += 1
      const ext = typed.mimeType.split('/')[1]?.split(';')[0]?.replace(/[^a-z0-9]/gi, '') || 'png'
      attachments.push({
        id: `${messageId}-img-${idx}`,
        kind: 'image',
        name: `image-${idx}.${ext}`,
        mimeType: typed.mimeType,
        size: Math.floor((typed.data.length * 3) / 4),
        storageName: `inline-${idx}.${ext}`,
        url: `data:${typed.mimeType};base64,${typed.data}`
      })
    }
  }
  return attachments.length > 0 ? attachments : undefined
}

function convertAgentMessageToChatMessage(
  msg: AgentMessage,
  fallbackId: string,
  thinkingLevel?: PiThinkingLevel
): PiChatMessage | null {
  const raw = msg as unknown as Record<string, unknown>
  const role = raw.role
  const timestamp = typeof raw.timestamp === 'number' ? raw.timestamp : Date.now()

  if (role === 'user') {
    const fallbackAttachments = extractFallbackImageAttachments(raw.content, fallbackId)
    return {
      id: fallbackId,
      role: 'user',
      text: extractTextFromContent(raw.content),
      ...(fallbackAttachments ? { attachments: fallbackAttachments } : {}),
      timestamp
    }
  }

  if (role === 'assistant') {
    const isVoiceSession =
      typeof raw.api === 'string' && (raw.api.endsWith('-live') || raw.api.endsWith('-realtime'))
    return {
      id: fallbackId,
      role: 'assistant',
      text: extractTextFromContent(raw.content),
      thinking: extractThinkingFromContent(raw.content),
      toolCalls: extractToolCallsFromContent(raw.content, timestamp),
      provider: typeof raw.provider === 'string' ? raw.provider : undefined,
      modelId: typeof raw.model === 'string' ? raw.model : undefined,
      thinkingLevel: isVoiceSession ? undefined : thinkingLevel,
      timestamp,
      stopReason: typeof raw.stopReason === 'string' ? raw.stopReason : undefined,
      errorMessage: typeof raw.errorMessage === 'string' ? raw.errorMessage : undefined
    }
  }

  if (role === 'toolResult') {
    return {
      id: fallbackId,
      role: 'toolResult',
      text: extractTextFromContent(raw.content),
      timestamp
    }
  }

  if (role === 'custom') {
    if (raw.display === false) return null
    return {
      id: fallbackId,
      role: 'custom',
      customType: typeof raw.customType === 'string' ? raw.customType : undefined,
      text: extractTextFromContent(raw.content),
      timestamp
    }
  }

  return null
}

function buildChatMessagesFromBranch(branch: SessionEntry[]): PiChatMessage[] {
  // A display entry describes the user message after it; any other user message drops it.
  let messageDisplay: MessageDisplayRecord | null = null
  // First pass: index toolResult entries by toolCallId so assistant toolCalls carry outputs and childTools.
  const toolResultsByCallId = new Map<string, PairedToolResult>()
  for (const entry of branch) {
    if (entry.type !== 'message') continue
    const raw = entry.message as unknown as Record<string, unknown>
    if (raw.role !== 'toolResult' || typeof raw.toolCallId !== 'string') continue
    const text = extractTextFromContent(raw.content)
    const details =
      raw.details && typeof raw.details === 'object' && !Array.isArray(raw.details)
        ? (raw.details as Record<string, unknown>)
        : null
    const bgModel =
      details && typeof details.backgroundModel === 'string' && details.backgroundModel.trim()
        ? details.backgroundModel.trim()
        : undefined
    toolResultsByCallId.set(raw.toolCallId, {
      outputPreview: previewText(text),
      isError: Boolean(raw.isError),
      endedAt: typeof raw.timestamp === 'number' ? raw.timestamp : Date.now(),
      label: bgModel ? `Background agent · ${bgModel}` : undefined,
      childTools: details ? sanitizePersistedToolActivities(details.childTools) : undefined,
      questionRecord: details ? (extractQuestionRecordFromDetails(details) ?? undefined) : undefined
    })
  }

  // Second pass: pair tool results onto toolCalls and fold tool-call-only assistant messages
  // onto the final assistant reply of that turn so there are no empty intermediate bubbles.
  const messages: PiChatMessage[] = []
  let pendingToolCalls: PiToolActivity[] = []
  let pendingToolOnlyMsg: PiChatMessage | null = null

  const flushPending = (): void => {
    if (pendingToolOnlyMsg && pendingToolCalls.length > 0) {
      messages.push({
        ...pendingToolOnlyMsg,
        toolCalls: [...pendingToolCalls]
      })
    }
    pendingToolCalls = []
    pendingToolOnlyMsg = null
  }

  let currentThinkingLevel: PiThinkingLevel | undefined
  for (const entry of branch) {
    if (entry.type === 'thinking_level_change') {
      const parsed = parseThinkingLevel(entry.thinkingLevel)
      if (parsed) currentThinkingLevel = parsed
      continue
    }
    if (entry.type === 'custom') {
      if (entry.customType === QUOTE_DISPLAY_ENTRY || entry.customType === MESSAGE_MEDIA_ENTRY) {
        messageDisplay = parseMessageDisplay(entry.data)
      }
      continue
    }
    if (entry.type === 'custom_message') {
      if (entry.display !== false) {
        flushPending()
        const ts = Date.parse(entry.timestamp)
        messages.push({
          id: entry.id,
          role: 'custom',
          customType: entry.customType,
          text: extractTextFromContent(entry.content),
          timestamp: Number.isFinite(ts) ? ts : Date.now()
        })
      }
      continue
    }
    if (entry.type !== 'message') continue
    const converted = convertAgentMessageToChatMessage(entry.message, entry.id, currentThinkingLevel)
    if (!converted) continue
    if (converted.role === 'toolResult') continue

    if (converted.role === 'user') {
      flushPending()
      messages.push(applyMessageDisplay(converted, messageDisplay))
      messageDisplay = null
      continue
    }

    if (converted.role === 'custom') {
      flushPending()
      messages.push(converted)
      continue
    }

    const questionRecords: UserQuestionRecord[] = []
    const enrichedTools = converted.toolCalls?.map((tc) => {
      const paired = toolResultsByCallId.get(tc.toolCallId)
      if (!paired) return tc
      if (paired.questionRecord) {
        questionRecords.push(paired.questionRecord)
      }
      return {
        ...tc,
        label: paired.label ?? tc.label,
        status: paired.isError ? ('error' as const) : ('done' as const),
        isError: paired.isError,
        outputPreview: paired.outputPreview ?? tc.outputPreview,
        endedAt: paired.endedAt,
        childTools: paired.childTools ?? tc.childTools
      }
    })

    const mergedTools = [...pendingToolCalls, ...(enrichedTools ?? [])]
    const isToolCallOnly =
      converted.text.trim().length === 0 &&
      !converted.thinking &&
      !converted.errorMessage &&
      questionRecords.length === 0 &&
      mergedTools.length > 0

    if (isToolCallOnly) {
      pendingToolCalls = mergedTools
      pendingToolOnlyMsg = {
        ...converted,
        toolCalls: mergedTools
      }
    } else {
      pendingToolCalls = []
      pendingToolOnlyMsg = null
      messages.push({
        ...converted,
        toolCalls: mergedTools.length > 0 ? mergedTools : undefined,
        questions: questionRecords.length > 0 ? questionRecords : undefined
      })
    }
  }

  flushPending()
  return messages
}

function extractLastUserMessageAt(branch: SessionEntry[]): number | null {
  for (let i = branch.length - 1; i >= 0; i -= 1) {
    const entry = branch[i]!
    if (entry.type !== 'message') continue
    const raw = entry.message as unknown as Record<string, unknown>
    if (raw.role !== 'user') continue
    if (typeof raw.timestamp === 'number' && Number.isFinite(raw.timestamp)) {
      return Math.trunc(raw.timestamp)
    }
    const parsed = Date.parse(entry.timestamp)
    if (Number.isFinite(parsed)) {
      return Math.trunc(parsed)
    }
  }
  return null
}

function inspectSessionFile(
  sessionFile: string,
  vaultPath: string
): { messageCount: number; lastUserMessageAt: number | null } {
  try {
    const raw = readFileSync(sessionFile, 'utf-8')
    const entries = parseSessionEntries(raw)
    if (entries.length === 0) return { messageCount: 0, lastUserMessageAt: null }
    const branch = SessionManager.inMemory(vaultPath, undefined, entries).getBranch()
    return {
      messageCount: buildChatMessagesFromBranch(branch).length,
      lastUserMessageAt: extractLastUserMessageAt(branch)
    }
  } catch {
    return { messageCount: 0, lastUserMessageAt: null }
  }
}

function compareSessionSummaries(a: PiSessionSummary, b: PiSessionSummary): number {
  const aTime = a.lastUserMessageAt ?? a.createdAt
  const bTime = b.lastUserMessageAt ?? b.createdAt
  if (bTime !== aTime) return bTime - aTime
  return b.createdAt - a.createdAt
}

export class PiHarnessService {
  private readonly vault: VaultAccessPort
  private readonly options: PiHarnessServiceOptions
  private boundVaultPath: string | null = null
  private authManager: PiAuthManager | null = null
  private pluginLoader: PluginLoader | null = null
  private pluginPackages: PluginPackageService | null = null
  private pluginPackagesUnsub: (() => void) | null = null
  private extensionStage: ExtensionStage | null = null
  private sessions = new Map<string, ManagedSession>()
  private activeDelegations = new Map<string, ActiveDelegation>()
  private pendingQuestions = new Map<string, PendingQuestionEntry>()
  private pendingExtensionDialogs = new Map<string, PendingExtensionDialogEntry>()
  private titleControllers = new Map<string, AbortController>()
  private listeners = new Set<(event: PiStreamEvent) => void>()
  private viewedSessionId: string | null = null
  private awaitingInputSessions = new Set<string>()
  private backfilledSessions = new Set<string>()
  private readonly searchIndex = new SessionSearchIndex()

  constructor(vault: VaultAccessPort, options: PiHarnessServiceOptions = {}) {
    this.vault = vault
    this.options = options
  }

  onEvent(handler: (event: PiStreamEvent) => void): () => void {
    this.listeners.add(handler)
    return () => {
      this.listeners.delete(handler)
    }
  }

  private emit(event: PiStreamEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // Isolate listener exceptions
      }
    }
  }

  /**
   * Ensure internal per-vault managers match the currently open vault path.
   */
  private async ensureVaultContext(): Promise<{
    vaultPath: string
    auth: PiAuthManager
    plugins: PluginLoader
    pluginPackages: PluginPackageService
    extensionStage: ExtensionStage
    sessionsDir: string
  }> {
    const vaultPath = this.vault.getVaultPath()
    if (!vaultPath) {
      throw new Error('No vault is currently open.')
    }

    if (this.boundVaultPath !== vaultPath) {
      await this.disposeVaultResources()
      this.boundVaultPath = vaultPath
      this.authManager = new PiAuthManager(vaultPath, {
        openExternal: this.options.openExternal,
        fetchImpl: this.options.fetchImpl,
        onAuthFlowEvent: (event) => {
          this.emit({ sessionId: '', type: 'auth_flow', event })
        }
      })
      this.pluginPackages = new PluginPackageService(vaultPath)
      if (this.options.onPluginProgress) {
        this.pluginPackagesUnsub = this.pluginPackages.onProgress(this.options.onPluginProgress)
      }
      this.extensionStage = new ExtensionStage(vaultPath)
      this.pluginLoader = new PluginLoader(vaultPath)
      await this.refreshDiscoveredPlugins(this.pluginLoader, this.pluginPackages)
    }

    const sessionsDir = join(vaultPath, '.piframe', 'sessions')
    mkdirSync(sessionsDir, { recursive: true, mode: 0o700 })

    return {
      vaultPath,
      auth: this.authManager!,
      plugins: this.pluginLoader!,
      pluginPackages: this.pluginPackages!,
      extensionStage: this.extensionStage!,
      sessionsDir
    }
  }

  private async refreshDiscoveredPlugins(
    plugins: PluginLoader,
    pluginPackages: PluginPackageService
  ): Promise<PiframePluginManifest[]> {
    let resolvedPackages
    try {
      resolvedPackages = await pluginPackages.resolveResources()
    } catch {
      resolvedPackages = undefined
    }
    const disabledKeys = pluginPackages.getDisabledExtensionIds()
    const discovered = plugins.discover({ resolvedPackages, disabledKeys })
    return discovered.manifests
  }

  private async disposeVaultResources(): Promise<void> {
    for (const delegation of [...this.activeDelegations.values()]) {
      delegation.aborted = true
      try {
        await delegation.abort()
      } catch {
        // ignore abort errors during teardown
      }
    }
    this.activeDelegations.clear()
    for (const sessionId of [...this.pendingQuestions.keys()]) {
      this.cancelPendingQuestions(sessionId, 'Vault closed')
    }
    this.pendingQuestions.clear()
    for (const sessionId of [...this.pendingExtensionDialogs.keys()]) {
      this.cancelPendingExtensionDialog(sessionId)
    }
    this.pendingExtensionDialogs.clear()
    for (const controller of this.titleControllers.values()) {
      controller.abort()
    }
    this.titleControllers.clear()
    for (const managed of this.sessions.values()) {
      managed.unsubscribe()
      await managed.extensionHost?.dispose()
      managed.session.dispose()
      managed.shadow.dispose()
    }
    this.sessions.clear()
    this.viewedSessionId = null
    this.awaitingInputSessions.clear()
    this.backfilledSessions.clear()
    this.searchIndex.clear()
    if (this.authManager) {
      await this.authManager.dispose()
      this.authManager = null
    }
    if (this.pluginPackagesUnsub) {
      this.pluginPackagesUnsub()
      this.pluginPackagesUnsub = null
    }
    if (this.pluginPackages) {
      this.pluginPackages.dispose()
      this.pluginPackages = null
    }
    if (this.extensionStage) {
      this.extensionStage.dispose()
      this.extensionStage = null
    }
    this.pluginLoader = null
    this.boundVaultPath = null
  }

  async dispose(): Promise<void> {
    await this.disposeVaultResources()
    this.options.browserBackend?.dispose()
    this.listeners.clear()
  }

  // ===========================================================================
  // Sessions
  // ===========================================================================

  async listSessions(): Promise<PiSessionSummary[]> {
    const { vaultPath } = await this.ensureVaultContext()
    const metas = this.vault.listSessionMeta()
    return metas
      .map((meta) => {
        const persistedUnread = meta.status === 'unread'
        const live = this.sessions.get(meta.id)
        if (live) {
          const branch = live.sessionManager.getBranch()
          const messageCount = buildChatMessagesFromBranch(branch).length
          const lastUserMessageAt = extractLastUserMessageAt(branch) ?? meta.lastUserMessageAt
          const status = this.resolveSessionStatus(meta.id, persistedUnread)
          if (messageCount !== meta.messageCount || lastUserMessageAt !== meta.lastUserMessageAt) {
            this.vault.upsertSessionMeta({ ...meta, messageCount, lastUserMessageAt })
          }
          return { ...meta, messageCount, lastUserMessageAt, status }
        }
        if (
          !this.backfilledSessions.has(meta.id) &&
          meta.sessionFile &&
          existsSync(meta.sessionFile) &&
          (meta.lastUserMessageAt === null || meta.messageCount === 0)
        ) {
          this.backfilledSessions.add(meta.id)
          const stats = inspectSessionFile(meta.sessionFile, vaultPath)
          const messageCount = stats.messageCount > 0 ? stats.messageCount : meta.messageCount
          const lastUserMessageAt = stats.lastUserMessageAt ?? meta.lastUserMessageAt
          const status = this.resolveSessionStatus(meta.id, persistedUnread)
          if (messageCount !== meta.messageCount || lastUserMessageAt !== meta.lastUserMessageAt) {
            this.vault.upsertSessionMeta({ ...meta, messageCount, lastUserMessageAt })
            return { ...meta, messageCount, lastUserMessageAt, status }
          }
        }
        return { ...meta, status: this.resolveSessionStatus(meta.id, persistedUnread) }
      })
      .sort(compareSessionSummaries)
  }

  async createSession(title?: string): Promise<PiSessionSummary> {
    const { vaultPath, sessionsDir } = await this.ensureVaultContext()
    const sessionManager = SessionManager.create(vaultPath, sessionsDir)
    const managed = await this.mountSession(sessionManager, title?.trim() || 'New chat')
    const summary = this.buildSummary(managed, title?.trim() || 'New chat', Date.now(), {
      unread: false,
      fallbackLastUserMessageAt: null
    })
    this.vault.upsertSessionMeta(summary)
    this.emit({ sessionId: summary.id, type: 'session_updated', session: summary })
    return summary
  }

  async getSessionMessages(sessionId: string): Promise<PiChatMessage[]> {
    const { vaultPath, sessionsDir } = await this.ensureVaultContext()
    const live = this.sessions.get(sessionId)
    if (live) {
      return buildChatMessagesFromBranch(live.sessionManager.getBranch())
    }
    const meta = this.vault.listSessionMeta().find((m) => m.id === sessionId)
    if (!meta) {
      throw new Error(`Session not found: ${sessionId}`)
    }
    if (!meta.sessionFile || !existsSync(meta.sessionFile)) {
      return []
    }
    // Read persisted JSONL directly without spawning a sandboxed extension host just to view history.
    const sessionManager = SessionManager.open(meta.sessionFile, sessionsDir, vaultPath)
    return buildChatMessagesFromBranch(sessionManager.getBranch())
  }

  async renameSession(sessionId: string, title: string): Promise<PiSessionSummary> {
    await this.ensureVaultContext()
    this.cancelTitleGeneration(sessionId)
    const trimmed = title.trim() || 'Untitled chat'
    const existing = this.vault.listSessionMeta().find((m) => m.id === sessionId)
    if (!existing) {
      throw new Error(`Session not found: ${sessionId}`)
    }
    const live = this.sessions.get(sessionId)
    if (live) {
      live.sessionManager.appendSessionInfo(trimmed)
    }
    const branch = live ? live.sessionManager.getBranch() : null
    const messageCount = branch ? buildChatMessagesFromBranch(branch).length : existing.messageCount
    const lastUserMessageAt =
      (branch ? extractLastUserMessageAt(branch) : null) ?? existing.lastUserMessageAt
    const persistedUnread = existing.status === 'unread'
    const updated: PiSessionSummary = {
      ...existing,
      title: trimmed,
      updatedAt: Date.now(),
      lastUserMessageAt,
      messageCount,
      status: this.resolveSessionStatus(sessionId, persistedUnread)
    }
    this.vault.upsertSessionMeta(updated)
    this.emit({ sessionId, type: 'session_updated', session: updated })
    return updated
  }

  async deleteSession(sessionId: string): Promise<void> {
    const { vaultPath } = await this.ensureVaultContext()
    this.cancelTitleGeneration(sessionId)
    if (this.viewedSessionId === sessionId) {
      this.viewedSessionId = null
    }
    this.awaitingInputSessions.delete(sessionId)
    this.backfilledSessions.delete(sessionId)
    this.searchIndex.invalidate(sessionId)
    const existing = this.vault.listSessionMeta().find((m) => m.id === sessionId)
    const live = this.sessions.get(sessionId)

    // Collect any staged chat media files referenced by this session for cleanup.
    const mediaToCleanup = new Set<string>()
    if (live) {
      for (const att of live.attachmentsById.values()) {
        mediaToCleanup.add(att.storageName)
      }
      live.unsubscribe()
      this.sessions.delete(sessionId)
    } else if (existing?.sessionFile && existsSync(existing.sessionFile)) {
      try {
        const entries = parseSessionEntries(readFileSync(existing.sessionFile, 'utf-8'))
        for (const att of collectAttachmentsFromBranch(entries).values()) {
          mediaToCleanup.add(att.storageName)
        }
      } catch {
        // Ignore malformed session files during deletion.
      }
    }

    this.vault.deleteSessionMeta(sessionId)
    this.cancelPendingQuestions(sessionId, 'Session deleted')
    this.cancelPendingExtensionDialog(sessionId)
    await this.cancelVoiceDelegation(sessionId)
    if (live) {
      try {
        await live.session.abort()
      } catch {
        // ignore
      }
      await live.extensionHost?.dispose()
      live.session.dispose()
      live.shadow.dispose()
    }
    const sessionFile = live?.sessionFile ?? existing?.sessionFile
    if (sessionFile && existsSync(sessionFile)) {
      rmSync(sessionFile, { force: true })
    }
    for (const storageName of mediaToCleanup) {
      discardChatMedia(vaultPath, storageName)
    }
  }

  async searchSessions(query: string): Promise<PiSessionSearchMatch[]> {
    const { vaultPath } = await this.ensureVaultContext()
    if (!query.trim()) return []
    const sessions = await this.listSessions()
    const liveManagers = new Map<string, SessionManager>()
    for (const [id, managed] of this.sessions) {
      liveManagers.set(id, managed.sessionManager)
    }
    return this.searchIndex.search(query, sessions, liveManagers, vaultPath)
  }

  async setViewedSession(sessionId: string | null): Promise<void> {
    if (this.vault.getVaultPath() === null) {
      this.viewedSessionId = null
      return
    }
    await this.ensureVaultContext()
    this.viewedSessionId = sessionId
    if (sessionId === null) return
    const existing = this.vault.listSessionMeta().find((m) => m.id === sessionId)
    if (!existing || existing.status !== 'unread') return
    const updated: PiSessionSummary = {
      ...existing,
      status: this.resolveSessionStatus(sessionId, false)
    }
    this.vault.upsertSessionMeta(updated)
    this.emit({ sessionId, type: 'session_updated', session: updated })
  }

  async setSessionAwaitingInput(sessionId: string, awaiting: boolean): Promise<void> {
    await this.ensureVaultContext()
    if (awaiting) {
      this.awaitingInputSessions.add(sessionId)
    } else {
      this.awaitingInputSessions.delete(sessionId)
    }
    const existing = this.vault.listSessionMeta().find((m) => m.id === sessionId)
    if (!existing) return
    const persistedUnread = !awaiting && existing.status === 'unread'
    const updated: PiSessionSummary = {
      ...existing,
      status: this.resolveSessionStatus(sessionId, persistedUnread)
    }
    this.vault.upsertSessionMeta(updated)
    this.emit({ sessionId, type: 'session_updated', session: updated })
  }

  async getPendingQuestions(sessionId: string): Promise<PendingUserQuestions | null> {
    if (this.vault.getVaultPath() === null) return null
    await this.ensureVaultContext()
    const pending = this.pendingQuestions.get(sessionId)
    if (!pending) return null
    return {
      batch: pending.batch,
      progress: pending.progress
    }
  }

  async advanceQuestion(
    sessionId: string,
    step: UserQuestionStep
  ): Promise<UserQuestionProgress> {
    await this.ensureVaultContext()
    const pending = this.pendingQuestions.get(sessionId)
    if (!pending || pending.batch.id !== step?.batchId) {
      throw new Error('Those questions are no longer pending.')
    }
    if (step.revision !== pending.progress.revision) {
      throw new Error('These answers changed in another window. Review the current question.')
    }
    const index = pending.batch.questions.findIndex((q) => q.id === step.answer?.id)
    const answers = [...pending.progress.answers]
    if (index < 0 || index > answers.length || index >= pending.batch.questions.length - 1) {
      throw new Error('Choose a pending question before continuing.')
    }
    formatQuestionAnswer(pending.batch.questions[index]!, step.answer)
    answers[index] = step.answer
    const progress: UserQuestionProgress = {
      revision: step.revision + 1,
      answers
    }
    pending.progress = progress
    this.emit({
      sessionId,
      type: 'questions_pending',
      pending: { batch: pending.batch, progress }
    })
    return progress
  }

  async submitQuestions(
    sessionId: string,
    response: UserQuestionAnswers,
    revision = 0
  ): Promise<boolean> {
    await this.ensureVaultContext()
    const pending = this.pendingQuestions.get(sessionId)
    if (!pending || pending.batch.id !== response?.batchId) {
      throw new Error('Those questions are no longer pending.')
    }
    if (revision !== pending.progress.revision) {
      throw new Error('These answers changed in another window. Review the current question.')
    }
    const text = validateAndFormatQuestionAnswers(pending.batch, response)
    this.pendingQuestions.delete(sessionId)
    pending.cleanupSignal()
    this.awaitingInputSessions.delete(sessionId)
    this.emit({ sessionId, type: 'questions_pending', pending: null })
    this.emit({
      sessionId,
      type: 'questions_answered',
      toolCallId: pending.batch.id,
      record: { batch: pending.batch, saved: response }
    })
    this.emitSessionStatusUpdate(sessionId)
    pending.resolve({ text, response })
    return true
  }

  async stageChatMedia(entries: readonly MediaStagingInput[]): Promise<StagedChatMediaResult> {
    const { vaultPath } = await this.ensureVaultContext()
    return stageChatMediaEntries(vaultPath, entries)
  }

  async stageVaultChatMedia(relPath: string): Promise<StagedChatMediaResult> {
    const { vaultPath } = await this.ensureVaultContext()
    return stageVaultChatMedia(vaultPath, relPath)
  }

  async discardChatMedia(storageName: string): Promise<void> {
    if (this.vault.getVaultPath() === null) return
    const { vaultPath } = await this.ensureVaultContext()
    discardChatMedia(vaultPath, storageName)
  }

  async sendMessage(
    sessionId: string,
    text: string,
    quote?: ChatQuote,
    attachments?: ChatAttachment[]
  ): Promise<void> {
    const { vaultPath, auth } = await this.ensureVaultContext()
    const managed = await this.getOrLoadSession(sessionId)

    const validAttachments = (attachments ?? [])
      .map((item) => parseChatAttachment(item))
      .filter((item): item is ChatAttachment => item !== null)

    if (validAttachments.length > 0) {
      const activeModel = managed.session.model
      const explicitVideo = activeModel
        ? auth.getExplicitVideoSupport(activeModel.provider, activeModel.id)
        : undefined
      validateAttachmentsForModel(activeModel, validAttachments, explicitVideo)
    }

    const imageAttachments = validAttachments.filter((att) => att.kind === 'image')
    const videoAttachments = validAttachments.filter((att) => att.kind === 'video')

    const imageContents: ImageContent[] = imageAttachments.map((att) =>
      readChatImageContent(vaultPath, att, this.options.normalizeImage)
    )
    for (const video of videoAttachments) {
      const bytes = readChatMediaBytes(vaultPath, video.storageName)
      if (!bytes || bytes.byteLength === 0) {
        throw new Error(`Attached video "${video.name}" is no longer available.`)
      }
    }

    const formatted = formatUserPromptWithQuote(text, quote, (p) => this.vault.isPathInContext(p))
    const videoMarkers = videoAttachments.map((att) => formatVideoMarker(att.id)).join('\n')
    const promptForModel = [formatted, videoMarkers].filter((part) => part.length > 0).join('\n\n')

    // The model gets the quote and/or video markers inside the prompt (plus native image blocks);
    // the transcript shows the user's clean text, quote card, and rich media attachments, also after reload.
    const sanitizedQuote =
      quote && formatted !== text
        ? { ...quote, filePath: quote.isPrivateFile ? undefined : quote.filePath }
        : undefined
    const display: MessageDisplayRecord | null =
      sanitizedQuote || validAttachments.length > 0
        ? {
            prompt: promptForModel,
            text,
            ...(sanitizedQuote ? { quote: sanitizedQuote } : {}),
            ...(validAttachments.length > 0 ? { attachments: validAttachments } : {})
          }
        : null

    if (display) {
      for (const att of validAttachments) {
        managed.attachmentsById.set(att.id, att)
      }
      managed.sessionManager.appendCustomEntry(
        validAttachments.length > 0 ? MESSAGE_MEDIA_ENTRY : QUOTE_DISPLAY_ENTRY,
        display
      )
    }
    managed.messageDisplay = display

    // A normal chat message supersedes any pending ask_questions form: preserve confirmed partial
    // answers, queue the user's message via steer() so it lands right after toolResult, and resume.
    const pending = this.pendingQuestions.get(sessionId)
    if (pending) {
      const partial = formatPartialQuestionAnswers(pending.batch, pending.progress.answers)
      const savedResponse: UserQuestionAnswers = partial
        ? partial.response
        : { batchId: pending.batch.id, skip: true, answers: [] }
      const toolText = partial
        ? `${partial.text}\n\nThe user sent a chat message instead of completing the remaining questions.`
        : 'The user sent a chat message instead of answering these questions.'
      if (imageContents.length > 0) {
        await managed.session.steer(promptForModel, imageContents)
      } else {
        await managed.session.steer(promptForModel)
      }
      this.pendingQuestions.delete(sessionId)
      pending.cleanupSignal()
      this.awaitingInputSessions.delete(sessionId)
      this.emit({ sessionId, type: 'questions_pending', pending: null })
      this.emit({
        sessionId,
        type: 'questions_answered',
        toolCallId: pending.batch.id,
        record: { batch: pending.batch, saved: savedResponse }
      })
      this.emitSessionStatusUpdate(sessionId)
      pending.resolve({ text: toolText, response: savedResponse })
      return
    }

    // Generate a concise tab title asynchronously on the first message (without blocking chat streaming).
    const existingMeta = this.vault.listSessionMeta().find((m) => m.id === sessionId)
    const hasMessages = managed.sessionManager
      .getBranch()
      .some((entry) => entry.type === 'message')
    if (!hasMessages && (!existingMeta || existingMeta.title === 'New chat')) {
      const seedText =
        [quote?.text?.trim(), text.trim()].filter(Boolean).join('\n\n') ||
        validAttachments.map((att) => att.name).join(', ')
      void this.generateAndApplySessionTitle(
        managed,
        seedText,
        existingMeta?.createdAt ?? Date.now()
      )
    }

    try {
      if (imageContents.length > 0) {
        await managed.session.prompt(promptForModel, { images: imageContents })
      } else {
        await managed.session.prompt(promptForModel)
      }
    } catch (error: unknown) {
      if (managed.busy || this.awaitingInputSessions.has(sessionId)) {
        managed.busy = false
        this.awaitingInputSessions.delete(sessionId)
        const latest = this.vault.listSessionMeta().find((m) => m.id === sessionId)
        const summary = this.buildSummary(
          managed,
          latest?.title ?? 'New chat',
          latest?.createdAt ?? Date.now(),
          {
            unread: latest?.status === 'unread',
            fallbackLastUserMessageAt: latest?.lastUserMessageAt ?? null
          }
        )
        this.vault.upsertSessionMeta(summary)
        this.emit({ sessionId, type: 'session_updated', session: summary })
      }
      const message = error instanceof Error ? error.message : String(error)
      this.emit({ sessionId, type: 'error', message })
      throw error
    }
  }

  async abort(sessionId: string): Promise<void> {
    this.cancelPendingQuestions(sessionId, 'Operation aborted')
    this.cancelPendingExtensionDialog(sessionId)
    const live = this.sessions.get(sessionId)
    if (!live) return
    await live.session.abort()
  }

  async setModel(sessionId: string, provider: string, modelId: string): Promise<PiSessionSummary> {
    const { auth } = await this.ensureVaultContext()
    const rt = await auth.getRuntime()
    const model = rt.getModel(provider, modelId)
    if (!model) {
      throw new Error(`Model not found: ${provider}/${modelId}`)
    }
    const managed = await this.getOrLoadSession(sessionId)
    await managed.session.setModel(model)
    const existing = this.vault.listSessionMeta().find((m) => m.id === sessionId)
    const summary = this.buildSummary(
      managed,
      existing?.title ?? 'New chat',
      existing?.createdAt ?? Date.now(),
      {
        unread: existing?.status === 'unread',
        fallbackLastUserMessageAt: existing?.lastUserMessageAt ?? null
      }
    )
    this.vault.upsertSessionMeta(summary)
    this.emit({ sessionId, type: 'session_updated', session: summary })
    return summary
  }

  async setThinkingLevel(sessionId: string, level: PiThinkingLevel): Promise<PiSessionSummary> {
    const managed = await this.getOrLoadSession(sessionId)
    managed.session.setThinkingLevel(level as ThinkingLevel)
    const existing = this.vault.listSessionMeta().find((m) => m.id === sessionId)
    const summary = this.buildSummary(
      managed,
      existing?.title ?? 'New chat',
      existing?.createdAt ?? Date.now(),
      {
        unread: existing?.status === 'unread',
        fallbackLastUserMessageAt: existing?.lastUserMessageAt ?? null
      }
    )
    this.vault.upsertSessionMeta(summary)
    this.emit({ sessionId, type: 'session_updated', session: summary })
    return summary
  }

  // ===========================================================================
  // Providers & Auth
  // ===========================================================================

  async listProviders(): Promise<PiProviderInfo[]> {
    const { auth } = await this.ensureVaultContext()
    return auth.listProviders()
  }

  async listModels(providerId?: string): Promise<PiModelInfo[]> {
    const { auth } = await this.ensureVaultContext()
    return auth.listModels(providerId)
  }

  async startOAuthLogin(providerId: string): Promise<{ flowId: string }> {
    const { auth } = await this.ensureVaultContext()
    return auth.startOAuthLogin(providerId)
  }

  async submitOAuthCode(flowId: string, promptId: string, value: string): Promise<void> {
    const { auth } = await this.ensureVaultContext()
    auth.submitOAuthCode(flowId, promptId, value)
  }

  async setApiKey(providerId: string, apiKey: string): Promise<PiProviderInfo> {
    const { auth } = await this.ensureVaultContext()
    return auth.setApiKey(providerId, apiKey)
  }

  async logoutProvider(providerId: string): Promise<PiProviderInfo> {
    const { auth } = await this.ensureVaultContext()
    return auth.logoutProvider(providerId)
  }

  async listCustomProviders(): Promise<CustomProviderConfig[]> {
    const { auth } = await this.ensureVaultContext()
    return auth.listCustomProviders()
  }

  async saveCustomProvider(config: CustomProviderConfig): Promise<CustomProviderConfig> {
    const { auth } = await this.ensureVaultContext()
    return auth.saveCustomProvider(config)
  }

  async deleteCustomProvider(providerId: string): Promise<void> {
    const { auth } = await this.ensureVaultContext()
    return auth.deleteCustomProvider(providerId)
  }

  async discoverEndpointModels(
    baseUrl: string,
    api: CustomProviderApi,
    apiKey?: string
  ): Promise<DiscoveredEndpointModel[]> {
    const { auth } = await this.ensureVaultContext()
    return auth.discoverEndpointModels(baseUrl, api, apiKey)
  }

  async getLlamaState(): Promise<LlamaRouterState> {
    const { auth } = await this.ensureVaultContext()
    return auth.getLlamaState()
  }

  async connectLlama(serverUrl: string, apiKey?: string): Promise<LlamaRouterState> {
    const { auth } = await this.ensureVaultContext()
    return auth.connectLlama(serverUrl, apiKey)
  }

  async disconnectLlama(): Promise<LlamaRouterState> {
    const { auth } = await this.ensureVaultContext()
    return auth.disconnectLlama()
  }

  async loadLlamaModel(modelId: string): Promise<LlamaRouterState> {
    const { auth } = await this.ensureVaultContext()
    return auth.loadLlamaModel(modelId)
  }

  async unloadLlamaModel(modelId: string): Promise<LlamaRouterState> {
    const { auth } = await this.ensureVaultContext()
    return auth.unloadLlamaModel(modelId)
  }

  // ===========================================================================
  // Voice Mode Integration
  // ===========================================================================

  async getAuthManager(): Promise<PiAuthManager | null> {
    if (this.vault.getVaultPath() === null) {
      return null
    }
    const { auth } = await this.ensureVaultContext()
    return auth
  }

  async getVoiceContext(sessionId: string): Promise<PiVoiceContext> {
    const managed = await this.getOrLoadSession(sessionId)
    const resolvedContextFiles = [...this.vault.getContextScope().resolvedFiles]
    const rawMessages = managed.sessionManager.buildSessionContext().messages

    const extracted: Array<{ role: 'user' | 'assistant'; text: string }> = []
    for (const msg of rawMessages) {
      const raw = msg as unknown as Record<string, unknown>
      if (raw.role !== 'user' && raw.role !== 'assistant') continue
      const text = stripVideoMarkers(extractTextFromContent(raw.content), '[attached video]').trim()
      if (!text) continue
      extracted.push({ role: raw.role, text })
    }

    const recentTurns: Array<{ role: 'user' | 'assistant'; text: string }> = []
    let remainingChars = VOICE_RECENT_CHARS_LIMIT
    for (
      let i = extracted.length - 1;
      i >= 0 && recentTurns.length < VOICE_RECENT_TURNS_LIMIT && remainingChars > 0;
      i -= 1
    ) {
      const turn = extracted[i]!
      const clipped =
        turn.text.length > remainingChars
          ? turn.text.slice(0, remainingChars) + '…'
          : turn.text
      remainingChars -= clipped.length
      recentTurns.unshift({ role: turn.role, text: clipped })
    }

    return {
      resolvedContextFiles,
      recentTurns,
      backgroundProvider: managed.session.model?.provider ?? null,
      backgroundModel: managed.session.model?.id ?? null
    }
  }

  async runVoiceDelegation(
    sessionId: string,
    callId: string,
    task: string
  ): Promise<VoiceDelegationResult> {
    const { vaultPath, auth } = await this.ensureVaultContext()
    const managed = await this.getOrLoadSession(sessionId)
    const modelRuntime = await auth.getRuntime()

    // Ensure shadow workspace reflects the latest vault files before background tools execute.
    managed.shadow.syncFromVault()

    const childSessionManager = SessionManager.inMemory(vaultPath)
    const seedMessages = managed.sessionManager.buildSessionContext().messages
    for (const msg of seedMessages) {
      const raw = msg as unknown as { role?: unknown }
      if (
        raw.role === 'user' ||
        raw.role === 'assistant' ||
        raw.role === 'toolResult' ||
        raw.role === 'custom' ||
        raw.role === 'bashExecution'
      ) {
        childSessionManager.appendMessage(
          msg as Parameters<SessionManager['appendMessage']>[0]
        )
      }
    }

    const isolatedBuiltins = createIsolatedBuiltinTools(vaultPath, this.vault, managed.shadow)
    const notebookTools = createNotebookTools(vaultPath, this.vault)
    const workspaceTools = createWorkspaceTools(this.vault)
    const browserTools = createBrowserTools(this.options.browserBackend)

    const { session: childSession } = await createAgentSession({
      cwd: vaultPath,
      agentDir: join(vaultPath, '.piframe', 'agent'),
      modelRuntime,
      model: managed.session.model,
      thinkingLevel: managed.session.thinkingLevel,
      noTools: 'builtin',
      customTools: [...isolatedBuiltins, ...notebookTools, ...workspaceTools, ...browserTools],
      resourceLoader: managed.resourceLoader,
      sessionManager: childSessionManager,
      settingsManager: managed.settingsManager
    })

    const backgroundProvider =
      childSession.model?.provider ?? managed.session.model?.provider ?? null
    const backgroundModel = childSession.model?.id ?? managed.session.model?.id ?? null

    const outerStartedAt = Date.now()
    const outerLabel = backgroundModel ? `Background agent · ${backgroundModel}` : 'Background agent'
    const outerTool: PiToolActivity = {
      toolCallId: callId,
      toolName: 'delegate_to_agent',
      label: outerLabel,
      args: { task },
      status: 'running',
      startedAt: outerStartedAt
    }
    this.emit({ sessionId, type: 'tool_start', activity: outerTool })

    const childActiveTools = new Map<string, PiToolActivity>()
    const childTools: PiToolActivity[] = []

    const unsubChild = childSession.subscribe((event: AgentSessionEvent) => {
      switch (event.type) {
        case 'tool_execution_start': {
          const activity: PiToolActivity = {
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            args:
              event.args && typeof event.args === 'object' && !Array.isArray(event.args)
                ? (event.args as Record<string, unknown>)
                : undefined,
            status: 'running',
            startedAt: Date.now()
          }
          childActiveTools.set(event.toolCallId, activity)
          this.emit({ sessionId, type: 'tool_start', activity })
          break
        }
        case 'tool_execution_update': {
          const current = childActiveTools.get(event.toolCallId)
          const updated: PiToolActivity = {
            ...(current ?? {
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              status: 'running' as const,
              startedAt: Date.now()
            }),
            outputPreview: previewToolResult(event.partialResult)
          }
          childActiveTools.set(event.toolCallId, updated)
          this.emit({ sessionId, type: 'tool_update', activity: updated })
          break
        }
        case 'tool_execution_end': {
          const current = childActiveTools.get(event.toolCallId)
          const ended: PiToolActivity = {
            ...(current ?? {
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              startedAt: Date.now()
            }),
            status: event.isError ? 'error' : 'done',
            isError: event.isError,
            outputPreview: previewToolResult(event.result),
            endedAt: Date.now()
          }
          childActiveTools.delete(event.toolCallId)
          childTools.push(ended)
          this.emit({ sessionId, type: 'tool_end', activity: ended })
          break
        }
        default:
          break
      }
    })

    const delegationKey = `${sessionId}:${callId}`
    const handle: ActiveDelegation = {
      sessionId,
      callId,
      abort: () => childSession.abort(),
      aborted: false
    }
    this.activeDelegations.set(delegationKey, handle)
    this.emitSessionStatusUpdate(sessionId)

    try {
      await childSession.prompt(task)

      const lastMsg = [...childSession.state.messages]
        .reverse()
        .find((m) => (m as { role?: unknown }).role === 'assistant') as
        | { stopReason?: string; errorMessage?: string }
        | undefined
      const fullOutput = (childSession.getLastAssistantText() ?? '').trim()

      if (handle.aborted || lastMsg?.stopReason === 'aborted') {
        const error = 'Background task was cancelled.'
        this.emit({
          sessionId,
          type: 'tool_end',
          activity: {
            ...outerTool,
            status: 'error',
            isError: true,
            outputPreview: error,
            endedAt: Date.now(),
            childTools
          }
        })
        return {
          ok: false,
          outputForVoice: error,
          fullOutput,
          childTools,
          backgroundProvider,
          backgroundModel,
          error
        }
      }

      if (lastMsg?.stopReason === 'error') {
        const error = lastMsg.errorMessage || 'Background agent failed to complete the task.'
        this.emit({
          sessionId,
          type: 'tool_end',
          activity: {
            ...outerTool,
            status: 'error',
            isError: true,
            outputPreview: previewText(error),
            endedAt: Date.now(),
            childTools
          }
        })
        return {
          ok: false,
          outputForVoice: clipForVoice(error),
          fullOutput: fullOutput || error,
          childTools,
          backgroundProvider,
          backgroundModel,
          error
        }
      }

      const outputForVoice = fullOutput ? clipForVoice(fullOutput) : 'Done.'

      this.emit({
        sessionId,
        type: 'tool_end',
        activity: {
          ...outerTool,
          status: 'done',
          isError: false,
          outputPreview: previewText(fullOutput || outputForVoice),
          endedAt: Date.now(),
          childTools
        }
      })

      return {
        ok: true,
        outputForVoice,
        fullOutput: fullOutput || outputForVoice,
        childTools,
        backgroundProvider,
        backgroundModel
      }
    } catch (err: unknown) {
      const error =
        handle.aborted
          ? 'Background task was cancelled.'
          : err instanceof Error
            ? err.message
            : String(err)
      this.emit({
        sessionId,
        type: 'tool_end',
        activity: {
          ...outerTool,
          status: 'error',
          isError: true,
          outputPreview: previewText(error),
          endedAt: Date.now(),
          childTools
        }
      })
      return {
        ok: false,
        outputForVoice: clipForVoice(error),
        fullOutput: error,
        childTools,
        backgroundProvider,
        backgroundModel,
        error
      }
    } finally {
      if (this.activeDelegations.get(delegationKey) === handle) {
        this.activeDelegations.delete(delegationKey)
      }
      if (this.boundVaultPath === vaultPath) {
        this.emitSessionStatusUpdate(sessionId)
      }
      unsubChild()
      childSession.dispose()
    }
  }

  async cancelVoiceDelegation(sessionId: string, callId?: string): Promise<void> {
    const targets: ActiveDelegation[] = []
    if (callId) {
      const target = this.activeDelegations.get(`${sessionId}:${callId}`)
      if (target) targets.push(target)
    } else {
      for (const delegation of this.activeDelegations.values()) {
        if (delegation.sessionId === sessionId) {
          targets.push(delegation)
        }
      }
    }

    for (const target of targets) {
      target.aborted = true
      try {
        await target.abort()
      } catch {
        // ignore cancellation errors
      }
    }
  }

  async commitVoiceTurn(sessionId: string, turn: VoiceTurnCommit): Promise<PiChatMessage[]> {
    const managed = await this.getOrLoadSession(sessionId)
    const existingMeta = this.vault.listSessionMeta().find((m) => m.id === sessionId)
    const hasMessages = managed.sessionManager
      .getBranch()
      .some((entry) => entry.type === 'message')
    const shouldAutoTitle = !hasMessages && (!existingMeta || existingMeta.title === 'New chat')

    const baseTs =
      typeof turn.timestamp === 'number' && Number.isFinite(turn.timestamp)
        ? turn.timestamp
        : Date.now()
    const userText = turn.userText.trim()
    const assistantText = turn.assistantText.trim()
    const preambleText = turn.preambleText?.trim() || ''
    const provider = turn.voiceProvider.trim() || 'openai'
    const model = turn.voiceModel.trim() || 'gpt-live-1.2'
    const api = provider === 'openai' ? 'openai-live' : `${provider}-live`

    if (!userText && !preambleText && !assistantText && !turn.delegation) {
      return this.getSessionMessages(sessionId)
    }

    let offset = 0
    if (userText) {
      const userMsg: UserMessage = {
        role: 'user',
        content: userText,
        timestamp: baseTs + offset++
      }
      managed.sessionManager.appendMessage(userMsg)
    }

    if (turn.delegation) {
      const toolRequestContent: AssistantMessage['content'] = [
        ...(preambleText ? [{ type: 'text' as const, text: preambleText }] : []),
        {
          type: 'toolCall' as const,
          id: turn.delegation.callId,
          name: 'delegate_to_agent',
          arguments: { task: turn.delegation.task }
        }
      ]
      const toolUseMsg: AssistantMessage = {
        role: 'assistant',
        content: toolRequestContent,
        api,
        provider,
        model,
        usage: ZERO_USAGE,
        stopReason: 'toolUse',
        timestamp: baseTs + offset++
      }
      managed.sessionManager.appendMessage(toolUseMsg)

      const resultText =
        turn.delegation.result.fullOutput ||
        turn.delegation.result.outputForVoice ||
        turn.delegation.result.error ||
        ''
      const toolResultMsg: ToolResultMessage = {
        role: 'toolResult',
        toolCallId: turn.delegation.callId,
        toolName: 'delegate_to_agent',
        content: [{ type: 'text', text: resultText }],
        details: {
          backgroundProvider: turn.delegation.result.backgroundProvider,
          backgroundModel: turn.delegation.result.backgroundModel,
          childTools: turn.delegation.result.childTools
        } as unknown as JsonValue,
        isError: !turn.delegation.result.ok,
        timestamp: baseTs + offset++
      }
      managed.sessionManager.appendMessage(toolResultMsg)
    } else if (preambleText) {
      const preambleMsg: AssistantMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: preambleText }],
        api,
        provider,
        model,
        usage: ZERO_USAGE,
        stopReason: 'stop',
        timestamp: baseTs + offset++
      }
      managed.sessionManager.appendMessage(preambleMsg)
    }

    if (assistantText) {
      const replyMsg: AssistantMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: assistantText }],
        api,
        provider,
        model,
        usage: ZERO_USAGE,
        stopReason: 'stop',
        timestamp: baseTs + offset++
      }
      managed.sessionManager.appendMessage(replyMsg)
    }

    // Sync in-memory AgentSession state from SessionManager so follow-up text/voice turns see these messages.
    managed.session.refreshContext()

    const summary = this.buildSummary(
      managed,
      existingMeta?.title ?? 'New chat',
      existingMeta?.createdAt ?? baseTs,
      {
        unread: this.viewedSessionId !== sessionId,
        fallbackLastUserMessageAt: existingMeta?.lastUserMessageAt ?? null
      }
    )
    this.vault.upsertSessionMeta(summary)
    this.emit({ sessionId, type: 'session_updated', session: summary })

    if (shouldAutoTitle && userText) {
      void this.generateAndApplySessionTitle(
        managed,
        userText,
        existingMeta?.createdAt ?? baseTs
      )
    }

    return this.getSessionMessages(sessionId)
  }

  // ===========================================================================
  // Plugins & Packages (Sandboxed Extension Host)
  // ===========================================================================

  async listPlugins(): Promise<PiframePluginManifest[]> {
    const { plugins } = await this.ensureVaultContext()
    return plugins.getManifests()
  }

  async listPluginPackages(): Promise<PluginPackageInfo[]> {
    const { pluginPackages } = await this.ensureVaultContext()
    return pluginPackages.listConfiguredPackages()
  }

  async installPluginPackage(source: string): Promise<{
    packages: PluginPackageInfo[]
    plugins: PiframePluginManifest[]
  }> {
    const { pluginPackages } = await this.ensureVaultContext()
    await pluginPackages.install(source)
    const plugins = await this.reloadPlugins()
    return {
      packages: pluginPackages.listConfiguredPackages(),
      plugins
    }
  }

  async removePluginPackage(source: string): Promise<{
    removed: boolean
    packages: PluginPackageInfo[]
    plugins: PiframePluginManifest[]
  }> {
    const { pluginPackages } = await this.ensureVaultContext()
    const removed = await pluginPackages.remove(source)
    const plugins = await this.reloadPlugins()
    return {
      removed,
      packages: pluginPackages.listConfiguredPackages(),
      plugins
    }
  }

  async updatePluginPackages(source?: string): Promise<{
    packages: PluginPackageInfo[]
    plugins: PiframePluginManifest[]
  }> {
    const { pluginPackages } = await this.ensureVaultContext()
    await pluginPackages.update(source)
    const plugins = await this.reloadPlugins()
    return {
      packages: pluginPackages.listConfiguredPackages(),
      plugins
    }
  }

  async checkPluginUpdates(): Promise<PluginPackageInfo[]> {
    const { pluginPackages } = await this.ensureVaultContext()
    const packages = pluginPackages.listConfiguredPackages()
    const updates = await pluginPackages.checkUpdates()
    const updatable = new Set(updates.map((u) => u.source))
    return packages.map((pkg) => ({
      ...pkg,
      updateAvailable: updatable.has(pkg.source)
    }))
  }

  async setPluginEnabled(pluginIdOrPath: string, enabled: boolean): Promise<PiframePluginManifest[]> {
    const { pluginPackages } = await this.ensureVaultContext()
    await pluginPackages.setExtensionEnabled(pluginIdOrPath, enabled)
    return this.reloadPlugins()
  }

  async reloadPlugins(): Promise<PiframePluginManifest[]> {
    const { plugins, pluginPackages, extensionStage } = await this.ensureVaultContext()
    extensionStage.invalidate()
    const manifests = await this.refreshDiscoveredPlugins(plugins, pluginPackages)
    // Dispose idle sessions so they spawn a fresh sandboxed extension host on next access
    for (const managed of [...this.sessions.values()]) {
      if (!managed.busy) {
        managed.unsubscribe()
        await managed.extensionHost?.dispose()
        managed.session.dispose()
        managed.shadow.dispose()
        this.sessions.delete(managed.id)
      }
    }
    return manifests
  }

  async listExtensionCommands(sessionId?: string): Promise<ExtensionCommandInfo[]> {
    const { plugins } = await this.ensureVaultContext()
    const targetSession =
      (sessionId ? this.sessions.get(sessionId) : undefined) ??
      this.sessions.values().next().value
    const seen = new Set<string>()
    const cmds: ExtensionCommandInfo[] = []
    const pushCmd = (cmd: ExtensionCommandInfo): void => {
      if (seen.has(cmd.name)) return
      seen.add(cmd.name)
      cmds.push(cmd)
    }

    if (targetSession) {
      const init = targetSession.extensionHost?.getInitResult()
      if (init) {
        for (const c of init.commands) {
          pushCmd({ name: c.name, description: c.description, source: 'extension' })
        }
      }
      for (const prompt of targetSession.resourceLoader.getPrompts().prompts) {
        pushCmd({ name: prompt.name, description: prompt.description, source: 'prompt' })
      }
      for (const skill of targetSession.resourceLoader.getSkills().skills) {
        pushCmd({ name: `skill:${skill.name}`, description: skill.description, source: 'skill' })
      }
    }
    for (const manifest of plugins.getManifests()) {
      if (!manifest.enabled || manifest.error) continue
      for (const name of manifest.commands) {
        pushCmd({ name, source: manifest.name })
      }
    }
    return cmds
  }

  async completeExtensionCommandArgs(
    sessionId: string,
    commandName: string,
    prefix: string
  ): Promise<Array<{ value: string; label: string; description?: string }> | null> {
    const managed = this.sessions.get(sessionId)
    if (!managed?.extensionHost) return null
    return managed.extensionHost.completeCommandArgs(commandName, prefix)
  }

  async getPendingExtensionDialog(sessionId: string): Promise<PendingExtensionDialog | null> {
    if (this.vault.getVaultPath() === null) return null
    await this.ensureVaultContext()
    return this.pendingExtensionDialogs.get(sessionId)?.pending ?? null
  }

  async respondExtensionDialog(
    sessionId: string,
    requestId: string,
    response: ExtensionDialogResponse
  ): Promise<boolean> {
    const entry = this.pendingExtensionDialogs.get(sessionId)
    if (!entry || entry.pending.requestId !== requestId) return false
    this.pendingExtensionDialogs.delete(sessionId)
    entry.cleanupSignal()
    if (!this.pendingQuestions.has(sessionId)) {
      this.awaitingInputSessions.delete(sessionId)
    }
    this.emit({ sessionId, type: 'extension_dialog', pending: null })
    this.emitSessionStatusUpdate(sessionId)
    entry.resolve(response)
    return true
  }

  /**
   * Re-sync all mounted sessions' shadow workspaces when vault files or context scope change.
   */
  syncShadowsFromVault(): void {
    for (const managed of this.sessions.values()) {
      void managed.shadow.runExclusive(async () => {
        try {
          managed.shadow.syncFromVault()
        } catch {
          // ignore if session disposed mid-sync
        }
      })
    }
  }

  // ===========================================================================
  // Internals
  // ===========================================================================

  private async getOrLoadSession(sessionId: string): Promise<ManagedSession> {
    const { vaultPath, sessionsDir } = await this.ensureVaultContext()
    const existing = this.sessions.get(sessionId)
    if (existing) return existing

    const meta = this.vault.listSessionMeta().find((m) => m.id === sessionId)
    if (!meta) {
      throw new Error(`Session not found: ${sessionId}`)
    }

    const sessionManager =
      meta.sessionFile && existsSync(meta.sessionFile)
        ? SessionManager.open(meta.sessionFile, sessionsDir, vaultPath)
        : SessionManager.create(vaultPath, sessionsDir)

    // Keep JSONL session_info aligned with SQLite metadata when an unloaded session was renamed.
    const jsonlName = sessionManager.getSessionName()
    if (meta.title && jsonlName !== meta.title && (jsonlName !== undefined || meta.title !== 'New chat')) {
      sessionManager.appendSessionInfo(meta.title)
    }

    return this.mountSession(sessionManager, meta.title, sessionId)
  }

  private async mountSession(
    sessionManager: SessionManager,
    title: string,
    explicitId?: string
  ): Promise<ManagedSession> {
    const { vaultPath, auth, plugins, extensionStage } = await this.ensureVaultContext()
    const modelRuntime = await auth.getRuntime()
    const settings = this.vault.getSettings()
    const agentDir = join(vaultPath, '.piframe', 'agent')
    mkdirSync(agentDir, { recursive: true, mode: 0o700 })

    const sessionId = explicitId ?? sessionManager.getSessionId()
    const shadow = new ShadowWorkspace(this.vault, sessionId)
    shadow.syncFromVault()

    const isolatedBuiltins = createIsolatedBuiltinTools(vaultPath, this.vault, shadow)
    const notebookTools = createNotebookTools(vaultPath, this.vault)
    const workspaceTools = createWorkspaceTools(this.vault)
    const browserTools = createBrowserTools(this.options.browserBackend)
    const askQuestionsTool = createAskQuestionsTool((batch, signal) =>
      this.requestUserQuestions(sessionId, batch, signal)
    )

    const settingsManager = SettingsManager.inMemory({
      defaultProvider: settings.defaultProvider ?? undefined,
      defaultModel: settings.defaultModel ?? undefined,
      defaultThinkingLevel: settings.defaultThinkingLevel as ThinkingLevel,
      // Disable photon-based WASM resizing in Electron where photon-node is not bundled;
      // otherwise pi-coding-agent silently omits attached images when loadPhoton() returns null.
      images: { autoResize: false }
    })

    const attachmentsById = collectAttachmentsFromBranch(sessionManager.getBranch())

    // Sync already-open sessions with updated vault system prompt settings on each run,
    // and inject staged video attachments into provider-native request payloads.
    const dynamicPromptExtensionFactory: ExtensionFactory = (pi) => {
      pi.on('before_agent_start', (event) => {
        event.systemPromptOptions.customPrompt = buildPiframeSystemPrompt(
          this.vault.getSettings().systemPrompts.chat
        )
      })
      pi.on('before_provider_request', (event, ctx) => {
        const model = ctx.model
        const explicitVideo = model
          ? auth.getExplicitVideoSupport(model.provider, model.id)
          : undefined
        return injectVideosIntoProviderPayload(
          event.payload,
          model,
          (id) => attachmentsById.get(id),
          (storageName) => readChatMediaBytes(vaultPath, storageName),
          explicitVideo
        )
      })
    }

    // Late-bound references populated once AgentSession is created below.
    let boundSession: AgentSession | null = null
    let proxyHandle: SandboxedProxyHandle | null = null
    let extensionHost: SandboxedExtensionHostClient | null = null
    let composerEditorText = ''
    let toolsExpandedState = false

    const serializeModel = (
      m: {
        provider: string
        id: string
        name: string
        api: string
        baseUrl?: string
        reasoning: boolean
        input: string[]
        contextWindow: number
        maxTokens: number
        cost: { input: number; output: number; cacheRead: number; cacheWrite: number }
      } | undefined
    ): SerializedModelSummary | undefined => {
      if (!m) return undefined
      return {
        provider: m.provider,
        id: m.id,
        name: m.name,
        api: m.api,
        baseUrl: m.baseUrl,
        reasoning: m.reasoning,
        input: [...m.input],
        contextWindow: m.contextWindow,
        maxTokens: m.maxTokens,
        cost: { ...m.cost }
      }
    }

    const buildContextSnapshot = (): HostContextSnapshot => {
      const s = boundSession
      return {
        cwd: shadow.getShadowRoot(),
        model: serializeModel(s?.model),
        thinkingLevel: (s?.thinkingLevel ?? settings.defaultThinkingLevel) as ThinkingLevel,
        isIdle: s ? s.isIdle : true,
        isProjectTrusted: false,
        hasPendingMessages: s ? s.pendingMessageCount > 0 : false,
        activeTools: s ? s.getActiveToolNames() : [],
        systemPrompt: s ? s.systemPrompt : buildPiframeSystemPrompt(settings.systemPrompts.chat),
        contextUsage: s?.getContextUsage()
      }
    }

    const uiBridge = {
      select: async (
        dialogTitle: string,
        options: string[],
        timeoutMs: number | undefined,
        signal?: AbortSignal
      ): Promise<string | undefined> => {
        const res = await this.requestExtensionDialog(
          sessionId,
          { kind: 'select', title: dialogTitle, options, timeoutMs },
          signal
        )
        return res.cancelled ? undefined : res.value
      },
      confirm: async (
        dialogTitle: string,
        message: string,
        timeoutMs: number | undefined,
        signal?: AbortSignal
      ): Promise<boolean> => {
        const res = await this.requestExtensionDialog(
          sessionId,
          { kind: 'confirm', title: dialogTitle, message, timeoutMs },
          signal
        )
        return !res.cancelled && Boolean(res.confirmed)
      },
      input: async (
        dialogTitle: string,
        placeholder: string | undefined,
        timeoutMs: number | undefined,
        signal?: AbortSignal
      ): Promise<string | undefined> => {
        const res = await this.requestExtensionDialog(
          sessionId,
          { kind: 'input', title: dialogTitle, placeholder, timeoutMs },
          signal
        )
        return res.cancelled ? undefined : res.value
      },
      editor: async (
        dialogTitle: string,
        prefill: string | undefined,
        signal?: AbortSignal
      ): Promise<string | undefined> => {
        const res = await this.requestExtensionDialog(
          sessionId,
          { kind: 'editor', title: dialogTitle, prefill },
          signal
        )
        return res.cancelled ? undefined : res.value
      },
      notify: (message: string, level: 'info' | 'warning' | 'error' = 'info'): void => {
        this.emit({
          sessionId,
          type: 'extension_notify',
          notification: {
            id: randomUUID(),
            message,
            level,
            timestamp: Date.now()
          }
        })
      },
      setStatus: (key: string, text: string | null): void => {
        this.emit({
          sessionId,
          type: 'extension_ui_state',
          patch: { statuses: { [key]: text } }
        })
      },
      setWorkingMessage: (message: string | null): void => {
        this.emit({
          sessionId,
          type: 'extension_ui_state',
          patch: { workingMessage: message }
        })
      },
      setWorkingVisible: (visible: boolean): void => {
        this.emit({
          sessionId,
          type: 'extension_ui_state',
          patch: { workingVisible: visible }
        })
      },
      setTitle: (nextTitle: string): void => {
        this.emit({
          sessionId,
          type: 'extension_ui_state',
          patch: { title: nextTitle }
        })
      },
      setWidget: (
        key: string,
        value: { lines: string[]; placement?: 'aboveEditor' | 'belowEditor' } | null
      ): void => {
        this.emit({
          sessionId,
          type: 'extension_ui_state',
          patch: { widgets: { [key]: value } }
        })
      },
      setEditorText: (text: string): void => {
        composerEditorText = text
        this.emit({
          sessionId,
          type: 'extension_ui_state',
          patch: { editorText: text }
        })
      },
      pasteToEditor: (text: string): void => {
        composerEditorText += text
        this.emit({
          sessionId,
          type: 'extension_ui_state',
          patch: { pasteToEditor: text }
        })
      },
      setToolsExpanded: (expanded: boolean): void => {
        toolsExpandedState = expanded
      }
    }

    const stageInputs = plugins.getStageInputs()
    if (stageInputs.length > 0) {
      const staged = await extensionStage.stageAsync(stageInputs)
      if (staged.entries.length > 0) {
        const hostClient = new SandboxedExtensionHostClient({
          realVaultPath: vaultPath,
          shadow,
          staged,
          userDataDir: this.options.userDataDir,
          callbacks: {
            getContextSnapshot: buildContextSnapshot,
            getReadViews: () => {
              const allModels = modelRuntime
                .getModels()
                .map((m) => serializeModel(m))
                .filter((m): m is SerializedModelSummary => m !== undefined)
              const availModels = modelRuntime
                .getAvailableSnapshot()
                .map((m) => serializeModel(m))
                .filter((m): m is SerializedModelSummary => m !== undefined)
              return {
                entries: sessionManager.getEntries(),
                branch: sessionManager.getBranch(),
                leafId: sessionManager.getLeafId(),
                sessionName: sessionManager.getSessionName(),
                header: sessionManager.getHeader(),
                modelsAll: allModels,
                modelsAvailable: availModels,
                editorText: composerEditorText,
                toolsExpanded: toolsExpandedState
              }
            },
            sendMessage: async (params) => {
              if (!boundSession) return
              // When triggerTurn is true, kick off the agent turn without blocking the
              // extension command/tool RPC (otherwise a tool called during that turn would
              // wait on the calling command). When triggerTurn is false/omitted, await
              // persistence so the custom_message entry is written before the command returns.
              if (params.options?.triggerTurn) {
                void boundSession.sendCustomMessage(params.message, params.options).catch((err) => {
                  this.emit({
                    sessionId,
                    type: 'error',
                    message: `Extension sendMessage failed: ${err instanceof Error ? err.message : String(err)}`
                  })
                })
                return
              }
              try {
                await boundSession.sendCustomMessage(params.message, params.options)
              } catch (err) {
                this.emit({
                  sessionId,
                  type: 'error',
                  message: `Extension sendMessage failed: ${err instanceof Error ? err.message : String(err)}`
                })
              }
            },
            sendUserMessage: (params) => {
              if (!boundSession) return
              void boundSession.sendUserMessage(params.content, params.options).catch((err) => {
                this.emit({
                  sessionId,
                  type: 'error',
                  message: `Extension sendUserMessage failed: ${err instanceof Error ? err.message : String(err)}`
                })
              })
            },
            appendEntry: (customType, data) => {
              sessionManager.appendCustomEntry(customType, data)
            },
            appendUsage: (record) => {
              const typed = record as {
                kind: string
                provider: string
                model: string
                usage: Usage
                note?: string
              }
              sessionManager.appendUsage(
                typed.kind,
                typed.provider,
                typed.model,
                typed.usage,
                typed.note
              )
            },
            setSessionName: (name) => {
              boundSession?.setSessionName(name)
            },
            setLabel: (entryId, label) => {
              sessionManager.appendLabelChange(entryId, label)
            },
            setActiveTools: (toolNames) => {
              boundSession?.setActiveToolsByName(toolNames)
            },
            setModel: async (provider, id) => {
              if (!boundSession) return false
              const m = modelRuntime.getModel(provider, id)
              if (!m || !modelRuntime.hasConfiguredAuth(m.provider)) return false
              await boundSession.setModel(m)
              return true
            },
            setThinkingLevel: (level) => {
              boundSession?.setThinkingLevel(level)
            },
            abort: () => {
              void boundSession?.abort()
            },
            compact: (customInstructions) => {
              void boundSession?.compact(customInstructions).catch(() => {})
            },
            executeNestedTool: async (parentToolCallId, name, args, signal) => {
              const runner = (boundSession as unknown as {
                _extensionRunner?: {
                  createToolContext: (
                    id: string,
                    sig?: AbortSignal
                  ) => {
                    executeTool: (
                      toolName: string,
                      toolArgs: unknown,
                      opts?: { signal?: AbortSignal }
                    ) => Promise<unknown>
                  }
                }
              })?._extensionRunner
              if (!runner) {
                return {
                  toolCall: { type: 'toolCall', id: `${parentToolCallId}/0`, name, arguments: {} },
                  result: {
                    content: [{ type: 'text', text: 'Nested tool calls are unavailable.' }],
                    details: {}
                  },
                  isError: true
                }
              }
              const toolCtx = runner.createToolContext(parentToolCallId, signal)
              return (await toolCtx.executeTool(name, args, { signal })) as never
            },
            onDynamicToolRegistered: (tool) => {
              proxyHandle?.registerDynamicTool(tool)
            },
            onDynamicProviderRegistered: (reg) => {
              proxyHandle?.registerDynamicProvider(reg)
            },
            onDynamicProviderUnregistered: (name) => {
              proxyHandle?.unregisterDynamicProvider(name)
            },
            onDynamicVirtualModelRegistered: (reg) => {
              proxyHandle?.registerDynamicVirtualModel(reg)
            },
            onDynamicVirtualModelUnregistered: (provider, id) => {
              proxyHandle?.unregisterDynamicVirtualModel(provider, id)
            },
            onError: (err) => {
              this.emit({
                sessionId,
                type: 'error',
                message: `Extension error (${err.event}): ${err.error}`
              })
            },
            onCrash: (message) => {
              this.emit({ sessionId, type: 'error', message })
            },
            ui: uiBridge,
            cmd: {
              waitForIdle: async () => {
                await boundSession?.agent.waitForIdle()
              },
              newSession: async () => {
                await this.createSession()
                return { cancelled: false }
              },
              reload: async () => {
                await this.reloadPlugins()
              }
            }
          }
        })

        try {
          const initResult = await hostClient.start()
          extensionHost = hostClient
          proxyHandle = createSandboxedExtensionProxy(hostClient, initResult)

          const warningsByPath = new Map<string, string[]>()
          for (const w of initResult.warnings) {
            const list = warningsByPath.get(w.path) ?? []
            list.push(w.warning)
            warningsByPath.set(w.path, list)
          }

          const summaries: ExtensionLoadSummary[] = [
            ...initResult.extensions.map((ext) => ({
              path: ext.stagedPath,
              originalPath: ext.originalPath,
              tools: ext.tools,
              commands: ext.commands,
              warnings: warningsByPath.get(ext.stagedPath)
            })),
            ...initResult.errors.map((err) => ({
              path: err.path,
              originalPath: err.originalPath,
              tools: [],
              commands: [],
              error: err.error
            }))
          ]
          plugins.applyLoadSummaries(summaries)
        } catch (err: unknown) {
          await hostClient.dispose()
          const msg = err instanceof Error ? err.message : String(err)
          plugins.applyLoadSummaries(
            staged.entries.map((entry) => ({
              path: entry.originalPath,
              originalPath: entry.originalPath,
              tools: [],
              commands: [],
              error: `Failed to start sandboxed extension host: ${msg}`
            }))
          )
        }
      }
    }

    const extensionFactories: ExtensionFactory[] = [
      dynamicPromptExtensionFactory,
      createIsolationExtensionFactory(this.vault, {
        isSandboxedTool: (toolName) => proxyHandle?.getSandboxedToolNames().has(toolName) ?? false,
        getShadowRoot: () => shadow.getShadowRoot()
      })
    ]
    if (proxyHandle) {
      extensionFactories.push(proxyHandle.factory)
    }

    // CRITICAL: `noExtensions: true` ensures Electron Main NEVER imports third-party extension
    // code directly; `noContextFiles`, `noSkills`, `noPromptTemplates`, `noThemes` prevent
    // upstream DefaultResourceLoader from scanning excluded vault directories (e.g. AGENTS.md).
    // Package-bundled skills/prompts are passed explicitly via additional*Paths.
    const resourceLoader = new DefaultResourceLoader({
      cwd: vaultPath,
      agentDir,
      settingsManager,
      noExtensions: true,
      noContextFiles: true,
      noThemes: true,
      noSkills: true,
      noPromptTemplates: true,
      additionalSkillPaths: plugins.getPackageSkillPaths(),
      additionalPromptTemplatePaths: plugins.getPackagePromptPaths(),
      extensionFactories,
      systemPromptOverride: () =>
        buildPiframeSystemPrompt(this.vault.getSettings().systemPrompts.chat)
    })
    await resourceLoader.reload()

    const preferredModel =
      settings.defaultProvider && settings.defaultModel
        ? modelRuntime.getModel(settings.defaultProvider, settings.defaultModel)
        : undefined

    const { session } = await createAgentSession({
      cwd: vaultPath,
      agentDir,
      modelRuntime,
      model: preferredModel,
      thinkingLevel: settings.defaultThinkingLevel as ThinkingLevel,
      noTools: 'builtin',
      customTools: [
        ...isolatedBuiltins,
        ...notebookTools,
        ...workspaceTools,
        ...browserTools,
        askQuestionsTool
      ],
      resourceLoader,
      sessionManager,
      settingsManager
    })

    boundSession = session

    // Bind extensions in non-TUI (`rpc`) mode so `session_start`, `resources_discover`,
    // Layer-2 UI dialogs, and error listeners all run natively.
    const sessionUiContext: ExtensionUIContext = {
      select: (dialogTitle, options, opts) =>
        uiBridge.select(dialogTitle, options, opts?.timeout, opts?.signal),
      confirm: (dialogTitle, message, opts) =>
        uiBridge.confirm(dialogTitle, message, opts?.timeout, opts?.signal),
      input: (dialogTitle, placeholder, opts) =>
        uiBridge.input(dialogTitle, placeholder, opts?.timeout, opts?.signal),
      editor: (dialogTitle, prefill) => uiBridge.editor(dialogTitle, prefill),
      notify: (message, type) => uiBridge.notify(message, type ?? 'info'),
      onTerminalInput: () => () => {},
      setStatus: (key, text) => uiBridge.setStatus(key, text ?? null),
      setWorkingMessage: (message) => uiBridge.setWorkingMessage(message ?? null),
      setWorkingVisible: (visible) => uiBridge.setWorkingVisible(visible),
      setWorkingIndicator: () => {},
      setHiddenThinkingLabel: () => {},
      setWidget: (key, content, options) => {
        if (content === undefined) uiBridge.setWidget(key, null)
        else if (Array.isArray(content)) {
          uiBridge.setWidget(key, { lines: content.map(String), placement: options?.placement })
        }
      },
      setFooter: () => {},
      setHeader: () => {},
      setTitle: (nextTitle) => uiBridge.setTitle(nextTitle),
      custom: async () => undefined as never,
      pasteToEditor: (text) => uiBridge.pasteToEditor(text),
      setEditorText: (text) => uiBridge.setEditorText(text),
      getEditorText: () => composerEditorText,
      addAutocompleteProvider: () => {},
      setEditorComponent: () => {},
      getEditorComponent: () => undefined,
      theme: {} as ExtensionUIContext['theme'],
      getAllThemes: () => [],
      getTheme: () => undefined,
      setTheme: () => ({ success: false, error: 'TUI themes are not supported in desktop UI mode.' }),
      getToolsExpanded: () => toolsExpandedState,
      setToolsExpanded: (expanded) => uiBridge.setToolsExpanded(expanded)
    }

    await session.bindExtensions({
      mode: 'rpc',
      uiContext: sessionUiContext,
      commandContextActions: {
        waitForIdle: async () => {
          await session.agent.waitForIdle()
        },
        newSession: async () => {
          await this.createSession()
          return { cancelled: false }
        },
        fork: async () => ({ cancelled: true }),
        navigateTree: async () => ({ cancelled: true }),
        switchSession: async () => ({ cancelled: true }),
        reload: async () => {
          await this.reloadPlugins()
        }
      },
      onError: (err) => {
        this.emit({
          sessionId,
          type: 'error',
          message: `Extension error (${err.event}): ${shadow.scrubOutput(err.error)}`
        })
      }
    })

    if (extensionHost) {
      shadow.startWatchingShadow()
    }

    const sessionFile = sessionManager.getSessionFile() ?? ''
    const managed: ManagedSession = {
      id: sessionId,
      sessionFile,
      session,
      sessionManager,
      resourceLoader,
      settingsManager,
      shadow,
      extensionHost,
      unsubscribe: () => {},
      busy: false,
      activeTools: new Map(),
      messageSeq: 0,
      activeMessageId: null,
      messageDisplay: null,
      attachmentsById
    }

    managed.unsubscribe = session.subscribe((event: AgentSessionEvent) => {
      this.handleSessionEvent(managed, event, title)
    })

    this.sessions.set(sessionId, managed)
    return managed
  }

  private handleSessionEvent(
    managed: ManagedSession,
    event: AgentSessionEvent,
    fallbackTitle: string
  ): void {
    const sessionId = managed.id

    switch (event.type) {
      case 'agent_start': {
        managed.busy = true
        this.awaitingInputSessions.delete(sessionId)
        this.emit({ sessionId, type: 'agent_start' })
        const existing = this.vault.listSessionMeta().find((m) => m.id === sessionId)
        const summary = this.buildSummary(
          managed,
          existing?.title ?? fallbackTitle,
          existing?.createdAt ?? Date.now(),
          {
            unread: false,
            fallbackLastUserMessageAt: existing?.lastUserMessageAt ?? null
          }
        )
        this.vault.upsertSessionMeta(summary)
        this.emit({ sessionId, type: 'session_updated', session: summary })
        break
      }

      case 'agent_end': {
        this.cancelPendingQuestions(sessionId, 'Operation aborted')
        managed.busy = false
        this.awaitingInputSessions.delete(sessionId)
        managed.activeTools.clear()
        managed.activeMessageId = null
        const existing = this.vault.listSessionMeta().find((m) => m.id === sessionId)
        const unread = this.viewedSessionId !== sessionId
        const summary = this.buildSummary(
          managed,
          existing?.title ?? fallbackTitle,
          existing?.createdAt ?? Date.now(),
          {
            unread,
            fallbackLastUserMessageAt: existing?.lastUserMessageAt ?? null
          }
        )
        this.vault.upsertSessionMeta(summary)
        this.emit({ sessionId, type: 'agent_end' })
        this.emit({ sessionId, type: 'session_updated', session: summary })
        break
      }

      case 'message_start': {
        const id = `${sessionId}-msg-${++managed.messageSeq}`
        managed.activeMessageId = id
        const thinkingLevel = parseThinkingLevel(managed.session.thinkingLevel)
        const converted = convertAgentMessageToChatMessage(event.message, id, thinkingLevel)
        const msg = converted && applyMessageDisplay(converted, managed.messageDisplay)
        if (msg) {
          this.emit({ sessionId, type: 'message_start', message: msg })
          if (msg.role === 'user') {
            this.recordUserMessageTimestamp(managed, msg.timestamp, fallbackTitle)
          }
        }
        break
      }

      case 'message_update': {
        const inner = event.assistantMessageEvent
        if (inner.type === 'text_delta' && inner.delta) {
          this.emit({ sessionId, type: 'text_delta', delta: inner.delta })
        } else if (inner.type === 'thinking_delta' && inner.delta) {
          this.emit({ sessionId, type: 'thinking_delta', delta: inner.delta })
        }
        break
      }

      case 'message_end': {
        const id = managed.activeMessageId ?? `${sessionId}-msg-${++managed.messageSeq}`
        managed.activeMessageId = null
        const thinkingLevel = parseThinkingLevel(managed.session.thinkingLevel)
        const converted = convertAgentMessageToChatMessage(event.message, id, thinkingLevel)
        const msg = converted && applyMessageDisplay(converted, managed.messageDisplay)
        if (msg) {
          this.emit({ sessionId, type: 'message_end', message: msg })
          if (msg.role === 'user') {
            this.recordUserMessageTimestamp(managed, msg.timestamp, fallbackTitle)
          }
        }
        break
      }

      case 'tool_execution_start': {
        const activity: PiToolActivity = {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args:
            event.args && typeof event.args === 'object' && !Array.isArray(event.args)
              ? (event.args as Record<string, unknown>)
              : undefined,
          status: 'running',
          startedAt: Date.now()
        }
        managed.activeTools.set(event.toolCallId, activity)
        this.emit({ sessionId, type: 'tool_start', activity })
        break
      }

      case 'tool_execution_update': {
        const current = managed.activeTools.get(event.toolCallId)
        const updated: PiToolActivity = {
          ...(current ?? {
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            status: 'running' as const,
            startedAt: Date.now()
          }),
          outputPreview: previewToolResult(event.partialResult)
        }
        managed.activeTools.set(event.toolCallId, updated)
        this.emit({ sessionId, type: 'tool_update', activity: updated })
        break
      }

      case 'tool_execution_end': {
        const current = managed.activeTools.get(event.toolCallId)
        const ended: PiToolActivity = {
          ...(current ?? {
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            startedAt: Date.now()
          }),
          status: event.isError ? 'error' : 'done',
          isError: event.isError,
          outputPreview: previewToolResult(event.result),
          endedAt: Date.now()
        }
        managed.activeTools.delete(event.toolCallId)
        this.emit({ sessionId, type: 'tool_end', activity: ended })
        break
      }

      default:
        break
    }
  }

  private cancelTitleGeneration(sessionId: string): void {
    const controller = this.titleControllers.get(sessionId)
    if (controller) {
      controller.abort()
      this.titleControllers.delete(sessionId)
    }
  }

  private applyAutoTitleIfUnchanged(
    vaultPath: string,
    managed: ManagedSession,
    title: string,
    createdAt: number
  ): void {
    if (this.boundVaultPath !== vaultPath) return
    const currentMeta = this.vault.listSessionMeta().find((m) => m.id === managed.id)
    if (!currentMeta || currentMeta.title !== 'New chat') return
    const live = this.sessions.get(managed.id)
    if (live) {
      live.sessionManager.appendSessionInfo(title)
    }
    const summary: PiSessionSummary = live
      ? this.buildSummary(live, title, currentMeta.createdAt ?? createdAt, {
          unread: currentMeta.status === 'unread',
          fallbackLastUserMessageAt: currentMeta.lastUserMessageAt
        })
      : {
          ...currentMeta,
          title,
          updatedAt: Date.now(),
          status: this.resolveSessionStatus(managed.id, currentMeta.status === 'unread')
        }
    this.vault.upsertSessionMeta(summary)
    this.emit({ sessionId: managed.id, type: 'session_updated', session: summary })
  }

  private async generateAndApplySessionTitle(
    managed: ManagedSession,
    seedText: string,
    createdAt: number
  ): Promise<void> {
    const sessionId = managed.id
    const fallback = deriveSessionTitle(seedText || 'New chat')
    this.cancelTitleGeneration(sessionId)
    const controller = new AbortController()
    this.titleControllers.set(sessionId, controller)

    let vaultPath: string | null = null
    try {
      const ctx = await this.ensureVaultContext()
      vaultPath = ctx.vaultPath
      const modelRuntime = await ctx.auth.getRuntime()
      const settings = this.vault.getSettings()

      const configuredTitleModel =
        settings.titleProvider &&
        settings.titleModel &&
        modelRuntime.hasConfiguredAuth(settings.titleProvider)
          ? modelRuntime.getModel(settings.titleProvider, settings.titleModel)
          : undefined
      const fallbackDefaultModel =
        settings.defaultProvider &&
        settings.defaultModel &&
        modelRuntime.hasConfiguredAuth(settings.defaultProvider)
          ? modelRuntime.getModel(settings.defaultProvider, settings.defaultModel)
          : undefined
      const titleModel = configuredTitleModel ?? managed.session.model ?? fallbackDefaultModel

      if (!titleModel || !seedText.trim()) {
        if (!controller.signal.aborted) {
          this.applyAutoTitleIfUnchanged(vaultPath, managed, fallback, createdAt)
        }
        return
      }

      const trimmedSeed = seedText.trim().slice(0, 1200)
      const reasoning: AiReasoningLevel | undefined =
        settings.titleThinkingLevel === 'off'
          ? undefined
          : (settings.titleThinkingLevel as AiReasoningLevel)

      const aiContext: AiContext = {
        systemPrompt: settings.systemPrompts.title.trim() || DEFAULT_TITLE_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: trimmedSeed, timestamp: Date.now() }]
      }

      const response = await modelRuntime.completeSimple(titleModel, aiContext, {
        reasoning,
        ...(reasoning ? {} : { maxTokens: 64 }),
        signal: controller.signal
      })

      if (controller.signal.aborted) return

      const generated =
        response.stopReason === 'error'
          ? null
          : sanitizeGeneratedTitle(extractTextFromContent(response.content))
      this.applyAutoTitleIfUnchanged(vaultPath, managed, generated ?? fallback, createdAt)
    } catch {
      if (vaultPath && !controller.signal.aborted) {
        this.applyAutoTitleIfUnchanged(vaultPath, managed, fallback, createdAt)
      }
    } finally {
      if (this.titleControllers.get(sessionId) === controller) {
        this.titleControllers.delete(sessionId)
      }
    }
  }

  private requestUserQuestions(
    sessionId: string,
    batch: UserQuestionBatch,
    signal?: AbortSignal
  ): Promise<AskQuestionsResolution> {
    if (signal?.aborted) {
      return Promise.reject(new Error('Operation aborted'))
    }

    if (this.pendingQuestions.has(sessionId)) {
      this.cancelPendingQuestions(sessionId, 'Superseded by new questions')
    }

    return new Promise<AskQuestionsResolution>((resolve, reject) => {
      const onAbort = (): void => {
        this.cancelPendingQuestions(sessionId, 'Operation aborted')
      }
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true })
      }
      const entry: PendingQuestionEntry = {
        batch,
        progress: { revision: 0, answers: [] },
        resolve,
        reject,
        cleanupSignal: () => {
          signal?.removeEventListener('abort', onAbort)
        }
      }
      this.pendingQuestions.set(sessionId, entry)
      this.awaitingInputSessions.add(sessionId)
      this.emit({
        sessionId,
        type: 'questions_pending',
        pending: { batch: entry.batch, progress: entry.progress }
      })
      this.emitSessionStatusUpdate(sessionId)
    })
  }

  private cancelPendingQuestions(sessionId: string, reason: string): void {
    const pending = this.pendingQuestions.get(sessionId)
    if (!pending) return
    this.pendingQuestions.delete(sessionId)
    pending.cleanupSignal()
    if (!this.pendingExtensionDialogs.has(sessionId)) {
      this.awaitingInputSessions.delete(sessionId)
    }
    this.emit({ sessionId, type: 'questions_pending', pending: null })
    this.emitSessionStatusUpdate(sessionId)
    pending.reject(new Error(reason))
  }

  private requestExtensionDialog(
    sessionId: string,
    spec: Omit<PendingExtensionDialog, 'requestId' | 'sessionId'>,
    signal?: AbortSignal
  ): Promise<ExtensionDialogResponse> {
    if (signal?.aborted) {
      return Promise.resolve({ cancelled: true })
    }
    if (this.pendingExtensionDialogs.has(sessionId)) {
      this.cancelPendingExtensionDialog(sessionId)
    }

    const requestId = randomUUID()
    const pending: PendingExtensionDialog = {
      ...spec,
      requestId,
      sessionId
    }

    return new Promise<ExtensionDialogResponse>((resolvePromise) => {
      let timer: NodeJS.Timeout | undefined

      const cleanup = (): void => {
        if (timer) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }

      const onAbort = (): void => {
        this.cancelPendingExtensionDialog(sessionId)
      }

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true })
      }
      if (spec.timeoutMs && spec.timeoutMs > 0) {
        timer = setTimeout(() => {
          this.cancelPendingExtensionDialog(sessionId)
        }, spec.timeoutMs)
      }

      this.pendingExtensionDialogs.set(sessionId, {
        pending,
        resolve: (res) => {
          cleanup()
          resolvePromise(res)
        },
        cleanupSignal: cleanup
      })
      this.awaitingInputSessions.add(sessionId)
      this.emit({ sessionId, type: 'extension_dialog', pending })
      this.emitSessionStatusUpdate(sessionId)
    })
  }

  private cancelPendingExtensionDialog(sessionId: string): void {
    const entry = this.pendingExtensionDialogs.get(sessionId)
    if (!entry) return
    this.pendingExtensionDialogs.delete(sessionId)
    entry.cleanupSignal()
    if (!this.pendingQuestions.has(sessionId)) {
      this.awaitingInputSessions.delete(sessionId)
    }
    this.emit({ sessionId, type: 'extension_dialog', pending: null })
    this.emitSessionStatusUpdate(sessionId)
    entry.resolve({ cancelled: true })
  }

  private hasActiveVoiceDelegation(sessionId: string): boolean {
    for (const delegation of this.activeDelegations.values()) {
      if (delegation.sessionId === sessionId && !delegation.aborted) {
        return true
      }
    }
    return false
  }

  private emitSessionStatusUpdate(sessionId: string): void {
    const existing = this.vault.listSessionMeta().find((m) => m.id === sessionId)
    if (!existing) return
    const updated: PiSessionSummary = {
      ...existing,
      status: this.resolveSessionStatus(sessionId, existing.status === 'unread')
    }
    this.emit({ sessionId, type: 'session_updated', session: updated })
  }

  private resolveSessionStatus(sessionId: string, persistedUnread: boolean): PiSessionStatus {
    if (this.awaitingInputSessions.has(sessionId)) {
      return 'awaiting_input'
    }
    const live = this.sessions.get(sessionId)
    if (live?.busy || this.hasActiveVoiceDelegation(sessionId)) {
      return 'working'
    }
    if (persistedUnread) {
      return 'unread'
    }
    return 'idle'
  }

  private recordUserMessageTimestamp(
    managed: ManagedSession,
    timestamp: number,
    fallbackTitle: string
  ): void {
    const normalizedTs = Number.isFinite(timestamp) ? Math.trunc(timestamp) : Date.now()
    const existing = this.vault.listSessionMeta().find((m) => m.id === managed.id)
    if (existing && existing.lastUserMessageAt === normalizedTs) {
      return
    }
    const summary = this.buildSummary(
      managed,
      existing?.title ?? fallbackTitle,
      existing?.createdAt ?? normalizedTs,
      {
        unread: false,
        fallbackLastUserMessageAt: normalizedTs,
        overrideLastUserMessageAt: normalizedTs
      }
    )
    this.vault.upsertSessionMeta(summary)
    this.emit({ sessionId: managed.id, type: 'session_updated', session: summary })
  }

  private buildSummary(
    managed: ManagedSession,
    title: string,
    createdAt: number,
    options: {
      unread: boolean
      fallbackLastUserMessageAt: number | null
      overrideLastUserMessageAt?: number
    }
  ): PiSessionSummary {
    const branch = managed.sessionManager.getBranch()
    const messageCount = buildChatMessagesFromBranch(branch).length
    const branchLastUserMessageAt = extractLastUserMessageAt(branch)
    const lastUserMessageAt =
      options.overrideLastUserMessageAt !== undefined
        ? branchLastUserMessageAt !== null
          ? Math.max(options.overrideLastUserMessageAt, branchLastUserMessageAt)
          : options.overrideLastUserMessageAt
        : branchLastUserMessageAt ?? options.fallbackLastUserMessageAt
    const activeModel = managed.session.model
    const thinking = (managed.session.thinkingLevel ?? 'medium') as PiThinkingLevel
    const sessionFile = managed.sessionManager.getSessionFile() ?? managed.sessionFile

    return {
      id: managed.id,
      sessionFile,
      title: managed.sessionManager.getSessionName() ?? title,
      createdAt,
      updatedAt: Date.now(),
      lastUserMessageAt,
      messageCount,
      provider: activeModel?.provider ?? null,
      modelId: activeModel?.id ?? null,
      thinkingLevel: thinking,
      status: this.resolveSessionStatus(managed.id, options.unread)
    }
  }
}
