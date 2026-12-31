import { describe, expect, it } from 'vitest'
import type { SpreadsheetCellData, SpreadsheetWorkbookData } from '@shared/types'
import { datePartsToExcelSerial } from '../../src/core/spreadsheet/numfmt'
import { recalculateWorkbook } from '../../src/core/spreadsheet/formulas'
import {
  autoFillRange,
  autoFitRowHeights,
  computeDoubleClickFillTarget,
  computeSelectionStats,
  fillSelectionDown,
  fillSelectionRight,
  findCellsInSheet,
  findEdgeCell,
  findSmartSelectRegion,
  replaceInSheet
} from '../../src/core/spreadsheet/ergonomics'

function makeWb(
  cells: Record<string, SpreadsheetCellData>,
  extra?: Partial<SpreadsheetWorkbookData['sheets'][0]>
): SpreadsheetWorkbookData {
  return recalculateWorkbook({
    activeSheetIndex: 0,
    sheets: [
      {
        name: 'Sheet1',
        rowCount: 20,
        colCount: 10,
        cells,
        colWidths: {},
        rowHeights: {},
        merges: [],
        ...extra
      }
    ]
  })
}

describe('spreadsheet ergonomics core — autoFillRange', () => {
  it('copies a single numeric cell verbatim and extrapolates arithmetic sequences', () => {
    const wbSingle = makeWb({ A1: { value: 5 } })
    const singleFilled = autoFillRange(
      wbSingle,
      0,
      { startRow: 0, startCol: 0, endRow: 0, endCol: 0 },
      { startRow: 0, startCol: 0, endRow: 3, endCol: 0 }
    )
    expect(singleFilled.sheets[0]!.cells.A2?.value).toBe(5)
    expect(singleFilled.sheets[0]!.cells.A3?.value).toBe(5)
    expect(singleFilled.sheets[0]!.cells.A4?.value).toBe(5)

    const wbSeq = makeWb({ A1: { value: 1 }, A2: { value: 2 } })
    const seqFilled = autoFillRange(
      wbSeq,
      0,
      { startRow: 0, startCol: 0, endRow: 1, endCol: 0 },
      { startRow: 0, startCol: 0, endRow: 4, endCol: 0 }
    )
    expect(seqFilled.sheets[0]!.cells.A3?.value).toBe(3)
    expect(seqFilled.sheets[0]!.cells.A4?.value).toBe(4)
    expect(seqFilled.sheets[0]!.cells.A5?.value).toBe(5)

    // Upward extrapolation: A4=10, A5=20 -> A3=0, A2=-10
    const wbUp = makeWb({ A4: { value: 10 }, A5: { value: 20 } })
    const upFilled = autoFillRange(
      wbUp,
      0,
      { startRow: 3, startCol: 0, endRow: 4, endCol: 0 },
      { startRow: 1, startCol: 0, endRow: 4, endCol: 0 }
    )
    expect(upFilled.sheets[0]!.cells.A3?.value).toBe(0)
    expect(upFilled.sheets[0]!.cells.A2?.value).toBe(-10)
  })

  it('fits linear least-squares trend for non-uniform numeric sequences', () => {
    // Points (0, 1), (1, 2), (2, 4) -> slope b = 1.5, intercept a = 5/6
    // idx=3 -> 5/6 + 4.5 = 5.333333...
    const wb = makeWb({ A1: { value: 1 }, A2: { value: 2 }, A3: { value: 4 } })
    const filled = autoFillRange(
      wb,
      0,
      { startRow: 0, startCol: 0, endRow: 2, endCol: 0 },
      { startRow: 0, startCol: 0, endRow: 3, endCol: 0 }
    )
    expect(Number(filled.sheets[0]!.cells.A4?.value)).toBeCloseTo(16 / 3, 6)
  })

  it('extrapolates Excel date serials including month-end leap/non-leap clamping and ISO dates', () => {
    const fmt = 'yyyy-mm-dd'
    const jan31 = datePartsToExcelSerial(2024, 1, 31)!
    const feb29 = datePartsToExcelSerial(2024, 2, 29)!
    const mar31 = datePartsToExcelSerial(2024, 3, 31)!
    const apr30 = datePartsToExcelSerial(2024, 4, 30)!

    const wbMonthEnd = makeWb({
      A1: { value: jan31, style: { numFmt: fmt } },
      A2: { value: feb29, style: { numFmt: fmt } }
    })
    const filledMonthEnd = autoFillRange(
      wbMonthEnd,
      0,
      { startRow: 0, startCol: 0, endRow: 1, endCol: 0 },
      { startRow: 0, startCol: 0, endRow: 3, endCol: 0 }
    )
    expect(filledMonthEnd.sheets[0]!.cells.A3?.value).toBe(mar31)
    expect(filledMonthEnd.sheets[0]!.cells.A4?.value).toBe(apr30)
    expect(filledMonthEnd.sheets[0]!.cells.A3?.style?.numFmt).toBe(fmt)

    // Single Excel date steps by +1 day
    const wbSingleDate = makeWb({
      B1: { value: feb29, style: { numFmt: fmt } }
    })
    const filledSingle = autoFillRange(
      wbSingleDate,
      0,
      { startRow: 0, startCol: 1, endRow: 0, endCol: 1 },
      { startRow: 0, startCol: 1, endRow: 1, endCol: 1 }
    )
    expect(filledSingle.sheets[0]!.cells.B2?.value).toBe(feb29 + 1)

    // ISO date string sequence
    const wbIso = makeWb({ C1: { value: '2026-01-31' }, C2: { value: '2026-02-28' } })
    const filledIso = autoFillRange(
      wbIso,
      0,
      { startRow: 0, startCol: 2, endRow: 1, endCol: 2 },
      { startRow: 0, startCol: 2, endRow: 3, endCol: 2 }
    )
    expect(filledIso.sheets[0]!.cells.C3?.value).toBe('2026-03-31')
    expect(filledIso.sheets[0]!.cells.C4?.value).toBe('2026-04-30')
  })

  it('extrapolates weekdays and months preserving casing and stride', () => {
    const wb = makeWb({
      A1: { value: 'Mon' },
      B1: { value: 'JANUARY' },
      C1: { value: 'Jan' },
      C2: { value: 'Mar' }
    })
    const r1 = autoFillRange(
      wb,
      0,
      { startRow: 0, startCol: 0, endRow: 0, endCol: 0 },
      { startRow: 0, startCol: 0, endRow: 2, endCol: 0 }
    )
    expect(r1.sheets[0]!.cells.A2?.value).toBe('Tue')
    expect(r1.sheets[0]!.cells.A3?.value).toBe('Wed')

    const r2 = autoFillRange(
      wb,
      0,
      { startRow: 0, startCol: 1, endRow: 0, endCol: 1 },
      { startRow: 0, startCol: 1, endRow: 1, endCol: 1 }
    )
    expect(r2.sheets[0]!.cells.B2?.value).toBe('FEBRUARY')

    const r3 = autoFillRange(
      wb,
      0,
      { startRow: 0, startCol: 2, endRow: 1, endCol: 2 },
      { startRow: 0, startCol: 2, endRow: 3, endCol: 2 }
    )
    expect(r3.sheets[0]!.cells.C3?.value).toBe('May')
    expect(r3.sheets[0]!.cells.C4?.value).toBe('Jul')
  })

  it('extrapolates text+integer preserving zero-padding and clamping backward fill at 0', () => {
    const wb = makeWb({ A1: { value: 'Row 01' }, B5: { value: 'Item 2' } })
    const fwd = autoFillRange(
      wb,
      0,
      { startRow: 0, startCol: 0, endRow: 0, endCol: 0 },
      { startRow: 0, startCol: 0, endRow: 2, endCol: 0 }
    )
    expect(fwd.sheets[0]!.cells.A2?.value).toBe('Row 02')
    expect(fwd.sheets[0]!.cells.A3?.value).toBe('Row 03')

    // Dragging B5 ("Item 2") up 4 rows -> B4="Item 1", B3="Item 0", B2="Item 0", B1="Item 0" (never negative!)
    const back = autoFillRange(
      wb,
      0,
      { startRow: 4, startCol: 1, endRow: 4, endCol: 1 },
      { startRow: 0, startCol: 1, endRow: 4, endCol: 1 }
    )
    expect(back.sheets[0]!.cells.B4?.value).toBe('Item 1')
    expect(back.sheets[0]!.cells.B3?.value).toBe('Item 0')
    expect(back.sheets[0]!.cells.B2?.value).toBe('Item 0')
    expect(back.sheets[0]!.cells.B1?.value).toBe('Item 0')
  })

  it('shifts relative formulas, copies styles, recalculates, and anchors upward copyOnly phase to sourceRange', () => {
    const wb = makeWb({
      A1: { value: 10 },
      A2: { value: 20 },
      A3: { value: 30 },
      B1: { formula: '=A1*2', style: { bold: true } }
    })
    const filled = autoFillRange(
      wb,
      0,
      { startRow: 0, startCol: 1, endRow: 0, endCol: 1 },
      { startRow: 0, startCol: 1, endRow: 2, endCol: 1 }
    )
    expect(filled.sheets[0]!.cells.B2?.formula).toBe('=A2*2')
    expect(filled.sheets[0]!.cells.B2?.value).toBe(40)
    expect(filled.sheets[0]!.cells.B2?.style?.bold).toBe(true)
    expect(filled.sheets[0]!.cells.B3?.formula).toBe('=A3*2')
    expect(filled.sheets[0]!.cells.B3?.value).toBe(60)

    // copyOnly upward: source rows 2..3 (A3='X', A4='Y') dragged up to rows 0..3 -> A2='Y', A1='X'
    const wbCopy = makeWb({ A3: { value: 'X' }, A4: { value: 'Y' } })
    const upCopy = autoFillRange(
      wbCopy,
      0,
      { startRow: 2, startCol: 0, endRow: 3, endCol: 0 },
      { startRow: 0, startCol: 0, endRow: 3, endCol: 0 },
      { copyOnly: true }
    )
    expect(upCopy.sheets[0]!.cells.A2?.value).toBe('Y')
    expect(upCopy.sheets[0]!.cells.A1?.value).toBe('X')
  })
})

