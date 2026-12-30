import { describe, expect, it } from 'vitest'
import type {
  SpreadsheetDataValidationRule,
  SpreadsheetWorkbookData
} from '../../src/shared/types'
import {
  EXCEL_MAX_COL,
  EXCEL_MAX_ROW,
  formatSqref,
  parseSqref
} from '../../src/core/spreadsheet/refs'
import { evaluateWorkbookExpression } from '../../src/core/spreadsheet/formulas'
import {
  clearDataValidation,
  cloneDataValidations,
  encodeLiteralListFormula,
  findInvalidCells,
  formatValidationDefaultMessage,
  formatValidationFormulaForEditor,
  getCellDataValidation,
  isCrossSheetValidationRule,
  isLiteralListFormula,
  parseLiteralListFormula,
  parseValidationFormulaFromEditor,
  resolveValidationListOptions,
  setDataValidation,
  subtractRangeFromRanges,
  validateCellInput,
  validateCellValue
} from '../../src/core/spreadsheet/validation'
import {
  deleteCols,
  deleteRows,
  duplicateSheet,
  insertCols,
  insertRows,
  renameSheet
} from '../../src/core/spreadsheet/operations'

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

function makeWbWithRules(
  rules: SpreadsheetDataValidationRule[],
  cells: SpreadsheetWorkbookData['sheets'][0]['cells'] = {},
  extraSheets: SpreadsheetWorkbookData['sheets'] = []
): SpreadsheetWorkbookData {
  return {
    sheets: [
      {
        name: 'Sheet1',
        cells,
        merges: [],
        colWidths: {},
        rowHeights: {},
        rowCount: 20,
        colCount: 10,
        dataValidations: rules
      },
      ...extraSheets
    ]
  }
}

