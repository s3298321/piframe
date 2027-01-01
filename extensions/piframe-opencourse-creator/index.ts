/**
 * Standard Pi extension entry for `piframe-opencourse-creator`.
 *
 * Zero runtime npm dependencies so it works identically in:
 * - `piframe` desktop app (bridges directly into live `CreatorService` edit sessions
 *   with real-time preview motion and instant OpenCourse library synchronization)
 * - vanilla `pi` TUI (direct file-backed fallback operating on `<cwd>/.pi/piframe-extension-data/piframe-opencourse/courses/`;
 *   no active view, since that only exists while the piframe Course Creator UI is running)
 */
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createActivityLogTools } from '@piframe/activity-log'
import { createWorkspaceNavigationTool } from '@piframe/navigation'
import {
  CREATOR_ACTIVITY_REL_ROOT,
  CREATOR_LOG_ACTIONS,
  CREATOR_LOG_ENTITY_TYPES,
  logCreatorActivity,
  snippetForSummary
} from './src/shared/activity-log'
import type {
  ActiveCreatorView,
  CourseCreatorNavigatePayload,
  CourseCreatorNavigateView
} from './src/shared/types'

const OPENCOURSE_REL_ROOT = '.pi/piframe-extension-data/piframe-opencourse'
const PAGE_CHARS = 24_000
const CURRENT_SCHEMA_VERSION = '1.9'
const DEFAULT_COURSE_VERSION = '0.1.0'
const VERSION_RE = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/

interface PiToolTextContent {
  type: 'text'
  text: string
}

interface PiToolResult<TDetails = unknown> {
  content: PiToolTextContent[]
  details: TDetails
  isError?: boolean
}

interface PiToolExecutionContext {
  cwd?: string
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
}

