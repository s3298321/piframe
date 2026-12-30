import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  GymNotFoundError,
  GymStore,
  GymValidationError
} from '../src/main/store'
import { GYM_REL_ROOT } from '../src/shared/types'

const tempDirs: string[] = []

function makeTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-gym-store-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('GymStore: lazy empty vault & path safety', () => {
  it('returns default profile and built-in catalog on empty vault without creating any files on disk', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)

    const profile = store.getProfile()
    expect(profile.objective).toBe('hypertrophy')
    expect(profile.weightUnit).toBe('kg')

    const exercises = store.listExercises()
    expect(exercises.length).toBeGreaterThanOrEqual(50)

    const day = store.getWorkoutDay('2026-12-30')
    expect(day.sessions).toEqual([])
    expect(day.metrics).toBeNull()

    const progress = store.getProgressSummary('2026-12-30')
    expect(progress.sessionsCompletedThisWeek).toBe(0)

    const snapshot = store.getSnapshot()
    expect(snapshot.workoutDates).toEqual([])
    expect(snapshot.programs).toEqual([])

    expect(fs.existsSync(path.join(vault, '.pi'))).toBe(false)
    expect(fs.existsSync(path.join(vault, GYM_REL_ROOT))).toBe(false)
  })

  it('blocks invalid dates, traversal attempts, and escaping symlinks', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)

    expect(() => store.getWorkoutDay('../etc/passwd')).toThrow(GymValidationError)
    expect(() => store.getWorkoutDay('2026-02-30')).toThrow(GymValidationError)
    expect(() => store.getProgram('../escape')).toThrow(GymNotFoundError)

    // Escaping symlink inside root
    const outside = makeTempVault()
    const gymDir = path.join(vault, GYM_REL_ROOT)
    fs.mkdirSync(gymDir, { recursive: true })
    fs.symlinkSync(outside, path.join(gymDir, 'workouts'))

    expect(() =>
      store.createWorkout({
        date: '2026-12-30',
        title: 'Push',
        exercises: []
      })
    ).toThrow(GymValidationError)
  })
})

describe('GymStore: profile unit switching & presets', () => {
  it('auto-converts targets and snaps default increments when switching kg -> lb', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)

    store.updateProfile({
      targetBodyWeight: 78,
      targetWeeklyWeightChange: 0.25
    })

    const switched = store.updateProfile({ weightUnit: 'lb' })
    expect(switched.weightUnit).toBe('lb')
    expect(switched.targetBodyWeight).toBeCloseTo(172.0, 1)
    expect(switched.targetWeeklyWeightChange).toBeCloseTo(0.55, 2)
    expect(switched.defaultLoadIncrements).toEqual({
      barbell: 5,
      dumbbell: 5,
      machine: 5,
      cable: 5,
      other: 5
    })

    // Explicit caller override is preserved
    const explicit = store.updateProfile({
      weightUnit: 'kg',
      targetBodyWeight: 80,
      defaultLoadIncrements: { barbell: 1.25 }
    })
    expect(explicit.targetBodyWeight).toBe(80)
    expect(explicit.defaultLoadIncrements.barbell).toBe(1.25)
  })

  it('applies objective preset defaults only when requested', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)
    const cut = store.updateProfile({
      objective: 'cut',
      applyObjectivePresetDefaults: true
    })
    expect(cut.objective).toBe('cut')
    expect(cut.targetWeeklyWeightChange).toBe(-0.5)
    expect(cut.volumeLandmarks.chest).toEqual({ min: 8, max: 14 })
  })
})

