/**
 * NotebookService: manages existing Python environment discovery/validation/selection,
 * per-notebook persistent Python kernels, sequential cell execution queues, and cleanup.
 *
 * Strictly validates all notebook `relPath` paths inside `projectPath` and NEVER downloads
 * or bundles Python.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'
import type {
  NotebookEnvDiscoveryResult,
  NotebookEnvSelection,
  NotebookKernelState,
  NotebookKernelStatus,
  NotebookOutput,
  NotebookRunEvent,
  PythonEnvironment
} from '../shared/types'
import { NotebookEnvStore, type NotebookSettingsPort } from './env-store'
import { PythonNotebookKernel } from './kernel'
import {
  discoverPythonEnvironments,
  type DiscoverPythonOptions,
  validatePythonInterpreter
} from './python-env'
import { normalizeRelPath, resolveProjectPath } from './project-paths'

export interface NotebookServiceOptions {
  projectPath: string | null
  workerPath: string
  settings?: NotebookSettingsPort
  onEvent?: (event: NotebookRunEvent) => void
  discoverOptions?: Omit<DiscoverPythonOptions, 'projectPath' | 'customEnvs'>
}

interface QueuedCell {
  cellId: string
  code: string
}

interface NotebookSession {
  notebookPath: string
  pythonPath: string | null
  envInfo: PythonEnvironment | null
  kernel: PythonNotebookKernel | null
  state: NotebookKernelState
  executionCount: number
  runningCellId: string | null
  queue: QueuedCell[]
  draining: boolean
  stopping: boolean
  error?: string
}

export class NotebookService {
  private readonly projectPath: string | null
  private readonly workerPath: string
  private readonly store: NotebookEnvStore | null
  private readonly onEvent: (event: NotebookRunEvent) => void
  private readonly discoverOptions?: Omit<DiscoverPythonOptions, 'projectPath' | 'customEnvs'>
  private readonly sessions = new Map<string, NotebookSession>()

  constructor(options: NotebookServiceOptions) {
    this.projectPath = options.projectPath
    this.workerPath = options.workerPath
    this.store = options.projectPath ? new NotebookEnvStore(options.projectPath, options.settings) : null
    this.onEvent = options.onEvent ?? (() => {})
    this.discoverOptions = options.discoverOptions
  }

  private requireProjectPath(): string {
    if (!this.projectPath) {
      throw new Error('No active project is open.')
    }
    return this.projectPath
  }

  private requireStore(): NotebookEnvStore {
    if (!this.store) {
      throw new Error('No active project is open.')
    }
    return this.store
  }

  /** Validates `relPath` strictly inside `projectPath` and returns normalized POSIX relPath + absPath. */
  private resolveNotebook(relPath: string): { relPath: string; absPath: string } {
    const projectPath = this.requireProjectPath()
    const normalized = normalizeRelPath(relPath)
    const absPath = resolveProjectPath(projectPath, normalized)
    return { relPath: normalized, absPath }
  }

  private getOrCreateSession(relPath: string): NotebookSession {
    let session = this.sessions.get(relPath)
    if (!session) {
      const stored = this.store?.getNotebookPython(relPath)
      session = {
        notebookPath: relPath,
        pythonPath: stored?.pythonPath ?? null,
        envInfo: null,
        kernel: null,
        state: 'stopped',
        executionCount: 0,
        runningCellId: null,
        queue: [],
        draining: false,
        stopping: false
      }
      this.sessions.set(relPath, session)
    }
    return session
  }

  /** Discovers existing Python 3 interpreters on the machine plus saved custom interpreters. */
  async discoverEnvironments(): Promise<NotebookEnvDiscoveryResult> {
    const customEnvs = this.store?.listCustomEnvs() ?? []
    const projectDefaultPath = this.store?.getProjectDefault() ?? null
    const environments = await discoverPythonEnvironments({
      ...this.discoverOptions,
      projectPath: this.projectPath,
      customEnvs
    })
    return { environments, projectDefaultPath }
  }

  /** Validates a user-provided path to an existing Python executable or venv directory. */
  async validateInterpreter(pythonPath: string, label?: string): Promise<PythonEnvironment> {
    return validatePythonInterpreter(pythonPath, {
      labelHint: label,
      isCustom: true,
      projectPath: this.projectPath
    })
  }

  /** Validates and persists a custom existing Python interpreter in `<project>/.piframe/extension-settings/piframe-notebook.json`. */
  async addCustomEnvironment(pythonPath: string, label?: string): Promise<PythonEnvironment> {
    const store = this.requireStore()
    const env = await validatePythonInterpreter(pythonPath, {
      labelHint: label,
      isCustom: true,
      projectPath: this.projectPath
    })
    if (env.status !== 'ready') {
      throw new Error(env.statusMessage ?? `Invalid Python interpreter: ${pythonPath}`)
    }
    store.upsertCustomEnv(env.pythonPath, label)
    return env
  }

  /** Removes a saved custom Python interpreter and stops any kernels using it. */
  async removeCustomEnvironment(pythonPath: string): Promise<boolean> {
    const store = this.requireStore()
    const trimmed = pythonPath.trim()
    const removed = store.removeCustomEnv(trimmed)
    await this.stopSessionsUsingPython(trimmed, true)
    return removed
  }

  /** Returns the persisted Python interpreter selection for a notebook (with live validation). */
  async getNotebookSelection(relPath: string): Promise<NotebookEnvSelection> {
    const { relPath: normalized } = this.resolveNotebook(relPath)
    const store = this.requireStore()
    const selected = store.getNotebookPython(normalized)
    const projectDefaultPath = store.getProjectDefault()

    if (!selected.pythonPath) {
      return {
        pythonPath: null,
        source: 'none',
        environment: null,
        projectDefaultPath
      }
    }

    const custom = store.listCustomEnvs().find((entry) => entry.pythonPath === selected.pythonPath)
    const environment = await validatePythonInterpreter(selected.pythonPath, {
      labelHint: custom?.label,
      isCustom: Boolean(custom),
      projectPath: this.projectPath
    })

    const session = this.sessions.get(normalized)
    if (session && session.pythonPath === selected.pythonPath) {
      session.envInfo = environment
    }

    return {
      pythonPath: selected.pythonPath,
      source: selected.source,
      environment,
      projectDefaultPath
    }
  }

  /** Selects and persists an existing Python interpreter for a notebook (and optionally project default). */
  async selectNotebookEnvironment(
    relPath: string,
    pythonPath: string | null,
    setAsProjectDefault = false
  ): Promise<{ environment: PythonEnvironment | null; status: NotebookKernelStatus }> {
    const { relPath: normalized } = this.resolveNotebook(relPath)
    const store = this.requireStore()
    const session = this.getOrCreateSession(normalized)

    if (pythonPath === null || pythonPath.trim().length === 0) {
      await this.stopSessionKernel(session)
      session.pythonPath = null
      session.envInfo = null
      session.executionCount = 0
      session.error = undefined
      store.setNotebookPython(normalized, null, setAsProjectDefault)
      const status = this.snapshotStatus(session)
      this.emit({ kind: 'status', notebookPath: normalized, status })
      return { environment: null, status }
    }

    const custom = store.listCustomEnvs().find((entry) => entry.pythonPath === pythonPath.trim())
    const env = await validatePythonInterpreter(pythonPath, {
      labelHint: custom?.label,
      isCustom: Boolean(custom),
      projectPath: this.projectPath
    })
    if (env.status !== 'ready') {
      throw new Error(env.statusMessage ?? `Python interpreter is not ready: ${pythonPath}`)
    }

    const changed = session.pythonPath !== env.pythonPath
    if (changed && session.kernel) {
      await this.stopSessionKernel(session)
      session.executionCount = 0
    }

    session.pythonPath = env.pythonPath
    session.envInfo = env
    session.error = undefined
    store.setNotebookPython(normalized, env.pythonPath, setAsProjectDefault)

    const status = this.snapshotStatus(session)
    this.emit({ kind: 'status', notebookPath: normalized, status })
    return { environment: env, status }
  }

  /** Returns live kernel status for a notebook. */
  getKernelStatus(relPath: string): NotebookKernelStatus {
    const { relPath: normalized } = this.resolveNotebook(relPath)
    const session = this.getOrCreateSession(normalized)
    // Sync persisted binding if session hasn't started yet.
    if (!session.kernel && !session.pythonPath && this.store) {
      session.pythonPath = this.store.getNotebookPython(normalized).pythonPath
    }
    return this.snapshotStatus(session)
  }

  /** Starts the notebook's Python kernel using its selected existing Python interpreter. */
  async startKernel(relPath: string): Promise<NotebookKernelStatus> {
    const { relPath: normalized } = this.resolveNotebook(relPath)
    const session = this.getOrCreateSession(normalized)
    const env = await this.requireSelectedReadyEnv(session)
    await this.ensureKernelReady(session, env)
    return this.snapshotStatus(session)
  }

  /** Enqueues a code cell for execution in the notebook's persistent Python kernel. */
  async runCell(relPath: string, cellId: string, code: string): Promise<NotebookKernelStatus> {
    if (typeof cellId !== 'string' || cellId.trim().length === 0) {
      throw new Error('cellId must be a non-empty string.')
    }
    const { relPath: normalized } = this.resolveNotebook(relPath)
    const session = this.getOrCreateSession(normalized)
    await this.requireSelectedReadyEnv(session)

    session.queue.push({ cellId, code })
    const status = this.snapshotStatus(session)
    this.emit({
      kind: 'cell-queued',
      notebookPath: normalized,
      cellId,
      status
    })

    if (!session.draining) {
      void this.drainQueue(session)
    }

    return status
  }

  /** Interrupts the currently executing cell via soft SIGINT while preserving kernel state. */
  interruptKernel(relPath: string): NotebookKernelStatus {
    const { relPath: normalized } = this.resolveNotebook(relPath)
    const session = this.getOrCreateSession(normalized)
    session.queue = []
    session.kernel?.interrupt()
    const status = this.snapshotStatus(session)
    this.emit({ kind: 'status', notebookPath: normalized, status })
    return status
  }

  /** Restarts the notebook kernel (fresh `__main__` namespace and reset execution count). */
  async restartKernel(relPath: string): Promise<NotebookKernelStatus> {
    const { relPath: normalized } = this.resolveNotebook(relPath)
    const session = this.getOrCreateSession(normalized)
    await this.stopSessionKernel(session)
    session.executionCount = 0
    session.error = undefined

    const env = await this.requireSelectedReadyEnv(session)
    await this.ensureKernelReady(session, env)
    const status = this.snapshotStatus(session)
    this.emit({ kind: 'status', notebookPath: normalized, status })
    return status
  }

  /** Shuts down a notebook's running kernel process without clearing its environment selection. */
  async shutdownKernel(relPath: string): Promise<NotebookKernelStatus> {
    const { relPath: normalized } = this.resolveNotebook(relPath)
    const session = this.getOrCreateSession(normalized)
    await this.stopSessionKernel(session)
    session.executionCount = 0
    session.error = undefined
    const status = this.snapshotStatus(session)
    this.emit({ kind: 'status', notebookPath: normalized, status })
    return status
  }

  /** Stops all active Python kernels (called on extension reload/unload/shutdown). */
  async dispose(): Promise<void> {
    const sessions = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.allSettled(sessions.map((session) => this.stopSessionKernel(session)))
  }

  private async requireSelectedReadyEnv(session: NotebookSession): Promise<PythonEnvironment> {
    const store = this.requireStore()
    if (!session.pythonPath) {
      session.pythonPath = store.getNotebookPython(session.notebookPath).pythonPath
    }
    if (!session.pythonPath) {
      throw new Error(
        'No Python environment is selected for this notebook. Select an existing Python 3 interpreter before running cells.'
      )
    }

    const custom = store.listCustomEnvs().find((entry) => entry.pythonPath === session.pythonPath)
    const env = await validatePythonInterpreter(session.pythonPath, {
      labelHint: custom?.label,
      isCustom: Boolean(custom),
      projectPath: this.projectPath
    })
    session.envInfo = env
    if (env.status !== 'ready') {
      session.state = 'error'
      session.error = env.statusMessage ?? `Selected Python interpreter is ${env.status}.`
      throw new Error(session.error)
    }
    return env
  }

  private async ensureKernelReady(
    session: NotebookSession,
    env: PythonEnvironment
  ): Promise<PythonNotebookKernel> {
    if (session.kernel && !session.kernel.stopped) {
      await session.kernel.waitUntilReady()
      return session.kernel
    }

    if (!existsSync(this.workerPath)) {
      throw new Error(`Notebook worker script not found at "${this.workerPath}".`)
    }

    const { absPath } = this.resolveNotebook(session.notebookPath)
    const notebookDir = path.dirname(absPath)
    const cwd = existsSync(notebookDir) ? notebookDir : this.requireProjectPath()

    session.state = 'starting'
    session.error = undefined
    this.emit({
      kind: 'status',
      notebookPath: session.notebookPath,
      status: this.snapshotStatus(session)
    })

    const kernel = new PythonNotebookKernel({
      pythonPath: env.pythonPath,
      workerPath: this.workerPath,
      cwd,
      venvDir: env.venvDir,
      envKind: env.kind,
      onClosed: () => {
        if (session.kernel === kernel) {
          session.kernel = null
          session.runningCellId = null
          if (!session.stopping) {
            session.state = 'stopped'
            this.emit({
              kind: 'status',
              notebookPath: session.notebookPath,
              status: this.snapshotStatus(session)
            })
          }
        }
      }
    })

    session.kernel = kernel
    try {
      await kernel.waitUntilReady()
      if (session.kernel === kernel) {
        session.state = 'idle'
        session.error = undefined
        this.emit({
          kind: 'status',
          notebookPath: session.notebookPath,
          status: this.snapshotStatus(session)
        })
      }
      return kernel
    } catch (error) {
      if (session.kernel === kernel) {
        session.kernel = null
        session.state = 'error'
        session.error = error instanceof Error ? error.message : String(error)
        this.emit({
          kind: 'status',
          notebookPath: session.notebookPath,
          status: this.snapshotStatus(session)
        })
      }
      throw error
    }
  }

  private async drainQueue(session: NotebookSession): Promise<void> {
    if (session.draining) return
    session.draining = true
    try {
      while (session.queue.length > 0 && !session.stopping) {
        const next = session.queue.shift()
        if (!next) break

        let kernel: PythonNotebookKernel
        try {
          const env = await this.requireSelectedReadyEnv(session)
          kernel = await this.ensureKernelReady(session, env)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          session.queue = []
          session.state = 'error'
          session.error = message
          this.emit({
            kind: 'cell-done',
            notebookPath: session.notebookPath,
            cellId: next.cellId,
            executionCount: session.executionCount,
            ok: false,
            error: message,
            status: this.snapshotStatus(session)
          })
          break
        }

        if (session.stopping) break

        session.runningCellId = next.cellId
        session.state = 'busy'
        session.error = undefined

        const result = await kernel.execute(
          next.code,
          `${session.notebookPath}#${next.cellId}`,
          (output: NotebookOutput) => {
            this.emit({
              kind: 'cell-output',
              notebookPath: session.notebookPath,
              cellId: next.cellId,
              output
            })
          },
          (executionCount: number) => {
            session.executionCount = executionCount
            this.emit({
              kind: 'cell-started',
              notebookPath: session.notebookPath,
              cellId: next.cellId,
              executionCount,
              status: this.snapshotStatus(session)
            })
          }
        )

        session.runningCellId = null
        session.executionCount = result.executionCount

        if (!result.ok || result.interrupted) {
          session.queue = []
        }

        session.state = session.kernel && !session.kernel.stopped ? 'idle' : 'stopped'
        const status = this.snapshotStatus(session)

        this.emit({
          kind: 'cell-done',
          notebookPath: session.notebookPath,
          cellId: next.cellId,
          executionCount: result.executionCount,
          ok: result.ok,
          ...(result.interrupted ? { interrupted: true } : {}),
          ...(result.error ? { error: result.error } : {}),
          status
        })

        if (!result.ok || result.interrupted) {
          break
        }
      }
    } finally {
      session.draining = false
    }
  }

  private async stopSessionKernel(session: NotebookSession): Promise<void> {
    session.stopping = true
    session.queue = []
    const kernel = session.kernel
    session.kernel = null
    session.runningCellId = null
    try {
      if (kernel) {
        await kernel.stop()
      }
    } finally {
      session.stopping = false
      session.state = 'stopped'
    }
  }

  private async stopSessionsUsingPython(pythonPath: string, clearBinding: boolean): Promise<void> {
    const matching = [...this.sessions.values()].filter((s) => s.pythonPath === pythonPath)
    for (const session of matching) {
      await this.stopSessionKernel(session)
      if (clearBinding) {
        session.pythonPath = null
        session.envInfo = null
      }
      session.executionCount = 0
      this.emit({
        kind: 'status',
        notebookPath: session.notebookPath,
        status: this.snapshotStatus(session)
      })
    }
  }

  private snapshotStatus(session: NotebookSession): NotebookKernelStatus {
    return {
      notebookPath: session.notebookPath,
      pythonPath: session.pythonPath,
      state: session.state,
      executionCount: session.executionCount,
      runningCellId: session.runningCellId,
      queuedCellIds: session.queue.map((item) => item.cellId),
      ...(session.error ? { error: session.error } : {})
    }
  }

  private emit(event: NotebookRunEvent): void {
    try {
      this.onEvent(event)
    } catch {
      // Isolate listener errors.
    }
  }
}
