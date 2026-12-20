/**
 * Per-vault SQLite persistence backed by Node's native `node:sqlite` (`DatabaseSync`).
 * Stores vault settings, explicit AI context allowlist entries, navigation history,
 * and per-vault `pi` chat session metadata under `<vault>/.piframe/piframe.db`.
 */

import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  DEFAULT_SYSTEM_PROMPTS,
  normalizeSystemPrompts,
  validateSystemPrompts
} from '../../shared/prompts'
import {
  DEFAULT_SKETCH_SETTINGS,
  DEFAULT_VAULT_SETTINGS,
  type ContextScopeEntry,
  type DictationModel,
  type PiSessionStatus,
  type PiSessionSummary,
  type PiThinkingLevel,
  type SketchSettings,
  type TextLayout,
  type ThemeId,
  type VaultSettings
} from '../../shared/types'
import { normalizeAssetsDir, normalizeRelPath, PIFRAME_DIR } from './paths'

const MAX_NAVIGATION_HISTORY = 200

const VALID_THEMES = new Set<ThemeId>(['bond', 'panda', 'system'])
const VALID_TEXT_LAYOUTS = new Set<TextLayout>(['thin', 'wide'])
const VALID_THINKING_LEVELS = new Set<PiThinkingLevel>([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh'
])
const VALID_DICTATION_MODELS = new Set<DictationModel>([
  'gpt-live-transcribe',
  'gpt-realtime-whisper'
])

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

export interface StoredVenvRecord {
  path: string
  name: string
  pythonVersion: string
  createdAt: number
  lastUsedAt: number
}

export interface UpsertVenvInput {
  path: string
  name: string
  pythonVersion: string
  createdAt?: number
  lastUsedAt?: number
}

function defaultVaultSettings(): VaultSettings {
  return {
    ...DEFAULT_VAULT_SETTINGS,
    sketch: { ...DEFAULT_SKETCH_SETTINGS },
    systemPrompts: { ...DEFAULT_SYSTEM_PROMPTS }
  }
}

function sanitizeSketchSettings(raw: unknown, base: SketchSettings): SketchSettings {
  if (typeof raw !== 'object' || raw === null) {
    return { ...base }
  }
  const obj = raw as Record<string, unknown>
  const width =
    typeof obj.width === 'number' && Number.isInteger(obj.width) && obj.width >= 96 && obj.width <= 4096
      ? obj.width
      : base.width
  const height =
    typeof obj.height === 'number' &&
    Number.isInteger(obj.height) &&
    obj.height >= 96 &&
    obj.height <= 4096
      ? obj.height
      : base.height
  const shortcut =
    typeof obj.shortcut === 'string' && obj.shortcut.trim().length > 0 ? obj.shortcut.trim() : base.shortcut
  return { width, height, shortcut }
}

