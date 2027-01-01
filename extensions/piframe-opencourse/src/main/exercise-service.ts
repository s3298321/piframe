/**
 * Exercise workbench backend: scaffolding, learner file read/write with mtime conflict
 * detection, starter reset, and Run Checks execution against the user's selected
 * existing Python 3 environment (zero bundled Python, zero auto-venv, zero node-pty).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import {
  OPENCOURSE_REL_ROOT,
  type ExerciseSession,
  type ExerciseTarget,
  type RunDataEvent,
  type RunOutcome,
  type RunTestsResult,
  type WriteExerciseResult
} from '../shared/types'
import { detectIndentUnit } from '../core/indent'
import { planExerciseScaffold } from '../core/scaffold'
import { compareOutput } from '../core/toolchains/output'
import {
  planPythonExercise,
  PYTHON_LAYOUT,
  resolveRuntime,
  type RunStep
} from '../core/toolchains/python'
import type { CourseService } from './course-service'
import type { NotebookService } from './notebook-service'
import { atomicWriteText, courseExerciseDir } from './paths'
import { pythonProcessEnv } from './python-env'

const MAX_EXERCISE_FILE_BYTES = 2 * 1024 * 1024
const DEFAULT_RUN_TIMEOUT_MS = 120_000

interface ActiveExerciseRun {
  courseId: string
  blockId: string
  child: ChildProcess | null
  cancelled: boolean
  finished: Promise<void>
}

export class ExerciseService {
  private readonly projectPath: string
  private readonly courses: CourseService
  private readonly notebooks: NotebookService
  private readonly onRunData: (event: RunDataEvent) => void
  private activeRun: ActiveExerciseRun | null = null

  constructor(options: {
    projectPath: string
    courses: CourseService
    notebooks: NotebookService
    onRunData: (event: RunDataEvent) => void
  }) {
    this.projectPath = options.projectPath
    this.courses = options.courses
    this.notebooks = options.notebooks
    this.onRunData = options.onRunData
  }

  private learnerFilePath(target: ExerciseTarget): string {
    return path.join(
      courseExerciseDir(this.projectPath, target.courseId, target.blockId),
      PYTHON_LAYOUT.learnerFile
    )
  }

  openExercise(target: ExerciseTarget): ExerciseSession {
    const { lessonTitle, exercise } = this.courses.findExercise(target.courseId, target.blockId)
    const dir = courseExerciseDir(this.projectPath, target.courseId, target.blockId)
    mkdirSync(dir, { recursive: true })

    const plan = planExerciseScaffold(exercise, lessonTitle)
    for (const file of plan.files) {
      const dest = path.join(dir, file.relPath)
      mkdirSync(path.dirname(dest), { recursive: true })
      writeFileSync(dest, file.content, 'utf8')
    }
    for (const file of plan.preserveFiles) {
      const dest = path.join(dir, file.relPath)
      if (!existsSync(dest)) {
        mkdirSync(path.dirname(dest), { recursive: true })
        writeFileSync(dest, file.content, 'utf8')
      }
    }

    const learnerPath = path.join(dir, plan.learnerFile)
    const content = readFileSync(learnerPath, 'utf8')
    const mtimeMs = statSync(learnerPath).mtimeMs

    return {
      courseId: target.courseId,
      blockId: target.blockId,
      exerciseRelDir: `${OPENCOURSE_REL_ROOT}/courses/${target.courseId}/exercises/${target.blockId}`,
      language: 'python',
      languageLabel: 'Python',
      indentUnit: detectIndentUnit(content, PYTHON_LAYOUT.indentUnit),
      learnerFile: plan.learnerFile,
      testCommand: plan.testCommand,
      hasTests: plan.hasTests,
      canRun: plan.canRun,
      content,
      mtimeMs
    }
  }

  readExerciseFile(target: ExerciseTarget): { content: string; mtimeMs: number } {
    this.courses.findExercise(target.courseId, target.blockId)
    const filePath = this.learnerFilePath(target)
    if (!existsSync(filePath)) {
      const session = this.openExercise(target)
      return { content: session.content, mtimeMs: session.mtimeMs }
    }
    return {
      content: readFileSync(filePath, 'utf8'),
      mtimeMs: statSync(filePath).mtimeMs
    }
  }

  writeExerciseFile(
    target: ExerciseTarget,
    content: string,
    expectedMtimeMs: number | null
  ): WriteExerciseResult {
    this.courses.findExercise(target.courseId, target.blockId)
    if (Buffer.byteLength(content, 'utf8') > MAX_EXERCISE_FILE_BYTES) {
      return { ok: false, reason: 'too-large' }
    }
    const filePath = this.learnerFilePath(target)
    if (expectedMtimeMs !== null && existsSync(filePath)) {
      const diskMtime = statSync(filePath).mtimeMs
      if (Math.abs(diskMtime - expectedMtimeMs) > 1) {
        return {
          ok: false,
          reason: 'conflict',
          content: readFileSync(filePath, 'utf8'),
          mtimeMs: diskMtime
        }
      }
    }
    atomicWriteText(filePath, content)
    return { ok: true, mtimeMs: statSync(filePath).mtimeMs }
  }

  resetExerciseFile(target: ExerciseTarget): { content: string; mtimeMs: number } {
    const { exercise } = this.courses.findExercise(target.courseId, target.blockId)
    const starter = exercise.starter_code ?? PYTHON_LAYOUT.emptyStarter
    const filePath = this.learnerFilePath(target)
    atomicWriteText(filePath, starter)
    return { content: starter, mtimeMs: statSync(filePath).mtimeMs }
  }

  private runStep(
    run: ActiveExerciseRun,
    step: RunStep,
    cwd: string,
    env: Record<string, string>,
    capture: boolean
  ): Promise<{ exitCode: number | null; timedOut: boolean; stdout: string }> {
    return new Promise((resolve) => {
      const [file, ...args] = step.argv
      if (!file) {
        resolve({ exitCode: 1, timedOut: false, stdout: '' })
        return
      }
      const emit = (chunk: string): void => {
        this.onRunData({ courseId: run.courseId, blockId: run.blockId, chunk })
      }

      let child: ChildProcess
      try {
        child = spawn(file, args, {
          cwd,
          env,
          stdio: [step.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']
        })
      } catch (err) {
        emit(`\nCould not start ${step.label}: ${(err as Error).message}\n`)
        resolve({ exitCode: 1, timedOut: false, stdout: '' })
        return
      }

      run.child = child
      let timedOut = false
      let stdout = ''

      if (step.stdin !== undefined) {
        child.stdin?.on('error', () => undefined)
        child.stdin?.end(step.stdin)
      }
      child.stdout?.on('data', (buf: Buffer) => {
        const text = buf.toString('utf8')
        if (capture) stdout += text
        emit(text)
      })
      child.stderr?.on('data', (buf: Buffer) => {
        emit(buf.toString('utf8'))
      })

      const hardStop = setTimeout(() => {
        timedOut = true
        child.kill('SIGTERM')
        setTimeout(() => child.kill('SIGKILL'), 2500)
      }, DEFAULT_RUN_TIMEOUT_MS)

      child.on('error', (err) => emit(`\n${err.message}\n`))
      child.on('close', (code) => {
        clearTimeout(hardStop)
        if (run.child === child) run.child = null
        resolve({ exitCode: code, timedOut, stdout })
      })
    })
  }

  async runTests(
    target: ExerciseTarget,
    content: string,
    expectedMtimeMs: number | null,
    cols = 80
  ): Promise<RunTestsResult> {
    const { course, exercise } = this.courses.findExercise(target.courseId, target.blockId)

    // 1. Save learner file first (respecting conflict check).
    const write = this.writeExerciseFile(target, content, expectedMtimeMs)
    if (!write.ok) {
      if (write.reason === 'conflict') {
        return { status: 'conflict', content: write.content, mtimeMs: write.mtimeMs }
      }
      return { status: 'unsupported', command: '', reason: 'File is too large to save.' }
    }

    // 2. Require an explicitly selected, ready existing Python 3 environment.
    const selection = await this.notebooks.resolveSelection(target.courseId)
    if (!selection.pythonPath || !selection.environment || selection.environment.status !== 'ready') {
      return {
        status: 'no-env',
        message:
          selection.environment?.statusMessage ??
          'Select an existing Python 3 environment before running exercise checks.'
      }
    }

    const runtime = resolveRuntime(course, exercise)
    const plan = planPythonExercise({
      pythonPath: selection.environment.pythonPath,
      runtime,
      exercise
    })
    if (plan.kind === 'unsupported') {
      return { status: 'unsupported', command: plan.command, reason: plan.reason }
    }

    // Re-scaffold read-only test/extra files so checks always match the course.
    this.openExercise(target)

    const cwd = courseExerciseDir(this.projectPath, target.courseId, target.blockId)
    for (const artifact of PYTHON_LAYOUT.staleArtifacts) {
      rmSync(path.join(cwd, artifact), { recursive: true, force: true })
    }

    this.cancelRun()
    let finish!: () => void
    const finished = new Promise<void>((res) => {
      finish = res
    })
    const run: ActiveExerciseRun = {
      courseId: target.courseId,
      blockId: target.blockId,
      child: null,
      cancelled: false,
      finished
    }
    this.activeRun = run

    const env = pythonProcessEnv({
      venvDir: selection.environment.venvDir,
      kind: selection.environment.kind,
      pythonPath: selection.environment.pythonPath,
      extra: {
        PY_COLORS: '1',
        COLUMNS: String(Math.max(40, Math.floor(cols)))
      }
    })

    let outcome: RunOutcome = { exitCode: 0, timedOut: false, cancelled: false }
    try {
      for (const step of plan.steps) {
        if (run.cancelled) {
          outcome = { exitCode: null, timedOut: false, cancelled: true }
          break
        }
        const res = await this.runStep(run, step, cwd, env, step.expect !== undefined)
        if (run.cancelled) {
          outcome = { exitCode: null, timedOut: false, cancelled: true }
          break
        }
        if (res.timedOut) {
          outcome = { exitCode: res.exitCode, timedOut: true, cancelled: false, failedStep: step.label }
          break
        }
        if (res.exitCode !== 0) {
          outcome = { exitCode: res.exitCode, timedOut: false, cancelled: false, failedStep: step.label }
          break
        }
        if (step.expect) {
          const verdict = compareOutput(res.stdout, step.expect)
          if (!verdict.ok) {
            this.onRunData({
              courseId: target.courseId,
              blockId: target.blockId,
              chunk: `\n${verdict.report}\n`
            })
            outcome = { exitCode: 1, timedOut: false, cancelled: false, failedStep: step.label }
            break
          }
        }
      }
    } finally {
      if (this.activeRun === run) this.activeRun = null
      finish()
    }

    const passed = outcome.exitCode === 0 && !outcome.timedOut && !outcome.cancelled
    const progress = outcome.cancelled
      ? this.courses.getProgress(target.courseId)
      : this.courses.recordExerciseRunResult(target.courseId, target.blockId, passed)
    return { status: 'ok', outcome, progress }
  }

  cancelRun(): void {
    const run = this.activeRun
    if (!run || run.cancelled) return
    run.cancelled = true
    const child = run.child
    if (!child) return
    try {
      child.kill('SIGTERM')
      setTimeout(() => {
        if (run.child === child) child.kill('SIGKILL')
      }, 2000)
    } catch {
      // Ignore.
    }
  }

  async stopCourse(courseId: string): Promise<void> {
    if (this.activeRun?.courseId === courseId) {
      const pending = this.activeRun.finished
      this.cancelRun()
      await pending
    }
  }

  async dispose(): Promise<void> {
    if (this.activeRun) {
      const pending = this.activeRun.finished
      this.cancelRun()
      await pending
    }
  }
}
