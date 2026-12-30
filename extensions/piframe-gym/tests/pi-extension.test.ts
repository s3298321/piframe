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

  it('registers all 28 simplified gym_* tools', () => {
    const tools = createGymTools()
    expect(tools.length).toBe(28)
    const names = new Set(tools.map((t) => t.name))
    for (const expected of [
      'gym_get_active_context',
      'gym_navigate',
      'gym_get_settings',
      'gym_update_settings',
      'gym_list_exercises',
      'gym_create_exercise',
      'gym_update_exercise',
      'gym_delete_exercise',
      'gym_set_exercise_image',
      'gym_delete_exercise_image',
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
      'gym_list_snapshots',
      'gym_create_snapshot',
      'gym_update_snapshot',
      'gym_delete_snapshot'
    ]) {
      expect(names.has(expected), `Missing Pi tool ${expected}`).toBe(true)
    }
  })

  it('runs end-to-end in standalone CLI mode without globalThis.__PIFRAME_GYM__', async () => {
    const tools = getToolMap()
    const ctx = { cwd: tmpDir }

    const active = await tools
      .get('gym_get_active_context')!
      .execute('c1', {}, undefined, undefined, ctx)
    expect(active.isError).toBeUndefined()
    expect(active.details).toMatchObject({ mode: 'cli' })

    const updSettings = await tools
      .get('gym_update_settings')!
      .execute('c2', { weightUnit: 'kg', lengthUnit: 'cm' }, undefined, undefined, ctx)
    expect(updSettings.isError).toBeUndefined()

    const exList = await tools
      .get('gym_list_exercises')!
      .execute('c3', { muscle: 'chest' }, undefined, undefined, ctx)
    expect(exList.isError).toBeUndefined()
    expect((exList.details as { exercises: unknown[] }).exercises.length).toBeGreaterThan(3)

    const progRes = await tools.get('gym_create_program')!.execute(
      'c4',
      {
        name: 'Upper / Lower',
        status: 'active',
        days: [
          {
            name: 'Upper A',
            weekday: 1,
            exercises: [{ exerciseId: 'barbell-bench-press' }]
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(progRes.isError).toBeUndefined()
    const progId = (progRes.details as { id: string }).id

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
              { weight: 80, reps: 10 },
              { weight: 80, reps: 10 }
            ]
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(wkRes.isError).toBeUndefined()

    const snapRes = await tools.get('gym_create_snapshot')!.execute(
      'c6',
      {
        recordedAt: '2026-12-28T08:15',
        weight: 74.2,
        measurements: { unit: 'cm', chest: 100.5, waist: 80.2 },
        customMetrics: [{ label: 'Resting HR', value: 58, unit: 'bpm' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(snapRes.isError).toBeUndefined()

    const snaps = await tools
      .get('gym_list_snapshots')!
      .execute('c7', {}, undefined, undefined, ctx)
    expect(snaps.isError).toBeUndefined()
    expect((snaps.details as { snapshots: unknown[] }).snapshots.length).toBe(1)

    const hist = await tools
      .get('gym_get_exercise_history')!
      .execute('c8', { exerciseId: 'barbell-bench-press' }, undefined, undefined, ctx)
    expect(hist.isError).toBeUndefined()
    expect(
      (hist.details as { prs: { bestE1RM: { value: number } } }).prs.bestE1RM.value
    ).toBeCloseTo(106.7, 1)

    const imgSet = await tools.get('gym_set_exercise_image')!.execute(
      'c9',
      {
        exerciseId: 'barbell-bench-press',
        filename: 'bench.png',
        base64:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
      },
      undefined,
      undefined,
      ctx
    )
    expect(imgSet.isError).toBeUndefined()

    const imgDel = await tools
      .get('gym_delete_exercise_image')!
      .execute('c10', { exerciseId: 'barbell-bench-press' }, undefined, undefined, ctx)
    expect(imgDel.isError).toBeUndefined()
  })

  it('uses desktop bridge when available, stays immune to stale cross-bundle getStore() shapes, notifies UI on mutations, and formats validation errors cleanly', async () => {
    const store = new GymStore(tmpDir)
    store.createProgram({
      name: 'Upper / Lower',
      status: 'active',
      days: [{ name: 'Upper A', exercises: [{ exerciseId: 'barbell-bench-press' }] }]
    })
    const notifyChanged = vi.fn()
    globalThis.__PIFRAME_GYM__ = {
      getVaultPath: () => tmpDir,
      // Simulate a mismatched store from an older/newer main.mjs reload
      getStore: () => ({ listPrograms: () => [{ program: { name: 'Stale Wrapper' } }] }),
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
    const listed = await tools
      .get('gym_list_programs')!
      .execute('c0', {}, undefined, undefined, { cwd: tmpDir })
    expect(listed.isError).toBeUndefined()
    expect(listed.content[0].text).toContain('Upper / Lower')
    const active = await tools
      .get('gym_get_active_context')!
      .execute('c1', {}, undefined, undefined, { cwd: tmpDir })
    expect(active.details).toMatchObject({
      mode: 'piframe',
      view: 'exercises',
      exerciseId: 'barbell-bench-press'
    })

    await tools
      .get('gym_create_snapshot')!
      .execute('c2', { recordedAt: '2026-12-30T08:00', weight: 74.5 }, undefined, undefined, {
        cwd: tmpDir
      })
    expect(notifyChanged).toHaveBeenCalledTimes(1)

    const bad = await tools
      .get('gym_get_workout_day')!
      .execute('c3', { date: 'bad-date' }, undefined, undefined, { cwd: tmpDir })
    expect(bad.isError).toBe(true)
    expect(bad.details).toMatchObject({ code: 'EVALIDATION' })
  })
})
