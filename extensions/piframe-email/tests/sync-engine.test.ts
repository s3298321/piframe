import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EmailStore } from '../src/main/store'
import { SyncStateStore } from '../src/main/sync-state-store'
import { EmailSyncEngine } from '../src/main/sync/engine'
import {
  EmailSyncAuthRequiredError,
  markRemoteExplicitFields,
  type EmailPullMessagesParams,
  type EmailPullMessagesResult,
  type EmailSyncAdapter,
  type ModifyMessagePayload,
  type RemoteMessageRecord,
  type RemoteProfileInfo,
  type SendEmailPayload,
  type SendEmailResult
} from '../src/main/sync/types'
import type {
  EmailAccountSyncBinding,
  EmailProbeResult,
  EmailSyncSettings,
  EmailSyncStatusSnapshot
} from '../src/shared/types'

let tmpDir: string

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeRemoteMessage(overrides: Partial<RemoteMessageRecord> & { remoteId: string }): RemoteMessageRecord {
  return {
    remoteThreadId: `rthr_${overrides.remoteId}`,
    folder: 'inbox',
    labels: ['INBOX'],
    from: { name: 'Sender', email: 'sender@example.com' },
    to: [{ name: 'Me', email: 'me@example.com' }],
    subject: `Subject ${overrides.remoteId}`,
    snippet: `Snippet ${overrides.remoteId}`,
    date: '2026-12-30T10:00:00.000Z',
    isRead: false,
    isStarred: false,
    hasAttachments: false,
    ...overrides
  }
}

interface MockAdapterControls {
  adapter: EmailSyncAdapter
  getMessageCalls: string[]
  pullCalls: EmailPullMessagesParams[]
  searchCalls: Array<{ query: string; limit?: number }>
  sendCalls: SendEmailPayload[]
  modifyCalls: Array<{ remoteId: string; patch: ModifyMessagePayload }>
  trashCalls: string[]
}

function createMockAdapter(
  providerKey: string,
  overrides?: {
    pullMessages?: (
      params: EmailPullMessagesParams | undefined,
      getMessage: (remoteId: string) => Promise<RemoteMessageRecord | null>
    ) => Promise<EmailPullMessagesResult>
    getMessage?: (remoteId: string) => Promise<RemoteMessageRecord | null>
    searchMessages?: (query: string, limit?: number) => Promise<RemoteMessageRecord[]>
    sendEmail?: (payload: SendEmailPayload) => Promise<SendEmailResult>
    modifyMessage?: (remoteId: string, patch: ModifyMessagePayload) => Promise<void>
    trashMessage?: (remoteId: string) => Promise<void>
    getProfile?: () => Promise<RemoteProfileInfo | null>
    probe?: () => Promise<EmailProbeResult>
  }
): MockAdapterControls {
  const getMessageCalls: string[] = []
  const pullCalls: EmailPullMessagesParams[] = []
  const searchCalls: Array<{ query: string; limit?: number }> = []
  const sendCalls: SendEmailPayload[] = []
  const modifyCalls: Array<{ remoteId: string; patch: ModifyMessagePayload }> = []
  const trashCalls: string[] = []

  const getMessageImpl = async (remoteId: string): Promise<RemoteMessageRecord | null> => {
    getMessageCalls.push(remoteId)
    if (overrides?.getMessage) return overrides.getMessage(remoteId)
    return makeRemoteMessage({
      remoteId,
      textBody: `Body for ${remoteId}`,
      htmlBody: `<p>Body for ${remoteId}</p>`
    })
  }

  const adapter: EmailSyncAdapter = {
    providerKey,
    probe: async () =>
      overrides?.probe
        ? overrides.probe()
        : {
            ok: true,
            serverName: providerKey,
            detectedPreset: 'composio-gmail',
            toolCount: 8,
            matchedTools: {}
          },
    getProfile: async () => (overrides?.getProfile ? overrides.getProfile() : null),
    pullMessages: async (params?: EmailPullMessagesParams) => {
      pullCalls.push(params ?? {})
      if (overrides?.pullMessages) {
        return overrides.pullMessages(params, getMessageImpl)
      }
      return { messages: [] }
    },
    searchMessages: async (query: string, limit?: number) => {
      searchCalls.push({ query, limit })
      if (overrides?.searchMessages) return overrides.searchMessages(query, limit)
      return []
    },
    getMessage: getMessageImpl,
    sendEmail: async (payload: SendEmailPayload) => {
      sendCalls.push(payload)
      if (overrides?.sendEmail) return overrides.sendEmail(payload)
      return {
        remoteId: `sent_${sendCalls.length}`,
        remoteThreadId: payload.remoteThreadId ?? `rthr_sent_${sendCalls.length}`,
        sentAt: '2026-12-31T05:00:00.000Z'
      }
    },
    modifyMessage: async (remoteId: string, patch: ModifyMessagePayload) => {
      modifyCalls.push({ remoteId, patch })
      if (overrides?.modifyMessage) return overrides.modifyMessage(remoteId, patch)
    },
    trashMessage: async (remoteId: string) => {
      trashCalls.push(remoteId)
      if (overrides?.trashMessage) return overrides.trashMessage(remoteId)
    }
  }

  return {
    adapter,
    getMessageCalls,
    pullCalls,
    searchCalls,
    sendCalls,
    modifyCalls,
    trashCalls
  }
}

