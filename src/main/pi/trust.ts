/**
 * Vault Project Trust detection for headless `pi --mode rpc`.
 *
 * Headless `pi --mode rpc` cannot display an interactive project-trust prompt.
 * We detect `pi`'s trust-gated project resources (`.pi/*` and `.agents/skills`),
 * resolve any existing decision from `AppConfigStore` (Electron `userData` — never
 * from inside the vault) or read-only `~/.pi/agent/trust.json`, and supply
 * `--approve` or `--no-approve` accordingly.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { PiVaultTrustStatus } from '../../shared/types'
import type { AppConfigStore } from '../app-config'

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

function canonicalizePath(target: string): string {
  const resolved = path.resolve(target)
  try {
    return realpathSync(resolved)
  } catch {
    return resolved
  }
}

/** Returns vault-relative paths of any trust-gated `.pi/` or `.agents/skills` resources present. */
export function detectTrustGatedResources(vaultPath: string): string[] {
  const detected: string[] = []
  for (const rel of TRUST_GATED_REL_PATHS) {
    const abs = path.join(vaultPath, rel)
    if (existsSync(abs)) {
      detected.push(rel)
    }
  }
  return detected
}

/**
 * Best-effort read-only lookup of pi CLI's `~/.pi/agent/trust.json` (or `PI_CODING_AGENT_DIR/trust.json`).
 * Returns `'approved'`, `'denied'`, or `null` if no matching entry exists.
 */
export function readPiCliTrustDecision(
  vaultPath: string,
  options?: { agentDir?: string }
): 'approved' | 'denied' | null {
  const agentDir =
    options?.agentDir ??
    process.env.PI_CODING_AGENT_DIR?.trim() ??
    path.join(homedir(), '.pi', 'agent')
  const trustFile = path.join(agentDir, 'trust.json')
  if (!existsSync(trustFile)) {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(trustFile, 'utf8'))
  } catch {
    return null
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null
  }

  const target = canonicalizePath(vaultPath)
  const record = parsed as Record<string, unknown>

  // Support both flat map `{ "/path": "trusted" | true | "approved" | "untrusted" | false }`
  // and `{ projects: { ... } }` shapes.
  const entriesObj =
    record.projects && typeof record.projects === 'object' && !Array.isArray(record.projects)
      ? (record.projects as Record<string, unknown>)
      : record

  let bestMatchLen = -1
  let bestDecision: 'approved' | 'denied' | null = null

  for (const [rawKey, rawValue] of Object.entries(entriesObj)) {
    if (!rawKey || rawKey === 'version') continue
    const keyCanonical = canonicalizePath(rawKey)
    const isMatch =
      target === keyCanonical ||
      target.startsWith(keyCanonical.endsWith(path.sep) ? keyCanonical : keyCanonical + path.sep)
    if (!isMatch || keyCanonical.length <= bestMatchLen) continue

    const decision = interpretTrustValue(rawValue)
    if (decision !== null) {
      bestMatchLen = keyCanonical.length
      bestDecision = decision
    }
  }

  return bestDecision
}

function interpretTrustValue(raw: unknown): 'approved' | 'denied' | null {
  if (raw === true) return 'approved'
  if (raw === false) return 'denied'
  if (typeof raw === 'string') {
    const lower = raw.toLowerCase()
    if (lower === 'trusted' || lower === 'approved' || lower === 'allow' || lower === 'always') {
      return 'approved'
    }
    if (lower === 'untrusted' || lower === 'denied' || lower === 'deny' || lower === 'never') {
      return 'denied'
    }
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>
    if ('trusted' in obj) return interpretTrustValue(obj.trusted)
    if ('decision' in obj) return interpretTrustValue(obj.decision)
    if ('status' in obj) return interpretTrustValue(obj.status)
  }
  return null
}

/** Evaluates trust status for `vaultPath`. */
export function evaluateVaultTrust(
  vaultPath: string | null,
  appConfig: Pick<AppConfigStore, 'getVaultTrust'>,
  options?: { piAgentDir?: string }
): PiVaultTrustStatus {
  if (!vaultPath) {
    return { state: 'not_needed', detectedPaths: [] }
  }

  const detectedPaths = detectTrustGatedResources(vaultPath)
  if (detectedPaths.length === 0) {
    return { state: 'not_needed', detectedPaths: [] }
  }

  const stored = appConfig.getVaultTrust(vaultPath)
  if (stored === 'approved' || stored === 'denied') {
    return { state: stored, detectedPaths, source: 'piframe' }
  }

  const piCli = readPiCliTrustDecision(vaultPath, { agentDir: options?.piAgentDir })
  if (piCli === 'approved' || piCli === 'denied') {
    return { state: piCli, detectedPaths, source: 'pi-cli' }
  }

  return { state: 'pending', detectedPaths }
}

/** Returns CLI flags for `pi --mode rpc` corresponding to the evaluated vault trust status. */
export function trustFlagsForStatus(trust: PiVaultTrustStatus): string[] {
  if (trust.state === 'approved') return ['--approve']
  if (trust.state === 'denied' || trust.state === 'pending') return ['--no-approve']
  return []
}
