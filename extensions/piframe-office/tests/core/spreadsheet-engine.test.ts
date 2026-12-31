import { describe, expect, it } from 'vitest'
import type { SpreadsheetSheetData, SpreadsheetWorkbookData } from '@shared/types'
import {
  CYCLE_ERROR_CODE,
  addSheet,
  applyRangeStyle,
  canRedo,
  canUndo,
  clearRange,
  colIndexToLetters,
  colLettersToIndex,
  createHistory,
  deleteCol,
  deleteCols,
  deleteRow,
  deleteRows,
  deleteSheet,
  duplicateSheet,
  formatCellDisplay,
  formatCellRef,
  formatRangeRef,
  insertCol,
  insertCols,
  insertRow,
  insertRows,
  normalizeRange,
  parseCellRef,
  parseRangeRef,
  pasteTsvIntoRange,
  pushHistory,
  recalculateWorkbook,
  redoHistory,
  renameSheet,
  renameSheetInFormula,
  reorderSheet,
  serializeRangeToTsv,
  setCellInput,
  setCellsBatch,
  setColWidth,
  setRowHeight,
  shiftFormulaRefs,
  sortSheetByColumn,
  toggleMergeRange,
  undoHistory
} from '../../src/core/spreadsheet'

function makeSheet(
  name: string,
  cells: SpreadsheetSheetData['cells'] = {},
  overrides: Partial<SpreadsheetSheetData> = {}
): SpreadsheetSheetData {
  return {
    name,
    cells,
    merges: [],
    colWidths: {},
    rowHeights: {},
    rowCount: 10,
    colCount: 10,
    ...overrides
  }
}

function makeWorkbook(sheets: SpreadsheetSheetData[], activeSheetIndex = 0): SpreadsheetWorkbookData {
  return { sheets, activeSheetIndex }
}

describe('A1 reference and range utilities', () => {
  it('converts column indices to letters and back across single, double, and triple letters', () => {
    expect(colIndexToLetters(0)).toBe('A')
    expect(colIndexToLetters(25)).toBe('Z')
    expect(colIndexToLetters(26)).toBe('AA')
    expect(colIndexToLetters(27)).toBe('AB')
    expect(colIndexToLetters(51)).toBe('AZ')
    expect(colIndexToLetters(52)).toBe('BA')
    expect(colIndexToLetters(701)).toBe('ZZ')
    expect(colIndexToLetters(702)).toBe('AAA')
    expect(colIndexToLetters(-1)).toBe('')

    expect(colLettersToIndex('A')).toBe(0)
    expect(colLettersToIndex('z')).toBe(25)
    expect(colLettersToIndex('AA')).toBe(26)
    expect(colLettersToIndex('ZZ')).toBe(701)
    expect(colLettersToIndex('AAA')).toBe(702)
    expect(colLettersToIndex('')).toBe(-1)
    expect(colLettersToIndex('A1')).toBe(-1)
  })

  it('parses and formats cell refs and normalized ranges', () => {
    expect(parseCellRef('A1')).toEqual({ row: 0, col: 0 })
    expect(parseCellRef('$B$4')).toEqual({ row: 3, col: 1 })
    expect(parseCellRef(' aa10 ')).toEqual({ row: 9, col: 26 })
    expect(parseCellRef('A0')).toBeNull()
    expect(parseCellRef('123')).toBeNull()

    expect(formatCellRef(0, 0)).toBe('A1')
    expect(formatCellRef(3, 1)).toBe('B4')

    const norm = normalizeRange({ row: 4, col: 3 }, { row: 0, col: 0 })
    expect(norm).toEqual({ startRow: 0, startCol: 0, endRow: 4, endCol: 3 })
    expect(formatRangeRef(norm)).toBe('A1:D5')
    expect(formatRangeRef({ startRow: 3, startCol: 1, endRow: 3, endCol: 1 })).toBe('B4')
    expect(parseRangeRef('B4')).toEqual({ startRow: 3, startCol: 1, endRow: 3, endCol: 1 })
    expect(parseRangeRef('D5:A1')).toEqual({ startRow: 0, startCol: 0, endRow: 4, endCol: 3 })
  })

  it('shifts formula references on row/col insert and delete while respecting $ anchors', () => {
    // Row insert at index 1 (row 2): A1 stays, A2 -> A3, $A$3 stays, A$3 stays, $A3 -> $A4.
    expect(shiftFormulaRefs('=A1+A2+$A$3+A$3+$A3', 'row', 1, 1)).toBe('=A1+A3+$A$3+A$3+$A4')
    expect(shiftFormulaRefs('=SUM(A1:A5)', 'row', 2, 1)).toBe('=SUM(A1:A6)')

    // Row delete at index 2 (row 3): single ref A3 -> #REF!, A4 -> A3, range A1:A5 -> A1:A4.
    expect(shiftFormulaRefs('=A2+A3+A4', 'row', 2, -1)).toBe('=A2+#REF!+A3')
    expect(shiftFormulaRefs('=SUM(A1:A5)', 'row', 2, -1)).toBe('=SUM(A1:A4)')
    expect(shiftFormulaRefs('=SUM(A3:A3)', 'row', 2, -1)).toBe('=SUM(#REF!)')

    // Column insert and delete respecting $ col anchor.
    expect(shiftFormulaRefs('=A1+B1+$B1+B$1', 'col', 1, 1)).toBe('=A1+C1+$B1+C$1')
    expect(shiftFormulaRefs('=B1+C1', 'col', 1, -1)).toBe('=#REF!+B1')

    // Preserves string literals, function names, and other-sheet references.
    expect(shiftFormulaRefs('=LOG10(A2)+Sheet2!A2&"A2"', 'row', 0, 1)).toBe(
      '=LOG10(A3)+Sheet2!A2&"A2"'
    )
  })

  it('rewrites sheet names in formulas with quoting when required', () => {
    expect(renameSheetInFormula("=Sheet2!A1+'Sheet2'!B2+\"Sheet2!C3\"", 'Sheet2', 'Q1 Data')).toBe(
      "='Q1 Data'!A1+'Q1 Data'!B2+\"Sheet2!C3\""
    )
  })
})

