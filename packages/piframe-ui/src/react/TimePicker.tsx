import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import type { ControlSize } from './Forms.js'
import { Icon } from './Icon.js'
import { Popover } from './Overlays.js'

const TIME_RE = /^(\d{2}):(\d{2})$/
const HOURS = Array.from({ length: 24 }, (_, idx) => (idx < 10 ? `0${idx}` : String(idx)))
const MINUTES = Array.from({ length: 60 }, (_, idx) => (idx < 10 ? `0${idx}` : String(idx)))

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

function parseTimeValue(raw: string): { hour: string; minute: string } | null {
  const match = TIME_RE.exec(raw.trim())
  if (!match) return null
  const h = Number(match[1])
  const m = Number(match[2])
  if (h < 0 || h > 23 || m < 0 || m > 59) return null
  return { hour: match[1]!, minute: match[2]! }
}

function getCurrentTimeParts(): { hour: string; minute: string; formatted: string } {
  const now = new Date()
  const hour = pad2(now.getHours())
  const minute = pad2(now.getMinutes())
  return { hour, minute, formatted: `${hour}:${minute}` }
}

export interface TimePickerProps {
  /** 24-hour time string (`HH:mm`) or empty string when unset. */
  value: string
  onChange: (value: string) => void
  placeholder?: string
  controlSize?: ControlSize
  disabled?: boolean
  className?: string
  ariaLabel?: string
  'aria-label'?: string
}

export function TimePicker({
  value,
  onChange,
  placeholder = '--:--',
  controlSize = 'md',
  disabled = false,
  className = '',
  ariaLabel,
  'aria-label': ariaLabelAttr
}: TimePickerProps): JSX.Element {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const hoursColRef = useRef<HTMLDivElement>(null)
  const minutesColRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)

  const parsedValue = useMemo(() => parseTimeValue(value), [value])

  useEffect(() => {
    if (!open) return
    const target = parsedValue ?? getCurrentTimeParts()
    const scrollTo = (col: HTMLDivElement | null, selector: string): void => {
      const btn = col?.querySelector<HTMLElement>(selector)
      if (!btn || !col) return
      const nextTop = btn.offsetTop - col.clientHeight / 2 + btn.offsetHeight / 2
      col.scrollTop = Math.max(0, nextTop)
    }
    const frame = requestAnimationFrame(() => {
      scrollTo(hoursColRef.current, `[data-hour="${target.hour}"]`)
      scrollTo(minutesColRef.current, `[data-minute="${target.minute}"]`)
    })
    return () => cancelAnimationFrame(frame)
  }, [open, parsedValue])

  const resolvedAriaLabel = ariaLabelAttr ?? ariaLabel ?? 'Time'
  const triggerClasses = [
    'pf-time-trigger',
    controlSize !== 'md' ? `pf-time-trigger--${controlSize}` : '',
    open ? 'open' : '',
    !parsedValue ? 'is-empty' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  const selectHour = (hour: string): void => {
    const minute = parsedValue?.minute ?? '00'
    onChange(`${hour}:${minute}`)
  }

  const selectMinute = (minute: string): void => {
    const hour = parsedValue?.hour ?? getCurrentTimeParts().hour
    onChange(`${hour}:${minute}`)
  }

  const selectAndClose = (next: string): void => {
    onChange(next)
    setOpen(false)
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={resolvedAriaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={triggerClasses}
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev)
        }}
      >
        <span className="pf-time-trigger-text">
          {parsedValue ? `${parsedValue.hour}:${parsedValue.minute}` : placeholder}
        </span>
        <Icon name="clock" size={14} className="pf-time-trigger-icon" />
      </button>

      <Popover
        open={open}
        anchorRef={triggerRef}
        align="left"
        className="pf-time-popover"
        ariaLabel={resolvedAriaLabel}
        onClose={() => setOpen(false)}
      >
        <div className="pf-time-columns">
          <div className="pf-time-col-wrap">
            <div className="pf-time-col-label" aria-hidden="true">
              Hr
            </div>
            <div
              ref={hoursColRef}
              className="pf-time-col"
              role="listbox"
              aria-label="Hours"
            >
              {HOURS.map((hour) => {
                const isSelected = parsedValue?.hour === hour
                return (
                  <button
                    key={hour}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-hour={hour}
                    className={`pf-time-cell${isSelected ? ' is-selected' : ''}`}
                    onClick={() => selectHour(hour)}
                  >
                    {hour}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="pf-time-col-divider" aria-hidden="true" />

          <div className="pf-time-col-wrap">
            <div className="pf-time-col-label" aria-hidden="true">
              Min
            </div>
            <div
              ref={minutesColRef}
              className="pf-time-col"
              role="listbox"
              aria-label="Minutes"
            >
              {MINUTES.map((minute) => {
                const isSelected = parsedValue?.minute === minute
                return (
                  <button
                    key={minute}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-minute={minute}
                    className={`pf-time-cell${isSelected ? ' is-selected' : ''}`}
                    onClick={() => selectMinute(minute)}
                  >
                    {minute}
                  </button>
                )
              })}
            </div>
          </div>
        </div>

        <div className="pf-time-footer">
          <button
            type="button"
            className="pf-time-footer-btn"
            disabled={!parsedValue}
            onClick={() => selectAndClose('')}
          >
            Clear
          </button>
          <button
            type="button"
            className="pf-time-footer-btn"
            onClick={() => selectAndClose(getCurrentTimeParts().formatted)}
          >
            Now
          </button>
        </div>
      </Popover>
    </>
  )
}
