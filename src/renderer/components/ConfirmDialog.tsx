import { useEffect, useRef } from 'react'
import type { JSX } from 'react'
import { createPortal } from 'react-dom'
import ActionButton, { type ActionIcon } from './ActionButton'

export interface ConfirmRequest {
  title: string
  detail: string
  confirmLabel: string
  cancelLabel: string
  confirmIcon?: ActionIcon
  cancelIcon?: ActionIcon
  danger?: boolean
}

/**
 * In-app confirmation dialog. Escape always cancels, and focus starts on Cancel
 * so a stray Enter chooses the safe option.
 */
export default function ConfirmDialog({
  request,
  onResult
}: {
  request: ConfirmRequest
  onResult: (confirmed: boolean) => void
}): JSX.Element {
  const cancel = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    cancel.current?.focus()
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onResult(false)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onResult])

  return createPortal(
    <div
      className="dialog-backdrop"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          event.preventDefault()
          onResult(false)
        }
      }}
    >
      <div
        className="dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="piframe-dialog-title"
        aria-describedby="piframe-dialog-detail"
      >
        <h2 id="piframe-dialog-title">{request.title}</h2>
        <p id="piframe-dialog-detail">{request.detail}</p>
        <div className="actions">
          <ActionButton
            ref={cancel}
            icon={request.cancelIcon ?? 'close'}
            className="secondary dialog-cancel"
            onClick={() => onResult(false)}
          >
            {request.cancelLabel}
          </ActionButton>
          <ActionButton
            icon={request.confirmIcon ?? 'check'}
            className={`dialog-confirm${request.danger ? ' danger' : ''}`}
            onClick={() => onResult(true)}
          >
            {request.confirmLabel}
          </ActionButton>
        </div>
      </div>
    </div>,
    document.body
  )
}
