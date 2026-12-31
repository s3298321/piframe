/**
 * Pure Excel-compatible AutoFilter engine:
 * - Intelligent range detection (single cell CurrentRegion, full columns, header row auto-expand, explicit zone)
 * - Cascading unique-value checklists with `(Blanks)` and `*`/`?` wildcard search
 * - Text filters, Number filters (`between`, `topN`/`bottomN` items & percent, `aboveAverage`/`belowAverage`),
 *   two-clause AND/OR custom filters, and Filter by Color (cell fill / font color)
 * - Sorting within the AutoFilter data rows (header row stays fixed; relative formula row refs adjust;
 *   supports Sort A-Z / Z-A / Smallest-Largest / Largest-Smallest and Sort by Color)
 * - Clear single column filter, Clear all filters, Reapply, and Filter by Selected Cell's Value
 */

import type {
  SpreadsheetAutoFilter,
  SpreadsheetCellData,
  SpreadsheetCellValue,
  SpreadsheetColumnFilter,
  SpreadsheetFilterConditionOp,
  SpreadsheetFilterCriterion,
  SpreadsheetMergeRange,
  SpreadsheetSheetData,
  SpreadsheetTable,
  SpreadsheetWorkbookData
} from '../../shared/types'
import { formatCellDisplay, recalculateWorkbook } from './formulas'
import type { SortDirection } from './operations'
import {
  type CellRange,
  colIndexToLetters,
  formatCellRef,
  parseCellRef,
  shiftRelativeRowRefs
} from './refs'

export interface AutoFilterUniqueValue {
  /** Normalized display key (`''` represents blank cells). */
  key: string
  /** Label shown in checklist (`'(Blanks)'` for blank cells). */
  label: string
  isBlank: boolean
  count: number
  numericValue?: number
}

export interface AutoFilterColorOption {
  /** Normalized lowercase hex string, or `''` for No Fill / Automatic font. */
  color: string
  label: string
  count: number
}

export interface AutoFilterColumnStats {
  col: number
  headerLabel: string
  columnType: 'number' | 'text'
  uniqueValues: AutoFilterUniqueValue[]
  /** Keys currently passing this column's own filter (for pre-checking checkboxes). */
  selectedKeys: Set<string>
  fillColors: AutoFilterColorOption[]
  fontColors: AutoFilterColorOption[]
  activeFilter?: SpreadsheetColumnFilter
  activeSort?: SpreadsheetAutoFilter['sort']
  totalDataRows: number
}

export interface AutoFilterStatusSummary {
  /** Number of visible data rows in the AutoFilter range. */
  visibleCount: number
  /** Total number of data rows in the AutoFilter range (excluding header row). */
  totalCount: number
  /** True when at least one column filter is active. */
  hasActiveFilters: boolean
}

function isCellPopulated(cell: SpreadsheetCellData | undefined): boolean {
  if (!cell) return false
  if (cell.formula !== undefined && cell.formula.trim() !== '') return true
  if (cell.value !== undefined && cell.value !== null && cell.value !== '') return true
  if (cell.display !== undefined && cell.display !== '') return true
  return false
}

export function getAutoFilterCellDisplay(cell: SpreadsheetCellData | undefined): string {
  if (!cell) return ''
  if (cell.display !== undefined) return cell.display
  if (cell.value !== undefined && cell.value !== null) {
    return formatCellDisplay(cell.value, cell.style?.numFmt)
  }
  return ''
}

export function normalizeFilterColor(color: string | undefined): string {
  if (!color) return ''
  return color.trim().toLowerCase()
}

function getNumericCellValue(cell: SpreadsheetCellData | undefined): number | null {
  if (!cell) return null
  if (typeof cell.value === 'number' && Number.isFinite(cell.value)) {
    return cell.value
  }
  const text = getAutoFilterCellDisplay(cell).trim()
  if (!text) return null
  const cleaned = text.replace(/[$,%\s,]/g, '')
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(cleaned)) return null
  const num = Number(cleaned)
  return Number.isFinite(num) ? num : null
}

/**
 * Excel-style case-insensitive wildcard matcher.
 * Supports `*` (any sequence), `?` (single char), and `~` escape (`~*`, `~?`, `~~`).
 */
export function matchesExcelWildcard(
  text: string,
  pattern: string,
  matchWhole: boolean
): boolean {
  const source = text.toLowerCase()
  const pat = pattern.toLowerCase()
  let regexStr = ''
  for (let i = 0; i < pat.length; i++) {
    const ch = pat[i]!
    if (ch === '~' && i + 1 < pat.length) {
      const next = pat[i + 1]!
      regexStr += escapeRegexChar(next)
      i++
    } else if (ch === '*') {
      regexStr += '.*'
    } else if (ch === '?') {
      regexStr += '.'
    } else {
      regexStr += escapeRegexChar(ch)
    }
  }
  const wrapped = matchWhole ? `^${regexStr}$` : regexStr
  return new RegExp(wrapped, 's').test(source)
}

function escapeRegexChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Matches a search box query in the AutoFilter dropdown.
 * If the user typed `*` or `?`, uses wildcard matching (anchored if wildcards present, otherwise substring).
 */
export function matchesFilterSearchQuery(valueLabel: string, query: string): boolean {
  const trimmed = query.trim()
  if (!trimmed) return true
  if (trimmed.includes('*') || trimmed.includes('?') || trimmed.includes('~')) {
    return matchesExcelWildcard(valueLabel, trimmed, true)
  }
  return valueLabel.toLowerCase().includes(trimmed.toLowerCase())
}

function normalizeRange(range: CellRange): SpreadsheetMergeRange {
  return {
    startRow: Math.max(0, Math.min(range.startRow, range.endRow)),
    startCol: Math.max(0, Math.min(range.startCol, range.endCol)),
    endRow: Math.max(0, Math.max(range.startRow, range.endRow)),
    endCol: Math.max(0, Math.max(range.startCol, range.endCol))
  }
}

