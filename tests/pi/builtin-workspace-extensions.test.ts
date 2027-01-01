import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  DefaultResourceLoader,
  SettingsManager,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionToolContext,
  type ToolDefinition
} from '@earendil-works/pi-coding-agent'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PiframeExtensionManager,
  type PiframeGlobalHostBridge
} from '../../src/main/extensions'
import {
  createPiBuiltInExtensions,
  PiAuthManager,
  PiSdkService
} from '../../src/main/pi'
import {
  createAwarenessExtension,
  createNavigationExtension
} from '../../src/main/pi/workspace-extensions'
import { DEFAULT_VOICE_SYSTEM_PROMPT } from '../../src/main/voice/prompts'
import { ProjectManager } from '../../src/main/project'

interface CapturedExtension {
  tools: Map<string, ToolDefinition<any, any>>
  commands: Map<
    string,
    { description?: string; handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> | void }
  >
}

function captureExtension(factory: (pi: ExtensionAPI) => void): CapturedExtension {
  const tools = new Map<string, ToolDefinition<any, any>>()
  const commands = new Map<
    string,
    { description?: string; handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> | void }
  >()
  const mockPi = {
    registerTool(tool: ToolDefinition<any, any>) {
      tools.set(tool.name, tool)
    },
    registerCommand(
      name: string,
      options: {
        description?: string
        handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> | void
      }
    ) {
      commands.set(name, options)
    }
  } as unknown as ExtensionAPI
  factory(mockPi)
  return { tools, commands }
}

function makeToolCtx(options: {
  cwd?: string
  sessionId?: string
  notify?: (message: string, type?: 'info' | 'warning' | 'error') => void
}): ExtensionToolContext {
  return {
    cwd: options.cwd ?? process.cwd(),
    hasUI: true,
    mode: 'rpc',
    ui: {
      notify: options.notify ?? vi.fn(),
      ...(options.sessionId !== undefined
        ? { piframe: { apiVersion: 2, sessionId: options.sessionId } }
        : {})
    }
  } as unknown as ExtensionToolContext
}

function makeHostBridge(
  projectPath: string,
  overrides?: Partial<Omit<PiframeGlobalHostBridge, 'navigation'>> & {
    navigation?: Partial<PiframeGlobalHostBridge['navigation']>
  }
): PiframeGlobalHostBridge {
  const defaultNavigation: PiframeGlobalHostBridge['navigation'] = {
    listWorkspaces: () => [
      {
        kind: 'files',
        key: 'files',
        extensionId: 'core',
        workspaceId: 'files',
        label: 'Files',
        hidden: false
      },
      {
        kind: 'extension',
        key: 'ext-board:board',
        extensionId: 'ext-board',
        workspaceId: 'board',
        label: 'Board',
        hidden: false
      }
    ],
    getActiveWorkspace: () => ({
      kind: 'extension',
      extensionId: 'ext-board',
      workspaceId: 'board',
      label: 'Board',
      activeFilePath: 'notes/intro.md'
    }),
    openFile: async (relPath) => ({
      ok: true,
      state: { path: relPath, kind: 'file' }
    }),
    openWorkspace: async (target) => ({
      ok: true,
      state: {
        workspaceId: typeof target === 'string' ? target : target.workspaceId,
        label: typeof target === 'string' ? target : target.workspaceId
      }
    }),
    navigateWorkspace: async () => ({ ok: true })
  }

  return {
    apiVersion: 2,
    getProjectPath: () => projectPath,
    getActiveFile: () => ({ path: 'notes/intro.md' }),
    getNavigationHistory: () => [
      { path: 'notes/intro.md', openedAt: Date.UTC(2026, 0, 2, 12, 0, 0) }
    ],
    registerBackend: () => () => {},
    emit: () => {},
    getSettings: (() => ({})) as unknown as PiframeGlobalHostBridge['getSettings'],
    ...overrides,
    navigation: {
      ...defaultNavigation,
      ...(overrides?.navigation ?? {})
    }
  }
}

