/**
 * Authoritative shared types for `piframe-gym` (main backend,
 * Pi extension tools, and workspace renderer).
 */

import type { ExtensionNavigationApi } from '@piframe/navigation'

export const EXTENSION_ID = 'piframe-gym'
export const GYM_REL_ROOT = '.pi/piframe-extension-data/piframe-gym'
export const EVENT_GYM_CHANGED = 'gym.changed'

// =============================================================================
// piframe Host Context Contracts
// =============================================================================

export interface ThemeState {
  theme: 'bond' | 'panda' | 'system'
  effectiveAppearance: 'dark' | 'light'
  reducedTransparency: boolean
}

export interface ChatQuote {
  text: string
  source: 'editor' | 'answer' | 'extension' | string
  filePath?: string
  lineStart?: number
  lineEnd?: number
  meta?: Record<string, unknown>
}

export interface VaultTreeNode {
  path: string
  name: string
  kind: 'file' | 'folder'
  extension: string
  size?: number
  mtimeMs?: number
  badge?: string
  protected?: boolean
  children?: VaultTreeNode[]
}

export interface VaultWatchEvent {
  type: 'tree-changed' | 'file-changed' | 'file-removed'
  path?: string
  mtimeMs?: number
}

export type BackendRpcHandler = (params: unknown) => Promise<unknown> | unknown

export interface PiframeMainContext {
  extensionId: string
  extensionDir: string
  vaultPath: string | null
  registerRpc: (method: string, handler: BackendRpcHandler) => void
  emit: (event: string, payload?: unknown) => void
}

export interface ExtensionRpcApi {
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  onEvent: (handler: (event: { extensionId: string; event: string; payload?: unknown }) => void) => () => void
}

