/**
 * Core backend service for `piframe-opencourse-creator`.
 *
 * Manages created courses under `<project>/.pi/piframe-extension-data/piframe-opencourse/courses/<courseId>/`
 * (the exact shared directory used by `piframe-opencourse`), in-memory edit sessions,
 * crash recovery journals, attachments, portable ZIP exports, and live Pi authoring tools.
 */
import { randomUUID } from 'node:crypto'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { TextDecoder } from 'node:util'
import {
  authoringContext,
  authoringManifest,
  findRef,
  parseAuthoringManifest
} from '../core/authoring-document'
import {
  courseNodes,
  currentFormat,
  deletedNodes,
  emptyManifest,
  materializeDraft,
  newDraftRef,
  portableManifest,
  reconcileProgress,
  UUID,
  validateIdentities
} from '../core/course-document'
import { copyElement, deleteElement, locateElement } from '../core/course-editor'
import { imageCreditsByPath, parseImageAttribution } from '../core/image-attribution'
import { classifyEntry, LIMITS } from '../core/import'
import { buildCreatorOverview, referencedAssets } from '../core/manifest'
import { resolveInside } from '../core/safepath'
import { validateManifest } from '../core/schema'
import { isVersion } from '../core/semver'
import { PYTHON_LAYOUT, resolveRuntime } from '../core/toolchains/python'
import { injectVizBridge, VIZ_BRIDGE_SCRIPT } from '../core/vizbridge'
import type {
  ActiveCreatorView,
  Attachment,
  AttachmentKind,
  AttachmentUpload,
  AuthoringCourse,
  CourseDocument,
  CourseDraft,
  CourseManifest,
  CourseProgress,
  CreatorCourseOverview,
  CreatorCourseSummary,
  ExerciseBlock,
  ExportZipResult,
  Lesson,
  SaveCourseResult,
  SavePreview
} from '../shared/types'
import {
  logCreatorActivity,
  snippetForSummary,
  type CreatorLogAction,
  type CreatorLogEntityType
} from '../shared/activity-log'
import {
  canonicalJSON,
  type EditSession,
  isSessionDirty,
  readJournal,
  removeJournal,
  UPLOAD_PREFIX,
  writeJournal
} from './edit-sessions'
import { downloadImage, validateImageHeader } from './image-import'
import {
  atomicWriteJson,
  atomicWriteText,
  courseDir,
  courseDocumentPath,
  courseExerciseDir,
  coursePackageAssetUrl,
  coursePackageDir,
  courseProgressPath,
  courseProjectDir,
  courseProjectStatePath,
  coursesRoot,
  ensureOpenCoursePiframeGitignore,
  readJsonFile,
  vizBridgeFilePath
} from './paths'
import { extractArchiveFile } from './unzip'
import { exportPortableCourseZip, loadElectronModule } from './zip-export'

const PAGE_CHARS = 24_000
const MAX_INLINE_SVG_BYTES = 256 * 1024

interface OpenCourseCrossExtHook {
  projectPath?: string
  notifyCoursesChanged?: () => void
  prepareCourseMutation?: (courseId: string) => Promise<void>
}

export interface CreatorServiceCallbacks {
  onCoursesChanged?: () => void
  onDraftChanged?: (courseId: string, course: AuthoringCourse, nodeRefMap?: Record<string, string>) => void
  onRunStateChanged?: (courseId: string, editing: boolean) => void
  onOpenCourse?: (courseId: string) => void
}

function safeRealpath(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

function getOpenCourseHook(projectPath: string): OpenCourseCrossExtHook | null {
  const hook = (globalThis as { __PIFRAME_OPENCOURSE__?: OpenCourseCrossExtHook })
    .__PIFRAME_OPENCOURSE__
  if (!hook?.projectPath) return null
  return safeRealpath(hook.projectPath) === safeRealpath(projectPath) ? hook : null
}

function pageText(text: string, offset: unknown) {
  const start = offset === undefined ? 0 : offset
  if (typeof start !== 'number' || !Number.isInteger(start) || start < 0) {
    throw new Error('Invalid offset.')
  }
  return {
    text: text.slice(start, start + PAGE_CHARS),
    offset: start,
    nextOffset: start + PAGE_CHARS < text.length ? start + PAGE_CHARS : null,
    total: text.length
  }
}

function requiredString(value: unknown, name: string, limit = 1000): string {
  if (typeof value !== 'string' || !value || value.length > limit) {
    throw new Error(`Invalid ${name}.`)
  }
  return value
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected an object.')
  }
  return value as Record<string, unknown>
}

function destIndex(value: unknown, length: number): number {
  if (value === undefined) return length
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > length) {
    throw new Error('Invalid destination index.')
  }
  return value
}

function mapNodeKindToEntityType(kind?: string): CreatorLogEntityType {
  switch (kind) {
    case 'module':
      return 'module'
    case 'lesson':
      return 'lesson'
    case 'project':
    case 'project-definition':
      return 'project'
    case 'flashcard':
      return 'flashcard'
    case 'block':
    case 'markdown':
    case 'latex':
    case 'python-cell':
    case 'image':
    case 'video':
    case 'visualization':
    case 'quiz':
    case 'exercise':
      return 'block'
    default:
      return 'element'
  }
}

function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return slug || 'untitled-course'
}

export class CreatorService {
  readonly projectPath: string
  readonly specDir: string
  private readonly callbacks: CreatorServiceCallbacks
  private readonly sessions = new Map<string, EditSession>()
  private readonly committing = new Set<string>()
  private activeView: ActiveCreatorView = { kind: 'library' }

  constructor(projectPath: string, specDir: string, callbacks?: CreatorServiceCallbacks) {
    this.projectPath = projectPath
    this.specDir = specDir
    this.callbacks = callbacks ?? {}
    this.sweepStaleEdits()
  }

  // ===========================================================================
  // Active View Awareness
  // ===========================================================================

  getActiveView(): ActiveCreatorView {
    return this.activeView
  }

  setActiveView(view: ActiveCreatorView): void {
    this.activeView = view
  }

  // ===========================================================================
  // Storage Helpers & Crash Recovery
  // ===========================================================================

  private ensureVizBridge(): void {
    try {
      ensureOpenCoursePiframeGitignore(this.projectPath)
      const target = vizBridgeFilePath(this.projectPath)
      if (!existsSync(target) || readFileSync(target, 'utf8') !== VIZ_BRIDGE_SCRIPT) {
        atomicWriteText(target, VIZ_BRIDGE_SCRIPT)
      }
    } catch {
      // Non-fatal; retried on save or open.
    }
  }

  private manifestHasVisualizations(manifest: CourseManifest): boolean {
    for (const mod of manifest.modules) {
      if (mod.type === 'project') continue
      for (const lesson of mod.lessons) {
        if (lesson.blocks.some((block) => block.type === 'visualization' && Boolean(block.src))) {
          return true
        }
      }
    }
    return false
  }

  private injectVizBridgesInDir(pkgDir: string, manifest: CourseManifest): void {
    const vizPaths = new Set<string>()
    for (const mod of manifest.modules) {
      if (mod.type === 'project') continue
      for (const lesson of mod.lessons) {
        for (const block of lesson.blocks) {
          if (block.type === 'visualization' && block.src) vizPaths.add(block.src)
        }
      }
    }
    if (vizPaths.size === 0) return
    this.ensureVizBridge()
    for (const rel of vizPaths) {
      const abs = resolveInside(pkgDir, rel)
      if (!abs) continue
      const ext = path.extname(abs).toLowerCase()
      if (ext !== '.html' && ext !== '.htm') continue
      try {
        const original = readFileSync(abs, 'utf8')
        const patched = injectVizBridge(original)
        if (patched !== original) {
          writeFileSync(abs, patched, 'utf8')
        }
      } catch {
        // Ignore unreadable viz html.
      }
    }
  }

