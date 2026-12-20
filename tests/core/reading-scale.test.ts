import { describe, expect, it } from 'vitest'
import {
  READING_SCALE_MAX,
  READING_SCALE_MIN,
  canStepReadingScale,
  clampReadingScale,
  formatReadingScale,
  parseReadingPercent,
  stepReadingScale
} from '../../src/core/reading-scale'
import { atBottom } from '../../src/core/scroll'

describe('reading scale utilities', () => {
  it('clamps and rounds scales within [0.5, 2]', () => {
    expect(clampReadingScale(0.1)).toBe(READING_SCALE_MIN)
    expect(clampReadingScale(5)).toBe(READING_SCALE_MAX)
    expect(clampReadingScale(1.234)).toBe(1.23)
    expect(clampReadingScale(Number.NaN)).toBe(1)
    expect(clampReadingScale(-1)).toBe(1)
  })

  it('steps up and down across standard zoom stops', () => {
    expect(stepReadingScale(1, 1)).toBe(1.1)
    expect(stepReadingScale(1, -1)).toBe(0.9)
    expect(stepReadingScale(1.3, 1)).toBe(1.5)
    expect(stepReadingScale(1.3, -1)).toBe(1.25)
    expect(canStepReadingScale(READING_SCALE_MAX, 1)).toBe(false)
    expect(canStepReadingScale(READING_SCALE_MIN, -1)).toBe(false)
  })

  it('formats and parses percentages cleanly', () => {
    expect(formatReadingScale(1.25)).toBe('125%')
    expect(parseReadingPercent('130%')).toBe(1.3)
    expect(parseReadingPercent(' 75 ')).toBe(0.75)
    expect(parseReadingPercent('40%')).toBeNull()
    expect(parseReadingPercent('250%')).toBeNull()
    expect(parseReadingPercent('abc')).toBeNull()
  })
})

describe('scroll atBottom helper', () => {
  it('returns true within threshold and false above it', () => {
    expect(atBottom({ scrollTop: 780, clientHeight: 200, scrollHeight: 1000 }, 24)).toBe(true)
    expect(atBottom({ scrollTop: 700, clientHeight: 200, scrollHeight: 1000 }, 24)).toBe(false)
  })
})
