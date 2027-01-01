import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostNavigationBridge } from '../../packages/piframe-navigation/src/types'
import { PiframeExtensionManager, type PiframeGlobalHostBridge } from '../../src/main/extensions/manager'
import {
  NavigationCoordinator,
  type InstalledWorkspaceDescriptor,
  type NavigationCoordinatorPorts
} from '../../src/main/navigation/coordinator'
import { PiAuthManager, PiSdkService } from '../../src/main/pi'
import { ProjectManager } from '../../src/main/project'
import type { HostNavigationCommand } from '../../src/shared/types'

interface HarnessOptions {
  openWindows?: number[]
  focusedWindowId?: number | null
  sessionTargets?: Record<string, { windowId: number | null; wasBound: boolean }>
  projectPath?: string | null
  existingEntries?: Record<string, { path: string; kind: 'file' | 'folder' }>
  installedWorkspaces?: InstalledWorkspaceDescriptor[]
  hiddenRibbonWorkspaces?: string[]
  fallbackActiveFile?: { path: string } | null
  defaultTimeoutMs?: number
}

function createHarness(options: HarnessOptions = {}) {
  const openWindows = new Set<number>(options.openWindows ?? [101, 202])
  let focusedWindowId: number | null =
    options.focusedWindowId !== undefined ? options.focusedWindowId : 202
  let projectPath: string | null =
    options.projectPath !== undefined ? options.projectPath : '/tmp/test-project'
  const sessionTargets = new Map<string, { windowId: number | null; wasBound: boolean }>(
    Object.entries(options.sessionTargets ?? {})
  )
  const existingEntries = new Map<string, { path: string; kind: 'file' | 'folder' }>(
    Object.entries(
      options.existingEntries ?? {
        'notes/intro.md': { path: 'notes/intro.md', kind: 'file' },
        './notes//intro.md': { path: 'notes/intro.md', kind: 'file' },
        notes: { path: 'notes', kind: 'folder' }
      }
    )
  )
  let installedWorkspaces: InstalledWorkspaceDescriptor[] = options.installedWorkspaces ?? [
    {
      extensionId: 'sample-workspace',
      workspaceId: 'organizer',
      label: 'Organizer',
      extensionName: 'Organizer',
      order: 10
    },
    {
      extensionId: 'piframe-mail',
      workspaceId: 'mail',
      label: 'Mail',
      extensionName: 'Mail',
      order: 20
    }
  ]
  let hiddenRibbonWorkspaces: string[] = options.hiddenRibbonWorkspaces ?? []
  let fallbackActiveFile: { path: string } | null = options.fallbackActiveFile ?? null

  const sent: Array<{ windowId: number; command: HostNavigationCommand }> = []

  const ports: NavigationCoordinatorPorts = {
    isWindowOpen: (windowId) => openWindows.has(windowId),
    getFocusedWindowId: () => focusedWindowId,
    sendCommand: (windowId, command) => {
      sent.push({ windowId, command })
    },
    getSessionTargetWindowId: (sessionId) =>
      sessionTargets.get(sessionId) ?? { windowId: null, wasBound: false },
    getProjectPath: () => projectPath,
    resolveExistingProjectEntry: (relPath) => {
      if (relPath.includes('..') || relPath.startsWith('/')) {
        throw new Error(`Path traversal is not allowed: ${relPath}`)
      }
      const match = existingEntries.get(relPath)
      if (!match) {
        throw new Error(`Path does not exist in project: ${relPath}`)
      }
      return match
    },
    getInstalledWorkspaces: () => installedWorkspaces,
    getHiddenRibbonWorkspaces: () => hiddenRibbonWorkspaces,
    getFallbackActiveFile: () => fallbackActiveFile,
    defaultTimeoutMs: options.defaultTimeoutMs ?? 5000
  }

  const coordinator = new NavigationCoordinator(ports)

  return {
    coordinator,
    sent,
    openWindows,
    setFocusedWindowId: (id: number | null) => {
      focusedWindowId = id
    },
    setProjectPath: (next: string | null) => {
      projectPath = next
    },
    setSessionTarget: (
      sessionId: string,
      target: { windowId: number | null; wasBound: boolean }
    ) => {
      sessionTargets.set(sessionId, target)
    },
    setInstalledWorkspaces: (next: InstalledWorkspaceDescriptor[]) => {
      installedWorkspaces = next
    },
    setHiddenRibbonWorkspaces: (next: string[]) => {
      hiddenRibbonWorkspaces = next
    },
    setFallbackActiveFile: (next: { path: string } | null) => {
      fallbackActiveFile = next
    }
  }
}