describe('formula evaluation and number formatting', () => {
  it('evaluates SUM, AVERAGE, IF, and multi-step dependencies across cells', () => {
    const wb = makeWorkbook([
      makeSheet('Sheet1', {
        A1: { value: 10 },
        A2: { value: 20 },
        A3: { value: 30 },
        A4: { formula: '=SUM(A1:A3)' },
        A5: { formula: '=AVERAGE(A1:A5)' },
        A6: { formula: '=IF(A4>50, "High", "Low")' },
        A7: { formula: '=A4*2 + B1' },
        B1: { formula: '=AVERAGE(A1:A3, B2:B5)' }
      })
    ])

    const result = recalculateWorkbook(wb)
    const cells = result.sheets[0]!.cells
    expect(cells.A4?.value).toBe(60)
    expect(cells.A4?.display).toBe('60')
    expect(cells.A5?.value).toBe(CYCLE_ERROR_CODE)
    expect(cells.B1?.value).toBe(20)
    expect(cells.A6?.value).toBe('High')
    expect(cells.A6?.display).toBe('High')
    expect(cells.A7?.value).toBe(140)
    expect(wb.sheets[0]!.cells.A4?.value).toBeUndefined()
  })

  it('evaluates full-column ranges like SUM(C:C) without scanning 1M rows', () => {
    const wb = makeWorkbook([
      makeSheet('Sheet1', {
        C1: { value: 12 },
        C2: { value: 8 },
        D1: { formula: '=SUM(C:C)' },
        D2: { formula: '=AVERAGE(C1:C10)' }
      })
    ])
    const result = recalculateWorkbook(wb)
    expect(result.sheets[0]!.cells.D1?.value).toBe(20)
    expect(result.sheets[0]!.cells.D2?.value).toBe(10)
  })

  it('evaluates cross-sheet references including quoted sheet names with spaces', () => {
    const wb = makeWorkbook([
      makeSheet('Summary', {
        A1: { formula: '=SUM(Data!A1:A3)' },
        A2: { formula: "='Q1 Revenue'!B1 * 2" },
        A3: { formula: '=MissingSheet!A1' }
      }),
      makeSheet('Data', {
        A1: { value: 5 },
        A2: { value: 15 },
        A3: { value: 25 }
      }),
      makeSheet('Q1 Revenue', {
        B1: { value: 100 }
      })
    ])

    const result = recalculateWorkbook(wb)
    const summary = result.sheets[0]!.cells
    expect(summary.A1?.value).toBe(45)
    expect(summary.A2?.value).toBe(200)
    expect(summary.A3?.value).toBe('#REF!')
  })

  it('detects direct, mutual, range, and cross-sheet circular references as #CYCLE!', () => {
    const wb = makeWorkbook([
      makeSheet('Sheet1', {
        A1: { formula: '=A1+1' },
        B1: { formula: '=C1+1' },
        C1: { formula: '=B1+1' },
        D1: { value: 10 },
        D2: { formula: '=SUM(D1:D3)' },
        D3: { value: 5 },
        E1: { formula: '=Sheet2!A1+1' }
      }),
      makeSheet('Sheet2', {
        A1: { formula: '=Sheet1!E1+1' }
      })
    ])

    const result = recalculateWorkbook(wb)
    const s1 = result.sheets[0]!.cells
    const s2 = result.sheets[1]!.cells
    expect(s1.A1?.value).toBe(CYCLE_ERROR_CODE)
    expect(s1.A1?.display).toBe(CYCLE_ERROR_CODE)
    expect(s1.B1?.value).toBe(CYCLE_ERROR_CODE)
    expect(s1.C1?.value).toBe(CYCLE_ERROR_CODE)
    expect(s1.D2?.value).toBe(CYCLE_ERROR_CODE)
    expect(s1.E1?.value).toBe(CYCLE_ERROR_CODE)
    expect(s2.A1?.value).toBe(CYCLE_ERROR_CODE)
  })

  it('formats numbers, currencies, percentages, dates, booleans, and strings', () => {
    expect(formatCellDisplay(1234.5, 'General')).toBe('1234.5')
    expect(formatCellDisplay(1234.5, '#,##0.00')).toBe('1,234.50')
    expect(formatCellDisplay(1234.5, '$#,##0.00')).toBe('$1,234.50')
    expect(formatCellDisplay(0.125, '0.0%')).toBe('12.5%')
    expect(formatCellDisplay(45292, 'yyyy-mm-dd')).toBe('2024-01-01')
    expect(formatCellDisplay('2024-03-15T10:30:00Z', 'yyyy-mm-dd')).toBe('2024-03-15')
    expect(formatCellDisplay(true)).toBe('TRUE')
    expect(formatCellDisplay(false)).toBe('FALSE')
    expect(formatCellDisplay('hello')).toBe('hello')
    expect(formatCellDisplay(null)).toBe('')
    expect(formatCellDisplay(undefined)).toBe('')
  })
})

