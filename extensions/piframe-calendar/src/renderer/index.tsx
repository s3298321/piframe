import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { createRoot } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import { Banner, LoadingState } from '@piframe/ui/react'
import { subscribeWorkspaceNavigation } from '@piframe/navigation'
import { addDaysDateOnly } from '../shared/dates'
import type {
  CalendarEvent,
  CalendarNavigationPayload,
  CalendarOccurrence,
  CalendarRecord,
  CalendarViewMode,
  CreateEventInput,
  WorkspaceExtensionContext
} from '../shared/types'
import { AgendaView } from './components/AgendaView'
import { CalendarHeader } from './components/CalendarHeader'
import { CalendarSidebar } from './components/CalendarSidebar'
import { EventDialog } from './components/EventDialog'
import { MonthView } from './components/MonthView'
import { TimeGridView } from './components/TimeGridView'
import {
  addMinutesToLocalDateTime,
  extractDateOnly,
  getTodayDateOnly,
  getVisibleRange,
  shiftAnchorDate
} from './dateUtils'
import { useCalendarData } from './state/useCalendarData'
import calendarCss from './styles.css?inline'

const STYLE_ID = 'piframe-calendar-styles'
const calendarStyles = createStyleManager(STYLE_ID, calendarCss)

type DialogState =
  | { kind: 'create'; prefill: Partial<CreateEventInput> }
  | { kind: 'view'; eventId: string; fallbackEvent: CalendarEvent }

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName.toLowerCase()
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'))
}

function isParkedOrHidden(el: HTMLElement | null): boolean {
  if (!el) return true
  if (el.closest('[inert]')) return true
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    if (window.getComputedStyle(el).visibility === 'hidden') return true
  }
  return false
}

