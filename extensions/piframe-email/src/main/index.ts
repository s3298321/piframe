/**
 * `piframe.main` backend entry for `piframe-email`.
 *
 * Registers all `email.*` RPC handlers backed by `EmailStore`,
 * `SyncStateStore`, and `EmailSyncEngine`, manages project-scoped polling,
 * and exposes `globalThis.__PIFRAME_EMAIL__` for the in-process Pi extension tools.
 *
 * Zero external runtime dependencies (`@piframe/navigation` is bundled into `dist/piframe/main.mjs`).
 */

import { navigateWorkspace } from '@piframe/navigation'
import {
  EVENT_EMAIL_CHANGED,
  EVENT_EMAIL_DRAFT_CHANGED,
  EVENT_EMAIL_SYNC_STATUS,
  EXTENSION_ID,
  type CreateDraftInput,
  type CustomEmailMcpToolMapping,
  type EmailAccountSyncBinding,
  type EmailAccountView,
  type EmailActiveContext,
  type EmailDraft,
  type EmailFolder,
  type EmailGlobalBridge,
  type EmailNavigationPayload,
  type EmailProbeResult,
  type EmailSnapshot,
  type EmailSyncLogEntry,
  type EmailSyncSettings,
  type EmailSyncStatusSnapshot,
  type EmailUiSettings,
  type EmailViewFilter,
  type McpEmailPresetSetting,
  type PiframeMainContext,
  type SendDirectEmailInput
} from '../shared/types'
import {
  EmailNotFoundError,
  EmailStore,
  EmailValidationError,
  type CreateAccountInput,
  type DraftUpdatePatch,
  type MessageTargetIds,
  type UpdateAccountPatch
} from './store'
import { EmailSyncEngine } from './sync/engine'
import { createMcpEmailSyncAdapter } from './sync/mcp-adapter'
import { SyncStateStore, type EnqueueOutboxInput } from './sync-state-store'

const VALID_FOLDERS = new Set<EmailFolder>(['inbox', 'sent', 'archive', 'trash'])
const VALID_VIEW_FILTERS = new Set<EmailViewFilter>([
  'inbox',
  'unread',
  'starred',
  'sent',
  'drafts',
  'archive',
  'trash'
])
const VALID_DEFAULT_VIEWS = new Set<EmailUiSettings['defaultView']>([
  'inbox',
  'unread',
  'starred',
  'sent',
  'drafts',
  'archive'
])
const VALID_PRESETS = new Set<McpEmailPresetSetting>([
  'auto',
  'composio-gmail',
  'composio-outlook',
  'composio-tool-router',
  'custom'
])
const VALID_NAV_ACTIONS = new Set<NonNullable<EmailNavigationPayload['action']>>([
  'open_thread',
  'open_draft',
  'compose',
  'set_folder',
  'search'
])

const DEFAULT_POLL_INTERVAL_SECONDS = 120
const DEFAULT_LOOKBACK_DAYS = 30
const DEFAULT_MAX_MESSAGES_PER_ACCOUNT = 100

declare global {
  // eslint-disable-next-line no-var
  var __PIFRAME_EMAIL__: EmailGlobalBridge | undefined
}

function requireObject(params: unknown, methodName: string): Record<string, unknown> {
  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    throw new EmailValidationError(`Invalid parameters for "${methodName}": expected an object`)
  }
  return params as Record<string, unknown>
}

function optionalObject(params: unknown): Record<string, unknown> {
  if (params === undefined || params === null) return {}
  if (typeof params !== 'object' || Array.isArray(params)) {
    throw new EmailValidationError('Expected an object parameter')
  }
  return params as Record<string, unknown>
}

function requireString(obj: Record<string, unknown>, field: string): string {
  const value = obj[field]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new EmailValidationError(`Missing or invalid "${field}" parameter`)
  }
  return value.trim()
}

function optionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new EmailValidationError(`Invalid "${field}" parameter: expected string`)
  }
  return value
}

function optionalStringArray(obj: Record<string, unknown>, field: string): string[] | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new EmailValidationError(`Invalid "${field}" parameter: expected string array`)
  }
  return value.map((item) => item.trim()).filter(Boolean)
}

function optionalAddressInput(
  obj: Record<string, unknown>,
  field: string
): CreateDraftInput['to'] | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (typeof value === 'string' || Array.isArray(value)) {
    return value as CreateDraftInput['to']
  }
  throw new EmailValidationError(`Invalid "${field}" parameter: expected address string or array`)
}

function requireBoolean(obj: Record<string, unknown>, field: string): boolean {
  const value = obj[field]
  if (typeof value !== 'boolean') {
    throw new EmailValidationError(`Missing or invalid "${field}" parameter: expected boolean`)
  }
  return value
}

function normalizePreset(value: unknown): McpEmailPresetSetting {
  if (typeof value === 'string' && VALID_PRESETS.has(value as McpEmailPresetSetting)) {
    return value as McpEmailPresetSetting
  }
  return 'auto'
}

