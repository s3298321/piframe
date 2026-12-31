/**
 * Two-way `CalendarSyncEngine` coordinating local `CalendarStore`,
 * non-committed `SyncStateStore`, and a pluggable `CalendarSyncAdapter`.
 *
 * Pure TypeScript using `../store`, `../sync-state-store`, `./types`, and `../../shared/*`
 * (zero runtime dependencies).
 */

import { MS_PER_DAY } from '../../shared/dates'
import type {
  CalendarConflictPolicy,
  CalendarEvent,
  CalendarEventRemoteMeta,
  CalendarLinkedCalendar,
  CalendarSyncDirection,
  CalendarSyncSettings,
  CalendarSyncStateFile,
  CalendarSyncStatusSnapshot,
  CalendarSyncSummary,
  CalendarTombstone,
  OutboxOperation,
  RemoteEventRecord
} from '../../shared/types'
import type { CalendarStore } from '../store'
import type { SyncStateStore } from '../sync-state-store'
import { CalendarSyncAuthRequiredError, type CalendarSyncAdapter } from './types'

const DEFAULT_DEBOUNCE_MS = 400
const DEFAULT_LOOKBACK_DAYS = 90
const DEFAULT_LOOKAHEAD_DAYS = 365
const UPDATED_MIN_OVERLAP_MS = 60_000
const BACKOFF_DELAYS_MS = [30_000, 60_000, 120_000, 300_000] as const

export interface CalendarSyncMutation {
  localCalendarId: string
  localEventId: string
  action: 'create' | 'update' | 'delete'
  remoteCalendarId?: string
  remoteEventId?: string
}

export interface CalendarSyncEngineOptions {
  store: CalendarStore
  syncStateStore: SyncStateStore
  getConfig: () => CalendarSyncSettings
  createAdapter: (config: CalendarSyncSettings) => CalendarSyncAdapter | null
  onDataChanged: (reason?: string) => void
  onStatusChanged: (status: CalendarSyncStatusSnapshot) => void
  debounceMs?: number
  now?: () => number
}

function cloneStatus(status: CalendarSyncStatusSnapshot): CalendarSyncStatusSnapshot {
  return {
    ...status,
    ...(status.lastSummary ? { lastSummary: { ...status.lastSummary } } : {})
  }
}

function getEffectiveDirection(
  link: CalendarLinkedCalendar,
  config: CalendarSyncSettings
): CalendarSyncDirection {
  return link.direction ?? config.direction
}

function getActiveLinks(config: CalendarSyncSettings): CalendarLinkedCalendar[] {
  if (!Array.isArray(config.linkedCalendars)) return []
  return config.linkedCalendars.filter(
    (link) => link.enabled && Boolean(link.localCalendarId) && Boolean(link.remoteCalendarId)
  )
}

function getLatestLastSyncedAt(map: Record<string, string>): string | null {
  let latestMs = Number.NEGATIVE_INFINITY
  let latestIso: string | null = null
  for (const value of Object.values(map)) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed > latestMs) {
      latestMs = parsed
      latestIso = value
    }
  }
  return latestIso
}

function resolvePreset(config: CalendarSyncSettings) {
  return config.preset === 'auto' ? null : config.preset
}

function parseOptionalMs(value?: string): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function resolveConflictWinner(
  policy: CalendarConflictPolicy,
  localUpdatedAt?: string,
  remoteUpdatedAt?: string
): 'local' | 'remote' {
  if (policy === 'prefer-remote') return 'remote'
  if (policy === 'prefer-local') return 'local'
  const localMs = parseOptionalMs(localUpdatedAt)
  const remoteMs = parseOptionalMs(remoteUpdatedAt)
  if (localMs !== null && remoteMs !== null) {
    return localMs > remoteMs ? 'local' : 'remote'
  }
  if (localMs !== null && remoteMs === null) return 'local'
  return 'remote'
}

function hasUnchangedRemoteMarker(
  localRemote: CalendarEventRemoteMeta | undefined,
  remote: RemoteEventRecord
): boolean {
  if (!localRemote) return false
  if (localRemote.etag && remote.etag) {
    return localRemote.etag === remote.etag
  }
  if (localRemote.updatedAt && remote.updatedAt) {
    return localRemote.updatedAt === remote.updatedAt
  }
  return false
}

function isIdenticalRemoteContent(
  localEvent: CalendarEvent,
  remote: RemoteEventRecord
): boolean {
  if (!hasUnchangedRemoteMarker(localEvent.remote, remote)) return false
  const remoteTitle = remote.title && remote.title.trim().length > 0 ? remote.title : '(No title)'
  if (localEvent.title !== remoteTitle) return false
  if (localEvent.start !== remote.start || localEvent.end !== remote.end) return false
  if (localEvent.allDay !== remote.allDay) return false
  if (remote.description !== undefined && localEvent.description !== remote.description) return false
  if (remote.location !== undefined && localEvent.location !== remote.location) return false
  if (remote.status !== undefined && localEvent.status !== remote.status) return false
  return true
}

function buildRemoteMeta(
  serverName: string,
  remoteCalendarId: string,
  remote: RemoteEventRecord,
  syncedAt: string
): CalendarEventRemoteMeta {
  return {
    serverName,
    calendarId: remote.calendarId || remoteCalendarId,
    eventId: remote.remoteId,
    ...(remote.iCalUid !== undefined ? { iCalUid: remote.iCalUid } : {}),
    ...(remote.etag !== undefined ? { etag: remote.etag } : {}),
    ...(remote.htmlLink !== undefined ? { htmlLink: remote.htmlLink } : {}),
    ...(remote.recurringEventId !== undefined ? { recurringEventId: remote.recurringEventId } : {}),
    ...(remote.updatedAt !== undefined ? { updatedAt: remote.updatedAt } : {}),
    syncedAt
  }
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message
  if (typeof err === 'string' && err.trim().length > 0) return err
  return 'Unknown calendar sync error'
}

export class CalendarSyncEngine {
  private readonly store: CalendarStore
  private readonly syncStateStore: SyncStateStore
  private readonly getConfig: () => CalendarSyncSettings
  private readonly createAdapter: (config: CalendarSyncSettings) => CalendarSyncAdapter | null
  private readonly onDataChanged: (reason?: string) => void
  private readonly onStatusChanged: (status: CalendarSyncStatusSnapshot) => void
  private readonly debounceMs: number
  private readonly now: () => number