describe('GymStore: exercise CRUD & archive-on-referenced-delete', () => {
  it('hard-deletes unreferenced custom exercises and archives referenced or built-in exercises', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)

    const custom1 = store.createExercise({
      name: 'Pendulum Squat',
      primaryMuscles: ['quads'],
      secondaryMuscles: ['glutes'],
      equipment: 'machine',
      movementPattern: 'squat'
    })
    expect(store.getExercise(custom1.id).name).toBe('Pendulum Squat')

    // Unreferenced custom hard-deletes
    const delUnref = store.deleteExercise(custom1.id)
    expect(delUnref).toEqual({ deleted: true, archived: false })
    expect(() => store.getExercise(custom1.id)).toThrow(GymNotFoundError)

    // Referenced custom archives instead of breaking history
    const custom2 = store.createExercise({
      name: 'Belt Squat',
      primaryMuscles: ['quads'],
      equipment: 'machine',
      movementPattern: 'squat'
    })
    store.createWorkout({
      date: '2026-12-28',
      title: 'Legs',
      status: 'completed',
      exercises: [
        {
          exerciseId: custom2.id,
          sets: [{ weight: 100, reps: 10 }]
        }
      ]
    })
    const delRef = store.deleteExercise(custom2.id)
    expect(delRef.archived).toBe(true)
    expect(store.listExercises().some((e) => e.id === custom2.id)).toBe(false)
    expect(store.listExercises({ includeArchived: true }).some((e) => e.id === custom2.id)).toBe(
      true
    )

    // Built-in delete archives cleanly
    const delBuiltIn = store.deleteExercise('barbell-bench-press')
    expect(delBuiltIn.archived).toBe(true)
    expect(store.getExercise('barbell-bench-press').archived).toBe(true)
  })
})

describe('GymStore: programs, single-active invariant, start & schedule week', () => {
  it('enforces single active program, instantiates deload sets, derives mesocycleWeek, and deduplicates schedule week', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)

    const progA = store.createProgram({
      name: 'Upper / Lower',
      objective: 'hypertrophy',
      status: 'active',
      weeksCount: 6,
      deloadWeek: 6,
      startDate: '2026-12-07',
      progressionModel: 'double_progression',
      days: [
        {
          name: 'Upper A',
          weekday: 1, // Monday
          exercises: [
            {
              exerciseId: 'barbell-bench-press',
              targetSets: 4,
              repRangeMin: 8,
              repRangeMax: 12,
              targetRir: 2,
              restSec: 120
            }
          ]
        },
        {
          name: 'Lower A',
          weekday: 2, // Tuesday
          exercises: [
            {
              exerciseId: 'barbell-back-squat',
              targetSets: 3,
              repRangeMin: 6,
              repRangeMax: 10,
              targetRir: 2,
              restSec: 180
            }
          ]
        }
      ]
    })

    const progB = store.createProgram({
      name: 'PPL',
      status: 'active',
      days: [
        {
          name: 'Push',
          weekday: 1,
          exercises: [
            {
              exerciseId: 'barbell-bench-press',
              targetSets: 3,
              repRangeMin: 8,
              repRangeMax: 12
            }
          ]
        }
      ]
    })

    expect(store.getProgram(progA.program.id).program.status).toBe('draft')
    expect(store.getProgram(progB.program.id).program.status).toBe('active')

    // Start normal week 1 day from progA (startDate 2026-12-07)
    const normalWk = store.startProgramWorkout({
      programId: progA.program.id,
      programDayId: progA.program.days[0].id,
      date: '2026-12-07'
    })
    expect(normalWk.session.mesocycleWeek).toBe(1)
    expect(normalWk.session.isDeload).toBe(false)
    expect(normalWk.session.exercises[0].sets.length).toBe(4)
    expect(normalWk.session.exercises[0].sets[0].weight).toBe(0)
    expect(normalWk.session.exercises[0].sets[0].reps).toBe(0)
    expect(normalWk.session.exercises[0].sets[0].completed).toBe(false)

    // Deload week (week 6 starts 2026-12-07 + 35d = 2027-01-11): ~60% of 4 sets = 2 sets
    const deloadWk = store.startProgramWorkout({
      programId: progA.program.id,
      programDayId: progA.program.days[0].id,
      date: '2027-01-11'
    })
    expect(deloadWk.session.mesocycleWeek).toBe(6)
    expect(deloadWk.session.isDeload).toBe(true)
    expect(deloadWk.session.exercises[0].sets.length).toBe(2)

    // Past weeksCount (week 7 = 2027-01-18) yields mesocycleWeek: null
    const postMeso = store.startProgramWorkout({
      programId: progA.program.id,
      programDayId: progA.program.days[0].id,
      date: '2027-01-18'
    })
    expect(postMeso.session.mesocycleWeek).toBeNull()

    // Schedule week starting 2026-12-07: Monday already scheduled, Tuesday should be created
    const sched1 = store.scheduleProgramWeek({
      programId: progA.program.id,
      weekStartDate: '2026-12-07'
    })
    expect(sched1.created.map((s) => s.date)).toEqual(['2026-12-08'])
    expect(sched1.skippedDates).toEqual(['2026-12-07'])
  })
})

