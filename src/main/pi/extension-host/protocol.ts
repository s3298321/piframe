/**
 * Typed NDJSON-RPC protocol and transport between Electron Main (`host-client.ts`)
 * and the macOS Seatbelt-sandboxed extension host child process (`worker.ts`).
 *
 * Uses dedicated pipe file descriptors (fd 3: Main -> Worker, fd 4: Worker -> Main)
 * so `console.log()` / stdout output from third-party extensions never corrupts framing.
 */

import type { Readable, Writable } from 'node:stream'
import type { AgentToolResult, ThinkingLevel, ToolExecutionMode } from '@earendil-works/pi-agent-core'
import type { ImageContent, TextContent } from '@earendil-works/pi-ai'
import type {
  McpServerConfig,
  ProviderConfig,
  ToolAnnotations,
  ToolExposure,
  ToolNamespace
} from '@earendil-works/pi-coding-agent'

// =============================================================================
// Framing
// =============================================================================

export interface RpcRequestMessage {
  kind: 'req'
  id: number
  method: string
  params?: unknown
}

export interface RpcResponseMessage {
  kind: 'res'
  id: number
  ok: boolean
  result?: unknown
  error?: { message: string; code?: string; stack?: string }
}

export interface RpcNotificationMessage {
  kind: 'notify'
  method: string
  params?: unknown
}

export type RpcWireMessage = RpcRequestMessage | RpcResponseMessage | RpcNotificationMessage

export type RpcRequestHandler = (params: unknown, signal: AbortSignal) => Promise<unknown> | unknown
export type RpcNotificationHandler = (params: unknown) => void

export class RpcEndpoint {
  private readonly input: Readable
  private readonly output: Writable
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >()
  private readonly inboundControllers = new Map<number, AbortController>()
  private readonly requestHandlers = new Map<string, RpcRequestHandler>()
  private readonly notificationHandlers = new Map<string, Set<RpcNotificationHandler>>()
  private nextId = 1
  private buffer = ''
  private closed = false

  constructor(input: Readable, output: Writable) {
    this.input = input
    this.output = output

    this.input.setEncoding('utf-8')
    this.input.on('data', (chunk: string) => {
      this.onData(chunk)
    })
    this.input.on('end', () => {
      this.handleDisconnect(new Error('Extension host IPC stream ended'))
    })
    this.input.on('error', (err) => {
      this.handleDisconnect(err instanceof Error ? err : new Error(String(err)))
    })
    this.output.on('error', () => {
      // Handled by disconnect/exit lifecycle
    })
  }

  onRequest(method: string, handler: RpcRequestHandler): void {
    this.requestHandlers.set(method, handler)
  }

  onNotification(method: string, handler: RpcNotificationHandler): () => void {
    let set = this.notificationHandlers.get(method)
    if (!set) {
      set = new Set()
      this.notificationHandlers.set(method, set)
    }
    set.add(handler)
    return () => {
      set?.delete(handler)
    }
  }

