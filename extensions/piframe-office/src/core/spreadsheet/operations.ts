/**
 * Immutable workbook edit operations, TSV clipboard serialization/parsing, and undo/redo history.
 */

import type {
  SpreadsheetBorderPreset,
  SpreadsheetBorderSide,
  SpreadsheetBorderStyle,
  SpreadsheetCellBorders,
  SpreadsheetCellData,
  SpreadsheetCellStyle,
  SpreadsheetCellValue,
  SpreadsheetChart,
  SpreadsheetChartAnchor,
  SpreadsheetChartGrouping,
  SpreadsheetChartLegendPosition,
  SpreadsheetChartSeries,
  SpreadsheetChartType,
  SpreadsheetCfColorScaleStop,
  SpreadsheetCfValueObject,
  SpreadsheetConditionalFormatRule,
  SpreadsheetDefinedName,
  SpreadsheetDifferentialStyle,
  SpreadsheetFreezePane,
  SpreadsheetMergeRange,
  SpreadsheetSheetData,
  SpreadsheetTable,
  SpreadsheetTableColumn,
  SpreadsheetTableStyleInfo,
  SpreadsheetTableTotalsFunction,
  SpreadsheetWorkbookData
} from '@shared/types'
import { reconcileSheetHiddenRows } from './autofilter'
import {
  isBuiltInDefinedName,
  renameDefinedNameInFormula,
  validateDefinedName,
  type RenameDefinedNameOptions
} from './defined-names'
import {
  buildTotalsRowFormula,
  convertTableStructuredRefsToA1,
  findTableByName,
  generateDefaultTableName,
  generateNextTableId,
  getTableSections,
  resolveTableCellStyle,
  rewriteStructuredRefsInFormula,
  validateTableName
} from './tables'
import {
  cloneChart,
  convertTableStructuredRefsInCharts,
  generateNextChartId,
  inferChartFromRange,
  renameSheetInCharts,
  rewriteStructuredRefsInCharts,
  shiftChartsForAxis
} from './charts'
import { parseFormula } from './formula-parser'
import { formatCellDisplay, recalculateWorkbook } from './formulas'
import {
  type CellRange,
  EXCEL_MAX_COL,
  EXCEL_MAX_ROW,
  type ShiftAxis,
  formatCellRef,
  isFullColRange,
  isFullRowRange,
  parseCellRef,
  renameSheetInFormula,
  shiftFormulaRefs,
  shiftRelativeCellRefs,
  shiftSheetFormulaRefs
} from './refs'
import {
  cloneDataValidations,
  isLiteralListFormula,
  renameSheetInDataValidations,
  shiftDataValidationsForAxis,
  subtractRangeFromRanges
} from './validation'

export type SortDirection = 'asc' | 'desc'

export interface WorkbookMutationOptions {
  /** Whether to recalculate formulas immediately after the mutation (default: true). */
  recalculate?: boolean
  /** Auto-expand adjacent tables when typing immediately below/right (default: true in setCellInput, false in setCellsBatch). */
  tableAutoExpand?: boolean
  /** Auto-fill calculated column formulas across sibling blank/matching table cells (default: true in setCellInput, false in setCellsBatch). */
  tableAutoFillFormula?: boolean
}

export interface CellBatchInput {
  row: number
  col: number
  rawInput?: string
  stylePatch?: Partial<SpreadsheetCellStyle>
}

export interface WorkbookHistory {
  past: SpreadsheetWorkbookData[]
  present: SpreadsheetWorkbookData
  future: SpreadsheetWorkbookData[]
  maxSize: number
}

const DEFAULT_HISTORY_MAX_SIZE = 100
const DEFAULT_NEW_SHEET_ROWS = 100
const DEFAULT_NEW_SHEET_COLS = 26
const NUMERIC_INPUT_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/

/** Create an undo/redo history stack initialized with `initial`. */
export function createHistory(
  initial: SpreadsheetWorkbookData,
  maxSize: number = DEFAULT_HISTORY_MAX_SIZE
): WorkbookHistory {
  return {
    past: [],
    present: initial,
    future: [],
    maxSize: Math.max(1, maxSize)
  }
}

/** Whether there is at least one previous state available to undo to. */
export function canUndo(history: WorkbookHistory): boolean {
  return history.past.length > 0
}

/** Whether there is at least one undone state available to redo to. */
export function canRedo(history: WorkbookHistory): boolean {
  return history.future.length > 0
}

/** Record a new workbook snapshot, clearing redo future and bounding past length to `maxSize`. */
export function pushHistory(
  history: WorkbookHistory,
  next: SpreadsheetWorkbookData
): WorkbookHistory {
  if (next === history.present) return history
  const nextPast =
    history.past.length >= history.maxSize
      ? [...history.past.slice(history.past.length - history.maxSize + 1), history.present]
      : [...history.past, history.present]
  return {
    past: nextPast,
    present: next,
    future: [],
    maxSize: history.maxSize
  }
}

/** Step back one snapshot in history, returning the same history when nothing can be undone. */
export function undoHistory(history: WorkbookHistory): WorkbookHistory {
  if (history.past.length === 0) return history
  const previous = history.past[history.past.length - 1]!
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
    maxSize: history.maxSize
  }
}

/** Step forward one snapshot in history, returning the same history when nothing can be redone. */
export function redoHistory(history: WorkbookHistory): WorkbookHistory {
  if (history.future.length === 0) return history
  const next = history.future[0]!
  return {
    past: [...history.past, history.present],
    present: next,
    future: history.future.slice(1),
    maxSize: history.maxSize
  }
}

/** Set a single cell's raw user input (formula, number, boolean, string, or empty) and recalculate. */
export function setCellInput(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  row: number,
  col: number,
  rawInput: string,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  return setCellsBatch(wb, sheetIndex, [{ row, col, rawInput }], {
    tableAutoExpand: true,
    tableAutoFillFormula: true,
    ...options
  })
}

/**
 * Apply a batch of cell raw inputs and/or style patches to a single sheet in one pass
 * (cloning `sheet.cells` once and recalculating at most once).
 */
export function setCellsBatch(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  entries: readonly CellBatchInput[],
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet || entries.length === 0) return wb

  const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }
  let maxRow = sheet.rowCount
  let maxCol = sheet.colCount
  let touched = false

  for (const entry of entries) {
    if (entry.row < 0 || entry.col < 0) continue
    touched = true
    const address = formatCellRef(entry.row, entry.col)

    if (entry.rawInput !== undefined) {
      applyRawInputToCellMap(nextCells, address, entry.rawInput)
    }

    if (entry.stylePatch !== undefined) {
      const updatesNumFmt = Object.prototype.hasOwnProperty.call(entry.stylePatch, 'numFmt')
      const existing = nextCells[address]
      const mergedStyle = mergeStylePatch(existing?.style, entry.stylePatch)
      if (existing || mergedStyle) {
        const nextCell: SpreadsheetCellData = existing ? { ...existing } : {}
        if (mergedStyle) {
          nextCell.style = mergedStyle
        } else {
          delete nextCell.style
        }
        if (updatesNumFmt && nextCell.value !== undefined) {
          nextCell.display = formatCellDisplay(nextCell.value, nextCell.style?.numFmt)
        }
        if (isCellCompletelyEmpty(nextCell)) {
          delete nextCells[address]
        } else {
          nextCells[address] = nextCell
        }
      }
    }

    if (entry.row + 1 > maxRow) maxRow = entry.row + 1
    if (entry.col + 1 > maxCol) maxCol = entry.col + 1
  }

  if (!touched) return wb

  const nextSheet: SpreadsheetSheetData = {
    ...sheet,
    cells: nextCells,
    rowCount: maxRow,
    colCount: maxCol
  }
  let updated = replaceSheet(wb, sheetIndex, nextSheet)

  // Table header sync (always) + opt-in auto-expand & calculated-column auto-fill
  if ((sheet.tables?.length ?? 0) > 0) {
    updated = applyTableHooksAfterBatchEdit(updated, sheetIndex, entries, {
      autoExpand: options?.tableAutoExpand === true,
      autoFillFormula: options?.tableAutoFillFormula === true
    })
  }

  return options?.recalculate === false ? updated : recalculateWorkbook(updated)
}

/** Clear values and formulas across a cell range (preserving cell styles) and recalculate. */
export function clearRange(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  range: CellRange,
  options?: { clearStyles?: boolean; recalculate?: boolean }
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb

  const norm = normalizeCellRange(range)
  const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }
  const clearStyles = Boolean(options?.clearStyles)
  let changed = false

  for (let r = norm.startRow; r <= norm.endRow; r++) {
    for (let c = norm.startCol; c <= norm.endCol; c++) {
      const address = formatCellRef(r, c)
      const existing = nextCells[address]
      if (!existing) continue
      if (clearStyles) {
        changed = true
        delete nextCells[address]
        continue
      }
      if (
        existing.value === undefined &&
        existing.formula === undefined &&
        existing.display === undefined
      ) {
        continue
      }
      changed = true
      if (existing.style && Object.keys(existing.style).length > 0) {
        nextCells[address] = { style: cloneCellStyle(existing.style) }
      } else {
        delete nextCells[address]
      }
    }
  }

  if (!changed) return wb
  const updated = replaceSheet(wb, sheetIndex, { ...sheet, cells: nextCells })
  return options?.recalculate === false ? updated : recalculateWorkbook(updated)
}

/** Merge a partial style patch onto every cell in a range, updating formatted displays if numFmt changes. */
export function applyRangeStyle(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  range: CellRange,
  stylePatch: Partial<SpreadsheetCellStyle>
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb

  const norm = normalizeCellRange(range)
  const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }
  const updatesNumFmt = Object.prototype.hasOwnProperty.call(stylePatch, 'numFmt')

  for (let r = norm.startRow; r <= norm.endRow; r++) {
    for (let c = norm.startCol; c <= norm.endCol; c++) {
      const address = formatCellRef(r, c)
      const existing = nextCells[address]
      const mergedStyle = mergeStylePatch(existing?.style, stylePatch)
      if (!existing && !mergedStyle) continue

      const nextCell: SpreadsheetCellData = existing ? { ...existing } : {}
      if (mergedStyle) {
        nextCell.style = mergedStyle
      } else {
        delete nextCell.style
      }
      if (updatesNumFmt && nextCell.value !== undefined) {
        nextCell.display = formatCellDisplay(nextCell.value, nextCell.style?.numFmt)
      }
      if (isCellCompletelyEmpty(nextCell)) {
        delete nextCells[address]
      } else {
        nextCells[address] = nextCell
      }
    }
  }

  let nextRowHeights = sheet.rowHeights
  const normalizedFontSize =
    typeof stylePatch.fontSize === 'number' && Number.isFinite(stylePatch.fontSize) && stylePatch.fontSize > 0
      ? clampFontSize(stylePatch.fontSize)
      : undefined
  if (normalizedFontSize !== undefined) {
    const minHeightPx = Math.ceil(normalizedFontSize * 1.333 * 1.35 + 8)
    for (let r = norm.startRow; r <= norm.endRow; r++) {
      const curHeight = nextRowHeights[r] ?? 26
      if (minHeightPx > curHeight) {
        if (nextRowHeights === sheet.rowHeights) {
          nextRowHeights = { ...sheet.rowHeights }
        }
        nextRowHeights[r] = minHeightPx
      }
    }
  }

  const nextSheet: SpreadsheetSheetData = {
    ...sheet,
    cells: nextCells,
    rowHeights: nextRowHeights,
    rowCount: Math.max(sheet.rowCount, norm.endRow + 1),
    colCount: Math.max(sheet.colCount, norm.endCol + 1)
  }
  return replaceSheet(wb, sheetIndex, nextSheet)
}

/** Expand a cell range until it fully covers any overlapping merged cells. */
function expandRangeForMerges(
  range: CellRange,
  merges: readonly SpreadsheetMergeRange[]
): CellRange {
  let { startRow, startCol, endRow, endCol } = normalizeCellRange(range)
  let expanded = true
  while (expanded) {
    expanded = false
    for (const m of merges) {
      if (
        m.startRow <= endRow &&
        m.endRow >= startRow &&
        m.startCol <= endCol &&
        m.endCol >= startCol
      ) {
        if (m.startRow < startRow) {
          startRow = m.startRow
          expanded = true
        }
        if (m.endRow > endRow) {
          endRow = m.endRow
          expanded = true
        }
        if (m.startCol < startCol) {
          startCol = m.startCol
          expanded = true
        }
        if (m.endCol > endCol) {
          endCol = m.endCol
          expanded = true
        }
      }
    }
  }
  return { startRow, startCol, endRow, endCol }
}

/** Apply a perimeter-aware border preset across `range`, respecting merged cells atomically. */
export function applyRangeBorders(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  range: CellRange,
  preset: SpreadsheetBorderPreset,
  side?: Partial<SpreadsheetBorderSide>
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb

  const expanded = expandRangeForMerges(range, sheet.merges)
  const { startRow, startCol, endRow, endCol } = expanded

  const baseSide: SpreadsheetBorderSide = normalizeBorderSide({
    style: side?.style ?? 'thin',
    color: side?.color
  })!
  const thinColorSide: SpreadsheetBorderSide = normalizeBorderSide({
    style: 'thin',
    color: side?.color
  })!
  const doubleColorSide: SpreadsheetBorderSide = normalizeBorderSide({
    style: 'double',
    color: side?.color
  })!

  const mergeByAnchor = new Map<string, SpreadsheetMergeRange>()
  const coveredCells = new Set<string>()
  for (const m of sheet.merges) {
    mergeByAnchor.set(`${m.startRow}:${m.startCol}`, m)
    for (let r = m.startRow; r <= m.endRow; r++) {
      for (let c = m.startCol; c <= m.endCol; c++) {
        if (r === m.startRow && c === m.startCol) continue
        coveredCells.add(`${r}:${c}`)
      }
    }
  }

  const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }
  let changed = false

  for (let r = startRow; r <= endRow; r++) {
    for (let c = startCol; c <= endCol; c++) {
      const key = `${r}:${c}`
      if (coveredCells.has(key)) continue
      const merge = mergeByAnchor.get(key)
      const uStartRow = merge ? merge.startRow : r
      const uEndRow = merge ? merge.endRow : r
      const uStartCol = merge ? merge.startCol : c
      const uEndCol = merge ? merge.endCol : c

      let borderPatch: SpreadsheetCellBorders | undefined
      let replaceAll = false

      switch (preset) {
        case 'none':
          borderPatch = undefined
          replaceAll = true
          break
        case 'all':
          borderPatch = {
            top: { ...baseSide },
            right: { ...baseSide },
            bottom: { ...baseSide },
            left: { ...baseSide }
          }
          break
        case 'outer': {
          const b: SpreadsheetCellBorders = {}
          if (uStartRow === startRow) b.top = { ...baseSide }
          if (uEndRow === endRow) b.bottom = { ...baseSide }
          if (uStartCol === startCol) b.left = { ...baseSide }
          if (uEndCol === endCol) b.right = { ...baseSide }
          if (Object.keys(b).length === 0) continue
          borderPatch = b
          break
        }
        case 'inner': {
          const b: SpreadsheetCellBorders = {}
          if (uStartRow > startRow) b.top = { ...baseSide }
          if (uEndRow < endRow) b.bottom = { ...baseSide }
          if (uStartCol > startCol) b.left = { ...baseSide }
          if (uEndCol < endCol) b.right = { ...baseSide }
          if (Object.keys(b).length === 0) continue
          borderPatch = b
          break
        }
        case 'top':
          if (uStartRow !== startRow) continue
          borderPatch = { top: { ...baseSide } }
          break
        case 'bottom':
          if (uEndRow !== endRow) continue
          borderPatch = { bottom: { ...baseSide } }
          break
        case 'left':
          if (uStartCol !== startCol) continue
          borderPatch = { left: { ...baseSide } }
          break
        case 'right':
          if (uEndCol !== endCol) continue
          borderPatch = { right: { ...baseSide } }
          break
        case 'topAndBottom': {
          const b: SpreadsheetCellBorders = {}
          if (uStartRow === startRow) b.top = { ...baseSide }
          if (uEndRow === endRow) b.bottom = { ...baseSide }
          if (Object.keys(b).length === 0) continue
          borderPatch = b
          break
        }
        case 'topAndDoubleBottom': {
          const b: SpreadsheetCellBorders = {}
          if (uStartRow === startRow) b.top = { ...thinColorSide }
          if (uEndRow === endRow) b.bottom = { ...doubleColorSide }
          if (Object.keys(b).length === 0) continue
          borderPatch = b
          break
        }
      }

      const address = formatCellRef(r, c)
      const existing = nextCells[address]
      const patch: Partial<SpreadsheetCellStyle> = replaceAll
        ? { borders: undefined }
        : { borders: borderPatch }
      const mergedStyle = mergeStylePatch(existing?.style, patch)
      if (!existing && !mergedStyle) continue

      const nextCell: SpreadsheetCellData = existing ? { ...existing } : {}
      if (mergedStyle) {
        nextCell.style = mergedStyle
      } else {
        delete nextCell.style
      }
      if (isCellCompletelyEmpty(nextCell)) {
        delete nextCells[address]
      } else {
        nextCells[address] = nextCell
      }
      changed = true
    }
  }

  if (!changed) return wb
  return replaceSheet(wb, sheetIndex, {
    ...sheet,
    cells: nextCells,
    rowCount: Math.max(sheet.rowCount, endRow + 1),
    colCount: Math.max(sheet.colCount, endCol + 1)
  })
}

/** Clear all cell styling across `range` while preserving values and formulas. */
export function clearRangeFormatting(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  range: CellRange
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb

  const norm = normalizeCellRange(range)
  const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }
  let changed = false

  for (let r = norm.startRow; r <= norm.endRow; r++) {
    for (let c = norm.startCol; c <= norm.endCol; c++) {
      const address = formatCellRef(r, c)
      const existing = nextCells[address]
      if (!existing || !existing.style) continue

      const hadNumFmt = Boolean(existing.style.numFmt)
      const nextCell: SpreadsheetCellData = { ...existing }
      delete nextCell.style
      if (hadNumFmt && nextCell.value !== undefined) {
        nextCell.display = formatCellDisplay(nextCell.value, undefined)
      }
      if (isCellCompletelyEmpty(nextCell)) {
        delete nextCells[address]
      } else {
        nextCells[address] = nextCell
      }
      changed = true
    }
  }

  if (!changed) return wb
  return replaceSheet(wb, sheetIndex, { ...sheet, cells: nextCells })
}

/** Toggle merging for `range`: unmerges any overlapping merges, or merges a multi-cell range. */
export function toggleMergeRange(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  range: CellRange
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb

  const norm = normalizeCellRange(range)
  const remaining = sheet.merges.filter((m) => !rangesOverlap(m, norm))
  if (remaining.length !== sheet.merges.length) {
    return replaceSheet(wb, sheetIndex, { ...sheet, merges: remaining })
  }

  if (norm.startRow === norm.endRow && norm.startCol === norm.endCol) {
    return wb
  }
  const nextMerges: SpreadsheetMergeRange[] = [...sheet.merges, norm]
  return replaceSheet(wb, sheetIndex, { ...sheet, merges: nextMerges })
}

