/**
 * Pure calendar date helpers, derived batch portion usage tracking, Regime
 * entry evaluation, and daily macro aggregation (zero filesystem I/O, zero
 * mutation of input arrays or objects).
 */

import { calculateBatchRequirements } from './batch-calc'
import type {
  Batch,
  BatchDishPortionUsage,
  BatchPlannedDeduction,
  BatchRequirement,
  InventoryItem,
  Macros,
  Recipe,
  RegimeDayView,
  RegimeEntry,
  RegimeEntryView,
  RegimeMacroTotals,
  RegimeMealSlot
} from './types'
import {
  EPSILON,
  areUnitsCompatible,
  computeKcal,
  formatDisplayQuantity,
  getUnitFamily,
  normalizeLabel,
  roundMacro,
  roundQuantity,
  scaleMacros
} from './units'

export const REGIME_MEAL_SLOTS: readonly RegimeMealSlot[] = [
  'breakfast',
  'lunch',
  'dinner',
  'other'
]

export interface RegimeEvaluationContext {
  batches: Batch[]
  recipes: Recipe[]
  inventory: InventoryItem[]
  batchPortionUsage: Record<string, BatchDishPortionUsage>
}

const CALENDAR_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function zeroMacros(): Macros {
  return { protein: 0, carbs: 0, fat: 0 }
}

function roundBase(n: number): number {
  if (!Number.isFinite(n) || Math.abs(n) <= EPSILON) return 0
  const rounded = Math.round(n * 1e6) / 1e6
  return rounded === 0 ? 0 : rounded
}

function formatPortionSubtitle(portions: number, multiplier: number, batchTitle?: string): string {
  const safePortions = roundQuantity(portions)
  const safeMult = roundQuantity(multiplier)
  const noun = safePortions === 1 ? 'portion' : 'portions'
  const portionPart =
    Math.abs(safeMult - 1) > EPSILON
      ? `${safePortions} × ${safeMult} ${noun}`
      : `${safePortions} ${noun}`
  return batchTitle ? `${batchTitle} · ${portionPart}` : portionPart
}

