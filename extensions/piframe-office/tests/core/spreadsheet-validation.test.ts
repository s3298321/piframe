import { describe, expect, it } from 'vitest'
import type { SpreadsheetWorkbookData } from '../../src/shared/types'
import {
  EXCEL_MAX_COL,
  EXCEL_MAX_ROW,
  formatSqref,
  parseSqref
} from '../../src/core/spreadsheet/refs'
import { evaluateWorkbookExpression } from '../../src/core/spreadsheet/formulas'

describe('sqref parsing and formatting', () => {
  it('parses and formats single cells, ranges, multi-area sqref, full columns, and full rows', () => {
    const parsed = parseSqref('A2:A100 C5 B:D 2:4')
    expect(parsed).toEqual([
      { startRow: 1, startCol: 0, endRow: 99, endCol: 0 },
      { startRow: 4, startCol: 2, endRow: 4, endCol: 2 },
      { startRow: 0, startCol: 1, endRow: EXCEL_MAX_ROW, endCol: 3 },
      { startRow: 1, startCol: 0, endRow: 3, endCol: EXCEL_MAX_COL }
    ])
    expect(formatSqref(parsed)).toBe('A2:A100 C5 B:D 2:4')
    expect(formatSqref([{ startRow: 0, startCol: 1, endRow: EXCEL_MAX_ROW, endCol: 1 }])).toBe('B:B')
    expect(formatSqref([{ startRow: 1, startCol: 0, endRow: 1, endCol: EXCEL_MAX_COL }])).toBe('2:2')
  })
})

describe('evaluateWorkbookExpression', () => {
  const wb: SpreadsheetWorkbookData = {
    sheets: [
      {
        name: 'Sheet1',
        cells: { A2: { value: 5, display: '5' } },
        merges: [],
        colWidths: {},
        rowHeights: {},
        rowCount: 10,
        colCount: 5
      },
      {
        name: 'Lists',
        cells: {
          A1: { value: 'Open', display: 'Open' },
          A2: { value: 'Closed', display: 'Closed' }
        },
        merges: [],
        colWidths: {},
        rowHeights: {},
        rowCount: 10,
        colCount: 5
      }
    ]
  }

  it('returns ref evalValue for cross-sheet range expressions', () => {
    const res = evaluateWorkbookExpression(wb, 0, 1, 1, 'Lists!$A$1:$A$2')
    expect(res.errorCode).toBeUndefined()
    expect(res.evalValue).toEqual({
      kind: 'ref',
      areas: [{ sheetIdx: 1, fromRow: 0, fromCol: 0, toRow: 1, toCol: 0 }]
    })
  })

  it('supports cellOverride without mutating workbook and surfaces #NAME? errorCode', () => {
    const ok = evaluateWorkbookExpression(wb, 0, 1, 0, 'AND(A2>0,A2<=10)', {
      sheetIdx: 0,
      row: 1,
      col: 0,
      value: 8
    })
    expect(ok.scalar).toBe(true)

    const bad = evaluateWorkbookExpression(wb, 0, 1, 0, 'AND(A2>0,A2<=10)', {
      sheetIdx: 0,
      row: 1,
      col: 0,
      value: 99
    })
    expect(bad.scalar).toBe(false)
    expect(wb.sheets[0]!.cells.A2!.value).toBe(5)

    const unresolved = evaluateWorkbookExpression(wb, 0, 1, 0, 'StatusList')
    expect(unresolved.errorCode).toBe('#NAME?')
  })
})
