import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PROJECT_SETTINGS, type ResolvedPiframeSettings, type ProjectWatchEvent } from '../../src/shared/types'
import {
  getGlobalSettingsPath,
  getRecentProjectsPath,
  getProjectGitignorePath,
  getProjectSettingsPath,
  getProjectStatePath,
  PIFRAME_HOME_ENV,
  PiframeStateStore,
  resolvePiframeHomeDir,
  ProjectManager
} from '../../src/main/project'

describe('project/piframe-store (PiframeStateStore & ProjectManager — C1–C7, H1)', () => {
  let tmpDir: string
  let projectDir: string
  let projectDirB: string
  let piframeHomeDir: string
  let store: PiframeStateStore

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-store-'))
    projectDir = mkdtempSync(path.join(tmpDir, 'project-a-'))
    projectDirB = mkdtempSync(path.join(tmpDir, 'project-b-'))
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

  it('handles no-project-open state: returns global settings + defaults and rejects project-scoped writes', () => {
    const initial = store.getMergedSettings(null)
    expect(initial.settings).toEqual(DEFAULT_PROJECT_SETTINGS)
    expect(initial.overriddenKeys).toEqual([])

    // Global updates succeed without an open project.
    const updated = store.updateSettings(null, { theme: 'panda', textScale: 1.15 }, 'global')
    expect(updated.settings.theme).toBe('panda')
    expect(updated.settings.textScale).toBe(1.15)
    expect(existsSync(getGlobalSettingsPath(piframeHomeDir))).toBe(true)

    // Project-scoped setting writes or UI state writes are rejected without an open project.
    expect(() => store.updateSettings(null, { theme: 'bond' }, 'project')).toThrow(/no project/i)
    expect(() => store.updateSettings(null, { chatOpen: false }, 'global')).toThrow(/no project/i)
  })

  it('layers defaults <- ~/.piframe/settings.json <- <project>/.piframe/settings.json with overriddenKeys and reset', () => {
    // 1. Write global preferences
    store.updateSettings(
      projectDir,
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
    expect(existsSync(getProjectSettingsPath(projectDir))).toBe(false)

    // 2. Write project-scoped overrides only for theme + showHiddenFiles
    const overridden = store.updateSettings(
      projectDir,
      { theme: 'bond', showHiddenFiles: false },
      'project'
    )
    expect(overridden.settings.theme).toBe('bond')
    expect(overridden.settings.showHiddenFiles).toBe(false)
    expect(overridden.settings.textScale).toBe(1.25) // inherited from global
    expect(overridden.globalSettings.theme).toBe('panda')
    expect(overridden.overriddenKeys).toEqual(['theme', 'showHiddenFiles'])

    // Project settings.json contains ONLY overridden keys (partial, committable).
    const rawProjectSettings = JSON.parse(readFileSync(getProjectSettingsPath(projectDir), 'utf8'))
    expect(rawProjectSettings).toEqual({ theme: 'bond', showHiddenFiles: false })

    // Project B does NOT inherit Project A's overrides.
    const projectB = new PiframeStateStore(piframeHomeDir).getMergedSettings(projectDirB)
    expect(projectB.settings.theme).toBe('panda')
    expect(projectB.settings.showHiddenFiles).toBe(true)
    expect(projectB.overriddenKeys).toEqual([])

    // 3. Reset a single project override -> falls back to global
    const afterSingleReset = store.resetProjectOverride(projectDir, ['theme'])
    expect(afterSingleReset.settings.theme).toBe('panda')
    expect(afterSingleReset.settings.showHiddenFiles).toBe(false)
    expect(afterSingleReset.overriddenKeys).toEqual(['showHiddenFiles'])

    // 4. Reset remaining override -> removes <project>/.piframe/settings.json cleanly
    const afterAllReset = store.resetProjectOverride(projectDir, ['showHiddenFiles'])
    expect(afterAllReset.settings.showHiddenFiles).toBe(true)
    expect(afterAllReset.overriddenKeys).toEqual([])
    expect(existsSync(getProjectSettingsPath(projectDir))).toBe(false)
  })

  it('layers global and project ribbonWorkspaceOrder with project overwriting on conflict and sanitizes entries', () => {
    store.updateSettings(
      projectDir,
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
    const fromGlobal = store.getMergedSettings(projectDir)
    expect(fromGlobal.settings.ribbonWorkspaceOrder).toEqual([
      'opencourse:courses',
      'files',
      'notes-ext:graph'
    ])
    expect(fromGlobal.overriddenKeys).not.toContain('ribbonWorkspaceOrder')

    const overridden = store.updateSettings(
      projectDir,
      { ribbonWorkspaceOrder: ['notes-ext:graph', 'files'] },
      'project'
    )
    expect(overridden.settings.ribbonWorkspaceOrder).toEqual(['notes-ext:graph', 'files'])
    expect(overridden.globalSettings.ribbonWorkspaceOrder).toEqual([
      'opencourse:courses',
      'files',
      'notes-ext:graph'
    ])
    expect(overridden.overriddenKeys).toContain('ribbonWorkspaceOrder')

    const projectB = new PiframeStateStore(piframeHomeDir).getMergedSettings(projectDirB)
    expect(projectB.settings.ribbonWorkspaceOrder).toEqual([
      'opencourse:courses',
      'files',
      'notes-ext:graph'
    ])

    const reset = store.resetProjectOverride(projectDir, ['ribbonWorkspaceOrder'])
    expect(reset.settings.ribbonWorkspaceOrder).toEqual([
      'opencourse:courses',
      'files',
      'notes-ext:graph'
    ])
  })

  it('creates <project>/.piframe/.gitignore once with state.json, never overwrites user edits, and writes only .piframe/ in project', () => {
    // Only state.json is written on layout changes (not settings.json).
    store.updateSettings(
      projectDir,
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

    expect(existsSync(getProjectStatePath(projectDir))).toBe(true)
    expect(existsSync(getProjectSettingsPath(projectDir))).toBe(false)
    const gitignorePath = getProjectGitignorePath(projectDir)
    expect(existsSync(gitignorePath)).toBe(true)
    expect(readFileSync(gitignorePath, 'utf8')).toBe('state.json\n')

    // Only `.piframe` was created at project root.
    expect(readdirSync(projectDir)).toEqual(['.piframe'])

    // User edits .gitignore -> subsequent writes MUST NOT overwrite it.
    writeFileSync(gitignorePath, 'state.json\n# custom user rule\n*.bak\n', 'utf8')
    store.recordNavigation(projectDir, 'notes/second.md', 500)
    store.updateSettings(projectDir, { theme: 'panda' }, 'project')
    expect(readFileSync(gitignorePath, 'utf8')).toBe('state.json\n# custom user rule\n*.bak\n')

    // Reopening from a fresh store instance reads persisted state + overrides.
    const fresh = new PiframeStateStore(piframeHomeDir)
    const reloaded = fresh.getMergedSettings(projectDir)
    expect(reloaded.settings.chatOpen).toBe(false)
    expect(reloaded.settings.chatWidth).toBe(510)
    expect(reloaded.settings.activeFilePath).toBe('notes/welcome.md')
    expect(reloaded.settings.expandedFolders).toEqual(['notes', 'notes/sub'])
    expect(reloaded.settings.theme).toBe('panda')
    expect(reloaded.overriddenKeys).toEqual(['theme'])
  })

  it('sanitizes whitespace-only voice/dictation strings to null and invalid activeFilePath to null (H1)', () => {
    store.updateSettings(
      projectDir,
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
      projectDir,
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
      getProjectStatePath(projectDir),
      JSON.stringify({ activeFilePath: '/etc/passwd' }),
      'utf8'
    )
    const fresh = new PiframeStateStore(piframeHomeDir)
    expect(fresh.getWorkspaceState(projectDir).activeFilePath).toBeNull()
  })

  it('gates provider overrides on current project trust without losing them', () => {
    const vm = new ProjectManager({ piframeHomeDir })
    mkdirSync(path.join(projectDir, '.piframe'))
    writeFileSync(getProjectSettingsPath(projectDir), JSON.stringify({
      theme: 'panda', voiceProvider: 'google', dictationModel: 'external',
      threadTitleGeneration: { enabled: true, modelId: 'test', provider: 'other' }
    }))
    try {
      vm.open(projectDir)
      vm.updateSettings({ voiceProvider: 'openai' })
      expect(vm.getSettings()).toMatchObject({
        theme: 'panda', voiceProvider: 'openai', dictationModel: null,
        threadTitleGeneration: { enabled: false }
      })
      vm.setProjectTrusted(projectDir, true)
      expect(vm.getSettings().threadTitleGeneration.enabled).toBe(true)
      expect(vm.getSettings().voiceProvider).toBe('google')
      vm.setProjectTrusted(projectDir, false)
      vm.updateSettings({ textScale: 1.1 }, 'project')
      expect(vm.getSettings().voiceProvider).toBe('openai')
      expect(vm.getSettings().threadTitleGeneration.enabled).toBe(false)
      expect(JSON.parse(readFileSync(getProjectSettingsPath(projectDir), 'utf8')).voiceProvider).toBe('google')
    } finally {
      vm.close()
    }
  })

  it('preserves invalid preference files and merges repaired values on retry', () => {
    for (const scope of ['project', 'global'] as const) {
      const file = scope === 'project' ? getProjectSettingsPath(projectDir) : getGlobalSettingsPath(piframeHomeDir)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, '{broken')
      expect(() => store.updateSettings(projectDir, { theme: 'bond' }, scope)).toThrow(/settings.json/)
      expect(readFileSync(file, 'utf8')).toBe('{broken')
      writeFileSync(file, '{"textScale":1.3}')
      store.updateSettings(projectDir, { theme: 'panda' }, scope)
      expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ theme: 'panda', textScale: 1.3 })
    }
  })

  it('protects externally broken state after warming the cache and resumes after repair', () => {
    store.updateSettings(projectDir, { chatWidth: 480 })
    const file = getProjectStatePath(projectDir)
    writeFileSync(file, '{broken')
    store.setSessionUnread(projectDir, 'chat', true)
    expect(readFileSync(file, 'utf8')).toBe('{broken')
    expect(store.getMergedSettings(projectDir).settingsWarnings?.[0]).toContain('state.json')
    writeFileSync(file, '{"chatWidth":490}')
    store.setSessionUnread(projectDir, 'chat', true)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
      chatWidth: 490, unreadSessionIds: ['chat']
    })
  })

  it('records recent projects in ~/.piframe/recent-projects.json and remaps expandedFolders on rename/move/delete', () => {
    const vm = new ProjectManager({ piframeHomeDir })
    try {
      vm.open(projectDir)
      expect(existsSync(getRecentProjectsPath(piframeHomeDir))).toBe(true)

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

  it('ignores .piframe/state.json in the ProjectManager watcher and reloads settings when .piframe/settings.json changes externally', async () => {
    mkdirSync(path.join(projectDir, '.piframe'), { recursive: true })
    writeFileSync(getProjectGitignorePath(projectDir), 'state.json\n', 'utf8')
    writeFileSync(getProjectStatePath(projectDir), JSON.stringify({ activeFilePath: null }), 'utf8')
    writeFileSync(path.join(projectDir, 'note.md'), '# Note\n', 'utf8')

    const vm = new ProjectManager({ piframeHomeDir, watchDebounceMs: 30 })
    const watchEvents: ProjectWatchEvent[] = []
    const settingsEvents: ResolvedPiframeSettings[] = []
    const unsubWatch = vm.onWatchEvent((e) => watchEvents.push(e))
    const unsubSettings = vm.onSettingsChanged((s) => settingsEvents.push(s))

    try {
      vm.open(projectDir)
      await new Promise((resolve) => setTimeout(resolve, 100))
      watchEvents.length = 0

      // Writing state.json via setActiveFile / layout update must NOT emit file-tree watch events.
      vm.setActiveFile('note.md')
      vm.updateSettings({ chatWidth: 480 })
      await new Promise((resolve) => setTimeout(resolve, 180))
      expect(watchEvents).toEqual([])

      // External edit to .piframe/settings.json (e.g. git pull) triggers reload & onSettingsChanged.
      writeFileSync(
        getProjectSettingsPath(projectDir),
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
    store.recordNavigation(projectDir, 'a.md', 100)
    store.recordNavigation(projectDir, 'a.md', 200)
    store.recordNavigation(projectDir, 'b.md', 300)
    store.recordNavigation(projectDir, 'a.md', 400)

    expect(store.getNavigationHistory(projectDir, 10)).toEqual([
      { path: 'a.md', openedAt: 400 },
      { path: 'b.md', openedAt: 300 },
      { path: 'a.md', openedAt: 200 }
    ])

    store.renameNavigationHistory(projectDir, 'a.md', 'alpha.md')
    expect(store.getNavigationHistory(projectDir, 10).map((r) => r.path)).toEqual([
      'alpha.md',
      'b.md',
      'alpha.md'
    ])

    store.deleteNavigationHistory(projectDir, 'b.md')
    expect(store.getNavigationHistory(projectDir, 10).map((r) => r.path)).toEqual([
      'alpha.md',
      'alpha.md'
    ])

    for (let i = 0; i < 250; i += 1) {
      store.recordNavigation(projectDir, `file-${i}.md`, 1000 + i)
    }
    const all = store.getNavigationHistory(projectDir, 200)
    expect(all).toHaveLength(200)
    expect(all[0]!.path).toBe('file-249.md')
    expect(all[199]!.path).toBe('file-50.md')
  })

  it('persists and prunes unreadSessionIds per workspace across store reloads', () => {
    expect(store.getUnreadSessionIds(projectDir)).toEqual([])
    store.setSessionUnread(projectDir, 'sess-1', true)
    store.setSessionUnread(projectDir, 'sess-2', true)
    store.setSessionUnread(projectDir, 'sess-1', true)
    expect(store.isSessionUnread(projectDir, 'sess-1')).toBe(true)
    expect(store.isSessionUnread(projectDirB, 'sess-1')).toBe(false)

    const reloaded = new PiframeStateStore(piframeHomeDir)
    expect(reloaded.getUnreadSessionIds(projectDir)).toEqual(['sess-1', 'sess-2'])

    // Prune stale ids without touching valid ones
    expect(reloaded.pruneUnreadSessions(projectDir, new Set(['sess-1', 'sess-2']))).toBe(false)
    expect(reloaded.pruneUnreadSessions(projectDir, new Set(['sess-2']))).toBe(true)
    expect(reloaded.getUnreadSessionIds(projectDir)).toEqual(['sess-2'])
  })

  it('persists per-project terminalOpen and terminalHeight in state.json and clamps invalid heights', () => {
    const initial = store.getMergedSettings(projectDir)
    expect(initial.settings.terminalOpen).toBe(false)
    expect(initial.settings.terminalHeight).toBe(260)

    const updated = store.updateSettings(projectDir, { terminalOpen: true, terminalHeight: 340 })
    expect(updated.settings.terminalOpen).toBe(true)
    expect(updated.settings.terminalHeight).toBe(340)
    expect(existsSync(getProjectSettingsPath(projectDir))).toBe(false)
    expect(existsSync(getProjectStatePath(projectDir))).toBe(true)

    // Out-of-range heights are ignored rather than corrupting persisted state.
    const ignored = store.updateSettings(projectDir, { terminalHeight: 40 })
    expect(ignored.settings.terminalHeight).toBe(340)

    const reloaded = new PiframeStateStore(piframeHomeDir)
    expect(reloaded.getMergedSettings(projectDir).settings.terminalOpen).toBe(true)
    expect(reloaded.getMergedSettings(projectDir).settings.terminalHeight).toBe(340)
    expect(reloaded.getMergedSettings(projectDirB).settings.terminalOpen).toBe(false)
  })

  it('persists sessionsWidth in per-project state.json with range validation [220, 600]', () => {
    const store = new PiframeStateStore(piframeHomeDir)

    expect(store.getMergedSettings(projectDir).settings.sessionsWidth).toBe(280)

    const updated = store.updateSettings(projectDir, { sessionsWidth: 340 })
    expect(updated.settings.sessionsWidth).toBe(340)
    expect(existsSync(getProjectSettingsPath(projectDir))).toBe(false)
    expect(existsSync(getProjectStatePath(projectDir))).toBe(true)

    // Out-of-range or non-finite widths are ignored rather than corrupting state.
    expect(store.updateSettings(projectDir, { sessionsWidth: 100 }).settings.sessionsWidth).toBe(340)
    expect(store.updateSettings(projectDir, { sessionsWidth: 900 }).settings.sessionsWidth).toBe(340)
    expect(store.updateSettings(projectDir, { sessionsWidth: Number.NaN }).settings.sessionsWidth).toBe(340)

    const reloaded = new PiframeStateStore(piframeHomeDir)
    expect(reloaded.getMergedSettings(projectDir).settings.sessionsWidth).toBe(340)
  })

  it('falls back to legacy recent-vaults.json when recent-projects.json is absent and writes recent-projects.json on updates', () => {
    mkdirSync(piframeHomeDir, { recursive: true })
    const legacyPath = path.join(piframeHomeDir, 'recent-vaults.json')
    const currentPath = path.join(piframeHomeDir, 'recent-projects.json')
    writeFileSync(
      legacyPath,
      JSON.stringify([
        { path: projectDir, name: path.basename(projectDir), lastOpenedAt: 200 },
        { path: projectDirB, name: path.basename(projectDirB), lastOpenedAt: 100 }
      ]),
      'utf8'
    )
    expect(existsSync(currentPath)).toBe(false)

    const vm = new ProjectManager({ piframeHomeDir })
    try {
      expect(vm.getRecent().map((r) => r.path)).toEqual([projectDir, projectDirB])
      expect(existsSync(currentPath)).toBe(false)

      const remaining = vm.removeRecent(projectDirB)
      expect(remaining.map((r) => r.path)).toEqual([projectDir])
      expect(existsSync(currentPath)).toBe(true)
      expect(JSON.parse(readFileSync(currentPath, 'utf8')).map((r: { path: string }) => r.path)).toEqual([
        projectDir
      ])

      vm.open(projectDirB)
      expect(JSON.parse(readFileSync(currentPath, 'utf8')).map((r: { path: string }) => r.path)).toEqual([
        realpathSync(projectDirB),
        projectDir
      ])
    } finally {
      vm.close()
    }
  })
})
