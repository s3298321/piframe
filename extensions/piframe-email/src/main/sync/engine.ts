/**
 * Multi-account `EmailSyncEngine` coordinating local `EmailStore`,
 * non-committed `SyncStateStore`, and pluggable per-account `EmailSyncAdapter`s.
 *
 * Key invariants:
 * - Zero external runtime dependencies (local `../store`, `../sync-state-store`,
 *   `./types`, and `../../shared/*` only).
 * - Multi-account isolation: every enabled account syncs independently with its
 *   own status, backoff timer, debounce timer, and active run guard.
 * - Full-window metadata reconciliation with selective body hydration via
 *   `shouldHydrate` and local-wins protection (`preserveLocalFlags`) whenever
 *   an outbox operation is pending for a message.
 * - Synchronous `sendDraft` with an in-memory `sendingDraftIds` lock to prevent
 *   duplicate or concurrent sends across microtasks.
 * - `searchRemote` caches hydrated matches locally without modifying account
 *   sync cursors in `sync-state.json`.
 */

import { parseAddressList } from '../../shared/email-utils'
import type {
  AccountSyncStatus,
  EmailAccountSyncBinding,
  EmailDraft,
  EmailMessageDetail,
  EmailMessageSummary,
  EmailOutboxOp,
  EmailSyncSettings,
  EmailSyncState,
  EmailSyncStateFile,
  EmailSyncStatusSnapshot,
  McpEmailPresetId,
  SendDirectEmailInput
} from '../../shared/types'
import {
  EmailNotFoundError,
  EmailValidationError,
  type EmailStore
} from '../store'
import type { EnqueueOutboxInput, SyncStateStore } from '../sync-state-store'
import {
  EmailSyncAuthRequiredError,
  mergeRemoteMessage,
  type EmailPullMessagesResult,
  type EmailSyncAdapter,
  type RemoteMessageRecord,
  type SendEmailPayload
} from './types'

const DEFAULT_DEBOUNCE_MS = 400
const DEFAULT_LOOKBACK_DAYS = 30
const DEFAULT_MAX_MESSAGES = 50
const DEFAULT_SEARCH_LIMIT = 25
const BACKOFF_DELAYS_MS = [30_000, 60_000, 120_000, 300_000] as const

export interface EmailSyncEngineOptions {
  store: EmailStore
  syncStateStore: SyncStateStore
  getConfig: () => EmailSyncSettings
  createAdapter: (binding: EmailAccountSyncBinding) => EmailSyncAdapter | null
  onDataChanged?: (reason?: string) => void
  onDraftChanged?: (draftId?: string) => void
  onStatusChanged?: (status: EmailSyncStatusSnapshot) => void
  debounceMs?: number
  now?: () => number
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message
  if (typeof err === 'string' && err.trim().length > 0) return err
  return 'Unknown email sync error'
}

function resolvePreset(binding?: EmailAccountSyncBinding): McpEmailPresetId | null {
  if (!binding || binding.preset === 'auto') return null
  return binding.preset
}

function computeBindingFingerprint(binding: EmailAccountSyncBinding): string {
  return JSON.stringify({
    enabled: Boolean(binding.enabled),
    serverName: binding.serverName ?? '',
    preset: binding.preset,
    toolkit: binding.toolkit ?? null,
    connectedAccountId: binding.connectedAccountId ?? null,
    customTools: binding.customTools ?? null
  })
}

function isBindingActive(config: EmailSyncSettings, binding?: EmailAccountSyncBinding): binding is EmailAccountSyncBinding {
  return Boolean(config.enabled && binding && binding.enabled && binding.serverName)
}

function getActiveBindings(config: EmailSyncSettings): EmailAccountSyncBinding[] {
  if (!config.enabled || !Array.isArray(config.accounts)) return []
  return config.accounts.filter((binding) => isBindingActive(config, binding))
}

function cloneAccountStatus(status: AccountSyncStatus): AccountSyncStatus {
  return { ...status }
}

function unrefTimer(timer: ReturnType<typeof setTimeout> | ReturnType<typeof setInterval>): void {
  if (typeof timer === 'object' && 'unref' in timer && typeof timer.unref === 'function') {
    timer.unref()
  }
}

function toTimestampMs(iso: string | null | undefined): number {
  if (!iso) return Number.NEGATIVE_INFINITY
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY
}

function makeDisabledAccountStatus(
  accountId: string,
  binding: EmailAccountSyncBinding | undefined,
  lastSyncedAt: string | null,
  pendingOutboxCount: number
): AccountSyncStatus {
  return {
    accountId,
    state: 'disabled',
    enabled: Boolean(binding?.enabled),
    serverName: binding?.serverName || null,
    resolvedPreset: resolvePreset(binding),
    toolkit: binding?.toolkit ?? null,
    lastSyncedAt,
    lastError: null,
    authLayer: null,
    connectUrl: null,
    nextRetryAt: null,
    pendingOutboxCount
  }
}

function countOutboxByAccount(outbox: EmailOutboxOp[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const op of outbox) {
    counts.set(op.accountId, (counts.get(op.accountId) ?? 0) + 1)
  }
  return counts
}

export class EmailSyncEngine {
  private readonly store: EmailStore
  private readonly syncStateStore: SyncStateStore
  private readonly getConfig: () => EmailSyncSettings
  private readonly createAdapter: (binding: EmailAccountSyncBinding) => EmailSyncAdapter | null
  private readonly onDataChanged?: (reason?: string) => void
  private readonly onDraftChanged?: (draftId?: string) => void
  private readonly onStatusChanged?: (status: EmailSyncStatusSnapshot) => void
  private readonly debounceMs: number
  private readonly now: () => number

  private readonly accountStatuses = new Map<string, AccountSyncStatus>()
  private readonly bindingFingerprints = new Map<string, string>()
  private readonly activeAccountRuns = new Map<string, Promise<AccountSyncStatus>>()
  private readonly accountPendingRerun = new Set<string>()
  private readonly accountDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly accountBackoffTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly accountFailures = new Map<string, number>()
  private readonly accountNextRetryAtMs = new Map<string, number>()
  private readonly accountMutationSeq = new Map<string, number>()
  private readonly sendingDraftIds = new Set<string>()

  private pollTimer: ReturnType<typeof setInterval> | null = null
  private pollingEnabled = false
  private disposed = false

