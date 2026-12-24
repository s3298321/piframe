/**
 * JSON persistence for selected existing Python interpreters per vault and per notebook.
 * Stored in piframe-only trust-gated vault settings at
 * `<vault>/.piframe/extension-settings/piframe-notebook.json` (via `ctx.settings` in production).
 *
 * Portability: interpreters located inside the vault (e.g. `.venv/bin/python`) are persisted
 * as vault-relative POSIX paths and resolved against `vaultPath` when loaded. Interpreters
 * outside the vault remain absolute paths (machine-specific).
 */

import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ExtensionBackendSettingsApi } from '../shared/types'

export const NOTEBOOK_ENV_CONFIG_RELPATH = path.join(
  '.piframe',
  'extension-settings',
  'piframe-notebook.json'
)

export type NotebookSettingsPort = Pick<
  ExtensionBackendSettingsApi,
  'getAll' | 'set' | 'delete'
>

export interface CustomPythonEntry {
  pythonPath: string
  label?: string
}

export interface PersistedNotebookEnvConfig {
  version: 1
  defaultPythonPath: string | null
  notebooks: Record<string, string>
  customEnvs: CustomPythonEntry[]
}

function emptyConfig(): PersistedNotebookEnvConfig {
  return {
    version: 1,
    defaultPythonPath: null,
    notebooks: {},
    customEnvs: []
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function safeRealpath(target: string): string {
  const resolved = path.resolve(target)
  try {
    return realpathSync(resolved)
  } catch {
    return resolved
  }
}

/** Converts an interpreter path inside `vaultPath` to a portable vault-relative POSIX path. */
function serializePythonPath(vaultPath: string, pythonPath: string): string {
  const trimmed = pythonPath.trim()
  if (!trimmed) return ''
  if (!path.isAbsolute(trimmed)) {
    return trimmed.replaceAll('\\', '/')
  }

  const realVault = safeRealpath(vaultPath)
  const resolvedTarget = path.resolve(trimmed)
  const relFromResolved = path.relative(path.resolve(vaultPath), resolvedTarget)
  if (relFromResolved && !relFromResolved.startsWith('..') && !path.isAbsolute(relFromResolved)) {
    return relFromResolved.split(path.sep).join('/')
  }
  const relFromReal = path.relative(realVault, resolvedTarget)
  if (relFromReal && !relFromReal.startsWith('..') && !path.isAbsolute(relFromReal)) {
    return relFromReal.split(path.sep).join('/')
  }
  return trimmed
}

/** Resolves a persisted vault-relative POSIX interpreter path back to an absolute path in `vaultPath`. */
function deserializePythonPath(vaultPath: string, storedPath: string): string {
  const trimmed = storedPath.trim()
  if (!trimmed) return ''
  if (path.isAbsolute(trimmed)) return trimmed
  return path.resolve(vaultPath, trimmed)
}

export function getNotebookEnvConfigPath(vaultPath: string): string {
  return path.join(vaultPath, NOTEBOOK_ENV_CONFIG_RELPATH)
}

export class NotebookEnvStore {
  private readonly vaultPath: string
  private readonly configPath: string
  private readonly settings?: NotebookSettingsPort

  constructor(vaultPath: string, settings?: NotebookSettingsPort) {
    this.vaultPath = path.resolve(vaultPath)
    this.configPath = getNotebookEnvConfigPath(this.vaultPath)
    this.settings = settings
  }

  getPath(): string {
    return this.configPath
  }

  load(): PersistedNotebookEnvConfig {
    let raw: unknown
    if (this.settings) {
      raw = this.settings.getAll('project')
    } else {
      if (!existsSync(this.configPath)) {
        return emptyConfig()
      }
      try {
        raw = JSON.parse(readFileSync(this.configPath, 'utf-8')) as unknown
      } catch {
        return emptyConfig()
      }
    }
    if (!isRecord(raw)) return emptyConfig()

    const defaultPythonPath =
      typeof raw.defaultPythonPath === 'string' && raw.defaultPythonPath.trim().length > 0
        ? deserializePythonPath(this.vaultPath, raw.defaultPythonPath)
        : null

    const notebooks: Record<string, string> = {}
    if (isRecord(raw.notebooks)) {
      for (const [key, val] of Object.entries(raw.notebooks)) {
        if (typeof val === 'string' && val.trim().length > 0) {
          notebooks[key] = deserializePythonPath(this.vaultPath, val)
        }
      }
    }

    const customEnvs: CustomPythonEntry[] = []
    const seenCustom = new Set<string>()
    if (Array.isArray(raw.customEnvs)) {
      for (const item of raw.customEnvs) {
        if (!isRecord(item)) continue
        const rawPythonPath = typeof item.pythonPath === 'string' ? item.pythonPath.trim() : ''
        if (!rawPythonPath) continue
        const pythonPath = deserializePythonPath(this.vaultPath, rawPythonPath)
        if (!pythonPath || seenCustom.has(pythonPath)) continue
        seenCustom.add(pythonPath)
        const label =
          typeof item.label === 'string' && item.label.trim().length > 0
            ? item.label.trim()
            : undefined
        customEnvs.push(label ? { pythonPath, label } : { pythonPath })
      }
    }

    return {
      version: 1,
      defaultPythonPath,
      notebooks,
      customEnvs
    }
  }

  save(config: PersistedNotebookEnvConfig): void {
    const serialized: PersistedNotebookEnvConfig = {
      version: 1,
      defaultPythonPath: config.defaultPythonPath
        ? serializePythonPath(this.vaultPath, config.defaultPythonPath)
        : null,
      notebooks: Object.fromEntries(
        Object.entries(config.notebooks)
          .filter(([, val]) => typeof val === 'string' && val.trim().length > 0)
          .map(([key, val]) => [key, serializePythonPath(this.vaultPath, val)])
      ),
      customEnvs: config.customEnvs.map((entry) => ({
        ...(entry.label ? { label: entry.label } : {}),
        pythonPath: serializePythonPath(this.vaultPath, entry.pythonPath)
      }))
    }

    if (this.settings) {
      this.settings.set('version', serialized.version, 'project')
      this.settings.set('defaultPythonPath', serialized.defaultPythonPath, 'project')
      this.settings.set('notebooks', serialized.notebooks, 'project')
      this.settings.set('customEnvs', serialized.customEnvs, 'project')
      return
    }

    const dir = path.dirname(this.configPath)
    mkdirSync(dir, { recursive: true })
    const tmpPath = `${this.configPath}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmpPath, `${JSON.stringify(serialized, null, 2)}\n`, 'utf-8')
    renameSync(tmpPath, this.configPath)
  }

  getVaultDefault(): string | null {
    return this.load().defaultPythonPath
  }

  setVaultDefault(pythonPath: string | null): void {
    const cfg = this.load()
    cfg.defaultPythonPath =
      pythonPath && pythonPath.trim()
        ? deserializePythonPath(this.vaultPath, pythonPath)
        : null
    this.save(cfg)
  }

  getNotebookPython(relPath: string): { pythonPath: string | null; source: 'notebook' | 'vault' | 'none' } {
    const cfg = this.load()
    const explicit = cfg.notebooks[relPath]
    if (explicit) {
      return { pythonPath: explicit, source: 'notebook' }
    }
    if (cfg.defaultPythonPath) {
      return { pythonPath: cfg.defaultPythonPath, source: 'vault' }
    }
    return { pythonPath: null, source: 'none' }
  }

  setNotebookPython(relPath: string, pythonPath: string | null, setAsVaultDefault = false): void {
    const cfg = this.load()
    if (pythonPath === null || pythonPath.trim().length === 0) {
      delete cfg.notebooks[relPath]
      if (setAsVaultDefault) {
        cfg.defaultPythonPath = null
      }
    } else {
      const resolved = deserializePythonPath(this.vaultPath, pythonPath)
      cfg.notebooks[relPath] = resolved
      if (setAsVaultDefault || cfg.defaultPythonPath === null) {
        cfg.defaultPythonPath = resolved
      }
    }
    this.save(cfg)
  }

  listCustomEnvs(): CustomPythonEntry[] {
    return this.load().customEnvs
  }

  upsertCustomEnv(pythonPath: string, label?: string): CustomPythonEntry {
    const cfg = this.load()
    const resolved = deserializePythonPath(this.vaultPath, pythonPath)
    const cleanLabel = label?.trim() || undefined
    const existing = cfg.customEnvs.find((entry) => entry.pythonPath === resolved)
    const entry: CustomPythonEntry = cleanLabel
      ? { pythonPath: resolved, label: cleanLabel }
      : { pythonPath: resolved }

    if (existing) {
      existing.label = entry.label
    } else {
      cfg.customEnvs.unshift(entry)
    }
    this.save(cfg)
    return entry
  }

  removeCustomEnv(pythonPath: string): boolean {
    const cfg = this.load()
    const resolved = deserializePythonPath(this.vaultPath, pythonPath)
    const before = cfg.customEnvs.length
    cfg.customEnvs = cfg.customEnvs.filter((entry) => entry.pythonPath !== resolved)
    if (cfg.defaultPythonPath === resolved) {
      cfg.defaultPythonPath = null
    }
    for (const [nbPath, bound] of Object.entries(cfg.notebooks)) {
      if (bound === resolved) {
        delete cfg.notebooks[nbPath]
      }
    }
    if (cfg.customEnvs.length !== before) {
      this.save(cfg)
      return true
    }
    return false
  }
}
