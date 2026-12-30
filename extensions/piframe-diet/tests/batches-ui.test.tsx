// @vitest-environment jsdom
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EVENT_DIET_CHANGED,
  type BatchDishPortionUsage,
  type BatchRequirementsResult,
  type BatchWithRequirements,
  type DietActiveContext,
  type DietSnapshot,
  type InventoryItem,
  type Recipe,
  type RegimeDayView,
  type WorkspaceExtensionContext
} from '../src/shared/types'
import { calculateBatchRequirements } from '../src/shared/batch-calc'
import { batchDishUsageKey, formatLocalDate } from '../src/shared/regime-calc'
import { DietApp } from '../src/renderer/DietApp'
import { BatchesView } from '../src/renderer/components/BatchesView'
import { createDietRpcClient } from '../src/renderer/rpc-client'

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

function findPillButton(host: HTMLElement, label: 'Inventory' | 'Cookbook' | 'Batches'): HTMLButtonElement {
  const pillBar = host.querySelector('.pf-pill-bar[aria-label="Diet sections"]')
  const btn = Array.from(pillBar?.querySelectorAll('button') ?? []).find((b) =>
    b.textContent?.trim().startsWith(label)
  ) as HTMLButtonElement | undefined
  if (!btn) throw new Error(`Header PillBar button "${label}" not found`)
  return btn
}

function queryNestedDialog(): Element | null {
  return document.body.querySelector('[role="dialog"]:not(.diet-sheet-dialog)')
}

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeItem(
  overrides: Partial<InventoryItem> & { id: string; label: string }
): InventoryItem {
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

function makeChickenRecipe(): Recipe {
  return {
    id: 'rcp-chicken01',
    title: 'Lemon Herb Chicken & Rice',
    tags: ['meal-prep', 'high-protein'],
    servingsNote: '1 bowl',
    prepMinutes: 15,
    cookMinutes: 25,
    ingredients: [
      {
        id: 'ing-chk',
        primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' },
        alternative: { label: 'Turkey Breast', quantity: 200, unit: 'g' }
      },
      {
        id: 'ing-rice',
        primary: { label: 'Jasmine Rice', quantity: 100, unit: 'g' }
      },
      {
        id: 'ing-garlic',
        primary: { label: 'Garlic', quantity: 2, unit: 'clove' }
      }
    ],
    macrosPerPortion: { protein: 66, carbs: 78, fat: 8 },
    macrosAutoCalculated: true,
    instructions: 'Cook rice and grill chicken.',
    images: [],
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z'
  }
}

function makeOatsRecipe(): Recipe {
  return {
    id: 'rcp-oats01',
    title: 'Greek Yogurt Berry Oats',
    tags: ['breakfast'],
    servingsNote: '1 jar',
    prepMinutes: 5,
    cookMinutes: 0,
    ingredients: [
      {
        id: 'ing-oats',
        primary: { label: 'Rolled Oats', quantity: 60, unit: 'g' }
      },
      {
        id: 'ing-yogurt',
        primary: { label: 'Greek Yogurt', quantity: 150, unit: 'g' }
      }
    ],
    macrosPerPortion: { protein: 22, carbs: 45, fat: 6 },
    macrosAutoCalculated: false,
    instructions: 'Stir and chill overnight.',
    images: [],
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z'
  }
}

function wrapWithLiveRequirements(
  batch: BatchWithRequirements['batch'],
  recipes: Recipe[],
  inventory: InventoryItem[]
): BatchWithRequirements {
  const requirements: BatchRequirementsResult | null =
    batch.status === 'in_progress'
      ? calculateBatchRequirements(batch, recipes, inventory)
      : null
  return { batch, requirements }
}

function makeDoneBatch(): BatchWithRequirements {
  return {
    batch: {
      id: 'bat-done01',
      title: 'Sunday Prep',
      status: 'done',
      notes: 'Stored in glass containers.',
      dishes: [
        {
          dishId: 'dsh-done-1',
          recipeId: 'rcp-chicken01',
          portions: 2,
          ingredientChoices: {
            'ing-chk': 'primary',
            'ing-rice': 'primary',
            'ing-garlic': 'primary'
          }
        }
      ],
      createdAt: '2026-12-21T09:00:00.000Z',
      updatedAt: '2026-12-21T11:30:00.000Z',
      preparedAt: '2026-12-21T11:30:00.000Z',
      cancelledAt: null,
      completedSnapshot: {
        dishes: [
          {
            dishId: 'dsh-done-1',
            recipeId: 'rcp-chicken01',
            recipeTitle: 'Frozen Lemon Chicken',
            portions: 2,
            macrosPerPortion: { protein: 66, carbs: 78, fat: 8 },
            totalMacros: { protein: 132, carbs: 156, fat: 16 },
            resolvedIngredients: [
              {
                ingredientId: 'ing-chk',
                choice: 'primary',
                label: 'Chicken Breast',
                brand: 'Kirkland',
                quantityPerPortion: 200,
                totalQuantity: 400,
                unit: 'g'
              },
              {
                ingredientId: 'ing-rice',
                choice: 'primary',
                label: 'Jasmine Rice',
                quantityPerPortion: 100,
                totalQuantity: 200,
                unit: 'g'
              }
            ]
          }
        ],
        totalPortions: 2,
        totalMacros: { protein: 132, carbs: 156, fat: 16 },
        deductions: [
          {
            inventoryItemId: 'inv-chk',
            label: 'Chicken Breast',
            brand: 'Kirkland',
            deductedQuantity: 400,
            unit: 'g',
            remainingQuantity: 600
          },
          {
            inventoryItemId: 'inv-rice',
            label: 'Jasmine Rice',
            brand: 'Royal',
            deductedQuantity: 200,
            unit: 'g',
            remainingQuantity: 300
          }
        ]
      }
    },
    requirements: null
  }
}

function makeCancelledBatch(): BatchWithRequirements {
  return {
    batch: {
      id: 'bat-cancel01',
      title: 'Skipped Midweek Prep',
      status: 'cancelled',
      dishes: [
        {
          dishId: 'dsh-can-1',
          recipeId: 'rcp-oats01',
          portions: 2,
          ingredientChoices: {}
        }
      ],
      createdAt: '2026-12-22T09:00:00.000Z',
      updatedAt: '2026-12-22T10:00:00.000Z',
      preparedAt: null,
      cancelledAt: '2026-12-22T10:00:00.000Z'
    },
    requirements: null
  }
}

function makeMockCtx(options: {
  snapshot: DietSnapshot
  call?: (method: string, params?: unknown) => Promise<unknown>
}) {
  const eventHandlers = new Set<
    (event: { extensionId: string; event: string; payload?: unknown }) => void
  >()
  const askAbout = vi.fn()
  const call = vi.fn(async (method: string, params?: unknown) => {
    if (method === 'diet.getRegimeDay') {
      const date = (params as { date?: string } | undefined)?.date ?? formatLocalDate()
      return makeEmptyRegimeDay(date)
    }
    if (options.call) {
      return options.call(method, params)
    }
    if (method === 'diet.getSnapshot') return options.snapshot
    if (method === 'diet.setActiveContext') return params as DietActiveContext
    throw new Error(`Unexpected RPC: ${method}`)
  })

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
    chat: {
      askAbout,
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
    ctx,
    call,
    askAbout,
    emitChanged: () => {
      for (const handler of eventHandlers) {
        handler({ extensionId: 'piframe-diet', event: EVENT_DIET_CHANGED })
      }
    }
  }
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
}

function findButtonByText(text: string, root: ParentNode = document): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll('button')).find((btn) =>
    (btn.textContent ?? '').trim().includes(text)
  )
}

