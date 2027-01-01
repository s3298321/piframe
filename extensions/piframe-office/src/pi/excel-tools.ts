/**
 * Specialized Excel Pi tools (`excel_read`, `excel_edit`) powered by piframe-office's
 * native zero-dependency OOXML/BIFF8 engine, formula evaluator, and AutoFilter engine.
 */

import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import {
  CF_ICON_SET_COUNTS,
  MODELED_CF_TYPES,
  addChart,
  addConditionalFormat,
  addSheet,
  applyRangeBorders,
  applyRangeStyle,
  autoFitColumnWidths,
  clearAllAutoFilters,
  clearConditionalFormats,
  clearDataValidation,
  clearRange,
  clearRangeFormatting,
  colIndexToLetters,
  colLettersToIndex,
  convertTableToRange,
  copyRangeWithFormulaShift,
  createTable,
  defineName,
  deleteChart,
  deleteCols,
  deleteConditionalFormat,
  deleteDefinedName,
  deleteRows,
  deleteSheet,
  deleteTable,
  disableAutoFilter,
  duplicateSheet,
  enableAutoFilter,
  encodeLiteralListFormula,
  evaluateWorkbookExpression,
  findDefinedName,
  findInvalidCells,
  findTableByName,
  formatCellDisplay,
  formatCellRef,
  formatRangeRef,
  formatSqref,
  getAutoFilterStatusSummary,
  getCellDataValidation,
  hideCols,
  hideRows,
  insertCols,
  insertRows,
  isLiteralListFormula,
  isVisibleDefinedName,
  parseCellRef,
  parseRangeRef,
  parseSqref,
  reapplyAutoFilter,
  recalculateWorkbook,
  renameSheet,
  reorderSheet,
  resolveChartData,
  resolveValidationListOptions,
  setAutoFilterColumnFilter,
  setCellsBatch,
  setColWidth,
  setDataValidation,
  setFreezePane,
  setRowHeight,
  setTableColumnTotal,
  sortAutoFilterByColor,
  sortAutoFilterByColumn,
  sortSheetByColumn,
  summarizeConditionalFormatRule,
  toggleMergeRange,
  unhideCols,
  unhideRows,
  updateChart,
  updateConditionalFormat,
  updateDefinedName,
  updateTable,
  validateCellValue,
  type CellBatchInput,
  type CellRange
} from '../core/spreadsheet'
import { isArrayValue, isRefValue } from '../core/spreadsheet/formula-types'
import { readOfficeFile, writeOfficeSpreadsheet } from '../main/project/office/index'
import {
  getLiveSpreadsheetView,
  getSpreadsheetDirtyInfo,
  isSpreadsheetDirty,
  requestSpreadsheetSave,
  resolveLiveSheetIndex,
  setLiveSpreadsheetView,
  SPREADSHEET_SELECT_SHEET_EVENT,
  waitForInFlightSpreadsheetWrite
} from '../shared/spreadsheet-view-state'
import type {
  SpreadsheetBorderPreset,
  SpreadsheetBorderSide,
  SpreadsheetBorderStyle,
  SpreadsheetCellBorders,
  SpreadsheetCellData,
  SpreadsheetCellStyle,
  SpreadsheetCfColorScaleStop,
  SpreadsheetCfIconSetName,
  SpreadsheetCfOperator,
  SpreadsheetCfValueObject,
  SpreadsheetCfValueObjectType,
  SpreadsheetChart,
  SpreadsheetChartAnchor,
  SpreadsheetChartGrouping,
  SpreadsheetChartLegendPosition,
  SpreadsheetChartSeries,
  SpreadsheetChartType,
  SpreadsheetColumnFilter,
  SpreadsheetConditionalFormatRule,
  SpreadsheetConditionalFormatRuleType,
  SpreadsheetDataValidationErrorStyle,
  SpreadsheetDataValidationOperator,
  SpreadsheetDataValidationRule,
  SpreadsheetDataValidationType,
  SpreadsheetDefinedName,
  SpreadsheetDifferentialStyle,
  SpreadsheetSheetData,
  SpreadsheetTable,
  SpreadsheetTableStyleInfo,
  SpreadsheetTableTotalsFunction,
  SpreadsheetWorkbookData
} from '../shared/types'
import {
  errorResult,
  formatErrorMessage,
  okResult,
  resolveToolFilePath,
  truncateToolText,
  withFileLock,
  type PiToolDefinition
} from './tool-utils'

const EXCEL_EXTENSIONS = ['xlsx', 'xls'] as const
const EXCEL_ERROR_RE = /^#[A-Z0-9/!]+[?!]?$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function escapeMdCell(text: string): string {
  return text.replaceAll('|', '\\|').replace(/\r?\n/g, ' ').trim()
}

function getDisplayText(cell: SpreadsheetCellData | undefined): string {
  if (!cell) return ''
  if (cell.display !== undefined) return cell.display
  if (cell.value !== undefined && cell.value !== null) {
    return formatCellDisplay(cell.value, cell.style?.numFmt)
  }
  return ''
}

function computePopulatedBounds(sheet: SpreadsheetSheetData): {
  bounds: CellRange | null
  cellCount: number
  formulaCount: number
} {
  let minRow = Infinity
  let maxRow = -1
  let minCol = Infinity
  let maxCol = -1
  let cellCount = 0
  let formulaCount = 0

  for (const [addr, cell] of Object.entries(sheet.cells)) {
    const hasFormula = typeof cell.formula === 'string' && cell.formula.length > 0
    const hasValue = cell.value !== undefined && cell.value !== null && cell.value !== ''
    const hasDisplay = cell.display !== undefined && cell.display !== ''
    if (!hasFormula && !hasValue && !hasDisplay) continue
    const coord = parseCellRef(addr)
    if (!coord) continue
    cellCount++
    if (hasFormula) formulaCount++
    if (coord.row < minRow) minRow = coord.row
    if (coord.row > maxRow) maxRow = coord.row
    if (coord.col < minCol) minCol = coord.col
    if (coord.col > maxCol) maxCol = coord.col
  }

  return {
    bounds: maxRow >= 0 ? { startRow: minRow, startCol: minCol, endRow: maxRow, endCol: maxCol } : null,
    cellCount,
    formulaCount
  }
}

function resolveSheetIndex(
  wb: SpreadsheetWorkbookData,
  selector: string | number | undefined,
  fallbackIndex?: number
): number {
  if (selector === undefined) {
    const idx = fallbackIndex ?? wb.activeSheetIndex ?? 0
    return Math.min(Math.max(0, idx), Math.max(0, wb.sheets.length - 1))
  }
  if (typeof selector === 'number') {
    if (!Number.isInteger(selector) || selector < 0 || selector >= wb.sheets.length) {
      throw new Error(
        `Sheet index ${selector} out of range (0..${Math.max(0, wb.sheets.length - 1)}). Available sheets: ${wb.sheets.map((s, i) => `[${i}] ${s.name}`).join(', ')}`
      )
    }
    return selector
  }
  const exact = wb.sheets.findIndex((s) => s.name === selector)
  if (exact >= 0) return exact
  const lower = selector.trim().toLowerCase()
  const ci = wb.sheets.findIndex((s) => s.name.trim().toLowerCase() === lower)
  if (ci >= 0) return ci
  throw new Error(
    `Sheet "${selector}" not found. Available sheets: ${wb.sheets.map((s, i) => `[${i}] "${s.name}"`).join(', ')}`
  )
}

function parseColumnSelector(raw: unknown, label: string): number {
  if (typeof raw === 'string') {
    const idx = colLettersToIndex(raw)
    if (idx >= 0) return idx
    const asNum = Number.parseInt(raw.trim(), 10)
    if (Number.isInteger(asNum) && asNum >= 1 && /^\d+$/.test(raw.trim())) {
      return asNum - 1
    }
    throw new Error(`Invalid column "${raw}" for ${label}. Use column letters like "A", "B", "AA".`)
  }
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) {
    return raw - 1
  }
  throw new Error(`Invalid column for ${label}. Use column letters like "A", "B", "AA".`)
}

function parseOneBasedRow(raw: unknown, label: string): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) {
    return raw - 1
  }
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const n = Number.parseInt(raw.trim(), 10)
    if (n >= 1) return n - 1
  }
  throw new Error(`Invalid row for ${label}. Expected a 1-based positive integer (e.g. 1 for row 1).`)
}

function parseRequiredRange(raw: unknown, label: string): CellRange {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error(`${label} must be an A1 cell or range string (e.g. "A1:D10").`)
  }
  const parsed = parseRangeRef(raw.trim())
  if (!parsed) {
    throw new Error(`Invalid A1 range "${raw}" for ${label}.`)
  }
  return parsed
}

interface PiframeHostBridge {
  getProjectPath?: () => string | null
  emit?: (extensionId: string, event: string, payload?: unknown) => void
  navigation?: {
    openFile?: (
      relPath: string,
      options?: { sessionId?: string }
    ) => Promise<{ ok: boolean; error?: string; state?: { path: string; kind: 'file' | 'folder' } }>
  }
}

function safeRealpath(target: string): string {
  const resolved = path.resolve(target)
  try {
    return existsSync(resolved) ? realpathSync(resolved) : resolved
  } catch {
    return resolved
  }
}

function getMatchingHostBridge(projectPath: string): PiframeHostBridge | null {
  const bridge = (globalThis as { __PIFRAME__?: PiframeHostBridge }).__PIFRAME__
  if (!bridge || typeof bridge.getProjectPath !== 'function') return null
  const hostProject = bridge.getProjectPath()
  if (typeof hostProject !== 'string' || !hostProject.trim()) return null
  if (safeRealpath(hostProject) !== safeRealpath(projectPath)) return null
  return bridge
}

async function ensureSpreadsheetSaved(
  projectPath: string,
  relPath: string,
  options?: { allowAutoSave?: boolean }
): Promise<void> {
  await waitForInFlightSpreadsheetWrite(projectPath, relPath)
  const dirtyInfo = getSpreadsheetDirtyInfo(projectPath, relPath)
  if (!dirtyInfo.dirty) return

  if (options?.allowAutoSave === false) {
    throw new Error(
      `Cannot dry-run "${relPath}" while it has unsaved changes in the editor. Please save the file first.`
    )
  }

  if (!dirtyInfo.hasActiveEditor) {
    throw new Error(
      `Cannot access "${relPath}" while it has unsaved changes: ${
        dirtyInfo.unmountedError ??
        'the editor closed before changes were saved. Please reopen and save or resolve conflicts first.'
      }`
    )
  }

  const bridge = getMatchingHostBridge(projectPath)
  if (!bridge || typeof bridge.emit !== 'function') {
    throw new Error(
      `Cannot access "${relPath}": it has unsaved changes in the editor and cannot be saved automatically. Please save the file first.`
    )
  }

  const res = await requestSpreadsheetSave(
    projectPath,
    relPath,
    (event, payload) => {
      bridge.emit!('piframe-office', event, payload)
    },
    5000
  )
  await waitForInFlightSpreadsheetWrite(projectPath, relPath)
  if (!res.ok || isSpreadsheetDirty(projectPath, relPath)) {
    throw new Error(
      `Cannot access "${relPath}" while it has unsaved changes: ${
        res.error ?? 'save did not complete'
      }. Please save or resolve conflicts in the editor first.`
    )
  }
}

function formatSheetOverviewLine(
  sheet: SpreadsheetSheetData,
  index: number,
  activeIndex: number,
  uiActiveIndex: number | null = null
): string {
  const { bounds, cellCount, formulaCount } = computePopulatedBounds(sheet)
  const activeTag =
    uiActiveIndex !== null
      ? index === uiActiveIndex
        ? ' (currently open in UI)'
        : index === activeIndex
          ? ' (saved default)'
          : ''
      : index === activeIndex
        ? ' (active)'
        : ''
  const boundsStr = bounds ? formatRangeRef(bounds) : 'empty'
  const parts = [
    `${boundsStr}`,
    `${cellCount} cell${cellCount === 1 ? '' : 's'}`
  ]
  if (formulaCount > 0) parts.push(`${formulaCount} formula${formulaCount === 1 ? '' : 's'}`)
  if (sheet.merges.length > 0) parts.push(`${sheet.merges.length} merge${sheet.merges.length === 1 ? '' : 's'}`)
  if (sheet.autoFilter) {
    const summary = getAutoFilterStatusSummary(sheet)
    const afRange = formatRangeRef(sheet.autoFilter.range)
    const afExtra = summary?.hasActiveFilters
      ? ` [${summary.visibleCount}/${summary.totalCount} rows visible]`
      : ''
    const sortExtra = sheet.autoFilter.sort
      ? `, sorted ${colIndexToLetters(sheet.autoFilter.sort.col)} ${sheet.autoFilter.sort.direction ?? sheet.autoFilter.sort.kind}`
      : ''
    parts.push(`AutoFilter ${afRange}${afExtra}${sortExtra}`)
  } else if (sheet.hiddenRows && sheet.hiddenRows.length > 0) {
    parts.push(`${sheet.hiddenRows.length} hidden row${sheet.hiddenRows.length === 1 ? '' : 's'}`)
  }
  if (sheet.hiddenCols && sheet.hiddenCols.length > 0) {
    parts.push(`${sheet.hiddenCols.length} hidden col${sheet.hiddenCols.length === 1 ? '' : 's'}`)
  }
  if (sheet.freezePane && (sheet.freezePane.rows > 0 || sheet.freezePane.cols > 0)) {
    const r = sheet.freezePane.rows
    const c = sheet.freezePane.cols
    const rLabel = r > 0 ? `${r} row${r === 1 ? '' : 's'}` : ''
    const cLabel = c > 0 ? `${c} col${c === 1 ? '' : 's'}` : ''
    parts.push(`frozen ${[rLabel, cLabel].filter(Boolean).join(' × ')}`)
  }
  const dvCount = sheet.dataValidations?.length ?? 0
  if (dvCount > 0) {
    parts.push(`${dvCount} validation${dvCount === 1 ? '' : 's'}`)
  }
  const cfCount = sheet.conditionalFormats?.length ?? 0
  if (cfCount > 0) {
    parts.push(`${cfCount} conditional format${cfCount === 1 ? '' : 's'}`)
  }
  return `- [${index}] **${sheet.name}**${activeTag}: ${parts.join(', ')}`
}

function ruleIntersectsRange(rule: SpreadsheetDataValidationRule, windowRange: CellRange): boolean {
  return rule.ranges.some(
    (r) =>
      r.startRow <= windowRange.endRow &&
      r.endRow >= windowRange.startRow &&
      r.startCol <= windowRange.endCol &&
      r.endCol >= windowRange.startCol
  )
}

function formatValidationRuleSummaryLine(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  rule: SpreadsheetDataValidationRule,
  optionCap: number
): string {
  const sqref = formatSqref(rule.ranges)
  const parts: string[] = [`type=${rule.type}`]
  if (rule.operator) parts.push(`op=${rule.operator}`)
  if (rule.formula1) parts.push(`formula1=${rule.formula1}`)
  if (rule.formula2) parts.push(`formula2=${rule.formula2}`)
  parts.push(rule.allowBlank ? 'allowBlank' : 'required')
  if (rule.type === 'list') {
    const anchor = rule.ranges[0] ?? { startRow: 0, startCol: 0 }
    const resolved = resolveValidationListOptions(wb, sheetIndex, anchor.startRow, anchor.startCol, rule)
    if (resolved.options.length > 0) {
      const shown = resolved.options.slice(0, optionCap).map((o) => o.value)
      const suffix =
        resolved.options.length > optionCap
          ? `, ... (+${resolved.options.length - optionCap} more)`
          : ''
      parts.push(`options=[${shown.join(', ')}${suffix}]`)
    } else if (resolved.unresolvedName) {
      parts.push('options=(unresolved name)')
    } else if (resolved.error) {
      parts.push(`options=(error: ${resolved.error})`)
    }
  }
  if (rule.showInputMessage && (rule.promptTitle || rule.prompt)) {
    parts.push(`prompt="${[rule.promptTitle, rule.prompt].filter(Boolean).join(': ')}"`)
  }
  if (rule.showErrorMessage !== false) {
    parts.push(`errorStyle=${rule.errorStyle ?? 'stop'}`)
  }
  return `- \`${sqref}\`: ${parts.join(', ')}`
}

function buildValidationRuleJsonEntry(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  rule: SpreadsheetDataValidationRule,
  optionCap: number
): Record<string, unknown> {
  const entry: Record<string, unknown> = {
    sqref: formatSqref(rule.ranges),
    type: rule.type,
    allowBlank: rule.allowBlank
  }
  if (rule.operator) entry.operator = rule.operator
  if (rule.formula1 !== undefined) entry.formula1 = rule.formula1
  if (rule.formula2 !== undefined) entry.formula2 = rule.formula2
  if (rule.type === 'list') {
    entry.showDropDown = rule.showDropDown !== false
    const anchor = rule.ranges[0] ?? { startRow: 0, startCol: 0 }
    const resolved = resolveValidationListOptions(wb, sheetIndex, anchor.startRow, anchor.startCol, rule)
    entry.options = resolved.options.slice(0, optionCap).map((o) => o.value)
    if (resolved.options.length > optionCap) entry.totalOptions = resolved.options.length
    if (resolved.error) entry.optionsError = resolved.error
  }
  if (rule.showInputMessage) {
    entry.showInputMessage = true
    if (rule.promptTitle) entry.promptTitle = rule.promptTitle
    if (rule.prompt) entry.prompt = rule.prompt
  }
  if (rule.showErrorMessage !== undefined) entry.showErrorMessage = rule.showErrorMessage
  if (rule.errorStyle) entry.errorStyle = rule.errorStyle
  if (rule.errorTitle) entry.errorTitle = rule.errorTitle
  if (rule.error) entry.error = rule.error
  return entry
}

function buildSheetTableView(
  sheet: SpreadsheetSheetData,
  windowRange: CellRange,
  options: {
    includeFormulas: boolean
    includeHiddenRows: boolean
    includeHiddenCols: boolean
    maxRows: number
    maxCols: number
    rowOffset: number
    colOffset: number
  }
): {
  markdown: string
  rowsReturned: number
  hiddenSkipped: number
  hiddenColsSkipped: number
  hasMoreRows: boolean
  hasMoreCols: boolean
} {
  const hiddenRowSet = new Set(sheet.hiddenRows ?? [])
  const hiddenColSet = new Set(sheet.hiddenCols ?? [])

  const visibleColIndices: number[] = []
  let hiddenColsSkipped = 0
  let skippedColOffset = 0
  let hasMoreCols = false
  for (let c = windowRange.startCol; c <= windowRange.endCol; c++) {
    const isHiddenCol = hiddenColSet.has(c)
    if (isHiddenCol && !options.includeHiddenCols) {
      hiddenColsSkipped++
      continue
    }
    if (skippedColOffset < options.colOffset) {
      skippedColOffset++
      continue
    }
    if (visibleColIndices.length >= options.maxCols) {
      hasMoreCols = true
      break
    }
    visibleColIndices.push(c)
  }

  const colHeaders = visibleColIndices.map((c) => {
    const letter = colIndexToLetters(c)
    return hiddenColSet.has(c) ? `${letter} [hidden]` : letter
  })

  const lines: string[] = []
  lines.push(`| Row | ${colHeaders.join(' | ')} |`)
  lines.push(`| --- | ${colHeaders.map(() => '---').join(' | ')} |`)

  const formulasInWindow: string[] = []
  let skippedByOffset = 0
  let rowsReturned = 0
  let hiddenSkipped = 0
  let hasMoreRows = false

  for (let r = windowRange.startRow; r <= windowRange.endRow; r++) {
    const isHidden = hiddenRowSet.has(r)
    if (isHidden && !options.includeHiddenRows) {
      hiddenSkipped++
      continue
    }
    if (skippedByOffset < options.rowOffset) {
      skippedByOffset++
      continue
    }
    if (rowsReturned >= options.maxRows) {
      hasMoreRows = true
      break
    }

    const rowCells: string[] = []
    for (const c of visibleColIndices) {
      const addr = formatCellRef(r, c)
      const cell = sheet.cells[addr]
      const text = getDisplayText(cell)
      rowCells.push(escapeMdCell(text))
      if (options.includeFormulas && cell?.formula) {
        formulasInWindow.push(`- ${addr}: \`${cell.formula}\` => ${text || '(empty)'}`)
      }
    }
    const rowLabel = isHidden ? `${r + 1} [hidden]` : `${r + 1}`
    lines.push(`| ${rowLabel} | ${rowCells.join(' | ')} |`)
    rowsReturned++
  }

  const sections: string[] = [lines.join('\n')]

  if (hiddenSkipped > 0) {
    sections.push(
      `_(${hiddenSkipped} hidden/filtered row${hiddenSkipped === 1 ? '' : 's'} omitted; pass includeHiddenRows: true to view them)_`
    )
  }
  if (hiddenColsSkipped > 0) {
    sections.push(
      `_(${hiddenColsSkipped} hidden column${hiddenColsSkipped === 1 ? '' : 's'} omitted; pass includeHiddenCols: true to view them)_`
    )
  }
  if (hasMoreRows || hasMoreCols) {
    const hints: string[] = []
    if (hasMoreRows) hints.push(`rowOffset: ${options.rowOffset + rowsReturned}`)
    if (hasMoreCols) hints.push(`colOffset: ${options.colOffset + visibleColIndices.length}`)
    sections.push(`_(More cells available in range — continue with ${hints.join(', ')})_`)
  }
  if (options.includeFormulas && formulasInWindow.length > 0) {
    const cap = 60
    const shown = formulasInWindow.slice(0, cap)
    if (formulasInWindow.length > cap) {
      shown.push(`- ... (${formulasInWindow.length - cap} more formulas in this window)`)
    }
    sections.push(`### Formulas\n${shown.join('\n')}`)
  }

  return {
    markdown: sections.join('\n\n'),
    rowsReturned,
    hiddenSkipped,
    hiddenColsSkipped,
    hasMoreRows,
    hasMoreCols
  }
}

