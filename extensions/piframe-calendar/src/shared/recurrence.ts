/**
 * Zero-dependency RFC 5545 RRULE subset validator and occurrence expander.
 *
 * Supports: FREQ (DAILY|WEEKLY|MONTHLY|YEARLY), INTERVAL, COUNT, UNTIL,
 * BYDAY (with optional ordinals like 2TU, -1FR), BYMONTHDAY (positive/negative),
 * BYMONTH, BYSETPOS, WKST, exdates, and detached exception replacement by
 * originalStartTime.
 */

import {
  MS_PER_DAY,
  addDaysDateOnly,
  daysInMonthUtc,
  eventOverlapsRange,
  formatUtcMsToDateOnly,
  isValidDateOnly,
  isValidIsoDateTime,
  parseDateOnlyToUtcMs,
  parseEventBoundMs,
  parseIsoDateTimeToMs
} from './dates'
import type { CalendarEvent, CalendarOccurrence } from './types'

const VALID_FREQS = new Set(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const)
type RruleFreq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'

const WEEKDAY_TO_INDEX: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6
}

const BYDAY_TOKEN_RE = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/
const UNTIL_DATE_RE = /^(\d{4})(\d{2})(\d{2})$/
const UNTIL_DATETIME_RE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/
const ISO_PARTS_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/

interface ByDayEntry {
  weekday: number
  ordinal: number | null
}

interface ParsedRrule {
  freq: RruleFreq
  interval: number
  count: number | null
  untilMs: number | null
  byDay: ByDayEntry[]
  byMonthDay: number[]
  byMonth: number[]
  bySetPos: number[]
  wkst: number
}

interface DateYmd {
  year: number
  month: number // 1..12
  day: number // 1..31
}

interface TimedTemplate {
  hour: number
  minute: number
  second: number
  millisecond: number
  hasSeconds: boolean
  fraction: string
  tzSuffix: string
  offsetMs: number
}

const DEFAULT_MAX_OCCURRENCES = 500
const MAX_RULE_ITERATIONS = 20_000

function parseUntilMs(raw: string): number {
  const dMatch = UNTIL_DATE_RE.exec(raw)
  if (dMatch) {
    const iso = `${dMatch[1]}-${dMatch[2]}-${dMatch[3]}`
    if (!isValidDateOnly(iso)) {
      throw new Error(`Invalid RRULE UNTIL date: "${raw}"`)
    }
    return parseDateOnlyToUtcMs(iso) + MS_PER_DAY - 1
  }
  const dtMatch = UNTIL_DATETIME_RE.exec(raw)
  if (dtMatch) {
    const iso = `${dtMatch[1]}-${dtMatch[2]}-${dtMatch[3]}T${dtMatch[4]}:${dtMatch[5]}:${dtMatch[6]}${dtMatch[7] ?? 'Z'}`
    if (!isValidIsoDateTime(iso)) {
      throw new Error(`Invalid RRULE UNTIL date-time: "${raw}"`)
    }
    return parseIsoDateTimeToMs(iso)
  }
  if (isValidDateOnly(raw)) {
    return parseDateOnlyToUtcMs(raw) + MS_PER_DAY - 1
  }
  if (isValidIsoDateTime(raw)) {
    return parseIsoDateTimeToMs(raw)
  }
  throw new Error(`Invalid RRULE UNTIL value: "${raw}"`)
}

function parseIntList(
  raw: string,
  field: string,
  min: number,
  max: number,
  allowZero: boolean
): number[] {
  const parts = raw.split(',')
  const out: number[] = []
  for (const part of parts) {
    if (!/^[+-]?\d+$/.test(part)) {
      throw new Error(`Invalid RRULE ${field} value: "${part}"`)
    }
    const n = Number(part)
    if ((!allowZero && n === 0) || n < min || n > max) {
      throw new Error(`RRULE ${field} value out of range: ${n}`)
    }
    out.push(n)
  }
  return out
}

