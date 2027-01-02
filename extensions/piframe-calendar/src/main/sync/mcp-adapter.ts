/**
 * MCP-backed `CalendarSyncAdapter` supporting:
 *   - `composio-google-calendar` (direct `GOOGLECALENDAR_*` MCP tools)
 *   - `composio-tool-router` (`COMPOSIO_SEARCH_TOOLS` + `COMPOSIO_MULTI_EXECUTE_TOOL`)
 *   - `custom` (user-mapped MCP tool names with schema-driven argument binding)
 *
 * Pure TypeScript using `../../shared/*` only (zero runtime dependencies).
 */

import { addDaysDateOnly, isValidDateOnly } from '../../shared/dates'
import type {
  CalendarAttendee,
  CalendarEvent,
  CalendarEventStatus,
  CalendarRecurrence,
  CustomMcpToolMapping,
  ExtensionBackendMcpApi,
  ExtensionMcpToolCallResult,
  ExtensionMcpToolDescriptor,
  McpCalendarPresetId,
  McpCalendarPresetSetting,
  RemoteCalendarInfo,
  RemoteEventRecord
} from '../../shared/types'
import {
  DEFAULT_META_EXECUTE_TOOL,
  DEFAULT_META_MANAGE_CONNECTIONS_TOOL,
  DEFAULT_META_SEARCH_TOOL,
  buildSchemaMappedArgs,
  detectMcpPreset,
  resolvePresetTools,
  type CalendarActionValues,
  type CalendarOperationKey,
  type ResolvedPresetTools
} from './presets'
import {
  CalendarSyncAuthRequiredError,
  type CalendarPullChangesParams,
  type CalendarPullChangesResult,
  type CalendarSyncAdapter,
  type CalendarSyncProbeResult
} from './types'

const MAX_PAGINATION_PAGES = 20
const MAX_UNWRAP_DEPTH = 4
const COMPOSIO_SEARCH_QUERY =
  'list google calendars, list google calendar events, create update delete google calendar event'

const TOOLKIT_AUTH_TEXT_RE =
  /connection_required|COMPOSIO_MANAGE_CONNECTIONS|no active connection|active connection.*required|toolkit.*not.*connected|not\s+connected.*googlecalendar|(?:please\s+|must\s+|need\s+to\s+)connect\s+(?:your\s+)?google\s*calendar|google\s*calendar\s+(?:is\s+)?(?:not\s+connected|disconnected|requires\s+(?:auth|connection|re-?authentication))/i

const SYNC_TOKEN_EXPIRED_RE =
  /\b410\b.*sync|sync\s*token.*(no longer valid|expired|invalid)|full\s*sync\s*required|fullSyncRequired/i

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

export interface CreateMcpCalendarSyncAdapterOptions {
  mcp: ExtensionBackendMcpApi
  serverName: string
  preset: McpCalendarPresetSetting
  customTools?: CustomMcpToolMapping | null
  timeoutMs?: number
}

interface DiscoveredSession {
  preset: McpCalendarPresetId
  tools: ExtensionMcpToolDescriptor[]
  toolMap: Map<string, ExtensionMcpToolDescriptor>
  innerToolMap: Map<string, ExtensionMcpToolDescriptor>
  sessionId: string | null
  matchedTools: ResolvedPresetTools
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
  for (const key of CONNECT_URL_KEYS) {
    const candidate = value[key]
    if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate.trim())) {
      return candidate.trim()
    }
  }
  for (const nestedKey of ['data', 'response', 'response_data', 'result', 'error', 'details']) {
    if (nestedKey in value) {
      const found = hasExplicitConnectUrl(value[nestedKey], depth + 1)
      if (found) return found
    }
  }
  return undefined
}

function findConnectUrl(value: unknown, depth = 0): string | undefined {
  if (depth > 6 || value === null || value === undefined) return undefined
  if (typeof value === 'string') {
    const match = URL_IN_TEXT_RE.exec(value)
    if (match && /composio|connect|oauth|auth/i.test(value)) {
      return cleanExtractedUrl(match[0])
    }
    return undefined
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findConnectUrl(item, depth + 1)
      if (found) return found
    }
    return undefined
  }
  if (!isPlainObject(value)) return undefined
  for (const key of CONNECT_URL_KEYS) {
    const candidate = value[key]
    if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate.trim())) {
      return candidate.trim()
    }
  }
  for (const nestedKey of [
    'data',
    'response',
    'response_data',
    'result',
    'results',
    'connections',
    'googlecalendar',
    'error',
    'details'
  ]) {
    if (nestedKey in value) {
      const found = findConnectUrl(value[nestedKey], depth + 1)
      if (found) return found
    }
  }
  return undefined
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
      !Array.isArray(nested.items) &&
      !Array.isArray(nested.events) &&
      !Array.isArray(nested.results)
    ) {
      const inner = extractErrorTextFromObject(nested, depth + 1)
      if (inner) return inner
    }
  }
  return null
}

function isSyncTokenExpiredError(value: unknown, depth = 0): boolean {
  if (depth > 5 || value === null || value === undefined) return false
  if (typeof value === 'string') {
    return SYNC_TOKEN_EXPIRED_RE.test(value)
  }
  if (value instanceof Error) {
    return SYNC_TOKEN_EXPIRED_RE.test(value.message)
  }
  if (!isPlainObject(value)) return false
  for (const key of ['status', 'code', 'statusCode', 'status_code', 'httpStatus']) {
    if (value[key] === 410 || value[key] === '410') return true
  }
  const errText = extractErrorTextFromObject(value)
  if (errText && SYNC_TOKEN_EXPIRED_RE.test(errText)) return true
  if (typeof value.status === 'string' && SYNC_TOKEN_EXPIRED_RE.test(value.status)) return true
  for (const nestedKey of ['error', 'data', 'response_data', 'result', 'response']) {
    const nested = value[nestedKey]
    if (!isPlainObject(nested)) continue
    if (Array.isArray(nested.items) || Array.isArray(nested.events)) continue
    if (isSyncTokenExpiredError(nested, depth + 1)) return true
  }
  return false
}