  request<T = unknown>(
    method: string,
    params?: unknown,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error(`Extension host closed before calling "${method}"`))
    }
    if (options?.signal?.aborted) {
      return Promise.reject(new Error('Operation aborted'))
    }

    const id = this.nextId++
    return new Promise<T>((resolvePromise, rejectPromise) => {
      let timer: NodeJS.Timeout | undefined

      const cleanup = (): void => {
        if (timer) clearTimeout(timer)
        options?.signal?.removeEventListener('abort', onAbort)
      }

      const onAbort = (): void => {
        cleanup()
        this.pending.delete(id)
        this.notify('__cancel', { id })
        rejectPromise(new Error('Operation aborted'))
      }

      if (options?.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true })
      }

      if (options?.timeoutMs && options.timeoutMs > 0) {
        timer = setTimeout(() => {
          cleanup()
          this.pending.delete(id)
          this.notify('__cancel', { id })
          rejectPromise(new Error(`Extension host RPC "${method}" timed out after ${options.timeoutMs}ms`))
        }, options.timeoutMs)
      }

      this.pending.set(id, {
        resolve: (value) => {
          cleanup()
          resolvePromise(value as T)
        },
        reject: (err) => {
          cleanup()
          rejectPromise(err)
        }
      })

      this.writeMessage({ kind: 'req', id, method, params })
    })
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return
    this.writeMessage({ kind: 'notify', method, params })
  }

  close(reason = 'Extension host closed'): void {
    this.handleDisconnect(new Error(reason))
  }

  private writeMessage(msg: RpcWireMessage): void {
    if (this.closed || this.output.destroyed) return
    try {
      this.output.write(`${JSON.stringify(msg)}\n`)
    } catch {
      // Ignore write errors after disconnect
    }
  }

  private onData(chunk: string): void {
    this.buffer += chunk
    let idx = this.buffer.indexOf('\n')
    while (idx !== -1) {
      const line = this.buffer.slice(0, idx).trim()
      this.buffer = this.buffer.slice(idx + 1)
      if (line.length > 0) {
        try {
          const msg = JSON.parse(line) as RpcWireMessage
          this.dispatch(msg)
        } catch {
          // Ignore malformed lines
        }
      }
      idx = this.buffer.indexOf('\n')
    }
  }

  private dispatch(msg: RpcWireMessage): void {
    if (msg.kind === 'res') {
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      if (msg.ok) {
        entry.resolve(msg.result)
      } else {
        const err = new Error(msg.error?.message ?? 'Unknown RPC error') as NodeJS.ErrnoException
        if (msg.error?.code) err.code = msg.error.code
        entry.reject(err)
      }
      return
    }

    if (msg.kind === 'notify') {
      if (msg.method === '__cancel') {
        const id = (msg.params as { id?: number } | undefined)?.id
        if (typeof id === 'number') {
          this.inboundControllers.get(id)?.abort()
        }
        return
      }
      const handlers = this.notificationHandlers.get(msg.method)
      if (!handlers) return
      for (const handler of handlers) {
        try {
          handler(msg.params)
        } catch {
          // Isolate notification handler errors
        }
      }
      return
    }

    if (msg.kind === 'req') {
      const handler = this.requestHandlers.get(msg.method)
      if (!handler) {
        this.writeMessage({
          kind: 'res',
          id: msg.id,
          ok: false,
          error: { message: `Unhandled RPC method: ${msg.method}` }
        })
        return
      }

      const controller = new AbortController()
      this.inboundControllers.set(msg.id, controller)

      Promise.resolve()
        .then(() => handler(msg.params, controller.signal))
        .then(
          (result) => {
            this.inboundControllers.delete(msg.id)
            this.writeMessage({ kind: 'res', id: msg.id, ok: true, result })
          },
          (err: unknown) => {
            this.inboundControllers.delete(msg.id)
            const errorObj = err instanceof Error ? err : new Error(String(err))
            const code = (errorObj as NodeJS.ErrnoException).code
            this.writeMessage({
              kind: 'res',
              id: msg.id,
              ok: false,
              error: {
                message: errorObj.message,
                ...(typeof code === 'string' ? { code } : {})
              }
            })
          }
        )
    }
  }

  private handleDisconnect(err: Error): void {
    if (this.closed) return
    this.closed = true
    for (const controller of this.inboundControllers.values()) {
      controller.abort()
    }
    this.inboundControllers.clear()
    for (const entry of this.pending.values()) {
      entry.reject(err)
    }
    this.pending.clear()
  }
}

// =============================================================================
// Shared Serialized Domain Payloads
// =============================================================================

export interface SerializedModelSummary {
  provider: string
  id: string
  name: string
  api: string
  baseUrl?: string
  reasoning: boolean
  input: string[]
  contextWindow: number
  maxTokens: number
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number }
}

export interface HostContextSnapshot {
  cwd: string
  model?: SerializedModelSummary
  scopedModels?: Array<{ model: SerializedModelSummary; thinkingLevel?: ThinkingLevel }>
  thinkingLevel?: ThinkingLevel
  isIdle: boolean
  isProjectTrusted: boolean
  hasPendingMessages: boolean
  activeTools: string[]
  systemPrompt: string
  contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null }
}

