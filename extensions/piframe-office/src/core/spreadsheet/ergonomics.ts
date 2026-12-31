/**
 * Pure spreadsheet editing ergonomics engine:
 * - Smart auto-fill (`autoFillRange`, `computeDoubleClickFillTarget`, Fill Down/Right)
 * - Keyboard navigation (`findEdgeCell`, `findSmartSelectRegion`)
 * - Row auto-fit (`autoFitRowHeights`)
 * - Find & Replace (`findCellsInSheet`, `replaceInSheet`)
 * - Selection statistics (`computeSelectionStats`)
 *
 * Zero external dependencies.
 */

import type {
  SpreadsheetCellBorders,
  SpreadsheetCellData,
  SpreadsheetCellStyle,
  SpreadsheetCellValue,
  SpreadsheetMergeRange,
  SpreadsheetSheetData,
  SpreadsheetWorkbookData
} from '@shared/types'
import { formatCellDisplay, recalculateWorkbook } from './formulas'
import {
  datePartsToExcelSerial,
  excelSerialToDateParts,
  isExcelDateFormat
} from './numfmt'
import {
  copyRangeWithFormulaShift,
  type WorkbookMutationOptions
} from './operations'
import {
  formatCellRef,
  parseCellRef,
  shiftRelativeCellRefs,
  type CellCoord,
  type CellRange
} from './refs'

export interface AutoFillOptions {
  copyOnly?: boolean
  recalculate?: boolean
}

export interface FindReplaceOptions {
  matchCase?: boolean
  wholeCell?: boolean
  searchFormulas?: boolean
}

export interface FindMatch {
  address: string
  row: number
  col: number
}

export interface ReplaceResult {
  workbook: SpreadsheetWorkbookData
  replacedCells: number
  replacedOccurrences: number
  skippedFormula?: boolean
}

export interface SelectionStats {
  cellCount: number
  nonEmptyCount: number
  numericCount: number
  sum: number
  average: number
  min: number
  max: number
}

const DEFAULT_COL_WIDTH = 104
const MIN_ROW_HEIGHT = 22
const MAX_ROW_HEIGHT = 260
const NUMERIC_INPUT_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const TEXT_INT_RE = /^(.*?)(\d+)$/

const WEEKDAYS_FULL = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday'
] as const
const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const
const MONTHS_FULL = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
] as const
const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
] as const

const NAMED_LISTS: ReadonlyArray<readonly string[]> = [
  WEEKDAYS_FULL,
  WEEKDAYS_SHORT,
  MONTHS_FULL,
  MONTHS_SHORT
]

function normalizeCellRange(r: CellRange): CellRange {
  return {
    startRow: Math.max(0, Math.min(r.startRow, r.endRow)),
    startCol: Math.max(0, Math.min(r.startCol, r.endCol)),
    endRow: Math.max(0, Math.max(r.startRow, r.endRow)),
    endCol: Math.max(0, Math.max(r.startCol, r.endCol))
  }
}

function cloneCellBorders(
  borders: SpreadsheetCellBorders | undefined
): SpreadsheetCellBorders | undefined {
  if (!borders) return undefined
  const out: SpreadsheetCellBorders = {}
  if (borders.top) out.top = { ...borders.top }
  if (borders.right) out.right = { ...borders.right }
  if (borders.bottom) out.bottom = { ...borders.bottom }
  if (borders.left) out.left = { ...borders.left }
  return Object.keys(out).length > 0 ? out : undefined
}

function cloneCellStyle(style: SpreadsheetCellStyle | undefined): SpreadsheetCellStyle | undefined {
  if (!style) return undefined
  const copy: SpreadsheetCellStyle = { ...style }
  if (style.borders) {
    const cloned = cloneCellBorders(style.borders)
    if (cloned) copy.borders = cloned
    else delete copy.borders
  }
  return Object.keys(copy).length > 0 ? copy : undefined
}

function isCellCompletelyEmpty(cell: SpreadsheetCellData | undefined): boolean {
  if (!cell) return true
  const hasFormula = cell.formula !== undefined && cell.formula.length > 0
  const hasValue = cell.value !== undefined && cell.value !== null && cell.value !== ''
  const hasStyle = cell.style !== undefined && Object.keys(cell.style).length > 0
  return !hasFormula && !hasValue && !hasStyle
}

function isCellPopulated(cell: SpreadsheetCellData | undefined): boolean {
  if (!cell) return false
  if (cell.formula !== undefined && cell.formula.length > 0) return true
  return cell.value !== undefined && cell.value !== null && cell.value !== ''
}

function replaceSheet(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  nextSheet: SpreadsheetSheetData
): SpreadsheetWorkbookData {
  const nextSheets = wb.sheets.slice()
  nextSheets[sheetIndex] = nextSheet
  return { ...wb, sheets: nextSheets }
}

