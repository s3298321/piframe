import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_VAULT_SETTINGS } from '../../src/shared/types'
import { VaultDatabase, VaultManager } from '../../src/main/vault'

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

  it('initializes <vault>/.piframe/piframe.db with default settings', () => {
    expect(existsSync(path.join(vaultDir, '.piframe', 'piframe.db'))).toBe(true)
    expect(db.getSettings()).toEqual(DEFAULT_VAULT_SETTINGS)
    expect(db.getNavigationHistory()).toEqual([])
    expect(db.listSessionMeta()).toEqual([])
  })

  it('persists partial settings updates across database reopen', () => {
    const updated = db.updateSettings({
      theme: 'panda',
      textScale: 1.25,
      chatOpen: true,
      activeFilePath: 'notes/welcome.md',
      activeWorkspaceId: 'courses',
      hiddenRibbonWorkspaces: ['opencourse:courses', '  ', 'opencourse:courses', 'notes-ext:graph'],
      showHiddenFiles: true,
      expandedFolders: ['notes', './notes/sub/', 'notes', '../escape', ''],
      fileHandlerOverrides: {
        '.CSV': 'piframe-text-editor:text-editor',
        extensionless: 'my-ext:plain',
        '': 'ignored:empty'
      },
      threadTitleGeneration: {
        enabled: true,
        provider: 'anthropic',
        modelId: 'claude-haiku-4-5',
        thinkingLevel: 'low'
      },
      voiceProvider: 'google',
      voiceModel: 'gemini-live-duplex-1',
      voiceId: 'Aoede',
      dictationProvider: 'groq',
      dictationModel: 'whisper-large-v3-turbo'
    })

    expect(updated.theme).toBe('panda')
    expect(updated.textScale).toBe(1.25)
    expect(updated.chatOpen).toBe(true)
    expect(updated.activeFilePath).toBe('notes/welcome.md')
    expect(updated.activeWorkspaceId).toBe('courses')
    expect(updated.hiddenRibbonWorkspaces).toEqual(['opencourse:courses', 'notes-ext:graph'])
    expect(updated.showHiddenFiles).toBe(true)
    expect(updated.expandedFolders).toEqual(['notes', 'notes/sub'])
    expect(updated.fileHandlerOverrides).toEqual({
      '.csv': 'piframe-text-editor:text-editor',
      extensionless: 'my-ext:plain'
    })
    expect(updated.threadTitleGeneration).toEqual({
      enabled: true,
      provider: 'anthropic',
      modelId: 'claude-haiku-4-5',
      thinkingLevel: 'low'
    })
    expect(updated.voiceProvider).toBe('google')
    expect(updated.voiceModel).toBe('gemini-live-duplex-1')
    expect(updated.voiceId).toBe('Aoede')
    expect(updated.dictationProvider).toBe('groq')
    expect(updated.dictationModel).toBe('whisper-large-v3-turbo')

    db.close()
    db = new VaultDatabase(vaultDir)

    const reloaded = db.getSettings()
    expect(reloaded).toEqual(updated)
  })

  it('remaps and prunes expandedFolders on folder rename, move, and delete via VaultManager', () => {
    db.close()
    const vm = new VaultManager()
    try {
      vm.open(vaultDir)
      vm.createFolder('', 'docs')
      vm.createFolder('docs', 'nested')
      vm.createFolder('', 'archive')
      vm.updateSettings({ expandedFolders: ['docs', 'docs/nested', 'archive'] })

      vm.rename('docs', 'guides')
      expect(vm.getSettings().expandedFolders).toEqual(['guides', 'guides/nested', 'archive'])

      vm.move('guides', 'archive')
      expect(vm.getSettings().expandedFolders).toEqual([
        'archive/guides',
        'archive/guides/nested',
        'archive'
      ])

      vm.delete('archive/guides')
      expect(vm.getSettings().expandedFolders).toEqual(['archive'])
    } finally {
      vm.close()
      db = new VaultDatabase(vaultDir)
    }
  })

  it('ignores unknown setting keys instead of binding undefined to SQLite', () => {
    const result = db.updateSettings({
      theme: 'panda',
      unknownFutureKey: 'ignored'
    } as Partial<typeof DEFAULT_VAULT_SETTINGS>)
    expect(result.theme).toBe('panda')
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
