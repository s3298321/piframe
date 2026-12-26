/**
 * Append-only JSONL activity log for `piframe-organizer`.
 *
 * Stored at `<vault>/.pi/piframe-extension-data/piframe-organizer/activity.jsonl`.
 * Private (`private: true` / `.pifenc`) items are NEVER written to this plaintext log.
 */

import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync
} from 'node:fs'
import path from 'node:path'
import {
  ORGANIZER_LOG_FILENAME,
  ORGANIZER_REL_ROOT,
  type OrganizerEntityKind,
  type OrganizerLogAction,
  type OrganizerLogActor,
  type OrganizerLogEntry,
  type OrganizerLogFieldChange
} from '../shared/types'

const ORGANIZER_PREFIX_SEGMENTS = ORGANIZER_REL_ROOT.split('/')
const SUMMARY_SNIPPET_MAX = 80

function getNodeErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

function isPathInsideRoot(realRoot: string, candidate: string): boolean {
  const relative = path.relative(realRoot, candidate)
  if (relative === '') return true
  return !relative.startsWith('..') && !path.isAbsolute(relative)
}

export function resolveContainedLogPath(vaultPath: string): string {
  const realVaultRoot = realpathSync(vaultPath)
  const expectedOrgRoot = path.resolve(realVaultRoot, ...ORGANIZER_PREFIX_SEGMENTS)

  let prefixPath = realVaultRoot
  for (const seg of ORGANIZER_PREFIX_SEGMENTS) {
    prefixPath = path.join(prefixPath, seg)
    let st
    try {
      st = lstatSync(prefixPath)
    } catch (err) {
      if (getNodeErrorCode(err) === 'ENOENT') break
      throw err
    }
    if (st.isSymbolicLink()) {
      throw new Error(`Organizer storage path must not be a symlink: ${prefixPath}`)
    }
    const realPrefix = realpathSync(prefixPath)
    if (realPrefix !== prefixPath) {
      throw new Error(`Organizer storage path escapes canonical root: ${prefixPath}`)
    }
  }

  const candidate = path.join(expectedOrgRoot, ORGANIZER_LOG_FILENAME)
  if (!isPathInsideRoot(expectedOrgRoot, candidate)) {
    throw new Error('Organizer activity log path escapes storage root.')
  }

  try {
    const st = lstatSync(candidate)
    if (st.isSymbolicLink()) {
      throw new Error('Organizer activity log must not be a symlink.')
    }
    const realCandidate = realpathSync(candidate)
    if (realCandidate !== candidate) {
      throw new Error('Organizer activity log path escapes canonical storage root.')
    }
  } catch (err) {
    if (getNodeErrorCode(err) !== 'ENOENT') throw err
  }

  return candidate
}

export function appendActivityLog(vaultPath: string, entries: readonly OrganizerLogEntry[]): void {
  if (entries.length === 0) return
  const logPath = resolveContainedLogPath(vaultPath)
  mkdirSync(path.dirname(logPath), { recursive: true })
  const payload = `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`
  appendFileSync(logPath, payload, 'utf8')
}

export function readActivityLog(vaultPath: string): OrganizerLogEntry[] {
  const logPath = resolveContainedLogPath(vaultPath)
  if (!existsSync(logPath)) return []
  const raw = readFileSync(logPath, 'utf8')
  const entries: OrganizerLogEntry[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        typeof (parsed as { id?: unknown }).id === 'string' &&
        typeof (parsed as { timestamp?: unknown }).timestamp === 'string' &&
        typeof (parsed as { actor?: unknown }).actor === 'string' &&
        typeof (parsed as { action?: unknown }).action === 'string' &&
        typeof (parsed as { entityType?: unknown }).entityType === 'string' &&
        typeof (parsed as { entityId?: unknown }).entityId === 'string'
      ) {
        entries.push(parsed as OrganizerLogEntry)
      }
    } catch {
      // Ignore malformed lines so partial/corrupted lines never break log inspection.
    }
  }
  return entries
}

export function snippetForSummary(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= SUMMARY_SNIPPET_MAX) return oneLine
  return `${oneLine.slice(0, SUMMARY_SNIPPET_MAX - 1)}…`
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
  return {
    id: randomUUID(),
    timestamp: input.timestamp ?? new Date().toISOString(),
    actor: input.actor,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    entityTitle: input.entityTitle,
    summary: input.summary,
    ...(input.changes && input.changes.length > 0 ? { changes: input.changes } : {}),
    ...(input.details && Object.keys(input.details).length > 0 ? { details: input.details } : {})
  }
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