function posMod(n: number, m: number): number {
  return ((n % m) + m) % m
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function addMonthsClamped(
  parts: { year: number; month: number; day: number },
  monthDelta: number,
  pinToMonthEnd: boolean
): { year: number; month: number; day: number } {
  const totalMonths = parts.year * 12 + (parts.month - 1) + monthDelta
  const year = Math.floor(totalMonths / 12)
  const month = posMod(totalMonths, 12) + 1
  const maxDay = daysInMonth(year, month)
  const day = pinToMonthEnd ? maxDay : Math.min(parts.day, maxDay)
  return { year, month, day }
}

function parseIsoDateString(raw: string): { year: number; month: number; day: number } | null {
  const m = ISO_DATE_RE.exec(raw.trim())
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null
  return { year, month, day }
}

function formatIsoDate(parts: { year: number; month: number; day: number }): string {
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
}

function detectTextCasing(sample: string): 'upper' | 'lower' | 'title' {
  if (sample === sample.toUpperCase() && sample !== sample.toLowerCase()) return 'upper'
  if (sample === sample.toLowerCase()) return 'lower'
  return 'title'
}

function applyTextCasing(canonical: string, casing: 'upper' | 'lower' | 'title'): string {
  if (casing === 'upper') return canonical.toUpperCase()
  if (casing === 'lower') return canonical.toLowerCase()
  return canonical
}

function fitLinearTrend(values: readonly number[]): { intercept: number; slope: number } {
  const n = values.length
  if (n <= 1) return { intercept: values[0] ?? 0, slope: 0 }
  // Check exact arithmetic progression first to avoid floating drift
  const firstStep = values[1]! - values[0]!
  let isArithmetic = true
  for (let i = 2; i < n; i++) {
    if (Math.abs(values[i]! - values[i - 1]! - firstStep) > 1e-9) {
      isArithmetic = false
      break
    }
  }
  if (isArithmetic) {
    return { intercept: values[0]!, slope: firstStep }
  }
  // Ordinary least squares over x = 0, 1, ..., n - 1
  const meanX = (n - 1) / 2
  const meanY = values.reduce((acc, v) => acc + v, 0) / n
  let num = 0
  let den = 0
  for (let i = 0; i < n; i++) {
    const dx = i - meanX
    num += dx * (values[i]! - meanY)
    den += dx * dx
  }
  const slope = den > 0 ? num / den : 0
  const intercept = meanY - slope * meanX
  return { intercept, slope }
}

function roundCleanNumber(v: number): number {
  if (Math.abs(v - Math.round(v)) < 1e-10) return Math.round(v)
  return Number(v.toPrecision(12))
}

interface LineCellEntry {
  row: number
  col: number
  cell: SpreadsheetCellData | undefined
}

type SeriesGenerator = (idx: number, cyclicSource: LineCellEntry) => SpreadsheetCellData | undefined

function buildSmartSeriesGenerator(
  sourceLine: readonly LineCellEntry[]
): SeriesGenerator | null {
  const n = sourceLine.length
  if (n === 0) return null

  // If any source cell is missing or a formula, do not infer a whole-line smart series
  for (const entry of sourceLine) {
    if (!entry.cell) return null
    if (entry.cell.formula !== undefined && entry.cell.formula.startsWith('=')) return null
    if (entry.cell.value === undefined || entry.cell.value === null || entry.cell.value === '') {
      return null
    }
  }

  // 1. Excel serial date sequence (numeric cells with date numFmt)
  const allExcelDates = sourceLine.every(
    (e) =>
      typeof e.cell?.value === 'number' &&
      Number.isFinite(e.cell.value) &&
      typeof e.cell.style?.numFmt === 'string' &&
      isExcelDateFormat(e.cell.style.numFmt)
  )
  if (allExcelDates) {
    const serials = sourceLine.map((e) => e.cell!.value as number)
    const partsList = serials.map((s) => excelSerialToDateParts(s))
    if (n === 1) {
      const base = serials[0]!
      return (idx, cyclic) => {
        const val = base + idx
        const style = cloneCellStyle(cyclic.cell?.style)
        return {
          value: val,
          display: formatCellDisplay(val, style?.numFmt),
          ...(style ? { style } : {})
        }
      }
    }
    const monthStride = detectMonthStride(partsList)
    if (monthStride !== null) {
      const baseParts = partsList[0]!
      const pinToMonthEnd = partsList.every(
        (p) => p.day === daysInMonth(p.year, p.month)
      )
      return (idx, cyclic) => {
        const nextParts = addMonthsClamped(baseParts, idx * monthStride, pinToMonthEnd)
        const val = datePartsToExcelSerial(nextParts.year, nextParts.month, nextParts.day) ?? serials[0]!
        const style = cloneCellStyle(cyclic.cell?.style)
        return {
          value: val,
          display: formatCellDisplay(val, style?.numFmt),
          ...(style ? { style } : {})
        }
      }
    }
    const dayStep = serials[n - 1]! - serials[n - 2]!
    const base = serials[0]!
    return (idx, cyclic) => {
      const val = base + idx * dayStep
      const style = cloneCellStyle(cyclic.cell?.style)
      return {
        value: val,
        display: formatCellDisplay(val, style?.numFmt),
        ...(style ? { style } : {})
      }
    }
  }

  // 2. ISO date strings ("YYYY-MM-DD")
  const parsedIso = sourceLine.map((e) =>
    typeof e.cell?.value === 'string' ? parseIsoDateString(e.cell.value) : null
  )
  if (parsedIso.every((p) => p !== null)) {
    const partsList = parsedIso as Array<{ year: number; month: number; day: number }>
    if (n === 1) {
      const baseSerial = datePartsToExcelSerial(partsList[0]!.year, partsList[0]!.month, partsList[0]!.day)
      if (baseSerial !== null) {
        return (idx, cyclic) => {
          const nextParts = excelSerialToDateParts(baseSerial + idx)
          const val = formatIsoDate(nextParts)
          const style = cloneCellStyle(cyclic.cell?.style)
          return { value: val, display: val, ...(style ? { style } : {}) }
        }
      }
    }
    const monthStride = detectMonthStride(partsList)
    if (monthStride !== null) {
      const baseParts = partsList[0]!
      const pinToMonthEnd = partsList.every(
        (p) => p.day === daysInMonth(p.year, p.month)
      )
      return (idx, cyclic) => {
        const nextParts = addMonthsClamped(baseParts, idx * monthStride, pinToMonthEnd)
        const val = formatIsoDate(nextParts)
        const style = cloneCellStyle(cyclic.cell?.style)
        return { value: val, display: val, ...(style ? { style } : {}) }
      }
    }
    const serials = partsList.map((p) => datePartsToExcelSerial(p.year, p.month, p.day) ?? 0)
    const dayStep = serials[n - 1]! - serials[n - 2]!
    const baseSerial = serials[0]!
    return (idx, cyclic) => {
      const nextParts = excelSerialToDateParts(baseSerial + idx * dayStep)
      const val = formatIsoDate(nextParts)
      const style = cloneCellStyle(cyclic.cell?.style)
      return { value: val, display: val, ...(style ? { style } : {}) }
    }
  }

  // 3. Numeric sequence (single -> copy verbatim; 2+ -> linear trend)
  const allNumbers = sourceLine.every(
    (e) => typeof e.cell?.value === 'number' && Number.isFinite(e.cell.value)
  )
  if (allNumbers) {
    const nums = sourceLine.map((e) => e.cell!.value as number)
    if (n === 1) {
      const val = nums[0]!
      return (_idx, cyclic) => {
        const style = cloneCellStyle(cyclic.cell?.style)
        return {
          value: val,
          display: formatCellDisplay(val, style?.numFmt),
          ...(style ? { style } : {})
        }
      }
    }
    const { intercept, slope } = fitLinearTrend(nums)
    return (idx, cyclic) => {
      const val = roundCleanNumber(intercept + slope * idx)
      const style = cloneCellStyle(cyclic.cell?.style)
      return {
        value: val,
        display: formatCellDisplay(val, style?.numFmt),
        ...(style ? { style } : {})
      }
    }
  }

  // 4. English weekday / month names
  if (sourceLine.every((e) => typeof e.cell?.value === 'string')) {
    const strings = sourceLine.map((e) => (e.cell!.value as string).trim())
    for (const list of NAMED_LISTS) {
      const lowerList = list.map((s) => s.toLowerCase())
      const indices = strings.map((s) => lowerList.indexOf(s.toLowerCase()))
      if (indices.every((i) => i >= 0)) {
        const len = list.length
        const casing = detectTextCasing(strings[0]!)
        let stride = 1
        if (n >= 2) {
          const rawDiff = posMod(indices[1]! - indices[0]!, len)
          stride = rawDiff === 0 ? 0 : rawDiff
          let consistent = true
          for (let i = 2; i < n; i++) {
            if (posMod(indices[i]! - indices[i - 1]!, len) !== stride) {
              consistent = false
              break
            }
          }
          if (!consistent) continue
        }
        const baseIdx = indices[0]!
        return (idx, cyclic) => {
          const nextName = list[posMod(baseIdx + idx * stride, len)]!
          const val = applyTextCasing(nextName, casing)
          const style = cloneCellStyle(cyclic.cell?.style)
          return { value: val, display: val, ...(style ? { style } : {}) }
        }
      }
    }

    // 5. Text + trailing integer ("Row 01", "Item 2")
    const matches = strings.map((s) => TEXT_INT_RE.exec(s))
    if (matches.every((m) => m !== null)) {
      const prefix = matches[0]![1]!
      if (matches.every((m) => m![1] === prefix)) {
        const ints = matches.map((m) => Number.parseInt(m![2]!, 10))
        const padWidth = matches[0]![2]!.startsWith('0') ? matches[0]![2]!.length : 0
        const { intercept, slope } = n === 1 ? { intercept: ints[0]!, slope: 1 } : fitLinearTrend(ints)
        return (idx, cyclic) => {
          const rawInt = Math.round(intercept + slope * idx)
          const clampedInt = Math.max(0, rawInt)
          const numStr = padWidth > 0 ? String(clampedInt).padStart(padWidth, '0') : String(clampedInt)
          const val = `${prefix}${numStr}`
          const style = cloneCellStyle(cyclic.cell?.style)
          return { value: val, display: val, ...(style ? { style } : {}) }
        }
      }
    }
  }

  return null
}

function detectMonthStride(
  partsList: readonly { year: number; month: number; day: number }[]
): number | null {
  if (partsList.length < 2) return null
  const totalMonthIndices = partsList.map((p) => p.year * 12 + (p.month - 1))
  const stride = totalMonthIndices[1]! - totalMonthIndices[0]!
  if (stride === 0) return null
  for (let i = 2; i < totalMonthIndices.length; i++) {
    if (totalMonthIndices[i]! - totalMonthIndices[i - 1]! !== stride) return null
  }
  const allMonthEnd = partsList.every((p) => p.day === daysInMonth(p.year, p.month))
  if (allMonthEnd) return stride
  const sameDay = partsList.every((p) => p.day === partsList[0]!.day)
  return sameDay ? stride : null
}

function copyCellWithRelativeShift(
  srcCell: SpreadsheetCellData | undefined,
  rowDelta: number,
  colDelta: number
): SpreadsheetCellData | undefined {
  if (!srcCell) return undefined
  const nextCell: SpreadsheetCellData = {}
  if (srcCell.formula !== undefined && srcCell.formula.startsWith('=')) {
    nextCell.formula = shiftRelativeCellRefs(srcCell.formula, rowDelta, colDelta)
  } else {
    if (srcCell.value !== undefined) nextCell.value = srcCell.value
    if (srcCell.display !== undefined) nextCell.display = srcCell.display
  }
  const style = cloneCellStyle(srcCell.style)
  if (style) nextCell.style = style
  return isCellCompletelyEmpty(nextCell) ? undefined : nextCell
}

/**
 * Smart Excel auto-fill extending `sourceRange` along a single axis into `targetRange`.
 * Supports down, up, right, and left extensions, `copyOnly` (Alt-drag), smart series,
 * and relative formula shifting.
 */
export function autoFillRange(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  sourceRange: CellRange,
  targetRange: CellRange,
  options?: AutoFillOptions
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb

  const src = normalizeCellRange(sourceRange)
  const dst = normalizeCellRange(targetRange)

  // Must strictly contain sourceRange and extend along at least one direction
  if (
    dst.startRow > src.startRow ||
    dst.endRow < src.endRow ||
    dst.startCol > src.startCol ||
    dst.endCol < src.endCol
  ) {
    return wb
  }
  if (
    dst.startRow === src.startRow &&
    dst.endRow === src.endRow &&
    dst.startCol === src.startCol &&
    dst.endCol === src.endCol
  ) {
    return wb
  }

  const srcRows = src.endRow - src.startRow + 1
  const srcCols = src.endCol - src.startCol + 1
  const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }
  let maxRow = sheet.rowCount
  let maxCol = sheet.colCount

  if (options?.copyOnly) {
    // Anchor cyclic phase strictly to sourceRange so upward/leftward Alt-fill steps cleanly backward
    const snapshot: Array<Array<SpreadsheetCellData | undefined>> = []
    for (let dr = 0; dr < srcRows; dr++) {
      const rowArr: Array<SpreadsheetCellData | undefined> = []
      for (let dc = 0; dc < srcCols; dc++) {
        rowArr.push(sheet.cells[formatCellRef(src.startRow + dr, src.startCol + dc)])
      }
      snapshot.push(rowArr)
    }

    for (let r = dst.startRow; r <= dst.endRow; r++) {
      const srOffset = posMod(r - src.startRow, srcRows)
      const srcRow = src.startRow + srOffset
      const rowDelta = r - srcRow
      for (let c = dst.startCol; c <= dst.endCol; c++) {
        if (r >= src.startRow && r <= src.endRow && c >= src.startCol && c <= src.endCol) {
          continue
        }
        const scOffset = posMod(c - src.startCol, srcCols)
        const srcCol = src.startCol + scOffset
        const colDelta = c - srcCol
        const dstAddr = formatCellRef(r, c)
        const copied = copyCellWithRelativeShift(snapshot[srOffset]![scOffset], rowDelta, colDelta)
        if (copied) {
          nextCells[dstAddr] = copied
        } else {
          delete nextCells[dstAddr]
        }
        if (r + 1 > maxRow) maxRow = r + 1
        if (c + 1 > maxCol) maxCol = c + 1
      }
    }

    const updated = replaceSheet(wb, sheetIndex, {
      ...sheet,
      cells: nextCells,
      rowCount: maxRow,
      colCount: maxCol
    })
    return options.recalculate === false ? updated : recalculateWorkbook(updated)
  }

  const extendsVertically = dst.startRow < src.startRow || dst.endRow > src.endRow
  const extendsHorizontally = dst.startCol < src.startCol || dst.endCol > src.endCol

  if (extendsVertically) {
    for (let c = src.startCol; c <= src.endCol; c++) {
      const sourceLine: LineCellEntry[] = []
      for (let r = src.startRow; r <= src.endRow; r++) {
        sourceLine.push({ row: r, col: c, cell: sheet.cells[formatCellRef(r, c)] })
      }
      const generator = buildSmartSeriesGenerator(sourceLine)

      const writeVerticalTarget = (r: number): void => {
        const idx = r - src.startRow
        const cyclic = sourceLine[posMod(idx, sourceLine.length)]!
        const dstAddr = formatCellRef(r, c)
        const nextCell = generator
          ? generator(idx, cyclic)
          : copyCellWithRelativeShift(cyclic.cell, r - cyclic.row, 0)
        if (nextCell && !isCellCompletelyEmpty(nextCell)) {
          nextCells[dstAddr] = nextCell
        } else {
          delete nextCells[dstAddr]
        }
        if (r + 1 > maxRow) maxRow = r + 1
        if (c + 1 > maxCol) maxCol = c + 1
      }

      for (let r = src.endRow + 1; r <= dst.endRow; r++) writeVerticalTarget(r)
      for (let r = src.startRow - 1; r >= dst.startRow; r--) writeVerticalTarget(r)
    }
  } else if (extendsHorizontally) {
    for (let r = src.startRow; r <= src.endRow; r++) {
      const sourceLine: LineCellEntry[] = []
      for (let c = src.startCol; c <= src.endCol; c++) {
        sourceLine.push({ row: r, col: c, cell: sheet.cells[formatCellRef(r, c)] })
      }
      const generator = buildSmartSeriesGenerator(sourceLine)

      const writeHorizontalTarget = (c: number): void => {
        const idx = c - src.startCol
        const cyclic = sourceLine[posMod(idx, sourceLine.length)]!
        const dstAddr = formatCellRef(r, c)
        const nextCell = generator
          ? generator(idx, cyclic)
          : copyCellWithRelativeShift(cyclic.cell, 0, c - cyclic.col)
        if (nextCell && !isCellCompletelyEmpty(nextCell)) {
          nextCells[dstAddr] = nextCell
        } else {
          delete nextCells[dstAddr]
        }
        if (r + 1 > maxRow) maxRow = r + 1
        if (c + 1 > maxCol) maxCol = c + 1
      }

      for (let c = src.endCol + 1; c <= dst.endCol; c++) writeHorizontalTarget(c)
      for (let c = src.startCol - 1; c >= dst.startCol; c--) writeHorizontalTarget(c)
    }
  }

  const updated = replaceSheet(wb, sheetIndex, {
    ...sheet,
    cells: nextCells,
    rowCount: maxRow,
    colCount: maxCol
  })
  return options?.recalculate === false ? updated : recalculateWorkbook(updated)
}