/** Insert `count` blank rows at `atRow`, shifting cells, merges, row heights, and formula references in one pass. */
export function insertRows(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  atRow: number,
  count: number,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const n = Math.floor(count)
  if (!Number.isFinite(n) || n <= 0) return wb
  return shiftSheetAxis(wb, sheetIndex, 'row', Math.max(0, atRow), n, options)
}

/** Delete `count` rows starting at `atRow`, shifting cells, merges, row heights, and formula references in one pass. */
export function deleteRows(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  atRow: number,
  count: number,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const n = Math.floor(count)
  if (!Number.isFinite(n) || n <= 0) return wb
  return shiftSheetAxis(wb, sheetIndex, 'row', Math.max(0, atRow), -n, options)
}

/** Insert `count` blank columns at `atCol`, shifting cells, merges, column widths, and formula references in one pass. */
export function insertCols(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  atCol: number,
  count: number,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const n = Math.floor(count)
  if (!Number.isFinite(n) || n <= 0) return wb
  return shiftSheetAxis(wb, sheetIndex, 'col', Math.max(0, atCol), n, options)
}

/** Delete `count` columns starting at `atCol`, shifting cells, merges, column widths, and formula references in one pass. */
export function deleteCols(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  atCol: number,
  count: number,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const n = Math.floor(count)
  if (!Number.isFinite(n) || n <= 0) return wb
  return shiftSheetAxis(wb, sheetIndex, 'col', Math.max(0, atCol), -n, options)
}

/** Insert a blank row at `atRow`, shifting cells, merges, row heights, and formula references. */
export function insertRow(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  atRow: number,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  return insertRows(wb, sheetIndex, atRow, 1, options)
}

/** Delete the row at `atRow`, shifting cells, merges, row heights, and formula references. */
export function deleteRow(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  atRow: number,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  return deleteRows(wb, sheetIndex, atRow, 1, options)
}

/** Insert a blank column at `atCol`, shifting cells, merges, column widths, and formula references. */
export function insertCol(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  atCol: number,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  return insertCols(wb, sheetIndex, atCol, 1, options)
}

/** Delete the column at `atCol`, shifting cells, merges, column widths, and formula references. */
export function deleteCol(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  atCol: number,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  return deleteCols(wb, sheetIndex, atCol, 1, options)
}

/**
 * Sort rows in a sheet (or within an optional `range`) by values in `col`.
 * Empty cells always sort to the bottom regardless of sort direction.
 */
export function sortSheetByColumn(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  col: number,
  direction: SortDirection,
  range?: CellRange,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet || col < 0) return wb

  const bounds = range ? normalizeCellRange(range) : detectPopulatedBounds(sheet)
  if (!bounds || bounds.endRow <= bounds.startRow) return wb

  interface SortRowEntry {
    originalRow: number
    sortValue: SpreadsheetCellValue | undefined
    rowCells: Array<{ col: number; cell: SpreadsheetCellData }>
  }

  const rows: SortRowEntry[] = []
  for (let r = bounds.startRow; r <= bounds.endRow; r++) {
    const keyCell = sheet.cells[formatCellRef(r, col)]
    const rowCells: Array<{ col: number; cell: SpreadsheetCellData }> = []
    for (let c = bounds.startCol; c <= bounds.endCol; c++) {
      const cell = sheet.cells[formatCellRef(r, c)]
      if (cell) rowCells.push({ col: c, cell })
    }
    rows.push({
      originalRow: r,
      sortValue: keyCell?.value,
      rowCells
    })
  }

  const dirMultiplier = direction === 'asc' ? 1 : -1
  rows.sort((a, b) => {
    const aEmpty = isEmptySortValue(a.sortValue)
    const bEmpty = isEmptySortValue(b.sortValue)
    if (aEmpty && bEmpty) return a.originalRow - b.originalRow
    if (aEmpty) return 1
    if (bEmpty) return -1
    const cmp = compareCellValues(a.sortValue!, b.sortValue!)
    if (cmp !== 0) return cmp * dirMultiplier
    return a.originalRow - b.originalRow
  })

  const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }
  for (let r = bounds.startRow; r <= bounds.endRow; r++) {
    for (let c = bounds.startCol; c <= bounds.endCol; c++) {
      delete nextCells[formatCellRef(r, c)]
    }
  }
  for (let i = 0; i < rows.length; i++) {
    const targetRow = bounds.startRow + i
    const entry = rows[i]!
    for (const item of entry.rowCells) {
      nextCells[formatCellRef(targetRow, item.col)] = { ...item.cell }
    }
  }

  const updated = replaceSheet(wb, sheetIndex, { ...sheet, cells: nextCells })
  return options?.recalculate === false ? updated : recalculateWorkbook(updated)
}

/** Add a new empty sheet with an optional name (auto-disambiguated if taken) and activate it. */
export function addSheet(wb: SpreadsheetWorkbookData, name?: string): SpreadsheetWorkbookData {
  const sheetName = makeUniqueSheetName(wb.sheets, name?.trim() || nextDefaultSheetName(wb.sheets))
  const newSheet: SpreadsheetSheetData = {
    name: sheetName,
    cells: {},
    merges: [],
    colWidths: {},
    rowHeights: {},
    rowCount: DEFAULT_NEW_SHEET_ROWS,
    colCount: DEFAULT_NEW_SHEET_COLS
  }
  return {
    ...wb,
    sheets: [...wb.sheets, newSheet],
    activeSheetIndex: wb.sheets.length
  }
}

/** Rename a sheet and rewrite explicit cross-sheet formula references across the workbook. */
export function renameSheet(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  newName: string,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const target = wb.sheets[sheetIndex]
  const trimmed = newName.trim()
  if (!target || !trimmed) return wb
  if (target.name === trimmed) return wb

  const lower = trimmed.toLowerCase()
  const conflict = wb.sheets.some((s, idx) => idx !== sheetIndex && s.name.toLowerCase() === lower)
  if (conflict) return wb

  const oldName = target.name
  const nextSheets = wb.sheets.map((sheet, idx) => {
    const updatedCells: Record<string, SpreadsheetCellData> = {}
    for (const [address, cell] of Object.entries(sheet.cells)) {
      if (cell.formula && cell.formula.startsWith('=')) {
        updatedCells[address] = {
          ...cell,
          formula: renameSheetInFormula(cell.formula, oldName, trimmed)
        }
      } else {
        updatedCells[address] = { ...cell }
      }
    }
    const updatedValidations = renameSheetInDataValidations(
      sheet.dataValidations,
      oldName,
      trimmed
    )
    const updatedConditionalFormats = renameSheetInConditionalFormats(
      sheet.conditionalFormats,
      oldName,
      trimmed
    )
    const updatedCharts = renameSheetInCharts(sheet.charts, oldName, trimmed)
    const nextSheet: SpreadsheetSheetData = {
      ...sheet,
      name: idx === sheetIndex ? trimmed : sheet.name,
      cells: updatedCells
    }
    if (updatedValidations) {
      nextSheet.dataValidations = updatedValidations
    } else {
      delete nextSheet.dataValidations
    }
    if (updatedConditionalFormats) {
      nextSheet.conditionalFormats = updatedConditionalFormats
    } else {
      delete nextSheet.conditionalFormats
    }
    if (updatedCharts) {
      nextSheet.charts = updatedCharts
    } else {
      delete nextSheet.charts
    }
    return nextSheet
  })

  const updatedDefinedNames = wb.definedNames?.map((dn) => ({
    ...dn,
    formula: renameSheetInFormula(dn.formula, oldName, trimmed)
  }))

  const updated: SpreadsheetWorkbookData = {
    ...wb,
    sheets: nextSheets,
    ...(updatedDefinedNames && updatedDefinedNames.length > 0
      ? { definedNames: updatedDefinedNames }
      : {})
  }
  return options?.recalculate === false ? updated : recalculateWorkbook(updated)
}

/** Delete the sheet at `sheetIndex` (no-op if it is the last remaining sheet) and recalculate. */
export function deleteSheet(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  if (wb.sheets.length <= 1 || sheetIndex < 0 || sheetIndex >= wb.sheets.length) {
    return wb
  }
  const nextSheets = wb.sheets.filter((_, idx) => idx !== sheetIndex)
  const currentActive = wb.activeSheetIndex ?? 0
  let nextActive = currentActive
  if (currentActive > sheetIndex) {
    nextActive = currentActive - 1
  } else if (currentActive >= nextSheets.length) {
    nextActive = nextSheets.length - 1
  }
  const nextDefinedNames = wb.definedNames
    ? wb.definedNames
        .filter((dn) => dn.localSheetId !== sheetIndex)
        .map((dn) =>
          dn.localSheetId !== undefined && dn.localSheetId > sheetIndex
            ? { ...dn, localSheetId: dn.localSheetId - 1 }
            : { ...dn }
        )
    : undefined

  const updated: SpreadsheetWorkbookData = {
    ...wb,
    sheets: nextSheets,
    activeSheetIndex: nextActive
  }
  if (nextDefinedNames && nextDefinedNames.length > 0) {
    updated.definedNames = nextDefinedNames
  } else {
    delete updated.definedNames
  }
  return options?.recalculate === false ? updated : recalculateWorkbook(updated)
}

/** Duplicate the sheet at `sheetIndex` right after it with a unique copy name. */
export function duplicateSheet(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const source = wb.sheets[sheetIndex]
  if (!source) return wb

  const copyName = makeUniqueCopyName(wb.sheets, source.name)
  const copiedCells: Record<string, SpreadsheetCellData> = {}
  for (const [address, cell] of Object.entries(source.cells)) {
    copiedCells[address] = {
      ...cell,
      style: cell.style ? cloneCellStyle(cell.style) : undefined
    }
  }
  const copiedSheet: SpreadsheetSheetData = {
    name: copyName,
    cells: copiedCells,
    merges: source.merges.map((m) => ({ ...m })),
    colWidths: { ...source.colWidths },
    rowHeights: { ...source.rowHeights },
    rowCount: source.rowCount,
    colCount: source.colCount,
    ...(source.autoFilter
      ? {
          autoFilter: {
            range: { ...source.autoFilter.range },
            columns: { ...source.autoFilter.columns },
            ...(source.autoFilter.sort ? { sort: { ...source.autoFilter.sort } } : {})
          }
        }
      : {}),
    ...(source.freezePane && (source.freezePane.rows > 0 || source.freezePane.cols > 0)
      ? { freezePane: { rows: source.freezePane.rows, cols: source.freezePane.cols } }
      : {}),
    ...(source.hiddenRows && source.hiddenRows.length > 0
      ? { hiddenRows: [...source.hiddenRows] }
      : {}),
    ...(source.hiddenCols && source.hiddenCols.length > 0
      ? { hiddenCols: [...source.hiddenCols] }
      : {}),
    ...(source.dataValidations && source.dataValidations.length > 0
      ? { dataValidations: cloneDataValidations(source.dataValidations) }
      : {}),
    ...(source.conditionalFormats && source.conditionalFormats.length > 0
      ? { conditionalFormats: cloneConditionalFormats(source.conditionalFormats) }
      : {})
  }

  // Clone tables with fresh workbook-unique IDs and unique names (leaving explicit Table1[...] refs untouched per Excel)
  if (source.tables && source.tables.length > 0) {
    let tempWb: SpreadsheetWorkbookData = {
      ...wb,
      sheets: [...wb.sheets, copiedSheet]
    }
    const clonedTables: SpreadsheetTable[] = []
    for (const srcTbl of source.tables) {
      const newId = generateNextTableId(tempWb)
      const newName = generateDefaultTableName(tempWb)
      const cloned: SpreadsheetTable = cloneTable(srcTbl)
      cloned.id = newId
      cloned.name = newName
      cloned.displayName = newName
      clonedTables.push(cloned)
      tempWb = {
        ...tempWb,
        sheets: [...tempWb.sheets.slice(0, -1), { ...copiedSheet, tables: clonedTables }]
      }
    }
    copiedSheet.tables = clonedTables
  }

  // Clone charts with fresh workbook-unique IDs, preserving ooxmlSourcePath provenance for raw copy on patch save
  if (source.charts && source.charts.length > 0) {
    let tempWb: SpreadsheetWorkbookData = {
      ...wb,
      sheets: [...wb.sheets, copiedSheet]
    }
    const clonedCharts: SpreadsheetChart[] = []
    for (const srcChart of source.charts) {
      const cloned = cloneChart(srcChart)
      cloned.id = generateNextChartId(tempWb)
      clonedCharts.push(cloned)
      tempWb = {
        ...tempWb,
        sheets: [...tempWb.sheets.slice(0, -1), { ...copiedSheet, charts: clonedCharts }]
      }
    }
    copiedSheet.charts = clonedCharts
  }

  const nextSheets = [
    ...wb.sheets.slice(0, sheetIndex + 1),
    copiedSheet,
    ...wb.sheets.slice(sheetIndex + 1)
  ]
  let nextDefinedNames: SpreadsheetDefinedName[] | undefined
  if (wb.definedNames && wb.definedNames.length > 0) {
    nextDefinedNames = wb.definedNames.map((dn) =>
      dn.localSheetId !== undefined && dn.localSheetId > sheetIndex
        ? { ...dn, localSheetId: dn.localSheetId + 1 }
        : { ...dn }
    )
    for (const dn of wb.definedNames) {
      if (dn.localSheetId === sheetIndex && !isBuiltInDefinedName(dn) && !dn.hidden) {
        nextDefinedNames.push({
          ...dn,
          ...(dn.ooxmlAttrs ? { ooxmlAttrs: { ...dn.ooxmlAttrs } } : {}),
          localSheetId: sheetIndex + 1,
          formula: renameSheetInFormula(dn.formula, source.name, copyName)
        })
      }
    }
  }
  const updated: SpreadsheetWorkbookData = {
    ...wb,
    sheets: nextSheets,
    activeSheetIndex: sheetIndex + 1,
    ...(nextDefinedNames && nextDefinedNames.length > 0
      ? { definedNames: nextDefinedNames }
      : {})
  }
  return options?.recalculate === false ? updated : recalculateWorkbook(updated)
}

/** Reorder a sheet from `fromIndex` to `toIndex`, keeping `activeSheetIndex` and `definedNames` tracking the moved sheet. */
export function reorderSheet(
  wb: SpreadsheetWorkbookData,
  fromIndex: number,
  toIndex: number
): SpreadsheetWorkbookData {
  const count = wb.sheets.length
  if (fromIndex < 0 || fromIndex >= count || toIndex < 0 || toIndex >= count) return wb
  if (fromIndex === toIndex) return wb

  const nextSheets = [...wb.sheets]
  const [moved] = nextSheets.splice(fromIndex, 1)
  nextSheets.splice(toIndex, 0, moved!)

  const remapIndex = (idx: number): number => {
    if (idx === fromIndex) return toIndex
    if (fromIndex < idx && idx <= toIndex) return idx - 1
    if (toIndex <= idx && idx < fromIndex) return idx + 1
    return idx
  }

  const nextActive = remapIndex(wb.activeSheetIndex ?? 0)
  const nextDefinedNames = wb.definedNames?.map((dn) =>
    dn.localSheetId !== undefined
      ? { ...dn, localSheetId: remapIndex(dn.localSheetId) }
      : { ...dn }
  )

  return {
    ...wb,
    sheets: nextSheets,
    activeSheetIndex: nextActive,
    ...(nextDefinedNames && nextDefinedNames.length > 0
      ? { definedNames: nextDefinedNames }
      : {})
  }
}

/** Set the display width (in pixels) for a column on a sheet. */
export function setColWidth(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  col: number,
  width: number
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet || col < 0 || !Number.isFinite(width)) return wb
  const clamped = Math.max(1, width)
  return replaceSheet(wb, sheetIndex, {
    ...sheet,
    colWidths: { ...sheet.colWidths, [col]: clamped }
  })
}

/** Set the display height (in pixels) for a row on a sheet. */
export function setRowHeight(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  row: number,
  height: number
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet || row < 0 || !Number.isFinite(height)) return wb
  const clamped = Math.max(1, height)
  return replaceSheet(wb, sheetIndex, {
    ...sheet,
    rowHeights: { ...sheet.rowHeights, [row]: clamped }
  })
}

/**
 * Copy or tile `sourceRange` into `targetRange` (Excel-style drag-fill / copy-paste),
 * automatically shifting relative (non-`$`) row & column references in formulas.
 */