  constructor(options: EmailSyncEngineOptions) {
    this.store = options.store
    this.syncStateStore = options.syncStateStore
    this.getConfig = options.getConfig
    this.createAdapter = options.createAdapter
    this.onDataChanged = options.onDataChanged
    this.onDraftChanged = options.onDraftChanged
    this.onStatusChanged = options.onStatusChanged
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS
    this.now = options.now ?? (() => Date.now())

    this.initializeAccountStatuses()
  }

  private initializeAccountStatuses(): void {
    const config = this.getConfig()
    const state = this.safeReadState()
    const outboxCounts = countOutboxByAccount(state?.outbox ?? [])

    for (const binding of config.accounts ?? []) {
      const lastSyncedAt = state?.accounts[binding.accountId]?.lastSyncedAt ?? null
      const pendingOutboxCount = outboxCounts.get(binding.accountId) ?? 0
      const active = isBindingActive(config, binding)
      this.bindingFingerprints.set(binding.accountId, computeBindingFingerprint(binding))
      this.accountStatuses.set(binding.accountId, {
        accountId: binding.accountId,
        state: active ? 'idle' : 'disabled',
        enabled: Boolean(binding.enabled),
        serverName: binding.serverName || null,
        resolvedPreset: resolvePreset(binding),
        toolkit: binding.toolkit ?? null,
        lastSyncedAt,
        lastError: null,
        authLayer: null,
        connectUrl: null,
        nextRetryAt: null,
        pendingOutboxCount
      })
    }
  }

  getStatus(): EmailSyncStatusSnapshot {
    const config = this.getConfig()
    const accounts: Record<string, AccountSyncStatus> = {}
    const activeIds = new Set(getActiveBindings(config).map((b) => b.accountId))

    let totalOutbox = 0
    let latestSyncedMs = Number.NEGATIVE_INFINITY
    let latestSyncedAt: string | null = null
    let lastError: string | null = null
    let anySyncing = false
    let anyAuthRequired = false
    let anyError = false

    for (const [accountId, status] of this.accountStatuses.entries()) {
      const cloned = cloneAccountStatus(status)
      accounts[accountId] = cloned
      totalOutbox += cloned.pendingOutboxCount

      const syncedMs = toTimestampMs(cloned.lastSyncedAt)
      if (syncedMs > latestSyncedMs) {
        latestSyncedMs = syncedMs
        latestSyncedAt = cloned.lastSyncedAt
      }

      if (!activeIds.has(accountId)) continue
      if (cloned.state === 'syncing') anySyncing = true
      else if (cloned.state === 'auth_required') {
        anyAuthRequired = true
        if (!lastError && cloned.lastError) lastError = cloned.lastError
      } else if (cloned.state === 'error') {
        anyError = true
        if (!lastError && cloned.lastError) lastError = cloned.lastError
      }
    }

    let state: EmailSyncState
    if (activeIds.size === 0) {
      state = 'disabled'
    } else if (anySyncing) {
      state = 'syncing'
    } else if (anyAuthRequired) {
      state = 'auth_required'
    } else if (anyError) {
      state = 'error'
    } else {
      state = 'idle'
    }

    const stateFile = this.safeReadState()
    if (stateFile) {
      totalOutbox = stateFile.outbox.length
    }

    return {
      state,
      enabled: Boolean(config.enabled),
      lastSyncedAt: latestSyncedAt,
      lastError: state === 'auth_required' || state === 'error' ? lastError : null,
      pendingOutboxCount: totalOutbox,
      accounts
    }
  }

  refreshConfigStatus(): EmailSyncStatusSnapshot {
    const config = this.getConfig()
    const state = this.safeReadState()
    const outboxCounts = countOutboxByAccount(state?.outbox ?? [])
    const configuredIds = new Set<string>()

    for (const binding of config.accounts ?? []) {
      const accountId = binding.accountId
      configuredIds.add(accountId)
      const fingerprint = computeBindingFingerprint(binding)
      const prevFingerprint = this.bindingFingerprints.get(accountId)
      const bindingChanged = prevFingerprint !== undefined && prevFingerprint !== fingerprint
      this.bindingFingerprints.set(accountId, fingerprint)

      const existing = this.accountStatuses.get(accountId)
      const lastSyncedAt =
        existing?.lastSyncedAt ?? state?.accounts[accountId]?.lastSyncedAt ?? null
      const pendingOutboxCount = outboxCounts.get(accountId) ?? 0
      const active = isBindingActive(config, binding)

      if (bindingChanged) {
        this.resetAccountBackoff(accountId)
      }

      if (!active) {
        this.clearAccountDebounce(accountId)
        this.clearAccountBackoff(accountId)
        this.accountNextRetryAtMs.delete(accountId)
        this.accountStatuses.set(
          accountId,
          makeDisabledAccountStatus(accountId, binding, lastSyncedAt, pendingOutboxCount)
        )
        continue
      }

      const prevState = existing?.state ?? 'disabled'
      const shouldResetState =
        prevState === 'disabled' ||
        (bindingChanged && (prevState === 'auth_required' || prevState === 'error'))

      const nextState: EmailSyncState = shouldResetState
        ? this.activeAccountRuns.has(accountId)
          ? 'syncing'
          : 'idle'
        : prevState

      const clearErrorFields = shouldResetState

      this.accountStatuses.set(accountId, {
        accountId,
        state: nextState,
        enabled: true,
        serverName: binding.serverName,
        resolvedPreset: resolvePreset(binding),
        toolkit: binding.toolkit ?? null,
        lastSyncedAt,
        lastError: clearErrorFields ? null : existing?.lastError ?? null,
        authLayer: clearErrorFields ? null : existing?.authLayer ?? null,
        connectUrl: clearErrorFields ? null : existing?.connectUrl ?? null,
        nextRetryAt: clearErrorFields ? null : existing?.nextRetryAt ?? null,
        pendingOutboxCount
      })
    }

    for (const staleId of Array.from(this.accountStatuses.keys())) {
      if (configuredIds.has(staleId)) continue
      this.clearAccountDebounce(staleId)
      this.resetAccountBackoff(staleId)
      this.accountPendingRerun.delete(staleId)
      this.bindingFingerprints.delete(staleId)
      this.accountStatuses.delete(staleId)
    }

    if (getActiveBindings(config).length === 0) {
      this.stopPolling()
    }

    return this.emitStatus()
  }