function collectPopulatedCoords(sheet: SpreadsheetSheetData): Array<{ row: number; col: number }> {
  const coords: Array<{ row: number; col: number }> = []
  for (const [address, cell] of Object.entries(sheet.cells)) {
    if (!isCellPopulated(cell)) continue
    const coord = parseCellRef(address)
    if (coord) coords.push(coord)
  }
  return coords
}

/**
 * Excel CurrentRegion detection: starting from a seed cell `(row, col)`, expand the bounding
 * rectangle whenever any populated cell lies on or adjacent (including diagonally) to the box,
 * stopping once a 1-cell blank moat surrounds the entire region.
 */
function detectCurrentRegion(
  sheet: SpreadsheetSheetData,
  seedRow: number,
  seedCol: number
): SpreadsheetMergeRange | null {
  const populated = collectPopulatedCoords(sheet)
  if (populated.length === 0) return null

  const hasPopulatedAt = (r: number, c: number): boolean =>
    isCellPopulated(sheet.cells[formatCellRef(r, c)])

  // If the clicked cell itself is empty, check its immediate 8 neighbors (just like Excel).
  let minRow = seedRow
  let maxRow = seedRow
  let minCol = seedCol
  let maxCol = seedCol
  let foundSeed = hasPopulatedAt(seedRow, seedCol)

  if (!foundSeed) {
    for (const coord of populated) {
      if (Math.abs(coord.row - seedRow) <= 1 && Math.abs(coord.col - seedCol) <= 1) {
        if (!foundSeed) {
          minRow = coord.row
          maxRow = coord.row
          minCol = coord.col
          maxCol = coord.col
          foundSeed = true
        } else {
          minRow = Math.min(minRow, coord.row)
          maxRow = Math.max(maxRow, coord.row)
          minCol = Math.min(minCol, coord.col)
          maxCol = Math.max(maxCol, coord.col)
        }
      }
    }
  }

  if (!foundSeed) {
    // Fallback to the full populated sheet bounds if user clicked in open whitespace.
    let sheetMinRow = Infinity
    let sheetMinCol = Infinity
    let sheetMaxRow = -1
    let sheetMaxCol = -1
    for (const coord of populated) {
      if (coord.row < sheetMinRow) sheetMinRow = coord.row
      if (coord.col < sheetMinCol) sheetMinCol = coord.col
      if (coord.row > sheetMaxRow) sheetMaxRow = coord.row
      if (coord.col > sheetMaxCol) sheetMaxCol = coord.col
    }
    if (sheetMaxRow < 0) return null
    return {
      startRow: sheetMinRow,
      startCol: sheetMinCol,
      endRow: sheetMaxRow,
      endCol: sheetMaxCol
    }
  }

  let changed = true
  while (changed) {
    changed = false
    for (const coord of populated) {
      if (
        coord.row >= minRow - 1 &&
        coord.row <= maxRow + 1 &&
        coord.col >= minCol - 1 &&
        coord.col <= maxCol + 1
      ) {
        if (coord.row < minRow) {
          minRow = coord.row
          changed = true
        }
        if (coord.row > maxRow) {
          maxRow = coord.row
          changed = true
        }
        if (coord.col < minCol) {
          minCol = coord.col
          changed = true
        }
        if (coord.col > maxCol) {
          maxCol = coord.col
          changed = true
        }
      }
    }
  }

  return { startRow: minRow, startCol: minCol, endRow: maxRow, endCol: maxCol }
}

/**
 * Determine the Excel AutoFilter range from the user's current selection:
 * 1. Full column(s) selected -> first populated row (or row 0) through last populated row in those columns.
 * 2. Single cell selected -> Excel's CurrentRegion contiguous data block.
 * 3. Single row across multiple columns -> treat as header row and auto-expand downward through contiguous rows.
 * 4. Explicit multi-row zone -> use that exact zone (first row = headers, remaining rows = data).
 */
export function detectAutoFilterRange(
  sheet: SpreadsheetSheetData,
  selection: CellRange,
  totalRows: number
): SpreadsheetMergeRange {
  const norm = normalizeRange(selection)
  const isSingleCell = norm.startRow === norm.endRow && norm.startCol === norm.endCol
  const isFullColumnSelection = norm.startRow === 0 && norm.endRow >= Math.max(1, totalRows - 1)
  const isSingleRowMultiCol = norm.startRow === norm.endRow && norm.endCol > norm.startCol

  if (isFullColumnSelection) {
    let minRow = Infinity
    let maxRow = -1
    for (const [address, cell] of Object.entries(sheet.cells)) {
      if (!isCellPopulated(cell)) continue
      const coord = parseCellRef(address)
      if (!coord) continue
      if (coord.col < norm.startCol || coord.col > norm.endCol) continue
      if (coord.row < minRow) minRow = coord.row
      if (coord.row > maxRow) maxRow = coord.row
    }
    if (maxRow >= 0 && Number.isFinite(minRow)) {
      return {
        startRow: minRow,
        startCol: norm.startCol,
        endRow: maxRow,
        endCol: norm.endCol
      }
    }
    return {
      startRow: 0,
      startCol: norm.startCol,
      endRow: 0,
      endCol: norm.endCol
    }
  }

  if (isSingleCell) {
    return detectCurrentRegion(sheet, norm.startRow, norm.startCol) ?? norm
  }

  if (isSingleRowMultiCol) {
    // Expand downward from selected header row until the first completely empty row in those columns.
    let endRow = norm.startRow
    const maxCandidateRow = Math.max(sheet.rowCount, totalRows)
    for (let r = norm.startRow + 1; r < maxCandidateRow; r++) {
      let rowHasData = false
      for (let c = norm.startCol; c <= norm.endCol; c++) {
        if (isCellPopulated(sheet.cells[formatCellRef(r, c)])) {
          rowHasData = true
          break
        }
      }
      if (!rowHasData) break
      endRow = r
    }
    return {
      startRow: norm.startRow,
      startCol: norm.startCol,
      endRow,
      endCol: norm.endCol
    }
  }

  return norm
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

/** Enable AutoFilter on the sheet using Excel's selection-based range detection. */
export function enableAutoFilter(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  selection: CellRange,
  totalRows: number
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb
  const range = detectAutoFilterRange(sheet, selection, totalRows)
  const draftSheet: SpreadsheetSheetData = {
    ...sheet,
    autoFilter: {
      range,
      columns: {}
    }
  }
  const hiddenRows = reconcileSheetHiddenRows(sheet, draftSheet)
  if (hiddenRows && hiddenRows.length > 0) {
    draftSheet.hiddenRows = hiddenRows
  } else {
    delete draftSheet.hiddenRows
  }
  return replaceSheet(wb, sheetIndex, draftSheet)
}

/** Turn off AutoFilter on the sheet, clearing sheet filters while preserving manual/table hidden rows. */
export function disableAutoFilter(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet || !sheet.autoFilter) {
    return wb
  }
  const draftSheet: SpreadsheetSheetData = { ...sheet }
  delete draftSheet.autoFilter
  const hiddenRows = reconcileSheetHiddenRows(sheet, draftSheet)
  if (hiddenRows && hiddenRows.length > 0) {
    draftSheet.hiddenRows = hiddenRows
  } else {
    delete draftSheet.hiddenRows
  }
  return replaceSheet(wb, sheetIndex, draftSheet)
}

