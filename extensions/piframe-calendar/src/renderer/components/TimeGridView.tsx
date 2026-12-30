import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX
} from 'react'
import type { CalendarOccurrence, CalendarRecord } from '../../shared/types'
import {
  WEEKDAY_SHORT,
  formatHourLabel,
  formatOccurrenceTimeRange,
  getDayOfWeek,
  getTodayDateOnly,
  getWeekDates,
  layoutOverlappingEvents,
  occurrenceOverlapsDate,
  parseYmdParts
} from '../dateUtils'

const HOUR_HEIGHT = 48
const SLOT_MINUTES = 30
const SLOT_HEIGHT = HOUR_HEIGHT / (60 / SLOT_MINUTES) // 24px per 30-min block
const SLOTS_PER_DAY = (24 * 60) / SLOT_MINUTES // 48 slots
const HOURS = Array.from({ length: 24 }, (_, i) => i)
const SLOTS = Array.from({ length: SLOTS_PER_DAY }, (_, i) => i)

interface DragSelection {
  date: string
  anchorSlot: number
  currentSlot: number
  colTop: number
  colHeight: number
}

function clampSlot(slot: number): number {
  return Math.max(0, Math.min(SLOTS_PER_DAY - 1, slot))
}

function formatMinutesLabel(totalMinutes: number, timeFormat: '12h' | '24h'): string {
  const clamped = Math.max(0, Math.min(24 * 60, totalMinutes))
  const hour24 = Math.floor(clamped / 60)
  const minute = clamped % 60
  const mm = String(minute).padStart(2, '0')
  if (timeFormat === '24h') {
    return `${String(hour24).padStart(2, '0')}:${mm}`
  }
  if (hour24 === 24) return '12:00 AM'
  const period = hour24 >= 12 ? 'PM' : 'AM'
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12
  return `${hour12}:${mm} ${period}`
}

export interface TimeGridViewProps {
  mode: 'week' | 'day'
  anchorDate: string
  weekStartsOn: number
  workingHoursStart: number
  workingHoursEnd: number
  timeFormat: '12h' | '24h'
  occurrences: CalendarOccurrence[]
  calendarsById: Map<string, CalendarRecord>
  onOpenEvent: (occ: CalendarOccurrence) => void
  onCreateAtInterval: (date: string, startMinutes: number, endMinutes: number) => void
  onSelectDay: (date: string) => void
}