export function copyRangeWithFormulaShift(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  sourceRange: CellRange,
  targetRange: CellRange,
  options?: { copyStyles?: boolean; recalculate?: boolean }
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb

  const src = normalizeCellRange(sourceRange)
  const dst = normalizeCellRange(targetRange)
  const srcRows = src.endRow - src.startRow + 1
  const srcCols = src.endCol - src.startCol + 1
  const copyStyles = options?.copyStyles ?? true

  // Snapshot source cells first so overlapping source/target ranges work cleanly.
  const snapshot: Array<Array<SpreadsheetCellData | undefined>> = []
  for (let dr = 0; dr < srcRows; dr++) {
    const rowArr: Array<SpreadsheetCellData | undefined> = []
    for (let dc = 0; dc < srcCols; dc++) {
      rowArr.push(sheet.cells[formatCellRef(src.startRow + dr, src.startCol + dc)])
    }
    snapshot.push(rowArr)
  }

  const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }
  let maxRow = sheet.rowCount
  let maxCol = sheet.colCount

  for (let r = dst.startRow; r <= dst.endRow; r++) {
    const srOffset = (r - dst.startRow) % srcRows
    const srcRow = src.startRow + srOffset
    const rowDelta = r - srcRow
    for (let c = dst.startCol; c <= dst.endCol; c++) {
      const scOffset = (c - dst.startCol) % srcCols
      const srcCol = src.startCol + scOffset
      const colDelta = c - srcCol
      const srcCell = snapshot[srOffset]![scOffset]
      const dstAddr = formatCellRef(r, c)
      const existingDst = nextCells[dstAddr]

      if (!srcCell) {
        if (!copyStyles && existingDst?.style && Object.keys(existingDst.style).length > 0) {
          nextCells[dstAddr] = { style: cloneCellStyle(existingDst.style) }
        } else {
          delete nextCells[dstAddr]
        }
        continue
      }

      const nextStyle = copyStyles
        ? srcCell.style
          ? cloneCellStyle(srcCell.style)
          : undefined
        : existingDst?.style
          ? cloneCellStyle(existingDst.style)
          : undefined

      const nextCell: SpreadsheetCellData = {}
      if (srcCell.formula !== undefined && srcCell.formula.startsWith('=')) {
        nextCell.formula = shiftRelativeCellRefs(srcCell.formula, rowDelta, colDelta)
      } else {
        if (srcCell.value !== undefined) nextCell.value = srcCell.value
        if (srcCell.display !== undefined) nextCell.display = srcCell.display
      }
      if (nextStyle && Object.keys(nextStyle).length > 0) {
        nextCell.style = nextStyle
      }

      if (isCellCompletelyEmpty(nextCell)) {
        delete nextCells[dstAddr]
      } else {
        nextCells[dstAddr] = nextCell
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
  return options?.recalculate === false ? updated : recalculateWorkbook(updated)
}

/**
 * Estimate and set comfortable column pixel widths from populated cell display text.
 * If `cols` is omitted, auto-fits every column with at least one populated cell.
 */
export function autoFitColumnWidths(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  cols?: number[]
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb

  const targetColSet = cols ? new Set(cols.filter((c) => Number.isInteger(c) && c >= 0)) : null
  const maxLenByCol = new Map<number, number>()
  const headerFilterCols = sheet.autoFilter
    ? new Set<number>(
        Array.from(
          { length: sheet.autoFilter.range.endCol - sheet.autoFilter.range.startCol + 1 },
          (_, i) => sheet.autoFilter!.range.startCol + i
        )
      )
    : null

  for (const [address, cell] of Object.entries(sheet.cells)) {
    const coord = parseCellRef(address)
    if (!coord) continue
    if (targetColSet && !targetColSet.has(coord.col)) continue
    const text =
      cell.display !== undefined
        ? cell.display
        : cell.value !== undefined && cell.value !== null
          ? formatCellDisplay(cell.value, cell.style?.numFmt)
          : ''
    if (!text) continue
    const longestLine = text
      .split(/\r?\n/)
      .reduce((acc, line) => Math.max(acc, line.length), 0)
    const prev = maxLenByCol.get(coord.col) ?? 0
    if (longestLine > prev) maxLenByCol.set(coord.col, longestLine)
  }

  if (maxLenByCol.size === 0) return wb

  const nextWidths: Record<number, number> = { ...sheet.colWidths }
  for (const [col, charLen] of maxLenByCol.entries()) {
    const extraFilterPx = headerFilterCols?.has(col) ? 22 : 0
    const estimated = Math.round(charLen * 7.8 + 26 + extraFilterPx)
    nextWidths[col] = Math.min(420, Math.max(64, estimated))
  }

  return replaceSheet(wb, sheetIndex, {
    ...sheet,
    colWidths: nextWidths
  })
}

/**
 * Serialize a cell range to TSV interoperable with Excel and Google Sheets.
 * Fields containing tabs, newlines, or double quotes are quoted with doubled internal quotes.
 */
/** Set or clear frozen top rows / left columns on `sheetIndex`. */
export function setFreezePane(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  freezePane: SpreadsheetFreezePane | null
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb
  const rows = freezePane && Number.isFinite(freezePane.rows) ? Math.max(0, Math.floor(freezePane.rows)) : 0
  const cols = freezePane && Number.isFinite(freezePane.cols) ? Math.max(0, Math.floor(freezePane.cols)) : 0

  const nextSheet: SpreadsheetSheetData = { ...sheet }
  if (rows > 0 || cols > 0) {
    nextSheet.freezePane = { rows, cols }
  } else {
    delete nextSheet.freezePane
  }
  return replaceSheet(wb, sheetIndex, nextSheet)
}

/** Hide one or more 0-based columns on `sheetIndex` (refuses to hide every column on the sheet). */
export function hideCols(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  cols: readonly number[]
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet || cols.length === 0) return wb
  const merged = new Set<number>(sheet.hiddenCols ?? [])
  for (const c of cols) {
    if (Number.isInteger(c) && c >= 0) merged.add(c)
  }
  const visibleLimit = Math.max(sheet.colCount, DEFAULT_NEW_SHEET_COLS)
  let anyVisible = false
  for (let c = 0; c < visibleLimit; c++) {
    if (!merged.has(c)) {
      anyVisible = true
      break
    }
  }
  if (!anyVisible) return wb
  const sorted = [...merged].sort((a, b) => a - b)
  return replaceSheet(wb, sheetIndex, { ...sheet, hiddenCols: sorted })
}

/** Unhide specified 0-based columns (or all hidden columns when `cols` is omitted). */
export function unhideCols(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  cols?: readonly number[]
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet || !sheet.hiddenCols || sheet.hiddenCols.length === 0) return wb
  const nextSheet: SpreadsheetSheetData = { ...sheet }
  if (!cols) {
    delete nextSheet.hiddenCols
  } else {
    const toUnhide = new Set(cols)
    const remaining = sheet.hiddenCols.filter((c) => !toUnhide.has(c))
    if (remaining.length > 0) nextSheet.hiddenCols = remaining
    else delete nextSheet.hiddenCols
  }
  return replaceSheet(wb, sheetIndex, nextSheet)
}

/** Hide one or more 0-based rows on `sheetIndex` (refuses to hide every row on the sheet). */
export function hideRows(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  rows: readonly number[]
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet || rows.length === 0) return wb
  const merged = new Set<number>(sheet.hiddenRows ?? [])
  for (const r of rows) {
    if (Number.isInteger(r) && r >= 0) merged.add(r)
  }
  const visibleLimit = Math.max(sheet.rowCount, DEFAULT_NEW_SHEET_ROWS)
  let anyVisible = false
  for (let r = 0; r < visibleLimit; r++) {
    if (!merged.has(r)) {
      anyVisible = true
      break
    }
  }
  if (!anyVisible) return wb
  const sorted = [...merged].sort((a, b) => a - b)
  return replaceSheet(wb, sheetIndex, { ...sheet, hiddenRows: sorted })
}

/** Unhide specified 0-based rows (or all hidden rows when `rows` is omitted). */
export function unhideRows(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  rows?: readonly number[]
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet || !sheet.hiddenRows || sheet.hiddenRows.length === 0) return wb
  const nextSheet: SpreadsheetSheetData = { ...sheet }
  if (!rows) {
    delete nextSheet.hiddenRows
  } else {
    const toUnhide = new Set(rows)
    const remaining = sheet.hiddenRows.filter((r) => !toUnhide.has(r))
    if (remaining.length > 0) nextSheet.hiddenRows = remaining
    else delete nextSheet.hiddenRows
  }
  return replaceSheet(wb, sheetIndex, nextSheet)
}

export function serializeRangeToTsv(
  sheet: SpreadsheetSheetData,
  range: CellRange,
  options?: { skipHiddenRows?: boolean; skipHiddenCols?: boolean }
): string {
  const norm = normalizeCellRange(range)
  const hiddenRowSet =
    options?.skipHiddenRows && sheet.hiddenRows && sheet.hiddenRows.length > 0
      ? new Set(sheet.hiddenRows)
      : null
  const hiddenColSet =
    options?.skipHiddenCols && sheet.hiddenCols && sheet.hiddenCols.length > 0
      ? new Set(sheet.hiddenCols)
      : null
  const lines: string[] = []
  for (let r = norm.startRow; r <= norm.endRow; r++) {
    if (hiddenRowSet?.has(r)) continue
    const cols: string[] = []
    for (let c = norm.startCol; c <= norm.endCol; c++) {
      if (hiddenColSet?.has(c)) continue
      const cell = sheet.cells[formatCellRef(r, c)]
      const text = cell
        ? (cell.display ?? formatCellDisplay(cell.value, cell.style?.numFmt))
        : ''
      cols.push(escapeTsvField(text))
    }
    lines.push(cols.join('\t'))
  }
  return lines.join('\n')
}

/**
 * Parse a TSV clipboard string (handling quoted fields, embedded newlines, and escaped quotes)
 * and paste it starting at `(anchorRow, anchorCol)`, then recalculate the workbook.
 */
export function pasteTsvIntoRange(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  anchorRow: number,
  anchorCol: number,
  tsv: string
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet || anchorRow < 0 || anchorCol < 0) return wb

  const grid = parseTsvGrid(tsv)
  if (grid.length === 0) return wb

  const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }
  let maxRow = sheet.rowCount
  let maxCol = sheet.colCount

  for (let rOffset = 0; rOffset < grid.length; rOffset++) {
    const rowValues = grid[rOffset]!
    const targetRow = anchorRow + rOffset
    for (let cOffset = 0; cOffset < rowValues.length; cOffset++) {
      const targetCol = anchorCol + cOffset
      const address = formatCellRef(targetRow, targetCol)
      applyRawInputToCellMap(nextCells, address, rowValues[cOffset]!)
      if (targetRow + 1 > maxRow) maxRow = targetRow + 1
      if (targetCol + 1 > maxCol) maxCol = targetCol + 1
    }
  }

  const nextSheet: SpreadsheetSheetData = {
    ...sheet,
    cells: nextCells,
    rowCount: maxRow,
    colCount: maxCol
  }
  return recalculateWorkbook(replaceSheet(wb, sheetIndex, nextSheet))
}

function shiftSheetAxis(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  axis: ShiftAxis,
  atIndex: number,
  delta: number,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const targetSheet = wb.sheets[sheetIndex]
  if (!targetSheet || delta === 0) return wb

  const targetName = targetSheet.name
  const delEnd = delta < 0 ? atIndex - delta - 1 : -1
  const nextSheets: SpreadsheetSheetData[] = wb.sheets.map((sheet, idx) => {
    if (idx !== sheetIndex) {
      const updatedCells: Record<string, SpreadsheetCellData> = {}
      for (const [address, cell] of Object.entries(sheet.cells)) {
        if (cell.formula && cell.formula.startsWith('=')) {
          updatedCells[address] = {
            ...cell,
            formula: shiftSheetFormulaRefs(cell.formula, targetName, axis, atIndex, delta)
          }
        } else {
          updatedCells[address] = { ...cell }
        }
      }
      const shiftedOtherValidations = shiftDataValidationsForAxis(
        sheet.dataValidations,
        axis,
        atIndex,
        delta,
        false,
        targetName
      )
      const shiftedOtherCfs = shiftConditionalFormatsForAxis(
        sheet.conditionalFormats,
        axis,
        atIndex,
        delta,
        false,
        targetName
      )
      const shiftedOtherCharts = shiftChartsForAxis(
        sheet.charts,
        axis,
        atIndex,
        delta,
        false,
        targetName
      )
      const nextOtherSheet: SpreadsheetSheetData = { ...sheet, cells: updatedCells }
      if (shiftedOtherValidations) {
        nextOtherSheet.dataValidations = shiftedOtherValidations
      } else {
        delete nextOtherSheet.dataValidations
      }
      if (shiftedOtherCfs) {
        nextOtherSheet.conditionalFormats = shiftedOtherCfs
      } else {
        delete nextOtherSheet.conditionalFormats
      }
      if (shiftedOtherCharts) {
        nextOtherSheet.charts = shiftedOtherCharts
      } else {
        delete nextOtherSheet.charts
      }
      return nextOtherSheet
    }

    const shiftedCells: Record<string, SpreadsheetCellData> = {}
    for (const [address, cell] of Object.entries(sheet.cells)) {
      const coord = parseCellRef(address)
      if (!coord) continue

      const axisVal = axis === 'row' ? coord.row : coord.col
      let nextAxisVal = axisVal
      if (delta > 0) {
        if (axisVal >= atIndex) nextAxisVal = axisVal + delta
      } else {
        if (axisVal >= atIndex && axisVal <= delEnd) continue
        if (axisVal > delEnd) nextAxisVal = axisVal + delta
      }

      const nextRow = axis === 'row' ? nextAxisVal : coord.row
      const nextCol = axis === 'col' ? nextAxisVal : coord.col
      const nextAddress = formatCellRef(nextRow, nextCol)

      let nextFormula = cell.formula
      if (nextFormula && nextFormula.startsWith('=')) {
        nextFormula = shiftFormulaRefs(nextFormula, axis, atIndex, delta)
        nextFormula = shiftSheetFormulaRefs(nextFormula, targetName, axis, atIndex, delta)
      }

      shiftedCells[nextAddress] =
        nextFormula !== undefined ? { ...cell, formula: nextFormula } : { ...cell }
    }

    const shiftedMerges = shiftMerges(sheet.merges, axis, atIndex, delta)
    const nextRowHeights =
      axis === 'row' ? shiftDimensionMap(sheet.rowHeights, atIndex, delta) : { ...sheet.rowHeights }
    const nextColWidths =
      axis === 'col' ? shiftDimensionMap(sheet.colWidths, atIndex, delta) : { ...sheet.colWidths }
    const nextRowCount =
      axis === 'row'
        ? delta > 0
          ? Math.max(sheet.rowCount + delta, atIndex + delta)
          : Math.max(1, sheet.rowCount + delta)
        : sheet.rowCount
    const nextColCount =
      axis === 'col'
        ? delta > 0
          ? Math.max(sheet.colCount + delta, atIndex + delta)
          : Math.max(1, sheet.colCount + delta)
        : sheet.colCount

    const shiftedAutoFilter = shiftAutoFilter(sheet.autoFilter, axis, atIndex, delta)
    const shiftedFreezePane = shiftFreezePane(sheet.freezePane, axis, atIndex, delta)
    const shiftedHiddenRows =
      axis === 'row' && sheet.hiddenRows
        ? shiftIndexList(sheet.hiddenRows, atIndex, delta)
        : sheet.hiddenRows
    const shiftedHiddenCols =
      axis === 'col' && sheet.hiddenCols
        ? shiftIndexList(sheet.hiddenCols, atIndex, delta)
        : sheet.hiddenCols
    const shiftedValidations = shiftDataValidationsForAxis(
      sheet.dataValidations,
      axis,
      atIndex,
      delta,
      true,
      targetName
    )
    const shiftedCfs = shiftConditionalFormatsForAxis(
      sheet.conditionalFormats,
      axis,
      atIndex,
      delta,
      true,
      targetName
    )
    const shiftedTables = shiftTablesForAxis(sheet.tables, axis, atIndex, delta, shiftedCells)
    const shiftedCharts = shiftChartsForAxis(sheet.charts, axis, atIndex, delta, true, targetName)

    const nextSheet: SpreadsheetSheetData = {
      ...sheet,
      cells: shiftedCells,
      merges: shiftedMerges,
      rowHeights: nextRowHeights,
      colWidths: nextColWidths,
      rowCount: nextRowCount,
      colCount: nextColCount
    }
    if (shiftedTables && shiftedTables.length > 0) {
      nextSheet.tables = shiftedTables
    } else {
      delete nextSheet.tables
    }
    if (shiftedCharts && shiftedCharts.length > 0) {
      nextSheet.charts = shiftedCharts
    } else {
      delete nextSheet.charts
    }
    if (shiftedAutoFilter) {
      nextSheet.autoFilter = shiftedAutoFilter
    } else {
      delete nextSheet.autoFilter
    }
    if (shiftedFreezePane) {
      nextSheet.freezePane = shiftedFreezePane
    } else {
      delete nextSheet.freezePane
    }
    if (shiftedHiddenRows && shiftedHiddenRows.length > 0) {
      nextSheet.hiddenRows = shiftedHiddenRows
    } else {
      delete nextSheet.hiddenRows
    }
    if (shiftedHiddenCols && shiftedHiddenCols.length > 0) {
      nextSheet.hiddenCols = shiftedHiddenCols
    } else {
      delete nextSheet.hiddenCols
    }
    if (shiftedValidations) {
      nextSheet.dataValidations = shiftedValidations
    } else {
      delete nextSheet.dataValidations
    }
    if (shiftedCfs) {
      nextSheet.conditionalFormats = shiftedCfs
    } else {
      delete nextSheet.conditionalFormats
    }
    return nextSheet
  })

  const nextDefinedNames = wb.definedNames?.map((dn) => {
    let formula = shiftSheetFormulaRefs(dn.formula, targetName, axis, atIndex, delta, {
      shiftAbsolute: true
    })
    if (dn.localSheetId === sheetIndex) {
      formula = shiftFormulaRefs(formula, axis, atIndex, delta, { shiftAbsolute: true })
    }
    return formula === dn.formula ? { ...dn } : { ...dn, formula }
  })

  const updated: SpreadsheetWorkbookData = {
    ...wb,
    sheets: nextSheets,
    ...(nextDefinedNames && nextDefinedNames.length > 0
      ? { definedNames: nextDefinedNames }
      : {})
  }
  return options?.recalculate === false ? updated : recalculateWorkbook(updated)
}

function shiftMerges(
  merges: SpreadsheetMergeRange[],
  axis: ShiftAxis,
  atIndex: number,
  delta: number
): SpreadsheetMergeRange[] {
  const result: SpreadsheetMergeRange[] = []
  const delEnd = delta < 0 ? atIndex - delta - 1 : -1
  for (const merge of merges) {
    const start = axis === 'row' ? merge.startRow : merge.startCol
    const end = axis === 'row' ? merge.endRow : merge.endCol
    let nextStart = start
    let nextEnd = end

    if (delta > 0) {
      if (start >= atIndex) {
        nextStart = start + delta
        nextEnd = end + delta
      } else if (end >= atIndex) {
        nextEnd = end + delta
      }
    } else {
      if (start > delEnd) nextStart = start + delta
      else if (start >= atIndex) nextStart = atIndex
      if (end > delEnd) nextEnd = end + delta
      else if (end >= atIndex) nextEnd = atIndex - 1
      if (nextEnd < nextStart) continue
    }

    const updated: SpreadsheetMergeRange =
      axis === 'row'
        ? { ...merge, startRow: nextStart, endRow: nextEnd }
        : { ...merge, startCol: nextStart, endCol: nextEnd }

    if (updated.endRow > updated.startRow || updated.endCol > updated.startCol) {
      result.push(updated)
    }
  }
  return result
}

function shiftDimensionMap(
  dims: Record<number, number>,
  atIndex: number,
  delta: number
): Record<number, number> {
  const next: Record<number, number> = {}
  const delEnd = delta < 0 ? atIndex - delta - 1 : -1
  for (const [keyStr, value] of Object.entries(dims)) {
    const idx = Number(keyStr)
    if (!Number.isInteger(idx) || idx < 0) continue
    if (delta > 0) {
      next[idx >= atIndex ? idx + delta : idx] = value
    } else {
      if (idx >= atIndex && idx <= delEnd) continue
      next[idx > delEnd ? idx + delta : idx] = value
    }
  }
  return next
}

function shiftIndexList(indices: number[], atIndex: number, delta: number): number[] {
  const next: number[] = []
  const delEnd = delta < 0 ? atIndex - delta - 1 : -1
  for (const idx of indices) {
    if (!Number.isInteger(idx) || idx < 0) continue
    if (delta > 0) {
      next.push(idx >= atIndex ? idx + delta : idx)
    } else {
      if (idx >= atIndex && idx <= delEnd) continue
      next.push(idx > delEnd ? idx + delta : idx)
    }
  }
  return next
}

function shiftFreezePane(
  freezePane: SpreadsheetFreezePane | undefined,
  axis: ShiftAxis,
  atIndex: number,
  delta: number
): SpreadsheetFreezePane | undefined {
  if (!freezePane) return undefined
  let nextRows = freezePane.rows
  let nextCols = freezePane.cols
  const count = axis === 'row' ? nextRows : nextCols

  if (count > 0) {
    let nextCount = count
    if (delta > 0) {
      if (atIndex < count) nextCount = count + delta
    } else {
      const delStart = atIndex
      const delEnd = atIndex - delta - 1
      const overlapStart = Math.max(0, delStart)
      const overlapEnd = Math.min(count - 1, delEnd)
      if (overlapEnd >= overlapStart) {
        nextCount = Math.max(0, count - (overlapEnd - overlapStart + 1))
      }
    }
    if (axis === 'row') nextRows = nextCount
    else nextCols = nextCount
  }

  return nextRows > 0 || nextCols > 0 ? { rows: nextRows, cols: nextCols } : undefined
}

