import { describe, expect, it } from 'vitest'
import {
  DietInsufficientInventoryError,
  applyBatchDeductions,
  calculateBatchRequirements,
  calculateRecipeMacrosFromInventory,
  canMakeRecipeNow,
  resolveSmartIngredientChoices
} from '../src/shared/batch-calc'
import type { Batch, InventoryItem, Recipe, RecipeIngredient } from '../src/shared/types'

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

describe('resolveSmartIngredientChoices', () => {
  const recipe = makeRecipe({
    id: 'rcp-1',
    title: 'Protein Bowl',
    ingredients: [
      {
        id: 'ing-protein',
        primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' },
        alternative: { label: 'Turkey Breast', quantity: 200, unit: 'g' }
      },
      {
        id: 'ing-carb',
        primary: { label: 'Jasmine Rice', quantity: 100, unit: 'g' },
        alternative: { label: 'Quinoa', quantity: 100, unit: 'g' }
      },
      {
        id: 'ing-veg',
        primary: { label: 'Broccoli', quantity: 150, unit: 'g' },
        alternative: { label: 'Spinach', quantity: 100, unit: 'g' }
      },
      {
        id: 'ing-salt',
        primary: { label: 'Salt', quantity: 2, unit: 'g' }
      }
    ]
  })

  it('picks primary when covered, falls back to alternative when primary is short, and defaults to primary when neither is covered', () => {
    const inventory: InventoryItem[] = [
      makeItem({ id: 'inv-1', label: 'Chicken Breast', quantity: 500, unit: 'g' }),
      makeItem({ id: 'inv-2', label: 'Turkey Breast', quantity: 500, unit: 'g' }),
      makeItem({ id: 'inv-3', label: 'Jasmine Rice', quantity: 150, unit: 'g' }), // short for 2 portions (200 g)
      makeItem({ id: 'inv-4', label: 'Quinoa', quantity: 0.25, unit: 'kg' }), // covers 200 g
      makeItem({ id: 'inv-5', label: 'Broccoli', quantity: 50, unit: 'g' }), // short
      makeItem({ id: 'inv-6', label: 'Spinach', quantity: 50, unit: 'g' }) // short
    ]

    expect(resolveSmartIngredientChoices(recipe, 2, inventory)).toEqual({
      'ing-protein': 'primary',
      'ing-carb': 'alternative',
      'ing-veg': 'primary',
      'ing-salt': 'primary'
    })
  })

  it('preserves existing sticky choices regardless of current stock, forces primary when no alternative exists, and drops removed IDs', () => {
    const inventory: InventoryItem[] = [
      makeItem({ id: 'inv-1', label: 'Chicken Breast', quantity: 500, unit: 'g' }),
      makeItem({ id: 'inv-2', label: 'Jasmine Rice', quantity: 0, unit: 'g' }),
      makeItem({ id: 'inv-3', label: 'Quinoa', quantity: 500, unit: 'g' })
    ]

    const existingChoices: Record<string, 'primary' | 'alternative'> = {
      'ing-protein': 'alternative', // sticky even though primary is covered
      'ing-carb': 'primary', // sticky even though primary is short & alt is covered
      'ing-salt': 'alternative', // no alternative exists on recipe -> primary
      'ing-removed': 'alternative' // no longer on recipe -> omitted
    }

    const result = resolveSmartIngredientChoices(recipe, 1, inventory, existingChoices)

    expect(result).toEqual({
      'ing-protein': 'alternative',
      'ing-carb': 'primary',
      'ing-veg': 'primary',
      'ing-salt': 'primary'
    })
    expect(existingChoices['ing-salt']).toBe('alternative')
  })

  it('treats incompatible units as not covering primary and checks alternative', () => {
    const r = makeRecipe({
      id: 'rcp-u',
      title: 'Garlic Dish',
      ingredients: [
        {
          id: 'ing-1',
          primary: { label: 'Garlic', quantity: 30, unit: 'g' },
          alternative: { label: 'Garlic Powder', quantity: 10, unit: 'g' }
        }
      ]
    })
    const inventory: InventoryItem[] = [
      makeItem({ id: 'inv-1', label: 'Garlic', quantity: 5, unit: 'clove' }),
      makeItem({ id: 'inv-2', label: 'Garlic Powder', quantity: 50, unit: 'g' })
    ]
    expect(resolveSmartIngredientChoices(r, 1, inventory)).toEqual({
      'ing-1': 'alternative'
    })
  })

  it('decrements working stock pool across repeated-label ingredients for both auto-resolved and sticky choices', () => {
    const repeated = makeRecipe({
      id: 'rcp-repeated',
      title: 'Two-Stage Chicken',
      ingredients: [
        {
          id: 'ing-1',
          primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' },
          alternative: { label: 'Turkey Breast', quantity: 200, unit: 'g' }
        },
        {
          id: 'ing-2',
          primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' },
          alternative: { label: 'Turkey Breast', quantity: 200, unit: 'g' }
        }
      ]
    })
    const inventory: InventoryItem[] = [
      makeItem({ id: 'inv-chk', label: 'Chicken Breast', quantity: 250, unit: 'g' }),
      makeItem({ id: 'inv-trk', label: 'Turkey Breast', quantity: 500, unit: 'g' })
    ]

    // Auto-resolved: first line consumes 200 g chicken (50 g left), second falls back to turkey
    expect(canMakeRecipeNow(repeated, inventory, 1)).toBe(true)
    const autoChoices = resolveSmartIngredientChoices(repeated, 1, inventory)
    expect(autoChoices).toEqual({
      'ing-1': 'primary',
      'ing-2': 'alternative'
    })

    // Resulting choices must satisfy calculateBatchRequirements with zero shortfall
    const batch = makeBatch({
      id: 'bat-rep',
      title: 'Repeated Check',
      dishes: [{ dishId: 'd-1', recipeId: 'rcp-repeated', portions: 1, ingredientChoices: autoChoices }]
    })
    expect(calculateBatchRequirements(batch, [repeated], inventory).canComplete).toBe(true)

    // Sticky choice on the second line reserves 200 g chicken first, forcing first line to turkey
    expect(
      resolveSmartIngredientChoices(repeated, 1, inventory, { 'ing-2': 'primary' })
    ).toEqual({
      'ing-1': 'alternative',
      'ing-2': 'primary'
    })

    // Sticky alternative on the second line consumes turkey first so first line stays primary
    expect(
      resolveSmartIngredientChoices(repeated, 1, inventory, { 'ing-2': 'alternative' })
    ).toEqual({
      'ing-1': 'primary',
      'ing-2': 'alternative'
    })

    // Fixed primary-only line reserves chicken first so an earlier line with alternative falls back
    const withFixed = makeRecipe({
      id: 'rcp-fixed',
      title: 'Fixed Plus Alt',
      ingredients: [
        {
          id: 'ing-alt',
          primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' },
          alternative: { label: 'Turkey Breast', quantity: 200, unit: 'g' }
        },
        {
          id: 'ing-fixed',
          primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' }
        }
      ]
    })
    expect(resolveSmartIngredientChoices(withFixed, 1, inventory)).toEqual({
      'ing-alt': 'alternative',
      'ing-fixed': 'primary'
    })
  })
})

