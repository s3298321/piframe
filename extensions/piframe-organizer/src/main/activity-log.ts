/**
 * Append-only JSONL activity log for `piframe-organizer`, powered by `@piframe/activity-log`.
 *
 * Stored at `<vault>/.pi/piframe-extension-data/piframe-organizer/activity.jsonl`.
 * Private (`private: true` / `.pifenc`) items are NEVER written to this plaintext log.
 */

import {
  appendActivityLog as appendSharedActivityLog,
  makeActivityLogEntry,
  readActivityLog as readSharedActivityLog,
  resolveContainedLogPath as resolveSharedLogPath,
  snippetForSummary
} from '@piframe/activity-log'
import {
  ORGANIZER_LOG_FILENAME,
  ORGANIZER_REL_ROOT,
  type OrganizerEntityKind,
  type OrganizerLogAction,
  type OrganizerLogActor,
  type OrganizerLogEntry,
  type OrganizerLogFieldChange
} from '../shared/types'

export { snippetForSummary }

export function resolveContainedLogPath(vaultPath: string): string {
  return resolveSharedLogPath(vaultPath, ORGANIZER_REL_ROOT, ORGANIZER_LOG_FILENAME)
}

export function appendActivityLog(vaultPath: string, entries: readonly OrganizerLogEntry[]): void {
  appendSharedActivityLog(vaultPath, ORGANIZER_REL_ROOT, entries, ORGANIZER_LOG_FILENAME)
}

export function readActivityLog(vaultPath: string): OrganizerLogEntry[] {
  return readSharedActivityLog<OrganizerLogAction, OrganizerEntityKind>(
    vaultPath,
    ORGANIZER_REL_ROOT,
    ORGANIZER_LOG_FILENAME
  )
}

export function entityKindLabel(kind: OrganizerEntityKind): string {
  if (kind === 'purpose') return 'Purpose'
  if (kind === 'goal') return 'Strategic Goal'
  return 'Tactical Goal'
}

export function makeLogEntry(input: {
  timestamp?: string
  actor: OrganizerLogActor
  action: OrganizerLogAction
  entityType: OrganizerEntityKind
  entityId: string
  entityTitle: string
  summary: string
  changes?: OrganizerLogFieldChange[]
  details?: Record<string, unknown>
}): OrganizerLogEntry {
  return makeActivityLogEntry(input)
}

export function buildUpdateLogEntries(params: {
  timestamp: string
  actor: OrganizerLogActor
  entityType: OrganizerEntityKind
  entityId: string
  entityTitle: string
  before: Record<string, unknown>
  after: Record<string, unknown>
}): OrganizerLogEntry[] {
  const { timestamp, actor, entityType, entityId, entityTitle, before, after } = params
  const label = entityKindLabel(entityType)
  const entries: OrganizerLogEntry[] = []

  // 1. Archive / Unarchive (status)
  if ('status' in before && 'status' in after && before.status !== after.status) {
    const archived = after.status === 'archived'
    entries.push(
      makeLogEntry({
        timestamp,
        actor,
        action: archived ? 'archived' : 'unarchived',
        entityType,
        entityId,
        entityTitle,
        summary: `${archived ? 'Archived' : 'Unarchived'} ${label} "${entityTitle}"`,
        changes: [{ field: 'status', from: before.status, to: after.status }]
      })
    )
  }

  // 2. Kanban state (tactical)
  if ('state' in before && 'state' in after && before.state !== after.state) {
    entries.push(
      makeLogEntry({
        timestamp,
        actor,
        action: 'state_changed',
        entityType,
        entityId,
        entityTitle,
        summary: `Changed state of ${label} "${entityTitle}" from ${String(before.state)} to ${String(after.state)}`,
        changes: [{ field: 'state', from: before.state, to: after.state }]
      })
    )
  }

  // 3. Target date (goal / tactical)
  if ('targetDate' in before && 'targetDate' in after && before.targetDate !== after.targetDate) {
    const prevDate = (before.targetDate as string | null) ?? null
    const nextDate = (after.targetDate as string | null) ?? null
    const action: OrganizerLogAction =
      prevDate === null
        ? 'target_date_added'
        : nextDate === null
          ? 'target_date_removed'
          : 'target_date_changed'
    const summary =
      action === 'target_date_added'
        ? `Added target date ${nextDate} to ${label} "${entityTitle}"`
        : action === 'target_date_removed'
          ? `Removed target date ${prevDate} from ${label} "${entityTitle}"`
          : `Changed target date of ${label} "${entityTitle}" from ${prevDate} to ${nextDate}`
    entries.push(
      makeLogEntry({
        timestamp,
        actor,
        action,
        entityType,
        entityId,
        entityTitle,
        summary,
        changes: [{ field: 'targetDate', from: prevDate, to: nextDate }]
      })
    )
  }

  // 4. Parent link changes (purposeId / strategicGoalId)
  for (const parentField of ['purposeId', 'strategicGoalId'] as const) {
    if (
      parentField in before &&
      parentField in after &&
      before[parentField] !== after[parentField]
    ) {
      const prevParent = (before[parentField] as string | null) ?? null
      const nextParent = (after[parentField] as string | null) ?? null
      entries.push(
        makeLogEntry({
          timestamp,
          actor,
          action: 'reparented',
          entityType,
          entityId,
          entityTitle,
          summary:
            nextParent === null
              ? `Unlinked ${label} "${entityTitle}" (${parentField})`
              : `Linked ${label} "${entityTitle}" to ${parentField}=${nextParent}`,
          changes: [{ field: parentField, from: prevParent, to: nextParent }]
        })
      )
    }
  }

  // 5. General text/title edits
  const textChanges: OrganizerLogFieldChange[] = []
  for (const field of ['title', 'definition', 'objective', 'result'] as const) {
    if (field in before && field in after && before[field] !== after[field]) {
      textChanges.push({ field, from: before[field], to: after[field] })
    }
  }
  if (textChanges.length > 0) {
    const fieldsList = textChanges.map((c) => c.field).join(', ')
    entries.push(
      makeLogEntry({
        timestamp,
        actor,
        action: 'updated',
        entityType,
        entityId,
        entityTitle,
        summary: `Updated ${fieldsList} on ${label} "${entityTitle}"`,
        changes: textChanges
      })
    )
  }

  return entries
}
