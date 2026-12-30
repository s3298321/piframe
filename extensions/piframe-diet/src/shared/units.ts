/**
 * Unit normalization, compatibility checks, conversion, and macro math
 * shared across main backend, Pi extension tools, and workspace renderer.
 */

import type { MacroBasis, Macros, UnitFamilyInfo, UnitFamilyKind } from './types'

export const EPSILON = 1e-6

interface UnitDefinition {
  canonical: string
  family: Exclude<UnitFamilyKind, `custom:${string}`>
  baseUnit: string
  toBaseFactor: number
}

const KNOWN_UNITS: Record<string, UnitDefinition> = {
  // Mass (base: g)
  mg: { canonical: 'mg', family: 'mass', baseUnit: 'g', toBaseFactor: 0.001 },
  milligram: { canonical: 'mg', family: 'mass', baseUnit: 'g', toBaseFactor: 0.001 },
  milligrams: { canonical: 'mg', family: 'mass', baseUnit: 'g', toBaseFactor: 0.001 },
  g: { canonical: 'g', family: 'mass', baseUnit: 'g', toBaseFactor: 1 },
  gram: { canonical: 'g', family: 'mass', baseUnit: 'g', toBaseFactor: 1 },
  grams: { canonical: 'g', family: 'mass', baseUnit: 'g', toBaseFactor: 1 },
  kg: { canonical: 'kg', family: 'mass', baseUnit: 'g', toBaseFactor: 1000 },
  kilogram: { canonical: 'kg', family: 'mass', baseUnit: 'g', toBaseFactor: 1000 },
  kilograms: { canonical: 'kg', family: 'mass', baseUnit: 'g', toBaseFactor: 1000 },
  oz: { canonical: 'oz', family: 'mass', baseUnit: 'g', toBaseFactor: 28.349523125 },
  ounce: { canonical: 'oz', family: 'mass', baseUnit: 'g', toBaseFactor: 28.349523125 },
  ounces: { canonical: 'oz', family: 'mass', baseUnit: 'g', toBaseFactor: 28.349523125 },
  lb: { canonical: 'lb', family: 'mass', baseUnit: 'g', toBaseFactor: 453.59237 },
  lbs: { canonical: 'lb', family: 'mass', baseUnit: 'g', toBaseFactor: 453.59237 },
  pound: { canonical: 'lb', family: 'mass', baseUnit: 'g', toBaseFactor: 453.59237 },
  pounds: { canonical: 'lb', family: 'mass', baseUnit: 'g', toBaseFactor: 453.59237 },

  // Volume (base: ml)
  ml: { canonical: 'ml', family: 'volume', baseUnit: 'ml', toBaseFactor: 1 },
  milliliter: { canonical: 'ml', family: 'volume', baseUnit: 'ml', toBaseFactor: 1 },
  milliliters: { canonical: 'ml', family: 'volume', baseUnit: 'ml', toBaseFactor: 1 },
  cl: { canonical: 'cl', family: 'volume', baseUnit: 'ml', toBaseFactor: 10 },
  centiliter: { canonical: 'cl', family: 'volume', baseUnit: 'ml', toBaseFactor: 10 },
  centiliters: { canonical: 'cl', family: 'volume', baseUnit: 'ml', toBaseFactor: 10 },
  dl: { canonical: 'dl', family: 'volume', baseUnit: 'ml', toBaseFactor: 100 },
  deciliter: { canonical: 'dl', family: 'volume', baseUnit: 'ml', toBaseFactor: 100 },
  deciliters: { canonical: 'dl', family: 'volume', baseUnit: 'ml', toBaseFactor: 100 },
  l: { canonical: 'l', family: 'volume', baseUnit: 'ml', toBaseFactor: 1000 },
  liter: { canonical: 'l', family: 'volume', baseUnit: 'ml', toBaseFactor: 1000 },
  liters: { canonical: 'l', family: 'volume', baseUnit: 'ml', toBaseFactor: 1000 },
  tsp: { canonical: 'tsp', family: 'volume', baseUnit: 'ml', toBaseFactor: 5 },
  teaspoon: { canonical: 'tsp', family: 'volume', baseUnit: 'ml', toBaseFactor: 5 },
  teaspoons: { canonical: 'tsp', family: 'volume', baseUnit: 'ml', toBaseFactor: 5 },
  tbsp: { canonical: 'tbsp', family: 'volume', baseUnit: 'ml', toBaseFactor: 15 },
  tablespoon: { canonical: 'tbsp', family: 'volume', baseUnit: 'ml', toBaseFactor: 15 },
  tablespoons: { canonical: 'tbsp', family: 'volume', baseUnit: 'ml', toBaseFactor: 15 },
  cup: { canonical: 'cup', family: 'volume', baseUnit: 'ml', toBaseFactor: 240 },
  cups: { canonical: 'cup', family: 'volume', baseUnit: 'ml', toBaseFactor: 240 },
  fl_oz: { canonical: 'fl_oz', family: 'volume', baseUnit: 'ml', toBaseFactor: 29.5735295625 },
  'fl oz': { canonical: 'fl_oz', family: 'volume', baseUnit: 'ml', toBaseFactor: 29.5735295625 },
  floz: { canonical: 'fl_oz', family: 'volume', baseUnit: 'ml', toBaseFactor: 29.5735295625 },
  'fluid ounce': { canonical: 'fl_oz', family: 'volume', baseUnit: 'ml', toBaseFactor: 29.5735295625 },
  'fluid ounces': { canonical: 'fl_oz', family: 'volume', baseUnit: 'ml', toBaseFactor: 29.5735295625 },

  // Piece (base: pcs)
  pcs: { canonical: 'pcs', family: 'piece', baseUnit: 'pcs', toBaseFactor: 1 },
  pc: { canonical: 'pcs', family: 'piece', baseUnit: 'pcs', toBaseFactor: 1 },
  piece: { canonical: 'pcs', family: 'piece', baseUnit: 'pcs', toBaseFactor: 1 },
  pieces: { canonical: 'pcs', family: 'piece', baseUnit: 'pcs', toBaseFactor: 1 },
  unit: { canonical: 'pcs', family: 'piece', baseUnit: 'pcs', toBaseFactor: 1 },
  units: { canonical: 'pcs', family: 'piece', baseUnit: 'pcs', toBaseFactor: 1 }
}

