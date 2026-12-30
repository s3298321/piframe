/**
 * Local-only, atomic file-backed store for `piframe-gym`.
 *
 * Stores all data lazily under `<vault>/.pi/piframe-extension-data/piframe-gym/`:
 * - `profile.json`
 * - `exercises.json` (custom exercises + overrides/archives of built-ins)
 * - `metrics.json` (chronological body weight, readiness & measurements)
 * - `programs/<slug>--<id>.json`
 * - `workouts/<YYYY-MM-DD>.json`
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  BUILT_IN_EXERCISES,
  createDefaultProfile,
  getDefaultLoadIncrements,
  getObjectivePresetDefaults
} from '../shared/exercise-catalog'
import {
  computeAllExercisePRs,
  computeBodyWeightTrend,
  computeE1RM,
  computeEffectiveLoad,
  computeExercisePRs,
  computeMeasurementDeltas,
  computeProgramWeeklyVolume,
  computeProgressionSuggestion,
  computeSessionStats,
  computeSetTonnage,
  computeWeeklyMuscleVolume,
  convertWeight,
  daysBetween,
  findNearestBodyWeight,
  formatLocalDate,
  getWeekBounds,
  getWeekdayUtc,
  isValidCalendarDate,
  round1,
  round2,
  roundToStep,
  shiftCalendarDate,
  slugify
} from '../shared/gym-calc'
import {
  EQUIPMENT_KINDS,
  GYM_REL_ROOT,
  LOAD_MODES,
  MEASUREMENT_KEYS,
  MOVEMENT_PATTERNS,
  MUSCLE_GROUPS,
  PROGRAM_STATUSES,
  PROGRESSION_MODELS,
  SET_TYPES,
  TRAINING_OBJECTIVES,
  WORKOUT_STATUSES,
  type BodyMeasurements,
  type BodyMetricEntry,
  type BodyMetricsFile,
  type CompleteWorkoutInput,
  type CreateExerciseInput,
  type CreateProgramInput,
  type CreateWorkoutInput,
  type EnrichedWorkoutExercise,
  type EnrichedWorkoutSession,
  type EquipmentKind,
  type Exercise,
  type ExerciseHistoryPoint,
  type ExerciseHistoryView,
  type ExercisesFile,
  type GymProfile,
  type GymSnapshot,
  type ListExercisesFilter,
  type ListWorkoutRangeInput,
  type LoadIncrements,
  type LoadMode,
  type MovementPattern,
  type MuscleGroup,
  type PRBadgeKind,
  type PreviousExerciseReference,
  type ProgramDay,
  type ProgramDayInput,
  type ProgramExerciseSlot,
  type ProgramStatus,
  type ProgramWithVolume,
  type ProgressSummary,
  type ProgressionModel,
  type ReadinessMetrics,
  type RecentPRItem,
  type ScheduleProgramWeekInput,
  type SetType,
  type StartProgramWorkoutInput,
  type TrainingObjective,
  type TrainingProgram,
  type UncheckedCompleteMode,
  type UpdateExerciseInput,
  type UpdateProfileInput,
  type UpdateProgramInput,
  type UpdateWorkoutInput,
  type UpsertBodyMetricsInput,
  type VolumeLandmarkRange,
  type WeightUnit,
  type WorkoutDayFile,
  type WorkoutDayView,
  type WorkoutExerciseEntry,
  type WorkoutExerciseInput,
  type WorkoutSession,
  type WorkoutSet,
  type WorkoutSetInput,
  type WorkoutStatus
} from '../shared/types'

const VALID_MUSCLES = new Set<string>(MUSCLE_GROUPS)
const VALID_EQUIPMENT = new Set<string>(EQUIPMENT_KINDS)
const VALID_MOVEMENTS = new Set<string>(MOVEMENT_PATTERNS)
const VALID_LOAD_MODES = new Set<string>(LOAD_MODES)
const VALID_OBJECTIVES = new Set<string>(TRAINING_OBJECTIVES)
const VALID_SET_TYPES = new Set<string>(SET_TYPES)
const VALID_PROGRAM_STATUSES = new Set<string>(PROGRAM_STATUSES)
const VALID_PROGRESSION_MODELS = new Set<string>(PROGRESSION_MODELS)
const VALID_WORKOUT_STATUSES = new Set<string>(WORKOUT_STATUSES)
const VALID_UNCHECKED_MODES = new Set<string>([
  'auto',
  'complete_filled',
  'complete_all',
  'keep_unchecked'
])

export class GymValidationError extends Error {
  readonly code = 'EVALIDATION'
  constructor(message: string) {
    super(message)
    this.name = 'GymValidationError'
  }
}

export class GymNotFoundError extends Error {
  readonly code = 'ENOTFOUND'
  constructor(message: string) {
    super(message)
    this.name = 'GymNotFoundError'
  }
}

export class GymConflictError extends Error {
  readonly code = 'ECONFLICT'
  constructor(message: string) {
    super(message)
    this.name = 'GymConflictError'
  }
}

function shortId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`
}

function nowIso(): string {
  return new Date().toISOString()
}

function resolveRealAncestor(targetPath: string): string {
  let current = path.resolve(targetPath)
  const missing: string[] = []
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current)
    if (parent === current) break
    missing.unshift(path.basename(current))
    current = parent
  }
  const realBase = fs.existsSync(current) ? fs.realpathSync(current) : current
  return path.join(realBase, ...missing)
}

function isWithinRoot(rootReal: string, candidateReal: string): boolean {
  const rel = path.relative(rootReal, candidateReal)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function readJsonFile<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null
  const raw = fs.readFileSync(filePath, 'utf8')
  return JSON.parse(raw) as T
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
  const serialized = `${JSON.stringify(data, null, 2)}\n`
  fs.writeFileSync(tmpPath, serialized, 'utf8')
  fs.renameSync(tmpPath, filePath)
}

function requireValidDate(date: string, fieldName = 'date'): string {
  if (typeof date !== 'string' || !isValidCalendarDate(date)) {
    throw new GymValidationError(`Invalid ${fieldName} "${String(date)}": expected YYYY-MM-DD`)
  }
  return date
}

function validateSafeSegment(segment: string, fieldName: string): string {
  if (
    typeof segment !== 'string' ||
    segment.length === 0 ||
    segment.includes('/') ||
    segment.includes('\\') ||
    segment.includes('..') ||
    segment.includes('\0')
  ) {
    throw new GymValidationError(`Invalid ${fieldName}: "${String(segment)}"`)
  }
  return segment
}

function isSameIncrements(a: LoadIncrements, b: LoadIncrements): boolean {
  return (
    a.barbell === b.barbell &&
    a.dumbbell === b.dumbbell &&
    a.machine === b.machine &&
    a.cable === b.cable &&
    a.other === b.other
  )
}

function normalizeMuscles(list: readonly MuscleGroup[], fieldName: string, requireNonEmpty: boolean): MuscleGroup[] {
  if (!Array.isArray(list)) {
    throw new GymValidationError(`${fieldName} must be an array`)
  }
  const seen = new Set<MuscleGroup>()
  const out: MuscleGroup[] = []
  for (const m of list) {
    if (!VALID_MUSCLES.has(m)) {
      throw new GymValidationError(`Invalid muscle group "${String(m)}" in ${fieldName}`)
    }
    if (!seen.has(m)) {
      seen.add(m)
      out.push(m)
    }
  }
  if (requireNonEmpty && out.length === 0) {
    throw new GymValidationError(`${fieldName} must contain at least one muscle group`)
  }
  return out
}

function isFilledSet(set: WorkoutSet, exercise: Exercise | undefined): boolean {
  const mode = exercise?.loadMode ?? 'external'
  if (mode === 'timed') {
    return typeof set.durationSec === 'number' && set.durationSec > 0
  }
  if (mode === 'bodyweight' || mode === 'assisted') {
    return set.reps > 0
  }
  return set.weight > 0 && set.reps > 0
}

export class GymStore {
  private readonly vaultPath: string
  private readonly rootDir: string

  constructor(vaultPath: string) {
    if (!vaultPath || typeof vaultPath !== 'string') {
      throw new GymValidationError('vaultPath is required')
    }
    this.vaultPath = path.resolve(vaultPath)
    this.rootDir = path.join(this.vaultPath, GYM_REL_ROOT)
  }

  getRootDir(): string {
    return this.rootDir
  }

  private resolveContained(...segments: string[]): string {
    for (const seg of segments) {
      validateSafeSegment(seg, 'path segment')
    }
    const target = path.resolve(this.rootDir, ...segments)
    const rootReal = resolveRealAncestor(this.rootDir)
    const targetReal = resolveRealAncestor(target)
    if (!isWithinRoot(rootReal, targetReal)) {
      throw new GymValidationError(`Path escapes gym data root: ${segments.join('/')}`)
    }
    return target
  }

  private profilePath(): string {
    return this.resolveContained('profile.json')
  }

  private exercisesPath(): string {
    return this.resolveContained('exercises.json')
  }

  private metricsPath(): string {
    return this.resolveContained('metrics.json')
  }

  private programsDir(): string {
    return this.resolveContained('programs')
  }

  private workoutsDir(): string {
    return this.resolveContained('workouts')
  }

  private workoutFilePath(date: string): string {
    requireValidDate(date)
    return this.resolveContained('workouts', `${date}.json`)
  }

  private programFilePath(slug: string, id: string): string {
    validateSafeSegment(slug, 'program slug')
    validateSafeSegment(id, 'program id')
    return this.resolveContained('programs', `${slug}--${id}.json`)
  }

  // ===========================================================================
  // Profile
  // ===========================================================================

  getProfile(): GymProfile {
    const fallback = createDefaultProfile('hypertrophy', 'kg')
    const filePath = this.profilePath()
    const raw = readJsonFile<Partial<GymProfile>>(filePath)
    if (!raw) return fallback

    const objective: TrainingObjective = VALID_OBJECTIVES.has(String(raw.objective))
      ? (raw.objective as TrainingObjective)
      : fallback.objective
    const weightUnit: WeightUnit = raw.weightUnit === 'lb' ? 'lb' : 'kg'
    const lengthUnit = raw.lengthUnit === 'in' ? 'in' : raw.lengthUnit === 'cm' ? 'cm' : fallback.lengthUnit
    const effortMetric = raw.effortMetric === 'rpe' ? 'rpe' : 'rir'
    const weekStartsOn = raw.weekStartsOn === 'sunday' ? 'sunday' : 'monday'
    const base = createDefaultProfile(objective, weightUnit)

    const mergedLandmarks = { ...base.volumeLandmarks }
    if (raw.volumeLandmarks && typeof raw.volumeLandmarks === 'object') {
      for (const m of MUSCLE_GROUPS) {
        const entry = raw.volumeLandmarks[m]
        if (
          entry &&
          typeof entry.min === 'number' &&
          typeof entry.max === 'number' &&
          entry.min >= 0 &&
          entry.max >= entry.min
        ) {
          mergedLandmarks[m] = { min: entry.min, max: entry.max }
        }
      }
    }

    const mergedIncrements: LoadIncrements = {
      ...base.defaultLoadIncrements,
      ...(raw.defaultLoadIncrements ?? {})
    }

    return {
      version: 1,
      objective,
      weightUnit,
      lengthUnit,
      effortMetric,
      targetBodyWeight:
        typeof raw.targetBodyWeight === 'number' && Number.isFinite(raw.targetBodyWeight)
          ? raw.targetBodyWeight
          : null,
      targetWeeklyWeightChange:
        typeof raw.targetWeeklyWeightChange === 'number' &&
        Number.isFinite(raw.targetWeeklyWeightChange)
          ? raw.targetWeeklyWeightChange
          : null,
      weeklySessionsTarget:
        typeof raw.weeklySessionsTarget === 'number' && raw.weeklySessionsTarget >= 1
          ? Math.round(raw.weeklySessionsTarget)
          : base.weeklySessionsTarget,
      weekStartsOn,
      defaultLoadIncrements: mergedIncrements,
      volumeLandmarks: mergedLandmarks,
      notes: typeof raw.notes === 'string' ? raw.notes : undefined,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : base.updatedAt
    }
  }

  updateProfile(input: UpdateProfileInput): GymProfile {
    const current = this.getProfile()
    const next: GymProfile = {
      ...current,
      defaultLoadIncrements: { ...current.defaultLoadIncrements },
      volumeLandmarks: { ...current.volumeLandmarks }
    }

    if (input.objective !== undefined) {
      if (!VALID_OBJECTIVES.has(input.objective)) {
        throw new GymValidationError(`Invalid objective "${String(input.objective)}"`)
      }
      next.objective = input.objective
    }

    const prevUnit = current.weightUnit
    if (input.weightUnit !== undefined) {
      if (input.weightUnit !== 'kg' && input.weightUnit !== 'lb') {
        throw new GymValidationError(`Invalid weightUnit "${String(input.weightUnit)}"`)
      }
      next.weightUnit = input.weightUnit
    }

    if (input.lengthUnit !== undefined) {
      if (input.lengthUnit !== 'cm' && input.lengthUnit !== 'in') {
        throw new GymValidationError(`Invalid lengthUnit "${String(input.lengthUnit)}"`)
      }
      next.lengthUnit = input.lengthUnit
    }

    if (input.effortMetric !== undefined) {
      if (input.effortMetric !== 'rir' && input.effortMetric !== 'rpe') {
        throw new GymValidationError(`Invalid effortMetric "${String(input.effortMetric)}"`)
      }
      next.effortMetric = input.effortMetric
    }

    if (input.weekStartsOn !== undefined) {
      if (input.weekStartsOn !== 'monday' && input.weekStartsOn !== 'sunday') {
        throw new GymValidationError(`Invalid weekStartsOn "${String(input.weekStartsOn)}"`)
      }
      next.weekStartsOn = input.weekStartsOn
    }

    // Apply objective preset defaults before explicit overrides when requested
    if (input.applyObjectivePresetDefaults) {
      const preset = getObjectivePresetDefaults(next.objective, next.weightUnit)
      next.targetWeeklyWeightChange = preset.targetWeeklyWeightChange
      next.weeklySessionsTarget = preset.weeklySessionsTarget
      for (const m of MUSCLE_GROUPS) {
        next.volumeLandmarks[m] = { ...preset.volumeLandmarks[m] }
      }
    }

    // Handle weightUnit switch auto-conversion & standard plate increment snapping
    if (next.weightUnit !== prevUnit) {
      if (input.targetBodyWeight === undefined && current.targetBodyWeight !== null) {
        next.targetBodyWeight = round1(convertWeight(current.targetBodyWeight, prevUnit, next.weightUnit))
      }
      if (
        input.targetWeeklyWeightChange === undefined &&
        !input.applyObjectivePresetDefaults &&
        current.targetWeeklyWeightChange !== null
      ) {
        next.targetWeeklyWeightChange = roundToStep(
          convertWeight(current.targetWeeklyWeightChange, prevUnit, next.weightUnit),
          0.05
        )
      }
      const oldDefaults = getDefaultLoadIncrements(prevUnit)
      const newDefaults = getDefaultLoadIncrements(next.weightUnit)
      if (isSameIncrements(current.defaultLoadIncrements, oldDefaults)) {
        next.defaultLoadIncrements = { ...newDefaults }
      } else {
        next.defaultLoadIncrements = {
          barbell: Math.max(0.5, roundToStep(convertWeight(current.defaultLoadIncrements.barbell, prevUnit, next.weightUnit), 0.5)),
          dumbbell: Math.max(0.5, roundToStep(convertWeight(current.defaultLoadIncrements.dumbbell, prevUnit, next.weightUnit), 0.5)),
          machine: Math.max(0.5, roundToStep(convertWeight(current.defaultLoadIncrements.machine, prevUnit, next.weightUnit), 0.5)),
          cable: Math.max(0.5, roundToStep(convertWeight(current.defaultLoadIncrements.cable, prevUnit, next.weightUnit), 0.5)),
          other: Math.max(0.5, roundToStep(convertWeight(current.defaultLoadIncrements.other, prevUnit, next.weightUnit), 0.5))
        }
      }
    }

    if (input.targetBodyWeight !== undefined) {
      if (input.targetBodyWeight !== null && (!Number.isFinite(input.targetBodyWeight) || input.targetBodyWeight <= 0)) {
        throw new GymValidationError('targetBodyWeight must be a positive number or null')
      }
      next.targetBodyWeight = input.targetBodyWeight === null ? null : round2(input.targetBodyWeight)
    }

    if (input.targetWeeklyWeightChange !== undefined) {
      if (
        input.targetWeeklyWeightChange !== null &&
        !Number.isFinite(input.targetWeeklyWeightChange)
      ) {
        throw new GymValidationError('targetWeeklyWeightChange must be a finite number or null')
      }
      next.targetWeeklyWeightChange =
        input.targetWeeklyWeightChange === null ? null : round2(input.targetWeeklyWeightChange)
    }

    if (input.weeklySessionsTarget !== undefined) {
      if (!Number.isInteger(input.weeklySessionsTarget) || input.weeklySessionsTarget < 1 || input.weeklySessionsTarget > 14) {
        throw new GymValidationError('weeklySessionsTarget must be an integer between 1 and 14')
      }
      next.weeklySessionsTarget = input.weeklySessionsTarget
    }

    if (input.defaultLoadIncrements) {
      for (const key of ['barbell', 'dumbbell', 'machine', 'cable', 'other'] as const) {
        const val = input.defaultLoadIncrements[key]
        if (val !== undefined) {
          if (!Number.isFinite(val) || val <= 0) {
            throw new GymValidationError(`defaultLoadIncrements.${key} must be > 0`)
          }
          next.defaultLoadIncrements[key] = round2(val)
        }
      }
    }

    if (input.volumeLandmarks) {
      for (const [muscle, range] of Object.entries(input.volumeLandmarks)) {
        if (!VALID_MUSCLES.has(muscle) || !range) continue
        if (
          !Number.isFinite(range.min) ||
          !Number.isFinite(range.max) ||
          range.min < 0 ||
          range.max < range.min
        ) {
          throw new GymValidationError(`Invalid volume landmark range for ${muscle}`)
        }
        next.volumeLandmarks[muscle as MuscleGroup] = {
          min: round1(range.min),
          max: round1(range.max)
        }
      }
    }

    if (input.notes !== undefined) {
      next.notes = input.notes.trim() || undefined
    }

    next.updatedAt = nowIso()
    writeJsonAtomic(this.profilePath(), next)
    return next
  }

  // ===========================================================================
  // Exercises
  // ===========================================================================

  private readExercisesFile(): ExercisesFile {
    const raw = readJsonFile<Partial<ExercisesFile>>(this.exercisesPath())
    return {
      version: 1,
      custom: Array.isArray(raw?.custom) ? raw.custom : [],
      overrides: raw?.overrides && typeof raw.overrides === 'object' ? raw.overrides : {}
    }
  }

  private getAllExercisesMerged(): Exercise[] {
    const file = this.readExercisesFile()
    const merged: Exercise[] = []
    for (const builtIn of BUILT_IN_EXERCISES) {
      const ov = file.overrides[builtIn.id]
      if (ov) {
        merged.push({
          ...builtIn,
          ...ov,
          id: builtIn.id,
          isBuiltIn: true
        })
      } else {
        merged.push({ ...builtIn })
      }
    }
    for (const custom of file.custom) {
      merged.push({ ...custom, isBuiltIn: false })
    }
    return merged.sort((a, b) => a.name.localeCompare(b.name))
  }

  private getExerciseMap(): Map<string, Exercise> {
    return new Map(this.getAllExercisesMerged().map((ex) => [ex.id, ex]))
  }

  listExercises(filter: ListExercisesFilter = {}): Exercise[] {
    let list = this.getAllExercisesMerged()
    if (!filter.includeArchived) {
      list = list.filter((e) => !e.archived)
    }
    if (filter.muscle) {
      if (!VALID_MUSCLES.has(filter.muscle)) {
        throw new GymValidationError(`Invalid muscle filter "${String(filter.muscle)}"`)
      }
      list = list.filter(
        (e) =>
          e.primaryMuscles.includes(filter.muscle!) ||
          e.secondaryMuscles.includes(filter.muscle!)
      )
    }
    if (filter.equipment) {
      if (!VALID_EQUIPMENT.has(filter.equipment)) {
        throw new GymValidationError(`Invalid equipment filter "${String(filter.equipment)}"`)
      }
      list = list.filter((e) => e.equipment === filter.equipment)
    }
    if (filter.loadMode) {
      if (!VALID_LOAD_MODES.has(filter.loadMode)) {
        throw new GymValidationError(`Invalid loadMode filter "${String(filter.loadMode)}"`)
      }
      list = list.filter((e) => e.loadMode === filter.loadMode)
    }
    if (filter.query && filter.query.trim().length > 0) {
      const q = filter.query.trim().toLowerCase()
      list = list.filter(
        (e) =>
          e.name.toLowerCase().includes(q) ||
          e.id.toLowerCase().includes(q) ||
          e.equipment.toLowerCase().includes(q)
      )
    }
    return list
  }

  getExercise(id: string): Exercise {
    const found = this.getExerciseMap().get(id)
    if (!found) {
      throw new GymNotFoundError(`Exercise "${id}" not found`)
    }
    return found
  }

  createExercise(input: CreateExerciseInput): Exercise {
    const name = input.name?.trim()
    if (!name) throw new GymValidationError('Exercise name is required')
    const primaryMuscles = normalizeMuscles(input.primaryMuscles, 'primaryMuscles', true)
    const secondaryMuscles = normalizeMuscles(input.secondaryMuscles ?? [], 'secondaryMuscles', false).filter(
      (m) => !primaryMuscles.includes(m)
    )
    if (!VALID_EQUIPMENT.has(input.equipment)) {
      throw new GymValidationError(`Invalid equipment "${String(input.equipment)}"`)
    }
    if (!VALID_MOVEMENTS.has(input.movementPattern)) {
      throw new GymValidationError(`Invalid movementPattern "${String(input.movementPattern)}"`)
    }
    const loadMode: LoadMode = input.loadMode ?? 'external'
    if (!VALID_LOAD_MODES.has(loadMode)) {
      throw new GymValidationError(`Invalid loadMode "${String(loadMode)}"`)
    }

    const existingMap = this.getExerciseMap()
    const id = input.id?.trim() ? validateSafeSegment(input.id.trim(), 'exercise id') : shortId('ex')
    if (existingMap.has(id)) {
      throw new GymConflictError(`Exercise with id "${id}" already exists`)
    }

    const profile = this.getProfile()
    const now = nowIso()
    const exercise: Exercise = {
      id,
      name,
      primaryMuscles,
      secondaryMuscles,
      equipment: input.equipment as EquipmentKind,
      movementPattern: input.movementPattern as MovementPattern,
      loadMode,
      perHand: input.perHand ? true : undefined,
      defaultIncrement:
        typeof input.defaultIncrement === 'number' && input.defaultIncrement > 0
          ? round2(input.defaultIncrement)
          : undefined,
      incrementUnit:
        typeof input.defaultIncrement === 'number' && input.defaultIncrement > 0
          ? (input.incrementUnit ?? profile.weightUnit)
          : undefined,
      instructions: input.instructions?.trim() || undefined,
      notes: input.notes?.trim() || undefined,
      isBuiltIn: false,
      archived: false,
      createdAt: now,
      updatedAt: now
    }

    const file = this.readExercisesFile()
    file.custom.push(exercise)
    writeJsonAtomic(this.exercisesPath(), file)
    return exercise
  }

  updateExercise(id: string, input: UpdateExerciseInput): Exercise {
    const current = this.getExercise(id)
    const profile = this.getProfile()
    const next: Exercise = { ...current }

    if (input.name !== undefined) {
      const trimmed = input.name.trim()
      if (!trimmed) throw new GymValidationError('Exercise name cannot be empty')
      next.name = trimmed
    }
    if (input.primaryMuscles !== undefined) {
      next.primaryMuscles = normalizeMuscles(input.primaryMuscles, 'primaryMuscles', true)
      next.secondaryMuscles = next.secondaryMuscles.filter((m) => !next.primaryMuscles.includes(m))
    }
    if (input.secondaryMuscles !== undefined) {
      next.secondaryMuscles = normalizeMuscles(
        input.secondaryMuscles,
        'secondaryMuscles',
        false
      ).filter((m) => !next.primaryMuscles.includes(m))
    }
    if (input.equipment !== undefined) {
      if (!VALID_EQUIPMENT.has(input.equipment)) {
        throw new GymValidationError(`Invalid equipment "${String(input.equipment)}"`)
      }
      next.equipment = input.equipment
    }
    if (input.movementPattern !== undefined) {
      if (!VALID_MOVEMENTS.has(input.movementPattern)) {
        throw new GymValidationError(`Invalid movementPattern "${String(input.movementPattern)}"`)
      }
      next.movementPattern = input.movementPattern
    }
    if (input.loadMode !== undefined) {
      if (!VALID_LOAD_MODES.has(input.loadMode)) {
        throw new GymValidationError(`Invalid loadMode "${String(input.loadMode)}"`)
      }
      next.loadMode = input.loadMode
    }
    if (input.perHand !== undefined) {
      next.perHand = input.perHand ? true : undefined
    }
    if (input.defaultIncrement !== undefined) {
      if (input.defaultIncrement === null) {
        next.defaultIncrement = undefined
        next.incrementUnit = undefined
      } else {
        if (!Number.isFinite(input.defaultIncrement) || input.defaultIncrement <= 0) {
          throw new GymValidationError('defaultIncrement must be > 0 or null')
        }
        next.defaultIncrement = round2(input.defaultIncrement)
        next.incrementUnit = input.incrementUnit ?? next.incrementUnit ?? profile.weightUnit
      }
    } else if (input.incrementUnit !== undefined) {
      next.incrementUnit = input.incrementUnit ?? undefined
    }
    if (input.instructions !== undefined) {
      next.instructions = input.instructions.trim() || undefined
    }
    if (input.notes !== undefined) {
      next.notes = input.notes.trim() || undefined
    }
    if (input.archived !== undefined) {
      next.archived = Boolean(input.archived)
    }
    next.updatedAt = nowIso()

    const file = this.readExercisesFile()
    if (current.isBuiltIn) {
      file.overrides[id] = {
        name: next.name,
        primaryMuscles: next.primaryMuscles,
        secondaryMuscles: next.secondaryMuscles,
        equipment: next.equipment,
        movementPattern: next.movementPattern,
        loadMode: next.loadMode,
        perHand: next.perHand,
        defaultIncrement: next.defaultIncrement,
        incrementUnit: next.incrementUnit,
        instructions: next.instructions,
        notes: next.notes,
        archived: next.archived,
        updatedAt: next.updatedAt
      }
    } else {
      const idx = file.custom.findIndex((e) => e.id === id)
      if (idx === -1) throw new GymNotFoundError(`Custom exercise "${id}" not found`)
      file.custom[idx] = next
    }

    writeJsonAtomic(this.exercisesPath(), file)
    return next
  }

  private isExerciseReferenced(id: string): boolean {
    for (const prog of this.readAllProgramsRaw()) {
      for (const day of prog.days) {
        if (day.exercises.some((slot) => slot.exerciseId === id)) return true
      }
    }
    for (const session of this.readAllWorkoutsRaw()) {
      if (session.exercises.some((e) => e.exerciseId === id)) return true
    }
    return false
  }

  deleteExercise(id: string): { deleted: boolean; archived: boolean; exercise?: Exercise } {
    const existing = this.getExercise(id)
    if (existing.isBuiltIn || this.isExerciseReferenced(id)) {
      const archived = this.updateExercise(id, { archived: true })
      return { deleted: false, archived: true, exercise: archived }
    }
    const file = this.readExercisesFile()
    file.custom = file.custom.filter((e) => e.id !== id)
    writeJsonAtomic(this.exercisesPath(), file)
    return { deleted: true, archived: false }
  }

  getExerciseHistory(
    exerciseId: string,
    opts: { limit?: number; targetDate?: string } = {}
  ): ExerciseHistoryView {
    const exercise = this.getExercise(exerciseId)
    const profile = this.getProfile()
    const exerciseMap = this.getExerciseMap()
    const metrics = this.listBodyMetrics()
    const allCompleted = this.readAllWorkoutsRaw().filter((s) => s.status === 'completed')
    const prs = computeExercisePRs(exerciseId, allCompleted, exerciseMap, profile.weightUnit, metrics)

    const points: ExerciseHistoryPoint[] = []
    const sorted = [...allCompleted].sort(
      (a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt)
    )

    let latestPrevSets: WorkoutSet[] | null = null
    let latestPrevUnit: WeightUnit | null = null
    const cutoffDate = opts.targetDate ? requireValidDate(opts.targetDate, 'targetDate') : null

    for (const session of sorted) {
      const matching = session.exercises.filter((e) => e.exerciseId === exerciseId)
      if (matching.length === 0) continue
      const nearestBw = findNearestBodyWeight(metrics, session.date, profile.weightUnit)

      const combinedSets: WorkoutSet[] = []
      let topWeight = 0
      let topE1RM: number | null = null
      let sessionVolume = 0
      let workingSets = 0
      let bestDurationSec: number | null = null

      for (const entry of matching) {
        for (const set of entry.sets) {
          combinedSets.push(set)
          if (!set.completed || set.type === 'warmup') continue
          workingSets += 1
          const displayW = round2(convertWeight(set.weight, session.weightUnit, profile.weightUnit))
          if (displayW > topWeight) topWeight = displayW
          sessionVolume += computeSetTonnage(
            set,
            exercise,
            session.weightUnit,
            profile.weightUnit,
            nearestBw
          )
          if (exercise.loadMode === 'timed') {
            const dur = set.durationSec ?? 0
            if (dur > 0 && (bestDurationSec === null || dur > bestDurationSec)) {
              bestDurationSec = dur
            }
          } else if (set.type === 'working' || set.type === 'failure') {
            const eff = computeEffectiveLoad(
              set,
              exercise,
              session.weightUnit,
              profile.weightUnit,
              nearestBw
            )
            const e1rm = computeE1RM(eff, set.reps)
            if (e1rm !== null && (topE1RM === null || e1rm > topE1RM)) {
              topE1RM = e1rm
            }
          }
        }
      }

      if (workingSets > 0) {
        points.push({
          date: session.date,
          sessionId: session.id,
          sessionTitle: session.title,
          weightUnit: profile.weightUnit,
          topWeight,
          topE1RM,
          sessionVolume: round1(sessionVolume),
          workingSets,
          bestDurationSec,
          sets: combinedSets
        })
        if (!cutoffDate || session.date < cutoffDate) {
          latestPrevSets = combinedSets
          latestPrevUnit = session.weightUnit
        }
      }
    }

    const activeProgram = this.readAllProgramsRaw().find((p) => p.status === 'active')
    const matchingSlot = activeProgram?.days
      .flatMap((d) => d.exercises)
      .find((s) => s.exerciseId === exerciseId)

    const suggestion = computeProgressionSuggestion({
      exercise,
      previousSets: latestPrevSets,
      previousUnit: latestPrevUnit,
      targetUnit: profile.weightUnit,
      repRangeMin: matchingSlot?.repRangeMin ?? 8,
      repRangeMax: matchingSlot?.repRangeMax ?? 12,
      targetRir: matchingSlot?.targetRir ?? 2,
      progressionModel: activeProgram?.progressionModel ?? 'double_progression',
      slotIncrement: matchingSlot?.progressionIncrement,
      slotIncrementUnit: matchingSlot?.incrementUnit,
      profile
    })

    const limitedPoints =
      typeof opts.limit === 'number' && opts.limit > 0 ? points.slice(-opts.limit) : points

    return {
      exercise,
      prs,
      points: limitedPoints,
      suggestion
    }
  }

  // ===========================================================================
  // Programs & Mesocycles
  // ===========================================================================

  private readAllProgramsRaw(): TrainingProgram[] {
    const dir = this.programsDir()
    if (!fs.existsSync(dir)) return []
    const entries = fs.readdirSync(dir)
    const programs: TrainingProgram[] = []
    for (const fileName of entries) {
      if (!fileName.endsWith('.json')) continue
      const fullPath = this.resolveContained('programs', fileName)
      const parsed = readJsonFile<TrainingProgram>(fullPath)
      if (parsed && parsed.id) {
        programs.push(parsed)
      }
    }
    return programs.sort((a, b) => {
      const order: Record<ProgramStatus, number> = {
        active: 0,
        draft: 1,
        completed: 2,
        archived: 3
      }
      return order[a.status] - order[b.status] || b.updatedAt.localeCompare(a.updatedAt)
    })
  }

  private findProgramFileById(id: string): { filePath: string; program: TrainingProgram } | null {
    const dir = this.programsDir()
    if (!fs.existsSync(dir)) return null
    for (const fileName of fs.readdirSync(dir)) {
      if (!fileName.endsWith('.json')) continue
      const fullPath = this.resolveContained('programs', fileName)
      const parsed = readJsonFile<TrainingProgram>(fullPath)
      if (parsed && parsed.id === id) {
        return { filePath: fullPath, program: parsed }
      }
    }
    return null
  }

  private normalizeProgramDays(
    daysInput: ProgramDayInput[],
    exerciseMap: ReadonlyMap<string, Exercise>,
    profile: GymProfile
  ): ProgramDay[] {
    if (!Array.isArray(daysInput)) {
      throw new GymValidationError('Program days must be an array')
    }
    return daysInput.map((day, idx) => {
      const name = day.name?.trim() || `Day ${idx + 1}`
      if (
        day.weekday !== undefined &&
        day.weekday !== null &&
        (!Number.isInteger(day.weekday) || day.weekday < 0 || day.weekday > 6)
      ) {
        throw new GymValidationError(`Invalid weekday "${String(day.weekday)}": expected 0..6 or null`)
      }
      const slots: ProgramExerciseSlot[] = (day.exercises ?? []).map((slot) => {
        if (!exerciseMap.has(slot.exerciseId)) {
          throw new GymValidationError(`Unknown exerciseId "${slot.exerciseId}" in program day "${name}"`)
        }
        const targetSets = Math.round(slot.targetSets)
        const repRangeMin = Math.round(slot.repRangeMin)
        const repRangeMax = Math.round(slot.repRangeMax)
        if (!Number.isFinite(targetSets) || targetSets < 1) {
          throw new GymValidationError('targetSets must be >= 1')
        }
        if (!Number.isFinite(repRangeMin) || repRangeMin < 1) {
          throw new GymValidationError('repRangeMin must be >= 1')
        }
        if (!Number.isFinite(repRangeMax) || repRangeMax < repRangeMin) {
          throw new GymValidationError('repRangeMax must be >= repRangeMin')
        }
        const hasInc = typeof slot.progressionIncrement === 'number' && slot.progressionIncrement > 0
        return {
          id: slot.id?.trim() || shortId('slot'),
          exerciseId: slot.exerciseId,
          targetSets,
          repRangeMin,
          repRangeMax,
          targetRir:
            slot.targetRir === undefined
              ? 2
              : slot.targetRir === null
                ? null
                : Math.max(0, Math.min(5, round1(slot.targetRir))),
          restSec:
            slot.restSec === undefined
              ? 120
              : slot.restSec === null
                ? null
                : Math.max(0, Math.round(slot.restSec)),
          supersetGroup: slot.supersetGroup?.trim() || undefined,
          progressionIncrement: hasInc ? round2(slot.progressionIncrement!) : undefined,
          incrementUnit: hasInc ? (slot.incrementUnit ?? profile.weightUnit) : undefined,
          notes: slot.notes?.trim() || undefined
        }
      })
      return {
        id: day.id?.trim() || shortId('day'),
        name,
        weekday: day.weekday ?? null,
        notes: day.notes?.trim() || undefined,
        exercises: slots
      }
    })
  }

  private demoteOtherActivePrograms(exceptId: string): void {
    const dir = this.programsDir()
    if (!fs.existsSync(dir)) return
    for (const fileName of fs.readdirSync(dir)) {
      if (!fileName.endsWith('.json')) continue
      const fullPath = this.resolveContained('programs', fileName)
      const parsed = readJsonFile<TrainingProgram>(fullPath)
      if (parsed && parsed.id !== exceptId && parsed.status === 'active') {
        parsed.status = 'draft'
        parsed.updatedAt = nowIso()
        writeJsonAtomic(fullPath, parsed)
      }
    }
  }

  private withProgramVolume(program: TrainingProgram): ProgramWithVolume {
    const profile = this.getProfile()
    const exerciseMap = this.getExerciseMap()
    return {
      program,
      weeklyVolume: computeProgramWeeklyVolume(program, exerciseMap, profile)
    }
  }

  listPrograms(filter: { status?: ProgramStatus } = {}): ProgramWithVolume[] {
    let programs = this.readAllProgramsRaw()
    if (filter.status) {
      if (!VALID_PROGRAM_STATUSES.has(filter.status)) {
        throw new GymValidationError(`Invalid program status "${String(filter.status)}"`)
      }
      programs = programs.filter((p) => p.status === filter.status)
    }
    const profile = this.getProfile()
    const exerciseMap = this.getExerciseMap()
    return programs.map((program) => ({
      program,
      weeklyVolume: computeProgramWeeklyVolume(program, exerciseMap, profile)
    }))
  }

  getProgram(id: string): ProgramWithVolume {
    const found = this.findProgramFileById(id)
    if (!found) {
      throw new GymNotFoundError(`Program "${id}" not found`)
    }
    return this.withProgramVolume(found.program)
  }

  createProgram(input: CreateProgramInput): ProgramWithVolume {
    const name = input.name?.trim()
    if (!name) throw new GymValidationError('Program name is required')
    const profile = this.getProfile()
    const exerciseMap = this.getExerciseMap()

    const objective: TrainingObjective = input.objective ?? profile.objective
    if (!VALID_OBJECTIVES.has(objective)) {
      throw new GymValidationError(`Invalid program objective "${String(objective)}"`)
    }
    const status: ProgramStatus = input.status ?? 'draft'
    if (!VALID_PROGRAM_STATUSES.has(status)) {
      throw new GymValidationError(`Invalid program status "${String(status)}"`)
    }
    const progressionModel: ProgressionModel = input.progressionModel ?? 'double_progression'
    if (!VALID_PROGRESSION_MODELS.has(progressionModel)) {
      throw new GymValidationError(`Invalid progressionModel "${String(progressionModel)}"`)
    }
    const weeksCount = input.weeksCount ?? 6
    if (!Number.isInteger(weeksCount) || weeksCount < 1 || weeksCount > 52) {
      throw new GymValidationError('weeksCount must be an integer between 1 and 52')
    }
    const deloadWeek = input.deloadWeek ?? null
    if (deloadWeek !== null && (!Number.isInteger(deloadWeek) || deloadWeek < 1 || deloadWeek > weeksCount)) {
      throw new GymValidationError('deloadWeek must be between 1 and weeksCount, or null')
    }
    const startDate = input.startDate ? requireValidDate(input.startDate, 'startDate') : null

    const id = shortId('prog')
    const slug = slugify(name)
    const now = nowIso()
    const program: TrainingProgram = {
      version: 1,
      id,
      slug,
      name,
      description: input.description?.trim() || undefined,
      objective,
      status,
      weeksCount,
      deloadWeek,
      startDate,
      progressionModel,
      days: this.normalizeProgramDays(input.days, exerciseMap, profile),
      createdAt: now,
      updatedAt: now
    }

    if (status === 'active') {
      this.demoteOtherActivePrograms(id)
    }
    writeJsonAtomic(this.programFilePath(slug, id), program)
    return this.withProgramVolume(program)
  }

  updateProgram(id: string, input: UpdateProgramInput): ProgramWithVolume {
    const found = this.findProgramFileById(id)
    if (!found) {
      throw new GymNotFoundError(`Program "${id}" not found`)
    }
    const profile = this.getProfile()
    const exerciseMap = this.getExerciseMap()
    const next: TrainingProgram = { ...found.program }

    if (input.name !== undefined) {
      const trimmed = input.name.trim()
      if (!trimmed) throw new GymValidationError('Program name cannot be empty')
      next.name = trimmed
      next.slug = slugify(trimmed)
    }
    if (input.description !== undefined) {
      next.description = input.description.trim() || undefined
    }
    if (input.objective !== undefined) {
      if (!VALID_OBJECTIVES.has(input.objective)) {
        throw new GymValidationError(`Invalid program objective "${String(input.objective)}"`)
      }
      next.objective = input.objective
    }
    if (input.status !== undefined) {
      if (!VALID_PROGRAM_STATUSES.has(input.status)) {
        throw new GymValidationError(`Invalid program status "${String(input.status)}"`)
      }
      next.status = input.status
    }
    if (input.weeksCount !== undefined) {
      if (!Number.isInteger(input.weeksCount) || input.weeksCount < 1 || input.weeksCount > 52) {
        throw new GymValidationError('weeksCount must be an integer between 1 and 52')
      }
      next.weeksCount = input.weeksCount
    }
    if (input.deloadWeek !== undefined) {
      if (
        input.deloadWeek !== null &&
        (!Number.isInteger(input.deloadWeek) ||
          input.deloadWeek < 1 ||
          input.deloadWeek > next.weeksCount)
      ) {
        throw new GymValidationError('deloadWeek must be between 1 and weeksCount, or null')
      }
      next.deloadWeek = input.deloadWeek
    } else if (next.deloadWeek !== null && next.deloadWeek > next.weeksCount) {
      next.deloadWeek = null
    }
    if (input.startDate !== undefined) {
      next.startDate = input.startDate ? requireValidDate(input.startDate, 'startDate') : null
    }
    if (input.progressionModel !== undefined) {
      if (!VALID_PROGRESSION_MODELS.has(input.progressionModel)) {
        throw new GymValidationError(`Invalid progressionModel "${String(input.progressionModel)}"`)
      }
      next.progressionModel = input.progressionModel
    }
    if (input.days !== undefined) {
      next.days = this.normalizeProgramDays(input.days, exerciseMap, profile)
    }

    next.updatedAt = nowIso()
    if (next.status === 'active') {
      this.demoteOtherActivePrograms(next.id)
    }

    const nextPath = this.programFilePath(next.slug, next.id)
    writeJsonAtomic(nextPath, next)
    if (nextPath !== found.filePath && fs.existsSync(found.filePath)) {
      fs.unlinkSync(found.filePath)
    }
    return this.withProgramVolume(next)
  }

  deleteProgram(id: string): { deleted: true; id: string } {
    const found = this.findProgramFileById(id)
    if (!found) {
      throw new GymNotFoundError(`Program "${id}" not found`)
    }
    fs.unlinkSync(found.filePath)
    return { deleted: true, id }
  }

  private deriveMesocycleContext(
    program: TrainingProgram,
    date: string,
    explicitWeek?: number | null,
    explicitDeload?: boolean
  ): { mesocycleWeek: number | null; isDeload: boolean } {
    let mesocycleWeek: number | null = null
    if (explicitWeek !== undefined) {
      mesocycleWeek = explicitWeek
    } else if (program.startDate && date >= program.startDate) {
      const computed = Math.floor(daysBetween(program.startDate, date) / 7) + 1
      mesocycleWeek = computed <= program.weeksCount ? computed : null
    }

    const isDeload =
      explicitDeload !== undefined
        ? explicitDeload
        : mesocycleWeek !== null &&
          program.deloadWeek !== null &&
          mesocycleWeek === program.deloadWeek

    return { mesocycleWeek, isDeload }
  }

  startProgramWorkout(input: StartProgramWorkoutInput): EnrichedWorkoutSession {
    requireValidDate(input.date)
    const { program } = this.getProgram(input.programId)
    const day = program.days.find((d) => d.id === input.programDayId)
    if (!day) {
      throw new GymNotFoundError(`Program day "${input.programDayId}" not found in "${program.name}"`)
    }

    const exerciseMap = this.getExerciseMap()
    const profile = this.getProfile()
    const { mesocycleWeek, isDeload } = this.deriveMesocycleContext(
      program,
      input.date,
      input.mesocycleWeek,
      input.isDeload
    )

    const status: WorkoutStatus = input.status ?? 'planned'
    const exercises: WorkoutExerciseInput[] = day.exercises.map((slot) => {
      const ex = exerciseMap.get(slot.exerciseId)
      const isTimed = ex?.loadMode === 'timed'
      const setCount = isDeload
        ? Math.max(1, Math.round(slot.targetSets * 0.6))
        : slot.targetSets
      const sets: WorkoutSetInput[] = Array.from({ length: setCount }, () => ({
        type: 'working' as SetType,
        weight: 0,
        reps: status === 'completed' ? (isTimed ? 0 : slot.repRangeMin) : 0,
        durationSec: status === 'completed' && isTimed ? slot.repRangeMin : null,
        rir: isDeload ? 3.5 : slot.targetRir,
        completed: status === 'completed'
      }))

      return {
        exerciseId: slot.exerciseId,
        exerciseNameSnapshot: ex?.name ?? slot.exerciseId,
        supersetGroup: slot.supersetGroup,
        targetSets: setCount,
        repRangeMin: slot.repRangeMin,
        repRangeMax: slot.repRangeMax,
        targetRir: isDeload ? 3.5 : slot.targetRir,
        restSec: slot.restSec,
        notes: slot.notes,
        sets
      }
    })

    return this.createWorkout({
      date: input.date,
      title: day.name,
      status,
      weightUnit: profile.weightUnit,
      programId: program.id,
      programDayId: day.id,
      mesocycleWeek,
      isDeload,
      notes: day.notes,
      exercises
    })
  }

  scheduleProgramWeek(
    input: ScheduleProgramWeekInput
  ): { created: WorkoutSession[]; skippedDates: string[] } {
    requireValidDate(input.weekStartDate, 'weekStartDate')
    const { program } = this.getProgram(input.programId)
    const created: WorkoutSession[] = []
    const skippedDates: string[] = []

    const daysWithWeekday = program.days.filter(
      (d) => typeof d.weekday === 'number' && d.weekday >= 0 && d.weekday <= 6
    )

    for (let offset = 0; offset < 7; offset += 1) {
      const targetDate = shiftCalendarDate(input.weekStartDate, offset)
      const dow = getWeekdayUtc(targetDate)
      const matchingDays = daysWithWeekday.filter((d) => d.weekday === dow)
      if (matchingDays.length === 0) continue

      const existingSessions = this.readWorkoutDayRaw(targetDate)
      for (const day of matchingDays) {
        const alreadyScheduled = existingSessions.some(
          (s) => s.programId === program.id && s.programDayId === day.id
        )
        if (alreadyScheduled) {
          skippedDates.push(targetDate)
          continue
        }
        const enriched = this.startProgramWorkout({
          programId: program.id,
          programDayId: day.id,
          date: targetDate,
          status: 'planned',
          mesocycleWeek: input.mesocycleWeek,
          isDeload: input.isDeload
        })
        created.push(enriched.session)
      }
    }

    return { created, skippedDates }
  }

  // ===========================================================================
  // Workouts
  // ===========================================================================

  private readWorkoutDayRaw(date: string): WorkoutSession[] {
    const filePath = this.workoutFilePath(date)
    const parsed = readJsonFile<WorkoutDayFile>(filePath)
    if (!parsed || !Array.isArray(parsed.sessions)) return []
    return parsed.sessions
  }

  private writeWorkoutDayRaw(date: string, sessions: WorkoutSession[]): void {
    const filePath = this.workoutFilePath(date)
    if (sessions.length === 0) {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath)
      }
      return
    }
    const payload: WorkoutDayFile = {
      version: 1,
      date,
      sessions
    }
    writeJsonAtomic(filePath, payload)
  }

  private listWorkoutDatesRaw(): string[] {
    const dir = this.workoutsDir()
    if (!fs.existsSync(dir)) return []
    const dates: string[] = []
    for (const fileName of fs.readdirSync(dir)) {
      if (!fileName.endsWith('.json')) continue
      const date = fileName.slice(0, -5)
      if (isValidCalendarDate(date)) {
        dates.push(date)
      }
    }
    return dates.sort()
  }

  private readAllWorkoutsRaw(): WorkoutSession[] {
    const dates = this.listWorkoutDatesRaw()
    const sessions: WorkoutSession[] = []
    for (const date of dates) {
      sessions.push(...this.readWorkoutDayRaw(date))
    }
    return sessions
  }

  private normalizeWorkoutExercises(
    exercisesInput: WorkoutExerciseInput[] | undefined,
    sessionStatus: WorkoutStatus,
    exerciseMap: ReadonlyMap<string, Exercise>
  ): WorkoutExerciseEntry[] {
    if (!exercisesInput) return []
    if (!Array.isArray(exercisesInput)) {
      throw new GymValidationError('exercises must be an array')
    }

    return exercisesInput.map((exInput) => {
      if (!exInput.exerciseId || typeof exInput.exerciseId !== 'string') {
        throw new GymValidationError('Each workout exercise requires exerciseId')
      }
      const catalogEx = exerciseMap.get(exInput.exerciseId)
      const isTimed = catalogEx?.loadMode === 'timed'
      const sets: WorkoutSet[] = (exInput.sets ?? []).map((setIn) => {
        const type: SetType = setIn.type ?? 'working'
        if (!VALID_SET_TYPES.has(type)) {
          throw new GymValidationError(`Invalid set type "${String(type)}"`)
        }
        const weight = setIn.weight ?? 0
        if (!Number.isFinite(weight) || weight < 0) {
          throw new GymValidationError('Set weight must be >= 0')
        }
        const reps = isTimed ? 0 : Math.round(setIn.reps ?? 0)
        if (!Number.isFinite(reps) || reps < 0) {
          throw new GymValidationError('Set reps must be an integer >= 0')
        }
        const durationSec =
          setIn.durationSec === undefined
            ? null
            : setIn.durationSec === null
              ? null
              : Math.max(0, Math.round(setIn.durationSec))
        let rir: number | null =
          setIn.rir === undefined
            ? type === 'failure'
              ? 0
              : null
            : setIn.rir === null
              ? null
              : Math.max(0, Math.min(5, round1(setIn.rir)))
        if (type === 'failure' && rir === null) {
          rir = 0
        }
        const completed =
          setIn.completed !== undefined ? Boolean(setIn.completed) : sessionStatus === 'completed'
        return {
          id: setIn.id?.trim() || shortId('set'),
          type,
          weight: round2(weight),
          reps,
          durationSec,
          rir,
          completed,
          notes: setIn.notes?.trim() || undefined
        }
      })

      return {
        id: exInput.id?.trim() || shortId('wex'),
        exerciseId: exInput.exerciseId,
        exerciseNameSnapshot:
          exInput.exerciseNameSnapshot?.trim() || catalogEx?.name || exInput.exerciseId,
        supersetGroup: exInput.supersetGroup?.trim() || undefined,
        targetSets: exInput.targetSets,
        repRangeMin: exInput.repRangeMin,
        repRangeMax: exInput.repRangeMax,
        targetRir: exInput.targetRir,
        restSec: exInput.restSec,
        notes: exInput.notes?.trim() || undefined,
        sets
      }
    })
  }

  private enrichSession(
    session: WorkoutSession,
    allCompleted: readonly WorkoutSession[],
    exerciseMap: ReadonlyMap<string, Exercise>,
    programsMap: ReadonlyMap<string, TrainingProgram>,
    profile: GymProfile,
    metrics: readonly BodyMetricEntry[]
  ): EnrichedWorkoutSession {
    const priorCompleted = allCompleted
      .filter((s) => s.id !== session.id && s.date < session.date)
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))

    const program = session.programId ? programsMap.get(session.programId) : undefined
    const programDay = program?.days.find((d) => d.id === session.programDayId)
    const nearestBw = findNearestBodyWeight(metrics, session.date, session.weightUnit)

    let prCount = 0
    const enrichedExercises: EnrichedWorkoutExercise[] = session.exercises.map((entry) => {
      const ex = exerciseMap.get(entry.exerciseId) ?? null

      // Find most recent completed prior session containing this exercise
      let previousSession: PreviousExerciseReference | null = null
      for (const prior of priorCompleted) {
        const match = prior.exercises.find((e) => e.exerciseId === entry.exerciseId)
        if (match && match.sets.some((s) => s.completed && s.type !== 'warmup')) {
          previousSession = {
            date: prior.date,
            sessionId: prior.id,
            weightUnit: prior.weightUnit,
            sets: match.sets
          }
          break
        }
      }

      const slot = programDay?.exercises.find((s) => s.exerciseId === entry.exerciseId)
      const progressionSuggestion = computeProgressionSuggestion({
        exercise: ex,
        previousSets: previousSession?.sets ?? null,
        previousUnit: previousSession?.weightUnit ?? null,
        targetUnit: session.weightUnit,
        repRangeMin: entry.repRangeMin ?? slot?.repRangeMin ?? 8,
        repRangeMax: entry.repRangeMax ?? slot?.repRangeMax ?? 12,
        targetRir: entry.targetRir ?? slot?.targetRir ?? 2,
        progressionModel: program?.progressionModel ?? 'double_progression',
        slotIncrement: slot?.progressionIncrement,
        slotIncrementUnit: slot?.incrementUnit,
        isDeload: session.isDeload,
        profile
      })

      // Compute prior bests for PR badge detection on completed sessions
      const priorPrs =
        session.status === 'completed'
          ? computeExercisePRs(
              entry.exerciseId,
              priorCompleted,
              exerciseMap,
              session.weightUnit,
              metrics
            )
          : null

      let runningBestE1RM = priorPrs?.bestE1RM?.value ?? 0
      let runningBestWeight = priorPrs?.bestWeight?.value ?? 0
      let runningBestDur = priorPrs?.bestDurationSec?.value ?? 0
      const hasPriorHistory = (priorPrs?.totalCompletedSessions ?? 0) > 0

      let workingSetsCount = 0
      let tonnage = 0
      let topE1RM: number | null = null
      const setPrBadges: Record<string, PRBadgeKind[]> = {}

      for (const set of entry.sets) {
        if (!set.completed || set.type === 'warmup') continue
        workingSetsCount += 1
        tonnage += computeSetTonnage(set, ex, session.weightUnit, session.weightUnit, nearestBw)

        const eff = computeEffectiveLoad(set, ex, session.weightUnit, session.weightUnit, nearestBw)
        const e1rm =
          ex?.loadMode === 'timed' ? null : computeE1RM(eff, set.reps)
        if (e1rm !== null && (topE1RM === null || e1rm > topE1RM)) {
          topE1RM = e1rm
        }

        if (session.status === 'completed' && (set.type === 'working' || set.type === 'failure')) {
          const badges: PRBadgeKind[] = []
          if (ex?.loadMode === 'timed') {
            const dur = set.durationSec ?? 0
            if (dur > 0 && hasPriorHistory && dur > runningBestDur) {
              runningBestDur = dur
              badges.push('duration')
            }
          } else {
            if (e1rm !== null && hasPriorHistory && e1rm > runningBestE1RM) {
              runningBestE1RM = e1rm
              badges.push('e1rm')
            }
            const weightScore = ex?.loadMode === 'assisted' ? eff : set.weight
            if (set.reps >= 1 && weightScore > 0 && hasPriorHistory && weightScore > runningBestWeight) {
              runningBestWeight = weightScore
              badges.push('weight')
            }
          }
          if (badges.length > 0) {
            setPrBadges[set.id] = badges
            prCount += badges.length
          }
        }
      }

      return {
        entry,
        exercise: ex,
        previousSession,
        progressionSuggestion,
        workingSetsCount,
        tonnage: round1(tonnage),
        topE1RM,
        setPrBadges
      }
    })

    const stats = computeSessionStats(session, exerciseMap, profile.weightUnit, metrics)
    stats.prCount = prCount

    return {
      session,
      exercises: enrichedExercises,
      stats
    }
  }

  getWorkoutDay(date: string): WorkoutDayView {
    requireValidDate(date)
    const profile = this.getProfile()
    const exerciseMap = this.getExerciseMap()
    const programsMap = new Map(this.readAllProgramsRaw().map((p) => [p.id, p]))
    const metricsList = this.listBodyMetrics()
    const metrics = metricsList.find((m) => m.date === date) ?? null
    const daySessions = this.readWorkoutDayRaw(date)
    const allCompleted = this.readAllWorkoutsRaw().filter((s) => s.status === 'completed')

    const enriched = daySessions.map((s) =>
      this.enrichSession(s, allCompleted, exerciseMap, programsMap, profile, metricsList)
    )

    let completedSessions = 0
    let plannedSessions = 0
    let workingSets = 0
    let plannedTotalSets = 0
    let plannedCheckedSets = 0
    let tonnage = 0
    let prCount = 0
    const muscles = new Set<MuscleGroup>()

    for (const item of enriched) {
      if (item.session.status === 'completed') {
        completedSessions += 1
        workingSets += item.stats.workingSets
        tonnage += item.stats.tonnage
        prCount += item.stats.prCount
        for (const m of item.stats.musclesHit) muscles.add(m)
      } else {
        plannedSessions += 1
        plannedTotalSets += item.stats.totalSets
        plannedCheckedSets += item.stats.completedSets
      }
    }

    return {
      date,
      sessions: enriched,
      metrics,
      dayStats: {
        completedSessions,
        plannedSessions,
        workingSets,
        plannedTotalSets,
        plannedCheckedSets,
        tonnage: round1(tonnage),
        tonnageUnit: profile.weightUnit,
        musclesHit: MUSCLE_GROUPS.filter((m) => muscles.has(m)),
        prCount
      }
    }
  }

  listWorkoutRange(input: ListWorkoutRangeInput): WorkoutSession[] {
    const startDate = requireValidDate(input.startDate, 'startDate')
    const endDate = requireValidDate(input.endDate, 'endDate')
    if (endDate < startDate) {
      throw new GymValidationError('endDate must be >= startDate')
    }
    if (input.status && !VALID_WORKOUT_STATUSES.has(input.status)) {
      throw new GymValidationError(`Invalid workout status "${String(input.status)}"`)
    }

    const dates = this.listWorkoutDatesRaw().filter((d) => d >= startDate && d <= endDate)
    const out: WorkoutSession[] = []
    for (const date of dates) {
      for (const session of this.readWorkoutDayRaw(date)) {
        if (input.status && session.status !== input.status) continue
        if (input.programId && session.programId !== input.programId) continue
        out.push(session)
      }
    }
    return out
  }

  createWorkout(input: CreateWorkoutInput): EnrichedWorkoutSession {
    const date = requireValidDate(input.date)
    const title = input.title?.trim()
    if (!title) throw new GymValidationError('Workout title is required')
    const status: WorkoutStatus = input.status ?? 'planned'
    if (!VALID_WORKOUT_STATUSES.has(status)) {
      throw new GymValidationError(`Invalid workout status "${String(status)}"`)
    }

    const profile = this.getProfile()
    const exerciseMap = this.getExerciseMap()
    const weightUnit: WeightUnit = input.weightUnit ?? profile.weightUnit
    if (weightUnit !== 'kg' && weightUnit !== 'lb') {
      throw new GymValidationError(`Invalid weightUnit "${String(weightUnit)}"`)
    }

    if (
      input.durationMin !== undefined &&
      input.durationMin !== null &&
      (!Number.isFinite(input.durationMin) || input.durationMin < 0)
    ) {
      throw new GymValidationError('durationMin must be >= 0 or null')
    }
    if (
      input.sessionRpe !== undefined &&
      input.sessionRpe !== null &&
      (!Number.isFinite(input.sessionRpe) || input.sessionRpe < 1 || input.sessionRpe > 10)
    ) {
      throw new GymValidationError('sessionRpe must be between 1 and 10, or null')
    }
    if (input.notes !== undefined && typeof input.notes !== 'string') {
      throw new GymValidationError('notes must be a string')
    }

    const now = nowIso()
    const session: WorkoutSession = {
      id: shortId('wk'),
      date,
      title,
      status,
      weightUnit,
      programId: input.programId ?? null,
      programDayId: input.programDayId ?? null,
      mesocycleWeek: input.mesocycleWeek ?? null,
      isDeload: Boolean(input.isDeload),
      startedAt: input.startedAt ?? null,
      completedAt: status === 'completed' ? (input.completedAt ?? now) : null,
      durationMin: input.durationMin ?? null,
      sessionRpe: input.sessionRpe ?? null,
      notes: input.notes?.trim() || undefined,
      exercises: this.normalizeWorkoutExercises(input.exercises, status, exerciseMap),
      createdAt: now,
      updatedAt: now
    }

    const existing = this.readWorkoutDayRaw(date)
    existing.push(session)
    this.writeWorkoutDayRaw(date, existing)

    const dayView = this.getWorkoutDay(date)
    return dayView.sessions.find((s) => s.session.id === session.id)!
  }

  updateWorkout(date: string, id: string, input: UpdateWorkoutInput): EnrichedWorkoutSession {
    requireValidDate(date)
    const sessions = this.readWorkoutDayRaw(date)
    const idx = sessions.findIndex((s) => s.id === id)
    if (idx === -1) {
      throw new GymNotFoundError(`Workout "${id}" not found on ${date}`)
    }

    const current = sessions[idx]
    const exerciseMap = this.getExerciseMap()
    const targetDate = input.newDate ? requireValidDate(input.newDate, 'newDate') : date

    const nextStatus: WorkoutStatus = input.status ?? current.status
    if (!VALID_WORKOUT_STATUSES.has(nextStatus)) {
      throw new GymValidationError(`Invalid workout status "${String(nextStatus)}"`)
    }

    const next: WorkoutSession = {
      ...current,
      date: targetDate,
      status: nextStatus
    }

    if (input.title !== undefined) {
      const trimmed = input.title.trim()
      if (!trimmed) throw new GymValidationError('Workout title cannot be empty')
      next.title = trimmed
    }
    if (input.weightUnit !== undefined) {
      if (input.weightUnit !== 'kg' && input.weightUnit !== 'lb') {
        throw new GymValidationError(`Invalid weightUnit "${String(input.weightUnit)}"`)
      }
      next.weightUnit = input.weightUnit
    }
    if (input.programId !== undefined) next.programId = input.programId
    if (input.programDayId !== undefined) next.programDayId = input.programDayId
    if (input.mesocycleWeek !== undefined) next.mesocycleWeek = input.mesocycleWeek
    if (input.isDeload !== undefined) next.isDeload = Boolean(input.isDeload)
    if (input.startedAt !== undefined) next.startedAt = input.startedAt
    if (input.completedAt !== undefined) next.completedAt = input.completedAt
    if (input.durationMin !== undefined) {
      if (input.durationMin !== null && (!Number.isFinite(input.durationMin) || input.durationMin < 0)) {
        throw new GymValidationError('durationMin must be >= 0 or null')
      }
      next.durationMin = input.durationMin
    }
    if (input.sessionRpe !== undefined) {
      if (
        input.sessionRpe !== null &&
        (!Number.isFinite(input.sessionRpe) || input.sessionRpe < 1 || input.sessionRpe > 10)
      ) {
        throw new GymValidationError('sessionRpe must be between 1 and 10, or null')
      }
      next.sessionRpe = input.sessionRpe
    }
    if (input.notes !== undefined) {
      if (typeof input.notes !== 'string') {
        throw new GymValidationError('notes must be a string')
      }
      next.notes = input.notes.trim() || undefined
    }
    if (input.exercises !== undefined) {
      next.exercises = this.normalizeWorkoutExercises(input.exercises, nextStatus, exerciseMap)
    }
    if (nextStatus === 'completed' && !next.completedAt) {
      next.completedAt = nowIso()
    }
    if (nextStatus === 'planned') {
      next.completedAt = null
    }
    next.updatedAt = nowIso()

    if (targetDate !== date) {
      const targetSessions = this.readWorkoutDayRaw(targetDate)
      targetSessions.push(next)
      this.writeWorkoutDayRaw(targetDate, targetSessions)
      sessions.splice(idx, 1)
      this.writeWorkoutDayRaw(date, sessions)
    } else {
      sessions[idx] = next
      this.writeWorkoutDayRaw(date, sessions)
    }

    const dayView = this.getWorkoutDay(targetDate)
    return dayView.sessions.find((s) => s.session.id === next.id)!
  }

  completeWorkout(
    date: string,
    id: string,
    input: CompleteWorkoutInput = {}
  ): EnrichedWorkoutSession {
    requireValidDate(date)
    const mode: UncheckedCompleteMode = input.uncheckedMode ?? 'auto'
    if (!VALID_UNCHECKED_MODES.has(mode)) {
      throw new GymValidationError(`Invalid uncheckedMode "${String(mode)}"`)
    }

    const sessions = this.readWorkoutDayRaw(date)
    const idx = sessions.findIndex((s) => s.id === id)
    if (idx === -1) {
      throw new GymNotFoundError(`Workout "${id}" not found on ${date}`)
    }

    const exerciseMap = this.getExerciseMap()
    const current = sessions[idx]
    const allSets = current.exercises.flatMap((e) => e.sets)
    const anyChecked = allSets.some((s) => s.completed)

    const effectiveMode: Exclude<UncheckedCompleteMode, 'auto'> =
      mode === 'auto' ? (anyChecked ? 'keep_unchecked' : 'complete_filled') : mode

    const updatedExercises: WorkoutExerciseEntry[] = current.exercises.map((entry) => {
      const ex = exerciseMap.get(entry.exerciseId)
      return {
        ...entry,
        sets: entry.sets.map((set) => {
          if (set.completed) return set
          if (effectiveMode === 'complete_all') {
            return { ...set, completed: true }
          }
          if (effectiveMode === 'complete_filled' && isFilledSet(set, ex)) {
            return { ...set, completed: true }
          }
          return set
        })
      }
    })

    const now = nowIso()
    sessions[idx] = {
      ...current,
      status: 'completed',
      completedAt: input.completedAt ?? now,
      durationMin: input.durationMin !== undefined ? input.durationMin : current.durationMin,
      sessionRpe: input.sessionRpe !== undefined ? input.sessionRpe : current.sessionRpe,
      exercises: updatedExercises,
      updatedAt: now
    }
    this.writeWorkoutDayRaw(date, sessions)

    const dayView = this.getWorkoutDay(date)
    return dayView.sessions.find((s) => s.session.id === id)!
  }

  reopenWorkout(date: string, id: string): EnrichedWorkoutSession {
    return this.updateWorkout(date, id, { status: 'planned', completedAt: null })
  }

  deleteWorkout(date: string, id: string): { deleted: true; date: string; id: string } {
    requireValidDate(date)
    const sessions = this.readWorkoutDayRaw(date)
    const idx = sessions.findIndex((s) => s.id === id)
    if (idx === -1) {
      throw new GymNotFoundError(`Workout "${id}" not found on ${date}`)
    }
    sessions.splice(idx, 1)
    this.writeWorkoutDayRaw(date, sessions)
    return { deleted: true, date, id }
  }

  // ===========================================================================
  // Body & Readiness Metrics
  // ===========================================================================

  private readMetricsFile(): BodyMetricsFile {
    const raw = readJsonFile<Partial<BodyMetricsFile>>(this.metricsPath())
    const entries = Array.isArray(raw?.entries) ? raw.entries : []
    return {
      version: 1,
      entries: [...entries].sort((a, b) => a.date.localeCompare(b.date))
    }
  }

  listBodyMetrics(filter: { startDate?: string; endDate?: string } = {}): BodyMetricEntry[] {
    let entries = this.readMetricsFile().entries
    if (filter.startDate) {
      const s = requireValidDate(filter.startDate, 'startDate')
      entries = entries.filter((e) => e.date >= s)
    }
    if (filter.endDate) {
      const e = requireValidDate(filter.endDate, 'endDate')
      entries = entries.filter((m) => m.date <= e)
    }
    return entries
  }

  upsertBodyMetrics(input: UpsertBodyMetricsInput): BodyMetricEntry {
    const date = requireValidDate(input.date)
    const profile = this.getProfile()
    const file = this.readMetricsFile()
    const idx = file.entries.findIndex((e) => e.date === date)
    const existing = idx >= 0 ? file.entries[idx] : undefined

    const next: BodyMetricEntry = existing
      ? {
          ...existing,
          readiness: existing.readiness ? { ...existing.readiness } : undefined,
          measurements: existing.measurements ? { ...existing.measurements } : undefined
        }
      : { date, updatedAt: nowIso() }

    if (input.bodyWeight !== undefined) {
      if (input.bodyWeight !== null && (!Number.isFinite(input.bodyWeight) || input.bodyWeight <= 0)) {
        throw new GymValidationError('bodyWeight must be > 0 or null')
      }
      next.bodyWeight = input.bodyWeight === null ? null : round2(input.bodyWeight)
      next.weightUnit = input.weightUnit ?? next.weightUnit ?? profile.weightUnit
    } else if (input.weightUnit !== undefined) {
      next.weightUnit = input.weightUnit
    }

    if (input.bodyFatPct !== undefined) {
      if (
        input.bodyFatPct !== null &&
        (!Number.isFinite(input.bodyFatPct) || input.bodyFatPct < 1 || input.bodyFatPct > 70)
      ) {
        throw new GymValidationError('bodyFatPct must be between 1 and 70, or null')
      }
      next.bodyFatPct = input.bodyFatPct === null ? null : round1(input.bodyFatPct)
    }

    if (input.readiness !== undefined) {
      if (input.readiness === null) {
        next.readiness = undefined
      } else {
        const merged: ReadinessMetrics = { ...(next.readiness ?? {}) }
        if (input.readiness.sleepHours !== undefined) {
          if (
            input.readiness.sleepHours !== null &&
            (!Number.isFinite(input.readiness.sleepHours) ||
              input.readiness.sleepHours < 0 ||
              input.readiness.sleepHours > 24)
          ) {
            throw new GymValidationError('sleepHours must be between 0 and 24')
          }
          merged.sleepHours =
            input.readiness.sleepHours === null ? null : round1(input.readiness.sleepHours)
        }
        for (const key of ['energy', 'soreness', 'motivation'] as const) {
          const val = input.readiness[key]
          if (val !== undefined) {
            if (val !== null && (!Number.isInteger(val) || val < 1 || val > 5)) {
              throw new GymValidationError(`readiness.${key} must be an integer 1..5 or null`)
            }
            merged[key] = val
          }
        }
        next.readiness = merged
      }
    }

    if (input.measurements !== undefined) {
      if (input.measurements === null) {
        next.measurements = undefined
      } else {
        const unit = input.measurements.unit ?? next.measurements?.unit ?? profile.lengthUnit
        if (unit !== 'cm' && unit !== 'in') {
          throw new GymValidationError(`Invalid measurements.unit "${String(unit)}"`)
        }
        const merged: BodyMeasurements = { ...(next.measurements ?? { unit }), unit }
        for (const key of MEASUREMENT_KEYS) {
          const val = input.measurements[key]
          if (val !== undefined) {
            if (val !== null && (!Number.isFinite(val) || val <= 0)) {
              throw new GymValidationError(`measurements.${key} must be > 0 or null`)
            }
            merged[key] = val === null ? null : round2(val)
          }
        }
        next.measurements = merged
      }
    }

    if (input.notes !== undefined) {
      next.notes = input.notes === null ? undefined : input.notes.trim() || undefined
    }

    next.updatedAt = nowIso()
    if (idx >= 0) {
      file.entries[idx] = next
    } else {
      file.entries.push(next)
    }
    file.entries.sort((a, b) => a.date.localeCompare(b.date))
    writeJsonAtomic(this.metricsPath(), file)
    return next
  }

  deleteBodyMetrics(date: string): { deleted: boolean; date: string } {
    requireValidDate(date)
    const file = this.readMetricsFile()
    const before = file.entries.length
    file.entries = file.entries.filter((e) => e.date !== date)
    if (file.entries.length === before) {
      return { deleted: false, date }
    }
    writeJsonAtomic(this.metricsPath(), file)
    return { deleted: true, date }
  }

  // ===========================================================================
  // Analytics & Snapshot
  // ===========================================================================

  getProgressSummary(referenceDate?: string): ProgressSummary {
    const refDate = referenceDate ? requireValidDate(referenceDate, 'referenceDate') : formatLocalDate()
    const profile = this.getProfile()
    const exerciseMap = this.getExerciseMap()
    const metrics = this.listBodyMetrics()
    const allWorkouts = this.readAllWorkoutsRaw()
    const allCompleted = allWorkouts.filter((s) => s.status === 'completed')
    const { start: weekStart, end: weekEnd } = getWeekBounds(refDate, profile.weekStartsOn)

    const weeklyVolume = computeWeeklyMuscleVolume(allCompleted, exerciseMap, profile, refDate)
    const sessionsCompletedThisWeek = allCompleted.filter(
      (s) => s.date >= weekStart && s.date <= weekEnd
    ).length

    const activeProg = this.readAllProgramsRaw().find((p) => p.status === 'active') ?? null
    const activeProgramSummary = activeProg
      ? {
          id: activeProg.id,
          name: activeProg.name,
          currentWeek: this.deriveMesocycleContext(activeProg, refDate).mesocycleWeek,
          weeksCount: activeProg.weeksCount,
          deloadWeek: activeProg.deloadWeek,
          completedProgramSessions: allCompleted.filter((s) => s.programId === activeProg.id).length
        }
      : null

    const bodyWeightTrend = computeBodyWeightTrend(metrics, profile)
    const measurementDeltas = computeMeasurementDeltas(metrics, profile.lengthUnit)
    const allPRs = computeAllExercisePRs(allCompleted, exerciseMap, profile.weightUnit, metrics)

    const recentCutoff = shiftCalendarDate(refDate, -30)
    const recentPRs: RecentPRItem[] = []
    for (const pr of allPRs) {
      const exMeta = exerciseMap.get(pr.exerciseId)
      if (pr.bestE1RM && pr.bestE1RM.date >= recentCutoff && pr.bestE1RM.date <= refDate) {
        const loadStr = exMeta?.perHand
          ? `2 × ${pr.bestE1RM.weight} ${pr.bestE1RM.unit}`
          : exMeta?.loadMode === 'assisted'
            ? `${pr.bestE1RM.weight} ${pr.bestE1RM.unit} assist`
            : `${pr.bestE1RM.weight} ${pr.bestE1RM.unit}`
        recentPRs.push({
          exerciseId: pr.exerciseId,
          exerciseName: pr.exerciseName,
          kind: 'e1rm',
          value: pr.bestE1RM.value,
          unit: pr.bestE1RM.unit,
          date: pr.bestE1RM.date,
          detail: `${loadStr} × ${pr.bestE1RM.reps}`
        })
      } else if (
        pr.bestDurationSec &&
        pr.bestDurationSec.date >= recentCutoff &&
        pr.bestDurationSec.date <= refDate
      ) {
        recentPRs.push({
          exerciseId: pr.exerciseId,
          exerciseName: pr.exerciseName,
          kind: 'duration',
          value: pr.bestDurationSec.value,
          unit: 'sec',
          date: pr.bestDurationSec.date,
          detail: `${pr.bestDurationSec.value}s`
        })
      }
    }
    recentPRs.sort((a, b) => b.date.localeCompare(a.date) || b.value - a.value)

    return {
      referenceDate: refDate,
      weekStart,
      weekEnd,
      objective: profile.objective,
      weightUnit: profile.weightUnit,
      lengthUnit: profile.lengthUnit,
      bodyWeightTrend,
      weeklyVolume,
      sessionsCompletedThisWeek,
      weeklySessionsTarget: profile.weeklySessionsTarget,
      activeProgram: activeProgramSummary,
      measurementDeltas,
      recentPRs: recentPRs.slice(0, 12),
      allPRs
    }
  }

  getSnapshot(): GymSnapshot {
    const profile = this.getProfile()
    const exercises = this.listExercises({ includeArchived: true })
    const exerciseMap = new Map(exercises.map((e) => [e.id, e]))
    const rawPrograms = this.readAllProgramsRaw()
    const programs: ProgramWithVolume[] = rawPrograms.map((program) => ({
      program,
      weeklyVolume: computeProgramWeeklyVolume(program, exerciseMap, profile)
    }))
    const activeProgramId = rawPrograms.find((p) => p.status === 'active')?.id ?? null

    const workoutDates = this.listWorkoutDatesRaw()
    const allWorkouts = this.readAllWorkoutsRaw()
    const completedDatesSet = new Set<string>()
    const allCompleted: WorkoutSession[] = []
    for (const w of allWorkouts) {
      if (w.status === 'completed') {
        completedDatesSet.add(w.date)
        allCompleted.push(w)
      }
    }
    const completedWorkoutDates = [...completedDatesSet].sort()

    const metrics = this.listBodyMetrics()
    const metricDates = metrics.map((m) => m.date)
    const latestMetrics = metrics.length > 0 ? metrics[metrics.length - 1] : null
    const bodyWeightTrend = computeBodyWeightTrend(metrics, profile)
    const prs = computeAllExercisePRs(allCompleted, exerciseMap, profile.weightUnit, metrics)

    return {
      profile,
      exercises,
      programs,
      activeProgramId,
      workoutDates,
      completedWorkoutDates,
      metricDates,
      latestMetrics,
      bodyWeightTrend,
      prs
    }
  }
}