describe('core validation engine', () => {
  it('handles literal CSV lists, case-insensitive matching, and allowBlank', () => {
    expect(isLiteralListFormula('"Open,In Progress,Done"')).toBe(true)
    expect(isLiteralListFormula('Lists!$A$1:$A$3')).toBe(false)
    expect(parseLiteralListFormula('"Open,In Progress,Done"')).toEqual([
      'Open',
      'In Progress',
      'Done'
    ])
    expect(encodeLiteralListFormula(['Open', 'In "Quotes"', 'Done'])).toBe(
      '"Open,In ""Quotes"",Done"'
    )

    const ruleAllowBlank: SpreadsheetDataValidationRule = {
      ranges: [{ startRow: 1, startCol: 1, endRow: 10, endCol: 1 }],
      type: 'list',
      formula1: '"Open,In Progress,Done"',
      allowBlank: true,
      showDropDown: true,
      showErrorMessage: true,
      errorStyle: 'stop'
    }
    const wb = makeWbWithRules([ruleAllowBlank])
    expect(getCellDataValidation(wb.sheets[0]!, 2, 1)).toEqual(ruleAllowBlank)
    expect(getCellDataValidation(wb.sheets[0]!, 0, 1)).toBeUndefined()

    const list = resolveValidationListOptions(wb, 0, 2, 1, ruleAllowBlank)
    expect(list.isRange).toBe(false)
    expect(list.options.map((o) => o.value)).toEqual(['Open', 'In Progress', 'Done'])

    expect(validateCellInput(wb, 0, 2, 1, 'open').valid).toBe(true)
    expect(validateCellInput(wb, 0, 2, 1, 'Pending').valid).toBe(false)
    expect(validateCellInput(wb, 0, 2, 1, '').valid).toBe(true)

    const strictBlankWb = makeWbWithRules([{ ...ruleAllowBlank, allowBlank: false }])
    expect(validateCellInput(strictBlankWb, 0, 2, 1, '').valid).toBe(false)
  })

  it('resolves same-sheet, cross-sheet, full-column, numeric, and rejects 2D range lists', () => {
    const listsSheet: SpreadsheetWorkbookData['sheets'][0] = {
      name: 'Lists',
      cells: {
        A1: { value: 'Alpha', display: 'Alpha' },
        A2: { value: 'Beta', display: 'Beta' },
        A3: { value: 42, display: '42' },
        B1: { value: 'ColB1', display: 'ColB1' },
        B2: { value: 'ColB2', display: 'ColB2' }
      },
      merges: [],
      colWidths: {},
      rowHeights: {},
      rowCount: 10,
      colCount: 5
    }
    const wb = makeWbWithRules(
      [
        {
          ranges: [{ startRow: 1, startCol: 0, endRow: 5, endCol: 0 }],
          type: 'list',
          formula1: 'Lists!$A$1:$A$3',
          allowBlank: true
        },
        {
          ranges: [{ startRow: 1, startCol: 1, endRow: 5, endCol: 1 }],
          type: 'list',
          formula1: 'Lists!$A:$A',
          allowBlank: true
        },
        {
          ranges: [{ startRow: 1, startCol: 2, endRow: 5, endCol: 2 }],
          type: 'list',
          formula1: 'Lists!$A$1:$B$2',
          allowBlank: true
        },
        {
          ranges: [{ startRow: 1, startCol: 3, endRow: 5, endCol: 3 }],
          type: 'list',
          formula1: '$E$1:$G$1',
          allowBlank: true
        }
      ],
      {
        E1: { value: 'H1', display: 'H1' },
        F1: { value: 'H2', display: 'H2' },
        G1: { value: 'H3', display: 'H3' }
      },
      [listsSheet]
    )

    // Cross-sheet 1D vertical + numeric match
    const r0 = resolveValidationListOptions(wb, 0, 1, 0, wb.sheets[0]!.dataValidations![0]!)
    expect(r0.options.map((o) => o.value)).toEqual(['Alpha', 'Beta', '42'])
    expect(validateCellInput(wb, 0, 1, 0, '42').valid).toBe(true)
    expect(validateCellInput(wb, 0, 1, 0, 'Gamma').valid).toBe(false)

    // Full-column list source clamped to populated bounds (Review Focus #3)
    const r1 = resolveValidationListOptions(wb, 0, 1, 1, wb.sheets[0]!.dataValidations![1]!)
    expect(r1.options.map((o) => o.value)).toEqual(['Alpha', 'Beta', '42'])

    // 2D range rejected
    const r2 = resolveValidationListOptions(wb, 0, 1, 2, wb.sheets[0]!.dataValidations![2]!)
    expect(r2.options).toEqual([])
    expect(r2.error).toBeTruthy()

    // Horizontal 1D same-sheet range
    const r3 = resolveValidationListOptions(wb, 0, 1, 3, wb.sheets[0]!.dataValidations![3]!)
    expect(r3.options.map((o) => o.value)).toEqual(['H1', 'H2', 'H3'])
  })

  it('validates whole, decimal, date, time, and textLength across all 8 operators', () => {
    const ops: Array<{
      op: NonNullable<SpreadsheetDataValidationRule['operator']>
      f1: string
      f2?: string
      pass: string
      fail: string
    }> = [
      { op: 'between', f1: '1', f2: '10', pass: '5', fail: '11' },
      { op: 'notBetween', f1: '1', f2: '10', pass: '15', fail: '5' },
      { op: 'equal', f1: '5', pass: '5', fail: '6' },
      { op: 'notEqual', f1: '5', pass: '6', fail: '5' },
      { op: 'greaterThan', f1: '5', pass: '6', fail: '5' },
      { op: 'lessThan', f1: '5', pass: '4', fail: '5' },
      { op: 'greaterThanOrEqual', f1: '5', pass: '5', fail: '4' },
      { op: 'lessThanOrEqual', f1: '5', pass: '5', fail: '6' }
    ]

    for (const item of ops) {
      const wb = makeWbWithRules([
        {
          ranges: [{ startRow: 0, startCol: 0, endRow: 0, endCol: 0 }],
          type: 'whole',
          operator: item.op,
          formula1: item.f1,
          formula2: item.f2,
          allowBlank: true
        }
      ])
      expect(validateCellInput(wb, 0, 0, 0, item.pass).valid).toBe(true)
      expect(validateCellInput(wb, 0, 0, 0, item.fail).valid).toBe(false)
    }

    // Whole rejects decimals/text, decimal accepts decimals
    const wholeDecWb = makeWbWithRules([
      {
        ranges: [{ startRow: 0, startCol: 0, endRow: 0, endCol: 0 }],
        type: 'whole',
        operator: 'between',
        formula1: '1',
        formula2: '10',
        allowBlank: true
      },
      {
        ranges: [{ startRow: 0, startCol: 1, endRow: 0, endCol: 1 }],
        type: 'decimal',
        operator: 'between',
        formula1: '1',
        formula2: '5.5',
        allowBlank: true
      },
      {
        ranges: [{ startRow: 0, startCol: 2, endRow: 0, endCol: 2 }],
        type: 'date',
        operator: 'between',
        formula1: 'DATE(2026,1,1)',
        formula2: 'DATE(2026,12,31)',
        allowBlank: true
      },
      {
        ranges: [{ startRow: 0, startCol: 3, endRow: 0, endCol: 3 }],
        type: 'time',
        operator: 'between',
        formula1: 'TIME(9,0,0)',
        formula2: 'TIME(17,0,0)',
        allowBlank: true
      },
      {
        ranges: [{ startRow: 0, startCol: 4, endRow: 0, endCol: 4 }],
        type: 'textLength',
        operator: 'lessThanOrEqual',
        formula1: '5',
        allowBlank: true
      }
    ])

    expect(validateCellInput(wholeDecWb, 0, 0, 0, '3.5').valid).toBe(false)
    expect(validateCellInput(wholeDecWb, 0, 0, 0, 'abc').valid).toBe(false)
    expect(validateCellInput(wholeDecWb, 0, 0, 0, '=2+3').valid).toBe(true)
    expect(validateCellInput(wholeDecWb, 0, 0, 1, '3.5').valid).toBe(true)
    expect(validateCellInput(wholeDecWb, 0, 0, 2, '2026-06-15').valid).toBe(true)
    expect(validateCellInput(wholeDecWb, 0, 0, 2, '2025-12-31').valid).toBe(false)
    expect(validateCellInput(wholeDecWb, 0, 0, 3, '09:30').valid).toBe(true)
    expect(validateCellInput(wholeDecWb, 0, 0, 3, '2:15 PM').valid).toBe(true)
    expect(validateCellInput(wholeDecWb, 0, 0, 3, '09:00').valid).toBe(true)
    expect(validateCellInput(wholeDecWb, 0, 0, 3, '18:00').valid).toBe(false)
    expect(validateCellInput(wholeDecWb, 0, 0, 4, 'hello').valid).toBe(true)
    expect(validateCellInput(wholeDecWb, 0, 0, 4, 'toolong').valid).toBe(false)
    expect(formatValidationDefaultMessage(wholeDecWb.sheets[0]!.dataValidations![0]!)).toBeTruthy()
  })

  it('shifts relative references per cell in custom formulas and uses candidate override', () => {
    const wb = makeWbWithRules(
      [
        {
          ranges: [{ startRow: 1, startCol: 0, endRow: 49, endCol: 0 }],
          type: 'custom',
          formula1: 'A2>B2',
          allowBlank: true
        }
      ],
      {
        B2: { value: 100, display: '100' },
        B5: { value: 10, display: '10' }
      }
    )

    // Row 5 (index 4) must evaluate A5>B5 (10), NOT A2>B2 (100) (Review Focus #4)
    expect(validateCellInput(wb, 0, 4, 0, '20').valid).toBe(true)
    expect(validateCellInput(wb, 0, 4, 0, '5').valid).toBe(false)
    expect(validateCellValue(wb, 0, 4, 0, 20).valid).toBe(true)
    expect(validateCellValue(wb, 0, 4, 0, 5).valid).toBe(false)
  })

  it('fails open on unresolved #NAME? rule sources but fails closed on candidate #NAME?', () => {
    const wb = makeWbWithRules(
      [
        {
          ranges: [{ startRow: 1, startCol: 0, endRow: 10, endCol: 0 }],
          type: 'list',
          formula1: 'StatusList',
          allowBlank: false,
          showErrorMessage: true,
          errorStyle: 'stop'
        },
        {
          ranges: [{ startRow: 1, startCol: 1, endRow: 10, endCol: 1 }],
          type: 'whole',
          operator: 'between',
          formula1: '1',
          formula2: '10',
          allowBlank: true
        }
      ],
      {
        A2: { value: 'Anything', display: 'Anything' }
      }
    )

    const resolved = resolveValidationListOptions(wb, 0, 1, 0, wb.sheets[0]!.dataValidations![0]!)
    expect(resolved.unresolvedName).toBe(true)

    const rNamed = validateCellInput(wb, 0, 1, 0, 'CustomVal')
    expect(rNamed.valid).toBe(true)
    expect(rNamed.skippedReason).toBe('unresolved-name')
    expect(findInvalidCells(wb, 0)).toEqual([])

    // Candidate cell formula returning #NAME? against a valid whole rule still fails (Review Focus #5)
    const rBadCandidate = validateCellInput(wb, 0, 1, 1, '=NO_SUCH_FN()')
    expect(rBadCandidate.valid).toBe(false)

    // Valid custom rule receiving candidate =NO_SUCH_FN() must fail closed, while custom rule with unresolved name fails open
    const customWb = makeWbWithRules([
      {
        ranges: [{ startRow: 1, startCol: 0, endRow: 10, endCol: 0 }],
        type: 'custom',
        formula1: 'A2>0',
        allowBlank: true
      },
      {
        ranges: [{ startRow: 1, startCol: 1, endRow: 10, endCol: 1 }],
        type: 'custom',
        formula1: 'UnknownNamedRange>0',
        allowBlank: true
      }
    ])
    expect(validateCellInput(customWb, 0, 1, 0, '=NO_SUCH_FN()').valid).toBe(false)
    const customUnresolved = validateCellInput(customWb, 0, 1, 1, '5')
    expect(customUnresolved.valid).toBe(true)
    expect(customUnresolved.skippedReason).toBe('unresolved-name')
  })

  it('findInvalidCells scans only populated cells and handles full-column rules instantaneously', () => {
    const wb = makeWbWithRules(
      [
        {
          ranges: [{ startRow: 0, startCol: 1, endRow: EXCEL_MAX_ROW, endCol: 1 }],
          type: 'whole',
          operator: 'greaterThan',
          formula1: '0',
          allowBlank: false
        }
      ],
      {
        B1: { value: 5, display: '5' },
        B2: { value: -3, display: '-3' },
        B3: { value: '', display: '' },
        C1: { value: 'ignored', display: 'ignored' }
      }
    )

    const invalid = findInvalidCells(wb, 0)
    expect(invalid.map((e) => e.address)).toEqual(['B2'])
  })
})

