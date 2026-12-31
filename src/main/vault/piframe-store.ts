/**
 * Plain-JSON persistence for piframe global settings, recent folders, vault setting overrides,
 * and per-user vault UI state.
 *
 * Storage layout:
 * - Global (`PIFRAME_HOME` env var, constructor override, or `~/.piframe/`):
 *   - `settings.json`       — global user preferences
 *   - `recent-vaults.json`  — recently opened folders
 * - Vault (`<vault>/.piframe/`):
 *   - `settings.json`       — partial vault overrides only (committable to git)
 *   - `state.json`          — per-user UI state, navigation history, unread session ids
 *   - `.gitignore`          — created once with `state.json\n`, never overwritten if edited
 *
 * Settings layering: defaults ← `~/.piframe/settings.json` ← `<vault>/.piframe/settings.json`.
 */

import { randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import {
  DEFAULT_THREAD_TITLE_GENERATION_SETTINGS,
  DEFAULT_VAULT_SETTINGS,
  type NavigationEntry,
  type PiframeSettingKey,
  type PiframeSettingsScope,
  type PiThinkingLevel,
  type ResolvedPiframeSettings,
  PIFRAME_SETTING_KEYS,
  PROVIDER_SETTING_KEYS,
  type ThemeId,
  type ThreadTitleGenerationSettings,
  type VaultSettings
} from '../../shared/types'
import { normalizeRelPath } from './paths'

const MAX_NAVIGATION_HISTORY = 200
export const PIFRAME_HOME_ENV = 'PIFRAME_HOME'
export const PIFRAME_VAULT_DIR = '.piframe'
export const PIFRAME_GLOBAL_DIR_NAME = '.piframe'
const GLOBAL_SETTINGS_FILENAME = 'settings.json'
const RECENT_VAULTS_FILENAME = 'recent-vaults.json'
const VAULT_SETTINGS_FILENAME = 'settings.json'
const VAULT_STATE_FILENAME = 'state.json'
const VAULT_GITIGNORE_FILENAME = '.gitignore'
const DEFAULT_VAULT_GITIGNORE = 'state.json\n'

const VALID_THEMES = new Set<ThemeId>(['bond', 'panda', 'system'])
const VALID_THINKING_LEVELS = new Set<PiThinkingLevel>([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
])

export type GlobalPiframeSettings = Pick<VaultSettings, PiframeSettingKey>

export interface WorkspaceUiState {
  activeFilePath: string | null
  activeWorkspaceId: string
  expandedFolders: string[]
  chatOpen: boolean
  chatWidth: number
  sessionsWidth: number
  sidebarWidth: number
  terminalOpen: boolean
  terminalHeight: number
  navigationHistory: NavigationEntry[]
  unreadSessionIds: string[]
}

const GLOBAL_SETTING_KEYS = new Set<PiframeSettingKey>(PIFRAME_SETTING_KEYS)
const GLOBAL_ONLY_SETTING_KEYS = new Set<PiframeSettingKey>([
  'onboardingCompleted',
  'spellcheckEnabled'
])

const TRUST_REQUIRED = new Set<PiframeSettingKey>(PROVIDER_SETTING_KEYS)

const WORKSPACE_STATE_SETTING_KEYS = new Set<keyof WorkspaceUiState>([
  'activeFilePath',
  'activeWorkspaceId',
  'expandedFolders',
  'chatOpen',
  'chatWidth',
  'sessionsWidth',
  'sidebarWidth',
  'terminalOpen',
  'terminalHeight'
])

/** Resolves the global piframe home directory (`overrideDir` → `PIFRAME_HOME` → `~/.piframe`). */
export function resolvePiframeHomeDir(overrideDir?: string): string {
  const raw =
    overrideDir?.trim() ||
    process.env[PIFRAME_HOME_ENV]?.trim() ||
    path.join(homedir(), PIFRAME_GLOBAL_DIR_NAME)
  return path.resolve(raw)
}

export function getGlobalSettingsPath(piframeHomeDir?: string): string {
  return path.join(resolvePiframeHomeDir(piframeHomeDir), GLOBAL_SETTINGS_FILENAME)
}

export function getRecentVaultsPath(piframeHomeDir?: string): string {
  return path.join(resolvePiframeHomeDir(piframeHomeDir), RECENT_VAULTS_FILENAME)
}

export function getVaultPiframeDir(vaultPath: string): string {
  return path.join(vaultPath, PIFRAME_VAULT_DIR)
}

export function getVaultSettingsPath(vaultPath: string): string {
  return path.join(getVaultPiframeDir(vaultPath), VAULT_SETTINGS_FILENAME)
}

export function getVaultStatePath(vaultPath: string): string {
  return path.join(getVaultPiframeDir(vaultPath), VAULT_STATE_FILENAME)
}

export function getVaultGitignorePath(vaultPath: string): string {
  return path.join(getVaultPiframeDir(vaultPath), VAULT_GITIGNORE_FILENAME)
}

export function defaultGlobalSettings(): GlobalPiframeSettings {
  return {
    theme: DEFAULT_VAULT_SETTINGS.theme,
    textScale: DEFAULT_VAULT_SETTINGS.textScale,
    showHiddenFiles: DEFAULT_VAULT_SETTINGS.showHiddenFiles,
    hiddenRibbonWorkspaces: [],
    ribbonWorkspaceOrder: [],
    fileHandlerOverrides: {},
    threadTitleGeneration: { ...DEFAULT_THREAD_TITLE_GENERATION_SETTINGS },
    voiceProvider: DEFAULT_VAULT_SETTINGS.voiceProvider,
    voiceModel: DEFAULT_VAULT_SETTINGS.voiceModel,
    voiceId: DEFAULT_VAULT_SETTINGS.voiceId,
    dictationProvider: DEFAULT_VAULT_SETTINGS.dictationProvider,
    dictationModel: DEFAULT_VAULT_SETTINGS.dictationModel,
    onboardingCompleted: DEFAULT_VAULT_SETTINGS.onboardingCompleted,
    spellcheckEnabled: DEFAULT_VAULT_SETTINGS.spellcheckEnabled
  }
}

export function defaultWorkspaceUiState(): WorkspaceUiState {
  return {
    activeFilePath: DEFAULT_VAULT_SETTINGS.activeFilePath,
    activeWorkspaceId: DEFAULT_VAULT_SETTINGS.activeWorkspaceId,
    expandedFolders: [],
    chatOpen: DEFAULT_VAULT_SETTINGS.chatOpen,
    chatWidth: DEFAULT_VAULT_SETTINGS.chatWidth,
    sessionsWidth: DEFAULT_VAULT_SETTINGS.sessionsWidth,
    sidebarWidth: DEFAULT_VAULT_SETTINGS.sidebarWidth,
    terminalOpen: DEFAULT_VAULT_SETTINGS.terminalOpen,
    terminalHeight: DEFAULT_VAULT_SETTINGS.terminalHeight,
    navigationHistory: [],
    unreadSessionIds: []
  }
}

function cloneGlobalSettings(src: GlobalPiframeSettings): GlobalPiframeSettings {
  return {
    ...src,
    hiddenRibbonWorkspaces: [...src.hiddenRibbonWorkspaces],
    ribbonWorkspaceOrder: [...src.ribbonWorkspaceOrder],
    fileHandlerOverrides: { ...src.fileHandlerOverrides },
    threadTitleGeneration: { ...src.threadTitleGeneration }
  }
}

function cloneWorkspaceState(src: WorkspaceUiState): WorkspaceUiState {
  return {
    ...src,
    expandedFolders: [...src.expandedFolders],
    navigationHistory: src.navigationHistory.map((e) => ({ ...e })),
    unreadSessionIds: [...src.unreadSessionIds]
  }
}

function cloneOverrides(src: Partial<GlobalPiframeSettings>): Partial<GlobalPiframeSettings> {
  const out: Partial<GlobalPiframeSettings> = {}
  for (const key of PIFRAME_SETTING_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(src, key) || src[key] === undefined) continue
    if (key === 'hiddenRibbonWorkspaces' && Array.isArray(src.hiddenRibbonWorkspaces)) {
      out.hiddenRibbonWorkspaces = [...src.hiddenRibbonWorkspaces]
    } else if (key === 'ribbonWorkspaceOrder' && Array.isArray(src.ribbonWorkspaceOrder)) {
      out.ribbonWorkspaceOrder = [...src.ribbonWorkspaceOrder]
    } else if (key === 'fileHandlerOverrides' && src.fileHandlerOverrides) {
      out.fileHandlerOverrides = { ...src.fileHandlerOverrides }
    } else if (key === 'threadTitleGeneration' && src.threadTitleGeneration) {
      out.threadTitleGeneration = { ...src.threadTitleGeneration }
    } else {
      ;(out as Record<string, unknown>)[key] = src[key]
    }
  }
  return out
}

