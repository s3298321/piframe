import type { TacticalAction, TacticalActionStatus } from '../shared/types'

export type TacticalActionUrgency = 'green' | 'yellow' | 'red'

export const ACTION_STATUS_OPTIONS: readonly { value: TacticalActionStatus; label: string }[] = [
  { value: 'planned', label: 'Planned' },
  { value: 'done', label: 'Done' },
  { value: 'cancelled', label: 'Cancelled' }
] as const

const DAY_MS = 24 * 60 * 60 * 1000
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/

function isValidLocalDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const check = new Date(year, month - 1, day)
  return (
    check.getFullYear() === year &&
    check.getMonth() === month - 1 &&
    check.getDate() === day
  )
}

/**
 * Parses an action's `dueAt` string into local epoch milliseconds:
 * - Date-only (`YYYY-MM-DD`) evaluates at local end-of-day (`23:59:59.999`) so
 *   yesterday or earlier is past (red), today is <24h (yellow), and tomorrow+ is future (green).
 * - Datetime (`YYYY-MM-DDTHH:mm`) evaluates at that exact local minute.
 */
export function parseActionDueMs(dueAt: string | null | undefined): number | null {
  if (!dueAt) return null
  const trimmed = dueAt.trim()
  if (!trimmed) return null

  const dateMatch = DATE_ONLY_RE.exec(trimmed)
  if (dateMatch) {
    const year = Number(dateMatch[1])
    const month = Number(dateMatch[2])
    const day = Number(dateMatch[3])
    if (!isValidLocalDate(year, month, day)) return null
    return new Date(year, month - 1, day, 23, 59, 59, 999).getTime()
  }

  const dtMatch = DATE_TIME_RE.exec(trimmed)
  if (dtMatch) {
    const year = Number(dtMatch[1])
    const month = Number(dtMatch[2])
    const day = Number(dtMatch[3])
    const hour = Number(dtMatch[4])
    const minute = Number(dtMatch[5])
    if (
      !isValidLocalDate(year, month, day) ||
      hour < 0 ||
      hour > 23 ||
      minute < 0 ||
      minute > 59
    ) {
      return null
    }
    return new Date(year, month - 1, day, hour, minute, 0, 0).getTime()
  }

  return null
}

/**
 * Computes the urgency color for a single action (`null` when not `planned`).
 */
export function evaluateSingleActionUrgency(
  action: Pick<TacticalAction, 'dueAt' | 'status'>,
  nowMs: number = Date.now()
): TacticalActionUrgency | null {
  if (action.status !== 'planned') return null
  if (!action.dueAt) return 'green'
  const dueMs = parseActionDueMs(action.dueAt)
  if (dueMs === null) return 'green'
  const diffMs = dueMs - nowMs
  if (diffMs < 0) return 'red'
  if (diffMs < DAY_MS) return 'yellow'
  return 'green'
}

/**
 * Aggregates urgency across all planned actions of a tactical goal (red > yellow > green).
 * Returns `null` when no planned actions exist.
 */
export function evaluateTacticalActionUrgency(
  actions: readonly Pick<TacticalAction, 'dueAt' | 'status'>[] | undefined,
  nowMs: number = Date.now()
): TacticalActionUrgency | null {
  if (!actions || actions.length === 0) return null
  let result: TacticalActionUrgency | null = null
  for (const action of actions) {
    const urgency = evaluateSingleActionUrgency(action, nowMs)
    if (urgency === 'red') return 'red'
    if (urgency === 'yellow') {
      result = 'yellow'
    } else if (urgency === 'green' && result === null) {
      result = 'green'
    }
  }
  return result
}

export function splitActionDueAt(dueAt: string | null | undefined): { date: string; time: string } {
  if (!dueAt) return { date: '', time: '' }
  const trimmed = dueAt.trim()
  const dtMatch = DATE_TIME_RE.exec(trimmed)
  if (dtMatch) {
    return {
      date: `${dtMatch[1]}-${dtMatch[2]}-${dtMatch[3]}`,
      time: `${dtMatch[4]}:${dtMatch[5]}`
    }
  }
  const dateMatch = DATE_ONLY_RE.exec(trimmed)
  if (dateMatch) {
    return { date: trimmed, time: '' }
  }
  return { date: '', time: '' }
}

export function combineActionDueAt(date: string, time: string): string | null {
  const cleanDate = date.trim()
  if (!cleanDate) return null
  const cleanTime = time.trim()
  if (!cleanTime) return cleanDate
  return `${cleanDate}T${cleanTime}`
}

export function formatActionDueAt(dueAt: string | null | undefined): string {
  if (!dueAt) return ''
  const trimmed = dueAt.trim()
  const dtMatch = DATE_TIME_RE.exec(trimmed)
  if (dtMatch) {
    return `${dtMatch[1]}-${dtMatch[2]}-${dtMatch[3]} ${dtMatch[4]}:${dtMatch[5]}`
  }
  return trimmed
}

export function urgencyLabel(urgency: TacticalActionUrgency): string {
  if (urgency === 'red') return 'Planned action overdue'
  if (urgency === 'yellow') return 'Planned action due within 24 hours'
  return 'Planned action scheduled'
}
