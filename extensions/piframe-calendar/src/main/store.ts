/**
 * File-backed, lazy, path-validated CalendarStore for `piframe-calendar`.
 *
 * Pure Node stdlib + `../shared/*` only so it bundles cleanly into both Electron Main
 * (`main.mjs`) and the zero-dependency Pi CLI extension (`pi-extension.mjs`).
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  MS_PER_DAY,
  eventOverlapsRange,
  getEventMonthBucket,
  isValidDateOnly,
  isValidIsoDateTime,
  parseDateOnlyToUtcMs,
  parseEventBoundMs,
  parseIsoDateTimeToMs,
  slugifyTitle
} from '../shared/dates'
import { parseEventMarkdown, serializeEventMarkdown } from '../shared/frontmatter'
import { expandEventOccurrences, validateRrule } from '../shared/recurrence'
import type {
  CalendarEvent,
  CalendarEventRemoteMeta,
  CalendarOccurrence,
  CalendarRecord,
  CalendarRemoteLink,
  CalendarSyncDirection,
  CalendarTombstone,
  CreateCalendarInput,
  CreateEventInput,
  RemoteEventRecord,
  UpdateCalendarInput,
  UpdateEventInput
} from '../shared/types'

const CALENDAR_DATA_REL = path.join('.pi', 'piframe-extension-data', 'piframe-calendar')
const CALENDARS_FILE_NAME = 'calendars.json'
const TOMBSTONES_FILE_NAME = 'tombstones.json'
const EVENTS_DIR_NAME = 'events'

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const DEFAULT_CALENDAR_COLOR = '#3b82f6'
const VIRTUAL_DEFAULT_TIMESTAMP = '1970-01-01T00:00:00.000Z'

export class CalendarValidationError extends Error {
  readonly code = 'ECALENDAR_VALIDATION' as const

  constructor(message: string) {
    super(message)
    this.name = 'CalendarValidationError'
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class CalendarNotFoundError extends Error {
  readonly code = 'ECALENDAR_NOT_FOUND' as const

  constructor(message: string) {
    super(message)
    this.name = 'CalendarNotFoundError'
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class CalendarPathError extends Error {
  readonly code = 'ECALENDAR_PATH' as const

  constructor(message: string) {
    super(message)
    this.name = 'CalendarPathError'
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export interface UpsertRemoteCalendarInput {
  serverName?: string
  providerKey?: string
  remoteCalendarId: string
  name: string
  color?: string
  timezone?: string
  timeZone?: string
  description?: string
  syncDirection?: CalendarSyncDirection
  accessRole?: string
}

export interface ListEventsOptions {
  start?: string
  end?: string
  calendarId?: string
  query?: string
  expandRecurrence?: boolean
}

interface CalendarsFilePayload {
  version: 1
  calendars: CalendarRecord[]
}

interface TombstonesFilePayload {
  version: 1
  tombstones: CalendarTombstone[]
}

interface LocatedEvent {
  event: CalendarEvent
  extraFrontmatter: Record<string, unknown>
  absPath: string
  relPath: string
}

function getErrnoCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

export function resolveRealPathWithClosestAncestor(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  const missingParts: string[] = []
  let current = resolved

  for (;;) {
    try {
      const real = fs.realpathSync(current)
      return missingParts.length === 0 ? real : path.join(real, ...missingParts.reverse())
    } catch (err) {
      const code = getErrnoCode(err)
      if (code === 'ENOENT') {
        try {
          fs.lstatSync(current)
          throw new CalendarPathError(`Path contains a dangling symlink: ${targetPath}`)
        } catch (lstatErr) {
          if (lstatErr instanceof CalendarPathError) throw lstatErr
          if (getErrnoCode(lstatErr) !== 'ENOENT') {
            throw new CalendarPathError(`Invalid path: ${targetPath}`)
          }
        }
        const parent = path.dirname(current)
        if (parent === current) {
          return missingParts.length === 0 ? current : path.join(current, ...missingParts.reverse())
        }
        missingParts.push(path.basename(current))
        current = parent
        continue
      }
      throw new CalendarPathError(`Invalid path or symlink target: ${targetPath}`)
    }
  }
}

export function assertInsideRoot(
  rootPath: string,
  candidatePath: string,
  allowEqual = true
): string {
  const rootReal = resolveRealPathWithClosestAncestor(rootPath)
  const targetReal = resolveRealPathWithClosestAncestor(candidatePath)
  const rel = path.relative(rootReal, targetReal)
  const inside = rel === '' ? allowEqual : !rel.startsWith('..') && !path.isAbsolute(rel)
  if (!inside) {
    throw new CalendarPathError(`Path escapes allowed directory: ${candidatePath}`)
  }
  return targetReal
}

export function atomicWriteFile(
  rootPath: string,
  targetPath: string,
  content: string
): string {
  assertInsideRoot(rootPath, targetPath, false)
  const dir = path.dirname(targetPath)
  fs.mkdirSync(dir, { recursive: true })
  const targetReal = assertInsideRoot(rootPath, targetPath, false)
  const tmpName = `.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
  const tmpPath = path.join(path.dirname(targetReal), tmpName)
  try {
    fs.writeFileSync(tmpPath, content, 'utf8')
    fs.renameSync(tmpPath, targetReal)
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
    } catch {
      // Best-effort temp file cleanup.
    }
    throw err
  }
  return targetReal
}

function assertSafeId(id: unknown, kind: string): string {
  if (typeof id !== 'string') {
    throw new CalendarValidationError(`Invalid ${kind} id`)
  }
  if (
    id === '.' ||
    id === '..' ||
    id.includes('/') ||
    id.includes('\\') ||
    id.includes('..') ||
    id.includes('\0')
  ) {
    throw new CalendarPathError(`Unsafe ${kind} id: "${id}"`)
  }
  if (!ID_RE.test(id)) {
    throw new CalendarValidationError(`Invalid ${kind} id: "${id}"`)
  }
  return id
}

function generateEventId(): string {
  return `evt_${crypto.randomBytes(8).toString('hex')}`
}

function createVirtualPersonalCalendar(): CalendarRecord {
  return {
    id: 'personal',
    name: 'Personal',
    color: DEFAULT_CALENDAR_COLOR,
    visible: true,
    isDefault: true,
    createdAt: VIRTUAL_DEFAULT_TIMESTAMP,
    updatedAt: VIRTUAL_DEFAULT_TIMESTAMP
  }
}

function cloneCalendar(cal: CalendarRecord): CalendarRecord {
  return {
    ...cal,
    ...(cal.remote ? { remote: { ...cal.remote } } : {})
  }
}

function cloneEvent(event: CalendarEvent): CalendarEvent {
  return {
    ...event,
    ...(event.attendees ? { attendees: event.attendees.map((a) => ({ ...a })) } : {}),
    ...(event.recurrence
      ? {
          recurrence: {
            ...event.recurrence,
            ...(event.recurrence.exdates ? { exdates: [...event.recurrence.exdates] } : {}),
            ...(event.recurrence.rdates ? { rdates: [...event.recurrence.rdates] } : {})
          }
        }
      : {}),
    ...(event.remote ? { remote: { ...event.remote } } : {})
  }
}

function parseBoundaryMs(value: string, field: string): number {
  if (isValidDateOnly(value)) {
    return parseDateOnlyToUtcMs(value)
  }
  if (isValidIsoDateTime(value)) {
    return parseIsoDateTimeToMs(value)
  }
  throw new CalendarValidationError(`Invalid ${field} date/time: "${value}"`)
}

function validateEventFields(event: {
  title: string
  start: string
  end: string
  allDay: boolean
  recurrence?: { rrule: string }
}): void {
  if (typeof event.title !== 'string' || event.title.trim().length === 0) {
    throw new CalendarValidationError('Event title is required')
  }
  if (event.allDay) {
    if (!isValidDateOnly(event.start)) {
      throw new CalendarValidationError(`Invalid all-day start date: "${event.start}"`)
    }
    if (!isValidDateOnly(event.end)) {
      throw new CalendarValidationError(`Invalid all-day end date: "${event.end}"`)
    }
    const startMs = parseDateOnlyToUtcMs(event.start)
    const endMs = parseDateOnlyToUtcMs(event.end)
    if (endMs <= startMs) {
      throw new CalendarValidationError('All-day event end date must be after start date')
    }
  } else {
    if (!isValidIsoDateTime(event.start)) {
      throw new CalendarValidationError(`Invalid event start timestamp: "${event.start}"`)
    }
    if (!isValidIsoDateTime(event.end)) {
      throw new CalendarValidationError(`Invalid event end timestamp: "${event.end}"`)
    }
    const startMs = parseIsoDateTimeToMs(event.start)
    const endMs = parseIsoDateTimeToMs(event.end)
    if (endMs < startMs) {
      throw new CalendarValidationError('Event end timestamp must not be before start timestamp')
    }
  }
  if (event.recurrence?.rrule) {
    try {
      validateRrule(event.recurrence.rrule)
    } catch (err) {
      throw new CalendarValidationError(
        err instanceof Error ? err.message : 'Invalid recurrence rule'
      )
    }
  }
}

function normalizeServerName(input: UpsertRemoteCalendarInput): string {
  if (input.serverName && input.serverName.trim().length > 0) {
    return input.serverName.trim()
  }
  if (input.providerKey && input.providerKey.trim().length > 0) {
    const raw = input.providerKey.trim()
    return raw.startsWith('mcp:') ? raw.slice(4) : raw
  }
  return 'mcp'
}

function isDetachedException(event: CalendarEvent): boolean {
  return Boolean(
    event.originalStartTime && (event.recurringEventId || event.remoteRecurringEventId)
  )
}

function eventMatchesQuery(event: CalendarEvent, lowerQuery: string): boolean {
  if (event.title.toLowerCase().includes(lowerQuery)) return true
  if (event.description && event.description.toLowerCase().includes(lowerQuery)) return true
  if (event.location && event.location.toLowerCase().includes(lowerQuery)) return true
  if (event.attendees) {
    for (const att of event.attendees) {
      if (att.email.toLowerCase().includes(lowerQuery)) return true
      if (att.name && att.name.toLowerCase().includes(lowerQuery)) return true
    }
  }
  return false
}

function tryRemoveEmptyDir(dirPath: string): void {
  try {
    const entries = fs.readdirSync(dirPath)
    if (entries.length === 0) {
      fs.rmdirSync(dirPath)
    }
  } catch {
    // Ignore cleanup errors.
  }
}

export class CalendarStore {
  readonly projectPath: string

  constructor(projectPath: string) {
    if (!projectPath || typeof projectPath !== 'string') {
      throw new CalendarPathError('Project path must be a non-empty string')
    }
    this.projectPath = projectPath
  }

  private getDataRoot(): string {
    const candidate = path.join(this.projectPath, CALENDAR_DATA_REL)
    assertInsideRoot(this.projectPath, candidate, false)
    return candidate
  }

  private getCalendarsPath(): string {
    const dataRoot = this.getDataRoot()
    const target = path.join(dataRoot, CALENDARS_FILE_NAME)
    assertInsideRoot(dataRoot, target, false)
    return target
  }

  private getTombstonesPath(): string {
    const dataRoot = this.getDataRoot()
    const target = path.join(dataRoot, TOMBSTONES_FILE_NAME)
    assertInsideRoot(dataRoot, target, false)
    return target
  }

  private getEventsRoot(): string {
    const dataRoot = this.getDataRoot()
    const target = path.join(dataRoot, EVENTS_DIR_NAME)
    assertInsideRoot(dataRoot, target, false)
    return target
  }

  private toProjectRelPosix(absPath: string): string {
    const projectReal = resolveRealPathWithClosestAncestor(this.projectPath)
    const fileReal = resolveRealPathWithClosestAncestor(absPath)
    return path.relative(projectReal, fileReal).split(path.sep).join('/')
  }

  private readCalendarsFile(): CalendarRecord[] | null {
    const filePath = this.getCalendarsPath()
    if (!fs.existsSync(filePath)) {
      return null
    }
    const realPath = assertInsideRoot(this.getDataRoot(), filePath, false)
    const raw = fs.readFileSync(realPath, 'utf8')
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new CalendarValidationError('Corrupted calendars.json')
    }
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !Array.isArray((parsed as CalendarsFilePayload).calendars)
    ) {
      throw new CalendarValidationError('Invalid calendars.json structure')
    }
    return (parsed as CalendarsFilePayload).calendars.map(cloneCalendar)
  }

  private writeCalendarsFile(calendars: CalendarRecord[]): void {
    const dataRoot = this.getDataRoot()
    const filePath = this.getCalendarsPath()
    const payload: CalendarsFilePayload = {
      version: 1,
      calendars
    }
    atomicWriteFile(dataRoot, filePath, `${JSON.stringify(payload, null, 2)}\n`)
  }

  private ensureMaterializedCalendars(): CalendarRecord[] {
    const existing = this.readCalendarsFile()
    if (existing !== null) return existing
    const now = new Date().toISOString()
    const personal: CalendarRecord = {
      ...createVirtualPersonalCalendar(),
      createdAt: now,
      updatedAt: now
    }
    this.writeCalendarsFile([personal])
    return [personal]
  }

  private scanEventFiles(): LocatedEvent[] {
    const dataRoot = this.getDataRoot()
    const eventsRoot = this.getEventsRoot()
    if (!fs.existsSync(eventsRoot)) {
      return []
    }
    const eventsRootReal = assertInsideRoot(dataRoot, eventsRoot, false)
    const dirEntries = fs.readdirSync(eventsRootReal, { withFileTypes: true })
    const located: LocatedEvent[] = []

    for (const entry of dirEntries) {
      if (entry.name.startsWith('.')) continue
      const bucketCandidate = path.join(eventsRootReal, entry.name)
      const bucketReal = assertInsideRoot(eventsRootReal, bucketCandidate, false)
      const stat = fs.statSync(bucketReal)
      if (!stat.isDirectory()) continue

      const fileEntries = fs.readdirSync(bucketReal, { withFileTypes: true })
      for (const fileEntry of fileEntries) {
        if (!fileEntry.name.endsWith('.md') || fileEntry.name.startsWith('.')) continue
        const fileCandidate = path.join(bucketReal, fileEntry.name)
        const fileReal = assertInsideRoot(eventsRootReal, fileCandidate, false)
        const fileStat = fs.statSync(fileReal)
        if (!fileStat.isFile()) continue

        const raw = fs.readFileSync(fileReal, 'utf8')
        try {
          const { event, extraFrontmatter } = parseEventMarkdown(raw)
          const relPath = this.toProjectRelPosix(fileReal)
          event.filePath = relPath
          located.push({ event, extraFrontmatter, absPath: fileReal, relPath })
        } catch {
          // Ignore malformed/non-event markdown files placed manually in events/.
        }
      }
    }

    located.sort((a, b) => {
      if (a.event.start !== b.event.start) {
        return a.event.start < b.event.start ? -1 : 1
      }
      return a.event.id.localeCompare(b.event.id)
    })

    return located
  }

  private findEventLocation(id: string): LocatedEvent | null {
    assertSafeId(id, 'event')
    const dataRoot = this.getDataRoot()
    const eventsRoot = this.getEventsRoot()
    if (!fs.existsSync(eventsRoot)) {
      return null
    }
    const eventsRootReal = assertInsideRoot(dataRoot, eventsRoot, false)
    const suffix = `--${id}.md`
    const bucketEntries = fs.readdirSync(eventsRootReal, { withFileTypes: true })

    // Fast path: check files matching `--<id>.md` before scanning arbitrary filenames.
    for (const bucketEntry of bucketEntries) {
      if (bucketEntry.name.startsWith('.')) continue
      const bucketCandidate = path.join(eventsRootReal, bucketEntry.name)
      const bucketReal = assertInsideRoot(eventsRootReal, bucketCandidate, false)
      if (!fs.statSync(bucketReal).isDirectory()) continue

      const files = fs.readdirSync(bucketReal, { withFileTypes: true })
      for (const fileEntry of files) {
        if (!fileEntry.name.endsWith(suffix) || fileEntry.name.startsWith('.')) continue
        const fileReal = assertInsideRoot(
          eventsRootReal,
          path.join(bucketReal, fileEntry.name),
          false
        )
        if (!fs.statSync(fileReal).isFile()) continue
        const raw = fs.readFileSync(fileReal, 'utf8')
        try {
          const { event, extraFrontmatter } = parseEventMarkdown(raw)
          if (event.id === id) {
            const relPath = this.toProjectRelPosix(fileReal)
            event.filePath = relPath
            return { event, extraFrontmatter, absPath: fileReal, relPath }
          }
        } catch {
          // Continue searching if filename matched but content was invalid.
        }
      }
    }

    const all = this.scanEventFiles()
    return all.find((item) => item.event.id === id) ?? null
  }

  private buildEventTargetPath(event: Pick<CalendarEvent, 'id' | 'title' | 'start' | 'allDay'>): string {
    const eventsRoot = this.getEventsRoot()
    const bucket = getEventMonthBucket(event.start, event.allDay)
    const fileName = `${slugifyTitle(event.title)}--${event.id}.md`
    const target = path.join(eventsRoot, bucket, fileName)
    assertInsideRoot(eventsRoot, target, false)
    return target
  }

  private writeEventFile(
    event: CalendarEvent,
    extraFrontmatter?: Record<string, unknown>,
    explicitTargetPath?: string
  ): CalendarEvent {
    const dataRoot = this.getDataRoot()
    const targetPath = explicitTargetPath ?? this.buildEventTargetPath(event)
    const content = serializeEventMarkdown(event, extraFrontmatter)
    const writtenReal = atomicWriteFile(dataRoot, targetPath, content)
    const relPath = this.toProjectRelPosix(writtenReal)
    return {
      ...cloneEvent(event),
      filePath: relPath
    }
  }

  // ===========================================================================
  // Calendar Operations
  // ===========================================================================

  listCalendars(): CalendarRecord[] {
    const existing = this.readCalendarsFile()
    if (existing === null) {
      return [createVirtualPersonalCalendar()]
    }
    return existing.map(cloneCalendar)
  }

  createCalendar(input: CreateCalendarInput): CalendarRecord {
    if (typeof input.name !== 'string' || input.name.trim().length === 0) {
      throw new CalendarValidationError('Calendar name is required')
    }
    const now = new Date().toISOString()
    let calendars = this.readCalendarsFile()

    let id: string
    if (input.id !== undefined) {
      id = assertSafeId(input.id, 'calendar')
    } else {
      const baseSlug = slugifyTitle(input.name)
      const existingIds = new Set(
        (calendars ?? [createVirtualPersonalCalendar()]).map((c) => c.id)
      )
      id = existingIds.has(baseSlug)
        ? `${baseSlug}_${crypto.randomBytes(3).toString('hex')}`
        : baseSlug
    }

    if (calendars === null) {
      calendars =
        id === 'personal'
          ? []
          : [
              {
                ...createVirtualPersonalCalendar(),
                createdAt: now,
                updatedAt: now
              }
            ]
    }

    if (calendars.some((c) => c.id === id)) {
      throw new CalendarValidationError(`Calendar "${id}" already exists`)
    }

    const isDefault = input.isDefault === true || calendars.length === 0
    if (isDefault) {
      for (const cal of calendars) {
        cal.isDefault = false
      }
    }

    const created: CalendarRecord = {
      id,
      name: input.name.trim(),
      color: input.color?.trim() || DEFAULT_CALENDAR_COLOR,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
      visible: input.visible ?? true,
      isDefault,
      ...(input.remote ? { remote: { ...input.remote } } : {}),
      createdAt: now,
      updatedAt: now
    }

    calendars.push(created)
    this.writeCalendarsFile(calendars)
    return cloneCalendar(created)
  }

  updateCalendar(id: string, patch: UpdateCalendarInput): CalendarRecord {
    assertSafeId(id, 'calendar')
    let calendars = this.readCalendarsFile()
    if (calendars === null) {
      if (id === 'personal') {
        calendars = this.ensureMaterializedCalendars()
      } else {
        throw new CalendarNotFoundError(`Calendar "${id}" not found`)
      }
    }

    const index = calendars.findIndex((c) => c.id === id)
    if (index === -1) {
      throw new CalendarNotFoundError(`Calendar "${id}" not found`)
    }

    const existing = calendars[index]
    const updated: CalendarRecord = cloneCalendar(existing)

    if (patch.name !== undefined) {
      if (typeof patch.name !== 'string' || patch.name.trim().length === 0) {
        throw new CalendarValidationError('Calendar name must be a non-empty string')
      }
      updated.name = patch.name.trim()
    }
    if (patch.color !== undefined) {
      if (typeof patch.color !== 'string' || patch.color.trim().length === 0) {
        throw new CalendarValidationError('Calendar color must be a non-empty string')
      }
      updated.color = patch.color.trim()
    }
    if (patch.description === null) {
      delete updated.description
    } else if (patch.description !== undefined) {
      updated.description = patch.description
    }
    if (patch.timezone === null) {
      delete updated.timezone
    } else if (patch.timezone !== undefined) {
      updated.timezone = patch.timezone
    }
    if (patch.visible !== undefined) {
      updated.visible = patch.visible
    }
    if (patch.isDefault !== undefined) {
      if (patch.isDefault) {
        for (const cal of calendars) {
          cal.isDefault = false
        }
      }
      updated.isDefault = patch.isDefault
    }
    if (patch.remote === null) {
      delete updated.remote
    } else if (patch.remote !== undefined) {
      updated.remote = { ...patch.remote }
    }

    updated.updatedAt = new Date().toISOString()
    calendars[index] = updated
    this.writeCalendarsFile(calendars)
    return cloneCalendar(updated)
  }

  deleteCalendar(id: string): { deleted: boolean; deletedEventCount: number } {
    assertSafeId(id, 'calendar')
    const calendars = this.readCalendarsFile()
    if (calendars === null) {
      if (id === 'personal') {
        throw new CalendarValidationError('Cannot delete the default calendar')
      }
      return { deleted: false, deletedEventCount: 0 }
    }

    const index = calendars.findIndex((c) => c.id === id)
    if (index === -1) {
      return { deleted: false, deletedEventCount: 0 }
    }
    if (calendars.length <= 1) {
      throw new CalendarValidationError('Cannot delete the only remaining calendar')
    }

    const events = this.scanEventFiles().filter((item) => item.event.calendarId === id)
    for (const item of events) {
      fs.unlinkSync(item.absPath)
      tryRemoveEmptyDir(path.dirname(item.absPath))
    }

    const [removed] = calendars.splice(index, 1)
    if (removed.isDefault && calendars.length > 0 && !calendars.some((c) => c.isDefault)) {
      calendars[0].isDefault = true
    }
    this.writeCalendarsFile(calendars)

    return { deleted: true, deletedEventCount: events.length }
  }

  upsertRemoteCalendar(remote: UpsertRemoteCalendarInput): CalendarRecord {
    if (!remote.remoteCalendarId || typeof remote.remoteCalendarId !== 'string') {
      throw new CalendarValidationError('remoteCalendarId is required')
    }
    if (!remote.name || typeof remote.name !== 'string' || remote.name.trim().length === 0) {
      throw new CalendarValidationError('Remote calendar name is required')
    }

    const serverName = normalizeServerName(remote)
    const timezone = remote.timezone ?? remote.timeZone
    const calendars = this.ensureMaterializedCalendars()
    const now = new Date().toISOString()

    const existingIdx = calendars.findIndex(
      (c) =>
        c.remote?.remoteCalendarId === remote.remoteCalendarId &&
        c.remote?.serverName === serverName
    )

    if (existingIdx !== -1) {
      const existing = cloneCalendar(calendars[existingIdx])
      existing.name = remote.name.trim()
      if (remote.color) existing.color = remote.color
      if (timezone !== undefined) existing.timezone = timezone
      if (remote.description !== undefined) existing.description = remote.description
      existing.remote = {
        ...existing.remote,
        serverName,
        remoteCalendarId: remote.remoteCalendarId,
        remoteCalendarName: remote.name.trim(),
        ...(remote.syncDirection ? { syncDirection: remote.syncDirection } : {})
      }
      existing.updatedAt = now
      calendars[existingIdx] = existing
      this.writeCalendarsFile(calendars)
      return cloneCalendar(existing)
    }

    const slug = slugifyTitle(remote.name)
    const id = `remote_${slug}_${crypto.randomBytes(3).toString('hex')}`
    const remoteLink: CalendarRemoteLink = {
      serverName,
      remoteCalendarId: remote.remoteCalendarId,
      remoteCalendarName: remote.name.trim(),
      ...(remote.syncDirection ? { syncDirection: remote.syncDirection } : {})
    }

    const created: CalendarRecord = {
      id,
      name: remote.name.trim(),
      color: remote.color?.trim() || DEFAULT_CALENDAR_COLOR,
      ...(remote.description !== undefined ? { description: remote.description } : {}),
      ...(timezone !== undefined ? { timezone } : {}),
      visible: true,
      isDefault: false,
      remote: remoteLink,
      createdAt: now,
      updatedAt: now
    }

    calendars.push(created)
    this.writeCalendarsFile(calendars)
    return cloneCalendar(created)
  }

  // ===========================================================================
  // Event Operations
  // ===========================================================================

  listRawEvents(calendarId?: string): CalendarEvent[] {
    if (calendarId !== undefined) {
      assertSafeId(calendarId, 'calendar')
    }
    const items = this.scanEventFiles()
    const filtered =
      calendarId !== undefined
        ? items.filter((item) => item.event.calendarId === calendarId)
        : items
    return filtered.map((item) => cloneEvent(item.event))
  }

  listEvents(options?: ListEventsOptions): CalendarOccurrence[] {
    if (options?.calendarId !== undefined) {
      assertSafeId(options.calendarId, 'calendar')
    }

    const rangeStartMs =
      options?.start !== undefined
        ? parseBoundaryMs(options.start, 'start')
        : Number.NEGATIVE_INFINITY
    const rangeEndMs =
      options?.end !== undefined
        ? parseBoundaryMs(options.end, 'end')
        : Number.POSITIVE_INFINITY

    const rawEvents = this.listRawEvents(options?.calendarId)
    const expandRecurrence = options?.expandRecurrence !== false
    const lowerQuery = options?.query?.trim().toLowerCase() ?? ''

    let occurrences: CalendarOccurrence[] = []

    if (!expandRecurrence) {
      for (const ev of rawEvents) {
        if (!eventOverlapsRange(ev.start, ev.end, ev.allDay, rangeStartMs, rangeEndMs)) {
          continue
        }
        const startMs = parseEventBoundMs(ev.start, ev.allDay)
        let endMs = parseEventBoundMs(ev.end, ev.allDay)
        if (ev.allDay && endMs <= startMs) {
          endMs = startMs + MS_PER_DAY
        }
        occurrences.push({
          occurrenceId: ev.id,
          eventId: ev.id,
          masterEventId: ev.recurringEventId ?? ev.id,
          calendarId: ev.calendarId,
          start: ev.start,
          end: ev.end,
          startMs,
          endMs,
          originalStart: ev.originalStartTime ?? ev.start,
          allDay: ev.allDay,
          isRecurring: Boolean(ev.recurrence?.rrule),
          isException: isDetachedException(ev),
          event: ev
        })
      }
    } else {
      const masters: CalendarEvent[] = []
      const masterById = new Map<string, CalendarEvent>()
      const masterByRemoteId = new Map<string, CalendarEvent>()
      const detached: CalendarEvent[] = []

      for (const ev of rawEvents) {
        if (isDetachedException(ev)) {
          detached.push(ev)
        } else {
          masters.push(ev)
          masterById.set(ev.id, ev)
          if (ev.remote?.eventId) {
            masterByRemoteId.set(`${ev.calendarId}\0${ev.remote.eventId}`, ev)
          }
        }
      }

      const exceptionsByMaster = new Map<string, Map<string, CalendarEvent>>()
      const orphanExceptions: CalendarEvent[] = []

      for (const ex of detached) {
        let master: CalendarEvent | undefined
        if (ex.recurringEventId) {
          master = masterById.get(ex.recurringEventId)
        }
        if (!master && ex.remoteRecurringEventId) {
          master = masterByRemoteId.get(`${ex.calendarId}\0${ex.remoteRecurringEventId}`)
        }
        if (master && master.recurrence?.rrule && ex.originalStartTime) {
          let map = exceptionsByMaster.get(master.id)
          if (!map) {
            map = new Map<string, CalendarEvent>()
            exceptionsByMaster.set(master.id, map)
          }
          map.set(ex.originalStartTime, ex)
        } else {
          orphanExceptions.push(ex)
        }
      }

      for (const master of masters) {
        const expanded = expandEventOccurrences(
          master,
          rangeStartMs,
          rangeEndMs,
          exceptionsByMaster.get(master.id)
        )
        occurrences.push(...expanded)
      }

      for (const orphan of orphanExceptions) {
        if (
          eventOverlapsRange(orphan.start, orphan.end, orphan.allDay, rangeStartMs, rangeEndMs)
        ) {
          const startMs = parseEventBoundMs(orphan.start, orphan.allDay)
          let endMs = parseEventBoundMs(orphan.end, orphan.allDay)
          if (orphan.allDay && endMs <= startMs) {
            endMs = startMs + MS_PER_DAY
          }
          occurrences.push({
            occurrenceId: orphan.id,
            eventId: orphan.id,
            masterEventId: orphan.recurringEventId ?? orphan.id,
            calendarId: orphan.calendarId,
            start: orphan.start,
            end: orphan.end,
            startMs,
            endMs,
            originalStart: orphan.originalStartTime ?? orphan.start,
            allDay: orphan.allDay,
            isRecurring: false,
            isException: true,
            event: orphan
          })
        }
      }
    }

    if (lowerQuery.length > 0) {
      occurrences = occurrences.filter((occ) => eventMatchesQuery(occ.event, lowerQuery))
    }

    occurrences.sort((a, b) => {
      if (a.startMs !== b.startMs) return a.startMs - b.startMs
      return a.eventId.localeCompare(b.eventId)
    })

    return occurrences
  }

  getEvent(id: string): CalendarEvent | null {
    const found = this.findEventLocation(id)
    return found ? cloneEvent(found.event) : null
  }

  getEventContentHash(id: string): string | null {
    const found = this.findEventLocation(id)
    if (!found) return null
    const raw = fs.readFileSync(found.absPath)
    return crypto.createHash('sha256').update(raw).digest('hex')
  }

  createEvent(input: CreateEventInput): CalendarEvent {
    const calendarId = assertSafeId(input.calendarId, 'calendar')
    const id = input.id !== undefined ? assertSafeId(input.id, 'event') : generateEventId()

    const calendars = this.readCalendarsFile()
    if (calendars === null) {
      if (calendarId !== 'personal') {
        throw new CalendarNotFoundError(`Calendar "${calendarId}" not found`)
      }
    } else if (!calendars.some((c) => c.id === calendarId)) {
      throw new CalendarNotFoundError(`Calendar "${calendarId}" not found`)
    }

    const allDay = input.allDay ?? isValidDateOnly(input.start)
    validateEventFields({
      title: input.title,
      start: input.start,
      end: input.end,
      allDay,
      recurrence: input.recurrence
    })

    if (this.findEventLocation(id) !== null) {
      throw new CalendarValidationError(`Event "${id}" already exists`)
    }

    this.ensureMaterializedCalendars()

    const now = new Date().toISOString()
    const event: CalendarEvent = {
      id,
      calendarId,
      title: input.title,
      start: input.start,
      end: input.end,
      allDay,
      ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
      ...(input.location !== undefined ? { location: input.location } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.attendees !== undefined ? { attendees: input.attendees } : {}),
      ...(input.recurrence !== undefined ? { recurrence: input.recurrence } : {}),
      ...(input.recurringEventId !== undefined
        ? { recurringEventId: input.recurringEventId }
        : {}),
      ...(input.remoteRecurringEventId !== undefined
        ? { remoteRecurringEventId: input.remoteRecurringEventId }
        : {}),
      ...(input.originalStartTime !== undefined
        ? { originalStartTime: input.originalStartTime }
        : {}),
      ...(input.remote !== undefined ? { remote: input.remote } : {}),
      createdAt: now,
      updatedAt: now,
      description: input.description ?? ''
    }

    return this.writeEventFile(event, input.extraFrontmatter)
  }

  updateEvent(id: string, patch: UpdateEventInput): CalendarEvent {
    assertSafeId(id, 'event')
    const found = this.findEventLocation(id)
    if (!found) {
      throw new CalendarNotFoundError(`Event "${id}" not found`)
    }

    if (
      patch.expectedUpdatedAt !== undefined &&
      found.event.updatedAt !== patch.expectedUpdatedAt
    ) {
      throw new CalendarValidationError(
        `Event "${id}" was modified (expected updatedAt=${patch.expectedUpdatedAt}, actual=${found.event.updatedAt})`
      )
    }

    const updated: CalendarEvent = cloneEvent(found.event)
    delete updated.filePath

    if (patch.calendarId !== undefined) {
      const targetCalendarId = assertSafeId(patch.calendarId, 'calendar')
      const calendars = this.ensureMaterializedCalendars()
      if (!calendars.some((c) => c.id === targetCalendarId)) {
        throw new CalendarNotFoundError(`Calendar "${targetCalendarId}" not found`)
      }
      updated.calendarId = targetCalendarId
    }

    if (patch.title !== undefined) updated.title = patch.title
    if (patch.start !== undefined) updated.start = patch.start
    if (patch.end !== undefined) updated.end = patch.end
    if (patch.allDay !== undefined) updated.allDay = patch.allDay
    if (patch.description !== undefined) updated.description = patch.description

    if (patch.timezone === null) delete updated.timezone
    else if (patch.timezone !== undefined) updated.timezone = patch.timezone

    if (patch.location === null) delete updated.location
    else if (patch.location !== undefined) updated.location = patch.location

    if (patch.status !== undefined) updated.status = patch.status

    if (patch.attendees === null) delete updated.attendees
    else if (patch.attendees !== undefined) updated.attendees = patch.attendees

    if (patch.recurrence === null) delete updated.recurrence
    else if (patch.recurrence !== undefined) updated.recurrence = patch.recurrence

    if (patch.recurringEventId === null) delete updated.recurringEventId
    else if (patch.recurringEventId !== undefined) {
      updated.recurringEventId = patch.recurringEventId
    }

    if (patch.remoteRecurringEventId === null) delete updated.remoteRecurringEventId
    else if (patch.remoteRecurringEventId !== undefined) {
      updated.remoteRecurringEventId = patch.remoteRecurringEventId
    }

    if (patch.originalStartTime === null) delete updated.originalStartTime
    else if (patch.originalStartTime !== undefined) {
      updated.originalStartTime = patch.originalStartTime
    }

    if (patch.remote === null) delete updated.remote
    else if (patch.remote !== undefined) updated.remote = patch.remote

    validateEventFields({
      title: updated.title,
      start: updated.start,
      end: updated.end,
      allDay: updated.allDay,
      recurrence: updated.recurrence
    })

    const extraFrontmatter: Record<string, unknown> = { ...found.extraFrontmatter }
    if (patch.extraFrontmatter) {
      for (const [k, v] of Object.entries(patch.extraFrontmatter)) {
        if (v === undefined) {
          delete extraFrontmatter[k]
        } else {
          extraFrontmatter[k] = v
        }
      }
    }

    updated.updatedAt = new Date().toISOString()

    const newTargetPath = this.buildEventTargetPath(updated)
    const written = this.writeEventFile(updated, extraFrontmatter, newTargetPath)
    const newAbsPath = assertInsideRoot(this.projectPath, path.join(this.projectPath, written.filePath!), false)

    if (newAbsPath !== found.absPath && fs.existsSync(found.absPath)) {
      fs.unlinkSync(found.absPath)
      tryRemoveEmptyDir(path.dirname(found.absPath))
    }

    return written
  }

  deleteEvent(
    id: string,
    options?: { recordTombstone?: boolean }
  ): { deleted: boolean; event: CalendarEvent | null } {
    assertSafeId(id, 'event')
    const found = this.findEventLocation(id)
    if (!found) {
      return { deleted: false, event: null }
    }

    fs.unlinkSync(found.absPath)
    tryRemoveEmptyDir(path.dirname(found.absPath))

    if (options?.recordTombstone && found.event.remote?.eventId) {
      const tombstones = this.listTombstones().filter((t) => t.id !== found.event.id)
      tombstones.push({
        id: found.event.id,
        calendarId: found.event.calendarId,
        deletedAt: new Date().toISOString(),
        remote: { ...found.event.remote }
      })
      this.writeTombstonesFile(tombstones)
    }

    return { deleted: true, event: cloneEvent(found.event) }
  }

  saveSyncedRemoteMeta(
    id: string,
    meta: CalendarEventRemoteMeta,
    htmlLink?: string
  ): CalendarEvent {
    assertSafeId(id, 'event')
    const found = this.findEventLocation(id)
    if (!found) {
      throw new CalendarNotFoundError(`Event "${id}" not found`)
    }

    const updated: CalendarEvent = cloneEvent(found.event)
    delete updated.filePath
    updated.remote = {
      ...updated.remote,
      ...meta,
      ...(htmlLink !== undefined ? { htmlLink } : {})
    }

    // Preserve updatedAt/createdAt verbatim so sync metadata writes never look like a local edit.
    return this.writeEventFile(updated, found.extraFrontmatter, found.absPath)
  }

  upsertFromRemote(
    localCalendarId: string,
    remote: RemoteEventRecord
  ): { event: CalendarEvent; created: boolean } {
    const calendarId = assertSafeId(localCalendarId, 'calendar')
    const calendars = this.ensureMaterializedCalendars()
    const calendar = calendars.find((c) => c.id === calendarId)
    if (!calendar) {
      throw new CalendarNotFoundError(`Calendar "${calendarId}" not found`)
    }

    const existingEvents = this.scanEventFiles().filter(
      (item) => item.event.calendarId === calendarId
    )
    const found = existingEvents.find(
      (item) => item.event.remote?.eventId === remote.remoteId
    )

    let localMasterId: string | undefined
    if (remote.recurringEventId) {
      const master = existingEvents.find(
        (item) => item.event.remote?.eventId === remote.recurringEventId
      )
      localMasterId = master?.event.id
    }

    const now = new Date().toISOString()
    const title = remote.title && remote.title.trim().length > 0 ? remote.title : '(No title)'
    const nextRemoteMeta: CalendarEventRemoteMeta = {
      ...(found?.event.remote ?? {}),
      ...(calendar.remote?.serverName ? { serverName: calendar.remote.serverName } : {}),
      calendarId: remote.calendarId,
      eventId: remote.remoteId,
      ...(remote.iCalUid !== undefined ? { iCalUid: remote.iCalUid } : {}),
      ...(remote.etag !== undefined ? { etag: remote.etag } : {}),
      ...(remote.htmlLink !== undefined ? { htmlLink: remote.htmlLink } : {}),
      ...(remote.recurringEventId !== undefined
        ? { recurringEventId: remote.recurringEventId }
        : {}),
      ...(remote.updatedAt !== undefined ? { updatedAt: remote.updatedAt } : {}),
      syncedAt: now
    }

    if (found) {
      const updated: CalendarEvent = cloneEvent(found.event)
      delete updated.filePath
      updated.title = title
      updated.start = remote.start
      updated.end = remote.end
      updated.allDay = remote.allDay
      if (remote.timezone !== undefined) updated.timezone = remote.timezone
      else delete updated.timezone
      if (remote.location !== undefined) updated.location = remote.location
      else delete updated.location
      if (remote.description !== undefined) updated.description = remote.description
      if (remote.status !== undefined) updated.status = remote.status
      if (remote.attendees !== undefined) updated.attendees = remote.attendees
      else delete updated.attendees
      if (remote.recurrence !== undefined) updated.recurrence = remote.recurrence
      else delete updated.recurrence
      if (localMasterId !== undefined) updated.recurringEventId = localMasterId
      else if (!remote.recurringEventId) delete updated.recurringEventId
      if (remote.recurringEventId !== undefined) {
        updated.remoteRecurringEventId = remote.recurringEventId
      } else {
        delete updated.remoteRecurringEventId
      }
      if (remote.originalStartTime !== undefined) {
        updated.originalStartTime = remote.originalStartTime
      } else {
        delete updated.originalStartTime
      }
      updated.remote = nextRemoteMeta
      updated.updatedAt = remote.updatedAt ?? now

      const targetPath = this.buildEventTargetPath(updated)
      const written = this.writeEventFile(updated, found.extraFrontmatter, targetPath)
      const newAbsPath = assertInsideRoot(
        this.projectPath,
        path.join(this.projectPath, written.filePath!),
        false
      )
      if (newAbsPath !== found.absPath && fs.existsSync(found.absPath)) {
        fs.unlinkSync(found.absPath)
        tryRemoveEmptyDir(path.dirname(found.absPath))
      }
      return { event: written, created: false }
    }

    const id = generateEventId()
    const created: CalendarEvent = {
      id,
      calendarId,
      title,
      start: remote.start,
      end: remote.end,
      allDay: remote.allDay,
      ...(remote.timezone !== undefined ? { timezone: remote.timezone } : {}),
      ...(remote.location !== undefined ? { location: remote.location } : {}),
      ...(remote.status !== undefined ? { status: remote.status } : {}),
      ...(remote.attendees !== undefined ? { attendees: remote.attendees } : {}),
      ...(remote.recurrence !== undefined ? { recurrence: remote.recurrence } : {}),
      ...(localMasterId !== undefined ? { recurringEventId: localMasterId } : {}),
      ...(remote.recurringEventId !== undefined
        ? { remoteRecurringEventId: remote.recurringEventId }
        : {}),
      ...(remote.originalStartTime !== undefined
        ? { originalStartTime: remote.originalStartTime }
        : {}),
      remote: nextRemoteMeta,
      createdAt: now,
      updatedAt: remote.updatedAt ?? now,
      description: remote.description ?? ''
    }

    const written = this.writeEventFile(created)
    return { event: written, created: true }
  }

  // ===========================================================================
  // Tombstones
  // ===========================================================================

  private writeTombstonesFile(tombstones: CalendarTombstone[]): void {
    const dataRoot = this.getDataRoot()
    const tombstonesPath = this.getTombstonesPath()
    if (tombstones.length === 0) {
      if (fs.existsSync(tombstonesPath)) {
        const real = assertInsideRoot(dataRoot, tombstonesPath, false)
        fs.unlinkSync(real)
      }
      return
    }
    const payload: TombstonesFilePayload = {
      version: 1,
      tombstones
    }
    atomicWriteFile(dataRoot, tombstonesPath, `${JSON.stringify(payload, null, 2)}\n`)
  }

  listTombstones(): CalendarTombstone[] {
    const tombstonesPath = this.getTombstonesPath()
    if (!fs.existsSync(tombstonesPath)) {
      return []
    }
    const real = assertInsideRoot(this.getDataRoot(), tombstonesPath, false)
    const raw = fs.readFileSync(real, 'utf8')
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new CalendarValidationError('Corrupted tombstones.json')
    }
    const list = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === 'object' &&
          Array.isArray((parsed as TombstonesFilePayload).tombstones)
        ? (parsed as TombstonesFilePayload).tombstones
        : null
    if (!list) {
      throw new CalendarValidationError('Invalid tombstones.json structure')
    }
    return list.map((t) => ({
      ...t,
      ...(t.remote ? { remote: { ...t.remote } } : {})
    }))
  }

  removeTombstones(ids: string[]): void {
    if (ids.length === 0) return
    const tombstonesPath = this.getTombstonesPath()
    if (!fs.existsSync(tombstonesPath)) return
    const idSet = new Set(ids)
    const remaining = this.listTombstones().filter((t) => !idSet.has(t.id))
    this.writeTombstonesFile(remaining)
  }
}
