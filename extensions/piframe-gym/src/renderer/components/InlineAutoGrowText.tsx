import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent
} from 'react'

function fitAutoGrow(el: HTMLTextAreaElement, twin: HTMLTextAreaElement): void {
  const cs = getComputedStyle(el)
  const borderY = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0)
  const wanted = twin.scrollHeight + borderY
  if (wanted <= 0) return
  const ceiling = parseFloat(cs.maxHeight) || Infinity
  el.style.height = `${Math.min(wanted, ceiling)}px`
  el.style.overflowY = wanted > ceiling ? 'auto' : 'hidden'
}

interface AutoGrowTextareaProps {
  value: string
  ariaLabel: string
  placeholder?: string
  className?: string
  disabled?: boolean
  autoFocus?: boolean
  onChange: (next: string) => void
  onBlur?: () => void
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void
}

function AutoGrowTextarea({
  value,
  ariaLabel,
  placeholder,
  className = '',
  disabled = false,
  autoFocus = false,
  onChange,
  onBlur,
  onKeyDown
}: AutoGrowTextareaProps): JSX.Element {
  const fieldRef = useRef<HTMLTextAreaElement | null>(null)
  const twinRef = useRef<HTMLTextAreaElement | null>(null)
  const [animated, setAnimated] = useState(false)

  useLayoutEffect(() => {
    const el = fieldRef.current
    const twin = twinRef.current
    if (el && twin) {
      fitAutoGrow(el, twin)
    }
  }, [value])

  useEffect(() => {
    let cancelled = false
    const frame = requestAnimationFrame(() => {
      if (!cancelled) setAnimated(true)
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
    }
  }, [])

  useLayoutEffect(() => {
    const el = fieldRef.current
    const twin = twinRef.current
    if (!el || !twin || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => fitAutoGrow(el, twin))
    observer.observe(twin)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!autoFocus) return
    const el = fieldRef.current
    if (!el) return
    el.focus()
    const end = el.value.length
    try {
      el.setSelectionRange(end, end)
    } catch {
      // Ignore selection errors in unsupported environments.
    }
  }, [autoFocus])

  return (
    <div className="gym-autogrow-wrap">
      <textarea
        ref={fieldRef}
        rows={1}
        aria-label={ariaLabel}
        placeholder={placeholder}
        disabled={disabled}
        className={`gym-autogrow-input${animated ? ' is-animated' : ''}${className ? ` ${className}` : ''}`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
      />
      <textarea
        ref={twinRef}
        rows={1}
        className={`gym-autogrow-input gym-autogrow-twin${className ? ` ${className}` : ''}`}
        value={value || ' '}
        readOnly
        tabIndex={-1}
        aria-hidden="true"
      />
    </div>
  )
}

export interface InlineAutoGrowTextProps {
  value: string
  placeholder?: string
  ariaLabel: string
  allowEmpty?: boolean
  disabled?: boolean
  className?: string
  inputClassName?: string
  onSave: (next: string) => Promise<boolean | void> | boolean | void
}

export function InlineAutoGrowText({
  value,
  placeholder = 'Add a note...',
  ariaLabel,
  allowEmpty = true,
  disabled = false,
  className = '',
  inputClassName = '',
  onSave
}: InlineAutoGrowTextProps): JSX.Element {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const cancelledRef = useRef(false)
  const committedRef = useRef(false)

  useEffect(() => {
    if (!editing) {
      setDraft(value)
    }
  }, [value, editing])

  const startEditing = (): void => {
    if (disabled) return
    cancelledRef.current = false
    committedRef.current = false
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
    const next = draft.trim()
    setEditing(false)
    if (!next && !allowEmpty) {
      setDraft(value)
      return
    }
    if (next !== value) {
      void onSave(next)
    }
  }

  if (editing) {
    return (
      <AutoGrowTextarea
        autoFocus
        ariaLabel={ariaLabel}
        placeholder={placeholder}
        className={inputClassName}
        value={draft}
        disabled={disabled}
        onChange={(next) => setDraft(next.replace(/[\r\n]+/g, ' '))}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            cancel()
            return
          }
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            commit()
          }
        }}
      />
    )
  }

  const isEmpty = value.trim().length === 0

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={ariaLabel}
      className={`gym-inline-text${isEmpty ? ' is-empty' : ''}${className ? ` ${className}` : ''}`}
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
