/**
 * JSON persistence for selected existing Python interpreters per vault and per notebook.
 * Stored atomically at `<vault>/.piframe/notebook-env.json`.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const NOTEBOOK_ENV_CONFIG_RELPATH = path.join('.piframe', 'notebook-env.json')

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

export class NotebookEnvStore {
  private readonly configPath: string

  constructor(vaultPath: string) {
    this.configPath = path.join(vaultPath, NOTEBOOK_ENV_CONFIG_RELPATH)
  }

  getPath(): string {
    return this.configPath
  }

  load(): PersistedNotebookEnvConfig {
    if (!existsSync(this.configPath)) {
      return emptyConfig()
    }
    try {
      const raw = JSON.parse(readFileSync(this.configPath, 'utf-8')) as unknown
      if (!isRecord(raw)) return emptyConfig()

      const defaultPythonPath =
        typeof raw.defaultPythonPath === 'string' && raw.defaultPythonPath.trim().length > 0
          ? raw.defaultPythonPath.trim()
          : null

      const notebooks: Record<string, string> = {}
      if (isRecord(raw.notebooks)) {
        for (const [key, val] of Object.entries(raw.notebooks)) {
          if (typeof val === 'string' && val.trim().length > 0) {
            notebooks[key] = val.trim()
          }
        }
      }

      const customEnvs: CustomPythonEntry[] = []
      const seenCustom = new Set<string>()
      if (Array.isArray(raw.customEnvs)) {
        for (const item of raw.customEnvs) {
          if (!isRecord(item)) continue
          const pythonPath =
            typeof item.pythonPath === 'string' ? item.pythonPath.trim() : ''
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
    } catch {
      return emptyConfig()
    }
  }

  save(config: PersistedNotebookEnvConfig): void {
    const dir = path.dirname(this.configPath)
    mkdirSync(dir, { recursive: true })
    const tmpPath = `${this.configPath}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmpPath, `${JSON.stringify(config, null, 2)}\n`, 'utf-8')
    renameSync(tmpPath, this.configPath)
  }

  getVaultDefault(): string | null {
    return this.load().defaultPythonPath
  }

  setVaultDefault(pythonPath: string | null): void {
    const cfg = this.load()
    cfg.defaultPythonPath = pythonPath && pythonPath.trim() ? pythonPath.trim() : null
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
      const trimmed = pythonPath.trim()
      cfg.notebooks[relPath] = trimmed
      if (setAsVaultDefault || cfg.defaultPythonPath === null) {
        cfg.defaultPythonPath = trimmed
      }
    }
    this.save(cfg)
  }

  listCustomEnvs(): CustomPythonEntry[] {
    return this.load().customEnvs
  }

  upsertCustomEnv(pythonPath: string, label?: string): CustomPythonEntry {
    const cfg = this.load()
    const trimmed = pythonPath.trim()
    const cleanLabel = label?.trim() || undefined
    const existing = cfg.customEnvs.find((entry) => entry.pythonPath === trimmed)
    const entry: CustomPythonEntry = cleanLabel
      ? { pythonPath: trimmed, label: cleanLabel }
      : { pythonPath: trimmed }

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
    const trimmed = pythonPath.trim()
    const before = cfg.customEnvs.length
    cfg.customEnvs = cfg.customEnvs.filter((entry) => entry.pythonPath !== trimmed)
    if (cfg.defaultPythonPath === trimmed) {
      cfg.defaultPythonPath = null
    }
    for (const [nbPath, bound] of Object.entries(cfg.notebooks)) {
      if (bound === trimmed) {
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
