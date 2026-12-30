// @vitest-environment jsdom

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { activate } from '../src/main/index'
import { SpacesStore } from '../src/main/store'
import {
  EVENT_SPACES_CHANGED,
  EXTENSION_ID,
  type BackendRpcHandler,
  type ChatQuote,
  type PiframeMainContext,
  type WorkspaceExtensionContext
} from '../src/shared/types'
import { SpacesApp } from '../src/renderer/SpacesApp'
import type { SceneViewer3DProps } from '../src/renderer/viewer3d/SceneViewer3D'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface MockHarness {
  vaultDir: string
  store: SpacesStore
  ctx: WorkspaceExtensionContext
  rpcCallSpy: ReturnType<typeof vi.fn>
  askAboutSpy: ReturnType<typeof vi.fn>
  emitEvent: (event: string, payload?: unknown) => void
  triggerNavigate: (command: { action: string; payload?: unknown }) => Promise<unknown>
  setRpcInterceptor: (
    fn: ((method: string, params: unknown, next: () => Promise<unknown>) => Promise<unknown>) | null
  ) => void
  cleanup: () => void
}

function createHarness(): MockHarness {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-spaces-ui-'))
  const rpcHandlers = new Map<string, BackendRpcHandler>()
  const eventListeners = new Set<(e: { extensionId: string; event: string; payload?: unknown }) => void>()
  const navListeners = new Set<(cmd: { action: string; payload?: unknown }) => unknown>()
  const themeListeners = new Set<(theme: WorkspaceExtensionContext['theme']) => void>()
  const settingsData = new Map<string, unknown>()
  let interceptor:
    | ((method: string, params: unknown, next: () => Promise<unknown>) => Promise<unknown>)
    | null = null

  const emitEvent = (event: string, payload?: unknown) => {
    const evt = { extensionId: EXTENSION_ID, event, payload }
    for (const listener of Array.from(eventListeners)) {
      listener(evt)
    }
  }

  const mainCtx: PiframeMainContext = {
    extensionId: EXTENSION_ID,
    extensionDir: vaultDir,
    vaultPath: vaultDir,
    registerRpc: (method, handler) => {
      rpcHandlers.set(method, handler)
    },
    emit: emitEvent,
    settings: {
      getAll: () => Object.fromEntries(settingsData),
      get: (key) => settingsData.get(key),
      set: (key, value) => {
        settingsData.set(key, value)
      },
      delete: (key) => {
        settingsData.delete(key)
      },
      reset: () => settingsData.clear()
    },
    services: {
      register: () => () => {},
      has: () => false,
      list: () => [],
      call: async () => {
        throw new Error('not implemented')
      },
      onChanged: () => () => {}
    },
    fileLayer: {
      getStatus: () => ({
        registered: false,
        extensionId: null,
        label: null,
        initialized: false,
        locked: false,
        promptEntryUrl: null,
        protectedFileCount: 0
      }),
      onStatusChanged: () => () => {},
      lock: () => {}
    },
    registerFileTreeContextActions: () => () => {}
  }

  const deactivateMain = activate(mainCtx)
  const store = new SpacesStore(vaultDir)

  const rpcCallSpy = vi.fn(async (method: string, params?: unknown) => {
    const next = async () => {
      const handler = rpcHandlers.get(method)
      if (!handler) throw new Error(`Unknown RPC method: ${method}`)
      return await handler(params)
    }
    if (interceptor) {
      return await interceptor(method, params, next)
    }
    return await next()
  })

  const askAboutSpy = vi.fn((_quote: ChatQuote) => {})

  const ctx: WorkspaceExtensionContext = {
    kind: 'workspace',
    extensionId: EXTENSION_ID,
    workspaceId: 'spaces',
    vaultPath: vaultDir,
    theme: {
      theme: 'bond',
      effectiveAppearance: 'dark',
      reducedTransparency: false
    },
    textScale: 1,
    vault: {
      getTree: async () => [],
      watch: () => () => {}
    },
    rpc: {
      call: rpcCallSpy as WorkspaceExtensionContext['rpc']['call'],
      onEvent: (handler) => {
        eventListeners.add(handler)
        return () => eventListeners.delete(handler)
      }
    },
    settings: {
      getAll: async () => Object.fromEntries(settingsData),
      get: async <T,>(key: string) => settingsData.get(key) as T | undefined,
      set: async (key, value) => {
        settingsData.set(key, value)
      },
      delete: async (key) => {
        settingsData.delete(key)
      },
      reset: async () => settingsData.clear()
    },
    services: {
      has: async () => false,
      list: async () => [],
      call: async () => {
        throw new Error('not implemented')
      },
      onChanged: () => () => {}
    },
    fileLayer: {
      getStatus: async () => ({
        registered: false,
        extensionId: null,
        label: null,
        initialized: false,
        locked: false,
        promptEntryUrl: null,
        protectedFileCount: 0
      }),
      onStatusChanged: () => () => {},
      requestAuth: async () => false,
      lock: async () => {}
    },
    navigation: {
      onNavigate: (handler) => {
        navListeners.add(handler as (cmd: { action: string; payload?: unknown }) => unknown)
        return () => navListeners.delete(handler as (cmd: { action: string; payload?: unknown }) => unknown)
      }
    } as WorkspaceExtensionContext['navigation'],
    chat: {
      askAbout: askAboutSpy,
      openChat: vi.fn()
    },
    onThemeChange: (handler) => {
      themeListeners.add(handler)
      return () => themeListeners.delete(handler)
    },
    onTextScaleChange: () => () => {},
    onUpdateTextScale: () => {},
    onRevealInFinder: () => {},
    onOpenExternal: async () => {},
    onSelectFile: () => {},
    onOpenWorkspace: () => {},
    onOpenSettings: () => {}
  }

  return {
    vaultDir,
    store,
    ctx,
    rpcCallSpy,
    askAboutSpy,
    emitEvent,
    triggerNavigate: async (command) => {
      const results = []
      for (const listener of Array.from(navListeners)) {
        results.push(await listener(command))
      }
      return results[0]
    },
    setRpcInterceptor: (fn) => {
      interceptor = fn
    },
    cleanup: () => {
      deactivateMain()
      fs.rmSync(vaultDir, { recursive: true, force: true })
    }
  }
}

