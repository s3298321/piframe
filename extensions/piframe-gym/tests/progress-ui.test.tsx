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

const FIXTURE_VAULT = path.resolve(import.meta.dirname, '..', 'dev-fixtures', 'vault')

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

function setControlValue(
  el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  value: string
): void {
  const proto =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!
  act(() => {
    setter.call(el, value)
    el.dispatchEvent(
      new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })
    )
  })
}

function createFixtureHarness() {
  const vaultPath = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-gym-progress-ui-'))
  fs.cpSync(FIXTURE_VAULT, vaultPath, { recursive: true })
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

describe('piframe-gym simplified Progress snapshots UI', () => {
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

  it('displays individual timestamped snapshots, plots selected metrics over time, and switches units', async () => {
    const h = createFixtureHarness()
    cleanups.push(h.cleanup)

    root = createRoot(host)
    await act(async () => {
      root!.render(<GymApp ctx={h.ctx} />)
    })
    await flushUi()

    clickButton(host, /^Progress$/i)
    await flushUi()

    const pane = host.querySelector('[data-sheet-pane="progress"]')!
    expect(pane.textContent).toContain('Progress Over Time')
    expect(pane.textContent).toContain('Snapshots (5)')
    expect(pane.textContent).toContain('74.45 kg')
    expect(pane.textContent).toContain('Chest: 100.4 cm')

    // SVG chart renders cleanly with no NaN
    const svg = pane.querySelector('svg.gym-svg-chart')
    expect(svg).not.toBeNull()
    expect(svg?.innerHTML).not.toContain('NaN')

    // Switch plotted metric dropdown to Chest
    const metricSelect = pane.querySelector<HTMLSelectElement>(
      'select[aria-label="Select metric to plot"]'
    )!
    setControlValue(metricSelect, 'meas:chest')
    await flushUi()
    expect(pane.textContent).toContain('100.4 cm')

    // Switch weight unit to lb via inline toolbar
    const unitSelect = pane.querySelector<HTMLSelectElement>('select[aria-label="Weight unit"]')!
    setControlValue(unitSelect, 'lb')
    await flushUi()
    expect(h.rpcCalls.some((c) => c.method === 'gym.updateSettings')).toBe(true)
    expect(pane.textContent).toContain('lb')
  })

  it('records, edits, and deletes a timestamped snapshot with weight, optional measurements, and custom metrics', async () => {
    const h = createFixtureHarness()
    cleanups.push(h.cleanup)

    root = createRoot(host)
    await act(async () => {
      root!.render(<GymApp ctx={h.ctx} />)
    })
    await flushUi()

    clickButton(host, /^Progress$/i)
    await flushUi()

    // Open New Snapshot dialog
    clickButton(host, /Record Snapshot/i)
    await flushUi()

    const dialog = document.body.querySelector('.gym-dialog[role="dialog"]')!
    setControlValue(dialog.querySelector('input[name="snapshotDate"]')!, '2026-12-31')
    setControlValue(dialog.querySelector('input[name="snapshotTime"]')!, '09:15')
    setControlValue(dialog.querySelector('input[name="snapshotWeight"]')!, '75.1')
    setControlValue(dialog.querySelector('input[name="meas_chest"]')!, '101.2')

    clickButton(dialog, /Add Metric/i)
    await flushUi()
    setControlValue(dialog.querySelector('input[aria-label="Custom metric 1 label"]')!, 'Resting HR')
    setControlValue(dialog.querySelector('input[aria-label="Custom metric 1 value"]')!, '56')
    setControlValue(dialog.querySelector('input[aria-label="Custom metric 1 unit"]')!, 'bpm')

    clickButton(dialog, /Save Snapshot/i)
    await flushUi()

    expect(h.rpcCalls.some((c) => c.method === 'gym.createSnapshot')).toBe(true)
    const pane = host.querySelector('[data-sheet-pane="progress"]')!
    expect(pane.textContent).toContain('Snapshots (6)')
    expect(pane.textContent).toContain('75.1 kg')
    expect(pane.textContent).toContain('Resting HR: 56 bpm')

    // Edit the newest snapshot
    const editButtons = Array.from(pane.querySelectorAll('button')).filter(
      (b) => b.textContent?.trim() === 'Edit'
    )
    act(() => editButtons[0].click())
    await flushUi()

    const editDialog = document.body.querySelector('.gym-dialog[role="dialog"]')!
    setControlValue(editDialog.querySelector('input[name="snapshotWeight"]')!, '75.3')
    clickButton(editDialog, /Save Snapshot/i)
    await flushUi()

    expect(h.rpcCalls.some((c) => c.method === 'gym.updateSnapshot')).toBe(true)
    expect(pane.textContent).toContain('75.3 kg')

    // Delete the newest snapshot
    const deleteBtn = pane.querySelector<HTMLButtonElement>(
      'button[aria-label="Delete snapshot 2026-12-31T09:15"]'
    )!
    act(() => deleteBtn.click())
    await flushUi()

    clickButton(document.body, /^Delete$/i)
    await flushUi()

    expect(h.rpcCalls.some((c) => c.method === 'gym.deleteSnapshot')).toBe(true)
    expect(pane.textContent).toContain('Snapshots (5)')
  })
})
