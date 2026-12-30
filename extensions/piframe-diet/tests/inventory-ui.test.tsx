// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EVENT_DIET_CHANGED,
  type DietActiveContext,
  type DietSnapshot,
  type InventoryItem,
  type RegimeDayView,
  type RestockResult,
  type WorkspaceExtensionContext
} from '../src/shared/types'
import { formatLocalDate } from '../src/shared/regime-calc'
import { DietApp } from '../src/renderer/DietApp'
import mount from '../src/renderer/workspace'

function makeEmptyRegimeDay(date: string): RegimeDayView {
  const zero = { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 }
  return {
    date,
    entries: [],
    consumedTotals: zero,
    plannedTotals: zero,
    fullDayTotals: zero,
    slotTotals: {
      breakfast: { consumed: zero, fullDay: zero },
      lunch: { consumed: zero, fullDay: zero },
      dinner: { consumed: zero, fullDay: zero },
      other: { consumed: zero, fullDay: zero }
    }
  }
}

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeItem(overrides: Partial<InventoryItem> & { id: string; label: string }): InventoryItem {
  return {
    brand: '',
    quantity: 500,
    unit: 'g',
    macros: { protein: 31, carbs: 0, fat: 3.6 },
    macroBasis: { amount: 100, unit: 'g' },
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    ...overrides
  }
}

function makeSnapshot(items: InventoryItem[]): DietSnapshot {
  return {
    inventory: items,
    recipes: [],
    batches: [],
    batchPortionUsage: {},
    regimeDates: []
  }
}