/**
 * Compute Excel double-click fill-down target by scanning the adjacent left column
 * (or adjacent right column if left is blank at `sourceRange.startRow`) down to the
 * last contiguous populated row.
 */
export function computeDoubleClickFillTarget(
  sheet: SpreadsheetSheetData,
  sourceRange: CellRange
): CellRange | null {
  const src = normalizeCellRange(sourceRange)

  let guideCol = -1
  if (
    src.startCol > 0 &&
    isCellPopulated(sheet.cells[formatCellRef(src.startRow, src.startCol - 1)])
  ) {
    guideCol = src.startCol - 1
  } else if (
    isCellPopulated(sheet.cells[formatCellRef(src.startRow, src.endCol + 1)])
  ) {
    guideCol = src.endCol + 1
  }

  if (guideCol < 0) return null

  let lastGuideRow = src.startRow
  const scanLimit = Math.max(sheet.rowCount, src.endRow + 1) + 1000
  for (let r = src.startRow + 1; r <= scanLimit; r++) {
    if (!isCellPopulated(sheet.cells[formatCellRef(r, guideCol)])) break
    lastGuideRow = r
  }

  if (lastGuideRow <= src.endRow) return null
  return {
    startRow: src.startRow,
    startCol: src.startCol,
    endRow: lastGuideRow,
    endCol: src.endCol
  }
}

