import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import piframeAwarenessExtension, {
  createGetActiveFileTool,
  createGetNavigationHistoryTool,
  GET_ACTIVE_FILE_TOOL_NAME,
  GET_NAVIGATION_HISTORY_TOOL_NAME,
  MAX_NAVIGATION_TURNS,
  type NavigationEntry,
  type PiToolDefinition,
  type PiToolExecutionContext,
  resolveWorkspaceStatePath
} from '../index'

interface MockHostBridge {
  apiVersion: 1
  getVaultPath: () => string | null
  getActiveFile: () => { path: string } | null
  getNavigationHistory: (limit?: number) => NavigationEntry[]
}

function setHostBridge(bridge: MockHostBridge | undefined): void {
  const g = globalThis as { __PIFRAME__?: MockHostBridge }
  if (bridge === undefined) {
    delete g.__PIFRAME__
  } else {
    g.__PIFRAME__ = bridge
  }
}

function seedWorkspaceState(
  vaultDir: string,
  options: {
    activeFilePath?: string | null
    history?: NavigationEntry[]
  }
): void {
  const statePath = resolveWorkspaceStatePath(vaultDir)
  mkdirSync(path.dirname(statePath), { recursive: true })
  writeFileSync(
    statePath,
    JSON.stringify(
      {
        activeFilePath: options.activeFilePath ?? null,
        navigationHistory: options.history ?? []
      },
      null,
      2
    ),
    'utf8'
  )
}

