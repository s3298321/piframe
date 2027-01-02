/**
 * MCP calendar preset auto-detection, tool resolution, and schema-driven argument mapping.
 *
 * Pure TypeScript using `../../shared/*` only (zero runtime dependencies).
 */

import { parseDateOnlyToUtcMs, parseIsoDateTimeToMs } from '../../shared/dates'
import type {
  CalendarEvent,
  CustomMcpToolMapping,
  ExtensionMcpToolDescriptor,
  McpCalendarPresetId
} from '../../shared/types'

export type CalendarOperationKey =
  | 'listCalendars'
  | 'listEvents'
  | 'createEvent'
  | 'updateEvent'
  | 'deleteEvent'

export interface ResolvedPresetTools {
  listCalendars: string | null
  listEvents: string | null
  createEvent: string | null
  updateEvent: string | null
  deleteEvent: string | null
  metaSearchTool?: string | null
  metaExecuteTool?: string | null
}

export interface CalendarActionValues {
  calendarId?: string
  eventId?: string
  event?: CalendarEvent
  syncToken?: string
  updatedMin?: string
  timeMin?: string
  timeMax?: string
  pageToken?: string
  singleEvents?: boolean
  showDeleted?: boolean
  maxResults?: number
}

const DIRECT_TOOL_CANDIDATES: Record<CalendarOperationKey, string[]> = {
  listCalendars: ['GOOGLECALENDAR_LIST_CALENDARS'],
  listEvents: ['GOOGLECALENDAR_EVENTS_LIST', 'GOOGLECALENDAR_FIND_EVENT'],
  createEvent: ['GOOGLECALENDAR_CREATE_EVENT'],
  updateEvent: ['GOOGLECALENDAR_PATCH_EVENT', 'GOOGLECALENDAR_UPDATE_EVENT'],
  deleteEvent: ['GOOGLECALENDAR_DELETE_EVENT']
}

export const CANONICAL_TOOL_ROUTER_SLUGS: Record<CalendarOperationKey, string> = {
  listCalendars: 'GOOGLECALENDAR_LIST_CALENDARS',
  listEvents: 'GOOGLECALENDAR_EVENTS_LIST',
  createEvent: 'GOOGLECALENDAR_CREATE_EVENT',
  updateEvent: 'GOOGLECALENDAR_PATCH_EVENT',
  deleteEvent: 'GOOGLECALENDAR_DELETE_EVENT'
}

export const DEFAULT_META_SEARCH_TOOL = 'COMPOSIO_SEARCH_TOOLS'
export const DEFAULT_META_EXECUTE_TOOL = 'COMPOSIO_MULTI_EXECUTE_TOOL'
export const DEFAULT_META_MANAGE_CONNECTIONS_TOOL = 'COMPOSIO_MANAGE_CONNECTIONS'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function getSchemaProperties(
  inputSchema: Record<string, unknown> | undefined
): Record<string, Record<string, unknown>> {
  if (!inputSchema || !isPlainObject(inputSchema.properties)) {
    return {}
  }
  const out: Record<string, Record<string, unknown>> = {}
  for (const [key, val] of Object.entries(inputSchema.properties)) {
    out[key] = isPlainObject(val) ? val : {}
  }
  return out
}

function hasProp(props: Record<string, Record<string, unknown>>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(props, key)
}

function pickProp(
  props: Record<string, Record<string, unknown>>,
  candidates: readonly string[],
  customKey?: string
): string | null {
  if (customKey && customKey.trim().length > 0) {
    return customKey.trim()
  }
  for (const candidate of candidates) {
    if (hasProp(props, candidate)) {
      return candidate
    }
  }
  return null
}

function isObjectPropertySchema(schema: Record<string, unknown> | undefined): boolean {
  if (!schema) return false
  if (schema.type === 'object') return true
  if (isPlainObject(schema.properties)) return true
  if (Array.isArray(schema.anyOf)) {
    return schema.anyOf.some((entry) => isPlainObject(entry) && isObjectPropertySchema(entry))
  }
  if (Array.isArray(schema.oneOf)) {
    return schema.oneOf.some((entry) => isPlainObject(entry) && isObjectPropertySchema(entry))
  }
  return false
}

function isStringArrayItemSchema(schema: Record<string, unknown> | undefined): boolean {
  if (!schema) return false
  const items = schema.items
  if (isPlainObject(items) && items.type === 'string') return true
  if (Array.isArray(schema.anyOf)) {
    return schema.anyOf.some((entry) => isPlainObject(entry) && isStringArrayItemSchema(entry))
  }
  if (Array.isArray(schema.oneOf)) {
    return schema.oneOf.some((entry) => isPlainObject(entry) && isStringArrayItemSchema(entry))
  }
  return false
}