/** Excel `Cmd/Ctrl+D` Fill Down. */
export function fillSelectionDown(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  selection: CellRange,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const sel = normalizeCellRange(selection)
  if (sel.endRow > sel.startRow) {
    return copyRangeWithFormulaShift(
      wb,
      sheetIndex,
      { startRow: sel.startRow, startCol: sel.startCol, endRow: sel.startRow, endCol: sel.endCol },
      sel,
      { copyStyles: true, recalculate: options?.recalculate }
    )
  }
  if (sel.startRow === 0) return wb
  return copyRangeWithFormulaShift(
    wb,
    sheetIndex,
    {
      startRow: sel.startRow - 1,
      startCol: sel.startCol,
      endRow: sel.startRow - 1,
      endCol: sel.endCol
    },
    sel,
    { copyStyles: true, recalculate: options?.recalculate }
  )
}

/** Excel `Cmd/Ctrl+R` Fill Right. */
export function fillSelectionRight(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  selection: CellRange,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const sel = normalizeCellRange(selection)
  if (sel.endCol > sel.startCol) {
    return copyRangeWithFormulaShift(
      wb,
      sheetIndex,
      { startRow: sel.startRow, startCol: sel.startCol, endRow: sel.endRow, endCol: sel.startCol },
      sel,
      { copyStyles: true, recalculate: options?.recalculate }
    )
  }
  if (sel.startCol === 0) return wb
  return copyRangeWithFormulaShift(
    wb,
    sheetIndex,
    {
      startRow: sel.startRow,
      startCol: sel.startCol - 1,
      endRow: sel.endRow,
      endCol: sel.startCol - 1
    },
    sel,
    { copyStyles: true, recalculate: options?.recalculate }
  )
}

/**
 * Excel `Cmd/Ctrl+Arrow` jump algorithm, skipping hidden rows and columns.
 */
