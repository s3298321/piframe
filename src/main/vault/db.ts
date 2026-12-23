/**
 * Per-vault SQLite persistence backed by Node's native `node:sqlite` (`DatabaseSync`).
 * Stores vault UI settings, navigation history, and session metadata cache under
 * `<vault>/.piframe/piframe.db`.
 */

import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  DEFAULT_THREAD_TITLE_GENERATION_SETTINGS,
  DEFAULT_VAULT_SETTINGS,
  type PiSessionStatus,
  type PiSessionSummary,
  type PiThinkingLevel,
  type ThemeId,
  type ThreadTitleGenerationSettings,
  type VaultSettings
} from '../../shared/types'
import { normalizeRelPath, PIFRAME_DIR } from './paths'

const MAX_NAVIGATION_HISTORY = 200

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
const DEFAULT_THINKING_LEVEL: PiThinkingLevel = 'medium'

export interface RawNavigationRecord {
  path: string
  openedAt: number
}

export interface SessionMetaInput {
  id: string
  sessionFile: string
  title: string
  createdAt: number
  updatedAt: number
  lastUserMessageAt?: number | null
  provider: string | null
  modelId: string | null
  thinkingLevel: PiThinkingLevel
  messageCount?: number
  status?: PiSessionStatus
}

function defaultVaultSettings(): VaultSettings {
  return {
    ...DEFAULT_VAULT_SETTINGS,
    hiddenRibbonWorkspaces: [],
    expandedFolders: [],
    fileHandlerOverrides: {},
    threadTitleGeneration: { ...DEFAULT_THREAD_TITLE_GENERATION_SETTINGS }
  }
}

function sanitizeHiddenRibbonWorkspaces(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) {
    return null
  }
  const seen = new Set<string>()
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const trimmed = entry.trim()
    if (trimmed.length > 0) {
      seen.add(trimmed)
    }
  }
  return [...seen]
}

function sanitizeExpandedFolders(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) {
    return null
  }
  const seen = new Set<string>()
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    try {
      const normalized = normalizeRelPath(entry)
      if (normalized.length > 0) {
        seen.add(normalized)
      }
    } catch {
      // Skip invalid or traversal paths.
    }
  }
  return [...seen]
}

function sanitizeThreadTitleGeneration(raw: unknown): ThreadTitleGenerationSettings | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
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
  return {
    enabled,
    provider,
    modelId,
    thinkingLevel
  }
}

function sanitizeFileHandlerOverrides(raw: unknown): Record<string, string> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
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

