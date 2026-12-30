import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GymNotFoundError, GymStore, GymValidationError } from '../src/main/store'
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
  it('returns default settings and built-in catalog on empty vault without creating any files on disk', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)

    const settings = store.getSettings()
    expect(settings.weightUnit).toBe('kg')
    expect(settings.lengthUnit).toBe('cm')

    const exercises = store.listExercises()
    expect(exercises.length).toBeGreaterThanOrEqual(50)

    const day = store.getWorkoutDay('2026-12-30')
    expect(day.sessions).toEqual([])

    const snapshots = store.listSnapshots()
    expect(snapshots).toEqual([])

    const snapshot = store.getSnapshot()
    expect(snapshot.workoutDates).toEqual([])
    expect(snapshot.programs).toEqual([])
    expect(snapshot.snapshots).toEqual([])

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

describe('GymStore: settings persistence', () => {
  it('updates and persists weightUnit and lengthUnit cleanly', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)

    const updated = store.updateSettings({ weightUnit: 'lb', lengthUnit: 'in' })
    expect(updated.weightUnit).toBe('lb')
    expect(updated.lengthUnit).toBe('in')

    const reloaded = new GymStore(vault).getSettings()
    expect(reloaded.weightUnit).toBe('lb')
    expect(reloaded.lengthUnit).toBe('in')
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

  it('attaches, reads, preserves across edits, replaces, rejects unsafe paths/SVG, and deletes exercise images', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)
    const pngBase64 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

    // Attach to built-in exercise via base64
    const attached = store.setExerciseImage('barbell-bench-press', {
      filename: 'bench.png',
      base64: pngBase64
    })
    expect(attached.imagePath).toBe('exercise-images/barbell-bench-press.png')
    expect(attached.mimeType).toBe('image/png')

    // Preserved across updateExercise on built-in
    const edited = store.updateExercise('barbell-bench-press', { notes: 'Pause on chest' })
    expect(edited.imagePath).toBe('exercise-images/barbell-bench-press.png')

    // Read returns safe data URL
    const read = store.readExerciseImage('barbell-bench-press')
    expect(read?.dataUrl).toMatch(/^data:image\/png;base64,/)

    // Replace with .jpg removes old .png
    const jpgPath = path.join(vault, 'bench.jpg')
    fs.writeFileSync(jpgPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]))
    const replaced = store.setExerciseImage('barbell-bench-press', { sourcePath: 'bench.jpg' })
    expect(replaced.imagePath).toBe('exercise-images/barbell-bench-press.jpg')
    expect(
      fs.existsSync(path.join(vault, GYM_REL_ROOT, 'exercise-images', 'barbell-bench-press.png'))
    ).toBe(false)

    // Reject SVG and .pi/ sourcePath
    expect(() =>
      store.setExerciseImage('barbell-bench-press', {
        filename: 'bad.svg',
        base64: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='
      })
    ).toThrow(GymValidationError)
    expect(() =>
      store.setExerciseImage('barbell-bench-press', {
        sourcePath: '.pi/piframe-extension-data/piframe-gym/exercise-images/barbell-bench-press.jpg'
      })
    ).toThrow(GymValidationError)

    // Delete image removes file and clears imagePath
    const delImg = store.deleteExerciseImage('barbell-bench-press')
    expect(delImg.deleted).toBe(true)
    expect(delImg.exercise.imagePath).toBeUndefined()
    expect(store.readExerciseImage('barbell-bench-press')).toBeNull()
  })
})

