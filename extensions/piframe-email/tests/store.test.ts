import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  EmailNotFoundError,
  EmailPathError,
  EmailStore,
  EmailValidationError
} from '../src/main/store'
import { markRemoteExplicitFields, type RemoteMessageRecord } from '../src/main/sync/types'
import type { EmailAccountSyncBinding } from '../src/shared/types'

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-email-store-'))
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('EmailStore', () => {
  it('stays lazy on construction and read operations (creates zero files or dirs)', () => {
    const store = new EmailStore(tmpDir)
    expect(store.rootDir).toBe(path.join(tmpDir, '.piframe', 'extension-data', 'piframe-email'))

    expect(store.listAccounts()).toEqual([])
    expect(store.getAccount('personal')).toBeNull()
    expect(store.listMessages()).toEqual([])
    expect(store.listThreads()).toEqual([])
    expect(store.getMessage('msg_missing')).toBeNull()
    expect(store.getThread('thr_missing')).toEqual([])
    expect(store.hasMessageBody('personal', 'msg_missing')).toBe(false)
    expect(store.findMessageByRemoteId('personal', 'rem_1')).toBeNull()
    expect(store.listDrafts()).toEqual([])
    expect(store.getDraft('drf_missing')).toBeNull()
    expect(store.getUnreadCountByAccount()).toEqual({})
    expect(store.getFolderCounts()).toEqual({
      inbox: 0,
      unread: 0,
      starred: 0,
      sent: 0,
      drafts: 0,
      archive: 0,
      trash: 0
    })

    expect(fs.existsSync(path.join(tmpDir, '.piframe'))).toBe(false)
    expect(fs.existsSync(store.rootDir)).toBe(false)
  })

  it('creates .gitignore containing "*\\n" on first write via createAccount or createDraft', () => {
    const storeA = new EmailStore(tmpDir)
    const acc = storeA.createAccount({
      id: 'work',
      name: 'Work Mail',
      email: 'Alice@Example.com'
    })
    expect(acc.email).toBe('alice@example.com')
    expect(acc.isDefault).toBe(true)
    expect(acc.visible).toBe(true)

    const gitignorePath = path.join(storeA.rootDir, '.gitignore')
    expect(fs.existsSync(gitignorePath)).toBe(true)
    expect(fs.readFileSync(gitignorePath, 'utf8')).toBe('*\n')
    expect(fs.existsSync(path.join(storeA.rootDir, 'accounts.json'))).toBe(true)

    const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-email-store-draft-'))
    try {
      const storeB = new EmailStore(tmpDir2)
      storeB.createDraft({
        accountId: 'personal',
        to: 'bob@example.com',
        subject: 'Hello',
        body: 'Hi Bob'
      })
      expect(fs.readFileSync(path.join(storeB.rootDir, '.gitignore'), 'utf8')).toBe('*\n')
      expect(fs.existsSync(path.join(storeB.rootDir, 'drafts.json'))).toBe(true)
    } finally {
      fs.rmSync(tmpDir2, { recursive: true, force: true })
    }
  })

  it('validates all IDs strictly against path traversal and invalid characters', () => {
    const store = new EmailStore(tmpDir)
    const badIds = ['../escape', 'a/b', 'a\\b', 'has.dot', 'has space', '', 'x'.repeat(129)]

    for (const bad of badIds) {
      expect(() => store.createAccount({ id: bad, name: 'Bad' })).toThrow(EmailPathError)
      expect(() => store.getAccount(bad)).toThrow(EmailPathError)
      expect(() => store.updateAccount(bad, { name: 'Bad' })).toThrow(EmailPathError)
      expect(() => store.removeAccount(bad)).toThrow(EmailPathError)
      expect(() => store.getMessage(bad)).toThrow(EmailPathError)
      expect(() => store.getThread(bad)).toThrow(EmailPathError)
      expect(() => store.getDraft(bad)).toThrow(EmailPathError)
      expect(() => store.hasMessageBody('work', bad)).toThrow(EmailPathError)
      expect(() => store.hasMessageBody(bad, 'msg_1')).toThrow(EmailPathError)
    }
  })

  it('joins authoritative sync bindings and auto-materializes stub accounts without writing disk', () => {
    const store = new EmailStore(tmpDir)
    const bindings: EmailAccountSyncBinding[] = [
      {
        accountId: 'personal-gmail',
        enabled: true,
        serverName: 'composio-main',
        preset: 'composio-gmail',
        toolkit: 'gmail',
        connectedAccountId: 'ca_123'
      }
    ]

    const views = store.listAccounts(bindings)
    expect(views).toHaveLength(1)
    expect(views[0].id).toBe('personal-gmail')
    expect(views[0].binding).toEqual(bindings[0])
    expect(views[0].resolvedPreset).toBe('composio-gmail')
    expect(views[0].unreadCount).toBe(0)
    expect(fs.existsSync(store.rootDir)).toBe(false)

    // Persist one account and verify join preserves persisted fields while adding stub for missing binding
    store.createAccount({
      id: 'personal-gmail',
      name: 'Personal',
      email: 'me@gmail.com',
      color: '#5ea8ff'
    })
    const secondBinding: EmailAccountSyncBinding = {
      accountId: 'work_outlook',
      enabled: true,
      serverName: 'composio-work',
      preset: 'composio-outlook',
      toolkit: 'outlook',
      connectedAccountId: 'ca_456'
    }
    const joined = store.listAccounts([...bindings, secondBinding])
    expect(joined).toHaveLength(2)
    expect(joined[0].name).toBe('Personal')
    expect(joined[0].binding?.connectedAccountId).toBe('ca_123')
    expect(joined[1].id).toBe('work_outlook')
    expect(joined[1].binding?.serverName).toBe('composio-work')
    expect(joined[1].binding?.toolkit).toBe('outlook')

    expect(store.getAccount('work_outlook', [...bindings, secondBinding])?.binding?.preset).toBe(
      'composio-outlook'
    )
  })

  it('supports account updates, default switching, and validation errors', () => {
    const store = new EmailStore(tmpDir)
    const a1 = store.createAccount({ id: 'a1', name: 'One', email: 'one@example.com' })
    const a2 = store.createAccount({
      id: 'a2',
      name: 'Two',
      email: 'two@example.com',
      isDefault: true
    })
    expect(a1.isDefault).toBe(true)
    expect(a2.isDefault).toBe(true)

    const all = store.listAccounts()
    expect(all.find((a) => a.id === 'a1')?.isDefault).toBe(false)
    expect(all.find((a) => a.id === 'a2')?.isDefault).toBe(true)

    const updated = store.updateAccount('a1', {
      name: 'Primary',
      signature: 'Best,\nOne',
      isDefault: true,
      resolvedPreset: 'composio-gmail',
      lastSyncedAt: '2026-12-31T00:00:00.000Z'
    })
    expect(updated.name).toBe('Primary')
    expect(updated.signature).toBe('Best,\nOne')
    expect(updated.isDefault).toBe(true)
    expect(store.getAccount('a2')?.isDefault).toBe(false)

    expect(() => store.createAccount({ id: 'a1', name: 'Dup' })).toThrow(EmailValidationError)
    expect(() => store.createAccount({ id: 'a3', name: '   ' })).toThrow(EmailValidationError)
    expect(() => store.updateAccount('missing', { name: 'Nope' })).toThrow(EmailNotFoundError)
  })

  it('upserts remote messages into summary index + per-message body file and searches metadata + textBody', () => {
    const store = new EmailStore(tmpDir)
    store.createAccount({ id: 'work', name: 'Work', email: 'me@work.dev' })

    const first = store.upsertRemoteMessage('work', {
      remoteId: 'gm_1',
      remoteThreadId: 'th_1',
      folder: 'inbox',
      from: 'Alice Smith <alice@vendor.com>',
      to: 'me@work.dev',
      subject: 'Q1 Roadmap',
      textBody: 'Please review the quantum widget schedule before Friday.',
      date: '2026-12-30T10:00:00.000Z',
      isRead: false,
      isStarred: false
    })
    expect(first.created).toBe(true)
    expect(first.updated).toBe(false)

    const second = store.upsertRemoteMessage('work', {
      remoteId: 'gm_2',
      remoteThreadId: 'th_1',
      folder: 'inbox',
      from: 'Bob Jones <bob@vendor.com>',
      to: 'me@work.dev',
      subject: 'Re: Q1 Roadmap',
      htmlBody: '<p>Adding the <b>budget deck</b> link.</p>',
      date: '2026-12-31T08:00:00.000Z',
      isRead: false,
      isStarred: true,
      hasAttachments: true,
      attachments: [{ filename: 'budget.pdf', mimeType: 'application/pdf', size: 1024 }]
    })
    expect(second.created).toBe(true)
    expect(second.message.threadId).toBe(first.message.threadId)

    const third = store.upsertRemoteMessage('work', {
      remoteId: 'gm_3',
      remoteThreadId: 'th_2',
      folder: 'inbox',
      from: 'Ops <ops@work.dev>',
      to: 'me@work.dev',
      subject: 'Deploy Status',
      textBody: 'Everything is green.',
      date: '2026-12-31T09:00:00.000Z',
      isRead: true
    })

    // Summary index exists and individual body files exist
    const indexPath = path.join(store.rootDir, 'messages-index.json')
    expect(fs.existsSync(indexPath)).toBe(true)
    const bodyPath = path.join(store.rootDir, 'messages', 'work', `${first.message.id}.json`)
    expect(fs.existsSync(bodyPath)).toBe(true)
    expect(store.hasMessageBody('work', first.message.id)).toBe(true)
    expect(store.findMessageByRemoteId('work', 'gm_1')?.id).toBe(first.message.id)

    // Threads grouped by (accountId, threadId) and sorted newest-first
    const threads = store.listThreads({ accountId: 'work' })
    expect(threads).toHaveLength(2)
    expect(threads[0].threadId).toBe(third.message.threadId)
    expect(threads[1].threadId).toBe(first.message.threadId)
    expect(threads[1].messageCount).toBe(2)
    expect(threads[1].unreadCount).toBe(2)
    expect(threads[1].isStarred).toBe(true)
    expect(threads[1].hasAttachments).toBe(true)
    expect(threads[1].messageIds).toEqual([first.message.id, second.message.id])

    // Full thread returns details oldest-first
    const detailThread = store.getThread(first.message.threadId, 'work')
    expect(detailThread).toHaveLength(2)
    expect(detailThread[0].textBody).toContain('quantum widget')
    expect(detailThread[1].textBody).toContain('budget deck')

    // Query matches metadata AND full cached textBody
    expect(store.listMessages({ query: 'alice@vendor.com' }).map((m) => m.id)).toEqual([
      first.message.id
    ])
    expect(store.listMessages({ query: 'quantum widget' }).map((m) => m.id)).toEqual([
      first.message.id
    ])

    // skipBodyWriteIfExists preserves body file while updating summary when preserveLocalFlags is false
    const bodyMtimeBefore = fs.statSync(bodyPath).mtimeMs
    const upsertedWithSkip = store.upsertRemoteMessage(
      'work',
      {
        remoteId: 'gm_1',
        remoteThreadId: 'th_1',
        folder: 'inbox',
        from: 'Alice Smith <alice@vendor.com>',
        subject: 'Q1 Roadmap',
        textBody: 'SHOULD NOT OVERWRITE BODY',
        date: '2026-12-30T10:00:00.000Z',
        isRead: true
      },
      { skipBodyWriteIfExists: true }
    )
    expect(upsertedWithSkip.created).toBe(false)
    expect(upsertedWithSkip.updated).toBe(true)
    expect(fs.statSync(bodyPath).mtimeMs).toBe(bodyMtimeBefore)
    const detail = store.getMessage(first.message.id)
    expect(detail?.isRead).toBe(true)
    expect(detail?.textBody).toContain('quantum widget')
    expect(detail?.to).toEqual([{ email: 'me@work.dev' }])

    // Flag-only sync update with omitted textBody/snippet/to keeps cached snippet and recipients
    const flagOnly = store.upsertRemoteMessage(
      'work',
      {
        remoteId: 'gm_1',
        from: 'Alice Smith <alice@vendor.com>',
        isRead: false
      },
      { skipBodyWriteIfExists: true }
    )
    expect(flagOnly.updated).toBe(true)
    expect(flagOnly.message.snippet).toContain('quantum widget')
    expect(flagOnly.message.to).toEqual([{ email: 'me@work.dev' }])
    expect(flagOnly.message.subject).toBe('Q1 Roadmap')
    expect(flagOnly.message.isRead).toBe(false)

    // preserveLocalFlags keeps local read/star/folder state
    store.markRead({ messageIds: [first.message.id] }, true)
    store.toggleStar(first.message.id, true)
    store.moveMessages({ messageIds: [first.message.id] }, 'archive')
    store.upsertRemoteMessage(
      'work',
      {
        remoteId: 'gm_1',
        remoteThreadId: 'th_1',
        folder: 'inbox',
        from: 'Alice Smith <alice@vendor.com>',
        subject: 'Q1 Roadmap',
        textBody: 'Updated body',
        date: '2026-12-30T10:00:00.000Z',
        isRead: false,
        isStarred: false
      },
      { preserveLocalFlags: true }
    )
    const preserved = store.getMessage(first.message.id)
    expect(preserved?.isRead).toBe(true)
    expect(preserved?.isStarred).toBe(true)
    expect(preserved?.folder).toBe('archive')
    expect(preserved?.textBody).toBe('Updated body')
  })

  it('supports markRead, toggleStar, moveMessages, counts, local sent messages, and cache pruning', () => {
    const store = new EmailStore(tmpDir)
    store.createAccount({ id: 'work', name: 'Work', email: 'me@work.dev' })

    const m1 = store.upsertRemoteMessage('work', {
      remoteId: 'r1',
      folder: 'inbox',
      from: 'a@example.com',
      subject: 'Oldest',
      textBody: 'one',
      date: '2026-12-01T00:00:00.000Z',
      isRead: false,
      isStarred: false
    }).message
    const m2 = store.upsertRemoteMessage('work', {
      remoteId: 'r2',
      folder: 'inbox',
      from: 'b@example.com',
      subject: 'Starred Old',
      textBody: 'two',
      date: '2026-12-02T00:00:00.000Z',
      isRead: false,
      isStarred: true
    }).message
    const m3 = store.upsertRemoteMessage('work', {
      remoteId: 'r3',
      folder: 'inbox',
      from: 'c@example.com',
      subject: 'Middle',
      textBody: 'three',
      date: '2026-12-03T00:00:00.000Z',
      isRead: true
    }).message
    const m4 = store.upsertRemoteMessage('work', {
      remoteId: 'r4',
      folder: 'inbox',
      from: 'd@example.com',
      subject: 'Newest',
      textBody: 'four',
      date: '2026-12-04T00:00:00.000Z',
      isRead: false
    }).message

    expect(store.getUnreadCountByAccount()).toEqual({ work: 3 })
    store.markRead({ messageIds: [m1.id] }, true)
    expect(store.getMessage(m1.id)?.isRead).toBe(true)
    expect(store.getUnreadCountByAccount()).toEqual({ work: 2 })

    store.toggleStar(m3.id, true)
    expect(store.getMessage(m3.id)?.isStarred).toBe(true)
    store.toggleStar(m3.id, false)
    expect(store.getMessage(m3.id)?.isStarred).toBe(false)
    expect(() => store.toggleStar('msg_missing', true)).toThrow(EmailNotFoundError)

    store.moveMessages({ messageIds: [m4.id] }, 'trash')
    expect(store.getFolderCounts()).toEqual({
      inbox: 3,
      unread: 1,
      starred: 1,
      sent: 0,
      drafts: 0,
      archive: 0,
      trash: 1
    })

    // Prune cache to 3 messages: m1 is oldest non-starred so m1 is evicted while starred m2 stays
    const evicted = store.pruneAccountCache('work', 3)
    expect(evicted).toBe(1)
    expect(store.getMessage(m1.id)).toBeNull()
    expect(store.hasMessageBody('work', m1.id)).toBe(false)
    expect(store.getMessage(m2.id)).not.toBeNull()
    expect(store.getMessage(m3.id)).not.toBeNull()
    expect(store.getMessage(m4.id)).not.toBeNull()

    // Local sent message uses account sender and lands in sent folder
    const sent = store.upsertLocalSentMessage({
      accountId: 'work',
      to: 'client@example.com',
      subject: 'Invoice',
      textBody: 'Attached is the invoice.',
      htmlBody: '<p>Attached is the invoice.</p>',
      messageIdHeader: '<sent-1@work.dev>',
      inReplyTo: '<orig-0@work.dev>',
      references: ['<orig-0@work.dev>']
    })
    expect(sent.folder).toBe('sent')
    expect(sent.isRead).toBe(true)
    expect(sent.from).toEqual({ name: 'Work', email: 'me@work.dev' })
    expect(store.getFolderCounts(['work']).sent).toBe(1)
    expect(store.getFolderCounts(['other']).sent).toBe(0)

    // Verify messages-index.json never leaks detail-only body or header fields
    const rawIndex = JSON.parse(
      fs.readFileSync(path.join(store.rootDir, 'messages-index.json'), 'utf8')
    ) as { messages: Array<Record<string, unknown>> }
    const sentIndexEntry = rawIndex.messages.find((item) => item.id === sent.id)
    expect(sentIndexEntry).toBeDefined()
    expect(sentIndexEntry).not.toHaveProperty('textBody')
    expect(sentIndexEntry).not.toHaveProperty('htmlBody')
    expect(sentIndexEntry).not.toHaveProperty('messageIdHeader')
    expect(sentIndexEntry).not.toHaveProperty('inReplyTo')
    expect(sentIndexEntry).not.toHaveProperty('references')

    const listedSent = store.listMessages({ folder: 'sent' })[0]
    expect(listedSent).not.toHaveProperty('textBody')
    expect(listedSent).not.toHaveProperty('htmlBody')
    expect(listedSent).not.toHaveProperty('messageIdHeader')
    expect(store.getMessage(sent.id)?.textBody).toBe('Attached is the invoice.')
    expect(store.getMessage(sent.id)?.messageIdHeader).toBe('<sent-1@work.dev>')
  })

  it('does not create empty body files on summary-only upserts until body content arrives', () => {
    const store = new EmailStore(tmpDir)
    store.createAccount({ id: 'work', name: 'Work', email: 'me@work.dev' })

    const summaryOnly = store.upsertRemoteMessage('work', {
      remoteId: 'hdr_only_1',
      folder: 'inbox',
      from: 'news@example.com',
      to: 'me@work.dev',
      subject: 'Weekly Digest',
      snippet: 'Top stories this week',
      date: '2026-12-31T08:00:00.000Z',
      isRead: false
    })
    expect(summaryOnly.created).toBe(true)
    expect(store.hasMessageBody('work', summaryOnly.message.id)).toBe(false)
    expect(
      fs.existsSync(path.join(store.rootDir, 'messages', 'work', `${summaryOnly.message.id}.json`))
    ).toBe(false)

    // Subsequent summary-only update with skipBodyWriteIfExists still leaves hasMessageBody false
    const flagUpdate = store.upsertRemoteMessage(
      'work',
      {
        remoteId: 'hdr_only_1',
        from: 'news@example.com',
        isRead: true
      },
      { skipBodyWriteIfExists: true }
    )
    expect(flagUpdate.updated).toBe(true)
    expect(flagUpdate.message.isRead).toBe(true)
    expect(flagUpdate.message.snippet).toBe('Top stories this week')
    expect(store.hasMessageBody('work', summaryOnly.message.id)).toBe(false)

    // Once actual body content arrives, body file is created and hasMessageBody flips to true
    const hydrated = store.upsertRemoteMessage(
      'work',
      {
        remoteId: 'hdr_only_1',
        from: 'news@example.com',
        textBody: 'Full newsletter body content.'
      },
      { skipBodyWriteIfExists: true }
    )
    expect(hydrated.updated).toBe(true)
    expect(store.hasMessageBody('work', summaryOnly.message.id)).toBe(true)
    expect(store.getMessage(summaryOnly.message.id)?.textBody).toBe('Full newsletter body content.')
  })

  it('keeps starred messages when pruneAccountCache cap is smaller than starred count', () => {
    const store = new EmailStore(tmpDir)
    store.createAccount({ id: 'work', name: 'Work', email: 'me@work.dev' })

    const s1 = store.upsertRemoteMessage('work', {
      remoteId: 's1',
      from: 'a@example.com',
      subject: 'Star 1',
      date: '2026-12-01T00:00:00.000Z',
      isStarred: true
    }).message
    const s2 = store.upsertRemoteMessage('work', {
      remoteId: 's2',
      from: 'b@example.com',
      subject: 'Star 2',
      date: '2026-12-02T00:00:00.000Z',
      isStarred: true
    }).message
    const u1 = store.upsertRemoteMessage('work', {
      remoteId: 'u1',
      from: 'c@example.com',
      subject: 'Unstarred',
      date: '2026-12-03T00:00:00.000Z',
      isStarred: false
    }).message

    expect(store.pruneAccountCache('work', 1)).toBe(1)
    expect(store.getMessage(u1.id)).toBeNull()
    expect(store.getMessage(s1.id)).not.toBeNull()
    expect(store.getMessage(s2.id)).not.toBeNull()
  })

  it('manages draft lifecycle and retains discarded/sent records for chat block history', () => {
    const store = new EmailStore(tmpDir)
    store.createAccount({ id: 'work', name: 'Work', email: 'me@work.dev' })

    const draft = store.createDraft({
      accountId: 'work',
      to: 'Alice <alice@example.com>',
      cc: 'bob@example.com',
      subject: 'Proposal',
      body: 'Draft v1'
    })
    expect(draft.status).toBe('draft')
    expect(draft.to).toEqual([{ name: 'Alice', email: 'alice@example.com' }])
    expect(store.getFolderCounts().drafts).toBe(1)

    const updated = store.updateDraft(draft.id, {
      id: draft.id,
      subject: 'Proposal v2',
      body: 'Draft v2'
    })
    expect(updated.subject).toBe('Proposal v2')
    expect(updated.body).toBe('Draft v2')

    const sending = store.setDraftStatus(draft.id, 'sending')
    expect(sending.status).toBe('sending')

    const sent = store.setDraftStatus(draft.id, 'sent', {
      sentAt: '2026-12-31T05:00:00.000Z',
      sentMessageId: 'msg_sent_1',
      lastError: null
    })
    expect(sent.status).toBe('sent')
    expect(sent.sentAt).toBe('2026-12-31T05:00:00.000Z')
    expect(sent.sentMessageId).toBe('msg_sent_1')
    expect(sent.lastError).toBeUndefined()
    expect(store.listDrafts()).toEqual([])
    expect(store.listDrafts({ includeTerminal: true })).toHaveLength(1)
    expect(store.getDraft(draft.id)?.status).toBe('sent')

    // Discarded draft remains readable by getDraft(id) but hidden from listDrafts()
    const draft2 = store.createDraft({
      accountId: 'work',
      to: 'charlie@example.com',
      subject: 'Temp',
      body: 'Discard me'
    })
    expect(store.listDrafts()).toHaveLength(1)
    const deleted = store.deleteDraft(draft2.id)
    expect(deleted.deleted).toBe(true)
    expect(deleted.draft?.status).toBe('discarded')
    expect(store.listDrafts()).toEqual([])
    expect(store.getDraft(draft2.id)?.status).toBe('discarded')
    expect(store.getFolderCounts().drafts).toBe(0)
    expect(store.deleteDraft('drf_missing')).toEqual({ deleted: false })
  })

  it('removeAccount deletes message dir, clears index entries, removes account, and discards active drafts', () => {
    const store = new EmailStore(tmpDir)
    store.createAccount({ id: 'work', name: 'Work', email: 'me@work.dev' })
    store.createAccount({ id: 'personal', name: 'Personal', email: 'me@home.dev' })

    const workMsg = store.upsertRemoteMessage('work', {
      remoteId: 'w1',
      from: 'boss@work.dev',
      subject: 'Work note',
      textBody: 'secret work body'
    }).message
    const personalMsg = store.upsertRemoteMessage('personal', {
      remoteId: 'p1',
      from: 'friend@home.dev',
      subject: 'Personal note',
      textBody: 'keep me'
    }).message

    const workDraft = store.createDraft({
      accountId: 'work',
      to: 'x@work.dev',
      subject: 'Work draft',
      body: 'body'
    })
    const workSentDraft = store.createDraft({
      accountId: 'work',
      to: 'y@work.dev',
      subject: 'Already sent',
      body: 'sent'
    })
    store.setDraftStatus(workSentDraft.id, 'sent', { sentAt: '2026-12-30T00:00:00.000Z' })
    const personalDraft = store.createDraft({
      accountId: 'personal',
      to: 'z@home.dev',
      subject: 'Keep draft',
      body: 'stay'
    })

    const result = store.removeAccount('work')
    expect(result).toEqual({
      removed: true,
      purgedMessages: 1,
      discardedDrafts: 1
    })

    expect(store.getAccount('work')).toBeNull()
    expect(store.getAccount('personal')?.isDefault).toBe(true)
    expect(fs.existsSync(path.join(store.rootDir, 'messages', 'work'))).toBe(false)
    expect(store.getMessage(workMsg.id)).toBeNull()
    expect(store.getMessage(personalMsg.id)).not.toBeNull()

    expect(store.getDraft(workDraft.id)?.status).toBe('discarded')
    expect(store.getDraft(workDraft.id)?.lastError).toBe('Account removed')
    expect(store.getDraft(workSentDraft.id)?.status).toBe('sent')
    expect(store.getDraft(personalDraft.id)?.status).toBe('draft')
    expect(store.listDrafts()).toHaveLength(1)
  })

  it('rejects deleteDraft on sending/sent drafts and non-string subject/body in updateDraft', () => {
    const store = new EmailStore(tmpDir)
    store.createAccount({ id: 'work', name: 'Work', email: 'me@work.dev' })

    const draft = store.createDraft({
      accountId: 'work',
      to: 'alice@example.com',
      subject: 'Initial',
      body: 'Body'
    })

    expect(() =>
      store.updateDraft(draft.id, { subject: 123 as unknown as string })
    ).toThrow(EmailValidationError)
    expect(() =>
      store.updateDraft(draft.id, { body: { text: 'nope' } as unknown as string })
    ).toThrow(EmailValidationError)

    store.setDraftStatus(draft.id, 'sending')
    expect(() => store.deleteDraft(draft.id)).toThrow(EmailValidationError)
    expect(store.getDraft(draft.id)?.status).toBe('sending')

    store.setDraftStatus(draft.id, 'sent', { sentAt: '2026-12-31T05:00:00.000Z' })
    expect(() => store.deleteDraft(draft.id)).toThrow(EmailValidationError)
    expect(store.getDraft(draft.id)?.status).toBe('sent')
  })

  it('treats corrupted body files containing raw HTML in textBody without htmlBody as needing re-hydration', () => {
    const store = new EmailStore(tmpDir)
    store.createAccount({ id: 'gmail', name: 'Gmail', email: 'me@gmail.com' })

    const corrupted = store.upsertRemoteMessage('gmail', {
      remoteId: 'gm_corrupt_1',
      folder: 'inbox',
      from: 'Twitch <no-reply@twitch.tv>',
      to: 'me@gmail.com',
      subject: 'Gift sub',
      textBody: '<!doctype html><html><body><p>Raw HTML leaked into textBody</p></body></html>',
      date: '2026-12-31T21:30:00.000Z'
    }).message

    expect(store.hasMessageBody('gmail', corrupted.id)).toBe(false)

    // Subsequent upsert with skipBodyWriteIfExists: true overwrites the corrupted body file
    store.upsertRemoteMessage(
      'gmail',
      {
        remoteId: 'gm_corrupt_1',
        folder: 'inbox',
        from: 'Twitch <no-reply@twitch.tv>',
        to: 'me@gmail.com',
        subject: 'Gift sub',
        textBody: 'Clean plain text',
        htmlBody: '<div><p>Rendered HTML</p></div>',
        date: '2026-12-31T21:30:00.000Z'
      },
      { skipBodyWriteIfExists: true }
    )

    expect(store.hasMessageBody('gmail', corrupted.id)).toBe(true)
    const healed = store.getMessage(corrupted.id)
    expect(healed?.textBody).toBe('Clean plain text')
    expect(healed?.htmlBody).toBe('<div><p>Rendered HTML</p></div>')
  })

  it('preserves existing sender, subject, date, and flags when upserting an incomplete remote stub', () => {
    const store = new EmailStore(tmpDir)
    store.createAccount({ id: 'gmail', name: 'Gmail', email: 'me@gmail.com' })

    const created = store.upsertRemoteMessage('gmail', {
      remoteId: 'gm_meta_1',
      remoteThreadId: 'thr_meta_1',
      folder: 'inbox',
      labels: ['INBOX', 'UNREAD', 'STARRED'],
      from: 'Netflix <info@members.netflix.com>',
      to: 'me@gmail.com',
      subject: 'NFL Netflix Gameday',
      snippet: 'Watch live soon',
      textBody: 'Watch live soon',
      date: '2026-12-31T16:04:24.000Z',
      isRead: false,
      isStarred: true
    }).message

    // Simulate an ids_only stub with empty/fabricated fields and empty explicit field set
    const incompleteStub: RemoteMessageRecord = markRemoteExplicitFields(
      {
        remoteId: 'gm_meta_1',
        remoteThreadId: 'thr_meta_1',
        folder: 'inbox',
        labels: [],
        from: { email: '' },
        to: [],
        subject: '',
        snippet: '',
        date: '2027-01-01T21:16:55.483Z',
        isRead: true,
        isStarred: false,
        hasAttachments: false
      },
      new Set()
    )

    store.upsertRemoteMessage('gmail', incompleteStub, { skipBodyWriteIfExists: true })

    const after = store.findMessageByRemoteId('gmail', 'gm_meta_1')
    expect(after?.id).toBe(created.id)
    expect(after?.from).toEqual({ name: 'Netflix', email: 'info@members.netflix.com' })
    expect(after?.subject).toBe('NFL Netflix Gameday')
    expect(after?.date).toBe('2026-12-31T16:04:24.000Z')
    expect(after?.labels).toEqual(['INBOX', 'UNREAD', 'STARRED'])
    expect(after?.isRead).toBe(false)
    expect(after?.isStarred).toBe(true)
    expect(after?.to).toEqual([{ email: 'me@gmail.com' }])
  })

  it('self-heals corrupted summary index entries with empty sender and subject from intact cached body files', () => {
    const store = new EmailStore(tmpDir)
    store.createAccount({ id: 'gmail', name: 'Gmail', email: 'me@gmail.com' })

    const created = store.upsertRemoteMessage('gmail', {
      remoteId: 'gm_heal_1',
      remoteThreadId: 'thr_heal_1',
      folder: 'inbox',
      labels: ['INBOX', 'UNREAD'],
      from: 'Twitch <no-reply@twitch.tv>',
      to: 'me@gmail.com',
      subject: 'Gift sub received',
      textBody: 'Enjoy your sub',
      date: '2026-12-31T21:30:50.000Z',
      isRead: false,
      isStarred: false
    }).message

    // Simulate the 0.2.3 bug having clobbered messages-index.json while leaving the body file intact
    const indexPath = path.join(store.rootDir, 'messages-index.json')
    const rawIndex = JSON.parse(fs.readFileSync(indexPath, 'utf8'))
    rawIndex.messages[0].from = { email: '' }
    rawIndex.messages[0].subject = ''
    rawIndex.messages[0].date = '2027-01-01T21:16:55.483Z'
    rawIndex.messages[0].labels = []
    rawIndex.messages[0].isRead = true
    fs.writeFileSync(indexPath, `${JSON.stringify(rawIndex, null, 2)}\n`, 'utf8')

    const listed = store.listMessages({ accountId: 'gmail' })
    expect(listed).toHaveLength(1)
    expect(listed[0].id).toBe(created.id)
    expect(listed[0].from).toEqual({ name: 'Twitch', email: 'no-reply@twitch.tv' })
    expect(listed[0].subject).toBe('Gift sub received')
    expect(listed[0].date).toBe('2026-12-31T21:30:50.000Z')
    expect(listed[0].labels).toEqual(['INBOX', 'UNREAD'])
    expect(listed[0].isRead).toBe(false)

    // Verify the repaired summary was persisted back to messages-index.json
    const persistedIndex = JSON.parse(fs.readFileSync(indexPath, 'utf8'))
    expect(persistedIndex.messages[0].subject).toBe('Gift sub received')
    expect(persistedIndex.messages[0].from).toEqual({ name: 'Twitch', email: 'no-reply@twitch.tv' })
  })
})
