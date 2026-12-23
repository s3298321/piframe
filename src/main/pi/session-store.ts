/**
 * Pure Node.js reader/scanner for `pi` JSONL session files under `<vault>/.piframe/sessions/`.
 * Zero dependency on `@earendil-works/pi-coding-agent`.
 *
 * Supports v1 (linear) and v2/v3 (tree via `id`/`parentId`), reconstructs the active branch,
 * pairs tool calls with tool results (preserving `details` for Phase 2 extension renderers),
 * preserves `custom` entries (`customData`), and derives fallback titles from the first user message.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import type {
  ChatAttachment,
  ChatQuote,
  PiChatMessage,
  PiSessionSummary,
  PiThinkingLevel,
  PiToolActivity
} from '../../shared/types'
import { isValidChatMediaFileName, PIFRAME_DIR, toChatMediaUrl } from '../vault/paths'

const VALID_THINKING_LEVELS = new Set<PiThinkingLevel>([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
])

const MAX_TOOL_PREVIEW_CHARS = 600
const MAX_FALLBACK_TITLE_CHARS = 60

export interface RawSessionHeader {
  type: 'session'
  version?: number
  id: string
  timestamp?: string
  cwd?: string
  parentSession?: string
}

export interface RawSessionEntry {
  type: string
  id?: string
  parentId?: string | null
  timestamp?: string
  [key: string]: unknown
}

export interface ParsedSessionFile {
  header: RawSessionHeader | null
  entries: RawSessionEntry[]
  branch: RawSessionEntry[]
}

export function getVaultSessionsDir(vaultPath: string): string {
  return path.join(vaultPath, PIFRAME_DIR, 'sessions')
}

export function ensureVaultSessionsDir(vaultPath: string): string {
  const dir = getVaultSessionsDir(vaultPath)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Parses JSONL session text strictly on LF (`\n`), stripping optional CR (`\r`). */
export function parseSessionJsonl(raw: string): ParsedSessionFile {
  let header: RawSessionHeader | null = null
  const entries: RawSessionEntry[] = []

  const lines = raw.split('\n')
  for (const rawLine of lines) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (line.trim().length === 0) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const obj = parsed as Record<string, unknown>
    if (obj.type === 'session' && typeof obj.id === 'string') {
      header = obj as unknown as RawSessionHeader
      continue
    }
    if (typeof obj.type === 'string') {
      entries.push(obj as RawSessionEntry)
    }
  }

  const branch = reconstructActiveBranch(entries)
  return { header, entries, branch }
}

/**
 * Reconstructs the active branch from `entries`:
 * - Tree sessions (v2/v3 with `id`/`parentId`): walk backward from the last entry with an `id`.
 * - Linear sessions (v1 without `id`): return entries in order.
 */
export function reconstructActiveBranch(entries: readonly RawSessionEntry[]): RawSessionEntry[] {
  if (entries.length === 0) return []

  const byId = new Map<string, RawSessionEntry>()
  let leaf: RawSessionEntry | null = null

  for (const entry of entries) {
    if (typeof entry.id === 'string' && entry.id.length > 0) {
      byId.set(entry.id, entry)
      leaf = entry
    }
  }

  if (!leaf) {
    return [...entries]
  }

  const reversed: RawSessionEntry[] = []
  const visited = new Set<string>()
  let cursor: RawSessionEntry | undefined = leaf

  while (cursor) {
    reversed.push(cursor)
    if (cursor.id) visited.add(cursor.id)
    const parentId = typeof cursor.parentId === 'string' ? cursor.parentId : null
    if (!parentId || visited.has(parentId)) break
    cursor = byId.get(parentId)
  }

  reversed.reverse()
  return reversed
}

export function extractTextFromContent(content: unknown): string {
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

export function extractThinkingFromContent(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined
  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const typed = block as { type?: unknown; thinking?: unknown; text?: unknown }
    if (typed.type === 'thinking') {
      if (typeof typed.thinking === 'string') parts.push(typed.thinking)
      else if (typeof typed.text === 'string') parts.push(typed.text)
    }
  }
  const joined = parts.join('\n').trim()
  return joined.length > 0 ? joined : undefined
}

