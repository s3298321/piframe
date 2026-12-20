/**
 * Shared Excel value coercion, comparison, date parsing, wildcard/criteria matching,
 * and argument flattening helpers used by both the evaluator and built-in functions.
 */

import { datePartsToExcelSerial, excelSerialToDateParts, formatGeneralNumber } from './numfmt'
import {
  type EvalContext,
  type EvalValue,
  FORMULA_ERRORS,
  type FormulaError,
  type RangeArea,
  type ScalarValue,
  isArrayValue,
  isFormulaError,
  isOmittedValue,
  isRefValue,
  makeError
} from './formula-types'

const NUMERIC_STR_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
const ISO_DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?/
const US_DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/

/** Coerce a scalar value to a number using Excel arithmetic rules, throwing FormulaError on failure. */
export function toNumber(val: ScalarValue): number {
  if (isFormulaError(val)) throw val
  if (val === null) return 0
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) throw makeError(FORMULA_ERRORS.NUM)
    return Object.is(val, -0) ? 0 : val
  }
  if (typeof val === 'boolean') return val ? 1 : 0
  const parsed = parseExcelNumberString(val)
  if (parsed === null) throw makeError(FORMULA_ERRORS.VALUE)
  return parsed
}

/** Parse a string into a number like Excel VALUE() / arithmetic coercion. */
export function parseExcelNumberString(raw: string): number | null {
  const s = raw.trim()
  if (s.length === 0) return null

  if (NUMERIC_STR_RE.test(s)) {
    const n = Number(s)
    return Number.isFinite(n) ? (Object.is(n, -0) ? 0 : n) : null
  }

  // Percentage string, e.g. "12.5%"
  if (s.endsWith('%')) {
    const inner = s.slice(0, -1).trim()
    if (NUMERIC_STR_RE.test(inner)) {
      const n = Number(inner) / 100
      return Number.isFinite(n) ? n : null
    }
  }

  // Accounting negative "(1,234.50)" or currency "$1,234.50"
  let work = s
  let neg = false
  if (work.startsWith('(') && work.endsWith(')')) {
    neg = true
    work = work.slice(1, -1).trim()
  }
  if (work.startsWith('-')) {
    neg = !neg
    work = work.slice(1).trim()
  } else if (work.startsWith('+')) {
    work = work.slice(1).trim()
  }
  work = work.replace(/^[$€£¥]/, '').trim()
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(work) || /^\d+(?:\.\d+)?$/.test(work)) {
    const cleaned = work.replace(/,/g, '')
    const n = Number(cleaned)
    if (Number.isFinite(n)) {
      const signed = neg ? -n : n
      return Object.is(signed, -0) ? 0 : signed
    }
  }

  return null
}

/** Coerce a scalar value to an Excel boolean. */
export function toBoolean(val: ScalarValue): boolean {
  if (isFormulaError(val)) throw val
  if (val === null) return false
  if (typeof val === 'boolean') return val
  if (typeof val === 'number') return val !== 0
  const upper = val.trim().toUpperCase()
  if (upper === 'TRUE') return true
  if (upper === 'FALSE') return false
  throw makeError(FORMULA_ERRORS.VALUE)
}

/** Coerce a scalar value to an Excel string. */
export function toStringValue(val: ScalarValue): string {
  if (isFormulaError(val)) throw val
  if (val === null) return ''
  if (typeof val === 'string') return val
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE'
  return formatGeneralNumber(val)
}

