import { useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, JSX } from 'react'
import type { VaultInfo } from '@shared/types'
import ChatToggle from './ChatToggle'
import UpdateButton from './UpdateButton'

export interface TitleBarProps {
  vault: VaultInfo | null
  activeTitle: string | null
  chatOpen: boolean
  chatToggleDisabled?: boolean
  onToggleChat: () => void
  onOpenUpdateSettings?: () => void
}

/**
 * 38px macOS hiddenInset titlebar: draggable strip with 76px traffic-light clearance,
 * optically centered title via 3-column CSS grid, and right-side signature ChatToggle.
 */
export default function TitleBar({
  vault,
  activeTitle,
  chatOpen,
  chatToggleDisabled = false,
  onToggleChat,
  onOpenUpdateSettings
}: TitleBarProps): JSX.Element {
  const controlsRef = useRef<HTMLDivElement>(null)
  const leftRef = useRef<HTMLDivElement>(null)
  const [controlsWidth, setControlsWidth] = useState(120)
  const [leftWidth, setLeftWidth] = useState(104)

  useLayoutEffect(() => {
    const controls = controlsRef.current
    if (!controls) return
    const measure = (): void => {
      setControlsWidth(Math.max(100, controls.getBoundingClientRect().width))
      setLeftWidth(Math.max(104, leftRef.current?.getBoundingClientRect().width ?? 104))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(controls)
    if (leftRef.current) observer.observe(leftRef.current)
    return () => observer.disconnect()
  }, [])

  const centerTitle = activeTitle ?? vault?.name ?? 'piframe'

  return (
    <header
      className="titlebar"
      style={
        {
          '--titlebar-controls-width': `${controlsWidth}px`,
          '--titlebar-left-width': `${leftWidth}px`
        } as CSSProperties
      }
    >
      <div className="titlebar-left" ref={leftRef} />

      <div className="titlebar-center">
        <strong className="titlebar-title" title={centerTitle}>
          {centerTitle}
        </strong>
      </div>

      <div className="titlebar-right" ref={controlsRef}>
        <UpdateButton onOpenSettings={onOpenUpdateSettings} />
        {vault && (
          <ChatToggle
            open={chatOpen}
            disabled={chatToggleDisabled}
            onClick={onToggleChat}
            subject={vault.name}
          />
        )}
      </div>
    </header>
  )
}
