/**
 * Non-committed, atomic sync runtime state store under `<project>/.piframe/extension-data/piframe-email/`.
 *
 * Pure Node stdlib + `../shared/*` only. Reading never creates `.piframe/` files;
 * the first mutation lazily writes `.gitignore` (`*\n`) and `sync-state.json`.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  EmailOutboxOp,
  EmailSyncLogEntry,
  EmailSyncStateFile
} from '../shared/types'
import {
  EMAIL_DATA_REL,
  EmailPathError,
  EmailValidationError,
  assertInsideRoot,
  assertSafeId,
  atomicWriteFile,
  ensureDataDir
} from './store'

const SYNC_STATE_FILE_NAME = 'sync-state.json'
const MAX_LOG_ENTRIES = 100

export type AppendSyncLogInput = Omit<EmailSyncLogEntry, 'id' | 'timestamp'> & {
  id?: string
  timestamp?: string
}

export type EnqueueOutboxInput = Omit<EmailOutboxOp, 'id' | 'createdAt' | 'updatedAt' | 'attempts'> & {
  updatedAt?: string
}

function createEmptySyncState(): EmailSyncStateFile {
  return {
    version: 1,
    accounts: {},
    outbox: [],
    tombstones: [],
    log: []
  }
}

function cloneSyncState(state: EmailSyncStateFile): EmailSyncStateFile {
  const accounts: EmailSyncStateFile['accounts'] = {}
  if (state.accounts && typeof state.accounts === 'object') {
    for (const [key, cursor] of Object.entries(state.accounts)) {
      accounts[key] = { ...cursor }
    }
  }
  return {
    version: 1,
    accounts,
    outbox: Array.isArray(state.outbox)
      ? state.outbox.map((op) => ({
          ...op,
          ...(op.payload
            ? {
                payload: {
                  ...op.payload,
                  ...(op.payload.labels ? { labels: [...op.payload.labels] } : {})
                }
              }
            : {})
        }))
      : [],
    tombstones: Array.isArray(state.tombstones)
      ? state.tombstones.map((tombstone) => ({ ...tombstone }))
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
  prev?: EmailOutboxOp['payload'],
  next?: EmailOutboxOp['payload']
): EmailOutboxOp['payload'] | undefined {
  if (!prev && !next) return undefined
  const merged: NonNullable<EmailOutboxOp['payload']> = {
    ...(prev ?? {}),
    ...(next ?? {})
  }
  if (merged.labels) {
    merged.labels = [...merged.labels]
  }
  return merged
}

export class SyncStateStore {
  readonly projectPath: string
  readonly rootDir: string

  constructor(projectPath: string) {
    if (!projectPath || typeof projectPath !== 'string') {
      throw new EmailPathError('Project path must be a non-empty string')
    }
    this.projectPath = projectPath
    const candidate = path.join(projectPath, EMAIL_DATA_REL)
    assertInsideRoot(projectPath, candidate, false)
    this.rootDir = candidate
  }

  private getStatePath(): string {
    const target = path.join(this.rootDir, SYNC_STATE_FILE_NAME)
    assertInsideRoot(this.rootDir, target, false)
    return target
  }

  read(): EmailSyncStateFile {
    const statePath = this.getStatePath()
    if (!fs.existsSync(statePath)) {
      return createEmptySyncState()
    }
    const real = assertInsideRoot(this.rootDir, statePath, false)
    const raw = fs.readFileSync(real, 'utf8')
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new EmailValidationError('Corrupted sync-state.json')
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new EmailValidationError('Invalid sync-state.json structure')
    }
    return cloneSyncState({
      ...createEmptySyncState(),
      ...(parsed as Partial<EmailSyncStateFile>)
    })
  }

  mutate(fn: (state: EmailSyncStateFile) => void): EmailSyncStateFile {
    const state = this.read()
    fn(state)
    if (state.log.length > MAX_LOG_ENTRIES) {
      state.log = state.log.slice(-MAX_LOG_ENTRIES)
    }
    const normalized = cloneSyncState(state)
    ensureDataDir(this.projectPath, this.rootDir)
    atomicWriteFile(this.rootDir, this.getStatePath(), `${JSON.stringify(normalized, null, 2)}\n`)
    return cloneSyncState(normalized)
  }

  appendLog(entry: AppendSyncLogInput): void {
    this.mutate((state) => {
      const logEntry: EmailSyncLogEntry = {
        id: entry.id ?? crypto.randomUUID(),
        timestamp: entry.timestamp ?? new Date().toISOString(),
        level: entry.level,
        action: entry.action,
        message: entry.message,
        ...(entry.accountId !== undefined ? { accountId: entry.accountId } : {}),
        ...(entry.messageId !== undefined ? { messageId: entry.messageId } : {}),
        ...(entry.details !== undefined ? { details: { ...entry.details } } : {})
      }
      state.log.push(logEntry)
      if (state.log.length > MAX_LOG_ENTRIES) {
        state.log = state.log.slice(-MAX_LOG_ENTRIES)
      }
    })
  }

  enqueueOutbox(op: EnqueueOutboxInput): EmailOutboxOp {
    const safeAccountId = assertSafeId(op.accountId, 'account')
    const safeMessageId = assertSafeId(op.messageId, 'message')
    let result!: EmailOutboxOp

    this.mutate((state) => {
      const now = op.updatedAt ?? new Date().toISOString()
      const idx = state.outbox.findIndex(
        (existing) =>
          existing.accountId === safeAccountId &&
          existing.messageId === safeMessageId &&
          existing.kind === op.kind
      )

      if (idx !== -1) {
        const existing = state.outbox[idx]
        const mergedPayload = mergePayload(existing.payload, op.payload)
        const coalesced: EmailOutboxOp = {
          id: existing.id,
          kind: existing.kind,
          accountId: safeAccountId,
          messageId: safeMessageId,
          ...(op.remoteId !== undefined
            ? { remoteId: op.remoteId }
            : existing.remoteId !== undefined
              ? { remoteId: existing.remoteId }
              : {}),
          ...(op.remoteThreadId !== undefined
            ? { remoteThreadId: op.remoteThreadId }
            : existing.remoteThreadId !== undefined
              ? { remoteThreadId: existing.remoteThreadId }
              : {}),
          ...(mergedPayload !== undefined ? { payload: mergedPayload } : {}),
          attempts: 0,
          ...(op.lastError !== undefined ? { lastError: op.lastError } : {}),
          createdAt: existing.createdAt,
          updatedAt: now
        }
        state.outbox[idx] = coalesced
        result = {
          ...coalesced,
          ...(coalesced.payload ? { payload: mergePayload(undefined, coalesced.payload) } : {})
        }
        return
      }

      const created: EmailOutboxOp = {
        id: crypto.randomUUID(),
        kind: op.kind,
        accountId: safeAccountId,
        messageId: safeMessageId,
        ...(op.remoteId !== undefined ? { remoteId: op.remoteId } : {}),
        ...(op.remoteThreadId !== undefined ? { remoteThreadId: op.remoteThreadId } : {}),
        ...(op.payload !== undefined ? { payload: mergePayload(undefined, op.payload) } : {}),
        attempts: 0,
        ...(op.lastError !== undefined ? { lastError: op.lastError } : {}),
        createdAt: now,
        updatedAt: now
      }
      state.outbox.push(created)
      result = {
        ...created,
        ...(created.payload ? { payload: mergePayload(undefined, created.payload) } : {})
      }
    })

    return result
  }

  removeAccountState(accountId: string): void {
    const safeAccountId = assertSafeId(accountId, 'account')
    if (!fs.existsSync(this.getStatePath())) return
    this.mutate((state) => {
      delete state.accounts[safeAccountId]
      state.outbox = state.outbox.filter((op) => op.accountId !== safeAccountId)
      state.tombstones = state.tombstones.filter((tombstone) => tombstone.accountId !== safeAccountId)
    })
  }
}
