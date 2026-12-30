/**
 * Zero-dependency YAML frontmatter codec for calendar event Markdown files.
 *
 * Supports:
 * - Scalars (strings, quoted strings with escapes, numbers, booleans, null)
 * - Arrays of scalars and arrays of flat objects (e.g. `attendees`)
 * - Nested objects (e.g. `recurrence`, `remote`, and arbitrary user objects)
 * - Lossless preservation of unknown top-level frontmatter keys
 * - Multiline Markdown bodies containing `---` horizontal rules
 */

import { isValidDateOnly } from './dates'
import type {
  CalendarAttendee,
  CalendarEvent,
  CalendarEventRemoteMeta,
  CalendarEventStatus,
  CalendarRecurrence
} from './types'

const KNOWN_TOP_LEVEL_KEYS = [
  'id',
  'calendarId',
  'title',
  'start',
  'end',
  'allDay',
  'timezone',
  'location',
  'status',
  'attendees',
  'recurrence',
  'recurringEventId',
  'remoteRecurringEventId',
  'originalStartTime',
  'remote',
  'createdAt',
  'updatedAt'
] as const

const KNOWN_KEY_SET = new Set<string>(KNOWN_TOP_LEVEL_KEYS)

const NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/
const DATE_LIKE_RE = /^\d{4}-\d{2}-\d{2}(?:$|[T ]\d{2}:\d{2})/
const KEY_LINE_RE = /^([A-Za-z0-9_.-]+|"[^"]+"|'[^']+'):(?:[ \t]+(.*)|[ \t]*)$/
const RESERVED_WORD_RE = /^(?:true|false|null|~|yes|no|on|off)$/i
const UNQUOTED_UNSAFE_RE =
  /(?:^\s|\s$|[\r\n\t"']|: |:$|[\[\]{},#]|^[&*!|>%@`?\-](?:\s|$)|^[&*!|>%@`])/

interface Line {
  indent: number
  text: string
  raw: string
  lineNo: number
}

function unquoteKey(rawKey: string): string {
  if (rawKey.startsWith('"') && rawKey.endsWith('"')) {
    return parseDoubleQuoted(rawKey)
  }
  if (rawKey.startsWith("'") && rawKey.endsWith("'")) {
    return rawKey.slice(1, -1).replace(/''/g, "'")
  }
  return rawKey
}

function parseDoubleQuoted(token: string): string {
  let out = ''
  for (let i = 1; i < token.length - 1; i += 1) {
    const ch = token[i]
    if (ch !== '\\') {
      out += ch
      continue
    }
    i += 1
    if (i >= token.length - 1) {
      throw new Error(`Unterminated escape sequence in YAML string: ${token}`)
    }
    const esc = token[i]
    switch (esc) {
      case '"':
        out += '"'
        break
      case '\\':
        out += '\\'
        break
      case '/':
        out += '/'
        break
      case 'n':
        out += '\n'
        break
      case 'r':
        out += '\r'
        break
      case 't':
        out += '\t'
        break
      case 'b':
        out += '\b'
        break
      case 'f':
        out += '\f'
        break
      case 'u': {
        const hex = token.slice(i + 1, i + 5)
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
          throw new Error(`Invalid unicode escape in YAML string: ${token}`)
        }
        out += String.fromCharCode(Number.parseInt(hex, 16))
        i += 4
        break
      }
      default:
        out += esc
        break
    }
  }
  return out
}

function splitInlineArray(inner: string): string[] {
  const parts: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let escaped = false
  let depth = 0

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]
    if (quote) {
      current += ch
      if (quote === '"') {
        if (escaped) {
          escaped = false
        } else if (ch === '\\') {
          escaped = true
        } else if (ch === '"') {
          quote = null
        }
      } else if (ch === "'") {
        if (inner[i + 1] === "'") {
          current += "'"
          i += 1
        } else {
          quote = null
        }
      }
      continue
    }

    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
    } else if (ch === '[' || ch === '{') {
      depth += 1
      current += ch
    } else if (ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1)
      current += ch
    } else if (ch === ',' && depth === 0) {
      parts.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }

  if (current.trim().length > 0) {
    parts.push(current.trim())
  }
  return parts
}

function parseScalar(rawValue: string): unknown {
  const value = rawValue.trim()
  if (value === '' || value === 'null' || value === '~') return null
  if (value === 'true') return true
  if (value === 'false') return false
  if (value === '[]') return []
  if (value === '{}') return {}

  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    return parseDoubleQuoted(value)
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'")
  }
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim()
    if (!inner) return []
    return splitInlineArray(inner).map((item) => parseScalar(item))
  }
  if (NUMBER_RE.test(value)) {
    return Number(value)
  }
  return value
}

