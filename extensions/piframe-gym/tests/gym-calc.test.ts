import { describe, expect, it } from 'vitest'
import { BUILT_IN_EXERCISES, createDefaultSettings } from '../src/shared/exercise-catalog'
import {
  CM_PER_IN,
  LB_PER_KG,
  buildSnapshotMetricOptions,
  computeAllExercisePRs,
  computeE1RM,
  computeEffectiveLoad,
  computeExercisePRs,
  computeSessionStats,
  computeSetTonnage,
  convertLength,
  convertWeight,
  daysBetween,
  extractDateFromRecordedAt,
  findNearestBodyWeight,
  isValidCalendarDate,
  isValidRecordedAt,
  shiftCalendarDate,
  slugify
} from '../src/shared/gym-calc'
import {
  MUSCLE_GROUPS,
  type Exercise,
  type ProgressSnapshot,
  type WorkoutSession,
  type WorkoutSet
} from '../src/shared/types'

function exerciseMap(): Map<string, Exercise> {
  return new Map(BUILT_IN_EXERCISES.map((ex) => [ex.id, ex]))
}

function makeSet(overrides: Partial<WorkoutSet> = {}): WorkoutSet {
  return {
    id: overrides.id ?? 'set-1',
    type: overrides.type ?? 'working',
    weight: overrides.weight ?? 80,
    reps: overrides.reps ?? 10,
    durationSec: overrides.durationSec ?? null,
    completed: overrides.completed ?? true,
    notes: overrides.notes
  }
}

function makeSession(overrides: Partial<WorkoutSession> = {}): WorkoutSession {
  return {
    id: overrides.id ?? 'wk-1',
    date: overrides.date ?? '2026-12-28',
    title: overrides.title ?? 'Upper A',
    status: overrides.status ?? 'completed',
    weightUnit: overrides.weightUnit ?? 'kg',
    programId: overrides.programId ?? null,
    programDayId: overrides.programDayId ?? null,
    exercises: overrides.exercises ?? [],
    createdAt: '2026-12-28T09:00:00.000Z',
    updatedAt: '2026-12-28T10:00:00.000Z',
    ...overrides
  }
}

describe('gym-calc: catalog & conversions', () => {
  it('built-in catalog covers all 14 canonical muscle groups as primary targets', () => {
    expect(BUILT_IN_EXERCISES.length).toBeGreaterThanOrEqual(50)
    const covered = new Set(BUILT_IN_EXERCISES.flatMap((ex) => ex.primaryMuscles))
    for (const muscle of MUSCLE_GROUPS) {
      expect(covered.has(muscle)).toBe(true)
    }
  })

  it('converts weights and lengths accurately', () => {
    expect(LB_PER_KG).toBeCloseTo(2.20462, 4)
    expect(CM_PER_IN).toBeCloseTo(2.54, 4)
    expect(convertWeight(100, 'kg', 'kg')).toBe(100)
    expect(convertWeight(100, 'kg', 'lb')).toBeCloseTo(220.46, 1)
    expect(convertWeight(220.462262185, 'lb', 'kg')).toBeCloseTo(100, 1)
    expect(convertLength(40, 'cm', 'in')).toBeCloseTo(15.75, 1)
    expect(convertLength(10, 'in', 'cm')).toBeCloseTo(25.4, 1)
  })

  it('validates and shifts calendar dates and recordedAt timestamps cleanly', () => {
    expect(isValidCalendarDate('2026-12-30')).toBe(true)
    expect(isValidCalendarDate('2026-02-30')).toBe(false)
    expect(isValidCalendarDate('not-a-date')).toBe(false)
    expect(isValidRecordedAt('2026-12-30T08:15')).toBe(true)
    expect(isValidRecordedAt('2026-12-30T25:00')).toBe(false)
    expect(isValidRecordedAt('2026-12-30')).toBe(true)
    expect(extractDateFromRecordedAt('2026-12-30T08:15')).toBe('2026-12-30')
    expect(shiftCalendarDate('2026-12-30', 3)).toBe('2027-01-02')
    expect(daysBetween('2026-12-23', '2026-12-30')).toBe(7)
    expect(slugify('Upper / Lower — Strength!')).toBe('upper-lower-strength')
  })
})

describe('gym-calc: load modes, e1RM, and tonnage', () => {
  const map = exerciseMap()

  it('computes Epley e1RM for reps 1..15 and returns null for >15 or <=0', () => {
    expect(computeE1RM(100, 1)).toBe(100)
    expect(computeE1RM(100, 10)).toBeCloseTo(133.3, 1)
    expect(computeE1RM(100, 15)).toBe(150)
    expect(computeE1RM(100, 16)).toBeNull()
    expect(computeE1RM(100, 0)).toBeNull()
    expect(computeE1RM(0, 8)).toBeNull()
  })

  it('handles external, perHand dumbbell, bodyweight, assisted, and timed load modes', () => {
    const bench = map.get('barbell-bench-press')!
    const inclineDb = map.get('incline-dumbbell-press')!
    const pullUp = map.get('pull-up')!
    const assistedPullUp = map.get('assisted-pull-up')!
    const plank = map.get('plank')!

    expect(computeEffectiveLoad(makeSet({ weight: 80, reps: 10 }), bench, 'kg', 'kg', 75)).toBe(80)
    expect(computeEffectiveLoad(makeSet({ weight: 28, reps: 10 }), inclineDb, 'kg', 'kg', 75)).toBe(
      56
    )
    expect(computeSetTonnage(makeSet({ weight: 28, reps: 10 }), inclineDb, 'kg', 'kg', 75)).toBe(
      560
    )

    // Bodyweight + added load
    expect(computeEffectiveLoad(makeSet({ weight: 15, reps: 8 }), pullUp, 'kg', 'kg', 75)).toBe(90)
    expect(computeEffectiveLoad(makeSet({ weight: 15, reps: 8 }), pullUp, 'kg', 'kg', null)).toBe(
      15
    )

    // Assisted: clamps >= 0 and degrades cleanly when bodyweight unknown
    expect(
      computeEffectiveLoad(makeSet({ weight: 20, reps: 10 }), assistedPullUp, 'kg', 'kg', 75)
    ).toBe(55)
    expect(
      computeEffectiveLoad(makeSet({ weight: 80, reps: 10 }), assistedPullUp, 'kg', 'kg', 75)
    ).toBe(0)
    expect(
      computeEffectiveLoad(makeSet({ weight: 20, reps: 10 }), assistedPullUp, 'kg', 'kg', null)
    ).toBe(0)

    // Timed: tonnage is 0 even with added weight
    expect(
      computeSetTonnage(makeSet({ weight: 10, reps: 0, durationSec: 60 }), plank, 'kg', 'kg', 75)
    ).toBe(0)
  })
})

