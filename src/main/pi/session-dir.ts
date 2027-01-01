/**
 * Resolves the active session directory for a workspace using the exact same
 * precedence and defaults as `@earendil-works/pi-coding-agent`:
 *   1. `PI_CODING_AGENT_SESSION_DIR` environment variable (with `~` expanded)
 *      Note: macOS GUI launches do not inherit shell environment variables, so this
 *      env var only applies when piframe is launched from a terminal.
 *   2. Per-project `SettingsManager.getSessionDir()` (`~/.pi/agent/settings.json` ← trusted `<project>/.pi/settings.json`)
 *   3. Pi's default session directory (`<agentDir>/sessions/<encoded-cwd>/`) obtained via Pi's `SessionManager`
 */

import { mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent'
import { resolvePiAgentDir } from './agent-dir'

export const PI_SESSION_DIR_ENV = 'PI_CODING_AGENT_SESSION_DIR'

export interface ResolvedSessionDir {
  dir: string
  defaultDir: string
  /** True when using a non-default directory. All directories require header checks. */
  isCustom: boolean
  source: 'env' | 'settings' | 'default'
}

export interface ResolveProjectSessionsDirOptions {
  agentDir?: string
  settingsManager?: Pick<SettingsManager, 'getSessionDir'>
  env?: NodeJS.ProcessEnv
}

/** Expands a leading `~` or `~/` to the user's home directory and resolves the path. */
export function expandTildePath(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (trimmed === '~') return path.resolve(homedir())
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.resolve(homedir(), trimmed.slice(2))
  }
  return path.resolve(trimmed)
}

function canonicalizePath(target: string): string {
  const resolved = path.resolve(target)
  try {
    return realpathSync(resolved)
  } catch {
    return resolved
  }
}

export function pathsEqual(left: string, right: string): boolean {
  const a = canonicalizePath(left)
  const b = canonicalizePath(right)
  if (process.platform === 'win32') {
    return a.toLowerCase() === b.toLowerCase()
  }
  return a === b
}

export { cwdMatches as sessionCwdMatches } from './session-store'

/**
 * Computes Pi's own default session directory for `(cwd, agentDir)` directly through
 * Pi's `SessionManager` without creating any directories or files on disk.
 */
export function getPiDefaultSessionDir(cwd: string, agentDir?: string): string {
  const resolvedAgentDir = resolvePiAgentDir(agentDir)
  const prev = process.env.PI_CODING_AGENT_DIR
  process.env.PI_CODING_AGENT_DIR = resolvedAgentDir
  try {
    return SessionManager.create(cwd).getSessionDir()
  } finally {
    if (prev === undefined) {
      delete process.env.PI_CODING_AGENT_DIR
    } else {
      process.env.PI_CODING_AGENT_DIR = prev
    }
  }
}

/**
 * Resolves the session directory for `projectPath`:
 *   `PI_CODING_AGENT_SESSION_DIR` → `settingsManager.getSessionDir()` → Pi default session dir.
 */
export function resolveProjectSessionsDir(
  projectPath: string,
  options?: ResolveProjectSessionsDirOptions
): ResolvedSessionDir {
  const resolvedAgentDir = resolvePiAgentDir(options?.agentDir)
  const defaultDir = getPiDefaultSessionDir(projectPath, resolvedAgentDir)
  const env = options?.env ?? process.env

  const rawEnvDir = env[PI_SESSION_DIR_ENV]?.trim()
  if (rawEnvDir) {
    const dir = expandTildePath(rawEnvDir)
    return {
      dir,
      defaultDir,
      isCustom: !pathsEqual(dir, defaultDir),
      source: 'env'
    }
  }

  const rawSettingsDir = options?.settingsManager?.getSessionDir()?.trim()
  if (rawSettingsDir) {
    const dir = expandTildePath(rawSettingsDir)
    return {
      dir,
      defaultDir,
      isCustom: !pathsEqual(dir, defaultDir),
      source: 'settings'
    }
  }

  return {
    dir: defaultDir,
    defaultDir,
    isCustom: false,
    source: 'default'
  }
}

export function ensureSessionsDir(sessionsDir: string): string {
  mkdirSync(sessionsDir, { recursive: true })
  return sessionsDir
}
