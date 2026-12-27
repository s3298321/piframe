import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_VAULT_SETTINGS, type ResolvedPiframeSettings, type VaultWatchEvent } from '../../src/shared/types'
import {
  getGlobalSettingsPath,
  getRecentVaultsPath,
  getVaultGitignorePath,
  getVaultSettingsPath,
  getVaultStatePath,
  PIFRAME_HOME_ENV,
  PiframeStateStore,
  resolvePiframeHomeDir,
  VaultManager
} from '../../src/main/vault'

describe('vault/piframe-store (PiframeStateStore & VaultManager — C1–C7, H1)', () => {
  let tmpDir: string
  let vaultDir: string
  let vaultDirB: string
  let piframeHomeDir: string
  let store: PiframeStateStore

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-store-'))
    vaultDir = mkdtempSync(path.join(tmpDir, 'vault-a-'))
    vaultDirB = mkdtempSync(path.join(tmpDir, 'vault-b-'))
    piframeHomeDir = path.join(tmpDir, 'piframe-home')
    store = new PiframeStateStore(piframeHomeDir)
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('resolves PIFRAME_HOME env var and constructor override', () => {
    const prev = process.env[PIFRAME_HOME_ENV]
    try {
      const envHome = path.join(tmpDir, 'env-home')
      process.env[PIFRAME_HOME_ENV] = envHome
      expect(resolvePiframeHomeDir()).toBe(path.resolve(envHome))
      expect(resolvePiframeHomeDir(piframeHomeDir)).toBe(path.resolve(piframeHomeDir))
    } finally {
      if (prev === undefined) delete process.env[PIFRAME_HOME_ENV]
      else process.env[PIFRAME_HOME_ENV] = prev
    }
  })

  it('handles no-vault-open state: returns global settings + defaults and rejects vault-scoped writes', () => {
    const initial = store.getMergedSettings(null)
    expect(initial.settings).toEqual(DEFAULT_VAULT_SETTINGS)
    expect(initial.overriddenKeys).toEqual([])

    // Global updates succeed without an open vault.
    const updated = store.updateSettings(null, { theme: 'panda', textScale: 1.15 }, 'global')
    expect(updated.settings.theme).toBe('panda')
    expect(updated.settings.textScale).toBe(1.15)
    expect(existsSync(getGlobalSettingsPath(piframeHomeDir))).toBe(true)

    // Vault-scoped setting writes or UI state writes are rejected without an open vault.
    expect(() => store.updateSettings(null, { theme: 'bond' }, 'vault')).toThrow(/no vault/i)
    expect(() => store.updateSettings(null, { chatOpen: false }, 'global')).toThrow(/no vault/i)
  })

  it('layers defaults <- ~/.piframe/settings.json <- <vault>/.piframe/settings.json with overriddenKeys and reset', () => {
    // 1. Write global preferences
    store.updateSettings(
      vaultDir,
      {
        theme: 'panda',
        textScale: 1.25,
        showHiddenFiles: true,
        hiddenRibbonWorkspaces: ['opencourse:courses', '  ', 'opencourse:courses', 'notes-ext:graph'],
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
      },
      'global'
    )

    expect(existsSync(getGlobalSettingsPath(piframeHomeDir))).toBe(true)
    expect(existsSync(getVaultSettingsPath(vaultDir))).toBe(false)

    // 2. Write vault-scoped overrides only for theme + showHiddenFiles
    const overridden = store.updateSettings(
      vaultDir,
      { theme: 'bond', showHiddenFiles: false },
      'vault'
    )
    expect(overridden.settings.theme).toBe('bond')
    expect(overridden.settings.showHiddenFiles).toBe(false)
    expect(overridden.settings.textScale).toBe(1.25) // inherited from global
    expect(overridden.globalSettings.theme).toBe('panda')
    expect(overridden.overriddenKeys).toEqual(['theme', 'showHiddenFiles'])

    // Vault settings.json contains ONLY overridden keys (partial, committable).
    const rawVaultSettings = JSON.parse(readFileSync(getVaultSettingsPath(vaultDir), 'utf8'))
    expect(rawVaultSettings).toEqual({ theme: 'bond', showHiddenFiles: false })

    // Vault B does NOT inherit Vault A's overrides.
    const vaultB = new PiframeStateStore(piframeHomeDir).getMergedSettings(vaultDirB)
    expect(vaultB.settings.theme).toBe('panda')
    expect(vaultB.settings.showHiddenFiles).toBe(true)
    expect(vaultB.overriddenKeys).toEqual([])

    // 3. Reset a single vault override -> falls back to global
    const afterSingleReset = store.resetVaultOverride(vaultDir, ['theme'])
    expect(afterSingleReset.settings.theme).toBe('panda')
    expect(afterSingleReset.settings.showHiddenFiles).toBe(false)
    expect(afterSingleReset.overriddenKeys).toEqual(['showHiddenFiles'])

    // 4. Reset remaining override -> removes <vault>/.piframe/settings.json cleanly
    const afterAllReset = store.resetVaultOverride(vaultDir, ['showHiddenFiles'])
    expect(afterAllReset.settings.showHiddenFiles).toBe(true)
    expect(afterAllReset.overriddenKeys).toEqual([])
    expect(existsSync(getVaultSettingsPath(vaultDir))).toBe(false)
  })

  it('layers global and vault ribbonWorkspaceOrder with vault overwriting on conflict and sanitizes entries', () => {
    store.updateSettings(
      vaultDir,
      {
        ribbonWorkspaceOrder: [
          '  opencourse:courses ',
          '',
          'files',
          'opencourse:courses',
          'notes-ext:graph'
        ]
      },
      'global'
    )
    const fromGlobal = store.getMergedSettings(vaultDir)
    expect(fromGlobal.settings.ribbonWorkspaceOrder).toEqual([
      'opencourse:courses',
      'files',
      'notes-ext:graph'
    ])
    expect(fromGlobal.overriddenKeys).not.toContain('ribbonWorkspaceOrder')

    const overridden = store.updateSettings(
      vaultDir,
      { ribbonWorkspaceOrder: ['notes-ext:graph', 'files'] },
      'vault'
    )
    expect(overridden.settings.ribbonWorkspaceOrder).toEqual(['notes-ext:graph', 'files'])
    expect(overridden.globalSettings.ribbonWorkspaceOrder).toEqual([
      'opencourse:courses',
      'files',
      'notes-ext:graph'
    ])
    expect(overridden.overriddenKeys).toContain('ribbonWorkspaceOrder')

    const vaultB = new PiframeStateStore(piframeHomeDir).getMergedSettings(vaultDirB)
    expect(vaultB.settings.ribbonWorkspaceOrder).toEqual([
      'opencourse:courses',
      'files',
      'notes-ext:graph'
    ])

    const reset = store.resetVaultOverride(vaultDir, ['ribbonWorkspaceOrder'])
    expect(reset.settings.ribbonWorkspaceOrder).toEqual([
      'opencourse:courses',
      'files',
      'notes-ext:graph'
    ])
  })

  it('creates <vault>/.piframe/.gitignore once with state.json, never overwrites user edits, and writes only .piframe/ in vault', () => {
    // Only state.json is written on layout changes (not settings.json).
    store.updateSettings(
      vaultDir,
      {
        chatOpen: false,
        chatWidth: 510,
        sidebarWidth: 280,
        activeFilePath: 'notes/welcome.md',
        activeWorkspaceId: 'courses',
        expandedFolders: ['notes', './notes/sub/', 'notes', '../escape', '']
      },
      'global'
    )

    expect(existsSync(getVaultStatePath(vaultDir))).toBe(true)
    expect(existsSync(getVaultSettingsPath(vaultDir))).toBe(false)
    const gitignorePath = getVaultGitignorePath(vaultDir)
    expect(existsSync(gitignorePath)).toBe(true)
    expect(readFileSync(gitignorePath, 'utf8')).toBe('state.json\n')

    // Only `.piframe` was created at vault root.
    expect(readdirSync(vaultDir)).toEqual(['.piframe'])

    // User edits .gitignore -> subsequent writes MUST NOT overwrite it.
    writeFileSync(gitignorePath, 'state.json\n# custom user rule\n*.bak\n', 'utf8')
    store.recordNavigation(vaultDir, 'notes/second.md', 500)
    store.updateSettings(vaultDir, { theme: 'panda' }, 'vault')
    expect(readFileSync(gitignorePath, 'utf8')).toBe('state.json\n# custom user rule\n*.bak\n')

    // Reopening from a fresh store instance reads persisted state + overrides.
    const fresh = new PiframeStateStore(piframeHomeDir)
    const reloaded = fresh.getMergedSettings(vaultDir)
    expect(reloaded.settings.chatOpen).toBe(false)
    expect(reloaded.settings.chatWidth).toBe(510)
    expect(reloaded.settings.activeFilePath).toBe('notes/welcome.md')
    expect(reloaded.settings.expandedFolders).toEqual(['notes', 'notes/sub'])
    expect(reloaded.settings.theme).toBe('panda')
    expect(reloaded.overriddenKeys).toEqual(['theme'])
  })

  it('sanitizes whitespace-only voice/dictation strings to null and invalid activeFilePath to null (H1)', () => {
    store.updateSettings(
      vaultDir,
      {
        voiceProvider: 'openai',
        voiceModel: 'gpt-4o-realtime',
        voiceId: 'alloy',
        dictationProvider: 'groq',
        dictationModel: 'whisper-large-v3',
        activeFilePath: 'notes/ok.md'
      },
      'global'
    )

    const cleared = store.updateSettings(
      vaultDir,
      {
        voiceProvider: '   ',
        voiceModel: '',
        voiceId: '\t\n',
        dictationProvider: '',
        dictationModel: '  ',
        activeFilePath: '../escape.md'
      },
      'global'
    )

    expect(cleared.settings.voiceProvider).toBeNull()
    expect(cleared.settings.voiceModel).toBeNull()
    expect(cleared.settings.voiceId).toBeNull()
    expect(cleared.settings.dictationProvider).toBeNull()
    expect(cleared.settings.dictationModel).toBeNull()
    expect(cleared.settings.activeFilePath).toBeNull()

    // Invalid absolute path on disk is also sanitized to null on load
    writeFileSync(
      getVaultStatePath(vaultDir),
      JSON.stringify({ activeFilePath: '/etc/passwd' }),
      'utf8'
    )
    const fresh = new PiframeStateStore(piframeHomeDir)
    expect(fresh.getWorkspaceState(vaultDir).activeFilePath).toBeNull()
  })

  it('gates provider overrides on current vault trust without losing them', () => {
    const vm = new VaultManager({ piframeHomeDir })
    mkdirSync(path.join(vaultDir, '.piframe'))
    writeFileSync(getVaultSettingsPath(vaultDir), JSON.stringify({
      theme: 'panda', voiceProvider: 'google', dictationModel: 'external',
      threadTitleGeneration: { enabled: true, modelId: 'test', provider: 'other' }
    }))
    try {
      vm.open(vaultDir)
      vm.updateSettings({ voiceProvider: 'openai' })
      expect(vm.getSettings()).toMatchObject({
        theme: 'panda', voiceProvider: 'openai', dictationModel: null,
        threadTitleGeneration: { enabled: false }
      })
      vm.setProjectTrusted(vaultDir, true)
      expect(vm.getSettings().threadTitleGeneration.enabled).toBe(true)
      expect(vm.getSettings().voiceProvider).toBe('google')
      vm.setProjectTrusted(vaultDir, false)
      vm.updateSettings({ textScale: 1.1 }, 'vault')
      expect(vm.getSettings().voiceProvider).toBe('openai')
      expect(vm.getSettings().threadTitleGeneration.enabled).toBe(false)
      expect(JSON.parse(readFileSync(getVaultSettingsPath(vaultDir), 'utf8')).voiceProvider).toBe('google')
    } finally {
      vm.close()
    }
  })

  it('preserves invalid preference files and merges repaired values on retry', () => {
    for (const scope of ['vault', 'global'] as const) {
      const file = scope === 'vault' ? getVaultSettingsPath(vaultDir) : getGlobalSettingsPath(piframeHomeDir)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, '{broken')
      expect(() => store.updateSettings(vaultDir, { theme: 'bond' }, scope)).toThrow(/settings.json/)
      expect(readFileSync(file, 'utf8')).toBe('{broken')
      writeFileSync(file, '{"textScale":1.3}')
      store.updateSettings(vaultDir, { theme: 'panda' }, scope)
      expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ theme: 'panda', textScale: 1.3 })
    }
  })

  it('protects externally broken state after warming the cache and resumes after repair', () => {
    store.updateSettings(vaultDir, { chatWidth: 480 })
    const file = getVaultStatePath(vaultDir)
    writeFileSync(file, '{broken')
    store.setSessionUnread(vaultDir, 'chat', true)
    expect(readFileSync(file, 'utf8')).toBe('{broken')
    expect(store.getMergedSettings(vaultDir).settingsWarnings?.[0]).toContain('state.json')
    writeFileSync(file, '{"chatWidth":490}')
    store.setSessionUnread(vaultDir, 'chat', true)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
      chatWidth: 490, unreadSessionIds: ['chat']
    })
  })

  it('records recent vaults in ~/.piframe/recent-vaults.json and remaps expandedFolders on rename/move/delete', () => {
    const vm = new VaultManager({ piframeHomeDir })
    try {
      vm.open(vaultDir)
      expect(existsSync(getRecentVaultsPath(piframeHomeDir))).toBe(true)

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
    }
  })

  it('ignores .piframe/state.json in the VaultManager watcher and reloads settings when .piframe/settings.json changes externally', async () => {
    mkdirSync(path.join(vaultDir, '.piframe'), { recursive: true })
    writeFileSync(getVaultGitignorePath(vaultDir), 'state.json\n', 'utf8')
    writeFileSync(getVaultStatePath(vaultDir), JSON.stringify({ activeFilePath: null }), 'utf8')
    writeFileSync(path.join(vaultDir, 'note.md'), '# Note\n', 'utf8')

    const vm = new VaultManager({ piframeHomeDir, watchDebounceMs: 30 })
    const watchEvents: VaultWatchEvent[] = []
    const settingsEvents: ResolvedPiframeSettings[] = []
    const unsubWatch = vm.onWatchEvent((e) => watchEvents.push(e))
    const unsubSettings = vm.onSettingsChanged((s) => settingsEvents.push(s))

    try {
      vm.open(vaultDir)
      await new Promise((resolve) => setTimeout(resolve, 100))
      watchEvents.length = 0

      // Writing state.json via setActiveFile / layout update must NOT emit file-tree watch events.
      vm.setActiveFile('note.md')
      vm.updateSettings({ chatWidth: 480 })
      await new Promise((resolve) => setTimeout(resolve, 180))
      expect(watchEvents).toEqual([])

      // External edit to .piframe/settings.json (e.g. git pull) triggers reload & onSettingsChanged.
      writeFileSync(
        getVaultSettingsPath(vaultDir),
        JSON.stringify({ theme: 'panda', textScale: 1.3 }),
        'utf8'
      )

      await vi.waitFor(
        () => {
          expect(settingsEvents.length).toBeGreaterThanOrEqual(1)
        },
        { timeout: 1500 }
      )
      const latest = settingsEvents.at(-1)!
      expect(latest.settings.theme).toBe('panda')
      expect(latest.settings.textScale).toBe(1.3)
      expect(latest.overriddenKeys).toEqual(['theme', 'textScale'])
      expect(vm.getSettings().theme).toBe('panda')
      writeFileSync(getGlobalSettingsPath(piframeHomeDir), '{"showHiddenFiles":true}')
      await vi.waitFor(() => {
        expect(settingsEvents.at(-1)?.settings.showHiddenFiles).toBe(true)
        expect(settingsEvents.at(-1)?.settings.theme).toBe('panda')
      }, { timeout: 1500 })
    } finally {
      unsubWatch()
      unsubSettings()
      vm.close()
    }
  })

  it('records navigation history, deduplicates consecutive repeats, prunes at 200, and tracks renames', () => {
    store.recordNavigation(vaultDir, 'a.md', 100)
    store.recordNavigation(vaultDir, 'a.md', 200)
    store.recordNavigation(vaultDir, 'b.md', 300)
    store.recordNavigation(vaultDir, 'a.md', 400)

    expect(store.getNavigationHistory(vaultDir, 10)).toEqual([
      { path: 'a.md', openedAt: 400 },
      { path: 'b.md', openedAt: 300 },
      { path: 'a.md', openedAt: 200 }
    ])

    store.renameNavigationHistory(vaultDir, 'a.md', 'alpha.md')
    expect(store.getNavigationHistory(vaultDir, 10).map((r) => r.path)).toEqual([
      'alpha.md',
      'b.md',
      'alpha.md'
    ])

    store.deleteNavigationHistory(vaultDir, 'b.md')
    expect(store.getNavigationHistory(vaultDir, 10).map((r) => r.path)).toEqual([
      'alpha.md',
      'alpha.md'
    ])

    for (let i = 0; i < 250; i += 1) {
      store.recordNavigation(vaultDir, `file-${i}.md`, 1000 + i)
    }
    const all = store.getNavigationHistory(vaultDir, 200)
    expect(all).toHaveLength(200)
    expect(all[0]!.path).toBe('file-249.md')
    expect(all[199]!.path).toBe('file-50.md')
  })

  it('persists and prunes unreadSessionIds per workspace across store reloads', () => {
    expect(store.getUnreadSessionIds(vaultDir)).toEqual([])
    store.setSessionUnread(vaultDir, 'sess-1', true)
    store.setSessionUnread(vaultDir, 'sess-2', true)
    store.setSessionUnread(vaultDir, 'sess-1', true)
    expect(store.isSessionUnread(vaultDir, 'sess-1')).toBe(true)
    expect(store.isSessionUnread(vaultDirB, 'sess-1')).toBe(false)

    const reloaded = new PiframeStateStore(piframeHomeDir)
    expect(reloaded.getUnreadSessionIds(vaultDir)).toEqual(['sess-1', 'sess-2'])

    // Prune stale ids without touching valid ones
    expect(reloaded.pruneUnreadSessions(vaultDir, new Set(['sess-1', 'sess-2']))).toBe(false)
    expect(reloaded.pruneUnreadSessions(vaultDir, new Set(['sess-2']))).toBe(true)
    expect(reloaded.getUnreadSessionIds(vaultDir)).toEqual(['sess-2'])
  })

  it('persists per-vault terminalOpen and terminalHeight in state.json and clamps invalid heights', () => {
    const initial = store.getMergedSettings(vaultDir)
    expect(initial.settings.terminalOpen).toBe(false)
    expect(initial.settings.terminalHeight).toBe(260)

    const updated = store.updateSettings(vaultDir, { terminalOpen: true, terminalHeight: 340 })
    expect(updated.settings.terminalOpen).toBe(true)
    expect(updated.settings.terminalHeight).toBe(340)
    expect(existsSync(getVaultSettingsPath(vaultDir))).toBe(false)
    expect(existsSync(getVaultStatePath(vaultDir))).toBe(true)

    // Out-of-range heights are ignored rather than corrupting persisted state.
    const ignored = store.updateSettings(vaultDir, { terminalHeight: 40 })
    expect(ignored.settings.terminalHeight).toBe(340)

    const reloaded = new PiframeStateStore(piframeHomeDir)
    expect(reloaded.getMergedSettings(vaultDir).settings.terminalOpen).toBe(true)
    expect(reloaded.getMergedSettings(vaultDir).settings.terminalHeight).toBe(340)
    expect(reloaded.getMergedSettings(vaultDirB).settings.terminalOpen).toBe(false)
  })

  it('persists sessionsWidth in per-vault state.json with range validation [220, 600]', () => {
    const store = new PiframeStateStore(piframeHomeDir)

    expect(store.getMergedSettings(vaultDir).settings.sessionsWidth).toBe(280)

    const updated = store.updateSettings(vaultDir, { sessionsWidth: 340 })
    expect(updated.settings.sessionsWidth).toBe(340)
    expect(existsSync(getVaultSettingsPath(vaultDir))).toBe(false)
    expect(existsSync(getVaultStatePath(vaultDir))).toBe(true)

    // Out-of-range or non-finite widths are ignored rather than corrupting state.
    expect(store.updateSettings(vaultDir, { sessionsWidth: 100 }).settings.sessionsWidth).toBe(340)
    expect(store.updateSettings(vaultDir, { sessionsWidth: 900 }).settings.sessionsWidth).toBe(340)
    expect(store.updateSettings(vaultDir, { sessionsWidth: Number.NaN }).settings.sessionsWidth).toBe(340)

    const reloaded = new PiframeStateStore(piframeHomeDir)
    expect(reloaded.getMergedSettings(vaultDir).settings.sessionsWidth).toBe(340)
  })
})
