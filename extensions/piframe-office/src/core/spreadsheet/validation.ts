/**
 * Pure Excel Data Validation engine: rule lookup, dropdown list resolution,
 * cell input & value validation across all 8 Excel types & 8 operators,
 * invalid-cell audit, and human-readable default messages.
 */

import type {
  SpreadsheetCellValue,
  SpreadsheetDataValidationErrorStyle,
  SpreadsheetDataValidationOperator,
  SpreadsheetDataValidationRule,
  SpreadsheetSheetData,
  SpreadsheetWorkbookData
} from '@shared/types'
import { ERROR_CODE_RE, isArrayValue, isFormulaError, isRefValue } from './formula-types'
import { evaluateWorkbookExpression, formatCellDisplay } from './formulas'
import { datePartsToExcelSerial } from './numfmt'
import {
  EXCEL_MAX_COL,
  EXCEL_MAX_ROW,
  formatCellRef,
  parseCellRef,
  shiftRelativeCellRefs
} from './refs'

export interface ValidationListOption {
  value: string
  label: string
  rawValue?: SpreadsheetCellValue
}

export interface ResolvedValidationList {
  options: ValidationListOption[]
  isRange: boolean
  error?: string
  unresolvedName?: boolean
}

export interface DataValidationResult {
  valid: boolean
  rule?: SpreadsheetDataValidationRule
  errorStyle?: SpreadsheetDataValidationErrorStyle
  errorTitle?: string
  errorMessage?: string
  defaultMessage?: string
  skippedReason?: 'unresolved-name'
}

export interface InvalidCellEntry {
  row: number
  col: number
  address: string
  message: string
  rule: SpreadsheetDataValidationRule
}

const MAX_LIST_CELLS = 10_000
const TIME_EPSILON = 1e-9
const NUMERIC_INPUT_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const TIME_24_RE = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/
const TIME_12_RE = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*(AM|PM)$/i

/**
 * Whether `formula1` is a single OOXML quoted literal CSV list (e.g. `"Open,In Progress,Done"`).
 * Rejects compound expressions like `"A"&"B"` where quotes close before the end.
 */
export function isLiteralListFormula(formula1: string | undefined): boolean {
  if (!formula1) return false
  const trimmed = formula1.trim()
  if (trimmed.length < 2 || !trimmed.startsWith('"') || !trimmed.endsWith('"')) {
    return false
  }
  let i = 1
  while (i < trimmed.length - 1) {
    if (trimmed[i] === '"') {
      if (trimmed[i + 1] === '"' && i + 1 < trimmed.length - 1) {
        i += 2
        continue
      }
      return false
    }
    i++
  }
  return true
}

/** Parse a quoted OOXML literal CSV list formula into individual option strings. */
export function parseLiteralListFormula(formula1: string): string[] {
  const trimmed = formula1.trim()
  const inner = isLiteralListFormula(trimmed)
    ? trimmed.slice(1, -1).replaceAll('""', '"')
    : trimmed
  if (inner.length === 0) return []
  return inner.split(',')
}

/** Encode an array of option strings into a quoted OOXML literal CSV list formula. */
export function encodeLiteralListFormula(items: readonly string[]): string {
  return `"${items.map((item) => item.replaceAll('"', '""')).join(',')}"`
}

/** Look up the active validation rule covering `(row, col)` on `sheet` (last matching rule wins). */
export function getCellDataValidation(
  sheet: SpreadsheetSheetData,
  row: number,
  col: number
): SpreadsheetDataValidationRule | undefined {
  const rules = sheet.dataValidations
  if (!rules || rules.length === 0) return undefined
  for (let i = rules.length - 1; i >= 0; i--) {
    const rule = rules[i]!
    for (const r of rule.ranges) {
      if (row >= r.startRow && row <= r.endRow && col >= r.startCol && col <= r.endCol) {
        return rule
      }
    }
  }
  return undefined
}

