/**
 * File-backed persistence for selected existing Python 3 environments at
 * `<vault>/.pi/extension-data/piframe-opencourse/env.json`.
 */
import { atomicWriteJson, envConfigPath, readJsonFile } from './paths'

export interface CustomPythonEntry {
  pythonPath: string
  label?: string
}

export interface PersistedEnvConfig {
  version: 1
  defaultPythonPath: string | null
  courses: Record<string, string>
  customEnvs: CustomPythonEntry[]
}

function emptyConfig(): PersistedEnvConfig {
  return {
    version: 1,
    defaultPythonPath: null,
    courses: {},
    customEnvs: []
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export class OpenCourseEnvStore {
  private readonly configPath: string

  constructor(vaultPath: string) {
    this.configPath = envConfigPath(vaultPath)
  }

  load(): PersistedEnvConfig {
    const raw = readJsonFile<unknown>(this.configPath)
    if (!isRecord(raw)) return emptyConfig()

    const defaultPythonPath =
      typeof raw.defaultPythonPath === 'string' && raw.defaultPythonPath.trim()
        ? raw.defaultPythonPath.trim()
        : null

    const courses: Record<string, string> = {}
    if (isRecord(raw.courses)) {
      for (const [key, val] of Object.entries(raw.courses)) {
        if (typeof val === 'string' && val.trim()) {
          courses[key] = val.trim()
        }
      }
    }

    const customEnvs: CustomPythonEntry[] = []
    const seen = new Set<string>()
    if (Array.isArray(raw.customEnvs)) {
      for (const item of raw.customEnvs) {
        if (!isRecord(item)) continue
        const pythonPath = typeof item.pythonPath === 'string' ? item.pythonPath.trim() : ''
        if (!pythonPath || seen.has(pythonPath)) continue
        seen.add(pythonPath)
        const label =
          typeof item.label === 'string' && item.label.trim() ? item.label.trim() : undefined
        customEnvs.push(label ? { pythonPath, label } : { pythonPath })
      }
    }

    return { version: 1, defaultPythonPath, courses, customEnvs }
  }

  save(config: PersistedEnvConfig): void {
    atomicWriteJson(this.configPath, config)
  }

  getVaultDefault(): string | null {
    return this.load().defaultPythonPath
  }

  setVaultDefault(pythonPath: string | null): void {
    const cfg = this.load()
    cfg.defaultPythonPath = pythonPath && pythonPath.trim() ? pythonPath.trim() : null
    this.save(cfg)
  }

  getCoursePython(courseId?: string | null): {
    pythonPath: string | null
    source: 'course' | 'vault' | 'none'
  } {
    const cfg = this.load()
    if (courseId) {
      const explicit = cfg.courses[courseId]
      if (explicit) return { pythonPath: explicit, source: 'course' }
    }
    if (cfg.defaultPythonPath) {
      return { pythonPath: cfg.defaultPythonPath, source: 'vault' }
    }
    return { pythonPath: null, source: 'none' }
  }

  setCoursePython(
    courseId: string | null,
    pythonPath: string | null,
    setAsVaultDefault = false
  ): void {
    const cfg = this.load()
    const trimmed = pythonPath && pythonPath.trim() ? pythonPath.trim() : null
    if (!courseId) {
      cfg.defaultPythonPath = trimmed
    } else if (trimmed === null) {
      delete cfg.courses[courseId]
      if (setAsVaultDefault) cfg.defaultPythonPath = null
    } else {
      cfg.courses[courseId] = trimmed
      if (setAsVaultDefault || cfg.defaultPythonPath === null) {
        cfg.defaultPythonPath = trimmed
      }
    }
    this.save(cfg)
  }

  clearCourse(courseId: string): void {
    const cfg = this.load()
    if (courseId in cfg.courses) {
      delete cfg.courses[courseId]
      this.save(cfg)
    }
  }

  listCustomEnvs(): CustomPythonEntry[] {
    return this.load().customEnvs
  }

  upsertCustomEnv(pythonPath: string, label?: string): CustomPythonEntry {
    const cfg = this.load()
    const trimmed = pythonPath.trim()
    const cleanLabel = label?.trim() || undefined
    const existing = cfg.customEnvs.find((e) => e.pythonPath === trimmed)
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
    cfg.customEnvs = cfg.customEnvs.filter((e) => e.pythonPath !== trimmed)
    if (cfg.defaultPythonPath === trimmed) cfg.defaultPythonPath = null
    for (const [cid, bound] of Object.entries(cfg.courses)) {
      if (bound === trimmed) delete cfg.courses[cid]
    }
    if (cfg.customEnvs.length !== before) {
      this.save(cfg)
      return true
    }
    return false
  }
}