function isStringPropertySchema(schema: Record<string, unknown> | undefined): boolean {
  if (!schema) return false
  if (schema.type === 'string') return true
  if (
    Array.isArray(schema.type) &&
    schema.type.includes('string') &&
    !schema.type.includes('array')
  ) {
    return true
  }
  const union = Array.isArray(schema.anyOf)
    ? schema.anyOf
    : Array.isArray(schema.oneOf)
      ? schema.oneOf
      : null
  if (union) {
    const nonNull = union.filter((entry) => isPlainObject(entry) && entry.type !== 'null')
    return (
      nonNull.length > 0 &&
      nonNull.some((entry) => isPlainObject(entry) && isStringPropertySchema(entry)) &&
      !nonNull.some((entry) => isPlainObject(entry) && entry.type === 'array')
    )
  }
  return false
}

function resolveRecurrenceTzid(tz: string | undefined): string | null {
  const trimmed = tz?.trim()
  if (!trimmed || /^(?:utc|etc\/utc|gmt|z)$/i.test(trimmed)) return null
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed })
    return trimmed
  } catch {
    return null
  }
}

function formatUtcMsToRfc5545Utc(ms: number): string {
  const d = new Date(ms)
  const y = String(d.getUTCFullYear()).padStart(4, '0')
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  const h = String(d.getUTCHours()).padStart(2, '0')
  const min = String(d.getUTCMinutes()).padStart(2, '0')
  const s = String(d.getUTCSeconds()).padStart(2, '0')
  return `${y}${m}${day}T${h}${min}${s}Z`
}

function formatUtcMsToRfc5545InTimeZone(ms: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date(ms))
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '00'
  const hour = get('hour') === '24' ? '00' : get('hour')
  return `${get('year')}${get('month')}${get('day')}T${hour}${get('minute')}${get('second')}`
}

function compactIsoDateToRfc5545(
  value: string,
  allDay: boolean,
  tzid: string | null = null
): string {
  const trimmed = value.trim()
  if (allDay) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed)
    return match ? `${match[1]}${match[2]}${match[3]}` : trimmed
  }

  const zonedIsoMatch =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})$/i.exec(
      trimmed
    )
  if (zonedIsoMatch) {
    const normalizedOffset =
      zonedIsoMatch[7].length === 5 && /^[+-]\d{4}$/.test(zonedIsoMatch[7])
        ? `${zonedIsoMatch[7].slice(0, 3)}:${zonedIsoMatch[7].slice(3)}`
        : zonedIsoMatch[7].toUpperCase()
    const iso = `${zonedIsoMatch[1]}-${zonedIsoMatch[2]}-${zonedIsoMatch[3]}T${zonedIsoMatch[4]}:${zonedIsoMatch[5]}:${zonedIsoMatch[6] ?? '00'}${normalizedOffset}`
    const ms = Date.parse(iso)
    if (Number.isFinite(ms)) {
      return tzid ? formatUtcMsToRfc5545InTimeZone(ms, tzid) : formatUtcMsToRfc5545Utc(ms)
    }
  }

  const compactUtcMatch = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i.exec(trimmed)
  if (compactUtcMatch) {
    if (!tzid) return trimmed.toUpperCase()
    const ms = Date.UTC(
      Number(compactUtcMatch[1]),
      Number(compactUtcMatch[2]) - 1,
      Number(compactUtcMatch[3]),
      Number(compactUtcMatch[4]),
      Number(compactUtcMatch[5]),
      Number(compactUtcMatch[6])
    )
    return formatUtcMsToRfc5545InTimeZone(ms, tzid)
  }

  const floatingMatch = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/.exec(
    trimmed
  )
  if (floatingMatch) {
    const sec = floatingMatch[6] ?? '00'
    return `${floatingMatch[1]}${floatingMatch[2]}${floatingMatch[3]}T${floatingMatch[4]}${floatingMatch[5]}${sec}`
  }

  return trimmed
}

