/**
 * Typed RPC client wrapping all 28 `gym.*` Main handlers plus `gym.changed` events.
 */

import {
  EVENT_GYM_CHANGED,
  type CompleteWorkoutInput,
  type CreateExerciseInput,
  type CreateProgramInput,
  type CreateSnapshotInput,
  type CreateWorkoutInput,
  type DeleteExerciseImageResult,
  type EnrichedWorkoutSession,
  type Exercise,
  type ExerciseHistoryView,
  type ExtensionRpcApi,
  type GymActiveContext,
  type GymSettings,
  type GymSnapshot,
  type ListExercisesFilter,
  type ListWorkoutRangeInput,
  type ProgramStatus,
  type ProgressSnapshot,
  type ReadExerciseImageResult,
  type ScheduleProgramWeekInput,
  type SetExerciseImageInput,
  type SetExerciseImageResult,
  type StartProgramWorkoutInput,
  type TrainingProgram,
  type UpdateExerciseInput,
  type UpdateProgramInput,
  type UpdateSettingsInput,
  type UpdateSnapshotInput,
  type UpdateWorkoutInput,
  type WorkoutDayView,
  type WorkoutSession
} from '../shared/types'

export interface GymRpcClient {
  getSnapshot: () => Promise<GymSnapshot>
  getActiveContext: () => Promise<GymActiveContext>
  setActiveContext: (patch: Partial<GymActiveContext>) => Promise<GymActiveContext>
  getSettings: () => Promise<GymSettings>
  updateSettings: (input: UpdateSettingsInput) => Promise<GymSettings>
  listExercises: (filter?: ListExercisesFilter) => Promise<Exercise[]>
  createExercise: (input: CreateExerciseInput) => Promise<Exercise>
  updateExercise: (id: string, input: UpdateExerciseInput) => Promise<Exercise>
  deleteExercise: (id: string) => Promise<{ deleted: boolean; archived: boolean; exercise?: Exercise }>
  getExerciseHistory: (
    exerciseId: string,
    opts?: { limit?: number }
  ) => Promise<ExerciseHistoryView>
  setExerciseImage: (
    exerciseId: string,
    input: SetExerciseImageInput
  ) => Promise<SetExerciseImageResult>
  readExerciseImage: (exerciseId: string) => Promise<ReadExerciseImageResult | null>
  deleteExerciseImage: (exerciseId: string) => Promise<DeleteExerciseImageResult>
  listPrograms: (filter?: { status?: ProgramStatus }) => Promise<TrainingProgram[]>
  getProgram: (id: string) => Promise<TrainingProgram>
  createProgram: (input: CreateProgramInput) => Promise<TrainingProgram>
  updateProgram: (id: string, input: UpdateProgramInput) => Promise<TrainingProgram>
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
  listSnapshots: (filter?: { startDate?: string; endDate?: string }) => Promise<ProgressSnapshot[]>
  createSnapshot: (input: CreateSnapshotInput) => Promise<ProgressSnapshot>
  updateSnapshot: (id: string, input: UpdateSnapshotInput) => Promise<ProgressSnapshot>
  deleteSnapshot: (id: string) => Promise<{ deleted: boolean; id: string }>
  onChanged: (handler: (payload?: unknown) => void) => () => void
}

export function createGymRpcClient(rpc: ExtensionRpcApi): GymRpcClient {
  return {
    getSnapshot: () => rpc.call<GymSnapshot>('gym.getSnapshot'),
    getActiveContext: () => rpc.call<GymActiveContext>('gym.getActiveContext'),
    setActiveContext: (patch) => rpc.call<GymActiveContext>('gym.setActiveContext', patch),
    getSettings: () => rpc.call<GymSettings>('gym.getSettings'),
    updateSettings: (input) => rpc.call<GymSettings>('gym.updateSettings', input),
    listExercises: (filter) => rpc.call<Exercise[]>('gym.listExercises', filter ?? {}),
    createExercise: (input) => rpc.call<Exercise>('gym.createExercise', input),
    updateExercise: (id, input) => rpc.call<Exercise>('gym.updateExercise', { id, ...input }),
    deleteExercise: (id) =>
      rpc.call<{ deleted: boolean; archived: boolean; exercise?: Exercise }>('gym.deleteExercise', {
        id
      }),
    getExerciseHistory: (exerciseId, opts) =>
      rpc.call<ExerciseHistoryView>('gym.getExerciseHistory', { exerciseId, ...(opts ?? {}) }),
    setExerciseImage: (exerciseId, input) =>
      rpc.call<SetExerciseImageResult>('gym.setExerciseImage', { exerciseId, ...input }),
    readExerciseImage: (exerciseId) =>
      rpc.call<ReadExerciseImageResult | null>('gym.readExerciseImage', { exerciseId }),
    deleteExerciseImage: (exerciseId) =>
      rpc.call<DeleteExerciseImageResult>('gym.deleteExerciseImage', { exerciseId }),
    listPrograms: (filter) => rpc.call<TrainingProgram[]>('gym.listPrograms', filter ?? {}),
    getProgram: (id) => rpc.call<TrainingProgram>('gym.getProgram', { id }),
    createProgram: (input) => rpc.call<TrainingProgram>('gym.createProgram', input),
    updateProgram: (id, input) => rpc.call<TrainingProgram>('gym.updateProgram', { id, ...input }),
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
    listSnapshots: (filter) =>
      rpc.call<ProgressSnapshot[]>('gym.listSnapshots', filter ?? {}),
    createSnapshot: (input) => rpc.call<ProgressSnapshot>('gym.createSnapshot', input),
    updateSnapshot: (id, input) =>
      rpc.call<ProgressSnapshot>('gym.updateSnapshot', { id, ...input }),
    deleteSnapshot: (id) =>
      rpc.call<{ deleted: boolean; id: string }>('gym.deleteSnapshot', { id }),
    onChanged: (handler) =>
      rpc.onEvent((evt) => {
        if (evt.event === EVENT_GYM_CHANGED) {
          handler(evt.payload)
        }
      })
  }
}