function applySettingValue(target: VaultSettings, key: string, value: unknown): void {
  switch (key) {
    case 'theme':
      if (typeof value === 'string' && VALID_THEMES.has(value as ThemeId)) {
        target.theme = value as ThemeId
      }
      break
    case 'textScale':
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0.5 && value <= 3) {
        target.textScale = value
      }
      break
    case 'chatOpen':
      if (typeof value === 'boolean') {
        target.chatOpen = value
      }
      break
    case 'chatWidth':
      if (typeof value === 'number' && Number.isFinite(value) && value >= 200 && value <= 1600) {
        target.chatWidth = value
      }
      break
    case 'sidebarWidth':
      if (typeof value === 'number' && Number.isFinite(value) && value >= 140 && value <= 800) {
        target.sidebarWidth = value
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
      }
      break
    case 'activeWorkspaceId':
      if (typeof value === 'string' && value.trim().length > 0) {
        target.activeWorkspaceId = value.trim()
      }
      break
    case 'hiddenRibbonWorkspaces': {
      const sanitized = sanitizeHiddenRibbonWorkspaces(value)
      if (sanitized !== null) {
        target.hiddenRibbonWorkspaces = sanitized
      }
      break
    }
    case 'showHiddenFiles':
      if (typeof value === 'boolean') {
        target.showHiddenFiles = value
      }
      break
    case 'expandedFolders': {
      const sanitized = sanitizeExpandedFolders(value)
      if (sanitized !== null) {
        target.expandedFolders = sanitized
      }
      break
    }
    case 'fileHandlerOverrides': {
      const sanitized = sanitizeFileHandlerOverrides(value)
      if (sanitized !== null) {
        target.fileHandlerOverrides = sanitized
      }
      break
    }
    case 'threadTitleGeneration': {
      const sanitized = sanitizeThreadTitleGeneration(value)
      if (sanitized !== null) {
        target.threadTitleGeneration = sanitized
      }
      break
    }
    case 'voiceProvider':
      if (value === null) {
        target.voiceProvider = null
      } else if (typeof value === 'string') {
        const trimmed = value.trim()
        target.voiceProvider = trimmed.length > 0 ? trimmed : null
      }
      break
    case 'voiceModel':
      if (value === null) {
        target.voiceModel = null
      } else if (typeof value === 'string') {
        const trimmed = value.trim()
        target.voiceModel = trimmed.length > 0 ? trimmed : null
      }
      break
    case 'voiceId':
      if (value === null) {
        target.voiceId = null
      } else if (typeof value === 'string') {
        const trimmed = value.trim()
        target.voiceId = trimmed.length > 0 ? trimmed : null
      }
      break
    case 'dictationProvider':
      if (value === null) {
        target.dictationProvider = null
      } else if (typeof value === 'string') {
        const trimmed = value.trim()
        target.dictationProvider = trimmed.length > 0 ? trimmed : null
      }
      break
    case 'dictationModel':
      if (value === null) {
        target.dictationModel = null
      } else if (typeof value === 'string') {
        const trimmed = value.trim()
        target.dictationModel = trimmed.length > 0 ? trimmed : null
      }
      break
    default:
      break
  }
}

export class VaultDatabase {
  readonly dbPath: string
  private readonly db: DatabaseSync
  private closed = false

  constructor(vaultPathOrDbPath: string, options?: { isDirectDbPath?: boolean }) {
    if (options?.isDirectDbPath) {
      this.dbPath = vaultPathOrDbPath
      if (vaultPathOrDbPath !== ':memory:') {
        mkdirSync(path.dirname(vaultPathOrDbPath), { recursive: true })
      }
    } else {
      const piframeDir = path.join(vaultPathOrDbPath, PIFRAME_DIR)
      mkdirSync(piframeDir, { recursive: true })
      this.dbPath = path.join(piframeDir, 'piframe.db')
    }

    this.db = new DatabaseSync(this.dbPath, {
      enableForeignKeyConstraints: true,
      timeout: 5000
    })

    this.initialize()
  }