function toLines(yamlBlock: string): Line[] {
  const rawLines = yamlBlock.split('\n')
  const out: Line[] = []
  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i]
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const indentMatch = /^( *)/.exec(raw)
    if (raw.includes('\t') && raw.search(/\S/) > raw.indexOf('\t')) {
      throw new Error(`Tabs are not supported for YAML indentation (line ${i + 1})`)
    }
    out.push({
      indent: indentMatch ? indentMatch[1].length : 0,
      text: trimmed,
      raw,
      lineNo: i + 1
    })
  }
  return out
}

function parseBlock(lines: Line[], startIdx: number, minIndent: number): { value: unknown; nextIdx: number } {
  if (startIdx >= lines.length) {
    return { value: null, nextIdx: startIdx }
  }
  const first = lines[startIdx]
  if (first.indent < minIndent) {
    return { value: null, nextIdx: startIdx }
  }
  if (first.text === '-' || first.text.startsWith('- ')) {
    return parseSequence(lines, startIdx, first.indent)
  }
  return parseMapping(lines, startIdx, first.indent)
}

function parseSequence(
  lines: Line[],
  startIdx: number,
  seqIndent: number
): { value: unknown[]; nextIdx: number } {
  const items: unknown[] = []
  let idx = startIdx

  while (idx < lines.length) {
    const line = lines[idx]
    if (line.indent < seqIndent) break
    if (line.indent !== seqIndent) {
      throw new Error(`Unexpected indentation at YAML line ${line.lineNo}`)
    }
    if (!(line.text === '-' || line.text.startsWith('- '))) break

    const afterDash = line.text === '-' ? '' : line.text.slice(2).trimStart()
    idx += 1

    if (!afterDash) {
      if (idx < lines.length && lines[idx].indent > seqIndent) {
        const nested = parseBlock(lines, idx, lines[idx].indent)
        items.push(nested.value)
        idx = nested.nextIdx
      } else {
        items.push(null)
      }
      continue
    }

    const kvMatch = KEY_LINE_RE.exec(afterDash)
    if (kvMatch) {
      const obj: Record<string, unknown> = {}
      const key = unquoteKey(kvMatch[1])
      const inlineValue = kvMatch[2]
      const entryIndent = seqIndent + 2

      if (inlineValue !== undefined && inlineValue.trim().length > 0) {
        obj[key] = parseScalar(inlineValue)
      } else if (idx < lines.length && lines[idx].indent > entryIndent) {
        const nested = parseBlock(lines, idx, lines[idx].indent)
        obj[key] = nested.value
        idx = nested.nextIdx
      } else if (idx < lines.length && lines[idx].indent > seqIndent && (lines[idx].text === '-' || lines[idx].text.startsWith('- '))) {
        const nested = parseSequence(lines, idx, lines[idx].indent)
        obj[key] = nested.value
        idx = nested.nextIdx
      } else {
        obj[key] = null
      }

      if (idx < lines.length && lines[idx].indent > seqIndent) {
        const siblingIndent = lines[idx].indent
        const rest = parseMapping(lines, idx, siblingIndent)
        Object.assign(obj, rest.value)
        idx = rest.nextIdx
      }
      items.push(obj)
      continue
    }

    items.push(parseScalar(afterDash))
  }

  return { value: items, nextIdx: idx }
}

function parseMapping(
  lines: Line[],
  startIdx: number,
  mapIndent: number
): { value: Record<string, unknown>; nextIdx: number } {
  const result: Record<string, unknown> = {}
  let idx = startIdx

  while (idx < lines.length) {
    const line = lines[idx]
    if (line.indent < mapIndent) break
    if (line.indent > mapIndent) {
      throw new Error(`Unexpected indentation at YAML line ${line.lineNo}`)
    }
    const kvMatch = KEY_LINE_RE.exec(line.text)
    if (!kvMatch) {
      throw new Error(`Invalid YAML mapping entry at line ${line.lineNo}: "${line.text}"`)
    }
    const key = unquoteKey(kvMatch[1])
    const inlineValue = kvMatch[2]
    idx += 1

    if (inlineValue !== undefined && inlineValue.trim().length > 0) {
      result[key] = parseScalar(inlineValue)
      continue
    }

    if (idx < lines.length) {
      const nextLine = lines[idx]
      if (nextLine.indent > mapIndent) {
        const nested = parseBlock(lines, idx, nextLine.indent)
        result[key] = nested.value
        idx = nested.nextIdx
        continue
      }
      if (nextLine.indent === mapIndent && (nextLine.text === '-' || nextLine.text.startsWith('- '))) {
        const nested = parseSequence(lines, idx, mapIndent)
        result[key] = nested.value
        idx = nested.nextIdx
        continue
      }
    }

    result[key] = null
  }

  return { value: result, nextIdx: idx }
}

