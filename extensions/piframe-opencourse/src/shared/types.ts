/**
 * Authoritative shared types for `piframe-opencourse` (core, main backend,
 * Pi extension tools, chat block, settings tab, and workspace renderer).
 */

import type { ExtensionNavigationApi } from '@piframe/navigation'

export const EXTENSION_ID = 'piframe-opencourse'
/** Pi-shared domain data (courses, documents, progress, flashcards, notebooks, exercises, projects). */
export const OPENCOURSE_REL_ROOT = '.pi/piframe-extension-data/piframe-opencourse'
/** Piframe-only generated assets (`viz-bridge.js`). The active view lives in memory only. */
export const OPENCOURSE_PIFRAME_REL_ROOT = '.piframe/extension-data/piframe-opencourse'

export const EVENT_COURSES_CHANGED = 'opencourse:coursesChanged'
export const EVENT_DOCUMENTS_CHANGED = 'opencourse:documentsChanged'
export const EVENT_REVIEW_CHANGED = 'opencourse:reviewChanged'
export const EVENT_NOTEBOOK = 'opencourse:notebookEvent'
export const EVENT_RUN_DATA = 'opencourse:runData'
export const EVENT_ENV_CHANGED = 'opencourse:envChanged'
export const EVENT_NAVIGATE = 'opencourse.navigate'
export const EVENT_POMODORO_CHANGED = 'opencourse:pomodoroChanged'

export type {
  PomodoroCommand,
  PomodoroCycle,
  PomodoroSettings,
  PomodoroState
} from '../core/pomodoro'

export type OpenCourseNavigationTarget =
  | { kind: 'course'; courseId: string }
  | { kind: 'documentOverview'; documentId: string }

export type OpenCourseNavigateView =
  | 'library'
  | 'course'
  | 'lesson'
  | 'notebook'
  | 'project'
  | 'documents'
  | 'document_overview'
  | 'document'
  | 'review'

export interface OpenCourseNavigatePayload {
  view: OpenCourseNavigateView
  course_id?: string
  module_id?: string
  lesson_id?: string
  document_id?: string
  page?: number
  target_kind?: 'course' | 'document'
  review_count?: ReviewCount
}

// =============================================================================
// piframe Host Context Contracts (mirrors piframe/src/renderer/extensions/ExtensionHost.tsx)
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

export interface ExtensionRpcApi {
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  onEvent: (handler: (event: { extensionId: string; event: string; payload?: unknown }) => void) => () => void
}

export interface ExtensionSettingsApi {
  getAll: (scope?: 'user' | 'project' | 'effective') => Promise<Record<string, unknown>>
  get: <T = unknown>(key: string, scope?: 'user' | 'project' | 'effective') => Promise<T | undefined>
  set: (key: string, value: unknown, scope?: 'user' | 'project') => Promise<void>
  delete: (key: string, scope?: 'user' | 'project') => Promise<void>
  reset: (scope?: 'user' | 'project') => Promise<void>
}

export interface ExtensionServicesApi {
  has: (name: string) => Promise<boolean>
  list: () => Promise<string[]>
  call: <T = unknown>(name: string, method: string, params?: unknown) => Promise<T>
  onChanged: (cb: (services: string[]) => void) => () => void
}

export interface WorkspaceExtensionContext {
  readonly kind: 'workspace'
  readonly extensionId: string
  readonly workspaceId: string
  readonly projectPath: string
  readonly theme: ThemeState
  readonly textScale?: number
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly services?: ExtensionServicesApi
  readonly navigation?: ExtensionNavigationApi
  readonly chat: {
    askAbout: (quote: ChatQuote) => void
    openChat: () => void
  }
  readonly onThemeChange?: (handler: (theme: ThemeState) => void) => () => void
  readonly onTextScaleChange?: (handler: (scale: number) => void) => () => void
  readonly onUpdateTextScale?: (scale: number) => void
  readonly onRevealInFinder?: (relPath: string) => void
  readonly onOpenExternal?: (url: string) => Promise<void>
  readonly onSelectFile: (relPath: string) => void
  readonly onOpenSettings: (tab?: string) => void
}

export interface SettingsTabExtensionContext {
  readonly kind: 'settingsTab'
  readonly extensionId: string
  readonly tabId: string
  readonly tabKey: string
  readonly projectPath: string | null
  readonly projectTrusted: boolean
  readonly theme: ThemeState
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly onThemeChange: (handler: (theme: ThemeState) => void) => () => void
  readonly onOpenSettings: (tab?: string) => void
  readonly onClose: () => void
}