export interface SerializedToolDescriptor {
  name: string
  label: string
  description: string
  promptSnippet?: string
  promptGuidelines?: string[]
  parameters: Record<string, unknown>
  outputSchema?: Record<string, unknown>
  exposure?: ToolExposure
  namespace?: ToolNamespace
  annotations?: ToolAnnotations
  defaultActive?: boolean
  executionMode?: ToolExecutionMode
  extensionPath: string
}

export interface SerializedCommandDescriptor {
  name: string
  description?: string
  hasArgumentCompletions: boolean
  extensionPath: string
}

export interface SerializedProviderRegistration {
  name: string
  config: Omit<ProviderConfig, 'streamSimple' | 'oauth' | 'refreshModels' | 'images' | 'classifiers'>
  extensionPath: string
}

export interface SerializedVirtualModelRegistration {
  provider: string
  id: string
  name: string
  description?: string
  extensionPath: string
}

export interface SerializedMcpServerRegistration {
  name: string
  config: McpServerConfig
  extensionPath: string
}

export interface LoadedExtensionDescriptor {
  id: string
  name: string
  stagedPath: string
  originalPath: string
  displayPath: string
  tools: string[]
  commands: string[]
  events: string[]
  warnings?: string[]
  error?: string
}

export interface InitWorkerParams {
  shadowRoot: string
  workerAgentDir: string
  extensions: Array<{
    id: string
    name: string
    stagedPath: string
    originalPath: string
    displayPath: string
  }>
  context: HostContextSnapshot
}

export interface InitWorkerResult {
  extensions: LoadedExtensionDescriptor[]
  tools: SerializedToolDescriptor[]
  commands: SerializedCommandDescriptor[]
  subscribedEvents: string[]
  providers: SerializedProviderRegistration[]
  virtualModels: SerializedVirtualModelRegistration[]
  mcpServers: SerializedMcpServerRegistration[]
  errors: Array<{ path: string; originalPath?: string; error: string }>
  warnings: Array<{ path: string; warning: string }>
}

export interface ExecuteToolParams {
  toolCallId: string
  toolName: string
  params: Record<string, unknown>
  context: HostContextSnapshot
}

export interface ToolUpdateNotification {
  toolCallId: string
  partialResult: AgentToolResult<unknown>
}

export interface ExecuteCommandParams {
  commandName: string
  args: string
  context: HostContextSnapshot
}

export interface CompleteCommandArgsParams {
  commandName: string
  prefix: string
}

export interface EmitEventParams {
  eventType: string
  event: Record<string, unknown>
  context: HostContextSnapshot
}

export interface EmitEventResult {
  result?: unknown
  /** For `tool_call` handlers that mutate `event.input` in place. */
  mutatedInput?: Record<string, unknown>
  /** For `before_agent_start` handlers that mutate `event.systemPromptOptions`. */
  mutatedSystemPromptOptions?: Record<string, unknown>
  /** For `before_provider_headers` handlers that mutate `event.headers` in place. */
  mutatedHeaders?: Record<string, string | null>
}

export interface SendMessageRpcParams {
  message: {
    customType: string
    content: string | (TextContent | ImageContent)[]
    display: boolean
    details?: unknown
  }
  options?: {
    triggerTurn?: boolean
    deliverAs?: 'steer' | 'followUp' | 'nextTurn'
  }
}

export interface ExecuteNestedToolRpcParams {
  parentToolCallId: string
  name: string
  args: unknown
}

export interface NestedToolOutcome {
  toolCall: { type: 'toolCall'; id: string; name: string; arguments: Record<string, unknown> }
  result: AgentToolResult<unknown>
  isError: boolean
}

export interface RouteVirtualModelParams {
  provider: string
  id: string
  request: Record<string, unknown>
  context: HostContextSnapshot
}

export interface ExtensionErrorNotification {
  extensionPath: string
  event: string
  error: string
  stack?: string
}
