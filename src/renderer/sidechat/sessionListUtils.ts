import type { PiSessionStatus, PiSessionSummary } from '@shared/types'

export type SessionDateGroupKey = 'today' | 'this_week' | 'this_month' | 'earlier'

export interface SessionDateGroup {
  key: SessionDateGroupKey
  label: string
  sessions: PiSessionSummary[]
}

const MINUTE_MS = 60_000
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
const RELATIVE_MONTH_MS = 30 * DAY_MS

const GROUP_META: ReadonlyArray<{ key: SessionDateGroupKey; label: string }> = [
  { key: 'today', label: 'Today' },
  { key: 'this_week', label: 'This week' },
  { key: 'this_month', label: 'This month' },
  { key: 'earlier', label: 'Earlier' }
]

/** Returns the authoritative ordering/grouping timestamp for a session (last user message, else createdAt). */
export function sessionOrderTimestamp(
  session: Pick<PiSessionSummary, 'lastUserMessageAt' | 'createdAt'>
): number {
  return session.lastUserMessageAt ?? session.createdAt
}

/** True when a session is actively running or waiting on user input. */
export function isSessionActiveStatus(status: PiSessionStatus): boolean {
  return status === 'working' || status === 'awaiting_input'
}

/** Classifies a timestamp into Today, This week (rolling 7d), This month (rolling 30d), or Earlier in local time. */
export function getSessionDateGroup(
  timestampMs: number,
  nowMs: number = Date.now()
): SessionDateGroupKey {
  const nowDate = new Date(nowMs)
  const startOfToday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate()
  ).getTime()
  if (timestampMs >= startOfToday) return 'today'

  const startOfWeekWindow = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate() - 6
  ).getTime()
  if (timestampMs >= startOfWeekWindow) return 'this_week'

  const startOfMonthWindow = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate() - 29
  ).getTime()
  if (timestampMs >= startOfMonthWindow) return 'this_month'

  return 'earlier'
}

/** Sorts sessions descending by last user message time (fallback createdAt) and groups into non-empty date blocks. */
export function groupSessionsByDate(
  sessions: readonly PiSessionSummary[],
  nowMs: number = Date.now()
): SessionDateGroup[] {
  const sorted = [...sessions].sort((a, b) => {
    const diff = sessionOrderTimestamp(b) - sessionOrderTimestamp(a)
    if (diff !== 0) return diff
    return b.createdAt - a.createdAt
  })

  const buckets: Record<SessionDateGroupKey, PiSessionSummary[]> = {
    today: [],
    this_week: [],
    this_month: [],
    earlier: []
  }

  for (const session of sorted) {
    const key = getSessionDateGroup(sessionOrderTimestamp(session), nowMs)
    buckets[key].push(session)
  }

  return GROUP_META.filter(({ key }) => buckets[key].length > 0).map(({ key, label }) => ({
    key,
    label,
    sessions: buckets[key]
  }))
}

/** Formats time elapsed since the last user message ("Just now", "Xm ago", "Xh ago", "Xd ago", or localized exact date). */
export function formatSessionRelativeTime(
  timestampMs: number | null,
  nowMs: number = Date.now()
): { short: string; full: string } {
  if (timestampMs === null) return { short: '', full: '' }
  const date = new Date(timestampMs)
  if (Number.isNaN(date.getTime())) return { short: '', full: '' }

  const full = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'full',
    timeStyle: 'short'
  }).format(date)

  const diffMs = Math.max(0, nowMs - timestampMs)
  if (diffMs < MINUTE_MS) {
    return { short: 'Just now', full }
  }
  if (diffMs < HOUR_MS) {
    return { short: `${Math.floor(diffMs / MINUTE_MS)}m ago`, full }
  }
  if (diffMs < DAY_MS) {
    return { short: `${Math.floor(diffMs / HOUR_MS)}h ago`, full }
  }
  if (diffMs < RELATIVE_MONTH_MS) {
    return { short: `${Math.floor(diffMs / DAY_MS)}d ago`, full }
  }

  const short = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  }).format(date)
  return { short, full }
}