function formatDefinedNamePreview(
  wb: SpreadsheetWorkbookData,
  dn: SpreadsheetDefinedName,
  defaultSheetIdx: number
): string {
  const evalSheetIdx =
    dn.localSheetId !== undefined && dn.localSheetId >= 0 && dn.localSheetId < wb.sheets.length
      ? dn.localSheetId
      : Math.max(0, Math.min(defaultSheetIdx, Math.max(0, wb.sheets.length - 1)))
  const expr = dn.formula.trim().replace(/^=/, '').trim()
  if (!expr) return '(empty)'
  const res = evaluateWorkbookExpression(wb, evalSheetIdx, 0, 0, expr)
  if (res.errorCode) return res.errorCode
  const ev = res.evalValue
  if (ev && isRefValue(ev)) {
    const area = ev.areas[0]
    if (!area) return '(empty)'
    const targetSheet = wb.sheets[area.sheetIdx]
    if (!targetSheet) return '#REF!'
    const bounds = res.sheetBounds[area.sheetIdx] ?? { maxRow: 0, maxCol: 0 }
    const fromRow = area.fromRow ?? 0
    const toRow = Math.min(area.toRow ?? bounds.maxRow, bounds.maxRow)
    const fromCol = area.fromCol ?? 0
    const toCol = Math.min(area.toCol ?? bounds.maxCol, bounds.maxCol)
    if (
      ev.areas.length === 1 &&
      area.fromRow !== null &&
      area.toRow !== null &&
      area.fromCol !== null &&
      area.toCol !== null &&
      area.fromRow === area.toRow &&
      area.fromCol === area.toCol
    ) {
      const cell = targetSheet.cells[formatCellRef(area.fromRow, area.fromCol)]
      const disp = cell ? getDisplayText(cell) : ''
      return disp === '' ? '(blank)' : disp
    }
    const items: string[] = []
    let more = false
    for (let r = fromRow; r <= toRow; r++) {
      for (let c = fromCol; c <= toCol; c++) {
        if (items.length >= 5) {
          more = true
          break
        }
        const cell = targetSheet.cells[formatCellRef(r, c)]
        const disp = cell ? getDisplayText(cell) : ''
        items.push(disp === '' ? '""' : disp)
      }
      if (more) break
    }
    return `{${items.join(', ')}${more ? ', …' : ''}}`
  }
  if (ev && isArrayValue(ev)) {
    const items: string[] = []
    let more = false
    for (const row of ev.rows) {
      for (const cell of row) {
        if (items.length >= 5) {
          more = true
          break
        }
        items.push(cell === null ? '""' : typeof cell === 'object' ? cell.code : String(cell))
      }
      if (more) break
    }
    return `{${items.join(', ')}${more ? ', …' : ''}}`
  }
  const disp = formatCellDisplay(res.scalar)
  return disp === '' ? '(blank)' : disp
}

function formatDefinedNameSummaryLine(
  wb: SpreadsheetWorkbookData,
  dn: SpreadsheetDefinedName,
  defaultSheetIdx: number
): string {
  const scopeLabel =
    dn.localSheetId !== undefined
      ? `Sheet "${wb.sheets[dn.localSheetId]?.name ?? `#${dn.localSheetId}`}"`
      : 'Workbook'
  const preview = formatDefinedNamePreview(wb, dn, defaultSheetIdx)
  const flags: string[] = []
  if (dn.comment) flags.push(`comment: ${dn.comment}`)
  if (dn.hidden) flags.push('hidden')
  const suffix = flags.length > 0 ? ` [${flags.join('; ')}]` : ''
  return `- **${dn.name}** (${scopeLabel}): \`=${dn.formula}\` → ${preview}${suffix}`
}

const VALID_TABLE_TOTALS_FUNCTIONS: ReadonlySet<SpreadsheetTableTotalsFunction> = new Set([
  'none',
  'average',
  'count',
  'countNums',
  'max',
  'min',
  'stdDev',
  'sum',
  'var',
  'custom'
])

function parseTableStylePatch(rawOp: Record<string, unknown>): Partial<SpreadsheetTableStyleInfo> {
  const stylePatch: Partial<SpreadsheetTableStyleInfo> = {}
  if (typeof rawOp.style === 'string' && rawOp.style.trim()) {
    stylePatch.name = rawOp.style.trim()
  } else if (isRecord(rawOp.style)) {
    if (typeof rawOp.style.name === 'string' && rawOp.style.name.trim()) {
      stylePatch.name = rawOp.style.name.trim()
    }
    if (typeof rawOp.style.showRowStripes === 'boolean') {
      stylePatch.showRowStripes = rawOp.style.showRowStripes
    }
    if (typeof rawOp.style.showColumnStripes === 'boolean') {
      stylePatch.showColumnStripes = rawOp.style.showColumnStripes
    }
    if (typeof rawOp.style.showFirstColumn === 'boolean') {
      stylePatch.showFirstColumn = rawOp.style.showFirstColumn
    }
    if (typeof rawOp.style.showLastColumn === 'boolean') {
      stylePatch.showLastColumn = rawOp.style.showLastColumn
    }
  }
  if (typeof rawOp.showRowStripes === 'boolean') {
    stylePatch.showRowStripes = rawOp.showRowStripes
  }
  if (typeof rawOp.showColumnStripes === 'boolean') {
    stylePatch.showColumnStripes = rawOp.showColumnStripes
  }
  if (typeof rawOp.showFirstColumn === 'boolean') {
    stylePatch.showFirstColumn = rawOp.showFirstColumn
  }
  if (typeof rawOp.showLastColumn === 'boolean') {
    stylePatch.showLastColumn = rawOp.showLastColumn
  }
  return stylePatch
}

function applyTableColumnTotalsPatch(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  tableId: number,
  columnTotals: Record<string, unknown>,
  label: string
): SpreadsheetWorkbookData {
  let curWb = wb
  for (const [colKey, spec] of Object.entries(columnTotals)) {
    const liveTbl = curWb.sheets[sheetIndex]?.tables?.find((t) => t.id === tableId)
    if (!liveTbl) break
    let colIdx = liveTbl.columns.findIndex(
      (c) => c.name.toLowerCase() === colKey.toLowerCase()
    )
    if (colIdx < 0 && /^\d+$/.test(colKey)) {
      const parsedIdx = Number.parseInt(colKey, 10)
      if (parsedIdx >= 0 && parsedIdx < liveTbl.columns.length) colIdx = parsedIdx
    }
    if (colIdx < 0) {
      throw new Error(`${label}: unknown column "${colKey}" in columnTotals.`)
    }
    if (typeof spec === 'string') {
      const fn = spec as SpreadsheetTableTotalsFunction
      if (!VALID_TABLE_TOTALS_FUNCTIONS.has(fn)) {
        throw new Error(`${label}: invalid totals function "${spec}".`)
      }
      curWb = setTableColumnTotal(curWb, sheetIndex, tableId, colIdx, fn, undefined, {
        recalculate: false
      })
    } else if (isRecord(spec)) {
      if (typeof spec.formula === 'string') {
        curWb = setTableColumnTotal(curWb, sheetIndex, tableId, colIdx, 'custom', spec.formula, {
          recalculate: false
        })
      } else if (typeof spec.function === 'string') {
        const fn = spec.function as SpreadsheetTableTotalsFunction
        if (!VALID_TABLE_TOTALS_FUNCTIONS.has(fn)) {
          throw new Error(`${label}: invalid totals function "${spec.function}".`)
        }
        curWb = setTableColumnTotal(
          curWb,
          sheetIndex,
          tableId,
          colIdx,
          fn,
          typeof spec.label === 'string' ? spec.label : undefined,
          { recalculate: false }
        )
      } else if (typeof spec.label === 'string') {
        curWb = setTableColumnTotal(curWb, sheetIndex, tableId, colIdx, 'none', spec.label, {
          recalculate: false
        })
      }
    }
  }
  return curWb
}

function formatTableSummaryLine(
  sheetName: string,
  table: SpreadsheetTable,
  detailed: boolean
): string {
  const rangeStr = formatRangeRef(table.range)
  const flags: string[] = []
  if (table.headerRowCount === 0) flags.push('no header')
  if (table.totalsRowCount > 0) flags.push('totals row')
  if (table.showFilterButton === false) flags.push('filter hidden')
  if (table.style?.name) flags.push(`style: ${table.style.name}`)
  const activeFilterCols = table.autoFilter ? Object.keys(table.autoFilter.columns).length : 0
  if (activeFilterCols > 0) {
    flags.push(`${activeFilterCols} active filter${activeFilterCols === 1 ? '' : 's'}`)
  }
  const flagStr = flags.length > 0 ? ` [${flags.join('; ')}]` : ''
  if (!detailed) {
    return `- **${table.displayName}** (${sheetName} \`${rangeStr}\`, ${table.columns.length} cols)${flagStr}`
  }
  const colDescriptions = table.columns.map((col) => {
    const parts: string[] = []
    if (col.totalsRowFunction && col.totalsRowFunction !== 'none') {
      if (col.totalsRowFunction === 'custom' && col.totalsRowFormula) {
        parts.push(`custom: \`=${col.totalsRowFormula}\``)
      } else {
        parts.push(col.totalsRowFunction)
      }
    } else if (col.totalsRowLabel) {
      parts.push(`label: "${col.totalsRowLabel}"`)
    }
    if (col.calculatedColumnFormula) {
      parts.push(`calc: \`=${col.calculatedColumnFormula}\``)
    }
    return parts.length > 0 ? `${col.name} (${parts.join('; ')})` : col.name
  })
  const styleFlags: string[] = []
  if (table.style?.showRowStripes) styleFlags.push('rowStripes')
  if (table.style?.showColumnStripes) styleFlags.push('colStripes')
  if (table.style?.showFirstColumn) styleFlags.push('firstCol')
  if (table.style?.showLastColumn) styleFlags.push('lastCol')
  const styleDetail = styleFlags.length > 0 ? ` (${styleFlags.join(', ')})` : ''
  return [
    `- **${table.displayName}** (id: ${table.id}, Sheet "${sheetName}", range \`${rangeStr}\`)${flagStr}${styleDetail}`,
    `  - Columns (${table.columns.length}): ${colDescriptions.join(', ')}`
  ].join('\n')
}

const VALID_CHART_TYPES: ReadonlySet<SpreadsheetChartType> = new Set([
  'column',
  'bar',
  'line',
  'area',
  'pie',
  'doughnut',
  'scatter',
  'combo'
])

const VALID_CHART_GROUPINGS: ReadonlySet<SpreadsheetChartGrouping> = new Set([
  'clustered',
  'stacked',
  'percentStacked',
  'standard'
])

const VALID_LEGEND_POSITIONS: ReadonlySet<SpreadsheetChartLegendPosition> = new Set([
  'top',
  'bottom',
  'left',
  'right',
  'none'
])

function formatChartAnchorRange(anchor: SpreadsheetChartAnchor): string {
  return formatRangeRef({
    startRow: anchor.fromRow,
    startCol: anchor.fromCol,
    endRow: anchor.toRow,
    endCol: anchor.toCol
  })
}

function parseChartAnchorRange(raw: string): SpreadsheetChartAnchor | null {
  const parsed = parseRangeRef(raw.trim())
  if (!parsed) return null
  return {
    fromCol: parsed.startCol,
    fromRow: parsed.startRow,
    fromColOffPx: 0,
    fromRowOffPx: 0,
    toCol: parsed.endCol,
    toRow: parsed.endRow,
    toColOffPx: 0,
    toRowOffPx: 0
  }
}

function formatChartSummaryLine(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  chart: SpreadsheetChart,
  detailed: boolean
): string {
  const sheetName = wb.sheets[sheetIndex]?.name ?? `Sheet${sheetIndex + 1}`
  const anchorStr = formatChartAnchorRange(chart.anchor)
  const label = chart.title || chart.id
  const typeDesc = chart.unsupportedType
    ? `unsupported: ${chart.unsupportedType}`
    : chart.grouping
      ? `${chart.type} (${chart.grouping})`
      : chart.type

  if (!detailed) {
    return `- **${label}** (${sheetName} \`${anchorStr}\`, ${typeDesc}, ${chart.series.length} series)`
  }

  const resolved = resolveChartData(wb, sheetIndex, chart, 'light')
  const metaFlags: string[] = [typeDesc]
  if (chart.legendPosition && chart.legendPosition !== 'none') {
    metaFlags.push(`legend: ${chart.legendPosition}`)
  }
  if (chart.xAxisTitle) metaFlags.push(`xAxis: "${chart.xAxisTitle}"`)
  if (chart.yAxisTitle) metaFlags.push(`yAxis: "${chart.yAxisTitle}"`)
  if (chart.showDataLabels) metaFlags.push('dataLabels')
  if (chart.plotVisibleOnly === false) metaFlags.push('includesHidden')

  const lines: string[] = [
    `- **${label}** (id: ${chart.id}, Sheet "${sheetName}", anchor \`${anchorStr}\`) [${metaFlags.join('; ')}]`
  ]
  if (chart.unsupportedType) {
    lines.push(`  - _(Unsupported chart type \`${chart.unsupportedType}\` — preserved verbatim on save)_`)
  } else {
    for (let i = 0; i < chart.series.length; i++) {
      const s = chart.series[i]!
      const rs = resolved.series[i]
      const refs: string[] = []
      if (s.xValuesFormula) refs.push(`x: \`${s.xValuesFormula}\``)
      if (s.categoriesFormula) refs.push(`cat: \`${s.categoriesFormula}\``)
      if (s.valuesFormula) refs.push(`val: \`${s.valuesFormula}\``)
      if (s.chartType) refs.push(`as ${s.chartType}`)
      const sampleVals = (rs?.values ?? [])
        .slice(0, 5)
        .map((v) => (v === null ? 'null' : String(v)))
      const preview =
        sampleVals.length > 0
          ? ` → [${sampleVals.join(', ')}${(rs?.values.length ?? 0) > 5 ? ', …' : ''}]`
          : ''
      lines.push(
        `  - Series ${i + 1}: **${rs?.name ?? s.name ?? `Series ${i + 1}`}** (${refs.join(', ') || 'cached'})${preview}`
      )
    }
  }
  return lines.join('\n')
}

function parseChartSeriesInput(
  rawSeries: unknown,
  label: string
): Array<Omit<SpreadsheetChartSeries, 'id'> & { id?: string }> {
  if (!Array.isArray(rawSeries)) {
    throw new Error(`${label}: "series" must be an array of series objects.`)
  }
  return rawSeries.map((entry, idx) => {
    if (!isRecord(entry)) {
      throw new Error(`${label}: series[${idx}] must be an object.`)
    }
    const comboType = entry.chartType
    if (
      comboType !== undefined &&
      comboType !== 'column' &&
      comboType !== 'line' &&
      comboType !== 'area'
    ) {
      throw new Error(`${label}: series[${idx}].chartType must be "column", "line", or "area".`)
    }
    return {
      ...(typeof entry.id === 'string' && entry.id.trim() ? { id: entry.id.trim() } : {}),
      ...(typeof entry.name === 'string' && entry.name.trim() ? { name: entry.name.trim() } : {}),
      ...(typeof entry.nameFormula === 'string' && entry.nameFormula.trim()
        ? { nameFormula: entry.nameFormula.trim().replace(/^=/, '') }
        : {}),
      ...(typeof entry.categoriesFormula === 'string' && entry.categoriesFormula.trim()
        ? { categoriesFormula: entry.categoriesFormula.trim().replace(/^=/, '') }
        : {}),
      ...(typeof entry.valuesFormula === 'string' && entry.valuesFormula.trim()
        ? { valuesFormula: entry.valuesFormula.trim().replace(/^=/, '') }
        : {}),
      ...(typeof entry.xValuesFormula === 'string' && entry.xValuesFormula.trim()
        ? { xValuesFormula: entry.xValuesFormula.trim().replace(/^=/, '') }
        : {}),
      ...(comboType !== undefined ? { chartType: comboType } : {}),
      ...(typeof entry.color === 'string' && entry.color.trim() ? { color: entry.color.trim() } : {}),
      ...(typeof entry.smooth === 'boolean' ? { smooth: entry.smooth } : {}),
      ...(typeof entry.showMarkers === 'boolean' ? { showMarkers: entry.showMarkers } : {})
    }
  })
}

function findChartTarget(
  wb: SpreadsheetWorkbookData,
  sheetIdx: number,
  rawOp: Record<string, unknown>,
  label: string
): { sheetIndex: number; chart: SpreadsheetChart } {
  const chartId = typeof rawOp.chartId === 'string' ? rawOp.chartId.trim() : ''
  const titleNeedle = typeof rawOp.title === 'string' ? rawOp.title.trim().toLowerCase() : ''

  if (chartId) {
    // Search target sheet first, then all sheets
    const onSheet = (wb.sheets[sheetIdx]?.charts ?? []).find((c) => c.id === chartId)
    if (onSheet) return { sheetIndex: sheetIdx, chart: onSheet }
    for (let i = 0; i < wb.sheets.length; i++) {
      const found = (wb.sheets[i]?.charts ?? []).find((c) => c.id === chartId)
      if (found) return { sheetIndex: i, chart: found }
    }
    throw new Error(`${label}: chart "${chartId}" was not found.`)
  }

  if (titleNeedle) {
    const onSheet = (wb.sheets[sheetIdx]?.charts ?? []).find(
      (c) => (c.title ?? '').trim().toLowerCase() === titleNeedle
    )
    if (onSheet) return { sheetIndex: sheetIdx, chart: onSheet }
    for (let i = 0; i < wb.sheets.length; i++) {
      const found = (wb.sheets[i]?.charts ?? []).find(
        (c) => (c.title ?? '').trim().toLowerCase() === titleNeedle
      )
      if (found) return { sheetIndex: i, chart: found }
    }
    throw new Error(`${label}: chart titled "${rawOp.title}" was not found.`)
  }

  throw new Error(`${label}: requires "chartId" (or matching "title").`)
}

export interface ExcelReadParams {
  path: string
  mode?:
    | 'table'
    | 'overview'
    | 'cells'
    | 'validations'
    | 'conditionalFormats'
    | 'definedNames'
    | 'tables'
    | 'charts'
  sheet?: string | number
  range?: string
  rowOffset?: number
  maxRows?: number
  colOffset?: number
  maxCols?: number
  includeFormulas?: boolean
  includeStyles?: boolean
  includeHiddenRows?: boolean
  includeHiddenCols?: boolean
  includeValidations?: boolean
  includeDefinedNames?: boolean
  includeHiddenNames?: boolean
  search?: string
  matchCase?: boolean
  searchFormulas?: boolean
}

export const EXCEL_READ_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  required: ['path'],
  properties: {
    path: {
      type: 'string',
      description: 'Path to the .xlsx or .xls workbook relative to the workspace root.'
    },
    mode: {
      type: 'string',
      enum: ['table', 'overview', 'cells', 'validations', 'conditionalFormats', 'definedNames', 'tables', 'charts'],
      description:
        'View mode: "table" (default, Markdown grid with explicit Row & A/B/C headers), "overview" (sheet metadata, bounds, merges, AutoFilter, tables, charts, validation, conditional format & defined name summaries), "cells" (JSON cell map with values, formulas, and optional styles), "validations" (all Data Validation rules, resolved dropdown options, and invalid cell audit), "conditionalFormats" (all Conditional Formatting rules with priorities, ranges, conditions, and styles), "definedNames" (all workbook and sheet-scoped named ranges/formulas with evaluated previews), "tables" (all native Excel Tables with ranges, columns, styles, totals functions, and filter state), or "charts" (all embedded charts with IDs, types, anchor ranges, series formulas, and resolved value previews).'
    },
    sheet: {
      anyOf: [{ type: 'string' }, { type: 'integer', minimum: 0 }],
      description: 'Sheet name or 0-based index (defaults to the active sheet).'
    },
    range: {
      type: 'string',
      description: 'Optional A1 range to inspect (e.g. "A1:H50"). Defaults to populated bounds.'
    },
    rowOffset: {
      type: 'integer',
      minimum: 0,
      description: '0-based visible row offset for pagination (default: 0).'
    },
    maxRows: {
      type: 'integer',
      minimum: 1,
      maximum: 500,
      description: 'Maximum rows to return in one call (default: 100, max: 500).'
    },
    colOffset: {
      type: 'integer',
      minimum: 0,
      description: '0-based column offset for pagination (default: 0).'
    },
    maxCols: {
      type: 'integer',
      minimum: 1,
      maximum: 100,
      description: 'Maximum columns to return in one call (default: 30, max: 100).'
    },
    includeFormulas: {
      type: 'boolean',
      description: 'Include formula definitions alongside computed values (default: true).'
    },
    includeStyles: {
      type: 'boolean',
      description: 'Include cell styles (bold, colors, numFmt, alignment) in "cells" mode (default: false).'
    },
    includeHiddenRows: {
      type: 'boolean',
      description: 'Include rows currently hidden by AutoFilter or manual hide (default: false).'
    },
    includeHiddenCols: {
      type: 'boolean',
      description: 'Include hidden columns in table, cells, and search results (default: false).'
    },
    includeValidations: {
      type: 'boolean',
      description: 'Include intersecting Data Validation rules in "table" and "cells" modes (default: true).'
    },
    includeDefinedNames: {
      type: 'boolean',
      description: 'Include full defined names list in "overview" mode beyond the default 25-name cap (default: false).'
    },
    includeHiddenNames: {
      type: 'boolean',
      description: 'Include hidden and built-in _xlnm.* defined names in "definedNames" and "overview" modes (default: false).'
    },
    search: {
      type: 'string',
      description: 'Optional search text to find matching cells across the selected sheet (or all sheets if sheet is omitted).'
    },
    matchCase: {
      type: 'boolean',
      description: 'Case-sensitive search (default: false).'
    },
    searchFormulas: {
      type: 'boolean',
      description: 'Also match inside formula strings when searching (default: true).'
    }
  }
}