function parseRruleInternal(rrule: string): ParsedRrule {
  const trimmed = rrule.trim().replace(/^RRULE:/i, '')
  if (!trimmed) {
    throw new Error('RRULE must not be empty')
  }

  let freq: RruleFreq | null = null
  let interval = 1
  let count: number | null = null
  let untilMs: number | null = null
  const byDay: ByDayEntry[] = []
  let byMonthDay: number[] = []
  let byMonth: number[] = []
  let bySetPos: number[] = []
  let wkst = 1 // MO

  for (const segment of trimmed.split(';')) {
    if (!segment) continue
    const eqIdx = segment.indexOf('=')
    if (eqIdx === -1) {
      throw new Error(`Malformed RRULE segment: "${segment}"`)
    }
    const key = segment.slice(0, eqIdx).trim().toUpperCase()
    const value = segment.slice(eqIdx + 1).trim().toUpperCase()
    if (!value) {
      throw new Error(`Empty value for RRULE key "${key}"`)
    }

    switch (key) {
      case 'FREQ': {
        if (!VALID_FREQS.has(value as RruleFreq)) {
          throw new Error(`Unsupported RRULE FREQ: "${value}"`)
        }
        freq = value as RruleFreq
        break
      }
      case 'INTERVAL': {
        if (!/^-?\d+$/.test(value)) {
          throw new Error(`Invalid RRULE INTERVAL: "${value}"`)
        }
        interval = Number(value)
        if (!Number.isInteger(interval) || interval <= 0) {
          throw new Error(`RRULE INTERVAL must be a positive integer, got ${value}`)
        }
        break
      }
      case 'COUNT': {
        if (!/^-?\d+$/.test(value)) {
          throw new Error(`Invalid RRULE COUNT: "${value}"`)
        }
        count = Number(value)
        if (!Number.isInteger(count) || count <= 0) {
          throw new Error(`RRULE COUNT must be a positive integer, got ${value}`)
        }
        break
      }
      case 'UNTIL': {
        untilMs = parseUntilMs(value)
        break
      }
      case 'BYDAY': {
        for (const token of value.split(',')) {
          const match = BYDAY_TOKEN_RE.exec(token)
          if (!match) {
            throw new Error(`Invalid RRULE BYDAY token: "${token}"`)
          }
          const ordinal = match[1] ? Number(match[1]) : null
          if (ordinal !== null && (ordinal === 0 || ordinal < -53 || ordinal > 53)) {
            throw new Error(`RRULE BYDAY ordinal out of range: ${ordinal}`)
          }
          byDay.push({ weekday: WEEKDAY_TO_INDEX[match[2]], ordinal })
        }
        break
      }
      case 'BYMONTHDAY': {
        byMonthDay = parseIntList(value, 'BYMONTHDAY', -31, 31, false)
        break
      }
      case 'BYMONTH': {
        byMonth = parseIntList(value, 'BYMONTH', 1, 12, false)
        break
      }
      case 'BYSETPOS': {
        bySetPos = parseIntList(value, 'BYSETPOS', -366, 366, false)
        break
      }
      case 'WKST': {
        if (!(value in WEEKDAY_TO_INDEX)) {
          throw new Error(`Invalid RRULE WKST value: "${value}"`)
        }
        wkst = WEEKDAY_TO_INDEX[value]
        break
      }
      default:
        throw new Error(`Unsupported RRULE key: "${key}"`)
    }
  }

  if (!freq) {
    throw new Error('RRULE is missing required FREQ key')
  }

  return {
    freq,
    interval,
    count,
    untilMs,
    byDay,
    byMonthDay,
    byMonth,
    bySetPos,
    wkst
  }
}

export function validateRrule(rrule: string): void {
  parseRruleInternal(rrule)
}

function parseTzOffsetMs(tzSuffix: string): number {
  if (!tzSuffix || tzSuffix === 'Z') return 0
  const sign = tzSuffix[0] === '-' ? -1 : 1
  const hours = Number(tzSuffix.slice(1, 3))
  const minutes = Number(tzSuffix.slice(4, 6))
  return sign * (hours * 60 + minutes) * 60_000
}

