/**
 * Sandboxed Extension Host Worker Process.
 *
 * Executed inside macOS Seatbelt (`sandbox-exec`) with `cwd = shadowRoot` and
 * `ELECTRON_RUN_AS_NODE=1`. Loads third-party pi extensions via upstream
 * `DefaultResourceLoader` (`jiti`), runs an `ExtensionRunner` with `mode = "rpc"` and
 * `hasUI = true`, and proxies runtime actions, Layer-2 UI dialogs, and nested tool calls
 * back to Electron Main over dedicated pipe fds (fd 3: read, fd 4: write).
 */

import { createReadStream, createWriteStream, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import type { AgentMessage, ThinkingLevel } from '@earendil-works/pi-agent-core'
import type { ImageContent } from '@earendil-works/pi-ai'
import {
  DefaultResourceLoader,
  type Extension,
  ExtensionRunner,
  type ExtensionUIContext,
  type ProviderConfig,
  SettingsManager,
  type ToolDefinition
} from '@earendil-works/pi-coding-agent'
import {
  type CompleteCommandArgsParams,
  type EmitEventParams,
  type EmitEventResult,
  type ExecuteCommandParams,
  type ExecuteToolParams,
  type HostContextSnapshot,
  type InitWorkerParams,
  type InitWorkerResult,
  type LoadedExtensionDescriptor,
  type NestedToolOutcome,
  type RouteVirtualModelParams,
  RpcEndpoint,
  type SerializedCommandDescriptor,
  type SerializedMcpServerRegistration,
  type SerializedProviderRegistration,
  type SerializedToolDescriptor,
  type SerializedVirtualModelRegistration
} from './protocol'

function serializeSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object') {
    return { type: 'object', properties: {} }
  }
  try {
    return JSON.parse(JSON.stringify(schema)) as Record<string, unknown>
  } catch {
    return { type: 'object', properties: {} }
  }
}

function serializeTool(tool: ToolDefinition<any, any, any>, extensionPath: string): SerializedToolDescriptor {
  return {
    name: tool.name,
    label: tool.label || tool.name,
    description: tool.description || '',
    ...(tool.promptSnippet ? { promptSnippet: tool.promptSnippet } : {}),
    ...(tool.promptGuidelines ? { promptGuidelines: [...tool.promptGuidelines] } : {}),
    parameters: serializeSchema(tool.parameters),
    ...(tool.outputSchema ? { outputSchema: serializeSchema(tool.outputSchema) } : {}),
    ...(tool.exposure ? { exposure: tool.exposure } : {}),
    ...(tool.namespace ? { namespace: tool.namespace } : {}),
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
    ...(tool.defaultActive !== undefined ? { defaultActive: tool.defaultActive } : {}),
    ...(tool.executionMode ? { executionMode: tool.executionMode } : {}),
    extensionPath
  }
}

function sanitizeProviderConfig(
  config: ProviderConfig
): {
  serialized: SerializedProviderRegistration['config']
  droppedFeatures: string[]
} {
  const droppedFeatures: string[] = []
  if (typeof config.streamSimple === 'function') droppedFeatures.push('streamSimple')
  if (config.oauth) droppedFeatures.push('oauth')
  if (typeof config.refreshModels === 'function') droppedFeatures.push('refreshModels')
  if (config.images) droppedFeatures.push('images')
  if (config.classifiers) droppedFeatures.push('classifiers')

  const serialized: SerializedProviderRegistration['config'] = {
    ...(config.name !== undefined ? { name: config.name } : {}),
    ...(config.baseUrl !== undefined ? { baseUrl: config.baseUrl } : {}),
    ...(config.apiKey !== undefined ? { apiKey: config.apiKey } : {}),
    ...(config.api !== undefined ? { api: config.api } : {}),
    ...(config.headers !== undefined ? { headers: config.headers } : {}),
    ...(config.authHeader !== undefined ? { authHeader: config.authHeader } : {}),
    ...(config.models !== undefined ? { models: config.models } : {})
  }
  return { serialized, droppedFeatures }
}

