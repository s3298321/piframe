// @vitest-environment jsdom
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import activate from '../src/main/index'
import {
  EVENT_GYM_CHANGED,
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

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!
  act(() => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function createHarness() {
  const vaultPath = fs.mkdtempSync(path.join(os.tmpdir(), 'piframe-gym-prog-ui-'))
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

describe('piframe-gym Programs sheet UI', () => {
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

  it('creates a program with live weekly volume preview, activates, schedules week, starts day, and preserves parked drafts', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    await h.ctx.rpc.call('gym.createProgram', {
      name: 'Existing Draft',
      status: 'draft',
      days: [
        {
          name: 'Upper A',
          weekday: 1,
          exercises: [
            { exerciseId: 'barbell-bench-press', targetSets: 4, repRangeMin: 8, repRangeMax: 12 }
          ]
        }
      ]
    })

    root = createRoot(host)
    await act(async () => {
      root!.render(<GymApp ctx={h.ctx} />)
    })
    await flushUi()

    // Open Programs sheet
    clickButton(host, /^Programs$/i)
    await flushUi()

    expect(host.textContent).toContain('Existing Draft')
    expect(host.textContent).toContain('Weekly Planned Volume')

    // Activate Existing Draft
    clickButton(host, /^Activate$/i)
    await flushUi()
    expect(h.rpcCalls.some((c) => c.method === 'gym.updateProgram')).toBe(true)

    // Schedule Week opens dialog and submits gym.scheduleProgramWeek
    clickButton(host, /Schedule Week/i)
    await flushUi()
    clickButton(document.body, /Confirm Schedule/i)
    await flushUi()
    expect(h.rpcCalls.some((c) => c.method === 'gym.scheduleProgramWeek')).toBe(true)

    // Start on Selected Date calls startProgramWorkout and closes sheet
    clickButton(host, /Start on Selected Date/i)
    await flushUi()
    expect(h.rpcCalls.some((c) => c.method === 'gym.startProgramWorkout')).toBe(true)
    expect(host.querySelector('.gym-sheet-backdrop')?.hasAttribute('inert')).toBe(true)

    // Reopen Programs sheet, start New Program, type unsaved draft, close sheet, reopen -> draft preserved!
    clickButton(host, /^Programs$/i)
    await flushUi()
    clickButton(host, /New Program/i)
    await flushUi()

    const nameInput = host.querySelector<HTMLInputElement>('input[name="programName"]')
    expect(nameInput).not.toBeNull()
    setInputValue(nameInput!, 'Unsaved Bulk Split')
    await flushUi()

    // Close sheet via Escape
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flushUi()

    // Reopen Programs sheet -> unsaved draft is still intact!
    clickButton(host, /^Programs$/i)
    await flushUi()
    const reopenedInput = host.querySelector<HTMLInputElement>('input[name="programName"]')
    expect(reopenedInput?.value).toBe('Unsaved Bulk Split')

    // Save the new program
    clickButton(host, /Save Program/i)
    await flushUi()
    expect(h.rpcCalls.some((c) => c.method === 'gym.createProgram')).toBe(true)
  })

  it('supports startDate input, clamps deloadWeek when weeksCount shrinks, and confirms before discarding dirty draft', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    await h.ctx.rpc.call('gym.createProgram', {
      name: 'Alpha Block',
      status: 'active',
      days: [{ name: 'Day 1', exercises: [] }]
    })

    root = createRoot(host)
    await act(async () => {
      root!.render(<GymApp ctx={h.ctx} />)
    })
    await flushUi()

    clickButton(host, /^Programs$/i)
    await flushUi()
    clickButton(host, /New Program/i)
    await flushUi()

    // Start date input exists
    const startDateInput = host.querySelector<HTMLInputElement>('input[name="programStartDate"]')
    expect(startDateInput).not.toBeNull()

    // Lower weeksCount from 6 -> 4 clamps deloadWeek from 6 -> 4
    const weeksInput = host.querySelector<HTMLInputElement>('input[name="programWeeksCount"]')!
    const deloadInput = host.querySelector<HTMLInputElement>('input[name="programDeloadWeek"]')!
    setInputValue(weeksInput, '4')
    await flushUi()
    expect(Number(deloadInput.value)).toBeLessThanOrEqual(4)

    // Typing unsaved name and clicking another program asks confirmation
    const nameInput = host.querySelector<HTMLInputElement>('input[name="programName"]')!
    setInputValue(nameInput, 'Dirty Unsaved Draft')
    await flushUi()
    clickButton(host, /Alpha Block/i)
    await flushUi()

    const confirmDialogs = Array.from(
      document.body.querySelectorAll('[role="alertdialog"], [role="dialog"]')
    ).filter((el) => !el.closest('[inert]'))
    expect(confirmDialogs.some((d) => /discard/i.test(d.textContent ?? ''))).toBe(true)
  })
})