function parseTimedTemplate(iso: string): TimedTemplate {
  const match = ISO_PARTS_RE.exec(iso)
  if (!match) {
    throw new Error(`Invalid ISO date-time string: "${iso}"`)
  }
  const hour = Number(match[4])
  const minute = Number(match[5])
  const hasSeconds = match[6] !== undefined
  const second = hasSeconds ? Number(match[6]) : 0
  const fraction = match[7] ?? ''
  const millisecond = fraction ? Math.round(Number(`0${fraction}`) * 1000) : 0
  const tzSuffix = match[8] ?? ''
  return {
    hour,
    minute,
    second,
    millisecond,
    hasSeconds,
    fraction,
    tzSuffix,
    offsetMs: parseTzOffsetMs(tzSuffix)
  }
}

function formatTimedFromMs(utcMs: number, template: TimedTemplate): string {
  const shifted = new Date(utcMs + template.offsetMs)
  const year = String(shifted.getUTCFullYear()).padStart(4, '0')
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const day = String(shifted.getUTCDate()).padStart(2, '0')
  const hour = String(shifted.getUTCHours()).padStart(2, '0')
  const minute = String(shifted.getUTCMinutes()).padStart(2, '0')
  if (!template.hasSeconds) {
    return `${year}-${month}-${day}T${hour}:${minute}${template.tzSuffix}`
  }
  const second = String(shifted.getUTCSeconds()).padStart(2, '0')
  return `${year}-${month}-${day}T${hour}:${minute}:${second}${template.fraction}${template.tzSuffix}`
}

function ymdToUtcDayMs(ymd: DateYmd): number {
  return Date.UTC(ymd.year, ymd.month - 1, ymd.day)
}

function utcDayMsToYmd(ms: number): DateYmd {
  const d = new Date(ms)
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate()
  }
}

function compareYmd(a: DateYmd, b: DateYmd): number {
  if (a.year !== b.year) return a.year - b.year
  if (a.month !== b.month) return a.month - b.month
  return a.day - b.day
}

function dedupeAndSortYmd(dates: DateYmd[]): DateYmd[] {
  const seen = new Set<number>()
  const out: Array<{ ymd: DateYmd; ms: number }> = []
  for (const ymd of dates) {
    const dim = daysInMonthUtc(ymd.year, ymd.month)
    if (ymd.day < 1 || ymd.day > dim) continue
    const ms = ymdToUtcDayMs(ymd)
    if (seen.has(ms)) continue
    seen.add(ms)
    out.push({ ymd, ms })
  }
  out.sort((a, b) => a.ms - b.ms)
  return out.map((item) => item.ymd)
}

function applyBySetPos(dates: DateYmd[], bySetPos: number[]): DateYmd[] {
  if (bySetPos.length === 0) return dates
  const len = dates.length
  const picked = new Set<number>()
  for (const pos of bySetPos) {
    const idx = pos > 0 ? pos - 1 : len + pos
    if (idx >= 0 && idx < len) {
      picked.add(idx)
    }
  }
  return Array.from(picked)
    .sort((a, b) => a - b)
    .map((idx) => dates[idx])
}

function expandMonthByDay(year: number, month: number, byDay: ByDayEntry[]): number[] {
  const dim = daysInMonthUtc(year, month)
  const daysByWeekday = new Map<number, number[]>()
  for (let d = 1; d <= dim; d += 1) {
    const wd = new Date(Date.UTC(year, month - 1, d)).getUTCDay()
    let list = daysByWeekday.get(wd)
    if (!list) {
      list = []
      daysByWeekday.set(wd, list)
    }
    list.push(d)
  }

  const days: number[] = []
  for (const entry of byDay) {
    const matching = daysByWeekday.get(entry.weekday) ?? []
    if (entry.ordinal === null) {
      days.push(...matching)
    } else if (entry.ordinal > 0) {
      const idx = entry.ordinal - 1
      if (idx < matching.length) days.push(matching[idx])
    } else {
      const idx = matching.length + entry.ordinal
      if (idx >= 0) days.push(matching[idx])
    }
  }
  return days
}