/** Convert a scalar (serial number or ISO/US date string) into an Excel serial date number. */
export function toDateSerial(val: ScalarValue): number {
  if (isFormulaError(val)) throw val
  if (val === null) return 0
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) throw makeError(FORMULA_ERRORS.NUM)
    return val
  }
  if (typeof val === 'boolean') throw makeError(FORMULA_ERRORS.VALUE)
  const trimmed = val.trim()
  if (NUMERIC_STR_RE.test(trimmed)) {
    const n = Number(trimmed)
    if (Number.isFinite(n)) return n
  }
  const iso = ISO_DATE_RE.exec(trimmed)
  if (iso) {
    const year = Number(iso[1])
    const month = Number(iso[2])
    const day = Number(iso[3])
    const hours = iso[4] !== undefined ? Number(iso[4]) : 0
    const minutes = iso[5] !== undefined ? Number(iso[5]) : 0
    const seconds = iso[6] !== undefined ? Number(iso[6]) : 0
    const serial = datePartsToExcelSerial(year, month, day, hours, minutes, seconds)
    if (serial !== null) return serial
  }
  const us = US_DATE_RE.exec(trimmed)
  if (us) {
    const month = Number(us[1])
    const day = Number(us[2])
    let year = Number(us[3])
    if (year < 100) year += year >= 30 ? 1900 : 2000
    const serial = datePartsToExcelSerial(year, month, day)
    if (serial !== null) return serial
  }
  throw makeError(FORMULA_ERRORS.VALUE)
}

/**
 * Compare two non-error Excel scalars following Excel rules:
 *  - null equals 0, "", or false depending on the other operand's type
 *  - Strings are compared case-insensitively
 *  - Cross-type ordering: number < string < boolean
 */
export function compareScalars(a: ScalarValue, b: ScalarValue): number {
  if (isFormulaError(a)) throw a
  if (isFormulaError(b)) throw b

  if (a === null && b === null) return 0
  if (a === null) {
    if (typeof b === 'number') return compareNumbers(0, b)
    if (typeof b === 'string') return compareStrings('', b)
    if (typeof b === 'boolean') return compareBooleans(false, b)
    return 0
  }
  if (b === null) {
    if (typeof a === 'number') return compareNumbers(a, 0)
    if (typeof a === 'string') return compareStrings(a, '')
    if (typeof a === 'boolean') return compareBooleans(a, false)
    return 0
  }

  const ta = typeof a
  const tb = typeof b
  if (ta === tb) {
    if (ta === 'number') return compareNumbers(a as number, b as number)
    if (ta === 'string') return compareStrings(a as string, b as string)
    return compareBooleans(a as boolean, b as boolean)
  }

  return typeRank(ta) - typeRank(tb)
}

function typeRank(t: string): number {
  if (t === 'number') return 1
  if (t === 'string') return 2
  return 3 // boolean
}

function compareNumbers(a: number, b: number): number {
  const na = Object.is(a, -0) ? 0 : a
  const nb = Object.is(b, -0) ? 0 : b
  if (na < nb) return -1
  if (na > nb) return 1
  return 0
}

function compareStrings(a: string, b: string): number {
  const la = a.toLowerCase()
  const lb = b.toLowerCase()
  if (la < lb) return -1
  if (la > lb) return 1
  return 0
}

function compareBooleans(a: boolean, b: boolean): number {
  if (a === b) return 0
  return a ? 1 : -1
}

/** Check whether two non-error scalars are equal (with optional Excel wildcard matching on target). */
export function matchesLookupValue(
  cellValue: ScalarValue,
  lookupValue: ScalarValue,
  allowWildcards: boolean
): boolean {
  if (isFormulaError(cellValue) || isFormulaError(lookupValue)) return false
  if (cellValue === null && lookupValue === null) return true
  if (cellValue === null || lookupValue === null) return false

  if (typeof lookupValue === 'string' && typeof cellValue === 'string') {
    if (allowWildcards && hasWildcard(lookupValue)) {
      return wildcardToRegex(lookupValue).test(cellValue)
    }
    return cellValue.toLowerCase() === lookupValue.toLowerCase()
  }
  if (typeof lookupValue === 'number' && typeof cellValue === 'number') {
    return cellValue === lookupValue
  }
  if (typeof lookupValue === 'boolean' && typeof cellValue === 'boolean') {
    return cellValue === lookupValue
  }
  return false
}

