import { describe, expect, it } from 'vitest'
import { parseEventMarkdown, serializeEventMarkdown } from '../src/shared/frontmatter'
import type { CalendarEvent } from '../src/shared/types'

describe('frontmatter codec', () => {
  it('round-trips a full CalendarEvent including attendees, recurrence, exdates, remote meta, quoted etag, and markdown body with horizontal rules', () => {
    const event: CalendarEvent = {
      id: 'evt-weekly-sync',
      calendarId: 'work',
      title: 'Team Sync: Q1 "Roadmap" & Review',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z',
      allDay: false,
      timezone: 'America/Los_Angeles',
      location: 'Room 4B / https://meet.example.com/abc',
      status: 'confirmed',
      attendees: [
        {
          email: 'alice@example.com',
          name: 'Alice, Lead',
          responseStatus: 'accepted',
          organizer: true
        },
        {
          email: 'bob@example.com',
          name: 'Bob "Builder"',
          responseStatus: 'tentative',
          optional: true
        }
      ],
      recurrence: {
        rrule: 'FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=10',
        exdates: ['2027-01-01T10:00:00Z', '2027-01-06T10:00:00Z'],
        timezone: 'America/Los_Angeles'
      },
      remote: {
        provider: 'composio-google-calendar',
        serverName: 'composio',
        calendarId: 'primary',
        eventId: 'gcal_evt_123',
        iCalUid: 'gcal_evt_123@google.com',
        etag: '"123"',
        htmlLink: 'https://calendar.google.com/calendar/event?eid=123',
        updatedAt: '2026-12-29T18:00:00Z',
        syncedAt: '2026-12-30T01:00:00Z'
      },
      createdAt: '2026-12-01T09:00:00Z',
      updatedAt: '2026-12-29T18:00:00Z',
      description: [
        '# Agenda',
        '',
        '1. Review milestones',
        '2. Check blockers',
        '',
        '---',
        '',
        '## Notes',
        '',
        'Keep the section divider intact.',
        '---',
        'Trailing note.'
      ].join('\n')
    }

    const serialized = serializeEventMarkdown(event)
    expect(serialized).toContain('etag: "\\"123\\""')

    const parsed = parseEventMarkdown(serialized)
    expect(parsed.event).toEqual(event)
    expect(parsed.extraFrontmatter).toEqual({})
  })

  it('preserves unknown user frontmatter keys untouched across parse and serialize', () => {
    const raw = [
      '---',
      'id: evt-custom-1',
      'calendarId: personal',
      'title: Dentist Visit',
      'start: "2026-12-30"',
      'end: "2026-12-31"',
      'allDay: true',
      'customTag: alpha',
      'priority: 2',
      'flags:',
      '  - health',
      '  - annual',
      'meta:',
      '  owner: sergei',
      '  confirmed: true',
      '---',
      '',
      'Bring insurance card.'
    ].join('\n')

    const parsed = parseEventMarkdown(raw)
    expect(parsed.event.id).toBe('evt-custom-1')
    expect(parsed.event.allDay).toBe(true)
    expect(parsed.event.description).toBe('Bring insurance card.')
    expect(parsed.extraFrontmatter).toEqual({
      customTag: 'alpha',
      priority: 2,
      flags: ['health', 'annual'],
      meta: {
        owner: 'sergei',
        confirmed: true
      }
    })

    const reserialized = serializeEventMarkdown(parsed.event, parsed.extraFrontmatter)
    expect(reserialized).toContain('customTag: alpha')
    expect(reserialized).toContain('priority: 2')

    const reparsed = parseEventMarkdown(reserialized)
    expect(reparsed.event).toEqual(parsed.event)
    expect(reparsed.extraFrontmatter).toEqual(parsed.extraFrontmatter)
  })

  it('strips runtime filePath when serializing', () => {
    const event: CalendarEvent = {
      id: 'evt-with-path',
      calendarId: 'work',
      title: 'Local Draft',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z',
      allDay: false,
      description: 'Draft notes.',
      filePath: 'calendar/2026-12/local-draft.md'
    }

    const serialized = serializeEventMarkdown(event)
    expect(serialized).not.toContain('filePath')

    const parsed = parseEventMarkdown(serialized)
    expect(parsed.event.filePath).toBeUndefined()
    expect(parsed.event).toEqual({
      id: 'evt-with-path',
      calendarId: 'work',
      title: 'Local Draft',
      start: '2026-12-30T10:00:00Z',
      end: '2026-12-30T11:00:00Z',
      allDay: false,
      description: 'Draft notes.'
    })
  })

  it('round-trips empty description cleanly', () => {
    const event: CalendarEvent = {
      id: 'evt-empty-body',
      calendarId: 'personal',
      title: 'Quick Reminder',
      start: '2026-12-30',
      end: '2026-12-31',
      allDay: true,
      description: ''
    }

    const serialized = serializeEventMarkdown(event)
    const parsed = parseEventMarkdown(serialized)
    expect(parsed.event).toEqual(event)
  })

  it('round-trips --- as the very first line of the body', () => {
    const event: CalendarEvent = {
      id: 'evt-leading-hr',
      calendarId: 'personal',
      title: 'Leading Rule',
      start: '2026-12-30T09:00:00Z',
      end: '2026-12-30T10:00:00Z',
      allDay: false,
      description: '---\nFirst section after horizontal rule'
    }

    const serialized = serializeEventMarkdown(event)
    const parsed = parseEventMarkdown(serialized)
    expect(parsed.event).toEqual(event)
  })

  it('round-trips detached exception fields', () => {
    const exception: CalendarEvent = {
      id: 'evt-weekly-sync-ex-20270104',
      calendarId: 'work',
      title: 'Team Sync (Moved to Afternoon)',
      start: '2027-01-04T15:00:00Z',
      end: '2027-01-04T16:00:00Z',
      allDay: false,
      recurringEventId: 'evt-weekly-sync',
      remoteRecurringEventId: 'gcal_evt_123',
      originalStartTime: '2027-01-04T10:00:00Z',
      status: 'confirmed',
      description: 'Moved once due to conflict.'
    }

    const serialized = serializeEventMarkdown(exception)
    const parsed = parseEventMarkdown(serialized)

    expect(parsed.event.recurringEventId).toBe('evt-weekly-sync')
    expect(parsed.event.remoteRecurringEventId).toBe('gcal_evt_123')
    expect(parsed.event.originalStartTime).toBe('2027-01-04T10:00:00Z')
    expect(parsed.event).toEqual(exception)
  })
})