function expandMonthByMonthDay(year: number, month: number, byMonthDay: number[]): number[] {
  const dim = daysInMonthUtc(year, month)
  const days: number[] = []
  for (const md of byMonthDay) {
    const resolved = md > 0 ? md : dim + 1 + md
    if (resolved >= 1 && resolved <= dim) {
      days.push(resolved)
    }
  }
  return days
}

function expandMonthCandidates(year: number, month: number, rule: ParsedRrule, fallbackDay: number): DateYmd[] {
  const hasByDay = rule.byDay.length > 0
  const hasByMonthDay = rule.byMonthDay.length > 0
  let dayNumbers: number[]

  if (hasByDay && hasByMonthDay) {
    const daySet = new Set(expandMonthByDay(year, month, rule.byDay))
    dayNumbers = expandMonthByMonthDay(year, month, rule.byMonthDay).filter((d) => daySet.has(d))
  } else if (hasByDay) {
    dayNumbers = expandMonthByDay(year, month, rule.byDay)
  } else if (hasByMonthDay) {
    dayNumbers = expandMonthByMonthDay(year, month, rule.byMonthDay)
  } else {
    dayNumbers = [fallbackDay]
  }

  return dedupeAndSortYmd(dayNumbers.map((day) => ({ year, month, day })))
}

function expandYearCandidates(year: number, rule: ParsedRrule, dtstart: DateYmd): DateYmd[] {
  const hasByMonth = rule.byMonth.length > 0
  const hasByDay = rule.byDay.length > 0
  const hasByMonthDay = rule.byMonthDay.length > 0
  const months = hasByMonth ? Array.from(new Set(rule.byMonth)).sort((a, b) => a - b) : [dtstart.month]

  if (hasByDay && !hasByMonth) {
    // Handle ordinals across the full year when BYMONTH is omitted.
    const daysByWeekday = new Map<number, DateYmd[]>()
    const startMs = Date.UTC(year, 0, 1)
    const endMs = Date.UTC(year + 1, 0, 1)
    for (let ms = startMs; ms < endMs; ms += MS_PER_DAY) {
      const wd = new Date(ms).getUTCDay()
      const ymd = utcDayMsToYmd(ms)
      let list = daysByWeekday.get(wd)
      if (!list) {
        list = []
        daysByWeekday.set(wd, list)
      }
      list.push(ymd)
    }

    const picked: DateYmd[] = []
    for (const entry of rule.byDay) {
      const matching = daysByWeekday.get(entry.weekday) ?? []
      if (entry.ordinal === null) {
        picked.push(...matching)
      } else if (entry.ordinal > 0) {
        const idx = entry.ordinal - 1
        if (idx < matching.length) picked.push(matching[idx])
      } else {
        const idx = matching.length + entry.ordinal
        if (idx >= 0) picked.push(matching[idx])
      }
    }

    let result = dedupeAndSortYmd(picked)
    if (hasByMonthDay) {
      result = result.filter((ymd) =>
        expandMonthByMonthDay(ymd.year, ymd.month, rule.byMonthDay).includes(ymd.day)
      )
    }
    return applyBySetPos(result, rule.bySetPos)
  }

  if (hasByMonthDay && !hasByMonth) {
    const collected: DateYmd[] = []
    for (let month = 1; month <= 12; month += 1) {
      collected.push(...expandMonthCandidates(year, month, rule, dtstart.day))
    }
    return applyBySetPos(dedupeAndSortYmd(collected), rule.bySetPos)
  }

  const collected: DateYmd[] = []
  for (const month of months) {
    collected.push(...expandMonthCandidates(year, month, rule, dtstart.day))
  }
  return applyBySetPos(dedupeAndSortYmd(collected), rule.bySetPos)
}

