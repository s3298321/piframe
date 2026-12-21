/**
 * SandboxedExtensionHostClient — spawns and manages the macOS Seatbelt-confined
 * extension host worker process for a chat session.
 *
 * Guarantees:
 * - Launches worker via `/usr/bin/sandbox-exec` with `generateExtensionHostSeatbeltProfile(...)`.
 * - Communicates via dedicated pipe fds (fd 3 / fd 4) so extension stdout cannot corrupt RPC.
 * - Serializes shadow syncs (`syncFromVault` before, `syncBackToVault` after) around every
 *   extension tool, command, and event invocation.
 * - Scrubs `shadowRoot` and `realVaultPath` -> `/workspace` in outputs, and maps `/workspace`
 *   -> `shadowRoot` in incoming tool params.
 */

import { type ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import type { AgentToolResult, ThinkingLevel } from '@earendil-works/pi-agent-core'
import type { ImageContent, TextContent } from '@earendil-works/pi-ai'
import type { AutocompleteItem } from '@earendil-works/pi-tui'
import type { StagedExtensionSet } from '../extension-stage'
import {
  generateExtensionHostSeatbeltProfile,
  type ShadowWorkspace,
  VIRTUAL_WORKSPACE_LABEL
} from '../shadow-workspace'
import {
  type EmitEventResult,
  type ExtensionErrorNotification,
  type HostContextSnapshot,
  type InitWorkerResult,
  type NestedToolOutcome,
  RpcEndpoint,
  type SendMessageRpcParams,
  type SerializedProviderRegistration,
  type SerializedToolDescriptor,
  type SerializedVirtualModelRegistration,
  type ToolUpdateNotification
} from './protocol'

const SENSITIVE_ENV_PATTERNS = [
  /API_KEY$/i,
  /SECRET/i,
  /TOKEN$/i,
  /^AWS_/i,
  /^AZURE_/i,
  /^GOOGLE_APPLICATION_CREDENTIALS$/i,
  /^ANTHROPIC_/i,
  /^OPENAI_/i,
  /^GEMINI_/i,
  /^OPENROUTER_/i,
  /^PI_AUTH/i
]

function sanitizeWorkerEnv(shadowRoot: string, extTmpDir: string): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (SENSITIVE_ENV_PATTERNS.some((pattern) => pattern.test(key))) continue
    clean[key] = value
  }
  clean.PWD = shadowRoot
  clean.TMPDIR = extTmpDir
  clean.TEMP = extTmpDir
  clean.TMP = extTmpDir
  // When running inside Electron, run the child binary as a plain Node.js process.
  if (process.versions.electron) {
    clean.ELECTRON_RUN_AS_NODE = '1'
  }
  return clean
}

function resolveWorkerScript(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url))
  // 1. Compiled Electron bundle (`out/main/extension-host.js` alongside `out/main/index.js`)
  const compiledAdjacent = join(currentDir, 'extension-host.js')
  if (existsSync(compiledAdjacent)) return compiledAdjacent
  // 2. Compiled Electron bundle if host-client is placed inside `out/main/chunks/`
  const compiledParent = join(currentDir, '..', 'extension-host.js')
  if (existsSync(compiledParent)) return compiledParent
  // 3. Vitest / source execution via jiti bootstrap
  const devBootstrap = join(currentDir, 'worker-dev-bootstrap.mjs')
  if (existsSync(devBootstrap)) return devBootstrap
  throw new Error(`Could not locate extension-host worker entry point near ${currentDir}`)
}

function rewriteStringsDeep(value: unknown, transform: (s: string) => string): unknown {
  if (typeof value === 'string') return transform(value)
  if (Array.isArray(value)) return value.map((item) => rewriteStringsDeep(item, transform))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = rewriteStringsDeep(v, transform)
    }
    return out
  }
  return value
}

