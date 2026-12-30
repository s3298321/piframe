/**
 * Typed RPC client wrapping all 28 `gym.*` Main handlers plus `gym.changed` events.
 */

import {
  EVENT_GYM_CHANGED,
  type BodyMetricEntry,
  type CompleteWorkoutInput,
  type CreateExerciseInput,
  type CreateProgramInput,
  type CreateWorkoutInput,
  type EnrichedWorkoutSession,
  type Exercise,
  type ExerciseHistoryView,
  type ExtensionRpcApi,
  type GymActiveContext,
  type GymProfile,
  type GymSnapshot,
  type ListExercisesFilter,
  type ListWorkoutRangeInput,
  type ProgramStatus,
  type ProgramWithVolume,
  type ProgressSummary,
  type ScheduleProgramWeekInput,
  type StartProgramWorkoutInput,
  type UpdateExerciseInput,
  type UpdateProfileInput,
  type UpdateProgramInput,
  type UpdateWorkoutInput,
  type UpsertBodyMetricsInput,
  type WorkoutDayView,
  type WorkoutSession
} from '../shared/types'

export interface GymRpcClient {
  getSnapshot: () => Promise<GymSnapshot>
  getActiveContext: () => Promise<GymActiveContext>
  setActiveContext: (patch: Partial<GymActiveContext>) => Promise<GymActiveContext>
  getProfile: () => Promise<GymProfile>
  updateProfile: (input: UpdateProfileInput) => Promise<GymProfile>
  listExercises: (filter?: ListExercisesFilter) => Promise<Exercise[]>
  createExercise: (input: CreateExerciseInput) => Promise<Exercise>
  updateExercise: (id: string, input: UpdateExerciseInput) => Promise<Exercise>
  deleteExercise: (id: string) => Promise<{ deleted: boolean; archived: boolean; exercise?: Exercise }>
  getExerciseHistory: (
    exerciseId: string,
    opts?: { limit?: number; targetDate?: string }
  ) => Promise<ExerciseHistoryView>
  listPrograms: (filter?: { status?: ProgramStatus }) => Promise<ProgramWithVolume[]>
  getProgram: (id: string) => Promise<ProgramWithVolume>
  createProgram: (input: CreateProgramInput) => Promise<ProgramWithVolume>
  updateProgram: (id: string, input: UpdateProgramInput) => Promise<ProgramWithVolume>
  deleteProgram: (id: string) => Promise<{ deleted: true; id: string }>
  startProgramWorkout: (input: StartProgramWorkoutInput) => Promise<EnrichedWorkoutSession>
  scheduleProgramWeek: (
    input: ScheduleProgramWeekInput
  ) => Promise<{ created: WorkoutSession[]; skippedDates: string[] }>
  getWorkoutDay: (date: string) => Promise<WorkoutDayView>
  listWorkoutRange: (input: ListWorkoutRangeInput) => Promise<WorkoutSession[]>
  createWorkout: (input: CreateWorkoutInput) => Promise<EnrichedWorkoutSession>
  updateWorkout: (
    date: string,
    id: string,
    input: UpdateWorkoutInput
  ) => Promise<EnrichedWorkoutSession>
  completeWorkout: (
    date: string,
    id: string,
    input?: CompleteWorkoutInput
  ) => Promise<EnrichedWorkoutSession>
  reopenWorkout: (date: string, id: string) => Promise<EnrichedWorkoutSession>
  deleteWorkout: (date: string, id: string) => Promise<{ deleted: true; date: string; id: string }>
  listBodyMetrics: (filter?: { startDate?: string; endDate?: string }) => Promise<BodyMetricEntry[]>
  upsertBodyMetrics: (input: UpsertBodyMetricsInput) => Promise<BodyMetricEntry>
  deleteBodyMetrics: (date: string) => Promise<{ deleted: boolean; date: string }>
  getProgressSummary: (referenceDate?: string) => Promise<ProgressSummary>
  onChanged: (handler: (payload?: unknown) => void) => () => void
}

