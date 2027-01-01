// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EVENT_EMAIL_CHANGED,
  EVENT_EMAIL_DRAFT_CHANGED,
  EVENT_EMAIL_SYNC_STATUS,
  EXTENSION_ID,
  type EmailAccountView,
  type EmailDraft,
  type EmailMessageDetail,
  type EmailSnapshot,
  type EmailSyncSettings,
  type EmailSyncStatusSnapshot,
  type EmailThreadSummary,
  type EmailUiSettings,
  type ExtensionSettingsReadScope,
  type ExtensionSettingsScope,
  type WorkspaceExtensionContext
} from '../src/shared/types'
import { ReadingPane, sanitizeEmailHtml } from '../src/renderer/components/ReadingPane'
import { EmailApp, mount } from '../src/renderer/workspace'

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined
}

const DEFAULT_UI_SETTINGS: EmailUiSettings = {
  defaultView: 'inbox',
  density: 'comfortable',
  readingPaneLayout: 'right',
  blockRemoteImages: true,
  markReadOnOpen: true,
  defaultSignature: ''
}

const DEFAULT_SYNC_SETTINGS: EmailSyncSettings = {
  enabled: false,
  accounts: [],
  pollIntervalSeconds: 120,
  autoPushOnChange: true,
  lookbackDays: 30,
  maxMessagesPerAccount: 100
}

const DEFAULT_SYNC_STATUS: EmailSyncStatusSnapshot = {
  state: 'disabled',
  enabled: false,
  lastSyncedAt: null,
  lastError: null,
  pendingOutboxCount: 0,
  accounts: {}
}

function makeAccount(overrides: Partial<EmailAccountView> = {}): EmailAccountView {
  return {
    id: 'acc_work',
    name: 'Work',
    email: 'alex@work.example',
    color: '#5ea8ff',
    visible: true,
    isDefault: true,
    unreadCount: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides
  }
}

function makeThread(overrides: Partial<EmailThreadSummary> = {}): EmailThreadSummary {
  return {
    threadId: 'thr_1',
    accountId: 'acc_work',
    subject: 'Q1 Roadmap Review',
    participants: [{ name: 'Sam Lee', email: 'sam@partner.example' }],
    snippet: 'Sharing the updated draft before tomorrow.',
    latestDate: '2026-12-30T15:00:00.000Z',
    messageCount: 1,
    unreadCount: 1,
    isStarred: false,
    hasAttachments: true,
    folder: 'inbox',
    labels: ['INBOX'],
    messageIds: ['msg_1'],
    ...overrides
  }
}

function makeMessage(overrides: Partial<EmailMessageDetail> = {}): EmailMessageDetail {
  return {
    id: 'msg_1',
    accountId: 'acc_work',
    threadId: 'thr_1',
    remoteId: 'rem_1',
    remoteThreadId: 'rem_thr_1',
    folder: 'inbox',
    labels: ['INBOX'],
    from: { name: 'Sam Lee', email: 'sam@partner.example' },
    to: [{ name: 'Alex', email: 'alex@work.example' }],
    subject: 'Q1 Roadmap Review',
    snippet: 'Sharing the updated draft before tomorrow.',
    date: '2026-12-30T15:00:00.000Z',
    isRead: false,
    isStarred: false,
    hasAttachments: false,
    textBody: 'Sharing the updated draft before tomorrow.',
    htmlBody:
      '<p>Hello! Check <a href="https://example.com/docs">the docs</a>.</p><img src="https://tracker.example/p.gif" alt="pixel">',
    updatedAt: '2026-12-30T15:00:00.000Z',
    ...overrides
  }
}

function makeDraft(overrides: Partial<EmailDraft> = {}): EmailDraft {
  return {
    id: 'draft_1',
    accountId: 'acc_work',
    to: [{ name: 'Sam Lee', email: 'sam@partner.example' }],
    cc: [],
    bcc: [],
    subject: 'Re: Q1 Roadmap Review',
    body: 'Thanks Sam, looks good to me.',
    status: 'draft',
    createdAt: '2026-12-30T16:00:00.000Z',
    updatedAt: '2026-12-30T16:00:00.000Z',
    ...overrides
  }
}

