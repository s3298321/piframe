/**
 * Standard Pi extension entry for `piframe-gym`.
 *
 * Bundles `GymStore`, shared strength math/catalog, and `@piframe/navigation`
 * into a single zero-runtime-dependency ESM file (`dist/piframe/pi-extension.mjs`)
 * so it runs identically inside:
 * - `piframe` desktop app (live active context + UI refresh via `globalThis.__PIFRAME_GYM__`)
 * - vanilla `pi` CLI / TUI (reads/writes `<cwd>/.pi/piframe-extension-data/piframe-gym/`)
 */

import path from 'node:path'
import {
  createWorkspaceNavigationTool,
  type NavigationToolContext,
  type NavigationToolDefinition,
  type NavigationToolResult
} from '@piframe/navigation'
import {
  GymConflictError,
  GymNotFoundError,
  GymStore,
  GymValidationError
} from './src/main/store'
import { OBJECTIVE_LABELS, MUSCLE_LABELS } from './src/shared/exercise-catalog'
import { formatLocalDate, isValidCalendarDate } from './src/shared/gym-calc'
import {
  EQUIPMENT_KINDS,
  EXTENSION_ID,
  LOAD_MODES,
  MEASUREMENT_KEYS,
  MOVEMENT_PATTERNS,
  MUSCLE_GROUPS,
  PROGRAM_STATUSES,
  PROGRESSION_MODELS,
  SET_TYPES,
  TRAINING_OBJECTIVES,
  WORKOUT_STATUSES,
  type CompleteWorkoutInput,
  type CreateExerciseInput,
  type CreateProgramInput,
  type CreateWorkoutInput,
  type GymGlobalBridge,
  type GymNavigationPayload,
  type GymView,
  type ListExercisesFilter,
  type ListWorkoutRangeInput,
  type ProgramStatus,
  type ScheduleProgramWeekInput,
  type StartProgramWorkoutInput,
  type UpdateExerciseInput,
  type UpdateProfileInput,
  type UpdateProgramInput,
  type UpdateWorkoutInput,
  type UpsertBodyMetricsInput
} from './src/shared/types'

export type PiToolContext = NavigationToolContext
export type PiToolResult<TDetails = unknown> = NavigationToolResult<TDetails>
export type PiToolDefinition<TParams = any, TDetails = unknown> = NavigationToolDefinition<
  TParams,
  TDetails
>

export interface PiExtensionAPI {
  registerTool: (tool: PiToolDefinition) => void
}

const VALID_VIEWS = new Set<GymView>(['day', 'programs', 'exercises', 'progress'])

function getBridge(): GymGlobalBridge | undefined {
  return (globalThis as { __PIFRAME_GYM__?: GymGlobalBridge }).__PIFRAME_GYM__
}

function resolveVaultPath(ctx: PiToolContext): string {
  const bridgeVault = getBridge()?.getVaultPath()
  if (bridgeVault) return path.resolve(bridgeVault)
  if (ctx?.cwd) return path.resolve(ctx.cwd)
  return process.cwd()
}

function resolveStore(ctx: PiToolContext): { store: GymStore; notify: (payload?: unknown) => void } {
  const bridge = getBridge()
  const bridgeVault = bridge?.getVaultPath()
  const targetVault = resolveVaultPath(ctx)
  if (bridge && bridgeVault && path.resolve(bridgeVault) === targetVault) {
    const shared = bridge.getStore() as GymStore | null
    if (shared) {
      return {
        store: shared,
        notify: (payload) => bridge.notifyChanged(payload)
      }
    }
  }
  return {
    store: new GymStore(targetVault),
    notify: () => {}
  }
}

function okResult<T>(text: string, details: T): PiToolResult<T> {
  return {
    content: [{ type: 'text', text }],
    details
  }
}

function errorResult(err: unknown): PiToolResult<{ code: string; error: string }> {
  const message = err instanceof Error ? err.message : String(err)
  let code = 'EINTERNAL'
  if (err instanceof GymValidationError) code = err.code
  else if (err instanceof GymNotFoundError) code = err.code
  else if (err instanceof GymConflictError) code = err.code
  return {
    content: [{ type: 'text', text: `[${code}] ${message}` }],
    details: { code, error: message },
    isError: true
  }
}

