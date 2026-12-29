import { describe, expect, it } from 'vitest'
import {
  EPSILON,
  areUnitsCompatible,
  computeKcal,
  convertUnit,
  defaultMacroBasis,
  formatDisplayQuantity,
  getUnitFamily,
  normalizeBrand,
  normalizeLabel,
  normalizeUnit,
  roundMacro,
  roundQuantity,
  scaleMacros
} from '../src/shared/units'

describe('units & macro math', () => {
  it('normalizes labels, brands, and unit aliases including countable plurals', () => {
    expect(normalizeLabel('  Chicken   Breast ')).toBe('chicken breast')
    expect(normalizeBrand('  Kirkland ')).toBe('kirkland')
    expect(normalizeBrand(undefined)).toBe('')
    expect(normalizeUnit('Grams')).toBe('g')
    expect(normalizeUnit('kilograms')).toBe('kg')
    expect(normalizeUnit('Ounces')).toBe('oz')
    expect(normalizeUnit('Pounds')).toBe('lb')
    expect(normalizeUnit('fl oz')).toBe('fl_oz')
    expect(normalizeUnit('Tablespoons')).toBe('tbsp')
    expect(normalizeUnit('Teaspoons')).toBe('tsp')
    expect(normalizeUnit('Milliliters')).toBe('ml')
    expect(normalizeUnit('Liters')).toBe('l')
    expect(normalizeUnit('Pieces')).toBe('pcs')
    expect(normalizeUnit('unit')).toBe('pcs')
    expect(normalizeUnit('Cloves')).toBe('clove')
    expect(normalizeUnit('Slices')).toBe('slice')
    expect(normalizeUnit('Scoops')).toBe('scoop')
    expect(normalizeUnit('Bunches')).toBe('bunch')
    expect(normalizeUnit('Leaves')).toBe('leaf')
    expect(normalizeUnit('Pinches')).toBe('pinch')
    expect(normalizeUnit('Eggs')).toBe('egg')
  })

  it('converts within mass, volume, piece, and matching custom families only', () => {
    expect(convertUnit(1.5, 'kg', 'g')).toBe(1500)
    expect(convertUnit(250, 'ml', 'l')).toBe(0.25)
    expect(convertUnit(2, 'cl', 'ml')).toBe(20)
    expect(convertUnit(1, 'dl', 'ml')).toBe(100)
    expect(convertUnit(2, 'tbsp', 'tsp')).toBe(6)
    expect(convertUnit(1, 'cup', 'tbsp')).toBe(16)
    expect(convertUnit(3, 'pieces', 'pcs')).toBe(3)
    expect(convertUnit(4, 'slices', 'slice')).toBe(4)
    expect(convertUnit(1, 'lb', 'g')).toBe(453.592)
    expect(convertUnit(1, 'oz', 'g')).toBe(28.35)
    expect(convertUnit(1, 'fl_oz', 'ml')).toBe(29.574)
    expect(areUnitsCompatible('g', 'ml')).toBe(false)
    expect(areUnitsCompatible('g', 'clove')).toBe(false)
    expect(areUnitsCompatible('slice', 'pack')).toBe(false)
    expect(areUnitsCompatible('slices', 'slice')).toBe(true)
    expect(areUnitsCompatible('cups', 'ml')).toBe(true)
    expect(convertUnit(100, 'g', 'ml')).toBeNull()
    expect(convertUnit(1, 'g', 'pcs')).toBeNull()
    expect(convertUnit(1, 'slice', 'pack')).toBeNull()
  })

  it('handles floating-point subtraction dust cleanly (Review Focus #1)', () => {
    expect(EPSILON).toBe(1e-6)
    expect(roundQuantity(0.1 + 0.2)).toBe(0.3)
    expect(roundQuantity(0.3 - 0.1 - 0.2)).toBe(0)
    expect(roundQuantity(1e-9)).toBe(0)
    expect(roundQuantity(-1e-9)).toBe(0)
    expect(roundMacro(12.34 + 0.02)).toBe(12.4)
    expect(roundMacro(1e-8)).toBe(0)
    expect(convertUnit(0.3, 'kg', 'g')).toBe(300)
    expect(convertUnit(0.1 + 0.2, 'kg', 'g')).toBe(300)
  })

  it('computes smart default macroBasis, scaled macros, and kcal', () => {
    expect(defaultMacroBasis('kg')).toEqual({ amount: 100, unit: 'g' })
    expect(defaultMacroBasis('g')).toEqual({ amount: 100, unit: 'g' })
    expect(defaultMacroBasis('l')).toEqual({ amount: 100, unit: 'ml' })
    expect(defaultMacroBasis('tbsp')).toEqual({ amount: 100, unit: 'ml' })
    expect(defaultMacroBasis('pieces')).toEqual({ amount: 1, unit: 'pcs' })
    expect(defaultMacroBasis('egg')).toEqual({ amount: 1, unit: 'egg' })
    expect(defaultMacroBasis('eggs')).toEqual({ amount: 1, unit: 'egg' })
    expect(scaleMacros(200, 'g', { protein: 31, carbs: 0, fat: 3.6 })).toEqual({
      protein: 62,
      carbs: 0,
      fat: 7.2
    })
    expect(
      scaleMacros(0.5, 'kg', { protein: 20, carbs: 10, fat: 5 }, { amount: 100, unit: 'g' })
    ).toEqual({ protein: 100, carbs: 50, fat: 25 })
    expect(scaleMacros(2, 'clove', { protein: 10, carbs: 5, fat: 1 }, { amount: 100, unit: 'g' })).toBeNull()
    expect(scaleMacros(2, 'g', { protein: 10, carbs: 5, fat: 1 }, { amount: 0, unit: 'g' })).toBeNull()
    expect(computeKcal({ protein: 30, carbs: 40, fat: 10 })).toBe(370)
    expect(computeKcal({ protein: 31, carbs: 0, fat: 3.6 })).toBe(156)
  })

  it('formats aggregated base quantities cleanly into kg/l when >= 1000', () => {
    const mass = getUnitFamily('g')
    expect(formatDisplayQuantity(1500, mass.family, mass.baseUnit)).toEqual({ quantity: 1.5, unit: 'kg' })
    expect(formatDisplayQuantity(450, mass.family, mass.baseUnit)).toEqual({ quantity: 450, unit: 'g' })
    expect(formatDisplayQuantity(0, mass.family, mass.baseUnit)).toEqual({ quantity: 0, unit: 'g' })
    const vol = getUnitFamily('ml')
    expect(formatDisplayQuantity(2000, vol.family, vol.baseUnit)).toEqual({ quantity: 2, unit: 'l' })
    expect(formatDisplayQuantity(250, vol.family, vol.baseUnit)).toEqual({ quantity: 250, unit: 'ml' })
    const piece = getUnitFamily('pcs')
    expect(formatDisplayQuantity(12, piece.family, piece.baseUnit)).toEqual({ quantity: 12, unit: 'pcs' })
    const custom = getUnitFamily('cloves')
    expect(custom).toEqual({ family: 'custom:clove', baseUnit: 'clove', toBaseFactor: 1 })
    expect(formatDisplayQuantity(4, custom.family, custom.baseUnit)).toEqual({ quantity: 4, unit: 'clove' })
  })

  it('ignores Object.prototype property names when resolving arbitrary unit strings', () => {
    for (const key of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty']) {
      const normalized = key.toLowerCase()
      expect(normalizeUnit(key)).toBe(normalized)
      expect(getUnitFamily(key)).toEqual({
        family: `custom:${normalized}`,
        baseUnit: normalized,
        toBaseFactor: 1
      })
    }
    expect(areUnitsCompatible('constructor', '__proto__')).toBe(false)
    expect(areUnitsCompatible('constructor', 'toString')).toBe(false)
    expect(convertUnit(1, 'constructor', '__proto__')).toBeNull()
    expect(convertUnit(1, 'constructor', 'toString')).toBeNull()
  })
})