function shiftRuleFormulaForCell(
  rule: SpreadsheetDataValidationRule,
  expr: string,
  row: number,
  col: number
): string {
  const anchor = rule.ranges[0]
  if (!anchor) return expr
  const rowDelta = row - anchor.startRow
  const colDelta = col - anchor.startCol
  if (rowDelta === 0 && colDelta === 0) return expr
  if (isLiteralListFormula(expr)) return expr
  return shiftRelativeCellRefs(`=${expr}`, rowDelta, colDelta).slice(1)
}

/** Resolve dropdown list options for a `list` validation rule at `(sheetIndex, row, col)`. */
export function resolveValidationListOptions(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  row: number,
  col: number,
  rule: SpreadsheetDataValidationRule
): ResolvedValidationList {
  if (rule.type !== 'list' || !rule.formula1?.trim()) {
    return { options: [], isRange: false }
  }

  const raw = rule.formula1.trim()
  if (isLiteralListFormula(raw)) {
    const items = parseLiteralListFormula(raw)
    return {
      options: items.map((v) => ({ value: v, label: v })),
      isRange: false
    }
  }

  const shifted = shiftRuleFormulaForCell(rule, raw, row, col)
  const evaluated = evaluateWorkbookExpression(wb, sheetIndex, row, col, shifted)
  if (evaluated.errorCode) {
    return {
      options: [],
      isRange: true,
      error: evaluated.errorCode,
      unresolvedName: evaluated.errorCode === '#NAME?'
    }
  }

  const ev = evaluated.evalValue
  if (ev && isRefValue(ev)) {
    const area = ev.areas[0]
    if (!area) return { options: [], isRange: true }
    const targetSheet = wb.sheets[area.sheetIdx]
    if (!targetSheet) return { options: [], isRange: true, error: '#REF!' }
    const bounds = evaluated.sheetBounds[area.sheetIdx] ?? { maxRow: 0, maxCol: 0 }

    const isOpenRow = area.fromRow === null || area.toRow === null || area.toRow >= EXCEL_MAX_ROW
    const isOpenCol = area.fromCol === null || area.toCol === null || area.toCol >= EXCEL_MAX_COL

    const fromRow = area.fromRow ?? 0
    const toRow = isOpenRow
      ? Math.min(area.toRow ?? bounds.maxRow, bounds.maxRow)
      : area.toRow!
    const fromCol = area.fromCol ?? 0
    const toCol = isOpenCol
      ? Math.min(area.toCol ?? bounds.maxCol, bounds.maxCol)
      : area.toCol!

    const rowSpan = toRow - fromRow + 1
    const colSpan = toCol - fromCol + 1
    if (rowSpan <= 0 || colSpan <= 0) {
      return { options: [], isRange: true }
    }
    if (rowSpan > 1 && colSpan > 1) {
      return {
        options: [],
        isRange: true,
        error: 'List source must be a single row or column.'
      }
    }

    const total = rowSpan * colSpan
    const limit = Math.min(total, MAX_LIST_CELLS)
    const options: ValidationListOption[] = []
    let count = 0
    for (let r = fromRow; r <= toRow && count < limit; r++) {
      for (let c = fromCol; c <= toCol && count < limit; c++) {
        count++
        const cell = targetSheet.cells[formatCellRef(r, c)]
        const display = cell
          ? cell.display !== undefined
            ? cell.display
            : formatCellDisplay(cell.value, cell.style?.numFmt)
          : ''
        if (display === '') {
          if (rule.allowBlank || isOpenRow || isOpenCol) continue
          continue
        }
        options.push({
          value: display,
          label: display,
          rawValue: cell?.value
        })
      }
    }
    return { options, isRange: true }
  }

  if (ev && isArrayValue(ev)) {
    const rowCount = ev.rows.length
    const colCount = ev.rows[0]?.length ?? 0
    if (rowCount > 1 && colCount > 1) {
      return {
        options: [],
        isRange: true,
        error: 'List source must be a single row or column.'
      }
    }
    const options: ValidationListOption[] = []
    for (const arrRow of ev.rows) {
      for (const item of arrRow) {
        if (item === null || isFormulaError(item)) continue
        const str = formatCellDisplay(item)
        if (str === '') continue
        options.push({ value: str, label: str, rawValue: item })
      }
    }
    return { options, isRange: true }
  }

  if (typeof evaluated.scalar === 'string' && evaluated.scalar.length > 0) {
    const items = evaluated.scalar.split(',')
    return {
      options: items.map((v) => ({ value: v, label: v })),
      isRange: true
    }
  }

  return { options: [], isRange: true }
}