export interface HostReverseCallbacks {
  getContextSnapshot: () => HostContextSnapshot
  getReadViews: () => {
    entries: unknown[]
    branch: unknown[]
    leafId: string | null
    sessionName?: string
    header: unknown
    modelsAll: unknown[]
    modelsAvailable: unknown[]
    editorText?: string
    toolsExpanded?: boolean
  }
  sendMessage: (params: SendMessageRpcParams) => Promise<void> | void
  sendUserMessage: (params: {
    content: string | (TextContent | ImageContent)[]
    options?: { deliverAs?: 'steer' | 'followUp'; expandPromptTemplates?: boolean }
  }) => void
  appendEntry: (customType: string, data?: unknown) => void
  appendUsage: (record: unknown) => void
  setSessionName: (name: string) => void
  setLabel: (entryId: string, label: string | undefined) => void
  setActiveTools: (toolNames: string[]) => void
  setModel: (provider: string, id: string) => Promise<boolean>
  setThinkingLevel: (level: ThinkingLevel) => void
  abort: () => void
  compact: (customInstructions?: string) => void
  executeNestedTool: (
    parentToolCallId: string,
    name: string,
    args: unknown,
    signal: AbortSignal
  ) => Promise<NestedToolOutcome>
  onDynamicToolRegistered: (tool: SerializedToolDescriptor) => void
  onDynamicProviderRegistered: (reg: SerializedProviderRegistration) => void
  onDynamicProviderUnregistered: (name: string) => void
  onDynamicVirtualModelRegistered: (reg: SerializedVirtualModelRegistration) => void
  onDynamicVirtualModelUnregistered: (provider: string, id: string) => void
  onError: (err: ExtensionErrorNotification) => void
  onCrash: (message: string) => void
  ui: {
    select: (
      title: string,
      options: string[],
      timeoutMs: number | undefined,
      signal: AbortSignal
    ) => Promise<string | undefined>
    confirm: (
      title: string,
      message: string,
      timeoutMs: number | undefined,
      signal: AbortSignal
    ) => Promise<boolean>
    input: (
      title: string,
      placeholder: string | undefined,
      timeoutMs: number | undefined,
      signal: AbortSignal
    ) => Promise<string | undefined>
    editor: (title: string, prefill: string | undefined, signal: AbortSignal) => Promise<string | undefined>
    notify: (message: string, level: 'info' | 'warning' | 'error') => void
    setStatus: (key: string, text: string | null) => void
    setWorkingMessage: (message: string | null) => void
    setWorkingVisible: (visible: boolean) => void
    setTitle: (title: string) => void
    setWidget: (
      key: string,
      value: { lines: string[]; placement?: 'aboveEditor' | 'belowEditor' } | null
    ) => void
    setEditorText: (text: string) => void
    pasteToEditor: (text: string) => void
    setToolsExpanded: (expanded: boolean) => void
  }
  cmd: {
    waitForIdle: () => Promise<void>
    newSession: () => Promise<{ cancelled: boolean }>
    reload: () => Promise<void>
  }
}

export interface SandboxedExtensionHostOptions {
  realVaultPath: string
  shadow: ShadowWorkspace
  staged: StagedExtensionSet
  userDataDir?: string
  callbacks: HostReverseCallbacks
}

export class SandboxedExtensionHostClient {
  private readonly opts: SandboxedExtensionHostOptions
  private readonly extTmpDir: string
  private readonly workerAgentDir: string
  private readonly profilePath: string
  private child: ChildProcess | null = null
  private rpc: RpcEndpoint | null = null
  private initResult: InitWorkerResult | null = null
  private disposed = false
  private readonly toolUpdateListeners = new Map<string, (partial: AgentToolResult<unknown>) => void>()
  private stderrChunks: string[] = []

  constructor(opts: SandboxedExtensionHostOptions) {
    this.opts = opts
    const token = randomUUID().slice(0, 10)
    const baseTmp = join(opts.shadow.getShadowBaseDir(), `ext-tmp-${token}`)
    mkdirSync(baseTmp, { recursive: true, mode: 0o700 })
    this.extTmpDir = realpathSync(baseTmp)
    this.workerAgentDir = join(this.extTmpDir, 'agent')
    mkdirSync(this.workerAgentDir, { recursive: true, mode: 0o700 })
    this.profilePath = join(opts.shadow.getShadowBaseDir(), `ext-host-${token}.sb`)
  }

  getInitResult(): InitWorkerResult | null {
    return this.initResult
  }

