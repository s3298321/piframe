import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EmailPathError } from '../src/main/store'
import { SyncStateStore } from '../src/main/sync-state-store'

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-email-sync-state-'))
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('SyncStateStore', () => {
  it('reads lazily without creating files or directories', () => {
    const store = new SyncStateStore(tmpDir)
    expect(store.read()).toEqual({
      version: 1,
      accounts: {},
      outbox: [],
      tombstones: [],
      log: []
    })
    expect(fs.existsSync(path.join(tmpDir, '.piframe'))).toBe(false)

    // Removing account state on an empty store also stays lazy
    store.removeAccountState('work')
    expect(fs.existsSync(path.join(tmpDir, '.piframe'))).toBe(false)
  })

  it('creates .gitignore containing "*\\n" on first mutation and persists atomically', () => {
    const store = new SyncStateStore(tmpDir)
    const updated = store.mutate((state) => {
      state.accounts.work = {
        accountId: 'work',
        historyId: '100',
        lastSyncedAt: '2026-12-31T00:00:00.000Z'
      }
    })

    expect(updated.accounts.work.historyId).toBe('100')
    expect(fs.readFileSync(path.join(store.rootDir, '.gitignore'), 'utf8')).toBe('*\n')
    expect(store.read().accounts.work.historyId).toBe('100')
  })

  it('caps sync log entries at 100', () => {
    const store = new SyncStateStore(tmpDir)
    for (let i = 1; i <= 125; i++) {
      store.appendLog({
        id: `log_${i}`,
        level: 'info',
        action: 'sync',
        message: `Entry ${i}`
      })
    }

    const state = store.read()
    expect(state.log).toHaveLength(100)
    expect(state.log[0].message).toBe('Entry 26')
    expect(state.log[99].message).toBe('Entry 125')
  })

  it('coalesces duplicate outbox ops for the same (accountId, messageId, kind)', () => {
    const store = new SyncStateStore(tmpDir)
    const first = store.enqueueOutbox({
      kind: 'markRead',
      accountId: 'work',
      messageId: 'msg_1',
      remoteId: 'rem_1',
      payload: { isRead: true },
      updatedAt: '2026-12-31T01:00:00.000Z'
    })
    const coalesced = store.enqueueOutbox({
      kind: 'markRead',
      accountId: 'work',
      messageId: 'msg_1',
      remoteId: 'rem_1',
      payload: { isRead: false },
      updatedAt: '2026-12-31T01:05:00.000Z'
    })
    const differentKind = store.enqueueOutbox({
      kind: 'toggleStar',
      accountId: 'work',
      messageId: 'msg_1',
      remoteId: 'rem_1',
      payload: { isStarred: true },
      updatedAt: '2026-12-31T01:06:00.000Z'
    })

    expect(coalesced.id).toBe(first.id)
    expect(coalesced.payload).toEqual({ isRead: false })
    expect(differentKind.id).not.toBe(first.id)

    const outbox = store.read().outbox
    expect(outbox).toHaveLength(2)
    expect(outbox[0].payload?.isRead).toBe(false)
    expect(outbox[1].payload?.isStarred).toBe(true)
  })

  it('removeAccountState purges cursors, outbox ops, and tombstones for the removed account only', () => {
    const store = new SyncStateStore(tmpDir)
    store.mutate((state) => {
      state.accounts.work = { accountId: 'work', historyId: '10' }
      state.accounts.personal = { accountId: 'personal', historyId: '20' }
      state.tombstones.push(
        { id: 'msg_w', accountId: 'work', remoteId: 'rw', deletedAt: '2026-12-31T00:00:00.000Z' },
        {
          id: 'msg_p',
          accountId: 'personal',
          remoteId: 'rp',
          deletedAt: '2026-12-31T00:00:00.000Z'
        }
      )
    })
    store.enqueueOutbox({
      kind: 'markRead',
      accountId: 'work',
      messageId: 'msg_1',
      payload: { isRead: true },
      updatedAt: '2026-12-31T00:00:00.000Z'
    })
    store.enqueueOutbox({
      kind: 'toggleStar',
      accountId: 'personal',
      messageId: 'msg_2',
      payload: { isStarred: true },
      updatedAt: '2026-12-31T00:00:00.000Z'
    })

    store.removeAccountState('work')
    const after = store.read()
    expect(after.accounts.work).toBeUndefined()
    expect(after.accounts.personal.historyId).toBe('20')
    expect(after.outbox.map((op) => op.accountId)).toEqual(['personal'])
    expect(after.tombstones.map((t) => t.accountId)).toEqual(['personal'])
  })

  it('validates accountId and messageId against traversal', () => {
    const store = new SyncStateStore(tmpDir)
    expect(() => store.removeAccountState('../evil')).toThrow(EmailPathError)
    expect(() =>
      store.enqueueOutbox({
        kind: 'markRead',
        accountId: 'work',
        messageId: 'a/b',
        updatedAt: '2026-12-31T00:00:00.000Z'
      })
    ).toThrow(EmailPathError)
  })
})
