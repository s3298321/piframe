import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_VAULT_SETTINGS } from '../../src/shared/types'
import { VaultDatabase } from '../../src/main/vault'

describe('vault/db (VaultDatabase)', () => {
  let vaultDir: string
  let db: VaultDatabase

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-db-'))
    db = new VaultDatabase(vaultDir)
  })

  afterEach(() => {
    db.close()
    rmSync(vaultDir, { recursive: true, force: true })
  })

  it('initializes <vault>/.piframe/piframe.db with default settings and empty context allowlist', () => {
    expect(existsSync(path.join(vaultDir, '.piframe', 'piframe.db'))).toBe(true)
    expect(db.getSettings()).toEqual(DEFAULT_VAULT_SETTINGS)
    expect(db.listContextEntries()).toEqual([])
    expect(db.getNavigationHistory()).toEqual([])
    expect(db.listSessionMeta()).toEqual([])
  })

  it('persists partial settings updates across database reopen', () => {
    const updated = db.updateSettings({
      assetsDir: 'attachments',
      theme: 'panda',
      textScale: 1.25,
      chatOpen: true,
      sketch: { width: 640, height: 480, shortcut: 'Mod-k' },
      defaultProvider: 'anthropic',
      defaultModel: 'claude-sonnet-4-5',
      defaultThinkingLevel: 'high',
      titleProvider: 'openai',
      titleModel: 'gpt-4o-mini',
      titleThinkingLevel: 'minimal',
      activeFilePath: 'notes/welcome.md'
    })

    expect(updated.assetsDir).toBe('attachments')
    expect(updated.theme).toBe('panda')
    expect(updated.textScale).toBe(1.25)
    expect(updated.chatOpen).toBe(true)
    expect(updated.sketch).toEqual({ width: 640, height: 480, shortcut: 'Mod-k' })
    expect(updated.defaultProvider).toBe('anthropic')
    expect(updated.defaultModel).toBe('claude-sonnet-4-5')
    expect(updated.defaultThinkingLevel).toBe('high')
    expect(updated.titleProvider).toBe('openai')
    expect(updated.titleModel).toBe('gpt-4o-mini')
    expect(updated.titleThinkingLevel).toBe('minimal')
    expect(updated.activeFilePath).toBe('notes/welcome.md')

    db.close()
    db = new VaultDatabase(vaultDir)

    const reloaded = db.getSettings()
    expect(reloaded).toEqual(updated)
  })

  it('rejects invalid assetsDir updates pointing outside vault or into .piframe', () => {
    expect(() => db.updateSettings({ assetsDir: '../outside' })).toThrow()
    expect(() => db.updateSettings({ assetsDir: '.piframe/assets' })).toThrow()
    expect(db.getSettings().assetsDir).toBe('.assets')
  })

  it('handles context_entries CRUD, prefix deletion (including SQL wildcard chars), and renames', () => {
    db.upsertContextEntry('docs_100%', 'folder', 1000)
    db.upsertContextEntry('docs_100%/a.md', 'file', 1001)
    db.upsertContextEntry('docsX1000/b.md', 'file', 1002)

    expect(db.listContextEntries()).toHaveLength(3)

    // Delete prefix `docs_100%` must NOT affect `docsX1000/b.md` despite `_` and `%`!
    const deletedCount = db.deleteContextEntriesWithPrefix('docs_100%', false)
    expect(deletedCount).toBe(1)
    expect(db.getContextEntry('docs_100%')).not.toBeNull()
    expect(db.getContextEntry('docs_100%/a.md')).toBeNull()
    expect(db.getContextEntry('docsX1000/b.md')).not.toBeNull()

    // Rename folder and descendants.
    db.upsertContextEntry('folder/sub/note.md', 'file', 2000)
    db.upsertContextEntry('folder', 'folder', 2001)
    db.renameContextEntries('folder', 'renamed')

    expect(db.getContextEntry('folder')).toBeNull()
    expect(db.getContextEntry('folder/sub/note.md')).toBeNull()
    expect(db.getContextEntry('renamed')).toEqual({ path: 'renamed', kind: 'folder', addedAt: 2001 })
    expect(db.getContextEntry('renamed/sub/note.md')).toEqual({
      path: 'renamed/sub/note.md',
      kind: 'file',
      addedAt: 2000
    })
  })

  it('records navigation history, deduplicates consecutive repeats, prunes at 200, and tracks renames', () => {
    db.recordNavigation('a.md', 100)
    db.recordNavigation('a.md', 200) // consecutive repeat updates timestamp
    db.recordNavigation('b.md', 300)
    db.recordNavigation('a.md', 400) // revisiting after b.md adds new entry

    expect(db.getNavigationHistory(10)).toEqual([
      { path: 'a.md', openedAt: 400 },
      { path: 'b.md', openedAt: 300 },
      { path: 'a.md', openedAt: 200 }
    ])

    db.renameNavigationHistory('a.md', 'alpha.md')
    expect(db.getNavigationHistory(10).map((r) => r.path)).toEqual(['alpha.md', 'b.md', 'alpha.md'])

    db.deleteNavigationHistory('b.md')
    expect(db.getNavigationHistory(10).map((r) => r.path)).toEqual(['alpha.md', 'alpha.md'])

    // Verify pruning at 200 rows.
    for (let i = 0; i < 250; i += 1) {
      db.recordNavigation(`file-${i}.md`, 1000 + i)
    }
    const all = db.getNavigationHistory(200)
    expect(all).toHaveLength(200)
    expect(all[0]!.path).toBe('file-249.md')
    expect(all[199]!.path).toBe('file-50.md')
  })

  it('supports full CRUD for session_meta ordered by last_user_message_at (fallback created_at) DESC', () => {
    db.upsertSessionMeta({
      id: 'sess-1',
      sessionFile: '/vault/.piframe/sessions/sess-1.jsonl',
      title: 'First chat',
      createdAt: 1000,
      updatedAt: 1500,
      lastUserMessageAt: 1200,
      messageCount: 4,
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      thinkingLevel: 'medium',
      status: 'unread'
    })
    db.upsertSessionMeta({
      id: 'sess-2',
      sessionFile: '/vault/.piframe/sessions/sess-2.jsonl',
      title: 'Second chat',
      createdAt: 2000,
      updatedAt: 2500,
      lastUserMessageAt: 2400,
      messageCount: 2,
      provider: 'openai',
      modelId: 'gpt-5',
      thinkingLevel: 'high',
      status: 'idle'
    })
    db.upsertSessionMeta({
      id: 'sess-empty',
      sessionFile: '/vault/.piframe/sessions/sess-empty.jsonl',
      title: 'Empty chat',
      createdAt: 1800,
      updatedAt: 1800,
      lastUserMessageAt: null,
      messageCount: 0,
      provider: null,
      modelId: null,
      thinkingLevel: 'medium',
      status: 'idle'
    })

    const listed = db.listSessionMeta()
    expect(listed.map((s) => s.id)).toEqual(['sess-2', 'sess-empty', 'sess-1'])
    expect(listed.map((s) => s.messageCount)).toEqual([2, 0, 4])
    expect(db.getSessionMeta('sess-1')?.title).toBe('First chat')
    expect(db.getSessionMeta('sess-1')?.messageCount).toBe(4)
    expect(db.getSessionMeta('sess-1')?.lastUserMessageAt).toBe(1200)
    expect(db.getSessionMeta('sess-1')?.status).toBe('unread')
    expect(db.getSessionMeta('sess-empty')?.lastUserMessageAt).toBeNull()

    // Updating updatedAt (e.g. rename) without changing lastUserMessageAt must not move sess-1 ahead of sess-2.
    db.upsertSessionMeta({
      id: 'sess-1',
      sessionFile: '/vault/.piframe/sessions/sess-1.jsonl',
      title: 'Renamed first chat',
      createdAt: 1000,
      updatedAt: 9000,
      lastUserMessageAt: 1200,
      messageCount: 6,
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      thinkingLevel: 'xhigh',
      status: 'unread'
    })
    expect(db.listSessionMeta().map((s) => s.id)).toEqual(['sess-2', 'sess-empty', 'sess-1'])
    expect(db.getSessionMeta('sess-1')?.thinkingLevel).toBe('xhigh')
    expect(db.getSessionMeta('sess-1')?.messageCount).toBe(6)
    expect(db.getSessionMeta('sess-1')?.status).toBe('unread')

    // Advancing lastUserMessageAt moves sess-1 to the top.
    db.upsertSessionMeta({
      id: 'sess-1',
      sessionFile: '/vault/.piframe/sessions/sess-1.jsonl',
      title: 'Renamed first chat',
      createdAt: 1000,
      updatedAt: 9500,
      lastUserMessageAt: 5000,
      messageCount: 7,
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      thinkingLevel: 'xhigh',
      status: 'idle'
    })
    expect(db.listSessionMeta().map((s) => s.id)).toEqual(['sess-1', 'sess-2', 'sess-empty'])

    // Persists across database reopen.
    db.close()
    db = new VaultDatabase(vaultDir)
    expect(db.getSessionMeta('sess-1')?.messageCount).toBe(7)
    expect(db.getSessionMeta('sess-1')?.lastUserMessageAt).toBe(5000)
    expect(db.getSessionMeta('sess-1')?.status).toBe('idle')
    expect(db.getSessionMeta('sess-2')?.messageCount).toBe(2)

    expect(db.deleteSessionMeta('sess-2')).toBe(true)
    expect(db.deleteSessionMeta('nonexistent')).toBe(false)
    expect(db.listSessionMeta()).toHaveLength(2)
  })

  it('migrates legacy session_meta tables missing message_count, last_user_message_at, and unread', () => {
    const legacyVault = mkdtempSync(path.join(os.tmpdir(), 'piframe-legacy-db-'))
    const piframeDir = path.join(legacyVault, '.piframe')
    mkdirSync(piframeDir, { recursive: true })
    const legacyDbPath = path.join(piframeDir, 'piframe.db')

    const raw = new DatabaseSync(legacyDbPath)
    raw.exec(`
      CREATE TABLE session_meta (
        session_id TEXT PRIMARY KEY,
        session_file TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        provider TEXT,
        model_id TEXT,
        thinking_level TEXT NOT NULL
      );
      INSERT INTO session_meta (
        session_id, session_file, title, created_at, updated_at, provider, model_id, thinking_level
      ) VALUES (
        'legacy-1', '/vault/.piframe/sessions/legacy-1.jsonl', 'Legacy Chat', 1000, 2000, 'openai', 'gpt-5', 'medium'
      );
    `)
    raw.close()

    const migrated = new VaultDatabase(legacyVault)
    try {
      const existing = migrated.getSessionMeta('legacy-1')
      expect(existing).not.toBeNull()
      expect(existing?.messageCount).toBe(0)
      expect(existing?.lastUserMessageAt).toBeNull()
      expect(existing?.status).toBe('idle')

      migrated.upsertSessionMeta({
        ...existing!,
        messageCount: 5,
        lastUserMessageAt: 1950,
        status: 'unread'
      })
      const updated = migrated.getSessionMeta('legacy-1')
      expect(updated?.messageCount).toBe(5)
      expect(updated?.lastUserMessageAt).toBe(1950)
      expect(updated?.status).toBe('unread')
    } finally {
      migrated.close()
      rmSync(legacyVault, { recursive: true, force: true })
    }
  })
})