export function createExcelReadTool(): PiToolDefinition<ExcelReadParams, Record<string, unknown>> {
  return {
    name: 'excel_read',
    label: 'Read Excel',
    description:
      'Inspect an Excel (.xlsx or .xls) workbook: sheet overview, A1-indexed table view with computed values & formulas, detailed JSON cell map, AutoFilter/merge metadata, or cross-sheet search. When the workbook is open in piframe, automatically reports and defaults to the sheet currently open in the UI unless "sheet" is explicitly specified.',
    promptSnippet:
      'Inspect Excel (.xlsx, .xls) workbooks: sheets, currently open UI sheet, A1-indexed ranges, values, formulas, styles, AutoFilters, and search.',
    promptGuidelines: [
      'Use excel_read instead of read or bash scripts when inspecting .xlsx or .xls files. When a workbook is open in piframe, excel_read automatically identifies and defaults to the sheet currently open in the UI.',
      'For large workbooks, start with mode="overview" or search, then read specific ranges.'
    ],
    parameters: EXCEL_READ_PARAMETERS,
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: false
    },
    executionMode: 'parallel',
    execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
      try {
        const resolved = resolveToolFilePath(ctx, params?.path, EXCEL_EXTENSIONS, {
          mustExist: true
        })
        await ensureSpreadsheetSaved(resolved.projectPath, resolved.relPath)
        const loaded = await readOfficeFile(resolved.projectPath, resolved.relPath)
        if (loaded.kind === 'binary') {
          return errorResult(
            `Workbook "${resolved.relPath}" exceeds the maximum readable size (${loaded.size} bytes).`
          )
        }
        if (loaded.kind !== 'spreadsheet') {
          return errorResult(`"${resolved.relPath}" is not a spreadsheet file.`)
        }

        const wb = recalculateWorkbook(loaded.workbook)
        const diskActiveIdx = Math.min(
          Math.max(0, wb.activeSheetIndex ?? 0),
          Math.max(0, wb.sheets.length - 1)
        )
        const liveView = getLiveSpreadsheetView(resolved.projectPath, resolved.relPath)
        const uiActiveIdx = resolveLiveSheetIndex(wb, liveView)
        const defaultSheetIdx = uiActiveIdx ?? diskActiveIdx
        const uiActiveSheet =
          uiActiveIdx !== null
            ? { index: uiActiveIdx, name: wb.sheets[uiActiveIdx]!.name }
            : null

        const mode = params.mode ?? 'table'
        const includeFormulas = params.includeFormulas ?? true
        const includeStyles = params.includeStyles ?? false
        const includeHiddenRows = params.includeHiddenRows ?? false
        const includeHiddenCols = params.includeHiddenCols ?? false
        const includeValidations = params.includeValidations ?? true
        const rowOffset = Math.max(0, Math.floor(params.rowOffset ?? 0))
        const maxRows = Math.min(500, Math.max(1, Math.floor(params.maxRows ?? 100)))
        const colOffset = Math.max(0, Math.floor(params.colOffset ?? 0))
        const maxCols = Math.min(100, Math.max(1, Math.floor(params.maxCols ?? 30)))

        const headerLines: string[] = [
          `**Workbook:** \`${loaded.path}\` (${loaded.format.toUpperCase()}, hash: \`${loaded.hash}\`)`,
          ...(uiActiveSheet
            ? [
                `**Currently open sheet in UI:** [${uiActiveSheet.index}] **${uiActiveSheet.name}**`
              ]
            : []),
          `**Sheets (${wb.sheets.length}):**`,
          ...wb.sheets.map((s, idx) =>
            formatSheetOverviewLine(s, idx, diskActiveIdx, uiActiveIdx)
          )
        ]
        if (loaded.warnings.length > 0) {
          headerLines.push(
            `**Warnings:** ${loaded.warnings.map((w) => w.message).join(' | ')}`
          )
        }

        // Search mode
        if (typeof params.search === 'string' && params.search.trim().length > 0) {
          const needle = params.matchCase ? params.search : params.search.toLowerCase()
          const searchFormulas = params.searchFormulas ?? true
          const targetSheetIndices =
            params.sheet !== undefined
              ? [resolveSheetIndex(wb, params.sheet, defaultSheetIdx)]
              : wb.sheets.map((_, idx) => idx)

          const hits: Array<{
            sheet: string
            address: string
            display: string
            formula?: string
            hidden: boolean
          }> = []

          for (const sIdx of targetSheetIndices) {
            const sheet = wb.sheets[sIdx]!
            const hiddenRowSet = new Set(sheet.hiddenRows ?? [])
            const hiddenColSet = new Set(sheet.hiddenCols ?? [])
            const entries = Object.entries(sheet.cells)
              .map(([addr, cell]) => ({ addr, coord: parseCellRef(addr), cell }))
              .filter((e): e is { addr: string; coord: { row: number; col: number }; cell: SpreadsheetCellData } => e.coord !== null)
              .sort((a, b) =>
                a.coord.row !== b.coord.row ? a.coord.row - b.coord.row : a.coord.col - b.coord.col
              )

            for (const { addr, coord, cell } of entries) {
              const hiddenRow = hiddenRowSet.has(coord.row)
              const hiddenCol = hiddenColSet.has(coord.col)
              if (hiddenRow && !includeHiddenRows) continue
              if (hiddenCol && !includeHiddenCols) continue
              const hidden = hiddenRow || hiddenCol
              const display = getDisplayText(cell)
              const hayDisplay = params.matchCase ? display : display.toLowerCase()
              const hayFormula =
                searchFormulas && cell.formula
                  ? params.matchCase
                    ? cell.formula
                    : cell.formula.toLowerCase()
                  : ''
              if (hayDisplay.includes(needle) || hayFormula.includes(needle)) {
                hits.push({
                  sheet: sheet.name,
                  address: addr,
                  display,
                  ...(cell.formula ? { formula: cell.formula } : {}),
                  hidden
                })
              }
            }
          }

          const capped = hits.slice(0, 150)
          const matchLines =
            capped.length === 0
              ? ['_(No matching cells found)_']
              : capped.map((h) => {
                  const fPart = h.formula ? ` (formula: \`${h.formula}\`)` : ''
                  const hPart = h.hidden ? ' [hidden]' : ''
                  return `- \`${h.sheet}!${h.address}\`: ${h.display || '(empty)'}${fPart}${hPart}`
                })
          if (hits.length > capped.length) {
            matchLines.push(`- ... (${hits.length - capped.length} more matches)`)
          }

          const body = `${headerLines.join('\n')}\n\n### Search Matches for "${params.search}" (${hits.length})\n${matchLines.join('\n')}`
          const bounded = truncateToolText(body)
          return okResult(bounded.text, {
            path: loaded.path,
            hash: loaded.hash,
            uiActiveSheet,
            matchCount: hits.length,
            truncated: bounded.truncated
          })
        }

        // Overview mode
        if (mode === 'overview') {
          const mergeNotes: string[] = []
          for (const sheet of wb.sheets) {
            if (sheet.merges.length > 0) {
              mergeNotes.push(
                `- **${sheet.name}** merges: ${sheet.merges.map(formatRangeRef).join(', ')}`
              )
            }
          }
          const includeHiddenNames = params.includeHiddenNames === true
          const matchingNames = (wb.definedNames ?? []).filter(
            (dn) => includeHiddenNames || isVisibleDefinedName(dn)
          )
          const extraParts: string[] = []
          if (mergeNotes.length > 0) {
            extraParts.push(`**Merged Ranges:**\n${mergeNotes.join('\n')}`)
          }
          const tableNotes: string[] = []
          for (const sheet of wb.sheets) {
            for (const tbl of sheet.tables ?? []) {
              tableNotes.push(formatTableSummaryLine(sheet.name, tbl, false))
            }
          }
          if (tableNotes.length > 0) {
            extraParts.push(`**Tables (${tableNotes.length}):**\n${tableNotes.join('\n')}`)
          }
          const chartNotes: string[] = []
          for (let sIdx = 0; sIdx < wb.sheets.length; sIdx++) {
            for (const ch of wb.sheets[sIdx]?.charts ?? []) {
              chartNotes.push(formatChartSummaryLine(wb, sIdx, ch, false))
            }
          }
          if (chartNotes.length > 0) {
            extraParts.push(`**Charts (${chartNotes.length}):**\n${chartNotes.join('\n')}`)
          }
          if (matchingNames.length > 0 || params.includeDefinedNames === true) {
            const cap = params.includeDefinedNames === true ? matchingNames.length : 25
            const shown = matchingNames.slice(0, cap)
            const lines = shown.map((dn) => formatDefinedNameSummaryLine(wb, dn, defaultSheetIdx))
            if (matchingNames.length > shown.length) {
              lines.push(
                `- ... (${matchingNames.length - shown.length} more defined names; use mode: "definedNames" to view all)`
              )
            }
            extraParts.push(
              `**Defined names (${matchingNames.length}):**\n${lines.length > 0 ? lines.join('\n') : '_(None)_'}`
            )
          }
          const extra = extraParts.length > 0 ? `\n\n${extraParts.join('\n\n')}` : ''
          return okResult(`${headerLines.join('\n')}${extra}`, {
            path: loaded.path,
            hash: loaded.hash,
            uiActiveSheet,
            sheetCount: wb.sheets.length,
            sheets: wb.sheets.map((s) => s.name),
            definedNameCount: matchingNames.length,
            tableCount: tableNotes.length,
            chartCount: chartNotes.length
          })
        }

        // Charts inspection mode
        if (mode === 'charts') {
          const targetSheetIndices =
            params.sheet !== undefined
              ? [resolveSheetIndex(wb, params.sheet, defaultSheetIdx)]
              : wb.sheets.map((_, idx) => idx)

          const matchingCharts: Array<{ sheetIndex: number; chart: SpreadsheetChart }> = []
          for (const sIdx of targetSheetIndices) {
            for (const ch of wb.sheets[sIdx]?.charts ?? []) {
              matchingCharts.push({ sheetIndex: sIdx, chart: ch })
            }
          }
          const lines: string[] = [
            headerLines.join('\n'),
            `### Charts (${matchingCharts.length})`
          ]
          if (matchingCharts.length === 0) {
            lines.push(
              params.sheet !== undefined
                ? '_(No charts on this sheet)_'
                : '_(No charts in this workbook)_'
            )
          } else {
            for (const item of matchingCharts) {
              lines.push(formatChartSummaryLine(wb, item.sheetIndex, item.chart, true))
            }
          }
          const bounded = truncateToolText(lines.join('\n'))
          return okResult(bounded.text, {
            path: loaded.path,
            hash: loaded.hash,
            uiActiveSheet,
            chartCount: matchingCharts.length,
            truncated: bounded.truncated
          })
        }

        // Tables inspection mode
        if (mode === 'tables') {
          const targetSheetIndices =
            params.sheet !== undefined
              ? [resolveSheetIndex(wb, params.sheet, defaultSheetIdx)]
              : wb.sheets.map((_, idx) => idx)

          const matchingTables: Array<{ sheetName: string; table: SpreadsheetTable }> = []
          for (const sIdx of targetSheetIndices) {
            const s = wb.sheets[sIdx]!
            for (const tbl of s.tables ?? []) {
              matchingTables.push({ sheetName: s.name, table: tbl })
            }
          }
          const lines: string[] = [
            headerLines.join('\n'),
            `### Tables (${matchingTables.length})`
          ]
          if (matchingTables.length === 0) {
            lines.push(
              params.sheet !== undefined
                ? '_(No tables on this sheet)_'
                : '_(No tables in this workbook)_'
            )
          } else {
            for (const item of matchingTables) {
              lines.push(formatTableSummaryLine(item.sheetName, item.table, true))
            }
          }
          const bounded = truncateToolText(lines.join('\n'))
          return okResult(bounded.text, {
            path: loaded.path,
            hash: loaded.hash,
            uiActiveSheet,
            tableCount: matchingTables.length,
            truncated: bounded.truncated
          })
        }

        // Defined names inspection mode
        if (mode === 'definedNames') {
          const includeHiddenNames = params.includeHiddenNames === true
          const filterSheetIdx =
            params.sheet !== undefined ? resolveSheetIndex(wb, params.sheet, defaultSheetIdx) : null
          const matchingNames = (wb.definedNames ?? []).filter((dn) => {
            if (!includeHiddenNames && !isVisibleDefinedName(dn)) return false
            if (filterSheetIdx !== null) {
              return dn.localSheetId === undefined || dn.localSheetId === filterSheetIdx
            }
            return true
          })
          const lines: string[] = [
            headerLines.join('\n'),
            `### Defined Names (${matchingNames.length})`
          ]
          if (matchingNames.length === 0) {
            lines.push('_(No defined names in this workbook)_')
          } else {
            for (const dn of matchingNames) {
              lines.push(formatDefinedNameSummaryLine(wb, dn, defaultSheetIdx))
            }
          }
          const bounded = truncateToolText(lines.join('\n'))
          return okResult(bounded.text, {
            path: loaded.path,
            hash: loaded.hash,
            uiActiveSheet,
            definedNameCount: matchingNames.length,
            truncated: bounded.truncated
          })
        }

        // Validations inspection mode
        if (mode === 'validations') {
          const targetSheetIndices =
            params.sheet !== undefined
              ? [resolveSheetIndex(wb, params.sheet, defaultSheetIdx)]
              : wb.sheets.map((_, idx) => idx)

          const sections: string[] = [headerLines.join('\n')]
          let totalRules = 0
          let totalInvalid = 0

          for (const sIdx of targetSheetIndices) {
            const s = wb.sheets[sIdx]!
            const rules = s.dataValidations ?? []
            totalRules += rules.length
            const invalid = findInvalidCells(wb, sIdx)
            totalInvalid += invalid.length

            const sheetLines: string[] = [`### Data Validations: ${s.name} (${rules.length})`]
            if (rules.length === 0) {
              sheetLines.push('_(No data validation rules on this sheet)_')
            } else {
              for (const rule of rules) {
                sheetLines.push(formatValidationRuleSummaryLine(wb, sIdx, rule, 50))
              }
            }
            if (invalid.length > 0) {
              const shown = invalid.slice(0, 30)
              sheetLines.push(
                `**Invalid Cells (${invalid.length}):**\n${shown
                  .map((e) => `- \`${s.name}!${e.address}\`: ${e.message}`)
                  .join('\n')}${
                  invalid.length > shown.length
                    ? `\n- ... (${invalid.length - shown.length} more invalid cells)`
                    : ''
                }`
              )
            }
            sections.push(sheetLines.join('\n'))
          }

          const bounded = truncateToolText(sections.join('\n\n'))
          return okResult(bounded.text, {
            path: loaded.path,
            hash: loaded.hash,
            uiActiveSheet,
            validationCount: totalRules,
            invalidCellCount: totalInvalid,
            truncated: bounded.truncated
          })
        }

        // Conditional formatting inspection mode
        if (mode === 'conditionalFormats') {
          const targetSheetIndices =
            params.sheet !== undefined
              ? [resolveSheetIndex(wb, params.sheet, defaultSheetIdx)]
              : wb.sheets.map((_, idx) => idx)

          const sections: string[] = [headerLines.join('\n')]
          let totalRules = 0

          for (const sIdx of targetSheetIndices) {
            const s = wb.sheets[sIdx]!
            const rules = (s.conditionalFormats ?? [])
              .slice()
              .sort((a, b) => a.priority - b.priority)
            totalRules += rules.length

            const sheetLines: string[] = [`### Conditional Formats: ${s.name} (${rules.length})`]
            if (rules.length === 0) {
              sheetLines.push('_(No conditional formatting rules on this sheet)_')
            } else {
              for (const rule of rules) {
                const details: Record<string, unknown> = {
                  id: rule.id,
                  priority: rule.priority,
                  ranges: formatSqref(rule.ranges),
                  type: rule.type,
                  summary: summarizeConditionalFormatRule(rule),
                  ...(rule.stopIfTrue ? { stopIfTrue: true } : {}),
                  ...(rule.operator ? { operator: rule.operator } : {}),
                  ...(rule.formula1 !== undefined ? { formula1: rule.formula1 } : {}),
                  ...(rule.formula2 !== undefined ? { formula2: rule.formula2 } : {}),
                  ...(rule.text !== undefined ? { text: rule.text } : {}),
                  ...(rule.rank !== undefined ? { rank: rule.rank } : {}),
                  ...(rule.percent ? { percent: true } : {}),
                  ...(rule.bottom ? { bottom: true } : {}),
                  ...(rule.above !== undefined ? { above: rule.above } : {}),
                  ...(rule.equalAverage ? { equalAverage: true } : {}),
                  ...(rule.stdDev !== undefined ? { stdDev: rule.stdDev } : {}),
                  ...(rule.style ? { style: rule.style } : {}),
                  ...(rule.colorScale ? { colorScale: rule.colorScale } : {}),
                  ...(rule.dataBar ? { dataBar: rule.dataBar } : {}),
                  ...(rule.iconSet ? { iconSet: rule.iconSet } : {})
                }
                sheetLines.push(
                  `- \`${rule.id}\` [P${rule.priority}] \`${formatSqref(rule.ranges)}\` (${rule.type}): ${summarizeConditionalFormatRule(rule)} — \`${JSON.stringify(details)}\``
                )
              }
            }
            sections.push(sheetLines.join('\n'))
          }

          const bounded = truncateToolText(sections.join('\n\n'))
          return okResult(bounded.text, {
            path: loaded.path,
            hash: loaded.hash,
            uiActiveSheet,
            conditionalFormatCount: totalRules,
            truncated: bounded.truncated
          })
        }

        // Table or Cells mode for one sheet
        const targetIdx = resolveSheetIndex(wb, params.sheet, defaultSheetIdx)
        const sheet = wb.sheets[targetIdx]!
        const { bounds } = computePopulatedBounds(sheet)
        const requestedRange = params.range ? parseRequiredRange(params.range, 'range') : bounds

        if (!requestedRange) {
          return okResult(
            `${headerLines.join('\n')}\n\n### Sheet: ${sheet.name}\n_(empty sheet)_`,
            {
              path: loaded.path,
              hash: loaded.hash,
              uiActiveSheet,
              sheet: sheet.name,
              rowsReturned: 0
            }
          )
        }

        const rangeLabel = formatRangeRef(requestedRange)
        const mergesInRange = sheet.merges
          .filter(
            (m) =>
              m.startRow <= requestedRange.endRow &&
              m.endRow >= requestedRange.startRow &&
              m.startCol <= requestedRange.endCol &&
              m.endCol >= requestedRange.startCol
          )
          .map(formatRangeRef)
        const mergeLine = mergesInRange.length > 0 ? `\n**Merges in range:** ${mergesInRange.join(', ')}` : ''

        if (mode === 'cells') {
          const hiddenRowSet = new Set(sheet.hiddenRows ?? [])
          const hiddenColSet = new Set(sheet.hiddenCols ?? [])
          const cellsOut: Record<string, Record<string, unknown>> = {}
          let skippedByOffset = 0
          let rowsReturned = 0
          let hasMoreRows = false
          const visibleCols: number[] = []
          let skippedColOff = 0
          for (let c = requestedRange.startCol; c <= requestedRange.endCol; c++) {
            if (hiddenColSet.has(c) && !includeHiddenCols) continue
            if (skippedColOff < colOffset) {
              skippedColOff++
              continue
            }
            if (visibleCols.length >= maxCols) break
            visibleCols.push(c)
          }

          for (let r = requestedRange.startRow; r <= requestedRange.endRow; r++) {
            const isHiddenRow = hiddenRowSet.has(r)
            if (isHiddenRow && !includeHiddenRows) continue
            if (skippedByOffset < rowOffset) {
              skippedByOffset++
              continue
            }
            if (rowsReturned >= maxRows) {
              hasMoreRows = true
              break
            }
            rowsReturned++
            for (const c of visibleCols) {
              const addr = formatCellRef(r, c)
              const cell = sheet.cells[addr]
              if (!cell) continue
              const entry: Record<string, unknown> = {}
              if (cell.value !== undefined) entry.value = cell.value
              const disp = getDisplayText(cell)
              if (disp !== '' && String(cell.value ?? '') !== disp) entry.display = disp
              if (includeFormulas && cell.formula) entry.formula = cell.formula
              if (includeStyles && cell.style && Object.keys(cell.style).length > 0) {
                entry.style = cell.style
              }
              if (isHiddenRow || hiddenColSet.has(c)) entry.hidden = true
              if (Object.keys(entry).length > 0) {
                cellsOut[addr] = entry
              }
            }
          }

          const moreNote = hasMoreRows
            ? `\n_(More rows available — pass rowOffset: ${rowOffset + rowsReturned})_`
            : ''
          const intersectingValidations =
            includeValidations && sheet.dataValidations
              ? sheet.dataValidations.filter((r) => ruleIntersectsRange(r, requestedRange))
              : []
          const dvBlock =
            intersectingValidations.length > 0
              ? `\n\n### Data Validations\n\`\`\`json\n${JSON.stringify(
                  intersectingValidations.map((r) => buildValidationRuleJsonEntry(wb, targetIdx, r, 20)),
                  null,
                  2
                )}\n\`\`\``
              : ''
          const body = `${headerLines.join('\n')}${mergeLine}\n\n### Sheet: ${sheet.name} (${rangeLabel})\n\`\`\`json\n${JSON.stringify(cellsOut, null, 2)}\n\`\`\`${moreNote}${dvBlock}`
          const bounded = truncateToolText(body)
          return okResult(bounded.text, {
            path: loaded.path,
            hash: loaded.hash,
            uiActiveSheet,
            sheet: sheet.name,
            range: rangeLabel,
            cellCount: Object.keys(cellsOut).length,
            truncated: bounded.truncated
          })
        }

        // Default: 'table' mode
        const view = buildSheetTableView(sheet, requestedRange, {
          includeFormulas,
          includeHiddenRows,
          includeHiddenCols,
          maxRows,
          maxCols,
          rowOffset,
          colOffset
        })
        const intersectingTableValidations =
          includeValidations && sheet.dataValidations
            ? sheet.dataValidations.filter((r) => ruleIntersectsRange(r, requestedRange))
            : []
        const tableDvSection =
          intersectingTableValidations.length > 0
            ? `\n\n### Data Validations\n${intersectingTableValidations
                .map((r) => formatValidationRuleSummaryLine(wb, targetIdx, r, 20))
                .join('\n')}`
            : ''
        const sheetTablesLine =
          sheet.tables && sheet.tables.length > 0
            ? `\n**Tables:** ${sheet.tables
                .map((t) => `${t.displayName} (${formatRangeRef(t.range)})`)
                .join(', ')}`
            : ''
        const sheetChartsLine =
          sheet.charts && sheet.charts.length > 0
            ? `\n**Charts:** ${sheet.charts
                .map((c) => `${c.title || c.id} (${c.type}, ${formatChartAnchorRange(c.anchor)})`)
                .join(', ')}`
            : ''
        const body = `${headerLines.join('\n')}${mergeLine}${sheetTablesLine}${sheetChartsLine}\n\n### Sheet: ${sheet.name} (${rangeLabel})\n\n${view.markdown}${tableDvSection}`
        const bounded = truncateToolText(body)
        return okResult(bounded.text, {
          path: loaded.path,
          hash: loaded.hash,
          uiActiveSheet,
          sheet: sheet.name,
          range: rangeLabel,
          rowsReturned: view.rowsReturned,
          hiddenSkipped: view.hiddenSkipped,
          hasMoreRows: view.hasMoreRows,
          hasMoreCols: view.hasMoreCols,
          truncated: bounded.truncated
        })
      } catch (cause: unknown) {
        return errorResult(formatErrorMessage(cause))
      }
    }
  }
}

// =============================================================================
// excel_edit
// =============================================================================

type PrimitiveCellInput = string | number | boolean | null
type CellInputSpec =
  | PrimitiveCellInput
  | {
      value?: PrimitiveCellInput
      formula?: string
      style?: Record<string, unknown>
    }

interface ExcelEditParams {
  path: string
  createIfMissing?: boolean
  expectedHash?: string
  dryRun?: boolean
  strictValidation?: boolean
  defaultSheet?: string | number
  operations: Array<Record<string, unknown>>
}

const VALID_BORDER_STYLE_ENUM = new Set<SpreadsheetBorderStyle>([
  'thin',
  'medium',
  'thick',
  'dashed',
  'dotted',
  'double'
])

const VALID_BORDER_PRESET_ENUM = new Set<SpreadsheetBorderPreset>([
  'all',
  'outer',
  'inner',
  'top',
  'bottom',
  'left',
  'right',
  'topAndBottom',
  'topAndDoubleBottom',
  'none'
])

const HEX_BORDER_COLOR_RE = /^#?(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/

