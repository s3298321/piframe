/**
 * Standard Pi extension entry for `piframe-calendar`.
 *
 * Bundles `CalendarStore`, YAML frontmatter codec, RRULE expander, and
 * `@piframe/navigation` into a single zero-runtime-dependency ESM file
 * (`dist/piframe/pi-extension.mjs`) so it runs identically inside:
 * - `piframe` desktop app (live context, UI refresh, and outbox sync via `globalThis.__PIFRAME_CALENDAR__`)
 * - vanilla `pi` CLI / TUI (reads/writes `<cwd>/.pi/piframe-extension-data/piframe-calendar/`)
 */

import {
  createWorkspaceNavigationTool,
  type NavigationToolContext,
  type NavigationToolDefinition,
  type NavigationToolResult
} from '@piframe/navigation'
import { isValidDateOnly, isValidIsoDateTime } from './src/shared/dates'
import type {
  CalendarGlobalBridge,
  CalendarMutationEvent,
  CalendarNavigationPayload,
  CalendarViewMode,
  CreateCalendarInput,
  CreateEventInput,
  UpdateEventInput
} from './src/shared/types'
import {
  CalendarNotFoundError,
  CalendarPathError,
  CalendarStore,
  CalendarValidationError
} from './src/main/store'

export type PiToolContext = NavigationToolContext
export type PiToolResult<TDetails = unknown> = NavigationToolResult<TDetails>
export type PiToolDefinition<TParams = any, TDetails = unknown> = NavigationToolDefinition<
  TParams,
  TDetails
>

export interface PiExtensionAPI {
  registerTool: (tool: PiToolDefinition) => void
}

const VALID_VIEWS = new Set<CalendarViewMode>(['month', 'week', 'day', 'agenda'])
const VALID_ACTIONS = new Set<NonNullable<CalendarNavigationPayload['action']>>([
  'open_event',
  'create_event',
  'set_view',
  'go_to_date'
])

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
} as const

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false
} as const

const DESTRUCTIVE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false
} as const

const ATTENDEE_SCHEMA = {
  type: 'object',
  properties: {
    email: { type: 'string', description: 'Attendee email address.' },
    name: { type: 'string', description: 'Optional display name.' },
    responseStatus: {
      type: 'string',
      enum: ['needsAction', 'declined', 'tentative', 'accepted']
    },
    organizer: { type: 'boolean' },
    self: { type: 'boolean' },
    optional: { type: 'boolean' }
  },
  required: ['email'],
  additionalProperties: false
}

const RECURRENCE_SCHEMA = {
  type: 'object',
  properties: {
    rrule: {
      type: 'string',
      description: 'RFC 5545 recurrence rule without leading "RRULE:", e.g. "FREQ=WEEKLY;BYDAY=MO,WE".'
    },
    exdates: {
      type: 'array',
      items: { type: 'string' },
      description: 'Excluded occurrence dates/timestamps.'
    },
    rdates: {
      type: 'array',
      items: { type: 'string' },
      description: 'Additional occurrence dates/timestamps.'
    },
    timezone: { type: 'string', description: 'Optional IANA timezone for recurrence expansion.' }
  },
  required: ['rrule'],
  additionalProperties: false
}

function getCalendarBridge(): CalendarGlobalBridge | undefined {
  return (globalThis as { __PIFRAME_CALENDAR__?: CalendarGlobalBridge }).__PIFRAME_CALENDAR__
}

function resolveProjectPath(ctx?: PiToolContext): string {
  const bridge = getCalendarBridge()
  if (typeof bridge?.projectPath === 'string' && bridge.projectPath.trim().length > 0) {
    return bridge.projectPath
  }
  if (typeof ctx?.cwd === 'string' && ctx.cwd.trim().length > 0) {
    return ctx.cwd
  }
  return process.cwd()
}

function createStore(ctx?: PiToolContext): CalendarStore {
  return new CalendarStore(resolveProjectPath(ctx))
}

function notifyChanged(): void {
  const bridge = getCalendarBridge()
  if (typeof bridge?.notifyChanged === 'function') {
    try {
      bridge.notifyChanged()
    } catch {
      // Host notification error must not fail an already-persisted write.
    }
  }
}

function notifyMutation(mutation: CalendarMutationEvent): void {
  const bridge = getCalendarBridge()
  if (typeof bridge?.notifyMutation === 'function') {
    try {
      bridge.notifyMutation(mutation)
    } catch {
      // Host notification error must not fail an already-persisted write.
    }
    return
  }
  notifyChanged()
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new CalendarValidationError('Tool parameters must be an object')
  }
  return value as Record<string, unknown>
}

