/**
 * App-level configuration store persisted in Electron `userData` (`piframe-config.json`).
 *
 * Security: Vault project trust decisions for `<vault>/.pi/` MUST live here (outside vaults)
 * so an untrusted downloaded/cloned folder can never pre-authorize itself via `.piframe/piframe.db`.
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export type StoredVaultTrustDecision = 'approved' | 'denied'

export interface PiframeAppConfig {
  version: 1
  /** Explicit user override for the `pi` executable path, or null for auto-detection. */
  piBinaryPath: string | null
  /** Per-vault trust decisions for `<vault>/.pi/` resources, keyed by canonical vault realpath. */
  trustedVaults: Record<string, StoredVaultTrustDecision>
}

const CONFIG_FILENAME = 'piframe-config.json'

function defaultConfig(): PiframeAppConfig {
  return {
    version: 1,
    piBinaryPath: null,
    trustedVaults: {}
  }
}

function canonicalizeVaultKey(vaultPath: string): string {
  const resolved = path.resolve(vaultPath)
  try {
    return realpathSync(resolved)
  } catch {
    return resolved
  }
}

function sanitizeConfig(raw: unknown): PiframeAppConfig {
  const base = defaultConfig()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base
  }
  const obj = raw as Record<string, unknown>
  if (typeof obj.piBinaryPath === 'string' && obj.piBinaryPath.trim().length > 0) {
    base.piBinaryPath = obj.piBinaryPath.trim()
  }
  if (obj.trustedVaults && typeof obj.trustedVaults === 'object' && !Array.isArray(obj.trustedVaults)) {
    for (const [key, value] of Object.entries(obj.trustedVaults as Record<string, unknown>)) {
      if (typeof key === 'string' && key.trim().length > 0 && (value === 'approved' || value === 'denied')) {
        base.trustedVaults[key] = value
      }
    }
  }
  return base
}

export class AppConfigStore {
  readonly filePath: string | null
  private cache: PiframeAppConfig

  constructor(userDataDir?: string | null) {
    this.filePath =
      typeof userDataDir === 'string' && userDataDir.trim().length > 0
        ? path.join(userDataDir, CONFIG_FILENAME)
        : null
    this.cache = this.load()
  }

  getPiBinaryPath(): string | null {
    return this.cache.piBinaryPath
  }

  setPiBinaryPath(binaryPath: string | null): string | null {
    const normalized = typeof binaryPath === 'string' && binaryPath.trim().length > 0
      ? binaryPath.trim()
      : null
    this.cache = {
      ...this.cache,
      piBinaryPath: normalized
    }
    this.persist()
    return normalized
  }

  getVaultTrust(vaultPath: string): StoredVaultTrustDecision | null {
    const key = canonicalizeVaultKey(vaultPath)
    return this.cache.trustedVaults[key] ?? null
  }

  setVaultTrust(vaultPath: string, decision: StoredVaultTrustDecision | null): StoredVaultTrustDecision | null {
    const key = canonicalizeVaultKey(vaultPath)
    const nextMap = { ...this.cache.trustedVaults }
    if (decision === null) {
      delete nextMap[key]
    } else {
      nextMap[key] = decision
    }
    this.cache = {
      ...this.cache,
      trustedVaults: nextMap
    }
    this.persist()
    return decision
  }

  snapshot(): PiframeAppConfig {
    return {
      version: 1,
      piBinaryPath: this.cache.piBinaryPath,
      trustedVaults: { ...this.cache.trustedVaults }
    }
  }

  private load(): PiframeAppConfig {
    if (!this.filePath || !existsSync(this.filePath)) {
      return defaultConfig()
    }
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as unknown
      return sanitizeConfig(raw)
    } catch {
      return defaultConfig()
    }
  }

  private persist(): void {
    if (!this.filePath) {
      return
    }
    try {
      mkdirSync(path.dirname(this.filePath), { recursive: true })
      const tmpPath = `${this.filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
      writeFileSync(tmpPath, JSON.stringify(this.cache, null, 2) + '\n', {
        encoding: 'utf8',
        mode: 0o600
      })
      try {
        renameSync(tmpPath, this.filePath)
      } catch (err) {
        try {
          unlinkSync(tmpPath)
        } catch {
          // Ignore cleanup failure.
        }
        throw err
      }
    } catch {
      // Non-fatal: keep in-memory state if disk write fails.
    }
  }
}
