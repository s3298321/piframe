import type { DisplayUnit } from './types'

const MM_PER_INCH = 25.4
const MM_PER_FOOT = 304.8
const SQ_MM_PER_SQ_M = 1_000_000
const SQ_MM_PER_SQ_FT = MM_PER_FOOT * MM_PER_FOOT

const FEET_INCHES_RE = /^(\d+(?:\.\d+)?)\s*(?:'|ft)\s*(?:(\d+(?:\.\d+)?)\s*(?:"|in))?$/i
const INCHES_ONLY_RE = /^(\d+(?:\.\d+)?)\s*(?:"|in)$/i
const METRIC_RE = /^(\d+(?:\.\d+)?)\s*(mm|cm|m)?$/i

export function roundMm(v: number): number {
  const rounded = Math.round(v)
  return rounded === 0 ? 0 : rounded
}

export function formatLength(mm: number, unit: DisplayUnit): string {
  switch (unit) {
    case 'mm':
      return `${roundMm(mm)} mm`
    case 'cm': {
      const rounded = Math.round((mm / 10) * 10) / 10
      const normalized = rounded === 0 ? 0 : rounded
      return Number.isInteger(normalized) ? `${normalized} cm` : `${normalized.toFixed(1)} cm`
    }
    case 'm':
      return `${(mm / 1000).toFixed(2)} m`
    case 'ft-in': {
      const sign = mm < 0 ? '-' : ''
      const totalInches = Math.round(Math.abs(mm) / MM_PER_INCH)
      const feet = Math.floor(totalInches / 12)
      const inches = totalInches % 12
      return `${sign}${feet}' ${inches}"`
    }
  }
}

export function formatArea(sqMm: number, unit: DisplayUnit): string {
  if (unit === 'ft-in') {
    return `${(sqMm / SQ_MM_PER_SQ_FT).toFixed(1)} sq ft`
  }
  return `${(sqMm / SQ_MM_PER_SQ_M).toFixed(2)} m²`
}

export function parseLengthToMm(input: string, defaultUnit: DisplayUnit): number | null {
  const trimmed = input.trim()
  if (!trimmed || trimmed.startsWith('-')) return null

  const ftInMatch = FEET_INCHES_RE.exec(trimmed)
  if (ftInMatch) {
    const feet = Number(ftInMatch[1])
    const inches = ftInMatch[2] ? Number(ftInMatch[2]) : 0
    if (ftInMatch[2] && !Number.isInteger(feet)) return null
    const mm = feet * MM_PER_FOOT + inches * MM_PER_INCH
    return Number.isFinite(mm) && mm >= 0 ? roundMm(mm) : null
  }

  const inMatch = INCHES_ONLY_RE.exec(trimmed)
  if (inMatch) {
    const inches = Number(inMatch[1])
    const mm = inches * MM_PER_INCH
    return Number.isFinite(mm) && mm >= 0 ? roundMm(mm) : null
  }

  const metricMatch = METRIC_RE.exec(trimmed)
  if (!metricMatch) return null

  const value = Number(metricMatch[1])
  if (!Number.isFinite(value) || value < 0) return null

  const unit = (metricMatch[2]?.toLowerCase() as DisplayUnit | undefined) ?? defaultUnit
  let mm: number
  switch (unit) {
    case 'mm':
      mm = value
      break
    case 'cm':
      mm = value * 10
      break
    case 'm':
      mm = value * 1000
      break
    case 'ft-in':
      mm = value * MM_PER_FOOT
      break
  }

  return Number.isFinite(mm) && mm >= 0 ? roundMm(mm) : null
}

export function parseSignedLengthToMm(input: string, defaultUnit: DisplayUnit): number | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  const isNegative = trimmed.startsWith('-')
  const unsigned =
    isNegative || trimmed.startsWith('+') ? trimmed.slice(1).trim() : trimmed
  const mm = parseLengthToMm(unsigned, defaultUnit)
  if (mm === null) return null
  if (mm === 0) return 0
  return isNegative ? -mm : mm
}