/** Toggle AutoFilter on/off for the active sheet (matching Excel's Filter ribbon button & Ctrl+Shift+L). */
export function toggleAutoFilter(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  selection: CellRange,
  totalRows: number
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb
  if (sheet.autoFilter) {
    return disableAutoFilter(wb, sheetIndex)
  }
  return enableAutoFilter(wb, sheetIndex, selection, totalRows)
}

interface ColumnNumericContext {
  average: number | null
  sortedNumbersAsc: number[]
}

function computeColumnNumericContext(
  sheet: SpreadsheetSheetData,
  range: SpreadsheetMergeRange,
  col: number
): ColumnNumericContext {
  const nums: number[] = []
  for (let r = range.startRow + 1; r <= range.endRow; r++) {
    const n = getNumericCellValue(sheet.cells[formatCellRef(r, col)])
    if (n !== null) nums.push(n)
  }
  if (nums.length === 0) {
    return { average: null, sortedNumbersAsc: [] }
  }
  const sum = nums.reduce((acc, v) => acc + v, 0)
  nums.sort((a, b) => a - b)
  return {
    average: sum / nums.length,
    sortedNumbersAsc: nums
  }
}

function evaluateSingleCriterion(
  cell: SpreadsheetCellData | undefined,
  criterion: SpreadsheetFilterCriterion,
  numCtx: ColumnNumericContext
): boolean {
  const display = getAutoFilterCellDisplay(cell)
  const numeric = getNumericCellValue(cell)
  const rawVal = criterion.value ?? ''
  const targetNum = Number(rawVal.trim())
  const hasValidTargetNum = rawVal.trim() !== '' && Number.isFinite(targetNum)

  switch (criterion.op) {
    case 'equals': {
      if (rawVal === '') return display === ''
      if (numeric !== null && hasValidTargetNum) {
        return numeric === targetNum
      }
      return matchesExcelWildcard(display, rawVal, true)
    }
    case 'notEquals': {
      if (rawVal === '') return display !== ''
      if (numeric !== null && hasValidTargetNum) {
        return numeric !== targetNum
      }
      return !matchesExcelWildcard(display, rawVal, true)
    }
    case 'beginsWith': {
      if (!rawVal) return true
      return matchesExcelWildcard(display, `${rawVal}*`, true)
    }
    case 'endsWith': {
      if (!rawVal) return true
      return matchesExcelWildcard(display, `*${rawVal}`, true)
    }
    case 'contains': {
      if (!rawVal) return true
      return matchesExcelWildcard(display, `*${rawVal}*`, true)
    }
    case 'notContains': {
      if (!rawVal) return true
      return !matchesExcelWildcard(display, `*${rawVal}*`, true)
    }
    case 'gt': {
      if (!hasValidTargetNum || numeric === null) return false
      return numeric > targetNum
    }
    case 'gte': {
      if (!hasValidTargetNum || numeric === null) return false
      return numeric >= targetNum
    }
    case 'lt': {
      if (!hasValidTargetNum || numeric === null) return false
      return numeric < targetNum
    }
    case 'lte': {
      if (!hasValidTargetNum || numeric === null) return false
      return numeric <= targetNum
    }
    case 'between': {
      const rawVal2 = criterion.value2 ?? ''
      const targetNum2 = Number(rawVal2.trim())
      if (!hasValidTargetNum || rawVal2.trim() === '' || !Number.isFinite(targetNum2) || numeric === null) {
        return false
      }
      const lo = Math.min(targetNum, targetNum2)
      const hi = Math.max(targetNum, targetNum2)
      return numeric >= lo && numeric <= hi
    }
    case 'topN':
    case 'bottomN': {
      if (numeric === null || numCtx.sortedNumbersAsc.length === 0) return false
      const parsedN = Number.parseFloat(rawVal)
      const n = Number.isFinite(parsedN) && parsedN > 0 ? parsedN : 10
      const unit = criterion.value2 === 'percent' ? 'percent' : 'items'
      const total = numCtx.sortedNumbersAsc.length
      const count =
        unit === 'percent'
          ? Math.max(1, Math.ceil((Math.min(100, n) / 100) * total))
          : Math.max(1, Math.min(total, Math.round(n)))
      if (criterion.op === 'topN') {
        const threshold = numCtx.sortedNumbersAsc[total - count]!
        return numeric >= threshold
      }
      const threshold = numCtx.sortedNumbersAsc[count - 1]!
      return numeric <= threshold
    }
    case 'aboveAverage': {
      if (numeric === null || numCtx.average === null) return false
      return numeric > numCtx.average
    }
    case 'belowAverage': {
      if (numeric === null || numCtx.average === null) return false
      return numeric < numCtx.average
    }
    default:
      return true
  }
}