  startPolling(): void {
    if (this.disposed) return
    this.pollingEnabled = true
    this.clearPollTimer()

    const config = this.getConfig()
    const activeBindings = getActiveBindings(config)
    if (activeBindings.length === 0) {
      this.refreshConfigStatus()
      return
    }

    for (const binding of activeBindings) {
      const status = this.accountStatuses.get(binding.accountId)
      if (!status || status.state === 'disabled') {
        this.updateAccountStatus(binding.accountId, binding, {
          state: this.activeAccountRuns.has(binding.accountId) ? 'syncing' : 'idle',
          enabled: true,
          lastError: null,
          authLayer: null,
          connectUrl: null,
          nextRetryAt: null
        })
      }
    }

    if (!Number.isFinite(config.pollIntervalSeconds) || config.pollIntervalSeconds <= 0) {
      return
    }

    const intervalMs = Math.max(1_000, config.pollIntervalSeconds * 1_000)
    this.pollTimer = setInterval(() => {
      if (this.disposed || !this.pollingEnabled) return
      const currentConfig = this.getConfig()
      for (const binding of getActiveBindings(currentConfig)) {
        const status = this.accountStatuses.get(binding.accountId)
        if (
          status?.state === 'auth_required' ||
          this.hasActiveBackoff(binding.accountId) ||
          this.activeAccountRuns.has(binding.accountId)
        ) {
          continue
        }
        void this.startAccountRun(binding.accountId, 'poll')
      }
    }, intervalMs)
    unrefTimer(this.pollTimer)
  }

  stopPolling(): void {
    this.pollingEnabled = false
    this.clearPollTimer()
    for (const accountId of Array.from(this.accountBackoffTimers.keys())) {
      this.clearAccountBackoff(accountId)
    }
    this.accountNextRetryAtMs.clear()
  }

  async syncNow(accountId?: string): Promise<EmailSyncStatusSnapshot> {
    if (this.disposed) {
      return this.getStatus()
    }

    const config = this.getConfig()
    if (accountId !== undefined) {
      const binding = (config.accounts ?? []).find((b) => b.accountId === accountId)
      if (!isBindingActive(config, binding)) {
        const state = this.safeReadState()
        const outboxCounts = countOutboxByAccount(state?.outbox ?? [])
        this.accountStatuses.set(
          accountId,
          makeDisabledAccountStatus(
            accountId,
            binding,
            this.accountStatuses.get(accountId)?.lastSyncedAt ??
              state?.accounts[accountId]?.lastSyncedAt ??
              null,
            outboxCounts.get(accountId) ?? 0
          )
        )
        return this.emitStatus()
      }

      this.clearAccountDebounce(accountId)
      this.clearAccountBackoff(accountId)
      this.accountNextRetryAtMs.delete(accountId)
      await this.startAccountRun(accountId, 'manual')
      return this.getStatus()
    }

    const activeBindings = getActiveBindings(config)
    if (activeBindings.length === 0) {
      return this.refreshConfigStatus()
    }

    const runs = activeBindings.map((binding) => {
      this.clearAccountDebounce(binding.accountId)
      this.clearAccountBackoff(binding.accountId)
      this.accountNextRetryAtMs.delete(binding.accountId)
      return this.startAccountRun(binding.accountId, 'manual')
    })

    await Promise.allSettled(runs)
    return this.getStatus()
  }

  handleLocalMutation(op: EnqueueOutboxInput): void {
    if (this.disposed) return
    const config = this.getConfig()
    const binding = (config.accounts ?? []).find((b) => b.accountId === op.accountId)
    if (!isBindingActive(config, binding)) return

    const remoteId = op.remoteId ?? this.store.getMessage(op.messageId)?.remoteId
    if (!remoteId) return

    this.syncStateStore.enqueueOutbox({
      ...op,
      remoteId
    })

    const msgKey = `${op.accountId}\0${op.messageId}`
    this.accountMutationSeq.set(msgKey, (this.accountMutationSeq.get(msgKey) ?? 0) + 1)

    const outboxCount = this.countPendingOutboxForAccount(op.accountId)
    this.updateAccountStatus(op.accountId, binding, { pendingOutboxCount: outboxCount })

    if (this.activeAccountRuns.has(op.accountId)) {
      this.accountPendingRerun.add(op.accountId)
      return
    }

    const accountStatus = this.accountStatuses.get(op.accountId)
    if (
      !config.autoPushOnChange ||
      accountStatus?.state === 'auth_required' ||
      this.hasActiveBackoff(op.accountId)
    ) {
      return
    }

    this.scheduleAccountDebounce(op.accountId)
  }