function parseHexBorderColor(raw: unknown, label: string): string | undefined {
  if (raw === null || raw === '' || raw === undefined) return undefined
  if (typeof raw !== 'string') {
    throw new Error(`${label} must be a hex color string (#RRGGBB or #RGB) or null.`)
  }
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (!HEX_BORDER_COLOR_RE.test(trimmed)) {
    throw new Error(`${label} must be a valid hex color (#RRGGBB or #RGB), got "${trimmed}".`)
  }
  const hex = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed
  if (hex.length === 3) {
    return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`.toUpperCase()
  }
  return `#${hex.toUpperCase()}`
}

function normalizeBorderSideInput(
  raw: unknown,
  label: string
): SpreadsheetBorderSide | undefined {
  if (raw === null || raw === undefined) return undefined
  if (!isRecord(raw)) {
    throw new Error(`${label} must be an object { style, color? } or null.`)
  }
  const styleVal = raw.style
  if (typeof styleVal !== 'string' || !VALID_BORDER_STYLE_ENUM.has(styleVal as SpreadsheetBorderStyle)) {
    throw new Error(
      `${label}.style must be one of thin, medium, thick, dashed, dotted, double.`
    )
  }
  const color = Object.prototype.hasOwnProperty.call(raw, 'color')
    ? parseHexBorderColor(raw.color, `${label}.color`)
    : undefined
  return color ? { style: styleVal as SpreadsheetBorderStyle, color } : { style: styleVal as SpreadsheetBorderStyle }
}

const VALID_CF_OPERATOR_ENUM = new Set<SpreadsheetCfOperator>([
  'lessThan',
  'lessThanOrEqual',
  'equal',
  'notEqual',
  'greaterThanOrEqual',
  'greaterThan',
  'between',
  'notBetween'
])

const VALID_CFVO_TYPE_ENUM = new Set<SpreadsheetCfValueObjectType>([
  'min',
  'max',
  'num',
  'percent',
  'percentile',
  'formula'
])

function parseCfRangesInput(rawRange: unknown, rawRanges: unknown, label: string): CellRange[] {
  const tokens: string[] = []
  if (typeof rawRange === 'string' && rawRange.trim()) tokens.push(rawRange.trim())
  if (Array.isArray(rawRanges)) {
    for (const item of rawRanges) {
      if (typeof item === 'string' && item.trim()) tokens.push(item.trim())
    }
  }
  const out: CellRange[] = []
  for (const token of tokens) {
    const parsed = parseSqref(token)
    if (parsed.length === 0) {
      throw new Error(`${label}: invalid A1/sqref range "${token}".`)
    }
    out.push(...parsed)
  }
  return out
}

function parseCfRuleTypeInput(raw: unknown, label: string): SpreadsheetConditionalFormatRuleType {
  if (typeof raw !== 'string' || !MODELED_CF_TYPES.has(raw as SpreadsheetConditionalFormatRuleType)) {
    throw new Error(
      `${label}: invalid conditional format type "${String(raw)}". Must be one of ${[...MODELED_CF_TYPES].join(', ')}.`
    )
  }
  return raw as SpreadsheetConditionalFormatRuleType
}

function parseCfvoInput(raw: unknown, label: string, allowGte = false): SpreadsheetCfValueObject {
  if (!isRecord(raw)) {
    throw new Error(`${label} must be an object { type, value? }.`)
  }
  const t = raw.type
  if (typeof t !== 'string' || !VALID_CFVO_TYPE_ENUM.has(t as SpreadsheetCfValueObjectType)) {
    throw new Error(`${label}.type must be one of min, max, num, percent, percentile, formula.`)
  }
  const out: SpreadsheetCfValueObject = { type: t as SpreadsheetCfValueObjectType }
  if (t !== 'min' && t !== 'max') {
    if (raw.value === undefined || raw.value === null || String(raw.value).trim() === '') {
      throw new Error(`${label}.value is required for type "${t}".`)
    }
    out.value = String(raw.value).trim()
  }
  if (allowGte && raw.gte !== undefined) {
    if (typeof raw.gte !== 'boolean') {
      throw new Error(`${label}.gte must be a boolean.`)
    }
    if (raw.gte === false) out.gte = false
  }
  return out
}

function parseCfDifferentialStyleInput(
  raw: unknown,
  label: string,
  baseStyle?: SpreadsheetDifferentialStyle
): SpreadsheetDifferentialStyle | undefined {
  if (raw === null) return undefined
  if (!isRecord(raw)) {
    throw new Error(`${label}.style must be an object or null.`)
  }
  const out: SpreadsheetDifferentialStyle = baseStyle ? { ...baseStyle } : {}
  if (baseStyle?.borders) {
    out.borders = { ...baseStyle.borders }
  }
  const flags = ['bold', 'italic', 'underline', 'strike'] as const
  for (const key of flags) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      if (raw[key] === null || raw[key] === undefined) {
        delete out[key]
      } else if (typeof raw[key] === 'boolean') {
        out[key] = raw[key]
      } else {
        throw new Error(`${label}.style.${key} must be a boolean or null.`)
      }
    }
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'color')) {
    const c = parseHexBorderColor(raw.color, `${label}.style.color`)
    if (c) out.color = c
    else delete out.color
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'fill')) {
    const f = parseHexBorderColor(raw.fill, `${label}.style.fill`)
    if (f) out.fill = f
    else delete out.fill
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'numFmt')) {
    if (raw.numFmt === null || raw.numFmt === undefined || raw.numFmt === '') {
      delete out.numFmt
    } else if (typeof raw.numFmt === 'string') {
      out.numFmt = raw.numFmt.trim()
    } else {
      throw new Error(`${label}.style.numFmt must be a string or null.`)
    }
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'borders')) {
    if (raw.borders === null || raw.borders === undefined) {
      delete out.borders
    } else if (!isRecord(raw.borders)) {
      throw new Error(`${label}.style.borders must be an object or null.`)
    } else {
      const b: SpreadsheetCellBorders = out.borders ? { ...out.borders } : {}
      for (const side of ['top', 'right', 'bottom', 'left'] as const) {
        if (Object.prototype.hasOwnProperty.call(raw.borders, side)) {
          const parsed = normalizeBorderSideInput(raw.borders[side], `${label}.style.borders.${side}`)
          if (parsed) b[side] = parsed
          else delete b[side]
        }
      }
      if (Object.keys(b).length > 0) out.borders = b
      else delete out.borders
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function assertStrictBooleanField(val: unknown, fieldName: string, label: string): boolean {
  if (typeof val !== 'boolean') {
    throw new Error(`${label}: ${fieldName} must be a boolean.`)
  }
  return val
}

function validateMergedCfRule(
  rule: Partial<SpreadsheetConditionalFormatRule> & { type: SpreadsheetConditionalFormatRuleType },
  label: string
): void {
  if (rule.type === 'cellIs') {
    if (!rule.formula1 || !rule.formula1.trim()) {
      throw new Error(`${label}: formula1 is required for cellIs rules.`)
    }
    if (
      (rule.operator === 'between' || rule.operator === 'notBetween') &&
      (!rule.formula2 || !rule.formula2.trim())
    ) {
      throw new Error(`${label}: formula2 is required for "${rule.operator}" rules.`)
    }
  } else if (
    rule.type === 'containsText' ||
    rule.type === 'notContainsText' ||
    rule.type === 'beginsWith' ||
    rule.type === 'endsWith'
  ) {
    if (!rule.text || rule.text.length === 0) {
      throw new Error(`${label}: text is required for ${rule.type} rules.`)
    }
  } else if (rule.type === 'expression') {
    if (!rule.formula1 || !rule.formula1.trim()) {
      throw new Error(`${label}: formula1 is required for expression rules.`)
    }
  } else if (rule.type === 'colorScale') {
    if (!rule.colorScale || rule.colorScale.length < 2 || rule.colorScale.length > 3) {
      throw new Error(`${label}: colorScale array (2 or 3 stops) is required.`)
    }
  } else if (rule.type === 'dataBar') {
    if (!rule.dataBar || !rule.dataBar.color) {
      throw new Error(`${label}: dataBar configuration is required.`)
    }
  } else if (rule.type === 'iconSet') {
    if (!rule.iconSet || !(rule.iconSet.name in CF_ICON_SET_COUNTS)) {
      throw new Error(`${label}: iconSet configuration is required.`)
    }
  }
}

function parseCfRuleFieldsInput(
  ruleType: SpreadsheetConditionalFormatRuleType,
  rawOp: Record<string, unknown>,
  label: string,
  requireOperands: boolean,
  baseStyle?: SpreadsheetDifferentialStyle
): Partial<Omit<SpreadsheetConditionalFormatRule, 'id' | 'ranges' | 'type'>> {
  const out: Partial<Omit<SpreadsheetConditionalFormatRule, 'id' | 'ranges' | 'type'>> = {}

  if (rawOp.priority !== undefined) {
    const p = Number(rawOp.priority)
    if (!Number.isInteger(p) || p < 1) {
      throw new Error(`${label}: priority must be a positive integer.`)
    }
    out.priority = p
  }
  if (rawOp.stopIfTrue !== undefined) {
    out.stopIfTrue = assertStrictBooleanField(rawOp.stopIfTrue, 'stopIfTrue', label)
  }

  if (Object.prototype.hasOwnProperty.call(rawOp, 'style') && rawOp.style !== undefined) {
    out.style = parseCfDifferentialStyleInput(rawOp.style, label, baseStyle)
  }

  if (ruleType === 'cellIs') {
    if (rawOp.operator !== undefined) {
      if (
        typeof rawOp.operator !== 'string' ||
        !VALID_CF_OPERATOR_ENUM.has(rawOp.operator as SpreadsheetCfOperator)
      ) {
        throw new Error(`${label}: invalid cellIs operator "${String(rawOp.operator)}".`)
      }
      out.operator = rawOp.operator as SpreadsheetCfOperator
    } else if (requireOperands) {
      out.operator = 'equal'
    }
    if (rawOp.formula1 !== undefined) {
      const f1 = String(rawOp.formula1).trim()
      if (!f1) throw new Error(`${label}: formula1 must be non-empty for cellIs.`)
      out.formula1 = f1
    } else if (requireOperands) {
      throw new Error(`${label}: formula1 is required for cellIs rules.`)
    }
    if (rawOp.formula2 !== undefined) {
      out.formula2 = String(rawOp.formula2).trim()
    }
    if (
      requireOperands &&
      (out.operator === 'between' || out.operator === 'notBetween') &&
      (!out.formula2 || out.formula2.length === 0)
    ) {
      throw new Error(`${label}: formula2 is required for "${out.operator}" rules.`)
    }
  } else if (
    ruleType === 'containsText' ||
    ruleType === 'notContainsText' ||
    ruleType === 'beginsWith' ||
    ruleType === 'endsWith'
  ) {
    if (rawOp.text !== undefined) {
      if (typeof rawOp.text !== 'string' || rawOp.text.length === 0) {
        throw new Error(`${label}: text must be a non-empty string for ${ruleType}.`)
      }
      out.text = rawOp.text
    } else if (requireOperands) {
      throw new Error(`${label}: text is required for ${ruleType} rules.`)
    }
  } else if (ruleType === 'expression') {
    if (rawOp.formula1 !== undefined) {
      const f1 = String(rawOp.formula1).trim()
      if (!f1) throw new Error(`${label}: formula1 must be non-empty for expression rules.`)
      out.formula1 = f1
    } else if (requireOperands) {
      throw new Error(`${label}: formula1 is required for expression rules.`)
    }
  } else if (ruleType === 'top10') {
    if (rawOp.rank !== undefined) {
      const r = Number(rawOp.rank)
      if (!Number.isInteger(r) || r < 1 || r > 1000) {
        throw new Error(`${label}: rank must be an integer between 1 and 1000.`)
      }
      out.rank = r
    } else if (requireOperands) {
      out.rank = 10
    }
    if (rawOp.percent !== undefined) {
      out.percent = assertStrictBooleanField(rawOp.percent, 'percent', label)
    }
    if (rawOp.bottom !== undefined) {
      out.bottom = assertStrictBooleanField(rawOp.bottom, 'bottom', label)
    }
  } else if (ruleType === 'aboveAverage') {
    if (rawOp.above !== undefined) {
      out.above = assertStrictBooleanField(rawOp.above, 'above', label)
    }
    if (rawOp.equalAverage !== undefined) {
      out.equalAverage = assertStrictBooleanField(rawOp.equalAverage, 'equalAverage', label)
    }
    if (rawOp.stdDev !== undefined) {
      const sd = Number(rawOp.stdDev)
      if (sd !== 1 && sd !== 2 && sd !== 3) {
        throw new Error(`${label}: stdDev must be 1, 2, or 3.`)
      }
      out.stdDev = sd
    }
  } else if (ruleType === 'colorScale') {
    if (rawOp.colorScale !== undefined) {
      if (!Array.isArray(rawOp.colorScale) || rawOp.colorScale.length < 2 || rawOp.colorScale.length > 3) {
        throw new Error(`${label}: colorScale must be an array of 2 or 3 stops.`)
      }
      out.colorScale = rawOp.colorScale.map((stop, idx): SpreadsheetCfColorScaleStop => {
        const cfvo = parseCfvoInput(stop, `${label}.colorScale[${idx}]`)
        const color = parseHexBorderColor(
          (stop as Record<string, unknown>).color,
          `${label}.colorScale[${idx}].color`
        )
        if (!color) {
          throw new Error(`${label}.colorScale[${idx}].color is required.`)
        }
        return {
          type: cfvo.type,
          ...(cfvo.value !== undefined ? { value: cfvo.value } : {}),
          color
        }
      })
    } else if (requireOperands) {
      throw new Error(`${label}: colorScale array (2 or 3 stops) is required.`)
    }
  } else if (ruleType === 'dataBar') {
    if (rawOp.dataBar !== undefined) {
      if (!isRecord(rawOp.dataBar)) {
        throw new Error(`${label}: dataBar must be an object.`)
      }
      const color = parseHexBorderColor(rawOp.dataBar.color, `${label}.dataBar.color`)
      if (!color) {
        throw new Error(`${label}.dataBar.color is required.`)
      }
      if (rawOp.dataBar.showValue !== undefined) {
        assertStrictBooleanField(rawOp.dataBar.showValue, 'dataBar.showValue', label)
      }
      const minObj =
        rawOp.dataBar.min !== undefined ? parseCfvoInput(rawOp.dataBar.min, `${label}.dataBar.min`) : undefined
      const maxObj =
        rawOp.dataBar.max !== undefined ? parseCfvoInput(rawOp.dataBar.max, `${label}.dataBar.max`) : undefined
      out.dataBar = {
        ...(minObj ? { min: minObj } : {}),
        ...(maxObj ? { max: maxObj } : {}),
        color,
        ...(rawOp.dataBar.showValue === false ? { showValue: false } : {})
      }
    } else if (requireOperands) {
      throw new Error(`${label}: dataBar configuration is required.`)
    }
  } else if (ruleType === 'iconSet') {
    if (rawOp.iconSet !== undefined) {
      if (!isRecord(rawOp.iconSet)) {
        throw new Error(`${label}: iconSet must be an object.`)
      }
      const name = rawOp.iconSet.name
      if (typeof name !== 'string' || !(name in CF_ICON_SET_COUNTS)) {
        throw new Error(
          `${label}.iconSet.name "${String(name)}" is invalid. Must be one of ${Object.keys(CF_ICON_SET_COUNTS).join(', ')}.`
        )
      }
      const iconName = name as SpreadsheetCfIconSetName
      const needed = CF_ICON_SET_COUNTS[iconName] - 1
      const rawThresh = rawOp.iconSet.thresholds
      if (!Array.isArray(rawThresh) || rawThresh.length !== needed) {
        throw new Error(
          `${label}.iconSet.thresholds requires exactly ${needed} boundary thresholds for "${iconName}" (omit the implicit 0th floor).`
        )
      }
      if (rawOp.iconSet.reverse !== undefined) {
        assertStrictBooleanField(rawOp.iconSet.reverse, 'iconSet.reverse', label)
      }
      if (rawOp.iconSet.showValue !== undefined) {
        assertStrictBooleanField(rawOp.iconSet.showValue, 'iconSet.showValue', label)
      }
      const thresholds = rawThresh.map((t, idx) =>
        parseCfvoInput(t, `${label}.iconSet.thresholds[${idx}]`, true)
      )
      out.iconSet = {
        name: iconName,
        thresholds,
        ...(rawOp.iconSet.reverse ? { reverse: true } : {}),
        ...(rawOp.iconSet.showValue === false ? { showValue: false } : {})
      }
    } else if (requireOperands) {
      throw new Error(`${label}: iconSet configuration is required.`)
    }
  }

  return out
}

function normalizeStylePatch(raw: unknown, label: string): Partial<SpreadsheetCellStyle> {
  if (!isRecord(raw)) {
    throw new Error(`${label}: style must be an object.`)
  }
  const patch: Partial<SpreadsheetCellStyle> = {}
  const boolKeys = ['bold', 'italic', 'underline', 'strike', 'wrap'] as const
  for (const key of boolKeys) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      const val = raw[key]
      if (val === null || val === undefined || val === false) patch[key] = false
      else if (val === true) patch[key] = true
      else throw new Error(`${label}: style.${key} must be a boolean or null.`)
    }
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'fontSize')) {
    const v = raw.fontSize
    if (v === null || v === undefined) {
      patch.fontSize = undefined
    } else if (typeof v === 'number' && Number.isFinite(v) && v >= 6 && v <= 72) {
      patch.fontSize = Math.round(v * 2) / 2
    } else {
      throw new Error(`${label}: style.fontSize must be a number between 6 and 72, or null.`)
    }
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'fontFamily')) {
    const v = raw.fontFamily
    if (v === null || v === '' || v === undefined) {
      patch.fontFamily = undefined
    } else if (typeof v === 'string') {
      patch.fontFamily = v.trim().slice(0, 80)
    } else {
      throw new Error(`${label}: style.fontFamily must be a string or null.`)
    }
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'color')) {
    const v = raw.color
    if (v === null || v === '' || v === undefined) patch.color = undefined
    else if (typeof v === 'string') patch.color = v.trim()
    else throw new Error(`${label}: style.color must be a hex color string or null.`)
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'fill')) {
    const v = raw.fill
    if (v === null || v === '' || v === undefined) patch.fill = undefined
    else if (typeof v === 'string') patch.fill = v.trim()
    else throw new Error(`${label}: style.fill must be a hex color string or null.`)
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'align')) {
    const v = raw.align
    if (v === null || v === '' || v === undefined) patch.align = undefined
    else if (v === 'left' || v === 'center' || v === 'right') patch.align = v
    else throw new Error(`${label}: style.align must be "left", "center", "right", or null.`)
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'valign')) {
    const v = raw.valign
    if (v === null || v === '' || v === undefined) patch.valign = undefined
    else if (v === 'top' || v === 'middle' || v === 'bottom') patch.valign = v
    else throw new Error(`${label}: style.valign must be "top", "middle", "bottom", or null.`)
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'indent')) {
    const v = raw.indent
    if (v === null || v === undefined) {
      patch.indent = undefined
    } else if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 15) {
      patch.indent = v
    } else {
      throw new Error(`${label}: style.indent must be an integer between 0 and 15, or null.`)
    }
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'numFmt')) {
    const v = raw.numFmt
    if (v === null || v === '' || v === undefined) patch.numFmt = undefined
    else if (typeof v === 'string') patch.numFmt = v
    else throw new Error(`${label}: style.numFmt must be a format string (e.g. "$#,##0.00") or null.`)
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'borders')) {
    const v = raw.borders
    if (v === null || v === undefined) {
      patch.borders = undefined
    } else if (isRecord(v)) {
      const b: SpreadsheetCellBorders = {}
      const sides = ['top', 'right', 'bottom', 'left'] as const
      for (const s of sides) {
        if (Object.prototype.hasOwnProperty.call(v, s)) {
          b[s] = normalizeBorderSideInput(v[s], `${label}: style.borders.${s}`)
        }
      }
      patch.borders = b
    } else {
      throw new Error(`${label}: style.borders must be an object { top?, right?, bottom?, left? } or null.`)
    }
  }
  return patch
}

function primitiveToRawInput(val: unknown): string {
  if (val === null || val === undefined) return ''
  if (typeof val === 'string') return val
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : ''
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE'
  throw new Error(`Unsupported cell value type: ${typeof val}`)
}

function createFreshWorkbook(): SpreadsheetWorkbookData {
  return {
    activeSheetIndex: 0,
    sheets: [
      {
        name: 'Sheet1',
        cells: {},
        merges: [],
        colWidths: {},
        rowHeights: {},
        rowCount: 100,
        colCount: 26
      }
    ]
  }
}

