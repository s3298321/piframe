/**
 * Generic MCP-backed `EmailSyncAdapter` supporting:
 *   - `composio-gmail` (direct `GMAIL_*` MCP tools)
 *   - `composio-outlook` (direct `OUTLOOK_*` MCP tools)
 *   - `composio-tool-router` (`COMPOSIO_SEARCH_TOOLS` + `COMPOSIO_MULTI_EXECUTE_TOOL`,
 *     including multi-toolkit discovery and generic 3rd-party Composio mail toolkits)
 *   - `custom` (user-mapped MCP tool names with schema-driven argument binding)
 *
 * Security invariants:
 *   - Soft-trash ONLY (Gmail `GMAIL_MOVE_TO_TRASH`, Outlook `OUTLOOK_MOVE_MESSAGE` -> `deleteditems`,
 *     generic toolkits exclude hard-delete slugs).
 *   - Fail-closed `connectedAccountId` routing: only passed via Composio-level routing keys
 *     (`connected_account_id` / `account`), never injected into inner `user_id`; fails closed in
 *     both `probe()` and execution methods when server schema lacks account routing.
 *   - Two-layer auth detection inspects transport errors and envelope metadata ONLY — never message
 *     arrays or email subject/snippet/body contents.
 *
 * Zero external runtime dependencies (imports `../../shared/*` only).
 */

import {
  decodeBase64Url,
  htmlToPlainText,
  makeSnippet,
  parseAddressList,
  parseEmailAddress
} from '../../shared/email-utils'
import type {
  CustomEmailMcpToolMapping,
  DiscoveredToolkitInfo,
  EmailAddress,
  EmailAttachmentMeta,
  EmailFolder,
  EmailProbeResult,
  ExtensionBackendMcpApi,
  ExtensionMcpToolCallResult,
  ExtensionMcpToolDescriptor,
  McpEmailPresetId,
  McpEmailPresetSetting
} from '../../shared/types'
import {
  DEFAULT_META_EXECUTE_TOOL,
  DEFAULT_META_SEARCH_TOOL,
  buildEmailSchemaMappedArgs,
  detectEmailMcpPreset,
  extractToolkitFromSlug,
  isEmailToolkitSlug,
  resolveEmailPresetTools,
  supportsComposioAccountRouting,
  type ComposioAccountRoutingSupport,
  type EmailActionValues,
  type EmailOperationKey,
  type ResolvedEmailPresetTools
} from './presets'
import {
  EmailSyncAuthRequiredError,
  getRemoteExplicitFields,
  markRemoteExplicitFields,
  mergeRemoteMessage,
  type EmailPullMessagesParams,
  type EmailPullMessagesResult,
  type EmailSyncAdapter,
  type ModifyMessagePayload,
  type RemoteMessageRecord,
  type RemoteProfileInfo,
  type SendEmailPayload,
  type SendEmailResult
} from './types'

const MAX_PAGINATION_PAGES = 10
const MAX_UNWRAP_DEPTH = 6
const DEFAULT_MAX_MESSAGES = 50
const DEFAULT_META_WORKBENCH_TOOL = 'COMPOSIO_REMOTE_WORKBENCH'
const SAFE_WORKBENCH_FILE_PATH_RE = /^\/mnt\/files\/[a-zA-Z0-9._/-]+$/
const WORKBENCH_HTML_CHUNK_SIZE = 24_000
const MAX_WORKBENCH_HTML_CHUNKS = 5
const HTML_CONTENT_START_RE =
  /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b|<table\b|<div\b|<style\b|<meta\b)/i

function looksLikeHtmlContent(value: string): boolean {
  return HTML_CONTENT_START_RE.test(value)
}

const OFFLOAD_PAYLOAD_KEYS = [
  'saved_to_file',
  'stored_in_file',
  'file_path',
  'output_file',
  'workbench_file',
  'results_file',
  'remote_file_info',
  'structure_info',
  'data_preview',
  's3_url',
  'download_url',
  'offloaded',
  'response_too_large'
] as const

const OFFLOAD_TEXT_RE =
  /response\s+too\s+large|saved\s+to\s+(?:file|workbench|sandbox)|offloaded\s+to|output\s+(?:saved|written)\s+to|sync_response_to_workbench|remote\s+response\s+file|data_preview/i

const COMPOSIO_SEARCH_QUERY =
  'list gmail and outlook emails or messages, get email message by id, send email, reply to email thread, move email to trash, update email labels read starred, get mail user profile'

const TOOLKIT_AUTH_TEXT_RE =
  /connection_required|COMPOSIO_MANAGE_CONNECTIONS|no active connection|active connection.*required|toolkit.*not.*connected|not\s+connected.*(?:gmail|outlook|mail|email)|(?:please\s+|must\s+|need\s+to\s+)connect\s+(?:your\s+)?(?:gmail|outlook|email|mail)|(?:gmail|outlook|email|mail)\s+(?:is\s+)?(?:not\s+connected|disconnected|requires\s+(?:auth|connection|re-?authentication))/i

const SESSION_EXPIRED_RE =
  /session.*(expired|not found|invalid|closed)|invalid.*session_id|unknown.*session/i

const CONNECT_URL_KEYS = [
  'connect_url',
  'connectUrl',
  'redirect_url',
  'redirectUrl',
  'authorization_url',
  'auth_url',
  'authUrl'
] as const

const URL_IN_TEXT_RE = /https?:\/\/[^\s"'<>)\]]+/i

const SKIPPED_GMAIL_LABELS = new Set(['DRAFT', 'SPAM'])

export interface CreateMcpEmailSyncAdapterOptions {
  mcp: ExtensionBackendMcpApi
  serverName: string
  preset: McpEmailPresetSetting
  toolkit?: string
  connectedAccountId?: string
  customTools?: CustomEmailMcpToolMapping | null
  timeoutMs?: number
}

interface DiscoveredSession {
  preset: McpEmailPresetId
  toolkit: string | null
  tools: ExtensionMcpToolDescriptor[]
  toolMap: Map<string, ExtensionMcpToolDescriptor>
  innerToolMap: Map<string, ExtensionMcpToolDescriptor>
  sessionId: string | null
  matchedTools: ResolvedEmailPresetTools
  discoveredToolkits: DiscoveredToolkitInfo[]
  metaRouting: ComposioAccountRoutingSupport
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isMcpTransportAuthError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  return (err as { code?: unknown }).code === 'MCP_AUTH_REQUIRED'
}

function cleanExtractedUrl(raw: string): string {
  return raw.replace(/[.,;:!?)]+$/, '')
}

function hasExplicitConnectUrl(value: unknown, depth = 0): string | undefined {
  if (depth > 5 || !isPlainObject(value)) return undefined
  if (looksLikeMessageObject(value)) return undefined
  for (const key of CONNECT_URL_KEYS) {
    const candidate = value[key]
    if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate.trim())) {
      return candidate.trim()
    }
  }
  for (const nestedKey of ['data', 'response', 'response_data', 'result', 'error', 'details']) {
    if (nestedKey in value) {
      const nested = value[nestedKey]
      if (!isPlainObject(nested) || Array.isArray(nested)) continue
      if (looksLikeMessageListContainer(nested) || looksLikeMessageObject(nested)) continue
      const found = hasExplicitConnectUrl(nested, depth + 1)
      if (found) return found
    }
  }
  return undefined
}

function findConnectUrl(value: unknown, depth = 0): string | undefined {
  if (depth > 5 || value === null || value === undefined) return undefined
  if (typeof value === 'string') {
    const match = URL_IN_TEXT_RE.exec(value)
    if (match && /composio|connect|oauth|auth/i.test(value)) {
      return cleanExtractedUrl(match[0])
    }
    return undefined
  }
  if (!isPlainObject(value)) return undefined
  if (looksLikeMessageObject(value)) return undefined
  for (const key of CONNECT_URL_KEYS) {
    const candidate = value[key]
    if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate.trim())) {
      return candidate.trim()
    }
  }
  for (const nestedKey of ['data', 'response', 'response_data', 'result', 'error', 'details']) {
    if (nestedKey in value) {
      const nested = value[nestedKey]
      if (!isPlainObject(nested) || Array.isArray(nested)) continue
      if (looksLikeMessageListContainer(nested) || looksLikeMessageObject(nested)) continue
      const found = findConnectUrl(nested, depth + 1)
      if (found) return found
    }
  }
  return undefined
}

function looksLikeMessageListContainer(obj: Record<string, unknown>): boolean {
  return (
    Array.isArray(obj.messages) ||
    Array.isArray(obj.emails) ||
    Array.isArray(obj.items) ||
    Array.isArray(obj.value) ||
    Array.isArray(obj.threads)
  )
}

function looksLikeMessageObject(obj: Record<string, unknown>): boolean {
  if (isPlainObject(obj.payload) && (Array.isArray(obj.payload.headers) || isPlainObject(obj.payload.body))) {
    return true
  }
  return (
    'subject' in obj ||
    'snippet' in obj ||
    'bodyPreview' in obj ||
    'messageText' in obj ||
    'textBody' in obj ||
    'htmlBody' in obj ||
    'toRecipients' in obj ||
    'fromAddress' in obj ||
    'labelIds' in obj ||
    'conversationId' in obj
  )
}

function extractErrorTextFromObject(obj: Record<string, unknown>, depth = 0): string | null {
  if (depth > 4) return null
  for (const key of ['error', 'error_message', 'errorMessage', 'message', 'detail', 'reason']) {
    const val = obj[key]
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim()
    }
    if (isPlainObject(val)) {
      const inner = extractErrorTextFromObject(val, depth + 1)
      if (inner) return inner
    }
  }
  for (const wrapperKey of ['data', 'response_data', 'response']) {
    const nested = obj[wrapperKey]
    if (
      isPlainObject(nested) &&
      !Array.isArray(nested.results) &&
      !looksLikeMessageListContainer(nested) &&
      !looksLikeMessageObject(nested)
    ) {
      const inner = extractErrorTextFromObject(nested, depth + 1)
      if (inner) return inner
    }
  }
  return null
}

function isSessionExpiredMessage(message: string): boolean {
  return SESSION_EXPIRED_RE.test(message)
}

interface RawToolkitStatus {
  toolkit: string
  connected: boolean
  status?: string
  connectUrl?: string
}

function extractToolkitConnectionStatuses(payload: unknown): RawToolkitStatus[] {
  if (!isPlainObject(payload)) return []
  const containers: Record<string, unknown>[] = [payload]
  if (isPlainObject(payload.data)) containers.push(payload.data)
  if (isPlainObject(payload.response_data)) containers.push(payload.response_data)
  if (isPlainObject(payload.result)) containers.push(payload.result)
  for (const base of [...containers]) {
    if (Array.isArray(base.results)) {
      for (const item of base.results) {
        if (isPlainObject(item)) containers.push(item)
      }
    }
  }

  const out: RawToolkitStatus[] = []
  const seen = new Set<string>()

  const pushEntry = (rawToolkit: string, entry: unknown, container: Record<string, unknown>) => {
    const toolkit = rawToolkit.trim().toLowerCase()
    if (!toolkit || seen.has(toolkit)) return
    seen.add(toolkit)

    if (!isPlainObject(entry)) {
      const connected = entry === true
      out.push({ toolkit, connected, status: connected ? 'active' : 'not_connected' })
      return
    }
    const statusText = typeof entry.status === 'string' ? entry.status.trim() : undefined
    const statusLower = (statusText ?? '').toLowerCase()
    const inactive =
      entry.has_active_connection === false ||
      entry.active === false ||
      entry.connected === false ||
      statusLower === 'not_connected' ||
      statusLower === 'connection_required' ||
      statusLower === 'expired' ||
      statusLower === 'inactive'
    const active =
      entry.has_active_connection === true ||
      entry.active === true ||
      entry.connected === true ||
      statusLower === 'active' ||
      statusLower === 'connected'
    const connectUrl = findConnectUrl(entry) ?? (inactive ? findConnectUrl(container) : undefined)
    out.push({
      toolkit,
      connected: active && !inactive,
      ...(statusText ? { status: statusText } : {}),
      ...(connectUrl ? { connectUrl } : {})
    })
  }

  for (const container of containers) {
    const statuses = container.toolkit_connection_statuses
    if (Array.isArray(statuses)) {
      for (const entry of statuses) {
        if (!isPlainObject(entry)) continue
        const toolkit = String(entry.toolkit ?? entry.slug ?? entry.name ?? '')
        if (toolkit) pushEntry(toolkit, entry, container)
      }
    } else if (isPlainObject(statuses)) {
      for (const [toolkit, entry] of Object.entries(statuses)) {
        pushEntry(toolkit, entry, container)
      }
    }
  }

  return out
}