function applySettingValue(target: VaultSettings, key: string, value: unknown): void {
  switch (key) {
    case 'assetsDir':
      if (typeof value === 'string') {
        try {
          target.assetsDir = normalizeAssetsDir(value)
        } catch {
          // Ignore invalid stored assetsDir and preserve default/previous value.
        }
      }
      break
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
    case 'textLayout':
      if (typeof value === 'string' && VALID_TEXT_LAYOUTS.has(value as TextLayout)) {
        target.textLayout = value as TextLayout
      }
      break
    case 'showLineNumbers':
      if (typeof value === 'boolean') {
        target.showLineNumbers = value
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
    case 'sketch':
      target.sketch = sanitizeSketchSettings(value, target.sketch)
      break
    case 'defaultProvider':
      if (value === null || typeof value === 'string') {
        target.defaultProvider = value
      }
      break
    case 'defaultModel':
      if (value === null || typeof value === 'string') {
        target.defaultModel = value
      }
      break
    case 'defaultThinkingLevel':
      if (typeof value === 'string' && VALID_THINKING_LEVELS.has(value as PiThinkingLevel)) {
        target.defaultThinkingLevel = value as PiThinkingLevel
      }
      break
    case 'titleProvider':
      if (value === null || typeof value === 'string') {
        target.titleProvider = value
      }
      break
    case 'titleModel':
      if (value === null || typeof value === 'string') {
        target.titleModel = value
      }
      break
    case 'titleThinkingLevel':
      if (typeof value === 'string' && VALID_THINKING_LEVELS.has(value as PiThinkingLevel)) {
        target.titleThinkingLevel = value as PiThinkingLevel
      }
      break
    case 'voiceProvider':
      if (value === null || typeof value === 'string') {
        target.voiceProvider = value
      }
      break
    case 'voiceModel':
      if (value === null || typeof value === 'string') {
        target.voiceModel = value
      }
      break
    case 'voiceId':
      if (value === null || typeof value === 'string') {
        target.voiceId = value
      }
      break
    case 'dictationModel':
      if (typeof value === 'string' && VALID_DICTATION_MODELS.has(value as DictationModel)) {
        target.dictationModel = value as DictationModel
      }
      break
    case 'systemPrompts':
      target.systemPrompts = normalizeSystemPrompts(value, target.systemPrompts)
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

      CREATE TABLE IF NOT EXISTS context_entries (
        path TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK(kind IN ('file','folder')),
        added_at INTEGER NOT NULL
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

      CREATE TABLE IF NOT EXISTS python_venvs (
        path TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        python_version TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS notebook_venvs (
        notebook_path TEXT PRIMARY KEY,
        venv_path TEXT NOT NULL REFERENCES python_venvs(path) ON DELETE CASCADE,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_notebook_venvs_venv_path
        ON notebook_venvs (venv_path);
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

  /** Runs a synchronous callback inside an explicit SQLite transaction. */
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

  /** Returns the full VaultSettings, filling any missing keys from DEFAULT_VAULT_SETTINGS. */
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

  /** Merges a partial settings patch into SQLite and returns the updated VaultSettings. */
  updateSettings(patch: Partial<VaultSettings>): VaultSettings {
    const current = this.getSettings()
    const next: VaultSettings = {
      ...current,
      sketch: { ...current.sketch },
      systemPrompts: { ...current.systemPrompts }
    }

    const keysToWrite: Array<keyof VaultSettings> = []

    for (const [rawKey, rawValue] of Object.entries(patch)) {
      if (rawValue === undefined) {
        continue
      }
      const key = rawKey as keyof VaultSettings
      if (key === 'assetsDir' && typeof rawValue === 'string') {
        // Validate explicitly on write so invalid paths fail fast.
        next.assetsDir = normalizeAssetsDir(rawValue)
        keysToWrite.push('assetsDir')
        continue
      }
      if (key === 'sketch' && typeof rawValue === 'object' && rawValue !== null) {
        next.sketch = sanitizeSketchSettings(rawValue, next.sketch)
        keysToWrite.push('sketch')
        continue
      }
      if (key === 'systemPrompts') {
        next.systemPrompts = validateSystemPrompts(rawValue)
        keysToWrite.push('systemPrompts')
        continue
      }
      applySettingValue(next, key, rawValue)
      keysToWrite.push(key)
    }

    if (keysToWrite.length > 0) {
      const stmt = this.db.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
      this.runInTransaction(() => {
        for (const key of keysToWrite) {
          stmt.run(key, JSON.stringify(next[key]))
        }
      })
    }

    return next
  }

  // --- context_entries ---

  /** Lists all explicitly allowlisted context entries, ordered by path. */
  listContextEntries(): ContextScopeEntry[] {
    const rows = this.db
      .prepare('SELECT path, kind, added_at FROM context_entries ORDER BY path ASC')
      .all() as Array<{ path: string; kind: 'file' | 'folder'; added_at: number }>

    return rows.map((row) => ({
      path: row.path,
      kind: row.kind,
      addedAt: row.added_at
    }))
  }

  /** Returns a single direct context entry by vault-relative POSIX path, or null. */
  getContextEntry(relPath: string): ContextScopeEntry | null {
    const row = this.db
      .prepare('SELECT path, kind, added_at FROM context_entries WHERE path = ?')
      .get(relPath) as { path: string; kind: 'file' | 'folder'; added_at: number } | undefined

    if (!row) {
      return null
    }
    return {
      path: row.path,
      kind: row.kind,
      addedAt: row.added_at
    }
  }

  /** Inserts or updates a direct context entry. */
  upsertContextEntry(relPath: string, kind: 'file' | 'folder', addedAt = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO context_entries (path, kind, added_at)
         VALUES (?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET kind = excluded.kind, added_at = excluded.added_at`
      )
      .run(relPath, kind, addedAt)
  }

  /** Removes a single direct context entry. Returns true if a row was deleted. */
  deleteContextEntry(relPath: string): boolean {
    const result = this.db.prepare('DELETE FROM context_entries WHERE path = ?').run(relPath)
    return Number(result.changes) > 0
  }

  /** Removes `folderPath` (if `includeSelf`) and all descendant entries strictly under `folderPath/`. */
  deleteContextEntriesWithPrefix(folderPath: string, includeSelf = true): number {
    const prefix = `${folderPath}/`
    if (includeSelf) {
      const result = this.db
        .prepare('DELETE FROM context_entries WHERE path = ? OR substr(path, 1, ?) = ?')
        .run(folderPath, prefix.length, prefix)
      return Number(result.changes)
    }
    const result = this.db
      .prepare('DELETE FROM context_entries WHERE substr(path, 1, ?) = ?')
      .run(prefix.length, prefix)
    return Number(result.changes)
  }

  /** Updates context entries when a file or folder is renamed or moved. */
  renameContextEntries(oldPath: string, newPath: string): number {
    if (oldPath === newPath) {
      return 0
    }
    const prefix = `${oldPath}/`
    return this.runInTransaction(() => {
      const rows = this.db
        .prepare(
          'SELECT path, kind, added_at FROM context_entries WHERE path = ? OR substr(path, 1, ?) = ?'
        )
        .all(oldPath, prefix.length, prefix) as Array<{
        path: string
        kind: 'file' | 'folder'
        added_at: number
      }>

      if (rows.length === 0) {
        return 0
      }

      const deleteStmt = this.db.prepare('DELETE FROM context_entries WHERE path = ?')
      const upsertStmt = this.db.prepare(
        `INSERT INTO context_entries (path, kind, added_at)
         VALUES (?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET kind = excluded.kind, added_at = excluded.added_at`
      )

      for (const row of rows) {
        deleteStmt.run(row.path)
      }
      for (const row of rows) {
        const updatedPath =
          row.path === oldPath ? newPath : `${newPath}/${row.path.slice(prefix.length)}`
        upsertStmt.run(updatedPath, row.kind, row.added_at)
      }

      return rows.length
    })
  }

  // --- navigation_history ---

  /** Records a file navigation event and prunes history beyond MAX_NAVIGATION_HISTORY. */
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

  /** Returns recent navigation records ordered most-recent first. */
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

  /** Updates navigation history paths after a rename or move. */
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

  /** Deletes navigation history rows referencing a deleted file or folder subtree. */
  deleteNavigationHistory(relPath: string): void {
    const prefix = `${relPath}/`
    this.db
      .prepare('DELETE FROM navigation_history WHERE path = ? OR substr(path, 1, ?) = ?')
      .run(relPath, prefix.length, prefix)
  }

  // --- session_meta ---

  /** Lists all stored chat session metadata ordered by most recent user message (fallback created_at). */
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
        : DEFAULT_VAULT_SETTINGS.defaultThinkingLevel,
      status: row.unread ? 'unread' : 'idle'
    }))
  }

  /** Returns stored metadata for a single chat session, or null. */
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
        : DEFAULT_VAULT_SETTINGS.defaultThinkingLevel,
      status: row.unread ? 'unread' : 'idle'
    }
  }

  /** Inserts or updates metadata for a chat session. */
  upsertSessionMeta(meta: SessionMetaInput): void {
    const thinkingLevel = VALID_THINKING_LEVELS.has(meta.thinkingLevel)
      ? meta.thinkingLevel
      : DEFAULT_VAULT_SETTINGS.defaultThinkingLevel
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

  /** Deletes metadata for a chat session. Returns true if deleted. */
  deleteSessionMeta(sessionId: string): boolean {
    const result = this.db.prepare('DELETE FROM session_meta WHERE session_id = ?').run(sessionId)
    return Number(result.changes) > 0
  }

  // --- python_venvs & notebook_venvs ---

  /** Lists all registered Python virtual environments ordered by most recently used. */
  listVenvs(): StoredVenvRecord[] {
    const rows = this.db
      .prepare(
        `SELECT path, name, python_version, created_at, last_used_at
         FROM python_venvs
         ORDER BY last_used_at DESC, created_at DESC, path ASC`
      )
      .all() as Array<{
      path: string
      name: string
      python_version: string
      created_at: number
      last_used_at: number
    }>

    return rows.map((row) => ({
      path: row.path,
      name: row.name,
      pythonVersion: row.python_version,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at
    }))
  }

  /** Returns a single registered Python virtual environment by absolute path, or null. */
  getVenv(venvPath: string): StoredVenvRecord | null {
    const row = this.db
      .prepare(
        `SELECT path, name, python_version, created_at, last_used_at
         FROM python_venvs
         WHERE path = ?`
      )
      .get(venvPath) as
      | {
          path: string
          name: string
          python_version: string
          created_at: number
          last_used_at: number
        }
      | undefined

    if (!row) {
      return null
    }
    return {
      path: row.path,
      name: row.name,
      pythonVersion: row.python_version,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at
    }
  }

  /** Registers or updates a Python virtual environment, preserving original `createdAt` on conflict. */
  upsertVenv(input: UpsertVenvInput): StoredVenvRecord {
    const now = Date.now()
    const createdAt = input.createdAt ?? now
    const lastUsedAt = input.lastUsedAt ?? now

    this.db
      .prepare(
        `INSERT INTO python_venvs (path, name, python_version, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET
           name = excluded.name,
           python_version = excluded.python_version,
           last_used_at = excluded.last_used_at`
      )
      .run(input.path, input.name, input.pythonVersion, createdAt, lastUsedAt)

    return this.getVenv(input.path)!
  }

  /** Updates `last_used_at` for a registered Python virtual environment. Returns true if updated. */
  touchVenv(venvPath: string, at = Date.now()): boolean {
    const result = this.db
      .prepare('UPDATE python_venvs SET last_used_at = ? WHERE path = ?')
      .run(at, venvPath)
    return Number(result.changes) > 0
  }

  /** Deletes a registered Python virtual environment and cascades to bound notebooks. */
  deleteVenv(venvPath: string): boolean {
    const result = this.db.prepare('DELETE FROM python_venvs WHERE path = ?').run(venvPath)
    return Number(result.changes) > 0
  }

  /** Returns the venv path bound to a vault-relative notebook path, or null if unbound. */
  getNotebookVenv(notebookPath: string): string | null {
    const normalized = normalizeRelPath(notebookPath)
    const row = this.db
      .prepare('SELECT venv_path FROM notebook_venvs WHERE notebook_path = ?')
      .get(normalized) as { venv_path: string } | undefined
    return row ? row.venv_path : null
  }

  /** Binds a notebook to a registered venv (and touches `last_used_at`), or unbinds when `venvPath` is null. */
  setNotebookVenv(notebookPath: string, venvPath: string | null, at = Date.now()): void {
    const normalized = normalizeRelPath(notebookPath)
    if (venvPath === null) {
      this.db.prepare('DELETE FROM notebook_venvs WHERE notebook_path = ?').run(normalized)
      return
    }
    this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO notebook_venvs (notebook_path, venv_path, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(notebook_path) DO UPDATE SET
             venv_path = excluded.venv_path,
             updated_at = excluded.updated_at`
        )
        .run(normalized, venvPath, at)
      this.db.prepare('UPDATE python_venvs SET last_used_at = ? WHERE path = ?').run(at, venvPath)
    })
  }

  /** Updates notebook venv bindings when a notebook file or ancestor folder is renamed or moved. */
  renameNotebookVenvPrefix(oldPrefix: string, newPrefix: string): number {
    const oldNorm = normalizeRelPath(oldPrefix)
    const newNorm = normalizeRelPath(newPrefix)
    if (oldNorm === newNorm) {
      return 0
    }
    const slashPrefix = `${oldNorm}/`
    return this.runInTransaction(() => {
      const rows = this.db
        .prepare(
          `SELECT notebook_path, venv_path, updated_at
           FROM notebook_venvs
           WHERE notebook_path = ? OR substr(notebook_path, 1, ?) = ?`
        )
        .all(oldNorm, slashPrefix.length, slashPrefix) as Array<{
        notebook_path: string
        venv_path: string
        updated_at: number
      }>

      if (rows.length === 0) {
        return 0
      }

      const deleteStmt = this.db.prepare('DELETE FROM notebook_venvs WHERE notebook_path = ?')
      const upsertStmt = this.db.prepare(
        `INSERT INTO notebook_venvs (notebook_path, venv_path, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(notebook_path) DO UPDATE SET
           venv_path = excluded.venv_path,
           updated_at = excluded.updated_at`
      )

      for (const row of rows) {
        deleteStmt.run(row.notebook_path)
      }
      for (const row of rows) {
        const updatedPath =
          row.notebook_path === oldNorm
            ? newNorm
            : `${newNorm}/${row.notebook_path.slice(slashPrefix.length)}`
        upsertStmt.run(updatedPath, row.venv_path, row.updated_at)
      }

      return rows.length
    })
  }

  /** Deletes notebook venv bindings for a deleted notebook file or folder subtree. */
  deleteNotebookVenvPrefix(prefix: string): number {
    const normalized = normalizeRelPath(prefix)
    const slashPrefix = `${normalized}/`
    const result = this.db
      .prepare(
        'DELETE FROM notebook_venvs WHERE notebook_path = ? OR substr(notebook_path, 1, ?) = ?'
      )
      .run(normalized, slashPrefix.length, slashPrefix)
    return Number(result.changes)
  }

  /** Closes the underlying SQLite connection safely (idempotent). */
  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.db.close()
  }
}