export function truncateToolPreview(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length <= MAX_TOOL_PREVIEW_CHARS) return trimmed
  return `${trimmed.slice(0, MAX_TOOL_PREVIEW_CHARS)}…`
}

export function formatToolResultPreview(content: unknown): string {
  if (typeof content === 'string') return truncateToolPreview(content)
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const b = block as Record<string, unknown>
    if (b.type === 'text' && typeof b.text === 'string') {
      parts.push(b.text)
    } else if (b.type === 'image') {
      parts.push('[image]')
    }
  }
  return truncateToolPreview(parts.join('\n'))
}

function parseTimestampMs(raw: unknown, fallback: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw.length > 0) {
    const parsed = Date.parse(raw)
    if (!Number.isNaN(parsed)) return parsed
  }
  return fallback
}

export function deriveFallbackTitleFromText(text: string): string {
  // Strip any leading `[Selected excerpt ...]` or `[Quoted from ...]` + blockquote prefix.
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let idx = 0
  if (
    lines[0]?.startsWith('[Selected excerpt from ') ||
    lines[0]?.startsWith('[Quoted from ')
  ) {
    idx = 1
    while (idx < lines.length && (lines[idx]!.trim() === '' || lines[idx]!.startsWith('>'))) {
      idx += 1
    }
  }
  const body = lines.slice(idx).join(' ').replace(/\s+/g, ' ').trim()
  const candidate = body || text.replace(/\s+/g, ' ').trim()
  if (!candidate) return 'New chat'
  if (candidate.length <= MAX_FALLBACK_TITLE_CHARS) return candidate
  return `${candidate.slice(0, MAX_FALLBACK_TITLE_CHARS - 1).trimEnd()}…`
}

interface DisplayRecord {
  prompt: string
  text: string
  quote?: ChatQuote
  attachments?: ChatAttachment[]
}

function parseLegacyDisplayRecord(data: unknown): DisplayRecord | null {
  if (!data || typeof data !== 'object') return null
  const raw = data as Record<string, unknown>
  if (typeof raw.prompt !== 'string' || typeof raw.text !== 'string') return null
  let quote: ChatQuote | undefined
  if (raw.quote && typeof raw.quote === 'object') {
    const q = raw.quote as Record<string, unknown>
    if (typeof q.text === 'string' && typeof q.source === 'string') {
      quote = {
        text: q.text,
        source: q.source as ChatQuote['source'],
        ...(typeof q.filePath === 'string' ? { filePath: q.filePath } : {}),
        ...(typeof q.lineStart === 'number' ? { lineStart: q.lineStart } : {}),
        ...(typeof q.lineEnd === 'number' ? { lineEnd: q.lineEnd } : {}),
        ...(q.meta && typeof q.meta === 'object' && !Array.isArray(q.meta)
          ? { meta: q.meta as Record<string, unknown> }
          : {})
      }
    }
  }
  let attachments: ChatAttachment[] | undefined
  if (Array.isArray(raw.attachments)) {
    const valid: ChatAttachment[] = []
    for (const item of raw.attachments) {
      if (!item || typeof item !== 'object') continue
      const a = item as Record<string, unknown>
      if (
        typeof a.id === 'string' &&
        a.kind === 'image' &&
        typeof a.name === 'string' &&
        typeof a.mimeType === 'string' &&
        typeof a.size === 'number' &&
        typeof a.storageName === 'string' &&
        isValidChatMediaFileName(a.storageName)
      ) {
        valid.push({
          id: a.id,
          kind: 'image',
          name: a.name,
          mimeType: a.mimeType,
          size: a.size,
          storageName: a.storageName,
          url: toChatMediaUrl(a.storageName)
        })
      }
    }
    if (valid.length > 0) attachments = valid
  }
  if (!quote && !attachments) return null
  return { prompt: raw.prompt, text: raw.text, quote, attachments }
}

/**
 * Parses a prompt formatted by `formatUserPromptWithQuote` back into `{ text, quote }`
 * when rendering sessions loaded directly from JSONL.
 */