function checkToolkitStatusesForTarget(
  payload: unknown,
  targetToolkit?: string
): EmailSyncAuthRequiredError | 'active' | null {
  const statuses = extractToolkitConnectionStatuses(payload)
  if (statuses.length === 0) return null

  const wanted = targetToolkit?.trim().toLowerCase()
  if (wanted) {
    const match = statuses.find((s) => s.toolkit === wanted)
    if (!match) return null
    if (!match.connected) {
      return new EmailSyncAuthRequiredError(
        `Connect "${match.toolkit}" in Composio to resume email sync.`,
        { layer: 'toolkit', connectUrl: match.connectUrl }
      )
    }
    return 'active'
  }

  const emailStatuses = statuses.filter((s) => isEmailToolkitSlug(s.toolkit))
  if (emailStatuses.length === 0) return null
  if (emailStatuses.some((s) => s.connected)) return 'active'

  const first = emailStatuses[0]
  return new EmailSyncAuthRequiredError(
    `Connect "${first.toolkit}" in Composio to resume email sync.`,
    { layer: 'toolkit', connectUrl: first.connectUrl }
  )
}

/**
 * Inspects MCP envelope metadata ONLY — NEVER message arrays or email contents —
 * for two-layer toolkit auth errors such as Composio returning HTTP 200 with
 * `connection_required` / `COMPOSIO_MANAGE_CONNECTIONS` / `connect_url`.
 */
function detectToolkitAuthError(
  payload: unknown,
  isErrorEnvelope = false,
  targetToolkit?: string,
  confirmedActive = false
): EmailSyncAuthRequiredError | null {
  const statusCheck = checkToolkitStatusesForTarget(payload, targetToolkit)
  if (statusCheck instanceof EmailSyncAuthRequiredError) return statusCheck
  const isActive = confirmedActive || statusCheck === 'active'

  if (typeof payload === 'string') {
    if (isErrorEnvelope && !isActive && TOOLKIT_AUTH_TEXT_RE.test(payload)) {
      return new EmailSyncAuthRequiredError(
        'Connect your email account in Composio to resume sync.',
        { layer: 'toolkit', connectUrl: findConnectUrl(payload) }
      )
    }
    return null
  }

  if (!isPlainObject(payload)) return null
  if (looksLikeMessageObject(payload)) return null

  const statusValue =
    typeof payload.status === 'string' ? payload.status.toLowerCase() : ''
  const codeValue = typeof payload.code === 'string' ? payload.code.toLowerCase() : ''
  const failed =
    isErrorEnvelope ||
    payload.successful === false ||
    payload.success === false ||
    statusValue === 'connection_required' ||
    statusValue === 'auth_required' ||
    statusValue === 'needs_auth' ||
    codeValue === 'connection_required' ||
    codeValue === 'auth_required'

  const errorFields = [
    payload.error,
    payload.error_message,
    payload.errorMessage,
    payload.status,
    payload.code,
    payload.toolkit_connection_status,
    payload.connection_status
  ]

  const advisoryFields = [
    payload.message,
    payload.required_action,
    payload.recommended_action,
    payload.next_step
  ]

  const fieldsToScan =
    failed && !isActive
      ? [...errorFields, ...advisoryFields]
      : isActive && !failed
        ? []
        : errorFields

  for (const field of fieldsToScan) {
    if (typeof field === 'string' && TOOLKIT_AUTH_TEXT_RE.test(field)) {
      return new EmailSyncAuthRequiredError(
        'Connect your email account in Composio to resume sync.',
        { layer: 'toolkit', connectUrl: findConnectUrl(payload) }
      )
    }
    if (isPlainObject(field)) {
      const nested = detectToolkitAuthError(field, failed, targetToolkit, isActive)
      if (nested) {
        return new EmailSyncAuthRequiredError(nested.message, {
          layer: 'toolkit',
          connectUrl: nested.connectUrl ?? findConnectUrl(payload)
        })
      }
    }
  }

  const explicitConnectUrl = failed ? hasExplicitConnectUrl(payload) : undefined
  if (
    failed &&
    (statusValue === 'connection_required' ||
      statusValue === 'auth_required' ||
      statusValue === 'needs_auth' ||
      codeValue === 'connection_required' ||
      codeValue === 'auth_required' ||
      Boolean(explicitConnectUrl))
  ) {
    return new EmailSyncAuthRequiredError(
      'Connect your email account in Composio to resume sync.',
      { layer: 'toolkit', connectUrl: explicitConnectUrl ?? findConnectUrl(payload) }
    )
  }

  for (const wrapperKey of ['data', 'response_data', 'response', 'result']) {
    const nested = payload[wrapperKey]
    if (!isPlainObject(nested)) continue
    if (looksLikeMessageListContainer(nested) || looksLikeMessageObject(nested)) continue
    const inner = detectToolkitAuthError(nested, failed, targetToolkit, isActive)
    if (inner) {
      return new EmailSyncAuthRequiredError(inner.message, {
        layer: 'toolkit',
        connectUrl: inner.connectUrl ?? findConnectUrl(payload)
      })
    }
  }

  return null
}

function extractRawPayload(result: ExtensionMcpToolCallResult): unknown {
  if (result.structuredContent !== undefined) {
    return result.structuredContent
  }
  const textBlocks = result.content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)

  for (const text of textBlocks) {
    const trimmed = text.trim()
    if (!trimmed) continue
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.parse(trimmed)
      } catch {
        // Fall through to raw text.
      }
    }
  }

  return textBlocks.join('\n').trim()
}

function looksLikeConcretePayload(obj: Record<string, unknown>): boolean {
  if (looksLikeMessageListContainer(obj)) return true
  if (
    'nextPageToken' in obj ||
    'next_page_token' in obj ||
    'nextCursor' in obj ||
    'next_cursor' in obj ||
    '@odata.nextLink' in obj
  ) {
    return true
  }
  if (looksLikeMessageObject(obj)) return true
  if ('emailAddress' in obj && typeof obj.emailAddress === 'string') return true
  if ('userPrincipalName' in obj || ('mail' in obj && 'displayName' in obj)) return true
  return false
}

function tryParseJsonString(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) return value
  try {
    return JSON.parse(trimmed)
  } catch {
    return value
  }
}

function unwrapPayload(raw: unknown): unknown {
  let current: unknown = tryParseJsonString(raw)
  for (let i = 0; i < MAX_UNWRAP_DEPTH; i++) {
    const parsed = tryParseJsonString(current)
    if (!isPlainObject(parsed)) return parsed
    if (looksLikeConcretePayload(parsed)) return parsed
    let unwrapped = false
    for (const key of ['data', 'response_data', 'result', 'response', 'output'] as const) {
      if (!(key in parsed)) continue
      const candidate = tryParseJsonString(parsed[key])
      if (isPlainObject(candidate) || Array.isArray(candidate)) {
        current = candidate
        unwrapped = true
        break
      }
    }
    if (unwrapped) continue
    if ('message' in parsed && isPlainObject(parsed.message) && looksLikeConcretePayload(parsed.message)) {
      current = parsed.message
      continue
    }
    return parsed
  }
  return current
}

function hasListArray(payload: unknown, keys: readonly string[]): boolean {
  if (Array.isArray(payload)) return true
  if (!isPlainObject(payload)) return false
  return keys.some((key) => Array.isArray(payload[key]))
}

function isOffloadedPayload(payload: unknown, listKeys: readonly string[]): boolean {
  if (hasListArray(payload, listKeys)) return false
  if (typeof payload === 'string') {
    return OFFLOAD_TEXT_RE.test(payload)
  }
  if (!isPlainObject(payload)) return false
  for (const key of OFFLOAD_PAYLOAD_KEYS) {
    if (key in payload && payload[key] !== null && payload[key] !== undefined && payload[key] !== false) {
      return true
    }
  }
  for (const textKey of ['message', 'summary', 'notice', 'info', 'note', 'instruction']) {
    const val = payload[textKey]
    if (typeof val === 'string' && OFFLOAD_TEXT_RE.test(val)) {
      return true
    }
  }
  if (isPlainObject(payload.file) && typeof payload.file.file_path === 'string') {
    return true
  }
  return false
}

function extractToolRouterOffloadMeta(
  raw: unknown,
  first: Record<string, unknown>
): Record<string, unknown> | null {
  const meta: Record<string, unknown> = {}
  let current: unknown = raw
  for (let i = 0; i < MAX_UNWRAP_DEPTH; i++) {
    if (!isPlainObject(current)) break
    if (isPlainObject(current.remote_file_info)) {
      meta.remote_file_info = current.remote_file_info
      break
    }
    if (isPlainObject(current.data)) {
      current = current.data
      continue
    }
    if (isPlainObject(current.response_data)) {
      current = current.response_data
      continue
    }
    if (isPlainObject(current.result)) {
      current = current.result
      continue
    }
    break
  }
  if (isPlainObject(first.structure_info)) {
    meta.structure_info = first.structure_info
  }
  if (typeof first.instruction === 'string' && OFFLOAD_TEXT_RE.test(first.instruction)) {
    meta.instruction = first.instruction
  }
  return Object.keys(meta).length > 0 ? meta : null
}

function buildCompactMessageExtractorPython(
  filePath: string,
  htmlOffset = 0,
  htmlChunkSize = WORKBENCH_HTML_CHUNK_SIZE
): string {
  return [
    'import base64, json, re',
    'from html.parser import HTMLParser',
    'HTML_START_RE = re.compile(r"^\\s*(?:<!doctype\\s+html|<html\\b|<head\\b|<body\\b|<table\\b|<div\\b|<style\\b|<meta\\b)", re.I)',
    'INVISIBLE_RE = re.compile(r"[\\u00ad\\u034f\\u200b-\\u200f\\u2060\\ufeff]+")',
    'class TextExtractor(HTMLParser):',
    '    def __init__(self):',
    '        super().__init__()',
    '        self.skip = 0',
    '        self.parts = []',
    '    def handle_starttag(self, tag, attrs):',
    '        t = tag.lower()',
    '        if t in ("style", "script", "head", "svg"):',
    '            self.skip += 1',
    '        elif t in ("br", "p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6"):',
    '            self.parts.append("\\n")',
    '    def handle_endtag(self, tag):',
    '        t = tag.lower()',
    '        if t in ("style", "script", "head", "svg") and self.skip > 0:',
    '            self.skip -= 1',
    '        elif t in ("p", "div", "li", "tr"):',
    '            self.parts.append("\\n")',
    '    def handle_data(self, data):',
    '        if self.skip == 0 and data:',
    '            self.parts.append(data)',
    'def html_to_text(h):',
    '    p = TextExtractor()',
    '    p.feed(h)',
    '    txt = INVISIBLE_RE.sub("", "".join(p.parts))',
    '    txt = re.sub(r"[ \\t\\u00a0]+", " ", txt)',
    '    txt = re.sub(r" *\\n *", "\\n", txt)',
    '    txt = re.sub(r"\\n{3,}", "\\n\\n", txt)',
    '    return txt.strip()',
    'def compact_html(h):',
    '    h = re.sub(r"(?is)<(style|script|head|svg)[^>]*>.*?</\\1>", "", h)',
    '    h = re.sub(r"(?is)<!--.*?-->", "", h)',
    '    h = re.sub(r"(?is)\\s+(?:class|data-[a-z0-9_-]+|xmlns(?::[a-z0-9_-]+)?)\\s*=\\s*(?:\\"[^\\"]*\\"|\'[^\']*\'|[^\\s>]+)", "", h)',
    '    h = INVISIBLE_RE.sub("", h)',
    '    h = re.sub(r"\\s{2,}", " ", h).strip()',
    '    return h',
    'def walk_parts(part, texts, htmls):',
    '    if not isinstance(part, dict): return',
    '    if isinstance(part.get("parts"), list):',
    '        for ch in part["parts"]: walk_parts(ch, texts, htmls)',
    '        return',
    '    mime = (part.get("mimeType") or "").lower()',
    '    data = (part.get("body") or {}).get("data")',
    '    if isinstance(data, str) and data:',
    '        pad = "=" * (-len(data) % 4)',
    '        try: decoded = base64.urlsafe_b64decode(data + pad).decode("utf-8", "replace")',
    '        except Exception: decoded = ""',
    '        if decoded:',
    '            if mime == "text/html": htmls.append(decoded)',
    '            elif mime == "text/plain" or not mime: texts.append(decoded)',
    `with open(${JSON.stringify(filePath)}, "r", encoding="utf-8") as f:`,
    '    doc = json.load(f)',
    'r0 = (doc.get("results") or [doc])[0] if isinstance(doc, dict) else {}',
    'resp = r0.get("response", r0) if isinstance(r0, dict) else {}',
    'd = resp.get("data", resp) if isinstance(resp, dict) else {}',
    'text_body = d.get("messageText") or d.get("textBody") or ""',
    'html_body = d.get("htmlBody") or ""',
    'if isinstance(d.get("body"), dict):',
    '    ct = str(d["body"].get("contentType") or "text").lower()',
    '    c = d["body"].get("content") or ""',
    '    if ct == "html": html_body = html_body or c',
    '    else: text_body = text_body or c',
    'if isinstance(d.get("payload"), dict):',
    '    tp, hp = [], []',
    '    walk_parts(d["payload"], tp, hp)',
    '    if tp and (not text_body or HTML_START_RE.match(text_body)): text_body = "\\n".join(tp)',
    '    if hp and not html_body: html_body = "\\n".join(hp)',
    'if text_body and HTML_START_RE.match(text_body):',
    '    if not html_body: html_body = text_body',
    '    text_body = ""',
    'cleaned_html = compact_html(html_body) if html_body else ""',
    `offset = ${htmlOffset}`,
    `chunk_size = ${htmlChunkSize}`,
    'if offset > 0:',
    '    print(json.dumps({"htmlChunk": cleaned_html[offset:offset+chunk_size], "htmlTotal": len(cleaned_html)}))',
    'else:',
    '    out = {}',
    '    for k in ("id","messageId","threadId","conversationId","subject","from","sender","to","toRecipients","cc","ccRecipients","bcc","bccRecipients","receivedDateTime","sentDateTime","messageTimestamp","date","labelIds","isRead","flag","bodyPreview","snippet","preview","hasAttachments","internetMessageId","attachmentList","attachments"):',
    '        if k in d: out[k] = d[k]',
    '    if isinstance(d.get("payload"), dict) and isinstance(d["payload"].get("headers"), list):',
    '        keep = {"from","to","cc","bcc","subject","date","message-id","in-reply-to","references","reply-to"}',
    '        out["headers"] = [h for h in d["payload"]["headers"] if isinstance(h, dict) and str(h.get("name","")).lower() in keep]',
    '    if not text_body and cleaned_html:',
    '        text_body = html_to_text(cleaned_html)',
    '    if text_body:',
    '        out["textBody"] = INVISIBLE_RE.sub("", text_body)[:24000]',
    '    if cleaned_html:',
    '        out["htmlChunk"] = cleaned_html[:chunk_size]',
    '        out["htmlTotal"] = len(cleaned_html)',
    '    print(json.dumps(out))'
  ].join('\n')
}