function makeSnapshot(overrides: Partial<EmailSnapshot> = {}): EmailSnapshot {
  return {
    accounts: overrides.accounts ?? [makeAccount()],
    threads: overrides.threads ?? [makeThread()],
    drafts: overrides.drafts ?? [makeDraft()],
    folderCounts: overrides.folderCounts ?? {
      inbox: 1,
      unread: 1,
      starred: 0,
      sent: 0,
      drafts: 1,
      archive: 0,
      trash: 0
    },
    syncStatus: overrides.syncStatus ?? DEFAULT_SYNC_STATUS,
    uiSettings: overrides.uiSettings ?? DEFAULT_UI_SETTINGS,
    syncSettings: overrides.syncSettings ?? DEFAULT_SYNC_SETTINGS,
    generatedAt: overrides.generatedAt ?? '2026-12-30T17:00:00.000Z'
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createMockWorkspaceContext(options: {
  rpcImpl: (method: string, params?: unknown) => Promise<unknown> | unknown
}) {
  const eventListeners = new Set<
    (event: { extensionId: string; event: string; payload?: unknown }) => void
  >()
  const navListeners = new Set<
    (command: { action: string; payload?: unknown }) => Promise<unknown> | unknown
  >()
  const askAbout = vi.fn()
  const openChat = vi.fn()
  const onOpenSettings = vi.fn()
  const onOpenExternal = vi.fn(async () => {})
  const rpcCall = vi.fn(async <T = unknown>(method: string, params?: unknown): Promise<T> => {
    return (await options.rpcImpl(method, params)) as T
  })

  const userMap = new Map<string, unknown>()
  const projectMap = new Map<string, unknown>()

  const ctx: WorkspaceExtensionContext = {
    kind: 'workspace',
    extensionId: EXTENSION_ID,
    workspaceId: 'email',
    projectPath: '/tmp/test-project',
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    textScale: 1,
    project: {
      getTree: async () => [],
      watch: () => () => {}
    },
    rpc: {
      call: rpcCall as WorkspaceExtensionContext['rpc']['call'],
      onEvent(handler) {
        eventListeners.add(handler)
        return () => eventListeners.delete(handler)
      }
    },
    settings: {
      getAll: async (scope: ExtensionSettingsReadScope = 'effective') => {
        if (scope === 'user') return Object.fromEntries(userMap)
        if (scope === 'project') return Object.fromEntries(projectMap)
        return { ...Object.fromEntries(userMap), ...Object.fromEntries(projectMap) }
      },
      get: async <T = unknown>(key: string, scope: ExtensionSettingsReadScope = 'effective') => {
        if (scope === 'user') return userMap.get(key) as T | undefined
        if (scope === 'project') return projectMap.get(key) as T | undefined
        return (projectMap.has(key) ? projectMap.get(key) : userMap.get(key)) as T | undefined
      },
      set: async (key: string, value: unknown, scope: ExtensionSettingsScope = 'project') => {
        ;(scope === 'project' ? projectMap : userMap).set(key, value)
      },
      delete: async (key: string, scope: ExtensionSettingsScope = 'project') => {
        ;(scope === 'project' ? projectMap : userMap).delete(key)
      },
      reset: async (scope: ExtensionSettingsScope = 'project') => {
        ;(scope === 'project' ? projectMap : userMap).clear()
      }
    },
    navigation: {
      onNavigate(handler) {
        navListeners.add(handler)
        return () => navListeners.delete(handler)
      }
    },
    chat: {
      askAbout,
      openChat
    },
    onThemeChange: () => () => {},
    onTextScaleChange: () => () => {},
    onUpdateTextScale: () => {},
    onRevealInFinder: () => {},
    onOpenExternal,
    onSelectFile: () => {},
    onOpenWorkspace: () => {},
    onOpenSettings
  }

  return {
    ctx,
    rpcCall,
    askAbout,
    openChat,
    onOpenSettings,
    onOpenExternal,
    emit(event: string, payload?: unknown) {
      for (const listener of eventListeners) {
        listener({ extensionId: EXTENSION_ID, event, payload })
      }
    },
    async navigate(action: string, payload?: unknown) {
      let last: unknown
      for (const listener of navListeners) {
        last = await listener({ action, payload })
      }
      return last
    }
  }
}

async function flushMicrotasks(ticks = 4): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('piframe-email workspace UI', () => {
  let container: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount()
      })
      root = null
    }
    container.remove()
    document.body.innerHTML = ''
    document.head.querySelectorAll('#piframe-email-styles').forEach((el) => el.remove())
    vi.restoreAllMocks()
  })

  it('retains in-flight snapshot data when an email.syncStatus event resolves first (out-of-order RPC regression)', async () => {
    const snapshotDeferred = createDeferred<EmailSnapshot>()
    const mock = createMockWorkspaceContext({
      rpcImpl: (method) => {
        if (method === 'email.getSnapshot') return snapshotDeferred.promise
        if (method === 'email.getThread') return [makeMessage()]
        return undefined
      }
    })

    root = createRoot(container)
    await act(async () => {
      root!.render(<EmailApp ctx={mock.ctx} />)
    })

    const fresherSyncStatus: EmailSyncStatusSnapshot = {
      state: 'auth_required',
      enabled: true,
      lastSyncedAt: '2026-12-30T17:05:00.000Z',
      lastError: 'OAuth token expired',
      pendingOutboxCount: 2,
      accounts: {
        acc_work: {
          accountId: 'acc_work',
          state: 'auth_required',
          enabled: true,
          serverName: 'composio-gmail',
          resolvedPreset: 'composio-gmail',
          toolkit: 'gmail',
          lastSyncedAt: '2026-12-30T17:05:00.000Z',
          lastError: 'OAuth token expired',
          authLayer: 'toolkit',
          connectUrl: 'https://connect.example/auth',
          nextRetryAt: null,
          pendingOutboxCount: 2
        }
      }
    }

    await act(async () => {
      mock.emit(EVENT_EMAIL_SYNC_STATUS, fresherSyncStatus)
    })

    await act(async () => {
      snapshotDeferred.resolve(
        makeSnapshot({
          threads: [makeThread({ subject: 'Delayed Snapshot Thread' })],
          syncStatus: DEFAULT_SYNC_STATUS
        })
      )
    })
    await flushMicrotasks()

    expect(container.textContent).toContain('Delayed Snapshot Thread')
    const syncBtn = container.querySelector('.mail-sync-trigger') as HTMLButtonElement | null
    expect(syncBtn?.getAttribute('aria-label')).toContain('Auth required')
  })

  it('sanitizes dangerous HTML, blocks remote images by default, toggles them on click, and routes safe links via onOpenExternal', async () => {
    const dirtyHtml = [
      '<p>Hello</p>',
      '<script>alert("xss")</script>',
      '<iframe src="https://evil.example/frame"></iframe>',
      '<object data="https://evil.example/obj"></object>',
      '<form action="https://evil.example/submit"><input name="pw" /></form>',
      '<img src="x" onerror="alert(1)" />',
      '<img src="https://tracker.example/p.gif" alt="pixel" />',
      '<a href="javascript:alert(2)">Bad Link</a>',
      '<a href="https://example.com/docs">Safe Link</a>'
    ].join('')

    const blocked = sanitizeEmailHtml(dirtyHtml, true)
    expect(blocked.blockedImageCount).toBe(1)
    expect(blocked.html).not.toMatch(/<script/i)
    expect(blocked.html).not.toMatch(/<iframe/i)
    expect(blocked.html).not.toMatch(/<object/i)
    expect(blocked.html).not.toMatch(/<form/i)
    expect(blocked.html).not.toMatch(/onerror/i)
    expect(blocked.html).not.toMatch(/javascript:/i)
    expect(blocked.html).not.toContain('tracker.example')

    const allowed = sanitizeEmailHtml(dirtyHtml, false)
    expect(allowed.blockedImageCount).toBe(0)
    expect(allowed.html).toContain('https://tracker.example/p.gif')
    expect(allowed.html).not.toMatch(/<script/i)
    expect(allowed.html).not.toMatch(/onerror/i)
    expect(allowed.html).not.toMatch(/javascript:/i)

    const cssBgBlocked = sanitizeEmailHtml(
      '<div style="background-image: url(https://tracker.example/bg.png); color: red">Hi</div>',
      true
    )
    expect(cssBgBlocked.blockedImageCount).toBe(1)
    expect(cssBgBlocked.html).not.toContain('tracker.example')

    const dataImg = sanitizeEmailHtml('<img src="data:image/png;base64,AAAA" alt="inline" />', true)
    expect(dataImg.html).not.toContain('data:image')

    const onOpenExternal = vi.fn(async () => {})
    const thread = makeThread()
    const message = makeMessage()

    root = createRoot(container)
    await act(async () => {
      root!.render(
        <ReadingPane
          thread={thread}
          messages={[message]}
          account={makeAccount()}
          loading={false}
          blockRemoteImages={true}
          onReply={vi.fn()}
          onToggleStar={vi.fn()}
          onToggleRead={vi.fn()}
          onArchive={vi.fn()}
          onTrash={vi.fn()}
          onMoveToInbox={vi.fn()}
          onAskSelection={vi.fn()}
          onOpenExternal={onOpenExternal}
        />
      )
    })

    expect(container.textContent).toContain('Remote images hidden (1)')
    expect(container.querySelector('.mail-html-body img[src^="https://"]')).toBeNull()

    const link = container.querySelector('.mail-html-body a[href="https://example.com/docs"]') as HTMLAnchorElement
    expect(link).not.toBeNull()
    await act(async () => {
      link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(onOpenExternal).toHaveBeenCalledWith('https://example.com/docs')

    const showImagesBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Show remote images')
    )
    expect(showImagesBtn).toBeTruthy()
    await act(async () => {
      showImagesBtn!.click()
    })
    expect(container.querySelector('.mail-html-body img[src="https://tracker.example/p.gif"]')).not.toBeNull()
  })

  it('guards window keyboard shortcuts when parked inside [inert] and handles them when active', async () => {
    const mock = createMockWorkspaceContext({
      rpcImpl: (method) => {
        if (method === 'email.getSnapshot') return makeSnapshot()
        if (method === 'email.getThread') return [makeMessage()]
        if (method === 'email.archive') return { count: 1, messages: [] }
        if (method === 'email.trash') return { count: 1, messages: [] }
        if (method === 'email.toggleStar') return makeMessage({ isStarred: true })
        if (method === 'email.markRead') return { count: 1, messages: [] }
        return undefined
      }
    })

    const inertWrapper = document.createElement('div')
    inertWrapper.setAttribute('inert', '')
    container.appendChild(inertWrapper)

    root = createRoot(inertWrapper)
    await act(async () => {
      root!.render(<EmailApp ctx={mock.ctx} />)
    })
    await flushMicrotasks()

    // Select the thread first so r, e, # would act if unguarded
    const threadRow = inertWrapper.querySelector('.mail-thread-row') as HTMLButtonElement | null
    expect(threadRow).not.toBeNull()
    await act(async () => {
      threadRow!.click()
    })
    await flushMicrotasks()
    mock.rpcCall.mockClear()

    for (const key of ['c', 'r', 'e', '#']) {
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      })
    }

    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(mock.rpcCall.mock.calls.some(([m]) => m === 'email.archive')).toBe(false)
    expect(mock.rpcCall.mock.calls.some(([m]) => m === 'email.trash')).toBe(false)

    // Now unpark the view
    inertWrapper.removeAttribute('inert')

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true, cancelable: true }))
    })
    await flushMicrotasks()
    expect(mock.rpcCall).toHaveBeenCalledWith('email.archive', {
      threadId: 'thr_1',
      accountId: 'acc_work'
    })

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '#', bubbles: true, cancelable: true }))
    })
    await flushMicrotasks()
    expect(mock.rpcCall).toHaveBeenCalledWith('email.trash', {
      threadId: 'thr_1',
      accountId: 'acc_work'
    })

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    const composePane = container.querySelector('.mail-compose-pane')
    expect(composePane).not.toBeNull()
    expect(composePane?.querySelector('input[aria-label="To"]')).not.toBeNull()
    expect(composePane?.querySelector('input[aria-label="Subject"]')).not.toBeNull()
    // Middle column stays on Inbox instead of switching to Drafts
    const listTitle = container.querySelector('.mail-list-title')
    expect(listTitle?.textContent).toBe('Inbox')
  })

  it('handles @piframe/navigation open_draft command and exposes Ask about this only on email body selection (no Ask Pi button)', async () => {
    const draft = makeDraft({ id: 'draft_42', subject: 'Budget Follow-up' })
    const message = makeMessage({
      textBody: 'Sharing the updated draft before tomorrow.',
      htmlBody: '<p>Sharing the updated draft before tomorrow.</p>'
    })
    const mock = createMockWorkspaceContext({
      rpcImpl: (method, params) => {
        if (method === 'email.getSnapshot') {
          const rec = (params ?? {}) as { folder?: string }
          return makeSnapshot({
            threads: rec.folder === 'drafts' ? [] : [makeThread()],
            drafts: [draft]
          })
        }
        if (method === 'email.getThread') return [message]
        return undefined
      }
    })

    root = createRoot(container)
    await act(async () => {
      root!.render(<EmailApp ctx={mock.ctx} />)
    })
    await flushMicrotasks()

    // Select thread
    const threadRow = container.querySelector('.mail-thread-row') as HTMLButtonElement | null
    expect(threadRow).not.toBeNull()
    await act(async () => {
      threadRow!.click()
    })
    await flushMicrotasks()

    // No static "Ask Pi" button anywhere in reading pane
    const askPiBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Ask Pi')
    )
    expect(askPiBtn).toBeUndefined()

    // Selecting text outside the email body (in the subject heading) must NOT show the Ask pill
    const subjectEl = container.querySelector('.mail-reading-subject') as HTMLElement | null
    expect(subjectEl?.firstChild).not.toBeNull()
    const subjectRange = document.createRange()
    subjectRange.setStart(subjectEl!.firstChild!, 0)
    subjectRange.setEnd(subjectEl!.firstChild!, 5)
    subjectRange.getBoundingClientRect = () =>
      ({ left: 100, top: 80, width: 60, height: 18, right: 160, bottom: 98, x: 100, y: 80, toJSON: () => ({}) }) as DOMRect
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(subjectRange)
    await act(async () => {
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    expect(container.querySelector('.pf-ask-about')).toBeNull()

    // Selecting text inside the email body MUST show the floating "Ask about this" pill
    const bodyParagraph = container.querySelector('.mail-html-body p') as HTMLElement | null
    expect(bodyParagraph?.firstChild).not.toBeNull()
    const bodyRange = document.createRange()
    bodyRange.setStart(bodyParagraph!.firstChild!, 0)
    bodyRange.setEnd(bodyParagraph!.firstChild!, 25)
    bodyRange.getBoundingClientRect = () =>
      ({ left: 200, top: 220, width: 140, height: 18, right: 340, bottom: 238, x: 200, y: 220, toJSON: () => ({}) }) as DOMRect
    sel.removeAllRanges()
    sel.addRange(bodyRange)
    await act(async () => {
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })

    const askPill = container.querySelector('.pf-ask-about') as HTMLButtonElement | null
    expect(askPill).not.toBeNull()
    expect(askPill?.textContent).toBe('Ask about this')
    await act(async () => {
      askPill!.click()
    })

    expect(mock.askAbout).toHaveBeenCalledTimes(1)
    const quote = mock.askAbout.mock.calls[0][0]
    expect(quote.text).toBe('Sharing the updated draft')
    expect(quote.source).toBe('extension')
    expect(quote.meta?.label).toBe('Email: Q1 Roadmap Review')
    expect(String(quote.meta?.context)).toContain('thr_1')
    expect(String(quote.meta?.context)).toContain('acc_work')
    expect(String(quote.meta?.context)).toContain('msg_1')
    expect(mock.openChat).toHaveBeenCalledTimes(1)

    // Dispatch direct open_draft navigation command (also no Ask Pi button in DraftView)
    await act(async () => {
      const result = await mock.navigate('open_draft', { draftId: 'draft_42' })
      expect(result).toEqual({ ok: true })
    })
    await flushMicrotasks()

    const draftRadio = Array.from(container.querySelectorAll('[role="radio"]')).find((el) =>
      el.textContent?.includes('Drafts')
    )
    expect(draftRadio?.getAttribute('aria-checked')).toBe('true')
    const draftAskPiBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Ask Pi')
    )
    expect(draftAskPiBtn).toBeUndefined()
    const subjectInput = container.querySelector(
      '.mail-draft-pane input[aria-label="Draft subject"]'
    ) as HTMLInputElement | null
    expect(subjectInput?.value).toBe('Budget Follow-up')

    // Live email.draftChanged refreshes draft when clean
    await act(async () => {
      mock.emit(EVENT_EMAIL_DRAFT_CHANGED, { draftId: 'draft_42' })
      mock.emit(EVENT_EMAIL_CHANGED, { reason: 'draft_changed' })
    })
    await flushMicrotasks()
    expect(mock.rpcCall.mock.calls.filter(([m]) => m === 'email.getSnapshot').length).toBeGreaterThanOrEqual(2)
  })

  it('supports Search on server button when query is active and sidebar account actions', async () => {
    const mock = createMockWorkspaceContext({
      rpcImpl: (method, params) => {
        if (method === 'email.getSnapshot') return makeSnapshot()
        if (method === 'email.getThread') return [makeMessage()]
        if (method === 'email.searchRemote') return []
        if (method === 'email.updateAccount') {
          const p = params as { id: string; visible?: boolean }
          return makeAccount({ id: p.id, visible: p.visible ?? true })
        }
        return undefined
      }
    })

    root = createRoot(container)
    await act(async () => {
      root!.render(<EmailApp ctx={mock.ctx} />)
    })
    await flushMicrotasks()

    // Click + button in sidebar Accounts section to open Settings
    const addAccBtn = container.querySelector('button[aria-label="Add email account"]') as HTMLButtonElement
    expect(addAccBtn).not.toBeNull()
    await act(async () => {
      addAccBtn.click()
    })
    expect(mock.onOpenSettings).toHaveBeenCalledWith('ext:piframe-email:email')

    // Toggle account visibility dot
    const toggleBtn = container.querySelector(
      'button[aria-label="Toggle visibility for Work"]'
    ) as HTMLButtonElement
    expect(toggleBtn).not.toBeNull()
    await act(async () => {
      toggleBtn.click()
    })
    await flushMicrotasks()
    expect(mock.rpcCall).toHaveBeenCalledWith('email.updateAccount', {
      id: 'acc_work',
      visible: false
    })

    // Trigger search via / shortcut and click Search on server
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }))
    })
    const searchInput = container.querySelector('input[type="search"]') as HTMLInputElement
    expect(searchInput).not.toBeNull()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(searchInput, 'roadmap')
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flushMicrotasks()

    const remoteSearchBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Search on server')
    )
    expect(remoteSearchBtn).toBeTruthy()
    await act(async () => {
      remoteSearchBtn!.click()
    })
    await flushMicrotasks()
    expect(mock.rpcCall).toHaveBeenCalledWith('email.searchRemote', { query: 'roadmap' })
  })

  it('ref-counts #piframe-email-styles on mount and removes it on unmount', async () => {
    const mock = createMockWorkspaceContext({
      rpcImpl: (method) => {
        if (method === 'email.getSnapshot') return makeSnapshot()
        return undefined
      }
    })
    const el1 = document.createElement('div')
    const el2 = document.createElement('div')
    document.body.append(el1, el2)

    let unmount1!: () => void
    let unmount2!: () => void
    await act(async () => {
      unmount1 = mount(el1, mock.ctx)
      unmount2 = mount(el2, mock.ctx)
    })
    expect(document.head.querySelectorAll('#piframe-email-styles').length).toBe(1)

    act(() => unmount1())
    expect(document.head.querySelectorAll('#piframe-email-styles').length).toBe(1)

    act(() => unmount2())
    expect(document.head.querySelectorAll('#piframe-email-styles').length).toBe(0)
    el1.remove()
    el2.remove()
  })

  it('satisfies CSS glass-shell, button border, disabled opacity, and zero hardcoded hex invariants', () => {
    const cssPath = path.resolve(import.meta.dirname, '..', 'src', 'renderer', 'styles.css')
    const css = fs.readFileSync(cssPath, 'utf8')

    expect(css).toContain('var(--pill-header-height')
    expect(css).toContain('border: 1px solid var(--border)')
    expect(css).toContain('background-clip: padding-box')
    expect(css).toContain('opacity: 1')
    expect(css).toContain('color-mix(')
    expect(css).toContain(':where(')
    expect(css).toContain('.mail-settings')
    expect(css).toContain('var(--glass-card-bg)')
    expect(css).toContain('var(--glass-card-border)')
    // Zero hardcoded hex color literals anywhere in stylesheet (including comments)
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })

  it('blocks SVG external loads, video/audio remote media, and CSS image-set bypasses', () => {
    const svgImage = sanitizeEmailHtml(
      '<svg><image href="https://tracker.example/svg.gif" /></svg>',
      true
    )
    expect(svgImage.html).not.toContain('tracker.example')
    expect(svgImage.html).not.toMatch(/<svg/i)
    expect(svgImage.html).not.toMatch(/<image/i)
    expect(svgImage.blockedImageCount).toBe(1)

    const svgFeImage = sanitizeEmailHtml(
      '<svg><feImage href="https://tracker.example/fe.gif" /></svg>',
      true
    )
    expect(svgFeImage.html).not.toContain('tracker.example')
    expect(svgFeImage.html).not.toMatch(/<svg/i)
    expect(svgFeImage.html).not.toMatch(/<feImage/i)
    expect(svgFeImage.blockedImageCount).toBe(1)

    const videoAudio = sanitizeEmailHtml(
      '<video poster="https://tracker.example/p.jpg" src="https://tracker.example/v.mp4"></video>' +
        '<audio src="https://tracker.example/a.mp3"></audio>',
      true
    )
    expect(videoAudio.html).not.toContain('tracker.example')
    expect(videoAudio.html).not.toMatch(/<video/i)
    expect(videoAudio.html).not.toMatch(/<audio/i)
    expect(videoAudio.blockedImageCount).toBe(2)

    const imageSet = sanitizeEmailHtml(
      `<div style="background-image: image-set('https://tracker.example/set2.png' 1x); color: red">Hi</div>`,
      true
    )
    expect(imageSet.html).not.toContain('tracker.example')
    expect(imageSet.html).toContain('color: red')
    expect(imageSet.blockedImageCount).toBe(1)

    const webkitImageSet = sanitizeEmailHtml(
      `<div style="background-image: -webkit-image-set(url('https://tracker.example/wk.png') 1x, url('https://tracker.example/wk2.png') 2x)">Hi</div>`,
      true
    )
    expect(webkitImageSet.html).not.toContain('tracker.example')
    expect(webkitImageSet.blockedImageCount).toBeGreaterThanOrEqual(1)

    // Forbidden active/media tags remain blocked even when remote images are allowed
    const allowedRemote = sanitizeEmailHtml(
      '<svg><image href="https://tracker.example/svg.gif" /></svg>' +
        '<video src="https://tracker.example/v.mp4"></video>' +
        '<audio src="https://tracker.example/a.mp3"></audio>',
      false
    )
    expect(allowedRemote.html).not.toMatch(/<svg/i)
    expect(allowedRemote.html).not.toMatch(/<video/i)
    expect(allowedRemote.html).not.toMatch(/<audio/i)
  })

  it('clears stale threadMessages immediately when switching threads or when fetch fails', async () => {
    const threadBDeferred = createDeferred<EmailMessageDetail[]>()
    const threadA = makeThread({ threadId: 'thr_a', subject: 'Thread A Subject', messageIds: ['msg_a'] })
    const threadB = makeThread({ threadId: 'thr_b', subject: 'Thread B Subject', messageIds: ['msg_b'] })
    const messageA = makeMessage({
      id: 'msg_a',
      threadId: 'thr_a',
      subject: 'Thread A Subject',
      textBody: 'Body exclusive to Thread A',
      htmlBody: '<p>Body exclusive to Thread A</p>'
    })

    const mock = createMockWorkspaceContext({
      rpcImpl: (method, params) => {
        if (method === 'email.getSnapshot') return makeSnapshot({ threads: [threadA, threadB] })
        if (method === 'email.getThread') {
          const rec = params as { threadId: string }
          if (rec.threadId === 'thr_a') return [messageA]
          if (rec.threadId === 'thr_b') return threadBDeferred.promise
        }
        if (method === 'email.markRead') return { count: 1, messages: [] }
        return undefined
      }
    })

    root = createRoot(container)
    await act(async () => {
      root!.render(<EmailApp ctx={mock.ctx} />)
    })
    await flushMicrotasks()

    const rows = Array.from(container.querySelectorAll('.mail-thread-row')) as HTMLButtonElement[]
    expect(rows.length).toBe(2)
    await act(async () => {
      rows[0].click()
    })
    await flushMicrotasks()
    expect(container.textContent).toContain('Body exclusive to Thread A')

    // Switch to Thread B while its getThread call is still pending
    await act(async () => {
      rows[1].click()
    })
    await flushMicrotasks()

    expect(container.textContent).toContain('Thread B Subject')
    expect(container.textContent).not.toContain('Body exclusive to Thread A')
    expect(container.textContent).toContain('Loading conversation')

    // Pressing r must not reply to stale Thread A message while Thread B loads
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()

    // Reject Thread B fetch and confirm Thread A messages do not reappear
    await act(async () => {
      threadBDeferred.reject(new Error('Network offline'))
    })
    await flushMicrotasks()
    expect(container.textContent).not.toContain('Body exclusive to Thread A')
    expect(container.textContent).toContain('Network offline')
  })

  it('exits drafts and hydrates unloaded threads without accountId on open_thread navigation', async () => {
    const remoteMsg = makeMessage({
      id: 'msg_remote',
      accountId: 'acc_work',
      threadId: 'thr_remote',
      folder: 'inbox',
      subject: 'Loaded Remote Thread',
      textBody: 'Fetched directly by open_thread',
      htmlBody: '<p>Fetched directly by open_thread</p>'
    })

    const mock = createMockWorkspaceContext({
      rpcImpl: (method, params) => {
        if (method === 'email.getSnapshot') {
          const rec = (params ?? {}) as { folder?: string }
          return makeSnapshot({
            threads: rec.folder === 'drafts' ? [] : [makeThread()],
            drafts: [makeDraft({ id: 'draft_1', subject: 'My Draft' })]
          })
        }
        if (method === 'email.getThread') {
          const rec = params as { threadId: string; accountId?: string }
          if (rec.threadId === 'thr_remote') return [remoteMsg]
          return []
        }
        return undefined
      }
    })

    root = createRoot(container)
    await act(async () => {
      root!.render(<EmailApp ctx={mock.ctx} />)
    })
    await flushMicrotasks()

    // Enter Drafts first
    await act(async () => {
      await mock.navigate('open_draft', { draftId: 'draft_1' })
    })
    await flushMicrotasks()
    expect(container.querySelector('.mail-draft-pane')).not.toBeNull()

    // Dispatch open_thread without folder or accountId for an unloaded thread
    await act(async () => {
      const res = await mock.navigate('open_thread', { threadId: 'thr_remote' })
      expect(res).toEqual({ ok: true })
    })
    await flushMicrotasks()

    const inboxRadio = Array.from(container.querySelectorAll('[role="radio"]')).find((el) =>
      el.textContent?.includes('Inbox')
    )
    expect(inboxRadio?.getAttribute('aria-checked')).toBe('true')
    expect(container.querySelector('.mail-draft-pane')).toBeNull()
    expect(container.querySelector('.mail-reading-pane')).not.toBeNull()
    expect(container.textContent).toContain('Loaded Remote Thread')
    expect(container.textContent).toContain('Fetched directly by open_thread')
  })

  it('aligns inline SVG icons in reading-pane action buttons and falls back to snippet when body is empty', async () => {
    const thread = makeThread({ snippet: 'Fallback preview text when body is empty.' })
    const message = makeMessage({
      textBody: '',
      htmlBody: undefined,
      snippet: 'Fallback preview text when body is empty.'
    })

    root = createRoot(container)
    await act(async () => {
      root!.render(
        <ReadingPane
          thread={thread}
          messages={[message]}
          account={makeAccount()}
          loading={false}
          blockRemoteImages={true}
          onReply={vi.fn()}
          onToggleStar={vi.fn()}
          onToggleRead={vi.fn()}
          onArchive={vi.fn()}
          onTrash={vi.fn()}
          onMoveToInbox={vi.fn()}
          onAskSelection={vi.fn()}
          onOpenExternal={vi.fn(async () => {})}
        />
      )
    })

    const bodyPre = container.querySelector('.mail-text-body')
    expect(bodyPre?.textContent).toBe('Fallback preview text when body is empty.')

    const cssPath = path.resolve(import.meta.dirname, '..', 'src', 'renderer', 'styles.css')
    const css = fs.readFileSync(cssPath, 'utf8')
    const readingBtnLabelBlock =
      /\.mail-reading-actions\s+\.pf-btn-label\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(readingBtnLabelBlock).toContain('display: inline-flex')
    expect(readingBtnLabelBlock).toContain('align-items: center')
    expect(readingBtnLabelBlock).toMatch(/gap:\s*[\d.]+(?:rem|px)/)
  })

  it('scrubs obfuscated CSS remote images, strips position fixed/sticky, and enforces reading pane containment', () => {
    const commentObfuscated = sanitizeEmailHtml(
      '<div style="background-image: url/**/(https://tracker.example/c.gif); color: red">Hi</div>',
      true
    )
    expect(commentObfuscated.blockedImageCount).toBe(1)
    expect(commentObfuscated.html).not.toContain('tracker.example')
    expect(commentObfuscated.html).toContain('color: red')

    const escapeObfuscated = sanitizeEmailHtml(
      '<div style="background-image: \\75 rl(https://tracker.example/e.gif); color: green">Hi</div>',
      true
    )
    expect(escapeObfuscated.blockedImageCount).toBe(1)
    expect(escapeObfuscated.html).not.toContain('tracker.example')
    expect(escapeObfuscated.html).toContain('color: green')

    const overlayFixed = sanitizeEmailHtml(
      '<div style="position: fixed; top: 0; left: 0; width: 100%; color: blue">Overlay</div>' +
        '<div style="pos\\69 tion: f\\69 xed !important">Escaped</div>' +
        '<div style="position: sticky; top: 0">Sticky</div>',
      true
    )
    expect(overlayFixed.html).not.toMatch(/position\s*:\s*fixed/i)
    expect(overlayFixed.html).not.toMatch(/position\s*:\s*sticky/i)
    expect(overlayFixed.html).toContain('color: blue')

    const cssPath = path.resolve(import.meta.dirname, '..', 'src', 'renderer', 'styles.css')
    const css = fs.readFileSync(cssPath, 'utf8')
    const htmlBodyBlock = /\.mail-html-body\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(htmlBodyBlock).toContain('position: relative')
    expect(htmlBodyBlock).toContain('contain: layout paint')
    expect(htmlBodyBlock).toContain('isolation: isolate')
    expect(htmlBodyBlock).toContain('overflow-x: auto')
    expect(htmlBodyBlock).toContain('color-scheme: light')
    expect(htmlBodyBlock).toContain('background: rgb(255 255 255)')
  })

  it('clears stale Inbox selection and Archive button when archiving the open Inbox thread', async () => {
    let archived = false
    const mock = createMockWorkspaceContext({
      rpcImpl: (method) => {
        if (method === 'email.getSnapshot') {
          return makeSnapshot({
            threads: archived ? [] : [makeThread({ folder: 'inbox' })],
            folderCounts: {
              inbox: archived ? 0 : 1,
              unread: archived ? 0 : 1,
              starred: 0,
              sent: 0,
              drafts: 0,
              archive: archived ? 1 : 0,
              trash: 0
            }
          })
        }
        if (method === 'email.getThread') return [makeMessage({ folder: 'inbox' })]
        if (method === 'email.archive') {
          archived = true
          return { count: 1, messages: [makeMessage({ folder: 'archive' })] }
        }
        if (method === 'email.markRead') return { count: 1, messages: [] }
        return undefined
      }
    })

    root = createRoot(container)
    await act(async () => {
      root!.render(<EmailApp ctx={mock.ctx} />)
    })
    await flushMicrotasks()

    const row = container.querySelector('.mail-thread-row') as HTMLButtonElement | null
    expect(row).not.toBeNull()
    await act(async () => {
      row!.click()
    })
    await flushMicrotasks()

    const archiveBtn = Array.from(container.querySelectorAll('.mail-reading-header button')).find(
      (b) => b.textContent?.trim() === 'Archive'
    ) as HTMLButtonElement | undefined
    expect(archiveBtn).toBeTruthy()

    await act(async () => {
      archiveBtn!.click()
    })
    await flushMicrotasks()

    const staleArchiveBtn = Array.from(
      container.querySelectorAll('.mail-reading-header button')
    ).find((b) => b.textContent?.trim() === 'Archive')
    expect(staleArchiveBtn).toBeUndefined()
    expect(container.textContent).toContain('Select a conversation')
  })

  it('aligns and spaces the sync status dot inside Button .pf-btn-label without clipping', async () => {
    const errorStatus: EmailSyncStatusSnapshot = {
      state: 'error',
      enabled: true,
      lastSyncedAt: '2026-12-30T17:05:00.000Z',
      lastError: 'Connection failed',
      pendingOutboxCount: 0,
      accounts: {}
    }

    const mock = createMockWorkspaceContext({
      rpcImpl: (method) => {
        if (method === 'email.getSnapshot') {
          return makeSnapshot({ syncStatus: errorStatus })
        }
        return undefined
      }
    })

    root = createRoot(container)
    await act(async () => {
      root!.render(<EmailApp ctx={mock.ctx} />)
    })
    await flushMicrotasks()

    const syncBtn = container.querySelector('.mail-sync-trigger') as HTMLButtonElement | null
    expect(syncBtn).not.toBeNull()
    const labelWrap = syncBtn?.querySelector('.pf-btn-label')
    expect(labelWrap).not.toBeNull()
    expect(labelWrap?.querySelector('.pf-status-dot.pf-status-dot--err')).not.toBeNull()

    const cssPath = path.resolve(import.meta.dirname, '..', 'src', 'renderer', 'styles.css')
    const css = fs.readFileSync(cssPath, 'utf8')
    const labelBlock = /\.mail-sync-trigger\s+\.pf-btn-label\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(labelBlock).toContain('display: inline-flex')
    expect(labelBlock).toContain('align-items: center')
    expect(labelBlock).toMatch(/gap:\s*\d+px/)
    expect(labelBlock).toContain('overflow: visible')
  })

  it('opens compose inline in the right pane without changing the middle column and supports Cc/Bcc toggles and Outlook-style borderless inputs', async () => {
    const mock = createMockWorkspaceContext({
      rpcImpl: (method, params) => {
        if (method === 'email.getSnapshot') return makeSnapshot()
        if (method === 'email.getThread') return [makeMessage()]
        if (method === 'email.createDraft') {
          const p = (params ?? {}) as Record<string, unknown>
          return makeDraft({
            id: 'draft_new_1',
            subject: String(p.subject ?? ''),
            body: String(p.body ?? '')
          })
        }
        return undefined
      }
    })

    root = createRoot(container)
    await act(async () => {
      root!.render(<EmailApp ctx={mock.ctx} />)
    })
    await flushMicrotasks()

    // Click Compose in header
    const composeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Compose')
    ) as HTMLButtonElement | undefined
    expect(composeBtn).toBeTruthy()
    await act(async () => {
      composeBtn!.click()
    })

    // No modal dialog; inline compose renders in right pane while middle column remains Inbox
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    const composePane = container.querySelector('.mail-compose-pane')
    expect(composePane).not.toBeNull()
    expect(container.querySelector('.mail-list-title')?.textContent).toBe('Inbox')

    // Cc and Bcc rows hidden until toggled via right-aligned inline buttons
    expect(composePane?.querySelector('input[aria-label="Cc"]')).toBeNull()
    expect(composePane?.querySelector('input[aria-label="Bcc"]')).toBeNull()

    const ccToggle = Array.from(composePane!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Cc'
    ) as HTMLButtonElement | undefined
    const bccToggle = Array.from(composePane!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Bcc'
    ) as HTMLButtonElement | undefined
    expect(ccToggle).toBeTruthy()
    expect(bccToggle).toBeTruthy()

    await act(async () => {
      ccToggle!.click()
    })
    expect(composePane?.querySelector('input[aria-label="Cc"]')).not.toBeNull()

    await act(async () => {
      bccToggle!.click()
    })
    expect(composePane?.querySelector('input[aria-label="Bcc"]')).not.toBeNull()

    // Clicking a thread in the middle column exits compose back to ReadingPane
    const threadRow = container.querySelector('.mail-thread-row') as HTMLButtonElement | null
    expect(threadRow).not.toBeNull()
    await act(async () => {
      threadRow!.click()
    })
    await flushMicrotasks()
    expect(container.querySelector('.mail-compose-pane')).toBeNull()
    expect(container.querySelector('.mail-reading-pane')).not.toBeNull()

    // Verify Outlook-style borderless compose field styles in stylesheet
    const cssPath = path.resolve(import.meta.dirname, '..', 'src', 'renderer', 'styles.css')
    const css = fs.readFileSync(cssPath, 'utf8')
    const composeRowBlock = /\.mail-compose-row\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(composeRowBlock).toContain('border-bottom:')
    const composeInputBlock = /\.mail-compose-input\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(composeInputBlock).toContain('background: transparent')
    expect(composeInputBlock).toContain('border: 0')
  })

  it('uses Outlook-style unread styling without unread or mailbox dots in the thread list while keeping mailbox dots in the sidebar', async () => {
    const gmailAcc = makeAccount({
      id: 'acc_gmail',
      name: 'Gmail',
      email: 'me@gmail.com',
      color: '#5ea8ff'
    })
    const outlookAcc = makeAccount({
      id: 'acc_outlook',
      name: 'Outlook',
      email: 'me@outlook.fr',
      color: '#78bd91',
      isDefault: false
    })
    const unreadThread = makeThread({
      threadId: 'thr_unread',
      accountId: 'acc_outlook',
      subject: 'Data Engineer: Bouygues Telecom',
      unreadCount: 1
    })
    const readThread = makeThread({
      threadId: 'thr_read',
      accountId: 'acc_gmail',
      subject: 'AWS Budgets',
      unreadCount: 0
    })

    const mock = createMockWorkspaceContext({
      rpcImpl: (method) => {
        if (method === 'email.getSnapshot') {
          return makeSnapshot({
            accounts: [gmailAcc, outlookAcc],
            threads: [unreadThread, readThread],
            drafts: [makeDraft({ id: 'draft_1', accountId: 'acc_outlook' })]
          })
        }
        return undefined
      }
    })

    root = createRoot(container)
    await act(async () => {
      root!.render(<EmailApp ctx={mock.ctx} />)
    })
    await flushMicrotasks()

    // Sidebar keeps mailbox color dots
    const sidebarDots = container.querySelectorAll('.mail-sidebar .mail-list-swatch')
    expect(sidebarDots.length).toBe(2)

    // Middle thread list renders zero unread dots and zero mailbox dots
    const listPane = container.querySelector('.mail-list-pane')
    expect(listPane).not.toBeNull()
    expect(listPane?.querySelector('.pf-status-dot')).toBeNull()
    expect(listPane?.querySelector('.mail-thread-account-dot')).toBeNull()

    // Unread thread still carries .is-unread class; read thread does not
    const items = listPane!.querySelectorAll('.mail-thread-item')
    expect(items).toHaveLength(2)
    expect(items[0].classList.contains('is-unread')).toBe(true)
    expect(items[1].classList.contains('is-unread')).toBe(false)

    // Drafts list also renders zero mailbox dots
    const draftsRadio = Array.from(container.querySelectorAll('[role="radio"]')).find((el) =>
      el.textContent?.includes('Drafts')
    ) as HTMLElement | undefined
    expect(draftsRadio).toBeTruthy()
    await act(async () => {
      draftsRadio!.click()
    })
    await flushMicrotasks()
    expect(container.querySelector('.mail-list-pane .mail-thread-account-dot')).toBeNull()

    // Verify Outlook-style unread CSS (blue left bar, bold sender, bold blue subject & date)
    const cssPath = path.resolve(import.meta.dirname, '..', 'src', 'renderer', 'styles.css')
    const css = fs.readFileSync(cssPath, 'utf8')
    const unreadItemBlock = /\.mail-thread-item\.is-unread\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(unreadItemBlock).toContain('inset 3px 0 0 var(--status-unread)')

    const selectedItemBlock = /\.mail-thread-item\.is-selected\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(selectedItemBlock).not.toContain('inset 3px 0 0')

    expect(css).toMatch(/\.mail-thread-item\.is-unread\s+\.mail-thread-subject[\s\S]*?color:\s*var\(--status-unread\)/)
    expect(css).toMatch(/\.mail-thread-item\.is-unread\s+\.mail-thread-date[\s\S]*?color:\s*var\(--status-unread\)/)
  })
})