export const EXCEL_EDIT_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  required: ['path', 'operations'],
  properties: {
    path: {
      type: 'string',
      description: 'Path to the .xlsx or .xls workbook relative to the workspace root.'
    },
    createIfMissing: {
      type: 'boolean',
      description: 'If true, creates a new workbook when the file does not yet exist (default: false).'
    },
    expectedHash: {
      type: 'string',
      description: 'Optional SHA-256 hash from excel_read for optimistic concurrency protection.'
    },
    dryRun: {
      type: 'boolean',
      description: 'If true, validates operations and evaluates formulas without writing to disk (default: false).'
    },
    strictValidation: {
      type: 'boolean',
      description:
        'If true, aborts the edit transaction without writing if any modified cell violates a stop Data Validation rule (default: false — reports Validation warnings instead).'
    },
    defaultSheet: {
      anyOf: [{ type: 'string' }, { type: 'integer', minimum: 0 }],
      description: 'Optional default sheet (name or 0-based index) for operations that omit "sheet".'
    },
    operations: {
      type: 'array',
      minItems: 1,
      description:
        'Ordered list of transactional workbook operations. All operations validate and execute atomically; if any fails, nothing is written. Rows are 1-based Excel row numbers; columns use letters ("A", "B", "AA").',
      items: {
        type: 'object',
        required: ['op'],
        properties: {
          op: {
            type: 'string',
            enum: [
              'setCells',
              'setRange',
              'appendRows',
              'fillRange',
              'clearRange',
              'clearFormatting',
              'styleRange',
              'mergeCells',
              'unmergeCells',
              'insertRows',
              'deleteRows',
              'insertCols',
              'deleteCols',
              'setColWidths',
              'setRowHeights',
              'addSheet',
              'renameSheet',
              'deleteSheet',
              'duplicateSheet',
              'reorderSheet',
              'setActiveSheet',
              'sort',
              'setAutoFilter',
              'setDataValidation',
              'clearDataValidation',
              'addConditionalFormat',
              'updateConditionalFormat',
              'deleteConditionalFormat',
              'clearConditionalFormat',
              'setFreezePane',
              'hideCols',
              'unhideCols',
              'hideRows',
              'unhideRows',
              'defineName',
              'updateDefinedName',
              'deleteDefinedName',
              'createTable',
              'updateTable',
              'deleteTable',
              'convertTableToRange',
              'addChart',
              'updateChart',
              'deleteChart'
            ],
            description: 'Operation kind.'
          },
          sheet: {
            anyOf: [{ type: 'string' }, { type: 'integer', minimum: 0 }],
            description: 'Target sheet name or 0-based index (overrides defaultSheet).'
          },
          cells: {
            type: 'object',
            description:
              'For setCells: map of A1 cell address -> primitive value (string, number, boolean, null, "=formula") or { value?, formula?, style? }.'
          },
          startCell: {
            type: 'string',
            description: 'For setRange: top-left A1 anchor (e.g. "A1").'
          },
          values: {
            type: 'array',
            description: 'For setRange: 2D array of rows of cell values (strings, numbers, booleans, "=formulas", or null).',
            items: { type: 'array' }
          },
          startCol: {
            type: 'string',
            description: 'For appendRows: starting column letter (default: "A").'
          },
          rows: {
            anyOf: [
              { type: 'array', items: { type: 'array' } },
              { type: 'integer', minimum: 0 },
              { type: 'array', items: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'string' }] } }
            ],
            description:
              'For appendRows: 2D array of rows to append after the last populated row. For setFreezePane: number of frozen top rows (0 = none). For hideRows / unhideRows: array of 1-based row numbers or ranges like "3:5".'
          },
          sourceRange: {
            type: 'string',
            description: 'For fillRange: source A1 cell or range to copy/tile (e.g. "D2" or "D2:E2").'
          },
          targetRange: {
            type: 'string',
            description: 'For fillRange: destination A1 range (e.g. "D3:D20"). Relative formulas shift automatically.'
          },
          copyStyles: {
            type: 'boolean',
            description: 'For fillRange: whether to copy source cell formatting (default: true).'
          },
          range: {
            type: 'string',
            description: 'A1 range (e.g. "A1:E10") for clearRange, styleRange, mergeCells, unmergeCells, sort, or setAutoFilter.'
          },
          clearStyles: {
            type: 'boolean',
            description: 'For clearRange: also strip formatting from the range (default: false).'
          },
          style: {
            anyOf: [{ type: 'string' }, { type: 'object' }],
            description:
              'For styleRange: formatting patch object ({ bold?, italic?, underline?, strike?, fontSize?, fontFamily?, wrap?, color?, fill?, align?, valign?, indent?, numFmt?, borders? }). For createTable / updateTable: table style preset name string (e.g. "TableStyleMedium2") or style object ({ name?, showRowStripes?, showColumnStripes?, showFirstColumn?, showLastColumn? }).'
          },
          borderPreset: {
            type: 'string',
            enum: [
              'all',
              'outer',
              'inner',
              'top',
              'bottom',
              'left',
              'right',
              'topAndBottom',
              'topAndDoubleBottom',
              'none'
            ],
            description:
              'For styleRange: apply a perimeter-aware border preset across the range (e.g. "outer", "all", "topAndDoubleBottom", "none").'
          },
          borderStyle: {
            type: 'string',
            enum: ['thin', 'medium', 'thick', 'dashed', 'dotted', 'double'],
            description: 'For styleRange with borderPreset: line style (default: "thin").'
          },
          borderColor: {
            type: 'string',
            description: 'For styleRange with borderPreset: optional hex border color (omit for automatic ink).'
          },
          atRow: {
            type: 'integer',
            minimum: 1,
            description: 'For insertRows / deleteRows: 1-based Excel row number.'
          },
          atCol: {
            anyOf: [{ type: 'string' }, { type: 'integer', minimum: 1 }],
            description: 'For insertCols / deleteCols: column letter (e.g. "B").'
          },
          count: {
            type: 'integer',
            minimum: 1,
            maximum: 500,
            description: 'Number of rows or columns to insert/delete (default: 1).'
          },
          widths: {
            type: 'object',
            description: 'For setColWidths: map of column letter -> pixel width (e.g. { "A": 180, "B": 120 }).'
          },
          autoFit: {
            anyOf: [{ type: 'boolean' }, { type: 'array', items: { type: 'string' } }],
            description: 'For setColWidths: true to auto-fit all populated columns, or an array of column letters like ["A", "B"].'
          },
          heights: {
            type: 'object',
            description: 'For setRowHeights: map of 1-based row number string -> pixel height (e.g. { "1": 34 }).'
          },
          name: {
            type: 'string',
            description: 'For addSheet: optional new sheet name.'
          },
          activate: {
            type: 'boolean',
            description: 'For addSheet: whether to make the new sheet active (default: true).'
          },
          newName: {
            type: 'string',
            description: 'For renameSheet or duplicateSheet: target sheet name.'
          },
          toIndex: {
            type: 'integer',
            minimum: 0,
            description: 'For reorderSheet: 0-based destination sheet tab index.'
          },
          col: {
            anyOf: [{ type: 'string' }, { type: 'integer', minimum: 1 }],
            description: 'For sort or setAutoFilter: column letter (e.g. "C").'
          },
          direction: {
            type: 'string',
            enum: ['asc', 'desc'],
            description: 'For sort: "asc" (A-Z / smallest-largest) or "desc" (Z-A / largest-smallest).'
          },
          hasHeader: {
            type: 'boolean',
            description: 'For sort: keep first row of range fixed as header (default: true when sorting AutoFilter or explicit multi-row range with text header).'
          },
          byColor: {
            type: 'object',
            description: 'For sort (when AutoFilter is active): { target: "fill" | "font", color: "#hex" | "" } to move matching rows to top.'
          },
          action: {
            type: 'string',
            enum: ['enable', 'disable', 'setColumn', 'clearColumn', 'clearAll', 'reapply'],
            description: 'For setAutoFilter: AutoFilter command to apply.'
          },
          filter: {
            type: 'object',
            description:
              'For setAutoFilter(action="setColumn"): SpreadsheetColumnFilter object — { kind: "values", values: [...] } | { kind: "condition", logic: "and"|"or", first: { op, value?, value2? }, second? } | { kind: "color", target: "fill"|"font", color }.'
          },
          ranges: {
            type: 'array',
            items: { type: 'string' },
            description:
              'For setDataValidation / clearDataValidation / addConditionalFormat / updateConditionalFormat: multi-area A1/sqref ranges (alternative to single "range").'
          },
          type: {
            type: 'string',
            enum: [
              'any',
              'whole',
              'decimal',
              'list',
              'date',
              'time',
              'textLength',
              'custom',
              ...MODELED_CF_TYPES,
              'column',
              'bar',
              'line',
              'area',
              'pie',
              'doughnut',
              'scatter',
              'combo'
            ],
            description:
              'Rule type: for setDataValidation ("any"|"whole"|"decimal"|"list"|"date"|"time"|"textLength"|"custom") or for addConditionalFormat / updateConditionalFormat ("cellIs"|"containsText"|"notContainsText"|"beginsWith"|"endsWith"|"containsBlanks"|"notContainsBlanks"|"containsErrors"|"notContainsErrors"|"duplicateValues"|"uniqueValues"|"top10"|"aboveAverage"|"expression"|"colorScale"|"dataBar"|"iconSet").'
          },
          operator: {
            type: 'string',
            enum: [
              'between',
              'notBetween',
              'equal',
              'notEqual',
              'greaterThan',
              'lessThan',
              'greaterThanOrEqual',
              'lessThanOrEqual'
            ],
            description:
              'Comparison operator for setDataValidation (default: "between") or addConditionalFormat/updateConditionalFormat cellIs rules (default: "equal").'
          },
          formula1: {
            type: 'string',
            description:
              'For setDataValidation / addConditionalFormat / updateConditionalFormat: primary value, bound, formula (leading "=" optional), or list range source.'
          },
          formula2: {
            type: 'string',
            description:
              'For setDataValidation / addConditionalFormat / updateConditionalFormat: second bound for between/notBetween.'
          },
          allowBlank: {
            type: 'boolean',
            description: 'For setDataValidation: allow blank cells (default: true).'
          },
          showDropDown: {
            type: 'boolean',
            description: 'For setDataValidation (type="list"): show in-cell dropdown arrow (default: true).'
          },
          showInputMessage: {
            type: 'boolean',
            description: 'For setDataValidation: show floating prompt when cell is selected.'
          },
          promptTitle: {
            type: 'string',
            description: 'For setDataValidation: input prompt title.'
          },
          prompt: {
            type: 'string',
            description: 'For setDataValidation: input prompt body text.'
          },
          showErrorMessage: {
            type: 'boolean',
            description: 'For setDataValidation: show error alert on invalid input (default: true).'
          },
          errorStyle: {
            type: 'string',
            enum: ['stop', 'warning', 'information'],
            description: 'For setDataValidation: error alert severity (default: "stop").'
          },
          errorTitle: {
            type: 'string',
            description: 'For setDataValidation: custom error alert title.'
          },
          error: {
            type: 'string',
            description: 'For setDataValidation: custom error alert body.'
          },
          cols: {
            anyOf: [
              { type: 'integer', minimum: 0 },
              { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'integer', minimum: 1 }] } }
            ],
            description:
              'For setFreezePane: number of frozen left columns (0 = none). For hideCols / unhideCols: array of column letters, 1-based numbers, or ranges like "C:E".'
          },
          id: {
            type: 'string',
            description: 'For updateConditionalFormat / deleteConditionalFormat: conditional format rule ID (from excel_read mode="conditionalFormats").'
          },
          priority: {
            type: 'integer',
            minimum: 1,
            description: 'For addConditionalFormat / updateConditionalFormat: 1-based rule priority (1 = highest).'
          },
          stopIfTrue: {
            type: 'boolean',
            description: 'For addConditionalFormat / updateConditionalFormat: stop evaluating lower-priority rules if this rule matches.'
          },
          text: {
            type: 'string',
            description: 'For addConditionalFormat / updateConditionalFormat text rules (containsText, notContainsText, beginsWith, endsWith).'
          },
          rank: {
            type: 'integer',
            minimum: 1,
            maximum: 1000,
            description: 'For top10 conditional format: rank count or percentage (default: 10).'
          },
          percent: {
            type: 'boolean',
            description: 'For top10 conditional format: true for top/bottom N% instead of N items.'
          },
          bottom: {
            type: 'boolean',
            description: 'For top10 conditional format: true for bottom N instead of top N.'
          },
          above: {
            type: 'boolean',
            description: 'For aboveAverage conditional format: true for above average (default), false for below average.'
          },
          equalAverage: {
            type: 'boolean',
            description: 'For aboveAverage conditional format: include values equal to the average.'
          },
          stdDev: {
            type: 'integer',
            enum: [1, 2, 3],
            description: 'For aboveAverage conditional format: optional standard deviations above/below average.'
          },
          colorScale: {
            type: 'array',
            minItems: 2,
            maxItems: 3,
            items: {
              type: 'object',
              required: ['type', 'color'],
              properties: {
                type: { type: 'string', enum: ['min', 'max', 'num', 'percent', 'percentile', 'formula'] },
                value: { type: 'string' },
                color: { type: 'string' }
              }
            },
            description: 'For colorScale conditional format: 2 or 3 stops ordered min -> [mid] -> max.'
          },
          dataBar: {
            type: 'object',
            required: ['color'],
            properties: {
              min: {
                type: 'object',
                required: ['type'],
                properties: {
                  type: { type: 'string', enum: ['min', 'max', 'num', 'percent', 'percentile', 'formula'] },
                  value: { type: 'string' }
                }
              },
              max: {
                type: 'object',
                required: ['type'],
                properties: {
                  type: { type: 'string', enum: ['min', 'max', 'num', 'percent', 'percentile', 'formula'] },
                  value: { type: 'string' }
                }
              },
              color: { type: 'string' },
              showValue: { type: 'boolean' }
            },
            description: 'For dataBar conditional format: bar color, optional min/max bounds, and showValue flag.'
          },
          iconSet: {
            type: 'object',
            required: ['name', 'thresholds'],
            properties: {
              name: {
                type: 'string',
                enum: Object.keys(CF_ICON_SET_COUNTS)
              },
              thresholds: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['type'],
                  properties: {
                    type: { type: 'string', enum: ['min', 'max', 'num', 'percent', 'percentile', 'formula'] },
                    value: { type: 'string' },
                    gte: { type: 'boolean' }
                  }
                }
              },
              reverse: { type: 'boolean' },
              showValue: { type: 'boolean' }
            },
            description: 'For iconSet conditional format: standard OOXML icon set name and N-1 boundary thresholds.'
          },
          formula: {
            type: 'string',
            description:
              'For defineName / updateDefinedName: formula expression (leading "=" optional, e.g. "Sheet1!$A$1:$A$10" or "0.085").'
          },
          scope: {
            type: 'string',
            enum: ['workbook', 'sheet'],
            description:
              'For defineName / updateDefinedName / deleteDefinedName: "workbook" or "sheet". If omitted and "sheet" is specified, defaults to "sheet" scope on that sheet; passing scope: "workbook" together with "sheet" is rejected.'
          },
          newScope: {
            type: 'string',
            enum: ['workbook', 'sheet'],
            description: 'For updateDefinedName: target scope when moving between workbook and sheet scope.'
          },
          newSheet: {
            anyOf: [{ type: 'string' }, { type: 'integer', minimum: 0 }],
            description: 'For updateDefinedName: target sheet name or 0-based index when newScope is "sheet".'
          },
          comment: {
            anyOf: [{ type: 'string' }, { type: 'null' }],
            description: 'For defineName / updateDefinedName: optional comment (pass null on update to clear).'
          },
          overwrite: {
            type: 'boolean',
            description: 'For defineName: overwrite an existing defined name in the same scope (default: false).'
          },
          table: {
            anyOf: [{ type: 'string' }, { type: 'integer', minimum: 1 }],
            description: 'For updateTable / deleteTable / convertTableToRange: target Excel Table name or numeric ID.'
          },
          hasHeaders: {
            type: 'boolean',
            description: 'For createTable: whether the first row of range already contains column headers (default: true).'
          },
          headerRow: {
            type: 'boolean',
            description: 'For createTable / updateTable: show table header row (default: true).'
          },
          totalsRow: {
            type: 'boolean',
            description: 'For createTable / updateTable: show table totals row at the bottom (default: false).'
          },
          showRowStripes: {
            type: 'boolean',
            description: 'For createTable / updateTable: enable banded rows.'
          },
          showColumnStripes: {
            type: 'boolean',
            description: 'For createTable / updateTable: enable banded columns.'
          },
          showFirstColumn: {
            type: 'boolean',
            description: 'For createTable / updateTable: emphasize the first column.'
          },
          showLastColumn: {
            type: 'boolean',
            description: 'For createTable / updateTable: emphasize the last column.'
          },
          showFilterButton: {
            type: 'boolean',
            description: 'For createTable / updateTable: show AutoFilter dropdown buttons on header cells.'
          },
          columnTotals: {
            type: 'object',
            description:
              'For createTable / updateTable: map of column name (or 0-based column index string) -> { function?: "none"|"average"|"count"|"countNums"|"max"|"min"|"stdDev"|"sum"|"var"|"custom", label?: string, formula?: string }.'
          },
          clearCells: {
            type: 'boolean',
            description: 'For deleteTable: also clear all cells inside the table range (default: false).'
          },
          chartId: {
            type: 'string',
            description: 'For updateChart / deleteChart: target chart ID (from excel_read mode="charts").'
          },
          chartType: {
            type: 'string',
            enum: ['column', 'bar', 'line', 'area', 'pie', 'doughnut', 'scatter', 'combo'],
            description: 'For addChart / updateChart: chart type (alias for "type").'
          },
          grouping: {
            type: 'string',
            enum: ['clustered', 'stacked', 'percentStacked', 'standard'],
            description: 'For addChart / updateChart: bar/column/line/area grouping mode.'
          },
          title: {
            type: 'string',
            description: 'For addChart / updateChart / deleteChart: chart title (or title lookup for update/delete when chartId is omitted).'
          },
          dataRange: {
            type: 'string',
            description: 'For addChart: A1 range to auto-infer chart categories and series (e.g. "A1:C10").'
          },
          seriesInRows: {
            type: 'boolean',
            description: 'For addChart with dataRange: treat rows as series instead of columns.'
          },
          series: {
            type: 'array',
            items: { type: 'object' },
            description:
              'For addChart / updateChart: explicit array of series objects ({ name?, nameFormula?, categoriesFormula?, valuesFormula?, xValuesFormula?, chartType?, color?, smooth?, showMarkers? }).'
          },
          anchorRange: {
            type: 'string',
            description: 'For addChart / updateChart: A1 cell span positioning the chart overlay (e.g. "E2:K15").'
          },
          legendPosition: {
            type: 'string',
            enum: ['top', 'bottom', 'left', 'right', 'none'],
            description: 'For addChart / updateChart: legend placement.'
          },
          xAxisTitle: {
            type: 'string',
            description: 'For addChart / updateChart: horizontal axis title.'
          },
          yAxisTitle: {
            type: 'string',
            description: 'For addChart / updateChart: vertical axis title.'
          },
          showGridlines: {
            type: 'boolean',
            description: 'For addChart / updateChart: show major value-axis gridlines.'
          },
          showDataLabels: {
            type: 'boolean',
            description: 'For addChart / updateChart: show numeric value labels on bars/points/slices.'
          },
          plotVisibleOnly: {
            type: 'boolean',
            description: 'For addChart / updateChart: skip hidden/filtered rows & columns (default: true).'
          }
        }
      }
    }
  }
}

