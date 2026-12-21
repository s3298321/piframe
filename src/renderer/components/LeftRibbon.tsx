/**
 * Left vertical workspace ribbon (activity bar).
 * Always shows the default "Files" workspace at the top, followed by any
 * extension-contributed workspaces, with quick Settings access at the bottom.
 */

import type { JSX } from 'react'
import type { PiframeWorkspaceContribution } from '@shared/types'
import { Icon } from './ActionButton'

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
        <button
          type="button"
          className={`left-ribbon-btn${activeWorkspaceId === 'files' ? ' active' : ''}`}
          aria-label="Files"
          aria-pressed={activeWorkspaceId === 'files'}
          title="Files"
          onClick={() => onSelectWorkspace('files')}
        >
          <Icon name="folder" className="left-ribbon-icon" />
        </button>

        {workspaces.map((ws) => {
          const active = activeWorkspaceId === ws.id
          return (
            <button
              key={`${ws.extensionId}:${ws.id}`}
              type="button"
              className={`left-ribbon-btn${active ? ' active' : ''}`}
              aria-label={ws.label}
              aria-pressed={active}
              title={ws.label}
              onClick={() => onSelectWorkspace(ws.id)}
            >
              {ws.iconUrl ? (
                <img src={ws.iconUrl} alt="" className="left-ribbon-custom-icon" />
              ) : (
                <Icon name="puzzle" className="left-ribbon-icon" />
              )}
            </button>
          )
        })}
      </div>

      <div className="left-ribbon-group left-ribbon-bottom">
        <button
          type="button"
          className="left-ribbon-btn"
          aria-label="Settings"
          title="Settings (⌘,)"
          onClick={onOpenSettings}
        >
          <Icon name="settings" className="left-ribbon-icon" />
        </button>
      </div>
    </nav>
  )
}
