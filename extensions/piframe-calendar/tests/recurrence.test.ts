import { describe, expect, it } from 'vitest'
import {
  addDaysDateOnly,
  eventOverlapsRange,
  getEventMonthBucket,
  isValidDateOnly,
  isValidIsoDateTime,
  parseEventBoundMs,
  slugifyTitle
} from '../src/shared/dates'
import { expandEventOccurrences, validateRrule } from '../src/shared/recurrence'
import type { CalendarEvent } from '../src/shared/types'

function makeBaseEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'evt-1',
    calendarId: 'default',
    title: 'Event',
    start: '2026-12-01T10:00:00Z',
    end: '2026-12-01T11:00:00Z',
    allDay: false,
    description: '',
    ...overrides
  }
}

describe('dates helpers', () => {
  it('validates date-only and ISO date-time strings', () => {
    expect(isValidDateOnly('2026-12-30')).toBe(true)
    expect(isValidDateOnly('2026-02-29')).toBe(false)
    expect(isValidDateOnly('2024-02-29')).toBe(true)
    expect(isValidDateOnly('2026-12-30T00:00:00Z')).toBe(false)

    expect(isValidIsoDateTime('2026-12-30T10:00:00Z')).toBe(true)
    expect(isValidIsoDateTime('2026-12-30T10:00:00+02:00')).toBe(true)
    expect(isValidIsoDateTime('2026-12-30T10:00:00')).toBe(true)
    expect(isValidIsoDateTime('2026-12-30')).toBe(false)
    expect(isValidIsoDateTime('not-a-date')).toBe(false)
  })

  it('computes month buckets, adds days, and slugifies titles', () => {
    expect(getEventMonthBucket('2026-12-30', true)).toBe('2026-12')
    expect(getEventMonthBucket('2026-12-30T10:00:00Z', false)).toBe('2026-12')
    expect(addDaysDateOnly('2026-12-30', 3)).toBe('2027-01-02')
    expect(addDaysDateOnly('2024-02-28', 1)).toBe('2024-02-29')
    expect(slugifyTitle('Q1 Roadmap & Sync!')).toBe('q1-roadmap-sync')
    expect(slugifyTitle('   ')).toBe('event')
  })

  it('handles multi-day all-day event range overlap with exclusive end date', () => {
    const start = '2026-12-30'
    const end = '2027-01-02'

    // Dec 30, Dec 31, Jan 1 overlap
    expect(
      eventOverlapsRange(
        start,
        end,
        true,
        Date.parse('2026-12-30T00:00:00Z'),
        Date.parse('2026-12-31T00:00:00Z')
      )
    ).toBe(true)
    expect(
      eventOverlapsRange(
        start,
        end,
        true,
        Date.parse('2026-12-31T00:00:00Z'),
        Date.parse('2027-01-01T00:00:00Z')
      )
    ).toBe(true)
    expect(
      eventOverlapsRange(
        start,
        end,
        true,
        Date.parse('2027-01-01T00:00:00Z'),
        Date.parse('2027-01-02T00:00:00Z')
      )
    ).toBe(true)

    // Jan 2 does NOT overlap because end is exclusive
    expect(
      eventOverlapsRange(
        start,
        end,
        true,
        Date.parse('2027-01-02T00:00:00Z'),
        Date.parse('2027-01-03T00:00:00Z')
      )
    ).toBe(false)

    // Dec 29 does NOT overlap
    expect(
      eventOverlapsRange(
        start,
        end,
        true,
        Date.parse('2026-12-29T00:00:00Z'),
        Date.parse('2026-12-30T00:00:00Z')
      )
    ).toBe(false)
  })
})

