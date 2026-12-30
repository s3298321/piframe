/**
 * Pure batch requirement aggregation, smart alternative resolution, recipe macro
 * lookup, and strict inventory deduction engine (zero filesystem I/O, zero
 * mutation of input arrays or objects).
 */

import type {
  Batch,
  BatchCompletedSnapshot,
  BatchDeductionRecord,
  BatchDishSnapshot,
  BatchPlannedDeduction,
  BatchRequirement,
  BatchRequirementSource,
  BatchRequirementStatus,
  BatchRequirementsResult,
  CalculateRecipeMacrosResult,
  InventoryItem,
  Macros,
  Recipe,
  RecipeIngredient,
  RecipeIngredientSpec,
  UnitFamilyKind
} from './types'
import {
  EPSILON,
  formatDisplayQuantity,
  getUnitFamily,
  normalizeBrand,
  normalizeLabel,
  normalizeUnit,
  roundMacro,
  roundQuantity,
  scaleMacros
} from './units'

export class DietInsufficientInventoryError extends Error {
  readonly code = 'EINSUFFICIENT_INVENTORY' as const
  readonly missingRecipeIds: string[]
  readonly shortfalls: BatchRequirement[]
  readonly emptyBatch: boolean

  constructor(params: {
    missingRecipeIds: string[]
    shortfalls: BatchRequirement[]
    emptyBatch: boolean
    prefix?: string
  }) {
    const parts: string[] = []
    if (params.emptyBatch) {
      parts.push('batch has no dishes')
    }
    if (params.missingRecipeIds.length > 0) {
      parts.push(`missing recipes: ${params.missingRecipeIds.join(', ')}`)
    }
    for (const req of params.shortfalls) {
      if (req.status === 'unit_mismatch') {
        const conflictDesc = req.incompatibleItems
          .map((item) => `${item.brand ? `${item.brand} ` : ''}${item.quantity} ${item.unit}`)
          .join(', ')
        parts.push(
          `${req.label}: unit mismatch (need ${req.requiredQuantity} ${req.requiredUnit}, have ${conflictDesc})`
        )
      } else {
        parts.push(
          `${req.label}: need ${req.requiredQuantity} ${req.requiredUnit}, have ${req.availableQuantity} ${req.availableUnit}, missing ${req.missingQuantity} ${req.missingUnit}`
        )
      }
    }
    const detail = parts.length > 0 ? `: ${parts.join('; ')}` : ''
    const prefix = params.prefix ?? 'Cannot complete batch due to insufficient inventory'
    super(`${prefix}${detail}`)
    this.name = 'DietInsufficientInventoryError'
    this.missingRecipeIds = [...params.missingRecipeIds]
    this.shortfalls = [...params.shortfalls]
    this.emptyBatch = params.emptyBatch
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

function roundBase(n: number): number {
  if (!Number.isFinite(n) || Math.abs(n) <= EPSILON) return 0
  const rounded = Math.round(n * 1e6) / 1e6
  return rounded === 0 ? 0 : rounded
}

function compareTimestampsAsc(a: string, b: string): number {
  const ta = Date.parse(a)
  const tb = Date.parse(b)
  if (Number.isFinite(ta) && Number.isFinite(tb)) {
    return ta - tb
  }
  return a.localeCompare(b)
}

function makePoolKey(normalizedLabel: string, family: UnitFamilyKind): string {
  return JSON.stringify([normalizedLabel, family])
}

function buildStockPoolByLabelFamily(inventory: readonly InventoryItem[]): Map<string, number> {
  const pool = new Map<string, number>()
  for (const item of inventory) {
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) continue
    const unitInfo = getUnitFamily(item.unit)
    const key = makePoolKey(normalizeLabel(item.label), unitInfo.family)
    const current = pool.get(key) ?? 0
    pool.set(key, current + item.quantity * unitInfo.toBaseFactor)
  }
  return pool
}

function isSpecCoveredByPool(
  spec: RecipeIngredientSpec,
  portions: number,
  pool: ReadonlyMap<string, number>
): { covered: boolean; key: string; requiredBase: number } {
  const unitInfo = getUnitFamily(spec.unit)
  const key = makePoolKey(normalizeLabel(spec.label), unitInfo.family)
  const requiredBase = spec.quantity * portions * unitInfo.toBaseFactor
  const availableBase = pool.get(key) ?? 0
  return {
    covered: availableBase + EPSILON >= requiredBase,
    key,
    requiredBase
  }
}

function consumeFromPool(pool: Map<string, number>, key: string, requiredBase: number): void {
  if (!Number.isFinite(requiredBase) || requiredBase <= 0) return
  const remaining = (pool.get(key) ?? 0) - requiredBase
  pool.set(key, remaining <= EPSILON ? 0 : remaining)
}

function reserveSpecInPool(
  spec: RecipeIngredientSpec,
  portions: number,
  pool: Map<string, number>
): void {
  const unitInfo = getUnitFamily(spec.unit)
  const key = makePoolKey(normalizeLabel(spec.label), unitInfo.family)
  consumeFromPool(pool, key, spec.quantity * portions * unitInfo.toBaseFactor)
}

function resolveIngredientSpec(
  ingredient: RecipeIngredient,
  ingredientChoices: Readonly<Record<string, 'primary' | 'alternative'>>
): { choice: 'primary' | 'alternative'; spec: RecipeIngredientSpec } {
  const rawChoice = Object.hasOwn(ingredientChoices, ingredient.id)
    ? ingredientChoices[ingredient.id]
    : 'primary'
  if (rawChoice === 'alternative' && ingredient.alternative) {
    return { choice: 'alternative', spec: ingredient.alternative }
  }
  return { choice: 'primary', spec: ingredient.primary }
}

/**
 * Resolves smart default `'primary' | 'alternative'` ingredient choices for a
 * dish. Sticky entries in `existingChoices` and primary-only ingredients are
 * reserved first against a shared working stock pool, and each subsequent
 * ingredient decrements that pool so repeated labels align with
 * `canMakeRecipeNow` and avoid avoidable batch shortfalls.
 */
export function resolveSmartIngredientChoices(
  recipe: Recipe,
  portions: number,
  inventory: InventoryItem[],
  existingChoices?: Record<string, 'primary' | 'alternative'>
): Record<string, 'primary' | 'alternative'> {
  const pool = buildStockPoolByLabelFamily(inventory)
  const resolved = new Map<string, 'primary' | 'alternative'>()

  // Pass 1: lock and reserve sticky choices and ingredients without alternatives.
  for (const ingredient of recipe.ingredients) {
    if (existingChoices && Object.hasOwn(existingChoices, ingredient.id)) {
      const existing = existingChoices[ingredient.id]
      const choice: 'primary' | 'alternative' =
        existing === 'alternative' && ingredient.alternative ? 'alternative' : 'primary'
      resolved.set(ingredient.id, choice)
      reserveSpecInPool(
        choice === 'alternative' && ingredient.alternative
          ? ingredient.alternative
          : ingredient.primary,
        portions,
        pool
      )
      continue
    }

    if (!ingredient.alternative) {
      resolved.set(ingredient.id, 'primary')
      reserveSpecInPool(ingredient.primary, portions, pool)
    }
  }

  // Pass 2: resolve remaining ingredients against the decremented pool.
  for (const ingredient of recipe.ingredients) {
    if (resolved.has(ingredient.id) || !ingredient.alternative) continue

    const primaryCheck = isSpecCoveredByPool(ingredient.primary, portions, pool)
    if (primaryCheck.covered) {
      resolved.set(ingredient.id, 'primary')
      consumeFromPool(pool, primaryCheck.key, primaryCheck.requiredBase)
      continue
    }

    const altCheck = isSpecCoveredByPool(ingredient.alternative, portions, pool)
    if (altCheck.covered) {
      resolved.set(ingredient.id, 'alternative')
      consumeFromPool(pool, altCheck.key, altCheck.requiredBase)
      continue
    }

    resolved.set(ingredient.id, 'primary')
    consumeFromPool(pool, primaryCheck.key, primaryCheck.requiredBase)
  }

  const choices: Record<string, 'primary' | 'alternative'> = {}
  for (const ingredient of recipe.ingredients) {
    choices[ingredient.id] = resolved.get(ingredient.id) ?? 'primary'
  }
  return choices
}

/**
 * Computes per-portion macros from each ingredient's `primary` spec: inline
 * `primary.macros` takes precedence, otherwise falls back to the best matching
 * Inventory item (preferred brand first, then most recently updated compatible
 * item, including 0-stock items that retain nutrition labels).
 */
export function calculateRecipeMacrosFromInventory(
  ingredients: RecipeIngredient[],
  inventory: InventoryItem[]
): CalculateRecipeMacrosResult {
  let protein = 0
  let carbs = 0
  let fat = 0
  const unmatchedIngredients: string[] = []

  for (const ingredient of ingredients) {
    const primary = ingredient.primary
    if (primary.macros) {
      const scaled = scaleMacros(primary.quantity, primary.unit, primary.macros, primary.macroBasis)
      if (scaled === null) {
        unmatchedIngredients.push(primary.label)
      } else {
        protein += scaled.protein
        carbs += scaled.carbs
        fat += scaled.fat
      }
      continue
    }

    const normLabel = normalizeLabel(primary.label)
    const normBrand = normalizeBrand(primary.brand)
    const candidates: Array<{ item: InventoryItem; scaled: Macros }> = []

    for (const item of inventory) {
      if (normalizeLabel(item.label) !== normLabel) continue
      const scaled = scaleMacros(primary.quantity, primary.unit, item.macros, item.macroBasis)
      if (scaled !== null) {
        candidates.push({ item, scaled })
      }
    }

    if (candidates.length === 0) {
      unmatchedIngredients.push(primary.label)
      continue
    }

    candidates.sort((a, b) => {
      if (normBrand.length > 0) {
        const aPref = normalizeBrand(a.item.brand) === normBrand ? 0 : 1
        const bPref = normalizeBrand(b.item.brand) === normBrand ? 0 : 1
        if (aPref !== bPref) return aPref - bPref
      }
      const updatedCmp = compareTimestampsAsc(b.item.updatedAt, a.item.updatedAt)
      if (updatedCmp !== 0) return updatedCmp
      return a.item.id.localeCompare(b.item.id)
    })

    const best = candidates[0].scaled
    protein += best.protein
    carbs += best.carbs
    fat += best.fat
  }

  return {
    macrosPerPortion: {
      protein: roundMacro(protein),
      carbs: roundMacro(carbs),
      fat: roundMacro(fat)
    },
    unmatchedIngredients
  }
}

/**
 * Returns `true` when current inventory can cover every ingredient of `recipe`
 * for `portions` (default `1`) using either primary or alternative specs,
 * drawing from a shared working pool so duplicate ingredient labels are never
 * double-counted.
 */
export function canMakeRecipeNow(
  recipe: Recipe,
  inventory: InventoryItem[],
  portions = 1
): boolean {
  if (!Number.isFinite(portions) || portions <= 0) return false
  const pool = buildStockPoolByLabelFamily(inventory)

  for (const ingredient of recipe.ingredients) {
    const primaryCheck = isSpecCoveredByPool(ingredient.primary, portions, pool)
    if (primaryCheck.covered) {
      consumeFromPool(pool, primaryCheck.key, primaryCheck.requiredBase)
      continue
    }

    if (ingredient.alternative) {
      const altCheck = isSpecCoveredByPool(ingredient.alternative, portions, pool)
      if (altCheck.covered) {
        consumeFromPool(pool, altCheck.key, altCheck.requiredBase)
        continue
      }
    }

    return false
  }

  return true
}

interface RequirementAccumulator {
  key: string
  label: string
  normalizedLabel: string
  family: UnitFamilyKind
  baseUnit: string
  preferredBrands: string[]
  preferredBrandSet: Set<string>
  totalRequiredBase: number
  sources: BatchRequirementSource[]
}

/**
 * Calculates aggregated batch ingredient requirements, FIFO brand-preferred
 * deduction plans, shortfall statuses, macro totals, and strict completion
 * eligibility against current recipes and inventory.
 */
export function calculateBatchRequirements(
  batch: Batch,
  recipes: Recipe[],
  inventory: InventoryItem[]
): BatchRequirementsResult {
  const recipeMap = new Map<string, Recipe>()
  for (const recipe of recipes) {
    recipeMap.set(recipe.id, recipe)
  }

  const missingRecipeIds: string[] = []
  const missingRecipeSet = new Set<string>()
  const dishTotals: BatchRequirementsResult['dishTotals'] = []
  const groups = new Map<string, RequirementAccumulator>()

  let totalPortions = 0
  let totalProtein = 0
  let totalCarbs = 0
  let totalFat = 0

  for (const dish of batch.dishes) {
    const mult = dish.multiplier ?? 1
    const effectivePortions = dish.portions * mult
    totalPortions += dish.portions
    const recipe = recipeMap.get(dish.recipeId)
    if (!recipe) {
      if (!missingRecipeSet.has(dish.recipeId)) {
        missingRecipeSet.add(dish.recipeId)
        missingRecipeIds.push(dish.recipeId)
      }
      dishTotals.push({
        dishId: dish.dishId,
        recipeId: dish.recipeId,
        recipeTitle: null,
        portions: dish.portions,
        macrosPerPortion: { protein: 0, carbs: 0, fat: 0 },
        totalMacros: { protein: 0, carbs: 0, fat: 0 }
      })
      continue
    }

    const macrosPerPortion: Macros = {
      protein: roundMacro(recipe.macrosPerPortion.protein * mult),
      carbs: roundMacro(recipe.macrosPerPortion.carbs * mult),
      fat: roundMacro(recipe.macrosPerPortion.fat * mult)
    }
    const dishTotalMacros: Macros = {
      protein: roundMacro(recipe.macrosPerPortion.protein * effectivePortions),
      carbs: roundMacro(recipe.macrosPerPortion.carbs * effectivePortions),
      fat: roundMacro(recipe.macrosPerPortion.fat * effectivePortions)
    }
    totalProtein += dishTotalMacros.protein
    totalCarbs += dishTotalMacros.carbs
    totalFat += dishTotalMacros.fat

    dishTotals.push({
      dishId: dish.dishId,
      recipeId: recipe.id,
      recipeTitle: recipe.title,
      portions: dish.portions,
      macrosPerPortion,
      totalMacros: dishTotalMacros
    })

    for (const ingredient of recipe.ingredients) {
      const { choice, spec } = resolveIngredientSpec(ingredient, dish.ingredientChoices)
      const unitInfo = getUnitFamily(spec.unit)
      const normalizedLabel = normalizeLabel(spec.label)
      const poolKey = makePoolKey(normalizedLabel, unitInfo.family)
      const lineQty = spec.quantity * effectivePortions
      const lineBase = lineQty * unitInfo.toBaseFactor
      const trimmedBrand = spec.brand?.trim() ?? ''
      const normalizedBrand = normalizeBrand(trimmedBrand)

      let acc = groups.get(poolKey)
      if (!acc) {
        acc = {
          key: `${normalizedLabel}::${unitInfo.family}`,
          label: spec.label.trim(),
          normalizedLabel,
          family: unitInfo.family,
          baseUnit: unitInfo.baseUnit,
          preferredBrands: [],
          preferredBrandSet: new Set(),
          totalRequiredBase: 0,
          sources: []
        }
        groups.set(poolKey, acc)
      }

      acc.totalRequiredBase += lineBase
      if (normalizedBrand.length > 0 && !acc.preferredBrandSet.has(normalizedBrand)) {
        acc.preferredBrandSet.add(normalizedBrand)
        acc.preferredBrands.push(normalizedBrand)
      }

      const source: BatchRequirementSource = {
        dishId: dish.dishId,
        recipeId: recipe.id,
        recipeTitle: recipe.title,
        ingredientId: ingredient.id,
        choice,
        portions: dish.portions,
        quantity: roundQuantity(lineQty),
        unit: normalizeUnit(spec.unit)
      }
      if (trimmedBrand.length > 0) {
        source.brand = trimmedBrand
      }
      acc.sources.push(source)
    }
  }

  // Single shared working stock pool across the entire batch (keyed by item ID).
  const itemRemainingBase = new Map<string, number>()
  const itemsByLabel = new Map<string, InventoryItem[]>()
  for (const item of inventory) {
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) continue
    const unitInfo = getUnitFamily(item.unit)
    itemRemainingBase.set(item.id, item.quantity * unitInfo.toBaseFactor)

    const normLabel = normalizeLabel(item.label)
    const bucket = itemsByLabel.get(normLabel)
    if (bucket) {
      bucket.push(item)
    } else {
      itemsByLabel.set(normLabel, [item])
    }
  }

