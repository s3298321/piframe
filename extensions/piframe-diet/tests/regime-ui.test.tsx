// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EVENT_DIET_CHANGED,
  type Batch,
  type BatchWithRequirements,
  type DietActiveContext,
  type DietSnapshot,
  type InventoryItem,
  type Recipe,
  type RegimeDayView,
  type RegimeEntry,
  type RegimeEntryView,
  type WorkspaceExtensionContext
} from '../src/shared/types'
import { calculateBatchRequirements } from '../src/shared/batch-calc'
import {
  batchDishUsageKey,
  buildRegimeDayView,
  computeBatchPortionUsage,
  evaluateRegimeEntry,
  formatLocalDate,
  shiftCalendarDate
} from '../src/shared/regime-calc'
import { DietApp } from '../src/renderer/DietApp'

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

function makeItem(
  overrides: Partial<InventoryItem> & { id: string; label: string }
): InventoryItem {
  return {
    brand: '',
    quantity: 500,
    unit: 'g',
    macros: { protein: 20, carbs: 0, fat: 5 },
    macroBasis: { amount: 100, unit: 'g' },
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    ...overrides
  }
}

function makeRecipe(overrides: Partial<Recipe> & { id: string; title: string }): Recipe {
  return {
    tags: [],
    ingredients: [
      {
        id: 'ing-protein',
        primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' },
        alternative: { label: 'Turkey Breast', quantity: 200, unit: 'g' }
      }
    ],
    macrosPerPortion: { protein: 40, carbs: 20, fat: 10 },
    macrosAutoCalculated: false,
    instructions: 'Cook and serve.',
    images: [],
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    ...overrides
  }
}

function makeBatchWithReqs(
  batch: Batch,
  recipes: Recipe[],
  inventory: InventoryItem[]
): BatchWithRequirements {
  return {
    batch,
    requirements:
      batch.status === 'in_progress'
        ? calculateBatchRequirements(batch, recipes, inventory)
        : null
  }
}

function makeSnapshot(params: {
  inventory: InventoryItem[]
  recipes: Recipe[]
  batches: Batch[]
  regimeEntries?: RegimeEntry[]
  regimeDates?: string[]
}): DietSnapshot {
  const entries = params.regimeEntries ?? []
  const usage = computeBatchPortionUsage(params.batches, params.recipes, entries)
  const dates =
    params.regimeDates ??
    Array.from(new Set(entries.map((entry) => entry.date))).sort()
  return {
    inventory: params.inventory,
    recipes: params.recipes,
    batches: params.batches.map((b) => makeBatchWithReqs(b, params.recipes, params.inventory)),
    batchPortionUsage: usage,
    regimeDates: dates
  }
}

function makeEmptyDay(date: string): RegimeDayView {
  const empty = { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 }
  return {
    date,
    entries: [],
    consumedTotals: empty,
    plannedTotals: empty,
    fullDayTotals: empty,
    slotTotals: {
      breakfast: { consumed: empty, fullDay: empty },
      lunch: { consumed: empty, fullDay: empty },
      dinner: { consumed: empty, fullDay: empty },
      other: { consumed: empty, fullDay: empty }
    }
  }
}

function makeMockCtx(options: {
  snapshot?: DietSnapshot
  call?: (method: string, params?: unknown) => Promise<unknown>
}) {
  const eventHandlers = new Set<
    (event: { extensionId: string; event: string; payload?: unknown }) => void
  >()
  let navigateHandler:
    | ((command: {
        action: string
        payload?: unknown
      }) => Promise<{ ok: boolean; error?: string }>)
    | null = null
  const activeContexts: DietActiveContext[] = []
  let currentSnapshot =
    options.snapshot ?? makeSnapshot({ inventory: [], recipes: [], batches: [] })

  const call = vi.fn(async (method: string, params?: unknown) => {
    if (options.call) {
      return options.call(method, params)
    }
    if (method === 'diet.getSnapshot') return currentSnapshot
    if (method === 'diet.setActiveContext') {
      const val = params as DietActiveContext
      activeContexts.push(val)
      return val
    }
    if (method === 'diet.getRegimeDay') {
      const { date } = params as { date: string }
      return makeEmptyDay(date)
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
    await Promise.resolve()
  })
}

function click(el: Element): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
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

function setSelectValue(el: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  if (!setter) throw new Error('Missing select value setter')
  setter.call(el, value)
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function closeSheet(host: HTMLElement): void {
  const closeBtn = host.querySelector('.diet-sheet-header button[aria-label="Close"]') as HTMLButtonElement | null
  if (closeBtn) click(closeBtn)
}

function queryNestedDialog(): Element | null {
  return document.body.querySelector('[role="dialog"]:not(.diet-sheet-dialog)')
}

function findButtonByText(text: string, root: ParentNode = document): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll('button')).find(
    (btn) => btn.textContent?.trim() === text
  ) as HTMLButtonElement | undefined
}