function formatRecurrenceLines(event: CalendarEvent): string[] {
  if (!event.recurrence?.rrule) return []
  const rawRule = event.recurrence.rrule.trim()
  const rruleLine = /^RRULE:/i.test(rawRule) ? rawRule : `RRULE:${rawRule}`
  const lines = [rruleLine]
  const tzid = !event.allDay
    ? resolveRecurrenceTzid(event.recurrence.timezone ?? event.timezone)
    : null

  if (event.recurrence.exdates && event.recurrence.exdates.length > 0) {
    const formatted = event.recurrence.exdates.map((d) =>
      compactIsoDateToRfc5545(d, event.allDay, tzid)
    )
    lines.push(
      event.allDay
        ? `EXDATE;VALUE=DATE:${formatted.join(',')}`
        : tzid
          ? `EXDATE;TZID=${tzid}:${formatted.join(',')}`
          : `EXDATE:${formatted.join(',')}`
    )
  }

  if (event.recurrence.rdates && event.recurrence.rdates.length > 0) {
    const formatted = event.recurrence.rdates.map((d) =>
      compactIsoDateToRfc5545(d, event.allDay, tzid)
    )
    lines.push(
      event.allDay
        ? `RDATE;VALUE=DATE:${formatted.join(',')}`
        : tzid
          ? `RDATE;TZID=${tzid}:${formatted.join(',')}`
          : `RDATE:${formatted.join(',')}`
    )
  }

  return lines
}

function computeEventDurationMinutes(event: CalendarEvent): number {
  if (event.allDay) {
    try {
      const diffMs = parseDateOnlyToUtcMs(event.end) - parseDateOnlyToUtcMs(event.start)
      return Math.max(0, Math.round(diffMs / 60_000))
    } catch {
      return 24 * 60
    }
  }
  try {
    const diffMs = parseIsoDateTimeToMs(event.end) - parseIsoDateTimeToMs(event.start)
    return Math.max(0, Math.round(diffMs / 60_000))
  } catch {
    return 0
  }
}

function formatDateBoundForSchema(
  value: string,
  allDay: boolean,
  timezone: string | undefined,
  propSchema: Record<string, unknown> | undefined
): unknown {
  if (isObjectPropertySchema(propSchema)) {
    if (allDay) {
      return { date: value }
    }
    return timezone ? { dateTime: value, timeZone: timezone } : { dateTime: value }
  }
  return value
}

/**
 * Auto-detects the MCP calendar preset from discovered server tool names.
 * Prefers direct `composio-google-calendar` (`GOOGLECALENDAR_*`) over
 * `composio-tool-router` (`COMPOSIO_MULTI_EXECUTE_TOOL`) when both are exposed.
 */
export function detectMcpPreset(tools: ExtensionMcpToolDescriptor[]): McpCalendarPresetId | null {
  const names = new Set(tools.map((t) => t.name))
  for (const name of names) {
    if (name.startsWith('GOOGLECALENDAR_')) {
      return 'composio-google-calendar'
    }
  }
  if (names.has(DEFAULT_META_EXECUTE_TOOL)) {
    return 'composio-tool-router'
  }
  return null
}

/**
 * Resolves concrete tool names for each calendar operation under the chosen preset.
 */
export function resolvePresetTools(
  preset: McpCalendarPresetId,
  tools: ExtensionMcpToolDescriptor[],
  customTools?: CustomMcpToolMapping | null,
  innerToolNames?: Set<string>
): ResolvedPresetTools {
  const names = new Set(tools.map((t) => t.name))

  if (preset === 'composio-google-calendar') {
    const match = (op: CalendarOperationKey): string | null =>
      DIRECT_TOOL_CANDIDATES[op].find((candidate) => names.has(candidate)) ?? null
    return {
      listCalendars: match('listCalendars'),
      listEvents: match('listEvents'),
      createEvent: match('createEvent'),
      updateEvent: match('updateEvent'),
      deleteEvent: match('deleteEvent')
    }
  }

  if (preset === 'composio-tool-router') {
    const metaSearchName = customTools?.metaSearchTool?.trim() || DEFAULT_META_SEARCH_TOOL
    const metaExecuteName = customTools?.metaExecuteTool?.trim() || DEFAULT_META_EXECUTE_TOOL
    const matchInner = (op: CalendarOperationKey): string => {
      if (innerToolNames && innerToolNames.size > 0) {
        const found = DIRECT_TOOL_CANDIDATES[op].find((candidate) =>
          innerToolNames.has(candidate)
        )
        if (found) return found
      }
      return CANONICAL_TOOL_ROUTER_SLUGS[op]
    }
    return {
      listCalendars: matchInner('listCalendars'),
      listEvents: matchInner('listEvents'),
      createEvent: matchInner('createEvent'),
      updateEvent: matchInner('updateEvent'),
      deleteEvent: matchInner('deleteEvent'),
      metaSearchTool: names.has(metaSearchName) ? metaSearchName : null,
      metaExecuteTool: names.has(metaExecuteName) ? metaExecuteName : null
    }
  }

  const pickCustom = (value: string | undefined): string | null => {
    const trimmed = value?.trim()
    return trimmed && trimmed.length > 0 ? trimmed : null
  }

  return {
    listCalendars: pickCustom(customTools?.listCalendars),
    listEvents: pickCustom(customTools?.listEvents),
    createEvent: pickCustom(customTools?.createEvent),
    updateEvent: pickCustom(customTools?.updateEvent),
    deleteEvent: pickCustom(customTools?.deleteEvent)
  }
}

