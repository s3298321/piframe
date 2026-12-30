import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type JSX,
  type ReactNode,
  type RefObject
} from 'react'
import { Button, IconButton, type IconName } from '@piframe/ui/react'
import { usePopupOriginMotion, type PopupOrigin } from '../popup-motion'
import { isWorkspaceInert } from './InventoryItemDialog'

export type DietSheetKind = 'inventory' | 'cookbook' | 'batches'

export interface DietSheetModalProps {
  hostRef: RefObject<HTMLElement | null>
  openSheet: DietSheetKind | null
  openSeq: number
  origin: PopupOrigin | null
  title: string
  primaryAction?: { label: string; icon?: IconName; onClick: () => void }
  onClose: () => void
  children: ReactNode
}

function hasNestedOpenOverlay(sheetDialogEl: HTMLElement | null): boolean {
  if (typeof document === 'undefined' || !document.body) return false
  const overlays = document.body.querySelectorAll(
    '[role="dialog"], [role="alertdialog"], .pf-popover, [role="menu"], [role="listbox"]'
  )
  for (let i = 0; i < overlays.length; i += 1) {
    const el = overlays[i]
    if (!el || el === sheetDialogEl) continue
    if (el.closest('[inert]')) continue
    return true
  }
  return false
}

export function DietSheetModal({
  hostRef,
  openSheet,
  openSeq,
  origin,
  title,
  primaryAction,
  onClose,
  children
}: DietSheetModalProps): JSX.Element {
  const backdropRef = useRef<HTMLDivElement | null>(null)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const prevOpenSheetRef = useRef<DietSheetKind | null>(null)
  const returnFocusElRef = useRef<HTMLElement | null>(null)

  const { isClosing, animateClose } = usePopupOriginMotion({
    hostRef,
    backdropRef,
    dialogRef,
    origin,
    openKey: openSheet ? `${openSheet}:${openSeq}` : 'closed',
    active: openSheet !== null
  })

  const isParked = openSheet === null
  const isInert = isParked || isClosing

  useLayoutEffect(() => {
    const el = backdropRef.current
    if (!el) return
    const htmlEl = el as HTMLElement & { inert?: boolean }
    htmlEl.inert = isInert
    if (isInert) {
      el.setAttribute('inert', '')
    } else {
      el.removeAttribute('inert')
    }
  }, [isInert])

  const requestClose = useCallback((): void => {
    if (openSheet === null || isClosing) return
    animateClose(onClose)
  }, [openSheet, isClosing, animateClose, onClose])

  useEffect(() => {
    const prev = prevOpenSheetRef.current
    prevOpenSheetRef.current = openSheet

    if (openSheet !== null) {
      if (origin?.element) {
        returnFocusElRef.current = origin.element
      } else if (
        prev === null &&
        typeof document !== 'undefined' &&
        document.activeElement instanceof HTMLElement
      ) {
        returnFocusElRef.current = document.activeElement
      }
      const dialog = dialogRef.current
      if (
        dialog &&
        !isWorkspaceInert(hostRef.current) &&
        (!document.activeElement || !dialog.contains(document.activeElement))
      ) {
        dialog.focus({ preventScroll: true })
      }
    } else if (prev !== null) {
      const target = returnFocusElRef.current
      returnFocusElRef.current = null
      if (target && target.isConnected && !isWorkspaceInert(target)) {
        target.focus({ preventScroll: true })
      }
    }
  }, [openSheet, openSeq, origin, hostRef])

  useEffect(() => {
    if (openSheet === null || isClosing) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (isWorkspaceInert(hostRef.current)) return
      if (hasNestedOpenOverlay(dialogRef.current)) return
      event.preventDefault()
      requestClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [openSheet, isClosing, hostRef, requestClose])

  const backdropClassName = [
    'diet-sheet-backdrop',
    isParked ? 'diet-sheet-backdrop--parked' : '',
    isClosing ? 'is-closing' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      ref={backdropRef}
      className={backdropClassName}
      aria-hidden={isParked ? 'true' : undefined}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          requestClose()
        }
      }}
    >
      <div
        ref={dialogRef}
        className="diet-sheet-dialog pf-sheet-controls"
        role={isParked ? undefined : 'dialog'}
        aria-modal={isParked ? undefined : 'true'}
        aria-label={title || 'Diet sheet'}
        data-sheet-kind={openSheet ?? ''}
        tabIndex={isParked ? undefined : -1}
      >
        <div className="diet-sheet-header">
          <h2 className="diet-sheet-title">{title}</h2>
          <div className="diet-sheet-header-actions">
            {primaryAction ? (
              <Button variant="ghost" icon={primaryAction.icon} onClick={primaryAction.onClick}>
                {primaryAction.label}
              </Button>
            ) : null}
            <IconButton
              icon="close"
              aria-label="Close"
              onClick={requestClose}
            />
          </div>
        </div>
        <div className="diet-sheet-body">{children}</div>
      </div>
    </div>
  )
}
