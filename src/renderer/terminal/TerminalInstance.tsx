import { useEffect, useRef, type JSX } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal, type ITheme } from '@xterm/xterm'
import type { ThemeState } from '@shared/types'
import { buildXtermTheme, computeTerminalFontSize, TERMINAL_FONT_FAMILY } from './theme'

export interface TerminalAdapter {
  open(container: HTMLElement): void
  write(data: string): void
  clear(): void
  focus(): void
  fit(): { cols: number; rows: number } | null
  setTheme(theme: ITheme): void
  setFontSize(fontSize: number): void
  dispose(): void
}

export interface TerminalAdapterCallbacks {
  onInput: (data: string) => void
  onTitleChange: (title: string) => void
  onOpenLink: (url: string) => void
  initialTheme: ITheme
  initialFontSize: number
}

export type TerminalAdapterFactory = (callbacks: TerminalAdapterCallbacks) => TerminalAdapter

function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent)
}

export interface TerminalKeyHandlerTarget {
  hasSelection(): boolean
  getSelection(): string
  clearSelection(): void
  clear(): void
  focus(): void
}

function copyTerminalSelectionFallback(text: string, onAfterFallback?: () => void): void {
  if (typeof document === 'undefined') return
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  textarea.style.pointerEvents = 'none'
  document.body.appendChild(textarea)
  textarea.focus()
  textarea.select()
  try {
    document.execCommand('copy')
  } catch {
    // Best-effort clipboard fallback.
  } finally {
    textarea.remove()
    onAfterFallback?.()
  }
}

export function copyTerminalSelection(text: string, onAfterFallback?: () => void): void {
  if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
    void navigator.clipboard.writeText(text).catch(() => {
      copyTerminalSelectionFallback(text, onAfterFallback)
    })
    return
  }
  copyTerminalSelectionFallback(text, onAfterFallback)
}

export function createTerminalKeyEventHandler(
  terminal: TerminalKeyHandlerTarget,
  options?: { isMac?: boolean }
): (event: KeyboardEvent) => boolean {
  const isMac = options?.isMac ?? isMacPlatform()

  return (event: KeyboardEvent): boolean => {
    // Allow Ctrl+` to bubble to the Electron menu accelerator for toggling the terminal.
    if (
      event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      (event.key === '`' || event.code === 'Backquote')
    ) {
      return false
    }

    // Allow Cmd+, (or Ctrl+,) to open piframe Settings.
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key === ',') {
      return false
    }

    if (event.type !== 'keydown') return true

    // Cmd+K clears scrollback on macOS (matching Terminal.app / VS Code).
    if (
      isMac &&
      event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      event.key.toLowerCase() === 'k'
    ) {
      terminal.clear()
      return false
    }

    // Copy active selection on Cmd+C (macOS) or Ctrl+Shift+C (Linux/Windows).
    const isCopyShortcut = isMac
      ? event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'c'
      : event.ctrlKey &&
        event.shiftKey &&
        !event.metaKey &&
        !event.altKey &&
        event.key.toLowerCase() === 'c'

    if (isCopyShortcut && terminal.hasSelection()) {
      event.preventDefault()
      const selection = terminal.getSelection()
      if (selection) {
        copyTerminalSelection(selection, () => terminal.focus())
      }
      terminal.clearSelection()
      return false
    }

    return true
  }
}

export function createDefaultTerminalAdapter(
  callbacks: TerminalAdapterCallbacks
): TerminalAdapter {
  const isMac = isMacPlatform()
  const terminal = new Terminal({
    cursorBlink: true,
    fontFamily: TERMINAL_FONT_FAMILY,
    fontSize: callbacks.initialFontSize,
    lineHeight: 1.32,
    scrollback: 5000,
    theme: callbacks.initialTheme,
    macOptionIsMeta: true,
    allowProposedApi: false
  })

  const fitAddon = new FitAddon()
  const webLinksAddon = new WebLinksAddon((event, uri) => {
    if (event.metaKey || event.ctrlKey) {
      callbacks.onOpenLink(uri)
    }
  })

  terminal.loadAddon(fitAddon)
  terminal.loadAddon(webLinksAddon)

  terminal.attachCustomKeyEventHandler(createTerminalKeyEventHandler(terminal, { isMac }))

  const dataDisposable = terminal.onData((data) => {
    callbacks.onInput(data)
  })
  const titleDisposable = terminal.onTitleChange((title) => {
    callbacks.onTitleChange(title)
  })

  return {
    open(container: HTMLElement): void {
      terminal.open(container)
    },
    write(data: string): void {
      terminal.write(data)
    },
    clear(): void {
      terminal.clear()
    },
    focus(): void {
      terminal.focus()
    },
    fit(): { cols: number; rows: number } | null {
      try {
        fitAddon.fit()
        if (terminal.cols > 0 && terminal.rows > 0) {
          return { cols: terminal.cols, rows: terminal.rows }
        }
      } catch {
        // Container may be hidden or unmeasured.
      }
      return null
    },
    setTheme(theme: ITheme): void {
      terminal.options.theme = theme
    },
    setFontSize(fontSize: number): void {
      terminal.options.fontSize = fontSize
    },
    dispose(): void {
      dataDisposable.dispose()
      titleDisposable.dispose()
      terminal.dispose()
    }
  }
}

