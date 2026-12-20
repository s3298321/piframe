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
  shiftSheetFormulaRefs,
  renameSheetInFormula,
  type CellCoord,
  type CellRange,
  type ShiftAxis
} from './refs'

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
  serializeRangeToTsv,
  pasteTsvIntoRange,
  type SortDirection,
  type WorkbookHistory
} from './operations'
