import { useEffect, useRef, useState, type JSX, type KeyboardEvent } from 'react'
import { Input } from '@piframe/ui/react'

export interface InlinePlainTextProps {
  value: string
  placeholder?: string
  ariaLabel: string
  rows?: number
  singleLine?: boolean
  className?: string
  inputClassName?: string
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
  onSave
}: InlinePlainTextProps): JSX.Element {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const cancelledRef = useRef(false)
  const committedRef = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!editing) {
      setDraft(value)
    }
  }, [value, editing])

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
    cancelledRef.current = true
    setDraft(value)
    setEditing(false)
  }

  const commit = (): void => {
    if (cancelledRef.current || committedRef.current) return
    committedRef.current = true
    const next = singleLine ? draft.trim() : draft
    setEditing(false)
    if (singleLine && !next) {
      setDraft(value)
      return
    }
    if (next !== value) {
      void onSave(next)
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
      commit()
      return
    }
    if (!singleLine && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      commit()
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
          onBlur={commit}
          onKeyDown={handleKeyDown}
        />
      )
    }

    return (
      <textarea
        ref={textareaRef}
        className={`org-inline-textarea${inputClassName ? ` ${inputClassName}` : ''}`}
        aria-label={ariaLabel}
        rows={rows}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={handleKeyDown}
      />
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