describe('GymStore: workouts, completeWorkout unchecked modes, date moves & PR reversion', () => {
  it('defaults omitted set.completed to true on one-shot completed creation and handles unchecked modes accurately', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)

    const oneShot = store.createWorkout({
      date: '2026-12-20',
      title: 'Push',
      status: 'completed',
      exercises: [
        {
          exerciseId: 'barbell-bench-press',
          sets: [
            { weight: 80, reps: 10 },
            { weight: 80, reps: 10 }
          ]
        }
      ]
    })
    expect(oneShot.session.exercises[0].sets.every((s) => s.completed)).toBe(true)

    // Case 1: batch post-workout entry (0 sets checked) + 1 blank placeholder row
    const batchPlanned = store.createWorkout({
      date: '2026-12-22',
      title: 'Push Batch',
      status: 'planned',
      exercises: [
        {
          exerciseId: 'barbell-bench-press',
          sets: [
            { weight: 82.5, reps: 10, completed: false },
            { weight: 82.5, reps: 9, completed: false },
            { weight: 0, reps: 0, completed: false }
          ]
        }
      ]
    })
    const batchDone = store.completeWorkout('2026-12-22', batchPlanned.session.id, {
      uncheckedMode: 'auto'
    })
    expect(batchDone.session.exercises[0].sets.map((s) => s.completed)).toEqual([
      true,
      true,
      false
    ])

    // Case 2: selectively checked (2 checked, 1 unchecked filled) -> auto keeps 3rd unchecked
    const partialPlanned = store.createWorkout({
      date: '2026-12-24',
      title: 'Push Partial',
      status: 'planned',
      exercises: [
        {
          exerciseId: 'barbell-bench-press',
          sets: [
            { weight: 85, reps: 8, completed: true },
            { weight: 85, reps: 8, completed: true },
            { weight: 85, reps: 8, completed: false }
          ]
        }
      ]
    })
    const partialDone = store.completeWorkout('2026-12-24', partialPlanned.session.id, {
      uncheckedMode: 'auto'
    })
    expect(partialDone.session.exercises[0].sets.map((s) => s.completed)).toEqual([
      true,
      true,
      false
    ])

    // Reopen and complete with complete_filled -> all 3 marked completed
    store.reopenWorkout('2026-12-24', partialPlanned.session.id)
    const filledDone = store.completeWorkout('2026-12-24', partialPlanned.session.id, {
      uncheckedMode: 'complete_filled'
    })
    expect(filledDone.session.exercises[0].sets.map((s) => s.completed)).toEqual([true, true, true])
  })

  it('moves workout across dates, cleans empty day file, and dynamically reverts PR on delete', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)

    const w1 = store.createWorkout({
      date: '2026-12-10',
      title: 'Bench Base',
      status: 'completed',
      exercises: [
        { exerciseId: 'barbell-bench-press', sets: [{ weight: 80, reps: 10 }] } // e1RM 106.7
      ]
    })
    const w2 = store.createWorkout({
      date: '2026-12-15',
      title: 'Bench PR',
      status: 'completed',
      exercises: [
        { exerciseId: 'barbell-bench-press', sets: [{ weight: 90, reps: 8 }] } // e1RM 114
      ]
    })

    // Move w2 from 2026-12-15 -> 2026-12-16
    const moved = store.updateWorkout('2026-12-15', w2.session.id, { newDate: '2026-12-16' })
    expect(moved.session.date).toBe('2026-12-16')
    expect(fs.existsSync(path.join(vault, GYM_REL_ROOT, 'workouts', '2026-12-15.json'))).toBe(false)
    expect(store.getExerciseHistory('barbell-bench-press').prs.bestE1RM?.value).toBe(114)

    // Delete PR workout -> PR reverts to w1 (106.7)
    store.deleteWorkout('2026-12-16', w2.session.id)
    expect(w1.session.id).toBeTruthy()
    const histAfter = store.getExerciseHistory('barbell-bench-press')
    expect(histAfter.prs.bestE1RM?.value).toBeCloseTo(106.7, 1)
    expect(histAfter.prs.bestE1RM?.date).toBe('2026-12-10')
  })
})

