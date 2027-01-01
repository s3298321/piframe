// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EVENT_EMAIL_CHANGED,
  EVENT_EMAIL_SYNC_STATUS,
  EXTENSION_ID,
  type EmailAccountSyncBinding,
  type EmailAccountView,
  type EmailProbeResult,
  type EmailSnapshot,
  type EmailSyncLogEntry,
  type EmailSyncSettings,
  type EmailSyncStatusSnapshot,
  type EmailUiSettings,
  type ExtensionMcpServerSummary,
  type ExtensionSettingsReadScope,
  type ExtensionSettingsScope,
  type PiframeExtensionSettingsChangedEvent,
  type SettingsTabExtensionContext
} from '../src/shared/types'
import { SettingsApp } from '../src/renderer/SettingsApp'

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined
}

const DEFAULT_UI: EmailUiSettings = {
  defaultView: 'inbox',
  density: 'comfortable',
  readingPaneLayout: 'right',
  blockRemoteImages: true,
  markReadOnOpen: true,
  defaultSignature: ''
}

const DEFAULT_SYNC: EmailSyncSettings = {
  enabled: false,
  accounts: [],
  pollIntervalSeconds: 120,
  autoPushOnChange: true,
  lookbackDays: 30,
  maxMessagesPerAccount: 100
}

const DEFAULT_STATUS: EmailSyncStatusSnapshot = {
  state: 'disabled',
  enabled: false,
  lastSyncedAt: null,
  lastError: null,
  pendingOutboxCount: 0,
  accounts: {}
}

function makeAccount(overrides: Partial<EmailAccountView> = {}): EmailAccountView {
  return {
    id: 'acc_gmail',
    name: 'Personal Gmail',
    email: 'me@gmail.example',
    color: '#5ea8ff',
    visible: true,
    isDefault: true,
    resolvedPreset: 'composio-tool-router',
    unreadCount: 2,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    binding: {
      accountId: 'acc_gmail',
      enabled: true,
      serverName: 'composio-router',
      preset: 'composio-tool-router',
      toolkit: 'gmail'
    },
    syncStatus: {
      accountId: 'acc_gmail',
      state: 'idle',
      enabled: true,
      serverName: 'composio-router',
      resolvedPreset: 'composio-tool-router',
      toolkit: 'gmail',
      lastSyncedAt: '2026-12-30T10:00:00.000Z',
      lastError: null,
      pendingOutboxCount: 0
    },
    ...overrides
  }
}

function makeSnapshot(overrides: Partial<EmailSnapshot> = {}): EmailSnapshot {
  return {
    accounts: [],
    threads: [],
    drafts: [],
    folderCounts: {
      inbox: 0,
      unread: 0,
      starred: 0,
      sent: 0,
      drafts: 0,
      archive: 0,
      trash: 0
    },
    syncStatus: DEFAULT_STATUS,
    uiSettings: DEFAULT_UI,
    syncSettings: DEFAULT_SYNC,
    generatedAt: '2026-12-31T05:00:00.000Z',
    ...overrides
  }
}

interface HarnessOptions {
  projectPath?: string | null
  projectTrusted?: boolean
  servers?: ExtensionMcpServerSummary[]
  accounts?: EmailAccountView[]
  syncStatus?: EmailSyncStatusSnapshot
  syncLogs?: EmailSyncLogEntry[]
  projectSettings?: Record<string, unknown>
  userSettings?: Record<string, unknown>
  probeResult?: EmailProbeResult
}