export function cellMatchesColumnFilter(
  cell: SpreadsheetCellData | undefined,
  filter: SpreadsheetColumnFilter,
  numCtx: ColumnNumericContext
): boolean {
  if (filter.kind === 'values') {
    const display = getAutoFilterCellDisplay(cell)
    return filter.values.includes(display)
  }
  if (filter.kind === 'color') {
    const cellColor =
      filter.target === 'fill'
        ? normalizeFilterColor(cell?.style?.fill)
        : normalizeFilterColor(cell?.style?.color)
    return cellColor === normalizeFilterColor(filter.color)
  }
  const firstMatch = evaluateSingleCriterion(cell, filter.first, numCtx)
  if (!filter.second) return firstMatch
  const secondMatch = evaluateSingleCriterion(cell, filter.second, numCtx)
  return filter.logic === 'and' ? firstMatch && secondMatch : firstMatch || secondMatch
}

/**
 * Evaluate all active column filters in `sheet.autoFilter` and return sorted 0-based hidden row indices.
 * Optionally excludes one column (`ignoreCol`) for Excel's cascading checklist population.
 */
export function evaluateAutoFilterHiddenRows(
  sheet: SpreadsheetSheetData,
  ignoreCol?: number
): number[] {
  const autoFilter = sheet.autoFilter
  if (!autoFilter) return []

  const activeEntries = Object.entries(autoFilter.columns)
    .map(([colStr, filter]) => ({ col: Number(colStr), filter }))
    .filter(
      (entry) =>
        Number.isInteger(entry.col) &&
        entry.col >= autoFilter.range.startCol &&
        entry.col <= autoFilter.range.endCol &&
        entry.col !== ignoreCol
    )

  if (activeEntries.length === 0) return []

  const numCtxByCol = new Map<number, ColumnNumericContext>()
  for (const entry of activeEntries) {
    if (entry.filter.kind === 'condition') {
      numCtxByCol.set(entry.col, computeColumnNumericContext(sheet, autoFilter.range, entry.col))
    }
  }

  const hidden: number[] = []
  for (let r = autoFilter.range.startRow + 1; r <= autoFilter.range.endRow; r++) {
    let visible = true
    for (const entry of activeEntries) {
      const cell = sheet.cells[formatCellRef(r, entry.col)]
      const numCtx = numCtxByCol.get(entry.col) ?? { average: null, sortedNumbersAsc: [] }
      if (!cellMatchesColumnFilter(cell, entry.filter, numCtx)) {
        visible = false
        break
      }
    }
    if (!visible) {
      hidden.push(r)
    }
  }
  return hidden
}

/** Compute cascading column stats (unique values, colors, column type, active filter/sort) for the column dropdown. */
export function getAutoFilterColumnStats(
  sheet: SpreadsheetSheetData,
  col: number
): AutoFilterColumnStats | null {
  const autoFilter = sheet.autoFilter
  if (!autoFilter) return null
  const { range } = autoFilter
  if (col < range.startCol || col > range.endCol) return null

  const headerCell = sheet.cells[formatCellRef(range.startRow, col)]
  const rawHeader = getAutoFilterCellDisplay(headerCell).trim()
  const headerLabel = rawHeader || `Column ${colIndexToLetters(col)}`

  // Cascading AutoFilter: exclude rows hidden by OTHER columns, but keep rows hidden only by THIS column.
  const otherHidden = new Set(evaluateAutoFilterHiddenRows(sheet, col))
  const ownFilter = autoFilter.columns[col]
  const ownNumCtx =
    ownFilter?.kind === 'condition'
      ? computeColumnNumericContext(sheet, range, col)
      : { average: null, sortedNumbersAsc: [] }

  const valueMap = new Map<string, AutoFilterUniqueValue>()
  const selectedKeys = new Set<string>()
  const fillMap = new Map<string, number>()
  const fontMap = new Map<string, number>()

  let numericCount = 0
  let nonEmptyCount = 0
  let totalDataRows = 0

  for (let r = range.startRow + 1; r <= range.endRow; r++) {
    if (otherHidden.has(r)) continue
    totalDataRows++
    const cell = sheet.cells[formatCellRef(r, col)]
    const display = getAutoFilterCellDisplay(cell)
    const isBlank = display === ''
    const numVal = getNumericCellValue(cell)
    if (!isBlank) {
      nonEmptyCount++
      if (numVal !== null) numericCount++
    }

    const existing = valueMap.get(display)
    if (existing) {
      existing.count++
    } else {
      valueMap.set(display, {
        key: display,
        label: isBlank ? '(Blanks)' : display,
        isBlank,
        count: 1,
        numericValue: numVal ?? undefined
      })
    }

    const passesOwn = ownFilter ? cellMatchesColumnFilter(cell, ownFilter, ownNumCtx) : true
    if (passesOwn) {
      selectedKeys.add(display)
    }

    const fill = normalizeFilterColor(cell?.style?.fill)
    fillMap.set(fill, (fillMap.get(fill) ?? 0) + 1)
    const font = normalizeFilterColor(cell?.style?.color)
    fontMap.set(font, (fontMap.get(font) ?? 0) + 1)
  }

  const uniqueValues = [...valueMap.values()].sort((a, b) => {
    if (a.isBlank !== b.isBlank) return a.isBlank ? 1 : -1
    if (a.numericValue !== undefined && b.numericValue !== undefined) {
      return a.numericValue - b.numericValue
    }
    if (a.numericValue !== undefined) return -1
    if (b.numericValue !== undefined) return 1
    return a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true })
  })

  const buildColorOptions = (
    map: Map<string, number>,
    emptyLabel: string
  ): AutoFilterColorOption[] => {
    // Only expose color options when at least one cell actually has an explicit color.
    const coloredKeys = [...map.keys()].filter((k) => k !== '')
    if (coloredKeys.length === 0) return []
    const options: AutoFilterColorOption[] = coloredKeys.sort().map((color) => ({
      color,
      label: color.toUpperCase(),
      count: map.get(color) ?? 0
    }))
    if (map.has('')) {
      options.push({
        color: '',
        label: emptyLabel,
        count: map.get('') ?? 0
      })
    }
    return options
  }

  const columnType: 'number' | 'text' =
    nonEmptyCount > 0 && numericCount / nonEmptyCount >= 0.5 ? 'number' : 'text'

  return {
    col,
    headerLabel,
    columnType,
    uniqueValues,
    selectedKeys,
    fillColors: buildColorOptions(fillMap, 'No Fill'),
    fontColors: buildColorOptions(fontMap, 'Automatic'),
    activeFilter: ownFilter,
    activeSort: autoFilter.sort?.col === col ? autoFilter.sort : undefined,
    totalDataRows
  }
}