function shiftAutoFilter(
  autoFilter: SpreadsheetSheetData['autoFilter'],
  axis: ShiftAxis,
  atIndex: number,
  delta: number
): SpreadsheetSheetData['autoFilter'] {
  if (!autoFilter) return undefined
  const delEnd = delta < 0 ? atIndex - delta - 1 : -1
  const { range } = autoFilter
  const start = axis === 'row' ? range.startRow : range.startCol
  const end = axis === 'row' ? range.endRow : range.endCol
  let nextStart = start
  let nextEnd = end

  if (delta > 0) {
    if (start >= atIndex) {
      nextStart = start + delta
      nextEnd = end + delta
    } else if (end >= atIndex) {
      nextEnd = end + delta
    }
  } else {
    if (start > delEnd) nextStart = start + delta
    else if (start >= atIndex) nextStart = atIndex
    if (end > delEnd) nextEnd = end + delta
    else if (end >= atIndex) nextEnd = atIndex - 1
    if (nextEnd < nextStart) return undefined
  }

  const nextRange: SpreadsheetMergeRange =
    axis === 'row'
      ? { ...range, startRow: nextStart, endRow: nextEnd }
      : { ...range, startCol: nextStart, endCol: nextEnd }

  const nextColumns: NonNullable<SpreadsheetSheetData['autoFilter']>['columns'] = {}
  for (const [colStr, filter] of Object.entries(autoFilter.columns)) {
    const col = Number(colStr)
    if (!Number.isInteger(col)) continue
    if (axis === 'col') {
      if (delta > 0) {
        nextColumns[col >= atIndex ? col + delta : col] = filter
      } else {
        if (col >= atIndex && col <= delEnd) continue
        nextColumns[col > delEnd ? col + delta : col] = filter
      }
    } else {
      nextColumns[col] = filter
    }
  }

  let nextSort = autoFilter.sort
  if (nextSort && axis === 'col') {
    if (delta > 0) {
      nextSort =
        nextSort.col >= atIndex ? { ...nextSort, col: nextSort.col + delta } : nextSort
    } else if (nextSort.col >= atIndex && nextSort.col <= delEnd) {
      nextSort = undefined
    } else if (nextSort.col > delEnd) {
      nextSort = { ...nextSort, col: nextSort.col + delta }
    }
  }

  return {
    range: nextRange,
    columns: nextColumns,
    ...(nextSort ? { sort: nextSort } : {})
  }
}

function applyRawInputToCellMap(
  cells: Record<string, SpreadsheetCellData>,
  address: string,
  rawInput: string
): void {
  const existing = cells[address]
  if (rawInput === '') {
    if (existing?.style && Object.keys(existing.style).length > 0) {
      cells[address] = { style: cloneCellStyle(existing.style) }
    } else {
      delete cells[address]
    }
    return
  }

  const baseStyle = existing?.style ? cloneCellStyle(existing.style) : undefined
  if (rawInput.startsWith('=')) {
    cells[address] = baseStyle
      ? { formula: rawInput, style: baseStyle }
      : { formula: rawInput }
    return
  }

  const parsedValue = parseLiteralInput(rawInput)
  const display = formatCellDisplay(parsedValue, baseStyle?.numFmt)
  cells[address] = baseStyle
    ? { value: parsedValue, display, style: baseStyle }
    : { value: parsedValue, display }
}

function parseLiteralInput(rawInput: string): SpreadsheetCellValue {
  const trimmed = rawInput.trim()
  const lower = trimmed.toLowerCase()
  if (lower === 'true') return true
  if (lower === 'false') return false
  if (NUMERIC_INPUT_RE.test(trimmed)) {
    const num = Number(trimmed)
    if (Number.isFinite(num)) return Object.is(num, -0) ? 0 : num
  }
  return rawInput
}

const VALID_BORDER_STYLES = new Set<SpreadsheetBorderStyle>([
  'thin',
  'medium',
  'thick',
  'dashed',
  'dotted',
  'double'
])

function clampFontSize(size: number): number {
  const clamped = Math.min(72, Math.max(6, size))
  return Math.round(clamped * 2) / 2
}

function normalizeStyleHexColor(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const match6 = /^#?([0-9a-fA-F]{6})$/.exec(trimmed)
  if (match6) return `#${match6[1]!.toUpperCase()}`
  const match3 = /^#?([0-9a-fA-F]{3})$/.exec(trimmed)
  if (match3) {
    const [r, g, b] = match3[1]!.toUpperCase().split('')
    return `#${r}${r}${g}${g}${b}${b}`
  }
  return undefined
}

function normalizeBorderSide(
  raw: Partial<SpreadsheetBorderSide> | undefined
): SpreadsheetBorderSide | undefined {
  if (!raw || typeof raw.style !== 'string') return undefined
  if (!VALID_BORDER_STYLES.has(raw.style as SpreadsheetBorderStyle)) return undefined
  const color = normalizeStyleHexColor(raw.color)
  return color
    ? { style: raw.style as SpreadsheetBorderStyle, color }
    : { style: raw.style as SpreadsheetBorderStyle }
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

function cloneCellStyle(style: SpreadsheetCellStyle): SpreadsheetCellStyle {
  const copy: SpreadsheetCellStyle = { ...style }
  if (style.borders) {
    const clonedBorders = cloneCellBorders(style.borders)
    if (clonedBorders) copy.borders = clonedBorders
    else delete copy.borders
  }
  return copy
}

function mergeStylePatch(
  existing: SpreadsheetCellStyle | undefined,
  patch: Partial<SpreadsheetCellStyle>
): SpreadsheetCellStyle | undefined {
  const next: SpreadsheetCellStyle = existing ? cloneCellStyle(existing) : {}
  if (Object.prototype.hasOwnProperty.call(patch, 'bold')) {
    if (patch.bold) next.bold = true
    else delete next.bold
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'italic')) {
    if (patch.italic) next.italic = true
    else delete next.italic
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'underline')) {
    if (patch.underline) next.underline = true
    else delete next.underline
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'strike')) {
    if (patch.strike) next.strike = true
    else delete next.strike
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'fontSize')) {
    if (typeof patch.fontSize === 'number' && Number.isFinite(patch.fontSize) && patch.fontSize > 0) {
      next.fontSize = clampFontSize(patch.fontSize)
    } else {
      delete next.fontSize
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'fontFamily')) {
    const trimmed = typeof patch.fontFamily === 'string' ? patch.fontFamily.trim().slice(0, 80) : ''
    if (trimmed) next.fontFamily = trimmed
    else delete next.fontFamily
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'wrap')) {
    if (patch.wrap) next.wrap = true
    else delete next.wrap
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'color')) {
    if (patch.color) next.color = patch.color
    else delete next.color
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'fill')) {
    if (patch.fill) next.fill = patch.fill
    else delete next.fill
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'align')) {
    if (patch.align) next.align = patch.align
    else delete next.align
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'valign')) {
    if (patch.valign === 'top' || patch.valign === 'middle' || patch.valign === 'bottom') {
      next.valign = patch.valign
    } else {
      delete next.valign
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'indent')) {
    if (typeof patch.indent === 'number' && Number.isFinite(patch.indent)) {
      const clamped = Math.min(15, Math.max(0, Math.floor(patch.indent)))
      if (clamped > 0) next.indent = clamped
      else delete next.indent
    } else {
      delete next.indent
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'numFmt')) {
    if (patch.numFmt) next.numFmt = patch.numFmt
    else delete next.numFmt
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'borders')) {
    if (!patch.borders) {
      delete next.borders
    } else {
      const mergedBorders: SpreadsheetCellBorders = next.borders ? { ...next.borders } : {}
      const sides = ['top', 'right', 'bottom', 'left'] as const
      for (const s of sides) {
        if (Object.prototype.hasOwnProperty.call(patch.borders, s)) {
          const normalized = normalizeBorderSide(patch.borders[s])
          if (normalized) mergedBorders[s] = normalized
          else delete mergedBorders[s]
        }
      }
      if (Object.keys(mergedBorders).length > 0) next.borders = mergedBorders
      else delete next.borders
    }
  }
  return Object.keys(next).length > 0 ? next : undefined
}

function isCellCompletelyEmpty(cell: SpreadsheetCellData): boolean {
  return (
    cell.value == null &&
    cell.formula === undefined &&
    (cell.display === undefined || cell.display === '') &&
    (!cell.style || Object.keys(cell.style).length === 0)
  )
}

function normalizeCellRange(range: CellRange): CellRange {
  return {
    startRow: Math.max(0, Math.min(range.startRow, range.endRow)),
    startCol: Math.max(0, Math.min(range.startCol, range.endCol)),
    endRow: Math.max(0, Math.max(range.startRow, range.endRow)),
    endCol: Math.max(0, Math.max(range.startCol, range.endCol))
  }
}

function rangesOverlap(a: CellRange, b: CellRange): boolean {
  return (
    a.startRow <= b.endRow &&
    a.endRow >= b.startRow &&
    a.startCol <= b.endCol &&
    a.endCol >= b.startCol
  )
}

function replaceSheet(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  nextSheet: SpreadsheetSheetData
): SpreadsheetWorkbookData {
  return {
    ...wb,
    sheets: wb.sheets.map((s, idx) => (idx === sheetIndex ? nextSheet : s))
  }
}

function detectPopulatedBounds(sheet: SpreadsheetSheetData): CellRange | null {
  let maxRow = -1
  let maxCol = -1
  for (const [address, cell] of Object.entries(sheet.cells)) {
    if (isCellCompletelyEmpty(cell)) continue
    const coord = parseCellRef(address)
    if (!coord) continue
    if (coord.row > maxRow) maxRow = coord.row
    if (coord.col > maxCol) maxCol = coord.col
  }
  if (maxRow < 0 || maxCol < 0) return null
  return { startRow: 0, startCol: 0, endRow: maxRow, endCol: maxCol }
}

function isEmptySortValue(value: SpreadsheetCellValue | undefined): boolean {
  return value === undefined || value === null || value === ''
}

function valueTypeRank(value: SpreadsheetCellValue): number {
  if (typeof value === 'number') return 0
  if (typeof value === 'string') return 1
  if (typeof value === 'boolean') return 2
  return 3
}

function compareCellValues(a: SpreadsheetCellValue, b: SpreadsheetCellValue): number {
  const rankA = valueTypeRank(a)
  const rankB = valueTypeRank(b)
  if (rankA !== rankB) return rankA - rankB
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
  if (typeof a === 'string' && typeof b === 'string') {
    const ci = a.localeCompare(b, undefined, { sensitivity: 'base' })
    return ci !== 0 ? ci : a.localeCompare(b)
  }
  return 0
}

function nextDefaultSheetName(sheets: SpreadsheetSheetData[]): string {
  const existing = new Set(sheets.map((s) => s.name.toLowerCase()))
  let n = sheets.length + 1
  while (existing.has(`sheet${n}`)) {
    n++
  }
  return `Sheet${n}`
}

function makeUniqueSheetName(sheets: SpreadsheetSheetData[], baseName: string): string {
  const existing = new Set(sheets.map((s) => s.name.toLowerCase()))
  if (!existing.has(baseName.toLowerCase())) return baseName
  let n = 2
  while (existing.has(`${baseName} ${n}`.toLowerCase())) {
    n++
  }
  return `${baseName} ${n}`
}

function makeUniqueCopyName(sheets: SpreadsheetSheetData[], sourceName: string): string {
  const existing = new Set(sheets.map((s) => s.name.toLowerCase()))
  const first = `${sourceName} (Copy)`
  if (!existing.has(first.toLowerCase())) return first
  let n = 2
  while (existing.has(`${sourceName} (Copy ${n})`.toLowerCase())) {
    n++
  }
  return `${sourceName} (Copy ${n})`
}

function escapeTsvField(text: string): string {
  if (
    text.includes('\t') ||
    text.includes('\n') ||
    text.includes('\r') ||
    text.includes('"')
  ) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

function parseTsvGrid(input: string): string[][] {
  if (input.length === 0) return []
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let i = 0

  while (i < input.length) {
    const ch = input[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"'
          i += 2
        } else {
          inQuotes = false
          i++
        }
      } else {
        field += ch
        i++
      }
      continue
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true
      i++
      continue
    }
    if (ch === '\t') {
      row.push(field)
      field = ''
      i++
      continue
    }
    if (ch === '\r' || ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      if (ch === '\r' && input[i + 1] === '\n') {
        i += 2
      } else {
        i++
      }
      // Drop a single trailing newline emitted by Excel/Sheets clipboards.
      if (i === input.length) {
        return rows
      }
      continue
    }
    field += ch
    i++
  }

  row.push(field)
  rows.push(row)
  return rows
}

/* ============================================================================
   Conditional Formatting CRUD & Row/Col/Sheet Shifting
   ============================================================================ */