describe('NavigationCoordinator', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('targets the session-bound window even when another window is focused', async () => {
    const h = createHarness({
      openWindows: [101, 202],
      focusedWindowId: 202,
      sessionTargets: { s1: { windowId: 101, wasBound: true } }
    })

    h.coordinator.setWindowActiveFile(101, 'notes/from-101.md')
    h.coordinator.setWindowActiveFile(202, 'notes/from-202.md')
    h.coordinator.setWindowActiveWorkspace(101, 'organizer')
    h.coordinator.setWindowActiveWorkspace(202, 'mail')

    expect(h.coordinator.getActiveFile({ sessionId: 's1' })).toEqual({
      path: 'notes/from-101.md'
    })
    expect(h.coordinator.getActiveWorkspace({ sessionId: 's1' })).toEqual({
      kind: 'extension',
      extensionId: 'sample-workspace',
      workspaceId: 'organizer',
      label: 'Organizer',
      activeFilePath: 'notes/from-101.md'
    })

    const openFilePromise = h.coordinator.openFile('notes/intro.md', { sessionId: 's1' })
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0]?.windowId).toBe(101)
    expect(h.sent[0]?.command).toMatchObject({
      kind: 'openFile',
      relPath: 'notes/intro.md'
    })
    h.coordinator.resolveCommand(h.sent[0]!.command.requestId, {
      ok: true,
      state: { path: 'notes/intro.md', kind: 'file' }
    })
    expect(await openFilePromise).toEqual({
      ok: true,
      state: { path: 'notes/intro.md', kind: 'file' }
    })

    const navPromise = h.coordinator.navigateWorkspace(
      {
        extensionId: 'sample-workspace',
        workspaceId: 'organizer',
        action: 'openTask',
        payload: { taskId: 't-1' }
      },
      { sessionId: 's1' }
    )
    expect(h.sent).toHaveLength(2)
    expect(h.sent[1]?.windowId).toBe(101)
    expect(h.sent[1]?.command).toMatchObject({
      kind: 'workspaceAction',
      extensionId: 'sample-workspace',
      workspaceId: 'organizer',
      action: 'openTask',
      payload: { taskId: 't-1' }
    })
    h.coordinator.resolveCommand(h.sent[1]!.command.requestId, {
      ok: true,
      state: { taskId: 't-1' }
    })
    expect(await navPromise).toEqual({ ok: true, state: { taskId: 't-1' } })
  })

  it('fails closed when the session-bound window has closed while another window is open and focused', async () => {
    const h = createHarness({
      openWindows: [202],
      focusedWindowId: 202,
      sessionTargets: { s1: { windowId: 101, wasBound: true } }
    })
    h.coordinator.setWindowActiveFile(202, 'notes/from-202.md')
    h.coordinator.setWindowActiveWorkspace(202, 'mail')

    const expectedError = 'The window that started this session is no longer open.'

    expect(h.coordinator.getActiveFile({ sessionId: 's1' })).toBeNull()
    expect(h.coordinator.getActiveWorkspace({ sessionId: 's1' })).toBeNull()

    expect(await h.coordinator.openFile('notes/intro.md', { sessionId: 's1' })).toEqual({
      ok: false,
      error: expectedError
    })
    expect(await h.coordinator.openWorkspace('organizer', { sessionId: 's1' })).toEqual({
      ok: false,
      error: expectedError
    })
    expect(
      await h.coordinator.navigateWorkspace(
        {
          extensionId: 'sample-workspace',
          workspaceId: 'organizer',
          action: 'openBoard'
        },
        { sessionId: 's1' }
      )
    ).toEqual({
      ok: false,
      error: expectedError
    })

    // Must never send any command to unrelated window 202.
    expect(h.sent).toHaveLength(0)
  })

  it('falls back to focused window then last active window when sessionless or unbound', async () => {
    const h = createHarness({
      openWindows: [101, 202],
      focusedWindowId: 202,
      sessionTargets: { unbound: { windowId: null, wasBound: false } }
    })
    h.coordinator.markWindowFocused(101)
    h.coordinator.setWindowActiveFile(101, 'notes/a.md')
    h.coordinator.setWindowActiveFile(202, 'notes/b.md')

    // Focused window 202 wins when sessionId is omitted.
    expect(h.coordinator.getActiveFile()).toEqual({ path: 'notes/b.md' })

    const p1 = h.coordinator.openFile('notes/intro.md')
    expect(h.sent[0]?.windowId).toBe(202)
    h.coordinator.resolveCommand(h.sent[0]!.command.requestId, { ok: true })
    await p1

    // When no window is focused (e.g. app blurred), fall back to last active open window.
    h.setFocusedWindowId(null)
    h.coordinator.markWindowFocused(101)
    expect(h.coordinator.getActiveFile({ sessionId: 'unbound' })).toEqual({ path: 'notes/a.md' })

    const p2 = h.coordinator.openFile('notes/intro.md', { sessionId: 'unbound' })
    expect(h.sent[1]?.windowId).toBe(101)
    h.coordinator.resolveCommand(h.sent[1]!.command.requestId, { ok: true })
    await p2
  })

  it('validates and normalizes paths on openFile before dispatching IPC', async () => {
    const h = createHarness({ openWindows: [101], focusedWindowId: 101 })

    const traversal = await h.coordinator.openFile('../outside.md')
    expect(traversal.ok).toBe(false)
    expect(traversal.error).toContain('Path traversal')
    expect(h.sent).toHaveLength(0)

    const missing = await h.coordinator.openFile('notes/does-not-exist.md')
    expect(missing.ok).toBe(false)
    expect(missing.error).toContain('does not exist')
    expect(h.sent).toHaveLength(0)

    const validPromise = h.coordinator.openFile('./notes//intro.md')
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0]?.command).toMatchObject({
      kind: 'openFile',
      relPath: 'notes/intro.md'
    })
    h.coordinator.resolveCommand(h.sent[0]!.command.requestId, { ok: true })
    expect(await validPromise).toEqual({
      ok: true,
      state: { path: 'notes/intro.md', kind: 'file' }
    })
  })

  it('lists visible workspaces, rejects hidden and unknown workspaces before IPC, and supports extensionId:workspaceId syntax', async () => {
    const h = createHarness({
      openWindows: [101],
      focusedWindowId: 101,
      hiddenRibbonWorkspaces: ['sample-workspace:organizer']
    })

    const visible = h.coordinator.listWorkspaces()
    expect(visible.map((w) => w.workspaceId)).toEqual(['files', 'mail'])
    expect(visible.every((w) => w.hidden === false)).toBe(true)

    const all = h.coordinator.listWorkspaces({ includeHidden: true })
    expect(all.map((w) => w.workspaceId)).toEqual(['files', 'organizer', 'mail'])
    expect(all.find((w) => w.workspaceId === 'organizer')?.hidden).toBe(true)

    // Hidden workspace rejected before IPC.
    expect(await h.coordinator.openWorkspace('organizer')).toEqual({
      ok: false,
      error: "Workspace 'Organizer' is hidden from the ribbon."
    })
    expect(await h.coordinator.openWorkspace('sample-workspace:organizer')).toEqual({
      ok: false,
      error: "Workspace 'Organizer' is hidden from the ribbon."
    })
    expect(
      await h.coordinator.navigateWorkspace({
        extensionId: 'sample-workspace',
        workspaceId: 'organizer',
        action: 'openBoard'
      })
    ).toEqual({
      ok: false,
      error: "Workspace 'Organizer' is hidden from the ribbon."
    })

    // Unknown workspace rejected before IPC.
    const unknownOpen = await h.coordinator.openWorkspace('nonexistent')
    expect(unknownOpen.ok).toBe(false)
    expect(unknownOpen.error).toContain('not installed')
    const unknownNav = await h.coordinator.navigateWorkspace({
      extensionId: 'piframe-unknown',
      workspaceId: 'unknown',
      action: 'go'
    })
    expect(unknownNav.ok).toBe(false)
    expect(unknownNav.error).toContain('not installed')
    expect(h.sent).toHaveLength(0)

    // Accepts `<extensionId>:<workspaceId>` syntax and object target syntax for visible workspace.
    const byKeyPromise = h.coordinator.openWorkspace('piframe-mail:mail')
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0]?.command).toMatchObject({
      kind: 'openWorkspace',
      workspaceId: 'mail'
    })
    h.coordinator.resolveCommand(h.sent[0]!.command.requestId, { ok: true })
    expect(await byKeyPromise).toEqual({
      ok: true,
      state: { workspaceId: 'mail', label: 'Mail', extensionId: 'piframe-mail' }
    })

    const byObjPromise = h.coordinator.openWorkspace({
      extensionId: 'piframe-mail',
      workspaceId: 'mail'
    })
    expect(h.sent).toHaveLength(2)
    expect(h.sent[1]?.command).toMatchObject({
      kind: 'openWorkspace',
      workspaceId: 'mail'
    })
    h.coordinator.resolveCommand(h.sent[1]!.command.requestId, { ok: true })
    expect(await byObjPromise).toEqual({
      ok: true,
      state: { workspaceId: 'mail', label: 'Mail', extensionId: 'piframe-mail' }
    })
  })

  it('cancels in-flight commands immediately on window close, project change, or timeout', async () => {
    vi.useFakeTimers()
    const h = createHarness({ openWindows: [101, 202], focusedWindowId: 101 })

    // 1. Window close cancels pending command for that window immediately.
    const closePromise = h.coordinator.openFile('notes/intro.md')
    expect(h.sent).toHaveLength(1)
    h.openWindows.delete(101)
    h.coordinator.handleWindowClosed(101)
    const closeResult = await closePromise
    expect(closeResult.ok).toBe(false)
    expect(closeResult.error).toMatch(/closed/i)

    // 2. Project change cancels all pending commands immediately.
    h.setFocusedWindowId(202)
    const projectPromise = h.coordinator.navigateWorkspace({
      extensionId: 'piframe-mail',
      workspaceId: 'mail',
      action: 'openThread',
      payload: { id: 'th-1' }
    })
    expect(h.sent).toHaveLength(2)
    h.coordinator.handleProjectChanged()
    const projectResult = await projectPromise
    expect(projectResult.ok).toBe(false)
    expect(projectResult.error).toMatch(/project/i)

    // 3. Timeout settles pending command with ok: false.
    const timeoutPromise = h.coordinator.openFile('notes/intro.md', { timeoutMs: 250 })
    expect(h.sent).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(250)
    const timeoutResult = await timeoutPromise
    expect(timeoutResult.ok).toBe(false)
    expect(timeoutResult.error).toContain('250ms')
  })

  it('ignores resolveCommand replies from a different window than the target window', async () => {
    const h = createHarness({ openWindows: [101, 202], focusedWindowId: 101 })
    const promise = h.coordinator.openFile('notes/intro.md')
    const reqId = h.sent[0]!.command.requestId

    // Wrong window cannot resolve window 101's command.
    h.coordinator.resolveCommand(reqId, { ok: false, error: 'spoofed' }, 202)
    // Correct window resolves it.
    h.coordinator.resolveCommand(reqId, { ok: true }, 101)
    expect(await promise).toEqual({
      ok: true,
      state: { path: 'notes/intro.md', kind: 'file' }
    })
  })
})

