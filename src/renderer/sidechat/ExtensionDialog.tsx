/**
 * Inline Layer-2 extension dialog card (`select`, `confirm`, `input`, `editor`)
 * displayed in SideChat whenever a sandboxed pi extension calls `ctx.ui.*`.
 */

import { useEffect, useState, type JSX } from 'react'
import type { ExtensionDialogResponse, PendingExtensionDialog } from '@shared/types'
import { Badge, Button, Input, Textarea } from '@piframe/ui/react'

export interface ExtensionDialogProps {
  dialog: PendingExtensionDialog
  disabled?: boolean
  onRespond: (requestId: string, response: ExtensionDialogResponse) => Promise<boolean>
}

export default function ExtensionDialog({
  dialog,
  disabled,
  onRespond
}: ExtensionDialogProps): JSX.Element {
  const [textValue, setTextValue] = useState(dialog.prefill ?? '')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    setTextValue(dialog.prefill ?? '')
    setSubmitting(false)
  }, [dialog.requestId, dialog.prefill])

  const sendResponse = async (response: ExtensionDialogResponse): Promise<void> => {
    if (submitting || disabled) return
    setSubmitting(true)
    try {
      await onRespond(dialog.requestId, response)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="extension-dialog-card pf-settings-card" role="dialog" aria-label={dialog.title}>
      <div className="extension-dialog-head">
        <strong>{dialog.title}</strong>
        <Badge className="extension-dialog-badge">Extension</Badge>
      </div>

      {dialog.message && <p className="extension-dialog-message">{dialog.message}</p>}

      {dialog.kind === 'confirm' && (
        <div className="extension-dialog-actions">
          <Button
            variant="secondary"
            disabled={submitting || disabled}
            onClick={() => void sendResponse({ confirmed: false })}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={submitting || disabled}
            onClick={() => void sendResponse({ confirmed: true })}
          >
            Confirm
          </Button>
        </div>
      )}

      {dialog.kind === 'select' && (
        <div className="extension-dialog-options">
          {(dialog.options ?? []).map((opt) => (
            <Button
              key={opt}
              variant="secondary"
              block
              className="extension-dialog-select-btn"
              disabled={submitting || disabled}
              onClick={() => void sendResponse({ value: opt })}
            >
              {opt}
            </Button>
          ))}
          <div className="extension-dialog-actions">
            <Button
              variant="ghost"
              disabled={submitting || disabled}
              onClick={() => void sendResponse({ cancelled: true })}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {dialog.kind === 'input' && (
        <form
          className="extension-dialog-form"
          onSubmit={(e) => {
            e.preventDefault()
            void sendResponse({ value: textValue })
          }}
        >
          <Input
            type="text"
            value={textValue}
            placeholder={dialog.placeholder ?? ''}
            disabled={submitting || disabled}
            autoFocus
            onChange={(e) => setTextValue(e.target.value)}
          />
          <div className="extension-dialog-actions">
            <Button
              variant="secondary"
              disabled={submitting || disabled}
              onClick={() => void sendResponse({ cancelled: true })}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={submitting || disabled}>
              Submit
            </Button>
          </div>
        </form>
      )}

      {dialog.kind === 'editor' && (
        <form
          className="extension-dialog-form"
          onSubmit={(e) => {
            e.preventDefault()
            void sendResponse({ value: textValue })
          }}
        >
          <Textarea
            mono
            value={textValue}
            rows={5}
            disabled={submitting || disabled}
            autoFocus
            onChange={(e) => setTextValue(e.target.value)}
          />
          <div className="extension-dialog-actions">
            <Button
              variant="secondary"
              disabled={submitting || disabled}
              onClick={() => void sendResponse({ cancelled: true })}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={submitting || disabled}>
              Save
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}
