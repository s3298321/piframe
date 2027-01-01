/**
 * `piframe.main` backend entry for `piframe-calendar`.
 *
 * Registers all `calendar.*` RPC handlers backed by `CalendarStore`,
 * `SyncStateStore`, and `CalendarSyncEngine`, and exposes
 * `globalThis.__PIFRAME_CALENDAR__` for the in-process Pi extension tools.
 */

import {
  EVENT_CALENDAR_CHANGED,
  EVENT_CALENDAR_SYNC_STATUS,
  EXTENSION_ID,
  type CalendarActiveContext,
  type CalendarConflictPolicy,
  type CalendarGlobalBridge,
  type CalendarLinkedCalendar,
  type CalendarMutationEvent,
  type CalendarProbeResult,
  type CalendarSnapshot,
  type CalendarSyncDirection,
  type CalendarSyncSettings,
  type CalendarSyncStatusSnapshot,
  type CalendarUiSettings,
  type CalendarViewMode,
  type CreateCalendarInput,
  type CreateEventInput,
  type CustomMcpToolMapping,
  type McpCalendarPresetSetting,
  type PiframeMainContext,
  type SyncLogEntry,
  type UpdateCalendarInput,
  type UpdateEventInput
} from '../shared/types'
import { CalendarStore, CalendarValidationError } from './store'
import { CalendarSyncEngine } from './sync/engine'
import { createMcpCalendarSyncAdapter } from './sync/mcp-adapter'
import { CalendarSyncAuthRequiredError } from './sync/types'
import { SyncStateStore } from './sync-state-store'

const VALID_VIEWS = new Set<CalendarViewMode>(['month', 'week', 'day', 'agenda'])
const VALID_PRESETS = new Set<McpCalendarPresetSetting>([
  'auto',
  'composio-google-calendar',
  'composio-tool-router',
  'custom'
])
const VALID_DIRECTIONS = new Set<CalendarSyncDirection>(['two-way', 'pull-only', 'push-only'])
const VALID_CONFLICT_POLICIES = new Set<CalendarConflictPolicy>([
  'last-write-wins',
  'prefer-remote',
  'prefer-local'
])

const DEFAULT_POLL_INTERVAL_SECONDS = 120
const DEFAULT_LOOKBACK_DAYS = 90
const DEFAULT_LOOKAHEAD_DAYS = 365

declare global {
  // eslint-disable-next-line no-var
  var __PIFRAME_CALENDAR__: CalendarGlobalBridge | undefined
}

function getSystemTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

function requireObject(params: unknown, methodName: string): Record<string, unknown> {
  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    throw new CalendarValidationError(`Invalid parameters for "${methodName}": expected an object`)
  }
  return params as Record<string, unknown>
}

function optionalObject(params: unknown): Record<string, unknown> {
  if (params === undefined || params === null) return {}
  if (typeof params !== 'object' || Array.isArray(params)) {
    throw new CalendarValidationError('Expected an object parameter')
  }
  return params as Record<string, unknown>
}

function requireString(obj: Record<string, unknown>, field: string): string {
  const value = obj[field]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new CalendarValidationError(`Missing or invalid "${field}" parameter`)
  }
  return value.trim()
}

function optionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const value = obj[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new CalendarValidationError(`Invalid "${field}" parameter: expected string`)
  }
  return value
}

function normalizePreset(value: unknown): McpCalendarPresetSetting {
  if (typeof value === 'string' && VALID_PRESETS.has(value as McpCalendarPresetSetting)) {
    return value as McpCalendarPresetSetting
  }
  return 'auto'
}

function normalizeDirection(value: unknown): CalendarSyncDirection {
  if (typeof value === 'string' && VALID_DIRECTIONS.has(value as CalendarSyncDirection)) {
    return value as CalendarSyncDirection
  }
  return 'two-way'
}

function normalizeConflictPolicy(value: unknown): CalendarConflictPolicy {
  if (typeof value === 'string' && VALID_CONFLICT_POLICIES.has(value as CalendarConflictPolicy)) {
    return value as CalendarConflictPolicy
  }
  return 'last-write-wins'
}