function parseRawLiteral(rawInput: string): SpreadsheetCellValue {
  const trimmed = rawInput.trim()
  const lower = trimmed.toLowerCase()
  if (lower === 'true') return true
  if (lower === 'false') return false
  if (NUMERIC_INPUT_RE.test(trimmed)) {
    const n = Number(trimmed)
    if (Number.isFinite(n)) return Object.is(n, -0) ? 0 : n
  }
  return rawInput
}

function parseDateValue(value: SpreadsheetCellValue | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (NUMERIC_INPUT_RE.test(trimmed)) {
      const n = Number(trimmed)
      return Number.isFinite(n) ? n : null
    }
    const m = ISO_DATE_ONLY_RE.exec(trimmed)
    if (m) {
      const y = Number(m[1])
      const mo = Number(m[2])
      const d = Number(m[3])
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return datePartsToExcelSerial(y, mo, d)
      }
    }
  }
  return null
}

function parseTimeValue(value: SpreadsheetCellValue | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value < 0) return null
    return value >= 1 ? value % 1 : value
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (NUMERIC_INPUT_RE.test(trimmed)) {
      const n = Number(trimmed)
      if (!Number.isFinite(n) || n < 0) return null
      return n >= 1 ? n % 1 : n
    }
    const m12 = TIME_12_RE.exec(trimmed)
    if (m12) {
      let h = Number(m12[1])
      const min = Number(m12[2])
      const sec = m12[3] !== undefined ? Number(m12[3]) : 0
      const ampm = m12[5]!.toUpperCase()
      if (h < 1 || h > 12 || min > 59 || sec > 59) return null
      if (ampm === 'AM') {
        if (h === 12) h = 0
      } else if (h !== 12) {
        h += 12
      }
      return (h * 3600 + min * 60 + sec) / 86_400
    }
    const m24 = TIME_24_RE.exec(trimmed)
    if (m24) {
      const h = Number(m24[1])
      const min = Number(m24[2])
      const sec = m24[3] !== undefined ? Number(m24[3]) : 0
      if (h > 23 || min > 59 || sec > 59) return null
      return (h * 3600 + min * 60 + sec) / 86_400
    }
  }
  return null
}

function parseNumericValue(value: SpreadsheetCellValue | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (NUMERIC_INPUT_RE.test(trimmed)) {
      const n = Number(trimmed)
      return Number.isFinite(n) ? n : null
    }
  }
  return null
}

function compareWithOperator(
  candidate: number,
  operator: SpreadsheetDataValidationOperator,
  b1: number,
  b2: number | null,
  eps = 0
): boolean {
  switch (operator) {
    case 'between': {
      if (b2 === null) return false
      const lo = Math.min(b1, b2)
      const hi = Math.max(b1, b2)
      return candidate >= lo - eps && candidate <= hi + eps
    }
    case 'notBetween': {
      if (b2 === null) return false
      const lo = Math.min(b1, b2)
      const hi = Math.max(b1, b2)
      return candidate < lo - eps || candidate > hi + eps
    }
    case 'equal':
      return Math.abs(candidate - b1) <= eps
    case 'notEqual':
      return Math.abs(candidate - b1) > eps
    case 'greaterThan':
      return candidate > b1 + eps
    case 'lessThan':
      return candidate < b1 - eps
    case 'greaterThanOrEqual':
      return candidate >= b1 - eps
    case 'lessThanOrEqual':
      return candidate <= b1 + eps
  }
}