  private status: CalendarSyncStatusSnapshot
  private activeRun: Promise<CalendarSyncStatusSnapshot> | null = null
  private pendingRerunEventIds = new Set<string>()
  private pollingEnabled = false
  private disposed = false

  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private backoffTimer: ReturnType<typeof setTimeout> | null = null
  private consecutiveFailures = 0
  private nextRetryAtMs: number | null = null
  private mutationSeq = new Map<string, number>()
  private selfPushedRemoteMarkers = new Map<string, CalendarEventRemoteMeta>()

  constructor(options: CalendarSyncEngineOptions) {
    this.store = options.store
    this.syncStateStore = options.syncStateStore
    this.getConfig = options.getConfig
    this.createAdapter = options.createAdapter
    this.onDataChanged = options.onDataChanged
    this.onStatusChanged = options.onStatusChanged
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS
    this.now = options.now ?? (() => Date.now())

    const config = this.getConfig()
    let state: CalendarSyncStateFile | null = null
    try {
      state = this.syncStateStore.read()
    } catch {
      state = null
    }
    const active = Boolean(config.enabled && config.serverName)
    const activeLinks = getActiveLinks(config)
    this.status = {
      state: active ? 'idle' : 'disabled',
      enabled: Boolean(config.enabled),
      serverName: config.serverName ?? null,
      resolvedPreset: resolvePreset(config),
      lastSyncedAt: state ? getLatestLastSyncedAt(state.lastSyncedAtByCalendar) : null,
      lastError: null,
      authLayer: null,
      connectUrl: null,
      nextRetryAt: null,
      pendingOutboxCount: state ? state.outbox.length : 0,
      linkedCalendarCount: activeLinks.length,
      lastSummary: null
    }
  }

  getStatus(): CalendarSyncStatusSnapshot {
    return cloneStatus(this.status)
  }

  refreshConfigStatus(): CalendarSyncStatusSnapshot {
    const config = this.getConfig()
    const serverName = config.serverName ?? null
    const serverChanged = serverName !== this.status.serverName
    const linkedCalendarCount = getActiveLinks(config).length

    if (serverChanged) {
      this.consecutiveFailures = 0
      this.nextRetryAtMs = null
      this.clearBackoffTimer()
    }

    if (!config.enabled || !serverName) {
      this.stopPolling()
      this.clearDebounceTimer()
      return this.updateStatus({
        state: 'disabled',
        enabled: Boolean(config.enabled),
        serverName,
        resolvedPreset: resolvePreset(config),
        lastError: null,
        authLayer: null,
        connectUrl: null,
        nextRetryAt: null,
        linkedCalendarCount
      })
    }

    const nextState =
      this.status.state === 'disabled'
        ? this.activeRun
          ? 'syncing'
          : 'idle'
        : serverChanged && (this.status.state === 'auth_required' || this.status.state === 'error')
          ? this.activeRun
            ? 'syncing'
            : 'idle'
          : this.status.state

    const clearErrors =
      serverChanged || (this.status.state === 'disabled' && nextState === 'idle')

    return this.updateStatus({
      state: nextState,
      enabled: true,
      serverName,
      resolvedPreset: resolvePreset(config),
      linkedCalendarCount,
      ...(clearErrors
        ? { lastError: null, authLayer: null, connectUrl: null, nextRetryAt: null }
        : {})
    })
  }

  syncPendingOutboxCount(): void {
    try {
      const count = this.syncStateStore.read().outbox.length
      if (count !== this.status.pendingOutboxCount) {
        this.updateStatus({ pendingOutboxCount: count })
      }
    } catch {
      // Ignore unreadable sync-state.json during best-effort count refresh.
    }
  }

  handleLocalMutation(mutation: CalendarSyncMutation): void {
    if (this.disposed) return
    const config = this.getConfig()
    if (!config.enabled || !config.serverName) return

    const link = getActiveLinks(config).find(
      (candidate) => candidate.localCalendarId === mutation.localCalendarId
    )
    if (!link) return
    if (getEffectiveDirection(link, config) === 'pull-only') return

    const remoteCalendarId = mutation.remoteCalendarId ?? link.remoteCalendarId

    if (mutation.action === 'delete') {
      const state = this.syncStateStore.read()
      const existingOp = state.outbox.find((op) => op.eventId === mutation.localEventId)
      const tombstone =
        !mutation.remoteEventId && !existingOp?.remoteEventId
          ? this.store.listTombstones().find((entry) => entry.id === mutation.localEventId)
          : undefined
      const remoteEventId =
        mutation.remoteEventId ?? existingOp?.remoteEventId ?? tombstone?.remote?.eventId

      if (!remoteEventId && !existingOp) {
        return
      }

      this.syncStateStore.enqueueOutbox({
        kind: 'delete',
        eventId: mutation.localEventId,
        calendarId: mutation.localCalendarId,
        remoteCalendarId: tombstone?.remote?.calendarId ?? remoteCalendarId,
        ...(remoteEventId ? { remoteEventId } : {})
      })
    } else {
      const localEvent = this.store.getEvent(mutation.localEventId)
      const state = this.syncStateStore.read()
      const currentHash = this.store.getEventContentHash(mutation.localEventId)
      const lastSyncedHash = state.syncedEventHashes?.[mutation.localEventId]

      // Guard against echo notifications after saveSyncedRemoteMeta or upsertFromRemote.
      if (currentHash !== null && lastSyncedHash !== undefined && currentHash === lastSyncedHash) {
        return
      }

      const remoteEventId = mutation.remoteEventId ?? localEvent?.remote?.eventId
      const kind = remoteEventId ? 'update' : 'create'

      this.syncStateStore.enqueueOutbox({
        kind,
        eventId: mutation.localEventId,
        calendarId: mutation.localCalendarId,
        remoteCalendarId,
        ...(remoteEventId ? { remoteEventId } : {})
      })
    }

    this.mutationSeq.set(
      mutation.localEventId,
      (this.mutationSeq.get(mutation.localEventId) ?? 0) + 1
    )

    this.updateStatus({
      pendingOutboxCount: this.syncStateStore.read().outbox.length
    })

    if (this.activeRun) {
      this.pendingRerunEventIds.add(mutation.localEventId)
      return
    }

    if (this.status.state === 'auth_required' || this.hasActiveBackoff()) {
      return
    }

    this.scheduleDebouncedPush()
  }