  async sendDraft(draftId: string): Promise<{ draft: EmailDraft; sentMessage: EmailMessageDetail }> {
    if (this.sendingDraftIds.has(draftId)) {
      throw new Error(`Draft "${draftId}" is already being sent.`)
    }
    this.sendingDraftIds.add(draftId)

    let transitionedToSending = false
    let remoteSent = false
    let sentAt: string | undefined
    let sentMessageId: string | undefined
    let targetBinding: EmailAccountSyncBinding | null = null

    try {
      const draft = this.store.getDraft(draftId)
      if (!draft) {
        throw new EmailNotFoundError(`Draft not found: ${draftId}`)
      }
      if (draft.status !== 'draft' && draft.status !== 'failed') {
        throw new Error(`Draft "${draftId}" cannot be sent in status "${draft.status}".`)
      }
      if (draft.to.length === 0) {
        throw new EmailValidationError('Draft must have at least one recipient.')
      }

      const config = this.getConfig()
      targetBinding = this.resolveTargetBinding(config, draft.accountId, {
        allowDefaultFallback: draft.accountId === 'default'
      })
      const adapter = this.createAdapter(targetBinding)
      if (!adapter) {
        throw new Error(`Email sync adapter is unavailable for account "${targetBinding.accountId}".`)
      }

      this.store.setDraftStatus(draftId, 'sending', { lastError: null })
      transitionedToSending = true
      this.safeEmitDraftChanged(draftId)

      const replyMeta = this.buildReplyContext({
        replyToMessageId: draft.replyToMessageId,
        threadId: draft.threadId,
        remoteThreadId: draft.remoteThreadId
      })

      const payload: SendEmailPayload = {
        to: draft.to,
        ...(draft.cc.length > 0 ? { cc: draft.cc } : {}),
        ...(draft.bcc.length > 0 ? { bcc: draft.bcc } : {}),
        subject: draft.subject,
        body: draft.body,
        ...(replyMeta.threadId ? { threadId: replyMeta.threadId } : {}),
        ...(replyMeta.remoteThreadId ? { remoteThreadId: replyMeta.remoteThreadId } : {}),
        ...(replyMeta.replyToMessageId ? { replyToMessageId: replyMeta.replyToMessageId } : {}),
        ...(replyMeta.inReplyTo ? { inReplyTo: replyMeta.inReplyTo } : {}),
        ...(replyMeta.references ? { references: replyMeta.references } : {})
      }

      const sendResult = await adapter.sendEmail(payload)
      remoteSent = true
      sentAt = sendResult.sentAt ?? new Date(this.now()).toISOString()

      const sentMessage = this.store.upsertLocalSentMessage({
        accountId: targetBinding.accountId,
        ...(replyMeta.threadId ? { threadId: replyMeta.threadId } : {}),
        ...(sendResult.remoteId ? { remoteId: sendResult.remoteId } : {}),
        ...(sendResult.remoteThreadId ?? replyMeta.remoteThreadId
          ? { remoteThreadId: sendResult.remoteThreadId ?? replyMeta.remoteThreadId }
          : {}),
        to: draft.to,
        ...(draft.cc.length > 0 ? { cc: draft.cc } : {}),
        ...(draft.bcc.length > 0 ? { bcc: draft.bcc } : {}),
        subject: draft.subject,
        textBody: draft.body,
        date: sentAt,
        ...(replyMeta.inReplyTo ? { inReplyTo: replyMeta.inReplyTo } : {}),
        ...(replyMeta.references ? { references: replyMeta.references } : {})
      })
      sentMessageId = sentMessage.id

      const sentDraft = this.store.setDraftStatus(draftId, 'sent', {
        lastError: null,
        sentAt,
        sentMessageId
      })

      this.safeEmitDraftChanged(draftId)
      this.safeEmitDataChanged('send')
      return { draft: sentDraft, sentMessage }
    } catch (err) {
      if (remoteSent) {
        const warning = `Email was sent remotely, but local persistence failed: ${formatErrorMessage(err)}`
        try {
          this.store.setDraftStatus(draftId, 'sent', {
            ...(sentAt ? { sentAt } : {}),
            ...(sentMessageId ? { sentMessageId } : {}),
            lastError: warning
          })
        } catch {
          // Leave draft in non-retryable 'sending' status so a retry cannot double-send.
        }
        this.safeAppendLog({
          level: 'warning',
          action: 'send_local_persist_error',
          ...(targetBinding ? { accountId: targetBinding.accountId } : {}),
          ...(sentMessageId ? { messageId: sentMessageId } : {}),
          message: warning
        })
        this.safeEmitDraftChanged(draftId)
        if (sentMessageId) {
          this.safeEmitDataChanged('send')
        }
        throw err
      }
      if (err instanceof EmailSyncAuthRequiredError && targetBinding) {
        this.markAccountAuthRequired(targetBinding, err)
      }
      if (transitionedToSending) {
        const message = formatErrorMessage(err)
        try {
          this.store.setDraftStatus(draftId, 'failed', { lastError: message })
        } catch {
          // Preserve original error even if status persistence fails.
        }
        this.safeEmitDraftChanged(draftId)
      }
      throw err
    } finally {
      this.sendingDraftIds.delete(draftId)
    }
  }

  async sendDirect(input: SendDirectEmailInput): Promise<EmailMessageDetail> {
    const to = parseAddressList(input.to)
    if (to.length === 0) {
      throw new EmailValidationError('Email must have at least one valid recipient.')
    }
    const cc = parseAddressList(input.cc)
    const bcc = parseAddressList(input.bcc)

    const config = this.getConfig()
    const targetBinding = this.resolveTargetBinding(config, input.accountId, {
      allowDefaultFallback: input.accountId === undefined || input.accountId === 'default'
    })
    const adapter = this.createAdapter(targetBinding)
    if (!adapter) {
      throw new Error(`Email sync adapter is unavailable for account "${targetBinding.accountId}".`)
    }

    const replyMeta = this.buildReplyContext({
      replyToMessageId: input.replyToMessageId,
      threadId: input.threadId,
      remoteThreadId: input.remoteThreadId
    })

    const payload: SendEmailPayload = {
      to,
      ...(cc.length > 0 ? { cc } : {}),
      ...(bcc.length > 0 ? { bcc } : {}),
      subject: typeof input.subject === 'string' ? input.subject : '',
      body: typeof input.body === 'string' ? input.body : '',
      ...(replyMeta.threadId ? { threadId: replyMeta.threadId } : {}),
      ...(replyMeta.remoteThreadId ? { remoteThreadId: replyMeta.remoteThreadId } : {}),
      ...(replyMeta.replyToMessageId ? { replyToMessageId: replyMeta.replyToMessageId } : {}),
      ...(replyMeta.inReplyTo ? { inReplyTo: replyMeta.inReplyTo } : {}),
      ...(replyMeta.references ? { references: replyMeta.references } : {})
    }

    try {
      const sendResult = await adapter.sendEmail(payload)
      const sentAt = sendResult.sentAt ?? new Date(this.now()).toISOString()

      const sentMessage = this.store.upsertLocalSentMessage({
        accountId: targetBinding.accountId,
        ...(replyMeta.threadId ? { threadId: replyMeta.threadId } : {}),
        ...(sendResult.remoteId ? { remoteId: sendResult.remoteId } : {}),
        ...(sendResult.remoteThreadId ?? replyMeta.remoteThreadId
          ? { remoteThreadId: sendResult.remoteThreadId ?? replyMeta.remoteThreadId }
          : {}),
        to,
        ...(cc.length > 0 ? { cc } : {}),
        ...(bcc.length > 0 ? { bcc } : {}),
        subject: payload.subject,
        textBody: payload.body,
        date: sentAt,
        ...(replyMeta.inReplyTo ? { inReplyTo: replyMeta.inReplyTo } : {}),
        ...(replyMeta.references ? { references: replyMeta.references } : {})
      })

      this.safeEmitDataChanged('send')
      return sentMessage
    } catch (err) {
      if (err instanceof EmailSyncAuthRequiredError) {
        this.markAccountAuthRequired(targetBinding, err)
      }
      throw err
    }
  }

