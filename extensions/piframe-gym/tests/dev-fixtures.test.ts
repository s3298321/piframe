import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { GymStore } from '../src/main/store'
import { buildSnapshotMetricOptions } from '../src/shared/gym-calc'

const FIXTURE_VAULT = path.resolve(import.meta.dirname, '..', 'dev-fixtures', 'vault')

describe('piframe-gym dev-fixtures vault', () => {
  it('loads simplified gym fixtures cleanly with valid references, workouts, PRs, and timestamped snapshots', () => {
    const store = new GymStore(FIXTURE_VAULT)
    const snapshot = store.getSnapshot()

    expect(snapshot.settings.weightUnit).toBe('kg')
    expect(snapshot.settings.lengthUnit).toBe('cm')

    const activePrograms = snapshot.programs.filter((p) => p.status === 'active')
    const draftPrograms = snapshot.programs.filter((p) => p.status === 'draft')
    expect(activePrograms.length).toBe(1)
    expect(activePrograms[0].name).toBe('Upper / Lower')
    expect(draftPrograms.length).toBe(1)
    expect(draftPrograms[0].name).toBe('Push / Pull / Legs')

    const validExerciseIds = new Set(
      store.listExercises({ includeArchived: true }).map((e) => e.id)
    )

    for (const program of snapshot.programs) {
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
        expect(
          validExerciseIds.has(ex.exerciseId),
          `Unknown workout exercise ${ex.exerciseId}`
        ).toBe(true)
      }
    }

    expect(snapshot.snapshots.length).toBeGreaterThanOrEqual(5)
    expect(snapshot.prs.length).toBeGreaterThanOrEqual(6)

    const metricOpts = buildSnapshotMetricOptions(snapshot.snapshots, snapshot.settings)
    expect(metricOpts.some((m) => m.key === 'weight')).toBe(true)
    expect(metricOpts.some((m) => m.key === 'meas:chest')).toBe(true)
  })
})