const WORKOUT_SET_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    type: { type: 'string', enum: [...SET_TYPES] },
    weight: { type: 'number', minimum: 0 },
    reps: { type: 'integer', minimum: 0 },
    durationSec: { type: ['integer', 'null'], minimum: 0 },
    rir: { type: ['number', 'null'], minimum: 0, maximum: 5 },
    completed: { type: 'boolean' },
    notes: { type: 'string' }
  },
  additionalProperties: false
}

const WORKOUT_EXERCISE_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    exerciseId: { type: 'string' },
    exerciseNameSnapshot: { type: 'string' },
    supersetGroup: { type: 'string' },
    targetSets: { type: 'integer', minimum: 1 },
    repRangeMin: { type: 'integer', minimum: 1 },
    repRangeMax: { type: 'integer', minimum: 1 },
    targetRir: { type: ['number', 'null'], minimum: 0, maximum: 5 },
    restSec: { type: ['integer', 'null'], minimum: 0 },
    notes: { type: 'string' },
    sets: { type: 'array', items: WORKOUT_SET_SCHEMA }
  },
  required: ['exerciseId', 'sets'],
  additionalProperties: false
}

const PROGRAM_SLOT_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    exerciseId: { type: 'string' },
    targetSets: { type: 'integer', minimum: 1 },
    repRangeMin: { type: 'integer', minimum: 1 },
    repRangeMax: { type: 'integer', minimum: 1 },
    targetRir: { type: ['number', 'null'], minimum: 0, maximum: 5 },
    restSec: { type: ['integer', 'null'], minimum: 0 },
    supersetGroup: { type: 'string' },
    progressionIncrement: { type: 'number', exclusiveMinimum: 0 },
    incrementUnit: { type: 'string', enum: ['kg', 'lb'] },
    notes: { type: 'string' }
  },
  required: ['exerciseId', 'targetSets', 'repRangeMin', 'repRangeMax'],
  additionalProperties: false
}

const PROGRAM_DAY_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    weekday: { type: ['integer', 'null'], minimum: 0, maximum: 6 },
    notes: { type: 'string' },
    exercises: { type: 'array', items: PROGRAM_SLOT_SCHEMA }
  },
  required: ['name', 'exercises'],
  additionalProperties: false
}

const MEASUREMENTS_SCHEMA = {
  type: ['object', 'null'],
  properties: {
    unit: { type: 'string', enum: ['cm', 'in'] },
    ...Object.fromEntries(
      MEASUREMENT_KEYS.map((k) => [k, { type: ['number', 'null'], exclusiveMinimum: 0 }])
    )
  },
  additionalProperties: false
}

