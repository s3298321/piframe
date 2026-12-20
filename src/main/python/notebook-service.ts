/**
 * NotebookService: manages vault-registered Python virtual environments, strict notebook
 * venv binding gates, per-notebook persistent kernels, and sequential cell queues.
 */
import { existsSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import type {
  BundledPythonStatus,
  NotebookKernelState,
  NotebookKernelStatus,
  NotebookOutput,
  NotebookRunEvent,
  VenvProgressEvent,
  VenvRecord
} from '../../shared/types'
import { normalizeRelPath, resolveVaultPath } from '../vault/paths'
import {
  bundledPythonPath,
  getBundledPythonStatus,
  notebookWorkerPath
} from './bundled-python'
import { PythonNotebookKernel } from './kernel'
import { createVenv, inspectVenv, repairVenv, resolveVenvExecutable, venvPython } from './venv'

export interface StoredVenvRow {
  path: string
  name: string
  pythonVersion: string
  createdAt: number
  lastUsedAt: number
}

export interface NotebookVaultStore {
  getVaultPath(): string | null
  listVenvs(): StoredVenvRow[]
  getVenv(venvPath: string): StoredVenvRow | null
  upsertVenv(input: { path: string; name: string; pythonVersion: string }): StoredVenvRow
  touchVenv(venvPath: string): void
  deleteVenv(venvPath: string): boolean
  getNotebookVenv(notebookPath: string): string | null
  setNotebookVenv(notebookPath: string, venvPath: string | null): void
}

export interface NotebookServiceOptions {
  vault: NotebookVaultStore
  onNotebookEvent?: (event: NotebookRunEvent) => void
  onVenvProgress?: (event: VenvProgressEvent) => void
  getBundledPythonPath?: () => string
  getBundledPythonStatus?: () => BundledPythonStatus
  getWorkerPath?: () => string
}

interface QueuedCell {
  cellId: string
  code: string
}

interface NotebookSession {
  notebookPath: string
  venvPath: string | null
  kernel: PythonNotebookKernel | null
  state: NotebookKernelState
  executionCount: number
  runningCellId: string | null
  queue: QueuedCell[]
  draining: boolean
  stopping: boolean
  error?: string
}

function canonicalizePath(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) {
    throw new Error('Virtual environment path must not be empty.')
  }
  const abs = resolve(trimmed)
  if (existsSync(abs)) {
    try {
      return realpathSync(abs)
    } catch {
      return abs
    }
  }
  return abs
}

/** Coordinates Python venv lifecycle and persistent Jupyter-style notebook kernels. */
export class NotebookService {
  private readonly vault: NotebookVaultStore
  private readonly onNotebookEvent: (event: NotebookRunEvent) => void
  private readonly onVenvProgress: (event: VenvProgressEvent) => void
  private readonly getBundledPython: () => string
  private readonly getBundledStatus: () => BundledPythonStatus
  private readonly getWorker: () => string
  private readonly sessions = new Map<string, NotebookSession>()

  constructor(options: NotebookServiceOptions) {
    this.vault = options.vault
    this.onNotebookEvent = options.onNotebookEvent ?? (() => {})
    this.onVenvProgress = options.onVenvProgress ?? (() => {})
    this.getBundledPython = options.getBundledPythonPath ?? (() => bundledPythonPath())
    this.getBundledStatus = options.getBundledPythonStatus ?? (() => getBundledPythonStatus())
    this.getWorker = options.getWorkerPath ?? (() => notebookWorkerPath())
  }

  /** Returns availability and version info for the bundled Python runtime. */
  getBundledPythonStatus(): BundledPythonStatus {
    return this.getBundledStatus()
  }

  /** Lists all venvs registered in the active vault with live health inspection. */
  async listVenvs(): Promise<VenvRecord[]> {
    if (this.vault.getVaultPath() === null) {
      return []
    }
    const rows = this.vault.listVenvs()
    const bundled = this.getBundledPython()
    return Promise.all(
      rows.map(async (row) => {
        const health = await inspectVenv(row.path, bundled)
        return {
          path: row.path,
          name: row.name,
          pythonVersion: health.pythonVersion || row.pythonVersion,
          createdAt: row.createdAt,
          lastUsedAt: row.lastUsedAt,
          status: health.status,
          ...(health.statusMessage ? { statusMessage: health.statusMessage } : {})
        }
      })
    )
  }

