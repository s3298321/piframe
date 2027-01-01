import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EVENT_EMAIL_CHANGED,
  EVENT_EMAIL_DRAFT_CHANGED,
  EVENT_EMAIL_SYNC_STATUS,
  EXTENSION_ID,
  type BackendRpcHandler,
  type EmailDraft,
  type EmailGlobalBridge,
  type EmailProbeResult,
  type EmailSnapshot,
  type ExtensionBackendMcpApi,
  type ExtensionBackendSettingsApi,
  type ExtensionMcpToolCallResult,
  type ExtensionMcpToolDescriptor,
  type ExtensionSettingsReadScope,
  type ExtensionSettingsScope,
  type ExtensionSettingsTarget,
  type PiframeExtensionSettingsChangedEvent,
  type PiframeMainContext
} from '../src/shared/types'
import { EmailStore } from '../src/main/store'
import { SyncStateStore } from '../src/main/sync-state-store'
import { activate } from '../src/main/index'

const tmpDirs: string[] = []
const disposers: Array<() => void> = []

function makeTempProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-email-mainrpc-'))
  tmpDirs.push(dir)
  return dir
}

function createMockSettings(initial?: {
  user?: Record<string, unknown>
  project?: Record<string, unknown>
}): {
  settings: ExtensionBackendSettingsApi
  userMap: Map<string, unknown>
  projectMap: Map<string, unknown>
} {
  const userMap = new Map<string, unknown>(Object.entries(initial?.user ?? {}))
  const projectMap = new Map<string, unknown>(Object.entries(initial?.project ?? {}))
  const listeners = new Set<(event: PiframeExtensionSettingsChangedEvent) => void>()

  const emitChange = (scope: ExtensionSettingsScope, key?: string) => {
    const event: PiframeExtensionSettingsChangedEvent = {
      extensionId: EXTENSION_ID,
      target: 'piframe',
      scope,
      ...(key !== undefined ? { key } : {})
    }
    for (const listener of listeners) {
      listener(event)
    }
  }

  const getMap = (scope: ExtensionSettingsScope) => (scope === 'project' ? projectMap : userMap)

  const settings: ExtensionBackendSettingsApi = {
    getAll(
      scope: ExtensionSettingsReadScope = 'effective',
      _target?: ExtensionSettingsTarget
    ): Record<string, unknown> {
      if (scope === 'user') return Object.fromEntries(userMap)
      if (scope === 'project') return Object.fromEntries(projectMap)
      return {
        ...Object.fromEntries(userMap),
        ...Object.fromEntries(projectMap)
      }
    },
    get(key, scope = 'effective') {
      if (scope === 'user') return userMap.get(key)
      if (scope === 'project') return projectMap.get(key)
      return projectMap.has(key) ? projectMap.get(key) : userMap.get(key)
    },
    set(key, value, scope = 'project') {
      getMap(scope).set(key, value)
      emitChange(scope, key)
    },
    delete(key, scope = 'project') {
      getMap(scope).delete(key)
      emitChange(scope, key)
    },
    reset(scope = 'project') {
      getMap(scope).clear()
      emitChange(scope)
    },
    getSecretStatus(key) {
      return { key, configured: false, source: 'none' }
    },
    listSecrets() {
      return []
    },
    setSecret(key) {
      return { key, configured: true, source: 'stored' }
    },
    deleteSecret() {},
    resolveSecret() {
      return undefined
    },
    onChange(handler) {
      listeners.add(handler)
      return () => {
        listeners.delete(handler)
      }
    }
  }

  return { settings, userMap, projectMap }
}

function createMockMcp(overrides?: {
  listTools?: (serverName: string) => Promise<ExtensionMcpToolDescriptor[]>
  callTool?: (
    serverName: string,
    toolName: string,
    args?: Record<string, unknown>
  ) => Promise<ExtensionMcpToolCallResult>
}): ExtensionBackendMcpApi {
  return {
    listServers: () => [
      {
        name: 'composio',
        scope: 'global',
        enabled: true,
        transport: 'http',
        usesOAuth: true,
        hasStoredOAuthCredentials: true
      }
    ],
    listTools: overrides?.listTools ?? (async () => []),
    callTool: overrides?.callTool ?? (async () => ({ content: [] }))
  }
}

