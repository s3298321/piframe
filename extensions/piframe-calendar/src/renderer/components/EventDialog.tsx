import { useEffect, useMemo, useState, type FormEvent, type JSX } from 'react'
import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  DatePicker,
  Dialog,
  Field,
  Icon,
  IconButton,
  Input,
  Select,
  Switch,
  Textarea,
  TimePicker
} from '@piframe/ui/react'
import { addDaysDateOnly } from '../../shared/dates'
import type {
  CalendarAttendee,
  CalendarEvent,
  CalendarEventStatus,
  CalendarRecord,
  CreateEventInput,
  UpdateEventInput
} from '../../shared/types'
import {
  extractDateOnly,
  extractIsoOffsetSuffix,
  formatDateHeading,
  formatIsoForSave,
  formatTimeFromIso,
  isSafeHttpUrl,
  toDateTimeInputValue
} from '../dateUtils'

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true
})

function renderSafeMarkdown(source: string): string {
  if (!source.trim()) return ''
  return DOMPurify.sanitize(md.render(source))
}

const RRULE_PRESETS = [
  { value: '', label: 'Does not repeat' },
  { value: 'FREQ=DAILY', label: 'Daily' },
  { value: 'FREQ=WEEKLY', label: 'Weekly' },
  { value: 'FREQ=MONTHLY', label: 'Monthly' },
  { value: 'FREQ=YEARLY', label: 'Yearly' },
  { value: 'custom', label: 'Custom RRULE' }
] as const

interface EventDraft {
  title: string
  calendarId: string
  allDay: boolean
  startDate: string
  startTime: string
  endDate: string
  endTime: string
  startOffset: string
  endOffset: string
  timezone: string
  location: string
  status: CalendarEventStatus
  attendeesText: string
  rruleMode: string
  customRrule: string
  description: string
}

function splitDateTime(raw: string, fallbackTime: string): { date: string; time: string } {
  const normalized = toDateTimeInputValue(raw)
  const [d, t] = normalized.split('T')
  return {
    date: d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : extractDateOnly(raw),
    time: t && /^\d{2}:\d{2}/.test(t) ? t.slice(0, 5) : fallbackTime
  }
}

function eventToDraft(event: CalendarEvent): EventDraft {
  const rrule = event.recurrence?.rrule ?? ''
  const presetMatch = RRULE_PRESETS.some((p) => p.value === rrule && p.value !== 'custom')
  const startParts = event.allDay
    ? { date: extractDateOnly(event.start), time: '09:00' }
    : splitDateTime(event.start, '09:00')
  const endParts = event.allDay
    ? { date: extractDateOnly(event.end), time: '10:00' }
    : splitDateTime(event.end, '10:00')
  return {
    title: event.title,
    calendarId: event.calendarId,
    allDay: event.allDay,
    startDate: startParts.date,
    startTime: startParts.time,
    endDate: endParts.date,
    endTime: endParts.time,
    startOffset: event.allDay ? '' : extractIsoOffsetSuffix(event.start),
    endOffset: event.allDay ? '' : extractIsoOffsetSuffix(event.end),
    timezone: event.timezone ?? '',
    location: event.location ?? '',
    status: event.status ?? 'confirmed',
    attendeesText: (event.attendees ?? []).map((a) => a.email).join(', '),
    rruleMode: presetMatch ? rrule : rrule ? 'custom' : '',
    customRrule: rrule,
    description: event.description ?? ''
  }
}

function prefillToDraft(
  prefill: Partial<CreateEventInput>,
  calendars: CalendarRecord[],
  defaultTz: string
): EventDraft {
  const defaultCalId =
    prefill.calendarId ?? calendars.find((c) => c.isDefault)?.id ?? calendars[0]?.id ?? 'personal'
  const allDay = prefill.allDay === true
  const startRaw = prefill.start ?? new Date().toISOString().slice(0, 16)
  const endRaw =
    prefill.end ??
    (allDay ? addDaysDateOnly(extractDateOnly(startRaw), 1) : toDateTimeInputValue(startRaw))
  const startParts = allDay
    ? { date: extractDateOnly(startRaw), time: '09:00' }
    : splitDateTime(startRaw, '09:00')
  const endParts = allDay
    ? { date: extractDateOnly(endRaw), time: '10:00' }
    : splitDateTime(endRaw, '10:00')
  const rrule = prefill.recurrence?.rrule ?? ''
  const presetMatch = RRULE_PRESETS.some((p) => p.value === rrule && p.value !== 'custom')
  return {
    title: prefill.title ?? '',
    calendarId: defaultCalId,
    allDay,
    startDate: startParts.date,
    startTime: startParts.time,
    endDate: endParts.date,
    endTime: endParts.time,
    startOffset: allDay ? '' : extractIsoOffsetSuffix(startRaw),
    endOffset: allDay ? '' : extractIsoOffsetSuffix(endRaw),
    timezone: prefill.timezone ?? defaultTz,
    location: prefill.location ?? '',
    status: prefill.status ?? 'confirmed',
    attendeesText: (prefill.attendees ?? []).map((a) => a.email).join(', '),
    rruleMode: presetMatch ? rrule : rrule ? 'custom' : '',
    customRrule: rrule,
    description: prefill.description ?? ''
  }
}