describe('gym-calc: dynamic PRs, session stats, and progress snapshot series', () => {
  const map = exerciseMap()

  it('dynamically computes PRs and reverts cleanly when the top session is removed', () => {
    const s1 = makeSession({
      id: 'wk-1',
      date: '2026-12-10',
      exercises: [
        {
          id: 'wex-1',
          exerciseId: 'barbell-bench-press',
          exerciseNameSnapshot: 'Barbell Bench Press',
          sets: [makeSet({ id: 's1', weight: 80, reps: 10 })] // e1RM 106.7
        }
      ]
    })
    const s2 = makeSession({
      id: 'wk-2',
      date: '2026-12-20',
      exercises: [
        {
          id: 'wex-2',
          exerciseId: 'barbell-bench-press',
          exerciseNameSnapshot: 'Barbell Bench Press',
          sets: [makeSet({ id: 's2', weight: 90, reps: 8 })] // e1RM 114
        }
      ]
    })

    const prBoth = computeExercisePRs('barbell-bench-press', [s1, s2], map, 'kg', [])
    expect(prBoth.bestE1RM?.value).toBe(114)
    expect(prBoth.bestE1RM?.date).toBe('2026-12-20')

    const prAfterDelete = computeExercisePRs('barbell-bench-press', [s1], map, 'kg', [])
    expect(prAfterDelete.bestE1RM?.value).toBeCloseTo(106.7, 1)
    expect(prAfterDelete.bestE1RM?.date).toBe('2026-12-10')

    const all = computeAllExercisePRs([s1, s2], map, 'kg', [])
    expect(all.length).toBe(1)

    const stats = computeSessionStats(s2, map, 'kg', [])
    expect(stats.workingSets).toBe(1)
    expect(stats.tonnage).toBe(720)
  })

  it('builds snapshot metric options across weight, body fat, measurements, and custom metrics with unit conversion', () => {
    const snapshots: ProgressSnapshot[] = [
      {
        id: 'snap-1',
        recordedAt: '2026-12-09T08:00',
        weight: 73.6,
        weightUnit: 'kg',
        bodyFatPct: 14.5,
        measurements: { unit: 'cm', chest: 99, waist: 80 },
        customMetrics: [{ label: 'Resting HR', value: 60, unit: 'bpm' }],
        createdAt: '2026-12-09T08:00:00.000Z',
        updatedAt: '2026-12-09T08:00:00.000Z'
      },
      {
        id: 'snap-2',
        recordedAt: '2026-12-30T08:15',
        weight: 74.5,
        weightUnit: 'kg',
        bodyFatPct: 14.2,
        measurements: { unit: 'cm', chest: 100.5, waist: 80.2 },
        customMetrics: [{ label: 'resting hr', value: 57, unit: 'bpm' }],
        createdAt: '2026-12-30T08:15:00.000Z',
        updatedAt: '2026-12-30T08:15:00.000Z'
      }
    ]

    expect(findNearestBodyWeight(snapshots, '2026-12-20', 'kg')).toBeCloseTo(73.6, 2)

    const kgOpts = buildSnapshotMetricOptions(snapshots, createDefaultSettings('kg'))
    const weightOpt = kgOpts.find((o) => o.key === 'weight')!
    expect(weightOpt.latestValue).toBe(74.5)
    expect(weightOpt.delta).toBeCloseTo(0.9, 2)
    expect(weightOpt.points.length).toBe(2)

    const chestOpt = kgOpts.find((o) => o.key === 'meas:chest')!
    expect(chestOpt.latestValue).toBe(100.5)
    expect(chestOpt.delta).toBeCloseTo(1.5, 2)

    const hrOpt = kgOpts.find((o) => o.key === 'custom:resting hr')!
    expect(hrOpt.label).toBe('Resting HR')
    expect(hrOpt.latestValue).toBe(57)
    expect(hrOpt.delta).toBe(-3)

    // Unit conversion to lb / in
    const lbOpts = buildSnapshotMetricOptions(snapshots, {
      ...createDefaultSettings('lb'),
      lengthUnit: 'in'
    })
    expect(lbOpts.find((o) => o.key === 'weight')!.latestValue).toBeCloseTo(164.24, 1)
    expect(lbOpts.find((o) => o.key === 'meas:chest')!.unit).toBe('in')
  })
})