  async searchRemote(params: {
    query: string
    accountId?: string
    limit?: number
  }): Promise<EmailMessageSummary[]> {
    const query = typeof params.query === 'string' ? params.query.trim() : ''
    if (!query) return []

    const config = this.getConfig()
    let bindings: EmailAccountSyncBinding[]
    if (params.accountId !== undefined) {
      bindings = [
        this.resolveTargetBinding(config, params.accountId, {
          allowDefaultFallback: false
        })
      ]
    } else {
      bindings = getActiveBindings(config)
      if (bindings.length === 0) return []
    }

    const limit =
      params.limit !== undefined && Number.isFinite(params.limit) && params.limit > 0
        ? Math.floor(params.limit)
        : DEFAULT_SEARCH_LIMIT

    const results: EmailMessageSummary[] = []
    let dataChanged = false
    let firstError: unknown = null
    let succeededCount = 0

    await Promise.all(
      bindings.map(async (binding) => {
        try {
          const adapter = this.createAdapter(binding)
          if (!adapter) {
            throw new Error(`Email sync adapter is unavailable for account "${binding.accountId}".`)
          }

          const matches = await adapter.searchMessages(query, limit)
          for (const record of matches) {
            const hydrated = await this.hydrateRecordIfNeeded(binding.accountId, adapter, record)
            const pendingIds = this.getPendingOutboxMessageIds(binding.accountId)
            const existing = this.store.findMessageByRemoteId(binding.accountId, hydrated.remoteId)
            const preserveLocalFlags = existing ? pendingIds.has(existing.id) : false
            const upserted = this.store.upsertRemoteMessage(binding.accountId, hydrated, {
              skipBodyWriteIfExists: true,
              preserveLocalFlags
            })
            if (upserted.created || upserted.updated) {
              dataChanged = true
            }
            results.push(upserted.message)
          }
          succeededCount++
        } catch (err) {
          if (firstError === null) firstError = err
          if (err instanceof EmailSyncAuthRequiredError) {
            this.markAccountAuthRequired(binding, err)
          } else {
            this.safeAppendLog({
              level: 'error',
              action: 'search_error',
              accountId: binding.accountId,
              message: formatErrorMessage(err)
            })
          }
        }
      })
    )

    if (dataChanged) {
      this.safeEmitDataChanged('search')
    }

    if (succeededCount === 0 && firstError !== null) {
      throw firstError
    }

    results.sort((a, b) => {
      const diff = toTimestampMs(b.date) - toTimestampMs(a.date)
      return diff !== 0 ? diff : b.id.localeCompare(a.id)
    })

    return results.slice(0, limit)
  }

  dispose(): void {
    this.disposed = true
    this.stopPolling()
    for (const accountId of Array.from(this.accountDebounceTimers.keys())) {
      this.clearAccountDebounce(accountId)
    }
    for (const accountId of Array.from(this.accountBackoffTimers.keys())) {
      this.clearAccountBackoff(accountId)
    }
    this.accountPendingRerun.clear()
    this.accountMutationSeq.clear()
    this.accountNextRetryAtMs.clear()
  }

  // ===========================================================================
  // Internal Per-Account Execution
  // ===========================================================================

  private startAccountRun(
    accountId: string,
    _trigger: 'manual' | 'debounce' | 'poll' | 'backoff'
  ): Promise<AccountSyncStatus> {
    const existing = this.activeAccountRuns.get(accountId)
    if (existing) {
      return existing
    }

    const runPromise = (async () => {
      let lastStatus = await this.executeAccountSyncCycle(accountId)
      while (
        this.accountPendingRerun.has(accountId) &&
        !this.disposed &&
        lastStatus.state === 'idle' &&
        this.countPendingOutboxForAccount(accountId) > 0
      ) {
        this.accountPendingRerun.delete(accountId)
        lastStatus = await this.executeAccountSyncCycle(accountId)
      }
      this.accountPendingRerun.delete(accountId)
      return lastStatus
    })()

    const clearRun = (): void => {
      if (this.activeAccountRuns.get(accountId) === runPromise) {
        this.activeAccountRuns.delete(accountId)
      }
    }
    this.activeAccountRuns.set(accountId, runPromise)
    runPromise.then(clearRun, clearRun)
    return runPromise
  }