  /** Cleans up stale crash journals left by previous sessions. */
  sweepStaleEdits(): void {
    const root = coursesRoot(this.projectPath)
    if (!existsSync(root)) return
    let entries
    try {
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const courseId = entry.name
      if (this.sessions.has(courseId)) continue
      const dir = courseDir(this.projectPath, courseId)
      const journal = readJournal(dir)
      if (!journal) continue
      if (journal.new && !existsSync(courseDocumentPath(this.projectPath, courseId))) {
        rmSync(dir, { recursive: true, force: true })
        continue
      }
      const doc = this.readSavedDocument(courseId)
      const kept = new Set((doc?.attachments ?? []).flatMap((a) => a.files))
      for (const prefix of journal.uploads) {
        if (UPLOAD_PREFIX.test(prefix) && ![...kept].some((f) => f.startsWith(`${prefix}/`))) {
          rmSync(path.join(coursePackageDir(this.projectPath, courseId), prefix), {
            recursive: true,
            force: true
          })
        }
      }
      removeJournal(dir)
    }
  }

  private readSavedDocument(courseId: string): CourseDocument | null {
    const doc = readJsonFile<CourseDocument>(courseDocumentPath(this.projectPath, courseId))
    if (!doc || !doc.manifest) return null
    return doc
  }

  private readDocumentOrSession(courseId: string): CourseDocument {
    const saved = this.readSavedDocument(courseId)
    if (saved) return saved
    const session = this.sessions.get(courseId)
    if (session?.isNew) return structuredClone(session.document)
    throw new Error(`Course not found: ${courseId}`)
  }

  private enumerateFiles(root: string, parent = root): string[] {
    if (!existsSync(parent)) return []
    const files: string[] = []
    for (const name of readdirSync(parent)) {
      const full = path.join(parent, name)
      const stat = lstatSync(full)
      if (stat.isSymbolicLink()) throw new Error('Attachment bundles cannot contain symlinks.')
      if (stat.isDirectory()) {
        files.push(...this.enumerateFiles(root, full))
      } else {
        const rel = path.relative(root, full).split('\\').join('/')
        const verdict = classifyEntry(rel, { isSymlink: false, size: stat.size })
        if (verdict.kind === 'reject') throw new Error(verdict.reason)
        if (verdict.kind === 'file') files.push(rel)
      }
    }
    if (files.length > LIMITS.members) throw new Error('Too many attachment files.')
    return files
  }

  private deriveAttachments(courseId: string, doc: CourseDocument): Attachment[] {
    if (Array.isArray(doc.attachments)) return structuredClone(doc.attachments)
    if (!doc.manifest) return []
    const pkgDir = coursePackageDir(this.projectPath, courseId)
    if (!existsSync(pkgDir)) return []
    const allFiles = this.enumerateFiles(pkgDir)
    const credits = imageCreditsByPath(doc.manifest)
    return [...new Set(referencedAssets(doc.manifest))].map((entry) => {
      const folder = path.posix.dirname(entry)
      const isBundle = /\.html?$/i.test(entry)
      return {
        id: randomUUID(),
        entry,
        ...(credits.has(entry) ? { attribution: credits.get(entry) } : {}),
        managed: false,
        files: isBundle
          ? allFiles.filter((f) => folder === '.' || f.startsWith(`${folder}/`))
          : [entry]
      }
    })
  }

  resolveAssetUrl(courseId: string, relPath: string): string {
    const clean = relPath.replace(/^\.?\//, '')
    if (!clean) return ''
    if (clean.toLowerCase().endsWith('.svg')) {
      const pkgDir = coursePackageDir(this.projectPath, courseId)
      const abs = resolveInside(pkgDir, clean)
      if (abs && existsSync(abs)) {
        try {
          if (statSync(abs).size <= MAX_INLINE_SVG_BYTES) {
            return `data:image/svg+xml;base64,${readFileSync(abs).toString('base64')}`
          }
        } catch {
          // Fall back to asset URL.
        }
      }
    }
    return coursePackageAssetUrl(courseId, clean)
  }

  // ===========================================================================
  // Course Listing, Overview & Deletion (Created Courses Only)
  // ===========================================================================

  listCourses(): CreatorCourseSummary[] {
    const root = coursesRoot(this.projectPath)
    if (!existsSync(root)) return []

    let entries
    try {
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      return []
    }

    const out: CreatorCourseSummary[] = []
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const courseId = entry.name
      const doc = this.readSavedDocument(courseId)
      if (!doc || !doc.manifest) continue
      // Creator lists ONLY courses created in Course Creator, never imported archives.
      if (doc.source !== 'created') continue

      try {
        const session = this.sessions.get(courseId)
        const hasUnsavedDraft = session ? isSessionDirty(session) : false
        const overview = buildCreatorOverview(
          doc.manifest,
          (rel) => this.resolveAssetUrl(courseId, rel),
          courseId,
          doc.revision,
          'created',
          { hasUnsavedDraft, updatedAt: doc.updatedAt ?? doc.importedAt }
        )
        out.push({
          courseId: overview.courseId,
          version: overview.version,
          source: 'created',
          slug: overview.slug,
          title: overview.title,
          description: overview.description,
          author: overview.author,
          difficulty: overview.difficulty,
          estimated_hours: overview.estimated_hours,
          subject: overview.subject,
          tags: overview.tags,
          coverUrl: overview.coverUrl,
          lessonCount: overview.lessonCount,
          projectCount: overview.projectCount,
          hasNotebook: overview.hasNotebook,
          ...(hasUnsavedDraft ? { hasUnsavedDraft: true } : {}),
          ...(overview.updatedAt ? { updatedAt: overview.updatedAt } : {})
        })
      } catch (err) {
        out.push({
          courseId,
          source: 'created',
          slug: courseId,
          title: courseId,
          lessonCount: 0,
          projectCount: 0,
          hasNotebook: false,
          error: (err as Error).message
        })
      }
    }

    out.sort((a, b) => {
      const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0
      const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0
      if (ta !== tb) return tb - ta
      return a.title.localeCompare(b.title)
    })
    return out
  }

  getCourseOverview(courseId: string): CreatorCourseOverview | null {
    const doc = this.readSavedDocument(courseId)
    if (!doc || !doc.manifest || doc.source !== 'created') return null
    const session = this.sessions.get(courseId)
    const hasUnsavedDraft = session ? isSessionDirty(session) : false
    return buildCreatorOverview(
      doc.manifest,
      (rel) => this.resolveAssetUrl(courseId, rel),
      courseId,
      doc.revision,
      'created',
      { hasUnsavedDraft, updatedAt: doc.updatedAt ?? doc.importedAt }
    )
  }

  async deleteCourse(courseId: string): Promise<void> {
    if (this.committing.has(courseId)) {
      throw new Error('The course is currently being saved.')
    }
    const dir = courseDir(this.projectPath, courseId)
    const doc = this.readSavedDocument(courseId)
    if (!doc && !this.sessions.has(courseId)) {
      throw new Error(`Course not found: ${courseId}`)
    }
    if (doc && doc.source !== 'created') {
      throw new Error('Only created courses can be deleted from Course Creator.')
    }

    const ocHook = getOpenCourseHook(this.projectPath)
    await ocHook?.prepareCourseMutation?.(courseId)

    this.sessions.delete(courseId)
    rmSync(dir, { recursive: true, force: true })

    this.callbacks.onCoursesChanged?.()
    ocHook?.notifyCoursesChanged?.()
  }

  // ===========================================================================
  // Edit Sessions, Drafts, Validation & Saving
  // ===========================================================================

  private draftOf(session: EditSession): CourseDraft {
    return {
      courseId: session.courseId,
      baseRevision: session.baseRevision,
      draftVersion: session.draftVersion,
      manifest: structuredClone(session.manifest),
      dirty: isSessionDirty(session)
    }
  }

