import type { JSX } from 'react'
import {
  Button,
  IconButton,
  PillBar,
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
  sidebarOpen: boolean
  syncStatus: CalendarSyncStatusSnapshot
  syncingNow: boolean
  onToggleSidebar: () => void
  onViewChange: (view: CalendarViewMode) => void
  onPrev: () => void
  onNext: () => void
  onToday: () => void
  onNewEvent: () => void
  onSyncNow: () => void
  onOpenExternal: (url: string) => Promise<void>
  onOpenSettings: (tab?: string) => void
}

export function CalendarHeader({
  view,
  anchorDate,
  weekStartsOn,
  sidebarOpen,
  syncStatus,
  syncingNow,
  onToggleSidebar,
  onViewChange,
  onPrev,
  onNext,
  onToday,
  onNewEvent,
  onSyncNow,
  onOpenExternal,
  onOpenSettings
}: CalendarHeaderProps): JSX.Element {
  const periodLabel = formatPeriodLabel(view, anchorDate, weekStartsOn)

  return (
    <header className="cal-header" aria-label="Calendar toolbar">
      <div className="cal-header-left">
        <PillBar className="cal-header-pill cal-header-pill--nav">
          <IconButton
            icon="panelLeft"
            size="sm"
            active={sidebarOpen}
            aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
            aria-pressed={sidebarOpen}
            tooltip={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
            onClick={onToggleSidebar}
          />
          <span className="cal-pill-sep" aria-hidden="true" />
          <IconButton
            icon="chevronLeft"
            size="sm"
            aria-label="Previous period"
            tooltip="Previous (←)"
            onClick={onPrev}
          />
          <Button variant="ghost" size="sm" onClick={onToday}>
            Today
          </Button>
          <IconButton
            icon="chevronRight"
            size="sm"
            aria-label="Next period"
            tooltip="Next (→)"
            onClick={onNext}
          />
          <span className="cal-pill-sep" aria-hidden="true" />
          <span className="cal-period-label" title={periodLabel}>
            {periodLabel}
          </span>
        </PillBar>
      </div>

      <div className="cal-header-center">
        <SegmentedControl
          variant="glass"
          value={view}
          options={VIEW_OPTIONS}
          ariaLabel="Calendar view"
          onChange={onViewChange}
        />
      </div>

      <div className="cal-header-right">
        <PillBar className="cal-header-pill">
          <SyncStatusPopover
            status={syncStatus}
            syncingNow={syncingNow}
            onSyncNow={onSyncNow}
            onOpenExternal={onOpenExternal}
            onOpenSettings={onOpenSettings}
          />
          <Button variant="ghost" size="sm" icon="plus" onClick={onNewEvent}>
            New Event
          </Button>
        </PillBar>
      </div>
    </header>
  )
}