export function extractInlineQuoteFromPrompt(prompt: string): { text: string; quote?: ChatQuote } {
  const normalized = prompt.replace(/\r\n/g, '\n')
  const answerPrefix = '[Quoted from an earlier assistant reply]\n\n'
  if (normalized.startsWith(answerPrefix)) {
    return parseBlockquoteBody(normalized.slice(answerPrefix.length), { source: 'answer' })
  }
  const fileHeaderMatch = /^\[Selected excerpt from ([^\]]+)\]\n\n/.exec(normalized)
  if (fileHeaderMatch) {
    const header = fileHeaderMatch[1]!
    const quoteMeta: Omit<ChatQuote, 'text'> = { source: 'editor' }
    const parts = header.split(', ')
    for (const part of parts) {
      if (part.startsWith('file: ')) {
        quoteMeta.filePath = part.slice('file: '.length).trim()
      } else if (part.startsWith('lines ')) {
        const rangeMatch = /^lines (\d+)-(\d+)$/.exec(part)
        if (rangeMatch) {
          quoteMeta.lineStart = Number.parseInt(rangeMatch[1]!, 10)
          quoteMeta.lineEnd = Number.parseInt(rangeMatch[2]!, 10)
        }
      } else if (part.startsWith('line ')) {
        const lineNum = Number.parseInt(part.slice('line '.length), 10)
        if (Number.isFinite(lineNum)) {
          quoteMeta.lineStart = lineNum
          quoteMeta.lineEnd = lineNum
        }
      }
    }
    return parseBlockquoteBody(normalized.slice(fileHeaderMatch[0].length), quoteMeta)
  }
  const regardingMatch = /^Regarding(?: \(([^\n]+)\))?:\n(?:\[Context: ([^\n]+)\]\n)?/.exec(
    normalized
  )
  if (regardingMatch) {
    const rawHeader = regardingMatch[1]?.trim() ?? ''
    const rawContext = regardingMatch[2]?.trim() ?? ''
    const body = normalized.slice(regardingMatch[0].length)
    if (body.startsWith('>')) {
      const quoteMeta: Omit<ChatQuote, 'text'> = { source: 'editor' }
      if (rawHeader === 'previous assistant answer') {
        quoteMeta.source = 'answer'
      } else if (rawContext) {
        quoteMeta.source = 'extension'
        quoteMeta.meta = {
          ...(rawHeader ? { label: rawHeader } : {}),
          context: rawContext
        }
      } else if (rawHeader) {
        const lineRangeMatch = /^(.*), lines (\d+)-(\d+)$/.exec(rawHeader)
        const singleLineMatch = /^(.*), line (\d+)$/.exec(rawHeader)
        if (lineRangeMatch) {
          quoteMeta.filePath = lineRangeMatch[1]!.trim()
          quoteMeta.lineStart = Number.parseInt(lineRangeMatch[2]!, 10)
          quoteMeta.lineEnd = Number.parseInt(lineRangeMatch[3]!, 10)
        } else if (singleLineMatch) {
          quoteMeta.filePath = singleLineMatch[1]!.trim()
          const lineNum = Number.parseInt(singleLineMatch[2]!, 10)
          quoteMeta.lineStart = lineNum
          quoteMeta.lineEnd = lineNum
        } else if (rawHeader.includes('/') || /^[^\s]+\.[a-z0-9]+$/i.test(rawHeader)) {
          quoteMeta.filePath = rawHeader
        } else {
          quoteMeta.source = 'extension'
          quoteMeta.meta = { label: rawHeader }
        }
      }
      return parseBlockquoteBody(body, quoteMeta)
    }
  }
  return { text: prompt }
}

function parseBlockquoteBody(
  rest: string,
  meta: Omit<ChatQuote, 'text'>
): { text: string; quote?: ChatQuote } {
  const lines = rest.split('\n')
  const quotedLines: string[] = []
  let idx = 0
  while (idx < lines.length && lines[idx]!.startsWith('>')) {
    const rawLine = lines[idx]!
    quotedLines.push(rawLine.startsWith('> ') ? rawLine.slice(2) : rawLine.slice(1))
    idx += 1
  }
  if (quotedLines.length === 0) {
    return { text: rest }
  }
  while (idx < lines.length && lines[idx]!.trim() === '') {
    idx += 1
  }
  const userText = lines.slice(idx).join('\n')
  return {
    text: userText,
    quote: {
      ...meta,
      text: quotedLines.join('\n')
    }
  }
}

