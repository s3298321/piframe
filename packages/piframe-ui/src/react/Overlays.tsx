import {
  cloneElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type ReactElement,
  type ReactNode,
  type RefObject
} from 'react'
import { createPortal } from 'react-dom'
import type { IconName } from '../icons/registry.js'
import { Button, IconButton } from './Button.js'

const TOOLTIP_EVENT = 'piframe:tooltip'
const FLOATING_EVENT = 'piframe:floating-surface-opened'

export interface TooltipProps {
  label: string
  delayMs?: number
  children: ReactElement
}

/** App-rendered hover/focus tooltip sharing the singleton `piframe:tooltip` protocol. */
export function Tooltip({ label, delayMs = 150, children }: TooltipProps): JSX.Element {
  const id = useId()
  const trigger = useRef<HTMLSpanElement>(null)
  const bubble = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const focused = useRef(false)
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState<{ top: number; left: number } | null>(null)
  const child = children as ReactElement<{ 'aria-describedby'?: string }>

  const hide = (): void => {
    clearTimeout(timer.current)
    setOpen(false)
  }
  const show = (): void => {
    document.dispatchEvent(new CustomEvent(TOOLTIP_EVENT, { detail: id }))
    setOpen(true)
  }

  useEffect(() => {
    const onShow = (event: Event): void => {
      if ((event as CustomEvent<string>).detail !== id) {
        clearTimeout(timer.current)
        setOpen(false)
      }
    }
    document.addEventListener(TOOLTIP_EVENT, onShow)
    return () => {
      clearTimeout(timer.current)
      document.removeEventListener(TOOLTIP_EVENT, onShow)
    }
  }, [id])

  useLayoutEffect(() => {
    if (!open || !trigger.current || !bubble.current) return
    const box = trigger.current.getBoundingClientRect()
    const { width, height } = bubble.current.getBoundingClientRect()
    const above = box.top - height - 8
    setAt({
      top: Math.max(
        8,
        Math.min(above >= 8 ? above : box.bottom + 8, window.innerHeight - height - 8)
      ),
      left: Math.max(
        8,
        Math.min(box.left + (box.width - width) / 2, window.innerWidth - width - 8)
      )
    })
  }, [open, label])

  useEffect(() => {
    if (!open) return
    const dismiss = (): void => setOpen(false)
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') dismiss()
    }
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', dismiss)
    window.addEventListener('scroll', dismiss, true)
    return () => {
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', dismiss, true)
    }
  }, [open])

  return (
    <span
      className="pf-tooltip-trigger tooltip-trigger"
      ref={trigger}
      onPointerEnter={() => {
        clearTimeout(timer.current)
        timer.current = setTimeout(show, delayMs)
      }}
      onPointerLeave={() => {
        clearTimeout(timer.current)
        if (!focused.current) setOpen(false)
      }}
      onFocusCapture={() => {
        clearTimeout(timer.current)
        focused.current = true
        show()
      }}
      onBlurCapture={(event) => {
        if (event.relatedTarget instanceof Node && trigger.current?.contains(event.relatedTarget)) {
          return
        }
        focused.current = false
        hide()
      }}
      onClickCapture={hide}
      onContextMenuCapture={hide}
    >
      {cloneElement(child, { 'aria-describedby': open ? id : child.props['aria-describedby'] })}
      {open &&
        createPortal(
          <div
            className="pf-tooltip tooltip"
            role="tooltip"
            id={id}
            ref={bubble}
            style={{
              top: at?.top ?? 0,
              left: at?.left ?? 0,
              visibility: at ? 'visible' : 'hidden'
            }}
          >
            {label}
          </div>,
          document.body
        )}
    </span>
  )
}

export interface PopoverProps {
  open: boolean
  anchorRef: RefObject<HTMLElement | null>
  align?: 'left' | 'right'
  side?: 'auto' | 'above' | 'below'
  offset?: number
  className?: string
  ariaLabel?: string
  onClose: () => void
  children: ReactNode
}

export function Popover({
  open,
  anchorRef,
  align = 'left',
  side = 'auto',
  offset = 6,
  className = '',
  ariaLabel,
  onClose,
  children
}: PopoverProps): JSX.Element | null {
  const panelRef = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ top: number; left: number } | null>(null)

  useLayoutEffect(() => {
    if (!open) {
      setAt(null)
      return
    }
    const anchor = anchorRef.current
    const panel = panelRef.current
    if (!anchor || !panel) return
    const update = (): void => {
      const box = anchor.getBoundingClientRect()
      const width = panel.offsetWidth
      const height = panel.offsetHeight
      const left = align === 'right' ? box.right - width : box.left
      const below = box.bottom + offset
      const flip =
        side === 'above' ||
        (side === 'auto' &&
          below + height > window.innerHeight - 8 &&
          box.top > window.innerHeight - box.bottom)
      setAt({
        top: flip ? Math.max(8, box.top - offset - height) : Math.min(below, window.innerHeight - height - 8),
        left: Math.max(8, Math.min(left, window.innerWidth - width - 8))
      })
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [open, anchorRef, align, side, offset])

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent): void => {
      const target = event.target as Node
      if (panelRef.current?.contains(target) || anchorRef.current?.contains(target)) return
      onClose()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, anchorRef, onClose])

  if (!open) return null

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={ariaLabel}
      className={className ? `pf-popover ${className}` : 'pf-popover'}
      style={{
        top: at?.top ?? -9999,
        left: at?.left ?? -9999,
        visibility: at ? 'visible' : 'hidden'
      }}
    >
      {children}
    </div>,
    document.body
  )
}

