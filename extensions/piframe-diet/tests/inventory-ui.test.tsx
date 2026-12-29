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
  type RestockResult,
  type WorkspaceExtensionContext
} from '../src/shared/types'
import { DietApp } from '../src/renderer/DietApp'
import mount from '../src/renderer/workspace'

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

describe('piframe-diet styles.css design tokens', () => {
  it('uses unified pane header tokens, :where resets, button border rules, and no hardcoded colors', () => {
    const cssPath = path.resolve(import.meta.dirname, '../src/renderer/styles.css')
    const css = fs.readFileSync(cssPath, 'utf8')

    expect(css).toContain('var(--pane-heading-height, 40px)')
    expect(css).toContain('border-bottom: 1px solid var(--pane-divider)')
    expect(css).toContain(':where(')
    expect(css).toContain('background-clip: padding-box')
    expect(css).not.toContain('.pf-btn--md')
    expect(css).toContain('.diet-root .pf-btn:not(.pf-btn--sm):not(.pf-btn--lg)')
    expect(css).toContain('.diet-dialog .pf-btn:not(.pf-btn--sm):not(.pf-btn--lg)')
    expect(css).toContain('.diet-popover .pf-btn:not(.pf-btn--sm):not(.pf-btn--lg)')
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

  it('renders 40px header with Diet title, SegmentedControl tabs, loads snapshot, and switches tabs', async () => {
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
    expect(header?.querySelector('.diet-title')?.textContent).toBe('Diet')

    const tabGroup = host.querySelector('[role="radiogroup"][aria-label="Diet sections"]')
    expect(tabGroup).not.toBeNull()
    const radios = Array.from(tabGroup?.querySelectorAll('[role="radio"]') ?? [])
    expect(radios.map((r) => r.textContent?.trim())).toEqual([
      'Inventory (1)',
      'Cookbook (0)',
      'Batches (0)',
      'Regime'
    ])
    expect(radios[0].getAttribute('aria-checked')).toBe('true')
    expect(mock.call).toHaveBeenCalledWith('diet.getSnapshot')
    expect(mock.activeContexts.at(-1)).toEqual({
      tab: 'inventory',
      recipeId: null,
      batchId: null,
      regimeDate: null
    })

    // Switch to Cookbook placeholder via navigation command
    await act(async () => {
      const navRes = await mock.navigate('navigate', { tab: 'cookbook', recipeId: 'rcp-abc' })
      expect(navRes).toEqual({ ok: true })
    })
    await flush()

    expect(radios[1].getAttribute('aria-checked')).toBe('true')
    expect(host.textContent).toContain('Cookbook')
    expect(mock.activeContexts.at(-1)).toEqual({
      tab: 'cookbook',
      recipeId: 'rcp-abc',
      batchId: null,
      regimeDate: null
    })

    // Switch to Batches placeholder via tab click
    await act(async () => {
      click(radios[2])
    })
    await flush()
    expect(radios[2].getAttribute('aria-checked')).toBe('true')
    expect(host.textContent).toContain('Batches')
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

    // 1. Add item via header CTA -> InventoryItemDialog
    const addBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add Item')
    )!
    await act(async () => {
      click(addBtn)
    })

    const dialog = document.body.querySelector('[role="dialog"]')!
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
    const editDialog = document.body.querySelector('[role="dialog"]')!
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

    // Open Add Item dialog
    const addBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add Item')
    )!
    await act(async () => {
      click(addBtn)
    })
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()

    // Pressing Escape while parked ([inert]) must NOT dismiss the dialog.
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()

    // Once active (un-parked), Escape dismisses the dialog normally.
    wrapper.removeAttribute('inert')
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()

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

    const addBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add Item')
    )!
    await act(async () => {
      click(addBtn)
    })

    const dialog = document.body.querySelector('[role="dialog"]')!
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
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()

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
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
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

  it('does not strand portaled overlays over the new tab on programmatic tab switch', async () => {
    const items = [makeItem({ id: 'inv-a', label: 'Chicken Breast', quantity: 500, unit: 'g' })]
    const mock = makeMockCtx({ snapshot: makeSnapshot(items) })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()

    // Open Edit dialog (portaled into document.body) on Inventory tab
    const editBtn = host.querySelector('button[aria-label="Edit Chicken Breast"]')!
    await act(async () => {
      click(editBtn)
    })
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()

    // Programmatically navigate to Cookbook while Edit dialog is open
    await act(async () => {
      await mock.navigate('navigate', { tab: 'cookbook' })
    })
    await flush()

    // Portaled dialog must not linger over Cookbook
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()

    // Switching back to Inventory should re-show the dialog and keep it dismissible
    await act(async () => {
      await mock.navigate('navigate', { tab: 'inventory' })
    })
    await flush()
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()

    // Transient ConfirmDialog is cleared when switching away programmatically
    const deleteBtn = host.querySelector('button[aria-label="Delete Chicken Breast"]')!
    await act(async () => {
      click(deleteBtn)
    })
    expect(document.body.querySelector('[role="alertdialog"], [role="dialog"]')).not.toBeNull()
    await act(async () => {
      await mock.navigate('navigate', { tab: 'batches' })
    })
    await flush()
    expect(document.body.querySelector('[role="alertdialog"], [role="dialog"]')).toBeNull()
  })
})