function normalizeDifferentialStyle(
  style: SpreadsheetDifferentialStyle | undefined
): SpreadsheetDifferentialStyle | undefined {
  if (!style) return undefined
  const out: SpreadsheetDifferentialStyle = {}
  if (typeof style.bold === 'boolean') out.bold = style.bold
  if (typeof style.italic === 'boolean') out.italic = style.italic
  if (typeof style.underline === 'boolean') out.underline = style.underline
  if (typeof style.strike === 'boolean') out.strike = style.strike
  const color = normalizeStyleHexColor(style.color)
  if (color) out.color = color
  const fill = normalizeStyleHexColor(style.fill)
  if (fill) out.fill = fill
  if (style.borders) {
    const b: SpreadsheetCellBorders = {}
    const top = normalizeBorderSide(style.borders.top)
    const right = normalizeBorderSide(style.borders.right)
    const bottom = normalizeBorderSide(style.borders.bottom)
    const left = normalizeBorderSide(style.borders.left)
    if (top) b.top = top
    if (right) b.right = right
    if (bottom) b.bottom = bottom
    if (left) b.left = left
    if (Object.keys(b).length > 0) out.borders = b
  }
  if (typeof style.numFmt === 'string' && style.numFmt.trim()) {
    out.numFmt = style.numFmt.trim()
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function cloneCfvo(cfvo: SpreadsheetCfValueObject): SpreadsheetCfValueObject {
  return {
    type: cfvo.type,
    ...(cfvo.value !== undefined ? { value: cfvo.value } : {}),
    ...(cfvo.gte !== undefined ? { gte: cfvo.gte } : {})
  }
}

function cloneConditionalFormatRule(
  rule: SpreadsheetConditionalFormatRule
): SpreadsheetConditionalFormatRule {
  const cloned: SpreadsheetConditionalFormatRule = {
    id: rule.id,
    ranges: rule.ranges.map((r) => normalizeCellRange(r)),
    priority: rule.priority,
    type: rule.type
  }

  if (rule.type === 'colorScale') {
    if (rule.colorScale && rule.colorScale.length >= 2) {
      cloned.colorScale = rule.colorScale.map((stop): SpreadsheetCfColorScaleStop => ({
        type: stop.type,
        ...(stop.value !== undefined ? { value: stop.value } : {}),
        color: normalizeStyleHexColor(stop.color) ?? '#FFFFFF'
      }))
    }
    return cloned
  }

  if (rule.type === 'dataBar') {
    if (rule.dataBar) {
      cloned.dataBar = {
        ...(rule.dataBar.min ? { min: cloneCfvo(rule.dataBar.min) } : {}),
        ...(rule.dataBar.max ? { max: cloneCfvo(rule.dataBar.max) } : {}),
        color: normalizeStyleHexColor(rule.dataBar.color) ?? '#2563EB',
        ...(rule.dataBar.showValue === false ? { showValue: false } : {})
      }
    }
    return cloned
  }

  if (rule.type === 'iconSet') {
    if (rule.iconSet) {
      cloned.iconSet = {
        name: rule.iconSet.name,
        thresholds: rule.iconSet.thresholds.map(cloneCfvo),
        ...(rule.iconSet.reverse ? { reverse: true } : {}),
        ...(rule.iconSet.showValue === false ? { showValue: false } : {})
      }
    }
    return cloned
  }

  // Differential-style rules
  if (rule.stopIfTrue) cloned.stopIfTrue = true
  const normStyle = normalizeDifferentialStyle(rule.style)
  if (normStyle) cloned.style = normStyle

  if (rule.type === 'cellIs') {
    if (rule.operator !== undefined) cloned.operator = rule.operator
    if (rule.formula1 !== undefined) cloned.formula1 = rule.formula1
    if (
      (rule.operator === 'between' || rule.operator === 'notBetween') &&
      rule.formula2 !== undefined
    ) {
      cloned.formula2 = rule.formula2
    }
  } else if (
    rule.type === 'containsText' ||
    rule.type === 'notContainsText' ||
    rule.type === 'beginsWith' ||
    rule.type === 'endsWith'
  ) {
    if (rule.text !== undefined) cloned.text = rule.text
  } else if (rule.type === 'expression') {
    if (rule.formula1 !== undefined) cloned.formula1 = rule.formula1
  } else if (rule.type === 'top10') {
    if (rule.rank !== undefined) cloned.rank = Math.min(1000, Math.max(1, Math.floor(rule.rank)))
    if (rule.percent) cloned.percent = true
    if (rule.bottom) cloned.bottom = true
  } else if (rule.type === 'aboveAverage') {
    if (rule.above !== undefined) cloned.above = rule.above
    if (rule.equalAverage) cloned.equalAverage = true
    if (rule.stdDev !== undefined) cloned.stdDev = rule.stdDev
  }
  return cloned
}

function cloneConditionalFormats(
  rules: readonly SpreadsheetConditionalFormatRule[]
): SpreadsheetConditionalFormatRule[] {
  return rules.map(cloneConditionalFormatRule)
}

function renumberCfPriorities(
  rules: readonly SpreadsheetConditionalFormatRule[]
): SpreadsheetConditionalFormatRule[] {
  return rules.map((r, idx) => ({ ...r, priority: idx + 1 }))
}

function nextUniqueCfId(existing: readonly SpreadsheetConditionalFormatRule[], preferred?: string): string {
  const used = new Set(existing.map((r) => r.id))
  if (preferred && preferred.trim() && !used.has(preferred.trim())) {
    return preferred.trim()
  }
  let n = existing.length + 1
  while (used.has(`cf-${n}`)) n++
  return `cf-${n}`
}

/** Add a conditional formatting rule to `sheetIndex` (defaults to priority 1) and renumber densely `1..N`. */
export function addConditionalFormat(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  ruleInput: Omit<SpreadsheetConditionalFormatRule, 'id' | 'priority'> & {
    id?: string
    priority?: number
  }
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet || !ruleInput.ranges || ruleInput.ranges.length === 0) return wb
  const existing = (sheet.conditionalFormats ?? [])
    .slice()
    .sort((a, b) => a.priority - b.priority)
    .map(cloneConditionalFormatRule)
  const id = nextUniqueCfId(existing, ruleInput.id)
  const targetPriority =
    typeof ruleInput.priority === 'number' && Number.isFinite(ruleInput.priority)
      ? Math.min(existing.length + 1, Math.max(1, Math.floor(ruleInput.priority)))
      : 1
  const created = cloneConditionalFormatRule({
    ...ruleInput,
    id,
    priority: targetPriority
  })
  const inserted = [
    ...existing.slice(0, targetPriority - 1),
    created,
    ...existing.slice(targetPriority - 1)
  ]
  const nextRules = renumberCfPriorities(inserted)
  return replaceSheet(wb, sheetIndex, { ...sheet, conditionalFormats: nextRules })
}

/** Update an existing conditional formatting rule by `ruleId` and renumber priorities densely `1..N`. */
export function updateConditionalFormat(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  ruleId: string,
  patch: Partial<Omit<SpreadsheetConditionalFormatRule, 'id'>>
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  const existing = sheet?.conditionalFormats
  if (!sheet || !existing || existing.length === 0) return wb

  const sorted = existing
    .slice()
    .sort((a, b) => a.priority - b.priority)
    .map(cloneConditionalFormatRule)
  const idx = sorted.findIndex((r) => r.id === ruleId)
  if (idx < 0) return wb

  const prev = sorted[idx]!
  const merged = cloneConditionalFormatRule({
    ...prev,
    ...patch,
    id: prev.id,
    ranges: patch.ranges && patch.ranges.length > 0 ? patch.ranges : prev.ranges,
    priority: patch.priority ?? prev.priority
  })

  sorted.splice(idx, 1)
  const insertAt =
    typeof patch.priority === 'number' && Number.isFinite(patch.priority)
      ? Math.min(sorted.length, Math.max(0, Math.floor(patch.priority) - 1))
      : idx
  sorted.splice(insertAt, 0, merged)

  return replaceSheet(wb, sheetIndex, {
    ...sheet,
    conditionalFormats: renumberCfPriorities(sorted)
  })
}

/** Delete a conditional formatting rule by `ruleId` and renumber remaining rules densely `1..N`. */
export function deleteConditionalFormat(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  ruleId: string
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  const existing = sheet?.conditionalFormats
  if (!sheet || !existing || existing.length === 0) return wb
  const remaining = existing
    .filter((r) => r.id !== ruleId)
    .sort((a, b) => a.priority - b.priority)
    .map(cloneConditionalFormatRule)
  if (remaining.length === existing.length) return wb

  const nextSheet: SpreadsheetSheetData = { ...sheet }
  if (remaining.length > 0) {
    nextSheet.conditionalFormats = renumberCfPriorities(remaining)
  } else {
    delete nextSheet.conditionalFormats
  }
  return replaceSheet(wb, sheetIndex, nextSheet)
}

/** Move a conditional formatting rule to `targetPriority` (`1..N`) and renumber densely. */
export function reorderConditionalFormat(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  ruleId: string,
  targetPriority: number
): SpreadsheetWorkbookData {
  return updateConditionalFormat(wb, sheetIndex, ruleId, { priority: targetPriority })
}

/** Clear all conditional formatting rules on `sheetIndex` (or subtract `range` from each rule's ranges). */
export function clearConditionalFormats(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  range?: CellRange
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  const existing = sheet?.conditionalFormats
  if (!sheet || !existing || existing.length === 0) return wb

  if (!range) {
    const nextSheet: SpreadsheetSheetData = { ...sheet }
    delete nextSheet.conditionalFormats
    return replaceSheet(wb, sheetIndex, nextSheet)
  }

  const cut = normalizeCellRange(range)
  const nextRules: SpreadsheetConditionalFormatRule[] = []
  let changed = false
  for (const rule of existing.slice().sort((a, b) => a.priority - b.priority)) {
    const remaining = subtractRangeFromRanges(rule.ranges, cut)
    if (remaining.length !== rule.ranges.length || remaining.some((r, i) => {
      const orig = rule.ranges[i]
      return !orig || r.startRow !== orig.startRow || r.endRow !== orig.endRow || r.startCol !== orig.startCol || r.endCol !== orig.endCol
    })) {
      changed = true
    }
    if (remaining.length > 0) {
      nextRules.push(cloneConditionalFormatRule({ ...rule, ranges: remaining }))
    }
  }
  if (!changed) return wb

  const nextSheet: SpreadsheetSheetData = { ...sheet }
  if (nextRules.length > 0) {
    nextSheet.conditionalFormats = renumberCfPriorities(nextRules)
  } else {
    delete nextSheet.conditionalFormats
  }
  return replaceSheet(wb, sheetIndex, nextSheet)
}

function shiftCfFormulaString(
  formula: string | undefined,
  axis: ShiftAxis,
  atIndex: number,
  delta: number,
  isTargetSheet: boolean,
  targetSheetName: string
): string | undefined {
  if (!formula) return formula
  const trimmed = formula.trim()
  if (!trimmed) return formula
  const hadEquals = trimmed.startsWith('=')
  let next = hadEquals ? trimmed : `=${trimmed}`
  if (isTargetSheet) {
    next = shiftFormulaRefs(next, axis, atIndex, delta)
  }
  next = shiftSheetFormulaRefs(next, targetSheetName, axis, atIndex, delta)
  return hadEquals ? next : next.slice(1)
}

function shiftCfRangeForAxis(
  range: SpreadsheetMergeRange,
  axis: ShiftAxis,
  atIndex: number,
  delta: number
): SpreadsheetMergeRange | null {
  if (axis === 'row' && isFullColRange(range)) return { ...range }
  if (axis === 'col' && isFullRowRange(range)) return { ...range }

  const start = axis === 'row' ? range.startRow : range.startCol
  const end = axis === 'row' ? range.endRow : range.endCol
  const maxBound = axis === 'row' ? EXCEL_MAX_ROW : EXCEL_MAX_COL
  const delEnd = delta < 0 ? atIndex - delta - 1 : -1

  let nextStart = start
  let nextEnd = end
  if (delta > 0) {
    if (start >= atIndex) {
      nextStart = Math.min(maxBound, start + delta)
      nextEnd = Math.min(maxBound, end + delta)
    } else if (end >= atIndex) {
      nextEnd = Math.min(maxBound, end + delta)
    }
  } else {
    if (end < atIndex) {
      // untouched
    } else if (start > delEnd) {
      nextStart = start + delta
      nextEnd = end + delta
    } else if (start >= atIndex && end <= delEnd) {
      return null
    } else if (start < atIndex && end > delEnd) {
      nextEnd = end + delta
    } else if (start < atIndex) {
      nextEnd = atIndex - 1
    } else {
      nextStart = atIndex
      nextEnd = end + delta
    }
  }

  if (nextEnd < nextStart) return null
  return axis === 'row'
    ? { startRow: nextStart, endRow: nextEnd, startCol: range.startCol, endCol: range.endCol }
    : { startRow: range.startRow, endRow: range.endRow, startCol: nextStart, endCol: nextEnd }
}

function shiftCfvoFormula(
  cfvo: SpreadsheetCfValueObject | undefined,
  axis: ShiftAxis,
  atIndex: number,
  delta: number,
  isTargetSheet: boolean,
  targetSheetName: string
): SpreadsheetCfValueObject | undefined {
  if (!cfvo) return undefined
  if (cfvo.type !== 'formula' || !cfvo.value) return cloneCfvo(cfvo)
  return {
    ...cloneCfvo(cfvo),
    value: shiftCfFormulaString(cfvo.value, axis, atIndex, delta, isTargetSheet, targetSheetName)
  }
}

function shiftConditionalFormatsForAxis(
  rules: readonly SpreadsheetConditionalFormatRule[] | undefined,
  axis: ShiftAxis,
  atIndex: number,
  delta: number,
  isTargetSheet: boolean,
  targetSheetName: string
): SpreadsheetConditionalFormatRule[] | undefined {
  if (!rules || rules.length === 0) return undefined
  const nextRules: SpreadsheetConditionalFormatRule[] = []

  for (const rule of rules) {
    let nextRanges = rule.ranges.map((r) => ({ ...r }))
    if (isTargetSheet) {
      const shifted: SpreadsheetMergeRange[] = []
      for (const r of rule.ranges) {
        const s = shiftCfRangeForAxis(r, axis, atIndex, delta)
        if (s) shifted.push(s)
      }
      if (shifted.length === 0) continue
      nextRanges = shifted
    }

    const cloned = cloneConditionalFormatRule(rule)
    cloned.ranges = nextRanges
    if (cloned.formula1 !== undefined) {
      cloned.formula1 = shiftCfFormulaString(
        cloned.formula1,
        axis,
        atIndex,
        delta,
        isTargetSheet,
        targetSheetName
      )
    }
    if (cloned.formula2 !== undefined) {
      cloned.formula2 = shiftCfFormulaString(
        cloned.formula2,
        axis,
        atIndex,
        delta,
        isTargetSheet,
        targetSheetName
      )
    }
    if (cloned.colorScale) {
      cloned.colorScale = cloned.colorScale.map((stop) =>
        stop.type === 'formula' && stop.value
          ? {
              ...stop,
              value: shiftCfFormulaString(
                stop.value,
                axis,
                atIndex,
                delta,
                isTargetSheet,
                targetSheetName
              )
            }
          : stop
      )
    }
    if (cloned.dataBar) {
      cloned.dataBar = {
        ...cloned.dataBar,
        ...(cloned.dataBar.min
          ? {
              min: shiftCfvoFormula(
                cloned.dataBar.min,
                axis,
                atIndex,
                delta,
                isTargetSheet,
                targetSheetName
              )
            }
          : {}),
        ...(cloned.dataBar.max
          ? {
              max: shiftCfvoFormula(
                cloned.dataBar.max,
                axis,
                atIndex,
                delta,
                isTargetSheet,
                targetSheetName
              )
            }
          : {})
      }
    }
    if (cloned.iconSet) {
      cloned.iconSet = {
        ...cloned.iconSet,
        thresholds: cloned.iconSet.thresholds.map(
          (t) => shiftCfvoFormula(t, axis, atIndex, delta, isTargetSheet, targetSheetName)!
        )
      }
    }
    nextRules.push(cloned)
  }

  return nextRules.length > 0 ? renumberCfPriorities(nextRules) : undefined
}

function renameSheetInCfFormula(
  formula: string | undefined,
  oldName: string,
  newName: string
): string | undefined {
  if (!formula) return formula
  const trimmed = formula.trim()
  if (!trimmed) return formula
  const hadEquals = trimmed.startsWith('=')
  const renamed = renameSheetInFormula(hadEquals ? trimmed : `=${trimmed}`, oldName, newName)
  return hadEquals ? renamed : renamed.slice(1)
}

function renameSheetInConditionalFormats(
  rules: readonly SpreadsheetConditionalFormatRule[] | undefined,
  oldName: string,
  newName: string
): SpreadsheetConditionalFormatRule[] | undefined {
  if (!rules || rules.length === 0) return undefined
  return rules.map((rule) => {
    const cloned = cloneConditionalFormatRule(rule)
    if (cloned.formula1 !== undefined) {
      cloned.formula1 = renameSheetInCfFormula(cloned.formula1, oldName, newName)
    }
    if (cloned.formula2 !== undefined) {
      cloned.formula2 = renameSheetInCfFormula(cloned.formula2, oldName, newName)
    }
    if (cloned.colorScale) {
      cloned.colorScale = cloned.colorScale.map((stop) =>
        stop.type === 'formula' && stop.value
          ? { ...stop, value: renameSheetInCfFormula(stop.value, oldName, newName) }
          : stop
      )
    }
    if (cloned.dataBar) {
      cloned.dataBar = {
        ...cloned.dataBar,
        ...(cloned.dataBar.min?.type === 'formula' && cloned.dataBar.min.value
          ? {
              min: {
                ...cloned.dataBar.min,
                value: renameSheetInCfFormula(cloned.dataBar.min.value, oldName, newName)
              }
            }
          : {}),
        ...(cloned.dataBar.max?.type === 'formula' && cloned.dataBar.max.value
          ? {
              max: {
                ...cloned.dataBar.max,
                value: renameSheetInCfFormula(cloned.dataBar.max.value, oldName, newName)
              }
            }
          : {})
      }
    }
    if (cloned.iconSet) {
      cloned.iconSet = {
        ...cloned.iconSet,
        thresholds: cloned.iconSet.thresholds.map((t) =>
          t.type === 'formula' && t.value
            ? { ...t, value: renameSheetInCfFormula(t.value, oldName, newName) }
            : t
        )
      }
    }
    return cloned
  })
}

// ===========================================================================
// Defined Names (`<definedNames>`) CRUD & Scope/LET-Aware Reference Rewriting
// ===========================================================================

export interface DefineNameInput {
  name: string
  formula: string
  localSheetId?: number
  comment?: string
  overwrite?: boolean
}

export interface UpdateDefinedNameTarget {
  name: string
  localSheetId?: number
}

export interface UpdateDefinedNamePatch {
  name?: string
  formula?: string
  /** Set to `null` to widen to workbook scope; set to a sheet index for sheet scope; omit to leave unchanged. */
  localSheetId?: number | null
  /** Set to `null` to clear comment; omit to leave unchanged. */
  comment?: string | null
}

function normalizeAndValidateDefinedFormula(rawFormula: string): string {
  if (typeof rawFormula !== 'string') {
    throw new Error('Defined name formula must be a string.')
  }
  const stripped = rawFormula.trim().replace(/^=/, '').trim()
  if (stripped.length === 0) {
    throw new Error('Defined name formula cannot be empty.')
  }
  try {
    parseFormula(stripped)
  } catch {
    throw new Error(`Invalid formula syntax: "${rawFormula}"`)
  }
  return stripped
}

function validateScopeSheetId(wb: SpreadsheetWorkbookData, localSheetId: number | undefined): void {
  if (localSheetId === undefined) return
  if (!Number.isInteger(localSheetId) || localSheetId < 0 || localSheetId >= wb.sheets.length) {
    throw new Error(`Invalid sheet scope index: ${localSheetId}`)
  }
}

function rewriteSheetDefinedNameRefs(
  sheet: SpreadsheetSheetData,
  oldName: string,
  newName: string,
  opts: RenameDefinedNameOptions
): SpreadsheetSheetData {
  const rewrite = (expr: string): string => renameDefinedNameInFormula(expr, oldName, newName, opts)

  const nextCells: Record<string, SpreadsheetCellData> = {}
  for (const [address, cell] of Object.entries(sheet.cells)) {
    if (cell.formula && cell.formula.startsWith('=')) {
      nextCells[address] = { ...cell, formula: rewrite(cell.formula) }
    } else {
      nextCells[address] = { ...cell }
    }
  }

  const nextValidations = sheet.dataValidations?.map((rule) => ({
    ...rule,
    ranges: rule.ranges.map((r) => ({ ...r })),
    ...(rule.formula1 !== undefined
      ? {
          formula1:
            rule.type === 'list' && isLiteralListFormula(rule.formula1)
              ? rule.formula1
              : rewrite(rule.formula1)
        }
      : {}),
    ...(rule.formula2 !== undefined ? { formula2: rewrite(rule.formula2) } : {})
  }))

  const nextCfs = sheet.conditionalFormats?.map((rule) => {
    const cloned = cloneConditionalFormatRule(rule)
    if (cloned.formula1 !== undefined) cloned.formula1 = rewrite(cloned.formula1)
    if (cloned.formula2 !== undefined) cloned.formula2 = rewrite(cloned.formula2)
    if (cloned.colorScale) {
      cloned.colorScale = cloned.colorScale.map((stop) =>
        stop.type === 'formula' && stop.value ? { ...stop, value: rewrite(stop.value) } : stop
      )
    }
    if (cloned.dataBar) {
      cloned.dataBar = {
        ...cloned.dataBar,
        ...(cloned.dataBar.min?.type === 'formula' && cloned.dataBar.min.value
          ? { min: { ...cloned.dataBar.min, value: rewrite(cloned.dataBar.min.value) } }
          : {}),
        ...(cloned.dataBar.max?.type === 'formula' && cloned.dataBar.max.value
          ? { max: { ...cloned.dataBar.max, value: rewrite(cloned.dataBar.max.value) } }
          : {})
      }
    }
    if (cloned.iconSet) {
      cloned.iconSet = {
        ...cloned.iconSet,
        thresholds: cloned.iconSet.thresholds.map((t) =>
          t.type === 'formula' && t.value ? { ...t, value: rewrite(t.value) } : t
        )
      }
    }
    return cloned
  })

  const out: SpreadsheetSheetData = { ...sheet, cells: nextCells }
  if (nextValidations && nextValidations.length > 0) out.dataValidations = nextValidations
  else delete out.dataValidations
  if (nextCfs && nextCfs.length > 0) out.conditionalFormats = nextCfs
  else delete out.conditionalFormats
  return out
}

/** Add (or overwrite) a defined name on `wb` and recalculate formulas. */
export function defineName(
  wb: SpreadsheetWorkbookData,
  input: DefineNameInput,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const name = input.name.trim()
  const validation = validateDefinedName(name)
  if (!validation.valid) {
    throw new Error(validation.error)
  }
  validateScopeSheetId(wb, input.localSheetId)
  if (input.localSheetId === undefined && findTableByName(wb, name)) {
    throw new Error(`Defined name "${name}" conflicts with an existing table name.`)
  }
  const formula = normalizeAndValidateDefinedFormula(input.formula)
  const comment = input.comment?.trim() ? input.comment.trim() : undefined

  const existing = wb.definedNames ? [...wb.definedNames] : []
  const lower = name.toLowerCase()
  const dupIdx = existing.findIndex(
    (dn) => dn.name.toLowerCase() === lower && dn.localSheetId === input.localSheetId
  )
  if (dupIdx !== -1) {
    if (!input.overwrite) {
      const scopeDesc =
        input.localSheetId !== undefined
          ? `sheet "${wb.sheets[input.localSheetId]!.name}"`
          : 'workbook scope'
      throw new Error(`Defined name "${name}" already exists in ${scopeDesc}.`)
    }
    if (isBuiltInDefinedName(existing[dupIdx]!)) {
      throw new Error(`Cannot overwrite built-in name "${existing[dupIdx]!.name}".`)
    }
    existing[dupIdx] = {
      name,
      formula,
      ...(input.localSheetId !== undefined ? { localSheetId: input.localSheetId } : {}),
      ...(comment !== undefined ? { comment } : {})
    }
  } else {
    existing.push({
      name,
      formula,
      ...(input.localSheetId !== undefined ? { localSheetId: input.localSheetId } : {}),
      ...(comment !== undefined ? { comment } : {})
    })
  }

  const updated: SpreadsheetWorkbookData = { ...wb, definedNames: existing }
  return options?.recalculate === false ? updated : recalculateWorkbook(updated)
}

/**
 * Update an existing defined name (name, formula, scope, and/or comment).
 * Performs scope-aware and LET-aware formula reference rewriting across cells,
 * data validations, conditional formats, and other defined names when renamed in
 * the same scope or widened from sheet scope to workbook scope.
 */
export function updateDefinedName(
  wb: SpreadsheetWorkbookData,
  target: UpdateDefinedNameTarget,
  patch: UpdateDefinedNamePatch,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const list = wb.definedNames ?? []
  const targetLower = target.name.trim().toLowerCase()
  const idx = list.findIndex(
    (dn) => dn.name.toLowerCase() === targetLower && dn.localSheetId === target.localSheetId
  )
  if (idx === -1) {
    throw new Error(`Defined name "${target.name}" was not found in the specified scope.`)
  }
  const current = list[idx]!
  if (isBuiltInDefinedName(current)) {
    throw new Error(`Built-in name "${current.name}" cannot be modified.`)
  }

  const nextName = patch.name !== undefined ? patch.name.trim() : current.name
  const validation = validateDefinedName(nextName)
  if (!validation.valid) {
    throw new Error(validation.error)
  }

  const nextLocalSheetId =
    patch.localSheetId === null
      ? undefined
      : patch.localSheetId !== undefined
        ? patch.localSheetId
        : current.localSheetId

  if (nextLocalSheetId === undefined && findTableByName(wb, nextName)) {
    throw new Error(`Defined name "${nextName}" conflicts with an existing table name.`)
  }
  validateScopeSheetId(wb, nextLocalSheetId)

  const nextFormula =
    patch.formula !== undefined ? normalizeAndValidateDefinedFormula(patch.formula) : current.formula
  const nextComment =
    patch.comment === null
      ? undefined
      : patch.comment !== undefined
        ? patch.comment.trim() || undefined
        : current.comment

  const nextLower = nextName.toLowerCase()
  const collision = list.some(
    (dn, i) =>
      i !== idx && dn.name.toLowerCase() === nextLower && dn.localSheetId === nextLocalSheetId
  )
  if (collision) {
    const scopeDesc =
      nextLocalSheetId !== undefined
        ? `sheet "${wb.sheets[nextLocalSheetId]!.name}"`
        : 'workbook scope'
    throw new Error(`Defined name "${nextName}" already exists in ${scopeDesc}.`)
  }

  const nextEntry: SpreadsheetDefinedName = {
    ...(current.hidden ? { hidden: true } : {}),
    ...(current.ooxmlAttrs ? { ooxmlAttrs: { ...current.ooxmlAttrs } } : {}),
    name: nextName,
    formula: nextFormula,
    ...(nextLocalSheetId !== undefined ? { localSheetId: nextLocalSheetId } : {}),
    ...(nextComment !== undefined ? { comment: nextComment } : {})
  }

  let nextDefinedNames = list.map((dn, i) => (i === idx ? nextEntry : { ...dn }))
  let nextSheets = wb.sheets

  const oldName = current.name
  const oldScope = current.localSheetId
  const nameChanged = oldName.toLowerCase() !== nextLower
  const isSameScope = oldScope === nextLocalSheetId
  const isWideningToWorkbook = oldScope !== undefined && nextLocalSheetId === undefined

  if ((isSameScope && nameChanged) || isWideningToWorkbook) {
    const sheetsWithLocalOld = new Set<number>()
    const sheetsWithLocalNew = new Set<number>()
    for (let i = 0; i < list.length; i++) {
      if (i === idx) continue
      const dn = list[i]!
      if (dn.localSheetId !== undefined) {
        if (dn.name.toLowerCase() === oldName.toLowerCase()) sheetsWithLocalOld.add(dn.localSheetId)
        if (dn.name.toLowerCase() === nextLower) sheetsWithLocalNew.add(dn.localSheetId)
      }
    }

    const oldScopeSheetName = oldScope !== undefined ? wb.sheets[oldScope]?.name : undefined

    const optionsForContext = (contextSheetIdx: number | undefined): RenameDefinedNameOptions | null => {
      if (oldScope === undefined && nextLocalSheetId === undefined) {
        const shadowed =
          contextSheetIdx !== undefined &&
          (sheetsWithLocalOld.has(contextSheetIdx) || sheetsWithLocalNew.has(contextSheetIdx))
        return shadowed ? null : { rewriteBare: true }
      }
      if (oldScope !== undefined && nextLocalSheetId === oldScope && oldScopeSheetName) {
        return {
          rewriteBare: contextSheetIdx === oldScope,
          rewriteSheetPrefix: oldScopeSheetName
        }
      }
      if (isWideningToWorkbook && oldScopeSheetName) {
        const shadowedByNew =
          contextSheetIdx !== undefined && sheetsWithLocalNew.has(contextSheetIdx)
        if (shadowedByNew) {
          return null
        }
        if (contextSheetIdx === oldScope) {
          return {
            rewriteBare: true,
            stripSheetPrefix: oldScopeSheetName
          }
        }
        return {
          rewriteBare: false,
          stripSheetPrefix: oldScopeSheetName
        }
      }
      return null
    }

    nextSheets = wb.sheets.map((sheet, sIdx) => {
      const opts = optionsForContext(sIdx)
      return opts ? rewriteSheetDefinedNameRefs(sheet, oldName, nextName, opts) : sheet
    })

    nextDefinedNames = nextDefinedNames.map((dn, i) => {
      if (i === idx) return dn
      const opts = optionsForContext(dn.localSheetId)
      if (!opts) return dn
      const rewritten = renameDefinedNameInFormula(dn.formula, oldName, nextName, opts)
      return rewritten === dn.formula ? dn : { ...dn, formula: rewritten }
    })
  }

  const updated: SpreadsheetWorkbookData = {
    ...wb,
    sheets: nextSheets,
    definedNames: nextDefinedNames
  }
  return options?.recalculate === false ? updated : recalculateWorkbook(updated)
}

/** Delete an existing defined name (rejecting built-in `_xlnm.*` names) and recalculate. */
export function deleteDefinedName(
  wb: SpreadsheetWorkbookData,
  name: string,
  localSheetId?: number,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const list = wb.definedNames ?? []
  const targetLower = name.trim().toLowerCase()
  const idx = list.findIndex(
    (dn) => dn.name.toLowerCase() === targetLower && dn.localSheetId === localSheetId
  )
  if (idx === -1) {
    throw new Error(`Defined name "${name}" was not found in the specified scope.`)
  }
  if (isBuiltInDefinedName(list[idx]!)) {
    throw new Error(`Built-in name "${list[idx]!.name}" cannot be deleted.`)
  }

  const remaining = list.filter((_, i) => i !== idx)
  const updated: SpreadsheetWorkbookData = { ...wb }
  if (remaining.length > 0) {
    updated.definedNames = remaining
  } else {
    delete updated.definedNames
  }
  return options?.recalculate === false ? updated : recalculateWorkbook(updated)
}

// ---------------------------------------------------------------------------
// Excel Tables (`<tableParts>`) CRUD, Sync & Interactive Hooks
// ---------------------------------------------------------------------------

export interface CreateTableInput {
  range: CellRange
  name?: string
  hasHeaders?: boolean
  headerRowCount?: 0 | 1
  totalsRow?: boolean
  style?: Partial<SpreadsheetTableStyleInfo>
  showFilterButton?: boolean
}

export interface UpdateTablePatch {
  name?: string
  range?: CellRange
  headerRowCount?: 0 | 1
  totalsRowCount?: 0 | 1
  style?: Partial<SpreadsheetTableStyleInfo>
  showFilterButton?: boolean
}

function cloneTable(tbl: SpreadsheetTable): SpreadsheetTable {
  return {
    ...tbl,
    range: { ...tbl.range },
    columns: tbl.columns.map((c) => ({
      ...c,
      ...(c.ooxmlAttrs ? { ooxmlAttrs: { ...c.ooxmlAttrs } } : {})
    })),
    style: { ...tbl.style },
    ...(tbl.autoFilter
      ? {
          autoFilter: {
            range: { ...tbl.autoFilter.range },
            columns: { ...tbl.autoFilter.columns },
            ...(tbl.autoFilter.sort ? { sort: { ...tbl.autoFilter.sort } } : {})
          }
        }
      : {}),
    ...(tbl.ooxmlAttrs ? { ooxmlAttrs: { ...tbl.ooxmlAttrs } } : {})
  }
}

function findTableOnSheet(
  sheet: SpreadsheetSheetData,
  tableIdOrName: number | string
): { index: number; table: SpreadsheetTable } | null {
  const tables = sheet.tables ?? []
  for (let i = 0; i < tables.length; i++) {
    const t = tables[i]!
    if (typeof tableIdOrName === 'number') {
      if (t.id === tableIdOrName) return { index: i, table: t }
    } else {
      const lower = tableIdOrName.trim().toLowerCase()
      if (t.displayName.toLowerCase() === lower || t.name.toLowerCase() === lower) {
        return { index: i, table: t }
      }
    }
  }
  return null
}

function deduplicateColumnName(desired: string, usedLower: Set<string>, colPosition1Based: number): string {
  const base = desired.trim() || `Column${colPosition1Based}`
  if (!usedLower.has(base.toLowerCase())) {
    usedLower.add(base.toLowerCase())
    return base
  }
  for (let suffix = 2; suffix < 10_000; suffix++) {
    const candidate = `${base}${suffix}`
    if (!usedLower.has(candidate.toLowerCase())) {
      usedLower.add(candidate.toLowerCase())
      return candidate
    }
  }
  const fallback = `${base}_${Date.now()}`
  usedLower.add(fallback.toLowerCase())
  return fallback
}

function rowStripHasDataOrTable(
  sheet: SpreadsheetSheetData,
  row: number,
  startCol: number,
  endCol: number,
  ignoreTableId?: number
): boolean {
  for (let c = startCol; c <= endCol; c++) {
    const cell = sheet.cells[formatCellRef(row, c)]
    if (cell && ((cell.formula && cell.formula.length > 0) || (cell.value !== undefined && cell.value !== null && cell.value !== ''))) {
      return true
    }
  }
  const probe: CellRange = { startRow: row, startCol, endRow: row, endCol }
  for (const tbl of sheet.tables ?? []) {
    if (ignoreTableId !== undefined && tbl.id === ignoreTableId) continue
    if (rangesOverlap(tbl.range, probe)) return true
  }
  return false
}

function rewriteStructuredRefsAcrossWorkbook(
  wb: SpreadsheetWorkbookData,
  options: {
    oldTableName?: string
    newTableName?: string
    tableName?: string
    oldColName?: string
    newColName?: string
    tableSheetIdx?: number
    tableRange?: CellRange
  }
): SpreadsheetWorkbookData {
  const nextSheets = wb.sheets.map((sheet, sIdx) => {
    let cellsChanged = false
    const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }
    for (const [addr, cell] of Object.entries(sheet.cells)) {
      if (!cell.formula || !cell.formula.startsWith('=')) continue
      const coord = parseCellRef(addr)
      const isInsideTable =
        options.tableSheetIdx === sIdx &&
        options.tableRange !== undefined &&
        coord !== null &&
        coord.row >= options.tableRange.startRow &&
        coord.row <= options.tableRange.endRow &&
        coord.col >= options.tableRange.startCol &&
        coord.col <= options.tableRange.endCol
      const rewritten = rewriteStructuredRefsInFormula(cell.formula, {
        ...options,
        rewriteImplicit: isInsideTable
      })
      if (rewritten !== cell.formula) {
        nextCells[addr] = { ...cell, formula: rewritten }
        cellsChanged = true
      }
    }

    let tablesChanged = false
    const nextTables = sheet.tables?.map((tbl) => {
      let tblChanged = false
      const nextCols = tbl.columns.map((col) => {
        let nextCalc = col.calculatedColumnFormula
        let nextTot = col.totalsRowFormula
        if (nextCalc) {
          const rw = rewriteStructuredRefsInFormula(`=${nextCalc}`, {
            ...options,
            rewriteImplicit: options.tableSheetIdx === sIdx && tbl.displayName.toLowerCase() === options.tableName?.toLowerCase()
          }).slice(1)
          if (rw !== nextCalc) {
            nextCalc = rw
            tblChanged = true
          }
        }
        if (nextTot) {
          const rw = rewriteStructuredRefsInFormula(`=${nextTot}`, {
            ...options,
            rewriteImplicit: options.tableSheetIdx === sIdx && tbl.displayName.toLowerCase() === options.tableName?.toLowerCase()
          }).slice(1)
          if (rw !== nextTot) {
            nextTot = rw
            tblChanged = true
          }
        }
        return tblChanged
          ? {
              ...col,
              ...(nextCalc !== undefined ? { calculatedColumnFormula: nextCalc } : {}),
              ...(nextTot !== undefined ? { totalsRowFormula: nextTot } : {})
            }
          : col
      })
      if (tblChanged) {
        tablesChanged = true
        return { ...tbl, columns: nextCols }
      }
      return tbl
    })

    const nextCharts = rewriteStructuredRefsInCharts(sheet.charts, options)
    const chartsChanged = nextCharts !== undefined && sheet.charts !== undefined

    if (!cellsChanged && !tablesChanged && !chartsChanged) return sheet
    return {
      ...sheet,
      ...(cellsChanged ? { cells: nextCells } : {}),
      ...(tablesChanged && nextTables ? { tables: nextTables } : {}),
      ...(chartsChanged && nextCharts ? { charts: nextCharts } : {})
    }
  })

  const nextDefinedNames = wb.definedNames?.map((dn) => {
    const rw = rewriteStructuredRefsInFormula(`=${dn.formula}`, options).slice(1)
    return rw !== dn.formula ? { ...dn, formula: rw } : dn
  })

  return {
    ...wb,
    sheets: nextSheets,
    ...(nextDefinedNames ? { definedNames: nextDefinedNames } : {})
  }
}