describe('builtin:awareness and builtin:navigation Pi extensions', () => {
  let tempDir: string
  let projectDir: string
  let otherDir: string
  let previousBridge: PiframeGlobalHostBridge | undefined

  beforeEach(() => {
    previousBridge = globalThis.__PIFRAME__
    delete globalThis.__PIFRAME__
    tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-ws-ext-')))
    projectDir = path.join(tempDir, 'project')
    otherDir = path.join(tempDir, 'other')
    mkdirSync(path.join(projectDir, 'notes'), { recursive: true })
    mkdirSync(otherDir, { recursive: true })
    writeFileSync(path.join(projectDir, 'notes', 'intro.md'), '# Intro\n', 'utf8')
  })

  afterEach(() => {
    if (previousBridge === undefined) {
      delete globalThis.__PIFRAME__
    } else {
      globalThis.__PIFRAME__ = previousBridge
    }
    rmSync(tempDir, { recursive: true, force: true })
  })

  describe('builtin:awareness', () => {
    it('get_active_file reads session-scoped active file from host bridge and checks disk existence', async () => {
      const getActiveFile = vi.fn((opts?: { sessionId?: string }) => {
        if (opts?.sessionId === 'sess-a') return { path: 'notes/intro.md' }
        if (opts?.sessionId === 'sess-missing') return { path: 'notes/deleted.md' }
        return null
      })
      globalThis.__PIFRAME__ = makeHostBridge(projectDir, { getActiveFile })

      const ext = captureExtension(createAwarenessExtension())
      const tool = ext.tools.get('get_active_file')!
      expect(tool).toBeDefined()
      expect(tool.annotations?.readOnlyHint).toBe(true)

      const existing = await tool.execute(
        'call-1',
        {},
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir, sessionId: 'sess-a' })
      )
      expect(getActiveFile).toHaveBeenCalledWith({ sessionId: 'sess-a' })
      expect(existing.content[0]).toEqual({
        type: 'text',
        text: 'Currently open file: notes/intro.md'
      })
      expect(existing.details).toEqual({
        activeFilePath: 'notes/intro.md',
        exists: true,
        source: 'piframe-host'
      })

      const missing = await tool.execute(
        'call-2',
        {},
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir, sessionId: 'sess-missing' })
      )
      expect(missing.content[0]).toEqual({
        type: 'text',
        text: 'Currently open file: notes/deleted.md (file no longer exists on disk)'
      })
      expect(missing.details).toEqual({
        activeFilePath: 'notes/deleted.md',
        exists: false,
        source: 'piframe-host'
      })

      const none = await tool.execute(
        'call-3',
        {},
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir, sessionId: 'sess-empty' })
      )
      expect(none.content[0]).toEqual({
        type: 'text',
        text: 'No file is currently open in the workspace.'
      })
      expect(none.details).toEqual({
        activeFilePath: null,
        source: 'piframe-host'
      })
    })

    it('get_active_file falls back to <cwd>/.piframe/state.json when host bridge is absent or for another project', async () => {
      mkdirSync(path.join(projectDir, '.piframe'), { recursive: true })
      writeFileSync(
        path.join(projectDir, '.piframe', 'state.json'),
        JSON.stringify({ activeFilePath: 'notes/intro.md' }),
        'utf8'
      )
      // Host bridge points at a different directory -> must fall back to projectDir's state.json
      globalThis.__PIFRAME__ = makeHostBridge(otherDir, {
        getActiveFile: () => ({ path: 'wrong.md' })
      })

      const ext = captureExtension(createAwarenessExtension())
      const tool = ext.tools.get('get_active_file')!

      const res = await tool.execute(
        'call-1',
        {},
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir })
      )
      expect(res.content[0]).toEqual({
        type: 'text',
        text: 'Currently open file: notes/intro.md'
      })
      expect(res.details).toEqual({
        activeFilePath: 'notes/intro.md',
        exists: true,
        source: 'workspace-state'
      })

      // Directory with no state.json and no matching bridge -> unavailable
      delete globalThis.__PIFRAME__
      const unavailable = await tool.execute(
        'call-2',
        {},
        undefined,
        undefined,
        makeToolCtx({ cwd: otherDir })
      )
      expect(unavailable.details).toEqual({
        activeFilePath: null,
        source: 'unavailable'
      })
      expect((unavailable.content[0] as { text: string }).text).toMatch(/No piframe workspace state/i)
    })

    it('get_navigation_history clamps limit (1..15), formats ISO timestamps, and falls back to state.json', async () => {
      const entries = Array.from({ length: 20 }, (_, i) => ({
        path: `notes/doc-${i + 1}.md`,
        openedAt: Date.UTC(2026, 2, 10, 10, i, 0)
      }))
      const getNavigationHistory = vi.fn((limit?: number) => entries.slice(0, limit))
      globalThis.__PIFRAME__ = makeHostBridge(projectDir, { getNavigationHistory })

      const ext = captureExtension(createAwarenessExtension())
      const tool = ext.tools.get('get_navigation_history')!

      // Default / over-max limit clamps to 15
      const clampedMax = await tool.execute(
        'call-1',
        { limit: 99 },
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir })
      )
      expect(getNavigationHistory).toHaveBeenCalledWith(15)
      expect(clampedMax.details.limit).toBe(15)
      expect(clampedMax.details.count).toBe(15)
      expect(clampedMax.details.source).toBe('piframe-host')
      expect(clampedMax.details.entries[0]).toEqual({
        path: 'notes/doc-1.md',
        openedAt: Date.UTC(2026, 2, 10, 10, 0, 0),
        openedAtIso: '2026-03-10T10:00:00.000Z'
      })
      expect((clampedMax.content[0] as { text: string }).text).toContain(
        '1. notes/doc-1.md (2026-03-10T10:00:00.000Z)'
      )

      // Below-min limit clamps to 1
      const clampedMin = await tool.execute(
        'call-2',
        { limit: 0 },
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir })
      )
      expect(clampedMin.details.limit).toBe(1)
      expect(clampedMin.details.count).toBe(1)
      expect((clampedMin.content[0] as { text: string }).text).toContain('(1 turn, most recent first)')

      // Fallback to state.json when host bridge is unavailable
      delete globalThis.__PIFRAME__
      mkdirSync(path.join(projectDir, '.piframe'), { recursive: true })
      writeFileSync(
        path.join(projectDir, '.piframe', 'state.json'),
        JSON.stringify({
          navigationHistory: [
            { path: 'notes/from-disk.md', openedAt: Date.UTC(2026, 4, 1, 8, 30, 0) }
          ]
        }),
        'utf8'
      )

      const fallback = await tool.execute(
        'call-3',
        {},
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir })
      )
      expect(fallback.details).toEqual({
        entries: [
          {
            path: 'notes/from-disk.md',
            openedAt: Date.UTC(2026, 4, 1, 8, 30, 0),
            openedAtIso: '2026-05-01T08:30:00.000Z'
          }
        ],
        count: 1,
        limit: 15,
        source: 'workspace-state'
      })
    })

    it('get_active_workspace returns workspace state from bridge with sessionId or clean unavailable message', async () => {
      const getActiveWorkspace = vi.fn((_opts?: { sessionId?: string }) => ({
        kind: 'extension' as const,
        extensionId: 'ext-board',
        workspaceId: 'board',
        label: 'Board',
        activeFilePath: 'notes/intro.md'
      }))
      globalThis.__PIFRAME__ = makeHostBridge(projectDir, {
        navigation: { getActiveWorkspace }
      })

      const ext = captureExtension(createAwarenessExtension())
      const tool = ext.tools.get('get_active_workspace')!
      expect(tool).toBeDefined()
      expect(tool.annotations?.readOnlyHint).toBe(true)

      const res = await tool.execute(
        'call-1',
        {},
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir, sessionId: 'sess-ws' })
      )
      expect(getActiveWorkspace).toHaveBeenCalledWith({ sessionId: 'sess-ws' })
      expect(res.isError).toBeUndefined()
      expect(res.details).toMatchObject({
        workspaceId: 'board',
        extensionId: 'ext-board',
        label: 'Board',
        activeFilePath: 'notes/intro.md',
        source: 'piframe-host'
      })
      expect((res.content[0] as { text: string }).text).toContain('Board')
      expect((res.content[0] as { text: string }).text).toContain('notes/intro.md')

      // Throwing getActiveWorkspace -> degrades cleanly to unavailable without crashing
      globalThis.__PIFRAME__ = makeHostBridge(projectDir, {
        navigation: {
          getActiveWorkspace: () => {
            throw new Error('bridge unavailable')
          }
        }
      })
      const threw = await tool.execute(
        'call-throw',
        {},
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir })
      )
      expect(threw.isError).toBeUndefined()
      expect(threw.details).toMatchObject({
        workspaceId: null,
        extensionId: null,
        label: null,
        activeFilePath: null,
        source: 'unavailable'
      })

      // Without host bridge -> clean unavailable message
      delete globalThis.__PIFRAME__
      const unavailable = await tool.execute(
        'call-2',
        {},
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir })
      )
      expect(unavailable.isError).toBeUndefined()
      expect(unavailable.details).toMatchObject({
        workspaceId: null,
        extensionId: null,
        label: null,
        activeFilePath: null,
        source: 'unavailable'
      })
      expect((unavailable.content[0] as { text: string }).text).toMatch(/unavailable|cannot determine/i)
    })

    it('/awareness command notifies active workspace, active file, and turn count', async () => {
      globalThis.__PIFRAME__ = makeHostBridge(projectDir, {
        getActiveFile: () => ({ path: 'notes/intro.md' }),
        getNavigationHistory: () => [
          { path: 'notes/intro.md', openedAt: 1000 },
          { path: 'notes/two.md', openedAt: 900 }
        ],
        navigation: {
          getActiveWorkspace: () => ({
            kind: 'extension',
            extensionId: 'ext-board',
            workspaceId: 'board',
            label: 'Board',
            activeFilePath: 'notes/intro.md'
          })
        }
      })

      const ext = captureExtension(createAwarenessExtension())
      const cmd = ext.commands.get('awareness')
      expect(cmd).toBeDefined()

      const notify = vi.fn()
      await cmd!.handler(
        '',
        makeToolCtx({ cwd: projectDir, sessionId: 'sess-1', notify }) as unknown as ExtensionCommandContext
      )

      expect(notify).toHaveBeenCalledTimes(1)
      const [message, level] = notify.mock.calls[0]!
      expect(level).toBe('info')
      expect(message).toContain('Board')
      expect(message).toContain('notes/intro.md')
      expect(message).toContain('2/15')
    })
  })

  describe('builtin:navigation', () => {
    it('list_workspaces lists files + visible extension workspaces and errors outside piframe host', async () => {
      globalThis.__PIFRAME__ = makeHostBridge(projectDir)

      const ext = captureExtension(createNavigationExtension())
      const tool = ext.tools.get('list_workspaces')!
      expect(tool).toBeDefined()
      expect(tool.annotations?.readOnlyHint).toBe(true)

      const res = await tool.execute(
        'call-1',
        {},
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir })
      )
      expect(res.isError).toBeUndefined()
      expect(res.details.count).toBe(2)
      expect(res.details.workspaces.map((w: { workspaceId: string }) => w.workspaceId)).toEqual([
        'files',
        'board'
      ])
      const text = (res.content[0] as { text: string }).text
      expect(text).toContain('Files')
      expect(text).toContain('Board')
      expect(text).toContain('ext-board:board')

      // Outside piframe host -> isError: true
      delete globalThis.__PIFRAME__
      const unavailable = await tool.execute(
        'call-2',
        {},
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir })
      )
      expect(unavailable.isError).toBe(true)
      expect((unavailable.content[0] as { text: string }).text).toMatch(/piframe desktop app/i)
    })

    it('open_file validates path, forwards sessionId, and reports success or isError', async () => {
      const openFile = vi.fn(async (relPath: string, _opts?: { sessionId?: string }) => {
        if (relPath === 'missing.md') {
          return { ok: false, error: 'File not found: missing.md' }
        }
        return { ok: true, state: { path: relPath, kind: 'file' as const } }
      })
      globalThis.__PIFRAME__ = makeHostBridge(projectDir, {
        navigation: { openFile }
      })

      const ext = captureExtension(createNavigationExtension())
      const tool = ext.tools.get('open_file')!
      expect(tool).toBeDefined()

      // Empty path -> validation error without calling bridge
      const empty = await tool.execute(
        'call-empty',
        { path: '   ' },
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir, sessionId: 'sess-1' })
      )
      expect(empty.isError).toBe(true)
      expect(openFile).not.toHaveBeenCalled()

      // Valid path -> calls bridge with sessionId
      const ok = await tool.execute(
        'call-ok',
        { path: 'notes/intro.md' },
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir, sessionId: 'sess-1' })
      )
      expect(openFile).toHaveBeenCalledWith('notes/intro.md', { sessionId: 'sess-1' })
      expect(ok.isError).toBeUndefined()
      expect((ok.content[0] as { text: string }).text).toContain('notes/intro.md')
      expect(ok.details).toMatchObject({ path: 'notes/intro.md', kind: 'file' })

      // Failure from bridge -> isError: true
      const failed = await tool.execute(
        'call-fail',
        { path: 'missing.md' },
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir, sessionId: 'sess-1' })
      )
      expect(failed.isError).toBe(true)
      expect((failed.content[0] as { text: string }).text).toContain('File not found: missing.md')
    })

    it('open_workspace validates workspaceId, forwards sessionId, and includes available workspaces hint on failure', async () => {
      const openWorkspace = vi.fn(async (target: unknown, _opts?: { sessionId?: string }) => {
        if (target === 'board') {
          return {
            ok: true,
            state: { workspaceId: 'board', extensionId: 'ext-board', label: 'Board' }
          }
        }
        return { ok: false, error: `Workspace '${String(target)}' is not installed.` }
      })
      globalThis.__PIFRAME__ = makeHostBridge(projectDir, {
        navigation: { openWorkspace }
      })

      const ext = captureExtension(createNavigationExtension())
      const tool = ext.tools.get('open_workspace')!
      expect(tool).toBeDefined()

      // Empty workspaceId -> isError: true with available workspaces hint
      const empty = await tool.execute(
        'call-empty',
        { workspaceId: '' },
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir, sessionId: 'sess-2' })
      )
      expect(empty.isError).toBe(true)
      expect(openWorkspace).not.toHaveBeenCalled()

      // Valid workspaceId -> calls bridge with string target + sessionId
      const ok = await tool.execute(
        'call-ok',
        { workspaceId: 'board' },
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir, sessionId: 'sess-2' })
      )
      expect(openWorkspace).toHaveBeenCalledWith('board', { sessionId: 'sess-2' })
      expect(ok.isError).toBeUndefined()
      expect((ok.content[0] as { text: string }).text).toContain('Board')
      expect(ok.details).toMatchObject({
        workspaceId: 'board',
        extensionId: 'ext-board',
        label: 'Board'
      })

      // Unknown workspaceId -> isError: true and includes available workspaces hint
      const failed = await tool.execute(
        'call-fail',
        { workspaceId: 'nonexistent' },
        undefined,
        undefined,
        makeToolCtx({ cwd: projectDir, sessionId: 'sess-2' })
      )
      expect(failed.isError).toBe(true)
      const failText = (failed.content[0] as { text: string }).text
      expect(failText).toContain("Workspace 'nonexistent' is not installed.")
      expect(failText).toContain('files')
      expect(failText).toContain('board')
    })
  })

  describe('replacement isolation, built-in settings toggle, and voice prompt', () => {
    let agentDir: string
    let userDataDir: string
    let vm: ProjectManager
    let authManager: PiAuthManager
    let extManager: PiframeExtensionManager
    let service: PiSdkService

    beforeEach(() => {
      agentDir = path.join(tempDir, 'pi-agent')
      userDataDir = path.join(tempDir, 'piframe-home')
      mkdirSync(agentDir, { recursive: true })
      mkdirSync(userDataDir, { recursive: true })

      vm = new ProjectManager({ piframeHomeDir: userDataDir })
      vm.open(projectDir)
      authManager = new PiAuthManager({ agentDir })
      extManager = new PiframeExtensionManager()
      service = new PiSdkService(vm, {
        authManager,
        extensionManager: extManager,
        agentDir
      })
    })

    afterEach(async () => {
      await service.dispose()
      await extManager.dispose()
      await authManager.dispose()
      vm.close()
    })

    it('replaces ONLY builtin:awareness when a custom extension registers get_active_file while keeping builtin:navigation loaded', async () => {
      const customExtDir = path.join(agentDir, 'extensions')
      mkdirSync(customExtDir, { recursive: true })
      writeFileSync(
        path.join(customExtDir, 'custom-awareness.js'),
        `export default function (pi) {
          pi.registerTool({
            name: 'get_active_file',
            label: 'Custom Active File',
            description: 'Custom replacement for get_active_file',
            parameters: { type: 'object', properties: {}, additionalProperties: false },
            async execute() {
              return { content: [{ type: 'text', text: 'custom' }], details: {} }
            }
          })
        }\n`,
        'utf8'
      )

      const settingsManager = SettingsManager.create(projectDir, agentDir)
      const loader = new DefaultResourceLoader({
        cwd: projectDir,
        agentDir,
        settingsManager,
        extensionFactories: createPiBuiltInExtensions({ agentDir })
      })
      await loader.reload()

      const loaded = loader.getExtensions()
      const warnings = loaded.warnings ?? []
      expect(
        warnings.some((w) => w.warning.includes('built-in extension `awareness` was not loaded'))
      ).toBe(true)
      expect(
        warnings.some((w) => w.warning.includes('built-in extension `navigation` was not loaded'))
      ).toBe(false)

      const extensionPaths = loaded.extensions.map((e) => e.path)
      expect(extensionPaths).not.toContain('builtin:awareness')
      expect(extensionPaths).toContain('builtin:navigation')

      const allToolNames = new Set(
        loaded.extensions.flatMap((e) => [...e.tools.keys()])
      )
      // Custom extension supplies get_active_file; builtin:awareness's other tools are omitted
      expect(allToolNames.has('get_active_file')).toBe(true)
      expect(allToolNames.has('get_active_workspace')).toBe(false)
      expect(allToolNames.has('get_navigation_history')).toBe(false)

      // builtin:navigation remains completely intact
      expect(allToolNames.has('list_workspaces')).toBe(true)
      expect(allToolNames.has('open_file')).toBe(true)
      expect(allToolNames.has('open_workspace')).toBe(true)
    })

    it('lists awareness and navigation in built-in extensions and allows independent enable/disable toggling', async () => {
      const initial = await service.listBuiltinExtensions()
      expect(initial.map((b) => b.id)).toEqual([
        'mcp',
        'codemode',
        'tool-search',
        'awareness',
        'navigation'
      ])
      expect(initial.every((b) => b.globalEnabled && b.effectiveEnabled)).toBe(true)
      expect((await service.listCommands()).some((c) => c.name === 'awareness')).toBe(true)

      // Disable awareness globally -> navigation stays enabled, /awareness disappears
      const afterAwarenessOff = await service.setBuiltinExtensionState(
        'awareness',
        'user',
        'disabled'
      )
      expect(afterAwarenessOff.find((b) => b.id === 'awareness')?.effectiveEnabled).toBe(false)
      expect(afterAwarenessOff.find((b) => b.id === 'navigation')?.effectiveEnabled).toBe(true)
      expect((await service.listCommands()).some((c) => c.name === 'awareness')).toBe(false)

      // Disable navigation globally, then re-enable it only for This Project
      const afterNavOff = await service.setBuiltinExtensionState('navigation', 'user', 'disabled')
      expect(afterNavOff.find((b) => b.id === 'navigation')?.globalEnabled).toBe(false)
      expect(afterNavOff.find((b) => b.id === 'navigation')?.effectiveEnabled).toBe(false)

      const afterNavProjectOn = await service.setBuiltinExtensionState(
        'navigation',
        'project',
        'enabled'
      )
      expect(afterNavProjectOn.find((b) => b.id === 'navigation')?.projectOverride).toBe('enabled')
      expect(afterNavProjectOn.find((b) => b.id === 'navigation')?.effectiveEnabled).toBe(true)
      expect(afterNavProjectOn.find((b) => b.id === 'awareness')?.effectiveEnabled).toBe(false)
    })

    it('DEFAULT_VOICE_SYSTEM_PROMPT explicitly instructs delegating UI navigation', () => {
      expect(DEFAULT_VOICE_SYSTEM_PROMPT).toMatch(/open(ing)? files/i)
      expect(DEFAULT_VOICE_SYSTEM_PROMPT).toMatch(/switch(ing)? workspaces/i)
      expect(DEFAULT_VOICE_SYSTEM_PROMPT).toMatch(/extension views/i)
      expect(DEFAULT_VOICE_SYSTEM_PROMPT).toMatch(/cards/i)
      expect(DEFAULT_VOICE_SYSTEM_PROMPT).toMatch(/filters/i)
      expect(DEFAULT_VOICE_SYSTEM_PROMPT).toMatch(/lessons/i)
      expect(DEFAULT_VOICE_SYSTEM_PROMPT).toMatch(/documents/i)
      expect(DEFAULT_VOICE_SYSTEM_PROMPT).toMatch(/review/i)
    })
  })
})