describe('piframe-awareness extension', () => {
  let tmpDir: string
  let vaultDir: string

  beforeEach(() => {
    tmpDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-awareness-')))
    vaultDir = path.join(tmpDir, 'vault')
    mkdirSync(vaultDir, { recursive: true })
    setHostBridge(undefined)
  })

  afterEach(() => {
    setHostBridge(undefined)
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('registers get_active_file, get_navigation_history, and /awareness', async () => {
    const tools: PiToolDefinition[] = []
    const commands = new Map<
      string,
      (args: string, ctx: PiToolExecutionContext) => Promise<void> | void
    >()

    piframeAwarenessExtension({
      registerTool: (tool) => tools.push(tool),
      registerCommand: (name, opts) => commands.set(name, opts.handler)
    })

    expect(tools.map((t) => t.name)).toEqual([
      GET_ACTIVE_FILE_TOOL_NAME,
      GET_NAVIGATION_HISTORY_TOOL_NAME
    ])
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true)
    expect(tools.every((t) => t.executionMode === 'parallel')).toBe(true)
    expect(commands.has('awareness')).toBe(true)

    setHostBridge({
      apiVersion: 1,
      getVaultPath: () => vaultDir,
      getActiveFile: () => ({ path: 'notes/plan.md' }),
      getNavigationHistory: () => [
        { path: 'notes/plan.md', openedAt: 2000 },
        { path: 'README.md', openedAt: 1000 }
      ]
    })

    const notices: string[] = []
    await commands.get('awareness')!('', {
      cwd: vaultDir,
      ui: { notify: (msg) => notices.push(msg) }
    })
    expect(notices).toEqual([
      'piframe-awareness: active file = notes/plan.md · recent navigation turns = 2/15'
    ])
  })

  it('reads active file and last 15 navigation turns from globalThis.__PIFRAME__ host bridge', async () => {
    mkdirSync(path.join(vaultDir, 'notes'), { recursive: true })
    writeFileSync(path.join(vaultDir, 'notes', 'roadmap.md'), '# Roadmap\n', 'utf8')

    const twentyTurns: NavigationEntry[] = Array.from({ length: 20 }, (_, i) => ({
      path: `notes/file-${20 - i}.md`,
      openedAt: Date.UTC(2026, 11, 22, 12, 20 - i, 0)
    }))

    let receivedLimit: number | undefined
    setHostBridge({
      apiVersion: 1,
      getVaultPath: () => vaultDir,
      getActiveFile: () => ({ path: 'notes/roadmap.md' }),
      getNavigationHistory: (limit) => {
        receivedLimit = limit
        return twentyTurns
      }
    })

    const activeTool = createGetActiveFileTool()
    const activeRes = await activeTool.execute('call-1', {}, undefined, undefined, { cwd: vaultDir })
    expect(activeRes.content[0]!.text).toBe('Currently open file: notes/roadmap.md')
    expect(activeRes.details).toEqual({
      activeFilePath: 'notes/roadmap.md',
      exists: true,
      source: 'piframe-host'
    })

    const historyTool = createGetNavigationHistoryTool()
    // Default returns 15 even if host returned 20
    const defaultHistory = await historyTool.execute('call-2', {}, undefined, undefined, {
      cwd: vaultDir
    })
    expect(receivedLimit).toBe(MAX_NAVIGATION_TURNS)
    expect(defaultHistory.details.source).toBe('piframe-host')
    expect(defaultHistory.details.count).toBe(15)
    expect(defaultHistory.details.limit).toBe(15)
    expect(defaultHistory.details.entries[0]!.path).toBe('notes/file-20.md')
    expect(defaultHistory.details.entries[14]!.path).toBe('notes/file-6.md')
    expect(defaultHistory.content[0]!.text).toContain('Recent navigation history (15 turns, most recent first):')
    expect(defaultHistory.content[0]!.text).toContain('1. notes/file-20.md')
    expect(defaultHistory.content[0]!.text).toContain('15. notes/file-6.md')

    // Explicit limit > 15 is clamped to 15
    const clamped = await historyTool.execute('call-3', { limit: 99 }, undefined, undefined, {
      cwd: vaultDir
    })
    expect(receivedLimit).toBe(15)
    expect(clamped.details.count).toBe(15)

    // Smaller explicit limit is respected
    const top3 = await historyTool.execute('call-4', { limit: 3 }, undefined, undefined, {
      cwd: vaultDir
    })
    expect(receivedLimit).toBe(3)
    expect(top3.details.count).toBe(3)
    expect(top3.details.entries.map((e) => e.path)).toEqual([
      'notes/file-20.md',
      'notes/file-19.md',
      'notes/file-18.md'
    ])
  })

  it('handles empty active file and empty history cleanly from host bridge', async () => {
    setHostBridge({
      apiVersion: 1,
      getVaultPath: () => vaultDir,
      getActiveFile: () => null,
      getNavigationHistory: () => []
    })

    const activeRes = await createGetActiveFileTool().execute('c1', {}, undefined, undefined, {
      cwd: vaultDir
    })
    expect(activeRes.content[0]!.text).toBe('No file is currently open in the workspace.')
    expect(activeRes.details).toEqual({ activeFilePath: null, source: 'piframe-host' })

    const historyRes = await createGetNavigationHistoryTool().execute('c2', {}, undefined, undefined, {
      cwd: vaultDir
    })
    expect(historyRes.content[0]!.text).toBe('No recent navigation history recorded for this workspace.')
    expect(historyRes.details).toEqual({
      entries: [],
      count: 0,
      limit: 15,
      source: 'piframe-host'
    })
  })

  it('falls back to reading <cwd>/.piframe/state.json when running outside piframe or in another vault', async () => {
    writeFileSync(path.join(vaultDir, 'draft.md'), 'hello', 'utf8')

    // Seed 18 navigation turns (most-recent first: turn-18 .. turn-1)
    const history: NavigationEntry[] = Array.from({ length: 18 }, (_, i) => ({
      path: `turn-${18 - i}.md`,
      openedAt: 1_700_000_000_000 + (18 - i) * 1000
    }))
    seedWorkspaceState(vaultDir, { activeFilePath: 'draft.md', history })

    // Even if __PIFRAME__ points to some other directory, cwd mismatch falls back to workspace state JSON
    const otherVault = path.join(tmpDir, 'other-vault')
    mkdirSync(otherVault, { recursive: true })
    setHostBridge({
      apiVersion: 1,
      getVaultPath: () => otherVault,
      getActiveFile: () => ({ path: 'wrong.md' }),
      getNavigationHistory: () => [{ path: 'wrong.md', openedAt: 1 }]
    })

    const activeRes = await createGetActiveFileTool().execute('c1', {}, undefined, undefined, {
      cwd: vaultDir
    })
    expect(activeRes.details).toEqual({
      activeFilePath: 'draft.md',
      exists: true,
      source: 'workspace-state'
    })
    expect(activeRes.content[0]!.text).toBe('Currently open file: draft.md')

    const historyRes = await createGetNavigationHistoryTool().execute('c2', {}, undefined, undefined, {
      cwd: vaultDir
    })
    expect(historyRes.details.source).toBe('workspace-state')
    expect(historyRes.details.count).toBe(15)
    expect(historyRes.details.entries[0]!.path).toBe('turn-18.md')
    expect(historyRes.details.entries[14]!.path).toBe('turn-4.md')
  })

  it('reports unavailable gracefully when neither host bridge nor workspace state JSON exists', async () => {
    const activeRes = await createGetActiveFileTool().execute('c1', {}, undefined, undefined, {
      cwd: vaultDir
    })
    expect(activeRes.details).toEqual({ activeFilePath: null, source: 'unavailable' })
    expect(activeRes.content[0]!.text).toMatch(/No piframe workspace state/i)

    const historyRes = await createGetNavigationHistoryTool().execute('c2', {}, undefined, undefined, {
      cwd: vaultDir
    })
    expect(historyRes.details).toEqual({
      entries: [],
      count: 0,
      limit: 15,
      source: 'unavailable'
    })
    expect(historyRes.content[0]!.text).toMatch(/No piframe workspace state/i)
  })
})