export function findEdgeCell(
  sheet: SpreadsheetSheetData,
  startRow: number,
  startCol: number,
  dRow: number,
  dCol: number,
  totalRows: number,
  totalCols: number,
  hiddenRows?: ReadonlySet<number>,
  hiddenCols?: ReadonlySet<number>
): CellCoord {
  const nextVisible = (r: number, c: number): CellCoord | null => {
    let nr = r + dRow
    let nc = c + dCol
    while (nr >= 0 && nr < totalRows && nc >= 0 && nc < totalCols) {
      if (!hiddenRows?.has(nr) && !hiddenCols?.has(nc)) {
        return { row: nr, col: nc }
      }
      nr += dRow
      nc += dCol
    }
    return null
  }

  const firstStep = nextVisible(startRow, startCol)
  if (!firstStep) return { row: startRow, col: startCol }

  const startPop = isCellPopulated(sheet.cells[formatCellRef(startRow, startCol)])
  const nextPop = isCellPopulated(sheet.cells[formatCellRef(firstStep.row, firstStep.col)])

  if (startPop && nextPop) {
    // Walk to the last contiguous populated visible cell
    let cur = firstStep
    while (true) {
      const candidate = nextVisible(cur.row, cur.col)
      if (!candidate) return cur
      if (!isCellPopulated(sheet.cells[formatCellRef(candidate.row, candidate.col)])) {
        return cur
      }
      cur = candidate
    }
  }

  // Walk to the first populated visible cell (or the last visible cell at boundary)
  let cur = firstStep
  while (true) {
    if (isCellPopulated(sheet.cells[formatCellRef(cur.row, cur.col)])) {
      return cur
    }
    const candidate = nextVisible(cur.row, cur.col)
    if (!candidate) return cur
    cur = candidate
  }
}

/**
 * Excel `Cmd/Ctrl+A` smart current-region selection:
 * expands a bounding box around `(row, col)` to cover all orthogonally/diagonally
 * touching non-empty rows & columns, falling back to the full sheet when `(row, col)`
 * is isolated in an empty region.
 */
export function findSmartSelectRegion(
  sheet: SpreadsheetSheetData,
  row: number,
  col: number,
  totalRows: number,
  totalCols: number
): CellRange {
  const fullSheet: CellRange = {
    startRow: 0,
    startCol: 0,
    endRow: Math.max(0, totalRows - 1),
    endCol: Math.max(0, totalCols - 1)
  }

  const hasAnyPopInBox = (r0: number, c0: number, r1: number, c1: number): boolean => {
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (isCellPopulated(sheet.cells[formatCellRef(r, c)])) return true
      }
    }
    return false
  }

  // If current cell and its immediate 3x3 neighborhood are empty, return full sheet
  if (
    !hasAnyPopInBox(
      Math.max(0, row - 1),
      Math.max(0, col - 1),
      Math.min(totalRows - 1, row + 1),
      Math.min(totalCols - 1, col + 1)
    )
  ) {
    return fullSheet
  }

  // Collect populated coords once for fast bounding-box expansion
  const populated: CellCoord[] = []
  for (const [addr, cell] of Object.entries(sheet.cells)) {
    if (!isCellPopulated(cell)) continue
    const coord = parseCellRef(addr)
    if (coord) populated.push(coord)
  }
  if (populated.length === 0) return fullSheet

  let startRow = row
  let endRow = row
  let startCol = col
  let endCol = col

  let expanded = true
  while (expanded) {
    expanded = false
    for (const p of populated) {
      if (
        p.row >= startRow - 1 &&
        p.row <= endRow + 1 &&
        p.col >= startCol - 1 &&
        p.col <= endCol + 1
      ) {
        if (p.row < startRow) {
          startRow = p.row
          expanded = true
        }
        if (p.row > endRow) {
          endRow = p.row
          expanded = true
        }
        if (p.col < startCol) {
          startCol = p.col
          expanded = true
        }
        if (p.col > endCol) {
          endCol = p.col
          expanded = true
        }
      }
    }
  }

  return { startRow, startCol, endRow, endCol }
}

/**
 * Estimate and set comfortable row pixel heights from populated cell text,
 * explicit line breaks, wrap settings against column widths, and font size.
 */
export function autoFitRowHeights(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  rows?: number[]
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb

  const targetRowSet = rows ? new Set(rows.filter((r) => Number.isInteger(r) && r >= 0)) : null
  const heightByRow = new Map<number, number>()

  for (const [address, cell] of Object.entries(sheet.cells)) {
    const coord = parseCellRef(address)
    if (!coord) continue
    if (targetRowSet && !targetRowSet.has(coord.row)) continue
    const text = getCellDisplayString(cell)
    if (!text) continue

    const fontSize = cell.style?.fontSize ?? 13
    const lineHeight = Math.ceil(fontSize * 1.4)
    const charWidth = Math.max(5.5, fontSize * 0.58)
    const colWidth = sheet.colWidths[coord.col] ?? DEFAULT_COL_WIDTH
    const usableColPx = Math.max(24, colWidth - 12)
    const charsPerLine = Math.max(1, Math.floor(usableColPx / charWidth))

    const rawLines = text.split(/\r?\n/)
    let visualLines = 0
    for (const line of rawLines) {
      if (cell.style?.wrap) {
        visualLines += Math.max(1, Math.ceil(line.length / charsPerLine))
      } else {
        visualLines += 1
      }
    }

    const estimated = Math.min(MAX_ROW_HEIGHT, Math.max(MIN_ROW_HEIGHT, visualLines * lineHeight + 8))
    const prev = heightByRow.get(coord.row) ?? 0
    if (estimated > prev) heightByRow.set(coord.row, estimated)
  }

  if (heightByRow.size === 0) return wb

  const nextHeights: Record<number, number> = { ...sheet.rowHeights }
  for (const [row, h] of heightByRow.entries()) {
    nextHeights[row] = h
  }

  return replaceSheet(wb, sheetIndex, {
    ...sheet,
    rowHeights: nextHeights
  })
}

function getCellDisplayString(cell: SpreadsheetCellData | undefined): string {
  if (!cell) return ''
  if (cell.display !== undefined) return cell.display
  if (cell.value !== undefined && cell.value !== null) {
    return formatCellDisplay(cell.value, cell.style?.numFmt)
  }
  return ''
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchesText(
  haystack: string,
  needle: string,
  matchCase: boolean,
  wholeCell: boolean
): boolean {
  const h = matchCase ? haystack : haystack.toLowerCase()
  const n = matchCase ? needle : needle.toLowerCase()
  return wholeCell ? h === n : h.includes(n)
}

function replaceAllOccurrences(
  source: string,
  findQuery: string,
  replaceText: string,
  matchCase: boolean,
  wholeCell: boolean
): { next: string; count: number } {
  if (wholeCell) {
    const matched = matchCase
      ? source === findQuery
      : source.toLowerCase() === findQuery.toLowerCase()
    return matched ? { next: replaceText, count: 1 } : { next: source, count: 0 }
  }
  const re = new RegExp(escapeRegExp(findQuery), matchCase ? 'g' : 'gi')
  let count = 0
  const next = source.replace(re, () => {
    count++
    return replaceText
  })
  return { next, count }
}

function parseLiteralInputValue(
  rawInput: string,
  context?: { wasString?: boolean; numFmt?: string }
): SpreadsheetCellValue {
  if (context?.numFmt === '@') return rawInput
  const trimmed = rawInput.trim()
  if (context?.wasString && /^[+-]?0\d+$/.test(trimmed)) return rawInput
  const lower = trimmed.toLowerCase()
  if (lower === 'true') return true
  if (lower === 'false') return false
  if (NUMERIC_INPUT_RE.test(trimmed)) {
    const num = Number(trimmed)
    if (Number.isFinite(num)) return Object.is(num, -0) ? 0 : num
  }
  // Parse percentage input (e.g. "50%") back to numeric fraction (0.5)
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)%$/.test(trimmed)) {
    const num = Number(trimmed.slice(0, -1))
    if (Number.isFinite(num)) return Object.is(num, -0) ? 0 : num / 100
  }
  // Parse simple currency/comma formatted number back to number if unambiguous (e.g. "$2,500.00")
  const stripped = trimmed.replace(/^[$€£¥]\s*/, '').replace(/,/g, '')
  if (stripped !== trimmed && NUMERIC_INPUT_RE.test(stripped)) {
    const num = Number(stripped)
    if (Number.isFinite(num)) return Object.is(num, -0) ? 0 : num
  }
  return rawInput
}