function StubViewer3D({ floors, activeFloorId, selection, diff, onSelect }: SceneViewer3DProps) {
  return (
    <div
      data-testid="stub-viewer-3d"
      data-floor-count={floors.length}
      data-active-floor={activeFloorId}
      data-selection={selection ? `${selection.kind}:${selection.id}` : ''}
      data-diff-added={diff ? diff.counts.added : ''}
      data-diff-modified={diff ? diff.counts.modified : ''}
      data-diff-removed={diff ? diff.counts.removed : ''}
    >
      <button
        type="button"
        data-testid="stub-3d-select-wall"
        onClick={() => {
          const floor = floors.find((f) => f.id === activeFloorId) ?? floors[0]
          const w = floor?.walls[0]
          if (w) onSelect({ kind: 'wall', id: w.id })
        }}
      >
        Select First Wall
      </button>
    </div>
  )
}

function setInputValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function clickButtonByText(root: ParentNode, text: string | RegExp): HTMLButtonElement {
  const buttons = Array.from(root.querySelectorAll('button'))
  const match = buttons.find((btn) => {
    const label = btn.textContent?.trim() ?? ''
    return typeof text === 'string' ? label === text : text.test(label)
  })
  if (!match) {
    throw new Error(`Button not found for ${String(text)}. Available: ${buttons.map((b) => b.textContent?.trim()).join(', ')}`)
  }
  match.click()
  return match
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 15))
  })
}

function seedWallInSpace(store: SpacesStore) {
  const created = store.createSpace({ name: 'Main Apartment', kind: 'apartment' })
  const floorId = created.scenario.floors[0].id
  store.upsertWalls(created.space.id, created.scenario.id, floorId, [
    {
      id: 'wall-north',
      start: { x: 0, y: 0 },
      end: { x: 4000, y: 0 },
      thicknessMm: 200,
      core: { material: 'concrete', loadBearing: true },
      leftFinish: { material: 'paint', color: '#eceae4' },
      rightFinish: { material: 'plaster', color: '#e8e5de' }
    }
  ])
  return { spaceId: created.space.id, scenarioId: created.scenario.id, floorId }
}