describe('ProjectManager.validateExistingProjectPath, PiSdkService.getSessionTargetWindowId & __PIFRAME__ bridge', () => {
  let projectDir: string
  let outsideDir: string
  let agentDir: string
  let projectManager: ProjectManager
  let authManager: PiAuthManager
  let extensionManager: PiframeExtensionManager
  let piService: PiSdkService

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-nav-project-'))
    outsideDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-nav-outside-'))
    agentDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-nav-agent-'))

    mkdirSync(path.join(projectDir, 'notes'), { recursive: true })
    writeFileSync(path.join(projectDir, 'notes', 'intro.md'), '# Intro\n', 'utf8')
    writeFileSync(path.join(projectDir, '.gitignore'), 'node_modules/\n', 'utf8')
    writeFileSync(path.join(outsideDir, 'secret.txt'), 'nope', 'utf8')
    symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(projectDir, 'escape.txt'))

    projectManager = new ProjectManager({ piframeHomeDir: path.join(agentDir, 'piframe-home') })
    projectManager.open(projectDir)
    authManager = new PiAuthManager({ agentDir })
    extensionManager = new PiframeExtensionManager()
    piService = new PiSdkService(projectManager, {
      authManager,
      extensionManager,
      agentDir
    })
  })

  afterEach(async () => {
    await piService.dispose()
    await extensionManager.dispose()
    await authManager.dispose()
    projectManager.close()
    rmSync(projectDir, { recursive: true, force: true })
    rmSync(outsideDir, { recursive: true, force: true })
    rmSync(agentDir, { recursive: true, force: true })
  })

  it('validates existing files, folders, and dotfiles while blocking traversal and escaping symlinks', () => {
    expect(projectManager.validateExistingProjectPath('./notes//intro.md')).toEqual({
      path: 'notes/intro.md',
      kind: 'file'
    })
    expect(projectManager.validateExistingProjectPath('notes')).toEqual({
      path: 'notes',
      kind: 'folder'
    })
    expect(projectManager.validateExistingProjectPath('.gitignore')).toEqual({
      path: '.gitignore',
      kind: 'file'
    })
    expect(() => projectManager.validateExistingProjectPath('../outside.md')).toThrow()
    expect(() => projectManager.validateExistingProjectPath('escape.txt')).toThrow()
    expect(() => projectManager.validateExistingProjectPath('notes/missing.md')).toThrow()
  })

  it('tracks last bound window per session across releaseWindow, claimSession, and deleteSession', async () => {
    expect(piService.getSessionTargetWindowId('never-seen')).toEqual({
      windowId: null,
      wasBound: false
    })

    const s1 = await piService.createSession('Window 101 Session', 101)
    expect(piService.getSessionTargetWindowId(s1.id)).toEqual({
      windowId: 101,
      wasBound: true
    })

    // Closing window 101 releases active ownership, but preserves last-bound window for fail-closed checks.
    piService.releaseWindow(101)
    expect(piService.getSessionOwner(s1.id)).toBeNull()
    expect(piService.getSessionTargetWindowId(s1.id)).toEqual({
      windowId: 101,
      wasBound: true
    })

    // Claiming s1 from window 202 rebinds it to window 202.
    expect(piService.claimSession(202, s1.id)).toEqual({ claimed: true, ownerWindowId: 202 })
    expect(piService.getSessionTargetWindowId(s1.id)).toEqual({
      windowId: 202,
      wasBound: true
    })

    // Deleting s1 clears its recorded window binding.
    await piService.deleteSession(s1.id, 202)
    expect(piService.getSessionTargetWindowId(s1.id)).toEqual({
      windowId: null,
      wasBound: false
    })
  })

  it('exposes structurally HostNavigationBridge-compatible globalThis.__PIFRAME__.navigation', async () => {
    const h = createHarness({ openWindows: [101], focusedWindowId: 101 })
    h.coordinator.setWindowActiveFile(101, 'notes/intro.md')
    h.coordinator.setWindowActiveWorkspace(101, 'mail')

    extensionManager.setNavigationPort({
      getActiveFile: (opts) => h.coordinator.getActiveFile(opts),
      getNavigationHistory: (limit) => projectManager.getNavigationHistory(limit),
      listWorkspaces: (opts) => h.coordinator.listWorkspaces(opts),
      getActiveWorkspace: (opts) => h.coordinator.getActiveWorkspace(opts),
      openFile: (relPath, opts) => h.coordinator.openFile(relPath, opts),
      openWorkspace: (target, opts) => h.coordinator.openWorkspace(target, opts),
      navigateWorkspace: (req, opts) => h.coordinator.navigateWorkspace(req, opts)
    })

    // Compile-time structural compatibility check against @piframe/navigation's HostNavigationBridge.
    const bridge: PiframeGlobalHostBridge | undefined = globalThis.__PIFRAME__
    const compatCheck: HostNavigationBridge | undefined = bridge
    expect(compatCheck).toBeDefined()
    expect(compatCheck?.apiVersion).toBe(2)
    expect(compatCheck?.navigation?.listWorkspaces().map((w) => w.workspaceId)).toEqual([
      'files',
      'organizer',
      'mail'
    ])
    expect(compatCheck?.navigation?.getActiveWorkspace()).toEqual({
      kind: 'extension',
      extensionId: 'piframe-mail',
      workspaceId: 'mail',
      label: 'Mail',
      activeFilePath: 'notes/intro.md'
    })
    expect(bridge?.getActiveFile({ sessionId: 'unbound' })).toEqual({ path: 'notes/intro.md' })
  })
})
