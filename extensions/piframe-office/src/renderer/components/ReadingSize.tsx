import { useEffect, useRef, useState } from 'react'
import type { JSX, KeyboardEvent } from 'react'
import {
  canStepReadingScale,
  formatReadingScale,
  parseReadingPercent,
  stepReadingScale
} from '../../core/reading-scale'

/**
 * Floating bottom-left reading scale pill (A+ / % / A-) ported from opencourse-notebook.
 * Refuses mouse focus on its buttons so clicking never clears an active text selection.
 */
export function ReadingSize({
  scale,
  onChange
}: {
  scale: number
  onChange: (scale: number) => void
}): JSX.Element {
  const [editing, setEditing] = useState<string | null>(null)
  const field = useRef<HTMLInputElement | null>(null)
  const typed = useRef<string | null>(null)

  const edit = (value: string | null): void => {
    typed.current = value
    setEditing(value)
  }

  useEffect(() => {
    if (editing === null) return
    field.current?.focus()
    field.current?.select()
  }, [editing === null])

  const commit = (): void => {
    if (typed.current === null) return
    const next = parseReadingPercent(typed.current)
    edit(null)
    if (next !== null && next !== scale) onChange(next)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault()
      commit()
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      edit(null)
    }
  }

  return (
    <div className="reading-size-strip">
      <div
        className="reading-size"
        role="group"
        aria-label="Text size"
        onMouseDown={(event) => {
          if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
        }}
      >
        <button
          type="button"
          className="reading-size-larger"
          aria-label="Larger text"
          title="Larger text"
          disabled={!canStepReadingScale(scale, 1)}
          onClick={() => onChange(stepReadingScale(scale, 1))}
        >
          A<span aria-hidden="true">+</span>
        </button>
        {editing === null ? (
          <button
            type="button"
            className="reading-size-value"
            title="Type a text size"
            aria-label={`Text size ${formatReadingScale(scale)}. Press to type a size`}
            onClick={() => edit(String(Math.round(scale * 100)))}
          >
            {formatReadingScale(scale)}
          </button>
        ) : (
          <input
            ref={field}
            className="reading-size-field"
            type="text"
            inputMode="numeric"
            maxLength={5}
            aria-label="Text size in percent, from 50 to 200"
            value={editing}
            onChange={(event) => edit(event.target.value)}
            onKeyDown={onKeyDown}
            onBlur={commit}
          />
        )}
        <button
          type="button"
          className="reading-size-smaller"
          aria-label="Smaller text"
          title="Smaller text"
          disabled={!canStepReadingScale(scale, -1)}
          onClick={() => onChange(stepReadingScale(scale, -1))}
        >
          A<span aria-hidden="true">−</span>
        </button>
      </div>
    </div>
  )
}