/** Set or clear a column filter on an AutoFilter-enabled sheet and immediately update `hiddenRows`. */
export function setAutoFilterColumnFilter(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  col: number,
  filter: SpreadsheetColumnFilter | null
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet?.autoFilter) return wb
  const { range } = sheet.autoFilter
  if (col < range.startCol || col > range.endCol) return wb

  const nextColumns: Record<number, SpreadsheetColumnFilter> = { ...sheet.autoFilter.columns }
  if (filter === null) {
    delete nextColumns[col]
  } else {
    nextColumns[col] = filter
  }

  const draftSheet: SpreadsheetSheetData = {
    ...sheet,
    autoFilter: {
      ...sheet.autoFilter,
      columns: nextColumns
    }
  }
  const hiddenRows = reconcileSheetHiddenRows(sheet, draftSheet)
  const nextSheet: SpreadsheetSheetData = {
    ...draftSheet,
    hiddenRows: hiddenRows && hiddenRows.length > 0 ? hiddenRows : undefined
  }
  return replaceSheet(wb, sheetIndex, nextSheet)
}

/** Clear all active column filters while keeping AutoFilter enabled (header arrows remain). */
export function clearAllAutoFilters(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet?.autoFilter) return wb
  const draftSheet: SpreadsheetSheetData = {
    ...sheet,
    autoFilter: {
      ...sheet.autoFilter,
      columns: {}
    }
  }
  const hiddenRows = reconcileSheetHiddenRows(sheet, draftSheet)
  const nextSheet: SpreadsheetSheetData = {
    ...draftSheet,
    hiddenRows: hiddenRows && hiddenRows.length > 0 ? hiddenRows : undefined
  }
  return replaceSheet(wb, sheetIndex, nextSheet)
}

/** Re-evaluate all active column filters against current cell values (Excel's Reapply command). */
export function reapplyAutoFilter(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet?.autoFilter) return wb
  const hiddenRows = reconcileSheetHiddenRows(sheet, sheet)
  const nextSheet: SpreadsheetSheetData = {
    ...sheet,
    hiddenRows: hiddenRows && hiddenRows.length > 0 ? hiddenRows : undefined
  }
  return replaceSheet(wb, sheetIndex, nextSheet)
}

/** Excel's right-click "Filter by Selected Cell's Value" (auto-enables AutoFilter if needed). */
export function filterByCellValue(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  row: number,
  col: number,
  totalRows: number
): SpreadsheetWorkbookData {
  let nextWb = wb
  let sheet = nextWb.sheets[sheetIndex]
  if (!sheet) return wb

  const insideExisting =
    sheet.autoFilter &&
    row >= sheet.autoFilter.range.startRow &&
    row <= sheet.autoFilter.range.endRow &&
    col >= sheet.autoFilter.range.startCol &&
    col <= sheet.autoFilter.range.endCol

  if (!insideExisting) {
    nextWb = enableAutoFilter(
      nextWb,
      sheetIndex,
      { startRow: row, startCol: col, endRow: row, endCol: col },
      totalRows
    )
    sheet = nextWb.sheets[sheetIndex]!
  }

  const display = getAutoFilterCellDisplay(sheet.cells[formatCellRef(row, col)])
  return setAutoFilterColumnFilter(nextWb, sheetIndex, col, {
    kind: 'values',
    values: [display]
  })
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

function compareSortValues(a: SpreadsheetCellValue, b: SpreadsheetCellValue): number {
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

function reorderAutoFilterDataRows(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  comparator: (
    a: { originalRow: number; keyCell: SpreadsheetCellData | undefined },
    b: { originalRow: number; keyCell: SpreadsheetCellData | undefined }
  ) => number,
  col: number,
  nextSort: SpreadsheetAutoFilter['sort']
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet?.autoFilter) return wb
  const { range } = sheet.autoFilter
  const dataStart = range.startRow + 1
  const dataEnd = range.endRow
  if (col < range.startCol || col > range.endCol) return wb

  if (dataEnd <= dataStart) {
    // Nothing to reorder, still record sort indicator.
    const nextSheet: SpreadsheetSheetData = {
      ...sheet,
      autoFilter: { ...sheet.autoFilter, sort: nextSort }
    }
    return replaceSheet(wb, sheetIndex, nextSheet)
  }

  interface RowEntry {
    originalRow: number
    keyCell: SpreadsheetCellData | undefined
    rowCells: Array<{ col: number; cell: SpreadsheetCellData }>
  }

  const entries: RowEntry[] = []
  for (let r = dataStart; r <= dataEnd; r++) {
    const rowCells: Array<{ col: number; cell: SpreadsheetCellData }> = []
    for (let c = range.startCol; c <= range.endCol; c++) {
      const cell = sheet.cells[formatCellRef(r, c)]
      if (cell) rowCells.push({ col: c, cell })
    }
    entries.push({
      originalRow: r,
      keyCell: sheet.cells[formatCellRef(r, col)],
      rowCells
    })
  }

  entries.sort((a, b) => {
    const cmp = comparator(a, b)
    return cmp !== 0 ? cmp : a.originalRow - b.originalRow
  })

  const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }
  for (let r = dataStart; r <= dataEnd; r++) {
    for (let c = range.startCol; c <= range.endCol; c++) {
      delete nextCells[formatCellRef(r, c)]
    }
  }

  for (let i = 0; i < entries.length; i++) {
    const targetRow = dataStart + i
    const entry = entries[i]!
    const rowDelta = targetRow - entry.originalRow
    for (const item of entry.rowCells) {
      const movedCell: SpreadsheetCellData = { ...item.cell }
      if (movedCell.formula && movedCell.formula.startsWith('=') && rowDelta !== 0) {
        movedCell.formula = shiftRelativeRowRefs(movedCell.formula, rowDelta)
      }
      nextCells[formatCellRef(targetRow, item.col)] = movedCell
    }
  }

  const draftSheet: SpreadsheetSheetData = {
    ...sheet,
    cells: nextCells,
    autoFilter: {
      ...sheet.autoFilter,
      sort: nextSort
    }
  }
  const recalculated = recalculateWorkbook(replaceSheet(wb, sheetIndex, draftSheet))
  const recalcSheet = recalculated.sheets[sheetIndex]!
  const hiddenRows = evaluateAutoFilterHiddenRows(recalcSheet)
  return replaceSheet(recalculated, sheetIndex, {
    ...recalcSheet,
    hiddenRows: hiddenRows.length > 0 ? hiddenRows : undefined
  })
}