export function mergeVaultSettings(
  globalSettings: GlobalPiframeSettings,
  vaultOverrides?: Partial<GlobalPiframeSettings> | null,
  workspaceState?: WorkspaceUiState | null,
  trusted = false
): ResolvedPiframeSettings {
  const ws = workspaceState ?? defaultWorkspaceUiState()
  const effectiveGlobal = cloneGlobalSettings(globalSettings)
  const overriddenKeys: PiframeSettingKey[] = []

  if (vaultOverrides) {
    for (const key of PIFRAME_SETTING_KEYS) {
      if (GLOBAL_ONLY_SETTING_KEYS.has(key)) continue
      if (!trusted && TRUST_REQUIRED.has(key)) continue
      if (Object.prototype.hasOwnProperty.call(vaultOverrides, key) && vaultOverrides[key] !== undefined) {
        overriddenKeys.push(key)
        applyGlobalSetting(effectiveGlobal, key, vaultOverrides[key])
      }
    }
  }

  const settings: VaultSettings = {
    theme: effectiveGlobal.theme,
    textScale: effectiveGlobal.textScale,
    chatOpen: ws.chatOpen,
    chatWidth: ws.chatWidth,
    sessionsWidth: ws.sessionsWidth,
    sidebarWidth: ws.sidebarWidth,
    terminalOpen: ws.terminalOpen,
    terminalHeight: ws.terminalHeight,
    activeFilePath: ws.activeFilePath,
    activeWorkspaceId: ws.activeWorkspaceId,
    hiddenRibbonWorkspaces: [...effectiveGlobal.hiddenRibbonWorkspaces],
    ribbonWorkspaceOrder: [...effectiveGlobal.ribbonWorkspaceOrder],
    showHiddenFiles: effectiveGlobal.showHiddenFiles,
    expandedFolders: [...ws.expandedFolders],
    fileHandlerOverrides: { ...effectiveGlobal.fileHandlerOverrides },
    threadTitleGeneration: { ...effectiveGlobal.threadTitleGeneration },
    voiceProvider: effectiveGlobal.voiceProvider,
    voiceModel: effectiveGlobal.voiceModel,
    voiceId: effectiveGlobal.voiceId,
    dictationProvider: effectiveGlobal.dictationProvider,
    dictationModel: effectiveGlobal.dictationModel,
    onboardingCompleted: effectiveGlobal.onboardingCompleted,
    spellcheckEnabled: effectiveGlobal.spellcheckEnabled
  }

  return {
    settings,
    globalSettings: cloneGlobalSettings(globalSettings),
    overriddenKeys,
    providerOverridesAllowed: trusted
  }
}