  private initialize(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS navigation_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT NOT NULL,
        opened_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_navigation_history_opened_at
        ON navigation_history (opened_at DESC, id DESC);

      CREATE TABLE IF NOT EXISTS session_meta (
        session_id TEXT PRIMARY KEY,
        session_file TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_user_message_at INTEGER,
        message_count INTEGER NOT NULL DEFAULT 0,
        provider TEXT,
        model_id TEXT,
        thinking_level TEXT NOT NULL,
        unread INTEGER NOT NULL DEFAULT 0
      );
    `)

    const sessionMetaColumns = this.db.prepare('PRAGMA table_info(session_meta)').all() as Array<{
      name: string
    }>
    const sessionMetaColNames = new Set(sessionMetaColumns.map((col) => col.name))
    if (!sessionMetaColNames.has('message_count')) {
      this.db.exec('ALTER TABLE session_meta ADD COLUMN message_count INTEGER NOT NULL DEFAULT 0')
    }
    if (!sessionMetaColNames.has('last_user_message_at')) {
      this.db.exec('ALTER TABLE session_meta ADD COLUMN last_user_message_at INTEGER')
    }
    if (!sessionMetaColNames.has('unread')) {
      this.db.exec('ALTER TABLE session_meta ADD COLUMN unread INTEGER NOT NULL DEFAULT 0')
    }
  }

  runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (err: unknown) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  // --- settings ---

  getSettings(): VaultSettings {
    const result = defaultVaultSettings()
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Array<{
      key: string
      value: string
    }>

    for (const row of rows) {
      let parsed: unknown
      try {
        parsed = JSON.parse(row.value)
      } catch {
        continue
      }
      applySettingValue(result, row.key, parsed)
    }

    return result
  }

  updateSettings(patch: Partial<VaultSettings>): VaultSettings {
    const current = this.getSettings()
    const next: VaultSettings = { ...current }
    const keysToWrite: Array<keyof VaultSettings> = []

    for (const [rawKey, rawValue] of Object.entries(patch)) {
      if (rawValue === undefined || !Object.prototype.hasOwnProperty.call(DEFAULT_VAULT_SETTINGS, rawKey)) {
        continue
      }
      const key = rawKey as keyof VaultSettings
      applySettingValue(next, key, rawValue)
      keysToWrite.push(key)
    }

    if (keysToWrite.length > 0) {
      const stmt = this.db.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
      this.runInTransaction(() => {
        for (const key of keysToWrite) {
          const serialized = JSON.stringify(next[key])
          if (serialized !== undefined) {
            stmt.run(key, serialized)
          }
        }
      })
    }

    return next
  }

  // --- navigation_history ---

  recordNavigation(relPath: string, openedAt = Date.now()): void {
    this.runInTransaction(() => {
      const latest = this.db
        .prepare('SELECT id, path FROM navigation_history ORDER BY id DESC LIMIT 1')
        .get() as { id: number; path: string } | undefined

      if (latest && latest.path === relPath) {
        this.db
          .prepare('UPDATE navigation_history SET opened_at = ? WHERE id = ?')
          .run(openedAt, latest.id)
      } else {
        this.db
          .prepare('INSERT INTO navigation_history (path, opened_at) VALUES (?, ?)')
          .run(relPath, openedAt)
      }

      this.db
        .prepare(
          `DELETE FROM navigation_history
           WHERE id NOT IN (
             SELECT id FROM navigation_history ORDER BY id DESC LIMIT ?
           )`
        )
        .run(MAX_NAVIGATION_HISTORY)
    })
  }

  getNavigationHistory(limit = 50): RawNavigationRecord[] {
    const safeLimit = Math.max(1, Math.min(Math.floor(limit), MAX_NAVIGATION_HISTORY))
    const rows = this.db
      .prepare('SELECT path, opened_at FROM navigation_history ORDER BY opened_at DESC, id DESC LIMIT ?')
      .all(safeLimit) as Array<{ path: string; opened_at: number }>

    return rows.map((row) => ({
      path: row.path,
      openedAt: row.opened_at
    }))
  }

  renameNavigationHistory(oldPath: string, newPath: string): void {
    if (oldPath === newPath) {
      return
    }
    const prefix = `${oldPath}/`
    this.runInTransaction(() => {
      const rows = this.db
        .prepare('SELECT id, path FROM navigation_history WHERE path = ? OR substr(path, 1, ?) = ?')
        .all(oldPath, prefix.length, prefix) as Array<{ id: number; path: string }>

      const updateStmt = this.db.prepare('UPDATE navigation_history SET path = ? WHERE id = ?')
      for (const row of rows) {
        const updatedPath =
          row.path === oldPath ? newPath : `${newPath}/${row.path.slice(prefix.length)}`
        updateStmt.run(updatedPath, row.id)
      }
    })
  }

  deleteNavigationHistory(relPath: string): void {
    const prefix = `${relPath}/`
    this.db
      .prepare('DELETE FROM navigation_history WHERE path = ? OR substr(path, 1, ?) = ?')
      .run(relPath, prefix.length, prefix)
  }

  // --- session_meta ---

  listSessionMeta(): PiSessionSummary[] {
    const rows = this.db
      .prepare(
        `SELECT session_id, session_file, title, created_at, updated_at, last_user_message_at, message_count, provider, model_id, thinking_level, unread
         FROM session_meta
         ORDER BY COALESCE(last_user_message_at, created_at) DESC, created_at DESC`
      )
      .all() as Array<{
      session_id: string
      session_file: string
      title: string
      created_at: number
      updated_at: number
      last_user_message_at: number | null
      message_count: number
      provider: string | null
      model_id: string | null
      thinking_level: string
      unread: number
    }>

    return rows.map((row) => ({
      id: row.session_id,
      sessionFile: row.session_file,
      title: row.title,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastUserMessageAt: row.last_user_message_at ?? null,
      messageCount: row.message_count,
      provider: row.provider,
      modelId: row.model_id,
      thinkingLevel: VALID_THINKING_LEVELS.has(row.thinking_level as PiThinkingLevel)
        ? (row.thinking_level as PiThinkingLevel)
        : DEFAULT_THINKING_LEVEL,
      status: row.unread ? 'unread' : 'idle'
    }))
  }

  getSessionMeta(sessionId: string): PiSessionSummary | null {
    const row = this.db
      .prepare(
        `SELECT session_id, session_file, title, created_at, updated_at, last_user_message_at, message_count, provider, model_id, thinking_level, unread
         FROM session_meta
         WHERE session_id = ?`
      )
      .get(sessionId) as
      | {
          session_id: string
          session_file: string
          title: string
          created_at: number
          updated_at: number
          last_user_message_at: number | null
          message_count: number
          provider: string | null
          model_id: string | null
          thinking_level: string
          unread: number
        }
      | undefined

    if (!row) {
      return null
    }

    return {
      id: row.session_id,
      sessionFile: row.session_file,
      title: row.title,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastUserMessageAt: row.last_user_message_at ?? null,
      messageCount: row.message_count,
      provider: row.provider,
      modelId: row.model_id,
      thinkingLevel: VALID_THINKING_LEVELS.has(row.thinking_level as PiThinkingLevel)
        ? (row.thinking_level as PiThinkingLevel)
        : DEFAULT_THINKING_LEVEL,
      status: row.unread ? 'unread' : 'idle'
    }
  }

  upsertSessionMeta(meta: SessionMetaInput): void {
    const thinkingLevel = VALID_THINKING_LEVELS.has(meta.thinkingLevel)
      ? meta.thinkingLevel
      : DEFAULT_THINKING_LEVEL
    const messageCount =
      meta.messageCount !== undefined && Number.isFinite(meta.messageCount)
        ? Math.max(0, Math.trunc(meta.messageCount))
        : 0
    const lastUserMessageAt =
      meta.lastUserMessageAt !== undefined &&
      meta.lastUserMessageAt !== null &&
      Number.isFinite(meta.lastUserMessageAt)
        ? Math.trunc(meta.lastUserMessageAt)
        : null
    const unread = meta.status === 'unread' ? 1 : 0

    this.db
      .prepare(
        `INSERT INTO session_meta (
           session_id, session_file, title, created_at, updated_at, last_user_message_at, message_count, provider, model_id, thinking_level, unread
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           session_file = excluded.session_file,
           title = excluded.title,
           created_at = excluded.created_at,
           updated_at = excluded.updated_at,
           last_user_message_at = excluded.last_user_message_at,
           message_count = excluded.message_count,
           provider = excluded.provider,
           model_id = excluded.model_id,
           thinking_level = excluded.thinking_level,
           unread = excluded.unread`
      )
      .run(
        meta.id,
        meta.sessionFile,
        meta.title,
        meta.createdAt,
        meta.updatedAt,
        lastUserMessageAt,
        messageCount,
        meta.provider,
        meta.modelId,
        thinkingLevel,
        unread
      )
  }

  deleteSessionMeta(sessionId: string): boolean {
    const result = this.db.prepare('DELETE FROM session_meta WHERE session_id = ?').run(sessionId)
    return Number(result.changes) > 0
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.db.close()
  }
}
