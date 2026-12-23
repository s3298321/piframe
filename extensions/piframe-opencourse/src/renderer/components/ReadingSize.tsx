import { useEffect, useRef, useState, type JSX, type KeyboardEvent } from 'react'
import {
  MAX_READING_SCALE,
  MIN_READING_SCALE,
  parseReadingScalePercent,
  stepReadingScale
} from '../../core/reading-scale'

export default function ReadingSize({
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
    const next = parseReadingScalePercent(typed.current)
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
          disabled={scale >= MAX_READING_SCALE}
          onClick={() => onChange(stepReadingScale(scale, 'up'))}
        >
          A<span aria-hidden="true">+</span>
        </button>
        {editing === null ? (
          <button
            type="button"
            className="reading-size-value"
            title="Type a text size"
            aria-label={`Text size ${Math.round(scale * 100)}%. Press to type a size`}
            onClick={() => edit(String(Math.round(scale * 100)))}
          >
            {Math.round(scale * 100)}%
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
          disabled={scale <= MIN_READING_SCALE}
          onClick={() => onChange(stepReadingScale(scale, 'down'))}
        >
          A<span aria-hidden="true">−</span>
        </button>
      </div>
    </div>
  )
}