function createHarness(options?: {
  projectPath?: string | null
  userSettings?: Record<string, unknown>
  projectSettings?: Record<string, unknown>
  mcp?: ExtensionBackendMcpApi
  onEmit?: (event: string, payload?: unknown) => void
}) {
  const projectPath = options?.projectPath === undefined ? makeTempProject() : options.projectPath
  const rpcs = new Map<string, BackendRpcHandler>()
  const events: Array<{ event: string; payload?: unknown }> = []
  const resumeListeners = new Set<() => void>()
  const mockSettings = createMockSettings({
    user: options?.userSettings,
    project: options?.projectSettings
  })

  const ctx: PiframeMainContext = {
    extensionId: EXTENSION_ID,
    extensionDir: path.resolve(import.meta.dirname, '..'),
    projectPath,
    registerRpc(method, handler) {
      rpcs.set(method, handler)
    },
    emit(event, payload) {
      events.push({ event, payload })
      options?.onEmit?.(event, payload)
    },
    settings: mockSettings.settings,
    files: {
      stat: () => {
        throw new Error('unused')
      },
      readText: () => {
        throw new Error('unused')
      },
      readBytes: () => {
        throw new Error('unused')
      },
      writeText: () => {
        throw new Error('unused')
      },
      writeBytes: () => {
        throw new Error('unused')
      }
    },
    mcp: options?.mcp ?? createMockMcp(),
    onSystemResume(handler) {
      resumeListeners.add(handler)
      return () => {
        resumeListeners.delete(handler)
      }
    }
  }

  const dispose = activate(ctx)
  disposers.push(dispose)

  const call = async <T = unknown>(method: string, params?: unknown): Promise<T> => {
    const handler = rpcs.get(method)
    if (!handler) throw new Error(`RPC not registered: ${method}`)
    return (await handler(params)) as T
  }

  return {
    projectPath,
    rpcs,
    events,
    settings: mockSettings,
    call,
    dispose,
    triggerResume: () => {
      for (const listener of resumeListeners) listener()
    }
  }
}

