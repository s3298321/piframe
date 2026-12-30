import { useEffect, useMemo, useState, type FormEvent, type JSX } from 'react'
import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  Dialog,
  Field,
  Icon,
  IconButton,
  Input,
  Select,
  Switch,
  Textarea
} from '@piframe/ui/react'
import { addDaysDateOnly } from '../../shared/dates'
import type {
  CalendarAttendee,
  CalendarEvent,
  CalendarEventStatus,
  CalendarRecord,
  ChatQuote,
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
  start: string
  end: string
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

function eventToDraft(event: CalendarEvent): EventDraft {
  const rrule = event.recurrence?.rrule ?? ''
  const presetMatch = RRULE_PRESETS.some((p) => p.value === rrule && p.value !== 'custom')
  return {
    title: event.title,
    calendarId: event.calendarId,
    allDay: event.allDay,
    start: event.allDay ? extractDateOnly(event.start) : toDateTimeInputValue(event.start),
    end: event.allDay ? extractDateOnly(event.end) : toDateTimeInputValue(event.end),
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
  const rrule = prefill.recurrence?.rrule ?? ''
  const presetMatch = RRULE_PRESETS.some((p) => p.value === rrule && p.value !== 'custom')
  return {
    title: prefill.title ?? '',
    calendarId: defaultCalId,
    allDay,
    start: allDay ? extractDateOnly(startRaw) : toDateTimeInputValue(startRaw),
    end: allDay ? extractDateOnly(endRaw) : toDateTimeInputValue(endRaw),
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
  onAskPi: (quote: ChatQuote) => void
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
  onAskPi,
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
        const s = extractDateOnly(prev.start)
        const rawEnd = extractDateOnly(prev.end)
        const e = rawEnd <= s ? addDaysDateOnly(s, 1) : rawEnd
        return { ...prev, allDay: true, start: s, end: e, startOffset: '', endOffset: '' }
      }
      const s = `${extractDateOnly(prev.start)}T09:00`
      const e = `${extractDateOnly(prev.start)}T10:00`
      return { ...prev, allDay: false, start: s, end: e, startOffset: '', endOffset: '' }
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
    const title = draft.title.trim()
    if (!title) {
      setErrorMsg('Event title is required.')
      return
    }
    const start = formatIsoForSave(draft.start, draft.allDay, draft.startOffset)
    const end = formatIsoForSave(draft.end, draft.allDay, draft.endOffset)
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

  const handleAskPi = (): void => {
    if (!event) return
    const timeSummary = event.allDay
      ? `${extractDateOnly(event.start)} (All day)`
      : `${formatDateHeading(event.start)} ${formatTimeFromIso(event.start, timeFormat)} – ${formatTimeFromIso(event.end, timeFormat)}`
    const lines = [
      `Event: ${event.title}`,
      `When: ${timeSummary}`,
      currentCalendar ? `Calendar: ${currentCalendar.name}` : null,
      event.location ? `Location: ${event.location}` : null,
      event.description ? `\n${event.description}` : null
    ].filter(Boolean)
    onAskPi({
      text: lines.join('\n'),
      source: 'extension',
      meta: {
        label: `Calendar Event: ${event.title}`,
        context: [
          `eventId: ${event.id}`,
          `calendarId: ${event.calendarId}`,
          `title: ${event.title}`,
          `start: ${event.start}`,
          `end: ${event.end}`,
          `allDay: ${event.allDay}`,
          event.location ? `location: ${event.location}` : null,
          event.recurrence?.rrule ? `rrule: ${event.recurrence.rrule}` : null,
          'Tools: use calendar_get_event, calendar_update_event, calendar_delete_event, or calendar_navigate with this eventId.'
        ]
          .filter(Boolean)
          .join('\n')
      }
    })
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
    return `${formatDateHeading(target.start)} · ${formatTimeFromIso(target.start, timeFormat)} – ${formatTimeFromIso(target.end, timeFormat)}`
  }

  return (
    <>
      <Dialog
        size="md"
        className="cal-dialog"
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
                {currentCalendar && (
                  <Badge tone="neutral">{currentCalendar.name}</Badge>
                )}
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
          <Banner tone="err">
            This event was deleted outside this dialog.
          </Banner>
        )}

        {externalConflict && !deletedExternally && (
          <Banner
            tone="warn"
            actions={
              <Button variant="secondary" size="sm" onClick={handleReloadLatest}>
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
                      void onOpenExternal(event.remote!.htmlLink!)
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
                  variant="secondary"
                  size="sm"
                  icon="sparkles"
                  onClick={handleAskPi}
                >
                  Ask Pi
                </Button>
                <Button
                  variant="danger-subtle"
                  size="sm"
                  icon="trash"
                  disabled={deletedExternally}
                  onClick={() => setConfirmDelete(true)}
                >
                  Delete
                </Button>
              </div>
              <div className="cal-dialog-footer-group">
                <Button
                  variant="primary"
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

            <div className="cal-detail-row">
              <Switch
                checked={draft.allDay}
                aria-label="All day event"
                onCheckedChange={handleToggleAllDay}
              />
              <span>All day</span>
            </div>

            <div className="cal-dialog-row">
              <Field label="Start">
                <Input
                  type={draft.allDay ? 'date' : 'datetime-local'}
                  value={draft.start}
                  onChange={(e) => updateDraft({ start: e.target.value })}
                />
              </Field>
              <Field label={draft.allDay ? 'End (exclusive)' : 'End'}>
                <Input
                  type={draft.allDay ? 'date' : 'datetime-local'}
                  value={draft.end}
                  onChange={(e) => updateDraft({ end: e.target.value })}
                />
              </Field>
            </div>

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
              <span className="pf-field-label">Notes (Markdown)</span>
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
              <div className="cal-dialog-footer-group">
                {mode === 'view' && event && (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon="sparkles"
                    onClick={handleAskPi}
                  >
                    Ask Pi
                  </Button>
                )}
              </div>
              <div className="cal-dialog-footer-group">
                <Button
                  variant="secondary"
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
                  {saving ? 'Saving…' : mode === 'create' ? 'Create Event' : 'Save'}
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
            detail: 'This deletes the event file from your vault and queues remote deletion if synced.',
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
