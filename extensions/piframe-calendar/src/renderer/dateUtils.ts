/**
 * Pure renderer date/time, grid, formatting, and overlap-layout helpers.
 * Builds directly on `src/shared/dates.ts` without host-local DST off-by-one drift.
 */

import {
  MS_PER_DAY,
  addDaysDateOnly,
  daysInMonthUtc,
  isValidDateOnly,
  parseDateOnlyToUtcMs
} from '../shared/dates'
import type { CalendarOccurrence, CalendarViewMode } from '../shared/types'

export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const
export const WEEKDAY_INITIAL = ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as const
export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
] as const

export const CALENDAR_COLORS = [
  '#5ea8ff',
  '#78bd91',
  '#f1be58',
  '#f08f88',
  '#b898ff',
  '#4d9abf',
  '#d489c8',
  '#8fa3ad'
] as const

export function getTodayDateOnly(now = new Date()): string {
  const y = String(now.getFullYear()).padStart(4, '0')
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function extractDateOnly(value: string): string {
  if (isValidDateOnly(value)) return value
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value)
  if (match && isValidDateOnly(match[1])) return match[1]
  return getTodayDateOnly()
}

export function parseYmdParts(dateStr: string): { year: number; month: number; day: number } {
  const safe = extractDateOnly(dateStr)
  return {
    year: Number(safe.slice(0, 4)),
    month: Number(safe.slice(5, 7)),
    day: Number(safe.slice(8, 10))
  }
}

export function getDayOfWeek(dateStr: string): number {
  return new Date(parseDateOnlyToUtcMs(extractDateOnly(dateStr))).getUTCDay()
}

export function getWeekdayOrder(weekStartsOn: number): number[] {
  const start = ((weekStartsOn % 7) + 7) % 7
  return Array.from({ length: 7 }, (_, i) => (start + i) % 7)
}

export function getWeekStartDate(dateStr: string, weekStartsOn: number): string {
  const safe = extractDateOnly(dateStr)
  const dow = getDayOfWeek(safe)
  const offset = (dow - (((weekStartsOn % 7) + 7) % 7) + 7) % 7
  return addDaysDateOnly(safe, -offset)
}

export function getWeekDates(anchorDate: string, weekStartsOn: number): string[] {
  const start = getWeekStartDate(anchorDate, weekStartsOn)
  return Array.from({ length: 7 }, (_, i) => addDaysDateOnly(start, i))
}

export function getMonthGridDates(anchorDate: string, weekStartsOn: number): string[] {
  const { year, month } = parseYmdParts(anchorDate)
  const firstOfMonth = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`
  const gridStart = getWeekStartDate(firstOfMonth, weekStartsOn)
  const dim = daysInMonthUtc(year, month)
  const lastOfMonth = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(dim).padStart(2, '0')}`
  const totalDays = Math.round((parseDateOnlyToUtcMs(lastOfMonth) - parseDateOnlyToUtcMs(gridStart)) / MS_PER_DAY) + 1
  const rowCount = Math.max(5, Math.ceil(totalDays / 7))
  return Array.from({ length: rowCount * 7 }, (_, i) => addDaysDateOnly(gridStart, i))
}

export function getIsoWeekNumber(dateStr: string): number {
  const d = new Date(parseDateOnlyToUtcMs(extractDateOnly(dateStr)))
  const day = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1))
  return Math.ceil(((d.getTime() - yearStart.getTime()) / MS_PER_DAY + 1) / 7)
}

