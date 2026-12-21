/**
 * Inline Layer-2 extension dialog card (`select`, `confirm`, `input`, `editor`)
 * displayed in SideChat whenever a sandboxed pi extension calls `ctx.ui.*`.
 */

import { useEffect, useState } from 'react'
import type { JSX } from 'react'
import type { ExtensionDialogResponse, PendingExtensionDialog } from '@shared/types'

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
    <div
      className="extension-dialog-card"
      role="dialog"
      aria-label={dialog.title}
      style={{
        margin: '0.6rem 0',
        padding: '0.85rem 0.95rem',
        borderRadius: '10px',
        border: '1px solid var(--border-strong, var(--border))',
        background: 'var(--bg-elevated, var(--surface))',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.6rem'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
        <strong style={{ fontSize: '0.88rem' }}>{dialog.title}</strong>
        <span
          className="plugin-chip"
          style={{ fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}
        >
          Extension
        </span>
      </div>

      {dialog.message && (
        <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-muted)', whiteSpace: 'pre-wrap' }}>
          {dialog.message}
        </p>
      )}

      {dialog.kind === 'confirm' && (
        <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="secondary"
            disabled={submitting || disabled}
            onClick={() => void sendResponse({ confirmed: false })}
          >
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            disabled={submitting || disabled}
            onClick={() => void sendResponse({ confirmed: true })}
          >
            Confirm
          </button>
        </div>
      )}

      {dialog.kind === 'select' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
          {(dialog.options ?? []).map((opt) => (
            <button
              key={opt}
              type="button"
              className="secondary"
              style={{ textAlign: 'left', justifyContent: 'flex-start' }}
              disabled={submitting || disabled}
              onClick={() => void sendResponse({ value: opt })}
            >
              {opt}
            </button>
          ))}
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '0.2rem' }}>
            <button
              type="button"
              className="ghost"
              disabled={submitting || disabled}
              onClick={() => void sendResponse({ cancelled: true })}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {dialog.kind === 'input' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void sendResponse({ value: textValue })
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}
        >
          <input
            type="text"
            value={textValue}
            placeholder={dialog.placeholder ?? ''}
            disabled={submitting || disabled}
            autoFocus
            onChange={(e) => setTextValue(e.target.value)}
            style={{
              width: '100%',
              padding: '0.45rem 0.6rem',
              borderRadius: '6px',
              border: '1px solid var(--border)',
              background: 'var(--bg)',
              color: 'var(--text)',
              fontSize: '0.85rem'
            }}
          />
          <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="secondary"
              disabled={submitting || disabled}
              onClick={() => void sendResponse({ cancelled: true })}
            >
              Cancel
            </button>
            <button type="submit" className="primary" disabled={submitting || disabled}>
              Submit
            </button>
          </div>
        </form>
      )}

      {dialog.kind === 'editor' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void sendResponse({ value: textValue })
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}
        >
          <textarea
            value={textValue}
            rows={5}
            disabled={submitting || disabled}
            autoFocus
            onChange={(e) => setTextValue(e.target.value)}
            style={{
              width: '100%',
              padding: '0.5rem 0.6rem',
              borderRadius: '6px',
              border: '1px solid var(--border)',
              background: 'var(--bg)',
              color: 'var(--text)',
              fontSize: '0.84rem',
              fontFamily: 'var(--font-mono, monospace)',
              resize: 'vertical'
            }}
          />
          <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="secondary"
              disabled={submitting || disabled}
              onClick={() => void sendResponse({ cancelled: true })}
            >
              Cancel
            </button>
            <button type="submit" className="primary" disabled={submitting || disabled}>
              Save
            </button>
          </div>
        </form>
      )}
    </div>
  )
}
