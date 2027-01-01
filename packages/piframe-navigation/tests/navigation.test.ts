import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createWorkspaceNavigationTool,
  getHostNavigationBridge,
  navigateWorkspace,
  resolveHostNavigation,
  resolveSessionId,
  subscribeWorkspaceNavigation,
  type ExtensionNavigationApi,
  type HostNavigationBridge,
  type WorkspaceNavigationHandler
} from '../src/index.js'

describe('@piframe/navigation', () => {
  afterEach(() => {
    delete (globalThis as { __PIFRAME__?: unknown }).__PIFRAME__
  })

  it('extracts sessionId from ctx.ui.piframe.sessionId and ignores blank/non-string values', () => {
    expect(resolveSessionId({ ui: { piframe: { sessionId: 'sess-1' } } })).toBe('sess-1')
    expect(resolveSessionId({ ui: { piframe: { sessionId: '   ' } } })).toBeUndefined()
    expect(resolveSessionId({})).toBeUndefined()
  })

  it('matches host navigation bridge only when projectPath realpath matches ctx.cwd', () => {
    const bridge = {
      apiVersion: 2,
      getProjectPath: () => '/tmp/project-a',
      navigation: {
        listWorkspaces: () => [],
        getActiveWorkspace: () => null,
        openFile: vi.fn(),
        openWorkspace: vi.fn(),
        navigateWorkspace: vi.fn()
      }
    } as unknown as HostNavigationBridge
    ;(globalThis as { __PIFRAME__?: HostNavigationBridge }).__PIFRAME__ = bridge

    expect(resolveHostNavigation({ cwd: '/tmp/project-a' })?.projectPath).toBe('/tmp/project-a')
    expect(getHostNavigationBridge({ cwd: '/tmp/project-a' })?.projectPath).toBe('/tmp/project-a')
    expect(resolveHostNavigation({ cwd: '/tmp/project-b' })).toBeNull()
    expect(resolveHostNavigation(undefined)?.projectPath).toBe('/tmp/project-a')
  })

  it('createWorkspaceNavigationTool returns host_unavailable error in standalone pi CLI without calling prepare after bridge check or cleanly before dispatch', async () => {
    const prepare = vi.fn(() => ({ action: 'open', payload: { id: '1' } }))
    const tool = createWorkspaceNavigationTool({
      name: 'demo_open',
      label: 'Demo Open',
      description: 'Open demo item',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      extensionId: 'piframe-demo',
      workspaceId: 'demo',
      extensionLabel: 'Demo',
      prepare
    })
    const res = await tool.execute('tc-1', {}, undefined, undefined, { cwd: '/tmp/project-a' })
    expect(res.isError).toBe(true)
    expect(res.content[0]?.text).toContain('piframe desktop app with this project open.')
    expect(prepare).not.toHaveBeenCalled()
  })

  it('createWorkspaceNavigationTool runs prepare validation before dispatching and aborts without touching UI on prepare error', async () => {
    const navigateWorkspaceMock = vi.fn()
    ;(globalThis as { __PIFRAME__?: unknown }).__PIFRAME__ = {
      apiVersion: 2,
      getProjectPath: () => '/tmp/project-a',
      navigation: { navigateWorkspace: navigateWorkspaceMock }
    }
    const tool = createWorkspaceNavigationTool({
      name: 'demo_open',
      label: 'Demo Open',
      description: 'Open demo item',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, additionalProperties: false },
      extensionId: 'piframe-demo',
      workspaceId: 'demo',
      extensionLabel: 'Demo',
      prepare: (params: { id?: string }) => {
        if (!params.id) return { error: 'Item not found.' }
        return { action: 'open', payload: { id: params.id }, summary: `Opened ${params.id}` }
      }
    })

    const bad = await tool.execute('tc-1', {}, undefined, undefined, { cwd: '/tmp/project-a' })
    expect(bad.isError).toBe(true)
    expect(bad.content[0]?.text).toBe('Item not found.')
    expect(navigateWorkspaceMock).not.toHaveBeenCalled()

    navigateWorkspaceMock.mockResolvedValueOnce({ ok: true, state: { opened: 'x1' } })
    const ok = await tool.execute(
      'tc-2',
      { id: 'x1' },
      undefined,
      undefined,
      { cwd: '/tmp/project-a', ui: { piframe: { sessionId: 's-42' } } }
    )
    expect(ok.isError).toBeFalsy()
    expect(navigateWorkspaceMock).toHaveBeenCalledWith(
      { extensionId: 'piframe-demo', workspaceId: 'demo', action: 'open', payload: { id: 'x1' } },
      { sessionId: 's-42' }
    )
    expect(ok.content[0]?.text).toBe('Opened x1')
  })

  it('subscribeWorkspaceNavigation dispatches to latest handlers via getter, normalizes void to { ok: true }, and rejects unknown actions', async () => {
    let registered: WorkspaceNavigationHandler | null = null
    const navApi: ExtensionNavigationApi = {
      onNavigate: (handler) => {
        registered = handler
        return () => {
          registered = null
        }
      }
    }
    let multiplier = 1
    const unsub = subscribeWorkspaceNavigation(navApi, () => ({
      ping: (payload: { n: number }) => ({ ok: true, state: { value: payload.n * multiplier } }),
      noop: () => undefined
    }))
    multiplier = 3

    expect(await registered?.({ action: 'ping', payload: { n: 4 } })).toEqual({
      ok: true,
      state: { value: 12 }
    })
    expect(await registered?.({ action: 'noop' })).toEqual({ ok: true })
    const unknown = await registered?.({ action: 'bogus' })
    expect(unknown).toEqual({ ok: false, error: "Unsupported navigation action 'bogus'." })

    unsub()
    expect(registered).toBeNull()
  })

  it('navigateWorkspace returns ok: false when host bridge is unavailable and forwards sessionId and timeoutMs when available', async () => {
    const missing = await navigateWorkspace(
      { cwd: '/tmp/project-a' },
      { extensionId: 'piframe-demo', workspaceId: 'demo', action: 'open' }
    )
    expect(missing.ok).toBe(false)
    expect(missing.error).toContain('piframe desktop app with this project open.')

    const navigateWorkspaceMock = vi.fn().mockResolvedValueOnce({ ok: true, state: { tab: 'home' } })
    ;(globalThis as { __PIFRAME__?: unknown }).__PIFRAME__ = {
      apiVersion: 2,
      getProjectPath: () => '/tmp/project-a',
      navigation: { navigateWorkspace: navigateWorkspaceMock }
    }

    const res = await navigateWorkspace<{ tab: string }>(
      { cwd: '/tmp/project-a', ui: { piframe: { sessionId: 'sess-9' } } },
      { extensionId: 'piframe-demo', workspaceId: 'demo', action: 'open', payload: { tab: 'home' } },
      { timeoutMs: 2500 }
    )
    expect(res).toEqual({ ok: true, state: { tab: 'home' } })
    expect(navigateWorkspaceMock).toHaveBeenCalledWith(
      { extensionId: 'piframe-demo', workspaceId: 'demo', action: 'open', payload: { tab: 'home' } },
      { sessionId: 'sess-9', timeoutMs: 2500 }
    )
  })

  it('createWorkspaceNavigationTool handles prepare throw, dispatch failure, formatSuccess, and defaults', async () => {
    const navigateWorkspaceMock = vi.fn()
    ;(globalThis as { __PIFRAME__?: unknown }).__PIFRAME__ = {
      apiVersion: 2,
      getProjectPath: () => '/tmp/project-a',
      navigation: { navigateWorkspace: navigateWorkspaceMock }
    }

    const tool = createWorkspaceNavigationTool({
      name: 'demo_nav',
      label: 'Demo Nav',
      description: 'Navigate demo',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      extensionId: 'piframe-demo',
      workspaceId: 'demo',
      timeoutMs: 4000,
      prepare: (params: { fail?: boolean; mode?: string }) => {
        if (params.fail) throw new Error('Boom in prepare')
        return { action: 'go', payload: { mode: params.mode }, details: { requested: params.mode } }
      },
      formatSuccess: (result, prepared) => `Navigated (${String(prepared.action)}): ${JSON.stringify(result.state)}`
    })

    expect(tool.executionMode).toBe('sequential')
    expect(tool.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    })

    const thrown = await tool.execute('tc-1', { fail: true }, undefined, undefined, { cwd: '/tmp/project-a' })
    expect(thrown.isError).toBe(true)
    expect(thrown.content[0]?.text).toBe('Boom in prepare')

    navigateWorkspaceMock.mockResolvedValueOnce({ ok: false, error: 'Workspace failed to mount' })
    const failed = await tool.execute('tc-2', { mode: 'edit' }, undefined, undefined, { cwd: '/tmp/project-a' })
    expect(failed.isError).toBe(true)
    expect(failed.content[0]?.text).toBe('Workspace failed to mount')
    expect(navigateWorkspaceMock).toHaveBeenCalledWith(
      { extensionId: 'piframe-demo', workspaceId: 'demo', action: 'go', payload: { mode: 'edit' } },
      { timeoutMs: 4000 }
    )

    navigateWorkspaceMock.mockResolvedValueOnce({ ok: true, state: { active: 'edit' } })
    const ok = await tool.execute('tc-3', { mode: 'edit' }, undefined, undefined, { cwd: '/tmp/project-a' })
    expect(ok.isError).toBeFalsy()
    expect(ok.content[0]?.text).toBe('Navigated (go): {"active":"edit"}')
  })

  it('subscribeWorkspaceNavigation catches thrown errors and safely no-ops when navApi is undefined', async () => {
    expect(subscribeWorkspaceNavigation(undefined, {})).toBeTypeOf('function')

    let registered: WorkspaceNavigationHandler | null = null
    const navApi: ExtensionNavigationApi = {
      onNavigate: (handler) => {
        registered = handler
        return () => {
          registered = null
        }
      }
    }
    subscribeWorkspaceNavigation(navApi, {
      explode: () => {
        throw new Error('Handler exploded')
      }
    })

    expect(await registered?.({ action: 'explode' })).toEqual({
      ok: false,
      error: 'Handler exploded'
    })

    subscribeWorkspaceNavigation(navApi, () => {
      throw new Error('Getter exploded')
    })

    expect(await registered?.({ action: 'anything' })).toEqual({
      ok: false,
      error: 'Getter exploded'
    })
  })
})
