/**
 * Native zero-dependency Excel formula evaluation and cell display formatting.
 * Supports multi-sheet cell/range references, cycle detection (#CYCLE!),
 * standard Excel functions & error propagation, and Excel number/date formats.
 */

import type {
  SpreadsheetCellData,
  SpreadsheetCellValue,
  SpreadsheetDefinedName,
  SpreadsheetSheetData,
  SpreadsheetWorkbookData
} from '@shared/types'
import {
  evaluateFormulaAst,
  evaluateFormulaAstRaw,
  evaluateFormulaAstValue
} from './formula-eval'
import { parseFormula } from './formula-parser'
import {
  CycleDetectedError,
  ERROR_CODE_RE,
  type EvalValue,
  FORMULA_ERRORS,
  type FormulaErrorCode,
  type ScalarValue,
  type SheetBounds,
  isFormulaError,
  makeError
} from './formula-types'
import {
  type NumberFormatOptions,
  datePartsToExcelSerial,
  formatExcelValue,
  isExcelDateFormat
} from './numfmt'
import { formatCellRef, parseCellRef } from './refs'
import {
  evaluateSheetFilterHiddenRows,
  findTableByName,
  getTableSections,
  resolveStructuredRefToRange
} from './tables'

export const CYCLE_ERROR_CODE = FORMULA_ERRORS.CYCLE
export type { NumberFormatOptions }

const MAX_EVAL_DEPTH = 256
const MAX_RANGE_CELLS = 50_000
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?/