export function createExcelEditTool(): PiToolDefinition<ExcelEditParams, Record<string, unknown>> {
  return {
    name: 'excel_edit',
    label: 'Edit Excel',
    description:
      'Create or edit an Excel (.xlsx or .xls) workbook transactionally with a batch of operations (cells, 2D ranges, append rows, fill/copy formulas, formatting, merges, insert/delete rows & columns, column auto-fit, sheet management, sorting, and Excel AutoFilter). Recalculates all formulas and patches existing .xlsx files in place.',
    promptSnippet:
      'Create or edit Excel (.xlsx, .xls) workbooks transactionally: cells, ranges, formulas, formatting, rows/cols, sheets, sorting, and AutoFilter.',
    promptGuidelines: [
      'Always use excel_edit instead of bash/Python scripts to create or modify .xlsx/.xls files; it preserves existing formatting, recalculates formulas, and live-reloads open sheets.',
      'Batch related edits into a single excel_edit call (use setRange/appendRows for tables, fillRange for formula columns, and setColWidths with autoFit: true for readable layouts).'
    ],
    parameters: EXCEL_EDIT_PARAMETERS,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    },
    executionMode: 'sequential',
    execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
      try {
        if (!Array.isArray(params?.operations) || params.operations.length === 0) {
          return errorResult('"operations" must be a non-empty array of edit operations.')
        }

        const createIfMissing = Boolean(params.createIfMissing)
        const dryRun = Boolean(params.dryRun)
        const resolved = resolveToolFilePath(ctx, params.path, EXCEL_EXTENSIONS, {
          mustExist: !createIfMissing
        })

        return await withFileLock(resolved.absPath, async () => {
          const existed = existsSync(resolved.absPath)
          let wb: SpreadsheetWorkbookData
          let initialHash: string | null = null
          let format: 'xlsx' | 'xls' = resolved.ext === 'xls' ? 'xls' : 'xlsx'

          if (existed) {
            await ensureSpreadsheetSaved(resolved.projectPath, resolved.relPath, {
              allowAutoSave: !dryRun
            })
            const loaded = await readOfficeFile(resolved.projectPath, resolved.relPath)
            if (loaded.kind !== 'spreadsheet') {
              return errorResult(`Cannot edit "${resolved.relPath}": file is not a readable spreadsheet.`)
            }
            if (params.expectedHash && loaded.hash !== params.expectedHash) {
              return errorResult(
                `Conflict: "${resolved.relPath}" changed on disk (expected hash ${params.expectedHash}, current hash ${loaded.hash}). Re-read with excel_read first.`,
                { conflict: true, diskHash: loaded.hash }
              )
            }
            wb = structuredClone(loaded.workbook)
            initialHash = loaded.hash
            format = loaded.format
          } else {
            wb = createFreshWorkbook()
          }

          const touchedSheetIndices = new Set<number>()
          const touchedFormulaCoords = new Set<string>()
          const opSummaries: string[] = []
          const strictValidation = Boolean(params.strictValidation)
          const trackedWrittenCells: Array<Set<string>> = wb.sheets.map(() => new Set<string>())
          let formulasDirty = false
          let hasRecalculated = false
          let explicitSetActiveSheet = false

          const trackWrittenCell = (sIdx: number, row: number, col: number): void => {
            const set = trackedWrittenCells[sIdx]
            if (set) set.add(`${row}:${col}`)
          }

          const trackWrittenRange = (sIdx: number, range: CellRange): void => {
            const set = trackedWrittenCells[sIdx]
            if (!set) return
            const cellCount = (range.endRow - range.startRow + 1) * (range.endCol - range.startCol + 1)
            if (cellCount > 50_000) return
            for (let r = range.startRow; r <= range.endRow; r++) {
              for (let c = range.startCol; c <= range.endCol; c++) {
                set.add(`${r}:${c}`)
              }
            }
          }

          const shiftTrackedCells = (
            sIdx: number,
            axis: 'row' | 'col',
            atIndex: number,
            delta: number
          ): void => {
            const prev = trackedWrittenCells[sIdx]
            if (!prev || prev.size === 0 || delta === 0) return
            const delEnd = delta < 0 ? atIndex - delta - 1 : -1
            const next = new Set<string>()
            for (const key of prev) {
              const [rStr, cStr] = key.split(':')
              let r = Number(rStr)
              let c = Number(cStr)
              const val = axis === 'row' ? r : c
              if (delta > 0) {
                if (val >= atIndex) {
                  if (axis === 'row') r += delta
                  else c += delta
                }
              } else {
                if (val >= atIndex && val <= delEnd) continue
                if (val > delEnd) {
                  if (axis === 'row') r += delta
                  else c += delta
                }
              }
              next.add(`${r}:${c}`)
            }
            trackedWrittenCells[sIdx] = next
          }

          const flushRecalc = (): void => {
            if (!formulasDirty) return
            wb = recalculateWorkbook(wb)
            formulasDirty = false
            hasRecalculated = true
          }

          const getTargetSheetIdx = (opSheet: unknown): number => {
            const fallback =
              params.defaultSheet !== undefined
                ? resolveSheetIndex(wb, params.defaultSheet)
                : wb.activeSheetIndex ?? 0
            return resolveSheetIndex(
              wb,
              opSheet as string | number | undefined,
              fallback
            )
          }

          for (let i = 0; i < params.operations.length; i++) {
            const rawOp = params.operations[i]
            const tag = `operations[${i}]`
            if (!isRecord(rawOp) || typeof rawOp.op !== 'string') {
              throw new Error(`${tag}: must be an object with a string "op" field.`)
            }
            const op = rawOp.op

            switch (op) {
              case 'setCells': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                if (!isRecord(rawOp.cells)) {
                  throw new Error(`${tag} (setCells): "cells" must be an object mapping A1 addresses to values.`)
                }
                const batch: CellBatchInput[] = []
                for (const [addr, spec] of Object.entries(rawOp.cells)) {
                  const coord = parseCellRef(addr)
                  if (!coord) throw new Error(`${tag} (setCells): invalid cell address "${addr}".`)
                  const entry: CellBatchInput = { row: coord.row, col: coord.col }
                  if (isRecord(spec)) {
                    const obj = spec as Extract<CellInputSpec, Record<string, unknown>>
                    if (typeof obj.formula === 'string') {
                      const f = obj.formula.startsWith('=') ? obj.formula : `=${obj.formula}`
                      entry.rawInput = f
                      touchedFormulaCoords.add(`${sIdx}:${formatCellRef(coord.row, coord.col)}`)
                    } else if (Object.prototype.hasOwnProperty.call(obj, 'value')) {
                      const rawStr = primitiveToRawInput(obj.value)
                      entry.rawInput = rawStr
                      if (rawStr.startsWith('=')) {
                        touchedFormulaCoords.add(`${sIdx}:${formatCellRef(coord.row, coord.col)}`)
                      }
                    }
                    if (obj.style !== undefined) {
                      entry.stylePatch = normalizeStylePatch(obj.style, `${tag} (setCells ${addr})`)
                    }
                  } else {
                    const rawStr = primitiveToRawInput(spec)
                    entry.rawInput = rawStr
                    if (rawStr.startsWith('=')) {
                      touchedFormulaCoords.add(`${sIdx}:${formatCellRef(coord.row, coord.col)}`)
                    }
                  }
                  batch.push(entry)
                }
                wb = setCellsBatch(wb, sIdx, batch, { recalculate: false })
                for (const entry of batch) {
                  if (entry.rawInput !== undefined) {
                    trackWrittenCell(sIdx, entry.row, entry.col)
                  }
                }
                formulasDirty = true
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`setCells(${batch.length} cell${batch.length === 1 ? '' : 's'})`)
                break
              }

              case 'setRange': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const anchor =
                  typeof rawOp.startCell === 'string' ? parseCellRef(rawOp.startCell) : null
                if (!anchor) {
                  throw new Error(`${tag} (setRange): "startCell" must be a valid A1 cell address (e.g. "A1").`)
                }
                if (!Array.isArray(rawOp.values) || rawOp.values.length === 0) {
                  throw new Error(`${tag} (setRange): "values" must be a non-empty 2D array.`)
                }
                const batch: CellBatchInput[] = []
                let maxColOffset = 0
                for (let rOff = 0; rOff < rawOp.values.length; rOff++) {
                  const rowVals = rawOp.values[rOff]
                  if (!Array.isArray(rowVals)) {
                    throw new Error(`${tag} (setRange): values[${rOff}] must be an array.`)
                  }
                  if (rowVals.length > maxColOffset) maxColOffset = rowVals.length
                  for (let cOff = 0; cOff < rowVals.length; cOff++) {
                    const rawStr = primitiveToRawInput(rowVals[cOff])
                    const r = anchor.row + rOff
                    const c = anchor.col + cOff
                    batch.push({ row: r, col: c, rawInput: rawStr })
                    if (rawStr.startsWith('=')) {
                      touchedFormulaCoords.add(`${sIdx}:${formatCellRef(r, c)}`)
                    }
                  }
                }
                wb = setCellsBatch(wb, sIdx, batch, { recalculate: false })
                for (const entry of batch) {
                  trackWrittenCell(sIdx, entry.row, entry.col)
                }
                formulasDirty = true
                if (rawOp.style !== undefined && maxColOffset > 0) {
                  const patch = normalizeStylePatch(rawOp.style, `${tag} (setRange)`)
                  wb = applyRangeStyle(
                    wb,
                    sIdx,
                    {
                      startRow: anchor.row,
                      startCol: anchor.col,
                      endRow: anchor.row + rawOp.values.length - 1,
                      endCol: anchor.col + maxColOffset - 1
                    },
                    patch
                  )
                }
                touchedSheetIndices.add(sIdx)
                opSummaries.push(
                  `setRange(${formatCellRef(anchor.row, anchor.col)}, ${rawOp.values.length}x${maxColOffset})`
                )
                break
              }

              case 'appendRows': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                if (!Array.isArray(rawOp.rows) || rawOp.rows.length === 0) {
                  throw new Error(`${tag} (appendRows): "rows" must be a non-empty 2D array.`)
                }
                const startCol =
                  rawOp.startCol !== undefined ? parseColumnSelector(rawOp.startCol, `${tag}.startCol`) : 0
                const { bounds } = computePopulatedBounds(wb.sheets[sIdx]!)
                const startRow = bounds ? bounds.endRow + 1 : 0
                const batch: CellBatchInput[] = []
                let maxColOffset = 0
                for (let rOff = 0; rOff < rawOp.rows.length; rOff++) {
                  const rowVals = rawOp.rows[rOff]
                  if (!Array.isArray(rowVals)) {
                    throw new Error(`${tag} (appendRows): rows[${rOff}] must be an array.`)
                  }
                  if (rowVals.length > maxColOffset) maxColOffset = rowVals.length
                  for (let cOff = 0; cOff < rowVals.length; cOff++) {
                    const rawStr = primitiveToRawInput(rowVals[cOff])
                    const r = startRow + rOff
                    const c = startCol + cOff
                    batch.push({ row: r, col: c, rawInput: rawStr })
                    if (rawStr.startsWith('=')) {
                      touchedFormulaCoords.add(`${sIdx}:${formatCellRef(r, c)}`)
                    }
                  }
                }
                wb = setCellsBatch(wb, sIdx, batch, { recalculate: false })
                for (const entry of batch) {
                  trackWrittenCell(sIdx, entry.row, entry.col)
                }
                formulasDirty = true
                if (rawOp.style !== undefined && maxColOffset > 0) {
                  const patch = normalizeStylePatch(rawOp.style, `${tag} (appendRows)`)
                  wb = applyRangeStyle(
                    wb,
                    sIdx,
                    {
                      startRow,
                      startCol,
                      endRow: startRow + rawOp.rows.length - 1,
                      endCol: startCol + maxColOffset - 1
                    },
                    patch
                  )
                }
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`appendRows(${rawOp.rows.length} row(s) at row ${startRow + 1})`)
                break
              }

              case 'fillRange': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const src = parseRequiredRange(rawOp.sourceRange, `${tag}.sourceRange`)
                const dst = parseRequiredRange(rawOp.targetRange, `${tag}.targetRange`)
                const copyStyles = rawOp.copyStyles !== false
                wb = copyRangeWithFormulaShift(wb, sIdx, src, dst, { copyStyles, recalculate: false })
                trackWrittenRange(sIdx, dst)
                formulasDirty = true
                for (let r = dst.startRow; r <= dst.endRow; r++) {
                  for (let c = dst.startCol; c <= dst.endCol; c++) {
                    const addr = formatCellRef(r, c)
                    if (wb.sheets[sIdx]!.cells[addr]?.formula) {
                      touchedFormulaCoords.add(`${sIdx}:${addr}`)
                    }
                  }
                }
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`fillRange(${formatRangeRef(src)} -> ${formatRangeRef(dst)})`)
                break
              }

              case 'clearRange': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const range = parseRequiredRange(rawOp.range, `${tag}.range`)
                wb = clearRange(wb, sIdx, range, {
                  clearStyles: Boolean(rawOp.clearStyles),
                  recalculate: false
                })
                trackWrittenRange(sIdx, range)
                formulasDirty = true
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`clearRange(${formatRangeRef(range)})`)
                break
              }

              case 'clearFormatting': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const range = parseRequiredRange(rawOp.range, `${tag}.range`)
                wb = clearRangeFormatting(wb, sIdx, range)
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`clearFormatting(${formatRangeRef(range)})`)
                break
              }

              case 'styleRange': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const range = parseRequiredRange(rawOp.range, `${tag}.range`)
                const hasStyle = rawOp.style !== undefined
                const hasPreset = rawOp.borderPreset !== undefined
                if (!hasStyle && !hasPreset) {
                  throw new Error(`${tag} (styleRange): provide "style" and/or "borderPreset".`)
                }
                if (hasStyle) {
                  const patch = normalizeStylePatch(rawOp.style, `${tag} (styleRange)`)
                  wb = applyRangeStyle(wb, sIdx, range, patch)
                }
                if (hasPreset) {
                  const preset = rawOp.borderPreset
                  if (
                    typeof preset !== 'string' ||
                    !VALID_BORDER_PRESET_ENUM.has(preset as SpreadsheetBorderPreset)
                  ) {
                    throw new Error(
                      `${tag} (styleRange): invalid borderPreset "${String(preset)}".`
                    )
                  }
                  let bStyle: SpreadsheetBorderStyle | undefined
                  if (rawOp.borderStyle !== undefined) {
                    if (
                      typeof rawOp.borderStyle !== 'string' ||
                      !VALID_BORDER_STYLE_ENUM.has(rawOp.borderStyle as SpreadsheetBorderStyle)
                    ) {
                      throw new Error(
                        `${tag} (styleRange): invalid borderStyle "${String(rawOp.borderStyle)}".`
                      )
                    }
                    bStyle = rawOp.borderStyle as SpreadsheetBorderStyle
                  }
                  const bColor = parseHexBorderColor(
                    rawOp.borderColor,
                    `${tag} (styleRange): borderColor`
                  )
                  wb = applyRangeBorders(
                    wb,
                    sIdx,
                    range,
                    preset as SpreadsheetBorderPreset,
                    { style: bStyle, color: bColor }
                  )
                }
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`styleRange(${formatRangeRef(range)})`)
                break
              }

              case 'mergeCells': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const range = parseRequiredRange(rawOp.range, `${tag}.range`)
                if (range.startRow === range.endRow && range.startCol === range.endCol) {
                  throw new Error(`${tag} (mergeCells): range must span at least 2 cells.`)
                }
                // Unmerge any overlapping first so mergeCells is idempotent (never accidentally toggles off).
                const hasOverlap = wb.sheets[sIdx]!.merges.some(
                  (m) =>
                    m.startRow <= range.endRow &&
                    m.endRow >= range.startRow &&
                    m.startCol <= range.endCol &&
                    m.endCol >= range.startCol
                )
                if (hasOverlap) {
                  wb = toggleMergeRange(wb, sIdx, range)
                }
                wb = toggleMergeRange(wb, sIdx, range)
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`mergeCells(${formatRangeRef(range)})`)
                break
              }

              case 'unmergeCells': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const range = parseRequiredRange(rawOp.range, `${tag}.range`)
                const hasOverlap = wb.sheets[sIdx]!.merges.some(
                  (m) =>
                    m.startRow <= range.endRow &&
                    m.endRow >= range.startRow &&
                    m.startCol <= range.endCol &&
                    m.endCol >= range.startCol
                )
                if (hasOverlap) {
                  wb = toggleMergeRange(wb, sIdx, range)
                }
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`unmergeCells(${formatRangeRef(range)})`)
                break
              }

              case 'insertRows': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const row0 = parseOneBasedRow(rawOp.atRow, `${tag}.atRow`)
                const count =
                  rawOp.count !== undefined ? Math.min(500, Math.max(1, Math.floor(Number(rawOp.count)))) : 1
                wb = insertRows(wb, sIdx, row0, count, { recalculate: false })
                shiftTrackedCells(sIdx, 'row', row0, count)
                formulasDirty = true
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`insertRows(${count} at row ${row0 + 1})`)
                break
              }

              case 'deleteRows': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const row0 = parseOneBasedRow(rawOp.atRow, `${tag}.atRow`)
                const count =
                  rawOp.count !== undefined ? Math.min(500, Math.max(1, Math.floor(Number(rawOp.count)))) : 1
                wb = deleteRows(wb, sIdx, row0, count, { recalculate: false })
                shiftTrackedCells(sIdx, 'row', row0, -count)
                formulasDirty = true
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`deleteRows(${count} at row ${row0 + 1})`)
                break
              }

              case 'insertCols': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const col0 = parseColumnSelector(rawOp.atCol, `${tag}.atCol`)
                const count =
                  rawOp.count !== undefined ? Math.min(200, Math.max(1, Math.floor(Number(rawOp.count)))) : 1
                wb = insertCols(wb, sIdx, col0, count, { recalculate: false })
                shiftTrackedCells(sIdx, 'col', col0, count)
                formulasDirty = true
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`insertCols(${count} at col ${colIndexToLetters(col0)})`)
                break
              }

              case 'deleteCols': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const col0 = parseColumnSelector(rawOp.atCol, `${tag}.atCol`)
                const count =
                  rawOp.count !== undefined ? Math.min(200, Math.max(1, Math.floor(Number(rawOp.count)))) : 1
                wb = deleteCols(wb, sIdx, col0, count, { recalculate: false })
                shiftTrackedCells(sIdx, 'col', col0, -count)
                formulasDirty = true
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`deleteCols(${count} at col ${colIndexToLetters(col0)})`)
                break
              }

              case 'setColWidths': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                if (isRecord(rawOp.widths)) {
                  for (const [colKey, px] of Object.entries(rawOp.widths)) {
                    const col0 = parseColumnSelector(colKey, `${tag}.widths`)
                    if (typeof px !== 'number' || !Number.isFinite(px) || px <= 0) {
                      throw new Error(`${tag} (setColWidths): invalid width for column "${colKey}".`)
                    }
                    wb = setColWidth(wb, sIdx, col0, px)
                  }
                }
                if (rawOp.autoFit === true) {
                  flushRecalc()
                  wb = autoFitColumnWidths(wb, sIdx)
                } else if (Array.isArray(rawOp.autoFit)) {
                  flushRecalc()
                  const cols = rawOp.autoFit.map((c) => parseColumnSelector(c, `${tag}.autoFit`))
                  wb = autoFitColumnWidths(wb, sIdx, cols)
                }
                touchedSheetIndices.add(sIdx)
                opSummaries.push('setColWidths')
                break
              }

              case 'setRowHeights': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                if (!isRecord(rawOp.heights)) {
                  throw new Error(`${tag} (setRowHeights): "heights" must be an object mapping 1-based row numbers to pixels.`)
                }
                for (const [rowKey, px] of Object.entries(rawOp.heights)) {
                  const row0 = parseOneBasedRow(rowKey, `${tag}.heights`)
                  if (typeof px !== 'number' || !Number.isFinite(px) || px <= 0) {
                    throw new Error(`${tag} (setRowHeights): invalid height for row "${rowKey}".`)
                  }
                  wb = setRowHeight(wb, sIdx, row0, px)
                }
                touchedSheetIndices.add(sIdx)
                opSummaries.push('setRowHeights')
                break
              }

              case 'addSheet': {
                const prevActive = wb.activeSheetIndex ?? 0
                const name = typeof rawOp.name === 'string' ? rawOp.name : undefined
                wb = addSheet(wb, name)
                trackedWrittenCells.push(new Set<string>())
                const newIdx = wb.sheets.length - 1
                if (rawOp.activate === false) {
                  wb = { ...wb, activeSheetIndex: prevActive }
                }
                touchedSheetIndices.add(newIdx)
                opSummaries.push(`addSheet("${wb.sheets[newIdx]!.name}")`)
                break
              }

              case 'renameSheet': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                if (typeof rawOp.newName !== 'string' || !rawOp.newName.trim()) {
                  throw new Error(`${tag} (renameSheet): "newName" must be a non-empty string.`)
                }
                const oldName = wb.sheets[sIdx]!.name
                wb = renameSheet(wb, sIdx, rawOp.newName.trim(), { recalculate: false })
                formulasDirty = true
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`renameSheet("${oldName}" -> "${wb.sheets[sIdx]!.name}")`)
                break
              }

              case 'deleteSheet': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                if (wb.sheets.length <= 1) {
                  throw new Error(`${tag} (deleteSheet): cannot delete the last remaining sheet.`)
                }
                const oldName = wb.sheets[sIdx]!.name
                wb = deleteSheet(wb, sIdx, { recalculate: false })
                trackedWrittenCells.splice(sIdx, 1)
                formulasDirty = true
                opSummaries.push(`deleteSheet("${oldName}")`)
                break
              }

              case 'duplicateSheet': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                wb = duplicateSheet(wb, sIdx, { recalculate: false })
                trackedWrittenCells.splice(sIdx + 1, 0, new Set<string>())
                const dupIdx = sIdx + 1
                if (typeof rawOp.newName === 'string' && rawOp.newName.trim()) {
                  wb = renameSheet(wb, dupIdx, rawOp.newName.trim(), { recalculate: false })
                }
                formulasDirty = true
                touchedSheetIndices.add(dupIdx)
                opSummaries.push(`duplicateSheet("${wb.sheets[dupIdx]!.name}")`)
                break
              }

              case 'reorderSheet': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                if (typeof rawOp.toIndex !== 'number' || !Number.isInteger(rawOp.toIndex)) {
                  throw new Error(`${tag} (reorderSheet): "toIndex" must be a 0-based integer.`)
                }
                wb = reorderSheet(wb, sIdx, rawOp.toIndex)
                if (rawOp.toIndex >= 0 && rawOp.toIndex < trackedWrittenCells.length) {
                  const [movedTracked] = trackedWrittenCells.splice(sIdx, 1)
                  trackedWrittenCells.splice(rawOp.toIndex, 0, movedTracked!)
                }
                opSummaries.push(`reorderSheet(${sIdx} -> ${rawOp.toIndex})`)
                break
              }

              case 'setActiveSheet': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                wb = { ...wb, activeSheetIndex: sIdx }
                explicitSetActiveSheet = true
                opSummaries.push(`setActiveSheet("${wb.sheets[sIdx]!.name}")`)
                break
              }

              case 'sort': {
                flushRecalc()
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const col0 = parseColumnSelector(rawOp.col, `${tag}.col`)
                const sheet = wb.sheets[sIdx]!
                if (isRecord(rawOp.byColor)) {
                  const target = rawOp.byColor.target === 'font' ? 'font' : 'fill'
                  const color = typeof rawOp.byColor.color === 'string' ? rawOp.byColor.color : ''
                  if (!sheet.autoFilter) {
                    throw new Error(`${tag} (sort byColor): AutoFilter must be enabled on this sheet first.`)
                  }
                  wb = sortAutoFilterByColor(wb, sIdx, col0, target, color)
                  if (trackedWrittenCells[sIdx]?.size && sheet.autoFilter) {
                    trackWrittenRange(sIdx, sheet.autoFilter.range)
                  }
                  formulasDirty = false
                  hasRecalculated = true
                  touchedSheetIndices.add(sIdx)
                  opSummaries.push(`sort(${colIndexToLetters(col0)} by ${target} color)`)
                  break
                }
                const direction = rawOp.direction === 'desc' ? 'desc' : 'asc'
                if (
                  rawOp.range === undefined &&
                  sheet.autoFilter &&
                  col0 >= sheet.autoFilter.range.startCol &&
                  col0 <= sheet.autoFilter.range.endCol
                ) {
                  wb = sortAutoFilterByColumn(wb, sIdx, col0, direction)
                  if (trackedWrittenCells[sIdx]?.size) {
                    trackWrittenRange(sIdx, sheet.autoFilter.range)
                  }
                  formulasDirty = false
                  hasRecalculated = true
                } else {
                  const range = rawOp.range
                    ? parseRequiredRange(rawOp.range, `${tag}.range`)
                    : computePopulatedBounds(sheet).bounds
                  if (range) {
                    const effectiveRange =
                      rawOp.hasHeader && range.endRow > range.startRow
                        ? { ...range, startRow: range.startRow + 1 }
                        : range
                    wb = sortSheetByColumn(wb, sIdx, col0, direction, effectiveRange, {
                      recalculate: false
                    })
                    if (trackedWrittenCells[sIdx]?.size) {
                      trackWrittenRange(sIdx, effectiveRange)
                    }
                    formulasDirty = true
                  }
                }
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`sort(${colIndexToLetters(col0)} ${direction})`)
                break
              }

              case 'setAutoFilter': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const action = rawOp.action
                if (action === 'enable') {
                  const sheet = wb.sheets[sIdx]!
                  const range = rawOp.range
                    ? parseRequiredRange(rawOp.range, `${tag}.range`)
                    : computePopulatedBounds(sheet).bounds ?? {
                        startRow: 0,
                        startCol: 0,
                        endRow: 0,
                        endCol: 0
                      }
                  wb = enableAutoFilter(wb, sIdx, range, Math.max(sheet.rowCount, 100))
                  opSummaries.push(`setAutoFilter(enable ${formatRangeRef(wb.sheets[sIdx]!.autoFilter!.range)})`)
                } else if (action === 'disable') {
                  wb = disableAutoFilter(wb, sIdx)
                  opSummaries.push('setAutoFilter(disable)')
                } else if (action === 'clearAll') {
                  wb = clearAllAutoFilters(wb, sIdx)
                  opSummaries.push('setAutoFilter(clearAll)')
                } else if (action === 'reapply') {
                  flushRecalc()
                  wb = reapplyAutoFilter(wb, sIdx)
                  opSummaries.push('setAutoFilter(reapply)')
                } else if (action === 'clearColumn') {
                  flushRecalc()
                  const col0 = parseColumnSelector(rawOp.col, `${tag}.col`)
                  wb = setAutoFilterColumnFilter(wb, sIdx, col0, null)
                  opSummaries.push(`setAutoFilter(clearColumn ${colIndexToLetters(col0)})`)
                } else if (action === 'setColumn') {
                  flushRecalc()
                  if (!wb.sheets[sIdx]!.autoFilter) {
                    const sheet = wb.sheets[sIdx]!
                    const range = rawOp.range
                      ? parseRequiredRange(rawOp.range, `${tag}.range`)
                      : computePopulatedBounds(sheet).bounds ?? {
                          startRow: 0,
                          startCol: 0,
                          endRow: 0,
                          endCol: 0
                        }
                    wb = enableAutoFilter(wb, sIdx, range, Math.max(sheet.rowCount, 100))
                  }
                  const col0 = parseColumnSelector(rawOp.col, `${tag}.col`)
                  if (!isRecord(rawOp.filter) || typeof rawOp.filter.kind !== 'string') {
                    throw new Error(`${tag} (setAutoFilter): "filter" must be a valid SpreadsheetColumnFilter object.`)
                  }
                  wb = setAutoFilterColumnFilter(
                    wb,
                    sIdx,
                    col0,
                    rawOp.filter as unknown as SpreadsheetColumnFilter
                  )
                  opSummaries.push(`setAutoFilter(setColumn ${colIndexToLetters(col0)})`)
                } else {
                  throw new Error(`${tag} (setAutoFilter): unsupported action "${String(action)}".`)
                }
                touchedSheetIndices.add(sIdx)
                break
              }

              case 'setDataValidation': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const rawRanges: string[] = []
                if (typeof rawOp.range === 'string' && rawOp.range.trim()) {
                  rawRanges.push(rawOp.range.trim())
                }
                if (Array.isArray(rawOp.ranges)) {
                  for (const item of rawOp.ranges) {
                    if (typeof item === 'string' && item.trim()) rawRanges.push(item.trim())
                  }
                }
                if (rawRanges.length === 0) {
                  throw new Error(`${tag} (setDataValidation): provide "range" or non-empty "ranges".`)
                }
                const parsedRanges: CellRange[] = []
                for (const token of rawRanges) {
                  const list = parseSqref(token)
                  if (list.length === 0) {
                    throw new Error(`${tag} (setDataValidation): invalid A1/sqref range "${token}".`)
                  }
                  parsedRanges.push(...list)
                }

                const validTypes: ReadonlySet<string> = new Set([
                  'any',
                  'whole',
                  'decimal',
                  'list',
                  'date',
                  'time',
                  'textLength',
                  'custom'
                ])
                if (typeof rawOp.type !== 'string' || !validTypes.has(rawOp.type)) {
                  throw new Error(`${tag} (setDataValidation): invalid or missing "type".`)
                }
                const dvType = rawOp.type as SpreadsheetDataValidationType

                const validOps: ReadonlySet<string> = new Set([
                  'between',
                  'notBetween',
                  'equal',
                  'notEqual',
                  'greaterThan',
                  'lessThan',
                  'greaterThanOrEqual',
                  'lessThanOrEqual'
                ])
                let operator: SpreadsheetDataValidationOperator | undefined
                const needsOperator =
                  dvType === 'whole' ||
                  dvType === 'decimal' ||
                  dvType === 'date' ||
                  dvType === 'time' ||
                  dvType === 'textLength'
                if (needsOperator) {
                  if (rawOp.operator !== undefined) {
                    if (typeof rawOp.operator !== 'string' || !validOps.has(rawOp.operator)) {
                      throw new Error(`${tag} (setDataValidation): invalid operator "${String(rawOp.operator)}".`)
                    }
                    operator = rawOp.operator as SpreadsheetDataValidationOperator
                  } else {
                    operator = 'between'
                  }
                }

                let formula1: string | undefined
                let formula2: string | undefined
                if (dvType === 'list' && Array.isArray(rawOp.values)) {
                  const listItems = rawOp.values.map((v) => String(v))
                  if (listItems.length === 0) {
                    throw new Error(`${tag} (setDataValidation): "values" array must not be empty.`)
                  }
                  const commaItem = listItems.find((v) => v.includes(','))
                  if (commaItem !== undefined) {
                    throw new Error(
                      `${tag} (setDataValidation): literal list item "${commaItem}" contains a comma; Excel CSV lists split on commas. Put these values in cells and pass formula1 as a range reference (e.g. "=Lists!$A$1:$A$5") instead.`
                    )
                  }
                  formula1 = encodeLiteralListFormula(listItems)
                } else if (typeof rawOp.formula1 === 'string' && rawOp.formula1.trim()) {
                  const rawF1 = rawOp.formula1.trim()
                  if (dvType === 'list') {
                    if (rawF1.startsWith('=')) {
                      formula1 = rawF1.slice(1).trim()
                    } else if (isLiteralListFormula(rawF1)) {
                      formula1 = rawF1
                    } else if (/[!:()]/.test(rawF1)) {
                      formula1 = rawF1
                    } else {
                      const items = rawF1
                        .split(',')
                        .map((s) => s.trim())
                        .filter((s) => s.length > 0)
                      formula1 = encodeLiteralListFormula(items)
                    }
                  } else {
                    formula1 = rawF1.startsWith('=') ? rawF1.slice(1).trim() : rawF1
                  }
                }

                if (typeof rawOp.formula2 === 'string' && rawOp.formula2.trim()) {
                  const rawF2 = rawOp.formula2.trim()
                  formula2 = rawF2.startsWith('=') ? rawF2.slice(1).trim() : rawF2
                }

                const validErrStyles: ReadonlySet<string> = new Set(['stop', 'warning', 'information'])
                const errorStyle: SpreadsheetDataValidationErrorStyle =
                  typeof rawOp.errorStyle === 'string' && validErrStyles.has(rawOp.errorStyle)
                    ? (rawOp.errorStyle as SpreadsheetDataValidationErrorStyle)
                    : 'stop'

                const ruleInput: Omit<SpreadsheetDataValidationRule, 'ranges'> = {
                  type: dvType,
                  allowBlank: rawOp.allowBlank !== undefined ? Boolean(rawOp.allowBlank) : true,
                  ...(operator ? { operator } : {}),
                  ...(formula1 !== undefined ? { formula1 } : {}),
                  ...(formula2 !== undefined ? { formula2 } : {}),
                  ...(dvType === 'list'
                    ? { showDropDown: rawOp.showDropDown !== undefined ? Boolean(rawOp.showDropDown) : true }
                    : {}),
                  ...(rawOp.showInputMessage ? { showInputMessage: true } : {}),
                  ...(typeof rawOp.promptTitle === 'string' && rawOp.promptTitle
                    ? { promptTitle: rawOp.promptTitle }
                    : {}),
                  ...(typeof rawOp.prompt === 'string' && rawOp.prompt ? { prompt: rawOp.prompt } : {}),
                  showErrorMessage:
                    rawOp.showErrorMessage !== undefined ? Boolean(rawOp.showErrorMessage) : true,
                  errorStyle,
                  ...(typeof rawOp.errorTitle === 'string' && rawOp.errorTitle
                    ? { errorTitle: rawOp.errorTitle }
                    : {}),
                  ...(typeof rawOp.error === 'string' && rawOp.error ? { error: rawOp.error } : {})
                }

                wb = setDataValidation(wb, sIdx, parsedRanges, ruleInput)
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`setDataValidation(${formatSqref(parsedRanges)}, ${dvType})`)
                break
              }

              case 'clearDataValidation': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const rawRanges: string[] = []
                if (typeof rawOp.range === 'string' && rawOp.range.trim()) {
                  rawRanges.push(rawOp.range.trim())
                }
                if (Array.isArray(rawOp.ranges)) {
                  for (const item of rawOp.ranges) {
                    if (typeof item === 'string' && item.trim()) rawRanges.push(item.trim())
                  }
                }
                if (rawRanges.length === 0) {
                  wb = clearDataValidation(wb, sIdx)
                  opSummaries.push('clearDataValidation(all)')
                } else {
                  const parsedRanges: CellRange[] = []
                  for (const token of rawRanges) {
                    const list = parseSqref(token)
                    if (list.length === 0) {
                      throw new Error(`${tag} (clearDataValidation): invalid A1/sqref range "${token}".`)
                    }
                    parsedRanges.push(...list)
                  }
                  wb = clearDataValidation(wb, sIdx, parsedRanges)
                  opSummaries.push(`clearDataValidation(${formatSqref(parsedRanges)})`)
                }
                touchedSheetIndices.add(sIdx)
                break
              }

              case 'addConditionalFormat': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const ranges = parseCfRangesInput(rawOp.range, rawOp.ranges, `${tag} (addConditionalFormat)`)
                if (ranges.length === 0) {
                  throw new Error(`${tag} (addConditionalFormat): "range" (or "ranges") is required.`)
                }
                const ruleType = parseCfRuleTypeInput(rawOp.type, `${tag} (addConditionalFormat)`)
                const parsedFields = parseCfRuleFieldsInput(
                  ruleType,
                  rawOp,
                  `${tag} (addConditionalFormat)`,
                  true
                )
                const beforeIds = new Set((wb.sheets[sIdx]?.conditionalFormats ?? []).map((r) => r.id))
                wb = addConditionalFormat(wb, sIdx, {
                  ranges,
                  type: ruleType,
                  ...parsedFields
                })
                const created = (wb.sheets[sIdx]?.conditionalFormats ?? []).find((r) => !beforeIds.has(r.id))
                touchedSheetIndices.add(sIdx)
                opSummaries.push(
                  `addConditionalFormat(${created?.id ?? ruleType} on ${formatSqref(ranges)})`
                )
                break
              }

              case 'updateConditionalFormat': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const ruleId = typeof rawOp.id === 'string' ? rawOp.id.trim() : ''
                if (!ruleId) {
                  throw new Error(`${tag} (updateConditionalFormat): "id" is required.`)
                }
                const existing = wb.sheets[sIdx]?.conditionalFormats?.find((r) => r.id === ruleId)
                if (!existing) {
                  throw new Error(
                    `${tag} (updateConditionalFormat): conditional format rule "${ruleId}" not found on sheet "${wb.sheets[sIdx]?.name ?? sIdx}".`
                  )
                }
                const nextType =
                  rawOp.type !== undefined
                    ? parseCfRuleTypeInput(rawOp.type, `${tag} (updateConditionalFormat)`)
                    : existing.type
                const parsedRanges =
                  rawOp.range !== undefined || rawOp.ranges !== undefined
                    ? parseCfRangesInput(rawOp.range, rawOp.ranges, `${tag} (updateConditionalFormat)`)
                    : undefined
                const parsedFields = parseCfRuleFieldsInput(
                  nextType,
                  rawOp,
                  `${tag} (updateConditionalFormat)`,
                  false,
                  nextType === existing.type ? existing.style : undefined
                )
                const mergedPreview = {
                  ...(nextType === existing.type ? existing : {}),
                  ...parsedFields,
                  type: nextType
                }
                validateMergedCfRule(mergedPreview, `${tag} (updateConditionalFormat)`)
                wb = updateConditionalFormat(wb, sIdx, ruleId, {
                  ...(parsedRanges && parsedRanges.length > 0 ? { ranges: parsedRanges } : {}),
                  ...(rawOp.type !== undefined ? { type: nextType } : {}),
                  ...parsedFields
                })
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`updateConditionalFormat(${ruleId})`)
                break
              }

              case 'deleteConditionalFormat': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const ruleId = typeof rawOp.id === 'string' ? rawOp.id.trim() : ''
                if (!ruleId) {
                  throw new Error(`${tag} (deleteConditionalFormat): "id" is required.`)
                }
                const exists = wb.sheets[sIdx]?.conditionalFormats?.some((r) => r.id === ruleId)
                if (!exists) {
                  throw new Error(
                    `${tag} (deleteConditionalFormat): conditional format rule "${ruleId}" not found.`
                  )
                }
                wb = deleteConditionalFormat(wb, sIdx, ruleId)
                touchedSheetIndices.add(sIdx)
                opSummaries.push(`deleteConditionalFormat(${ruleId})`)
                break
              }

              case 'clearConditionalFormat': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                if (typeof rawOp.range === 'string' && rawOp.range.trim()) {
                  const list = parseSqref(rawOp.range.trim())
                  if (list.length === 0) {
                    throw new Error(
                      `${tag} (clearConditionalFormat): invalid A1/sqref range "${rawOp.range}".`
                    )
                  }
                  for (const r of list) {
                    wb = clearConditionalFormats(wb, sIdx, r)
                  }
                  opSummaries.push(`clearConditionalFormat(${formatSqref(list)})`)
                } else {
                  wb = clearConditionalFormats(wb, sIdx)
                  opSummaries.push('clearConditionalFormat(all)')
                }
                touchedSheetIndices.add(sIdx)
                break
              }

              case 'setFreezePane': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const rows =
                  rawOp.rows !== undefined ? Math.max(0, Math.floor(Number(rawOp.rows))) : 0
                const cols =
                  rawOp.cols !== undefined ? Math.max(0, Math.floor(Number(rawOp.cols))) : 0
                if (!Number.isFinite(rows) || !Number.isFinite(cols)) {
                  throw new Error(`${tag} (setFreezePane): "rows" and "cols" must be non-negative integers.`)
                }
                wb = setFreezePane(wb, sIdx, rows > 0 || cols > 0 ? { rows, cols } : null)
                touchedSheetIndices.add(sIdx)
                opSummaries.push(
                  rows > 0 || cols > 0 ? `setFreezePane(${rows}x${cols})` : 'setFreezePane(unfreeze)'
                )
                break
              }

              case 'hideCols':
              case 'unhideCols': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const parseColList = (rawList: unknown): number[] => {
                  if (!Array.isArray(rawList) || rawList.length === 0) {
                    throw new Error(`${tag} (${op}): "cols" must be a non-empty array of column letters/numbers/ranges.`)
                  }
                  const out: number[] = []
                  for (const item of rawList) {
                    if (typeof item === 'string' && item.includes(':')) {
                      const [a, b] = item.split(':')
                      const c1 = parseColumnSelector(a, `${tag}.cols`)
                      const c2 = parseColumnSelector(b, `${tag}.cols`)
                      const lo = Math.min(c1, c2)
                      const hi = Math.max(c1, c2)
                      if (hi - lo > 1024) {
                        throw new Error(`${tag} (${op}): column range "${item}" exceeds 1024 columns.`)
                      }
                      for (let c = lo; c <= hi; c++) out.push(c)
                    } else {
                      out.push(parseColumnSelector(item, `${tag}.cols`))
                    }
                  }
                  return out
                }

                if (op === 'hideCols') {
                  const colIndices = parseColList(rawOp.cols)
                  const prevHidden = new Set(wb.sheets[sIdx]?.hiddenCols ?? [])
                  const hasNewVisibleCol = colIndices.some((c) => !prevHidden.has(c))
                  const nextWb = hideCols(wb, sIdx, colIndices)
                  if (hasNewVisibleCol && nextWb === wb) {
                    throw new Error(
                      `${tag} (hideCols): cannot hide all columns on a sheet (at least one column must remain visible).`
                    )
                  }
                  wb = nextWb
                  opSummaries.push(`hideCols(${colIndices.length})`)
                } else if (rawOp.cols === undefined) {
                  wb = unhideCols(wb, sIdx)
                  opSummaries.push('unhideCols(all)')
                } else {
                  const colIndices = parseColList(rawOp.cols)
                  wb = unhideCols(wb, sIdx, colIndices)
                  opSummaries.push(`unhideCols(${colIndices.length})`)
                }
                touchedSheetIndices.add(sIdx)
                break
              }

              case 'hideRows':
              case 'unhideRows': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const parseRowList = (rawList: unknown): number[] => {
                  if (!Array.isArray(rawList) || rawList.length === 0) {
                    throw new Error(`${tag} (${op}): "rows" must be a non-empty array of 1-based row numbers or ranges.`)
                  }
                  const out: number[] = []
                  for (const item of rawList) {
                    if (typeof item === 'string' && item.includes(':')) {
                      const [a, b] = item.split(':')
                      const r1 = parseOneBasedRow(a, `${tag}.rows`)
                      const r2 = parseOneBasedRow(b, `${tag}.rows`)
                      const lo = Math.min(r1, r2)
                      const hi = Math.max(r1, r2)
                      if (hi - lo > 10_000) {
                        throw new Error(`${tag} (${op}): row range "${item}" exceeds 10,000 rows.`)
                      }
                      for (let r = lo; r <= hi; r++) out.push(r)
                    } else {
                      out.push(parseOneBasedRow(item, `${tag}.rows`))
                    }
                  }
                  return out
                }

                if (op === 'hideRows') {
                  const rowIndices = parseRowList(rawOp.rows)
                  const prevHidden = new Set(wb.sheets[sIdx]?.hiddenRows ?? [])
                  const hasNewVisibleRow = rowIndices.some((r) => !prevHidden.has(r))
                  const nextWb = hideRows(wb, sIdx, rowIndices)
                  if (hasNewVisibleRow && nextWb === wb) {
                    throw new Error(
                      `${tag} (hideRows): cannot hide all rows on a sheet (at least one row must remain visible).`
                    )
                  }
                  wb = nextWb
                  opSummaries.push(`hideRows(${rowIndices.length})`)
                } else if (rawOp.rows === undefined) {
                  wb = unhideRows(wb, sIdx)
                  opSummaries.push('unhideRows(all)')
                } else {
                  const rowIndices = parseRowList(rawOp.rows)
                  wb = unhideRows(wb, sIdx, rowIndices)
                  opSummaries.push(`unhideRows(${rowIndices.length})`)
                }
                touchedSheetIndices.add(sIdx)
                break
              }

              case 'defineName': {
                const name = typeof rawOp.name === 'string' ? rawOp.name.trim() : ''
                if (!name) throw new Error(`${tag}: defineName requires a non-empty "name".`)
                if (typeof rawOp.formula !== 'string' || !rawOp.formula.trim()) {
                  throw new Error(`${tag}: defineName requires a non-empty "formula".`)
                }
                const scopeRaw = rawOp.scope
                if (scopeRaw !== undefined && scopeRaw !== 'workbook' && scopeRaw !== 'sheet') {
                  throw new Error(`${tag}: scope must be "workbook" or "sheet".`)
                }
                if (scopeRaw === 'workbook' && rawOp.sheet !== undefined) {
                  throw new Error(`${tag}: cannot specify "sheet" when scope is "workbook".`)
                }
                let localSheetId: number | undefined
                if (scopeRaw === 'sheet' || (scopeRaw === undefined && rawOp.sheet !== undefined)) {
                  localSheetId = getTargetSheetIdx(rawOp.sheet)
                }
                if (rawOp.overwrite !== undefined && typeof rawOp.overwrite !== 'boolean') {
                  throw new Error(`${tag}: overwrite must be a boolean.`)
                }
                if (rawOp.comment !== undefined && rawOp.comment !== null && typeof rawOp.comment !== 'string') {
                  throw new Error(`${tag}: comment must be a string.`)
                }
                wb = defineName(
                  wb,
                  {
                    name,
                    formula: rawOp.formula,
                    ...(localSheetId !== undefined ? { localSheetId } : {}),
                    ...(typeof rawOp.comment === 'string' ? { comment: rawOp.comment } : {}),
                    overwrite: rawOp.overwrite === true
                  },
                  { recalculate: false }
                )
                formulasDirty = true
                opSummaries.push(`defineName(${name})`)
                break
              }

              case 'updateDefinedName': {
                const name = typeof rawOp.name === 'string' ? rawOp.name.trim() : ''
                if (!name) throw new Error(`${tag}: updateDefinedName requires a non-empty "name".`)
                const scopeRaw = rawOp.scope
                if (scopeRaw !== undefined && scopeRaw !== 'workbook' && scopeRaw !== 'sheet') {
                  throw new Error(`${tag}: scope must be "workbook" or "sheet".`)
                }
                if (scopeRaw === 'workbook' && rawOp.sheet !== undefined) {
                  throw new Error(`${tag}: cannot specify "sheet" when scope is "workbook".`)
                }
                let targetLocalSheetId: number | undefined
                if (scopeRaw === 'sheet' || (scopeRaw === undefined && rawOp.sheet !== undefined)) {
                  targetLocalSheetId = getTargetSheetIdx(rawOp.sheet)
                } else if (scopeRaw === undefined) {
                  const candidateSheet = getTargetSheetIdx(undefined)
                  if (findDefinedName(wb, name, candidateSheet)) {
                    targetLocalSheetId = candidateSheet
                  } else {
                    targetLocalSheetId = undefined
                  }
                }

                const newScopeRaw = rawOp.newScope
                if (
                  newScopeRaw !== undefined &&
                  newScopeRaw !== 'workbook' &&
                  newScopeRaw !== 'sheet'
                ) {
                  throw new Error(`${tag}: newScope must be "workbook" or "sheet".`)
                }
                if (newScopeRaw === 'workbook' && rawOp.newSheet !== undefined) {
                  throw new Error(`${tag}: cannot specify "newSheet" when newScope is "workbook".`)
                }
                let nextLocalSheetId: number | null | undefined
                if (newScopeRaw === 'workbook') {
                  nextLocalSheetId = null
                } else if (newScopeRaw === 'sheet') {
                  nextLocalSheetId = getTargetSheetIdx(rawOp.newSheet ?? rawOp.sheet)
                } else if (rawOp.newSheet !== undefined) {
                  nextLocalSheetId = getTargetSheetIdx(rawOp.newSheet)
                }

                if (rawOp.newName !== undefined && typeof rawOp.newName !== 'string') {
                  throw new Error(`${tag}: newName must be a string.`)
                }
                if (rawOp.formula !== undefined && typeof rawOp.formula !== 'string') {
                  throw new Error(`${tag}: formula must be a string.`)
                }
                if (
                  rawOp.comment !== undefined &&
                  rawOp.comment !== null &&
                  typeof rawOp.comment !== 'string'
                ) {
                  throw new Error(`${tag}: comment must be a string or null.`)
                }

                wb = updateDefinedName(
                  wb,
                  { name, localSheetId: targetLocalSheetId },
                  {
                    ...(rawOp.newName !== undefined ? { name: rawOp.newName } : {}),
                    ...(rawOp.formula !== undefined ? { formula: rawOp.formula } : {}),
                    ...(nextLocalSheetId !== undefined ? { localSheetId: nextLocalSheetId } : {}),
                    ...(rawOp.comment !== undefined ? { comment: rawOp.comment as string | null } : {})
                  },
                  { recalculate: false }
                )
                formulasDirty = true
                opSummaries.push(`updateDefinedName(${name})`)
                break
              }

              case 'deleteDefinedName': {
                const name = typeof rawOp.name === 'string' ? rawOp.name.trim() : ''
                if (!name) throw new Error(`${tag}: deleteDefinedName requires a non-empty "name".`)
                const scopeRaw = rawOp.scope
                if (scopeRaw !== undefined && scopeRaw !== 'workbook' && scopeRaw !== 'sheet') {
                  throw new Error(`${tag}: scope must be "workbook" or "sheet".`)
                }
                if (scopeRaw === 'workbook' && rawOp.sheet !== undefined) {
                  throw new Error(`${tag}: cannot specify "sheet" when scope is "workbook".`)
                }
                let targetLocalSheetId: number | undefined
                if (scopeRaw === 'sheet' || (scopeRaw === undefined && rawOp.sheet !== undefined)) {
                  targetLocalSheetId = getTargetSheetIdx(rawOp.sheet)
                }
                wb = deleteDefinedName(wb, name, targetLocalSheetId, { recalculate: false })
                formulasDirty = true
                opSummaries.push(`deleteDefinedName(${name})`)
                break
              }

              case 'createTable': {
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const rangeStr = typeof rawOp.range === 'string' ? rawOp.range.trim() : ''
                const parsedRange = rangeStr ? parseRangeRef(rangeStr) : null
                if (!parsedRange) {
                  throw new Error(`${tag} (createTable): requires a valid A1 "range" (e.g. "A1:D10").`)
                }
                const stylePatch = parseTableStylePatch(rawOp)
                const headerRowCount: 0 | 1 | undefined =
                  typeof rawOp.headerRow === 'boolean' ? (rawOp.headerRow ? 1 : 0) : undefined
                const prevCount = (wb.sheets[sIdx]?.tables ?? []).length
                wb = createTable(
                  wb,
                  sIdx,
                  {
                    range: parsedRange,
                    ...(typeof rawOp.name === 'string' && rawOp.name.trim()
                      ? { name: rawOp.name.trim() }
                      : {}),
                    ...(typeof rawOp.hasHeaders === 'boolean'
                      ? { hasHeaders: rawOp.hasHeaders }
                      : {}),
                    ...(headerRowCount !== undefined ? { headerRowCount } : {}),
                    ...(typeof rawOp.totalsRow === 'boolean'
                      ? { totalsRow: rawOp.totalsRow }
                      : {}),
                    ...(typeof rawOp.showFilterButton === 'boolean'
                      ? { showFilterButton: rawOp.showFilterButton }
                      : {}),
                    ...(Object.keys(stylePatch).length > 0 ? { style: stylePatch } : {})
                  },
                  { recalculate: false }
                )
                const createdTable = wb.sheets[sIdx]?.tables?.[prevCount]
                if (createdTable && isRecord(rawOp.columnTotals)) {
                  wb = applyTableColumnTotalsPatch(
                    wb,
                    sIdx,
                    createdTable.id,
                    rawOp.columnTotals,
                    `${tag} (createTable)`
                  )
                }
                formulasDirty = true
                opSummaries.push(`createTable(${createdTable?.displayName ?? rawOp.name ?? rangeStr})`)
                break
              }

              case 'updateTable': {
                const rawTarget = rawOp.table ?? rawOp.name
                if (
                  (typeof rawTarget !== 'string' || !rawTarget.trim()) &&
                  typeof rawTarget !== 'number'
                ) {
                  throw new Error(`${tag} (updateTable): requires "table" name or ID.`)
                }
                let sIdx: number
                let tableId: number
                if (typeof rawTarget === 'string') {
                  const found = findTableByName(wb, rawTarget.trim())
                  if (!found) {
                    throw new Error(`${tag} (updateTable): table "${rawTarget.trim()}" not found.`)
                  }
                  sIdx = found.sheetIndex
                  tableId = found.table.id
                } else {
                  sIdx = getTargetSheetIdx(rawOp.sheet)
                  tableId = rawTarget
                }

                const stylePatch = parseTableStylePatch(rawOp)
                const parsedRange =
                  typeof rawOp.range === 'string' && rawOp.range.trim()
                    ? parseRangeRef(rawOp.range.trim())
                    : undefined
                if (rawOp.range !== undefined && !parsedRange) {
                  throw new Error(`${tag} (updateTable): invalid A1 "range".`)
                }
                const nextName =
                  typeof rawOp.newName === 'string' && rawOp.newName.trim()
                    ? rawOp.newName.trim()
                    : rawOp.table !== undefined && typeof rawOp.name === 'string' && rawOp.name.trim()
                      ? rawOp.name.trim()
                      : undefined

                wb = updateTable(
                  wb,
                  sIdx,
                  tableId,
                  {
                    ...(nextName !== undefined ? { name: nextName } : {}),
                    ...(parsedRange ? { range: parsedRange } : {}),
                    ...(typeof rawOp.headerRow === 'boolean'
                      ? { headerRowCount: rawOp.headerRow ? 1 : 0 }
                      : {}),
                    ...(typeof rawOp.totalsRow === 'boolean'
                      ? { totalsRowCount: rawOp.totalsRow ? 1 : 0 }
                      : {}),
                    ...(typeof rawOp.showFilterButton === 'boolean'
                      ? { showFilterButton: rawOp.showFilterButton }
                      : {}),
                    ...(Object.keys(stylePatch).length > 0 ? { style: stylePatch } : {})
                  },
                  { recalculate: false }
                )

                if (isRecord(rawOp.columnTotals)) {
                  wb = applyTableColumnTotalsPatch(
                    wb,
                    sIdx,
                    tableId,
                    rawOp.columnTotals,
                    `${tag} (updateTable)`
                  )
                }
                const updatedTbl = wb.sheets[sIdx]?.tables?.find((t) => t.id === tableId)
                formulasDirty = true
                opSummaries.push(`updateTable(${updatedTbl?.displayName ?? String(rawTarget)})`)
                break
              }

              case 'convertTableToRange': {
                const rawTarget = rawOp.table ?? rawOp.name
                if (
                  (typeof rawTarget !== 'string' || !rawTarget.trim()) &&
                  typeof rawTarget !== 'number'
                ) {
                  throw new Error(`${tag} (convertTableToRange): requires "table" name or ID.`)
                }
                let sIdx: number
                let tableId: number | string = typeof rawTarget === 'string' ? rawTarget.trim() : rawTarget
                if (typeof rawTarget === 'string') {
                  const found = findTableByName(wb, rawTarget.trim())
                  if (!found) {
                    throw new Error(
                      `${tag} (convertTableToRange): table "${rawTarget.trim()}" not found.`
                    )
                  }
                  sIdx = found.sheetIndex
                  tableId = found.table.id
                } else {
                  sIdx = getTargetSheetIdx(rawOp.sheet)
                }
                wb = convertTableToRange(wb, sIdx, tableId, { recalculate: false })
                formulasDirty = true
                opSummaries.push(`convertTableToRange(${String(rawTarget)})`)
                break
              }

              case 'deleteTable': {
                const rawTarget = rawOp.table ?? rawOp.name
                if (
                  (typeof rawTarget !== 'string' || !rawTarget.trim()) &&
                  typeof rawTarget !== 'number'
                ) {
                  throw new Error(`${tag} (deleteTable): requires "table" name or ID.`)
                }
                let sIdx: number
                let tableId: number | string = typeof rawTarget === 'string' ? rawTarget.trim() : rawTarget
                if (typeof rawTarget === 'string') {
                  const found = findTableByName(wb, rawTarget.trim())
                  if (!found) {
                    throw new Error(`${tag} (deleteTable): table "${rawTarget.trim()}" not found.`)
                  }
                  sIdx = found.sheetIndex
                  tableId = found.table.id
                } else {
                  sIdx = getTargetSheetIdx(rawOp.sheet)
                }
                wb = deleteTable(wb, sIdx, tableId, {
                  recalculate: false,
                  clearCells: rawOp.clearCells === true
                })
                formulasDirty = true
                opSummaries.push(`deleteTable(${String(rawTarget)})`)
                break
              }

              case 'addChart': {
                flushRecalc()
                const sIdx = getTargetSheetIdx(rawOp.sheet)
                const rawChartType = (rawOp.chartType ?? rawOp.type) as string | undefined
                if (!rawChartType || !VALID_CHART_TYPES.has(rawChartType as SpreadsheetChartType)) {
                  throw new Error(
                    `${tag} (addChart): requires valid chartType/type (${[...VALID_CHART_TYPES].join(', ')}).`
                  )
                }
                const parsedDataRange =
                  typeof rawOp.dataRange === 'string' && rawOp.dataRange.trim()
                    ? parseRangeRef(rawOp.dataRange.trim())
                    : rawOp.range !== undefined && typeof rawOp.range === 'string' && rawOp.range.trim()
                      ? parseRangeRef(rawOp.range.trim())
                      : undefined
                if (rawOp.dataRange !== undefined && !parsedDataRange) {
                  throw new Error(`${tag} (addChart): invalid A1 "dataRange".`)
                }
                const parsedSeries =
                  rawOp.series !== undefined
                    ? parseChartSeriesInput(rawOp.series, `${tag} (addChart)`)
                    : undefined
                if (!parsedDataRange && (!parsedSeries || parsedSeries.length === 0)) {
                  throw new Error(`${tag} (addChart): requires "dataRange" or non-empty "series".`)
                }
                const anchor =
                  typeof rawOp.anchorRange === 'string' && rawOp.anchorRange.trim()
                    ? parseChartAnchorRange(rawOp.anchorRange)
                    : undefined
                if (rawOp.anchorRange !== undefined && !anchor) {
                  throw new Error(`${tag} (addChart): invalid A1 "anchorRange".`)
                }
                const grouping = rawOp.grouping as SpreadsheetChartGrouping | undefined
                if (grouping !== undefined && !VALID_CHART_GROUPINGS.has(grouping)) {
                  throw new Error(`${tag} (addChart): invalid "grouping" "${String(grouping)}".`)
                }
                const legendPosition = rawOp.legendPosition as
                  | SpreadsheetChartLegendPosition
                  | undefined
                if (legendPosition !== undefined && !VALID_LEGEND_POSITIONS.has(legendPosition)) {
                  throw new Error(
                    `${tag} (addChart): invalid "legendPosition" "${String(legendPosition)}".`
                  )
                }

                const prevLen = (wb.sheets[sIdx]?.charts ?? []).length
                wb = addChart(wb, sIdx, {
                  type: rawChartType as SpreadsheetChartType,
                  ...(grouping ? { grouping } : {}),
                  ...(typeof rawOp.title === 'string' ? { title: rawOp.title } : {}),
                  ...(parsedDataRange ? { dataRange: parsedDataRange } : {}),
                  ...(typeof rawOp.seriesInRows === 'boolean'
                    ? { seriesInRows: rawOp.seriesInRows }
                    : {}),
                  ...(parsedSeries ? { series: parsedSeries } : {}),
                  ...(anchor ? { anchor } : {}),
                  ...(legendPosition ? { legendPosition } : {}),
                  ...(typeof rawOp.xAxisTitle === 'string' ? { xAxisTitle: rawOp.xAxisTitle } : {}),
                  ...(typeof rawOp.yAxisTitle === 'string' ? { yAxisTitle: rawOp.yAxisTitle } : {}),
                  ...(typeof rawOp.showGridlines === 'boolean'
                    ? { showGridlines: rawOp.showGridlines }
                    : {}),
                  ...(typeof rawOp.showDataLabels === 'boolean'
                    ? { showDataLabels: rawOp.showDataLabels }
                    : {}),
                  ...(typeof rawOp.plotVisibleOnly === 'boolean'
                    ? { plotVisibleOnly: rawOp.plotVisibleOnly }
                    : {})
                })
                const createdCh = wb.sheets[sIdx]?.charts?.[prevLen]
                opSummaries.push(`addChart(${createdCh?.id ?? rawChartType})`)
                break
              }

              case 'updateChart': {
                flushRecalc()
                const targetSheetIdx = getTargetSheetIdx(rawOp.sheet)
                const found = findChartTarget(wb, targetSheetIdx, rawOp, `${tag} (updateChart)`)
                const rawChartType = (rawOp.chartType ?? rawOp.type) as string | undefined
                if (
                  rawChartType !== undefined &&
                  !VALID_CHART_TYPES.has(rawChartType as SpreadsheetChartType)
                ) {
                  throw new Error(`${tag} (updateChart): invalid chartType "${rawChartType}".`)
                }
                const grouping = rawOp.grouping as SpreadsheetChartGrouping | undefined
                if (grouping !== undefined && !VALID_CHART_GROUPINGS.has(grouping)) {
                  throw new Error(`${tag} (updateChart): invalid "grouping" "${String(grouping)}".`)
                }
                const legendPosition = rawOp.legendPosition as
                  | SpreadsheetChartLegendPosition
                  | undefined
                if (legendPosition !== undefined && !VALID_LEGEND_POSITIONS.has(legendPosition)) {
                  throw new Error(
                    `${tag} (updateChart): invalid "legendPosition" "${String(legendPosition)}".`
                  )
                }
                const anchor =
                  typeof rawOp.anchorRange === 'string' && rawOp.anchorRange.trim()
                    ? parseChartAnchorRange(rawOp.anchorRange)
                    : undefined
                if (rawOp.anchorRange !== undefined && !anchor) {
                  throw new Error(`${tag} (updateChart): invalid A1 "anchorRange".`)
                }
                const parsedSeries =
                  rawOp.series !== undefined
                    ? parseChartSeriesInput(rawOp.series, `${tag} (updateChart)`).map((s, idx) => ({
                        ...s,
                        id: s.id ?? `s-${idx + 1}`
                      }))
                    : undefined
                const nextTitle =
                  typeof rawOp.newTitle === 'string'
                    ? rawOp.newTitle
                    : rawOp.chartId !== undefined && typeof rawOp.title === 'string'
                      ? rawOp.title
                      : undefined

                wb = updateChart(wb, found.sheetIndex, found.chart.id, {
                  ...(rawChartType !== undefined
                    ? { type: rawChartType as SpreadsheetChartType }
                    : {}),
                  ...(grouping !== undefined ? { grouping } : {}),
                  ...(nextTitle !== undefined ? { title: nextTitle } : {}),
                  ...(parsedSeries !== undefined ? { series: parsedSeries } : {}),
                  ...(anchor ? { anchor } : {}),
                  ...(legendPosition !== undefined ? { legendPosition } : {}),
                  ...(typeof rawOp.xAxisTitle === 'string' ? { xAxisTitle: rawOp.xAxisTitle } : {}),
                  ...(typeof rawOp.yAxisTitle === 'string' ? { yAxisTitle: rawOp.yAxisTitle } : {}),
                  ...(typeof rawOp.showGridlines === 'boolean'
                    ? { showGridlines: rawOp.showGridlines }
                    : {}),
                  ...(typeof rawOp.showDataLabels === 'boolean'
                    ? { showDataLabels: rawOp.showDataLabels }
                    : {}),
                  ...(typeof rawOp.plotVisibleOnly === 'boolean'
                    ? { plotVisibleOnly: rawOp.plotVisibleOnly }
                    : {})
                })
                opSummaries.push(`updateChart(${found.chart.id})`)
                break
              }

              case 'deleteChart': {
                const targetSheetIdx = getTargetSheetIdx(rawOp.sheet)
                const found = findChartTarget(wb, targetSheetIdx, rawOp, `${tag} (deleteChart)`)
                wb = deleteChart(wb, found.sheetIndex, found.chart.id)
                opSummaries.push(`deleteChart(${found.chart.id})`)
                break
              }

              default:
                throw new Error(`${tag}: unknown operation "${op}".`)
            }
          }

          if (formulasDirty || !hasRecalculated) {
            wb = recalculateWorkbook(wb)
          }

          // Data Validation check (strict abort vs non-blocking warnings)
          const strictViolations: string[] = []
          const validationWarnings: string[] = []
          const warnedKeySet = new Set<string>()

          for (let sIdx = 0; sIdx < wb.sheets.length; sIdx++) {
            const sheet = wb.sheets[sIdx]!
            const tracked = trackedWrittenCells[sIdx]
            if (tracked && tracked.size > 0) {
              for (const coordKey of tracked) {
                const [rStr, cStr] = coordKey.split(':')
                const r = Number(rStr)
                const c = Number(cStr)
                const rule = getCellDataValidation(sheet, r, c)
                if (!rule || rule.type === 'any') continue
                const addr = formatCellRef(r, c)
                const cell = sheet.cells[addr]
                const res = validateCellValue(wb, sIdx, r, c, cell?.value, cell?.display)
                if (!res.valid) {
                  const msg = `- \`${sheet.name}!${addr}\`: ${res.errorMessage ?? res.defaultMessage ?? 'Invalid value'}`
                  if (
                    strictValidation &&
                    rule.showErrorMessage !== false &&
                    (rule.errorStyle ?? 'stop') === 'stop'
                  ) {
                    strictViolations.push(msg)
                  }
                  const dedup = `${sIdx}:${addr}`
                  if (!warnedKeySet.has(dedup)) {
                    warnedKeySet.add(dedup)
                    validationWarnings.push(msg)
                  }
                }
              }
            }
          }

          if (strictValidation && strictViolations.length > 0) {
            return errorResult(
              `Strict data validation failed (${strictViolations.length} violation${strictViolations.length === 1 ? '' : 's'}); no file was written:\n${strictViolations.slice(0, 20).join('\n')}`,
              { strictValidationFailed: true, violationCount: strictViolations.length }
            )
          }

          const scanSheetsForWarnings =
            touchedSheetIndices.size > 0
              ? [...touchedSheetIndices]
              : wb.sheets.map((_, idx) => idx)
          for (const sIdx of scanSheetsForWarnings) {
            const sheet = wb.sheets[sIdx]
            if (!sheet) continue
            for (const entry of findInvalidCells(wb, sIdx)) {
              const dedup = `${sIdx}:${entry.address}`
              if (!warnedKeySet.has(dedup)) {
                warnedKeySet.add(dedup)
                validationWarnings.push(`- \`${sheet.name}!${entry.address}\`: ${entry.message}`)
              }
            }
          }

          // Collect recalculated results for touched formulas and scan touched sheets for formula errors.
          const formulaResults: string[] = []
          for (const key of touchedFormulaCoords) {
            const [sIdxStr, addr] = key.split(':')
            const sIdx = Number(sIdxStr)
            const sheet = wb.sheets[sIdx]
            const cell = sheet?.cells[addr!]
            if (!sheet || !cell?.formula) continue
            const disp = getDisplayText(cell)
            formulaResults.push(`- \`${sheet.name}!${addr}\`: ${disp} (\`${cell.formula}\`)`)
          }

          const formulaErrors: string[] = []
          const scanSheets =
            touchedSheetIndices.size > 0
              ? [...touchedSheetIndices]
              : wb.sheets.map((_, idx) => idx)
          for (const sIdx of scanSheets) {
            const sheet = wb.sheets[sIdx]
            if (!sheet) continue
            for (const [addr, cell] of Object.entries(sheet.cells)) {
              if (
                cell.formula &&
                typeof cell.value === 'string' &&
                EXCEL_ERROR_RE.test(cell.value)
              ) {
                formulaErrors.push(`- \`${sheet.name}!${addr}\`: **${cell.value}** (\`${cell.formula}\`)`)
              }
            }
          }

          let nextHash = initialHash
          if (!dryRun) {
            const writeRes = await writeOfficeSpreadsheet(
              resolved.projectPath,
              resolved.relPath,
              wb,
              params.expectedHash ?? null
            )
            if (writeRes.status === 'conflict') {
              return errorResult(
                `Conflict while writing "${resolved.relPath}" (disk hash ${writeRes.diskHash}). Re-read with excel_read first.`,
                { conflict: true, diskHash: writeRes.diskHash }
              )
            }
            nextHash = writeRes.hash
          }

          const activeIdx = Math.min(
            Math.max(0, wb.activeSheetIndex ?? 0),
            Math.max(0, wb.sheets.length - 1)
          )
          if (!dryRun && explicitSetActiveSheet && wb.sheets[activeIdx]) {
            const targetSheetName = wb.sheets[activeIdx]!.name
            setLiveSpreadsheetView(resolved.projectPath, resolved.relPath, {
              sheetIndex: activeIdx,
              sheetName: targetSheetName,
              source: 'agent'
            })
            getMatchingHostBridge(resolved.projectPath)?.emit?.(
              'piframe-office',
              SPREADSHEET_SELECT_SHEET_EVENT,
              {
                relPath: resolved.relPath,
                sheetIndex: activeIdx,
                sheetName: targetSheetName
              }
            )
          }
          const lines: string[] = [
            dryRun
              ? `**Dry run succeeded** for \`${resolved.relPath}\` (${format.toUpperCase()}, no file written)`
              : `**${existed ? 'Updated' : 'Created'}** \`${resolved.relPath}\` (${format.toUpperCase()}, hash: \`${nextHash}\`)`,
            `**Applied (${opSummaries.length}):** ${opSummaries.join(', ')}`,
            `**Sheets (${wb.sheets.length}):**`,
            ...wb.sheets.map((s, idx) => formatSheetOverviewLine(s, idx, activeIdx))
          ]

          if (formulaResults.length > 0) {
            const shown = formulaResults.slice(0, 30)
            if (formulaResults.length > 30) {
              shown.push(`- ... (${formulaResults.length - 30} more formulas recalculated)`)
            }
            lines.push(`**Recalculated Formulas:**\n${shown.join('\n')}`)
          }
          if (formulaErrors.length > 0) {
            lines.push(
              `**Formula Errors Detected (${formulaErrors.length}):**\n${formulaErrors.slice(0, 20).join('\n')}`
            )
          }
          if (validationWarnings.length > 0) {
            lines.push(
              `**Validation warnings (${validationWarnings.length}):**\n${validationWarnings.slice(0, 20).join('\n')}`
            )
          }

          const bounded = truncateToolText(lines.join('\n\n'))
          return okResult(bounded.text, {
            path: resolved.relPath,
            created: !existed && !dryRun,
            dryRun,
            hash: nextHash,
            operationsApplied: opSummaries.length,
            formulaErrorCount: formulaErrors.length,
            validationWarningCount: validationWarnings.length
          })
        })
      } catch (cause: unknown) {
        return errorResult(formatErrorMessage(cause))
      }
    }
  }
}