/** Sort AutoFilter data rows (`startRow + 1 .. endRow`) ascending or descending, keeping the header row fixed. */
export function sortAutoFilterByColumn(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  col: number,
  direction: SortDirection
): SpreadsheetWorkbookData {
  const dirMultiplier = direction === 'asc' ? 1 : -1
  return reorderAutoFilterDataRows(
    wb,
    sheetIndex,
    (a, b) => {
      const aEmpty = isEmptySortValue(a.keyCell?.value)
      const bEmpty = isEmptySortValue(b.keyCell?.value)
      if (aEmpty && bEmpty) return 0
      if (aEmpty) return 1
      if (bEmpty) return -1
      return compareSortValues(a.keyCell!.value!, b.keyCell!.value!) * dirMultiplier
    },
    col,
    { col, kind: 'value', direction }
  )
}

/** Sort AutoFilter data rows so rows matching the selected fill or font color move to the top (Excel "Put on Top"). */
export function sortAutoFilterByColor(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  col: number,
  target: 'fill' | 'font',
  color: string
): SpreadsheetWorkbookData {
  const normalizedTarget = normalizeFilterColor(color)
  return reorderAutoFilterDataRows(
    wb,
    sheetIndex,
    (a, b) => {
      const aColor = normalizeFilterColor(
        target === 'fill' ? a.keyCell?.style?.fill : a.keyCell?.style?.color
      )
      const bColor = normalizeFilterColor(
        target === 'fill' ? b.keyCell?.style?.fill : b.keyCell?.style?.color
      )
      const aMatches = aColor === normalizedTarget ? 0 : 1
      const bMatches = bColor === normalizedTarget ? 0 : 1
      return aMatches - bMatches
    },
    col,
    { col, kind: target, color: normalizedTarget }
  )
}

export function hasActiveColumnFilters(sheet: SpreadsheetSheetData): boolean {
  if (!sheet.autoFilter) return false
  return Object.keys(sheet.autoFilter.columns).length > 0
}

export function getAutoFilterStatusSummary(sheet: SpreadsheetSheetData): AutoFilterStatusSummary | null {
  const autoFilter = sheet.autoFilter
  if (!autoFilter) return null
  const totalCount = Math.max(0, autoFilter.range.endRow - autoFilter.range.startRow)
  const hiddenSet = new Set(sheet.hiddenRows ?? [])
  let hiddenInRange = 0
  for (let r = autoFilter.range.startRow + 1; r <= autoFilter.range.endRow; r++) {
    if (hiddenSet.has(r)) hiddenInRange++
  }
  return {
    visibleCount: Math.max(0, totalCount - hiddenInRange),
    totalCount,
    hasActiveFilters: hasActiveColumnFilters(sheet)
  }
}

export function isNumericConditionOp(op: SpreadsheetFilterConditionOp): boolean {
  return (
    op === 'gt' ||
    op === 'gte' ||
    op === 'lt' ||
    op === 'lte' ||
    op === 'between' ||
    op === 'topN' ||
    op === 'bottomN' ||
    op === 'aboveAverage' ||
    op === 'belowAverage'
  )
}

function getTableDataBounds(table: SpreadsheetTable): {
  headerRow: number | null
  dataStart: number
  dataEnd: number
  totalsRow: number | null
} | null {
  const hasHeader = table.headerRowCount > 0
  const hasTotals = table.totalsRowCount > 0
  const headerRow = hasHeader ? table.range.startRow : null
  const totalsRow = hasTotals ? table.range.endRow : null
  const dataStart = table.range.startRow + (hasHeader ? 1 : 0)
  const dataEnd = table.range.endRow - (hasTotals ? 1 : 0)
  if (dataStart > dataEnd) return null
  return { headerRow, dataStart, dataEnd, totalsRow }
}

