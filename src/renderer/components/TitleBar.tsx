import { useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, JSX } from 'react'
import type { VaultInfo } from '@shared/types'
import ChatToggle from './ChatToggle'

export interface TitleBarProps {
  vault: VaultInfo | null
  activeFilePath: string | null
  chatOpen: boolean
  onToggleChat: () => void
}

function fileDisplayName(relPath: string | null): string | null {
  if (!relPath) return null
  const idx = relPath.lastIndexOf('/')
  const name = idx >= 0 ? relPath.slice(idx + 1) : relPath
  return name.toLowerCase().endsWith('.md') ? name.slice(0, -3) : name
}

/**
 * 38px macOS hiddenInset titlebar: draggable strip with 76px traffic-light clearance,
 * optically centered file title via 3-column CSS grid, and right-side signature ChatToggle.
 */
export default function TitleBar({
  vault,
  activeFilePath,
  chatOpen,
  onToggleChat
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

  const centerTitle = fileDisplayName(activeFilePath) ?? 'piframe'

  return (
    <header
      className="titlebar"
      data-dark-chrome=""
      style={
        {
          '--titlebar-controls-width': `${controlsWidth}px`,
          '--titlebar-left-width': `${leftWidth}px`
        } as CSSProperties
      }
    >
      <div className="titlebar-left" ref={leftRef} />

      <div className="titlebar-center">
        <strong className="titlebar-title" title={activeFilePath ?? 'piframe'}>
          {centerTitle}
        </strong>
      </div>

      <div className="titlebar-right" ref={controlsRef}>
        {vault && <ChatToggle open={chatOpen} onClick={onToggleChat} subject={vault.name} />}
      </div>
    </header>
  )
}
