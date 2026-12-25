import { useEffect, useRef, useState, type JSX, type KeyboardEvent } from 'react'
import { Button, Input } from '@piframe/ui/react'

export interface InlinePlainTextProps {
  value: string
  placeholder?: string
  ariaLabel: string
  rows?: number
  singleLine?: boolean
  className?: string
  inputClassName?: string
  onEditingChange?: (editing: boolean) => void
  onSave: (next: string) => Promise<boolean | void> | boolean | void
}

export function InlinePlainText({
  value,
  placeholder = 'Click to add...',
  ariaLabel,
  rows = 3,
  singleLine = false,
  className = '',
  inputClassName = '',
  onEditingChange,
  onSave
}: InlinePlainTextProps): JSX.Element {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const [saving, setSaving] = useState(false)
  const cancelledRef = useRef(false)
  const committedRef = useRef(false)
  const onEditingChangeRef = useRef(onEditingChange)
  onEditingChangeRef.current = onEditingChange
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!editing) {
      setDraft(value)
    }
  }, [value, editing])

  useEffect(() => {
    onEditingChangeRef.current?.(editing)
  }, [editing])

  useEffect(() => {
    return () => {
      onEditingChangeRef.current?.(false)
    }
  }, [])

  useEffect(() => {
    if (!editing) return
    cancelledRef.current = false
    committedRef.current = false
    const el = singleLine ? inputRef.current : textareaRef.current
    if (el) {
      el.focus()
      const end = el.value.length
      el.setSelectionRange(end, end)
    }
  }, [editing, singleLine])

  const startEditing = (): void => {
    setDraft(value)
    setEditing(true)
  }

  const cancel = (): void => {
    if (saving) return
    cancelledRef.current = true
    setDraft(value)
    setEditing(false)
  }

  const commitSingleLine = (): void => {
    if (cancelledRef.current || committedRef.current) return
    committedRef.current = true
    const next = draft.trim()
    setEditing(false)
    if (!next) {
      setDraft(value)
      return
    }
    if (next !== value) {
      void onSave(next)
    }
  }

  const commitMultiLine = async (): Promise<void> => {
    if (saving) return
    if (draft === value) {
      setEditing(false)
      return
    }
    setSaving(true)
    try {
      const result = await onSave(draft)
      if (result !== false) {
        setEditing(false)
      }
    } catch {
      // Preserve draft when save fails.
    } finally {
      setSaving(false)
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      cancel()
      return
    }
    if (singleLine && event.key === 'Enter') {
      event.preventDefault()
      commitSingleLine()
      return
    }
    if (!singleLine && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      void commitMultiLine()
    }
  }

  if (editing) {
    if (singleLine) {
      return (
        <Input
          ref={inputRef}
          className={inputClassName}
          aria-label={ariaLabel}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commitSingleLine}
          onKeyDown={handleKeyDown}
        />
      )
    }

    return (
      <div className="org-inline-editor">
        <textarea
          ref={textareaRef}
          className={`org-inline-textarea${inputClassName ? ` ${inputClassName}` : ''}`}
          aria-label={ariaLabel}
          rows={rows}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <div className="org-inline-editor-actions">
          <Button
            variant="primary"
            size="sm"
            icon="save"
            disabled={saving}
            onClick={() => void commitMultiLine()}
          >
            Save
          </Button>
          <Button variant="ghost" size="sm" disabled={saving} onClick={cancel}>
            Cancel
          </Button>
        </div>
      </div>
    )
  }

  const isEmpty = value.trim().length === 0

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={ariaLabel}
      className={`org-inline-text${isEmpty ? ' is-empty' : ''}${className ? ` ${className}` : ''}`}
      onClick={startEditing}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          startEditing()
        }
      }}
    >
      {isEmpty ? placeholder : value}
    </div>
  )
}