/**
 * Compute the union of rows hidden by `sheet.autoFilter` and every active `table.autoFilter`
 * on `sheet` (never hiding a table's own header row or totals row).
 */
export function evaluateSheetFilterHiddenRows(sheet: SpreadsheetSheetData): Set<number> {
  const hidden = new Set<number>()

  if (sheet.autoFilter && Object.keys(sheet.autoFilter.columns).length > 0) {
    for (const r of evaluateAutoFilterHiddenRows(sheet)) {
      hidden.add(r)
    }
  }

  for (const tbl of sheet.tables ?? []) {
    if (!tbl.autoFilter || Object.keys(tbl.autoFilter.columns).length === 0) continue
    const bounds = getTableDataBounds(tbl)
    if (!bounds) continue
    const synthetic: SpreadsheetSheetData = {
      ...sheet,
      autoFilter: {
        ...tbl.autoFilter,
        range: {
          startRow: bounds.headerRow ?? bounds.dataStart,
          startCol: tbl.range.startCol,
          endRow: bounds.dataEnd,
          endCol: tbl.range.endCol
        }
      }
    }
    for (const r of evaluateAutoFilterHiddenRows(synthetic)) {
      if (r !== bounds.headerRow && r !== bounds.totalsRow) {
        hidden.add(r)
      }
    }
  }

  return hidden
}

/**
 * Preserve manually hidden rows (`prevHiddenRows \ prevFilterHidden`) while updating
 * filter-hidden rows to match `nextSheet`'s active sheet + table filters.
 */
export function reconcileSheetHiddenRows(
  prevSheet: SpreadsheetSheetData,
  nextSheet: SpreadsheetSheetData
): number[] | undefined {
  const prevFilterHidden = evaluateSheetFilterHiddenRows(prevSheet)
  const nextFilterHidden = evaluateSheetFilterHiddenRows(nextSheet)
  const combined = new Set<number>(nextFilterHidden)
  for (const r of prevSheet.hiddenRows ?? []) {
    if (!prevFilterHidden.has(r)) {
      combined.add(r)
    }
  }
  if (combined.size === 0) return undefined
  return Array.from(combined).sort((a, b) => a - b)
}

function findSheetTable(
  sheet: SpreadsheetSheetData,
  tableIdOrName: number | string
): { index: number; table: SpreadsheetTable } | null {
  const tables = sheet.tables ?? []
  for (let i = 0; i < tables.length; i++) {
    const tbl = tables[i]!
    if (typeof tableIdOrName === 'number') {
      if (tbl.id === tableIdOrName) return { index: i, table: tbl }
    } else {
      const lower = tableIdOrName.trim().toLowerCase()
      if (tbl.displayName.toLowerCase() === lower || tbl.name.toLowerCase() === lower) {
        return { index: i, table: tbl }
      }
    }
  }
  return null
}

function buildTableSyntheticFilterSheet(
  sheet: SpreadsheetSheetData,
  table: SpreadsheetTable
): SpreadsheetSheetData | null {
  const bounds = getTableDataBounds(table)
  if (!bounds) return null
  const afRange: SpreadsheetMergeRange = {
    startRow: bounds.headerRow ?? bounds.dataStart,
    startCol: table.range.startCol,
    endRow: bounds.dataEnd,
    endCol: table.range.endCol
  }
  return {
    ...sheet,
    autoFilter: {
      range: afRange,
      columns: table.autoFilter?.columns ? { ...table.autoFilter.columns } : {},
      ...(table.autoFilter?.sort ? { sort: { ...table.autoFilter.sort } } : {})
    }
  }
}

export function getTableColumnStats(
  sheet: SpreadsheetSheetData,
  tableIdOrName: number | string,
  col: number
): AutoFilterColumnStats | null {
  const found = findSheetTable(sheet, tableIdOrName)
  if (!found) return null
  const synthetic = buildTableSyntheticFilterSheet(sheet, found.table)
  if (!synthetic) return null
  return getAutoFilterColumnStats(synthetic, col)
}

export function setTableColumnFilter(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  tableIdOrName: number | string,
  col: number,
  filter: SpreadsheetColumnFilter | null
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb
  const found = findSheetTable(sheet, tableIdOrName)
  if (!found) return wb
  const { index, table } = found
  if (col < table.range.startCol || col > table.range.endCol) return wb
  const bounds = getTableDataBounds(table)
  if (!bounds) return wb

  const nextCols: Record<number, SpreadsheetColumnFilter> = {
    ...(table.autoFilter?.columns ?? {})
  }
  if (filter === null) delete nextCols[col]
  else nextCols[col] = filter

  const afRange: SpreadsheetMergeRange = {
    startRow: bounds.headerRow ?? bounds.dataStart,
    startCol: table.range.startCol,
    endRow: bounds.dataEnd,
    endCol: table.range.endCol
  }
  const nextTable: SpreadsheetTable = {
    ...table,
    autoFilter: {
      range: afRange,
      columns: nextCols,
      ...(table.autoFilter?.sort ? { sort: { ...table.autoFilter.sort } } : {})
    }
  }
  const nextTables = (sheet.tables ?? []).slice()
  nextTables[index] = nextTable
  const draftSheet: SpreadsheetSheetData = { ...sheet, tables: nextTables }
  const hiddenRows = reconcileSheetHiddenRows(sheet, draftSheet)
  const updated = replaceSheet(wb, sheetIndex, {
    ...draftSheet,
    hiddenRows: hiddenRows && hiddenRows.length > 0 ? hiddenRows : undefined
  })
  return recalculateWorkbook(updated)
}