function makeFixtureData(today: string) {
  const tomorrow = shiftCalendarDate(today, 1)
  const yesterday = shiftCalendarDate(today, -1)

  const inventory: InventoryItem[] = [
    makeItem({
      id: 'inv-chicken',
      label: 'Chicken Breast',
      brand: 'Kirkland',
      quantity: 300,
      unit: 'g',
      macros: { protein: 31, carbs: 0, fat: 3.6 },
      macroBasis: { amount: 100, unit: 'g' }
    }),
    makeItem({
      id: 'inv-turkey',
      label: 'Turkey Breast',
      brand: 'Perdue',
      quantity: 500,
      unit: 'g',
      macros: { protein: 29, carbs: 0, fat: 2 },
      macroBasis: { amount: 100, unit: 'g' }
    }),
    makeItem({
      id: 'inv-yogurt',
      label: 'Greek Yogurt',
      brand: 'Fage',
      quantity: 400,
      unit: 'g',
      macros: { protein: 10, carbs: 3.6, fat: 0 },
      macroBasis: { amount: 100, unit: 'g' }
    }),
    makeItem({
      id: 'inv-whey',
      label: 'Whey Isolate',
      brand: 'Optimum',
      quantity: 10,
      unit: 'can',
      macros: { protein: 25, carbs: 1, fat: 0.5 },
      macroBasis: { amount: 100, unit: 'g' }
    })
  ]

  const recipes: Recipe[] = [
    makeRecipe({
      id: 'rcp-bowl',
      title: 'Chicken Rice Bowl',
      ingredients: [
        {
          id: 'ing-meat',
          primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' },
          alternative: { label: 'Turkey Breast', quantity: 200, unit: 'g' }
        }
      ],
      macrosPerPortion: { protein: 40, carbs: 50, fat: 8 }
    })
  ]

  const batches: Batch[] = [
    {
      id: 'bat-done',
      title: 'Sunday Prep',
      status: 'done',
      dishes: [
        {
          dishId: 'dsh-done-1',
          recipeId: 'rcp-bowl',
          portions: 4,
          multiplier: 1.1,
          ingredientChoices: { 'ing-meat': 'primary' }
        }
      ],
      createdAt: '2026-12-20T09:00:00.000Z',
      updatedAt: '2026-12-20T12:00:00.000Z',
      preparedAt: '2026-12-20T12:00:00.000Z',
      cancelledAt: null,
      completedSnapshot: {
        dishes: [
          {
            dishId: 'dsh-done-1',
            recipeId: 'rcp-bowl',
            recipeTitle: 'Chicken Rice Bowl',
            portions: 4,
            multiplier: 1.1,
            macrosPerPortion: { protein: 44, carbs: 55, fat: 8.8 },
            totalMacros: { protein: 176, carbs: 220, fat: 35.2 },
            resolvedIngredients: []
          }
        ],
        totalPortions: 4,
        totalMacros: { protein: 176, carbs: 220, fat: 35.2 },
        deductions: []
      }
    },
    {
      id: 'bat-active',
      title: 'Midweek Prep',
      status: 'in_progress',
      dishes: [
        {
          dishId: 'dsh-act-1',
          recipeId: 'rcp-bowl',
          portions: 2,
          multiplier: 1,
          ingredientChoices: { 'ing-meat': 'primary' }
        }
      ],
      createdAt: '2026-12-21T09:00:00.000Z',
      updatedAt: '2026-12-21T09:00:00.000Z',
      preparedAt: null,
      cancelledAt: null
    }
  ]

  const regimeEntries: RegimeEntry[] = [
    {
      id: 'reg-consumed-1',
      date: today,
      mealSlot: 'breakfast',
      source: 'inventory',
      inventoryItemId: 'inv-yogurt',
      quantity: 200,
      unit: 'g',
      status: 'consumed',
      createdAt: '2026-12-29T07:00:00.000Z',
      updatedAt: '2026-12-29T07:05:00.000Z',
      consumedAt: '2026-12-29T07:05:00.000Z',
      consumedSnapshot: {
        title: 'Greek Yogurt',
        macros: { protein: 20, carbs: 7.2, fat: 0 },
        kcal: 109,
        deductions: [
          {
            inventoryItemId: 'inv-yogurt',
            label: 'Greek Yogurt',
            brand: 'Fage',
            deductedQuantity: 200,
            unit: 'g',
            remainingQuantity: 400,
            macros: { protein: 10, carbs: 3.6, fat: 0 },
            macroBasis: { amount: 100, unit: 'g' }
          }
        ]
      }
    },
    {
      id: 'reg-planned-ready',
      date: today,
      mealSlot: 'lunch',
      source: 'batch',
      batchId: 'bat-done',
      dishId: 'dsh-done-1',
      portions: 1,
      status: 'planned',
      notes: 'Pack for office',
      createdAt: '2026-12-29T07:10:00.000Z',
      updatedAt: '2026-12-29T07:10:00.000Z',
      consumedAt: null
    },
    {
      id: 'reg-planned-blocked',
      date: today,
      mealSlot: 'dinner',
      source: 'batch',
      batchId: 'bat-active',
      dishId: 'dsh-act-1',
      portions: 1,
      status: 'planned',
      createdAt: '2026-12-29T07:20:00.000Z',
      updatedAt: '2026-12-29T07:20:00.000Z',
      consumedAt: null
    },
    {
      id: 'reg-yesterday',
      date: yesterday,
      mealSlot: 'other',
      source: 'inventory',
      inventoryItemId: 'inv-yogurt',
      quantity: 100,
      unit: 'g',
      status: 'consumed',
      createdAt: '2026-12-28T15:00:00.000Z',
      updatedAt: '2026-12-28T15:00:00.000Z',
      consumedAt: '2026-12-28T15:00:00.000Z',
      consumedSnapshot: {
        title: 'Greek Yogurt',
        macros: { protein: 10, carbs: 3.6, fat: 0 },
        kcal: 54,
        deductions: []
      }
    }
  ]

  return { today, tomorrow, yesterday, inventory, recipes, batches, regimeEntries }
}

function makeDayView(
  date: string,
  allEntries: RegimeEntry[],
  recipes: Recipe[],
  inventory: InventoryItem[],
  batches: Batch[]
): RegimeDayView {
  const usage = computeBatchPortionUsage(batches, recipes, allEntries)
  const dayEntries = allEntries.filter((entry) => entry.date === date)
  return buildRegimeDayView(date, dayEntries, {
    batches,
    recipes,
    inventory,
    batchPortionUsage: usage
  })
}

