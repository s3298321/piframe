/**
 * Left vertical workspace ribbon (activity bar).
 * Always shows the default "Files" workspace at the top, followed by any
 * extension-contributed workspaces, with quick Settings access at the bottom.
 */

import type { JSX } from 'react'
import type { PiframeWorkspaceContribution } from '@shared/types'
import { IconButton } from '@piframe/ui/react'

export interface LeftRibbonProps {
  activeWorkspaceId: string
  workspaces: PiframeWorkspaceContribution[]
  onSelectWorkspace: (workspaceId: string) => void
  onOpenSettings: () => void
}

export default function LeftRibbon({
  activeWorkspaceId,
  workspaces,
  onSelectWorkspace,
  onOpenSettings
}: LeftRibbonProps): JSX.Element {
  return (
    <nav className="left-ribbon" aria-label="Workspaces">
      <div className="left-ribbon-group">
        <IconButton
          icon="folder"
          size="lg"
          active={activeWorkspaceId === 'files'}
          className={`left-ribbon-btn${activeWorkspaceId === 'files' ? ' active' : ''}`}
          aria-label="Files"
          aria-pressed={activeWorkspaceId === 'files'}
          tooltip="Files"
          onClick={() => onSelectWorkspace('files')}
        />

        {workspaces.map((ws) => {
          const active = activeWorkspaceId === ws.id
          return (
            <IconButton
              key={`${ws.extensionId}:${ws.id}`}
              icon={ws.iconUrl ? undefined : 'puzzle'}
              size="lg"
              active={active}
              className={`left-ribbon-btn${active ? ' active' : ''}`}
              aria-label={ws.label}
              aria-pressed={active}
              tooltip={ws.label}
              onClick={() => onSelectWorkspace(ws.id)}
            >
              {ws.iconUrl && (
                <img src={ws.iconUrl} alt="" className="left-ribbon-custom-icon" />
              )}
            </IconButton>
          )
        })}
      </div>

      <div className="left-ribbon-group left-ribbon-bottom">
        <IconButton
          icon="settings"
          size="lg"
          className="left-ribbon-btn"
          aria-label="Settings"
          tooltip="Settings (⌘,)"
          onClick={onOpenSettings}
        />
      </div>
    </nav>
  )
}
