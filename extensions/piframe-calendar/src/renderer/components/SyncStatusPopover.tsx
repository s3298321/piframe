import { useRef, useState, type JSX } from 'react'
import {
  Badge,
  Banner,
  Button,
  Popover,
  StatusDot,
  type StatusDotTone
} from '@piframe/ui/react'
import type { CalendarSyncStatusSnapshot } from '../../shared/types'
import { formatRelativeTimestamp, isSafeHttpUrl } from '../dateUtils'

export interface SyncStatusPopoverProps {
  status: CalendarSyncStatusSnapshot
  syncingNow: boolean
  onSyncNow: () => void
  onOpenExternal: (url: string) => Promise<void>
  onOpenSettings: (tab?: string) => void
}

function resolveStatusMeta(status: CalendarSyncStatusSnapshot): {
  label: string
  tone: StatusDotTone
  badgeTone: 'neutral' | 'ok' | 'warn' | 'err' | 'accent'
  pulse: boolean
  showTriggerDot: boolean
} {
  switch (status.state) {
    case 'syncing':
      return { label: 'Syncing…', tone: 'context', badgeTone: 'accent', pulse: true, showTriggerDot: true }
    case 'idle':
      if (status.enabled && status.linkedCalendarCount === 0) {
        return { label: 'Not linked', tone: 'warn', badgeTone: 'warn', pulse: false, showTriggerDot: true }
      }
      return { label: 'Synced', tone: 'ok', badgeTone: 'ok', pulse: false, showTriggerDot: false }
    case 'auth_required':
      return { label: 'Auth required', tone: 'warn', badgeTone: 'warn', pulse: false, showTriggerDot: true }
    case 'error':
      return { label: 'Sync error', tone: 'err', badgeTone: 'err', pulse: false, showTriggerDot: true }
    case 'disabled':
    default:
      return { label: 'Local only', tone: 'muted', badgeTone: 'neutral', pulse: false, showTriggerDot: false }
  }
}

export function SyncStatusPopover({
  status,
  syncingNow,
  onSyncNow,
  onOpenExternal,
  onOpenSettings
}: SyncStatusPopoverProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const meta = resolveStatusMeta(status)
  const hasNoLinkedCalendars = status.enabled && status.linkedCalendarCount === 0
  const showDot = meta.showTriggerDot || syncingNow || status.pendingOutboxCount > 0

  return (
    <>
      <Button
        ref={triggerRef}
        variant="ghost"
        size="sm"
        className="cal-sync-trigger"
        aria-expanded={open}
        aria-label={`Sync status: ${meta.label}`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>{syncingNow ? 'Syncing…' : 'Sync'}</span>
        {showDot && (
          <StatusDot
            tone={syncingNow ? 'context' : status.pendingOutboxCount > 0 && !meta.showTriggerDot ? 'warn' : meta.tone}
            pulse={meta.pulse || syncingNow}
          />
        )}
      </Button>

      <Popover
        open={open}
        anchorRef={triggerRef}
        align="right"
        ariaLabel="Calendar sync status"
        className="cal-popover pf-sheet-controls"
        onClose={() => setOpen(false)}
      >
        <div className="cal-popover-head">
          <h4 className="cal-popover-title">Calendar Sync</h4>
          <Badge tone={meta.badgeTone}>{meta.label}</Badge>
        </div>

        <div className="cal-popover-meta">
          <div>Server: {status.serverName ?? 'None selected'}</div>
          <div>Last sync: {formatRelativeTimestamp(status.lastSyncedAt)}</div>
          <div>Pending changes: {status.pendingOutboxCount}</div>
          {status.lastSummary && (
            <div>
              Pulled {status.lastSummary.pulled} · Pushed {status.lastSummary.pushed} · Deleted{' '}
              {status.lastSummary.deleted}
            </div>
          )}
        </div>

        {hasNoLinkedCalendars && !status.lastError && (
          <Banner tone="warn">
            No calendars linked yet. Open Settings → Calendar to discover and link a remote calendar.
          </Banner>
        )}

        {status.lastError && (
          <Banner tone={status.state === 'auth_required' ? 'warn' : 'err'}>
            {status.lastError}
          </Banner>
        )}

        {isSafeHttpUrl(status.connectUrl) && (
          <Button
            variant="ghost"
            size="sm"
            icon="externalLink"
            onClick={() => {
              void onOpenExternal(status.connectUrl!.trim())
            }}
          >
            Authorize Account
          </Button>
        )}

        <div className="cal-popover-actions">
          <Button
            variant="primary"
            size="sm"
            icon="refresh"
            disabled={!status.enabled || hasNoLinkedCalendars || syncingNow}
            onClick={() => {
              onSyncNow()
            }}
          >
            {syncingNow ? 'Syncing…' : 'Sync Now'}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon="settings"
            onClick={() => {
              setOpen(false)
              onOpenSettings('ext:piframe-calendar:calendar')
            }}
          >
            Settings
          </Button>
        </div>
      </Popover>
    </>
  )
}
