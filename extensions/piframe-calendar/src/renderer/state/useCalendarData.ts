/**
 * Live calendar data hook for the workspace UI.
 *
 * Out-of-order RPC invariant:
 * - `snapshotSeqRef` tracks ONLY `calendar.getSnapshot` calls.
 * - Parallel `calendar.syncStatus` events update `syncStatus` independently via
 *   `syncStatusSeqRef` and NEVER bump `snapshotSeqRef` or drop an in-flight snapshot.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  EVENT_CALENDAR_CHANGED,
  EVENT_CALENDAR_SYNC_STATUS,
  EXTENSION_ID,
  type CalendarActiveContext,
  type CalendarEvent,
  type CalendarOccurrence,
  type CalendarRecord,
  type CalendarSnapshot,
  type CalendarSyncSettings,
  type CalendarSyncStatusSnapshot,
  type CalendarUiSettings,
  type CreateCalendarInput,
  type CreateEventInput,
  type UpdateCalendarInput,
  type UpdateEventInput,
  type WorkspaceExtensionContext
} from '../../shared/types'

export const DEFAULT_UI_SETTINGS: CalendarUiSettings = {
  defaultView: 'week',
  weekStartsOn: 1,
  defaultTimezone: 'UTC',
  workingHoursStart: 9,
  workingHoursEnd: 17,
  showWeekNumbers: false,
  defaultEventDurationMinutes: 60,
  timeFormat: '24h'
}

export const DEFAULT_SYNC_SETTINGS: CalendarSyncSettings = {
  enabled: false,
  serverName: null,
  preset: 'auto',
  direction: 'two-way',
  conflictPolicy: 'last-write-wins',
  intervalMinutes: 2,
  lookbackDays: 90,
  lookaheadDays: 365,
  linkedCalendars: []
}

export const DEFAULT_SYNC_STATUS: CalendarSyncStatusSnapshot = {
  state: 'disabled',
  enabled: false,
  serverName: null,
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

export interface UseCalendarDataOptions {
  range: { start: string; end: string }
  query: string
}

export interface UseCalendarDataResult {
  calendars: CalendarRecord[]
  occurrences: CalendarOccurrence[]
  events: CalendarEvent[]
  uiSettings: CalendarUiSettings
  syncSettings: CalendarSyncSettings
  syncStatus: CalendarSyncStatusSnapshot
  loading: boolean
  syncingNow: boolean
  error: string | null
  reportError: (err: unknown) => void
  clearError: () => void
  refresh: () => Promise<void>
  syncNow: () => Promise<void>
  createEvent: (input: CreateEventInput) => Promise<CalendarEvent>
  updateEvent: (id: string, patch: UpdateEventInput) => Promise<CalendarEvent>
  deleteEvent: (id: string) => Promise<void>
  createCalendar: (input: CreateCalendarInput) => Promise<CalendarRecord>
  updateCalendar: (id: string, patch: UpdateCalendarInput) => Promise<CalendarRecord>
  deleteCalendar: (id: string) => Promise<void>
  setActiveContext: (active: CalendarActiveContext) => void
}

export function useCalendarData(
  ctx: WorkspaceExtensionContext,
  options: UseCalendarDataOptions
): UseCalendarDataResult {
  const { start, end } = options.range
  const query = options.query

  const [calendars, setCalendars] = useState<CalendarRecord[]>([])
  const [occurrences, setOccurrences] = useState<CalendarOccurrence[]>([])
  const [events, setEvents] = useState<CalendarEvent[]>([])
  const [uiSettings, setUiSettings] = useState<CalendarUiSettings>(DEFAULT_UI_SETTINGS)
  const [syncSettings, setSyncSettings] = useState<CalendarSyncSettings>(DEFAULT_SYNC_SETTINGS)
  const [syncStatus, setSyncStatus] = useState<CalendarSyncStatusSnapshot>(DEFAULT_SYNC_STATUS)
  const [loading, setLoading] = useState(true)
  const [syncingNow, setSyncingNow] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const snapshotSeqRef = useRef(0)
  const syncStatusEventVersionRef = useRef(0)

  const rangeRef = useRef({ start, end, query })
  rangeRef.current = { start, end, query }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const fetchSnapshot = useCallback(async (): Promise<void> => {
    const seq = ++snapshotSeqRef.current
    const statusVersionAtStart = syncStatusEventVersionRef.current
    const { start: reqStart, end: reqEnd, query: reqQuery } = rangeRef.current
    const params: Record<string, unknown> = { start: reqStart, end: reqEnd }
    const trimmed = reqQuery.trim()
    if (trimmed.length > 0) {
      params.query = trimmed
    }

    try {
      const snap = await ctx.rpc.call<CalendarSnapshot | null>('calendar.getSnapshot', params)
      if (!mountedRef.current || seq !== snapshotSeqRef.current || !snap) return
      setCalendars(snap.calendars ?? [])
      setOccurrences(snap.occurrences ?? [])
      setEvents(snap.events ?? [])
      if (snap.uiSettings) setUiSettings(snap.uiSettings)
      if (snap.syncSettings) setSyncSettings(snap.syncSettings)
      // Do not overwrite a fresher syncStatus event that arrived while getSnapshot was in flight.
      if (snap.syncStatus && syncStatusEventVersionRef.current === statusVersionAtStart) {
        setSyncStatus(snap.syncStatus)
      }
      setError(null)
    } catch (err: unknown) {
      if (!mountedRef.current || seq !== snapshotSeqRef.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current && seq === snapshotSeqRef.current) {
        setLoading(false)
      }
    }
  }, [ctx.rpc])

  useEffect(() => {
    void fetchSnapshot()
  }, [fetchSnapshot, start, end, query])

  useEffect(() => {
    const off = ctx.rpc.onEvent((evt) => {
      if (evt.extensionId && evt.extensionId !== EXTENSION_ID) return
      if (evt.event === EVENT_CALENDAR_SYNC_STATUS) {
        if (evt.payload && typeof evt.payload === 'object') {
          syncStatusEventVersionRef.current += 1
          // Intentionally NEVER touches snapshotSeqRef.current so in-flight getSnapshot completes.
          setSyncStatus(evt.payload as CalendarSyncStatusSnapshot)
        }
        return
      }
      if (evt.event === EVENT_CALENDAR_CHANGED) {
        void fetchSnapshot()
      }
    })
    return () => {
      off()
    }
  }, [ctx.rpc, fetchSnapshot])

  const syncNow = useCallback(async (): Promise<void> => {
    setSyncingNow(true)
    setError(null)
    try {
      const status = await ctx.rpc.call<CalendarSyncStatusSnapshot | null>('calendar.syncNow')
      if (mountedRef.current && status) {
        syncStatusEventVersionRef.current += 1
        setSyncStatus(status)
      }
      await fetchSnapshot()
    } catch (err: unknown) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (mountedRef.current) {
        setSyncingNow(false)
      }
    }
  }, [ctx.rpc, fetchSnapshot])

  const createEvent = useCallback(
    async (input: CreateEventInput): Promise<CalendarEvent> => {
      const created = await ctx.rpc.call<CalendarEvent>('calendar.createEvent', input)
      await fetchSnapshot()
      return created
    },
    [ctx.rpc, fetchSnapshot]
  )

  const updateEvent = useCallback(
    async (id: string, patch: UpdateEventInput): Promise<CalendarEvent> => {
      const updated = await ctx.rpc.call<CalendarEvent>('calendar.updateEvent', { id, ...patch })
      await fetchSnapshot()
      return updated
    },
    [ctx.rpc, fetchSnapshot]
  )

  const deleteEvent = useCallback(
    async (id: string): Promise<void> => {
      await ctx.rpc.call('calendar.deleteEvent', { id })
      await fetchSnapshot()
    },
    [ctx.rpc, fetchSnapshot]
  )

  const createCalendar = useCallback(
    async (input: CreateCalendarInput): Promise<CalendarRecord> => {
      const created = await ctx.rpc.call<CalendarRecord>('calendar.createCalendar', input)
      await fetchSnapshot()
      return created
    },
    [ctx.rpc, fetchSnapshot]
  )

  const updateCalendar = useCallback(
    async (id: string, patch: UpdateCalendarInput): Promise<CalendarRecord> => {
      const updated = await ctx.rpc.call<CalendarRecord>('calendar.updateCalendar', {
        id,
        ...patch
      })
      await fetchSnapshot()
      return updated
    },
    [ctx.rpc, fetchSnapshot]
  )

  const deleteCalendar = useCallback(
    async (id: string): Promise<void> => {
      await ctx.rpc.call('calendar.deleteCalendar', { id })
      await fetchSnapshot()
    },
    [ctx.rpc, fetchSnapshot]
  )

  const setActiveContext = useCallback(
    (active: CalendarActiveContext): void => {
      void ctx.rpc.call('calendar.setActiveContext', active).catch(() => {
        // Non-fatal awareness update.
      })
    },
    [ctx.rpc]
  )

  return {
    calendars,
    occurrences,
    events,
    uiSettings,
    syncSettings,
    syncStatus,
    loading,
    syncingNow,
    error,
    reportError: useCallback((err: unknown) => {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : String(err))
      }
    }, []),
    clearError: useCallback(() => setError(null), []),
    refresh: fetchSnapshot,
    syncNow,
    createEvent,
    updateEvent,
    deleteEvent,
    createCalendar,
    updateCalendar,
    deleteCalendar,
    setActiveContext
  }
}
