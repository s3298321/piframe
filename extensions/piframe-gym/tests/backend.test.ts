import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import activate from '../src/main/index'
import { GymValidationError } from '../src/main/store'
import {
  EVENT_GYM_CHANGED,
  EXTENSION_ID,
  type BackendRpcHandler,
  type GymActiveContext,
  type GymSnapshot,
  type PiframeMainContext
} from '../src/shared/types'

const tempDirs: string[] = []
const disposers: Array<() => void> = []

function makeTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-gym-backend-'))
  tempDirs.push(dir)
  return dir
}

function createHarness(vaultPath: string | null) {
  const handlers = new Map<string, BackendRpcHandler>()
  const events: Array<{ event: string; payload?: unknown }> = []
  const ctx: PiframeMainContext = {
    extensionId: EXTENSION_ID,
    extensionDir: '/tmp/piframe-gym',
    vaultPath,
    registerRpc(method, handler) {
      handlers.set(method, handler)
    },
    emit(event, payload) {
      events.push({ event, payload })
    }
  }
  const dispose = activate(ctx)
  disposers.push(dispose)
  return {
    handlers,
    events,
    dispose,
    call: async <T = unknown>(method: string, params?: unknown): Promise<T> => {
      const h = handlers.get(method)
      if (!h) throw new Error(`Missing handler "${method}"`)
      return (await h(params)) as T
    }
  }
}

