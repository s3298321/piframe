/**
 * `piframe.main` backend entry for `piframe-opencourse`.
 *
 * Registers all RPC handlers for Courses, Documents, FSRS Flashcards, Python
 * Notebooks / Lesson Cells, Exercise Workbench, Course Projects, Existing
 * Python 3 Environment discovery/selection, and Active Learner Context.
 * Zero database: domain data lives under `<project>/.pi/piframe-extension-data/piframe-opencourse/`,
 * the generated viz-bridge under `<project>/.piframe/extension-data/piframe-opencourse/`, and Python env config under
 * `<project>/.piframe/extension-settings/piframe-opencourse.json`.
 */
import path from 'node:path'
import { lessonKey } from '../core/manifest'
import {
  normalizePomodoroSettings,
  validPomodoroMinutes,
  type PomodoroCommand,
  type PomodoroSettings
} from '../core/pomodoro'
import {
  logOpenCourseActivity,
  snippetForSummary
} from '../shared/activity-log'
import {
  EVENT_COURSES_CHANGED,
  EVENT_DOCUMENTS_CHANGED,
  EVENT_ENV_CHANGED,
  EVENT_NAVIGATE,
  EVENT_NOTEBOOK,
  EVENT_POMODORO_CHANGED,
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
import { PomodoroTimer } from './pomodoro'
import { ProjectService } from './project-service'
import { discoverPythonEnvironments, validatePythonInterpreter } from './python-env'
import { ReviewService } from './review-service'

export interface OpenCourseHostHook {
  projectPath: string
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

function registerPomodoroHandlers(ctx: PiframeMainContext): () => void {
  const readSettings = (): PomodoroSettings => {
    try {
      return normalizePomodoroSettings(ctx.settings?.get('pomodoro', 'user', 'piframe'))
    } catch {
      return normalizePomodoroSettings(null)
    }
  }

  const writeSettings = (raw: unknown): PomodoroSettings => {
    const value = asRecord(raw)
    if (!validPomodoroMinutes(value.studyMinutes) || !validPomodoroMinutes(value.breakMinutes)) {
      throw new Error('Study and break durations must be whole numbers between 1 and 180 minutes.')
    }
    const next: PomodoroSettings = {
      studyMinutes: value.studyMinutes,
      breakMinutes: value.breakMinutes
    }
    ctx.settings?.set('pomodoro', next, 'user', 'piframe')
    return next
  }

  const pomodoro = new PomodoroTimer(readSettings, (state) => {
    ctx.emit(EVENT_POMODORO_CHANGED, state)
  })
  const unsubResume = ctx.onSystemResume?.(() => {
    pomodoro.syncClock()
  })

  ctx.registerRpc('pomodoro.getState', () => pomodoro.get())
  ctx.registerRpc('pomodoro.command', (params) => pomodoro.command(params as PomodoroCommand))
  ctx.registerRpc('pomodoro.getSettings', () => readSettings())
  ctx.registerRpc('pomodoro.setSettings', (params) => writeSettings(params))

  return () => {
    unsubResume?.()
    pomodoro.dispose()
  }
}

export function activate(ctx: PiframeMainContext): () => Promise<void> {
  const disposePomodoro = registerPomodoroHandlers(ctx)
  const projectPath = ctx.projectPath
  if (!projectPath) {
    // Project not yet opened; register a friendly error handler on basic calls.
    ctx.registerRpc('courses.list', () => [])
    ctx.registerRpc('documents.list', () => [])
    ctx.registerRpc('env.discover', async () => discoverPythonEnvironments())
    ctx.registerRpc('opencourse.consumePendingNavigation', () => null)
    return async () => {
      disposePomodoro()
    }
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

  const envStore = new OpenCourseEnvStore(projectPath, ctx.settings)
  let activeView: ActiveOpenCourseView = { kind: 'library' }

  let notebooks!: NotebookService
  let exercises!: ExerciseService
  let reviews!: ReviewService

  const courses = new CourseService(projectPath, {
    onCoursesChanged: () => ctx.emit(EVENT_COURSES_CHANGED),
    beforeRemoveCourse: async (courseId) => {
      reviews.invalidateTarget(courseId)
      await exercises.stopCourse(courseId)
      await notebooks.stopCourse(courseId)
      envStore.clearCourse(courseId)
    }
  })

  notebooks = new NotebookService({
    projectPath,
    workerPath,
    courses,
    envStore,
    onEvent: (event) => ctx.emit(EVENT_NOTEBOOK, event)
  })

  exercises = new ExerciseService({
    projectPath,
    courses,
    notebooks,
    onRunData: (event) => ctx.emit(EVENT_RUN_DATA, event)
  })

  const projects = new ProjectService(projectPath, courses)

  const documents = new DocumentService({
    projectPath,
    workerScriptPath: pdfWorkerPath,
    onChanged: (documentId) => ctx.emit(EVENT_DOCUMENTS_CHANGED, { documentId })
  })

  reviews = new ReviewService({
    projectPath,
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
    projectPath,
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

  const courseTitle = (courseId: string): string =>
    courses.getCourseView(courseId)?.title ?? courseId

  const lessonTitle = (courseId: string, moduleId: string, lessonId: string): string => {
    const view = courses.getCourseView(courseId)
    const hit = view?.flatLessons.find(
      (l) => l.lessonId === lessonId && (l.moduleId === moduleId || l.lessonId === lessonId)
    )
    return hit?.title ?? lessonId
  }

  const documentTitle = (docId: string): string => {
    try {
      return documents.getDocument(docId).title
    } catch {
      return docId
    }
  }

  // --- Courses & Progress ---
  ctx.registerRpc('courses.list', () => courses.listCourses())
  ctx.registerRpc('courses.get', (params) => {
    const p = asRecord(params)
    return courses.getCourseView(requireString(p, 'courseId'))
  })
  ctx.registerRpc('courses.importBytes', async (params) => {
    const p = asRecord(params)
    const res = await courses.importCourseBytes(normalizeBytes(p.bytes))
    if (res.status === 'ok') {
      logOpenCourseActivity(projectPath, {
        actor: 'user',
        action: 'course_imported',
        entityType: 'course',
        entityId: res.courseId,
        entityTitle: res.title,
        summary: `Imported course "${res.title}"`
      })
    }
    return res
  })
  ctx.registerRpc('courses.importFile', async (params) => {
    const p = asRecord(params)
    const res = await courses.importCourseFile(requireString(p, 'zipPath'))
    if (res.status === 'ok') {
      logOpenCourseActivity(projectPath, {
        actor: 'user',
        action: 'course_imported',
        entityType: 'course',
        entityId: res.courseId,
        entityTitle: res.title,
        summary: `Imported course "${res.title}"`
      })
    }
    return res
  })
  ctx.registerRpc('courses.remove', async (params) => {
    const p = asRecord(params)
    const courseId = requireString(p, 'courseId')
    const title = courseTitle(courseId)
    await courses.removeCourse(courseId)
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'course_deleted',
      entityType: 'course',
      entityId: courseId,
      entityTitle: title,
      summary: `Deleted course "${title}"`
    })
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
    const courseId = requireString(p, 'courseId')
    const moduleId = requireString(p, 'moduleId')
    const lessonId = requireString(p, 'lessonId')
    const progress = courses.toggleLesson(courseId, moduleId, lessonId)
    const key = lessonKey(moduleId, lessonId)
    const completed = progress.completedLessons.includes(key)
    const title = lessonTitle(courseId, moduleId, lessonId)
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: completed ? 'lesson_completed' : 'lesson_uncompleted',
      entityType: 'lesson',
      entityId: key,
      entityTitle: title,
      summary: `${completed ? 'Completed' : 'Unmarked'} lesson "${title}"`,
      details: { courseId, moduleId, lessonId }
    })
    return progress
  })
  ctx.registerRpc('quiz.submit', (params) => {
    const p = asRecord(params)
    const courseId = requireString(p, 'courseId')
    const blockId = requireString(p, 'blockId')
    const answers = Array.isArray(p.answers) ? p.answers.map(String) : []
    const verdict = courses.submitQuiz(courseId, blockId, answers)
    const cTitle = courseTitle(courseId)
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'quiz_submitted',
      entityType: 'quiz',
      entityId: blockId,
      entityTitle: `Quiz ${blockId}`,
      summary: `Submitted quiz in "${cTitle}" (${verdict.isCorrect ? 'correct' : 'incorrect'})`,
      details: { courseId, isCorrect: verdict.isCorrect, score: verdict.score }
    })
    return verdict
  })
  ctx.registerRpc('exercise.setDone', (params) => {
    const p = asRecord(params)
    const courseId = requireString(p, 'courseId')
    const blockId = requireString(p, 'blockId')
    const done = Boolean(p.done)
    const progress = courses.setExerciseDone(courseId, blockId, done)
    const cTitle = courseTitle(courseId)
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: done ? 'exercise_completed' : 'exercise_uncompleted',
      entityType: 'exercise',
      entityId: blockId,
      entityTitle: `Exercise ${blockId}`,
      summary: `${done ? 'Completed' : 'Unmarked'} exercise in "${cTitle}"`,
      details: { courseId }
    })
    return progress
  })
  ctx.registerRpc('exercise.getSolution', (params) => {
    const p = asRecord(params)
    const courseId = requireString(p, 'courseId')
    const blockId = requireString(p, 'blockId')
    const solution = courses.getExerciseSolution(courseId, blockId)
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'exercise_solution_viewed',
      entityType: 'exercise',
      entityId: blockId,
      entityTitle: `Exercise ${blockId}`,
      summary: `Viewed reference solution for exercise ${blockId}`,
      details: { courseId }
    })
    return solution
  })

  // --- Existing Python 3 Environments (Zero Bundling) ---
  ctx.registerRpc('env.discover', async () => {
    return discoverPythonEnvironments({
      projectPath,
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
        projectPath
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
      projectPath
    })
    if (validated.status !== 'ready') {
      throw new Error(validated.statusMessage ?? 'Selected path is not a valid Python 3 interpreter.')
    }
    envStore.upsertCustomEnv(validated.pythonPath, label)
    ctx.emit(EVENT_ENV_CHANGED, { courseId: null })
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'python_env_added',
      entityType: 'python_env',
      entityId: validated.pythonPath,
      entityTitle: validated.name || validated.pythonPath,
      summary: `Added Python environment "${validated.name || validated.pythonPath}"`
    })
    return { environment: validated }
  })
  ctx.registerRpc('env.removeCustom', (params) => {
    const p = asRecord(params)
    const pythonPath = requireString(p, 'pythonPath')
    const removed = envStore.removeCustomEnv(pythonPath)
    if (removed) {
      ctx.emit(EVENT_ENV_CHANGED, { courseId: null })
      logOpenCourseActivity(projectPath, {
        actor: 'user',
        action: 'python_env_removed',
        entityType: 'python_env',
        entityId: pythonPath,
        entityTitle: pythonPath,
        summary: `Removed custom Python environment "${pythonPath}"`
      })
    }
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
    const setAsProjectDefault = p.setAsProjectDefault === true

    if (pythonPath) {
      const validated = await validatePythonInterpreter(pythonPath, { projectPath })
      if (validated.status !== 'ready') {
        throw new Error(validated.statusMessage ?? 'Selected Python environment is not ready.')
      }
      envStore.setCoursePython(courseId, validated.pythonPath, setAsProjectDefault)
    } else {
      envStore.setCoursePython(courseId, null, setAsProjectDefault)
    }

    await notebooks.onEnvChanged(setAsProjectDefault || !courseId ? null : courseId)
    ctx.emit(EVENT_ENV_CHANGED, { courseId })
    const resolved = await notebooks.resolveSelection(courseId)
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'python_env_selected',
      entityType: 'python_env',
      entityId: courseId ?? 'project-default',
      entityTitle: resolved.environment?.name ?? pythonPath ?? 'None',
      summary: pythonPath
        ? `Selected Python environment "${resolved.environment?.name ?? pythonPath}"${courseId ? ` for "${courseTitle(courseId)}"` : ' as project default'}`
        : `Cleared Python environment${courseId ? ` for "${courseTitle(courseId)}"` : ''}`,
      details: { courseId, pythonPath: resolved.pythonPath, setAsProjectDefault }
    })
    return resolved
  })

  // --- Python Notebooks & Inline Lesson Cells ---
  ctx.registerRpc('notebook.get', (params) => {
    const p = asRecord(params)
    return notebooks.getNotebook(requireString(p, 'courseId'))
  })
  ctx.registerRpc('notebook.save', (params) => {
    const p = asRecord(params)
    const courseId = requireString(p, 'courseId')
    const cells = Array.isArray(p.cells)
      ? (p.cells as Array<{ id: string; content: string; cellType?: 'code' | 'markdown' }>)
      : []
    const res = notebooks.saveNotebook(courseId, Number(p.revision), cells)
    if (res.ok) {
      const cTitle = courseTitle(courseId)
      logOpenCourseActivity(projectPath, {
        actor: 'user',
        action: 'notebook_saved',
        entityType: 'notebook',
        entityId: courseId,
        entityTitle: `${cTitle} Notebook`,
        summary: `Saved notebook for "${cTitle}" (${cells.length} cell${cells.length === 1 ? '' : 's'})`,
        details: { courseId, cellCount: cells.length, revision: res.document.revision }
      })
    }
    return res
  })
  ctx.registerRpc('notebook.clearOutput', (params) => {
    const p = asRecord(params)
    const courseId = requireString(p, 'courseId')
    const cellId = requireString(p, 'cellId')
    const res = notebooks.clearCellOutput(courseId, cellId)
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'notebook_outputs_cleared',
      entityType: 'notebook',
      entityId: courseId,
      entityTitle: `${courseTitle(courseId)} Notebook`,
      summary: `Cleared output for notebook cell ${cellId}`,
      details: { courseId, cellId }
    })
    return res
  })
  ctx.registerRpc('notebook.clearAllOutputs', (params) => {
    const p = asRecord(params)
    const courseId = requireString(p, 'courseId')
    const res = notebooks.clearAllOutputs(courseId)
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'notebook_outputs_cleared',
      entityType: 'notebook',
      entityId: courseId,
      entityTitle: `${courseTitle(courseId)} Notebook`,
      summary: `Cleared all outputs in "${courseTitle(courseId)}" notebook`,
      details: { courseId }
    })
    return res
  })
  ctx.registerRpc('notebook.status', async (params) => {
    const p = asRecord(params)
    return notebooks.getStatus(requireString(p, 'courseId'))
  })
  ctx.registerRpc('notebook.runCell', async (params) => {
    const p = asRecord(params)
    const target = p.target as CellRunRequest
    const code = typeof p.code === 'string' ? p.code : undefined
    const execution = await notebooks.runCell(target, code)
    const courseId = target.courseId
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'notebook_cell_executed',
      entityType: 'notebook',
      entityId: target.cellId,
      entityTitle: `${courseTitle(courseId)} (${target.kind === 'notebook' ? 'Notebook' : 'Lesson'} cell)`,
      summary: `Executed Python ${target.kind === 'notebook' ? 'notebook' : 'lesson'} cell (${execution.status})`,
      details: { courseId, targetKind: target.kind, status: execution.status }
    })
    return execution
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
    const courseId = requireString(p, 'courseId')
    const blockId = requireString(p, 'blockId')
    const res = exercises.writeExerciseFile(
      { courseId, blockId },
      typeof p.content === 'string' ? p.content : '',
      typeof p.expectedMtimeMs === 'number' ? p.expectedMtimeMs : null
    )
    if (res.ok) {
      logOpenCourseActivity(projectPath, {
        actor: 'user',
        action: 'exercise_code_saved',
        entityType: 'exercise',
        entityId: blockId,
        entityTitle: `Exercise ${blockId}`,
        summary: `Saved exercise code in "${courseTitle(courseId)}"`,
        details: { courseId }
      })
    }
    return res
  })
  ctx.registerRpc('exercise.reset', (params) => {
    const p = asRecord(params)
    const target = p as unknown as ExerciseTarget
    const res = exercises.resetExerciseFile(target)
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'exercise_reset',
      entityType: 'exercise',
      entityId: target.blockId,
      entityTitle: `Exercise ${target.blockId}`,
      summary: `Reset exercise ${target.blockId} to starter code`,
      details: { courseId: target.courseId }
    })
    return res
  })
  ctx.registerRpc('exercise.runTests', async (params) => {
    const p = asRecord(params)
    const courseId = requireString(p, 'courseId')
    const blockId = requireString(p, 'blockId')
    const res = await exercises.runTests(
      { courseId, blockId },
      typeof p.content === 'string' ? p.content : '',
      typeof p.expectedMtimeMs === 'number' ? p.expectedMtimeMs : null,
      typeof p.cols === 'number' ? p.cols : 80
    )
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'exercise_tests_run',
      entityType: 'exercise',
      entityId: blockId,
      entityTitle: `Exercise ${blockId}`,
      summary: `Ran exercise checks (${res.status})`,
      details: { courseId, status: res.status }
    })
    return res
  })
  ctx.registerRpc('exercise.cancelRun', () => {
    exercises.cancelRun()
    return { ok: true }
  })

  // --- Course Projects ---
  ctx.registerRpc('project.open', (params) => {
    const p = asRecord(params)
    const courseId = requireString(p, 'courseId')
    const moduleId = requireString(p, 'moduleId')
    const recreate = Boolean(p.recreate)
    const res = projects.openProject({ courseId, moduleId }, recreate)
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'project_opened',
      entityType: 'project',
      entityId: moduleId,
      entityTitle: `${courseTitle(courseId)} Project`,
      summary: `${recreate ? 'Recreated' : 'Opened'} project workspace in "${courseTitle(courseId)}"`,
      details: { courseId, recreate }
    })
    return res
  })
  ctx.registerRpc('project.setDone', (params) => {
    const p = asRecord(params)
    const courseId = requireString(p, 'courseId')
    const moduleId = requireString(p, 'moduleId')
    const done = Boolean(p.done)
    const progress = courses.setProjectDone(courseId, moduleId, done)
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: done ? 'project_completed' : 'project_uncompleted',
      entityType: 'project',
      entityId: moduleId,
      entityTitle: `${courseTitle(courseId)} Project`,
      summary: `${done ? 'Completed' : 'Unmarked'} project in "${courseTitle(courseId)}"`,
      details: { courseId }
    })
    return progress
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
    const res = documents.importDocumentBytes(filename, normalizeBytes(p.bytes))
    if (res.status === 'ok' && !res.duplicate) {
      logOpenCourseActivity(projectPath, {
        actor: 'user',
        action: 'document_imported',
        entityType: 'document',
        entityId: res.document.id,
        entityTitle: res.document.title,
        summary: `Imported PDF document "${res.document.title}"`,
        details: { pages: res.document.pages }
      })
    }
    return res
  })
  ctx.registerRpc('documents.remove', async (params) => {
    const p = asRecord(params)
    const id = requireString(p, 'id')
    const title = documentTitle(id)
    reviews.invalidateTarget(id)
    await documents.removeDocument(id)
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'document_deleted',
      entityType: 'document',
      entityId: id,
      entityTitle: title,
      summary: `Deleted PDF document "${title}"`
    })
    return { ok: true }
  })
  ctx.registerRpc('documents.rename', (params) => {
    const p = asRecord(params)
    const id = requireString(p, 'id')
    const prevTitle = documentTitle(id)
    const nextTitle = requireString(p, 'title')
    const updated = documents.renameDocument(id, nextTitle)
    if (prevTitle !== updated.title) {
      logOpenCourseActivity(projectPath, {
        actor: 'user',
        action: 'document_renamed',
        entityType: 'document',
        entityId: id,
        entityTitle: updated.title,
        summary: `Renamed PDF document "${prevTitle}" to "${updated.title}"`,
        changes: [{ field: 'title', from: prevTitle, to: updated.title }]
      })
    }
    return updated
  })
  ctx.registerRpc('documents.updateOverview', (params) => {
    const p = asRecord(params)
    const id = requireString(p, 'id')
    const updated = documents.updateOverview(id, {
      ...(typeof p.title === 'string' ? { title: p.title } : {}),
      ...(typeof p.description === 'string' ? { description: p.description } : {}),
      ...(Array.isArray(p.tags) ? { tags: p.tags.map(String) } : {})
    })
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'document_updated',
      entityType: 'document',
      entityId: id,
      entityTitle: updated.title,
      summary: `Updated metadata on PDF document "${updated.title}"`
    })
    return updated
  })
  ctx.registerRpc('documents.setPage', (params) => {
    const p = asRecord(params)
    documents.setPage(requireString(p, 'id'), Number(p.page))
    return { ok: true }
  })
  ctx.registerRpc('documents.setProgress', (params) => {
    const p = asRecord(params)
    const id = requireString(p, 'id')
    let prevReadPage: number | null = null
    try {
      prevReadPage = documents.getDocument(id).readPage
    } catch {
      prevReadPage = null
    }
    const updated = documents.setProgress(id, Number(p.page))
    if (prevReadPage !== null && updated.readPage !== prevReadPage) {
      logOpenCourseActivity(projectPath, {
        actor: 'user',
        action: 'document_progress_updated',
        entityType: 'document',
        entityId: id,
        entityTitle: updated.title,
        summary: `Read "${updated.title}" to page ${updated.readPage} of ${updated.pages}`,
        changes: [{ field: 'readPage', from: prevReadPage, to: updated.readPage }],
        details: { pages: updated.pages }
      })
    }
    return updated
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
    const session = reviews.startSession(
      (p.target ?? p.courseId) as string | ReviewTarget,
      Number(p.count) as ReviewCount
    )
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'review_started',
      entityType: 'review_session',
      entityId: session.id,
      entityTitle: session.title,
      summary: `Started flashcard review for "${session.title}" (${session.total} cards)`,
      details: {
        targetKind: session.target.kind,
        targetId: session.target.id,
        total: session.total
      }
    })
    return session
  })
  ctx.registerRpc('review.reveal', (params) => {
    const p = asRecord(params)
    return reviews.revealAnswer(requireString(p, 'sessionId'), requireString(p, 'cardId'))
  })
  ctx.registerRpc('review.rate', (params) => {
    const p = asRecord(params)
    const sessionId = requireString(p, 'sessionId')
    const cardId = requireString(p, 'cardId')
    const rating = requireString(p, 'rating') as ReviewRating
    const next = reviews.rateCard(sessionId, cardId, rating)
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'review_rated',
      entityType: 'review_session',
      entityId: sessionId,
      entityTitle: next.title,
      summary: `Rated flashcard "${rating}" in "${next.title}" (${next.reviewed}/${next.total})`,
      details: {
        cardId,
        rating,
        reviewed: next.reviewed,
        total: next.total,
        targetKind: next.target.kind,
        targetId: next.target.id
      }
    })
    if (!next.card) {
      logOpenCourseActivity(projectPath, {
        actor: 'user',
        action: 'review_completed',
        entityType: 'review_session',
        entityId: sessionId,
        entityTitle: next.title,
        summary: `Completed flashcard review for "${next.title}" (${next.reviewed}/${next.total})`,
        details: {
          ratings: next.ratings,
          total: next.total,
          targetKind: next.target.kind,
          targetId: next.target.id
        }
      })
    }
    return next
  })
  ctx.registerRpc('review.end', (params) => {
    const p = asRecord(params)
    reviews.endSession(requireString(p, 'sessionId'))
    return { ok: true }
  })
  ctx.registerRpc('review.resetCard', (params) => {
    const p = asRecord(params)
    const target = (p.target ?? p.courseId) as string | ReviewTarget
    const cardId = requireString(p, 'cardId')
    reviews.resetCardProgress(target, cardId)
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'flashcard_reset',
      entityType: 'flashcard',
      entityId: cardId,
      entityTitle: cardId,
      summary: `Reset FSRS progress for flashcard ${cardId}`,
      details: typeof target === 'string' ? { targetKind: 'course', targetId: target } : { targetKind: target.kind, targetId: target.id }
    })
    return { ok: true }
  })
  ctx.registerRpc('personalCards.list', (params) => {
    const p = asRecord(params)
    return reviews.listPersonalCards(p.target as ReviewTarget)
  })
  ctx.registerRpc('personalCards.create', (params) => {
    const p = asRecord(params)
    const target = p.target as ReviewTarget
    const created = reviews.createPersonalCard(
      target,
      requireString(p, 'question'),
      requireString(p, 'answer'),
      typeof p.source === 'string' ? p.source : undefined
    )
    const targetTitle = target.kind === 'course' ? courseTitle(target.id) : documentTitle(target.id)
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'flashcard_created',
      entityType: 'flashcard',
      entityId: created.id,
      entityTitle: snippetForSummary(created.question),
      summary: `Created personal flashcard on "${targetTitle}": "${snippetForSummary(created.question)}"`,
      details: { targetKind: target.kind, targetId: target.id }
    })
    return created
  })
  ctx.registerRpc('personalCards.delete', (params) => {
    const p = asRecord(params)
    const target = p.target as ReviewTarget
    const cardId = requireString(p, 'cardId')
    reviews.deletePersonalCard(target, cardId)
    const targetTitle = target.kind === 'course' ? courseTitle(target.id) : documentTitle(target.id)
    logOpenCourseActivity(projectPath, {
      actor: 'user',
      action: 'flashcard_deleted',
      entityType: 'flashcard',
      entityId: cardId,
      entityTitle: cardId,
      summary: `Deleted personal flashcard from "${targetTitle}"`,
      details: { targetKind: target.kind, targetId: target.id }
    })
    return { ok: true }
  })

  return async () => {
    disposePomodoro()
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