interface VoiceTurnDisplayRecord {
  preambleText?: string
  toolActivity?: PiToolActivity
}

function parseVoiceTurnDisplayRecord(data: unknown, fallbackTimestamp: number): VoiceTurnDisplayRecord | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const raw = data as Record<string, unknown>
  const preambleText =
    typeof raw.preambleText === 'string' && raw.preambleText.trim().length > 0
      ? raw.preambleText.trim()
      : undefined
  let toolActivity: PiToolActivity | undefined

  if (raw.delegation && typeof raw.delegation === 'object' && !Array.isArray(raw.delegation)) {
    const del = raw.delegation as Record<string, unknown>
    if (typeof del.callId === 'string' && del.callId.trim().length > 0) {
      const bgModel =
        typeof del.backgroundModel === 'string' && del.backgroundModel.trim().length > 0
          ? del.backgroundModel.trim()
          : null
      const childTools: PiToolActivity[] = []
      if (Array.isArray(del.childTools)) {
        for (const item of del.childTools) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue
          const c = item as Record<string, unknown>
          if (typeof c.toolCallId !== 'string' || typeof c.toolName !== 'string') continue
          const status =
            c.status === 'running' || c.status === 'done' || c.status === 'error' || c.status === 'blocked'
              ? c.status
              : c.isError
                ? 'error'
                : 'done'
          childTools.push({
            toolCallId: c.toolCallId,
            toolName: c.toolName,
            ...(typeof c.label === 'string' ? { label: c.label } : {}),
            ...(c.args && typeof c.args === 'object' && !Array.isArray(c.args)
              ? { args: c.args as Record<string, unknown> }
              : {}),
            status,
            ...(typeof c.outputPreview === 'string' ? { outputPreview: c.outputPreview } : {}),
            ...(c.details !== undefined ? { details: c.details } : {}),
            ...(typeof c.isError === 'boolean' ? { isError: c.isError } : {}),
            startedAt: typeof c.startedAt === 'number' ? c.startedAt : fallbackTimestamp,
            ...(typeof c.endedAt === 'number' ? { endedAt: c.endedAt } : {})
          })
        }
      }
      const ok = del.ok !== false
      const ts = typeof del.timestamp === 'number' ? del.timestamp : fallbackTimestamp
      toolActivity = {
        toolCallId: del.callId,
        toolName: 'delegate_to_agent',
        label: bgModel ? `Background agent · ${bgModel}` : 'Background agent',
        ...(typeof del.task === 'string' && del.task.trim().length > 0
          ? { args: { task: del.task } }
          : {}),
        status: ok ? 'done' : 'error',
        isError: !ok,
        ...(typeof del.outputPreview === 'string' ? { outputPreview: del.outputPreview } : {}),
        ...(childTools.length > 0 ? { childTools } : {}),
        startedAt: ts,
        endedAt: ts
      }
    }
  }

  if (!preambleText && !toolActivity) return null
  return { preambleText, toolActivity }
}

function isVoiceApiName(api: unknown): boolean {
  return typeof api === 'string' && (api.endsWith('-live') || api.endsWith('-realtime'))
}