  const requirements: BatchRequirement[] = []
  const sortedGroups = Array.from(groups.values()).sort((a, b) => {
    const labelCmp = a.label.localeCompare(b.label)
    if (labelCmp !== 0) return labelCmp
    return a.family.localeCompare(b.family)
  })

  for (const group of sortedGroups) {
    const matchingItems = itemsByLabel.get(group.normalizedLabel) ?? []
    const compatibleItems: InventoryItem[] = []
    const incompatibleItems: BatchRequirement['incompatibleItems'] = []

    for (const item of matchingItems) {
      const unitInfo = getUnitFamily(item.unit)
      if (unitInfo.family === group.family) {
        compatibleItems.push(item)
      } else {
        incompatibleItems.push({
          id: item.id,
          label: item.label,
          brand: item.brand,
          quantity: item.quantity,
          unit: item.unit
        })
      }
    }

    compatibleItems.sort((a, b) => {
      const aPref = group.preferredBrandSet.has(normalizeBrand(a.brand)) ? 0 : 1
      const bPref = group.preferredBrandSet.has(normalizeBrand(b.brand)) ? 0 : 1
      if (aPref !== bPref) return aPref - bPref
      const timeCmp = compareTimestampsAsc(a.updatedAt, b.updatedAt)
      if (timeCmp !== 0) return timeCmp
      return a.id.localeCompare(b.id)
    })

    incompatibleItems.sort((a, b) => a.id.localeCompare(b.id))

    const plannedDeductions: BatchPlannedDeduction[] = []
    let totalStockBase = 0
    let remainingRequiredBase = group.totalRequiredBase

    for (const item of compatibleItems) {
      const availableItemBase = itemRemainingBase.get(item.id) ?? 0
      if (availableItemBase <= EPSILON) continue
      totalStockBase += availableItemBase
      if (remainingRequiredBase <= EPSILON) continue

      const takeBase = Math.min(remainingRequiredBase, availableItemBase)
      if (takeBase <= EPSILON) continue

      const rawNextItemBase = availableItemBase - takeBase
      const nextItemBase = rawNextItemBase <= EPSILON ? 0 : rawNextItemBase
      itemRemainingBase.set(item.id, nextItemBase)

      const rawNextReqBase = remainingRequiredBase - takeBase
      remainingRequiredBase = rawNextReqBase <= EPSILON ? 0 : rawNextReqBase

      const itemUnit = getUnitFamily(item.unit)
      const rawRemainingQty = nextItemBase / itemUnit.toBaseFactor
      const remainingQuantity = rawRemainingQty <= EPSILON ? 0 : roundQuantity(rawRemainingQty)
      const rawDeductedQty = takeBase / itemUnit.toBaseFactor
      const deductedQuantity =
        remainingQuantity === 0 ? roundQuantity(item.quantity) : roundQuantity(rawDeductedQty)

      plannedDeductions.push({
        inventoryItemId: item.id,
        label: item.label,
        brand: item.brand,
        deductedBase: roundBase(takeBase),
        deductedQuantity,
        unit: item.unit,
        remainingQuantity
      })
    }

    const rawMissingBase = group.totalRequiredBase - totalStockBase
    const missingBase = rawMissingBase <= EPSILON ? 0 : roundBase(rawMissingBase)
    const roundedRequiredBase = roundBase(group.totalRequiredBase)
    const roundedStockBase = roundBase(totalStockBase)

    let status: BatchRequirementStatus
    if (missingBase <= EPSILON) {
      status = 'available'
    } else if (incompatibleItems.length > 0) {
      status = 'unit_mismatch'
    } else if (roundedStockBase > EPSILON) {
      status = 'partial'
    } else {
      status = 'missing'
    }

    const requiredDisplay = formatDisplayQuantity(roundedRequiredBase, group.family, group.baseUnit)
    const availableDisplay = formatDisplayQuantity(roundedStockBase, group.family, group.baseUnit)
    const missingDisplay = formatDisplayQuantity(missingBase, group.family, group.baseUnit)

    requirements.push({
      key: group.key,
      label: group.label,
      normalizedLabel: group.normalizedLabel,
      family: group.family,
      baseUnit: group.baseUnit,
      preferredBrands: [...group.preferredBrands],
      totalRequiredBase: roundedRequiredBase,
      requiredQuantity: requiredDisplay.quantity,
      requiredUnit: requiredDisplay.unit,
      totalStockBase: roundedStockBase,
      availableQuantity: availableDisplay.quantity,
      availableUnit: availableDisplay.unit,
      missingBase,
      missingQuantity: missingDisplay.quantity,
      missingUnit: missingDisplay.unit,
      status,
      sources: group.sources,
      plannedDeductions,
      incompatibleItems
    })
  }