function eventVersionKey(event: CalendarEvent | null): string {
  if (!event) return ''
  return JSON.stringify([
    event.updatedAt ?? '',
    event.title,
    event.calendarId,
    event.start,
    event.end,
    event.allDay,
    event.location ?? '',
    event.status ?? '',
    event.timezone ?? '',
    event.recurrence?.rrule ?? '',
    event.attendees ?? [],
    event.remote?.htmlLink ?? '',
    event.description ?? ''
  ])
}

export interface EventDialogProps {
  mode: 'create' | 'view'
  event: CalendarEvent | null
  prefill?: Partial<CreateEventInput>
  calendars: CalendarRecord[]
  defaultTimezone: string
  timeFormat: '12h' | '24h'
  deletedExternally?: boolean
  onSaveCreate: (input: CreateEventInput) => Promise<CalendarEvent>
  onSaveUpdate: (id: string, patch: UpdateEventInput) => Promise<CalendarEvent>
  onDelete: (id: string) => Promise<void>
  onOpenExternal: (url: string) => Promise<void>
  onClose: () => void
}

export function EventDialog({
  mode,
  event,
  prefill,
  calendars,
  defaultTimezone,
  timeFormat,
  deletedExternally = false,
  onSaveCreate,
  onSaveUpdate,
  onDelete,
  onOpenExternal,
  onClose
}: EventDialogProps): JSX.Element {
  const [editing, setEditing] = useState(mode === 'create')
  const [notesMode, setNotesMode] = useState<'edit' | 'preview'>('edit')
  const [draft, setDraft] = useState<EventDraft>(() =>
    mode === 'create'
      ? prefillToDraft(prefill ?? {}, calendars, defaultTimezone)
      : event
        ? eventToDraft(event)
        : prefillToDraft({}, calendars, defaultTimezone)
  )
  const [dirty, setDirty] = useState(false)
  const [externalConflict, setExternalConflict] = useState(false)
  const [lastSyncedVersion, setLastSyncedVersion] = useState(() => eventVersionKey(event))
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [saving, setSaving] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const currentVersion = eventVersionKey(event)

  // Live reactivity: refresh clean dialogs immediately; preserve unsaved edits when dirty.
  useEffect(() => {
    if (mode !== 'view' || !event) return
    if (currentVersion === lastSyncedVersion) return

    if (!editing || !dirty) {
      setDraft(eventToDraft(event))
      setLastSyncedVersion(currentVersion)
      setExternalConflict(false)
    } else {
      setExternalConflict(true)
    }
  }, [mode, event, currentVersion, lastSyncedVersion, editing, dirty])

  const notesHtml = useMemo(
    () => renderSafeMarkdown(editing ? draft.description : (event?.description ?? '')),
    [editing, draft.description, event?.description]
  )

  const currentCalendar = calendars.find(
    (c) => c.id === (editing ? draft.calendarId : (event?.calendarId ?? draft.calendarId))
  )

  const updateDraft = (patch: Partial<EventDraft>): void => {
    setDraft((prev) => ({ ...prev, ...patch }))
    setDirty(true)
  }

  const handleToggleAllDay = (nextAllDay: boolean): void => {
    setDraft((prev) => {
      if (nextAllDay) {
        const s = prev.startDate
        const e = prev.endDate <= s ? addDaysDateOnly(s, 1) : prev.endDate
        return { ...prev, allDay: true, startDate: s, endDate: e, startOffset: '', endOffset: '' }
      }
      return {
        ...prev,
        allDay: false,
        startTime: prev.startTime || '09:00',
        endDate: prev.startDate,
        endTime: prev.endTime || '10:00',
        startOffset: '',
        endOffset: ''
      }
    })
    setDirty(true)
  }

  const parseAttendees = (raw: string): CalendarAttendee[] => {
    const seen = new Set<string>()
    const list: CalendarAttendee[] = []
    for (const token of raw.split(',')) {
      const email = token.trim()
      if (!email || seen.has(email.toLowerCase())) continue
      seen.add(email.toLowerCase())
      list.push({ email })
    }
    return list
  }

  const handleSave = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (deletedExternally) return
    const title = draft.title.trim()
    if (!title) {
      setErrorMsg('Event title is required.')
      return
    }
    const rawStart = draft.allDay ? draft.startDate : `${draft.startDate}T${draft.startTime || '09:00'}`
    const rawEnd = draft.allDay ? draft.endDate : `${draft.endDate}T${draft.endTime || '10:00'}`
    const start = formatIsoForSave(rawStart, draft.allDay, draft.startOffset)
    const end = formatIsoForSave(rawEnd, draft.allDay, draft.endOffset)
    if (!start || !end) {
      setErrorMsg('Start and end times are required.')
      return
    }
    const rrule =
      draft.rruleMode === 'custom'
        ? draft.customRrule.trim()
        : draft.rruleMode
    const attendees = parseAttendees(draft.attendeesText)

    setSaving(true)
    setErrorMsg(null)
    try {
      if (mode === 'create' || !event) {
        await onSaveCreate({
          calendarId: draft.calendarId,
          title,
          start,
          end,
          allDay: draft.allDay,
          ...(draft.timezone.trim() ? { timezone: draft.timezone.trim() } : {}),
          ...(draft.location.trim() ? { location: draft.location.trim() } : {}),
          status: draft.status,
          ...(attendees.length > 0 ? { attendees } : {}),
          ...(rrule ? { recurrence: { rrule, ...(draft.timezone.trim() ? { timezone: draft.timezone.trim() } : {}) } } : {}),
          description: draft.description
        })
        onClose()
      } else {
        const patch: UpdateEventInput = {
          calendarId: draft.calendarId,
          title,
          start,
          end,
          allDay: draft.allDay,
          timezone: draft.timezone.trim() || null,
          location: draft.location.trim() || null,
          status: draft.status,
          attendees: attendees.length > 0 ? attendees : null,
          recurrence: rrule
            ? { rrule, ...(draft.timezone.trim() ? { timezone: draft.timezone.trim() } : {}) }
            : null,
          description: draft.description
        }
        const saved = await onSaveUpdate(event.id, patch)
        setDraft(eventToDraft(saved))
        setLastSyncedVersion(eventVersionKey(saved))
        setDirty(false)
        setExternalConflict(false)
        setEditing(false)
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleReloadLatest = (): void => {
    if (!event) return
    setDraft(eventToDraft(event))
    setLastSyncedVersion(currentVersion)
    setDirty(false)
    setExternalConflict(false)
    setErrorMsg(null)
  }

  const displayWhen = (target: CalendarEvent): string => {
    if (target.allDay) {
      const startDay = extractDateOnly(target.start)
      const endDay = extractDateOnly(target.end)
      const lastInclusive = endDay > startDay ? addDaysDateOnly(endDay, -1) : startDay
      return startDay === lastInclusive
        ? `${formatDateHeading(startDay)} · All day`
        : `${formatDateHeading(startDay)} – ${formatDateHeading(lastInclusive)} · All day`
    }
    const startDay = extractDateOnly(target.start)
    const endDay = extractDateOnly(target.end)
    if (startDay !== endDay) {
      return `${formatDateHeading(target.start)} ${formatTimeFromIso(target.start, timeFormat)} – ${formatDateHeading(target.end)} ${formatTimeFromIso(target.end, timeFormat)}`
    }
    return `${formatDateHeading(target.start)} · ${formatTimeFromIso(target.start, timeFormat)} – ${formatTimeFromIso(target.end, timeFormat)}`
  }

  return (
    <>
      <Dialog
        size="md"
        className="cal-dialog pf-sheet-controls"
        dismissible={!confirmDelete}
        ariaLabel={mode === 'create' ? 'New calendar event' : (event?.title ?? 'Calendar event')}
        onClose={onClose}
      >
        <div className="cal-dialog-head">
          <div className="cal-dialog-title-wrap">
            <h2 className="cal-dialog-title">
              {mode === 'create' ? 'New Event' : (event?.title ?? 'Event')}
            </h2>
            {event && !editing && (
              <div className="cal-dialog-badges">
                {currentCalendar && <Badge tone="neutral">{currentCalendar.name}</Badge>}
                {event.status === 'tentative' && <Badge tone="warn">Tentative</Badge>}
                {event.status === 'cancelled' && <Badge tone="err">Cancelled</Badge>}
                {event.recurrence?.rrule && <Badge tone="accent">Recurring</Badge>}
                {event.remote?.eventId && <Badge tone="ok">Synced</Badge>}
              </div>
            )}
          </div>
          <IconButton icon="close" size="sm" aria-label="Close dialog" onClick={onClose} />
        </div>

        {deletedExternally && (
          <Banner tone="err">This event was deleted outside this dialog.</Banner>
        )}

        {externalConflict && !deletedExternally && (
          <Banner
            tone="warn"
            actions={
              <Button variant="ghost" size="sm" onClick={handleReloadLatest}>
                Reload
              </Button>
            }
            onDismiss={() => setExternalConflict(false)}
          >
            This event was updated externally. Your unsaved edits are preserved.
          </Banner>
        )}

        {errorMsg && (
          <Banner tone="err" onDismiss={() => setErrorMsg(null)}>
            {errorMsg}
          </Banner>
        )}

        {!editing && event ? (
          <>
            <div className="cal-detail-grid">
              <div className="cal-detail-row">
                <Icon name="calendar" size={14} />
                <span>{displayWhen(event)}</span>
              </div>
              {event.timezone && (
                <div className="cal-detail-row">
                  <Icon name="info" size={14} />
                  <span>Timezone: {event.timezone}</span>
                </div>
              )}
              {event.location && (
                <div className="cal-detail-row">
                  <Icon name="globe" size={14} />
                  <span>{event.location}</span>
                </div>
              )}
              {event.recurrence?.rrule && (
                <div className="cal-detail-row">
                  <Icon name="refresh" size={14} />
                  <span>RRULE: {event.recurrence.rrule}</span>
                </div>
              )}
              {event.attendees && event.attendees.length > 0 && (
                <div className="cal-attendee-list">
                  {event.attendees.map((att) => (
                    <div key={att.email} className="cal-attendee-item">
                      <span>{att.name ? `${att.name} (${att.email})` : att.email}</span>
                      {att.responseStatus && <Badge tone="neutral">{att.responseStatus}</Badge>}
                    </div>
                  ))}
                </div>
              )}
              {isSafeHttpUrl(event.remote?.htmlLink) && (
                <div className="cal-detail-row">
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="externalLink"
                    onClick={() => {
                      void onOpenExternal(event.remote!.htmlLink!.trim())
                    }}
                  >
                    Open remote event
                  </Button>
                </div>
              )}
            </div>

            {notesHtml && (
              <div
                className="cal-notes-preview"
                dangerouslySetInnerHTML={{ __html: notesHtml }}
              />
            )}

            <div className="cal-dialog-footer">
              <div className="cal-dialog-footer-group">
                <Button
                  variant="ghost"
                  size="sm"
                  icon="trash"
                  className="cal-btn-danger-ghost"
                  disabled={deletedExternally}
                  onClick={() => setConfirmDelete(true)}
                >
                  Delete
                </Button>
              </div>
              <div className="cal-dialog-footer-group">
                <Button
                  variant="ghost"
                  size="sm"
                  icon="edit"
                  disabled={deletedExternally}
                  onClick={() => {
                    setDraft(eventToDraft(event))
                    setDirty(false)
                    setNotesMode('edit')
                    setEditing(true)
                  }}
                >
                  Edit
                </Button>
              </div>
            </div>
          </>
        ) : (
          <form className="cal-dialog-form" onSubmit={(e) => void handleSave(e)}>
            <Field label="Title">
              <Input
                value={draft.title}
                onChange={(e) => updateDraft({ title: e.target.value })}
                placeholder="Event title"
                autoFocus
              />
            </Field>

            <div className="cal-dialog-row">
              <Field label="Calendar">
                <Select
                  value={draft.calendarId}
                  onChange={(e) => updateDraft({ calendarId: e.target.value })}
                >
                  {calendars.map((cal) => (
                    <option key={cal.id} value={cal.id}>
                      {cal.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Status">
                <Select
                  value={draft.status}
                  onChange={(e) => updateDraft({ status: e.target.value as CalendarEventStatus })}
                >
                  <option value="confirmed">Confirmed</option>
                  <option value="tentative">Tentative</option>
                  <option value="cancelled">Cancelled</option>
                </Select>
              </Field>
            </div>

            <div className="cal-switch-row">
              <span className="cal-switch-label">All day</span>
              <Switch
                checked={draft.allDay}
                aria-label="All day event"
                onCheckedChange={handleToggleAllDay}
              />
            </div>

            {draft.allDay ? (
              <div className="cal-dialog-row">
                <Field label="Start">
                  <DatePicker
                    value={draft.startDate}
                    aria-label="Start date"
                    onChange={(nextDate) => updateDraft({ startDate: nextDate })}
                  />
                </Field>
                <Field label="End (exclusive)">
                  <DatePicker
                    value={draft.endDate}
                    aria-label="End date"
                    onChange={(nextDate) => updateDraft({ endDate: nextDate })}
                  />
                </Field>
              </div>
            ) : (
              <div className="cal-datetime-stack">
                <div className="cal-datetime-row">
                  <Field label="Start date">
                    <DatePicker
                      value={draft.startDate}
                      aria-label="Start date"
                      onChange={(nextDate) => updateDraft({ startDate: nextDate })}
                    />
                  </Field>
                  <Field label="Start time">
                    <TimePicker
                      value={draft.startTime}
                      aria-label="Start time"
                      onChange={(nextTime) => updateDraft({ startTime: nextTime })}
                    />
                  </Field>
                </div>
                <div className="cal-datetime-row">
                  <Field label="End date">
                    <DatePicker
                      value={draft.endDate}
                      aria-label="End date"
                      onChange={(nextDate) => updateDraft({ endDate: nextDate })}
                    />
                  </Field>
                  <Field label="End time">
                    <TimePicker
                      value={draft.endTime}
                      aria-label="End time"
                      onChange={(nextTime) => updateDraft({ endTime: nextTime })}
                    />
                  </Field>
                </div>
              </div>
            )}

            <div className="cal-dialog-row">
              <Field label="Location">
                <Input
                  value={draft.location}
                  onChange={(e) => updateDraft({ location: e.target.value })}
                  placeholder="Room or meeting URL"
                />
              </Field>
              <Field label="Timezone">
                <Input
                  value={draft.timezone}
                  onChange={(e) => updateDraft({ timezone: e.target.value })}
                  placeholder={defaultTimezone}
                />
              </Field>
            </div>

            <div className="cal-dialog-row">
              <Field label="Repeat">
                <Select
                  value={draft.rruleMode}
                  onChange={(e) => {
                    const next = e.target.value
                    updateDraft({
                      rruleMode: next,
                      ...(next !== 'custom' ? { customRrule: next } : {})
                    })
                  }}
                >
                  {RRULE_PRESETS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
              </Field>
              {draft.rruleMode === 'custom' && (
                <Field label="Custom RRULE">
                  <Input
                    value={draft.customRrule}
                    onChange={(e) => updateDraft({ customRrule: e.target.value })}
                    placeholder="FREQ=WEEKLY;BYDAY=MO,WE"
                  />
                </Field>
              )}
            </div>

            <Field label="Attendees (comma-separated emails)">
              <Input
                value={draft.attendeesText}
                onChange={(e) => updateDraft({ attendeesText: e.target.value })}
                placeholder="alice@example.com, bob@example.com"
              />
            </Field>

            <div className="cal-notes-header">
              <span className="pf-field-label">Notes</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setNotesMode((m) => (m === 'edit' ? 'preview' : 'edit'))}
              >
                {notesMode === 'edit' ? 'Preview' : 'Edit'}
              </Button>
            </div>
            {notesMode === 'edit' ? (
              <Textarea
                rows={4}
                value={draft.description}
                onChange={(e) => updateDraft({ description: e.target.value })}
                placeholder="Agenda, notes, links…"
              />
            ) : (
              <div
                className="cal-notes-preview"
                dangerouslySetInnerHTML={{
                  __html: notesHtml || '<em>Nothing to preview.</em>'
                }}
              />
            )}

            <div className="cal-dialog-footer">
              <span />
              <div className="cal-dialog-footer-group">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    if (mode === 'view' && event) {
                      setDraft(eventToDraft(event))
                      setDirty(false)
                      setExternalConflict(false)
                      setEditing(false)
                    } else {
                      onClose()
                    }
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  icon="check"
                  disabled={saving || deletedExternally}
                >
                  {saving ? 'Saving…' : mode === 'create' ? 'Create' : 'Save'}
                </Button>
              </div>
            </div>
          </form>
        )}
      </Dialog>

      {confirmDelete && event && (
        <ConfirmDialog
          request={{
            title: `Delete "${event.title}"?`,
            detail: 'This deletes the event file from your project and queues remote deletion if synced.',
            confirmLabel: 'Delete',
            cancelLabel: 'Cancel',
            danger: true
          }}
          onResult={(confirmed) => {
            setConfirmDelete(false)
            if (confirmed) {
              void onDelete(event.id)
                .then(() => onClose())
                .catch((err: unknown) => {
                  setErrorMsg(err instanceof Error ? err.message : String(err))
                })
            }
          }}
        />
      )}
    </>
  )
}
