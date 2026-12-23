/**
 * Left vertical workspace ribbon (activity bar).
 * Always shows the default "Files" workspace at the top, followed by any
 * visible extension-contributed workspaces, with quick Settings access at the bottom.
 */

import { useCallback, useMemo, useState, type JSX, type MouseEvent } from 'react'
import type { PiframeWorkspaceContribution } from '@shared/types'
import { IconButton } from '@piframe/ui/react'
import { Icon } from './ActionButton'
import { ContextMenu, type MenuItem } from './Menu'

export function getRibbonWorkspaceKey(
  ws: Pick<PiframeWorkspaceContribution, 'extensionId' | 'id'>
): string {
  return `${ws.extensionId}:${ws.id}`
}

export interface LeftRibbonProps {
  activeWorkspaceId: string
  workspaces: PiframeWorkspaceContribution[]
  hiddenWorkspaceKeys?: string[]
  onSelectWorkspace: (workspaceId: string) => void
  onOpenInNewWindow?: (workspaceId: string) => void
  onHideWorkspace?: (workspaceKey: string) => void
  onShowAllHidden?: () => void
  onOpenSettings: () => void
}

type RibbonContextMenuState =
  | {
      kind: 'item'
      point: { x: number; y: number }
      workspaceId: string
      workspaceKey: string | null
    }
  | { kind: 'empty'; point: { x: number; y: number } }

const EMPTY_HIDDEN_KEYS: string[] = []

export default function LeftRibbon({
  activeWorkspaceId,
  workspaces,
  hiddenWorkspaceKeys = EMPTY_HIDDEN_KEYS,
  onSelectWorkspace,
  onOpenInNewWindow,
  onHideWorkspace,
  onShowAllHidden,
  onOpenSettings
}: LeftRibbonProps): JSX.Element {
  const [contextMenu, setContextMenu] = useState<RibbonContextMenuState | null>(null)
  const closeContextMenu = useCallback((): void => setContextMenu(null), [])

  const hiddenSet = useMemo(() => new Set(hiddenWorkspaceKeys), [hiddenWorkspaceKeys])
  const visibleWorkspaces = useMemo(
    () => workspaces.filter((ws) => !hiddenSet.has(getRibbonWorkspaceKey(ws))),
    [workspaces, hiddenSet]
  )
  const hasHiddenWorkspaces = visibleWorkspaces.length < workspaces.length

  const openItemContextMenu = useCallback(
    (
      event: MouseEvent<HTMLButtonElement>,
      workspaceId: string,
      workspaceKey: string | null
    ): void => {
      event.preventDefault()
      event.stopPropagation()
      setContextMenu({
        kind: 'item',
        point: { x: event.clientX, y: event.clientY },
        workspaceId,
        workspaceKey
      })
    },
    []
  )

  const handleRibbonContextMenu = useCallback((event: MouseEvent<HTMLElement>): void => {
    const target = event.target as HTMLElement | null
    if (target?.closest('.left-ribbon-btn')) return
    event.preventDefault()
    setContextMenu({
      kind: 'empty',
      point: { x: event.clientX, y: event.clientY }
    })
  }, [])

  const contextMenuItems = useMemo<MenuItem[]>(() => {
    if (!contextMenu) return []
    if (contextMenu.kind === 'item') {
      const { workspaceId, workspaceKey } = contextMenu
      return [
        {
          id: 'open-in-new-window',
          label: 'Open in new window',
          icon: <Icon name="externalLink" />,
          onSelect: () => {
            onOpenInNewWindow?.(workspaceId)
          }
        },
        {
          id: 'hide',
          label: 'Hide',
          icon: <Icon name="eyeOff" />,
          disabled: workspaceKey === null,
          onSelect: () => {
            if (workspaceKey !== null) onHideWorkspace?.(workspaceKey)
          }
        }
      ]
    }
    return [
      {
        id: 'show-all-hidden',
        label: 'Show all hidden',
        icon: <Icon name="eye" />,
        disabled: !hasHiddenWorkspaces,
        onSelect: () => {
          onShowAllHidden?.()
        }
      }
    ]
  }, [contextMenu, hasHiddenWorkspaces, onOpenInNewWindow, onHideWorkspace, onShowAllHidden])

  return (
    <nav
      className="left-ribbon"
      aria-label="Workspaces"
      onContextMenu={handleRibbonContextMenu}
    >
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
          onContextMenu={(event) => openItemContextMenu(event, 'files', null)}
        />

        {visibleWorkspaces.map((ws) => {
          const workspaceKey = getRibbonWorkspaceKey(ws)
          const active = activeWorkspaceId === ws.id
          return (
            <IconButton
              key={workspaceKey}
              icon={ws.iconUrl ? undefined : 'puzzle'}
              size="lg"
              active={active}
              className={`left-ribbon-btn${active ? ' active' : ''}`}
              aria-label={ws.label}
              aria-pressed={active}
              tooltip={ws.label}
              onClick={() => onSelectWorkspace(ws.id)}
              onContextMenu={(event) => openItemContextMenu(event, ws.id, workspaceKey)}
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
          onContextMenu={(event) => {
            event.preventDefault()
            event.stopPropagation()
            setContextMenu(null)
          }}
        />
      </div>

      <ContextMenu
        point={contextMenu?.point ?? null}
        items={contextMenuItems}
        onClose={closeContextMenu}
      />
    </nav>
  )
}