/** Convert an Excel wildcard pattern (*, ?, ~ escape) to a case-insensitive RegExp. */
export function wildcardToRegex(pattern: string, anchored = true): RegExp {
  let regexStr = anchored ? '^' : ''
  let i = 0
  while (i < pattern.length) {
    const ch = pattern[i]!
    if (ch === '~' && i + 1 < pattern.length) {
      regexStr += escapeRegexChar(pattern[i + 1]!)
      i += 2
      continue
    }
    if (ch === '*') {
      regexStr += '.*'
    } else if (ch === '?') {
      regexStr += '.'
    } else {
      regexStr += escapeRegexChar(ch)
    }
    i++
  }
  if (anchored) regexStr += '$'
  return new RegExp(regexStr, 'is')
}

export function hasWildcard(pattern: string): boolean {
  return pattern.includes('*') || pattern.includes('?') || pattern.includes('~')
}

function escapeRegexChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Compile an Excel criteria expression (used by SUMIF/COUNTIF/AVERAGEIF/SUMIFS/etc.). */
export function compileCriteria(criteria: ScalarValue): (cellVal: ScalarValue) => boolean {
  if (isFormulaError(criteria)) {
    const code = criteria.code
    return (v) => isFormulaError(v) && v.code === code
  }
  if (criteria === null) {
    return (v) => v === null || v === '' || v === 0
  }
  if (typeof criteria === 'number') {
    return (v) => typeof v === 'number' && v === criteria
  }
  if (typeof criteria === 'boolean') {
    return (v) => typeof v === 'boolean' && v === criteria
  }

  const s = criteria
  if (s === '') {
    return (v) => v === null || v === ''
  }

  // Operator prefix: <>, <=, >=, =, <, >
  const opMatch = /^(<>|<=|>=|=|<|>)(.*)$/s.exec(s)
  if (opMatch) {
    const op = opMatch[1]!
    const rhsRaw = opMatch[2]!
    if (rhsRaw === '') {
      if (op === '=') return (v) => v === null || v === ''
      if (op === '<>') return (v) => v !== null && v !== ''
      return () => false
    }

    const rhsUpper = rhsRaw.toUpperCase()
    const rhsNum = parseExcelNumberString(rhsRaw)
    const rhsBool = rhsUpper === 'TRUE' ? true : rhsUpper === 'FALSE' ? false : null

    if (op === '=' || op === '<>') {
      const negate = op === '<>'
      const regex = hasWildcard(rhsRaw) ? wildcardToRegex(rhsRaw) : null
      return (v) => {
        let eq = false
        if (isFormulaError(v)) {
          eq = false
        } else if (rhsNum !== null && typeof v === 'number') {
          eq = v === rhsNum
        } else if (rhsBool !== null && typeof v === 'boolean') {
          eq = v === rhsBool
        } else if (typeof v === 'string') {
          eq = regex ? regex.test(v) : v.toLowerCase() === rhsRaw.toLowerCase()
        } else if (typeof v === 'number' && regex) {
          eq = regex.test(String(v))
        }
        return negate ? !eq : eq
      }
    }

    // Inequality: <, <=, >, >=
    return (v) => {
      if (v === null || isFormulaError(v)) return false
      if (rhsNum !== null) {
        if (typeof v !== 'number') return false
        if (op === '<') return v < rhsNum
        if (op === '<=') return v <= rhsNum
        if (op === '>') return v > rhsNum
        return v >= rhsNum
      }
      if (typeof v === 'string') {
        const cmp = compareStrings(v, rhsRaw)
        if (op === '<') return cmp < 0
        if (op === '<=') return cmp <= 0
        if (op === '>') return cmp > 0
        return cmp >= 0
      }
      return false
    }
  }

  // Plain string criteria: match numeric strings against numbers, booleans against booleans, or wildcards/case-insensitive string.
  const asNum = parseExcelNumberString(s)
  const upper = s.toUpperCase()
  const asBool = upper === 'TRUE' ? true : upper === 'FALSE' ? false : null
  const regex = hasWildcard(s) ? wildcardToRegex(s) : null

  return (v) => {
    if (isFormulaError(v) || v === null) return false
    if (asNum !== null && typeof v === 'number') return v === asNum
    if (asBool !== null && typeof v === 'boolean') return v === asBool
    if (typeof v === 'string') {
      return regex ? regex.test(v) : v.toLowerCase() === s.toLowerCase()
    }
    return false
  }
}