  private async executeAccountSyncCycle(accountId: string): Promise<AccountSyncStatus> {
    const config = this.getConfig()
    const binding = (config.accounts ?? []).find((b) => b.accountId === accountId)
    if (!isBindingActive(config, binding)) {
      this.clearAccountDebounce(accountId)
      this.clearAccountBackoff(accountId)
      this.accountNextRetryAtMs.delete(accountId)
      const disabledStatus = makeDisabledAccountStatus(
        accountId,
        binding,
        this.accountStatuses.get(accountId)?.lastSyncedAt ??
          this.safeReadState()?.accounts[accountId]?.lastSyncedAt ??
          null,
        this.countPendingOutboxForAccount(accountId)
      )
      this.accountStatuses.set(accountId, disabledStatus)
      this.emitStatus()
      return cloneAccountStatus(disabledStatus)
    }

    const startedAtMs = this.now()
    let dataChanged = false
    let failingOutboxOpId: string | null = null

    this.updateAccountStatus(accountId, binding, {
      state: 'syncing',
      enabled: true,
      serverName: binding.serverName,
      resolvedPreset: resolvePreset(binding),
      toolkit: binding.toolkit ?? null,
      lastError: null,
      authLayer: null,
      connectUrl: null,
      nextRetryAt: null,
      pendingOutboxCount: this.countPendingOutboxForAccount(accountId)
    })

    try {
      const adapter = this.createAdapter(binding)
      if (!adapter) {
        throw new Error(`Email sync adapter is unavailable for account "${accountId}".`)
      }

      // 1. Full-window metadata reconciliation + selective body hydration.
      const pullOutcome = await this.pullPhase(config, binding, adapter)
      if (pullOutcome.dataChanged) {
        dataChanged = true
      }

      // 2. Push pending local mutations from outbox in FIFO order.
      await this.pushPhase(binding, adapter, (opId) => {
        failingOutboxOpId = opId
      })

      const finishedAtIso = new Date(this.now()).toISOString()

      // 3. Persist cursor/timestamp without discarding fields not returned by the adapter.
      this.syncStateStore.mutate((state) => {
        const current = state.accounts[accountId] ?? { accountId }
        current.accountId = accountId
        current.lastSyncedAt = finishedAtIso
        if (pullOutcome.result.nextCursor !== undefined) {
          current.cursor = pullOutcome.result.nextCursor
        }
        if (pullOutcome.result.nextHistoryId !== undefined) {
          current.historyId = pullOutcome.result.nextHistoryId
        }
        if (pullOutcome.result.nextDeltaLink !== undefined) {
          current.deltaLink = pullOutcome.result.nextDeltaLink
        }
        state.accounts[accountId] = current
      })

      // 4. Update persisted account record metadata if it exists in accounts.json.
      await this.updatePersistedAccountMetadata(binding, adapter, finishedAtIso)

      this.safeAppendLog({
        level: 'info',
        action: 'sync_complete',
        accountId,
        message: `Synced ${pullOutcome.result.messages.length} message${pullOutcome.result.messages.length === 1 ? '' : 's'} (${pullOutcome.createdCount} new, ${pullOutcome.updatedCount} updated).`,
        details: {
          pulled: pullOutcome.result.messages.length,
          created: pullOutcome.createdCount,
          updated: pullOutcome.updatedCount
        }
      })

      this.resetAccountBackoff(accountId)
      const status = this.updateAccountStatus(accountId, binding, {
        state: 'idle',
        enabled: true,
        serverName: binding.serverName,
        resolvedPreset: resolvePreset(binding),
        toolkit: binding.toolkit ?? null,
        lastSyncedAt: finishedAtIso,
        lastError: null,
        authLayer: null,
        connectUrl: null,
        nextRetryAt: null,
        pendingOutboxCount: this.countPendingOutboxForAccount(accountId)
      })

      if (dataChanged) {
        this.safeEmitDataChanged('sync')
      }
      return status
    } catch (err) {
      if (dataChanged) {
        this.safeEmitDataChanged('sync')
      }

      if (err instanceof EmailSyncAuthRequiredError) {
        return this.markAccountAuthRequired(binding, err)
      }

      const finishedAtMs = this.now()
      const message = formatErrorMessage(err)

      if (failingOutboxOpId !== null) {
        const failedId = failingOutboxOpId
        try {
          this.syncStateStore.mutate((state) => {
            const op = state.outbox.find((entry) => entry.id === failedId)
            if (op) {
              op.attempts += 1
              op.lastError = message
              op.updatedAt = new Date(finishedAtMs).toISOString()
            }
          })
        } catch {
          // Never mask original sync error if sync-state.json write fails.
        }
      }

      const failures = (this.accountFailures.get(accountId) ?? 0) + 1
      this.accountFailures.set(accountId, failures)
      const delayMs = BACKOFF_DELAYS_MS[Math.min(failures - 1, BACKOFF_DELAYS_MS.length - 1)]
      const retryAtMs = Math.max(startedAtMs, finishedAtMs) + delayMs
      this.accountNextRetryAtMs.set(accountId, retryAtMs)
      const nextRetryAt = new Date(retryAtMs).toISOString()

      this.safeAppendLog({
        level: 'error',
        action: 'sync_error',
        accountId,
        message,
        details: {
          retryDelayMs: delayMs,
          consecutiveFailures: failures
        }
      })

      if (!this.disposed) {
        this.scheduleAccountBackoff(accountId, delayMs)
      }

      return this.updateAccountStatus(accountId, binding, {
        state: 'error',
        enabled: true,
        serverName: binding.serverName,
        resolvedPreset: resolvePreset(binding),
        toolkit: binding.toolkit ?? null,
        lastError: message,
        authLayer: null,
        connectUrl: null,
        nextRetryAt,
        pendingOutboxCount: this.countPendingOutboxForAccount(accountId)
      })
    }
  }

  private async pullPhase(
    config: EmailSyncSettings,
    binding: EmailAccountSyncBinding,
    adapter: EmailSyncAdapter
  ): Promise<{
    result: EmailPullMessagesResult
    dataChanged: boolean
    createdCount: number
    updatedCount: number
  }> {
    const accountId = binding.accountId
    const lookbackDays =
      Number.isFinite(config.lookbackDays) && config.lookbackDays >= 0
        ? config.lookbackDays === 0
          ? undefined
          : config.lookbackDays
        : DEFAULT_LOOKBACK_DAYS
    const maxMessages =
      Number.isFinite(config.maxMessagesPerAccount) && config.maxMessagesPerAccount > 0
        ? Math.floor(config.maxMessagesPerAccount)
        : DEFAULT_MAX_MESSAGES

    const shouldHydrateInvokedFor = new Set<string>()
    const shouldHydrate = (record: RemoteMessageRecord): boolean => {
      shouldHydrateInvokedFor.add(record.remoteId)
      return this.needsBodyHydration(accountId, record.remoteId)
    }

    let pullResult = await adapter.pullMessages({
      maxMessages,
      ...(lookbackDays !== undefined ? { lookbackDays } : {}),
      hydrateBodies: true,
      shouldHydrate
    })

    if (pullResult.fullSyncRequired) {
      this.syncStateStore.mutate((state) => {
        const current = state.accounts[accountId]
        if (!current) return
        delete current.cursor
        delete current.historyId
        delete current.deltaLink
      })
      this.safeAppendLog({
        level: 'info',
        action: 'full_sync_reset',
        accountId,
        message: `Sync cursor expired for account "${accountId}"; running full-window pull.`
      })
      shouldHydrateInvokedFor.clear()
      pullResult = await adapter.pullMessages({
        maxMessages,
        ...(lookbackDays !== undefined ? { lookbackDays } : {}),
        hydrateBodies: true,
        shouldHydrate
      })
      if (pullResult.fullSyncRequired) {
        throw new Error(`Account "${accountId}" continued to require full sync after reset.`)
      }
    }

    let dataChanged = false
    let createdCount = 0
    let updatedCount = 0
    for (const record of pullResult.messages) {
      let hydrated = record
      const hasBody = hydrated.textBody !== undefined || hydrated.htmlBody !== undefined
      if (
        !hasBody &&
        !shouldHydrateInvokedFor.has(hydrated.remoteId) &&
        this.needsBodyHydration(accountId, hydrated.remoteId)
      ) {
        const detail = await adapter.getMessage(hydrated.remoteId)
        if (detail) {
          hydrated = mergeRemoteMessage(hydrated, detail)
        }
      }

      // Re-read outbox right before upsert so mutations queued while pull was in flight win.
      const pendingMessageIds = this.getPendingOutboxMessageIds(accountId)
      const existing = this.store.findMessageByRemoteId(accountId, hydrated.remoteId)
      const preserveLocalFlags = existing ? pendingMessageIds.has(existing.id) : false

      const upserted = this.store.upsertRemoteMessage(accountId, hydrated, {
        skipBodyWriteIfExists: true,
        preserveLocalFlags
      })
      if (upserted.created) {
        createdCount++
        dataChanged = true
      } else if (upserted.updated) {
        updatedCount++
        dataChanged = true
      }
    }

    return { result: pullResult, dataChanged, createdCount, updatedCount }
  }

