/**
 * `PiRpcProcess` — manages a single `pi --mode rpc` subprocess.
 *
 * Protocol guarantees:
 * - Strict LF-only (`\n`) JSONL framing on stdout (never Node `readline`, which splits on U+2028/U+2029).
 * - Correlates asynchronous commands and responses by unique `id`.
 * - Normalizes session events, streaming deltas, tool activity (preserving `result.details`),
 *   queue updates, compaction events, and `extension_ui_request`/`extension_ui_response`.
 * - Accepts optional `extensionPaths` (`-e`) and `env` hooks for Phase 2 paired piframe extensions.
 * - Orderly shutdown via stdin EOF with SIGTERM / SIGKILL escalation.
 */

import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type {
  ExtensionCommandInfo,
  ExtensionDialogResponse,
  PendingExtensionDialog,
  PiChatMessage,
  PiLiveState,
  PiModelInfo,
  PiQueueMode,
  PiSessionStats,
  PiStreamEvent,
  PiThinkingLevel,
  PiToolActivity
} from '../../shared/types'
import {
  normalizeRpcStats,
  type RpcCommandInfo,
  type RpcExtensionUiRequestRecord,
  type RpcModel,
  type RpcResponseRecord,
  type RpcStateData,
  type RpcWireRecord,
  toPiModelInputModalities
} from './rpc-types'
import {
  convertRawAgentMessage,
  formatToolResultPreview
} from './session-store'
import type { ImageContent } from './types'

const DEFAULT_RPC_TIMEOUT_MS = 30_000
const SHUTDOWN_GRACE_MS = 2_000
const MAX_STDERR_LINES = 40

export interface PiRpcProcessOptions {
  binaryPath: string
  cwd: string
  sessionsDir: string
  /** Optional existing `.jsonl` session file to resume directly on startup. */
  sessionFile?: string
  /** Optional trust CLI flags (`['--approve']` or `['--no-approve']`). */
  trustFlags?: string[]
  /** Phase 2 extension hook: extra `-e <path>` extensions to pass to `pi`. */
  extensionPaths?: string[]
  /** Optional extra environment variables (including enriched PATH). */
  env?: NodeJS.ProcessEnv
  /** Logical session ID tag for emitted `PiStreamEvent`s (updated after `get_state` / `switch_session`). */
  initialSessionId?: string | null
  onEvent?: (event: PiStreamEvent) => void
  onExit?: (info: { code: number | null; signal: NodeJS.Signals | null; stderr: string }) => void
}