afterEach(() => {
  while (disposers.length > 0) {
    disposers.pop()!()
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

const EXPECTED_METHODS = [
  'gym.getSnapshot',
  'gym.getActiveContext',
  'gym.setActiveContext',
  'gym.getSettings',
  'gym.updateSettings',
  'gym.listExercises',
  'gym.createExercise',
  'gym.updateExercise',
  'gym.deleteExercise',
  'gym.getExerciseHistory',
  'gym.setExerciseImage',
  'gym.readExerciseImage',
  'gym.deleteExerciseImage',
  'gym.listPrograms',
  'gym.getProgram',
  'gym.createProgram',
  'gym.updateProgram',
  'gym.deleteProgram',
  'gym.startProgramWorkout',
  'gym.scheduleProgramWeek',
  'gym.getWorkoutDay',
  'gym.listWorkoutRange',
  'gym.createWorkout',
  'gym.updateWorkout',
  'gym.completeWorkout',
  'gym.reopenWorkout',
  'gym.deleteWorkout',
  'gym.listSnapshots',
  'gym.createSnapshot',
  'gym.updateSnapshot',
  'gym.deleteSnapshot'
]

describe('piframe-gym Main backend RPCs & global bridge', () => {
  it('registers all 31 gym.* RPC handlers and cleans up globalThis.__PIFRAME_GYM__ on dispose', () => {
    const vault = makeTempVault()
    const h = createHarness(vault)

    expect(h.handlers.size).toBe(31)
    for (const m of EXPECTED_METHODS) {
      expect(h.handlers.has(m), `Expected handler ${m}`).toBe(true)
    }

    expect(globalThis.__PIFRAME_GYM__).toBeDefined()
    expect(globalThis.__PIFRAME_GYM__?.getVaultPath()).toBe(vault)

    h.dispose()
    expect(globalThis.__PIFRAME_GYM__).toBeUndefined()
  })

  it('emits gym.changed on every mutating RPC and validates activeContext cleanly', async () => {
    const vault = makeTempVault()
    const h = createHarness(vault)

    const initialCtx = await h.call<GymActiveContext>('gym.getActiveContext')
    expect(initialCtx.view).toBe('day')

    const updatedCtx = await h.call<GymActiveContext>('gym.setActiveContext', {
      view: 'programs',
      selectedDate: '2026-12-30',
      programId: 'prog-1'
    })
    expect(updatedCtx.view).toBe('programs')
    expect(updatedCtx.selectedDate).toBe('2026-12-30')

    await expect(h.call('gym.setActiveContext', { view: 'invalid-view' })).rejects.toThrow(
      GymValidationError
    )
    await expect(h.call('gym.setActiveContext', { selectedDate: '2026-99-99' })).rejects.toThrow(
      GymValidationError
    )

    const expectEmit = async (fn: () => Promise<unknown>) => {
      const before = h.events.filter((e) => e.event === EVENT_GYM_CHANGED).length
      const res = await fn()
      const after = h.events.filter((e) => e.event === EVENT_GYM_CHANGED).length
      expect(after).toBe(before + 1)
      return res
    }

    await expectEmit(() => h.call('gym.updateSettings', { weightUnit: 'lb' }))
    const ex = (await expectEmit(() =>
      h.call('gym.createExercise', {
        name: 'Safety Bar Squat',
        primaryMuscles: ['quads'],
        equipment: 'barbell',
        movementPattern: 'squat'
      })
    )) as { id: string }
    await expectEmit(() => h.call('gym.updateExercise', { id: ex.id, notes: 'Deep' }))
    await expectEmit(() =>
      h.call('gym.setExerciseImage', {
        exerciseId: ex.id,
        filename: 'ssb.png',
        base64:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
      })
    )
    const imgRead = (await h.call('gym.readExerciseImage', { exerciseId: ex.id })) as {
      dataUrl: string
    } | null
    expect(imgRead?.dataUrl).toMatch(/^data:image\/png;base64,/)
    await expectEmit(() => h.call('gym.deleteExerciseImage', { exerciseId: ex.id }))
    await expectEmit(() => h.call('gym.deleteExercise', { id: ex.id }))

    const prog = (await expectEmit(() =>
      h.call('gym.createProgram', {
        name: 'Upper / Lower',
        status: 'active',
        days: [
          {
            name: 'Upper A',
            weekday: 1,
            exercises: [{ exerciseId: 'barbell-bench-press' }]
          }
        ]
      })
    )) as { id: string; days: Array<{ id: string }> }
    await expectEmit(() => h.call('gym.updateProgram', { id: prog.id, description: 'v2' }))
    await expectEmit(() =>
      h.call('gym.startProgramWorkout', {
        programId: prog.id,
        programDayId: prog.days[0].id,
        date: '2026-12-28'
      })
    )
    await expectEmit(() =>
      h.call('gym.scheduleProgramWeek', {
        programId: prog.id,
        weekStartDate: '2026-12-28'
      })
    )

    const wk = (await expectEmit(() =>
      h.call('gym.createWorkout', {
        date: '2026-12-30',
        title: 'Push',
        exercises: [{ exerciseId: 'barbell-bench-press', sets: [{ weight: 80, reps: 10 }] }]
      })
    )) as { session: { id: string } }
    await expectEmit(() =>
      h.call('gym.updateWorkout', { date: '2026-12-30', id: wk.session.id, notes: 'Good pump' })
    )
    await expectEmit(() =>
      h.call('gym.completeWorkout', { date: '2026-12-30', id: wk.session.id })
    )
    await expectEmit(() =>
      h.call('gym.reopenWorkout', { date: '2026-12-30', id: wk.session.id })
    )
    await expectEmit(() =>
      h.call('gym.deleteWorkout', { date: '2026-12-30', id: wk.session.id })
    )

    const snap = (await expectEmit(() =>
      h.call('gym.createSnapshot', { recordedAt: '2026-12-30T08:15', weight: 74.5 })
    )) as { id: string }
    await expectEmit(() => h.call('gym.updateSnapshot', { id: snap.id, weight: 74.6 }))
    await expectEmit(() => h.call('gym.deleteSnapshot', { id: snap.id }))
    await expectEmit(() => h.call('gym.deleteProgram', { id: prog.id }))
  })

  it('handles null vaultPath gracefully on read and throws clear error on mutation', async () => {
    const h = createHarness(null)
    const snap = await h.call<GymSnapshot>('gym.getSnapshot')
    expect(snap.workoutDates).toEqual([])
    expect(snap.exercises.length).toBeGreaterThanOrEqual(50)

    await expect(h.call('gym.updateSettings', { weightUnit: 'lb' })).rejects.toThrow(/No vault/i)
  })
})