describe('spreadsheet ergonomics core — double-click fill & Fill Down/Right', () => {
  it('computes double-click fill target from left adjacent column first, then right adjacent', () => {
    const wb = makeWb({
      A1: { value: 1 },
      A2: { value: 2 },
      A3: { value: 3 },
      B1: { formula: '=A1*10' },
      D1: { value: 10 },
      D2: { value: 20 }
    })
    const leftTarget = computeDoubleClickFillTarget(wb.sheets[0]!, {
      startRow: 0,
      startCol: 1,
      endRow: 0,
      endCol: 1
    })
    expect(leftTarget).toEqual({ startRow: 0, startCol: 1, endRow: 2, endCol: 1 })

    // C1 has empty left at B2? Wait B1 is populated so let's test C1 with right guide D1:D2 when B1 is empty
    const wbRight = makeWb({
      C1: { value: 'x' },
      D1: { value: 10 },
      D2: { value: 20 },
      D3: { value: 30 }
    })
    const rightTarget = computeDoubleClickFillTarget(wbRight.sheets[0]!, {
      startRow: 0,
      startCol: 2,
      endRow: 0,
      endCol: 2
    })
    expect(rightTarget).toEqual({ startRow: 0, startCol: 2, endRow: 2, endCol: 2 })

    // Nothing extends below endRow -> null
    const noneTarget = computeDoubleClickFillTarget(wb.sheets[0]!, {
      startRow: 0,
      startCol: 1,
      endRow: 2,
      endCol: 1
    })
    expect(noneTarget).toBeNull()
  })

  it('fills down (Cmd/Ctrl+D) and right (Cmd/Ctrl+R) for both multi-cell and single-row/col selections', () => {
    const wb = makeWb({
      A1: { value: 10 },
      A2: { value: 20 },
      B1: { formula: '=A1+1' }
    })
    const downMulti = fillSelectionDown(wb, 0, { startRow: 0, startCol: 1, endRow: 1, endCol: 1 })
    expect(downMulti.sheets[0]!.cells.B2?.formula).toBe('=A2+1')
    expect(downMulti.sheets[0]!.cells.B2?.value).toBe(21)

    // Single row at row 1 copies from row 0
    const downSingle = fillSelectionDown(wb, 0, { startRow: 1, startCol: 1, endRow: 1, endCol: 1 })
    expect(downSingle.sheets[0]!.cells.B2?.formula).toBe('=A2+1')

    // Single row at row 0 is a no-op
    expect(fillSelectionDown(wb, 0, { startRow: 0, startCol: 1, endRow: 0, endCol: 1 })).toBe(wb)

    const rightMulti = fillSelectionRight(wb, 0, { startRow: 0, startCol: 0, endRow: 0, endCol: 2 })
    expect(rightMulti.sheets[0]!.cells.B1?.value).toBe(10)
    expect(rightMulti.sheets[0]!.cells.C1?.value).toBe(10)

    // Single col at col 1 copies from col 0
    const rightSingle = fillSelectionRight(wb, 0, { startRow: 0, startCol: 1, endRow: 0, endCol: 1 })
    expect(rightSingle.sheets[0]!.cells.B1?.value).toBe(10)
  })
})