interface PendingRpcRequest {
  command: string
  resolve: (data: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

function toPiModelInfo(model: RpcModel): PiModelInfo {
  return {
    provider: model.provider,
    id: model.id,
    name: model.name || model.id,
    reasoning: Boolean(model.reasoning),
    input: toPiModelInputModalities(model.input),
    contextWindow: Number(model.contextWindow ?? 0),
    maxTokens: Number(model.maxTokens ?? 0),
    available: true
  }
}

export class PiRpcProcess {
  readonly pid: number | undefined
  private readonly child: ChildProcessWithoutNullStreams
  private readonly onEventCb: (event: PiStreamEvent) => void
  private readonly onExitCb: (info: {
    code: number | null
    signal: NodeJS.Signals | null
    stderr: string
  }) => void

  private reqCounter = 0
  private readonly pendingRequests = new Map<string, PendingRpcRequest>()
  private readonly activeTools = new Map<string, PiToolActivity>()
  private pendingDialog: PendingExtensionDialog | null = null
  private stdoutBuf: Buffer = Buffer.alloc(0)
  private readonly stderrLines: string[] = []

  private boundSessionId: string | null
  private boundSessionFile: string | null = null
  private streaming = false
  private alive = true
  private stopping = false
  private exitPromise: Promise<void>

  constructor(options: PiRpcProcessOptions) {
    this.boundSessionId = options.initialSessionId ?? null
    this.boundSessionFile = options.sessionFile ?? null
    this.onEventCb = options.onEvent ?? (() => {})
    this.onExitCb = options.onExit ?? (() => {})

    const args: string[] = ['--mode', 'rpc', '--session-dir', options.sessionsDir]
    if (options.sessionFile) {
      args.push('--session', options.sessionFile)
    }
    if (options.trustFlags && options.trustFlags.length > 0) {
      args.push(...options.trustFlags)
    }
    if (options.extensionPaths && options.extensionPaths.length > 0) {
      for (const extPath of options.extensionPaths) {
        args.push('-e', extPath)
      }
    }

    const child = spawn(options.binaryPath, args, {
      cwd: options.cwd,
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe']
    })

    this.child = child
    this.pid = child.pid

    let resolveExit!: () => void
    this.exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve
    })

    child.stdout.on('data', (chunk: Buffer) => {
      this.handleStdoutChunk(chunk)
    })

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        this.stderrLines.push(trimmed)
        if (this.stderrLines.length > MAX_STDERR_LINES) {
          this.stderrLines.shift()
        }
      }
    })

    child.on('error', (err) => {
      this.alive = false
      const message = err.message || 'Failed to spawn pi process'
      this.rejectAllPending(new Error(message))
      this.clearPendingDialog()
      if (this.boundSessionId && !this.stopping) {
        this.emit({ sessionId: this.boundSessionId, type: 'error', message })
      }
      this.onExitCb({ code: null, signal: null, stderr: this.getStderrSummary() || message })
      resolveExit()
    })

    child.on('close', (code, signal) => {
      this.alive = false
      const stderr = this.getStderrSummary()
      const errMsg = stderr || `pi process exited unexpectedly (code=${String(code)}, signal=${String(signal)})`
      this.rejectAllPending(new Error(errMsg))
      this.clearPendingDialog()
      if (this.streaming && this.boundSessionId) {
        this.streaming = false
        this.emit({ sessionId: this.boundSessionId, type: 'agent_end' })
        if (!this.stopping) {
          this.emit({ sessionId: this.boundSessionId, type: 'error', message: errMsg })
        }
      }
      this.onExitCb({ code, signal, stderr })
      resolveExit()
    })
  }

  get isAlive(): boolean {
    return this.alive
  }

  get isStreaming(): boolean {
    return this.streaming
  }

  get hasPendingDialog(): boolean {
    return this.pendingDialog !== null
  }

  get isBusy(): boolean {
    return this.streaming || this.pendingDialog !== null
  }

  get sessionId(): string | null {
    return this.boundSessionId
  }

  get sessionFile(): string | null {
    return this.boundSessionFile
  }

  setBoundSession(sessionId: string | null, sessionFile: string | null): void {
    this.boundSessionId = sessionId
    this.boundSessionFile = sessionFile
  }

  getPendingExtensionDialog(): PendingExtensionDialog | null {
    return this.pendingDialog
  }

  getStderrSummary(): string {
    return this.stderrLines.slice(-8).join('\n').trim()
  }

  /** Sends an RPC command and awaits its correlated `response` record. */
  async sendCommand<T = unknown>(
    payload: Record<string, unknown>,
    timeoutMs = DEFAULT_RPC_TIMEOUT_MS
  ): Promise<T> {
    if (!this.alive || this.stopping) {
      throw new Error('pi RPC process is not running.')
    }

    const id = `req-${++this.reqCounter}`
    const commandName = String(payload.type ?? 'unknown')
    const line = JSON.stringify({ ...payload, id }) + '\n'

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id)
        reject(new Error(`pi RPC command '${commandName}' timed out after ${timeoutMs}ms.`))
      }, timeoutMs)

      this.pendingRequests.set(id, {
        command: commandName,
        resolve: resolve as (data: unknown) => void,
        reject,
        timer
      })

      try {
        this.child.stdin.write(line, 'utf8', (err) => {
          if (err) {
            const pending = this.pendingRequests.get(id)
            if (pending) {
              clearTimeout(pending.timer)
              this.pendingRequests.delete(id)
              pending.reject(err)
            }
          }
        })
      } catch (err) {
        clearTimeout(timer)
        this.pendingRequests.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  /** Writes a raw record (such as `extension_ui_response`) without expecting a response record. */
  writeNotification(payload: Record<string, unknown>): void {
    if (!this.alive) return
    try {
      this.child.stdin.write(JSON.stringify(payload) + '\n', 'utf8')
    } catch {
      // Ignore write failures if process is closing.
    }
  }

  // --- High-level typed RPC methods ---

  async getState(): Promise<RpcStateData> {
    const data = await this.sendCommand<RpcStateData>({ type: 'get_state' })
    if (data && typeof data === 'object') {
      if (typeof data.sessionId === 'string' && data.sessionId.length > 0) {
        this.boundSessionId = data.sessionId
      }
      if (typeof data.sessionFile === 'string' && data.sessionFile.length > 0) {
        this.boundSessionFile = data.sessionFile
      }
      if (typeof data.isStreaming === 'boolean') {
        this.streaming = data.isStreaming
      }
    }
    return data
  }

  async getAvailableModels(): Promise<PiModelInfo[]> {
    const data = await this.sendCommand<{ models?: RpcModel[] }>({ type: 'get_available_models' })
    const list = Array.isArray(data?.models) ? data.models : []
    return list.map(toPiModelInfo)
  }

  async getAvailableThinkingLevels(): Promise<PiThinkingLevel[]> {
    const data = await this.sendCommand<{ levels?: PiThinkingLevel[] }>({
      type: 'get_available_thinking_levels'
    })
    return Array.isArray(data?.levels) ? data.levels : ['off', 'low', 'medium', 'high']
  }

  async getSessionStats(): Promise<PiSessionStats | undefined> {
    try {
      const data = await this.sendCommand<unknown>({ type: 'get_session_stats' })
      return normalizeRpcStats(data)
    } catch {
      return undefined
    }
  }

  async getLiveState(): Promise<PiLiveState> {
    const [state, thinkingLevels, stats] = await Promise.all([
      this.getState(),
      this.getAvailableThinkingLevels().catch(() => ['off', 'low', 'medium', 'high'] as PiThinkingLevel[]),
      this.getSessionStats()
    ])
    return {
      sessionId: state.sessionId ?? this.boundSessionId,
      sessionFile: state.sessionFile ?? this.boundSessionFile,
      ...(state.sessionName ? { sessionName: state.sessionName } : {}),
      model: state.model ? toPiModelInfo(state.model) : null,
      thinkingLevel: state.thinkingLevel ?? 'medium',
      availableThinkingLevels: thinkingLevels,
      isStreaming: Boolean(state.isStreaming),
      isCompacting: Boolean(state.isCompacting),
      steeringMode: state.steeringMode ?? 'one-at-a-time',
      followUpMode: state.followUpMode ?? 'one-at-a-time',
      autoCompactionEnabled: state.autoCompactionEnabled ?? true,
      pendingMessageCount: Number(state.pendingMessageCount ?? 0),
      ...(stats ? { stats } : {})
    }
  }

  async getCommands(): Promise<ExtensionCommandInfo[]> {
    const data = await this.sendCommand<{ commands?: RpcCommandInfo[] }>({ type: 'get_commands' })
    const raw = Array.isArray(data?.commands) ? data.commands : []
    return raw.map((cmd) => ({
      name: cmd.name,
      ...(cmd.description ? { description: cmd.description } : {}),
      ...(cmd.source ? { source: cmd.source } : {}),
      ...(cmd.sourceInfo?.scope ? { scope: cmd.sourceInfo.scope } : {})
    }))
  }

  async newSession(): Promise<{ cancelled: boolean; sessionId: string | null; sessionFile: string | null }> {
    const res = await this.sendCommand<{ cancelled?: boolean }>({ type: 'new_session' })
    const state = await this.getState()
    return {
      cancelled: Boolean(res?.cancelled),
      sessionId: state.sessionId ?? null,
      sessionFile: state.sessionFile ?? null
    }
  }

  async switchSession(
    sessionPath: string
  ): Promise<{ cancelled: boolean; sessionId: string | null; sessionFile: string | null }> {
    const res = await this.sendCommand<{ cancelled?: boolean }>({
      type: 'switch_session',
      sessionPath
    })
    const state = await this.getState()
    return {
      cancelled: Boolean(res?.cancelled),
      sessionId: state.sessionId ?? null,
      sessionFile: state.sessionFile ?? null
    }
  }

  async prompt(
    message: string,
    options?: { images?: ImageContent[]; streamingBehavior?: 'steer' | 'followUp' }
  ): Promise<{ disposition?: string }> {
    const payload: Record<string, unknown> = {
      type: 'prompt',
      message
    }
    if (options?.images && options.images.length > 0) {
      payload.images = options.images
    }
    if (options?.streamingBehavior) {
      payload.streamingBehavior = options.streamingBehavior
    }
    const res = await this.sendCommand<{ disposition?: string }>(payload)
    if (res?.disposition === 'started') {
      this.streaming = true
    }
    return res ?? {}
  }

  async abort(): Promise<void> {
    await this.sendCommand({ type: 'abort' }, 15_000)
    this.streaming = false
  }

  async clearQueue(): Promise<{ steering: string[]; followUp: string[] }> {
    const res = await this.sendCommand<{ steering?: string[]; followUp?: string[] }>({
      type: 'clear_queue'
    })
    return {
      steering: Array.isArray(res?.steering) ? res.steering : [],
      followUp: Array.isArray(res?.followUp) ? res.followUp : []
    }
  }

  async setModel(provider: string, modelId: string): Promise<PiModelInfo> {
    const model = await this.sendCommand<RpcModel>({ type: 'set_model', provider, modelId })
    return toPiModelInfo(model)
  }

  async setThinkingLevel(level: PiThinkingLevel): Promise<void> {
    await this.sendCommand({ type: 'set_thinking_level', level })
  }

  async setSessionName(name: string): Promise<void> {
    await this.sendCommand({ type: 'set_session_name', name })
  }

  async setSteeringMode(mode: PiQueueMode): Promise<void> {
    await this.sendCommand({ type: 'set_steering_mode', mode })
  }

  async setFollowUpMode(mode: PiQueueMode): Promise<void> {
    await this.sendCommand({ type: 'set_follow_up_mode', mode })
  }

  async setAutoCompaction(enabled: boolean): Promise<void> {
    await this.sendCommand({ type: 'set_auto_compaction', enabled })
  }

  async compact(customInstructions?: string): Promise<void> {
    await this.sendCommand(
      {
        type: 'compact',
        ...(customInstructions ? { customInstructions } : {})
      },
      120_000
    )
  }

  respondExtensionDialog(requestId: string, response: ExtensionDialogResponse): boolean {
    if (!this.pendingDialog || this.pendingDialog.requestId !== requestId) {
      return false
    }
    const dialog = this.pendingDialog
    this.pendingDialog = null

    if (response.cancelled) {
      this.writeNotification({ type: 'extension_ui_response', id: requestId, cancelled: true })
    } else if (dialog.kind === 'confirm') {
      this.writeNotification({
        type: 'extension_ui_response',
        id: requestId,
        confirmed: Boolean(response.confirmed)
      })
    } else {
      this.writeNotification({
        type: 'extension_ui_response',
        id: requestId,
        value: response.value ?? ''
      })
    }

    if (this.boundSessionId) {
      this.emit({ sessionId: this.boundSessionId, type: 'extension_dialog', pending: null })
    }
    return true
  }

  /** Orderly shutdown: close stdin, wait up to SHUTDOWN_GRACE_MS, escalate to SIGTERM / SIGKILL. */
  async shutdown(): Promise<void> {
    if (!this.alive) return
    this.stopping = true
    this.clearPendingDialog()
    this.rejectAllPending(new Error('pi RPC process shutting down.'))

    try {
      this.child.stdin.end()
    } catch {
      // Ignore if already closed.
    }

    const timer = setTimeout(() => {
      if (!this.alive) return
      try {
        this.child.kill('SIGTERM')
      } catch {
        // Ignore.
      }
      const hardTimer = setTimeout(() => {
        if (!this.alive) return
        try {
          this.child.kill('SIGKILL')
        } catch {
          // Ignore.
        }
      }, 1_000)
      hardTimer.unref()
    }, SHUTDOWN_GRACE_MS)
    timer.unref()

    await this.exitPromise
    clearTimeout(timer)
  }

  // --- Strict LF JSONL Framing & Event Dispatch ---

  private handleStdoutChunk(chunk: Buffer): void {
    this.stdoutBuf = this.stdoutBuf.length === 0 ? chunk : Buffer.concat([this.stdoutBuf, chunk])

    let newlineIdx = this.stdoutBuf.indexOf(0x0a) // '\n'
    while (newlineIdx !== -1) {
      let lineEnd = newlineIdx
      if (lineEnd > 0 && this.stdoutBuf[lineEnd - 1] === 0x0d) {
        lineEnd -= 1
      }
      const lineStr = this.stdoutBuf.subarray(0, lineEnd).toString('utf8')
      this.stdoutBuf = this.stdoutBuf.subarray(newlineIdx + 1)

      if (lineStr.trim().length > 0) {
        this.handleJsonLine(lineStr)
      }
      newlineIdx = this.stdoutBuf.indexOf(0x0a)
    }
  }

  private handleJsonLine(line: string): void {
    let record: RpcWireRecord
    try {
      record = JSON.parse(line) as RpcWireRecord
    } catch {
      return
    }
    if (!record || typeof record !== 'object' || typeof record.type !== 'string') {
      return
    }

    if (record.type === 'response') {
      this.handleResponse(record as RpcResponseRecord)
      return
    }

    if (record.type === 'extension_ui_request') {
      this.handleExtensionUiRequest(record as RpcExtensionUiRequestRecord)
      return
    }

    this.handleSessionEvent(record)
  }

  private handleResponse(res: RpcResponseRecord): void {
    if (!res.id) return
    const pending = this.pendingRequests.get(res.id)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pendingRequests.delete(res.id)

    if (res.success) {
      pending.resolve(res.data)
    } else {
      pending.reject(new Error(res.error || `pi RPC command '${res.command}' failed.`))
    }
  }

  private handleExtensionUiRequest(req: RpcExtensionUiRequestRecord): void {
    const sessionId = this.boundSessionId ?? ''

    if (req.method === 'notify') {
      this.emit({
        sessionId,
        type: 'extension_notify',
        notification: {
          id: req.id || randomUUID(),
          message: req.message,
          level: req.notifyType ?? 'info',
          timestamp: Date.now()
        }
      })
      return
    }

    if (req.method === 'setStatus') {
      this.emit({
        sessionId,
        type: 'extension_ui_state',
        patch: { statuses: { [req.statusKey]: req.statusText ?? null } }
      })
      return
    }

    if (req.method === 'setWidget') {
      this.emit({
        sessionId,
        type: 'extension_ui_state',
        patch: {
          widgets: {
            [req.widgetKey]: req.widgetLines
              ? { lines: req.widgetLines, placement: req.widgetPlacement }
              : null
          }
        }
      })
      return
    }

    if (req.method === 'setTitle') {
      this.emit({
        sessionId,
        type: 'extension_ui_state',
        patch: { title: req.title ?? null }
      })
      return
    }

    if (req.method === 'set_editor_text') {
      this.emit({
        sessionId,
        type: 'extension_ui_state',
        patch: { editorText: req.text ?? '' }
      })
      return
    }

    // Blocking dialog methods: select, confirm, input, editor
    const pending: PendingExtensionDialog = {
      requestId: req.id,
      sessionId,
      kind: req.method,
      title: req.title,
      ...(req.method === 'confirm' ? { message: req.message } : {}),
      ...(req.method === 'select' ? { options: req.options } : {}),
      ...(req.method === 'input' && req.placeholder ? { placeholder: req.placeholder } : {}),
      ...(req.method === 'editor' && req.prefill ? { prefill: req.prefill } : {}),
      ...(typeof req.timeout === 'number' ? { timeoutMs: req.timeout } : {})
    }
    this.pendingDialog = pending
    this.emit({ sessionId, type: 'extension_dialog', pending })
  }

  private handleSessionEvent(record: RpcWireRecord): void {
    const sessionId = this.boundSessionId ?? ''

    switch (record.type) {
      case 'agent_start':
        this.streaming = true
        this.activeTools.clear()
        this.emit({ sessionId, type: 'agent_start' })
        break

      case 'agent_settled':
        this.streaming = false
        this.activeTools.clear()
        this.emit({ sessionId, type: 'agent_end' })
        break

      case 'message_start': {
        const msg = record.message as Record<string, unknown> | undefined
        if (!msg) break
        const converted = convertRawAgentMessage(msg, `live-${Date.now()}`, Date.now())
        if (converted) {
          this.emit({ sessionId, type: 'message_start', message: converted })
        }
        break
      }

      case 'message_update': {
        const ev = record.assistantMessageEvent as Record<string, unknown> | undefined
        if (!ev || typeof ev.type !== 'string') break
        if (ev.type === 'text_delta' && typeof ev.delta === 'string') {
          this.emit({ sessionId, type: 'text_delta', delta: ev.delta })
        } else if (ev.type === 'thinking_delta' && typeof ev.delta === 'string') {
          this.emit({ sessionId, type: 'thinking_delta', delta: ev.delta })
        } else if (ev.type === 'error') {
          const errMsg =
            typeof ev.error === 'string'
              ? ev.error
              : typeof (ev.error as { errorMessage?: unknown } | undefined)?.errorMessage === 'string'
                ? String((ev.error as { errorMessage?: unknown }).errorMessage)
                : 'Provider stream error.'
          this.emit({ sessionId, type: 'error', message: errMsg })
        }
        break
      }

      case 'message_end': {
        const msg = record.message as Record<string, unknown> | undefined
        if (!msg) break
        if (msg.role === 'toolResult') {
          break
        }
        const converted: PiChatMessage | null = convertRawAgentMessage(
          msg,
          `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          Date.now()
        )
        if (converted) {
          this.emit({ sessionId, type: 'message_end', message: converted })
        }
        break
      }

      case 'tool_execution_start': {
        const callId = String(record.toolCallId ?? '')
        const toolName = String(record.toolName ?? 'tool')
        const activity: PiToolActivity = {
          toolCallId: callId,
          toolName,
          args:
            record.args && typeof record.args === 'object' && !Array.isArray(record.args)
              ? (record.args as Record<string, unknown>)
              : undefined,
          status: 'running',
          startedAt: Date.now()
        }
        this.activeTools.set(callId, activity)
        this.emit({ sessionId, type: 'tool_start', activity: { ...activity } })
        break
      }

      case 'tool_execution_update': {
        const callId = String(record.toolCallId ?? '')
        const prev = this.activeTools.get(callId)
        const partial = record.partialResult as { content?: unknown[]; details?: unknown } | undefined
        const activity: PiToolActivity = {
          toolCallId: callId,
          toolName: String(record.toolName ?? prev?.toolName ?? 'tool'),
          args: prev?.args,
          status: 'running',
          outputPreview: partial ? formatToolResultPreview(partial.content) : prev?.outputPreview,
          ...(partial?.details !== undefined ? { details: partial.details } : prev?.details !== undefined ? { details: prev.details } : {}),
          startedAt: prev?.startedAt ?? Date.now()
        }
        this.activeTools.set(callId, activity)
        this.emit({ sessionId, type: 'tool_update', activity: { ...activity } })
        break
      }

      case 'tool_execution_end': {
        const callId = String(record.toolCallId ?? '')
        const prev = this.activeTools.get(callId)
        const result = record.result as { content?: unknown[]; details?: unknown } | undefined
        const isError = Boolean(record.isError)
        const activity: PiToolActivity = {
          toolCallId: callId,
          toolName: String(record.toolName ?? prev?.toolName ?? 'tool'),
          args: prev?.args,
          status: isError ? 'error' : 'done',
          isError,
          outputPreview: result ? formatToolResultPreview(result.content) : prev?.outputPreview,
          ...(result?.details !== undefined ? { details: result.details } : {}),
          startedAt: prev?.startedAt ?? Date.now(),
          endedAt: Date.now()
        }
        this.activeTools.delete(callId)
        this.emit({ sessionId, type: 'tool_end', activity: { ...activity } })
        break
      }

      case 'queue_update': {
        this.emit({
          sessionId,
          type: 'queue_update',
          steering: Array.isArray(record.steering) ? (record.steering as string[]) : [],
          followUp: Array.isArray(record.followUp) ? (record.followUp as string[]) : []
        })
        break
      }

      case 'compaction_start': {
        this.emit({
          sessionId,
          type: 'compaction_start',
          reason: typeof record.reason === 'string' ? record.reason : 'manual'
        })
        break
      }

      case 'compaction_end': {
        this.emit({
          sessionId,
          type: 'compaction_end',
          aborted: Boolean(record.aborted),
          ...(typeof record.errorMessage === 'string' ? { errorMessage: record.errorMessage } : {})
        })
        break
      }

      default:
        break
    }
  }

  private clearPendingDialog(): void {
    if (this.pendingDialog && this.boundSessionId) {
      const sid = this.boundSessionId
      this.pendingDialog = null
      this.emit({ sessionId: sid, type: 'extension_dialog', pending: null })
    } else {
      this.pendingDialog = null
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [, pending] of this.pendingRequests) {
      clearTimeout(pending.timer)
      pending.reject(err)
    }
    this.pendingRequests.clear()
  }

  private emit(event: PiStreamEvent): void {
    try {
      this.onEventCb(event)
    } catch {
      // Isolate listener errors.
    }
  }
}
