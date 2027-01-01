/**
 * Authoritative shared types for `piframe-opencourse-creator`.
 */
import type { ExtensionNavigationApi } from '@piframe/navigation'

export const EXTENSION_ID = 'piframe-opencourse-creator'
export const OPENCOURSE_REL_ROOT = '.pi/piframe-extension-data/piframe-opencourse'
export const OPENCOURSE_PIFRAME_REL_ROOT = '.piframe/extension-data/piframe-opencourse'
export const MAX_CELL_BYTES = 1024 * 1024

export const EVENT_COURSES_CHANGED = 'creator:coursesChanged'
export const EVENT_DRAFT_CHANGED = 'creator:draftChanged'
export const EVENT_RUN_STATE_CHANGED = 'creator:runStateChanged'
export const EVENT_OPEN_COURSE = 'creator:openCourse'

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

export interface ExtensionRpcApi {
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  onEvent: (
    handler: (event: { extensionId: string; event: string; payload?: unknown }) => void
  ) => () => void
}

export interface ExtensionSettingsApi {
  getAll: (scope?: 'user' | 'project' | 'effective') => Promise<Record<string, unknown>>
  get: <T = unknown>(key: string, scope?: 'user' | 'project' | 'effective') => Promise<T | undefined>
  set: (key: string, value: unknown, scope?: 'user' | 'project') => Promise<void>
  delete: (key: string, scope?: 'user' | 'project') => Promise<void>
  reset: (scope?: 'user' | 'project') => Promise<void>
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
  readonly chat: {
    askAbout: (quote: ChatQuote) => void
    openChat: () => void
  }
  readonly navigation?: ExtensionNavigationApi
  readonly onThemeChange?: (handler: (theme: ThemeState) => void) => () => void
  readonly onTextScaleChange?: (handler: (scale: number) => void) => () => void
  readonly onUpdateTextScale?: (scale: number) => void
  readonly onRevealInFinder?: (relPath: string) => void
  readonly onOpenExternal?: (url: string) => Promise<void>
  readonly onSelectFile: (relPath: string) => void
  readonly onOpenSettings: (tab?: string) => void
}

export interface PiframeMainContext {
  extensionId: string
  extensionDir: string
  projectPath: string | null
  registerRpc: (method: string, handler: (params: unknown) => Promise<unknown> | unknown) => void
  emit: (event: string, payload?: unknown) => void
}

// =============================================================================
// Courses, Blocks, Modules & Manifest (OpenCourse Schema v1.9)
// =============================================================================

export type Difficulty = 'beginner' | 'intermediate' | 'advanced'
export type QuizKind = 'single' | 'multiple' | 'text'
export type OutputMatch = 'exact' | 'trimmed' | 'lines'
export type CourseSource = 'created' | 'imported'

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

export interface Lesson extends LocalNode {
  slug: string
  title: string
  objectives?: string[]
  estimated_minutes?: number
  blocks: Block[]
  flashcards?: Flashcard[]
}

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

// =============================================================================
// Authoring Documents, Drafts, Attachments & Overview Models
// =============================================================================

export interface Attachment {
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
  manifest: CourseManifest | null
  importedAt: string
  updatedAt?: string
  source?: CourseSource
  attachments?: Attachment[]
  nodeRefMap?: Record<string, string>
  error?: string
}

export interface CourseDraft {
  courseId: string
  baseRevision: number
  draftVersion: number
  manifest: CourseManifest
  dirty: boolean
}

export interface AuthoringCourse {
  document: CourseDocument
  draft: CourseDraft
}

export interface CourseNode {
  id: string
  parentId: string | null
  kind: string
  label: string
}

export interface SavePreview {
  errors: string[]
  deleted: CourseNode[]
  affectedProgressItems: number
  workspaces: number
}

export type SaveCourseResult =
  | { status: 'ok'; revision: number; nodeRefMap?: Record<string, string> }
  | { status: 'conflict' }
  | { status: 'invalid'; errors: string[] }
  | { status: 'confirmation-required'; preview: SavePreview }

export type AttachmentKind = 'image' | 'video' | 'visualization'

export interface AttachmentUpload {
  attachment: Attachment
  htmlEntries: string[]
}

export interface ExportZipResult {
  saved: string | null
  filename?: string
  bytes?: Uint8Array
}

export type AuthoringTarget =
  | { kind: 'overview' }
  | { kind: 'module' | 'lesson' | 'project' | 'block' | 'flashcard'; ref: string }

export interface AuthoringRunState {
  editing: boolean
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

export interface CreatorCourseOverview extends CourseManifest {
  courseId: string
  revision: number
  source: CourseSource
  coverUrl?: string
  flatLessons: LessonRef[]
  flatItems: CourseItemRef[]
  totalMinutes: number
  lessonCount: number
  projectCount: number
  flashcardCount: number
  hasNotebook: boolean
  hasPythonContent: boolean
  hasUnsavedDraft?: boolean
  updatedAt?: string
}

export interface CreatorCourseSummary {
  courseId: string
  version?: string
  source: CourseSource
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
  hasNotebook: boolean
  hasUnsavedDraft?: boolean
  updatedAt?: string
  error?: string
}

export interface CourseProgress {
  courseId: string
  lastLesson?: { moduleId: string; lessonId: string }
  lastItem?:
    | { kind: 'lesson'; moduleId: string; lessonId: string }
    | { kind: 'project'; moduleId: string }
  projects: Record<string, { startedAt?: string; completedAt?: string }>
  lastAccessed?: string
  lastOpenedAt?: string
  completedLessons: string[]
  quizAttempts: Record<string, { submitted: string[]; isCorrect: boolean; at: string }>
  exercises: Record<string, { completedAt?: string; lastRun?: { at: string; passed: boolean } }>
}

export interface GradeResult {
  isCorrect: boolean
  score: number
  correct: string[]
}

export type ActiveCreatorView =
  | { kind: 'library' }
  | { kind: 'overview'; courseId: string }
  | {
      kind: 'editor'
      courseId: string
      mode: 'manual' | 'ai'
      target: AuthoringTarget
      draftVersion?: number
    }

export type CourseCreatorNavigateView = 'library' | 'overview' | 'editor'

export interface CourseCreatorNavigatePayload {
  view: CourseCreatorNavigateView
  course_id?: string
  ref?: string | null
  mode?: 'manual' | 'ai'
}