describe('GymStore: simplified programs, single-active invariant, start & schedule week', () => {
  it('enforces single active program, starts workouts with 1 blank set per exercise, and deduplicates schedule week', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)

    const progA = store.createProgram({
      name: 'Upper / Lower',
      status: 'active',
      days: [
        {
          name: 'Upper A',
          weekday: 1, // Monday
          exercises: [{ exerciseId: 'barbell-bench-press' }, { exerciseId: 'pull-up' }]
        },
        {
          name: 'Lower A',
          weekday: 2, // Tuesday
          exercises: [{ exerciseId: 'barbell-back-squat' }]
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
          exercises: [{ exerciseId: 'barbell-bench-press' }]
        }
      ]
    })

    expect(store.getProgram(progA.id).status).toBe('draft')
    expect(store.getProgram(progB.id).status).toBe('active')

    // Start workout from progA -> 1 blank set per exercise (weight: 0, reps: 0, completed: false)
    const started = store.startProgramWorkout({
      programId: progA.id,
      programDayId: progA.days[0].id,
      date: '2026-12-07'
    })
    expect(started.session.exercises.length).toBe(2)
    expect(started.session.exercises[0].sets.length).toBe(1)
    expect(started.session.exercises[0].sets[0].weight).toBe(0)
    expect(started.session.exercises[0].sets[0].reps).toBe(0)
    expect(started.session.exercises[0].sets[0].completed).toBe(false)

    // Schedule week starting 2026-12-07: Monday already scheduled, Tuesday should be created
    const sched1 = store.scheduleProgramWeek({
      programId: progA.id,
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
      exercises: [{ exerciseId: 'barbell-bench-press', sets: [{ weight: 80, reps: 10 }] }]
    })
    const w2 = store.createWorkout({
      date: '2026-12-15',
      title: 'Bench PR',
      status: 'completed',
      exercises: [{ exerciseId: 'barbell-bench-press', sets: [{ weight: 90, reps: 8 }] }]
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

describe('GymStore: progress snapshots CRUD, timestamp ordering & filtering', () => {
  it('creates, sorts chronologically, updates, filters, and deletes timestamped snapshots', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)

    const s1 = store.createSnapshot({
      recordedAt: '2026-12-20T08:00',
      weight: 74.0,
      measurements: { unit: 'cm', chest: 100, waist: 80.5 },
      customMetrics: [{ label: 'Resting HR', value: 58, unit: 'bpm' }],
      notes: 'Morning fasted'
    })
    const s2 = store.createSnapshot({
      recordedAt: '2026-12-20T19:30',
      weight: 74.8,
      notes: 'Post-workout evening'
    })
    const s3 = store.createSnapshot({
      recordedAt: '2026-12-15T07:45',
      weight: 73.5,
      bodyFatPct: 14.4
    })

    const all = store.listSnapshots()
    expect(all.map((s) => s.id)).toEqual([s3.id, s1.id, s2.id])

    const filtered = store.listSnapshots({ startDate: '2026-12-18', endDate: '2026-12-21' })
    expect(filtered.map((s) => s.id)).toEqual([s1.id, s2.id])

    const updated = store.updateSnapshot(s1.id, {
      weight: 74.1,
      measurements: { unit: 'cm', chest: 101 }
    })
    expect(updated.weight).toBe(74.1)
    expect(updated.measurements?.chest).toBe(101)

    const del = store.deleteSnapshot(s3.id)
    expect(del).toEqual({ deleted: true, id: s3.id })
    expect(store.listSnapshots().length).toBe(2)

    expect(() =>
      store.createSnapshot({ recordedAt: 'bad-timestamp', weight: 75 })
    ).toThrow(GymValidationError)
  })
})

describe('GymStore: regression tests (template bodyweight/timed sets & validation)', () => {
  it('does not auto-complete untouched bodyweight/timed template sets on completeWorkout', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)

    const prog = store.createProgram({
      name: 'Mixed Load Modes',
      status: 'active',
      days: [
        {
          name: 'Full',
          exercises: [
            { exerciseId: 'barbell-bench-press' },
            { exerciseId: 'pull-up' },
            { exerciseId: 'plank' }
          ]
        }
      ]
    })

    const started = store.startProgramWorkout({
      programId: prog.id,
      programDayId: prog.days[0].id,
      date: '2026-12-30'
    })

    const updatedEx = started.session.exercises.map((e, idx) =>
      idx === 0
        ? { ...e, sets: e.sets.map((s) => ({ ...s, weight: 80, reps: 10 })) }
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

  it('validates durationMin and notes in createWorkout', () => {
    const vault = makeTempVault()
    const store = new GymStore(vault)

    expect(() =>
      store.createWorkout({ date: '2026-12-30', title: 'Bad Dur', durationMin: -5 })
    ).toThrow(GymValidationError)
    expect(() =>
      store.createWorkout({
        date: '2026-12-30',
        title: 'Bad Notes',
        notes: 123 as unknown as string
      })
    ).toThrow(GymValidationError)
  })
})
