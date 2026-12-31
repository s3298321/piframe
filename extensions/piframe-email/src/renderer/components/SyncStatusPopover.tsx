import { useRef, useState, type JSX } from 'react'
import {
  Badge,
  Banner,
  Button,
  Popover,
  StatusDot,
  type StatusDotTone
} from '@piframe/ui/react'
import { formatRelativeTimestamp, isSafeExternalUrl } from '../../shared/email-utils'
import type { EmailAccountView, EmailSyncState, EmailSyncStatusSnapshot } from '../../shared/types'

export interface SyncStatusPopoverProps {
  status: EmailSyncStatusSnapshot
  accounts: EmailAccountView[]
  syncingNow: boolean
  onSyncNow: () => void
  onOpenExternal: (url: string) => Promise<void>
  onOpenSettings: (tab?: string) => void
}

function resolveStateMeta(state: EmailSyncState): {
  label: string
  tone: StatusDotTone
  badgeTone: 'neutral' | 'ok' | 'warn' | 'err' | 'accent'
  pulse: boolean
  showTriggerDot: boolean
} {
  switch (state) {
    case 'syncing':
      return {
        label: 'Syncing…',
        tone: 'context',
        badgeTone: 'accent',
        pulse: true,
        showTriggerDot: true
      }
    case 'idle':
      return {
        label: 'Synced',
        tone: 'ok',
        badgeTone: 'ok',
        pulse: false,
        showTriggerDot: false
      }
    case 'auth_required':
      return {
        label: 'Auth required',
        tone: 'warn',
        badgeTone: 'warn',
        pulse: false,
        showTriggerDot: true
      }
    case 'error':
      return {
        label: 'Sync error',
        tone: 'err',
        badgeTone: 'err',
        pulse: false,
        showTriggerDot: true
      }
    case 'disabled':
    default:
      return {
        label: 'Local only',
        tone: 'muted',
        badgeTone: 'neutral',
        pulse: false,
        showTriggerDot: false
      }
  }
}

export function SyncStatusPopover({
  status,
  accounts,
  syncingNow,
  onSyncNow,
  onOpenExternal,
  onOpenSettings
}: SyncStatusPopoverProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const meta = resolveStateMeta(status.state)
  const showDot = meta.showTriggerDot || syncingNow || status.pendingOutboxCount > 0
  const accountStatuses = Object.values(status.accounts ?? {})
  const accountNameById = new Map(accounts.map((acc) => [acc.id, acc.name || acc.email || acc.id]))

  return (
    <>
      <Button
        ref={triggerRef}
        variant="ghost"
        size="sm"
        className="mail-sync-trigger"
        aria-expanded={open}
        aria-label={`Sync status: ${meta.label}`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>{syncingNow ? 'Syncing…' : 'Sync'}</span>
        {showDot && (
          <StatusDot
            tone={
              syncingNow
                ? 'context'
                : status.pendingOutboxCount > 0 && !meta.showTriggerDot
                  ? 'warn'
                  : meta.tone
            }
            pulse={meta.pulse || syncingNow}
          />
        )}
      </Button>

      <Popover
        open={open}
        anchorRef={triggerRef}
        align="right"
        ariaLabel="Email sync status"
        className="mail-popover pf-sheet-controls"
        onClose={() => setOpen(false)}
      >
        <div className="mail-popover-head">
          <h4 className="mail-popover-title">Email Sync</h4>
          <Badge tone={meta.badgeTone}>{meta.label}</Badge>
        </div>

        <div className="mail-popover-meta">
          <div>
            Last sync: {status.lastSyncedAt ? formatRelativeTimestamp(status.lastSyncedAt) : 'Never'}
          </div>
          <div>Pending changes: {status.pendingOutboxCount}</div>
        </div>

        {status.lastError && (
          <Banner tone={status.state === 'auth_required' ? 'warn' : 'err'}>
            {status.lastError}
          </Banner>
        )}

        {accountStatuses.length > 0 && (
          <div className="mail-popover-accounts">
            {accountStatuses.map((accStatus) => {
              const accMeta = resolveStateMeta(accStatus.state)
              const label = accountNameById.get(accStatus.accountId) ?? accStatus.accountId
              return (
                <div key={accStatus.accountId} className="mail-popover-account-row">
                  <div className="mail-popover-account-head">
                    <span className="mail-popover-account-name" title={label}>
                      {label}
                    </span>
                    <Badge tone={accMeta.badgeTone}>{accMeta.label}</Badge>
                  </div>
                  {accStatus.serverName && (
                    <span className="mail-link-remote-id">Server: {accStatus.serverName}</span>
                  )}
                  {accStatus.lastError && (
                    <span className="mail-link-remote-id">{accStatus.lastError}</span>
                  )}
                  {isSafeExternalUrl(accStatus.connectUrl) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      icon="externalLink"
                      onClick={() => {
                        void onOpenExternal(accStatus.connectUrl!.trim())
                      }}
                    >
                      Authorize Account
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
        )}

        <div className="mail-popover-actions">
          <Button
            variant="primary"
            size="sm"
            icon="refresh"
            disabled={!status.enabled || syncingNow}
            onClick={onSyncNow}
          >
            {syncingNow ? 'Syncing…' : 'Sync Now'}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon="settings"
            onClick={() => {
              setOpen(false)
              onOpenSettings('ext:piframe-email:email')
            }}
          >
            Settings
          </Button>
        </div>
      </Popover>
    </>
  )
}