  syncNow(): Promise<CalendarSyncStatusSnapshot> {
    if (this.disposed) {
      return Promise.resolve(this.getStatus())
    }
    this.clearDebounceTimer()
    this.clearBackoffTimer()
    this.nextRetryAtMs = null

    if (this.activeRun) {
      return this.activeRun
    }

    return this.startRun('manual')
  }

  startPolling(): void {
    if (this.disposed) return
    this.pollingEnabled = true
    this.clearPollTimer()

    const config = this.getConfig()
    if (!config.enabled || !config.serverName) {
      this.updateStatus({
        state: 'disabled',
        enabled: Boolean(config.enabled),
        serverName: config.serverName ?? null,
        resolvedPreset: resolvePreset(config),
        nextRetryAt: null
      })
      return
    }
    if (this.status.state === 'auth_required') return
    if (this.status.state === 'disabled') {
      this.updateStatus({
        state: 'idle',
        enabled: true,
        serverName: config.serverName,
        resolvedPreset: resolvePreset(config),
        lastError: null,
        authLayer: null,
        connectUrl: null,
        nextRetryAt: null
      })
    }
    if (!Number.isFinite(config.intervalMinutes) || config.intervalMinutes <= 0) return

    const intervalMs = Math.max(1_000, config.intervalMinutes * 60_000)
    this.pollTimer = setInterval(() => {
      if (
        this.disposed ||
        !this.pollingEnabled ||
        this.status.state === 'auth_required' ||
        this.hasActiveBackoff() ||
        this.activeRun
      ) {
        return
      }
      void this.startRun('poll')
    }, intervalMs)
    if (typeof this.pollTimer === 'object' && 'unref' in this.pollTimer) {
      this.pollTimer.unref()
    }
  }

  stopPolling(): void {
    this.pollingEnabled = false
    this.clearPollTimer()
    this.clearBackoffTimer()
    this.nextRetryAtMs = null
  }

  dispose(): void {
    this.disposed = true
    this.pendingRerunEventIds.clear()
    this.selfPushedRemoteMarkers.clear()
    this.stopPolling()
    this.clearDebounceTimer()
  }

  private hasActiveBackoff(): boolean {
    return this.nextRetryAtMs !== null && this.now() < this.nextRetryAtMs
  }

  private clearDebounceTimer(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
  }

  private clearPollTimer(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
  }

  private clearBackoffTimer(): void {
    if (this.backoffTimer !== null) {
      clearTimeout(this.backoffTimer)
      this.backoffTimer = null
    }
  }