export interface DialogProps {
  open?: boolean
  size?: 'sm' | 'md' | 'lg'
  flush?: boolean
  role?: 'dialog' | 'alertdialog'
  ariaLabelledBy?: string
  ariaDescribedBy?: string
  ariaLabel?: string
  dismissible?: boolean
  className?: string
  backdropClassName?: string
  onClose?: () => void
  children: ReactNode
}

export function Dialog({
  open = true,
  size = 'sm',
  flush = false,
  role = 'dialog',
  ariaLabelledBy,
  ariaDescribedBy,
  ariaLabel,
  dismissible = true,
  className = '',
  backdropClassName = '',
  onClose,
  children
}: DialogProps): JSX.Element | null {
  useEffect(() => {
    if (!open || !dismissible || !onClose) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, dismissible, onClose])

  if (!open) return null

  const classes = [
    'pf-dialog',
    'dialog',
    size !== 'sm' ? `pf-dialog--${size}` : '',
    flush ? 'pf-dialog--flush' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  return createPortal(
    <div
      className={backdropClassName ? `pf-dialog-backdrop dialog-backdrop ${backdropClassName}` : 'pf-dialog-backdrop dialog-backdrop'}
      role="presentation"
      onPointerDown={(event) => {
        if (dismissible && onClose && event.target === event.currentTarget) {
          event.preventDefault()
          onClose()
        }
      }}
    >
      <div
        className={classes}
        role={role}
        aria-modal="true"
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        aria-label={ariaLabel}
      >
        {children}
      </div>
    </div>,
    document.body
  )
}

export interface ConfirmRequest {
  title: string
  detail: string
  confirmLabel: string
  cancelLabel: string
  confirmIcon?: IconName
  cancelIcon?: IconName
  danger?: boolean
}

export interface ConfirmDialogProps {
  request: ConfirmRequest
  onResult: (confirmed: boolean) => void
}

/** In-app confirmation dialog. Escape always cancels; focus starts on Cancel. */
export function ConfirmDialog({ request, onResult }: ConfirmDialogProps): JSX.Element {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const detailId = useId()

  useEffect(() => {
    cancelRef.current?.focus()
  }, [])

  return (
    <Dialog
      role="alertdialog"
      ariaLabelledBy={titleId}
      ariaDescribedBy={detailId}
      onClose={() => onResult(false)}
    >
      <h2 id={titleId} className="pf-dialog-title">
        {request.title}
      </h2>
      <p id={detailId} className="pf-dialog-detail">
        {request.detail}
      </p>
      <div className="pf-dialog-actions actions">
        <Button
          ref={cancelRef}
          variant="secondary"
          icon={request.cancelIcon ?? 'close'}
          className="dialog-cancel"
          onClick={() => onResult(false)}
        >
          {request.cancelLabel}
        </Button>
        <Button
          variant={request.danger ? 'danger' : 'primary'}
          icon={request.confirmIcon ?? 'check'}
          className={`dialog-confirm${request.danger ? ' danger' : ''}`}
          onClick={() => onResult(true)}
        >
          {request.confirmLabel}
        </Button>
      </div>
    </Dialog>
  )
}

export interface FloatingSurfaceProps {
  name: string
  label: string
  open: boolean
  onOpenChange: (value: boolean) => void
  icon: ReactNode
  children: ReactNode
  active?: boolean
}

/** Morphing floating launcher surface that expands from a pill into a panel. */
export function FloatingSurface({
  name,
  label,
  open,
  onOpenChange,
  icon,
  children,
  active = false
}: FloatingSurfaceProps): JSX.Element {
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
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const other = (event: Event): void => {
      if ((event as CustomEvent<string>).detail !== name) change.current(false)
    }
    window.addEventListener(FLOATING_EVENT, other)
    return () => window.removeEventListener(FLOATING_EVENT, other)
  }, [name])

  useEffect(() => {
    if (!open) return
    window.dispatchEvent(new CustomEvent(FLOATING_EVENT, { detail: name }))
    const focus =
      panel.current?.querySelector<HTMLElement>('input[type=search]') ??
      panel.current?.querySelector<HTMLElement>('button')
    focus?.focus()
    const outside = (event: PointerEvent): void => {
      if (
        !root.current?.contains(event.target as Node) &&
        !(event.target as HTMLElement).closest?.('[role="dialog"]')
      ) {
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
      className={`pf-floating-surface ${name}-floating${open ? ' expanded' : ''}${
        active ? ' conversation-active' : ''
      }`}
      style={{ height: open ? height : 56 } as CSSProperties}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.stopPropagation()
          close()
        }
      }}
    >
      <div
        ref={panel}
        className="pf-floating-surface-panel"
        role="region"
        aria-label={label}
        inert={!open}
        aria-hidden={!open}
      >
        <header className="pf-floating-surface-head">
          <strong>{label}</strong>
          <IconButton
            icon="close"
            variant="secondary"
            pill
            aria-label={`Collapse ${label.toLowerCase()}`}
            onClick={close}
          />
        </header>
        {children}
      </div>
      <button
        type="button"
        ref={trigger}
        className="pf-floating-surface-toggle"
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
