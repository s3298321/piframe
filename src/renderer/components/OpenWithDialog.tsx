import { useEffect, useState } from 'react'
import type { JSX } from 'react'
import { createPortal } from 'react-dom'
import { getFileHandlerKey } from '@shared/file-handlers'
import type { PiframeFileHandlerContribution } from '@shared/types'
import ActionButton from './ActionButton'

export interface OpenWithDialogProps {
  fileName: string
  handlers: PiframeFileHandlerContribution[]
  activeHandlerKey: string | null
  defaultHandlerKey: string | null
  overrideTargetLabel: string
  onConfirm: (handlerKey: string, setAsDefault: boolean) => void
  onCancel: () => void
}

/**
 * Picker dialog for choosing which installed extension opens a file when multiple
 * file handlers claim the same format. Includes a "Set as default" option (checked by default)
 * persisted per vault.
 */
export default function OpenWithDialog({
  fileName,
  handlers,
  activeHandlerKey,
  defaultHandlerKey,
  overrideTargetLabel,
  onConfirm,
  onCancel
}: OpenWithDialogProps): JSX.Element {
  const initialKey =
    activeHandlerKey ??
    defaultHandlerKey ??
    (handlers[0] ? getFileHandlerKey(handlers[0]) : '')

  const [selectedKey, setSelectedKey] = useState<string>(initialKey)
  const [setAsDefault, setSetAsDefault] = useState<boolean>(true)

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCancel()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onCancel])

  const submit = (): void => {
    if (!selectedKey) return
    onConfirm(selectedKey, setAsDefault)
  }

  return createPortal(
    <div
      className="dialog-backdrop"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          event.preventDefault()
          onCancel()
        }
      }}
    >
      <form
        className="dialog open-with-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="piframe-open-with-title"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <h2 id="piframe-open-with-title">Open “{fileName}” with</h2>

        <div className="open-with-list" role="radiogroup" aria-label="Available file handlers">
          {handlers.map((handler) => {
            const key = getFileHandlerKey(handler)
            const isSelected = key === selectedKey
            const isActive = key === activeHandlerKey
            const isDefault = key === defaultHandlerKey
            const badge = isDefault ? 'Default' : isActive ? 'Current' : null

            return (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={isSelected}
                className={`open-with-option${isSelected ? ' selected' : ''}`}
                onClick={() => setSelectedKey(key)}
                onDoubleClick={() => onConfirm(key, setAsDefault)}
              >
                <span className="open-with-radio" aria-hidden="true" />
                <span className="open-with-option-text">
                  <span className="open-with-option-label">{handler.label}</span>
                  <span className="open-with-option-ext">{handler.extensionId}</span>
                </span>
                {badge && <span className="plugin-chip open-with-badge">{badge}</span>}
              </button>
            )
          })}
        </div>

        <label className="open-with-default-toggle">
          <input
            type="checkbox"
            checked={setAsDefault}
            onChange={(event) => setSetAsDefault(event.target.checked)}
          />
          <span>Always use for {overrideTargetLabel} in this vault</span>
        </label>

        <div className="actions">
          <ActionButton icon="close" className="secondary dialog-cancel" onClick={onCancel}>
            Cancel
          </ActionButton>
          <ActionButton type="submit" icon="check" disabled={!selectedKey}>
            Open
          </ActionButton>
        </div>
      </form>
    </div>,
    document.body
  )
}