/** Converts a single raw `AgentMessage` (from RPC `message_start`/`message_end` or JSONL) into a `PiChatMessage`. */
export function convertRawAgentMessage(
  raw: Record<string, unknown>,
  entryId: string,
  fallbackTimestamp: number
): PiChatMessage | null {
  const role = raw.role
  const timestamp = parseTimestampMs(raw.timestamp, fallbackTimestamp)

  if (role === 'user') {
    const rawText = extractTextFromContent(raw.content)
    const { text, quote } = extractInlineQuoteFromPrompt(rawText)
    const attachments: ChatAttachment[] = []
    if (Array.isArray(raw.content)) {
      let imgIdx = 0
      for (const block of raw.content) {
        if (!block || typeof block !== 'object') continue
        const b = block as Record<string, unknown>
        if (b.type === 'image' && typeof b.data === 'string' && typeof b.mimeType === 'string') {
          imgIdx += 1
          attachments.push({
            id: `${entryId}-img-${imgIdx}`,
            kind: 'image',
            name: `image-${imgIdx}.${b.mimeType.split('/')[1] || 'png'}`,
            mimeType: b.mimeType,
            size: Math.floor((b.data.length * 3) / 4),
            storageName: '',
            url: `data:${b.mimeType};base64,${b.data}`
          })
        }
      }
    }
    return {
      id: entryId,
      role: 'user',
      text,
      ...(quote ? { quote } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
      timestamp
    }
  }

  if (role === 'assistant') {
    const text = extractTextFromContent(raw.content)
    const thinking = extractThinkingFromContent(raw.content)
    const toolCalls: PiToolActivity[] = []
    if (Array.isArray(raw.content)) {
      for (const block of raw.content) {
        if (!block || typeof block !== 'object') continue
        const b = block as Record<string, unknown>
        if (b.type === 'toolCall' && typeof b.id === 'string' && typeof b.name === 'string') {
          toolCalls.push({
            toolCallId: b.id,
            toolName: b.name,
            args:
              b.arguments && typeof b.arguments === 'object' && !Array.isArray(b.arguments)
                ? (b.arguments as Record<string, unknown>)
                : undefined,
            status: 'done',
            startedAt: timestamp
          })
        }
      }
    }
    const isVoiceMessage = isVoiceApiName(raw.api)
    const thinkingLevel =
      !isVoiceMessage &&
      typeof raw.thinkingLevel === 'string' &&
      VALID_THINKING_LEVELS.has(raw.thinkingLevel as PiThinkingLevel)
        ? (raw.thinkingLevel as PiThinkingLevel)
        : undefined
    return {
      id: entryId,
      role: 'assistant',
      text,
      ...(thinking ? { thinking } : {}),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      ...(typeof raw.provider === 'string' ? { provider: raw.provider } : {}),
      ...(typeof raw.model === 'string' ? { modelId: raw.model } : {}),
      ...(thinkingLevel ? { thinkingLevel } : {}),
      ...(typeof raw.stopReason === 'string' ? { stopReason: raw.stopReason } : {}),
      ...(typeof raw.errorMessage === 'string' ? { errorMessage: raw.errorMessage } : {}),
      timestamp
    }
  }

  if (role === 'custom') {
    const text = extractTextFromContent(raw.content)
    return {
      id: entryId,
      role: 'custom',
      ...(typeof raw.customType === 'string' ? { customType: raw.customType } : {}),
      ...(raw.details !== undefined ? { customData: raw.details } : {}),
      text,
      timestamp
    }
  }

  return null
}

/** Converts an active branch of raw JSONL entries into `PiChatMessage[]` for the chat UI. */
export function buildMessagesFromBranch(branch: readonly RawSessionEntry[]): PiChatMessage[] {
  const messages: PiChatMessage[] = []
  const toolByCallId = new Map<string, PiToolActivity>()
  let pendingDisplay: DisplayRecord | null = null
  let pendingVoiceDisplay: VoiceTurnDisplayRecord | null = null

  for (let i = 0; i < branch.length; i += 1) {
    const entry = branch[i]!
    const entryId = typeof entry.id === 'string' ? entry.id : `entry-${i}`
    const entryTs = parseTimestampMs(entry.timestamp, Date.now())

    if (entry.type === 'custom') {
      const customType = typeof entry.customType === 'string' ? entry.customType : undefined
      if (customType === 'piframe.quote-display' || customType === 'piframe.message-media') {
        pendingDisplay = parseLegacyDisplayRecord(entry.data)
      } else if (customType === 'piframe.voice-turn') {
        pendingVoiceDisplay = parseVoiceTurnDisplayRecord(entry.data, entryTs)
      }
      continue
    }

    if (entry.type !== 'message') continue
    const rawMsg = entry.message
    if (!rawMsg || typeof rawMsg !== 'object' || Array.isArray(rawMsg)) continue
    const msgObj = rawMsg as Record<string, unknown>

    if (msgObj.role === 'toolResult') {
      const callId = typeof msgObj.toolCallId === 'string' ? msgObj.toolCallId : ''
      const existing = callId ? toolByCallId.get(callId) : undefined
      if (existing) {
        existing.isError = Boolean(msgObj.isError)
        existing.status = msgObj.isError ? 'error' : 'done'
        existing.outputPreview = formatToolResultPreview(msgObj.content)
        if (msgObj.details !== undefined) {
          existing.details = msgObj.details
        }
        existing.endedAt = parseTimestampMs(msgObj.timestamp, entryTs)
      }
      continue
    }

    if (msgObj.role === 'system') {
      continue
    }

    const converted = convertRawAgentMessage(msgObj, entryId, entryTs)
    if (!converted) continue

    if (converted.role === 'user' && pendingDisplay) {
      const rawText = extractTextFromContent(msgObj.content)
      if (
        rawText === pendingDisplay.prompt ||
        rawText.startsWith(`${pendingDisplay.prompt}\n\n[Image `)
      ) {
        converted.text = pendingDisplay.text
        if (pendingDisplay.quote) converted.quote = pendingDisplay.quote
        if (pendingDisplay.attachments && pendingDisplay.attachments.length > 0) {
          converted.attachments = pendingDisplay.attachments
        }
      }
      pendingDisplay = null
    } else if (converted.role === 'user') {
      pendingDisplay = null
    }

    if (converted.role === 'assistant' && pendingVoiceDisplay) {
      if (pendingVoiceDisplay.toolActivity) {
        const existingTools = converted.toolCalls ?? []
        if (!existingTools.some((tc) => tc.toolCallId === pendingVoiceDisplay!.toolActivity!.toolCallId)) {
          converted.toolCalls = [pendingVoiceDisplay.toolActivity, ...existingTools]
        }
      }
      pendingVoiceDisplay = null
    } else if (converted.role === 'user') {
      pendingVoiceDisplay = null
    }

    if (converted.toolCalls) {
      for (const tc of converted.toolCalls) {
        toolByCallId.set(tc.toolCallId, tc)
      }
    }

    messages.push(converted)
  }

  return messages
}

/** Summarizes a single `.jsonl` session file on disk without spawning `pi`. */
export function summarizeSessionFile(
  sessionFile: string,
  cachedMeta?: PiSessionSummary | null
): PiSessionSummary | null {
  let stat
  try {
    stat = statSync(sessionFile)
    if (!stat.isFile()) return null
  } catch {
    return null
  }

  let raw: string
  try {
    raw = readFileSync(sessionFile, 'utf8')
  } catch {
    return null
  }

  const parsed = parseSessionJsonl(raw)
  const id =
    parsed.header?.id ||
    cachedMeta?.id ||
    path.basename(sessionFile, '.jsonl')

  const createdAt = parseTimestampMs(parsed.header?.timestamp, stat.birthtimeMs || stat.mtimeMs)
  let updatedAt = stat.mtimeMs || createdAt
  let lastUserMessageAt: number | null = null
  let messageCount = 0
  let provider: string | null = cachedMeta?.provider ?? null
  let modelId: string | null = cachedMeta?.modelId ?? null
  let thinkingLevel: PiThinkingLevel = cachedMeta?.thinkingLevel ?? 'medium'
  let sessionName: string | null = null
  let firstUserText: string | null = null

  for (const entry of parsed.branch) {
    const ts = parseTimestampMs(entry.timestamp, updatedAt)
    if (ts > updatedAt) updatedAt = ts

    if (entry.type === 'session_info') {
      if (typeof entry.name === 'string' && entry.name.trim().length > 0) {
        sessionName = entry.name.trim()
      } else if (entry.name === undefined || entry.name === null || entry.name === '') {
        sessionName = null
      }
      continue
    }

    if (entry.type === 'model_change') {
      if (typeof entry.provider === 'string') provider = entry.provider
      if (typeof entry.modelId === 'string') modelId = entry.modelId
      continue
    }

    if (entry.type === 'thinking_level_change') {
      if (
        typeof entry.thinkingLevel === 'string' &&
        VALID_THINKING_LEVELS.has(entry.thinkingLevel as PiThinkingLevel)
      ) {
        thinkingLevel = entry.thinkingLevel as PiThinkingLevel
      }
      continue
    }

    if (entry.type === 'message' && entry.message && typeof entry.message === 'object') {
      const msg = entry.message as Record<string, unknown>
      if (msg.role === 'user') {
        messageCount += 1
        const msgTs = parseTimestampMs(msg.timestamp, ts)
        if (lastUserMessageAt === null || msgTs > lastUserMessageAt) {
          lastUserMessageAt = msgTs
        }
        if (firstUserText === null) {
          const text = extractTextFromContent(msg.content)
          if (text.trim().length > 0) firstUserText = text
        }
      } else if (msg.role === 'assistant') {
        messageCount += 1
        if (!isVoiceApiName(msg.api)) {
          if (typeof msg.provider === 'string') provider = msg.provider
          if (typeof msg.model === 'string') modelId = msg.model
          if (
            typeof msg.thinkingLevel === 'string' &&
            VALID_THINKING_LEVELS.has(msg.thinkingLevel as PiThinkingLevel)
          ) {
            thinkingLevel = msg.thinkingLevel as PiThinkingLevel
          }
        }
      }
    }
  }

  const title =
    sessionName ||
    (cachedMeta?.title && cachedMeta.title !== 'New chat' ? cachedMeta.title : null) ||
    (firstUserText ? deriveFallbackTitleFromText(firstUserText) : 'New chat')

  return {
    id,
    sessionFile,
    title,
    createdAt,
    updatedAt,
    lastUserMessageAt,
    messageCount,
    provider,
    modelId,
    thinkingLevel,
    status: cachedMeta?.status === 'unread' ? 'unread' : 'idle'
  }
}

/** Scans `<vault>/.piframe/sessions/` for `.jsonl` session files and merges with cached metadata. */
export function scanVaultSessions(
  vaultPath: string,
  storedMetaList: readonly PiSessionSummary[]
): PiSessionSummary[] {
  const sessionsDir = getVaultSessionsDir(vaultPath)
  const storedById = new Map<string, PiSessionSummary>()
  const storedByFile = new Map<string, PiSessionSummary>()
  for (const meta of storedMetaList) {
    storedById.set(meta.id, meta)
    if (meta.sessionFile) storedByFile.set(meta.sessionFile, meta)
  }

  const summariesById = new Map<string, PiSessionSummary>()

  if (existsSync(sessionsDir)) {
    let entries: string[]
    try {
      entries = readdirSync(sessionsDir)
    } catch {
      entries = []
    }
    for (const name of entries) {
      if (!name.endsWith('.jsonl')) continue
      const fullPath = path.join(sessionsDir, name)
      const cached = storedByFile.get(fullPath) ?? null
      const summary = summarizeSessionFile(fullPath, cached)
      if (!summary) continue
      const byId = storedById.get(summary.id)
      if (byId) {
        if (byId.status === 'unread') summary.status = 'unread'
        if (summary.title === 'New chat' && byId.title && byId.title !== 'New chat') {
          summary.title = byId.title
        }
      }
      summariesById.set(summary.id, summary)
    }
  }

  return [...summariesById.values()].sort((a, b) => {
    const aOrder = a.lastUserMessageAt ?? a.createdAt
    const bOrder = b.lastUserMessageAt ?? b.createdAt
    if (bOrder !== aOrder) return bOrder - aOrder
    return b.createdAt - a.createdAt
  })
}

/** Reads and parses all UI messages for a session file directly from disk. */
export function readSessionMessagesFromDisk(sessionFile: string): PiChatMessage[] {
  if (!sessionFile || !existsSync(sessionFile)) return []
  try {
    const raw = readFileSync(sessionFile, 'utf8')
    const parsed = parseSessionJsonl(raw)
    return buildMessagesFromBranch(parsed.branch)
  } catch {
    return []
  }
}

/** Safely deletes a `.jsonl` session file on disk if it exists inside the vault's sessions directory. */
export function deleteSessionFileOnDisk(vaultPath: string, sessionFile: string): void {
  if (!sessionFile) return
  const sessionsDir = path.resolve(getVaultSessionsDir(vaultPath))
  const resolved = path.resolve(sessionFile)
  if (!resolved.startsWith(sessionsDir + path.sep)) return
  try {
    if (existsSync(resolved)) {
      rmSync(resolved, { force: true })
    }
  } catch {
    // Best-effort cleanup.
  }
}