  createCourse(initial?: Partial<CourseManifest>): AuthoringCourse {
    const courseId = randomUUID()
    const root = courseDir(this.projectPath, courseId)
    mkdirSync(coursePackageDir(this.projectPath, courseId), { recursive: true })
    const now = new Date().toISOString()

    const base = emptyManifest()
    const manifest: CourseManifest = {
      ...base,
      ...(initial?.title ? { title: initial.title } : {}),
      ...(initial?.slug
        ? { slug: initial.slug }
        : initial?.title
          ? { slug: slugifyTitle(initial.title) }
          : {}),
      ...(initial?.version && isVersion(initial.version) ? { version: initial.version } : {}),
      ...(initial?.description !== undefined ? { description: initial.description } : {}),
      ...(initial?.author !== undefined ? { author: initial.author } : {}),
      ...(initial?.subject !== undefined ? { subject: initial.subject } : {}),
      ...(initial?.difficulty !== undefined ? { difficulty: initial.difficulty } : {}),
      ...(initial?.estimated_hours !== undefined
        ? { estimated_hours: initial.estimated_hours }
        : {}),
      ...(initial?.prerequisites !== undefined ? { prerequisites: initial.prerequisites } : {}),
      ...(initial?.tags !== undefined ? { tags: initial.tags } : {}),
      ...(initial?.notebook !== undefined ? { notebook: initial.notebook } : {}),
      ...(initial?.runtime !== undefined ? { runtime: initial.runtime } : {}),
      modules: []
    }

    const document: CourseDocument = {
      version: 1,
      courseId,
      revision: 0,
      manifest: null,
      importedAt: now,
      updatedAt: now,
      source: 'created',
      attachments: []
    }

    const session: EditSession = {
      courseId,
      document,
      baseRevision: 0,
      draftVersion: 0,
      manifest,
      baseline: canonicalJSON(base),
      isNew: true,
      uploads: []
    }
    this.sessions.set(courseId, session)
    writeJournal(root, session)
    return this.getAuthoringCourse(courseId)
  }

  private ensureSession(courseId: string): EditSession {
    const existing = this.sessions.get(courseId)
    if (existing) return existing
    const document = this.readDocumentOrSession(courseId)
    if (document.source !== 'created') {
      throw new Error('Only courses created in Course Creator can be edited here.')
    }
    if (!document.manifest) {
      throw new Error('This course has no recoverable draft.')
    }
    const attachments = this.deriveAttachments(courseId, document)
    const normalizedDoc: CourseDocument = { ...document, attachments }
    const session: EditSession = {
      courseId,
      document: normalizedDoc,
      baseRevision: document.revision,
      draftVersion: 0,
      manifest: structuredClone(document.manifest),
      baseline: canonicalJSON(document.manifest),
      isNew: false,
      uploads: []
    }
    this.sessions.set(courseId, session)
    return session
  }

  openEditSession(courseId: string): AuthoringCourse {
    this.ensureSession(courseId)
    return this.getAuthoringCourse(courseId)
  }

  getAuthoringCourse(courseId: string): AuthoringCourse {
    const session = this.sessions.get(courseId)
    const document = this.readDocumentOrSession(courseId)
    if (document.error) throw new Error(document.error)
    if (document.manifest && this.manifestHasVisualizations(document.manifest)) {
      this.ensureVizBridge()
      this.injectVizBridgesInDir(coursePackageDir(this.projectPath, courseId), document.manifest)
    }
    const baseAttachments = this.deriveAttachments(courseId, document)
    if (session) {
      return {
        document: {
          ...document,
          attachments: [...baseAttachments, ...structuredClone(session.uploads)]
        },
        draft: this.draftOf(session)
      }
    }
    if (!document.manifest) throw new Error('This course has no recoverable draft.')
    return {
      document: { ...document, attachments: baseAttachments },
      draft: {
        courseId,
        baseRevision: document.revision,
        draftVersion: 0,
        manifest: structuredClone(document.manifest),
        dirty: false
      }
    }
  }

  saveDraft(
    courseId: string,
    manifest: CourseManifest,
    baseRevision: number,
    expectedDraftVersion: number
  ): CourseDraft | { status: 'conflict' } {
    if (this.committing.has(courseId)) return { status: 'conflict' }
    const { document, draft: current } = this.getAuthoringCourse(courseId)
    if (
      document.revision !== baseRevision ||
      current.draftVersion !== expectedDraftVersion ||
      current.baseRevision !== baseRevision
    ) {
      return { status: 'conflict' }
    }
    if (
      !manifest ||
      !Array.isArray(manifest.modules) ||
      Buffer.byteLength(JSON.stringify(manifest)) > 10 * 1024 * 1024
    ) {
      throw new Error('Invalid or oversized course draft.')
    }
    const session = this.ensureSession(courseId)
    session.manifest = structuredClone(manifest)
    session.draftVersion = current.draftVersion + 1
    return this.draftOf(session)
  }

  private computeDeletionImpact(
    courseId: string,
    deleted: ReturnType<typeof deletedNodes>
  ): { affectedProgressItems: number; workspaces: number } {
    if (deleted.length === 0) return { affectedProgressItems: 0, workspaces: 0 }
    const removedIds = new Set(deleted.map((n) => n.id))
    let affectedProgressItems = 0
    const progress = readJsonFile<CourseProgress>(courseProgressPath(this.projectPath, courseId))
    if (progress) {
      for (const lessonId of progress.completedLessons ?? []) {
        if (removedIds.has(lessonId)) affectedProgressItems += 1
      }
      for (const id of Object.keys(progress.quizAttempts ?? {})) {
        if (removedIds.has(id)) affectedProgressItems += 1
      }
      for (const id of Object.keys(progress.exercises ?? {})) {
        if (removedIds.has(id)) affectedProgressItems += 1
      }
      for (const id of Object.keys(progress.projects ?? {})) {
        if (removedIds.has(id)) affectedProgressItems += 1
      }
    }
    let workspaces = 0
    for (const node of deleted) {
      if (
        node.kind === 'exercise' &&
        existsSync(courseExerciseDir(this.projectPath, courseId, node.id))
      ) {
        workspaces += 1
      }
      if (
        node.kind === 'project' &&
        existsSync(courseProjectDir(this.projectPath, courseId, node.id))
      ) {
        workspaces += 1
      }
    }
    return { affectedProgressItems, workspaces }
  }

  previewCourseSave(courseId: string): SavePreview {
    const { document, draft } = this.getAuthoringCourse(courseId)
    const projected = currentFormat(portableManifest(draft.manifest))
    const errors = [
      ...validateManifest(projected),
      ...validateIdentities(draft.manifest, document.manifest, true)
    ]
    const pkgDir = coursePackageDir(this.projectPath, courseId)
    for (const asset of referencedAssets(draft.manifest)) {
      if (!resolveInside(pkgDir, asset)) {
        errors.push(`Missing attachment: ${asset}`)
      }
    }
    const deleted = deletedNodes(document.manifest, draft.manifest)
    return { errors, deleted, ...this.computeDeletionImpact(courseId, deleted) }
  }

  private cleanupDeletedLearnerData(
    courseId: string,
    before: CourseManifest | null,
    after: CourseManifest,
    deleted: ReturnType<typeof deletedNodes>
  ): void {
    const progressPath = courseProgressPath(this.projectPath, courseId)
    const progress = readJsonFile<CourseProgress>(progressPath)
    if (progress) {
      atomicWriteJson(progressPath, reconcileProgress(progress, before, after))
    }

    for (const node of deleted) {
      if (node.kind === 'exercise') {
        rmSync(courseExerciseDir(this.projectPath, courseId, node.id), {
          recursive: true,
          force: true
        })
      }
      if (node.kind === 'project') {
        rmSync(courseProjectDir(this.projectPath, courseId, node.id), {
          recursive: true,
          force: true
        })
        rmSync(courseProjectStatePath(this.projectPath, courseId, node.id), { force: true })
      }
    }

    // Remove stale exercise support files while never touching learner's own file.
    if (!before) return
    const exercisesOf = (m: CourseManifest): ExerciseBlock[] =>
      m.modules.flatMap((mod) =>
        mod.type === 'project'
          ? []
          : mod.lessons.flatMap((l) =>
              l.blocks.filter((b): b is ExerciseBlock => b.type === 'exercise')
            )
      )
    const supportFiles = (block: ExerciseBlock): string[] => [
      ...(block.extra_files ?? []).map((f) => f.path),
      ...(block.tests ? [PYTHON_LAYOUT.testFile] : []),
      ...(block.solution ? [PYTHON_LAYOUT.solutionFile] : [])
    ]
    const nextExercises = new Map(exercisesOf(after).map((b) => [b.nodeId, b]))
    for (const old of exercisesOf(before)) {
      if (!old.nodeId) continue
      const surviving = nextExercises.get(old.nodeId)
      if (!surviving) continue
      const nextSet = new Set(supportFiles(surviving))
      resolveRuntime(before, old)
      for (const file of supportFiles(old)) {
        if (
          !nextSet.has(file) &&
          file !== PYTHON_LAYOUT.learnerFile &&
          !file.split(/[\\/]/).includes('..') &&
          !file.startsWith('/')
        ) {
          rmSync(path.join(courseExerciseDir(this.projectPath, courseId, old.nodeId), file), {
            force: true
          })
        }
      }
    }
  }