/**
 * Unified Find engine across a sheet.
 * - Default (`searchFormulas: false`): matches display text on all cells (including formula
 *   results) and raw value on non-formula cells.
 * - `searchFormulas: true`: matches formula strings on formula cells and raw values on literals.
 */
export function findCellsInSheet(
  sheet: SpreadsheetSheetData,
  query: string,
  options?: FindReplaceOptions
): FindMatch[] {
  if (!query) return []
  const matchCase = options?.matchCase ?? false
  const wholeCell = options?.wholeCell ?? false
  const searchFormulas = options?.searchFormulas ?? false

  const hits: FindMatch[] = []
  for (const [address, cell] of Object.entries(sheet.cells)) {
    const coord = parseCellRef(address)
    if (!coord) continue

    const hasFormula = cell.formula !== undefined && cell.formula.startsWith('=')
    let matched = false
    if (searchFormulas) {
      const target = hasFormula
        ? cell.formula!
        : cell.value !== undefined && cell.value !== null
          ? String(cell.value)
          : ''
      matched = target.length > 0 && matchesText(target, query, matchCase, wholeCell)
    } else {
      const display = getCellDisplayString(cell)
      if (display.length > 0 && matchesText(display, query, matchCase, wholeCell)) {
        matched = true
      } else if (!hasFormula && cell.value !== undefined && cell.value !== null) {
        const raw = String(cell.value)
        if (raw.length > 0 && matchesText(raw, query, matchCase, wholeCell)) {
          matched = true
        }
      }
    }

    if (matched) {
      hits.push({ address, row: coord.row, col: coord.col })
    }
  }

  hits.sort((a, b) => (a.row !== b.row ? a.row - b.row : a.col - b.col))
  return hits
}

/**
 * Replace matching occurrences in a single target cell or across the entire sheet
 * in one atomic workbook update.
 */
export function replaceInSheet(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  findQuery: string,
  replaceText: string,
  options?: FindReplaceOptions & { targetAddress?: string }
): ReplaceResult {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet || !findQuery) {
    return { workbook: wb, replacedCells: 0, replacedOccurrences: 0 }
  }

  const matchCase = options?.matchCase ?? false
  const wholeCell = options?.wholeCell ?? false
  const searchFormulas = options?.searchFormulas ?? false

  const candidateAddresses = options?.targetAddress
    ? [options.targetAddress]
    : findCellsInSheet(sheet, findQuery, options).map((h) => h.address)

  const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }
  let replacedCells = 0
  let replacedOccurrences = 0
  let skippedFormula = false

  for (const address of candidateAddresses) {
    const cell = nextCells[address]
    if (!cell) continue

    const hasFormula = cell.formula !== undefined && cell.formula.startsWith('=')
    if (hasFormula) {
      if (!searchFormulas) {
        if (options?.targetAddress) skippedFormula = true
        continue
      }
      const res = replaceAllOccurrences(cell.formula!, findQuery, replaceText, matchCase, wholeCell)
      if (res.count === 0) continue
      const baseStyle = cloneCellStyle(cell.style)
      if (res.next === '') {
        if (baseStyle) nextCells[address] = { style: baseStyle }
        else delete nextCells[address]
      } else if (res.next.startsWith('=')) {
        nextCells[address] = baseStyle
          ? { formula: res.next, style: baseStyle }
          : { formula: res.next }
      } else {
        const parsed = parseLiteralInputValue(res.next, { numFmt: baseStyle?.numFmt })
        const display = formatCellDisplay(parsed, baseStyle?.numFmt)
        nextCells[address] = baseStyle
          ? { value: parsed, display, style: baseStyle }
          : { value: parsed, display }
      }
      replacedCells++
      replacedOccurrences += res.count
      continue
    }

    const baseStyle = cloneCellStyle(cell.style)
    const rawStr = cell.value !== undefined && cell.value !== null ? String(cell.value) : ''
    const displayStr = getCellDisplayString(cell)

    let replacement: { next: string; count: number }
    if (searchFormulas) {
      replacement = replaceAllOccurrences(rawStr, findQuery, replaceText, matchCase, wholeCell)
    } else if (
      typeof cell.value === 'number' &&
      rawStr.length > 0 &&
      matchesText(rawStr, findQuery, matchCase, wholeCell)
    ) {
      // Prefer raw numeric replacement so "$1,000.00" replacing "1000" -> "2500" stays numeric
      replacement = replaceAllOccurrences(rawStr, findQuery, replaceText, matchCase, wholeCell)
    } else {
      replacement = replaceAllOccurrences(displayStr, findQuery, replaceText, matchCase, wholeCell)
    }

    if (replacement.count === 0) continue

    if (replacement.next === '') {
      if (baseStyle) nextCells[address] = { style: baseStyle }
      else delete nextCells[address]
    } else if (replacement.next.startsWith('=')) {
      nextCells[address] = baseStyle
        ? { formula: replacement.next, style: baseStyle }
        : { formula: replacement.next }
    } else {
      const parsed = parseLiteralInputValue(replacement.next, {
        wasString: typeof cell.value === 'string',
        numFmt: baseStyle?.numFmt
      })
      const display = formatCellDisplay(parsed, baseStyle?.numFmt)
      nextCells[address] = baseStyle
        ? { value: parsed, display, style: baseStyle }
        : { value: parsed, display }
    }

    replacedCells++
    replacedOccurrences += replacement.count
  }

  if (replacedCells === 0) {
    return {
      workbook: wb,
      replacedCells: 0,
      replacedOccurrences: 0,
      ...(skippedFormula ? { skippedFormula: true } : {})
    }
  }

  const updated = recalculateWorkbook(replaceSheet(wb, sheetIndex, { ...sheet, cells: nextCells }))
  return { workbook: updated, replacedCells, replacedOccurrences }
}