const COUNTABLE_PLURALS: Record<string, string> = {
  cloves: 'clove',
  slices: 'slice',
  eggs: 'egg',
  cans: 'can',
  packs: 'pack',
  scoops: 'scoop',
  bunches: 'bunch',
  sheets: 'sheet',
  bottles: 'bottle',
  sprigs: 'sprig',
  leaves: 'leaf',
  stalks: 'stalk',
  fillets: 'fillet',
  breasts: 'breast',
  pinches: 'pinch'
}

export function normalizeLabel(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function normalizeBrand(brand?: string): string {
  return (brand ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
}

export function normalizeUnit(unit: string): string {
  const cleaned = unit.trim().toLowerCase().replace(/\s+/g, ' ')
  if (Object.hasOwn(KNOWN_UNITS, cleaned)) return KNOWN_UNITS[cleaned].canonical
  if (Object.hasOwn(COUNTABLE_PLURALS, cleaned)) return COUNTABLE_PLURALS[cleaned]
  return cleaned
}

export function getUnitFamily(unit: string): UnitFamilyInfo {
  const norm = normalizeUnit(unit)
  if (Object.hasOwn(KNOWN_UNITS, norm)) {
    const known = KNOWN_UNITS[norm]
    return {
      family: known.family,
      baseUnit: known.baseUnit,
      toBaseFactor: known.toBaseFactor
    }
  }
  return {
    family: `custom:${norm}`,
    baseUnit: norm,
    toBaseFactor: 1
  }
}

export function areUnitsCompatible(unitA: string, unitB: string): boolean {
  return getUnitFamily(unitA).family === getUnitFamily(unitB).family
}

export function roundQuantity(n: number): number {
  if (!Number.isFinite(n) || Math.abs(n) < EPSILON) return 0
  const rounded = Math.round(n * 1000) / 1000
  return rounded === 0 ? 0 : rounded
}

export function roundMacro(n: number): number {
  if (!Number.isFinite(n) || Math.abs(n) < EPSILON) return 0
  const rounded = Math.round(n * 10) / 10
  return rounded === 0 ? 0 : rounded
}

export function convertUnit(value: number, fromUnit: string, toUnit: string): number | null {
  if (!Number.isFinite(value)) return null
  const from = getUnitFamily(fromUnit)
  const to = getUnitFamily(toUnit)
  if (from.family !== to.family) return null
  if (normalizeUnit(fromUnit) === normalizeUnit(toUnit)) {
    return roundQuantity(value)
  }
  return roundQuantity((value * from.toBaseFactor) / to.toBaseFactor)
}

export function defaultMacroBasis(unit: string): MacroBasis {
  const info = getUnitFamily(unit)
  if (info.family === 'mass') return { amount: 100, unit: 'g' }
  if (info.family === 'volume') return { amount: 100, unit: 'ml' }
  return { amount: 1, unit: normalizeUnit(unit) }
}

export function computeKcal(macros: Macros): number {
  return Math.round(macros.protein * 4 + macros.carbs * 4 + macros.fat * 9)
}

export function scaleMacros(
  quantity: number,
  unit: string,
  macros: Macros,
  basis?: MacroBasis
): Macros | null {
  if (!Number.isFinite(quantity)) return null
  const effectiveBasis = basis ?? defaultMacroBasis(unit)
  if (!Number.isFinite(effectiveBasis.amount) || effectiveBasis.amount <= 0) return null

  const from = getUnitFamily(unit)
  const to = getUnitFamily(effectiveBasis.unit)
  if (from.family !== to.family) return null

  // Convert without intermediate rounding so small units (e.g. mg → kg) keep full precision.
  const convertedQty = (quantity * from.toBaseFactor) / to.toBaseFactor
  const factor = convertedQty / effectiveBasis.amount

  return {
    protein: roundMacro(macros.protein * factor),
    carbs: roundMacro(macros.carbs * factor),
    fat: roundMacro(macros.fat * factor)
  }
}

export function formatDisplayQuantity(
  baseAmount: number,
  family: UnitFamilyKind,
  baseUnit: string
): { quantity: number; unit: string } {
  const safeBase = !Number.isFinite(baseAmount) || Math.abs(baseAmount) < EPSILON ? 0 : baseAmount
  if (family === 'mass' && safeBase >= 1000) {
    return { quantity: roundQuantity(safeBase / 1000), unit: 'kg' }
  }
  if (family === 'volume' && safeBase >= 1000) {
    return { quantity: roundQuantity(safeBase / 1000), unit: 'l' }
  }
  return { quantity: roundQuantity(safeBase), unit: baseUnit }
}
