import {
  getHostNavigationBridge,
  resolveSessionId,
  unavailableNavigationResult
} from './bridge.js'
import type {
  HostNavigationOptions,
  HostNavigationResult,
  HostWorkspaceNavigationRequest,
  NavigationToolContext,
  NavigationToolDefinition,
  NavigationToolResult,
  WorkspaceNavigationPrepared,
  WorkspaceNavigationToolConfig
} from './types.js'

const DEFAULT_ANNOTATIONS: NonNullable<NavigationToolDefinition['annotations']> = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
}

export function createWorkspaceNavigationTool<
  TParams = unknown,
  TAction extends string = string,
  TPayload = unknown,
  TDetails = unknown
>(
  config: WorkspaceNavigationToolConfig<TParams, TAction, TPayload, TDetails>
): NavigationToolDefinition<TParams, TDetails> {
  return {
    name: config.name,
    label: config.label,
    description: config.description,
    ...(config.promptSnippet !== undefined ? { promptSnippet: config.promptSnippet } : {}),
    ...(config.promptGuidelines !== undefined ? { promptGuidelines: config.promptGuidelines } : {}),
    parameters: config.parameters,
    annotations: {
      ...DEFAULT_ANNOTATIONS,
      ...config.annotations
    },
    executionMode: config.executionMode ?? 'sequential',
    async execute(
      _toolCallId: string,
      params: TParams,
      _signal: AbortSignal | undefined,
      _onUpdate: ((partialResult: NavigationToolResult<TDetails>) => void) | undefined,
      ctx: NavigationToolContext
    ): Promise<NavigationToolResult<TDetails>> {
      const host = getHostNavigationBridge(ctx)
      if (!host?.bridge.navigation) {
        return unavailableNavigationResult(
          config.extensionLabel
        ) as unknown as NavigationToolResult<TDetails>
      }

      let prepared: WorkspaceNavigationPrepared<TAction, TPayload, TDetails>
      try {
        prepared = await config.prepare(params, ctx)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return {
          content: [{ type: 'text', text: message }],
          details: { error: message } as unknown as TDetails,
          isError: true
        }
      }

      if ('error' in prepared) {
        return {
          content: [{ type: 'text', text: prepared.error }],
          details: (prepared.details !== undefined
            ? prepared.details
            : { error: prepared.error }) as TDetails,
          isError: true
        }
      }

      const sessionId = resolveSessionId(ctx)
      const navOptions: HostNavigationOptions = {}
      if (sessionId !== undefined) navOptions.sessionId = sessionId
      if (config.timeoutMs !== undefined) navOptions.timeoutMs = config.timeoutMs

      const request: HostWorkspaceNavigationRequest<TAction, TPayload> = {
        extensionId: config.extensionId,
        workspaceId: config.workspaceId,
        action: prepared.action,
        ...(prepared.payload !== undefined ? { payload: prepared.payload } : {})
      }

      let result: HostNavigationResult
      try {
        result = await host.bridge.navigation.navigateWorkspace(
          request,
          Object.keys(navOptions).length > 0 ? navOptions : undefined
        )
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return {
          content: [{ type: 'text', text: message }],
          details: { error: message } as unknown as TDetails,
          isError: true
        }
      }

      if (!result.ok) {
        const errorText = result.error || result.message || 'Navigation failed.'
        return {
          content: [{ type: 'text', text: errorText }],
          details: {
            error: errorText,
            ...(result.state !== undefined ? { state: result.state } : {})
          } as unknown as TDetails,
          isError: true
        }
      }

      const text = config.formatSuccess
        ? config.formatSuccess(result, prepared)
        : prepared.summary ?? result.message ?? JSON.stringify(result.state ?? { ok: true })
      const details = (
        prepared.details !== undefined ? prepared.details : (result.state ?? { ok: true })
      ) as TDetails

      return {
        content: [{ type: 'text', text }],
        details
      }
    }
  }
}
