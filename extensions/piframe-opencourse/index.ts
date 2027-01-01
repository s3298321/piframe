/**
 * Standard Pi extension entry for `piframe-opencourse`.
 *
 * Self-contained with zero runtime npm dependencies so it works identically in:
 * - `piframe` desktop app (live active-view awareness + rich inline `propose_flashcards` chat block)
 * - vanilla `pi` TUI (reads `<cwd>/.pi/piframe-extension-data/piframe-opencourse/` directly + `ctx.ui.confirm` fallback;
 *   no active view, since that only exists while the piframe UI is running)
 *
 * CRITICAL INVARIANT: All course reading & search tools strictly strip quiz answers,
 * quiz explanations, exercise solutions, exercise tests, and expected outputs so the
 * AI tutor never leaks spoilers.
 */

import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import { createActivityLogTools } from '@piframe/activity-log'
import { createWorkspaceNavigationTool } from '@piframe/navigation'
import {
  logOpenCourseActivity,
  OPENCOURSE_LOG_ACTIONS,
  OPENCOURSE_LOG_ENTITY_TYPES,
  snippetForSummary
} from './src/shared/activity-log'
import type {
  OpenCourseNavigatePayload,
  OpenCourseNavigateView,
  ReviewCount
} from './src/shared/types'

export const PROPOSE_FLASHCARDS_TOOL_NAME = 'propose_flashcards'
export const PROPOSE_FLASHCARDS_REQUEST_TYPE = 'opencourse.propose_flashcards'
const OPENCOURSE_REL_ROOT = '.pi/piframe-extension-data/piframe-opencourse'
const MAX_CHUNK_CHARS = 7_000
const MAX_CARD_TEXT = 4_000
const MAX_PROPOSAL_CARDS = 10

interface PiToolTextContent {
  type: 'text'
  text: string
}

interface PiToolResult<TDetails = unknown> {
  content: PiToolTextContent[]
  details: TDetails
  isError?: boolean
}

interface PiframeSessionUiHook {
  readonly apiVersion?: number
  readonly sessionId?: string
  requestChatBlock?: <T = unknown>(options: {
    requestType: string
    toolCallId?: string
    payload?: unknown
    signal?: AbortSignal
  }) => Promise<{ cancelled?: boolean; value?: T }>
}

interface PiToolExecutionContext {
  cwd?: string
  hasUI?: boolean
  mode?: string
  ui?: {
    confirm?: (title: string, message: string, opts?: { signal?: AbortSignal }) => Promise<boolean>
    notify?: (message: string, type?: 'info' | 'warning' | 'error') => void
    readonly piframe?: PiframeSessionUiHook
  }
}

interface PiToolDefinition<TParams = unknown, TDetails = unknown> {
  name: string
  label: string
  description: string
  promptSnippet?: string
  promptGuidelines?: string[]
  parameters: Record<string, unknown>
  annotations?: {
    readOnlyHint?: boolean
    destructiveHint?: boolean
    idempotentHint?: boolean
    openWorldHint?: boolean
  }
  executionMode?: 'sequential' | 'parallel'
  execute: (
    toolCallId: string,
    params: TParams,
    signal: AbortSignal | undefined,
    onUpdate: ((partialResult: PiToolResult<TDetails>) => void) | undefined,
    ctx: PiToolExecutionContext
  ) => Promise<PiToolResult<TDetails>>
}

interface PiExtensionAPI {
  registerTool?: (tool: PiToolDefinition<any, any>) => void
  registerCommand?: (
    name: string,
    options: {
      description?: string
      handler: (args: string, ctx: PiToolExecutionContext) => Promise<void> | void
    }
  ) => void
}

interface OpenCourseHostHook {
  projectPath?: string
  getActiveView?: () => Record<string, unknown>
  notifyReviewChanged?: (target: { kind: 'course' | 'document'; id: string }) => void
}

// Minimal structural interfaces for reading plain JSON files on disk
interface RawBlock {
  type: string
  nodeId?: string
  slug?: string
  id?: string
  content?: string
  title?: string
  caption?: string
  alt?: string
  question?: string
  options?: Array<{ id?: string; text?: string }>
  prompt?: string
  starter_code?: string
  verification_instructions?: string
  hints?: string[]
}

interface RawLesson {
  nodeId?: string
  slug: string
  title: string
  objectives?: string[]
  estimated_minutes?: number
  blocks?: RawBlock[]
}

interface RawModule {
  type?: 'lessons' | 'project'
  nodeId?: string
  slug: string
  title: string
  lessons?: RawLesson[]
  project?: {
    definition: string
    objectives?: string[]
    estimated_minutes?: number
    requirements?: Array<{ id: string; description: string }>
    deliverables?: Array<{
      id: string
      title: string
      description: string
      paths?: string[]
      acceptance_criteria?: string[]
    }>
  }
}

interface RawCourseDoc {
  courseId: string
  revision?: number
  manifest?: {
    slug: string
    title: string
    subject?: string
    difficulty?: string
    description?: string
    modules?: RawModule[]
  }
}

interface RawProgress {
  completedLessons?: string[]
  projects?: Record<string, { completedAt?: string }>
}

interface RawDocMeta {
  id: string
  title: string
  pages?: number
  indexedPages?: number
  searchablePages?: number
  status?: string
  error?: string | null
  readPage?: number
  lastPage?: number
  sections?: Array<{ id: string; title: string; page: number; depth: number }>
}

interface RawNotebookDoc {
  version: number
  revision: number
  cells: Array<{
    id: string
    content: string
    execution?: {
      status?: string
      code?: string
      outputs?: Array<{
        output_type?: string
        name?: string
        text?: string
        ename?: string
        evalue?: string
        traceback?: string[]
        data?: Record<string, unknown>
      }>
    }
  }>
}