export function TimeGridView({
  mode,
  anchorDate,
  weekStartsOn,
  workingHoursStart,
  workingHoursEnd,
  timeFormat,
  occurrences,
  calendarsById,
  onOpenEvent,
  onCreateAtInterval,
  onSelectDay
}: TimeGridViewProps): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const hasScrolledRef = useRef(false)
  const dragRef = useRef<DragSelection | null>(null)
  const [dragSelection, setDragSelection] = useState<DragSelection | null>(null)

  const today = getTodayDateOnly()
  const now = new Date()
  const nowMinutes = now.getHours() * 60 + now.getMinutes()

  const days = useMemo(
    () => (mode === 'day' ? [anchorDate] : getWeekDates(anchorDate, weekStartsOn)),
    [mode, anchorDate, weekStartsOn]
  )

  useEffect(() => {
    if (hasScrolledRef.current) return
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = Math.max(0, (workingHoursStart - 1) * HOUR_HEIGHT)
    hasScrolledRef.current = true
  }, [workingHoursStart])

  const onCreateRef = useRef(onCreateAtInterval)
  onCreateRef.current = onCreateAtInterval

  useEffect(() => {
    if (!dragSelection) return

    const computeSlotFromPointer = (clientY: number, current: DragSelection): number => {
      if (current.colHeight > 0) {
        const relY = clientY - current.colTop
        return clampSlot(Math.floor(relY / SLOT_HEIGHT))
      }
      return current.currentSlot
    }

    const handleMouseMove = (event: MouseEvent): void => {
      if (rootRef.current?.closest('[inert]')) return
      const active = dragRef.current
      if (!active) return
      // Allow slot-target fallback in jsdom where getBoundingClientRect() may return height 0.
      let nextSlot = computeSlotFromPointer(event.clientY, active)
      if (active.colHeight === 0 && event.target instanceof HTMLElement) {
        const slotEl = event.target.closest<HTMLElement>('[data-slot-index]')
        if (slotEl && slotEl.dataset.slotDate === active.date) {
          const parsed = Number.parseInt(slotEl.dataset.slotIndex ?? '', 10)
          if (!Number.isNaN(parsed)) {
            nextSlot = clampSlot(parsed)
          }
        }
      }
      if (nextSlot !== active.currentSlot) {
        const updated: DragSelection = { ...active, currentSlot: nextSlot }
        dragRef.current = updated
        setDragSelection(updated)
      }
    }

    const handleMouseUp = (): void => {
      const active = dragRef.current
      dragRef.current = null
      setDragSelection(null)
      if (!active) return
      if (rootRef.current?.closest('[inert]')) return
      const startSlot = Math.min(active.anchorSlot, active.currentSlot)
      const endSlotExclusive = Math.max(active.anchorSlot, active.currentSlot) + 1
      onCreateRef.current(
        active.date,
        startSlot * SLOT_MINUTES,
        Math.min(24 * 60, endSlotExclusive * SLOT_MINUTES)
      )
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && dragRef.current) {
        event.preventDefault()
        dragRef.current = null
        setDragSelection(null)
      }
    }

    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [Boolean(dragSelection)])

  const startDragAtSlot = (date: string, slotIndex: number, colEl: HTMLElement | null): void => {
    const rect = colEl?.getBoundingClientRect()
    const next: DragSelection = {
      date,
      anchorSlot: clampSlot(slotIndex),
      currentSlot: clampSlot(slotIndex),
      colTop: rect?.top ?? 0,
      colHeight: rect?.height ?? 0
    }
    dragRef.current = next
    setDragSelection(next)
  }

  const columnsTemplate = `56px repeat(${days.length}, minmax(0, 1fr))`

  const allDayByDay = useMemo(() => {
    return days.map((date) =>
      occurrences.filter((occ) => occ.allDay && occurrenceOverlapsDate(occ, date))
    )
  }, [days, occurrences])

  const hasAnyAllDay = allDayByDay.some((list) => list.length > 0)

  const positionedByDay = useMemo(() => {
    return days.map((date) => {
      const dayOccs = occurrences.filter((occ) => !occ.allDay && occurrenceOverlapsDate(occ, date))
      return layoutOverlappingEvents(dayOccs, date)
    })
  }, [days, occurrences])

  return (
    <div
      ref={rootRef}
      className={`cal-timegrid${dragSelection ? ' is-selecting' : ''}`}
      role="region"
      aria-label={mode === 'week' ? 'Week view' : 'Day view'}
    >
      <div className="cal-timegrid-header" style={{ gridTemplateColumns: columnsTemplate }}>
        <div className="cal-timegrid-gutter-head" aria-hidden="true" />
        {days.map((date) => {
          const dow = getDayOfWeek(date)
          const parts = parseYmdParts(date)
          const isToday = date === today
          return (
            <button
              key={date}
              type="button"
              className={`cal-timegrid-day-head${isToday ? ' is-today' : ''}`}
              onClick={() => onSelectDay(date)}
            >
              <span className="cal-timegrid-dow">{WEEKDAY_SHORT[dow]}</span>
              <span className="cal-timegrid-dom">{parts.day}</span>
            </button>
          )
        })}
      </div>

      {hasAnyAllDay && (
        <div className="cal-allday-row" style={{ gridTemplateColumns: columnsTemplate }}>
          <div className="cal-allday-gutter">All day</div>
          {days.map((date, idx) => (
            <div key={date} className="cal-allday-cell">
              {allDayByDay[idx].map((occ) => {
                const color = calendarsById.get(occ.calendarId)?.color ?? 'var(--status-unread)'
                const cancelled = occ.event.status === 'cancelled'
                return (
                  <button
                    key={`${date}:${occ.occurrenceId}`}
                    type="button"
                    data-event-id={occ.eventId}
                    className={`cal-month-chip is-all-day${cancelled ? ' is-cancelled' : ''}`}
                    style={{ '--cal-color': color } as CSSProperties}
                    onClick={() => onOpenEvent(occ)}
                  >
                    <span className="cal-month-chip-title">{occ.event.title}</span>
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      )}

      <div className="cal-timegrid-scroll" ref={scrollRef}>
        <div
          className="cal-timegrid-canvas"
          style={{
            gridTemplateColumns: columnsTemplate,
            height: `${HOURS.length * HOUR_HEIGHT}px`
          }}
        >
          <div className="cal-timegrid-gutter" aria-hidden="true">
            {HOURS.map((hour) => (
              <span
                key={hour}
                className="cal-timegrid-hour-label"
                style={{ top: `${hour * HOUR_HEIGHT}px` }}
              >
                {hour > 0 ? formatHourLabel(hour, timeFormat) : ''}
              </span>
            ))}
          </div>

          {days.map((date, dayIdx) => {
            const isToday = date === today
            const positioned = positionedByDay[dayIdx]
            const colDrag = dragSelection && dragSelection.date === date ? dragSelection : null
            const dragStartSlot = colDrag ? Math.min(colDrag.anchorSlot, colDrag.currentSlot) : 0
            const dragEndSlot = colDrag ? Math.max(colDrag.anchorSlot, colDrag.currentSlot) + 1 : 0

            return (
              <div key={date} className={`cal-timegrid-col${isToday ? ' is-today' : ''}`} data-date={date}>
                {SLOTS.map((slotIndex) => {
                  const startMin = slotIndex * SLOT_MINUTES
                  const hour = Math.floor(startMin / 60)
                  const isHalfHour = startMin % 60 === 30
                  const isWorking = hour >= workingHoursStart && hour < workingHoursEnd
                  return (
                    <button
                      key={slotIndex}
                      type="button"
                      data-slot-date={date}
                      data-slot-index={slotIndex}
                      className={[
                        'cal-timegrid-slot',
                        isHalfHour ? 'is-half-hour' : 'is-hour-start',
                        isWorking ? 'is-working' : ''
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      aria-label={`Create event on ${date} at ${formatMinutesLabel(startMin, timeFormat)}`}
                      style={{ top: `${slotIndex * SLOT_HEIGHT}px`, height: `${SLOT_HEIGHT}px` }}
                      onMouseDown={(e) => {
                        if (e.button !== 0) return
                        e.preventDefault()
                        startDragAtSlot(date, slotIndex, e.currentTarget.parentElement)
                      }}
                      onMouseEnter={() => {
                        const active = dragRef.current
                        if (active && active.date === date && active.currentSlot !== slotIndex) {
                          const updated: DragSelection = { ...active, currentSlot: slotIndex }
                          dragRef.current = updated
                          setDragSelection(updated)
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          onCreateAtInterval(date, startMin, Math.min(24 * 60, startMin + SLOT_MINUTES))
                        }
                      }}
                    />
                  )
                })}

                {colDrag && (
                  <div
                    className="cal-drag-selection"
                    style={{
                      top: `${dragStartSlot * SLOT_HEIGHT}px`,
                      height: `${(dragEndSlot - dragStartSlot) * SLOT_HEIGHT}px`
                    }}
                    aria-hidden="true"
                  >
                    <span className="cal-drag-selection-label">
                      {formatMinutesLabel(dragStartSlot * SLOT_MINUTES, timeFormat)} –{' '}
                      {formatMinutesLabel(Math.min(24 * 60, dragEndSlot * SLOT_MINUTES), timeFormat)}
                    </span>
                  </div>
                )}

                {isToday && (
                  <div
                    className="cal-now-line"
                    style={{ top: `${(nowMinutes / 60) * HOUR_HEIGHT}px` }}
                    aria-hidden="true"
                  />
                )}

                {positioned.map((item) => {
                  const color = calendarsById.get(item.occurrence.calendarId)?.color ?? 'var(--status-unread)'
                  const top = (item.startMin / 60) * HOUR_HEIGHT
                  const height = Math.max(22, ((item.endMin - item.startMin) / 60) * HOUR_HEIGHT)
                  const widthPct = 100 / item.colCount
                  const leftPct = item.col * widthPct
                  const cancelled = item.occurrence.event.status === 'cancelled'
                  return (
                    <button
                      key={`${date}:${item.occurrence.occurrenceId}`}
                      type="button"
                      data-event-id={item.occurrence.eventId}
                      className={`cal-event-block${cancelled ? ' is-cancelled' : ''}`}
                      style={
                        {
                          top: `${top}px`,
                          height: `${height}px`,
                          left: `calc(${leftPct}% + 3px)`,
                          width: `calc(${widthPct}% - 6px)`,
                          '--cal-color': color
                        } as CSSProperties
                      }
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation()
                        onOpenEvent(item.occurrence)
                      }}
                    >
                      <span className="cal-event-block-title">{item.occurrence.event.title}</span>
                      {height >= 34 && (
                        <span className="cal-event-block-meta">
                          {formatOccurrenceTimeRange(item.occurrence, timeFormat)}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
