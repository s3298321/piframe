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
import { isWorkspaceInert, usePopupOriginMotion, type PopupOrigin } from '../popup-motion'

export type GymSheetKind = 'programs' | 'exercises' | 'progress'

export interface GymSheetModalProps {
  hostRef: RefObject<HTMLElement | null>
  openSheet: GymSheetKind | null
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

export function GymSheetModal({
  hostRef,
  openSheet,
  openSeq,
  origin,
  title,
  primaryAction,
  onClose,
  children
}: GymSheetModalProps): JSX.Element {
  const backdropRef = useRef<HTMLDivElement | null>(null)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const prevOpenSheetRef = useRef<GymSheetKind | null>(null)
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
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [openSheet, isClosing, hostRef, requestClose])

  const handleBackdropMouseDown = useCallback(
    (event: React.MouseEvent<HTMLDivElement>): void => {
      if (event.target === backdropRef.current) {
        requestClose()
      }
    },
    [requestClose]
  )

  return (
    <div
      ref={backdropRef}
      className={`gym-sheet-backdrop${isParked ? ' is-parked' : ''}`}
      aria-hidden={isInert ? 'true' : undefined}
      onMouseDown={handleBackdropMouseDown}
    >
      <div
        ref={dialogRef}
        className="gym-sheet-dialog pf-sheet-controls"
        role="dialog"
        aria-modal="true"
        aria-label={title || 'Gym Sheet'}
        tabIndex={-1}
      >
        <div className="gym-sheet-header">
          <h2 className="gym-sheet-title">{title}</h2>
          <div className="gym-sheet-header-actions">
            {primaryAction && (
              <Button
                variant="ghost"
                size="sm"
                icon={primaryAction.icon}
                onClick={primaryAction.onClick}
              >
                {primaryAction.label}
              </Button>
            )}
            <IconButton
              icon="close"
              size="sm"
              aria-label="Close sheet"
              onClick={requestClose}
            />
          </div>
        </div>
        <div className="gym-sheet-body">{children}</div>
      </div>
    </div>
  )
}