function writeTotalsRowCells(
  cells: Record<string, SpreadsheetCellData>,
  table: SpreadsheetTable
): void {
  const sections = getTableSections(table)
  if (sections.totalsRow === null) return
  const r = sections.totalsRow
  for (let i = 0; i < table.columns.length; i++) {
    const colDef = table.columns[i]!
    const addr = formatCellRef(r, table.range.startCol + i)
    const fn = colDef.totalsRowFunction ?? 'none'
    if (fn === 'custom' && colDef.totalsRowFormula) {
      applyRawInputToCellMap(cells, addr, `=${colDef.totalsRowFormula.replace(/^=/, '')}`)
    } else if (fn !== 'none' && fn !== 'custom') {
      const f = buildTotalsRowFormula(table.displayName, colDef.name, fn)
      if (f) applyRawInputToCellMap(cells, addr, f)
    } else if (colDef.totalsRowLabel !== undefined && colDef.totalsRowLabel !== '') {
      applyRawInputToCellMap(cells, addr, colDef.totalsRowLabel)
    } else {
      applyRawInputToCellMap(cells, addr, '')
    }
  }
}

/** Create a new native Excel Table (`<tableParts>`) on `sheetIndex`. */
export function createTable(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  input: CreateTableInput,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const origSheet = wb.sheets[sheetIndex]
  if (!origSheet) return wb

  let norm = normalizeCellRange(input.range)
  const headerRowCount: 0 | 1 = input.headerRowCount ?? 1
  const hasHeaders = headerRowCount === 0 ? false : (input.hasHeaders ?? true)

  // Validate name
  const desiredName = input.name?.trim() || generateDefaultTableName(wb)
  const nameCheck = validateTableName(wb, desiredName)
  if (!nameCheck.valid) {
    throw new Error(nameCheck.error)
  }

  // Check overlap against existing tables and sheet-level autoFilter on the initial range
  for (const existing of origSheet.tables ?? []) {
    if (rangesOverlap(existing.range, norm)) {
      throw new Error(`Table range overlaps with existing table "${existing.displayName}".`)
    }
  }
  let clearExactSheetAutoFilter = false
  if (origSheet.autoFilter && rangesOverlap(origSheet.autoFilter.range, norm)) {
    const afR = origSheet.autoFilter.range
    const isExactMatch =
      afR.startRow === norm.startRow &&
      afR.endRow === norm.endRow &&
      afR.startCol === norm.startCol &&
      afR.endCol === norm.endCol
    if (isExactMatch && hasHeaders) {
      clearExactSheetAutoFilter = true
    } else {
      throw new Error('Table range overlaps with an existing sheet AutoFilter range.')
    }
  }

  let curWb = wb

  // When hasHeaders === false and headerRowCount === 1, shift cells inside `norm` down 1 row
  // (inserting a row below first if occupied so we never overwrite user data or collide with tables)
  if (headerRowCount === 1 && !hasHeaders) {
    const curSheet = curWb.sheets[sheetIndex]!
    const belowRow = norm.endRow + 1
    if (rowStripHasDataOrTable(curSheet, belowRow, norm.startCol, norm.endCol)) {
      curWb = insertRows(curWb, sheetIndex, belowRow, 1, { recalculate: false })
    }
    const shiftSheet = curWb.sheets[sheetIndex]!
    const nextCells: Record<string, SpreadsheetCellData> = { ...shiftSheet.cells }
    for (let r = norm.endRow; r >= norm.startRow; r--) {
      for (let c = norm.startCol; c <= norm.endCol; c++) {
        const srcAddr = formatCellRef(r, c)
        const dstAddr = formatCellRef(r + 1, c)
        if (nextCells[srcAddr]) {
          const moved = { ...nextCells[srcAddr]! }
          if (moved.formula && moved.formula.startsWith('=')) {
            moved.formula = shiftRelativeCellRefs(moved.formula, 1, 0)
          }
          nextCells[dstAddr] = moved
          delete nextCells[srcAddr]
        } else {
          delete nextCells[dstAddr]
        }
      }
    }
    norm = { ...norm, endRow: norm.endRow + 1 }
    curWb = replaceSheet(curWb, sheetIndex, {
      ...shiftSheet,
      cells: nextCells,
      rowCount: Math.max(shiftSheet.rowCount, norm.endRow + 1),
      colCount: Math.max(shiftSheet.colCount, norm.endCol + 1)
    })
  } else if (headerRowCount === 1 && norm.endRow === norm.startRow) {
    // Enforce >= 1 data row (matching Excel)
    const curSheet = curWb.sheets[sheetIndex]!
    const belowRow = norm.endRow + 1
    if (rowStripHasDataOrTable(curSheet, belowRow, norm.startCol, norm.endCol)) {
      curWb = insertRows(curWb, sheetIndex, belowRow, 1, { recalculate: false })
    }
    norm = { ...norm, endRow: norm.endRow + 1 }
  }

  // Final overlap check after any expansion
  const sheet = curWb.sheets[sheetIndex]!
  for (const existing of sheet.tables ?? []) {
    if (rangesOverlap(existing.range, norm)) {
      throw new Error(`Table range overlaps with existing table "${existing.displayName}".`)
    }
  }

  const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }
  const usedNames = new Set<string>()
  const columns: SpreadsheetTableColumn[] = []
  const colCount = norm.endCol - norm.startCol + 1

  for (let i = 0; i < colCount; i++) {
    const c = norm.startCol + i
    let rawHeader = ''
    if (headerRowCount > 0 && hasHeaders) {
      const cell = nextCells[formatCellRef(norm.startRow, c)]
      rawHeader =
        cell?.display !== undefined
          ? cell.display
          : cell?.value !== undefined && cell.value !== null
            ? String(cell.value)
            : ''
    }
    const colName = deduplicateColumnName(rawHeader, usedNames, i + 1)
    columns.push({ id: i + 1, name: colName })
    if (headerRowCount > 0) {
      applyRawInputToCellMap(nextCells, formatCellRef(norm.startRow, c), colName)
    }
  }

  const showFilterButton = input.showFilterButton ?? headerRowCount > 0
  const style: SpreadsheetTableStyleInfo = {
    name: input.style?.name ?? 'TableStyleMedium2',
    showFirstColumn: input.style?.showFirstColumn ?? false,
    showLastColumn: input.style?.showLastColumn ?? false,
    showRowStripes: input.style?.showRowStripes ?? true,
    showColumnStripes: input.style?.showColumnStripes ?? false
  }

  const newTable: SpreadsheetTable = {
    id: generateNextTableId(curWb),
    name: desiredName,
    displayName: desiredName,
    range: norm,
    headerRowCount,
    totalsRowCount: 0,
    totalsRowShown: false,
    columns,
    style,
    showFilterButton,
    ...(showFilterButton && headerRowCount > 0
      ? {
          autoFilter: {
            range: { ...norm },
            columns: {}
          }
        }
      : {})
  }

  const nextSheet: SpreadsheetSheetData = {
    ...sheet,
    cells: nextCells,
    rowCount: Math.max(sheet.rowCount, norm.endRow + 1),
    colCount: Math.max(sheet.colCount, norm.endCol + 1),
    tables: [...(sheet.tables ?? []), newTable]
  }
  if (clearExactSheetAutoFilter) {
    delete nextSheet.autoFilter
  }
  curWb = replaceSheet(curWb, sheetIndex, nextSheet)

  if (input.totalsRow) {
    curWb = updateTable(curWb, sheetIndex, newTable.id, { totalsRowCount: 1 }, { recalculate: false })
  }

  return options?.recalculate === false ? curWb : recalculateWorkbook(curWb)
}

