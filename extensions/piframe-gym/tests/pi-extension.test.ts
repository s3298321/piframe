import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import gymExtension, { createGymTools, type PiToolDefinition } from '../index'
import { GymStore } from '../src/main/store'
import type { GymGlobalBridge } from '../src/shared/types'

function getToolMap(): Map<string, PiToolDefinition> {
  const registered: PiToolDefinition[] = []
  gymExtension({
    registerTool: (tool) => registered.push(tool)
  })
  return new Map(registered.map((t) => [t.name, t]))
}

describe('piframe-gym Pi extension tools', () => {
  let tmpDir: string
  let savedGym: GymGlobalBridge | undefined

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-gym-pi-'))
    savedGym = globalThis.__PIFRAME_GYM__
    delete globalThis.__PIFRAME_GYM__
  })

  afterEach(() => {
    if (savedGym !== undefined) {
      globalThis.__PIFRAME_GYM__ = savedGym
    } else {
      delete globalThis.__PIFRAME_GYM__
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('registers all 26 gym_* tools', () => {
    const tools = createGymTools()
    expect(tools.length).toBe(26)
    const names = new Set(tools.map((t) => t.name))
    for (const expected of [
      'gym_get_active_context',
      'gym_navigate',
      'gym_get_profile',
      'gym_update_profile',
      'gym_list_exercises',
      'gym_create_exercise',
      'gym_update_exercise',
      'gym_delete_exercise',
      'gym_get_exercise_history',
      'gym_list_programs',
      'gym_get_program',
      'gym_create_program',
      'gym_update_program',
      'gym_delete_program',
      'gym_start_program_workout',
      'gym_schedule_program_week',
      'gym_get_workout_day',
      'gym_list_workout_range',
      'gym_create_workout',
      'gym_update_workout',
      'gym_complete_workout',
      'gym_delete_workout',
      'gym_log_body_metrics',
      'gym_list_body_metrics',
      'gym_delete_body_metrics',
      'gym_get_progress_summary'
    ]) {
      expect(names.has(expected), `Missing Pi tool ${expected}`).toBe(true)
    }
  })

  it('runs end-to-end in standalone CLI mode without globalThis.__PIFRAME_GYM__', async () => {
    const tools = getToolMap()
    const ctx = { cwd: tmpDir }

    const active = await tools.get('gym_get_active_context')!.execute('c1', {}, undefined, undefined, ctx)
    expect(active.isError).toBeUndefined()
    expect(active.details).toMatchObject({ mode: 'cli' })

    const updProfile = await tools
      .get('gym_update_profile')!
      .execute('c2', { objective: 'hypertrophy', targetBodyWeight: 78 }, undefined, undefined, ctx)
    expect(updProfile.isError).toBeUndefined()

    const exList = await tools
      .get('gym_list_exercises')!
      .execute('c3', { muscle: 'chest' }, undefined, undefined, ctx)
    expect(exList.isError).toBeUndefined()
    expect((exList.details as { exercises: unknown[] }).exercises.length).toBeGreaterThan(3)

    const progRes = await tools.get('gym_create_program')!.execute(
      'c4',
      {
        name: 'Mass UL',
        status: 'active',
        days: [
          {
            name: 'Upper A',
            weekday: 1,
            exercises: [
              { exerciseId: 'barbell-bench-press', targetSets: 3, repRangeMin: 8, repRangeMax: 12 }
            ]
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(progRes.isError).toBeUndefined()
    const progId = (progRes.details as { program: { id: string } }).program.id

    const wkRes = await tools.get('gym_create_workout')!.execute(
      'c5',
      {
        date: '2026-12-28',
        title: 'Upper A',
        status: 'completed',
        programId: progId,
        exercises: [
          {
            exerciseId: 'barbell-bench-press',
            sets: [
              { weight: 80, reps: 10, rir: 2 },
              { weight: 80, reps: 10, rir: 2 }
            ]
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(wkRes.isError).toBeUndefined()

    const metricsRes = await tools.get('gym_log_body_metrics')!.execute(
      'c6',
      { date: '2026-12-28', bodyWeight: 74.2, readiness: { sleepHours: 8, energy: 4 } },
      undefined,
      undefined,
      ctx
    )
    expect(metricsRes.isError).toBeUndefined()

    const progSummary = await tools
      .get('gym_get_progress_summary')!
      .execute('c7', { referenceDate: '2026-12-28' }, undefined, undefined, ctx)
    expect(progSummary.isError).toBeUndefined()
    expect((progSummary.details as { sessionsCompletedThisWeek: number }).sessionsCompletedThisWeek).toBe(1)

    const hist = await tools
      .get('gym_get_exercise_history')!
      .execute('c8', { exerciseId: 'barbell-bench-press' }, undefined, undefined, ctx)
    expect(hist.isError).toBeUndefined()
    expect((hist.details as { prs: { bestE1RM: { value: number } } }).prs.bestE1RM.value).toBeCloseTo(
      106.7,
      1
    )
  })

  it('uses desktop bridge when available, notifies UI on mutations, and formats validation errors cleanly', async () => {
    const store = new GymStore(tmpDir)
    const notifyChanged = vi.fn()
    globalThis.__PIFRAME_GYM__ = {
      getVaultPath: () => tmpDir,
      getStore: () => store,
      notifyChanged,
      getActiveContext: () => ({
        view: 'exercises',
        selectedDate: '2026-12-30',
        programId: null,
        exerciseId: 'barbell-bench-press'
      }),
      setActiveContext: (p) => ({
        view: p.view ?? 'day',
        selectedDate: p.selectedDate ?? null,
        programId: p.programId ?? null,
        exerciseId: p.exerciseId ?? null
      })
    }

    const tools = getToolMap()
    const active = await tools
      .get('gym_get_active_context')!
      .execute('c1', {}, undefined, undefined, { cwd: tmpDir })
    expect(active.details).toMatchObject({
      mode: 'piframe',
      view: 'exercises',
      exerciseId: 'barbell-bench-press'
    })

    await tools
      .get('gym_log_body_metrics')!
      .execute('c2', { date: '2026-12-30', bodyWeight: 74.5 }, undefined, undefined, { cwd: tmpDir })
    expect(notifyChanged).toHaveBeenCalledTimes(1)

    const bad = await tools
      .get('gym_get_workout_day')!
      .execute('c3', { date: 'bad-date' }, undefined, undefined, { cwd: tmpDir })
    expect(bad.isError).toBe(true)
    expect(bad.details).toMatchObject({ code: 'EVALIDATION' })
  })
})