function normalizeCustomTools(value: unknown): CustomEmailMcpToolMapping | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as CustomEmailMcpToolMapping
}

function normalizeAccountBindings(value: unknown): EmailAccountSyncBinding[] {
  if (!Array.isArray(value)) return []
  const bindings: EmailAccountSyncBinding[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    if (typeof rec.accountId !== 'string' || !rec.accountId.trim()) continue
    const serverName = typeof rec.serverName === 'string' ? rec.serverName.trim() : ''
    const customTools = normalizeCustomTools(rec.customTools)
    bindings.push({
      accountId: rec.accountId.trim(),
      enabled: rec.enabled === true,
      serverName,
      preset: normalizePreset(rec.preset),
      ...(typeof rec.toolkit === 'string' && rec.toolkit.trim()
        ? { toolkit: rec.toolkit.trim().toLowerCase() }
        : {}),
      ...(typeof rec.connectedAccountId === 'string' && rec.connectedAccountId.trim()
        ? { connectedAccountId: rec.connectedAccountId.trim() }
        : {}),
      ...(customTools ? { customTools } : {})
    })
  }
  return bindings
}

function parseFolder(value: unknown, fieldName = 'folder'): EmailFolder {
  if (typeof value !== 'string' || !VALID_FOLDERS.has(value as EmailFolder)) {
    throw new EmailValidationError(
      `Invalid "${fieldName}" parameter: expected "inbox", "sent", "archive", or "trash"`
    )
  }
  return value as EmailFolder
}

function parseViewFilter(value: unknown, fieldName = 'folder'): EmailViewFilter {
  if (typeof value !== 'string' || !VALID_VIEW_FILTERS.has(value as EmailViewFilter)) {
    throw new EmailValidationError(
      `Invalid "${fieldName}" parameter: expected "inbox", "unread", "starred", "sent", "drafts", "archive", or "trash"`
    )
  }
  return value as EmailViewFilter
}

function parseMessageTarget(rec: Record<string, unknown>): MessageTargetIds {
  const messageIds = optionalStringArray(rec, 'messageIds')
  const singleMessageId = optionalString(rec, 'messageId')
  const combinedMessageIds =
    singleMessageId !== undefined && singleMessageId.trim().length > 0
      ? [...(messageIds ?? []), singleMessageId.trim()]
      : messageIds
  const threadId = optionalString(rec, 'threadId')?.trim()
  const accountId = optionalString(rec, 'accountId')?.trim()

  if ((!combinedMessageIds || combinedMessageIds.length === 0) && !threadId) {
    throw new EmailValidationError('Provide "messageIds" (non-empty) or "threadId".')
  }

  return {
    ...(combinedMessageIds && combinedMessageIds.length > 0
      ? { messageIds: combinedMessageIds }
      : {}),
    ...(threadId ? { threadId } : {}),
    ...(accountId ? { accountId } : {})
  }
}

function emptyFolderCounts(): Record<EmailViewFilter, number> {
  return {
    inbox: 0,
    unread: 0,
    starred: 0,
    sent: 0,
    drafts: 0,
    archive: 0,
    trash: 0
  }
}

function disabledSyncStatus(enabled = false): EmailSyncStatusSnapshot {
  return {
    state: 'disabled',
    enabled,
    lastSyncedAt: null,
    lastError: null,
    pendingOutboxCount: 0,
    accounts: {}
  }
}

function buildNavigationPayload(rec: Record<string, unknown>): EmailNavigationPayload {
  const folderRaw = rec.folder
  const folder = folderRaw !== undefined ? parseViewFilter(folderRaw, 'folder') : undefined
  const accountId = optionalString(rec, 'accountId')?.trim()
  const threadId = optionalString(rec, 'threadId')?.trim()
  const messageId = optionalString(rec, 'messageId')?.trim()
  const draftId = optionalString(rec, 'draftId')?.trim()
  const searchQuery = optionalString(rec, 'searchQuery')

  let action: EmailNavigationPayload['action']
  if (rec.action !== undefined) {
    if (
      typeof rec.action !== 'string' ||
      !VALID_NAV_ACTIONS.has(rec.action as NonNullable<EmailNavigationPayload['action']>)
    ) {
      throw new EmailValidationError(
        'Invalid "action" parameter: expected "open_thread", "open_draft", "compose", "set_folder", or "search"'
      )
    }
    action = rec.action as EmailNavigationPayload['action']
  }

  const prefill =
    rec.prefill !== undefined &&
    rec.prefill !== null &&
    typeof rec.prefill === 'object' &&
    !Array.isArray(rec.prefill)
      ? (rec.prefill as Partial<CreateDraftInput>)
      : undefined

  if (!action) {
    if (draftId) action = 'open_draft'
    else if (threadId || messageId) action = 'open_thread'
    else if (prefill) action = 'compose'
    else if (searchQuery !== undefined) action = 'search'
    else if (folder) action = 'set_folder'
  }

  return {
    ...(folder !== undefined ? { folder } : {}),
    ...(accountId ? { accountId } : {}),
    ...(threadId ? { threadId } : {}),
    ...(messageId ? { messageId } : {}),
    ...(draftId ? { draftId } : {}),
    ...(searchQuery !== undefined ? { searchQuery } : {}),
    ...(action !== undefined ? { action } : {}),
    ...(prefill !== undefined ? { prefill } : {})
  }
}

