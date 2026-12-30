import { useRef, useState, type JSX } from 'react'
import {
  Badge,
  Banner,
  Button,
  Icon,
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
} {
  switch (status.state) {
    case 'syncing':
      return { label: 'Syncing…', tone: 'context', badgeTone: 'accent', pulse: true }
    case 'idle':
      return { label: 'Synced', tone: 'ok', badgeTone: 'ok', pulse: false }
    case 'auth_required':
      return { label: 'Auth required', tone: 'warn', badgeTone: 'warn', pulse: false }
    case 'error':
      return { label: 'Sync error', tone: 'err', badgeTone: 'err', pulse: false }
    case 'disabled':
    default:
      return { label: 'Local only', tone: 'muted', badgeTone: 'neutral', pulse: false }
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

  return (
    <>
      <Button
        ref={triggerRef}
        variant="secondary"
        size="sm"
        aria-expanded={open}
        aria-label={`Sync status: ${meta.label}`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <StatusDot tone={meta.tone} pulse={meta.pulse || syncingNow} />
        <span>{syncingNow ? 'Syncing…' : 'Sync'}</span>
      </Button>

      <Popover
        open={open}
        anchorRef={triggerRef}
        align="right"
        ariaLabel="Calendar sync status"
        className="cal-popover"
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

        {status.lastError && (
          <Banner tone={status.state === 'auth_required' ? 'warn' : 'err'}>
            {status.lastError}
          </Banner>
        )}

        {isSafeHttpUrl(status.connectUrl) && (
          <Button
            variant="secondary"
            size="sm"
            icon="externalLink"
            onClick={() => {
              void onOpenExternal(status.connectUrl!)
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
            disabled={!status.enabled || syncingNow}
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
            Sync Settings
          </Button>
        </div>

        {!status.enabled && (
          <p className="cal-inline-hint">
            <Icon name="info" size={12} /> Enable two-way sync in Settings → Calendar for this vault.
          </p>
        )}
      </Popover>
    </>
  )
}