/** Extract a 2D matrix from a reference, array, or scalar EvalValue. */
export function evalValueToMatrix(val: EvalValue, ctx: EvalContext): ScalarValue[][] {
  if (isOmittedValue(val)) return [[null]]
  if (isRefValue(val)) {
    if (val.areas.length !== 1) throw makeError(FORMULA_ERRORS.VALUE)
    return ctx.resolveAreaToMatrix(val.areas[0]!)
  }
  if (isArrayValue(val)) {
    return val.rows.map((r) => [...r])
  }
  return [[val]]
}

/**
 * Iterate over numeric values in function arguments following Excel's aggregate rules:
 * - Inside references/arrays: only actual numbers are counted (strings/booleans/blanks ignored), errors propagate!
 * - Direct scalar arguments: numbers, booleans, and numeric strings are coerced to numbers; errors propagate!
 */
export function collectNumericArgs(
  args: readonly EvalValue[],
  ctx: EvalContext
): number[] {
  const nums: number[] = []
  for (const arg of args) {
    if (isOmittedValue(arg)) continue
    if (isRefValue(arg)) {
      for (const area of arg.areas) {
        const matrix = ctx.resolveAreaToMatrix(area)
        for (const row of matrix) {
          for (const cell of row) {
            if (isFormulaError(cell)) throw cell
            if (typeof cell === 'number') nums.push(cell)
          }
        }
      }
    } else if (isArrayValue(arg)) {
      for (const row of arg.rows) {
        for (const cell of row) {
          if (isFormulaError(cell)) throw cell
          if (typeof cell === 'number') nums.push(cell)
        }
      }
    } else {
      if (isFormulaError(arg)) throw arg
      if (arg === null) continue
      nums.push(toNumber(arg))
    }
  }
  return nums
}

/** Flatten all cells from refs/arrays/scalars into a flat list of scalars. */
export function flattenEvalArgs(args: readonly EvalValue[], ctx: EvalContext): ScalarValue[] {
  const out: ScalarValue[] = []
  for (const arg of args) {
    if (isOmittedValue(arg)) continue
    if (isRefValue(arg)) {
      for (const area of arg.areas) {
        const matrix = ctx.resolveAreaToMatrix(area)
        for (const row of matrix) {
          for (const cell of row) out.push(cell)
        }
      }
    } else if (isArrayValue(arg)) {
      for (const row of arg.rows) {
        for (const cell of row) out.push(cell)
      }
    } else {
      out.push(arg)
    }
  }
  return out
}

/** Extract single RangeArea if the EvalValue is a 1-area reference, else null. */
export function asSingleArea(val: EvalValue): RangeArea | null {
  if (isRefValue(val) && val.areas.length === 1) {
    return val.areas[0]!
  }
  return null
}

/** Helper to check if a number is finite; throws #NUM! otherwise. */
export function checkFiniteNumber(n: number): number {
  if (Number.isNaN(n)) throw makeError(FORMULA_ERRORS.NUM)
  if (!Number.isFinite(n)) throw makeError(FORMULA_ERRORS.NUM)
  return Object.is(n, -0) ? 0 : n
}

/** Return the days in a given (year, month 1..12). */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/** Convert serial to integer day serial (floor) and validate >= 0. */
export function getDatePartsFromSerial(serial: number): ReturnType<typeof excelSerialToDateParts> {
  if (!Number.isFinite(serial) || serial < 0) {
    throw makeError(FORMULA_ERRORS.NUM)
  }
  return excelSerialToDateParts(serial, false)
}

export function propagateIfError(val: ScalarValue): asserts val is Exclude<ScalarValue, FormulaError> {
  if (isFormulaError(val)) throw val
}