describe('recurrence engine', () => {
  it('expands FREQ=DAILY;INTERVAL=2;COUNT=4', () => {
    const event = makeBaseEvent({
      start: '2026-12-01T09:00:00Z',
      end: '2026-12-01T10:00:00Z',
      recurrence: { rrule: 'FREQ=DAILY;INTERVAL=2;COUNT=4' }
    })

    const occurrences = expandEventOccurrences(
      event,
      Date.parse('2026-12-01T00:00:00Z'),
      Date.parse('2026-12-31T00:00:00Z')
    )

    expect(occurrences.map((o) => o.start)).toEqual([
      '2026-12-01T09:00:00Z',
      '2026-12-03T09:00:00Z',
      '2026-12-05T09:00:00Z',
      '2026-12-07T09:00:00Z'
    ])
    expect(occurrences.every((o) => o.isRecurring && !o.isException)).toBe(true)
  })

  it('expands FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=...', () => {
    const event = makeBaseEvent({
      start: '2026-12-07T14:00:00Z', // Monday
      end: '2026-12-07T14:30:00Z',
      recurrence: { rrule: 'FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20261216T235959Z' }
    })

    const occurrences = expandEventOccurrences(
      event,
      Date.parse('2026-12-01T00:00:00Z'),
      Date.parse('2026-12-31T00:00:00Z')
    )

    expect(occurrences.map((o) => o.start)).toEqual([
      '2026-12-07T14:00:00Z',
      '2026-12-09T14:00:00Z',
      '2026-12-11T14:00:00Z',
      '2026-12-14T14:00:00Z',
      '2026-12-16T14:00:00Z'
    ])
  })

  it('expands FREQ=MONTHLY;BYDAY=2TU', () => {
    const event = makeBaseEvent({
      start: '2026-11-10T17:00:00Z', // 2nd Tuesday of Nov 2026
      end: '2026-11-10T18:00:00Z',
      recurrence: { rrule: 'FREQ=MONTHLY;BYDAY=2TU;COUNT=3' }
    })

    const occurrences = expandEventOccurrences(
      event,
      Date.parse('2026-11-01T00:00:00Z'),
      Date.parse('2027-03-01T00:00:00Z')
    )

    expect(occurrences.map((o) => o.start)).toEqual([
      '2026-11-10T17:00:00Z',
      '2026-12-08T17:00:00Z',
      '2027-01-12T17:00:00Z'
    ])
  })

  it('expands FREQ=MONTHLY;BYMONTHDAY=-1', () => {
    const event = makeBaseEvent({
      start: '2026-12-31',
      end: '2027-01-01',
      allDay: true,
      recurrence: { rrule: 'FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=4' }
    })

    const occurrences = expandEventOccurrences(
      event,
      Date.parse('2026-12-01T00:00:00Z'),
      Date.parse('2027-05-01T00:00:00Z')
    )

    expect(occurrences.map((o) => o.start)).toEqual([
      '2026-12-31',
      '2027-01-31',
      '2027-02-28',
      '2027-03-31'
    ])
    expect(occurrences.map((o) => o.end)).toEqual([
      '2027-01-01',
      '2027-02-01',
      '2027-03-01',
      '2027-04-01'
    ])
  })

  it('expands FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=30', () => {
    const event = makeBaseEvent({
      start: '2026-12-30',
      end: '2026-12-31',
      allDay: true,
      recurrence: { rrule: 'FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=30;COUNT=3' }
    })

    const occurrences = expandEventOccurrences(
      event,
      Date.parse('2026-01-01T00:00:00Z'),
      Date.parse('2030-01-01T00:00:00Z')
    )

    expect(occurrences.map((o) => o.start)).toEqual([
      '2026-12-30',
      '2027-12-30',
      '2028-12-30'
    ])
  })

  it('skips exdates and replaces an occurrence matching a detached exception originalStartTime', () => {
    const master = makeBaseEvent({
      id: 'evt-standup',
      title: 'Daily Standup',
      start: '2026-12-01T09:00:00Z',
      end: '2026-12-01T09:15:00Z',
      recurrence: {
        rrule: 'FREQ=DAILY;COUNT=5',
        exdates: ['2026-12-02T09:00:00Z']
      }
    })

    const exception = makeBaseEvent({
      id: 'evt-standup-ex-dec04',
      title: 'Extended Standup',
      start: '2026-12-04T11:00:00Z',
      end: '2026-12-04T11:45:00Z',
      recurringEventId: 'evt-standup',
      originalStartTime: '2026-12-04T09:00:00Z'
    })

    const exceptions = new Map<string, CalendarEvent>([
      [exception.originalStartTime!, exception]
    ])

    const occurrences = expandEventOccurrences(
      master,
      Date.parse('2026-12-01T00:00:00Z'),
      Date.parse('2026-12-10T00:00:00Z'),
      exceptions
    )

    expect(occurrences.map((o) => ({
      start: o.start,
      end: o.end,
      title: o.event.title,
      eventId: o.eventId,
      isException: o.isException
    }))).toEqual([
      {
        start: '2026-12-01T09:00:00Z',
        end: '2026-12-01T09:15:00Z',
        title: 'Daily Standup',
        eventId: 'evt-standup',
        isException: false
      },
      {
        start: '2026-12-03T09:00:00Z',
        end: '2026-12-03T09:15:00Z',
        title: 'Daily Standup',
        eventId: 'evt-standup',
        isException: false
      },
      {
        start: '2026-12-04T11:00:00Z',
        end: '2026-12-04T11:45:00Z',
        title: 'Extended Standup',
        eventId: 'evt-standup-ex-dec04',
        isException: true
      },
      {
        start: '2026-12-05T09:00:00Z',
        end: '2026-12-05T09:15:00Z',
        title: 'Daily Standup',
        eventId: 'evt-standup',
        isException: false
      }
    ])
  })

  it('expands floating ISO date-times without host-local timezone drift', () => {
    const event = makeBaseEvent({
      start: '2026-12-01T20:00:00',
      end: '2026-12-01T21:00:00',
      recurrence: {
        rrule: 'FREQ=DAILY;COUNT=4',
        exdates: ['2026-12-02T20:00:00.000']
      }
    })

    const occurrences = expandEventOccurrences(
      event,
      Date.UTC(2026, 11, 1, 0, 0, 0),
      Date.UTC(2026, 11, 5, 0, 0, 0)
    )

    expect(occurrences.map((o) => o.start)).toEqual([
      '2026-12-01T20:00:00',
      '2026-12-03T20:00:00',
      '2026-12-04T20:00:00'
    ])
    expect(occurrences[0].startMs).toBe(Date.UTC(2026, 11, 1, 20, 0, 0))
    expect(occurrences[0].endMs).toBe(Date.UTC(2026, 11, 1, 21, 0, 0))
    expect(occurrences[0].startMs).toBe(parseEventBoundMs('2026-12-01T20:00:00', false))

    const bounded = expandEventOccurrences(
      makeBaseEvent({
        start: '2026-12-01T20:00:00',
        end: '2026-12-01T21:00:00',
        recurrence: {
          rrule: 'FREQ=DAILY;UNTIL=2026-12-02T20:00:00'
        }
      }),
      Date.UTC(2026, 11, 1, 0, 0, 0),
      Date.UTC(2026, 11, 5, 0, 0, 0)
    )
    expect(bounded.map((o) => o.start)).toEqual([
      '2026-12-01T20:00:00',
      '2026-12-02T20:00:00'
    ])
  })

  it('expands offset-bearing timed recurrences preserving wall-clock time and exact UTC bounds', () => {
    const laEvent = makeBaseEvent({
      start: '2026-12-01T20:00:00-08:00',
      end: '2026-12-01T21:00:00-08:00',
      recurrence: { rrule: 'FREQ=DAILY;COUNT=2' }
    })

    const laOccurrences = expandEventOccurrences(
      laEvent,
      Date.UTC(2026, 11, 2, 0, 0, 0),
      Date.UTC(2026, 11, 3, 12, 0, 0)
    )
    expect(laOccurrences.map((o) => ({ start: o.start, end: o.end }))).toEqual([
      { start: '2026-12-01T20:00:00-08:00', end: '2026-12-01T21:00:00-08:00' },
      { start: '2026-12-02T20:00:00-08:00', end: '2026-12-02T21:00:00-08:00' }
    ])
    expect(laOccurrences[0].startMs).toBe(Date.UTC(2026, 11, 2, 4, 0, 0))
    expect(laOccurrences[0].endMs).toBe(Date.UTC(2026, 11, 2, 5, 0, 0))

    const istEvent = makeBaseEvent({
      start: '2026-12-01T01:30:00+05:30',
      end: '2026-12-01T02:15:00+05:30',
      recurrence: { rrule: 'FREQ=DAILY;COUNT=2' }
    })

    const istOccurrences = expandEventOccurrences(
      istEvent,
      Date.UTC(2026, 10, 30, 19, 0, 0),
      Date.UTC(2026, 11, 2, 0, 0, 0)
    )
    expect(istOccurrences.map((o) => ({ start: o.start, end: o.end }))).toEqual([
      { start: '2026-12-01T01:30:00+05:30', end: '2026-12-01T02:15:00+05:30' },
      { start: '2026-12-02T01:30:00+05:30', end: '2026-12-02T02:15:00+05:30' }
    ])
    expect(istOccurrences[0].startMs).toBe(Date.UTC(2026, 10, 30, 20, 0, 0))
    expect(istOccurrences[0].endMs).toBe(Date.UTC(2026, 10, 30, 20, 45, 0))
  })

  it('includes moved detached exceptions from outside loop bounds even when maxOccurrences is reached', () => {
    const master = makeBaseEvent({
      id: 'evt-daily-cap',
      title: 'Daily Check',
      start: '2026-12-01T09:00:00Z',
      end: '2026-12-01T09:30:00Z',
      recurrence: { rrule: 'FREQ=DAILY' }
    })

    const movedEarlier = makeBaseEvent({
      id: 'evt-daily-cap-ex-dec10',
      title: 'Moved Dec 10 Check',
      start: '2026-12-01T15:00:00Z',
      end: '2026-12-01T15:30:00Z',
      recurringEventId: 'evt-daily-cap',
      originalStartTime: '2026-12-10T09:00:00Z'
    })

    const exceptions = new Map<string, CalendarEvent>([
      [movedEarlier.originalStartTime!, movedEarlier]
    ])

    const cappedOccurrences = expandEventOccurrences(
      master,
      Date.UTC(2026, 11, 1, 0, 0, 0),
      Date.UTC(2026, 11, 31, 0, 0, 0),
      exceptions,
      3
    )

    expect(cappedOccurrences.map((o) => ({
      start: o.start,
      eventId: o.eventId,
      isException: o.isException
    }))).toEqual([
      { start: '2026-12-01T09:00:00Z', eventId: 'evt-daily-cap', isException: false },
      { start: '2026-12-01T15:00:00Z', eventId: 'evt-daily-cap-ex-dec10', isException: true },
      { start: '2026-12-02T09:00:00Z', eventId: 'evt-daily-cap', isException: false }
    ])

    const narrowWindow = expandEventOccurrences(
      master,
      Date.UTC(2026, 11, 1, 0, 0, 0),
      Date.UTC(2026, 11, 2, 0, 0, 0),
      exceptions
    )
    expect(narrowWindow.map((o) => o.eventId)).toEqual([
      'evt-daily-cap',
      'evt-daily-cap-ex-dec10'
    ])
  })

  it('caps unbounded FREQ=DAILY queried over 10 years cleanly at 500 occurrences', () => {
    const event = makeBaseEvent({
      start: '2026-01-01T08:00:00Z',
      end: '2026-01-01T08:30:00Z',
      recurrence: { rrule: 'FREQ=DAILY' }
    })

    const occurrences = expandEventOccurrences(
      event,
      Date.parse('2026-01-01T00:00:00Z'),
      Date.parse('2036-01-01T00:00:00Z')
    )

    expect(occurrences).toHaveLength(500)
    expect(occurrences[0].start).toBe('2026-01-01T08:00:00Z')
  })

  it('validateRrule accepts valid rules and rejects unknown FREQ or INTERVAL <= 0', () => {
    expect(() => validateRrule('FREQ=DAILY;INTERVAL=2;COUNT=4')).not.toThrow()
    expect(() => validateRrule('FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20261231T235959Z')).not.toThrow()
    expect(() => validateRrule('FREQ=MONTHLY;BYDAY=2TU')).not.toThrow()
    expect(() => validateRrule('FREQ=MONTHLY;BYMONTHDAY=-1')).not.toThrow()
    expect(() => validateRrule('FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=30')).not.toThrow()

    expect(() => validateRrule('FREQ=HOURLY')).toThrow()
    expect(() => validateRrule('FREQ=DECADE')).toThrow()
    expect(() => validateRrule('FREQ=DAILY;INTERVAL=0')).toThrow()
    expect(() => validateRrule('FREQ=DAILY;INTERVAL=-2')).toThrow()
    expect(() => validateRrule('INTERVAL=2')).toThrow()
    expect(() => validateRrule('')).toThrow()
  })
})
