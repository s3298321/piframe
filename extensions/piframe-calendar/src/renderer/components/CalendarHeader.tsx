import type { JSX } from 'react'
import {
  Button,
  IconButton,
  SearchInput,
  SegmentedControl,
  type SegmentedOption
} from '@piframe/ui/react'
import type { CalendarSyncStatusSnapshot, CalendarViewMode } from '../../shared/types'
import { formatPeriodLabel } from '../dateUtils'
import { SyncStatusPopover } from './SyncStatusPopover'

const VIEW_OPTIONS: ReadonlyArray<SegmentedOption<CalendarViewMode>> = [
  { value: 'month', label: 'Month', ariaLabel: 'Month view' },
  { value: 'week', label: 'Week', ariaLabel: 'Week view' },
  { value: 'day', label: 'Day', ariaLabel: 'Day view' },
  { value: 'agenda', label: 'Agenda', ariaLabel: 'Agenda view' }
]

export interface CalendarHeaderProps {
  view: CalendarViewMode
  anchorDate: string
  weekStartsOn: number
  searchQuery: string
  sidebarOpen: boolean
  syncStatus: CalendarSyncStatusSnapshot
  syncingNow: boolean
  onToggleSidebar: () => void
  onViewChange: (view: CalendarViewMode) => void
  onPrev: () => void
  onNext: () => void
  onToday: () => void
  onSearchChange: (value: string) => void
  onNewEvent: () => void
  onSyncNow: () => void
  onOpenExternal: (url: string) => Promise<void>
  onOpenSettings: (tab?: string) => void
}

export function CalendarHeader({
  view,
  anchorDate,
  weekStartsOn,
  searchQuery,
  sidebarOpen,
  syncStatus,
  syncingNow,
  onToggleSidebar,
  onViewChange,
  onPrev,
  onNext,
  onToday,
  onSearchChange,
  onNewEvent,
  onSyncNow,
  onOpenExternal,
  onOpenSettings
}: CalendarHeaderProps): JSX.Element {
  const periodLabel = formatPeriodLabel(view, anchorDate, weekStartsOn)

  return (
    <header className="cal-header">
      <div className="cal-header-left">
        <IconButton
          icon="calendar"
          size="md"
          active={sidebarOpen}
          aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
          aria-pressed={sidebarOpen}
          tooltip={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
          onClick={onToggleSidebar}
        />
        <h1 className="cal-header-title">Calendar</h1>
        <div className="cal-nav-group">
          <IconButton
            icon="chevronLeft"
            size="sm"
            aria-label="Previous period"
            tooltip="Previous (←)"
            onClick={onPrev}
          />
          <Button variant="secondary" size="sm" onClick={onToday}>
            Today
          </Button>
          <IconButton
            icon="chevronRight"
            size="sm"
            aria-label="Next period"
            tooltip="Next (→)"
            onClick={onNext}
          />
        </div>
        <span className="cal-period-label" title={periodLabel}>
          {periodLabel}
        </span>
      </div>

      <div className="cal-header-center">
        <SegmentedControl
          value={view}
          options={VIEW_OPTIONS}
          ariaLabel="Calendar view"
          onChange={onViewChange}
        />
      </div>

      <div className="cal-header-right">
        <SearchInput
          wrapperClassName="cal-search-wrap"
          value={searchQuery}
          onValueChange={onSearchChange}
          placeholder="Search events…"
          aria-label="Search calendar events"
        />
        <SyncStatusPopover
          status={syncStatus}
          syncingNow={syncingNow}
          onSyncNow={onSyncNow}
          onOpenExternal={onOpenExternal}
          onOpenSettings={onOpenSettings}
        />
        <Button variant="primary" size="sm" icon="plus" onClick={onNewEvent}>
          New Event
        </Button>
      </div>
    </header>
  )
}
