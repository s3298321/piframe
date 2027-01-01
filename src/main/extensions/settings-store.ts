/**
 * Host-managed two-tier storage for piframe + Pi extension settings and secrets.
 *
 * Storage layout (independent, non-merged `'piframe'` vs. `'pi'` channels):
 * - `'piframe'` target (default — piframe-only UI / backend settings & secrets):
 *   - Global regular settings: `<piframeHome>/extension-settings/<extensionId>.json` (`0o644` inside `0o700` dir)
 *   - Project regular settings:  `<project>/.piframe/extension-settings/<extensionId>.json` (only when project is trusted)
 *   - Global secrets:          `<piframeHome>/extension-secrets/<extensionId>.json` (`0o600` inside `0o700` dir; never in project)
 * - `'pi'` target (shared with vanilla `pi` CLI extensions):
 *   - Global regular settings: `<agentDir>/piframe-extension-settings/<extensionId>.json` (`0o644` inside `0o700` dir)
 *   - Project regular settings:  `<project>/.pi/piframe-extension-settings/<extensionId>.json` (only when project is trusted)
 *   - Global secrets:          `<agentDir>/piframe-extension-secrets/<extensionId>.json` (`0o600` inside `0o700` dir; never in project)
 *
 * Secret values follow Pi's `resolveConfigValue` convention:
 * - Literal string (`"sk-..."`)
 * - Environment variable interpolation (`"$MY_API_KEY"` / `"${MY_API_KEY}"`, `$$` / `$!` escapes)
 * - Shell command hook (`"!op read op://..."` / `"!security find-generic-password ..."`, cached in-memory)
 */

import { execSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import type {
  ExtensionSecretStatus,
  ExtensionSettingsReadScope,
  ExtensionSettingsScope,
  ExtensionSettingsTarget,
  PiframeExtensionSettingsChangedEvent
} from '../../shared/types'
import { ensurePiAgentPaths } from '../pi/agent-dir'
import { ensureProjectPiframeDir, resolvePiframeHomeDir } from '../project/piframe-store'

const VALID_EXTENSION_ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/
const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const ENV_VAR_NAME_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_]*/
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export interface ExtensionSettingsStoreOptions {
  agentDir?: string
  piframeHomeDir?: string
  env?: Readonly<Record<string, string | undefined>>
  commandRunner?: (command: string) => string | undefined
  /**
   * Optional host callback invoked before a project-scoped write when `projectTrusted` is false.
   * Returning `true` approves the project (e.g. an explicit write in a clean `not_needed` project).
   */
  ensureProjectTrust?: (projectPath: string) => boolean
}

export interface ExtensionSettingsContextState {
  agentDir?: string
  piframeHomeDir?: string
  projectPath: string | null
  projectTrusted: boolean
}

export function validateSettingsTarget(
  target?: ExtensionSettingsTarget
): ExtensionSettingsTarget {
  if (target === undefined || target === 'piframe') return 'piframe'
  if (target === 'pi') return 'pi'
  throw new Error(`Invalid extension settings target: '${String(target)}'.`)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function validateExtensionId(extensionId: string): string {
  if (typeof extensionId !== 'string') {
    throw new Error('Extension ID must be a string.')
  }
  const trimmed = extensionId.trim()
  if (
    !VALID_EXTENSION_ID_RE.test(trimmed) ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\')
  ) {
    throw new Error(`Invalid extension ID: '${extensionId}'.`)
  }
  return trimmed
}

export function validateSettingKey(key: string): string {
  if (typeof key !== 'string') {
    throw new Error('Setting key must be a string.')
  }
  const trimmed = key.trim()
  if (trimmed.length === 0 || trimmed.length > 128 || trimmed.includes('\0')) {
    throw new Error(`Invalid setting key: '${key}'.`)
  }
  if (FORBIDDEN_KEYS.has(trimmed)) {
    throw new Error(`Forbidden setting key: '${trimmed}'.`)
  }
  return trimmed
}

function sanitizeJsonValue(value: unknown): unknown {
  if (value === undefined) return undefined
  if (typeof value === 'function' || typeof value === 'symbol') {
    throw new Error('Setting values must be JSON-serializable.')
  }
  try {
    return JSON.parse(JSON.stringify(value)) as unknown
  } catch (err) {
    throw new Error(`Setting value is not JSON-serializable: ${(err as Error).message}`)
  }
}

function ensurePrivateDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 })
}

