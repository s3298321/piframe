import { useLayoutEffect, useRef, useState, type JSX, type ReactNode } from 'react'

const MIN_OUTLINE = 180
const DEFAULT_OUTLINE = 220
const MIN_FORM = 340
const MIN_PREVIEW = 300
const DIVIDER = 1

type Pane = 'outline' | 'preview'
type Widths = Partial<Record<Pane, number>>

function readWidths(key: string): Widths {
  const widths: Widths = {}
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, unknown>
    for (const pane of ['outline', 'preview'] as const) {
      const val = saved?.[pane]
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) widths[pane] = val
    }
  } catch {
    // Optional persistence.
  }
  return widths
}

function clamp(width: number, min: number, max: number): number {
  return Math.max(min, Math.min(Math.round(width), max))
}

function modeTrack(manual: number, ai: number): string {
  return `calc(${manual}px + ${ai - manual}px * var(--author-mode-progress))`
}

function PaneDivider({
  pane,
  width,
  min,
  max,
  resize
}: {
  pane: Pane
  width: number
  min: number
  max: number
  resize: (width: number, save: boolean) => void
}): JSX.Element {
  const drag = useRef<{ x: number; width: number } | null>(null)
  const direction = pane === 'outline' ? 1 : -1

  const move = (x: number, save: boolean): void => {
    if (!drag.current || (x === drag.current.x && width === drag.current.width)) return
    resize(clamp(drag.current.width + (x - drag.current.x) * direction, min, max), save)
  }

  return (
    <div
      className={`author-divider ${pane === 'outline' ? 'outline-divider' : 'right-divider'}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${pane}`}
      aria-controls={`author-${pane}`}
      tabIndex={0}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-valuetext={`${width} pixels`}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return
        event.preventDefault()
        event.currentTarget.focus({ preventScroll: true })
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { x: event.clientX, width }
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) move(event.clientX, false)
      }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) move(event.clientX, true)
      }}
      onPointerCancel={() => {
        if (drag.current && width !== drag.current.width) resize(width, true)
      }}
      onLostPointerCapture={() => {
        drag.current = null
      }}
      onKeyDown={(event) => {
        const step = (event.shiftKey ? 50 : 10) * direction
        const values: Record<string, number> = {
          ArrowLeft: width - step,
          ArrowRight: width + step,
          Home: min,
          End: max
        }
        if (!Object.hasOwn(values, event.key)) return
        event.preventDefault()
        resize(clamp(values[event.key]!, min, max), true)
      }}
    />
  )
}

/**
 * Manual mode: 3 resizable panes — [Outline / Elements] | [Form] | [Preview].
 * AI mode: Form smoothly collapses so [Outline] | [Live Preview] fills the workspace
 * alongside piframe's built-in right-hand Pi SideChatPanel.
 */
export default function CourseEditorLayout({
  mode,
  storageScope,
  children
}: {
  mode: 'manual' | 'ai'
  storageScope: string
  children: ReactNode
}): JSX.Element {
  const key = `piframe-creator:${storageScope}:pane-widths`
  const [widths, setWidths] = useState(() => readWidths(key))
  const layout = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(typeof window !== 'undefined' ? window.innerWidth : 1200)

  useLayoutEffect(() => {
    const element = layout.current
    if (!element) return
    const measure = (): void => {
      if (element.clientWidth) setWidth(element.clientWidth)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const ai = mode === 'ai'
  const outlineMax = Math.max(
    MIN_OUTLINE,
    ai ? width - DIVIDER - MIN_PREVIEW : width - 2 * DIVIDER - MIN_FORM - MIN_PREVIEW
  )
  const outline = clamp(widths.outline ?? DEFAULT_OUTLINE, MIN_OUTLINE, outlineMax)
  const manualRoom = Math.max(MIN_FORM + MIN_PREVIEW, width - 2 * DIVIDER - outline)
  const previewMax = Math.max(MIN_PREVIEW, manualRoom - MIN_FORM)
  const defaultPreview = Math.round(manualRoom * 0.46)
  const preview = clamp(widths.preview ?? defaultPreview, MIN_PREVIEW, previewMax)
  const formWidth = Math.max(MIN_FORM, manualRoom - preview)

  const resize = (pane: Pane, value: number, save: boolean): void => {
    const next = { ...widths, [pane]: value }
    setWidths(next)
    if (save) {
      try {
        localStorage.setItem(key, JSON.stringify(next))
      } catch {
        // Optional.
      }
    }
  }

  const columns = [
    `${outline}px`,
    `${DIVIDER}px`,
    modeTrack(formWidth, 0),
    modeTrack(DIVIDER, 0),
    `minmax(${MIN_PREVIEW}px, 1fr)`
  ]

  return (
    <div
      ref={layout}
      className="author-layout"
      style={{ gridTemplateColumns: columns.join(' ') }}
    >
      {children}
      <PaneDivider
        pane="outline"
        min={MIN_OUTLINE}
        width={outline}
        max={outlineMax}
        resize={(value, save) => resize('outline', value, save)}
      />
      {!ai && (
        <PaneDivider
          pane="preview"
          min={MIN_PREVIEW}
          width={preview}
          max={previewMax}
          resize={(value, save) => resize('preview', value, save)}
        />
      )}
    </div>
  )
}