  /** Creates a new virtual environment using bundled Python and registers it in the vault DB. */
  async createVenv(parentDir: string, name: string): Promise<VenvRecord> {
    this.requireOpenVault()
    const created = await createVenv(parentDir, name, {
      bundledPythonPath: this.getBundledPython(),
      onProgress: (event) => this.emitVenvProgress(event)
    })
    const stored = this.vault.upsertVenv({
      path: created.path,
      name: created.name,
      pythonVersion: created.pythonVersion
    })
    return {
      path: stored.path,
      name: stored.name,
      pythonVersion: stored.pythonVersion,
      createdAt: stored.createdAt,
      lastUsedAt: stored.lastUsedAt,
      status: 'ready'
    }
  }

  /** Validates and registers an existing Python virtual environment folder in the vault DB. */
  async registerExistingVenv(venvPath: string, name?: string): Promise<VenvRecord> {
    this.requireOpenVault()
    const resolvedPath = canonicalizePath(venvPath)
    const health = await inspectVenv(resolvedPath, this.getBundledPython())
    if (health.status !== 'ready' && health.status !== 'needs-repair') {
      throw new Error(
        health.statusMessage ??
          `Selected folder is not a valid Python virtual environment: ${resolvedPath}`
      )
    }

    const displayName =
      typeof name === 'string' && name.trim().length > 0
        ? name.trim()
        : basename(resolvedPath)

    const stored = this.vault.upsertVenv({
      path: resolvedPath,
      name: displayName,
      pythonVersion: health.pythonVersion
    })

    return {
      path: stored.path,
      name: stored.name,
      pythonVersion: stored.pythonVersion,
      createdAt: stored.createdAt,
      lastUsedAt: stored.lastUsedAt,
      status: health.status,
      ...(health.statusMessage ? { statusMessage: health.statusMessage } : {})
    }
  }

  /** Repairs a bundled-Python virtual environment offline and updates its vault record. */
  async repairVenv(venvPath: string): Promise<VenvRecord> {
    this.requireOpenVault()
    const resolvedPath = canonicalizePath(venvPath)

    // Stop any running kernels bound to this venv before relinking its binaries.
    await this.stopSessionsUsingVenv(resolvedPath)

    const health = await repairVenv(resolvedPath, this.getBundledPython(), {
      onProgress: (event) => this.emitVenvProgress(event)
    })

    const existing = this.vault.getVenv(resolvedPath)
    const stored = this.vault.upsertVenv({
      path: resolvedPath,
      name: existing?.name ?? basename(resolvedPath),
      pythonVersion: health.pythonVersion
    })

    return {
      path: stored.path,
      name: stored.name,
      pythonVersion: stored.pythonVersion,
      createdAt: stored.createdAt,
      lastUsedAt: stored.lastUsedAt,
      status: health.status,
      ...(health.statusMessage ? { statusMessage: health.statusMessage } : {})
    }
  }

  /** Unregisters a virtual environment from the vault DB and stops kernels using it. */
  async removeVenv(venvPath: string): Promise<void> {
    this.requireOpenVault()
    const resolvedPath = canonicalizePath(venvPath)
    await this.stopSessionsUsingVenv(resolvedPath, true)
    // Try both canonical and raw path in case the directory was already deleted from disk.
    const removed = this.vault.deleteVenv(resolvedPath)
    if (!removed && resolvedPath !== venvPath) {
      this.vault.deleteVenv(venvPath)
    }
  }

  /** Returns the inspected VenvRecord bound to a notebook, or null if unbound. */
  async getNotebookVenv(notebookPath: string): Promise<VenvRecord | null> {
    if (this.vault.getVaultPath() === null) {
      return null
    }
    const normPath = normalizeRelPath(notebookPath)
    const boundPath = this.vault.getNotebookVenv(normPath)
    if (boundPath === null) {
      return null
    }
    const stored = this.vault.getVenv(boundPath)
    if (stored === null) {
      return null
    }
    const health = await inspectVenv(stored.path, this.getBundledPython())
    return {
      path: stored.path,
      name: stored.name,
      pythonVersion: health.pythonVersion || stored.pythonVersion,
      createdAt: stored.createdAt,
      lastUsedAt: stored.lastUsedAt,
      status: health.status,
      ...(health.statusMessage ? { statusMessage: health.statusMessage } : {})
    }
  }