export function CalendarApp({ ctx }: { ctx: WorkspaceExtensionContext }): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<CalendarViewMode>('week')
  const [anchorDate, setAnchorDate] = useState<string>(() => getTodayDateOnly())
  const [searchQuery, setSearchQuery] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [dialogState, setDialogState] = useState<DialogState | null>(null)
  const [appliedDefaultView, setAppliedDefaultView] = useState(false)

  // Compute range using a default weekStartsOn until settings hydrate; re-queries automatically if it differs.
  const [weekStartsOnCache, setWeekStartsOnCache] = useState(1)
  const range = useMemo(
    () => getVisibleRange(view, anchorDate, weekStartsOnCache),
    [view, anchorDate, weekStartsOnCache]
  )

  const data = useCalendarData(ctx, { range, query: searchQuery })

  useEffect(() => {
    if (data.uiSettings.weekStartsOn !== weekStartsOnCache) {
      setWeekStartsOnCache(data.uiSettings.weekStartsOn)
    }
  }, [data.uiSettings.weekStartsOn, weekStartsOnCache])

  useEffect(() => {
    if (!appliedDefaultView && !data.loading) {
      setView(data.uiSettings.defaultView)
      setAppliedDefaultView(true)
    }
  }, [appliedDefaultView, data.loading, data.uiSettings.defaultView])

  const calendarsById = useMemo(() => {
    const map = new Map<string, CalendarRecord>()
    for (const cal of data.calendars) {
      map.set(cal.id, cal)
    }
    return map
  }, [data.calendars])

  const visibleCalendarIds = useMemo(
    () => data.calendars.filter((c) => c.visible !== false).map((c) => c.id),
    [data.calendars]
  )

  const visibleOccurrences = useMemo(() => {
    return data.occurrences.filter((occ) => {
      const cal = calendarsById.get(occ.calendarId)
      return cal ? cal.visible !== false : true
    })
  }, [data.occurrences, calendarsById])

  const eventsById = useMemo(() => {
    const map = new Map<string, CalendarEvent>()
    for (const ev of data.events) {
      map.set(ev.id, ev)
    }
    for (const occ of data.occurrences) {
      if (!map.has(occ.eventId)) {
        map.set(occ.eventId, occ.event)
      }
    }
    return map
  }, [data.events, data.occurrences])

  const activeDialogEvent = useMemo(() => {
    if (!dialogState || dialogState.kind !== 'view') return null
    return eventsById.get(dialogState.eventId) ?? dialogState.fallbackEvent
  }, [dialogState, eventsById])

  const activeEventDeleted = useMemo(() => {
    if (!dialogState || dialogState.kind !== 'view') return false
    if (data.loading) return false
    return !eventsById.has(dialogState.eventId)
  }, [dialogState, data.loading, eventsById])

  // Report live active context for Pi awareness (`calendar_get_active_context`).
  useEffect(() => {
    data.setActiveContext({
      view,
      anchorDate,
      selectedEventId: dialogState?.kind === 'view' ? dialogState.eventId : null,
      selectedCalendarIds: visibleCalendarIds,
      ...(activeDialogEvent ? { activeEventTitle: activeDialogEvent.title } : {})
    })
  }, [
    data.setActiveContext,
    view,
    anchorDate,
    dialogState,
    visibleCalendarIds,
    activeDialogEvent
  ])

  const openNewEventDialog = useCallback(
    (prefill?: Partial<CreateEventInput>): void => {
      const duration = data.uiSettings.defaultEventDurationMinutes || 60
      const startLocal = prefill?.start ?? `${anchorDate}T09:00:00`
      const allDay = prefill?.allDay === true
      const endLocal =
        prefill?.end ??
        (allDay
          ? addDaysDateOnly(extractDateOnly(startLocal), 1)
          : `${addMinutesToLocalDateTime(startLocal.slice(0, 16), duration)}:00`)
      setDialogState({
        kind: 'create',
        prefill: {
          ...prefill,
          allDay,
          start: startLocal,
          end: endLocal
        }
      })
    },
    [anchorDate, data.uiSettings.defaultEventDurationMinutes]
  )

  const handleOpenOccurrence = useCallback((occ: CalendarOccurrence): void => {
    setDialogState({
      kind: 'view',
      eventId: occ.eventId,
      fallbackEvent: occ.event
    })
  }, [])

  const handleToggleCalendar = useCallback(
    (cal: CalendarRecord): void => {
      void data.updateCalendar(cal.id, { visible: cal.visible === false }).catch((err: unknown) => {
        data.reportError(err)
      })
    },
    [data.updateCalendar, data.reportError]
  )

  const eventsByIdRef = useRef(eventsById)
  eventsByIdRef.current = eventsById
  const openNewEventDialogRef = useRef(openNewEventDialog)
  openNewEventDialogRef.current = openNewEventDialog

  // Handle `calendar_navigate` tool commands from `@piframe/navigation`.
  useEffect(() => {
    return subscribeWorkspaceNavigation(ctx.navigation, () => ({
      navigate: async (payload: CalendarNavigationPayload | undefined) => {
        if (!payload || typeof payload !== 'object') return { ok: true }
        if (payload.view) {
          setView(payload.view)
          setAppliedDefaultView(true)
        }
        if (payload.date) {
          setAnchorDate(extractDateOnly(payload.date))
        }
        if (payload.action === 'create_event' || payload.prefill) {
          openNewEventDialogRef.current({
            ...(payload.calendarId ? { calendarId: payload.calendarId } : {}),
            ...(payload.date ? { start: `${extractDateOnly(payload.date)}T09:00:00` } : {}),
            ...(payload.prefill ?? {})
          })
          return { ok: true }
        }
        if (payload.eventId) {
          const found =
            eventsByIdRef.current.get(payload.eventId) ??
            (await ctx.rpc.call<CalendarEvent | null>('calendar.getEvent', { id: payload.eventId }))
          if (!found) {
            return { ok: false, error: `Event "${payload.eventId}" not found.` }
          }
          if (!payload.date) {
            setAnchorDate(extractDateOnly(found.start))
          }
          setDialogState({
            kind: 'view',
            eventId: found.id,
            fallbackEvent: found
          })
        }
        return { ok: true }
      }
    }))
  }, [ctx.navigation, ctx.rpc])

  // Keyboard shortcuts (strictly guarded against parked `[inert]` views and inputs).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isParkedOrHidden(rootRef.current)) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (isEditableElement(event.target) || isEditableElement(document.activeElement)) return
      if (dialogState) return
      if (
        document.body.querySelector('[role="dialog"], [role="alertdialog"]') ||
        (event.target instanceof Element && event.target.closest('[role="dialog"], [role="alertdialog"]'))
      ) {
        return
      }

      const key = event.key
      if (key === 't' || key === 'T') {
        event.preventDefault()
        setAnchorDate(getTodayDateOnly())
      } else if (key === 'ArrowLeft') {
        event.preventDefault()
        setAnchorDate((prev) => shiftAnchorDate(prev, view, -1))
      } else if (key === 'ArrowRight') {
        event.preventDefault()
        setAnchorDate((prev) => shiftAnchorDate(prev, view, 1))
      } else if (key === 'n' || key === 'N') {
        event.preventDefault()
        openNewEventDialog()
      } else if (key === '1') {
        event.preventDefault()
        setView('month')
      } else if (key === '2') {
        event.preventDefault()
        setView('week')
      } else if (key === '3') {
        event.preventDefault()
        setView('day')
      } else if (key === '4') {
        event.preventDefault()
        setView('agenda')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [view, dialogState, openNewEventDialog])

  const timeFormat = data.uiSettings.timeFormat ?? '24h'

  return (
    <div ref={rootRef} className="cal-root">
      <CalendarHeader
        view={view}
        anchorDate={anchorDate}
        weekStartsOn={data.uiSettings.weekStartsOn}
        sidebarOpen={sidebarOpen}
        syncStatus={data.syncStatus}
        syncingNow={data.syncingNow}
        onToggleSidebar={() => setSidebarOpen((open) => !open)}
        onViewChange={(nextView) => {
          setView(nextView)
          setAppliedDefaultView(true)
        }}
        onPrev={() => setAnchorDate((prev) => shiftAnchorDate(prev, view, -1))}
        onNext={() => setAnchorDate((prev) => shiftAnchorDate(prev, view, 1))}
        onToday={() => setAnchorDate(getTodayDateOnly())}
        onNewEvent={() => openNewEventDialog()}
        onSyncNow={() => {
          void data.syncNow()
        }}
        onOpenExternal={ctx.onOpenExternal}
        onOpenSettings={ctx.onOpenSettings}
      />

      {data.error && (
        <div className="cal-banner-strip">
          <Banner tone="err" onDismiss={data.clearError}>
            {data.error}
          </Banner>
        </div>
      )}

      <div className="cal-body">
        {sidebarOpen && (
          <CalendarSidebar
            anchorDate={anchorDate}
            weekStartsOn={data.uiSettings.weekStartsOn}
            calendars={data.calendars}
            occurrences={visibleOccurrences}
            onSelectDate={(date) => setAnchorDate(date)}
            onToggleCalendar={handleToggleCalendar}
            onCreateCalendar={data.createCalendar}
            onUpdateCalendar={data.updateCalendar}
            onDeleteCalendar={data.deleteCalendar}
            onError={data.reportError}
          />
        )}

        <main className="cal-main">
          {data.loading ? (
            <LoadingState label="Loading calendar…" />
          ) : view === 'month' ? (
            <MonthView
              anchorDate={anchorDate}
              weekStartsOn={data.uiSettings.weekStartsOn}
              showWeekNumbers={data.uiSettings.showWeekNumbers}
              timeFormat={timeFormat}
              occurrences={visibleOccurrences}
              calendarsById={calendarsById}
              onOpenEvent={handleOpenOccurrence}
              onCreateAtDate={(date) =>
                openNewEventDialog({
                  allDay: true,
                  start: date,
                  end: addDaysDateOnly(date, 1)
                })
              }
              onJumpToDay={(date) => {
                setAnchorDate(date)
                setView('day')
              }}
            />
          ) : view === 'agenda' ? (
            <AgendaView
              timeFormat={timeFormat}
              occurrences={visibleOccurrences}
              calendarsById={calendarsById}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              onOpenEvent={handleOpenOccurrence}
              onNewEvent={() => openNewEventDialog()}
            />
          ) : (
            <TimeGridView
              mode={view}
              anchorDate={anchorDate}
              weekStartsOn={data.uiSettings.weekStartsOn}
              workingHoursStart={data.uiSettings.workingHoursStart}
              workingHoursEnd={data.uiSettings.workingHoursEnd}
              timeFormat={timeFormat}
              occurrences={visibleOccurrences}
              calendarsById={calendarsById}
              onOpenEvent={handleOpenOccurrence}
              onCreateAtInterval={(date, startMinutes, endMinutes) => {
                const startH = String(Math.floor(startMinutes / 60)).padStart(2, '0')
                const startM = String(startMinutes % 60).padStart(2, '0')
                const start = `${date}T${startH}:${startM}:00`
                let end: string
                if (endMinutes >= 24 * 60) {
                  end = `${addDaysDateOnly(date, 1)}T00:00:00`
                } else {
                  const endH = String(Math.floor(endMinutes / 60)).padStart(2, '0')
                  const endM = String(endMinutes % 60).padStart(2, '0')
                  end = `${date}T${endH}:${endM}:00`
                }
                openNewEventDialog({ allDay: false, start, end })
              }}
              onSelectDay={(date) => {
                setAnchorDate(date)
                if (view === 'week') {
                  setView('day')
                }
              }}
            />
          )}
        </main>
      </div>

      {dialogState && (
        <EventDialog
          key={dialogState.kind === 'create' ? 'create' : `view:${dialogState.eventId}`}
          mode={dialogState.kind}
          event={activeDialogEvent}
          prefill={dialogState.kind === 'create' ? dialogState.prefill : undefined}
          calendars={data.calendars}
          defaultTimezone={data.uiSettings.defaultTimezone}
          timeFormat={timeFormat}
          deletedExternally={activeEventDeleted}
          onSaveCreate={data.createEvent}
          onSaveUpdate={data.updateEvent}
          onDelete={data.deleteEvent}
          onOpenExternal={ctx.onOpenExternal}
          onClose={() => setDialogState(null)}
        />
      )}
    </div>
  )
}

export function mount(container: HTMLElement, ctx: WorkspaceExtensionContext): () => void {
  const removeStyles = calendarStyles.acquire()
  const root = createRoot(container)
  root.render(<CalendarApp ctx={ctx} />)
  return () => {
    root.unmount()
    removeStyles()
  }
}

export default mount
