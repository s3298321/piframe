import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { IconButton } from './Button.js'
import type { ControlSize } from './Forms.js'
import { Icon } from './Icon.js'
import { Popover } from './Overlays.js'

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const
const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
] as const
const MONTH_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
] as const

interface CalendarDay {
  year: number
  month: number
  day: number
  iso: string
  inCurrentMonth: boolean
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

function formatIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${pad2(month + 1)}-${pad2(day)}`
}

function parseIsoDate(raw: string): { year: number; month: number; day: number } | null {
  const match = ISO_DATE_RE.exec(raw.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  if (month < 0 || month > 11 || day < 1 || day > 31) return null
  const check = new Date(year, month, day)
  if (check.getFullYear() !== year || check.getMonth() !== month || check.getDate() !== day) {
    return null
  }
  return { year, month, day }
}

function getTodayParts(): { year: number; month: number; day: number; iso: string } {
  const now = new Date()
  const year = now.getFullYear()
  const month = now.getMonth()
  const day = now.getDate()
  return { year, month, day, iso: formatIsoDate(year, month, day) }
}

function formatDisplayDate(raw: string): string {
  const parsed = parseIsoDate(raw)
  if (!parsed) return raw
  try {
    return new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    }).format(new Date(parsed.year, parsed.month, parsed.day))
  } catch {
    return raw
  }
}

function buildCalendarGrid(year: number, month: number): CalendarDay[] {
  const firstOfMonth = new Date(year, month, 1)
  // Monday = 0 ... Sunday = 6
  const startOffset = (firstOfMonth.getDay() + 6) % 7
  const cells: CalendarDay[] = []
  for (let i = 0; i < 42; i += 1) {
    const date = new Date(year, month, 1 - startOffset + i)
    const y = date.getFullYear()
    const m = date.getMonth()
    const d = date.getDate()
    cells.push({
      year: y,
      month: m,
      day: d,
      iso: formatIsoDate(y, m, d),
      inCurrentMonth: y === year && m === month
    })
  }
  return cells
}

export interface DatePickerProps {
  /** ISO date string (`YYYY-MM-DD`) or empty string when unset. */
  value: string
  onChange: (value: string) => void
  placeholder?: string
  controlSize?: ControlSize
  disabled?: boolean
  className?: string
  ariaLabel?: string
  'aria-label'?: string
}

export function DatePicker({
  value,
  onChange,
  placeholder = 'Select date…',
  controlSize = 'md',
  disabled = false,
  className = '',
  ariaLabel,
  'aria-label': ariaLabelAttr
}: DatePickerProps): JSX.Element {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [pickingMonth, setPickingMonth] = useState(false)

  const parsedValue = useMemo(() => parseIsoDate(value), [value])
  const today = useMemo(() => getTodayParts(), [open])

  const [viewYear, setViewYear] = useState(() => parsedValue?.year ?? today.year)
  const [viewMonth, setViewMonth] = useState(() => parsedValue?.month ?? today.month)

  useEffect(() => {
    if (!open) return
    const target = parsedValue ?? getTodayParts()
    setViewYear(target.year)
    setViewMonth(target.month)
    setPickingMonth(false)
  }, [open, parsedValue])

  const days = useMemo(() => buildCalendarGrid(viewYear, viewMonth), [viewYear, viewMonth])

  const stepMonth = (delta: number): void => {
    const next = new Date(viewYear, viewMonth + delta, 1)
    setViewYear(next.getFullYear())
    setViewMonth(next.getMonth())
  }

  const selectIso = (iso: string): void => {
    onChange(iso)
    setOpen(false)
  }

  const resolvedAriaLabel = ariaLabelAttr ?? ariaLabel ?? 'Date'
  const triggerClasses = [
    'pf-date-trigger',
    controlSize !== 'md' ? `pf-date-trigger--${controlSize}` : '',
    open ? 'open' : '',
    !parsedValue ? 'is-empty' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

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
        <span className="pf-date-trigger-text">
          {parsedValue ? formatDisplayDate(value) : placeholder}
        </span>
        <Icon name="calendar" size={14} className="pf-date-trigger-icon" />
      </button>

      <Popover
        open={open}
        anchorRef={triggerRef}
        align="left"
        className="pf-date-popover"
        ariaLabel={resolvedAriaLabel}
        onClose={() => setOpen(false)}
      >
        <div className="pf-date-head">
          <button
            type="button"
            className="pf-date-month-btn"
            aria-expanded={pickingMonth}
            onClick={() => setPickingMonth((prev) => !prev)}
          >
            <span>{pickingMonth ? String(viewYear) : `${MONTH_LONG[viewMonth]} ${viewYear}`}</span>
            <Icon name={pickingMonth ? 'chevronUp' : 'chevronDown'} size={13} />
          </button>

          <div className="pf-date-nav">
            <IconButton
              icon="chevronLeft"
              size="sm"
              aria-label={pickingMonth ? 'Previous year' : 'Previous month'}
              onClick={() => {
                if (pickingMonth) {
                  setViewYear((y) => y - 1)
                } else {
                  stepMonth(-1)
                }
              }}
            />
            <IconButton
              icon="chevronRight"
              size="sm"
              aria-label={pickingMonth ? 'Next year' : 'Next month'}
              onClick={() => {
                if (pickingMonth) {
                  setViewYear((y) => y + 1)
                } else {
                  stepMonth(1)
                }
              }}
            />
          </div>
        </div>

        {pickingMonth ? (
          <div className="pf-date-months" role="grid" aria-label="Select month">
            {MONTH_SHORT.map((label, idx) => {
              const active = idx === viewMonth
              return (
                <button
                  key={label}
                  type="button"
                  className={`pf-date-month${active ? ' is-selected' : ''}`}
                  onClick={() => {
                    setViewMonth(idx)
                    setPickingMonth(false)
                  }}
                >
                  {label}
                </button>
              )
            })}
          </div>
        ) : (
          <>
            <div className="pf-date-weekdays" aria-hidden="true">
              {WEEKDAYS.map((day, idx) => (
                <span key={`${day}-${idx}`} className="pf-date-weekday">
                  {day}
                </span>
              ))}
            </div>

            <div className="pf-date-grid" role="grid" aria-label={`${MONTH_LONG[viewMonth]} ${viewYear}`}>
              {days.map((cell) => {
                const isSelected = parsedValue !== null && cell.iso === value.trim()
                const isToday = cell.iso === today.iso
                const cellClass = [
                  'pf-date-day',
                  !cell.inCurrentMonth ? 'is-outside' : '',
                  isToday ? 'is-today' : '',
                  isSelected ? 'is-selected' : ''
                ]
                  .filter(Boolean)
                  .join(' ')
                return (
                  <button
                    key={cell.iso}
                    type="button"
                    className={cellClass}
                    aria-label={cell.iso}
                    aria-pressed={isSelected}
                    onClick={() => selectIso(cell.iso)}
                  >
                    {cell.day}
                  </button>
                )
              })}
            </div>
          </>
        )}

        <div className="pf-date-footer">
          <button
            type="button"
            className="pf-date-footer-btn"
            disabled={!parsedValue}
            onClick={() => selectIso('')}
          >
            Clear
          </button>
          <button
            type="button"
            className="pf-date-footer-btn"
            onClick={() => selectIso(today.iso)}
          >
            Today
          </button>
        </div>
      </Popover>
    </>
  )
}