  private scheduleDebouncedPush(): void {
    this.clearDebounceTimer()
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      if (this.disposed || this.status.state === 'auth_required' || this.hasActiveBackoff()) {
        return
      }
      if (this.activeRun) {
        this.pendingRerunEventIds.add('__debounce__')
        return
      }
      void this.startRun('debounce')
    }, this.debounceMs)
    if (typeof this.debounceTimer === 'object' && 'unref' in this.debounceTimer) {
      this.debounceTimer.unref()
    }
  }

  private scheduleBackoffRetry(delayMs: number): void {
    this.clearBackoffTimer()
    this.backoffTimer = setTimeout(() => {
      this.backoffTimer = null
      this.nextRetryAtMs = null
      if (this.disposed || this.status.state === 'auth_required' || this.activeRun) {
        return
      }
      const config = this.getConfig()
      if (!config.enabled || !config.serverName) return
      void this.startRun('backoff')
    }, delayMs)
    if (typeof this.backoffTimer === 'object' && 'unref' in this.backoffTimer) {
      this.backoffTimer.unref()
    }
  }

  private updateStatus(patch: Partial<CalendarSyncStatusSnapshot>): CalendarSyncStatusSnapshot {
    this.status = {
      ...this.status,
      ...patch
    }
    const snapshot = this.getStatus()
    if (!this.disposed) {
      this.onStatusChanged(snapshot)
    }
    return snapshot
  }

  private startRun(trigger: 'manual' | 'debounce' | 'poll' | 'backoff'): Promise<CalendarSyncStatusSnapshot> {
    const runPromise = (async () => {
      let lastSnapshot = await this.executeSyncCycle(trigger)
      while (
        this.pendingRerunEventIds.size > 0 &&
        !this.disposed &&
        lastSnapshot.state === 'idle'
      ) {
        this.pendingRerunEventIds.clear()
        lastSnapshot = await this.executeSyncCycle('debounce')
      }
      this.pendingRerunEventIds.clear()
      return lastSnapshot
    })()

    const clearActiveRun = (): void => {
      if (this.activeRun === runPromise) {
        this.activeRun = null
      }
    }
    this.activeRun = runPromise
    runPromise.then(clearActiveRun, clearActiveRun)
    return runPromise
  }

  private deduplicateActiveLinks(
    rawLinks: CalendarLinkedCalendar[],
    logWarnings: boolean
  ): CalendarLinkedCalendar[] {
    const seenLocalIds = new Set<string>()
    const deduped: CalendarLinkedCalendar[] = []
    for (const link of rawLinks) {
      if (seenLocalIds.has(link.localCalendarId)) {
        if (logWarnings) {
          this.syncStateStore.appendLog({
            level: 'warning',
            action: 'duplicate_local_calendar_link',
            message: `Skipping remote calendar "${link.remoteCalendarId}" because local calendar "${link.localCalendarId}" is already linked to another active remote calendar.`,
            calendarId: link.localCalendarId,
            details: { remoteCalendarId: link.remoteCalendarId }
          })
        }
        continue
      }
      seenLocalIds.add(link.localCalendarId)
      deduped.push(link)
    }
    return deduped
  }

  private safeReadState(): CalendarSyncStateFile | null {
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

  private async executeSyncCycle(
    trigger: 'manual' | 'debounce' | 'poll' | 'backoff' = 'manual'
  ): Promise<CalendarSyncStatusSnapshot> {
    const config = this.getConfig()
    const rawActiveLinks = getActiveLinks(config)
    if (!config.enabled || !config.serverName) {
      this.stopPolling()
      this.clearDebounceTimer()
      const state = this.safeReadState()
      return this.updateStatus({
        state: 'disabled',
        enabled: Boolean(config.enabled),
        serverName: config.serverName ?? null,
        resolvedPreset: resolvePreset(config),
        lastSyncedAt: state
          ? getLatestLastSyncedAt(state.lastSyncedAtByCalendar)
          : this.status.lastSyncedAt,
        lastError: null,
        authLayer: null,
        connectUrl: null,
        nextRetryAt: null,
        pendingOutboxCount: state ? state.outbox.length : this.status.pendingOutboxCount,
        linkedCalendarCount: rawActiveLinks.length
      })
    }

    const startedAtMs = this.now()
    const startedAtIso = new Date(startedAtMs).toISOString()

    const summary: CalendarSyncSummary = {
      pulled: 0,
      pushed: 0,
      deleted: 0,
      conflicts: 0,
      errors: 0,
      startedAt: startedAtIso,
      finishedAt: startedAtIso,
      durationMs: 0
    }

    this.updateStatus({
      state: 'syncing',
      enabled: true,
      serverName: config.serverName,
      resolvedPreset: resolvePreset(config),
      lastError: null,
      authLayer: null,
      connectUrl: null,
      nextRetryAt: null,
      pendingOutboxCount: this.status.pendingOutboxCount,
      linkedCalendarCount: rawActiveLinks.length
    })

    let dataChanged = false
    let failingOutboxOpId: string | null = null

    try {
      const initialState = this.syncStateStore.read()
      if (initialState.outbox.length !== this.status.pendingOutboxCount) {
        this.status = {
          ...this.status,
          pendingOutboxCount: initialState.outbox.length
        }
      }

      const links = this.deduplicateActiveLinks(rawActiveLinks, true)
      const linkByLocalId = new Map(links.map((link) => [link.localCalendarId, link]))

      if (links.length === 0) {
        if (trigger === 'manual') {
          this.syncStateStore.appendLog({
            level: 'warning',
            action: 'no_linked_calendars',
            message:
              'Sync skipped: no calendars are linked. Open Settings → Calendar to discover and link a remote calendar.'
          })
        }
        this.consecutiveFailures = 0
        this.nextRetryAtMs = null
        this.clearBackoffTimer()
        const stateAfter = this.syncStateStore.read()
        return this.updateStatus({
          state: 'idle',
          enabled: true,
          serverName: config.serverName,
          resolvedPreset: resolvePreset(config),
          lastSyncedAt: getLatestLastSyncedAt(stateAfter.lastSyncedAtByCalendar),
          lastError: null,
          authLayer: null,
          connectUrl: null,
          nextRetryAt: null,
          pendingOutboxCount: stateAfter.outbox.length,
          linkedCalendarCount: 0,
          lastSummary: null
        })
      }

      const adapter = this.createAdapter(config)
      if (!adapter) {
        throw new Error('Calendar sync adapter is unavailable.')
      }

      // 1. Offline reconciliation: tombstones + missing remote IDs + SHA-256 drift.
      this.reconcileOfflineChanges(config, links, linkByLocalId)

      // 2. Pull phase (runs before push so conflicts never clobber remote edits).
      const pullChanged = await this.pullPhase(config, links, adapter, startedAtMs, summary)
      if (pullChanged) dataChanged = true

      // 3. Push phase: drain outbox in FIFO order.
      const pushChanged = await this.pushPhase(
        config,
        linkByLocalId,
        adapter,
        summary,
        (opId) => {
          failingOutboxOpId = opId
        }
      )
      if (pushChanged) dataChanged = true

      const finishedAtMs = this.now()
      summary.finishedAt = new Date(finishedAtMs).toISOString()
      summary.durationMs = Math.max(0, finishedAtMs - startedAtMs)

      this.consecutiveFailures = 0
      this.nextRetryAtMs = null
      this.clearBackoffTimer()

      const finalState = this.syncStateStore.read()
      const snapshot = this.updateStatus({
        state: 'idle',
        enabled: true,
        serverName: config.serverName,
        resolvedPreset: resolvePreset(config),
        lastSyncedAt: getLatestLastSyncedAt(finalState.lastSyncedAtByCalendar) ?? summary.finishedAt,
        lastError: null,
        authLayer: null,
        connectUrl: null,
        nextRetryAt: null,
        pendingOutboxCount: finalState.outbox.length,
        linkedCalendarCount: links.length,
        lastSummary: summary
      })

      if (dataChanged && !this.disposed) {
        this.onDataChanged('sync')
      }
      return snapshot
    } catch (err) {
      if (dataChanged && !this.disposed) {
        this.onDataChanged('sync')
      }

      const finishedAtMs = this.now()
      summary.finishedAt = new Date(finishedAtMs).toISOString()
      summary.durationMs = Math.max(0, finishedAtMs - startedAtMs)
      summary.errors += 1

      if (err instanceof CalendarSyncAuthRequiredError) {
        this.stopPolling()
        this.clearDebounceTimer()
        this.consecutiveFailures = 0
        this.nextRetryAtMs = null

        const state = this.safeReadState()
        this.safeAppendLog({
          level: 'error',
          action: 'auth_required',
          message: err.message,
          details: {
            layer: err.layer,
            ...(err.connectUrl ? { connectUrl: err.connectUrl } : {})
          }
        })

        return this.updateStatus({
          state: 'auth_required',
          enabled: true,
          serverName: config.serverName,
          resolvedPreset: resolvePreset(config),
          lastError: err.message,
          authLayer: err.layer,
          connectUrl: err.connectUrl ?? null,
          nextRetryAt: null,
          pendingOutboxCount: state ? state.outbox.length : this.status.pendingOutboxCount,
          lastSummary: summary
        })
      }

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
          // Ignore sync-state write failures while handling an error cycle.
        }
      }

      this.consecutiveFailures += 1
      const delayMs =
        BACKOFF_DELAYS_MS[Math.min(this.consecutiveFailures - 1, BACKOFF_DELAYS_MS.length - 1)]
      this.nextRetryAtMs = finishedAtMs + delayMs
      const nextRetryAt = new Date(this.nextRetryAtMs).toISOString()

      this.safeAppendLog({
        level: 'error',
        action: 'sync_error',
        message,
        details: {
          retryDelayMs: delayMs,
          consecutiveFailures: this.consecutiveFailures
        }
      })

      if (!this.disposed) {
        this.scheduleBackoffRetry(delayMs)
      }

      const state = this.safeReadState()
      return this.updateStatus({
        state: 'error',
        enabled: true,
        serverName: config.serverName,
        resolvedPreset: resolvePreset(config),
        lastError: message,
        authLayer: null,
        connectUrl: null,
        nextRetryAt,
        pendingOutboxCount: state ? state.outbox.length : this.status.pendingOutboxCount,
        lastSummary: summary
      })
    }
  }

  private reconcileOfflineChanges(
    config: CalendarSyncSettings,
    links: CalendarLinkedCalendar[],
    linkByLocalId: Map<string, CalendarLinkedCalendar>
  ): void {
    // 1. Drain explicit tombstones into outbox delete operations (keep tombstone until delete succeeds).
    const tombstones = this.store.listTombstones()
    if (tombstones.length > 0) {
      const existingOutbox = this.syncStateStore.read().outbox
      const outboxByEventId = new Map(existingOutbox.map((op) => [op.eventId, op]))
      const tombstonesToRemove: string[] = []

      for (const tombstone of tombstones) {
        const link = linkByLocalId.get(tombstone.calendarId)
        if (!link) continue
        if (getEffectiveDirection(link, config) === 'pull-only') continue

        const remoteEventId = tombstone.remote?.eventId
        if (!remoteEventId) {
          tombstonesToRemove.push(tombstone.id)
          continue
        }

        const existingOp = outboxByEventId.get(tombstone.id)
        if (existingOp?.kind === 'delete' && existingOp.remoteEventId === remoteEventId) {
          continue
        }

        const queued = this.syncStateStore.enqueueOutbox({
          kind: 'delete',
          eventId: tombstone.id,
          calendarId: tombstone.calendarId,
          remoteCalendarId: tombstone.remote?.calendarId ?? link.remoteCalendarId,
          remoteEventId
        })
        if (queued === null) {
          tombstonesToRemove.push(tombstone.id)
        } else {
          outboxByEventId.set(tombstone.id, queued)
        }
      }

      if (tombstonesToRemove.length > 0) {
        this.store.removeTombstones(tombstonesToRemove)
      }
    }

    // 2. Scan existing local events on push-capable linked calendars.
    // Missing local `.md` files without a tombstone are intentionally ignored.
    const state = this.syncStateStore.read()
    const outboxEventIds = new Set(state.outbox.map((op) => op.eventId))
    const hashes = state.syncedEventHashes ?? {}

    for (const link of links) {
      if (getEffectiveDirection(link, config) === 'pull-only') continue
      const events = this.store.listRawEvents(link.localCalendarId)

      for (const event of events) {
        if (outboxEventIds.has(event.id)) continue

        if (!event.remote?.eventId) {
          this.syncStateStore.enqueueOutbox({
            kind: 'create',
            eventId: event.id,
            calendarId: link.localCalendarId,
            remoteCalendarId: link.remoteCalendarId
          })
          outboxEventIds.add(event.id)
          continue
        }

        const currentHash = this.store.getEventContentHash(event.id)
        if (currentHash !== null && hashes[event.id] !== currentHash) {
          this.syncStateStore.enqueueOutbox({
            kind: 'update',
            eventId: event.id,
            calendarId: link.localCalendarId,
            remoteCalendarId: event.remote.calendarId ?? link.remoteCalendarId,
            remoteEventId: event.remote.eventId
          })
          outboxEventIds.add(event.id)
        }
      }
    }
  }

  private async pullPhase(
    config: CalendarSyncSettings,
    links: CalendarLinkedCalendar[],
    adapter: CalendarSyncAdapter,
    startedAtMs: number,
    summary: CalendarSyncSummary
  ): Promise<boolean> {
    const startedAtIso = new Date(startedAtMs).toISOString()
    const lookbackDays =
      Number.isFinite(config.lookbackDays) && config.lookbackDays >= 0
        ? config.lookbackDays
        : DEFAULT_LOOKBACK_DAYS
    const lookaheadDays =
      Number.isFinite(config.lookaheadDays) && config.lookaheadDays >= 0
        ? config.lookaheadDays
        : DEFAULT_LOOKAHEAD_DAYS
    const timeMin = new Date(startedAtMs - lookbackDays * MS_PER_DAY).toISOString()
    const timeMax = new Date(startedAtMs + lookaheadDays * MS_PER_DAY).toISOString()

    let dataChanged = false

    for (const link of links) {
      const direction = getEffectiveDirection(link, config)
      if (direction === 'push-only') continue
      const canPush = direction !== 'pull-only'

      const hasLocalCalendar = (): boolean =>
        this.store.listCalendars().some((c) => c.id === link.localCalendarId)

      if (!hasLocalCalendar()) {
        this.syncStateStore.appendLog({
          level: 'warning',
          action: 'missing_local_calendar',
          message: `Skipping pull for remote calendar "${link.remoteCalendarId}" because local calendar "${link.localCalendarId}" does not exist.`,
          calendarId: link.localCalendarId,
          details: { remoteCalendarId: link.remoteCalendarId }
        })
        continue
      }

      const stateBeforePull = this.syncStateStore.read()
      const syncToken = stateBeforePull.syncTokens[link.localCalendarId]
      const lastSyncedAt = stateBeforePull.lastSyncedAtByCalendar[link.localCalendarId]
      const lastSyncedMs = parseOptionalMs(lastSyncedAt)

      let pullResult = await adapter.pullChanges(
        syncToken
          ? { remoteCalendarId: link.remoteCalendarId, syncToken }
          : lastSyncedMs !== null
            ? {
                remoteCalendarId: link.remoteCalendarId,
                updatedMin: new Date(lastSyncedMs - UPDATED_MIN_OVERLAP_MS).toISOString()
              }
            : { remoteCalendarId: link.remoteCalendarId, timeMin, timeMax }
      )

      if (pullResult.fullSyncRequired) {
        this.syncStateStore.mutate((state) => {
          delete state.syncTokens[link.localCalendarId]
        })
        this.syncStateStore.appendLog({
          level: 'info',
          action: 'full_sync_reset',
          message: `Sync token expired for calendar "${link.localCalendarId}"; running bounded bootstrap pull.`,
          calendarId: link.localCalendarId
        })
        pullResult = await adapter.pullChanges({
          remoteCalendarId: link.remoteCalendarId,
          timeMin,
          timeMax
        })
        if (pullResult.fullSyncRequired) {
          throw new Error(
            `Remote calendar "${link.remoteCalendarId}" continued to require full sync after reset.`
          )
        }
      }

      // Apply master events before detached recurring exceptions so local links resolve immediately.
      const orderedEvents = [...pullResult.events].sort((a, b) => {
        const aEx = a.recurringEventId ? 1 : 0
        const bEx = b.recurringEventId ? 1 : 0
        return aEx - bEx
      })

      const localByRemoteId = new Map<string, CalendarEvent>()
      for (const localEvent of this.store.listRawEvents(link.localCalendarId)) {
        if (localEvent.remote?.eventId) {
          localByRemoteId.set(localEvent.remote.eventId, localEvent)
        }
      }

      const tombstonesByRemoteId = new Map<string, CalendarTombstone>()
      for (const tombstone of this.store.listTombstones()) {
        if (tombstone.calendarId === link.localCalendarId && tombstone.remote?.eventId) {
          tombstonesByRemoteId.set(tombstone.remote.eventId, tombstone)
        }
      }

      const pendingDeleteByRemoteId = new Map<string, OutboxOperation>()
      for (const outboxOp of this.syncStateStore.read().outbox) {
        if (
          outboxOp.kind === 'delete' &&
          outboxOp.calendarId === link.localCalendarId &&
          outboxOp.remoteEventId
        ) {
          pendingDeleteByRemoteId.set(outboxOp.remoteEventId, outboxOp)
        }
      }

      let localCalendarMissingMidPull = false
      for (const remote of orderedEvents) {
        if (!hasLocalCalendar()) {
          localCalendarMissingMidPull = true
          this.syncStateStore.appendLog({
            level: 'warning',
            action: 'missing_local_calendar',
            message: `Stopping pull for remote calendar "${link.remoteCalendarId}" because local calendar "${link.localCalendarId}" was deleted.`,
            calendarId: link.localCalendarId,
            details: { remoteCalendarId: link.remoteCalendarId }
          })
          break
        }
        const isRemoteDeleted = Boolean(remote.deleted || remote.status === 'cancelled')
        const localEvent = localByRemoteId.get(remote.remoteId)
        const tombstone = tombstonesByRemoteId.get(remote.remoteId)
        const pendingDelete = pendingDeleteByRemoteId.get(remote.remoteId)
        const markerKey = `${link.localCalendarId}\0${remote.remoteId}`

        if (!localEvent && !tombstone && pendingDelete) {
          if (isRemoteDeleted) {
            this.selfPushedRemoteMarkers.delete(markerKey)
            pendingDeleteByRemoteId.delete(remote.remoteId)
            this.syncStateStore.mutate((state) => {
              state.outbox = state.outbox.filter((op) => op.eventId !== pendingDelete.eventId)
              if (state.syncedEventHashes) delete state.syncedEventHashes[pendingDelete.eventId]
            })
          }
          // Do not resurrect an event while a remote delete is still pending in outbox.
          continue
        }

        if (!localEvent && tombstone) {
          if (isRemoteDeleted) {
            this.selfPushedRemoteMarkers.delete(markerKey)
            this.store.removeTombstones([tombstone.id])
            tombstonesByRemoteId.delete(remote.remoteId)
            pendingDeleteByRemoteId.delete(remote.remoteId)
            this.syncStateStore.mutate((state) => {
              state.outbox = state.outbox.filter((op) => op.eventId !== tombstone.id)
              if (state.syncedEventHashes) delete state.syncedEventHashes[tombstone.id]
            })
            continue
          }

          if (!canPush) {
            const { event } = this.store.upsertFromRemote(link.localCalendarId, remote)
            this.store.removeTombstones([tombstone.id])
            tombstonesByRemoteId.delete(remote.remoteId)
            this.recordEventHash(event.id)
            localByRemoteId.set(remote.remoteId, event)
            summary.pulled += 1
            dataChanged = true
            continue
          }

          if (hasUnchangedRemoteMarker(tombstone.remote, remote)) {
            continue
          }

          if (
            pendingDelete &&
            hasUnchangedRemoteMarker(this.selfPushedRemoteMarkers.get(markerKey), remote)
          ) {
            continue
          }

          const winner = resolveConflictWinner(
            config.conflictPolicy,
            tombstone.deletedAt,
            remote.updatedAt
          )
          summary.conflicts += 1
          this.syncStateStore.appendLog({
            level: 'conflict',
            action: 'conflict',
            message: `Conflict between local deletion and remote update for "${remote.title}" (${config.conflictPolicy} -> ${winner}).`,
            calendarId: link.localCalendarId,
            eventId: tombstone.id,
            details: {
              policy: config.conflictPolicy,
              winner,
              remoteEventId: remote.remoteId,
              localDeletedAt: tombstone.deletedAt,
              remoteUpdatedAt: remote.updatedAt ?? null
            }
          })

          if (winner === 'remote') {
            const { event } = this.store.upsertFromRemote(link.localCalendarId, remote)
            this.store.removeTombstones([tombstone.id])
            tombstonesByRemoteId.delete(remote.remoteId)
            this.removeOutboxForEvent(tombstone.id)
            this.recordEventHash(event.id)
            localByRemoteId.set(remote.remoteId, event)
            summary.pulled += 1
            dataChanged = true
          }
          continue
        }

        if (localEvent) {
          const currentState = this.syncStateStore.read()
          const outboxOp = currentState.outbox.find((op) => op.eventId === localEvent.id)
          const currentHash = this.store.getEventContentHash(localEvent.id)
          const syncedHash = currentState.syncedEventHashes?.[localEvent.id]
          const locallyDirty =
            canPush &&
            (outboxOp?.kind === 'update' ||
              outboxOp?.kind === 'delete' ||
              (currentHash !== null && syncedHash !== currentHash))

          if (locallyDirty && !isRemoteDeleted && hasUnchangedRemoteMarker(localEvent.remote, remote)) {
            continue
          }

          if (locallyDirty) {
            const winner = resolveConflictWinner(
              config.conflictPolicy,
              localEvent.updatedAt,
              remote.updatedAt
            )
            summary.conflicts += 1
            this.syncStateStore.appendLog({
              level: 'conflict',
              action: 'conflict',
              message: `Conflict on "${localEvent.title}" resolved via ${config.conflictPolicy} (winner: ${winner}).`,
              calendarId: link.localCalendarId,
              eventId: localEvent.id,
              details: {
                policy: config.conflictPolicy,
                winner,
                remoteEventId: remote.remoteId,
                localUpdatedAt: localEvent.updatedAt ?? null,
                remoteUpdatedAt: remote.updatedAt ?? null
              }
            })

            if (winner === 'remote') {
              if (isRemoteDeleted) {
                this.store.deleteEvent(localEvent.id, { recordTombstone: false })
                localByRemoteId.delete(remote.remoteId)
                this.syncStateStore.mutate((state) => {
                  state.outbox = state.outbox.filter((op) => op.eventId !== localEvent.id)
                  if (state.syncedEventHashes) delete state.syncedEventHashes[localEvent.id]
                })
                summary.deleted += 1
              } else {
                const { event } = this.store.upsertFromRemote(link.localCalendarId, remote)
                this.removeOutboxForEvent(event.id)
                this.recordEventHash(event.id)
                localByRemoteId.set(remote.remoteId, event)
                summary.pulled += 1
              }
              dataChanged = true
            } else if (isRemoteDeleted) {
              // Local edit wins against remote cancellation: detach stale remote linkage and re-create remotely.
              this.store.updateEvent(localEvent.id, { remote: null })
              localByRemoteId.delete(remote.remoteId)
              this.syncStateStore.mutate((state) => {
                state.outbox = state.outbox.filter((op) => op.eventId !== localEvent.id)
                if (state.syncedEventHashes) delete state.syncedEventHashes[localEvent.id]
              })
              this.syncStateStore.enqueueOutbox({
                kind: 'create',
                eventId: localEvent.id,
                calendarId: link.localCalendarId,
                remoteCalendarId: link.remoteCalendarId
              })
              dataChanged = true
            } else if (!outboxOp) {
              this.syncStateStore.enqueueOutbox({
                kind: 'update',
                eventId: localEvent.id,
                calendarId: link.localCalendarId,
                remoteCalendarId: localEvent.remote?.calendarId ?? link.remoteCalendarId,
                remoteEventId: remote.remoteId
              })
            }
            continue
          }

          if (isRemoteDeleted) {
            this.store.deleteEvent(localEvent.id, { recordTombstone: false })
            localByRemoteId.delete(remote.remoteId)
            this.syncStateStore.mutate((state) => {
              state.outbox = state.outbox.filter((op) => op.eventId !== localEvent.id)
              if (state.syncedEventHashes) delete state.syncedEventHashes[localEvent.id]
            })
            summary.deleted += 1
            dataChanged = true
            this.syncStateStore.appendLog({
              level: 'info',
              action: 'pull_delete',
              message: `Deleted local event "${localEvent.title}" cancelled on remote.`,
              calendarId: link.localCalendarId,
              eventId: localEvent.id
            })
            continue
          }

          if (isIdenticalRemoteContent(localEvent, remote)) {
            if (currentHash !== null && syncedHash !== currentHash) {
              this.recordEventHash(localEvent.id, currentHash)
            }
            continue
          }

          const { event } = this.store.upsertFromRemote(link.localCalendarId, remote)
          this.recordEventHash(event.id)
          localByRemoteId.set(remote.remoteId, event)
          summary.pulled += 1
          dataChanged = true
          this.syncStateStore.appendLog({
            level: 'info',
            action: 'pull_update',
            message: `Updated local event "${event.title}" from remote.`,
            calendarId: link.localCalendarId,
            eventId: event.id
          })
          continue
        }

        if (isRemoteDeleted) continue

        const { event } = this.store.upsertFromRemote(link.localCalendarId, remote)
        this.recordEventHash(event.id)
        localByRemoteId.set(remote.remoteId, event)
        summary.pulled += 1
        dataChanged = true
        this.syncStateStore.appendLog({
          level: 'info',
          action: 'pull_create',
          message: `Created local event "${event.title}" from remote.`,
          calendarId: link.localCalendarId,
          eventId: event.id
        })
      }

      if (localCalendarMissingMidPull) {
        continue
      }

      this.syncStateStore.mutate((state) => {
        if (pullResult.nextSyncToken) {
          state.syncTokens[link.localCalendarId] = pullResult.nextSyncToken
        } else {
          delete state.syncTokens[link.localCalendarId]
        }
        state.lastSyncedAtByCalendar[link.localCalendarId] = startedAtIso
      })
    }

    return dataChanged
  }

  private async pushPhase(
    config: CalendarSyncSettings,
    linkByLocalId: Map<string, CalendarLinkedCalendar>,
    adapter: CalendarSyncAdapter,
    summary: CalendarSyncSummary,
    setFailingOpId: (opId: string | null) => void
  ): Promise<boolean> {
    const outboxSnapshot = [...this.syncStateStore.read().outbox]
    let dataChanged = false

    for (const op of outboxSnapshot) {
      const link = linkByLocalId.get(op.calendarId)
      if (!link) continue
      if (getEffectiveDirection(link, config) === 'pull-only') continue

      const remoteCalendarId = op.remoteCalendarId ?? link.remoteCalendarId
      setFailingOpId(op.id)

      if (op.kind === 'delete') {
        await this.executeRemoteDelete(
          op,
          remoteCalendarId,
          op.remoteEventId,
          adapter,
          summary,
          setFailingOpId
        )
        continue
      }

      const localEvent = this.store.getEvent(op.eventId)
      if (!localEvent) {
        // Local file vanished without tombstone: drop stale push op and never delete remote.
        this.syncStateStore.mutate((state) => {
          state.outbox = state.outbox.filter((entry) => entry.id !== op.id)
        })
        setFailingOpId(null)
        continue
      }

      const prePushHash = this.store.getEventContentHash(localEvent.id)
      const seqBefore = this.mutationSeq.get(op.eventId) ?? 0
      const remoteEventId = op.remoteEventId ?? localEvent.remote?.eventId
      const isCreate = op.kind === 'create' && !remoteEventId
      const remoteResult = isCreate
        ? await adapter.createEvent(remoteCalendarId, localEvent)
        : await adapter.updateEvent(remoteCalendarId, remoteEventId!, localEvent)

      const syncedAt = new Date(this.now()).toISOString()
      const remoteMeta = buildRemoteMeta(
        config.serverName!,
        remoteCalendarId,
        remoteResult,
        syncedAt
      )

      const currentLocalEvent = this.store.getEvent(localEvent.id)
      if (!currentLocalEvent) {
        const markerKey = `${op.calendarId}\0${remoteResult.remoteId}`
        if (isCreate) {
          // Local event was deleted while createEvent was in flight; persist & execute remote delete
          // immediately in pushPhase (without re-entering pullPhase beforehand).
          this.selfPushedRemoteMarkers.set(markerKey, remoteMeta)
          this.syncStateStore.mutate((state) => {
            state.outbox = state.outbox.filter((entry) => entry.eventId !== op.eventId)
            if (state.syncedEventHashes) delete state.syncedEventHashes[op.eventId]
          })
          const deleteOp = this.syncStateStore.enqueueOutbox({
            kind: 'delete',
            eventId: op.eventId,
            calendarId: op.calendarId,
            remoteCalendarId,
            remoteEventId: remoteResult.remoteId
          })
          if (deleteOp) {
            await this.executeRemoteDelete(
              deleteOp,
              remoteCalendarId,
              remoteResult.remoteId,
              adapter,
              summary,
              setFailingOpId
            )
          }
          this.pendingRerunEventIds.delete(op.eventId)
        } else {
          // Local event was deleted while updateEvent was in flight; execute any coalesced delete
          // immediately in pushPhase and cache our own bumped etag/updatedAt in case delete fails transiently.
          const queuedDelete = this.syncStateStore
            .read()
            .outbox.find((entry) => entry.eventId === op.eventId && entry.kind === 'delete')
          if (queuedDelete) {
            const targetRemoteId = queuedDelete.remoteEventId ?? remoteResult.remoteId
            const targetRemoteCalId = queuedDelete.remoteCalendarId ?? remoteCalendarId
            this.selfPushedRemoteMarkers.set(
              `${op.calendarId}\0${targetRemoteId}`,
              remoteMeta
            )
            await this.executeRemoteDelete(
              queuedDelete,
              targetRemoteCalId,
              targetRemoteId,
              adapter,
              summary,
              setFailingOpId
            )
          } else {
            this.syncStateStore.mutate((state) => {
              state.outbox = state.outbox.filter((entry) => entry.id !== op.id)
              if (state.syncedEventHashes) delete state.syncedEventHashes[op.eventId]
            })
            setFailingOpId(null)
          }
          this.pendingRerunEventIds.delete(op.eventId)
        }
        continue
      }

      const currentDiskHash = this.store.getEventContentHash(localEvent.id)
      const externalEditDuringPush =
        prePushHash !== null && currentDiskHash !== null && currentDiskHash !== prePushHash

      this.store.saveSyncedRemoteMeta(localEvent.id, remoteMeta, remoteResult.htmlLink)
      const postSaveHash = this.store.getEventContentHash(localEvent.id)

      const keptForFollowUp = this.completePushOutboxOp(
        op,
        remoteCalendarId,
        remoteResult.remoteId,
        postSaveHash,
        seqBefore,
        externalEditDuringPush
      )
      if (keptForFollowUp) {
        this.pendingRerunEventIds.add(op.eventId)
      }
      summary.pushed += 1
      dataChanged = true
      this.syncStateStore.appendLog({
        level: 'info',
        action: isCreate ? 'push_create' : 'push_update',
        message: `${isCreate ? 'Created' : 'Updated'} remote event "${localEvent.title}".`,
        calendarId: op.calendarId,
        eventId: localEvent.id
      })
      setFailingOpId(null)
    }

    return dataChanged
  }

  private async executeRemoteDelete(
    op: OutboxOperation,
    remoteCalendarId: string,
    remoteEventId: string | undefined,
    adapter: CalendarSyncAdapter,
    summary: CalendarSyncSummary,
    setFailingOpId: (opId: string | null) => void
  ): Promise<void> {
    setFailingOpId(op.id)
    if (remoteEventId) {
      await adapter.deleteEvent(remoteCalendarId, remoteEventId)
      this.selfPushedRemoteMarkers.delete(`${op.calendarId}\0${remoteEventId}`)
      summary.deleted += 1
      this.syncStateStore.appendLog({
        level: 'info',
        action: 'push_delete',
        message: `Deleted remote event "${remoteEventId}".`,
        calendarId: op.calendarId,
        eventId: op.eventId
      })
    }
    this.store.removeTombstones([op.eventId])
    this.syncStateStore.mutate((state) => {
      state.outbox = state.outbox.filter((entry) => entry.id !== op.id)
      if (state.syncedEventHashes) delete state.syncedEventHashes[op.eventId]
    })
    setFailingOpId(null)
  }

  private completePushOutboxOp(
    op: OutboxOperation,
    remoteCalendarId: string,
    remoteEventId: string,
    postSaveHash: string | null,
    seqBefore: number,
    externalEditDuringPush: boolean
  ): boolean {
    return this.syncStateStore.mutate((state) => {
      const idx = state.outbox.findIndex((entry) => entry.id === op.id)
      if (idx === -1) return false

      const current = state.outbox[idx]
      const modifiedDuringPush =
        externalEditDuringPush ||
        current.updatedAt !== op.updatedAt ||
        (this.mutationSeq.get(op.eventId) ?? 0) !== seqBefore

      if (modifiedDuringPush) {
        // Keep the newer mutation queued and attach the newly assigned remote ID so follow-up pushes update instead of duplicate.
        state.outbox[idx] = {
          ...current,
          kind: current.kind === 'create' ? 'update' : current.kind,
          remoteCalendarId,
          remoteEventId
        }
        return true
      }

      state.outbox.splice(idx, 1)
      if (postSaveHash !== null) {
        if (!state.syncedEventHashes) state.syncedEventHashes = {}
        state.syncedEventHashes[op.eventId] = postSaveHash
      }
      return false
    })
  }

  private removeOutboxForEvent(eventId: string): void {
    this.syncStateStore.mutate((state) => {
      state.outbox = state.outbox.filter((op) => op.eventId !== eventId)
    })
  }

  private recordEventHash(eventId: string, precomputedHash?: string | null): void {
    const hash = precomputedHash !== undefined ? precomputedHash : this.store.getEventContentHash(eventId)
    if (hash === null) return
    this.syncStateStore.mutate((state) => {
      if (!state.syncedEventHashes) state.syncedEventHashes = {}
      state.syncedEventHashes[eventId] = hash
    })
  }
}