export function createGymTools(): PiToolDefinition[] {
  const navigateTool = createWorkspaceNavigationTool<
    GymNavigationPayload,
    'navigate',
    GymNavigationPayload,
    GymNavigationPayload
  >({
    name: 'gym_navigate',
    label: 'Navigate Gym Workspace',
    description:
      'Open or navigate the piframe Gym workspace to a specific view ("day", "programs", "exercises", or "progress"), calendar date (YYYY-MM-DD), programId, or exerciseId.',
    extensionId: EXTENSION_ID,
    workspaceId: 'gym',
    extensionLabel: 'Gym',
    parameters: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: ['day', 'programs', 'exercises', 'progress'] },
        date: { type: 'string', description: 'Calendar date YYYY-MM-DD (opens day view).' },
        programId: { type: ['string', 'null'], description: 'Program ID to focus in Programs sheet.' },
        exerciseId: { type: ['string', 'null'], description: 'Exercise ID to focus in Exercises sheet.' }
      },
      additionalProperties: false
    },
    prepare: (params, ctx) => {
      const payload: GymNavigationPayload = {}
      if (params?.view !== undefined) {
        if (!VALID_VIEWS.has(params.view)) {
          return { error: `Invalid view "${String(params.view)}". Expected day, programs, exercises, or progress.` }
        }
        payload.view = params.view
      }
      if (params?.date !== undefined) {
        if (!isValidCalendarDate(params.date)) {
          return { error: `Invalid date "${String(params.date)}". Expected YYYY-MM-DD.` }
        }
        payload.date = params.date
        if (!payload.view) payload.view = 'day'
      }
      if (params?.programId !== undefined) {
        if (params.programId !== null) {
          const { store } = resolveStore(ctx)
          store.getProgram(params.programId)
        }
        payload.programId = params.programId
        if (!payload.view && params.programId) payload.view = 'programs'
      }
      if (params?.exerciseId !== undefined) {
        if (params.exerciseId !== null) {
          const { store } = resolveStore(ctx)
          store.getExercise(params.exerciseId)
        }
        payload.exerciseId = params.exerciseId
        if (!payload.view && params.exerciseId) payload.view = 'exercises'
      }
      return {
        action: 'navigate',
        payload,
        summary: `Navigated Gym workspace to ${payload.view ?? 'day'}${payload.date ? ` (${payload.date})` : ''}`
      }
    }
  })

  return [
    {
      name: 'gym_get_active_context',
      label: 'Get Gym Active Context',
      description:
        'Return the currently visible view, date, programId, and exerciseId in the piframe Gym workspace (or { mode: "cli" } outside desktop).',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, idempotentHint: true },
      async execute() {
        const bridge = getBridge()
        if (!bridge) {
          return okResult('Running in CLI mode (no active desktop Gym UI).', { mode: 'cli' })
        }
        const ctx = bridge.getActiveContext()
        return okResult(
          `Active Gym view: ${ctx.view}${ctx.selectedDate ? ` (${ctx.selectedDate})` : ''}`,
          { mode: 'piframe', ...ctx }
        )
      }
    },
    navigateTool,

    // Profile
    {
      name: 'gym_get_profile',
      label: 'Get Gym Profile',
      description:
        'Read the user training profile: objective (hypertrophy, strength, cut, recomp, maintenance), weight/length units, RIR/RPE preference, weight targets, weekly session target, and per-muscle volume landmarks.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, idempotentHint: true },
      async execute(_id, _params, _sig, _upd, ctx) {
        try {
          const { store } = resolveStore(ctx)
          const profile = store.getProfile()
          return okResult(
            `Objective: ${OBJECTIVE_LABELS[profile.objective]} | Units: ${profile.weightUnit}/${profile.lengthUnit} | Effort: ${profile.effortMetric.toUpperCase()} | Weekly sessions target: ${profile.weeklySessionsTarget}`,
            { profile }
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_update_profile',
      label: 'Update Gym Profile',
      description:
        'Update training objective, units, effort scale, target weight/weekly rate, weekly session target, load increments, or per-muscle volume landmarks.',
      parameters: {
        type: 'object',
        properties: {
          objective: { type: 'string', enum: [...TRAINING_OBJECTIVES] },
          applyObjectivePresetDefaults: { type: 'boolean' },
          weightUnit: { type: 'string', enum: ['kg', 'lb'] },
          lengthUnit: { type: 'string', enum: ['cm', 'in'] },
          effortMetric: { type: 'string', enum: ['rir', 'rpe'] },
          targetBodyWeight: { type: ['number', 'null'], exclusiveMinimum: 0 },
          targetWeeklyWeightChange: { type: ['number', 'null'] },
          weeklySessionsTarget: { type: 'integer', minimum: 1, maximum: 14 },
          weekStartsOn: { type: 'string', enum: ['monday', 'sunday'] },
          defaultLoadIncrements: {
            type: 'object',
            properties: {
              barbell: { type: 'number', exclusiveMinimum: 0 },
              dumbbell: { type: 'number', exclusiveMinimum: 0 },
              machine: { type: 'number', exclusiveMinimum: 0 },
              cable: { type: 'number', exclusiveMinimum: 0 },
              other: { type: 'number', exclusiveMinimum: 0 }
            },
            additionalProperties: false
          },
          volumeLandmarks: {
            type: 'object',
            additionalProperties: {
              type: 'object',
              properties: {
                min: { type: 'number', minimum: 0 },
                max: { type: 'number', minimum: 0 }
              },
              required: ['min', 'max'],
              additionalProperties: false
            }
          },
          notes: { type: 'string' }
        },
        additionalProperties: false
      },
      async execute(_id, params: UpdateProfileInput, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const profile = store.updateProfile(params ?? {})
          notify({ scope: 'profile' })
          return okResult(
            `Updated Gym profile: ${OBJECTIVE_LABELS[profile.objective]} (${profile.weightUnit}/${profile.lengthUnit}, ${profile.effortMetric.toUpperCase()}).`,
            { profile }
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },

    // Exercises
    {
      name: 'gym_list_exercises',
      label: 'List Gym Exercises',
      description: 'Search and filter built-in and custom gym exercises by query, muscle group, equipment, or load mode.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          muscle: { type: 'string', enum: [...MUSCLE_GROUPS] },
          equipment: { type: 'string', enum: [...EQUIPMENT_KINDS] },
          loadMode: { type: 'string', enum: [...LOAD_MODES] },
          includeArchived: { type: 'boolean' }
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
      async execute(_id, params: ListExercisesFilter, _sig, _upd, ctx) {
        try {
          const { store } = resolveStore(ctx)
          const exercises = store.listExercises(params ?? {})
          const preview = exercises
            .slice(0, 20)
            .map((e) => `- ${e.name} (\`${e.id}\`, ${e.equipment}, primary: ${e.primaryMuscles.map((m) => MUSCLE_LABELS[m]).join(', ')})`)
            .join('\n')
          return okResult(
            `Found ${exercises.length} exercise(s).${preview ? `\n${preview}` : ''}${exercises.length > 20 ? `\n… and ${exercises.length - 20} more` : ''}`,
            { exercises }
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_create_exercise',
      label: 'Create Gym Exercise',
      description: 'Create a custom exercise with primary/secondary muscles, equipment, movement pattern, and load mode.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          primaryMuscles: { type: 'array', items: { type: 'string', enum: [...MUSCLE_GROUPS] }, minItems: 1 },
          secondaryMuscles: { type: 'array', items: { type: 'string', enum: [...MUSCLE_GROUPS] } },
          equipment: { type: 'string', enum: [...EQUIPMENT_KINDS] },
          movementPattern: { type: 'string', enum: [...MOVEMENT_PATTERNS] },
          loadMode: { type: 'string', enum: [...LOAD_MODES] },
          perHand: { type: 'boolean' },
          defaultIncrement: { type: 'number', exclusiveMinimum: 0 },
          incrementUnit: { type: 'string', enum: ['kg', 'lb'] },
          instructions: { type: 'string' },
          notes: { type: 'string' }
        },
        required: ['name', 'primaryMuscles', 'equipment', 'movementPattern'],
        additionalProperties: false
      },
      async execute(_id, params: CreateExerciseInput, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const exercise = store.createExercise(params)
          notify({ scope: 'exercises', id: exercise.id })
          return okResult(`Created exercise "${exercise.name}" (\`${exercise.id}\`).`, { exercise })
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_update_exercise',
      label: 'Update Gym Exercise',
      description: 'Edit a custom exercise or override metadata/archive status of a built-in exercise.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          primaryMuscles: { type: 'array', items: { type: 'string', enum: [...MUSCLE_GROUPS] }, minItems: 1 },
          secondaryMuscles: { type: 'array', items: { type: 'string', enum: [...MUSCLE_GROUPS] } },
          equipment: { type: 'string', enum: [...EQUIPMENT_KINDS] },
          movementPattern: { type: 'string', enum: [...MOVEMENT_PATTERNS] },
          loadMode: { type: 'string', enum: [...LOAD_MODES] },
          perHand: { type: 'boolean' },
          defaultIncrement: { type: ['number', 'null'], exclusiveMinimum: 0 },
          incrementUnit: { type: ['string', 'null'], enum: ['kg', 'lb', null] },
          instructions: { type: 'string' },
          notes: { type: 'string' },
          archived: { type: 'boolean' }
        },
        required: ['id'],
        additionalProperties: false
      },
      async execute(_id, params: UpdateExerciseInput & { id: string }, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const { id, ...rest } = params
          const exercise = store.updateExercise(id, rest)
          notify({ scope: 'exercises', id: exercise.id })
          return okResult(`Updated exercise "${exercise.name}" (\`${exercise.id}\`).`, { exercise })
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_delete_exercise',
      label: 'Delete Gym Exercise',
      description: 'Delete an unreferenced custom exercise, or archive a built-in/referenced exercise while preserving workout history.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false
      },
      async execute(_id, params: { id: string }, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const res = store.deleteExercise(params.id)
          notify({ scope: 'exercises', id: params.id })
          return okResult(
            res.archived
              ? `Archived exercise \`${params.id}\` (preserved historical references).`
              : `Deleted custom exercise \`${params.id}\`.`,
            res
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_get_exercise_history',
      label: 'Get Exercise History & PRs',
      description: 'Inspect past completed sessions, dynamic PRs (best e1RM, weight, set volume, or duration), and next-session progression suggestion for an exercise.',
      parameters: {
        type: 'object',
        properties: {
          exerciseId: { type: 'string' },
          limit: { type: 'integer', minimum: 1 },
          targetDate: { type: 'string' }
        },
        required: ['exerciseId'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
      async execute(_id, params: { exerciseId: string; limit?: number; targetDate?: string }, _sig, _upd, ctx) {
        try {
          const { store } = resolveStore(ctx)
          const history = store.getExerciseHistory(params.exerciseId, {
            limit: params.limit,
            targetDate: params.targetDate
          })
          const prLine = history.prs.bestE1RM
            ? `Best e1RM: ${history.prs.bestE1RM.value} ${history.prs.bestE1RM.unit} (${history.prs.bestE1RM.weight}×${history.prs.bestE1RM.reps} on ${history.prs.bestE1RM.date})`
            : history.prs.bestDurationSec
              ? `Best duration: ${history.prs.bestDurationSec.value}s on ${history.prs.bestDurationSec.date}`
              : 'No completed PRs yet'
          return okResult(
            `${history.exercise.name}: ${history.points.length} session(s). ${prLine}. Next: ${history.suggestion.summary}`,
            history
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },

    // Programs
    {
      name: 'gym_list_programs',
      label: 'List Training Programs',
      description: 'List training programs/mesocycles with computed weekly fractional muscle volume.',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: [...PROGRAM_STATUSES] }
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
      async execute(_id, params: { status?: ProgramStatus }, _sig, _upd, ctx) {
        try {
          const { store } = resolveStore(ctx)
          const programs = store.listPrograms({ status: params?.status })
          const lines = programs
            .map((p) => `- ${p.program.name} (\`${p.program.id}\`) [${p.program.status}] · ${p.program.days.length} days/wk · ${p.program.weeksCount} wks`)
            .join('\n')
          return okResult(`Found ${programs.length} program(s).${lines ? `\n${lines}` : ''}`, { programs })
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_get_program',
      label: 'Get Training Program',
      description: 'Read a specific training program with all days, exercise slots, and planned weekly fractional muscle volume.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
      async execute(_id, params: { id: string }, _sig, _upd, ctx) {
        try {
          const { store } = resolveStore(ctx)
          const item = store.getProgram(params.id)
          return okResult(
            `Program "${item.program.name}" (${item.program.status}, ${item.program.days.length} days, ${item.program.weeksCount} weeks).`,
            item
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_create_program',
      label: 'Create Training Program',
      description: 'Create a structured strength/hypertrophy program or mesocycle. Activating it automatically demotes any previously active program to draft.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          objective: { type: 'string', enum: [...TRAINING_OBJECTIVES] },
          status: { type: 'string', enum: [...PROGRAM_STATUSES] },
          weeksCount: { type: 'integer', minimum: 1, maximum: 52 },
          deloadWeek: { type: ['integer', 'null'], minimum: 1, maximum: 52 },
          startDate: { type: ['string', 'null'] },
          progressionModel: { type: 'string', enum: [...PROGRESSION_MODELS] },
          days: { type: 'array', items: PROGRAM_DAY_SCHEMA }
        },
        required: ['name', 'days'],
        additionalProperties: false
      },
      async execute(_id, params: CreateProgramInput, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const item = store.createProgram(params)
          notify({ scope: 'programs', id: item.program.id })
          return okResult(
            `Created program "${item.program.name}" (\`${item.program.id}\`, ${item.program.days.length} days).`,
            item
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_update_program',
      label: 'Update Training Program',
      description: 'Update a program’s metadata, status (e.g., activate), mesocycle weeks/deload, progression model, or days/exercise slots.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          objective: { type: 'string', enum: [...TRAINING_OBJECTIVES] },
          status: { type: 'string', enum: [...PROGRAM_STATUSES] },
          weeksCount: { type: 'integer', minimum: 1, maximum: 52 },
          deloadWeek: { type: ['integer', 'null'], minimum: 1, maximum: 52 },
          startDate: { type: ['string', 'null'] },
          progressionModel: { type: 'string', enum: [...PROGRESSION_MODELS] },
          days: { type: 'array', items: PROGRAM_DAY_SCHEMA }
        },
        required: ['id'],
        additionalProperties: false
      },
      async execute(_id, params: UpdateProgramInput & { id: string }, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const { id, ...rest } = params
          const item = store.updateProgram(id, rest)
          notify({ scope: 'programs', id })
          return okResult(`Updated program "${item.program.name}" (${item.program.status}).`, item)
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_delete_program',
      label: 'Delete Training Program',
      description: 'Delete a training program file (historical workouts referencing it remain intact).',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false
      },
      async execute(_id, params: { id: string }, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const res = store.deleteProgram(params.id)
          notify({ scope: 'programs', id: params.id })
          return okResult(`Deleted program \`${params.id}\`.`, res)
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_start_program_workout',
      label: 'Start Program Workout on Date',
      description: 'Instantiate a ProgramDay as a planned (or completed) workout on a given date with live progression suggestions.',
      parameters: {
        type: 'object',
        properties: {
          programId: { type: 'string' },
          programDayId: { type: 'string' },
          date: { type: 'string' },
          status: { type: 'string', enum: [...WORKOUT_STATUSES] },
          mesocycleWeek: { type: ['integer', 'null'], minimum: 1 },
          isDeload: { type: 'boolean' }
        },
        required: ['programId', 'programDayId', 'date'],
        additionalProperties: false
      },
      async execute(_id, params: StartProgramWorkoutInput, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const workout = store.startProgramWorkout(params)
          notify({ scope: 'workouts', date: workout.session.date, id: workout.session.id })
          return okResult(
            `Started "${workout.session.title}" on ${workout.session.date} (${workout.session.exercises.length} exercises${workout.session.isDeload ? ', deload' : ''}).`,
            workout
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_schedule_program_week',
      label: 'Schedule Program Week',
      description: 'Schedule all weekday-assigned days of a program onto the 7-day window starting at weekStartDate, skipping duplicates.',
      parameters: {
        type: 'object',
        properties: {
          programId: { type: 'string' },
          weekStartDate: { type: 'string' },
          mesocycleWeek: { type: ['integer', 'null'], minimum: 1 },
          isDeload: { type: 'boolean' }
        },
        required: ['programId', 'weekStartDate'],
        additionalProperties: false
      },
      async execute(_id, params: ScheduleProgramWeekInput, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const res = store.scheduleProgramWeek(params)
          notify({ scope: 'workouts', count: res.created.length })
          return okResult(
            `Scheduled ${res.created.length} workout(s) starting ${params.weekStartDate}${res.skippedDates.length > 0 ? ` (skipped ${res.skippedDates.length} existing)` : ''}.`,
            res
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },

    // Workouts
    {
      name: 'gym_get_workout_day',
      label: 'Get Workout Day',
      description: 'Read all workouts, progression cues, PR badges, and body metrics for a calendar date (defaults to today).',
      parameters: {
        type: 'object',
        properties: { date: { type: 'string' } },
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
      async execute(_id, params: { date?: string }, _sig, _upd, ctx) {
        try {
          const { store } = resolveStore(ctx)
          const date = params?.date ?? formatLocalDate()
          const day = store.getWorkoutDay(date)
          return okResult(
            `${day.date}: ${day.sessions.length} workout(s) (${day.dayStats.workingSets} working sets, ${day.dayStats.tonnage} ${day.dayStats.tonnageUnit} tonnage${day.dayStats.prCount > 0 ? `, ${day.dayStats.prCount} PR(s)` : ''}).`,
            day
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_list_workout_range',
      label: 'List Workouts in Date Range',
      description: 'List workout sessions across [startDate, endDate] with optional status or programId filters.',
      parameters: {
        type: 'object',
        properties: {
          startDate: { type: 'string' },
          endDate: { type: 'string' },
          status: { type: 'string', enum: [...WORKOUT_STATUSES] },
          programId: { type: 'string' }
        },
        required: ['startDate', 'endDate'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
      async execute(_id, params: ListWorkoutRangeInput, _sig, _upd, ctx) {
        try {
          const { store } = resolveStore(ctx)
          const sessions = store.listWorkoutRange(params)
          return okResult(
            `Found ${sessions.length} workout(s) from ${params.startDate} to ${params.endDate}.`,
            { sessions }
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_create_workout',
      label: 'Create or Log Workout',
      description:
        'Create a planned workout or log a completed workout in one step (pass status: "completed"; omitted set.completed defaults to true).',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string' },
          title: { type: 'string' },
          status: { type: 'string', enum: [...WORKOUT_STATUSES] },
          weightUnit: { type: 'string', enum: ['kg', 'lb'] },
          programId: { type: ['string', 'null'] },
          programDayId: { type: ['string', 'null'] },
          mesocycleWeek: { type: ['integer', 'null'], minimum: 1 },
          isDeload: { type: 'boolean' },
          durationMin: { type: ['number', 'null'], minimum: 0 },
          sessionRpe: { type: ['number', 'null'], minimum: 1, maximum: 10 },
          notes: { type: 'string' },
          exercises: { type: 'array', items: WORKOUT_EXERCISE_SCHEMA }
        },
        required: ['date', 'title'],
        additionalProperties: false
      },
      async execute(_id, params: CreateWorkoutInput, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const workout = store.createWorkout(params)
          notify({ scope: 'workouts', date: workout.session.date, id: workout.session.id })
          return okResult(
            `${workout.session.status === 'completed' ? 'Logged' : 'Planned'} "${workout.session.title}" on ${workout.session.date} (${workout.stats.workingSets} working sets, ${workout.stats.tonnage} ${workout.stats.tonnageUnit}${workout.stats.prCount > 0 ? `, ${workout.stats.prCount} PR(s)!` : ''}).`,
            workout
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_update_workout',
      label: 'Update Workout',
      description: 'Update workout title, notes, exercises/sets, duration/RPE, status, or reschedule to newDate.',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string' },
          id: { type: 'string' },
          newDate: { type: 'string' },
          title: { type: 'string' },
          status: { type: 'string', enum: [...WORKOUT_STATUSES] },
          weightUnit: { type: 'string', enum: ['kg', 'lb'] },
          durationMin: { type: ['number', 'null'], minimum: 0 },
          sessionRpe: { type: ['number', 'null'], minimum: 1, maximum: 10 },
          notes: { type: 'string' },
          exercises: { type: 'array', items: WORKOUT_EXERCISE_SCHEMA }
        },
        required: ['date', 'id'],
        additionalProperties: false
      },
      async execute(_id, params: UpdateWorkoutInput & { date: string; id: string }, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const { date, id, ...rest } = params
          const workout = store.updateWorkout(date, id, rest)
          notify({ scope: 'workouts', date: workout.session.date, id })
          return okResult(`Updated workout "${workout.session.title}" on ${workout.session.date}.`, workout)
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_complete_workout',
      label: 'Complete Workout',
      description:
        'Mark a planned workout completed. uncheckedMode defaults to "auto" (auto-completes filled sets if 0 sets were checked, or preserves unchecked sets if some were selectively ticked).',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string' },
          id: { type: 'string' },
          completedAt: { type: 'string' },
          durationMin: { type: ['number', 'null'], minimum: 0 },
          sessionRpe: { type: ['number', 'null'], minimum: 1, maximum: 10 },
          uncheckedMode: {
            type: 'string',
            enum: ['auto', 'complete_filled', 'complete_all', 'keep_unchecked']
          }
        },
        required: ['date', 'id'],
        additionalProperties: false
      },
      async execute(_id, params: CompleteWorkoutInput & { date: string; id: string }, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const { date, id, ...rest } = params
          const workout = store.completeWorkout(date, id, rest)
          notify({ scope: 'workouts', date, id })
          return okResult(
            `Completed "${workout.session.title}" (${workout.stats.workingSets} working sets, ${workout.stats.tonnage} ${workout.stats.tonnageUnit}${workout.stats.prCount > 0 ? `, ${workout.stats.prCount} PR(s)!` : ''}).`,
            workout
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_delete_workout',
      label: 'Delete Workout',
      description: 'Delete a workout session from a calendar date.',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string' },
          id: { type: 'string' }
        },
        required: ['date', 'id'],
        additionalProperties: false
      },
      async execute(_id, params: { date: string; id: string }, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const res = store.deleteWorkout(params.date, params.id)
          notify({ scope: 'workouts', date: params.date, id: params.id })
          return okResult(`Deleted workout \`${params.id}\` on ${params.date}.`, res)
        } catch (err) {
          return errorResult(err)
        }
      }
    },

    // Body Metrics
    {
      name: 'gym_log_body_metrics',
      label: 'Log Body & Readiness Metrics',
      description: 'Log or update daily body weight, body fat %, readiness (sleepHours, energy, soreness, motivation), and body circumference measurements.',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string' },
          bodyWeight: { type: ['number', 'null'], exclusiveMinimum: 0 },
          weightUnit: { type: 'string', enum: ['kg', 'lb'] },
          bodyFatPct: { type: ['number', 'null'], minimum: 1, maximum: 70 },
          readiness: {
            type: ['object', 'null'],
            properties: {
              sleepHours: { type: ['number', 'null'], minimum: 0, maximum: 24 },
              energy: { type: ['integer', 'null'], minimum: 1, maximum: 5 },
              soreness: { type: ['integer', 'null'], minimum: 1, maximum: 5 },
              motivation: { type: ['integer', 'null'], minimum: 1, maximum: 5 }
            },
            additionalProperties: false
          },
          measurements: MEASUREMENTS_SCHEMA,
          notes: { type: ['string', 'null'] }
        },
        required: ['date'],
        additionalProperties: false
      },
      async execute(_id, params: UpsertBodyMetricsInput, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const entry = store.upsertBodyMetrics(params)
          notify({ scope: 'metrics', date: entry.date })
          const weightPart =
            entry.bodyWeight != null ? `${entry.bodyWeight} ${entry.weightUnit ?? 'kg'}` : 'metrics updated'
          return okResult(`Saved body check-in for ${entry.date} (${weightPart}).`, { entry })
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_list_body_metrics',
      label: 'List Body Metrics',
      description: 'List chronological daily body weight, readiness, and circumference logs with optional startDate/endDate bounds.',
      parameters: {
        type: 'object',
        properties: {
          startDate: { type: 'string' },
          endDate: { type: 'string' }
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
      async execute(_id, params: { startDate?: string; endDate?: string }, _sig, _upd, ctx) {
        try {
          const { store } = resolveStore(ctx)
          const entries = store.listBodyMetrics(params ?? {})
          return okResult(`Found ${entries.length} body metric entry(ies).`, { entries })
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_delete_body_metrics',
      label: 'Delete Body Metrics Entry',
      description: 'Delete the body metric check-in for a specific calendar date.',
      parameters: {
        type: 'object',
        properties: { date: { type: 'string' } },
        required: ['date'],
        additionalProperties: false
      },
      async execute(_id, params: { date: string }, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const res = store.deleteBodyMetrics(params.date)
          notify({ scope: 'metrics', date: params.date })
          return okResult(
            res.deleted
              ? `Deleted body check-in for ${params.date}.`
              : `No body check-in existed for ${params.date}.`,
            res
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },

    // Analytics
    {
      name: 'gym_get_progress_summary',
      label: 'Get Gym Progress Summary',
      description:
        'Return goal-aware progress analytics: 7-day rolling body weight trend & weekly rate vs target, fractional weekly muscle volume vs landmarks, sessions completed this week, active mesocycle week, measurement deltas, and recent PRs.',
      parameters: {
        type: 'object',
        properties: {
          referenceDate: { type: 'string', description: 'Optional YYYY-MM-DD date (defaults to today).' }
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
      async execute(_id, params: { referenceDate?: string }, _sig, _upd, ctx) {
        try {
          const { store } = resolveStore(ctx)
          const summary = store.getProgressSummary(params?.referenceDate)
          const bw = summary.bodyWeightTrend
          const bwText =
            bw.latest7dAvg != null
              ? `${bw.latest7dAvg} ${bw.unit} 7d avg (${bw.weeklyRate != null ? `${bw.weeklyRate >= 0 ? '+' : ''}${bw.weeklyRate} ${bw.unit}/wk` : 'n/a'})`
              : 'no weigh-ins yet'
          return okResult(
            `Progress (${summary.weekStart}..${summary.weekEnd}) · ${OBJECTIVE_LABELS[summary.objective]} · ${summary.sessionsCompletedThisWeek}/${summary.weeklySessionsTarget} sessions · Weight: ${bwText} · Recent PRs: ${summary.recentPRs.length}`,
            summary
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    }
  ]
}

export default function gymExtension(pi: PiExtensionAPI): void {
  for (const tool of createGymTools()) {
    pi.registerTool(tool)
  }
}
