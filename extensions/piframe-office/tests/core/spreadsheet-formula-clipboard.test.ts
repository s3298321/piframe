import { describe, expect, it } from 'vitest'
import type { SpreadsheetCellData, SpreadsheetWorkbookData } from '@shared/types'
import { recalculateWorkbook } from '../../src/core/spreadsheet/formulas'
import {
  cycleFormulaRefAnchorAtCursor,
  extractFormulaReferenceHighlights,
  insertOrReplaceFormulaRef,
  isFormulaRefInsertPosition
} from '../../src/core/spreadsheet/formula-editing'
import {
  captureClipboardSnapshot,
  pasteClipboardSnapshot
} from '../../src/core/spreadsheet/ergonomics'

function makeWb(
  cells: Record<string, SpreadsheetCellData>,
  extraSheets?: SpreadsheetWorkbookData['sheets']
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
        merges: []
      },
      ...(extraSheets ?? [])
    ]
  })
}

describe('spreadsheet formula editing helpers', () => {
  it('extractFormulaReferenceHighlights deduplicates colorIndex, ignores strings, handles sheet prefixes and incomplete formulas', () => {
    const h1 = extractFormulaReferenceHighlights('=SUM(A1:A5)+B2+A1:A5', 'Sheet1', 'Sheet1')
    expect(h1).toHaveLength(3)
    expect(h1[0]!.range).toEqual({ startRow: 0, startCol: 0, endRow: 4, endCol: 0 })
    expect(h1[1]!.range).toEqual({ startRow: 1, startCol: 1, endRow: 1, endCol: 1 })
    expect(h1[0]!.colorIndex).toBe(h1[2]!.colorIndex)
    expect(h1[0]!.colorIndex).not.toBe(h1[1]!.colorIndex)

    // Ignore refs inside string literals and function names like LOG10(
    const hStr = extractFormulaReferenceHighlights('="A1"+LOG10(B2)', 'Sheet1', 'Sheet1')
    expect(hStr).toHaveLength(1)
    expect(hStr[0]!.text).toBe('B2')

    // Cross-sheet prefixes & filtering by currentSheetName
    const hCross = extractFormulaReferenceHighlights(
      "=A1+Sheet2!C1:D2+'Q1 Data'!$E$4",
      'q1 data',
      'Sheet1'
    )
    expect(hCross).toHaveLength(1)
    expect(hCross[0]!.range).toEqual({ startRow: 3, startCol: 4, endRow: 3, endCol: 4 })

    const hSheet2 = extractFormulaReferenceHighlights("=A1+Sheet2!C1:D2", 'Sheet2', 'Sheet1')
    expect(hSheet2).toHaveLength(1)
    expect(hSheet2[0]!.range).toEqual({ startRow: 0, startCol: 2, endRow: 1, endCol: 3 })

    // Incomplete formula must not throw
    const hInc = extractFormulaReferenceHighlights('=SUM(A1:A3, ', 'Sheet1', 'Sheet1')
    expect(hInc).toHaveLength(1)
    expect(hInc[0]!.range).toEqual({ startRow: 0, startCol: 0, endRow: 2, endCol: 0 })
  })

  it('isFormulaRefInsertPosition detects valid Excel point-mode positions', () => {
    expect(isFormulaRefInsertPosition('=', 1)).toBe(true)
    expect(isFormulaRefInsertPosition('=SUM(', 5)).toBe(true)
    expect(isFormulaRefInsertPosition('=SUM(A1, ', 9)).toBe(true)
    expect(isFormulaRefInsertPosition('=A1 + ', 6)).toBe(true)
    expect(isFormulaRefInsertPosition('=A1:', 4)).toBe(true)
    expect(isFormulaRefInsertPosition('=A1', 3)).toBe(false)
    expect(isFormulaRefInsertPosition('=SUM', 4)).toBe(false)
    expect(isFormulaRefInsertPosition('="A1+"', 5)).toBe(false)
    expect(isFormulaRefInsertPosition('plain text+', 11)).toBe(false)
  })

  it('insertOrReplaceFormulaRef inserts fresh refs and replaces active pickSpan on drag', () => {
    const first = insertOrReplaceFormulaRef('=SUM()', 5, 5, 'A1')
    expect(first.value).toBe('=SUM(A1)')
    expect(first.caretPos).toBe(7)
    expect(first.pickSpan).toEqual({ start: 5, end: 7 })

    const dragged = insertOrReplaceFormulaRef(first.value, first.caretPos, first.caretPos, 'A1:B4', first.pickSpan)
    expect(dragged.value).toBe('=SUM(A1:B4)')
    expect(dragged.caretPos).toBe(10)
    expect(dragged.pickSpan).toEqual({ start: 5, end: 10 })
  })

  it('cycleFormulaRefAnchorAtCursor cycles A1 -> $A$1 -> A$1 -> $A1 -> A1 for cells and ranges', () => {
    let f = '=A1+1'
    const c1 = cycleFormulaRefAnchorAtCursor(f, 2)!
    expect(c1.value).toBe('=$A$1+1')
    const c2 = cycleFormulaRefAnchorAtCursor(c1.value, c1.selEnd)!
    expect(c2.value).toBe('=A$1+1')
    const c3 = cycleFormulaRefAnchorAtCursor(c2.value, c2.selEnd)!
    expect(c3.value).toBe('=$A1+1')
    const c4 = cycleFormulaRefAnchorAtCursor(c3.value, c3.selEnd)!
    expect(c4.value).toBe('=A1+1')

    // Range with sheet prefix cycles both endpoints in lockstep
    const r1 = cycleFormulaRefAnchorAtCursor('=SUM(Sheet2!A1:B5)', 14)!
    expect(r1.value).toBe('=SUM(Sheet2!$A$1:$B$5)')
    const r2 = cycleFormulaRefAnchorAtCursor(r1.value, r1.selEnd)!
    expect(r2.value).toBe('=SUM(Sheet2!A$1:B$5)')
    const r3 = cycleFormulaRefAnchorAtCursor(r2.value, r2.selEnd)!
    expect(r3.value).toBe('=SUM(Sheet2!$A1:$B5)')
    const r4 = cycleFormulaRefAnchorAtCursor(r3.value, r3.selEnd)!
    expect(r4.value).toBe('=SUM(Sheet2!A1:B5)')

    // Returns null inside string literal, on function name, or non-formula
    expect(cycleFormulaRefAnchorAtCursor('="A1"', 3)).toBeNull()
    expect(cycleFormulaRefAnchorAtCursor('=SUM(A1)', 2)).toBeNull()
    expect(cycleFormulaRefAnchorAtCursor('A1', 1)).toBeNull()
  })
})