function sanitizeHiddenRibbonWorkspaces(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null
  const seen = new Set<string>()
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const trimmed = entry.trim()
    if (trimmed.length > 0) seen.add(trimmed)
  }
  return [...seen]
}

function sanitizeExpandedFolders(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null
  const seen = new Set<string>()
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    try {
      const normalized = normalizeRelPath(entry)
      if (normalized.length > 0) seen.add(normalized)
    } catch {
      // Skip invalid or traversal paths.
    }
  }
  return [...seen]
}

function sanitizeThreadTitleGeneration(raw: unknown): ThreadTitleGenerationSettings | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : false
  const provider =
    typeof obj.provider === 'string' && obj.provider.trim().length > 0 ? obj.provider.trim() : null
  const modelId =
    typeof obj.modelId === 'string' && obj.modelId.trim().length > 0 ? obj.modelId.trim() : null
  const thinkingLevel =
    typeof obj.thinkingLevel === 'string' &&
    VALID_THINKING_LEVELS.has(obj.thinkingLevel as PiThinkingLevel)
      ? (obj.thinkingLevel as PiThinkingLevel)
      : 'off'
  return { enabled, provider, modelId, thinkingLevel }
}

function sanitizeFileHandlerOverrides(raw: unknown): Record<string, string> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const clean: Record<string, string> = {}
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    if (typeof rawVal !== 'string') continue
    const key = rawKey.trim().toLowerCase()
    const val = rawVal.trim()
    if (!key || !val) continue
    clean[key] = val
  }
  return clean
}

