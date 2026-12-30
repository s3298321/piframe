import { useMemo, type CSSProperties, type JSX } from 'react'
import { Badge, Button, Icon, SearchInput, StateCard } from '@piframe/ui/react'
import { addDaysDateOnly } from '../../shared/dates'
import type { CalendarOccurrence, CalendarRecord } from '../../shared/types'
import {
  extractDateOnly,
  formatDateHeading,
  formatOccurrenceTimeRange,
  getTodayDateOnly
} from '../dateUtils'

export interface AgendaViewProps {
  timeFormat: '12h' | '24h'
  occurrences: CalendarOccurrence[]
  calendarsById: Map<string, CalendarRecord>
  searchQuery: string
  onSearchChange: (value: string) => void
  onOpenEvent: (occ: CalendarOccurrence) => void
  onNewEvent: () => void
}

export function AgendaView({
  timeFormat,
  occurrences,
  calendarsById,
  searchQuery,
  onSearchChange,
  onOpenEvent,
  onNewEvent
}: AgendaViewProps): JSX.Element {
  const today = getTodayDateOnly()
  const tomorrow = addDaysDateOnly(today, 1)

  const groups = useMemo(() => {
    const sorted = [...occurrences].sort((a, b) => a.startMs - b.startMs)
    const map = new Map<string, CalendarOccurrence[]>()
    for (const occ of sorted) {
      const dateKey = extractDateOnly(occ.start)
      const list = map.get(dateKey)
      if (list) list.push(occ)
      else map.set(dateKey, [occ])
    }
    return Array.from(map.entries())
  }, [occurrences])

  return (
    <div className="cal-agenda" role="region" aria-label="Agenda view">
      <div className="cal-agenda-toolbar">
        <SearchInput
          wrapperClassName="cal-agenda-search"
          value={searchQuery}
          onValueChange={onSearchChange}
          placeholder="Search events…"
          aria-label="Search calendar events"
        />
      </div>

      {groups.length === 0 ? (
        <div className="cal-agenda-empty">
          <StateCard
            centered
            icon="calendar"
            title={searchQuery.trim() ? 'No matching events' : 'No upcoming events'}
            description={
              searchQuery.trim()
                ? 'Try clearing or broadening your search filter.'
                : 'Events scheduled in this date range will appear chronologically here.'
            }
            actions={
              <Button variant="ghost" size="sm" icon="plus" onClick={onNewEvent}>
                New Event
              </Button>
            }
          />
        </div>
      ) : (
        groups.map(([dateKey, items]) => {
          const tag = dateKey === today ? 'Today' : dateKey === tomorrow ? 'Tomorrow' : null
          return (
            <section key={dateKey} className="cal-agenda-group">
              <div className="cal-agenda-date-head">
                <span>{formatDateHeading(dateKey)}</span>
                {tag && <Badge tone="accent">{tag}</Badge>}
              </div>
              {items.map((occ) => {
                const calendar = calendarsById.get(occ.calendarId)
                const color = calendar?.color ?? 'var(--status-unread)'
                const cancelled = occ.event.status === 'cancelled'
                return (
                  <button
                    key={occ.occurrenceId}
                    type="button"
                    data-event-id={occ.eventId}
                    className={`cal-agenda-row${cancelled ? ' is-cancelled' : ''}`}
                    style={{ '--cal-color': color } as CSSProperties}
                    onClick={() => onOpenEvent(occ)}
                  >
                    <span className="cal-agenda-accent" aria-hidden="true" />
                    <span className="cal-agenda-time">
                      {formatOccurrenceTimeRange(occ, timeFormat)}
                    </span>
                    <div className="cal-agenda-info">
                      <span className="cal-agenda-title">{occ.event.title}</span>
                      <div className="cal-agenda-meta">
                        {calendar && <span>{calendar.name}</span>}
                        {occ.event.location && (
                          <span className="cal-agenda-meta-item">
                            <Icon name="globe" size={12} />
                            <span>{occ.event.location}</span>
                          </span>
                        )}
                        {occ.isRecurring && (
                          <span className="cal-agenda-meta-item">
                            <Icon name="refresh" size={12} />
                            <span>Recurring</span>
                          </span>
                        )}
                        {occ.event.remote?.eventId && (
                          <span className="cal-agenda-meta-item">
                            <Icon name="connect" size={12} />
                            <span>Synced</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                )
              })}
            </section>
          )
        })
      )}
    </div>
  )
}