function findContainingMerge(
  merges: readonly SpreadsheetMergeRange[],
  row: number,
  col: number
): SpreadsheetMergeRange | null {
  for (const m of merges) {
    if (row >= m.startRow && row <= m.endRow && col >= m.startCol && col <= m.endCol) {
      return m
    }
  }
  return null
}

/**
 * Compute live Excel-style Selection Status Bar statistics over visible cells in `range`,
 * skipping hidden rows/cols and deduplicating merged cells so each merge is counted once.
 */
export function computeSelectionStats(
  sheet: SpreadsheetSheetData,
  range: CellRange,
  hiddenRows?: ReadonlySet<number>,
  hiddenCols?: ReadonlySet<number>
): SelectionStats {
  const norm = normalizeCellRange(range)
  const seenAddresses = new Set<string>()

  let cellCount = 0
  let nonEmptyCount = 0
  let numericCount = 0
  let sum = 0
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY

  for (let r = norm.startRow; r <= norm.endRow; r++) {
    if (hiddenRows?.has(r)) continue
    for (let c = norm.startCol; c <= norm.endCol; c++) {
      if (hiddenCols?.has(c)) continue

      const merge = findContainingMerge(sheet.merges, r, c)
      const effRow = merge ? merge.startRow : r
      const effCol = merge ? merge.startCol : c
      const addr = formatCellRef(effRow, effCol)
      if (seenAddresses.has(addr)) continue
      seenAddresses.add(addr)

      cellCount++
      const cell = sheet.cells[addr]
      if (!isCellPopulated(cell)) continue
      nonEmptyCount++

      if (typeof cell?.value === 'number' && Number.isFinite(cell.value)) {
        numericCount++
        sum += cell.value
        if (cell.value < min) min = cell.value
        if (cell.value > max) max = cell.value
      }
    }
  }

  return {
    cellCount,
    nonEmptyCount,
    numericCount,
    sum: numericCount > 0 ? sum : 0,
    average: numericCount > 0 ? sum / numericCount : 0,
    min: numericCount > 0 ? min : 0,
    max: numericCount > 0 ? max : 0
  }
}

export interface ClipboardCellSnapshot {
  sourceRow: number
  sourceCol: number
  value?: SpreadsheetCellValue
  formula?: string
  display?: string
  style?: SpreadsheetCellStyle
}

export interface InternalClipboardSnapshot {
  sourceSheetIndex: number
  sourceRange: CellRange
  rows: Array<Array<ClipboardCellSnapshot | undefined>>
  tsv: string
  isCut: boolean
}

export type PasteSpecialMode = 'all' | 'values' | 'formulas' | 'formatting' | 'transpose'

function escapeTsvField(value: string): string {
  if (value.includes('\t') || value.includes('\n') || value.includes('\r') || value.includes('"')) {
    return `"${value.replace(/"/g, '""')}"`
  }
  return value
}

/**
 * Capture a rich internal clipboard snapshot of visible cells in `range`, preserving
 * formulas, values, display text, cloned styles, and each cell's original `(sourceRow, sourceCol)`
 * alongside an exact matching TSV representation for OS clipboard interop.
 */
export function captureClipboardSnapshot(
  sheet: SpreadsheetSheetData,
  sheetIndex: number,
  range: CellRange,
  isCut: boolean,
  options?: { hiddenRows?: ReadonlySet<number>; hiddenCols?: ReadonlySet<number> }
): InternalClipboardSnapshot {
  const norm = normalizeCellRange(range)
  const hiddenRows = options?.hiddenRows
  const hiddenCols = options?.hiddenCols

  const rows: Array<Array<ClipboardCellSnapshot | undefined>> = []
  const tsvLines: string[] = []

  for (let r = norm.startRow; r <= norm.endRow; r++) {
    if (hiddenRows?.has(r)) continue
    const rowArr: Array<ClipboardCellSnapshot | undefined> = []
    const tsvCols: string[] = []
    for (let c = norm.startCol; c <= norm.endCol; c++) {
      if (hiddenCols?.has(c)) continue
      const cell = sheet.cells[formatCellRef(r, c)]
      if (!cell || isCellCompletelyEmpty(cell)) {
        rowArr.push({ sourceRow: r, sourceCol: c })
        tsvCols.push('')
      } else {
        const style = cloneCellStyle(cell.style)
        const snap: ClipboardCellSnapshot = {
          sourceRow: r,
          sourceCol: c,
          ...(cell.value !== undefined ? { value: cell.value } : {}),
          ...(cell.formula !== undefined ? { formula: cell.formula } : {}),
          ...(cell.display !== undefined ? { display: cell.display } : {}),
          ...(style ? { style } : {})
        }
        rowArr.push(snap)
        const text =
          cell.display !== undefined
            ? cell.display
            : cell.value !== undefined && cell.value !== null
              ? formatCellDisplay(cell.value, cell.style?.numFmt)
              : ''
        tsvCols.push(escapeTsvField(text))
      }
    }
    if (rowArr.length > 0) {
      rows.push(rowArr)
      tsvLines.push(tsvCols.join('\t'))
    }
  }

  return {
    sourceSheetIndex: sheetIndex,
    sourceRange: norm,
    rows,
    tsv: tsvLines.join('\n'),
    isCut
  }
}

/**
 * Paste a rich `InternalClipboardSnapshot` into `targetRange` using the specified
 * Paste Special mode (`all`, `values`, `formulas`, `formatting`, `transpose`).
 * Tiles only when `targetRange` is an exact positive integer multiple on both axes;
 * otherwise anchors at `(targetRange.startRow, targetRange.startCol)`.
 */