function makeBinding(
  accountId: string,
  overrides?: Partial<EmailAccountSyncBinding>
): EmailAccountSyncBinding {
  return {
    accountId,
    enabled: true,
    serverName: `mcp-${accountId}`,
    preset: 'auto',
    ...overrides
  }
}

function makeConfig(
  accounts: EmailAccountSyncBinding[],
  overrides?: Partial<EmailSyncSettings>
): EmailSyncSettings {
  return {
    enabled: true,
    accounts,
    pollIntervalSeconds: 60,
    autoPushOnChange: true,
    lookbackDays: 30,
    maxMessagesPerAccount: 50,
    ...overrides
  }
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-email-engine-'))
})

afterEach(() => {
  vi.useRealTimers()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('EmailSyncEngine', () => {
  it('isolates multi-account failures so auth_required on Gmail does not block Outlook sync', async () => {
    const store = new EmailStore(tmpDir)
    const syncStateStore = new SyncStateStore(tmpDir)
    store.createAccount({ id: 'gmail', name: 'Gmail', email: 'alice@gmail.com', isDefault: true })
    store.createAccount({ id: 'outlook', name: 'Outlook', email: 'alice@outlook.com' })

    const connectUrl = 'https://connect.composio.dev/gmail-reauth'
    const gmailMock = createMockAdapter('gmail', {
      pullMessages: async () => {
        throw new EmailSyncAuthRequiredError('Gmail connection expired', {
          layer: 'toolkit',
          connectUrl
        })
      }
    })
    const outlookMock = createMockAdapter('outlook', {
      pullMessages: async (params, getMessage) => {
        const stub = makeRemoteMessage({
          remoteId: 'out-1',
          subject: 'Outlook Quarterly Review',
          from: { name: 'Bob', email: 'bob@outlook.com' }
        })
        if (!params?.shouldHydrate || params.shouldHydrate(stub)) {
          const detail = await getMessage(stub.remoteId)
          return {
            messages: [
              detail ? { ...detail, ...stub, textBody: detail.textBody, htmlBody: detail.htmlBody } : stub
            ]
          }
        }
        return { messages: [stub] }
      }
    })

    const statuses: EmailSyncStatusSnapshot[] = []
    const onDataChanged = vi.fn()
    const engine = new EmailSyncEngine({
      store,
      syncStateStore,
      getConfig: () =>
        makeConfig([
          makeBinding('gmail', { preset: 'composio-gmail', toolkit: 'gmail' }),
          makeBinding('outlook', { preset: 'composio-outlook', toolkit: 'outlook' })
        ]),
      createAdapter: (binding) =>
        binding.accountId === 'gmail' ? gmailMock.adapter : outlookMock.adapter,
      onDataChanged,
      onDraftChanged: vi.fn(),
      onStatusChanged: (status) => statuses.push(status)
    })

    try {
      const result = await engine.syncNow()

      expect(result.state).toBe('auth_required')
      expect(result.accounts.gmail.state).toBe('auth_required')
      expect(result.accounts.gmail.authLayer).toBe('toolkit')
      expect(result.accounts.gmail.connectUrl).toBe(connectUrl)
      expect(result.accounts.gmail.lastError).toContain('Gmail connection expired')

      expect(result.accounts.outlook.state).toBe('idle')
      expect(result.accounts.outlook.lastError).toBeNull()
      expect(result.accounts.outlook.lastSyncedAt).toBeTruthy()

      const outlookMessages = store.listMessages({ accountId: 'outlook' })
      expect(outlookMessages).toHaveLength(1)
      expect(outlookMessages[0].subject).toBe('Outlook Quarterly Review')
      expect(store.getMessage(outlookMessages[0].id)?.textBody).toBe('Body for out-1')
      expect(onDataChanged).toHaveBeenCalled()
      expect(statuses.length).toBeGreaterThan(0)
    } finally {
      engine.dispose()
    }
  })

  it('reconciles full-window metadata changes while selectively hydrating bodies only when missing', async () => {
    const store = new EmailStore(tmpDir)
    const syncStateStore = new SyncStateStore(tmpDir)
    store.createAccount({ id: 'gmail', name: 'Gmail', email: 'alice@gmail.com', isDefault: true })

    let pullRound = 0
    const mock = createMockAdapter('gmail', {
      pullMessages: async (params, getMessage) => {
        pullRound++
        const stubs: RemoteMessageRecord[] =
          pullRound === 1
            ? [
                makeRemoteMessage({
                  remoteId: 'gm-1',
                  folder: 'inbox',
                  isRead: false,
                  subject: 'First message'
                }),
                makeRemoteMessage({
                  remoteId: 'gm-2',
                  folder: 'inbox',
                  isRead: false,
                  subject: 'Second message'
                })
              ]
            : pullRound === 2
              ? [
                  makeRemoteMessage({
                    remoteId: 'gm-1',
                    folder: 'archive',
                    labels: [],
                    isRead: true,
                    subject: 'First message'
                  }),
                  makeRemoteMessage({
                    remoteId: 'gm-2',
                    folder: 'inbox',
                    isRead: false,
                    subject: 'Second message'
                  })
                ]
              : [
                  makeRemoteMessage({
                    remoteId: 'gm-1',
                    folder: 'archive',
                    labels: [],
                    isRead: true,
                    subject: 'First message'
                  }),
                  makeRemoteMessage({
                    remoteId: 'gm-2',
                    folder: 'inbox',
                    isRead: false,
                    subject: 'Second message'
                  })
                ]

        const out: RemoteMessageRecord[] = []
        for (const stub of stubs) {
          if (!params?.shouldHydrate || params.shouldHydrate(stub)) {
            const detail = await getMessage(stub.remoteId)
            out.push(detail ? { ...stub, ...detail } : stub)
          } else {
            out.push(stub)
          }
        }
        return { messages: out }
      }
    })

    const engine = new EmailSyncEngine({
      store,
      syncStateStore,
      getConfig: () => makeConfig([makeBinding('gmail', { preset: 'composio-gmail' })]),
      createAdapter: () => mock.adapter,
      onDataChanged: vi.fn(),
      onDraftChanged: vi.fn(),
      onStatusChanged: vi.fn()
    })

    try {
      // First sync pulls 2 messages and calls getMessage twice.
      await engine.syncNow()
      expect(mock.getMessageCalls).toEqual(['gm-1', 'gm-2'])
      expect(mock.pullCalls[0].lookbackDays).toBe(30)
      expect(mock.pullCalls[0].maxMessages).toBe(50)

      const firstMsg = store.findMessageByRemoteId('gmail', 'gm-1')!
      expect(firstMsg.isRead).toBe(false)
      expect(firstMsg.folder).toBe('inbox')
      expect(store.getMessage(firstMsg.id)?.textBody).toBe('Body for gm-1')

      // Second sync returns updated metadata for gm-1 (read + archived), calls getMessage 0 times.
      mock.getMessageCalls.length = 0
      await engine.syncNow()
      expect(mock.getMessageCalls).toEqual([])
      expect(mock.pullCalls[1].cursor).toBeUndefined()

      const updatedMsg1 = store.findMessageByRemoteId('gmail', 'gm-1')!
      expect(updatedMsg1.isRead).toBe(true)
      expect(updatedMsg1.folder).toBe('archive')
      expect(store.getMessage(updatedMsg1.id)?.textBody).toBe('Body for gm-1')

      // If a cached body file disappears from disk, only that message is re-hydrated.
      const msg2 = store.findMessageByRemoteId('gmail', 'gm-2')!
      fs.unlinkSync(path.join(store.rootDir, 'messages', 'gmail', `${msg2.id}.json`))
      expect(store.hasMessageBody('gmail', msg2.id)).toBe(false)

      await engine.syncNow()
      expect(mock.getMessageCalls).toEqual(['gm-2'])
      expect(store.getMessage(msg2.id)?.textBody).toBe('Body for gm-2')
    } finally {
      engine.dispose()
    }
  })

  it('pushes outbox ops with 400ms debounce and prevents concurrent pulls from clobbering pending local state', async () => {
    vi.useFakeTimers()
    const store = new EmailStore(tmpDir)
    const syncStateStore = new SyncStateStore(tmpDir)
    store.createAccount({ id: 'gmail', name: 'Gmail', email: 'alice@gmail.com', isDefault: true })

    const seeded = store.upsertRemoteMessage('gmail', {
      remoteId: 'gm-10',
      folder: 'inbox',
      isRead: false,
      isStarred: false,
      from: { email: 'boss@example.com' },
      to: [{ email: 'alice@gmail.com' }],
      subject: 'Urgent',
      textBody: 'Please review',
      date: '2026-12-30T10:00:00.000Z'
    }).message

    const pullDeferred = createDeferred<EmailPullMessagesResult>()
    let blockNextPull = true

    const mock = createMockAdapter('gmail', {
      pullMessages: async () => {
        if (blockNextPull) {
          blockNextPull = false
          return pullDeferred.promise
        }
        return {
          messages: [
            makeRemoteMessage({
              remoteId: 'gm-10',
              folder: 'inbox',
              isRead: false,
              isStarred: false,
              textBody: 'Please review'
            })
          ]
        }
      }
    })

    const engine = new EmailSyncEngine({
      store,
      syncStateStore,
      getConfig: () => makeConfig([makeBinding('gmail', { preset: 'composio-gmail' })]),
      createAdapter: () => mock.adapter,
      onDataChanged: vi.fn(),
      onDraftChanged: vi.fn(),
      onStatusChanged: vi.fn()
    })

    try {
      // Start a pull that returns stale unread/inbox state for gm-10.
      const syncPromise = engine.syncNow()

      // While pull is in flight, mutate gm-10 locally and enqueue outbox ops.
      store.markRead({ messageIds: [seeded.id] }, true)
      engine.handleLocalMutation({
        kind: 'markRead',
        accountId: 'gmail',
        messageId: seeded.id,
        remoteId: 'gm-10',
        payload: { isRead: true }
      })
      store.moveMessages({ messageIds: [seeded.id] }, 'archive')
      engine.handleLocalMutation({
        kind: 'moveFolder',
        accountId: 'gmail',
        messageId: seeded.id,
        remoteId: 'gm-10',
        payload: { folder: 'archive', previousFolder: 'inbox' }
      })
      expect(syncStateStore.read().outbox).toHaveLength(2)

      // Resolve the stale remote pull; local flags must win and outbox must drain to adapter.
      pullDeferred.resolve({
        messages: [
          makeRemoteMessage({
            remoteId: 'gm-10',
            folder: 'inbox',
            isRead: false,
            isStarred: false,
            textBody: 'Please review'
          })
        ]
      })

      await syncPromise

      const after = store.getMessage(seeded.id)!
      expect(after.isRead).toBe(true)
      expect(after.folder).toBe('archive')
      expect(mock.modifyCalls).toEqual([
        { remoteId: 'gm-10', patch: { isRead: true, remoteThreadId: 'rthr_gm-10' } },
        { remoteId: 'gm-10', patch: { folder: 'archive', remoteThreadId: 'rthr_gm-10' } }
      ])
      expect(syncStateStore.read().outbox).toHaveLength(0)

      // Debounced auto-push on trash mutation waits 400ms.
      store.moveMessages({ messageIds: [seeded.id] }, 'trash')
      engine.handleLocalMutation({
        kind: 'trash',
        accountId: 'gmail',
        messageId: seeded.id,
        remoteId: 'gm-10'
      })
      expect(mock.trashCalls).toHaveLength(0)

      await vi.advanceTimersByTimeAsync(399)
      expect(mock.trashCalls).toHaveLength(0)

      await vi.advanceTimersByTimeAsync(1)
      expect(mock.trashCalls).toEqual(['gm-10'])
      expect(syncStateStore.read().outbox).toHaveLength(0)
    } finally {
      engine.dispose()
    }
  })

  it('sends drafts synchronously with idempotency locking, reply metadata, local Sent copy, and retry after failure', async () => {
    const store = new EmailStore(tmpDir)
    const syncStateStore = new SyncStateStore(tmpDir)
    store.createAccount({ id: 'gmail', name: 'Gmail', email: 'alice@gmail.com', isDefault: true })

    const incoming = store.upsertRemoteMessage('gmail', {
      remoteId: 'gm-orig',
      remoteThreadId: 'rthr-orig',
      folder: 'inbox',
      from: { name: 'Carol', email: 'carol@example.com' },
      to: [{ email: 'alice@gmail.com' }],
      subject: 'Lunch?',
      textBody: 'Free tomorrow?',
      messageIdHeader: '<orig-1@example.com>',
      date: '2026-12-30T11:00:00.000Z'
    }).message

    const firstSendDeferred = createDeferred<SendEmailResult>()
    let sendAttempt = 0
    const mock = createMockAdapter('gmail', {
      sendEmail: async () => {
        sendAttempt++
        if (sendAttempt === 1) {
          return firstSendDeferred.promise
        }
        return {
          remoteId: 'gm-sent-retry',
          remoteThreadId: 'rthr-orig',
          sentAt: '2026-12-31T05:15:00.000Z'
        }
      }
    })

    const onDraftChanged = vi.fn()
    const onDataChanged = vi.fn()
    const engine = new EmailSyncEngine({
      store,
      syncStateStore,
      getConfig: () => makeConfig([makeBinding('gmail', { preset: 'composio-gmail' })]),
      createAdapter: () => mock.adapter,
      onDataChanged,
      onDraftChanged,
      onStatusChanged: vi.fn()
    })

    try {
      const draft = store.createDraft({
        accountId: 'gmail',
        to: 'carol@example.com',
        subject: 'Re: Lunch?',
        body: 'Yes, noon works!',
        replyToMessageId: incoming.id,
        threadId: incoming.threadId
      })

      // Fire two concurrent sendDraft calls — second must reject without calling adapter twice.
      const firstSend = engine.sendDraft(draft.id)
      const duplicateSend = engine.sendDraft(draft.id)

      await expect(duplicateSend).rejects.toThrow(/already being sent/i)
      expect(mock.sendCalls).toHaveLength(1)
      expect(store.getDraft(draft.id)?.status).toBe('sending')
      expect(onDraftChanged).toHaveBeenCalledWith(draft.id)

      expect(mock.sendCalls[0]).toMatchObject({
        to: [{ email: 'carol@example.com' }],
        subject: 'Re: Lunch?',
        body: 'Yes, noon works!',
        replyToMessageId: 'gm-orig',
        remoteThreadId: 'rthr-orig',
        inReplyTo: '<orig-1@example.com>'
      })

      // Simulate transient failure on first attempt -> draft transitions to failed with lastError.
      firstSendDeferred.reject(new Error('SMTP 503 temporary failure'))
      await expect(firstSend).rejects.toThrow('SMTP 503 temporary failure')

      const failedDraft = store.getDraft(draft.id)!
      expect(failedDraft.status).toBe('failed')
      expect(failedDraft.lastError).toBe('SMTP 503 temporary failure')

      // Retry after failure -> succeeds, appends Sent copy, emits events.
      const retryResult = await engine.sendDraft(draft.id)
      expect(mock.sendCalls).toHaveLength(2)
      expect(retryResult.draft.status).toBe('sent')
      expect(retryResult.draft.sentMessageId).toBe(retryResult.sentMessage.id)
      expect(retryResult.draft.sentAt).toBe('2026-12-31T05:15:00.000Z')
      expect(retryResult.draft.lastError).toBeUndefined()

      expect(retryResult.sentMessage.folder).toBe('sent')
      expect(retryResult.sentMessage.remoteId).toBe('gm-sent-retry')
      expect(retryResult.sentMessage.threadId).toBe(incoming.threadId)
      expect(store.getMessage(retryResult.sentMessage.id)?.textBody).toBe('Yes, noon works!')
      expect(onDataChanged).toHaveBeenCalled()

      // Sending an already-sent draft must reject without calling adapter again.
      await expect(engine.sendDraft(draft.id)).rejects.toThrow(/sent/i)
      expect(mock.sendCalls).toHaveLength(2)
    } finally {
      engine.dispose()
    }
  })

  it('never marks a draft failed or double-sends if local persistence throws after remote send succeeds', async () => {
    const store = new EmailStore(tmpDir)
    const syncStateStore = new SyncStateStore(tmpDir)
    store.createAccount({ id: 'gmail', name: 'Gmail', email: 'alice@gmail.com', isDefault: true })
    const mock = createMockAdapter('gmail')

    const onDraftChanged = vi.fn()
    const engine = new EmailSyncEngine({
      store,
      syncStateStore,
      getConfig: () => makeConfig([makeBinding('gmail', { preset: 'composio-gmail' })]),
      createAdapter: () => mock.adapter,
      onDataChanged: vi.fn(),
      onDraftChanged,
      onStatusChanged: vi.fn()
    })

    const upsertSpy = vi
      .spyOn(store, 'upsertLocalSentMessage')
      .mockImplementationOnce(() => {
        throw new Error('ENOSPC: no space left on device')
      })

    try {
      const draft = store.createDraft({
        accountId: 'gmail',
        to: 'recipient@example.com',
        subject: 'Contract',
        body: 'Signed copy attached.'
      })

      await expect(engine.sendDraft(draft.id)).rejects.toThrow('ENOSPC: no space left on device')
      expect(upsertSpy).toHaveBeenCalledTimes(1)
      expect(mock.sendCalls).toHaveLength(1)

      const persisted = store.getDraft(draft.id)!
      expect(persisted.status).toBe('sent')
      expect(persisted.sentAt).toBe('2026-12-31T05:00:00.000Z')
      expect(persisted.lastError).toContain('sent remotely')
      expect(persisted.lastError).toContain('ENOSPC: no space left on device')
      expect(onDraftChanged).toHaveBeenCalledWith(draft.id)

      // Retrying must reject without invoking adapter.sendEmail a second time.
      await expect(engine.sendDraft(draft.id)).rejects.toThrow(/sent/i)
      expect(mock.sendCalls).toHaveLength(1)
    } finally {
      upsertSpy.mockRestore()
      engine.dispose()
    }
  })

  it('sendDirect sends via default enabled account and records local Sent copy', async () => {
    const store = new EmailStore(tmpDir)
    const syncStateStore = new SyncStateStore(tmpDir)
    store.createAccount({ id: 'work', name: 'Work', email: 'me@company.com', isDefault: true })
    const mock = createMockAdapter('work')

    const onDataChanged = vi.fn()
    const engine = new EmailSyncEngine({
      store,
      syncStateStore,
      getConfig: () => makeConfig([makeBinding('work', { preset: 'composio-outlook' })]),
      createAdapter: () => mock.adapter,
      onDataChanged,
      onDraftChanged: vi.fn(),
      onStatusChanged: vi.fn()
    })

    try {
      const sent = await engine.sendDirect({
        to: 'team@company.com',
        subject: 'Status Update',
        body: 'All systems go.'
      })

      expect(mock.sendCalls).toHaveLength(1)
      expect(sent.accountId).toBe('work')
      expect(sent.folder).toBe('sent')
      expect(sent.to).toEqual([{ email: 'team@company.com' }])
      expect(sent.remoteId).toBe('sent_1')
      expect(store.getMessage(sent.id)?.textBody).toBe('All systems go.')
      expect(onDataChanged).toHaveBeenCalled()
    } finally {
      engine.dispose()
    }
  })

  it('searchRemote searches enabled adapters, hydrates matches into store, and preserves sync cursors', async () => {
    const store = new EmailStore(tmpDir)
    const syncStateStore = new SyncStateStore(tmpDir)
    store.createAccount({ id: 'gmail', name: 'Gmail', email: 'alice@gmail.com', isDefault: true })
    store.createAccount({ id: 'outlook', name: 'Outlook', email: 'alice@outlook.com' })

    syncStateStore.mutate((state) => {
      state.accounts.gmail = {
        accountId: 'gmail',
        cursor: 'gm-cursor-123',
        historyId: '998877',
        lastSyncedAt: '2026-12-30T08:00:00.000Z'
      }
      state.accounts.outlook = {
        accountId: 'outlook',
        deltaLink: 'https://graph.microsoft.com/delta/abc',
        lastSyncedAt: '2026-12-30T09:00:00.000Z'
      }
    })

    const gmailMock = createMockAdapter('gmail', {
      searchMessages: async () => [
        makeRemoteMessage({
          remoteId: 'gm-search-1',
          subject: 'Invoice 2026',
          date: '2026-12-20T12:00:00.000Z'
        })
      ]
    })
    const outlookMock = createMockAdapter('outlook', {
      searchMessages: async () => [
        makeRemoteMessage({
          remoteId: 'out-search-1',
          subject: 'Invoice Reminder',
          date: '2026-12-25T12:00:00.000Z'
        })
      ]
    })

    const engine = new EmailSyncEngine({
      store,
      syncStateStore,
      getConfig: () =>
        makeConfig([
          makeBinding('gmail', { preset: 'composio-gmail' }),
          makeBinding('outlook', { preset: 'composio-outlook' })
        ]),
      createAdapter: (binding) =>
        binding.accountId === 'gmail' ? gmailMock.adapter : outlookMock.adapter,
      onDataChanged: vi.fn(),
      onDraftChanged: vi.fn(),
      onStatusChanged: vi.fn()
    })

    try {
      const results = await engine.searchRemote({ query: 'invoice', limit: 10 })

      expect(gmailMock.searchCalls).toEqual([{ query: 'invoice', limit: 10 }])
      expect(outlookMock.searchCalls).toEqual([{ query: 'invoice', limit: 10 }])
      expect(gmailMock.getMessageCalls).toEqual(['gm-search-1'])
      expect(outlookMock.getMessageCalls).toEqual(['out-search-1'])

      expect(results).toHaveLength(2)
      expect(results[0].remoteId).toBe('out-search-1')
      expect(results[1].remoteId).toBe('gm-search-1')

      expect(store.getMessage(results[0].id)?.textBody).toBe('Body for out-search-1')
      expect(store.getMessage(results[1].id)?.textBody).toBe('Body for gm-search-1')

      // Existing sync cursors must remain untouched.
      const stateAfter = syncStateStore.read()
      expect(stateAfter.accounts.gmail).toEqual({
        accountId: 'gmail',
        cursor: 'gm-cursor-123',
        historyId: '998877',
        lastSyncedAt: '2026-12-30T08:00:00.000Z'
      })
      expect(stateAfter.accounts.outlook).toEqual({
        accountId: 'outlook',
        deltaLink: 'https://graph.microsoft.com/delta/abc',
        lastSyncedAt: '2026-12-30T09:00:00.000Z'
      })
    } finally {
      engine.dispose()
    }
  })

  it('applies per-account exponential backoff and clears timers cleanly on dispose', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-31T05:00:00.000Z'))

    const store = new EmailStore(tmpDir)
    const syncStateStore = new SyncStateStore(tmpDir)
    store.createAccount({ id: 'gmail', name: 'Gmail', email: 'alice@gmail.com', isDefault: true })
    store.createAccount({ id: 'outlook', name: 'Outlook', email: 'alice@outlook.com' })

    let gmailAttempts = 0
    const gmailMock = createMockAdapter('gmail', {
      pullMessages: async () => {
        gmailAttempts++
        throw new Error('Network timeout')
      }
    })
    const outlookMock = createMockAdapter('outlook', {
      pullMessages: async () => ({ messages: [] })
    })

    let config = makeConfig([
      makeBinding('gmail', { preset: 'composio-gmail' }),
      makeBinding('outlook', { preset: 'composio-outlook' })
    ])

    const engine = new EmailSyncEngine({
      store,
      syncStateStore,
      getConfig: () => config,
      createAdapter: (binding) =>
        binding.accountId === 'gmail' ? gmailMock.adapter : outlookMock.adapter,
      onDataChanged: vi.fn(),
      onDraftChanged: vi.fn(),
      onStatusChanged: vi.fn()
    })

    const first = await engine.syncNow()
    expect(first.accounts.gmail.state).toBe('error')
    expect(first.accounts.gmail.nextRetryAt).toBe('2026-12-31T05:00:30.000Z')
    expect(first.accounts.outlook.state).toBe('idle')
    expect(gmailAttempts).toBe(1)

    await vi.advanceTimersByTimeAsync(30_000)
    expect(gmailAttempts).toBe(2)
    expect(engine.getStatus().accounts.gmail.nextRetryAt).toBe('2026-12-31T05:01:30.000Z')

    // Changing the server binding resets error/backoff status for that account.
    config = makeConfig([
      makeBinding('gmail', { preset: 'composio-gmail', serverName: 'mcp-gmail-v2' }),
      makeBinding('outlook', { preset: 'composio-outlook' })
    ])
    const refreshed = engine.refreshConfigStatus()
    expect(refreshed.accounts.gmail.state).toBe('idle')
    expect(refreshed.accounts.gmail.nextRetryAt).toBeNull()
    expect(refreshed.accounts.gmail.lastError).toBeNull()

    // Start polling, then dispose; no further sync calls should fire.
    engine.startPolling()
    engine.dispose()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(gmailAttempts).toBe(2)
  })

  it('treats lookbackDays: 0 as no cutoff and logs synced message counts', async () => {
    const store = new EmailStore(tmpDir)
    const syncStateStore = new SyncStateStore(tmpDir)
    store.createAccount({ id: 'gmail', name: 'Gmail', email: 'alice@gmail.com', isDefault: true })

    const mock = createMockAdapter('gmail', {
      pullMessages: async () => ({
        messages: [makeRemoteMessage({ remoteId: 'r_old_1', subject: 'Older email' })]
      })
    })
    const config = makeConfig([makeBinding('gmail')], { lookbackDays: 0 })

    const engine = new EmailSyncEngine({
      store,
      syncStateStore,
      getConfig: () => config,
      createAdapter: () => mock.adapter,
      now: () => Date.parse('2026-12-31T06:00:00.000Z')
    })

    const status = await engine.syncNow()
    expect(status.state).toBe('idle')
    expect(mock.pullCalls).toHaveLength(1)
    expect(mock.pullCalls[0].lookbackDays).toBeUndefined()

    const logs = syncStateStore.read().log
    expect(logs.some((entry) => entry.action === 'sync_complete' && /1 message/i.test(entry.message))).toBe(true)
  })

  it('does not clobber existing cached message metadata if a subsequent sync yields an incomplete stub', async () => {
    const store = new EmailStore(tmpDir)
    const syncStateStore = new SyncStateStore(tmpDir)
    store.createAccount({ id: 'gmail', name: 'Gmail', email: 'alice@gmail.com', isDefault: true })

    // Initial sync caches full message + body
    store.upsertRemoteMessage('gmail', {
      remoteId: 'gm_keep_1',
      remoteThreadId: 'rthr_1',
      folder: 'inbox',
      labels: ['INBOX', 'UNREAD'],
      from: 'Patreon <no-reply@updates.patreon.com>',
      to: 'alice@gmail.com',
      subject: 'Last chance for 50% off',
      snippet: 'Last day to enjoy your offer',
      textBody: 'Full body text',
      date: '2027-01-01T13:22:56.000Z',
      isRead: false,
      isStarred: false
    })

    const mock = createMockAdapter('gmail', {
      pullMessages: async () => ({
        messages: [
          markRemoteExplicitFields(
            {
              remoteId: 'gm_keep_1',
              remoteThreadId: 'rthr_1',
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
        ]
      })
    })

    const engine = new EmailSyncEngine({
      store,
      syncStateStore,
      getConfig: () => makeConfig([makeBinding('gmail', { preset: 'composio-gmail' })], { maxMessagesPerAccount: 100 }),
      createAdapter: () => mock.adapter
    })

    try {
      await engine.syncNow()
      const msg = store.findMessageByRemoteId('gmail', 'gm_keep_1')
      expect(msg?.from).toEqual({ name: 'Patreon', email: 'no-reply@updates.patreon.com' })
      expect(msg?.subject).toBe('Last chance for 50% off')
      expect(msg?.date).toBe('2027-01-01T13:22:56.000Z')
      expect(msg?.isRead).toBe(false)
    } finally {
      engine.dispose()
    }
  })
})