  async saveCourse(
    courseId: string,
    revision: number,
    draftVersion: number,
    confirmDeletion = false
  ): Promise<SaveCourseResult> {
    if (this.committing.has(courseId)) return { status: 'conflict' }
    this.committing.add(courseId)
    try {
      const { document, draft } = this.getAuthoringCourse(courseId)
      if (
        document.revision !== revision ||
        draft.baseRevision !== revision ||
        draft.draftVersion !== draftVersion
      ) {
        return { status: 'conflict' }
      }

      const preview = this.previewCourseSave(courseId)
      if (preview.errors.length > 0) {
        return { status: 'invalid', errors: preview.errors }
      }
      if (preview.deleted.length > 0 && !confirmDeletion) {
        return { status: 'confirmation-required', preview }
      }

      const ocHook = getOpenCourseHook(this.projectPath)
      await ocHook?.prepareCourseMutation?.(courseId)

      const materialized = materializeDraft(draft.manifest, () => randomUUID())
      const upgraded = currentFormat(materialized.manifest)
      const pkgDir = coursePackageDir(this.projectPath, courseId)
      mkdirSync(pkgDir, { recursive: true })
      this.injectVizBridgesInDir(pkgDir, upgraded)

      const referenced = new Set(referencedAssets(upgraded))
      const keep: Attachment[] = []
      const orphanFiles: string[] = []
      for (const attachment of document.attachments ?? []) {
        if (!attachment.managed || attachment.files.some((f) => referenced.has(f))) {
          keep.push(attachment)
        } else {
          orphanFiles.push(...attachment.files)
        }
      }
      const credits = imageCreditsByPath(upgraded)
      const finalAttachments = keep.map((a) => ({
        ...a,
        ...(credits.has(a.entry) ? { attribution: credits.get(a.entry) } : {})
      }))

      const now = new Date().toISOString()
      const next: CourseDocument = {
        version: 1,
        courseId,
        revision: revision + 1,
        manifest: upgraded,
        importedAt: document.importedAt || now,
        updatedAt: now,
        source: 'created',
        attachments: finalAttachments,
        nodeRefMap: materialized.nodeRefMap
      }

      atomicWriteJson(courseDocumentPath(this.projectPath, courseId), next)

      // Ensure progress.json exists for newly saved courses so OpenCourse loads cleanly.
      const progressPath = courseProgressPath(this.projectPath, courseId)
      if (!existsSync(progressPath)) {
        atomicWriteJson(progressPath, {
          courseId,
          projects: {},
          completedLessons: [],
          quizAttempts: {},
          exercises: {}
        } satisfies CourseProgress)
      } else {
        this.cleanupDeletedLearnerData(courseId, document.manifest, upgraded, preview.deleted)
      }

      for (const rel of orphanFiles) {
        const abs = resolveInside(pkgDir, rel)
        if (abs) rmSync(abs, { force: true })
      }
      removeJournal(courseDir(this.projectPath, courseId))

      const session = this.sessions.get(courseId)
      if (session) {
        Object.assign(session, {
          document: next,
          baseRevision: next.revision,
          draftVersion: 0,
          manifest: structuredClone(upgraded),
          baseline: canonicalJSON(upgraded),
          isNew: false,
          uploads: []
        })
      }

      const updated = this.getAuthoringCourse(courseId)
      this.callbacks.onDraftChanged?.(courseId, updated, materialized.nodeRefMap)
      this.callbacks.onCoursesChanged?.()
      ocHook?.notifyCoursesChanged?.()

      return { status: 'ok', revision: next.revision, nodeRefMap: materialized.nodeRefMap }
    } finally {
      this.committing.delete(courseId)
    }
  }

  discardDraft(courseId: string): { removed: boolean } {
    if (this.committing.has(courseId)) {
      throw new Error('The course is currently being saved.')
    }
    const session = this.sessions.get(courseId)
    const root = courseDir(this.projectPath, courseId)
    try {
      const saved = this.readSavedDocument(courseId)
      if (session?.isNew || !saved) {
        rmSync(root, { recursive: true, force: true })
        return { removed: true }
      }
      const committed = new Set((saved.attachments ?? []).flatMap((a) => a.files))
      for (const upload of session?.uploads ?? []) {
        const prefix = upload.files[0]?.split('/').slice(0, 3).join('/')
        if (prefix && UPLOAD_PREFIX.test(prefix) && !upload.files.some((f) => committed.has(f))) {
          rmSync(path.join(coursePackageDir(this.projectPath, courseId), prefix), {
            recursive: true,
            force: true
          })
        }
      }
      removeJournal(root)
      return { removed: false }
    } finally {
      this.sessions.delete(courseId)
      this.callbacks.onCoursesChanged?.()
    }
  }

  // ===========================================================================
  // Attachments, Bundles, Image Import & ZIP Export
  // ===========================================================================

