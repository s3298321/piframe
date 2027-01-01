/**
 * Non-committed, atomic sync runtime state store under `<project>/.piframe/extension-data/piframe-calendar/`.
 *
 * Pure Node stdlib + `../shared/*` only. Reading never creates `.piframe/` files;
 * the first mutation lazily writes `.gitignore` (`*\n!.gitignore\n`) and `sync-state.json`.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  CalendarSyncStateFile,
  OutboxOperation,
  SyncLogEntry
} from '../shared/types'
import {
  CalendarPathError,
  CalendarValidationError,
  assertInsideRoot,
  atomicWriteFile
} from './store'

const SYNC_DATA_REL = path.join('.piframe', 'extension-data', 'piframe-calendar')
const SYNC_STATE_FILE_NAME = 'sync-state.json'
const GITIGNORE_FILE_NAME = '.gitignore'
const GITIGNORE_CONTENT = '*\n!.gitignore\n'
const MAX_LOG_ENTRIES = 50

export type EnqueueOutboxInput = Omit<
  OutboxOperation,
  'id' | 'createdAt' | 'updatedAt' | 'attempts'
>

export type AppendSyncLogInput = Omit<SyncLogEntry, 'id' | 'timestamp'>

function createEmptySyncState(): CalendarSyncStateFile {
  return {
    version: 1,
    syncTokens: {},
    lastSyncedAtByCalendar: {},
    outbox: [],
    tombstones: [],
    log: []
  }
}

function cloneSyncState(state: CalendarSyncStateFile): CalendarSyncStateFile {
  return {
    ...state,
    version: 1,
    syncTokens: { ...(state.syncTokens ?? {}) },
    lastSyncedAtByCalendar: { ...(state.lastSyncedAtByCalendar ?? {}) },
    ...(state.syncedEventHashes !== undefined
      ? { syncedEventHashes: { ...state.syncedEventHashes } }
      : {}),
    outbox: Array.isArray(state.outbox)
      ? state.outbox.map((op) => ({
          ...op,
          ...(op.payload ? { payload: { ...op.payload } } : {})
        }))
      : [],
    tombstones: Array.isArray(state.tombstones)
      ? state.tombstones.map((t) => ({
          ...t,
          ...(t.remote ? { remote: { ...t.remote } } : {})
        }))
      : [],
    log: Array.isArray(state.log)
      ? state.log.map((entry) => ({
          ...entry,
          ...(entry.details ? { details: { ...entry.details } } : {})
        }))
      : []
  }
}

function mergePayload(
  prev?: OutboxOperation['payload'],
  next?: OutboxOperation['payload']
): OutboxOperation['payload'] | undefined {
  if (!prev && !next) return undefined
  return {
    ...(prev ?? {}),
    ...(next ?? {})
  }
}

export class SyncStateStore {
  readonly projectPath: string

  constructor(projectPath: string) {
    if (!projectPath || typeof projectPath !== 'string') {
      throw new CalendarPathError('Project path must be a non-empty string')
    }
    this.projectPath = projectPath
  }

  private getDataRoot(): string {
    const candidate = path.join(this.projectPath, SYNC_DATA_REL)
    assertInsideRoot(this.projectPath, candidate, false)
    return candidate
  }

  private getStatePath(): string {
    const root = this.getDataRoot()
    const target = path.join(root, SYNC_STATE_FILE_NAME)
    assertInsideRoot(root, target, false)
    return target
  }

  private getGitignorePath(): string {
    const root = this.getDataRoot()
    const target = path.join(root, GITIGNORE_FILE_NAME)
    assertInsideRoot(root, target, false)
    return target
  }

  private ensureGitignore(dataRoot: string): void {
    const gitignorePath = this.getGitignorePath()
    if (fs.existsSync(gitignorePath)) {
      const real = assertInsideRoot(dataRoot, gitignorePath, false)
      const existing = fs.readFileSync(real, 'utf8')
      if (existing === GITIGNORE_CONTENT) return
    }
    atomicWriteFile(dataRoot, gitignorePath, GITIGNORE_CONTENT)
  }

  read(): CalendarSyncStateFile {
    const statePath = this.getStatePath()
    if (!fs.existsSync(statePath)) {
      return createEmptySyncState()
    }
    const real = assertInsideRoot(this.getDataRoot(), statePath, false)
    const raw = fs.readFileSync(real, 'utf8')
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new CalendarValidationError('Corrupted sync-state.json')
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new CalendarValidationError('Invalid sync-state.json structure')
    }
    return cloneSyncState({
      ...createEmptySyncState(),
      ...(parsed as Partial<CalendarSyncStateFile>)
    })
  }

  mutate<T>(fn: (state: CalendarSyncStateFile) => T): T {
    const state = this.read()
    const result = fn(state)
    const dataRoot = this.getDataRoot()
    this.ensureGitignore(dataRoot)
    const statePath = this.getStatePath()
    const normalized = cloneSyncState(state)
    atomicWriteFile(dataRoot, statePath, `${JSON.stringify(normalized, null, 2)}\n`)
    return result
  }

  enqueueOutbox(input: EnqueueOutboxInput): OutboxOperation | null {
    return this.mutate((state) => {
      const now = new Date().toISOString()
      const idx = state.outbox.findIndex((op) => op.eventId === input.eventId)

      if (idx === -1) {
        const created: OutboxOperation = {
          id: crypto.randomUUID(),
          kind: input.kind,
          eventId: input.eventId,
          calendarId: input.calendarId,
          ...(input.remoteCalendarId !== undefined
            ? { remoteCalendarId: input.remoteCalendarId }
            : {}),
          ...(input.remoteEventId !== undefined ? { remoteEventId: input.remoteEventId } : {}),
          ...(input.payload !== undefined ? { payload: { ...input.payload } } : {}),
          attempts: 0,
          ...(input.lastError !== undefined ? { lastError: input.lastError } : {}),
          createdAt: now,
          updatedAt: now
        }
        state.outbox.push(created)
        return { ...created, ...(created.payload ? { payload: { ...created.payload } } : {}) }
      }

      const existing = state.outbox[idx]

      // create + delete -> drop
      if (existing.kind === 'create' && input.kind === 'delete') {
        state.outbox.splice(idx, 1)
        return null
      }

      // create + update -> create
      if (existing.kind === 'create' && input.kind === 'update') {
        const mergedPayload = mergePayload(existing.payload, input.payload)
        const coalesced: OutboxOperation = {
          ...existing,
          kind: 'create',
          calendarId: input.calendarId,
          remoteCalendarId: input.remoteCalendarId ?? existing.remoteCalendarId,
          remoteEventId: input.remoteEventId ?? existing.remoteEventId,
          ...(mergedPayload !== undefined ? { payload: mergedPayload } : {}),
          attempts: 0,
          updatedAt: now
        }
        delete coalesced.lastError
        state.outbox[idx] = coalesced
        return { ...coalesced, ...(coalesced.payload ? { payload: { ...coalesced.payload } } : {}) }
      }

      // update + update -> update
      if (existing.kind === 'update' && input.kind === 'update') {
        const mergedPayload = mergePayload(existing.payload, input.payload)
        const coalesced: OutboxOperation = {
          ...existing,
          kind: 'update',
          calendarId: input.calendarId,
          remoteCalendarId: input.remoteCalendarId ?? existing.remoteCalendarId,
          remoteEventId: input.remoteEventId ?? existing.remoteEventId,
          ...(mergedPayload !== undefined ? { payload: mergedPayload } : {}),
          attempts: 0,
          updatedAt: now
        }
        delete coalesced.lastError
        state.outbox[idx] = coalesced
        return { ...coalesced, ...(coalesced.payload ? { payload: { ...coalesced.payload } } : {}) }
      }

      // update + delete -> delete (and delete + delete -> delete)
      if (
        (existing.kind === 'update' || existing.kind === 'delete') &&
        input.kind === 'delete'
      ) {
        const coalesced: OutboxOperation = {
          id: existing.id,
          kind: 'delete',
          eventId: input.eventId,
          calendarId: input.calendarId,
          remoteCalendarId: input.remoteCalendarId ?? existing.remoteCalendarId,
          remoteEventId: input.remoteEventId ?? existing.remoteEventId,
          attempts: 0,
          createdAt: existing.createdAt,
          updatedAt: now
        }
        state.outbox[idx] = coalesced
        return { ...coalesced }
      }

      // Fallback (e.g. create+create or delete+create): replace with incoming operation
      const replaced: OutboxOperation = {
        id: existing.id,
        kind: existing.kind === 'delete' && input.kind === 'create' && (input.remoteEventId ?? existing.remoteEventId)
          ? 'update'
          : input.kind,
        eventId: input.eventId,
        calendarId: input.calendarId,
        remoteCalendarId: input.remoteCalendarId ?? existing.remoteCalendarId,
        remoteEventId: input.remoteEventId ?? existing.remoteEventId,
        ...(input.payload !== undefined ? { payload: { ...input.payload } } : {}),
        attempts: 0,
        createdAt: existing.createdAt,
        updatedAt: now
      }
      state.outbox[idx] = replaced
      return { ...replaced, ...(replaced.payload ? { payload: { ...replaced.payload } } : {}) }
    })
  }

  appendLog(entry: AppendSyncLogInput): void {
    this.mutate((state) => {
      const logEntry: SyncLogEntry = {
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        level: entry.level,
        action: entry.action,
        message: entry.message,
        ...(entry.calendarId !== undefined ? { calendarId: entry.calendarId } : {}),
        ...(entry.eventId !== undefined ? { eventId: entry.eventId } : {}),
        ...(entry.details !== undefined ? { details: { ...entry.details } } : {})
      }
      state.log.push(logEntry)
      if (state.log.length > MAX_LOG_ENTRIES) {
        state.log = state.log.slice(-MAX_LOG_ENTRIES)
      }
    })
  }
}
