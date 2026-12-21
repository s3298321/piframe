/**
 * `PiProcessPool` — hybrid process pool for headless `pi --mode rpc`.
 *
 * Strategy:
 * - **Lazy start:** Zero processes are spawned until chat/RPC interaction actually happens.
 * - **1 reusable warm process:** Switching between idle sessions reuses the warm process via `switch_session`.
 * - **On-demand concurrency:** If the warm process is busy (streaming or awaiting an extension dialog)
 *   on Session A and Session B needs live RPC work, a second `PiRpcProcess` is spawned for Session B.
 * - **Auto-reap:** Whenever >1 process is alive, any secondary process that becomes idle is scheduled
 *   for graceful shutdown after `idleReapMs` (default 60s), leaving at most 1 warm idle process.
 */

import type { PiStreamEvent } from '../../shared/types'
import { PiRpcProcess, type PiRpcProcessOptions } from './rpc-process'

const DEFAULT_IDLE_REAP_MS = 60_000

export interface PiProcessPoolOptions {
  /** Spawn configuration factory supplied by `PiRpcService`. */
  getSpawnConfig: () => {
    binaryPath: string
    cwd: string
    sessionsDir: string
    trustFlags: string[]
    env?: NodeJS.ProcessEnv
    extensionPaths?: string[]
  }
  /** Optional custom process factory (for unit tests). */
  createProcess?: (opts: PiRpcProcessOptions) => PiRpcProcess
  /** Idle reap timeout for secondary processes when >1 process is alive. */
  idleReapMs?: number
  onEvent: (event: PiStreamEvent) => void
  onProcessSettled?: (sessionId: string) => void
}

interface PoolSlot {
  proc: PiRpcProcess
  reapTimer: ReturnType<typeof setTimeout> | null
}

export class PiProcessPool {
  private readonly opts: PiProcessPoolOptions
  private readonly idleReapMs: number
  private readonly slots = new Set<PoolSlot>()
  private readonly spawnFactory: (opts: PiRpcProcessOptions) => PiRpcProcess

  constructor(opts: PiProcessPoolOptions) {
    this.opts = opts
    this.idleReapMs = opts.idleReapMs ?? DEFAULT_IDLE_REAP_MS
    this.spawnFactory = opts.createProcess ?? ((o) => new PiRpcProcess(o))
  }

  /** Number of currently alive `pi --mode rpc` processes in this pool. */
  get size(): number {
    this.pruneDeadSlots()
    return this.slots.size
  }

  /** Returns the alive process currently bound to `sessionId`, if any. */
  getProcessForSession(sessionId: string): PiRpcProcess | null {
    this.pruneDeadSlots()
    for (const slot of this.slots) {
      if (slot.proc.sessionId === sessionId) {
        return slot.proc
      }
    }
    return null
  }

  /** Returns any alive process (preferring an idle warm one) for catalog/status queries. */
  async getAnyProcess(): Promise<PiRpcProcess> {
    this.pruneDeadSlots()
    for (const slot of this.slots) {
      if (!slot.proc.isBusy) {
        this.cancelReap(slot)
        return slot.proc
      }
    }
    for (const slot of this.slots) {
      return slot.proc
    }
    const slot = await this.spawnSlot({})
    return slot.proc
  }

  /**
   * Acquires a `PiRpcProcess` positioned on the given session (`sessionId` + `sessionFile`).
   * - If already mounted on a live process, returns that process.
   * - Else if an idle process exists in the pool, switches it via `switch_session`.
   * - Else (all existing processes are busy streaming or none exist), spawns a new process directly on `sessionFile`.
   */
  async acquireForSession(sessionId: string, sessionFile: string): Promise<PiRpcProcess> {
    this.pruneDeadSlots()

    // 1. Already mounted on a live process?
    for (const slot of this.slots) {
      if (slot.proc.sessionId === sessionId) {
        this.cancelReap(slot)
        return slot.proc
      }
    }

    // 2. Reuse an idle process via `switch_session`.
    for (const slot of this.slots) {
      if (!slot.proc.isBusy) {
        this.cancelReap(slot)
        const switched = await slot.proc.switchSession(sessionFile)
        if (!switched.cancelled) {
          slot.proc.setBoundSession(switched.sessionId ?? sessionId, switched.sessionFile ?? sessionFile)
          return slot.proc
        }
      }
    }

    // 3. All live processes are busy (or pool is empty): spawn a dedicated process on this sessionFile.
    const slot = await this.spawnSlot({ sessionFile, initialSessionId: sessionId })
    return slot.proc
  }

