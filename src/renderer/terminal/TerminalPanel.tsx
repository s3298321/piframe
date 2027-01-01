import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type JSX,
  type PointerEvent as ReactPointerEvent
} from 'react'
import type { ThemeState } from '@shared/types'
import { Banner, Button, IconButton } from '@piframe/ui/react'
import { Icon } from '../components/ActionButton'
import { TerminalInstance, type TerminalAdapterFactory } from './TerminalInstance'
import './terminal.css'

const MIN_TERMINAL_HEIGHT = 140
const MAX_TERMINAL_HEIGHT_FALLBACK = 640
const MAX_TERMINAL_RATIO = 0.75

interface TerminalTab {
  id: string
  title: string
  defaultTitle: string
  shell: string
}

export interface TerminalPanelProps {
  projectPath: string
  visible: boolean
  height: number
  themeState: ThemeState
  textScale: number
  onHeightChange: (height: number) => void
  onHide: () => void
  /** Test seam for injecting a mock terminal renderer in JSDOM/Vitest. */
  createTerminalAdapter?: TerminalAdapterFactory
}

function clampHeight(rawHeight: number, hostElement: HTMLElement | null): number {
  const parentHeight = hostElement?.parentElement?.clientHeight ?? 0
  const maxHeight =
    parentHeight > 0
      ? Math.max(MIN_TERMINAL_HEIGHT, Math.floor(parentHeight * MAX_TERMINAL_RATIO))
      : MAX_TERMINAL_HEIGHT_FALLBACK
  return Math.max(MIN_TERMINAL_HEIGHT, Math.min(maxHeight, Math.round(rawHeight)))
}

