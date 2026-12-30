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
import { MUSCLE_LABELS } from './src/shared/exercise-catalog'
import { formatLocalDate, isValidCalendarDate } from './src/shared/gym-calc'
import {
  EQUIPMENT_KINDS,
  EXTENSION_ID,
  LOAD_MODES,
  MEASUREMENT_KEYS,
  MOVEMENT_PATTERNS,
  MUSCLE_GROUPS,
  PROGRAM_STATUSES,
  WORKOUT_STATUSES,
  type CompleteWorkoutInput,
  type CreateExerciseInput,
  type CreateProgramInput,
  type CreateSnapshotInput,
  type CreateWorkoutInput,
  type GymGlobalBridge,
  type GymNavigationPayload,
  type GymView,
  type ListExercisesFilter,
  type ListWorkoutRangeInput,
  type ProgramStatus,
  type ScheduleProgramWeekInput,
  type SetExerciseImageInput,
  type StartProgramWorkoutInput,
  type UpdateExerciseInput,
  type UpdateProgramInput,
  type UpdateSettingsInput,
  type UpdateSnapshotInput,
  type UpdateWorkoutInput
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
  const sameVault = Boolean(bridge && bridgeVault && path.resolve(bridgeVault) === targetVault)
  // Always instantiate this bundle's own stateless GymStore so hot-reloading main.mjs
  // while an older/newer Pi session is alive can never mismatch return shapes.
  return {
    store: new GymStore(targetVault),
    notify: sameVault ? (payload) => bridge!.notifyChanged(payload) : () => {}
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
    weight: { type: 'number', minimum: 0 },
    reps: { type: 'integer', minimum: 0 },
    durationSec: { type: ['integer', 'null'], minimum: 0 },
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
    notes: { type: 'string' }
  },
  required: ['exerciseId'],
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

const CUSTOM_METRICS_SCHEMA = {
  type: ['array', 'null'],
  items: {
    type: 'object',
    properties: {
      label: { type: 'string' },
      value: { type: 'number' },
      unit: { type: 'string' }
    },
    required: ['label', 'value', 'unit'],
    additionalProperties: false
  }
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
          return {
            error: `Invalid view "${String(params.view)}". Expected day, programs, exercises, or progress.`
          }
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

    // Settings
    {
      name: 'gym_get_settings',
      label: 'Get Gym Settings',
      description: 'Read preferred weight unit (kg/lb) and measurement length unit (cm/in).',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, idempotentHint: true },
      async execute(_id, _params, _sig, _upd, ctx) {
        try {
          const { store } = resolveStore(ctx)
          const settings = store.getSettings()
          return okResult(`Units: ${settings.weightUnit} / ${settings.lengthUnit}`, { settings })
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_update_settings',
      label: 'Update Gym Settings',
      description: 'Update preferred weight unit (kg/lb) or measurement length unit (cm/in).',
      parameters: {
        type: 'object',
        properties: {
          weightUnit: { type: 'string', enum: ['kg', 'lb'] },
          lengthUnit: { type: 'string', enum: ['cm', 'in'] }
        },
        additionalProperties: false
      },
      async execute(_id, params: UpdateSettingsInput, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const settings = store.updateSettings(params ?? {})
          notify({ scope: 'settings' })
          return okResult(`Updated units: ${settings.weightUnit} / ${settings.lengthUnit}.`, {
            settings
          })
        } catch (err) {
          return errorResult(err)
        }
      }
    },

    // Exercises
    {
      name: 'gym_list_exercises',
      label: 'List Gym Exercises',
      description:
        'Search and filter built-in and custom gym exercises by query, muscle group, equipment, or load mode.',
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
            .map(
              (e) =>
                `- ${e.name} (\`${e.id}\`, ${e.equipment}, primary: ${e.primaryMuscles.map((m) => MUSCLE_LABELS[m]).join(', ')})`
            )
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
      description:
        'Create a custom exercise with primary/secondary muscles, equipment, movement pattern, and load mode.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          primaryMuscles: {
            type: 'array',
            items: { type: 'string', enum: [...MUSCLE_GROUPS] },
            minItems: 1
          },
          secondaryMuscles: {
            type: 'array',
            items: { type: 'string', enum: [...MUSCLE_GROUPS] }
          },
          equipment: { type: 'string', enum: [...EQUIPMENT_KINDS] },
          movementPattern: { type: 'string', enum: [...MOVEMENT_PATTERNS] },
          loadMode: { type: 'string', enum: [...LOAD_MODES] },
          perHand: { type: 'boolean' },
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
          primaryMuscles: {
            type: 'array',
            items: { type: 'string', enum: [...MUSCLE_GROUPS] },
            minItems: 1
          },
          secondaryMuscles: {
            type: 'array',
            items: { type: 'string', enum: [...MUSCLE_GROUPS] }
          },
          equipment: { type: 'string', enum: [...EQUIPMENT_KINDS] },
          movementPattern: { type: 'string', enum: [...MOVEMENT_PATTERNS] },
          loadMode: { type: 'string', enum: [...LOAD_MODES] },
          perHand: { type: 'boolean' },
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
      description:
        'Delete an unreferenced custom exercise, or archive a built-in/referenced exercise while preserving workout history.',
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
      name: 'gym_set_exercise_image',
      label: 'Set Gym Exercise Image',
      description:
        'Attach or replace an optional reference image (PNG, JPEG, WebP, or GIF, <= 10 MB) for an exercise from a vault sourcePath or base64 payload. Displays beside the sets table in workout sessions.',
      parameters: {
        type: 'object',
        properties: {
          exerciseId: { type: 'string' },
          sourcePath: {
            type: 'string',
            description: 'Vault-relative (or in-vault absolute) path to an image file.'
          },
          filename: {
            type: 'string',
            description: 'Filename with extension (e.g. "press.png") when passing raw base64.'
          },
          base64: {
            type: 'string',
            description: 'Base64-encoded image bytes or image data URL.'
          }
        },
        required: ['exerciseId'],
        additionalProperties: false
      },
      async execute(_id, params: SetExerciseImageInput & { exerciseId: string }, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const { exerciseId, ...rest } = params
          const res = store.setExerciseImage(exerciseId, rest)
          notify({ scope: 'exercises', id: exerciseId })
          return okResult(
            `Saved image for "${res.exercise.name}" (\`${res.imagePath}\`).`,
            res
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_delete_exercise_image',
      label: 'Delete Gym Exercise Image',
      description: 'Remove the optional reference image from an exercise.',
      parameters: {
        type: 'object',
        properties: {
          exerciseId: { type: 'string' }
        },
        required: ['exerciseId'],
        additionalProperties: false
      },
      async execute(_id, params: { exerciseId: string }, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const res = store.deleteExerciseImage(params.exerciseId)
          notify({ scope: 'exercises', id: params.exerciseId })
          return okResult(
            res.deleted
              ? `Removed image from "${res.exercise.name}".`
              : `"${res.exercise.name}" had no image attached.`,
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
      description:
        'Inspect weight & repetition history and dynamic PRs (best e1RM, weight, set volume, or duration) for an exercise across all programs.',
      parameters: {
        type: 'object',
        properties: {
          exerciseId: { type: 'string' },
          limit: { type: 'integer', minimum: 1 }
        },
        required: ['exerciseId'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
      async execute(_id, params: { exerciseId: string; limit?: number }, _sig, _upd, ctx) {
        try {
          const { store } = resolveStore(ctx)
          const history = store.getExerciseHistory(params.exerciseId, { limit: params.limit })
          const prLine = history.prs.bestE1RM
            ? `Best e1RM: ${history.prs.bestE1RM.value} ${history.prs.bestE1RM.unit} (${history.prs.bestE1RM.weight}×${history.prs.bestE1RM.reps} on ${history.prs.bestE1RM.date})`
            : history.prs.bestDurationSec
              ? `Best duration: ${history.prs.bestDurationSec.value}s on ${history.prs.bestDurationSec.date}`
              : 'No completed PRs yet'
          return okResult(`${history.exercise.name}: ${history.points.length} session(s). ${prLine}.`, history)
        } catch (err) {
          return errorResult(err)
        }
      }
    },

    // Programs
    {
      name: 'gym_list_programs',
      label: 'List Training Programs',
      description: 'List training programs (workouts and ordered exercises). At most one program is active at a time.',
      parameters: {
        type: 'object',
        properties: { status: { type: 'string', enum: [...PROGRAM_STATUSES] } },
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
      async execute(_id, params: { status?: ProgramStatus }, _sig, _upd, ctx) {
        try {
          const { store } = resolveStore(ctx)
          const programs = store.listPrograms({ status: params?.status })
          const lines = programs
            .map((p) => `- ${p.name} (\`${p.id}\`) [${p.status}] · ${p.days.length} workouts`)
            .join('\n')
          return okResult(`Found ${programs.length} program(s).${lines ? `\n${lines}` : ''}`, {
            programs
          })
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_get_program',
      label: 'Get Training Program',
      description: 'Read a training program with its workouts and ordered exercises.',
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
          const program = store.getProgram(params.id)
          return okResult(
            `Program "${program.name}" (${program.status}, ${program.days.length} workouts).`,
            { program }
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_create_program',
      label: 'Create Training Program',
      description:
        'Create a training program defining workouts and their exercises (sets and reps are logged per session). Setting status="active" demotes any previously active program to draft.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          status: { type: 'string', enum: [...PROGRAM_STATUSES] },
          days: { type: 'array', items: PROGRAM_DAY_SCHEMA }
        },
        required: ['name', 'days'],
        additionalProperties: false
      },
      async execute(_id, params: CreateProgramInput, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const program = store.createProgram(params)
          notify({ scope: 'programs', id: program.id })
          return okResult(
            `Created program "${program.name}" (\`${program.id}\`, ${program.days.length} workouts).`,
            { program }
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_update_program',
      label: 'Update Training Program',
      description: 'Update a program’s name, description, status (e.g., activate), or workouts/exercises.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          status: { type: 'string', enum: [...PROGRAM_STATUSES] },
          days: { type: 'array', items: PROGRAM_DAY_SCHEMA }
        },
        required: ['id'],
        additionalProperties: false
      },
      async execute(_id, params: UpdateProgramInput & { id: string }, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const { id, ...rest } = params
          const program = store.updateProgram(id, rest)
          notify({ scope: 'programs', id })
          return okResult(`Updated program "${program.name}" (${program.status}).`, { program })
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_delete_program',
      label: 'Delete Training Program',
      description: 'Delete a training program file (historical workouts remain intact).',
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
      description: 'Instantiate a program workout on a calendar date ready for logging sets, weights, and reps.',
      parameters: {
        type: 'object',
        properties: {
          programId: { type: 'string' },
          programDayId: { type: 'string' },
          date: { type: 'string' },
          status: { type: 'string', enum: [...WORKOUT_STATUSES] }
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
            `Started "${workout.session.title}" on ${workout.session.date} (${workout.session.exercises.length} exercises).`,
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
      description: 'Schedule all weekday-assigned workouts of a program onto the 7-day window starting at weekStartDate, skipping duplicates.',
      parameters: {
        type: 'object',
        properties: {
          programId: { type: 'string' },
          weekStartDate: { type: 'string' }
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
      description: 'Read all workouts, previous-session references, and PR badges for a calendar date (defaults to today).',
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
          durationMin: { type: ['number', 'null'], minimum: 0 },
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
      description: 'Update workout title, notes, exercises/sets, duration, status, or reschedule to newDate.',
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
      description: 'Mark a planned workout completed.',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string' },
          id: { type: 'string' },
          completedAt: { type: 'string' },
          durationMin: { type: ['number', 'null'], minimum: 0 },
          uncheckedMode: {
            type: 'string',
            enum: ['auto', 'complete_filled', 'complete_all', 'keep_unchecked']
          }
        },
        required: ['date', 'id'],
        additionalProperties: false
      },
      async execute(
        _id,
        params: CompleteWorkoutInput & { date: string; id: string },
        _sig,
        _upd,
        ctx
      ) {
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

    // Progress Snapshots
    {
      name: 'gym_list_snapshots',
      label: 'List Progress Snapshots',
      description: 'List timestamped progress snapshots (weight, optional body measurements/volumes, body fat %, custom metrics, notes).',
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
          const snapshots = store.listSnapshots(params ?? {})
          return okResult(`Found ${snapshots.length} progress snapshot(s).`, { snapshots })
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_create_snapshot',
      label: 'Record Progress Snapshot',
      description:
        'Record a timestamped progress snapshot at a specific date and time (YYYY-MM-DDTHH:mm) with optional weight, body fat %, body circumferences/measurements, custom metrics, and notes.',
      parameters: {
        type: 'object',
        properties: {
          recordedAt: { type: 'string', description: 'Date & time e.g. "2026-12-30T08:15".' },
          weight: { type: ['number', 'null'], exclusiveMinimum: 0 },
          weightUnit: { type: 'string', enum: ['kg', 'lb'] },
          bodyFatPct: { type: ['number', 'null'], minimum: 1, maximum: 70 },
          measurements: MEASUREMENTS_SCHEMA,
          customMetrics: CUSTOM_METRICS_SCHEMA,
          notes: { type: ['string', 'null'] }
        },
        required: ['recordedAt'],
        additionalProperties: false
      },
      async execute(_id, params: CreateSnapshotInput, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const snapshot = store.createSnapshot(params)
          notify({ scope: 'snapshots', id: snapshot.id })
          return okResult(
            `Saved progress snapshot at ${snapshot.recordedAt}${snapshot.weight != null ? ` (${snapshot.weight} ${snapshot.weightUnit ?? 'kg'})` : ''}.`,
            { snapshot }
          )
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_update_snapshot',
      label: 'Update Progress Snapshot',
      description: 'Edit an existing progress snapshot by ID.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          recordedAt: { type: 'string' },
          weight: { type: ['number', 'null'], exclusiveMinimum: 0 },
          weightUnit: { type: 'string', enum: ['kg', 'lb'] },
          bodyFatPct: { type: ['number', 'null'], minimum: 1, maximum: 70 },
          measurements: MEASUREMENTS_SCHEMA,
          customMetrics: CUSTOM_METRICS_SCHEMA,
          notes: { type: ['string', 'null'] }
        },
        required: ['id'],
        additionalProperties: false
      },
      async execute(_id, params: UpdateSnapshotInput & { id: string }, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const { id, ...rest } = params
          const snapshot = store.updateSnapshot(id, rest)
          notify({ scope: 'snapshots', id })
          return okResult(`Updated progress snapshot \`${id}\` (${snapshot.recordedAt}).`, {
            snapshot
          })
        } catch (err) {
          return errorResult(err)
        }
      }
    },
    {
      name: 'gym_delete_snapshot',
      label: 'Delete Progress Snapshot',
      description: 'Delete a progress snapshot by ID.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false
      },
      async execute(_id, params: { id: string }, _sig, _upd, ctx) {
        try {
          const { store, notify } = resolveStore(ctx)
          const res = store.deleteSnapshot(params.id)
          notify({ scope: 'snapshots', id: params.id })
          return okResult(`Deleted progress snapshot \`${params.id}\`.`, res)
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
