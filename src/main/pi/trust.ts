/**
 * Vault Project Trust management backed directly by upstream `ProjectTrustStore`
 * (`<agentDir>/trust.json`) and `hasTrustRequiringProjectResources`.
 *
 * Trust decisions saved in piframe are stored in standard `~/.pi/agent/trust.json`
 * so piframe and the `pi` CLI stay 100% in sync.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'
import {
  hasTrustRequiringProjectResources,
  ProjectTrustStore
} from '@earendil-works/pi-coding-agent'
import type { PiVaultTrustStatus } from '../../shared/types'
import { ensurePiAgentPaths } from './agent-dir'

/** Relative paths inside a vault that require pi project trust. */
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

/** Returns vault-relative paths of any trust-gated `.pi/` or `.agents/skills` resources present. */
export function detectTrustGatedResources(vaultPath: string): string[] {
  const detected: string[] = []
  for (const rel of TRUST_GATED_REL_PATHS) {
    if (existsSync(path.join(vaultPath, rel))) {
      detected.push(rel)
    }
  }
  return detected
}

/** Evaluates trust status for `vaultPath` using Pi's standard `ProjectTrustStore`. */
export function evaluateVaultTrust(
  vaultPath: string | null,
  options?: { piAgentDir?: string }
): PiVaultTrustStatus {
  if (!vaultPath) {
    return { state: 'not_needed', detectedPaths: [] }
  }

  const detectedPaths = detectTrustGatedResources(vaultPath)
  const needsTrust = detectedPaths.length > 0 || hasTrustRequiringProjectResources(vaultPath)
  if (!needsTrust) {
    return { state: 'not_needed', detectedPaths: [] }
  }

  const { agentDir } = ensurePiAgentPaths(options?.piAgentDir)
  const store = new ProjectTrustStore(agentDir)
  const decision = store.get(vaultPath)

  if (decision === true) {
    return { state: 'approved', detectedPaths, source: 'pi-trust-store' }
  }
  if (decision === false) {
    return { state: 'denied', detectedPaths, source: 'pi-trust-store' }
  }
  return { state: 'pending', detectedPaths }
}

/** Persists a vault project trust decision directly in Pi's standard `<agentDir>/trust.json`. */
export function setVaultTrustDecision(
  vaultPath: string,
  decision: 'approved' | 'denied' | null,
  options?: { piAgentDir?: string }
): PiVaultTrustStatus {
  const { agentDir } = ensurePiAgentPaths(options?.piAgentDir)
  const store = new ProjectTrustStore(agentDir)
  const value = decision === 'approved' ? true : decision === 'denied' ? false : null
  store.set(vaultPath, value)
  return evaluateVaultTrust(vaultPath, options)
}