describe('spreadsheet rich internal clipboard & Paste Special', () => {
  it('captures only visible rows/cols matching tsv and shifts formulas accurately from sourceRow/sourceCol', () => {
    const wb = makeWb({
      A1: { value: 10 },
      A2: { value: 20 }, // hidden row
      A3: { value: 30 },
      B1: { formula: '=A1*2', style: { bold: true, fill: '#ffeeaa' } },
      B2: { formula: '=A2*2' }, // hidden row
      B3: { formula: '=A3*2', style: { italic: true } }
    })

    const snap = captureClipboardSnapshot(
      wb.sheets[0]!,
      0,
      { startRow: 0, startCol: 1, endRow: 2, endCol: 1 },
      false,
      { hiddenRows: new Set([1]) }
    )
    expect(snap.rows).toHaveLength(2)
    expect(snap.rows[0]![0]?.sourceRow).toBe(0)
    expect(snap.rows[1]![0]?.sourceRow).toBe(2)

    // Paste into D5 (row 4, col 3): B1 (srcRow 0, col 1) -> D5 (row 4, col 3) shifts =A1*2 -> =C5*2
    // B3 (srcRow 2, col 1) -> D6 (row 5, col 3) shifts =A3*2 -> =C6*2
    const pasted = pasteClipboardSnapshot(
      wb,
      0,
      { startRow: 4, startCol: 3, endRow: 4, endCol: 3 },
      snap,
      'all'
    )
    expect(pasted.pastedRange).toEqual({ startRow: 4, startCol: 3, endRow: 5, endCol: 3 })
    expect(pasted.workbook.sheets[0]!.cells.D5?.formula).toBe('=C5*2')
    expect(pasted.workbook.sheets[0]!.cells.D5?.style?.bold).toBe(true)
    expect(pasted.workbook.sheets[0]!.cells.D5?.style?.fill).toBe('#ffeeaa')
    expect(pasted.workbook.sheets[0]!.cells.D6?.formula).toBe('=C6*2')
    expect(pasted.workbook.sheets[0]!.cells.D6?.style?.italic).toBe(true)
  })

  it('supports Paste Special modes: values, formulas, formatting, transpose, and exact-multiple tiling', () => {
    const wb = makeWb({
      A1: { value: 10, style: { bold: true } },
      B1: { formula: '=A1*3', style: { fill: '#ccddee', numFmt: '$#,##0' } },
      A2: { value: 5 },
      B2: { value: 15 },
      D1: { value: 99, style: { italic: true } }
    })

    const snapB1 = captureClipboardSnapshot(
      wb.sheets[0]!,
      0,
      { startRow: 0, startCol: 1, endRow: 0, endCol: 1 },
      false
    )

    // Values: writes 30, drops formula, keeps destination italic style
    const pv = pasteClipboardSnapshot(wb, 0, { startRow: 0, startCol: 3, endRow: 0, endCol: 3 }, snapB1, 'values')
    expect(pv.workbook.sheets[0]!.cells.D1?.value).toBe(30)
    expect(pv.workbook.sheets[0]!.cells.D1?.formula).toBeUndefined()
    expect(pv.workbook.sheets[0]!.cells.D1?.style?.italic).toBe(true)
    expect(pv.workbook.sheets[0]!.cells.D1?.style?.fill).toBeUndefined()

    // Formulas: shifts formula, keeps destination italic style
    const pf = pasteClipboardSnapshot(wb, 0, { startRow: 0, startCol: 3, endRow: 0, endCol: 3 }, snapB1, 'formulas')
    expect(pf.workbook.sheets[0]!.cells.D1?.formula).toBe('=C1*3')
    expect(pf.workbook.sheets[0]!.cells.D1?.style?.italic).toBe(true)

    // Formatting: copies fill/numFmt without changing D1's value 99
    const pfmt = pasteClipboardSnapshot(wb, 0, { startRow: 0, startCol: 3, endRow: 0, endCol: 3 }, snapB1, 'formatting')
    expect(pfmt.workbook.sheets[0]!.cells.D1?.value).toBe(99)
    expect(pfmt.workbook.sheets[0]!.cells.D1?.style?.fill).toBe('#ccddee')
    expect(pfmt.workbook.sheets[0]!.cells.D1?.style?.numFmt).toBe('$#,##0')

    // Transpose 1x2 (A1:B1) -> 2x1 at E1:E2
    const snapRow = captureClipboardSnapshot(wb.sheets[0]!, 0, { startRow: 0, startCol: 0, endRow: 0, endCol: 1 }, false)
    const pt = pasteClipboardSnapshot(wb, 0, { startRow: 0, startCol: 4, endRow: 0, endCol: 4 }, snapRow, 'transpose')
    expect(pt.pastedRange).toEqual({ startRow: 0, startCol: 4, endRow: 1, endCol: 4 })
    expect(pt.workbook.sheets[0]!.cells.E1?.value).toBe(10)
    expect(pt.workbook.sheets[0]!.cells.E2?.formula).toBe('=D2*3')

    // Exact multiple tiling (2x2 into 4x4) vs non-multiple (2x2 into 3x3 -> anchors 2x2)
    const snap2x2 = captureClipboardSnapshot(wb.sheets[0]!, 0, { startRow: 0, startCol: 0, endRow: 1, endCol: 1 }, false)
    const tiled = pasteClipboardSnapshot(wb, 0, { startRow: 4, startCol: 0, endRow: 7, endCol: 3 }, snap2x2, 'all')
    expect(tiled.pastedRange).toEqual({ startRow: 4, startCol: 0, endRow: 7, endCol: 3 })
    expect(tiled.workbook.sheets[0]!.cells.A5?.value).toBe(10)
    expect(tiled.workbook.sheets[0]!.cells.C7?.value).toBe(10)

    const nonMult = pasteClipboardSnapshot(wb, 0, { startRow: 4, startCol: 0, endRow: 6, endCol: 2 }, snap2x2, 'all')
    expect(nonMult.pastedRange).toEqual({ startRow: 4, startCol: 0, endRow: 5, endCol: 1 })
  })

  it('overlapping cut-and-paste (A1:B3 cut -> pasted at A2) preserves A2:B4 and clears only A1:B1', () => {
    const wb = makeWb({
      A1: { value: 'r1a' },
      B1: { value: 'r1b' },
      A2: { value: 'r2a' },
      B2: { value: 'r2b' },
      A3: { value: 'r3a' },
      B3: { value: 'r3b' }
    })
    const cutSnap = captureClipboardSnapshot(
      wb.sheets[0]!,
      0,
      { startRow: 0, startCol: 0, endRow: 2, endCol: 1 },
      true
    )
    const res = pasteClipboardSnapshot(
      wb,
      0,
      { startRow: 1, startCol: 0, endRow: 1, endCol: 0 },
      cutSnap,
      'all'
    )
    expect(res.pastedRange).toEqual({ startRow: 1, startCol: 0, endRow: 3, endCol: 1 })
    expect(res.workbook.sheets[0]!.cells.A1).toBeUndefined()
    expect(res.workbook.sheets[0]!.cells.B1).toBeUndefined()
    expect(res.workbook.sheets[0]!.cells.A2?.value).toBe('r1a')
    expect(res.workbook.sheets[0]!.cells.B2?.value).toBe('r1b')
    expect(res.workbook.sheets[0]!.cells.A3?.value).toBe('r2a')
    expect(res.workbook.sheets[0]!.cells.B3?.value).toBe('r2b')
    expect(res.workbook.sheets[0]!.cells.A4?.value).toBe('r3a')
    expect(res.workbook.sheets[0]!.cells.B4?.value).toBe('r3b')
  })

  it('keeps formula references unshifted when moving a cell via Cut & Paste (isCut: true)', () => {
    const wb = makeWb({
      A1: { value: 10 },
      B1: { formula: '=A1*2' }
    })
    const cutSnap = captureClipboardSnapshot(
      wb.sheets[0]!,
      0,
      { startRow: 0, startCol: 1, endRow: 0, endCol: 1 },
      true
    )
    const moved = pasteClipboardSnapshot(
      wb,
      0,
      { startRow: 4, startCol: 3, endRow: 4, endCol: 3 },
      cutSnap,
      'all'
    )
    expect(moved.workbook.sheets[0]!.cells.B1).toBeUndefined()
    expect(moved.workbook.sheets[0]!.cells.D5?.formula).toBe('=A1*2')
    expect(moved.workbook.sheets[0]!.cells.D5?.value).toBe(20)
  })
})