function isSessionExpiredMessage(message: string): boolean {
  return SESSION_EXPIRED_RE.test(message)
}

function checkToolkitConnectionStatuses(
  payload: unknown
): CalendarSyncAuthRequiredError | 'active' | null {
  if (!isPlainObject(payload)) return null
  const containers: Record<string, unknown>[] = [payload]
  if (isPlainObject(payload.data)) containers.push(payload.data)
  if (isPlainObject(payload.response_data)) containers.push(payload.response_data)
  if (isPlainObject(payload.result)) containers.push(payload.result)

  let confirmedActive = false

  for (const container of containers) {
    const statuses = container.toolkit_connection_statuses
    if (!Array.isArray(statuses)) continue
    for (const entry of statuses) {
      if (!isPlainObject(entry)) continue
      const toolkit = String(entry.toolkit ?? entry.slug ?? entry.name ?? '').toLowerCase()
      if (toolkit && !toolkit.includes('googlecalendar') && !toolkit.includes('calendar')) {
        continue
      }
      const statusText = String(entry.status ?? '').toLowerCase()
      const inactive =
        entry.has_active_connection === false ||
        entry.active === false ||
        entry.connected === false ||
        statusText === 'not_connected' ||
        statusText === 'connection_required' ||
        statusText === 'expired' ||
        statusText === 'inactive'
      if (inactive) {
        const connectUrl = findConnectUrl(entry) ?? findConnectUrl(container)
        return new CalendarSyncAuthRequiredError(
          'Connect Google Calendar in Composio to resume sync.',
          { layer: 'toolkit', connectUrl }
        )
      }
      const active =
        entry.has_active_connection === true ||
        entry.active === true ||
        entry.connected === true ||
        statusText === 'active' ||
        statusText === 'connected'
      if (active) {
        confirmedActive = true
      }
    }
  }
  return confirmedActive ? 'active' : null
}

/**
 * Inspects MCP envelope metadata (never calendar event `items[]` contents!) for
 * two-layer toolkit auth errors such as Composio returning HTTP 200 with
 * `connection_required` / `COMPOSIO_MANAGE_CONNECTIONS` / `connect_url`.
 */
function detectToolkitAuthError(
  payload: unknown,
  isErrorEnvelope = false,
  confirmedActive = false
): CalendarSyncAuthRequiredError | null {
  const statusCheck = checkToolkitConnectionStatuses(payload)
  if (statusCheck instanceof CalendarSyncAuthRequiredError) return statusCheck
  const isActive = confirmedActive || statusCheck === 'active'

  if (typeof payload === 'string') {
    if (isErrorEnvelope && !isActive && TOOLKIT_AUTH_TEXT_RE.test(payload)) {
      return new CalendarSyncAuthRequiredError(
        'Connect Google Calendar in Composio to resume sync.',
        { layer: 'toolkit', connectUrl: findConnectUrl(payload) }
      )
    }
    return null
  }

  if (!isPlainObject(payload)) return null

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
      return new CalendarSyncAuthRequiredError(
        'Connect Google Calendar in Composio to resume sync.',
        { layer: 'toolkit', connectUrl: findConnectUrl(payload) }
      )
    }
    if (isPlainObject(field)) {
      const nested = detectToolkitAuthError(field, failed, isActive)
      if (nested) {
        return new CalendarSyncAuthRequiredError(nested.message, {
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
    return new CalendarSyncAuthRequiredError(
      'Connect Google Calendar in Composio to resume sync.',
      { layer: 'toolkit', connectUrl: explicitConnectUrl ?? findConnectUrl(payload) }
    )
  }

  for (const wrapperKey of ['data', 'response_data', 'response', 'result']) {
    const nested = payload[wrapperKey]
    if (isPlainObject(nested)) {
      // Do not inspect event payload objects or lists that already carry `items`.
      if (Array.isArray(nested.items) || Array.isArray(nested.events)) continue
      const inner = detectToolkitAuthError(nested, failed, isActive)
      if (inner) {
        return new CalendarSyncAuthRequiredError(inner.message, {
          layer: 'toolkit',
          connectUrl: inner.connectUrl ?? findConnectUrl(payload)
        })
      }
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
        // Fall through to try next text block or raw text.
      }
    }
  }

  return textBlocks.join('\n').trim()
}

function looksLikeConcretePayload(obj: Record<string, unknown>): boolean {
  if (Array.isArray(obj.items) || Array.isArray(obj.calendars) || Array.isArray(obj.events)) {
    return true
  }
  if ('nextPageToken' in obj || 'next_page_token' in obj || 'nextSyncToken' in obj || 'next_sync_token' in obj) {
    return true
  }
  if (
    (typeof obj.id === 'string' || typeof obj.eventId === 'string' || typeof obj.event_id === 'string') &&
    ('summary' in obj || 'title' in obj || 'start' in obj || 'status' in obj)
  ) {
    return true
  }
  return false
}

function unwrapPayload(raw: unknown): unknown {
  let current: unknown = raw
  for (let i = 0; i < MAX_UNWRAP_DEPTH; i++) {
    if (!isPlainObject(current)) return current
    if (looksLikeConcretePayload(current)) return current
    if ('data' in current && (isPlainObject(current.data) || Array.isArray(current.data))) {
      current = current.data
      continue
    }
    if (
      'response_data' in current &&
      (isPlainObject(current.response_data) || Array.isArray(current.response_data))
    ) {
      current = current.response_data
      continue
    }
    if ('result' in current && (isPlainObject(current.result) || Array.isArray(current.result))) {
      current = current.result
      continue
    }
    if ('event' in current && isPlainObject(current.event) && looksLikeConcretePayload(current.event)) {
      current = current.event
      continue
    }
    return current
  }
  return current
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
    if (isPlainObject(candidate.session) && typeof candidate.session.id === 'string' && candidate.session.id.trim()) {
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
  const inputSchema = isPlainObject(rawSchema)
    ? rawSchema
    : { type: 'object', properties: {} }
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
      }
    }
  }

  return map
}