export function pasteClipboardSnapshot(
  wb: SpreadsheetWorkbookData,
  targetSheetIndex: number,
  targetRange: CellRange,
  snapshot: InternalClipboardSnapshot,
  mode: PasteSpecialMode,
  options?: WorkbookMutationOptions
): { workbook: SpreadsheetWorkbookData; pastedRange: CellRange } {
  const targetSheet = wb.sheets[targetSheetIndex]
  const srcRows = snapshot.rows.length
  const srcCols = snapshot.rows[0]?.length ?? 0
  const dst = normalizeCellRange(targetRange)

  if (!targetSheet || srcRows === 0 || srcCols === 0) {
    return { workbook: wb, pastedRange: dst }
  }

  const transposed = mode === 'transpose'
  const effSrcRows = transposed ? srcCols : srcRows
  const effSrcCols = transposed ? srcRows : srcCols

  const targetRows = dst.endRow - dst.startRow + 1
  const targetCols = dst.endCol - dst.startCol + 1
  const isExactMultiple =
    targetRows >= effSrcRows &&
    targetCols >= effSrcCols &&
    targetRows % effSrcRows === 0 &&
    targetCols % effSrcCols === 0

  const outRows = isExactMultiple ? targetRows : effSrcRows
  const outCols = isExactMultiple ? targetCols : effSrcCols

  const pastedRange: CellRange = {
    startRow: dst.startRow,
    startCol: dst.startCol,
    endRow: dst.startRow + outRows - 1,
    endCol: dst.startCol + outCols - 1
  }

  const nextTargetCells: Record<string, SpreadsheetCellData> = { ...targetSheet.cells }
  const writtenKeys = new Set<string>()
  let maxRow = targetSheet.rowCount
  let maxCol = targetSheet.colCount

  for (let dr = 0; dr < outRows; dr++) {
    const r = dst.startRow + dr
    const blockR = dr % effSrcRows
    for (let dc = 0; dc < outCols; dc++) {
      const c = dst.startCol + dc
      const blockC = dc % effSrcCols
      const entry = transposed
        ? snapshot.rows[blockC]?.[blockR]
        : snapshot.rows[blockR]?.[blockC]
      const dstAddr = formatCellRef(r, c)
      writtenKeys.add(dstAddr)
      const existingDst = nextTargetCells[dstAddr]

      const hasSrcContent =
        entry !== undefined &&
        ((entry.formula !== undefined && entry.formula.length > 0) ||
          (entry.value !== undefined && entry.value !== null && entry.value !== '') ||
          (entry.style !== undefined && Object.keys(entry.style).length > 0))

      const rowDelta = entry ? r - entry.sourceRow : 0
      const colDelta = entry ? c - entry.sourceCol : 0

      if (mode === 'formatting') {
        const nextStyle = cloneCellStyle(entry?.style)
        const nextCell: SpreadsheetCellData = {}
        if (existingDst?.formula !== undefined) nextCell.formula = existingDst.formula
        if (existingDst?.value !== undefined) nextCell.value = existingDst.value
        if (nextStyle) {
          nextCell.style = nextStyle
          if (existingDst?.value !== undefined && existingDst.value !== null) {
            nextCell.display = formatCellDisplay(existingDst.value, nextStyle.numFmt)
          } else if (existingDst?.display !== undefined) {
            nextCell.display = existingDst.display
          }
        } else if (existingDst?.display !== undefined) {
          nextCell.display = existingDst.display
        }
        if (isCellCompletelyEmpty(nextCell)) delete nextTargetCells[dstAddr]
        else nextTargetCells[dstAddr] = nextCell
      } else if (mode === 'values') {
        const dstStyle = cloneCellStyle(existingDst?.style)
        const nextCell: SpreadsheetCellData = {}
        if (entry?.value !== undefined && entry.value !== null && entry.value !== '') {
          nextCell.value = entry.value
          nextCell.display = formatCellDisplay(entry.value, dstStyle?.numFmt)
        }
        if (dstStyle) nextCell.style = dstStyle
        if (isCellCompletelyEmpty(nextCell)) delete nextTargetCells[dstAddr]
        else nextTargetCells[dstAddr] = nextCell
      } else if (mode === 'formulas') {
        const dstStyle = cloneCellStyle(existingDst?.style)
        const nextCell: SpreadsheetCellData = {}
        if (entry?.formula !== undefined && entry.formula.startsWith('=')) {
          nextCell.formula = shiftRelativeCellRefs(entry.formula, rowDelta, colDelta)
        } else if (entry?.value !== undefined && entry.value !== null && entry.value !== '') {
          nextCell.value = entry.value
          nextCell.display = formatCellDisplay(entry.value, dstStyle?.numFmt)
        }
        if (dstStyle) nextCell.style = dstStyle
        if (isCellCompletelyEmpty(nextCell)) delete nextTargetCells[dstAddr]
        else nextTargetCells[dstAddr] = nextCell
      } else {
        // 'all' or 'transpose'
        if (!hasSrcContent || !entry) {
          delete nextTargetCells[dstAddr]
        } else {
          const nextStyle = cloneCellStyle(entry.style)
          const nextCell: SpreadsheetCellData = {}
          if (entry.formula !== undefined && entry.formula.startsWith('=')) {
            // Excel Move (Cut & Paste) keeps formula references pointing at their original targets;
            // Copy & Paste and Transpose shift relative references.
            nextCell.formula =
              snapshot.isCut && mode === 'all'
                ? entry.formula
                : shiftRelativeCellRefs(entry.formula, rowDelta, colDelta)
          } else {
            if (entry.value !== undefined) nextCell.value = entry.value
            if (entry.display !== undefined) nextCell.display = entry.display
            else if (entry.value !== undefined && entry.value !== null) {
              nextCell.display = formatCellDisplay(entry.value, nextStyle?.numFmt)
            }
          }
          if (nextStyle) nextCell.style = nextStyle
          if (isCellCompletelyEmpty(nextCell)) delete nextTargetCells[dstAddr]
          else nextTargetCells[dstAddr] = nextCell
        }
      }

      if (r + 1 > maxRow) maxRow = r + 1
      if (c + 1 > maxCol) maxCol = c + 1
    }
  }

  let updatedWb = replaceSheet(wb, targetSheetIndex, {
    ...targetSheet,
    cells: nextTargetCells,
    rowCount: maxRow,
    colCount: maxCol
  })

  // Atomic cut-source clearing: clear only originally copied cells not overwritten by target
  if (snapshot.isCut && mode === 'all') {
    const srcSheet = updatedWb.sheets[snapshot.sourceSheetIndex]
    if (srcSheet) {
      const nextSrcCells: Record<string, SpreadsheetCellData> =
        snapshot.sourceSheetIndex === targetSheetIndex
          ? { ...nextTargetCells }
          : { ...srcSheet.cells }
      for (const rowArr of snapshot.rows) {
        for (const entry of rowArr) {
          if (!entry) continue
          const srcAddr = formatCellRef(entry.sourceRow, entry.sourceCol)
          if (snapshot.sourceSheetIndex === targetSheetIndex && writtenKeys.has(srcAddr)) {
            continue
          }
          delete nextSrcCells[srcAddr]
        }
      }
      updatedWb = replaceSheet(updatedWb, snapshot.sourceSheetIndex, {
        ...srcSheet,
        cells: nextSrcCells
      })
    }
  }

  const finalWb = options?.recalculate === false ? updatedWb : recalculateWorkbook(updatedWb)
  return { workbook: finalWb, pastedRange }
}