  private async pushPhase(
    binding: EmailAccountSyncBinding,
    adapter: EmailSyncAdapter,
    setFailingOpId: (opId: string | null) => void
  ): Promise<void> {
    const accountId = binding.accountId
    const outboxSnapshot = this.syncStateStore
      .read()
      .outbox.filter((entry) => entry.accountId === accountId)

    for (const op of outboxSnapshot) {
      const remoteId = op.remoteId ?? this.store.getMessage(op.messageId)?.remoteId
      if (!remoteId) {
        this.syncStateStore.mutate((state) => {
          state.outbox = state.outbox.filter((entry) => entry.id !== op.id)
        })
        continue
      }

      const msgKey = `${accountId}\0${op.messageId}`
      const seqBefore = this.accountMutationSeq.get(msgKey) ?? 0
      setFailingOpId(op.id)

      const remoteThreadId =
        op.remoteThreadId ?? this.store.getMessage(op.messageId)?.remoteThreadId
      const threadPatch = remoteThreadId ? { remoteThreadId } : {}

      switch (op.kind) {
        case 'markRead':
          if (op.payload?.isRead !== undefined) {
            await adapter.modifyMessage(remoteId, { isRead: op.payload.isRead, ...threadPatch })
          }
          break
        case 'toggleStar':
          if (op.payload?.isStarred !== undefined) {
            await adapter.modifyMessage(remoteId, {
              isStarred: op.payload.isStarred,
              ...threadPatch
            })
          }
          break
        case 'moveFolder':
          if (op.payload?.folder === 'trash') {
            await adapter.trashMessage(remoteId)
          } else if (op.payload?.folder) {
            await adapter.modifyMessage(remoteId, {
              folder: op.payload.folder,
              ...threadPatch
            })
          }
          break
        case 'trash':
          await adapter.trashMessage(remoteId)
          break
      }

      const keptForFollowUp = this.completeOutboxOp(op, msgKey, seqBefore)
      if (keptForFollowUp) {
        this.accountPendingRerun.add(accountId)
      }
      setFailingOpId(null)
    }
  }

  private completeOutboxOp(op: EmailOutboxOp, msgKey: string, seqBefore: number): boolean {
    let keptForFollowUp = false
    this.syncStateStore.mutate((state) => {
      const idx = state.outbox.findIndex((entry) => entry.id === op.id)
      if (idx === -1) return

      const current = state.outbox[idx]
      const modifiedDuringPush =
        current.updatedAt !== op.updatedAt ||
        (this.accountMutationSeq.get(msgKey) ?? 0) !== seqBefore

      if (modifiedDuringPush) {
        keptForFollowUp = true
        return
      }
      state.outbox.splice(idx, 1)
    })
    return keptForFollowUp
  }

  private async updatePersistedAccountMetadata(
    binding: EmailAccountSyncBinding,
    adapter: EmailSyncAdapter,
    lastSyncedAt: string
  ): Promise<void> {
    const persisted = this.store.getAccount(binding.accountId)
    if (!persisted) return

    const patch: {
      lastSyncedAt: string
      resolvedPreset?: McpEmailPresetId
      email?: string
    } = { lastSyncedAt }

    const resolved = resolvePreset(binding)
    if (resolved) {
      patch.resolvedPreset = resolved
    }

    if (!persisted.email) {
      try {
        const profile = await adapter.getProfile()
        if (profile?.email && profile.email.trim()) {
          patch.email = profile.email.trim()
        }
      } catch (err) {
        if (err instanceof EmailSyncAuthRequiredError) throw err
        // Missing/unsupported getProfile must not fail an otherwise healthy sync.
      }
    }

    this.store.updateAccount(binding.accountId, patch)
  }

  private markAccountAuthRequired(
    binding: EmailAccountSyncBinding,
    err: EmailSyncAuthRequiredError
  ): AccountSyncStatus {
    const accountId = binding.accountId
    this.clearAccountDebounce(accountId)
    this.resetAccountBackoff(accountId)

    this.safeAppendLog({
      level: 'error',
      action: 'auth_required',
      accountId,
      message: err.message,
      details: {
        layer: err.layer,
        ...(err.connectUrl ? { connectUrl: err.connectUrl } : {})
      }
    })

    return this.updateAccountStatus(accountId, binding, {
      state: 'auth_required',
      enabled: true,
      serverName: binding.serverName,
      resolvedPreset: resolvePreset(binding),
      toolkit: binding.toolkit ?? null,
      lastError: err.message,
      authLayer: err.layer,
      connectUrl: err.connectUrl ?? null,
      nextRetryAt: null,
      pendingOutboxCount: this.countPendingOutboxForAccount(accountId)
    })
  }

  // ===========================================================================
  // Internal Helpers
  // ===========================================================================

  private resolveTargetBinding(
    config: EmailSyncSettings,
    accountId: string | undefined,
    options: { allowDefaultFallback: boolean }
  ): EmailAccountSyncBinding {
    if (!config.enabled) {
      throw new Error('Email sync is disabled. Enable email sync in Settings → Email first.')
    }

    const bindings = Array.isArray(config.accounts) ? config.accounts : []
    if (accountId !== undefined) {
      const exact = bindings.find((b) => b.accountId === accountId)
      if (exact) {
        if (!isBindingActive(config, exact)) {
          throw new Error(`Email account "${accountId}" is not enabled for sync.`)
        }
        return exact
      }
      if (!options.allowDefaultFallback) {
        throw new Error(`No sync binding configured for email account "${accountId}".`)
      }
    }

    const active = getActiveBindings(config)
    if (active.length === 0) {
      throw new Error('No enabled email sync account is configured.')
    }

    const persistedDefault = this.store.listAccounts().find((acc) => acc.isDefault)
    if (persistedDefault) {
      const defaultBinding = active.find((b) => b.accountId === persistedDefault.id)
      if (defaultBinding) return defaultBinding
    }

    return active[0]
  }