function getTimeZoneOffsetMinutesForWallClock(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string
): number | null {
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    })
    const wallMsForUtc = (utcMs: number): number => {
      const parts = dtf.formatToParts(new Date(utcMs))
      const num = (type: string): number =>
        Number(parts.find((p) => p.type === type)?.value ?? '0')
      const h = num('hour') === 24 ? 0 : num('hour')
      return Date.UTC(num('year'), num('month') - 1, num('day'), h, num('minute'), num('second'))
    }
    const approxUtcMs = Date.UTC(year, month - 1, day, hour, minute, second)
    const offset1 = wallMsForUtc(approxUtcMs) - approxUtcMs
    const candidateUtcMs = approxUtcMs - offset1
    const offset2 = wallMsForUtc(candidateUtcMs) - candidateUtcMs
    return Math.round(offset2 / 60_000)
  } catch {
    return null
  }
}

function formatOffsetMinutes(offsetMin: number): string {
  const sign = offsetMin < 0 ? '-' : '+'
  const abs = Math.abs(offsetMin)
  const hh = String(Math.floor(abs / 60)).padStart(2, '0')
  const mm = String(abs % 60).padStart(2, '0')
  return `${sign}${hh}:${mm}`
}

function extractRfc5545Tzid(paramSegment: string): string | undefined {
  const match = /(?:^|;)TZID=([^;:]+)/i.exec(paramSegment)
  if (!match) return undefined
  const tzid = match[1].trim().replace(/^"(.*)"$/, '$1').trim()
  return tzid || undefined
}

function normalizeRfc5545DateValue(raw: string, tzid?: string): string {
  const trimmed = raw.trim()
  const dateMatch = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed)
  if (dateMatch) {
    return `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`
  }
  const dtMatch = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(trimmed)
  if (dtMatch) {
    const base = `${dtMatch[1]}-${dtMatch[2]}-${dtMatch[3]}T${dtMatch[4]}:${dtMatch[5]}:${dtMatch[6]}`
    if (dtMatch[7]) return `${base}Z`
    if (tzid) {
      if (/^(?:utc|etc\/utc|gmt|z)$/i.test(tzid)) return `${base}Z`
      const offsetMin = getTimeZoneOffsetMinutesForWallClock(
        Number(dtMatch[1]),
        Number(dtMatch[2]),
        Number(dtMatch[3]),
        Number(dtMatch[4]),
        Number(dtMatch[5]),
        Number(dtMatch[6]),
        tzid
      )
      if (offsetMin !== null) {
        return `${base}${formatOffsetMinutes(offsetMin)}`
      }
    }
    return base
  }
  return trimmed
}

function parseRecurrence(raw: unknown): CalendarRecurrence | undefined {
  if (!raw) return undefined
  if (isPlainObject(raw) && typeof raw.rrule === 'string' && raw.rrule.trim()) {
    return {
      rrule: raw.rrule.trim().replace(/^RRULE:/i, ''),
      ...(Array.isArray(raw.exdates)
        ? { exdates: raw.exdates.filter((d): d is string => typeof d === 'string') }
        : {}),
      ...(Array.isArray(raw.rdates)
        ? { rdates: raw.rdates.filter((d): d is string => typeof d === 'string') }
        : {}),
      ...(typeof raw.timezone === 'string' ? { timezone: raw.timezone } : {})
    }
  }

  const lines = Array.isArray(raw)
    ? raw.filter((line): line is string => typeof line === 'string')
    : typeof raw === 'string'
      ? [raw]
      : []

  if (lines.length === 0) return undefined

  let rrule: string | undefined
  let parsedTimezone: string | undefined
  const exdates: string[] = []
  const rdates: string[] = []

  for (const line of lines) {
    const trimmed = line.trim()
    if (/^RRULE:/i.test(trimmed)) {
      rrule = trimmed.slice(6).trim()
    } else if (/^EXDATE[:;]/i.test(trimmed)) {
      const colonIdx = trimmed.indexOf(':')
      if (colonIdx !== -1) {
        const tzid = extractRfc5545Tzid(trimmed.slice(6, colonIdx))
        if (tzid && !parsedTimezone) parsedTimezone = tzid
        for (const part of trimmed.slice(colonIdx + 1).split(',')) {
          if (part.trim()) exdates.push(normalizeRfc5545DateValue(part, tzid))
        }
      }
    } else if (/^RDATE[:;]/i.test(trimmed)) {
      const colonIdx = trimmed.indexOf(':')
      if (colonIdx !== -1) {
        const tzid = extractRfc5545Tzid(trimmed.slice(5, colonIdx))
        if (tzid && !parsedTimezone) parsedTimezone = tzid
        for (const part of trimmed.slice(colonIdx + 1).split(',')) {
          if (part.trim()) rdates.push(normalizeRfc5545DateValue(part, tzid))
        }
      }
    } else if (!rrule && /^FREQ=/i.test(trimmed)) {
      rrule = trimmed
    }
  }

  if (!rrule) return undefined
  return {
    rrule,
    ...(exdates.length > 0 ? { exdates } : {}),
    ...(rdates.length > 0 ? { rdates } : {}),
    ...(parsedTimezone ? { timezone: parsedTimezone } : {})
  }
}