function readJsonRecordFile(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {}
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as unknown
    if (!isPlainRecord(raw)) return {}
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>
    for (const [k, v] of Object.entries(raw)) {
      if (!FORBIDDEN_KEYS.has(k)) {
        out[k] = v
      }
    }
    return { ...out }
  } catch {
    return {}
  }
}

function writeJsonRecordAtomically(
  filePath: string,
  data: Record<string, unknown>,
  mode: number
): void {
  const dir = path.dirname(filePath)
  mkdirSync(dir, { recursive: true, mode: mode === 0o600 ? 0o700 : 0o755 })
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
  )
  const payload = `${JSON.stringify(data, null, 2)}\n`
  try {
    writeFileSync(tmpPath, payload, { encoding: 'utf-8', mode })
    if (process.platform !== 'win32') {
      chmodSync(tmpPath, mode)
    }
    renameSync(tmpPath, filePath)
    if (process.platform !== 'win32') {
      chmodSync(filePath, mode)
    }
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath)
    } catch {
      // Best-effort cleanup.
    }
    throw err
  }
}

type TemplatePart = { type: 'literal'; value: string } | { type: 'env'; name: string }

function parseSecretTemplate(raw: string): TemplatePart[] {
  const parts: TemplatePart[] = []
  const pushLiteral = (val: string): void => {
    if (!val) return
    const last = parts[parts.length - 1]
    if (last && last.type === 'literal') {
      last.value += val
    } else {
      parts.push({ type: 'literal', value: val })
    }
  }

  let idx = 0
  while (idx < raw.length) {
    const dollar = raw.indexOf('$', idx)
    if (dollar < 0) {
      pushLiteral(raw.slice(idx))
      break
    }
    pushLiteral(raw.slice(idx, dollar))
    const next = raw[dollar + 1]
    if (next === '$' || next === '!') {
      pushLiteral(next)
      idx = dollar + 2
      continue
    }
    if (next === '{') {
      const end = raw.indexOf('}', dollar + 2)
      if (end > dollar + 2) {
        const name = raw.slice(dollar + 2, end)
        if (ENV_VAR_NAME_RE.test(name)) {
          parts.push({ type: 'env', name })
          idx = end + 1
          continue
        }
      }
      pushLiteral('$')
      idx = dollar + 1
      continue
    }
    const match = raw.slice(dollar + 1).match(ENV_VAR_NAME_PREFIX_RE)
    if (match) {
      parts.push({ type: 'env', name: match[0] })
      idx = dollar + 1 + match[0].length
      continue
    }
    pushLiteral('$')
    idx = dollar + 1
  }
  return parts
}

function maskSecretLiteral(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 8) {
    return `••••${trimmed.slice(-4)}`
  }
  return '••••'
}