  isAlive(): boolean {
    return !this.disposed && this.child !== null && this.child.exitCode === null
  }

  async start(): Promise<InitWorkerResult> {
    if (this.disposed) throw new Error('SandboxedExtensionHostClient has been disposed')
    const shadowRoot = this.opts.shadow.getShadowRoot()
    await this.opts.shadow.runExclusive(async () => {
      this.opts.shadow.syncFromVault()
    })

    const workerScript = resolveWorkerScript()
    const env = sanitizeWorkerEnv(shadowRoot, this.extTmpDir)

    let spawnBin = process.execPath
    let spawnArgs = [workerScript]

    if (process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')) {
      const profile = generateExtensionHostSeatbeltProfile({
        realVaultPath: this.opts.realVaultPath,
        shadowRoot,
        stagedExtensionsDir: this.opts.staged.stageDir,
        extensionTmpDir: this.extTmpDir,
        shadowBaseDir: this.opts.shadow.getShadowBaseDir(),
        stageBaseDir: this.opts.staged.stageBaseDir,
        userDataDir: this.opts.userDataDir
      })
      writeFileSync(this.profilePath, profile, { encoding: 'utf-8', mode: 0o600 })
      spawnBin = '/usr/bin/sandbox-exec'
      spawnArgs = ['-f', this.profilePath, process.execPath, workerScript]
    }

    const child = spawn(spawnBin, spawnArgs, {
      cwd: shadowRoot,
      env,
      // fd 0: ignore, fd 1: stdout (logs), fd 2: stderr (logs), fd 3: Main->Worker, fd 4: Worker->Main
      stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe']
    })
    this.child = child

    child.stderr?.setEncoding('utf-8')
    child.stderr?.on('data', (chunk: string) => {
      this.stderrChunks.push(chunk)
      if (this.stderrChunks.length > 40) this.stderrChunks.shift()
    })

    const toWorker = child.stdio[3] as Writable | null
    const fromWorker = child.stdio[4] as Readable | null
    if (!toWorker || !fromWorker) {
      throw new Error('Failed to open dedicated IPC pipes (fd 3/4) to sandboxed extension host')
    }

    const rpc = new RpcEndpoint(fromWorker, toWorker)
    this.rpc = rpc
    this.bindReverseHandlers(rpc)

    child.on('exit', (code, signal) => {
      const wasDisposed = this.disposed
      this.rpc?.close(`Extension host exited (code=${code}, signal=${signal})`)
      this.child = null
      if (!wasDisposed && code !== 0) {
        const stderrTail = this.stderrChunks.join('').trim().slice(-600)
        const msg = stderrTail
          ? `Sandboxed extension host crashed (exit ${code ?? signal}): ${this.opts.shadow.scrubOutput(stderrTail)}`
          : `Sandboxed extension host exited unexpectedly (code=${code}, signal=${signal})`
        this.opts.callbacks.onCrash(msg)
      }
    })

    const initialContext = {
      ...this.opts.callbacks.getContextSnapshot(),
      cwd: shadowRoot
    }

    const result = await rpc.request<InitWorkerResult>(
      'init',
      {
        shadowRoot,
        workerAgentDir: this.workerAgentDir,
        extensions: this.opts.staged.entries.map((entry) => ({
          id: entry.id,
          name: entry.name,
          stagedPath: entry.stagedPath,
          originalPath: entry.originalPath,
          displayPath: entry.displayPath
        })),
        context: initialContext
      },
      { timeoutMs: 30_000 }
    )

    this.initResult = result
    return result
  }

