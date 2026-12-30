import { useEffect, useMemo, useState, type FormEvent, type JSX } from 'react'
import {
  Button,
  ConfirmDialog,
  Dialog,
  Field,
  Icon,
  IconButton,
  Input,
  Textarea
} from '@piframe/ui/react'
import type {
  CalendarOccurrence,
  CalendarRecord,
  CreateCalendarInput,
  UpdateCalendarInput
} from '../../shared/types'
import {
  CALENDAR_COLORS,
  WEEKDAY_INITIAL,
  formatMonthYear,
  getMonthGridDates,
  getTodayDateOnly,
  getWeekdayOrder,
  occurrenceOverlapsDate,
  parseYmdParts,
  shiftMonth
} from '../dateUtils'

export interface CalendarSidebarProps {
  anchorDate: string
  weekStartsOn: number
  calendars: CalendarRecord[]
  occurrences: CalendarOccurrence[]
  onSelectDate: (date: string) => void
  onToggleCalendar: (cal: CalendarRecord) => void
  onCreateCalendar: (input: CreateCalendarInput) => Promise<CalendarRecord>
  onUpdateCalendar: (id: string, patch: UpdateCalendarInput) => Promise<CalendarRecord>
  onDeleteCalendar: (id: string) => Promise<void>
  onError?: (err: unknown) => void
}

interface CalendarFormState {
  mode: 'create' | 'edit'
  id?: string
  name: string
  color: string
  description: string
  timezone: string
}