function buildExdateMatchers(exdates: string[] | undefined, allDay: boolean): {
  exact: Set<string>
  ms: Set<number>
} {
  const exact = new Set<string>()
  const ms = new Set<number>()
  if (!exdates) return { exact, ms }
  for (const raw of exdates) {
    exact.add(raw)
    if (allDay) {
      if (isValidDateOnly(raw)) {
        ms.add(parseDateOnlyToUtcMs(raw))
      }
    } else if (isValidIsoDateTime(raw)) {
      ms.add(parseIsoDateTimeToMs(raw))
    } else if (isValidDateOnly(raw)) {
      exact.add(raw)
    }
  }
  return { exact, ms }
}

function findException(
  exceptions: Map<string, CalendarEvent> | undefined,
  canonicalMap: Map<number, { key: string; event: CalendarEvent }>,
  occStartStr: string,
  occStartMs: number
): { key: string; event: CalendarEvent } | null {
  if (!exceptions || exceptions.size === 0) return null
  const direct = exceptions.get(occStartStr)
  if (direct) return { key: occStartStr, event: direct }
  return canonicalMap.get(occStartMs) ?? null
}

function makeOccurrence(
  master: CalendarEvent,
  effective: CalendarEvent,
  originalStart: string,
  isRecurring: boolean,
  isException: boolean
): CalendarOccurrence {
  const startMs = parseEventBoundMs(effective.start, effective.allDay)
  let endMs = parseEventBoundMs(effective.end, effective.allDay)
  if (effective.allDay && endMs <= startMs) {
    endMs = startMs + MS_PER_DAY
  }
  return {
    occurrenceId: isRecurring ? `${master.id}::${originalStart}` : master.id,
    eventId: effective.id,
    masterEventId: master.id,
    calendarId: effective.calendarId,
    start: effective.start,
    end: effective.end,
    startMs,
    endMs,
    originalStart,
    allDay: effective.allDay,
    isRecurring,
    isException,
    event: effective
  }
}

