/**
 * `piframe.main` backend entry for `piframe-gym`.
 *
 * Registers all 28 `gym.*` RPC handlers backed by `GymStore` and exposes
 * `globalThis.__PIFRAME_GYM__` for the in-process Pi extension tools.
 */

import { BUILT_IN_EXERCISES, createDefaultProfile } from '../shared/exercise-catalog'
import { computeBodyWeightTrend, isValidCalendarDate } from '../shared/gym-calc'
import {
  EVENT_GYM_CHANGED,
  type CompleteWorkoutInput,
  type CreateExerciseInput,
  type CreateProgramInput,
  type CreateWorkoutInput,
  type GymActiveContext,
  type GymGlobalBridge,
  type GymSnapshot,
  type GymView,
  type ListExercisesFilter,
  type ListWorkoutRangeInput,
  type PiframeMainContext,
  type ProgramStatus,
  type ScheduleProgramWeekInput,
  type StartProgramWorkoutInput,
  type UpdateExerciseInput,
  type UpdateProfileInput,
  type UpdateProgramInput,
  type UpdateWorkoutInput,
  type UpsertBodyMetricsInput
} from '../shared/types'
import { GymStore, GymValidationError } from './store'

const VALID_VIEWS = new Set<GymView>(['day', 'programs', 'exercises', 'progress'])

declare global {
  // eslint-disable-next-line no-var
  var __PIFRAME_GYM__: GymGlobalBridge | undefined
}

function defaultActiveContext(): GymActiveContext {
  return {
    view: 'day',
    selectedDate: null,
    programId: null,
    exerciseId: null
  }
}

function emptySnapshot(): GymSnapshot {
  const profile = createDefaultProfile('hypertrophy', 'kg')
  return {
    profile,
    exercises: [...BUILT_IN_EXERCISES],
    programs: [],
    activeProgramId: null,
    workoutDates: [],
    completedWorkoutDates: [],
    metricDates: [],
    latestMetrics: null,
    bodyWeightTrend: computeBodyWeightTrend([], profile),
    prs: []
  }
}

function requireObject(params: unknown, methodName: string): Record<string, unknown> {
  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    throw new GymValidationError(`Invalid parameters for "${methodName}": expected an object`)
  }
  return params as Record<string, unknown>
}

function optionalObject(params: unknown, methodName: string): Record<string, unknown> {
  if (params === undefined || params === null) return {}
  return requireObject(params, methodName)
}

function requireString(obj: Record<string, unknown>, field: string): string {
  const val = obj[field]
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new GymValidationError(`Missing or invalid "${field}" parameter`)
  }
  return val
}

function optionalNullableId(obj: Record<string, unknown>, field: string): string | null | undefined {
  if (!(field in obj)) return undefined
  const val = obj[field]
  if (val === null) return null
  if (typeof val !== 'string') {
    throw new GymValidationError(`Invalid "${field}": expected string or null`)
  }
  const trimmed = val.trim()
  return trimmed.length > 0 ? trimmed : null
}

function optionalNullableDate(obj: Record<string, unknown>, field: string): string | null | undefined {
  if (!(field in obj)) return undefined
  const val = obj[field]
  if (val === null) return null
  if (typeof val !== 'string') {
    throw new GymValidationError(`Invalid "${field}": expected YYYY-MM-DD or null`)
  }
  const trimmed = val.trim()
  if (trimmed.length === 0) return null
  if (!isValidCalendarDate(trimmed)) {
    throw new GymValidationError(`Invalid "${field}": expected valid YYYY-MM-DD date`)
  }
  return trimmed
}