  private buildReplyContext(params: {
    replyToMessageId?: string
    threadId?: string
    remoteThreadId?: string
  }): {
    threadId?: string
    remoteThreadId?: string
    replyToMessageId?: string
    inReplyTo?: string
    references?: string[]
  } {
    const repliedMsg = params.replyToMessageId
      ? this.store.getMessage(params.replyToMessageId)
      : null
    const threadId = params.threadId ?? repliedMsg?.threadId
    const remoteThreadId = params.remoteThreadId ?? repliedMsg?.remoteThreadId
    const replyToMessageId = repliedMsg ? repliedMsg.remoteId : params.replyToMessageId
    const inReplyTo = repliedMsg?.messageIdHeader
    const references = repliedMsg?.messageIdHeader
      ? [...(repliedMsg.references ?? []), repliedMsg.messageIdHeader]
      : undefined

    return {
      ...(threadId ? { threadId } : {}),
      ...(remoteThreadId ? { remoteThreadId } : {}),
      ...(replyToMessageId ? { replyToMessageId } : {}),
      ...(inReplyTo ? { inReplyTo } : {}),
      ...(references ? { references } : {})
    }
  }

  private needsBodyHydration(accountId: string, remoteId: string): boolean {
    const existing = this.store.findMessageByRemoteId(accountId, remoteId)
    if (!existing) return true
    return !this.store.hasMessageBody(accountId, existing.id)
  }

  private async hydrateRecordIfNeeded(
    accountId: string,
    adapter: EmailSyncAdapter,
    record: RemoteMessageRecord
  ): Promise<RemoteMessageRecord> {
    const hasBody = record.textBody !== undefined || record.htmlBody !== undefined
    if (hasBody) return record
    if (!this.needsBodyHydration(accountId, record.remoteId)) return record
    const detail = await adapter.getMessage(record.remoteId)
    return detail ? mergeRemoteMessage(record, detail) : record
  }

  private getPendingOutboxMessageIds(accountId: string): Set<string> {
    const ids = new Set<string>()
    const state = this.safeReadState()
    if (!state) return ids
    for (const op of state.outbox) {
      if (op.accountId === accountId) {
        ids.add(op.messageId)
      }
    }
    return ids
  }

  private countPendingOutboxForAccount(accountId: string): number {
    const state = this.safeReadState()
    if (!state) return 0
    let count = 0
    for (const op of state.outbox) {
      if (op.accountId === accountId) count++
    }
    return count
  }

  private safeReadState(): EmailSyncStateFile | null {
    try {
      return this.syncStateStore.read()
    } catch {
      return null
    }
  }

  private safeAppendLog(entry: Parameters<SyncStateStore['appendLog']>[0]): void {
    try {
      this.syncStateStore.appendLog(entry)
    } catch {
      // Never mask sync error handling if sync-state.json is unreadable.
    }
  }

  private hasActiveBackoff(accountId: string): boolean {
    const nextRetryAt = this.accountNextRetryAtMs.get(accountId)
    return nextRetryAt !== undefined && this.now() < nextRetryAt
  }

  private clearAccountDebounce(accountId: string): void {
    const timer = this.accountDebounceTimers.get(accountId)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.accountDebounceTimers.delete(accountId)
    }
  }

  private clearAccountBackoff(accountId: string): void {
    const timer = this.accountBackoffTimers.get(accountId)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.accountBackoffTimers.delete(accountId)
    }
  }

  private resetAccountBackoff(accountId: string): void {
    this.clearAccountBackoff(accountId)
    this.accountFailures.delete(accountId)
    this.accountNextRetryAtMs.delete(accountId)
  }

  private clearPollTimer(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
  }

  private scheduleAccountDebounce(accountId: string): void {
    this.clearAccountDebounce(accountId)
    const timer = setTimeout(() => {
      this.accountDebounceTimers.delete(accountId)
      if (this.disposed) return
      const status = this.accountStatuses.get(accountId)
      if (status?.state === 'auth_required' || this.hasActiveBackoff(accountId)) {
        return
      }
      if (this.activeAccountRuns.has(accountId)) {
        this.accountPendingRerun.add(accountId)
        return
      }
      void this.startAccountRun(accountId, 'debounce')
    }, this.debounceMs)
    this.accountDebounceTimers.set(accountId, timer)
    unrefTimer(timer)
  }

  private scheduleAccountBackoff(accountId: string, delayMs: number): void {
    this.clearAccountBackoff(accountId)
    const timer = setTimeout(() => {
      this.accountBackoffTimers.delete(accountId)
      this.accountNextRetryAtMs.delete(accountId)
      if (this.disposed || this.activeAccountRuns.has(accountId)) return
      const status = this.accountStatuses.get(accountId)
      if (status?.state === 'auth_required') return
      const config = this.getConfig()
      const binding = (config.accounts ?? []).find((b) => b.accountId === accountId)
      if (!isBindingActive(config, binding)) return
      void this.startAccountRun(accountId, 'backoff')
    }, delayMs)
    this.accountBackoffTimers.set(accountId, timer)
    unrefTimer(timer)
  }

  private updateAccountStatus(
    accountId: string,
    binding: EmailAccountSyncBinding | undefined,
    patch: Partial<AccountSyncStatus>
  ): AccountSyncStatus {
    const prev = this.accountStatuses.get(accountId) ?? {
      accountId,
      state: 'disabled' as const,
      enabled: Boolean(binding?.enabled),
      serverName: binding?.serverName || null,
      resolvedPreset: resolvePreset(binding),
      toolkit: binding?.toolkit ?? null,
      lastSyncedAt: null,
      lastError: null,
      authLayer: null,
      connectUrl: null,
      nextRetryAt: null,
      pendingOutboxCount: 0
    }
    const next: AccountSyncStatus = {
      ...prev,
      ...patch,
      accountId
    }
    this.accountStatuses.set(accountId, next)
    this.emitStatus()
    return cloneAccountStatus(next)
  }

  private emitStatus(): EmailSyncStatusSnapshot {
    const snapshot = this.getStatus()
    if (!this.disposed) {
      this.onStatusChanged?.(snapshot)
    }
    return snapshot
  }

  private safeEmitDataChanged(reason?: string): void {
    if (!this.disposed) {
      this.onDataChanged?.(reason)
    }
  }

  private safeEmitDraftChanged(draftId?: string): void {
    if (!this.disposed) {
      this.onDraftChanged?.(draftId)
    }
  }
}