function makeMockCtx(options: {
  snapshot?: DietSnapshot
  call?: (method: string, params?: unknown) => Promise<unknown>
}) {
  const eventHandlers = new Set<(event: { extensionId: string; event: string; payload?: unknown }) => void>()
  let navigateHandler:
    | ((command: { action: string; payload?: unknown }) => Promise<{ ok: boolean; error?: string }>)
    | null = null
  const activeContexts: DietActiveContext[] = []
  let currentSnapshot = options.snapshot ?? makeSnapshot([])

  const call = vi.fn(async (method: string, params?: unknown) => {
    if (method === 'diet.getRegimeDay') {
      const date = (params as { date?: string } | undefined)?.date ?? formatLocalDate()
      return makeEmptyRegimeDay(date)
    }
    if (options.call) {
      return options.call(method, params)
    }
    if (method === 'diet.getSnapshot') {
      return currentSnapshot
    }
    if (method === 'diet.setActiveContext') {
      const ctxVal = params as DietActiveContext
      activeContexts.push(ctxVal)
      return ctxVal
    }
    throw new Error(`Unexpected RPC call: ${method}`)
  })

  const askAbout = vi.fn()
  const openChat = vi.fn()

  const ctx: WorkspaceExtensionContext = {
    kind: 'workspace',
    extensionId: 'piframe-diet',
    workspaceId: 'diet',
    vaultPath: '/mock/vault',
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    textScale: 1,
    vault: {
      getTree: async () => [],
      watch: () => () => {}
    },
    rpc: {
      call: call as WorkspaceExtensionContext['rpc']['call'],
      onEvent: (handler) => {
        eventHandlers.add(handler)
        return () => {
          eventHandlers.delete(handler)
        }
      }
    },
    settings: {
      getAll: async () => ({}),
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
      reset: async () => {}
    },
    services: {
      has: async () => false,
      list: async () => [],
      call: async () => {
        throw new Error('no service')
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
        navigateHandler = handler as typeof navigateHandler
        return () => {
          navigateHandler = null
        }
      }
    },
    chat: {
      askAbout,
      openChat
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
    ctx,
    call,
    askAbout,
    openChat,
    activeContexts,
    setSnapshot(next: DietSnapshot) {
      currentSnapshot = next
    },
    emitChanged() {
      for (const handler of eventHandlers) {
        handler({ extensionId: 'piframe-diet', event: EVENT_DIET_CHANGED })
      }
    },
    async navigate(action: string, payload?: unknown) {
      if (!navigateHandler) throw new Error('No navigation handler registered')
      return navigateHandler({ action, payload })
    }
  }
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!setter) throw new Error('Missing value setter')
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function click(el: Element): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

function getPillButton(host: HTMLElement, label: 'Inventory' | 'Cookbook' | 'Batches'): HTMLButtonElement {
  const pillBar = host.querySelector('.pf-pill-bar[aria-label="Diet sections"]')
  const btn = Array.from(pillBar?.querySelectorAll('button') ?? []).find((b) =>
    b.textContent?.trim().startsWith(label)
  ) as HTMLButtonElement | undefined
  if (!btn) throw new Error(`Header PillBar button "${label}" not found`)
  return btn
}

async function openSheet(
  host: HTMLElement,
  label: 'Inventory' | 'Cookbook' | 'Batches'
): Promise<void> {
  await act(async () => {
    click(getPillButton(host, label))
  })
  await flush()
}

function queryNestedDialog(): Element | null {
  return document.body.querySelector('[role="dialog"]:not(.diet-sheet-dialog)')
}

describe('piframe-diet styles.css design tokens', () => {
  it('uses unified glass-shell & Organizer sheet tokens, :where resets, ghost buttons, zero var(--card) fills, and no hardcoded colors', () => {
    const cssPath = path.resolve(import.meta.dirname, '../src/renderer/styles.css')
    const css = fs.readFileSync(cssPath, 'utf8')

    expect(css).toContain('background: transparent;')
    expect(css).toContain('var(--pill-header-height, 40px)')
    expect(css).toContain('var(--glass-card-bg)')
    expect(css).toContain('var(--glass-card-border)')
    expect(css).toContain('var(--sheet-bg)')
    expect(css).toContain('var(--sheet-editor-bg)')
    expect(css).toContain('var(--sheet-surface)')
    expect(css).toMatch(/\.pf-dialog\.diet-dialog[^{]*\{[^}]*background:\s*var\(--sheet-bg\)/)
    expect(css).toContain('border-bottom: 1px solid var(--pane-divider)')
    expect(css).toContain(':where(')
    expect(css).toContain('.pf-btn:where(:not(.pf-btn--sm):not(.pf-btn--lg))')
    expect(css).toContain('background-clip: padding-box')
    expect(css).not.toContain('.pf-btn--md')
    expect(css).not.toMatch(/background:\s*var\(--card\)/)
    expect(css).not.toMatch(/font-weight:\s*550\b/)
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(css).not.toMatch(/\brgba?\s*\(/)
    expect(css).not.toMatch(/\bhsla?\s*\(/)
  })
})

describe('DietApp shell and InventoryView', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    document.body.innerHTML = ''
  })

  it('renders transparent 40px header with PillBar buttons, defaults to Regime, opens Organizer-style sheets, and has zero Ask Pi buttons', async () => {
    const item = makeItem({ id: 'inv-1', label: 'Chicken Breast', brand: 'Kirkland', quantity: 800 })
    const mock = makeMockCtx({
      snapshot: makeSnapshot([item])
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()

    const header = host.querySelector('.diet-header')
    expect(header).not.toBeNull()
    expect(host.querySelector('[role="radiogroup"][aria-label="Diet sections"]')).toBeNull()

    const pillBar = host.querySelector('.pf-pill-bar[aria-label="Diet sections"]')
    expect(pillBar).not.toBeNull()
    const pillButtons = Array.from(pillBar?.querySelectorAll('button') ?? [])
    expect(pillButtons.map((b) => b.textContent?.trim())).toEqual([
      'Inventory',
      'Cookbook',
      'Batches'
    ])
    expect(mock.call).toHaveBeenCalledWith('diet.getSnapshot')
    expect(mock.activeContexts.at(-1)).toEqual({
      tab: 'regime',
      recipeId: null,
      batchId: null,
      regimeDate: formatLocalDate()
    })
    // Sheet backdrop starts parked
    expect(
      host.querySelector('.diet-sheet-backdrop')?.classList.contains('diet-sheet-backdrop--parked')
    ).toBe(true)

    // Open Cookbook sheet via navigation command
    await act(async () => {
      const navRes = await mock.navigate('navigate', { tab: 'cookbook', recipeId: 'rcp-abc' })
      expect(navRes).toEqual({ ok: true })
    })
    await flush()

    expect(
      host.querySelector('.diet-sheet-backdrop')?.classList.contains('diet-sheet-backdrop--parked')
    ).toBe(false)
    expect(host.querySelector('.diet-sheet-title')?.textContent).toBe('Cookbook (0)')
    expect(mock.activeContexts.at(-1)).toEqual({
      tab: 'cookbook',
      recipeId: 'rcp-abc',
      batchId: null,
      regimeDate: formatLocalDate()
    })

    // Switch to Batches sheet via PillBar click
    await openSheet(host, 'Batches')
    expect(host.querySelector('.diet-sheet-title')?.textContent).toBe('Batches (0)')

    // Open Inventory sheet via PillBar -> header and main canvas become inert, focus enters sheet, and focus restores on close
    const invTrigger = getPillButton(host, 'Inventory')
    invTrigger.focus()
    await openSheet(host, 'Inventory')
    expect(host.querySelector('.diet-sheet-title')?.textContent).toBe('Inventory (1)')
    expect(host.querySelector('.diet-header')?.hasAttribute('inert')).toBe(true)
    expect(host.querySelector('.diet-header')?.getAttribute('aria-hidden')).toBe('true')
    expect(host.querySelector('.diet-main')?.hasAttribute('inert')).toBe(true)
    expect(host.querySelector('.diet-main')?.getAttribute('aria-hidden')).toBe('true')
    expect(host.querySelector('.diet-sheet-dialog')?.contains(document.activeElement)).toBe(true)
    expect(
      Array.from(host.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Ask Pi')
      )
    ).toBeUndefined()

    // Close sheet via Close IconButton returns to Regime canvas, un-inerts background, and restores focus to trigger
    await act(async () => {
      click(host.querySelector('.diet-sheet-header button[aria-label="Close"]')!)
    })
    await flush()
    expect(
      host.querySelector('.diet-sheet-backdrop')?.classList.contains('diet-sheet-backdrop--parked')
    ).toBe(true)
    expect(host.querySelector('.diet-header')?.hasAttribute('inert')).toBe(false)
    expect(host.querySelector('.diet-header')?.getAttribute('aria-hidden')).toBeNull()
    expect(host.querySelector('.diet-main')?.hasAttribute('inert')).toBe(false)
    expect(host.querySelector('.diet-main')?.getAttribute('aria-hidden')).toBeNull()
    expect(document.activeElement).toBe(invTrigger)
    expect(mock.activeContexts.at(-1)?.tab).toBe('regime')
  })

  it('filters by search and stock filter, keeps 0-stock items visible, and shows derived kcal', async () => {
    const items = [
      makeItem({
        id: 'inv-1',
        label: 'Chicken Breast',
        brand: 'Kirkland',
        quantity: 600,
        unit: 'g',
        macros: { protein: 31, carbs: 0, fat: 3.6 },
        macroBasis: { amount: 100, unit: 'g' }
      }),
      makeItem({
        id: 'inv-2',
        label: 'Olive Oil',
        brand: 'Partanna',
        quantity: 0,
        unit: 'ml',
        macros: { protein: 0, carbs: 0, fat: 100 },
        macroBasis: { amount: 100, unit: 'ml' },
        notes: 'Extra virgin'
      })
    ]
    const mock = makeMockCtx({ snapshot: makeSnapshot(items) })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openSheet(host, 'Inventory')

    // Both items visible under All, with derived kcal (31*4 + 0*4 + 3.6*9 = 156; 100*9 = 900)
    expect(host.textContent).toContain('Chicken Breast')
    expect(host.textContent).toContain('156 kcal')
    expect(host.textContent).toContain('Olive Oil')
    expect(host.textContent).toContain('900 kcal')
    expect(host.textContent).toContain('Out of stock')

    // Filter to In Stock -> hides 0-stock Olive Oil
    const stockGroup = host.querySelector('[role="radiogroup"][aria-label="Filter inventory by stock"]')
    const stockRadios = Array.from(stockGroup?.querySelectorAll('[role="radio"]') ?? [])
    await act(async () => {
      click(stockRadios[1]) // In Stock
    })
    expect(host.textContent).toContain('Chicken Breast')
    expect(host.textContent).not.toContain('Olive Oil')

    // Filter to Out of Stock -> shows only Olive Oil
    await act(async () => {
      click(stockRadios[2]) // Out of Stock
    })
    expect(host.textContent).not.toContain('Chicken Breast')
    expect(host.textContent).toContain('Olive Oil')

    // Back to All + search by note
    await act(async () => {
      click(stockRadios[0])
    })
    const search = host.querySelector('input[type="search"]') as HTMLInputElement
    await act(async () => {
      setInputValue(search, 'virgin')
    })
    expect(host.textContent).not.toContain('Chicken Breast')
    expect(host.textContent).toContain('Olive Oil')
  })

  it('supports Add, Edit, quick +/- adjustment, Restock popover, and Delete with ConfirmDialog', async () => {
    let items: InventoryItem[] = [
      makeItem({
        id: 'inv-1',
        label: 'Greek Yogurt',
        brand: 'Fage',
        quantity: 500,
        unit: 'g',
        macros: { protein: 10, carbs: 3.6, fat: 0 },
        macroBasis: { amount: 100, unit: 'g' }
      })
    ]

    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') {
          return makeSnapshot(items.map((item) => ({ ...item })))
        }
        if (method === 'diet.setActiveContext') {
          return params
        }
        if (method === 'diet.addInventoryItem') {
          const input = params as Omit<InventoryItem, 'id' | 'createdAt' | 'updatedAt' | 'brand'> & {
            brand?: string
          }
          const created = makeItem({
            id: 'inv-2',
            label: input.label,
            brand: input.brand ?? '',
            quantity: input.quantity,
            unit: input.unit,
            macros: input.macros,
            macroBasis: input.macroBasis,
            notes: input.notes
          })
          items = [...items, created]
          return created
        }
        if (method === 'diet.updateInventoryItem') {
          const { id, ...patch } = params as { id: string } & Partial<InventoryItem>
          items = items.map((item) => (item.id === id ? { ...item, ...patch } : item))
          return items.find((item) => item.id === id)
        }
        if (method === 'diet.restockInventoryItem') {
          const req = params as { id: string; quantity: number; unit: string }
          items = items.map((item) =>
            item.id === req.id ? { ...item, quantity: item.quantity + req.quantity } : item
          )
          const updated = items.find((item) => item.id === req.id)!
          const result: RestockResult = {
            item: updated,
            created: false,
            addedQuantity: req.quantity,
            addedUnit: req.unit
          }
          return result
        }
        if (method === 'diet.deleteInventoryItem') {
          const { id } = params as { id: string }
          items = items.filter((item) => item.id !== id)
          return { deleted: true, id }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openSheet(host, 'Inventory')

    // 1. Add item via sheet header CTA -> InventoryItemDialog
    const addBtn = Array.from(host.querySelectorAll('.diet-sheet-header button')).find((b) =>
      b.textContent?.includes('Add Item')
    )!
    await act(async () => {
      click(addBtn)
    })

    const dialog = queryNestedDialog()!
    expect(dialog).not.toBeNull()
    await act(async () => {
      setInputValue(dialog.querySelector('input[name="label"]') as HTMLInputElement, 'Rolled Oats')
      setInputValue(dialog.querySelector('input[name="brand"]') as HTMLInputElement, 'Quaker')
      setInputValue(dialog.querySelector('input[name="quantity"]') as HTMLInputElement, '1000')
      setInputValue(dialog.querySelector('input[name="unit"]') as HTMLInputElement, 'g')
      setInputValue(dialog.querySelector('input[name="protein"]') as HTMLInputElement, '13')
      setInputValue(dialog.querySelector('input[name="carbs"]') as HTMLInputElement, '68')
      setInputValue(dialog.querySelector('input[name="fat"]') as HTMLInputElement, '7')
    })
    expect(dialog.textContent).toContain('387 kcal')

    const submitBtn = dialog.querySelector('button[type="submit"]') as HTMLButtonElement
    await act(async () => {
      click(submitBtn)
    })
    await flush()

    expect(mock.call).toHaveBeenCalledWith('diet.addInventoryItem', {
      label: 'Rolled Oats',
      brand: 'Quaker',
      quantity: 1000,
      unit: 'g',
      macros: { protein: 13, carbs: 68, fat: 7 },
      macroBasis: { amount: 100, unit: 'g' }
    })
    expect(host.textContent).toContain('Rolled Oats')

    // 2. Stock column omits +/- buttons and exposes only Restock; Delete icon uses danger variant
    expect(host.querySelector('button[aria-label="Increase Greek Yogurt"]')).toBeNull()
    expect(host.querySelector('button[aria-label="Decrease Greek Yogurt"]')).toBeNull()
    expect(host.querySelector('button[aria-label="Restock Greek Yogurt"]')).not.toBeNull()
    expect(
      host
        .querySelector('button[aria-label="Delete Greek Yogurt"]')
        ?.classList.contains('pf-icon-btn--danger')
    ).toBe(true)

    // 3. Edit Greek Yogurt via dialog
    const editBtn = host.querySelector('button[aria-label="Edit Greek Yogurt"]')!
    await act(async () => {
      click(editBtn)
    })
    const editDialog = queryNestedDialog()!
    await act(async () => {
      setInputValue(editDialog.querySelector('input[name="brand"]') as HTMLInputElement, 'Chobani')
    })
    await act(async () => {
      click(editDialog.querySelector('button[type="submit"]') as HTMLButtonElement)
    })
    await flush()
    expect(mock.call).toHaveBeenCalledWith('diet.updateInventoryItem', {
      id: 'inv-1',
      label: 'Greek Yogurt',
      brand: 'Chobani',
      quantity: 500,
      unit: 'g',
      macros: { protein: 10, carbs: 3.6, fat: 0 },
      macroBasis: { amount: 100, unit: 'g' },
      notes: null
    })
    expect(host.textContent).toContain('Chobani')

    // 4. Restock popover
    const restockBtn = host.querySelector('button[aria-label="Restock Greek Yogurt"]')!
    await act(async () => {
      click(restockBtn)
    })
    const popover = document.body.querySelector('[role="dialog"][aria-label="Restock item"]')!
    await act(async () => {
      setInputValue(popover.querySelector('input[name="restockQuantity"]') as HTMLInputElement, '250')
    })
    await act(async () => {
      click(popover.querySelector('button[type="submit"]') as HTMLButtonElement)
    })
    await flush()
    expect(mock.call).toHaveBeenCalledWith('diet.restockInventoryItem', {
      id: 'inv-1',
      quantity: 250,
      unit: 'g'
    })
    expect(host.textContent).toContain('750 g')

    // 5. Delete with ConfirmDialog
    const deleteBtn = host.querySelector('button[aria-label="Delete Rolled Oats"]')!
    await act(async () => {
      click(deleteBtn)
    })
    const confirmDialog = document.body.querySelector('[role="alertdialog"]')!
    expect(confirmDialog.textContent).toContain('Rolled Oats')
    const confirmBtn = confirmDialog.querySelector('.dialog-confirm') as HTMLButtonElement
    await act(async () => {
      click(confirmBtn)
    })
    await flush()
    expect(mock.call).toHaveBeenCalledWith('diet.deleteInventoryItem', { id: 'inv-2' })
    expect(host.textContent).not.toContain('Rolled Oats')
  })

  it('reloads on EVENT_DIET_CHANGED and ignores stale out-of-order snapshot responses', async () => {
    const initial = makeSnapshot([makeItem({ id: 'inv-1', label: 'Initial Item', quantity: 100 })])
    const staleRefresh = createDeferred<DietSnapshot>()
    const freshRefresh = createDeferred<DietSnapshot>()
    let snapshotCallCount = 0

    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.setActiveContext') return params
        if (method === 'diet.getSnapshot') {
          snapshotCallCount += 1
          if (snapshotCallCount === 1) return initial
          if (snapshotCallCount === 2) return staleRefresh.promise
          return freshRefresh.promise
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    expect(host.textContent).toContain('Initial Item')

    // Trigger two overlapping change events where the second resolves before the first.
    await act(async () => {
      mock.emitChanged()
    })
    await act(async () => {
      mock.emitChanged()
    })
    expect(snapshotCallCount).toBe(3)

    await act(async () => {
      freshRefresh.resolve(makeSnapshot([makeItem({ id: 'inv-3', label: 'Fresh Item', quantity: 300 })]))
    })
    await flush()
    expect(host.textContent).toContain('Fresh Item')
    expect(host.textContent).not.toContain('Initial Item')

    await act(async () => {
      staleRefresh.resolve(makeSnapshot([makeItem({ id: 'inv-2', label: 'Stale Item', quantity: 200 })]))
    })
    await flush()
    expect(host.textContent).toContain('Fresh Item')
    expect(host.textContent).not.toContain('Stale Item')
  })

  it('ignores Escape key events when workspace container is inside an [inert] ancestor', async () => {
    const mock = makeMockCtx({ snapshot: makeSnapshot([]) })
    const wrapper = document.createElement('div')
    wrapper.setAttribute('inert', '')
    wrapper.appendChild(host)
    document.body.appendChild(wrapper)

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()

    // Open Inventory sheet and verify nested Escape closes dialog first, then sheet, while honoring [inert]
    await openSheet(host, 'Inventory')

    const addBtn = Array.from(host.querySelectorAll('.diet-sheet-header button')).find((b) =>
      b.textContent?.includes('Add Item')
    )!
    await act(async () => {
      click(addBtn)
    })
    expect(queryNestedDialog()).not.toBeNull()

    // Pressing Escape while parked ([inert]) must NOT dismiss the nested dialog OR the sheet.
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(queryNestedDialog()).not.toBeNull()
    expect(
      host.querySelector('.diet-sheet-backdrop')?.classList.contains('diet-sheet-backdrop--parked')
    ).toBe(false)

    // Once active (un-parked), first Escape closes ONLY the nested Add Item dialog (sheet stays open!).
    wrapper.removeAttribute('inert')
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(queryNestedDialog()).toBeNull()
    expect(
      host.querySelector('.diet-sheet-backdrop')?.classList.contains('diet-sheet-backdrop--parked')
    ).toBe(false)

    // Second Escape closes the Inventory sheet itself.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(
      host.querySelector('.diet-sheet-backdrop')?.classList.contains('diet-sheet-backdrop--parked')
    ).toBe(true)

    wrapper.remove()
  })

  it('mounts and cleans up ref-counted piframe-diet-styles via workspace.tsx', async () => {
    const mock = makeMockCtx({ snapshot: makeSnapshot([]) })
    const mountEl = document.createElement('div')
    document.body.appendChild(mountEl)

    let unmount!: () => void
    await act(async () => {
      unmount = mount(mountEl, mock.ctx)
    })
    await flush()

    expect(document.getElementById('piframe-diet-styles')).not.toBeNull()
    expect(mountEl.querySelector('.diet-header')).not.toBeNull()

    await act(async () => {
      unmount()
    })
    expect(document.getElementById('piframe-diet-styles')).toBeNull()
    mountEl.remove()
  })

  it('blocks Escape from dismissing Add Item dialog while save is in flight', async () => {
    const saveDeferred = createDeferred<InventoryItem>()
    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') return makeSnapshot([])
        if (method === 'diet.setActiveContext') return params
        if (method === 'diet.addInventoryItem') return saveDeferred.promise
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openSheet(host, 'Inventory')

    const addBtn = Array.from(host.querySelectorAll('.diet-sheet-header button')).find((b) =>
      b.textContent?.includes('Add Item')
    )!
    await act(async () => {
      click(addBtn)
    })

    const dialog = queryNestedDialog()!
    await act(async () => {
      setInputValue(dialog.querySelector('input[name="label"]') as HTMLInputElement, 'Salmon')
      setInputValue(dialog.querySelector('input[name="quantity"]') as HTMLInputElement, '400')
      setInputValue(dialog.querySelector('input[name="unit"]') as HTMLInputElement, 'g')
      setInputValue(dialog.querySelector('input[name="protein"]') as HTMLInputElement, '20')
      setInputValue(dialog.querySelector('input[name="carbs"]') as HTMLInputElement, '0')
      setInputValue(dialog.querySelector('input[name="fat"]') as HTMLInputElement, '13')
    })

    await act(async () => {
      click(dialog.querySelector('button[type="submit"]') as HTMLButtonElement)
    })
    expect(dialog.textContent).toContain('Saving…')

    // Pressing Escape while saving must NOT close the dialog.
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(queryNestedDialog()).not.toBeNull()

    // Once save resolves, dialog closes normally.
    await act(async () => {
      saveDeferred.resolve(
        makeItem({
          id: 'inv-salmon',
          label: 'Salmon',
          quantity: 400,
          unit: 'g',
          macros: { protein: 20, carbs: 0, fat: 13 },
          macroBasis: { amount: 100, unit: 'g' }
        })
      )
    })
    await flush()
    expect(queryNestedDialog()).toBeNull()
  })

  it('tracks busy state independently per row during concurrent mutations', async () => {
    const items = [
      makeItem({ id: 'inv-a', label: 'Alpha Oats', quantity: 500, unit: 'g' }),
      makeItem({ id: 'inv-b', label: 'Beta Rice', quantity: 500, unit: 'g' })
    ]
    const deleteA = createDeferred<{ deleted: true; id: string }>()
    const deleteB = createDeferred<{ deleted: true; id: string }>()

    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') return makeSnapshot(items)
        if (method === 'diet.setActiveContext') return params
        if (method === 'diet.deleteInventoryItem') {
          const { id } = params as { id: string }
          return id === 'inv-a' ? deleteA.promise : deleteB.promise
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openSheet(host, 'Inventory')

    const restockA = host.querySelector('button[aria-label="Restock Alpha Oats"]') as HTMLButtonElement
    const restockB = host.querySelector('button[aria-label="Restock Beta Rice"]') as HTMLButtonElement
    const deleteBtnA = host.querySelector('button[aria-label="Delete Alpha Oats"]') as HTMLButtonElement
    const deleteBtnB = host.querySelector('button[aria-label="Delete Beta Rice"]') as HTMLButtonElement

    // Start delete mutation on row A, then on row B while A is still in flight.
    await act(async () => {
      click(deleteBtnA)
    })
    await act(async () => {
      const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Delete'
      )!
      click(confirmBtn)
    })
    expect(restockA.disabled).toBe(true)
    expect(restockB.disabled).toBe(false)

    await act(async () => {
      click(deleteBtnB)
    })
    await act(async () => {
      const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Delete'
      )!
      click(confirmBtn)
    })
    // Both rows must remain disabled simultaneously.
    expect(restockA.disabled).toBe(true)
    expect(restockB.disabled).toBe(true)

    // Resolving row A must NOT clear row B's busy state.
    await act(async () => {
      deleteA.resolve({ deleted: true, id: 'inv-a' })
    })
    await flush()
    expect(restockA.disabled).toBe(false)
    expect(restockB.disabled).toBe(true)

    // Resolving row B clears row B's busy state.
    await act(async () => {
      deleteB.resolve({ deleted: true, id: 'inv-b' })
    })
    await flush()
    expect(restockA.disabled).toBe(false)
    expect(restockB.disabled).toBe(false)
  })

  it('sorts count-unit items with mass macroBasis accurately under Highest Protein', async () => {
    const items = [
      makeItem({
        id: 'inv-1',
        label: 'Tuna Can',
        quantity: 3,
        unit: 'can',
        macros: { protein: 24, carbs: 0, fat: 1 },
        macroBasis: { amount: 100, unit: 'g' }
      }),
      makeItem({
        id: 'inv-2',
        label: 'Whey Isolate',
        quantity: 10,
        unit: 'scoop',
        macros: { protein: 22, carbs: 1, fat: 1 },
        macroBasis: { amount: 1, unit: 'scoop' }
      }),
      makeItem({
        id: 'inv-3',
        label: 'Chicken Breast',
        quantity: 500,
        unit: 'g',
        macros: { protein: 31, carbs: 0, fat: 3.6 },
        macroBasis: { amount: 100, unit: 'g' }
      }),
      makeItem({
        id: 'inv-4',
        label: 'Greek Yogurt',
        quantity: 2,
        unit: 'pack',
        macros: { protein: 10, carbs: 4, fat: 0 },
        macroBasis: { amount: 100, unit: 'g' }
      })
    ]
    const mock = makeMockCtx({ snapshot: makeSnapshot(items) })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openSheet(host, 'Inventory')

    const sortSelect = host.querySelector('select[aria-label="Sort inventory"]') as HTMLSelectElement
    await act(async () => {
      sortSelect.value = 'protein'
      sortSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })

    const labels = Array.from(host.querySelectorAll('.diet-item-label')).map((el) => el.textContent)
    // Chicken Breast (31/100g) > Tuna Can (24/100g) > Whey Isolate (22/scoop) > Greek Yogurt (10/100g)
    expect(labels).toEqual(['Chicken Breast', 'Tuna Can', 'Whey Isolate', 'Greek Yogurt'])
  })

  it('resets qty, unit, and error when switching RestockPopover directly between inventory items', async () => {
    const items = [
      makeItem({ id: 'inv-a', label: 'Chicken Breast', quantity: 500, unit: 'g' }),
      makeItem({ id: 'inv-b', label: 'Eggs', quantity: 6, unit: 'pcs' })
    ]
    const mock = makeMockCtx({ snapshot: makeSnapshot(items) })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openSheet(host, 'Inventory')

    // Open Restock on item A (g), edit qty/unit, and trigger validation error
    const restockA = host.querySelector('button[aria-label="Restock Chicken Breast"]')!
    await act(async () => {
      click(restockA)
    })
    const popoverA = document.body.querySelector('[role="dialog"][aria-label="Restock item"]')!
    await act(async () => {
      setInputValue(popoverA.querySelector('input[name="restockQuantity"]') as HTMLInputElement, '0')
      setInputValue(popoverA.querySelector('input[name="restockUnit"]') as HTMLInputElement, 'kg')
    })
    await act(async () => {
      click(popoverA.querySelector('button[type="submit"]') as HTMLButtonElement)
    })
    expect(popoverA.textContent).toContain('Enter a quantity greater than 0.')

    // Switch directly to Restock on item B (pcs) without closing first
    const restockB = host.querySelector('button[aria-label="Restock Eggs"]')!
    await act(async () => {
      click(restockB)
    })
    const popoverB = document.body.querySelector('[role="dialog"][aria-label="Restock item"]')!
    expect(popoverB.textContent).toContain('Restock Eggs')
    expect(popoverB.textContent).not.toContain('Enter a quantity greater than 0.')
    expect((popoverB.querySelector('input[name="restockQuantity"]') as HTMLInputElement).value).toBe('1')
    expect((popoverB.querySelector('input[name="restockUnit"]') as HTMLInputElement).value).toBe('pcs')
  })

  it('does not strand portaled overlays when closing or switching sheets', async () => {
    const items = [makeItem({ id: 'inv-a', label: 'Chicken Breast', quantity: 500, unit: 'g' })]
    const mock = makeMockCtx({ snapshot: makeSnapshot(items) })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()
    await openSheet(host, 'Inventory')

    // Open Edit dialog (portaled into document.body) inside Inventory sheet
    const editBtn = host.querySelector('button[aria-label="Edit Chicken Breast"]')!
    await act(async () => {
      click(editBtn)
    })
    expect(queryNestedDialog()).not.toBeNull()

    // Programmatically navigate to Cookbook while Edit dialog is open
    await act(async () => {
      await mock.navigate('navigate', { tab: 'cookbook' })
    })
    await flush()

    // Portaled dialog must not linger over Cookbook, and switching back does not resurrect it
    expect(queryNestedDialog()).toBeNull()
    await act(async () => {
      await mock.navigate('navigate', { tab: 'inventory' })
    })
    await flush()
    expect(queryNestedDialog()).toBeNull()

    // Open Restock popover and close the Inventory sheet -> popover is torn down cleanly
    const restockBtn = host.querySelector('button[aria-label="Restock Chicken Breast"]')!
    await act(async () => {
      click(restockBtn)
    })
    expect(document.body.querySelector('[role="dialog"][aria-label="Restock item"]')).not.toBeNull()
    await act(async () => {
      await mock.navigate('navigate', { tab: 'regime' })
    })
    await flush()
    expect(document.body.querySelector('[role="dialog"][aria-label="Restock item"]')).toBeNull()

    // Open Inventory again and open ConfirmDialog -> switching to Batches clears ConfirmDialog
    await openSheet(host, 'Inventory')
    const deleteBtn = host.querySelector('button[aria-label="Delete Chicken Breast"]')!
    await act(async () => {
      click(deleteBtn)
    })
    expect(document.body.querySelector('[role="alertdialog"]')).not.toBeNull()
    await act(async () => {
      await mock.navigate('navigate', { tab: 'batches' })
    })
    await flush()
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull()
  })

  it('keeps close fill:forwards animation active until backdrop is parked (no snap-back jitter on close)', async () => {
    const mock = makeMockCtx({ snapshot: makeSnapshot([]) })
    const animations: Array<{
      el: HTMLElement
      finished: Deferred<void>
      cancel: ReturnType<typeof vi.fn>
      parkedAtCancel: boolean | null
    }> = []

    const originalAnimate = HTMLElement.prototype.animate
    HTMLElement.prototype.animate = function mockAnimate() {
      const finished = createDeferred<void>()
      const record: (typeof animations)[number] = {
        el: this,
        finished,
        cancel: vi.fn(() => {
          const backdrop = host.querySelector('.diet-sheet-backdrop')
          record.parkedAtCancel = Boolean(backdrop?.classList.contains('diet-sheet-backdrop--parked'))
        }),
        parkedAtCancel: null
      }
      animations.push(record)
      return {
        finished: finished.promise,
        cancel: record.cancel
      } as unknown as Animation
    }

    try {
      await act(async () => {
        root.render(<DietApp ctx={mock.ctx} />)
      })
      await flush()

      await openSheet(host, 'Inventory')
      const countAfterOpen = animations.length
      expect(countAfterOpen).toBeGreaterThanOrEqual(1)

      // Start close animation
      await act(async () => {
        click(host.querySelector('.diet-sheet-header button[aria-label="Close"]')!)
      })
      const closeAnims = animations.slice(countAfterOpen)
      expect(closeAnims.length).toBeGreaterThanOrEqual(2)
      const dialogCloseAnim = closeAnims[0]
      const backdropCloseAnim = closeAnims[1]

      // Backdrop stays unparked while close animation is in progress
      expect(
        host.querySelector('.diet-sheet-backdrop')?.classList.contains('diet-sheet-backdrop--parked')
      ).toBe(false)

      // Resolve close animation -> backdrop must be parked BEFORE cancel() strips fill:'forwards'
      await act(async () => {
        dialogCloseAnim.finished.resolve()
        backdropCloseAnim.finished.resolve()
        await Promise.resolve()
      })
      await flush()

      expect(
        host.querySelector('.diet-sheet-backdrop')?.classList.contains('diet-sheet-backdrop--parked')
      ).toBe(true)
      expect(dialogCloseAnim.cancel).toHaveBeenCalled()
      expect(dialogCloseAnim.parkedAtCancel).toBe(true)
      expect(backdropCloseAnim.parkedAtCancel).toBe(true)
    } finally {
      HTMLElement.prototype.animate = originalAnimate
    }
  })
})