function sanitizeOptionalStringId(raw: unknown): string | null | undefined {
  if (raw === null) return null
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    return trimmed.length > 0 ? trimmed : null
  }
  return undefined
}

function sanitizeNavigationHistory(raw: unknown): NavigationEntry[] {
  if (!Array.isArray(raw)) return []
  const cleaned: NavigationEntry[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue
    const rec = item as Record<string, unknown>
    if (
      typeof rec.path !== 'string' ||
      typeof rec.openedAt !== 'number' ||
      !Number.isFinite(rec.openedAt)
    ) {
      continue
    }
    try {
      const normalized = normalizeRelPath(rec.path)
      if (normalized.length > 0) {
        cleaned.push({ path: normalized, openedAt: Math.trunc(rec.openedAt) })
      }
    } catch {
      // Skip invalid entries.
    }
    if (cleaned.length >= MAX_NAVIGATION_HISTORY) break
  }
  return cleaned
}

function sanitizeUnreadSessionIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item === 'string' && item.trim().length > 0) {
      seen.add(item.trim())
    }
  }
  return [...seen]
}

/** Sanitizes a single global/vault setting value; returns `{ ok: true, value }` or `{ ok: false }`. */
function sanitizeGlobalSettingValue<K extends PiframeSettingKey>(
  key: K,
  value: unknown
): { ok: true; value: GlobalPiframeSettings[K] } | { ok: false } {
  switch (key) {
    case 'theme':
      if (typeof value === 'string' && VALID_THEMES.has(value as ThemeId)) {
        return { ok: true, value: value as GlobalPiframeSettings[K] }
      }
      return { ok: false }
    case 'textScale':
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0.5 && value <= 3) {
        return { ok: true, value: value as GlobalPiframeSettings[K] }
      }
      return { ok: false }
    case 'showHiddenFiles':
    case 'onboardingCompleted':
    case 'spellcheckEnabled':
      if (typeof value === 'boolean') {
        return { ok: true, value: value as GlobalPiframeSettings[K] }
      }
      return { ok: false }
    case 'hiddenRibbonWorkspaces':
    case 'ribbonWorkspaceOrder': {
      const sanitized = sanitizeHiddenRibbonWorkspaces(value)
      return sanitized !== null
        ? { ok: true, value: sanitized as GlobalPiframeSettings[K] }
        : { ok: false }
    }
    case 'fileHandlerOverrides': {
      const sanitized = sanitizeFileHandlerOverrides(value)
      return sanitized !== null
        ? { ok: true, value: sanitized as GlobalPiframeSettings[K] }
        : { ok: false }
    }
    case 'threadTitleGeneration': {
      const sanitized = sanitizeThreadTitleGeneration(value)
      return sanitized !== null
        ? { ok: true, value: sanitized as GlobalPiframeSettings[K] }
        : { ok: false }
    }
    case 'voiceProvider':
    case 'voiceModel':
    case 'voiceId':
    case 'dictationProvider':
    case 'dictationModel': {
      const sanitized = sanitizeOptionalStringId(value)
      return sanitized !== undefined
        ? { ok: true, value: sanitized as GlobalPiframeSettings[K] }
        : { ok: false }
    }
  }
}

function applyGlobalSetting<K extends PiframeSettingKey>(
  target: GlobalPiframeSettings,
  key: K,
  value: unknown
): boolean {
  const res = sanitizeGlobalSettingValue(key, value)
  if (!res.ok) return false
  target[key] = res.value
  return true
}