function normalizeCustomTools(value: unknown): CustomMcpToolMapping | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as CustomMcpToolMapping
}

function normalizeLinkedCalendars(value: unknown): CalendarLinkedCalendar[] {
  if (!Array.isArray(value)) return []
  const result: CalendarLinkedCalendar[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    if (typeof rec.localCalendarId !== 'string' || !rec.localCalendarId.trim()) continue
    if (typeof rec.remoteCalendarId !== 'string' || !rec.remoteCalendarId.trim()) continue
    const direction =
      typeof rec.direction === 'string' && VALID_DIRECTIONS.has(rec.direction as CalendarSyncDirection)
        ? (rec.direction as CalendarSyncDirection)
        : undefined
    result.push({
      localCalendarId: rec.localCalendarId.trim(),
      remoteCalendarId: rec.remoteCalendarId.trim(),
      ...(typeof rec.remoteCalendarName === 'string' && rec.remoteCalendarName.trim()
        ? { remoteCalendarName: rec.remoteCalendarName.trim() }
        : {}),
      enabled: rec.enabled === true,
      ...(direction ? { direction } : {})
    })
  }
  return result
}

function disabledSyncStatus(serverName: string | null = null): CalendarSyncStatusSnapshot {
  return {
    state: 'disabled',
    enabled: false,
    serverName,
    resolvedPreset: null,
    lastSyncedAt: null,
    lastError: null,
    authLayer: null,
    connectUrl: null,
    nextRetryAt: null,
    pendingOutboxCount: 0,
    linkedCalendarCount: 0,
    lastSummary: null
  }
}

/**
 * Activates the `piframe-calendar` Electron main backend, registering all
 * `calendar.*` RPC handlers, background sync lifecycle, and `globalThis.__PIFRAME_CALENDAR__`.
 */
