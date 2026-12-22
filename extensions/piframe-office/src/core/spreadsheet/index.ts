/** Barrel exports for the pure spreadsheet engine. */

export {
  colIndexToLetters,
  colLettersToIndex,
  parseCellRef,
  formatCellRef,
  normalizeRange,
  formatRangeRef,
  parseRangeRef,
  formatSheetPrefix,
  shiftFormulaRefs,
  shiftRelativeCellRefs,
  shiftRelativeRowRefs,
  shiftSheetFormulaRefs,
  renameSheetInFormula,
  type CellCoord,
  type CellRange,
  type ShiftAxis
} from './refs'

export {
  detectAutoFilterRange,
  enableAutoFilter,
  disableAutoFilter,
  toggleAutoFilter,
  evaluateAutoFilterHiddenRows,
  getAutoFilterColumnStats,
  setAutoFilterColumnFilter,
  clearAllAutoFilters,
  reapplyAutoFilter,
  filterByCellValue,
  sortAutoFilterByColumn,
  sortAutoFilterByColor,
  hasActiveColumnFilters,
  getAutoFilterStatusSummary,
  matchesExcelWildcard,
  matchesFilterSearchQuery,
  getAutoFilterCellDisplay,
  normalizeFilterColor,
  isNumericConditionOp,
  type AutoFilterUniqueValue,
  type AutoFilterColorOption,
  type AutoFilterColumnStats,
  type AutoFilterStatusSummary
} from './autofilter'

export {
  CYCLE_ERROR_CODE,
  formatCellDisplay,
  recalculateWorkbook
} from './formulas'

export {
  createHistory,
  canUndo,
  canRedo,
  pushHistory,
  undoHistory,
  redoHistory,
  setCellInput,
  clearRange,
  applyRangeStyle,
  toggleMergeRange,
  insertRow,
  deleteRow,
  insertCol,
  deleteCol,
  sortSheetByColumn,
  addSheet,
  renameSheet,
  deleteSheet,
  duplicateSheet,
  reorderSheet,
  setColWidth,
  setRowHeight,
  copyRangeWithFormulaShift,
  autoFitColumnWidths,
  serializeRangeToTsv,
  pasteTsvIntoRange,
  type SortDirection,
  type WorkbookHistory
} from './operations'