function parseAttendees(raw: unknown): CalendarAttendee[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const attendees: CalendarAttendee[] = []
  for (const entry of raw) {
    if (typeof entry === 'string' && entry.trim()) {
      attendees.push({ email: entry.trim() })
      continue
    }
    if (!isPlainObject(entry) || typeof entry.email !== 'string' || !entry.email.trim()) {
      continue
    }
    const name = entry.displayName ?? entry.display_name ?? entry.name
    const responseStatus = entry.responseStatus ?? entry.response_status
    attendees.push({
      email: entry.email.trim(),
      ...(typeof name === 'string' && name.trim() ? { name: name.trim() } : {}),
      ...(typeof responseStatus === 'string' ? { responseStatus } : {}),
      ...(typeof entry.organizer === 'boolean' ? { organizer: entry.organizer } : {}),
      ...(typeof entry.self === 'boolean' ? { self: entry.self } : {}),
      ...(typeof entry.optional === 'boolean' ? { optional: entry.optional } : {})
    })
  }
  return attendees.length > 0 ? attendees : undefined
}

function normalizeStatus(raw: unknown): CalendarEventStatus {
  if (raw === 'tentative' || raw === 'cancelled' || raw === 'confirmed') {
    return raw
  }
  return 'confirmed'
}

function extractDateBound(raw: unknown): {
  value?: string
  isDateOnly: boolean
  timezone?: string
} {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    return {
      value: trimmed || undefined,
      isDateOnly: isValidDateOnly(trimmed)
    }
  }
  if (isPlainObject(raw)) {
    const tz =
      typeof raw.timeZone === 'string'
        ? raw.timeZone
        : typeof raw.timezone === 'string'
          ? raw.timezone
          : undefined
    if (typeof raw.date === 'string' && raw.date.trim()) {
      return { value: raw.date.trim(), isDateOnly: true, timezone: tz }
    }
    if (typeof raw.dateTime === 'string' && raw.dateTime.trim()) {
      return { value: raw.dateTime.trim(), isDateOnly: false, timezone: tz }
    }
    if (typeof raw.date_time === 'string' && raw.date_time.trim()) {
      return { value: raw.date_time.trim(), isDateOnly: false, timezone: tz }
    }
  }
  return { isDateOnly: false }
}

function normalizeRemoteCalendar(raw: unknown): RemoteCalendarInfo | null {
  if (!isPlainObject(raw)) return null
  const idRaw = raw.id ?? raw.calendarId ?? raw.calendar_id
  if (typeof idRaw !== 'string' || !idRaw.trim()) return null
  const nameRaw = raw.summaryOverride ?? raw.summary ?? raw.name ?? raw.title ?? idRaw
  const colorRaw = raw.backgroundColor ?? raw.color
  const timezoneRaw = raw.timeZone ?? raw.timezone
  const accessRoleRaw = raw.accessRole ?? raw.access_role
  return {
    id: idRaw.trim(),
    name: typeof nameRaw === 'string' && nameRaw.trim() ? nameRaw.trim() : idRaw.trim(),
    ...(typeof colorRaw === 'string' && colorRaw.trim() ? { color: colorRaw.trim() } : {}),
    ...(typeof timezoneRaw === 'string' && timezoneRaw.trim()
      ? { timezone: timezoneRaw.trim() }
      : {}),
    ...(typeof raw.primary === 'boolean' ? { primary: raw.primary } : {}),
    ...(typeof accessRoleRaw === 'string' && accessRoleRaw.trim()
      ? { accessRole: accessRoleRaw.trim() }
      : {}),
    ...(typeof raw.description === 'string' ? { description: raw.description } : {})
  }
}

