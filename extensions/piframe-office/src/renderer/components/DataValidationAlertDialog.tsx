import { useId, type JSX } from 'react'
import { Button, Dialog, Icon } from '@piframe/ui/react'
import type { DataValidationResult } from '../../core/spreadsheet'

export interface PendingValidationAlert {
  row: number
  col: number
  rawInput: string
  move?: { dRow: number; dCol: number }
  result: DataValidationResult
}

export interface DataValidationAlertDialogProps {
  pending: PendingValidationAlert | null
  onRetry: () => void
  onContinue: () => void
  onCancel: () => void
}

export function DataValidationAlertDialog({
  pending,
  onRetry,
  onContinue,
  onCancel
}: DataValidationAlertDialogProps): JSX.Element | null {
  const titleId = useId()
  const detailId = useId()

  if (!pending) return null

  const style = pending.result.errorStyle ?? 'stop'
  const title = pending.result.errorTitle || 'Invalid Value'
  const message =
    pending.result.errorMessage ||
    pending.result.defaultMessage ||
    'This value does not match the data validation restrictions defined for this cell.'

  const iconName = style === 'information' ? 'info' : 'warning'
  const iconToneClass =
    style === 'stop'
      ? 'sheet-dv-alert-icon--stop'
      : style === 'warning'
        ? 'sheet-dv-alert-icon--warning'
        : 'sheet-dv-alert-icon--info'

  return (
    <Dialog
      open
      size="sm"
      role="alertdialog"
      ariaLabelledBy={titleId}
      ariaDescribedBy={detailId}
      className="sheet-dv-alert-dialog"
      onClose={onCancel}
    >
      <div className="sheet-dv-alert-header">
        <span className={`sheet-dv-alert-icon ${iconToneClass}`} aria-hidden="true">
          <Icon name={iconName} size={18} />
        </span>
        <h2 id={titleId} className="pf-dialog-title sheet-dv-alert-title">
          {title}
        </h2>
      </div>
      <p id={detailId} className="pf-dialog-detail sheet-dv-alert-body">
        {message}
      </p>
      <div className="pf-dialog-actions actions">
        {style === 'stop' && (
          <>
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
            <Button variant="primary" onClick={onRetry}>
              Retry
            </Button>
          </>
        )}
        {style === 'warning' && (
          <>
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <Button variant="secondary" onClick={onRetry}>
              Edit
            </Button>
            <Button variant="primary" onClick={onContinue}>
              Continue
            </Button>
          </>
        )}
        {style === 'information' && (
          <>
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
            <Button variant="primary" onClick={onContinue}>
              OK
            </Button>
          </>
        )}
      </div>
    </Dialog>
  )
}