export default function TerminalPanel({
  projectPath,
  visible,
  height,
  themeState,
  textScale,
  onHeightChange,
  onHide,
  createTerminalAdapter
}: TerminalPanelProps): JSX.Element {
  const [tabs, setTabs] = useState<TerminalTab[]>([])
  const [activeTabId, setActiveTabId] = useState<string | null>(null)
  const [spawning, setSpawning] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const hostRef = useRef<HTMLDivElement | null>(null)
  const dataSinksRef = useRef(new Map<string, (chunk: string) => void>())
  const pendingChunksRef = useRef(new Map<string, string[]>())
  const spawningRef = useRef(false)
  const mountedRef = useRef(true)
  const tabsRef = useRef<TerminalTab[]>(tabs)
  tabsRef.current = tabs
  const wasVisibleRef = useRef(false)
  const onHideRef = useRef(onHide)
  onHideRef.current = onHide

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const registerDataSink = useCallback((id: string, sink: (chunk: string) => void) => {
    dataSinksRef.current.set(id, sink)
    const buffered = pendingChunksRef.current.get(id)
    if (buffered && buffered.length > 0) {
      pendingChunksRef.current.delete(id)
      for (const chunk of buffered) {
        sink(chunk)
      }
    }
    return () => {
      if (dataSinksRef.current.get(id) === sink) {
        dataSinksRef.current.delete(id)
      }
    }
  }, [])

  // Subscribe to PTY output & exit events at the panel level so early prompt output
  // emitted before TerminalInstance mounts is buffered rather than dropped.
  useEffect(() => {
    const offData = window.piframe?.terminal?.onData?.(({ id, data }) => {
      const sink = dataSinksRef.current.get(id)
      if (sink) {
        sink(data)
      } else {
        const list = pendingChunksRef.current.get(id)
        if (list) list.push(data)
        else pendingChunksRef.current.set(id, [data])
      }
    })

    const offExit = window.piframe?.terminal?.onExit?.(({ id }) => {
      pendingChunksRef.current.delete(id)
      dataSinksRef.current.delete(id)
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === id)
        if (idx === -1) return prev
        const next = [...prev.slice(0, idx), ...prev.slice(idx + 1)]
        setActiveTabId((currentActive) => {
          if (currentActive !== id) return currentActive
          const fallback = next[Math.min(idx, next.length - 1)] ?? null
          return fallback ? fallback.id : null
        })
        if (next.length === 0) {
          queueMicrotask(() => {
            if (mountedRef.current) onHideRef.current()
          })
        }
        return next
      })
    })

    return () => {
      offData?.()
      offExit?.()
    }
  }, [projectPath])

  const spawnTerminal = useCallback(async (): Promise<void> => {
    if (spawningRef.current) return
    spawningRef.current = true
    setSpawning(true)
    setError(null)
    try {
      const info = await window.piframe.terminal.create()
      if (!mountedRef.current) {
        void window.piframe.terminal.kill(info.id).catch(() => undefined)
        return
      }
      const nextTab: TerminalTab = {
        id: info.id,
        title: info.title || 'shell',
        defaultTitle: info.title || 'shell',
        shell: info.shell
      }
      setTabs((prev) => [...prev, nextTab])
      setActiveTabId(info.id)
    } catch (err) {
      if (mountedRef.current) {
        setError((err as Error).message || 'Failed to launch terminal.')
      }
    } finally {
      spawningRef.current = false
      if (mountedRef.current) {
        setSpawning(false)
      }
    }
  }, [])

  // Auto-spawn the first terminal only when transitioning to visible with no open tabs.
  // Avoid re-spawning when the last tab exits while async onHide() is still completing.
  useEffect(() => {
    const justOpened = visible && !wasVisibleRef.current
    wasVisibleRef.current = visible
    if (justOpened && tabsRef.current.length === 0 && !spawningRef.current) {
      setError(null)
      void spawnTerminal()
    }
  }, [visible, spawnTerminal])

  const handleCloseTab = useCallback((id: string): void => {
    pendingChunksRef.current.delete(id)
    dataSinksRef.current.delete(id)
    void window.piframe.terminal.kill(id).catch(() => undefined)
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === id)
      if (idx === -1) return prev
      const next = [...prev.slice(0, idx), ...prev.slice(idx + 1)]
      setActiveTabId((currentActive) => {
        if (currentActive !== id) return currentActive
        const fallback = next[Math.min(idx, next.length - 1)] ?? null
        return fallback ? fallback.id : null
      })
      if (next.length === 0) {
        queueMicrotask(() => {
          if (mountedRef.current) onHideRef.current()
        })
      }
      return next
    })
  }, [])

  const handleTitleChange = useCallback((id: string, rawTitle: string): void => {
    const trimmed = rawTitle.trim()
    setTabs((prev) =>
      prev.map((tab) => {
        if (tab.id !== id) return tab
        const nextTitle = trimmed.length > 0 ? trimmed : tab.defaultTitle
        return tab.title === nextTitle ? tab : { ...tab, title: nextTitle }
      })
    )
  }, [])

  const handleGripPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      if (event.button !== 0) return
      event.preventDefault()
      const grip = event.currentTarget
      const startY = event.clientY
      const startHeight = hostRef.current?.getBoundingClientRect().height || height
      grip.setPointerCapture?.(event.pointerId)

      const onMove = (moveEvent: PointerEvent): void => {
        const delta = startY - moveEvent.clientY
        onHeightChange(clampHeight(startHeight + delta, hostRef.current))
      }

      const onUp = (): void => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
      }

      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
    },
    [height, onHeightChange]
  )

  return (
    <section
      ref={hostRef}
      className="piframe-terminal-host"
      data-open={String(visible)}
      aria-label="Terminal"
      aria-hidden={!visible}
      inert={!visible}
      style={visible ? { height: `${Math.max(MIN_TERMINAL_HEIGHT, height)}px` } : undefined}
    >
      <div
        className="terminal-grip"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize terminal"
        onPointerDown={handleGripPointerDown}
      />

      <div className="terminal-header">
        <div className="terminal-tabs" role="tablist" aria-label="Open terminals">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId
            return (
              <div
                key={tab.id}
                className={`terminal-tab${isActive ? ' active' : ''}`}
                role="tab"
                aria-selected={isActive}
              >
                <button
                  type="button"
                  className="terminal-tab-select"
                  title={tab.title}
                  onClick={() => setActiveTabId(tab.id)}
                >
                  <Icon name="terminal" size={13} className="terminal-tab-icon" />
                  <span className="terminal-tab-title">{tab.title}</span>
                </button>
                <button
                  type="button"
                  className="terminal-tab-close"
                  aria-label={`Kill terminal ${tab.title}`}
                  title="Kill terminal"
                  onClick={(event) => {
                    event.stopPropagation()
                    handleCloseTab(tab.id)
                  }}
                >
                  <Icon name="close" size={11} />
                </button>
              </div>
            )
          })}
          {tabs.length === 0 && (
            <div className="terminal-header-label">
              <Icon name="terminal" size={13} className="terminal-tab-icon" />
              <span>Terminal</span>
            </div>
          )}
        </div>

        <div className="terminal-actions">
          <IconButton
            icon="plus"
            size="sm"
            className="terminal-action-btn"
            aria-label="New terminal"
            tooltip="New terminal"
            disabled={spawning}
            onClick={() => void spawnTerminal()}
          />
          <IconButton
            icon="chevronDown"
            size="sm"
            className="terminal-action-btn"
            aria-label="Hide terminal"
            tooltip="Hide terminal (⌃`)"
            onClick={onHide}
          />
        </div>
      </div>

      {error && (
        <Banner
          tone="err"
          variant="bar"
          actions={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setError(null)
                void spawnTerminal()
              }}
            >
              Retry
            </Button>
          }
          onDismiss={() => setError(null)}
        >
          {error}
        </Banner>
      )}

      <div className="terminal-stage">
        {tabs.map((tab) => (
          <TerminalInstance
            key={tab.id}
            id={tab.id}
            visible={visible}
            active={tab.id === activeTabId}
            themeState={themeState}
            textScale={textScale}
            registerDataSink={registerDataSink}
            onTitleChange={handleTitleChange}
            createTerminalAdapter={createTerminalAdapter}
          />
        ))}
      </div>
    </section>
  )
}
