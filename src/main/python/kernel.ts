/**
 * Persistent Python notebook kernel process runner communicating with `worker.py` over fd 3/4.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import type {
  NotebookDisplayDataOutput,
  NotebookErrorOutput,
  NotebookExecuteResultOutput,
  NotebookMimeBundle,
  NotebookOutput,
  NotebookStreamOutput
} from '../../shared/types'
import { childEnv, notebookProcessEnv } from './venv'

const STARTUP_TIMEOUT_MS = 15_000
const STREAM_COALESCE_MS = 25
const MAX_STREAM_BYTES = 2 * 1024 * 1024

export interface PythonNotebookKernelOptions {
  /** Absolute path to the Python interpreter (typically `venvPython(venvDir)`). */
  pythonPath: string
  /** Absolute path to `resources/notebook/worker.py`. */
  workerPath: string
  /** Working directory for cell execution (typically the notebook's directory). */
  cwd: string
  /** Optional venv root directory for configuring `VIRTUAL_ENV` and `PATH`. */
  venvDir?: string
  /** Called once the child process exits. */
  onClosed?: () => void
}

export interface KernelExecutionResult {
  executionCount: number
  ok: boolean
  interrupted: boolean
  error?: string
  outputs: NotebookOutput[]
}

interface WorkerReadyEvent {
  type: 'ready'
}

interface WorkerStreamEvent {
  type: 'stream'
  runId: string
  name: 'stdout' | 'stderr'
  text: string
}

interface WorkerExecuteResultEvent {
  type: 'execute_result'
  runId: string
  execution_count: number | null
  data: NotebookMimeBundle
  metadata?: Record<string, unknown>
}

interface WorkerDisplayDataEvent {
  type: 'display_data'
  runId: string
  data: NotebookMimeBundle
  metadata?: Record<string, unknown>
}

interface WorkerErrorEvent {
  type: 'error'
  runId: string
  ename: string
  evalue: string
  traceback: string[]
}

interface WorkerDoneEvent {
  type: 'done'
  runId: string
  status: 'ok' | 'error'
  execution_count?: number
}

type WorkerEvent =
  | WorkerReadyEvent
  | WorkerStreamEvent
  | WorkerExecuteResultEvent
  | WorkerDisplayDataEvent
  | WorkerErrorEvent
  | WorkerDoneEvent

interface ActiveRun {
  runId: string
  executionCount: number
  streamBytes: number
  truncated: boolean
  hasError: boolean
  interrupted: boolean
  errorMessage?: string
  outputs: NotebookOutput[]
  pendingStream: { name: 'stdout' | 'stderr'; text: string } | null
  streamTimer: ReturnType<typeof setTimeout> | null
  onOutput: (output: NotebookOutput) => void
  resolve: (result: KernelExecutionResult) => void
}

/** Manages a persistent detached Python kernel worker process for a notebook. */
export class PythonNotebookKernel {
  readonly generation: string = randomUUID()
  private readonly child: ChildProcess
  private readonly readyPromise: Promise<void>
  private readonly closedPromise: Promise<void>
  private readonly onClosedCallback: () => void
  private readyResolved = false
  private closing = false
  private count = 0
  private active: ActiveRun | null = null

