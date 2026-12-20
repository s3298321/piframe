import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type JSX, type ReactNode } from 'react'

const OPENED = 'piframe:floating-surface-opened'

/** One mounted surface that smoothly morphs between a launcher pill and its expanded panel. */
export default function FloatingSurface({
  name,
  label,
  open,
  onOpenChange,
  icon,
  children,
  active = false
}: {
  name: string
  label: string
  open: boolean
  onOpenChange: (value: boolean) => void
  icon: ReactNode
  children: ReactNode
  active?: boolean
}): JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [height, setHeight] = useState(56)
  const change = useRef(onOpenChange)
  change.current = onOpenChange

  useLayoutEffect(() => {
    const element = panel.current
    if (!element) return
    const measure = (): void => setHeight(element.getBoundingClientRect().height + 2)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const other = (event: Event): void => {
      if ((event as CustomEvent<string>).detail !== name) change.current(false)
    }
    window.addEventListener(OPENED, other)
    return () => window.removeEventListener(OPENED, other)
  }, [name])

  useEffect(() => {
    if (!open) return
    window.dispatchEvent(new CustomEvent(OPENED, { detail: name }))
    const focus =
      panel.current?.querySelector<HTMLElement>('input[type=search]') ??
      panel.current?.querySelector<HTMLElement>('button')
    focus?.focus()
    const outside = (event: PointerEvent): void => {
      if (!root.current?.contains(event.target as Node) && !(event.target as HTMLElement).closest?.('[role="dialog"]')) {
        change.current(false)
      }
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open, name])

  const close = (): void => {
    onOpenChange(false)
    trigger.current?.focus()
  }

  return (
    <div
      ref={root}
      className={`writing-launcher ${name}-floating${open ? ' expanded' : ''}${active ? ' conversation-active' : ''}`}
      style={{ height: open ? height : 56 } as CSSProperties}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.stopPropagation()
          close()
        }
      }}
    >
      <div ref={panel} className="writing-launcher-panel" role="region" aria-label={label} inert={!open} aria-hidden={!open}>
        <header>
          <strong>{label}</strong>
          <button
            type="button"
            className="writing-launcher-close"
            aria-label={`Collapse ${label.toLowerCase()}`}
            onClick={close}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
        {children}
      </div>
      <button
        type="button"
        ref={trigger}
        className="writing-launcher-toggle"
        title={label}
        aria-label={label}
        aria-expanded={open}
        aria-hidden={open}
        tabIndex={open ? -1 : 0}
        onClick={() => onOpenChange(true)}
      >
        {icon}
      </button>
    </div>
  )
}