function extractWorkbenchStdout(raw: unknown): string | null {
  if (!isPlainObject(raw)) return null
  if (typeof raw.stdout === 'string' && raw.stdout.trim()) return raw.stdout.trim()
  for (const key of ['data', 'response_data', 'result'] as const) {
    const nested = raw[key]
    if (isPlainObject(nested) && typeof nested.stdout === 'string' && nested.stdout.trim()) {
      return nested.stdout.trim()
    }
  }
  return null
}

function findResultsArray(raw: unknown): unknown[] | null {
  let current: unknown = raw
  for (let i = 0; i < MAX_UNWRAP_DEPTH; i++) {
    if (!isPlainObject(current)) return null
    if (Array.isArray(current.results)) return current.results
    if (isPlainObject(current.data)) {
      current = current.data
      continue
    }
    if (isPlainObject(current.response_data)) {
      current = current.response_data
      continue
    }
    if (isPlainObject(current.result)) {
      current = current.result
      continue
    }
    return null
  }
  return null
}

function extractSessionId(raw: unknown): string | null {
  const candidates: unknown[] = [raw]
  if (isPlainObject(raw)) {
    if (isPlainObject(raw.data)) candidates.push(raw.data)
    if (isPlainObject(raw.response_data)) candidates.push(raw.response_data)
    if (isPlainObject(raw.result)) candidates.push(raw.result)
  }
  for (const candidate of candidates) {
    if (!isPlainObject(candidate)) continue
    if (typeof candidate.session_id === 'string' && candidate.session_id.trim()) {
      return candidate.session_id.trim()
    }
    if (typeof candidate.sessionId === 'string' && candidate.sessionId.trim()) {
      return candidate.sessionId.trim()
    }
    if (
      isPlainObject(candidate.session) &&
      typeof candidate.session.id === 'string' &&
      candidate.session.id.trim()
    ) {
      return candidate.session.id.trim()
    }
  }
  return null
}

function addInnerToolDescriptor(
  map: Map<string, ExtensionMcpToolDescriptor>,
  slug: string,
  entry: unknown
): void {
  if (!slug || !isPlainObject(entry)) return
  const rawSchema = entry.input_schema ?? entry.inputSchema ?? entry.parameters
  const inputSchema = isPlainObject(rawSchema) ? rawSchema : { type: 'object', properties: {} }
  map.set(slug, {
    name: slug,
    ...(typeof entry.description === 'string' ? { description: entry.description } : {}),
    inputSchema
  })
}

function extractInnerToolSchemas(raw: unknown): Map<string, ExtensionMcpToolDescriptor> {
  const map = new Map<string, ExtensionMcpToolDescriptor>()
  const containers: Record<string, unknown>[] = []
  if (isPlainObject(raw)) {
    containers.push(raw)
    if (isPlainObject(raw.data)) containers.push(raw.data)
    if (isPlainObject(raw.response_data)) containers.push(raw.response_data)
    if (isPlainObject(raw.result)) containers.push(raw.result)
  }

  const addSlugOnly = (slug: unknown): void => {
    if (typeof slug !== 'string') return
    const trimmed = slug.trim()
    if (!trimmed || map.has(trimmed)) return
    map.set(trimmed, {
      name: trimmed,
      inputSchema: { type: 'object', properties: {} }
    })
  }

  for (const container of containers) {
    if (isPlainObject(container.tool_schemas)) {
      for (const [slug, schemaObj] of Object.entries(container.tool_schemas)) {
        const resolvedSlug =
          isPlainObject(schemaObj) && typeof schemaObj.tool_slug === 'string'
            ? schemaObj.tool_slug
            : slug
        addInnerToolDescriptor(map, resolvedSlug, schemaObj)
      }
    }
    if (Array.isArray(container.tools)) {
      for (const item of container.tools) {
        if (!isPlainObject(item)) continue
        const slug = String(item.tool_slug ?? item.slug ?? item.name ?? '').trim()
        if (slug) addInnerToolDescriptor(map, slug, item)
      }
    }
    if (Array.isArray(container.primary_tool_slugs)) {
      for (const slug of container.primary_tool_slugs) addSlugOnly(slug)
    }
    if (Array.isArray(container.related_tool_slugs)) {
      for (const slug of container.related_tool_slugs) addSlugOnly(slug)
    }
    if (Array.isArray(container.results)) {
      for (const res of container.results) {
        if (!isPlainObject(res)) continue
        if (isPlainObject(res.tool_schemas)) {
          for (const [slug, schemaObj] of Object.entries(res.tool_schemas)) {
            addInnerToolDescriptor(map, slug, schemaObj)
          }
        }
        if (Array.isArray(res.tools)) {
          for (const item of res.tools) {
            if (!isPlainObject(item)) continue
            const slug = String(item.tool_slug ?? item.slug ?? item.name ?? '').trim()
            if (slug) addInnerToolDescriptor(map, slug, item)
          }
        }
        if (Array.isArray(res.primary_tool_slugs)) {
          for (const slug of res.primary_tool_slugs) addSlugOnly(slug)
        }
        if (Array.isArray(res.related_tool_slugs)) {
          for (const slug of res.related_tool_slugs) addSlugOnly(slug)
        }
      }
    }
  }

  return map
}

function buildDiscoveredToolkits(
  raw: unknown,
  metaTools: ExtensionMcpToolDescriptor[],
  innerToolMap: Map<string, ExtensionMcpToolDescriptor>
): DiscoveredToolkitInfo[] {
  const statusMap = new Map<string, RawToolkitStatus>()
  for (const entry of extractToolkitConnectionStatuses(raw)) {
    statusMap.set(entry.toolkit, entry)
  }

  const innerSlugs = new Set(innerToolMap.keys())
  const emailToolkits = new Map<string, RawToolkitStatus>()

  for (const entry of statusMap.values()) {
    if (isEmailToolkitSlug(entry.toolkit, innerSlugs)) {
      emailToolkits.set(entry.toolkit, entry)
    }
  }
  const knownPrefixes = [...statusMap.keys()].sort((a, b) => b.length - a.length)
  for (const slug of innerSlugs) {
    const upperSlug = slug.toUpperCase()
    const matchedKnown = knownPrefixes.find((prefix) =>
      upperSlug.startsWith(`${prefix.toUpperCase()}_`)
    )
    const tk = matchedKnown ?? extractToolkitFromSlug(slug)
    if (!tk || emailToolkits.has(tk)) continue
    if (isEmailToolkitSlug(tk, innerSlugs)) {
      emailToolkits.set(tk, statusMap.get(tk) ?? { toolkit: tk, connected: true })
    }
  }

  const discovered: DiscoveredToolkitInfo[] = []
  for (const entry of emailToolkits.values()) {
    const matched = resolveEmailPresetTools('composio-tool-router', metaTools, {
      toolkit: entry.toolkit,
      innerTools: innerToolMap
    })
    discovered.push({
      toolkit: entry.toolkit,
      connected: entry.connected,
      ...(entry.status ? { status: entry.status } : {}),
      ...(entry.connectUrl ? { connectUrl: entry.connectUrl } : {}),
      matchedTools: toMatchedToolsRecord(matched)
    })
  }
  return discovered
}

function selectActiveToolkit(
  requestedToolkit: string | undefined,
  discovered: DiscoveredToolkitInfo[]
): string | null {
  const wanted = requestedToolkit?.trim().toLowerCase()
  if (wanted) return wanted

  const connected = discovered.filter((tk) => tk.connected)
  const pool = connected.length > 0 ? connected : discovered
  if (pool.length === 0) return null

  const gmail = pool.find((tk) => tk.toolkit === 'gmail')
  if (gmail) return gmail.toolkit
  const outlook = pool.find((tk) => tk.toolkit === 'outlook')
  if (outlook) return outlook.toolkit
  return pool[0].toolkit
}

function toMatchedToolsRecord(matched: ResolvedEmailPresetTools): Record<string, string | null> {
  return {
    getProfile: matched.getProfile,
    listMessages: matched.listMessages,
    searchMessages: matched.searchMessages,
    getMessage: matched.getMessage,
    sendEmail: matched.sendEmail,
    replyEmail: matched.replyEmail,
    modifyMessage: matched.modifyMessage,
    moveMessage: matched.moveMessage,
    trashMessage: matched.trashMessage,
    ...(matched.metaSearchTool !== undefined ? { metaSearchTool: matched.metaSearchTool } : {}),
    ...(matched.metaExecuteTool !== undefined ? { metaExecuteTool: matched.metaExecuteTool } : {})
  }
}

function extractList(payload: unknown, keys: readonly string[]): unknown[] {
  if (Array.isArray(payload)) return payload
  if (!isPlainObject(payload)) return []
  for (const key of keys) {
    if (Array.isArray(payload[key])) return payload[key]
  }
  return []
}

function extractPaginationToken(payload: unknown, keys: readonly string[]): string | undefined {
  if (!isPlainObject(payload)) return undefined
  for (const key of keys) {
    const val = payload[key]
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim()
    }
  }
  return undefined
}

function normalizeAddressValue(raw: unknown): EmailAddress | null {
  if (typeof raw === 'string') {
    const parsed = parseEmailAddress(raw)
    return parsed ?? (raw.trim() ? { email: raw.trim().toLowerCase() } : null)
  }
  if (isPlainObject(raw)) {
    if (isPlainObject(raw.emailAddress)) {
      const addr = raw.emailAddress.address
      const name = raw.emailAddress.name
      if (typeof addr === 'string' && addr.trim()) {
        const cleanEmail = addr.trim().toLowerCase()
        const cleanName = typeof name === 'string' ? name.trim() : ''
        return cleanName ? { name: cleanName, email: cleanEmail } : { email: cleanEmail }
      }
    }
    const emailRaw = raw.email ?? raw.address
    if (typeof emailRaw === 'string' && emailRaw.trim()) {
      const cleanEmail = emailRaw.trim().toLowerCase()
      const nameRaw = raw.name ?? raw.displayName
      const cleanName = typeof nameRaw === 'string' ? nameRaw.trim() : ''
      return cleanName ? { name: cleanName, email: cleanEmail } : { email: cleanEmail }
    }
  }
  return null
}

function normalizeAddressListValue(raw: unknown): EmailAddress[] {
  if (!raw) return []
  if (typeof raw === 'string') return parseAddressList(raw)
  if (Array.isArray(raw)) {
    const out: EmailAddress[] = []
    for (const item of raw) {
      const addr = normalizeAddressValue(item)
      if (addr) out.push(addr)
    }
    return out
  }
  const single = normalizeAddressValue(raw)
  return single ? [single] : []
}