function formatUtcDate(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, '0')
  const m = String(date.getUTCMonth() + 1).padStart(2, '0')
  const d = String(date.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * Validates strict `YYYY-MM-DD` formatting and confirms the date exists on the
 * Gregorian calendar (rejecting values such as `2026-02-29` or `../inventory`).
 */
export function isValidCalendarDate(value: string): boolean {
  if (typeof value !== 'string' || !CALENDAR_DATE_RE.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const dt = new Date(0)
  dt.setUTCFullYear(y, m - 1, d)
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

/**
 * Formats a `Date` as `YYYY-MM-DD` using local wall-clock calendar fields
 * (never UTC `toISOString()`, which shifts dates near midnight).
 */
export function formatLocalDate(date: Date = new Date()): string {
  const y = String(date.getFullYear()).padStart(4, '0')
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * Adds `deltaDays` to a validated `YYYY-MM-DD` calendar date using UTC
 * calendar arithmetic so DST transitions never skip or repeat a day.
 */
export function shiftCalendarDate(dateStr: string, deltaDays: number): string {
  if (!isValidCalendarDate(dateStr)) {
    throw new RangeError(`Invalid calendar date: "${dateStr}"`)
  }
  if (!Number.isInteger(deltaDays)) {
    throw new RangeError(`deltaDays must be an integer, got: ${deltaDays}`)
  }
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(0)
  dt.setUTCFullYear(y, m - 1, d + deltaDays)
  return formatUtcDate(dt)
}

/** Canonical map key for derived batch-dish portion tracking. */
export function batchDishUsageKey(batchId: string, dishId: string): string {
  return `${batchId}::${dishId}`
}

/**
 * Derives consumed, planned, and remaining portions per `(batchId, dishId)`
 * from `batches`, `recipes`, and all Regime entries without mutating batch files.
 */
export function computeBatchPortionUsage(
  batches: Batch[],
  recipes: Recipe[],
  allRegimeEntries: RegimeEntry[]
): Record<string, BatchDishPortionUsage> {
  const totalsByKey = new Map<string, { consumed: number; planned: number }>()
  for (const entry of allRegimeEntries) {
    if (entry.source !== 'batch') continue
    const key = batchDishUsageKey(entry.batchId, entry.dishId)
    let bucket = totalsByKey.get(key)
    if (!bucket) {
      bucket = { consumed: 0, planned: 0 }
      totalsByKey.set(key, bucket)
    }
    if (entry.status === 'consumed') {
      bucket.consumed += entry.portions
    } else {
      bucket.planned += entry.portions
    }
  }

  const recipeMap = new Map<string, Recipe>()
  for (const recipe of recipes) {
    recipeMap.set(recipe.id, recipe)
  }

  const usage: Record<string, BatchDishPortionUsage> = {}

  for (const batch of batches) {
    if (batch.status === 'done') {
      const snapshotDishes = batch.completedSnapshot?.dishes ?? []
      for (const dishSnap of snapshotDishes) {
        const key = batchDishUsageKey(batch.id, dishSnap.dishId)
        const tracked = totalsByKey.get(key)
        const multiplier = dishSnap.multiplier ?? 1
        const macrosPerPortion: Macros = {
          protein: roundMacro(dishSnap.macrosPerPortion.protein),
          carbs: roundMacro(dishSnap.macrosPerPortion.carbs),
          fat: roundMacro(dishSnap.macrosPerPortion.fat)
        }
        const totalPortions = roundQuantity(dishSnap.portions)
        const consumedPortions = roundQuantity(tracked?.consumed ?? 0)
        const plannedPortions = roundQuantity(tracked?.planned ?? 0)
        const remainingForConsumption = Math.max(0, roundQuantity(totalPortions - consumedPortions))
        const remainingUnallocated = Math.max(
          0,
          roundQuantity(totalPortions - consumedPortions - plannedPortions)
        )

        usage[key] = {
          batchId: batch.id,
          dishId: dishSnap.dishId,
          batchTitle: batch.title,
          batchStatus: batch.status,
          recipeId: dishSnap.recipeId,
          recipeTitle: dishSnap.recipeTitle,
          multiplier,
          macrosPerPortion,
          kcalPerPortion: computeKcal(macrosPerPortion),
          totalPortions,
          consumedPortions,
          plannedPortions,
          remainingForConsumption,
          remainingUnallocated
        }
      }
      continue
    }

    if (batch.status === 'in_progress') {
      for (const dish of batch.dishes) {
        const key = batchDishUsageKey(batch.id, dish.dishId)
        const tracked = totalsByKey.get(key)
        const recipe = recipeMap.get(dish.recipeId)
        const multiplier = dish.multiplier ?? 1
        const macrosPerPortion: Macros = recipe
          ? {
              protein: roundMacro(recipe.macrosPerPortion.protein * multiplier),
              carbs: roundMacro(recipe.macrosPerPortion.carbs * multiplier),
              fat: roundMacro(recipe.macrosPerPortion.fat * multiplier)
            }
          : zeroMacros()
        const totalPortions = roundQuantity(dish.portions)
        const consumedPortions = roundQuantity(tracked?.consumed ?? 0)
        const plannedPortions = roundQuantity(tracked?.planned ?? 0)
        const remainingForConsumption = Math.max(0, roundQuantity(totalPortions - consumedPortions))
        const remainingUnallocated = Math.max(
          0,
          roundQuantity(totalPortions - consumedPortions - plannedPortions)
        )

        usage[key] = {
          batchId: batch.id,
          dishId: dish.dishId,
          batchTitle: batch.title,
          batchStatus: batch.status,
          recipeId: dish.recipeId,
          recipeTitle: recipe?.title ?? 'Deleted recipe',
          multiplier,
          macrosPerPortion,
          kcalPerPortion: computeKcal(macrosPerPortion),
          totalPortions,
          consumedPortions,
          plannedPortions,
          remainingForConsumption,
          remainingUnallocated
        }
      }
    }
  }

  return usage
}

function formatRequirementBlocker(req: BatchRequirement): string {
  if (req.status === 'unit_mismatch') {
    const conflictDesc = req.incompatibleItems
      .map((item) => `${item.brand ? `${item.brand} ` : ''}${item.quantity} ${item.unit}`)
      .join(', ')
    return `${req.label}: unit mismatch (need ${req.requiredQuantity} ${req.requiredUnit}, have ${conflictDesc}).`
  }
  return `${req.label}: need ${req.requiredQuantity} ${req.requiredUnit}, have ${req.availableQuantity} ${req.availableUnit}, missing ${req.missingQuantity} ${req.missingUnit}.`
}

/**
 * Evaluates a single Regime entry against live batches, recipes, inventory, and
 * derived batch portion usage. Consumed entries render strictly from their
 * frozen `consumedSnapshot`.
 */
export function evaluateRegimeEntry(
  entry: RegimeEntry,
  ctx: RegimeEvaluationContext
): RegimeEntryView {
  if (entry.status === 'consumed') {
    const snap = entry.consumedSnapshot
    const macros: Macros = snap
      ? {
          protein: roundMacro(snap.macros.protein),
          carbs: roundMacro(snap.macros.carbs),
          fat: roundMacro(snap.macros.fat)
        }
      : zeroMacros()
    let subtitle: string | undefined
    if (entry.source === 'batch') {
      subtitle = formatPortionSubtitle(entry.portions, snap?.multiplier ?? 1, snap?.batchTitle)
    } else if (entry.source === 'cookbook') {
      subtitle = formatPortionSubtitle(entry.portions, snap?.multiplier ?? entry.multiplier ?? 1)
    } else {
      subtitle = `${roundQuantity(entry.quantity)} ${entry.unit}`
    }

    return {
      entry,
      title: snap?.title ?? 'Unknown entry',
      subtitle,
      macros,
      kcal: snap?.kcal ?? 0,
      macrosUnavailable: Boolean(snap?.macrosUnavailable),
      canConsume: false,
      blockers: [],
      shortfalls: [],
      plannedDeductions: []
    }
  }

  if (entry.source === 'batch') {
    const batch = ctx.batches.find((b) => b.id === entry.batchId)
    if (!batch) {
      return {
        entry,
        title: 'Deleted batch',
        subtitle: formatPortionSubtitle(entry.portions, 1),
        macros: zeroMacros(),
        kcal: 0,
        macrosUnavailable: false,
        canConsume: false,
        blockers: ['Referenced batch or dish no longer exists.'],
        shortfalls: [],
        plannedDeductions: []
      }
    }

    if (batch.status === 'cancelled') {
      const dish = batch.dishes.find((d) => d.dishId === entry.dishId)
      if (!dish) {
        return {
          entry,
          title: 'Deleted dish',
          subtitle: formatPortionSubtitle(entry.portions, 1, batch.title),
          macros: zeroMacros(),
          kcal: 0,
          macrosUnavailable: false,
          canConsume: false,
          blockers: ['Referenced batch or dish no longer exists.'],
          shortfalls: [],
          plannedDeductions: []
        }
      }
      const recipe = ctx.recipes.find((r) => r.id === dish.recipeId)
      const mult = dish.multiplier ?? 1
      const effectivePortions = entry.portions * mult
      const macros: Macros = recipe
        ? {
            protein: roundMacro(recipe.macrosPerPortion.protein * effectivePortions),
            carbs: roundMacro(recipe.macrosPerPortion.carbs * effectivePortions),
            fat: roundMacro(recipe.macrosPerPortion.fat * effectivePortions)
          }
        : zeroMacros()
      return {
        entry,
        title: recipe?.title ?? 'Deleted recipe',
        subtitle: formatPortionSubtitle(entry.portions, mult, batch.title),
        macros,
        kcal: computeKcal(macros),
        macrosUnavailable: false,
        canConsume: false,
        blockers: ['Batch was cancelled.'],
        shortfalls: [],
        plannedDeductions: []
      }
    }

    const usage = ctx.batchPortionUsage[batchDishUsageKey(entry.batchId, entry.dishId)]
    if (!usage) {
      return {
        entry,
        title: 'Deleted dish',
        subtitle: formatPortionSubtitle(entry.portions, 1, batch.title),
        macros: zeroMacros(),
        kcal: 0,
        macrosUnavailable: false,
        canConsume: false,
        blockers: ['Referenced batch or dish no longer exists.'],
        shortfalls: [],
        plannedDeductions: []
      }
    }

    const macros: Macros = {
      protein: roundMacro(usage.macrosPerPortion.protein * entry.portions),
      carbs: roundMacro(usage.macrosPerPortion.carbs * entry.portions),
      fat: roundMacro(usage.macrosPerPortion.fat * entry.portions)
    }
    const blockers: string[] = []
    if (batch.status === 'in_progress') {
      blockers.push('Batch is still in progress — mark it done before consuming.')
    } else if (entry.portions > usage.remainingForConsumption + EPSILON) {
      blockers.push(`Exceeds remaining batch portions (${usage.remainingForConsumption} left).`)
    }

    return {
      entry,
      title: usage.recipeTitle,
      subtitle: formatPortionSubtitle(entry.portions, usage.multiplier, usage.batchTitle),
      macros,
      kcal: computeKcal(macros),
      macrosUnavailable: false,
      canConsume: blockers.length === 0,
      blockers,
      shortfalls: [],
      plannedDeductions: []
    }
  }

  if (entry.source === 'cookbook') {
    const recipe = ctx.recipes.find((r) => r.id === entry.recipeId)
    const mult = entry.multiplier ?? 1
    if (!recipe) {
      return {
        entry,
        title: 'Deleted recipe',
        subtitle: formatPortionSubtitle(entry.portions, mult),
        macros: zeroMacros(),
        kcal: 0,
        macrosUnavailable: false,
        canConsume: false,
        blockers: ['Recipe was deleted.'],
        shortfalls: [],
        plannedDeductions: []
      }
    }

    const syntheticBatch: Batch = {
      id: entry.id,
      title: recipe.title,
      status: 'in_progress',
      dishes: [
        {
          dishId: entry.id,
          recipeId: entry.recipeId,
          portions: entry.portions,
          multiplier: mult,
          ingredientChoices: entry.ingredientChoices
        }
      ],
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      preparedAt: null,
      cancelledAt: null
    }

    const reqResult = calculateBatchRequirements(syntheticBatch, ctx.recipes, ctx.inventory)
    const shortfalls = reqResult.requirements.filter((req) => req.status !== 'available')
    const blockers = shortfalls.map(formatRequirementBlocker)
    const plannedDeductions = reqResult.requirements.flatMap((req) => req.plannedDeductions)

    return {
      entry,
      title: recipe.title,
      subtitle: formatPortionSubtitle(entry.portions, mult),
      macros: reqResult.totalMacros,
      kcal: computeKcal(reqResult.totalMacros),
      macrosUnavailable: false,
      canConsume: reqResult.canComplete,
      blockers,
      shortfalls,
      plannedDeductions
    }
  }

  // entry.source === 'inventory'
  const item = ctx.inventory.find((candidate) => candidate.id === entry.inventoryItemId)
  if (!item) {
    return {
      entry,
      title: 'Deleted inventory item',
      subtitle: `${roundQuantity(entry.quantity)} ${entry.unit}`,
      macros: zeroMacros(),
      kcal: 0,
      macrosUnavailable: false,
      canConsume: false,
      blockers: ['Inventory item was deleted.'],
      shortfalls: [],
      plannedDeductions: []
    }
  }

  const scaled = scaleMacros(entry.quantity, entry.unit, item.macros, item.macroBasis)
  const macrosUnavailable = scaled === null
  const macros: Macros = scaled ?? zeroMacros()
  const kcal = scaled ? computeKcal(scaled) : 0
  const qtyText = `${roundQuantity(entry.quantity)} ${entry.unit}`
  const subtitle = item.brand ? `${item.brand} · ${qtyText}` : qtyText

  const entryUnitInfo = getUnitFamily(entry.unit)
  const itemUnitInfo = getUnitFamily(item.unit)
  const normalizedLabel = normalizeLabel(item.label)
  const requiredBase = entry.quantity * entryUnitInfo.toBaseFactor
  const roundedRequiredBase = roundBase(requiredBase)

  if (!areUnitsCompatible(entry.unit, item.unit)) {
    const reqDisp = formatDisplayQuantity(
      roundedRequiredBase,
      entryUnitInfo.family,
      entryUnitInfo.baseUnit
    )
    const shortfall: BatchRequirement = {
      key: `${normalizedLabel}::${entryUnitInfo.family}`,
      label: item.label,
      normalizedLabel,
      family: entryUnitInfo.family,
      baseUnit: entryUnitInfo.baseUnit,
      preferredBrands: [],
      totalRequiredBase: roundedRequiredBase,
      requiredQuantity: reqDisp.quantity,
      requiredUnit: reqDisp.unit,
      totalStockBase: 0,
      availableQuantity: 0,
      availableUnit: entryUnitInfo.baseUnit,
      missingBase: roundedRequiredBase,
      missingQuantity: reqDisp.quantity,
      missingUnit: reqDisp.unit,
      status: 'unit_mismatch',
      sources: [],
      plannedDeductions: [],
      incompatibleItems: [
        {
          id: item.id,
          label: item.label,
          brand: item.brand,
          quantity: item.quantity,
          unit: item.unit
        }
      ]
    }
    return {
      entry,
      title: item.label,
      subtitle,
      macros,
      kcal,
      macrosUnavailable,
      canConsume: false,
      blockers: [`Unit mismatch: inventory uses ${item.unit}, entry uses ${entry.unit}.`],
      shortfalls: [shortfall],
      plannedDeductions: []
    }
  }

  const availableItemQty = Math.max(0, item.quantity)
  const availableBase = availableItemQty * itemUnitInfo.toBaseFactor
  const convertedQty = requiredBase / itemUnitInfo.toBaseFactor

  if (convertedQty > availableItemQty + EPSILON) {
    const missingBase = roundBase(Math.max(0, requiredBase - availableBase))
    const roundedStockBase = roundBase(availableBase)
    const reqDisp = formatDisplayQuantity(
      roundedRequiredBase,
      entryUnitInfo.family,
      entryUnitInfo.baseUnit
    )
    const availDisp = formatDisplayQuantity(
      roundedStockBase,
      entryUnitInfo.family,
      entryUnitInfo.baseUnit
    )
    const missDisp = formatDisplayQuantity(
      missingBase,
      entryUnitInfo.family,
      entryUnitInfo.baseUnit
    )
    const shortfall: BatchRequirement = {
      key: `${normalizedLabel}::${entryUnitInfo.family}`,
      label: item.label,
      normalizedLabel,
      family: entryUnitInfo.family,
      baseUnit: entryUnitInfo.baseUnit,
      preferredBrands: [],
      totalRequiredBase: roundedRequiredBase,
      requiredQuantity: reqDisp.quantity,
      requiredUnit: reqDisp.unit,
      totalStockBase: roundedStockBase,
      availableQuantity: availDisp.quantity,
      availableUnit: availDisp.unit,
      missingBase,
      missingQuantity: missDisp.quantity,
      missingUnit: missDisp.unit,
      status: roundedStockBase > EPSILON ? 'partial' : 'missing',
      sources: [],
      plannedDeductions: [],
      incompatibleItems: []
    }
    return {
      entry,
      title: item.label,
      subtitle,
      macros,
      kcal,
      macrosUnavailable,
      canConsume: false,
      blockers: [
        `Insufficient stock: need ${roundQuantity(convertedQty)} ${item.unit}, only ${roundQuantity(availableItemQty)} ${item.unit} available.`
      ],
      shortfalls: [shortfall],
      plannedDeductions: []
    }
  }

  const rawRemainingQty = availableItemQty - convertedQty
  const remainingQuantity = rawRemainingQty <= EPSILON ? 0 : roundQuantity(rawRemainingQty)
  const deductedQuantity =
    remainingQuantity === 0 ? roundQuantity(availableItemQty) : roundQuantity(convertedQty)

  const plannedDeductions: BatchPlannedDeduction[] = [
    {
      inventoryItemId: item.id,
      label: item.label,
      brand: item.brand,
      deductedBase: roundedRequiredBase,
      deductedQuantity,
      unit: item.unit,
      remainingQuantity
    }
  ]

  return {
    entry,
    title: item.label,
    subtitle,
    macros,
    kcal,
    macrosUnavailable,
    canConsume: true,
    blockers: [],
    shortfalls: [],
    plannedDeductions
  }
}

interface TotalsAccumulator {
  protein: number
  carbs: number
  fat: number
  kcal: number
  entryCount: number
}

function createTotalsAcc(): TotalsAccumulator {
  return { protein: 0, carbs: 0, fat: 0, kcal: 0, entryCount: 0 }
}

function addToTotals(acc: TotalsAccumulator, view: RegimeEntryView): void {
  acc.protein += view.macros.protein
  acc.carbs += view.macros.carbs
  acc.fat += view.macros.fat
  acc.kcal += view.kcal
  acc.entryCount += 1
}

function finalizeTotals(acc: TotalsAccumulator): RegimeMacroTotals {
  return {
    macros: {
      protein: roundMacro(acc.protein),
      carbs: roundMacro(acc.carbs),
      fat: roundMacro(acc.fat)
    },
    kcal: Math.round(acc.kcal),
    entryCount: acc.entryCount
  }
}

/**
 * Evaluates all Regime entries for a calendar date and aggregates consumed,
 * planned, full-day, and per-slot macro/calorie totals.
 */
export function buildRegimeDayView(
  date: string,
  entries: RegimeEntry[],
  ctx: RegimeEvaluationContext
): RegimeDayView {
  const views = entries.map((entry) => evaluateRegimeEntry(entry, ctx))

  const consumedAcc = createTotalsAcc()
  const plannedAcc = createTotalsAcc()
  const fullDayAcc = createTotalsAcc()

  const slotAcc: Record<RegimeMealSlot, { consumed: TotalsAccumulator; fullDay: TotalsAccumulator }> =
    {
      breakfast: { consumed: createTotalsAcc(), fullDay: createTotalsAcc() },
      lunch: { consumed: createTotalsAcc(), fullDay: createTotalsAcc() },
      dinner: { consumed: createTotalsAcc(), fullDay: createTotalsAcc() },
      other: { consumed: createTotalsAcc(), fullDay: createTotalsAcc() }
    }

  for (const view of views) {
    addToTotals(fullDayAcc, view)
    const slotBucket = slotAcc[view.entry.mealSlot]
    addToTotals(slotBucket.fullDay, view)

    if (view.entry.status === 'consumed') {
      addToTotals(consumedAcc, view)
      addToTotals(slotBucket.consumed, view)
    } else {
      addToTotals(plannedAcc, view)
    }
  }

  return {
    date,
    entries: views,
    consumedTotals: finalizeTotals(consumedAcc),
    plannedTotals: finalizeTotals(plannedAcc),
    fullDayTotals: finalizeTotals(fullDayAcc),
    slotTotals: {
      breakfast: {
        consumed: finalizeTotals(slotAcc.breakfast.consumed),
        fullDay: finalizeTotals(slotAcc.breakfast.fullDay)
      },
      lunch: {
        consumed: finalizeTotals(slotAcc.lunch.consumed),
        fullDay: finalizeTotals(slotAcc.lunch.fullDay)
      },
      dinner: {
        consumed: finalizeTotals(slotAcc.dinner.consumed),
        fullDay: finalizeTotals(slotAcc.dinner.fullDay)
      },
      other: {
        consumed: finalizeTotals(slotAcc.other.consumed),
        fullDay: finalizeTotals(slotAcc.other.fullDay)
      }
    }
  }
}
