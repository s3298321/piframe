/**
 * Built-in Pi extensions matching the `pi` CLI (`@earendil-works/pi-coding-agent`).
 *
 * The `pi` CLI automatically registers its built-in extensions (`codemode`, `tool-search`, `mcp`)
 * as replaceable `builtin:*` extensions on `DefaultResourceLoader`, whereas embedded SDK callers
 * must pass them explicitly via `extensionFactories`.
 *
 * Registering them with `{ builtin: true, replaceable: true }` preserves 100% `pi` CLI parity:
 * - Enabled by default and configurable via `settings.json` (`-builtin:mcp`, `+builtin:mcp`, etc.)
 * - Automatically replaced if the user installs a third-party extension registering `/mcp`,
 *   `codemode`, or `tool_search`
 * - Marked hidden so built-ins do not inflate user-facing extension counts
 */

import path from 'node:path'
import {
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  type ExtensionAPI,
  type ExtensionFactory,
  getAgentDir,
  type InlineExtension
} from '@earendil-works/pi-coding-agent'
import { createAwarenessExtension, createNavigationExtension } from './workspace-extensions'

export interface PiBuiltInExtensionsOptions {
  agentDir: string
  openExternal?: (url: string) => Promise<void> | void
}

function withScopedAgentDir<T>(agentDir: string, fn: () => T): T {
  const target = path.resolve(agentDir)
  if (path.resolve(getAgentDir()) === target) {
    return fn()
  }
  const previous = process.env.PI_CODING_AGENT_DIR
  process.env.PI_CODING_AGENT_DIR = target
  try {
    return fn()
  } finally {
    if (previous === undefined) {
      delete process.env.PI_CODING_AGENT_DIR
    } else {
      process.env.PI_CODING_AGENT_DIR = previous
    }
  }
}

/**
 * Wraps the SDK's built-in MCP extension so that when `PiSdkService` is given an explicit
 * `agentDir` (for example in isolated tests), synchronous `session_start` config loading
 * reads `<agentDir>/mcp.json` instead of the default `~/.pi/agent/mcp.json`, and server logs
 * write to `<agentDir>/mcp.log`.
 */
function createScopedMcpExtension(options: PiBuiltInExtensionsOptions): ExtensionFactory {
  const baseFactory = createMcpExtension({
    logPath: path.join(options.agentDir, 'mcp.log'),
    ...(options.openExternal
      ? {
          openUrl: (url: string) => {
            void Promise.resolve(options.openExternal?.(url)).catch(() => undefined)
          }
        }
      : {})
  })

  return (pi: ExtensionAPI) => {
    const scopedPi = new Proxy(pi, {
      get(target, prop, receiver) {
        if (prop === 'on') {
          return (event: string, handler: (...args: unknown[]) => unknown) => {
            if (event === 'session_start') {
              return target.on(
                event as Parameters<ExtensionAPI['on']>[0],
                ((...args: unknown[]) =>
                  withScopedAgentDir(options.agentDir, () => handler(...args))) as Parameters<
                  ExtensionAPI['on']
                >[1]
              )
            }
            return target.on(
              event as Parameters<ExtensionAPI['on']>[0],
              handler as Parameters<ExtensionAPI['on']>[1]
            )
          }
        }
        const value = Reflect.get(target, prop, receiver)
        return typeof value === 'function' ? value.bind(target) : value
      }
    })
    return baseFactory(scopedPi)
  }
}

/**
 * Returns the built-in extension factories matching `pi` CLI's default built-in extensions
 * (`codemode`, `tool-search`, `mcp`) plus piframe's built-in workspace extensions
 * (`awareness`, `navigation`).
 */
export function createPiBuiltInExtensions(
  options: PiBuiltInExtensionsOptions
): InlineExtension[] {
  return [
    {
      name: 'codemode',
      factory: createCodemodeExtension(),
      replaceable: true,
      builtin: true
    },
    {
      name: 'tool-search',
      factory: createToolSearchExtension(),
      replaceable: true,
      builtin: true
    },
    {
      name: 'mcp',
      factory: createScopedMcpExtension(options),
      replaceable: true,
      builtin: true
    },
    {
      name: 'awareness',
      factory: createAwarenessExtension(),
      replaceable: true,
      builtin: true
    },
    {
      name: 'navigation',
      factory: createNavigationExtension(),
      replaceable: true,
      builtin: true
    }
  ]
}