describe('immutable workbook operations', () => {
  it('sets cell input (number, boolean, string, formula, empty), clears ranges, and applies styles', () => {
    let wb = makeWorkbook([makeSheet('Sheet1')])
    const original = wb

    wb = setCellInput(wb, 0, 0, 0, '42.5')
    wb = setCellInput(wb, 0, 1, 0, 'true')
    wb = setCellInput(wb, 0, 2, 0, 'Total')
    wb = setCellInput(wb, 0, 3, 0, '=A1*2')

    expect(original.sheets[0]!.cells).toEqual({})
    expect(wb.sheets[0]!.cells.A1?.value).toBe(42.5)
    expect(wb.sheets[0]!.cells.A2?.value).toBe(true)
    expect(wb.sheets[0]!.cells.A2?.display).toBe('TRUE')
    expect(wb.sheets[0]!.cells.A3?.value).toBe('Total')
    expect(wb.sheets[0]!.cells.A4?.value).toBe(85)

    wb = applyRangeStyle(wb, 0, { startRow: 0, startCol: 0, endRow: 3, endCol: 0 }, {
      bold: true,
      numFmt: '$#,##0.00'
    })
    expect(wb.sheets[0]!.cells.A1?.display).toBe('$42.50')
    expect(wb.sheets[0]!.cells.A4?.display).toBe('$85.00')
    expect(wb.sheets[0]!.cells.A1?.style?.bold).toBe(true)

    wb = clearRange(wb, 0, { startRow: 0, startCol: 0, endRow: 0, endCol: 0 })
    expect(wb.sheets[0]!.cells.A1?.value).toBeUndefined()
    expect(wb.sheets[0]!.cells.A1?.style?.bold).toBe(true)
    expect(wb.sheets[0]!.cells.A4?.value).toBe(0)
  })

  it('toggles merged ranges cleanly', () => {
    let wb = makeWorkbook([makeSheet('Sheet1')])
    const r = { startRow: 0, startCol: 0, endRow: 1, endCol: 2 }
    wb = toggleMergeRange(wb, 0, r)
    expect(wb.sheets[0]!.merges).toEqual([r])

    // Overlapping range unmerges.
    wb = toggleMergeRange(wb, 0, { startRow: 1, startCol: 1, endRow: 2, endCol: 2 })
    expect(wb.sheets[0]!.merges).toEqual([])
  })

  it('shifts cells, merges, dimensions, and formulas on row and column insert/delete', () => {
    let wb = makeWorkbook([
      makeSheet(
        'Sheet1',
        {
          A1: { value: 10 },
          A2: { value: 20 },
          A3: { formula: '=SUM(A1:A2)' },
          B2: { value: 99 }
        },
        {
          merges: [{ startRow: 1, startCol: 2, endRow: 2, endCol: 3 }],
          rowHeights: { 1: 40 },
          colWidths: { 1: 150 }
        }
      ),
      makeSheet('Sheet2', {
        A1: { formula: '=Sheet1!A3' }
      })
    ])

    wb = insertRow(wb, 0, 1)
    expect(wb.sheets[0]!.cells.A1?.value).toBe(10)
    expect(wb.sheets[0]!.cells.A2).toBeUndefined()
    expect(wb.sheets[0]!.cells.A3?.value).toBe(20)
    expect(wb.sheets[0]!.cells.A4?.formula).toBe('=SUM(A1:A3)')
    expect(wb.sheets[0]!.cells.A4?.value).toBe(30)
    expect(wb.sheets[0]!.merges).toEqual([{ startRow: 2, startCol: 2, endRow: 3, endCol: 3 }])
    expect(wb.sheets[0]!.rowHeights).toEqual({ 2: 40 })
    expect(wb.sheets[1]!.cells.A1?.formula).toBe('=Sheet1!A4')
    expect(wb.sheets[1]!.cells.A1?.value).toBe(30)

    wb = deleteRow(wb, 0, 1)
    expect(wb.sheets[0]!.cells.A2?.value).toBe(20)
    expect(wb.sheets[0]!.cells.A3?.formula).toBe('=SUM(A1:A2)')
    expect(wb.sheets[0]!.cells.A3?.value).toBe(30)
    expect(wb.sheets[0]!.rowHeights).toEqual({ 1: 40 })

    wb = insertCol(wb, 0, 1)
    expect(wb.sheets[0]!.cells.C2?.value).toBe(99)
    expect(wb.sheets[0]!.colWidths).toEqual({ 2: 150 })
    expect(wb.sheets[0]!.merges).toEqual([{ startRow: 1, startCol: 3, endRow: 2, endCol: 4 }])

    wb = deleteCol(wb, 0, 1)
    expect(wb.sheets[0]!.cells.B2?.value).toBe(99)
    expect(wb.sheets[0]!.colWidths).toEqual({ 1: 150 })
  })

  it('sorts sheet rows ascending and descending with empty cells at the bottom', () => {
    const wb = makeWorkbook([
      makeSheet('Sheet1', {
        A1: { value: 'Name' },
        B1: { value: 'Score' },
        A2: { value: 'Charlie' },
        B2: { value: 30 },
        A3: { value: 'Alice' },
        B3: { value: 10 },
        A4: { value: 'Empty' },
        A5: { value: 'Bob' },
        B5: { value: 20 }
      })
    ])

    const asc = sortSheetByColumn(wb, 0, 1, 'asc', {
      startRow: 1,
      startCol: 0,
      endRow: 4,
      endCol: 1
    })
    expect(asc.sheets[0]!.cells.A2?.value).toBe('Alice')
    expect(asc.sheets[0]!.cells.A3?.value).toBe('Bob')
    expect(asc.sheets[0]!.cells.A4?.value).toBe('Charlie')
    expect(asc.sheets[0]!.cells.A5?.value).toBe('Empty')

    const desc = sortSheetByColumn(wb, 0, 1, 'desc', {
      startRow: 1,
      startCol: 0,
      endRow: 4,
      endCol: 1
    })
    expect(desc.sheets[0]!.cells.A2?.value).toBe('Charlie')
    expect(desc.sheets[0]!.cells.A3?.value).toBe('Bob')
    expect(desc.sheets[0]!.cells.A4?.value).toBe('Alice')
    expect(desc.sheets[0]!.cells.A5?.value).toBe('Empty')
  })

  it('supports sheet add, rename, duplicate, reorder, delete, and row/col resizing', () => {
    let wb = makeWorkbook([
      makeSheet('Main', { A1: { value: 7 } })
    ])

    wb = addSheet(wb, 'Metrics')
    expect(wb.sheets.map((s) => s.name)).toEqual(['Main', 'Metrics'])
    expect(wb.activeSheetIndex).toBe(1)

    wb = setCellInput(wb, 1, 0, 0, '=Main!A1*3')
    expect(wb.sheets[1]!.cells.A1?.value).toBe(21)

    wb = renameSheet(wb, 0, 'Core Data')
    expect(wb.sheets[0]!.name).toBe('Core Data')
    expect(wb.sheets[1]!.cells.A1?.formula).toBe("='Core Data'!A1*3")
    expect(wb.sheets[1]!.cells.A1?.value).toBe(21)

    wb = duplicateSheet(wb, 0)
    expect(wb.sheets.map((s) => s.name)).toEqual(['Core Data', 'Core Data (Copy)', 'Metrics'])
    expect(wb.sheets[1]!.cells.A1?.value).toBe(7)

    wb = reorderSheet(wb, 2, 0)
    expect(wb.sheets.map((s) => s.name)).toEqual(['Metrics', 'Core Data', 'Core Data (Copy)'])

    wb = deleteSheet(wb, 2)
    expect(wb.sheets.map((s) => s.name)).toEqual(['Metrics', 'Core Data'])

    wb = deleteSheet(wb, 0)
    expect(wb.sheets).toHaveLength(1)
    // Cannot delete the last remaining sheet.
    const unchanged = deleteSheet(wb, 0)
    expect(unchanged.sheets).toHaveLength(1)

    wb = setColWidth(wb, 0, 2, 180)
    wb = setRowHeight(wb, 0, 4, 36)
    expect(wb.sheets[0]!.colWidths[2]).toBe(180)
    expect(wb.sheets[0]!.rowHeights[4]).toBe(36)
  })

  it('serializes and pastes TSV including quoted cells with tabs, newlines, and quotes', () => {
    const wb = recalculateWorkbook(
      makeWorkbook([
        makeSheet('Sheet1', {
          A1: { value: 'Hello\tWorld' },
          B1: { value: 'Line 1\nLine 2' },
          A2: { value: 'Say "Hi"' },
          B2: { value: 42 }
        })
      ])
    )

    const tsv = serializeRangeToTsv(wb.sheets[0]!, {
      startRow: 0,
      startCol: 0,
      endRow: 1,
      endCol: 1
    })
    expect(tsv).toBe('"Hello\tWorld"\t"Line 1\nLine 2"\n"Say ""Hi"""\t42')

    const pasted = pasteTsvIntoRange(makeWorkbook([makeSheet('Target')]), 0, 1, 2, `${tsv}\n`)
    const targetCells = pasted.sheets[0]!.cells
    expect(targetCells.C2?.value).toBe('Hello\tWorld')
    expect(targetCells.D2?.value).toBe('Line 1\nLine 2')
    expect(targetCells.C3?.value).toBe('Say "Hi"')
    expect(targetCells.D3?.value).toBe(42)
    expect(targetCells.C4).toBeUndefined()
  })

  it('manages undo/redo history stacks cleanly', () => {
    const wb0 = makeWorkbook([makeSheet('Sheet1')])
    const wb1 = setCellInput(wb0, 0, 0, 0, '10')
    const wb2 = setCellInput(wb1, 0, 0, 0, '20')
    const wb3 = setCellInput(wb2, 0, 0, 0, '30')

    let history = createHistory(wb0, 2)
    expect(canUndo(history)).toBe(false)
    expect(canRedo(history)).toBe(false)

    history = pushHistory(history, wb1)
    history = pushHistory(history, wb2)
    history = pushHistory(history, wb3)
    expect(history.past).toHaveLength(2)
    expect(canUndo(history)).toBe(true)

    history = undoHistory(history)
    expect(history.present.sheets[0]!.cells.A1?.value).toBe(20)
    expect(canRedo(history)).toBe(true)

    history = redoHistory(history)
    expect(history.present.sheets[0]!.cells.A1?.value).toBe(30)
    expect(canRedo(history)).toBe(false)

    history = undoHistory(history)
    const wbBranch = setCellInput(history.present, 0, 0, 0, '99')
    history = pushHistory(history, wbBranch)
    expect(canRedo(history)).toBe(false)
    expect(history.present.sheets[0]!.cells.A1?.value).toBe(99)
  })

  it('batches cell inputs/styles and shifts multi-row/col inserts and deletes across cells, merges, dimensions, and AutoFilters in one pass', () => {
    let wb = makeWorkbook([
      makeSheet(
        'Data',
        {
          A1: { value: 'H1' },
          B1: { value: 'H2' },
          C1: { value: 'H3' },
          A2: { value: 10 },
          A5: { value: 40 },
          B6: { formula: '=SUM(A2:A5)' }
        },
        {
          merges: [
            { startRow: 1, startCol: 1, endRow: 3, endCol: 1 }, // B2:B4 -> fully inside rows 2..4 (0-based 1..3)
            { startRow: 0, startCol: 2, endRow: 4, endCol: 2 } // C1:C5 -> shrinks to C1:C2
          ],
          rowHeights: { 0: 24, 2: 30, 5: 40 },
          hiddenRows: [2, 5],
          autoFilter: {
            range: { startRow: 0, startCol: 0, endRow: 5, endCol: 2 },
            columns: { 0: { kind: 'values', values: ['10'] }, 2: { kind: 'values', values: ['x'] } },
            sort: { col: 2, direction: 'asc', kind: 'value' }
          }
        }
      ),
      makeSheet('Summary', {
        A1: { formula: '=Data!A5' }
      })
    ])

    // Deferred batch write does not calculate until recalculated explicitly.
    wb = setCellsBatch(
      wb,
      0,
      [
        { row: 1, col: 0, rawInput: '15', stylePatch: { bold: true } },
        { row: 4, col: 0, rawInput: '45' }
      ],
      { recalculate: false }
    )
    expect(wb.sheets[0]!.cells.A2?.value).toBe(15)
    expect(wb.sheets[0]!.cells.A2?.style?.bold).toBe(true)
    expect(wb.sheets[0]!.cells.B6?.value).toBeUndefined()

    // Insert 2 rows at row 1 then delete them back to verify round-trip multi-row insert.
    wb = insertRows(wb, 0, 1, 2, { recalculate: false })
    expect(wb.sheets[0]!.cells.A7?.value).toBe(45)
    wb = deleteRows(wb, 0, 1, 2, { recalculate: false })
    expect(wb.sheets[0]!.cells.A5?.value).toBe(45)

    // Delete 3 rows at 0-based row 1 (Excel rows 2..4) in a single pass.
    wb = deleteRows(wb, 0, 1, 3)
    const dataSheet = wb.sheets[0]!
    expect(dataSheet.cells.A2?.value).toBe(45) // formerly A5
    expect(dataSheet.cells.B3?.formula).toBe('=SUM(A2:A2)') // formerly B6 (=SUM(A2:A5))
    expect(dataSheet.cells.B3?.value).toBe(45)
    expect(wb.sheets[1]!.cells.A1?.formula).toBe('=Data!A2')
    expect(wb.sheets[1]!.cells.A1?.value).toBe(45)
    expect(dataSheet.merges).toEqual([{ startRow: 0, startCol: 2, endRow: 1, endCol: 2 }])
    expect(dataSheet.rowHeights).toEqual({ 0: 24, 2: 40 })
    expect(dataSheet.hiddenRows).toEqual([2])
    expect(dataSheet.autoFilter?.range).toEqual({ startRow: 0, startCol: 0, endRow: 2, endCol: 2 })

    // Insert 2 columns at col 1 (B), then delete 2 columns at col 1 (B).
    const withCols = insertCols(wb, 0, 1, 2)
    expect(withCols.sheets[0]!.autoFilter?.range).toEqual({
      startRow: 0,
      startCol: 0,
      endRow: 2,
      endCol: 4
    })
    expect(withCols.sheets[0]!.autoFilter?.sort).toEqual({ col: 4, direction: 'asc', kind: 'value' })
    expect(withCols.sheets[0]!.autoFilter?.columns[4]).toEqual({ kind: 'values', values: ['x'] })

    const restoredCols = deleteCols(withCols, 0, 1, 2)
    expect(restoredCols.sheets[0]!.autoFilter?.range).toEqual({
      startRow: 0,
      startCol: 0,
      endRow: 2,
      endCol: 2
    })
    expect(restoredCols.sheets[0]!.autoFilter?.sort).toEqual({
      col: 2,
      direction: 'asc',
      kind: 'value'
    })
    expect(restoredCols.sheets[0]!.autoFilter?.columns[2]).toEqual({
      kind: 'values',
      values: ['x']
    })
  })
})