function safeRealpath(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

function resolveProjectPath(ctx?: PiToolExecutionContext): string | null {
  const cwd = typeof ctx?.cwd === 'string' && ctx.cwd.trim() ? ctx.cwd.trim() : null
  const host = (globalThis as { __PIFRAME__?: { getProjectPath?: () => string | null } }).__PIFRAME__
  const hostProject = typeof host?.getProjectPath === 'function' ? host.getProjectPath() : null
  if (hostProject && (!cwd || safeRealpath(cwd) === safeRealpath(hostProject))) {
    return hostProject
  }
  return cwd ?? process.cwd()
}

function getLiveHook(projectPath: string): OpenCourseHostHook | null {
  const hook = (globalThis as { __PIFRAME_OPENCOURSE__?: OpenCourseHostHook }).__PIFRAME_OPENCOURSE__
  if (!hook || !hook.projectPath) return null
  return safeRealpath(hook.projectPath) === safeRealpath(projectPath) ? hook : null
}

function ocRoot(projectPath: string): string {
  return path.join(projectPath, OPENCOURSE_REL_ROOT)
}

function readJson<T>(absPath: string): T | null {
  if (!existsSync(absPath)) return null
  try {
    return JSON.parse(readFileSync(absPath, 'utf8')) as T
  } catch {
    return null
  }
}

function atomicWriteJson(absPath: string, value: unknown): void {
  const dir = path.dirname(absPath)
  mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(absPath)}.${randomUUID()}.tmp`)
  try {
    writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
    renameSync(tmp, absPath)
  } catch (err) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      // ignore
    }
    throw err
  }
}

function assertSafeId(raw: unknown, label: string): string {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(raw.trim())) {
    throw new Error(`Invalid ${label}.`)
  }
  return raw.trim()
}

const VALID_NAVIGATE_VIEWS = new Set<OpenCourseNavigateView>([
  'library',
  'course',
  'lesson',
  'notebook',
  'project',
  'documents',
  'document_overview',
  'document',
  'review'
])

const VALID_REVIEW_COUNTS = new Set<ReviewCount>([10, 15, 20])

function readOptionalTrimmedString(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') return ''
  return raw.trim()
}

function formatBlockSpoilerFree(block: RawBlock): string | null {
  switch (block.type) {
    case 'markdown':
      return block.content ?? ''
    case 'latex':
      return `[LaTeX formula] ${block.content ?? ''}`
    case 'python-cell':
      return `[Python cell]\n\n\`\`\`python\n${block.content ?? ''}\n\`\`\``
    case 'image':
      return block.caption || block.alt ? `[Image: ${block.caption ?? block.alt}]` : '[Image]'
    case 'video':
      return block.caption ? `[Video: ${block.caption}]` : '[Video]'
    case 'visualization':
      return `[Interactive visualization${block.title ? `: ${block.title}` : ''} — sandboxed frame]`
    case 'quiz': {
      // NEVER include `correct`, `answers`, or `explanation`!
      const opts = (block.options ?? []).map((o) => `- ${o.text ?? ''}`)
      return [`[Quiz question] ${block.question ?? ''}`, ...opts].join('\n')
    }
    case 'exercise': {
      // NEVER include `solution`, `tests`, or `expected_output`!
      const parts = [`[Exercise: ${block.title ?? ''}]`, block.prompt ?? '']
      if (block.starter_code) {
        parts.push(`Starter code:\n\`\`\`\n${block.starter_code}\n\`\`\``)
      }
      if (block.verification_instructions) {
        parts.push(`Verification instructions: ${block.verification_instructions}`)
      }
      if (Array.isArray(block.hints) && block.hints.length > 0) {
        parts.push(`Hints:\n${block.hints.map((h) => `- ${h}`).join('\n')}`)
      }
      return parts.join('\n\n')
    }
    default:
      return null
  }
}

function flattenLessonSpoilerFree(
  courseTitle: string,
  subject: string | undefined,
  moduleTitle: string,
  lesson: RawLesson
): string {
  const head = [
    `Course: ${courseTitle}${subject ? ` (${subject})` : ''}`,
    `Module: ${moduleTitle}`,
    `Lesson: ${lesson.title}`
  ]
  if (lesson.objectives?.length) {
    head.push('', 'Objectives:', ...lesson.objectives.map((o) => `- ${o}`))
  }
  const body = (lesson.blocks ?? [])
    .map(formatBlockSpoilerFree)
    .filter((t): t is string => t !== null && t.trim().length > 0)
    .join('\n\n')
  return `${head.join('\n')}\n\n--- Lesson content ---\n\n${body}`
}

function flattenProjectSpoilerFree(courseTitle: string, mod: RawModule): string {
  const p = mod.project
  if (!p) return ''
  const parts = [`Course: ${courseTitle}`, `Project: ${mod.title}`, '', p.definition]
  if (p.objectives?.length) {
    parts.push('', 'Objectives:', ...p.objectives.map((o) => `- ${o}`))
  }
  if (p.requirements?.length) {
    parts.push('', 'Requirements:', ...p.requirements.map((r) => `- [${r.id}] ${r.description}`))
  }
  if (p.deliverables?.length) {
    parts.push('', 'Deliverables:')
    for (const d of p.deliverables) {
      parts.push(`- ${d.title} (${d.id}): ${d.description}`)
      if (d.paths?.length) parts.push(`  Paths: ${d.paths.join(', ')}`)
      for (const c of d.acceptance_criteria ?? []) {
        parts.push(`  - Acceptance criterion: ${c}`)
      }
    }
  }
  return parts.join('\n')
}

function modIdOf(mod: RawModule): string {
  return mod.nodeId || mod.slug
}

function lessonIdOf(lesson: RawLesson): string {
  return lesson.nodeId || lesson.slug
}

function loadCourseDoc(projectPath: string, courseId: string): RawCourseDoc | null {
  const safeId = assertSafeId(courseId, 'course_id')
  return readJson<RawCourseDoc>(path.join(ocRoot(projectPath), 'courses', safeId, 'document.json'))
}

function loadProgress(projectPath: string, courseId: string): RawProgress {
  const safeId = assertSafeId(courseId, 'course_id')
  return (
    readJson<RawProgress>(path.join(ocRoot(projectPath), 'courses', safeId, 'progress.json')) ?? {}
  )
}

function buildCourseSections(doc: RawCourseDoc, progress: RawProgress) {
  const manifest = doc.manifest
  if (!manifest) return []
  const completedLessons = new Set(progress.completedLessons ?? [])
  const out: Array<{
    module_id: string
    lesson_id: string | null
    kind: 'lesson' | 'project'
    title: string
    completed: boolean
    block_count?: number
    text: () => string
  }> = []

  for (const mod of manifest.modules ?? []) {
    const mid = modIdOf(mod)
    if (mod.type === 'project') {
      out.push({
        module_id: mid,
        lesson_id: null,
        kind: 'project',
        title: mod.title,
        completed: Boolean(progress.projects?.[mid]?.completedAt),
        text: () => flattenProjectSpoilerFree(manifest.title, mod)
      })
    } else {
      for (const lesson of mod.lessons ?? []) {
        const lid = lessonIdOf(lesson)
        out.push({
          module_id: mid,
          lesson_id: lid,
          kind: 'lesson',
          title: `${mod.title} / ${lesson.title}`,
          completed:
            completedLessons.has(lid) || completedLessons.has(`${mid}/${lid}`),
          block_count: lesson.blocks?.length ?? 0,
          text: () => flattenLessonSpoilerFree(manifest.title, manifest.subject, mod.title, lesson)
        })
      }
    }
  }
  return out
}

