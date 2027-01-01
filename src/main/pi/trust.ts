/**
 * Project Trust management backed directly by upstream `ProjectTrustStore`
 * (`<agentDir>/trust.json`) and `hasTrustRequiringProjectResources`.
 *
 * Trust decisions saved in piframe are stored in standard `~/.pi/agent/trust.json`
 * so piframe and the `pi` CLI stay 100% in sync.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import {
  hasTrustRequiringProjectResources,
  ProjectTrustStore
} from '@earendil-works/pi-coding-agent'
import { PROVIDER_SETTING_KEYS, type PiProjectTrustStatus } from '../../shared/types'
import { ensurePiAgentPaths } from './agent-dir'

/** Relative paths inside a project that require pi project trust. */
const TRUST_GATED_REL_PATHS = [
  '.pi/settings.json',
  '.pi/mcp.json',
  '.pi/extensions',
  '.pi/skills',
  '.pi/prompts',
  '.pi/themes',
  '.pi/SYSTEM.md',
  '.pi/APPEND_SYSTEM.md',
  '.agents/skills'
] as const

/** Relative extension-settings directories that require trust when they contain any `.json` file. */
const TRUST_GATED_JSON_DIRS = [
  '.pi/piframe-extension-settings',
  '.piframe/extension-settings'
] as const

function hasJsonFilesInDir(dirPath: string): boolean {
  if (!existsSync(dirPath)) return false
  try {
    return readdirSync(dirPath, { withFileTypes: true }).some(
      (entry) => entry.isFile() && entry.name.endsWith('.json')
    )
  } catch {
    return false
  }
}

function hasTrustRequiringPiframeSettings(projectPath: string): boolean {
  const settingsPath = path.join(projectPath, '.piframe', 'settings.json')
  if (!existsSync(settingsPath)) return false
  try {
    const parsed: unknown = JSON.parse(readFileSync(settingsPath, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
    const record = parsed as Record<string, unknown>
    return PROVIDER_SETTING_KEYS.some(
      (key) => Object.prototype.hasOwnProperty.call(record, key) && record[key] !== undefined
    )
  } catch {
    return false
  }
}

/**
 * Returns project-relative paths of any trust-gated `.pi/`, `.agents/skills`, or `.piframe/`
 * resources present.
 */
export function detectTrustGatedResources(projectPath: string): string[] {
  const detected: string[] = []
  for (const rel of TRUST_GATED_REL_PATHS) {
    if (existsSync(path.join(projectPath, rel))) {
      detected.push(rel)
    }
  }
  for (const rel of TRUST_GATED_JSON_DIRS) {
    if (hasJsonFilesInDir(path.join(projectPath, rel))) {
      detected.push(rel)
    }
  }
  if (hasTrustRequiringPiframeSettings(projectPath)) {
    detected.push('.piframe/settings.json')
  }
  return detected
}

/** Evaluates trust status for `projectPath` using Pi's standard `ProjectTrustStore`. */
export function evaluateProjectTrust(
  projectPath: string | null,
  options?: { piAgentDir?: string }
): PiProjectTrustStatus {
  if (!projectPath) {
    return { state: 'not_needed', detectedPaths: [] }
  }

  const detectedPaths = detectTrustGatedResources(projectPath)
  const needsTrust = detectedPaths.length > 0 || hasTrustRequiringProjectResources(projectPath)

  const { agentDir } = ensurePiAgentPaths(options?.piAgentDir)
  const store = new ProjectTrustStore(agentDir)
  const decision = store.get(projectPath)

  if (decision === true) {
    return { state: 'approved', detectedPaths, source: 'pi-trust-store' }
  }
  if (decision === false) {
    return { state: 'denied', detectedPaths, source: 'pi-trust-store' }
  }
  if (!needsTrust) {
    return { state: 'not_needed', detectedPaths: [] }
  }
  return { state: 'pending', detectedPaths }
}

/** Persists a project trust decision directly in Pi's standard `<agentDir>/trust.json`. */
export function setProjectTrustDecision(
  projectPath: string,
  decision: 'approved' | 'denied' | null,
  options?: { piAgentDir?: string }
): PiProjectTrustStatus {
  const { agentDir } = ensurePiAgentPaths(options?.piAgentDir)
  const store = new ProjectTrustStore(agentDir)
  const value = decision === 'approved' ? true : decision === 'denied' ? false : null
  store.set(projectPath, value)
  return evaluateProjectTrust(projectPath, options)
}
