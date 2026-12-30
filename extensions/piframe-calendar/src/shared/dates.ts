/**
 * Zero-dependency date/time validation, bucketing, range-overlap, and slug helpers
 * shared across main, sync engine, Pi tools, and renderer.
 */

export const MS_PER_DAY = 86_400_000

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const ISO_DATE_TIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|([+-])(\d{2}):(\d{2}))?$/
const MONTH_PREFIX_RE = /^(\d{4})-(\d{2})(?:$|[-T])/

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

export function daysInMonthUtc(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate()
}

export function isValidDateOnly(s: string): boolean {
  if (typeof s !== 'string') return false
  const match = DATE_ONLY_RE.exec(s)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const ms = Date.UTC(year, month - 1, day)
  const d = new Date(ms)
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  )
}

function parseIsoDateTimeParts(s: string): {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  millisecond: number
  offsetMs: number
} | null {
  if (typeof s !== 'string') return null
  const match = ISO_DATE_TIME_RE.exec(s)
  if (!match) return null
  const datePart = `${match[1]}-${match[2]}-${match[3]}`
  if (!isValidDateOnly(datePart)) return null
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = match[6] ? Number(match[6]) : 0
  if (hour > 23 || minute > 59 || second > 59) return null
  let offsetMs = 0
  if (match[9] && match[10] && match[11]) {
    const offHour = Number(match[10])
    const offMin = Number(match[11])
    if (offHour > 23 || offMin > 59) return null
    const sign = match[9] === '-' ? -1 : 1
    offsetMs = sign * (offHour * 60 + offMin) * 60_000
  }
  const millisecond = match[7] ? Math.round(Number(`0.${match[7]}`) * 1000) : 0
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour,
    minute,
    second,
    millisecond,
    offsetMs
  }
}

export function isValidIsoDateTime(s: string): boolean {
  return parseIsoDateTimeParts(s) !== null
}

/**
 * Parses an ISO 8601 date-time string to epoch ms without host-local timezone drift.
 * Timezone-less (floating) ISO strings are interpreted consistently using explicit
 * `Date.UTC(...)` wall-clock components (`offsetMs = 0`).
 */
export function parseIsoDateTimeToMs(s: string): number {
  const parts = parseIsoDateTimeParts(s)
  if (!parts) {
    throw new Error(`Invalid ISO date-time string: "${s}"`)
  }
  return (
    Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
      parts.millisecond
    ) - parts.offsetMs
  )
}

export function parseDateOnlyToUtcMs(yyyyMmDd: string): number {
  if (!isValidDateOnly(yyyyMmDd)) {
    throw new Error(`Invalid date-only string: "${yyyyMmDd}"`)
  }
  const match = DATE_ONLY_RE.exec(yyyyMmDd)!
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
}

export function formatUtcMsToDateOnly(ms: number): string {
  const d = new Date(ms)
  const year = String(d.getUTCFullYear()).padStart(4, '0')
  const month = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function addDaysDateOnly(yyyyMmDd: string, days: number): string {
  if (!Number.isInteger(days)) {
    throw new Error(`Expected integer day offset, got: ${days}`)
  }
  const baseMs = parseDateOnlyToUtcMs(yyyyMmDd)
  return formatUtcMsToDateOnly(baseMs + days * MS_PER_DAY)
}

export function parseEventBoundMs(value: string, allDay: boolean): number {
  if (allDay) {
    return parseDateOnlyToUtcMs(value)
  }
  return parseIsoDateTimeToMs(value)
}

export function getEventMonthBucket(start: string, allDay: boolean): string {
  if (allDay) {
    if (!isValidDateOnly(start)) {
      throw new Error(`Invalid all-day start date: "${start}"`)
    }
    return start.slice(0, 7)
  }
  const match = MONTH_PREFIX_RE.exec(start)
  if (!match) {
    throw new Error(`Invalid event start timestamp: "${start}"`)
  }
  const month = Number(match[2])
  if (month < 1 || month > 12) {
    throw new Error(`Invalid event start month in: "${start}"`)
  }
  return `${match[1]}-${match[2]}`
}

/**
 * Checks whether an event overlaps the half-open interval `[rangeStartMs, rangeEndMs)`.
 * All-day events use an exclusive end date (`YYYY-MM-DD`) anchored at UTC midnight.
 */
export function eventOverlapsRange(
  start: string,
  end: string,
  allDay: boolean,
  rangeStartMs: number,
  rangeEndMs: number
): boolean {
  const startMs = parseEventBoundMs(start, allDay)
  let endMs = parseEventBoundMs(end, allDay)
  if (allDay && endMs <= startMs) {
    endMs = startMs + MS_PER_DAY
  }
  if (endMs === startMs) {
    return startMs >= rangeStartMs && startMs < rangeEndMs
  }
  return startMs < rangeEndMs && endMs > rangeStartMs
}

export function slugifyTitle(title: string): string {
  const normalized = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '')
  return normalized || 'event'
}