/** Format a cell's raw value into display text using an optional Excel number format string. */
export function formatCellDisplay(
  value: SpreadsheetCellValue | undefined,
  numFmt?: string,
  options?: NumberFormatOptions
): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'string') {
    if (ERROR_CODE_RE.test(value)) return value
    const fmt = numFmt?.trim()
    if (fmt && fmt.toLowerCase() !== 'general') {
      if (isExcelDateFormat(fmt)) {
        const isoMatch = ISO_DATE_RE.exec(value.trim())
        if (isoMatch) {
          const year = Number(isoMatch[1])
          const month = Number(isoMatch[2])
          const day = Number(isoMatch[3])
          if (fmt.toLowerCase() === 'yyyy-mm-dd') {
            return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`
          }
          const hours = isoMatch[4] !== undefined ? Number(isoMatch[4]) : 0
          const minutes = isoMatch[5] !== undefined ? Number(isoMatch[5]) : 0
          const seconds = isoMatch[6] !== undefined ? Number(isoMatch[6]) : 0
          const serial = datePartsToExcelSerial(
            year,
            month,
            day,
            hours,
            minutes,
            seconds,
            options?.date1904 ?? false
          )
          if (serial !== null) {
            return formatWithEngine(fmt, serial, value, options)
          }
        }
      }
      return formatWithEngine(fmt, value, value, options)
    }
    return value
  }
  if (!Number.isFinite(value)) return String(value)
  const normalized = Object.is(value, -0) ? 0 : value
  const fmt = numFmt?.trim()
  if (!fmt || fmt.toLowerCase() === 'general') {
    return String(normalized)
  }
  return formatWithEngine(fmt, normalized, String(normalized), options)
}

interface WorkbookEvalRuntime {
  sheetBounds: SheetBounds[]
  evaluateFormulaCell: (
    sheetIdx: number,
    row: number,
    col: number,
    address: string,
    formula: string,
    depth: number
  ) => SpreadsheetCellValue
  evaluateRawExpression: (
    sheetIdx: number,
    row: number,
    col: number,
    expressionWithoutEquals: string
  ) => { value: EvalValue; scalar: ScalarValue }
}

function createWorkbookEvalRuntime(
  workbook: SpreadsheetWorkbookData,
  cellOverride?: FormulaCellOverride
): WorkbookEvalRuntime {
  const sheetByNameLower = new Map<string, number>()
  const sheetBounds: SheetBounds[] = []
  const hiddenRowSets: Array<Set<number> | null> = []

  for (let i = 0; i < workbook.sheets.length; i++) {
    const sheet = workbook.sheets[i]!
    sheetByNameLower.set(sheet.name.toLowerCase(), i)
    sheetBounds.push(computeSheetBounds(sheet))
    hiddenRowSets.push(
      sheet.hiddenRows && sheet.hiddenRows.length > 0 ? new Set(sheet.hiddenRows) : null
    )
  }

  // Index defined names by scope for O(1) lookup (case-insensitive).
  const workbookDefinedNames = new Map<string, SpreadsheetDefinedName>()
  const sheetDefinedNames = new Map<number, Map<string, SpreadsheetDefinedName>>()
  if (workbook.definedNames) {
    for (const dn of workbook.definedNames) {
      const lower = dn.name.toLowerCase()
      if (dn.localSheetId !== undefined) {
        let map = sheetDefinedNames.get(dn.localSheetId)
        if (!map) {
          map = new Map<string, SpreadsheetDefinedName>()
          sheetDefinedNames.set(dn.localSheetId, map)
        }
        map.set(lower, dn)
      } else {
        workbookDefinedNames.set(lower, dn)
      }
    }
  }

  const evaluated = new Map<string, SpreadsheetCellValue>()
  const visiting = new Set<string>()
  const visitingNames = new Set<string>()
  const areaMatrixCache = cellOverride ? undefined : new Map<string, ScalarValue[][]>()

  function cellKey(sheetIdx: number, address: string): string {
    return `${sheetIdx}!${address}`
  }

  function resolveSheetIndex(sheetName: string | undefined, fallbackIdx: number): number {
    if (sheetName === undefined) return fallbackIdx
    const found = sheetByNameLower.get(sheetName.toLowerCase())
    return found !== undefined ? found : -1
  }

  const filterHiddenRowSets = workbook.sheets.map((sheet) =>
    evaluateSheetFilterHiddenRows(sheet)
  )

  function isRowHidden(sheetIdx: number, row: number, includeManualHidden: boolean): boolean {
    const set = hiddenRowSets[sheetIdx]
    if (!set || !set.has(row)) return false
    if (includeManualHidden) return true
    return filterHiddenRowSets[sheetIdx]?.has(row) ?? false
  }

  function resolveStructuredRef(
    callerSheetIdx: number,
    callerRow: number,
    callerCol: number,
    tableName: string | undefined,
    spec: string
  ): EvalValue {
    const resolved = resolveStructuredRefToRange(
      workbook,
      tableName,
      spec,
      callerSheetIdx,
      callerRow,
      callerCol
    )
    if ('error' in resolved) {
      throw makeError(resolved.error)
    }
    return {
      kind: 'ref',
      areas: [
        {
          sheetIdx: resolved.sheetIndex,
          fromRow: resolved.range.startRow,
          fromCol: resolved.range.startCol,
          toRow: resolved.range.endRow,
          toCol: resolved.range.endCol
        }
      ]
    }
  }

  function getCellFormula(sheetIdx: number, row: number, col: number): string | undefined {
    const sheet = workbook.sheets[sheetIdx]
    if (!sheet || row < 0 || col < 0) return undefined
    const cell = sheet.cells[formatCellRef(row, col)]
    return cell?.formula && cell.formula.startsWith('=') ? cell.formula : undefined
  }

  function resolveDefinedName(
    callerSheetIdx: number,
    callerRow: number,
    callerCol: number,
    name: string,
    sheetName: string | undefined,
    depth: number
  ): EvalValue {
    const lower = name.toLowerCase()
    let matched: SpreadsheetDefinedName | undefined

    if (sheetName !== undefined) {
      const targetIdx = resolveSheetIndex(sheetName, callerSheetIdx)
      if (targetIdx < 0) throw makeError(FORMULA_ERRORS.REF)
      matched = sheetDefinedNames.get(targetIdx)?.get(lower)
      if (!matched) throw makeError(FORMULA_ERRORS.NAME)
    } else {
      matched = sheetDefinedNames.get(callerSheetIdx)?.get(lower) ?? workbookDefinedNames.get(lower)
      if (!matched) {
        // Excel allows bare TableName (e.g. =ROWS(Sales)) to resolve to TableName[#Data]
        const foundTable = findTableByName(workbook, name)
        if (foundTable) {
          const sections = getTableSections(foundTable.table)
          if (!sections.dataRange) throw makeError(FORMULA_ERRORS.REF)
          return {
            kind: 'ref',
            areas: [
              {
                sheetIdx: foundTable.sheetIndex,
                fromRow: sections.dataRange.startRow,
                fromCol: sections.dataRange.startCol,
                toRow: sections.dataRange.endRow,
                toCol: sections.dataRange.endCol
              }
            ]
          }
        }
        throw makeError(FORMULA_ERRORS.NAME)
      }
    }

    const scopeKey = `${matched.localSheetId ?? 'wb'}:${lower}`
    if (visitingNames.has(scopeKey) || depth >= MAX_EVAL_DEPTH) {
      throw new CycleDetectedError(scopeKey)
    }

    const expr = matched.formula.trim().replace(/^=/, '').trim()
    if (!expr) {
      throw makeError(FORMULA_ERRORS.VALUE)
    }

    const evalSheetIdx = matched.localSheetId !== undefined ? matched.localSheetId : callerSheetIdx
    visitingNames.add(scopeKey)
    try {
      const ast = parseFormula(expr)
      return evaluateFormulaAstRaw(ast, {
        sheetIdx: evalSheetIdx,
        row: callerRow,
        col: callerCol,
        depth: depth + 1,
        maxRangeCells: MAX_RANGE_CELLS,
        resolveSheetIndex: (sn) => resolveSheetIndex(sn, evalSheetIdx),
        getSheetBounds: (idx) => sheetBounds[idx] ?? { maxRow: 0, maxCol: 0 },
        resolveCell: (sIdx, r, c) => resolveCellForFormula(sIdx, r, c, depth + 2),
        resolveDefinedName: (n, sn) =>
          resolveDefinedName(evalSheetIdx, callerRow, callerCol, n, sn, depth + 1),
        resolveStructuredRef: (tn, sp) =>
          resolveStructuredRef(evalSheetIdx, callerRow, callerCol, tn, sp),
        isRowHidden,
        getCellFormula,
        areaMatrixCache
      })
    } finally {
      visitingNames.delete(scopeKey)
    }
  }

  function resolveCellForFormula(
    sheetIdx: number,
    row: number,
    col: number,
    depth: number
  ): ScalarValue {
    if (
      cellOverride &&
      sheetIdx === cellOverride.sheetIdx &&
      row === cellOverride.row &&
      col === cellOverride.col
    ) {
      return toScalarValue(cellOverride.value)
    }
    const sheet = workbook.sheets[sheetIdx]
    if (!sheet || row < 0 || col < 0) return makeError(FORMULA_ERRORS.REF)
    const address = formatCellRef(row, col)
    const cell = sheet.cells[address]
    if (!cell) return null
    if (cell.formula && cell.formula.startsWith('=')) {
      const value = evaluateFormulaCell(sheetIdx, row, col, address, cell.formula, depth)
      return toScalarValue(value)
    }
    if (cell.value === undefined || cell.value === null) return null
    return toScalarValue(cell.value)
  }

  function evaluateFormulaCell(
    sheetIdx: number,
    row: number,
    col: number,
    address: string,
    formula: string,
    depth: number
  ): SpreadsheetCellValue {
    const key = cellKey(sheetIdx, address)
    if (evaluated.has(key)) {
      return evaluated.get(key) ?? null
    }
    if (visiting.has(key) || depth >= MAX_EVAL_DEPTH) {
      throw new CycleDetectedError(key)
    }

    const expression = formula.slice(1).trim()
    if (!expression) {
      evaluated.set(key, '')
      return ''
    }

    visiting.add(key)
    try {
      const ast = parseFormula(expression)
      const rawResult = evaluateFormulaAst(ast, {
        sheetIdx,
        row,
        col,
        depth,
        maxRangeCells: MAX_RANGE_CELLS,
        resolveSheetIndex: (sheetName) => resolveSheetIndex(sheetName, sheetIdx),
        getSheetBounds: (idx) => sheetBounds[idx] ?? { maxRow: 0, maxCol: 0 },
        resolveCell: (targetSheetIdx, r, c) =>
          resolveCellForFormula(targetSheetIdx, r, c, depth + 1),
        resolveDefinedName: (n, sn) => resolveDefinedName(sheetIdx, row, col, n, sn, depth + 1),
        resolveStructuredRef: (tn, sp) => resolveStructuredRef(sheetIdx, row, col, tn, sp),
        isRowHidden,
        getCellFormula,
        areaMatrixCache
      })
      const normalized = normalizeEvalResult(rawResult)
      evaluated.set(key, normalized)
      return normalized
    } catch (err: unknown) {
      if (err instanceof CycleDetectedError) {
        evaluated.set(key, CYCLE_ERROR_CODE)
        if (err.originKey !== key && visiting.has(err.originKey)) {
          throw err
        }
        return CYCLE_ERROR_CODE
      }
      const code = isFormulaError(err) ? err.code : FORMULA_ERRORS.ERROR
      evaluated.set(key, code)
      return code
    } finally {
      visiting.delete(key)
    }
  }

  function evaluateRawExpression(
    sheetIdx: number,
    row: number,
    col: number,
    expressionWithoutEquals: string
  ): { value: EvalValue; scalar: ScalarValue } {
    const ast = parseFormula(expressionWithoutEquals)
    const { value, scalar } = evaluateFormulaAstValue(ast, {
      sheetIdx,
      row,
      col,
      depth: 0,
      maxRangeCells: MAX_RANGE_CELLS,
      resolveSheetIndex: (sheetName) => resolveSheetIndex(sheetName, sheetIdx),
      getSheetBounds: (idx) => sheetBounds[idx] ?? { maxRow: 0, maxCol: 0 },
      resolveCell: (sIdx, r, c) => resolveCellForFormula(sIdx, r, c, 1),
      resolveDefinedName: (n, sn) => resolveDefinedName(sheetIdx, row, col, n, sn, 1),
      resolveStructuredRef: (tn, sp) => resolveStructuredRef(sheetIdx, row, col, tn, sp),
      isRowHidden,
      getCellFormula,
      areaMatrixCache
    })
    return { value, scalar }
  }

  return { sheetBounds, evaluateFormulaCell, evaluateRawExpression }
}

/**
 * Recalculate all formula cells and formatted display strings across every sheet in a workbook.
 * Returns a new workbook without mutating the input.
 */
export function recalculateWorkbook(workbook: SpreadsheetWorkbookData): SpreadsheetWorkbookData {
  const runtime = createWorkbookEvalRuntime(workbook)

  const nextSheets: SpreadsheetSheetData[] = workbook.sheets.map((sheet, sheetIdx) => {
    const nextCells: Record<string, SpreadsheetCellData> = {}
    for (const [address, cell] of Object.entries(sheet.cells)) {
      if (cell.formula && cell.formula.startsWith('=')) {
        const coord = parseCellRef(address)
        const value = coord
          ? runtime.evaluateFormulaCell(sheetIdx, coord.row, coord.col, address, cell.formula, 0)
          : FORMULA_ERRORS.REF
        nextCells[address] = {
          ...cell,
          value,
          display: formatCellDisplay(value, cell.style?.numFmt)
        }
      } else if (cell.value !== undefined) {
        nextCells[address] = {
          ...cell,
          display: formatCellDisplay(cell.value, cell.style?.numFmt)
        }
      } else {
        nextCells[address] = { ...cell }
      }
    }
    return {
      ...sheet,
      cells: nextCells
    }
  })

  return {
    ...workbook,
    sheets: nextSheets
  }
}

export interface FormulaCellOverride {
  sheetIdx: number
  row: number
  col: number
  value: SpreadsheetCellValue
}

export interface EvaluatedExpressionResult {
  evalValue: EvalValue | null
  scalar: SpreadsheetCellValue
  errorCode?: FormulaErrorCode
  sheetBounds: SheetBounds[]
}

/**
 * Evaluate a formula expression (without leading "=") against `workbook` at `(sheetIdx, row, col)`,
 * optionally overriding a single cell's value without mutating `workbook`.
 * Returns both the raw `EvalValue` (preserving `ref`/`array` results) and normalized scalar.
 */
export function evaluateWorkbookExpression(
  workbook: SpreadsheetWorkbookData,
  sheetIdx: number,
  row: number,
  col: number,
  expressionWithoutEquals: string,
  cellOverride?: FormulaCellOverride
): EvaluatedExpressionResult {
  const runtime = createWorkbookEvalRuntime(workbook, cellOverride)
  const expression = expressionWithoutEquals.trim()
  if (!expression) {
    return { evalValue: null, scalar: '', sheetBounds: runtime.sheetBounds }
  }

  try {
    const { value, scalar } = runtime.evaluateRawExpression(sheetIdx, row, col, expression)
    if (isFormulaError(scalar)) {
      return {
        evalValue: value,
        scalar: scalar.code,
        errorCode: scalar.code,
        sheetBounds: runtime.sheetBounds
      }
    }
    return {
      evalValue: value,
      scalar: normalizeEvalResult(scalar),
      sheetBounds: runtime.sheetBounds
    }
  } catch (err: unknown) {
    if (err instanceof CycleDetectedError) {
      return {
        evalValue: null,
        scalar: CYCLE_ERROR_CODE,
        errorCode: CYCLE_ERROR_CODE,
        sheetBounds: runtime.sheetBounds
      }
    }
    const code: FormulaErrorCode = isFormulaError(err) ? err.code : FORMULA_ERRORS.ERROR
    return {
      evalValue: null,
      scalar: code,
      errorCode: code,
      sheetBounds: runtime.sheetBounds
    }
  }
}

function computeSheetBounds(sheet: SpreadsheetSheetData): SheetBounds {
  let maxRow = 0
  let maxCol = 0
  for (const address of Object.keys(sheet.cells)) {
    const coord = parseCellRef(address)
    if (!coord) continue
    if (coord.row > maxRow) maxRow = coord.row
    if (coord.col > maxCol) maxCol = coord.col
  }
  return { maxRow, maxCol }
}

function toScalarValue(value: SpreadsheetCellValue): ScalarValue {
  if (typeof value === 'string' && ERROR_CODE_RE.test(value)) {
    return makeError(value as FormulaErrorCode)
  }
  return value
}

function normalizeEvalResult(raw: ScalarValue): SpreadsheetCellValue {
  if (raw === null || raw === undefined) return null
  if (isFormulaError(raw)) return raw.code || FORMULA_ERRORS.ERROR
  if (typeof raw === 'number') {
    if (Number.isNaN(raw)) return FORMULA_ERRORS.VALUE
    if (!Number.isFinite(raw)) return FORMULA_ERRORS.NUM
    return Object.is(raw, -0) ? 0 : raw
  }
  return raw
}

function formatWithEngine(
  fmt: string,
  value: number | string,
  fallback: string,
  options?: NumberFormatOptions
): string {
  try {
    return formatExcelValue(value, fmt, options)
  } catch {
    return fallback
  }
}
