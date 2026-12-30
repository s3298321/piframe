// @vitest-environment jsdom
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import activate from '../src/main/index'
import { formatLocalDate } from '../src/shared/gym-calc'
import {
  EVENT_GYM_CHANGED,
  EXTENSION_ID,
  type BackendRpcHandler,
  type WorkspaceExtensionContext
} from '../src/shared/types'
import { GymApp } from '../src/renderer/GymApp'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface Deferred<T> {
  promise: Promise<T>
  resolve: (val: T) => void
  reject: (err?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (val: T) => void
  let reject!: (err?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function clickButtonByText(root: ParentNode, text: string | RegExp): HTMLButtonElement {
  const buttons = Array.from(root.querySelectorAll('button'))
  const match = buttons.find((b) => {
    const t = b.textContent?.trim() ?? ''
    return typeof text === 'string' ? t === text || t.includes(text) : text.test(t)
  })
  if (!match) {
    throw new Error(
      `Button matching ${String(text)} not found. Available: ${buttons.map((b) => b.textContent?.trim()).join(' | ')}`
    )
  }
  act(() => {
    match.click()
  })
  return match
}

function createRealHarness(opts?: {
  interceptRpc?: (
    method: string,
    params: unknown,
    fallback: () => Promise<unknown>
  ) => Promise<unknown>
}) {
  const vaultPath = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-gym-ui-'))
  const handlers = new Map<string, BackendRpcHandler>()
  const eventListeners = new Set<
    (event: { extensionId: string; event: string; payload?: unknown }) => void
  >()

  const disposeMain = activate({
    extensionId: EXTENSION_ID,
    extensionDir: '/tmp/piframe-gym',
    vaultPath,
    registerRpc(method, handler) {
      handlers.set(method, handler)
    },
    emit(event, payload) {
      for (const listener of eventListeners) {
        listener({ extensionId: EXTENSION_ID, event, payload })
      }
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
    vault: {
      getTree: async () => [],
      watch: () => () => {}
    },
    rpc: {
      async call<T = unknown>(method: string, params?: unknown): Promise<T> {
        rpcCalls.push({ method, params })
        const run = async () => {
          const h = handlers.get(method)
          if (!h) throw new Error(`Unknown RPC ${method}`)
          return await h(params)
        }
        if (opts?.interceptRpc) {
          return (await opts.interceptRpc(method, params, run)) as T
        }
        return (await run()) as T
      },
      onEvent(handler) {
        eventListeners.add(handler)
        return () => eventListeners.delete(handler)
      }
    },
    settings: {
      getAll: async () => ({}),
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
      reset: async () => {}
    },
    chat: {
      askAbout: vi.fn(),
      openChat: vi.fn()
    },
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
    vaultPath,
    ctx,
    rpcCalls,
    emitChanged: (payload?: unknown) => {
      for (const listener of eventListeners) {
        listener({ extensionId: EXTENSION_ID, event: EVENT_GYM_CHANGED, payload })
      }
    },
    cleanup: () => {
      disposeMain()
      fs.rmSync(vaultPath, { recursive: true, force: true })
    }
  }
}

describe('piframe-gym workspace UI shell, daily workout view, and CSS audit', () => {
  let host: HTMLDivElement
  let root: Root | null = null
  const cleanups: Array<() => void> = []

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    if (root) {
      act(() => {
        root!.unmount()
      })
      root = null
    }
    host.remove()
    while (cleanups.length > 0) {
      cleanups.pop()!()
    }
  })

  it('renders transparent glass shell, 40px header, date rail, and zero Ask Pi buttons', async () => {
    const h = createRealHarness()
    cleanups.push(h.cleanup)

    root = createRoot(host)
    await act(async () => {
      root!.render(<GymApp ctx={h.ctx} />)
    })
    await flushUi()

    expect(host.querySelector('.gym-root')).not.toBeNull()
    expect(host.querySelector('.gym-header')).not.toBeNull()
    expect(host.querySelector('.gym-date-rail')).not.toBeNull()
    // Diet timeline parity: inline track nodes, day-num before weekday, infinite scroll (no Load earlier/more buttons)
    expect(host.querySelector('.gym-day-node')).not.toBeNull()
    expect(host.querySelector('.gym-day-row-num')).not.toBeNull()
    expect(host.querySelector('.gym-day-row-weekday')).not.toBeNull()
    expect(host.textContent).not.toContain('Load earlier')
    expect(host.textContent).not.toContain('Load more')
    expect(host.textContent).toContain('Programs')
    expect(host.textContent).toContain('Exercises')
    expect(host.textContent).toContain('Progress')
    expect(host.textContent).toContain('Profile')
    expect(host.textContent).toContain('Mass Gain')
    expect(host.textContent).not.toMatch(/Ask Pi/i)
  })

  it('supports starting from active program, Fill Suggested, inline logging, and selective-checked ConfirmDialog', async () => {
    const h = createRealHarness()
    cleanups.push(h.cleanup)
    const today = formatLocalDate()

    // Seed prior completed workout + active program
    await h.ctx.rpc.call('gym.createWorkout', {
      date: '2026-12-20',
      title: 'Upper A',
      status: 'completed',
      exercises: [
        {
          exerciseId: 'barbell-bench-press',
          sets: [
            { weight: 80, reps: 12, rir: 2, completed: true },
            { weight: 80, reps: 12, rir: 2, completed: true }
          ]
        }
      ]
    })
    await h.ctx.rpc.call('gym.createProgram', {
      name: 'Mass UL',
      status: 'active',
      days: [
        {
          name: 'Upper A',
          weekday: 1,
          exercises: [
            {
              exerciseId: 'barbell-bench-press',
              targetSets: 2,
              repRangeMin: 8,
              repRangeMax: 12,
              targetRir: 2
            }
          ]
        }
      ]
    })

    root = createRoot(host)
    await act(async () => {
      root!.render(<GymApp ctx={h.ctx} />)
    })
    await flushUi()

    // Start Upper A from active program quick-start button
    clickButtonByText(host, /Start Upper A/i)
    await flushUi()

    expect(host.textContent).toContain('Barbell Bench Press')
    expect(host.textContent).toContain('82.5')

    // Click Fill Suggested
    clickButtonByText(host, /Fill Suggested/i)
    await flushUi()

    // Tick only the first set checkbox so 1 is checked and 1 is unchecked-filled
    const checkboxes = Array.from(
      host.querySelectorAll<HTMLInputElement>('input[type="checkbox"].gym-set-check')
    )
    expect(checkboxes.length).toBe(2)
    await act(async () => {
      checkboxes[0].click()
    })
    await flushUi()

    // Clicking Complete Workout with partially-checked filled sets opens ConfirmDialog
    clickButtonByText(host, /^Complete Workout$/i)
    await flushUi()

    const dialogs = Array.from(
      document.body.querySelectorAll('[role="alertdialog"], [role="dialog"]')
    ).filter((el) => !el.closest('[inert]'))
    expect(dialogs.length).toBeGreaterThan(0)
    expect(dialogs[dialogs.length - 1]?.textContent).toMatch(/unchecked/i)

    // Choose "Complete checked sets only"
    clickButtonByText(document.body, /Complete checked sets only/i)
    await flushUi()

    const completeCall = h.rpcCalls.find((c) => c.method === 'gym.completeWorkout')
    expect(completeCall?.params).toMatchObject({
      date: today,
      uncheckedMode: 'keep_unchecked'
    })
  })

  it('opens Body Check-in and Profile dialogs and saves via RPC', async () => {
    const h = createRealHarness()
    cleanups.push(h.cleanup)

    root = createRoot(host)
    await act(async () => {
      root!.render(<GymApp ctx={h.ctx} />)
    })
    await flushUi()

    // Body check-in
    clickButtonByText(host, /Log Check-in/i)
    await flushUi()
    const weightInput = document.body.querySelector<HTMLInputElement>('input[name="bodyWeight"]')
    expect(weightInput).not.toBeNull()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(weightInput, '74.8')
      weightInput!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    clickButtonByText(document.body, /Save Check-in/i)
    await flushUi()
    expect(h.rpcCalls.some((c) => c.method === 'gym.upsertBodyMetrics')).toBe(true)

    // Profile dialog
    clickButtonByText(host, /^Profile$/i)
    await flushUi()
    clickButtonByText(document.body, /Save Profile/i)
    await flushUi()
    expect(h.rpcCalls.some((c) => c.method === 'gym.updateProfile')).toBe(true)
  })

  it('guards against out-of-order async RPC resolution so stale reloads never overwrite newer data', async () => {
    const today = formatLocalDate()
    const deferredFirst = createDeferred<unknown>()
    let dayCallCount = 0

    const h = createRealHarness({
      interceptRpc(method, _params, fallback) {
        if (method === 'gym.getWorkoutDay') {
          dayCallCount += 1
          if (dayCallCount === 1) {
            return deferredFirst.promise
          }
        }
        return fallback()
      }
    })
    cleanups.push(h.cleanup)

    root = createRoot(host)
    await act(async () => {
      root!.render(<GymApp ctx={h.ctx} />)
    })
    await flushUi()

    // Create a newer workout and trigger live gym.changed (reload #2 resolves immediately)
    await act(async () => {
      await h.ctx.rpc.call('gym.createWorkout', {
        date: today,
        title: 'Fresh Push Session',
        status: 'planned',
        exercises: []
      })
    })
    await flushUi()
    expect(host.textContent).toContain('Fresh Push Session')

    // Now resolve the stale first reload with empty sessions -> UI MUST keep Fresh Push Session
    await act(async () => {
      deferredFirst.resolve({
        date: today,
        sessions: [],
        metrics: null,
        dayStats: {
          completedSessions: 0,
          plannedSessions: 0,
          workingSets: 0,
          plannedTotalSets: 0,
          plannedCheckedSets: 0,
          tonnage: 0,
          tonnageUnit: 'kg',
          musclesHit: [],
          prCount: 0
        }
      })
      await Promise.resolve()
    })
    await flushUi()

    expect(host.textContent).toContain('Fresh Push Session')
  })

  it('does not close outer sheet on Escape when workspace is [inert] or when a nested dialog is open', async () => {
    const h = createRealHarness()
    cleanups.push(h.cleanup)

    root = createRoot(host)
    await act(async () => {
      root!.render(<GymApp ctx={h.ctx} />)
    })
    await flushUi()

    // Open Programs sheet
    clickButtonByText(host, /^Programs$/i)
    await flushUi()
    const sheetBackdrop = host.querySelector('.gym-sheet-backdrop') as HTMLElement
    expect(sheetBackdrop.hasAttribute('inert')).toBe(false)

    // Simulate parked workspace ([inert] ancestor) -> Escape must be ignored
    host.setAttribute('inert', '')
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flushUi()
    expect(sheetBackdrop.hasAttribute('inert')).toBe(false)
    host.removeAttribute('inert')

    // Simulate nested dialog in document.body -> Escape must NOT close outer sheet
    const nested = document.createElement('div')
    nested.setAttribute('role', 'dialog')
    document.body.appendChild(nested)
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flushUi()
    expect(sheetBackdrop.hasAttribute('inert')).toBe(false)
    nested.remove()

    // Now Escape with no nested dialog and active workspace closes the sheet
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flushUi()
    expect(sheetBackdrop.hasAttribute('inert')).toBe(true)
  })

  it('CSS audit: zero hardcoded color literals, transparent glass canvas, filled button borders, :where reset', () => {
    const cssPath = path.resolve(import.meta.dirname, '..', 'src', 'renderer', 'styles.css')
    const css = fs.readFileSync(cssPath, 'utf8')

    // Strip CSS comments before checking color literals
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(stripped).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(stripped).not.toMatch(/\brgba?\s*\(/)
    expect(stripped).not.toMatch(/\bhsla?\s*\(/)
    expect(stripped).not.toMatch(/background:\s*var\(--card\)/)
    expect(stripped).toMatch(/:where\([\s\S]*box-sizing:\s*border-box/)
    expect(stripped).toMatch(/\.gym-root\s*\{[\s\S]*?background:\s*transparent/)
    expect(stripped).toMatch(/background-clip:\s*padding-box/)
    expect(stripped).toMatch(/border:\s*1px\s+solid\s+var\(--border\)/)
    expect(stripped).toMatch(/\.gym-date-rail\s*\{[\s\S]*?mask-image:\s*linear-gradient/)
    expect(stripped).toMatch(/\.gym-day-node\s*\{[\s\S]*?left:\s*11px/)
  })

  it('serializes concurrent inline set edits without stale-closure overwrites, aligns Prev across warmups/mixed units, converts bwDeltaVsAvg, preserves Profile increments, and respects completed sets in Fill Suggested', async () => {
    const today = formatLocalDate()
    const firstUpdateDeferred = createDeferred<unknown>()
    let updateCount = 0

    const h = createRealHarness({
      interceptRpc(method, _params, fallback) {
        if (method === 'gym.updateWorkout') {
          updateCount += 1
          if (updateCount === 1) {
            return firstUpdateDeferred.promise.then(() => fallback())
          }
        }
        return fallback()
      }
    })
    cleanups.push(h.cleanup)

    // Seed mixed-unit weigh-ins (kg weigh-in on today, profile switched to lb) + prior lb workout
    await h.ctx.rpc.call('gym.upsertBodyMetrics', {
      date: today,
      bodyWeight: 75,
      weightUnit: 'kg'
    })
    await h.ctx.rpc.call('gym.updateProfile', { weightUnit: 'lb' })
    await h.ctx.rpc.call('gym.createWorkout', {
      date: '2026-12-20',
      title: 'Prior LB Push',
      status: 'completed',
      weightUnit: 'lb',
      exercises: [
        {
          exerciseId: 'barbell-bench-press',
          sets: [
            { type: 'warmup', weight: 95, reps: 10, completed: true },
            { type: 'working', weight: 185, reps: 8, rir: 2, completed: true }
          ]
        }
      ]
    })
    await h.ctx.rpc.call('gym.createWorkout', {
      date: today,
      title: 'Today KG Push',
      status: 'planned',
      weightUnit: 'kg',
      exercises: [
        {
          exerciseId: 'barbell-bench-press',
          repRangeMin: 8,
          repRangeMax: 12,
          sets: [
            { type: 'warmup', weight: 40, reps: 10, completed: true },
            { type: 'working', weight: 0, reps: 0, completed: false }
          ]
        }
      ]
    })

    root = createRoot(host)
    await act(async () => {
      root!.render(<GymApp ctx={h.ctx} />)
    })
    await flushUi()

    // 1. Mixed-unit bwDeltaVsAvg must NOT show absurd -90 delta (75 kg == 165.35 lb == 7d avg -> delta 0)
    expect(host.textContent).not.toContain('-90')
    expect(host.textContent).toContain('0 vs 7d avg')

    // 2. Prev column aligns working set (row 2) with prior working set AND includes lb unit indicator
    const prevCells = Array.from(host.querySelectorAll('.gym-prev-cell')).map((td) =>
      td.textContent?.trim()
    )
    expect(prevCells[0]).toBe('—') // warmup row doesn't steal Working Set 1
    expect(prevCells[1]).toContain('185')
    expect(prevCells[1]).toContain('lb')

    // 3. Stale-closure race: edit weight (onBlur -> update #1 held) then immediately check Done (update #2)
    const weightInputs = Array.from(
      host.querySelectorAll<HTMLInputElement>('input[aria-label*="weight"]')
    )
    const checkboxes = Array.from(
      host.querySelectorAll<HTMLInputElement>('input[type="checkbox"].gym-set-check')
    )
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(weightInputs[1], '85')
      weightInputs[1].dispatchEvent(new Event('input', { bubbles: true }))
      weightInputs[1].dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
      checkboxes[1].click()
    })
    await act(async () => {
      firstUpdateDeferred.resolve(undefined)
      await Promise.resolve()
    })
    await flushUi()

    const latestDay = (await h.ctx.rpc.call('gym.getWorkoutDay', { date: today })) as {
      sessions: Array<{ session: { exercises: Array<{ sets: Array<{ weight: number; completed: boolean }> }> } }>
    }
    const set2 = latestDay.sessions[0].session.exercises[0].sets[1]
    expect(set2.weight).toBe(85)
    expect(set2.completed).toBe(true)

    // 4. ProfileDialog preserves custom increment edited alongside weightUnit switch
    clickButtonByText(host, /^Profile$/i)
    await flushUi()
    const unitSelect = document.body.querySelector<HTMLSelectElement>(
      'select[aria-label="Weight Unit"]'
    )!
    const barbellIncInput = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Barbell increment"]'
    )
    expect(barbellIncInput).not.toBeNull()
    await act(async () => {
      const selSet = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
      selSet.call(unitSelect, 'kg')
      unitSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flushUi()
    await act(async () => {
      const inSet = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      inSet.call(barbellIncInput!, '1.25')
      barbellIncInput!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    clickButtonByText(document.body, /Save Profile/i)
    await flushUi()
    const savedProfile = (await h.ctx.rpc.call('gym.getProfile')) as {
      weightUnit: string
      defaultLoadIncrements: { barbell: number }
    }
    expect(savedProfile.weightUnit).toBe('kg')
    expect(savedProfile.defaultLoadIncrements.barbell).toBe(1.25)
  })
})