describe('spreadsheet ergonomics core — navigation & row auto-fit', () => {
  it('findEdgeCell jumps contiguous edges and skips hidden rows/cols', () => {
    const wb = makeWb({
      A1: { value: 1 },
      A2: { value: 2 },
      A3: { value: 3 },
      // A4 is blank, A5 is hidden populated, A6 is visible populated
      A5: { value: 5 },
      A6: { value: 6 }
    })
    const hiddenRows = new Set([4]) // row 4 = A5
    // From A1 down -> lands on A3 (end of contiguous block)
    expect(findEdgeCell(wb.sheets[0]!, 0, 0, 1, 0, 10, 5, hiddenRows)).toEqual({ row: 2, col: 0 })
    // From A3 down -> skips blank A4 and hidden A5 -> lands on A6 (row 5)
    expect(findEdgeCell(wb.sheets[0]!, 2, 0, 1, 0, 10, 5, hiddenRows)).toEqual({ row: 5, col: 0 })
    // From A6 down -> no more populated -> lands on last visible row (row 9)
    expect(findEdgeCell(wb.sheets[0]!, 5, 0, 1, 0, 10, 5, hiddenRows)).toEqual({ row: 9, col: 0 })
  })

  it('findSmartSelectRegion expands contiguous non-empty block and falls back to full sheet', () => {
    const wb = makeWb({
      B2: { value: 'H1' },
      C2: { value: 'H2' },
      B3: { value: 1 },
      C3: { value: 2 },
      F10: { value: 'far' }
    })
    expect(findSmartSelectRegion(wb.sheets[0]!, 1, 1, 20, 10)).toEqual({
      startRow: 1,
      startCol: 1,
      endRow: 2,
      endCol: 2
    })
    // Empty cell -> full sheet
    expect(findSmartSelectRegion(wb.sheets[0]!, 5, 5, 20, 10)).toEqual({
      startRow: 0,
      startCol: 0,
      endRow: 19,
      endCol: 9
    })
  })

  it('autoFitRowHeights scales for multiline text, wrapped text, and fontSize within [22, 260]', () => {
    const wb = makeWb(
      {
        A1: { value: 'Line 1\nLine 2\nLine 3' },
        A2: { value: 'A very long wrapped sentence that spans multiple lines', style: { wrap: true } },
        A3: { value: 'Big', style: { fontSize: 28 } }
      },
      { colWidths: { 0: 80 } }
    )
    const fitted = autoFitRowHeights(wb, 0, [0, 1, 2])
    expect(fitted.sheets[0]!.rowHeights[0]!).toBeGreaterThanOrEqual(54)
    expect(fitted.sheets[0]!.rowHeights[1]!).toBeGreaterThan(24)
    expect(fitted.sheets[0]!.rowHeights[2]!).toBeGreaterThan(34)
    expect(fitted.sheets[0]!.rowHeights[0]!).toBeLessThanOrEqual(260)
  })
})

