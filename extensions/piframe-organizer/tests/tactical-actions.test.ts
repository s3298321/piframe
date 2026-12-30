import { describe, expect, it } from 'vitest'
import {
  combineActionDueAt,
  evaluateSingleActionUrgency,
  evaluateTacticalActionUrgency,
  formatActionDueAt,
  parseActionDueMs,
  splitActionDueAt
} from '../src/renderer/tactical-actions'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

describe('tactical-actions urgency and formatting helpers', () => {
  // Local time anchor: 2026-12-29 12:00:00.000
  const nowMs = new Date(2026, 11, 29, 12, 0, 0, 0).getTime()

  it('returns null when there are no actions or only done/cancelled actions (even past-due)', () => {
    expect(evaluateTacticalActionUrgency(undefined, nowMs)).toBeNull()
    expect(evaluateTacticalActionUrgency([], nowMs)).toBeNull()
    expect(
      evaluateTacticalActionUrgency(
        [
          { dueAt: '2026-12-01', status: 'done' },
          { dueAt: '2026-12-01T08:00', status: 'cancelled' },
          { dueAt: null, status: 'done' }
        ],
        nowMs
      )
    ).toBeNull()
  })

  it('returns green for undated planned actions', () => {
    expect(evaluateSingleActionUrgency({ dueAt: null, status: 'planned' }, nowMs)).toBe('green')
    expect(
      evaluateTacticalActionUrgency([{ dueAt: null, status: 'planned' }], nowMs)
    ).toBe('green')
  })

  it('evaluates datetime boundaries accurately at 0ms and 24h', () => {
    const dueExactly24h = new Date(nowMs + DAY_MS)
    const dueStr = `${dueExactly24h.getFullYear()}-${String(dueExactly24h.getMonth() + 1).padStart(2, '0')}-${String(dueExactly24h.getDate()).padStart(2, '0')}T${String(dueExactly24h.getHours()).padStart(2, '0')}:${String(dueExactly24h.getMinutes()).padStart(2, '0')}`

    // Exact 24h away -> green
    expect(evaluateSingleActionUrgency({ dueAt: dueStr, status: 'planned' }, nowMs)).toBe('green')
    // 24h - 1ms away -> yellow
    expect(evaluateSingleActionUrgency({ dueAt: dueStr, status: 'planned' }, nowMs + 1)).toBe(
      'yellow'
    )

    // Exact now (0ms diff) -> yellow; 1ms past -> red
    const exactNowStr = '2026-12-29T12:00'
    expect(evaluateSingleActionUrgency({ dueAt: exactNowStr, status: 'planned' }, nowMs)).toBe(
      'yellow'
    )
    expect(evaluateSingleActionUrgency({ dueAt: exactNowStr, status: 'planned' }, nowMs + 1)).toBe(
      'red'
    )
  })

  it('evaluates date-only actions at local end-of-day (yesterday=red, today=yellow, tomorrow=green)', () => {
    expect(evaluateSingleActionUrgency({ dueAt: '2026-12-28', status: 'planned' }, nowMs)).toBe(
      'red'
    )
    expect(evaluateSingleActionUrgency({ dueAt: '2026-12-29', status: 'planned' }, nowMs)).toBe(
      'yellow'
    )
    expect(evaluateSingleActionUrgency({ dueAt: '2026-12-30', status: 'planned' }, nowMs)).toBe(
      'green'
    )
  })

  it('picks highest urgency (red > yellow > green) across planned actions while ignoring done/cancelled', () => {
    expect(
      evaluateTacticalActionUrgency(
        [
          { dueAt: null, status: 'planned' },
          { dueAt: '2026-12-01', status: 'cancelled' },
          { dueAt: '2026-12-02T09:00', status: 'done' }
        ],
        nowMs
      )
    ).toBe('green')

    expect(
      evaluateTacticalActionUrgency(
        [
          { dueAt: null, status: 'planned' },
          { dueAt: '2026-12-29T18:00', status: 'planned' },
          { dueAt: '2026-12-01', status: 'done' }
        ],
        nowMs
      )
    ).toBe('yellow')

    expect(
      evaluateTacticalActionUrgency(
        [
          { dueAt: '2026-12-30T18:00', status: 'planned' },
          { dueAt: '2026-12-29T18:00', status: 'planned' },
          { dueAt: '2026-12-28', status: 'planned' }
        ],
        nowMs
      )
    ).toBe('red')
  })

  it('splits, combines, parses, and formats dueAt strings cleanly', () => {
    expect(splitActionDueAt(null)).toEqual({ date: '', time: '' })
    expect(splitActionDueAt('2027-02-10')).toEqual({ date: '2027-02-10', time: '' })
    expect(splitActionDueAt('2027-02-10T09:45')).toEqual({ date: '2027-02-10', time: '09:45' })

    expect(combineActionDueAt('', '09:45')).toBeNull()
    expect(combineActionDueAt('2027-02-10', '')).toBe('2027-02-10')
    expect(combineActionDueAt('2027-02-10', '09:45')).toBe('2027-02-10T09:45')

    expect(parseActionDueMs('2026-02-30')).toBeNull()
    expect(parseActionDueMs('not-a-date')).toBeNull()

    expect(formatActionDueAt(null)).toBe('')
    expect(formatActionDueAt('2027-02-10')).toBe('2027-02-10')
    expect(formatActionDueAt('2027-02-10T09:45')).toBe('2027-02-10 09:45')
  })
})
