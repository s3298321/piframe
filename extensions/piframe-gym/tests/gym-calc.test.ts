import { describe, expect, it } from 'vitest'
import {
  BUILT_IN_EXERCISES,
  createDefaultProfile
} from '../src/shared/exercise-catalog'
import {
  CM_PER_IN,
  LB_PER_KG,
  computeAllExercisePRs,
  computeBodyWeightTrend,
  computeE1RM,
  computeEffectiveLoad,
  computeExercisePRs,
  computeMeasurementDeltas,
  computeProgramWeeklyVolume,
  computeProgressionSuggestion,
  computeRirAdjustedE1RM,
  computeSessionStats,
  computeSetTonnage,
  computeWeeklyMuscleVolume,
  convertLength,
  convertWeight,
  daysBetween,
  findNearestBodyWeight,
  getWeekBounds,
  isValidCalendarDate,
  rirToRpe,
  rpeToRir,
  shiftCalendarDate,
  slugify
} from '../src/shared/gym-calc'
import {
  MUSCLE_GROUPS,
  type BodyMetricEntry,
  type Exercise,
  type TrainingProgram,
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
    rir: overrides.rir !== undefined ? overrides.rir : 2,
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
    mesocycleWeek: overrides.mesocycleWeek ?? null,
    isDeload: overrides.isDeload ?? false,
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

  it('converts weights, lengths, and RIR/RPE accurately', () => {
    expect(LB_PER_KG).toBeCloseTo(2.20462, 4)
    expect(CM_PER_IN).toBeCloseTo(2.54, 4)
    expect(convertWeight(100, 'kg', 'kg')).toBe(100)
    expect(convertWeight(100, 'kg', 'lb')).toBeCloseTo(220.46, 1)
    expect(convertWeight(220.462262185, 'lb', 'kg')).toBeCloseTo(100, 1)
    expect(convertLength(40, 'cm', 'in')).toBeCloseTo(15.75, 1)
    expect(convertLength(10, 'in', 'cm')).toBeCloseTo(25.4, 1)
    expect(rirToRpe(2)).toBe(8)
    expect(rpeToRir(8.5)).toBe(1.5)
  })

  it('validates and shifts calendar dates and week bounds cleanly', () => {
    expect(isValidCalendarDate('2026-12-30')).toBe(true)
    expect(isValidCalendarDate('2026-02-30')).toBe(false)
    expect(isValidCalendarDate('not-a-date')).toBe(false)
    expect(shiftCalendarDate('2026-12-30', 3)).toBe('2027-01-02')
    expect(daysBetween('2026-12-23', '2026-12-30')).toBe(7)
    expect(slugify('Upper / Lower — Mass Gain!')).toBe('upper-lower-mass-gain')

    // 2026-12-27 is a Sunday
    expect(getWeekBounds('2026-12-27', 'monday')).toEqual({
      start: '2026-12-21',
      end: '2026-12-27'
    })
    expect(getWeekBounds('2026-12-27', 'sunday')).toEqual({
      start: '2026-12-27',
      end: '2027-01-02'
    })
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
    expect(computeRirAdjustedE1RM(100, 8, 2)).toBeCloseTo(133.3, 1)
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

describe('gym-calc: fractional weekly muscle volume & week boundaries', () => {
  const map = exerciseMap()

  it('counts working/failure at 1.0/0.5, drop at 0.5/0.25, and excludes warmup/unchecked/planned', () => {
    const profile = createDefaultProfile('hypertrophy', 'kg')
    const completedSession = makeSession({
      id: 'wk-mon',
      date: '2026-12-28',
      status: 'completed',
      exercises: [
        {
          id: 'wex-1',
          exerciseId: 'barbell-bench-press', // primary: chest; secondary: shoulders_front, triceps
          exerciseNameSnapshot: 'Barbell Bench Press',
          sets: [
            makeSet({ id: 's1', type: 'warmup', weight: 40, reps: 10, completed: true }),
            makeSet({ id: 's2', type: 'working', weight: 80, reps: 10, completed: true }),
            makeSet({ id: 's3', type: 'failure', weight: 80, reps: 9, completed: true }),
            makeSet({ id: 's4', type: 'drop', weight: 60, reps: 12, completed: true }),
            makeSet({ id: 's5', type: 'working', weight: 80, reps: 8, completed: false })
          ]
        }
      ]
    })
    const plannedSession = makeSession({
      id: 'wk-tue',
      date: '2026-12-29',
      status: 'planned',
      exercises: completedSession.exercises
    })

    const vol = computeWeeklyMuscleVolume([completedSession, plannedSession], map, profile, '2026-12-28')
    const chest = vol.find((v) => v.muscle === 'chest')!
    const triceps = vol.find((v) => v.muscle === 'triceps')!

    expect(chest.directSets).toBe(2.5)
    expect(chest.indirectSets).toBe(0)
    expect(chest.sets).toBe(2.5)
    expect(chest.status).toBe('under')

    expect(triceps.directSets).toBe(0)
    expect(triceps.indirectSets).toBe(1.25)
    expect(triceps.sets).toBe(1.25)
  })

  it('respects weekStartsOn monday vs sunday for Sunday workouts', () => {
    const sundaySession = makeSession({
      id: 'wk-sun',
      date: '2026-12-27', // Sunday
      status: 'completed',
      exercises: [
        {
          id: 'wex-1',
          exerciseId: 'barbell-bench-press',
          exerciseNameSnapshot: 'Barbell Bench Press',
          sets: [makeSet({ id: 's1', type: 'working', weight: 80, reps: 10, completed: true })]
        }
      ]
    })
    const monProfile = { ...createDefaultProfile('hypertrophy', 'kg'), weekStartsOn: 'monday' as const }
    const sunProfile = { ...createDefaultProfile('hypertrophy', 'kg'), weekStartsOn: 'sunday' as const }

    // Reference date 2026-12-28 (Monday): under Monday-start, Dec 27 is LAST week; under Sunday-start, Dec 27 is THIS week.
    const monVol = computeWeeklyMuscleVolume([sundaySession], map, monProfile, '2026-12-28')
    const sunVol = computeWeeklyMuscleVolume([sundaySession], map, sunProfile, '2026-12-28')
    expect(monVol.find((v) => v.muscle === 'chest')!.sets).toBe(0)
    expect(sunVol.find((v) => v.muscle === 'chest')!.sets).toBe(1)
  })

  it('computes planned weekly volume for a TrainingProgram', () => {
    const profile = createDefaultProfile('hypertrophy', 'kg')
    const program: TrainingProgram = {
      version: 1,
      id: 'prog-1',
      slug: 'ul',
      name: 'Upper Lower',
      objective: 'hypertrophy',
      status: 'active',
      weeksCount: 6,
      deloadWeek: 6,
      startDate: '2026-12-07',
      progressionModel: 'double_progression',
      days: [
        {
          id: 'day-1',
          name: 'Upper A',
          weekday: 1,
          exercises: [
            {
              id: 'slot-1',
              exerciseId: 'barbell-bench-press',
              targetSets: 4,
              repRangeMin: 8,
              repRangeMax: 12,
              targetRir: 2,
              restSec: 120
            }
          ]
        }
      ],
      createdAt: '2026-12-07T00:00:00.000Z',
      updatedAt: '2026-12-07T00:00:00.000Z'
    }
    const vol = computeProgramWeeklyVolume(program, map, profile)
    expect(vol.find((v) => v.muscle === 'chest')!.sets).toBe(4)
    expect(vol.find((v) => v.muscle === 'triceps')!.sets).toBe(2)
  })
})

describe('gym-calc: progression suggestions across all 4 models, deload, assisted, and mixed units', () => {
  const map = exerciseMap()
  const profile = createDefaultProfile('hypertrophy', 'kg')
  const bench = map.get('barbell-bench-press')!
  const assistedPullUp = map.get('assisted-pull-up')!

  it('double_progression: increase_load when all working sets hit repRangeMax, increase_reps in range, hold below min', () => {
    const hitCeiling = computeProgressionSuggestion({
      exercise: bench,
      previousSets: [
        makeSet({ weight: 80, reps: 12, rir: 2 }),
        makeSet({ weight: 80, reps: 12, rir: 2 })
      ],
      previousUnit: 'kg',
      targetUnit: 'kg',
      repRangeMin: 8,
      repRangeMax: 12,
      targetRir: 2,
      progressionModel: 'double_progression',
      profile
    })
    expect(hitCeiling.action).toBe('increase_load')
    expect(hitCeiling.suggestedWeight).toBe(82.5)
    expect(hitCeiling.suggestedReps).toBe(8)

    const inRange = computeProgressionSuggestion({
      exercise: bench,
      previousSets: [
        makeSet({ weight: 80, reps: 11, rir: 2 }),
        makeSet({ weight: 80, reps: 9, rir: 2 })
      ],
      previousUnit: 'kg',
      targetUnit: 'kg',
      repRangeMin: 8,
      repRangeMax: 12,
      targetRir: 2,
      progressionModel: 'double_progression',
      profile
    })
    expect(inRange.action).toBe('increase_reps')
    expect(inRange.suggestedWeight).toBe(80)
    expect(inRange.suggestedReps).toBe(10)

    const belowMin = computeProgressionSuggestion({
      exercise: bench,
      previousSets: [
        makeSet({ weight: 85, reps: 6, rir: 1 }),
        makeSet({ weight: 85, reps: 6, rir: 0 })
      ],
      previousUnit: 'kg',
      targetUnit: 'kg',
      repRangeMin: 8,
      repRangeMax: 12,
      targetRir: 2,
      progressionModel: 'double_progression',
      profile
    })
    expect(belowMin.action).toBe('hold')
    expect(belowMin.suggestedWeight).toBe(85)
  })

  it('supports linear_load, rpe_based, custom, deload, baseline, assisted reduction, and mixed units', () => {
    const linear = computeProgressionSuggestion({
      exercise: bench,
      previousSets: [
        makeSet({ weight: 100, reps: 5, rir: 2 }),
        makeSet({ weight: 100, reps: 5, rir: 2 })
      ],
      previousUnit: 'kg',
      targetUnit: 'kg',
      repRangeMin: 5,
      repRangeMax: 8,
      targetRir: 2,
      progressionModel: 'linear_load',
      profile
    })
    expect(linear.action).toBe('increase_load')
    expect(linear.suggestedWeight).toBe(102.5)

    const rpeEasy = computeProgressionSuggestion({
      exercise: bench,
      previousSets: [makeSet({ weight: 80, reps: 8, rir: 3.5 })],
      previousUnit: 'kg',
      targetUnit: 'kg',
      repRangeMin: 8,
      repRangeMax: 12,
      targetRir: 2,
      progressionModel: 'rpe_based',
      profile
    })
    expect(rpeEasy.action).toBe('increase_load')

    const rpeHard = computeProgressionSuggestion({
      exercise: bench,
      previousSets: [makeSet({ weight: 80, reps: 8, rir: 0.5 })],
      previousUnit: 'kg',
      targetUnit: 'kg',
      repRangeMin: 8,
      repRangeMax: 12,
      targetRir: 2,
      progressionModel: 'rpe_based',
      profile
    })
    expect(rpeHard.action).toBe('hold')

    const custom = computeProgressionSuggestion({
      exercise: bench,
      previousSets: [makeSet({ weight: 80, reps: 10, rir: 2 })],
      previousUnit: 'kg',
      targetUnit: 'kg',
      repRangeMin: 8,
      repRangeMax: 12,
      targetRir: 2,
      progressionModel: 'custom',
      profile
    })
    expect(custom.action).toBe('custom')

    const deload = computeProgressionSuggestion({
      exercise: bench,
      previousSets: [makeSet({ weight: 100, reps: 10, rir: 2 })],
      previousUnit: 'kg',
      targetUnit: 'kg',
      repRangeMin: 8,
      repRangeMax: 12,
      targetRir: 2,
      progressionModel: 'double_progression',
      isDeload: true,
      profile
    })
    expect(deload.action).toBe('deload')
    expect(deload.suggestedWeight).toBeCloseTo(85, 0)

    const baseline = computeProgressionSuggestion({
      exercise: bench,
      previousSets: null,
      previousUnit: null,
      targetUnit: 'kg',
      repRangeMin: 8,
      repRangeMax: 12,
      targetRir: 2,
      progressionModel: 'double_progression',
      profile
    })
    expect(baseline.action).toBe('baseline')

    // Assisted exercise picks hardest (lowest assistance) set and reduces counterweight
    const assistedUp = computeProgressionSuggestion({
      exercise: assistedPullUp,
      previousSets: [
        makeSet({ weight: 15, reps: 12, rir: 2 }),
        makeSet({ weight: 25, reps: 12, rir: 2 })
      ],
      previousUnit: 'kg',
      targetUnit: 'kg',
      repRangeMin: 8,
      repRangeMax: 12,
      targetRir: 2,
      progressionModel: 'double_progression',
      profile
    })
    expect(assistedUp.action).toBe('increase_load')
    expect(assistedUp.suggestedWeight).toBe(12.5)

    // Assisted deload increases assistance meaningfully from the hardest set
    const assistedDeload = computeProgressionSuggestion({
      exercise: assistedPullUp,
      previousSets: [
        makeSet({ weight: 15, reps: 10, rir: 2 }),
        makeSet({ weight: 25, reps: 10, rir: 2 })
      ],
      previousUnit: 'kg',
      targetUnit: 'kg',
      repRangeMin: 8,
      repRangeMax: 12,
      targetRir: 2,
      progressionModel: 'double_progression',
      isDeload: true,
      profile
    })
    expect(assistedDeload.action).toBe('deload')
    expect(assistedDeload.suggestedWeight).toBeGreaterThanOrEqual(20)

    // Mixed units: previous session in lb (176.37 lb ≈ 80 kg), target in kg
    const mixed = computeProgressionSuggestion({
      exercise: bench,
      previousSets: [makeSet({ weight: 176.37, reps: 12, rir: 2 })],
      previousUnit: 'lb',
      targetUnit: 'kg',
      repRangeMin: 8,
      repRangeMax: 12,
      targetRir: 2,
      progressionModel: 'double_progression',
      profile
    })
    expect(mixed.action).toBe('increase_load')
    expect(mixed.suggestedWeight).toBeCloseTo(82.5, 1)
  })
})

describe('gym-calc: dynamic PRs, session stats, and body weight / measurement trends', () => {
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
    expect(stats.musclesHit).toContain('chest')
  })

  it('computes 7-day rolling body weight trend, weekly rate status, and measurement deltas', () => {
    const profile = {
      ...createDefaultProfile('hypertrophy', 'kg'),
      targetBodyWeight: 78,
      targetWeeklyWeightChange: 0.25
    }
    const metrics: BodyMetricEntry[] = [
      {
        date: '2026-12-09',
        bodyWeight: 73.6,
        weightUnit: 'kg',
        measurements: { unit: 'cm', chest: 99, waist: 80, rightArm: 36.5 },
        updatedAt: '2026-12-09T08:00:00.000Z'
      },
      {
        date: '2026-12-16',
        bodyWeight: 73.85,
        weightUnit: 'kg',
        updatedAt: '2026-12-16T08:00:00.000Z'
      },
      {
        date: '2026-12-23',
        bodyWeight: 74.1,
        weightUnit: 'kg',
        updatedAt: '2026-12-23T08:00:00.000Z'
      },
      {
        date: '2026-12-30',
        bodyWeight: 74.35,
        weightUnit: 'kg',
        measurements: { unit: 'cm', chest: 100.5, waist: 80.2, rightArm: 37.1 },
        updatedAt: '2026-12-30T08:00:00.000Z'
      }
    ]

    expect(findNearestBodyWeight(metrics, '2026-12-20', 'kg')).toBeCloseTo(73.85, 2)

    const trend = computeBodyWeightTrend(metrics, profile)
    expect(trend.latestWeight).toBe(74.35)
    expect(trend.weeklyRate).toBeCloseTo(0.25, 1)
    expect(trend.status).toBe('on_track')
    expect(trend.points.length).toBe(4)

    const deltas = computeMeasurementDeltas(metrics, 'cm')
    const chestDelta = deltas.find((d) => d.key === 'chest')!
    expect(chestDelta.latestValue).toBe(100.5)
    expect(chestDelta.delta).toBeCloseTo(1.5, 1)
  })
})