/**
 * Builds tool call arguments by matching canonical calendar fields against the
 * target tool's JSON Schema `properties`, supporting snake_case, camelCase,
 * Google object bounds (`{ dateTime }` / `{ date }`), and Composio duration-only
 * `createEvent` schemas (`event_duration_hour` + `event_duration_minutes`).
 */
export function buildSchemaMappedArgs(
  operation: CalendarOperationKey,
  inputSchema: Record<string, unknown> | undefined,
  values: CalendarActionValues,
  customArgMap?: Record<string, string>,
  defaultStyle: 'snake' | 'camel' = 'snake'
): Record<string, unknown> {
  const props = getSchemaProperties(inputSchema)
  const hasSchemaProps = Object.keys(props).length > 0
  const args: Record<string, unknown> = {}

  const resolveKey = (
    canonical: string,
    candidates: readonly string[],
    fallbackSnake: string,
    fallbackCamel: string
  ): string | null => {
    const override = customArgMap?.[canonical]
    if (hasSchemaProps) {
      return pickProp(props, candidates, override)
    }
    if (override && override.trim().length > 0) {
      return override.trim()
    }
    return defaultStyle === 'snake' ? fallbackSnake : fallbackCamel
  }

  if (operation === 'listCalendars') {
    if (values.pageToken !== undefined) {
      const key = resolveKey('pageToken', ['page_token', 'pageToken'], 'page_token', 'pageToken')
      if (key) args[key] = values.pageToken
    }
    if (values.maxResults !== undefined) {
      const key = resolveKey(
        'maxResults',
        ['max_results', 'maxResults', 'limit'],
        'max_results',
        'maxResults'
      )
      if (key) args[key] = values.maxResults
    }
    return args
  }

  if (values.calendarId !== undefined) {
    const key = resolveKey(
      'calendarId',
      ['calendar_id', 'calendarId', 'cal_id', 'calendar'],
      'calendar_id',
      'calendarId'
    )
    if (key) args[key] = values.calendarId
  }

  if (operation === 'deleteEvent') {
    if (values.eventId !== undefined) {
      const key = resolveKey('eventId', ['event_id', 'eventId', 'id'], 'event_id', 'eventId')
      if (key) args[key] = values.eventId
    }
    return args
  }

  if (operation === 'listEvents') {
    if (values.syncToken) {
      // Google Calendar rejects timeMin/timeMax/updatedMin/singleEvents when syncToken is set.
      const key = resolveKey(
        'syncToken',
        ['sync_token', 'syncToken'],
        'sync_token',
        'syncToken'
      )
      if (key) args[key] = values.syncToken
    } else {
      if (values.updatedMin !== undefined) {
        const key = resolveKey(
          'updatedMin',
          ['updated_min', 'updatedMin'],
          'updated_min',
          'updatedMin'
        )
        if (key) args[key] = values.updatedMin
      }
      if (values.timeMin !== undefined) {
        const key = resolveKey(
          'timeMin',
          ['time_min', 'timeMin', 'start_time', 'startTime', 'start'],
          'time_min',
          'timeMin'
        )
        if (key) args[key] = values.timeMin
      }
      if (values.timeMax !== undefined) {
        const key = resolveKey(
          'timeMax',
          ['time_max', 'timeMax', 'end_time', 'endTime', 'end'],
          'time_max',
          'timeMax'
        )
        if (key) args[key] = values.timeMax
      }
      if (hasSchemaProps) {
        const showDeletedKey = pickProp(
          props,
          ['show_deleted', 'showDeleted'],
          customArgMap?.showDeleted
        )
        if (showDeletedKey) {
          args[showDeletedKey] = values.showDeleted ?? true
        }
        const singleEventsKey = pickProp(
          props,
          ['single_events', 'singleEvents'],
          customArgMap?.singleEvents
        )
        if (singleEventsKey) {
          args[singleEventsKey] = values.singleEvents ?? false
        }
      }
    }

    if (values.pageToken !== undefined) {
      const key = resolveKey('pageToken', ['page_token', 'pageToken'], 'page_token', 'pageToken')
      if (key) args[key] = values.pageToken
    }
    if (values.maxResults !== undefined) {
      const key = resolveKey(
        'maxResults',
        ['max_results', 'maxResults', 'limit'],
        'max_results',
        'maxResults'
      )
      if (key) args[key] = values.maxResults
    }
    return args
  }

  // createEvent | updateEvent
  const event = values.event
  if (!event) return args

  const isUpdate = operation === 'updateEvent'
  if (isUpdate && values.eventId !== undefined) {
    const key = resolveKey('eventId', ['event_id', 'eventId', 'id'], 'event_id', 'eventId')
    if (key) args[key] = values.eventId
  }

  const titleKey = resolveKey('title', ['summary', 'title', 'name'], 'summary', 'summary')
  if (titleKey) args[titleKey] = event.title

  if (event.description || (isUpdate && event.description !== undefined)) {
    const descKey = resolveKey(
      'description',
      ['description', 'body', 'notes'],
      'description',
      'description'
    )
    if (descKey) args[descKey] = event.description
  }

  if (event.location || isUpdate) {
    const locKey = hasSchemaProps
      ? pickProp(props, ['location', 'place'], customArgMap?.location)
      : event.location !== undefined
        ? resolveKey('location', ['location', 'place'], 'location', 'location')
        : null
    if (locKey) args[locKey] = event.location ?? ''
  }

  if (event.timezone) {
    const tzKey = resolveKey(
      'timezone',
      ['timezone', 'time_zone', 'timeZone'],
      'timezone',
      'timeZone'
    )
    if (tzKey) args[tzKey] = event.timezone
  }

  const startCandidates = event.allDay
    ? ['start_date', 'startDate', 'start_datetime', 'startDateTime', 'start_time', 'startTime', 'start']
    : ['start_datetime', 'startDateTime', 'start_time', 'startTime', 'start']
  const startKey = resolveKey(
    'start',
    startCandidates,
    'start_datetime',
    'start'
  )
  if (startKey) {
    args[startKey] = formatDateBoundForSchema(
      event.start,
      event.allDay,
      event.timezone,
      props[startKey]
    )
  }

  const endCandidates = event.allDay
    ? ['end_date', 'endDate', 'end_datetime', 'endDateTime', 'end_time', 'endTime', 'end']
    : ['end_datetime', 'endDateTime', 'end_time', 'endTime', 'end']
  const endKey = hasSchemaProps
    ? pickProp(props, endCandidates, customArgMap?.end)
    : resolveKey('end', endCandidates, 'end_datetime', 'end')

  if (endKey) {
    args[endKey] = formatDateBoundForSchema(
      event.end,
      event.allDay,
      event.timezone,
      props[endKey]
    )
  } else if (hasSchemaProps) {
    const hourKey = pickProp(
      props,
      ['event_duration_hour', 'duration_hours', 'durationHours', 'duration_hour'],
      customArgMap?.durationHours
    )
    const minuteKey = pickProp(
      props,
      ['event_duration_minutes', 'duration_minutes', 'durationMinutes', 'duration_minute'],
      customArgMap?.durationMinutes
    )
    if (hourKey || minuteKey) {
      const totalMinutes = computeEventDurationMinutes(event)
      if (hourKey && minuteKey) {
        args[hourKey] = Math.floor(totalMinutes / 60)
        args[minuteKey] = totalMinutes % 60
      } else if (hourKey) {
        args[hourKey] = totalMinutes / 60
      } else if (minuteKey) {
        args[minuteKey] = totalMinutes
      }
    }
  }

  if (((event.attendees && event.attendees.length > 0) || isUpdate) && hasSchemaProps) {
    const attKey = pickProp(props, ['attendees'], customArgMap?.attendees)
    if (attKey) {
      const attendees = event.attendees ?? []
      if (isStringArrayItemSchema(props[attKey])) {
        args[attKey] = attendees.map((a) => a.email)
      } else {
        args[attKey] = attendees.map((a) => ({
          email: a.email,
          ...(a.name ? { displayName: a.name } : {}),
          ...(a.optional ? { optional: true } : {})
        }))
      }
    }
  }

  if ((event.recurrence?.rrule || isUpdate) && hasSchemaProps) {
    const recKey = pickProp(props, ['recurrence'], customArgMap?.recurrence)
    if (recKey) {
      if (event.recurrence?.rrule) {
        const lines = formatRecurrenceLines(event)
        args[recKey] = isStringPropertySchema(props[recKey]) ? lines[0] : lines
      } else {
        args[recKey] = isStringPropertySchema(props[recKey]) ? '' : []
      }
    }
  }

  return args
}