function applyWorkspaceSetting(
  target: WorkspaceUiState,
  key: keyof WorkspaceUiState,
  value: unknown
): void {
  switch (key) {
    case 'chatOpen':
      if (typeof value === 'boolean') target.chatOpen = value
      break
    case 'chatWidth':
      if (typeof value === 'number' && Number.isFinite(value) && value >= 200 && value <= 1600) {
        target.chatWidth = value
      }
      break
    case 'sessionsWidth':
      if (typeof value === 'number' && Number.isFinite(value) && value >= 220 && value <= 600) {
        target.sessionsWidth = value
      }
      break
    case 'sidebarWidth':
      if (typeof value === 'number' && Number.isFinite(value) && value >= 140 && value <= 800) {
        target.sidebarWidth = value
      }
      break
    case 'terminalOpen':
      if (typeof value === 'boolean') target.terminalOpen = value
      break
    case 'terminalHeight':
      if (typeof value === 'number' && Number.isFinite(value) && value >= 120 && value <= 1200) {
        target.terminalHeight = value
      }
      break
    case 'activeFilePath':
      if (value === null) {
        target.activeFilePath = null
      } else if (typeof value === 'string') {
        try {
          target.activeFilePath = normalizeRelPath(value)
        } catch {
          target.activeFilePath = null
        }
      } else {
        target.activeFilePath = null
      }
      break
    case 'activeWorkspaceId':
      if (typeof value === 'string' && value.trim().length > 0) {
        target.activeWorkspaceId = value.trim()
      }
      break
    case 'expandedFolders': {
      const sanitized = sanitizeExpandedFolders(value)
      if (sanitized !== null) target.expandedFolders = sanitized
      break
    }
    default:
      break
  }
}

function atomicWriteJson(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
  )
  try {
    writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    renameSync(tmpPath, filePath)
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true })
    } catch {
      // Ignore cleanup error.
    }
    throw err
  }
}

/** Ensures `<vault>/.piframe/` and its `.gitignore` exist without overwriting user edits. */
export function ensureVaultPiframeDir(vaultPath: string): void {
  const dir = getVaultPiframeDir(vaultPath)
  mkdirSync(dir, { recursive: true })
  const gitignorePath = getVaultGitignorePath(vaultPath)
  if (!existsSync(gitignorePath)) {
    atomicWriteRaw(gitignorePath, DEFAULT_VAULT_GITIGNORE)
  }
}

function atomicWriteRaw(filePath: string, content: string): void {
  const dir = path.dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
  )
  try {
    writeFileSync(tmpPath, content, 'utf8')
    renameSync(tmpPath, filePath)
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true })
    } catch {
      // Ignore cleanup error.
    }
    throw err
  }
}

export class PiframeStateStore {
  private readonly piframeHomeDir?: string
  private trustedVault: string | null = null
  private readonly warnings = new Map<string, string>()
  private globalCache: GlobalPiframeSettings | null = null
  private cachedVaultPath: string | null = null
  private vaultOverridesCache: Partial<GlobalPiframeSettings> | null = null
  private vaultStateCache: WorkspaceUiState | null = null

  constructor(piframeHomeDir?: string) {
    this.piframeHomeDir = piframeHomeDir
  }

  setProjectTrusted(vaultPath: string, trusted: boolean): boolean {
    const next = trusted ? vaultPath : null
    if (this.trustedVault === next) return false
    this.trustedVault = next
    return true
  }