function collectHeadersInto(source: unknown, map: Map<string, string>): void {
  if (Array.isArray(source)) {
    for (const h of source) {
      if (!isPlainObject(h) || typeof h.name !== 'string' || typeof h.value !== 'string') continue
      const key = h.name.trim().toLowerCase()
      if (key && !map.has(key)) map.set(key, h.value)
    }
    return
  }
  if (isPlainObject(source)) {
    for (const [k, v] of Object.entries(source)) {
      if (typeof v !== 'string') continue
      const key = k.trim().toLowerCase()
      if (key && !map.has(key)) map.set(key, v)
    }
  }
}

function getHeaderMap(payload: unknown, topLevelHeaders?: unknown): Map<string, string> {
  const map = new Map<string, string>()
  if (isPlainObject(payload) && payload.headers !== undefined) {
    collectHeadersInto(payload.headers, map)
  }
  if (topLevelHeaders !== undefined) {
    collectHeadersInto(topLevelHeaders, map)
  }
  return map
}

function walkGmailMimeParts(
  part: unknown,
  out: { textParts: string[]; htmlParts: string[]; attachments: EmailAttachmentMeta[] }
): void {
  if (!isPlainObject(part)) return
  const mimeType = typeof part.mimeType === 'string' ? part.mimeType.toLowerCase() : ''
  const filename = typeof part.filename === 'string' ? part.filename.trim() : ''
  const body = isPlainObject(part.body) ? part.body : undefined
  const bodyHeaders = getHeaderMap(part)
  const disposition = (bodyHeaders.get('content-disposition') ?? '').toLowerCase()
  const attachmentId = typeof body?.attachmentId === 'string' ? body.attachmentId : undefined

  if (filename && (attachmentId || disposition.includes('attachment') || !mimeType.startsWith('text/'))) {
    out.attachments.push({
      ...(attachmentId ? { id: attachmentId } : {}),
      filename,
      ...(mimeType ? { mimeType } : {}),
      ...(typeof body?.size === 'number' ? { size: body.size } : {})
    })
    return
  }

  if (Array.isArray(part.parts)) {
    for (const child of part.parts) {
      walkGmailMimeParts(child, out)
    }
    return
  }

  if (body && typeof body.data === 'string' && body.data.length > 0) {
    const decoded = decodeBase64Url(body.data)
    if (decoded) {
      if (mimeType === 'text/plain' || (!mimeType && !filename)) {
        out.textParts.push(decoded)
      } else if (mimeType === 'text/html') {
        out.htmlParts.push(decoded)
      }
    }
  }
}

function normalizeDateIso(raw: unknown): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw > 1e9 ? raw * 1000 : raw
    return new Date(ms).toISOString()
  }
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim()
    if (/^\d{10,13}$/.test(trimmed)) {
      const num = Number(trimmed)
      const ms = num > 1e12 ? num : num * 1000
      return new Date(ms).toISOString()
    }
    const parsed = Date.parse(trimmed)
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString()
    }
  }
  return new Date().toISOString()
}