  /**
   * Creates a brand-new persisted session in `--session-dir`:
   * - Reuses an idle process via `new_session` if available.
   * - Otherwise spawns a fresh `pi --mode rpc` process (which initializes a new session file automatically).
   */
  async acquireForNewSession(): Promise<{
    proc: PiRpcProcess
    sessionId: string
    sessionFile: string
  }> {
    this.pruneDeadSlots()

    for (const slot of this.slots) {
      if (!slot.proc.isBusy) {
        this.cancelReap(slot)
        const created = await slot.proc.newSession()
        if (!created.cancelled && created.sessionId && created.sessionFile) {
          return {
            proc: slot.proc,
            sessionId: created.sessionId,
            sessionFile: created.sessionFile
          }
        }
      }
    }

    const slot = await this.spawnSlot({})
    const state = await slot.proc.getState()
    if (!state.sessionId || !state.sessionFile) {
      throw new Error('pi --mode rpc did not return a sessionId/sessionFile on startup.')
    }
    return {
      proc: slot.proc,
      sessionId: state.sessionId,
      sessionFile: state.sessionFile
    }
  }

  /** Shuts down the process bound to `sessionId` if any (e.g. before deleting that session file). */
  async releaseSession(sessionId: string): Promise<void> {
    this.pruneDeadSlots()
    for (const slot of [...this.slots]) {
      if (slot.proc.sessionId === sessionId) {
        this.cancelReap(slot)
        this.slots.delete(slot)
        await slot.proc.shutdown()
      }
    }
  }

  /** Returns all session IDs currently streaming or awaiting dialog input. */
  getBusySessionIds(): Set<string> {
    this.pruneDeadSlots()
    const busy = new Set<string>()
    for (const slot of this.slots) {
      if (slot.proc.isBusy && slot.proc.sessionId) {
        busy.add(slot.proc.sessionId)
      }
    }
    return busy
  }

  /** Gracefully shuts down all live processes in the pool. */
  async disposeAll(): Promise<void> {
    const all = [...this.slots]
    this.slots.clear()
    await Promise.all(
      all.map(async (slot) => {
        this.cancelReap(slot)
        await slot.proc.shutdown()
      })
    )
  }

  private async spawnSlot(args: {
    sessionFile?: string
    initialSessionId?: string | null
  }): Promise<PoolSlot> {
    const cfg = this.opts.getSpawnConfig()
    const slot: PoolSlot = {
      proc: null as unknown as PiRpcProcess,
      reapTimer: null
    }

    const proc = this.spawnFactory({
      binaryPath: cfg.binaryPath,
      cwd: cfg.cwd,
      sessionsDir: cfg.sessionsDir,
      sessionFile: args.sessionFile,
      trustFlags: cfg.trustFlags,
      extensionPaths: cfg.extensionPaths,
      env: cfg.env,
      initialSessionId: args.initialSessionId ?? null,
      onEvent: (event) => {
        this.opts.onEvent(event)
        if (event.type === 'agent_end') {
          if (event.sessionId) {
            this.opts.onProcessSettled?.(event.sessionId)
          }
          this.scheduleReapCheck()
        } else if (event.type === 'extension_dialog' && event.pending === null) {
          this.scheduleReapCheck()
        }
      },
      onExit: () => {
        this.cancelReap(slot)
        this.slots.delete(slot)
      }
    })

    slot.proc = proc
    this.slots.add(slot)

    // Handshake with `get_state` so we fail fast if `pi` cannot boot and immediately learn sessionId/sessionFile.
    try {
      await proc.getState()
    } catch (err) {
      this.cancelReap(slot)
      this.slots.delete(slot)
      await proc.shutdown().catch(() => {})
      throw err
    }

    return slot
  }

  private scheduleReapCheck(): void {
    this.pruneDeadSlots()
    if (this.slots.size <= 1) return

    const idleSlots = [...this.slots].filter((slot) => !slot.proc.isBusy)
    // Keep at most 1 warm idle slot; schedule all excess idle slots for reaping.
    const toReap = idleSlots.slice(1)
    for (const slot of toReap) {
      if (slot.reapTimer !== null) continue
      slot.reapTimer = setTimeout(() => {
        slot.reapTimer = null
        this.pruneDeadSlots()
        if (this.slots.size <= 1 || slot.proc.isBusy || !this.slots.has(slot)) {
          return
        }
        this.slots.delete(slot)
        void slot.proc.shutdown().catch(() => {})
      }, this.idleReapMs)
      slot.reapTimer.unref()
    }
  }

  private cancelReap(slot: PoolSlot): void {
    if (slot.reapTimer !== null) {
      clearTimeout(slot.reapTimer)
      slot.reapTimer = null
    }
  }

  private pruneDeadSlots(): void {
    for (const slot of [...this.slots]) {
      if (!slot.proc.isAlive) {
        this.cancelReap(slot)
        this.slots.delete(slot)
      }
    }
  }
}