function optionalString(rec: Record<string, unknown>, field: string): string | undefined {
  const value = rec[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new CalendarValidationError(`Field "${field}" must be a string`)
  }
  return value
}

function requireString(rec: Record<string, unknown>, field: string): string {
  const value = rec[field]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new CalendarValidationError(`Field "${field}" must be a non-empty string`)
  }
  return value
}

function jsonResult<TDetails>(details: TDetails): PiToolResult<TDetails> {
  return {
    content: [{ type: 'text', text: JSON.stringify(details, null, 2) }],
    details
  }
}

function errorResult(err: unknown): PiToolResult<Record<string, unknown>> {
  if (
    err instanceof CalendarValidationError ||
    err instanceof CalendarNotFoundError ||
    err instanceof CalendarPathError
  ) {
    const details: Record<string, unknown> = {
      error: err.message,
      code: err.code
    }
    return {
      content: [{ type: 'text', text: err.message }],
      details,
      isError: true
    }
  }
  const message = err instanceof Error ? err.message : String(err)
  return {
    content: [{ type: 'text', text: message }],
    details: { error: message },
    isError: true
  }
}

function wrapTool<TParams = Record<string, unknown>, TDetails = unknown>(config: {
  name: string
  label: string
  description: string
  promptSnippet: string
  parameters: Record<string, unknown>
  annotations: NonNullable<PiToolDefinition['annotations']>
  handler: (params: TParams, ctx: PiToolContext) => TDetails | Promise<TDetails>
}): PiToolDefinition<TParams, TDetails> {
  return {
    name: config.name,
    label: config.label,
    description: config.description,
    promptSnippet: config.promptSnippet,
    parameters: config.parameters,
    annotations: { ...config.annotations },
    executionMode: 'sequential',
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        return jsonResult(await config.handler(params, ctx))
      } catch (err) {
        return errorResult(err) as unknown as PiToolResult<TDetails>
      }
    }
  }
}