describe('SpacesApp workspace UI & lifecycle', () => {
  let harness: MockHarness
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    localStorage.clear()
    harness = createHarness()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    document.body.innerHTML = ''
    harness.cleanup()
  })

  it('shows empty vault StateCard, creates first space, edits wall thickness & Left Finish, persists RPC, and supports Undo/Redo', async () => {
    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()

    // Empty StateCard visible
    expect(container.textContent).toMatch(/No spaces yet/i)

    // Click Create Space button inside StateCard -> dialog opens in document.body portal
    await act(async () => {
      clickButtonByText(container, /Create Space|New Space/i)
    })
    await flush()

    const nameInput = document.body.querySelector('input[aria-label="Space name"]') as HTMLInputElement
    expect(nameInput).toBeTruthy()
    await act(async () => {
      setInputValue(nameInput, 'Studio Loft')
    })
    await act(async () => {
      clickButtonByText(document.body, /^Create$/i)
    })
    await flush()

    // Space created in store
    const index = harness.store.getIndex()
    expect(index).toHaveLength(1)
    expect(index[0].name).toBe('Studio Loft')
    const { space, scenario } = harness.store.getSpace(index[0].id)
    const floorId = scenario.floors[0].id

    // Add a wall via store & emit change event so workspace syncs live
    harness.store.upsertWalls(space.id, scenario.id, floorId, [
      {
        id: 'wall-1',
        start: { x: 0, y: 0 },
        end: { x: 4000, y: 0 },
        thicknessMm: 200,
        core: { material: 'brick', loadBearing: false },
        leftFinish: { material: 'paint', color: '#eceae4' },
        rightFinish: { material: 'plaster', color: '#e8e5de' }
      }
    ])
    await act(async () => {
      harness.emitEvent(EVENT_SPACES_CHANGED, { spaceId: space.id, scenarioId: scenario.id, floorId })
    })
    await flush()

    // Select wall via stub 3D viewer button
    await act(async () => {
      const btn = container.querySelector('[data-testid="stub-3d-select-wall"]') as HTMLButtonElement
      btn.click()
    })
    await flush()

    // Edit Thickness (display unit defaults to 'cm': 20 cm -> 30 cm = 300 mm)
    const thicknessInput = container.querySelector('input[aria-label="Thickness"]') as HTMLInputElement
    expect(thicknessInput).toBeTruthy()
    expect(thicknessInput.value).toBe('20 cm')
    await act(async () => {
      thicknessInput.focus()
      setInputValue(thicknessInput, '30 cm')
      thicknessInput.blur()
    })
    await flush()

    // Verify persisted thickness
    let persistedWall = harness.store.getSpace(space.id, scenario.id).scenario.floors[0].walls[0]
    expect(persistedWall.thicknessMm).toBe(300)

    // Edit Left Finish material -> ceramic-tile
    const leftFinishSelect = container.querySelector(
      'select[aria-label="Left finish material"]'
    ) as HTMLSelectElement
    expect(leftFinishSelect).toBeTruthy()
    await act(async () => {
      setInputValue(leftFinishSelect, 'ceramic-tile')
    })
    await flush()

    persistedWall = harness.store.getSpace(space.id, scenario.id).scenario.floors[0].walls[0]
    expect(persistedWall.leftFinish.material).toBe('ceramic-tile')

    // Undo (Cmd+Z) restores Left Finish material
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }))
    })
    await flush()
    persistedWall = harness.store.getSpace(space.id, scenario.id).scenario.floors[0].walls[0]
    expect(persistedWall.leftFinish.material).toBe('paint')
    expect(persistedWall.thicknessMm).toBe(300)

    // Undo (Cmd+Z) again restores thickness
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }))
    })
    await flush()
    persistedWall = harness.store.getSpace(space.id, scenario.id).scenario.floors[0].walls[0]
    expect(persistedWall.thicknessMm).toBe(200)

    // Redo (Cmd+Shift+Z) reapplies thickness
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'z', metaKey: true, shiftKey: true, bubbles: true })
      )
    })
    await flush()
    persistedWall = harness.store.getSpace(space.id, scenario.id).scenario.floors[0].walls[0]
    expect(persistedWall.thicknessMm).toBe(300)
  })

  it('toggles Lock As-Built to disable editing controls, then branches a Scenario to unlock editing and show Diff overlay summary', async () => {
    const seeded = seedWallInSpace(harness.store)

    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()

    // Select wall
    await act(async () => {
      ;(container.querySelector('[data-testid="stub-3d-select-wall"]') as HTMLButtonElement).click()
    })
    await flush()

    // Click Lock As-Built
    await act(async () => {
      clickButtonByText(container, /Lock As-Built/i)
    })
    await flush()

    expect(
      harness.store.getSpace(seeded.spaceId, seeded.scenarioId).space.scenarios[0].isLocked
    ).toBe(true)

    const thicknessInput = container.querySelector('input[aria-label="Thickness"]') as HTMLInputElement
    expect(thicknessInput.disabled).toBe(true)

    // Attempt mutation via Cmd+Z or Delete should do nothing while locked
    const callsBeforeLockedDelete = harness.rpcCallSpy.mock.calls.filter(
      ([m]) => m === 'spaces.replaceFloor'
    ).length
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    })
    await flush()
    expect(
      harness.rpcCallSpy.mock.calls.filter(([m]) => m === 'spaces.replaceFloor').length
    ).toBe(callsBeforeLockedDelete)
    expect(harness.store.getSpace(seeded.spaceId, seeded.scenarioId).scenario.floors[0].walls).toHaveLength(1)

    expect(container.textContent).not.toMatch(/locked read-only/i)

    // Branch a new scenario from the Spaces actions menu
    await act(async () => {
      ;(container.querySelector('button[aria-label="Spaces actions"]') as HTMLButtonElement).click()
    })
    await flush()
    await act(async () => {
      clickButtonByText(document.body, /New Scenario/i)
    })
    await flush()

    const scenNameInput = document.body.querySelector(
      'input[aria-label="Scenario name"]'
    ) as HTMLInputElement
    expect(scenNameInput).toBeTruthy()
    await act(async () => {
      setInputValue(scenNameInput, 'Kitchen Renovation')
    })
    await act(async () => {
      clickButtonByText(document.body, /^Create Scenario$/i)
    })
    await flush()

    // Now on new scenario: unlocked & editing enabled
    const unlockedThickness = container.querySelector('input[aria-label="Thickness"]') as HTMLInputElement
    expect(unlockedThickness).toBeTruthy()
    expect(unlockedThickness.disabled).toBe(false)

    // Modify thickness in branch
    await act(async () => {
      unlockedThickness.focus()
      setInputValue(unlockedThickness, '25 cm')
      unlockedThickness.blur()
    })
    await flush()

    // Enable Diff overlay
    await act(async () => {
      clickButtonByText(container, /Diff/i)
    })
    await flush()

    const viewer = container.querySelector('[data-testid="stub-viewer-3d"]') as HTMLElement
    expect(viewer.dataset.diffModified).toBe('1')
    expect(container.textContent).toMatch(/1 modified/i)
  })

  it('does not render any Ask Pi floating button in the workspace stage', async () => {
    seedWallInSpace(harness.store)

    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()

    await act(async () => {
      ;(container.querySelector('[data-testid="stub-3d-select-wall"]') as HTMLButtonElement).click()
    })
    await flush()

    expect(container.querySelector('.pf-ask-about')).toBeNull()
    expect(container.textContent).not.toMatch(/Ask Pi/i)
  })

  it('Review Focus #5: discards stale out-of-order spaces.getSpace responses after a newer EVENT_SPACES_CHANGED refresh', async () => {
    const seeded = seedWallInSpace(harness.store)
    let resolveStaleGetSpace: ((value: unknown) => void) | null = null
    let getSpaceCallCount = 0

    harness.setRpcInterceptor(async (method, params, next) => {
      if (method === 'spaces.getSpace') {
        getSpaceCallCount += 1
        const callIndex = getSpaceCallCount
        if (callIndex === 1) {
          const snapshot = await next()
          return await new Promise((resolve) => {
            resolveStaleGetSpace = () => resolve(snapshot)
          })
        }
      }
      return await next()
    })

    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()
    expect(getSpaceCallCount).toBe(1)
    expect(resolveStaleGetSpace).toBeTruthy()

    // Newer state arrives on disk (wall thickness updated to 350 mm) and emits EVENT_SPACES_CHANGED
    harness.store.upsertWalls(seeded.spaceId, seeded.scenarioId, seeded.floorId, [
      { id: 'wall-north', thicknessMm: 350 }
    ])
    await act(async () => {
      harness.emitEvent(EVENT_SPACES_CHANGED, {
        spaceId: seeded.spaceId,
        scenarioId: seeded.scenarioId,
        floorId: seeded.floorId
      })
    })
    await flush()
    expect(getSpaceCallCount).toBeGreaterThanOrEqual(2)

    // Select wall and confirm newer 35 cm thickness is shown
    await act(async () => {
      ;(container.querySelector('[data-testid="stub-3d-select-wall"]') as HTMLButtonElement).click()
    })
    await flush()
    expect((container.querySelector('input[aria-label="Thickness"]') as HTMLInputElement).value).toBe('35 cm')

    // Now resolve the stale first getSpace response (which still has 200 mm)
    await act(async () => {
      resolveStaleGetSpace?.(null)
    })
    await flush()

    // Newer state MUST remain intact!
    expect((container.querySelector('input[aria-label="Thickness"]') as HTMLInputElement).value).toBe('35 cm')
  })

  it('Review Focus #5: ignores window keydown shortcuts when mounted inside [inert]', async () => {
    const seeded = seedWallInSpace(harness.store)
    const inertWrapper = document.createElement('div')
    inertWrapper.setAttribute('inert', '')
    document.body.appendChild(inertWrapper)
    inertWrapper.appendChild(container)

    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()

    // Select wall directly via navigation API
    await act(async () => {
      await harness.triggerNavigate({
        action: 'navigate',
        payload: {
          spaceId: seeded.spaceId,
          scenarioId: seeded.scenarioId,
          floorId: seeded.floorId,
          selection: { kind: 'wall', id: 'wall-north' }
        }
      })
    })
    await flush()

    const beforeCalls = harness.rpcCallSpy.mock.calls.length

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))
    })
    await flush()

    expect(harness.rpcCallSpy.mock.calls.length).toBe(beforeCalls)
    expect(harness.store.getSpace(seeded.spaceId, seeded.scenarioId).scenario.floors[0].walls).toHaveLength(1)
    const wallToolBtn = container.querySelector('button[aria-label="Wall (W)"]') as HTMLButtonElement
    expect(wallToolBtn?.getAttribute('aria-pressed')).not.toBe('true')
    inertWrapper.remove()
  })

  it('styles.css obeys AGENTS.md design-system tokens, 40px header, filled button padding-box, and :where() resets', () => {
    const cssPath = path.resolve(import.meta.dirname, '../src/renderer/styles.css')
    const css = fs.readFileSync(cssPath, 'utf8')
    expect(css).toContain('--pane-heading-height')
    expect(css).toContain('40px')
    expect(css).toContain('background-clip: padding-box')
    expect(css).toContain(':where(')
    expect(css).toContain('var(--pane-divider)')
    expect(css).toContain('var(--glass-card-bg')
    expect(css).toContain('var(--sheet-bg)')
    expect(css).toContain('.spaces-btn-danger-ghost')
    expect(css).toContain('align-items: end')
    expect(css).not.toContain('background: var(--card)')
  })

  it('Fix #1: in-flight loadSpace does not overwrite a newer optimistic local edit', async () => {
    const seeded = seedWallInSpace(harness.store)
    let resolveInFlightGetSpace: (() => void) | null = null
    let holdNextGetSpace = false

    harness.setRpcInterceptor(async (method, _params, next) => {
      if (method === 'spaces.getSpace' && holdNextGetSpace) {
        holdNextGetSpace = false
        const snapshot = await next()
        return await new Promise((resolve) => {
          resolveInFlightGetSpace = () => resolve(snapshot)
        })
      }
      return await next()
    })

    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()

    await act(async () => {
      ;(container.querySelector('[data-testid="stub-3d-select-wall"]') as HTMLButtonElement).click()
    })
    await flush()

    // Start an external refresh whose spaces.getSpace response still carries 200 mm
    holdNextGetSpace = true
    await act(async () => {
      harness.emitEvent(EVENT_SPACES_CHANGED, { spaceId: seeded.spaceId })
    })
    await flush()
    expect(resolveInFlightGetSpace).toBeTruthy()

    // User edits wall thickness optimistically to 30 cm (300 mm)
    const thicknessInput = container.querySelector('input[aria-label="Thickness"]') as HTMLInputElement
    await act(async () => {
      thicknessInput.focus()
      setInputValue(thicknessInput, '30 cm')
      thicknessInput.blur()
    })
    await flush()

    expect((container.querySelector('input[aria-label="Thickness"]') as HTMLInputElement).value).toBe('30 cm')

    // Now the stale 200 mm getSpace response resolves
    await act(async () => {
      resolveInFlightGetSpace?.()
    })
    await flush()

    // Optimistic local edit MUST survive in both UI and persisted store
    expect((container.querySelector('input[aria-label="Thickness"]') as HTMLInputElement).value).toBe('30 cm')
    expect(harness.store.getSpace(seeded.spaceId, seeded.scenarioId).scenario.floors[0].walls[0].thicknessMm).toBe(300)
  })

  it('Fix #2: UnitLengthInput commits exactly once on Enter and reverts with zero commit on Escape', async () => {
    const seeded = seedWallInSpace(harness.store)

    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()

    await act(async () => {
      ;(container.querySelector('[data-testid="stub-3d-select-wall"]') as HTMLButtonElement).click()
    })
    await flush()

    const beforeReplaceCalls = harness.rpcCallSpy.mock.calls.filter(
      ([m]) => m === 'spaces.replaceFloor'
    ).length

    const thicknessInput = container.querySelector('input[aria-label="Thickness"]') as HTMLInputElement
    await act(async () => {
      thicknessInput.focus()
      setInputValue(thicknessInput, '35 cm')
      thicknessInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flush()

    const afterEnterCalls = harness.rpcCallSpy.mock.calls.filter(
      ([m]) => m === 'spaces.replaceFloor'
    ).length
    expect(afterEnterCalls - beforeReplaceCalls).toBe(1)
    expect(harness.store.getSpace(seeded.spaceId, seeded.scenarioId).scenario.floors[0].walls[0].thicknessMm).toBe(350)

    await act(async () => {
      thicknessInput.focus()
      setInputValue(thicknessInput, '99 cm')
      thicknessInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flush()

    const afterEscapeCalls = harness.rpcCallSpy.mock.calls.filter(
      ([m]) => m === 'spaces.replaceFloor'
    ).length
    expect(afterEscapeCalls).toBe(afterEnterCalls)
    expect(thicknessInput.value).toBe('35 cm')
    expect(harness.store.getSpace(seeded.spaceId, seeded.scenarioId).scenario.floors[0].walls[0].thicknessMm).toBe(350)
  })

  it('Fix #3: Split at Midpoint pushes an independent Undo entry without reverting prior edits', async () => {
    const seeded = seedWallInSpace(harness.store)

    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()

    await act(async () => {
      ;(container.querySelector('[data-testid="stub-3d-select-wall"]') as HTMLButtonElement).click()
    })
    await flush()

    // Edit wall thickness 200 -> 300 (Undo entry #1)
    const thicknessInput = container.querySelector('input[aria-label="Thickness"]') as HTMLInputElement
    await act(async () => {
      thicknessInput.focus()
      setInputValue(thicknessInput, '30 cm')
      thicknessInput.blur()
    })
    await flush()

    // Split at Midpoint (Undo entry #2)
    await act(async () => {
      clickButtonByText(container, /^Split at Midpoint$/i)
    })
    await flush()

    expect(harness.store.getSpace(seeded.spaceId, seeded.scenarioId).scenario.floors[0].walls).toHaveLength(2)

    // Undo once: restores unsplit single wall while keeping thickness 300 mm
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }))
    })
    await flush()

    let walls = harness.store.getSpace(seeded.spaceId, seeded.scenarioId).scenario.floors[0].walls
    expect(walls).toHaveLength(1)
    expect(walls[0].thicknessMm).toBe(300)

    // Undo second time: reverts thickness back to 200 mm
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }))
    })
    await flush()

    walls = harness.store.getSpace(seeded.spaceId, seeded.scenarioId).scenario.floors[0].walls
    expect(walls).toHaveLength(1)
    expect(walls[0].thicknessMm).toBe(200)
  })

  it('Fix #4: Undo occurring while splitWall is in flight ignores stale split UI merge and converges cleanly', async () => {
    const seeded = seedWallInSpace(harness.store)
    let releaseSplit: (() => void) | null = null

    harness.setRpcInterceptor(async (method, _params, next) => {
      if (method === 'spaces.splitWall') {
        const res = await next()
        return await new Promise((resolve) => {
          releaseSplit = () => resolve(res)
        })
      }
      return await next()
    })

    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()

    await act(async () => {
      ;(container.querySelector('[data-testid="stub-3d-select-wall"]') as HTMLButtonElement).click()
    })
    await flush()

    // Edit thickness 200 -> 300
    const thicknessInput = container.querySelector('input[aria-label="Thickness"]') as HTMLInputElement
    await act(async () => {
      thicknessInput.focus()
      setInputValue(thicknessInput, '30 cm')
      thicknessInput.blur()
    })
    await flush()

    // Start Split at Midpoint (held in flight)
    await act(async () => {
      clickButtonByText(container, /^Split at Midpoint$/i)
    })
    await flush()
    expect(releaseSplit).toBeTruthy()

    // Hit Undo while splitWall is in flight
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }))
    })
    await flush()

    // Release stale splitWall
    await act(async () => {
      releaseSplit?.()
    })
    await flush()

    const walls = harness.store.getSpace(seeded.spaceId, seeded.scenarioId).scenario.floors[0].walls
    expect(walls).toHaveLength(1)
    expect(walls[0].thicknessMm).toBe(200)
  })

  it('Fix #5: ConfirmDialog RPC error surfaces in error banner with no unhandled rejection', async () => {
    seedWallInSpace(harness.store)
    harness.setRpcInterceptor(async (method, _params, next) => {
      if (method === 'spaces.deleteSpace') {
        throw new Error('Disk is read-only')
      }
      return await next()
    })

    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()

    await act(async () => {
      ;(container.querySelector('button[aria-label="Spaces actions"]') as HTMLButtonElement).click()
    })
    await flush()

    await act(async () => {
      clickButtonByText(document.body, /Delete Space/i)
    })
    await flush()

    await act(async () => {
      clickButtonByText(document.body, /^Delete Space$/i)
    })
    await flush()

    expect(container.textContent).toContain('Disk is read-only')
  })

  it('Fix #6: removing trace underlay does not delete the asset file', async () => {
    const seeded = seedWallInSpace(harness.store)
    const tinyPng =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='
    const asset = harness.store.addAsset(seeded.spaceId, {
      kind: 'trace',
      filename: 'plan.png',
      base64: tinyPng
    })
    harness.store.upsertFloor(seeded.spaceId, seeded.scenarioId, {
      id: seeded.floorId,
      traceUnderlay: {
        assetPath: asset.assetPath,
        filename: 'plan.png',
        naturalWidthPx: 100,
        naturalHeightPx: 100,
        originXMm: 0,
        originYMm: 0,
        scaleMmPerPx: 10,
        rotationDeg: 0,
        opacity: 0.5,
        visible: true,
        locked: false
      }
    })

    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()

    await act(async () => {
      ;(container.querySelector('button[aria-label="Trace (T)"]') as HTMLButtonElement).click()
    })
    await flush()

    await act(async () => {
      clickButtonByText(container, /^Remove$/i)
    })
    await flush()

    expect(harness.rpcCallSpy.mock.calls.some(([m]) => m === 'spaces.deleteAsset')).toBe(false)
    expect(
      harness.store.getSpace(seeded.spaceId, seeded.scenarioId).scenario.floors[0].traceUnderlay
    ).toBeUndefined()
    // Asset remains readable for Undo and branched scenarios
    expect(harness.store.readAsset(seeded.spaceId, asset.assetPath).bytes).toBeGreaterThan(0)
  })

  it('Final Fix #1: deleting a wall detaches hosted UtilityPoints at their coordinates', async () => {
    const seeded = seedWallInSpace(harness.store)
    const { utilityPoints } = harness.store.upsertUtilities(
      seeded.spaceId,
      seeded.scenarioId,
      seeded.floorId,
      {
        points: [
          {
            id: 'up-outlet',
            system: 'electrical',
            kind: 'outlet',
            label: 'Wall Outlet',
            elevationMm: 300,
            wallId: 'wall-north',
            wallSide: 'left',
            wallOffsetMm: 1000
          }
        ]
      }
    )
    const placed = utilityPoints[0]

    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()

    await act(async () => {
      ;(container.querySelector('[data-testid="stub-3d-select-wall"]') as HTMLButtonElement).click()
    })
    await flush()

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    })
    await flush()

    const floorAfter = harness.store.getSpace(seeded.spaceId, seeded.scenarioId).scenario.floors[0]
    expect(floorAfter.walls).toHaveLength(0)
    expect(floorAfter.utilityPoints).toHaveLength(1)
    const detached = floorAfter.utilityPoints[0]
    expect(detached.x).toBe(placed.x)
    expect(detached.y).toBe(placed.y)
    expect(detached.elevationMm).toBe(placed.elevationMm)
    expect(detached.wallId).toBeUndefined()
    expect(detached.wallSide).toBeUndefined()
    expect(detached.wallOffsetMm).toBeUndefined()
    expect('wallId' in detached).toBe(false)
    expect('wallSide' in detached).toBe(false)
    expect('wallOffsetMm' in detached).toBe(false)
  })

  it('Final Fix #2: Delete keypress fires exactly 1 replaceFloor & 1 undo entry, and dialogs block PlanCanvas2D hotkeys', async () => {
    const seeded = seedWallInSpace(harness.store)

    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()

    await act(async () => {
      ;(container.querySelector('[data-testid="stub-3d-select-wall"]') as HTMLButtonElement).click()
    })
    await flush()

    // Select Wall tool too, then simulate an open dialog backdrop
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))
    })
    await flush()
    const wallToolBtn = container.querySelector('button[aria-label="Wall (W)"]') as HTMLButtonElement
    expect(wallToolBtn.getAttribute('aria-pressed')).toBe('true')

    const backdrop = document.createElement('div')
    backdrop.className = 'pf-dialog-backdrop'
    document.body.appendChild(backdrop)

    const callsBeforeModal = harness.rpcCallSpy.mock.calls.filter(
      ([m]) => m === 'spaces.replaceFloor'
    ).length
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    })
    await flush()

    expect(
      harness.rpcCallSpy.mock.calls.filter(([m]) => m === 'spaces.replaceFloor').length
    ).toBe(callsBeforeModal)
    expect(wallToolBtn.getAttribute('aria-pressed')).toBe('true')
    expect(
      (container.querySelector('[data-testid="stub-viewer-3d"]') as HTMLElement).dataset.selection
    ).toBe('wall:wall-north')

    backdrop.remove()

    const callsBeforeDelete = harness.rpcCallSpy.mock.calls.filter(
      ([m]) => m === 'spaces.replaceFloor'
    ).length
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    })
    await flush()

    const callsAfterDelete = harness.rpcCallSpy.mock.calls.filter(
      ([m]) => m === 'spaces.replaceFloor'
    ).length
    expect(callsAfterDelete - callsBeforeDelete).toBe(1)
    expect(harness.store.getSpace(seeded.spaceId, seeded.scenarioId).scenario.floors[0].walls).toHaveLength(0)

    const undoBtn = container.querySelector('button[aria-label="Undo"]') as HTMLButtonElement
    expect(undoBtn.disabled).toBe(false)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }))
    })
    await flush()

    expect(harness.store.getSpace(seeded.spaceId, seeded.scenarioId).scenario.floors[0].walls).toHaveLength(1)
    expect((container.querySelector('button[aria-label="Undo"]') as HTMLButtonElement).disabled).toBe(true)
  })

  it('Final Fix #3: switching space or scenario while a floor write is in flight loads the target cleanly', async () => {
    const spaceA = seedWallInSpace(harness.store)
    const optionB = harness.store.createScenario(spaceA.spaceId, { name: 'Option B' })
    const spaceB = harness.store.createSpace({ name: 'Studio B', kind: 'office' })

    const releases: Array<() => void> = []
    let holdReplace = false
    harness.setRpcInterceptor(async (method, _params, next) => {
      if (method === 'spaces.replaceFloor' && holdReplace) {
        const res = await next()
        return await new Promise((resolve) => {
          releases.push(() => resolve(res))
        })
      }
      return await next()
    })

    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()

    await act(async () => {
      ;(container.querySelector('[data-testid="stub-3d-select-wall"]') as HTMLButtonElement).click()
    })
    await flush()

    // Start in-flight write on Space A / As-Built, then switch scenario to Option B
    holdReplace = true
    const thicknessInput = container.querySelector('input[aria-label="Thickness"]') as HTMLInputElement
    await act(async () => {
      thicknessInput.focus()
      setInputValue(thicknessInput, '28 cm')
      thicknessInput.blur()
    })
    await flush()
    expect(releases).toHaveLength(1)

    const scenarioSelect = container.querySelector('select[aria-label="Active scenario"]') as HTMLSelectElement
    await act(async () => {
      setInputValue(scenarioSelect, optionB.scenario.id)
    })
    await flush()
    expect((container.querySelector('select[aria-label="Active scenario"]') as HTMLSelectElement).value).toBe(
      optionB.scenario.id
    )

    // Release first write, start another in-flight write on Option B, then switch to Space B
    await act(async () => {
      releases.shift()?.()
    })
    await flush()

    await act(async () => {
      ;(container.querySelector('[data-testid="stub-3d-select-wall"]') as HTMLButtonElement).click()
    })
    await flush()

    const optThickness = container.querySelector('input[aria-label="Thickness"]') as HTMLInputElement
    await act(async () => {
      optThickness.focus()
      setInputValue(optThickness, '32 cm')
      optThickness.blur()
    })
    await flush()
    expect(releases).toHaveLength(1)

    const spaceSelect = container.querySelector('select[aria-label="Active space"]') as HTMLSelectElement
    await act(async () => {
      setInputValue(spaceSelect, spaceB.space.id)
    })
    await flush()
    expect((container.querySelector('select[aria-label="Active space"]') as HTMLSelectElement).value).toBe(
      spaceB.space.id
    )

    await act(async () => {
      releases.shift()?.()
    })
    await flush()
    expect((container.querySelector('select[aria-label="Active space"]') as HTMLSelectElement).value).toBe(
      spaceB.space.id
    )
  })

  it('Final Fix #4: rejected spaces.replaceFloor rolls back UI and removes failed entry from undoStackRef', async () => {
    const seeded = seedWallInSpace(harness.store)
    let failNextReplace = false

    harness.setRpcInterceptor(async (method, _params, next) => {
      if (method === 'spaces.replaceFloor' && failNextReplace) {
        failNextReplace = false
        throw new Error('Disk write rejected')
      }
      return await next()
    })

    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()

    await act(async () => {
      ;(container.querySelector('[data-testid="stub-3d-select-wall"]') as HTMLButtonElement).click()
    })
    await flush()

    failNextReplace = true
    const thicknessInput = container.querySelector('input[aria-label="Thickness"]') as HTMLInputElement
    await act(async () => {
      thicknessInput.focus()
      setInputValue(thicknessInput, '45 cm')
      thicknessInput.blur()
    })
    await flush()

    expect(container.textContent).toContain('Disk write rejected')
    expect((container.querySelector('input[aria-label="Thickness"]') as HTMLInputElement).value).toBe('20 cm')
    expect(harness.store.getSpace(seeded.spaceId, seeded.scenarioId).scenario.floors[0].walls[0].thicknessMm).toBe(200)
    expect((container.querySelector('button[aria-label="Undo"]') as HTMLButtonElement).disabled).toBe(true)

    const replaceCallsBeforeUndo = harness.rpcCallSpy.mock.calls.filter(
      ([m]) => m === 'spaces.replaceFloor'
    ).length
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }))
    })
    await flush()
    expect(
      harness.rpcCallSpy.mock.calls.filter(([m]) => m === 'spaces.replaceFloor').length
    ).toBe(replaceCallsBeforeUndo)
  })

  it('Final Fix #5: FloorFormDialog accepts negative basement elevation and rejects non-positive slab thickness', async () => {
    const seeded = seedWallInSpace(harness.store)

    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()

    await act(async () => {
      ;(container.querySelector('button[aria-label="Spaces actions"]') as HTMLButtonElement).click()
    })
    await flush()

    await act(async () => {
      clickButtonByText(document.body, /Add Floor/i)
    })
    await flush()

    const nameInput = document.querySelector('input[aria-label="Floor name"]') as HTMLInputElement
    const levelInput = document.querySelector('input[aria-label="Level index"]') as HTMLInputElement
    const elevInput = document.querySelector('input[aria-label="Floor elevation"]') as HTMLInputElement
    const ceilingInput = document.querySelector('input[aria-label="Floor ceiling height"]') as HTMLInputElement
    const slabInput = document.querySelector('input[aria-label="Slab thickness"]') as HTMLInputElement

    await act(async () => {
      setInputValue(nameInput, 'Basement')
      setInputValue(levelInput, '-1')
      setInputValue(elevInput, '-280cm')
      setInputValue(ceilingInput, '250cm')
      setInputValue(slabInput, '0cm')
      clickButtonByText(document.body, /^Add Floor$/i)
    })
    await flush()
    expect(document.body.textContent).toContain('Slab thickness must be positive.')

    await act(async () => {
      setInputValue(slabInput, '-20cm')
      clickButtonByText(document.body, /^Add Floor$/i)
    })
    await flush()
    expect(document.body.textContent).toContain('Slab thickness must be positive.')

    await act(async () => {
      setInputValue(slabInput, '20cm')
      clickButtonByText(document.body, /^Add Floor$/i)
    })
    await flush()

    const floors = harness.store.getSpace(seeded.spaceId, seeded.scenarioId).scenario.floors
    const basement = floors.find((f) => f.name === 'Basement')
    expect(basement).toBeDefined()
    expect(basement?.levelIndex).toBe(-1)
    expect(basement?.elevationMm).toBe(-2800)
    expect(basement?.ceilingHeightMm).toBe(2500)
    expect(basement?.slabThicknessMm).toBe(200)
  })

  it('auto-switches from 3D mode to Split mode and shows a placement hint when selecting a catalog item or drafting tool', async () => {
    seedWallInSpace(harness.store)

    await act(async () => {
      root.render(<SpacesApp ctx={harness.ctx} Viewer3DComponent={StubViewer3D} />)
    })
    await flush()

    // Switch to 3D-only view
    await act(async () => {
      clickButtonByText(container, /^3D$/i)
    })
    await flush()
    expect(container.querySelector('.spaces-pane-2d')).toBeNull()
    expect(container.querySelector('.spaces-pane-3d')).not.toBeNull()

    // Open Catalog drawer and pick Sofa -> auto-switches to Split view and shows placement hint
    await act(async () => {
      ;(container.querySelector('button[aria-label="Catalog"]') as HTMLButtonElement).click()
    })
    await flush()
    await act(async () => {
      clickButtonByText(container, /^Sofa/i)
    })
    await flush()

    expect(container.querySelector('.spaces-pane-2d')).not.toBeNull()
    expect(container.querySelector('.spaces-pane-3d')).not.toBeNull()
    const hint = container.querySelector('.spaces-tool-hint')
    expect(hint?.textContent).toMatch(/Click on the 2D plan to place Sofa/i)
  })
})
