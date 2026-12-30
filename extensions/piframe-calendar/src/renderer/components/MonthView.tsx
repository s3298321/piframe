import { useMemo, type CSSProperties, type JSX } from 'react'
import type { CalendarOccurrence, CalendarRecord } from '../../shared/types'
import {
  WEEKDAY_SHORT,
  formatTimeFromIso,
  getIsoWeekNumber,
  getMonthGridDates,
  getTodayDateOnly,
  getWeekdayOrder,
  occurrenceOverlapsDate,
  parseYmdParts
} from '../dateUtils'

const MAX_VISIBLE_CHIPS = 3

export interface MonthViewProps {
  anchorDate: string
  weekStartsOn: number
  showWeekNumbers: boolean
  timeFormat: '12h' | '24h'
  occurrences: CalendarOccurrence[]
  calendarsById: Map<string, CalendarRecord>
  onOpenEvent: (occ: CalendarOccurrence) => void
  onCreateAtDate: (date: string) => void
  onJumpToDay: (date: string) => void
}

export function MonthView({
  anchorDate,
  weekStartsOn,
  showWeekNumbers,
  timeFormat,
  occurrences,
  calendarsById,
  onOpenEvent,
  onCreateAtDate,
  onJumpToDay
}: MonthViewProps): JSX.Element {
  const today = getTodayDateOnly()
  const anchorParts = parseYmdParts(anchorDate)
  const weekdayOrder = useMemo(() => getWeekdayOrder(weekStartsOn), [weekStartsOn])
  const gridDates = useMemo(
    () => getMonthGridDates(anchorDate, weekStartsOn),
    [anchorDate, weekStartsOn]
  )

  const weeks = useMemo(() => {
    const out: string[][] = []
    for (let i = 0; i < gridDates.length; i += 7) {
      out.push(gridDates.slice(i, i + 7))
    }
    return out
  }, [gridDates])

  const columnsTemplate = showWeekNumbers
    ? '36px repeat(7, minmax(0, 1fr))'
    : 'repeat(7, minmax(0, 1fr))'

  return (
    <div className="cal-month" role="region" aria-label="Month view">
      <div className="cal-month-weekdays" style={{ gridTemplateColumns: columnsTemplate }}>
        {showWeekNumbers && <div className="cal-month-weekday" aria-hidden="true">W</div>}
        {weekdayOrder.map((dow) => (
          <div key={dow} className="cal-month-weekday">
            {WEEKDAY_SHORT[dow]}
          </div>
        ))}
      </div>

      <div className="cal-month-grid" style={{ gridTemplateColumns: columnsTemplate }}>
        {weeks.map((week) => (
          <MonthWeekRow
            key={week[0]}
            week={week}
            showWeekNumbers={showWeekNumbers}
            anchorYear={anchorParts.year}
            anchorMonth={anchorParts.month}
            today={today}
            timeFormat={timeFormat}
            occurrences={occurrences}
            calendarsById={calendarsById}
            onOpenEvent={onOpenEvent}
            onCreateAtDate={onCreateAtDate}
            onJumpToDay={onJumpToDay}
          />
        ))}
      </div>
    </div>
  )
}

interface MonthWeekRowProps {
  week: string[]
  showWeekNumbers: boolean
  anchorYear: number
  anchorMonth: number
  today: string
  timeFormat: '12h' | '24h'
  occurrences: CalendarOccurrence[]
  calendarsById: Map<string, CalendarRecord>
  onOpenEvent: (occ: CalendarOccurrence) => void
  onCreateAtDate: (date: string) => void
  onJumpToDay: (date: string) => void
}

function MonthWeekRow({
  week,
  showWeekNumbers,
  anchorYear,
  anchorMonth,
  today,
  timeFormat,
  occurrences,
  calendarsById,
  onOpenEvent,
  onCreateAtDate,
  onJumpToDay
}: MonthWeekRowProps): JSX.Element {
  return (
    <>
      {showWeekNumbers && (
        <div className="cal-month-weeknum" aria-label={`Week ${getIsoWeekNumber(week[0])}`}>
          {getIsoWeekNumber(week[0])}
        </div>
      )}
      {week.map((date) => {
        const parts = parseYmdParts(date)
        const isOutside = parts.year !== anchorYear || parts.month !== anchorMonth
        const isToday = date === today
        const dayOccs = occurrences.filter((occ) => occurrenceOverlapsDate(occ, date))
        const visibleOccs = dayOccs.slice(0, MAX_VISIBLE_CHIPS)
        const hiddenCount = dayOccs.length - visibleOccs.length

        return (
          <div
            key={date}
            className={`cal-month-cell${isOutside ? ' is-outside' : ''}${isToday ? ' is-today' : ''}`}
            data-date={date}
            onClick={() => onCreateAtDate(date)}
          >
            <div className="cal-month-cell-head">
              <button
                type="button"
                className="cal-month-day-num"
                aria-label={`Open day ${date}`}
                onClick={(e) => {
                  e.stopPropagation()
                  onJumpToDay(date)
                }}
              >
                {parts.day}
              </button>
            </div>
            {visibleOccs.map((occ) => {
              const color = calendarsById.get(occ.calendarId)?.color ?? 'var(--status-unread)'
              const cancelled = occ.event.status === 'cancelled'
              return (
                <button
                  key={`${date}:${occ.occurrenceId}`}
                  type="button"
                  data-event-id={occ.eventId}
                  className={`cal-month-chip${occ.allDay ? ' is-all-day' : ''}${cancelled ? ' is-cancelled' : ''}`}
                  style={{ '--cal-color': color } as CSSProperties}
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenEvent(occ)
                  }}
                >
                  {!occ.allDay && (
                    <span className="cal-month-chip-time">
                      {formatTimeFromIso(occ.start, timeFormat)}
                    </span>
                  )}
                  <span className="cal-month-chip-title">{occ.event.title}</span>
                </button>
              )
            })}
            {hiddenCount > 0 && (
              <button
                type="button"
                className="cal-month-more"
                onClick={(e) => {
                  e.stopPropagation()
                  onJumpToDay(date)
                }}
              >
                +{hiddenCount} more
              </button>
            )}
          </div>
        )
      })}
    </>
  )
}