function createNavigateTool(): PiToolDefinition {
  return createWorkspaceNavigationTool<
    Record<string, unknown>,
    'navigate',
    CalendarNavigationPayload,
    CalendarNavigationPayload
  >({
    name: 'calendar_navigate',
    label: 'Navigate Calendar Workspace',
    description:
      'Open the Calendar workspace in piframe and switch views (month, week, day, agenda), jump to a date, open an event dialog, or prefill a new event dialog.',
    promptSnippet: 'Open the Calendar workspace to a specific view, date, or event',
    parameters: {
      type: 'object',
      properties: {
        view: {
          type: 'string',
          enum: ['month', 'week', 'day', 'agenda'],
          description: 'Target Calendar view.'
        },
        date: {
          type: 'string',
          description: 'Target date ("YYYY-MM-DD" or ISO 8601 date-time).'
        },
        eventId: {
          type: 'string',
          description: 'Event ID ("evt_...") to open.'
        },
        calendarId: {
          type: 'string',
          description: 'Calendar ID to focus or filter.'
        },
        action: {
          type: 'string',
          enum: ['open_event', 'create_event', 'set_view', 'go_to_date'],
          description: 'Explicit navigation action.'
        },
        prefill: {
          type: 'object',
          description: 'Optional event fields to prefill when action is "create_event".'
        }
      },
      additionalProperties: false
    },
    extensionId: 'piframe-calendar',
    workspaceId: 'calendar',
    extensionLabel: 'Calendar',
    prepare(params, ctx) {
      try {
        const rec = asRecord(params ?? {})
        let view: CalendarViewMode | undefined
        if (rec.view !== undefined) {
          if (typeof rec.view !== 'string' || !VALID_VIEWS.has(rec.view as CalendarViewMode)) {
            const error = 'Invalid "view" parameter: expected "month", "week", "day", or "agenda".'
            return { error, details: { error, code: 'ECALENDAR_VALIDATION' } }
          }
          view = rec.view as CalendarViewMode
        }

        let date: string | undefined
        if (rec.date !== undefined) {
          if (
            typeof rec.date !== 'string' ||
            (!isValidDateOnly(rec.date) && !isValidIsoDateTime(rec.date))
          ) {
            const error =
              'Invalid "date" parameter: expected a valid YYYY-MM-DD date or ISO 8601 date-time.'
            return { error, details: { error, code: 'ECALENDAR_VALIDATION' } }
          }
          date = rec.date
        }

        const store = createStore(ctx)

        let eventId: string | undefined
        if (rec.eventId !== undefined) {
          if (typeof rec.eventId !== 'string' || rec.eventId.trim().length === 0) {
            const error = 'Invalid "eventId" parameter: expected a non-empty string.'
            return { error, details: { error, code: 'ECALENDAR_VALIDATION' } }
          }
          const trimmed = rec.eventId.trim()
          const found = store.getEvent(trimmed)
          if (!found) {
            const error = `Event not found: "${trimmed}"`
            return { error, details: { error, code: 'ECALENDAR_NOT_FOUND' } }
          }
          eventId = found.id
        }

        let calendarId: string | undefined
        if (rec.calendarId !== undefined) {
          if (typeof rec.calendarId !== 'string' || rec.calendarId.trim().length === 0) {
            const error = 'Invalid "calendarId" parameter: expected a non-empty string.'
            return { error, details: { error, code: 'ECALENDAR_VALIDATION' } }
          }
          const trimmed = rec.calendarId.trim()
          if (!store.listCalendars().some((c) => c.id === trimmed)) {
            const error = `Calendar not found: "${trimmed}"`
            return { error, details: { error, code: 'ECALENDAR_NOT_FOUND' } }
          }
          calendarId = trimmed
        }

        let action: CalendarNavigationPayload['action']
        if (rec.action !== undefined) {
          if (
            typeof rec.action !== 'string' ||
            !VALID_ACTIONS.has(rec.action as NonNullable<CalendarNavigationPayload['action']>)
          ) {
            const error =
              'Invalid "action" parameter: expected "open_event", "create_event", "set_view", or "go_to_date".'
            return { error, details: { error, code: 'ECALENDAR_VALIDATION' } }
          }
          action = rec.action as CalendarNavigationPayload['action']
        }

        const prefill =
          rec.prefill !== undefined &&
          rec.prefill !== null &&
          typeof rec.prefill === 'object' &&
          !Array.isArray(rec.prefill)
            ? (rec.prefill as Partial<CreateEventInput>)
            : undefined

        if (!action) {
          if (eventId) action = 'open_event'
          else if (prefill) action = 'create_event'
          else if (view) action = 'set_view'
          else if (date) action = 'go_to_date'
        }

        const payload: CalendarNavigationPayload = {
          ...(view !== undefined ? { view } : {}),
          ...(date !== undefined ? { date } : {}),
          ...(eventId !== undefined ? { eventId } : {}),
          ...(calendarId !== undefined ? { calendarId } : {}),
          ...(action !== undefined ? { action } : {}),
          ...(prefill !== undefined ? { prefill } : {})
        }

        return {
          action: 'navigate',
          payload,
          summary: `Navigated Calendar workspace${view ? ` to ${view}` : ''}${date ? ` (${date})` : ''}${eventId ? ` (event ${eventId})` : ''}.`,
          details: payload
        }
      } catch (err) {
        const res = errorResult(err)
        return {
          error: res.content[0].text,
          details: res.details
        }
      }
    }
  })
}