describe('calculateBatchRequirements', () => {
  it('aggregates same-label ingredients across dishes with mixed compatible units and computes totals', () => {
    const recipes: Recipe[] = [
      makeRecipe({
        id: 'rcp-a',
        title: 'Grilled Chicken',
        macrosPerPortion: { protein: 40, carbs: 5, fat: 8 },
        ingredients: [
          { id: 'ing-1', primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' } }
        ]
      }),
      makeRecipe({
        id: 'rcp-b',
        title: 'Chicken Stir-Fry',
        macrosPerPortion: { protein: 35, carbs: 45, fat: 10 },
        ingredients: [
          { id: 'ing-2', primary: { label: '  chicken   breast ', quantity: 0.15, unit: 'kg' } }
        ]
      })
    ]
    const batch = makeBatch({
      id: 'bat-1',
      title: 'Weekly Prep',
      dishes: [
        { dishId: 'dsh-1', recipeId: 'rcp-a', portions: 2, ingredientChoices: { 'ing-1': 'primary' } }, // 400 g
        { dishId: 'dsh-2', recipeId: 'rcp-b', portions: 2, ingredientChoices: { 'ing-2': 'primary' } } // 0.3 kg = 300 g
      ]
    })
    const inventory: InventoryItem[] = [
      makeItem({ id: 'inv-1', label: 'Chicken Breast', quantity: 1, unit: 'kg' })
    ]

    const result = calculateBatchRequirements(batch, recipes, inventory)

    expect(result.canComplete).toBe(true)
    expect(result.missingRecipeIds).toEqual([])
    expect(result.totalPortions).toBe(4)
    expect(result.totalMacros).toEqual({ protein: 150, carbs: 100, fat: 36 })
    expect(result.dishTotals).toEqual([
      {
        dishId: 'dsh-1',
        recipeId: 'rcp-a',
        recipeTitle: 'Grilled Chicken',
        portions: 2,
        macrosPerPortion: { protein: 40, carbs: 5, fat: 8 },
        totalMacros: { protein: 80, carbs: 10, fat: 16 }
      },
      {
        dishId: 'dsh-2',
        recipeId: 'rcp-b',
        recipeTitle: 'Chicken Stir-Fry',
        portions: 2,
        macrosPerPortion: { protein: 35, carbs: 45, fat: 10 },
        totalMacros: { protein: 70, carbs: 90, fat: 20 }
      }
    ])
    expect(result.requirements).toHaveLength(1)
    expect(result.requirements[0]).toMatchObject({
      normalizedLabel: 'chicken breast',
      family: 'mass',
      baseUnit: 'g',
      totalRequiredBase: 700,
      requiredQuantity: 700,
      requiredUnit: 'g',
      totalStockBase: 1000,
      availableQuantity: 1,
      availableUnit: 'kg',
      missingBase: 0,
      missingQuantity: 0,
      missingUnit: 'g',
      status: 'available'
    })
    expect(result.requirements[0].sources).toHaveLength(2)
    expect(result.requirements[0].plannedDeductions).toEqual([
      {
        inventoryItemId: 'inv-1',
        label: 'Chicken Breast',
        brand: '',
        deductedBase: 700,
        deductedQuantity: 0.7,
        unit: 'kg',
        remainingQuantity: 0.3
      }
    ])
  })

  it('allocates preferred brand first, then remaining brands in FIFO (updatedAt asc, id asc) order without double-counting', () => {
    const recipes: Recipe[] = [
      makeRecipe({
        id: 'rcp-1',
        title: 'Dish 1',
        ingredients: [
          {
            id: 'ing-1',
            primary: { label: 'Greek Yogurt', brand: 'Fage', quantity: 250, unit: 'g' }
          }
        ]
      }),
      makeRecipe({
        id: 'rcp-2',
        title: 'Dish 2',
        ingredients: [
          {
            id: 'ing-2',
            primary: { label: 'Greek Yogurt', quantity: 350, unit: 'g' }
          }
        ]
      })
    ]
    const batch = makeBatch({
      id: 'bat-fifo',
      title: 'Yogurt Batch',
      dishes: [
        { dishId: 'dsh-1', recipeId: 'rcp-1', portions: 1, ingredientChoices: {} },
        { dishId: 'dsh-2', recipeId: 'rcp-2', portions: 1, ingredientChoices: {} }
      ]
    })
    const inventory: InventoryItem[] = [
      // Unbranded newer item
      makeItem({
        id: 'inv-new',
        label: 'Greek Yogurt',
        brand: '',
        quantity: 500,
        unit: 'g',
        updatedAt: '2026-03-01T00:00:00.000Z'
      }),
      // Preferred brand newer than inv-old-b
      makeItem({
        id: 'inv-fage-b',
        label: 'Greek Yogurt',
        brand: 'fage',
        quantity: 200,
        unit: 'g',
        updatedAt: '2026-02-01T00:00:00Z'
      }),
      // Preferred brand same instant as inv-fage-b (different tz format), lower id -> allocated first
      makeItem({
        id: 'inv-fage-a',
        label: 'Greek Yogurt',
        brand: ' FAGE ',
        quantity: 150,
        unit: 'g',
        updatedAt: '2026-02-01T02:00:00+02:00'
      }),
      // Non-preferred older items with identical timestamp -> tie-break by id asc
      makeItem({
        id: 'inv-other-b',
        label: 'Greek Yogurt',
        brand: 'Chobani',
        quantity: 200,
        unit: 'g',
        updatedAt: '2026-01-10T00:00:00.000Z'
      }),
      makeItem({
        id: 'inv-other-a',
        label: 'Greek Yogurt',
        brand: 'Store',
        quantity: 150,
        unit: 'g',
        updatedAt: '2026-01-10T00:00:00.000Z'
      })
    ]

    const result = calculateBatchRequirements(batch, recipes, inventory)
    expect(result.canComplete).toBe(true)
    const req = result.requirements[0]
    expect(req.totalRequiredBase).toBe(600)
    expect(req.preferredBrands).toEqual(['fage'])
    expect(req.plannedDeductions).toEqual([
      {
        inventoryItemId: 'inv-fage-a',
        label: 'Greek Yogurt',
        brand: ' FAGE ',
        deductedBase: 150,
        deductedQuantity: 150,
        unit: 'g',
        remainingQuantity: 0
      },
      {
        inventoryItemId: 'inv-fage-b',
        label: 'Greek Yogurt',
        brand: 'fage',
        deductedBase: 200,
        deductedQuantity: 200,
        unit: 'g',
        remainingQuantity: 0
      },
      {
        inventoryItemId: 'inv-other-a',
        label: 'Greek Yogurt',
        brand: 'Store',
        deductedBase: 150,
        deductedQuantity: 150,
        unit: 'g',
        remainingQuantity: 0
      },
      {
        inventoryItemId: 'inv-other-b',
        label: 'Greek Yogurt',
        brand: 'Chobani',
        deductedBase: 100,
        deductedQuantity: 100,
        unit: 'g',
        remainingQuantity: 100
      }
    ])
  })

  it('marks available, partial, missing, and unit_mismatch accurately (and ignores 0-stock incompatible items)', () => {
    const recipe = makeRecipe({
      id: 'rcp-status',
      title: 'Status Salad',
      ingredients: [
        { id: 'i-ok', primary: { label: 'Olive Oil', quantity: 10, unit: 'ml' } },
        { id: 'i-part', primary: { label: 'Tomato', quantity: 300, unit: 'g' } },
        { id: 'i-miss', primary: { label: 'Avocado', quantity: 2, unit: 'pcs' } },
        { id: 'i-mis', primary: { label: 'Garlic', quantity: 200, unit: 'g' } },
        { id: 'i-zero-incompat', primary: { label: 'Pepper', quantity: 5, unit: 'g' } }
      ]
    })
    const batch = makeBatch({
      id: 'bat-status',
      title: 'Mixed Status',
      dishes: [{ dishId: 'd-1', recipeId: 'rcp-status', portions: 1, ingredientChoices: {} }]
    })
    const inventory: InventoryItem[] = [
      makeItem({ id: 'inv-1', label: 'Olive Oil', quantity: 100, unit: 'ml' }),
      makeItem({ id: 'inv-2', label: 'Tomato', quantity: 120, unit: 'g' }),
      makeItem({ id: 'inv-3', label: 'Garlic', quantity: 3, unit: 'pcs' }),
      makeItem({ id: 'inv-4', label: 'Pepper', quantity: 0, unit: 'pcs' })
    ]

    const result = calculateBatchRequirements(batch, [recipe], inventory)
    expect(result.canComplete).toBe(false)

    const byLabel = new Map(result.requirements.map((r) => [r.normalizedLabel, r]))
    expect(byLabel.get('olive oil')?.status).toBe('available')
    expect(byLabel.get('tomato')).toMatchObject({
      status: 'partial',
      requiredQuantity: 300,
      availableQuantity: 120,
      missingQuantity: 180
    })
    expect(byLabel.get('avocado')).toMatchObject({
      status: 'missing',
      requiredQuantity: 2,
      availableQuantity: 0,
      missingQuantity: 2
    })
    expect(byLabel.get('garlic')).toMatchObject({
      status: 'unit_mismatch',
      requiredQuantity: 200,
      availableQuantity: 0,
      missingQuantity: 200,
      incompatibleItems: [{ id: 'inv-3', label: 'Garlic', brand: '', quantity: 3, unit: 'pcs' }]
    })
    expect(byLabel.get('pepper')).toMatchObject({
      status: 'missing',
      incompatibleItems: []
    })
  })

  it('sets canComplete true only for in_progress non-empty batches with no missing recipes and all available', () => {
    const recipe = makeRecipe({
      id: 'rcp-1',
      title: 'Simple Egg',
      ingredients: [{ id: 'i-1', primary: { label: 'Egg', quantity: 2, unit: 'eggs' } }]
    })
    const inventory = [makeItem({ id: 'inv-1', label: 'Egg', quantity: 6, unit: 'egg' })]
    const validDish = { dishId: 'd-1', recipeId: 'rcp-1', portions: 1, ingredientChoices: {} }

    expect(
      calculateBatchRequirements(makeBatch({ id: 'b1', title: 'OK', dishes: [validDish] }), [recipe], inventory)
        .canComplete
    ).toBe(true)

    expect(
      calculateBatchRequirements(
        makeBatch({ id: 'b2', title: 'Done', status: 'done', dishes: [validDish] }),
        [recipe],
        inventory
      ).canComplete
    ).toBe(false)

    expect(
      calculateBatchRequirements(
        makeBatch({ id: 'b3', title: 'Cancelled', status: 'cancelled', dishes: [validDish] }),
        [recipe],
        inventory
      ).canComplete
    ).toBe(false)

    expect(
      calculateBatchRequirements(makeBatch({ id: 'b4', title: 'Empty', dishes: [] }), [recipe], inventory)
        .canComplete
    ).toBe(false)

    const missingResult = calculateBatchRequirements(
      makeBatch({
        id: 'b5',
        title: 'Missing Recipe',
        dishes: [{ dishId: 'd-m', recipeId: 'rcp-gone', portions: 1, ingredientChoices: {} }]
      }),
      [recipe],
      inventory
    )
    expect(missingResult.canComplete).toBe(false)
    expect(missingResult.missingRecipeIds).toEqual(['rcp-gone'])
    expect(missingResult.dishTotals[0].recipeTitle).toBeNull()
  })

  it('handles floating-point boundary (0.1 kg + 0.2 kg vs 300 g stock) with zero dust (Review Focus #1)', () => {
    const recipe = makeRecipe({
      id: 'rcp-fp',
      title: 'Oats',
      ingredients: [
        { id: 'i-1', primary: { label: 'Rolled Oats', quantity: 0.1, unit: 'kg' } },
        { id: 'i-2', primary: { label: 'Rolled Oats', quantity: 0.2, unit: 'kg' } }
      ]
    })
    const batch = makeBatch({
      id: 'bat-fp',
      title: 'FP Test',
      dishes: [{ dishId: 'd-1', recipeId: 'rcp-fp', portions: 1, ingredientChoices: {} }]
    })
    const inventory = [makeItem({ id: 'inv-oats', label: 'Rolled Oats', quantity: 300, unit: 'g' })]

    const result = calculateBatchRequirements(batch, [recipe], inventory)
    expect(result.canComplete).toBe(true)
    expect(result.requirements[0]).toMatchObject({
      status: 'available',
      totalRequiredBase: 300,
      totalStockBase: 300,
      missingBase: 0,
      missingQuantity: 0
    })
    expect(result.requirements[0].plannedDeductions).toEqual([
      {
        inventoryItemId: 'inv-oats',
        label: 'Rolled Oats',
        brand: '',
        deductedBase: 300,
        deductedQuantity: 300,
        unit: 'g',
        remainingQuantity: 0
      }
    ])

    // Also verify fractional kg/pcs boundary where 0.1 + 0.2 === 0.30000000000000004
    const pcsRecipe = makeRecipe({
      id: 'rcp-pcs',
      title: 'Fractional',
      ingredients: [
        { id: 'p-1', primary: { label: 'Bar', quantity: 0.1, unit: 'pcs' } },
        { id: 'p-2', primary: { label: 'Bar', quantity: 0.2, unit: 'pcs' } }
      ]
    })
    const pcsResult = calculateBatchRequirements(
      makeBatch({ id: 'bat-pcs', title: 'Pcs FP', dishes: [{ dishId: 'd-1', recipeId: 'rcp-pcs', portions: 1, ingredientChoices: {} }] }),
      [pcsRecipe],
      [makeItem({ id: 'inv-bar', label: 'Bar', quantity: 0.3, unit: 'pcs' })]
    )
    expect(pcsResult.canComplete).toBe(true)
    expect(pcsResult.requirements[0].missingBase).toBe(0)
    expect(pcsResult.requirements[0].plannedDeductions[0].remainingQuantity).toBe(0)
    expect(pcsResult.requirements[0].plannedDeductions[0].deductedQuantity).toBe(0.3)
  })
})

describe('applyBatchDeductions', () => {
  it('throws DietInsufficientInventoryError with structured shortfalls and leaves input inventory untouched', () => {
    const recipe = makeRecipe({
      id: 'rcp-1',
      title: 'Steak & Eggs',
      ingredients: [
        { id: 'i-1', primary: { label: 'Steak', quantity: 300, unit: 'g' } },
        { id: 'i-2', primary: { label: 'Egg', quantity: 3, unit: 'pcs' } }
      ]
    })
    const batch = makeBatch({
      id: 'bat-short',
      title: 'Short Batch',
      dishes: [{ dishId: 'd-1', recipeId: 'rcp-1', portions: 1, ingredientChoices: {} }]
    })
    const inventory = [
      makeItem({ id: 'inv-steak', label: 'Steak', quantity: 100, unit: 'g' }),
      makeItem({ id: 'inv-egg', label: 'Egg', quantity: 200, unit: 'g' })
    ]
    const snapshotBefore = structuredClone(inventory)

    let caught: unknown
    try {
      applyBatchDeductions(batch, [recipe], inventory, '2026-12-29T12:00:00.000Z')
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(DietInsufficientInventoryError)
    const err = caught as DietInsufficientInventoryError
    expect(err.code).toBe('EINSUFFICIENT_INVENTORY')
    expect(err.emptyBatch).toBe(false)
    expect(err.missingRecipeIds).toEqual([])
    expect(err.shortfalls.map((s) => [s.normalizedLabel, s.status])).toEqual([
      ['egg', 'unit_mismatch'],
      ['steak', 'partial']
    ])
    expect(inventory).toEqual(snapshotBefore)
  })

  it('throws DietInsufficientInventoryError for empty batch and missing recipes', () => {
    expect(() =>
      applyBatchDeductions(makeBatch({ id: 'b-empty', title: 'Empty', dishes: [] }), [], [], '2026-12-29T12:00:00.000Z')
    ).toThrow(DietInsufficientInventoryError)

    try {
      applyBatchDeductions(
        makeBatch({
          id: 'b-miss',
          title: 'Miss',
          dishes: [{ dishId: 'd-1', recipeId: 'rcp-missing', portions: 1, ingredientChoices: {} }]
        }),
        [],
        [],
        '2026-12-29T12:00:00.000Z'
      )
      expect.unreachable('should throw')
    } catch (err) {
      expect(err).toBeInstanceOf(DietInsufficientInventoryError)
      const typed = err as DietInsufficientInventoryError
      expect(typed.missingRecipeIds).toEqual(['rcp-missing'])
      expect(typed.emptyBatch).toBe(false)
    }
  })

  it('throws when attempting to complete a non-in_progress batch', () => {
    const recipe = makeRecipe({ id: 'rcp-1', title: 'Soup', ingredients: [] })
    const doneBatch = makeBatch({
      id: 'b-done',
      title: 'Already Done',
      status: 'done',
      dishes: [{ dishId: 'd-1', recipeId: 'rcp-1', portions: 1, ingredientChoices: {} }]
    })
    expect(() => applyBatchDeductions(doneBatch, [recipe], [], '2026-12-29T12:00:00.000Z')).toThrow()
  })

  it('deducts in native units, retains 0-stock items, updates updatedAt only for modified items, and freezes completedSnapshot', () => {
    const recipes: Recipe[] = [
      makeRecipe({
        id: 'rcp-1',
        title: 'Turkey Rice Bowl',
        macrosPerPortion: { protein: 45, carbs: 50, fat: 9 },
        ingredients: [
          {
            id: 'ing-meat',
            primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' },
            alternative: { label: 'Turkey Breast', brand: 'Organic', quantity: 250, unit: 'g' }
          },
          {
            id: 'ing-rice',
            primary: { label: 'Rice', quantity: 100, unit: 'g' }
          }
        ]
      })
    ]
    const batch = makeBatch({
      id: 'bat-ok',
      title: 'Sunday Prep',
      dishes: [
        {
          dishId: 'dsh-1',
          recipeId: 'rcp-1',
          portions: 2,
          ingredientChoices: { 'ing-meat': 'alternative', 'ing-rice': 'primary' }
        }
      ]
    })
    const inventory: InventoryItem[] = [
      makeItem({
        id: 'inv-turkey',
        label: 'Turkey Breast',
        brand: 'Organic',
        quantity: 0.5,
        unit: 'kg', // 500 g -> exactly depleted to 0
        updatedAt: '2026-01-02T00:00:00.000Z'
      }),
      makeItem({
        id: 'inv-rice',
        label: 'Rice',
        quantity: 1,
        unit: 'kg', // 1000 g -> 200 g deducted -> 0.8 kg remaining
        updatedAt: '2026-01-03T00:00:00.000Z'
      }),
      makeItem({
        id: 'inv-untouched',
        label: 'Paprika',
        quantity: 50,
        unit: 'g',
        updatedAt: '2026-01-04T00:00:00.000Z'
      })
    ]
    const originalInventory = structuredClone(inventory)
    const preparedAt = '2026-12-29T18:30:00.000Z'

    const { updatedInventory, completedSnapshot, requirements } = applyBatchDeductions(
      batch,
      recipes,
      inventory,
      preparedAt
    )

    expect(requirements.canComplete).toBe(true)
    // Input inventory is completely unmutated
    expect(inventory).toEqual(originalInventory)
    // 0-quantity item is retained
    expect(updatedInventory).toHaveLength(3)
    const turkey = updatedInventory.find((i) => i.id === 'inv-turkey')!
    const rice = updatedInventory.find((i) => i.id === 'inv-rice')!
    const paprika = updatedInventory.find((i) => i.id === 'inv-untouched')!

    expect(turkey.quantity).toBe(0)
    expect(turkey.unit).toBe('kg')
    expect(turkey.updatedAt).toBe(preparedAt)

    expect(rice.quantity).toBe(0.8)
    expect(rice.unit).toBe('kg')
    expect(rice.updatedAt).toBe(preparedAt)

    expect(paprika.quantity).toBe(50)
    expect(paprika.updatedAt).toBe('2026-01-04T00:00:00.000Z')

    expect(completedSnapshot).toEqual({
      totalPortions: 2,
      totalMacros: { protein: 90, carbs: 100, fat: 18 },
      dishes: [
        {
          dishId: 'dsh-1',
          recipeId: 'rcp-1',
          recipeTitle: 'Turkey Rice Bowl',
          portions: 2,
          multiplier: 1,
          macrosPerPortion: { protein: 45, carbs: 50, fat: 9 },
          totalMacros: { protein: 90, carbs: 100, fat: 18 },
          resolvedIngredients: [
            {
              ingredientId: 'ing-meat',
              choice: 'alternative',
              label: 'Turkey Breast',
              brand: 'Organic',
              quantityPerPortion: 250,
              totalQuantity: 500,
              unit: 'g'
            },
            {
              ingredientId: 'ing-rice',
              choice: 'primary',
              label: 'Rice',
              quantityPerPortion: 100,
              totalQuantity: 200,
              unit: 'g'
            }
          ]
        }
      ],
      deductions: [
        {
          inventoryItemId: 'inv-rice',
          label: 'Rice',
          brand: '',
          deductedQuantity: 0.2,
          unit: 'kg',
          remainingQuantity: 0.8
        },
        {
          inventoryItemId: 'inv-turkey',
          label: 'Turkey Breast',
          brand: 'Organic',
          deductedQuantity: 0.5,
          unit: 'kg',
          remainingQuantity: 0
        }
      ]
    })
  })
})

describe('calculateRecipeMacrosFromInventory', () => {
  it('prefers inline primary.macros, falls back to inventory (preferred brand then freshest compatible, including 0-stock), and reports unmatched labels', () => {
    const ingredients: RecipeIngredient[] = [
      {
        id: 'i-inline',
        primary: {
          label: 'Custom Sauce',
          quantity: 50,
          unit: 'ml',
          macros: { protein: 4, carbs: 20, fat: 2 },
          macroBasis: { amount: 100, unit: 'ml' }
        }
      },
      {
        id: 'i-brand',
        primary: { label: 'Greek Yogurt', brand: 'Fage', quantity: 200, unit: 'g' }
      },
      {
        id: 'i-freshest',
        primary: { label: 'Chicken Breast', quantity: 100, unit: 'g' }
      },
      {
        id: 'i-unmatched',
        primary: { label: 'Mystery Spice', quantity: 5, unit: 'g' }
      },
      {
        id: 'i-incompat',
        primary: { label: 'Garlic', quantity: 2, unit: 'clove' }
      }
    ]

    const inventory: InventoryItem[] = [
      // Inline ingredient also in inventory -> inline must win
      makeItem({
        id: 'inv-sauce',
        label: 'Custom Sauce',
        quantity: 100,
        unit: 'ml',
        macros: { protein: 99, carbs: 99, fat: 99 },
        macroBasis: { amount: 100, unit: 'ml' }
      }),
      // Preferred brand older, 0-stock (still preserves nutrition label!)
      makeItem({
        id: 'inv-fage',
        label: 'Greek Yogurt',
        brand: 'Fage',
        quantity: 0,
        unit: 'g',
        macros: { protein: 10, carbs: 4, fat: 0 },
        macroBasis: { amount: 100, unit: 'g' },
        updatedAt: '2026-01-01T00:00:00.000Z'
      }),
      // Newer non-preferred brand
      makeItem({
        id: 'inv-other-yog',
        label: 'Greek Yogurt',
        brand: 'Other',
        quantity: 500,
        unit: 'g',
        macros: { protein: 6, carbs: 8, fat: 5 },
        macroBasis: { amount: 100, unit: 'g' },
        updatedAt: '2026-05-01T00:00:00.000Z'
      }),
      // Chicken: older vs newer
      makeItem({
        id: 'inv-chk-old',
        label: 'Chicken Breast',
        quantity: 500,
        unit: 'g',
        macros: { protein: 25, carbs: 0, fat: 2 },
        macroBasis: { amount: 100, unit: 'g' },
        updatedAt: '2026-01-01T00:00:00.000Z'
      }),
      makeItem({
        id: 'inv-chk-new',
        label: 'Chicken Breast',
        quantity: 0,
        unit: 'g',
        macros: { protein: 31, carbs: 0, fat: 3.6 },
        macroBasis: { amount: 100, unit: 'g' },
        updatedAt: '2026-06-01T00:00:00.000Z'
      }),
      // Incompatible macroBasis unit
      makeItem({
        id: 'inv-garlic',
        label: 'Garlic',
        quantity: 100,
        unit: 'g',
        macros: { protein: 6, carbs: 33, fat: 0.5 },
        macroBasis: { amount: 100, unit: 'g' }
      })
    ]

    const result = calculateRecipeMacrosFromInventory(ingredients, inventory)
    // Inline sauce (50/100): P=2, C=10, F=1
    // Fage yogurt (200/100): P=20, C=8, F=0
    // Freshest chicken (100/100): P=31, C=0, F=3.6
    expect(result).toEqual({
      macrosPerPortion: { protein: 53, carbs: 18, fat: 4.6 },
      unmatchedIngredients: ['Mystery Spice', 'Garlic']
    })
  })

  it('reports inline ingredient as unmatched if its own macroBasis is incompatible with its unit', () => {
    const ingredients: RecipeIngredient[] = [
      {
        id: 'i-bad',
        primary: {
          label: 'Garlic',
          quantity: 2,
          unit: 'clove',
          macros: { protein: 6, carbs: 33, fat: 0.5 },
          macroBasis: { amount: 100, unit: 'g' }
        }
      }
    ]
    expect(calculateRecipeMacrosFromInventory(ingredients, [])).toEqual({
      macrosPerPortion: { protein: 0, carbs: 0, fat: 0 },
      unmatchedIngredients: ['Garlic']
    })
  })
})

describe('canMakeRecipeNow', () => {
  const recipe = makeRecipe({
    id: 'rcp-make',
    title: 'Quick Wrap',
    ingredients: [
      {
        id: 'i-wrap',
        primary: { label: 'Tortilla', quantity: 1, unit: 'pcs' },
        alternative: { label: 'Lettuce Leaf', quantity: 2, unit: 'leaf' }
      },
      {
        id: 'i-fill',
        primary: { label: 'Tuna', quantity: 120, unit: 'g' }
      }
    ]
  })

  it('returns true when either primary or alternative covers each ingredient for 1 or more portions, false otherwise', () => {
    expect(
      canMakeRecipeNow(recipe, [
        makeItem({ id: '1', label: 'Lettuce Leaf', quantity: 2, unit: 'leaves' }),
        makeItem({ id: '2', label: 'Tuna', quantity: 0.12, unit: 'kg' })
      ])
    ).toBe(true)

    expect(
      canMakeRecipeNow(
        recipe,
        [
          makeItem({ id: '1', label: 'Lettuce Leaf', quantity: 2, unit: 'leaves' }),
          makeItem({ id: '2', label: 'Tuna', quantity: 0.12, unit: 'kg' })
        ],
        2
      )
    ).toBe(false)

    expect(
      canMakeRecipeNow(recipe, [
        makeItem({ id: '1', label: 'Tortilla', quantity: 1, unit: 'pcs' }),
        makeItem({ id: '2', label: 'Tuna', quantity: 1, unit: 'can' }) // incompatible unit
      ])
    ).toBe(false)
  })

  it('does not double-count stock when two ingredients in the same recipe share a label and unit family', () => {
    const shared = makeRecipe({
      id: 'rcp-shared',
      title: 'Two-Stage Chicken',
      ingredients: [
        { id: 'i-1', primary: { label: 'Chicken Breast', quantity: 100, unit: 'g' } },
        { id: 'i-2', primary: { label: 'Chicken Breast', quantity: 100, unit: 'g' } }
      ]
    })
    expect(
      canMakeRecipeNow(shared, [makeItem({ id: '1', label: 'Chicken Breast', quantity: 150, unit: 'g' })])
    ).toBe(false)
    expect(
      canMakeRecipeNow(shared, [makeItem({ id: '1', label: 'Chicken Breast', quantity: 200, unit: 'g' })])
    ).toBe(true)
  })
})

describe('batch dish portion multipliers', () => {
  it('scales ingredient requirements, dishTotals, totalMacros, and BatchDishSnapshot with multiplier 1.1 and portions 2 with zero float dust', () => {
    const recipe = makeRecipe({
      id: 'rcp-mult',
      title: 'Chicken Rice Bowl',
      macrosPerPortion: { protein: 40, carbs: 50, fat: 10 },
      ingredients: [
        {
          id: 'ing-chicken',
          primary: { label: 'Chicken Breast', quantity: 200, unit: 'g' }
        }
      ]
    })
    const batch = makeBatch({
      id: 'bat-mult',
      title: 'Scaled Prep',
      dishes: [
        {
          dishId: 'dsh-mult',
          recipeId: 'rcp-mult',
          portions: 2,
          multiplier: 1.1,
          ingredientChoices: { 'ing-chicken': 'primary' }
        }
      ]
    })
    const inventory: InventoryItem[] = [
      makeItem({ id: 'inv-chk', label: 'Chicken Breast', quantity: 440, unit: 'g' })
    ]
    const originalInventory = structuredClone(inventory)

    const calc = calculateBatchRequirements(batch, [recipe], inventory)
    expect(calc.canComplete).toBe(true)
    expect(calc.totalPortions).toBe(2)
    expect(calc.dishTotals).toEqual([
      {
        dishId: 'dsh-mult',
        recipeId: 'rcp-mult',
        recipeTitle: 'Chicken Rice Bowl',
        portions: 2,
        macrosPerPortion: { protein: 44, carbs: 55, fat: 11 },
        totalMacros: { protein: 88, carbs: 110, fat: 22 }
      }
    ])
    expect(calc.totalMacros).toEqual({ protein: 88, carbs: 110, fat: 22 })
    expect(calc.requirements).toHaveLength(1)
    expect(calc.requirements[0]).toMatchObject({
      normalizedLabel: 'chicken breast',
      totalRequiredBase: 440,
      requiredQuantity: 440,
      requiredUnit: 'g',
      totalStockBase: 440,
      availableQuantity: 440,
      availableUnit: 'g',
      missingBase: 0,
      missingQuantity: 0,
      status: 'available'
    })
    expect(calc.requirements[0].sources[0]).toMatchObject({
      portions: 2,
      quantity: 440,
      unit: 'g'
    })
    expect(calc.requirements[0].plannedDeductions).toEqual([
      {
        inventoryItemId: 'inv-chk',
        label: 'Chicken Breast',
        brand: '',
        deductedBase: 440,
        deductedQuantity: 440,
        unit: 'g',
        remainingQuantity: 0
      }
    ])

    const preparedAt = '2026-12-29T10:00:00.000Z'
    const { updatedInventory, completedSnapshot } = applyBatchDeductions(
      batch,
      [recipe],
      inventory,
      preparedAt
    )
    expect(inventory).toEqual(originalInventory)
    expect(updatedInventory[0].quantity).toBe(0)
    expect(completedSnapshot.totalPortions).toBe(2)
    expect(completedSnapshot.totalMacros).toEqual({ protein: 88, carbs: 110, fat: 22 })
    expect(completedSnapshot.dishes).toEqual([
      {
        dishId: 'dsh-mult',
        recipeId: 'rcp-mult',
        recipeTitle: 'Chicken Rice Bowl',
        portions: 2,
        multiplier: 1.1,
        macrosPerPortion: { protein: 44, carbs: 55, fat: 11 },
        totalMacros: { protein: 88, carbs: 110, fat: 22 },
        resolvedIngredients: [
          {
            ingredientId: 'ing-chicken',
            choice: 'primary',
            label: 'Chicken Breast',
            quantityPerPortion: 220,
            totalQuantity: 440,
            unit: 'g'
          }
        ]
      }
    ])
  })

  it('defaults legacy BatchDish without multiplier to 1 and writes multiplier: 1 in completedSnapshot', () => {
    const recipe = makeRecipe({
      id: 'rcp-leg',
      title: 'Legacy Oats',
      macrosPerPortion: { protein: 12, carbs: 40, fat: 5 },
      ingredients: [{ id: 'i-1', primary: { label: 'Oats', quantity: 80, unit: 'g' } }]
    })
    const batch = makeBatch({
      id: 'bat-leg',
      title: 'Legacy Prep',
      dishes: [
        {
          dishId: 'dsh-leg',
          recipeId: 'rcp-leg',
          portions: 2,
          ingredientChoices: { 'i-1': 'primary' }
        }
      ]
    })
    const inventory = [makeItem({ id: 'inv-oats', label: 'Oats', quantity: 160, unit: 'g' })]

    const calc = calculateBatchRequirements(batch, [recipe], inventory)
    expect(calc.canComplete).toBe(true)
    expect(calc.requirements[0].requiredQuantity).toBe(160)
    expect(calc.totalMacros).toEqual({ protein: 24, carbs: 80, fat: 10 })

    const { updatedInventory, completedSnapshot } = applyBatchDeductions(
      batch,
      [recipe],
      inventory,
      '2026-12-29T10:00:00.000Z'
    )
    expect(updatedInventory[0].quantity).toBe(0)
    expect(completedSnapshot.dishes[0].multiplier).toBe(1)
    expect(completedSnapshot.dishes[0].macrosPerPortion).toEqual({ protein: 12, carbs: 40, fat: 5 })
    expect(completedSnapshot.dishes[0].resolvedIngredients[0]).toMatchObject({
      quantityPerPortion: 80,
      totalQuantity: 160
    })
  })
})