function findExactButton(text: string, root: ParentNode = document): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll('button')).find(
    (btn) => (btn.textContent ?? '').trim() === text
  )
}

async function flushPromises(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('BatchesView and BatchRestockDialog', () => {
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
    vi.restoreAllMocks()
  })

  function renderView(overrides: Partial<Parameters<typeof BatchesView>[0]> & {
    batches: BatchWithRequirements[]
    recipes: Recipe[]
    inventory: InventoryItem[]
    batchPortionUsage?: Record<string, BatchDishPortionUsage>
    rpcCall?: (method: string, params?: unknown) => Promise<unknown>
  }) {
    const { ctx, call, askAbout } = makeMockCtx({
      snapshot: {
        inventory: overrides.inventory,
        recipes: overrides.recipes,
        batches: overrides.batches,
        batchPortionUsage: overrides.batchPortionUsage ?? {},
        regimeDates: []
      },
      call: overrides.rpcCall
    })
    const rpcClient = createDietRpcClient(ctx.rpc)
    const onSelectBatch = overrides.onSelectBatch ?? vi.fn()
    const onOpenRecipe = overrides.onOpenRecipe ?? vi.fn()
    const onReload = overrides.onReload ?? vi.fn(async () => {})
    const containerRef = overrides.containerRef ?? createRef<HTMLDivElement | null>()

    return {
      call,
      onSelectBatch,
      onOpenRecipe,
      onReload,
      containerRef,
      render: async (nextSelectedId?: string | null, nextBatches?: BatchWithRequirements[]) => {
        await act(async () => {
          root.render(
            <div ref={containerRef}>
              <BatchesView
                batches={nextBatches ?? overrides.batches}
                recipes={overrides.recipes}
                inventory={overrides.inventory}
                batchPortionUsage={overrides.batchPortionUsage}
                loading={overrides.loading ?? false}
                selectedBatchId={nextSelectedId !== undefined ? nextSelectedId : (overrides.selectedBatchId ?? null)}
                onSelectBatch={onSelectBatch}
                onOpenRecipe={onOpenRecipe}
                createSignal={overrides.createSignal ?? { tab: 'batches', seq: 0 }}
                rpcClient={rpcClient}
                onReload={onReload}
                containerRef={containerRef}
              />
            </div>
          )
        })
      }
    }
  }

  it('groups and filters batches by All, In Progress, Done, and Cancelled', async () => {
    const chicken = makeChickenRecipe()
    const oats = makeOatsRecipe()
    const inventory = [
      makeItem({ id: 'inv-chk', label: 'Chicken Breast', quantity: 500, unit: 'g' })
    ]
    const active = wrapWithLiveRequirements(
      {
        id: 'bat-active01',
        title: 'Week 52 Meal Prep',
        status: 'in_progress',
        dishes: [{ dishId: 'dsh-1', recipeId: chicken.id, portions: 2, ingredientChoices: {} }],
        createdAt: '2026-12-28T09:00:00.000Z',
        updatedAt: '2026-12-28T10:00:00.000Z',
        preparedAt: null,
        cancelledAt: null
      },
      [chicken, oats],
      inventory
    )
    const done = makeDoneBatch()
    const cancelled = makeCancelledBatch()

    const { render } = renderView({
      batches: [active, done, cancelled],
      recipes: [chicken, oats],
      inventory
    })
    await render()

    const sidebar = host.querySelector('.diet-split-sidebar')!
    expect(sidebar.textContent).toContain('Week 52 Meal Prep')
    expect(sidebar.textContent).toContain('Sunday Prep')
    expect(sidebar.textContent).toContain('Skipped Midweek Prep')

    // Group headings exist in All mode
    const groupHeadings = Array.from(sidebar.querySelectorAll('.diet-batch-group-label')).map((el) =>
      el.textContent?.trim()
    )
    expect(groupHeadings).toEqual(['In Progress', 'Done', 'Cancelled'])

    const filterGroup = sidebar.querySelector('[aria-label="Filter batches by status"]')!
    await act(async () => {
      findExactButton('Done', filterGroup)!.click()
    })
    expect(sidebar.textContent).toContain('Sunday Prep')
    expect(sidebar.textContent).not.toContain('Week 52 Meal Prep')
    expect(sidebar.textContent).not.toContain('Skipped Midweek Prep')

    await act(async () => {
      findExactButton('Cancelled', filterGroup)!.click()
    })
    expect(sidebar.textContent).toContain('Skipped Midweek Prep')
    expect(sidebar.textContent).not.toContain('Sunday Prep')

    await act(async () => {
      findExactButton('In Progress', filterGroup)!.click()
    })
    expect(sidebar.textContent).toContain('Week 52 Meal Prep')
    expect(sidebar.textContent).not.toContain('Skipped Midweek Prep')
  })

  it('renders dishes, portion steppers, Primary/Alternative toggle, requirement filters, and strict Mark Done gate', async () => {
    const chicken = makeChickenRecipe()
    const oats = makeOatsRecipe()
    const inventory = [
      makeItem({ id: 'inv-chk', label: 'Chicken Breast', quantity: 500, unit: 'g' }), // available (need 400g)
      makeItem({ id: 'inv-trky', label: 'Turkey Breast', quantity: 600, unit: 'g' }), // alt available
      makeItem({ id: 'inv-rice', label: 'Jasmine Rice', quantity: 50, unit: 'g' }), // partial (need 200g, missing 150g)
      makeItem({ id: 'inv-garlic-g', label: 'Garlic', quantity: 80, unit: 'g' }) // unit_mismatch vs clove!
    ]
    const active = wrapWithLiveRequirements(
      {
        id: 'bat-active01',
        title: 'Week 52 Meal Prep',
        status: 'in_progress',
        dishes: [
          {
            dishId: 'dsh-1',
            recipeId: chicken.id,
            portions: 2,
            ingredientChoices: { 'ing-chk': 'primary' }
          }
        ],
        createdAt: '2026-12-28T09:00:00.000Z',
        updatedAt: '2026-12-28T10:00:00.000Z',
        preparedAt: null,
        cancelledAt: null
      },
      [chicken, oats],
      inventory
    )

    const onOpenRecipe = vi.fn()
    const { render, call } = renderView({
      batches: [active],
      recipes: [chicken, oats],
      inventory,
      selectedBatchId: active.batch.id,
      onOpenRecipe,
      rpcCall: async (method) => {
        if (method === 'diet.updateBatch') return active
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })
    await render()

    // Strict gate: Mark Done is disabled and inline Banner explains shortfall + mismatch
    const markDoneBtn = findExactButton('Mark Done', host)!
    expect(markDoneBtn.disabled).toBe(true)
    const banner = host.querySelector('.pf-banner')!
    expect(banner.textContent).toContain('Cannot mark done')
    expect(banner.textContent).toMatch(/Jasmine Rice|short/i)
    expect(banner.textContent).toMatch(/Garlic|mismatch/i)

    // Clicking recipe title invokes onOpenRecipe
    const recipeLink = findButtonByText('Lemon Herb Chicken & Rice', host)!
    await act(async () => {
      recipeLink.click()
    })
    expect(onOpenRecipe).toHaveBeenCalledWith('rcp-chicken01')

    // Portion stepper + calls updateBatch
    const incBtn = host.querySelector('button[aria-label="Increase portions for Lemon Herb Chicken & Rice"]') as HTMLButtonElement
    await act(async () => {
      incBtn.click()
    })
    await flushPromises()
    expect(call).toHaveBeenCalledWith('diet.updateBatch', {
      id: 'bat-active01',
      updateDishes: [{ dishId: 'dsh-1', portions: 3 }]
    })

    // Primary <-> Alternative toggle calls updateBatch with ingredientChoices
    const altBtn = findButtonByText('Alternative: Turkey Breast', host)!
    await act(async () => {
      altBtn.click()
    })
    await flushPromises()
    expect(call).toHaveBeenCalledWith('diet.updateBatch', {
      id: 'bat-active01',
      updateDishes: [{ dishId: 'dsh-1', ingredientChoices: { 'ing-chk': 'alternative' } }]
    })

    // Requirements filter tabs
    const reqTabs = host.querySelector('[aria-label="Filter requirements"]')!
    expect(host.textContent).toContain('Chicken Breast')
    expect(host.textContent).toContain('Jasmine Rice')
    expect(host.textContent).toContain('Garlic')

    await act(async () => {
      findButtonByText('To Buy', reqTabs)!.click()
    })
    let tableText = host.querySelector('.diet-req-table')!.textContent ?? ''
    expect(tableText).toContain('Jasmine Rice')
    expect(tableText).not.toContain('Chicken Breast')
    expect(tableText).not.toContain('Garlic')

    await act(async () => {
      findButtonByText('Available', reqTabs)!.click()
    })
    tableText = host.querySelector('.diet-req-table')!.textContent ?? ''
    expect(tableText).toContain('Chicken Breast')
    expect(tableText).not.toContain('Jasmine Rice')

    await act(async () => {
      findButtonByText('Unit Mismatch', reqTabs)!.click()
    })
    tableText = host.querySelector('.diet-req-table')!.textContent ?? ''
    expect(tableText).toContain('Garlic')
    expect(tableText).toContain('80 g')
    expect(tableText).not.toContain('Jasmine Rice')
  })

  it('opens BatchRestockDialog pre-filled for existing compatible item and submits quick top-up without macros', async () => {
    const chicken = makeChickenRecipe()
    const inventory = [
      makeItem({ id: 'inv-chk', label: 'Chicken Breast', quantity: 500, unit: 'g' }),
      makeItem({
        id: 'inv-rice',
        label: 'Jasmine Rice',
        brand: 'Royal',
        quantity: 50,
        unit: 'g',
        macros: { protein: 7, carbs: 79, fat: 0.6 },
        macroBasis: { amount: 100, unit: 'g' }
      }),
      makeItem({ id: 'inv-garlic', label: 'Garlic', quantity: 10, unit: 'clove' })
    ]
    const active = wrapWithLiveRequirements(
      {
        id: 'bat-active01',
        title: 'Week 52 Meal Prep',
        status: 'in_progress',
        dishes: [{ dishId: 'dsh-1', recipeId: chicken.id, portions: 2, ingredientChoices: {} }],
        createdAt: '2026-12-28T09:00:00.000Z',
        updatedAt: '2026-12-28T10:00:00.000Z',
        preparedAt: null,
        cancelledAt: null
      },
      [chicken],
      inventory
    )

    const { render, call, onReload } = renderView({
      batches: [active],
      recipes: [chicken],
      inventory,
      selectedBatchId: active.batch.id,
      rpcCall: async (method, params) => {
        if (method === 'diet.restockInventoryItem') {
          return {
            item: { ...inventory[1], quantity: 200 },
            created: false,
            addedQuantity: 150,
            addedUnit: 'g'
          }
        }
        throw new Error(`Unexpected RPC: ${method} ${JSON.stringify(params)}`)
      }
    })
    await render()

    const restockBtn = host.querySelector(
      'button[aria-label="Restock Jasmine Rice"]'
    ) as HTMLButtonElement
    await act(async () => {
      restockBtn.click()
    })

    const dialog = document.body.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('Restock Jasmine Rice')
    const qtyInput = dialog.querySelector('input[name="quantity"]') as HTMLInputElement
    const unitInput = dialog.querySelector('input[name="unit"]') as HTMLInputElement
    expect(qtyInput.value).toBe('150')
    expect(unitInput.value).toBe('g')

    const itemSelect = dialog.querySelector('select[name="existingItemId"]') as HTMLSelectElement
    expect(itemSelect.value).toBe('inv-rice')

    // Submit directly without entering macros
    const submitBtn = findExactButton('Restock Item', dialog)!
    await act(async () => {
      submitBtn.click()
    })
    await flushPromises()

    expect(call).toHaveBeenCalledWith('diet.restockInventoryItem', {
      id: 'inv-rice',
      quantity: 150,
      unit: 'g'
    })
    expect(onReload).toHaveBeenCalled()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })

  it('opens BatchRestockDialog in create-new mode when no compatible item exists and submits brand and macros', async () => {
    const chicken = makeChickenRecipe()
    const inventory = [
      makeItem({ id: 'inv-chk', label: 'Chicken Breast', quantity: 500, unit: 'g' }),
      makeItem({ id: 'inv-garlic', label: 'Garlic', quantity: 10, unit: 'clove' })
    ]
    const active = wrapWithLiveRequirements(
      {
        id: 'bat-active01',
        title: 'Week 52 Meal Prep',
        status: 'in_progress',
        dishes: [{ dishId: 'dsh-1', recipeId: chicken.id, portions: 2, ingredientChoices: {} }],
        createdAt: '2026-12-28T09:00:00.000Z',
        updatedAt: '2026-12-28T10:00:00.000Z',
        preparedAt: null,
        cancelledAt: null
      },
      [chicken],
      inventory
    )

    const { render, call } = renderView({
      batches: [active],
      recipes: [chicken],
      inventory,
      selectedBatchId: active.batch.id,
      rpcCall: async (method) => {
        if (method === 'diet.restockInventoryItem') {
          return {
            item: makeItem({ id: 'inv-new', label: 'Jasmine Rice', brand: 'Nishiki', quantity: 200 }),
            created: true,
            addedQuantity: 200,
            addedUnit: 'g'
          }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })
    await render()

    const restockBtn = host.querySelector(
      'button[aria-label="Restock Jasmine Rice"]'
    ) as HTMLButtonElement
    await act(async () => {
      restockBtn.click()
    })

    const dialog = document.body.querySelector('[role="dialog"]')!
    expect((dialog.querySelector('input[name="quantity"]') as HTMLInputElement).value).toBe('200')
    expect((dialog.querySelector('input[name="unit"]') as HTMLInputElement).value).toBe('g')

    await act(async () => {
      setNativeValue(dialog.querySelector('input[name="brand"]') as HTMLInputElement, 'Nishiki')
      setNativeValue(dialog.querySelector('input[name="protein"]') as HTMLInputElement, '7')
      setNativeValue(dialog.querySelector('input[name="carbs"]') as HTMLInputElement, '79')
      setNativeValue(dialog.querySelector('input[name="fat"]') as HTMLInputElement, '0.6')
    })

    const submitBtn = findExactButton('Add & Restock', dialog)!
    await act(async () => {
      submitBtn.click()
    })
    await flushPromises()

    expect(call).toHaveBeenCalledWith('diet.restockInventoryItem', {
      label: 'Jasmine Rice',
      brand: 'Nishiki',
      quantity: 200,
      unit: 'g',
      macros: { protein: 7, carbs: 79, fat: 0.6 },
      macroBasis: { amount: 100, unit: 'g' }
    })
  })

  it('guards BatchRestockDialog Escape close while workspace is inert or saving', async () => {
    const chicken = makeChickenRecipe()
    const inventory = [
      makeItem({ id: 'inv-chk', label: 'Chicken Breast', quantity: 500, unit: 'g' }),
      makeItem({ id: 'inv-rice', label: 'Jasmine Rice', quantity: 50, unit: 'g' }),
      makeItem({ id: 'inv-garlic', label: 'Garlic', quantity: 10, unit: 'clove' })
    ]
    const active = wrapWithLiveRequirements(
      {
        id: 'bat-active01',
        title: 'Week 52 Meal Prep',
        status: 'in_progress',
        dishes: [{ dishId: 'dsh-1', recipeId: chicken.id, portions: 2, ingredientChoices: {} }],
        createdAt: '2026-12-28T09:00:00.000Z',
        updatedAt: '2026-12-28T10:00:00.000Z',
        preparedAt: null,
        cancelledAt: null
      },
      [chicken],
      inventory
    )

    let resolveRestock!: (value: unknown) => void
    const { render, containerRef } = renderView({
      batches: [active],
      recipes: [chicken],
      inventory,
      selectedBatchId: active.batch.id,
      rpcCall: (method) => {
        if (method === 'diet.restockInventoryItem') {
          return new Promise((resolve) => {
            resolveRestock = resolve
          })
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })
    await render()

    await act(async () => {
      ;(host.querySelector('button[aria-label="Restock Jasmine Rice"]') as HTMLButtonElement).click()
    })
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()

    // Mark workspace inert -> Escape must NOT close dialog
    containerRef.current!.setAttribute('inert', '')
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()

    containerRef.current!.removeAttribute('inert')
    // Start saving -> Escape must NOT close dialog while in-flight
    await act(async () => {
      findExactButton('Restock Item', document.body.querySelector('[role="dialog"]')!)!.click()
    })
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()

    await act(async () => {
      resolveRestock({
        item: inventory[1],
        created: false,
        addedQuantity: 150,
        addedUnit: 'g'
      })
    })
    await flushPromises()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })

  it('summarizes planned deductions in ConfirmDialog and calls completeBatch only when confirmed', async () => {
    const chicken = makeChickenRecipe()
    const inventory = [
      makeItem({ id: 'inv-chk', label: 'Chicken Breast', brand: 'Kirkland', quantity: 1000, unit: 'g' }),
      makeItem({ id: 'inv-rice', label: 'Jasmine Rice', brand: 'Royal', quantity: 500, unit: 'g' }),
      makeItem({ id: 'inv-garlic', label: 'Garlic', quantity: 10, unit: 'clove' })
    ]
    const active = wrapWithLiveRequirements(
      {
        id: 'bat-active01',
        title: 'Ready Prep Batch',
        status: 'in_progress',
        dishes: [{ dishId: 'dsh-1', recipeId: chicken.id, portions: 2, ingredientChoices: {} }],
        createdAt: '2026-12-28T09:00:00.000Z',
        updatedAt: '2026-12-28T10:00:00.000Z',
        preparedAt: null,
        cancelledAt: null
      },
      [chicken],
      inventory
    )
    expect(active.requirements?.canComplete).toBe(true)

    const { render, call, onReload } = renderView({
      batches: [active],
      recipes: [chicken],
      inventory,
      selectedBatchId: active.batch.id,
      rpcCall: async (method) => {
        if (method === 'diet.completeBatch') {
          return makeDoneBatch()
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })
    await render()

    const markDoneBtn = findExactButton('Mark Done', host)!
    expect(markDoneBtn.disabled).toBe(false)

    await act(async () => {
      markDoneBtn.click()
    })

    const confirm = document.body.querySelector('[role="alertdialog"]')!
    expect(confirm.textContent).toContain('Chicken Breast')
    expect(confirm.textContent).toContain('400 g')
    expect(confirm.textContent).toContain('Jasmine Rice')
    expect(confirm.textContent).toContain('200 g')
    expect(confirm.textContent).toContain('Garlic')
    expect(confirm.textContent).toContain('4 clove')

    // Cancel first -> no completeBatch RPC
    await act(async () => {
      findExactButton('Cancel', confirm)!.click()
    })
    expect(call).not.toHaveBeenCalledWith('diet.completeBatch', expect.anything())

    // Confirm -> executes completeBatch
    await act(async () => {
      markDoneBtn.click()
    })
    const confirmAgain = document.body.querySelector('[role="alertdialog"]')!
    await act(async () => {
      findExactButton('Mark Done', confirmAgain)!.click()
    })
    await flushPromises()
    expect(call).toHaveBeenCalledWith('diet.completeBatch', { id: 'bat-active01' })
    expect(onReload).toHaveBeenCalled()
  })

  it('renders done batch read-only with frozen snapshot deductions, hides Edit/Cancel/Delete, and duplicates on click', async () => {
    const done = makeDoneBatch()
    const duplicated = {
      ...done,
      batch: { ...done.batch, id: 'bat-copy01', title: 'Sunday Prep (Copy)', status: 'in_progress' as const, preparedAt: null }
    }
    const onSelectBatch = vi.fn()
    const { render, call, onReload } = renderView({
      batches: [done],
      recipes: [makeChickenRecipe()],
      inventory: [],
      selectedBatchId: done.batch.id,
      onSelectBatch,
      rpcCall: async (method) => {
        if (method === 'diet.duplicateBatch') return duplicated
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })
    await render()

    expect(host.textContent).toMatch(/Prepared on .* · Locked/)
    expect(host.textContent).toContain('Frozen Lemon Chicken')
    expect(host.textContent).toContain('Consumed Inventory')
    expect(host.textContent).toContain('Kirkland')
    expect(host.textContent).toContain('400 g')
    expect(host.textContent).toContain('600 g')

    // No edit/cancel/delete/mark-done buttons in detail header
    const detailHeader = host.querySelector('.diet-detail-header')!
    expect(findExactButton('Cancel Batch', detailHeader)).toBeUndefined()
    expect(findExactButton('Delete', detailHeader)).toBeUndefined()
    expect(findExactButton('Mark Done', detailHeader)).toBeUndefined()
    expect(detailHeader.querySelector('button[aria-label="Edit batch title"]')).toBeNull()

    // Duplicate as New Batch
    const dupBtn = findExactButton('Duplicate as New Batch', detailHeader)!
    await act(async () => {
      dupBtn.click()
    })
    await flushPromises()
    expect(call).toHaveBeenCalledWith('diet.duplicateBatch', { id: 'bat-done01' })
    expect(onReload).toHaveBeenCalled()
    expect(onSelectBatch).toHaveBeenCalledWith('bat-copy01')
  })

  it('serializes concurrent dish mutations, omits Ask Pi, and supports Cookbook sheet navigation from DietApp', async () => {
    const chicken = makeChickenRecipe()
    const oats = makeOatsRecipe()
    const inventory = [
      makeItem({ id: 'inv-chk', label: 'Chicken Breast', quantity: 1000, unit: 'g' })
    ]
    const active = wrapWithLiveRequirements(
      {
        id: 'bat-active01',
        title: 'Dual Dish Prep',
        status: 'in_progress',
        dishes: [
          { dishId: 'dsh-1', recipeId: chicken.id, portions: 2, ingredientChoices: {} },
          { dishId: 'dsh-2', recipeId: oats.id, portions: 1, ingredientChoices: {} }
        ],
        createdAt: '2026-12-28T09:00:00.000Z',
        updatedAt: '2026-12-28T10:00:00.000Z',
        preparedAt: null,
        cancelledAt: null
      },
      [chicken, oats],
      inventory
    )

    const updateResolvers: Array<() => void> = []
    const updateCalls: unknown[] = []
    const { ctx } = makeMockCtx({
      snapshot: {
        inventory,
        recipes: [chicken, oats],
        batches: [active],
        batchPortionUsage: {},
        regimeDates: []
      },
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') {
          return {
            inventory,
            recipes: [chicken, oats],
            batches: [active],
            batchPortionUsage: {},
            regimeDates: []
          }
        }
        if (method === 'diet.setActiveContext') return params
        if (method === 'diet.updateBatch') {
          updateCalls.push(params)
          await new Promise<void>((resolve) => {
            updateResolvers.push(resolve)
          })
          return active
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={ctx} />)
    })
    await flushPromises()

    // Open Batches sheet — must NOT open a stale New Batch dialog
    await act(async () => {
      findPillButton(host, 'Batches').click()
    })
    await flushPromises()
    expect(queryNestedDialog()).toBeNull()

    // Verify zero Ask Pi buttons inside Batches sheet
    const batchesPane = host.querySelector('[data-diet-pane="batches"]') as HTMLElement
    expect(findExactButton('Ask Pi', batchesPane)).toBeUndefined()

    // Click + on BOTH dishes rapidly — second call waits for first to complete (serialized queue)
    const incChicken = host.querySelector(
      'button[aria-label="Increase portions for Lemon Herb Chicken & Rice"]'
    ) as HTMLButtonElement
    const incOats = host.querySelector(
      'button[aria-label="Increase portions for Greek Yogurt Berry Oats"]'
    ) as HTMLButtonElement
    await act(async () => {
      incChicken.click()
      incOats.click()
    })
    await flushPromises()
    expect(updateCalls).toHaveLength(1)
    expect(updateCalls[0]).toEqual({
      id: 'bat-active01',
      updateDishes: [{ dishId: 'dsh-1', portions: 3 }]
    })

    await act(async () => {
      updateResolvers[0]()
    })
    await flushPromises()
    expect(updateCalls).toHaveLength(2)
    expect(updateCalls[1]).toEqual({
      id: 'bat-active01',
      updateDishes: [{ dishId: 'dsh-2', portions: 2 }]
    })
    await act(async () => {
      updateResolvers[1]()
    })
    await flushPromises()

    // Clicking recipe title in DietApp switches sheet to Cookbook selecting that recipe
    await act(async () => {
      findButtonByText('Greek Yogurt Berry Oats', batchesPane)!.click()
    })
    await flushPromises()
    expect(host.querySelector('[data-diet-tab]')?.getAttribute('data-diet-tab')).toBe('cookbook')
    expect(host.querySelector('.diet-recipe-heading')?.textContent).toBe('Greek Yogurt Berry Oats')
  })

  it('supports inline title edit, cancel, delete for cancelled batch, Add Recipe picker, and New Batch dialog', async () => {
    const chicken = makeChickenRecipe()
    const oats = makeOatsRecipe()
    const cancelled = makeCancelledBatch()
    const active = wrapWithLiveRequirements(
      {
        id: 'bat-active01',
        title: 'Editable Prep',
        status: 'in_progress',
        dishes: [{ dishId: 'dsh-1', recipeId: chicken.id, portions: 1, ingredientChoices: {} }],
        createdAt: '2026-12-28T09:00:00.000Z',
        updatedAt: '2026-12-28T10:00:00.000Z',
        preparedAt: null,
        cancelledAt: null
      },
      [chicken, oats],
      []
    )
    const { render, call } = renderView({
      batches: [active, cancelled],
      recipes: [chicken, oats],
      inventory: [],
      selectedBatchId: active.batch.id,
      rpcCall: async (method) => {
        if (method === 'diet.updateBatch') return active
        if (method === 'diet.deleteBatch') return { deleted: true, id: cancelled.batch.id }
        if (method === 'diet.cancelBatch') return cancelled
        if (method === 'diet.createBatch') return active
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })
    await render()

    // Inline title edit
    await act(async () => {
      ;(host.querySelector('button[aria-label="Edit batch title"]') as HTMLButtonElement).click()
    })
    const titleInput = host.querySelector('input[aria-label="Batch title"]') as HTMLInputElement
    await act(async () => {
      setNativeValue(titleInput, 'Renamed Prep')
    })
    await act(async () => {
      findExactButton('Save', host)!.click()
    })
    await flushPromises()
    expect(call).toHaveBeenCalledWith('diet.updateBatch', {
      id: 'bat-active01',
      title: 'Renamed Prep'
    })

    // Add Recipe picker
    await act(async () => {
      findButtonByText('Add Recipe', host)!.click()
    })
    const addDialog = document.body.querySelector('[role="dialog"]')!
    await act(async () => {
      setNativeValue(addDialog.querySelector('select[name="recipeId"]') as HTMLSelectElement, 'rcp-oats01')
      setNativeValue(addDialog.querySelector('input[name="portions"]') as HTMLInputElement, '2.5')
    })
    await act(async () => {
      findExactButton('Add to Batch', addDialog)!.click()
    })
    await flushPromises()
    expect(call).toHaveBeenCalledWith('diet.updateBatch', {
      id: 'bat-active01',
      addDishes: [{ recipeId: 'rcp-oats01', portions: 2.5 }]
    })

    // Cancelled batch offers Duplicate + Delete (not Cancel Batch)
    await render('bat-cancel01')
    const header = host.querySelector('.diet-detail-header')!
    expect(findExactButton('Cancel Batch', header)).toBeUndefined()
    expect(findExactButton('Duplicate as New Batch', header)).toBeDefined()
    await act(async () => {
      findExactButton('Delete', header)!.click()
    })
    await act(async () => {
      findExactButton('Delete', document.body.querySelector('[role="alertdialog"]')!)!.click()
    })
    await flushPromises()
    expect(call).toHaveBeenCalledWith('diet.deleteBatch', { id: 'bat-cancel01' })
  })

  it('falls back cleanly in BatchRestockDialog when compatible items disappear or change unit while open', async () => {
    const chicken = makeChickenRecipe()
    const riceA = makeItem({
      id: 'inv-rice-1',
      label: 'Jasmine Rice',
      brand: 'Royal',
      quantity: 50,
      unit: 'g'
    })
    const riceB = makeItem({
      id: 'inv-rice-2',
      label: 'Jasmine Rice',
      brand: 'Lundberg',
      quantity: 25,
      unit: 'g'
    })
    const initialInventory = [
      makeItem({ id: 'inv-chk', label: 'Chicken Breast', quantity: 500, unit: 'g' }),
      riceA,
      riceB,
      makeItem({ id: 'inv-garlic', label: 'Garlic', quantity: 10, unit: 'clove' })
    ]
    const active = wrapWithLiveRequirements(
      {
        id: 'bat-active01',
        title: 'Week 52 Meal Prep',
        status: 'in_progress',
        dishes: [{ dishId: 'dsh-1', recipeId: chicken.id, portions: 2, ingredientChoices: {} }],
        createdAt: '2026-12-28T09:00:00.000Z',
        updatedAt: '2026-12-28T10:00:00.000Z',
        preparedAt: null,
        cancelledAt: null
      },
      [chicken],
      initialInventory
    )

    const containerRef = createRef<HTMLDivElement | null>()
    const { ctx, call } = makeMockCtx({
      snapshot: {
        inventory: initialInventory,
        recipes: [chicken],
        batches: [active],
        batchPortionUsage: {},
        regimeDates: []
      },
      call: async (method) => {
        if (method === 'diet.restockInventoryItem') {
          return {
            item: makeItem({ id: 'inv-new', label: 'Jasmine Rice', brand: 'Nishiki', quantity: 250 }),
            created: true,
            addedQuantity: 250,
            addedUnit: 'g'
          }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })
    const rpcClient = createDietRpcClient(ctx.rpc)

    const renderWithInventory = async (inv: InventoryItem[]) => {
      await act(async () => {
        root.render(
          <div ref={containerRef}>
            <BatchesView
              batches={[active]}
              recipes={[chicken]}
              inventory={inv}
              loading={false}
              selectedBatchId={active.batch.id}
              onSelectBatch={vi.fn()}
              onOpenRecipe={vi.fn()}
              createSignal={{ tab: 'batches', seq: 0 }}
              rpcClient={rpcClient}
              onReload={vi.fn(async () => {})}
              containerRef={containerRef}
            />
          </div>
        )
      })
    }

    await renderWithInventory(initialInventory)

    await act(async () => {
      ;(host.querySelector('button[aria-label="Restock Jasmine Rice"]') as HTMLButtonElement).click()
    })

    let dialog = document.body.querySelector('[role="dialog"]')!
    expect((dialog.querySelector('select[name="existingItemId"]') as HTMLSelectElement).value).toBe('inv-rice-1')

    // User customizes quantity before background updates arrive
    await act(async () => {
      setNativeValue(dialog.querySelector('input[name="quantity"]') as HTMLInputElement, '250')
    })

    // First background update deletes inv-rice-1 -> falls back to inv-rice-2 without wiping quantity
    await renderWithInventory([initialInventory[0], riceB, initialInventory[3]])
    dialog = document.body.querySelector('[role="dialog"]')!
    expect((dialog.querySelector('select[name="existingItemId"]') as HTMLSelectElement).value).toBe('inv-rice-2')
    expect((dialog.querySelector('input[name="quantity"]') as HTMLInputElement).value).toBe('250')

    // Second background update switches riceB to an incompatible unit -> compatibleItems drops to 0
    await renderWithInventory([
      initialInventory[0],
      { ...riceB, unit: 'pcs' },
      initialInventory[3]
    ])
    dialog = document.body.querySelector('[role="dialog"]')!
    expect(dialog.querySelector('select[name="existingItemId"]')).toBeNull()
    expect(dialog.querySelector('[aria-label="Restock mode"]')).toBeNull()
    expect((dialog.querySelector('input[name="label"]') as HTMLInputElement).value).toBe('Jasmine Rice')
    expect((dialog.querySelector('input[name="quantity"]') as HTMLInputElement).value).toBe('250')
    expect(findExactButton('Add & Restock', dialog)).toBeDefined()

    await act(async () => {
      setNativeValue(dialog.querySelector('input[name="brand"]') as HTMLInputElement, 'Nishiki')
      setNativeValue(dialog.querySelector('input[name="protein"]') as HTMLInputElement, '7')
      setNativeValue(dialog.querySelector('input[name="carbs"]') as HTMLInputElement, '79')
      setNativeValue(dialog.querySelector('input[name="fat"]') as HTMLInputElement, '0.6')
    })
    await act(async () => {
      findExactButton('Add & Restock', dialog)!.click()
    })
    await flushPromises()

    expect(call).toHaveBeenCalledWith('diet.restockInventoryItem', {
      label: 'Jasmine Rice',
      brand: 'Nishiki',
      quantity: 250,
      unit: 'g',
      macros: { protein: 7, carbs: 79, fat: 0.6 },
      macroBasis: { amount: 100, unit: 'g' }
    })
  })

  it('serializes handleAddRecipe and completeBatch through the per-batch queue and rethrows AddRecipe errors', async () => {
    const chicken = makeChickenRecipe()
    const oats = makeOatsRecipe()
    const inventory = [
      makeItem({ id: 'inv-chk', label: 'Chicken Breast', quantity: 1000, unit: 'g' }),
      makeItem({ id: 'inv-rice', label: 'Jasmine Rice', quantity: 500, unit: 'g' }),
      makeItem({ id: 'inv-garlic', label: 'Garlic', quantity: 10, unit: 'clove' })
    ]
    const active = wrapWithLiveRequirements(
      {
        id: 'bat-active01',
        title: 'Ready Serialized Batch',
        status: 'in_progress',
        dishes: [{ dishId: 'dsh-1', recipeId: chicken.id, portions: 2, ingredientChoices: {} }],
        createdAt: '2026-12-28T09:00:00.000Z',
        updatedAt: '2026-12-28T10:00:00.000Z',
        preparedAt: null,
        cancelledAt: null
      },
      [chicken, oats],
      inventory
    )
    expect(active.requirements?.canComplete).toBe(true)

    const events: string[] = []
    let resolvePortion!: () => void
    let rejectAddDish!: (err: Error) => void
    let resolveComplete!: () => void

    const { render } = renderView({
      batches: [active],
      recipes: [chicken, oats],
      inventory,
      selectedBatchId: active.batch.id,
      rpcCall: (method, params) => {
        if (method === 'diet.updateBatch') {
          const rec = params as Record<string, unknown>
          if (Array.isArray(rec.addDishes)) {
            events.push('update:addDishes')
            return new Promise((_resolve, reject) => {
              rejectAddDish = reject
            })
          }
          events.push('update:portions')
          return new Promise((resolve) => {
            resolvePortion = () => resolve(active)
          })
        }
        if (method === 'diet.completeBatch') {
          events.push('completeBatch')
          return new Promise((resolve) => {
            resolveComplete = () => resolve(makeDoneBatch())
          })
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })
    await render()

    // 1. Start slow portion stepper update
    await act(async () => {
      ;(
        host.querySelector(
          'button[aria-label="Increase portions for Lemon Herb Chicken & Rice"]'
        ) as HTMLButtonElement
      ).click()
    })
    await flushPromises()
    expect(events).toEqual(['update:portions'])

    // 2. While portion update is in flight, submit Add Recipe -> must wait in queue
    await act(async () => {
      findButtonByText('Add Recipe', host)!.click()
    })
    const addDialog = document.body.querySelector('[role="dialog"]')!
    await act(async () => {
      setNativeValue(addDialog.querySelector('select[name="recipeId"]') as HTMLSelectElement, 'rcp-oats01')
      findExactButton('Add to Batch', addDialog)!.click()
    })
    await flushPromises()
    expect(events).toEqual(['update:portions'])

    // 3. While both are in flight, confirm Mark Done -> must wait behind Add Recipe
    await act(async () => {
      findExactButton('Mark Done', host)!.click()
    })
    await act(async () => {
      findExactButton('Mark Done', document.body.querySelector('[role="alertdialog"]')!)!.click()
    })
    await flushPromises()
    expect(events).toEqual(['update:portions'])

    // 4. Finish portion update -> Add Recipe runs next; Mark Done still queued
    await act(async () => {
      resolvePortion()
    })
    await flushPromises()
    expect(events).toEqual(['update:portions', 'update:addDishes'])

    // 5. Fail Add Recipe -> dialog stays open showing inline error AND Mark Done still runs next
    await act(async () => {
      rejectAddDish(new Error('Add dish failed'))
    })
    await flushPromises()
    expect(events).toEqual(['update:portions', 'update:addDishes', 'completeBatch'])
    const stillOpenDialog = document.body.querySelector('[role="dialog"]')!
    expect(stillOpenDialog.textContent).toContain('Add dish failed')

    // 6. Finish completeBatch cleanly
    await act(async () => {
      resolveComplete()
    })
    await flushPromises()
    expect(events).toEqual(['update:portions', 'update:addDishes', 'completeBatch'])
  })

  it('submits dish multiplier from AddRecipeDialog with live effective-portions preview', async () => {
    const chicken = makeChickenRecipe()
    const oats = makeOatsRecipe()
    const active = wrapWithLiveRequirements(
      {
        id: 'bat-active01',
        title: 'Multiplier Prep',
        status: 'in_progress',
        dishes: [{ dishId: 'dsh-1', recipeId: chicken.id, portions: 1, ingredientChoices: {} }],
        createdAt: '2026-12-28T09:00:00.000Z',
        updatedAt: '2026-12-28T10:00:00.000Z',
        preparedAt: null,
        cancelledAt: null
      },
      [chicken, oats],
      []
    )
    const { render, call } = renderView({
      batches: [active],
      recipes: [chicken, oats],
      inventory: [],
      selectedBatchId: active.batch.id,
      rpcCall: async (method) => {
        if (method === 'diet.updateBatch') return active
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })
    await render()

    await act(async () => {
      findButtonByText('Add Recipe', host)!.click()
    })
    const addDialog = document.body.querySelector('[role="dialog"]')!
    const multInput = addDialog.querySelector('input[name="dishMultiplier"]') as HTMLInputElement
    expect(multInput).not.toBeNull()
    expect(multInput.value).toBe('1')
    expect(multInput.step).toBe('0.1')

    await act(async () => {
      setNativeValue(addDialog.querySelector('select[name="recipeId"]') as HTMLSelectElement, 'rcp-oats01')
      setNativeValue(addDialog.querySelector('input[name="portions"]') as HTMLInputElement, '2')
      setNativeValue(multInput, '0')
    })

    await act(async () => {
      findExactButton('Add to Batch', addDialog)!.click()
    })
    expect(addDialog.textContent).toContain('at least 0.001')
    expect(call).not.toHaveBeenCalledWith('diet.updateBatch', expect.anything())

    await act(async () => {
      setNativeValue(multInput, '1.1')
    })

    expect(addDialog.textContent).toContain('Effective: 2 × 1.1 = 2.2 base portions')

    await act(async () => {
      findExactButton('Add to Batch', addDialog)!.click()
    })
    await flushPromises()

    expect(call).toHaveBeenCalledWith('diet.updateBatch', {
      id: 'bat-active01',
      addDishes: [{ recipeId: 'rcp-oats01', portions: 2, multiplier: 1.1 }]
    })
  })

  it('allows inline multiplier editing on in_progress dish cards serialized through batchQueueRef and renders ×1.1 badge', async () => {
    const chicken = makeChickenRecipe()
    const oats = makeOatsRecipe()
    const active = wrapWithLiveRequirements(
      {
        id: 'bat-active01',
        title: 'Scaled Prep',
        status: 'in_progress',
        dishes: [
          {
            dishId: 'dsh-1',
            recipeId: chicken.id,
            portions: 2,
            multiplier: 1.1,
            ingredientChoices: {}
          },
          {
            dishId: 'dsh-2',
            recipeId: oats.id,
            portions: 1,
            ingredientChoices: {}
          }
        ],
        createdAt: '2026-12-28T09:00:00.000Z',
        updatedAt: '2026-12-28T10:00:00.000Z',
        preparedAt: null,
        cancelledAt: null
      },
      [chicken, oats],
      []
    )

    const updateCalls: unknown[] = []
    const resolvers: Array<() => void> = []

    const { render } = renderView({
      batches: [active],
      recipes: [chicken, oats],
      inventory: [],
      selectedBatchId: active.batch.id,
      rpcCall: (method, params) => {
        if (method === 'diet.updateBatch') {
          updateCalls.push(params)
          return new Promise((resolve) => {
            resolvers.push(() => resolve(active))
          })
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })
    await render()

    const dishCards = host.querySelectorAll('.diet-dish-card')
    expect(dishCards).toHaveLength(2)
    expect(dishCards[0].textContent).toContain('×1.1')
    expect(dishCards[1].textContent).not.toContain('×1.1')

    const multInput = dishCards[0].querySelector(
      'input[aria-label="Multiplier for Lemon Herb Chicken & Rice"]'
    ) as HTMLInputElement
    expect(multInput).not.toBeNull()
    expect(multInput.value).toBe('1.1')

    // Start slow portion update on dish 2, then commit multiplier change on dish 1 while in flight
    await act(async () => {
      ;(
        host.querySelector(
          'button[aria-label="Increase portions for Greek Yogurt Berry Oats"]'
        ) as HTMLButtonElement
      ).click()
    })
    await flushPromises()
    expect(updateCalls).toHaveLength(1)

    await act(async () => {
      multInput.focus()
      setNativeValue(multInput, '1.25')
    })
    await act(async () => {
      multInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushPromises()
    // Queued behind dish 2 portion increment
    expect(updateCalls).toHaveLength(1)

    await act(async () => {
      resolvers[0]()
    })
    await flushPromises()
    expect(updateCalls).toHaveLength(2)
    expect(updateCalls[1]).toEqual({
      id: 'bat-active01',
      updateDishes: [{ dishId: 'dsh-1', multiplier: 1.25 }]
    })

    await act(async () => {
      resolvers[1]()
    })
    await flushPromises()
  })

  it('renders ×1.1 badges and remaining portion readouts on done and cancelled batch dish cards and wires batchPortionUsage from DietApp', async () => {
    const chicken = makeChickenRecipe()
    const oats = makeOatsRecipe()
    const doneWithTwoDishes: BatchWithRequirements = {
      batch: {
        id: 'bat-done02',
        title: 'Big Sunday Prep',
        status: 'done',
        dishes: [
          {
            dishId: 'dsh-1',
            recipeId: chicken.id,
            portions: 4,
            multiplier: 1.1,
            ingredientChoices: {}
          },
          {
            dishId: 'dsh-2',
            recipeId: oats.id,
            portions: 4,
            ingredientChoices: {}
          }
        ],
        createdAt: '2026-12-21T09:00:00.000Z',
        updatedAt: '2026-12-21T11:30:00.000Z',
        preparedAt: '2026-12-21T11:30:00.000Z',
        cancelledAt: null,
        completedSnapshot: {
          dishes: [
            {
              dishId: 'dsh-1',
              recipeId: chicken.id,
              recipeTitle: chicken.title,
              portions: 4,
              multiplier: 1.1,
              macrosPerPortion: { protein: 72.6, carbs: 85.8, fat: 8.8 },
              totalMacros: { protein: 290.4, carbs: 343.2, fat: 35.2 },
              resolvedIngredients: []
            },
            {
              dishId: 'dsh-2',
              recipeId: oats.id,
              recipeTitle: oats.title,
              portions: 4,
              multiplier: 1,
              macrosPerPortion: { protein: 22, carbs: 45, fat: 6 },
              totalMacros: { protein: 88, carbs: 180, fat: 24 },
              resolvedIngredients: []
            }
          ],
          totalPortions: 8,
          totalMacros: { protein: 378.4, carbs: 523.2, fat: 59.2 },
          deductions: []
        }
      },
      requirements: null
    }
    const cancelledWithMult: BatchWithRequirements = {
      batch: {
        id: 'bat-cancel02',
        title: 'Cancelled Scaled Prep',
        status: 'cancelled',
        dishes: [
          {
            dishId: 'dsh-c1',
            recipeId: oats.id,
            portions: 2,
            multiplier: 1.1,
            ingredientChoices: {}
          }
        ],
        createdAt: '2026-12-22T09:00:00.000Z',
        updatedAt: '2026-12-22T10:00:00.000Z',
        preparedAt: null,
        cancelledAt: '2026-12-22T10:00:00.000Z'
      },
      requirements: null
    }

    const batchPortionUsage: Record<string, BatchDishPortionUsage> = {
      [batchDishUsageKey('bat-done02', 'dsh-1')]: {
        batchId: 'bat-done02',
        dishId: 'dsh-1',
        batchTitle: 'Big Sunday Prep',
        batchStatus: 'done',
        recipeId: chicken.id,
        recipeTitle: chicken.title,
        multiplier: 1.1,
        macrosPerPortion: { protein: 72.6, carbs: 85.8, fat: 8.8 },
        kcalPerPortion: 713,
        totalPortions: 4,
        consumedPortions: 1,
        plannedPortions: 1,
        remainingForConsumption: 3,
        remainingUnallocated: 2
      },
      [batchDishUsageKey('bat-done02', 'dsh-2')]: {
        batchId: 'bat-done02',
        dishId: 'dsh-2',
        batchTitle: 'Big Sunday Prep',
        batchStatus: 'done',
        recipeId: oats.id,
        recipeTitle: oats.title,
        multiplier: 1,
        macrosPerPortion: { protein: 22, carbs: 45, fat: 6 },
        kcalPerPortion: 322,
        totalPortions: 4,
        consumedPortions: 2,
        plannedPortions: 0,
        remainingForConsumption: 2,
        remainingUnallocated: 2
      }
    }

    const { ctx } = makeMockCtx({
      snapshot: {
        inventory: [],
        recipes: [chicken, oats],
        batches: [doneWithTwoDishes, cancelledWithMult],
        batchPortionUsage,
        regimeDates: ['2026-12-29']
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={ctx} />)
    })
    await flushPromises()

    await act(async () => {
      findPillButton(host, 'Batches').click()
    })
    await flushPromises()

    const batchesPane = host.querySelector('[data-diet-pane="batches"]')!
    const doneCards = batchesPane.querySelectorAll('.diet-dish-card')
    expect(doneCards).toHaveLength(2)

    expect(doneCards[0].textContent).toContain('×1.1')
    expect(doneCards[0].textContent).toContain('3 / 4 left · 1 planned')
    expect(doneCards[1].textContent).not.toContain('×1')
    expect(doneCards[1].textContent).toContain('2 / 4 left')
    expect(doneCards[1].textContent).not.toContain('planned')

    await act(async () => {
      findButtonByText('Cancelled Scaled Prep', batchesPane)!.click()
    })
    await flushPromises()
    const cancelledCard = batchesPane.querySelector('.diet-dish-card')!
    expect(cancelledCard.textContent).toContain('×1.1')
  })

  it('allows selecting recipes with portions and multipliers inside NewBatchDialog', async () => {
    const chicken = makeChickenRecipe()
    const oats = makeOatsRecipe()
    let createdPayload: unknown = null

    const initialSnapshot: DietSnapshot = {
      inventory: [],
      recipes: [chicken, oats],
      batches: [],
      batchPortionUsage: {},
      regimeDates: []
    }
    const { ctx } = makeMockCtx({
      snapshot: initialSnapshot,
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') return initialSnapshot
        if (method === 'diet.setActiveContext') return params
        if (method === 'diet.createBatch') {
          createdPayload = params
          return wrapWithLiveRequirements(
            {
              id: 'bat-created',
              title: 'Weekly Prep',
              status: 'in_progress',
              dishes: [],
              createdAt: '2026-12-29T10:00:00.000Z',
              updatedAt: '2026-12-29T10:00:00.000Z',
              preparedAt: null,
              cancelledAt: null
            },
            [chicken, oats],
            []
          )
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={ctx} />)
    })
    await flushPromises()

    await act(async () => {
      findPillButton(host, 'Batches').click()
    })
    await flushPromises()

    // Empty state has zero Ask Pi buttons
    expect(findExactButton('Ask Pi', host)).toBeUndefined()

    await act(async () => {
      findButtonByText('New Batch', host.querySelector('.diet-sheet-header')!)!.click()
    })
    await flushPromises()

    const dialog = queryNestedDialog()!
    expect(dialog).not.toBeNull()

    // Nested Escape closes NewBatchDialog first while keeping Batches sheet open
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(queryNestedDialog()).toBeNull()
    expect(
      host.querySelector('.diet-sheet-backdrop')?.classList.contains('diet-sheet-backdrop--parked')
    ).toBe(false)

    // Re-open NewBatchDialog and submit dishes with portions & multiplier
    await act(async () => {
      findButtonByText('New Batch', host.querySelector('.diet-sheet-header')!)!.click()
    })
    await flushPromises()
    const createDialog = queryNestedDialog()!

    await act(async () => {
      setNativeValue(createDialog.querySelector('input[name="title"]') as HTMLInputElement, 'Weekly Prep')
      setNativeValue(createDialog.querySelector('input[name="batchDishPortions-0"]') as HTMLInputElement, '3')
      setNativeValue(createDialog.querySelector('input[name="batchDishMultiplier-0"]') as HTMLInputElement, '1.1')
    })

    // Add a second dish row -> picks the unused second recipe automatically
    await act(async () => {
      findButtonByText('Add Recipe', createDialog)!.click()
    })
    await act(async () => {
      setNativeValue(createDialog.querySelector('input[name="batchDishPortions-1"]') as HTMLInputElement, '2')
    })

    await act(async () => {
      ;(createDialog.querySelector('button[type="submit"]') as HTMLButtonElement).click()
    })
    await flushPromises()

    expect(createdPayload).toEqual({
      title: 'Weekly Prep',
      dishes: [
        { recipeId: chicken.id, portions: 3, multiplier: 1.1 },
        { recipeId: oats.id, portions: 2 }
      ]
    })
  })

  it('does not resurrect NewBatchDialog, AddRecipeDialog, or BatchRestockDialog when closing and reopening Batches sheet', async () => {
    const chicken = makeChickenRecipe()
    const oats = makeOatsRecipe()
    const active = wrapWithLiveRequirements(
      {
        id: 'bat-resurrect',
        title: 'Sunday Prep',
        status: 'in_progress',
        dishes: [{ dishId: 'dsh-1', recipeId: chicken.id, portions: 2, ingredientChoices: {} }],
        createdAt: '2026-12-28T09:00:00.000Z',
        updatedAt: '2026-12-28T10:00:00.000Z',
        preparedAt: null,
        cancelledAt: null
      },
      [chicken, oats],
      []
    )
    const { ctx } = makeMockCtx({
      snapshot: {
        inventory: [],
        recipes: [chicken, oats],
        batches: [active],
        batchPortionUsage: {},
        regimeDates: []
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={ctx} />)
    })
    await flushPromises()

    const closeSheetBtn = () =>
      host.querySelector('.diet-sheet-header button[aria-label="Close"]') as HTMLButtonElement

    // 1. Open NewBatchDialog -> close sheet -> reopen Batches -> must stay closed
    await act(async () => {
      findPillButton(host, 'Batches').click()
    })
    await flushPromises()
    await act(async () => {
      findButtonByText('New Batch', host.querySelector('.diet-sheet-header')!)!.click()
    })
    expect(queryNestedDialog()).not.toBeNull()
    await act(async () => {
      closeSheetBtn().click()
    })
    await flushPromises()
    expect(queryNestedDialog()).toBeNull()
    await act(async () => {
      findPillButton(host, 'Batches').click()
    })
    await flushPromises()
    expect(queryNestedDialog()).toBeNull()

    // 2. Open AddRecipeDialog -> switch to Inventory -> return to Batches -> must stay closed
    const batchesPane = host.querySelector('[data-diet-pane="batches"]')!
    await act(async () => {
      findButtonByText('Add Recipe', batchesPane)!.click()
    })
    expect(queryNestedDialog()).not.toBeNull()
    await act(async () => {
      findPillButton(host, 'Inventory').click()
    })
    await flushPromises()
    expect(queryNestedDialog()).toBeNull()
    await act(async () => {
      findPillButton(host, 'Batches').click()
    })
    await flushPromises()
    expect(queryNestedDialog()).toBeNull()

    // 3. Open BatchRestockDialog -> close sheet -> reopen Batches -> must stay closed
    await act(async () => {
      ;(batchesPane.querySelector('button[aria-label="Restock Chicken Breast"]') as HTMLButtonElement).click()
    })
    expect(queryNestedDialog()).not.toBeNull()
    await act(async () => {
      closeSheetBtn().click()
    })
    await flushPromises()
    expect(queryNestedDialog()).toBeNull()
    await act(async () => {
      findPillButton(host, 'Batches').click()
    })
    await flushPromises()
    expect(queryNestedDialog()).toBeNull()
  })
})