  /** Binds or unbinds a notebook's virtual environment, stopping any existing kernel for it. */
  async setNotebookVenv(
    notebookPath: string,
    venvPath: string | null
  ): Promise<NotebookKernelStatus> {
    this.requireOpenVault()
    const normPath = normalizeRelPath(notebookPath)
    let resolvedVenv: string | null = null

    if (venvPath !== null) {
      const candidate = canonicalizePath(venvPath)
      const stored = this.vault.getVenv(candidate) ?? this.vault.getVenv(venvPath)
      if (!stored) {
        throw new Error(`Virtual environment is not registered in this vault: ${venvPath}`)
      }
      resolvedVenv = stored.path
    }

    const session = this.getOrCreateSession(normPath)
    await this.stopSessionKernel(session)

    this.vault.setNotebookVenv(normPath, resolvedVenv)
    session.venvPath = resolvedVenv
    session.state = 'stopped'
    session.executionCount = 0
    session.error = undefined

    const status = this.snapshotStatus(session)
    this.emitNotebookEvent({ kind: 'status', notebookPath: normPath, status })
    return status
  }

  /** Returns the current kernel status snapshot for a notebook. */
  getStatus(notebookPath: string): NotebookKernelStatus {
    const normPath = normalizeRelPath(notebookPath)
    const existing = this.sessions.get(normPath)
    if (existing) {
      if (this.vault.getVaultPath() !== null) {
        existing.venvPath = this.vault.getNotebookVenv(normPath)
      }
      return this.snapshotStatus(existing)
    }
    const boundVenv =
      this.vault.getVaultPath() !== null ? this.vault.getNotebookVenv(normPath) : null
    return {
      notebookPath: normPath,
      venvPath: boundVenv,
      state: 'stopped',
      executionCount: 0,
      runningCellId: null,
      queuedCellIds: []
    }
  }

  /**
   * Enforces the strict venv gate and queues a cell for sequential execution.
   * Rejects immediately if the notebook has no bound venv or if its venv is not ready.
   */
  async runCell(args: {
    notebookPath: string
    cellId: string
    code: string
  }): Promise<NotebookKernelStatus> {
    this.requireOpenVault()
    const normPath = normalizeRelPath(args.notebookPath)
    const boundVenv = this.vault.getNotebookVenv(normPath)
    if (boundVenv === null) {
      throw new Error(
        'No Python virtual environment is selected for this notebook. Select or create a virtual environment before running cells.'
      )
    }

    const session = this.getOrCreateSession(normPath)
    const warmExe = resolveVenvExecutable(boundVenv)
    const warmKernelValid =
      session.kernel !== null &&
      !session.kernel.stopped &&
      session.venvPath === boundVenv &&
      warmExe !== null &&
      existsSync(warmExe)

    if (!warmKernelValid) {
      const health = await inspectVenv(boundVenv, this.getBundledPython())
      if (health.status !== 'ready') {
        if (health.status === 'needs-repair') {
          throw new Error(
            health.statusMessage ??
              'The selected virtual environment needs repair before running cells.'
          )
        }
        if (health.status === 'missing') {
          throw new Error(
            'The selected virtual environment directory no longer exists. Select or create a virtual environment.'
          )
        }
        throw new Error(
          health.statusMessage ?? 'The selected Python virtual environment is invalid.'
        )
      }
    }

    this.vault.touchVenv(boundVenv)

    if (session.venvPath !== boundVenv) {
      await this.stopSessionKernel(session)
      session.venvPath = boundVenv
    }

    session.error = undefined
    session.queue.push({ cellId: args.cellId, code: args.code })

    const status = this.snapshotStatus(session)
    this.emitNotebookEvent({
      kind: 'cell-queued',
      notebookPath: normPath,
      cellId: args.cellId,
      status
    })

    void this.drainQueue(session)
    return status
  }