export function createCalendarTools(): PiToolDefinition[] {
  return [
    wrapTool({
      name: 'calendar_list_calendars',
      label: 'List Calendars',
      description:
        'List all local and remote-linked calendars with colors, visibility, default flag, timezone, and remote sync metadata.',
      promptSnippet: 'List available calendars and their IDs/sync status',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(_params, ctx) {
        const calendars = createStore(ctx).listCalendars()
        return { count: calendars.length, calendars }
      }
    }),

    wrapTool({
      name: 'calendar_create_calendar',
      label: 'Create Calendar',
      description: 'Create a new local calendar in the project.',
      promptSnippet: 'Create a new local calendar',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Optional stable calendar ID.' },
          name: { type: 'string', description: 'Display name of the calendar.' },
          color: { type: 'string', description: 'Optional hex color (e.g. "#10b981").' },
          description: { type: 'string', description: 'Optional calendar description.' },
          timezone: { type: 'string', description: 'Optional IANA timezone.' },
          visible: { type: 'boolean', description: 'Whether the calendar starts visible.' },
          isDefault: { type: 'boolean', description: 'Set as the default calendar.' }
        },
        required: ['name'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const created = createStore(ctx).createCalendar(rec as unknown as CreateCalendarInput)
        notifyChanged()
        return created
      }
    }),

    wrapTool({
      name: 'calendar_list_events',
      label: 'List Calendar Events',
      description:
        'Query events overlapping a [start, end) range (YYYY-MM-DD or ISO 8601), expanding recurring events by default (capped at 500 occurrences per series).',
      promptSnippet: 'Check scheduled events in a date range before booking or answering schedule questions',
      parameters: {
        type: 'object',
        properties: {
          start: { type: 'string', description: 'Inclusive lower bound (YYYY-MM-DD or ISO 8601).' },
          end: { type: 'string', description: 'Exclusive upper bound (YYYY-MM-DD or ISO 8601).' },
          calendarId: { type: 'string', description: 'Optional calendar ID filter.' },
          query: {
            type: 'string',
            description: 'Optional case-insensitive substring filter across title, description, location, and attendees.'
          },
          expandRecurrence: {
            type: 'boolean',
            description: 'Expand RRULE series into concrete occurrences (default true).'
          }
        },
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const start = optionalString(rec, 'start')
        const end = optionalString(rec, 'end')
        const calendarId = optionalString(rec, 'calendarId')
        const query = optionalString(rec, 'query')
        const expandRecurrence =
          typeof rec.expandRecurrence === 'boolean' ? rec.expandRecurrence : true

        const occurrences = createStore(ctx).listEvents({
          ...(start !== undefined ? { start } : {}),
          ...(end !== undefined ? { end } : {}),
          ...(calendarId !== undefined ? { calendarId } : {}),
          ...(query !== undefined ? { query } : {}),
          expandRecurrence
        })
        return { count: occurrences.length, occurrences }
      }
    }),

    wrapTool({
      name: 'calendar_get_event',
      label: 'Get Calendar Event',
      description:
        'Read full details for a single calendar event by ID including Markdown notes, attendees, recurrence, and remote sync metadata.',
      promptSnippet: 'Read full details for a calendar event by ID',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Event ID ("evt_...").' }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const id = requireString(rec, 'id')
        const event = createStore(ctx).getEvent(id)
        if (!event) {
          throw new CalendarNotFoundError(`Event "${id}" not found`)
        }
        return event
      }
    }),

    wrapTool({
      name: 'calendar_create_event',
      label: 'Create Calendar Event',
      description:
        'Create a local calendar event (Markdown file with YAML frontmatter). For all-day events, pass YYYY-MM-DD with exclusive end date. Automatically notifies piframe and queues remote push when the calendar is linked.',
      promptSnippet: 'Create a new calendar event locally (and sync automatically if linked)',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Optional stable event ID.' },
          calendarId: {
            type: 'string',
            description: 'Target calendar ID (defaults to the project default calendar).'
          },
          title: { type: 'string', description: 'Event title.' },
          start: {
            type: 'string',
            description: 'Start date ("YYYY-MM-DD" for all-day) or ISO 8601 timestamp with offset.'
          },
          end: {
            type: 'string',
            description: 'Exclusive end date ("YYYY-MM-DD" for all-day) or ISO 8601 timestamp.'
          },
          allDay: { type: 'boolean', description: 'Whether the event is all-day.' },
          timezone: { type: 'string', description: 'Optional IANA timezone.' },
          location: { type: 'string', description: 'Optional physical location or meeting URL.' },
          status: {
            type: 'string',
            enum: ['confirmed', 'tentative', 'cancelled']
          },
          attendees: { type: 'array', items: ATTENDEE_SCHEMA },
          recurrence: RECURRENCE_SCHEMA,
          description: { type: 'string', description: 'Markdown event notes/agenda.' }
        },
        required: ['title', 'start', 'end'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const store = createStore(ctx)
        let calendarId = optionalString(rec, 'calendarId')
        if (!calendarId || calendarId.trim().length === 0) {
          const calendars = store.listCalendars()
          calendarId =
            calendars.find((c) => c.isDefault)?.id ?? calendars[0]?.id ?? 'personal'
        }
        const created = store.createEvent({
          ...(rec as unknown as Omit<CreateEventInput, 'calendarId'>),
          calendarId
        })
        notifyMutation({
          localCalendarId: created.calendarId,
          localEventId: created.id,
          action: 'create'
        })
        return created
      }
    }),

    wrapTool({
      name: 'calendar_update_event',
      label: 'Update Calendar Event',
      description:
        'Update fields on an existing calendar event (handles month-bucket moves cleanly). Pass null to clear optional fields like location, timezone, attendees, or recurrence. Automatically notifies piframe and queues remote push when linked.',
      promptSnippet: 'Modify or reschedule an existing calendar event',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Event ID ("evt_...").' },
          calendarId: { type: 'string' },
          title: { type: 'string' },
          start: { type: 'string' },
          end: { type: 'string' },
          allDay: { type: 'boolean' },
          timezone: { type: ['string', 'null'] },
          location: { type: ['string', 'null'] },
          status: {
            type: 'string',
            enum: ['confirmed', 'tentative', 'cancelled']
          },
          attendees: {
            anyOf: [{ type: 'array', items: ATTENDEE_SCHEMA }, { type: 'null' }]
          },
          recurrence: {
            anyOf: [RECURRENCE_SCHEMA, { type: 'null' }]
          },
          description: { type: 'string' },
          expectedUpdatedAt: { type: 'string' }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const id = requireString(rec, 'id')
        const { id: _id, ...patch } = rec
        const updated = createStore(ctx).updateEvent(id, patch as UpdateEventInput)
        notifyMutation({
          localCalendarId: updated.calendarId,
          localEventId: updated.id,
          action: 'update',
          ...(updated.remote?.calendarId ? { remoteCalendarId: updated.remote.calendarId } : {}),
          ...(updated.remote?.eventId ? { remoteEventId: updated.remote.eventId } : {})
        })
        return updated
      }
    }),

    wrapTool({
      name: 'calendar_delete_event',
      label: 'Delete Calendar Event',
      description:
        'Delete a calendar event. Records an explicit tombstone for previously synced events so remote deletion propagates cleanly on the next sync cycle.',
      promptSnippet: 'Delete a calendar event locally (and queue remote deletion if synced)',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Event ID ("evt_...").' }
        },
        required: ['id'],
        additionalProperties: false
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      handler(params, ctx) {
        const rec = asRecord(params ?? {})
        const id = requireString(rec, 'id')
        const result = createStore(ctx).deleteEvent(id, { recordTombstone: true })
        if (result.deleted && result.event) {
          notifyMutation({
            localCalendarId: result.event.calendarId,
            localEventId: result.event.id,
            action: 'delete',
            ...(result.event.remote?.calendarId
              ? { remoteCalendarId: result.event.remote.calendarId }
              : {}),
            ...(result.event.remote?.eventId
              ? { remoteEventId: result.event.remote.eventId }
              : {})
          })
        }
        return result
      }
    }),

    wrapTool({
      name: 'calendar_get_active_context',
      label: 'Get Active Calendar Context',
      description:
        'Return the active Calendar workspace view, anchor date, selected event ID, and visible calendar IDs in piframe, or { available: false, mode: "cli" } when running outside piframe.',
      promptSnippet: 'Inspect which Calendar view, date, or event the user currently has open',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      annotations: READ_ONLY_ANNOTATIONS,
      handler() {
        const bridge = getCalendarBridge()
        if (!bridge || typeof bridge.getActiveContext !== 'function') {
          return { available: false, mode: 'cli' as const }
        }
        const active = bridge.getActiveContext()
        if (!active) {
          return { available: false, mode: 'piframe' as const }
        }
        return {
          available: true,
          mode: 'piframe' as const,
          ...active
        }
      }
    }),

    wrapTool({
      name: 'calendar_sync_now',
      label: 'Sync Calendar Now',
      description:
        'Trigger an immediate two-way MCP calendar sync inside piframe. In standalone pi CLI mode, returns an informational message explaining that local changes are saved and will sync when piframe is open.',
      promptSnippet: 'Trigger immediate two-way sync for linked calendars',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      annotations: WRITE_ANNOTATIONS,
      async handler() {
        const bridge = getCalendarBridge()
        if (typeof bridge?.syncNow === 'function') {
          return await bridge.syncNow()
        }
        return {
          synced: false,
          mode: 'cli' as const,
          message:
            'Local calendar changes are saved in your project. Automatic two-way MCP sync runs inside piframe desktop when sync is enabled for this project.'
        }
      }
    }),

    createNavigateTool()
  ]
}

export default function piframeCalendarExtension(pi: PiExtensionAPI): void {
  if (typeof pi?.registerTool === 'function') {
    for (const tool of createCalendarTools()) {
      pi.registerTool(tool)
    }
  }
}