export function shiftMonth(dateStr: string, deltaMonths: number): string {
  const { year, month, day } = parseYmdParts(dateStr)
  const total = year * 12 + (month - 1) + deltaMonths
  const nextYear = Math.floor(total / 12)
  const nextMonth = ((total % 12) + 12) % 12 + 1
  const clampedDay = Math.min(day, daysInMonthUtc(nextYear, nextMonth))
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`
}

export function shiftAnchorDate(
  anchorDate: string,
  view: CalendarViewMode,
  direction: -1 | 1
): string {
  const safe = extractDateOnly(anchorDate)
  if (view === 'month') return shiftMonth(safe, direction)
  if (view === 'week') return addDaysDateOnly(safe, direction * 7)
  if (view === 'agenda') return addDaysDateOnly(safe, direction * 30)
  return addDaysDateOnly(safe, direction)
}

export function getVisibleRange(
  view: CalendarViewMode,
  anchorDate: string,
  weekStartsOn: number
): { start: string; end: string } {
  const safe = extractDateOnly(anchorDate)
  if (view === 'month') {
    const grid = getMonthGridDates(safe, weekStartsOn)
    return {
      start: `${grid[0]}T00:00:00`,
      end: `${addDaysDateOnly(grid[grid.length - 1], 1)}T00:00:00`
    }
  }
  if (view === 'week') {
    const week = getWeekDates(safe, weekStartsOn)
    return {
      start: `${week[0]}T00:00:00`,
      end: `${addDaysDateOnly(week[6], 1)}T00:00:00`
    }
  }
  if (view === 'day') {
    return {
      start: `${safe}T00:00:00`,
      end: `${addDaysDateOnly(safe, 1)}T00:00:00`
    }
  }
  return {
    start: `${safe}T00:00:00`,
    end: `${addDaysDateOnly(safe, 30)}T00:00:00`
  }
}

export function formatMonthYear(dateStr: string): string {
  const { year, month } = parseYmdParts(dateStr)
  return `${MONTH_NAMES[month - 1]} ${year}`
}

export function formatDateHeading(dateStr: string): string {
  const { year, month, day } = parseYmdParts(dateStr)
  const dow = getDayOfWeek(dateStr)
  return `${WEEKDAY_SHORT[dow]}, ${MONTH_NAMES[month - 1].slice(0, 3)} ${day}, ${year}`
}

export function formatPeriodLabel(
  view: CalendarViewMode,
  anchorDate: string,
  weekStartsOn: number
): string {
  if (view === 'month') {
    return formatMonthYear(anchorDate)
  }
  if (view === 'day') {
    return formatDateHeading(anchorDate)
  }
  if (view === 'week') {
    const week = getWeekDates(anchorDate, weekStartsOn)
    const startParts = parseYmdParts(week[0])
    const endParts = parseYmdParts(week[6])
    const startMonth = MONTH_NAMES[startParts.month - 1].slice(0, 3)
    const endMonth = MONTH_NAMES[endParts.month - 1].slice(0, 3)
    if (startParts.year === endParts.year && startParts.month === endParts.month) {
      return `${startMonth} ${startParts.day}–${endParts.day}, ${startParts.year}`
    }
    if (startParts.year === endParts.year) {
      return `${startMonth} ${startParts.day} – ${endMonth} ${endParts.day}, ${startParts.year}`
    }
    return `${startMonth} ${startParts.day}, ${startParts.year} – ${endMonth} ${endParts.day}, ${endParts.year}`
  }
  const end = addDaysDateOnly(extractDateOnly(anchorDate), 30)
  const s = parseYmdParts(anchorDate)
  const e = parseYmdParts(end)
  return `${MONTH_NAMES[s.month - 1].slice(0, 3)} ${s.day} – ${MONTH_NAMES[e.month - 1].slice(0, 3)} ${e.day}, ${e.year}`
}

export function formatHourLabel(hour: number, timeFormat: '12h' | '24h' = '24h'): string {
  if (timeFormat === '12h') {
    if (hour === 0) return '12 AM'
    if (hour < 12) return `${hour} AM`
    if (hour === 12) return '12 PM'
    return `${hour - 12} PM`
  }
  return `${String(hour).padStart(2, '0')}:00`
}

export function extractTimeParts(iso: string): { hour: number; minute: number } {
  const match = /T(\d{2}):(\d{2})/.exec(iso)
  if (!match) return { hour: 0, minute: 0 }
  return {
    hour: Math.min(23, Math.max(0, Number(match[1]))),
    minute: Math.min(59, Math.max(0, Number(match[2])))
  }
}

export function formatTimeFromIso(iso: string, timeFormat: '12h' | '24h' = '24h'): string {
  const { hour, minute } = extractTimeParts(iso)
  if (timeFormat === '12h') {
    const suffix = hour >= 12 ? 'PM' : 'AM'
    const h12 = hour % 12 || 12
    return minute === 0 ? `${h12} ${suffix}` : `${h12}:${String(minute).padStart(2, '0')} ${suffix}`
  }
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

export function formatOccurrenceTimeRange(
  occ: CalendarOccurrence,
  timeFormat: '12h' | '24h' = '24h'
): string {
  if (occ.allDay) return 'All day'
  return `${formatTimeFromIso(occ.start, timeFormat)} – ${formatTimeFromIso(occ.end, timeFormat)}`
}

export function occurrenceOverlapsDate(occ: CalendarOccurrence, dateStr: string): boolean {
  const target = extractDateOnly(dateStr)
  const startDate = extractDateOnly(occ.start)
  const endDate = extractDateOnly(occ.end)
  if (occ.allDay) {
    const effectiveEnd = endDate <= startDate ? addDaysDateOnly(startDate, 1) : endDate
    return startDate <= target && target < effectiveEnd
  }
  if (endDate === startDate) {
    return startDate === target
  }
  const endsAtMidnight = /T00:00(?::00(?:\.0+)?)?(?:Z|[+-]\d{2}:\d{2})?$/.test(occ.end)
  if (endsAtMidnight) {
    return startDate <= target && target < endDate
  }
  return startDate <= target && target <= endDate
}

export function getMinutesOnDate(occ: CalendarOccurrence, dateStr: string): {
  startMin: number
  endMin: number
} {
  const target = extractDateOnly(dateStr)
  const startDate = extractDateOnly(occ.start)
  const endDate = extractDateOnly(occ.end)
  const startParts = extractTimeParts(occ.start)
  const endParts = extractTimeParts(occ.end)

  const startMin = startDate < target ? 0 : startParts.hour * 60 + startParts.minute
  const endMinRaw = endDate > target ? 1440 : endParts.hour * 60 + endParts.minute
  const endMin = Math.max(startMin + 15, Math.min(1440, endMinRaw))
  return { startMin, endMin }
}

export interface PositionedOccurrence {
  occurrence: CalendarOccurrence
  startMin: number
  endMin: number
  col: number
  colCount: number
}

/**
 * Computes non-overlapping horizontal columns for simultaneous timed events on one day.
 */
export function layoutOverlappingEvents(
  occurrences: CalendarOccurrence[],
  dateStr: string
): PositionedOccurrence[] {
  const timed = occurrences
    .filter((occ) => !occ.allDay)
    .map((occurrence) => {
      const { startMin, endMin } = getMinutesOnDate(occurrence, dateStr)
      return { occurrence, startMin, endMin, col: 0, colCount: 1 }
    })
    .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin)

  let cluster: PositionedOccurrence[] = []
  let clusterEnd = -1
  let columnEnds: number[] = []

  const flushCluster = (): void => {
    const count = Math.max(1, columnEnds.length)
    for (const item of cluster) {
      item.colCount = count
    }
    cluster = []
    columnEnds = []
  }

  for (const item of timed) {
    if (cluster.length > 0 && item.startMin >= clusterEnd) {
      flushCluster()
    }
    let assigned = columnEnds.findIndex((end) => end <= item.startMin)
    if (assigned === -1) {
      assigned = columnEnds.length
      columnEnds.push(item.endMin)
    } else {
      columnEnds[assigned] = item.endMin
    }
    item.col = assigned
    cluster.push(item)
    clusterEnd = Math.max(clusterEnd, item.endMin)
  }

  if (cluster.length > 0) {
    flushCluster()
  }

  return timed
}

export function toDateTimeInputValue(iso: string): string {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})/.exec(iso)
  if (match) return match[1]
  if (isValidDateOnly(iso)) return `${iso}T09:00`
  return `${getTodayDateOnly()}T09:00`
}

export function addMinutesToLocalDateTime(dateTimeLocal: string, minutes: number): string {
  const datePart = extractDateOnly(dateTimeLocal)
  const { hour, minute } = extractTimeParts(dateTimeLocal)
  const baseMs = parseDateOnlyToUtcMs(datePart) + (hour * 60 + minute + minutes) * 60_000
  const d = new Date(baseMs)
  const y = String(d.getUTCFullYear()).padStart(4, '0')
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${y}-${m}-${day}T${hh}:${mm}`
}

export function extractIsoOffsetSuffix(iso: string): string {
  const match = /(Z|[+-]\d{2}:\d{2})$/.exec(iso.trim())
  return match ? match[1] : ''
}

export function isSafeHttpUrl(url: string | null | undefined): url is string {
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim())
}

export function formatIsoForSave(value: string, allDay: boolean, offsetSuffix = ''): string {
  const trimmed = value.trim()
  if (allDay) {
    return extractDateOnly(trimmed)
  }
  if (/(Z|[+-]\d{2}:\d{2})$/.test(trimmed)) {
    return trimmed
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) {
    return `${trimmed}:00${offsetSuffix}`
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(trimmed)) {
    return `${trimmed}${offsetSuffix}`
  }
  return trimmed
}

export function formatRelativeTimestamp(iso: string | null): string {
  if (!iso) return 'Never'
  const parsed = Date.parse(iso)
  if (Number.isNaN(parsed)) return iso
  const diffSec = Math.round((Date.now() - parsed) / 1000)
  if (diffSec < 10) return 'Just now'
  if (diffSec < 60) return `${diffSec}s ago`
  const diffMin = Math.round(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.round(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  return new Date(parsed).toLocaleString()
}