export interface ExtensionSettingsApi {
  getAll: (
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Promise<Record<string, unknown>>
  get: <T = unknown>(
    key: string,
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Promise<T | undefined>
  set: (
    key: string,
    value: unknown,
    scope?: 'user' | 'project',
    target?: 'piframe' | 'pi'
  ) => Promise<void>
  delete: (key: string, scope?: 'user' | 'project', target?: 'piframe' | 'pi') => Promise<void>
  reset: (scope?: 'user' | 'project', target?: 'piframe' | 'pi') => Promise<void>
  onChange?: (handler: (event: { extensionId: string; scope: 'user' | 'project' }) => void) => () => void
}

export interface WorkspaceExtensionContext {
  readonly kind: 'workspace'
  readonly extensionId: string
  readonly workspaceId: string
  readonly vaultPath: string
  readonly theme: ThemeState
  readonly textScale: number
  readonly vault: {
    getTree: () => Promise<VaultTreeNode[]>
    watch: (handler: (event: VaultWatchEvent) => void) => () => void
  }
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly navigation?: ExtensionNavigationApi
  readonly chat: {
    askAbout: (quote: ChatQuote) => void
    openChat: () => void
  }
  readonly onThemeChange: (handler: (theme: ThemeState) => void) => () => void
  readonly onTextScaleChange: (handler: (scale: number) => void) => () => void
  readonly onUpdateTextScale: (scale: number) => void
  readonly onRevealInFinder: (relPath: string) => void
  readonly onOpenExternal: (url: string) => Promise<void>
  readonly onSelectFile: (relPath: string) => void
  readonly onOpenWorkspace: (extensionId: string, workspaceId: string) => void
  readonly onOpenSettings: (tab?: string) => void
}

// =============================================================================
// Canonical Enums & Taxonomy
// =============================================================================

export const MUSCLE_GROUPS = [
  'chest',
  'back_lats',
  'back_upper',
  'shoulders_front',
  'shoulders_side',
  'shoulders_rear',
  'biceps',
  'triceps',
  'forearms',
  'quads',
  'hamstrings',
  'glutes',
  'calves',
  'abs'
] as const

export type MuscleGroup = (typeof MUSCLE_GROUPS)[number]

export const EQUIPMENT_KINDS = [
  'barbell',
  'dumbbell',
  'cable',
  'machine',
  'bodyweight',
  'kettlebell',
  'ez_bar',
  'smith_machine',
  'band',
  'other'
] as const

export type EquipmentKind = (typeof EQUIPMENT_KINDS)[number]

export const MOVEMENT_PATTERNS = [
  'horizontal_push',
  'vertical_push',
  'horizontal_pull',
  'vertical_pull',
  'squat',
  'hinge',
  'lunge',
  'isolation',
  'core',
  'carry'
] as const

export type MovementPattern = (typeof MOVEMENT_PATTERNS)[number]

export const LOAD_MODES = ['external', 'bodyweight', 'assisted', 'timed'] as const
export type LoadMode = (typeof LOAD_MODES)[number]

export type WeightUnit = 'kg' | 'lb'
export type LengthUnit = 'cm' | 'in'

export const PROGRAM_STATUSES = ['active', 'draft', 'archived'] as const
export type ProgramStatus = (typeof PROGRAM_STATUSES)[number]

export const WORKOUT_STATUSES = ['planned', 'completed'] as const
export type WorkoutStatus = (typeof WORKOUT_STATUSES)[number]

export type UncheckedCompleteMode = 'auto' | 'complete_filled' | 'complete_all' | 'keep_unchecked'

export type GymView = 'day' | 'programs' | 'exercises' | 'progress'

// =============================================================================
// Lightweight Unit Preferences (`settings.json`)
// =============================================================================

export interface GymSettings {
  version: 1
  weightUnit: WeightUnit
  lengthUnit: LengthUnit
  updatedAt: string
}

export interface UpdateSettingsInput {
  weightUnit?: WeightUnit
  lengthUnit?: LengthUnit
}

// =============================================================================
// Exercise Library
// =============================================================================

export interface Exercise {
  id: string
  name: string
  primaryMuscles: MuscleGroup[]
  secondaryMuscles: MuscleGroup[]
  equipment: EquipmentKind
  movementPattern: MovementPattern
  loadMode: LoadMode
  perHand?: boolean
  instructions?: string
  notes?: string
  imagePath?: string
  isBuiltIn: boolean
  archived?: boolean
  createdAt: string
  updatedAt: string
}

export interface SetExerciseImageInput {
  filename?: string
  base64?: string
  sourcePath?: string
}

export interface SetExerciseImageResult {
  exercise: Exercise
  imagePath: string
  mimeType: string
  sizeBytes: number
}

export interface ReadExerciseImageResult {
  imagePath: string
  mimeType: string
  dataUrl: string
  sizeBytes: number
}

export interface DeleteExerciseImageResult {
  deleted: boolean
  exercise: Exercise
}

export interface ExercisesFile {
  version: 1
  custom: Exercise[]
  overrides: Record<string, Partial<Exercise>>
}

export interface ListExercisesFilter {
  query?: string
  muscle?: MuscleGroup
  equipment?: EquipmentKind
  loadMode?: LoadMode
  includeArchived?: boolean
}

export interface CreateExerciseInput {
  id?: string
  name: string
  primaryMuscles: MuscleGroup[]
  secondaryMuscles?: MuscleGroup[]
  equipment: EquipmentKind
  movementPattern: MovementPattern
  loadMode?: LoadMode
  perHand?: boolean
  instructions?: string
  notes?: string
}

export interface UpdateExerciseInput {
  name?: string
  primaryMuscles?: MuscleGroup[]
  secondaryMuscles?: MuscleGroup[]
  equipment?: EquipmentKind
  movementPattern?: MovementPattern
  loadMode?: LoadMode
  perHand?: boolean
  instructions?: string
  notes?: string
  archived?: boolean
}

// =============================================================================
// Training Programs (Workouts & Exercises Only — Sets/Reps Logged Per Session)
// =============================================================================

export interface ProgramExerciseSlot {
  id: string
  exerciseId: string
  notes?: string
}

export interface ProgramDay {
  id: string
  name: string
  weekday?: number | null // 0=Sun..6=Sat
  notes?: string
  exercises: ProgramExerciseSlot[]
}

export interface TrainingProgram {
  version: 1
  id: string
  slug: string
  name: string
  description?: string
  status: ProgramStatus
  days: ProgramDay[]
  createdAt: string
  updatedAt: string
}

export interface ProgramExerciseSlotInput {
  id?: string
  exerciseId: string
  notes?: string
}

export interface ProgramDayInput {
  id?: string
  name: string
  weekday?: number | null
  notes?: string
  exercises: ProgramExerciseSlotInput[]
}

export interface CreateProgramInput {
  name: string
  description?: string
  status?: ProgramStatus
  days: ProgramDayInput[]
}

export interface UpdateProgramInput {
  name?: string
  description?: string
  status?: ProgramStatus
  days?: ProgramDayInput[]
}

export interface StartProgramWorkoutInput {
  programId: string
  programDayId: string
  date: string
  status?: WorkoutStatus
}

export interface ScheduleProgramWeekInput {
  programId: string
  weekStartDate: string
}

// =============================================================================
// Workouts & Sets (Weight & Reps Filled Per Session)
// =============================================================================

export interface WorkoutSet {
  id: string
  weight: number
  reps: number
  durationSec?: number | null
  completed: boolean
  notes?: string
}

export interface WorkoutExerciseEntry {
  id: string
  exerciseId: string
  exerciseNameSnapshot: string
  notes?: string
  sets: WorkoutSet[]
}

export interface WorkoutSession {
  id: string
  date: string
  title: string
  status: WorkoutStatus
  weightUnit: WeightUnit
  programId?: string | null
  programDayId?: string | null
  startedAt?: string | null
  completedAt?: string | null
  durationMin?: number | null
  notes?: string
  exercises: WorkoutExerciseEntry[]
  createdAt: string
  updatedAt: string
}

export interface WorkoutDayFile {
  version: 1
  date: string
  sessions: WorkoutSession[]
}

export interface WorkoutSetInput {
  id?: string
  weight?: number
  reps?: number
  durationSec?: number | null
  completed?: boolean
  notes?: string
}

export interface WorkoutExerciseInput {
  id?: string
  exerciseId: string
  exerciseNameSnapshot?: string
  notes?: string
  sets: WorkoutSetInput[]
}

export interface CreateWorkoutInput {
  date: string
  title: string
  status?: WorkoutStatus
  weightUnit?: WeightUnit
  programId?: string | null
  programDayId?: string | null
  startedAt?: string | null
  completedAt?: string | null
  durationMin?: number | null
  notes?: string
  exercises?: WorkoutExerciseInput[]
}

export interface UpdateWorkoutInput {
  newDate?: string
  title?: string
  status?: WorkoutStatus
  weightUnit?: WeightUnit
  programId?: string | null
  programDayId?: string | null
  startedAt?: string | null
  completedAt?: string | null
  durationMin?: number | null
  notes?: string
  exercises?: WorkoutExerciseInput[]
}

export interface CompleteWorkoutInput {
  completedAt?: string
  durationMin?: number | null
  uncheckedMode?: UncheckedCompleteMode
}

export interface ListWorkoutRangeInput {
  startDate: string
  endDate: string
  status?: WorkoutStatus
  programId?: string
}

// =============================================================================
// Progress Snapshots (Timestamped Metrics: Weight, Measurements, Custom)
// =============================================================================

export const MEASUREMENT_KEYS = [
  'neck',
  'shoulders',
  'chest',
  'waist',
  'hips',
  'leftArm',
  'rightArm',
  'leftThigh',
  'rightThigh',
  'leftCalf',
  'rightCalf'
] as const

export type MeasurementKey = (typeof MEASUREMENT_KEYS)[number]

export interface BodyMeasurements {
  unit: LengthUnit
  neck?: number | null
  shoulders?: number | null
  chest?: number | null
  waist?: number | null
  hips?: number | null
  leftArm?: number | null
  rightArm?: number | null
  leftThigh?: number | null
  rightThigh?: number | null
  leftCalf?: number | null
  rightCalf?: number | null
}

export interface CustomMetricValue {
  label: string
  value: number
  unit: string
}

export interface ProgressSnapshot {
  id: string
  recordedAt: string // ISO datetime string e.g. '2026-12-30T08:15'
  weight?: number | null
  weightUnit?: WeightUnit
  bodyFatPct?: number | null
  measurements?: BodyMeasurements
  customMetrics?: CustomMetricValue[]
  notes?: string
  createdAt: string
  updatedAt: string
}

export interface ProgressSnapshotsFile {
  version: 1
  snapshots: ProgressSnapshot[]
}

export interface CreateSnapshotInput {
  recordedAt: string
  weight?: number | null
  weightUnit?: WeightUnit
  bodyFatPct?: number | null
  measurements?: Partial<BodyMeasurements> | null
  customMetrics?: CustomMetricValue[] | null
  notes?: string | null
}

export interface UpdateSnapshotInput {
  recordedAt?: string
  weight?: number | null
  weightUnit?: WeightUnit
  bodyFatPct?: number | null
  measurements?: Partial<BodyMeasurements> | null
  customMetrics?: CustomMetricValue[] | null
  notes?: string | null
}

export interface SnapshotMetricSeriesPoint {
  snapshotId: string
  recordedAt: string
  date: string
  value: number
}

export interface SnapshotMetricOption {
  key: string // 'weight' | 'bodyFatPct' | 'meas:<key>' | 'custom:<label>'
  label: string
  unit: string
  latestValue: number
  delta: number | null
  points: SnapshotMetricSeriesPoint[]
}

// =============================================================================
// Enrichment, PRs & Views
// =============================================================================

export type PRBadgeKind = 'e1rm' | 'weight' | 'duration'

export interface EnrichedWorkoutExercise {
  entry: WorkoutExerciseEntry
  exercise: Exercise | null
  workingSetsCount: number
  tonnage: number
  topE1RM: number | null
  setPrBadges: Record<string, PRBadgeKind[]>
}

export interface WorkoutSessionStats {
  totalSets: number
  completedSets: number
  workingSets: number
  tonnage: number
  tonnageUnit: WeightUnit
  prCount: number
}

export interface EnrichedWorkoutSession {
  session: WorkoutSession
  exercises: EnrichedWorkoutExercise[]
  stats: WorkoutSessionStats
}

export interface WorkoutDayView {
  date: string
  sessions: EnrichedWorkoutSession[]
  dayStats: {
    completedSessions: number
    plannedSessions: number
    workingSets: number
    plannedTotalSets: number
    plannedCheckedSets: number
    tonnage: number
    tonnageUnit: WeightUnit
    prCount: number
  }
}

export interface ExercisePRRecord {
  value: number
  unit: WeightUnit | 'sec'
  date: string
  sessionId: string
  weight: number
  reps: number
  durationSec?: number | null
}

export interface ExercisePRSummary {
  exerciseId: string
  exerciseName: string
  bestE1RM: ExercisePRRecord | null
  bestWeight: ExercisePRRecord | null
  bestSetVolume: ExercisePRRecord | null
  bestDurationSec: ExercisePRRecord | null
  totalCompletedSessions: number
  lastPerformedDate: string | null
}

export interface ExerciseHistoryPoint {
  date: string
  sessionId: string
  sessionTitle: string
  weightUnit: WeightUnit
  topWeight: number
  topE1RM: number | null
  sessionVolume: number
  workingSets: number
  bestDurationSec: number | null
  sets: WorkoutSet[]
}

export interface ExerciseHistoryView {
  exercise: Exercise
  prs: ExercisePRSummary
  points: ExerciseHistoryPoint[]
}

export interface GymSnapshot {
  settings: GymSettings
  exercises: Exercise[]
  programs: TrainingProgram[]
  activeProgramId: string | null
  workoutDates: string[]
  completedWorkoutDates: string[]
  snapshots: ProgressSnapshot[]
  prs: ExercisePRSummary[]
}

// =============================================================================
// Active Context, Navigation & Global Bridge
// =============================================================================

export interface GymActiveContext {
  view: GymView
  selectedDate: string | null
  programId: string | null
  exerciseId: string | null
}

export interface GymNavigationPayload {
  view?: GymView
  date?: string
  programId?: string | null
  exerciseId?: string | null
}

export interface GymGlobalBridge {
  getVaultPath: () => string | null
  getStore: () => unknown
  notifyChanged: (payload?: unknown) => void
  getActiveContext: () => GymActiveContext
  setActiveContext: (ctx: Partial<GymActiveContext>) => GymActiveContext
}
