/**
 * Per-course Python notebook & inline lesson `python-cell` execution service.
 *
 * STRICT POLICY: Never bundles or creates Python environments. Only runs against
 * the existing Python 3 environment explicitly selected by the user; refuses to
 * run if none is selected or if the selected interpreter is invalid/missing.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import {
  MAX_CELL_BYTES,
  MAX_NOTEBOOK_CELLS,
  type CellExecution,
  type CellRunRequest,
  type CellTarget,
  type NotebookCell,
  type NotebookDeclaration,
  type NotebookDocument,
  type NotebookEvent,
  type NotebookSaveResult,
  type NotebookStatus,
  type PythonEnvironment,
  type PythonEnvSelection
} from '../shared/types'
import { assertSafeSegment } from '../core/scaffold'
import type { CourseService } from './course-service'
import type { OpenCourseEnvStore } from './env-store'
import { PythonKernel } from './kernel'
import {
  atomicWriteJson,
  courseNotebookDir,
  courseNotebookDocPath,
  readJsonFile
} from './paths'
import { validatePythonInterpreter } from './python-env'

interface CourseNotebookSession {
  courseId: string
  kernel?: PythonKernel
  runningCellId?: string
  stopping?: boolean
  lessonRuns: Map<string, PythonKernel>
}

export class NotebookService {
  private readonly projectPath: string
  private readonly workerPath: string
  private readonly courses: CourseService
  private readonly envStore: OpenCourseEnvStore
  private readonly onEvent: (event: NotebookEvent) => void
  private readonly sessions = new Map<string, CourseNotebookSession>()

  constructor(options: {
    projectPath: string
    workerPath: string
    courses: CourseService
    envStore: OpenCourseEnvStore
    onEvent: (event: NotebookEvent) => void
  }) {
    this.projectPath = options.projectPath
    this.workerPath = options.workerPath
    this.courses = options.courses
    this.envStore = options.envStore
    this.onEvent = options.onEvent
  }

  private getSession(courseId: string): CourseNotebookSession {
    let session = this.sessions.get(courseId)
    if (!session) {
      session = { courseId, lessonRuns: new Map() }
      this.sessions.set(courseId, session)
    }
    return session
  }

  async resolveSelection(courseId?: string | null): Promise<PythonEnvSelection> {
    const raw = this.envStore.getCoursePython(courseId)
    if (!raw.pythonPath) {
      return { pythonPath: null, source: 'none', environment: null }
    }
    const custom = this.envStore
      .listCustomEnvs()
      .find((entry) => entry.pythonPath === raw.pythonPath)
    const environment = await validatePythonInterpreter(raw.pythonPath, {
      labelHint: custom?.label,
      isCustom: Boolean(custom),
      projectPath: this.projectPath
    })
    return { pythonPath: raw.pythonPath, source: raw.source, environment }
  }

  private async requireReadyEnv(courseId: string): Promise<PythonEnvironment> {
    const selection = await this.resolveSelection(courseId)
    if (!selection.pythonPath || !selection.environment) {
      throw new Error(
        'No Python environment is selected. Choose an existing Python 3 environment before running cells.'
      )
    }
    if (selection.environment.status !== 'ready') {
      throw new Error(
        selection.environment.statusMessage ??
          `Selected Python environment "${selection.pythonPath}" is unavailable.`
      )
    }
    return selection.environment
  }

  private buildInitialDocument(declaration?: NotebookDeclaration): NotebookDocument {
    const cells: NotebookCell[] = (declaration?.cells ?? []).slice(0, MAX_NOTEBOOK_CELLS).map((c) => ({
      id: randomUUID(),
      content: typeof c.content === 'string' ? c.content : ''
    }))
    if (cells.length === 0) {
      cells.push({ id: randomUUID(), content: '' })
    }
    return { version: 1, revision: 1, cells }
  }

  getNotebook(courseId: string): NotebookDocument {
    const course = this.courses.getFullCourse(courseId)
    if (!course) throw new Error('Course not found.')
    const docPath = courseNotebookDocPath(this.projectPath, courseId)
    const existing = readJsonFile<NotebookDocument>(docPath)
    if (existing && Array.isArray(existing.cells)) {
      let changed = false
      for (const cell of existing.cells) {
        if (cell.execution?.status === 'running') {
          cell.execution.status = 'stopped'
          changed = true
        }
      }
      if (changed) {
        existing.revision += 1
        atomicWriteJson(docPath, existing)
      }
      return existing
    }
    const initial = this.buildInitialDocument(course.notebook)
    atomicWriteJson(docPath, initial)
    return initial
  }

  saveNotebook(
    courseId: string,
    revision: number,
    cells: Array<{ id: string; content: string; cellType?: 'code' | 'markdown' }>
  ): NotebookSaveResult {
    const session = this.getSession(courseId)
    if (session.runningCellId && !cells.some((c) => c.id === session.runningCellId)) {
      throw new Error('Stop the running cell before deleting it.')
    }
    if (cells.length > MAX_NOTEBOOK_CELLS) {
      throw new Error(`Notebook cannot exceed ${MAX_NOTEBOOK_CELLS} cells.`)
    }
    for (const c of cells) {
      if (Buffer.byteLength(c.content, 'utf8') > MAX_CELL_BYTES) {
        throw new Error('Cell content exceeds 1 MiB limit.')
      }
    }

    const docPath = courseNotebookDocPath(this.projectPath, courseId)
    const current = this.getNotebook(courseId)
    if (current.revision !== revision) {
      return { ok: false, document: current }
    }

    const byId = new Map(current.cells.map((c) => [c.id, c]))
    const nextDoc: NotebookDocument = {
      version: 1,
      revision: current.revision + 1,
      cells: cells.map((c) => ({
        id: c.id,
        ...(c.cellType === 'markdown' ? { cellType: 'markdown' as const } : {}),
        content: c.content,
        ...(c.cellType !== 'markdown' && byId.get(c.id)?.execution
          ? { execution: byId.get(c.id)!.execution }
          : {})
      }))
    }
    atomicWriteJson(docPath, nextDoc)
    this.onEvent({ type: 'document', courseId, document: nextDoc })
    return { ok: true, document: nextDoc }
  }

  clearAllOutputs(courseId: string): NotebookDocument {
    const session = this.getSession(courseId)
    if (session.runningCellId) {
      throw new Error('Stop the running cell before clearing outputs.')
    }
    const docPath = courseNotebookDocPath(this.projectPath, courseId)
    const current = this.getNotebook(courseId)
    const nextDoc: NotebookDocument = {
      ...current,
      revision: current.revision + 1,
      cells: current.cells.map((c) => {
        const { execution: _removed, ...rest } = c
        return rest
      })
    }
    atomicWriteJson(docPath, nextDoc)
    this.onEvent({ type: 'document', courseId, document: nextDoc })
    return nextDoc
  }

  clearCellOutput(courseId: string, cellId: string): NotebookDocument {
    const session = this.getSession(courseId)
    if (session.runningCellId === cellId) {
      throw new Error('Stop this cell before clearing its output.')
    }
    const docPath = courseNotebookDocPath(this.projectPath, courseId)
    const current = this.getNotebook(courseId)
    const nextDoc: NotebookDocument = {
      ...current,
      revision: current.revision + 1,
      cells: current.cells.map((c) => {
        if (c.id !== cellId) return c
        const { execution: _removed, ...rest } = c
        return rest
      })
    }
    atomicWriteJson(docPath, nextDoc)
    this.onEvent({ type: 'document', courseId, document: nextDoc })
    return nextDoc
  }

  private persistCellExecution(
    courseId: string,
    cellId: string,
    execution: CellExecution
  ): NotebookDocument {
    const docPath = courseNotebookDocPath(this.projectPath, courseId)
    const current = this.getNotebook(courseId)
    const nextDoc: NotebookDocument = {
      ...current,
      revision: current.revision + 1,
      cells: current.cells.map((c) => (c.id === cellId ? { ...c, execution } : c))
    }
    atomicWriteJson(docPath, nextDoc)
    this.onEvent({ type: 'document', courseId, document: nextDoc })
    return nextDoc
  }

  async getStatus(courseId: string): Promise<NotebookStatus> {
    const course = this.courses.getFullCourse(courseId)
    const session = this.getSession(courseId)
    const selection = await this.resolveSelection(courseId)
    const envReady = Boolean(selection.environment && selection.environment.status === 'ready')

    const kernelState: NotebookStatus['kernel'] = session.stopping
      ? 'stopping'
      : session.runningCellId
        ? 'busy'
        : session.kernel && !session.kernel.stopped
          ? 'idle'
          : 'stopped'

    return {
      enabled: Boolean(course?.hasNotebook || existsSync(courseNotebookDocPath(this.projectPath, courseId))),
      envReady,
      envPath: selection.pythonPath,
      envLabel: selection.environment
        ? `${selection.environment.name}${selection.environment.pythonVersion ? ` (${selection.environment.pythonVersion})` : ''}`
        : undefined,
      envError:
        selection.environment && selection.environment.status !== 'ready'
          ? selection.environment.statusMessage
          : undefined,
      kernel: kernelState,
      generation: session.kernel?.generation,
      runningCellId: session.runningCellId
    }
  }

  private async emitStatus(courseId: string): Promise<void> {
    try {
      const status = await this.getStatus(courseId)
      this.onEvent({ type: 'status', courseId, status })
    } catch {
      // Ignore if course was deleted.
    }
  }

  private spawnKernel(session: CourseNotebookSession, env: PythonEnvironment): PythonKernel {
    const workDir = path.join(courseNotebookDir(this.projectPath, session.courseId), 'work')
    mkdirSync(workDir, { recursive: true })
    const kernel = new PythonKernel({
      pythonPath: env.pythonPath,
      workerPath: this.workerPath,
      cwd: workDir,
      venvDir: env.venvDir,
      envKind: env.kind,
      onClosed: () => {
        if (session.kernel === kernel) {
          session.kernel = undefined
          session.runningCellId = undefined
          void this.emitStatus(session.courseId)
        }
      }
    })
    session.kernel = kernel
    return kernel
  }

  async runCell(target: CellRunRequest, source?: string): Promise<CellExecution> {
    if (!target || typeof target.requestId !== 'string' || !target.requestId.trim()) {
      throw new Error('Invalid execution request.')
    }
    const env = await this.requireReadyEnv(target.courseId)
    const session = this.getSession(target.courseId)
    if (session.stopping) {
      throw new Error('The notebook kernel is stopping. Wait before running another cell.')
    }

    if (target.kind === 'notebook') {
      if (session.runningCellId) throw new Error('The notebook kernel is busy.')
      const doc = this.getNotebook(target.courseId)
      const cell = doc.cells.find((c) => c.id === target.cellId)
      if (!cell) throw new Error('That notebook cell no longer exists.')

      const kernel =
        session.kernel && !session.kernel.stopped ? session.kernel : this.spawnKernel(session, env)
      session.runningCellId = target.cellId
      await this.emitStatus(target.courseId)

      const startedAt = new Date().toISOString()
      let lastWrite = 0
      const emitExec = (execution: CellExecution, forceSave = false): void => {
        if (forceSave || Date.now() - lastWrite > 300) {
          lastWrite = Date.now()
          this.persistCellExecution(target.courseId, target.cellId, execution)
        }
        this.onEvent({ type: 'execution', target, execution })
      }

      const initialExec: CellExecution = {
        runId: target.requestId,
        generation: kernel.generation,
        count: 0,
        code: cell.content,
        status: 'running',
        outputs: [],
        at: startedAt
      }
      emitExec(initialExec, true)

      try {
        const res = await kernel.execute(
          cell.content,
          `<notebook-cell-${target.cellId}>`,
          (outputs, truncated) => {
            emitExec({
              runId: target.requestId,
              generation: kernel.generation,
              count: 0,
              code: cell.content,
              status: 'running',
              outputs,
              ...(truncated ? { truncated: true } : {}),
              at: startedAt
            })
          }
        )
        const finalExec: CellExecution = {
          runId: target.requestId,
          generation: kernel.generation,
          count: res.executionCount,
          code: cell.content,
          status: res.interrupted ? 'stopped' : res.ok ? 'complete' : 'failed',
          outputs: res.outputs,
          ...(res.truncated ? { truncated: true } : {}),
          at: new Date().toISOString()
        }
        emitExec(finalExec, true)
        return finalExec
      } finally {
        session.runningCellId = undefined
        await this.emitStatus(target.courseId)
      }
    }

    // Inline lesson python-cell (ephemeral per-run worker, 120s timeout)
    const course = this.courses.getFullCourse(target.courseId)
    if (!course) throw new Error('Course not found.')
    const blockExists = course.modules.some(
      (m) =>
        m.type !== 'project' &&
        m.lessons.some((l) =>
          l.blocks.some(
            (b) => b.type === 'python-cell' && (b.nodeId === target.cellId || b.slug === target.cellId)
          )
        )
    )
    if (!blockExists) throw new Error('Python lesson cell not found in this course.')
    if (typeof source !== 'string' || Buffer.byteLength(source, 'utf8') > MAX_CELL_BYTES) {
      throw new Error('Cell source exceeds the 1 MiB limit.')
    }
    if (session.lessonRuns.has(target.cellId)) {
      throw new Error('This lesson cell is already running.')
    }

    const cwd = path.join(
      courseNotebookDir(this.projectPath, target.courseId),
      'lesson-cells',
      assertSafeSegment(target.cellId, 'cell id')
    )
    mkdirSync(cwd, { recursive: true })
    const worker = new PythonKernel({
      pythonPath: env.pythonPath,
      workerPath: this.workerPath,
      cwd,
      venvDir: env.venvDir,
      envKind: env.kind
    })
    session.lessonRuns.set(target.cellId, worker)
    const startedAt = new Date().toISOString()

    this.onEvent({
      type: 'execution',
      target,
      execution: {
        runId: target.requestId,
        generation: worker.generation,
        count: 1,
        code: source,
        status: 'running',
        outputs: [],
        at: startedAt
      }
    })

    try {
      const res = await worker.execute(
        source,
        `<lesson-cell-${target.cellId}>`,
        (outputs, truncated) => {
          this.onEvent({
            type: 'execution',
            target,
            execution: {
              runId: target.requestId,
              generation: worker.generation,
              count: 1,
              code: source,
              status: 'running',
              outputs,
              ...(truncated ? { truncated: true } : {}),
              at: startedAt
            }
          })
        },
        120_000
      )
      const finalExec: CellExecution = {
        runId: target.requestId,
        generation: worker.generation,
        count: res.executionCount,
        code: source,
        status: res.interrupted ? 'stopped' : res.ok ? 'complete' : 'failed',
        outputs: res.outputs,
        ...(res.truncated ? { truncated: true } : {}),
        at: new Date().toISOString()
      }
      this.onEvent({ type: 'execution', target, execution: finalExec })
      return finalExec
    } finally {
      await worker.stop()
      session.lessonRuns.delete(target.cellId)
    }
  }

  async stopLessonCell(target: CellTarget): Promise<void> {
    const session = this.sessions.get(target.courseId)
    const worker = session?.lessonRuns.get(target.cellId)
    if (worker) {
      await worker.stop()
    }
  }

  async stopKernel(courseId: string, restart = false): Promise<NotebookStatus> {
    const session = this.getSession(courseId)
    session.stopping = true
    await this.emitStatus(courseId)
    try {
      if (session.kernel) {
        await session.kernel.stop()
        session.kernel = undefined
      }
      session.runningCellId = undefined
      if (restart) {
        const env = await this.requireReadyEnv(courseId)
        const kernel = this.spawnKernel(session, env)
        await kernel.waitUntilReady()
      }
    } finally {
      session.stopping = false
      await this.emitStatus(courseId)
    }
    return this.getStatus(courseId)
  }

  interruptKernel(courseId: string): void {
    this.sessions.get(courseId)?.kernel?.interrupt()
  }

  async stopCourse(courseId: string): Promise<void> {
    const session = this.sessions.get(courseId)
    if (!session) return
    session.stopping = true
    await Promise.allSettled([
      session.kernel?.stop(),
      ...[...session.lessonRuns.values()].map((w) => w.stop())
    ])
    session.kernel = undefined
    session.lessonRuns.clear()
    session.runningCellId = undefined
    session.stopping = false
    this.sessions.delete(courseId)
  }

  async onEnvChanged(courseId?: string | null): Promise<void> {
    if (courseId) {
      await this.stopCourse(courseId)
      await this.emitStatus(courseId)
      return
    }
    const ids = [...this.sessions.keys()]
    await Promise.allSettled(ids.map((id) => this.stopCourse(id)))
    for (const id of ids) {
      await this.emitStatus(id)
    }
  }

  async dispose(): Promise<void> {
    const ids = [...this.sessions.keys()]
    await Promise.allSettled(ids.map((id) => this.stopCourse(id)))
    this.sessions.clear()
  }
}
