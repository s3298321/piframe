import { describe, expect, it } from 'vitest'
import {
  REGIME_MEAL_SLOTS,
  batchDishUsageKey,
  buildRegimeDayView,
  computeBatchPortionUsage,
  evaluateRegimeEntry,
  formatLocalDate,
  isValidCalendarDate,
  shiftCalendarDate
} from '../src/shared/regime-calc'
import type {
  Batch,
  InventoryItem,
  Recipe,
  RegimeBatchEntry,
  RegimeCookbookEntry,
  RegimeEntry,
  RegimeInventoryEntry
} from '../src/shared/types'

function makeItem(overrides: Partial<InventoryItem> & { id: string; label: string }): InventoryItem {
  return {
    brand: '',
    quantity: 0,
    unit: 'g',
    macros: { protein: 0, carbs: 0, fat: 0 },
    macroBasis: { amount: 100, unit: 'g' },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function makeRecipe(overrides: Partial<Recipe> & { id: string; title: string }): Recipe {
  return {
    tags: [],
    ingredients: [],
    macrosPerPortion: { protein: 0, carbs: 0, fat: 0 },
    macrosAutoCalculated: false,
    instructions: '',
    images: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function makeBatch(overrides: Partial<Batch> & { id: string; title: string }): Batch {
  return {
    status: 'in_progress',
    dishes: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    preparedAt: null,
    cancelledAt: null,
    ...overrides
  }
}

describe('calendar date helpers', () => {
  it('exposes canonical meal slot order', () => {
    expect(REGIME_MEAL_SLOTS).toEqual(['breakfast', 'lunch', 'dinner', 'other'])
  })

  it('validates real calendar dates strictly and rejects traversal/invalid strings', () => {
    expect(isValidCalendarDate('2026-12-29')).toBe(true)
    expect(isValidCalendarDate('2024-02-29')).toBe(true)
    expect(isValidCalendarDate('2026-02-29')).toBe(false)
    expect(isValidCalendarDate('2026-02-31')).toBe(false)
    expect(isValidCalendarDate('2026-13-01')).toBe(false)
    expect(isValidCalendarDate('2026-00-10')).toBe(false)
    expect(isValidCalendarDate('2026-1-5')).toBe(false)
    expect(isValidCalendarDate('../inventory')).toBe(false)
    expect(isValidCalendarDate('')).toBe(false)
  })

  it('formats local clock date without UTC drift', () => {
    expect(formatLocalDate(new Date(2026, 0, 5, 23, 55, 0))).toBe('2026-01-05')
    expect(formatLocalDate(new Date(2026, 11, 31, 0, 1, 0))).toBe('2026-12-31')
  })

  it('shifts calendar dates across month, year, and leap-year boundaries', () => {
    expect(shiftCalendarDate('2026-12-31', 1)).toBe('2027-01-01')
    expect(shiftCalendarDate('2027-01-01', -1)).toBe('2026-12-31')
    expect(shiftCalendarDate('2024-02-28', 1)).toBe('2024-02-29')
    expect(shiftCalendarDate('2026-02-28', 1)).toBe('2026-03-01')
    expect(shiftCalendarDate('2026-03-08', 1)).toBe('2026-03-09')
    expect(() => shiftCalendarDate('2026-02-31', 1)).toThrow()
  })
})

describe('computeBatchPortionUsage', () => {
  it('tracks consumed, planned, remainingForConsumption, and remainingUnallocated across done (with legacy & scaled snapshots) and in_progress batches', () => {
    const recipe = makeRecipe({
      id: 'rcp-live',
      title: 'Live Curry',
      macrosPerPortion: { protein: 30, carbs: 40, fat: 10 }
    })
    const editedSnapshotRecipe = makeRecipe({
      id: 'rcp-done',
      title: 'Renamed After Cooking',
      macrosPerPortion: { protein: 99, carbs: 99, fat: 99 }
    })
    const doneBatch = makeBatch({
      id: 'bat-done',
      title: 'Sunday Prep',
      status: 'done',
      preparedAt: '2026-12-27T12:00:00.000Z',
      completedSnapshot: {
        totalPortions: 6,
        totalMacros: { protein: 244, carbs: 290, fat: 62 },
        deductions: [],
        dishes: [
          {
            dishId: 'dsh-scaled',
            recipeId: 'rcp-done',
            recipeTitle: 'Original Chicken Bowl',
            portions: 4,
            multiplier: 1.1,
            macrosPerPortion: { protein: 44, carbs: 55, fat: 11 },
            totalMacros: { protein: 176, carbs: 220, fat: 44 },
            resolvedIngredients: []
          },
          {
            // Legacy snapshot without multiplier field -> defaults to 1
            dishId: 'dsh-legacy',
            recipeId: 'rcp-legacy',
            recipeTitle: 'Legacy Soup',
            portions: 2,
            macrosPerPortion: { protein: 20, carbs: 30, fat: 8 },
            totalMacros: { protein: 40, carbs: 60, fat: 16 },
            resolvedIngredients: []
          }
        ]
      }
    })
    const inProgressBatch = makeBatch({
      id: 'bat-ip',
      title: 'Midweek Prep',
      status: 'in_progress',
      dishes: [
        {
          dishId: 'dsh-ip',
          recipeId: 'rcp-live',
          portions: 3,
          multiplier: 1.1,
          ingredientChoices: {}
        }
      ]
    })
    const cancelledBatch = makeBatch({
      id: 'bat-can',
      title: 'Cancelled Prep',
      status: 'cancelled',
      cancelledAt: '2026-12-28T09:00:00.000Z',
      dishes: [{ dishId: 'dsh-can', recipeId: 'rcp-live', portions: 2, ingredientChoices: {} }]
    })

    const regimeEntries: RegimeEntry[] = [
      {
        id: 'reg-1',
        date: '2026-12-28',
        mealSlot: 'lunch',
        source: 'batch',
        batchId: 'bat-done',
        dishId: 'dsh-scaled',
        portions: 1,
        status: 'consumed',
        createdAt: '2026-12-28T10:00:00.000Z',
        updatedAt: '2026-12-28T12:00:00.000Z',
        consumedAt: '2026-12-28T12:00:00.000Z',
        consumedSnapshot: {
          title: 'Original Chicken Bowl',
          macros: { protein: 44, carbs: 55, fat: 11 },
          kcal: 495,
          batchTitle: 'Sunday Prep',
          multiplier: 1.1,
          deductions: []
        }
      },
      {
        id: 'reg-2',
        date: '2026-12-29',
        mealSlot: 'dinner',
        source: 'batch',
        batchId: 'bat-done',
        dishId: 'dsh-scaled',
        portions: 2,
        status: 'planned',
        createdAt: '2026-12-28T10:00:00.000Z',
        updatedAt: '2026-12-28T10:00:00.000Z',
        consumedAt: null
      },
      {
        id: 'reg-3',
        date: '2026-12-30',
        mealSlot: 'lunch',
        source: 'batch',
        batchId: 'bat-ip',
        dishId: 'dsh-ip',
        portions: 1,
        status: 'planned',
        createdAt: '2026-12-28T10:00:00.000Z',
        updatedAt: '2026-12-28T10:00:00.000Z',
        consumedAt: null
      }
    ]

    const usage = computeBatchPortionUsage(
      [doneBatch, inProgressBatch, cancelledBatch],
      [recipe, editedSnapshotRecipe],
      regimeEntries
    )

    expect(Object.keys(usage).sort()).toEqual([
      batchDishUsageKey('bat-done', 'dsh-legacy'),
      batchDishUsageKey('bat-done', 'dsh-scaled'),
      batchDishUsageKey('bat-ip', 'dsh-ip')
    ])

    // Done batch uses completedSnapshot strictly (not renamed/re-macroed recipe)
    expect(usage[batchDishUsageKey('bat-done', 'dsh-scaled')]).toEqual({
      batchId: 'bat-done',
      dishId: 'dsh-scaled',
      batchTitle: 'Sunday Prep',
      batchStatus: 'done',
      recipeId: 'rcp-done',
      recipeTitle: 'Original Chicken Bowl',
      multiplier: 1.1,
      macrosPerPortion: { protein: 44, carbs: 55, fat: 11 },
      kcalPerPortion: 495,
      totalPortions: 4,
      consumedPortions: 1,
      plannedPortions: 2,
      remainingForConsumption: 3,
      remainingUnallocated: 1
    })

    expect(usage[batchDishUsageKey('bat-done', 'dsh-legacy')]).toMatchObject({
      multiplier: 1,
      recipeTitle: 'Legacy Soup',
      totalPortions: 2,
      consumedPortions: 0,
      plannedPortions: 0,
      remainingForConsumption: 2,
      remainingUnallocated: 2
    })

    expect(usage[batchDishUsageKey('bat-ip', 'dsh-ip')]).toEqual({
      batchId: 'bat-ip',
      dishId: 'dsh-ip',
      batchTitle: 'Midweek Prep',
      batchStatus: 'in_progress',
      recipeId: 'rcp-live',
      recipeTitle: 'Live Curry',
      multiplier: 1.1,
      macrosPerPortion: { protein: 33, carbs: 44, fat: 11 },
      kcalPerPortion: 407,
      totalPortions: 3,
      consumedPortions: 0,
      plannedPortions: 1,
      remainingForConsumption: 3,
      remainingUnallocated: 2
    })
  })
})

describe('evaluateRegimeEntry', () => {
  const chickenRecipe = makeRecipe({
    id: 'rcp-chk',
    title: 'Chicken Rice',
    macrosPerPortion: { protein: 40, carbs: 50, fat: 10 },
    ingredients: [
      { id: 'ing-1', primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' } }
    ]
  })
  const doneBatch = makeBatch({
    id: 'bat-done',
    title: 'Done Prep',
    status: 'done',
    preparedAt: '2026-12-27T10:00:00.000Z',
    completedSnapshot: {
      totalPortions: 2,
      totalMacros: { protein: 88, carbs: 110, fat: 22 },
      deductions: [],
      dishes: [
        {
          dishId: 'dsh-1',
          recipeId: 'rcp-chk',
          recipeTitle: 'Chicken Rice',
          portions: 2,
          multiplier: 1.1,
          macrosPerPortion: { protein: 44, carbs: 55, fat: 11 },
          totalMacros: { protein: 88, carbs: 110, fat: 22 },
          resolvedIngredients: []
        }
      ]
    }
  })
  const ipBatch = makeBatch({
    id: 'bat-ip',
    title: 'Cooking Soon',
    status: 'in_progress',
    dishes: [
      { dishId: 'dsh-ip', recipeId: 'rcp-chk', portions: 2, multiplier: 1.1, ingredientChoices: {} }
    ]
  })
  const cancelledBatch = makeBatch({
    id: 'bat-can',
    title: 'Called Off',
    status: 'cancelled',
    cancelledAt: '2026-12-28T10:00:00.000Z',
    dishes: [
      { dishId: 'dsh-can', recipeId: 'rcp-chk', portions: 2, ingredientChoices: {} }
    ]
  })

  it('renders consumed entries strictly from consumedSnapshot', () => {
    const consumed: RegimeCookbookEntry = {
      id: 'reg-c',
      date: '2026-12-29',
      mealSlot: 'lunch',
      source: 'cookbook',
      recipeId: 'rcp-deleted',
      portions: 1,
      multiplier: 1.1,
      ingredientChoices: {},
      status: 'consumed',
      createdAt: '2026-12-29T08:00:00.000Z',
      updatedAt: '2026-12-29T12:00:00.000Z',
      consumedAt: '2026-12-29T12:00:00.000Z',
      consumedSnapshot: {
        title: 'Frozen Meal Title',
        macros: { protein: 44, carbs: 55, fat: 11 },
        kcal: 495,
        multiplier: 1.1,
        deductions: []
      }
    }

    const view = evaluateRegimeEntry(consumed, {
      batches: [],
      recipes: [],
      inventory: [],
      batchPortionUsage: {}
    })
    expect(view).toMatchObject({
      title: 'Frozen Meal Title',
      macros: { protein: 44, carbs: 55, fat: 11 },
      kcal: 495,
      macrosUnavailable: false,
      canConsume: false,
      blockers: [],
      shortfalls: [],
      plannedDeductions: []
    })
  })

  it('evaluates planned batch entries across done-ok, done-overallocated, in_progress, cancelled, and deleted states', () => {
    const inventory: InventoryItem[] = []
    const batches = [doneBatch, ipBatch, cancelledBatch]
    const recipes = [chickenRecipe]
    const alreadyConsumed: RegimeBatchEntry = {
      id: 'reg-prev',
      date: '2026-12-28',
      mealSlot: 'dinner',
      source: 'batch',
      batchId: 'bat-done',
      dishId: 'dsh-1',
      portions: 1,
      status: 'consumed',
      createdAt: '2026-12-28T08:00:00.000Z',
      updatedAt: '2026-12-28T19:00:00.000Z',
      consumedAt: '2026-12-28T19:00:00.000Z',
      consumedSnapshot: {
        title: 'Chicken Rice',
        macros: { protein: 44, carbs: 55, fat: 11 },
        kcal: 495,
        batchTitle: 'Done Prep',
        multiplier: 1.1,
        deductions: []
      }
    }
    const batchPortionUsage = computeBatchPortionUsage(batches, recipes, [alreadyConsumed])
    const ctx = { batches, recipes, inventory, batchPortionUsage }

    const base = {
      date: '2026-12-29',
      mealSlot: 'lunch' as const,
      source: 'batch' as const,
      status: 'planned' as const,
      createdAt: '2026-12-29T08:00:00.000Z',
      updatedAt: '2026-12-29T08:00:00.000Z',
      consumedAt: null
    }

    const okView = evaluateRegimeEntry(
      { ...base, id: 'reg-ok', batchId: 'bat-done', dishId: 'dsh-1', portions: 1 },
      ctx
    )
    expect(okView).toMatchObject({
      title: 'Chicken Rice',
      macros: { protein: 44, carbs: 55, fat: 11 },
      kcal: 495,
      macrosUnavailable: false,
      canConsume: true,
      blockers: [],
      shortfalls: [],
      plannedDeductions: []
    })

    const overView = evaluateRegimeEntry(
      { ...base, id: 'reg-over', batchId: 'bat-done', dishId: 'dsh-1', portions: 2 },
      ctx
    )
    expect(overView.canConsume).toBe(false)
    expect(overView.blockers[0]).toMatch(/Exceeds remaining batch portions/i)
    expect(overView.blockers[0]).toMatch(/1 left/)

    const ipView = evaluateRegimeEntry(
      { ...base, id: 'reg-ip', batchId: 'bat-ip', dishId: 'dsh-ip', portions: 1 },
      ctx
    )
    expect(ipView.canConsume).toBe(false)
    expect(ipView.blockers).toEqual([
      'Batch is still in progress — mark it done before consuming.'
    ])
    expect(ipView.macros).toEqual({ protein: 44, carbs: 55, fat: 11 })
    expect(ipView.kcal).toBe(495)

    const cancelView = evaluateRegimeEntry(
      { ...base, id: 'reg-can', batchId: 'bat-can', dishId: 'dsh-can', portions: 1 },
      ctx
    )
    expect(cancelView.canConsume).toBe(false)
    expect(cancelView.blockers).toEqual(['Batch was cancelled.'])

    const deletedView = evaluateRegimeEntry(
      { ...base, id: 'reg-del', batchId: 'bat-missing', dishId: 'dsh-x', portions: 1 },
      ctx
    )
    expect(deletedView.canConsume).toBe(false)
    expect(deletedView.blockers).toEqual(['Referenced batch or dish no longer exists.'])
  })

  it('evaluates planned cookbook entries with multiplier scaling and delegates FIFO stock checks', () => {
    const entry: RegimeCookbookEntry = {
      id: 'reg-cb',
      date: '2026-12-29',
      mealSlot: 'dinner',
      source: 'cookbook',
      recipeId: 'rcp-chk',
      portions: 2,
      multiplier: 1.1,
      ingredientChoices: { 'ing-1': 'primary' },
      status: 'planned',
      createdAt: '2026-12-29T08:00:00.000Z',
      updatedAt: '2026-12-29T08:00:00.000Z',
      consumedAt: null
    }

    const coveredInv = [
      makeItem({
        id: 'inv-old',
        label: 'Chicken Breast',
        quantity: 200,
        unit: 'g',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }),
      makeItem({
        id: 'inv-new',
        label: 'Chicken Breast',
        quantity: 300,
        unit: 'g',
        updatedAt: '2026-02-01T00:00:00.000Z'
      })
    ]

    const okView = evaluateRegimeEntry(entry, {
      batches: [],
      recipes: [chickenRecipe],
      inventory: coveredInv,
      batchPortionUsage: {}
    })
    expect(okView.canConsume).toBe(true)
    expect(okView.macros).toEqual({ protein: 88, carbs: 110, fat: 22 })
    expect(okView.kcal).toBe(990)
    expect(okView.shortfalls).toEqual([])
    expect(okView.blockers).toEqual([])
    // 2 * 1.1 * 200g = 440g -> 200g from inv-old, 240g from inv-new
    expect(okView.plannedDeductions).toEqual([
      {
        inventoryItemId: 'inv-old',
        label: 'Chicken Breast',
        brand: '',
        deductedBase: 200,
        deductedQuantity: 200,
        unit: 'g',
        remainingQuantity: 0
      },
      {
        inventoryItemId: 'inv-new',
        label: 'Chicken Breast',
        brand: '',
        deductedBase: 240,
        deductedQuantity: 240,
        unit: 'g',
        remainingQuantity: 60
      }
    ])

    const shortView = evaluateRegimeEntry(entry, {
      batches: [],
      recipes: [chickenRecipe],
      inventory: [makeItem({ id: 'inv-s', label: 'Chicken Breast', quantity: 300, unit: 'g' })],
      batchPortionUsage: {}
    })
    expect(shortView.canConsume).toBe(false)
    expect(shortView.shortfalls).toHaveLength(1)
    expect(shortView.shortfalls[0].status).toBe('partial')
    expect(shortView.shortfalls[0].missingQuantity).toBe(140)
    expect(shortView.blockers).toHaveLength(1)

    const deletedView = evaluateRegimeEntry(entry, {
      batches: [],
      recipes: [],
      inventory: coveredInv,
      batchPortionUsage: {}
    })
    expect(deletedView.canConsume).toBe(false)
    expect(deletedView.blockers).toEqual(['Recipe was deleted.'])
  })

  it('evaluates planned inventory entries for stock coverage, unit compatibility, and macrosUnavailable', () => {
    const yogurt = makeItem({
      id: 'inv-yog',
      label: 'Greek Yogurt',
      brand: 'Fage',
      quantity: 0.5,
      unit: 'kg',
      macros: { protein: 10, carbs: 4, fat: 0 },
      macroBasis: { amount: 100, unit: 'g' }
    })
    const customSauce = makeItem({
      id: 'inv-sauce',
      label: 'Hot Sauce',
      quantity: 5,
      unit: 'bottle',
      macros: { protein: 1, carbs: 2, fat: 0 },
      macroBasis: { amount: 100, unit: 'ml' } // incompatible with bottle
    })

    const base: Omit<RegimeInventoryEntry, 'id' | 'inventoryItemId' | 'quantity' | 'unit'> = {
      date: '2026-12-29',
      mealSlot: 'other',
      source: 'inventory',
      status: 'planned',
      createdAt: '2026-12-29T08:00:00.000Z',
      updatedAt: '2026-12-29T08:00:00.000Z',
      consumedAt: null
    }
    const ctx = { batches: [], recipes: [], inventory: [yogurt, customSauce], batchPortionUsage: {} }

    const okView = evaluateRegimeEntry(
      { ...base, id: 'r1', inventoryItemId: 'inv-yog', quantity: 200, unit: 'g' },
      ctx
    )
    expect(okView).toMatchObject({
      title: 'Greek Yogurt',
      macros: { protein: 20, carbs: 8, fat: 0 },
      kcal: 112,
      macrosUnavailable: false,
      canConsume: true,
      blockers: [],
      shortfalls: []
    })
    expect(okView.plannedDeductions).toEqual([
      {
        inventoryItemId: 'inv-yog',
        label: 'Greek Yogurt',
        brand: 'Fage',
        deductedBase: 200,
        deductedQuantity: 0.2,
        unit: 'kg',
        remainingQuantity: 0.3
      }
    ])

    const shortView = evaluateRegimeEntry(
      { ...base, id: 'r2', inventoryItemId: 'inv-yog', quantity: 750, unit: 'g' },
      ctx
    )
    expect(shortView.canConsume).toBe(false)
    expect(shortView.shortfalls).toHaveLength(1)
    expect(shortView.shortfalls[0].status).toBe('partial')
    expect(shortView.blockers[0]).toMatch(/Insufficient stock/i)

    const mismatchView = evaluateRegimeEntry(
      { ...base, id: 'r3', inventoryItemId: 'inv-yog', quantity: 2, unit: 'pcs' },
      ctx
    )
    expect(mismatchView.canConsume).toBe(false)
    expect(mismatchView.shortfalls).toHaveLength(1)
    expect(mismatchView.shortfalls[0].status).toBe('unit_mismatch')
    expect(mismatchView.macrosUnavailable).toBe(true)
    expect(mismatchView.blockers[0]).toMatch(/Unit mismatch/i)

    // Entry unit matches item unit ('bottle'), but item's macroBasis is incompatible ('ml') -> allowed, macrosUnavailable: true
    const customView = evaluateRegimeEntry(
      { ...base, id: 'r4', inventoryItemId: 'inv-sauce', quantity: 1, unit: 'bottle' },
      ctx
    )
    expect(customView).toMatchObject({
      title: 'Hot Sauce',
      macros: { protein: 0, carbs: 0, fat: 0 },
      kcal: 0,
      macrosUnavailable: true,
      canConsume: true,
      blockers: []
    })
    expect(customView.plannedDeductions).toHaveLength(1)

    const deletedView = evaluateRegimeEntry(
      { ...base, id: 'r5', inventoryItemId: 'inv-gone', quantity: 100, unit: 'g' },
      ctx
    )
    expect(deletedView.canConsume).toBe(false)
    expect(deletedView.blockers).toEqual(['Inventory item was deleted.'])
  })
})

describe('buildRegimeDayView', () => {
  it('aggregates consumedTotals, plannedTotals, fullDayTotals, and per-slot slotTotals accurately', () => {
    const yogurt = makeItem({
      id: 'inv-yog',
      label: 'Greek Yogurt',
      quantity: 500,
      unit: 'g',
      macros: { protein: 10, carbs: 4, fat: 0 },
      macroBasis: { amount: 100, unit: 'g' }
    })
    const entries: RegimeEntry[] = [
      {
        id: 'r-bf',
        date: '2026-12-29',
        mealSlot: 'breakfast',
        source: 'inventory',
        inventoryItemId: 'inv-yog',
        quantity: 200,
        unit: 'g',
        status: 'consumed',
        createdAt: '2026-12-29T07:00:00.000Z',
        updatedAt: '2026-12-29T07:30:00.000Z',
        consumedAt: '2026-12-29T07:30:00.000Z',
        consumedSnapshot: {
          title: 'Greek Yogurt',
          macros: { protein: 20, carbs: 8, fat: 0 },
          kcal: 112,
          deductions: []
        }
      },
      {
        id: 'r-bf-plan',
        date: '2026-12-29',
        mealSlot: 'breakfast',
        source: 'inventory',
        inventoryItemId: 'inv-yog',
        quantity: 100,
        unit: 'g',
        status: 'planned',
        createdAt: '2026-12-29T07:00:00.000Z',
        updatedAt: '2026-12-29T07:00:00.000Z',
        consumedAt: null
      },
      {
        id: 'r-lun',
        date: '2026-12-29',
        mealSlot: 'lunch',
        source: 'batch',
        batchId: 'bat-1',
        dishId: 'dsh-1',
        portions: 1,
        status: 'consumed',
        createdAt: '2026-12-29T12:00:00.000Z',
        updatedAt: '2026-12-29T12:30:00.000Z',
        consumedAt: '2026-12-29T12:30:00.000Z',
        consumedSnapshot: {
          title: 'Chicken Rice',
          macros: { protein: 44, carbs: 55, fat: 11 },
          kcal: 495,
          batchTitle: 'Prep',
          multiplier: 1.1,
          deductions: []
        }
      }
    ]

    const dayView = buildRegimeDayView('2026-12-29', entries, {
      batches: [],
      recipes: [],
      inventory: [yogurt],
      batchPortionUsage: {}
    })

    expect(dayView.date).toBe('2026-12-29')
    expect(dayView.entries).toHaveLength(3)
    expect(dayView.consumedTotals).toEqual({
      macros: { protein: 64, carbs: 63, fat: 11 },
      kcal: 607,
      entryCount: 2
    })
    expect(dayView.plannedTotals).toEqual({
      macros: { protein: 10, carbs: 4, fat: 0 },
      kcal: 56,
      entryCount: 1
    })
    expect(dayView.fullDayTotals).toEqual({
      macros: { protein: 74, carbs: 67, fat: 11 },
      kcal: 663,
      entryCount: 3
    })
    expect(dayView.slotTotals).toEqual({
      breakfast: {
        consumed: { macros: { protein: 20, carbs: 8, fat: 0 }, kcal: 112, entryCount: 1 },
        fullDay: { macros: { protein: 30, carbs: 12, fat: 0 }, kcal: 168, entryCount: 2 }
      },
      lunch: {
        consumed: { macros: { protein: 44, carbs: 55, fat: 11 }, kcal: 495, entryCount: 1 },
        fullDay: { macros: { protein: 44, carbs: 55, fat: 11 }, kcal: 495, entryCount: 1 }
      },
      dinner: {
        consumed: { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 },
        fullDay: { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 }
      },
      other: {
        consumed: { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 },
        fullDay: { macros: { protein: 0, carbs: 0, fat: 0 }, kcal: 0, entryCount: 0 }
      }
    })
  })
})
