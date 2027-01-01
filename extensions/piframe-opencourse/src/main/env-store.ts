/**
 * File-backed persistence for selected existing Python 3 environments in piframe-only
 * trust-gated project settings at `<project>/.piframe/extension-settings/piframe-opencourse.json`
 * (backed by `ctx.settings` in production).
 */
import { realpathSync } from 'node:fs'
import path from 'node:path'
import type { ExtensionBackendSettingsApi } from '../shared/types'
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

export type OpenCourseSettingsPort = Pick<
  ExtensionBackendSettingsApi,
  'getAll' | 'set' | 'delete'
>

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

function safeRealpath(target: string): string {
  const resolved = path.resolve(target)
  try {
    return realpathSync(resolved)
  } catch {
    return resolved
  }
}

function serializePythonPath(projectPath: string, pythonPath: string): string {
  const trimmed = pythonPath.trim()
  if (!trimmed) return ''
  if (!path.isAbsolute(trimmed)) {
    return trimmed.replaceAll('\\', '/')
  }
  const realProject = safeRealpath(projectPath)
  const resolvedTarget = path.resolve(trimmed)
  const relFromResolved = path.relative(path.resolve(projectPath), resolvedTarget)
  if (relFromResolved && !relFromResolved.startsWith('..') && !path.isAbsolute(relFromResolved)) {
    return relFromResolved.split(path.sep).join('/')
  }
  const relFromReal = path.relative(realProject, resolvedTarget)
  if (relFromReal && !relFromReal.startsWith('..') && !path.isAbsolute(relFromReal)) {
    return relFromReal.split(path.sep).join('/')
  }
  return trimmed
}

function deserializePythonPath(projectPath: string, storedPath: string): string {
  const trimmed = storedPath.trim()
  if (!trimmed) return ''
  if (path.isAbsolute(trimmed)) return trimmed
  return path.resolve(projectPath, trimmed)
}

export class OpenCourseEnvStore {
  private readonly projectPath: string
  private readonly configPath: string
  private readonly settings?: OpenCourseSettingsPort

  constructor(projectPath: string, settings?: OpenCourseSettingsPort) {
    this.projectPath = path.resolve(projectPath)
    this.configPath = envConfigPath(this.projectPath)
    this.settings = settings
  }

  load(): PersistedEnvConfig {
    const raw = this.settings
      ? this.settings.getAll('project')
      : readJsonFile<unknown>(this.configPath)
    if (!isRecord(raw)) return emptyConfig()

    const defaultPythonPath =
      typeof raw.defaultPythonPath === 'string' && raw.defaultPythonPath.trim()
        ? deserializePythonPath(this.projectPath, raw.defaultPythonPath)
        : null

    const courses: Record<string, string> = {}
    if (isRecord(raw.courses)) {
      for (const [key, val] of Object.entries(raw.courses)) {
        if (typeof val === 'string' && val.trim()) {
          courses[key] = deserializePythonPath(this.projectPath, val)
        }
      }
    }

    const customEnvs: CustomPythonEntry[] = []
    const seen = new Set<string>()
    if (Array.isArray(raw.customEnvs)) {
      for (const item of raw.customEnvs) {
        if (!isRecord(item)) continue
        const rawPath = typeof item.pythonPath === 'string' ? item.pythonPath.trim() : ''
        if (!rawPath) continue
        const pythonPath = deserializePythonPath(this.projectPath, rawPath)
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
    const serialized: PersistedEnvConfig = {
      version: 1,
      defaultPythonPath: config.defaultPythonPath
        ? serializePythonPath(this.projectPath, config.defaultPythonPath)
        : null,
      courses: Object.fromEntries(
        Object.entries(config.courses)
          .filter(([, val]) => typeof val === 'string' && val.trim().length > 0)
          .map(([key, val]) => [key, serializePythonPath(this.projectPath, val)])
      ),
      customEnvs: config.customEnvs.map((entry) => ({
        ...(entry.label ? { label: entry.label } : {}),
        pythonPath: serializePythonPath(this.projectPath, entry.pythonPath)
      }))
    }

    if (this.settings) {
      this.settings.set('version', serialized.version, 'project')
      this.settings.set('defaultPythonPath', serialized.defaultPythonPath, 'project')
      this.settings.set('courses', serialized.courses, 'project')
      this.settings.set('customEnvs', serialized.customEnvs, 'project')
      return
    }
    atomicWriteJson(this.configPath, serialized)
  }

  getProjectDefault(): string | null {
    return this.load().defaultPythonPath
  }

  setProjectDefault(pythonPath: string | null): void {
    const cfg = this.load()
    cfg.defaultPythonPath =
      pythonPath && pythonPath.trim()
        ? deserializePythonPath(this.projectPath, pythonPath)
        : null
    this.save(cfg)
  }

  getCoursePython(courseId?: string | null): {
    pythonPath: string | null
    source: 'course' | 'project' | 'none'
  } {
    const cfg = this.load()
    if (courseId) {
      const explicit = cfg.courses[courseId]
      if (explicit) return { pythonPath: explicit, source: 'course' }
    }
    if (cfg.defaultPythonPath) {
      return { pythonPath: cfg.defaultPythonPath, source: 'project' }
    }
    return { pythonPath: null, source: 'none' }
  }

  setCoursePython(
    courseId: string | null,
    pythonPath: string | null,
    setAsProjectDefault = false
  ): void {
    const cfg = this.load()
    const trimmed = pythonPath?.trim() ?? ''
    if (!courseId) {
      cfg.defaultPythonPath = trimmed ? deserializePythonPath(this.projectPath, trimmed) : null
    } else if (!trimmed) {
      delete cfg.courses[courseId]
      if (setAsProjectDefault) cfg.defaultPythonPath = null
    } else {
      const resolved = deserializePythonPath(this.projectPath, trimmed)
      cfg.courses[courseId] = resolved
      if (setAsProjectDefault || cfg.defaultPythonPath === null) {
        cfg.defaultPythonPath = resolved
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
    const resolved = deserializePythonPath(this.projectPath, pythonPath)
    const cleanLabel = label?.trim() || undefined
    const existing = cfg.customEnvs.find((e) => e.pythonPath === resolved)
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
    const resolved = deserializePythonPath(this.projectPath, pythonPath)
    const before = cfg.customEnvs.length
    cfg.customEnvs = cfg.customEnvs.filter((e) => e.pythonPath !== resolved)
    if (cfg.defaultPythonPath === resolved) cfg.defaultPythonPath = null
    for (const [cid, bound] of Object.entries(cfg.courses)) {
      if (bound === resolved) delete cfg.courses[cid]
    }
    if (cfg.customEnvs.length !== before) {
      this.save(cfg)
      return true
    }
    return false
  }
}