function listAllCourses(projectPath: string) {
  const dir = path.join(ocRoot(projectPath), 'courses')
  if (!existsSync(dir)) return []
  const out: Array<{
    course_id: string
    title: string
    subject?: string
    difficulty?: string
    lessons: number
    projects: number
    completed_items: number
    progress_percent: number
  }> = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const doc = readJson<RawCourseDoc>(path.join(dir, entry.name, 'document.json'))
    if (!doc?.manifest) continue
    const progress = loadProgress(projectPath, entry.name)
    const sections = buildCourseSections(doc, progress)
    const lessons = sections.filter((s) => s.kind === 'lesson').length
    const projects = sections.filter((s) => s.kind === 'project').length
    const completed = sections.filter((s) => s.completed).length
    out.push({
      course_id: doc.courseId || entry.name,
      title: doc.manifest.title,
      ...(doc.manifest.subject ? { subject: doc.manifest.subject } : {}),
      ...(doc.manifest.difficulty ? { difficulty: doc.manifest.difficulty } : {}),
      lessons,
      projects,
      completed_items: completed,
      progress_percent: sections.length ? Math.round((completed / sections.length) * 100) : 0
    })
  }
  return out
}

function listAllDocuments(projectPath: string) {
  const dir = path.join(ocRoot(projectPath), 'documents')
  if (!existsSync(dir)) return []
  const out: Array<{
    document_id: string
    title: string
    pages: number
    read_page: number
    read_percent: number
    status: string
    searchable_pages: number
  }> = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const meta = readJson<RawDocMeta>(path.join(dir, entry.name, 'meta.json'))
    if (!meta) continue
    const pages = meta.pages ?? 0
    const readPage = meta.readPage ?? 0
    out.push({
      document_id: meta.id || entry.name,
      title: meta.title,
      pages,
      read_page: readPage,
      read_percent: pages > 0 ? Math.min(100, Math.round((readPage / pages) * 100)) : 0,
      status: meta.status ?? 'unknown',
      searchable_pages: meta.searchablePages ?? 0
    })
  }
  return out
}

function formatNotebookOutput(output: NonNullable<RawNotebookDoc['cells'][number]['execution']>['outputs']): string {
  if (!Array.isArray(output) || output.length === 0) return '(no output)'
  const lines: string[] = []
  for (const item of output) {
    if (item.output_type === 'stream') {
      lines.push(`[${item.name ?? 'stdout'}] ${item.text ?? ''}`)
    } else if (item.output_type === 'error') {
      lines.push(`[error] ${item.ename ?? 'Error'}: ${item.evalue ?? ''}`)
    } else if (item.output_type === 'execute_result' || item.output_type === 'display_data') {
      const plain = item.data?.['text/plain']
      if (typeof plain === 'string') lines.push(plain)
      else if (item.data?.['image/png'] || item.data?.['image/jpeg'] || item.data?.['image/svg+xml']) {
        lines.push('[rich image/plot output]')
      }
    }
  }
  return lines.join('\n')
}

/** Live piframe UI view only; vanilla `pi` (no running piframe for this project) has no active view. */
function readActiveView(projectPath: string): Record<string, unknown> | null {
  return getLiveHook(projectPath)?.getActiveView?.() ?? null
}

function okJson(payload: unknown): PiToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    details: payload
  }
}

function errResult(message: string): PiToolResult {
  return {
    content: [{ type: 'text', text: message }],
    details: { error: message },
    isError: true
  }
}