function defaultRunSecretCommand(command: string): string | undefined {
  try {
    const out = execSync(command, {
      encoding: 'utf-8',
      timeout: 10_000,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const trimmed = out.trim()
    return trimmed.length > 0 ? trimmed : undefined
  } catch {
    return undefined
  }
}

export class ExtensionSettingsStore {
  private agentDirOverride: string | undefined
  private piframeHomeDirOverride: string | undefined
  private projectPath: string | null = null
  private projectTrusted = false
  private readonly envOverride: Readonly<Record<string, string | undefined>> | undefined
  private readonly commandRunner: (command: string) => string | undefined
  private ensureProjectTrust: ((projectPath: string) => boolean) | undefined
  private readonly commandCache = new Map<string, string | undefined>()
  private readonly changeListeners = new Set<
    (event: PiframeExtensionSettingsChangedEvent) => void
  >()

  constructor(options: ExtensionSettingsStoreOptions = {}) {
    this.agentDirOverride = options.agentDir
    this.piframeHomeDirOverride = options.piframeHomeDir
    this.envOverride = options.env
    this.commandRunner = options.commandRunner ?? defaultRunSecretCommand
    this.ensureProjectTrust = options.ensureProjectTrust
  }

  setProjectTrustEnsurer(fn: ((projectPath: string) => boolean) | undefined): void {
    this.ensureProjectTrust = fn
  }

  updateContext(state: ExtensionSettingsContextState): void {
    if (state.agentDir !== undefined) {
      this.agentDirOverride = state.agentDir
    }
    if (state.piframeHomeDir !== undefined) {
      this.piframeHomeDirOverride = state.piframeHomeDir
    }
    this.projectPath = state.projectPath
    this.projectTrusted = state.projectTrusted
  }

  clearProjectContext(): void {
    this.projectPath = null
    this.projectTrusted = false
  }

  getProjectContext(): { projectPath: string | null; projectTrusted: boolean } {
    return { projectPath: this.projectPath, projectTrusted: this.projectTrusted }
  }

  onChange(handler: (event: PiframeExtensionSettingsChangedEvent) => void): () => void {
    this.changeListeners.add(handler)
    return () => {
      this.changeListeners.delete(handler)
    }
  }

  getGlobalSettingsPath(
    extensionId: string,
    target: ExtensionSettingsTarget = 'piframe'
  ): string {
    const safeId = validateExtensionId(extensionId)
    const safeTarget = validateSettingsTarget(target)
    if (safeTarget === 'pi') {
      const { agentDir } = ensurePiAgentPaths(this.agentDirOverride)
      return path.join(agentDir, 'piframe-extension-settings', `${safeId}.json`)
    }
    const piframeHome = resolvePiframeHomeDir(this.piframeHomeDirOverride)
    return path.join(piframeHome, 'extension-settings', `${safeId}.json`)
  }

  getProjectSettingsPath(
    extensionId: string,
    target: ExtensionSettingsTarget = 'piframe'
  ): string | null {
    if (!this.projectPath) return null
    const safeId = validateExtensionId(extensionId)
    const safeTarget = validateSettingsTarget(target)
    if (safeTarget === 'pi') {
      return path.join(this.projectPath, '.pi', 'piframe-extension-settings', `${safeId}.json`)
    }
    return path.join(this.projectPath, '.piframe', 'extension-settings', `${safeId}.json`)
  }

  getGlobalSecretsPath(
    extensionId: string,
    target: ExtensionSettingsTarget = 'piframe'
  ): string {
    const safeId = validateExtensionId(extensionId)
    const safeTarget = validateSettingsTarget(target)
    if (safeTarget === 'pi') {
      const { agentDir } = ensurePiAgentPaths(this.agentDirOverride)
      return path.join(agentDir, 'piframe-extension-secrets', `${safeId}.json`)
    }
    const piframeHome = resolvePiframeHomeDir(this.piframeHomeDirOverride)
    return path.join(piframeHome, 'extension-secrets', `${safeId}.json`)
  }

  // --- Regular Settings ---

  getAll(
    extensionId: string,
    scope: ExtensionSettingsReadScope = 'effective',
    target: ExtensionSettingsTarget = 'piframe'
  ): Record<string, unknown> {
    const safeId = validateExtensionId(extensionId)
    const safeTarget = validateSettingsTarget(target)
    if (scope === 'user') {
      return readJsonRecordFile(this.getGlobalSettingsPath(safeId, safeTarget))
    }
    if (scope === 'project') {
      if (!this.projectPath || !this.projectTrusted) return {}
      const projectFile = this.getProjectSettingsPath(safeId, safeTarget)
      return projectFile ? readJsonRecordFile(projectFile) : {}
    }

    const globalValues = readJsonRecordFile(this.getGlobalSettingsPath(safeId, safeTarget))
    if (!this.projectPath || !this.projectTrusted) {
      return globalValues
    }
    const projectFile = this.getProjectSettingsPath(safeId, safeTarget)
    const projectValues = projectFile ? readJsonRecordFile(projectFile) : {}
    return { ...globalValues, ...projectValues }
  }

  get(
    extensionId: string,
    key: string,
    scope: ExtensionSettingsReadScope = 'effective',
    target: ExtensionSettingsTarget = 'piframe'
  ): unknown {
    const safeKey = validateSettingKey(key)
    const all = this.getAll(extensionId, scope, target)
    return Object.prototype.hasOwnProperty.call(all, safeKey) ? all[safeKey] : undefined
  }

  set(
    extensionId: string,
    key: string,
    value: unknown,
    scope: ExtensionSettingsScope = 'user',
    target: ExtensionSettingsTarget = 'piframe'
  ): void {
    const safeId = validateExtensionId(extensionId)
    const safeKey = validateSettingKey(key)
    const safeTarget = validateSettingsTarget(target)
    const filePath = this.resolveWritableSettingsPath(safeId, scope, safeTarget, true)
    const current = readJsonRecordFile(filePath)

    if (value === undefined) {
      delete current[safeKey]
    } else {
      current[safeKey] = sanitizeJsonValue(value)
    }

    if (scope === 'project' && safeTarget === 'piframe' && this.projectPath) {
      ensureProjectPiframeDir(this.projectPath)
    }
    ensurePrivateDir(path.dirname(filePath))
    writeJsonRecordAtomically(filePath, current, 0o644)
    this.emitChange({ extensionId: safeId, target: safeTarget, scope, key: safeKey })
  }

  delete(
    extensionId: string,
    key: string,
    scope: ExtensionSettingsScope = 'user',
    target: ExtensionSettingsTarget = 'piframe'
  ): void {
    const safeId = validateExtensionId(extensionId)
    const safeKey = validateSettingKey(key)
    const safeTarget = validateSettingsTarget(target)
    const candidatePath = this.resolveSettingsPathIfOpen(safeId, scope, safeTarget)
    if (!existsSync(candidatePath)) return
    const filePath = this.resolveWritableSettingsPath(safeId, scope, safeTarget, false)
    const current = readJsonRecordFile(filePath)
    if (!Object.prototype.hasOwnProperty.call(current, safeKey)) return
    delete current[safeKey]
    if (Object.keys(current).length === 0) {
      unlinkSync(filePath)
    } else {
      writeJsonRecordAtomically(filePath, current, 0o644)
    }
    this.emitChange({ extensionId: safeId, target: safeTarget, scope, key: safeKey })
  }

  reset(
    extensionId: string,
    scope: ExtensionSettingsScope = 'user',
    target: ExtensionSettingsTarget = 'piframe'
  ): void {
    const safeId = validateExtensionId(extensionId)
    const safeTarget = validateSettingsTarget(target)
    const candidatePath = this.resolveSettingsPathIfOpen(safeId, scope, safeTarget)
    if (!existsSync(candidatePath)) return
    const filePath = this.resolveWritableSettingsPath(safeId, scope, safeTarget, false)
    if (existsSync(filePath)) {
      unlinkSync(filePath)
    }
    this.emitChange({ extensionId: safeId, target: safeTarget, scope })
  }

  // --- Secret Settings (Global-only, 0o600, Pi resolveConfigValue semantics) ---

  setSecret(
    extensionId: string,
    key: string,
    value: string,
    target: ExtensionSettingsTarget = 'piframe'
  ): ExtensionSecretStatus {
    const safeId = validateExtensionId(extensionId)
    const safeKey = validateSettingKey(key)
    const safeTarget = validateSettingsTarget(target)
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new Error('Secret value must be a non-empty string. Use deleteSecret() to clear it.')
    }
    const trimmed = value.trim()
    const filePath = this.getGlobalSecretsPath(safeId, safeTarget)
    const current = this.readSecretsRecord(safeId, safeTarget)
    current[safeKey] = trimmed
    if (trimmed.startsWith('!')) {
      this.commandCache.delete(trimmed)
    }
    ensurePrivateDir(path.dirname(filePath))
    writeJsonRecordAtomically(filePath, current, 0o600)
    this.emitChange({ extensionId: safeId, target: safeTarget, scope: 'secret', key: safeKey })
    return this.getSecretStatus(safeId, safeKey, undefined, safeTarget)
  }

  deleteSecret(
    extensionId: string,
    key: string,
    target: ExtensionSettingsTarget = 'piframe'
  ): void {
    const safeId = validateExtensionId(extensionId)
    const safeKey = validateSettingKey(key)
    const safeTarget = validateSettingsTarget(target)
    const filePath = this.getGlobalSecretsPath(safeId, safeTarget)
    if (!existsSync(filePath)) return
    const current = this.readSecretsRecord(safeId, safeTarget)
    if (!Object.prototype.hasOwnProperty.call(current, safeKey)) return
    const prev = current[safeKey]
    if (typeof prev === 'string' && prev.startsWith('!')) {
      this.commandCache.delete(prev)
    }
    delete current[safeKey]
    if (Object.keys(current).length === 0) {
      unlinkSync(filePath)
    } else {
      writeJsonRecordAtomically(filePath, current, 0o600)
    }
    this.emitChange({ extensionId: safeId, target: safeTarget, scope: 'secret', key: safeKey })
  }

  getSecretStatus(
    extensionId: string,
    key: string,
    envVar?: string,
    target: ExtensionSettingsTarget = 'piframe'
  ): ExtensionSecretStatus {
    const safeId = validateExtensionId(extensionId)
    const safeKey = validateSettingKey(key)
    const safeTarget = validateSettingsTarget(target)
    const secrets = this.readSecretsRecord(safeId, safeTarget)
    const stored = secrets[safeKey]

    if (typeof stored === 'string' && stored.length > 0) {
      if (stored.startsWith('!')) {
        return {
          key: safeKey,
          configured: stored.slice(1).trim().length > 0,
          source: 'command',
          maskedPreview: '!…'
        }
      }
      const parts = parseSecretTemplate(stored)
      const envRefs = parts.filter((p): p is { type: 'env'; name: string } => p.type === 'env')
      if (envRefs.length > 0) {
        const allPresent = envRefs.every((ref) => Boolean(this.readEnv(ref.name)))
        const singleVar =
          parts.length === 1 && parts[0]?.type === 'env' ? parts[0].name : envRefs[0]?.name
        return {
          key: safeKey,
          configured: allPresent,
          source: 'env',
          ...(singleVar ? { envVar: singleVar } : {})
        }
      }
      const literal = parts
        .filter((p): p is { type: 'literal'; value: string } => p.type === 'literal')
        .map((p) => p.value)
        .join('')
      return {
        key: safeKey,
        configured: literal.length > 0,
        source: 'stored',
        maskedPreview: maskSecretLiteral(literal)
      }
    }

    const cleanEnvVar =
      typeof envVar === 'string' && ENV_VAR_NAME_RE.test(envVar.trim()) ? envVar.trim() : undefined
    if (cleanEnvVar && this.readEnv(cleanEnvVar)) {
      return {
        key: safeKey,
        configured: true,
        source: 'env',
        envVar: cleanEnvVar
      }
    }

    return {
      key: safeKey,
      configured: false,
      source: 'none',
      ...(cleanEnvVar ? { envVar: cleanEnvVar } : {})
    }
  }

  listSecrets(
    extensionId: string,
    target: ExtensionSettingsTarget = 'piframe'
  ): ExtensionSecretStatus[] {
    const safeId = validateExtensionId(extensionId)
    const safeTarget = validateSettingsTarget(target)
    const secrets = this.readSecretsRecord(safeId, safeTarget)
    return Object.keys(secrets)
      .sort((a, b) => a.localeCompare(b))
      .map((k) => this.getSecretStatus(safeId, k, undefined, safeTarget))
  }

  /**
   * Resolves a secret to its plaintext runtime value (backend / Pi extension process only).
   */
  resolveSecret(
    extensionId: string,
    key: string,
    envVar?: string,
    target: ExtensionSettingsTarget = 'piframe'
  ): string | undefined {
    const safeId = validateExtensionId(extensionId)
    const safeKey = validateSettingKey(key)
    const safeTarget = validateSettingsTarget(target)
    const secrets = this.readSecretsRecord(safeId, safeTarget)
    const stored = secrets[safeKey]

    if (typeof stored === 'string' && stored.length > 0) {
      if (stored.startsWith('!')) {
        if (this.commandCache.has(stored)) {
          return this.commandCache.get(stored)
        }
        const cmd = stored.slice(1).trim()
        const resolved = cmd ? this.commandRunner(cmd) : undefined
        this.commandCache.set(stored, resolved)
        return resolved
      }
      const parts = parseSecretTemplate(stored)
      let out = ''
      for (const part of parts) {
        if (part.type === 'literal') {
          out += part.value
        } else {
          const val = this.readEnv(part.name)
          if (!val) return undefined
          out += val
        }
      }
      return out.length > 0 ? out : undefined
    }

    const cleanEnvVar =
      typeof envVar === 'string' && ENV_VAR_NAME_RE.test(envVar.trim()) ? envVar.trim() : undefined
    if (cleanEnvVar) {
      return this.readEnv(cleanEnvVar)
    }
    return undefined
  }

  // --- Internal helpers ---

  private readEnv(name: string): string | undefined {
    const val = this.envOverride ? this.envOverride[name] : process.env[name]
    return typeof val === 'string' && val.length > 0 ? val : undefined
  }

  private readSecretsRecord(
    safeId: string,
    target: ExtensionSettingsTarget
  ): Record<string, string> {
    const raw = readJsonRecordFile(this.getGlobalSecretsPath(safeId, target))
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'string' && v.length > 0) {
        out[k] = v
      }
    }
    return out
  }

  private resolveSettingsPathIfOpen(
    safeId: string,
    scope: ExtensionSettingsScope,
    target: ExtensionSettingsTarget
  ): string {
    if (scope === 'project') {
      const projectFile = this.getProjectSettingsPath(safeId, target)
      if (!projectFile) {
        throw new Error('Cannot save project-local extension settings: no project is open.')
      }
      return projectFile
    }
    return this.getGlobalSettingsPath(safeId, target)
  }

  private resolveWritableSettingsPath(
    safeId: string,
    scope: ExtensionSettingsScope,
    target: ExtensionSettingsTarget,
    allowAutoApprove: boolean
  ): string {
    if (scope === 'project') {
      if (!this.projectPath) {
        throw new Error('Cannot save project-local extension settings: no project is open.')
      }
      if (!this.projectTrusted) {
        const approved = allowAutoApprove && this.ensureProjectTrust?.(this.projectPath) === true
        if (approved) {
          this.projectTrusted = true
        } else {
          throw new Error(
            'Cannot save project-local extension settings: the current project is not trusted.'
          )
        }
      }
      const projectFile = this.getProjectSettingsPath(safeId, target)
      if (!projectFile) {
        throw new Error('Cannot save project-local extension settings: no project is open.')
      }
      return projectFile
    }
    return this.getGlobalSettingsPath(safeId, target)
  }

  private emitChange(event: PiframeExtensionSettingsChangedEvent): void {
    for (const listener of this.changeListeners) {
      try {
        listener(event)
      } catch {
        // Isolate listener failures.
      }
    }
  }
}
