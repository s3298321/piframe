import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  EmailAccountView,
  EmailActiveContext,
  EmailDraft,
  EmailGlobalBridge,
  EmailMessageDetail,
  EmailMessageSummary
} from '../src/shared/types'
import { EmailStore } from '../src/main/store'
import registerEmailTools, {
  createEmailTools,
  type PiExtensionAPI,
  type PiToolDefinition
} from '../index'

const EXPECTED_TOOL_NAMES = [
  'email_list_accounts',
  'email_list_messages',
  'email_search_remote',
  'email_get_message',
  'email_get_thread',
  'email_list_drafts',
  'email_get_draft',
  'email_create_draft',
  'email_update_draft',
  'email_delete_draft',
  'email_send',
  'email_mark_read',
  'email_toggle_star',
  'email_archive',
  'email_trash',
  'email_move',
  'email_get_active_context',
  'email_sync_now',
  'email_navigate'
] as const

const tmpDirs: string[] = []

function makeTempProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-email-pitools-'))
  tmpDirs.push(dir)
  return dir
}

function collectTools(): Map<string, PiToolDefinition> {
  const map = new Map<string, PiToolDefinition>()
  const api: PiExtensionAPI = {
    registerTool(tool) {
      map.set(tool.name, tool)
    }
  }
  registerEmailTools(api)
  return map
}

function makeAccountView(overrides?: Partial<EmailAccountView>): EmailAccountView {
  return {
    id: 'acc_work',
    name: 'Work Gmail',
    email: 'me@example.com',
    color: '#5ea8ff',
    visible: true,
    isDefault: true,
    createdAt: '2026-12-30T00:00:00.000Z',
    updatedAt: '2026-12-30T00:00:00.000Z',
    unreadCount: 1,
    ...overrides
  }
}