function evaluateBound(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  row: number,
  col: number,
  rule: SpreadsheetDataValidationRule,
  formula: string | undefined,
  kind: 'number' | 'date' | 'time'
): { value: number | null; unresolvedName?: boolean } {
  if (!formula || !formula.trim()) return { value: null }
  const trimmed = formula.trim()

  // Direct literal shortcuts for ISO date / time strings before invoking formula parser.
  if (kind === 'date' && ISO_DATE_ONLY_RE.test(trimmed)) {
    return { value: parseDateValue(trimmed) }
  }
  if (kind === 'time' && (TIME_24_RE.test(trimmed) || TIME_12_RE.test(trimmed))) {
    return { value: parseTimeValue(trimmed) }
  }

  const shifted = shiftRuleFormulaForCell(rule, trimmed, row, col)
  const evaluated = evaluateWorkbookExpression(wb, sheetIndex, row, col, shifted)
  if (evaluated.errorCode === '#NAME?') {
    return { value: null, unresolvedName: true }
  }
  if (evaluated.errorCode) {
    return { value: null }
  }

  if (kind === 'date') return { value: parseDateValue(evaluated.scalar) }
  if (kind === 'time') return { value: parseTimeValue(evaluated.scalar) }
  return { value: parseNumericValue(evaluated.scalar) }
}

/** Generate a clear human-readable fallback message describing a rule when `rule.error` is unset. */
export function formatValidationDefaultMessage(
  rule: SpreadsheetDataValidationRule,
  resolvedList?: ResolvedValidationList
): string {
  const op = rule.operator ?? 'between'
  const opText: Record<SpreadsheetDataValidationOperator, string> = {
    between: `between ${rule.formula1 ?? ''} and ${rule.formula2 ?? ''}`,
    notBetween: `not between ${rule.formula1 ?? ''} and ${rule.formula2 ?? ''}`,
    equal: `equal to ${rule.formula1 ?? ''}`,
    notEqual: `not equal to ${rule.formula1 ?? ''}`,
    greaterThan: `greater than ${rule.formula1 ?? ''}`,
    lessThan: `less than ${rule.formula1 ?? ''}`,
    greaterThanOrEqual: `greater than or equal to ${rule.formula1 ?? ''}`,
    lessThanOrEqual: `less than or equal to ${rule.formula1 ?? ''}`
  }

  switch (rule.type) {
    case 'list': {
      const sample = resolvedList?.options.slice(0, 6).map((o) => o.value) ?? []
      if (sample.length > 0) {
        const suffix = (resolvedList?.options.length ?? 0) > 6 ? ', …' : ''
        return `Value must be one of the allowed list items (${sample.join(', ')}${suffix}).`
      }
      return 'Value must match an item from the allowed dropdown list.'
    }
    case 'whole':
      return `Value must be a whole number ${opText[op]}.`
    case 'decimal':
      return `Value must be a decimal number ${opText[op]}.`
    case 'date':
      return `Value must be a valid date ${opText[op]}.`
    case 'time':
      return `Value must be a valid time ${opText[op]}.`
    case 'textLength':
      return `Text length must be ${opText[op]} characters.`
    case 'custom':
      return `Value does not satisfy validation formula (${rule.formula1 ?? ''}).`
    default:
      return 'This value does not match the data validation restrictions defined for this cell.'
  }
}

function makeFailure(
  rule: SpreadsheetDataValidationRule,
  resolvedList?: ResolvedValidationList
): DataValidationResult {
  const defaultMessage = formatValidationDefaultMessage(rule, resolvedList)
  return {
    valid: false,
    rule,
    errorStyle: rule.errorStyle ?? 'stop',
    errorTitle: rule.errorTitle?.trim() || 'Invalid Value',
    errorMessage: rule.error?.trim() || defaultMessage,
    defaultMessage
  }
}

