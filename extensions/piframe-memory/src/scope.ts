/**
 * Strict install-scope resolution for `piframe-memory`.
 *
 * - Global (`user`) install  -> `<agentDir>/piframe-extension-data/piframe-memory`
 * - Vault/project (`project`) install -> `<cwd>/.pi/piframe-extension-data/piframe-memory`
 *
 * Follows Pi's `sourceInfo.scope` strictly with no cross-scope mixing.
 */

import { realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  EXTENSION_ID,
  MEMORY_TOOL_NAMES,
  type PiExtensionAPI,
  type PiExtensionContext,
  type PiSourceInfo,
  type ResolvedMemoryLocation
} from './types'

const OWN_TOOL_SET = new Set<string>(MEMORY_TOOL_NAMES)

export interface ResolveMemoryLocationOptions {
  agentDirOverride?: string
  modulePath?: string
  env?: Readonly<Record<string, string | undefined>>
}

function safeRealpath(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

function isPathInsideDir(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(safeRealpath(parentDir), safeRealpath(candidatePath))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

export function resolveCwd(ctx?: PiExtensionContext): string {
  if (typeof ctx?.cwd === 'string' && ctx.cwd.trim().length > 0) {
    return path.resolve(ctx.cwd.trim())
  }
  return path.resolve(process.cwd())
}

export function resolveGlobalAgentDir(options?: ResolveMemoryLocationOptions): string {
  const override = options?.agentDirOverride?.trim()
  if (override) return path.resolve(override)

  const env = options?.env ?? process.env
  const envAgentDir = env.PI_CODING_AGENT_DIR?.trim()
  if (envAgentDir) return path.resolve(envAgentDir)

  return path.join(os.homedir(), '.pi', 'agent')
}

function findOwnToolSourceInfo(pi?: PiExtensionAPI): PiSourceInfo | undefined {
  if (typeof pi?.getAllTools !== 'function') return undefined
  try {
    const allTools = pi.getAllTools()
    if (!Array.isArray(allTools)) return undefined
    for (const tool of allTools) {
      if (tool && OWN_TOOL_SET.has(tool.name) && tool.sourceInfo) {
        return tool.sourceInfo
      }
    }
  } catch {
    // Extension runtime may not be fully bound yet in minimal harnesses.
  }
  return undefined
}

function resolveDefaultModulePath(): string | undefined {
  try {
    return fileURLToPath(import.meta.url)
  } catch {
    return undefined
  }
}

function normalizeUserBaseDir(baseDir: string): string {
  const resolved = path.resolve(baseDir)
  // Top-level auto-discovered extensions may report either `<agentDir>` or `<agentDir>/extensions`.
  if (path.basename(resolved) === 'extensions') {
    return path.dirname(resolved)
  }
  return resolved
}

export function getProjectMemoryRoot(cwd: string): string {
  return path.join(path.resolve(cwd), '.pi', 'piframe-extension-data', EXTENSION_ID)
}

export function getGlobalMemoryRoot(agentDir: string): string {
  return path.join(path.resolve(agentDir), 'piframe-extension-data', EXTENSION_ID)
}

export function resolveMemoryLocation(
  pi?: PiExtensionAPI,
  ctx?: PiExtensionContext,
  options?: ResolveMemoryLocationOptions
): ResolvedMemoryLocation {
  const cwd = resolveCwd(ctx)
  const sourceInfo = findOwnToolSourceInfo(pi)

  if (sourceInfo?.scope === 'project') {
    return {
      scope: 'project',
      rootDir: getProjectMemoryRoot(cwd),
      reason: 'tool-source-info'
    }
  }

  if (sourceInfo?.scope === 'user') {
    const agentDir =
      sourceInfo.origin === 'top-level' &&
      typeof sourceInfo.baseDir === 'string' &&
      sourceInfo.baseDir.trim().length > 0 &&
      !options?.agentDirOverride?.trim()
        ? normalizeUserBaseDir(sourceInfo.baseDir.trim())
        : resolveGlobalAgentDir(options)
    return {
      scope: 'user',
      rootDir: getGlobalMemoryRoot(agentDir),
      reason: 'tool-source-info'
    }
  }

  // Fallback for `temporary` scope (e.g., `pi -e ./path`) or unit-test harnesses without getAllTools().
  const candidateModulePath =
    options?.modulePath ?? sourceInfo?.path ?? resolveDefaultModulePath()
  if (candidateModulePath) {
    const projectExtensionsDir = path.join(cwd, '.pi', 'extensions')
    if (isPathInsideDir(projectExtensionsDir, candidateModulePath)) {
      return {
        scope: 'project',
        rootDir: getProjectMemoryRoot(cwd),
        reason: 'module-path'
      }
    }
  }

  const agentDir = resolveGlobalAgentDir(options)
  return {
    scope: 'user',
    rootDir: getGlobalMemoryRoot(agentDir),
    reason: 'default'
  }
}