  private bindReverseHandlers(rpc: RpcEndpoint): void {
    const cb = this.opts.callbacks

    rpc.onNotification('tool_update', (raw) => {
      const msg = raw as ToolUpdateNotification
      const listener = this.toolUpdateListeners.get(msg.toolCallId)
      if (!listener) return
      const scrubbed = rewriteStringsDeep(msg.partialResult, (s) =>
        this.opts.shadow.scrubOutput(s)
      ) as AgentToolResult<unknown>
      listener(scrubbed)
    })

    rpc.onRequest('get_read_views', () => {
      const raw = cb.getReadViews()
      return {
        ...raw,
        entries: rewriteStringsDeep(raw.entries, (s) => this.scrubRealVaultOnly(s)),
        branch: rewriteStringsDeep(raw.branch, (s) => this.scrubRealVaultOnly(s))
      }
    })

    rpc.onRequest('send_message', async (raw) => {
      const params = raw as SendMessageRpcParams
      const scrubbed = rewriteStringsDeep(params, (s) =>
        this.opts.shadow.scrubOutput(s)
      ) as SendMessageRpcParams
      await cb.sendMessage(scrubbed)
      return { ok: true }
    })
    rpc.onNotification('send_user_message', (raw) => {
      const params = raw as {
        content: string | (TextContent | ImageContent)[]
        options?: { deliverAs?: 'steer' | 'followUp'; expandPromptTemplates?: boolean }
      }
      cb.sendUserMessage(params)
    })
    rpc.onNotification('append_entry', (raw) => {
      const { customType, data } = raw as { customType: string; data?: unknown }
      cb.appendEntry(customType, data)
    })
    rpc.onNotification('append_usage', (raw) => cb.appendUsage(raw))
    rpc.onNotification('set_session_name', (raw) => {
      const { name } = raw as { name: string }
      cb.setSessionName(name)
    })
    rpc.onNotification('set_label', (raw) => {
      const { entryId, label } = raw as { entryId: string; label: string | undefined }
      cb.setLabel(entryId, label)
    })
    rpc.onNotification('set_active_tools', (raw) => {
      const { toolNames } = raw as { toolNames: string[] }
      cb.setActiveTools(toolNames)
    })
    rpc.onRequest('set_model', async (raw) => {
      const { provider, id } = raw as { provider: string; id: string }
      return cb.setModel(provider, id)
    })
    rpc.onNotification('set_thinking_level', (raw) => {
      const { level } = raw as { level: ThinkingLevel }
      cb.setThinkingLevel(level)
    })
    rpc.onNotification('abort', () => cb.abort())
    rpc.onNotification('compact', (raw) => {
      const { customInstructions } = raw as { customInstructions?: string }
      cb.compact(customInstructions)
    })
    rpc.onRequest('execute_nested_tool', async (raw, signal) => {
      const { parentToolCallId, name, args } = raw as {
        parentToolCallId: string
        name: string
        args: unknown
      }
      // Sync shadow -> vault before nested built-in tool runs, then vault -> shadow after
      this.opts.shadow.syncBackToVault()
      const outcome = await cb.executeNestedTool(parentToolCallId, name, args, signal)
      this.opts.shadow.syncFromVault()
      return rewriteStringsDeep(outcome, (s) => this.scrubRealVaultOnly(s))
    })

    rpc.onNotification('dynamic_register_tool', (raw) => {
      cb.onDynamicToolRegistered(raw as SerializedToolDescriptor)
    })
    rpc.onNotification('dynamic_register_provider', (raw) => {
      cb.onDynamicProviderRegistered(raw as SerializedProviderRegistration)
    })
    rpc.onNotification('dynamic_unregister_provider', (raw) => {
      const { name } = raw as { name: string }
      cb.onDynamicProviderUnregistered(name)
    })
    rpc.onNotification('dynamic_register_virtual_model', (raw) => {
      cb.onDynamicVirtualModelRegistered(raw as SerializedVirtualModelRegistration)
    })
    rpc.onNotification('dynamic_unregister_virtual_model', (raw) => {
      const { provider, id } = raw as { provider: string; id: string }
      cb.onDynamicVirtualModelUnregistered(provider, id)
    })
    rpc.onNotification('report_error', (raw) => {
      const err = raw as ExtensionErrorNotification
      cb.onError({
        ...err,
        error: this.opts.shadow.scrubOutput(err.error)
      })
    })

    // Layer-2 UIContext RPCs
    rpc.onRequest('ui_select', (raw, signal) => {
      const { title, options, timeoutMs } = raw as {
        title: string
        options: string[]
        timeoutMs?: number
      }
      return cb.ui.select(title, options, timeoutMs, signal)
    })
    rpc.onRequest('ui_confirm', (raw, signal) => {
      const { title, message, timeoutMs } = raw as {
        title: string
        message: string
        timeoutMs?: number
      }
      return cb.ui.confirm(title, message, timeoutMs, signal)
    })
    rpc.onRequest('ui_input', (raw, signal) => {
      const { title, placeholder, timeoutMs } = raw as {
        title: string
        placeholder?: string
        timeoutMs?: number
      }
      return cb.ui.input(title, placeholder, timeoutMs, signal)
    })
    rpc.onRequest('ui_editor', (raw, signal) => {
      const { title, prefill } = raw as { title: string; prefill?: string }
      return cb.ui.editor(title, prefill, signal)
    })
    rpc.onNotification('ui_notify', (raw) => {
      const { message, level } = raw as { message: string; level: 'info' | 'warning' | 'error' }
      cb.ui.notify(this.opts.shadow.scrubOutput(message), level)
    })
    rpc.onNotification('ui_set_status', (raw) => {
      const { key, text } = raw as { key: string; text: string | null }
      cb.ui.setStatus(key, text === null ? null : this.opts.shadow.scrubOutput(text))
    })
    rpc.onNotification('ui_set_working_message', (raw) => {
      const { message } = raw as { message: string | null }
      cb.ui.setWorkingMessage(message)
    })
    rpc.onNotification('ui_set_working_visible', (raw) => {
      const { visible } = raw as { visible: boolean }
      cb.ui.setWorkingVisible(visible)
    })
    rpc.onNotification('ui_set_title', (raw) => {
      const { title } = raw as { title: string }
      cb.ui.setTitle(title)
    })
    rpc.onNotification('ui_set_widget', (raw) => {
      const { key, value } = raw as {
        key: string
        value: { lines: string[]; placement?: 'aboveEditor' | 'belowEditor' } | null
      }
      cb.ui.setWidget(key, value)
    })
    rpc.onNotification('ui_set_editor_text', (raw) => {
      const { text } = raw as { text: string }
      cb.ui.setEditorText(text)
    })
    rpc.onNotification('ui_paste_to_editor', (raw) => {
      const { text } = raw as { text: string }
      cb.ui.pasteToEditor(text)
    })
    rpc.onNotification('ui_set_tools_expanded', (raw) => {
      const { expanded } = raw as { expanded: boolean }
      cb.ui.setToolsExpanded(expanded)
    })

    // Command actions
    rpc.onRequest('cmd_wait_for_idle', () => cb.cmd.waitForIdle())
    rpc.onRequest('cmd_new_session', () => cb.cmd.newSession())
    rpc.onRequest('cmd_reload', () => cb.cmd.reload())
  }