function formatGmailAfterDate(date: Date): string {
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}/${month}/${day}`
}

function inferFolderAndSkip(
  raw: Record<string, unknown>,
  labels: string[]
): { folder: EmailFolder; skip: boolean; explicitFolder: boolean } {
  if (raw.isDraft === true || raw.is_draft === true) {
    return { folder: 'inbox', skip: true, explicitFolder: true }
  }

  const upperLabels = new Set(labels.map((l) => l.toUpperCase()))
  for (const label of SKIPPED_GMAIL_LABELS) {
    if (upperLabels.has(label)) {
      return { folder: 'inbox', skip: true, explicitFolder: true }
    }
  }

  const folderRaw = String(
    raw.folder ??
      raw.folderName ??
      raw.folder_name ??
      raw.parentFolderName ??
      raw.wellKnownFolderName ??
      raw.parentFolderId ??
      ''
  )
    .trim()
    .toLowerCase()

  if (folderRaw) {
    if (folderRaw.includes('draft') || folderRaw.includes('junk') || folderRaw.includes('spam')) {
      return { folder: 'inbox', skip: true, explicitFolder: true }
    }
    if (folderRaw.includes('deleteditems') || folderRaw.includes('deleted items') || folderRaw.includes('trash')) {
      return { folder: 'trash', skip: false, explicitFolder: true }
    }
    if (folderRaw.includes('sentitems') || folderRaw.includes('sent items') || folderRaw === 'sent') {
      return { folder: 'sent', skip: false, explicitFolder: true }
    }
    if (folderRaw.includes('archive')) {
      return { folder: 'archive', skip: false, explicitFolder: true }
    }
    if (folderRaw.includes('inbox')) {
      return { folder: 'inbox', skip: false, explicitFolder: true }
    }
  }

  if (upperLabels.size > 0) {
    if (upperLabels.has('TRASH')) return { folder: 'trash', skip: false, explicitFolder: true }
    if (upperLabels.has('INBOX')) return { folder: 'inbox', skip: false, explicitFolder: true }
    if (upperLabels.has('SENT')) return { folder: 'sent', skip: false, explicitFolder: true }
    return { folder: 'archive', skip: false, explicitFolder: true }
  }

  return { folder: 'inbox', skip: false, explicitFolder: false }
}

function parseReferencesHeader(raw: string | string[] | undefined): string[] | undefined {
  if (!raw) return undefined
  if (Array.isArray(raw)) {
    const cleaned = raw.map((v) => v.trim()).filter(Boolean)
    return cleaned.length > 0 ? cleaned : undefined
  }
  const tokens = raw.split(/\s+/).map((v) => v.trim()).filter(Boolean)
  return tokens.length > 0 ? tokens : undefined
}

function normalizeRemoteMessage(
  raw: unknown,
  options: { isDetailFetch: boolean; skipNonInboxSpecial?: boolean }
): RemoteMessageRecord | null {
  if (!isPlainObject(raw)) return null
  const idRaw = raw.id ?? raw.messageId ?? raw.message_id ?? raw.mailId ?? raw.mail_id ?? raw.uid
  if (typeof idRaw !== 'string' && typeof idRaw !== 'number') return null
  const remoteId = String(idRaw).trim()
  if (!remoteId) return null

  const hasExplicitLabels = Array.isArray(raw.labelIds) || Array.isArray(raw.labels)
  const labels = Array.isArray(raw.labelIds)
    ? raw.labelIds.filter((l): l is string => typeof l === 'string')
    : Array.isArray(raw.labels)
      ? raw.labels.filter((l): l is string => typeof l === 'string')
      : []

  const { folder, skip, explicitFolder } = inferFolderAndSkip(raw, labels)
  if (skip && options.skipNonInboxSpecial) {
    return null
  }

  const headers = getHeaderMap(raw.payload, raw.headers)
  const upperLabels = new Set(labels.map((l) => l.toUpperCase()))

  const from =
    normalizeAddressValue(raw.from ?? raw.fromAddress ?? raw.sender ?? raw.from_email) ??
    normalizeAddressValue(headers.get('from')) ?? { email: '' }

  const toList = normalizeAddressListValue(raw.to ?? raw.toRecipients ?? raw.receiver ?? headers.get('to'))
  const ccList = normalizeAddressListValue(raw.cc ?? raw.ccRecipients ?? headers.get('cc'))
  const bccList = normalizeAddressListValue(raw.bcc ?? raw.bccRecipients ?? headers.get('bcc'))
  const replyToList = normalizeAddressListValue(
    raw.replyTo ?? raw.reply_to ?? headers.get('reply-to')
  )

  const previewObj = isPlainObject(raw.preview) ? raw.preview : undefined
  const previewSubject =
    typeof previewObj?.subject === 'string' && previewObj.subject.trim() ? previewObj.subject : undefined
  const previewBody =
    typeof previewObj?.body === 'string' && previewObj.body.trim() ? previewObj.body : undefined

  const hasExplicitSubject =
    raw.subject !== undefined ||
    raw.Subject !== undefined ||
    headers.has('subject') ||
    previewSubject !== undefined
  const subjectRaw = raw.subject ?? raw.Subject ?? headers.get('subject') ?? previewSubject ?? ''
  const subject = typeof subjectRaw === 'string' ? subjectRaw : ''

  const threadIdRaw =
    raw.threadId ?? raw.thread_id ?? raw.conversationId ?? raw.conversation_id
  const remoteThreadId =
    typeof threadIdRaw === 'string' && threadIdRaw.trim() ? threadIdRaw.trim() : undefined

  const hasExplicitIsRead =
    typeof raw.isRead === 'boolean' || typeof raw.is_read === 'boolean' || labels.length > 0
  const isRead =
    typeof raw.isRead === 'boolean'
      ? raw.isRead
      : typeof raw.is_read === 'boolean'
        ? raw.is_read
        : labels.length > 0
          ? !upperLabels.has('UNREAD')
          : true

  const flagObj = isPlainObject(raw.flag) ? raw.flag : undefined
  const hasExplicitIsStarred =
    typeof raw.isStarred === 'boolean' ||
    typeof raw.is_starred === 'boolean' ||
    typeof raw.starred === 'boolean' ||
    typeof raw.flagged === 'boolean' ||
    typeof flagObj?.flagStatus === 'string' ||
    labels.length > 0
  const isStarred =
    typeof raw.isStarred === 'boolean'
      ? raw.isStarred
      : typeof raw.is_starred === 'boolean'
        ? raw.is_starred
        : typeof raw.starred === 'boolean'
          ? raw.starred
          : typeof raw.flagged === 'boolean'
            ? raw.flagged
            : typeof flagObj?.flagStatus === 'string'
              ? flagObj.flagStatus.toLowerCase() === 'flagged'
              : upperLabels.has('STARRED')

  // Extract MIME/Graph/generic bodies
  let textBody: string | undefined
  let htmlBody: string | undefined
  const attachments: EmailAttachmentMeta[] = []

  if (isPlainObject(raw.payload)) {
    const mime = { textParts: [] as string[], htmlParts: [] as string[], attachments: [] as EmailAttachmentMeta[] }
    walkGmailMimeParts(raw.payload, mime)
    if (mime.textParts.length > 0) textBody = mime.textParts.join('\n')
    if (mime.htmlParts.length > 0) htmlBody = mime.htmlParts.join('\n')
    attachments.push(...mime.attachments)
  }

  if (isPlainObject(raw.body) && typeof raw.body.content === 'string') {
    const contentType = String(raw.body.contentType ?? 'text').toLowerCase()
    if (contentType === 'html') {
      if (raw.body.content.length > 0 || options.isDetailFetch) {
        htmlBody = htmlBody ?? raw.body.content
      }
    } else if (raw.body.content.length > 0 || options.isDetailFetch) {
      textBody = textBody ?? raw.body.content
    }
  } else if (typeof raw.body === 'string' && raw.body.length > 0) {
    textBody = textBody ?? raw.body
  }

  if (htmlBody === undefined) {
    const flatHtml = raw.htmlBody ?? raw.html_body ?? raw.html ?? raw.bodyHtml
    if (typeof flatHtml === 'string' && flatHtml.length > 0) {
      htmlBody = flatHtml
    }
  }
  if (textBody === undefined) {
    const flatText = raw.messageText ?? raw.textBody ?? raw.text_body ?? raw.plainText ?? raw.text ?? raw.content
    if (typeof flatText === 'string' && flatText.length > 0) {
      if (looksLikeHtmlContent(flatText)) {
        htmlBody = htmlBody ?? flatText
      } else {
        textBody = flatText
      }
    }
  }
  if (textBody !== undefined && looksLikeHtmlContent(textBody)) {
    htmlBody = htmlBody ?? textBody
    textBody = undefined
  }

  if (Array.isArray(raw.attachments)) {
    for (const att of raw.attachments) {
      if (!isPlainObject(att)) continue
      const filename = String(att.name ?? att.filename ?? '').trim()
      if (!filename) continue
      attachments.push({
        ...(typeof att.id === 'string' ? { id: att.id } : {}),
        filename,
        ...(typeof (att.contentType ?? att.mimeType) === 'string'
          ? { mimeType: String(att.contentType ?? att.mimeType) }
          : {}),
        ...(typeof att.size === 'number' ? { size: att.size } : {})
      })
    }
  }

  const hasBodyContent =
    (textBody !== undefined && textBody.length > 0) ||
    (htmlBody !== undefined && htmlBody.length > 0)
  const includeBodyFields = options.isDetailFetch || hasBodyContent

  if (includeBodyFields && textBody === undefined && htmlBody !== undefined) {
    textBody = htmlToPlainText(htmlBody)
  }
  if (options.isDetailFetch && textBody === undefined) {
    textBody = ''
  }

  const snippetRaw =
    raw.snippet ?? raw.bodyPreview ?? raw.summary ?? (typeof raw.preview === 'string' ? raw.preview : previewBody)
  const hasExplicitSnippet = typeof snippetRaw === 'string' && snippetRaw.trim().length > 0
  const snippet = hasExplicitSnippet
    ? makeSnippet(snippetRaw)
    : textBody
      ? makeSnippet(textBody)
      : ''

  const rawDateCandidate =
    raw.receivedDateTime ??
    raw.sentDateTime ??
    raw.date ??
    raw.receivedTime ??
    raw.sentTime ??
    raw.messageTimestamp ??
    raw.internalDate ??
    raw.timestamp ??
    headers.get('date')
  const hasExplicitDate = rawDateCandidate !== undefined && rawDateCandidate !== null && String(rawDateCandidate).trim().length > 0
  const date = normalizeDateIso(rawDateCandidate)

  const hasAttachments = raw.hasAttachments === true || attachments.length > 0

  const messageIdHeaderRaw =
    headers.get('message-id') ??
    (typeof raw.internetMessageId === 'string' ? raw.internetMessageId : undefined) ??
    (typeof raw.messageIdHeader === 'string' ? raw.messageIdHeader : undefined)
  const inReplyToRaw =
    headers.get('in-reply-to') ?? (typeof raw.inReplyTo === 'string' ? raw.inReplyTo : undefined)
  const references = parseReferencesHeader(
    headers.get('references') ??
      (typeof raw.references === 'string' || Array.isArray(raw.references)
        ? raw.references
        : undefined)
  )

  // Stub-only invariant: omit textBody, htmlBody, messageIdHeader, inReplyTo, and references
  // on list stubs without inline bodies so EmailStore.hasMessageBody() remains false.
  const record: RemoteMessageRecord = {
    remoteId,
    ...(remoteThreadId ? { remoteThreadId } : {}),
    folder,
    labels,
    from,
    to: toList,
    ...(ccList.length > 0 ? { cc: ccList } : {}),
    ...(bccList.length > 0 ? { bcc: bccList } : {}),
    ...(replyToList.length > 0 ? { replyTo: replyToList } : {}),
    subject,
    snippet,
    date,
    isRead,
    isStarred,
    hasAttachments,
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(includeBodyFields ? { textBody: textBody ?? '' } : {}),
    ...(includeBodyFields && htmlBody !== undefined ? { htmlBody } : {}),
    ...(includeBodyFields && messageIdHeaderRaw ? { messageIdHeader: messageIdHeaderRaw } : {}),
    ...(includeBodyFields && inReplyToRaw ? { inReplyTo: inReplyToRaw } : {}),
    ...(includeBodyFields && references ? { references } : {})
  }

  const explicitFields = new Set<string>()
  if (from.email) explicitFields.add('from')
  if (toList.length > 0) explicitFields.add('to')
  if (explicitFolder) explicitFields.add('folder')
  if (hasExplicitLabels) explicitFields.add('labels')
  if (hasExplicitIsRead) explicitFields.add('isRead')
  if (hasExplicitIsStarred) explicitFields.add('isStarred')
  if (hasExplicitDate) explicitFields.add('date')
  if (hasExplicitSubject) explicitFields.add('subject')
  if (hasExplicitSnippet) explicitFields.add('snippet')
  markRemoteExplicitFields(record, explicitFields)

  return record
}

function parseProfile(payload: unknown): RemoteProfileInfo | null {
  if (!isPlainObject(payload)) return null
  const emailRaw =
    payload.emailAddress ?? payload.mail ?? payload.email ?? payload.userPrincipalName ?? payload.accountEmail ?? payload.address
  const nameRaw = payload.displayName ?? payload.name ?? payload.fullName
  const historyRaw = payload.historyId ?? payload.history_id
  const email = typeof emailRaw === 'string' && emailRaw.trim() ? emailRaw.trim().toLowerCase() : undefined
  const name = typeof nameRaw === 'string' && nameRaw.trim() ? nameRaw.trim() : undefined
  const historyId =
    historyRaw !== undefined && historyRaw !== null && String(historyRaw).trim()
      ? String(historyRaw).trim()
      : undefined
  if (!email && !name && !historyId) return null
  return {
    ...(email ? { email } : {}),
    ...(name ? { name } : {}),
    ...(historyId ? { historyId } : {})
  }
}

function extractSendResult(payload: unknown): SendEmailResult {
  if (!isPlainObject(payload)) return {}
  const idRaw = payload.id ?? payload.messageId ?? payload.message_id
  const threadRaw = payload.threadId ?? payload.thread_id ?? payload.conversationId ?? payload.conversation_id
  const sentAtRaw = payload.sentDateTime ?? payload.sentAt ?? payload.date
  return {
    ...(typeof idRaw === 'string' && idRaw.trim() ? { remoteId: idRaw.trim() } : {}),
    ...(typeof threadRaw === 'string' && threadRaw.trim()
      ? { remoteThreadId: threadRaw.trim() }
      : {}),
    ...(typeof sentAtRaw === 'string' && sentAtRaw.trim() ? { sentAt: sentAtRaw.trim() } : {})
  }
}

class SessionExpiredSignal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionExpiredSignal'
  }
}

export function createMcpEmailSyncAdapter(
  options: CreateMcpEmailSyncAdapterOptions
): EmailSyncAdapter {
  const { mcp, serverName, preset: presetSetting, customTools, timeoutMs } = options
  const requestedToolkit = options.toolkit?.trim().toLowerCase() || undefined
  const connectedAccountId = options.connectedAccountId?.trim() || undefined
  const providerKey = `mcp:${[serverName, requestedToolkit, connectedAccountId].filter(Boolean).join(':')}`
  const callOptions = timeoutMs !== undefined ? { timeoutMs } : undefined

  let cached: DiscoveredSession | null = null

  function makeUnroutableAccountError(): Error {
    return new Error(
      `MCP server "${serverName}" does not support Composio account routing (connected_account_id / account), so connectedAccountId "${connectedAccountId}" cannot be safely routed. Refusing to target the default account.`
    )
  }

  function rethrowAuthError(err: unknown): never {
    if (err instanceof EmailSyncAuthRequiredError) throw err
    if (isMcpTransportAuthError(err)) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : `MCP server "${serverName}" requires authorization.`
      throw new EmailSyncAuthRequiredError(msg, { layer: 'mcp', cause: err })
    }
    throw err
  }

  async function runToolRouterSearch(
    toolMap: Map<string, ExtensionMcpToolDescriptor>,
    tools: ExtensionMcpToolDescriptor[],
    targetToolkit?: string,
    onDiscovered?: (info: {
      discoveredToolkits: DiscoveredToolkitInfo[]
      toolkit: string | null
    }) => void
  ): Promise<{
    sessionId: string | null
    innerToolMap: Map<string, ExtensionMcpToolDescriptor>
    discoveredToolkits: DiscoveredToolkitInfo[]
    selectedToolkit: string | null
    raw: unknown
  }> {
    const effectiveRequestedToolkit = targetToolkit?.trim().toLowerCase() || requestedToolkit
    const searchDescriptor = toolMap.get(DEFAULT_META_SEARCH_TOOL)
    if (!searchDescriptor) {
      return {
        sessionId: null,
        innerToolMap: new Map(),
        discoveredToolkits: [],
        selectedToolkit: effectiveRequestedToolkit ?? null,
        raw: null
      }
    }

    const schemaProps = isPlainObject(searchDescriptor.inputSchema?.properties)
      ? searchDescriptor.inputSchema.properties
      : {}
    const queriesSchema = isPlainObject(schemaProps.queries) ? schemaProps.queries : undefined
    const queryItemProps =
      isPlainObject(queriesSchema?.items) && isPlainObject(queriesSchema.items.properties)
        ? queriesSchema.items.properties
        : {}
    const queryItemAcceptsToolkit = Object.prototype.hasOwnProperty.call(queryItemProps, 'toolkit')

    const makeQueryItem = (useCase: string, toolkitFilter?: string): Record<string, unknown> => ({
      use_case: useCase,
      ...(toolkitFilter && queryItemAcceptsToolkit ? { toolkit: toolkitFilter } : {})
    })

    const searchArgs: Record<string, unknown> =
      'query' in schemaProps && !('queries' in schemaProps)
        ? {
            query: effectiveRequestedToolkit
              ? `${effectiveRequestedToolkit}: ${COMPOSIO_SEARCH_QUERY}`
              : COMPOSIO_SEARCH_QUERY
          }
        : effectiveRequestedToolkit
          ? {
              queries: [
                makeQueryItem(
                  `list and search ${effectiveRequestedToolkit} emails or messages, get ${effectiveRequestedToolkit} message by id`,
                  effectiveRequestedToolkit
                ),
                makeQueryItem(
                  `send ${effectiveRequestedToolkit} email, reply to ${effectiveRequestedToolkit} email thread or message, move ${effectiveRequestedToolkit} email to folder or trash, update ${effectiveRequestedToolkit} email read starred labels`,
                  effectiveRequestedToolkit
                ),
                makeQueryItem(
                  `get ${effectiveRequestedToolkit} user email profile`,
                  effectiveRequestedToolkit
                )
              ]
            }
          : {
              queries: [
                makeQueryItem(
                  'list and search gmail emails or messages, get gmail message by id, get gmail user profile'
                ),
                makeQueryItem(
                  'list and search outlook emails or messages, get outlook message by id, get outlook user profile'
                ),
                makeQueryItem(
                  'send email, reply to email thread, move email to trash, update email labels read starred'
                )
              ]
            }

    let result: ExtensionMcpToolCallResult
    try {
      result = await mcp.callTool(serverName, DEFAULT_META_SEARCH_TOOL, searchArgs, callOptions)
    } catch (err) {
      rethrowAuthError(err)
    }

    const raw = extractRawPayload(result)
    const innerToolMap = extractInnerToolSchemas(raw)
    const discoveredToolkits = buildDiscoveredToolkits(raw, tools, innerToolMap)
    const selectedToolkit = selectActiveToolkit(effectiveRequestedToolkit, discoveredToolkits)
    onDiscovered?.({ discoveredToolkits, toolkit: selectedToolkit })

    const authErr = detectToolkitAuthError(
      raw,
      result.isError === true,
      selectedToolkit ?? effectiveRequestedToolkit
    )
    if (authErr) throw authErr

    if (result.isError) {
      const msg =
        (isPlainObject(raw) ? extractErrorTextFromObject(raw) : null) ??
        (typeof raw === 'string' && raw ? raw : `Failed to run ${DEFAULT_META_SEARCH_TOOL}`)
      throw new Error(msg)
    }

    const sessionId = extractSessionId(raw)
    return { sessionId, innerToolMap, discoveredToolkits, selectedToolkit, raw }
  }

  function checkDirectRoutingSupport(
    toolMap: Map<string, ExtensionMcpToolDescriptor>,
    matched: ResolvedEmailPresetTools
  ): boolean {
    const ops: EmailOperationKey[] = [
      'getProfile',
      'listMessages',
      'searchMessages',
      'getMessage',
      'sendEmail',
      'replyEmail',
      'modifyMessage',
      'moveMessage',
      'trashMessage'
    ]
    const descriptors: ExtensionMcpToolDescriptor[] = []
    for (const op of ops) {
      const toolName = matched[op]
      if (!toolName) continue
      const desc = toolMap.get(toolName)
      if (desc) descriptors.push(desc)
    }
    if (descriptors.length === 0) return false
    return descriptors.every(
      (desc) => Boolean(supportsComposioAccountRouting(desc.inputSchema).topLevelKey)
    )
  }

  async function discover(
    forceRefresh = false,
    onInfo?: (info: {
      preset: McpEmailPresetId
      toolsFound: string[]
      supportsRouting?: boolean
      discoveredToolkits?: DiscoveredToolkitInfo[]
      toolkit?: string | null
      matchedTools?: Record<string, string | null>
    }) => void
  ): Promise<DiscoveredSession> {
    if (cached && !forceRefresh) return cached

    let tools: ExtensionMcpToolDescriptor[]
    try {
      tools = await mcp.listTools(serverName, callOptions)
    } catch (err) {
      rethrowAuthError(err)
    }

    const toolMap = new Map(tools.map((t) => [t.name, t]))
    let resolvedPreset: McpEmailPresetId | null =
      presetSetting === 'auto' ? detectEmailMcpPreset(tools) : presetSetting
    let effectiveToolkit = requestedToolkit

    // If a user selected Composio Gmail or Composio Outlook on a Composio Tool Router server
    // (which exposes COMPOSIO_MULTI_EXECUTE_TOOL rather than direct GMAIL_*/OUTLOOK_* tools),
    // automatically route through composio-tool-router targeting that toolkit.
    if (
      resolvedPreset === 'composio-gmail' &&
      !tools.some((t) => t.name.startsWith('GMAIL_')) &&
      toolMap.has(DEFAULT_META_EXECUTE_TOOL)
    ) {
      resolvedPreset = 'composio-tool-router'
      effectiveToolkit = effectiveToolkit ?? 'gmail'
    } else if (
      resolvedPreset === 'composio-outlook' &&
      !tools.some((t) => t.name.startsWith('OUTLOOK_')) &&
      toolMap.has(DEFAULT_META_EXECUTE_TOOL)
    ) {
      resolvedPreset = 'composio-tool-router'
      effectiveToolkit = effectiveToolkit ?? 'outlook'
    }

    if (!resolvedPreset) {
      throw new Error(
        `Could not detect a supported email preset on MCP server "${serverName}". Choose Custom mapping in Settings -> Email.`
      )
    }

    let metaRouting: ComposioAccountRoutingSupport = { supported: false }
    if (resolvedPreset === 'composio-tool-router') {
      const metaDesc = toolMap.get(DEFAULT_META_EXECUTE_TOOL)
      metaRouting = supportsComposioAccountRouting(metaDesc?.inputSchema)
      if (connectedAccountId && !metaRouting.supported) {
        onInfo?.({
          preset: resolvedPreset,
          toolsFound: tools.map((t) => t.name),
          supportsRouting: false
        })
        throw makeUnroutableAccountError()
      }
    } else {
      const directMatched = resolveEmailPresetTools(resolvedPreset, tools, { customTools })
      const directSupported = checkDirectRoutingSupport(toolMap, directMatched)
      metaRouting = {
        supported: directSupported,
        ...(directSupported
          ? {
              topLevelKey:
                supportsComposioAccountRouting(
                  tools.find((t) =>
                    Object.values(directMatched).includes(t.name)
                  )?.inputSchema
                ).topLevelKey ?? 'connected_account_id'
            }
          : {})
      }
      if (connectedAccountId && !directSupported) {
        onInfo?.({
          preset: resolvedPreset,
          toolsFound: tools.map((t) => t.name),
          supportsRouting: false,
          matchedTools: toMatchedToolsRecord(directMatched)
        })
        throw makeUnroutableAccountError()
      }
    }

    onInfo?.({
      preset: resolvedPreset,
      toolsFound: tools.map((t) => t.name),
      supportsRouting: metaRouting.supported
    })

    let sessionId: string | null = null
    let innerToolMap = new Map<string, ExtensionMcpToolDescriptor>()
    let discoveredToolkits: DiscoveredToolkitInfo[] = []
    let toolkit: string | null =
      resolvedPreset === 'composio-gmail'
        ? 'gmail'
        : resolvedPreset === 'composio-outlook'
          ? 'outlook'
          : effectiveToolkit ?? null

    if (resolvedPreset === 'composio-tool-router') {
      const searchResult = await runToolRouterSearch(
        toolMap,
        tools,
        effectiveToolkit,
        (info) => {
          onInfo?.({
            preset: resolvedPreset,
            toolsFound: tools.map((t) => t.name),
            supportsRouting: metaRouting.supported,
            discoveredToolkits: info.discoveredToolkits,
            toolkit: info.toolkit
          })
        }
      )
      sessionId = searchResult.sessionId
      innerToolMap = searchResult.innerToolMap
      discoveredToolkits = searchResult.discoveredToolkits
      toolkit = searchResult.selectedToolkit
    }

    const matchedTools = resolveEmailPresetTools(resolvedPreset, tools, {
      toolkit: toolkit ?? undefined,
      customTools,
      innerTools: innerToolMap
    })

    cached = {
      preset: resolvedPreset,
      toolkit,
      tools,
      toolMap,
      innerToolMap,
      sessionId,
      matchedTools,
      discoveredToolkits,
      metaRouting
    }

    onInfo?.({
      preset: resolvedPreset,
      toolsFound: tools.map((t) => t.name),
      supportsRouting: metaRouting.supported,
      discoveredToolkits,
      toolkit,
      matchedTools: toMatchedToolsRecord(matchedTools)
    })

    return cached
  }

  async function refreshToolRouterSession(session: DiscoveredSession): Promise<DiscoveredSession> {
    const searchResult = await runToolRouterSearch(
      session.toolMap,
      session.tools,
      session.toolkit ?? requestedToolkit
    )
    const nextInner =
      searchResult.innerToolMap.size > 0 ? searchResult.innerToolMap : session.innerToolMap
    const nextToolkit = searchResult.selectedToolkit ?? session.toolkit
    const matchedTools = resolveEmailPresetTools('composio-tool-router', session.tools, {
      toolkit: nextToolkit ?? undefined,
      customTools,
      innerTools: nextInner
    })
    const next: DiscoveredSession = {
      ...session,
      toolkit: nextToolkit,
      sessionId: searchResult.sessionId,
      innerToolMap: nextInner,
      discoveredToolkits:
        searchResult.discoveredToolkits.length > 0
          ? searchResult.discoveredToolkits
          : session.discoveredToolkits,
      matchedTools
    }
    cached = next
    return next
  }

  function handleEnvelopeFailure(
    raw: unknown,
    isErrorFlag: boolean,
    operation: EmailOperationKey,
    targetToolkit?: string | null
  ): void {
    const authErr = detectToolkitAuthError(raw, isErrorFlag, targetToolkit ?? requestedToolkit)
    if (authErr) throw authErr

    const failed =
      isErrorFlag ||
      (isPlainObject(raw) && (raw.successful === false || raw.success === false))
    if (!failed) return

    const errMessage =
      (isPlainObject(raw) ? extractErrorTextFromObject(raw) : null) ??
      (typeof raw === 'string' && raw.length > 0 ? raw : `MCP ${operation} call failed`)

    if (isSessionExpiredMessage(errMessage)) {
      throw new SessionExpiredSignal(errMessage)
    }
    throw new Error(errMessage)
  }

  async function invokeOperation(
    operation: EmailOperationKey,
    values: EmailActionValues
  ): Promise<unknown> {
    let session = await discover(false)
    const toolName = session.matchedTools[operation]
    if (!toolName) {
      throw new Error(
        `MCP server "${serverName}" (${session.preset}${session.toolkit ? `:${session.toolkit}` : ''}) has no tool configured for "${operation}".`
      )
    }

    const runOnce = async (activeSession: DiscoveredSession): Promise<unknown> => {
      const activeToolName = activeSession.matchedTools[operation] ?? toolName
      const customArgMap = customTools?.argMap?.[activeToolName]
      const descriptor =
        activeSession.preset === 'composio-tool-router'
          ? activeSession.innerToolMap.get(activeToolName)
          : activeSession.toolMap.get(activeToolName)

      const mappedArgs = buildEmailSchemaMappedArgs(
        operation,
        descriptor?.inputSchema,
        values,
        customArgMap
      )

      if (activeSession.preset === 'composio-tool-router') {
        if (connectedAccountId && !activeSession.metaRouting.supported) {
          throw makeUnroutableAccountError()
        }
        const metaExecuteTool =
          activeSession.matchedTools.metaExecuteTool || DEFAULT_META_EXECUTE_TOOL
        const metaDesc = activeSession.toolMap.get(metaExecuteTool)
        const metaSchemaProps = isPlainObject(metaDesc?.inputSchema?.properties)
          ? metaDesc.inputSchema.properties
          : {}
        const toolEntry: Record<string, unknown> = {
          tool_slug: activeToolName,
          arguments: mappedArgs
        }
        const metaArgs: Record<string, unknown> = {
          tools: [toolEntry],
          ...(activeSession.sessionId ? { session_id: activeSession.sessionId } : {}),
          ...(Object.prototype.hasOwnProperty.call(metaSchemaProps, 'sync_response_to_workbench')
            ? { sync_response_to_workbench: false }
            : {})
        }
        if (connectedAccountId) {
          if (activeSession.metaRouting.itemKey) {
            toolEntry[activeSession.metaRouting.itemKey] = connectedAccountId
          } else if (activeSession.metaRouting.topLevelKey) {
            metaArgs[activeSession.metaRouting.topLevelKey] = connectedAccountId
          }
        }

        let result: ExtensionMcpToolCallResult
        try {
          result = await mcp.callTool(serverName, metaExecuteTool, metaArgs, callOptions)
        } catch (err) {
          if (isMcpTransportAuthError(err)) rethrowAuthError(err)
          const msg = err instanceof Error ? err.message : String(err)
          if (isSessionExpiredMessage(msg)) {
            throw new SessionExpiredSignal(msg)
          }
          throw err
        }

        const raw = extractRawPayload(result)
        const targetToolkit = activeSession.toolkit ?? requestedToolkit
        const outerFailed =
          result.isError === true ||
          (isPlainObject(raw) && (raw.successful === false || raw.success === false))

        const outerAuthErr = detectToolkitAuthError(raw, outerFailed, targetToolkit)
        if (outerAuthErr) throw outerAuthErr

        const results = findResultsArray(raw)
        if (results && results.length > 0) {
          const first = results[0]
          if (isPlainObject(first)) {
            const parsedResponse = tryParseJsonString(first.response)
            const firstResp = isPlainObject(parsedResponse) ? parsedResponse : null
            const firstRespFailed =
              firstResp !== null &&
              (firstResp.successful === false ||
                firstResp.success === false ||
                Boolean(firstResp.error) ||
                (outerFailed && firstResp.successful !== true && firstResp.success !== true))

            if (firstResp) {
              const respAuthErr = detectToolkitAuthError(firstResp, firstRespFailed, targetToolkit)
              if (respAuthErr) {
                throw new EmailSyncAuthRequiredError(respAuthErr.message, {
                  layer: respAuthErr.layer,
                  connectUrl: respAuthErr.connectUrl ?? findConnectUrl(first) ?? findConnectUrl(raw)
                })
              }
              if (firstRespFailed && extractErrorTextFromObject(firstResp)) {
                handleEnvelopeFailure(firstResp, true, operation, activeSession.toolkit)
              }
            }

            const firstFailed =
              Boolean(first.error) ||
              first.successful === false ||
              first.success === false ||
              (outerFailed && first.successful !== true && first.success !== true && !firstResp)

            const firstAuthErr = detectToolkitAuthError(
              first,
              firstFailed || firstRespFailed,
              targetToolkit
            )
            if (firstAuthErr) {
              throw new EmailSyncAuthRequiredError(firstAuthErr.message, {
                layer: firstAuthErr.layer,
                connectUrl: firstAuthErr.connectUrl ?? findConnectUrl(raw)
              })
            }

            if ((firstFailed || firstRespFailed) && extractErrorTextFromObject(first)) {
              handleEnvelopeFailure(first, true, operation, activeSession.toolkit)
            }

            handleEnvelopeFailure(
              raw,
              outerFailed || firstFailed || firstRespFailed,
              operation,
              activeSession.toolkit
            )

            if (firstResp) {
              const unwrapped = unwrapPayload(firstResp)
              const offloadMeta = extractToolRouterOffloadMeta(raw, first)
              if (
                offloadMeta &&
                isPlainObject(unwrapped) &&
                !looksLikeConcretePayload(unwrapped)
              ) {
                return { ...offloadMeta, ...unwrapped }
              }
              return unwrapped
            }
          } else {
            handleEnvelopeFailure(raw, outerFailed, operation, activeSession.toolkit)
          }
          return unwrapPayload(first)
        }

        handleEnvelopeFailure(raw, outerFailed, operation, activeSession.toolkit)
        return unwrapPayload(raw)
      }

      if (connectedAccountId) {
        const directRouting = supportsComposioAccountRouting(descriptor?.inputSchema)
        if (!directRouting.topLevelKey) {
          throw makeUnroutableAccountError()
        }
        mappedArgs[directRouting.topLevelKey] = connectedAccountId
      }

      let result: ExtensionMcpToolCallResult
      try {
        result = await mcp.callTool(serverName, activeToolName, mappedArgs, callOptions)
      } catch (err) {
        if (isMcpTransportAuthError(err)) rethrowAuthError(err)
        throw err
      }

      const raw = extractRawPayload(result)
      handleEnvelopeFailure(raw, result.isError === true, operation, activeSession.toolkit)
      return unwrapPayload(raw)
    }

    try {
      return await runOnce(session)
    } catch (err) {
      if (err instanceof SessionExpiredSignal && session.preset === 'composio-tool-router') {
        session = await refreshToolRouterSession(session)
        return await runOnce(session)
      }
      throw err
    }
  }

  function folderToOutlookDestination(folder: EmailFolder): string {
    switch (folder) {
      case 'trash':
        return 'deleteditems'
      case 'sent':
        return 'sentitems'
      case 'archive':
        return 'archive'
      case 'inbox':
        return 'inbox'
    }
  }

  function isOutlookSession(session: DiscoveredSession): boolean {
    return session.preset === 'composio-outlook' || session.toolkit === 'outlook'
  }

  async function extractOffloadedMessageViaWorkbench(
    filePath: string
  ): Promise<RemoteMessageRecord | null> {
    if (!SAFE_WORKBENCH_FILE_PATH_RE.test(filePath) || filePath.includes('..')) {
      return null
    }
    const session = cached ?? (await discover(false))
    if (
      session.preset !== 'composio-tool-router' ||
      !session.toolMap.has(DEFAULT_META_WORKBENCH_TOOL)
    ) {
      return null
    }
    const runChunk = async (offset: number): Promise<Record<string, unknown> | null> => {
      const wbResult = await mcp.callTool(
        serverName,
        DEFAULT_META_WORKBENCH_TOOL,
        {
          code_to_execute: buildCompactMessageExtractorPython(
            filePath,
            offset,
            WORKBENCH_HTML_CHUNK_SIZE
          ),
          thought:
            offset === 0
              ? 'Extract compact email body from offloaded message JSON'
              : 'Fetch remaining HTML chunk from offloaded message JSON',
          ...(session.sessionId ? { session_id: session.sessionId } : {})
        },
        callOptions
      )
      if (wbResult.isError) return null
      const wbRaw = extractRawPayload(wbResult)
      const stdout = extractWorkbenchStdout(wbRaw)
      if (!stdout) return null
      const parsed = tryParseJsonString(stdout)
      return isPlainObject(parsed) ? parsed : null
    }

    try {
      const first = await runChunk(0)
      if (!first) return null

      if (typeof first.htmlChunk === 'string') {
        let assembledHtml = first.htmlChunk
        const htmlTotal =
          typeof first.htmlTotal === 'number' && Number.isFinite(first.htmlTotal)
            ? first.htmlTotal
            : assembledHtml.length
        let chunksFetched = 1
        while (assembledHtml.length < htmlTotal && chunksFetched < MAX_WORKBENCH_HTML_CHUNKS) {
          const next = await runChunk(assembledHtml.length)
          const nextChunk = next && typeof next.htmlChunk === 'string' ? next.htmlChunk : ''
          if (!nextChunk) break
          assembledHtml += nextChunk
          chunksFetched += 1
        }
        // Only attach htmlBody when completely assembled so we never store broken half-tags.
        if (assembledHtml.length >= htmlTotal) {
          first.htmlBody = assembledHtml
        }
      }

      return normalizeRemoteMessage(first, { isDetailFetch: true, skipNonInboxSpecial: false })
    } catch {
      return null
    }
  }

  async function fetchMessageDetail(remoteId: string): Promise<RemoteMessageRecord | null> {
    const payload = await invokeOperation('getMessage', { messageId: remoteId })
    if (!payload) return null
    if (isPlainObject(payload) && !looksLikeMessageObject(payload)) {
      const remoteFileInfo = isPlainObject(payload.remote_file_info)
        ? payload.remote_file_info
        : undefined
      const offloadedPath =
        typeof remoteFileInfo?.file_path === 'string'
          ? remoteFileInfo.file_path
          : typeof payload.file_path === 'string'
            ? payload.file_path
            : undefined
      if (offloadedPath) {
        const extracted = await extractOffloadedMessageViaWorkbench(offloadedPath)
        if (extracted) {
          return extracted
        }
      }

      if (isPlainObject(payload.data_preview)) {
        const previewObj = payload.data_preview
        const previewRecord = normalizeRemoteMessage(previewObj, {
          isDetailFetch: true,
          skipNonInboxSpecial: false
        })
        if (previewRecord) {
          // Offloaded data_preview truncates long strings (~200 chars), so truncated HTML often
          // contains only unclosed <head><style> boilerplate. Drop broken htmlBody and prefer
          // server-extracted snippet/bodyPreview unless an explicit plain-text body is present.
          const bodyObj = isPlainObject(previewObj.body) ? previewObj.body : undefined
          const hasExplicitPlainText =
            (bodyObj !== undefined &&
              typeof bodyObj.content === 'string' &&
              bodyObj.content.trim().length > 0 &&
              String(bodyObj.contentType ?? 'text').toLowerCase() !== 'html') ||
            (typeof previewObj.body === 'string' &&
              previewObj.body.trim().length > 0 &&
              !looksLikeHtmlContent(previewObj.body)) ||
            [
              previewObj.messageText,
              previewObj.textBody,
              previewObj.text_body,
              previewObj.plainText,
              previewObj.text,
              previewObj.content
            ].some((v) => typeof v === 'string' && v.trim().length > 0 && !looksLikeHtmlContent(v))
          const hadHtmlOnly = previewRecord.htmlBody !== undefined && !hasExplicitPlainText
          delete previewRecord.htmlBody
          if ((hadHtmlOnly || !previewRecord.textBody?.trim()) && previewRecord.snippet) {
            previewRecord.textBody = previewRecord.snippet
          }
          return previewRecord
        }
      }
    }
    return normalizeRemoteMessage(payload, { isDetailFetch: true, skipNonInboxSpecial: false })
  }

  return {
    providerKey,

    async probe(): Promise<EmailProbeResult> {
      let detectedPreset: McpEmailPresetId | null =
        presetSetting !== 'auto' ? presetSetting : null
      let toolsFound: string[] = []
      let supportsRouting = false
      let discoveredToolkits: DiscoveredToolkitInfo[] | undefined
      let toolkit: string | null = requestedToolkit ?? null
      let matchedTools: Record<string, string | null> = {}

      try {
        const session = await discover(true, (info) => {
          detectedPreset = info.preset
          toolsFound = info.toolsFound
          if (info.supportsRouting !== undefined) supportsRouting = info.supportsRouting
          if (info.discoveredToolkits) discoveredToolkits = info.discoveredToolkits
          if (info.toolkit !== undefined) toolkit = info.toolkit
          if (info.matchedTools) matchedTools = info.matchedTools
        })

        const matchedRecord = toMatchedToolsRecord(session.matchedTools)
        const discoveredNames = session.tools.map((t) => t.name)
        const suggestedPreset = detectEmailMcpPreset(session.tools)

        const makeProbeFailure = (error: string): EmailProbeResult => ({
          ok: false,
          serverName,
          detectedPreset: session.preset,
          toolkit: session.toolkit,
          profileEmail: null,
          profileName: null,
          toolCount: session.tools.length,
          toolsFound: discoveredNames,
          matchedTools: matchedRecord,
          ...(session.discoveredToolkits.length > 0
            ? { discoveredToolkits: session.discoveredToolkits }
            : {}),
          supportsConnectedAccountRouting: session.metaRouting.supported,
          error
        })

        if (session.preset === 'composio-tool-router' && !session.matchedTools.metaExecuteTool) {
          const hint =
            suggestedPreset && suggestedPreset !== session.preset
              ? ` This server looks like "${suggestedPreset}" — switch Preset to "Auto-detect" or "${suggestedPreset}".`
              : ''
          return makeProbeFailure(
            `Composio Tool Router execution tool not found on "${serverName}".${hint}`
          )
        }

        if (
          (session.preset === 'composio-gmail' || session.preset === 'composio-outlook') &&
          !session.matchedTools.listMessages
        ) {
          const label = session.preset === 'composio-outlook' ? 'Outlook' : 'Gmail'
          const hint =
            suggestedPreset && suggestedPreset !== session.preset
              ? ` This server looks like "${suggestedPreset}" — switch Preset to "Auto-detect" or "${suggestedPreset}".`
              : ''
          return makeProbeFailure(`No direct ${label} tools found on "${serverName}".${hint}`)
        }

        if (
          session.preset === 'composio-tool-router' &&
          !session.matchedTools.listMessages &&
          !session.discoveredToolkits.some((tk) => Boolean(tk.matchedTools.listMessages))
        ) {
          const targetLabel = session.toolkit ? ` for toolkit "${session.toolkit}"` : ''
          return makeProbeFailure(
            `No email listing tool (listMessages) was discovered on "${serverName}"${targetLabel}.`
          )
        }

        if (session.preset === 'custom') {
          const configuredNames = [
            session.matchedTools.getProfile,
            session.matchedTools.listMessages,
            session.matchedTools.searchMessages,
            session.matchedTools.getMessage,
            session.matchedTools.sendEmail,
            session.matchedTools.replyEmail,
            session.matchedTools.modifyMessage,
            session.matchedTools.moveMessage,
            session.matchedTools.trashMessage
          ].filter((name): name is string => Boolean(name))
          const matchedAnyCustom = configuredNames.some((name) => session.toolMap.has(name))
          if (!matchedAnyCustom) {
            return makeProbeFailure(
              configuredNames.length === 0
                ? 'No custom MCP tool names configured. Fill in at least one tool under Custom MCP tool mapping.'
                : `None of the configured custom MCP tools were found on "${serverName}".`
            )
          }
        }

        let profile: RemoteProfileInfo | null = null
        if (session.matchedTools.getProfile) {
          try {
            profile = parseProfile(await invokeOperation('getProfile', {}))
          } catch (err) {
            if (err instanceof EmailSyncAuthRequiredError) throw err
            // Profile lookup is best-effort during probe when discovery succeeded.
          }
        }

        return {
          ok: true,
          serverName,
          detectedPreset: session.preset,
          toolkit: session.toolkit,
          profileEmail: profile?.email ?? null,
          profileName: profile?.name ?? null,
          toolCount: session.tools.length,
          toolsFound: discoveredNames,
          matchedTools: matchedRecord,
          ...(session.discoveredToolkits.length > 0
            ? { discoveredToolkits: session.discoveredToolkits }
            : {}),
          supportsConnectedAccountRouting: session.metaRouting.supported
        }
      } catch (err) {
        if (err instanceof EmailSyncAuthRequiredError) {
          return {
            ok: false,
            serverName,
            detectedPreset,
            toolkit,
            profileEmail: null,
            profileName: null,
            toolCount: toolsFound.length,
            toolsFound,
            matchedTools,
            ...(discoveredToolkits && discoveredToolkits.length > 0
              ? { discoveredToolkits }
              : {}),
            supportsConnectedAccountRouting: supportsRouting,
            needsAuth: true,
            authLayer: err.layer,
            ...(err.connectUrl ? { connectUrl: err.connectUrl } : {}),
            error: err.message
          }
        }
        return {
          ok: false,
          serverName,
          detectedPreset,
          toolkit,
          profileEmail: null,
          profileName: null,
          toolCount: toolsFound.length,
          toolsFound,
          matchedTools,
          ...(discoveredToolkits && discoveredToolkits.length > 0
            ? { discoveredToolkits }
            : {}),
          supportsConnectedAccountRouting: supportsRouting,
          error: err instanceof Error ? err.message : String(err)
        }
      }
    },

    async getProfile(): Promise<RemoteProfileInfo | null> {
      const session = await discover(false)
      if (!session.matchedTools.getProfile) return null
      const payload = await invokeOperation('getProfile', {})
      return parseProfile(payload)
    },

    async pullMessages(params?: EmailPullMessagesParams): Promise<EmailPullMessagesResult> {
      const session = await discover(false)
      const maxMessages = params?.maxMessages ?? DEFAULT_MAX_MESSAGES
      const includeTrash = params?.includeTrash === true
      const shouldHydrateBodies =
        params?.hydrateBodies !== false && Boolean(session.matchedTools.getMessage)

      const isGmail = session.preset === 'composio-gmail' || session.toolkit === 'gmail'
      const isOutlook = isOutlookSession(session)
      const lookbackDays =
        typeof params?.lookbackDays === 'number' &&
        Number.isFinite(params.lookbackDays) &&
        params.lookbackDays > 0
          ? params.lookbackDays
          : undefined
      const cutoffDate =
        lookbackDays !== undefined ? new Date(Date.now() - lookbackDays * 86_400_000) : undefined

      let listQuery = params?.query?.trim() || undefined
      let listFilter: string | undefined
      let includeSpamTrash: boolean | undefined

      if (isGmail) {
        const parts: string[] = []
        if (listQuery) parts.push(listQuery)
        if (cutoffDate && (!listQuery || !/\bafter:/i.test(listQuery))) {
          parts.push(`after:${formatGmailAfterDate(cutoffDate)}`)
        }
        if (!includeTrash && (!listQuery || !/\bin:(?:trash|anywhere)/i.test(listQuery))) {
          parts.push('-in:trash -in:spam')
        }
        if (parts.length > 0) {
          listQuery = parts.join(' ')
        }
        if (!includeTrash) {
          includeSpamTrash = false
        }
      } else if (isOutlook && cutoffDate) {
        listFilter = `receivedDateTime ge ${cutoffDate.toISOString()}`
      }

      const listKeys = ['messages', 'emails', 'items', 'value', 'data', 'results'] as const
      const canHydrateIndividually = Boolean(session.matchedTools.getMessage)
      const listToolName = session.matchedTools.listMessages
      const listDesc = listToolName
        ? session.preset === 'composio-tool-router'
          ? session.innerToolMap.get(listToolName)
          : session.toolMap.get(listToolName)
        : undefined
      const listSchemaProps = isPlainObject(listDesc?.inputSchema?.properties)
        ? listDesc.inputSchema.properties
        : {}
      const supportsIdsOnly =
        canHydrateIndividually &&
        (Object.prototype.hasOwnProperty.call(listSchemaProps, 'ids_only') ||
          Object.prototype.hasOwnProperty.call(listSchemaProps, 'idsOnly'))

      const records: RemoteMessageRecord[] = []
      let pageToken = params?.cursor
      let nextCursor: string | undefined
      const seenTokens = new Set<string>()
      let effectivePageCap = maxMessages

      for (let page = 0; page < MAX_PAGINATION_PAGES; page++) {
        const remaining = Math.max(1, maxMessages - records.length)
        let requestSize = Math.min(remaining, effectivePageCap)
        let useIdsOnly = false

        let payload = await invokeOperation('listMessages', {
          ...(listQuery ? { query: listQuery } : {}),
          ...(listFilter ? { filter: listFilter } : {}),
          ...(includeSpamTrash !== undefined ? { includeSpamTrash } : {}),
          ...(canHydrateIndividually ? { includePayload: false, verbose: false } : {}),
          ...(pageToken ? { pageToken } : {}),
          maxResults: requestSize
        })

        // If Composio Tool Router offloaded a large list response to a remote workbench file
        // instead of returning inline messages, retry with smaller metadata-bearing pages first
        // (without ids_only) so sender, subject, timestamp, and labels stay intact. Only fall back
        // to ids_only as a last resort if smaller metadata pages still offload.
        if (isOffloadedPayload(payload, listKeys)) {
          const retryPlans: Array<{ size: number; idsOnly: boolean }> = []
          for (const candidateSize of [15, 5]) {
            const size = Math.min(requestSize, candidateSize)
            if (
              size > 0 &&
              size < requestSize &&
              !retryPlans.some((p) => !p.idsOnly && p.size === size)
            ) {
              retryPlans.push({ size, idsOnly: false })
            }
          }
          if (supportsIdsOnly) {
            for (const candidateSize of [15, 5]) {
              const size = Math.min(requestSize, candidateSize)
              if (size > 0 && !retryPlans.some((p) => p.idsOnly && p.size === size)) {
                retryPlans.push({ size, idsOnly: true })
              }
            }
          }

          for (const plan of retryPlans) {
            requestSize = plan.size
            useIdsOnly = plan.idsOnly
            payload = await invokeOperation('listMessages', {
              ...(listQuery ? { query: listQuery } : {}),
              ...(listFilter ? { filter: listFilter } : {}),
              ...(includeSpamTrash !== undefined ? { includeSpamTrash } : {}),
              ...(canHydrateIndividually ? { includePayload: false, verbose: false } : {}),
              ...(useIdsOnly ? { idsOnly: true } : {}),
              ...(pageToken ? { pageToken } : {}),
              maxResults: requestSize
            })
            if (!isOffloadedPayload(payload, listKeys)) {
              effectivePageCap = Math.min(effectivePageCap, plan.size)
              break
            }
          }
          if (isOffloadedPayload(payload, listKeys)) {
            throw new Error(
              `MCP server "${serverName}" offloaded the listMessages response because it was too large for inline delivery. Try lowering "Max messages per account" in Settings -> Email.`
            )
          }
        }

        const items = extractList(payload, listKeys)
        for (const item of items) {
          const normalized = normalizeRemoteMessage(item, {
            isDetailFetch: false,
            skipNonInboxSpecial: true
          })
          if (!normalized) continue
          if (!includeTrash && normalized.folder === 'trash') continue
          records.push(normalized)
          if (records.length >= maxMessages) break
        }

        if (records.length >= maxMessages) break

        const nextToken = extractPaginationToken(payload, [
          'nextPageToken',
          'next_page_token',
          'nextCursor',
          'next_cursor'
        ])
        if (!nextToken || seenTokens.has(nextToken)) {
          nextCursor = undefined
          break
        }
        seenTokens.add(nextToken)
        pageToken = nextToken
        nextCursor = nextToken
      }

      if (shouldHydrateBodies) {
        for (let i = 0; i < records.length; i++) {
          const stub = records[i]
          const hasBody = stub.textBody !== undefined || stub.htmlBody !== undefined
          const explicit = getRemoteExplicitFields(stub)
          const isMetadataIncomplete =
            explicit !== undefined &&
            !explicit.has('from') &&
            !explicit.has('subject') &&
            !explicit.has('date')
          if (hasBody && !isMetadataIncomplete) continue
          if (!isMetadataIncomplete && params?.shouldHydrate && !params.shouldHydrate(stub)) continue
          const detail = await fetchMessageDetail(stub.remoteId)
          if (detail) {
            records[i] = mergeRemoteMessage(stub, detail)
          }
        }
      }

      return {
        messages: records,
        ...(nextCursor ? { nextCursor } : {})
      }
    },

    async searchMessages(query: string, limit = 25): Promise<RemoteMessageRecord[]> {
      const session = await discover(false)
      const op: EmailOperationKey = session.matchedTools.searchMessages
        ? 'searchMessages'
        : 'listMessages'
      const listKeys = ['messages', 'emails', 'items', 'value', 'data', 'results'] as const
      const canHydrateIndividually = Boolean(session.matchedTools.getMessage)
      let payload = await invokeOperation(op, {
        query,
        ...(canHydrateIndividually ? { includePayload: false, verbose: false } : {}),
        maxResults: limit
      })
      if (isOffloadedPayload(payload, listKeys)) {
        const fallbackSizes = [Math.min(limit, 15), Math.min(limit, 5)].filter(
          (size, idx, arr) => size > 0 && size < limit && arr.indexOf(size) === idx
        )
        for (const smallerSize of fallbackSizes) {
          payload = await invokeOperation(op, {
            query,
            ...(canHydrateIndividually ? { includePayload: false, verbose: false } : {}),
            maxResults: smallerSize
          })
          if (!isOffloadedPayload(payload, listKeys)) {
            break
          }
        }
      }
      const items = extractList(payload, listKeys)
      const records: RemoteMessageRecord[] = []
      for (const item of items) {
        const normalized = normalizeRemoteMessage(item, {
          isDetailFetch: false,
          skipNonInboxSpecial: true
        })
        if (!normalized) continue
        records.push(normalized)
        if (records.length >= limit) break
      }
      return records
    },

    async getMessage(remoteId: string): Promise<RemoteMessageRecord | null> {
      await discover(false)
      return fetchMessageDetail(remoteId)
    },

    async sendEmail(payload: SendEmailPayload): Promise<SendEmailResult> {
      const session = await discover(false)
      const replyToolName = session.matchedTools.replyEmail
      let isReply = false
      if (replyToolName && (payload.remoteThreadId || payload.replyToMessageId)) {
        const replyDesc =
          session.preset === 'composio-tool-router'
            ? session.innerToolMap.get(replyToolName)
            : session.toolMap.get(replyToolName)
        const replyProps = isPlainObject(replyDesc?.inputSchema?.properties)
          ? replyDesc.inputSchema.properties
          : {}
        const hasProps = Object.keys(replyProps).length > 0
        if (!hasProps) {
          isReply = true
        } else {
          const acceptsThread = ['thread_id', 'threadId', 'conversation_id', 'conversationId'].some(
            (k) => Object.prototype.hasOwnProperty.call(replyProps, k)
          )
          const acceptsMessage = ['message_id', 'messageId', 'id', 'mail_id', 'mailId'].some((k) =>
            Object.prototype.hasOwnProperty.call(replyProps, k)
          )
          isReply = Boolean(
            (acceptsThread && payload.remoteThreadId) ||
              (acceptsMessage && payload.replyToMessageId)
          )
        }
      }
      const op: EmailOperationKey = isReply ? 'replyEmail' : 'sendEmail'
      const response = await invokeOperation(op, {
        to: payload.to,
        cc: payload.cc,
        bcc: payload.bcc,
        subject: payload.subject,
        body: payload.body,
        threadId: payload.remoteThreadId ?? payload.threadId,
        messageId: payload.replyToMessageId,
        inReplyTo: payload.inReplyTo,
        references: payload.references
      })
      return extractSendResult(response)
    },

    async modifyMessage(remoteId: string, patch: ModifyMessagePayload): Promise<void> {
      const session = await discover(false)

      if (patch.folder === 'trash') {
        await this.trashMessage(remoteId)
        const remainingPatch: ModifyMessagePayload = { ...patch, folder: undefined }
        if (
          remainingPatch.isRead === undefined &&
          remainingPatch.isStarred === undefined &&
          !remainingPatch.addLabels?.length &&
          !remainingPatch.removeLabels?.length
        ) {
          return
        }
        return this.modifyMessage(remoteId, remainingPatch)
      }

      if (patch.folder && isOutlookSession(session) && session.matchedTools.moveMessage) {
        await invokeOperation('moveMessage', {
          messageId: remoteId,
          destinationId: folderToOutlookDestination(patch.folder)
        })
      } else if (patch.folder && !isOutlookSession(session) && session.preset !== 'composio-gmail' && session.matchedTools.moveMessage) {
        await invokeOperation('moveMessage', {
          messageId: remoteId,
          destinationId: patch.folder
        })
      }

      const addLabelIds = [...(patch.addLabels ?? [])]
      const removeLabelIds = [...(patch.removeLabels ?? [])]

      if (session.preset === 'composio-gmail' || session.toolkit === 'gmail') {
        if (patch.isRead === true) removeLabelIds.push('UNREAD')
        if (patch.isRead === false) addLabelIds.push('UNREAD')
        if (patch.isStarred === true) addLabelIds.push('STARRED')
        if (patch.isStarred === false) removeLabelIds.push('STARRED')
        if (patch.folder === 'archive') removeLabelIds.push('INBOX')
        if (patch.folder === 'inbox') addLabelIds.push('INBOX')
      }

      const hasModifyFields =
        addLabelIds.length > 0 ||
        removeLabelIds.length > 0 ||
        patch.isRead !== undefined ||
        patch.isStarred !== undefined

      if (hasModifyFields && session.matchedTools.modifyMessage) {
        const modToolName = session.matchedTools.modifyMessage
        const modDesc =
          session.preset === 'composio-tool-router'
            ? session.innerToolMap.get(modToolName)
            : session.toolMap.get(modToolName)
        const modProps = isPlainObject(modDesc?.inputSchema?.properties)
          ? modDesc.inputSchema.properties
          : {}
        const modHasProps = Object.keys(modProps).length > 0
        const acceptsMsg =
          !modHasProps ||
          [
            'message_id',
            'messageId',
            'id',
            'mail_id',
            'mailId',
            'ids',
            'message_ids',
            'messageIds'
          ].some((k) => Object.prototype.hasOwnProperty.call(modProps, k))
        const acceptsThread =
          modHasProps &&
          ['thread_id', 'threadId'].some((k) => Object.prototype.hasOwnProperty.call(modProps, k))
        if (!acceptsMsg && acceptsThread && !patch.remoteThreadId) {
          throw new Error(
            `Tool "${modToolName}" requires a remoteThreadId, which is missing for message "${remoteId}".`
          )
        }
        await invokeOperation('modifyMessage', {
          messageId: remoteId,
          ...(patch.remoteThreadId ? { threadId: patch.remoteThreadId } : {}),
          ...(addLabelIds.length > 0 ? { addLabelIds } : {}),
          ...(removeLabelIds.length > 0 ? { removeLabelIds } : {}),
          ...(patch.isRead !== undefined ? { isRead: patch.isRead } : {}),
          ...(patch.isStarred !== undefined ? { isStarred: patch.isStarred } : {})
        })
      } else if (hasModifyFields) {
        throw new Error(
          `MCP server "${serverName}" (${session.preset}) has no tool configured for "modifyMessage".`
        )
      }
    },

    async trashMessage(remoteId: string): Promise<void> {
      const session = await discover(false)
      const trashTool = session.matchedTools.trashMessage
      if (!trashTool) {
        throw new Error(
          `MCP server "${serverName}" (${session.preset}) has no soft-trash tool configured (hard-delete tools are never auto-selected).`
        )
      }
      const isOutlook = isOutlookSession(session)
      await invokeOperation('trashMessage', {
        messageId: remoteId,
        destinationId: isOutlook ? 'deleteditems' : 'trash'
      })
    }
  }
}