export interface TerminalInstanceProps {
  id: string
  visible: boolean
  active: boolean
  themeState: ThemeState
  textScale: number
  registerDataSink: (id: string, sink: (data: string) => void) => () => void
  onTitleChange: (id: string, title: string) => void
  createTerminalAdapter?: TerminalAdapterFactory
}

export function TerminalInstance({
  id,
  visible,
  active,
  themeState,
  textScale,
  registerDataSink,
  onTitleChange,
  createTerminalAdapter = createDefaultTerminalAdapter
}: TerminalInstanceProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const adapterRef = useRef<TerminalAdapter | null>(null)
  const lastSizeRef = useRef<{ cols: number; rows: number } | null>(null)
  const visibleActiveRef = useRef(visible && active)
  visibleActiveRef.current = visible && active
  const onTitleChangeRef = useRef(onTitleChange)
  onTitleChangeRef.current = onTitleChange

  const syncSize = useRef(() => {
    const container = containerRef.current
    const adapter = adapterRef.current
    if (!container || !adapter || !visibleActiveRef.current) return
    if (container.clientWidth <= 0 || container.clientHeight <= 0) return
    const dims = adapter.fit()
    if (!dims) return
    const prev = lastSizeRef.current
    if (prev && prev.cols === dims.cols && prev.rows === dims.rows) return
    lastSizeRef.current = dims
    window.piframe.terminal.resize(id, dims.cols, dims.rows)
  })
  syncSize.current = () => {
    const container = containerRef.current
    const adapter = adapterRef.current
    if (!container || !adapter || !visibleActiveRef.current) return
    if (container.clientWidth <= 0 || container.clientHeight <= 0) return
    const dims = adapter.fit()
    if (!dims) return
    const prev = lastSizeRef.current
    if (prev && prev.cols === dims.cols && prev.rows === dims.rows) return
    lastSizeRef.current = dims
    window.piframe.terminal.resize(id, dims.cols, dims.rows)
  }

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const adapter = createTerminalAdapter({
      onInput: (data) => {
        window.piframe.terminal.write(id, data)
      },
      onTitleChange: (title) => {
        onTitleChangeRef.current(id, title)
      },
      onOpenLink: (url) => {
        void window.piframe.app.openExternal(url).catch(() => undefined)
      },
      initialTheme: buildXtermTheme(themeState),
      initialFontSize: computeTerminalFontSize(textScale)
    })

    adapterRef.current = adapter
    lastSizeRef.current = null
    adapter.open(container)

    const unregisterSink = registerDataSink(id, (chunk) => {
      adapter.write(chunk)
    })

    let rafId = 0
    const scheduleFit = (): void => {
      if (rafId) return
      rafId = window.requestAnimationFrame(() => {
        rafId = 0
        syncSize.current()
      })
    }

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(() => {
        scheduleFit()
      })
      observer.observe(container)
    }

    scheduleFit()

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId)
      observer?.disconnect()
      unregisterSink()
      adapter.dispose()
      if (adapterRef.current === adapter) {
        adapterRef.current = null
      }
    }
    // Mount once per terminal session `id`; theme/fontSize updates happen via dedicated effects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, createTerminalAdapter, registerDataSink])

  useEffect(() => {
    adapterRef.current?.setTheme(buildXtermTheme(themeState))
  }, [themeState])

  useEffect(() => {
    const adapter = adapterRef.current
    if (!adapter) return
    adapter.setFontSize(computeTerminalFontSize(textScale))
    syncSize.current()
  }, [textScale])

  useEffect(() => {
    if (!visible || !active) return
    const rafId = window.requestAnimationFrame(() => {
      syncSize.current()
      adapterRef.current?.focus()
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [visible, active])

  return (
    <div
      className="terminal-instance-host"
      data-active={String(active)}
      aria-hidden={!active}
      onMouseDown={() => {
        if (visible && active) {
          adapterRef.current?.focus()
        }
      }}
    >
      <div className="terminal-instance-canvas" ref={containerRef} />
    </div>
  )
}