/** Update an existing table (rename, resize, header/totals toggle, style flags, filter button). */
export function updateTable(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  tableIdOrName: number | string,
  patch: UpdateTablePatch,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const initSheet = wb.sheets[sheetIndex]
  if (!initSheet) return wb
  const foundInit = findTableOnSheet(initSheet, tableIdOrName)
  if (!foundInit) {
    throw new Error(`Table "${String(tableIdOrName)}" was not found on sheet "${initSheet.name}".`)
  }

  let curWb = wb
  let tableId = foundInit.table.id

  // 1. Handle Totals Row toggle ON collision safety BEFORE mutating table object
  //    (check against effective target range if patch.range is supplied simultaneously!)
  if (patch.totalsRowCount === 1 && foundInit.table.totalsRowCount === 0) {
    const s = curWb.sheets[sheetIndex]!
    const tbl = findTableOnSheet(s, tableId)!.table
    const effRange = patch.range ? normalizeCellRange(patch.range) : tbl.range
    const belowRow = effRange.endRow + 1
    if (rowStripHasDataOrTable(s, belowRow, effRange.startCol, effRange.endCol, tbl.id)) {
      curWb = insertRows(curWb, sheetIndex, belowRow, 1, { recalculate: false })
    }
  }

  const sheet = curWb.sheets[sheetIndex]!
  const found = findTableOnSheet(sheet, tableId)!
  const current = found.table
  const nextTable = cloneTable(current)
  const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }

  // 2. Rename
  let renamedFrom: string | undefined
  if (patch.name !== undefined && patch.name.trim() !== current.displayName) {
    const nextName = patch.name.trim()
    const check = validateTableName(curWb, nextName, current.id)
    if (!check.valid) throw new Error(check.error)
    renamedFrom = current.displayName
    nextTable.name = nextName
    nextTable.displayName = nextName
  }

  // 3. Resize explicit range
  let resizedEndRowWithTotals = false
  if (patch.range !== undefined) {
    const nextRange = normalizeCellRange(patch.range)
    const minRows = (patch.headerRowCount ?? nextTable.headerRowCount) + nextTable.totalsRowCount + 1
    if (nextRange.endRow - nextRange.startRow + 1 < minRows) {
      throw new Error('Table range is too small for its header, data, and totals rows.')
    }
    for (const other of sheet.tables ?? []) {
      if (other.id === current.id) continue
      if (rangesOverlap(other.range, nextRange)) {
        throw new Error(`Table range overlaps with existing table "${other.displayName}".`)
      }
    }
    if (
      current.totalsRowCount === 1 &&
      patch.totalsRowCount !== 0 &&
      nextRange.endRow !== current.range.endRow
    ) {
      // Clear old totals row cells so they don't remain stranded inside data rows
      for (let c = current.range.startCol; c <= current.range.endCol; c++) {
        delete nextCells[formatCellRef(current.range.endRow, c)]
      }
      resizedEndRowWithTotals = true
    }
    const newColCount = nextRange.endCol - nextRange.startCol + 1
    const usedNames = new Set<string>()
    const nextCols: SpreadsheetTableColumn[] = []
    let maxColId = nextTable.columns.reduce((m, c) => Math.max(m, c.id), 0)
    for (let i = 0; i < newColCount; i++) {
      const existingCol = nextTable.columns[i]
      if (existingCol) {
        const dedup = deduplicateColumnName(existingCol.name, usedNames, i + 1)
        nextCols.push({ ...existingCol, name: dedup })
      } else {
        const hdrCell =
          nextTable.headerRowCount > 0
            ? nextCells[formatCellRef(nextRange.startRow, nextRange.startCol + i)]
            : undefined
        const rawHdr =
          hdrCell?.display !== undefined
            ? hdrCell.display
            : hdrCell?.value !== undefined && hdrCell.value !== null
              ? String(hdrCell.value)
              : ''
        const colName = deduplicateColumnName(rawHdr, usedNames, i + 1)
        maxColId++
        nextCols.push({ id: maxColId, name: colName })
        if (nextTable.headerRowCount > 0) {
          applyRawInputToCellMap(nextCells, formatCellRef(nextRange.startRow, nextRange.startCol + i), colName)
        }
      }
    }
    nextTable.range = nextRange
    nextTable.columns = nextCols
    if (resizedEndRowWithTotals) {
      writeTotalsRowCells(nextCells, nextTable)
    }
  }

  // 4. Header row toggle
  if (patch.headerRowCount !== undefined && patch.headerRowCount !== nextTable.headerRowCount) {
    nextTable.headerRowCount = patch.headerRowCount
    if (patch.headerRowCount === 0) {
      nextTable.showFilterButton = false
    } else {
      for (let i = 0; i < nextTable.columns.length; i++) {
        applyRawInputToCellMap(
          nextCells,
          formatCellRef(nextTable.range.startRow, nextTable.range.startCol + i),
          nextTable.columns[i]!.name
        )
      }
    }
  }

  // 5. Totals row toggle (ON <-> OFF)
  if (patch.totalsRowCount !== undefined && patch.totalsRowCount !== nextTable.totalsRowCount) {
    if (patch.totalsRowCount === 1) {
      nextTable.totalsRowCount = 1
      nextTable.totalsRowShown = true
      nextTable.range = { ...nextTable.range, endRow: nextTable.range.endRow + 1 }
      // If no column has any total configured yet, apply Excel defaults: col 0 = "Total", last col = sum
      const hasAnyTotalConfig = nextTable.columns.some(
        (c) =>
          (c.totalsRowFunction && c.totalsRowFunction !== 'none') ||
          (c.totalsRowLabel !== undefined && c.totalsRowLabel !== '') ||
          (c.totalsRowFormula !== undefined && c.totalsRowFormula !== '')
      )
      if (!hasAnyTotalConfig && nextTable.columns.length > 0) {
        if (nextTable.columns.length === 1) {
          nextTable.columns[0]!.totalsRowFunction = 'sum'
        } else {
          nextTable.columns[0]!.totalsRowLabel = 'Total'
          nextTable.columns[nextTable.columns.length - 1]!.totalsRowFunction = 'sum'
        }
      }
      writeTotalsRowCells(nextCells, nextTable)
    } else {
      // Clear totals row cells and shrink endRow while preserving column total configs!
      const oldTotalsRow = nextTable.range.endRow
      for (let c = nextTable.range.startCol; c <= nextTable.range.endCol; c++) {
        delete nextCells[formatCellRef(oldTotalsRow, c)]
      }
      nextTable.totalsRowCount = 0
      nextTable.totalsRowShown = true
      nextTable.range = { ...nextTable.range, endRow: Math.max(nextTable.range.startRow, nextTable.range.endRow - 1) }
    }
  }

  // 6. Style & filter button
  if (patch.style) {
    nextTable.style = { ...nextTable.style, ...patch.style }
  }
  if (patch.showFilterButton !== undefined) {
    nextTable.showFilterButton = nextTable.headerRowCount > 0 ? patch.showFilterButton : false
  }
  const sections = getTableSections(nextTable)
  if (nextTable.showFilterButton && sections.headerRow !== null && sections.dataRange) {
    nextTable.autoFilter = {
      range: {
        startRow: sections.headerRow,
        startCol: nextTable.range.startCol,
        endRow: sections.dataRange.endRow,
        endCol: nextTable.range.endCol
      },
      columns: nextTable.autoFilter?.columns ? { ...nextTable.autoFilter.columns } : {},
      ...(nextTable.autoFilter?.sort ? { sort: { ...nextTable.autoFilter.sort } } : {})
    }
  } else if (!nextTable.showFilterButton) {
    delete nextTable.autoFilter
  }

  const nextTables = (sheet.tables ?? []).slice()
  nextTables[found.index] = nextTable
  const draftSheet: SpreadsheetSheetData = {
    ...sheet,
    cells: nextCells,
    rowCount: Math.max(sheet.rowCount, nextTable.range.endRow + 1),
    colCount: Math.max(sheet.colCount, nextTable.range.endCol + 1),
    tables: nextTables
  }
  const reconciledHidden = reconcileSheetHiddenRows(sheet, draftSheet)
  if (reconciledHidden && reconciledHidden.length > 0) {
    draftSheet.hiddenRows = reconciledHidden
  } else {
    delete draftSheet.hiddenRows
  }
  curWb = replaceSheet(curWb, sheetIndex, draftSheet)

  if (renamedFrom !== undefined) {
    curWb = rewriteStructuredRefsAcrossWorkbook(curWb, {
      oldTableName: renamedFrom,
      newTableName: nextTable.displayName
    })
  }

  return options?.recalculate === false ? curWb : recalculateWorkbook(curWb)
}

/** Configure a Totals Row aggregation function, label, or custom formula on one table column. */
export function setTableColumnTotal(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  tableIdOrName: number | string,
  colIndex: number,
  fn: SpreadsheetTableTotalsFunction,
  customFormulaOrLabel?: string,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const initSheet = wb.sheets[sheetIndex]
  if (!initSheet) return wb
  const foundInit = findTableOnSheet(initSheet, tableIdOrName)
  if (!foundInit) {
    throw new Error(`Table "${String(tableIdOrName)}" was not found.`)
  }
  let curWb = wb
  if (foundInit.table.totalsRowCount === 0) {
    curWb = updateTable(curWb, sheetIndex, foundInit.table.id, { totalsRowCount: 1 }, { recalculate: false })
  }

  const sheet = curWb.sheets[sheetIndex]!
  const found = findTableOnSheet(sheet, foundInit.table.id)!
  const nextTable = cloneTable(found.table)
  const colDef = nextTable.columns[colIndex]
  if (!colDef) return curWb

  if (fn === 'none') {
    delete colDef.totalsRowFunction
    delete colDef.totalsRowFormula
    if (customFormulaOrLabel !== undefined && customFormulaOrLabel !== '') {
      colDef.totalsRowLabel = customFormulaOrLabel
    } else {
      delete colDef.totalsRowLabel
    }
  } else if (fn === 'custom') {
    colDef.totalsRowFunction = 'custom'
    delete colDef.totalsRowLabel
    colDef.totalsRowFormula = (customFormulaOrLabel ?? '').replace(/^=/, '')
  } else {
    colDef.totalsRowFunction = fn
    delete colDef.totalsRowLabel
    delete colDef.totalsRowFormula
  }

  const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }
  writeTotalsRowCells(nextCells, nextTable)

  const nextTables = (sheet.tables ?? []).slice()
  nextTables[found.index] = nextTable
  curWb = replaceSheet(curWb, sheetIndex, {
    ...sheet,
    cells: nextCells,
    tables: nextTables
  })
  return options?.recalculate === false ? curWb : recalculateWorkbook(curWb)
}

/**
 * Convert an Excel Table back to a normal range:
 * - Materializes header/totals visual styling onto cells without overriding explicit cell styles
 * - Rewrites structured formulas targeting this table across the workbook to A1 ranges
 * - Removes table metadata and unhides rows hidden solely by this table's filter
 */
export function convertTableToRange(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  tableIdOrName: number | string,
  options?: WorkbookMutationOptions
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb
  const found = findTableOnSheet(sheet, tableIdOrName)
  if (!found) {
    throw new Error(`Table "${String(tableIdOrName)}" was not found.`)
  }
  const table = found.table

  // 1. Rewrite structured references targeting this table across all sheets (cells, other tables' formulas, and definedNames) to A1 refs
  let curWb: SpreadsheetWorkbookData = {
    ...wb,
    sheets: wb.sheets.map((s, sIdx) => {
      let changed = false
      const nextCells: Record<string, SpreadsheetCellData> = { ...s.cells }
      for (const [addr, cell] of Object.entries(s.cells)) {
        if (!cell.formula || !cell.formula.startsWith('=')) continue
        const coord = parseCellRef(addr)
        if (!coord) continue
        const converted = convertTableStructuredRefsToA1(
          cell.formula,
          wb,
          sIdx,
          coord.row,
          sheetIndex,
          table,
          coord.col
        )
        if (converted !== cell.formula) {
          nextCells[addr] = { ...cell, formula: converted }
          changed = true
        }
      }
      let nextTables = s.tables
      if (s.tables && s.tables.length > 0) {
        let anyTblChanged = false
        const mappedTables = s.tables.map((otherTbl) => {
          if (sIdx === sheetIndex && otherTbl.id === table.id) return otherTbl
          const otherSec = getTableSections(otherTbl)
          const calcRow = otherSec.dataRange?.startRow ?? otherTbl.range.startRow
          const totRow = otherSec.totalsRow ?? otherTbl.range.endRow
          let colsChanged = false
          const nextCols = otherTbl.columns.map((col, colIdx) => {
            const absCol = otherTbl.range.startCol + colIdx
            let nextCalc = col.calculatedColumnFormula
            let nextTot = col.totalsRowFormula
            if (nextCalc) {
              const conv = convertTableStructuredRefsToA1(
                `=${nextCalc}`,
                wb,
                sIdx,
                calcRow,
                sheetIndex,
                table,
                absCol
              ).slice(1)
              if (conv !== nextCalc) {
                nextCalc = conv
                colsChanged = true
              }
            }
            if (nextTot) {
              const conv = convertTableStructuredRefsToA1(
                `=${nextTot}`,
                wb,
                sIdx,
                totRow,
                sheetIndex,
                table,
                absCol
              ).slice(1)
              if (conv !== nextTot) {
                nextTot = conv
                colsChanged = true
              }
            }
            return colsChanged
              ? {
                  ...col,
                  ...(nextCalc !== undefined ? { calculatedColumnFormula: nextCalc } : {}),
                  ...(nextTot !== undefined ? { totalsRowFormula: nextTot } : {})
                }
              : col
          })
          if (colsChanged) {
            anyTblChanged = true
            return { ...otherTbl, columns: nextCols }
          }
          return otherTbl
        })
        if (anyTblChanged) {
          nextTables = mappedTables
          changed = true
        }
      }
      const nextCharts = convertTableStructuredRefsInCharts(s.charts, wb, sIdx, sheetIndex, table)
      if (nextCharts && s.charts) {
        changed = true
      }
      return changed
        ? {
            ...s,
            cells: nextCells,
            ...(nextTables ? { tables: nextTables } : {}),
            ...(nextCharts ? { charts: nextCharts } : {})
          }
        : s
    }),
    ...(wb.definedNames && wb.definedNames.length > 0
      ? {
          definedNames: wb.definedNames.map((dn) => {
            if (!dn.formula) return dn
            const evalSheetIdx = dn.localSheetId ?? sheetIndex
            const conv = convertTableStructuredRefsToA1(
              `=${dn.formula}`,
              wb,
              evalSheetIdx,
              0,
              sheetIndex,
              table,
              -1
            ).slice(1)
            return conv !== dn.formula ? { ...dn, formula: conv } : dn
          })
        }
      : {})
  }

  // 2. Materialize header/totals styling onto cells where explicit style wasn't set
  const targetSheet = curWb.sheets[sheetIndex]!
  const nextCells: Record<string, SpreadsheetCellData> = { ...targetSheet.cells }
  const sections = getTableSections(table)
  const materializeRows = [
    ...(sections.headerRow !== null ? [sections.headerRow] : []),
    ...(sections.totalsRow !== null ? [sections.totalsRow] : [])
  ]
  for (const r of materializeRows) {
    for (let c = table.range.startCol; c <= table.range.endCol; c++) {
      const tblStyle = resolveTableCellStyle(targetSheet, r, c, 'light')
      if (!tblStyle) continue
      const addr = formatCellRef(r, c)
      const existing = nextCells[addr]
      const merged: SpreadsheetCellStyle = { ...tblStyle, ...(existing?.style ?? {}) }
      nextCells[addr] = existing ? { ...existing, style: merged } : { style: merged }
    }
  }

  // 3. Remove table and reconcile hiddenRows (unhiding table-filtered rows while keeping manual hides!)
  const remainingTables = (targetSheet.tables ?? []).filter((_, i) => i !== found.index)
  const draftSheet: SpreadsheetSheetData = {
    ...targetSheet,
    cells: nextCells,
    ...(remainingTables.length > 0 ? { tables: remainingTables } : {})
  }
  if (remainingTables.length === 0) delete draftSheet.tables
  const hiddenRows = reconcileSheetHiddenRows(targetSheet, draftSheet)
  if (hiddenRows && hiddenRows.length > 0) {
    draftSheet.hiddenRows = hiddenRows
  } else {
    delete draftSheet.hiddenRows
  }

  curWb = replaceSheet(curWb, sheetIndex, draftSheet)
  return options?.recalculate === false ? curWb : recalculateWorkbook(curWb)
}