afterEach(() => {
  delete (globalThis as { __PIFRAME__?: unknown }).__PIFRAME__
  delete (globalThis as { __PIFRAME_EMAIL__?: EmailGlobalBridge }).__PIFRAME_EMAIL__
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

describe('piframe-email Pi extension tools', () => {
  it('registers all 19 expected email_* tools', () => {
    const tools = collectTools()
    expect(tools.size).toBe(EXPECTED_TOOL_NAMES.length)
    for (const name of EXPECTED_TOOL_NAMES) {
      expect(tools.has(name), `missing tool ${name}`).toBe(true)
    }
    expect(createEmailTools().map((t) => t.name)).toEqual([...EXPECTED_TOOL_NAMES])
  })

  it('email_create_draft and email_update_draft return structured { draft, account } details and notify bridge', async () => {
    const project = makeTempProject()
    const store = new EmailStore(project)
    const acc = store.createAccount({ id: 'acc_work', name: 'Work Gmail', email: 'me@example.com' })
    const notifyDraftChanged = vi.fn()
    const notifyChanged = vi.fn()

    ;(globalThis as { __PIFRAME_EMAIL__?: EmailGlobalBridge }).__PIFRAME_EMAIL__ = {
      projectPath: project,
      getActiveContext: () => null,
      listAccounts: () => [makeAccountView({ id: acc.id, name: acc.name, email: acc.email })],
      notifyChanged,
      notifyDraftChanged
    }

    const tools = collectTools()
    const createRes = await tools.get('email_create_draft')!.execute(
      'tc_1',
      {
        to: 'Alice <alice@example.com>',
        cc: 'bob@example.com',
        subject: 'Q1 Roadmap',
        body: 'Hi Alice,\n\nSharing the draft.'
      },
      undefined,
      undefined,
      { cwd: project }
    )

    expect(createRes.isError).toBeUndefined()
    const createDetails = createRes.details as { draft: EmailDraft; account: EmailAccountView | null }
    expect(createDetails.draft.id).toMatch(/^drf_/)
    expect(createDetails.draft.accountId).toBe('acc_work')
    expect(createDetails.draft.to).toEqual([{ name: 'Alice', email: 'alice@example.com' }])
    expect(createDetails.account?.email).toBe('me@example.com')
    expect(createDetails.account?.name).toBe('Work Gmail')
    expect(notifyDraftChanged).toHaveBeenCalledWith(createDetails.draft.id)

    notifyDraftChanged.mockClear()
    const updateRes = await tools.get('email_update_draft')!.execute(
      'tc_2',
      {
        id: createDetails.draft.id,
        subject: 'Q1 Roadmap (v2)',
        body: 'Updated body'
      },
      undefined,
      undefined,
      { cwd: project }
    )

    expect(updateRes.isError).toBeUndefined()
    const updateDetails = updateRes.details as { draft: EmailDraft; account: EmailAccountView | null }
    expect(updateDetails.draft.subject).toBe('Q1 Roadmap (v2)')
    expect(updateDetails.draft.body).toBe('Updated body')
    expect(updateDetails.account?.id).toBe('acc_work')
    expect(notifyDraftChanged).toHaveBeenCalledWith(createDetails.draft.id)
  })

  it('email_send sends via bridge (draftId or direct fields) in piframe and errors cleanly in CLI mode', async () => {
    const project = makeTempProject()
    const store = new EmailStore(project)
    const draft = store.createDraft({
      accountId: 'acc_work',
      to: 'alice@example.com',
      subject: 'Send me',
      body: 'Hello'
    })
    const tools = collectTools()

    // Standalone CLI mode (no bridge): must return isError: true without claiming sent.
    const cliRes = await tools.get('email_send')!.execute(
      'tc_cli',
      { draftId: draft.id },
      undefined,
      undefined,
      { cwd: project }
    )
    expect(cliRes.isError).toBe(true)
    expect(cliRes.content[0].text.toLowerCase()).toContain('piframe')
    expect((cliRes.details as { sent?: boolean }).sent).toBe(false)

    // Inside piframe with bridge:
    const sentDraft: EmailDraft = {
      ...draft,
      status: 'sent',
      sentAt: '2026-12-31T05:00:00.000Z',
      sentMessageId: 'msg_sent_1'
    }
    const directMessage: EmailMessageDetail = {
      id: 'msg_direct_1',
      accountId: 'acc_work',
      threadId: 'thr_direct_1',
      folder: 'sent',
      labels: ['SENT'],
      from: { email: 'me@example.com' },
      to: [{ email: 'bob@example.com' }],
      subject: 'Direct',
      snippet: 'Direct send',
      textBody: 'Direct send',
      date: '2026-12-31T05:01:00.000Z',
      isRead: true,
      isStarred: false,
      hasAttachments: false,
      updatedAt: '2026-12-31T05:01:00.000Z'
    }
    const sendDraft = vi.fn(async () => sentDraft)
    const sendDirect = vi.fn(async () => directMessage)

    ;(globalThis as { __PIFRAME_EMAIL__?: EmailGlobalBridge }).__PIFRAME_EMAIL__ = {
      projectPath: project,
      getActiveContext: () => null,
      sendDraft,
      sendDirect
    }

    const byDraftRes = await tools.get('email_send')!.execute(
      'tc_draft',
      { draftId: draft.id },
      undefined,
      undefined,
      { cwd: project }
    )
    expect(byDraftRes.isError).toBeUndefined()
    expect(sendDraft).toHaveBeenCalledWith(draft.id)
    expect((byDraftRes.details as { sent: boolean; draft: EmailDraft }).draft.status).toBe('sent')

    const directRes = await tools.get('email_send')!.execute(
      'tc_direct',
      {
        to: 'bob@example.com',
        subject: 'Direct',
        body: 'Direct send'
      },
      undefined,
      undefined,
      { cwd: project }
    )
    expect(directRes.isError).toBeUndefined()
    expect(sendDirect).toHaveBeenCalledTimes(1)
    expect((directRes.details as { sent: boolean; message: EmailMessageDetail }).message.id).toBe(
      'msg_direct_1'
    )
  })

  it('email_mark_read, email_toggle_star, email_archive, email_trash, and email_move update EmailStore and emit mutations', async () => {
    const project = makeTempProject()
    const store = new EmailStore(project)
    const { message } = store.upsertRemoteMessage('acc_work', {
      remoteId: 'rm_1',
      remoteThreadId: 'rt_1',
      folder: 'inbox',
      from: 'sender@example.com',
      to: [{ email: 'me@example.com' }],
      subject: 'Action item',
      textBody: 'Please review',
      isRead: false,
      isStarred: false
    })

    const notifyMutation = vi.fn()
    ;(globalThis as { __PIFRAME_EMAIL__?: EmailGlobalBridge }).__PIFRAME_EMAIL__ = {
      projectPath: project,
      getActiveContext: () => null,
      notifyMutation
    }

    const tools = collectTools()

    await tools.get('email_mark_read')!.execute(
      'tc_read',
      { messageIds: [message.id], isRead: true },
      undefined,
      undefined,
      { cwd: project }
    )
    expect(store.getMessage(message.id)?.isRead).toBe(true)
    expect(notifyMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'markRead',
        accountId: 'acc_work',
        messageId: message.id,
        remoteId: 'rm_1',
        payload: { isRead: true }
      })
    )

    await tools.get('email_toggle_star')!.execute(
      'tc_star',
      { messageId: message.id, isStarred: true },
      undefined,
      undefined,
      { cwd: project }
    )
    expect(store.getMessage(message.id)?.isStarred).toBe(true)
    expect(notifyMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'toggleStar',
        messageId: message.id,
        payload: { isStarred: true }
      })
    )

    await tools.get('email_archive')!.execute(
      'tc_arch',
      { threadId: message.threadId },
      undefined,
      undefined,
      { cwd: project }
    )
    expect(store.getMessage(message.id)?.folder).toBe('archive')
    expect(notifyMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'moveFolder',
        messageId: message.id,
        payload: { folder: 'archive', previousFolder: 'inbox' }
      })
    )

    await tools.get('email_trash')!.execute(
      'tc_trash',
      { messageIds: [message.id] },
      undefined,
      undefined,
      { cwd: project }
    )
    expect(store.getMessage(message.id)?.folder).toBe('trash')
    expect(notifyMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'trash',
        messageId: message.id,
        payload: { folder: 'trash', previousFolder: 'archive' }
      })
    )

    await tools.get('email_move')!.execute(
      'tc_move',
      { messageIds: [message.id], folder: 'inbox' },
      undefined,
      undefined,
      { cwd: project }
    )
    expect(store.getMessage(message.id)?.folder).toBe('inbox')
    expect(notifyMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'moveFolder',
        messageId: message.id,
        payload: { folder: 'inbox', previousFolder: 'trash' }
      })
    )
  })

  it('email_get_active_context returns active view inside piframe and cli fallback outside', async () => {
    const tools = collectTools()
    const cliRes = await tools.get('email_get_active_context')!.execute(
      'tc_ctx_cli',
      {},
      undefined,
      undefined,
      {}
    )
    expect(cliRes.details).toEqual({ available: false, mode: 'cli' })

    const active: EmailActiveContext = {
      folder: 'inbox',
      selectedAccountIds: ['acc_work'],
      selectedThreadId: 'thr_42',
      selectedMessageId: 'msg_99',
      selectedDraftId: null,
      activeSubject: 'Contract',
      activeSender: 'alice@example.com'
    }
    ;(globalThis as { __PIFRAME_EMAIL__?: EmailGlobalBridge }).__PIFRAME_EMAIL__ = {
      getActiveContext: () => active
    }

    const hostRes = await tools.get('email_get_active_context')!.execute(
      'tc_ctx_host',
      {},
      undefined,
      undefined,
      {}
    )
    expect(hostRes.details).toEqual({
      available: true,
      mode: 'piframe',
      ...active
    })
  })

  it('email_navigate validates folder, action, threadId, and draftId and dispatches @piframe/navigation payload', async () => {
    const project = makeTempProject()
    const store = new EmailStore(project)
    const { message } = store.upsertRemoteMessage('acc_work', {
      remoteId: 'rm_nav',
      remoteThreadId: 'rt_nav',
      from: 'alice@example.com',
      to: [{ email: 'me@example.com' }],
      subject: 'Nav target',
      textBody: 'Body'
    })
    const draft = store.createDraft({
      accountId: 'acc_work',
      to: 'alice@example.com',
      subject: 'Nav draft',
      body: 'Body'
    })

    const navigateWorkspace = vi.fn(async () => ({ ok: true, state: { ok: true } }))
    ;(globalThis as { __PIFRAME__?: unknown }).__PIFRAME__ = {
      apiVersion: 2,
      getProjectPath: () => project,
      navigation: {
        listWorkspaces: () => [],
        getActiveWorkspace: () => null,
        openFile: async () => ({ ok: false }),
        openWorkspace: async () => ({ ok: false }),
        navigateWorkspace
      }
    }

    const tools = collectTools()
    const nav = tools.get('email_navigate')!

    const badFolder = await nav.execute('tc_bad1', { folder: 'spam' }, undefined, undefined, {
      cwd: project
    })
    expect(badFolder.isError).toBe(true)

    const badAction = await nav.execute('tc_bad2', { action: 'nuke' }, undefined, undefined, {
      cwd: project
    })
    expect(badAction.isError).toBe(true)

    const missingThread = await nav.execute(
      'tc_bad3',
      { threadId: 'thr_missing' },
      undefined,
      undefined,
      { cwd: project }
    )
    expect(missingThread.isError).toBe(true)

    const missingDraft = await nav.execute(
      'tc_bad4',
      { draftId: 'drf_missing' },
      undefined,
      undefined,
      { cwd: project }
    )
    expect(missingDraft.isError).toBe(true)

    expect(navigateWorkspace).not.toHaveBeenCalled()

    const okThread = await nav.execute(
      'tc_ok1',
      { folder: 'inbox', threadId: message.threadId, action: 'open_thread' },
      undefined,
      undefined,
      { cwd: project }
    )
    expect(okThread.isError).toBeUndefined()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-email',
        workspaceId: 'email',
        action: 'navigate',
        payload: {
          folder: 'inbox',
          threadId: message.threadId,
          action: 'open_thread'
        }
      },
      undefined
    )

    const okDraft = await nav.execute('tc_ok2', { draftId: draft.id }, undefined, undefined, {
      cwd: project
    })
    expect(okDraft.isError).toBeUndefined()
    expect(navigateWorkspace).toHaveBeenLastCalledWith(
      {
        extensionId: 'piframe-email',
        workspaceId: 'email',
        action: 'navigate',
        payload: {
          draftId: draft.id,
          action: 'open_draft'
        }
      },
      undefined
    )
  })

  it('email_search_remote delegates to bridge inside piframe and returns isError in CLI mode', async () => {
    const project = makeTempProject()
    const tools = collectTools()
    const searchRemoteTool = tools.get('email_search_remote')!

    const cliRes = await searchRemoteTool.execute(
      'tc_sr_cli',
      { query: 'invoice' },
      undefined,
      undefined,
      { cwd: project }
    )
    expect(cliRes.isError).toBe(true)

    const hits: EmailMessageSummary[] = [
      {
        id: 'msg_hit_1',
        accountId: 'acc_work',
        threadId: 'thr_hit_1',
        folder: 'archive',
        labels: [],
        from: { email: 'billing@example.com' },
        to: [{ email: 'me@example.com' }],
        subject: 'Invoice 2025',
        snippet: 'Paid',
        date: '2025-11-01T00:00:00.000Z',
        isRead: true,
        isStarred: false,
        hasAttachments: false,
        updatedAt: '2025-11-01T00:00:00.000Z'
      }
    ]
    const searchRemote = vi.fn(async () => hits)
    ;(globalThis as { __PIFRAME_EMAIL__?: EmailGlobalBridge }).__PIFRAME_EMAIL__ = {
      projectPath: project,
      getActiveContext: () => null,
      searchRemote
    }

    const hostRes = await searchRemoteTool.execute(
      'tc_sr_host',
      { query: 'invoice', limit: 10 },
      undefined,
      undefined,
      { cwd: project }
    )
    expect(hostRes.isError).toBeUndefined()
    expect(searchRemote).toHaveBeenCalledWith({ query: 'invoice', limit: 10 })
    expect((hostRes.details as { count: number; messages: EmailMessageSummary[] }).count).toBe(1)
  })
})
