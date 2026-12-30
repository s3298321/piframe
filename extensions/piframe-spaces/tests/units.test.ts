import { describe, expect, it } from 'vitest'
import { formatArea, formatLength, parseLengthToMm, parseSignedLengthToMm, roundMm } from '../src/shared/units'
import { FURNITURE_CATALOG, UTILITY_SYSTEM_COLORS } from '../src/shared/catalog'

describe('units', () => {
  it('rounds to integer mm and formats metric/imperial lengths', () => {
    expect(roundMm(1234.6)).toBe(1235)
    expect(formatLength(2700, 'cm')).toBe('270 cm')
    expect(formatLength(2755, 'cm')).toBe('275.5 cm')
    expect(formatLength(2700, 'm')).toBe('2.70 m')
    expect(formatLength(2700, 'mm')).toBe('2700 mm')
    expect(formatLength(3048, 'ft-in')).toBe(`10' 0"`)
    expect(formatLength(3200, 'ft-in')).toBe(`10' 6"`)
  })

  it('parses explicit unit suffixes and default units to mm', () => {
    expect(parseLengthToMm('3.4m', 'cm')).toBe(3400)
    expect(parseLengthToMm('120 cm', 'm')).toBe(1200)
    expect(parseLengthToMm('250mm', 'cm')).toBe(250)
    expect(parseLengthToMm(`10' 6"`, 'cm')).toBe(3200)
    expect(parseLengthToMm('420', 'cm')).toBe(4200)
    expect(parseLengthToMm('-10', 'cm')).toBeNull()
    expect(parseLengthToMm('abc', 'cm')).toBeNull()

    expect(parseSignedLengthToMm('-280cm', 'cm')).toBe(-2800)
    expect(parseSignedLengthToMm('-2.8m', 'cm')).toBe(-2800)
    expect(parseSignedLengthToMm('-2800mm', 'cm')).toBe(-2800)
    expect(parseSignedLengthToMm(`-9' 2"`, 'cm')).toBe(-2794)
    expect(parseSignedLengthToMm('+150cm', 'cm')).toBe(1500)
    expect(Object.is(parseSignedLengthToMm('-0', 'cm'), 0)).toBe(true)
    expect(parseSignedLengthToMm('--10', 'cm')).toBeNull()
    expect(parseSignedLengthToMm('', 'cm')).toBeNull()
    expect(parseSignedLengthToMm('abc', 'cm')).toBeNull()
  })

  it('formats metric and imperial areas from sqMm', () => {
    expect(formatArea(12_500_000, 'cm')).toBe('12.50 m²')
    expect(formatArea(12_500_000, 'ft-in')).toBe('134.5 sq ft')
  })

  it('defines all 37 furniture presets with positive dimensions and all 5 utility system colors', () => {
    expect(Object.keys(FURNITURE_CATALOG).length).toBe(37)
    for (const spec of Object.values(FURNITURE_CATALOG)) {
      expect(spec.defaultWidthMm).toBeGreaterThan(0)
      expect(spec.defaultDepthMm).toBeGreaterThan(0)
      expect(spec.defaultHeightMm).toBeGreaterThan(0)
    }
    expect(Object.keys(UTILITY_SYSTEM_COLORS).sort()).toEqual([
      'electrical', 'hvac', 'lighting', 'network', 'plumbing'
    ])
  })
})