export function expandEventOccurrences(
  event: CalendarEvent,
  rangeStartMs: number,
  rangeEndMs: number,
  exceptionsByOriginalStart?: Map<string, CalendarEvent>,
  maxOccurrences = DEFAULT_MAX_OCCURRENCES
): CalendarOccurrence[] {
  if (maxOccurrences <= 0) return []

  if (!event.recurrence?.rrule) {
    if (!eventOverlapsRange(event.start, event.end, event.allDay, rangeStartMs, rangeEndMs)) {
      return []
    }
    return [makeOccurrence(event, event, event.start, false, false)]
  }

  const rule = parseRruleInternal(event.recurrence.rrule)
  const masterStartMs = parseEventBoundMs(event.start, event.allDay)
  let masterEndMs = parseEventBoundMs(event.end, event.allDay)
  if (event.allDay && masterEndMs <= masterStartMs) {
    masterEndMs = masterStartMs + MS_PER_DAY
  }
  const durationMs = Math.max(0, masterEndMs - masterStartMs)
  const allDayDurationDays = event.allDay ? Math.max(1, Math.round(durationMs / MS_PER_DAY)) : 0

  const timedTemplate = event.allDay ? null : parseTimedTemplate(event.start)
  const dtstartYmd = event.allDay
    ? utcDayMsToYmd(masterStartMs)
    : utcDayMsToYmd(masterStartMs + timedTemplate!.offsetMs)

  const exdates = buildExdateMatchers(event.recurrence.exdates, event.allDay)
  const exceptionByMs = new Map<number, { key: string; event: CalendarEvent }>()
  if (exceptionsByOriginalStart) {
    for (const [key, exEvent] of exceptionsByOriginalStart.entries()) {
      try {
        const ms = parseEventBoundMs(key, event.allDay)
        exceptionByMs.set(ms, { key, event: exEvent })
      } catch {
        // Ignore unparseable exception keys for canonical ms lookup.
      }
    }
  }

  const usedExceptionKeys = new Set<string>()
  const occurrences: CalendarOccurrence[] = []
  let generatedCount = 0
  let step = 0
  let stop = false

  const candidateToStartMs = (ymd: DateYmd): number => {
    if (event.allDay) {
      return ymdToUtcDayMs(ymd)
    }
    const localUtcMs = Date.UTC(
      ymd.year,
      ymd.month - 1,
      ymd.day,
      timedTemplate!.hour,
      timedTemplate!.minute,
      timedTemplate!.second,
      timedTemplate!.millisecond
    )
    return localUtcMs - timedTemplate!.offsetMs
  }

  const formatStart = (ymd: DateYmd, startMs: number): string => {
    if (event.allDay) {
      return formatUtcMsToDateOnly(ymdToUtcDayMs(ymd))
    }
    return formatTimedFromMs(startMs, timedTemplate!)
  }

  const formatEnd = (startStr: string, startMs: number): string => {
    if (event.allDay) {
      return addDaysDateOnly(startStr, allDayDurationDays)
    }
    return formatTimedFromMs(startMs + durationMs, timedTemplate!)
  }

  while (!stop && step < MAX_RULE_ITERATIONS) {
    let candidates: DateYmd[] = []

    if (rule.freq === 'DAILY') {
      const baseMs = ymdToUtcDayMs(dtstartYmd) + step * rule.interval * MS_PER_DAY
      const ymd = utcDayMsToYmd(baseMs)
      const monthOk = rule.byMonth.length === 0 || rule.byMonth.includes(ymd.month)
      const monthDayOk =
        rule.byMonthDay.length === 0 ||
        expandMonthByMonthDay(ymd.year, ymd.month, rule.byMonthDay).includes(ymd.day)
      const wd = new Date(baseMs).getUTCDay()
      const dayOk =
        rule.byDay.length === 0 || rule.byDay.some((entry) => entry.weekday === wd)
      if (monthOk && monthDayOk && dayOk) {
        candidates = [ymd]
      }
    } else if (rule.freq === 'WEEKLY') {
      const dtstartMs = ymdToUtcDayMs(dtstartYmd)
      const dtstartWd = new Date(dtstartMs).getUTCDay()
      const daysFromWkst = (dtstartWd - rule.wkst + 7) % 7
      const weekStartMs = dtstartMs - daysFromWkst * MS_PER_DAY + step * rule.interval * 7 * MS_PER_DAY
      const targetWeekdays =
        rule.byDay.length > 0
          ? new Set(rule.byDay.map((entry) => entry.weekday))
          : new Set([dtstartWd])

      const weekDates: DateYmd[] = []
      for (let offset = 0; offset < 7; offset += 1) {
        const dayMs = weekStartMs + offset * MS_PER_DAY
        const wd = new Date(dayMs).getUTCDay()
        if (!targetWeekdays.has(wd)) continue
        const ymd = utcDayMsToYmd(dayMs)
        if (rule.byMonth.length > 0 && !rule.byMonth.includes(ymd.month)) continue
        if (
          rule.byMonthDay.length > 0 &&
          !expandMonthByMonthDay(ymd.year, ymd.month, rule.byMonthDay).includes(ymd.day)
        ) {
          continue
        }
        weekDates.push(ymd)
      }
      candidates = applyBySetPos(dedupeAndSortYmd(weekDates), rule.bySetPos)
    } else if (rule.freq === 'MONTHLY') {
      const totalMonths = dtstartYmd.year * 12 + (dtstartYmd.month - 1) + step * rule.interval
      const year = Math.floor(totalMonths / 12)
      const month = (totalMonths % 12) + 1
      if (rule.byMonth.length === 0 || rule.byMonth.includes(month)) {
        candidates = applyBySetPos(
          expandMonthCandidates(year, month, rule, dtstartYmd.day),
          rule.bySetPos
        )
      }
    } else {
      const year = dtstartYmd.year + step * rule.interval
      candidates = expandYearCandidates(year, rule, dtstartYmd)
    }

    for (const ymd of candidates) {
      if (compareYmd(ymd, dtstartYmd) < 0) continue

      const occStartMs = candidateToStartMs(ymd)
      if (rule.untilMs !== null && occStartMs > rule.untilMs) {
        stop = true
        break
      }
      if (occStartMs >= rangeEndMs) {
        stop = true
        break
      }

      generatedCount += 1
      const occStartStr = formatStart(ymd, occStartMs)
      const isExcluded =
        exdates.exact.has(occStartStr) || exdates.ms.has(occStartMs)

      const matchedException = findException(
        exceptionsByOriginalStart,
        exceptionByMs,
        occStartStr,
        occStartMs
      )

      if (matchedException) {
        usedExceptionKeys.add(matchedException.key)
        if (
          eventOverlapsRange(
            matchedException.event.start,
            matchedException.event.end,
            matchedException.event.allDay,
            rangeStartMs,
            rangeEndMs
          )
        ) {
          occurrences.push(
            makeOccurrence(event, matchedException.event, occStartStr, true, true)
          )
        }
      } else if (!isExcluded) {
        const occEndStr = formatEnd(occStartStr, occStartMs)
        if (eventOverlapsRange(occStartStr, occEndStr, event.allDay, rangeStartMs, rangeEndMs)) {
          const instanceEvent: CalendarEvent = {
            ...event,
            start: occStartStr,
            end: occEndStr
          }
          occurrences.push(makeOccurrence(event, instanceEvent, occStartStr, true, false))
        }
      }

      if (occurrences.length >= maxOccurrences) {
        stop = true
        break
      }
      if (rule.count !== null && generatedCount >= rule.count) {
        stop = true
        break
      }
    }

    step += 1

    // Early termination for empty periods past rangeEndMs or untilMs
    if (!stop) {
      let nextPeriodStartMs = 0
      if (rule.freq === 'DAILY') {
        nextPeriodStartMs = ymdToUtcDayMs(dtstartYmd) + step * rule.interval * MS_PER_DAY
      } else if (rule.freq === 'WEEKLY') {
        const dtstartMs = ymdToUtcDayMs(dtstartYmd)
        const daysFromWkst = (new Date(dtstartMs).getUTCDay() - rule.wkst + 7) % 7
        nextPeriodStartMs =
          dtstartMs - daysFromWkst * MS_PER_DAY + step * rule.interval * 7 * MS_PER_DAY
      } else if (rule.freq === 'MONTHLY') {
        const totalMonths = dtstartYmd.year * 12 + (dtstartYmd.month - 1) + step * rule.interval
        const nextYear = Math.floor(totalMonths / 12)
        const nextMonth = (totalMonths % 12) + 1
        nextPeriodStartMs = Date.UTC(nextYear, nextMonth - 1, 1)
      } else {
        nextPeriodStartMs = Date.UTC(dtstartYmd.year + step * rule.interval, 0, 1)
      }
      const nextFloorMs = event.allDay
        ? nextPeriodStartMs
        : nextPeriodStartMs - timedTemplate!.offsetMs
      if (nextFloorMs >= rangeEndMs || (rule.untilMs !== null && nextFloorMs > rule.untilMs)) {
        stop = true
      }
    }
  }

  // Collect detached exceptions moved into this range before applying maxOccurrences
  // so an earlier moved occurrence is not dropped when the rule loop hits the cap.
  if (exceptionsByOriginalStart) {
    for (const [origKey, exEvent] of exceptionsByOriginalStart.entries()) {
      if (usedExceptionKeys.has(origKey)) continue
      if (eventOverlapsRange(exEvent.start, exEvent.end, exEvent.allDay, rangeStartMs, rangeEndMs)) {
        occurrences.push(makeOccurrence(event, exEvent, origKey, true, true))
      }
    }
  }

  occurrences.sort((a, b) => a.startMs - b.startMs)
  return occurrences.length > maxOccurrences
    ? occurrences.slice(0, maxOccurrences)
    : occurrences
}