  /** Sends soft `SIGINT` to interrupt the currently running cell and clears queued cells. */
  async interrupt(notebookPath: string): Promise<NotebookKernelStatus> {
    const normPath = normalizeRelPath(notebookPath)
    const session = this.sessions.get(normPath)
    if (!session) {
      return this.getStatus(normPath)
    }
    session.queue = []
    session.kernel?.interrupt()
    const status = this.snapshotStatus(session)
    this.emitNotebookEvent({ kind: 'status', notebookPath: normPath, status })
    return status
  }

  /** Stops the notebook kernel and starts a fresh kernel if a ready venv is bound. */
  async restart(notebookPath: string): Promise<NotebookKernelStatus> {
    this.requireOpenVault()
    const normPath = normalizeRelPath(notebookPath)
    const session = this.getOrCreateSession(normPath)
    await this.stopSessionKernel(session)

    const boundVenv = this.vault.getNotebookVenv(normPath)
    session.venvPath = boundVenv
    session.executionCount = 0
    session.error = undefined

    if (boundVenv !== null) {
      const health = await inspectVenv(boundVenv, this.getBundledPython())
      if (health.status === 'ready') {
        await this.ensureKernelReady(session, boundVenv)
      }
    }

    const status = this.snapshotStatus(session)
    this.emitNotebookEvent({ kind: 'status', notebookPath: normPath, status })
    return status
  }

  /** Stops the notebook kernel process and clears any pending queued cells. */
  async stop(notebookPath: string): Promise<NotebookKernelStatus> {
    const normPath = normalizeRelPath(notebookPath)
    const session = this.sessions.get(normPath)
    if (!session) {
      return this.getStatus(normPath)
    }
    await this.stopSessionKernel(session)
    session.executionCount = 0
    session.error = undefined
    const status = this.snapshotStatus(session)
    this.emitNotebookEvent({ kind: 'status', notebookPath: normPath, status })
    return status
  }

  /** Stops and removes running notebook sessions matching a vault file or folder prefix. */
  async stopSessionsForPrefix(relPath: string): Promise<void> {
    let normPrefix: string
    try {
      normPrefix = normalizeRelPath(relPath)
    } catch {
      return
    }
    if (!normPrefix) return

    const matchingKeys: string[] = []
    for (const key of this.sessions.keys()) {
      if (key === normPrefix || key.startsWith(`${normPrefix}/`)) {
        matchingKeys.push(key)
      }
    }

    for (const key of matchingKeys) {
      const session = this.sessions.get(key)
      if (!session) continue
      this.sessions.delete(key)
      await this.stopSessionKernel(session)
      session.executionCount = 0
      this.emitNotebookEvent({
        kind: 'status',
        notebookPath: session.notebookPath,
        status: this.snapshotStatus(session)
      })
    }
  }

  /** Stops and disposes all running notebook kernels (called on vault switch and quit). */
  async disposeAll(): Promise<void> {
    const activeSessions = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.allSettled(activeSessions.map((session) => this.stopSessionKernel(session)))
  }

  private requireOpenVault(): string {
    const vaultPath = this.vault.getVaultPath()
    if (vaultPath === null) {
      throw new Error('No vault is currently open.')
    }
    return vaultPath
  }

  private getOrCreateSession(normPath: string): NotebookSession {
    let session = this.sessions.get(normPath)
    if (!session) {
      const boundVenv =
        this.vault.getVaultPath() !== null ? this.vault.getNotebookVenv(normPath) : null
      session = {
        notebookPath: normPath,
        venvPath: boundVenv,
        kernel: null,
        state: 'stopped',
        executionCount: 0,
        runningCellId: null,
        queue: [],
        draining: false,
        stopping: false
      }
      this.sessions.set(normPath, session)
    }
    return session
  }

  private resolveNotebookCwd(normPath: string): string {
    const vaultPath = this.vault.getVaultPath()
    if (vaultPath === null) {
      return process.cwd()
    }
    try {
      const absNotebook = resolveVaultPath(vaultPath, normPath)
      const dir = dirname(absNotebook)
      if (existsSync(dir) && statSync(dir).isDirectory()) {
        return dir
      }
    } catch {
      // Fall back to vault root if the notebook path cannot be resolved yet.
    }
    return vaultPath
  }