// =============================================================================
// excel_open_sheet
// =============================================================================

interface ExcelOpenSheetParams {
  path: string
  sheet: string | number
}

export const EXCEL_OPEN_SHEET_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  required: ['path', 'sheet'],
  properties: {
    path: {
      type: 'string',
      description: 'Path to the .xlsx or .xls workbook relative to the workspace root.'
    },
    sheet: {
      anyOf: [{ type: 'string' }, { type: 'integer', minimum: 0 }],
      description: 'Sheet name or 0-based sheet index to open and focus in the Spreadsheet Editor.'
    }
  },
  additionalProperties: false
}

export function createExcelOpenSheetTool(): PiToolDefinition<
  ExcelOpenSheetParams,
  Record<string, unknown>
> {
  return {
    name: 'excel_open_sheet',
    label: 'Open Excel Sheet',
    description:
      'Open an Excel (.xlsx or .xls) workbook in the piframe Spreadsheet Editor and switch directly to a specific sheet tab without modifying the workbook file on disk.',
    promptSnippet:
      'Open an Excel workbook in piframe and switch directly to a specific sheet tab without editing the file.',
    promptGuidelines: [
      'Use excel_open_sheet when the user asks to view, jump to, or open a specific sheet tab in an Excel workbook.'
    ],
    parameters: EXCEL_OPEN_SHEET_PARAMETERS,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    executionMode: 'sequential',
    execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
      try {
        const resolved = resolveToolFilePath(ctx, params?.path, EXCEL_EXTENSIONS, {
          mustExist: true
        })
        if (params?.sheet === undefined || params?.sheet === null || params?.sheet === '') {
          return errorResult('"sheet" must be a sheet name or 0-based sheet index.')
        }

        await ensureSpreadsheetSaved(resolved.projectPath, resolved.relPath)
        const loaded = await readOfficeFile(resolved.projectPath, resolved.relPath)
        if (loaded.kind !== 'spreadsheet') {
          return errorResult(`Cannot open sheet in "${resolved.relPath}": file is not a readable spreadsheet.`)
        }

        const sheetIndex = resolveSheetIndex(loaded.workbook, params.sheet)
        const sheetName = loaded.workbook.sheets[sheetIndex]!.name

        const host = getMatchingHostBridge(resolved.projectPath)
        if (!host?.navigation?.openFile) {
          return errorResult(
            'Opening a specific spreadsheet tab requires the piframe desktop app with this project open.'
          )
        }

        setLiveSpreadsheetView(resolved.projectPath, resolved.relPath, {
          sheetIndex,
          sheetName,
          source: 'agent'
        })

        const sessionId = ctx?.ui?.piframe?.sessionId
        const navResult = await host.navigation.openFile(
          resolved.relPath,
          sessionId ? { sessionId } : undefined
        )
        if (!navResult.ok) {
          return errorResult(navResult.error || `Failed to open "${resolved.relPath}" in piframe.`)
        }

        host.emit?.('piframe-office', SPREADSHEET_SELECT_SHEET_EVENT, {
          relPath: resolved.relPath,
          sheetIndex,
          sheetName
        })

        return okResult(
          `Opened sheet **${sheetName}** (index ${sheetIndex}) in \`${resolved.relPath}\`.`,
          {
            path: resolved.relPath,
            sheetIndex,
            sheetName
          }
        )
      } catch (cause: unknown) {
        return errorResult(formatErrorMessage(cause))
      }
    }
  }
}