describe('GymStore: body metrics sorting, partial merge & delete', () => {
  it('upserts chronologically, merges partial updates, and deletes cleanly', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)

    store.upsertBodyMetrics({ date: '2026-12-20', bodyWeight: 74.0 })
    store.upsertBodyMetrics({ date: '2026-12-18', bodyWeight: 73.7 })
    store.upsertBodyMetrics({
      date: '2026-12-20',
      readiness: { sleepHours: 8, energy: 4 },
      measurements: { unit: 'cm', chest: 100 }
    })

    const list = store.listBodyMetrics()
    expect(list.map((m) => m.date)).toEqual(['2026-12-18', '2026-12-20'])
    expect(list[1].bodyWeight).toBe(74.0)
    expect(list[1].readiness?.sleepHours).toBe(8)
    expect(list[1].measurements?.chest).toBe(100)

    const del = store.deleteBodyMetrics('2026-12-18')
    expect(del).toEqual({ deleted: true, date: '2026-12-18' })
    expect(store.listBodyMetrics().length).toBe(1)
  })
})

describe('GymStore: review regression tests (template bodyweight/timed sets, validation, perHand PR detail)', () => {
  it('does not auto-complete untouched bodyweight/assisted/timed template sets on completeWorkout', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)

    const prog = store.createProgram({
      name: 'Mixed Load Modes',
      status: 'active',
      days: [
        {
          name: 'Full',
          exercises: [
            { exerciseId: 'barbell-bench-press', targetSets: 2, repRangeMin: 8, repRangeMax: 12 },
            { exerciseId: 'pull-up', targetSets: 2, repRangeMin: 6, repRangeMax: 10 },
            { exerciseId: 'plank', targetSets: 2, repRangeMin: 45, repRangeMax: 60 }
          ]
        }
      ]
    })

    const started = store.startProgramWorkout({
      programId: prog.program.id,
      programDayId: prog.program.days[0].id,
      date: '2026-12-30'
    })

    // User fills only Bench Press sets and leaves Pull-Up + Plank untouched
    const updatedEx = started.session.exercises.map((e, idx) =>
      idx === 0
        ? {
            ...e,
            sets: e.sets.map((s) => ({ ...s, weight: 80, reps: 10 }))
          }
        : e
    )
    store.updateWorkout('2026-12-30', started.session.id, { exercises: updatedEx })

    const completed = store.completeWorkout('2026-12-30', started.session.id, {
      uncheckedMode: 'auto'
    })
    expect(completed.session.exercises[0].sets.every((s) => s.completed)).toBe(true)
    expect(completed.session.exercises[1].sets.every((s) => !s.completed)).toBe(true)
    expect(completed.session.exercises[2].sets.every((s) => !s.completed)).toBe(true)
  })

  it('validates durationMin, sessionRpe, and notes in createWorkout/updateWorkout and labels perHand PR details with 2x', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)

    expect(() =>
      store.createWorkout({ date: '2026-12-30', title: 'Bad Dur', durationMin: -5 })
    ).toThrow(GymValidationError)
    expect(() =>
      store.createWorkout({ date: '2026-12-30', title: 'Bad RPE', sessionRpe: 12 })
    ).toThrow(GymValidationError)
    expect(() =>
      store.createWorkout({
        date: '2026-12-30',
        title: 'Bad Notes',
        notes: 123 as unknown as string
      })
    ).toThrow(GymValidationError)

    store.createWorkout({
      date: '2026-12-30',
      title: 'DB Press',
      status: 'completed',
      exercises: [
        {
          exerciseId: 'incline-dumbbell-press',
          sets: [{ weight: 30, reps: 10 }]
        }
      ]
    })
    const summary = store.getProgressSummary('2026-12-30')
    const dbPr = summary.recentPRs.find((r) => r.exerciseId === 'incline-dumbbell-press')
    expect(dbPr?.detail).toContain('2 × 30')
  })
})