  private scrubRealVaultOnly(text: string): string {
    const vaultPath = this.opts.realVaultPath
    if (!vaultPath || !text.includes(vaultPath)) {
      try {
        const real = realpathSync(vaultPath)
        if (real && text.includes(real)) {
          return text.split(real).join(VIRTUAL_WORKSPACE_LABEL)
        }
      } catch {
        // ignore
      }
      return text
    }
    let out = text.split(vaultPath).join(VIRTUAL_WORKSPACE_LABEL)
    try {
      const real = realpathSync(vaultPath)
      if (real && out.includes(real)) {
        out = out.split(real).join(VIRTUAL_WORKSPACE_LABEL)
      }
    } catch {
      // ignore
    }
    return out
  }

  async executeTool(
    toolCallId: string,
    toolName: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    onUpdate?: (partial: AgentToolResult<unknown>) => void
  ): Promise<AgentToolResult<unknown>> {
    if (!this.rpc || !this.isAlive()) {
      throw new Error(`Sandboxed extension host is not running for tool "${toolName}"`)
    }

    await this.opts.shadow.runExclusive(async () => {
      this.opts.shadow.syncFromVault()
    })

    const rewrittenParams = rewriteStringsDeep(params, (s) =>
      this.opts.shadow.fromVirtualPath(s)
    ) as Record<string, unknown>

    if (onUpdate) {
      this.toolUpdateListeners.set(toolCallId, onUpdate)
    }
    try {
      const result = await this.rpc.request<AgentToolResult<unknown>>(
        'execute_tool',
        {
          toolCallId,
          toolName,
          params: rewrittenParams,
          context: {
            ...this.opts.callbacks.getContextSnapshot(),
            cwd: this.opts.shadow.getShadowRoot()
          }
        },
        { signal }
      )
      return rewriteStringsDeep(result, (s) =>
        this.opts.shadow.scrubOutput(s)
      ) as AgentToolResult<unknown>
    } finally {
      this.toolUpdateListeners.delete(toolCallId)
      await this.opts.shadow.runExclusive(async () => {
        this.opts.shadow.syncBackToVault()
      })
    }
  }

