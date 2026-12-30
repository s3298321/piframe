/**
 * Pure schedule helpers for daily automatic quote refreshes (default 20:00 CET / Europe/Paris).
 */

import type { QuoteRefreshSchedule, QuoteRefreshStatus } from './types'

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

export function isValidScheduleTime(time: string): boolean {
  return TIME_RE.test(time.trim())
}

export function isValidTimeZone(timeZone: string): boolean {
  const tz = timeZone.trim()
  if (!tz) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date(0))
    return true
  } catch {
    return false
  }
}

export function getLocalDateAndTimeInZone(
  now: Date,
  timeZone: string
): { localDate: string; localTime: string } {
  const tz = isValidTimeZone(timeZone) ? timeZone.trim() : 'Europe/Paris'
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(now)

  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '00'

  const year = get('year')
  const month = get('month')
  const day = get('day')
  const rawHour = get('hour')
  const hour = rawHour === '24' ? '00' : rawHour.padStart(2, '0')
  const minute = get('minute').padStart(2, '0')

  return {
    localDate: `${year}-${month}-${day}`,
    localTime: `${hour}:${minute}`
  }
}

export function isScheduledQuoteRefreshDue(
  schedule: QuoteRefreshSchedule,
  status: QuoteRefreshStatus,
  now: Date
): { due: boolean; slotDate: string; localTime: string } {
  const time = isValidScheduleTime(schedule.time) ? schedule.time.trim() : '20:00'
  const { localDate, localTime } = getLocalDateAndTimeInZone(now, schedule.timezone)
  if (!schedule.enabled) {
    return { due: false, slotDate: localDate, localTime }
  }
  const due = localTime >= time && status.lastScheduledSlot !== localDate
  return { due, slotDate: localDate, localTime }
}
