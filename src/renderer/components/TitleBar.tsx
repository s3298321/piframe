import { useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, JSX } from 'react'
import type { PiframeTitleBarItemContribution, ProjectInfo } from '@shared/types'
import {
  ExtensionMount,
  type ExtensionModuleLoader,
  type TitleBarItemExtensionContext
} from '../extensions/ExtensionHost'
import ChatToggle from './ChatToggle'
import UpdateButton from './UpdateButton'

export function filterTitleBarItemsForWindow(
  items: readonly PiframeTitleBarItemContribution[],
  isSecondaryWindow: boolean
): PiframeTitleBarItemContribution[] {
  return items.filter((item) => item.windows === 'all' || !isSecondaryWindow)
}

const MIN_TITLEBAR_LEFT_WIDTH = 104
const TITLEBAR_CHROME_RESERVE = 48

/**
 * Caps `--titlebar-left-width` against the header width so wide left-zone items
 * never push right-side controls (`UpdateButton` / `ChatToggle`) off-screen.
 */
export function computeTitleBarLeftWidth(
  measuredLeftWidth: number,
  controlsWidth: number,
  headerWidth: number
): number {
  const base = Math.max(MIN_TITLEBAR_LEFT_WIDTH, measuredLeftWidth)
  if (headerWidth <= 0) return base
  const maxAllowed = Math.max(
    MIN_TITLEBAR_LEFT_WIDTH,
    headerWidth - controlsWidth - TITLEBAR_CHROME_RESERVE
  )
  return Math.min(base, maxAllowed)
}

export interface TitleBarProps {
  project: ProjectInfo | null
  activeTitle: string | null
  chatOpen: boolean
  chatToggleDisabled?: boolean
  onToggleChat: () => void
  onOpenUpdateSettings?: () => void
  titleBarItems?: PiframeTitleBarItemContribution[]
  buildTitleBarItemContext?: (
    item: PiframeTitleBarItemContribution
  ) => TitleBarItemExtensionContext
  moduleLoader?: ExtensionModuleLoader
}

/**
 * 38px macOS hiddenInset titlebar: draggable strip with 76px traffic-light clearance,
 * optional extension title bar items on the left, optically centered title via 3-column
 * CSS grid, and right-side signature ChatToggle.
 */
export default function TitleBar({
  project,
  activeTitle,
  chatOpen,
  chatToggleDisabled = false,
  onToggleChat,
  onOpenUpdateSettings,
  titleBarItems,
  buildTitleBarItemContext,
  moduleLoader
}: TitleBarProps): JSX.Element {
  const headerRef = useRef<HTMLElement>(null)
  const controlsRef = useRef<HTMLDivElement>(null)
  const leftRef = useRef<HTMLDivElement>(null)
  const [controlsWidth, setControlsWidth] = useState(120)
  const [leftWidth, setLeftWidth] = useState(MIN_TITLEBAR_LEFT_WIDTH)

  useLayoutEffect(() => {
    const controls = controlsRef.current
    if (!controls) return
    const measure = (): void => {
      const nextControlsWidth = Math.max(100, controls.getBoundingClientRect().width)
      const measuredLeft = leftRef.current?.getBoundingClientRect().width ?? MIN_TITLEBAR_LEFT_WIDTH
      const headerWidth = headerRef.current?.getBoundingClientRect().width ?? 0
      setControlsWidth(nextControlsWidth)
      setLeftWidth(computeTitleBarLeftWidth(measuredLeft, nextControlsWidth, headerWidth))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(controls)
    if (leftRef.current) observer.observe(leftRef.current)
    if (headerRef.current) observer.observe(headerRef.current)
    return () => observer.disconnect()
  }, [])

  const centerTitle = activeTitle ?? project?.name ?? 'piframe'

  return (
    <header
      ref={headerRef}
      className="titlebar"
      style={
        {
          '--titlebar-controls-width': `${controlsWidth}px`,
          '--titlebar-left-width': `${leftWidth}px`
        } as CSSProperties
      }
    >
      <div className="titlebar-left" ref={leftRef}>
        {buildTitleBarItemContext &&
          (titleBarItems ?? []).map((item) => (
            <ExtensionMount
              key={item.itemKey}
              entryUrl={item.entryUrl}
              label={item.label}
              context={buildTitleBarItemContext(item)}
              className="titlebar-item-mount"
              mountKey={item.itemKey}
              moduleLoader={moduleLoader}
              compact
            />
          ))}
      </div>

      <div className="titlebar-center">
        <strong className="titlebar-title" title={centerTitle}>
          {centerTitle}
        </strong>
      </div>

      <div className="titlebar-right" ref={controlsRef}>
        <UpdateButton onOpenSettings={onOpenUpdateSettings} />
        {project && (
          <ChatToggle
            open={chatOpen}
            disabled={chatToggleDisabled}
            onClick={onToggleChat}
            subject={project.name}
          />
        )}
      </div>
    </header>
  )
}