describe('spreadsheet ergonomics core — Find & Replace and Selection Stats', () => {
  it('findCellsInSheet matches formula display values by default while replaceInSheet skips formulas unless searchFormulas is true', () => {
    const wb = makeWb({
      A1: { value: 100 },
      A2: { value: 50 },
      A3: { formula: '=SUM(A1:A2)' }, // display "150"
      B1: { value: 1000, style: { numFmt: '$#,##0.00' } },
      C1: { value: 'a-a-a' }
    })

    // Default Find matches formula display "150"
    const hits = findCellsInSheet(wb.sheets[0]!, '150')
    expect(hits.map((h) => h.address)).toEqual(['A3'])

    // Default Replace on formula cell skips it
    const skipRes = replaceInSheet(wb, 0, '150', '999', { targetAddress: 'A3' })
    expect(skipRes.replacedCells).toBe(0)
    expect(skipRes.skippedFormula).toBe(true)
    expect(skipRes.workbook.sheets[0]!.cells.A3?.formula).toBe('=SUM(A1:A2)')

    // searchFormulas: true replaces inside formula and recalculates
    const formulaRes = replaceInSheet(wb, 0, 'A2', 'A1', { searchFormulas: true })
    expect(formulaRes.replacedCells).toBe(1)
    expect(formulaRes.workbook.sheets[0]!.cells.A3?.formula).toBe('=SUM(A1:A1)')
    expect(formulaRes.workbook.sheets[0]!.cells.A3?.value).toBe(100)

    // Formatted numeric cell: replacing raw "1000" -> "2500" preserves numeric type and numFmt
    const numRes = replaceInSheet(wb, 0, '1000', '2500')
    expect(numRes.replacedCells).toBe(1)
    expect(numRes.workbook.sheets[0]!.cells.B1?.value).toBe(2500)
    expect(numRes.workbook.sheets[0]!.cells.B1?.style?.numFmt).toBe('$#,##0.00')

    // Multiple occurrences in one cell
    const multiRes = replaceInSheet(wb, 0, 'a', 'b')
    expect(multiRes.replacedCells).toBe(1)
    expect(multiRes.replacedOccurrences).toBe(3)
    expect(multiRes.workbook.sheets[0]!.cells.C1?.value).toBe('b-b-b')

    // matchCase & wholeCell
    const caseHits = findCellsInSheet(wb.sheets[0]!, 'A-A-A', { matchCase: true })
    expect(caseHits).toHaveLength(0)
    const wholeHits = findCellsInSheet(wb.sheets[0]!, 'a', { wholeCell: true })
    expect(wholeHits).toHaveLength(0)
  })

  it('replaceInSheet preserves leading-zero strings & @ text format and parses percent replacements to numbers', () => {
    const wb = makeWb({
      A1: { value: '02138' },
      A2: { value: '100', style: { numFmt: '@' } },
      A3: { value: 0.25, style: { numFmt: '0%' } }
    })

    const zipRes = replaceInSheet(wb, 0, '8', '9', { targetAddress: 'A1' })
    expect(zipRes.workbook.sheets[0]!.cells.A1?.value).toBe('02139')

    const textFmtRes = replaceInSheet(wb, 0, '100', '200', { targetAddress: 'A2' })
    expect(textFmtRes.workbook.sheets[0]!.cells.A2?.value).toBe('200')

    const pctRes = replaceInSheet(wb, 0, '25%', '50%', { targetAddress: 'A3' })
    expect(pctRes.workbook.sheets[0]!.cells.A3?.value).toBe(0.5)
    expect(pctRes.workbook.sheets[0]!.cells.A3?.style?.numFmt).toBe('0%')
  })

  it('computeSelectionStats skips hidden rows/cols and deduplicates merged cells', () => {
    const wb = makeWb(
      {
        A1: { value: 10 },
        A3: { value: 20 },
        A4: { value: 999 }, // hidden row
        B3: { value: 'hello' }
      },
      {
        merges: [{ startRow: 0, startCol: 0, endRow: 1, endCol: 1 }] // A1:B2 merged
      }
    )
    const stats = computeSelectionStats(
      wb.sheets[0]!,
      { startRow: 0, startCol: 0, endRow: 3, endCol: 1 },
      new Set([3]) // row 3 = A4 hidden
    )
    expect(stats.nonEmptyCount).toBe(3) // A1 (once!), A3, B3
    expect(stats.numericCount).toBe(2) // 10, 20
    expect(stats.sum).toBe(30)
    expect(stats.average).toBe(15)
    expect(stats.min).toBe(10)
    expect(stats.max).toBe(20)
  })
})
