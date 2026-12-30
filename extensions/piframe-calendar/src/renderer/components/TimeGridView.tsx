import { useEffect, useMemo, useRef, type CSSProperties, type JSX } from 'react'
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
const HOURS = Array.from({ length: 24 }, (_, i) => i)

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
  onCreateAtSlot: (date: string, hour: number) => void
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
  onCreateAtSlot,
  onSelectDay
}: TimeGridViewProps): JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)
  const hasScrolledRef = useRef(false)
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
      className="cal-timegrid"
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
            return (
              <div key={date} className={`cal-timegrid-col${isToday ? ' is-today' : ''}`} data-date={date}>
                {HOURS.map((hour) => {
                  const isWorking = hour >= workingHoursStart && hour < workingHoursEnd
                  return (
                    <button
                      key={hour}
                      type="button"
                      className={`cal-timegrid-slot${isWorking ? ' is-working' : ''}`}
                      aria-label={`Create event on ${date} at ${formatHourLabel(hour, timeFormat)}`}
                      style={{ top: `${hour * HOUR_HEIGHT}px`, height: `${HOUR_HEIGHT}px` }}
                      onClick={() => onCreateAtSlot(date, hour)}
                    />
                  )
                })}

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