/**
 * Activates the `piframe-email` Electron main backend, registering all
 * `email.*` RPC handlers, multi-account sync lifecycle, and `globalThis.__PIFRAME_EMAIL__`.
 */
export function activate(ctx: PiframeMainContext): () => void {
  const store = ctx.projectPath ? new EmailStore(ctx.projectPath) : null
  const syncStateStore = ctx.projectPath ? new SyncStateStore(ctx.projectPath) : null
  const inheritableScope = ctx.projectPath ? 'effective' : 'user'

  let disposed = false
  let suppressSettingsChange = false
  let activeContext: EmailActiveContext | null = null

  const readInheritable = (key: string): unknown => ctx.settings.get(key, inheritableScope)

  const readSyncSettings = (): EmailSyncSettings => {
    // Strictly project-scoped only: NEVER inherit sync.enabled or sync.accounts from Global.
    const enabled = ctx.projectPath ? ctx.settings.get('sync.enabled', 'project') === true : false
    const accounts = ctx.projectPath
      ? normalizeAccountBindings(ctx.settings.get('sync.accounts', 'project'))
      : []

    const rawPollSeconds = readInheritable('sync.pollIntervalSeconds')
    const pollIntervalSeconds =
      typeof rawPollSeconds === 'number' && Number.isFinite(rawPollSeconds) && rawPollSeconds >= 0
        ? rawPollSeconds
        : DEFAULT_POLL_INTERVAL_SECONDS

    const rawAutoPush = readInheritable('sync.autoPushOnChange')
    const autoPushOnChange = typeof rawAutoPush === 'boolean' ? rawAutoPush : true

    const rawLookback = readInheritable('sync.lookbackDays')
    const lookbackDays =
      typeof rawLookback === 'number' && Number.isFinite(rawLookback) && rawLookback >= 0
        ? rawLookback
        : DEFAULT_LOOKBACK_DAYS

    const rawMax = readInheritable('sync.maxMessagesPerAccount')
    const maxMessagesPerAccount =
      typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax > 0
        ? Math.floor(rawMax)
        : DEFAULT_MAX_MESSAGES_PER_ACCOUNT

    return {
      enabled,
      accounts,
      pollIntervalSeconds,
      autoPushOnChange,
      lookbackDays,
      maxMessagesPerAccount
    }
  }

  const readUiSettings = (): EmailUiSettings => {
    const rawView = readInheritable('ui.defaultView')
    const defaultView: EmailUiSettings['defaultView'] =
      typeof rawView === 'string' && VALID_DEFAULT_VIEWS.has(rawView as EmailUiSettings['defaultView'])
        ? (rawView as EmailUiSettings['defaultView'])
        : 'inbox'

    const rawDensity = readInheritable('ui.density')
    const density: EmailUiSettings['density'] = rawDensity === 'compact' ? 'compact' : 'comfortable'

    const rawLayout = readInheritable('ui.readingPaneLayout')
    const readingPaneLayout: EmailUiSettings['readingPaneLayout'] =
      rawLayout === 'bottom' ? 'bottom' : 'right'

    const rawBlockRemote = readInheritable('ui.blockRemoteImages')
    const blockRemoteImages = rawBlockRemote !== false

    const rawMarkRead = readInheritable('ui.markReadOnOpen')
    const markReadOnOpen = rawMarkRead !== false

    const rawSignature = readInheritable('ui.defaultSignature')
    const defaultSignature = typeof rawSignature === 'string' ? rawSignature : ''

    return {
      defaultView,
      density,
      readingPaneLayout,
      blockRemoteImages,
      markReadOnOpen,
      defaultSignature
    }
  }

  const requireStore = (): EmailStore => {
    if (!store) {
      throw new Error('No project is currently open.')
    }
    return store
  }

  const emitChanged = (reason?: string): void => {
    if (!disposed) {
      ctx.emit(EVENT_EMAIL_CHANGED, reason !== undefined ? { reason } : undefined)
    }
  }

  const emitDraftChanged = (draftId?: string, draftOverride?: EmailDraft | null): void => {
    if (disposed) return
    const draft =
      draftOverride !== undefined
        ? draftOverride
        : draftId && store
          ? store.getDraft(draftId)
          : null
    ctx.emit(EVENT_EMAIL_DRAFT_CHANGED, {
      ...(draftId !== undefined ? { draftId } : {}),
      ...(draft ? { status: draft.status, draft } : {})
    })
    ctx.emit(EVENT_EMAIL_CHANGED, {
      reason: 'draft_changed',
      ...(draftId !== undefined ? { draftId } : {})
    })
  }

  const emitSyncStatus = (status: EmailSyncStatusSnapshot): void => {
    if (!disposed) {
      ctx.emit(EVENT_EMAIL_SYNC_STATUS, status)
    }
  }

  const syncEngine =
    store && syncStateStore
      ? new EmailSyncEngine({
          store,
          syncStateStore,
          getConfig: readSyncSettings,
          createAdapter: (binding) => {
            if (!binding.serverName) return null
            return createMcpEmailSyncAdapter({
              mcp: ctx.mcp,
              serverName: binding.serverName,
              preset: binding.preset,
              toolkit: binding.toolkit,
              connectedAccountId: binding.connectedAccountId,
              customTools: binding.customTools ?? null
            })
          },
          onDataChanged: (reason) => {
            emitChanged(reason)
          },
          onDraftChanged: (draftId) => {
            emitDraftChanged(draftId)
          },
          onStatusChanged: (status) => {
            emitSyncStatus(status)
          }
        })
      : null

  const requireSyncEngine = (): EmailSyncEngine => {
    if (!syncEngine) {
      throw new Error('No project is currently open.')
    }
    return syncEngine
  }

  const getSyncStatus = (): EmailSyncStatusSnapshot => {
    if (!syncEngine) {
      return disabledSyncStatus(readSyncSettings().enabled)
    }
    return syncEngine.getStatus()
  }

  const listAccountsWithStatus = (): EmailAccountView[] => {
    if (!store) return []
    const syncSettings = readSyncSettings()
    const syncStatus = getSyncStatus()
    return store.listAccounts(syncSettings.accounts).map((acc) => {
      const accountStatus = syncStatus.accounts[acc.id]
      return accountStatus ? { ...acc, syncStatus: accountStatus } : acc
    })
  }

  const resolveDefaultAccountId = (): string => {
    const accounts = listAccountsWithStatus()
    const preferred = accounts.find((acc) => acc.isDefault) ?? accounts[0]
    return preferred?.id ?? 'default'
  }

  const runSyncNow = async (accountId?: string): Promise<EmailSyncStatusSnapshot> => {
    if (!syncEngine) {
      return disabledSyncStatus(readSyncSettings().enabled)
    }
    const prevStatus = syncEngine.getStatus()
    const wasAuthRequired = accountId
      ? prevStatus.accounts[accountId]?.state === 'auth_required'
      : Object.values(prevStatus.accounts).some((status) => status.state === 'auth_required')
    const nextStatus = await syncEngine.syncNow(accountId)
    const cfg = readSyncSettings()
    const hasActive = cfg.enabled && cfg.accounts.some((a) => a.enabled && Boolean(a.serverName))
    const recovered = accountId
      ? nextStatus.accounts[accountId]?.state === 'idle'
      : nextStatus.state === 'idle'
    if (wasAuthRequired && recovered && hasActive && cfg.pollIntervalSeconds > 0) {
      syncEngine.startPolling()
    }
    return nextStatus
  }

  const applyPollingConfig = (): void => {
    if (!syncEngine || disposed) return
    const cfg = readSyncSettings()
    const hasActive = cfg.enabled && cfg.accounts.some((a) => a.enabled && Boolean(a.serverName))
    if (hasActive) {
      syncEngine.refreshConfigStatus()
      if (cfg.pollIntervalSeconds > 0) {
        syncEngine.startPolling()
      } else {
        syncEngine.stopPolling()
      }
      return
    }
    syncEngine.stopPolling()
    syncEngine.refreshConfigStatus()
  }

  const notifyMutation = (op: EnqueueOutboxInput): void => {
    emitChanged(op.kind)
    syncEngine?.handleLocalMutation(op)
  }

  const bridge: EmailGlobalBridge = {
    projectPath: ctx.projectPath,
    getActiveContext: () => (activeContext ? { ...activeContext } : null),
    listAccounts: () => listAccountsWithStatus(),
    notifyChanged: () => emitChanged('local'),
    notifyDraftChanged: (draftId?: string) => emitDraftChanged(draftId),
    notifyMutation,
    sendDraft: async (draftId: string) => {
      const result = await requireSyncEngine().sendDraft(draftId)
      return result.draft
    },
    sendDirect: async (input: SendDirectEmailInput) => {
      return await requireSyncEngine().sendDirect(input)
    },
    searchRemote: async (params) => {
      return await requireSyncEngine().searchRemote(params)
    },
    syncNow: runSyncNow
  }
  globalThis.__PIFRAME_EMAIL__ = bridge

  // Start background polling strictly when project-scoped sync is enabled.
  const initialConfig = readSyncSettings()
  if (
    syncEngine &&
    initialConfig.enabled &&
    initialConfig.accounts.some((a) => a.enabled && Boolean(a.serverName)) &&
    initialConfig.pollIntervalSeconds > 0
  ) {
    syncEngine.startPolling()
  }

  const unsubscribeSettings = ctx.settings.onChange((event) => {
    if (disposed || suppressSettingsChange) return
    if (event.extensionId && event.extensionId !== EXTENSION_ID) return
    if (event.target && event.target !== 'piframe') return

    const key = event.key
    if (!key || key.startsWith('sync.')) {
      applyPollingConfig()
      emitChanged('settings')
      return
    }
    if (key.startsWith('ui.')) {
      emitChanged('settings')
    }
  })

  const unsubscribeResume = ctx.onSystemResume(() => {
    if (disposed || !syncEngine) return
    const cfg = readSyncSettings()
    if (!cfg.enabled || !cfg.accounts.some((a) => a.enabled && Boolean(a.serverName))) return
    void runSyncNow()
  })

  // ---------------------------------------------------------------------------
  // Snapshot & Read RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('email.getSnapshot', (params): EmailSnapshot => {
    const rec = optionalObject(params)
    const accountId = optionalString(rec, 'accountId')?.trim()
    const accountIds = optionalStringArray(rec, 'accountIds')
    const folder = rec.folder !== undefined ? parseViewFilter(rec.folder, 'folder') : undefined
    const unreadOnly = rec.unreadOnly === true
    const starredOnly = rec.starredOnly === true
    const query = optionalString(rec, 'query')
    const limit =
      typeof rec.limit === 'number' && Number.isFinite(rec.limit) && rec.limit >= 0
        ? Math.floor(rec.limit)
        : undefined

    const syncSettings = readSyncSettings()
    const uiSettings = readUiSettings()
    const syncStatus = getSyncStatus()

    if (!store) {
      return {
        accounts: [],
        threads: [],
        drafts: [],
        folderCounts: emptyFolderCounts(),
        syncStatus,
        uiSettings,
        syncSettings,
        generatedAt: new Date().toISOString()
      }
    }

    const accounts = store.listAccounts(syncSettings.accounts).map((acc) => {
      const accountStatus = syncStatus.accounts[acc.id]
      return accountStatus ? { ...acc, syncStatus: accountStatus } : acc
    })

    const threads = store.listThreads({
      ...(accountId ? { accountId } : {}),
      ...(accountIds !== undefined ? { accountIds } : {}),
      ...(folder !== undefined ? { folder } : {}),
      ...(unreadOnly ? { unreadOnly: true } : {}),
      ...(starredOnly ? { starredOnly: true } : {}),
      ...(query !== undefined ? { query } : {}),
      ...(limit !== undefined ? { limit } : {})
    })

    const accountIdSet = accountIds !== undefined ? new Set(accountIds) : null
    const drafts = store
      .listDrafts({
        includeTerminal: false,
        ...(accountId ? { accountId } : {})
      })
      .filter((draft) => (accountIdSet !== null ? accountIdSet.has(draft.accountId) : true))

    const visibleForCounts =
      accountIds !== undefined ? accountIds : accountId ? [accountId] : undefined
    const folderCounts = store.getFolderCounts(visibleForCounts)

    return {
      accounts,
      threads,
      drafts,
      folderCounts,
      syncStatus,
      uiSettings,
      syncSettings,
      generatedAt: new Date().toISOString()
    }
  })

  ctx.registerRpc('email.getMessage', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'email.getMessage')
    const id = requireString(rec, 'id')
    return activeStore.getMessage(id)
  })

  ctx.registerRpc('email.getThread', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'email.getThread')
    const threadId = requireString(rec, 'threadId')
    const accountId = optionalString(rec, 'accountId')?.trim()
    return activeStore.getThread(threadId, accountId)
  })

  // ---------------------------------------------------------------------------
  // Account RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('email.listAccounts', () => listAccountsWithStatus())

  ctx.registerRpc('email.createAccount', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'email.createAccount')
    const created = activeStore.createAccount(rec as unknown as CreateAccountInput)
    emitChanged('account_create')
    return (
      listAccountsWithStatus().find((acc) => acc.id === created.id) ?? {
        ...created,
        unreadCount: 0
      }
    )
  })

  ctx.registerRpc('email.updateAccount', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'email.updateAccount')
    const id = requireString(rec, 'id')
    const { id: _id, ...patch } = rec
    const updated = activeStore.updateAccount(id, patch as UpdateAccountPatch)
    emitChanged('account_update')
    return (
      listAccountsWithStatus().find((acc) => acc.id === updated.id) ?? {
        ...updated,
        unreadCount: 0
      }
    )
  })

  ctx.registerRpc('email.removeAccount', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'email.removeAccount')
    const id = requireString(rec, 'id')

    const activeDraftIdsToDiscard = activeStore
      .listDrafts({ includeTerminal: false, accountId: id })
      .map((draft) => draft.id)
    const discardedDraftIdSet = new Set(activeDraftIdsToDiscard)

    const clearSelectedDraft = Boolean(
      activeContext?.selectedDraftId && discardedDraftIdSet.has(activeContext.selectedDraftId)
    )
    const clearSelectedMessage = Boolean(
      activeContext?.selectedMessageId &&
        activeStore.getMessage(activeContext.selectedMessageId)?.accountId === id
    )
    const clearSelectedThread = Boolean(
      activeContext?.selectedThreadId &&
        activeStore.getThread(activeContext.selectedThreadId, id).length > 0
    )

    if (ctx.projectPath) {
      const currentBindings = normalizeAccountBindings(
        ctx.settings.get('sync.accounts', 'project')
      )
      const nextBindings = currentBindings.filter((binding) => binding.accountId !== id)
      if (nextBindings.length !== currentBindings.length) {
        suppressSettingsChange = true
        try {
          ctx.settings.set('sync.accounts', nextBindings, 'project')
        } finally {
          suppressSettingsChange = false
        }
      }
    }

    const result = activeStore.removeAccount(id)
    syncStateStore?.removeAccountState(id)

    if (activeContext) {
      const nextSelectedAccounts = activeContext.selectedAccountIds.filter((accId) => accId !== id)
      const clearThreadAndMessage = clearSelectedMessage || clearSelectedThread
      const clearMetadata = clearThreadAndMessage || clearSelectedDraft
      if (
        nextSelectedAccounts.length !== activeContext.selectedAccountIds.length ||
        clearMetadata
      ) {
        const {
          activeSubject: prevSubject,
          activeSender: prevSender,
          ...restContext
        } = activeContext
        activeContext = {
          ...restContext,
          selectedAccountIds: nextSelectedAccounts,
          ...(clearSelectedDraft ? { selectedDraftId: null } : {}),
          ...(clearThreadAndMessage ? { selectedThreadId: null, selectedMessageId: null } : {}),
          ...(!clearMetadata && prevSubject !== undefined ? { activeSubject: prevSubject } : {}),
          ...(!clearMetadata && prevSender !== undefined ? { activeSender: prevSender } : {})
        }
      }
    }

    applyPollingConfig()

    for (const draftId of activeDraftIdsToDiscard) {
      const draft = activeStore.getDraft(draftId)
      if (draft?.status === 'discarded') {
        emitDraftChanged(draftId, draft)
      }
    }
    emitChanged('account_remove')
    return result
  })

  // ---------------------------------------------------------------------------
  // Draft RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('email.listDrafts', (params) => {
    const activeStore = requireStore()
    const rec = optionalObject(params)
    const accountId = optionalString(rec, 'accountId')?.trim()
    return activeStore.listDrafts({
      includeTerminal: rec.includeTerminal === true,
      ...(accountId ? { accountId } : {})
    })
  })

  ctx.registerRpc('email.getDraft', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'email.getDraft')
    const id = requireString(rec, 'id')
    return activeStore.getDraft(id)
  })

  ctx.registerRpc('email.createDraft', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'email.createDraft')
    const replyToMessageId = optionalString(rec, 'replyToMessageId')?.trim() || undefined
    const replied = replyToMessageId ? activeStore.getMessage(replyToMessageId) : null
    const accountId =
      optionalString(rec, 'accountId')?.trim() || replied?.accountId || resolveDefaultAccountId()

    const threadId = optionalString(rec, 'threadId')?.trim() || replied?.threadId || undefined
    const remoteThreadId =
      optionalString(rec, 'remoteThreadId')?.trim() || replied?.remoteThreadId || undefined
    const to = optionalAddressInput(rec, 'to') ?? []
    const cc = optionalAddressInput(rec, 'cc')
    const bcc = optionalAddressInput(rec, 'bcc')
    const subject = optionalString(rec, 'subject') ?? ''
    const body = optionalString(rec, 'body') ?? ''

    const draft = activeStore.createDraft({
      accountId,
      to,
      ...(cc !== undefined ? { cc } : {}),
      ...(bcc !== undefined ? { bcc } : {}),
      subject,
      body,
      ...(replyToMessageId ? { replyToMessageId } : {}),
      ...(threadId ? { threadId } : {}),
      ...(remoteThreadId ? { remoteThreadId } : {})
    })
    emitDraftChanged(draft.id, draft)
    return draft
  })

  ctx.registerRpc('email.updateDraft', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'email.updateDraft')
    const id = requireString(rec, 'id')
    const { id: _id, ...patch } = rec
    const updated = activeStore.updateDraft(id, patch as DraftUpdatePatch)
    emitDraftChanged(updated.id, updated)
    return updated
  })

  ctx.registerRpc('email.deleteDraft', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'email.deleteDraft')
    const id = requireString(rec, 'id')
    const result = activeStore.deleteDraft(id)
    if (activeContext?.selectedDraftId === id) {
      activeContext = { ...activeContext, selectedDraftId: null }
    }
    if (result.deleted && result.draft) {
      emitDraftChanged(id, result.draft)
    }
    return result
  })

  // ---------------------------------------------------------------------------
  // Send RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('email.sendDraft', async (params) => {
    const rec = requireObject(params, 'email.sendDraft')
    const id =
      typeof rec.id === 'string' && rec.id.trim().length > 0
        ? rec.id.trim()
        : requireString(rec, 'draftId')
    return await requireSyncEngine().sendDraft(id)
  })

  ctx.registerRpc('email.sendDirect', async (params) => {
    const rec = requireObject(params, 'email.sendDirect')
    return await requireSyncEngine().sendDirect(rec as unknown as SendDirectEmailInput)
  })

  // ---------------------------------------------------------------------------
  // Message State Mutation RPCs
  // ---------------------------------------------------------------------------

  const snapshotPreviousMessages = (activeStore: EmailStore, target: MessageTargetIds) => {
    const map = new Map<string, { isRead: boolean; folder: EmailFolder }>()
    for (const msg of activeStore.listMessages({
      ...(target.accountId ? { accountId: target.accountId } : {})
    })) {
      map.set(msg.id, { isRead: msg.isRead, folder: msg.folder })
    }
    return map
  }

  ctx.registerRpc('email.markRead', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'email.markRead')
    const target = parseMessageTarget(rec)
    const isRead = requireBoolean(rec, 'isRead')
    const prevMap = snapshotPreviousMessages(activeStore, target)
    const updated = activeStore.markRead(target, isRead)

    let changed = false
    for (const msg of updated) {
      if (prevMap.get(msg.id)?.isRead === msg.isRead) continue
      changed = true
      if (msg.remoteId) {
        syncEngine?.handleLocalMutation({
          kind: 'markRead',
          accountId: msg.accountId,
          messageId: msg.id,
          remoteId: msg.remoteId,
          ...(msg.remoteThreadId ? { remoteThreadId: msg.remoteThreadId } : {}),
          payload: { isRead: msg.isRead }
        })
      }
    }
    if (changed) {
      emitChanged('markRead')
    }
    return { count: updated.length, messages: updated }
  })

  ctx.registerRpc('email.toggleStar', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'email.toggleStar')
    const messageId =
      typeof rec.messageId === 'string' && rec.messageId.trim().length > 0
        ? rec.messageId.trim()
        : requireString(rec, 'id')
    const isStarred = requireBoolean(rec, 'isStarred')
    const prev = activeStore.getMessage(messageId)
    if (!prev) {
      throw new EmailNotFoundError(`Message not found: ${messageId}`)
    }
    const updated = activeStore.toggleStar(messageId, isStarred)
    if (prev.isStarred !== updated.isStarred) {
      if (updated.remoteId) {
        syncEngine?.handleLocalMutation({
          kind: 'toggleStar',
          accountId: updated.accountId,
          messageId: updated.id,
          remoteId: updated.remoteId,
          ...(updated.remoteThreadId ? { remoteThreadId: updated.remoteThreadId } : {}),
          payload: { isStarred: updated.isStarred }
        })
      }
      emitChanged('toggleStar')
    }
    return updated
  })

  const moveTargetMessages = (
    activeStore: EmailStore,
    target: MessageTargetIds,
    folder: EmailFolder
  ) => {
    const prevMap = snapshotPreviousMessages(activeStore, target)
    const updated = activeStore.moveMessages(target, folder)
    let changed = false
    for (const msg of updated) {
      const previousFolder = prevMap.get(msg.id)?.folder
      if (previousFolder === folder) continue
      changed = true
      if (msg.remoteId) {
        syncEngine?.handleLocalMutation({
          kind: folder === 'trash' ? 'trash' : 'moveFolder',
          accountId: msg.accountId,
          messageId: msg.id,
          remoteId: msg.remoteId,
          ...(msg.remoteThreadId ? { remoteThreadId: msg.remoteThreadId } : {}),
          payload: {
            folder,
            ...(previousFolder ? { previousFolder } : {})
          }
        })
      }
    }
    if (changed) {
      emitChanged(folder === 'trash' ? 'trash' : 'moveFolder')
    }
    return { count: updated.length, messages: updated }
  }

  ctx.registerRpc('email.archive', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'email.archive')
    return moveTargetMessages(activeStore, parseMessageTarget(rec), 'archive')
  })

  ctx.registerRpc('email.trash', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'email.trash')
    return moveTargetMessages(activeStore, parseMessageTarget(rec), 'trash')
  })

  ctx.registerRpc('email.moveFolder', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'email.moveFolder')
    const folder = parseFolder(rec.folder, 'folder')
    return moveTargetMessages(activeStore, parseMessageTarget(rec), folder)
  })

  // ---------------------------------------------------------------------------
  // Remote Search RPC
  // ---------------------------------------------------------------------------

  ctx.registerRpc('email.searchRemote', async (params) => {
    const rec = requireObject(params, 'email.searchRemote')
    const query = requireString(rec, 'query')
    const accountId = optionalString(rec, 'accountId')?.trim()
    const limit =
      typeof rec.limit === 'number' && Number.isFinite(rec.limit) && rec.limit > 0
        ? Math.floor(rec.limit)
        : undefined
    return await requireSyncEngine().searchRemote({
      query,
      ...(accountId ? { accountId } : {}),
      ...(limit !== undefined ? { limit } : {})
    })
  })

  // ---------------------------------------------------------------------------
  // Active Context & Navigation RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('email.setActiveContext', (params): EmailActiveContext => {
    const rec = requireObject(params, 'email.setActiveContext')
    const folder = parseViewFilter(rec.folder, 'folder')
    const selectedAccountIds = Array.isArray(rec.selectedAccountIds)
      ? rec.selectedAccountIds.filter((id): id is string => typeof id === 'string')
      : []
    const selectedThreadId =
      typeof rec.selectedThreadId === 'string' && rec.selectedThreadId.trim().length > 0
        ? rec.selectedThreadId.trim()
        : null
    const selectedMessageId =
      typeof rec.selectedMessageId === 'string' && rec.selectedMessageId.trim().length > 0
        ? rec.selectedMessageId.trim()
        : null
    const selectedDraftId =
      typeof rec.selectedDraftId === 'string' && rec.selectedDraftId.trim().length > 0
        ? rec.selectedDraftId.trim()
        : null
    const activeSubject =
      typeof rec.activeSubject === 'string' && rec.activeSubject.trim().length > 0
        ? rec.activeSubject.trim()
        : undefined
    const activeSender =
      typeof rec.activeSender === 'string' && rec.activeSender.trim().length > 0
        ? rec.activeSender.trim()
        : undefined
    const searchQuery =
      typeof rec.searchQuery === 'string' && rec.searchQuery.length > 0
        ? rec.searchQuery
        : undefined

    activeContext = {
      folder,
      selectedAccountIds,
      selectedThreadId,
      selectedMessageId,
      selectedDraftId,
      ...(activeSubject !== undefined ? { activeSubject } : {}),
      ...(activeSender !== undefined ? { activeSender } : {}),
      ...(searchQuery !== undefined ? { searchQuery } : {})
    }
    return { ...activeContext }
  })

  ctx.registerRpc('email.openInWorkspace', async (params) => {
    const rec = optionalObject(params)
    const payload = buildNavigationPayload(rec)
    return await navigateWorkspace(
      ctx.projectPath ? { cwd: ctx.projectPath } : undefined,
      {
        extensionId: EXTENSION_ID,
        workspaceId: 'email',
        action: 'navigate',
        payload
      }
    )
  })

  // ---------------------------------------------------------------------------
  // MCP Discovery & Sync RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('email.listMcpServers', () => ctx.mcp.listServers())

  ctx.registerRpc('email.probeSync', async (params): Promise<EmailProbeResult> => {
    const rec = requireObject(params, 'email.probeSync')
    const serverName = requireString(rec, 'serverName')
    const preset = normalizePreset(rec.preset)
    const toolkit = optionalString(rec, 'toolkit')?.trim() || undefined
    const connectedAccountId = optionalString(rec, 'connectedAccountId')?.trim() || undefined
    const customTools = normalizeCustomTools(rec.customTools) ?? null

    const adapter = createMcpEmailSyncAdapter({
      mcp: ctx.mcp,
      serverName,
      preset,
      toolkit,
      connectedAccountId,
      customTools
    })
    return await adapter.probe()
  })

  ctx.registerRpc('email.syncNow', async (params) => {
    const rec = optionalObject(params)
    const accountId = optionalString(rec, 'accountId')?.trim() || undefined
    return await runSyncNow(accountId)
  })

  ctx.registerRpc('email.getSyncStatus', () => getSyncStatus())

  ctx.registerRpc('email.getSyncLogs', (): EmailSyncLogEntry[] => {
    if (!syncStateStore) return []
    return syncStateStore.read().log
  })

  ctx.registerRpc('email.clearSyncLogs', () => {
    if (!syncStateStore) return { ok: true }
    // Keep untouched projects clean: only write sync-state.json if logs already exist.
    const current = syncStateStore.read()
    if (current.log.length > 0) {
      syncStateStore.mutate((state) => {
        state.log = []
      })
    }
    return { ok: true }
  })

  return () => {
    disposed = true
    unsubscribeSettings()
    unsubscribeResume()
    syncEngine?.dispose()
    activeContext = null
    if (globalThis.__PIFRAME_EMAIL__ === bridge) {
      delete globalThis.__PIFRAME_EMAIL__
    }
  }
}

export default activate