  private readRecord(filePath: string): Record<string, unknown> | null {
    this.warnings.delete(filePath)
    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    }
    this.warnings.set(filePath, `Could not read ${filePath}. Repair the JSON object or move the file, then retry. The original file is untouched.`)
    return null
  }

  private checkWritable(filePath: string): void {
    const warning = this.warnings.get(filePath)
    if (warning) throw new Error(warning)
  }

  private resolved(vaultPath: string | null, global: GlobalPiframeSettings,
    overrides: Partial<GlobalPiframeSettings> | null, state: WorkspaceUiState | null
  ): ResolvedPiframeSettings {
    const result = mergeVaultSettings(global, overrides, state, !!vaultPath && this.trustedVault === vaultPath)
    const paths = [getGlobalSettingsPath(this.piframeHomeDir)]
    if (vaultPath) paths.push(getVaultSettingsPath(vaultPath), getVaultStatePath(vaultPath))
    result.settingsWarnings = paths.flatMap(file => this.warnings.get(file) ?? [])
    return result
  }

  getHomeDir(): string {
    return resolvePiframeHomeDir(this.piframeHomeDir)
  }

  invalidateVaultCache(vaultPath?: string): void {
    if (!vaultPath || this.cachedVaultPath === vaultPath) {
      this.cachedVaultPath = null
      this.vaultOverridesCache = null
      this.vaultStateCache = null
    }
  }

  invalidateGlobalCache(): void {
    this.globalCache = null
  }

  private ensureVaultCacheScope(vaultPath: string): void {
    if (this.cachedVaultPath !== vaultPath) {
      this.cachedVaultPath = vaultPath
      this.vaultOverridesCache = null
      this.vaultStateCache = null
    }
  }

  getGlobalSettings(): GlobalPiframeSettings {
    if (this.globalCache !== null && !this.warnings.has(getGlobalSettingsPath(this.piframeHomeDir))) {
      return cloneGlobalSettings(this.globalCache)
    }
    const result = defaultGlobalSettings()
    const raw = this.readRecord(getGlobalSettingsPath(this.piframeHomeDir))
    if (raw) {
      for (const key of PIFRAME_SETTING_KEYS) {
        if (Object.prototype.hasOwnProperty.call(raw, key)) {
          applyGlobalSetting(result, key, raw[key])
        }
      }
    }
    this.globalCache = cloneGlobalSettings(result)
    return result
  }

  updateGlobalSettings(patch: Partial<GlobalPiframeSettings>): GlobalPiframeSettings {
    this.invalidateGlobalCache()
    const current = this.getGlobalSettings()
    this.checkWritable(getGlobalSettingsPath(this.piframeHomeDir))
    let changed = false
    for (const key of PIFRAME_SETTING_KEYS) {
      if (patch[key] !== undefined) {
        if (applyGlobalSetting(current, key, patch[key])) {
          changed = true
        }
      }
    }
    if (changed) {
      atomicWriteJson(getGlobalSettingsPath(this.piframeHomeDir), current)
      this.globalCache = cloneGlobalSettings(current)
    }
    return current
  }

  getVaultOverrides(vaultPath: string): Partial<GlobalPiframeSettings> {
    this.ensureVaultCacheScope(vaultPath)
    if (this.vaultOverridesCache !== null && !this.warnings.has(getVaultSettingsPath(vaultPath))) {
      return cloneOverrides(this.vaultOverridesCache)
    }
    const result: Partial<GlobalPiframeSettings> = {}
    const raw = this.readRecord(getVaultSettingsPath(vaultPath))
    if (raw) {
      for (const key of PIFRAME_SETTING_KEYS) {
        if (GLOBAL_ONLY_SETTING_KEYS.has(key)) continue
        if (!Object.prototype.hasOwnProperty.call(raw, key)) continue
        const sanitized = sanitizeGlobalSettingValue(key, raw[key])
        if (sanitized.ok) {
          ;(result as Record<string, unknown>)[key] = sanitized.value
        }
      }
    }
    this.vaultOverridesCache = cloneOverrides(result)
    return result
  }

  private saveVaultOverrides(vaultPath: string, overrides: Partial<GlobalPiframeSettings>): void {
    this.ensureVaultCacheScope(vaultPath)
    this.checkWritable(getVaultSettingsPath(vaultPath))
    const keys = Object.keys(overrides)
    const filePath = getVaultSettingsPath(vaultPath)
    if (keys.length === 0) {
      if (existsSync(filePath)) {
        rmSync(filePath, { force: true })
      }
      this.vaultOverridesCache = {}
      return
    }
    ensureVaultPiframeDir(vaultPath)
    atomicWriteJson(filePath, overrides)
    this.vaultOverridesCache = cloneOverrides(overrides)
  }

  getWorkspaceState(vaultPath: string): WorkspaceUiState {
    this.ensureVaultCacheScope(vaultPath)
    if (this.vaultStateCache !== null && !this.warnings.has(getVaultStatePath(vaultPath))) {
      return cloneWorkspaceState(this.vaultStateCache)
    }
    const result = defaultWorkspaceUiState()
    const raw = this.readRecord(getVaultStatePath(vaultPath))
    if (raw) {
      for (const key of WORKSPACE_STATE_SETTING_KEYS) {
        if (Object.prototype.hasOwnProperty.call(raw, key)) {
          applyWorkspaceSetting(result, key, raw[key])
        }
      }
      result.navigationHistory = sanitizeNavigationHistory(raw.navigationHistory)
      result.unreadSessionIds = sanitizeUnreadSessionIds(raw.unreadSessionIds)
    }
    this.vaultStateCache = cloneWorkspaceState(result)
    return result
  }

  private saveWorkspaceState(vaultPath: string, state: WorkspaceUiState): void {
    this.ensureVaultCacheScope(vaultPath)
    ensureVaultPiframeDir(vaultPath)
    // A broken state file must not interrupt a running agent or get overwritten.
    const file = getVaultStatePath(vaultPath)
    if (this.warnings.has(file)) return
    this.readRecord(file)
    if (this.warnings.has(file)) return
    atomicWriteJson(file, state)
    this.vaultStateCache = cloneWorkspaceState(state)
  }

  getMergedSettings(vaultPath: string | null): ResolvedPiframeSettings {
    const globalSettings = this.getGlobalSettings()
    if (!vaultPath) {
      return this.resolved(vaultPath, globalSettings, null, null)
    }
    const overrides = this.getVaultOverrides(vaultPath)
    const workspaceState = this.getWorkspaceState(vaultPath)
    return this.resolved(vaultPath, globalSettings, overrides, workspaceState)
  }

  updateSettings(
    vaultPath: string | null,
    patch: Partial<VaultSettings>,
    scope: PiframeSettingsScope = 'global'
  ): ResolvedPiframeSettings {
    const settingEntries: Array<[PiframeSettingKey, unknown]> = []
    let hasWorkspaceState = false

    for (const [rawKey, rawVal] of Object.entries(patch)) {
      if (rawVal === undefined) continue
      if (GLOBAL_SETTING_KEYS.has(rawKey as PiframeSettingKey)) {
        settingEntries.push([rawKey as PiframeSettingKey, rawVal])
      } else if (WORKSPACE_STATE_SETTING_KEYS.has(rawKey as keyof WorkspaceUiState)) {
        hasWorkspaceState = true
      }
    }

    if (scope === 'vault' && settingEntries.length > 0 && !vaultPath) {
      throw new Error('Cannot write vault-scoped settings when no vault is open.')
    }
    if (hasWorkspaceState && !vaultPath) {
      throw new Error('Cannot write vault UI state when no vault is open.')
    }

    if (scope === 'vault' && settingEntries.length) {
      if (this.trustedVault !== vaultPath && settingEntries.some(([key]) => TRUST_REQUIRED.has(key))) {
        throw new Error('Trust this folder before changing its provider settings.')
      }
      this.vaultOverridesCache = null
    }
    let globalSettings = this.getGlobalSettings()
    let overrides: Partial<GlobalPiframeSettings> | null = vaultPath
      ? this.getVaultOverrides(vaultPath)
      : null

    if (settingEntries.length > 0) {
      if (scope === 'global') {
        const globalPatch: Partial<GlobalPiframeSettings> = {}
        for (const [key, val] of settingEntries) {
          ;(globalPatch as Record<string, unknown>)[key] = val
        }
        globalSettings = this.updateGlobalSettings(globalPatch)
      } else if (vaultPath) {
        const nextOverrides = cloneOverrides(overrides ?? {})
        let changed = false
        for (const [key, val] of settingEntries) {
          if (GLOBAL_ONLY_SETTING_KEYS.has(key)) continue
          const sanitized = sanitizeGlobalSettingValue(key, val)
          if (sanitized.ok) {
            ;(nextOverrides as Record<string, unknown>)[key] = sanitized.value
            changed = true
          }
        }
        if (changed) {
          this.saveVaultOverrides(vaultPath, nextOverrides)
          overrides = nextOverrides
        }
      }
    }

    let workspaceState: WorkspaceUiState | null = vaultPath
      ? this.getWorkspaceState(vaultPath)
      : null
    if (hasWorkspaceState && vaultPath && workspaceState) {
      for (const key of WORKSPACE_STATE_SETTING_KEYS) {
        const val = (patch as Record<string, unknown>)[key]
        if (val !== undefined) {
          applyWorkspaceSetting(workspaceState, key, val)
        }
      }
      this.saveWorkspaceState(vaultPath, workspaceState)
    }

    return this.resolved(vaultPath, globalSettings, overrides, workspaceState)
  }

  resetVaultOverride(
    vaultPath: string,
    keys: readonly PiframeSettingKey[]
  ): ResolvedPiframeSettings {
    this.vaultOverridesCache = null
    const current = this.getVaultOverrides(vaultPath)
    this.checkWritable(getVaultSettingsPath(vaultPath))
    let changed = false
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(current, key)) {
        delete current[key]
        changed = true
      }
    }
    if (changed) {
      this.saveVaultOverrides(vaultPath, current)
    }
    return this.getMergedSettings(vaultPath)
  }

  // --- Navigation History ---

  recordNavigation(vaultPath: string, relPath: string, openedAt = Date.now()): void {
    const normalized = normalizeRelPath(relPath)
    const state = this.getWorkspaceState(vaultPath)
    const latest = state.navigationHistory[0]
    if (latest && latest.path === normalized) {
      latest.openedAt = Math.trunc(openedAt)
    } else {
      state.navigationHistory.unshift({ path: normalized, openedAt: Math.trunc(openedAt) })
      if (state.navigationHistory.length > MAX_NAVIGATION_HISTORY) {
        state.navigationHistory.length = MAX_NAVIGATION_HISTORY
      }
    }
    this.saveWorkspaceState(vaultPath, state)
  }

  getNavigationHistory(vaultPath: string, limit = 15): NavigationEntry[] {
    const safeLimit = Math.max(1, Math.min(MAX_NAVIGATION_HISTORY, Math.trunc(limit)))
    return this.getWorkspaceState(vaultPath).navigationHistory.slice(0, safeLimit)
  }

  renameNavigationHistory(vaultPath: string, oldRelPath: string, newRelPath: string): void {
    const oldNorm = normalizeRelPath(oldRelPath)
    const newNorm = normalizeRelPath(newRelPath)
    if (oldNorm === newNorm) return
    const state = this.getWorkspaceState(vaultPath)
    const prefix = `${oldNorm}/`
    let changed = false
    for (const entry of state.navigationHistory) {
      if (entry.path === oldNorm) {
        entry.path = newNorm
        changed = true
      } else if (entry.path.startsWith(prefix)) {
        entry.path = `${newNorm}/${entry.path.slice(prefix.length)}`
        changed = true
      }
    }
    if (changed) {
      this.saveWorkspaceState(vaultPath, state)
    }
  }

  deleteNavigationHistory(vaultPath: string, deletedRelPath: string): void {
    const delNorm = normalizeRelPath(deletedRelPath)
    const state = this.getWorkspaceState(vaultPath)
    const prefix = `${delNorm}/`
    const next = state.navigationHistory.filter(
      (entry) => entry.path !== delNorm && !entry.path.startsWith(prefix)
    )
    if (next.length !== state.navigationHistory.length) {
      state.navigationHistory = next
      this.saveWorkspaceState(vaultPath, state)
    }
  }

  // --- Unread Session Tracking ---

  getUnreadSessionIds(vaultPath: string): string[] {
    return this.getWorkspaceState(vaultPath).unreadSessionIds
  }

  isSessionUnread(vaultPath: string, sessionId: string): boolean {
    return this.getWorkspaceState(vaultPath).unreadSessionIds.includes(sessionId)
  }

  setSessionUnread(vaultPath: string, sessionId: string, unread: boolean): void {
    const state = this.getWorkspaceState(vaultPath)
    const has = state.unreadSessionIds.includes(sessionId)
    if (unread && !has) {
      state.unreadSessionIds.push(sessionId)
      this.saveWorkspaceState(vaultPath, state)
    } else if (!unread && has) {
      state.unreadSessionIds = state.unreadSessionIds.filter((id) => id !== sessionId)
      this.saveWorkspaceState(vaultPath, state)
    }
  }

  pruneUnreadSessions(vaultPath: string, validSessionIds: ReadonlySet<string>): boolean {
    const state = this.getWorkspaceState(vaultPath)
    const filtered = state.unreadSessionIds.filter((id) => validSessionIds.has(id))
    if (filtered.length === state.unreadSessionIds.length) {
      return false
    }
    state.unreadSessionIds = filtered
    this.saveWorkspaceState(vaultPath, state)
    return true
  }
}