/** Delete an Excel Table (and optionally clear its cell range). */
export function deleteTable(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  tableIdOrName: number | string,
  options?: WorkbookMutationOptions & { clearCells?: boolean }
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb
  const found = findTableOnSheet(sheet, tableIdOrName)
  if (!found) {
    throw new Error(`Table "${String(tableIdOrName)}" was not found.`)
  }
  const table = found.table

  const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }
  if (options?.clearCells) {
    for (let r = table.range.startRow; r <= table.range.endRow; r++) {
      for (let c = table.range.startCol; c <= table.range.endCol; c++) {
        delete nextCells[formatCellRef(r, c)]
      }
    }
  }

  const remaining = (sheet.tables ?? []).filter((_, i) => i !== found.index)
  const draftSheet: SpreadsheetSheetData = {
    ...sheet,
    cells: nextCells,
    ...(remaining.length > 0 ? { tables: remaining } : {})
  }
  if (remaining.length === 0) delete draftSheet.tables
  const hiddenRows = reconcileSheetHiddenRows(sheet, draftSheet)
  if (hiddenRows && hiddenRows.length > 0) {
    draftSheet.hiddenRows = hiddenRows
  } else {
    delete draftSheet.hiddenRows
  }

  const updated = replaceSheet(wb, sheetIndex, draftSheet)
  return options?.recalculate === false ? updated : recalculateWorkbook(updated)
}

function applyTableHooksAfterBatchEdit(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  entries: readonly CellBatchInput[],
  hooks: { autoExpand: boolean; autoFillFormula: boolean }
): SpreadsheetWorkbookData {
  let curWb = wb

  for (const entry of entries) {
    if (entry.rawInput === undefined || entry.row < 0 || entry.col < 0) continue
    const sheet = curWb.sheets[sheetIndex]!
    const tables = sheet.tables ?? []
    if (tables.length === 0) break

    // 1. Check if editing inside an existing table
    const insideIdx = tables.findIndex(
      (t) =>
        entry.row >= t.range.startRow &&
        entry.row <= t.range.endRow &&
        entry.col >= t.range.startCol &&
        entry.col <= t.range.endCol
    )

    if (insideIdx >= 0) {
      const tbl = cloneTable(tables[insideIdx]!)
      const sections = getTableSections(tbl)
      const colOffset = entry.col - tbl.range.startCol

      // 1a. Header cell edit -> sync column name & rewrite structured refs across workbook
      if (sections.headerRow !== null && entry.row === sections.headerRow) {
        const colDef = tbl.columns[colOffset]
        if (colDef) {
          const oldColName = colDef.name
          const used = new Set<string>(
            tbl.columns.filter((_, i) => i !== colOffset).map((c) => c.name.toLowerCase())
          )
          const nextName = deduplicateColumnName(entry.rawInput, used, colOffset + 1)
          if (nextName !== oldColName) {
            colDef.name = nextName
            const nextCells = { ...sheet.cells }
            applyRawInputToCellMap(nextCells, formatCellRef(entry.row, entry.col), nextName)
            const nextTables = tables.slice()
            nextTables[insideIdx] = tbl
            curWb = replaceSheet(curWb, sheetIndex, {
              ...sheet,
              cells: nextCells,
              tables: nextTables
            })
            curWb = rewriteStructuredRefsAcrossWorkbook(curWb, {
              tableName: tbl.displayName,
              oldColName,
              newColName: nextName,
              tableSheetIdx: sheetIndex,
              tableRange: tbl.range
            })
          }
        }
        continue
      }

      // 1b. Calculated-column auto-fill on data cell formula entry (opt-in)
      if (
        hooks.autoFillFormula &&
        entry.rawInput.startsWith('=') &&
        sections.dataRange &&
        entry.row >= sections.dataRange.startRow &&
        entry.row <= sections.dataRange.endRow
      ) {
        const colDef = tbl.columns[colOffset]
        if (colDef) {
          const prevCalc = colDef.calculatedColumnFormula
          const dataStartRow = sections.dataRange.startRow
          const normalizedBaseFormula = shiftRelativeCellRefs(
            entry.rawInput,
            dataStartRow - entry.row,
            0
          )
          const nextCells = { ...sheet.cells }
          let filledAny = false
          for (let r = dataStartRow; r <= sections.dataRange.endRow; r++) {
            if (r === entry.row) continue
            const addr = formatCellRef(r, entry.col)
            const sibling = nextCells[addr]
            const isBlank =
              !sibling ||
              ((!sibling.formula || sibling.formula === '') &&
                (sibling.value === undefined || sibling.value === null || sibling.value === ''))
            const expectedPrevForRow =
              prevCalc !== undefined
                ? shiftRelativeCellRefs(`=${prevCalc}`, r - dataStartRow, 0)
                : undefined
            const matchesPrevCalc =
              expectedPrevForRow !== undefined &&
              sibling?.formula !== undefined &&
              sibling.formula === expectedPrevForRow
            if (isBlank || matchesPrevCalc) {
              const shifted = shiftRelativeCellRefs(normalizedBaseFormula, r - dataStartRow, 0)
              applyRawInputToCellMap(nextCells, addr, shifted)
              filledAny = true
            }
          }
          colDef.calculatedColumnFormula = normalizedBaseFormula.slice(1)
          const nextTables = tables.slice()
          nextTables[insideIdx] = tbl
          curWb = replaceSheet(curWb, sheetIndex, {
            ...sheet,
            cells: filledAny ? nextCells : sheet.cells,
            tables: nextTables
          })
        }
      }
      continue
    }

    // 2. Auto-expansion when typing non-empty text directly below or right of a table (opt-in)
    if (!hooks.autoExpand || entry.rawInput === '') continue

    // 2a. Expand downward (row === endRow + 1, totalsRowCount === 0)
    const belowIdx = tables.findIndex(
      (t) =>
        t.totalsRowCount === 0 &&
        entry.row === t.range.endRow + 1 &&
        entry.col >= t.range.startCol &&
        entry.col <= t.range.endCol
    )
    if (belowIdx >= 0) {
      const tbl = cloneTable(tables[belowIdx]!)
      const expandedRange: CellRange = { ...tbl.range, endRow: tbl.range.endRow + 1 }
      const overlapsOther = tables.some((other, idx) => idx !== belowIdx && rangesOverlap(other.range, expandedRange))
      if (!overlapsOther) {
        tbl.range = expandedRange
        if (tbl.autoFilter) {
          tbl.autoFilter = {
            ...tbl.autoFilter,
            range: { ...tbl.autoFilter.range, endRow: expandedRange.endRow }
          }
        }
        const nextCells = { ...sheet.cells }
        const sections = getTableSections(tbl)
        const dataStartRow = sections.dataRange?.startRow ?? tbl.range.startRow + tbl.headerRowCount
        // Propagate calculatedColumnFormula (always shifted from dataRange.startRow!) into the new row
        for (let i = 0; i < tbl.columns.length; i++) {
          const c = tbl.range.startCol + i
          if (c === entry.col) continue
          const calc = tbl.columns[i]!.calculatedColumnFormula
          if (!calc) continue
          const formulaToWrite = shiftRelativeCellRefs(`=${calc}`, entry.row - dataStartRow, 0)
          applyRawInputToCellMap(nextCells, formatCellRef(entry.row, c), formulaToWrite)
        }
        const nextTables = tables.slice()
        nextTables[belowIdx] = tbl
        curWb = replaceSheet(curWb, sheetIndex, {
          ...sheet,
          cells: nextCells,
          rowCount: Math.max(sheet.rowCount, expandedRange.endRow + 1),
          tables: nextTables
        })
        continue
      }
    }

    // 2b. Expand rightward (col === endCol + 1)
    const rightIdx = tables.findIndex(
      (t) =>
        entry.col === t.range.endCol + 1 &&
        entry.row >= t.range.startRow &&
        entry.row <= t.range.endRow
    )
    if (rightIdx >= 0) {
      const tbl = cloneTable(tables[rightIdx]!)
      const expandedRange: CellRange = { ...tbl.range, endCol: tbl.range.endCol + 1 }
      const overlapsOther = tables.some((other, idx) => idx !== rightIdx && rangesOverlap(other.range, expandedRange))
      if (!overlapsOther) {
        const sections = getTableSections(tbl)
        const used = new Set(tbl.columns.map((c) => c.name.toLowerCase()))
        const isHeaderEdit = sections.headerRow !== null && entry.row === sections.headerRow
        const nextColName = deduplicateColumnName(
          isHeaderEdit ? entry.rawInput : '',
          used,
          tbl.columns.length + 1
        )
        const nextId = tbl.columns.reduce((m, c) => Math.max(m, c.id), 0) + 1
        tbl.range = expandedRange
        tbl.columns.push({ id: nextId, name: nextColName })
        if (tbl.autoFilter) {
          tbl.autoFilter = {
            ...tbl.autoFilter,
            range: { ...tbl.autoFilter.range, endCol: expandedRange.endCol }
          }
        }
        const nextCells = { ...sheet.cells }
        if (sections.headerRow !== null) {
          applyRawInputToCellMap(nextCells, formatCellRef(sections.headerRow, entry.col), nextColName)
        }
        const nextTables = tables.slice()
        nextTables[rightIdx] = tbl
        curWb = replaceSheet(curWb, sheetIndex, {
          ...sheet,
          cells: nextCells,
          colCount: Math.max(sheet.colCount, expandedRange.endCol + 1),
          tables: nextTables
        })
      }
    }
  }

  return curWb
}

function shiftTablesForAxis(
  tables: readonly SpreadsheetTable[] | undefined,
  axis: ShiftAxis,
  atIndex: number,
  delta: number,
  shiftedCells?: Record<string, SpreadsheetCellData>
): SpreadsheetTable[] | undefined {
  if (!tables || tables.length === 0) return undefined
  const delEnd = delta < 0 ? atIndex - delta - 1 : -1
  const out: SpreadsheetTable[] = []

  for (const tbl of tables) {
    const next = cloneTable(tbl)
    const start = axis === 'row' ? next.range.startRow : next.range.startCol
    const end = axis === 'row' ? next.range.endRow : next.range.endCol

    let nextStart = start
    let nextEnd = end

    if (delta > 0) {
      if (start >= atIndex) {
        nextStart = start + delta
        nextEnd = end + delta
      } else if (end >= atIndex) {
        nextEnd = end + delta
      }
    } else {
      if (start > delEnd) nextStart = start + delta
      else if (start >= atIndex) nextStart = atIndex
      if (end > delEnd) nextEnd = end + delta
      else if (end >= atIndex) nextEnd = atIndex - 1

      if (nextEnd < nextStart) {
        // Entire table deleted
        continue
      }
    }

    if (axis === 'row') {
      // Preserve >= 1 blank data row when header survives a deleteRows wiping all data rows
      const minRows = next.headerRowCount + next.totalsRowCount + 1
      let paddedBlankDataRow = false
      if (delta < 0 && nextEnd - nextStart + 1 < minRows) {
        // Check if header itself was deleted along with everything else
        if (next.headerRowCount > 0 && atIndex <= start && delEnd >= start) {
          continue
        }
        nextEnd = nextStart + minRows - 1
        paddedBlankDataRow = true
      }
      next.range = { ...next.range, startRow: nextStart, endRow: nextEnd }
      if (paddedBlankDataRow && next.totalsRowCount === 1 && shiftedCells) {
        // Totals row cells were shifted up into the blank data row; clear the data row and restore totals on endRow!
        const blankDataRow = nextStart + next.headerRowCount
        for (let c = next.range.startCol; c <= next.range.endCol; c++) {
          delete shiftedCells[formatCellRef(blankDataRow, c)]
        }
        writeTotalsRowCells(shiftedCells, next)
      }
    } else {
      // Adjust columns list when inserting/deleting columns inside the table
      if (delta > 0 && atIndex > start && atIndex <= end) {
        const insertOffset = atIndex - start
        const used = new Set(next.columns.map((c) => c.name.toLowerCase()))
        let maxId = next.columns.reduce((m, c) => Math.max(m, c.id), 0)
        const insertedCols: SpreadsheetTableColumn[] = []
        for (let k = 0; k < delta; k++) {
          maxId++
          insertedCols.push({
            id: maxId,
            name: deduplicateColumnName('', used, next.columns.length + k + 1)
          })
        }
        next.columns.splice(insertOffset, 0, ...insertedCols)
      } else if (delta < 0) {
        const kept: SpreadsheetTableColumn[] = []
        for (let i = 0; i < next.columns.length; i++) {
          const absCol = start + i
          if (absCol >= atIndex && absCol <= delEnd) continue
          kept.push(next.columns[i]!)
        }
        if (kept.length === 0) continue
        next.columns = kept
      }
      next.range = { ...next.range, startCol: nextStart, endCol: nextEnd }
    }

    if (next.autoFilter) {
      const shiftedAf = shiftAutoFilter(next.autoFilter, axis, atIndex, delta)
      if (shiftedAf) {
        const sec = getTableSections(next)
        next.autoFilter = {
          ...shiftedAf,
          range: {
            startRow: sec.headerRow ?? next.range.startRow,
            startCol: next.range.startCol,
            endRow: sec.dataRange?.endRow ?? next.range.endRow,
            endCol: next.range.endCol
          }
        }
      } else {
        delete next.autoFilter
      }
    }

    out.push(next)
  }

  return out.length > 0 ? out : undefined
}

// =============================================================================
// Embedded Chart CRUD
// =============================================================================

export interface AddChartInput {
  type: SpreadsheetChartType
  grouping?: SpreadsheetChartGrouping
  title?: string
  dataRange?: CellRange
  seriesInRows?: boolean
  series?: Array<Omit<SpreadsheetChartSeries, 'id'> & { id?: string }>
  anchor?: SpreadsheetChartAnchor
  legendPosition?: SpreadsheetChartLegendPosition
  xAxisTitle?: string
  yAxisTitle?: string
  showGridlines?: boolean
  showDataLabels?: boolean
  plotVisibleOnly?: boolean
}

export type UpdateChartPatch = Partial<Omit<SpreadsheetChart, 'id'>>

const DEFAULT_CHART_ANCHOR: SpreadsheetChartAnchor = {
  fromCol: 1,
  fromRow: 1,
  fromColOffPx: 0,
  fromRowOffPx: 0,
  toCol: 6,
  toRow: 13,
  toColOffPx: 0,
  toRowOffPx: 0
}

/** Add an embedded chart to `sheetIndex` (inferring series from `dataRange` if explicit `series` is omitted). */
export function addChart(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  input: AddChartInput
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb

  const inferred = input.dataRange
    ? inferChartFromRange(wb, sheetIndex, input.dataRange, {
        type: input.type,
        grouping: input.grouping,
        seriesInRows: input.seriesInRows,
        title: input.title
      })
    : null

  const rawSeries =
    input.series && input.series.length > 0
      ? input.series.map((s, idx) => ({
          ...s,
          id: s.id?.trim() || `s-${idx + 1}`
        }))
      : (inferred?.series ?? [])

  const anchor: SpreadsheetChartAnchor = input.anchor
    ? { ...input.anchor }
    : inferred?.anchor
      ? { ...inferred.anchor }
      : { ...DEFAULT_CHART_ANCHOR }

  const grouping: SpreadsheetChartGrouping | undefined =
    input.grouping ??
    inferred?.grouping ??
    (input.type === 'column' || input.type === 'bar' || input.type === 'combo'
      ? 'clustered'
      : input.type === 'line' || input.type === 'area'
        ? 'standard'
        : undefined)

  const newChart: SpreadsheetChart = {
    id: generateNextChartId(wb),
    type: input.type,
    ...(grouping ? { grouping } : {}),
    ...(input.title !== undefined && input.title.trim().length > 0 ? { title: input.title.trim() } : {}),
    anchor,
    series: rawSeries,
    legendPosition:
      input.legendPosition ??
      (rawSeries.length > 1 || input.type === 'pie' || input.type === 'doughnut' ? 'bottom' : 'none'),
    ...(input.xAxisTitle !== undefined && input.xAxisTitle.trim().length > 0
      ? { xAxisTitle: input.xAxisTitle.trim() }
      : {}),
    ...(input.yAxisTitle !== undefined && input.yAxisTitle.trim().length > 0
      ? { yAxisTitle: input.yAxisTitle.trim() }
      : {}),
    showGridlines: input.showGridlines ?? (input.type !== 'pie' && input.type !== 'doughnut'),
    showDataLabels: input.showDataLabels ?? false,
    plotVisibleOnly: input.plotVisibleOnly ?? true,
    ooxmlModified: true
  }

  return replaceSheet(wb, sheetIndex, {
    ...sheet,
    charts: [...(sheet.charts ?? []), newChart]
  })
}

/** Update an embedded chart's properties or series (clears stale caches on updated series and marks `ooxmlModified: true`). */
export function updateChart(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  chartId: string,
  patch: UpdateChartPatch
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  const existing = sheet?.charts
  if (!sheet || !existing || existing.length === 0) return wb

  const idx = existing.findIndex((c) => c.id === chartId)
  if (idx < 0) return wb

  const prev = existing[idx]!
  const nextSeries = patch.series
    ? patch.series.map((s, sIdx) => {
        const cleaned: SpreadsheetChartSeries = {
          ...s,
          id: s.id?.trim() || `s-${sIdx + 1}`
        }
        delete cleaned.cachedCategories
        delete cleaned.cachedValues
        delete cleaned.cachedXValues
        return cleaned
      })
    : prev.series.map((s) => ({ ...s }))

  const nextChart: SpreadsheetChart = {
    ...prev,
    ...patch,
    id: prev.id,
    anchor: patch.anchor ? { ...patch.anchor } : { ...prev.anchor },
    series: nextSeries,
    ooxmlModified: true
  }
  if (patch.type !== undefined && prev.unsupportedType) {
    delete nextChart.unsupportedType
  }
  if (nextChart.title !== undefined && nextChart.title.trim() === '') {
    delete nextChart.title
  }
  if (nextChart.xAxisTitle !== undefined && nextChart.xAxisTitle.trim() === '') {
    delete nextChart.xAxisTitle
  }
  if (nextChart.yAxisTitle !== undefined && nextChart.yAxisTitle.trim() === '') {
    delete nextChart.yAxisTitle
  }

  const nextCharts = existing.slice()
  nextCharts[idx] = nextChart
  return replaceSheet(wb, sheetIndex, { ...sheet, charts: nextCharts })
}

/** Move or resize an embedded chart's anchor without altering `ooxmlModified` (keeps untouched ChartML verbatim). */
export function moveResizeChart(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  chartId: string,
  anchor: SpreadsheetChartAnchor
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  const existing = sheet?.charts
  if (!sheet || !existing || existing.length === 0) return wb

  const idx = existing.findIndex((c) => c.id === chartId)
  if (idx < 0) return wb

  const nextCharts = existing.slice()
  nextCharts[idx] = {
    ...existing[idx]!,
    anchor: { ...anchor }
  }
  return replaceSheet(wb, sheetIndex, { ...sheet, charts: nextCharts })
}

/** Delete an embedded chart from `sheetIndex`. */
export function deleteChart(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  chartId: string
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  const existing = sheet?.charts
  if (!sheet || !existing || existing.length === 0) return wb

  const remaining = existing.filter((c) => c.id !== chartId)
  if (remaining.length === existing.length) return wb

  const nextSheet: SpreadsheetSheetData = { ...sheet }
  if (remaining.length > 0) {
    nextSheet.charts = remaining
  } else {
    delete nextSheet.charts
  }
  return replaceSheet(wb, sheetIndex, nextSheet)
}