describe('Regime tab styles', () => {
  it('keeps Bond/Panda token-only CSS with no hardcoded color literals or font-weight 550', () => {
    const cssPath = path.resolve(import.meta.dirname, '../src/renderer/styles.css')
    const css = fs.readFileSync(cssPath, 'utf8')
    expect(css).not.toMatch(/font-weight:\s*550\b/)
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(css).not.toMatch(/\brgba?\s*\(/)
    expect(css).not.toMatch(/\bhsla?\s*\(/)
  })
})

describe('DietApp RegimeView & RegimeEntryDialog', () => {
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

  it('lands on single-view Regime canvas with vertical scrollable date rail, month headers, entry dots, Today jump, Load earlier/more, auto-expand, and 4 meal slots', async () => {
    const today = formatLocalDate()
    const fixture = makeFixtureData(today)
    const snapshot = makeSnapshot(fixture)
    const scrollSpy = vi.fn()
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = scrollSpy

    try {
      const mock = makeMockCtx({
        call: async (method, params) => {
          if (method === 'diet.getSnapshot') return snapshot
          if (method === 'diet.setActiveContext') {
            mock.activeContexts.push(params as DietActiveContext)
            return params
          }
          if (method === 'diet.getRegimeDay') {
            const { date } = params as { date: string }
            return makeDayView(
              date,
              fixture.regimeEntries,
              fixture.recipes,
              fixture.inventory,
              fixture.batches
            )
          }
          throw new Error(`Unexpected RPC: ${method}`)
        }
      })

      await act(async () => {
        root.render(<DietApp ctx={mock.ctx} />)
      })
      await flush()

      // No 4-tab SegmentedControl; top-right PillBar exposes Inventory, Cookbook, Batches (with active dot)
      expect(host.querySelector('[role="radiogroup"][aria-label="Diet sections"]')).toBeNull()
      const pillBar = host.querySelector('.pf-pill-bar[aria-label="Diet sections"]')!
      expect(
        Array.from(pillBar.querySelectorAll('button')).map((b) => b.textContent?.trim())
      ).toEqual(['Inventory', 'Cookbook', 'Batches'])
      expect(pillBar.querySelector('.diet-header-badge-dot')).not.toBeNull()

      // Defaults straight to Regime on today's local date and scrolled today into view
      expect(mock.activeContexts.at(-1)).toEqual({
        tab: 'regime',
        recipeId: null,
        batchId: null,
        regimeDate: today
      })
      expect(scrollSpy).toHaveBeenCalled()

      // Daily progress bar replaces the old 2 summary cards and shows consumed vs full-day target (kcal + P/C/F)
      const summary = host.querySelector('.diet-regime-summary')
      expect(summary).not.toBeNull()
      expect(summary?.textContent).toContain('Consumed')
      expect(summary?.textContent).toContain('109')
      expect(summary?.textContent).toContain('/ 1016 kcal')
      expect(summary?.textContent).toContain('1 / 3 meals')
      const kcalBar = summary?.querySelector('[role="progressbar"][aria-label="Daily calories consumed"]')
      expect(kcalBar).not.toBeNull()
      expect(kcalBar?.getAttribute('aria-valuenow')).toBe('109')
      expect(kcalBar?.getAttribute('aria-valuemax')).toBe('1016')
      const macroBars = summary?.querySelectorAll('.diet-regime-macro-item')
      expect(macroBars).toHaveLength(3)
      expect(summary?.querySelector('[data-macro="protein"]')?.textContent).toContain('20 / 104g')
      expect(summary?.querySelector('[data-macro="carbs"]')?.textContent).toContain('7.2 / 112.2g')
      expect(summary?.querySelector('[data-macro="fat"]')?.textContent).toContain('0 / 16.8g')

      // All 4 meal slots rendered
      const regimePane = host.querySelector('[data-diet-pane="regime"]')!
      expect(regimePane.textContent).toContain('Breakfast')
      expect(regimePane.textContent).toContain('Lunch')
      expect(regimePane.textContent).toContain('Dinner')
      expect(regimePane.textContent).toContain('Other')

      // Vertical timeline renders hairline track, sticky month pills, 61 initial days (-30..+30), node dots, and no manual Load buttons
      const rail = regimePane.querySelector('.diet-date-rail') as HTMLElement
      expect(rail.querySelector('.diet-timeline-track')).not.toBeNull()
      expect(rail.querySelectorAll('.diet-rail-group').length).toBeGreaterThanOrEqual(2)
      expect(rail.querySelectorAll('.diet-rail-month').length).toBeGreaterThanOrEqual(2)
      expect(findButtonByText('Load earlier', rail)).toBeUndefined()
      expect(findButtonByText('Load more', rail)).toBeUndefined()
      const railRows = Array.from(rail.querySelectorAll('.diet-day-row')) as HTMLButtonElement[]
      expect(railRows).toHaveLength(61)
      const todayRow = rail.querySelector(`.diet-day-row[data-date="${today}"]`)!
      expect(todayRow.getAttribute('aria-pressed')).toBe('true')
      expect(todayRow.querySelector('.diet-day-node.diet-day-dot')).not.toBeNull()
      expect(
        rail.querySelector(`.diet-day-row[data-date="${fixture.yesterday}"] .diet-day-dot`)
      ).not.toBeNull()
      expect(
        rail.querySelector(`.diet-day-row[data-date="${fixture.tomorrow}"] .diet-day-node`)
      ).not.toBeNull()
      expect(
        rail.querySelector(`.diet-day-row[data-date="${fixture.tomorrow}"] .diet-day-dot`)
      ).toBeNull()

      // Clicking yesterday on vertical date rail selects yesterday and preserves it across sheet open/close
      await act(async () => {
        click(rail.querySelector(`.diet-day-row[data-date="${fixture.yesterday}"]`)!)
      })
      await flush()
      expect(mock.activeContexts.at(-1)?.regimeDate).toBe(fixture.yesterday)
      expect(mock.call).toHaveBeenCalledWith('diet.getRegimeDay', { date: fixture.yesterday })

      // Open Inventory sheet and close -> selected yesterday date is preserved
      await act(async () => {
        click(findButtonByText('Inventory', pillBar)!)
      })
      await flush()
      await act(async () => {
        closeSheet(host)
      })
      await flush()
      expect(mock.activeContexts.at(-1)?.regimeDate).toBe(fixture.yesterday)

      // Clicking Today returns to today and stays enabled even while today is already selected so users who scrolled away can re-center
      const todayBtn = findButtonByText('Today', host.querySelector('.diet-header')!)!
      scrollSpy.mockClear()
      await act(async () => {
        click(todayBtn)
      })
      await flush()
      expect(mock.activeContexts.at(-1)?.regimeDate).toBe(today)
      expect(scrollSpy).toHaveBeenCalled()

      // Even while already on today, Today button remains enabled and re-centers today on click
      expect(todayBtn.disabled).toBe(false)
      scrollSpy.mockClear()
      await act(async () => {
        click(todayBtn)
      })
      await flush()
      expect(scrollSpy).toHaveBeenCalled()

      // Seamless infinite scroll: scrolling near top prepends 30 days; near bottom appends 30 days
      Object.defineProperty(rail, 'scrollHeight', { value: 2000, configurable: true })
      Object.defineProperty(rail, 'clientHeight', { value: 500, configurable: true })
      rail.scrollTop = 40
      await act(async () => {
        rail.dispatchEvent(new Event('scroll'))
      })
      expect(rail.querySelectorAll('.diet-day-row')).toHaveLength(91)

      rail.scrollTop = 1450
      await act(async () => {
        rail.dispatchEvent(new Event('scroll'))
      })
      expect(rail.querySelectorAll('.diet-day-row')).toHaveLength(121)

      // Stylesheet enforces minimal borderless rows, spine hairline, sticky month pills, and fade mask
      const css = fs.readFileSync(
        path.resolve(import.meta.dirname, '../src/renderer/styles.css'),
        'utf8'
      )
      expect(css).toContain('.diet-timeline-track::before')
      expect(css).toMatch(/\.diet-day-row\s*\{[^}]*background:\s*transparent/)
      expect(css).toMatch(/\.diet-rail-month\s*\{[^}]*position:\s*sticky/)
      expect(css).toMatch(/\.diet-date-rail\s*\{[^}]*mask-image:/)

      // Far diet_navigate({ tab: 'regime', date }) (>1500 days in the future) re-centers the rail cleanly without silent truncation
      const farFutureDate = shiftCalendarDate(today, 2000)
      expect(rail.querySelector(`.diet-day-row[data-date="${farFutureDate}"]`)).toBeNull()
      scrollSpy.mockClear()
      await act(async () => {
        await mock.navigate('navigate', { tab: 'regime', date: farFutureDate })
      })
      await flush()
      const farRow = rail.querySelector(`.diet-day-row[data-date="${farFutureDate}"]`)
      expect(farRow).not.toBeNull()
      expect(farRow?.getAttribute('aria-pressed')).toBe('true')
      expect(rail.querySelectorAll('.diet-day-row').length).toBeLessThanOrEqual(90)
      expect(scrollSpy).toHaveBeenCalled()
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView
    }
  })

  it('opens inline slot composer across Batch, Cookbook (multiplier + alt toggle + live stock), and Inventory with instant search, presets, multi-item flow, and Save as Planned / Log Consumed gating', async () => {
    const today = formatLocalDate()
    const fixture = makeFixtureData(today)
    const snapshot = makeSnapshot(fixture)
    const addCalls: unknown[] = []

    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') return snapshot
        if (method === 'diet.setActiveContext') return params
        if (method === 'diet.getRegimeDay') {
          return makeDayView(
            (params as { date: string }).date,
            fixture.regimeEntries,
            fixture.recipes,
            fixture.inventory,
            fixture.batches
          )
        }
        if (method === 'diet.addRegimeEntry') {
          addCalls.push(params)
          const dummy: RegimeEntryView = evaluateRegimeEntry(
            fixture.regimeEntries[0],
            {
              batches: fixture.batches,
              recipes: fixture.recipes,
              inventory: fixture.inventory,
              batchPortionUsage: snapshot.batchPortionUsage
            }
          )
          return dummy
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()

    // Open inline composer right inside Breakfast (no modal dialog!)
    const addBreakfastBtn = host.querySelector('button[aria-label="Add to Breakfast"]')!
    await act(async () => {
      click(addBreakfastBtn)
    })

    expect(queryNestedDialog()).toBeNull()
    const composer = host.querySelector('[data-inline-composer="breakfast"]')!
    expect(composer).not.toBeNull()

    // 1. Unified list includes done batch dish (with left count & ×1.1), in_progress batch, cookbook recipe, and inventory items
    expect(composer.textContent).toContain('3 / 4 left')
    expect(composer.textContent).toContain('×1.1')
    expect(composer.textContent).toContain('In progress')

    // Click in_progress batch dish -> Log Consumed disabled with inline reason
    const inProgressKey = `batch:${batchDishUsageKey('bat-active', 'dsh-act-1')}`
    await act(async () => {
      click(composer.querySelector(`[data-candidate-key="${inProgressKey}"]`)!)
    })
    expect(findButtonByText('Log Consumed', composer)!.disabled).toBe(true)
    expect(composer.textContent).toContain('still in progress')

    // Go back to search and pick Ready (Done) batch dish -> Log Consumed enabled
    await act(async () => {
      click(composer.querySelector('button[aria-label="Back to search"]')!)
    })
    const doneKey = `batch:${batchDishUsageKey('bat-done', 'dsh-done-1')}`
    await act(async () => {
      click(composer.querySelector(`[data-candidate-key="${doneKey}"]`)!)
    })
    expect(findButtonByText('Log Consumed', composer)!.disabled).toBe(false)

    // Go back, filter to Cookbook, and pick Herb Bowl recipe
    await act(async () => {
      click(composer.querySelector('button[aria-label="Back to search"]')!)
    })
    await act(async () => {
      click(findButtonByText('Cookbook', composer)!)
    })
    await act(async () => {
      click(composer.querySelector('[data-candidate-key="cookbook:rcp-bowl"]')!)
    })

    // Click quick preset "2p" and set multiplier: 1.1 -> needs 440 g meat
    await act(async () => {
      click(findButtonByText('2p', composer)!)
      setInputValue(composer.querySelector('input[name="multiplier"]') as HTMLInputElement, '1.1')
    })

    // Toggle explicitly to Chicken Breast (primary, 300g < 440g) -> Log Consumed disabled with blocker
    await act(async () => {
      click(findButtonByText('Chicken Breast (200 g)', composer)!)
    })
    expect(findButtonByText('Log Consumed', composer)!.disabled).toBe(true)
    expect(composer.textContent).toContain('Chicken Breast')
    expect(composer.textContent).toContain('missing')

    // Toggle to Turkey Breast (alternative, 500g >= 440g) -> Log Consumed enabled + scaled macros (88g P)
    await act(async () => {
      click(findButtonByText('Turkey Breast (200 g)', composer)!)
    })
    expect(findButtonByText('Log Consumed', composer)!.disabled).toBe(false)
    expect(composer.textContent).toContain('88g P')

    // Submit with Save as Planned -> stays open in search mode for fast multi-item logging!
    await act(async () => {
      click(findButtonByText('Save as Planned', composer)!)
    })
    await flush()

    expect(addCalls[0]).toEqual({
      source: 'cookbook',
      date: today,
      mealSlot: 'breakfast',
      recipeId: 'rcp-bowl',
      portions: 2,
      multiplier: 1.1,
      ingredientChoices: { 'ing-meat': 'alternative' },
      consumeNow: false
    })
    expect(composer.textContent).toContain('Added “Chicken Rice Bowl”')

    // No generic "Add Entry" button — users add directly inside Breakfast, Lunch, Dinner, or Other
    expect(findButtonByText('Add Entry', host)).toBeUndefined()

    // Move inline composer to Lunch via slot "+ Add", search "yogurt", select via Enter, test Inventory presets & Log Consumed
    await act(async () => {
      click(host.querySelector('button[aria-label="Add to Lunch"]')!)
    })
    const lunchComposer = host.querySelector('[data-inline-composer="lunch"]')!
    expect(lunchComposer).not.toBeNull()
    const searchInput = lunchComposer.querySelector('input[type="search"]') as HTMLInputElement
    await act(async () => {
      setInputValue(searchInput, 'yogurt')
    })
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })

    const qtyInput = lunchComposer.querySelector('input[name="quantity"]') as HTMLInputElement
    const unitInput = lunchComposer.querySelector('input[name="unit"]') as HTMLInputElement
    expect(unitInput.value).toBe('g')

    // Request more than available (500 g > 400 g stock) -> Log Consumed disabled
    await act(async () => {
      setInputValue(qtyInput, '500')
    })
    expect(findButtonByText('Log Consumed', lunchComposer)!.disabled).toBe(true)
    expect(lunchComposer.textContent).toContain('Insufficient stock')

    // Click quick preset "150 g" and click Log Consumed
    await act(async () => {
      click(findButtonByText('150 g', lunchComposer)!)
    })
    expect(findButtonByText('Log Consumed', lunchComposer)!.disabled).toBe(false)
    await act(async () => {
      click(findButtonByText('Log Consumed', lunchComposer)!)
    })
    await flush()

    expect(addCalls[1]).toEqual({
      source: 'inventory',
      date: today,
      mealSlot: 'lunch',
      inventoryItemId: 'inv-yogurt',
      quantity: 150,
      unit: 'g',
      consumeNow: true
    })
  })

  it('handles planned entry actions (disabled/enabled Mark Consumed, Edit, Delete) and consumed entry Undo with ConfirmDialog', async () => {
    const today = formatLocalDate()
    const fixture = makeFixtureData(today)
    const snapshot = makeSnapshot(fixture)
    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') return snapshot
        if (method === 'diet.setActiveContext') return params
        if (method === 'diet.getRegimeDay') {
          return makeDayView(
            (params as { date: string }).date,
            fixture.regimeEntries,
            fixture.recipes,
            fixture.inventory,
            fixture.batches
          )
        }
        if (method === 'diet.consumeRegimeEntry') {
          const { date, id } = params as { date: string; id: string }
          return evaluateRegimeEntry(fixture.regimeEntries.find((e) => e.id === id)!, {
            batches: fixture.batches,
            recipes: fixture.recipes,
            inventory: fixture.inventory,
            batchPortionUsage: snapshot.batchPortionUsage
          })
        }
        if (method === 'diet.updateRegimeEntry') {
          return evaluateRegimeEntry(fixture.regimeEntries[1], {
            batches: fixture.batches,
            recipes: fixture.recipes,
            inventory: fixture.inventory,
            batchPortionUsage: snapshot.batchPortionUsage
          })
        }
        if (method === 'diet.deleteRegimeEntry') {
          const { date, id } = params as { date: string; id: string }
          return { deleted: true, date, id }
        }
        if (method === 'diet.unconsumeRegimeEntry') {
          return evaluateRegimeEntry(fixture.regimeEntries[0], {
            batches: fixture.batches,
            recipes: fixture.recipes,
            inventory: fixture.inventory,
            batchPortionUsage: snapshot.batchPortionUsage
          })
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()

    const blockedCard = host.querySelector('[data-entry-id="reg-planned-blocked"]')!
    expect(blockedCard.textContent).toContain('Batch is still in progress')
    expect(findButtonByText('Mark Consumed', blockedCard)!.disabled).toBe(true)

    const readyCard = host.querySelector('[data-entry-id="reg-planned-ready"]')!
    const markBtn = findButtonByText('Mark Consumed', readyCard)!
    expect(markBtn.disabled).toBe(false)
    await act(async () => {
      click(markBtn)
    })
    await flush()
    expect(mock.call).toHaveBeenCalledWith('diet.consumeRegimeEntry', {
      date: today,
      id: 'reg-planned-ready'
    })

    // Edit planned entry -> source locked, Save Changes button
    await act(async () => {
      click(readyCard.querySelector('button[aria-label^="Edit "]')!)
    })
    const editDialog = document.body.querySelector('[role="dialog"]')!
    expect(editDialog.textContent).toContain('Edit Regime Entry')
    const sourceRadios = Array.from(
      editDialog.querySelectorAll('[role="radiogroup"][aria-label="Entry source"] [role="radio"]')
    ) as HTMLButtonElement[]
    expect(sourceRadios[0].disabled).toBe(false)
    expect(sourceRadios[1].disabled).toBe(true)
    expect(sourceRadios[2].disabled).toBe(true)
    await act(async () => {
      setInputValue(editDialog.querySelector('textarea[name="notes"]') as HTMLTextAreaElement, 'Extra sauce')
    })
    await act(async () => {
      click(findButtonByText('Save Changes', editDialog)!)
    })
    await flush()
    expect(mock.call).toHaveBeenCalledWith('diet.updateRegimeEntry', {
      date: today,
      id: 'reg-planned-ready',
      mealSlot: 'lunch',
      batchId: 'bat-done',
      dishId: 'dsh-done-1',
      portions: 1,
      notes: 'Extra sauce'
    })

    // Delete planned entry with ConfirmDialog
    await act(async () => {
      click(readyCard.querySelector('button[aria-label^="Delete "]')!)
    })
    const delConfirm = document.body.querySelector('[role="alertdialog"]')!
    await act(async () => {
      click(delConfirm.querySelector('.dialog-confirm')!)
    })
    await flush()
    expect(mock.call).toHaveBeenCalledWith('diet.deleteRegimeEntry', {
      date: today,
      id: 'reg-planned-ready'
    })

    // Consumed entry shows Consumed badge + Undo with ConfirmDialog
    const consumedCard = host.querySelector('[data-entry-id="reg-consumed-1"]')!
    expect(consumedCard.textContent).toContain('Consumed')
    const undoBtn = findButtonByText('Undo', consumedCard)!
    await act(async () => {
      click(undoBtn)
    })
    const undoConfirm = document.body.querySelector('[role="alertdialog"]')!
    expect(undoConfirm.textContent).toContain('Inventory')
    await act(async () => {
      click(undoConfirm.querySelector('.dialog-confirm')!)
    })
    await flush()
    expect(mock.call).toHaveBeenCalledWith('diet.unconsumeRegimeEntry', {
      date: today,
      id: 'reg-consumed-1'
    })
  })

  it('supports live EVENT_DIET_CHANGED reload, generation-guarded out-of-order day fetch, programmatic navigation, overlay isolation, and preserved drafts without Ask Pi button', async () => {
    const today = formatLocalDate()
    const fixture = makeFixtureData(today)
    const snapshot = makeSnapshot(fixture)
    const staleDec30 = createDeferred<RegimeDayView>()
    const freshDec30 = createDeferred<RegimeDayView>()
    let dec30Calls = 0

    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') return snapshot
        if (method === 'diet.setActiveContext') {
          mock.activeContexts.push(params as DietActiveContext)
          return params
        }
        if (method === 'diet.getRegimeDay') {
          const { date } = params as { date: string }
          if (date === '2026-12-30') {
            dec30Calls += 1
            if (dec30Calls === 1) return staleDec30.promise
            return freshDec30.promise
          }
          return makeDayView(
            date,
            fixture.regimeEntries,
            fixture.recipes,
            fixture.inventory,
            fixture.batches
          )
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()

    // Programmatic navigate to Regime on 2026-12-30
    await act(async () => {
      const res = await mock.navigate('navigate', { tab: 'regime', date: '2026-12-30' })
      expect(res).toEqual({ ok: true })
    })
    expect(mock.activeContexts.at(-1)).toEqual({
      tab: 'regime',
      recipeId: null,
      batchId: null,
      regimeDate: '2026-12-30'
    })

    // Emit EVENT_DIET_CHANGED so a newer request for 2026-12-30 overlaps the first
    await act(async () => {
      mock.emitChanged()
    })
    expect(dec30Calls).toBe(2)

    const freshEntry: RegimeEntry = {
      id: 'reg-fresh',
      date: '2026-12-30',
      mealSlot: 'lunch',
      source: 'inventory',
      inventoryItemId: 'inv-yogurt',
      quantity: 100,
      unit: 'g',
      status: 'consumed',
      createdAt: '2026-12-30T12:00:00.000Z',
      updatedAt: '2026-12-30T12:00:00.000Z',
      consumedAt: '2026-12-30T12:00:00.000Z',
      consumedSnapshot: {
        title: 'Fresh Yogurt Entry',
        macros: { protein: 10, carbs: 3.6, fat: 0 },
        kcal: 54,
        deductions: []
      }
    }
    const staleEntry: RegimeEntry = {
      ...freshEntry,
      id: 'reg-stale',
      consumedSnapshot: {
        ...freshEntry.consumedSnapshot!,
        title: 'Stale Yogurt Entry'
      }
    }

    await act(async () => {
      freshDec30.resolve(
        makeDayView('2026-12-30', [freshEntry], fixture.recipes, fixture.inventory, fixture.batches)
      )
    })
    await flush()
    expect(host.textContent).toContain('Fresh Yogurt Entry')

    await act(async () => {
      staleDec30.resolve(
        makeDayView('2026-12-30', [staleEntry], fixture.recipes, fixture.inventory, fixture.batches)
      )
    })
    await flush()
    expect(host.textContent).toContain('Fresh Yogurt Entry')
    expect(host.textContent).not.toContain('Stale Yogurt Entry')

    // Glass shell has zero Ask Pi buttons and equal-width dialog SegmentedControl
    const regimePane = host.querySelector('[data-diet-pane="regime"]')!
    expect(findButtonByText('Ask Pi', host)).toBeUndefined()
    const css = fs.readFileSync(path.resolve(import.meta.dirname, '../src/renderer/styles.css'), 'utf8')
    expect(css).not.toMatch(/background:\s*var\(--card\)/)
    expect(css).toContain('var(--glass-card-bg)')
    expect(css).toMatch(/\.diet-dialog\s+\.pf-segmented\s+\.pf-segmented-option\s*\{[^}]*flex:\s*1\s+1\s+0/)

    // Open inline composer, pick item, expand + Note, type notes, emit EVENT_DIET_CHANGED -> draft preserved
    await act(async () => {
      click(host.querySelector('button[aria-label="Add to Lunch"]')!)
    })
    const composer = host.querySelector('[data-inline-composer="lunch"]')!
    expect(composer).not.toBeNull()
    await act(async () => {
      click(composer.querySelector('[data-candidate-key="inventory:inv-yogurt"]')!)
    })
    await act(async () => {
      click(findButtonByText('+ Note', composer)!)
    })
    const notesInput = composer.querySelector('input[name="notes"]') as HTMLInputElement
    await act(async () => {
      setInputValue(notesInput, 'Keep this note')
    })
    await act(async () => {
      mock.emitChanged()
    })
    await flush()
    expect((composer.querySelector('input[name="notes"]') as HTMLInputElement).value).toBe(
      'Keep this note'
    )

    // Open Inventory sheet -> inline composer dismissed, selectedDate preserved and composer stays closed on return
    await act(async () => {
      await mock.navigate('navigate', { tab: 'inventory' })
    })
    await flush()
    expect(host.querySelector('[data-inline-composer]')).toBeNull()

    await act(async () => {
      await mock.navigate('navigate', { tab: 'regime' })
    })
    await flush()
    expect(mock.activeContexts.at(-1)?.regimeDate).toBe('2026-12-30')
    expect(host.querySelector('[data-inline-composer]')).toBeNull()

    // Open header DatePicker popover, open Inventory sheet -> popover is dismissed and stays closed on return
    const dateTrigger = host.querySelector('.diet-header button[aria-label="Regime date"]')!
    await act(async () => {
      click(dateTrigger)
    })
    expect(document.body.querySelector('[role="dialog"][aria-label="Regime date"]')).not.toBeNull()

    await act(async () => {
      await mock.navigate('navigate', { tab: 'inventory' })
    })
    await flush()
    expect(document.body.querySelector('[role="dialog"][aria-label="Regime date"]')).toBeNull()

    await act(async () => {
      await mock.navigate('navigate', { tab: 'regime' })
    })
    await flush()
    expect(mock.activeContexts.at(-1)?.regimeDate).toBe('2026-12-30')
    expect(document.body.querySelector('[role="dialog"][aria-label="Regime date"]')).toBeNull()

    // Open Undo ConfirmDialog, open Batches sheet -> ConfirmDialog cleared
    const freshCard = host.querySelector('[data-entry-id="reg-fresh"]')!
    await act(async () => {
      click(findButtonByText('Undo', freshCard)!)
    })
    expect(document.body.querySelector('[role="alertdialog"]')).not.toBeNull()

    await act(async () => {
      await mock.navigate('navigate', { tab: 'batches' })
    })
    await flush()
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull()
    expect(findButtonByText('Ask Pi', host)).toBeUndefined()
  })

  it('guards Escape while saving and while [inert], rejects invalid navigation dates, renders macrosUnavailable, and links batch/recipe entries', async () => {
    const today = formatLocalDate()
    const tomorrow = shiftCalendarDate(today, 1)
    const fixture = makeFixtureData(today)
    const unavailableEntry: RegimeEntry = {
      id: 'reg-unavail',
      date: today,
      mealSlot: 'other',
      source: 'inventory',
      inventoryItemId: 'inv-whey',
      quantity: 2,
      unit: 'can',
      status: 'planned',
      createdAt: '2026-12-29T10:00:00.000Z',
      updatedAt: '2026-12-29T10:00:00.000Z',
      consumedAt: null
    }
    const cookbookEntry: RegimeEntry = {
      id: 'reg-cook',
      date: today,
      mealSlot: 'other',
      source: 'cookbook',
      recipeId: 'rcp-bowl',
      portions: 1,
      multiplier: 1.1,
      ingredientChoices: { 'ing-meat': 'alternative' },
      status: 'planned',
      createdAt: '2026-12-29T10:05:00.000Z',
      updatedAt: '2026-12-29T10:05:00.000Z',
      consumedAt: null
    }
    const entries = [...fixture.regimeEntries, unavailableEntry, cookbookEntry]
    const snapshot = makeSnapshot({ ...fixture, regimeEntries: entries })
    const saveDeferred = createDeferred<RegimeEntryView>()

    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') return snapshot
        if (method === 'diet.setActiveContext') {
          mock.activeContexts.push(params as DietActiveContext)
          return params
        }
        if (method === 'diet.getRegimeDay') {
          return makeDayView(
            (params as { date: string }).date,
            entries,
            fixture.recipes,
            fixture.inventory,
            fixture.batches
          )
        }
        if (method === 'diet.addRegimeEntry') {
          return saveDeferred.promise
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    const wrapper = document.createElement('div')
    wrapper.appendChild(host)
    document.body.appendChild(wrapper)

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()

    // Invalid calendar date rejected cleanly
    await act(async () => {
      const res = await mock.navigate('navigate', { tab: 'regime', date: '2026-02-31' })
      expect(res.ok).toBe(false)
    })

    // Already on Regime view on initial mount
    // macrosUnavailable rendered cleanly
    const unavailCard = host.querySelector('[data-entry-id="reg-unavail"]')!
    expect(unavailCard.textContent).toContain('Macros unavailable for unit')

    // Clicking cookbook entry title opens Cookbook sheet with that recipe
    const cookCard = host.querySelector('[data-entry-id="reg-cook"]')!
    await act(async () => {
      click(cookCard.querySelector('.diet-dish-link')!)
    })
    await flush()
    expect(mock.activeContexts.at(-1)).toEqual({
      tab: 'cookbook',
      recipeId: 'rcp-bowl',
      batchId: null,
      regimeDate: today
    })

    // Return via date-only navigation (infers tab: 'regime', closes sheet)
    await act(async () => {
      const res = await mock.navigate('navigate', { date: today })
      expect(res).toEqual({ ok: true })
    })
    await flush()
    expect(mock.activeContexts.at(-1)?.tab).toBe('regime')

    // Clicking batch entry title opens Batches sheet with that batch
    const batchCard = host.querySelector('[data-entry-id="reg-planned-ready"]')!
    await act(async () => {
      click(batchCard.querySelector('.diet-dish-link')!)
    })
    await flush()
    expect(mock.activeContexts.at(-1)).toEqual({
      tab: 'batches',
      recipeId: null,
      batchId: 'bat-done',
      regimeDate: today
    })

    // Close sheet back to Regime, open inline composer, pick item, guard Escape while [inert] and while saving
    await act(async () => {
      closeSheet(host)
    })
    await flush()
    await act(async () => {
      click(host.querySelector('button[aria-label="Add to Lunch"]')!)
    })
    const composer = host.querySelector('[data-inline-composer="lunch"]')!
    expect(composer).not.toBeNull()
    await act(async () => {
      click(composer.querySelector('[data-candidate-key="cookbook:rcp-bowl"]')!)
    })

    wrapper.setAttribute('inert', '')
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(host.querySelector('[data-inline-composer="lunch"]')).not.toBeNull()

    wrapper.removeAttribute('inert')
    await act(async () => {
      click(findButtonByText('Save as Planned', composer)!)
    })
    expect(composer.textContent).toContain('Saving…')

    // Escape blocked while save is in flight
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(host.querySelector('[data-inline-composer="lunch"]')).not.toBeNull()

    await act(async () => {
      saveDeferred.resolve(
        evaluateRegimeEntry(
          { ...cookbookEntry, date: tomorrow },
          {
            batches: fixture.batches,
            recipes: fixture.recipes,
            inventory: fixture.inventory,
            batchPortionUsage: snapshot.batchPortionUsage
          }
        )
      )
    })
    await flush()
    // Composer stays open in search step after save until user presses Escape
    expect(host.querySelector('[data-inline-composer="lunch"]')).not.toBeNull()
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(host.querySelector('[data-inline-composer="lunch"]')).toBeNull()

    wrapper.remove()
  })

  it('gates batch unallocated portions in live preview, adds back self in Edit mode, and keeps Save Changes enabled when reducing an over-allocated entry', async () => {
    const today = formatLocalDate()
    const fixture = makeFixtureData(today)
    const twoPortionBatch: Batch = {
      id: 'bat-two',
      title: 'Two Portion Prep',
      status: 'done',
      dishes: [
        {
          dishId: 'dsh-two-1',
          recipeId: 'rcp-bowl',
          portions: 2,
          multiplier: 1,
          ingredientChoices: { 'ing-meat': 'primary' }
        }
      ],
      createdAt: '2026-12-20T09:00:00.000Z',
      updatedAt: '2026-12-20T12:00:00.000Z',
      preparedAt: '2026-12-20T12:00:00.000Z',
      cancelledAt: null,
      completedSnapshot: {
        dishes: [
          {
            dishId: 'dsh-two-1',
            recipeId: 'rcp-bowl',
            recipeTitle: 'Chicken Rice Bowl',
            portions: 2,
            multiplier: 1,
            macrosPerPortion: { protein: 40, carbs: 50, fat: 8 },
            totalMacros: { protein: 80, carbs: 100, fat: 16 },
            resolvedIngredients: []
          }
        ],
        totalPortions: 2,
        totalMacros: { protein: 80, carbs: 100, fat: 16 },
        deductions: []
      }
    }
    const overBatch: Batch = {
      id: 'bat-over',
      title: 'Shrunk Prep',
      status: 'done',
      dishes: [
        {
          dishId: 'dsh-over-1',
          recipeId: 'rcp-bowl',
          portions: 1.5,
          multiplier: 1,
          ingredientChoices: { 'ing-meat': 'primary' }
        }
      ],
      createdAt: '2026-12-20T09:00:00.000Z',
      updatedAt: '2026-12-20T12:00:00.000Z',
      preparedAt: '2026-12-20T12:00:00.000Z',
      cancelledAt: null,
      completedSnapshot: {
        dishes: [
          {
            dishId: 'dsh-over-1',
            recipeId: 'rcp-bowl',
            recipeTitle: 'Chicken Rice Bowl',
            portions: 1.5,
            multiplier: 1,
            macrosPerPortion: { protein: 40, carbs: 50, fat: 8 },
            totalMacros: { protein: 60, carbs: 75, fat: 12 },
            resolvedIngredients: []
          }
        ],
        totalPortions: 1.5,
        totalMacros: { protein: 60, carbs: 75, fat: 12 },
        deductions: []
      }
    }
    const plannedOne: RegimeEntry = {
      id: 'reg-two-planned',
      date: today,
      mealSlot: 'lunch',
      source: 'batch',
      batchId: 'bat-two',
      dishId: 'dsh-two-1',
      portions: 1,
      status: 'planned',
      createdAt: '2026-12-29T08:00:00.000Z',
      updatedAt: '2026-12-29T08:00:00.000Z',
      consumedAt: null
    }
    const plannedOver: RegimeEntry = {
      id: 'reg-over-planned',
      date: today,
      mealSlot: 'dinner',
      source: 'batch',
      batchId: 'bat-over',
      dishId: 'dsh-over-1',
      portions: 2,
      status: 'planned',
      createdAt: '2026-12-29T08:10:00.000Z',
      updatedAt: '2026-12-29T08:10:00.000Z',
      consumedAt: null
    }
    const batches = [twoPortionBatch, overBatch]
    const entries = [plannedOne, plannedOver]
    const snapshot = makeSnapshot({
      inventory: fixture.inventory,
      recipes: fixture.recipes,
      batches,
      regimeEntries: entries
    })

    const mock = makeMockCtx({
      call: async (method, params) => {
        if (method === 'diet.getSnapshot') return snapshot
        if (method === 'diet.setActiveContext') return params
        if (method === 'diet.getRegimeDay') {
          return makeDayView(
            (params as { date: string }).date,
            entries,
            fixture.recipes,
            fixture.inventory,
            batches
          )
        }
        if (method === 'diet.updateRegimeEntry') {
          return evaluateRegimeEntry(plannedOver, {
            batches,
            recipes: fixture.recipes,
            inventory: fixture.inventory,
            batchPortionUsage: snapshot.batchPortionUsage
          })
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    })

    await act(async () => {
      root.render(<DietApp ctx={mock.ctx} />)
    })
    await flush()

    // Inline create mode: total=2, consumed=0, planned=1 -> remainingUnallocated=1
    await act(async () => {
      click(host.querySelector('button[aria-label="Add to Lunch"]')!)
    })
    const createComposer = host.querySelector('[data-inline-composer="lunch"]')!
    expect(createComposer.textContent).toContain('1 / 2 left')
    const twoKey = `batch:${batchDishUsageKey('bat-two', 'dsh-two-1')}`
    await act(async () => {
      click(createComposer.querySelector(`[data-candidate-key="${twoKey}"]`)!)
    })

    const createPortions = createComposer.querySelector('input[name="portions"]') as HTMLInputElement
    await act(async () => {
      setInputValue(createPortions, '2')
    })
    expect(createComposer.textContent).toContain('Only 1 unallocated portion(s) remain for this batch dish.')
    expect(findButtonByText('Log Consumed', createComposer)!.disabled).toBe(true)

    await act(async () => {
      setInputValue(createPortions, '1')
    })
    expect(createComposer.textContent).not.toContain('unallocated portion(s)')
    expect(findButtonByText('Log Consumed', createComposer)!.disabled).toBe(false)

    await act(async () => {
      click(createComposer.querySelector('button[aria-label="Close quick add"]')!)
    })

    // Edit mode on plannedOne (1 portion): dropdown adds back self -> 2 / 2 available
    const plannedCard = host.querySelector('[data-entry-id="reg-two-planned"]')!
    await act(async () => {
      click(plannedCard.querySelector('button[aria-label^="Edit "]')!)
    })
    const editDialog = document.body.querySelector('[role="dialog"]')!
    const editSelect = editDialog.querySelector('select[name="batchDishKey"]') as HTMLSelectElement
    expect(editSelect.textContent).toContain('Two Portion Prep (2 / 2 available)')

    const editPortions = editDialog.querySelector('input[name="portions"]') as HTMLInputElement
    await act(async () => {
      setInputValue(editPortions, '2')
    })
    expect(editDialog.textContent).toContain('Ready to log as consumed.')
    expect(editDialog.textContent).not.toContain('unallocated portion(s)')

    await act(async () => {
      setInputValue(editPortions, '2.5')
    })
    expect(editDialog.textContent).toContain('Only 2 unallocated portion(s) remain for this batch dish.')

    await act(async () => {
      click(findButtonByText('Cancel', editDialog)!)
    })

    // Edit mode on already over-allocated dish (total=1.5, planned=2): reducing 2 -> 1.8 remains savable
    const overCard = host.querySelector('[data-entry-id="reg-over-planned"]')!
    await act(async () => {
      click(overCard.querySelector('button[aria-label^="Edit "]')!)
    })
    const overDialog = document.body.querySelector('[role="dialog"]')!
    const overPortions = overDialog.querySelector('input[name="portions"]') as HTMLInputElement
    await act(async () => {
      setInputValue(overPortions, '1.8')
    })
    expect(overDialog.textContent).not.toContain('unallocated portion(s)')
    const saveChangesBtn = findButtonByText('Save Changes', overDialog)!
    expect(saveChangesBtn.disabled).toBe(false)
    await act(async () => {
      click(saveChangesBtn)
    })
    await flush()
    expect(mock.call).toHaveBeenCalledWith('diet.updateRegimeEntry', {
      date: today,
      id: 'reg-over-planned',
      mealSlot: 'dinner',
      batchId: 'bat-over',
      dishId: 'dsh-over-1',
      portions: 1.8
    })
  })
})