export default function activate(ctx: PiframeMainContext): () => void {
  const store = ctx.vaultPath ? new GymStore(ctx.vaultPath) : null
  let activeContext: GymActiveContext = defaultActiveContext()

  const requireStore = (): GymStore => {
    if (!store) {
      throw new GymValidationError('No vault is currently open')
    }
    return store
  }

  const notifyChanged = (payload?: unknown): void => {
    ctx.emit(EVENT_GYM_CHANGED, payload ?? { timestamp: Date.now() })
  }

  const setActiveContext = (patch: Partial<GymActiveContext>): GymActiveContext => {
    const next: GymActiveContext = { ...activeContext }
    if (patch.view !== undefined) {
      if (!VALID_VIEWS.has(patch.view)) {
        throw new GymValidationError(`Invalid gym view "${String(patch.view)}"`)
      }
      next.view = patch.view
    }
    if (patch.selectedDate !== undefined) {
      if (patch.selectedDate !== null && !isValidCalendarDate(patch.selectedDate)) {
        throw new GymValidationError(`Invalid selectedDate "${String(patch.selectedDate)}"`)
      }
      next.selectedDate = patch.selectedDate
    }
    if (patch.programId !== undefined) {
      next.programId = patch.programId
    }
    if (patch.exerciseId !== undefined) {
      next.exerciseId = patch.exerciseId
    }
    activeContext = next
    return { ...activeContext }
  }

  // Snapshot & Context
  ctx.registerRpc('gym.getSnapshot', () => {
    if (!store) return emptySnapshot()
    return store.getSnapshot()
  })

  ctx.registerRpc('gym.getActiveContext', () => ({ ...activeContext }))

  ctx.registerRpc('gym.setActiveContext', (params) => {
    const obj = requireObject(params, 'gym.setActiveContext')
    const patch: Partial<GymActiveContext> = {}
    if ('view' in obj) {
      if (typeof obj.view !== 'string' || !VALID_VIEWS.has(obj.view as GymView)) {
        throw new GymValidationError(`Invalid view "${String(obj.view)}"`)
      }
      patch.view = obj.view as GymView
    }
    const selDate = optionalNullableDate(obj, 'selectedDate')
    if (selDate !== undefined) patch.selectedDate = selDate
    const progId = optionalNullableId(obj, 'programId')
    if (progId !== undefined) patch.programId = progId
    const exId = optionalNullableId(obj, 'exerciseId')
    if (exId !== undefined) patch.exerciseId = exId
    return setActiveContext(patch)
  })

  // Profile
  ctx.registerRpc('gym.getProfile', () => {
    if (!store) return createDefaultProfile('hypertrophy', 'kg')
    return store.getProfile()
  })

  ctx.registerRpc('gym.updateProfile', (params) => {
    const obj = requireObject(params, 'gym.updateProfile') as unknown as UpdateProfileInput
    const updated = requireStore().updateProfile(obj)
    notifyChanged({ scope: 'profile' })
    return updated
  })

  // Exercises
  ctx.registerRpc('gym.listExercises', (params) => {
    const filter = optionalObject(params, 'gym.listExercises') as unknown as ListExercisesFilter
    if (!store) return [...BUILT_IN_EXERCISES]
    return store.listExercises(filter)
  })

  ctx.registerRpc('gym.createExercise', (params) => {
    const obj = requireObject(params, 'gym.createExercise') as unknown as CreateExerciseInput
    const created = requireStore().createExercise(obj)
    notifyChanged({ scope: 'exercises', id: created.id })
    return created
  })

  ctx.registerRpc('gym.updateExercise', (params) => {
    const obj = requireObject(params, 'gym.updateExercise')
    const id = requireString(obj, 'id')
    const { id: _ignored, ...rest } = obj
    const updated = requireStore().updateExercise(id, rest as unknown as UpdateExerciseInput)
    notifyChanged({ scope: 'exercises', id })
    return updated
  })

  ctx.registerRpc('gym.deleteExercise', (params) => {
    const obj = requireObject(params, 'gym.deleteExercise')
    const id = requireString(obj, 'id')
    const res = requireStore().deleteExercise(id)
    notifyChanged({ scope: 'exercises', id })
    return res
  })

  ctx.registerRpc('gym.getExerciseHistory', (params) => {
    const obj = requireObject(params, 'gym.getExerciseHistory')
    const exerciseId = requireString(obj, 'exerciseId')
    const limit = typeof obj.limit === 'number' ? obj.limit : undefined
    const targetDate = typeof obj.targetDate === 'string' ? obj.targetDate : undefined
    return requireStore().getExerciseHistory(exerciseId, { limit, targetDate })
  })

  // Programs
  ctx.registerRpc('gym.listPrograms', (params) => {
    const obj = optionalObject(params, 'gym.listPrograms')
    const status = typeof obj.status === 'string' ? (obj.status as ProgramStatus) : undefined
    if (!store) return []
    return store.listPrograms({ status })
  })

  ctx.registerRpc('gym.getProgram', (params) => {
    const obj = requireObject(params, 'gym.getProgram')
    const id = requireString(obj, 'id')
    return requireStore().getProgram(id)
  })

  ctx.registerRpc('gym.createProgram', (params) => {
    const obj = requireObject(params, 'gym.createProgram') as unknown as CreateProgramInput
    const created = requireStore().createProgram(obj)
    notifyChanged({ scope: 'programs', id: created.program.id })
    return created
  })

  ctx.registerRpc('gym.updateProgram', (params) => {
    const obj = requireObject(params, 'gym.updateProgram')
    const id = requireString(obj, 'id')
    const { id: _ignored, ...rest } = obj
    const updated = requireStore().updateProgram(id, rest as unknown as UpdateProgramInput)
    notifyChanged({ scope: 'programs', id })
    return updated
  })

  ctx.registerRpc('gym.deleteProgram', (params) => {
    const obj = requireObject(params, 'gym.deleteProgram')
    const id = requireString(obj, 'id')
    const res = requireStore().deleteProgram(id)
    notifyChanged({ scope: 'programs', id })
    return res
  })

  ctx.registerRpc('gym.startProgramWorkout', (params) => {
    const obj = requireObject(params, 'gym.startProgramWorkout') as unknown as StartProgramWorkoutInput
    const created = requireStore().startProgramWorkout(obj)
    notifyChanged({ scope: 'workouts', date: created.session.date, id: created.session.id })
    return created
  })

  ctx.registerRpc('gym.scheduleProgramWeek', (params) => {
    const obj = requireObject(params, 'gym.scheduleProgramWeek') as unknown as ScheduleProgramWeekInput
    const res = requireStore().scheduleProgramWeek(obj)
    notifyChanged({ scope: 'workouts', count: res.created.length })
    return res
  })

  // Workouts
  ctx.registerRpc('gym.getWorkoutDay', (params) => {
    const obj = requireObject(params, 'gym.getWorkoutDay')
    const date = requireString(obj, 'date')
    return requireStore().getWorkoutDay(date)
  })

  ctx.registerRpc('gym.listWorkoutRange', (params) => {
    const obj = requireObject(params, 'gym.listWorkoutRange') as unknown as ListWorkoutRangeInput
    return requireStore().listWorkoutRange(obj)
  })

  ctx.registerRpc('gym.createWorkout', (params) => {
    const obj = requireObject(params, 'gym.createWorkout') as unknown as CreateWorkoutInput
    const created = requireStore().createWorkout(obj)
    notifyChanged({ scope: 'workouts', date: created.session.date, id: created.session.id })
    return created
  })

  ctx.registerRpc('gym.updateWorkout', (params) => {
    const obj = requireObject(params, 'gym.updateWorkout')
    const date = requireString(obj, 'date')
    const id = requireString(obj, 'id')
    const { date: _d, id: _i, ...rest } = obj
    const updated = requireStore().updateWorkout(date, id, rest as unknown as UpdateWorkoutInput)
    notifyChanged({ scope: 'workouts', date: updated.session.date, id })
    return updated
  })

  ctx.registerRpc('gym.completeWorkout', (params) => {
    const obj = requireObject(params, 'gym.completeWorkout')
    const date = requireString(obj, 'date')
    const id = requireString(obj, 'id')
    const { date: _d, id: _i, ...rest } = obj
    const completed = requireStore().completeWorkout(
      date,
      id,
      rest as unknown as CompleteWorkoutInput
    )
    notifyChanged({ scope: 'workouts', date, id })
    return completed
  })

  ctx.registerRpc('gym.reopenWorkout', (params) => {
    const obj = requireObject(params, 'gym.reopenWorkout')
    const date = requireString(obj, 'date')
    const id = requireString(obj, 'id')
    const reopened = requireStore().reopenWorkout(date, id)
    notifyChanged({ scope: 'workouts', date, id })
    return reopened
  })

  ctx.registerRpc('gym.deleteWorkout', (params) => {
    const obj = requireObject(params, 'gym.deleteWorkout')
    const date = requireString(obj, 'date')
    const id = requireString(obj, 'id')
    const res = requireStore().deleteWorkout(date, id)
    notifyChanged({ scope: 'workouts', date, id })
    return res
  })

  // Body Metrics
  ctx.registerRpc('gym.listBodyMetrics', (params) => {
    const obj = optionalObject(params, 'gym.listBodyMetrics')
    const startDate = typeof obj.startDate === 'string' ? obj.startDate : undefined
    const endDate = typeof obj.endDate === 'string' ? obj.endDate : undefined
    if (!store) return []
    return store.listBodyMetrics({ startDate, endDate })
  })

  ctx.registerRpc('gym.upsertBodyMetrics', (params) => {
    const obj = requireObject(params, 'gym.upsertBodyMetrics') as unknown as UpsertBodyMetricsInput
    const entry = requireStore().upsertBodyMetrics(obj)
    notifyChanged({ scope: 'metrics', date: entry.date })
    return entry
  })

  ctx.registerRpc('gym.deleteBodyMetrics', (params) => {
    const obj = requireObject(params, 'gym.deleteBodyMetrics')
    const date = requireString(obj, 'date')
    const res = requireStore().deleteBodyMetrics(date)
    notifyChanged({ scope: 'metrics', date })
    return res
  })

  // Analytics
  ctx.registerRpc('gym.getProgressSummary', (params) => {
    const obj = optionalObject(params, 'gym.getProgressSummary')
    const referenceDate = typeof obj.referenceDate === 'string' ? obj.referenceDate : undefined
    return requireStore().getProgressSummary(referenceDate)
  })

  const bridge: GymGlobalBridge = {
    getVaultPath: () => ctx.vaultPath,
    getStore: () => store,
    notifyChanged,
    getActiveContext: () => ({ ...activeContext }),
    setActiveContext
  }
  globalThis.__PIFRAME_GYM__ = bridge

  return () => {
    if (globalThis.__PIFRAME_GYM__ === bridge) {
      delete globalThis.__PIFRAME_GYM__
    }
  }
}