export function CalendarSidebar({
  anchorDate,
  weekStartsOn,
  calendars,
  occurrences,
  onSelectDate,
  onToggleCalendar,
  onCreateCalendar,
  onUpdateCalendar,
  onDeleteCalendar,
  onError
}: CalendarSidebarProps): JSX.Element {
  const [miniMonth, setMiniMonth] = useState(anchorDate)
  const [formState, setFormState] = useState<CalendarFormState | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<CalendarRecord | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const a = parseYmdParts(anchorDate)
    const m = parseYmdParts(miniMonth)
    if (a.year !== m.year || a.month !== m.month) {
      setMiniMonth(anchorDate)
    }
  }, [anchorDate])

  const today = getTodayDateOnly()
  const weekdayOrder = useMemo(() => getWeekdayOrder(weekStartsOn), [weekStartsOn])
  const miniGrid = useMemo(
    () => getMonthGridDates(miniMonth, weekStartsOn),
    [miniMonth, weekStartsOn]
  )
  const miniMonthParts = parseYmdParts(miniMonth)

  const datesWithEvents = useMemo(() => {
    const set = new Set<string>()
    for (const date of miniGrid) {
      if (occurrences.some((occ) => occurrenceOverlapsDate(occ, date))) {
        set.add(date)
      }
    }
    return set
  }, [miniGrid, occurrences])

  const openCreate = (): void => {
    setFormError(null)
    setFormState({
      mode: 'create',
      name: '',
      color: CALENDAR_COLORS[calendars.length % CALENDAR_COLORS.length],
      description: '',
      timezone: ''
    })
  }

  const openEdit = (cal: CalendarRecord): void => {
    setFormError(null)
    setFormState({
      mode: 'edit',
      id: cal.id,
      name: cal.name,
      color: cal.color,
      description: cal.description ?? '',
      timezone: cal.timezone ?? ''
    })
  }

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!formState) return
    const name = formState.name.trim()
    if (!name) {
      setFormError('Calendar name is required.')
      return
    }
    setSaving(true)
    setFormError(null)
    try {
      if (formState.mode === 'create') {
        await onCreateCalendar({
          name,
          color: formState.color,
          ...(formState.description.trim() ? { description: formState.description.trim() } : {}),
          ...(formState.timezone.trim() ? { timezone: formState.timezone.trim() } : {})
        })
      } else if (formState.id) {
        await onUpdateCalendar(formState.id, {
          name,
          color: formState.color,
          description: formState.description.trim() || null,
          timezone: formState.timezone.trim() || null
        })
      }
      setFormState(null)
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <aside className="cal-sidebar" aria-label="Calendar sidebar">
      <section className="cal-mini" aria-label="Mini calendar">
        <div className="cal-mini-head">
          <span className="cal-mini-title">{formatMonthYear(miniMonth)}</span>
          <div className="cal-nav-group">
            <IconButton
              icon="chevronLeft"
              size="sm"
              aria-label="Previous month"
              onClick={() => setMiniMonth((prev) => shiftMonth(prev, -1))}
            />
            <IconButton
              icon="chevronRight"
              size="sm"
              aria-label="Next month"
              onClick={() => setMiniMonth((prev) => shiftMonth(prev, 1))}
            />
          </div>
        </div>

        <div className="cal-mini-grid">
          {weekdayOrder.map((dow) => (
            <div key={dow} className="cal-mini-weekday">
              {WEEKDAY_INITIAL[dow]}
            </div>
          ))}
          {miniGrid.map((date) => {
            const parts = parseYmdParts(date)
            const isOutside =
              parts.year !== miniMonthParts.year || parts.month !== miniMonthParts.month
            const isToday = date === today
            const isSelected = date === anchorDate
            const hasEvents = datesWithEvents.has(date)
            return (
              <button
                key={date}
                type="button"
                className={[
                  'cal-mini-day',
                  isOutside ? 'is-outside' : '',
                  isToday ? 'is-today' : '',
                  isSelected ? 'is-selected' : ''
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-label={date}
                aria-current={isToday ? 'date' : undefined}
                onClick={() => onSelectDate(date)}
              >
                <span>{parts.day}</span>
                {hasEvents && <span className="cal-mini-dot" aria-hidden="true" />}
              </button>
            )
          })}
        </div>
      </section>

      <section className="cal-sidebar-section" aria-label="Calendars">
        <div className="cal-sidebar-head">
          <span className="cal-sidebar-label">Calendars</span>
          <IconButton
            icon="plus"
            size="sm"
            aria-label="Add calendar"
            tooltip="Add calendar"
            onClick={openCreate}
          />
        </div>

        <div className="cal-list">
          {calendars.length === 0 && (
            <div className="cal-empty-inline">No calendars yet.</div>
          )}
          {calendars.map((cal) => {
            const visible = cal.visible !== false
            return (
              <div key={cal.id} className="cal-list-row">
                <button
                  type="button"
                  className="cal-list-toggle"
                  aria-pressed={visible}
                  onClick={() => onToggleCalendar(cal)}
                >
                  <span
                    className={`cal-list-swatch${visible ? '' : ' is-hidden'}`}
                    style={{ backgroundColor: visible ? cal.color : 'transparent', borderColor: cal.color }}
                  >
                    {visible && <Icon name="check" size={10} />}
                  </span>
                  <span className="cal-list-name">{cal.name}</span>
                </button>
                {cal.remote && (
                  <span className="cal-list-sync-icon" title={`Linked to ${cal.remote.remoteCalendarName ?? cal.remote.remoteCalendarId}`}>
                    <Icon name="connect" size={12} />
                  </span>
                )}
                <div className="cal-list-actions">
                  <IconButton
                    icon="edit"
                    size="sm"
                    aria-label={`Edit calendar ${cal.name}`}
                    onClick={() => openEdit(cal)}
                  />
                  {!cal.isDefault && (
                    <IconButton
                      icon="trash"
                      size="sm"
                      variant="danger"
                      aria-label={`Delete calendar ${cal.name}`}
                      onClick={() => setConfirmDelete(cal)}
                    />
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {formState && (
        <Dialog
          className="cal-dialog"
          dismissible={!confirmDelete}
          ariaLabel={formState.mode === 'create' ? 'New calendar' : 'Edit calendar'}
          onClose={() => setFormState(null)}
        >
          <form className="cal-dialog-form" onSubmit={(e) => void handleSubmit(e)}>
            <h2 className="cal-dialog-title">
              {formState.mode === 'create' ? 'New Calendar' : 'Edit Calendar'}
            </h2>
            <Field label="Name" error={formError ?? undefined}>
              <Input
                value={formState.name}
                onChange={(e) => setFormState({ ...formState, name: e.target.value })}
                placeholder="Work, Personal, Travel…"
                autoFocus
              />
            </Field>
            <Field label="Color">
              <div className="cal-swatch-picker">
                {CALENDAR_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={`Color ${color}`}
                    aria-pressed={formState.color === color}
                    className={`cal-swatch-option${formState.color === color ? ' is-active' : ''}`}
                    style={{ backgroundColor: color }}
                    onClick={() => setFormState({ ...formState, color })}
                  />
                ))}
              </div>
            </Field>
            <Field label="Timezone (optional)">
              <Input
                value={formState.timezone}
                onChange={(e) => setFormState({ ...formState, timezone: e.target.value })}
                placeholder="e.g. America/New_York"
              />
            </Field>
            <Field label="Description (optional)">
              <Textarea
                rows={2}
                value={formState.description}
                onChange={(e) => setFormState({ ...formState, description: e.target.value })}
              />
            </Field>
            <div className="cal-dialog-footer">
              <span />
              <div className="cal-dialog-footer-group">
                <Button variant="secondary" onClick={() => setFormState(null)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={saving}>
                  {saving ? 'Saving…' : 'Save'}
                </Button>
              </div>
            </div>
          </form>
        </Dialog>
      )}

      {confirmDelete && (
        <ConfirmDialog
          request={{
            title: `Delete "${confirmDelete.name}"?`,
            detail: 'This removes the calendar and its local events from this vault.',
            confirmLabel: 'Delete',
            cancelLabel: 'Cancel',
            danger: true
          }}
          onResult={(confirmed) => {
            const target = confirmDelete
            setConfirmDelete(null)
            if (confirmed) {
              void onDeleteCalendar(target.id).catch((err: unknown) => {
                onError?.(err)
              })
            }
          }}
        />
      )}
    </aside>
  )
}