function createTestHarness(opts: HarnessOptions = {}) {
  const projectStore: Record<string, unknown> = { ...(opts.projectSettings ?? {}) }
  const userStore: Record<string, unknown> = { ...(opts.userSettings ?? {}) }
  const settingsListeners = new Set<(event: PiframeExtensionSettingsChangedEvent) => void>()
  const rpcListeners = new Set<
    (event: { extensionId: string; event: string; payload?: unknown }) => void
  >()

  let accounts: EmailAccountView[] = [...(opts.accounts ?? [])]
  let syncLogs: EmailSyncLogEntry[] = [...(opts.syncLogs ?? [])]
  const servers: ExtensionMcpServerSummary[] = opts.servers ?? [
    {
      name: 'composio-router',
      scope: 'global',
      enabled: true,
      transport: 'http',
      usesOAuth: true,
      hasStoredOAuthCredentials: true
    }
  ]

  const rpcCall = vi.fn(async (method: string, params?: unknown) => {
    switch (method) {
      case 'email.listMcpServers':
        return servers
      case 'email.getSnapshot':
        return makeSnapshot({
          accounts,
          syncStatus: opts.syncStatus ?? DEFAULT_STATUS
        })
      case 'email.getSyncStatus':
        return opts.syncStatus ?? DEFAULT_STATUS
      case 'email.getSyncLogs':
        return syncLogs
      case 'email.clearSyncLogs':
        syncLogs = []
        return { ok: true }
      case 'email.probeSync':
        return (
          opts.probeResult ?? {
            ok: true,
            serverName: 'composio-router',
            detectedPreset: 'composio-tool-router',
            toolCount: 12,
            matchedTools: {
              listMessages: 'GMAIL_FETCH_EMAILS',
              sendEmail: 'GMAIL_SEND_EMAIL'
            },
            discoveredToolkits: [
              {
                toolkit: 'gmail',
                connected: true,
                status: 'ACTIVE',
                email: 'alex@gmail.example',
                displayName: 'Alex Gmail',
                matchedTools: {
                  listMessages: 'GMAIL_FETCH_EMAILS',
                  sendEmail: 'GMAIL_SEND_EMAIL'
                }
              },
              {
                toolkit: 'outlook',
                connected: false,
                status: 'PENDING',
                connectUrl: 'https://connect.composio.example/outlook',
                displayName: 'Work Outlook',
                matchedTools: {
                  listMessages: 'OUTLOOK_LIST_MESSAGES',
                  sendEmail: 'OUTLOOK_SEND_EMAIL'
                }
              }
            ]
          }
        )
      case 'email.createAccount': {
        const rec = (params ?? {}) as { name?: string; email?: string; color?: string }
        const created: EmailAccountView = makeAccount({
          id: `acc_${(rec.name ?? 'new').toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
          name: rec.name ?? 'New Account',
          email: rec.email ?? '',
          color: rec.color ?? '#78bd91',
          binding: undefined,
          syncStatus: undefined,
          unreadCount: 0
        })
        accounts = [...accounts, created]
        return created
      }
      case 'email.updateAccount': {
        const rec = (params ?? {}) as { id: string; name?: string }
        accounts = accounts.map((acc) =>
          acc.id === rec.id && typeof rec.name === 'string'
            ? { ...acc, name: rec.name.trim() }
            : acc
        )
        return accounts.find((acc) => acc.id === rec.id)
      }
      case 'email.removeAccount': {
        const rec = (params ?? {}) as { id: string }
        accounts = accounts.filter((acc) => acc.id !== rec.id)
        const existingBindings = Array.isArray(projectStore['sync.accounts'])
          ? (projectStore['sync.accounts'] as EmailAccountSyncBinding[])
          : []
        projectStore['sync.accounts'] = existingBindings.filter((b) => b.accountId !== rec.id)
        return { deleted: true }
      }
      case 'email.syncNow':
        return opts.syncStatus ?? DEFAULT_STATUS
      default:
        throw new Error(`Unexpected RPC method: ${method}`)
    }
  })

  const settingsGetAll = vi.fn(async (scope: ExtensionSettingsReadScope = 'effective') => {
    if (scope === 'project') return { ...projectStore }
    if (scope === 'user') return { ...userStore }
    return { ...userStore, ...projectStore }
  })

  const settingsGet = vi.fn(async (key: string, scope: ExtensionSettingsReadScope = 'effective') => {
    if (scope === 'project') return projectStore[key]
    if (scope === 'user') return userStore[key]
    return key in projectStore ? projectStore[key] : userStore[key]
  })

  const settingsSet = vi.fn(async (key: string, value: unknown, scope: ExtensionSettingsScope = 'user') => {
    if (scope === 'project') {
      projectStore[key] = value
    } else {
      userStore[key] = value
    }
    const evt: PiframeExtensionSettingsChangedEvent = {
      extensionId: EXTENSION_ID,
      target: 'piframe',
      scope,
      key
    }
    for (const listener of settingsListeners) listener(evt)
  })

  const settingsDelete = vi.fn(async (key: string, scope: ExtensionSettingsScope = 'user') => {
    if (scope === 'project') delete projectStore[key]
    else delete userStore[key]
  })

  const settingsReset = vi.fn(async (scope: ExtensionSettingsScope = 'user') => {
    const target = scope === 'project' ? projectStore : userStore
    for (const key of Object.keys(target)) delete target[key]
  })

  const ctx: SettingsTabExtensionContext = {
    kind: 'settingsTab',
    extensionId: EXTENSION_ID,
    tabId: 'email',
    tabKey: 'ext:piframe-email:email',
    projectPath: opts.projectPath === undefined ? '/project' : opts.projectPath,
    projectTrusted: opts.projectTrusted ?? true,
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    rpc: {
      call: rpcCall as SettingsTabExtensionContext['rpc']['call'],
      onEvent: (handler) => {
        rpcListeners.add(handler)
        return () => rpcListeners.delete(handler)
      }
    },
    settings: {
      getAll: settingsGetAll,
      get: settingsGet as SettingsTabExtensionContext['settings']['get'],
      set: settingsSet,
      delete: settingsDelete,
      reset: settingsReset,
      onChange: (handler) => {
        settingsListeners.add(handler)
        return () => settingsListeners.delete(handler)
      }
    },
    onThemeChange: () => () => {},
    onOpenSettings: vi.fn(),
    onClose: vi.fn()
  }

  return {
    ctx,
    rpcCall,
    settingsGetAll,
    settingsGet,
    settingsSet,
    projectStore,
    userStore,
    emitRpcEvent: (event: string, payload?: unknown) => {
      for (const listener of rpcListeners) {
        listener({ extensionId: EXTENSION_ID, event, payload })
      }
    },
    emitChanged: () => {
      for (const listener of rpcListeners) {
        listener({ extensionId: EXTENSION_ID, event: EVENT_EMAIL_CHANGED })
      }
    },
    emitSyncStatus: (status: EmailSyncStatusSnapshot) => {
      for (const listener of rpcListeners) {
        listener({ extensionId: EXTENSION_ID, event: EVENT_EMAIL_SYNC_STATUS, payload: status })
      }
    }
  }
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setNativeValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (setter) {
    setter.call(el, value)
  } else {
    el.value = value
  }
  const eventName = el instanceof HTMLSelectElement ? 'change' : 'input'
  el.dispatchEvent(new Event(eventName, { bubbles: true }))
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
}

function findButtonByText(root: ParentNode, text: string | RegExp): HTMLButtonElement {
  const buttons = Array.from(root.querySelectorAll('button'))
  const match = buttons.find((btn) => {
    const label = btn.textContent?.trim() ?? ''
    return typeof text === 'string' ? label === text : text.test(label)
  })
  if (!match) {
    throw new Error(
      `Button not found for ${String(text)}. Available: ${buttons.map((b) => JSON.stringify(b.textContent?.trim())).join(', ')}`
    )
  }
  return match
}

describe('SettingsApp', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    document.body.innerHTML = ''
    vi.clearAllMocks()
  })

  it('stays static on open and never calls email.probeSync automatically', async () => {
    const harness = createTestHarness({
      accounts: [makeAccount()],
      projectSettings: {
        'sync.enabled': true,
        'sync.accounts': [
          {
            accountId: 'acc_gmail',
            enabled: true,
            serverName: 'composio-router',
            preset: 'composio-tool-router',
            toolkit: 'gmail'
          }
        ]
      }
    })

    await act(async () => {
      root.render(<SettingsApp ctx={harness.ctx} />)
    })
    await flushMicrotasks()

    const calledMethods = harness.rpcCall.mock.calls.map((call) => call[0])
    expect(calledMethods).toContain('email.listMcpServers')
    expect(calledMethods).toContain('email.getSnapshot')
    expect(calledMethods).toContain('email.getSyncStatus')
    expect(calledMethods).toContain('email.getSyncLogs')
    expect(calledMethods).not.toContain('email.probeSync')
    expect(harness.settingsGetAll).toHaveBeenCalled()
    expect(container.textContent).toContain('Personal Gmail')
  })

  it('disables master sync toggle and Add Account controls when project is untrusted', async () => {
    const harness = createTestHarness({
      projectTrusted: false,
      projectSettings: {
        'sync.enabled': true,
        'sync.accounts': []
      }
    })

    await act(async () => {
      root.render(<SettingsApp ctx={harness.ctx} />)
    })
    await flushMicrotasks()

    expect(container.textContent).toMatch(/trust this project/i)

    const masterSwitch = container.querySelector(
      '[aria-label="Enable email sync"]'
    ) as HTMLButtonElement | HTMLInputElement | null
    expect(masterSwitch).not.toBeNull()
    expect(masterSwitch?.disabled).toBe(true)
    expect(masterSwitch?.getAttribute('aria-checked')).toBe('false')

    const serverSelect = container.querySelector(
      '[aria-label="MCP Server"]'
    ) as HTMLSelectElement | null
    expect(serverSelect).not.toBeNull()
    expect(serverSelect?.disabled).toBe(true)

    const presetSelect = container.querySelector('[aria-label="Preset"]') as HTMLSelectElement | null
    expect(presetSelect?.disabled).toBe(true)

    const toolkitInput = container.querySelector(
      '[aria-label="Toolkit slug"]'
    ) as HTMLInputElement | null
    expect(toolkitInput?.disabled).toBe(true)

    const testBtn = findButtonByText(container, /Test & Discover/i)
    expect(testBtn.disabled).toBe(true)

    const addBtn = findButtonByText(container, /Add Account/i)
    expect(addBtn.disabled).toBe(true)
  })

  it('discovers multiple Composio toolkits on Test & Discover and adds an account to project scope', async () => {
    const harness = createTestHarness({
      projectTrusted: true,
      projectSettings: {
        'sync.enabled': true,
        'sync.accounts': []
      }
    })

    await act(async () => {
      root.render(<SettingsApp ctx={harness.ctx} />)
    })
    await flushMicrotasks()

    // Select MCP server & Composio Tool Router preset
    const serverSelect = container.querySelector('[aria-label="MCP Server"]') as HTMLSelectElement
    const presetSelect = container.querySelector('[aria-label="Preset"]') as HTMLSelectElement
    await act(async () => {
      setNativeValue(serverSelect, 'composio-router')
      setNativeValue(presetSelect, 'composio-tool-router')
    })

    // Click Test & Discover
    const discoverBtn = findButtonByText(container, /Test & Discover/i)
    await act(async () => {
      discoverBtn.click()
    })
    await flushMicrotasks()

    expect(harness.rpcCall).toHaveBeenCalledWith(
      'email.probeSync',
      expect.objectContaining({
        serverName: 'composio-router',
        preset: 'composio-tool-router'
      })
    )

    // Both gmail and outlook discovered toolkits render
    expect(container.textContent).toContain('gmail')
    expect(container.textContent).toContain('outlook')
    expect(container.textContent).toContain('alex@gmail.example')

    // Safe authorize link rendered for pending outlook toolkit
    const outlookAuthLink = Array.from(container.querySelectorAll('a')).find(
      (a) => a.getAttribute('href') === 'https://connect.composio.example/outlook'
    )
    expect(outlookAuthLink).toBeTruthy()

    // Click Add Account on the gmail row
    const gmailAddBtn = container.querySelector(
      '[aria-label="Add gmail account"]'
    ) as HTMLButtonElement | null
    expect(gmailAddBtn).not.toBeNull()
    await act(async () => {
      gmailAddBtn?.click()
    })
    await flushMicrotasks()

    expect(harness.rpcCall).toHaveBeenCalledWith(
      'email.createAccount',
      expect.objectContaining({
        name: 'Alex Gmail',
        email: 'alex@gmail.example'
      })
    )

    expect(harness.settingsSet).toHaveBeenCalledWith(
      'sync.accounts',
      [
        expect.objectContaining({
          accountId: 'acc_alex_gmail',
          enabled: true,
          serverName: 'composio-router',
          preset: 'composio-tool-router',
          toolkit: 'gmail'
        })
      ],
      'project'
    )
  })

  it('opens ConfirmDialog on Remove and calls email.removeAccount only after confirmation', async () => {
    const account = makeAccount({ id: 'acc_work', name: 'Work Mail', email: 'alex@work.example' })
    const harness = createTestHarness({
      accounts: [account],
      projectSettings: {
        'sync.enabled': true,
        'sync.accounts': [account.binding]
      }
    })

    await act(async () => {
      root.render(<SettingsApp ctx={harness.ctx} />)
    })
    await flushMicrotasks()

    const removeBtn = container.querySelector(
      '[aria-label="Remove Work Mail"]'
    ) as HTMLButtonElement | null
    expect(removeBtn).not.toBeNull()

    // Open confirm dialog
    await act(async () => {
      removeBtn?.click()
    })
    const dialog = document.body.querySelector('[role="alertdialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('Work Mail')

    // Cancel first — must NOT remove
    const cancelBtn = findButtonByText(dialog!, 'Cancel')
    await act(async () => {
      cancelBtn.click()
    })
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull()
    expect(harness.rpcCall).not.toHaveBeenCalledWith('email.removeAccount', expect.anything())

    // Re-open and confirm removal
    await act(async () => {
      removeBtn?.click()
    })
    const confirmDialog = document.body.querySelector('[role="alertdialog"]')
    expect(confirmDialog).not.toBeNull()
    const confirmBtn = confirmDialog!.querySelector('.dialog-confirm') as HTMLButtonElement
    await act(async () => {
      confirmBtn.click()
    })
    await flushMicrotasks()

    expect(harness.rpcCall).toHaveBeenCalledWith('email.removeAccount', { id: 'acc_work' })
  })

  it('prevents concurrent Add Account clicks and binding toggles while a binding write is in flight', async () => {
    const existing = makeAccount({
      id: 'acc_existing',
      name: 'Existing Mail',
      email: 'existing@example.com',
      binding: {
        accountId: 'acc_existing',
        enabled: true,
        serverName: 'composio-router',
        preset: 'composio-tool-router',
        toolkit: 'gmail'
      }
    })
    const harness = createTestHarness({
      accounts: [existing],
      projectSettings: {
        'sync.enabled': true,
        'sync.accounts': [existing.binding]
      }
    })

    const baseImpl = harness.rpcCall.getMockImplementation()!
    let resolveFirstCreate: ((value: EmailAccountView) => void) | null = null
    let createCallCount = 0
    harness.rpcCall.mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'email.createAccount') {
        createCallCount += 1
        if (createCallCount === 1) {
          return await new Promise<EmailAccountView>((resolve) => {
            resolveFirstCreate = resolve
          })
        }
      }
      return await baseImpl(method, params)
    })

    await act(async () => {
      root.render(<SettingsApp ctx={harness.ctx} />)
    })
    await flushMicrotasks()

    const serverSelect = container.querySelector('[aria-label="MCP Server"]') as HTMLSelectElement
    const presetSelect = container.querySelector('[aria-label="Preset"]') as HTMLSelectElement
    await act(async () => {
      setNativeValue(serverSelect, 'composio-router')
      setNativeValue(presetSelect, 'composio-tool-router')
    })

    const discoverBtn = findButtonByText(container, /Test & Discover/i)
    await act(async () => {
      discoverBtn.click()
    })
    await flushMicrotasks()

    const gmailAddBtn = container.querySelector(
      '[aria-label="Add gmail account"]'
    ) as HTMLButtonElement
    const outlookAddBtn = container.querySelector(
      '[aria-label="Add outlook account"]'
    ) as HTMLButtonElement
    const existingSwitch = container.querySelector(
      '[aria-label="Enable Existing Mail"]'
    ) as HTMLButtonElement
    const existingRemoveBtn = container.querySelector(
      '[aria-label="Remove Existing Mail"]'
    ) as HTMLButtonElement

    // Start first Add Account (gmail) without resolving yet
    await act(async () => {
      gmailAddBtn.click()
    })

    expect(gmailAddBtn.disabled).toBe(true)
    expect(outlookAddBtn.disabled).toBe(true)
    expect(existingSwitch.disabled).toBe(true)
    expect(existingRemoveBtn.disabled).toBe(true)

    // Attempt a second concurrent click directly on outlook — must be ignored
    await act(async () => {
      outlookAddBtn.click()
      existingSwitch.click()
    })
    expect(createCallCount).toBe(1)

    // Finish first account creation (gmail)
    const createdGmail = makeAccount({
      id: 'acc_alex_gmail',
      name: 'Alex Gmail',
      email: 'alex@gmail.example',
      binding: undefined,
      syncStatus: undefined,
      unreadCount: 0
    })
    await act(async () => {
      resolveFirstCreate?.(createdGmail)
    })
    await flushMicrotasks()

    // Re-enabled after gmail completes; now add outlook sequentially
    expect(outlookAddBtn.disabled).toBe(false)
    await act(async () => {
      outlookAddBtn.click()
    })
    await flushMicrotasks()

    const finalBindings = harness.projectStore['sync.accounts'] as EmailAccountSyncBinding[]
    expect(finalBindings.map((b) => b.accountId)).toEqual([
      'acc_existing',
      'acc_alex_gmail',
      'acc_work_outlook'
    ])
  })

  it('does not let a stale loadStaticRuntimeData overwrite a newer EVENT_EMAIL_SYNC_STATUS while still updating servers and accounts', async () => {
    const account = makeAccount({
      id: 'acc_work',
      name: 'Work Mail',
      email: 'alex@work.example',
      syncStatus: undefined
    })
    const harness = createTestHarness({
      accounts: [account],
      projectSettings: {
        'sync.enabled': true,
        'sync.accounts': [account.binding]
      }
    })

    const baseImpl = harness.rpcCall.getMockImplementation()!
    let resolveSyncStatus: ((value: EmailSyncStatusSnapshot) => void) | null = null
    harness.rpcCall.mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'email.getSyncStatus') {
        return await new Promise<EmailSyncStatusSnapshot>((resolve) => {
          resolveSyncStatus = resolve
        })
      }
      return await baseImpl(method, params)
    })

    await act(async () => {
      root.render(<SettingsApp ctx={harness.ctx} />)
    })
    await flushMicrotasks()

    // Push a newer auth_required status while the initial loadStaticRuntimeData is still pending
    await act(async () => {
      harness.emitSyncStatus({
        state: 'auth_required',
        enabled: true,
        lastSyncedAt: null,
        lastError: 'Reconnect Outlook',
        pendingOutboxCount: 0,
        accounts: {
          acc_work: {
            accountId: 'acc_work',
            state: 'auth_required',
            enabled: true,
            serverName: 'composio-router',
            resolvedPreset: 'composio-tool-router',
            toolkit: 'gmail',
            lastSyncedAt: null,
            lastError: 'Reconnect Outlook',
            pendingOutboxCount: 0
          }
        }
      })
    })

    // Resolve the stale getSyncStatus response with idle
    await act(async () => {
      resolveSyncStatus?.({
        state: 'idle',
        enabled: true,
        lastSyncedAt: '2026-12-30T09:00:00.000Z',
        lastError: null,
        pendingOutboxCount: 0,
        accounts: {
          acc_work: {
            accountId: 'acc_work',
            state: 'idle',
            enabled: true,
            serverName: 'composio-router',
            resolvedPreset: 'composio-tool-router',
            toolkit: 'gmail',
            lastSyncedAt: '2026-12-30T09:00:00.000Z',
            lastError: null,
            pendingOutboxCount: 0
          }
        }
      })
    })
    await flushMicrotasks()

    // Servers and accounts from loadStaticRuntimeData MUST still have landed
    expect(container.textContent).toContain('Work Mail')
    const serverSelect = container.querySelector('[aria-label="MCP Server"]') as HTMLSelectElement
    expect(Array.from(serverSelect.options).some((opt) => opt.value === 'composio-router')).toBe(
      true
    )

    // Newer pushed syncStatus MUST NOT be clobbered back to Synced (idle)
    expect(container.textContent).toContain('Auth required')
    expect(container.textContent).toContain('Reconnect Outlook')
  })

  it('renames an existing connected account inline via email.updateAccount and supports cancel', async () => {
    const account = makeAccount({
      id: 'acc_gmail',
      name: 'Gmail (composio)',
      email: 's.kravtsov.official@gmail.com'
    })
    const harness = createTestHarness({
      accounts: [account],
      projectSettings: {
        'sync.enabled': true,
        'sync.accounts': [account.binding]
      }
    })

    await act(async () => {
      root.render(<SettingsApp ctx={harness.ctx} />)
    })
    await flushMicrotasks()

    const renameBtn = container.querySelector(
      '[aria-label="Rename Gmail (composio)"]'
    ) as HTMLButtonElement | null
    expect(renameBtn).not.toBeNull()

    // Enter inline rename mode
    await act(async () => {
      renameBtn?.click()
    })
    const input = container.querySelector(
      'input[aria-label="Rename connection"]'
    ) as HTMLInputElement | null
    expect(input).not.toBeNull()
    expect(input?.value).toBe('Gmail (composio)')

    // Cancel first — must not call updateAccount
    const cancelBtn = findButtonByText(container, 'Cancel')
    await act(async () => {
      cancelBtn.click()
    })
    expect(container.querySelector('input[aria-label="Rename connection"]')).toBeNull()
    expect(harness.rpcCall).not.toHaveBeenCalledWith('email.updateAccount', expect.anything())

    // Re-open, type a custom name, and Save
    await act(async () => {
      const btn = container.querySelector(
        '[aria-label="Rename Gmail (composio)"]'
      ) as HTMLButtonElement | null
      btn?.click()
    })
    const renameInput = container.querySelector(
      'input[aria-label="Rename connection"]'
    ) as HTMLInputElement
    await act(async () => {
      setNativeValue(renameInput, 'Personal Gmail')
    })
    const saveBtn = findButtonByText(container, 'Save')
    await act(async () => {
      saveBtn.click()
    })
    await flushMicrotasks()

    expect(harness.rpcCall).toHaveBeenCalledWith('email.updateAccount', {
      id: 'acc_gmail',
      name: 'Personal Gmail'
    })
    expect(container.querySelector('input[aria-label="Rename connection"]')).toBeNull()
    expect(container.textContent).toContain('Personal Gmail')
    expect(container.textContent).not.toContain('Gmail (composio)')
  })

  it('uses optional Display name input when adding a new connection', async () => {
    const harness = createTestHarness({
      projectTrusted: true,
      projectSettings: {
        'sync.enabled': true,
        'sync.accounts': []
      }
    })

    await act(async () => {
      root.render(<SettingsApp ctx={harness.ctx} />)
    })
    await flushMicrotasks()

    const serverSelect = container.querySelector('[aria-label="MCP Server"]') as HTMLSelectElement
    const nameInput = container.querySelector(
      'input[aria-label="Account name"]'
    ) as HTMLInputElement | null
    expect(nameInput).not.toBeNull()

    await act(async () => {
      setNativeValue(serverSelect, 'composio-router')
      setNativeValue(nameInput!, 'Personal')
    })

    const addBtn = findButtonByText(container, /Add Account/i)
    await act(async () => {
      addBtn.click()
    })
    await flushMicrotasks()

    expect(harness.rpcCall).toHaveBeenCalledWith(
      'email.createAccount',
      expect.objectContaining({
        name: 'Personal'
      })
    )
  })
})
