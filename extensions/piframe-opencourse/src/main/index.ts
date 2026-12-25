/**
 * `piframe.main` backend entry for `piframe-opencourse`.
 *
 * Registers all RPC handlers for Courses, Documents, FSRS Flashcards, Python
 * Notebooks / Lesson Cells, Exercise Workbench, Course Projects, Existing
 * Python 3 Environment discovery/selection, and Active Learner Context.
 * Zero database: domain data lives under `<vault>/.pi/piframe-extension-data/piframe-opencourse/`,
 * the generated viz-bridge under `<vault>/.piframe/extension-data/piframe-opencourse/`, and Python env config under
 * `<vault>/.piframe/extension-settings/piframe-opencourse.json`.
 */
import path from 'node:path'
import {
  EVENT_COURSES_CHANGED,
  EVENT_DOCUMENTS_CHANGED,
  EVENT_ENV_CHANGED,
  EVENT_NAVIGATE,
  EVENT_NOTEBOOK,
  EVENT_REVIEW_CHANGED,
  EVENT_RUN_DATA,
  EXTENSION_ID,
  OPENCOURSE_REL_ROOT,
  type ActiveOpenCourseView,
  type CellRunRequest,
  type CellTarget,
  type ExerciseTarget,
  type OpenCourseNavigationTarget,
  type PiframeMainContext,
  type ProjectTarget,
  type ReviewCount,
  type ReviewRating,
  type ReviewTarget
} from '../shared/types'
import { CourseService } from './course-service'
import { DocumentService } from './document-service'
import { OpenCourseEnvStore } from './env-store'
import { ExerciseService } from './exercise-service'
import { NotebookService } from './notebook-service'
import { ProjectService } from './project-service'
import { discoverPythonEnvironments, validatePythonInterpreter } from './python-env'
import { ReviewService } from './review-service'

export interface OpenCourseHostHook {
  vaultPath: string
  getActiveView: () => ActiveOpenCourseView
  notifyReviewChanged: (target: ReviewTarget) => void
  notifyCoursesChanged: () => void
  prepareCourseMutation: (courseId: string) => Promise<void>
}

declare global {
  // eslint-disable-next-line no-var
  var __PIFRAME_OPENCOURSE__: OpenCourseHostHook | undefined
}

function asRecord(params: unknown): Record<string, unknown> {
  if (typeof params === 'object' && params !== null && !Array.isArray(params)) {
    return params as Record<string, unknown>
  }
  return {}
}

function requireString(obj: Record<string, unknown>, field: string): string {
  const val = obj[field]
  if (typeof val !== 'string' || !val.trim()) {
    throw new Error(`Missing or invalid '${field}' parameter.`)
  }
  return val
}

function normalizeBytes(input: unknown): Uint8Array {
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) {
    const view = input as ArrayBufferView
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  }
  if (Array.isArray(input)) {
    return Uint8Array.from(input as number[])
  }
  throw new Error('Expected Uint8Array or ArrayBuffer payload.')
}