export function clearTableAutoFilter(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  tableIdOrName: number | string
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb
  const found = findSheetTable(sheet, tableIdOrName)
  if (!found) return wb
  const { index, table } = found
  if (!table.autoFilter) return wb

  const nextTable: SpreadsheetTable = {
    ...table,
    autoFilter: {
      ...table.autoFilter,
      columns: {}
    }
  }
  const nextTables = (sheet.tables ?? []).slice()
  nextTables[index] = nextTable
  const draftSheet: SpreadsheetSheetData = { ...sheet, tables: nextTables }
  const hiddenRows = reconcileSheetHiddenRows(sheet, draftSheet)
  const updated = replaceSheet(wb, sheetIndex, {
    ...draftSheet,
    hiddenRows: hiddenRows && hiddenRows.length > 0 ? hiddenRows : undefined
  })
  return recalculateWorkbook(updated)
}

function reorderTableDataRows(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  tableIdOrName: number | string,
  comparator: (
    a: { row: number; keyCell: SpreadsheetCellData | undefined },
    b: { row: number; keyCell: SpreadsheetCellData | undefined }
  ) => number,
  col: number,
  nextSort: NonNullable<SpreadsheetAutoFilter['sort']>
): SpreadsheetWorkbookData {
  const sheet = wb.sheets[sheetIndex]
  if (!sheet) return wb
  const found = findSheetTable(sheet, tableIdOrName)
  if (!found) return wb
  const { index, table } = found
  if (col < table.range.startCol || col > table.range.endCol) return wb
  const bounds = getTableDataBounds(table)
  if (!bounds || bounds.dataStart >= bounds.dataEnd) return wb

  const rowItems: Array<{
    row: number
    keyCell: SpreadsheetCellData | undefined
    cellsByCol: Map<number, SpreadsheetCellData>
  }> = []
  for (let r = bounds.dataStart; r <= bounds.dataEnd; r++) {
    const cellsByCol = new Map<number, SpreadsheetCellData>()
    for (let c = table.range.startCol; c <= table.range.endCol; c++) {
      const cell = sheet.cells[formatCellRef(r, c)]
      if (cell) cellsByCol.set(c, cell)
    }
    rowItems.push({ row: r, keyCell: cellsByCol.get(col), cellsByCol })
  }

  rowItems.sort((a, b) => {
    const cmp = comparator(a, b)
    return cmp !== 0 ? cmp : a.row - b.row
  })

  const nextCells: Record<string, SpreadsheetCellData> = { ...sheet.cells }
  for (let r = bounds.dataStart; r <= bounds.dataEnd; r++) {
    for (let c = table.range.startCol; c <= table.range.endCol; c++) {
      delete nextCells[formatCellRef(r, c)]
    }
  }
  for (let i = 0; i < rowItems.length; i++) {
    const item = rowItems[i]!
    const targetRow = bounds.dataStart + i
    const rowDelta = targetRow - item.row
    for (const [c, cell] of item.cellsByCol.entries()) {
      const nextCell: SpreadsheetCellData = { ...cell }
      if (nextCell.formula && nextCell.formula.startsWith('=') && rowDelta !== 0) {
        nextCell.formula = shiftRelativeRowRefs(nextCell.formula, rowDelta)
      }
      nextCells[formatCellRef(targetRow, c)] = nextCell
    }
  }

  const afRange: SpreadsheetMergeRange = {
    startRow: bounds.headerRow ?? bounds.dataStart,
    startCol: table.range.startCol,
    endRow: bounds.dataEnd,
    endCol: table.range.endCol
  }
  const nextTable: SpreadsheetTable = {
    ...table,
    autoFilter: {
      range: afRange,
      columns: table.autoFilter?.columns ? { ...table.autoFilter.columns } : {},
      sort: nextSort
    }
  }
  const nextTables = (sheet.tables ?? []).slice()
  nextTables[index] = nextTable
  const draftSheet: SpreadsheetSheetData = {
    ...sheet,
    cells: nextCells,
    tables: nextTables
  }
  const recalculated = recalculateWorkbook(replaceSheet(wb, sheetIndex, draftSheet))
  const recalcSheet = recalculated.sheets[sheetIndex]!
  const hiddenRows = reconcileSheetHiddenRows(sheet, recalcSheet)
  return replaceSheet(recalculated, sheetIndex, {
    ...recalcSheet,
    hiddenRows: hiddenRows && hiddenRows.length > 0 ? hiddenRows : undefined
  })
}

export function sortTableByColumn(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  tableIdOrName: number | string,
  col: number,
  direction: SortDirection
): SpreadsheetWorkbookData {
  const dirMultiplier = direction === 'asc' ? 1 : -1
  return reorderTableDataRows(
    wb,
    sheetIndex,
    tableIdOrName,
    (a, b) => {
      const aEmpty = isEmptySortValue(a.keyCell?.value)
      const bEmpty = isEmptySortValue(b.keyCell?.value)
      if (aEmpty && bEmpty) return 0
      if (aEmpty) return 1
      if (bEmpty) return -1
      return compareSortValues(a.keyCell!.value!, b.keyCell!.value!) * dirMultiplier
    },
    col,
    { col, kind: 'value', direction }
  )
}

export function sortTableByColor(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  tableIdOrName: number | string,
  col: number,
  target: 'fill' | 'font',
  color: string
): SpreadsheetWorkbookData {
  const normalizedTarget = normalizeFilterColor(color)
  return reorderTableDataRows(
    wb,
    sheetIndex,
    tableIdOrName,
    (a, b) => {
      const aColor = normalizeFilterColor(
        target === 'fill' ? a.keyCell?.style?.fill : a.keyCell?.style?.color
      )
      const bColor = normalizeFilterColor(
        target === 'fill' ? b.keyCell?.style?.fill : b.keyCell?.style?.color
      )
      const aMatches = aColor === normalizedTarget ? 0 : 1
      const bMatches = bColor === normalizedTarget ? 0 : 1
      return aMatches - bMatches
    },
    col,
    { col, kind: target, color: normalizedTarget }
  )
}