  private async ensureKernelReady(
    session: NotebookSession,
    venvDir: string
  ): Promise<PythonNotebookKernel> {
    if (session.kernel && !session.kernel.stopped && session.venvPath === venvDir) {
      await session.kernel.waitUntilReady()
      return session.kernel
    }

    if (session.kernel) {
      await session.kernel.stop()
      session.kernel = null
    }

    session.venvPath = venvDir
    session.state = 'starting'
    session.error = undefined
    this.emitNotebookEvent({
      kind: 'status',
      notebookPath: session.notebookPath,
      status: this.snapshotStatus(session)
    })

    const cwd = this.resolveNotebookCwd(session.notebookPath)
    const pythonPath = resolveVenvExecutable(venvDir) ?? venvPython(venvDir)
    const kernel = new PythonNotebookKernel({
      pythonPath,
      workerPath: this.getWorker(),
      cwd,
      venvDir,
      onClosed: () => {
        if (session.kernel === kernel) {
          session.kernel = null
          if (!session.stopping) {
            session.state = 'stopped'
            session.runningCellId = null
            this.emitNotebookEvent({
              kind: 'status',
              notebookPath: session.notebookPath,
              status: this.snapshotStatus(session)
            })
          }
        }
      }
    })
    session.kernel = kernel
    await kernel.waitUntilReady()
    session.state = 'idle'
    return kernel
  }

  private async drainQueue(session: NotebookSession): Promise<void> {
    if (session.draining) {
      return
    }
    session.draining = true
    try {
      while (session.queue.length > 0 && !session.stopping) {
        const next = session.queue.shift()
        if (!next) break

        const venvPath = session.venvPath
        if (venvPath === null) {
          session.queue = []
          session.state = 'error'
          session.error = 'No virtual environment is bound to this notebook.'
          this.emitNotebookEvent({
            kind: 'cell-done',
            notebookPath: session.notebookPath,
            cellId: next.cellId,
            executionCount: session.executionCount,
            ok: false,
            error: session.error,
            status: this.snapshotStatus(session)
          })
          break
        }

        let kernel: PythonNotebookKernel
        try {
          kernel = await this.ensureKernelReady(session, venvPath)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          session.queue = []
          session.state = 'error'
          session.error = message
          this.emitNotebookEvent({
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

        if (session.stopping) {
          break
        }

        session.runningCellId = next.cellId
        session.state = 'busy'
        session.error = undefined

        const result = await kernel.execute(
          next.code,
          `${session.notebookPath}#${next.cellId}`,
          (output: NotebookOutput) => {
            this.emitNotebookEvent({
              kind: 'cell-output',
              notebookPath: session.notebookPath,
              cellId: next.cellId,
              output
            })
          },
          (executionCount: number) => {
            session.executionCount = executionCount
            this.emitNotebookEvent({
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

        // Abort remaining queued cells on error or interrupt.
        if (!result.ok || result.interrupted) {
          session.queue = []
        }

        session.state = session.kernel && !session.kernel.stopped ? 'idle' : 'stopped'
        const status = this.snapshotStatus(session)

        this.emitNotebookEvent({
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

  private async stopSessionsUsingVenv(
    venvPath: string,
    clearBinding = false
  ): Promise<void> {
    const matching = [...this.sessions.values()].filter((s) => s.venvPath === venvPath)
    for (const session of matching) {
      await this.stopSessionKernel(session)
      if (clearBinding) {
        session.venvPath = null
      }
      session.executionCount = 0
      this.emitNotebookEvent({
        kind: 'status',
        notebookPath: session.notebookPath,
        status: this.snapshotStatus(session)
      })
    }
  }

  private snapshotStatus(session: NotebookSession): NotebookKernelStatus {
    return {
      notebookPath: session.notebookPath,
      venvPath: session.venvPath,
      state: session.state,
      executionCount: session.executionCount,
      runningCellId: session.runningCellId,
      queuedCellIds: session.queue.map((item) => item.cellId),
      ...(session.error ? { error: session.error } : {})
    }
  }

  private emitNotebookEvent(event: NotebookRunEvent): void {
    try {
      this.onNotebookEvent(event)
    } catch {
      // Isolate listener errors.
    }
  }

  private emitVenvProgress(event: VenvProgressEvent): void {
    try {
      this.onVenvProgress(event)
    } catch {
      // Isolate listener errors.
    }
  }
}