describe('validation mutations and structural shifting', () => {
  it('subtracts overlapping rectangles cleanly on setDataValidation and clearDataValidation', () => {
    const baseWb = makeWbWithRules([])
    // Set rule on A1:C5 (rows 0..4, cols 0..2)
    let wb = setDataValidation(baseWb, 0, [{ startRow: 0, startCol: 0, endRow: 4, endCol: 2 }], {
      type: 'list',
      formula1: '"A,B"',
      allowBlank: true,
      showDropDown: true
    })
    expect(wb.sheets[0]!.dataValidations).toHaveLength(1)

    // Punch out B2:B4 (rows 1..3, col 1) with a new rule
    wb = setDataValidation(wb, 0, [{ startRow: 1, startCol: 1, endRow: 3, endCol: 1 }], {
      type: 'whole',
      operator: 'greaterThan',
      formula1: '0',
      allowBlank: true
    })
    expect(wb.sheets[0]!.dataValidations).toHaveLength(2)
    // Original rule should be split into 4 strips around B2:B4 (top, bottom, left, right)
    expect(wb.sheets[0]!.dataValidations![0]!.ranges).toHaveLength(4)
    expect(getCellDataValidation(wb.sheets[0]!, 2, 1)?.type).toBe('whole')
    expect(getCellDataValidation(wb.sheets[0]!, 0, 1)?.type).toBe('list')
    expect(getCellDataValidation(wb.sheets[0]!, 2, 0)?.type).toBe('list')
    expect(getCellDataValidation(wb.sheets[0]!, 2, 2)?.type).toBe('list')
    expect(getCellDataValidation(wb.sheets[0]!, 4, 1)?.type).toBe('list')

    // Partial clear of B2:B4 removes whole rule
    wb = clearDataValidation(wb, 0, [{ startRow: 1, startCol: 1, endRow: 3, endCol: 1 }])
    expect(getCellDataValidation(wb.sheets[0]!, 2, 1)).toBeUndefined()
    expect(wb.sheets[0]!.dataValidations).toHaveLength(1)

    // Clear all removes dataValidations property
    wb = clearDataValidation(wb, 0)
    expect(wb.sheets[0]!.dataValidations).toBeUndefined()

    expect(
      subtractRangeFromRanges(
        [{ startRow: 0, startCol: 0, endRow: 2, endCol: 2 }],
        { startRow: 1, startCol: 1, endRow: 1, endCol: 1 }
      )
    ).toHaveLength(4)
  })

  it('shifts ranges and formulas on insertRows/deleteRows/insertCols/deleteCols and preserves full-col/row & quoted literals', () => {
    const listsSheet: SpreadsheetWorkbookData['sheets'][0] = {
      name: 'Lists',
      cells: {
        A1: { value: 'One', display: 'One' },
        A2: { value: 'Two', display: 'Two' }
      },
      merges: [],
      colWidths: {},
      rowHeights: {},
      rowCount: 10,
      colCount: 5
    }
    let wb = makeWbWithRules(
      [
        {
          ranges: [{ startRow: 2, startCol: 1, endRow: 5, endCol: 1 }], // B3:B6
          type: 'list',
          formula1: 'E2:E5',
          allowBlank: true
        },
        {
          ranges: [{ startRow: 0, startCol: 2, endRow: EXCEL_MAX_ROW, endCol: 2 }], // C:C
          type: 'list',
          formula1: '"Urgent!,A1:A5"',
          allowBlank: true
        },
        {
          ranges: [{ startRow: 1, startCol: 0, endRow: 1, endCol: EXCEL_MAX_COL }], // 2:2
          type: 'list',
          formula1: 'Lists!A1:A2',
          allowBlank: true
        }
      ],
      {},
      [listsSheet]
    )

    // Insert 2 rows at row 1 (index 1) on Sheet1
    wb = insertRows(wb, 0, 1, 2)
    const rulesAfterRowIns = wb.sheets[0]!.dataValidations!
    // B3:B6 -> B5:B8, formula E2:E5 -> E4:E7
    expect(rulesAfterRowIns[0]!.ranges).toEqual([{ startRow: 4, startCol: 1, endRow: 7, endCol: 1 }])
    expect(rulesAfterRowIns[0]!.formula1).toBe('E4:E7')
    // Full-column C:C stays 0..EXCEL_MAX_ROW (Review Focus #3), quoted literal untouched (Review Focus #2)
    expect(rulesAfterRowIns[1]!.ranges).toEqual([
      { startRow: 0, startCol: 2, endRow: EXCEL_MAX_ROW, endCol: 2 }
    ])
    expect(rulesAfterRowIns[1]!.formula1).toBe('"Urgent!,A1:A5"')
    // Full-row 2:2 shifts to 4:4 (index 3), stays 0..EXCEL_MAX_COL
    expect(rulesAfterRowIns[2]!.ranges).toEqual([
      { startRow: 3, startCol: 0, endRow: 3, endCol: EXCEL_MAX_COL }
    ])

    // Insert 1 row at top of Lists sheet -> Sheet1 cross-sheet ref Lists!A1:A2 becomes Lists!A2:A3
    wb = insertRows(wb, 1, 0, 1)
    expect(wb.sheets[0]!.dataValidations![2]!.formula1).toBe('Lists!A2:A3')

    // Insert 1 col at col 0 on Sheet1 -> B shifts to C, C:C shifts to D:D, 4:4 stays 0..EXCEL_MAX_COL
    wb = insertCols(wb, 0, 0, 1)
    expect(wb.sheets[0]!.dataValidations![0]!.ranges).toEqual([
      { startRow: 4, startCol: 2, endRow: 7, endCol: 2 }
    ])
    expect(wb.sheets[0]!.dataValidations![1]!.ranges).toEqual([
      { startRow: 0, startCol: 3, endRow: EXCEL_MAX_ROW, endCol: 3 }
    ])
    expect(wb.sheets[0]!.dataValidations![2]!.ranges).toEqual([
      { startRow: 3, startCol: 0, endRow: 3, endCol: EXCEL_MAX_COL }
    ])

    // Delete cols covering C (index 2) collapses rule 0
    wb = deleteCols(wb, 0, 2, 1)
    expect(wb.sheets[0]!.dataValidations).toHaveLength(2)

    // Delete rows on Sheet1 preserves full-column C:C
    wb = deleteRows(wb, 0, 0, 2)
    expect(wb.sheets[0]!.dataValidations![0]!.ranges).toEqual([
      { startRow: 0, startCol: 2, endRow: EXCEL_MAX_ROW, endCol: 2 }
    ])
  })

  it('rewrites sheet names on renameSheet, deep-clones on duplicateSheet, and detects cross-sheet rules accurately', () => {
    const listsSheet: SpreadsheetWorkbookData['sheets'][0] = {
      name: 'Lists',
      cells: {},
      merges: [],
      colWidths: {},
      rowHeights: {},
      rowCount: 10,
      colCount: 5
    }
    const wb = makeWbWithRules(
      [
        {
          ranges: [{ startRow: 1, startCol: 0, endRow: 5, endCol: 0 }],
          type: 'list',
          formula1: 'Lists!$A$1:$A$5',
          allowBlank: true
        },
        {
          ranges: [{ startRow: 1, startCol: 1, endRow: 5, endCol: 1 }],
          type: 'list',
          formula1: '"Lists!A1,Urgent!,Done"',
          allowBlank: true
        }
      ],
      {},
      [listsSheet]
    )

    // Cross-sheet detection (Review Focus #2)
    expect(isCrossSheetValidationRule(wb.sheets[0]!.dataValidations![0]!)).toBe(true)
    expect(isCrossSheetValidationRule(wb.sheets[0]!.dataValidations![1]!)).toBe(false)
    expect(
      isCrossSheetValidationRule({
        ranges: [{ startRow: 0, startCol: 0, endRow: 0, endCol: 0 }],
        type: 'list',
        formula1: '$A$1:$A$5',
        allowBlank: true
      })
    ).toBe(false)

    const renamed = renameSheet(wb, 1, 'Status Lists')
    expect(renamed.sheets[0]!.dataValidations![0]!.formula1).toBe("'Status Lists'!$A$1:$A$5")
    expect(renamed.sheets[0]!.dataValidations![1]!.formula1).toBe('"Lists!A1,Urgent!,Done"')

    const duped = duplicateSheet(renamed, 0)
    expect(duped.sheets[1]!.dataValidations).toEqual(duped.sheets[0]!.dataValidations)
    expect(duped.sheets[1]!.dataValidations).not.toBe(duped.sheets[0]!.dataValidations)
    expect(cloneDataValidations(undefined)).toBeUndefined()

    // Editor formatting/parsing helpers
    expect(formatValidationFormulaForEditor('list', '"Open,In Progress,Done"')).toBe(
      'Open, In Progress, Done'
    )
    expect(formatValidationFormulaForEditor('list', 'Lists!$A$1:$A$5')).toBe('=Lists!$A$1:$A$5')
    expect(formatValidationFormulaForEditor('custom', 'A2>0', { rowDelta: 3, colDelta: 0 })).toBe(
      '=A5>0'
    )
    expect(parseValidationFormulaFromEditor('list', 'Open, In Progress, Done')).toBe(
      '"Open,In Progress,Done"'
    )
    expect(parseValidationFormulaFromEditor('list', '=Lists!$A$1:$A$5')).toBe('Lists!$A$1:$A$5')
    expect(parseValidationFormulaFromEditor('custom', '=A5>0')).toBe('A5>0')
  })
})
