import { describe, expect, it } from 'vitest'
import type { SpreadsheetWorkbookData } from '../../src/shared/types'
import {
  deleteCols,
  deleteRows,
  duplicateSheet,
  hideCols,
  hideRows,
  insertCols,
  insertRows,
  serializeRangeToTsv,
  setFreezePane,
  unhideCols,
  unhideRows
} from '../../src/core/spreadsheet'

function makeWorkbook(overrides?: Partial<SpreadsheetWorkbookData['sheets'][0]>): SpreadsheetWorkbookData {
  return {
    sheets: [
      {
        name: 'Sheet1',
        cells: {
          A1: { value: 'A', display: 'A' },
          B1: { value: 'B', display: 'B' },
          C1: { value: 'C', display: 'C' },
          A2: { value: 1, display: '1' },
          B2: { value: 2, display: '2' },
          C2: { value: 3, display: '3' }
        },
        merges: [],
        colWidths: {},
        rowHeights: {},
        rowCount: 10,
        colCount: 5,
        ...overrides
      }
    ]
  }
}

describe('freeze panes and hidden columns/rows core operations', () => {
  it('sets, normalizes, and clears freezePane cleanly', () => {
    let wb = makeWorkbook()
    wb = setFreezePane(wb, 0, { rows: 2.9, cols: 1.4 })
    expect(wb.sheets[0]!.freezePane).toEqual({ rows: 2, cols: 1 })

    wb = setFreezePane(wb, 0, { rows: -3, cols: 1 })
    expect(wb.sheets[0]!.freezePane).toEqual({ rows: 0, cols: 1 })

    wb = setFreezePane(wb, 0, { rows: 0, cols: 0 })
    expect(wb.sheets[0]!.freezePane).toBeUndefined()

    wb = setFreezePane(wb, 0, { rows: 1, cols: 0 })
    wb = setFreezePane(wb, 0, null)
    expect(wb.sheets[0]!.freezePane).toBeUndefined()
  })

  it('hides and unhides columns and rows while refusing to hide all visible columns or rows', () => {
    let wb = makeWorkbook({ rowCount: 4, colCount: 3 })
    wb = hideCols(wb, 0, [2, 0, 2])
    expect(wb.sheets[0]!.hiddenCols).toEqual([0, 2])

    // Refuses to hide every column on the sheet (Review Focus #3)
    const allHiddenCols = Array.from({ length: 26 }, (_, i) => i)
    const blocked = hideCols(wb, 0, allHiddenCols)
    expect(blocked.sheets[0]!.hiddenCols).toEqual([0, 2])

    wb = unhideCols(wb, 0, [0])
    expect(wb.sheets[0]!.hiddenCols).toEqual([2])
    wb = unhideCols(wb, 0)
    expect(wb.sheets[0]!.hiddenCols).toBeUndefined()

    wb = hideRows(wb, 0, [3, 1, 3])
    expect(wb.sheets[0]!.hiddenRows).toEqual([1, 3])
    const allHiddenRows = Array.from({ length: 100 }, (_, i) => i)
    expect(hideRows(wb, 0, allHiddenRows).sheets[0]!.hiddenRows).toEqual([1, 3])
    wb = unhideRows(wb, 0, [1])
    expect(wb.sheets[0]!.hiddenRows).toEqual([3])
    wb = unhideRows(wb, 0)
    expect(wb.sheets[0]!.hiddenRows).toBeUndefined()
  })

  it('shifts freezePane and hiddenCols across insertRows/deleteRows/insertCols/deleteCols', () => {
    let wb = makeWorkbook({
      freezePane: { rows: 2, cols: 2 },
      hiddenCols: [1, 4]
    })

    // Insert 2 rows at row 0 (above freeze boundary) -> freeze rows 2 -> 4 (Review Focus #4)
    wb = insertRows(wb, 0, 0, 2)
    expect(wb.sheets[0]!.freezePane).toEqual({ rows: 4, cols: 2 })

    // Insert 2 rows at row 5 (below freeze boundary) -> unchanged
    wb = insertRows(wb, 0, 5, 2)
    expect(wb.sheets[0]!.freezePane).toEqual({ rows: 4, cols: 2 })

    // Delete 3 rows at row 2 (overlaps frozen rows 2, 3) -> freeze rows 4 -> 2
    wb = deleteRows(wb, 0, 2, 3)
    expect(wb.sheets[0]!.freezePane).toEqual({ rows: 2, cols: 2 })

    // Insert 1 col at col 1 (inside freeze cols 0..1) -> freeze cols 2 -> 3, hiddenCols [1, 4] -> [2, 5]
    wb = insertCols(wb, 0, 1, 1)
    expect(wb.sheets[0]!.freezePane).toEqual({ rows: 2, cols: 3 })
    expect(wb.sheets[0]!.hiddenCols).toEqual([2, 5])

    // Delete col 2 -> hidden col 2 removed, 5 -> 4; freeze cols 3 -> 2
    wb = deleteCols(wb, 0, 2, 1)
    expect(wb.sheets[0]!.freezePane).toEqual({ rows: 2, cols: 2 })
    expect(wb.sheets[0]!.hiddenCols).toEqual([4])

    // Deleting all frozen rows & cols clears freezePane completely
    wb = deleteRows(wb, 0, 0, 2)
    expect(wb.sheets[0]!.freezePane).toEqual({ rows: 0, cols: 2 })
    wb = deleteCols(wb, 0, 0, 2)
    expect(wb.sheets[0]!.freezePane).toBeUndefined()
  })

  it('deep-clones freezePane and hiddenCols on duplicateSheet and skips hiddenCols in TSV when requested', () => {
    const wb = makeWorkbook({
      freezePane: { rows: 1, cols: 1 },
      hiddenCols: [1]
    })
    const duped = duplicateSheet(wb, 0)
    expect(duped.sheets[1]!.freezePane).toEqual({ rows: 1, cols: 1 })
    expect(duped.sheets[1]!.freezePane).not.toBe(duped.sheets[0]!.freezePane)
    expect(duped.sheets[1]!.hiddenCols).toEqual([1])
    expect(duped.sheets[1]!.hiddenCols).not.toBe(duped.sheets[0]!.hiddenCols)

    const range = { startRow: 0, startCol: 0, endRow: 1, endCol: 2 }
    expect(serializeRangeToTsv(wb.sheets[0]!, range)).toBe('A\tB\tC\n1\t2\t3')
    expect(serializeRangeToTsv(wb.sheets[0]!, range, { skipHiddenCols: true })).toBe('A\tC\n1\t3')
  })
})
