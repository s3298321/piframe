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

describe('piframe-gym Progress analytics sheet UI', () => {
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

  it('renders KPI cards, body weight trend SVG with target line, weekly volume switcher, measurements, and PR drill-down', async () => {
    const h = createFixtureHarness()
    cleanups.push(h.cleanup)

    root = createRoot(host)
    await act(async () => {
      root!.render(<GymApp ctx={h.ctx} />)
    })
    await flushUi()

    // Open Progress sheet
    clickButton(host, /^Progress$/i)
    await flushUi()

    // KPIs & Goal
    expect(host.textContent).toContain('Hypertrophy / Mass Gain')
    expect(host.textContent).toContain('74.45')
    expect(host.textContent).toContain('Upper / Lower Hypertrophy')
    expect(host.textContent).toContain('Recent PRs')

    // Body weight SVG chart + target line + timeframe buttons
    const svg = host.querySelector('[data-sheet-pane="progress"] svg.gym-svg-chart')
    expect(svg).not.toBeNull()
    expect(svg?.querySelector('.gym-chart-ref-line')).not.toBeNull()
    expect(svg?.innerHTML).not.toContain('NaN')

    clickButton(host, /^90d$/i)
    await flushUi()
    clickButton(host, /^All$/i)
    await flushUi()

    // Weekly volume bars (14 muscles) + Prev week switcher
    const volRows = host.querySelectorAll('[data-sheet-pane="progress"] .gym-vol-row')
    expect(volRows.length).toBe(14)

    const beforeProgressCalls = h.rpcCalls.filter((c) => c.method === 'gym.getProgressSummary').length
    clickButton(host, /Prev Week/i)
    await flushUi()
    const afterProgressCalls = h.rpcCalls.filter((c) => c.method === 'gym.getProgressSummary').length
    expect(afterProgressCalls).toBeGreaterThan(beforeProgressCalls)

    // Measurements deltas card + Log Measurements trigger
    expect(host.textContent).toContain('Body Measurements')
    expect(host.textContent).toContain('Chest')
    clickButton(host, /Log Measurements/i)
    await flushUi()
    expect(document.body.textContent).toContain('Body & Readiness Check-in')
    clickButton(document.body, /^Cancel$/i)
    await flushUi()

    // Clicking a PR exercise navigates to the Exercises sheet
    clickButton(host, /Barbell Bench Press/i)
    await flushUi()
    expect(host.querySelector('[data-sheet-pane="exercises"]')?.hasAttribute('inert')).toBe(false)
  })

  it('preserves existing readiness and notes when logging measurements from Progress on a non-latest date', async () => {
    const h = createFixtureHarness()
    cleanups.push(h.cleanup)

    // Pick an earlier date (2026-12-09) which has readiness + notes while 2026-12-30 is the latest date
    root = createRoot(host)
    await act(async () => {
      root!.render(<GymApp ctx={h.ctx} />)
    })
    await flushUi()

    // Navigate date rail to 2026-12-09
    const dec9Btn = host.querySelector<HTMLButtonElement>('[data-date="2026-12-09"]')
    expect(dec9Btn).not.toBeNull()
    act(() => dec9Btn!.click())
    await flushUi()

    // Open Progress sheet -> click Log Measurements -> save without touching readiness/notes
    clickButton(host, /^Progress$/i)
    await flushUi()

    clickButton(host, /Log Measurements/i)
    await flushUi()

    const bwInput = document.body.querySelector<HTMLInputElement>('input[name="bodyWeight"]')
    expect(bwInput?.value).toBe('73.6')

    clickButton(document.body, /Save Check-in/i)
    await flushUi()

    const metrics = (await h.ctx.rpc.call('gym.listBodyMetrics', {
      startDate: '2026-12-09',
      endDate: '2026-12-09'
    })) as Array<{ date: string; readiness?: { sleepHours?: number }; notes?: string }>
    expect(metrics[0].readiness?.sleepHours).toBe(8)
    expect(metrics[0].notes).toContain('Start of Upper/Lower')
  })
})