function parseYamlObject(yamlBlock: string): Record<string, unknown> {
  const lines = toLines(yamlBlock)
  if (lines.length === 0) return {}
  const parsed = parseMapping(lines, 0, lines[0].indent)
  if (parsed.nextIdx < lines.length) {
    throw new Error(`Unexpected trailing YAML content at line ${lines[parsed.nextIdx].lineNo}`)
  }
  return parsed.value
}

function formatKey(key: string): string {
  if (/^[A-Za-z0-9_.-]+$/.test(key)) {
    return key
  }
  return JSON.stringify(key)
}

function formatScalar(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return JSON.stringify(String(value))
    return String(value)
  }
  const str = String(value)
  if (
    str.length === 0 ||
    RESERVED_WORD_RE.test(str) ||
    NUMBER_RE.test(str) ||
    DATE_LIKE_RE.test(str) ||
    UNQUOTED_UNSAFE_RE.test(str)
  ) {
    return JSON.stringify(str)
  }
  return str
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function serializeEntry(key: string, value: unknown, indent: number, out: string[]): void {
  const pad = ' '.repeat(indent)
  const formattedKey = formatKey(key)

  if (Array.isArray(value)) {
    if (value.length === 0) {
      out.push(`${pad}${formattedKey}: []`)
      return
    }
    out.push(`${pad}${formattedKey}:`)
    const itemPad = ' '.repeat(indent + 2)
    for (const item of value) {
      if (isPlainObject(item)) {
        const entries = Object.entries(item).filter(([, v]) => v !== undefined)
        if (entries.length === 0) {
          out.push(`${itemPad}- {}`)
          continue
        }
        const [firstKey, firstVal] = entries[0]
        if (isPlainObject(firstVal) || Array.isArray(firstVal)) {
          out.push(`${itemPad}-`)
          serializeEntry(firstKey, firstVal, indent + 4, out)
        } else {
          out.push(`${itemPad}- ${formatKey(firstKey)}: ${formatScalar(firstVal)}`)
        }
        for (let i = 1; i < entries.length; i += 1) {
          serializeEntry(entries[i][0], entries[i][1], indent + 4, out)
        }
      } else if (Array.isArray(item)) {
        out.push(`${itemPad}- ${JSON.stringify(item)}`)
      } else {
        out.push(`${itemPad}- ${formatScalar(item)}`)
      }
    }
    return
  }

  if (isPlainObject(value)) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined)
    if (entries.length === 0) {
      out.push(`${pad}${formattedKey}: {}`)
      return
    }
    out.push(`${pad}${formattedKey}:`)
    for (const [childKey, childVal] of entries) {
      serializeEntry(childKey, childVal, indent + 2, out)
    }
    return
  }

  out.push(`${pad}${formattedKey}: ${formatScalar(value)}`)
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function asRequiredString(data: Record<string, unknown>, field: string): string {
  const value = data[field]
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`Event frontmatter is missing required string field "${field}"`)
  }
  return value
}

function parseAttendees(raw: unknown): CalendarAttendee[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: CalendarAttendee[] = []
  for (const item of raw) {
    if (!isPlainObject(item) || typeof item.email !== 'string') continue
    const attendee: CalendarAttendee = { email: item.email }
    const name = asOptionalString(item.name)
    const responseStatus = asOptionalString(item.responseStatus)
    const organizer = asOptionalBoolean(item.organizer)
    const self = asOptionalBoolean(item.self)
    const optional = asOptionalBoolean(item.optional)
    if (name !== undefined) attendee.name = name
    if (responseStatus !== undefined) attendee.responseStatus = responseStatus
    if (organizer !== undefined) attendee.organizer = organizer
    if (self !== undefined) attendee.self = self
    if (optional !== undefined) attendee.optional = optional
    out.push(attendee)
  }
  return out
}

function parseRecurrence(raw: unknown): CalendarRecurrence | undefined {
  if (!isPlainObject(raw) || typeof raw.rrule !== 'string') return undefined
  const recurrence: CalendarRecurrence = { rrule: raw.rrule }
  if (Array.isArray(raw.exdates)) {
    recurrence.exdates = raw.exdates.filter((v): v is string => typeof v === 'string')
  }
  if (Array.isArray(raw.rdates)) {
    recurrence.rdates = raw.rdates.filter((v): v is string => typeof v === 'string')
  }
  const timezone = asOptionalString(raw.timezone)
  if (timezone !== undefined) recurrence.timezone = timezone
  return recurrence
}

