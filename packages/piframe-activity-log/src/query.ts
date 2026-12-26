import type {
  ActivityLogActor,
  ActivityLogDayBucket,
  ActivityLogEntry,
  ActivityLogFilter,
  ActivityLogSearchOptions,
  ActivityLogSearchResult,
  ActivityLogSummaryOptions,
  ActivityLogSummaryResult,
  ActivityLogTopEntity
} from './types.js'

const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/

export function parseTimeBound(
  raw: string | undefined,
  field: 'since' | 'until'
): number | undefined {
  if (!raw) return undefined
  let normalized = raw
  if (ISO_DATE_ONLY_RE.test(raw)) {
    normalized = field === 'since' ? `${raw}T00:00:00.000Z` : `${raw}T23:59:59.999Z`
  }
  const ms = Date.parse(normalized)
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid '${field}' timestamp: '${raw}'. Use YYYY-MM-DD or an ISO timestamp.`)
  }
  return ms
}

export function filterActivityLogEntries<
  TAction extends string = string,
  TEntityType extends string = string
>(
  entries: readonly ActivityLogEntry<TAction, TEntityType>[],
  filter: ActivityLogFilter<TAction, TEntityType>
): Array<ActivityLogEntry<TAction, TEntityType>> {
  const q = filter.query?.trim().toLowerCase() ?? ''
  return entries.filter((entry) => {
    if (filter.actor && entry.actor !== filter.actor) return false
    if (filter.actions && filter.actions.size > 0 && !filter.actions.has(entry.action)) {
      return false
    }
    if (filter.entityType && entry.entityType !== filter.entityType) return false
    if (filter.entityId && entry.entityId !== filter.entityId) return false
    if (filter.sinceMs !== undefined || filter.untilMs !== undefined) {
      const entryMs = Date.parse(entry.timestamp)
      if (!Number.isFinite(entryMs)) return false
      if (filter.sinceMs !== undefined && entryMs < filter.sinceMs) return false
      if (filter.untilMs !== undefined && entryMs > filter.untilMs) return false
    }
    if (q) {
      const parts: string[] = [
        entry.entityTitle,
        entry.summary,
        entry.entityId,
        entry.action,
        entry.entityType
      ]
      if (entry.changes) parts.push(JSON.stringify(entry.changes))
      if (entry.details) parts.push(JSON.stringify(entry.details))
      const haystack = parts.join('\n').toLowerCase()
      if (!haystack.includes(q)) return false
    }
    return true
  })
}

export function searchActivityLog<
  TAction extends string = string,
  TEntityType extends string = string
>(
  allEntries: readonly ActivityLogEntry<TAction, TEntityType>[],
  options: ActivityLogSearchOptions<TAction, TEntityType> = {}
): ActivityLogSearchResult<TAction, TEntityType> {
  const order = options.order ?? 'desc'
  const limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? 50)))
  const offset = Math.min(100_000, Math.max(0, Math.floor(options.offset ?? 0)))
  const compact = options.compact ?? false

  const matched = filterActivityLogEntries(allEntries, options)
  const ordered = order === 'desc' ? [...matched].reverse() : matched
  const sliced = ordered.slice(offset, offset + limit)
  const entries = compact
    ? sliced.map(
        ({ id, timestamp, actor, action, entityType, entityId, entityTitle, summary }) => ({
          id,
          timestamp,
          actor,
          action,
          entityType,
          entityId,
          entityTitle,
          summary
        })
      )
    : sliced

  return {
    totalMatched: matched.length,
    returned: entries.length,
    offset,
    limit,
    hasMore: offset + entries.length < matched.length,
    entries
  }
}

export function summarizeActivityLog<
  TAction extends string = string,
  TEntityType extends string = string
>(
  allEntries: readonly ActivityLogEntry<TAction, TEntityType>[],
  options: ActivityLogSummaryOptions<TAction, TEntityType> = {}
): ActivityLogSummaryResult<TEntityType> {
  const topEntitiesLimit = Math.min(50, Math.max(1, Math.floor(options.topEntitiesLimit ?? 10)))
  const matched = filterActivityLogEntries(allEntries, options)

  const byActor: Record<ActivityLogActor, number> = { user: 0, agent: 0 }
  const byAction: Record<string, number> = {}
  const byEntityType: Record<string, number> = {}
  if (options.seedEntityTypes) {
    for (const et of options.seedEntityTypes) {
      byEntityType[et] = 0
    }
  }
  const byDayMap = new Map<string, ActivityLogDayBucket>()
  const entityMap = new Map<string, ActivityLogTopEntity<TEntityType>>()

  for (const entry of matched) {
    if (entry.actor === 'user' || entry.actor === 'agent') {
      byActor[entry.actor] += 1
    }
    byAction[entry.action] = (byAction[entry.action] ?? 0) + 1
    byEntityType[entry.entityType] = (byEntityType[entry.entityType] ?? 0) + 1

    const day = entry.timestamp.slice(0, 10)
    let dayBucket = byDayMap.get(day)
    if (!dayBucket) {
      dayBucket = { date: day, count: 0, user: 0, agent: 0 }
      byDayMap.set(day, dayBucket)
    }
    dayBucket.count += 1
    if (entry.actor === 'user') dayBucket.user += 1
    if (entry.actor === 'agent') dayBucket.agent += 1

    const key = `${entry.entityType}:${entry.entityId}`
    const existing = entityMap.get(key)
    if (existing) {
      existing.count += 1
      existing.entityTitle = entry.entityTitle
      existing.lastTimestamp = entry.timestamp
    } else {
      entityMap.set(key, {
        entityType: entry.entityType,
        entityId: entry.entityId,
        entityTitle: entry.entityTitle,
        count: 1,
        lastTimestamp: entry.timestamp
      })
    }
  }

  const byDay = [...byDayMap.values()].sort((a, b) => b.date.localeCompare(a.date))
  const topEntities = [...entityMap.values()]
    .sort((a, b) => b.count - a.count || b.lastTimestamp.localeCompare(a.lastTimestamp))
    .slice(0, topEntitiesLimit)

  return {
    totalEntries: matched.length,
    firstTimestamp: matched.length > 0 ? matched[0]!.timestamp : null,
    lastTimestamp: matched.length > 0 ? matched[matched.length - 1]!.timestamp : null,
    byActor,
    byAction,
    byEntityType,
    byDay,
    topEntities
  }
}