export function activate(ctx: PiframeMainContext): () => void {
  const store = ctx.projectPath ? new CalendarStore(ctx.projectPath) : null
  const syncStateStore = ctx.projectPath ? new SyncStateStore(ctx.projectPath) : null
  const inheritableScope = ctx.projectPath ? 'effective' : 'user'

  let disposed = false
  let activeContext: CalendarActiveContext | null = null

  const readInheritable = (key: string): unknown => ctx.settings.get(key, inheritableScope)

  const readSyncAdapter = (): string => {
    const raw = readInheritable('sync.adapter')
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : 'mcp'
  }

  const readAutoPushOnChange = (): boolean => {
    const raw = readInheritable('sync.autoPushOnChange')
    return typeof raw === 'boolean' ? raw : true
  }

  const readSyncSettings = (): CalendarSyncSettings => {
    // Strictly project-scoped only: NEVER inherit sync.enabled or sync.linkedCalendars from Global.
    const enabled = ctx.projectPath ? ctx.settings.get('sync.enabled', 'project') === true : false
    const linkedCalendars = ctx.projectPath
      ? normalizeLinkedCalendars(ctx.settings.get('sync.linkedCalendars', 'project'))
      : []

    const rawServerName = readInheritable('sync.mcp.serverName')
    const serverName =
      typeof rawServerName === 'string' && rawServerName.trim().length > 0
        ? rawServerName.trim()
        : null
    const preset = normalizePreset(readInheritable('sync.mcp.preset'))
    const customMapping = normalizeCustomTools(readInheritable('sync.mcp.customTools'))
    const direction = normalizeDirection(readInheritable('sync.direction'))
    const conflictPolicy = normalizeConflictPolicy(readInheritable('sync.conflictPolicy'))

    const rawPollSeconds = readInheritable('sync.pollIntervalSeconds')
    const pollIntervalSeconds =
      typeof rawPollSeconds === 'number' && Number.isFinite(rawPollSeconds) && rawPollSeconds >= 0
        ? rawPollSeconds
        : DEFAULT_POLL_INTERVAL_SECONDS
    const intervalMinutes = pollIntervalSeconds > 0 ? pollIntervalSeconds / 60 : 0

    const rawLookback = readInheritable('sync.lookbackDays')
    const lookbackDays =
      typeof rawLookback === 'number' && Number.isFinite(rawLookback) && rawLookback >= 0
        ? rawLookback
        : DEFAULT_LOOKBACK_DAYS

    const rawLookahead = readInheritable('sync.lookaheadDays')
    const lookaheadDays =
      typeof rawLookahead === 'number' && Number.isFinite(rawLookahead) && rawLookahead >= 0
        ? rawLookahead
        : DEFAULT_LOOKAHEAD_DAYS

    return {
      enabled,
      serverName,
      preset,
      ...(customMapping ? { customMapping } : {}),
      direction,
      conflictPolicy,
      intervalMinutes,
      lookbackDays,
      lookaheadDays,
      linkedCalendars
    }
  }

  const readUiSettings = (): CalendarUiSettings => {
    const rawView = readInheritable('ui.defaultView')
    const defaultView: CalendarViewMode =
      typeof rawView === 'string' && VALID_VIEWS.has(rawView as CalendarViewMode)
        ? (rawView as CalendarViewMode)
        : 'week'

    const rawWeekStartsOn = readInheritable('ui.weekStartsOn')
    const weekStartsOn: 0 | 1 | 2 | 3 | 4 | 5 | 6 =
      typeof rawWeekStartsOn === 'number' &&
      Number.isInteger(rawWeekStartsOn) &&
      rawWeekStartsOn >= 0 &&
      rawWeekStartsOn <= 6
        ? (rawWeekStartsOn as 0 | 1 | 2 | 3 | 4 | 5 | 6)
        : 1

    const rawTz = readInheritable('ui.defaultTimezone')
    const defaultTimezone =
      typeof rawTz === 'string' && rawTz.trim().length > 0 ? rawTz.trim() : getSystemTimezone()

    const rawWorkStart = readInheritable('ui.workingHoursStart')
    const workingHoursStart =
      typeof rawWorkStart === 'number' &&
      Number.isFinite(rawWorkStart) &&
      rawWorkStart >= 0 &&
      rawWorkStart <= 23
        ? rawWorkStart
        : 9

    const rawWorkEnd = readInheritable('ui.workingHoursEnd')
    const workingHoursEnd =
      typeof rawWorkEnd === 'number' &&
      Number.isFinite(rawWorkEnd) &&
      rawWorkEnd >= 1 &&
      rawWorkEnd <= 24
        ? rawWorkEnd
        : 17

    const rawShowWeekNumbers = readInheritable('ui.showWeekNumbers')
    const showWeekNumbers = rawShowWeekNumbers === true

    const rawDuration = readInheritable('ui.defaultEventDurationMinutes')
    const defaultEventDurationMinutes =
      typeof rawDuration === 'number' && Number.isFinite(rawDuration) && rawDuration > 0
        ? rawDuration
        : 60

    const rawTimeFormat = readInheritable('ui.timeFormat')
    const timeFormat: '12h' | '24h' = rawTimeFormat === '12h' ? '12h' : '24h'

    return {
      defaultView,
      weekStartsOn,
      defaultTimezone,
      workingHoursStart,
      workingHoursEnd,
      showWeekNumbers,
      defaultEventDurationMinutes,
      timeFormat
    }
  }

  const emitChanged = (reason?: string): void => {
    if (!disposed) {
      ctx.emit(EVENT_CALENDAR_CHANGED, reason !== undefined ? { reason } : undefined)
    }
  }

  const emitSyncStatus = (status: CalendarSyncStatusSnapshot): void => {
    if (!disposed) {
      ctx.emit(EVENT_CALENDAR_SYNC_STATUS, status)
    }
  }

  const requireStore = (): CalendarStore => {
    if (!store) {
      throw new Error('No project is currently open.')
    }
    return store
  }

  const syncEngine =
    store && syncStateStore
      ? new CalendarSyncEngine({
          store,
          syncStateStore,
          getConfig: readSyncSettings,
          createAdapter: (cfg) => {
            if (readSyncAdapter() !== 'mcp' || !cfg.serverName) {
              return null
            }
            return createMcpCalendarSyncAdapter({
              mcp: ctx.mcp,
              serverName: cfg.serverName,
              preset: cfg.preset,
              customTools: cfg.customMapping ?? null
            })
          },
          onDataChanged: (reason) => {
            emitChanged(reason)
          },
          onStatusChanged: (status) => {
            emitSyncStatus(status)
          }
        })
      : null

  const getSyncStatus = (): CalendarSyncStatusSnapshot => {
    if (!syncEngine) {
      const cfg = readSyncSettings()
      return disabledSyncStatus(cfg.serverName)
    }
    return syncEngine.getStatus()
  }

  const runSyncNow = async (): Promise<CalendarSyncStatusSnapshot> => {
    if (!syncEngine) {
      return disabledSyncStatus(readSyncSettings().serverName)
    }
    const wasAuthRequired = syncEngine.getStatus().state === 'auth_required'
    const nextStatus = await syncEngine.syncNow()
    const cfg = readSyncSettings()
    if (
      wasAuthRequired &&
      nextStatus.state === 'idle' &&
      cfg.enabled &&
      cfg.serverName &&
      readSyncAdapter() === 'mcp' &&
      cfg.intervalMinutes > 0
    ) {
      syncEngine.startPolling()
    }
    return nextStatus
  }

  const applyPollingConfig = (): void => {
    if (!syncEngine || disposed) return
    const cfg = readSyncSettings()
    if (cfg.enabled && cfg.serverName && readSyncAdapter() === 'mcp') {
      syncEngine.refreshConfigStatus()
      if (cfg.intervalMinutes > 0) {
        syncEngine.startPolling()
      } else {
        syncEngine.stopPolling()
      }
      return
    }
    syncEngine.stopPolling()
    syncEngine.refreshConfigStatus()
    if (syncEngine.getStatus().state !== 'disabled') {
      void syncEngine.syncNow()
    }
  }

  const notifyMutation = (mutation: CalendarMutationEvent): void => {
    emitChanged(mutation.action)
    if (syncEngine && readAutoPushOnChange()) {
      syncEngine.handleLocalMutation(mutation)
    }
  }

  const bridge: CalendarGlobalBridge = {
    projectPath: ctx.projectPath,
    getActiveContext: () => (activeContext ? { ...activeContext } : null),
    notifyChanged: () => emitChanged('local'),
    notifyMutation,
    syncNow: runSyncNow
  }
  globalThis.__PIFRAME_CALENDAR__ = bridge

  // Start background polling strictly when project-scoped sync is enabled.
  const initialSyncConfig = readSyncSettings()
  if (
    syncEngine &&
    initialSyncConfig.enabled &&
    initialSyncConfig.serverName &&
    readSyncAdapter() === 'mcp' &&
    initialSyncConfig.intervalMinutes > 0
  ) {
    syncEngine.startPolling()
  }

  const unsubscribeSettings = ctx.settings.onChange((event) => {
    if (disposed) return
    if (event.extensionId && event.extensionId !== EXTENSION_ID) return
    if (event.target && event.target !== 'piframe') return

    const key = event.key
    if (!key || key.startsWith('sync.')) {
      applyPollingConfig()
    }
    if (!key || key.startsWith('ui.')) {
      emitChanged('settings')
    }
  })

  const unsubscribeResume = ctx.onSystemResume(() => {
    if (disposed || !syncEngine) return
    const cfg = readSyncSettings()
    if (!cfg.enabled || !cfg.serverName || readSyncAdapter() !== 'mcp') return
    void runSyncNow()
  })

  // ---------------------------------------------------------------------------
  // Snapshot & Read RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('calendar.getSnapshot', (params): CalendarSnapshot => {
    const rec = optionalObject(params)
    const start = optionalString(rec, 'start')
    const end = optionalString(rec, 'end')
    const calendarId = optionalString(rec, 'calendarId')
    const query = optionalString(rec, 'query')

    const syncSettings = readSyncSettings()
    const uiSettings = readUiSettings()
    const syncStatus = getSyncStatus()

    if (!store) {
      return {
        calendars: [],
        occurrences: [],
        events: [],
        syncStatus,
        uiSettings,
        syncSettings,
        generatedAt: new Date().toISOString()
      }
    }

    const calendars = store.listCalendars()
    const occurrences = store.listEvents({
      ...(start !== undefined ? { start } : {}),
      ...(end !== undefined ? { end } : {}),
      ...(calendarId !== undefined ? { calendarId } : {}),
      ...(query !== undefined ? { query } : {}),
      expandRecurrence: true
    })
    const events = store.listRawEvents(calendarId)

    return {
      calendars,
      occurrences,
      events,
      syncStatus,
      uiSettings,
      syncSettings,
      generatedAt: new Date().toISOString()
    }
  })

  ctx.registerRpc('calendar.getEvent', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'calendar.getEvent')
    const id = requireString(rec, 'id')
    return activeStore.getEvent(id)
  })

  // ---------------------------------------------------------------------------
  // Calendar CRUD RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('calendar.createCalendar', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'calendar.createCalendar')
    const created = activeStore.createCalendar(rec as unknown as CreateCalendarInput)
    emitChanged('calendar_create')
    return created
  })

  ctx.registerRpc('calendar.updateCalendar', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'calendar.updateCalendar')
    const id = requireString(rec, 'id')
    const { id: _id, ...patch } = rec
    const updated = activeStore.updateCalendar(id, patch as UpdateCalendarInput)
    emitChanged('calendar_update')
    return updated
  })

  ctx.registerRpc('calendar.ensureRemoteCalendar', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'calendar.ensureRemoteCalendar')
    const remoteCalendarId = requireString(rec, 'remoteCalendarId')
    const name = requireString(rec, 'name')
    const serverName = optionalString(rec, 'serverName')
    const providerKey = optionalString(rec, 'providerKey')
    const color = optionalString(rec, 'color')
    const timezone = optionalString(rec, 'timezone')
    const timeZone = optionalString(rec, 'timeZone')
    const description = optionalString(rec, 'description')
    const rawDirection = optionalString(rec, 'syncDirection')
    const syncDirection =
      rawDirection !== undefined && VALID_DIRECTIONS.has(rawDirection as CalendarSyncDirection)
        ? (rawDirection as CalendarSyncDirection)
        : undefined
    const accessRole = optionalString(rec, 'accessRole')

    const existingIds = new Set(activeStore.listCalendars().map((c) => c.id))
    const ensured = activeStore.upsertRemoteCalendar({
      remoteCalendarId,
      name,
      ...(serverName !== undefined ? { serverName } : {}),
      ...(providerKey !== undefined ? { providerKey } : {}),
      ...(color !== undefined ? { color } : {}),
      ...(timezone !== undefined ? { timezone } : {}),
      ...(timeZone !== undefined ? { timeZone } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(syncDirection !== undefined ? { syncDirection } : {}),
      ...(accessRole !== undefined ? { accessRole } : {})
    })
    emitChanged(existingIds.has(ensured.id) ? 'calendar_update' : 'calendar_create')
    return ensured
  })

  ctx.registerRpc('calendar.deleteCalendar', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'calendar.deleteCalendar')
    const id = requireString(rec, 'id')
    const result = activeStore.deleteCalendar(id)
    if (result.deleted) {
      if (ctx.projectPath) {
        const currentLinks = normalizeLinkedCalendars(
          ctx.settings.get('sync.linkedCalendars', 'project')
        )
        const nextLinks = currentLinks.filter((link) => link.localCalendarId !== id)
        if (nextLinks.length !== currentLinks.length) {
          ctx.settings.set('sync.linkedCalendars', nextLinks, 'project')
        }
      }
      if (syncStateStore) {
        try {
          const currentState = syncStateStore.read()
          const hasOutbox = currentState.outbox.some((op) => op.calendarId === id)
          const hasToken = Object.prototype.hasOwnProperty.call(currentState.syncTokens, id)
          const hasLastSynced = Object.prototype.hasOwnProperty.call(
            currentState.lastSyncedAtByCalendar,
            id
          )
          if (hasOutbox || hasToken || hasLastSynced) {
            syncStateStore.mutate((state) => {
              state.outbox = state.outbox.filter((op) => op.calendarId !== id)
              delete state.syncTokens[id]
              delete state.lastSyncedAtByCalendar[id]
            })
            if (hasOutbox) {
              syncEngine?.syncPendingOutboxCount()
            }
          }
        } catch {
          // Ignore unreadable sync-state.json while deleting a local calendar.
        }
      }
    }
    if (activeContext && activeContext.selectedCalendarIds.includes(id)) {
      activeContext = {
        ...activeContext,
        selectedCalendarIds: activeContext.selectedCalendarIds.filter((calId) => calId !== id)
      }
    }
    emitChanged('calendar_delete')
    return result
  })

  // ---------------------------------------------------------------------------
  // Event CRUD RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('calendar.createEvent', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'calendar.createEvent')
    const created = activeStore.createEvent(rec as unknown as CreateEventInput)
    notifyMutation({
      localCalendarId: created.calendarId,
      localEventId: created.id,
      action: 'create'
    })
    return created
  })

  ctx.registerRpc('calendar.updateEvent', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'calendar.updateEvent')
    const id = requireString(rec, 'id')
    const { id: _id, ...patch } = rec
    const updated = activeStore.updateEvent(id, patch as UpdateEventInput)
    notifyMutation({
      localCalendarId: updated.calendarId,
      localEventId: updated.id,
      action: 'update',
      ...(updated.remote?.calendarId ? { remoteCalendarId: updated.remote.calendarId } : {}),
      ...(updated.remote?.eventId ? { remoteEventId: updated.remote.eventId } : {})
    })
    return updated
  })

  ctx.registerRpc('calendar.deleteEvent', (params) => {
    const activeStore = requireStore()
    const rec = requireObject(params, 'calendar.deleteEvent')
    const id = requireString(rec, 'id')
    const result = activeStore.deleteEvent(id, { recordTombstone: true })
    if (activeContext?.selectedEventId === id) {
      activeContext = { ...activeContext, selectedEventId: null, activeEventTitle: undefined }
    }
    if (result.deleted && result.event) {
      notifyMutation({
        localCalendarId: result.event.calendarId,
        localEventId: result.event.id,
        action: 'delete',
        ...(result.event.remote?.calendarId
          ? { remoteCalendarId: result.event.remote.calendarId }
          : {}),
        ...(result.event.remote?.eventId ? { remoteEventId: result.event.remote.eventId } : {})
      })
    }
    return result
  })

  // ---------------------------------------------------------------------------
  // Active Context RPC
  // ---------------------------------------------------------------------------

  ctx.registerRpc('calendar.setActiveContext', (params): CalendarActiveContext => {
    const rec = requireObject(params, 'calendar.setActiveContext')
    const rawView = rec.view
    if (typeof rawView !== 'string' || !VALID_VIEWS.has(rawView as CalendarViewMode)) {
      throw new CalendarValidationError(
        'Invalid "view" parameter: expected "month", "week", "day", or "agenda"'
      )
    }
    const anchorDate =
      typeof rec.anchorDate === 'string' && rec.anchorDate.trim().length > 0
        ? rec.anchorDate.trim()
        : new Date().toISOString().slice(0, 10)
    const selectedEventId =
      typeof rec.selectedEventId === 'string' && rec.selectedEventId.trim().length > 0
        ? rec.selectedEventId.trim()
        : null
    const selectedCalendarIds = Array.isArray(rec.selectedCalendarIds)
      ? rec.selectedCalendarIds.filter((id): id is string => typeof id === 'string')
      : []
    const activeEventTitle =
      typeof rec.activeEventTitle === 'string' && rec.activeEventTitle.trim().length > 0
        ? rec.activeEventTitle.trim()
        : undefined

    activeContext = {
      view: rawView as CalendarViewMode,
      anchorDate,
      selectedEventId,
      selectedCalendarIds,
      ...(activeEventTitle !== undefined ? { activeEventTitle } : {})
    }
    return { ...activeContext }
  })

  // ---------------------------------------------------------------------------
  // MCP Discovery & Sync RPCs
  // ---------------------------------------------------------------------------

  ctx.registerRpc('calendar.listMcpServers', () => ctx.mcp.listServers())

  ctx.registerRpc('calendar.probeSync', async (params): Promise<CalendarProbeResult> => {
    const rec = requireObject(params, 'calendar.probeSync')
    const serverName = requireString(rec, 'serverName')
    const preset = normalizePreset(rec.preset)
    const customTools = normalizeCustomTools(rec.customTools) ?? null

    const adapter = createMcpCalendarSyncAdapter({
      mcp: ctx.mcp,
      serverName,
      preset,
      customTools
    })

    const probe = await adapter.probe()
    if (!probe.ok) {
      return {
        ok: false,
        serverName,
        detectedPreset: probe.detectedPreset ?? null,
        toolCount: probe.toolsFound?.length ?? 0,
        ...(probe.toolsFound ? { toolsFound: probe.toolsFound } : {}),
        matchedTools: probe.matchedTools ?? {},
        calendars: [],
        needsAuth: Boolean(probe.authRequired),
        ...(probe.authLayer ? { authLayer: probe.authLayer } : {}),
        ...(probe.connectUrl ? { connectUrl: probe.connectUrl } : {}),
        ...(probe.error ? { error: probe.error } : {})
      }
    }

    try {
      const calendars = await adapter.listRemoteCalendars()
      return {
        ok: true,
        serverName,
        detectedPreset: probe.detectedPreset ?? null,
        toolCount: probe.toolsFound?.length ?? 0,
        ...(probe.toolsFound ? { toolsFound: probe.toolsFound } : {}),
        matchedTools: probe.matchedTools ?? {},
        calendars
      }
    } catch (err) {
      if (err instanceof CalendarSyncAuthRequiredError) {
        return {
          ok: false,
          serverName,
          detectedPreset: probe.detectedPreset ?? null,
          toolCount: probe.toolsFound?.length ?? 0,
          ...(probe.toolsFound ? { toolsFound: probe.toolsFound } : {}),
          matchedTools: probe.matchedTools ?? {},
          calendars: [],
          needsAuth: true,
          authLayer: err.layer,
          ...(err.connectUrl ? { connectUrl: err.connectUrl } : {}),
          error: err.message
        }
      }
      return {
        ok: false,
        serverName,
        detectedPreset: probe.detectedPreset ?? null,
        toolCount: probe.toolsFound?.length ?? 0,
        ...(probe.toolsFound ? { toolsFound: probe.toolsFound } : {}),
        matchedTools: probe.matchedTools ?? {},
        calendars: [],
        error: err instanceof Error ? err.message : String(err)
      }
    }
  })

  ctx.registerRpc('calendar.syncNow', async () => runSyncNow())

  ctx.registerRpc('calendar.getSyncStatus', () => getSyncStatus())

  ctx.registerRpc('calendar.getSyncLogs', (): SyncLogEntry[] => {
    if (!syncStateStore) return []
    return syncStateStore.read().log
  })

  ctx.registerRpc('calendar.clearSyncLogs', () => {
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
    if (globalThis.__PIFRAME_CALENDAR__ === bridge) {
      delete globalThis.__PIFRAME_CALENDAR__
    }
  }
}

export default activate