function normalizeRemoteEvent(
  raw: unknown,
  remoteCalendarId: string,
  fallback?: { event?: CalendarEvent; remoteId?: string }
): RemoteEventRecord | null {
  const obj = isPlainObject(raw) ? raw : {}
  const idRaw = obj.id ?? obj.eventId ?? obj.event_id ?? fallback?.remoteId
  if (typeof idRaw !== 'string' || !idRaw.trim()) return null

  const status = normalizeStatus(obj.status ?? fallback?.event?.status)
  const deleted = status === 'cancelled' || obj.deleted === true

  const startInfo = extractDateBound(
    obj.start ?? obj.start_datetime ?? obj.startDateTime ?? obj.start_date ?? obj.startDate
  )
  const endInfo = extractDateBound(
    obj.end ?? obj.end_datetime ?? obj.endDateTime ?? obj.end_date ?? obj.endDate
  )

  let allDay = fallback?.event?.allDay ?? false
  let start = fallback?.event?.start ?? ''
  let end = fallback?.event?.end ?? ''

  if (startInfo.value) {
    allDay = startInfo.isDateOnly || obj.allDay === true || obj.all_day === true
    start = startInfo.value
    if (endInfo.value) {
      end = endInfo.value
    } else if (allDay && isValidDateOnly(start)) {
      end = addDaysDateOnly(start, 1)
    } else {
      end = start
    }
  } else if (deleted) {
    allDay = false
    start = ''
    end = ''
  }

  const titleRaw = obj.summary ?? obj.title ?? fallback?.event?.title ?? ''
  const timezone =
    startInfo.timezone ??
    endInfo.timezone ??
    (typeof obj.timeZone === 'string'
      ? obj.timeZone
      : typeof obj.timezone === 'string'
        ? obj.timezone
        : fallback?.event?.timezone)
  const location =
    typeof obj.location === 'string' ? obj.location : fallback?.event?.location
  const description =
    typeof obj.description === 'string' ? obj.description : fallback?.event?.description
  const attendees = parseAttendees(obj.attendees) ?? fallback?.event?.attendees
  const recurrence = parseRecurrence(obj.recurrence) ?? fallback?.event?.recurrence
  const recurringEventIdRaw = obj.recurringEventId ?? obj.recurring_event_id
  const recurringEventId =
    typeof recurringEventIdRaw === 'string' && recurringEventIdRaw.trim()
      ? recurringEventIdRaw.trim()
      : fallback?.event?.remoteRecurringEventId
  const originalStartInfo = extractDateBound(obj.originalStartTime ?? obj.original_start_time)
  const originalStartTime = originalStartInfo.value ?? fallback?.event?.originalStartTime
  const iCalUidRaw = obj.iCalUID ?? obj.iCalUid ?? obj.ical_uid
  const etagRaw = obj.etag
  const htmlLinkRaw = obj.htmlLink ?? obj.html_link
  const updatedAtRaw = obj.updated ?? obj.updatedAt ?? obj.updated_at

  return {
    remoteId: idRaw.trim(),
    calendarId: remoteCalendarId,
    title: typeof titleRaw === 'string' ? titleRaw : '',
    start,
    end,
    allDay,
    ...(timezone ? { timezone } : {}),
    ...(location !== undefined ? { location } : {}),
    ...(description !== undefined ? { description } : {}),
    status,
    deleted,
    ...(attendees ? { attendees } : {}),
    ...(recurrence ? { recurrence } : {}),
    ...(recurringEventId ? { recurringEventId } : {}),
    ...(originalStartTime ? { originalStartTime } : {}),
    ...(typeof iCalUidRaw === 'string' && iCalUidRaw.trim() ? { iCalUid: iCalUidRaw.trim() } : {}),
    ...(typeof etagRaw === 'string' && etagRaw.trim() ? { etag: etagRaw.trim() } : {}),
    ...(typeof htmlLinkRaw === 'string' && htmlLinkRaw.trim()
      ? { htmlLink: htmlLinkRaw.trim() }
      : {}),
    ...(typeof updatedAtRaw === 'string' && updatedAtRaw.trim()
      ? { updatedAt: updatedAtRaw.trim() }
      : {})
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

function toMatchedToolsRecord(matched: ResolvedPresetTools): Record<string, string | null> {
  return {
    listCalendars: matched.listCalendars,
    listEvents: matched.listEvents,
    createEvent: matched.createEvent,
    updateEvent: matched.updateEvent,
    deleteEvent: matched.deleteEvent,
    ...(matched.metaSearchTool !== undefined ? { metaSearchTool: matched.metaSearchTool } : {}),
    ...(matched.metaExecuteTool !== undefined ? { metaExecuteTool: matched.metaExecuteTool } : {})
  }
}

class SyncTokenExpiredSignal extends Error {
  constructor() {
    super('Sync token is no longer valid')
    this.name = 'SyncTokenExpiredSignal'
  }
}

class SessionExpiredSignal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionExpiredSignal'
  }
}

