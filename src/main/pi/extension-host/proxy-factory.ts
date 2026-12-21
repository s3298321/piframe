/**
 * In-process ExtensionFactory proxy that bridges Main's `AgentSession` to the
 * Seatbelt-sandboxed extension host child process (`SandboxedExtensionHostClient`).
 *
 * Main's `DefaultResourceLoader` always sets `noExtensions: true`, so NO third-party
 * extension code is ever imported in Electron's main process. Instead, this factory
 * registers proxy tools, commands, subscribed event hooks, declarative providers,
 * virtual models, and MCP server configs backed by RPC calls to the sandboxed worker.
 */

import type {
  ExtensionAPI,
  ExtensionFactory,
  ToolDefinition
} from '@earendil-works/pi-coding-agent'
import type { SandboxedExtensionHostClient } from './host-client'
import type {
  InitWorkerResult,
  SerializedProviderRegistration,
  SerializedToolDescriptor,
  SerializedVirtualModelRegistration
} from './protocol'

export interface SandboxedProxyHandle {
  factory: ExtensionFactory
  /** Names of all tools executing inside the Seatbelt-sandboxed extension host. */
  getSandboxedToolNames: () => ReadonlySet<string>
  registerDynamicTool: (descriptor: SerializedToolDescriptor) => void
  registerDynamicProvider: (reg: SerializedProviderRegistration) => void
  unregisterDynamicProvider: (name: string) => void
  registerDynamicVirtualModel: (reg: SerializedVirtualModelRegistration) => void
  unregisterDynamicVirtualModel: (provider: string, id: string) => void
}

function createProxyToolDefinition(
  descriptor: SerializedToolDescriptor,
  client: SandboxedExtensionHostClient
): ToolDefinition<any, any, any> {
  return {
    name: descriptor.name,
    label: descriptor.label,
    description: descriptor.description,
    ...(descriptor.promptSnippet ? { promptSnippet: descriptor.promptSnippet } : {}),
    ...(descriptor.promptGuidelines ? { promptGuidelines: descriptor.promptGuidelines } : {}),
    parameters: descriptor.parameters as never,
    ...(descriptor.outputSchema ? { outputSchema: descriptor.outputSchema as never } : {}),
    ...(descriptor.exposure ? { exposure: descriptor.exposure } : {}),
    ...(descriptor.namespace ? { namespace: descriptor.namespace } : {}),
    ...(descriptor.annotations ? { annotations: descriptor.annotations } : {}),
    ...(descriptor.defaultActive !== undefined ? { defaultActive: descriptor.defaultActive } : {}),
    ...(descriptor.executionMode ? { executionMode: descriptor.executionMode } : {}),
    async execute(toolCallId, params, signal, onUpdate) {
      return client.executeTool(
        toolCallId,
        descriptor.name,
        (params && typeof params === 'object' ? params : {}) as Record<string, unknown>,
        signal,
        onUpdate
      )
    }
  }
}

export function createSandboxedExtensionProxy(
  client: SandboxedExtensionHostClient,
  initResult: InitWorkerResult
): SandboxedProxyHandle {
  const sandboxedToolNames = new Set<string>()
  let boundApi: ExtensionAPI | null = null

  const registerToolDescriptor = (api: ExtensionAPI, descriptor: SerializedToolDescriptor): void => {
    sandboxedToolNames.add(descriptor.name)
    api.registerTool(createProxyToolDefinition(descriptor, client))
  }

  const registerProviderReg = (api: ExtensionAPI, reg: SerializedProviderRegistration): void => {
    api.registerProvider(reg.name, reg.config)
  }

  const registerVirtualModelReg = (
    api: ExtensionAPI,
    reg: SerializedVirtualModelRegistration
  ): void => {
    api.registerVirtualModel({
      provider: reg.provider,
      id: reg.id,
      name: reg.name,
      route: async (request) => {
        return (await client.routeVirtualModel(
          reg.provider,
          reg.id,
          request as unknown as Record<string, unknown>
        )) as never
      }
    })
  }

  const factory: ExtensionFactory = (pi) => {
    boundApi = pi

    // 1. Proxy all extension tools
    for (const tool of initResult.tools) {
      registerToolDescriptor(pi, tool)
    }

    // 2. Proxy all extension slash commands
    for (const cmd of initResult.commands) {
      pi.registerCommand(cmd.name, {
        description: cmd.description,
        ...(cmd.hasArgumentCompletions
          ? {
              getArgumentCompletions: (prefix) => client.completeCommandArgs(cmd.name, prefix)
            }
          : {}),
        handler: async (args) => {
          await client.executeCommand(cmd.name, args)
        }
      })
    }

    // 3. Register declarative providers, virtual models, and MCP servers
    for (const prov of initResult.providers) {
      registerProviderReg(pi, prov)
    }
    for (const vm of initResult.virtualModels) {
      registerVirtualModelReg(pi, vm)
    }
    for (const mcp of initResult.mcpServers) {
      try {
        pi.registerMcpServer(mcp.name, mcp.config)
      } catch {
        // Non-fatal if MCP server config is invalid or clashes
      }
    }

    // 4. Proxy ONLY events actually subscribed to by at least one loaded extension
    for (const eventType of initResult.subscribedEvents) {
      if (eventType === 'tool_call') {
        pi.on('tool_call', async (event) => {
          const res = await client.emitEvent('tool_call', event as unknown as Record<string, unknown>)
          if (res.mutatedInput && event.input && typeof event.input === 'object') {
            Object.assign(event.input as Record<string, unknown>, res.mutatedInput)
          }
          return res.result as never
        })
      } else if (eventType === 'before_agent_start') {
        pi.on('before_agent_start', async (event) => {
          const res = await client.emitEvent(
            'before_agent_start',
            event as unknown as Record<string, unknown>
          )
          if (res.mutatedSystemPromptOptions && event.systemPromptOptions) {
            Object.assign(
              event.systemPromptOptions as unknown as Record<string, unknown>,
              res.mutatedSystemPromptOptions
            )
          }
          return res.result as never
        })
      } else if (eventType === 'before_provider_headers') {
        pi.on('before_provider_headers', async (event) => {
          const res = await client.emitEvent(
            'before_provider_headers',
            event as unknown as Record<string, unknown>
          )
          if (res.mutatedHeaders && event.headers) {
            for (const [k, v] of Object.entries(res.mutatedHeaders)) {
              ;(event.headers as Record<string, string | null>)[k] = v
            }
          }
        })
      } else {
        pi.on(eventType as never, async (event: unknown) => {
          const res = await client.emitEvent(
            eventType,
            (event && typeof event === 'object' ? event : {}) as Record<string, unknown>
          )
          return res.result as never
        })
      }
    }
  }

  return {
    factory,
    getSandboxedToolNames: () => sandboxedToolNames,
    registerDynamicTool: (descriptor) => {
      if (boundApi) registerToolDescriptor(boundApi, descriptor)
    },
    registerDynamicProvider: (reg) => {
      if (boundApi) registerProviderReg(boundApi, reg)
    },
    unregisterDynamicProvider: (name) => {
      if (boundApi) boundApi.unregisterProvider(name)
    },
    registerDynamicVirtualModel: (reg) => {
      if (boundApi) registerVirtualModelReg(boundApi, reg)
    },
    unregisterDynamicVirtualModel: (provider, id) => {
      if (boundApi) boundApi.unregisterVirtualModel(provider, id)
    }
  }
}