export function activate(ctx: PiframeMainContext): () => Promise<void> {
  const vaultPath = ctx.vaultPath
  if (!vaultPath) {
    // Vault not yet opened; register a friendly error handler on basic calls.
    ctx.registerRpc('courses.list', () => [])
    ctx.registerRpc('documents.list', () => [])
    ctx.registerRpc('env.discover', async () => discoverPythonEnvironments())
    ctx.registerRpc('opencourse.consumePendingNavigation', () => null)
    return async () => {}
  }

  let pendingNavigation: OpenCourseNavigationTarget | null = null
  ctx.registerRpc('opencourse.consumePendingNavigation', () => {
    const next = pendingNavigation
    pendingNavigation = null
    return next
  })

  const resolveNavigationTarget = (
    kind: string,
    rawReference: string
  ): { target: OpenCourseNavigationTarget } | { error: string } => {
    const normalized = rawReference.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
    if (!normalized) {
      return { error: 'Missing or empty reference.' }
    }
    if (kind === 'course') {
      const prefix = `${OPENCOURSE_REL_ROOT}/courses/`
      const courseId = normalized.startsWith(prefix) ? normalized.slice(prefix.length) : normalized
      if (!courseId || courseId.includes('/') || courseId === '.' || courseId === '..') {
        return { error: `Invalid course reference '${rawReference}'.` }
      }
      return { target: { kind: 'course', courseId } }
    }
    if (kind === 'document') {
      const prefix = `${OPENCOURSE_REL_ROOT}/documents/`
      let docId = normalized.startsWith(prefix) ? normalized.slice(prefix.length) : normalized
      if (docId.endsWith('/document.pdf')) {
        docId = docId.slice(0, -'/document.pdf'.length)
      }
      if (!docId || docId.includes('/') || docId === '.' || docId === '..') {
        return { error: `Invalid document reference '${rawReference}'.` }
      }
      return { target: { kind: 'documentOverview', documentId: docId } }
    }
    return { error: `Unsupported association kind '${kind}'.` }
  }

  const handleOpenAssociation = (params: unknown) => {
    const rec = asRecord(params)
    const kind = typeof rec.kind === 'string' ? rec.kind : ''
    const reference = typeof rec.reference === 'string' ? rec.reference : ''
    const resolved = resolveNavigationTarget(kind, reference)
    if ('error' in resolved) {
      return { handled: false, reason: resolved.error }
    }
    pendingNavigation = resolved.target
    ctx.emit(EVENT_NAVIGATE, resolved.target)
    return {
      workspace: {
        extensionId: EXTENSION_ID,
        workspaceId: 'opencourse'
      }
    }
  }

  const unregisterOpener = ctx.services?.register(`organizer.opener.${EXTENSION_ID}`, {
    open: handleOpenAssociation
  })

  const workerPath = path.join(ctx.extensionDir, 'resources', 'worker.py')
  const pdfWorkerPath = path.join(ctx.extensionDir, 'dist', 'piframe', 'document-worker.mjs')

  const envStore = new OpenCourseEnvStore(vaultPath, ctx.settings)
  let activeView: ActiveOpenCourseView = { kind: 'library' }

  let notebooks!: NotebookService
  let exercises!: ExerciseService
  let reviews!: ReviewService

  const courses = new CourseService(vaultPath, {
    onCoursesChanged: () => ctx.emit(EVENT_COURSES_CHANGED),
    beforeRemoveCourse: async (courseId) => {
      reviews.invalidateTarget(courseId)
      await exercises.stopCourse(courseId)
      await notebooks.stopCourse(courseId)
      envStore.clearCourse(courseId)
    }
  })

  notebooks = new NotebookService({
    vaultPath,
    workerPath,
    courses,
    envStore,
    onEvent: (event) => ctx.emit(EVENT_NOTEBOOK, event)
  })

  exercises = new ExerciseService({
    vaultPath,
    courses,
    notebooks,
    onRunData: (event) => ctx.emit(EVENT_RUN_DATA, event)
  })

  const projects = new ProjectService(vaultPath, courses)

  const documents = new DocumentService({
    vaultPath,
    workerScriptPath: pdfWorkerPath,
    onChanged: (documentId) => ctx.emit(EVENT_DOCUMENTS_CHANGED, { documentId })
  })

  reviews = new ReviewService({
    vaultPath,
    courses,
    documents,
    onReviewChanged: (target) => ctx.emit(EVENT_REVIEW_CHANGED, target)
  })

  const unregisterProvider = ctx.services?.register(`organizer.provider.${EXTENSION_ID}`, {
    describe: () => ({ label: 'OpenCourse' }),
    listAssociations: () => {
      const courseItems = courses
        .listCourses()
        .filter((course) => !course.error)
        .map((course) => ({
          kind: 'course',
          name: course.title,
          reference: `${OPENCOURSE_REL_ROOT}/courses/${course.courseId}`
        }))
      const documentItems = documents.listDocuments().map((doc) => ({
        kind: 'document',
        name: doc.title,
        reference: `${OPENCOURSE_REL_ROOT}/documents/${doc.id}`
      }))
      return [...courseItems, ...documentItems]
    },
    open: handleOpenAssociation
  })

  const hook: OpenCourseHostHook = {
    vaultPath,
    getActiveView: () => activeView,
    notifyReviewChanged: (target) => ctx.emit(EVENT_REVIEW_CHANGED, target),
    notifyCoursesChanged: () => ctx.emit(EVENT_COURSES_CHANGED),
    prepareCourseMutation: async (courseId: string) => {
      reviews.invalidateTarget(courseId)
      await exercises.stopCourse(courseId)
      await notebooks.stopCourse(courseId)
    }
  }
  globalThis.__PIFRAME_OPENCOURSE__ = hook

  // --- Context / Pi Awareness ---
  ctx.registerRpc('context.setActiveView', (params) => {
    const view = params as ActiveOpenCourseView
    if (view && typeof view === 'object' && typeof view.kind === 'string') {
      activeView = view
    }
    return { ok: true }
  })

  // --- Courses & Progress ---
  ctx.registerRpc('courses.list', () => courses.listCourses())
  ctx.registerRpc('courses.get', (params) => {
    const p = asRecord(params)
    return courses.getCourseView(requireString(p, 'courseId'))
  })
  ctx.registerRpc('courses.importBytes', async (params) => {
    const p = asRecord(params)
    return courses.importCourseBytes(normalizeBytes(p.bytes))
  })
  ctx.registerRpc('courses.importFile', async (params) => {
    const p = asRecord(params)
    return courses.importCourseFile(requireString(p, 'zipPath'))
  })
  ctx.registerRpc('courses.remove', async (params) => {
    const p = asRecord(params)
    await courses.removeCourse(requireString(p, 'courseId'))
    return { ok: true }
  })

  ctx.registerRpc('progress.get', (params) => {
    const p = asRecord(params)
    return courses.getProgress(requireString(p, 'courseId'))
  })
  ctx.registerRpc('progress.touchCourse', (params) => {
    const p = asRecord(params)
    return courses.touchCourse(requireString(p, 'courseId'))
  })
  ctx.registerRpc('progress.touchLesson', (params) => {
    const p = asRecord(params)
    return courses.touchLesson(
      requireString(p, 'courseId'),
      requireString(p, 'moduleId'),
      requireString(p, 'lessonId')
    )
  })
  ctx.registerRpc('progress.toggleLesson', (params) => {
    const p = asRecord(params)
    return courses.toggleLesson(
      requireString(p, 'courseId'),
      requireString(p, 'moduleId'),
      requireString(p, 'lessonId')
    )
  })
  ctx.registerRpc('quiz.submit', (params) => {
    const p = asRecord(params)
    const answers = Array.isArray(p.answers) ? p.answers.map(String) : []
    return courses.submitQuiz(requireString(p, 'courseId'), requireString(p, 'blockId'), answers)
  })
  ctx.registerRpc('exercise.setDone', (params) => {
    const p = asRecord(params)
    return courses.setExerciseDone(
      requireString(p, 'courseId'),
      requireString(p, 'blockId'),
      Boolean(p.done)
    )
  })
  ctx.registerRpc('exercise.getSolution', (params) => {
    const p = asRecord(params)
    return courses.getExerciseSolution(requireString(p, 'courseId'), requireString(p, 'blockId'))
  })

  // --- Existing Python 3 Environments (Zero Bundling) ---
  ctx.registerRpc('env.discover', async () => {
    return discoverPythonEnvironments({
      vaultPath,
      customEnvs: envStore.listCustomEnvs()
    })
  })
  ctx.registerRpc('env.validate', async (params) => {
    const p = asRecord(params)
    const pythonPath = requireString(p, 'pythonPath')
    const label = typeof p.label === 'string' && p.label.trim() ? p.label.trim() : undefined
    return {
      environment: await validatePythonInterpreter(pythonPath, {
        labelHint: label,
        vaultPath
      })
    }
  })
  ctx.registerRpc('env.addCustom', async (params) => {
    const p = asRecord(params)
    const pythonPath = requireString(p, 'pythonPath')
    const label = typeof p.label === 'string' && p.label.trim() ? p.label.trim() : undefined
    const validated = await validatePythonInterpreter(pythonPath, {
      labelHint: label,
      isCustom: true,
      vaultPath
    })
    if (validated.status !== 'ready') {
      throw new Error(validated.statusMessage ?? 'Selected path is not a valid Python 3 interpreter.')
    }
    envStore.upsertCustomEnv(validated.pythonPath, label)
    ctx.emit(EVENT_ENV_CHANGED, { courseId: null })
    return { environment: validated }
  })
  ctx.registerRpc('env.removeCustom', (params) => {
    const p = asRecord(params)
    const removed = envStore.removeCustomEnv(requireString(p, 'pythonPath'))
    if (removed) ctx.emit(EVENT_ENV_CHANGED, { courseId: null })
    return { removed }
  })
  ctx.registerRpc('env.getSelection', async (params) => {
    const p = asRecord(params)
    const courseId = typeof p.courseId === 'string' && p.courseId.trim() ? p.courseId.trim() : null
    return notebooks.resolveSelection(courseId)
  })
  ctx.registerRpc('env.select', async (params) => {
    const p = asRecord(params)
    const courseId = typeof p.courseId === 'string' && p.courseId.trim() ? p.courseId.trim() : null
    const rawPath = p.pythonPath
    const pythonPath =
      rawPath === null || rawPath === undefined
        ? null
        : typeof rawPath === 'string' && rawPath.trim()
          ? rawPath.trim()
          : null
    const setAsVaultDefault = p.setAsVaultDefault === true

    if (pythonPath) {
      const validated = await validatePythonInterpreter(pythonPath, { vaultPath })
      if (validated.status !== 'ready') {
        throw new Error(validated.statusMessage ?? 'Selected Python environment is not ready.')
      }
      envStore.setCoursePython(courseId, validated.pythonPath, setAsVaultDefault)
    } else {
      envStore.setCoursePython(courseId, null, setAsVaultDefault)
    }

    await notebooks.onEnvChanged(setAsVaultDefault || !courseId ? null : courseId)
    ctx.emit(EVENT_ENV_CHANGED, { courseId })
    return notebooks.resolveSelection(courseId)
  })

  // --- Python Notebooks & Inline Lesson Cells ---
  ctx.registerRpc('notebook.get', (params) => {
    const p = asRecord(params)
    return notebooks.getNotebook(requireString(p, 'courseId'))
  })
  ctx.registerRpc('notebook.save', (params) => {
    const p = asRecord(params)
    const cells = Array.isArray(p.cells)
      ? (p.cells as Array<{ id: string; content: string; cellType?: 'code' | 'markdown' }>)
      : []
    return notebooks.saveNotebook(requireString(p, 'courseId'), Number(p.revision), cells)
  })
  ctx.registerRpc('notebook.clearOutput', (params) => {
    const p = asRecord(params)
    return notebooks.clearCellOutput(requireString(p, 'courseId'), requireString(p, 'cellId'))
  })
  ctx.registerRpc('notebook.clearAllOutputs', (params) => {
    const p = asRecord(params)
    return notebooks.clearAllOutputs(requireString(p, 'courseId'))
  })
  ctx.registerRpc('notebook.status', async (params) => {
    const p = asRecord(params)
    return notebooks.getStatus(requireString(p, 'courseId'))
  })
  ctx.registerRpc('notebook.runCell', async (params) => {
    const p = asRecord(params)
    const target = p.target as CellRunRequest
    const code = typeof p.code === 'string' ? p.code : undefined
    return notebooks.runCell(target, code)
  })
  ctx.registerRpc('notebook.stopLessonCell', async (params) => {
    const p = asRecord(params)
    await notebooks.stopLessonCell(p.target as CellTarget)
    return { ok: true }
  })
  ctx.registerRpc('notebook.stopKernel', async (params) => {
    const p = asRecord(params)
    return notebooks.stopKernel(requireString(p, 'courseId'), Boolean(p.restart))
  })
  ctx.registerRpc('notebook.interruptKernel', (params) => {
    const p = asRecord(params)
    notebooks.interruptKernel(requireString(p, 'courseId'))
    return { ok: true }
  })

  // --- Exercise Workbench ---
  ctx.registerRpc('exercise.open', (params) => {
    const p = asRecord(params)
    return exercises.openExercise(p as unknown as ExerciseTarget)
  })
  ctx.registerRpc('exercise.read', (params) => {
    const p = asRecord(params)
    return exercises.readExerciseFile(p as unknown as ExerciseTarget)
  })
  ctx.registerRpc('exercise.write', (params) => {
    const p = asRecord(params)
    return exercises.writeExerciseFile(
      { courseId: requireString(p, 'courseId'), blockId: requireString(p, 'blockId') },
      typeof p.content === 'string' ? p.content : '',
      typeof p.expectedMtimeMs === 'number' ? p.expectedMtimeMs : null
    )
  })
  ctx.registerRpc('exercise.reset', (params) => {
    const p = asRecord(params)
    return exercises.resetExerciseFile(p as unknown as ExerciseTarget)
  })
  ctx.registerRpc('exercise.runTests', async (params) => {
    const p = asRecord(params)
    return exercises.runTests(
      { courseId: requireString(p, 'courseId'), blockId: requireString(p, 'blockId') },
      typeof p.content === 'string' ? p.content : '',
      typeof p.expectedMtimeMs === 'number' ? p.expectedMtimeMs : null,
      typeof p.cols === 'number' ? p.cols : 80
    )
  })
  ctx.registerRpc('exercise.cancelRun', () => {
    exercises.cancelRun()
    return { ok: true }
  })

  // --- Course Projects ---
  ctx.registerRpc('project.open', (params) => {
    const p = asRecord(params)
    return projects.openProject(
      { courseId: requireString(p, 'courseId'), moduleId: requireString(p, 'moduleId') },
      Boolean(p.recreate)
    )
  })
  ctx.registerRpc('project.setDone', (params) => {
    const p = asRecord(params)
    return courses.setProjectDone(
      requireString(p, 'courseId'),
      requireString(p, 'moduleId'),
      Boolean(p.done)
    )
  })
  ctx.registerRpc('project.openEditor', async (params) => {
    const p = asRecord(params)
    await projects.openInEditor(
      { courseId: requireString(p, 'courseId'), moduleId: requireString(p, 'moduleId') },
      requireString(p, 'editorId')
    )
    return { ok: true }
  })

  // --- Documents (Local PDF Library) ---
  ctx.registerRpc('documents.list', () => documents.listDocuments())
  ctx.registerRpc('documents.get', (params) => {
    const p = asRecord(params)
    return documents.getDocument(requireString(p, 'id'))
  })
  ctx.registerRpc('documents.importBytes', (params) => {
    const p = asRecord(params)
    const filename = typeof p.filename === 'string' ? p.filename : 'document.pdf'
    return documents.importDocumentBytes(filename, normalizeBytes(p.bytes))
  })
  ctx.registerRpc('documents.remove', async (params) => {
    const p = asRecord(params)
    const id = requireString(p, 'id')
    reviews.invalidateTarget(id)
    await documents.removeDocument(id)
    return { ok: true }
  })
  ctx.registerRpc('documents.rename', (params) => {
    const p = asRecord(params)
    return documents.renameDocument(requireString(p, 'id'), requireString(p, 'title'))
  })
  ctx.registerRpc('documents.updateOverview', (params) => {
    const p = asRecord(params)
    return documents.updateOverview(requireString(p, 'id'), {
      ...(typeof p.title === 'string' ? { title: p.title } : {}),
      ...(typeof p.description === 'string' ? { description: p.description } : {}),
      ...(Array.isArray(p.tags) ? { tags: p.tags.map(String) } : {})
    })
  })
  ctx.registerRpc('documents.setPage', (params) => {
    const p = asRecord(params)
    documents.setPage(requireString(p, 'id'), Number(p.page))
    return { ok: true }
  })
  ctx.registerRpc('documents.setProgress', (params) => {
    const p = asRecord(params)
    return documents.setProgress(requireString(p, 'id'), Number(p.page))
  })
  ctx.registerRpc('documents.search', (params) => {
    const p = asRecord(params)
    return documents.searchDocument(
      requireString(p, 'id'),
      typeof p.query === 'string' ? p.query : '',
      typeof p.cursor === 'number' ? p.cursor : 0
    )
  })
  ctx.registerRpc('documents.retryIndex', async (params) => {
    const p = asRecord(params)
    await documents.retryIndex(
      requireString(p, 'id'),
      typeof p.password === 'string' ? p.password : undefined
    )
    return { ok: true }
  })

  // --- Flashcards & FSRS Review ---
  ctx.registerRpc('review.getSummary', (params) => {
    const p = asRecord(params)
    return reviews.getSummary((p.target ?? p.courseId) as string | ReviewTarget)
  })
  ctx.registerRpc('review.start', (params) => {
    const p = asRecord(params)
    return reviews.startSession(
      (p.target ?? p.courseId) as string | ReviewTarget,
      Number(p.count) as ReviewCount
    )
  })
  ctx.registerRpc('review.reveal', (params) => {
    const p = asRecord(params)
    return reviews.revealAnswer(requireString(p, 'sessionId'), requireString(p, 'cardId'))
  })
  ctx.registerRpc('review.rate', (params) => {
    const p = asRecord(params)
    return reviews.rateCard(
      requireString(p, 'sessionId'),
      requireString(p, 'cardId'),
      requireString(p, 'rating') as ReviewRating
    )
  })
  ctx.registerRpc('review.end', (params) => {
    const p = asRecord(params)
    reviews.endSession(requireString(p, 'sessionId'))
    return { ok: true }
  })
  ctx.registerRpc('review.resetCard', (params) => {
    const p = asRecord(params)
    reviews.resetCardProgress(
      (p.target ?? p.courseId) as string | ReviewTarget,
      requireString(p, 'cardId')
    )
    return { ok: true }
  })
  ctx.registerRpc('personalCards.list', (params) => {
    const p = asRecord(params)
    return reviews.listPersonalCards(p.target as ReviewTarget)
  })
  ctx.registerRpc('personalCards.create', (params) => {
    const p = asRecord(params)
    return reviews.createPersonalCard(
      p.target as ReviewTarget,
      requireString(p, 'question'),
      requireString(p, 'answer'),
      typeof p.source === 'string' ? p.source : undefined
    )
  })
  ctx.registerRpc('personalCards.delete', (params) => {
    const p = asRecord(params)
    reviews.deletePersonalCard(p.target as ReviewTarget, requireString(p, 'cardId'))
    return { ok: true }
  })

  return async () => {
    pendingNavigation = null
    unregisterProvider?.()
    unregisterOpener?.()
    if (globalThis.__PIFRAME_OPENCOURSE__ === hook) {
      globalThis.__PIFRAME_OPENCOURSE__ = undefined
    }
    await Promise.allSettled([notebooks.dispose(), exercises.dispose(), documents.dispose()])
  }
}

export default activate