  async uploadAttachmentPath(
    courseId: string,
    source: string,
    kind: AttachmentKind,
    preferredEntry?: string,
    provenance?: Pick<Attachment, 'attribution' | 'image_url'>
  ): Promise<AttachmentUpload> {
    if (this.committing.has(courseId)) throw new Error('The course is being saved.')
    this.readDocumentOrSession(courseId)
    const staging = mkdtempSync(path.join(tmpdir(), 'piframe-creator-att-'))
    try {
      const stat = lstatSync(source)
      if (stat.isSymbolicLink()) throw new Error('Attachments cannot be symlinks.')
      if (stat.isDirectory()) {
        if (kind !== 'visualization') {
          throw new Error('Only visualization bundles may be directories.')
        }
        this.enumerateFiles(source)
        cpSync(source, staging, { recursive: true })
      } else if (path.extname(source).toLowerCase() === '.zip' && kind === 'visualization') {
        if (stat.size > LIMITS.archiveBytes) throw new Error('The attachment archive is too large.')
        const res = await extractArchiveFile(source, staging)
        if (res.error) throw new Error(res.error)
      } else {
        const name = path.basename(source)
        const verdict = classifyEntry(name, { isSymlink: false, size: stat.size })
        if (verdict.kind !== 'file') {
          throw new Error(verdict.kind === 'reject' ? verdict.reason : 'Unsupported attachment.')
        }
        cpSync(source, path.join(staging, name))
      }

      const files = this.enumerateFiles(staging)
      if (!files.length) throw new Error('The attachment is empty.')
      const html = files.filter((f) => /\.html?$/i.test(f))
      if (kind === 'visualization' && !html.length) {
        throw new Error('Choose a bundle containing an HTML entry point.')
      }
      if (kind === 'image' && (files.length !== 1 || !/\.(svg|png|jpe?g|gif|webp)$/i.test(files[0]!))) {
        throw new Error('Choose a supported image (SVG, PNG, JPEG, WebP, or GIF).')
      }
      if (kind === 'video' && (files.length !== 1 || !/\.(mp4|webm)$/i.test(files[0]!))) {
        throw new Error('Choose an MP4 or WebM video.')
      }

      const session = this.ensureSession(courseId)
      const id = randomUUID()
      const prefix = `assets/${kind === 'visualization' ? 'viz' : kind === 'image' ? 'images' : 'video'}/${id}`
      const entry =
        kind === 'visualization'
          ? preferredEntry && html.includes(preferredEntry)
            ? preferredEntry
            : (html.find((f) => /(^|\/)index\.html?$/i.test(f)) ?? html[0]!)
          : files[0]!
      const attachment: Attachment = {
        id,
        entry: `${prefix}/${entry}`,
        files: files.map((f) => `${prefix}/${f}`),
        managed: true,
        ...provenance
      }
      session.uploads.push(attachment)
      writeJournal(courseDir(this.projectPath, courseId), session)

      const destination = path.join(coursePackageDir(this.projectPath, courseId), prefix)
      mkdirSync(path.dirname(destination), { recursive: true })
      cpSync(staging, destination, { recursive: true })

      this.callbacks.onDraftChanged?.(courseId, this.getAuthoringCourse(courseId))
      return { attachment, htmlEntries: html.map((f) => `${prefix}/${f}`) }
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  }

  async uploadAttachmentBytes(
    courseId: string,
    kind: AttachmentKind,
    files: Array<{ name: string; bytes: Uint8Array }>
  ): Promise<AttachmentUpload> {
    if (!files.length) throw new Error('No files provided.')
    const staging = mkdtempSync(path.join(tmpdir(), 'piframe-creator-bytes-'))
    try {
      for (const file of files) {
        const clean = file.name.replace(/\\/g, '/').replace(/^\/+/, '')
        const verdict = classifyEntry(clean, { isSymlink: false, size: file.bytes.byteLength })
        if (verdict.kind !== 'file') {
          throw new Error(verdict.kind === 'reject' ? verdict.reason : 'Unsupported attachment.')
        }
        const target = path.join(staging, clean)
        mkdirSync(path.dirname(target), { recursive: true })
        writeFileSync(target, file.bytes)
      }
      const source =
        files.length === 1 && !files[0]!.name.includes('/')
          ? path.join(staging, files[0]!.name)
          : staging
      return await this.uploadAttachmentPath(courseId, source, kind)
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  }

  async uploadAttachmentWithDialog(
    courseId: string,
    kind: AttachmentKind,
    bundleFolder = false
  ): Promise<AttachmentUpload | null> {
    const electronMod = await loadElectronModule()
    const showOpenDialog = electronMod?.dialog?.showOpenDialog
    if (typeof showOpenDialog !== 'function') {
      throw new Error('Native file picker is unavailable in this environment.')
    }
    const focused = electronMod?.BrowserWindow?.getFocusedWindow?.()
    const opts = {
      title: `Upload ${kind}`,
      properties: bundleFolder ? ['openDirectory'] : ['openFile'],
      filters: bundleFolder
        ? []
        : [
            {
              name: kind,
              extensions:
                kind === 'visualization'
                  ? ['html', 'htm', 'zip']
                  : kind === 'image'
                    ? ['svg', 'png', 'jpg', 'jpeg', 'gif', 'webp']
                    : ['mp4', 'webm']
            }
          ]
    }
    const picked = focused ? await showOpenDialog(focused, opts) : await showOpenDialog(opts)
    if (picked.canceled || !picked.filePaths[0]) return null
    return await this.uploadAttachmentPath(courseId, picked.filePaths[0], kind)
  }

  async writeAssetBundle(
    courseId: string,
    kind: 'image' | 'visualization',
    entry: string,
    rawFiles: Array<{ path: string; content: string }>
  ): Promise<AttachmentUpload> {
    if (kind !== 'image' && kind !== 'visualization') {
      throw new Error('Choose image or visualization.')
    }
    if (!Array.isArray(rawFiles) || !rawFiles.length || rawFiles.length > 100) {
      throw new Error('Supply 1–100 text files.')
    }
    const seen = new Set<string>()
    let bytes = 0
    for (const file of rawFiles) {
      const p = requiredString(file.path, 'path')
      if (typeof file.content !== 'string' || file.content.includes('\0')) {
        throw new Error('Asset content must be UTF-8 text without null bytes.')
      }
      bytes += Buffer.byteLength(file.content)
      const verdict = classifyEntry(p, { size: Buffer.byteLength(file.content), isSymlink: false })
      if (
        verdict.kind !== 'file' ||
        !['.html', '.htm', '.css', '.js', '.mjs', '.json', '.map', '.svg', '.txt', '.md'].includes(
          path.extname(p).toLowerCase()
        )
      ) {
        throw new Error('Invalid text asset path or extension.')
      }
      if (seen.has(p) || [...seen].some((s) => s.startsWith(`${p}/`) || p.startsWith(`${s}/`))) {
        throw new Error('Duplicate or conflicting asset paths.')
      }
      seen.add(p)
    }
    if (bytes > 1024 * 1024) {
      throw new Error('A generated bundle may contain at most 1 MiB of text.')
    }
    if (
      !seen.has(entry) ||
      (kind === 'image' ? rawFiles.length !== 1 || !entry.endsWith('.svg') : !/\.html?$/i.test(entry))
    ) {
      throw new Error('Supply the SVG or HTML entry file.')
    }

    const staging = mkdtempSync(path.join(tmpdir(), 'piframe-creator-gen-'))
    try {
      for (const file of rawFiles) {
        const dest = path.join(staging, file.path)
        mkdirSync(path.dirname(dest), { recursive: true })
        writeFileSync(dest, file.content, { flag: 'wx' })
      }
      return await this.uploadAttachmentPath(
        courseId,
        kind === 'image' ? path.join(staging, entry) : staging,
        kind,
        entry
      )
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  }

  async importImageFromUrl(
    courseId: string,
    imageUrl: string,
    rawAttribution: unknown,
    signal?: AbortSignal
  ): Promise<AttachmentUpload> {
    const attribution = parseImageAttribution(rawAttribution)
    if (!attribution.license) {
      throw new Error(
        'Verify reusable terms on the original source and supply the license or public-domain designation before importing.'
      )
    }
    const bytes = await downloadImage(imageUrl, signal)
    signal?.throwIfAborted()
    const { extension } = validateImageHeader(bytes)
    const staging = mkdtempSync(path.join(tmpdir(), 'piframe-creator-img-'))
    try {
      const file = path.join(staging, `image.${extension}`)
      writeFileSync(file, bytes, { flag: 'wx' })
      signal?.throwIfAborted()
      return await this.uploadAttachmentPath(courseId, file, 'image', undefined, {
        attribution,
        image_url: imageUrl
      })
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  }

  async exportCourseZip(courseId: string, destinationPath?: string): Promise<ExportZipResult> {
    const doc = this.readSavedDocument(courseId)
    if (!doc || !doc.manifest) {
      throw new Error('Save the course before exporting it.')
    }
    return exportPortableCourseZip({
      document: { ...doc, attachments: this.deriveAttachments(courseId, doc) },
      packageDir: coursePackageDir(this.projectPath, courseId),
      enumeratePackageFiles: (root) => this.enumerateFiles(root),
      destinationPath
    })
  }

  // ===========================================================================
  // Live Pi Authoring Tool Execution
  // ===========================================================================

  private resolveTargetCourseId(args: Record<string, unknown>): string {
    if (typeof args.course_id === 'string' && args.course_id.trim()) {
      return args.course_id.trim()
    }
    if (this.activeView.kind === 'editor' || this.activeView.kind === 'overview') {
      return this.activeView.courseId
    }
    throw new Error(
      'No active course selected. Pass course_id (from course_creator_list_courses) or create a course first with course_creator_create_course.'
    )
  }

  async runAuthoringTool(
    toolName: string,
    rawArgs: unknown,
    signal?: AbortSignal
  ): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
    let mutatingCourseId: string | null = null
    try {
      if (signal?.aborted) throw new Error('Authoring stopped.')
      const args = rawArgs && typeof rawArgs === 'object' ? asRecord(rawArgs) : {}

      // Stateless / discovery tools that don't require an existing courseId
      if (toolName === 'course_creator_get_active_context') {
        const view = this.activeView
        const courses = this.listCourses()
        if (view.kind === 'editor') {
          try {
            const { document, draft } = this.getAuthoringCourse(view.courseId)
            const ctx = authoringContext(draft.manifest, view.target, draft.draftVersion)
            return {
              ok: true,
              result: {
                activeView: view,
                courseId: view.courseId,
                revision: document.revision,
                unsaved: draft.dirty || !document.manifest,
                neverSaved: !document.manifest,
                ...ctx,
                createdCourseCount: courses.length
              }
            }
          } catch {
            // Fall through to summary if active course was deleted.
          }
        }
        if (view.kind === 'overview') {
          const overview = this.getCourseOverview(view.courseId)
          return {
            ok: true,
            result: {
              activeView: view,
              courseId: view.courseId,
              overview: overview
                ? {
                    title: overview.title,
                    slug: overview.slug,
                    version: overview.version,
                    lessonCount: overview.lessonCount,
                    projectCount: overview.projectCount
                  }
                : null,
              createdCourseCount: courses.length
            }
          }
        }
        return {
          ok: true,
          result: {
            activeView: view,
            courses: courses.map((c) => ({
              course_id: c.courseId,
              title: c.title,
              slug: c.slug,
              version: c.version,
              lessons: c.lessonCount,
              projects: c.projectCount,
              has_unsaved_draft: Boolean(c.hasUnsavedDraft)
            }))
          }
        }
      }

      if (toolName === 'course_creator_list_courses') {
        const saved = this.listCourses().map((c) => ({
          course_id: c.courseId,
          title: c.title,
          slug: c.slug,
          version: c.version,
          subject: c.subject,
          difficulty: c.difficulty,
          lessons: c.lessonCount,
          projects: c.projectCount,
          has_unsaved_draft: Boolean(c.hasUnsavedDraft)
        }))
        const unsavedNew = [...this.sessions.values()]
          .filter((s) => s.isNew)
          .map((s) => ({
            course_id: s.courseId,
            title: s.manifest.title,
            slug: s.manifest.slug,
            version: s.manifest.version,
            lessons: s.manifest.modules.reduce(
              (n, m) => n + (m.type === 'project' ? 0 : m.lessons.length),
              0
            ),
            projects: s.manifest.modules.filter((m) => m.type === 'project').length,
            has_unsaved_draft: true,
            unsaved_new: true
          }))
        return { ok: true, result: { courses: [...unsavedNew, ...saved] } }
      }

      if (toolName === 'course_creator_get_format') {
        if (
          args.section !== undefined &&
          args.section !== 'format' &&
          args.section !== 'schema'
        ) {
          throw new Error('Choose format or schema.')
        }
        const fileName = args.section === 'schema' ? 'course-schema.json' : 'course-format.md'
        const text = readFileSync(path.join(this.specDir, fileName), 'utf8')
        if (args.topic !== undefined && typeof args.topic !== 'string') {
          throw new Error('Use a section heading or schema key.')
        }
        if (args.section === 'schema') {
          const schema = JSON.parse(text) as Record<string, unknown>
          if (args.topic === undefined && args.offset === undefined) {
            return {
              ok: true,
              result: {
                sections: Object.keys(schema),
                note: 'Supply topic to read a schema key, or offset to read the entire schema.'
              }
            }
          }
          if (args.topic !== undefined) {
            if (!Object.hasOwn(schema, args.topic)) throw new Error('Unknown schema key.')
            return { ok: true, result: pageText(JSON.stringify(schema[args.topic]), args.offset) }
          }
          return { ok: true, result: pageText(text, args.offset) }
        }
        const headings = [...text.matchAll(/^#{1,6} (.+)$/gm)]
        if (args.topic === undefined && args.offset === undefined) {
          return {
            ok: true,
            result: {
              sections: headings.map((h) => h[1]),
              note: 'Supply topic to read a section, or offset to read the entire format.'
            }
          }
        }
        if (args.topic !== undefined) {
          const matches = headings.filter((h) =>
            h[1]!.toLowerCase().includes(String(args.topic).toLowerCase())
          )
          if (matches.length !== 1) {
            throw new Error('Choose a unique heading from the format sections.')
          }
          const heading = matches[0]!
          const at = headings.indexOf(heading)
          const level = heading[0].indexOf(' ')
          const end =
            headings.slice(at + 1).find((h) => h[0].indexOf(' ') <= level)?.index ?? text.length
          return { ok: true, result: pageText(text.slice(heading.index, end), args.offset) }
        }
        return { ok: true, result: pageText(text, args.offset) }
      }

      if (toolName === 'course_creator_create_course') {
        const initial: Partial<CourseManifest> = {}
        if (typeof args.title === 'string' && args.title.trim()) initial.title = args.title.trim()
        if (typeof args.slug === 'string' && args.slug.trim()) initial.slug = args.slug.trim()
        if (typeof args.version === 'string' && args.version.trim()) {
          if (!isVersion(args.version.trim())) {
            throw new Error('Version must be MAJOR.MINOR.PATCH, such as 0.1.0.')
          }
          initial.version = args.version.trim()
        }
        if (typeof args.description === 'string') initial.description = args.description
        if (typeof args.author === 'string') initial.author = args.author
        if (typeof args.subject === 'string') initial.subject = args.subject
        if (
          args.difficulty === 'beginner' ||
          args.difficulty === 'intermediate' ||
          args.difficulty === 'advanced'
        ) {
          initial.difficulty = args.difficulty
        }
        if (typeof args.estimated_hours === 'number') initial.estimated_hours = args.estimated_hours
        if (Array.isArray(args.prerequisites)) initial.prerequisites = args.prerequisites.map(String)
        if (Array.isArray(args.tags)) initial.tags = args.tags.map(String)
        if (args.notebook && typeof args.notebook === 'object') {
          initial.notebook = args.notebook as CourseManifest['notebook']
        }

        const created = this.createCourse(initial)
        this.callbacks.onOpenCourse?.(created.document.courseId)
        logCreatorActivity(this.projectPath, {
          actor: 'agent',
          action: 'course_created',
          entityType: 'course',
          entityId: created.document.courseId,
          entityTitle: created.draft.manifest.title,
          summary: `Created course "${created.draft.manifest.title}"`,
          details: {
            slug: created.draft.manifest.slug,
            version: created.draft.manifest.version
          }
        })
        return {
          ok: true,
          result: {
            course_id: created.document.courseId,
            draftVersion: created.draft.draftVersion,
            course: authoringManifest(created.draft.manifest)
          }
        }
      }

      // Course-scoped tools
      const courseId = this.resolveTargetCourseId(args)
      const isMutating = [
        'course_creator_set_course',
        'course_creator_update_element',
        'course_creator_add_element',
        'course_creator_move_element',
        'course_creator_duplicate_element',
        'course_creator_delete_element',
        'course_creator_write_asset_bundle',
        'course_creator_import_image',
        'course_creator_save_course'
      ].includes(toolName)

      if (isMutating) {
        mutatingCourseId = courseId
        this.callbacks.onRunStateChanged?.(courseId, true)
      }

      const { document, draft } = this.getAuthoringCourse(courseId)
      const previous = draft.manifest
      const authored = authoringManifest(previous)
      const previousNodeById = new Map(courseNodes(previous).map((n) => [n.id, n]))
      let next: CourseManifest | undefined
      let result: unknown
      let pendingLog: {
        action: CreatorLogAction
        entityType: CreatorLogEntityType
        entityId: string
        entityTitle: string
        summary: string
        details?: Record<string, unknown>
      } | null = null

      switch (toolName) {
        case 'course_creator_list_elements': {
          const cursor = args.cursor ?? 0
          if (typeof cursor !== 'number' || !Number.isSafeInteger(cursor) || cursor < 0) {
            throw new Error('Invalid cursor.')
          }
          if (args.draft_version !== undefined && args.draft_version !== draft.draftVersion) {
            throw new Error('The draft changed; restart listing at cursor 0.')
          }
          const nodes = courseNodes(previous)
          if (args.parent_ref !== undefined && !nodes.some((n) => n.id === args.parent_ref)) {
            throw new Error('That parent ref no longer exists.')
          }
          const all = nodes.filter(
            (n) => args.parent_ref === undefined || n.parentId === args.parent_ref
          )
          const elements = all.slice(cursor, cursor + 20).map((n) => ({
            ref: n.id,
            parent: n.parentId,
            kind: n.kind,
            label: n.label.slice(0, 160)
          }))
          result = {
            course_id: courseId,
            draftVersion: draft.draftVersion,
            elements,
            nextCursor: cursor + elements.length < all.length ? cursor + elements.length : null
          }
          break
        }

        case 'course_creator_read_course': {
          const value =
            args.ref === undefined
              ? args.full === true
                ? authored
                : {
                    ...authored,
                    modules: authored.modules.map((m) => ({
                      ref: (m as unknown as { ref: string }).ref,
                      slug: m.slug,
                      title: m.title,
                      type: m.type ?? 'lessons',
                      ...(m.type === 'project'
                        ? {}
                        : {
                            lessons: m.lessons.map((l) => ({
                              ref: (l as unknown as { ref: string }).ref,
                              slug: l.slug,
                              title: l.title,
                              blocks: l.blocks.map((b) => ({
                                ref: (b as unknown as { ref: string }).ref,
                                slug: b.slug,
                                type: b.type
                              })),
                              flashcards: l.flashcards?.map((card) => ({
                                ref: (card as unknown as { ref: string }).ref,
                                id: card.id,
                                question: card.question,
                                kind: 'flashcard'
                              }))
                            }))
                          })
                    }))
                  }
              : findRef(authored, requiredString(args.ref, 'ref'))
          if (!value) throw new Error('That ref no longer exists. Read the latest course outline.')
          const serialized = JSON.stringify(value)
          result =
            serialized.length <= PAGE_CHARS && args.offset === undefined
              ? { course_id: courseId, draftVersion: draft.draftVersion, course: value }
              : {
                  course_id: courseId,
                  draftVersion: draft.draftVersion,
                  ...pageText(serialized, args.offset)
                }
          break
        }

        case 'course_creator_set_course': {
          next = parseAuthoringManifest(args.course, previous)
          pendingLog = {
            action: 'course_replaced',
            entityType: 'course',
            entityId: courseId,
            entityTitle: next.title,
            summary: `Replaced draft of "${next.title}" (${next.modules.length} module${next.modules.length === 1 ? '' : 's'})`,
            details: { courseId, moduleCount: next.modules.length }
          }
          break
        }

        case 'course_creator_update_element': {
          const fields = asRecord(args.fields)
          if ('ref' in fields || 'nodeId' in fields) {
            throw new Error('An edit cannot change an element identity.')
          }
          let targetEntityType: CreatorLogEntityType = 'course'
          let targetEntityId = courseId
          let targetEntityTitle = previous.title
          if (args.ref === undefined) {
            Object.assign(authored, fields)
            if (typeof fields.title === 'string' && fields.title.trim()) {
              targetEntityTitle = fields.title.trim()
            }
          } else {
            const ref = requiredString(args.ref, 'ref')
            const element = findRef(authored, ref)
            if (!element) throw new Error('That ref no longer exists.')
            if (
              element.type === 'image' &&
              fields.src !== undefined &&
              fields.src !== element.src &&
              !('attribution' in fields)
            ) {
              delete element.attribution
            }
            Object.assign(element, fields)
            const prevNode = previousNodeById.get(ref)
            targetEntityType = mapNodeKindToEntityType(prevNode?.kind ?? String(element.type ?? ''))
            targetEntityId = ref
            targetEntityTitle = snippetForSummary(
              String(fields.title ?? prevNode?.label ?? element.title ?? element.slug ?? ref)
            )
          }
          next = parseAuthoringManifest(authored, previous)
          const updatedFields = Object.keys(fields)
          pendingLog = {
            action: 'element_updated',
            entityType: targetEntityType,
            entityId: targetEntityId,
            entityTitle: targetEntityTitle,
            summary: `Updated ${targetEntityType} "${targetEntityTitle}" (${updatedFields.join(', ')})`,
            details: { courseId, updatedFields }
          }
          break
        }

        case 'course_creator_add_element': {
          const element = asRecord(args.element)
          let siblings: unknown[] = authored.modules
          if (args.parent_ref !== undefined) {
            const parent = findRef(authored, requiredString(args.parent_ref, 'parent_ref'))
            if (!parent) throw new Error('That parent no longer exists.')
            if (
              args.collection !== undefined &&
              args.collection !== 'blocks' &&
              args.collection !== 'flashcards'
            ) {
              throw new Error('Choose blocks or flashcards.')
            }
            if (args.collection === 'flashcards') {
              if (!Array.isArray(parent.blocks)) throw new Error('Flashcards require a lesson parent.')
              siblings = (parent.flashcards ??= []) as unknown[]
            } else {
              siblings = Array.isArray(parent.lessons)
                ? parent.lessons
                : Array.isArray(parent.blocks)
                  ? parent.blocks
                  : []
            }
            if (!Array.isArray(parent.lessons) && !Array.isArray(parent.blocks)) {
              throw new Error('Elements can be added only under lesson modules or lessons.')
            }
          }
          Object.assign(authored, currentFormat(authored))
          siblings.splice(destIndex(args.index, siblings.length), 0, element)
          next = parseAuthoringManifest(authored, previous)
          const addedTitle = snippetForSummary(
            String(element.title ?? element.question ?? element.slug ?? element.type ?? 'element')
          )
          pendingLog = {
            action: 'element_added',
            entityType:
              args.collection === 'flashcards'
                ? 'flashcard'
                : mapNodeKindToEntityType(
                    typeof element.type === 'string'
                      ? element.type
                      : args.parent_ref === undefined
                        ? 'module'
                        : Array.isArray(element.blocks)
                          ? 'lesson'
                          : 'block'
                  ),
            entityId: courseId,
            entityTitle: addedTitle,
            summary: `Added ${args.collection === 'flashcards' ? 'flashcard' : String(element.type ?? (args.parent_ref === undefined ? 'module' : 'element'))} "${addedTitle}" to "${next.title}"`,
            details: {
              courseId,
              ...(typeof args.parent_ref === 'string' ? { parentRef: args.parent_ref } : {}),
              ...(typeof args.collection === 'string' ? { collection: args.collection } : {})
            }
          }
          break
        }

        case 'course_creator_delete_element': {
          const ref = requiredString(args.ref, 'ref')
          if (!locateElement(previous, ref)) {
            throw new Error('That outline element no longer exists.')
          }
          const prevNode = previousNodeById.get(ref)
          const delType = mapNodeKindToEntityType(prevNode?.kind)
          const delTitle = snippetForSummary(prevNode?.label ?? ref)
          next = deleteElement(previous, ref)
          pendingLog = {
            action: 'element_deleted',
            entityType: delType,
            entityId: ref,
            entityTitle: delTitle,
            summary: `Deleted ${delType} "${delTitle}" from "${previous.title}"`,
            details: { courseId }
          }
          break
        }

        case 'course_creator_duplicate_element': {
          const ref = requiredString(args.ref, 'ref')
          if (!locateElement(previous, ref)) {
            throw new Error('That outline element no longer exists.')
          }
          const prevNode = previousNodeById.get(ref)
          const dupType = mapNodeKindToEntityType(prevNode?.kind)
          const dupTitle = snippetForSummary(prevNode?.label ?? ref)
          const copied = copyElement(previous, ref, newDraftRef)
          next = copied.manifest
          result = { ref: copied.id }
          pendingLog = {
            action: 'element_duplicated',
            entityType: dupType,
            entityId: copied.id,
            entityTitle: dupTitle,
            summary: `Duplicated ${dupType} "${dupTitle}" in "${previous.title}"`,
            details: { courseId, sourceRef: ref }
          }
          break
        }

        case 'course_creator_move_element': {
          next = structuredClone(previous)
          const ref = requiredString(args.ref, 'ref')
          const location = locateElement(next, ref)
          if (!location) throw new Error('That outline element no longer exists.')
          let siblings = next.modules as unknown[]
          if (args.parent_ref !== undefined) {
            const parent = locateElement(next, requiredString(args.parent_ref, 'parent_ref'))
            const validMove =
              parent &&
              ((location.kind === 'lesson' &&
                parent.kind === 'module' &&
                'lessons' in parent.element &&
                parent.element.type !== 'project') ||
                (['block', 'flashcard'].includes(location.kind) && parent.kind === 'lesson'))
            if (!validMove) throw new Error('Invalid destination for this element type.')
            if (location.kind === 'flashcard') {
              const lesson = parent.element as Lesson
              if (parent.element.nodeId !== location.parentId) {
                throw new Error(
                  'Flashcards are bound to their lesson. Create a new card in the other lesson and delete this one.'
                )
              }
              siblings = lesson.flashcards ??= []
            } else {
              siblings =
                'lessons' in parent.element
                  ? parent.element.lessons!
                  : (parent.element as { blocks: unknown[] }).blocks
            }
          } else if (location.kind !== 'module') {
            throw new Error('A lesson or block requires a parent_ref.')
          }
          const same = siblings === location.siblings
          const destination = destIndex(args.index, siblings.length - (same ? 1 : 0))
          const [element] = location.siblings.splice(location.index, 1)
          siblings.splice(destination, 0, element!)
          const prevNode = previousNodeById.get(ref)
          const mvType = mapNodeKindToEntityType(prevNode?.kind ?? location.kind)
          const mvTitle = snippetForSummary(prevNode?.label ?? ref)
          pendingLog = {
            action: 'element_moved',
            entityType: mvType,
            entityId: ref,
            entityTitle: mvTitle,
            summary: `Moved ${mvType} "${mvTitle}" to index ${destination}`,
            details: {
              courseId,
              index: destination,
              ...(typeof args.parent_ref === 'string' ? { parentRef: args.parent_ref } : {})
            }
          }
          break
        }

        case 'course_creator_validate_course': {
          result = { course_id: courseId, ...this.previewCourseSave(courseId) }
          break
        }

        case 'course_creator_save_course': {
          const preview = this.previewCourseSave(courseId)
          if (preview.errors.length > 0) {
            return {
              ok: false,
              error: `Course validation failed:\n${preview.errors.join('\n')}`
            }
          }
          // For new courses or non-destructive edits (no saved learner progress/elements deleted), save directly.
          const hasSavedDeletions =
            preview.deleted.length > 0 &&
            (preview.affectedProgressItems > 0 || preview.workspaces > 0 || Boolean(document.manifest))
          if (hasSavedDeletions) {
            return {
              ok: false,
              error: `This save would delete ${preview.deleted.length} existing element(s). Please ask the user to review the changes and click Save in Course Creator to confirm deletion.`
            }
          }
          const saved = await this.saveCourse(
            courseId,
            document.revision,
            draft.draftVersion,
            true
          )
          if (saved.status !== 'ok') {
            return {
              ok: false,
              error:
                saved.status === 'invalid'
                  ? saved.errors.join('\n')
                  : 'The course changed concurrently. Read the latest course and try again.'
            }
          }
          result = {
            course_id: courseId,
            saved: true,
            revision: saved.revision,
            version: draft.manifest.version,
            title: draft.manifest.title
          }
          logCreatorActivity(this.projectPath, {
            actor: 'agent',
            action: 'course_saved',
            entityType: 'course',
            entityId: courseId,
            entityTitle: draft.manifest.title,
            summary: `Saved course "${draft.manifest.title}" (rev ${saved.revision}${draft.manifest.version ? `, v${draft.manifest.version}` : ''})`,
            details: {
              revision: saved.revision,
              ...(draft.manifest.version ? { version: draft.manifest.version } : {})
            }
          })
          break
        }

        case 'course_creator_list_assets': {
          const start = args.offset ?? 0
          if (typeof start !== 'number' || !Number.isInteger(start) || start < 0) {
            throw new Error('Invalid offset.')
          }
          const credits = imageCreditsByPath(previous)
          const attachments = document.attachments ?? []
          result = {
            course_id: courseId,
            attachments: attachments.slice(start, start + 30).map((a) => ({
              ...a,
              ...(credits.has(a.entry) ? { attribution: credits.get(a.entry) } : {})
            })),
            nextOffset: start + 30 < attachments.length ? start + 30 : null
          }
          break
        }

        case 'course_creator_read_asset': {
          const assetPath = requiredString(args.path, 'path')
          const attachments = document.attachments ?? []
          if (!attachments.some((a) => a.files.includes(assetPath))) {
            throw new Error('That asset is not registered to this course.')
          }
          const file = resolveInside(coursePackageDir(this.projectPath, courseId), assetPath)
          if (
            !file ||
            !statSync(file).isFile() ||
            statSync(file).size > 1024 * 1024 ||
            !/\.(html?|css|js|mjs|json|svg|md|txt|map)$/i.test(assetPath)
          ) {
            throw new Error('Only text assets up to 1 MiB can be read.')
          }
          result = pageText(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file)), args.offset)
          break
        }

        case 'course_creator_import_image': {
          const imageUrl = requiredString(args.image_url, 'image_url', 2048)
          const upload = await this.importImageFromUrl(courseId, imageUrl, args.attribution, signal)
          result = upload.attachment
          logCreatorActivity(this.projectPath, {
            actor: 'agent',
            action: 'image_imported',
            entityType: 'asset',
            entityId: upload.attachment.id,
            entityTitle: upload.attachment.entry,
            summary: `Imported image "${upload.attachment.entry}" into "${previous.title}"`,
            details: {
              courseId,
              imageUrl,
              ...(upload.attachment.attribution?.license
                ? { license: upload.attachment.attribution.license }
                : {})
            }
          })
          break
        }

        case 'course_creator_write_asset_bundle': {
          const kind = args.kind as 'image' | 'visualization'
          const entry = requiredString(args.entry, 'entry')
          const files = Array.isArray(args.files)
            ? (args.files as Array<{ path: string; content: string }>)
            : []
          const upload = await this.writeAssetBundle(courseId, kind, entry, files)
          result = upload.attachment
          logCreatorActivity(this.projectPath, {
            actor: 'agent',
            action: 'asset_written',
            entityType: 'asset',
            entityId: upload.attachment.id,
            entityTitle: upload.attachment.entry,
            summary: `Wrote ${kind} asset "${upload.attachment.entry}" in "${previous.title}"`,
            details: { courseId, kind, fileCount: upload.attachment.files.length }
          })
          break
        }

        default:
          throw new Error(`Unknown course creator tool: ${toolName}`)
      }

      if (next) {
        const previousCredits = imageCreditsByPath(previous)
        const attachments = document.attachments ?? []
        for (const mod of next.modules) {
          if (mod.type === 'project') continue
          for (const lesson of mod.lessons) {
            for (const block of lesson.blocks) {
              if (block.type === 'image') {
                const credit =
                  previousCredits.get(block.src) ??
                  attachments.find((a) => a.entry === block.src)?.attribution
                const old = block.nodeId ? locateElement(previous, block.nodeId)?.element : undefined
                if (
                  !block.attribution &&
                  credit &&
                  (!old || !('src' in old) || old.src !== block.src)
                ) {
                  block.attribution = structuredClone(credit)
                }
                if (block.attribution) {
                  parseImageAttribution(block.attribution)
                  Object.assign(next, currentFormat(next))
                }
              }
            }
          }
        }
        if (signal?.aborted) throw new Error('Authoring stopped.')
        const saved = this.saveDraft(courseId, next, document.revision, draft.draftVersion)
        if ('status' in saved) {
          throw new Error('The draft changed. Read it again before applying this edit.')
        }
        this.callbacks.onDraftChanged?.(courseId, this.getAuthoringCourse(courseId))
        const oldRefs = new Set(courseNodes(previous).map((n) => n.id))
        const created = courseNodes(next).filter((n) => !oldRefs.has(n.id))
        if (pendingLog) {
          const firstCreated = pendingLog.action === 'element_added' ? created[0] : undefined
          logCreatorActivity(this.projectPath, {
            actor: 'agent',
            action: pendingLog.action,
            entityType: firstCreated ? mapNodeKindToEntityType(firstCreated.kind) : pendingLog.entityType,
            entityId: firstCreated ? firstCreated.id : pendingLog.entityId,
            entityTitle: pendingLog.entityTitle,
            summary: pendingLog.summary,
            details: {
              ...pendingLog.details,
              draftVersion: saved.draftVersion,
              ...(created.length > 0 ? { createdCount: created.length } : {})
            }
          })
        }
        result = {
          ...(result && typeof result === 'object' ? (result as object) : {}),
          course_id: courseId,
          operation: toolName,
          draftVersion: saved.draftVersion,
          ...(typeof args.ref === 'string' ? { affectedRef: args.ref } : {}),
          ...(typeof args.parent_ref === 'string' ? { parentRef: args.parent_ref } : {}),
          created: created.slice(0, 10).map((n) => ({
            ref: n.id,
            parent: n.parentId,
            kind: n.kind
          })),
          createdCount: created.length,
          ...(created.length > 10
            ? { more: 'Use course_creator_list_elements to discover remaining refs.' }
            : {})
        }
      }

      return { ok: true, result }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    } finally {
      if (mutatingCourseId) {
        this.callbacks.onRunStateChanged?.(mutatingCourseId, false)
      }
    }
  }

  dispose(): void {
    for (const [courseId, session] of [...this.sessions.entries()]) {
      if (session.isNew) {
        try {
          this.discardDraft(courseId)
        } catch {
          // Best-effort cleanup of unsaved placeholder dirs.
        }
      }
    }
    this.sessions.clear()
  }
}

export function isUuid(id: string): boolean {
  return UUID.test(id)
}