function validateResolvedCandidate(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  row: number,
  col: number,
  rule: SpreadsheetDataValidationRule,
  candidateValue: SpreadsheetCellValue | undefined,
  candidateDisplay: string
): DataValidationResult {
  if (rule.type === 'any') {
    return { valid: true, rule }
  }

  const isBlank =
    candidateValue === undefined ||
    candidateValue === null ||
    candidateValue === '' ||
    (typeof candidateValue === 'string' && candidateDisplay === '')
  if (isBlank) {
    return rule.allowBlank ? { valid: true, rule } : makeFailure(rule)
  }

  // If the candidate itself is an Excel error code (e.g. from a formula in the cell), fail non-custom rules.
  const isCandidateError =
    typeof candidateValue === 'string' && ERROR_CODE_RE.test(candidateValue)

  if (rule.type === 'list') {
    const resolved = resolveValidationListOptions(wb, sheetIndex, row, col, rule)
    if (resolved.unresolvedName) {
      return { valid: true, rule, skippedReason: 'unresolved-name' }
    }
    if (isCandidateError) return makeFailure(rule, resolved)
    const candidateLower = candidateDisplay.toLowerCase()
    const candidateNum = parseNumericValue(candidateValue)
    const matched = resolved.options.some((opt) => {
      if (opt.value.toLowerCase() === candidateLower) return true
      if (candidateNum !== null) {
        const optNum =
          opt.rawValue !== undefined
            ? parseNumericValue(opt.rawValue)
            : parseNumericValue(opt.value)
        if (optNum !== null && optNum === candidateNum) return true
      }
      return false
    })
    return matched ? { valid: true, rule } : makeFailure(rule, resolved)
  }

  if (rule.type === 'custom') {
    if (!rule.formula1?.trim()) return { valid: true, rule }
    const shifted = shiftRuleFormulaForCell(rule, rule.formula1.trim(), row, col)
    const evaluated = evaluateWorkbookExpression(wb, sheetIndex, row, col, shifted, {
      sheetIdx: sheetIndex,
      row,
      col,
      value: candidateValue ?? null
    })
    if (evaluated.errorCode === '#NAME?') {
      return { valid: true, rule, skippedReason: 'unresolved-name' }
    }
    if (evaluated.errorCode) {
      return makeFailure(rule)
    }
    const sc = evaluated.scalar
    const passed = sc === true || (typeof sc === 'number' && Number.isFinite(sc) && sc !== 0)
    return passed ? { valid: true, rule } : makeFailure(rule)
  }

  const operator: SpreadsheetDataValidationOperator = rule.operator ?? 'between'
  const needsSecond = operator === 'between' || operator === 'notBetween'
  const boundKind: 'number' | 'date' | 'time' =
    rule.type === 'date' ? 'date' : rule.type === 'time' ? 'time' : 'number'

  const b1 = evaluateBound(wb, sheetIndex, row, col, rule, rule.formula1, boundKind)
  if (b1.unresolvedName) return { valid: true, rule, skippedReason: 'unresolved-name' }
  const b2 = needsSecond
    ? evaluateBound(wb, sheetIndex, row, col, rule, rule.formula2, boundKind)
    : { value: null }
  if (b2.unresolvedName) return { valid: true, rule, skippedReason: 'unresolved-name' }

  if (isCandidateError) return makeFailure(rule)
  if (b1.value === null || (needsSecond && b2.value === null)) {
    return makeFailure(rule)
  }

  if (rule.type === 'whole' || rule.type === 'decimal') {
    if (typeof candidateValue === 'boolean') return makeFailure(rule)
    const num = parseNumericValue(candidateValue)
    if (num === null) return makeFailure(rule)
    if (rule.type === 'whole' && !Number.isInteger(num)) return makeFailure(rule)
    return compareWithOperator(num, operator, b1.value, b2.value)
      ? { valid: true, rule }
      : makeFailure(rule)
  }

  if (rule.type === 'date') {
    if (typeof candidateValue === 'boolean') return makeFailure(rule)
    const d = parseDateValue(candidateValue)
    if (d === null) return makeFailure(rule)
    return compareWithOperator(d, operator, b1.value, b2.value)
      ? { valid: true, rule }
      : makeFailure(rule)
  }

  if (rule.type === 'time') {
    if (typeof candidateValue === 'boolean') return makeFailure(rule)
    const t = parseTimeValue(candidateValue)
    if (t === null) return makeFailure(rule)
    return compareWithOperator(t, operator, b1.value, b2.value, TIME_EPSILON)
      ? { valid: true, rule }
      : makeFailure(rule)
  }

  if (rule.type === 'textLength') {
    const len = candidateDisplay.length
    return compareWithOperator(len, operator, b1.value, b2.value)
      ? { valid: true, rule }
      : makeFailure(rule)
  }

  return { valid: true, rule }
}