export function createOpenCourseTools(): PiToolDefinition<any, any>[] {
  return [
    {
      name: 'opencourse_get_active_context',
      label: 'OpenCourse Active Context',
      description:
        'Inspect what the learner currently has open in OpenCourse (course overview, lesson, exercise workbench, Python notebook, project, PDF document + current page, or flashcard review), including a bounded spoiler-free excerpt of the active material.',
      promptSnippet: 'Check which OpenCourse course, lesson, notebook, project, or PDF page the learner is viewing',
      promptGuidelines: [
        'Call opencourse_get_active_context whenever the user asks about "this lesson", "this course", "this exercise", "this PDF", "this notebook", or asks for tutoring help in OpenCourse.',
        'For deeper material beyond the excerpt, use opencourse_list_course_sections, opencourse_search_course, opencourse_read_course_section, opencourse_read_notebook, or the opencourse_*_document tools.'
      ],
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      async execute(_id, _params, _sig, _onUpdate, ctx) {
        const projectPath = resolveProjectPath(ctx)
        if (!projectPath) return errResult('No active project found.')
        const view = readActiveView(projectPath)
        const courses = listAllCourses(projectPath)
        const documents = listAllDocuments(projectPath)

        if (!view) {
          return okJson({ activeView: null, courses, documents })
        }

        let excerpt: string | undefined
        let meta: Record<string, unknown> | undefined

        if (
          (view.kind === 'lesson' || view.kind === 'project') &&
          typeof view.courseId === 'string' &&
          typeof view.moduleId === 'string'
        ) {
          const doc = loadCourseDoc(projectPath, view.courseId)
          if (doc?.manifest) {
            const sections = buildCourseSections(doc, loadProgress(projectPath, view.courseId))
            const sec = sections.find(
              (s) =>
                s.module_id === view.moduleId &&
                s.lesson_id === (view.kind === 'lesson' ? String(view.lessonId ?? '') : null)
            )
            if (sec) {
              const full = sec.text()
              excerpt = full.slice(0, MAX_CHUNK_CHARS)
              meta = {
                courseTitle: doc.manifest.title,
                sectionTitle: sec.title,
                truncated: full.length > MAX_CHUNK_CHARS
              }
            }
          }
        } else if (view.kind === 'course' && typeof view.courseId === 'string') {
          const doc = loadCourseDoc(projectPath, view.courseId)
          if (doc?.manifest) {
            meta = {
              courseTitle: doc.manifest.title,
              description: doc.manifest.description?.slice(0, 2000)
            }
          }
        } else if (view.kind === 'notebook' && typeof view.courseId === 'string') {
          const nb = readJson<RawNotebookDoc>(
            path.join(ocRoot(projectPath), 'courses', assertSafeId(view.courseId, 'courseId'), 'notebook', 'notebook.json')
          )
          if (nb) {
            meta = { cellCount: nb.cells.length, revision: nb.revision }
            excerpt = nb.cells
              .slice(0, 6)
              .map(
                (c, i) =>
                  `--- Cell ${i + 1} (${c.id}) ---\n${c.content}\nOutput: ${formatNotebookOutput(c.execution?.outputs)}`
              )
              .join('\n\n')
              .slice(0, MAX_CHUNK_CHARS)
          }
        } else if (
          (view.kind === 'document' || view.kind === 'documentOverview') &&
          typeof view.documentId === 'string'
        ) {
          const safeDocId = assertSafeId(view.documentId, 'documentId')
          const dmeta = readJson<RawDocMeta>(
            path.join(ocRoot(projectPath), 'documents', safeDocId, 'meta.json')
          )
          if (dmeta) {
            const page = typeof view.page === 'number' ? view.page : (dmeta.lastPage ?? 1)
            const pagesFile = readJson<{ pages?: Record<string, string> }>(
              path.join(ocRoot(projectPath), 'documents', safeDocId, 'pages.json')
            )
            const pageText = pagesFile?.pages?.[String(page)] ?? ''
            meta = {
              title: dmeta.title,
              page,
              totalPages: dmeta.pages ?? 0,
              readPage: dmeta.readPage ?? 0,
              indexStatus: dmeta.status
            }
            excerpt = pageText.slice(0, MAX_CHUNK_CHARS)
          }
        }

        return okJson({
          activeView: view,
          ...(meta ? { meta } : {}),
          ...(excerpt !== undefined ? { excerpt } : {}),
          librarySummary: { courseCount: courses.length, documentCount: documents.length }
        })
      }
    },

    {
      name: 'opencourse_list_library',
      label: 'List OpenCourse Library',
      description: 'List all locally imported OpenCourse courses and PDF documents in this project.',
      promptSnippet: 'List all courses and PDF documents imported in OpenCourse',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      async execute(_id, _params, _sig, _onUpdate, ctx) {
        const projectPath = resolveProjectPath(ctx)
        if (!projectPath) return errResult('No active project found.')
        return okJson({
          courses: listAllCourses(projectPath),
          documents: listAllDocuments(projectPath)
        })
      }
    },

    {
      name: 'opencourse_list_course_sections',
      label: 'List Course Sections',
      description:
        'List modules, lessons, and projects in an OpenCourse course without loading their bodies. Use returned module_id and lesson_id with opencourse_read_course_section.',
      parameters: {
        type: 'object',
        properties: {
          course_id: { type: 'string', description: 'Course ID from active context or library.' },
          cursor: { type: 'integer', minimum: 0, description: 'Zero-based pagination offset.' }
        },
        required: ['course_id'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      async execute(_id, params: { course_id: string; cursor?: number }, _sig, _onUpdate, ctx) {
        const projectPath = resolveProjectPath(ctx)
        if (!projectPath) return errResult('No active project found.')
        try {
          const doc = loadCourseDoc(projectPath, params.course_id)
          if (!doc?.manifest) return errResult('Course not found.')
          const all = buildCourseSections(doc, loadProgress(projectPath, params.course_id))
          const cursor = Math.max(0, Math.floor(params.cursor ?? 0))
          const slice = all.slice(cursor, cursor + 30).map(({ text: _t, ...rest }) => rest)
          return okJson({
            course_id: doc.courseId,
            title: doc.manifest.title,
            sections: slice,
            total: all.length,
            nextCursor: cursor + slice.length < all.length ? cursor + slice.length : null
          })
        } catch (err) {
          return errResult((err as Error).message)
        }
      }
    },

    {
      name: 'opencourse_search_course',
      label: 'Search Course Content',
      description:
        'Search learner-facing text across a course (quiz answers and exercise solutions are strictly excluded). Returns matching section IDs and focused excerpts.',
      parameters: {
        type: 'object',
        properties: {
          course_id: { type: 'string' },
          query: { type: 'string', minLength: 1, maxLength: 300 },
          cursor: { type: 'integer', minimum: 0 }
        },
        required: ['course_id', 'query'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      async execute(
        _id,
        params: { course_id: string; query: string; cursor?: number },
        _sig,
        _onUpdate,
        ctx
      ) {
        const projectPath = resolveProjectPath(ctx)
        if (!projectPath) return errResult('No active project found.')
        try {
          const doc = loadCourseDoc(projectPath, params.course_id)
          if (!doc?.manifest) return errResult('Course not found.')
          const words = params.query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
          if (!words.length) return okJson({ hits: [], nextCursor: null })
          const all = buildCourseSections(doc, loadProgress(projectPath, params.course_id))
          const matches = all.flatMap((section) => {
            const text = section.text()
            const lower = text.toLocaleLowerCase()
            if (!words.every((w) => lower.includes(w))) return []
            const start = Math.max(0, lower.indexOf(words[0]!) - 160)
            return [{ section, excerpt: text.slice(start, start + 600) }]
          })
          const cursor = Math.max(0, Math.floor(params.cursor ?? 0))
          const hits = matches.slice(cursor, cursor + 8).map(({ section, excerpt }) => ({
            module_id: section.module_id,
            lesson_id: section.lesson_id,
            title: section.title,
            excerpt
          }))
          return okJson({
            hits,
            nextCursor: cursor + hits.length < matches.length ? cursor + hits.length : null
          })
        } catch (err) {
          return errResult((err as Error).message)
        }
      }
    },

    {
      name: 'opencourse_read_course_section',
      label: 'Read Course Section',
      description:
        'Read learner-facing text of one lesson or project in bounded chunks (quiz answers and exercise solutions are excluded). Follow nextOffset if non-null.',
      parameters: {
        type: 'object',
        properties: {
          course_id: { type: 'string' },
          module_id: { type: 'string' },
          lesson_id: {
            type: ['string', 'null'],
            description: 'Lesson ID for a lesson, or null for a project module.'
          },
          offset: { type: 'integer', minimum: 0 }
        },
        required: ['course_id', 'module_id'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      async execute(
        _id,
        params: { course_id: string; module_id: string; lesson_id?: string | null; offset?: number },
        _sig,
        _onUpdate,
        ctx
      ) {
        const projectPath = resolveProjectPath(ctx)
        if (!projectPath) return errResult('No active project found.')
        try {
          const doc = loadCourseDoc(projectPath, params.course_id)
          if (!doc?.manifest) return errResult('Course not found.')
          const all = buildCourseSections(doc, loadProgress(projectPath, params.course_id))
          const targetLesson = params.lesson_id ?? null
          const section = all.find(
            (s) => s.module_id === params.module_id && s.lesson_id === targetLesson
          )
          if (!section) return errResult('That section was not found in this course.')
          const full = section.text()
          const offset = Math.max(0, Math.floor(params.offset ?? 0))
          const text = full.slice(offset, offset + MAX_CHUNK_CHARS)
          return okJson({
            title: section.title,
            text,
            nextOffset: offset + text.length < full.length ? offset + text.length : null
          })
        } catch (err) {
          return errResult((err as Error).message)
        }
      }
    },

    {
      name: 'opencourse_read_notebook',
      label: 'Read Course Python Notebook',
      description:
        'Read one cell and its saved output from a course Python notebook using a zero-based cell cursor and character offset.',
      parameters: {
        type: 'object',
        properties: {
          course_id: { type: 'string' },
          cursor: { type: 'integer', minimum: 0, description: 'Zero-based cell index.' },
          offset: { type: 'integer', minimum: 0, description: 'Character offset inside the cell.' }
        },
        required: ['course_id'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      async execute(
        _id,
        params: { course_id: string; cursor?: number; offset?: number },
        _sig,
        _onUpdate,
        ctx
      ) {
        const projectPath = resolveProjectPath(ctx)
        if (!projectPath) return errResult('No active project found.')
        try {
          const safeId = assertSafeId(params.course_id, 'course_id')
          const nb = readJson<RawNotebookDoc>(
            path.join(ocRoot(projectPath), 'courses', safeId, 'notebook', 'notebook.json')
          )
          if (!nb || !Array.isArray(nb.cells)) return errResult('This course has no saved notebook yet.')
          const cursor = Math.max(0, Math.floor(params.cursor ?? 0))
          const offset = Math.max(0, Math.floor(params.offset ?? 0))
          const cell = nb.cells[cursor]
          if (!cell) return okJson({ totalCells: nb.cells.length, cell: null, nextCursor: null })
          const statusNote = cell.execution
            ? `${cell.execution.status ?? 'complete'}${cell.execution.code !== cell.content ? ', source edited since last run' : ''}`
            : 'not run'
          const full = `Code:\n${cell.content}\n\nSaved output (${statusNote}):\n${formatNotebookOutput(cell.execution?.outputs)}`
          const text = full.slice(offset, offset + 6_000)
          return okJson({
            source: `Notebook cell ${cursor + 1} of ${nb.cells.length}`,
            cellId: cell.id,
            text,
            nextOffset: offset + text.length < full.length ? offset + text.length : null,
            nextCursor: cursor + 1 < nb.cells.length ? cursor + 1 : null,
            revision: nb.revision
          })
        } catch (err) {
          return errResult((err as Error).message)
        }
      }
    },

    {
      name: 'opencourse_list_document_sections',
      label: 'List PDF Outline Sections',
      description: 'List outline/heading sections of an imported OpenCourse PDF document.',
      parameters: {
        type: 'object',
        properties: {
          document_id: { type: 'string' },
          cursor: { type: 'integer', minimum: 0 }
        },
        required: ['document_id'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      async execute(_id, params: { document_id: string; cursor?: number }, _sig, _onUpdate, ctx) {
        const projectPath = resolveProjectPath(ctx)
        if (!projectPath) return errResult('No active project found.')
        try {
          const safeId = assertSafeId(params.document_id, 'document_id')
          const meta = readJson<RawDocMeta>(path.join(ocRoot(projectPath), 'documents', safeId, 'meta.json'))
          if (!meta) return errResult('Document not found.')
          const all = meta.sections ?? []
          const cursor = Math.max(0, Math.floor(params.cursor ?? 0))
          const sections = all.slice(cursor, cursor + 40)
          return okJson({
            title: meta.title,
            pages: meta.pages ?? 0,
            status: meta.status,
            sections,
            nextCursor: cursor + sections.length < all.length ? cursor + sections.length : null
          })
        } catch (err) {
          return errResult((err as Error).message)
        }
      }
    },

    {
      name: 'opencourse_search_document',
      label: 'Search PDF Document',
      description:
        'Search extracted text of an imported OpenCourse PDF document. Reports incomplete indexing honestly.',
      parameters: {
        type: 'object',
        properties: {
          document_id: { type: 'string' },
          query: { type: 'string', minLength: 1, maxLength: 300 },
          cursor: { type: 'integer', minimum: 0 }
        },
        required: ['document_id', 'query'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      async execute(
        _id,
        params: { document_id: string; query: string; cursor?: number },
        _sig,
        _onUpdate,
        ctx
      ) {
        const projectPath = resolveProjectPath(ctx)
        if (!projectPath) return errResult('No active project found.')
        try {
          const safeId = assertSafeId(params.document_id, 'document_id')
          const meta = readJson<RawDocMeta>(path.join(ocRoot(projectPath), 'documents', safeId, 'meta.json'))
          if (!meta) return errResult('Document not found.')
          const pagesFile = readJson<{ pages?: Record<string, string> }>(
            path.join(ocRoot(projectPath), 'documents', safeId, 'pages.json')
          )
          const pages = pagesFile?.pages ?? {}
          const words = params.query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
          const hitsAll: Array<{ page: number; excerpt: string }> = []
          const nums = Object.keys(pages)
            .map(Number)
            .filter((n) => Number.isSafeInteger(n) && n >= 1)
            .sort((a, b) => a - b)
          for (const page of nums) {
            const text = pages[String(page)] ?? ''
            const lower = text.toLocaleLowerCase()
            if (!words.every((w) => lower.includes(w))) continue
            const start = Math.max(0, lower.indexOf(words[0]!) - 120)
            hitsAll.push({ page, excerpt: text.slice(start, start + 360).replace(/\s+/g, ' ').trim() })
          }
          const cursor = Math.max(0, Math.floor(params.cursor ?? 0))
          const hits = hitsAll.slice(cursor, cursor + 10)
          return okJson({
            hits,
            indexedPages: meta.indexedPages ?? 0,
            pages: meta.pages ?? 0,
            complete: meta.status === 'ready',
            nextCursor: cursor + hits.length < hitsAll.length ? cursor + hits.length : null
          })
        } catch (err) {
          return errResult((err as Error).message)
        }
      }
    },

    {
      name: 'opencourse_read_document_pages',
      label: 'Read PDF Pages',
      description:
        'Read extracted text from 1–3 consecutive physical pages of an imported OpenCourse PDF document.',
      parameters: {
        type: 'object',
        properties: {
          document_id: { type: 'string' },
          start_page: { type: 'integer', minimum: 1 },
          count: { type: 'integer', minimum: 1, maximum: 3 },
          offset: { type: 'integer', minimum: 0 }
        },
        required: ['document_id', 'start_page'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      async execute(
        _id,
        params: { document_id: string; start_page: number; count?: number; offset?: number },
        _sig,
        _onUpdate,
        ctx
      ) {
        const projectPath = resolveProjectPath(ctx)
        if (!projectPath) return errResult('No active project found.')
        try {
          const safeId = assertSafeId(params.document_id, 'document_id')
          const meta = readJson<RawDocMeta>(path.join(ocRoot(projectPath), 'documents', safeId, 'meta.json'))
          if (!meta) return errResult('Document not found.')
          const pagesFile = readJson<{ pages?: Record<string, string> }>(
            path.join(ocRoot(projectPath), 'documents', safeId, 'pages.json')
          )
          const pagesMap = pagesFile?.pages ?? {}
          const start = Math.max(1, Math.floor(params.start_page))
          const count = Math.min(3, Math.max(1, Math.floor(params.count ?? 1)))
          const offset = Math.max(0, Math.floor(params.offset ?? 0))

          const chunks: string[] = []
          for (let p = start; p < start + count; p++) {
            const text = pagesMap[String(p)]
            chunks.push(`--- Page ${p} ---\n${text && text.length > 0 ? text : '(no extracted text on this page)'}`)
          }
          const combined = chunks.join('\n\n')
          const excerpt = combined.slice(offset, offset + MAX_CHUNK_CHARS)
          return okJson({
            title: meta.title,
            start_page: start,
            end_page: start + count - 1,
            total_pages: meta.pages ?? 0,
            index_status: meta.status,
            text: excerpt,
            nextOffset: offset + excerpt.length < combined.length ? offset + excerpt.length : null
          })
        } catch (err) {
          return errResult((err as Error).message)
        }
      }
    },

    {
      name: PROPOSE_FLASHCARDS_TOOL_NAME,
      label: 'Propose Personal Flashcards',
      description:
        'Propose 1–10 personal FSRS flashcards for an OpenCourse course or PDF document. Displays an interactive preview card for the learner to save or dismiss each card before writing to disk.',
      promptSnippet: 'Propose personal flashcards for the learner to review and save in OpenCourse',
      promptGuidelines: [
        'Use propose_flashcards when the user asks to create flashcards from a lesson, discussion, or PDF.',
        'Keep each question focused on one atomic concept and each answer concise and self-contained.'
      ],
      parameters: {
        type: 'object',
        properties: {
          target_kind: { type: 'string', enum: ['course', 'document'] },
          target_id: { type: 'string', description: 'Course ID or Document ID.' },
          cards: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_PROPOSAL_CARDS,
            items: {
              type: 'object',
              properties: {
                question: { type: 'string', minLength: 1, maxLength: MAX_CARD_TEXT },
                answer: { type: 'string', minLength: 1, maxLength: MAX_CARD_TEXT }
              },
              required: ['question', 'answer'],
              additionalProperties: false
            }
          }
        },
        required: ['target_kind', 'target_id', 'cards'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      executionMode: 'sequential',
      async execute(
        toolCallId,
        params: {
          target_kind: 'course' | 'document'
          target_id: string
          cards: Array<{ question: string; answer: string }>
        },
        signal,
        _onUpdate,
        ctx
      ) {
        const projectPath = resolveProjectPath(ctx)
        if (!projectPath) return errResult('No active project found.')
        try {
          const targetKind = params.target_kind
          if (targetKind !== 'course' && targetKind !== 'document') {
            return errResult('target_kind must be "course" or "document".')
          }
          const targetId = assertSafeId(params.target_id, 'target_id')

          let targetTitle = targetId
          let flashcardsFile: string
          if (targetKind === 'course') {
            const doc = loadCourseDoc(projectPath, targetId)
            if (!doc?.manifest) return errResult('Target course not found.')
            targetTitle = doc.manifest.title
            flashcardsFile = path.join(ocRoot(projectPath), 'courses', targetId, 'flashcards.json')
          } else {
            const meta = readJson<RawDocMeta>(
              path.join(ocRoot(projectPath), 'documents', targetId, 'meta.json')
            )
            if (!meta) return errResult('Target document not found.')
            targetTitle = meta.title
            flashcardsFile = path.join(ocRoot(projectPath), 'documents', targetId, 'flashcards.json')
          }

          if (!Array.isArray(params.cards) || params.cards.length === 0) {
            return errResult('Provide at least one flashcard.')
          }
          const drafts = params.cards.slice(0, MAX_PROPOSAL_CARDS).map((c) => ({
            id: randomUUID(),
            question: String(c.question ?? '').trim().slice(0, MAX_CARD_TEXT),
            answer: String(c.answer ?? '').trim().slice(0, MAX_CARD_TEXT)
          })).filter((c) => c.question && c.answer)

          if (!drafts.length) return errResult('All proposed flashcards had empty question or answer.')

          let decisions: Record<string, 'save' | 'dismiss'> = {}
          let cancelled = false

          if (typeof ctx?.ui?.piframe?.requestChatBlock === 'function') {
            const response = await ctx.ui.piframe.requestChatBlock<{
              decisions?: Record<string, 'save' | 'dismiss'>
            }>({
              requestType: PROPOSE_FLASHCARDS_REQUEST_TYPE,
              toolCallId,
              payload: {
                target: { kind: targetKind, id: targetId },
                targetTitle,
                cards: drafts
              },
              signal
            })
            if (response?.cancelled) {
              cancelled = true
            } else {
              decisions = response?.value?.decisions ?? {}
            }
          } else if (typeof ctx?.ui?.confirm === 'function') {
            const preview = drafts
              .map((c, i) => `${i + 1}. Q: ${c.question}\n   A: ${c.answer}`)
              .join('\n')
            const approved = await ctx.ui.confirm(
              `Save ${drafts.length} flashcard(s) to "${targetTitle}"?`,
              preview,
              { signal }
            )
            for (const c of drafts) decisions[c.id] = approved ? 'save' : 'dismiss'
          } else {
            return okJson({
              savedCount: 0,
              dismissedCount: drafts.length,
              cancelled: true,
              message: 'Interactive confirmation is unavailable in non-interactive mode.'
            })
          }

          const savedCards: Array<{ id: string; question: string; answer: string }> = []
          const dismissedCards: Array<{ id: string; question: string; answer: string }> = []

          if (!cancelled) {
            for (const card of drafts) {
              if (decisions[card.id] === 'save') savedCards.push(card)
              else dismissedCards.push(card)
            }
          } else {
            dismissedCards.push(...drafts)
          }

          if (savedCards.length > 0) {
            const store = readJson<{
              version?: number
              states?: Record<string, unknown>
              personal?: Array<Record<string, unknown>>
            }>(flashcardsFile) ?? { version: 1, states: {}, personal: [] }
            const personal = Array.isArray(store.personal) ? store.personal : []
            const now = new Date().toISOString()
            for (const card of savedCards) {
              personal.push({
                id: card.id,
                target: { kind: targetKind, id: targetId },
                question: card.question,
                answer: card.answer,
                createdAt: now,
                source: 'pi-chat',
                version: 0
              })
            }
            atomicWriteJson(flashcardsFile, {
              version: 1,
              states: store.states ?? {},
              personal
            })
            getLiveHook(projectPath)?.notifyReviewChanged?.({ kind: targetKind, id: targetId })
            for (const card of savedCards) {
              logOpenCourseActivity(projectPath, {
                actor: 'agent',
                action: 'flashcard_created',
                entityType: 'flashcard',
                entityId: card.id,
                entityTitle: snippetForSummary(card.question),
                summary: `Saved proposed flashcard on "${targetTitle}": "${snippetForSummary(card.question)}"`,
                details: { targetKind, targetId }
              })
            }
          }

          logOpenCourseActivity(projectPath, {
            actor: 'agent',
            action: 'flashcards_proposed',
            entityType: targetKind,
            entityId: targetId,
            entityTitle: targetTitle,
            summary: cancelled
              ? `Proposed ${drafts.length} flashcard(s) on "${targetTitle}" (cancelled)`
              : `Proposed ${drafts.length} flashcard(s) on "${targetTitle}" (${savedCards.length} saved, ${dismissedCards.length} dismissed)`,
            details: {
              proposedCount: drafts.length,
              savedCount: savedCards.length,
              dismissedCount: dismissedCards.length,
              cancelled
            }
          })

          const details = {
            target: { kind: targetKind, id: targetId },
            targetTitle,
            cards: drafts.map((c) => ({
              ...c,
              decision: savedCards.some((s) => s.id === c.id) ? 'saved' : 'dismissed'
            })),
            savedCount: savedCards.length,
            dismissedCount: dismissedCards.length,
            cancelled
          }
          const summary = cancelled
            ? `Flashcard proposal cancelled (0 of ${drafts.length} saved).`
            : `Saved ${savedCards.length} of ${drafts.length} proposed flashcards to "${targetTitle}".`

          return {
            content: [{ type: 'text', text: summary }],
            details
          }
        } catch (err) {
          return errResult((err as Error).message)
        }
      }
    },

    ...createActivityLogTools({
      toolPrefix: 'opencourse',
      extensionLabel: 'OpenCourse',
      relRoot: OPENCOURSE_REL_ROOT,
      actions: OPENCOURSE_LOG_ACTIONS,
      entityTypes: OPENCOURSE_LOG_ENTITY_TYPES,
      seedEntityTypes: OPENCOURSE_LOG_ENTITY_TYPES,
      searchDescription:
        'Search and filter the OpenCourse activity log (activity.jsonl) across user and agent actions (course/document imports, lesson/exercise/project progress, quiz submissions, notebook runs, FSRS flashcard reviews, personal flashcard proposals, and Python environment changes). Supports actor, action(s), entityType, entityId, text query, date range, order, pagination, and compact output.',
      resolveProjectPath
    }),

    createWorkspaceNavigationTool<
      Record<string, unknown>,
      'navigate',
      OpenCourseNavigatePayload
    >({
      name: 'opencourse_navigate',
      label: 'Navigate OpenCourse',
      description:
        'Switch to the OpenCourse workspace in piframe and navigate to a specific view: courses library, course overview, lesson, Python notebook, project, documents library, PDF document overview, PDF reader (with optional 1-based page jump), or start an FSRS flashcard review session.',
      promptSnippet:
        'Navigate OpenCourse to a library, course, lesson, notebook, project, PDF document/page, or flashcard review',
      promptGuidelines: [
        'Use opencourse_navigate to open courses, lessons, notebooks, projects, PDF documents (including jumping to a specific page), or launch flashcard reviews in piframe.',
        'For lessons, module_id can be omitted when lesson_id is unique across the course.',
        'For review, provide target_kind ("course" or "document") along with the matching course_id or document_id.'
      ],
      parameters: {
        type: 'object',
        properties: {
          view: {
            type: 'string',
            enum: [
              'library',
              'course',
              'lesson',
              'notebook',
              'project',
              'documents',
              'document_overview',
              'document',
              'review'
            ],
            description: 'Target OpenCourse view to open.'
          },
          course_id: {
            type: 'string',
            description:
              'Course ID. Required for course, lesson, notebook, project, and review (when target_kind is "course").'
          },
          module_id: {
            type: 'string',
            description:
              'Module ID. Required for project; optional for lesson (auto-resolved from lesson_id when unique).'
          },
          lesson_id: {
            type: 'string',
            description: 'Lesson ID. Required for lesson.'
          },
          document_id: {
            type: 'string',
            description:
              'PDF document ID. Required for document_overview, document, and review (when target_kind is "document").'
          },
          page: {
            type: 'integer',
            minimum: 1,
            description: '1-based PDF page number to jump to when view is "document".'
          },
          target_kind: {
            type: 'string',
            enum: ['course', 'document'],
            description: 'Flashcard review target kind. Required for review.'
          },
          review_count: {
            type: 'integer',
            enum: [10, 15, 20],
            description: 'Number of flashcards to review (10, 15, or 20; defaults to 10).'
          }
        },
        required: ['view'],
        additionalProperties: false
      },
      extensionId: 'piframe-opencourse',
      workspaceId: 'opencourse',
      extensionLabel: 'OpenCourse',
      prepare(params, ctx) {
        const projectPath = resolveProjectPath(ctx)
        if (!projectPath) return { error: 'No active project found.' }

        const rec = params && typeof params === 'object' ? params : {}
        const rawView = rec.view
        if (typeof rawView !== 'string' || !VALID_NAVIGATE_VIEWS.has(rawView as OpenCourseNavigateView)) {
          return {
            error:
              'Invalid view. Expected one of: library, course, lesson, notebook, project, documents, document_overview, document, review.'
          }
        }
        const view = rawView as OpenCourseNavigateView

        let page: number | undefined
        if (rec.page !== undefined) {
          if (typeof rec.page !== 'number' || !Number.isInteger(rec.page) || rec.page < 1) {
            return { error: 'page must be a positive integer.' }
          }
          page = rec.page
        }

        let reviewCount: ReviewCount | undefined
        if (rec.review_count !== undefined) {
          if (
            typeof rec.review_count !== 'number' ||
            !VALID_REVIEW_COUNTS.has(rec.review_count as ReviewCount)
          ) {
            return { error: 'review_count must be 10, 15, or 20.' }
          }
          reviewCount = rec.review_count as ReviewCount
        }

        if (view === 'library') {
          return {
            action: 'navigate',
            payload: { view: 'library' },
            summary: 'Opened OpenCourse courses library.'
          }
        }

        if (view === 'documents') {
          return {
            action: 'navigate',
            payload: { view: 'documents' },
            summary: 'Opened OpenCourse documents library.'
          }
        }

        if (view === 'course' || view === 'notebook' || view === 'lesson' || view === 'project') {
          const rawCourseId = readOptionalTrimmedString(rec.course_id)
          if (!rawCourseId) {
            return { error: `course_id is required for view "${view}".` }
          }
          const courseId = assertSafeId(rawCourseId, 'course_id')
          const doc = loadCourseDoc(projectPath, courseId)
          if (!doc?.manifest) {
            return { error: `Course "${courseId}" not found.` }
          }

          if (view === 'course') {
            return {
              action: 'navigate',
              payload: { view: 'course', course_id: courseId },
              summary: `Opened course "${doc.manifest.title}" in OpenCourse.`
            }
          }

          if (view === 'notebook') {
            return {
              action: 'navigate',
              payload: { view: 'notebook', course_id: courseId },
              summary: `Opened Python notebook for "${doc.manifest.title}" in OpenCourse.`
            }
          }

          const sections = buildCourseSections(doc, {})

          if (view === 'project') {
            const moduleId = readOptionalTrimmedString(rec.module_id)
            if (!moduleId) {
              return { error: 'module_id is required for view "project".' }
            }
            const project = sections.find(
              (s) => s.kind === 'project' && s.module_id === moduleId
            )
            if (!project) {
              return { error: `Project module "${moduleId}" not found in course "${courseId}".` }
            }
            return {
              action: 'navigate',
              payload: { view: 'project', course_id: courseId, module_id: moduleId },
              summary: `Opened project "${project.title}" in "${doc.manifest.title}".`
            }
          }

          // view === 'lesson'
          const lessonId = readOptionalTrimmedString(rec.lesson_id)
          if (!lessonId) {
            return { error: 'lesson_id is required for view "lesson".' }
          }
          const explicitModuleId = readOptionalTrimmedString(rec.module_id)
          if (explicitModuleId !== undefined) {
            if (!explicitModuleId) {
              return { error: 'Invalid module_id.' }
            }
            const match = sections.find(
              (s) =>
                s.kind === 'lesson' &&
                s.module_id === explicitModuleId &&
                s.lesson_id === lessonId
            )
            if (!match) {
              return {
                error: `Lesson "${lessonId}" in module "${explicitModuleId}" not found in course "${courseId}".`
              }
            }
            return {
              action: 'navigate',
              payload: {
                view: 'lesson',
                course_id: courseId,
                module_id: explicitModuleId,
                lesson_id: lessonId
              },
              summary: `Opened lesson "${match.title}" in "${doc.manifest.title}".`
            }
          }

          const matches = sections.filter(
            (s) => s.kind === 'lesson' && s.lesson_id === lessonId
          )
          if (matches.length === 0) {
            return { error: `Lesson "${lessonId}" not found in course "${courseId}".` }
          }
          if (matches.length > 1) {
            return {
              error: `Lesson "${lessonId}" exists in multiple modules (${matches.map((m) => m.module_id).join(', ')}); specify module_id.`
            }
          }
          const resolved = matches[0]!
          return {
            action: 'navigate',
            payload: {
              view: 'lesson',
              course_id: courseId,
              module_id: resolved.module_id,
              lesson_id: lessonId
            },
            summary: `Opened lesson "${resolved.title}" in "${doc.manifest.title}".`
          }
        }

        if (view === 'document_overview' || view === 'document') {
          const rawDocId = readOptionalTrimmedString(rec.document_id)
          if (!rawDocId) {
            return { error: `document_id is required for view "${view}".` }
          }
          const documentId = assertSafeId(rawDocId, 'document_id')
          const meta = readJson<RawDocMeta>(
            path.join(ocRoot(projectPath), 'documents', documentId, 'meta.json')
          )
          if (!meta) {
            return { error: `Document "${documentId}" not found.` }
          }

          if (view === 'document_overview') {
            return {
              action: 'navigate',
              payload: { view: 'document_overview', document_id: documentId },
              summary: `Opened document overview for "${meta.title}" in OpenCourse.`
            }
          }

          const payload: OpenCourseNavigatePayload = {
            view: 'document',
            document_id: documentId,
            ...(page !== undefined ? { page } : {})
          }
          return {
            action: 'navigate',
            payload,
            summary:
              page !== undefined
                ? `Opened document "${meta.title}" at page ${page} in OpenCourse.`
                : `Opened document "${meta.title}" in OpenCourse.`
          }
        }

        // view === 'review'
        const targetKind = rec.target_kind
        if (targetKind !== 'course' && targetKind !== 'document') {
          return { error: 'target_kind ("course" or "document") is required for view "review".' }
        }
        const count: ReviewCount = reviewCount ?? 10

        if (targetKind === 'course') {
          const rawCourseId = readOptionalTrimmedString(rec.course_id)
          if (!rawCourseId) {
            return { error: 'course_id is required for view "review" when target_kind is "course".' }
          }
          const courseId = assertSafeId(rawCourseId, 'course_id')
          const doc = loadCourseDoc(projectPath, courseId)
          if (!doc?.manifest) {
            return { error: `Course "${courseId}" not found.` }
          }
          return {
            action: 'navigate',
            payload: {
              view: 'review',
              target_kind: 'course',
              course_id: courseId,
              review_count: count
            },
            summary: `Started flashcard review for course "${doc.manifest.title}".`
          }
        }

        const rawDocId = readOptionalTrimmedString(rec.document_id)
        if (!rawDocId) {
          return {
            error: 'document_id is required for view "review" when target_kind is "document".'
          }
        }
        const documentId = assertSafeId(rawDocId, 'document_id')
        const meta = readJson<RawDocMeta>(
          path.join(ocRoot(projectPath), 'documents', documentId, 'meta.json')
        )
        if (!meta) {
          return { error: `Document "${documentId}" not found.` }
        }
        return {
          action: 'navigate',
          payload: {
            view: 'review',
            target_kind: 'document',
            document_id: documentId,
            review_count: count
          },
          summary: `Started flashcard review for document "${meta.title}".`
        }
      },
      formatSuccess(result, prepared) {
        const state = result.state as { cardCount?: number } | undefined
        if (prepared.payload?.view === 'review' && typeof state?.cardCount === 'number') {
          return `${prepared.summary ?? 'Started flashcard review.'} (${state.cardCount} cards)`
        }
        return prepared.summary ?? result.message ?? 'Navigated OpenCourse.'
      }
    })
  ]
}

export default function piframeOpenCourseExtension(pi: PiExtensionAPI): void {
  if (typeof pi?.registerTool === 'function') {
    for (const tool of createOpenCourseTools()) {
      pi.registerTool(tool)
    }
  }
  if (typeof pi?.registerCommand === 'function') {
    pi.registerCommand('opencourse', {
      description: 'Show OpenCourse library status in this project',
      handler: (_args, ctx) => {
        const projectPath = resolveProjectPath(ctx)
        if (!projectPath) return
        const courses = listAllCourses(projectPath)
        const docs = listAllDocuments(projectPath)
        ctx.ui?.notify?.(
          `OpenCourse: ${courses.length} course(s), ${docs.length} document(s) in ${OPENCOURSE_REL_ROOT}`,
          'info'
        )
      }
    })
  }
}