interface CreatorHostBridge {
  projectPath?: string
  getActiveView?: () => ActiveCreatorView
  runAuthoringTool?: (
    toolName: string,
    rawArgs: unknown,
    signal?: AbortSignal
  ) => Promise<{ ok: true; result: unknown } | { ok: false; error: string }>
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

function getLiveBridge(projectPath: string): CreatorHostBridge | null {
  const bridge = (globalThis as { __PIFRAME_OPENCOURSE_CREATOR__?: CreatorHostBridge })
    .__PIFRAME_OPENCOURSE_CREATOR__
  if (!bridge?.projectPath || typeof bridge.runAuthoringTool !== 'function') return null
  return safeRealpath(bridge.projectPath) === safeRealpath(projectPath) ? bridge : null
}

function extensionSpecDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const direct = path.join(here, 'resources', 'spec')
  if (existsSync(direct)) return direct
  return path.resolve(here, '..', '..', 'resources', 'spec')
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

// =============================================================================
// Standalone Disk Fallback (Vanilla `pi` TUI without Electron main backend)
// =============================================================================

interface RawDoc {
  version: 1
  courseId: string
  revision: number
  manifest: Record<string, any>
  importedAt: string
  updatedAt?: string
  source?: string
  attachments?: Array<{ id: string; entry: string; files: string[]; managed: boolean; attribution?: Record<string, unknown> }>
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

const VALID_NAVIGATE_VIEWS = new Set<CourseCreatorNavigateView>(['library', 'overview', 'editor'])

const NON_SELECTABLE_KINDS = new Set([
  'option',
  'requirement',
  'deliverable',
  'support-file',
  'starter-file',
  'project-definition'
])

function hasSelectableRef(manifest: Record<string, any>, ref: string): boolean {
  for (const mod of manifest.modules ?? []) {
    if (mod?.nodeId === ref) return true
    if (mod?.type === 'project') continue
    for (const lesson of mod?.lessons ?? []) {
      if (lesson?.nodeId === ref) return true
      for (const block of lesson?.blocks ?? []) {
        if (block?.nodeId === ref) return true
      }
      for (const card of lesson?.flashcards ?? []) {
        if (card?.nodeId === ref) return true
      }
    }
  }
  return false
}

async function resolveActiveCourseId(bridge: CreatorHostBridge | null): Promise<string | null> {
  if (!bridge) return null
  if (typeof bridge.getActiveView === 'function') {
    const view = bridge.getActiveView()
    if (view && (view.kind === 'editor' || view.kind === 'overview') && view.courseId) {
      return view.courseId
    }
    return null
  }
  if (typeof bridge.runAuthoringTool === 'function') {
    const res = await bridge.runAuthoringTool('course_creator_get_active_context', {})
    if (res.ok && res.result && typeof res.result === 'object') {
      const view = (res.result as { activeView?: ActiveCreatorView | null }).activeView
      if (view && (view.kind === 'editor' || view.kind === 'overview') && view.courseId) {
        return view.courseId
      }
    }
  }
  return null
}

async function courseExistsInCreator(
  projectPath: string,
  bridge: CreatorHostBridge | null,
  courseId: string
): Promise<{ exists: boolean; unsavedNew?: boolean }> {
  if (typeof bridge?.runAuthoringTool === 'function') {
    const res = await bridge.runAuthoringTool('course_creator_list_courses', {})
    if (res.ok && res.result && typeof res.result === 'object') {
      const courses = (
        res.result as { courses?: Array<{ course_id?: string; unsaved_new?: boolean }> }
      ).courses
      if (Array.isArray(courses)) {
        const match = courses.find((c) => c?.course_id === courseId)
        if (!match) return { exists: false }
        return { exists: true, unsavedNew: match.unsaved_new === true }
      }
    }
    return { exists: false }
  }
  const doc = readJson<RawDoc>(
    path.join(projectPath, OPENCOURSE_REL_ROOT, 'courses', courseId, 'document.json')
  )
  return { exists: Boolean(doc?.manifest && doc.source === 'created') }
}

async function courseElementExistsInCreator(
  projectPath: string,
  bridge: CreatorHostBridge | null,
  courseId: string,
  ref: string
): Promise<boolean> {
  if (typeof bridge?.runAuthoringTool === 'function') {
    let cursor: number | null = 0
    while (cursor !== null) {
      const res = await bridge.runAuthoringTool('course_creator_list_elements', {
        course_id: courseId,
        cursor
      })
      if (!res.ok) return false
      const payload = res.result as {
        elements?: Array<{ ref?: string; kind?: string }>
        nextCursor?: number | null
      }
      const elements = Array.isArray(payload?.elements) ? payload.elements : []
      const match = elements.find((el) => el?.ref === ref)
      if (match) {
        return !match.kind || !NON_SELECTABLE_KINDS.has(match.kind)
      }
      cursor =
        typeof payload?.nextCursor === 'number' && payload.nextCursor > cursor
          ? payload.nextCursor
          : null
    }
    return false
  }
  const doc = readJson<RawDoc>(
    path.join(projectPath, OPENCOURSE_REL_ROOT, 'courses', courseId, 'document.json')
  )
  if (!doc?.manifest || doc.source !== 'created') return false
  return hasSelectableRef(doc.manifest, ref)
}

function visitRawNodes(
  manifest: Record<string, any>,
  visit: (node: Record<string, any>, parent: string | null, kind: string) => void
): void {
  const walk = (node: Record<string, any>, parent: string | null, kind: string): void => {
    visit(node, parent, kind)
    const id = String(node.nodeId ?? '')
    for (const [key, childKind] of [
      ['modules', 'module'],
      ['lessons', 'lesson'],
      ['blocks', 'block'],
      ['flashcards', 'flashcard'],
      ['options', 'option'],
      ['requirements', 'requirement'],
      ['deliverables', 'deliverable'],
      ['extra_files', 'support-file'],
      ['starter_files', 'starter-file']
    ]) {
      if (Array.isArray(node[key])) {
        for (const child of node[key]) walk(child, id || parent, childKind)
      }
    }
    if (node.project && typeof node.project === 'object') {
      walk(node.project, id, 'project-definition')
    }
  }
  for (const mod of manifest.modules ?? []) walk(mod, null, 'module')
}

function toAuthored(manifest: Record<string, any>): Record<string, any> {
  const copy = structuredClone(manifest)
  visitRawNodes(copy, (node) => {
    node.ref = node.nodeId
    delete node.nodeId
  })
  return copy
}

function fromAuthored(value: Record<string, any>): Record<string, any> {
  const copy = structuredClone(value)
  visitRawNodes(copy, (node) => {
    node.nodeId = typeof node.ref === 'string' && node.ref ? node.ref : randomUUID()
    delete node.ref
  })
  copy.schema_version = CURRENT_SCHEMA_VERSION
  copy.version = copy.version ?? DEFAULT_COURSE_VERSION
  return copy
}

function findRawRef(value: unknown, ref: string): Record<string, any> | undefined {
  if (!value || typeof value !== 'object') return undefined
  const obj = value as Record<string, any>
  if (obj.ref === ref || obj.nodeId === ref) return obj
  for (const child of Object.values(obj)) {
    if (Array.isArray(child)) {
      for (const item of child) {
        const hit = findRawRef(item, ref)
        if (hit) return hit
      }
    } else if (child && typeof child === 'object') {
      const hit = findRawRef(child, ref)
      if (hit) return hit
    }
  }
  return undefined
}

function pageStr(text: string, offset: unknown) {
  const start = typeof offset === 'number' && Number.isInteger(offset) && offset >= 0 ? offset : 0
  return {
    text: text.slice(start, start + PAGE_CHARS),
    offset: start,
    nextOffset: start + PAGE_CHARS < text.length ? start + PAGE_CHARS : null,
    total: text.length
  }
}

async function runStandaloneTool(
  projectPath: string,
  toolName: string,
  args: Record<string, any>
): Promise<PiToolResult> {
  try {
    const coursesDir = path.join(projectPath, OPENCOURSE_REL_ROOT, 'courses')
    if (toolName === 'course_creator_get_format') {
      const fileName = args.section === 'schema' ? 'course-schema.json' : 'course-format.md'
      const text = readFileSync(path.join(extensionSpecDir(), fileName), 'utf8')
      if (args.section === 'schema') {
        const schema = JSON.parse(text) as Record<string, unknown>
        if (args.topic === undefined && args.offset === undefined) {
          return okJson({ sections: Object.keys(schema) })
        }
        if (typeof args.topic === 'string') {
          if (!Object.hasOwn(schema, args.topic)) return errResult('Unknown schema key.')
          return okJson(pageStr(JSON.stringify(schema[args.topic]), args.offset))
        }
        return okJson(pageStr(text, args.offset))
      }
      const headings = [...text.matchAll(/^#{1,6} (.+)$/gm)]
      if (args.topic === undefined && args.offset === undefined) {
        return okJson({ sections: headings.map((h) => h[1]) })
      }
      if (typeof args.topic === 'string') {
        const matches = headings.filter((h) =>
          h[1]!.toLowerCase().includes(args.topic.toLowerCase())
        )
        if (matches.length !== 1) return errResult('Choose a unique heading from format sections.')
        const heading = matches[0]!
        const at = headings.indexOf(heading)
        const level = heading[0].indexOf(' ')
        const end =
          headings.slice(at + 1).find((h) => h[0].indexOf(' ') <= level)?.index ?? text.length
        return okJson(pageStr(text.slice(heading.index, end), args.offset))
      }
      return okJson(pageStr(text, args.offset))
    }

    const listCreated = () => {
      if (!existsSync(coursesDir)) return []
      const out: Array<Record<string, unknown>> = []
      for (const entry of readdirSync(coursesDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        const doc = readJson<RawDoc>(path.join(coursesDir, entry.name, 'document.json'))
        if (!doc?.manifest || doc.source !== 'created') continue
        out.push({
          course_id: doc.courseId || entry.name,
          title: doc.manifest.title,
          slug: doc.manifest.slug,
          version: doc.manifest.version,
          lessons: (doc.manifest.modules ?? []).reduce(
            (n: number, m: any) => n + (m.type === 'project' ? 0 : (m.lessons?.length ?? 0)),
            0
          ),
          projects: (doc.manifest.modules ?? []).filter((m: any) => m.type === 'project').length
        })
      }
      return out
    }

    if (toolName === 'course_creator_list_courses') {
      return okJson({ courses: listCreated() })
    }

    if (toolName === 'course_creator_get_active_context') {
      // No live piframe Course Creator for this project: there is no active screen or selection.
      return okJson({ activeView: null, courses: listCreated() })
    }

    if (toolName === 'course_creator_create_course') {
      const courseId = randomUUID()
      const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : 'Untitled course'
      const slug =
        typeof args.slug === 'string' && args.slug.trim()
          ? args.slug.trim()
          : title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'untitled-course'
      const version =
        typeof args.version === 'string' && VERSION_RE.test(args.version.trim())
          ? args.version.trim()
          : DEFAULT_COURSE_VERSION
      const now = new Date().toISOString()
      const manifest: Record<string, any> = {
        schema_version: CURRENT_SCHEMA_VERSION,
        slug,
        title,
        version,
        ...(typeof args.description === 'string' ? { description: args.description } : {}),
        ...(typeof args.author === 'string' ? { author: args.author } : {}),
        ...(typeof args.subject === 'string' ? { subject: args.subject } : {}),
        ...(args.difficulty ? { difficulty: args.difficulty } : {}),
        ...(args.notebook ? { notebook: args.notebook } : {}),
        modules: []
      }
      const dir = path.join(coursesDir, courseId)
      mkdirSync(path.join(dir, 'package'), { recursive: true })
      const doc: RawDoc = {
        version: 1,
        courseId,
        revision: 1,
        manifest,
        importedAt: now,
        updatedAt: now,
        source: 'created',
        attachments: []
      }
      atomicWriteJson(path.join(dir, 'document.json'), doc)
      atomicWriteJson(path.join(dir, 'progress.json'), {
        courseId,
        projects: {},
        completedLessons: [],
        quizAttempts: {},
        exercises: {}
      })
      logCreatorActivity(projectPath, {
        actor: 'agent',
        action: 'course_created',
        entityType: 'course',
        entityId: courseId,
        entityTitle: title,
        summary: `Created course "${title}"`,
        details: { slug, version }
      })
      return okJson({ course_id: courseId, draftVersion: 0, course: toAuthored(manifest) })
    }

    const courseId = assertSafeId(args.course_id, 'course_id')
    const docPath = path.join(coursesDir, courseId, 'document.json')
    const doc = readJson<RawDoc>(docPath)
    if (!doc?.manifest || doc.source !== 'created') {
      return errResult(`Created course not found: ${courseId}`)
    }

    const saveDoc = (manifest: Record<string, any>): void => {
      doc.manifest = manifest
      doc.revision = (doc.revision ?? 0) + 1
      doc.updatedAt = new Date().toISOString()
      atomicWriteJson(docPath, doc)
    }

    switch (toolName) {
      case 'course_creator_list_elements': {
        const nodes: Array<{ ref: string; parent: string | null; kind: string; label: string }> = []
        visitRawNodes(doc.manifest, (n, parent, kind) =>
          nodes.push({
            ref: String(n.nodeId),
            parent,
            kind: kind === 'module' ? (n.type === 'project' ? 'project' : 'module') : String(n.type ?? kind),
            label: String(n.title ?? n.slug ?? n.question ?? kind).slice(0, 160)
          })
        )
        const filtered = nodes.filter(
          (n) => args.parent_ref === undefined || n.parent === args.parent_ref
        )
        const cursor = typeof args.cursor === 'number' && args.cursor >= 0 ? args.cursor : 0
        const elements = filtered.slice(cursor, cursor + 20)
        return okJson({
          course_id: courseId,
          draftVersion: doc.revision,
          elements,
          nextCursor: cursor + elements.length < filtered.length ? cursor + elements.length : null
        })
      }
      case 'course_creator_read_course': {
        const authored = toAuthored(doc.manifest)
        const val = typeof args.ref === 'string' ? findRawRef(authored, args.ref) : authored
        if (!val) return errResult('That ref no longer exists.')
        return okJson({ course_id: courseId, draftVersion: doc.revision, course: val })
      }
      case 'course_creator_set_course': {
        const nextManifest = fromAuthored(args.course)
        saveDoc(nextManifest)
        logCreatorActivity(projectPath, {
          actor: 'agent',
          action: 'course_replaced',
          entityType: 'course',
          entityId: courseId,
          entityTitle: String(nextManifest.title ?? courseId),
          summary: `Replaced draft of "${String(nextManifest.title ?? courseId)}"`,
          details: { courseId, draftVersion: doc.revision }
        })
        return okJson({ course_id: courseId, operation: toolName, draftVersion: doc.revision })
      }
      case 'course_creator_update_element': {
        const authored = toAuthored(doc.manifest)
        const target = typeof args.ref === 'string' ? findRawRef(authored, args.ref) : authored
        if (!target) return errResult('That ref no longer exists.')
        Object.assign(target, args.fields ?? {})
        saveDoc(fromAuthored(authored))
        const updatedTitle = snippetForSummary(
          String(target.title ?? target.slug ?? args.ref ?? doc.manifest.title ?? courseId)
        )
        logCreatorActivity(projectPath, {
          actor: 'agent',
          action: 'element_updated',
          entityType: typeof args.ref === 'string' ? 'element' : 'course',
          entityId: typeof args.ref === 'string' ? args.ref : courseId,
          entityTitle: updatedTitle,
          summary: `Updated "${updatedTitle}" (${Object.keys(args.fields ?? {}).join(', ')})`,
          details: { courseId, updatedFields: Object.keys(args.fields ?? {}), draftVersion: doc.revision }
        })
        return okJson({ course_id: courseId, operation: toolName, draftVersion: doc.revision })
      }
      case 'course_creator_add_element': {
        const authored = toAuthored(doc.manifest)
        let siblings: unknown[] = authored.modules
        if (typeof args.parent_ref === 'string') {
          const parent = findRawRef(authored, args.parent_ref)
          if (!parent) return errResult('That parent ref no longer exists.')
          siblings =
            args.collection === 'flashcards'
              ? (parent.flashcards ??= [])
              : Array.isArray(parent.lessons)
                ? parent.lessons
                : (parent.blocks ??= [])
        }
        const idx =
          typeof args.index === 'number' && args.index >= 0 && args.index <= siblings.length
            ? args.index
            : siblings.length
        siblings.splice(idx, 0, args.element)
        saveDoc(fromAuthored(authored))
        const addedTitle = snippetForSummary(
          String(
            args.element?.title ??
              args.element?.question ??
              args.element?.slug ??
              args.element?.type ??
              'element'
          )
        )
        logCreatorActivity(projectPath, {
          actor: 'agent',
          action: 'element_added',
          entityType: args.collection === 'flashcards' ? 'flashcard' : 'element',
          entityId: courseId,
          entityTitle: addedTitle,
          summary: `Added "${addedTitle}" to "${String(doc.manifest.title ?? courseId)}"`,
          details: {
            courseId,
            ...(typeof args.parent_ref === 'string' ? { parentRef: args.parent_ref } : {}),
            ...(typeof args.collection === 'string' ? { collection: args.collection } : {}),
            draftVersion: doc.revision
          }
        })
        return okJson({ course_id: courseId, operation: toolName, draftVersion: doc.revision })
      }
      case 'course_creator_delete_element': {
        const targetRef = String(args.ref ?? '')
        const authored = toAuthored(doc.manifest)
        const existingTarget = findRawRef(authored, targetRef)
        const removeFrom = (arr: any[]): boolean => {
          const i = arr.findIndex((x) => x?.ref === targetRef)
          if (i >= 0) {
            arr.splice(i, 1)
            return true
          }
          return false
        }
        let removed = removeFrom(authored.modules ?? [])
        for (const mod of authored.modules ?? []) {
          if (removed || mod.type === 'project') continue
          removed = removeFrom(mod.lessons ?? [])
          for (const lesson of mod.lessons ?? []) {
            if (removed) continue
            removed = removeFrom(lesson.blocks ?? []) || removeFrom(lesson.flashcards ?? [])
          }
        }
        if (!removed) return errResult('That element no longer exists.')
        saveDoc(fromAuthored(authored))
        const deletedTitle = snippetForSummary(
          String(existingTarget?.title ?? existingTarget?.question ?? existingTarget?.slug ?? targetRef)
        )
        logCreatorActivity(projectPath, {
          actor: 'agent',
          action: 'element_deleted',
          entityType: 'element',
          entityId: targetRef,
          entityTitle: deletedTitle,
          summary: `Deleted "${deletedTitle}" from "${String(doc.manifest.title ?? courseId)}"`,
          details: { courseId, draftVersion: doc.revision }
        })
        return okJson({ course_id: courseId, operation: toolName, draftVersion: doc.revision })
      }
      case 'course_creator_validate_course': {
        const errors: string[] = []
        if (!doc.manifest.title) errors.push('/title: required')
        if (!doc.manifest.slug) errors.push('/slug: required')
        if (!VERSION_RE.test(String(doc.manifest.version ?? ''))) {
          errors.push('/version: use MAJOR.MINOR.PATCH, such as 0.1.0')
        }
        return okJson({ course_id: courseId, errors, deleted: [], affectedProgressItems: 0, workspaces: 0 })
      }
      case 'course_creator_save_course': {
        logCreatorActivity(projectPath, {
          actor: 'agent',
          action: 'course_saved',
          entityType: 'course',
          entityId: courseId,
          entityTitle: String(doc.manifest.title ?? courseId),
          summary: `Saved course "${String(doc.manifest.title ?? courseId)}" (rev ${doc.revision}${doc.manifest.version ? `, v${doc.manifest.version}` : ''})`,
          details: { revision: doc.revision, version: doc.manifest.version }
        })
        return okJson({
          course_id: courseId,
          saved: true,
          revision: doc.revision,
          version: doc.manifest.version,
          title: doc.manifest.title
        })
      }
      case 'course_creator_list_assets': {
        return okJson({ course_id: courseId, attachments: doc.attachments ?? [], nextOffset: null })
      }
      case 'course_creator_read_asset': {
        const rel = String(args.path ?? '')
        const abs = path.resolve(coursesDir, courseId, 'package', rel)
        if (!existsSync(abs) || !statSync(abs).isFile()) return errResult('Asset not found.')
        return okJson(pageStr(readFileSync(abs, 'utf8'), args.offset))
      }
      default:
        return errResult(
          `${toolName} requires the piframe desktop Course Creator backend to run.`
        )
    }
  } catch (err) {
    return errResult((err as Error).message)
  }
}

async function dispatchTool(
  toolName: string,
  params: Record<string, unknown>,
  signal: AbortSignal | undefined,
  ctx: PiToolExecutionContext
): Promise<PiToolResult> {
  const projectPath = resolveProjectPath(ctx)
  if (!projectPath) return errResult('No active project found.')
  const bridge = getLiveBridge(projectPath)
  if (bridge?.runAuthoringTool) {
    const res = await bridge.runAuthoringTool(toolName, params, signal)
    return res.ok ? okJson(res.result) : errResult(res.error)
  }
  return runStandaloneTool(projectPath, toolName, params)
}

const courseIdProp = {
  type: 'string',
  description:
    'Course ID. Omit to target the course currently open in Course Creator, or supply an ID from course_creator_list_courses / course_creator_create_course.'
}
const refProp = {
  type: 'string',
  description: 'An opaque ref returned by course_creator_read_course or course_creator_list_elements. Never invent one.'
}
const objectProp = { type: 'object', additionalProperties: true }

export function createCourseCreatorTools(): PiToolDefinition<any, any>[] {
  return [
    {
      name: 'course_creator_get_active_context',
      label: 'Course Creator Active Context',
      description:
        'Inspect the active screen, open course, selected element ref, draft version, and outline in Course Creator.',
      promptSnippet:
        'Check which OpenCourse course and element the author currently has open in Course Creator',
      promptGuidelines: [
        'Call course_creator_get_active_context whenever the user asks to create or edit a course, lesson, module, block, quiz, exercise, project, or flashcard.',
        'For high-quality pedagogical design, schema v1.9 rules, and authoring workflows, read the opencourse-authoring skill (and opencourse-planning skill when planning a curriculum first).'
      ],
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_get_active_context', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_list_courses',
      label: 'List Created Courses',
      description: 'List all courses created in Course Creator in this project.',
      promptSnippet: 'List all authored courses in Course Creator',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_list_courses', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_create_course',
      label: 'Create OpenCourse Course',
      description:
        'Create a new OpenCourse course draft (schema v1.9, source: created) and open it in Course Creator. Follow with authoring tools and course_creator_validate_course / course_creator_save_course.',
      promptSnippet: 'Create a new OpenCourse course draft',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Course title.' },
          slug: { type: 'string', description: 'Readable kebab-case course slug.' },
          version: {
            type: 'string',
            description: 'Three-part SemVer MAJOR.MINOR.PATCH (defaults to 0.1.0).'
          },
          description: { type: 'string' },
          author: { type: 'string' },
          subject: { type: 'string' },
          difficulty: { type: 'string', enum: ['beginner', 'intermediate', 'advanced'] },
          estimated_hours: { type: 'number', minimum: 0 },
          prerequisites: { type: 'array', items: { type: 'string' } },
          tags: { type: 'array', items: { type: 'string' } },
          notebook: {
            type: 'object',
            description: 'Enable course Python notebook (e.g. {} or { cells: [{ content }] }).',
            additionalProperties: true
          }
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_create_course', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_get_format',
      label: 'Read Course Format Spec',
      description:
        'Read OpenCourse format documentation or JSON Schema v1.9 in paged chunks. Omit topic to list available sections.',
      parameters: {
        type: 'object',
        properties: {
          section: { type: 'string', enum: ['format', 'schema'] },
          topic: {
            type: 'string',
            description: 'Heading substring in course-format.md or top-level key in course-schema.json.'
          },
          offset: { type: 'integer', minimum: 0 }
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_get_format', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_list_elements',
      label: 'List Course Elements',
      description:
        'Discover current element refs in bounded pages. Omit parent_ref for all elements; otherwise list direct children.',
      parameters: {
        type: 'object',
        properties: {
          course_id: courseIdProp,
          parent_ref: refProp,
          cursor: { type: 'integer', minimum: 0 },
          draft_version: { type: 'integer', minimum: 0 }
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_list_elements', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_read_course',
      label: 'Read Course Draft',
      description:
        'Read the latest course draft. Omit ref for an outline and metadata; supply ref to read an element in full. Oversized results are paged.',
      parameters: {
        type: 'object',
        properties: {
          course_id: courseIdProp,
          ref: refProp,
          offset: { type: 'integer', minimum: 0 },
          full: { type: 'boolean' }
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_read_course', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_set_course',
      label: 'Replace Course Draft',
      description:
        'Replace the course draft from portable course JSON. Retain refs for surviving elements; omit refs for new elements. Never supply nodeId.',
      parameters: {
        type: 'object',
        properties: {
          course_id: courseIdProp,
          course: objectProp
        },
        required: ['course'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_set_course', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_update_element',
      label: 'Update Course Element',
      description:
        'Update fields on an existing element (supply ref) or top-level course metadata (omit ref, e.g. title, version, description, notebook). Preserve refs on surviving nested children.',
      parameters: {
        type: 'object',
        properties: {
          course_id: courseIdProp,
          ref: refProp,
          fields: objectProp
        },
        required: ['fields'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_update_element', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_add_element',
      label: 'Add Course Element',
      description:
        'Add a module/project at root, lesson under a module, or block/flashcard under a lesson (set collection to "flashcards" for a flashcard).',
      parameters: {
        type: 'object',
        properties: {
          course_id: courseIdProp,
          parent_ref: refProp,
          collection: { type: 'string', enum: ['blocks', 'flashcards'] },
          element: objectProp,
          index: { type: 'integer', minimum: 0 }
        },
        required: ['element'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_add_element', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_move_element',
      label: 'Move Course Element',
      description:
        'Move or reorder a module, lesson, block, or flashcard. Flashcards can only be reordered within their original lesson.',
      parameters: {
        type: 'object',
        properties: {
          course_id: courseIdProp,
          ref: refProp,
          parent_ref: refProp,
          index: { type: 'integer', minimum: 0 }
        },
        required: ['ref', 'index'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_move_element', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_duplicate_element',
      label: 'Duplicate Course Element',
      description:
        'Duplicate an element and its children with fresh references and portable author identifiers.',
      parameters: {
        type: 'object',
        properties: {
          course_id: courseIdProp,
          ref: refProp
        },
        required: ['ref'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_duplicate_element', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_delete_element',
      label: 'Delete Course Element',
      description:
        'Remove an element from the course draft. Saved learner progress is affected only when the course is saved.',
      parameters: {
        type: 'object',
        properties: {
          course_id: courseIdProp,
          ref: refProp
        },
        required: ['ref'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_delete_element', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_validate_course',
      label: 'Validate Course Draft',
      description:
        'Validate the latest course draft for saving (schema v1.9, SemVer version, identities, referenced assets, and deletion impact).',
      parameters: {
        type: 'object',
        properties: {
          course_id: courseIdProp
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_validate_course', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_save_course',
      label: 'Save Course to Library',
      description:
        'Validate and commit the course draft directly to the shared OpenCourse library so it is immediately playable in OpenCourse. Refuses if validation fails or if existing saved elements would be deleted (ask the user to confirm via the editor Save button).',
      parameters: {
        type: 'object',
        properties: {
          course_id: courseIdProp
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_save_course', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_list_assets',
      label: 'List Course Assets',
      description: 'List attachments registered to a course, including verified image attributions.',
      parameters: {
        type: 'object',
        properties: {
          course_id: courseIdProp,
          offset: { type: 'integer', minimum: 0 }
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_list_assets', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_read_asset',
      label: 'Read Course Text Asset',
      description: 'Read a UTF-8 text asset registered to this course (up to 1 MiB, paged).',
      parameters: {
        type: 'object',
        properties: {
          course_id: courseIdProp,
          path: { type: 'string' },
          offset: { type: 'integer', minimum: 0 }
        },
        required: ['path'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
      executionMode: 'parallel',
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_read_asset', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_write_asset_bundle',
      label: 'Write SVG or HTML Visualization Asset',
      description:
        'Create a new immutable SVG image or offline HTML visualization bundle. Supply all text files including relative dependencies. Returns the registered entry path.',
      parameters: {
        type: 'object',
        properties: {
          course_id: courseIdProp,
          kind: { type: 'string', enum: ['image', 'visualization'] },
          entry: { type: 'string' },
          files: {
            type: 'array',
            maxItems: 100,
            items: {
              type: 'object',
              required: ['path', 'content'],
              additionalProperties: false,
              properties: {
                path: { type: 'string' },
                content: { type: 'string' }
              }
            }
          }
        },
        required: ['kind', 'entry', 'files'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_write_asset_bundle', params ?? {}, sig, ctx)
    },
    {
      name: 'course_creator_import_image',
      label: 'Import Reusable Course Image',
      description:
        'Download a reusable PNG, JPEG, WebP, or GIF from a public HTTPS URL into the course for offline use. Supply verified source_url, license, and known author credits. Returns entry and attribution.',
      parameters: {
        type: 'object',
        properties: {
          course_id: courseIdProp,
          image_url: { type: 'string' },
          attribution: {
            type: 'object',
            required: ['source_url', 'license'],
            additionalProperties: false,
            properties: {
              source_url: { type: 'string' },
              title: { type: 'string' },
              author: { type: 'string' },
              author_url: { type: 'string' },
              license: { type: 'string' },
              license_url: { type: 'string' }
            }
          }
        },
        required: ['image_url', 'attribution'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      execute: (_id, params, sig, _upd, ctx) =>
        dispatchTool('course_creator_import_image', params ?? {}, sig, ctx)
    },
    ...createActivityLogTools({
      toolPrefix: 'course_creator',
      extensionLabel: 'Course Creator',
      relRoot: CREATOR_ACTIVITY_REL_ROOT,
      entityTypes: CREATOR_LOG_ENTITY_TYPES,
      seedEntityTypes: CREATOR_LOG_ENTITY_TYPES,
      actions: CREATOR_LOG_ACTIONS,
      resolveProjectPath
    }),
    createWorkspaceNavigationTool<
      Record<string, unknown>,
      'navigate',
      CourseCreatorNavigatePayload
    >({
      name: 'course_creator_navigate',
      label: 'Navigate Course Creator',
      description:
        'Switch to the Course Creator workspace in piframe and navigate to the courses library, a course overview, or the course editor (optionally focusing an element ref or switching between manual and AI editing modes).',
      promptSnippet:
        'Navigate Course Creator to the library, a course overview, or the course editor with optional element selection and editing mode',
      promptGuidelines: [
        'Use course_creator_navigate to open the Course Creator library, a course overview, or the course editor (and optionally focus an element ref or switch between manual and ai modes).',
        'For overview or editor, course_id may be omitted to target the course currently active in Course Creator.',
        'If the currently open course has unsaved changes, navigating away to another view or course is refused so edits are never lost; save with course_creator_save_course or ask the user first.'
      ],
      parameters: {
        type: 'object',
        properties: {
          view: {
            type: 'string',
            enum: ['library', 'overview', 'editor'],
            description: 'Target Course Creator view.'
          },
          course_id: {
            type: 'string',
            description:
              'Course ID. Optional for overview and editor (defaults to the currently active course in Course Creator).'
          },
          ref: {
            type: ['string', 'null'],
            description:
              'Optional element ref (module, lesson, project, block, or flashcard) to focus in the editor, or null for the course overview inside the editor.'
          },
          mode: {
            type: 'string',
            enum: ['manual', 'ai'],
            description: 'Optional editor mode ("manual" or "ai") when opening or updating the editor.'
          }
        },
        required: ['view'],
        additionalProperties: false
      },
      extensionId: 'piframe-opencourse-creator',
      workspaceId: 'opencourse-creator',
      extensionLabel: 'Course Creator',
      async prepare(rawParams, ctx) {
        const rec =
          rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams)
            ? rawParams
            : {}
        const view = rec.view as CourseCreatorNavigateView
        if (typeof view !== 'string' || !VALID_NAVIGATE_VIEWS.has(view)) {
          return { error: 'Invalid view. Choose one of: library, overview, editor.' }
        }

        const rawMode = rec.mode
        let mode: 'manual' | 'ai' | undefined
        if (rawMode !== undefined) {
          if (rawMode !== 'manual' && rawMode !== 'ai') {
            return { error: 'Invalid mode. Choose "manual" or "ai".' }
          }
          mode = rawMode
        }

        const rawRef = rec.ref
        let ref: string | null | undefined
        if (rawRef !== undefined) {
          if (rawRef === null) {
            ref = null
          } else if (typeof rawRef === 'string' && rawRef.trim()) {
            ref = rawRef.trim()
          } else {
            return { error: 'Invalid ref. Pass a non-empty element ref string or null.' }
          }
        }

        if (view === 'library') {
          return {
            action: 'navigate',
            payload: { view: 'library' },
            summary: 'Opened Course Creator library.'
          }
        }

        const projectPath = resolveProjectPath(ctx)
        if (!projectPath) {
          return { error: 'No active project found.' }
        }
        const bridge = getLiveBridge(projectPath)

        let courseId: string
        if (rec.course_id !== undefined) {
          try {
            courseId = assertSafeId(rec.course_id, 'course_id')
          } catch (err) {
            return { error: (err as Error).message }
          }
        } else {
          const activeId = await resolveActiveCourseId(bridge)
          if (!activeId) {
            return {
              error:
                'No active course selected. Pass course_id (from course_creator_list_courses) or open a course first.'
            }
          }
          courseId = activeId
        }

        const courseState = await courseExistsInCreator(projectPath, bridge, courseId)
        if (!courseState.exists) {
          return { error: `Course '${courseId}' not found.` }
        }

        if (view === 'overview') {
          if (courseState.unsavedNew) {
            return {
              error: `Course '${courseId}' has not been saved yet and has no overview screen. Open it with view "editor" or save it first with course_creator_save_course.`
            }
          }
          return {
            action: 'navigate',
            payload: { view: 'overview', course_id: courseId },
            summary: `Opened course overview for '${courseId}' in Course Creator.`
          }
        }

        if (typeof ref === 'string') {
          const elementFound = await courseElementExistsInCreator(projectPath, bridge, courseId, ref)
          if (!elementFound) {
            return { error: `Element '${ref}' was not found in course '${courseId}'.` }
          }
        }

        const payload: CourseCreatorNavigatePayload = {
          view: 'editor',
          course_id: courseId,
          ...(ref !== undefined ? { ref } : {}),
          ...(mode !== undefined ? { mode } : {})
        }
        const suffixParts: string[] = []
        if (typeof ref === 'string') suffixParts.push(`ref '${ref}'`)
        else if (ref === null) suffixParts.push('course overview')
        if (mode) suffixParts.push(`${mode} mode`)
        return {
          action: 'navigate',
          payload,
          summary:
            suffixParts.length > 0
              ? `Opened course '${courseId}' in Course Creator editor (${suffixParts.join(', ')}).`
              : `Opened course '${courseId}' in Course Creator editor.`
        }
      }
    })
  ]
}

export default function registerOpenCourseCreatorExtension(pi: PiExtensionAPI): void {
  if (typeof pi.registerTool !== 'function') return
  for (const tool of createCourseCreatorTools()) {
    pi.registerTool(tool)
  }
}