  constructor(options: PythonNotebookKernelOptions) {
    this.onClosedCallback = options.onClosed ?? (() => {})
    const env = options.venvDir
      ? notebookProcessEnv(options.venvDir)
      : childEnv({
          base: process.env,
          extra: {
            PYTHONHOME: null,
            PYTHONPATH: null,
            PYTHONNOUSERSITE: '1',
            PYTHONUNBUFFERED: '1',
            PYTHONIOENCODING: 'utf-8',
            MPLBACKEND: 'Agg'
          }
        })

    this.child = spawn(options.pythonPath, ['-u', options.workerPath], {
      cwd: options.cwd,
      env,
      detached: true,
      stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe']
    })

    let resolveReady!: () => void
    let rejectReady!: (error: Error) => void
    this.readyPromise = new Promise<void>((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })
    // Prevent unhandled rejections if stop() happens before waitUntilReady() or execute().
    void this.readyPromise.catch(() => {})

    const startupTimer = setTimeout(() => {
      rejectReady(new Error('Python kernel worker did not become ready within 15 seconds.'))
      void this.stop()
    }, STARTUP_TIMEOUT_MS)

    const eventStream = this.child.stdio[4] as Readable
    const lines = createInterface({ input: eventStream })

    lines.on('line', (line) => {
      let event: WorkerEvent
      try {
        event = JSON.parse(line) as WorkerEvent
      } catch {
        rejectReady(new Error('Invalid protocol message received from Python kernel worker.'))
        void this.stop()
        return
      }

      if (event.type === 'ready') {
        clearTimeout(startupTimer)
        this.readyResolved = true
        resolveReady()
        return
      }

      this.handleWorkerEvent(event)
    })

    this.closedPromise = new Promise<void>((resolve) => {
      this.child.once('close', () => {
        if (this.child.pid) {
          try {
            process.kill(-this.child.pid, 'SIGKILL')
          } catch {
            // Process group already exited.
          }
        }
        clearTimeout(startupTimer)
        rejectReady(new Error('Python kernel worker exited before becoming ready.'))
        if (this.active !== null) {
          this.flushPendingStream(this.active)
          if (!this.closing) {
            const crashOutput: NotebookErrorOutput = {
              output_type: 'error',
              ename: 'KernelError',
              evalue: 'Python kernel exited unexpectedly. Restart the kernel to continue.',
              traceback: ['KernelError: Python kernel exited unexpectedly. Restart the kernel to continue.']
            }
            this.emitOutput(this.active, crashOutput)
            this.active.hasError = true
            this.active.errorMessage = crashOutput.evalue
          } else {
            this.active.interrupted = true
          }
          this.finishActiveRun(false)
        }
        lines.close()
        this.onClosedCallback()
        resolve()
      })
    })

    this.child.on('error', (error) => {
      clearTimeout(startupTimer)
      rejectReady(error instanceof Error ? error : new Error(String(error)))
    })
  }

  /** Returns the current sequential execution count for this kernel generation. */
  get executionCount(): number {
    return this.count
  }

  /** Returns true while a cell is actively executing. */
  get busy(): boolean {
    return this.active !== null
  }

  /** Returns true if the kernel has stopped or is shutting down. */
  get stopped(): boolean {
    return this.closing || this.child.exitCode !== null || this.child.signalCode !== null
  }

  /** Returns true once the worker has signaled readiness. */
  get isReady(): boolean {
    return this.readyResolved && !this.stopped
  }

  /** Waits until the Python worker finishes booting and signals ready. */
  async waitUntilReady(): Promise<void> {
    await this.readyPromise
  }

  /** Executes a cell in the persistent `__main__` namespace and streams `NotebookOutput` events. */
  async execute(
    code: string,
    filename: string,
    onOutput: (output: NotebookOutput) => void,
    onStarted?: (executionCount: number) => void
  ): Promise<KernelExecutionResult> {
    if (this.busy || this.stopped) {
      throw new Error('The Python kernel is busy or stopped.')
    }

    const runId = randomUUID()
    const execCount = ++this.count

    let resolveRun!: (result: KernelExecutionResult) => void
    const resultPromise = new Promise<KernelExecutionResult>((resolve) => {
      resolveRun = resolve
    })

    const active: ActiveRun = {
      runId,
      executionCount: execCount,
      streamBytes: 0,
      truncated: false,
      hasError: false,
      interrupted: false,
      outputs: [],
      pendingStream: null,
      streamTimer: null,
      onOutput,
      resolve: resolveRun
    }
    this.active = active

    try {
      await this.readyPromise
      if (this.closing || this.active !== active) {
        return resultPromise
      }
      onStarted?.(execCount)
      const controlIn = this.child.stdio[3] as Writable
      const payload = `${JSON.stringify({
        type: 'run',
        runId,
        code,
        filename,
        executionCount: execCount
      })}\n`
      controlIn.write(payload, (error) => {
        if (error) {
          void this.stop()
        }
      })
    } catch (error) {
      if (this.active === active) {
        const message = error instanceof Error ? error.message : String(error)
        const errOutput: NotebookErrorOutput = {
          output_type: 'error',
          ename: 'KernelError',
          evalue: message,
          traceback: [`KernelError: ${message}`]
        }
        this.emitOutput(active, errOutput)
        active.hasError = true
        active.errorMessage = message
        this.finishActiveRun(false)
      }
    }

    return resultPromise
  }

  /** Sends soft `SIGINT` to the kernel process group to interrupt execution without killing state. */
  interrupt(): boolean {
    const pid = this.child.pid
    if (!pid || this.stopped) {
      return false
    }
    try {
      process.kill(-pid, 'SIGINT')
      return true
    } catch {
      return false
    }
  }