export interface TitleBarItemExtensionContext {
  readonly kind: 'titleBarItem'
  readonly extensionId: string
  readonly itemId: string
  readonly windowId: number
  readonly isMainWindow: boolean
  readonly projectPath: string
  readonly theme: ThemeState
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly services: ExtensionServicesApi
  readonly onThemeChange: (handler: (theme: ThemeState) => void) => () => void
  readonly onOpenWorkspace: (extensionId: string, workspaceId: string) => void
  readonly onOpenSettings: (tab?: string) => void
  readonly onOpenExternal: (url: string) => Promise<void>
}

export interface ChatBlockContext {
  readonly kind: 'chatBlock'
  readonly extensionId: string
  readonly mode: 'pending' | 'tool' | 'custom'
  readonly sessionId: string | null
  readonly toolCallId?: string
  readonly toolName?: string
  readonly args?: Record<string, unknown>
  readonly details?: unknown
  readonly status?: 'running' | 'done' | 'error' | 'blocked'
  readonly request?: {
    requestId: string
    sessionId: string
    requestType: string
    toolCallId?: string
    payload: unknown
  }
  readonly theme?: ThemeState
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly respond?: (value: unknown) => Promise<boolean>
  readonly cancel?: () => Promise<boolean>
}

export interface ExtensionBackendSettingsApi {
  getAll: (
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Record<string, unknown>
  get: (
    key: string,
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => unknown
  set: (
    key: string,
    value: unknown,
    scope?: 'user' | 'project',
    target?: 'piframe' | 'pi'
  ) => void
  delete: (key: string, scope?: 'user' | 'project', target?: 'piframe' | 'pi') => void
  reset: (scope?: 'user' | 'project', target?: 'piframe' | 'pi') => void
}

export type BackendRpcHandler = (params: unknown) => Promise<unknown> | unknown

export interface ExtensionBackendServicesApi {
  register: (name: string, handlers: Record<string, BackendRpcHandler>) => () => void
  has: (name: string) => boolean
  list: () => string[]
  call: <T = unknown>(name: string, method: string, params?: unknown) => Promise<T>
  onChanged: (cb: (services: string[]) => void) => () => void
}

export interface PiframeMainContext {
  extensionId: string
  extensionDir: string
  projectPath: string | null
  registerRpc: (method: string, handler: BackendRpcHandler) => void
  emit: (event: string, payload?: unknown) => void
  settings?: ExtensionBackendSettingsApi
  services?: ExtensionBackendServicesApi
  onSystemResume?: (handler: () => void) => () => void
}

// =============================================================================
// Courses, Blocks, Modules & Manifest
// =============================================================================

export type Difficulty = 'beginner' | 'intermediate' | 'advanced'
export type QuizKind = 'single' | 'multiple' | 'text'
export type OutputMatch = 'exact' | 'trimmed' | 'lines'

export interface RuntimeSpec {
  language?: string
  version?: string
  packages?: string[]
  flags?: string[]
}

export interface ResolvedRuntime {
  language: string
  version?: string
  packages: string[]
  flags: string[]
}

export interface LocalNode {
  nodeId?: string
  uid?: string
}

export interface BlockNode extends LocalNode {
  slug: string
}

export interface ExtraFile extends LocalNode {
  path: string
  content: string
}

export interface ImageAttribution {
  source_url: string
  title?: string
  author?: string
  author_url?: string
  license?: string
  license_url?: string
}

export interface MarkdownBlock extends BlockNode {
  type: 'markdown'
  content: string
}

export interface LatexBlock extends BlockNode {
  type: 'latex'
  content: string
}

export interface PythonCellBlock extends BlockNode {
  type: 'python-cell'
  content: string
}

export interface ImageBlock extends BlockNode {
  type: 'image'
  src: string
  alt?: string
  caption?: string
  attribution?: ImageAttribution
}

export interface VideoBlock extends BlockNode {
  type: 'video'
  src: string
  poster?: string
  caption?: string
}

export interface VisualizationBlock extends BlockNode {
  type: 'visualization'
  src: string
  title?: string
  height?: number
}

export interface QuizOption extends LocalNode {
  id: string
  text: string
  correct: boolean
}

export interface QuizBlock extends BlockNode {
  type: 'quiz'
  id: string
  kind: QuizKind
  question: string
  options?: QuizOption[]
  answers?: string[]
  explanation?: string
}

export interface ExerciseBlock extends BlockNode {
  type: 'exercise'
  id: string
  title: string
  prompt: string
  runtime?: RuntimeSpec
  starter_code?: string
  solution?: string
  tests?: string
  test_command?: string
  extra_files?: ExtraFile[]
  expected_output?: string
  stdin?: string
  match?: OutputMatch
  packages?: string[]
  verification_instructions: string
  hints?: string[]
}

export type Block =
  | MarkdownBlock
  | LatexBlock
  | PythonCellBlock
  | ImageBlock
  | VideoBlock
  | VisualizationBlock
  | QuizBlock
  | ExerciseBlock

export interface Flashcard extends LocalNode {
  id: string
  question: string
  answer: string
  image?: { src: string; alt?: string }
}

export type LearnerFlashcard = Omit<Flashcard, 'answer'>

export interface Lesson extends LocalNode {
  slug: string
  title: string
  objectives?: string[]
  estimated_minutes?: number
  blocks: Block[]
  flashcards?: Flashcard[]
}

export type LearnerLesson = Omit<Lesson, 'flashcards'> & { flashcards?: LearnerFlashcard[] }

export interface LessonModule extends LocalNode {
  type?: 'lessons'
  slug: string
  title: string
  lessons: Lesson[]
}

export interface ProjectRequirement extends LocalNode {
  id: string
  description: string
}

export interface ProjectDeliverable extends LocalNode {
  id: string
  title: string
  description: string
  paths?: string[]
  acceptance_criteria: string[]
}

export interface ProjectDefinition extends LocalNode {
  definition: string
  objectives?: string[]
  estimated_minutes?: number
  requirements: ProjectRequirement[]
  deliverables: ProjectDeliverable[]
  starter_files?: ExtraFile[]
}

export interface ProjectModule extends LocalNode {
  type: 'project'
  slug: string
  title: string
  project: ProjectDefinition
  lessons?: never
}

export type Module = LessonModule | ProjectModule

export interface NotebookDeclaration {
  cells?: { content: string }[]
}

export interface CourseManifest {
  schema_version: string
  slug: string
  title: string
  version?: string
  uid?: string
  description?: string
  author?: string
  difficulty?: Difficulty
  estimated_hours?: number
  subject?: string
  runtime?: RuntimeSpec
  python_version?: string
  prerequisites?: string[]
  tags?: string[]
  cover_image?: string
  notebook?: NotebookDeclaration
  modules: Module[]
}

export type CourseSource = 'created' | 'imported'

export interface CourseAttachment {
  id: string
  entry: string
  files: string[]
  managed: boolean
  attribution?: ImageAttribution
  image_url?: string
}

export interface CourseDocument {
  version: 1
  courseId: string
  revision: number
  manifest: CourseManifest
  importedAt: string
  source?: CourseSource
  attachments?: CourseAttachment[]
  nodeRefMap?: Record<string, string>
}

export interface LessonRef {
  moduleId: string
  moduleTitle: string
  lessonId: string
  title: string
  index: number
}

export interface ProjectRef {
  kind: 'project'
  moduleId: string
  title: string
  index: number
}

export type CourseItemRef = (LessonRef & { kind: 'lesson' }) | ProjectRef

export interface Course extends CourseManifest {
  courseId: string
  revision: number
  source: CourseSource
  root: string
  coverUrl?: string
  flatLessons: LessonRef[]
  flatItems: CourseItemRef[]
  totalMinutes: number
  quizIds: string[]
  exerciseIds: string[]
  hasNotebook: boolean
  hasPythonContent: boolean
}

export type CourseView = Omit<Course, 'root' | 'modules'> & {
  modules: (
    | ProjectModule
    | (Omit<LessonModule, 'lessons'> & {
        lessons: LearnerLesson[]
      })
  )[]
}

export type CourseProgressStatus = 'not-started' | 'in-progress' | 'completed'

export interface CourseSummary {
  courseId: string
  version?: string
  source?: CourseSource
  slug: string
  title: string
  description?: string
  author?: string
  difficulty?: Difficulty
  estimated_hours?: number
  subject?: string
  tags?: string[]
  coverUrl?: string
  lessonCount: number
  projectCount: number
  progressPercent: number
  progressStatus: CourseProgressStatus
  lastOpenedAt?: string
  hasNotebook: boolean
  hasPythonContent: boolean
  error?: string
}

export type ImportResult =
  | { status: 'ok'; courseId: string; title: string }
  | { status: 'invalid'; message: string }
  | { status: 'rejected'; message: string }

// =============================================================================
// Progress & Quizzes
// =============================================================================

export interface QuizAttempt {
  submitted: string[]
  isCorrect: boolean
  at: string
}

export interface ExerciseProgress {
  completedAt?: string
  lastRun?: { at: string; passed: boolean }
}

export interface ProjectProgress {
  startedAt?: string
  completedAt?: string
}

export interface CourseProgress {
  courseId: string
  lastLesson?: { moduleId: string; lessonId: string }
  lastItem?:
    | { kind: 'lesson'; moduleId: string; lessonId: string }
    | { kind: 'project'; moduleId: string }
  projects: Record<string, ProjectProgress>
  lastAccessed?: string
  lastOpenedAt?: string
  completedLessons: string[]
  quizAttempts: Record<string, QuizAttempt>
  exercises: Record<string, ExerciseProgress>
}

export interface GradeResult {
  isCorrect: boolean
  score: number
  correct: string[]
}

export interface QuizVerdict extends GradeResult {
  explanation?: string
  progress: CourseProgress
}

// =============================================================================
// Exercises & Projects
// =============================================================================

export interface ExerciseTarget {
  courseId: string
  blockId: string
}

export interface ExerciseSession {
  courseId: string
  blockId: string
  exerciseRelDir: string
  language: string
  languageLabel: string
  indentUnit: string
  learnerFile: string
  testCommand: string
  hasTests: boolean
  canRun: boolean
  content: string
  mtimeMs: number
}

export type WriteExerciseResult =
  | { ok: true; mtimeMs: number }
  | { ok: false; reason: 'conflict'; content: string; mtimeMs: number }
  | { ok: false; reason: 'too-large' }

export interface RunOutcome {
  exitCode: number | null
  timedOut: boolean
  cancelled: boolean
  failedStep?: string
}

export type RunTestsResult =
  | { status: 'ok'; outcome: RunOutcome; progress: CourseProgress }
  | { status: 'conflict'; content: string; mtimeMs: number }
  | { status: 'no-env'; message: string }
  | { status: 'unsupported'; command: string; reason: string }

export interface RunDataEvent {
  courseId: string
  blockId: string
  chunk: string
}

export interface ProjectTarget {
  courseId: string
  moduleId: string
}

export interface InstalledEditor {
  id: string
  label: string
}

export interface ProjectWorkspace {
  directory: string
  relDirectory: string
  missing: boolean
  editors: InstalledEditor[]
  preferredEditor: string | null
}

// =============================================================================
// Existing Python 3 Environments (Zero Bundling / Zero Provisioning)
// =============================================================================

export type PythonEnvKind = 'venv' | 'conda' | 'pyenv' | 'homebrew' | 'system' | 'custom'
export type PythonEnvStatus = 'ready' | 'missing' | 'invalid'

export interface PythonEnvironment {
  pythonPath: string
  name: string
  pythonVersion: string
  kind: PythonEnvKind
  status: PythonEnvStatus
  statusMessage?: string
  isVenv: boolean
  venvDir?: string
  isCustom?: boolean
}

export interface PythonEnvSelection {
  pythonPath: string | null
  source: 'course' | 'project' | 'none'
  environment: PythonEnvironment | null
}

// =============================================================================
// Python Notebooks & Inline Lesson Python Cells
// =============================================================================

export const MAX_CELL_BYTES = 1024 * 1024
export const MAX_OUTPUT_BYTES = 1024 * 1024
export const MAX_NOTEBOOK_CELLS = 500

export type NotebookMimeBundle = Record<string, string | string[] | Record<string, unknown>>

export interface NotebookStreamOutput {
  output_type: 'stream'
  name: 'stdout' | 'stderr'
  text: string
}

export interface NotebookExecuteResultOutput {
  output_type: 'execute_result'
  execution_count: number | null
  data: NotebookMimeBundle
  metadata?: Record<string, unknown>
}

export interface NotebookDisplayDataOutput {
  output_type: 'display_data'
  data: NotebookMimeBundle
  metadata?: Record<string, unknown>
}

export interface NotebookErrorOutput {
  output_type: 'error'
  ename: string
  evalue: string
  traceback: string[]
}

export type NotebookOutput =
  | NotebookStreamOutput
  | NotebookExecuteResultOutput
  | NotebookDisplayDataOutput
  | NotebookErrorOutput

export interface CellExecution {
  runId: string
  generation: string
  count: number
  code: string
  status: 'running' | 'complete' | 'failed' | 'stopped'
  outputs: NotebookOutput[]
  truncated?: boolean
  at: string
}

export interface NotebookCell {
  id: string
  cellType?: 'code' | 'markdown'
  content: string
  execution?: CellExecution
}

export interface NotebookDocument {
  version: 1
  revision: number
  cells: NotebookCell[]
}

export type NotebookSaveResult =
  | { ok: true; document: NotebookDocument }
  | { ok: false; document: NotebookDocument }

export interface NotebookStatus {
  enabled: boolean
  envReady: boolean
  envPath: string | null
  envLabel?: string
  envError?: string
  kernel: 'stopped' | 'starting' | 'stopping' | 'idle' | 'busy'
  generation?: string
  runningCellId?: string
}

export interface CellTarget {
  courseId: string
  cellId: string
  kind: 'notebook' | 'lesson'
}

export interface CellRunRequest extends CellTarget {
  requestId: string
}

export type NotebookEvent =
  | { type: 'status'; courseId: string; status: NotebookStatus }
  | { type: 'document'; courseId: string; document: NotebookDocument }
  | { type: 'execution'; target: CellRunRequest; execution: CellExecution }

// =============================================================================
// Documents (Local PDF Library)
// =============================================================================

export const MAX_PAGE_TEXT = 64_000
export const DOCUMENT_INDEX_VERSION = 1

export interface DocumentSection {
  id: string
  title: string
  page: number
  depth: number
  top?: number
}

export interface DocumentSummary {
  id: string
  title: string
  description: string
  tags: string[]
  bytes: number
  fingerprint: string
  pages: number
  indexedPages: number
  searchablePages: number
  status: 'indexing' | 'ready' | 'error'
  error: string | null
  readPage: number
  createdAt: string
}

export interface DocumentView extends DocumentSummary {
  sections: DocumentSection[]
  lastPage: number
  pdfUrl: string
}

export interface DocumentHit {
  page: number
  excerpt: string
}

export interface DocumentSearch {
  hits: DocumentHit[]
  indexedPages: number
  pages: number
  complete: boolean
  more: boolean
}

export type DocumentImportResult = {
  status: 'ok'
  document: DocumentSummary
  duplicate: boolean
}

// =============================================================================
// Flashcards & FSRS Spaced Repetition
// =============================================================================

export interface ReviewTarget {
  kind: 'course' | 'document'
  id: string
}

export type ReviewRating = 'again' | 'hard' | 'good' | 'easy'
export type ReviewCount = 10 | 15 | 20

export interface StoredCardState {
  due: string
  stability: number
  difficulty: number
  elapsed_days: number
  scheduled_days: number
  learning_steps: number
  reps: number
  lapses: number
  state: number
  last_review?: string
}

export interface PersonalCard {
  id: string
  target: ReviewTarget
  question: string
  answer: string
  createdAt: string
  source?: string
  state?: StoredCardState
  version: number
}

export interface PersonalCardDraft {
  id: string
  question: string
  answer: string
}

export interface FlashcardProposalPayload {
  target: ReviewTarget
  targetTitle: string
  cards: PersonalCardDraft[]
}

export interface FlashcardProposalResponse {
  decisions: Record<string, 'save' | 'dismiss'>
}

export interface ReviewSummary {
  defaultCount: number
  personalCount: number
  total: number
  eligible: number
  due: number
  new: number
  practiced: number
  estimatedRecall: number | null
  nextDue: string | null
}

export interface ReviewCard extends LearnerFlashcard {
  source: 'default' | 'personal'
  sourceLabel?: string
  lessonId?: string
  lessonTitle?: string
  early: boolean
}

export interface ReviewSession {
  id: string
  target: ReviewTarget
  title: string
  courseId: string
  courseTitle: string
  total: number
  reviewed: number
  ratings: Record<ReviewRating, number>
  card: ReviewCard | null
  summary: ReviewSummary
}

export interface ReviewAnswer {
  answer: string
  intervals: Record<ReviewRating, string>
}

// =============================================================================
// Active Learner View (for Pi Awareness Tools)
// =============================================================================

export type ActiveOpenCourseView =
  | { kind: 'library' }
  | { kind: 'course'; courseId: string }
  | { kind: 'lesson'; courseId: string; moduleId: string; lessonId: string; exerciseBlockId?: string | null }
  | { kind: 'notebook'; courseId: string; cellId?: string | null }
  | { kind: 'project'; courseId: string; moduleId: string }
  | { kind: 'documents' }
  | { kind: 'documentOverview'; documentId: string }
  | { kind: 'document'; documentId: string; page: number }
  | { kind: 'review'; target: ReviewTarget }
