import type { JSX } from 'react'
import type { AppUpdateStatus } from '@shared/types'
import Menu, { type MenuItem } from './Menu'
import { formatDownloadSize, useAppUpdate } from './useAppUpdate'

/**
 * Titlebar indicator shown only when a newer release is waiting, downloading,
 * ready to restart, blocked, or failed. Absent while up to date or idle.
 */
export default function UpdateButton({
  onOpenSettings
}: {
  onOpenSettings?: () => void
}): JSX.Element | null {
  const info = useAppUpdate()
  if (!info) return null
  const status = info.status
  const label = chipLabel(status)
  if (!label) return null

  const items: MenuItem[] = []
  if (status.state === 'available' && status.installable) {
    items.push({
      id: 'install',
      label: `Install piframe ${status.version} and restart`,
      hint: formatDownloadSize(status.size),
      onSelect: () => void window.piframe.app.installUpdate()
    })
  } else if (status.state === 'available') {
    items.push({
      id: 'download',
      label: `Download piframe ${status.version}`,
      onSelect: () => void window.piframe.app.openExternal(info.downloadUrl)
    })
  } else if (status.state === 'blocked') {
    items.push({
      id: 'install',
      label: `Install piframe ${status.version} and restart`,
      hint: formatDownloadSize(status.size),
      onSelect: () => void window.piframe.app.installUpdate()
    })
  } else if (status.state === 'ready') {
    items.push({
      id: 'restart',
      label: 'Restart to update',
      onSelect: () => void window.piframe.app.installUpdate()
    })
  } else if (status.state === 'error') {
    items.push({
      id: 'download',
      label: `Download piframe ${status.version ?? ''}`.trim(),
      onSelect: () => void window.piframe.app.openExternal(info.downloadUrl)
    })
  }

  const notes = 'notesUrl' in status ? status.notesUrl : undefined
  if (notes) {
    items.push({
      id: 'notes',
      label: 'What’s new',
      onSelect: () => void window.piframe.app.openExternal(notes)
    })
  }
  if (onOpenSettings) {
    items.push({
      id: 'settings',
      label: 'Update settings',
      onSelect: onOpenSettings
    })
  }

  const short = status.state === 'downloading' ? label.replace(/^\D+/, '') : null

  return (
    <Menu
      className={`update-chip${status.state === 'error' ? ' failed' : ''}`}
      panelClassName="update-menu"
      align="right"
      showCaret={false}
      title={chipTitle(status)}
      ariaLabel={label}
      label={
        <>
          <svg
            className="update-chip-glyph"
            viewBox="0 0 12 12"
            width="11"
            height="11"
            aria-hidden="true"
          >
            <path
              d="M6 1.5v6M3.2 4.9 6 7.7l2.8-2.8M2 10.5h8"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span className="update-chip-text">{label}</span>
          {short && <span className="update-chip-short">{short}</span>}
        </>
      }
      items={items}
    />
  )
}

function chipLabel(status: AppUpdateStatus): string | null {
  switch (status.state) {
    case 'available':
    case 'blocked':
      return 'Update'
    case 'downloading':
      return `Updating ${Math.floor((status.received / Math.max(1, status.total)) * 100)}%`
    case 'verifying':
      return 'Updating'
    case 'ready':
      return 'Restart to update'
    case 'error':
      return status.version ? 'Update failed' : null
    default:
      return null
  }
}

function chipTitle(status: AppUpdateStatus): string {
  switch (status.state) {
    case 'available':
      return status.installable
        ? `piframe ${status.version} is available`
        : (status.reason ?? `piframe ${status.version} is available`)
    case 'blocked':
      return status.reason
    case 'error':
      return status.message
    case 'ready':
      return `piframe ${status.version} is ready to install`
    default:
      return 'Updating piframe'
  }
}