export function createMcpCalendarSyncAdapter(
  options: CreateMcpCalendarSyncAdapterOptions
): CalendarSyncAdapter {
  const { mcp, serverName, preset: presetSetting, customTools, timeoutMs } = options
  const providerKey = `mcp:${serverName}`
  const callOptions = timeoutMs !== undefined ? { timeoutMs } : undefined

  let cached: DiscoveredSession | null = null

  function rethrowAuthError(err: unknown): never {
    if (err instanceof CalendarSyncAuthRequiredError) throw err
    if (isMcpTransportAuthError(err)) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : `MCP server "${serverName}" requires authorization.`
      throw new CalendarSyncAuthRequiredError(msg, { layer: 'mcp', cause: err })
    }
    throw err
  }

  async function tryFetchComposioConnectUrl(
    toolMap: Map<string, ExtensionMcpToolDescriptor>,
    sessionId: string | null
  ): Promise<string | undefined> {
    const manageDescriptor = toolMap.get(DEFAULT_META_MANAGE_CONNECTIONS_TOOL)
    if (!manageDescriptor) return undefined

    const schemaProps = isPlainObject(manageDescriptor.inputSchema?.properties)
      ? manageDescriptor.inputSchema.properties
      : {}
    const manageArgs: Record<string, unknown> =
      'toolkit' in schemaProps && !('toolkits' in schemaProps)
        ? {
            toolkit: 'googlecalendar',
            ...(sessionId ? { session_id: sessionId } : {})
          }
        : {
            toolkits: ['googlecalendar'],
            ...(sessionId ? { session_id: sessionId } : {})
          }

    try {
      const result = await mcp.callTool(
        serverName,
        DEFAULT_META_MANAGE_CONNECTIONS_TOOL,
        manageArgs,
        callOptions
      )
      const raw = extractRawPayload(result)
      return findConnectUrl(raw)
    } catch {
      return undefined
    }
  }

  async function runToolRouterSearch(
    toolMap: Map<string, ExtensionMcpToolDescriptor>
  ): Promise<{ sessionId: string | null; innerToolMap: Map<string, ExtensionMcpToolDescriptor> }> {
    const searchToolName = customTools?.metaSearchTool?.trim() || DEFAULT_META_SEARCH_TOOL
    const searchDescriptor = toolMap.get(searchToolName)
    if (!searchDescriptor) {
      return { sessionId: null, innerToolMap: new Map() }
    }

    const schemaProps = isPlainObject(searchDescriptor.inputSchema?.properties)
      ? searchDescriptor.inputSchema.properties
      : {}
    const searchArgs: Record<string, unknown> =
      'query' in schemaProps && !('queries' in schemaProps)
        ? { query: COMPOSIO_SEARCH_QUERY }
        : {
            queries: [
              { use_case: 'list google calendars' },
              { use_case: 'list google calendar events with sync token' },
              { use_case: 'create update patch delete google calendar event' }
            ]
          }

    let result: ExtensionMcpToolCallResult
    try {
      result = await mcp.callTool(serverName, searchToolName, searchArgs, callOptions)
    } catch (err) {
      rethrowAuthError(err)
    }

    const raw = extractRawPayload(result)
    const sessionId = extractSessionId(raw)
    const authErr = detectToolkitAuthError(raw, result.isError === true)
    if (authErr) {
      if (!authErr.connectUrl) {
        const fetchedUrl = await tryFetchComposioConnectUrl(toolMap, sessionId)
        if (fetchedUrl) {
          throw new CalendarSyncAuthRequiredError(authErr.message, {
            layer: 'toolkit',
            connectUrl: fetchedUrl
          })
        }
      }
      throw authErr
    }

    if (result.isError) {
      const msg =
        isPlainObject(raw) && extractErrorTextFromObject(raw)
          ? extractErrorTextFromObject(raw)!
          : typeof raw === 'string' && raw
            ? raw
            : `Failed to run ${searchToolName}`
      throw new Error(msg)
    }

    const innerToolMap = extractInnerToolSchemas(raw)
    return { sessionId, innerToolMap }
  }

  async function discover(
    forceRefresh = false,
    onDiscoveredTools?: (info: { preset: McpCalendarPresetId; toolsFound: string[] }) => void
  ): Promise<DiscoveredSession> {
    if (cached && !forceRefresh) return cached

    let tools: ExtensionMcpToolDescriptor[]
    try {
      tools = await mcp.listTools(serverName, callOptions)
    } catch (err) {
      rethrowAuthError(err)
    }

    const toolMap = new Map(tools.map((t) => [t.name, t]))
    const resolvedPreset: McpCalendarPresetId | null =
      presetSetting === 'auto' ? detectMcpPreset(tools) : presetSetting

    if (!resolvedPreset) {
      throw new Error(
        `Could not detect a supported calendar preset on MCP server "${serverName}". Choose Custom mapping in Settings -> Calendar.`
      )
    }

    onDiscoveredTools?.({
      preset: resolvedPreset,
      toolsFound: tools.map((t) => t.name)
    })

    let sessionId: string | null = null
    let innerToolMap = new Map<string, ExtensionMcpToolDescriptor>()

    if (resolvedPreset === 'composio-tool-router') {
      const searchResult = await runToolRouterSearch(toolMap)
      sessionId = searchResult.sessionId
      innerToolMap = searchResult.innerToolMap
    }

    const matchedTools = resolvePresetTools(
      resolvedPreset,
      tools,
      customTools,
      new Set(innerToolMap.keys())
    )

    cached = {
      preset: resolvedPreset,
      tools,
      toolMap,
      innerToolMap,
      sessionId,
      matchedTools
    }
    return cached
  }

  async function refreshToolRouterSession(session: DiscoveredSession): Promise<DiscoveredSession> {
    const searchResult = await runToolRouterSearch(session.toolMap)
    const nextInner = searchResult.innerToolMap.size > 0
      ? searchResult.innerToolMap
      : session.innerToolMap
    const matchedTools = resolvePresetTools(
      'composio-tool-router',
      session.tools,
      customTools,
      new Set(nextInner.keys())
    )
    const next: DiscoveredSession = {
      ...session,
      sessionId: searchResult.sessionId,
      innerToolMap: nextInner,
      matchedTools
    }
    cached = next
    return next
  }

  function handleEnvelopeFailure(
    raw: unknown,
    isErrorFlag: boolean,
    operation: CalendarOperationKey
  ): void {
    const authErr = detectToolkitAuthError(raw, isErrorFlag)
    if (authErr) throw authErr

    if (operation === 'listEvents' && isSyncTokenExpiredError(raw)) {
      throw new SyncTokenExpiredSignal()
    }

    const failed =
      isErrorFlag ||
      (isPlainObject(raw) && (raw.successful === false || raw.success === false))
    if (!failed) return

    const errMessage =
      (isPlainObject(raw) ? extractErrorTextFromObject(raw) : null) ??
      (typeof raw === 'string' && raw.length > 0 ? raw : `MCP ${operation} call failed`)

    if (operation === 'listEvents' && SYNC_TOKEN_EXPIRED_RE.test(errMessage)) {
      throw new SyncTokenExpiredSignal()
    }
    if (isSessionExpiredMessage(errMessage)) {
      throw new SessionExpiredSignal(errMessage)
    }
    throw new Error(errMessage)
  }

  async function invokeOperation(
    operation: CalendarOperationKey,
    values: CalendarActionValues
  ): Promise<unknown> {
    let session = await discover(false)
    const toolName = session.matchedTools[operation]
    if (!toolName) {
      throw new Error(
        `MCP server "${serverName}" (${session.preset}) has no tool configured for "${operation}".`
      )
    }

    const runOnce = async (activeSession: DiscoveredSession): Promise<unknown> => {
      const activeToolName = activeSession.matchedTools[operation] ?? toolName
      const customArgMap = customTools?.argMap?.[activeToolName]
      const descriptor =
        activeSession.preset === 'composio-tool-router'
          ? activeSession.innerToolMap.get(activeToolName)
          : activeSession.toolMap.get(activeToolName)

      const mappedArgs = buildSchemaMappedArgs(
        operation,
        descriptor?.inputSchema,
        values,
        customArgMap,
        activeSession.preset === 'custom' ? 'camel' : 'snake'
      )

      if (activeSession.preset === 'composio-tool-router') {
        const metaExecuteTool =
          activeSession.matchedTools.metaExecuteTool || DEFAULT_META_EXECUTE_TOOL
        const metaArgs: Record<string, unknown> = {
          tools: [{ tool_slug: activeToolName, arguments: mappedArgs }],
          ...(activeSession.sessionId ? { session_id: activeSession.sessionId } : {})
        }

        let result: ExtensionMcpToolCallResult
        try {
          result = await mcp.callTool(serverName, metaExecuteTool, metaArgs, callOptions)
        } catch (err) {
          if (isMcpTransportAuthError(err)) rethrowAuthError(err)
          const msg = err instanceof Error ? err.message : String(err)
          if (operation === 'listEvents' && SYNC_TOKEN_EXPIRED_RE.test(msg)) {
            throw new SyncTokenExpiredSignal()
          }
          if (isSessionExpiredMessage(msg)) {
            throw new SessionExpiredSignal(msg)
          }
          throw err
        }

        const raw = extractRawPayload(result)
        const outerFailed =
          result.isError === true ||
          (isPlainObject(raw) && (raw.successful === false || raw.success === false))

        const outerAuthErr = detectToolkitAuthError(raw, outerFailed)
        if (outerAuthErr) throw outerAuthErr

        const results = findResultsArray(raw)
        if (results && results.length > 0) {
          const first = results[0]
          if (isPlainObject(first)) {
            const firstResp = isPlainObject(first.response) ? first.response : null
            const firstRespFailed =
              firstResp !== null &&
              (firstResp.successful === false ||
                firstResp.success === false ||
                Boolean(firstResp.error) ||
                (outerFailed && firstResp.successful !== true && firstResp.success !== true))

            if (firstResp) {
              const respAuthErr = detectToolkitAuthError(firstResp, firstRespFailed)
              if (respAuthErr) {
                throw new CalendarSyncAuthRequiredError(respAuthErr.message, {
                  layer: respAuthErr.layer,
                  connectUrl: respAuthErr.connectUrl ?? findConnectUrl(first) ?? findConnectUrl(raw)
                })
              }
              if (
                firstRespFailed &&
                ((operation === 'listEvents' && isSyncTokenExpiredError(firstResp)) ||
                  Boolean(extractErrorTextFromObject(firstResp)))
              ) {
                handleEnvelopeFailure(firstResp, true, operation)
              }
            }

            const firstFailed =
              Boolean(first.error) ||
              first.successful === false ||
              first.success === false ||
              (outerFailed && first.successful !== true && first.success !== true && !firstResp)

            const firstAuthErr = detectToolkitAuthError(first, firstFailed || firstRespFailed)
            if (firstAuthErr) {
              throw new CalendarSyncAuthRequiredError(firstAuthErr.message, {
                layer: firstAuthErr.layer,
                connectUrl: firstAuthErr.connectUrl ?? findConnectUrl(raw)
              })
            }

            if (
              (firstFailed || firstRespFailed) &&
              ((operation === 'listEvents' && isSyncTokenExpiredError(first)) ||
                Boolean(extractErrorTextFromObject(first)))
            ) {
              handleEnvelopeFailure(first, true, operation)
            }

            handleEnvelopeFailure(raw, outerFailed || firstFailed || firstRespFailed, operation)
            if (firstResp) {
              return unwrapPayload(firstResp)
            }
          } else {
            handleEnvelopeFailure(raw, outerFailed, operation)
          }
          return unwrapPayload(first)
        }

        handleEnvelopeFailure(raw, outerFailed, operation)
        return unwrapPayload(raw)
      }

      let result: ExtensionMcpToolCallResult
      try {
        result = await mcp.callTool(serverName, activeToolName, mappedArgs, callOptions)
      } catch (err) {
        if (isMcpTransportAuthError(err)) rethrowAuthError(err)
        const msg = err instanceof Error ? err.message : String(err)
        if (operation === 'listEvents' && SYNC_TOKEN_EXPIRED_RE.test(msg)) {
          throw new SyncTokenExpiredSignal()
        }
        throw err
      }

      const raw = extractRawPayload(result)
      handleEnvelopeFailure(raw, result.isError === true, operation)
      return unwrapPayload(raw)
    }

    try {
      return await runOnce(session)
    } catch (err) {
      if (
        err instanceof SessionExpiredSignal &&
        session.preset === 'composio-tool-router'
      ) {
        session = await refreshToolRouterSession(session)
        return await runOnce(session)
      }
      throw err
    }
  }

  return {
    providerKey,

    async probe(): Promise<CalendarSyncProbeResult> {
      let detectedPreset: McpCalendarPresetId | undefined =
        presetSetting !== 'auto' ? presetSetting : undefined
      let toolsFound: string[] | undefined
      try {
        const session = await discover(true, (info) => {
          detectedPreset = info.preset
          toolsFound = info.toolsFound
        })
        const matchedRecord = toMatchedToolsRecord(session.matchedTools)
        const discoveredNames = session.tools.map((t) => t.name)
        const suggestedPreset = detectMcpPreset(session.tools)

        if (session.preset === 'composio-tool-router' && !session.matchedTools.metaExecuteTool) {
          const hint =
            suggestedPreset && suggestedPreset !== session.preset
              ? ` This server looks like "${suggestedPreset}" — switch Preset to "Auto-detect" or "${suggestedPreset}".`
              : ''
          return {
            ok: false,
            detectedPreset: session.preset,
            toolsFound: discoveredNames,
            matchedTools: matchedRecord,
            error: `Composio Tool Router execution tool not found on "${serverName}".${hint}`
          }
        }

        if (session.preset === 'composio-google-calendar') {
          const hasAnyDirectTool = Boolean(
            session.matchedTools.listCalendars ||
              session.matchedTools.listEvents ||
              session.matchedTools.createEvent ||
              session.matchedTools.updateEvent ||
              session.matchedTools.deleteEvent
          )
          if (!hasAnyDirectTool) {
            const hint =
              suggestedPreset && suggestedPreset !== session.preset
                ? ` This server looks like "${suggestedPreset}" — switch Preset to "Auto-detect" or "${suggestedPreset}".`
                : ''
            return {
              ok: false,
              detectedPreset: session.preset,
              toolsFound: discoveredNames,
              matchedTools: matchedRecord,
              error: `No direct Google Calendar tools found on "${serverName}".${hint}`
            }
          }
        }

        if (session.preset === 'custom') {
          const configuredNames = [
            session.matchedTools.listCalendars,
            session.matchedTools.listEvents,
            session.matchedTools.createEvent,
            session.matchedTools.updateEvent,
            session.matchedTools.deleteEvent
          ].filter((name): name is string => Boolean(name))
          const matchedAnyCustom = configuredNames.some((name) => session.toolMap.has(name))
          if (!matchedAnyCustom) {
            return {
              ok: false,
              detectedPreset: session.preset,
              toolsFound: discoveredNames,
              matchedTools: matchedRecord,
              error:
                configuredNames.length === 0
                  ? 'No custom MCP tool names configured. Fill in at least one tool under Custom MCP tool mapping.'
                  : `None of the configured custom MCP tools were found on "${serverName}".`
            }
          }
        }

        return {
          ok: true,
          detectedPreset: session.preset,
          toolsFound: discoveredNames,
          matchedTools: matchedRecord
        }
      } catch (err) {
        if (err instanceof CalendarSyncAuthRequiredError) {
          return {
            ok: false,
            authRequired: true,
            authLayer: err.layer,
            ...(err.connectUrl ? { connectUrl: err.connectUrl } : {}),
            ...(detectedPreset ? { detectedPreset } : {}),
            ...(toolsFound ? { toolsFound } : {}),
            error: err.message
          }
        }
        return {
          ok: false,
          ...(detectedPreset ? { detectedPreset } : {}),
          ...(toolsFound ? { toolsFound } : {}),
          error: err instanceof Error ? err.message : String(err)
        }
      }
    },

    async listRemoteCalendars(): Promise<RemoteCalendarInfo[]> {
      const session = await discover(false)
      if (!session.matchedTools.listCalendars) {
        return []
      }

      const calendars: RemoteCalendarInfo[] = []
      let pageToken: string | undefined
      const seenTokens = new Set<string>()

      for (let page = 0; page < MAX_PAGINATION_PAGES; page++) {
        const payload = await invokeOperation('listCalendars', {
          ...(pageToken ? { pageToken } : {})
        })
        const items = extractList(payload, ['items', 'calendars', 'data'])
        for (const item of items) {
          const normalized = normalizeRemoteCalendar(item)
          if (normalized) calendars.push(normalized)
        }
        const nextToken = extractPaginationToken(payload, ['nextPageToken', 'next_page_token'])
        if (!nextToken || seenTokens.has(nextToken)) break
        seenTokens.add(nextToken)
        pageToken = nextToken
      }

      return calendars
    },

    async pullChanges(params: CalendarPullChangesParams): Promise<CalendarPullChangesResult> {
      const events: RemoteEventRecord[] = []
      let pageToken: string | undefined
      let nextSyncToken: string | undefined
      let truncated = false
      const seenTokens = new Set<string>()

      try {
        for (let page = 0; page < MAX_PAGINATION_PAGES; page++) {
          const payload = await invokeOperation('listEvents', {
            calendarId: params.remoteCalendarId,
            ...(params.syncToken ? { syncToken: params.syncToken } : {}),
            ...(!params.syncToken && params.updatedMin ? { updatedMin: params.updatedMin } : {}),
            ...(!params.syncToken && params.timeMin ? { timeMin: params.timeMin } : {}),
            ...(!params.syncToken && params.timeMax ? { timeMax: params.timeMax } : {}),
            ...(pageToken ? { pageToken } : {})
          })

          const items = extractList(payload, ['items', 'events', 'data'])
          for (const item of items) {
            const normalized = normalizeRemoteEvent(item, params.remoteCalendarId)
            if (normalized) events.push(normalized)
          }

          const syncTok = extractPaginationToken(payload, ['nextSyncToken', 'next_sync_token'])
          if (syncTok) nextSyncToken = syncTok

          const nextToken = extractPaginationToken(payload, ['nextPageToken', 'next_page_token'])
          if (!nextToken || seenTokens.has(nextToken)) break
          if (page === MAX_PAGINATION_PAGES - 1) {
            truncated = true
            break
          }
          seenTokens.add(nextToken)
          pageToken = nextToken
        }
      } catch (err) {
        if (err instanceof SyncTokenExpiredSignal) {
          return { events: [], fullSyncRequired: true }
        }
        throw err
      }

      if (truncated) {
        nextSyncToken = undefined
      }

      return {
        events,
        ...(nextSyncToken ? { nextSyncToken } : {})
      }
    },

    async createEvent(remoteCalendarId: string, event: CalendarEvent): Promise<RemoteEventRecord> {
      const payload = await invokeOperation('createEvent', {
        calendarId: remoteCalendarId,
        event
      })
      const normalized = normalizeRemoteEvent(payload, remoteCalendarId, { event })
      if (!normalized) {
        throw new Error(
          `MCP server "${serverName}" createEvent response did not include a remote event id.`
        )
      }
      return normalized
    },

    async updateEvent(
      remoteCalendarId: string,
      remoteEventId: string,
      event: CalendarEvent
    ): Promise<RemoteEventRecord> {
      const payload = await invokeOperation('updateEvent', {
        calendarId: remoteCalendarId,
        eventId: remoteEventId,
        event
      })
      const normalized = normalizeRemoteEvent(payload, remoteCalendarId, {
        event,
        remoteId: remoteEventId
      })
      if (!normalized) {
        throw new Error(
          `MCP server "${serverName}" updateEvent response did not include a remote event id.`
        )
      }
      return normalized
    },

    async deleteEvent(remoteCalendarId: string, remoteEventId: string): Promise<void> {
      await invokeOperation('deleteEvent', {
        calendarId: remoteCalendarId,
        eventId: remoteEventId
      })
    }
  }
}
