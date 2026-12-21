/**
 * Standard global Pi agent directory resolution (`PI_CODING_AGENT_DIR` or `~/.pi/agent`).
 * Ensures piframe reads and writes the exact same directory structure as a regular `pi` CLI install.
 */

import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export interface PiAgentPaths {
  agentDir: string
  authPath: string
  modelsPath: string
  modelsStorePath: string
  settingsPath: string
  trustPath: string
  extensionsDir: string
}

/**
 * Resolves the active global Pi agent directory, honoring `overrideDir`,
 * `PI_CODING_AGENT_DIR`, or falling back to `~/.pi/agent`.
 */
export function resolvePiAgentDir(overrideDir?: string): string {
  const raw =
    overrideDir?.trim() ||
    process.env.PI_CODING_AGENT_DIR?.trim() ||
    path.join(homedir(), '.pi', 'agent')
  return path.resolve(raw)
}

/** Ensures the global Pi agent directory exists (`0o700`) and returns all standard Pi paths. */
export function ensurePiAgentPaths(overrideDir?: string): PiAgentPaths {
  const agentDir = resolvePiAgentDir(overrideDir)
  mkdirSync(agentDir, { recursive: true, mode: 0o700 })
  return {
    agentDir,
    authPath: path.join(agentDir, 'auth.json'),
    modelsPath: path.join(agentDir, 'models.json'),
    modelsStorePath: path.join(agentDir, 'models-store.json'),
    settingsPath: path.join(agentDir, 'settings.json'),
    trustPath: path.join(agentDir, 'trust.json'),
    extensionsDir: path.join(agentDir, 'extensions')
  }
}
