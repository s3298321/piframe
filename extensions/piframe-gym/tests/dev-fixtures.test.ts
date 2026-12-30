import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { GymStore } from '../src/main/store'
import { MUSCLE_GROUPS } from '../src/shared/types'

const FIXTURE_VAULT = path.resolve(import.meta.dirname, '..', 'dev-fixtures', 'vault')

describe('piframe-gym dev-fixtures vault', () => {
  it('loads realistic hypertrophy mass-gain fixtures cleanly with valid references, progression, and analytics', () => {
    const store = new GymStore(FIXTURE_VAULT)
    const snapshot = store.getSnapshot()

    expect(snapshot.profile.objective).toBe('hypertrophy')
    expect(snapshot.profile.weightUnit).toBe('kg')
    expect(snapshot.profile.targetBodyWeight).toBe(78)

    const activePrograms = snapshot.programs.filter((p) => p.program.status === 'active')
    const draftPrograms = snapshot.programs.filter((p) => p.program.status === 'draft')
    expect(activePrograms.length).toBe(1)
    expect(activePrograms[0].program.name).toBe('Upper / Lower Hypertrophy')
    expect(draftPrograms.length).toBe(1)
    expect(draftPrograms[0].program.name).toBe('Push / Pull / Legs')

    const validExerciseIds = new Set(
      store.listExercises({ includeArchived: true }).map((e) => e.id)
    )

    for (const { program } of snapshot.programs) {
      for (const day of program.days) {
        for (const slot of day.exercises) {
          expect(validExerciseIds.has(slot.exerciseId), `Unknown exercise ${slot.exerciseId}`).toBe(
            true
          )
        }
      }
    }

    const workouts = store.listWorkoutRange({
      startDate: '2026-12-01',
      endDate: '2026-12-31'
    })
    const completed = workouts.filter((w) => w.status === 'completed')
    const planned = workouts.filter((w) => w.status === 'planned')
    expect(completed.length).toBeGreaterThanOrEqual(10)
    expect(planned.length).toBeGreaterThanOrEqual(1)

    for (const w of workouts) {
      for (const ex of w.exercises) {
        expect(validExerciseIds.has(ex.exerciseId), `Unknown workout exercise ${ex.exerciseId}`).toBe(
          true
        )
      }
    }

    const progress = store.getProgressSummary('2026-12-30')
    expect(progress.bodyWeightTrend.points.length).toBeGreaterThanOrEqual(20)
    expect(progress.bodyWeightTrend.weeklyRate).toBeGreaterThan(0)
    expect(progress.measurementDeltas.length).toBeGreaterThanOrEqual(4)
    expect(progress.allPRs.length).toBeGreaterThanOrEqual(6)
    expect(progress.weeklyVolume.length).toBe(MUSCLE_GROUPS.length)
  })
})
