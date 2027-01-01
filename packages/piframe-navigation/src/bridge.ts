import { realpathSync } from 'node:fs'
import path from 'node:path'
import type {
  HostNavigationBridge,
  HostNavigationOptions,
  HostNavigationResult,
  HostWorkspaceNavigationRequest,
  NavigationToolContext,
  NavigationToolResult
} from './types.js'

function safeRealpath(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

export function resolveSessionId(ctx?: NavigationToolContext): string | undefined {
  const raw = ctx?.ui?.piframe?.sessionId
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

export function getHostNavigationBridge(
  ctx?: NavigationToolContext
): { bridge: HostNavigationBridge; projectPath: string } | null {
  const host = (globalThis as { __PIFRAME__?: HostNavigationBridge }).__PIFRAME__
  if (
    !host ||
    typeof host !== 'object' ||
    typeof host.getProjectPath !== 'function' ||
    !host.navigation ||
    typeof host.navigation.navigateWorkspace !== 'function'
  ) {
    return null
  }

  const hostProject = host.getProjectPath()
  if (typeof hostProject !== 'string' || !hostProject.trim()) {
    return null
  }

  const cwd = typeof ctx?.cwd === 'string' && ctx.cwd.trim() ? ctx.cwd.trim() : null
  if (cwd && safeRealpath(cwd) !== safeRealpath(hostProject)) {
    return null
  }

  return { bridge: host, projectPath: hostProject }
}

/** Alias for `getHostNavigationBridge`. */
export const resolveHostNavigation = getHostNavigationBridge

export function unavailableNavigationResult(
  extensionLabel?: string
): NavigationToolResult<{ error: string; reason: 'host_unavailable' }> {
  const prefix =
    typeof extensionLabel === 'string' && extensionLabel.trim().length > 0
      ? `${extensionLabel.trim()} navigation`
      : 'Workspace navigation'
  const error = `${prefix} requires the piframe desktop app with this project open.`
  return {
    content: [{ type: 'text', text: error }],
    details: { error, reason: 'host_unavailable' },
    isError: true
  }
}

export async function navigateWorkspace<TState = unknown>(
  ctx: NavigationToolContext | undefined,
  request: HostWorkspaceNavigationRequest,
  options?: Omit<HostNavigationOptions, 'sessionId'>
): Promise<HostNavigationResult<TState>> {
  const host = getHostNavigationBridge(ctx)
  if (!host?.bridge.navigation) {
    return {
      ok: false,
      error: 'Workspace navigation requires the piframe desktop app with this project open.'
    }
  }

  const sessionId = resolveSessionId(ctx)
  const navOptions: HostNavigationOptions = {}
  if (sessionId !== undefined) navOptions.sessionId = sessionId
  if (options?.timeoutMs !== undefined) navOptions.timeoutMs = options.timeoutMs

  return host.bridge.navigation.navigateWorkspace<TState>(
    request,
    Object.keys(navOptions).length > 0 ? navOptions : undefined
  )
}