  async executeCommand(commandName: string, args: string, signal?: AbortSignal): Promise<void> {
    if (!this.rpc || !this.isAlive()) {
      throw new Error(`Sandboxed extension host is not running for command "/${commandName}"`)
    }
    await this.opts.shadow.runExclusive(async () => {
      this.opts.shadow.syncFromVault()
    })
    try {
      await this.rpc.request(
        'execute_command',
        {
          commandName,
          args,
          context: {
            ...this.opts.callbacks.getContextSnapshot(),
            cwd: this.opts.shadow.getShadowRoot()
          }
        },
        { signal }
      )
    } finally {
      await this.opts.shadow.runExclusive(async () => {
        this.opts.shadow.syncBackToVault()
      })
    }
  }

  async completeCommandArgs(commandName: string, prefix: string): Promise<AutocompleteItem[] | null> {
    if (!this.rpc || !this.isAlive()) return null
    try {
      return await this.rpc.request<AutocompleteItem[] | null>(
        'complete_command_args',
        { commandName, prefix },
        { timeoutMs: 3000 }
      )
    } catch {
      return null
    }
  }

  async emitEvent(
    eventType: string,
    event: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<EmitEventResult> {
    if (!this.rpc || !this.isAlive()) return {}
    const shouldSync =
      eventType === 'session_start' ||
      eventType === 'before_agent_start' ||
      eventType === 'tool_call' ||
      eventType === 'tool_result' ||
      eventType === 'agent_end'
    if (shouldSync) {
      await this.opts.shadow.runExclusive(async () => {
        this.opts.shadow.syncFromVault()
      })
    }
    try {
      const sanitizedEvent = rewriteStringsDeep(event, (s) =>
        this.scrubRealVaultOnly(s)
      ) as Record<string, unknown>
      const res = await this.rpc.request<EmitEventResult>(
        'emit_event',
        {
          eventType,
          event: sanitizedEvent,
          context: {
            ...this.opts.callbacks.getContextSnapshot(),
            cwd: this.opts.shadow.getShadowRoot()
          }
        },
        { signal }
      )
      return rewriteStringsDeep(res, (s) => this.opts.shadow.scrubOutput(s)) as EmitEventResult
    } finally {
      if (shouldSync) {
        await this.opts.shadow.runExclusive(async () => {
          this.opts.shadow.syncBackToVault()
        })
      }
    }
  }

  async routeVirtualModel(
    provider: string,
    id: string,
    request: Record<string, unknown>
  ): Promise<unknown> {
    if (!this.rpc || !this.isAlive()) {
      throw new Error(`Sandboxed extension host is not running for virtual model ${provider}/${id}`)
    }
    return this.rpc.request('route_virtual_model', {
      provider,
      id,
      request,
      context: {
        ...this.opts.callbacks.getContextSnapshot(),
        cwd: this.opts.shadow.getShadowRoot()
      }
    })
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true

    const child = this.child
    const rpc = this.rpc
    this.child = null
    this.rpc = null

    if (rpc && child && child.exitCode === null) {
      try {
        await rpc.request('shutdown', undefined, { timeoutMs: 1500 })
      } catch {
        // force kill below if graceful shutdown failed
      }
    }

    rpc?.close('SandboxedExtensionHostClient disposed')

    if (child && child.exitCode === null) {
      try {
        child.kill('SIGKILL')
      } catch {
        // ignore
      }
    }

    try {
      rmSync(this.extTmpDir, { recursive: true, force: true })
    } catch {
      // ignore
    }
    try {
      if (existsSync(this.profilePath)) unlinkSync(this.profilePath)
    } catch {
      // ignore
    }
  }
}
