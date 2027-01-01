import { useState, type JSX } from 'react'
import { getFileHandlerKey } from '@shared/file-handlers'
import type { PiframeFileHandlerContribution } from '@shared/types'
import { Badge, Button, Checkbox, Dialog } from '@piframe/ui/react'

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
 * file handlers claim the same format.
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

  const submit = (): void => {
    if (!selectedKey) return
    onConfirm(selectedKey, setAsDefault)
  }

  return (
    <Dialog
      className="open-with-dialog"
      ariaLabelledBy="piframe-open-with-title"
      onClose={onCancel}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <h2 id="piframe-open-with-title" className="pf-dialog-title">
          Open “{fileName}” with
        </h2>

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
                {badge && (
                  <Badge mono className="open-with-badge">
                    {badge}
                  </Badge>
                )}
              </button>
            )
          })}
        </div>

        <Checkbox
          muted
          wrapperClassName="open-with-default-toggle"
          checked={setAsDefault}
          onChange={(event) => setSetAsDefault(event.target.checked)}
          label={`Always use for ${overrideTargetLabel} in this project`}
        />

        <div className="pf-dialog-actions actions">
          <Button variant="secondary" icon="close" className="dialog-cancel" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" icon="check" disabled={!selectedKey}>
            Open
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
