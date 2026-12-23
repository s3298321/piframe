/**
 * Persistent Python 3 kernel process communicating with `resources/worker.py`
 * over dedicated control file descriptors (fd 3 requests, fd 4 events).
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
  NotebookStreamOutput,
  PythonEnvKind
} from '../shared/types'
import { pythonProcessEnv } from './python-env'

const STARTUP_TIMEOUT_MS = 15_000
const STREAM_COALESCE_MS = 25
const MAX_STREAM_BYTES = 1024 * 1024

export interface PythonKernelOptions {
  pythonPath: string
  workerPath: string
  cwd: string
  venvDir?: string
  envKind?: PythonEnvKind
  onClosed?: () => void
}

export interface KernelRunResult {
  runId: string
  executionCount: number
  ok: boolean
  interrupted: boolean
  truncated: boolean
  outputs: NotebookOutput[]
}

type WorkerEvent =
  | { type: 'ready' }
  | { type: 'stream'; runId: string; name: 'stdout' | 'stderr'; text: string }
  | {
      type: 'execute_result'
      runId: string
      execution_count: number | null
      data: NotebookMimeBundle
      metadata?: Record<string, unknown>
    }
  | {
      type: 'display_data'
      runId: string
      data: NotebookMimeBundle
      metadata?: Record<string, unknown>
    }
  | { type: 'error'; runId: string; ename: string; evalue: string; traceback: string[] }
  | { type: 'done'; runId: string; status: 'ok' | 'error'; execution_count?: number }

interface ActiveRun {
  runId: string
  executionCount: number
  streamBytes: number
  truncated: boolean
  hasError: boolean
  interrupted: boolean
  outputs: NotebookOutput[]
  pendingStream: { name: 'stdout' | 'stderr'; text: string } | null
  streamTimer: ReturnType<typeof setTimeout> | null
  onUpdate: (outputs: NotebookOutput[], truncated: boolean) => void
  resolve: (result: KernelRunResult) => void
}

export class PythonKernel {
  readonly generation: string = randomUUID()
  private readonly child: ChildProcess
  private readonly reqPipe: Writable
  private readonly readyPromise: Promise<void>
  private readonly closedPromise: Promise<void>
  private readonly onClosedCallback?: () => void
  private readyResolved = false
  private closing = false
  private _stopped = false
  private count = 0
  private activeRun: ActiveRun | null = null

  constructor(options: PythonKernelOptions) {
    this.onClosedCallback = options.onClosed
    const env = pythonProcessEnv({
      venvDir: options.venvDir,
      kind: options.envKind,
      pythonPath: options.pythonPath
    })

    this.child = spawn(options.pythonPath, ['-u', options.workerPath], {
      cwd: options.cwd,
      env,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe']
    })

    const reqStream = this.child.stdio[3] as Writable | null
    const evtStream = this.child.stdio[4] as Readable | null
    if (!reqStream || !evtStream) {
      throw new Error('Failed to open Python kernel control pipes (fd 3/4).')
    }
    this.reqPipe = reqStream
    this.reqPipe.on('error', () => undefined)

    let resolveReady!: () => void
    let rejectReady!: (err: Error) => void
    this.readyPromise = new Promise<void>((res, rej) => {
      resolveReady = res
      rejectReady = rej
    })

    let resolveClosed!: () => void
    this.closedPromise = new Promise<void>((res) => {
      resolveClosed = res
    })

    let stderrTail = ''
    this.child.stderr?.on('data', (buf: Buffer) => {
      stderrTail = (stderrTail + buf.toString('utf8')).slice(-2000)
    })

    const startupTimer = setTimeout(() => {
      if (!this.readyResolved) {
        rejectReady(new Error(`Python kernel timed out starting.${stderrTail ? ` ${stderrTail}` : ''}`))
        void this.stop()
      }
    }, STARTUP_TIMEOUT_MS)

    const rl = createInterface({ input: evtStream, crlfDelay: Infinity })
    rl.on('line', (line) => {
      if (!line.trim()) return
      let evt: WorkerEvent
      try {
        evt = JSON.parse(line) as WorkerEvent
      } catch {
        return
      }
      if (evt.type === 'ready') {
        if (!this.readyResolved) {
          this.readyResolved = true
          clearTimeout(startupTimer)
          resolveReady()
        }
        return
      }
      this.handleWorkerEvent(evt)
    })

    this.child.on('error', (err) => {
      clearTimeout(startupTimer)
      if (!this.readyResolved) {
        this.readyResolved = true
        rejectReady(err)
      }
      this.finishActiveOnExit(`Kernel process error: ${err.message}`)
    })

    this.child.on('close', (code, signal) => {
      clearTimeout(startupTimer)
      this._stopped = true
      rl.close()
      if (!this.readyResolved) {
        this.readyResolved = true
        rejectReady(
          new Error(
            `Python kernel exited before ready (code=${code ?? 'null'}, signal=${signal ?? 'null'}).${stderrTail ? ` ${stderrTail}` : ''}`
          )
        )
      }
      this.finishActiveOnExit(
        this.closing
          ? undefined
          : `Kernel stopped unexpectedly (code=${code ?? 'null'}).${stderrTail ? `\n${stderrTail}` : ''}`
      )
      resolveClosed()
      this.onClosedCallback?.()
    })
  }

  get stopped(): boolean {
    return this._stopped
  }

  async waitUntilReady(): Promise<void> {
    await this.readyPromise
  }

  private flushPendingStream(run: ActiveRun): void {
    if (run.streamTimer) {
      clearTimeout(run.streamTimer)
      run.streamTimer = null
    }
    if (!run.pendingStream) return
    const { name, text } = run.pendingStream
    run.pendingStream = null
    const last = run.outputs.at(-1)
    if (last && last.output_type === 'stream' && last.name === name) {
      last.text += text
    } else {
      const item: NotebookStreamOutput = { output_type: 'stream', name, text }
      run.outputs.push(item)
    }
    run.onUpdate([...run.outputs], run.truncated)
  }

  private handleWorkerEvent(evt: WorkerEvent): void {
    const run = this.activeRun
    if (!run || !('runId' in evt) || evt.runId !== run.runId) return

    if (evt.type === 'stream') {
      const remaining = MAX_STREAM_BYTES - run.streamBytes
      if (remaining <= 0) {
        run.truncated = true
        return
      }
      let text = evt.text
      const bytes = Buffer.byteLength(text, 'utf8')
      if (bytes > remaining) {
        text = text.slice(0, Math.max(0, remaining))
        run.truncated = true
      }
      run.streamBytes += Buffer.byteLength(text, 'utf8')

      if (run.pendingStream && run.pendingStream.name === evt.name) {
        run.pendingStream.text += text
      } else {
        this.flushPendingStream(run)
        run.pendingStream = { name: evt.name, text }
      }
      if (!run.streamTimer) {
        run.streamTimer = setTimeout(() => this.flushPendingStream(run), STREAM_COALESCE_MS)
      }
      return
    }

    this.flushPendingStream(run)

    if (evt.type === 'execute_result') {
      const item: NotebookExecuteResultOutput = {
        output_type: 'execute_result',
        execution_count: evt.execution_count ?? run.executionCount,
        data: evt.data,
        ...(evt.metadata ? { metadata: evt.metadata } : {})
      }
      run.outputs.push(item)
      run.onUpdate([...run.outputs], run.truncated)
      return
    }

    if (evt.type === 'display_data') {
      const item: NotebookDisplayDataOutput = {
        output_type: 'display_data',
        data: evt.data,
        ...(evt.metadata ? { metadata: evt.metadata } : {})
      }
      run.outputs.push(item)
      run.onUpdate([...run.outputs], run.truncated)
      return
    }

    if (evt.type === 'error') {
      run.hasError = true
      const item: NotebookErrorOutput = {
        output_type: 'error',
        ename: evt.ename,
        evalue: evt.evalue,
        traceback: Array.isArray(evt.traceback) ? evt.traceback : []
      }
      run.outputs.push(item)
      run.onUpdate([...run.outputs], run.truncated)
      return
    }

    if (evt.type === 'done') {
      const resolved = run
      this.activeRun = null
      resolved.resolve({
        runId: resolved.runId,
        executionCount: evt.execution_count ?? resolved.executionCount,
        ok: evt.status === 'ok' && !resolved.hasError && !resolved.interrupted,
        interrupted: resolved.interrupted,
        truncated: resolved.truncated,
        outputs: [...resolved.outputs]
      })
    }
  }

  private finishActiveOnExit(errorText?: string): void {
    const run = this.activeRun
    if (!run) return
    this.flushPendingStream(run)
    this.activeRun = null
    if (errorText) {
      run.outputs.push({
        output_type: 'stream',
        name: 'stderr',
        text: errorText
      })
    }
    run.resolve({
      runId: run.runId,
      executionCount: run.executionCount,
      ok: false,
      interrupted: run.interrupted || this.closing,
      truncated: run.truncated,
      outputs: [...run.outputs]
    })
  }

  async execute(
    code: string,
    filename: string,
    onUpdate: (outputs: NotebookOutput[], truncated: boolean) => void,
    timeoutMs?: number
  ): Promise<KernelRunResult> {
    await this.readyPromise
    if (this._stopped) throw new Error('Python kernel is stopped.')
    if (this.activeRun) throw new Error('Python kernel is busy.')

    const runId = randomUUID()
    this.count += 1
    const executionCount = this.count

    return new Promise<KernelRunResult>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null
      const finish = (result: KernelRunResult): void => {
        if (timer) clearTimeout(timer)
        resolve(result)
      }

      const run: ActiveRun = {
        runId,
        executionCount,
        streamBytes: 0,
        truncated: false,
        hasError: false,
        interrupted: false,
        outputs: [],
        pendingStream: null,
        streamTimer: null,
        onUpdate,
        resolve: finish
      }
      this.activeRun = run

      if (timeoutMs && timeoutMs > 0) {
        timer = setTimeout(() => {
          if (this.activeRun === run) {
            run.interrupted = true
            run.outputs.push({
              output_type: 'stream',
              name: 'stderr',
              text: `\nExecution timed out after ${Math.round(timeoutMs / 1000)}s.\n`
            })
            void this.stop()
          }
        }, timeoutMs)
      }

      const payload = JSON.stringify({
        type: 'run',
        runId,
        code,
        filename,
        executionCount
      })
      this.reqPipe.write(`${payload}\n`)
    })
  }

  interrupt(): void {
    if (this._stopped || !this.child.pid) return
    if (this.activeRun) {
      this.activeRun.interrupted = true
    }
    try {
      if (process.platform !== 'win32') {
        process.kill(-this.child.pid, 'SIGINT')
      } else {
        this.child.kill('SIGINT')
      }
    } catch {
      try {
        this.child.kill('SIGINT')
      } catch {
        // Ignore.
      }
    }
  }

  async stop(): Promise<void> {
    if (this._stopped) return
    this.closing = true
    if (this.activeRun) {
      this.activeRun.interrupted = true
    }
    try {
      this.reqPipe.end()
    } catch {
      // Ignore pipe closed.
    }
    const killGroup = (sig: NodeJS.Signals): void => {
      if (!this.child.pid) return
      try {
        if (process.platform !== 'win32') process.kill(-this.child.pid, sig)
        else this.child.kill(sig)
      } catch {
        try {
          this.child.kill(sig)
        } catch {
          // Ignore.
        }
      }
    }

    const graceful = Promise.race([
      this.closedPromise,
      new Promise<void>((res) => setTimeout(res, 1000))
    ])
    await graceful
    if (!this._stopped) {
      killGroup('SIGTERM')
      await Promise.race([
        this.closedPromise,
        new Promise<void>((res) => setTimeout(res, 1500))
      ])
    }
    if (!this._stopped) {
      killGroup('SIGKILL')
      await this.closedPromise
    }
  }
}