afterEach(() => {
  while (disposers.length > 0) {
    disposers.pop()?.()
  }
  delete (globalThis as { __PIFRAME__?: unknown }).__PIFRAME__
  delete (globalThis as { __PIFRAME_EMAIL__?: EmailGlobalBridge }).__PIFRAME_EMAIL__
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

describe('piframe-email main RPC backend', () => {
  it('registers all expected email.* RPC handlers and cleans up global bridge on dispose', () => {
    const h = createHarness()
    const expected = [
      'email.getSnapshot',
      'email.getMessage',
      'email.getThread',
      'email.listAccounts',
      'email.createAccount',
      'email.updateAccount',
      'email.removeAccount',
      'email.listDrafts',
      'email.getDraft',
      'email.createDraft',
      'email.updateDraft',
      'email.deleteDraft',
      'email.sendDraft',
      'email.sendDirect',
      'email.markRead',
      'email.toggleStar',
      'email.archive',
      'email.trash',
      'email.moveFolder',
      'email.searchRemote',
      'email.setActiveContext',
      'email.openInWorkspace',
      'email.listMcpServers',
      'email.probeSync',
      'email.syncNow',
      'email.getSyncStatus',
      'email.getSyncLogs',
      'email.clearSyncLogs'
    ]
    for (const method of expected) {
      expect(h.rpcs.has(method), `missing RPC ${method}`).toBe(true)
    }

    const bridge = (globalThis as { __PIFRAME_EMAIL__?: EmailGlobalBridge }).__PIFRAME_EMAIL__
    expect(bridge).toBeDefined()
    expect(bridge?.projectPath).toBe(h.projectPath)
    expect(typeof bridge?.getActiveContext).toBe('function')
    expect(typeof bridge?.listAccounts).toBe('function')
    expect(typeof bridge?.notifyChanged).toBe('function')
    expect(typeof bridge?.notifyDraftChanged).toBe('function')
    expect(typeof bridge?.notifyMutation).toBe('function')
    expect(typeof bridge?.sendDraft).toBe('function')
    expect(typeof bridge?.sendDirect).toBe('function')
    expect(typeof bridge?.searchRemote).toBe('function')
    expect(typeof bridge?.syncNow).toBe('function')

    h.dispose()
    expect((globalThis as { __PIFRAME_EMAIL__?: EmailGlobalBridge }).__PIFRAME_EMAIL__).toBeUndefined()
  })

  it('reads sync.enabled and sync.accounts strictly from project scope (never inherited from user)', async () => {
    const h = createHarness({
      userSettings: {
        'sync.enabled': true,
        'sync.accounts': [
          {
            accountId: 'acc_global_leak',
            enabled: true,
            serverName: 'composio',
            preset: 'composio-gmail'
          }
        ],
        'sync.pollIntervalSeconds': 45,
        'sync.lookbackDays': 14,
        'ui.density': 'compact',
        'ui.blockRemoteImages': false
      }
    })

    const snap = await h.call<EmailSnapshot>('email.getSnapshot')
    expect(snap.syncSettings.enabled).toBe(false)
    expect(snap.syncSettings.accounts).toEqual([])
    expect(snap.syncStatus.state).toBe('disabled')
    // Inheritable defaults DO inherit from user scope.
    expect(snap.syncSettings.pollIntervalSeconds).toBe(45)
    expect(snap.syncSettings.lookbackDays).toBe(14)
    expect(snap.uiSettings.density).toBe('compact')
    expect(snap.uiSettings.blockRemoteImages).toBe(false)
  })

  it('emits both email.draftChanged and email.changed on createDraft, updateDraft, sendDraft, and deleteDraft', async () => {
    const sentPayloads: Array<Record<string, unknown>> = []
    const mcp = createMockMcp({
      listTools: async () => [
        {
          name: 'GMAIL_SEND_EMAIL',
          inputSchema: {
            type: 'object',
            properties: {
              recipient_email: { type: 'string' },
              subject: { type: 'string' },
              body: { type: 'string' }
            }
          }
        },
        {
          name: 'GMAIL_FETCH_EMAILS',
          inputSchema: { type: 'object', properties: { max_results: { type: 'number' } } }
        },
        {
          name: 'GMAIL_MOVE_TO_TRASH',
          inputSchema: { type: 'object', properties: { message_id: { type: 'string' } } }
        }
      ],
      callTool: async (_server, tool, args) => {
        if (tool === 'GMAIL_SEND_EMAIL') {
          sentPayloads.push(args ?? {})
          return {
            content: [{ type: 'text', text: JSON.stringify({ data: { id: 'gm_sent_1', threadId: 'thr_1' } }) }]
          }
        }
        return { content: [{ type: 'text', text: JSON.stringify({ data: { messages: [] } }) }] }
      }
    })

    const h = createHarness({
      mcp,
      projectSettings: {
        'sync.enabled': true,
        'sync.pollIntervalSeconds': 0,
        'sync.accounts': [
          {
            accountId: 'acc_work',
            enabled: true,
            serverName: 'composio',
            preset: 'composio-gmail'
          }
        ]
      }
    })

    const created = await h.call<EmailDraft>('email.createDraft', {
      accountId: 'acc_work',
      to: 'alex@example.com',
      subject: 'Hello',
      body: 'First body'
    })
    expect(
      h.events.some(
        (e) =>
          e.event === EVENT_EMAIL_DRAFT_CHANGED &&
          (e.payload as { draftId?: string; status?: string; draft?: EmailDraft })?.draftId === created.id &&
          (e.payload as { status?: string })?.status === 'draft' &&
          (e.payload as { draft?: EmailDraft })?.draft?.subject === 'Hello'
      )
    ).toBe(true)
    expect(h.events.some((e) => e.event === EVENT_EMAIL_CHANGED)).toBe(true)

    h.events.length = 0
    const updated = await h.call<EmailDraft>('email.updateDraft', {
      id: created.id,
      subject: 'Updated hello',
      body: 'Second body'
    })
    expect(updated.subject).toBe('Updated hello')
    expect(
      h.events.some(
        (e) =>
          e.event === EVENT_EMAIL_DRAFT_CHANGED &&
          (e.payload as { draftId?: string; draft?: EmailDraft })?.draftId === created.id &&
          (e.payload as { draft?: EmailDraft })?.draft?.subject === 'Updated hello'
      )
    ).toBe(true)
    expect(h.events.some((e) => e.event === EVENT_EMAIL_CHANGED)).toBe(true)

    h.events.length = 0
    const sendResult = await h.call<{ draft: EmailDraft; sentMessage: { id: string } }>('email.sendDraft', {
      id: created.id
    })
    expect(sendResult.draft.status).toBe('sent')
    expect(sentPayloads).toHaveLength(1)
    expect(
      h.events.some(
        (e) =>
          e.event === EVENT_EMAIL_DRAFT_CHANGED &&
          (e.payload as { draftId?: string; status?: string })?.draftId === created.id &&
          (e.payload as { status?: string })?.status === 'sent'
      )
    ).toBe(true)
    expect(h.events.some((e) => e.event === EVENT_EMAIL_CHANGED)).toBe(true)

    // Delete a separate draft and verify both events fire.
    const toDelete = await h.call<EmailDraft>('email.createDraft', {
      accountId: 'acc_work',
      to: 'bob@example.com',
      subject: 'Scratch',
      body: 'Discard me'
    })
    h.events.length = 0
    const deleted = await h.call<{ deleted: boolean; draft: EmailDraft }>('email.deleteDraft', {
      id: toDelete.id
    })
    expect(deleted.deleted).toBe(true)
    expect(deleted.draft.status).toBe('discarded')
    expect(
      h.events.some(
        (e) =>
          e.event === EVENT_EMAIL_DRAFT_CHANGED &&
          (e.payload as { draftId?: string; status?: string })?.draftId === toDelete.id &&
          (e.payload as { status?: string })?.status === 'discarded'
      )
    ).toBe(true)
    expect(h.events.some((e) => e.event === EVENT_EMAIL_CHANGED)).toBe(true)
  })

  it('removeAccount updates project-only sync.accounts, purges messages, discards drafts, clears sync state, and emits events', async () => {
    const h = createHarness({
      projectSettings: {
        'sync.enabled': true,
        'sync.pollIntervalSeconds': 0,
        'sync.accounts': [
          {
            accountId: 'acc_a',
            enabled: true,
            serverName: 'composio',
            preset: 'composio-gmail'
          },
          {
            accountId: 'acc_b',
            enabled: true,
            serverName: 'composio',
            preset: 'composio-outlook'
          }
        ]
      }
    })

    const store = new EmailStore(h.projectPath!)
    const syncState = new SyncStateStore(h.projectPath!)
    store.createAccount({ id: 'acc_a', name: 'Work Gmail', email: 'work@example.com' })
    store.createAccount({ id: 'acc_b', name: 'Personal Outlook', email: 'me@outlook.com' })
    store.upsertRemoteMessage('acc_a', {
      remoteId: 'rm_1',
      from: 'boss@example.com',
      to: [{ email: 'work@example.com' }],
      subject: 'Secret',
      textBody: 'Top secret body'
    })
    store.upsertRemoteMessage('acc_b', {
      remoteId: 'rm_2',
      from: 'friend@example.com',
      to: [{ email: 'me@outlook.com' }],
      subject: 'Keep me',
      textBody: 'Still here'
    })
    const activeDraft = store.createDraft({
      accountId: 'acc_a',
      to: 'boss@example.com',
      subject: 'Reply',
      body: 'Draft text'
    })
    syncState.mutate((state) => {
      state.accounts.acc_a = { accountId: 'acc_a', cursor: 'cur_1', lastSyncedAt: '2026-12-30T00:00:00.000Z' }
      state.accounts.acc_b = { accountId: 'acc_b', cursor: 'cur_2', lastSyncedAt: '2026-12-30T00:00:00.000Z' }
    })

    await h.call('email.setActiveContext', {
      folder: 'drafts',
      selectedAccountIds: ['acc_a', 'acc_b'],
      selectedThreadId: null,
      selectedMessageId: null,
      selectedDraftId: activeDraft.id,
      activeSubject: 'Reply',
      activeSender: 'boss@example.com'
    })

    h.events.length = 0
    const result = await h.call<{ removed: boolean; purgedMessages: number; discardedDrafts: number }>(
      'email.removeAccount',
      { id: 'acc_a' }
    )
    expect(result).toMatchObject({ removed: true, purgedMessages: 1, discardedDrafts: 1 })

    const bindings = h.settings.projectMap.get('sync.accounts') as Array<{ accountId: string }>
    expect(bindings.map((b) => b.accountId)).toEqual(['acc_b'])
    expect(store.listMessages({ accountId: 'acc_a' })).toEqual([])
    expect(store.listMessages({ accountId: 'acc_b' })).toHaveLength(1)
    expect(store.getDraft(activeDraft.id)?.status).toBe('discarded')
    expect(syncState.read().accounts.acc_a).toBeUndefined()
    expect(syncState.read().accounts.acc_b?.cursor).toBe('cur_2')

    const active = (globalThis as { __PIFRAME_EMAIL__?: EmailGlobalBridge }).__PIFRAME_EMAIL__?.getActiveContext()
    expect(active?.selectedAccountIds).toEqual(['acc_b'])
    expect(active?.selectedDraftId).toBeNull()
    expect(active?.activeSubject).toBeUndefined()
    expect(active?.activeSender).toBeUndefined()

    expect(
      h.events.some(
        (e) =>
          e.event === EVENT_EMAIL_DRAFT_CHANGED &&
          (e.payload as { draftId?: string; status?: string })?.draftId === activeDraft.id &&
          (e.payload as { status?: string })?.status === 'discarded'
      )
    ).toBe(true)
    expect(h.events.some((e) => e.event === EVENT_EMAIL_CHANGED)).toBe(true)
    expect(h.events.filter((e) => e.event === EVENT_EMAIL_SYNC_STATUS)).toHaveLength(1)
  })

  it('removeAccount emits change events only after purge and does not double-emit syncStatus', async () => {
    const observations: Array<{
      event: string
      accAMessages: number
      draftStatus: string | undefined
      hasSyncCursor: boolean
      activeAccountIds: string[]
      selectedDraftId: string | null
      activeSubject: string | undefined
      activeSender: string | undefined
    }> = []
    let store!: EmailStore
    let syncState!: SyncStateStore
    let draftId = ''
    let capturing = false

    const h = createHarness({
      projectSettings: {
        'sync.enabled': true,
        'sync.pollIntervalSeconds': 0,
        'sync.accounts': [
          {
            accountId: 'acc_a',
            enabled: true,
            serverName: 'composio',
            preset: 'composio-gmail'
          },
          {
            accountId: 'acc_b',
            enabled: true,
            serverName: 'composio',
            preset: 'composio-outlook'
          }
        ]
      },
      onEmit(event) {
        if (!capturing) return
        if (event !== EVENT_EMAIL_CHANGED && event !== EVENT_EMAIL_DRAFT_CHANGED) return
        const active = (globalThis as { __PIFRAME_EMAIL__?: EmailGlobalBridge }).__PIFRAME_EMAIL__?.getActiveContext()
        observations.push({
          event,
          accAMessages: store.listMessages({ accountId: 'acc_a' }).length,
          draftStatus: store.getDraft(draftId)?.status,
          hasSyncCursor: Boolean(syncState.read().accounts.acc_a),
          activeAccountIds: active?.selectedAccountIds ?? [],
          selectedDraftId: active?.selectedDraftId ?? null,
          activeSubject: active?.activeSubject,
          activeSender: active?.activeSender
        })
      }
    })

    store = new EmailStore(h.projectPath!)
    syncState = new SyncStateStore(h.projectPath!)
    store.createAccount({ id: 'acc_a', name: 'Work Gmail', email: 'work@example.com' })
    store.upsertRemoteMessage('acc_a', {
      remoteId: 'rm_purge',
      from: 'boss@example.com',
      to: [{ email: 'work@example.com' }],
      subject: 'Purge check',
      textBody: 'Body'
    })
    const draft = store.createDraft({
      accountId: 'acc_a',
      to: 'boss@example.com',
      subject: 'Draft purge check',
      body: 'Body'
    })
    draftId = draft.id
    syncState.mutate((state) => {
      state.accounts.acc_a = {
        accountId: 'acc_a',
        cursor: 'cur_a',
        lastSyncedAt: '2026-12-30T00:00:00.000Z'
      }
    })
    await h.call('email.setActiveContext', {
      folder: 'drafts',
      selectedAccountIds: ['acc_a', 'acc_b'],
      selectedThreadId: null,
      selectedMessageId: null,
      selectedDraftId: draft.id,
      activeSubject: 'Draft purge check',
      activeSender: 'boss@example.com'
    })

    h.events.length = 0
    capturing = true
    await h.call('email.removeAccount', { id: 'acc_a' })
    capturing = false

    expect(observations.length).toBeGreaterThanOrEqual(2)
    for (const obs of observations) {
      expect(obs.accAMessages).toBe(0)
      expect(obs.draftStatus).toBe('discarded')
      expect(obs.hasSyncCursor).toBe(false)
      expect(obs.activeAccountIds).toEqual(['acc_b'])
      expect(obs.selectedDraftId).toBeNull()
      expect(obs.activeSubject).toBeUndefined()
      expect(obs.activeSender).toBeUndefined()
    }
    expect(h.events.filter((e) => e.event === EVENT_EMAIL_SYNC_STATUS)).toHaveLength(1)

    // Subsequent settings changes must NOT remain suppressed.
    h.events.length = 0
    h.settings.settings.set('ui.density', 'compact', 'project')
    expect(h.events.some((e) => e.event === EVENT_EMAIL_CHANGED)).toBe(true)
  })

  it('removeAccount clears dangling thread/message metadata for removed account while preserving other accounts', async () => {
    const h = createHarness({
      projectSettings: {
        'sync.enabled': true,
        'sync.pollIntervalSeconds': 0,
        'sync.accounts': [
          {
            accountId: 'acc_a',
            enabled: true,
            serverName: 'composio',
            preset: 'composio-gmail'
          },
          {
            accountId: 'acc_b',
            enabled: true,
            serverName: 'composio',
            preset: 'composio-outlook'
          },
          {
            accountId: 'acc_c',
            enabled: true,
            serverName: 'composio',
            preset: 'composio-gmail'
          }
        ]
      }
    })

    const store = new EmailStore(h.projectPath!)
    const msgA = store.upsertRemoteMessage('acc_a', {
      remoteId: 'rm_a',
      remoteThreadId: 'rt_a',
      from: 'alice@example.com',
      to: [{ email: 'work@example.com' }],
      subject: 'Account A Thread',
      textBody: 'Body A'
    }).message
    const msgB = store.upsertRemoteMessage('acc_b', {
      remoteId: 'rm_b',
      remoteThreadId: 'rt_b',
      from: 'bob@example.com',
      to: [{ email: 'me@outlook.com' }],
      subject: 'Account B Thread',
      textBody: 'Body B'
    }).message

    // Case 1: active thread/message belongs to removed account acc_a -> clear all metadata.
    await h.call('email.setActiveContext', {
      folder: 'inbox',
      selectedAccountIds: ['acc_a', 'acc_b', 'acc_c'],
      selectedThreadId: msgA.threadId,
      selectedMessageId: msgA.id,
      selectedDraftId: null,
      activeSubject: 'Account A Thread',
      activeSender: 'alice@example.com'
    })
    await h.call('email.removeAccount', { id: 'acc_a' })
    const afterA = (globalThis as { __PIFRAME_EMAIL__?: EmailGlobalBridge }).__PIFRAME_EMAIL__?.getActiveContext()
    expect(afterA?.selectedAccountIds).toEqual(['acc_b', 'acc_c'])
    expect(afterA?.selectedThreadId).toBeNull()
    expect(afterA?.selectedMessageId).toBeNull()
    expect(afterA?.activeSubject).toBeUndefined()
    expect(afterA?.activeSender).toBeUndefined()

    // Case 2: active thread/message belongs to acc_b while removing acc_c -> preserve acc_b metadata.
    await h.call('email.setActiveContext', {
      folder: 'inbox',
      selectedAccountIds: ['acc_b', 'acc_c'],
      selectedThreadId: msgB.threadId,
      selectedMessageId: msgB.id,
      selectedDraftId: null,
      activeSubject: 'Account B Thread',
      activeSender: 'bob@example.com'
    })
    await h.call('email.removeAccount', { id: 'acc_c' })
    const afterC = (globalThis as { __PIFRAME_EMAIL__?: EmailGlobalBridge }).__PIFRAME_EMAIL__?.getActiveContext()
    expect(afterC?.selectedAccountIds).toEqual(['acc_b'])
    expect(afterC?.selectedThreadId).toBe(msgB.threadId)
    expect(afterC?.selectedMessageId).toBe(msgB.id)
    expect(afterC?.activeSubject).toBe('Account B Thread')
    expect(afterC?.activeSender).toBe('bob@example.com')
  })

  it('probeSync returns discoveredToolkits, matchedTools, profile, or needsAuth/connectUrl without auto-saving settings', async () => {
    const toolRouterMcp = createMockMcp({
      listTools: async () => [
        {
          name: 'COMPOSIO_SEARCH_TOOLS',
          inputSchema: { type: 'object', properties: { queries: { type: 'array' } } }
        },
        {
          name: 'COMPOSIO_MULTI_EXECUTE_TOOL',
          inputSchema: {
            type: 'object',
            properties: {
              session_id: { type: 'string' },
              tools: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    tool_slug: { type: 'string' },
                    arguments: { type: 'object' },
                    connected_account_id: { type: 'string' }
                  }
                }
              }
            }
          }
        }
      ],
      callTool: async (_server, toolName) => {
        if (toolName === 'COMPOSIO_SEARCH_TOOLS') {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  data: {
                    session_id: 'sess_1',
                    toolkit_connection_statuses: [
                      { toolkit: 'gmail', status: 'active', has_active_connection: true },
                      {
                        toolkit: 'outlook',
                        status: 'not_connected',
                        has_active_connection: false,
                        connect_url: 'https://composio.dev/connect/outlook'
                      }
                    ],
                    tool_schemas: {
                      GMAIL_GET_PROFILE: { input_schema: { type: 'object', properties: {} } },
                      GMAIL_FETCH_EMAILS: { input_schema: { type: 'object', properties: {} } },
                      GMAIL_SEND_EMAIL: { input_schema: { type: 'object', properties: {} } },
                      GMAIL_MOVE_TO_TRASH: { input_schema: { type: 'object', properties: {} } },
                      OUTLOOK_LIST_MESSAGES: { input_schema: { type: 'object', properties: {} } },
                      OUTLOOK_MOVE_MESSAGE: { input_schema: { type: 'object', properties: {} } }
                    }
                  }
                })
              }
            ]
          }
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                data: {
                  results: [
                    {
                      tool_slug: 'GMAIL_GET_PROFILE',
                      response: { data: { emailAddress: 'alice@gmail.com' } }
                    }
                  ]
                }
              })
            }
          ]
        }
      }
    })

    const h = createHarness({ mcp: toolRouterMcp })
    const okProbe = await h.call<EmailProbeResult>('email.probeSync', {
      serverName: 'composio',
      preset: 'auto'
    })
    expect(okProbe.ok).toBe(true)
    expect(okProbe.detectedPreset).toBe('composio-tool-router')
    expect(okProbe.profileEmail).toBe('alice@gmail.com')
    expect(okProbe.matchedTools.listMessages).toBe('GMAIL_FETCH_EMAILS')
    expect(okProbe.discoveredToolkits?.map((t) => t.toolkit).sort()).toEqual(['gmail', 'outlook'])
    expect(okProbe.supportsConnectedAccountRouting).toBe(true)

    const authProbe = await h.call<EmailProbeResult>('email.probeSync', {
      serverName: 'composio',
      preset: 'auto',
      toolkit: 'outlook'
    })
    expect(authProbe.ok).toBe(false)
    expect(authProbe.needsAuth).toBe(true)
    expect(authProbe.authLayer).toBe('toolkit')
    expect(authProbe.connectUrl).toBe('https://composio.dev/connect/outlook')

    // Probing must never auto-save settings or create project files.
    expect(h.settings.projectMap.size).toBe(0)
    expect(h.settings.userMap.size).toBe(0)
    expect(fs.existsSync(path.join(h.projectPath!, '.piframe', 'extension-data', 'piframe-email'))).toBe(
      false
    )
  })

  it('openInWorkspace dispatches navigateWorkspace payload for the email workspace via host bridge', async () => {
    const h = createHarness()
    const navigateWorkspace = vi.fn(async () => ({ ok: true, state: { opened: true } }))
    ;(globalThis as { __PIFRAME__?: unknown }).__PIFRAME__ = {
      apiVersion: 2,
      getProjectPath: () => h.projectPath,
      navigation: {
        listWorkspaces: () => [],
        getActiveWorkspace: () => null,
        openFile: async () => ({ ok: false }),
        openWorkspace: async () => ({ ok: false }),
        navigateWorkspace
      }
    }

    const res = await h.call<{ ok: boolean }>('email.openInWorkspace', {
      draftId: 'drf_123',
      accountId: 'acc_work'
    })
    expect(res.ok).toBe(true)
    expect(navigateWorkspace).toHaveBeenCalledTimes(1)
    expect(navigateWorkspace).toHaveBeenCalledWith(
      {
        extensionId: 'piframe-email',
        workspaceId: 'email',
        action: 'navigate',
        payload: {
          action: 'open_draft',
          draftId: 'drf_123',
          accountId: 'acc_work'
        }
      },
      undefined
    )
  })

  it('email.createDraft builds payload explicitly (omitting empty IDs) and rejects non-string subject/body', async () => {
    const h = createHarness()
    const created = await h.call<EmailDraft>('email.createDraft', {
      accountId: '  ',
      to: 'alice@example.com',
      subject: 'Clean Draft',
      body: 'Body text',
      replyToMessageId: '',
      threadId: '   ',
      remoteThreadId: ''
    })
    expect(created.subject).toBe('Clean Draft')
    expect(created.body).toBe('Body text')
    expect(created.replyToMessageId).toBeUndefined()
    expect(created.threadId).toBeUndefined()
    expect(created.remoteThreadId).toBeUndefined()

    await expect(
      h.call('email.createDraft', {
        to: 'alice@example.com',
        subject: 42,
        body: 'Body'
      })
    ).rejects.toThrow(/subject/i)
    await expect(
      h.call('email.createDraft', {
        to: 'alice@example.com',
        subject: 'Ok',
        body: ['bad']
      })
    ).rejects.toThrow(/body/i)
  })
})