/** Validate raw user text/formula input for `(sheetIndex, row, col)` before committing. */
export function validateCellInput(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  row: number,
  col: number,
  rawInput: string
): DataValidationResult {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return { valid: true }
  const rule = getCellDataValidation(sheet, row, col)
  if (!rule || rule.type === 'any') return { valid: true, rule }

  if (rawInput === '') {
    return rule.allowBlank ? { valid: true, rule } : makeFailure(rule)
  }

  const existingStyle = sheet.cells[formatCellRef(row, col)]?.style
  if (rawInput.startsWith('=')) {
    const evaluated = evaluateWorkbookExpression(wb, sheetIndex, row, col, rawInput.slice(1))
    const val = evaluated.scalar
    const display = formatCellDisplay(val, existingStyle?.numFmt)
    return validateResolvedCandidate(wb, sheetIndex, row, col, rule, val, display)
  }

  const parsed = parseRawLiteral(rawInput)
  const display =
    typeof parsed === 'string' ? rawInput : formatCellDisplay(parsed, existingStyle?.numFmt)
  return validateResolvedCandidate(wb, sheetIndex, row, col, rule, parsed, display)
}

/** Validate an already-stored/evaluated cell value at `(sheetIndex, row, col)`. */
export function validateCellValue(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  row: number,
  col: number,
  value: SpreadsheetCellValue | undefined,
  display?: string
): DataValidationResult {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return { valid: true }
  const rule = getCellDataValidation(sheet, row, col)
  if (!rule || rule.type === 'any') return { valid: true, rule }

  const existingStyle = sheet.cells[formatCellRef(row, col)]?.style
  const resolvedDisplay =
    display !== undefined
      ? display
      : value === undefined || value === null
        ? ''
        : formatCellDisplay(value, existingStyle?.numFmt)
  return validateResolvedCandidate(wb, sheetIndex, row, col, rule, value, resolvedDisplay)
}

/**
 * Scan populated cells on `sheetIndex` and return all non-blank cells that fail their
 * Data Validation rule (matching Excel's "Circle Invalid Data" semantics).
 */
export function findInvalidCells(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number
): InvalidCellEntry[] {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet || !sheet.dataValidations || sheet.dataValidations.length === 0) {
    return []
  }

  const invalid: InvalidCellEntry[] = []
  for (const [address, cell] of Object.entries(sheet.cells)) {
    const hasValue =
      cell.value !== undefined && cell.value !== null && cell.value !== ''
    const hasDisplay = cell.display !== undefined && cell.display !== ''
    if (!hasValue && !hasDisplay) continue

    const coord = parseCellRef(address)
    if (!coord) continue
    const rule = getCellDataValidation(sheet, coord.row, coord.col)
    if (!rule || rule.type === 'any') continue

    const res = validateCellValue(wb, sheetIndex, coord.row, coord.col, cell.value, cell.display)
    if (!res.valid) {
      invalid.push({
        row: coord.row,
        col: coord.col,
        address,
        message: res.errorMessage ?? res.defaultMessage ?? 'Invalid value',
        rule
      })
    }
  }

  invalid.sort((a, b) => (a.row !== b.row ? a.row - b.row : a.col - b.col))
  return invalid
}
