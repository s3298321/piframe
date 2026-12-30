/**
 * Local-only, atomic file-backed store for `piframe-gym`.
 *
 * Stores all data lazily under `<vault>/.pi/piframe-extension-data/piframe-gym/`:
 * - `settings.json` (weightUnit, lengthUnit)
 * - `exercises.json` (custom exercises + overrides/archives of built-ins)
 * - `snapshots.json` (chronological timestamped progress snapshots)
 * - `programs/<slug>--<id>.json` (workouts & ordered exercises)
 * - `workouts/<YYYY-MM-DD>.json` (daily logged sessions with weights & reps)
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { BUILT_IN_EXERCISES, createDefaultSettings } from '../shared/exercise-catalog'
import {
  computeAllExercisePRs,
  computeE1RM,
  computeEffectiveLoad,
  computeExercisePRs,
  computeSessionStats,
  computeSetTonnage,
  convertWeight,
  findNearestBodyWeight,
  getWeekdayUtc,
  isValidCalendarDate,
  isValidRecordedAt,
  round1,
  round2,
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
  WORKOUT_STATUSES,
  type BodyMeasurements,
  type CompleteWorkoutInput,
  type CreateExerciseInput,
  type CreateProgramInput,
  type CreateSnapshotInput,
  type CreateWorkoutInput,
  type CustomMetricValue,
  type DeleteExerciseImageResult,
  type EnrichedWorkoutExercise,
  type EnrichedWorkoutSession,
  type EquipmentKind,
  type Exercise,
  type ExerciseHistoryPoint,
  type ExerciseHistoryView,
  type ExercisesFile,
  type GymSettings,
  type GymSnapshot,
  type ListExercisesFilter,
  type ListWorkoutRangeInput,
  type LoadMode,
  type MovementPattern,
  type MuscleGroup,
  type PRBadgeKind,
  type ProgramDay,
  type ProgramDayInput,
  type ProgramExerciseSlot,
  type ProgramStatus,
  type ProgressSnapshot,
  type ProgressSnapshotsFile,
  type ReadExerciseImageResult,
  type ScheduleProgramWeekInput,
  type SetExerciseImageInput,
  type SetExerciseImageResult,
  type StartProgramWorkoutInput,
  type TrainingProgram,
  type UncheckedCompleteMode,
  type UpdateExerciseInput,
  type UpdateProgramInput,
  type UpdateSettingsInput,
  type UpdateSnapshotInput,
  type UpdateWorkoutInput,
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
const VALID_PROGRAM_STATUSES = new Set<string>(PROGRAM_STATUSES)
const VALID_WORKOUT_STATUSES = new Set<string>(WORKOUT_STATUSES)
const VALID_UNCHECKED_MODES = new Set<string>([
  'auto',
  'complete_filled',
  'complete_all',
  'keep_unchecked'
])

const MAX_EXERCISE_IMAGE_BYTES = 10 * 1024 * 1024
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/
const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
}
const IMAGE_EXT_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif'
}

function writeBufferAtomic(filePath: string, data: Buffer): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
  fs.writeFileSync(tmpPath, data)
  fs.renameSync(tmpPath, filePath)
}

function parseExerciseImageRelPath(imagePath: string): { filename: string; ext: string } {
  if (typeof imagePath !== 'string' || imagePath.length === 0) {
    throw new GymValidationError('Image path must be a non-empty string')
  }
  if (imagePath.includes('\0') || imagePath.includes('\\') || path.isAbsolute(imagePath)) {
    throw new GymValidationError(`Invalid image path: ${imagePath}`)
  }
  const parts = imagePath.split('/')
  if (parts.length !== 2 || parts[0] !== 'exercise-images') {
    throw new GymValidationError(
      `Image path must have the form "exercise-images/<filename>": ${imagePath}`
    )
  }
  const filename = parts[1]
  validateSafeSegment(filename, 'image filename')
  const ext = path.extname(filename).toLowerCase()
  if (!IMAGE_MIME_BY_EXT[ext]) {
    throw new GymValidationError(`Unsupported image extension "${ext || '(none)'}"`)
  }
  return { filename, ext }
}

function decodeBase64Image(
  raw: string,
  filename?: string
): { buffer: Buffer; ext: string; mimeType: string } {
  let payload = raw.trim()
  let mimeFromDataUrl: string | null = null
  const dataUrlMatch = /^data:([^;,]+);base64,/i.exec(payload)
  if (dataUrlMatch) {
    const mime = dataUrlMatch[1].toLowerCase()
    if (!IMAGE_EXT_BY_MIME[mime]) {
      throw new GymValidationError(
        `Unsupported image MIME type "${mime}". Allowed: PNG, JPEG, WebP, GIF.`
      )
    }
    mimeFromDataUrl = mime
    payload = payload.slice(dataUrlMatch[0].length)
  }

  let ext = ''
  if (filename && filename.trim().length > 0) {
    const trimmedName = filename.trim()
    if (trimmedName.includes('\0') || trimmedName.includes('/') || trimmedName.includes('\\')) {
      throw new GymValidationError(`Invalid image filename: ${filename}`)
    }
    ext = path.extname(trimmedName).toLowerCase()
    if (!IMAGE_MIME_BY_EXT[ext]) {
      throw new GymValidationError(
        `Unsupported image extension "${ext || '(none)'}". Allowed: .png, .jpg, .jpeg, .webp, .gif`
      )
    }
  } else if (mimeFromDataUrl) {
    ext = IMAGE_EXT_BY_MIME[mimeFromDataUrl]
  } else {
    throw new GymValidationError('Image filename or data URL MIME type is required')
  }

  const cleaned = payload.replace(/\s+/g, '')
  if (cleaned.length === 0 || cleaned.length % 4 !== 0 || !BASE64_RE.test(cleaned)) {
    throw new GymValidationError('Invalid base64 image payload')
  }

  const buffer = Buffer.from(cleaned, 'base64')
  if (buffer.length === 0) {
    throw new GymValidationError('Image payload must not be empty')
  }
  if (buffer.length > MAX_EXERCISE_IMAGE_BYTES) {
    throw new GymValidationError('Image exceeds the 10 MB size limit')
  }

  return {
    buffer,
    ext,
    mimeType: IMAGE_MIME_BY_EXT[ext]
  }
}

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
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  fs.renameSync(tmpPath, filePath)
}

function requireValidDate(date: string, fieldName = 'date'): string {
  if (typeof date !== 'string' || !isValidCalendarDate(date)) {
    throw new GymValidationError(`Invalid ${fieldName} "${String(date)}": expected YYYY-MM-DD`)
  }
  return date
}

function requireValidRecordedAt(recordedAt: string): string {
  if (typeof recordedAt !== 'string' || !isValidRecordedAt(recordedAt)) {
    throw new GymValidationError(
      `Invalid recordedAt "${String(recordedAt)}": expected YYYY-MM-DDTHH:mm or ISO datetime`
    )
  }
  return recordedAt.trim()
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

function normalizeMuscles(
  list: readonly MuscleGroup[],
  fieldName: string,
  requireNonEmpty: boolean
): MuscleGroup[] {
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

  private settingsPath(): string {
    return this.resolveContained('settings.json')
  }

  private exercisesPath(): string {
    return this.resolveContained('exercises.json')
  }

  private exerciseImagePath(filename: string): string {
    validateSafeSegment(filename, 'image filename')
    return this.resolveContained('exercise-images', filename)
  }

  private snapshotsPath(): string {
    return this.resolveContained('snapshots.json')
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
  // Settings (`settings.json`)
  // ===========================================================================

  getSettings(): GymSettings {
    const fallback = createDefaultSettings('kg')
    const raw = readJsonFile<Partial<GymSettings>>(this.settingsPath())
    if (!raw) return fallback
    return {
      version: 1,
      weightUnit: raw.weightUnit === 'lb' ? 'lb' : 'kg',
      lengthUnit: raw.lengthUnit === 'in' ? 'in' : 'cm',
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : fallback.updatedAt
    }
  }

  updateSettings(input: UpdateSettingsInput): GymSettings {
    const current = this.getSettings()
    const next: GymSettings = { ...current }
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
    next.updatedAt = nowIso()
    writeJsonAtomic(this.settingsPath(), next)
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
      merged.push(ov ? { ...builtIn, ...ov, id: builtIn.id, isBuiltIn: true } : { ...builtIn })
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
    if (!found) throw new GymNotFoundError(`Exercise "${id}" not found`)
    return found
  }

  createExercise(input: CreateExerciseInput): Exercise {
    const name = input.name?.trim()
    if (!name) throw new GymValidationError('Exercise name is required')
    const primaryMuscles = normalizeMuscles(input.primaryMuscles, 'primaryMuscles', true)
    const secondaryMuscles = normalizeMuscles(
      input.secondaryMuscles ?? [],
      'secondaryMuscles',
      false
    ).filter((m) => !primaryMuscles.includes(m))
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
    if (input.perHand !== undefined) next.perHand = input.perHand ? true : undefined
    if (input.instructions !== undefined) next.instructions = input.instructions.trim() || undefined
    if (input.notes !== undefined) next.notes = input.notes.trim() || undefined
    if (input.archived !== undefined) next.archived = Boolean(input.archived)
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
        instructions: next.instructions,
        notes: next.notes,
        imagePath: next.imagePath,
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

  private removeExerciseImageFileIfPresent(imagePath: string | undefined): boolean {
    if (!imagePath) return false
    try {
      const { filename } = parseExerciseImageRelPath(imagePath)
      const fullPath = this.exerciseImagePath(filename)
      if (fs.existsSync(fullPath)) {
        if (fs.lstatSync(fullPath).isSymbolicLink()) {
          throw new GymValidationError(`Refusing to delete symlinked image: ${imagePath}`)
        }
        fs.unlinkSync(fullPath)
        return true
      }
    } catch (err) {
      if (err instanceof GymValidationError) throw err
    }
    return false
  }

  private persistExerciseImagePath(exercise: Exercise, imagePath: string | undefined): Exercise {
    const updated: Exercise = {
      ...exercise,
      imagePath,
      updatedAt: nowIso()
    }
    const file = this.readExercisesFile()
    if (exercise.isBuiltIn) {
      const prevOverride = file.overrides[exercise.id] ?? {}
      const nextOverride: Partial<Exercise> = {
        ...prevOverride,
        imagePath,
        updatedAt: updated.updatedAt
      }
      if (imagePath === undefined) {
        delete nextOverride.imagePath
      }
      file.overrides[exercise.id] = nextOverride
    } else {
      const idx = file.custom.findIndex((e) => e.id === exercise.id)
      if (idx === -1) throw new GymNotFoundError(`Custom exercise "${exercise.id}" not found`)
      file.custom[idx] = updated
    }
    writeJsonAtomic(this.exercisesPath(), file)
    return updated
  }

  setExerciseImage(exerciseId: string, input: SetExerciseImageInput): SetExerciseImageResult {
    const existing = this.getExercise(exerciseId)
    validateSafeSegment(exerciseId, 'exerciseId')

    let buffer: Buffer
    let ext: string
    let mimeType: string

    if (typeof input.base64 === 'string' && input.base64.trim().length > 0) {
      const decoded = decodeBase64Image(input.base64, input.filename)
      buffer = decoded.buffer
      ext = decoded.ext
      mimeType = decoded.mimeType
    } else if (typeof input.sourcePath === 'string' && input.sourcePath.trim().length > 0) {
      const rawSrc = input.sourcePath.trim()
      if (rawSrc.includes('\0')) {
        throw new GymValidationError('Invalid sourcePath')
      }
      const resolvedSrc = path.isAbsolute(rawSrc)
        ? path.resolve(rawSrc)
        : path.resolve(this.vaultPath, rawSrc)
      const vaultReal = resolveRealAncestor(this.vaultPath)
      const srcReal = resolveRealAncestor(resolvedSrc)
      if (!isWithinRoot(vaultReal, srcReal)) {
        throw new GymValidationError('sourcePath must reside inside the open vault')
      }
      const relFromVault = path.relative(vaultReal, srcReal).split(path.sep)
      if (relFromVault[0] === '.pi' || relFromVault[0] === '.piframe') {
        throw new GymValidationError('sourcePath cannot read from .pi or .piframe directories')
      }
      if (!fs.existsSync(srcReal) || !fs.statSync(srcReal).isFile()) {
        throw new GymNotFoundError(`Image file not found: ${rawSrc}`)
      }
      ext = path.extname(srcReal).toLowerCase()
      if (!IMAGE_MIME_BY_EXT[ext]) {
        throw new GymValidationError(
          `Unsupported image extension "${ext || '(none)'}". Allowed: .png, .jpg, .jpeg, .webp, .gif`
        )
      }
      const stat = fs.statSync(srcReal)
      if (stat.size <= 0 || stat.size > MAX_EXERCISE_IMAGE_BYTES) {
        throw new GymValidationError('Image must be between 1 byte and 10 MB')
      }
      buffer = fs.readFileSync(srcReal)
      mimeType = IMAGE_MIME_BY_EXT[ext]
    } else {
      throw new GymValidationError('Provide either "base64" or "sourcePath" to set exercise image')
    }

    const targetFilename = `${exerciseId}${ext}`
    const relPath = `exercise-images/${targetFilename}`
    const targetFullPath = this.exerciseImagePath(targetFilename)

    writeBufferAtomic(targetFullPath, buffer)

    if (existing.imagePath && existing.imagePath !== relPath) {
      this.removeExerciseImageFileIfPresent(existing.imagePath)
    }

    const updated = this.persistExerciseImagePath(existing, relPath)
    return {
      exercise: updated,
      imagePath: relPath,
      mimeType,
      sizeBytes: buffer.length
    }
  }

  readExerciseImage(exerciseId: string): ReadExerciseImageResult | null {
    const existing = this.getExercise(exerciseId)
    if (!existing.imagePath) return null
    const { filename, ext } = parseExerciseImageRelPath(existing.imagePath)
    const fullPath = this.exerciseImagePath(filename)
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      return null
    }
    const buffer = fs.readFileSync(fullPath)
    const mimeType = IMAGE_MIME_BY_EXT[ext]
    return {
      imagePath: existing.imagePath,
      mimeType,
      dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`,
      sizeBytes: buffer.length
    }
  }

  deleteExerciseImage(exerciseId: string): DeleteExerciseImageResult {
    const existing = this.getExercise(exerciseId)
    if (!existing.imagePath) {
      return { deleted: false, exercise: existing }
    }
    this.removeExerciseImageFileIfPresent(existing.imagePath)
    const updated = this.persistExerciseImagePath(existing, undefined)
    return { deleted: true, exercise: updated }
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
    if (existing.imagePath) {
      this.removeExerciseImageFileIfPresent(existing.imagePath)
    }
    const file = this.readExercisesFile()
    file.custom = file.custom.filter((e) => e.id !== id)
    writeJsonAtomic(this.exercisesPath(), file)
    return { deleted: true, archived: false }
  }

  getExerciseHistory(exerciseId: string, opts: { limit?: number } = {}): ExerciseHistoryView {
    const exercise = this.getExercise(exerciseId)
    const settings = this.getSettings()
    const exerciseMap = this.getExerciseMap()
    const snapshots = this.listSnapshots()
    const allCompleted = this.readAllWorkoutsRaw().filter((s) => s.status === 'completed')
    const prs = computeExercisePRs(
      exerciseId,
      allCompleted,
      exerciseMap,
      settings.weightUnit,
      snapshots
    )

    const points: ExerciseHistoryPoint[] = []
    const sorted = [...allCompleted].sort(
      (a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt)
    )

    for (const session of sorted) {
      const matching = session.exercises.filter((e) => e.exerciseId === exerciseId)
      if (matching.length === 0) continue
      const nearestBw = findNearestBodyWeight(snapshots, session.date, settings.weightUnit)

      const combinedSets: WorkoutSet[] = []
      let topWeight = 0
      let topE1RM: number | null = null
      let sessionVolume = 0
      let workingSets = 0
      let bestDurationSec: number | null = null

      for (const entry of matching) {
        for (const set of entry.sets) {
          combinedSets.push(set)
          if (!set.completed) continue
          workingSets += 1
          const displayW = round2(convertWeight(set.weight, session.weightUnit, settings.weightUnit))
          if (displayW > topWeight) topWeight = displayW
          sessionVolume += computeSetTonnage(
            set,
            exercise,
            session.weightUnit,
            settings.weightUnit,
            nearestBw
          )
          if (exercise.loadMode === 'timed') {
            const dur = set.durationSec ?? 0
            if (dur > 0 && (bestDurationSec === null || dur > bestDurationSec)) {
              bestDurationSec = dur
            }
          } else {
            const eff = computeEffectiveLoad(
              set,
              exercise,
              session.weightUnit,
              settings.weightUnit,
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
          weightUnit: settings.weightUnit,
          topWeight,
          topE1RM,
          sessionVolume: round1(sessionVolume),
          workingSets,
          bestDurationSec,
          sets: combinedSets
        })
      }
    }

    const limitedPoints =
      typeof opts.limit === 'number' && opts.limit > 0 ? points.slice(-opts.limit) : points

    return {
      exercise,
      prs,
      points: limitedPoints
    }
  }

  // ===========================================================================
  // Programs (Workouts & Ordered Exercises Only — Single Active Invariant)
  // ===========================================================================

  private readAllProgramsRaw(): TrainingProgram[] {
    const dir = this.programsDir()
    if (!fs.existsSync(dir)) return []
    const programs: TrainingProgram[] = []
    for (const fileName of fs.readdirSync(dir)) {
      if (!fileName.endsWith('.json')) continue
      const fullPath = this.resolveContained('programs', fileName)
      const parsed = readJsonFile<TrainingProgram>(fullPath)
      if (parsed && parsed.id) {
        programs.push(parsed)
      }
    }
    return programs.sort((a, b) => {
      const order: Record<ProgramStatus, number> = { active: 0, draft: 1, archived: 2 }
      const oa = order[a.status] ?? 1
      const ob = order[b.status] ?? 1
      return oa - ob || b.updatedAt.localeCompare(a.updatedAt)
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
    exerciseMap: ReadonlyMap<string, Exercise>
  ): ProgramDay[] {
    if (!Array.isArray(daysInput)) {
      throw new GymValidationError('Program days must be an array')
    }
    return daysInput.map((day, idx) => {
      const name = day.name?.trim() || `Workout ${idx + 1}`
      if (
        day.weekday !== undefined &&
        day.weekday !== null &&
        (!Number.isInteger(day.weekday) || day.weekday < 0 || day.weekday > 6)
      ) {
        throw new GymValidationError(
          `Invalid weekday "${String(day.weekday)}": expected 0..6 or null`
        )
      }
      const slots: ProgramExerciseSlot[] = (day.exercises ?? []).map((slot) => {
        if (!exerciseMap.has(slot.exerciseId)) {
          throw new GymValidationError(
            `Unknown exerciseId "${slot.exerciseId}" in workout "${name}"`
          )
        }
        return {
          id: slot.id?.trim() || shortId('slot'),
          exerciseId: slot.exerciseId,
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

  listPrograms(filter: { status?: ProgramStatus } = {}): TrainingProgram[] {
    let programs = this.readAllProgramsRaw()
    if (filter.status) {
      if (!VALID_PROGRAM_STATUSES.has(filter.status)) {
        throw new GymValidationError(`Invalid program status "${String(filter.status)}"`)
      }
      programs = programs.filter((p) => p.status === filter.status)
    }
    return programs
  }

  getProgram(id: string): TrainingProgram {
    const found = this.findProgramFileById(id)
    if (!found) throw new GymNotFoundError(`Program "${id}" not found`)
    return found.program
  }

  createProgram(input: CreateProgramInput): TrainingProgram {
    const name = input.name?.trim()
    if (!name) throw new GymValidationError('Program name is required')
    const exerciseMap = this.getExerciseMap()
    const status: ProgramStatus = input.status ?? 'draft'
    if (!VALID_PROGRAM_STATUSES.has(status)) {
      throw new GymValidationError(`Invalid program status "${String(status)}"`)
    }

    const id = shortId('prog')
    const slug = slugify(name)
    const now = nowIso()
    const program: TrainingProgram = {
      version: 1,
      id,
      slug,
      name,
      description: input.description?.trim() || undefined,
      status,
      days: this.normalizeProgramDays(input.days, exerciseMap),
      createdAt: now,
      updatedAt: now
    }

    if (status === 'active') {
      this.demoteOtherActivePrograms(id)
    }
    writeJsonAtomic(this.programFilePath(slug, id), program)
    return program
  }

  updateProgram(id: string, input: UpdateProgramInput): TrainingProgram {
    const found = this.findProgramFileById(id)
    if (!found) throw new GymNotFoundError(`Program "${id}" not found`)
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
    if (input.status !== undefined) {
      if (!VALID_PROGRAM_STATUSES.has(input.status)) {
        throw new GymValidationError(`Invalid program status "${String(input.status)}"`)
      }
      next.status = input.status
    }
    if (input.days !== undefined) {
      next.days = this.normalizeProgramDays(input.days, exerciseMap)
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
    return next
  }

  deleteProgram(id: string): { deleted: true; id: string } {
    const found = this.findProgramFileById(id)
    if (!found) throw new GymNotFoundError(`Program "${id}" not found`)
    fs.unlinkSync(found.filePath)
    return { deleted: true, id }
  }

  startProgramWorkout(input: StartProgramWorkoutInput): EnrichedWorkoutSession {
    requireValidDate(input.date)
    const program = this.getProgram(input.programId)
    const day = program.days.find((d) => d.id === input.programDayId)
    if (!day) {
      throw new GymNotFoundError(
        `Program workout "${input.programDayId}" not found in "${program.name}"`
      )
    }

    const exerciseMap = this.getExerciseMap()
    const settings = this.getSettings()
    const status: WorkoutStatus = input.status ?? 'planned'

    const exercises: WorkoutExerciseInput[] = day.exercises.map((slot) => {
      const ex = exerciseMap.get(slot.exerciseId)
      return {
        exerciseId: slot.exerciseId,
        exerciseNameSnapshot: ex?.name ?? slot.exerciseId,
        notes: slot.notes,
        sets: [
          {
            weight: 0,
            reps: 0,
            durationSec: null,
            completed: status === 'completed'
          }
        ]
      }
    })

    return this.createWorkout({
      date: input.date,
      title: day.name,
      status,
      weightUnit: settings.weightUnit,
      programId: program.id,
      programDayId: day.id,
      notes: day.notes,
      exercises
    })
  }

  scheduleProgramWeek(
    input: ScheduleProgramWeekInput
  ): { created: WorkoutSession[]; skippedDates: string[] } {
    requireValidDate(input.weekStartDate, 'weekStartDate')
    const program = this.getProgram(input.programId)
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
          status: 'planned'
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
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
      return
    }
    const payload: WorkoutDayFile = { version: 1, date, sessions }
    writeJsonAtomic(filePath, payload)
  }

  private listWorkoutDatesRaw(): string[] {
    const dir = this.workoutsDir()
    if (!fs.existsSync(dir)) return []
    const dates: string[] = []
    for (const fileName of fs.readdirSync(dir)) {
      if (!fileName.endsWith('.json')) continue
      const date = fileName.slice(0, -5)
      if (isValidCalendarDate(date)) dates.push(date)
    }
    return dates.sort()
  }

  private readAllWorkoutsRaw(): WorkoutSession[] {
    const sessions: WorkoutSession[] = []
    for (const date of this.listWorkoutDatesRaw()) {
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
        const weight = setIn.weight ?? 0
        if (!Number.isFinite(weight) || weight < 0) {
          throw new GymValidationError('Set weight must be >= 0')
        }
        const reps = isTimed ? 0 : Math.round(setIn.reps ?? 0)
        if (!Number.isFinite(reps) || reps < 0) {
          throw new GymValidationError('Set reps must be an integer >= 0')
        }
        const durationSec =
          setIn.durationSec === undefined || setIn.durationSec === null
            ? null
            : Math.max(0, Math.round(setIn.durationSec))
        const completed =
          setIn.completed !== undefined ? Boolean(setIn.completed) : sessionStatus === 'completed'
        return {
          id: setIn.id?.trim() || shortId('set'),
          weight: round2(weight),
          reps,
          durationSec,
          completed,
          notes: setIn.notes?.trim() || undefined
        }
      })

      return {
        id: exInput.id?.trim() || shortId('wex'),
        exerciseId: exInput.exerciseId,
        exerciseNameSnapshot:
          exInput.exerciseNameSnapshot?.trim() || catalogEx?.name || exInput.exerciseId,
        notes: exInput.notes?.trim() || undefined,
        sets
      }
    })
  }

  private enrichSession(
    session: WorkoutSession,
    allCompleted: readonly WorkoutSession[],
    exerciseMap: ReadonlyMap<string, Exercise>,
    settings: GymSettings,
    snapshots: readonly ProgressSnapshot[]
  ): EnrichedWorkoutSession {
    const priorCompleted = allCompleted
      .filter((s) => s.id !== session.id && s.date < session.date)
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))

    const nearestBw = findNearestBodyWeight(snapshots, session.date, session.weightUnit)

    let prCount = 0
    const enrichedExercises: EnrichedWorkoutExercise[] = session.exercises.map((entry) => {
      const ex = exerciseMap.get(entry.exerciseId) ?? null

      const priorPrs =
        session.status === 'completed'
          ? computeExercisePRs(
              entry.exerciseId,
              priorCompleted,
              exerciseMap,
              session.weightUnit,
              snapshots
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
        if (!set.completed) continue
        workingSetsCount += 1
        tonnage += computeSetTonnage(set, ex, session.weightUnit, session.weightUnit, nearestBw)

        const eff = computeEffectiveLoad(set, ex, session.weightUnit, session.weightUnit, nearestBw)
        const e1rm = ex?.loadMode === 'timed' ? null : computeE1RM(eff, set.reps)
        if (e1rm !== null && (topE1RM === null || e1rm > topE1RM)) {
          topE1RM = e1rm
        }

        if (session.status === 'completed') {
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
            if (
              set.reps >= 1 &&
              weightScore > 0 &&
              hasPriorHistory &&
              weightScore > runningBestWeight
            ) {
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
        workingSetsCount,
        tonnage: round1(tonnage),
        topE1RM,
        setPrBadges
      }
    })

    const stats = computeSessionStats(session, exerciseMap, settings.weightUnit, snapshots)
    stats.prCount = prCount

    return {
      session,
      exercises: enrichedExercises,
      stats
    }
  }

  getWorkoutDay(date: string): WorkoutDayView {
    requireValidDate(date)
    const settings = this.getSettings()
    const exerciseMap = this.getExerciseMap()
    const snapshots = this.listSnapshots()
    const daySessions = this.readWorkoutDayRaw(date)
    const allCompleted = this.readAllWorkoutsRaw().filter((s) => s.status === 'completed')

    const enriched = daySessions.map((s) =>
      this.enrichSession(s, allCompleted, exerciseMap, settings, snapshots)
    )

    let completedSessions = 0
    let plannedSessions = 0
    let workingSets = 0
    let plannedTotalSets = 0
    let plannedCheckedSets = 0
    let tonnage = 0
    let prCount = 0

    for (const item of enriched) {
      if (item.session.status === 'completed') {
        completedSessions += 1
        workingSets += item.stats.workingSets
        tonnage += item.stats.tonnage
        prCount += item.stats.prCount
      } else {
        plannedSessions += 1
        plannedTotalSets += item.stats.totalSets
        plannedCheckedSets += item.stats.completedSets
      }
    }

    return {
      date,
      sessions: enriched,
      dayStats: {
        completedSessions,
        plannedSessions,
        workingSets,
        plannedTotalSets,
        plannedCheckedSets,
        tonnage: round1(tonnage),
        tonnageUnit: settings.weightUnit,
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
    if (
      input.durationMin !== undefined &&
      input.durationMin !== null &&
      (!Number.isFinite(input.durationMin) || input.durationMin < 0)
    ) {
      throw new GymValidationError('durationMin must be >= 0 or null')
    }
    if (input.notes !== undefined && typeof input.notes !== 'string') {
      throw new GymValidationError('notes must be a string')
    }

    const settings = this.getSettings()
    const exerciseMap = this.getExerciseMap()
    const weightUnit: WeightUnit = input.weightUnit ?? settings.weightUnit
    if (weightUnit !== 'kg' && weightUnit !== 'lb') {
      throw new GymValidationError(`Invalid weightUnit "${String(weightUnit)}"`)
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
      startedAt: input.startedAt ?? null,
      completedAt: status === 'completed' ? (input.completedAt ?? now) : null,
      durationMin: input.durationMin ?? null,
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
    if (idx === -1) throw new GymNotFoundError(`Workout "${id}" not found on ${date}`)

    const current = sessions[idx]
    const exerciseMap = this.getExerciseMap()
    const targetDate = input.newDate ? requireValidDate(input.newDate, 'newDate') : date
    const nextStatus: WorkoutStatus = input.status ?? current.status
    if (!VALID_WORKOUT_STATUSES.has(nextStatus)) {
      throw new GymValidationError(`Invalid workout status "${String(nextStatus)}"`)
    }

    const next: WorkoutSession = { ...current, date: targetDate, status: nextStatus }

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
    if (input.startedAt !== undefined) next.startedAt = input.startedAt
    if (input.completedAt !== undefined) next.completedAt = input.completedAt
    if (input.durationMin !== undefined) {
      if (input.durationMin !== null && (!Number.isFinite(input.durationMin) || input.durationMin < 0)) {
        throw new GymValidationError('durationMin must be >= 0 or null')
      }
      next.durationMin = input.durationMin
    }
    if (input.notes !== undefined) {
      if (typeof input.notes !== 'string') throw new GymValidationError('notes must be a string')
      next.notes = input.notes.trim() || undefined
    }
    if (input.exercises !== undefined) {
      next.exercises = this.normalizeWorkoutExercises(input.exercises, nextStatus, exerciseMap)
    }
    if (nextStatus === 'completed' && !next.completedAt) next.completedAt = nowIso()
    if (nextStatus === 'planned') next.completedAt = null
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
    if (idx === -1) throw new GymNotFoundError(`Workout "${id}" not found on ${date}`)

    const exerciseMap = this.getExerciseMap()
    const current = sessions[idx]
    const anyChecked = current.exercises.flatMap((e) => e.sets).some((s) => s.completed)
    const effectiveMode: Exclude<UncheckedCompleteMode, 'auto'> =
      mode === 'auto' ? (anyChecked ? 'keep_unchecked' : 'complete_filled') : mode

    const updatedExercises: WorkoutExerciseEntry[] = current.exercises.map((entry) => {
      const ex = exerciseMap.get(entry.exerciseId)
      return {
        ...entry,
        sets: entry.sets.map((set) => {
          if (set.completed) return set
          if (effectiveMode === 'complete_all') return { ...set, completed: true }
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
    if (idx === -1) throw new GymNotFoundError(`Workout "${id}" not found on ${date}`)
    sessions.splice(idx, 1)
    this.writeWorkoutDayRaw(date, sessions)
    return { deleted: true, date, id }
  }

  // ===========================================================================
  // Progress Snapshots (`snapshots.json`)
  // ===========================================================================

  private readSnapshotsFile(): ProgressSnapshotsFile {
    const raw = readJsonFile<Partial<ProgressSnapshotsFile>>(this.snapshotsPath())
    const snapshots = Array.isArray(raw?.snapshots) ? raw.snapshots : []
    return {
      version: 1,
      snapshots: [...snapshots].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))
    }
  }

  private normalizeMeasurements(
    input: Partial<BodyMeasurements> | null | undefined,
    fallbackUnit: GymSettings['lengthUnit'],
    existing?: BodyMeasurements
  ): BodyMeasurements | undefined {
    if (input === undefined) return existing
    if (input === null) return undefined
    const unit = input.unit ?? existing?.unit ?? fallbackUnit
    if (unit !== 'cm' && unit !== 'in') {
      throw new GymValidationError(`Invalid measurements.unit "${String(unit)}"`)
    }
    const merged: BodyMeasurements = { ...(existing ?? { unit }), unit }
    let hasValue = false
    for (const key of MEASUREMENT_KEYS) {
      const val = input[key]
      if (val !== undefined) {
        if (val !== null && (!Number.isFinite(val) || val <= 0)) {
          throw new GymValidationError(`measurements.${key} must be > 0 or null`)
        }
        merged[key] = val === null ? null : round2(val)
      }
      if (typeof merged[key] === 'number' && merged[key]! > 0) {
        hasValue = true
      }
    }
    return hasValue ? merged : undefined
  }

  private normalizeCustomMetrics(
    input: CustomMetricValue[] | null | undefined,
    existing?: CustomMetricValue[]
  ): CustomMetricValue[] | undefined {
    if (input === undefined) return existing
    if (input === null) return undefined
    if (!Array.isArray(input)) {
      throw new GymValidationError('customMetrics must be an array')
    }
    const cleaned: CustomMetricValue[] = []
    for (const item of input) {
      const label = item?.label?.trim()
      if (!label) throw new GymValidationError('Custom metric label is required')
      if (!Number.isFinite(item.value)) {
        throw new GymValidationError(`Custom metric "${label}" value must be a finite number`)
      }
      cleaned.push({
        label,
        value: round2(item.value),
        unit: typeof item.unit === 'string' ? item.unit.trim() : ''
      })
    }
    return cleaned.length > 0 ? cleaned : undefined
  }

  listSnapshots(filter: { startDate?: string; endDate?: string } = {}): ProgressSnapshot[] {
    let list = this.readSnapshotsFile().snapshots
    if (filter.startDate) {
      const s = requireValidDate(filter.startDate, 'startDate')
      list = list.filter((snap) => snap.recordedAt.slice(0, 10) >= s)
    }
    if (filter.endDate) {
      const e = requireValidDate(filter.endDate, 'endDate')
      list = list.filter((snap) => snap.recordedAt.slice(0, 10) <= e)
    }
    return list
  }

  createSnapshot(input: CreateSnapshotInput): ProgressSnapshot {
    const recordedAt = requireValidRecordedAt(input.recordedAt)
    const settings = this.getSettings()
    if (
      input.weight !== undefined &&
      input.weight !== null &&
      (!Number.isFinite(input.weight) || input.weight <= 0)
    ) {
      throw new GymValidationError('weight must be > 0 or null')
    }
    if (
      input.bodyFatPct !== undefined &&
      input.bodyFatPct !== null &&
      (!Number.isFinite(input.bodyFatPct) || input.bodyFatPct < 1 || input.bodyFatPct > 70)
    ) {
      throw new GymValidationError('bodyFatPct must be between 1 and 70, or null')
    }
    if (input.notes !== undefined && input.notes !== null && typeof input.notes !== 'string') {
      throw new GymValidationError('notes must be a string or null')
    }

    const now = nowIso()
    const snapshot: ProgressSnapshot = {
      id: shortId('snap'),
      recordedAt,
      weight: input.weight != null ? round2(input.weight) : null,
      weightUnit: input.weight != null ? (input.weightUnit ?? settings.weightUnit) : undefined,
      bodyFatPct: input.bodyFatPct != null ? round1(input.bodyFatPct) : null,
      measurements: this.normalizeMeasurements(input.measurements, settings.lengthUnit),
      customMetrics: this.normalizeCustomMetrics(input.customMetrics),
      notes: input.notes?.trim() || undefined,
      createdAt: now,
      updatedAt: now
    }

    const file = this.readSnapshotsFile()
    file.snapshots.push(snapshot)
    file.snapshots.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))
    writeJsonAtomic(this.snapshotsPath(), file)
    return snapshot
  }

  updateSnapshot(id: string, input: UpdateSnapshotInput): ProgressSnapshot {
    const file = this.readSnapshotsFile()
    const idx = file.snapshots.findIndex((s) => s.id === id)
    if (idx === -1) throw new GymNotFoundError(`Snapshot "${id}" not found`)

    const settings = this.getSettings()
    const current = file.snapshots[idx]
    const next: ProgressSnapshot = { ...current }

    if (input.recordedAt !== undefined) {
      next.recordedAt = requireValidRecordedAt(input.recordedAt)
    }
    if (input.weight !== undefined) {
      if (input.weight !== null && (!Number.isFinite(input.weight) || input.weight <= 0)) {
        throw new GymValidationError('weight must be > 0 or null')
      }
      next.weight = input.weight === null ? null : round2(input.weight)
      next.weightUnit =
        input.weight === null
          ? undefined
          : (input.weightUnit ?? current.weightUnit ?? settings.weightUnit)
    } else if (input.weightUnit !== undefined && next.weight != null) {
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
    if (input.measurements !== undefined) {
      next.measurements = this.normalizeMeasurements(
        input.measurements,
        settings.lengthUnit,
        current.measurements
      )
    }
    if (input.customMetrics !== undefined) {
      next.customMetrics = this.normalizeCustomMetrics(input.customMetrics, current.customMetrics)
    }
    if (input.notes !== undefined) {
      if (input.notes !== null && typeof input.notes !== 'string') {
        throw new GymValidationError('notes must be a string or null')
      }
      next.notes = input.notes === null ? undefined : input.notes.trim() || undefined
    }

    next.updatedAt = nowIso()
    file.snapshots[idx] = next
    file.snapshots.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))
    writeJsonAtomic(this.snapshotsPath(), file)
    return next
  }

  deleteSnapshot(id: string): { deleted: true; id: string } {
    const file = this.readSnapshotsFile()
    const before = file.snapshots.length
    file.snapshots = file.snapshots.filter((s) => s.id !== id)
    if (file.snapshots.length === before) {
      throw new GymNotFoundError(`Snapshot "${id}" not found`)
    }
    writeJsonAtomic(this.snapshotsPath(), file)
    return { deleted: true, id }
  }

  // ===========================================================================
  // Workspace Snapshot
  // ===========================================================================

  getSnapshot(): GymSnapshot {
    const settings = this.getSettings()
    const exercises = this.listExercises({ includeArchived: true })
    const exerciseMap = new Map(exercises.map((e) => [e.id, e]))
    const programs = this.readAllProgramsRaw()
    const activeProgramId = programs.find((p) => p.status === 'active')?.id ?? null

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

    const snapshots = this.listSnapshots()
    const prs = computeAllExercisePRs(allCompleted, exerciseMap, settings.weightUnit, snapshots)

    return {
      settings,
      exercises,
      programs,
      activeProgramId,
      workoutDates,
      completedWorkoutDates: [...completedDatesSet].sort(),
      snapshots,
      prs
    }
  }
}