  const canComplete =
    batch.status === 'in_progress' &&
    batch.dishes.length > 0 &&
    missingRecipeIds.length === 0 &&
    requirements.every((req) => req.status === 'available')

  return {
    batchId: batch.id,
    status: batch.status,
    canComplete,
    missingRecipeIds,
    totalPortions: roundQuantity(totalPortions),
    totalMacros: {
      protein: roundMacro(totalProtein),
      carbs: roundMacro(totalCarbs),
      fat: roundMacro(totalFat)
    },
    dishTotals,
    requirements
  }
}

/**
 * Re-validates batch eligibility against current inventory and recipes, then
 * produces a new updated inventory array (retaining 0-stock items) and a frozen
 * `BatchCompletedSnapshot`. Throws `DietInsufficientInventoryError` without
 * modifying any inputs when the batch cannot be completed.
 */
export function applyBatchDeductions(
  batch: Batch,
  recipes: Recipe[],
  inventory: InventoryItem[],
  preparedAtIso: string
): {
  updatedInventory: InventoryItem[]
  completedSnapshot: BatchCompletedSnapshot
  requirements: BatchRequirementsResult
} {
  if (batch.status !== 'in_progress') {
    throw new Error(`Cannot complete batch "${batch.id}" with status "${batch.status}"`)
  }

  const requirements = calculateBatchRequirements(batch, recipes, inventory)
  if (!requirements.canComplete) {
    throw new DietInsufficientInventoryError({
      missingRecipeIds: requirements.missingRecipeIds,
      shortfalls: requirements.requirements.filter((req) => req.status !== 'available'),
      emptyBatch: batch.dishes.length === 0
    })
  }

  const deductionsByItemId = new Map<string, BatchPlannedDeduction>()
  const deductions: BatchDeductionRecord[] = []

  for (const req of requirements.requirements) {
    for (const planned of req.plannedDeductions) {
      deductionsByItemId.set(planned.inventoryItemId, planned)
      deductions.push({
        inventoryItemId: planned.inventoryItemId,
        label: planned.label,
        brand: planned.brand,
        deductedQuantity: planned.deductedQuantity,
        unit: planned.unit,
        remainingQuantity: planned.remainingQuantity
      })
    }
  }

  const updatedInventory: InventoryItem[] = inventory.map((item) => {
    const planned = deductionsByItemId.get(item.id)
    if (!planned) {
      return {
        ...item,
        macros: { ...item.macros },
        macroBasis: { ...item.macroBasis }
      }
    }
    const nextQty = planned.remainingQuantity <= EPSILON ? 0 : roundQuantity(planned.remainingQuantity)
    return {
      ...item,
      quantity: nextQty,
      macros: { ...item.macros },
      macroBasis: { ...item.macroBasis },
      updatedAt: preparedAtIso
    }
  })

  const recipeMap = new Map<string, Recipe>()
  for (const recipe of recipes) {
    recipeMap.set(recipe.id, recipe)
  }

  const dishSnapshots: BatchDishSnapshot[] = batch.dishes.map((dish) => {
    const recipe = recipeMap.get(dish.recipeId)!
    const mult = dish.multiplier ?? 1
    const effectivePortions = dish.portions * mult
    const resolvedIngredients = recipe.ingredients.map((ingredient) => {
      const { choice, spec } = resolveIngredientSpec(ingredient, dish.ingredientChoices)
      const trimmedBrand = spec.brand?.trim() ?? ''
      return {
        ingredientId: ingredient.id,
        choice,
        label: spec.label.trim(),
        ...(trimmedBrand.length > 0 ? { brand: trimmedBrand } : {}),
        quantityPerPortion: roundQuantity(spec.quantity * mult),
        totalQuantity: roundQuantity(spec.quantity * effectivePortions),
        unit: normalizeUnit(spec.unit)
      }
    })

    return {
      dishId: dish.dishId,
      recipeId: recipe.id,
      recipeTitle: recipe.title,
      portions: dish.portions,
      multiplier: mult,
      macrosPerPortion: {
        protein: roundMacro(recipe.macrosPerPortion.protein * mult),
        carbs: roundMacro(recipe.macrosPerPortion.carbs * mult),
        fat: roundMacro(recipe.macrosPerPortion.fat * mult)
      },
      totalMacros: {
        protein: roundMacro(recipe.macrosPerPortion.protein * effectivePortions),
        carbs: roundMacro(recipe.macrosPerPortion.carbs * effectivePortions),
        fat: roundMacro(recipe.macrosPerPortion.fat * effectivePortions)
      },
      resolvedIngredients
    }
  })

  const completedSnapshot: BatchCompletedSnapshot = {
    dishes: dishSnapshots,
    totalPortions: requirements.totalPortions,
    totalMacros: { ...requirements.totalMacros },
    deductions
  }

  return {
    updatedInventory,
    completedSnapshot,
    requirements
  }
}
