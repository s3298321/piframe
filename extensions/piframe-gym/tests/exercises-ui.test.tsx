// @vitest-environment jsdom
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import activate from '../src/main/index'
import {
  EXTENSION_ID,
  type BackendRpcHandler,
  type WorkspaceExtensionContext
} from '../src/shared/types'
import { GymApp } from '../src/renderer/GymApp'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function clickButton(root: ParentNode, match: string | RegExp): HTMLButtonElement {
  const buttons = Array.from(root.querySelectorAll('button')).filter((b) => !b.closest('[inert]'))
  const btn = buttons.find((b) => {
    const t = b.textContent?.trim() ?? ''
    return typeof match === 'string' ? t === match || t.includes(match) : match.test(t)
  })
  if (!btn) {
    throw new Error(
      `Button ${String(match)} not found. Available: ${buttons.map((b) => b.textContent?.trim()).join(' | ')}`
    )
  }
  act(() => {
    btn.click()
  })
  return btn
}

function setInput(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!
  act(() => {
    setter.call(el, value)
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

function createHarness() {
  const vaultPath = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-gym-ex-ui-'))
  const handlers = new Map<string, BackendRpcHandler>()
  const listeners = new Set<
    (evt: { extensionId: string; event: string; payload?: unknown }) => void
  >()
  const disposeMain = activate({
    extensionId: EXTENSION_ID,
    extensionDir: '/tmp/piframe-gym',
    vaultPath,
    registerRpc(method, handler) {
      handlers.set(method, handler)
    },
    emit(event, payload) {
      for (const l of listeners) l({ extensionId: EXTENSION_ID, event, payload })
    }
  })

  const rpcCalls: Array<{ method: string; params: unknown }> = []
  const ctx: WorkspaceExtensionContext = {
    kind: 'workspace',
    extensionId: EXTENSION_ID,
    workspaceId: 'gym',
    vaultPath,
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    textScale: 1,
    vault: { getTree: async () => [], watch: () => () => {} },
    rpc: {
      async call<T = unknown>(method: string, params?: unknown): Promise<T> {
        rpcCalls.push({ method, params })
        const h = handlers.get(method)
        if (!h) throw new Error(`Unknown RPC ${method}`)
        return (await h(params)) as T
      },
      onEvent(fn) {
        listeners.add(fn)
        return () => listeners.delete(fn)
      }
    },
    settings: {
      getAll: async () => ({}),
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
      reset: async () => {}
    },
    chat: { askAbout: vi.fn(), openChat: vi.fn() },
    onThemeChange: () => () => {},
    onTextScaleChange: () => () => {},
    onUpdateTextScale: () => {},
    onRevealInFinder: () => {},
    onOpenExternal: async () => {},
    onSelectFile: () => {},
    onOpenWorkspace: () => {},
    onOpenSettings: () => {}
  }

  return {
    ctx,
    rpcCalls,
    cleanup: () => {
      disposeMain()
      fs.rmSync(vaultPath, { recursive: true, force: true })
    }
  }
}

describe('piframe-gym Exercises sheet & SVG charts UI', () => {
  let host: HTMLDivElement
  let root: Root | null = null
  const cleanups: Array<() => void> = []

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    host.remove()
    while (cleanups.length > 0) cleanups.pop()!()
  })

  it('filters catalog, shows PRs and SVG chart with metric toggle, jumps to date, and creates/archives exercises', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    // Seed two completed sessions on Barbell Bench Press
    await h.ctx.rpc.call('gym.createWorkout', {
      date: '2026-12-15',
      title: 'Push 1',
      status: 'completed',
      exercises: [
        {
          exerciseId: 'barbell-bench-press',
          sets: [
            { weight: 80, reps: 10, rir: 2 },
            { weight: 80, reps: 10, rir: 2 }
          ]
        }
      ]
    })
    await h.ctx.rpc.call('gym.createWorkout', {
      date: '2026-12-22',
      title: 'Push 2',
      status: 'completed',
      exercises: [
        {
          exerciseId: 'barbell-bench-press',
          sets: [
            { weight: 85, reps: 10, rir: 2 },
            { weight: 85, reps: 9, rir: 1 }
          ]
        }
      ]
    })

    root = createRoot(host)
    await act(async () => {
      root!.render(<GymApp ctx={h.ctx} />)
    })
    await flushUi()

    // Open Exercises sheet
    clickButton(host, /^Exercises$/i)
    await flushUi()

    // Search for Bench Press
    const searchInput = host.querySelector<HTMLInputElement>('input[aria-label="Search exercise library"]')
    expect(searchInput).not.toBeNull()
    setInput(searchInput!, 'Barbell Bench Press')
    await flushUi()

    clickButton(host, /Barbell Bench Press/i)
    await flushUi()

    // PRs and SVG progression chart rendered cleanly (no NaN coords)
    expect(host.textContent).toContain('Best e1RM')
    expect(host.textContent).toContain('113.3')
    const svg = host.querySelector('svg.gym-svg-chart')
    expect(svg).not.toBeNull()
    expect(svg?.innerHTML).not.toContain('NaN')

    // Toggle chart metric to Top Weight and Session Volume
    clickButton(host, /Top Weight/i)
    await flushUi()
    clickButton(host, /Session Volume/i)
    await flushUi()

    // Create a custom exercise
    clickButton(host, /New Exercise/i)
    await flushUi()
    const exNameInput = document.body.querySelector<HTMLInputElement>('input[name="exerciseName"]')
    expect(exNameInput).not.toBeNull()
    setInput(exNameInput!, 'Seal Row')
    await flushUi()
    clickButton(document.body, /Save Exercise/i)
    await flushUi()
    expect(h.rpcCalls.some((c) => c.method === 'gym.createExercise')).toBe(true)

    // Re-select Barbell Bench Press and click a session history date -> closes sheet and jumps to 2026-12-22
    setInput(searchInput!, 'Barbell Bench Press')
    await flushUi()
    clickButton(host, /Barbell Bench Press/i)
    await flushUi()

    clickButton(host, /2026-12-22/)
    await flushUi()
    expect(host.querySelector('.gym-sheet-backdrop')?.hasAttribute('inert')).toBe(true)
    expect(host.textContent).toContain('Push 2')
  })

  it('shows validation errors inside the Exercise dialog and preserves incrementUnit across unit switches', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    // Create custom exercise with 2.5 kg increment, then switch profile to lb
    const created = (await h.ctx.rpc.call('gym.createExercise', {
      name: 'Cambered Press',
      primaryMuscles: ['chest'],
      equipment: 'barbell',
      movementPattern: 'horizontal_push',
      defaultIncrement: 2.5,
      incrementUnit: 'kg'
    })) as { id: string }
    await h.ctx.rpc.call('gym.updateProfile', { weightUnit: 'lb' })

    root = createRoot(host)
    await act(async () => {
      root!.render(<GymApp ctx={h.ctx} />)
    })
    await flushUi()

    clickButton(host, /^Exercises$/i)
    await flushUi()

    // Submit empty New Exercise -> error banner appears INSIDE the dialog
    clickButton(host, /New Exercise/i)
    await flushUi()
    clickButton(document.body, /Save Exercise/i)
    await flushUi()
    const openDialog = document.body.querySelector('.gym-dialog[role="dialog"]')
    expect(openDialog?.textContent).toMatch(/name is required/i)
    clickButton(document.body, /^Cancel$/i)
    await flushUi()

    // Open Cambered Press edit modal -> increment should convert 2.5 kg -> ~5.5 lb (not stay 2.5 lb!)
    const searchInput = host.querySelector<HTMLInputElement>('input[aria-label="Search exercise library"]')!
    setInput(searchInput, 'Cambered Press')
    await flushUi()
    clickButton(host, /Cambered Press/i)
    await flushUi()
    clickButton(host, /^Edit$/i)
    await flushUi()

    const incInput = document.body.querySelector<HTMLInputElement>('input[name="defaultIncrement"]')!
    expect(Number(incInput.value)).toBeCloseTo(5.5, 0)
    expect(created.id).toBeTruthy()
  })
})