  /** Stops the kernel process group (`SIGTERM`, then `SIGKILL` after 1 second). */
  async stop(): Promise<void> {
    if (this.closing) {
      return this.closedPromise
    }
    this.closing = true
    const pid = this.child.pid
    const killGroup = (signal: NodeJS.Signals): void => {
      if (!pid) return
      try {
        process.kill(-pid, signal)
      } catch {
        // Process group already gone.
      }
    }
    killGroup('SIGTERM')
    const killTimer = setTimeout(() => {
      killGroup('SIGKILL')
    }, 1_000)
    await this.closedPromise
    clearTimeout(killTimer)
    killGroup('SIGKILL')
  }

  private handleWorkerEvent(event: Exclude<WorkerEvent, WorkerReadyEvent>): void {
    const active = this.active
    if (!active || event.runId !== active.runId) {
      return
    }

    switch (event.type) {
      case 'stream': {
        this.handleStreamEvent(active, event)
        break
      }
      case 'execute_result': {
        this.flushPendingStream(active)
        const output: NotebookExecuteResultOutput = {
          output_type: 'execute_result',
          execution_count: event.execution_count,
          data: event.data,
          metadata: event.metadata ?? {}
        }
        this.emitOutput(active, output)
        break
      }
      case 'display_data': {
        this.flushPendingStream(active)
        const output: NotebookDisplayDataOutput = {
          output_type: 'display_data',
          data: event.data,
          metadata: event.metadata ?? {}
        }
        this.emitOutput(active, output)
        break
      }
      case 'error': {
        this.flushPendingStream(active)
        const output: NotebookErrorOutput = {
          output_type: 'error',
          ename: event.ename,
          evalue: event.evalue,
          traceback: Array.isArray(event.traceback) ? event.traceback : []
        }
        active.hasError = true
        if (event.ename === 'KeyboardInterrupt') {
          active.interrupted = true
        }
        active.errorMessage = event.evalue ? `${event.ename}: ${event.evalue}` : event.ename
        this.emitOutput(active, output)
        break
      }
      case 'done': {
        this.flushPendingStream(active)
        this.finishActiveRun(event.status === 'ok' && !active.hasError)
        break
      }
    }
  }

  private handleStreamEvent(active: ActiveRun, event: WorkerStreamEvent): void {
    const remaining = MAX_STREAM_BYTES - active.streamBytes
    if (remaining <= 0) {
      active.truncated = true
      return
    }

    const buffer = Buffer.from(event.text, 'utf8')
    let text = buffer.subarray(0, remaining).toString('utf8')
    if (buffer.length > remaining) {
      text = `${text.replace(/\uFFFD$/, '')}\n... [output truncated]\n`
      active.truncated = true
    }
    active.streamBytes += Buffer.byteLength(text, 'utf8')
    if (!text) return

    if (active.pendingStream && active.pendingStream.name !== event.name) {
      this.flushPendingStream(active)
    }

    if (active.pendingStream) {
      active.pendingStream.text += text
    } else {
      active.pendingStream = { name: event.name, text }
    }

    if (active.streamTimer === null) {
      active.streamTimer = setTimeout(() => {
        active.streamTimer = null
        if (this.active === active) {
          this.flushPendingStream(active)
        }
      }, STREAM_COALESCE_MS)
    }
  }

  private flushPendingStream(active: ActiveRun): void {
    if (active.streamTimer !== null) {
      clearTimeout(active.streamTimer)
      active.streamTimer = null
    }
    if (active.pendingStream === null) {
      return
    }
    const output: NotebookStreamOutput = {
      output_type: 'stream',
      name: active.pendingStream.name,
      text: active.pendingStream.text
    }
    active.pendingStream = null
    this.emitOutput(active, output)
  }

  private emitOutput(active: ActiveRun, output: NotebookOutput): void {
    // Merge adjacent stream chunks in the collected summary array while streaming deltas live.
    const last = active.outputs.at(-1)
    if (
      output.output_type === 'stream' &&
      last?.output_type === 'stream' &&
      last.name === output.name
    ) {
      last.text += output.text
    } else {
      active.outputs.push(output)
    }
    try {
      active.onOutput(output)
    } catch {
      // Isolate listener errors from kernel control loop.
    }
  }

  private finishActiveRun(ok: boolean): void {
    const active = this.active
    if (!active) return
    if (active.streamTimer !== null) {
      clearTimeout(active.streamTimer)
      active.streamTimer = null
    }
    this.active = null
    active.resolve({
      executionCount: active.executionCount,
      ok,
      interrupted: active.interrupted,
      ...(active.errorMessage ? { error: active.errorMessage } : {}),
      outputs: active.outputs
    })
  }
}
