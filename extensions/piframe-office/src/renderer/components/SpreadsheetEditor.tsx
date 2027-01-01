import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type CSSProperties,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent
} from 'react'
import type {
  ChatQuote,
  ExtensionRpcApi,
  LiveSpreadsheetViewInfo,
  SpreadsheetBorderPreset,
  SpreadsheetBorderSide,
  SpreadsheetBorderStyle,
  SpreadsheetCellData,
  SpreadsheetCellStyle,
  SpreadsheetChart,
  SpreadsheetColumnFilter,
  SpreadsheetFileContentResult,
  SpreadsheetMergeRange,
  SpreadsheetSelectSheetPayload,
  SpreadsheetSheetData,
  SpreadsheetTable,
  SpreadsheetTableTotalsFunction,
  SpreadsheetVerticalAlign,
  SpreadsheetWorkbookData
} from '@shared/types'
import { SPREADSHEET_SELECT_SHEET_EVENT } from '@shared/types'
import {
  addChart,
  addConditionalFormat,
  addSheet,
  applyRangeBorders,
  applyRangeStyle,
  autoFillRange,
  autoFitColumnWidths,
  autoFitRowHeights,
  canRedo,
  canUndo,
  captureClipboardSnapshot,
  clearAllAutoFilters,
  clearConditionalFormats,
  clearDataValidation,
  clearRange,
  clearRangeFormatting,
  colIndexToLetters,
  computeDoubleClickFillTarget,
  computeSelectionStats,
  convertTableToRange,
  createHistory,
  createTable,
  cycleFormulaRefAnchorAtCursor,
  EXCEL_MAX_COL,
  EXCEL_MAX_ROW,
  defineName,
  deleteChart,
  deleteCol,
  deleteConditionalFormat,
  deleteDefinedName,
  deleteRow,
  deleteSheet,
  deleteTable,
  duplicateSheet,
  evaluateSheetConditionalFormats,
  extractFormulaReferenceHighlights,
  fillSelectionDown,
  fillSelectionRight,
  filterByCellValue,
  findCellsInSheet,
  findEdgeCell,
  findInvalidCells,
  findMatchingDefinedNameForSelection,
  findSmartSelectRegion,
  findTableAtCell,
  findTableByName,
  formatCellDisplay,
  formatCellRef,
  formatDefinedNameFormulaForSelection,
  formatRangeRef,
  formatSheetPrefix,
  getAutoFilterColumnStats,
  getAutoFilterStatusSummary,
  getCellDataValidation,
  getTableColumnStats,
  getTableSections,
  hasActiveColumnFilters,
  hideCols,
  hideRows,
  insertCol,
  insertOrReplaceFormulaRef,
  insertRow,
  isFormulaRefInsertPosition,
  isVisibleDefinedName,
  moveResizeChart,
  normalizeRange,
  parseCellRef,
  parseRangeRef,
  pasteClipboardSnapshot,
  pasteTsvIntoRange,
  pushHistory,
  reapplyAutoFilter,
  recalculateWorkbook,
  redoHistory,
  renameSheet,
  reorderConditionalFormat,
  reorderSheet,
  replaceInSheet,
  resolveDefinedNameForSheet,
  resolveDefinedNameTarget,
  resolveChartData,
  resolveTableCellStyle,
  resolveValidationListOptions,
  serializeRangeToTsv,
  setAutoFilterColumnFilter,
  setCellInput,
  setColWidth,
  setDataValidation,
  setFreezePane,
  setRowHeight,
  setTableColumnFilter,
  setTableColumnTotal,
  sortAutoFilterByColor,
  sortAutoFilterByColumn,
  sortSheetByColumn,
  sortTableByColor,
  sortTableByColumn,
  toggleAutoFilter,
  toggleMergeRange,
  undoHistory,
  unhideCols,
  unhideRows,
  updateChart,
  updateConditionalFormat,
  updateDefinedName,
  updateTable,
  validateCellInput,
  validateDefinedName,
  type CellCoord,
  type CellRange,
  type FindMatch,
  type FormulaPickSpan,
  type InternalClipboardSnapshot,
  type PasteSpecialMode,
  type SortDirection,
  type WorkbookHistory
} from '../../core/spreadsheet'
import {
  Badge,
  Banner,
  Button,
  Icon,
  IconButton,
  Input,
  Select,
  Toolbar,
  ToolbarGroup,
  ToolbarSeparator
} from '@piframe/ui/react'
import { AutoFilterMenu } from './AutoFilterMenu'
import { DataValidationDropdown } from './DataValidationDropdown'
import { DataValidationDialog } from './DataValidationDialog'
import {
  DataValidationAlertDialog,
  type PendingValidationAlert
} from './DataValidationAlertDialog'
import { CfIconSvg, ConditionalFormatDialog } from './ConditionalFormatDialog'
import { NameManagerDialog } from './NameManagerDialog'
import { SpreadsheetFindReplaceBar } from './SpreadsheetFindReplaceBar'
import { TableDialog } from './TableDialog'
import { ChartOverlay } from './ChartOverlay'
import { ChartDialog } from './ChartDialog'
import { resolveSpreadsheetSheetIndex, saveSpreadsheetSheetState } from '../view-state'

const TABLE_TOTALS_MENU_OPTIONS: ReadonlyArray<{
  fn: SpreadsheetTableTotalsFunction
  label: string
}> = [
  { fn: 'none', label: 'None' },
  { fn: 'average', label: 'Average' },
  { fn: 'count', label: 'Count' },
  { fn: 'countNums', label: 'Count Numbers' },
  { fn: 'max', label: 'Max' },
  { fn: 'min', label: 'Min' },
  { fn: 'stdDev', label: 'StdDev' },
  { fn: 'sum', label: 'Sum' },
  { fn: 'var', label: 'Var' }
]

function parseNameBoxRefTarget(
  raw: string,
  wb: SpreadsheetWorkbookData,
  currentSheetIdx: number
): { sheetIndex: number; range: CellRange } | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  let targetSheetIdx = currentSheetIdx
  let refPart = trimmed

  if (trimmed.startsWith("'")) {
    let i = 1
    let sheetName = ''
    let closed = false
    while (i < trimmed.length) {
      if (trimmed[i] === "'") {
        if (trimmed[i + 1] === "'") {
          sheetName += "'"
          i += 2
          continue
        }
        i++
        closed = true
        break
      }
      sheetName += trimmed[i]
      i++
    }
    if (!closed || trimmed[i] !== '!') return null
    const found = wb.sheets.findIndex((s) => s.name.toLowerCase() === sheetName.toLowerCase())
    if (found < 0) return null
    targetSheetIdx = found
    refPart = trimmed.slice(i + 1).trim()
  } else {
    const bangIdx = trimmed.indexOf('!')
    if (bangIdx !== -1) {
      const sheetName = trimmed.slice(0, bangIdx).trim()
      const found = wb.sheets.findIndex((s) => s.name.toLowerCase() === sheetName.toLowerCase())
      if (found < 0) return null
      targetSheetIdx = found
      refPart = trimmed.slice(bangIdx + 1).trim()
    }
  }

  const parsedRange = parseRangeRef(refPart)
  if (!parsedRange) return null
  return { sheetIndex: targetSheetIdx, range: parsedRange }
}

const MIN_ROWS = 100
const MIN_COLS = 26
const DEFAULT_COL_WIDTH = 100
const MIN_COL_WIDTH = 36
const MAX_COL_WIDTH = 600
const DEFAULT_ROW_HEIGHT = 26
const ROW_HEADER_WIDTH = 46
const COL_HEADER_HEIGHT = 26
const ROW_OVERSCAN = 6
const COL_OVERSCAN = 3
const FALLBACK_VIEWPORT_WIDTH = 960
const FALLBACK_VIEWPORT_HEIGHT = 600

const TEXT_COLOR_SWATCHES = [
  '#dedee3',
  '#252529',
  '#ef4444',
  '#f97316',
  '#eab308',
  '#22c55e',
  '#14b8a6',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
  '#94a3b8',
  '#78350f'
]

const FILL_COLOR_SWATCHES = [
  '#2b2b30',
  '#f2f0ec',
  '#3f1d1d',
  '#fee2e2',
  '#3b2f13',
  '#fef3c7',
  '#153224',
  '#dcfce7',
  '#172a46',
  '#dbeafe',
  '#2e1f47',
  '#ede9fe'
]

const BORDER_COLOR_SWATCHES = [
  '#111827',
  '#64748B',
  '#DC2626',
  '#D97706',
  '#16A34A',
  '#2563EB',
  '#7C3AED'
]

const BORDER_STYLE_OPTIONS: ReadonlyArray<{ label: string; value: SpreadsheetBorderStyle }> = [
  { label: 'Thin', value: 'thin' },
  { label: 'Medium', value: 'medium' },
  { label: 'Thick', value: 'thick' },
  { label: 'Dashed', value: 'dashed' },
  { label: 'Dotted', value: 'dotted' },
  { label: 'Double', value: 'double' }
]

const BORDER_PRESETS: ReadonlyArray<{ preset: SpreadsheetBorderPreset; label: string }> = [
  { preset: 'all', label: 'All borders' },
  { preset: 'outer', label: 'Outer box borders' },
  { preset: 'inner', label: 'Inner grid borders' },
  { preset: 'top', label: 'Top border' },
  { preset: 'bottom', label: 'Bottom border' },
  { preset: 'left', label: 'Left border' },
  { preset: 'right', label: 'Right border' },
  { preset: 'topAndBottom', label: 'Top and bottom borders' },
  { preset: 'topAndDoubleBottom', label: 'Top and double bottom borders' },
  { preset: 'none', label: 'Clear borders' }
]

const FONT_FAMILY_OPTIONS: ReadonlyArray<string> = [
  'Arial',
  'Calibri',
  'Helvetica',
  'Inter',
  'Georgia',
  'Times New Roman',
  'Courier New',
  'Menlo'
]

const FONT_SIZE_OPTIONS: ReadonlyArray<number> = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36]

function borderSideToCss(side: SpreadsheetBorderSide | undefined): string | undefined {
  if (!side) return undefined
  const color = side.color || 'var(--sheet-border-fg)'
  switch (side.style) {
    case 'medium':
      return `2px solid ${color}`
    case 'thick':
      return `3px solid ${color}`
    case 'dashed':
      return `1px dashed ${color}`
    case 'dotted':
      return `1px dotted ${color}`
    case 'double':
      return `3px double ${color}`
    case 'thin':
    default:
      return `1px solid ${color}`
  }
}

const NUMBER_FORMAT_OPTIONS: ReadonlyArray<{ label: string; value: string }> = [
  { label: 'General', value: '' },
  { label: 'Number (#,##0.00)', value: '#,##0.00' },
  { label: 'Currency ($#,##0.00)', value: '$#,##0.00' },
  { label: 'Percent (0.0%)', value: '0.0%' },
  { label: 'Date (yyyy-mm-dd)', value: 'yyyy-mm-dd' }
]

const DRAG_SELECT_THRESHOLD_PX = 4

function normalizeNumFmtValue(numFmt: string | undefined): string {
  const trimmed = numFmt?.trim() ?? ''
  if (!trimmed || trimmed.toLowerCase() === 'general') return ''
  return trimmed
}

function describeNumberFormat(numFmt: string): string {
  const trimmed = numFmt.trim()
  if (!trimmed || trimmed.toLowerCase() === 'general') return 'General'
  const exact = NUMBER_FORMAT_OPTIONS.find((opt) => opt.value === trimmed)
  if (exact) return exact.label
  if (trimmed === '@') return 'Text'

  const firstSection = trimmed.split(';')[0] ?? trimmed
  const hasCurrencyBracket = /\[\$[^\]-]*[^\]]*\]/.test(firstSection)
  const stripped = firstSection
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/\[[^\]]*\]/g, '')
  const hasPercent = stripped.includes('%')
  const hasCurrencySymbol =
    hasCurrencyBracket || /[$€£¥₹₩₽]|CHF/.test(firstSection.replace(/\[[^\]]*\]/g, ''))
  const hasAccountingPad = firstSection.includes('* ') || firstSection.includes('_(')
  const hasNumericPlaceholder = /[0#?]/.test(stripped)
  const hasDateToken = /[yd]/i.test(stripped) || (/m/i.test(stripped) && !hasNumericPlaceholder)
  const hasTimeToken = /[hs]/i.test(stripped) || /am\/pm/i.test(stripped)

  if (hasPercent) return 'Percent (Custom)'
  if (hasAccountingPad && hasCurrencySymbol) return 'Accounting'
  if (hasCurrencySymbol) return 'Currency (Custom)'
  if (hasDateToken && hasTimeToken && !hasNumericPlaceholder) return 'Date & Time'
  if (hasDateToken && !hasNumericPlaceholder) return 'Date (Custom)'
  if (hasTimeToken && !hasNumericPlaceholder) return 'Time (Custom)'
  if (hasNumericPlaceholder) return 'Number (Custom)'
  return 'Custom'
}

export interface SpreadsheetEditorProps {
  file: SpreadsheetFileContentResult
  projectPath?: string
  rpc?: ExtensionRpcApi
  reloadVersion?: number
  onChange: (workbook: SpreadsheetWorkbookData) => void
  onBaselineReady?: (workbook: SpreadsheetWorkbookData) => void
  onSaveNow: () => void
  onAskAbout?: (quote: ChatQuote) => void
  onConvertToModern?: () => void
  onSaveAsCopy?: () => void
  onError?: (error: string) => void
}

interface EditingState {
  row: number
  col: number
  value: string
  fromFormulaBar: boolean
  originSheetIdx: number
  pickSpan: FormulaPickSpan | null
}

type ContextMenuState =
  | { kind: 'cell'; x: number; y: number; row: number; col: number }
  | { kind: 'row'; x: number; y: number; row: number }
  | { kind: 'col'; x: number; y: number; col: number }
  | { kind: 'sheet'; x: number; y: number; sheetIndex: number }

function formatStatusStatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0'
  if (Math.abs(value - Math.round(value)) < 1e-9) {
    return Math.round(value).toLocaleString('en-US')
  }
  return Number(value.toFixed(4)).toLocaleString('en-US', { maximumFractionDigits: 4 })
}

function ensureNonEmptyWorkbook(workbook: SpreadsheetWorkbookData): SpreadsheetWorkbookData {
  if (workbook.sheets.length > 0) {
    const recalculated = recalculateWorkbook(workbook)
    return {
      ...recalculated,
      activeSheetIndex: clampSheetIndex(recalculated, recalculated.activeSheetIndex ?? 0)
    }
  }
  const fallbackSheet: SpreadsheetSheetData = {
    name: 'Sheet1',
    cells: {},
    merges: [],
    colWidths: {},
    rowHeights: {},
    rowCount: MIN_ROWS,
    colCount: MIN_COLS
  }
  return { sheets: [fallbackSheet], activeSheetIndex: 0 }
}

function clampSheetIndex(workbook: SpreadsheetWorkbookData, index: number): number {
  if (workbook.sheets.length === 0) return 0
  return Math.min(Math.max(0, index), workbook.sheets.length - 1)
}

function resolveSheetTargetIndex(
  workbook: SpreadsheetWorkbookData,
  sheetName: string | undefined,
  sheetIndex: number | undefined
): number | null {
  if (workbook.sheets.length === 0) return null
  if (typeof sheetName === 'string' && sheetName.length > 0) {
    const exact = workbook.sheets.findIndex((s) => s.name === sheetName)
    if (exact >= 0) return exact
    const lower = sheetName.toLowerCase()
    const ci = workbook.sheets.findIndex((s) => s.name.toLowerCase() === lower)
    if (ci >= 0) return ci
  }
  if (
    typeof sheetIndex === 'number' &&
    Number.isInteger(sheetIndex) &&
    sheetIndex >= 0 &&
    sheetIndex < workbook.sheets.length
  ) {
    return sheetIndex
  }
  return null
}

function normalizePosixRelPath(relPath: string): string {
  return relPath.replaceAll('\\', '/').replace(/^\/+/, '').replace(/\/+$/, '')
}

function initializeWorkbookWithSavedSheet(
  projectPath: string | undefined,
  filePath: string,
  workbook: SpreadsheetWorkbookData
): SpreadsheetWorkbookData {
  const base = ensureNonEmptyWorkbook(workbook)
  const restoredIndex = resolveSpreadsheetSheetIndex(projectPath, filePath, base)
  if (restoredIndex === base.activeSheetIndex) return base
  return { ...base, activeSheetIndex: restoredIndex }
}

function getRawCellText(cell: SpreadsheetCellData | undefined): string {
  if (!cell) return ''
  if (cell.formula !== undefined) return cell.formula
  if (cell.value !== undefined && cell.value !== null) return String(cell.value)
  return cell.display ?? ''
}

function getCellDisplayText(cell: SpreadsheetCellData | undefined): string {
  if (!cell) return ''
  if (cell.display !== undefined) return cell.display
  if (cell.value !== undefined && cell.value !== null) {
    return formatCellDisplay(cell.value, cell.style?.numFmt)
  }
  return ''
}

function findOffsetIndex(offsets: number[], position: number): number {
  let lo = 0
  let hi = Math.max(0, offsets.length - 2)
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (offsets[mid]! <= position) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  return lo
}

function stepVisibleIndex(
  fromIndex: number,
  delta: number,
  total: number,
  hidden: ReadonlySet<number>
): number {
  const clampedStart = Math.min(Math.max(0, fromIndex), Math.max(0, total - 1))
  if (delta === 0) return clampedStart
  const step = delta > 0 ? 1 : -1
  let idx = clampedStart + step
  while (idx >= 0 && idx < total && hidden.has(idx)) {
    idx += step
  }
  if (idx < 0 || idx >= total) {
    return clampedStart
  }
  return idx
}

function stepVisibleRow(
  fromRow: number,
  delta: number,
  totalRows: number,
  hiddenRows: ReadonlySet<number>
): number {
  return stepVisibleIndex(fromRow, delta, totalRows, hiddenRows)
}

function stepVisibleCol(
  fromCol: number,
  delta: number,
  totalCols: number,
  hiddenCols: ReadonlySet<number>
): number {
  return stepVisibleIndex(fromCol, delta, totalCols, hiddenCols)
}

function findNearestVisibleIndex(
  fromIndex: number,
  total: number,
  hidden: ReadonlySet<number>
): number {
  const clamped = Math.min(Math.max(0, fromIndex), Math.max(0, total - 1))
  if (!hidden.has(clamped)) return clamped
  for (let offset = 1; offset < total; offset++) {
    if (clamped + offset < total && !hidden.has(clamped + offset)) return clamped + offset
    if (clamped - offset >= 0 && !hidden.has(clamped - offset)) return clamped - offset
  }
  return 0
}

function clampMenuCoords(x: number, y: number, width = 196, height = 260): { x: number; y: number } {
  if (typeof window === 'undefined') return { x, y }
  const maxX = Math.max(8, window.innerWidth - width - 8)
  const maxY = Math.max(8, window.innerHeight - height - 8)
  return {
    x: Math.min(Math.max(8, x), maxX),
    y: Math.min(Math.max(8, y), maxY)
  }
}

function hasOverlappingMerge(merges: SpreadsheetMergeRange[], range: CellRange): boolean {
  for (const merge of merges) {
    if (
      merge.startRow <= range.endRow &&
      merge.endRow >= range.startRow &&
      merge.startCol <= range.endCol &&
      merge.endCol >= range.startCol
    ) {
      return true
    }
  }
  return false
}

function findContainingMerge(
  merges: SpreadsheetMergeRange[],
  row: number,
  col: number
): SpreadsheetMergeRange | null {
  for (const merge of merges) {
    if (row >= merge.startRow && row <= merge.endRow && col >= merge.startCol && col <= merge.endCol) {
      return merge
    }
  }
  return null
}

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)
}

function AlignIcon({ kind }: { kind: 'left' | 'center' | 'right' }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={14}
      height={14}
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
    >
      <path d="M4 6h16" />
      {kind === 'left' && (
        <>
          <path d="M4 12h11" />
          <path d="M4 18h14" />
        </>
      )}
      {kind === 'center' && (
        <>
          <path d="M6.5 12h11" />
          <path d="M5 18h14" />
        </>
      )}
      {kind === 'right' && (
        <>
          <path d="M9 12h11" />
          <path d="M6 18h14" />
        </>
      )}
    </svg>
  )
}

function VerticalAlignIcon({ kind }: { kind: SpreadsheetVerticalAlign }): JSX.Element {
  return (
    <svg
      viewBox="0 0 16 16"
      width={14}
      height={14}
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    >
      {kind === 'top' && (
        <>
          <path d="M3 3.5h10" />
          <path d="M4.5 6.5h7" />
        </>
      )}
      {kind === 'middle' && (
        <>
          <path d="M3 6.5h10" />
          <path d="M4.5 9.5h7" />
        </>
      )}
      {kind === 'bottom' && (
        <>
          <path d="M4.5 9.5h7" />
          <path d="M3 12.5h10" />
        </>
      )}
    </svg>
  )
}

function BorderPresetIcon({ preset }: { preset: SpreadsheetBorderPreset }): JSX.Element {
  const showOuterTop =
    preset === 'all' ||
    preset === 'outer' ||
    preset === 'top' ||
    preset === 'topAndBottom' ||
    preset === 'topAndDoubleBottom'
  const showOuterBottom =
    preset === 'all' || preset === 'outer' || preset === 'bottom' || preset === 'topAndBottom'
  const showDoubleBottom = preset === 'topAndDoubleBottom'
  const showOuterLeft = preset === 'all' || preset === 'outer' || preset === 'left'
  const showOuterRight = preset === 'all' || preset === 'outer' || preset === 'right'
  const showInner = preset === 'all' || preset === 'inner'
  return (
    <svg
      viewBox="0 0 14 14"
      width={14}
      height={14}
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
    >
      <rect
        x="1.5"
        y="1.5"
        width="11"
        height="11"
        strokeWidth="1"
        strokeDasharray="1.5 1.5"
        opacity="0.32"
      />
      <path d="M7 2v10M2 7h10" strokeWidth="1" strokeDasharray="1.5 1.5" opacity="0.28" />
      {showOuterTop && <path d="M1.5 1.5h11" strokeWidth="1.6" strokeLinecap="square" />}
      {showOuterBottom && <path d="M1.5 12.5h11" strokeWidth="1.6" strokeLinecap="square" />}
      {showDoubleBottom && (
        <>
          <path d="M1.5 10.5h11" strokeWidth="1" strokeLinecap="square" />
          <path d="M1.5 12.8h11" strokeWidth="1" strokeLinecap="square" />
        </>
      )}
      {showOuterLeft && <path d="M1.5 1.5v11" strokeWidth="1.6" strokeLinecap="square" />}
      {showOuterRight && <path d="M12.5 1.5v11" strokeWidth="1.6" strokeLinecap="square" />}
      {showInner && <path d="M7 1.5v11M1.5 7h11" strokeWidth="1.4" />}
      {preset === 'none' && <path d="M2.5 11.5L11.5 2.5" strokeWidth="1.4" strokeLinecap="round" />}
    </svg>
  )
}

/**
 * Virtualized Spreadsheet Editor for `.xlsx` and `.xls` workbooks with live formula recalculation,
 * formatting toolbar, formula bar, sheet tabs, and full keyboard navigation.
 */