function parseRemoteMeta(raw: unknown): CalendarEventRemoteMeta | undefined {
  if (!isPlainObject(raw)) return undefined
  const meta: CalendarEventRemoteMeta = {}
  const fields: Array<keyof CalendarEventRemoteMeta> = [
    'provider',
    'serverName',
    'calendarId',
    'eventId',
    'iCalUid',
    'etag',
    'htmlLink',
    'recurringEventId',
    'updatedAt',
    'syncedAt'
  ]
  for (const field of fields) {
    const val = asOptionalString(raw[field])
    if (val !== undefined) meta[field] = val
  }
  return Object.keys(meta).length > 0 ? meta : undefined
}

export function parseEventMarkdown(raw: string): {
  event: CalendarEvent
  extraFrontmatter: Record<string, unknown>
} {
  const normalized = raw.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n') && normalized !== '---') {
    throw new Error('Event markdown is missing opening YAML frontmatter delimiter')
  }

  const afterOpen = normalized.slice(4)
  const lines = afterOpen.split('\n')
  let closeLineIdx = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (/^---[ \t]*$/.test(lines[i])) {
      closeLineIdx = i
      break
    }
  }
  if (closeLineIdx === -1) {
    throw new Error('Event markdown is missing closing YAML frontmatter delimiter')
  }

  const yamlBlock = lines.slice(0, closeLineIdx).join('\n')
  const bodyLines = lines.slice(closeLineIdx + 1)
  if (bodyLines.length > 0 && bodyLines[0] === '') {
    bodyLines.shift()
  }
  const description = bodyLines.join('\n')

  const data = parseYamlObject(yamlBlock)
  const id = asRequiredString(data, 'id')
  const calendarId = asRequiredString(data, 'calendarId')
  const title = typeof data.title === 'string' ? data.title : ''
  const start = asRequiredString(data, 'start')
  const end = asRequiredString(data, 'end')
  const allDay =
    typeof data.allDay === 'boolean' ? data.allDay : isValidDateOnly(start)

  const event: CalendarEvent = {
    id,
    calendarId,
    title,
    start,
    end,
    allDay,
    description
  }

  const timezone = asOptionalString(data.timezone)
  const location = asOptionalString(data.location)
  const status = asOptionalString(data.status) as CalendarEventStatus | undefined
  const attendees = parseAttendees(data.attendees)
  const recurrence = parseRecurrence(data.recurrence)
  const recurringEventId = asOptionalString(data.recurringEventId)
  const remoteRecurringEventId = asOptionalString(data.remoteRecurringEventId)
  const originalStartTime = asOptionalString(data.originalStartTime)
  const remote = parseRemoteMeta(data.remote)
  const createdAt = asOptionalString(data.createdAt)
  const updatedAt = asOptionalString(data.updatedAt)

  if (timezone !== undefined) event.timezone = timezone
  if (location !== undefined) event.location = location
  if (status !== undefined) event.status = status
  if (attendees !== undefined) event.attendees = attendees
  if (recurrence !== undefined) event.recurrence = recurrence
  if (recurringEventId !== undefined) event.recurringEventId = recurringEventId
  if (remoteRecurringEventId !== undefined) {
    event.remoteRecurringEventId = remoteRecurringEventId
  }
  if (originalStartTime !== undefined) event.originalStartTime = originalStartTime
  if (remote !== undefined) event.remote = remote
  if (createdAt !== undefined) event.createdAt = createdAt
  if (updatedAt !== undefined) event.updatedAt = updatedAt

  const extraFrontmatter: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(data)) {
    if (!KNOWN_KEY_SET.has(key)) {
      extraFrontmatter[key] = value
    }
  }

  return { event, extraFrontmatter }
}

export function serializeEventMarkdown(
  event: CalendarEvent,
  extraFrontmatter?: Record<string, unknown>
): string {
  const lines: string[] = []
  const knownValues: Record<(typeof KNOWN_TOP_LEVEL_KEYS)[number], unknown> = {
    id: event.id,
    calendarId: event.calendarId,
    title: event.title,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    timezone: event.timezone,
    location: event.location,
    status: event.status,
    attendees: event.attendees,
    recurrence: event.recurrence,
    recurringEventId: event.recurringEventId,
    remoteRecurringEventId: event.remoteRecurringEventId,
    originalStartTime: event.originalStartTime,
    remote: event.remote,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt
  }

  for (const key of KNOWN_TOP_LEVEL_KEYS) {
    const value = knownValues[key]
    if (value !== undefined) {
      serializeEntry(key, value, 0, lines)
    }
  }

  if (extraFrontmatter) {
    for (const [key, value] of Object.entries(extraFrontmatter)) {
      if (KNOWN_KEY_SET.has(key) || value === undefined) continue
      serializeEntry(key, value, 0, lines)
    }
  }

  const body = event.description ?? ''
  if (body.length === 0) {
    return `---\n${lines.join('\n')}\n---\n`
  }
  return `---\n${lines.join('\n')}\n---\n\n${body}`
}