function main(): void {
  const inputStream = createReadStream('', { fd: 3, autoClose: false })
  const outputStream = createWriteStream('', { fd: 4, autoClose: false })
  const rpc = new RpcEndpoint(inputStream, outputStream)

  let runner: ExtensionRunner | null = null
  let shadowRoot = process.cwd()
  let contextSnapshot: HostContextSnapshot = {
    cwd: shadowRoot,
    isIdle: true,
    isProjectTrusted: false,
    hasPendingMessages: false,
    activeTools: [],
    systemPrompt: ''
  }
  let currentSignal: AbortSignal | undefined
  let cachedSessionEntries: unknown[] = []
  let cachedSessionBranch: unknown[] = []
  let cachedSessionLeafId: string | null = null
  let cachedSessionName: string | undefined
  let cachedSessionHeader: unknown = null
  let cachedModelsAll: unknown[] = []
  let cachedModelsAvailable: unknown[] = []
  let cachedEditorText = ''
  let cachedToolsExpanded = false

  const pendingOutboundOps = new Set<Promise<unknown>>()
  const trackOutbound = (p: Promise<unknown>): void => {
    pendingOutboundOps.add(p)
    void p.finally(() => {
      pendingOutboundOps.delete(p)
    })
  }
  const flushOutboundOps = async (): Promise<void> => {
    while (pendingOutboundOps.size > 0) {
      await Promise.allSettled([...pendingOutboundOps])
    }
  }
  const knownToolNames = new Set<string>()
  const virtualModelRouters = new Map<
    string,
    (request: unknown, ctx: unknown) => unknown | Promise<unknown>
  >()

  const refreshCachedReadViews = async (): Promise<void> => {
    try {
      const snap = await rpc.request<{
        entries: unknown[]
        branch: unknown[]
        leafId: string | null
        sessionName?: string
        header: unknown
        modelsAll: unknown[]
        modelsAvailable: unknown[]
        editorText?: string
        toolsExpanded?: boolean
      }>('get_read_views')
      cachedSessionEntries = snap.entries ?? []
      cachedSessionBranch = snap.branch ?? []
      cachedSessionLeafId = snap.leafId ?? null
      cachedSessionName = snap.sessionName
      cachedSessionHeader = snap.header ?? null
      cachedModelsAll = snap.modelsAll ?? []
      cachedModelsAvailable = snap.modelsAvailable ?? []
      if (typeof snap.editorText === 'string') cachedEditorText = snap.editorText
      if (typeof snap.toolsExpanded === 'boolean') cachedToolsExpanded = snap.toolsExpanded
    } catch {
      // Non-fatal during startup/shutdown
    }
  }

  /**
   * Read-only SessionManager proxy inside the worker:
   * NEVER exposes real vault path or real sessionFile path.
   */
  const proxySessionManager = {
    getCwd: () => shadowRoot,
    getSessionDir: () => undefined,
    getSessionId: () => 'sandboxed-session',
    getSessionFile: () => undefined,
    getLeafId: () => cachedSessionLeafId,
    getLeafEntry: () =>
      cachedSessionBranch.length > 0 ? cachedSessionBranch[cachedSessionBranch.length - 1] : undefined,
    getEntry: (id: string) =>
      (cachedSessionEntries as Array<{ id?: string }>).find((e) => e.id === id),
    getLabel: () => undefined,
    getBranch: () => cachedSessionBranch,
    getHeader: () => cachedSessionHeader,
    getEntries: () => cachedSessionEntries,
    getTree: () => [],
    getSessionName: () => cachedSessionName
  }

  /**
   * Catalog-only ModelRegistry proxy inside the worker:
   * Exposes model metadata (`getAll`, `getAvailable`, `find`) while withholding raw provider
   * API keys so third-party extensions cannot read `<vault>/.piframe/auth.json`.
   */
  const proxyModelRegistry = {
    getAll: () => cachedModelsAll,
    getAvailable: () => cachedModelsAvailable,
    find: (provider: string, modelId: string) =>
      (cachedModelsAll as Array<{ provider?: string; id?: string }>).find(
        (m) => m.provider === provider && m.id === modelId
      ),
    getApiKey: async () => undefined,
    getApiKeyForProvider: async () => undefined,
    getApiKeyAndHeaders: async () => ({ ok: false as const, error: 'Raw API keys are withheld in sandboxed extension host.' }),
    hasConfiguredAuth: (provider: string) =>
      (cachedModelsAvailable as Array<{ provider?: string }>).some((m) => m.provider === provider),
    isUsingOAuth: () => false,
    registerProvider: (name: string, config: ProviderConfig) => {
      const { serialized } = sanitizeProviderConfig(config)
      rpc.notify('dynamic_register_provider', { name, config: serialized, extensionPath: '<runtime>' })
    },
    unregisterProvider: (name: string) => {
      rpc.notify('dynamic_unregister_provider', { name })
    }
  }

  /**
   * Layer-2 UIContext backed by RPC to Main -> React UI.
   * Layer-3 TUI-only methods are safe no-ops (`ctx.mode === 'rpc'`).
   */
  const proxyUIContext: ExtensionUIContext = {
    select: async (title, options, opts) => {
      return rpc.request<string | undefined>(
        'ui_select',
        { title, options, timeoutMs: opts?.timeout },
        { signal: opts?.signal }
      )
    },
    confirm: async (title, message, opts) => {
      return rpc.request<boolean>(
        'ui_confirm',
        { title, message, timeoutMs: opts?.timeout },
        { signal: opts?.signal }
      )
    },
    input: async (title, placeholder, opts) => {
      return rpc.request<string | undefined>(
        'ui_input',
        { title, placeholder, timeoutMs: opts?.timeout },
        { signal: opts?.signal }
      )
    },
    editor: async (title, prefill) => {
      return rpc.request<string | undefined>('ui_editor', { title, prefill })
    },
    notify: (message, type = 'info') => {
      rpc.notify('ui_notify', { message, level: type })
    },
    onTerminalInput: () => () => {},
    setStatus: (key, text) => {
      rpc.notify('ui_set_status', { key, text: text ?? null })
    },
    setWorkingMessage: (message) => {
      rpc.notify('ui_set_working_message', { message: message ?? null })
    },
    setWorkingVisible: (visible) => {
      rpc.notify('ui_set_working_visible', { visible })
    },
    setWorkingIndicator: () => {},
    setHiddenThinkingLabel: () => {},
    setWidget: (key, content, options) => {
      if (content === undefined) {
        rpc.notify('ui_set_widget', { key, value: null })
      } else if (Array.isArray(content)) {
        rpc.notify('ui_set_widget', {
          key,
          value: { lines: content.map(String), placement: options?.placement }
        })
      }
      // Component factory widgets are Layer-3 TUI-only -> safe no-op in rpc mode
    },
    setFooter: () => {},
    setHeader: () => {},
    setTitle: (title) => {
      rpc.notify('ui_set_title', { title })
    },
    custom: async () => undefined as never,
    pasteToEditor: (text) => {
      cachedEditorText += text
      rpc.notify('ui_paste_to_editor', { text })
    },
    setEditorText: (text) => {
      cachedEditorText = text
      rpc.notify('ui_set_editor_text', { text })
    },
    getEditorText: () => cachedEditorText,
    addAutocompleteProvider: () => {},
    setEditorComponent: () => {},
    getEditorComponent: () => undefined,
    theme: {} as ExtensionUIContext['theme'],
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: () => ({ success: false, error: 'TUI themes are not supported in desktop UI mode.' }),
    getToolsExpanded: () => cachedToolsExpanded,
    setToolsExpanded: (expanded) => {
      cachedToolsExpanded = expanded
      rpc.notify('ui_set_tools_expanded', { expanded })
    }
  }

  rpc.onNotification('update_context', (params) => {
    const patch = params as Partial<HostContextSnapshot>
    contextSnapshot = { ...contextSnapshot, ...patch }
  })

  rpc.onRequest('init', async (rawParams) => {
    const params = rawParams as InitWorkerParams
    shadowRoot = params.shadowRoot
    contextSnapshot = { ...params.context, cwd: shadowRoot }
    try {
      process.chdir(shadowRoot)
    } catch {
      // ignore if already in shadowRoot
    }

    mkdirSync(params.workerAgentDir, { recursive: true, mode: 0o700 })
    const byStagedPath = new Map(params.extensions.map((e) => [resolve(e.stagedPath), e]))

    const loader = new DefaultResourceLoader({
      cwd: shadowRoot,
      agentDir: params.workerAgentDir,
      settingsManager: SettingsManager.inMemory(),
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      additionalExtensionPaths: params.extensions.map((e) => e.stagedPath)
    })
    await loader.reload()

    const loaded = loader.getExtensions()
    const runtime = loaded.runtime

    const warnings: Array<{ path: string; warning: string }> = [
      ...(loaded.warnings ?? []).map((w) => ({ path: w.path, warning: w.warning }))
    ]

    // Extract providers, virtual models, and MCP servers registered during load
    const providers: SerializedProviderRegistration[] = []
    for (const pending of runtime.pendingProviderRegistrations) {
      const { serialized, droppedFeatures } = sanitizeProviderConfig(pending.config)
      if (droppedFeatures.length > 0) {
        warnings.push({
          path: pending.extensionPath,
          warning: `Provider "${pending.name}" skipped non-serializable callbacks in sandboxed host: ${droppedFeatures.join(', ')}`
        })
      }
      providers.push({
        name: pending.name,
        config: serialized,
        extensionPath: pending.extensionPath
      })
    }
    runtime.pendingProviderRegistrations = []
    if (runtime.pendingNativeProviderRegistrations.length > 0) {
      for (const pending of runtime.pendingNativeProviderRegistrations) {
        warnings.push({
          path: pending.extensionPath,
          warning: `Native provider "${pending.provider.id}" cannot run in-process from sandboxed extension host.`
        })
      }
      runtime.pendingNativeProviderRegistrations = []
    }

    const virtualModels: SerializedVirtualModelRegistration[] = []
    for (const pending of runtime.pendingVirtualModelRegistrations) {
      const def = pending.definition
      const key = `${def.provider}::${def.id}`
      virtualModelRouters.set(key, (request) => def.route(request as never))
      virtualModels.push({
        provider: def.provider,
        id: def.id,
        name: def.name,
        extensionPath: pending.extensionPath
      })
    }
    runtime.pendingVirtualModelRegistrations = []

    const mcpServers: SerializedMcpServerRegistration[] = runtime.mcpServers.list().map((s) => ({
      name: s.name,
      config: s.config,
      extensionPath: s.extensionPath
    }))

    runner = new ExtensionRunner(
      loaded.extensions,
      runtime,
      shadowRoot,
      proxySessionManager as never,
      proxyModelRegistry as never
    )

    runner.onError((err) => {
      rpc.notify('report_error', {
        extensionPath: err.extensionPath,
        event: err.event,
        error: err.error,
        stack: err.stack
      })
    })

    const publishNewDynamicTools = (): void => {
      if (!runner) return
      for (const ext of loaded.extensions) {
        for (const registered of ext.tools.values()) {
          if (!knownToolNames.has(registered.definition.name)) {
            knownToolNames.add(registered.definition.name)
            rpc.notify(
              'dynamic_register_tool',
              serializeTool(registered.definition, ext.resolvedPath || ext.path)
            )
          }
        }
      }
    }

    runner.bindCore(
      {
        sendMessage: (message, options) => {
          trackOutbound(rpc.request('send_message', { message, options }).catch(() => {}))
        },
        sendUserMessage: (content, options) => {
          rpc.notify('send_user_message', { content, options })
        },
        appendEntry: (customType, data) => {
          rpc.notify('append_entry', { customType, data })
        },
        appendUsage: (record) => {
          rpc.notify('append_usage', record)
        },
        setSessionName: (name) => {
          cachedSessionName = name
          rpc.notify('set_session_name', { name })
        },
        getSessionName: () => cachedSessionName,
        setLabel: (entryId, label) => {
          rpc.notify('set_label', { entryId, label })
        },
        getActiveTools: () => [...contextSnapshot.activeTools],
        getAllTools: () => [],
        getSettings: () => ({} as never),
        setActiveTools: (toolNames) => {
          contextSnapshot.activeTools = [...toolNames]
          rpc.notify('set_active_tools', { toolNames })
        },
        refreshTools: () => {
          publishNewDynamicTools()
        },
        getCommands: () => [],
        setModel: async (model) => {
          return rpc.request<boolean>('set_model', { provider: model.provider, id: model.id })
        },
        getThinkingLevel: () => (contextSnapshot.thinkingLevel ?? 'off') as ThinkingLevel,
        setThinkingLevel: (level) => {
          contextSnapshot.thinkingLevel = level
          rpc.notify('set_thinking_level', { level })
        }
      },
      {
        getModel: () => contextSnapshot.model as never,
        getScopedModels: () => (contextSnapshot.scopedModels ?? []) as never,
        isIdle: () => contextSnapshot.isIdle,
        isProjectTrusted: () => contextSnapshot.isProjectTrusted,
        getSignal: () => currentSignal,
        abort: () => {
          rpc.notify('abort')
        },
        hasPendingMessages: () => contextSnapshot.hasPendingMessages,
        shutdown: () => {
          rpc.notify('request_shutdown')
        },
        getContextUsage: () => contextSnapshot.contextUsage,
        compact: (options) => {
          rpc.notify('compact', { customInstructions: options?.customInstructions })
        },
        getSystemPrompt: () => contextSnapshot.systemPrompt,
        executeTool: async (parentToolCallId, name, args, opts) => {
          return (await rpc.request<NestedToolOutcome>(
            'execute_nested_tool',
            { parentToolCallId, name, args },
            { signal: opts?.signal }
          )) as never
        }
      },
      {
        registerProvider: (name, config) => {
          const { serialized } = sanitizeProviderConfig(config)
          rpc.notify('dynamic_register_provider', { name, config: serialized, extensionPath: '<runtime>' })
        },
        unregisterProvider: (name) => {
          rpc.notify('dynamic_unregister_provider', { name })
        },
        registerVirtualModel: (def) => {
          const key = `${def.provider}::${def.id}`
          virtualModelRouters.set(key, (request) => def.route(request as never))
          rpc.notify('dynamic_register_virtual_model', {
            provider: def.provider,
            id: def.id,
            name: def.name,
            extensionPath: '<runtime>'
          })
        },
        unregisterVirtualModel: (provider, id) => {
          virtualModelRouters.delete(`${provider}::${id}`)
          rpc.notify('dynamic_unregister_virtual_model', { provider, id })
        }
      }
    )

    runner.setUIContext(proxyUIContext, 'rpc')
    runner.bindCommandContext({
      waitForIdle: async () => {
        await rpc.request('cmd_wait_for_idle')
      },
      newSession: async () => {
        return rpc.request<{ cancelled: boolean }>('cmd_new_session')
      },
      fork: async () => ({ cancelled: true }),
      navigateTree: async () => ({ cancelled: true }),
      switchSession: async () => ({ cancelled: true }),
      reload: async () => {
        await rpc.request('cmd_reload')
      }
    })

    await refreshCachedReadViews()

    const tools: SerializedToolDescriptor[] = []
    const commands: SerializedCommandDescriptor[] = []
    const subscribedEvents = new Set<string>()
    const extDescriptors: LoadedExtensionDescriptor[] = []

    for (const ext of loaded.extensions as Extension[]) {
      const stagedAbs = resolve(ext.resolvedPath || ext.path)
      const meta = byStagedPath.get(stagedAbs)
      const extTools: string[] = []
      const extCommands: string[] = []
      const extEvents: string[] = []

      for (const registered of ext.tools.values()) {
        extTools.push(registered.definition.name)
        knownToolNames.add(registered.definition.name)
        tools.push(serializeTool(registered.definition, meta?.originalPath ?? stagedAbs))
      }
      for (const cmd of ext.commands.values()) {
        extCommands.push(cmd.name)
        commands.push({
          name: cmd.name,
          description: cmd.description,
          hasArgumentCompletions: typeof cmd.getArgumentCompletions === 'function',
          extensionPath: meta?.originalPath ?? stagedAbs
        })
      }
      for (const [evName, handlers] of ext.handlers.entries()) {
        if (handlers.length > 0) {
          extEvents.push(evName)
          subscribedEvents.add(evName)
        }
      }

      extDescriptors.push({
        id: meta?.id ?? stagedAbs,
        name: meta?.name ?? stagedAbs,
        stagedPath: stagedAbs,
        originalPath: meta?.originalPath ?? stagedAbs,
        displayPath: meta?.displayPath ?? stagedAbs,
        tools: extTools,
        commands: extCommands,
        events: extEvents
      })
    }

    const errors = loaded.errors.map((err) => {
      const stagedAbs = resolve(err.path)
      const meta = byStagedPath.get(stagedAbs)
      return {
        path: err.path,
        originalPath: meta?.originalPath,
        error: err.error
      }
    })

    const response: InitWorkerResult = {
      extensions: extDescriptors,
      tools,
      commands,
      subscribedEvents: [...subscribedEvents],
      providers,
      virtualModels,
      mcpServers,
      errors,
      warnings
    }
    return response
  })

  rpc.onRequest('execute_tool', async (rawParams, signal) => {
    if (!runner) throw new Error('Extension host not initialized')
    const params = rawParams as ExecuteToolParams
    contextSnapshot = { ...params.context, cwd: shadowRoot }
    await refreshCachedReadViews()

    const tool = runner.getToolDefinition(params.toolName)
    if (!tool) {
      throw new Error(`Unknown extension tool: ${params.toolName}`)
    }

    const prevSignal = currentSignal
    currentSignal = signal
    try {
      const ctx = runner.createToolContext(params.toolCallId, signal)
      const preparedArgs =
        typeof tool.prepareArguments === 'function'
          ? tool.prepareArguments(params.params)
          : params.params
      const result = await tool.execute(
        params.toolCallId,
        preparedArgs as never,
        signal,
        (partialResult) => {
          rpc.notify('tool_update', {
            toolCallId: params.toolCallId,
            partialResult
          })
        },
        ctx
      )
      await flushOutboundOps()
      return result
    } finally {
      currentSignal = prevSignal
    }
  })

  rpc.onRequest('execute_command', async (rawParams, signal) => {
    if (!runner) throw new Error('Extension host not initialized')
    const params = rawParams as ExecuteCommandParams
    contextSnapshot = { ...params.context, cwd: shadowRoot }
    await refreshCachedReadViews()

    const cmd = runner.getCommand(params.commandName)
    if (!cmd) {
      throw new Error(`Unknown extension command: /${params.commandName}`)
    }

    const prevSignal = currentSignal
    currentSignal = signal
    try {
      const ctx = runner.createCommandContext()
      await cmd.handler(params.args, ctx)
      await flushOutboundOps()
      return { ok: true }
    } finally {
      currentSignal = prevSignal
    }
  })

  rpc.onRequest('complete_command_args', async (rawParams) => {
    if (!runner) return null
    const params = rawParams as CompleteCommandArgsParams
    const cmd = runner.getCommand(params.commandName)
    if (!cmd || typeof cmd.getArgumentCompletions !== 'function') return null
    return await cmd.getArgumentCompletions(params.prefix)
  })

  rpc.onRequest('route_virtual_model', async (rawParams) => {
    const params = rawParams as RouteVirtualModelParams
    contextSnapshot = { ...params.context, cwd: shadowRoot }
    const router = virtualModelRouters.get(`${params.provider}::${params.id}`)
    if (!router) {
      throw new Error(`Unknown virtual model router: ${params.provider}/${params.id}`)
    }
    return await router(params.request, runner?.createContext())
  })

  rpc.onRequest('emit_event', async (rawParams, signal) => {
    if (!runner) return {} as EmitEventResult
    const params = rawParams as EmitEventParams
    contextSnapshot = { ...params.context, cwd: shadowRoot }
    if (params.eventType === 'session_start' || params.eventType === 'before_agent_start') {
      await refreshCachedReadViews()
    }

    const prevSignal = currentSignal
    currentSignal = signal
    try {
      const ev = params.event
      switch (params.eventType) {
        case 'tool_call': {
          const inputCopy =
            ev.input && typeof ev.input === 'object'
              ? structuredClone(ev.input as Record<string, unknown>)
              : {}
          const eventObj = { ...ev, input: inputCopy }
          const result = await runner.emitToolCall(eventObj as never)
          return { result, mutatedInput: eventObj.input } satisfies EmitEventResult
        }
        case 'tool_result': {
          const result = await runner.emitToolResult(ev as never)
          return { result } satisfies EmitEventResult
        }
        case 'context': {
          const messages = await runner.emitContext((ev.messages as AgentMessage[]) ?? [])
          return { result: { messages } } satisfies EmitEventResult
        }
        case 'before_provider_request': {
          const payload = await runner.emitBeforeProviderRequest(ev.payload)
          return { result: payload } satisfies EmitEventResult
        }
        case 'before_provider_headers': {
          const headers = { ...(ev.headers as Record<string, string | null>) }
          const updated = await runner.emitBeforeProviderHeaders(headers as never)
          return { mutatedHeaders: updated as Record<string, string | null> } satisfies EmitEventResult
        }
        case 'before_agent_start': {
          const promptOpts = structuredClone(
            (ev.systemPromptOptions as Record<string, unknown>) ?? { cwd: shadowRoot }
          )
          const trigger =
            ev.messageType === 'custom'
              ? { messageType: 'custom' as const, message: ev.message as never }
              : {
                  messageType: 'user' as const,
                  prompt: String(ev.prompt ?? ''),
                  images: ev.images as ImageContent[] | undefined
                }
          const result = await runner.emitBeforeAgentStart(trigger, promptOpts as never)
          return {
            result,
            mutatedSystemPromptOptions: promptOpts
          } satisfies EmitEventResult
        }
        case 'input': {
          const result = await runner.emitInput(
            String(ev.text ?? ''),
            ev.images as ImageContent[] | undefined,
            (ev.source as 'interactive' | 'rpc' | 'extension') ?? 'interactive',
            ev.streamingBehavior as 'steer' | 'followUp' | undefined
          )
          return { result } satisfies EmitEventResult
        }
        case 'message_end': {
          const result = await runner.emitMessageEnd(ev as never)
          return { result } satisfies EmitEventResult
        }
        case 'resources_discover': {
          const result = await runner.emitResourcesDiscover(
            shadowRoot,
            (ev.reason as 'startup' | 'reload') ?? 'startup'
          )
          return { result } satisfies EmitEventResult
        }
        default: {
          const result = await runner.emit(ev as never)
          return { result } satisfies EmitEventResult
        }
      }
    } finally {
      currentSignal = prevSignal
    }
  })

  rpc.onRequest('shutdown', async () => {
    try {
      if (runner && runner.hasHandlers('session_shutdown')) {
        await runner.emit({ type: 'session_shutdown', reason: 'quit' } as never)
      }
    } catch {
      // ignore shutdown handler errors
    }
    setTimeout(() => {
      process.exit(0)
    }, 10)
    return { ok: true }
  })

  process.on('uncaughtException', (err) => {
    rpc.notify('report_error', {
      extensionPath: '<worker>',
      event: 'uncaughtException',
      error: err.message,
      stack: err.stack
    })
  })
  process.on('unhandledRejection', (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason))
    rpc.notify('report_error', {
      extensionPath: '<worker>',
      event: 'unhandledRejection',
      error: err.message,
      stack: err.stack
    })
  })
}

main()