export function SpreadsheetEditor({
  file,
  projectPath,
  rpc,
  reloadVersion = 0,
  onChange,
  onBaselineReady,
  onSaveNow,
  onAskAbout,
  onConvertToModern,
  onSaveAsCopy,
  onError
}: SpreadsheetEditorProps): JSX.Element {
  const [history, setHistory] = useState<WorkbookHistory>(() =>
    createHistory(initializeWorkbookWithSavedSheet(projectPath, file.path, file.workbook))
  )
  const [activeSheetIndex, setActiveSheetIndex] = useState<number>(() =>
    clampSheetIndex(
      history.present,
      history.present.activeSheetIndex ?? 0
    )
  )
  const [anchor, setAnchor] = useState<CellCoord>({ row: 0, col: 0 })
  const [focusCell, setFocusCell] = useState<CellCoord>({ row: 0, col: 0 })
  const [editing, setEditing] = useState<EditingState | null>(null)
  const [formulaDraft, setFormulaDraft] = useState('')
  const [colorMenu, setColorMenu] = useState<'color' | 'fill' | null>(null)
  const [bordersMenuOpen, setBordersMenuOpen] = useState(false)
  const [formatMenuOpen, setFormatMenuOpen] = useState(false)
  const [borderDrawStyle, setBorderDrawStyle] = useState<SpreadsheetBorderStyle>('thin')
  const [borderDrawColor, setBorderDrawColor] = useState<string>('')
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [renamingSheetIdx, setRenamingSheetIdx] = useState<number | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [draggingSheetIdx, setDraggingSheetIdx] = useState<number | null>(null)
  const [dropSheetSlot, setDropSheetSlot] = useState<number | null>(null)
  const draggingSheetIdxRef = useRef<number | null>(null)
  const dropSheetSlotRef = useRef<number | null>(null)
  const [bannerDismissed, setBannerDismissed] = useState(false)

  const [findOpen, setFindOpen] = useState(false)
  const [replaceExpanded, setReplaceExpanded] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [replaceText, setReplaceText] = useState('')
  const [findMatchCase, setFindMatchCase] = useState(false)
  const [findWholeCell, setFindWholeCell] = useState(false)
  const [findSearchFormulas, setFindSearchFormulas] = useState(false)
  const [findStatusNote, setFindStatusNote] = useState<string | null>(null)
  const [findMatchIdx, setFindMatchIdx] = useState(0)
  const [cutOutline, setCutOutline] = useState<{ sheetIndex: number; range: CellRange } | null>(null)
  const [formatPainter, setFormatPainter] = useState<{
    mode: 'once' | 'sticky'
    snapshot: InternalClipboardSnapshot
  } | null>(null)
  const formatPainterRef = useRef<{
    mode: 'once' | 'sticky'
    snapshot: InternalClipboardSnapshot
  } | null>(null)
  formatPainterRef.current = formatPainter
  const [autoFilterMenu, setAutoFilterMenu] = useState<{
    col: number
    x: number
    y: number
    tableId?: number
  } | null>(null)
  const [tableDialog, setTableDialog] = useState<{
    mode: 'create' | 'edit'
    initialRange: CellRange
    tableId?: number
  } | null>(null)
  const [selectedChartId, setSelectedChartId] = useState<string | null>(null)
  const [chartDialog, setChartDialog] = useState<{
    mode: 'create' | 'edit'
    initialRange: CellRange
    chartId?: string
  } | null>(null)
  const [totalsMenu, setTotalsMenu] = useState<{
    tableId: number
    colIndex: number
    row: number
    col: number
    x: number
    y: number
  } | null>(null)
  const [effectiveTheme, setEffectiveTheme] = useState<'light' | 'dark'>(() =>
    typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'panda'
      ? 'light'
      : 'dark'
  )
  const [dvDropdown, setDvDropdown] = useState<{
    row: number
    col: number
    x: number
    y: number
    minWidth: number
  } | null>(null)
  const [pendingValidationAlert, setPendingValidationAlert] =
    useState<PendingValidationAlert | null>(null)
  const [dvDialogOpen, setDvDialogOpen] = useState(false)
  const [cfDialogOpen, setCfDialogOpen] = useState(false)
  const [nameManagerOpen, setNameManagerOpen] = useState(false)
  const [nameBoxMenuOpen, setNameBoxMenuOpen] = useState(false)
  const [nameBoxDraft, setNameBoxDraft] = useState('A1')
  const [nameBoxEditing, setNameBoxEditing] = useState(false)
  const [nameBoxError, setNameBoxError] = useState<string | null>(null)
  const [viewBounds, setViewBounds] = useState<{ rows: number; cols: number }>({
    rows: MIN_ROWS,
    cols: MIN_COLS
  })
  const [freezeMenuOpen, setFreezeMenuOpen] = useState(false)
  const [showInvalidHighlight, setShowInvalidHighlight] = useState(false)

  const [resizingCol, setResizingCol] = useState<{ col: number; width: number } | null>(null)
  const [resizingRow, setResizingRow] = useState<{ row: number; height: number } | null>(null)
  const [fillDrag, setFillDrag] = useState<{ sourceRange: CellRange; previewRange: CellRange } | null>(null)
  const fillDragRef = useRef<{ sourceRange: CellRange; previewRange: CellRange } | null>(null)
  fillDragRef.current = fillDrag
  const [viewport, setViewport] = useState({
    scrollLeft: 0,
    scrollTop: 0,
    width: FALLBACK_VIEWPORT_WIDTH,
    height: FALLBACK_VIEWPORT_HEIGHT
  })

  const editorRootRef = useRef<HTMLDivElement | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const cellEditorRef = useRef<HTMLTextAreaElement | null>(null)
  const formulaInputRef = useRef<HTMLInputElement | null>(null)
  const findInputRef = useRef<HTMLInputElement | null>(null)
  const replaceInputRef = useRef<HTMLInputElement | null>(null)
  const nameBoxWrapRef = useRef<HTMLDivElement | null>(null)
  const nameBoxInputRef = useRef<HTMLInputElement | null>(null)
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  const contextMenuRef = useRef<HTMLDivElement | null>(null)
  const totalsMenuRef = useRef<HTMLDivElement | null>(null)

  const isDraggingRef = useRef(false)
  const hasDraggedRef = useRef(false)
  const dragStartPointRef = useRef<{ x: number; y: number } | null>(null)
  const didMouseDownRef = useRef(false)
  const editSettledRef = useRef(false)
  const formulaPickAnchorRef = useRef<CellCoord | null>(null)
  const pendingFormulaCaretRef = useRef<{ start: number; end: number } | null>(null)
  const internalClipboardRef = useRef<InternalClipboardSnapshot | null>(null)

  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const onSaveNowRef = useRef(onSaveNow)
  onSaveNowRef.current = onSaveNow
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError

  const historyRef = useRef(history)
  historyRef.current = history

  const workbook = history.present
  const safeSheetIndex = clampSheetIndex(workbook, activeSheetIndex)
  const activeSheet = workbook.sheets[safeSheetIndex]!

  const effectiveSelectedChartId = useMemo(
    () =>
      selectedChartId && (activeSheet.charts ?? []).some((c) => c.id === selectedChartId)
        ? selectedChartId
        : null,
    [selectedChartId, activeSheet.charts]
  )
  useEffect(() => {
    if (selectedChartId && !effectiveSelectedChartId) {
      setSelectedChartId(null)
    }
  }, [selectedChartId, effectiveSelectedChartId])

  const selection = useMemo<CellRange>(() => normalizeRange(anchor, focusCell), [anchor, focusCell])
  const selectionRef = useRef(selection)
  selectionRef.current = selection

  const totalRows = Math.max(activeSheet.rowCount, viewBounds.rows)
  const totalCols = Math.max(activeSheet.colCount, viewBounds.cols)

  const hiddenColSet = useMemo(() => new Set(activeSheet.hiddenCols ?? []), [activeSheet.hiddenCols])
  const hiddenColSetRef = useRef(hiddenColSet)
  hiddenColSetRef.current = hiddenColSet

  const colOffsets = useMemo(() => {
    const offsets = new Array<number>(totalCols + 1)
    offsets[0] = 0
    for (let c = 0; c < totalCols; c++) {
      if (hiddenColSet.has(c)) {
        offsets[c + 1] = offsets[c]!
      } else {
        const overrideWidth = resizingCol && resizingCol.col === c ? resizingCol.width : undefined
        const width = overrideWidth ?? activeSheet.colWidths[c] ?? DEFAULT_COL_WIDTH
        offsets[c + 1] = offsets[c]! + Math.max(MIN_COL_WIDTH, width)
      }
    }
    return offsets
  }, [totalCols, activeSheet.colWidths, resizingCol, hiddenColSet])

  const hiddenRowSet = useMemo(() => new Set(activeSheet.hiddenRows ?? []), [activeSheet.hiddenRows])
  const hiddenRowSetRef = useRef(hiddenRowSet)
  hiddenRowSetRef.current = hiddenRowSet

  const autoFilter = activeSheet.autoFilter
  const autoFilterActive = Boolean(autoFilter)
  const hasFiltersActive = useMemo(() => hasActiveColumnFilters(activeSheet), [activeSheet])
  const autoFilterStatus = useMemo(() => getAutoFilterStatusSummary(activeSheet), [activeSheet])

  const rowOffsets = useMemo(() => {
    const offsets = new Array<number>(totalRows + 1)
    offsets[0] = 0
    for (let r = 0; r < totalRows; r++) {
      if (hiddenRowSet.has(r)) {
        offsets[r + 1] = offsets[r]!
      } else {
        const overrideHeight = resizingRow && resizingRow.row === r ? resizingRow.height : undefined
        const height = overrideHeight ?? activeSheet.rowHeights[r] ?? DEFAULT_ROW_HEIGHT
        offsets[r + 1] = offsets[r]! + Math.max(18, height)
      }
    }
    return offsets
  }, [totalRows, activeSheet.rowHeights, resizingRow, hiddenRowSet])

  const totalGridWidth = colOffsets[totalCols] ?? 0
  const totalGridHeight = rowOffsets[totalRows] ?? 0

  const frozenRows = Math.min(
    Math.max(0, Math.floor(activeSheet.freezePane?.rows ?? 0)),
    Math.max(0, totalRows - 1)
  )
  const frozenCols = Math.min(
    Math.max(0, Math.floor(activeSheet.freezePane?.cols ?? 0)),
    Math.max(0, totalCols - 1)
  )
  const frozenHeight = rowOffsets[frozenRows] ?? 0
  const frozenWidth = colOffsets[frozenCols] ?? 0
  const frozenRowsRef = useRef(frozenRows)
  frozenRowsRef.current = frozenRows
  const frozenColsRef = useRef(frozenCols)
  frozenColsRef.current = frozenCols
  const frozenHeightRef = useRef(frozenHeight)
  frozenHeightRef.current = frozenHeight
  const frozenWidthRef = useRef(frozenWidth)
  frozenWidthRef.current = frozenWidth

  const mergeLookup = useMemo(() => {
    const anchorMap = new Map<string, SpreadsheetMergeRange>()
    const coveredSet = new Set<string>()
    for (const merge of activeSheet.merges) {
      anchorMap.set(`${merge.startRow}:${merge.startCol}`, merge)
      for (let r = merge.startRow; r <= merge.endRow; r++) {
        for (let c = merge.startCol; c <= merge.endCol; c++) {
          if (r === merge.startRow && c === merge.startCol) continue
          coveredSet.add(`${r}:${c}`)
        }
      }
    }
    return { anchorMap, coveredSet }
  }, [activeSheet.merges])

  const activeMerge = useMemo(
    () => findContainingMerge(activeSheet.merges, anchor.row, anchor.col),
    [activeSheet.merges, anchor.row, anchor.col]
  )
  const activeCellAnchor = useMemo<CellCoord>(
    () => ({
      row: activeMerge ? activeMerge.startRow : anchor.row,
      col: activeMerge ? activeMerge.startCol : anchor.col
    }),
    [activeMerge, anchor.row, anchor.col]
  )
  const activeAddress = formatCellRef(activeCellAnchor.row, activeCellAnchor.col)
  const activeCell = activeSheet.cells[activeAddress]
  const activeStyle = activeCell?.style

  const activeCellValidation = useMemo(
    () => getCellDataValidation(activeSheet, activeCellAnchor.row, activeCellAnchor.col),
    [activeSheet, activeCellAnchor.row, activeCellAnchor.col]
  )

  const invalidCellsMap = useMemo(() => {
    const map = new Map<string, string>()
    if (!showInvalidHighlight) return map
    for (const entry of findInvalidCells(workbook, safeSheetIndex)) {
      map.set(entry.address, entry.message)
    }
    return map
  }, [showInvalidHighlight, workbook, safeSheetIndex])

  const hasMixedValidationRules = useMemo(() => {
    const rules = activeSheet.dataValidations
    if (!rules || rules.length <= 1) return false
    let intersecting = 0
    for (const rule of rules) {
      const overlaps = rule.ranges.some(
        (r) =>
          r.startRow <= selection.endRow &&
          r.endRow >= selection.startRow &&
          r.startCol <= selection.endCol &&
          r.endCol >= selection.startCol
      )
      if (overlaps) {
        intersecting++
        if (intersecting > 1) return true
      }
    }
    return false
  }, [activeSheet.dataValidations, selection])

  const activeSheetRef = useRef(activeSheet)
  activeSheetRef.current = activeSheet
  const colOffsetsRef = useRef(colOffsets)
  colOffsetsRef.current = colOffsets
  const rowOffsetsRef = useRef(rowOffsets)
  rowOffsetsRef.current = rowOffsets
  const editingRef = useRef(editing)
  editingRef.current = editing

  const onBaselineReadyRef = useRef(onBaselineReady)
  onBaselineReadyRef.current = onBaselineReady

  // Report initial normalized baseline workbook so Undo back to initial state matches savedWorkbook.
  useEffect(() => {
    onBaselineReadyRef.current?.(historyRef.current.present)
  }, [])

  // Re-initialize editor state when opening a different file or reloading from disk.
  const prevLoadKeyRef = useRef(`${file.path}:${reloadVersion}`)
  useEffect(() => {
    const nextKey = `${file.path}:${reloadVersion}`
    if (prevLoadKeyRef.current === nextKey) return
    prevLoadKeyRef.current = nextKey

    const nextWorkbook = initializeWorkbookWithSavedSheet(projectPath, file.path, file.workbook)
    const nextHistory = createHistory(nextWorkbook)
    historyRef.current = nextHistory
    setHistory(nextHistory)
    onBaselineReadyRef.current?.(nextWorkbook)
    setActiveSheetIndex(clampSheetIndex(nextWorkbook, nextWorkbook.activeSheetIndex ?? 0))
    setAnchor({ row: 0, col: 0 })
    setFocusCell({ row: 0, col: 0 })
    setEditing(null)
    setColorMenu(null)
    setBordersMenuOpen(false)
    setFormatMenuOpen(false)
    setContextMenu(null)
    setAutoFilterMenu(null)
    setDvDropdown(null)
    setPendingValidationAlert(null)
    setDvDialogOpen(false)
    setCfDialogOpen(false)
    setNameManagerOpen(false)
    setNameBoxMenuOpen(false)
    setNameBoxEditing(false)
    setNameBoxError(null)
    setViewBounds({ rows: MIN_ROWS, cols: MIN_COLS })
    setFreezeMenuOpen(false)
    setSelectedChartId(null)
    setTotalsMenu(null)
    setRenamingSheetIdx(null)
    draggingSheetIdxRef.current = null
    dropSheetSlotRef.current = null
    setDraggingSheetIdx(null)
    setDropSheetSlot(null)
    setBannerDismissed(false)
    editingRef.current = null
    formulaPickAnchorRef.current = null
    pendingFormulaCaretRef.current = null
    internalClipboardRef.current = null
    setCutOutline(null)
    formatPainterRef.current = null
    setFormatPainter(null)
  }, [projectPath, file.path, file.workbook, reloadVersion])

  // Keep formula bar synced with the active cell when not actively editing.
  useEffect(() => {
    if (editing) {
      setFormulaDraft(editing.value)
    } else {
      setFormulaDraft(getRawCellText(activeCell))
    }
  }, [editing, activeCell, safeSheetIndex, anchor.row, anchor.col])

  // Track viewport size for virtualization (guarded for jsdom).
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const measure = (): void => {
      const nextWidth = el.clientWidth > 0 ? el.clientWidth : FALLBACK_VIEWPORT_WIDTH
      const nextHeight = el.clientHeight > 0 ? el.clientHeight : FALLBACK_VIEWPORT_HEIGHT
      setViewport((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { ...prev, width: nextWidth, height: nextHeight }
      )
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const clearPendingCut = useCallback((): void => {
    if (internalClipboardRef.current?.isCut) {
      internalClipboardRef.current = null
    }
    setCutOutline(null)
  }, [])

  const commitWorkbook = useCallback(
    (next: SpreadsheetWorkbookData, recordHistory = true): void => {
      const current = historyRef.current
      if (next === current.present) return
      clearPendingCut()
      const nextHistory = recordHistory
        ? pushHistory(current, next)
        : { ...current, present: next }
      historyRef.current = nextHistory
      setHistory(nextHistory)
      if (next.activeSheetIndex !== undefined) {
        setActiveSheetIndex(clampSheetIndex(next, next.activeSheetIndex))
      }
      onChangeRef.current(next)
    },
    [clearPendingCut]
  )

  const reportActiveSheetToMain = useCallback(
    (wb: SpreadsheetWorkbookData, index: number): void => {
      if (!rpc) return
      const clamped = clampSheetIndex(wb, index)
      const sheet = wb.sheets[clamped]
      if (!sheet) return
      void rpc
        .call('office.setSpreadsheetView', {
          relPath: file.path,
          sheetIndex: clamped,
          sheetName: sheet.name,
          source: 'user'
        })
        .catch(() => undefined)
    },
    [rpc, file.path]
  )

  const persistActiveSheet = useCallback(
    (wb: SpreadsheetWorkbookData, index: number): void => {
      const clamped = clampSheetIndex(wb, index)
      const sheet = wb.sheets[clamped]
      if (!sheet) return
      saveSpreadsheetSheetState(projectPath, file.path, {
        sheetName: sheet.name,
        sheetIndex: clamped
      })
      reportActiveSheetToMain(wb, clamped)
    },
    [projectPath, file.path, reportActiveSheetToMain]
  )

  const handleUndo = useCallback((): void => {
    const current = historyRef.current
    if (!canUndo(current)) return
    clearPendingCut()
    const next = undoHistory(current)
    historyRef.current = next
    setHistory(next)
    if (next.present.activeSheetIndex !== undefined) {
      const clamped = clampSheetIndex(next.present, next.present.activeSheetIndex)
      setActiveSheetIndex(clamped)
      if (clamped !== current.present.activeSheetIndex) {
        persistActiveSheet(next.present, clamped)
      }
    }
    editingRef.current = null
    setEditing(null)
    onChangeRef.current(next.present)
  }, [persistActiveSheet, clearPendingCut])

  const handleRedo = useCallback((): void => {
    const current = historyRef.current
    if (!canRedo(current)) return
    clearPendingCut()
    const next = redoHistory(current)
    historyRef.current = next
    setHistory(next)
    if (next.present.activeSheetIndex !== undefined) {
      const clamped = clampSheetIndex(next.present, next.present.activeSheetIndex)
      setActiveSheetIndex(clamped)
      if (clamped !== current.present.activeSheetIndex) {
        persistActiveSheet(next.present, clamped)
      }
    }
    editingRef.current = null
    setEditing(null)
    onChangeRef.current(next.present)
  }, [persistActiveSheet, clearPendingCut])

  const scrollCellIntoView = useCallback((row: number, col: number): void => {
    const el = viewportRef.current
    if (!el || (el.clientWidth === 0 && el.clientHeight === 0)) return
    const offsetsX = colOffsetsRef.current
    const offsetsY = rowOffsetsRef.current
    const cellLeft = offsetsX[col] ?? 0
    const cellRight = offsetsX[col + 1] ?? cellLeft + DEFAULT_COL_WIDTH
    const cellTop = offsetsY[row] ?? 0
    const cellBottom = offsetsY[row + 1] ?? cellTop + DEFAULT_ROW_HEIGHT

    const fRows = frozenRowsRef.current
    const fCols = frozenColsRef.current
    const fHeight = frozenHeightRef.current
    const fWidth = frozenWidthRef.current

    const visibleWidth = Math.max(0, el.clientWidth - ROW_HEADER_WIDTH - fWidth)
    const visibleHeight = Math.max(0, el.clientHeight - COL_HEADER_HEIGHT - fHeight)

    let nextScrollLeft = el.scrollLeft
    let nextScrollTop = el.scrollTop

    if (col >= fCols) {
      if (cellLeft < nextScrollLeft + fWidth) {
        nextScrollLeft = Math.max(0, cellLeft - fWidth)
      } else if (cellRight > nextScrollLeft + fWidth + visibleWidth) {
        nextScrollLeft = Math.max(0, cellRight - fWidth - visibleWidth)
      }
    }

    if (row >= fRows) {
      if (cellTop < nextScrollTop + fHeight) {
        nextScrollTop = Math.max(0, cellTop - fHeight)
      } else if (cellBottom > nextScrollTop + fHeight + visibleHeight) {
        nextScrollTop = Math.max(0, cellBottom - fHeight - visibleHeight)
      }
    }

    if (nextScrollLeft !== el.scrollLeft) el.scrollLeft = nextScrollLeft
    if (nextScrollTop !== el.scrollTop) el.scrollTop = nextScrollTop
  }, [])

  const selectRange = useCallback(
    (nextAnchor: CellCoord, nextFocus: CellCoord, shouldScroll = true): void => {
      const clampedAnchor: CellCoord = {
        row: Math.min(Math.max(0, nextAnchor.row), totalRows - 1),
        col: Math.min(Math.max(0, nextAnchor.col), totalCols - 1)
      }
      const clampedFocus: CellCoord = {
        row: Math.min(Math.max(0, nextFocus.row), totalRows - 1),
        col: Math.min(Math.max(0, nextFocus.col), totalCols - 1)
      }
      setAnchor(clampedAnchor)
      setFocusCell(clampedFocus)
      if (shouldScroll) {
        scrollCellIntoView(clampedFocus.row, clampedFocus.col)
      }
    },
    [totalRows, totalCols, scrollCellIntoView]
  )

  const startInlineEdit = useCallback(
    (row: number, col: number, initialValue?: string, fromFormulaBar = false): void => {
      const merge = findContainingMerge(activeSheetRef.current.merges, row, col)
      const targetRow = merge ? merge.startRow : row
      const targetCol = merge ? merge.startCol : col
      const cell = activeSheetRef.current.cells[formatCellRef(targetRow, targetCol)]
      const seed = initialValue !== undefined ? initialValue : getRawCellText(cell)

      editSettledRef.current = false
      formulaPickAnchorRef.current = null
      setAnchor({ row: targetRow, col: targetCol })
      setFocusCell({ row: targetRow, col: targetCol })
      const nextEdit: EditingState = {
        row: targetRow,
        col: targetCol,
        value: seed,
        fromFormulaBar,
        originSheetIdx: safeSheetIndexRef.current,
        pickSpan: null
      }
      editingRef.current = nextEdit
      setEditing(nextEdit)

      if (!fromFormulaBar) {
        requestAnimationFrame(() => {
          const input = cellEditorRef.current
          if (input) {
            input.focus()
            const len = input.value.length
            input.setSelectionRange(len, len)
          }
        })
      }
    },
    []
  )

  const commitInlineEdit = useCallback(
    (move?: { dRow: number; dCol: number }): void => {
      const current = editingRef.current
      if (!current || editSettledRef.current) return
      editSettledRef.current = true
      formulaPickAnchorRef.current = null
      pendingFormulaCaretRef.current = null

      const targetSheetIdx = clampSheetIndex(historyRef.current.present, current.originSheetIdx)
      const targetSheet = historyRef.current.present.sheets[targetSheetIdx]
      const existing = targetSheet?.cells[formatCellRef(current.row, current.col)]
      const prevRaw = getRawCellText(existing)

      if (current.value !== prevRaw) {
        const validation = validateCellInput(
          historyRef.current.present,
          targetSheetIdx,
          current.row,
          current.col,
          current.value
        )
        if (!validation.valid && validation.rule?.showErrorMessage !== false) {
          editingRef.current = null
          setEditing(null)
          if (safeSheetIndexRef.current !== targetSheetIdx) {
            setActiveSheetIndex(targetSheetIdx)
          }
          setPendingValidationAlert({
            row: current.row,
            col: current.col,
            rawInput: current.value,
            move,
            result: validation
          })
          return
        }
        let nextWb = setCellInput(
          historyRef.current.present,
          targetSheetIdx,
          current.row,
          current.col,
          current.value
        )
        if (current.value.includes('\n') && !current.value.startsWith('=')) {
          const singleCellRange: CellRange = {
            startRow: current.row,
            startCol: current.col,
            endRow: current.row,
            endCol: current.col
          }
          nextWb = applyRangeStyle(nextWb, targetSheetIdx, singleCellRange, { wrap: true })
          if (targetSheet?.rowHeights[current.row] === undefined) {
            nextWb = autoFitRowHeights(nextWb, targetSheetIdx, [current.row])
          }
        }
        commitWorkbook(nextWb)
      }

      editingRef.current = null
      setEditing(null)

      if (safeSheetIndexRef.current !== targetSheetIdx) {
        setActiveSheetIndex(targetSheetIdx)
      }

      if (move) {
        const nextRow =
          move.dRow !== 0
            ? stepVisibleRow(current.row, move.dRow, totalRows, hiddenRowSetRef.current)
            : Math.min(Math.max(0, current.row), totalRows - 1)
        const nextCol =
          move.dCol !== 0
            ? stepVisibleCol(current.col, move.dCol, totalCols, hiddenColSetRef.current)
            : Math.min(Math.max(0, current.col), totalCols - 1)
        setAnchor({ row: nextRow, col: nextCol })
        setFocusCell({ row: nextRow, col: nextCol })
        scrollCellIntoView(nextRow, nextCol)
        requestAnimationFrame(() => viewportRef.current?.focus())
      } else {
        setAnchor({ row: current.row, col: current.col })
        setFocusCell({ row: current.row, col: current.col })
      }
    },
    [commitWorkbook, totalRows, totalCols, scrollCellIntoView]
  )

  const handleValidationAlertRetry = useCallback((): void => {
    const pending = pendingValidationAlert
    if (!pending) return
    setPendingValidationAlert(null)
    startInlineEdit(pending.row, pending.col, pending.rawInput)
    requestAnimationFrame(() => {
      const input = cellEditorRef.current
      if (input) {
        input.focus()
        input.select()
      }
    })
  }, [pendingValidationAlert, startInlineEdit])

  const handleValidationAlertContinue = useCallback((): void => {
    const pending = pendingValidationAlert
    if (!pending) return
    setPendingValidationAlert(null)
    const nextWb = setCellInput(workbook, safeSheetIndex, pending.row, pending.col, pending.rawInput)
    commitWorkbook(nextWb)
    if (pending.move) {
      const nextRow =
        pending.move.dRow !== 0
          ? stepVisibleRow(pending.row, pending.move.dRow, totalRows, hiddenRowSetRef.current)
          : Math.min(Math.max(0, pending.row), totalRows - 1)
      const nextCol =
        pending.move.dCol !== 0
          ? stepVisibleCol(pending.col, pending.move.dCol, totalCols, hiddenColSetRef.current)
          : Math.min(Math.max(0, pending.col), totalCols - 1)
      setAnchor({ row: nextRow, col: nextCol })
      setFocusCell({ row: nextRow, col: nextCol })
      scrollCellIntoView(nextRow, nextCol)
    }
    requestAnimationFrame(() => viewportRef.current?.focus())
  }, [pendingValidationAlert, workbook, safeSheetIndex, commitWorkbook, totalRows, totalCols, scrollCellIntoView])

  const handleValidationAlertCancel = useCallback((): void => {
    const pending = pendingValidationAlert
    if (!pending) return
    setPendingValidationAlert(null)
    const existing = activeSheetRef.current.cells[formatCellRef(pending.row, pending.col)]
    setFormulaDraft(getRawCellText(existing))
    requestAnimationFrame(() => viewportRef.current?.focus())
  }, [pendingValidationAlert])

  const cancelInlineEdit = useCallback((): void => {
    const current = editingRef.current
    if (!current) return
    editSettledRef.current = true
    formulaPickAnchorRef.current = null
    pendingFormulaCaretRef.current = null
    editingRef.current = null
    setEditing(null)
    if (safeSheetIndexRef.current !== current.originSheetIdx) {
      setActiveSheetIndex(current.originSheetIdx)
    }
    setAnchor({ row: current.row, col: current.col })
    setFocusCell({ row: current.row, col: current.col })
    requestAnimationFrame(() => viewportRef.current?.focus())
  }, [])

  const getActiveFormulaInputEl = useCallback((): HTMLInputElement | HTMLTextAreaElement | null => {
    if (document.activeElement === formulaInputRef.current && formulaInputRef.current) {
      return formulaInputRef.current
    }
    if (document.activeElement === cellEditorRef.current && cellEditorRef.current) {
      return cellEditorRef.current
    }
    return cellEditorRef.current ?? formulaInputRef.current
  }, [])

  const canFormulaPick = useCallback(
    (current: EditingState | null): boolean => {
      if (!current || !current.value.trimStart().startsWith('=')) return false
      if (current.pickSpan !== null) return true
      const el = getActiveFormulaInputEl()
      const pos = pendingFormulaCaretRef.current?.start ?? el?.selectionStart ?? current.value.length
      return isFormulaRefInsertPosition(current.value, pos)
    },
    [getActiveFormulaInputEl]
  )

  const applyPickedFormulaRange = useCallback(
    (pickedRange: CellRange): void => {
      const current = editingRef.current
      if (!current) return
      const refBody = formatRangeRef(pickedRange)
      const refText =
        safeSheetIndexRef.current === current.originSheetIdx
          ? refBody
          : `${formatSheetPrefix(activeSheetRef.current.name)}${refBody}`
      const el = getActiveFormulaInputEl()
      const pendingCaret = pendingFormulaCaretRef.current
      pendingFormulaCaretRef.current = null
      const selStart = pendingCaret?.start ?? el?.selectionStart ?? current.value.length
      const selEnd = pendingCaret?.end ?? el?.selectionEnd ?? current.value.length
      const res = insertOrReplaceFormulaRef(
        current.value,
        selStart,
        selEnd,
        refText,
        current.pickSpan
      )
      const nextEdit: EditingState = {
        ...current,
        value: res.value,
        pickSpan: res.pickSpan
      }
      editingRef.current = nextEdit
      setEditing(nextEdit)
      setFormulaDraft(res.value)
      requestAnimationFrame(() => {
        const target = getActiveFormulaInputEl()
        if (target) {
          target.focus()
          target.setSelectionRange(res.caretPos, res.caretPos)
        }
      })
    },
    [getActiveFormulaInputEl]
  )

  const handleFormulaF4 = useCallback(
    (target: HTMLInputElement | HTMLTextAreaElement): void => {
      const current = editingRef.current
      if (!current) return
      const pos = target.selectionStart ?? current.value.length
      const cycled = cycleFormulaRefAnchorAtCursor(current.value, pos)
      if (!cycled) return
      const nextEdit: EditingState = {
        ...current,
        value: cycled.value,
        pickSpan: null
      }
      editingRef.current = nextEdit
      setEditing(nextEdit)
      setFormulaDraft(cycled.value)
      requestAnimationFrame(() => {
        target.setSelectionRange(cycled.selStart, cycled.selEnd)
      })
    },
    []
  )

  // Track Bond (dark) vs Panda (light) theme for table style palettes.
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const syncTheme = (): void => {
      setEffectiveTheme(
        document.documentElement.getAttribute('data-theme') === 'panda' ? 'light' : 'dark'
      )
    }
    syncTheme()
    const obs = new MutationObserver(syncTheme)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => obs.disconnect()
  }, [])

  // Close popovers and context menus on outside click or Escape.
  useEffect(() => {
    if (
      !colorMenu &&
      !bordersMenuOpen &&
      !formatMenuOpen &&
      !contextMenu &&
      !freezeMenuOpen &&
      !nameBoxMenuOpen &&
      !totalsMenu
    ) {
      return
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (editorRootRef.current?.closest('[inert]')) return
      const target = event.target as Node | null
      if (
        (colorMenu || bordersMenuOpen || formatMenuOpen || freezeMenuOpen) &&
        toolbarRef.current &&
        target &&
        !toolbarRef.current.contains(target)
      ) {
        setColorMenu(null)
        setBordersMenuOpen(false)
        setFormatMenuOpen(false)
        setFreezeMenuOpen(false)
      }
      if (contextMenu && contextMenuRef.current && target && !contextMenuRef.current.contains(target)) {
        setContextMenu(null)
      }
      if (
        nameBoxMenuOpen &&
        nameBoxWrapRef.current &&
        target &&
        !nameBoxWrapRef.current.contains(target)
      ) {
        setNameBoxMenuOpen(false)
      }
      if (totalsMenu && totalsMenuRef.current && target && !totalsMenuRef.current.contains(target)) {
        setTotalsMenu(null)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (editorRootRef.current?.closest('[inert]')) return
      if (event.key === 'Escape') {
        setColorMenu(null)
        setBordersMenuOpen(false)
        setFormatMenuOpen(false)
        setFreezeMenuOpen(false)
        setContextMenu(null)
        setNameBoxMenuOpen(false)
        setTotalsMenu(null)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [colorMenu, bordersMenuOpen, formatMenuOpen, contextMenu, freezeMenuOpen, nameBoxMenuOpen, totalsMenu])

  // Finalize drag selection (and apply Format Painter) on window mouseup.
  const applyFormatPainterToRange = useCallback(
    (targetRange: CellRange): void => {
      const fp = formatPainterRef.current
      if (!fp) return
      const currentWb = historyRef.current.present
      const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
      const res = pasteClipboardSnapshot(currentWb, sheetIdx, targetRange, fp.snapshot, 'formatting')
      commitWorkbook(res.workbook)
      if (fp.mode === 'once') {
        formatPainterRef.current = null
        setFormatPainter(null)
      }
    },
    [commitWorkbook]
  )

  useEffect(() => {
    const onWindowMouseUp = (): void => {
      if (!isDraggingRef.current) return
      isDraggingRef.current = false
      hasDraggedRef.current = false
      dragStartPointRef.current = null
      if (formatPainterRef.current && !editorRootRef.current?.closest('[inert]')) {
        applyFormatPainterToRange(selectionRef.current)
      }
    }
    window.addEventListener('mouseup', onWindowMouseUp)
    return () => window.removeEventListener('mouseup', onWindowMouseUp)
  }, [applyFormatPainterToRange])

  // Global Escape exits Format Painter or cancels a pending Cut (with [inert] guard).
  useEffect(() => {
    if (!formatPainter && !cutOutline) return
    const onEscape = (event: KeyboardEvent): void => {
      if (editorRootRef.current?.closest('[inert]')) return
      if (event.key !== 'Escape') return
      if (formatPainterRef.current) {
        formatPainterRef.current = null
        setFormatPainter(null)
      }
      if (internalClipboardRef.current?.isCut) {
        internalClipboardRef.current = null
      }
      setCutOutline(null)
    }
    window.addEventListener('keydown', onEscape)
    return () => window.removeEventListener('keydown', onEscape)
  }, [formatPainter, cutOutline])

  // Rich internal clipboard + OS TSV interop.
  const copySelectionToClipboard = useCallback(async (): Promise<void> => {
    const snap = captureClipboardSnapshot(
      activeSheetRef.current,
      safeSheetIndexRef.current,
      selectionRef.current,
      false,
      {
        hiddenRows: hiddenRowSetRef.current,
        hiddenCols: hiddenColSetRef.current
      }
    )
    internalClipboardRef.current = snap
    setCutOutline(null)
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
        await navigator.clipboard.writeText(snap.tsv)
      }
    } catch {
      // Fallback to internal clipboard ref when browser clipboard permission is denied.
    }
  }, [])

  const cutSelectionToClipboard = useCallback(async (): Promise<void> => {
    const snap = captureClipboardSnapshot(
      activeSheetRef.current,
      safeSheetIndexRef.current,
      selectionRef.current,
      true,
      {
        hiddenRows: hiddenRowSetRef.current,
        hiddenCols: hiddenColSetRef.current
      }
    )
    internalClipboardRef.current = snap
    setCutOutline({ sheetIndex: safeSheetIndexRef.current, range: selectionRef.current })
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
        await navigator.clipboard.writeText(snap.tsv)
      }
    } catch {
      // Fallback to internal clipboard ref when browser clipboard permission is denied.
    }
  }, [])

  const pasteTsvText = useCallback(
    (tsv: string): void => {
      if (!tsv) return
      const range = selectionRef.current
      const next = pasteTsvIntoRange(
        historyRef.current.present,
        safeSheetIndexRef.current,
        range.startRow,
        range.startCol,
        tsv
      )
      commitWorkbook(next)
    },
    [commitWorkbook]
  )

  const applyRichOrTsvPaste = useCallback(
    (osText: string): void => {
      const internal = internalClipboardRef.current
      if (internal && (!osText || osText === internal.tsv)) {
        const res = pasteClipboardSnapshot(
          historyRef.current.present,
          safeSheetIndexRef.current,
          selectionRef.current,
          internal,
          'all'
        )
        commitWorkbook(res.workbook)
        selectRange(
          { row: res.pastedRange.startRow, col: res.pastedRange.startCol },
          { row: res.pastedRange.endRow, col: res.pastedRange.endCol },
          false
        )
        if (internal.isCut) {
          clearPendingCut()
        }
        return
      }

      if (osText) {
        pasteTsvText(osText)
      }
    },
    [commitWorkbook, selectRange, pasteTsvText, clearPendingCut]
  )

  const pasteFromClipboard = useCallback(async (): Promise<void> => {
    let osText = ''
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function') {
        osText = (await navigator.clipboard.readText()) ?? ''
      }
    } catch {
      // Use internal clipboard fallback when clipboard read is blocked.
    }
    applyRichOrTsvPaste(osText)
  }, [applyRichOrTsvPaste])

  const pasteSpecial = useCallback(
    (mode: PasteSpecialMode): void => {
      const internal = internalClipboardRef.current
      if (!internal || internal.isCut) return
      const res = pasteClipboardSnapshot(
        historyRef.current.present,
        safeSheetIndexRef.current,
        selectionRef.current,
        internal,
        mode
      )
      commitWorkbook(res.workbook)
      selectRange(
        { row: res.pastedRange.startRow, col: res.pastedRange.startCol },
        { row: res.pastedRange.endRow, col: res.pastedRange.endCol },
        false
      )
    },
    [commitWorkbook, selectRange]
  )

  const handleToggleFormatPainter = useCallback(
    (mode: 'once' | 'sticky'): void => {
      if (editingRef.current) commitInlineEdit()
      if (mode === 'once' && formatPainterRef.current) {
        formatPainterRef.current = null
        setFormatPainter(null)
        return
      }
      const snap = captureClipboardSnapshot(
        activeSheetRef.current,
        safeSheetIndexRef.current,
        selectionRef.current,
        false,
        {
          hiddenRows: hiddenRowSetRef.current,
          hiddenCols: hiddenColSetRef.current
        }
      )
      const next = { mode, snapshot: snap }
      formatPainterRef.current = next
      setFormatPainter(next)
    },
    [commitInlineEdit]
  )

  // Styling actions on current selection.
  const applyStyle = useCallback(
    (patch: Partial<SpreadsheetCellStyle>): void => {
      const currentWb = historyRef.current.present
      const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
      const next = applyRangeStyle(currentWb, sheetIdx, selectionRef.current, patch)
      commitWorkbook(next)
    },
    [commitWorkbook]
  )

  const handleAdjustIndent = useCallback(
    (delta: 1 | -1): void => {
      const currentWb = historyRef.current.present
      const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
      const sheet = currentWb.sheets[sheetIdx]
      if (!sheet) return
      const range = selectionRef.current
      const merge = findContainingMerge(sheet.merges, range.startRow, range.startCol)
      const r = merge ? merge.startRow : range.startRow
      const c = merge ? merge.startCol : range.startCol
      const currentIndent = sheet.cells[formatCellRef(r, c)]?.style?.indent ?? 0
      const nextIndent = Math.min(15, Math.max(0, currentIndent + delta))
      if (nextIndent === currentIndent) return
      const next = applyRangeStyle(currentWb, sheetIdx, range, { indent: nextIndent })
      commitWorkbook(next)
    },
    [commitWorkbook]
  )

  const handleApplyBorders = useCallback(
    (preset: SpreadsheetBorderPreset): void => {
      const currentWb = historyRef.current.present
      const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
      const side: Partial<SpreadsheetBorderSide> = {
        style: borderDrawStyle,
        ...(borderDrawColor ? { color: borderDrawColor } : {})
      }
      const next = applyRangeBorders(currentWb, sheetIdx, selectionRef.current, preset, side)
      commitWorkbook(next)
      setBordersMenuOpen(false)
      viewportRef.current?.focus()
    },
    [borderDrawStyle, borderDrawColor, commitWorkbook]
  )

  const handleClearFormatting = useCallback((): void => {
    const currentWb = historyRef.current.present
    const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
    const next = clearRangeFormatting(currentWb, sheetIdx, selectionRef.current)
    commitWorkbook(next)
    setFormatMenuOpen(false)
    viewportRef.current?.focus()
  }, [commitWorkbook])

  const handleToggleMerge = useCallback((): void => {
    const next = toggleMergeRange(workbook, safeSheetIndex, selectionRef.current)
    commitWorkbook(next)
  }, [workbook, safeSheetIndex, commitWorkbook])

  const handleInsertRowAt = useCallback(
    (rowIdx: number): void => {
      const next = insertRow(workbook, safeSheetIndex, rowIdx)
      commitWorkbook(next)
    },
    [workbook, safeSheetIndex, commitWorkbook]
  )

  const handleDeleteRowAt = useCallback(
    (rowIdx: number): void => {
      const next = deleteRow(workbook, safeSheetIndex, rowIdx)
      commitWorkbook(next)
    },
    [workbook, safeSheetIndex, commitWorkbook]
  )

  const handleInsertColAt = useCallback(
    (colIdx: number): void => {
      const next = insertCol(workbook, safeSheetIndex, colIdx)
      commitWorkbook(next)
    },
    [workbook, safeSheetIndex, commitWorkbook]
  )

  const handleDeleteColAt = useCallback(
    (colIdx: number): void => {
      const next = deleteCol(workbook, safeSheetIndex, colIdx)
      commitWorkbook(next)
    },
    [workbook, safeSheetIndex, commitWorkbook]
  )

  const handleHideCols = useCallback(
    (colsToHide: readonly number[]): void => {
      if (colsToHide.length === 0) return
      const next = hideCols(workbook, safeSheetIndex, colsToHide)
      if (next === workbook) return
      commitWorkbook(next)
      const nextHidden = new Set(next.sheets[safeSheetIndex]?.hiddenCols ?? [])
      if (nextHidden.has(anchor.col) || nextHidden.has(focusCell.col)) {
        const nextCol = findNearestVisibleIndex(anchor.col, totalCols, nextHidden)
        setAnchor({ row: anchor.row, col: nextCol })
        setFocusCell({ row: anchor.row, col: nextCol })
      }
      viewportRef.current?.focus()
    },
    [workbook, safeSheetIndex, commitWorkbook, anchor.row, anchor.col, focusCell.col, totalCols]
  )

  const handleUnhideCols = useCallback(
    (colsToUnhide?: readonly number[]): void => {
      const next = unhideCols(workbook, safeSheetIndex, colsToUnhide)
      if (next === workbook) return
      commitWorkbook(next)
      viewportRef.current?.focus()
    },
    [workbook, safeSheetIndex, commitWorkbook]
  )

  const handleHideRows = useCallback(
    (rowsToHide: readonly number[]): void => {
      if (rowsToHide.length === 0) return
      const next = hideRows(workbook, safeSheetIndex, rowsToHide)
      if (next === workbook) return
      commitWorkbook(next)
      const nextHidden = new Set(next.sheets[safeSheetIndex]?.hiddenRows ?? [])
      if (nextHidden.has(anchor.row) || nextHidden.has(focusCell.row)) {
        const nextRow = findNearestVisibleIndex(anchor.row, totalRows, nextHidden)
        setAnchor({ row: nextRow, col: anchor.col })
        setFocusCell({ row: nextRow, col: anchor.col })
      }
      viewportRef.current?.focus()
    },
    [workbook, safeSheetIndex, commitWorkbook, anchor.row, anchor.col, focusCell.row, totalRows]
  )

  const handleUnhideRows = useCallback(
    (rowsToUnhide?: readonly number[]): void => {
      const next = unhideRows(workbook, safeSheetIndex, rowsToUnhide)
      if (next === workbook) return
      commitWorkbook(next)
      viewportRef.current?.focus()
    },
    [workbook, safeSheetIndex, commitWorkbook]
  )

  const handleSetFreezePane = useCallback(
    (rows: number, cols: number): void => {
      setFreezeMenuOpen(false)
      const next = setFreezePane(workbook, safeSheetIndex, rows > 0 || cols > 0 ? { rows, cols } : null)
      commitWorkbook(next)
      viewportRef.current?.focus()
    },
    [workbook, safeSheetIndex, commitWorkbook]
  )

  const handleSort = useCallback(
    (direction: SortDirection, explicitCol?: number): void => {
      const range = selectionRef.current
      const col = explicitCol ?? range.startCol
      const af = activeSheetRef.current.autoFilter
      if (af && col >= af.range.startCol && col <= af.range.endCol) {
        const next = sortAutoFilterByColumn(workbook, safeSheetIndex, col, direction)
        commitWorkbook(next)
        return
      }
      const isSingleCell = range.startRow === range.endRow && range.startCol === range.endCol
      const isFullColumn = range.startRow === 0 && range.endRow >= totalRows - 1
      const sortRange = isSingleCell || isFullColumn ? undefined : range
      const next = sortSheetByColumn(workbook, safeSheetIndex, col, direction, sortRange)
      commitWorkbook(next)
    },
    [workbook, safeSheetIndex, commitWorkbook, totalRows]
  )

  const handleToggleAutoFilter = useCallback((): void => {
    if (editingRef.current) commitInlineEdit()
    setAutoFilterMenu(null)
    const next = toggleAutoFilter(workbook, safeSheetIndex, selectionRef.current, totalRows)
    commitWorkbook(next)
    viewportRef.current?.focus()
  }, [workbook, safeSheetIndex, commitWorkbook, totalRows, commitInlineEdit])

  const handleClearAllAutoFilters = useCallback((): void => {
    setAutoFilterMenu(null)
    const next = clearAllAutoFilters(workbook, safeSheetIndex)
    commitWorkbook(next)
    viewportRef.current?.focus()
  }, [workbook, safeSheetIndex, commitWorkbook])

  const handleReapplyAutoFilter = useCallback((): void => {
    if (editingRef.current) commitInlineEdit()
    setAutoFilterMenu(null)
    const next = reapplyAutoFilter(workbook, safeSheetIndex)
    commitWorkbook(next)
    viewportRef.current?.focus()
  }, [workbook, safeSheetIndex, commitWorkbook, commitInlineEdit])

  const handleApplyColumnFilter = useCallback(
    (col: number, filter: SpreadsheetColumnFilter | null): void => {
      const next = setAutoFilterColumnFilter(workbook, safeSheetIndex, col, filter)
      commitWorkbook(next)
      const updatedSheet = next.sheets[safeSheetIndex]
      const updatedHidden = new Set(updatedSheet?.hiddenRows ?? [])
      if (updatedSheet?.autoFilter && updatedHidden.has(anchor.row)) {
        const headerRow = updatedSheet.autoFilter.range.startRow
        setAnchor({ row: headerRow, col })
        setFocusCell({ row: headerRow, col })
      }
      viewportRef.current?.focus()
    },
    [workbook, safeSheetIndex, commitWorkbook, anchor.row]
  )

  const handleSortByColor = useCallback(
    (col: number, target: 'fill' | 'font', color: string): void => {
      const next = sortAutoFilterByColor(workbook, safeSheetIndex, col, target, color)
      commitWorkbook(next)
      viewportRef.current?.focus()
    },
    [workbook, safeSheetIndex, commitWorkbook]
  )

  const handleFilterByCellValue = useCallback(
    (row: number, col: number): void => {
      setAutoFilterMenu(null)
      const next = filterByCellValue(workbook, safeSheetIndex, row, col, totalRows)
      commitWorkbook(next)
      viewportRef.current?.focus()
    },
    [workbook, safeSheetIndex, commitWorkbook, totalRows]
  )

  const handleApplyTableColumnFilter = useCallback(
    (tableId: number, col: number, filter: SpreadsheetColumnFilter | null): void => {
      const next = setTableColumnFilter(workbook, safeSheetIndex, tableId, col, filter)
      commitWorkbook(next)
      viewportRef.current?.focus()
    },
    [workbook, safeSheetIndex, commitWorkbook]
  )

  const handleSortTable = useCallback(
    (tableId: number, col: number, direction: SortDirection): void => {
      const next = sortTableByColumn(workbook, safeSheetIndex, tableId, col, direction)
      commitWorkbook(next)
      viewportRef.current?.focus()
    },
    [workbook, safeSheetIndex, commitWorkbook]
  )

  const handleSortTableByColor = useCallback(
    (tableId: number, col: number, target: 'fill' | 'font', color: string): void => {
      const next = sortTableByColor(workbook, safeSheetIndex, tableId, col, target, color)
      commitWorkbook(next)
      viewportRef.current?.focus()
    },
    [workbook, safeSheetIndex, commitWorkbook]
  )

  const openTableDialog = useCallback((): void => {
    if (file.format === 'xls') return
    if (editingRef.current) commitInlineEdit()
    setContextMenu(null)
    setColorMenu(null)
    setBordersMenuOpen(false)
    setFormatMenuOpen(false)
    setAutoFilterMenu(null)
    setDvDropdown(null)
    setFreezeMenuOpen(false)
    setNameBoxMenuOpen(false)
    setTotalsMenu(null)

    const currentSheet = activeSheetRef.current
    const existing = findTableAtCell(currentSheet, anchor.row, anchor.col)
    if (existing) {
      setTableDialog({ mode: 'edit', initialRange: existing.range, tableId: existing.id })
      return
    }
    const sel = selectionRef.current
    const isSingle = sel.startRow === sel.endRow && sel.startCol === sel.endCol
    const initialRange = isSingle
      ? findSmartSelectRegion(currentSheet, anchor.row, anchor.col, totalRows, totalCols)
      : sel
    setTableDialog({ mode: 'create', initialRange })
  }, [file.format, anchor.row, anchor.col, totalRows, totalCols, commitInlineEdit])

  const openChartDialog = useCallback(
    (editChartId?: string): void => {
      if (file.format === 'xls') return
      if (editingRef.current) commitInlineEdit()
      setContextMenu(null)
      setColorMenu(null)
      setBordersMenuOpen(false)
      setFormatMenuOpen(false)
      setAutoFilterMenu(null)
      setDvDropdown(null)
      setFreezeMenuOpen(false)
      setNameBoxMenuOpen(false)
      setTotalsMenu(null)

      const currentSheet = activeSheetRef.current
      if (editChartId) {
        setChartDialog({ mode: 'edit', initialRange: selectionRef.current, chartId: editChartId })
        return
      }
      const sel = selectionRef.current
      const isSingle = sel.startRow === sel.endRow && sel.startCol === sel.endCol
      const initialRange = isSingle
        ? findSmartSelectRegion(currentSheet, anchor.row, anchor.col, totalRows, totalCols)
        : sel
      setChartDialog({ mode: 'create', initialRange })
    },
    [file.format, anchor.row, anchor.col, totalRows, totalCols, commitInlineEdit]
  )

  const handleClearSelection = useCallback((): void => {
    const next = clearRange(workbook, safeSheetIndex, selectionRef.current)
    commitWorkbook(next)
  }, [workbook, safeSheetIndex, commitWorkbook])

  // Find & Replace in sheet matches.
  const findMatches = useMemo<FindMatch[]>(() => {
    if (!findOpen || !findQuery) return []
    return findCellsInSheet(activeSheet, findQuery, {
      matchCase: findMatchCase,
      wholeCell: findWholeCell,
      searchFormulas: findSearchFormulas
    })
  }, [findOpen, findQuery, findMatchCase, findWholeCell, findSearchFormulas, activeSheet])

  const findMatchSet = useMemo(() => {
    const set = new Set<string>()
    for (const hit of findMatches) set.add(hit.address)
    return set
  }, [findMatches])

  const currentMatchAddress =
    findMatches.length > 0 ? findMatches[findMatchIdx % findMatches.length]?.address : undefined

  const jumpToFindMatch = useCallback(
    (index: number): void => {
      if (findMatches.length === 0) return
      const wrapped = ((index % findMatches.length) + findMatches.length) % findMatches.length
      setFindMatchIdx(wrapped)
      const hit = findMatches[wrapped]!
      selectRange({ row: hit.row, col: hit.col }, { row: hit.row, col: hit.col }, true)
    },
    [findMatches, selectRange]
  )

  const findMatchesRef = useRef(findMatches)
  findMatchesRef.current = findMatches

  useEffect(() => {
    setFindMatchIdx(0)
    setFindStatusNote(null)
    const matches = findMatchesRef.current
    if (findOpen && findQuery && matches.length > 0) {
      const first = matches[0]!
      setAnchor({ row: first.row, col: first.col })
      setFocusCell({ row: first.row, col: first.col })
      scrollCellIntoView(first.row, first.col)
    }
  }, [findOpen, findQuery, findMatchCase, findWholeCell, findSearchFormulas, safeSheetIndex, scrollCellIntoView])

  const openFindBar = useCallback((withReplace = false): void => {
    setFindOpen(true)
    setFindStatusNote(null)
    if (withReplace) {
      setReplaceExpanded(true)
    }
    requestAnimationFrame(() => {
      const target = withReplace && findInputRef.current?.value
        ? replaceInputRef.current
        : findInputRef.current
      target?.focus()
      target?.select()
    })
  }, [])

  const handleReplaceCurrent = useCallback((): void => {
    if (!findQuery || findMatches.length === 0) return
    const targetHit = findMatches[findMatchIdx % findMatches.length]
    if (!targetHit) return
    const res = replaceInSheet(
      historyRef.current.present,
      safeSheetIndexRef.current,
      findQuery,
      replaceText,
      {
        matchCase: findMatchCase,
        wholeCell: findWholeCell,
        searchFormulas: findSearchFormulas,
        targetAddress: targetHit.address
      }
    )
    if (res.skippedFormula) {
      setFindStatusNote('Skipped formula cell (enable fx to edit formulas)')
      if (findMatches.length > 1) {
        jumpToFindMatch(findMatchIdx + 1)
      }
      return
    }
    if (res.replacedCells > 0) {
      commitWorkbook(res.workbook)
      setFindStatusNote(null)
    }
  }, [
    findQuery,
    replaceText,
    findMatches,
    findMatchIdx,
    findMatchCase,
    findWholeCell,
    findSearchFormulas,
    commitWorkbook,
    jumpToFindMatch
  ])

  const handleReplaceAll = useCallback((): void => {
    if (!findQuery) return
    const res = replaceInSheet(
      historyRef.current.present,
      safeSheetIndexRef.current,
      findQuery,
      replaceText,
      {
        matchCase: findMatchCase,
        wholeCell: findWholeCell,
        searchFormulas: findSearchFormulas
      }
    )
    if (res.replacedCells > 0) {
      commitWorkbook(res.workbook)
      setFindStatusNote(
        `Replaced ${res.replacedCells} cell${res.replacedCells === 1 ? '' : 's'}`
      )
    } else {
      setFindStatusNote('No replaceable matches')
    }
  }, [findQuery, replaceText, findMatchCase, findWholeCell, findSearchFormulas, commitWorkbook])

  const commitInlineEditRef = useRef(commitInlineEdit)
  commitInlineEditRef.current = commitInlineEdit

  // Window-level Cmd/Ctrl+S (save), Cmd/Ctrl+F (find), and Cmd+Option+F / Ctrl+H (replace).
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent): void => {
      if (editorRootRef.current?.closest('[inert]')) return
      const lowerKey = event.key.toLowerCase()
      const isFKey = lowerKey === 'f' || event.code === 'KeyF'
      if (event.ctrlKey && !event.metaKey && !event.altKey && lowerKey === 'h') {
        event.preventDefault()
        openFindBar(true)
        return
      }
      if (!(event.metaKey || event.ctrlKey)) return
      if (lowerKey === 's') {
        event.preventDefault()
        if (editingRef.current) {
          commitInlineEditRef.current()
        }
        onSaveNowRef.current()
      } else if (isFKey && event.altKey) {
        event.preventDefault()
        openFindBar(true)
      } else if (isFKey) {
        event.preventDefault()
        openFindBar(false)
      }
    }
    window.addEventListener('keydown', onWindowKeyDown)
    return () => window.removeEventListener('keydown', onWindowKeyDown)
  }, [openFindBar])

  // Column resize drag handler.
  const startColResize = useCallback(
    (col: number, event: ReactMouseEvent<HTMLDivElement>): void => {
      event.preventDefault()
      event.stopPropagation()
      const startX = event.clientX
      const initialWidth = activeSheetRef.current.colWidths[col] ?? DEFAULT_COL_WIDTH
      let latestWidth = initialWidth
      setResizingCol({ col, width: initialWidth })

      const onMouseMove = (moveEvent: MouseEvent): void => {
        if (editorRootRef.current?.closest('[inert]')) return
        latestWidth = Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, Math.round(initialWidth + moveEvent.clientX - startX)))
        setResizingCol({ col, width: latestWidth })
      }
      const onMouseUp = (): void => {
        window.removeEventListener('mousemove', onMouseMove)
        window.removeEventListener('mouseup', onMouseUp)
        setResizingCol(null)
        if (editorRootRef.current?.closest('[inert]')) return
        if (latestWidth !== initialWidth) {
          const next = setColWidth(historyRef.current.present, safeSheetIndex, col, latestWidth)
          commitWorkbook(next)
        }
      }
      window.addEventListener('mousemove', onMouseMove)
      window.addEventListener('mouseup', onMouseUp)
    },
    [safeSheetIndex, commitWorkbook]
  )

  const handleColAutoFit = useCallback(
    (col: number, event: ReactMouseEvent<HTMLDivElement>): void => {
      event.preventDefault()
      event.stopPropagation()
      const sel = selectionRef.current
      const cols =
        sel.endCol > sel.startCol && col >= sel.startCol && col <= sel.endCol
          ? Array.from({ length: sel.endCol - sel.startCol + 1 }, (_, i) => sel.startCol + i)
          : [col]
      const next = autoFitColumnWidths(historyRef.current.present, safeSheetIndex, cols)
      if (next !== historyRef.current.present) commitWorkbook(next)
    },
    [safeSheetIndex, commitWorkbook]
  )

  // Row resize drag handler.
  const startRowResize = useCallback(
    (row: number, event: ReactMouseEvent<HTMLDivElement>): void => {
      event.preventDefault()
      event.stopPropagation()
      const startY = event.clientY
      const initialHeight = activeSheetRef.current.rowHeights[row] ?? DEFAULT_ROW_HEIGHT
      let latestHeight = initialHeight
      setResizingRow({ row, height: initialHeight })

      const onMouseMove = (moveEvent: MouseEvent): void => {
        if (editorRootRef.current?.closest('[inert]')) return
        latestHeight = Math.min(260, Math.max(18, Math.round(initialHeight + moveEvent.clientY - startY)))
        setResizingRow({ row, height: latestHeight })
      }
      const onMouseUp = (): void => {
        window.removeEventListener('mousemove', onMouseMove)
        window.removeEventListener('mouseup', onMouseUp)
        setResizingRow(null)
        if (editorRootRef.current?.closest('[inert]')) return
        if (latestHeight !== initialHeight) {
          const next = setRowHeight(historyRef.current.present, safeSheetIndex, row, latestHeight)
          commitWorkbook(next)
        }
      }
      window.addEventListener('mousemove', onMouseMove)
      window.addEventListener('mouseup', onMouseUp)
    },
    [safeSheetIndex, commitWorkbook]
  )

  const handleRowAutoFit = useCallback(
    (row: number, event: ReactMouseEvent<HTMLDivElement>): void => {
      event.preventDefault()
      event.stopPropagation()
      const sel = selectionRef.current
      const rows =
        sel.endRow > sel.startRow && row >= sel.startRow && row <= sel.endRow
          ? Array.from({ length: sel.endRow - sel.startRow + 1 }, (_, i) => sel.startRow + i)
          : [row]
      const next = autoFitRowHeights(historyRef.current.present, safeSheetIndex, rows)
      if (next !== historyRef.current.present) commitWorkbook(next)
    },
    [safeSheetIndex, commitWorkbook]
  )

  // Fill handle drag & double-click handlers.
  const computeSnappedFillPreview = useCallback((sourceRange: CellRange, hoverRow: number, hoverCol: number): CellRange => {
    const vertDist =
      hoverRow > sourceRange.endRow
        ? hoverRow - sourceRange.endRow
        : hoverRow < sourceRange.startRow
          ? sourceRange.startRow - hoverRow
          : 0
    const horizDist =
      hoverCol > sourceRange.endCol
        ? hoverCol - sourceRange.endCol
        : hoverCol < sourceRange.startCol
          ? sourceRange.startCol - hoverCol
          : 0
    if (vertDist === 0 && horizDist === 0) return sourceRange
    if (vertDist >= horizDist) {
      return {
        startRow: Math.min(sourceRange.startRow, hoverRow),
        endRow: Math.max(sourceRange.endRow, hoverRow),
        startCol: sourceRange.startCol,
        endCol: sourceRange.endCol
      }
    }
    return {
      startRow: sourceRange.startRow,
      endRow: sourceRange.endRow,
      startCol: Math.min(sourceRange.startCol, hoverCol),
      endCol: Math.max(sourceRange.endCol, hoverCol)
    }
  }, [])

  const startFillDrag = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>): void => {
      if (event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      const sourceRange = selectionRef.current
      const initial = { sourceRange, previewRange: sourceRange }
      fillDragRef.current = initial
      setFillDrag(initial)

      const onMouseUp = (upEvent: MouseEvent): void => {
        window.removeEventListener('mouseup', onMouseUp)
        const current = fillDragRef.current
        fillDragRef.current = null
        setFillDrag(null)
        if (!current || editorRootRef.current?.closest('[inert]')) return
        const s = current.sourceRange
        const p = current.previewRange
        if (
          p.startRow === s.startRow &&
          p.endRow === s.endRow &&
          p.startCol === s.startCol &&
          p.endCol === s.endCol
        ) {
          return
        }
        const next = autoFillRange(historyRef.current.present, safeSheetIndex, s, p, {
          copyOnly: upEvent.altKey
        })
        commitWorkbook(next)
        selectRange({ row: p.startRow, col: p.startCol }, { row: p.endRow, col: p.endCol }, false)
      }
      window.addEventListener('mouseup', onMouseUp)
    },
    [safeSheetIndex, commitWorkbook, selectRange]
  )

  const handleFillDoubleClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>): void => {
      event.preventDefault()
      event.stopPropagation()
      const src = selectionRef.current
      const target = computeDoubleClickFillTarget(activeSheetRef.current, src)
      if (!target) return
      const next = autoFillRange(historyRef.current.present, safeSheetIndex, src, target)
      commitWorkbook(next)
      selectRange({ row: target.startRow, col: target.startCol }, { row: target.endRow, col: target.endCol }, false)
    },
    [safeSheetIndex, commitWorkbook, selectRange]
  )

  // Grid keyboard navigation and shortcuts.
  const handleGridKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>): void => {
      if (editingRef.current) return
      const mod = event.metaKey || event.ctrlKey
      const key = event.key
      const lowerKey = key.toLowerCase()

      if (mod && lowerKey === 's') {
        return
      }
      if (mod && lowerKey === 'f') {
        return
      }
      if (mod && lowerKey === 'z') {
        event.preventDefault()
        if (event.shiftKey) handleRedo()
        else handleUndo()
        return
      }
      if (mod && lowerKey === 'y') {
        event.preventDefault()
        handleRedo()
        return
      }
      if (mod && lowerKey === 'c') {
        event.preventDefault()
        void copySelectionToClipboard()
        return
      }
      if (mod && event.shiftKey && lowerKey === 'x') {
        event.preventDefault()
        applyStyle({ strike: !activeStyle?.strike })
        return
      }
      if (mod && !event.shiftKey && lowerKey === 'x') {
        event.preventDefault()
        void cutSelectionToClipboard()
        return
      }
      if (mod && event.shiftKey && lowerKey === 'v') {
        event.preventDefault()
        pasteSpecial('values')
        return
      }
      if (mod && !event.shiftKey && lowerKey === 'v') {
        event.preventDefault()
        void pasteFromClipboard()
        return
      }
      if (mod && !event.shiftKey && !event.altKey && lowerKey === 't') {
        event.preventDefault()
        openTableDialog()
        return
      }
      if (mod && event.shiftKey && lowerKey === 'l') {
        event.preventDefault()
        handleToggleAutoFilter()
        return
      }
      if (mod && !event.shiftKey && lowerKey === 'd') {
        event.preventDefault()
        const next = fillSelectionDown(historyRef.current.present, safeSheetIndex, selectionRef.current)
        if (next !== historyRef.current.present) commitWorkbook(next)
        return
      }
      if (mod && !event.shiftKey && lowerKey === 'r') {
        event.preventDefault()
        const next = fillSelectionRight(historyRef.current.present, safeSheetIndex, selectionRef.current)
        if (next !== historyRef.current.present) commitWorkbook(next)
        return
      }
      if (mod && !event.shiftKey && lowerKey === 'a') {
        event.preventDefault()
        const region = findSmartSelectRegion(activeSheetRef.current, anchor.row, anchor.col, totalRows, totalCols)
        const cur = selectionRef.current
        const alreadyRegion =
          cur.startRow === region.startRow &&
          cur.endRow === region.endRow &&
          cur.startCol === region.startCol &&
          cur.endCol === region.endCol
        if (alreadyRegion) {
          selectRange({ row: 0, col: 0 }, { row: totalRows - 1, col: totalCols - 1 }, false)
        } else {
          selectRange({ row: region.startRow, col: region.startCol }, { row: region.endRow, col: region.endCol }, false)
        }
        return
      }
      if (mod && lowerKey === 'b') {
        event.preventDefault()
        applyStyle({ bold: !activeStyle?.bold })
        return
      }
      if (mod && lowerKey === 'i') {
        event.preventDefault()
        applyStyle({ italic: !activeStyle?.italic })
        return
      }
      if (mod && lowerKey === 'u') {
        event.preventDefault()
        applyStyle({ underline: !activeStyle?.underline })
        return
      }

      if (key === 'Escape') {
        event.preventDefault()
        setContextMenu(null)
        setColorMenu(null)
        setBordersMenuOpen(false)
        setFormatMenuOpen(false)
        setFreezeMenuOpen(false)
        setAutoFilterMenu(null)
        setDvDropdown(null)
        setTotalsMenu(null)
        setSelectedChartId(null)
        setFindOpen(false)
        if (formatPainterRef.current) {
          formatPainterRef.current = null
          setFormatPainter(null)
        }
        if (internalClipboardRef.current?.isCut) {
          internalClipboardRef.current = null
        }
        setCutOutline(null)
        return
      }

      if (event.altKey && key === 'ArrowDown') {
        const merge = findContainingMerge(activeSheetRef.current.merges, anchor.row, anchor.col)
        const targetRow = merge ? merge.startRow : anchor.row
        const targetCol = merge ? merge.startCol : anchor.col
        const rule = getCellDataValidation(activeSheetRef.current, targetRow, targetCol)
        if (rule && rule.type === 'list' && rule.showDropDown !== false) {
          event.preventDefault()
          const cellEl = viewportRef.current?.querySelector<HTMLElement>(
            `.sheet-cell[data-row="${targetRow}"][data-col="${targetCol}"]`
          )
          const rect = cellEl?.getBoundingClientRect()
          setDvDropdown({
            row: targetRow,
            col: targetCol,
            x: rect ? rect.left : 48,
            y: rect ? rect.bottom + 2 : 120,
            minWidth: rect ? Math.max(rect.width, 160) : 180
          })
          return
        }
      }

      if (key === 'F2') {
        event.preventDefault()
        startInlineEdit(anchor.row, anchor.col)
        return
      }

      if (key === 'Delete' || key === 'Backspace') {
        event.preventDefault()
        if (effectiveSelectedChartId) {
          const currentWb = historyRef.current.present
          const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
          commitWorkbook(deleteChart(currentWb, sheetIdx, effectiveSelectedChartId))
          setSelectedChartId(null)
          return
        }
        handleClearSelection()
        return
      }

      if (key === 'Home') {
        event.preventDefault()
        const firstVisCol = (() => {
          for (let c = 0; c < totalCols; c++) if (!hiddenColSetRef.current.has(c)) return c
          return 0
        })()
        const firstVisRow = (() => {
          for (let r = 0; r < totalRows; r++) if (!hiddenRowSetRef.current.has(r)) return r
          return 0
        })()
        const target: CellCoord = mod
          ? { row: firstVisRow, col: firstVisCol }
          : { row: event.shiftKey ? focusCell.row : anchor.row, col: firstVisCol }
        if (event.shiftKey) selectRange(anchor, target)
        else selectRange(target, target)
        return
      }

      if (mod && key === 'End') {
        event.preventDefault()
        let lastRow = 0
        let lastCol = 0
        for (const [addr, cell] of Object.entries(activeSheetRef.current.cells)) {
          const hasContent =
            (cell.formula !== undefined && cell.formula.length > 0) ||
            (cell.value !== undefined && cell.value !== null && cell.value !== '')
          if (!hasContent) continue
          const coord = parseCellRef(addr)
          if (coord) {
            if (coord.row > lastRow) lastRow = coord.row
            if (coord.col > lastCol) lastCol = coord.col
          }
        }
        if (lastRow >= totalRows || lastCol >= totalCols) {
          setViewBounds((prev) => ({
            rows: Math.max(prev.rows, lastRow + 10),
            cols: Math.max(prev.cols, lastCol + 4)
          }))
        }
        const target = { row: lastRow, col: lastCol }
        if (event.shiftKey) selectRange(anchor, target)
        else selectRange(target, target)
        return
      }

      if (key === 'PageDown' || key === 'PageUp') {
        event.preventDefault()
        const dir = key === 'PageDown' ? 1 : -1
        const pageStep = Math.max(1, Math.floor((viewport.height || FALLBACK_VIEWPORT_HEIGHT) / DEFAULT_ROW_HEIGHT) - 2)
        const base = event.shiftKey ? focusCell : anchor
        let r = base.row
        for (let i = 0; i < pageStep; i++) {
          const nextR = stepVisibleRow(r, dir, totalRows, hiddenRowSetRef.current)
          if (nextR === r) break
          r = nextR
        }
        const target = { row: r, col: base.col }
        if (event.shiftKey) selectRange(anchor, target)
        else selectRange(target, target)
        return
      }

      if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight') {
        event.preventDefault()
        const dRow = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0
        const dCol = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0
        if (mod) {
          const startCoord = event.shiftKey ? focusCell : anchor
          const edge = findEdgeCell(
            activeSheetRef.current,
            startCoord.row,
            startCoord.col,
            dRow,
            dCol,
            totalRows,
            totalCols,
            hiddenRowSetRef.current,
            hiddenColSetRef.current
          )
          if (event.shiftKey) selectRange(anchor, edge)
          else selectRange(edge, edge)
          return
        }
        if (event.shiftKey) {
          const nextRow =
            dRow !== 0
              ? stepVisibleRow(focusCell.row, dRow, totalRows, hiddenRowSetRef.current)
              : focusCell.row
          const nextCol =
            dCol !== 0
              ? stepVisibleCol(focusCell.col, dCol, totalCols, hiddenColSetRef.current)
              : focusCell.col
          selectRange(anchor, { row: nextRow, col: nextCol })
        } else {
          const nextRow =
            dRow !== 0
              ? stepVisibleRow(anchor.row, dRow, totalRows, hiddenRowSetRef.current)
              : anchor.row
          const nextCol =
            dCol !== 0
              ? stepVisibleCol(anchor.col, dCol, totalCols, hiddenColSetRef.current)
              : anchor.col
          const next = { row: nextRow, col: nextCol }
          selectRange(next, next)
        }
        return
      }

      if (key === 'Tab') {
        event.preventDefault()
        const dCol = event.shiftKey ? -1 : 1
        const nextCol = stepVisibleCol(anchor.col, dCol, totalCols, hiddenColSetRef.current)
        const next = { row: anchor.row, col: nextCol }
        selectRange(next, next)
        return
      }

      if (key === 'Enter') {
        event.preventDefault()
        const dRow = event.shiftKey ? -1 : 1
        const nextRow = stepVisibleRow(anchor.row, dRow, totalRows, hiddenRowSetRef.current)
        const next = { row: nextRow, col: anchor.col }
        selectRange(next, next)
        return
      }

      // Direct printable character typing enters inline edit immediately.
      if (key.length === 1 && !mod && !event.altKey) {
        event.preventDefault()
        startInlineEdit(anchor.row, anchor.col, key)
      }
    },
    [
      anchor,
      focusCell,
      activeStyle?.bold,
      activeStyle?.italic,
      activeStyle?.underline,
      activeStyle?.strike,
      handleRedo,
      handleUndo,
      copySelectionToClipboard,
      cutSelectionToClipboard,
      pasteFromClipboard,
      pasteSpecial,
      applyStyle,
      startInlineEdit,
      handleClearSelection,
      handleToggleAutoFilter,
      totalRows,
      totalCols,
      selectRange,
      safeSheetIndex,
      commitWorkbook,
      viewport.height
    ]
  )

  const handleGridPaste = useCallback(
    (event: ReactClipboardEvent<HTMLDivElement>): void => {
      if (editingRef.current) return
      const text = event.clipboardData?.getData('text/plain') ?? ''
      if (text || internalClipboardRef.current) {
        event.preventDefault()
        applyRichOrTsvPaste(text)
      }
    },
    [applyRichOrTsvPaste]
  )

  const handleViewportScroll = useCallback((): void => {
    const el = viewportRef.current
    if (!el) return
    setDvDropdown(null)
    setViewport({
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
      width: el.clientWidth > 0 ? el.clientWidth : FALLBACK_VIEWPORT_WIDTH,
      height: el.clientHeight > 0 ? el.clientHeight : FALLBACK_VIEWPORT_HEIGHT
    })
  }, [])

  // Sheet tab actions.
  const switchSheet = useCallback((index: number): void => {
    const current = historyRef.current
    const clamped = clampSheetIndex(current.present, index)

    // Cross-sheet formula picking: keep editing active on originSheetIdx while viewing target sheet
    if (editingRef.current && canFormulaPick(editingRef.current)) {
      const activeEl = getActiveFormulaInputEl()
      const prevStart = activeEl?.selectionStart ?? editingRef.current.value.length
      const prevEnd = activeEl?.selectionEnd ?? prevStart
      pendingFormulaCaretRef.current = { start: prevStart, end: prevEnd }
      formulaPickAnchorRef.current = null
      setActiveSheetIndex(clamped)
      setContextMenu(null)
      setDvDropdown(null)
      if (clamped !== editingRef.current.originSheetIdx) {
        requestAnimationFrame(() => {
          const input = formulaInputRef.current
          if (input) {
            input.focus()
            const safeStart = Math.min(prevStart, input.value.length)
            const safeEnd = Math.min(prevEnd, input.value.length)
            input.setSelectionRange(safeStart, safeEnd)
          }
        })
      }
      return
    }

    if (editingRef.current) {
      commitInlineEdit()
    }
    if (current.present.activeSheetIndex !== clamped) {
      const nextPresent = { ...current.present, activeSheetIndex: clamped }
      const nextHistory: WorkbookHistory = {
        ...current,
        present: nextPresent
      }
      historyRef.current = nextHistory
      setHistory(nextHistory)
      onBaselineReadyRef.current?.(nextPresent)
    }
    persistActiveSheet(current.present, clamped)
    setActiveSheetIndex(clamped)
    setAnchor({ row: 0, col: 0 })
    setFocusCell({ row: 0, col: 0 })
    setContextMenu(null)
    setColorMenu(null)
    setBordersMenuOpen(false)
    setFormatMenuOpen(false)
    setAutoFilterMenu(null)
    setDvDropdown(null)
    setPendingValidationAlert(null)
    setDvDialogOpen(false)
    setCfDialogOpen(false)
    setNameManagerOpen(false)
    setNameBoxMenuOpen(false)
    setNameBoxEditing(false)
    setNameBoxError(null)
    setViewBounds({ rows: MIN_ROWS, cols: MIN_COLS })
    setFreezeMenuOpen(false)
    setSelectedChartId(null)
    setTotalsMenu(null)
    setRenamingSheetIdx(null)
    if (viewportRef.current) {
      viewportRef.current.scrollLeft = 0
      viewportRef.current.scrollTop = 0
    }
  }, [commitInlineEdit, persistActiveSheet, canFormulaPick, getActiveFormulaInputEl])

  const jumpToTarget = useCallback(
    (sheetIndex: number, range: CellRange): void => {
      const currentWb = historyRef.current.present
      const clampedSheet = clampSheetIndex(currentWb, sheetIndex)
      if (clampedSheet !== safeSheetIndexRef.current) {
        switchSheet(clampedSheet)
      }
      const targetSheet = currentWb.sheets[clampedSheet]
      const baseRows = Math.max(MIN_ROWS, targetSheet?.rowCount ?? MIN_ROWS)
      const baseCols = Math.max(MIN_COLS, targetSheet?.colCount ?? MIN_COLS)
      const MAX_VIEW_ROWS = 50_000
      const MAX_VIEW_COLS = 1_000
      const startRow = Math.max(0, Math.min(range.startRow, MAX_VIEW_ROWS - 1))
      const startCol = Math.max(0, Math.min(range.startCol, MAX_VIEW_COLS - 1))
      const isFullColJump = range.startRow === 0 && range.endRow >= EXCEL_MAX_ROW
      const isFullRowJump = range.startCol === 0 && range.endCol >= EXCEL_MAX_COL
      const endRow = isFullColJump
        ? Math.max(startRow, baseRows - 1)
        : Math.max(startRow, Math.min(range.endRow, MAX_VIEW_ROWS - 1))
      const endCol = isFullRowJump
        ? Math.max(startCol, baseCols - 1)
        : Math.max(startCol, Math.min(range.endCol, MAX_VIEW_COLS - 1))

      const neededRows = endRow + 1 > baseRows ? Math.min(MAX_VIEW_ROWS, endRow + 20) : MIN_ROWS
      const neededCols = endCol + 1 > baseCols ? Math.min(MAX_VIEW_COLS, endCol + 5) : MIN_COLS
      setViewBounds((prev) => ({
        rows: Math.max(prev.rows, neededRows),
        cols: Math.max(prev.cols, neededCols)
      }))
      setAnchor({ row: startRow, col: startCol })
      setFocusCell({ row: endRow, col: endCol })
      setNameBoxMenuOpen(false)
      setNameBoxEditing(false)
      setNameBoxError(null)
      requestAnimationFrame(() => {
        scrollCellIntoView(startRow, startCol)
        viewportRef.current?.focus()
      })
    },
    [switchSheet, scrollCellIntoView]
  )

  const activeTable = useMemo(
    () => findTableAtCell(activeSheet, anchor.row, anchor.col),
    [activeSheet, anchor.row, anchor.col]
  )

  const matchingDefinedName = useMemo(
    () => findMatchingDefinedNameForSelection(workbook, safeSheetIndex, selection, anchor),
    [workbook, safeSheetIndex, selection, anchor]
  )

  const matchingTableForSelection = useMemo(() => {
    for (const tbl of activeSheet.tables ?? []) {
      const target = getTableSections(tbl).dataRange ?? tbl.range
      if (
        selection.startRow === target.startRow &&
        selection.endRow === target.endRow &&
        selection.startCol === target.startCol &&
        selection.endCol === target.endCol
      ) {
        return tbl
      }
    }
    return null
  }, [activeSheet.tables, selection])

  const displayedNameBoxValue =
    matchingDefinedName?.name ?? matchingTableForSelection?.displayName ?? formatRangeRef(selection)

  useEffect(() => {
    if (!nameBoxEditing) {
      setNameBoxDraft(displayedNameBoxValue)
      setNameBoxError(null)
    }
  }, [displayedNameBoxValue, nameBoxEditing])

  const allWorkbookTables = useMemo(() => {
    const out: Array<{ sheetIndex: number; sheetName: string; table: SpreadsheetTable }> = []
    for (let sIdx = 0; sIdx < workbook.sheets.length; sIdx++) {
      const s = workbook.sheets[sIdx]!
      for (const tbl of s.tables ?? []) {
        out.push({ sheetIndex: sIdx, sheetName: s.name, table: tbl })
      }
    }
    return out.sort((a, b) =>
      a.table.displayName.toLowerCase().localeCompare(b.table.displayName.toLowerCase())
    )
  }, [workbook.sheets])

  const visibleSheetDefinedNames = useMemo(() => {
    const list = (workbook.definedNames ?? []).filter(
      (dn) =>
        isVisibleDefinedName(dn) &&
        (dn.localSheetId === undefined || dn.localSheetId === safeSheetIndex)
    )
    return list.slice().sort((a, b) => {
      const cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase())
      if (cmp !== 0) return cmp
      return (b.localSheetId ?? -1) - (a.localSheetId ?? -1)
    })
  }, [workbook.definedNames, safeSheetIndex])

  const hasVisibleDefinedNames = useMemo(
    () => (workbook.definedNames ?? []).some(isVisibleDefinedName),
    [workbook.definedNames]
  )

  const handleNameBoxCommit = useCallback((): void => {
    const trimmed = nameBoxDraft.trim()
    if (!trimmed) {
      setNameBoxEditing(false)
      setNameBoxDraft(displayedNameBoxValue)
      setNameBoxError(null)
      viewportRef.current?.focus()
      return
    }

    const currentWb = historyRef.current.present
    const currentSheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
    const currentSelection = selectionRef.current

    // 1. Existing visible defined name visible from current sheet
    const existing = resolveDefinedNameForSheet(currentWb, trimmed, currentSheetIdx)
    if (existing && isVisibleDefinedName(existing)) {
      const navTarget = resolveDefinedNameTarget(currentWb, existing, currentSheetIdx, anchor)
      if (navTarget) {
        jumpToTarget(navTarget.sheetIndex, navTarget.range)
      } else {
        setNameBoxEditing(false)
        setNameBoxError(null)
        setNameManagerOpen(true)
      }
      return
    }

    // 1b. Existing workbook table name -> jump to #Data range
    const existingTable = findTableByName(currentWb, trimmed)
    if (existingTable) {
      const sections = getTableSections(existingTable.table)
      jumpToTarget(existingTable.sheetIndex, sections.dataRange ?? existingTable.table.range)
      return
    }

    // 2. Direct cell or range reference (with optional sheet prefix)
    const refTarget = parseNameBoxRefTarget(trimmed, currentWb, currentSheetIdx)
    if (refTarget) {
      jumpToTarget(refTarget.sheetIndex, refTarget.range)
      return
    }

    // 3. Valid new defined name -> create workbook-scoped name for current selection
    const validation = validateDefinedName(trimmed)
    if (!validation.valid) {
      setNameBoxError(validation.error)
      return
    }

    try {
      const sheetName = currentWb.sheets[currentSheetIdx]!.name
      const nextWb = defineName(currentWb, {
        name: trimmed,
        formula: formatDefinedNameFormulaForSelection(sheetName, currentSelection)
      })
      commitWorkbook(nextWb)
      setNameBoxEditing(false)
      setNameBoxError(null)
      requestAnimationFrame(() => viewportRef.current?.focus())
    } catch (err: unknown) {
      setNameBoxError(err instanceof Error ? err.message : String(err))
    }
  }, [nameBoxDraft, displayedNameBoxValue, anchor, jumpToTarget, commitWorkbook])

  const switchSheetRef = useRef(switchSheet)
  switchSheetRef.current = switchSheet
  const safeSheetIndexRef = useRef(safeSheetIndex)
  safeSheetIndexRef.current = safeSheetIndex

  // Sync live active sheet with Electron Main on mount / file switch, and honor
  // pending agent-initiated sheet selections (e.g. excel_open_sheet before mount).
  useEffect(() => {
    if (!rpc) return
    let cancelled = false
    void rpc
      .call<LiveSpreadsheetViewInfo | null>('office.getSpreadsheetView', { relPath: file.path })
      .then((view) => {
        if (cancelled) return
        const currentWb = historyRef.current.present
        if (view && view.source === 'agent') {
          const targetIdx = resolveSheetTargetIndex(currentWb, view.sheetName, view.sheetIndex)
          if (targetIdx !== null) {
            switchSheetRef.current(targetIdx)
            return
          }
        }
        reportActiveSheetToMain(currentWb, safeSheetIndexRef.current)
      })
      .catch(() => {
        if (!cancelled) {
          reportActiveSheetToMain(historyRef.current.present, safeSheetIndexRef.current)
        }
      })
    return () => {
      cancelled = true
    }
  }, [rpc, file.path, reportActiveSheetToMain])

  // Subscribe to live sheet-switch events emitted by Pi tools (excel_open_sheet / setActiveSheet).
  useEffect(() => {
    if (!rpc?.onEvent) return
    const currentRel = normalizePosixRelPath(file.path)
    return rpc.onEvent((event) => {
      if (event.event !== SPREADSHEET_SELECT_SHEET_EVENT) return
      const payload = event.payload as Partial<SpreadsheetSelectSheetPayload> | undefined
      if (!payload || typeof payload.relPath !== 'string') return
      if (normalizePosixRelPath(payload.relPath) !== currentRel) return

      const currentWb = historyRef.current.present
      const targetIdx = resolveSheetTargetIndex(currentWb, payload.sheetName, payload.sheetIndex)
      if (targetIdx !== null) {
        switchSheetRef.current(targetIdx)
        return
      }
      // Sheet may not be in currentWb yet if a disk reload is still in flight; persist target so reload lands on it.
      if (typeof payload.sheetName === 'string' && payload.sheetName.length > 0) {
        saveSpreadsheetSheetState(projectPath, file.path, {
          sheetName: payload.sheetName,
          sheetIndex:
            typeof payload.sheetIndex === 'number' && Number.isInteger(payload.sheetIndex) && payload.sheetIndex >= 0
              ? payload.sheetIndex
              : 0
        })
      }
    })
  }, [rpc, projectPath, file.path])

  const handleAddSheet = useCallback((): void => {
    const next = addSheet(workbook)
    commitWorkbook(next)
    persistActiveSheet(next, next.activeSheetIndex ?? next.sheets.length - 1)
    setAnchor({ row: 0, col: 0 })
    setFocusCell({ row: 0, col: 0 })
  }, [workbook, commitWorkbook, persistActiveSheet])

  const clearSheetDrag = useCallback((): void => {
    draggingSheetIdxRef.current = null
    dropSheetSlotRef.current = null
    setDraggingSheetIdx(null)
    setDropSheetSlot(null)
  }, [])

  const handleReorderSheet = useCallback(
    (fromIndex: number, dropSlot: number): void => {
      if (dropSlot === fromIndex || dropSlot === fromIndex + 1) return
      const toIndex = dropSlot > fromIndex ? dropSlot - 1 : dropSlot
      if (editingRef.current) {
        commitInlineEdit()
      }
      const baseWb =
        workbook.activeSheetIndex === safeSheetIndex
          ? workbook
          : { ...workbook, activeSheetIndex: safeSheetIndex }
      const next = reorderSheet(baseWb, fromIndex, toIndex)
      if (next === baseWb) return
      commitWorkbook(next)
      persistActiveSheet(next, next.activeSheetIndex ?? 0)
    },
    [workbook, safeSheetIndex, commitInlineEdit, commitWorkbook, persistActiveSheet]
  )

  const beginSheetRename = useCallback(
    (sheetIndex: number): void => {
      const sheet = workbook.sheets[sheetIndex]
      if (!sheet) return
      setContextMenu(null)
      setRenamingSheetIdx(sheetIndex)
      setRenameDraft(sheet.name)
    },
    [workbook.sheets]
  )

  const commitSheetRename = useCallback((): void => {
    if (renamingSheetIdx === null) return
    const targetIdx = renamingSheetIdx
    const trimmed = renameDraft.trim()
    setRenamingSheetIdx(null)
    if (!trimmed) return
    const currentName = workbook.sheets[targetIdx]?.name
    if (trimmed === currentName) return

    const duplicate = workbook.sheets.some(
      (s, idx) => idx !== targetIdx && s.name.toLowerCase() === trimmed.toLowerCase()
    )
    if (duplicate) {
      onErrorRef.current?.(`A sheet named "${trimmed}" already exists.`)
      return
    }
    const next = renameSheet(workbook, targetIdx, trimmed)
    commitWorkbook(next)
    if (targetIdx === safeSheetIndex) {
      persistActiveSheet(next, safeSheetIndex)
    }
  }, [renamingSheetIdx, renameDraft, workbook, commitWorkbook, safeSheetIndex, persistActiveSheet])

  const handleDuplicateSheet = useCallback(
    (sheetIndex: number): void => {
      setContextMenu(null)
      const next = duplicateSheet(workbook, sheetIndex)
      commitWorkbook(next)
      persistActiveSheet(next, next.activeSheetIndex ?? sheetIndex + 1)
    },
    [workbook, commitWorkbook, persistActiveSheet]
  )

  const handleDeleteSheet = useCallback(
    (sheetIndex: number): void => {
      setContextMenu(null)
      if (workbook.sheets.length <= 1) return
      const next = deleteSheet(workbook, sheetIndex)
      commitWorkbook(next)
      persistActiveSheet(next, next.activeSheetIndex ?? 0)
      setAnchor({ row: 0, col: 0 })
      setFocusCell({ row: 0, col: 0 })
    },
    [workbook, commitWorkbook, persistActiveSheet]
  )

  // Windowed visible row/column ranges.
  const visibleWindow = useMemo(() => {
    const viewTop = Math.max(0, viewport.scrollTop)
    const viewBottom = viewTop + viewport.height
    const viewLeft = Math.max(0, viewport.scrollLeft)
    const viewRight = viewLeft + viewport.width

    const startRow = Math.max(0, findOffsetIndex(rowOffsets, viewTop) - ROW_OVERSCAN)
    const endRow = Math.min(totalRows - 1, findOffsetIndex(rowOffsets, viewBottom) + ROW_OVERSCAN)
    const startCol = Math.max(0, findOffsetIndex(colOffsets, viewLeft) - COL_OVERSCAN)
    const endCol = Math.min(totalCols - 1, findOffsetIndex(colOffsets, viewRight) + COL_OVERSCAN)

    return { startRow, endRow, startCol, endCol }
  }, [viewport, rowOffsets, colOffsets, totalRows, totalCols])

  // Collect visible cell descriptors (skipping covered cells, including overlapping merged anchors).
  const visibleCells = useMemo(() => {
    const items: Array<{
      row: number
      col: number
      endRow: number
      endCol: number
      address: string
      left: number
      top: number
      width: number
      height: number
    }> = []
    const addedAnchors = new Set<string>()

    const pushCell = (row: number, col: number, merge?: SpreadsheetMergeRange): void => {
      const endRow = merge ? Math.min(merge.endRow, totalRows - 1) : row
      const endCol = merge ? Math.min(merge.endCol, totalCols - 1) : col
      const left = colOffsets[col] ?? 0
      const top = rowOffsets[row] ?? 0
      const width = (colOffsets[endCol + 1] ?? left + DEFAULT_COL_WIDTH) - left
      const height = (rowOffsets[endRow + 1] ?? top + DEFAULT_ROW_HEIGHT) - top
      if (height <= 0 || width <= 0) return
      items.push({
        row,
        col,
        endRow,
        endCol,
        address: formatCellRef(row, col),
        left,
        top,
        width,
        height
      })
    }

    // Ensure merged cells whose body overlaps the viewport or frozen bands are rendered even if scrolled past.
    for (const merge of activeSheet.merges) {
      const inScrollRow = merge.endRow >= visibleWindow.startRow && merge.startRow <= visibleWindow.endRow
      const inScrollCol = merge.endCol >= visibleWindow.startCol && merge.startCol <= visibleWindow.endCol
      const inFrozenRow = frozenRows > 0 && merge.startRow < frozenRows
      const inFrozenCol = frozenCols > 0 && merge.startCol < frozenCols
      if ((inScrollRow || inFrozenRow) && (inScrollCol || inFrozenCol)) {
        const key = `${merge.startRow}:${merge.startCol}`
        addedAnchors.add(key)
        pushCell(merge.startRow, merge.startCol, merge)
      }
    }

    const pushRowColBand = (rStart: number, rEnd: number, cStart: number, cEnd: number): void => {
      for (let r = rStart; r <= rEnd; r++) {
        if (hiddenRowSet.has(r)) continue
        for (let c = cStart; c <= cEnd; c++) {
          if (hiddenColSet.has(c)) continue
          const key = `${r}:${c}`
          if (addedAnchors.has(key) || mergeLookup.coveredSet.has(key)) continue
          addedAnchors.add(key)
          const merge = mergeLookup.anchorMap.get(key)
          pushCell(r, c, merge)
        }
      }
    }

    // Frozen corner, frozen top rows, frozen left cols, and scrolled body
    if (frozenRows > 0 && frozenCols > 0) {
      pushRowColBand(0, frozenRows - 1, 0, frozenCols - 1)
    }
    if (frozenRows > 0) {
      pushRowColBand(0, frozenRows - 1, Math.max(frozenCols, visibleWindow.startCol), visibleWindow.endCol)
    }
    if (frozenCols > 0) {
      pushRowColBand(Math.max(frozenRows, visibleWindow.startRow), visibleWindow.endRow, 0, frozenCols - 1)
    }
    pushRowColBand(
      Math.max(frozenRows, visibleWindow.startRow),
      visibleWindow.endRow,
      Math.max(frozenCols, visibleWindow.startCol),
      visibleWindow.endCol
    )

    return items
  }, [
    visibleWindow,
    activeSheet.merges,
    mergeLookup,
    colOffsets,
    rowOffsets,
    totalRows,
    totalCols,
    hiddenRowSet,
    hiddenColSet,
    frozenRows,
    frozenCols
  ])

  const cfResults = useMemo(
    () => evaluateSheetConditionalFormats(workbook, safeSheetIndex, visibleCells),
    [workbook, safeSheetIndex, visibleCells]
  )

  const hasSelectionConditionalFormats = useMemo(() => {
    const rules = activeSheet.conditionalFormats
    if (!rules || rules.length === 0) return false
    return rules.some((rule) =>
      rule.ranges.some(
        (r) =>
          r.startRow <= selection.endRow &&
          r.endRow >= selection.startRow &&
          r.startCol <= selection.endCol &&
          r.endCol >= selection.startCol
      )
    )
  }, [activeSheet.conditionalFormats, selection])

  const visibleCols = useMemo(() => {
    const cols: number[] = []
    const added = new Set<number>()
    for (let c = 0; c < frozenCols; c++) {
      if (!hiddenColSet.has(c)) {
        cols.push(c)
        added.add(c)
      }
    }
    for (let c = visibleWindow.startCol; c <= visibleWindow.endCol; c++) {
      if (!hiddenColSet.has(c) && !added.has(c)) cols.push(c)
    }
    return cols
  }, [visibleWindow.startCol, visibleWindow.endCol, hiddenColSet, frozenCols])

  const visibleRows = useMemo(() => {
    const rows: number[] = []
    const added = new Set<number>()
    for (let r = 0; r < frozenRows; r++) {
      if (!hiddenRowSet.has(r)) {
        rows.push(r)
        added.add(r)
      }
    }
    for (let r = visibleWindow.startRow; r <= visibleWindow.endRow; r++) {
      if (!hiddenRowSet.has(r) && !added.has(r)) rows.push(r)
    }
    return rows
  }, [visibleWindow.startRow, visibleWindow.endRow, hiddenRowSet, frozenRows])

  const activeCellBox = useMemo(() => {
    const merge = findContainingMerge(activeSheet.merges, anchor.row, anchor.col)
    const r0 = merge ? merge.startRow : anchor.row
    const c0 = merge ? merge.startCol : anchor.col
    const r1 = merge ? Math.min(merge.endRow, totalRows - 1) : anchor.row
    const c1 = merge ? Math.min(merge.endCol, totalCols - 1) : anchor.col
    const left = colOffsets[c0] ?? 0
    const top = rowOffsets[r0] ?? 0
    const right = colOffsets[c1 + 1] ?? left + DEFAULT_COL_WIDTH
    const bottom = rowOffsets[r1 + 1] ?? top + DEFAULT_ROW_HEIGHT
    return {
      left,
      top,
      width: Math.max(1, right - left),
      height: Math.max(1, bottom - top)
    }
  }, [activeSheet.merges, anchor.row, anchor.col, colOffsets, rowOffsets, totalRows, totalCols])

  const isMultiCellSelection =
    selection.startRow !== selection.endRow || selection.startCol !== selection.endCol
  const isMergedSelected = hasOverlappingMerge(activeSheet.merges, selection)
  const modSymbol = isMacPlatform() ? '⌘' : 'Ctrl+'

  const frozenVisibleCols = visibleCols.filter((c) => c < frozenCols)
  const scrollVisibleCols = visibleCols.filter((c) => c >= frozenCols)
  const frozenVisibleRows = visibleRows.filter((r) => r < frozenRows)
  const scrollVisibleRows = visibleRows.filter((r) => r >= frozenRows)

  const cornerCells: typeof visibleCells = []
  const topRowCells: typeof visibleCells = []
  const leftColCells: typeof visibleCells = []
  const bodyCells: typeof visibleCells = []
  for (const item of visibleCells) {
    if (item.row < frozenRows && item.col < frozenCols) {
      cornerCells.push(item)
    } else if (item.row < frozenRows) {
      topRowCells.push(item)
    } else if (item.col < frozenCols) {
      leftColCells.push(item)
    } else {
      bodyCells.push(item)
    }
  }

  type GridQuadrant = 'corner' | 'topRows' | 'leftCols' | 'body'
  const hasFrozenRows = frozenRows > 0 && frozenHeight > 0
  const hasFrozenCols = frozenCols > 0 && frozenWidth > 0
  const activeCellQuadrant: GridQuadrant =
    hasFrozenRows &&
    hasFrozenCols &&
    activeCellAnchor.row < frozenRows &&
    activeCellAnchor.col < frozenCols
      ? 'corner'
      : hasFrozenRows && activeCellAnchor.row < frozenRows
        ? 'topRows'
        : hasFrozenCols && activeCellAnchor.col < frozenCols
          ? 'leftCols'
          : 'body'

  const renderColHeader = (c: number, inFrozenStrip: boolean) => {
    const left = (inFrozenStrip ? 0 : ROW_HEADER_WIDTH) + (colOffsets[c] ?? 0)
    const width = (colOffsets[c + 1] ?? (colOffsets[c] ?? 0) + DEFAULT_COL_WIDTH) - (colOffsets[c] ?? 0)
    const isSelected = c >= selection.startCol && c <= selection.endCol
    const hasHiddenRight = hiddenColSet.has(c + 1)
    const hasHiddenLeft = c > 0 && hiddenColSet.has(c - 1)
    return (
      <div
        key={c}
        className={`sheet-col-header${isSelected ? ' selected' : ''}${
          hasHiddenRight ? ' hidden-gap-right' : ''
        }${hasHiddenLeft ? ' hidden-gap-left' : ''}`}
        style={{ left, width, height: COL_HEADER_HEIGHT }}
        role="columnheader"
        data-col-header={c}
        onClick={(event) => {
          if (editingRef.current) commitInlineEdit()
          if (event.shiftKey) {
            selectRange({ row: 0, col: anchor.col }, { row: totalRows - 1, col: c }, false)
          } else {
            selectRange({ row: 0, col: c }, { row: totalRows - 1, col: c }, false)
          }
          viewportRef.current?.focus()
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          if (editingRef.current) commitInlineEdit()
          const keepMultiSelection =
            selection.startRow === 0 &&
            selection.endRow === totalRows - 1 &&
            c >= selection.startCol &&
            c <= selection.endCol
          if (!keepMultiSelection) {
            selectRange({ row: 0, col: c }, { row: totalRows - 1, col: c }, false)
          }
          const pos = clampMenuCoords(event.clientX, event.clientY)
          setContextMenu({ kind: 'col', x: pos.x, y: pos.y, col: c })
        }}
      >
        <span>{colIndexToLetters(c)}</span>
        <div
          className="sheet-col-resize-handle"
          onMouseDown={(event) => startColResize(c, event)}
          onDoubleClick={(event) => handleColAutoFit(c, event)}
          onClick={(event) => event.stopPropagation()}
        />
      </div>
    )
  }

  const renderRowHeader = (r: number) => {
    const top = rowOffsets[r] ?? 0
    const height = (rowOffsets[r + 1] ?? top + DEFAULT_ROW_HEIGHT) - top
    const isSelected = r >= selection.startRow && r <= selection.endRow
    const isFilteredRow =
      hasFiltersActive &&
      autoFilter !== undefined &&
      r > autoFilter.range.startRow &&
      r <= autoFilter.range.endRow
    const hasHiddenBelow = hiddenRowSet.has(r + 1)
    const hasHiddenAbove = r > 0 && hiddenRowSet.has(r - 1)
    return (
      <div
        key={r}
        className={`sheet-row-header${isSelected ? ' selected' : ''}${
          isFilteredRow ? ' filtered' : ''
        }${hasHiddenBelow ? ' hidden-gap-below' : ''}${
          hasHiddenAbove ? ' hidden-gap-above' : ''
        }`}
        style={{ top, width: ROW_HEADER_WIDTH, height }}
        role="rowheader"
        data-row-header={r}
        onClick={(event) => {
          if (editingRef.current) commitInlineEdit()
          if (event.shiftKey) {
            selectRange({ row: anchor.row, col: 0 }, { row: r, col: totalCols - 1 }, false)
          } else {
            selectRange({ row: r, col: 0 }, { row: r, col: totalCols - 1 }, false)
          }
          viewportRef.current?.focus()
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          if (editingRef.current) commitInlineEdit()
          const keepMultiSelection =
            selection.startCol === 0 &&
            selection.endCol === totalCols - 1 &&
            r >= selection.startRow &&
            r <= selection.endRow
          if (!keepMultiSelection) {
            selectRange({ row: r, col: 0 }, { row: r, col: totalCols - 1 }, false)
          }
          const pos = clampMenuCoords(event.clientX, event.clientY)
          setContextMenu({ kind: 'row', x: pos.x, y: pos.y, row: r })
        }}
      >
        <span>{r + 1}</span>
        <div
          className="sheet-row-resize-handle"
          onMouseDown={(event) => startRowResize(r, event)}
          onDoubleClick={(event) => handleRowAutoFit(r, event)}
          onClick={(event) => event.stopPropagation()}
        />
      </div>
    )
  }

  const renderCellItem = (item: (typeof visibleCells)[number]) => {
    const cell = activeSheet.cells[item.address]
    const style = cell?.style
    const cellTable = findTableAtCell(activeSheet, item.row, item.col)
    const tableStyle = cellTable
      ? resolveTableCellStyle(activeSheet, item.row, item.col, effectiveTheme, hiddenRowSet)
      : null
    const cf = cfResults.get(item.address)
    const cfStyle = cf?.style
    const hideValue = cf?.dataBar?.showValue === false || cf?.icon?.showValue === false
    const display = hideValue
      ? ''
      : cfStyle?.numFmt && cell?.value !== undefined && cell.value !== null
        ? formatCellDisplay(cell.value, cfStyle.numFmt)
        : getCellDisplayText(cell)
    const isNumeric = typeof cell?.value === 'number'
    const align = style?.align ?? (isNumeric ? 'right' : 'left')
    const isSelected =
      item.endRow >= selection.startRow &&
      item.row <= selection.endRow &&
      item.endCol >= selection.startCol &&
      item.col <= selection.endCol
    const isMatch = findMatchSet.has(item.address)
    const isCurrentMatch = currentMatchAddress === item.address

    const effBold =
      cfStyle?.bold !== undefined
        ? cfStyle.bold
        : style?.bold !== undefined
          ? style.bold
          : Boolean(tableStyle?.bold)
    const effItalic =
      cfStyle?.italic !== undefined
        ? cfStyle.italic
        : style?.italic !== undefined
          ? style.italic
          : Boolean(tableStyle?.italic)
    const effUnderline = cfStyle?.underline !== undefined ? cfStyle.underline : Boolean(style?.underline)
    const effStrike = cfStyle?.strike !== undefined ? cfStyle.strike : Boolean(style?.strike)

    const textDecorationParts: string[] = []
    if (effUnderline) textDecorationParts.push('underline')
    if (effStrike) textDecorationParts.push('line-through')
    const textDecoration = textDecorationParts.length > 0 ? textDecorationParts.join(' ') : undefined
    const scaledFontSize = style?.fontSize
      ? `${Math.round(style.fontSize * (12.5 / 11) * 10) / 10}px`
      : undefined

    const isTableFilterHeader =
      cellTable !== null &&
      cellTable.headerRowCount > 0 &&
      cellTable.showFilterButton !== false &&
      item.row === cellTable.range.startRow
    const isSheetFilterHeader =
      !isTableFilterHeader &&
      autoFilter !== undefined &&
      item.row === autoFilter.range.startRow &&
      item.col >= autoFilter.range.startCol &&
      item.col <= autoFilter.range.endCol
    const isFilterHeader = isTableFilterHeader || isSheetFilterHeader
    const activeFilterSource = isTableFilterHeader ? cellTable!.autoFilter : autoFilter
    const colHasFilter = isFilterHeader && Boolean(activeFilterSource?.columns[item.col])
    const colSort =
      isFilterHeader && activeFilterSource?.sort?.col === item.col
        ? activeFilterSource.sort
        : undefined
    const colFilterMenuOpen =
      isFilterHeader &&
      autoFilterMenu?.col === item.col &&
      (isTableFilterHeader ? autoFilterMenu.tableId === cellTable!.id : autoFilterMenu.tableId === undefined)
    const isTableTotalsCell =
      cellTable !== null &&
      cellTable.totalsRowCount > 0 &&
      item.row === cellTable.range.endRow &&
      item.row === activeCellAnchor.row &&
      item.col === activeCellAnchor.col &&
      !editing
    const isTableBottomRight =
      cellTable !== null &&
      item.row === cellTable.range.endRow &&
      item.col === cellTable.range.endCol
    const invalidReason = showInvalidHighlight ? invalidCellsMap.get(item.address) : undefined
    const isDvDropdownCell =
      item.row === activeCellAnchor.row &&
      item.col === activeCellAnchor.col &&
      activeCellValidation?.type === 'list' &&
      activeCellValidation.showDropDown !== false &&
      !editing

    const indentLevel = style?.indent && style.indent > 0 ? style.indent : 0
    const baseRightPad =
      isFilterHeader && isDvDropdownCell
        ? 44
        : isDvDropdownCell || isTableTotalsCell
          ? 24
          : isFilterHeader
            ? 22
            : 6
    const paddingLeft = indentLevel > 0 && align !== 'right' ? 6 + indentLevel * 12 : undefined
    const paddingRight =
      indentLevel > 0 && align === 'right' ? baseRightPad + indentLevel * 12 : undefined

    const effColor = cfStyle?.color || style?.color || cf?.autoContrastText || tableStyle?.color || undefined
    const effFill = cfStyle?.fill || style?.fill || tableStyle?.fill || undefined

    const inlineStyle: CSSProperties = {
      left: item.left,
      top: item.top,
      width: item.width,
      height: item.height,
      fontWeight: effBold ? 700 : undefined,
      fontStyle: effItalic ? 'italic' : undefined,
      textDecoration,
      fontSize: scaledFontSize,
      fontFamily: style?.fontFamily || undefined,
      color: effColor,
      backgroundColor: effFill,
      paddingLeft,
      paddingRight,
      borderTop: borderSideToCss(cfStyle?.borders?.top ?? style?.borders?.top ?? tableStyle?.borders?.top),
      borderRight: borderSideToCss(cfStyle?.borders?.right ?? style?.borders?.right ?? tableStyle?.borders?.right),
      borderBottom: borderSideToCss(cfStyle?.borders?.bottom ?? style?.borders?.bottom ?? tableStyle?.borders?.bottom),
      borderLeft: borderSideToCss(cfStyle?.borders?.left ?? style?.borders?.left ?? tableStyle?.borders?.left)
    }

    const valignClass = style?.valign
      ? `valign-${style.valign}`
      : style?.wrap
        ? ''
        : 'valign-middle'

    const classNames = [
      'sheet-cell',
      `align-${align}`,
      style?.wrap ? 'wrap' : '',
      valignClass,
      isFilterHeader ? 'has-filter-btn' : '',
      isDvDropdownCell ? 'has-dv-btn' : '',
      invalidReason ? 'sheet-cell-invalid' : '',
      isCurrentMatch ? 'match-current' : isMatch ? 'match' : ''
    ]
      .filter(Boolean)
      .join(' ')

    return (
      <div
        key={item.address}
        role="gridcell"
        className={classNames}
        style={inlineStyle}
        data-cell={item.address}
        data-row={item.row}
        data-col={item.col}
        title={invalidReason}
        aria-selected={isSelected}
        onMouseDown={(event) => {
          if (event.button !== 0) return
          event.preventDefault()
          setContextMenu(null)
          setColorMenu(null)
          setBordersMenuOpen(false)
          setFormatMenuOpen(false)
          setFreezeMenuOpen(false)
          setAutoFilterMenu(null)
          setDvDropdown(null)
          setTotalsMenu(null)
          setSelectedChartId(null)
          if (editingRef.current) {
            if (canFormulaPick(editingRef.current)) {
              formulaPickAnchorRef.current = { row: item.row, col: item.col }
              applyPickedFormulaRange({
                startRow: item.row,
                startCol: item.col,
                endRow: item.endRow,
                endCol: item.endCol
              })
              const onPickUp = (): void => {
                window.removeEventListener('mouseup', onPickUp)
                formulaPickAnchorRef.current = null
              }
              window.addEventListener('mouseup', onPickUp)
              return
            }
            if (
              editingRef.current.originSheetIdx === safeSheetIndexRef.current &&
              editingRef.current.row === item.row &&
              editingRef.current.col === item.col
            ) {
              return
            }
            commitInlineEdit()
          }
          didMouseDownRef.current = true
          isDraggingRef.current = true
          hasDraggedRef.current = false
          dragStartPointRef.current = { x: event.clientX, y: event.clientY }
          if (event.shiftKey) {
            const nextFocus = { row: item.endRow, col: item.endCol }
            setFocusCell(nextFocus)
            selectionRef.current = normalizeRange(anchor, nextFocus)
          } else {
            const nextAnchor = { row: item.row, col: item.col }
            const nextFocus = { row: item.endRow, col: item.endCol }
            setAnchor(nextAnchor)
            setFocusCell(nextFocus)
            selectionRef.current = normalizeRange(nextAnchor, nextFocus)
          }
          viewportRef.current?.focus()
        }}
        onMouseEnter={(event) => {
          if (formulaPickAnchorRef.current && editingRef.current) {
            if ((event.buttons & 1) === 0) {
              formulaPickAnchorRef.current = null
              return
            }
            if (editorRootRef.current?.closest('[inert]')) return
            const picked = normalizeRange(formulaPickAnchorRef.current, {
              row: item.endRow,
              col: item.endCol
            })
            applyPickedFormulaRange(picked)
            return
          }
          if (fillDragRef.current) {
            const nextPreview = computeSnappedFillPreview(
              fillDragRef.current.sourceRange,
              item.endRow,
              item.endCol
            )
            const nextState = { sourceRange: fillDragRef.current.sourceRange, previewRange: nextPreview }
            fillDragRef.current = nextState
            setFillDrag(nextState)
            return
          }
          if (!isDraggingRef.current) return
          if ((event.buttons & 1) === 0) {
            isDraggingRef.current = false
            hasDraggedRef.current = false
            dragStartPointRef.current = null
            return
          }
          const start = dragStartPointRef.current
          if (!hasDraggedRef.current && start) {
            if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_SELECT_THRESHOLD_PX) {
              return
            }
            hasDraggedRef.current = true
          }
          const nextFocus = { row: item.endRow, col: item.endCol }
          setFocusCell(nextFocus)
          selectionRef.current = normalizeRange(anchor, nextFocus)
        }}
        onMouseMove={(event) => {
          if (!isDraggingRef.current || hasDraggedRef.current) return
          if ((event.buttons & 1) === 0) {
            isDraggingRef.current = false
            dragStartPointRef.current = null
            return
          }
          const start = dragStartPointRef.current
          if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) >= DRAG_SELECT_THRESHOLD_PX) {
            hasDraggedRef.current = true
            const nextFocus = { row: item.endRow, col: item.endCol }
            setFocusCell(nextFocus)
            selectionRef.current = normalizeRange(anchor, nextFocus)
          }
        }}
        onClick={(event) => {
          if (didMouseDownRef.current) {
            didMouseDownRef.current = false
            return
          }
          // Handles synthetic click events (e.g. React Testing Library fireEvent.click).
          setContextMenu(null)
          if (editingRef.current) commitInlineEdit()
          if (event.shiftKey) {
            selectRange(anchor, { row: item.endRow, col: item.endCol }, false)
          } else {
            selectRange(
              { row: item.row, col: item.col },
              { row: item.endRow, col: item.endCol },
              false
            )
          }
          viewportRef.current?.focus()
        }}
        onDoubleClick={() => {
          startInlineEdit(item.row, item.col)
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          if (editingRef.current) commitInlineEdit()
          const inside =
            item.row >= selection.startRow &&
            item.row <= selection.endRow &&
            item.col >= selection.startCol &&
            item.col <= selection.endCol
          if (!inside) {
            selectRange(
              { row: item.row, col: item.col },
              { row: item.endRow, col: item.endCol },
              false
            )
          }
          const pos = clampMenuCoords(event.clientX, event.clientY)
          setContextMenu({ kind: 'cell', x: pos.x, y: pos.y, row: item.row, col: item.col })
        }}
      >
        {cf?.dataBar && (
          <span
            className="sheet-cf-databar"
            aria-hidden="true"
            style={{
              width: `${Math.round(cf.dataBar.ratio * 1000) / 10}%`,
              backgroundColor: `color-mix(in srgb, ${cf.dataBar.color} 38%, transparent)`,
              borderRight: `1.5px solid ${cf.dataBar.color}`
            }}
          />
        )}
        {cf?.icon && (
          <span className="sheet-cf-icon" aria-hidden="true">
            <CfIconSvg set={cf.icon.set} index={cf.icon.index} count={cf.icon.count} />
          </span>
        )}
        <span className="sheet-cell-text">{display}</span>
        {isDvDropdownCell && (
          <button
            type="button"
            className={`sheet-dv-dropdown-btn${isFilterHeader ? ' with-filter' : ''}${
              dvDropdown?.row === item.row && dvDropdown?.col === item.col ? ' open' : ''
            }`}
            aria-label="Open dropdown list"
            aria-expanded={dvDropdown?.row === item.row && dvDropdown?.col === item.col}
            aria-haspopup="listbox"
            title="Select from list (Alt+Down)"
            onMouseDown={(event) => {
              event.preventDefault()
              event.stopPropagation()
            }}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              if (editingRef.current) commitInlineEdit()
              setContextMenu(null)
              setColorMenu(null)
              setAutoFilterMenu(null)
              if (dvDropdown?.row === item.row && dvDropdown?.col === item.col) {
                setDvDropdown(null)
                return
              }
              const cellEl = (event.currentTarget as HTMLButtonElement).parentElement
              const rect = cellEl?.getBoundingClientRect()
              setDvDropdown({
                row: item.row,
                col: item.col,
                x: rect ? rect.left : event.clientX,
                y: rect ? rect.bottom + 2 : event.clientY + 4,
                minWidth: rect ? Math.max(rect.width, 160) : 180
              })
            }}
          >
            <Icon name="chevronDown" size={11} />
          </button>
        )}
        {isFilterHeader && (
          <button
            type="button"
            className={`sheet-filter-trigger${colHasFilter ? ' filtered' : ''}${
              colSort ? ' sorted' : ''
            }${colFilterMenuOpen ? ' open' : ''}`}
            aria-label={`Filter column ${display || colIndexToLetters(item.col)}`}
            aria-expanded={colFilterMenuOpen}
            aria-haspopup="dialog"
            title={
              colHasFilter
                ? 'Filter active — click to edit filter or sort'
                : 'Click to filter or sort column'
            }
            onMouseDown={(event) => {
              event.preventDefault()
              event.stopPropagation()
            }}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              if (editingRef.current) commitInlineEdit()
              setContextMenu(null)
              setColorMenu(null)
              setTotalsMenu(null)
              const targetTableId = isTableFilterHeader ? cellTable!.id : undefined
              if (autoFilterMenu?.col === item.col && autoFilterMenu.tableId === targetTableId) {
                setAutoFilterMenu(null)
                return
              }
              const rect = (event.currentTarget as HTMLButtonElement).getBoundingClientRect()
              const pos = clampMenuCoords(rect.right - 268, rect.bottom + 4, 276, 440)
              setAutoFilterMenu({
                col: item.col,
                x: pos.x,
                y: pos.y,
                ...(targetTableId !== undefined ? { tableId: targetTableId } : {})
              })
            }}
          >
            {colHasFilter ? (
              <Icon name="filter" size={11} />
            ) : colSort?.kind === 'value' && colSort.direction === 'asc' ? (
              <Icon name="sortAsc" size={11} />
            ) : colSort?.kind === 'value' && colSort.direction === 'desc' ? (
              <Icon name="sortDesc" size={11} />
            ) : (
              <Icon name="chevronDown" size={11} />
            )}
          </button>
        )}
        {isTableTotalsCell && cellTable && (
          <button
            type="button"
            className={`sheet-table-totals-trigger${
              totalsMenu?.tableId === cellTable.id && totalsMenu.col === item.col ? ' open' : ''
            }`}
            aria-label="Totals function"
            aria-expanded={totalsMenu?.tableId === cellTable.id && totalsMenu.col === item.col}
            aria-haspopup="menu"
            title="Choose Totals Row aggregation function"
            onMouseDown={(event) => {
              event.preventDefault()
              event.stopPropagation()
            }}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              if (editingRef.current) commitInlineEdit()
              setContextMenu(null)
              setColorMenu(null)
              setAutoFilterMenu(null)
              setDvDropdown(null)
              if (totalsMenu?.tableId === cellTable.id && totalsMenu.col === item.col) {
                setTotalsMenu(null)
                return
              }
              const rect = (event.currentTarget as HTMLButtonElement).getBoundingClientRect()
              const pos = clampMenuCoords(rect.left - 110, rect.bottom + 4, 156, 260)
              setTotalsMenu({
                tableId: cellTable.id,
                colIndex: item.col - cellTable.range.startCol,
                row: item.row,
                col: item.col,
                x: pos.x,
                y: pos.y
              })
            }}
          >
            <Icon name="chevronDown" size={11} />
          </button>
        )}
        {isTableBottomRight && <span className="sheet-table-resize-grip" aria-hidden="true" />}
      </div>
    )
  }

  const formulaHighlights = useMemo(() => {
    if (!editing || !editing.value.trimStart().startsWith('=')) return []
    const originName = workbook.sheets[editing.originSheetIdx]?.name ?? activeSheet.name
    return extractFormulaReferenceHighlights(editing.value, activeSheet.name, originName)
  }, [editing, workbook.sheets, activeSheet.name])

  const renderQuadrantOverlays = (quadrant: GridQuadrant) => {
    const qStartRow = quadrant === 'corner' || quadrant === 'topRows' ? 0 : frozenRows
    const qEndRow = quadrant === 'corner' || quadrant === 'topRows' ? frozenRows - 1 : totalRows - 1
    const qStartCol = quadrant === 'corner' || quadrant === 'leftCols' ? 0 : frozenCols
    const qEndCol = quadrant === 'corner' || quadrant === 'leftCols' ? frozenCols - 1 : totalCols - 1

    const clipRangeToQuadrant = (
      r: CellRange
    ): { left: number; top: number; width: number; height: number } | null => {
      if (qStartRow > qEndRow || qStartCol > qEndCol) return null
      const r0 = Math.max(r.startRow, qStartRow)
      const r1 = Math.min(r.endRow, qEndRow)
      const c0 = Math.max(r.startCol, qStartCol)
      const c1 = Math.min(r.endCol, qEndCol)
      if (r0 > r1 || c0 > c1) return null
      const left = colOffsets[c0] ?? 0
      const right = colOffsets[Math.min(c1 + 1, totalCols)] ?? left + DEFAULT_COL_WIDTH
      const top = rowOffsets[r0] ?? 0
      const bottom = rowOffsets[Math.min(r1 + 1, totalRows)] ?? top + DEFAULT_ROW_HEIGHT
      if (right <= left || bottom <= top) return null
      return { left, top, width: right - left, height: bottom - top }
    }

    const clippedSelection = isMultiCellSelection ? clipRangeToQuadrant(selection) : null
    const clippedCutOutline =
      cutOutline && cutOutline.sheetIndex === safeSheetIndex
        ? clipRangeToQuadrant(cutOutline.range)
        : null

    const clippedFillPreview =
      fillDrag &&
      (fillDrag.previewRange.startRow !== fillDrag.sourceRange.startRow ||
        fillDrag.previewRange.endRow !== fillDrag.sourceRange.endRow ||
        fillDrag.previewRange.startCol !== fillDrag.sourceRange.startCol ||
        fillDrag.previewRange.endCol !== fillDrag.sourceRange.endCol)
        ? clipRangeToQuadrant(fillDrag.previewRange)
        : null

    const handleInTop = selection.endRow < frozenRows
    const handleInLeft = selection.endCol < frozenCols
    const handleQuadrant: GridQuadrant =
      handleInTop && handleInLeft
        ? 'corner'
        : handleInTop
          ? 'topRows'
          : handleInLeft
            ? 'leftCols'
            : 'body'
    const ownsFillHandle = !editing && quadrant === handleQuadrant
    const fillHandleRight =
      colOffsets[Math.min(selection.endCol + 1, totalCols)] ?? activeCellBox.left + activeCellBox.width
    const fillHandleBottom =
      rowOffsets[Math.min(selection.endRow + 1, totalRows)] ?? activeCellBox.top + activeCellBox.height

    const ownsActive = quadrant === activeCellQuadrant
    const isViewingOriginSheet = !editing || safeSheetIndex === editing.originSheetIdx
    const editLineCount = editing ? editing.value.split('\n').length : 1
    const editorHeight =
      editLineCount > 1 ? Math.max(activeCellBox.height, editLineCount * 18 + 8) : activeCellBox.height

    return (
      <>
        {clippedSelection && (
          <div
            className="sheet-selection-rect"
            style={{
              left: clippedSelection.left,
              top: clippedSelection.top,
              width: clippedSelection.width,
              height: clippedSelection.height
            }}
          />
        )}

        {clippedCutOutline && (
          <div
            className="sheet-cut-source-rect"
            style={{
              left: clippedCutOutline.left,
              top: clippedCutOutline.top,
              width: clippedCutOutline.width,
              height: clippedCutOutline.height
            }}
          />
        )}

        {formulaHighlights.map((hl, hlIdx) => {
          const box = clipRangeToQuadrant(hl.range)
          if (!box) return null
          return (
            <div
              key={`fhl-${hlIdx}-${hl.colorIndex}-${hl.text}`}
              className="sheet-formula-ref-highlight"
              data-color-index={hl.colorIndex}
              style={{
                left: box.left,
                top: box.top,
                width: box.width,
                height: box.height
              }}
            />
          )
        })}

        {clippedFillPreview && (
          <div
            className="sheet-fill-preview-rect"
            style={{
              left: clippedFillPreview.left,
              top: clippedFillPreview.top,
              width: clippedFillPreview.width,
              height: clippedFillPreview.height
            }}
          />
        )}

        {ownsActive && (
          <div
            className="sheet-active-cell-rect"
            style={{
              left: activeCellBox.left,
              top: activeCellBox.top,
              width: activeCellBox.width,
              height: activeCellBox.height
            }}
          />
        )}

        {ownsFillHandle && (
          <div
            className="sheet-fill-handle"
            style={{
              left: fillHandleRight - 4,
              top: fillHandleBottom - 4
            }}
            title="Drag to fill series (Option/Alt to copy, double-click to fill down)"
            onMouseDown={startFillDrag}
            onDoubleClick={handleFillDoubleClick}
          />
        )}

        {ownsActive && editing && !editing.fromFormulaBar && isViewingOriginSheet && (
          <textarea
            ref={cellEditorRef}
            className={`sheet-cell-editor${editLineCount > 1 ? ' multiline' : ''}`}
            aria-label="Cell editor"
            rows={editLineCount}
            style={{
              left: activeCellBox.left,
              top: activeCellBox.top,
              width: Math.max(activeCellBox.width, 120),
              height: editorHeight
            }}
            value={editing.value}
            onChange={(event) => {
              const val = event.target.value
              pendingFormulaCaretRef.current = null
              setEditing((prev) => {
                if (!prev) return null
                const next = { ...prev, value: val, pickSpan: null }
                editingRef.current = next
                return next
              })
            }}
            onBlur={(event) => {
              if (event.relatedTarget === formulaInputRef.current) return
              if (canFormulaPick(editingRef.current)) return
              commitInlineEdit()
            }}
            onKeyDown={(event) => {
              const mod = event.metaKey || event.ctrlKey
              const lowerKey = event.key.toLowerCase()
              if (mod && (lowerKey === 's' || lowerKey === 'f' || event.code === 'KeyF')) {
                return
              }
              event.stopPropagation()
              if (event.key === 'F4') {
                event.preventDefault()
                handleFormulaF4(event.currentTarget)
                return
              }
              if (event.key === 'Enter' && event.altKey) {
                event.preventDefault()
                const target = event.currentTarget
                const start = target.selectionStart ?? editing.value.length
                const end = target.selectionEnd ?? editing.value.length
                const nextVal = `${editing.value.slice(0, start)}\n${editing.value.slice(end)}`
                setEditing((prev) => (prev ? { ...prev, value: nextVal } : null))
                requestAnimationFrame(() => {
                  if (cellEditorRef.current) {
                    cellEditorRef.current.setSelectionRange(start + 1, start + 1)
                  }
                })
                return
              }
              if (event.key === 'Enter') {
                event.preventDefault()
                commitInlineEdit({ dRow: event.shiftKey ? -1 : 1, dCol: 0 })
              } else if (event.key === 'Tab') {
                event.preventDefault()
                commitInlineEdit({ dRow: 0, dCol: event.shiftKey ? -1 : 1 })
              } else if (event.key === 'Escape') {
                event.preventDefault()
                cancelInlineEdit()
              }
            }}
          />
        )}
      </>
    )
  }

  const showBanner = !bannerDismissed && (file.format === 'xls' || file.warnings.length > 0)
  const nonLegacyWarnings = file.warnings.filter((w) => w.code !== 'legacy-xls')
  const xlsBaseMessage =
    'Legacy .xls (BIFF8) workbook. Convert to .xlsx for modern Excel features and full compatibility.'
  const bannerSummary =
    file.format === 'xls'
      ? nonLegacyWarnings.length > 0
        ? `${xlsBaseMessage} ${nonLegacyWarnings.map((w) => w.message).join(' · ')}`
        : xlsBaseMessage
      : nonLegacyWarnings.length > 0
        ? nonLegacyWarnings.map((w) => w.message).join(' · ')
        : file.warnings.map((w) => w.message).join(' · ')

  const selectionStats = useMemo(() => {
    if (!isMultiCellSelection) return null
    const stats = computeSelectionStats(activeSheet, selection, hiddenRowSet, hiddenColSet)
    return stats.cellCount > 1 && stats.nonEmptyCount > 0 ? stats : null
  }, [isMultiCellSelection, activeSheet, selection, hiddenRowSet, hiddenColSet])

  return (
    <div
      className={`sheet-editor${formatPainter ? ' format-painter-active' : ''}`}
      ref={editorRootRef}
    >
      {showBanner && (
        <Banner
          tone={file.format === 'xlsx' && file.warnings.length > 0 ? 'warn' : 'info'}
          variant="bar"
          icon="warning"
          onDismiss={() => setBannerDismissed(true)}
          actions={
            <>
              {file.format === 'xls' && onConvertToModern && (
                <Button variant="secondary" size="sm" onClick={onConvertToModern}>
                  Convert to .xlsx
                </Button>
              )}
              {file.format === 'xlsx' && file.warnings.length > 0 && onSaveAsCopy && (
                <Button variant="secondary" size="sm" onClick={onSaveAsCopy}>
                  Save a copy
                </Button>
              )}
            </>
          }
        >
          <span className="sheet-banner-text" title={bannerSummary}>
            {bannerSummary}
          </span>
        </Banner>
      )}

      <div
        ref={toolbarRef}
        onMouseDown={(event) => {
          if ((event.target as Element | null)?.closest('button')) {
            event.preventDefault()
          }
        }}
      >
        <Toolbar className="sheet-toolbar" ariaLabel="Spreadsheet formatting">
          <ToolbarGroup>
            <IconButton
              icon="undo"
              size="sm"
              aria-label="Undo"
              tooltip={`Undo (${modSymbol}Z)`}
              disabled={!canUndo(history)}
              onClick={handleUndo}
            />
            <IconButton
              icon="redo"
              size="sm"
              aria-label="Redo"
              tooltip={`Redo (${modSymbol}Shift+Z)`}
              disabled={!canRedo(history)}
              onClick={handleRedo}
            />
          </ToolbarGroup>

          <ToolbarSeparator />

          <ToolbarGroup>
            <IconButton
              size="sm"
              active={Boolean(activeStyle?.bold)}
              aria-label="Bold"
              aria-pressed={Boolean(activeStyle?.bold)}
              tooltip={`Bold (${modSymbol}B)`}
              onClick={() => applyStyle({ bold: !activeStyle?.bold })}
            >
              <strong>B</strong>
            </IconButton>
            <IconButton
              size="sm"
              active={Boolean(activeStyle?.italic)}
              aria-label="Italic"
              aria-pressed={Boolean(activeStyle?.italic)}
              tooltip={`Italic (${modSymbol}I)`}
              onClick={() => applyStyle({ italic: !activeStyle?.italic })}
            >
              <em>I</em>
            </IconButton>
            <IconButton
              size="sm"
              active={Boolean(activeStyle?.underline)}
              aria-label="Underline"
              aria-pressed={Boolean(activeStyle?.underline)}
              tooltip={`Underline (${modSymbol}U)`}
              onClick={() => applyStyle({ underline: !activeStyle?.underline })}
            >
              <span style={{ textDecoration: 'underline' }}>U</span>
            </IconButton>
            <IconButton
              size="sm"
              active={Boolean(activeStyle?.strike)}
              aria-label="Strikethrough"
              aria-pressed={Boolean(activeStyle?.strike)}
              tooltip={`Strikethrough (${modSymbol}⇧X)`}
              onClick={() => applyStyle({ strike: !activeStyle?.strike })}
            >
              <span style={{ textDecoration: 'line-through' }}>S</span>
            </IconButton>
            <IconButton
              size="sm"
              active={Boolean(formatPainter)}
              aria-label="Format Painter"
              aria-pressed={Boolean(formatPainter)}
              tooltip={
                formatPainter?.mode === 'sticky'
                  ? 'Format Painter locked (Esc or click to exit)'
                  : 'Format Painter (click once, double-click to lock)'
              }
              onClick={() => handleToggleFormatPainter('once')}
              onDoubleClick={(event) => {
                event.preventDefault()
                event.stopPropagation()
                handleToggleFormatPainter('sticky')
              }}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M2.5 3h9v3.5h-9V3zm9 1.75h1.75v3.5H7.5v1.5"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <rect x="6.25" y="9.75" width="2.5" height="4.25" rx="0.75" stroke="currentColor" strokeWidth="1.3" />
              </svg>
            </IconButton>
          </ToolbarGroup>

          <ToolbarSeparator />

          <ToolbarGroup className="sheet-toolbar-popover-group">
            <IconButton
              size="sm"
              className="sheet-tool-swatch-btn"
              active={colorMenu === 'color'}
              aria-label="Text color"
              aria-expanded={colorMenu === 'color'}
              tooltip="Text color"
              onClick={() => {
                setBordersMenuOpen(false)
                setFormatMenuOpen(false)
                setFreezeMenuOpen(false)
                setColorMenu((prev) => (prev === 'color' ? null : 'color'))
              }}
            >
              <span>A</span>
              <span
                className="sheet-tool-swatch-bar"
                style={activeStyle?.color ? { background: activeStyle.color } : undefined}
              />
            </IconButton>
            {colorMenu === 'color' && (
              <div className="sheet-color-popover" role="dialog" aria-label="Text color palette">
                <div className="sheet-color-popover-title">Text color</div>
                <div className="sheet-color-grid">
                  {TEXT_COLOR_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      className="sheet-color-swatch"
                      style={{ background: hex }}
                      aria-label={`Text color ${hex}`}
                      onClick={() => {
                        applyStyle({ color: hex })
                        setColorMenu(null)
                      }}
                    />
                  ))}
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  block
                  onClick={() => {
                    applyStyle({ color: undefined })
                    setColorMenu(null)
                  }}
                >
                  Reset
                </Button>
              </div>
            )}

            <Button
              variant="ghost"
              size="sm"
              className="sheet-tool-swatch-btn"
              active={colorMenu === 'fill'}
              aria-label="Fill color"
              aria-expanded={colorMenu === 'fill'}
              tooltip="Fill color"
              onClick={() => {
                setBordersMenuOpen(false)
                setFormatMenuOpen(false)
                setFreezeMenuOpen(false)
                setColorMenu((prev) => (prev === 'fill' ? null : 'fill'))
              }}
            >
              <span className="sheet-swatch-stack">
                <span>Fill</span>
                <span
                  className="sheet-tool-swatch-bar"
                  style={{ background: activeStyle?.fill ?? 'transparent' }}
                />
              </span>
            </Button>
            {colorMenu === 'fill' && (
              <div className="sheet-color-popover" role="dialog" aria-label="Fill color palette">
                <div className="sheet-color-popover-title">Fill color</div>
                <div className="sheet-color-grid">
                  {FILL_COLOR_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      className="sheet-color-swatch"
                      style={{ background: hex }}
                      aria-label={`Fill color ${hex}`}
                      onClick={() => {
                        applyStyle({ fill: hex })
                        setColorMenu(null)
                      }}
                    />
                  ))}
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  block
                  onClick={() => {
                    applyStyle({ fill: undefined })
                    setColorMenu(null)
                  }}
                >
                  Reset
                </Button>
              </div>
            )}

            <div className="sheet-toolbar-popover-wrap">
              <IconButton
                size="sm"
                active={bordersMenuOpen || Boolean(activeStyle?.borders)}
                aria-label="Borders"
                aria-expanded={bordersMenuOpen}
                aria-haspopup="dialog"
                tooltip="Borders"
                onClick={() => {
                  setContextMenu(null)
                  setColorMenu(null)
                  setFormatMenuOpen(false)
                  setFreezeMenuOpen(false)
                  setAutoFilterMenu(null)
                  setDvDropdown(null)
                  setBordersMenuOpen((prev) => !prev)
                }}
              >
                <BorderPresetIcon preset="all" />
              </IconButton>
              {bordersMenuOpen && (
                <div className="sheet-borders-popover" role="dialog" aria-label="Cell borders">
                  <div className="sheet-color-popover-title">Borders</div>
                  <div className="sheet-borders-preset-grid">
                    {BORDER_PRESETS.map((item) => (
                      <button
                        key={item.preset}
                        type="button"
                        className="sheet-borders-preset-btn"
                        aria-label={item.label}
                        title={item.label}
                        onClick={() => handleApplyBorders(item.preset)}
                      >
                        <BorderPresetIcon preset={item.preset} />
                      </button>
                    ))}
                  </div>
                  <div className="sheet-borders-controls">
                    <label className="sheet-format-row">
                      <span className="sheet-format-label">Style</span>
                      <select
                        className="sheet-format-select"
                        aria-label="Border style"
                        value={borderDrawStyle}
                        onChange={(event) =>
                          setBorderDrawStyle(event.target.value as SpreadsheetBorderStyle)
                        }
                      >
                        {BORDER_STYLE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="sheet-borders-color-row">
                      <span className="sheet-format-label">Color</span>
                      <div className="sheet-borders-swatches">
                        <button
                          type="button"
                          className={`sheet-border-color-auto${borderDrawColor === '' ? ' active' : ''}`}
                          aria-label="Border color auto"
                          title="Automatic border color"
                          onClick={() => setBorderDrawColor('')}
                        >
                          Auto
                        </button>
                        {BORDER_COLOR_SWATCHES.map((hex) => (
                          <button
                            key={hex}
                            type="button"
                            className={`sheet-border-color-swatch${borderDrawColor === hex ? ' active' : ''}`}
                            style={{ background: hex }}
                            aria-label={`Border color ${hex}`}
                            title={hex}
                            onClick={() => setBorderDrawColor(hex)}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </ToolbarGroup>

          <ToolbarSeparator />

          <ToolbarGroup>
            <IconButton
              size="sm"
              active={activeStyle?.align === 'left'}
              aria-label="Align left"
              aria-pressed={activeStyle?.align === 'left'}
              tooltip="Align left"
              onClick={() => applyStyle({ align: 'left' })}
            >
              <AlignIcon kind="left" />
            </IconButton>
            <IconButton
              size="sm"
              active={activeStyle?.align === 'center'}
              aria-label="Align center"
              aria-pressed={activeStyle?.align === 'center'}
              tooltip="Align center"
              onClick={() => applyStyle({ align: 'center' })}
            >
              <AlignIcon kind="center" />
            </IconButton>
            <IconButton
              size="sm"
              active={activeStyle?.align === 'right'}
              aria-label="Align right"
              aria-pressed={activeStyle?.align === 'right'}
              tooltip="Align right"
              onClick={() => applyStyle({ align: 'right' })}
            >
              <AlignIcon kind="right" />
            </IconButton>
            <Button
              variant="ghost"
              size="sm"
              active={Boolean(activeStyle?.wrap)}
              aria-label="Wrap text"
              aria-pressed={Boolean(activeStyle?.wrap)}
              tooltip="Wrap text"
              onClick={() => applyStyle({ wrap: !activeStyle?.wrap })}
            >
              Wrap
            </Button>
            <div className="sheet-toolbar-popover-wrap">
              <Button
                variant="ghost"
                size="sm"
                active={
                  formatMenuOpen ||
                  Boolean(
                    activeStyle?.fontFamily ||
                      activeStyle?.fontSize ||
                      activeStyle?.valign ||
                      activeStyle?.indent
                  )
                }
                aria-label="Cell format"
                aria-expanded={formatMenuOpen}
                aria-haspopup="dialog"
                tooltip="Font, vertical alignment, indent & clear formatting"
                onClick={() => {
                  setContextMenu(null)
                  setColorMenu(null)
                  setBordersMenuOpen(false)
                  setFreezeMenuOpen(false)
                  setAutoFilterMenu(null)
                  setDvDropdown(null)
                  setFormatMenuOpen((prev) => !prev)
                }}
              >
                Format
              </Button>
              {formatMenuOpen &&
                (() => {
                  const currentFamily = activeStyle?.fontFamily ?? ''
                  const isCustomFamily =
                    Boolean(currentFamily) && !FONT_FAMILY_OPTIONS.includes(currentFamily)
                  const currentSize = activeStyle?.fontSize
                  const currentSizeStr = currentSize !== undefined ? String(currentSize) : ''
                  const isCustomSize =
                    currentSize !== undefined && !FONT_SIZE_OPTIONS.includes(currentSize)
                  const currentIndent = activeStyle?.indent ?? 0
                  return (
                    <div
                      className="sheet-format-popover"
                      role="dialog"
                      aria-label="Cell format options"
                    >
                      <div className="sheet-color-popover-title">Cell format</div>
                      <label className="sheet-format-row">
                        <span className="sheet-format-label">Font</span>
                        <select
                          className="sheet-format-select"
                          aria-label="Font family"
                          value={currentFamily}
                          onChange={(event) => {
                            applyStyle({ fontFamily: event.target.value || undefined })
                          }}
                        >
                          <option value="">Default</option>
                          {FONT_FAMILY_OPTIONS.map((fam) => (
                            <option key={fam} value={fam}>
                              {fam}
                            </option>
                          ))}
                          {isCustomFamily && <option value={currentFamily}>{currentFamily}</option>}
                        </select>
                      </label>
                      <label className="sheet-format-row">
                        <span className="sheet-format-label">Size</span>
                        <select
                          className="sheet-format-select"
                          aria-label="Font size"
                          value={currentSizeStr}
                          onChange={(event) => {
                            const raw = event.target.value
                            if (!raw) {
                              applyStyle({ fontSize: undefined })
                            } else {
                              const parsed = Number(raw)
                              if (Number.isFinite(parsed) && parsed > 0) {
                                applyStyle({ fontSize: parsed })
                              }
                            }
                          }}
                        >
                          <option value="">Default</option>
                          {FONT_SIZE_OPTIONS.map((sz) => (
                            <option key={sz} value={String(sz)}>
                              {sz} pt
                            </option>
                          ))}
                          {isCustomSize && (
                            <option value={currentSizeStr}>{currentSizeStr} pt</option>
                          )}
                        </select>
                      </label>
                      <div className="sheet-format-row">
                        <span className="sheet-format-label">Vertical</span>
                        <div className="sheet-format-btn-group">
                          <button
                            type="button"
                            className={`sheet-format-icon-btn${activeStyle?.valign === 'top' ? ' active' : ''}`}
                            aria-label="Align top"
                            aria-pressed={activeStyle?.valign === 'top'}
                            title="Align top"
                            onClick={() => applyStyle({ valign: 'top' })}
                          >
                            <VerticalAlignIcon kind="top" />
                          </button>
                          <button
                            type="button"
                            className={`sheet-format-icon-btn${activeStyle?.valign === 'middle' ? ' active' : ''}`}
                            aria-label="Align middle"
                            aria-pressed={activeStyle?.valign === 'middle'}
                            title="Align middle"
                            onClick={() => applyStyle({ valign: 'middle' })}
                          >
                            <VerticalAlignIcon kind="middle" />
                          </button>
                          <button
                            type="button"
                            className={`sheet-format-icon-btn${activeStyle?.valign === 'bottom' ? ' active' : ''}`}
                            aria-label="Align bottom"
                            aria-pressed={activeStyle?.valign === 'bottom'}
                            title="Align bottom"
                            onClick={() => applyStyle({ valign: 'bottom' })}
                          >
                            <VerticalAlignIcon kind="bottom" />
                          </button>
                        </div>
                      </div>
                      <div className="sheet-format-row">
                        <span className="sheet-format-label">Indent</span>
                        <div className="sheet-format-btn-group">
                          <button
                            type="button"
                            className="sheet-format-icon-btn"
                            aria-label="Decrease indent"
                            title="Decrease indent"
                            disabled={currentIndent <= 0}
                            onClick={() => handleAdjustIndent(-1)}
                          >
                            −
                          </button>
                          <span className="sheet-format-indent-val">{currentIndent}</span>
                          <button
                            type="button"
                            className="sheet-format-icon-btn"
                            aria-label="Increase indent"
                            title="Increase indent"
                            disabled={currentIndent >= 15}
                            onClick={() => handleAdjustIndent(1)}
                          >
                            +
                          </button>
                        </div>
                      </div>
                      <div className="sheet-context-sep" />
                      <Button
                        variant="secondary"
                        size="sm"
                        block
                        onClick={handleClearFormatting}
                      >
                        Clear formatting
                      </Button>
                    </div>
                  )
                })()}
            </div>
          </ToolbarGroup>

          <ToolbarSeparator />

          <ToolbarGroup>
            {(() => {
              const normalizedNumFmt = normalizeNumFmtValue(activeStyle?.numFmt)
              const isCustomNumFmt =
                Boolean(normalizedNumFmt) &&
                !NUMBER_FORMAT_OPTIONS.some((opt) => opt.value === normalizedNumFmt)
              return (
                <Select
                  className="sheet-numfmt-select"
                  controlSize="sm"
                  aria-label="Number format"
                  title={normalizedNumFmt ? `Number format: ${normalizedNumFmt}` : 'Number format'}
                  value={normalizedNumFmt}
                  onChange={(event) => {
                    const nextFmt = event.target.value
                    applyStyle({ numFmt: nextFmt || undefined })
                    viewportRef.current?.focus()
                  }}
                >
                  {NUMBER_FORMAT_OPTIONS.map((opt) => (
                    <option key={opt.label} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                  {isCustomNumFmt && (
                    <option value={normalizedNumFmt}>
                      {describeNumberFormat(normalizedNumFmt)}
                    </option>
                  )}
                </Select>
              )
            })()}

            <Button
              variant="ghost"
              size="sm"
              active={isMergedSelected}
              aria-label={isMergedSelected ? 'Unmerge cells' : 'Merge cells'}
              aria-pressed={isMergedSelected}
              tooltip={isMergedSelected ? 'Unmerge cells' : 'Merge selected cells'}
              disabled={!isMergedSelected && !isMultiCellSelection}
              onClick={handleToggleMerge}
            >
              {isMergedSelected ? 'Unmerge' : 'Merge'}
            </Button>
          </ToolbarGroup>

          <ToolbarSeparator />

          <ToolbarGroup>
            <Button
              variant="ghost"
              size="sm"
              tooltip="Insert row above"
              onClick={() => handleInsertRowAt(selection.startRow)}
            >
              +Row
            </Button>
            <Button
              variant="ghost"
              size="sm"
              tooltip="Delete row"
              onClick={() => handleDeleteRowAt(selection.startRow)}
            >
              -Row
            </Button>
            <Button
              variant="ghost"
              size="sm"
              tooltip="Insert column left"
              onClick={() => handleInsertColAt(selection.startCol)}
            >
              +Col
            </Button>
            <Button
              variant="ghost"
              size="sm"
              tooltip="Delete column"
              onClick={() => handleDeleteColAt(selection.startCol)}
            >
              -Col
            </Button>
          </ToolbarGroup>

          <ToolbarSeparator />

          <ToolbarGroup>
            <Button
              variant="ghost"
              size="sm"
              icon="filter"
              active={autoFilterActive}
              aria-label={autoFilterActive ? 'Turn off filter' : 'Filter'}
              aria-pressed={autoFilterActive}
              tooltip={`Toggle filter & sort dropdowns (${modSymbol}Shift+L)`}
              onClick={handleToggleAutoFilter}
            >
              Filter
            </Button>
            {autoFilterActive && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  icon="filterOff"
                  aria-label="Clear all filters"
                  tooltip="Clear all active column filters"
                  disabled={!hasFiltersActive}
                  onClick={handleClearAllAutoFilters}
                >
                  Clear
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  icon="refresh"
                  aria-label="Reapply filters"
                  tooltip="Reapply active filters to updated cell values"
                  disabled={!hasFiltersActive}
                  onClick={handleReapplyAutoFilter}
                >
                  Reapply
                </Button>
              </>
            )}
            <Button
              variant="ghost"
              size="sm"
              icon="selectAll"
              active={Boolean(activeCellValidation)}
              aria-label="Data validation"
              tooltip="Configure Data Validation rules & dropdowns for selected cells"
              onClick={() => {
                if (editingRef.current) commitInlineEdit()
                setContextMenu(null)
                setColorMenu(null)
                setBordersMenuOpen(false)
                setFormatMenuOpen(false)
                setAutoFilterMenu(null)
                setDvDropdown(null)
                setFreezeMenuOpen(false)
                setDvDialogOpen(true)
              }}
            >
              Validation
            </Button>
            <Button
              variant="ghost"
              size="sm"
              active={hasSelectionConditionalFormats}
              aria-label="Conditional formatting"
              tooltip="Manage Conditional Formatting rules (highlights, color scales, data bars, icon sets)"
              onClick={() => {
                if (editingRef.current) commitInlineEdit()
                setContextMenu(null)
                setColorMenu(null)
                setBordersMenuOpen(false)
                setFormatMenuOpen(false)
                setAutoFilterMenu(null)
                setDvDropdown(null)
                setFreezeMenuOpen(false)
                setNameBoxMenuOpen(false)
                setCfDialogOpen(true)
              }}
            >
              Cond. Format
            </Button>
            <Button
              variant="ghost"
              size="sm"
              active={hasVisibleDefinedNames || nameManagerOpen}
              aria-label="Name Manager"
              tooltip="Manage Named Ranges & Defined Formulas"
              onClick={() => {
                if (editingRef.current) commitInlineEdit()
                setContextMenu(null)
                setColorMenu(null)
                setBordersMenuOpen(false)
                setFormatMenuOpen(false)
                setAutoFilterMenu(null)
                setDvDropdown(null)
                setFreezeMenuOpen(false)
                setNameBoxMenuOpen(false)
                setNameManagerOpen(true)
              }}
            >
              Names
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon="table"
              active={Boolean(activeTable)}
              disabled={file.format === 'xls'}
              aria-label="Table"
              tooltip={
                file.format === 'xls'
                  ? 'Excel Tables require .xlsx format'
                  : activeTable
                    ? `Table Options — ${activeTable.displayName} (${modSymbol}T)`
                    : `Format as Table (${modSymbol}T)`
              }
              onClick={openTableDialog}
            >
              Table
            </Button>
            <Button
              variant="ghost"
              size="sm"
              active={Boolean(effectiveSelectedChartId)}
              disabled={file.format === 'xls'}
              aria-label="Chart"
              tooltip={
                file.format === 'xls'
                  ? 'Embedded charts require .xlsx format'
                  : effectiveSelectedChartId
                    ? 'Edit selected chart'
                    : 'Insert Chart from selection'
              }
              onClick={() => openChartDialog(effectiveSelectedChartId ?? undefined)}
            >
              Chart
            </Button>
            <div className="sheet-toolbar-popover-wrap">
              <Button
                variant="ghost"
                size="sm"
                icon="table"
                active={frozenRows > 0 || frozenCols > 0 || freezeMenuOpen}
                aria-label="Freeze panes"
                aria-expanded={freezeMenuOpen}
                aria-haspopup="menu"
                tooltip="Freeze top rows or left columns while scrolling"
                onClick={() => {
                  if (editingRef.current) commitInlineEdit()
                  setContextMenu(null)
                  setColorMenu(null)
                  setBordersMenuOpen(false)
                  setFormatMenuOpen(false)
                  setAutoFilterMenu(null)
                  setDvDropdown(null)
                  setFreezeMenuOpen((prev) => !prev)
                }}
              >
                Freeze
              </Button>
              {freezeMenuOpen && (
                <div className="sheet-freeze-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item sheet-freeze-menu-item"
                    disabled={activeCellAnchor.row === 0 && activeCellAnchor.col === 0}
                    onClick={() => handleSetFreezePane(activeCellAnchor.row, activeCellAnchor.col)}
                  >
                    <span className="sheet-freeze-menu-label">Freeze Panes</span>
                    <span className="sheet-freeze-menu-sub">
                      {activeCellAnchor.row === 0 && activeCellAnchor.col === 0
                        ? 'Select a cell below or right of A1'
                        : `Keep rows above & cols left of ${activeAddress}`}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => handleSetFreezePane(1, 0)}
                  >
                    <span>
                      {frozenRows === 1 && frozenCols === 0 ? '✓ Freeze Top Row' : 'Freeze Top Row'}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => handleSetFreezePane(0, 1)}
                  >
                    <span>
                      {frozenRows === 0 && frozenCols === 1
                        ? '✓ Freeze First Column'
                        : 'Freeze First Column'}
                    </span>
                  </button>
                  <div className="sheet-context-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    disabled={frozenRows === 0 && frozenCols === 0}
                    onClick={() => handleSetFreezePane(0, 0)}
                  >
                    Unfreeze Panes
                  </button>
                </div>
              )}
            </div>
          </ToolbarGroup>

          <ToolbarGroup className="sheet-toolbar-right">
            {onAskAbout && (
              <Button
                variant="ghost"
                size="sm"
                icon="sparkles"
                aria-label="Ask about selection"
                tooltip="Ask about selected cells in chat"
                onClick={() => {
                  const rangeRef = formatRangeRef(selection)
                  const tsv = serializeRangeToTsv(activeSheet, selection, {
                    skipHiddenRows: true,
                    skipHiddenCols: true
                  })
                  const body = tsv.trim().length > 0 ? tsv : '(empty selection)'
                  onAskAbout({
                    text: `Sheet "${activeSheet.name}" (${rangeRef}):\n${body}`,
                    source: 'spreadsheet',
                    filePath: file.path,
                    meta: {
                      sheet: activeSheet.name,
                      range: rangeRef
                    }
                  })
                }}
              >
                Ask
              </Button>
            )}
            <IconButton
              icon="search"
              size="sm"
              active={findOpen}
              aria-label="Find in sheet"
              tooltip={`Find in sheet (${modSymbol}F)`}
              onClick={() => {
                if (findOpen) {
                  setFindOpen(false)
                  viewportRef.current?.focus()
                } else {
                  openFindBar()
                }
              }}
            />
          </ToolbarGroup>
        </Toolbar>
      </div>

      <SpreadsheetFindReplaceBar
        open={findOpen}
        replaceExpanded={replaceExpanded}
        onToggleReplace={() => setReplaceExpanded((prev) => !prev)}
        findQuery={findQuery}
        onFindQueryChange={setFindQuery}
        replaceText={replaceText}
        onReplaceTextChange={setReplaceText}
        matchCase={findMatchCase}
        onToggleMatchCase={() => setFindMatchCase((prev) => !prev)}
        wholeCell={findWholeCell}
        onToggleWholeCell={() => setFindWholeCell((prev) => !prev)}
        searchFormulas={findSearchFormulas}
        onToggleSearchFormulas={() => setFindSearchFormulas((prev) => !prev)}
        matchCount={findMatches.length}
        activeMatchIndex={findMatchIdx}
        statusNote={findStatusNote}
        onPrev={() => jumpToFindMatch(findMatchIdx - 1)}
        onNext={() => jumpToFindMatch(findMatchIdx + 1)}
        onReplace={handleReplaceCurrent}
        onReplaceAll={handleReplaceAll}
        onClose={() => {
          setFindOpen(false)
          setFindStatusNote(null)
          viewportRef.current?.focus()
        }}
        findInputRef={findInputRef}
        replaceInputRef={replaceInputRef}
      />

      <div className="sheet-formula-bar">
        <div ref={nameBoxWrapRef} className="sheet-name-box-wrap">
          <div className={`sheet-name-box-control${nameBoxError ? ' invalid' : ''}`}>
            <input
              ref={nameBoxInputRef}
              type="text"
              className="sheet-name-box-input"
              aria-label="Name Box"
              aria-invalid={nameBoxError ? 'true' : undefined}
              title={nameBoxError ?? `${displayedNameBoxValue} (${formatRangeRef(selection)})`}
              value={nameBoxEditing ? nameBoxDraft : displayedNameBoxValue}
              onFocus={(event) => {
                setNameBoxEditing(true)
                setNameBoxDraft(displayedNameBoxValue)
                setNameBoxError(null)
                event.currentTarget.select()
              }}
              onChange={(event) => {
                setNameBoxEditing(true)
                setNameBoxDraft(event.target.value)
                if (nameBoxError) setNameBoxError(null)
              }}
              onBlur={(event) => {
                if (
                  nameBoxWrapRef.current &&
                  event.relatedTarget &&
                  nameBoxWrapRef.current.contains(event.relatedTarget as Node)
                ) {
                  return
                }
                setNameBoxEditing(false)
                setNameBoxDraft(displayedNameBoxValue)
                setNameBoxError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  handleNameBoxCommit()
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  setNameBoxEditing(false)
                  setNameBoxDraft(displayedNameBoxValue)
                  setNameBoxError(null)
                  viewportRef.current?.focus()
                }
              }}
            />
            <button
              type="button"
              className="sheet-name-box-toggle"
              aria-label="Defined names menu"
              aria-expanded={nameBoxMenuOpen}
              aria-haspopup="menu"
              onClick={() => {
                setColorMenu(null)
                setBordersMenuOpen(false)
                setFormatMenuOpen(false)
                setFreezeMenuOpen(false)
                setContextMenu(null)
                setNameBoxError(null)
                setNameBoxEditing(false)
                setNameBoxDraft(displayedNameBoxValue)
                setNameBoxMenuOpen((prev) => !prev)
              }}
            >
              <Icon name="chevronDown" size={12} />
            </button>
          </div>
          {nameBoxError && (
            <div className="sheet-name-box-error" role="alert">
              {nameBoxError}
            </div>
          )}
          {nameBoxMenuOpen && (
            <div className="sheet-name-box-menu" role="menu">
              {visibleSheetDefinedNames.length === 0 && allWorkbookTables.length === 0 ? (
                <div className="sheet-name-box-menu-empty">No defined names</div>
              ) : (
                <>
                  {allWorkbookTables.map(({ sheetIndex, sheetName, table }) => {
                    const target = getTableSections(table).dataRange ?? table.range
                    return (
                      <button
                        key={`tbl:${table.id}`}
                        type="button"
                        role="menuitem"
                        className="sheet-context-item sheet-name-box-menu-item"
                        onClick={() => {
                          setNameBoxMenuOpen(false)
                          jumpToTarget(sheetIndex, target)
                        }}
                      >
                        <span className="sheet-name-box-item-main">
                          <span className="sheet-name-box-item-name">{table.displayName}</span>
                          <span className="sheet-name-box-item-scope">Table</span>
                        </span>
                        <span
                          className="sheet-name-box-item-formula"
                          title={`${sheetName}!${formatRangeRef(table.range)}`}
                        >
                          {formatRangeRef(table.range)}
                        </span>
                      </button>
                    )
                  })}
                  {allWorkbookTables.length > 0 && visibleSheetDefinedNames.length > 0 && (
                    <div className="sheet-context-sep" />
                  )}
                  {visibleSheetDefinedNames.map((dn) => {
                    const navTarget = resolveDefinedNameTarget(workbook, dn, safeSheetIndex, anchor)
                    return (
                      <button
                        key={`${dn.localSheetId ?? 'wb'}:${dn.name.toLowerCase()}`}
                        type="button"
                        role="menuitem"
                        className="sheet-context-item sheet-name-box-menu-item"
                        onClick={() => {
                          setNameBoxMenuOpen(false)
                          if (navTarget) {
                            jumpToTarget(navTarget.sheetIndex, navTarget.range)
                          } else {
                            setNameManagerOpen(true)
                          }
                        }}
                      >
                        <span className="sheet-name-box-item-main">
                          <span className="sheet-name-box-item-name">{dn.name}</span>
                          {dn.localSheetId !== undefined && (
                            <span className="sheet-name-box-item-scope">Sheet</span>
                          )}
                        </span>
                        <span className="sheet-name-box-item-formula" title={`=${dn.formula}`}>
                          ={dn.formula}
                        </span>
                      </button>
                    )
                  })}
                </>
              )}
              <div className="sheet-context-sep" />
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setNameBoxMenuOpen(false)
                  setNameManagerOpen(true)
                }}
              >
                Manage Names…
              </button>
            </div>
          )}
        </div>
        <span className="sheet-fx-label" aria-hidden="true">
          fx
        </span>
        <Input
          ref={formulaInputRef}
          className="sheet-formula-input"
          controlSize="sm"
          mono
          type="text"
          aria-label="Formula bar"
          value={formulaDraft}
          onFocus={() => {
            if (!editingRef.current) {
              startInlineEdit(anchor.row, anchor.col, formulaDraft, true)
            }
          }}
          onChange={(event) => {
            const nextVal = event.target.value
            pendingFormulaCaretRef.current = null
            setFormulaDraft(nextVal)
            setEditing((prev) => {
              const next: EditingState = prev
                ? { ...prev, value: nextVal, pickSpan: null }
                : {
                    row: anchor.row,
                    col: anchor.col,
                    value: nextVal,
                    fromFormulaBar: true,
                    originSheetIdx: safeSheetIndexRef.current,
                    pickSpan: null
                  }
              editingRef.current = next
              return next
            })
          }}
          onBlur={(event) => {
            if (event.relatedTarget === cellEditorRef.current) return
            if (canFormulaPick(editingRef.current)) return
            if (editingRef.current) commitInlineEdit()
          }}
          onKeyDown={(event) => {
            if (event.key === 'F4') {
              event.preventDefault()
              handleFormulaF4(event.currentTarget)
              return
            }
            if (event.key === 'Enter') {
              event.preventDefault()
              commitInlineEdit({ dRow: event.shiftKey ? -1 : 1, dCol: 0 })
            } else if (event.key === 'Tab') {
              event.preventDefault()
              commitInlineEdit({ dRow: 0, dCol: event.shiftKey ? -1 : 1 })
            } else if (event.key === 'Escape') {
              event.preventDefault()
              cancelInlineEdit()
            }
          }}
        />
        {showInvalidHighlight && (
          <div className="sheet-dv-invalid-pill" role="status">
            <span>
              {invalidCellsMap.size === 0
                ? '0 invalid cells'
                : `${invalidCellsMap.size} invalid cell${invalidCellsMap.size === 1 ? '' : 's'}`}
            </span>
            <button
              type="button"
              className="sheet-dv-invalid-pill-hide"
              onClick={() => setShowInvalidHighlight(false)}
            >
              Hide
            </button>
          </div>
        )}
      </div>

      <div
        ref={viewportRef}
        className="sheet-grid-viewport"
        role="grid"
        aria-label={activeSheet.name}
        tabIndex={0}
        onScroll={handleViewportScroll}
        onKeyDown={handleGridKeyDown}
        onPaste={handleGridPaste}
      >
        <div
          className="sheet-grid-canvas"
          style={{
            width: ROW_HEADER_WIDTH + totalGridWidth,
            height: COL_HEADER_HEIGHT + totalGridHeight
          }}
        >
          <div
            className="sheet-col-headers"
            style={{
              height: COL_HEADER_HEIGHT,
              width: ROW_HEADER_WIDTH + totalGridWidth
            }}
          >
            <div
              className="sheet-corner-cell"
              style={{ width: ROW_HEADER_WIDTH, height: COL_HEADER_HEIGHT }}
              title="Select all"
              onClick={() => {
                if (editingRef.current) commitInlineEdit()
                selectRange({ row: 0, col: 0 }, { row: totalRows - 1, col: totalCols - 1 }, false)
                viewportRef.current?.focus()
              }}
            />
            {hasFrozenCols && (
              <div
                className="sheet-col-headers-frozen"
                style={{ width: frozenWidth, height: COL_HEADER_HEIGHT }}
              >
                {frozenVisibleCols.map((c) => renderColHeader(c, true))}
              </div>
            )}
            {scrollVisibleCols.map((c) => renderColHeader(c, false))}
          </div>

          {hasFrozenRows && (
            <div
              className="sheet-frozen-rows-sticky"
              style={{
                width: ROW_HEADER_WIDTH + totalGridWidth,
                height: frozenHeight,
                marginBottom: -frozenHeight
              }}
            >
              <div
                className="sheet-frozen-rows-pane"
                style={{
                  left: ROW_HEADER_WIDTH,
                  width: totalGridWidth,
                  height: frozenHeight
                }}
              >
                {topRowCells.map(renderCellItem)}
                {renderQuadrantOverlays('topRows')}
              </div>
            </div>
          )}

          {hasFrozenCols && (
            <div
              className="sheet-frozen-cols-sticky"
              style={{
                width: frozenWidth,
                height: totalGridHeight,
                marginLeft: ROW_HEADER_WIDTH,
                marginBottom: -totalGridHeight
              }}
            >
              <div
                className="sheet-frozen-cols-pane"
                style={{
                  width: frozenWidth,
                  height: totalGridHeight
                }}
              >
                {leftColCells.map(renderCellItem)}
                {renderQuadrantOverlays('leftCols')}
              </div>
            </div>
          )}

          {hasFrozenRows && hasFrozenCols && (
            <div
              className="sheet-frozen-corner-sticky"
              style={{
                width: frozenWidth,
                height: frozenHeight,
                marginLeft: ROW_HEADER_WIDTH,
                marginBottom: -frozenHeight
              }}
            >
              {cornerCells.map(renderCellItem)}
              {renderQuadrantOverlays('corner')}
            </div>
          )}

          <div
            className="sheet-row-headers"
            style={{
              width: ROW_HEADER_WIDTH,
              height: totalGridHeight
            }}
          >
            {hasFrozenRows && (
              <div
                className="sheet-row-headers-frozen"
                style={{ width: ROW_HEADER_WIDTH, height: frozenHeight }}
              >
                {frozenVisibleRows.map(renderRowHeader)}
              </div>
            )}
            {scrollVisibleRows.map(renderRowHeader)}
          </div>

          <div
            className="sheet-cells-layer"
            style={{
              top: COL_HEADER_HEIGHT,
              left: ROW_HEADER_WIDTH,
              width: totalGridWidth,
              height: totalGridHeight
            }}
          >
            {bodyCells.map(renderCellItem)}
            {renderQuadrantOverlays('body')}
            {(activeSheet.charts?.length ?? 0) > 0 && (
              <ChartOverlay
                workbook={workbook}
                sheetIndex={safeSheetIndex}
                charts={activeSheet.charts ?? []}
                colOffsets={colOffsets}
                rowOffsets={rowOffsets}
                defaultColWidth={DEFAULT_COL_WIDTH}
                defaultRowHeight={DEFAULT_ROW_HEIGHT}
                theme={effectiveTheme}
                selectedChartId={effectiveSelectedChartId}
                editorRootRef={editorRootRef}
                onSelectChart={(id) => {
                  setSelectedChartId(id)
                  viewportRef.current?.focus()
                }}
                onEditChart={(id) => openChartDialog(id)}
                onDeleteChart={(id) => {
                  const currentWb = historyRef.current.present
                  const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
                  commitWorkbook(deleteChart(currentWb, sheetIdx, id))
                  setSelectedChartId(null)
                }}
                onMoveResizeChart={(id, nextAnchor) => {
                  const currentWb = historyRef.current.present
                  const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
                  commitWorkbook(moveResizeChart(currentWb, sheetIdx, id, nextAnchor))
                }}
                onAskAboutChart={
                  onAskAbout
                    ? (ch: SpreadsheetChart) => {
                        const resolved = resolveChartData(workbook, safeSheetIndex, ch, effectiveTheme)
                        const summary = resolved.series
                          .map((s) => `${s.name}: [${s.values.slice(0, 8).join(', ')}]`)
                          .join('\n')
                        const anchorRef = formatRangeRef({
                          startRow: ch.anchor.fromRow,
                          startCol: ch.anchor.fromCol,
                          endRow: ch.anchor.toRow,
                          endCol: ch.anchor.toCol
                        })
                        onAskAbout({
                          text: `Chart "${ch.title || ch.id}" (${ch.type}) on Sheet "${activeSheet.name}":\n${summary || '(no numeric data)'}`,
                          source: 'spreadsheet',
                          filePath: file.path,
                          meta: {
                            label: `Chart: ${ch.title || ch.id}`,
                            sheet: activeSheet.name,
                            context: `Chart ID: ${ch.id}, Sheet: "${activeSheet.name}", Type: ${ch.type}, Anchor: ${anchorRef}. Use excel_read (mode: "charts") or excel_edit (updateChart/deleteChart) to inspect or modify this chart.`
                          }
                        })
                      }
                    : undefined
                }
              />
            )}
          </div>

          {activeCellValidation?.showInputMessage &&
            (activeCellValidation.promptTitle || activeCellValidation.prompt) &&
            !editing &&
            !dvDropdown &&
            !contextMenu &&
            !pendingValidationAlert &&
            (() => {
              const inFrozenRows = activeCellQuadrant === 'corner' || activeCellQuadrant === 'topRows'
              const inFrozenCols = activeCellQuadrant === 'corner' || activeCellQuadrant === 'leftCols'
              const cellVisualLeft = inFrozenCols
                ? viewport.scrollLeft + activeCellBox.left
                : activeCellBox.left
              const cellVisualTop = inFrozenRows
                ? viewport.scrollTop + activeCellBox.top
                : activeCellBox.top
              const visibleBottom = viewport.scrollTop + viewport.height - COL_HEADER_HEIGHT
              const visibleTop = viewport.scrollTop + (inFrozenRows ? 0 : hasFrozenRows ? frozenHeight : 0)
              const flipAbove =
                !inFrozenRows &&
                cellVisualTop + activeCellBox.height + 84 > visibleBottom &&
                cellVisualTop > visibleTop + 64
              const minLeft =
                viewport.scrollLeft + (inFrozenCols ? 4 : (hasFrozenCols ? frozenWidth : 0) + 4)
              const maxLeft = Math.max(
                minLeft,
                viewport.scrollLeft + viewport.width - ROW_HEADER_WIDTH - 284
              )
              const clampedLeft = Math.max(minLeft, Math.min(cellVisualLeft, maxLeft))
              return (
                <div
                  className="sheet-dv-prompt-layer"
                  style={{ top: COL_HEADER_HEIGHT, left: ROW_HEADER_WIDTH }}
                >
                  <div
                    className={`sheet-dv-prompt${flipAbove ? ' sheet-dv-prompt--above' : ''}`}
                    role="status"
                    style={{
                      left: clampedLeft,
                      top: flipAbove
                        ? cellVisualTop - 4
                        : cellVisualTop + activeCellBox.height + 4
                    }}
                  >
                    {activeCellValidation.promptTitle && (
                      <div className="sheet-dv-prompt-title">{activeCellValidation.promptTitle}</div>
                    )}
                    {activeCellValidation.prompt && (
                      <div className="sheet-dv-prompt-body">{activeCellValidation.prompt}</div>
                    )}
                  </div>
                </div>
              )
            })()}
        </div>
      </div>

      <div
        className="sheet-tab-bar"
        role="tablist"
        aria-label="Workbook sheets"
        onDragOver={(event) => {
          const from = draggingSheetIdxRef.current
          if (from === null) return
          if ((event.target as HTMLElement | null)?.closest('.sheet-tab')) return
          event.preventDefault()
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
          const endSlot = workbook.sheets.length
          const nextSlot = endSlot === from || endSlot === from + 1 ? null : endSlot
          if (dropSheetSlotRef.current !== nextSlot) {
            dropSheetSlotRef.current = nextSlot
            setDropSheetSlot(nextSlot)
          }
        }}
        onDrop={(event) => {
          const from = draggingSheetIdxRef.current
          const slot = dropSheetSlotRef.current
          if (from === null) return
          event.preventDefault()
          clearSheetDrag()
          if (slot !== null) {
            handleReorderSheet(from, slot)
          }
        }}
      >
        <IconButton
          icon="plus"
          size="sm"
          aria-label="Add sheet"
          tooltip="Add sheet"
          onClick={handleAddSheet}
        />

        {workbook.sheets.map((sheet, idx) => {
          const isActive = idx === safeSheetIndex
          const canDrag = workbook.sheets.length > 1
          const isDragging = draggingSheetIdx === idx
          const showDropBefore = dropSheetSlot === idx
          const showDropAfter =
            dropSheetSlot === workbook.sheets.length && idx === workbook.sheets.length - 1
          if (renamingSheetIdx === idx) {
            return (
              <input
                key={`rename-${idx}`}
                autoFocus
                className="sheet-tab-rename-input"
                type="text"
                aria-label="Rename sheet"
                value={renameDraft}
                onChange={(event) => setRenameDraft(event.target.value)}
                onBlur={commitSheetRename}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    commitSheetRename()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setRenamingSheetIdx(null)
                  }
                }}
              />
            )
          }

          return (
            <button
              key={`${sheet.name}-${idx}`}
              type="button"
              role="tab"
              data-sheet-index={idx}
              aria-selected={isActive}
              draggable={canDrag}
              className={`sheet-tab${isActive ? ' active' : ''}${isDragging ? ' dragging' : ''}${
                showDropBefore ? ' drop-before' : ''
              }${showDropAfter ? ' drop-after' : ''}`}
              onMouseDown={(event) => {
                if (canFormulaPick(editingRef.current)) {
                  event.preventDefault()
                }
              }}
              onClick={() => switchSheet(idx)}
              onDoubleClick={() => beginSheetRename(idx)}
              onContextMenu={(event) => {
                event.preventDefault()
                const pos = clampMenuCoords(event.clientX, event.clientY, 170, 120)
                setContextMenu({ kind: 'sheet', x: pos.x, y: pos.y, sheetIndex: idx })
              }}
              onDragStart={(event) => {
                if (!canDrag) {
                  event.preventDefault()
                  return
                }
                draggingSheetIdxRef.current = idx
                dropSheetSlotRef.current = null
                setDraggingSheetIdx(idx)
                setDropSheetSlot(null)
                if (event.dataTransfer) {
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', String(idx))
                }
              }}
              onDragOver={(event) => {
                const from = draggingSheetIdxRef.current
                if (from === null) return
                event.preventDefault()
                event.stopPropagation()
                if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
                const rect = (event.currentTarget as HTMLButtonElement).getBoundingClientRect()
                const rawSlot = event.clientX < rect.left + rect.width / 2 ? idx : idx + 1
                const nextSlot = rawSlot === from || rawSlot === from + 1 ? null : rawSlot
                if (dropSheetSlotRef.current !== nextSlot) {
                  dropSheetSlotRef.current = nextSlot
                  setDropSheetSlot(nextSlot)
                }
              }}
              onDrop={(event) => {
                const from = draggingSheetIdxRef.current
                if (from === null) return
                event.preventDefault()
                event.stopPropagation()
                const rect = (event.currentTarget as HTMLButtonElement).getBoundingClientRect()
                const rawSlot = event.clientX < rect.left + rect.width / 2 ? idx : idx + 1
                clearSheetDrag()
                handleReorderSheet(from, rawSlot)
              }}
              onDragEnd={() => {
                clearSheetDrag()
              }}
            >
              <span className="sheet-tab-label">{sheet.name}</span>
            </button>
          )
        })}

        {autoFilterStatus && autoFilterStatus.hasActiveFilters && (
          <Badge className="sheet-filter-status" tone="accent">
            <Icon name="filter" size={11} />
            <span>
              {autoFilterStatus.visibleCount} of {autoFilterStatus.totalCount} rows
            </span>
          </Badge>
        )}

        {selectionStats && (
          <div
            className="sheet-selection-stats"
            role="status"
            aria-label="Selection statistics"
          >
            <span>Count: {selectionStats.nonEmptyCount}</span>
            {selectionStats.numericCount > 0 && (
              <>
                <span title={String(selectionStats.sum)}>
                  Sum: {formatStatusStatNumber(selectionStats.sum)}
                </span>
                <span title={String(selectionStats.average)}>
                  Avg: {formatStatusStatNumber(selectionStats.average)}
                </span>
                <span title={String(selectionStats.min)}>
                  Min: {formatStatusStatNumber(selectionStats.min)}
                </span>
                <span title={String(selectionStats.max)}>
                  Max: {formatStatusStatNumber(selectionStats.max)}
                </span>
              </>
            )}
          </div>
        )}
      </div>

      {autoFilterMenu &&
        (() => {
          const tableId = autoFilterMenu.tableId
          const stats =
            tableId !== undefined
              ? getTableColumnStats(activeSheet, tableId, autoFilterMenu.col)
              : getAutoFilterColumnStats(activeSheet, autoFilterMenu.col)
          if (!stats) return null
          return (
            <AutoFilterMenu
              key={`${safeSheetIndex}:${tableId ?? 'sheet'}:${autoFilterMenu.col}`}
              stats={stats}
              x={autoFilterMenu.x}
              y={autoFilterMenu.y}
              onSort={(direction) =>
                tableId !== undefined
                  ? handleSortTable(tableId, autoFilterMenu.col, direction)
                  : handleSort(direction, autoFilterMenu.col)
              }
              onSortByColor={(target, color) =>
                tableId !== undefined
                  ? handleSortTableByColor(tableId, autoFilterMenu.col, target, color)
                  : handleSortByColor(autoFilterMenu.col, target, color)
              }
              onApplyFilter={(filter) =>
                tableId !== undefined
                  ? handleApplyTableColumnFilter(tableId, autoFilterMenu.col, filter)
                  : handleApplyColumnFilter(autoFilterMenu.col, filter)
              }
              onClose={() => {
                setAutoFilterMenu(null)
                viewportRef.current?.focus()
              }}
            />
          )
        })()}

      {totalsMenu &&
        (() => {
          const tbl = (activeSheet.tables ?? []).find((t) => t.id === totalsMenu.tableId)
          const colDef = tbl?.columns[totalsMenu.colIndex]
          if (!tbl || !colDef) return null
          const currentFn: SpreadsheetTableTotalsFunction = colDef.totalsRowFunction ?? 'none'
          return (
            <div
              ref={totalsMenuRef}
              className="sheet-table-totals-menu"
              role="menu"
              aria-label="Totals row function"
              style={{ left: totalsMenu.x, top: totalsMenu.y }}
              onMouseDown={(event) => event.stopPropagation()}
            >
              {TABLE_TOTALS_MENU_OPTIONS.map((opt) => (
                <button
                  key={opt.fn}
                  type="button"
                  role="menuitemradio"
                  aria-checked={currentFn === opt.fn}
                  className={`sheet-context-item${currentFn === opt.fn ? ' active' : ''}`}
                  onClick={() => {
                    const currentWb = historyRef.current.present
                    const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
                    const nextWb = setTableColumnTotal(
                      currentWb,
                      sheetIdx,
                      totalsMenu.tableId,
                      totalsMenu.colIndex,
                      opt.fn
                    )
                    commitWorkbook(nextWb)
                    setTotalsMenu(null)
                    viewportRef.current?.focus()
                  }}
                >
                  <span>{opt.label}</span>
                  {currentFn === opt.fn && <Icon name="check" size={12} />}
                </button>
              ))}
            </div>
          )
        })()}

      {dvDropdown &&
        (() => {
          const rule = getCellDataValidation(activeSheet, dvDropdown.row, dvDropdown.col)
          if (!rule || rule.type !== 'list' || rule.showDropDown === false) return null
          const resolved = resolveValidationListOptions(
            workbook,
            safeSheetIndex,
            dvDropdown.row,
            dvDropdown.col,
            rule
          )
          const cell = activeSheet.cells[formatCellRef(dvDropdown.row, dvDropdown.col)]
          const currentDisplay = getCellDisplayText(cell)
          return (
            <DataValidationDropdown
              key={`${safeSheetIndex}:${dvDropdown.row}:${dvDropdown.col}`}
              resolved={resolved}
              currentDisplay={currentDisplay}
              x={dvDropdown.x}
              y={dvDropdown.y}
              minWidth={dvDropdown.minWidth}
              ownerRoot={editorRootRef.current}
              onSelect={(val) => {
                const nextWb = setCellInput(
                  workbook,
                  safeSheetIndex,
                  dvDropdown.row,
                  dvDropdown.col,
                  val
                )
                commitWorkbook(nextWb)
                setDvDropdown(null)
                requestAnimationFrame(() => viewportRef.current?.focus())
              }}
              onClose={() => {
                setDvDropdown(null)
                viewportRef.current?.focus()
              }}
            />
          )
        })()}

      <DataValidationAlertDialog
        pending={pendingValidationAlert}
        onRetry={handleValidationAlertRetry}
        onContinue={handleValidationAlertContinue}
        onCancel={handleValidationAlertCancel}
      />

      <DataValidationDialog
        open={dvDialogOpen}
        selection={selection}
        existingRule={activeCellValidation}
        hasMixedRules={hasMixedValidationRules}
        showInvalidHighlight={showInvalidHighlight}
        onToggleInvalidHighlight={() => setShowInvalidHighlight((prev) => !prev)}
        onSave={(targetRanges, nextRule) => {
          const nextWb = setDataValidation(workbook, safeSheetIndex, targetRanges, nextRule)
          commitWorkbook(nextWb)
          setDvDialogOpen(false)
          requestAnimationFrame(() => viewportRef.current?.focus())
        }}
        onClear={(targetRanges) => {
          const nextWb = clearDataValidation(workbook, safeSheetIndex, targetRanges)
          commitWorkbook(nextWb)
          setDvDialogOpen(false)
          requestAnimationFrame(() => viewportRef.current?.focus())
        }}
        onClose={() => {
          setDvDialogOpen(false)
          requestAnimationFrame(() => viewportRef.current?.focus())
        }}
      />

      <ConditionalFormatDialog
        open={cfDialogOpen}
        selection={selection}
        rules={activeSheet.conditionalFormats ?? []}
        onAddRule={(ruleInput) => {
          const currentWb = historyRef.current.present
          const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
          commitWorkbook(addConditionalFormat(currentWb, sheetIdx, ruleInput))
        }}
        onUpdateRule={(ruleId, patch) => {
          const currentWb = historyRef.current.present
          const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
          commitWorkbook(updateConditionalFormat(currentWb, sheetIdx, ruleId, patch))
        }}
        onDeleteRule={(ruleId) => {
          const currentWb = historyRef.current.present
          const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
          commitWorkbook(deleteConditionalFormat(currentWb, sheetIdx, ruleId))
        }}
        onReorderRule={(ruleId, targetPriority) => {
          const currentWb = historyRef.current.present
          const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
          commitWorkbook(reorderConditionalFormat(currentWb, sheetIdx, ruleId, targetPriority))
        }}
        onClearSelection={() => {
          const currentWb = historyRef.current.present
          const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
          commitWorkbook(clearConditionalFormats(currentWb, sheetIdx, selectionRef.current))
        }}
        onClearAll={() => {
          const currentWb = historyRef.current.present
          const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
          commitWorkbook(clearConditionalFormats(currentWb, sheetIdx))
        }}
        onClose={() => {
          setCfDialogOpen(false)
          requestAnimationFrame(() => viewportRef.current?.focus())
        }}
      />

      <NameManagerDialog
        open={nameManagerOpen}
        workbook={workbook}
        activeSheetIndex={safeSheetIndex}
        selection={selection}
        activeCellAnchor={anchor}
        onDefine={(input) => {
          const currentWb = historyRef.current.present
          commitWorkbook(defineName(currentWb, input))
        }}
        onUpdate={(target, patch) => {
          const currentWb = historyRef.current.present
          commitWorkbook(updateDefinedName(currentWb, target, patch))
        }}
        onDelete={(name, localSheetId) => {
          const currentWb = historyRef.current.present
          commitWorkbook(deleteDefinedName(currentWb, name, localSheetId))
        }}
        onJumpTo={(sheetIdx, range) => {
          jumpToTarget(sheetIdx, range)
        }}
        onClose={() => {
          setNameManagerOpen(false)
          requestAnimationFrame(() => viewportRef.current?.focus())
        }}
      />

      <TableDialog
        open={tableDialog !== null}
        mode={tableDialog?.mode ?? 'create'}
        workbook={workbook}
        activeSheetIndex={safeSheetIndex}
        initialRange={tableDialog?.initialRange ?? selection}
        table={
          tableDialog?.tableId !== undefined
            ? (activeSheet.tables ?? []).find((t) => t.id === tableDialog.tableId) ?? null
            : null
        }
        onCreate={(input) => {
          const currentWb = historyRef.current.present
          const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
          commitWorkbook(createTable(currentWb, sheetIdx, input))
        }}
        onUpdate={(tableId, patch) => {
          const currentWb = historyRef.current.present
          const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
          commitWorkbook(updateTable(currentWb, sheetIdx, tableId, patch))
        }}
        onConvertToRange={(tableId) => {
          const currentWb = historyRef.current.present
          const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
          commitWorkbook(convertTableToRange(currentWb, sheetIdx, tableId))
        }}
        onDelete={(tableId, clearCells) => {
          const currentWb = historyRef.current.present
          const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
          commitWorkbook(deleteTable(currentWb, sheetIdx, tableId, { clearCells }))
        }}
        onClose={() => {
          setTableDialog(null)
          requestAnimationFrame(() => viewportRef.current?.focus())
        }}
      />

      <ChartDialog
        open={chartDialog !== null}
        mode={chartDialog?.mode ?? 'create'}
        workbook={workbook}
        activeSheetIndex={safeSheetIndex}
        initialRange={chartDialog?.initialRange ?? selection}
        chart={
          chartDialog?.chartId !== undefined
            ? (activeSheet.charts ?? []).find((c) => c.id === chartDialog.chartId) ?? null
            : null
        }
        theme={effectiveTheme}
        onCreate={(input) => {
          const currentWb = historyRef.current.present
          const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
          commitWorkbook(addChart(currentWb, sheetIdx, input))
        }}
        onUpdate={(chartId, patch) => {
          const currentWb = historyRef.current.present
          const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
          commitWorkbook(updateChart(currentWb, sheetIdx, chartId, patch))
        }}
        onDelete={(chartId) => {
          const currentWb = historyRef.current.present
          const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
          commitWorkbook(deleteChart(currentWb, sheetIdx, chartId))
          setSelectedChartId(null)
        }}
        onClose={() => {
          setChartDialog(null)
          requestAnimationFrame(() => viewportRef.current?.focus())
        }}
      />

      {contextMenu && (
        <div
          ref={contextMenuRef}
          className="sheet-context-menu"
          role="menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
        >
          {contextMenu.kind === 'sheet' && (
            <>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => beginSheetRename(contextMenu.sheetIndex)}
              >
                Rename sheet
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => handleDuplicateSheet(contextMenu.sheetIndex)}
              >
                Duplicate sheet
              </button>
              <div className="sheet-context-sep" />
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item danger"
                disabled={workbook.sheets.length <= 1}
                onClick={() => handleDeleteSheet(contextMenu.sheetIndex)}
              >
                Delete sheet
              </button>
            </>
          )}

          {contextMenu.kind === 'cell' && (
            <>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setContextMenu(null)
                  void copySelectionToClipboard()
                }}
              >
                <span>Copy</span>
                <span className="workspace-menu-hint">{modSymbol}C</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setContextMenu(null)
                  void cutSelectionToClipboard()
                }}
              >
                <span>Cut</span>
                <span className="workspace-menu-hint">{modSymbol}X</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setContextMenu(null)
                  void pasteFromClipboard()
                }}
              >
                <span>Paste</span>
                <span className="workspace-menu-hint">{modSymbol}V</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                disabled={!internalClipboardRef.current || internalClipboardRef.current.isCut}
                onClick={() => {
                  setContextMenu(null)
                  pasteSpecial('values')
                }}
              >
                <span>Paste Values</span>
                <span className="workspace-menu-hint">{modSymbol}⇧V</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                disabled={!internalClipboardRef.current || internalClipboardRef.current.isCut}
                onClick={() => {
                  setContextMenu(null)
                  pasteSpecial('formulas')
                }}
              >
                <span>Paste Formulas</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                disabled={!internalClipboardRef.current || internalClipboardRef.current.isCut}
                onClick={() => {
                  setContextMenu(null)
                  pasteSpecial('formatting')
                }}
              >
                <span>Paste Formatting</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                disabled={!internalClipboardRef.current || internalClipboardRef.current.isCut}
                onClick={() => {
                  setContextMenu(null)
                  pasteSpecial('transpose')
                }}
              >
                <span>Paste Transposed</span>
              </button>
              <div className="sheet-context-sep" />
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setContextMenu(null)
                  handleClearSelection()
                }}
              >
                Clear contents
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setContextMenu(null)
                  handleClearFormatting()
                }}
              >
                Clear formatting
              </button>
              <div className="sheet-context-sep" />
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setContextMenu(null)
                  handleInsertRowAt(contextMenu.row)
                }}
              >
                Insert row above
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setContextMenu(null)
                  handleDeleteRowAt(contextMenu.row)
                }}
              >
                Delete row
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setContextMenu(null)
                  handleInsertColAt(contextMenu.col)
                }}
              >
                Insert column left
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setContextMenu(null)
                  handleDeleteColAt(contextMenu.col)
                }}
              >
                Delete column
              </button>
              <div className="sheet-context-sep" />
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setContextMenu(null)
                  handleSort('asc', contextMenu.col)
                }}
              >
                Sort A to Z
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setContextMenu(null)
                  handleSort('desc', contextMenu.col)
                }}
              >
                Sort Z to A
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setContextMenu(null)
                  handleFilterByCellValue(contextMenu.row, contextMenu.col)
                }}
              >
                Filter by Selected Cell&apos;s Value
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setContextMenu(null)
                  handleToggleAutoFilter()
                }}
              >
                <span>{autoFilterActive ? 'Turn Off Filter' : 'Filter'}</span>
                <span className="workspace-menu-hint">{modSymbol}⇧L</span>
              </button>
              <div className="sheet-context-sep" />
              {(() => {
                const ctxTable = findTableAtCell(activeSheet, contextMenu.row, contextMenu.col)
                if (ctxTable) {
                  return (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        className="sheet-context-item"
                        disabled={file.format === 'xls'}
                        onClick={() => {
                          setContextMenu(null)
                          setTableDialog({
                            mode: 'edit',
                            initialRange: ctxTable.range,
                            tableId: ctxTable.id
                          })
                        }}
                      >
                        Table Options…
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="sheet-context-item"
                        onClick={() => {
                          setContextMenu(null)
                          const currentWb = historyRef.current.present
                          const sheetIdx = clampSheetIndex(currentWb, safeSheetIndexRef.current)
                          commitWorkbook(convertTableToRange(currentWb, sheetIdx, ctxTable.id))
                        }}
                      >
                        Convert to Range
                      </button>
                    </>
                  )
                }
                return (
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    disabled={file.format === 'xls'}
                    onClick={() => {
                      setContextMenu(null)
                      openTableDialog()
                    }}
                  >
                    <span>Format as Table…</span>
                    <span className="workspace-menu-hint">{modSymbol}T</span>
                  </button>
                )
              })()}
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                disabled={file.format === 'xls'}
                onClick={() => {
                  setContextMenu(null)
                  openChartDialog()
                }}
              >
                <span>Insert Chart…</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setContextMenu(null)
                  setDvDialogOpen(true)
                }}
              >
                <span>Data Validation…</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setContextMenu(null)
                  setCfDialogOpen(true)
                }}
              >
                <span>Conditional Formatting…</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sheet-context-item"
                onClick={() => {
                  setContextMenu(null)
                  setShowInvalidHighlight((prev) => !prev)
                }}
              >
                <span>
                  {showInvalidHighlight ? '✓ Highlight invalid cells' : 'Highlight invalid cells'}
                </span>
              </button>
              {onAskAbout && (
                <>
                  <div className="sheet-context-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => {
                      setContextMenu(null)
                      const rangeRef = formatRangeRef(selection)
                      const tsv = serializeRangeToTsv(activeSheet, selection, {
                        skipHiddenRows: true,
                        skipHiddenCols: true
                      })
                      const body = tsv.trim().length > 0 ? tsv : '(empty selection)'
                      onAskAbout({
                        text: `Sheet "${activeSheet.name}" (${rangeRef}):\n${body}`,
                        source: 'spreadsheet',
                        filePath: file.path,
                        meta: {
                          sheet: activeSheet.name,
                          range: rangeRef
                        }
                      })
                    }}
                  >
                    Ask about selection
                  </button>
                </>
              )}
            </>
          )}

          {contextMenu.kind === 'row' &&
            (() => {
              const targetRows: number[] = []
              if (contextMenu.row >= selection.startRow && contextMenu.row <= selection.endRow) {
                for (let r = selection.startRow; r <= selection.endRow; r++) {
                  if (!hiddenRowSet.has(r)) targetRows.push(r)
                }
              } else {
                targetRows.push(contextMenu.row)
              }
              const adjacentHiddenRows: number[] = []
              const scanStart = Math.max(0, Math.min(selection.startRow, contextMenu.row) - 1)
              const scanEnd = Math.min(totalRows - 1, Math.max(selection.endRow, contextMenu.row) + 1)
              for (let r = scanStart; r <= scanEnd; r++) {
                if (hiddenRowSet.has(r)) adjacentHiddenRows.push(r)
              }
              let lo = scanStart
              while (lo > 0 && hiddenRowSet.has(lo - 1) && adjacentHiddenRows.includes(lo)) {
                lo--
                adjacentHiddenRows.push(lo)
              }
              let hi = scanEnd
              while (hi < totalRows - 1 && hiddenRowSet.has(hi + 1) && adjacentHiddenRows.includes(hi)) {
                hi++
                adjacentHiddenRows.push(hi)
              }

              return (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => {
                      setContextMenu(null)
                      handleInsertRowAt(contextMenu.row)
                    }}
                  >
                    Insert row above
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item danger"
                    onClick={() => {
                      setContextMenu(null)
                      handleDeleteRowAt(contextMenu.row)
                    }}
                  >
                    Delete row
                  </button>
                  <div className="sheet-context-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => {
                      setContextMenu(null)
                      handleHideRows(targetRows)
                    }}
                  >
                    {targetRows.length > 1 ? 'Hide rows' : 'Hide row'}
                  </button>
                  {adjacentHiddenRows.length > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      className="sheet-context-item"
                      onClick={() => {
                        setContextMenu(null)
                        handleUnhideRows(adjacentHiddenRows)
                      }}
                    >
                      Unhide rows
                    </button>
                  )}
                  {hiddenRowSet.size > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      className="sheet-context-item"
                      onClick={() => {
                        setContextMenu(null)
                        handleUnhideRows()
                      }}
                    >
                      Unhide all rows
                    </button>
                  )}
                  <div className="sheet-context-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => {
                      setContextMenu(null)
                      handleClearSelection()
                    }}
                  >
                    Clear row contents
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => {
                      setContextMenu(null)
                      void copySelectionToClipboard()
                    }}
                  >
                    Copy
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => {
                      setContextMenu(null)
                      void pasteFromClipboard()
                    }}
                  >
                    Paste
                  </button>
                </>
              )
            })()}

          {contextMenu.kind === 'col' &&
            (() => {
              const targetCols: number[] = []
              if (contextMenu.col >= selection.startCol && contextMenu.col <= selection.endCol) {
                for (let c = selection.startCol; c <= selection.endCol; c++) {
                  if (!hiddenColSet.has(c)) targetCols.push(c)
                }
              } else {
                targetCols.push(contextMenu.col)
              }
              const adjacentHiddenCols: number[] = []
              const scanStart = Math.max(0, Math.min(selection.startCol, contextMenu.col) - 1)
              const scanEnd = Math.min(totalCols - 1, Math.max(selection.endCol, contextMenu.col) + 1)
              for (let c = scanStart; c <= scanEnd; c++) {
                if (hiddenColSet.has(c)) adjacentHiddenCols.push(c)
              }
              let lo = scanStart
              while (lo > 0 && hiddenColSet.has(lo - 1) && adjacentHiddenCols.includes(lo)) {
                lo--
                adjacentHiddenCols.push(lo)
              }
              let hi = scanEnd
              while (hi < totalCols - 1 && hiddenColSet.has(hi + 1) && adjacentHiddenCols.includes(hi)) {
                hi++
                adjacentHiddenCols.push(hi)
              }

              return (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => {
                      setContextMenu(null)
                      handleInsertColAt(contextMenu.col)
                    }}
                  >
                    Insert column left
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item danger"
                    onClick={() => {
                      setContextMenu(null)
                      handleDeleteColAt(contextMenu.col)
                    }}
                  >
                    Delete column
                  </button>
                  <div className="sheet-context-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => {
                      setContextMenu(null)
                      handleHideCols(targetCols)
                    }}
                  >
                    {targetCols.length > 1 ? 'Hide columns' : 'Hide column'}
                  </button>
                  {adjacentHiddenCols.length > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      className="sheet-context-item"
                      onClick={() => {
                        setContextMenu(null)
                        handleUnhideCols(adjacentHiddenCols)
                      }}
                    >
                      Unhide columns
                    </button>
                  )}
                  {hiddenColSet.size > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      className="sheet-context-item"
                      onClick={() => {
                        setContextMenu(null)
                        handleUnhideCols()
                      }}
                    >
                      Unhide all columns
                    </button>
                  )}
                  <div className="sheet-context-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => {
                      setContextMenu(null)
                      handleSort('asc', contextMenu.col)
                    }}
                  >
                    Sort A to Z
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => {
                      setContextMenu(null)
                      handleSort('desc', contextMenu.col)
                    }}
                  >
                    Sort Z to A
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => {
                      setContextMenu(null)
                      handleToggleAutoFilter()
                    }}
                  >
                    <span>{autoFilterActive ? 'Turn Off Filter' : 'Filter'}</span>
                    <span className="workspace-menu-hint">{modSymbol}⇧L</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => {
                      setContextMenu(null)
                      setDvDialogOpen(true)
                    }}
                  >
                    <span>Data Validation…</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => {
                      setContextMenu(null)
                      setShowInvalidHighlight((prev) => !prev)
                    }}
                  >
                    <span>
                      {showInvalidHighlight ? '✓ Highlight invalid cells' : 'Highlight invalid cells'}
                    </span>
                  </button>
                  <div className="sheet-context-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => {
                      setContextMenu(null)
                      handleClearSelection()
                    }}
                  >
                    Clear column contents
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => {
                      setContextMenu(null)
                      void copySelectionToClipboard()
                    }}
                  >
                    Copy
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sheet-context-item"
                    onClick={() => {
                      setContextMenu(null)
                      void pasteFromClipboard()
                    }}
                  >
                    Paste
                  </button>
                </>
              )
            })()}
        </div>
      )}
    </div>
  )
}