export function createGymRpcClient(rpc: ExtensionRpcApi): GymRpcClient {
  return {
    getSnapshot: () => rpc.call<GymSnapshot>('gym.getSnapshot'),
    getActiveContext: () => rpc.call<GymActiveContext>('gym.getActiveContext'),
    setActiveContext: (patch) => rpc.call<GymActiveContext>('gym.setActiveContext', patch),
    getProfile: () => rpc.call<GymProfile>('gym.getProfile'),
    updateProfile: (input) => rpc.call<GymProfile>('gym.updateProfile', input),
    listExercises: (filter) => rpc.call<Exercise[]>('gym.listExercises', filter ?? {}),
    createExercise: (input) => rpc.call<Exercise>('gym.createExercise', input),
    updateExercise: (id, input) => rpc.call<Exercise>('gym.updateExercise', { id, ...input }),
    deleteExercise: (id) =>
      rpc.call<{ deleted: boolean; archived: boolean; exercise?: Exercise }>('gym.deleteExercise', {
        id
      }),
    getExerciseHistory: (exerciseId, opts) =>
      rpc.call<ExerciseHistoryView>('gym.getExerciseHistory', { exerciseId, ...(opts ?? {}) }),
    listPrograms: (filter) => rpc.call<ProgramWithVolume[]>('gym.listPrograms', filter ?? {}),
    getProgram: (id) => rpc.call<ProgramWithVolume>('gym.getProgram', { id }),
    createProgram: (input) => rpc.call<ProgramWithVolume>('gym.createProgram', input),
    updateProgram: (id, input) => rpc.call<ProgramWithVolume>('gym.updateProgram', { id, ...input }),
    deleteProgram: (id) => rpc.call<{ deleted: true; id: string }>('gym.deleteProgram', { id }),
    startProgramWorkout: (input) =>
      rpc.call<EnrichedWorkoutSession>('gym.startProgramWorkout', input),
    scheduleProgramWeek: (input) =>
      rpc.call<{ created: WorkoutSession[]; skippedDates: string[] }>(
        'gym.scheduleProgramWeek',
        input
      ),
    getWorkoutDay: (date) => rpc.call<WorkoutDayView>('gym.getWorkoutDay', { date }),
    listWorkoutRange: (input) => rpc.call<WorkoutSession[]>('gym.listWorkoutRange', input),
    createWorkout: (input) => rpc.call<EnrichedWorkoutSession>('gym.createWorkout', input),
    updateWorkout: (date, id, input) =>
      rpc.call<EnrichedWorkoutSession>('gym.updateWorkout', { date, id, ...input }),
    completeWorkout: (date, id, input) =>
      rpc.call<EnrichedWorkoutSession>('gym.completeWorkout', { date, id, ...(input ?? {}) }),
    reopenWorkout: (date, id) =>
      rpc.call<EnrichedWorkoutSession>('gym.reopenWorkout', { date, id }),
    deleteWorkout: (date, id) =>
      rpc.call<{ deleted: true; date: string; id: string }>('gym.deleteWorkout', { date, id }),
    listBodyMetrics: (filter) => rpc.call<BodyMetricEntry[]>('gym.listBodyMetrics', filter ?? {}),
    upsertBodyMetrics: (input) => rpc.call<BodyMetricEntry>('gym.upsertBodyMetrics', input),
    deleteBodyMetrics: (date) =>
      rpc.call<{ deleted: boolean; date: string }>('gym.deleteBodyMetrics', { date }),
    getProgressSummary: (referenceDate) =>
      rpc.call<ProgressSummary>('gym.getProgressSummary', referenceDate ? { referenceDate } : {}),
    onChanged: (handler) =>
      rpc.onEvent((evt) => {
        if (evt.event === EVENT_GYM_CHANGED) {
          handler(evt.payload)
        }
      })
  }
}
