import { describe, expect, it } from 'vitest'
import type {
  SpreadsheetCellData,
  SpreadsheetTable,
  SpreadsheetWorkbookData
} from '@shared/types'
import { recalculateWorkbook } from '../../src/core/spreadsheet/formulas'
import { shiftFormulaRefs, shiftRelativeCellRefs } from '../../src/core/spreadsheet/refs'
import {
  buildTotalsRowFormula,
  convertTableStructuredRefsToA1,
  escapeStructuredName,
  evaluateSheetFilterHiddenRows,
  findTableAtCell,
  findTableByName,
  formatStructuredColRef,
  generateDefaultTableName,
  getSubtotalCodeForTotalsFunction,
  getTableSections,
  parseStructuredRefSpec,
  resolveTableCellStyle,
  rewriteStructuredRefsInFormula,
  unescapeStructuredName,
  validateTableName
} from '../../src/core/spreadsheet/tables'

function makeSalesTable(overrides?: Partial<SpreadsheetTable>): SpreadsheetTable {
  return {
    id: 1,
    name: 'Sales',
    displayName: 'Sales',
    range: { startRow: 0, startCol: 0, endRow: 4, endCol: 4 },
    headerRowCount: 1,
    totalsRowCount: 1,
    totalsRowShown: true,
    columns: [
      { id: 1, name: 'Item', totalsRowLabel: 'Total' },
      { id: 2, name: 'Qty', totalsRowFunction: 'sum' },
      { id: 3, name: 'Price', totalsRowFunction: 'average' },
      { id: 4, name: 'Amount', totalsRowFunction: 'sum', calculatedColumnFormula: '[@Qty]*[@Price]' },
      { id: 5, name: 'Cost [USD]' }
    ],
    style: {
      name: 'TableStyleMedium2',
      showFirstColumn: true,
      showLastColumn: false,
      showRowStripes: true,
      showColumnStripes: false
    },
    showFilterButton: true,
    ...overrides
  }
}

function makeWorkbook(
  cells: Record<string, SpreadsheetCellData>,
  tables: SpreadsheetTable[] = [],
  extra?: Partial<SpreadsheetWorkbookData['sheets'][0]>,
  wbExtra?: Partial<SpreadsheetWorkbookData>
): SpreadsheetWorkbookData {
  return {
    activeSheetIndex: 0,
    ...wbExtra,
    sheets: [
      {
        name: 'Sheet1',
        rowCount: 20,
        colCount: 10,
        cells,
        merges: [],
        colWidths: {},
        rowHeights: {},
        tables,
        ...extra
      },
      ...(wbExtra?.sheets ?? [])
    ]
  }
}

describe('spreadsheet tables pure helpers', () => {
  it('validates table names against Excel grammar, A1/R1C1 refs, existing tables, and workbook defined names', () => {
    const wb = makeWorkbook(
      {},
      [makeSalesTable()],
      undefined,
      {
        definedNames: [{ name: 'TaxRate', formula: '0.08' }]
      }
    )

    expect(validateTableName(wb, 'Sales_2026').valid).toBe(true)
    expect(validateTableName(wb, 'Q1.Orders').valid).toBe(true)
    expect(validateTableName(wb, '').valid).toBe(false)
    expect(validateTableName(wb, '1Sales').valid).toBe(false)
    expect(validateTableName(wb, 'My Table').valid).toBe(false)
    expect(validateTableName(wb, 'A1').valid).toBe(false)
    expect(validateTableName(wb, 'XFD1048576').valid).toBe(false)
    expect(validateTableName(wb, 'R1C1').valid).toBe(false)
    expect(validateTableName(wb, 'sales').valid).toBe(false) // duplicate table case-insensitive
    expect(validateTableName(wb, 'sales', 1).valid).toBe(true) // ignoreTableId allows same table
    expect(validateTableName(wb, 'taxrate').valid).toBe(false) // collides with workbook defined name

    expect(generateDefaultTableName(wb)).toBe('Table1')
    expect(getSubtotalCodeForTotalsFunction('sum')).toBe(109)
    expect(getSubtotalCodeForTotalsFunction('average')).toBe(101)
    expect(getSubtotalCodeForTotalsFunction('none')).toBeNull()
    expect(buildTotalsRowFormula('Sales', 'Cost [USD]', 'sum')).toBe("=SUBTOTAL(109,Sales[Cost '[USD']])")
    expect(escapeStructuredName("O'Brien [USD] #1 @x")).toBe("O''Brien '[USD'] '#1 '@x")
    expect(unescapeStructuredName("O''Brien '[USD'] '#1 '@x")).toBe("O'Brien [USD] #1 @x")
    expect(formatStructuredColRef('Sales', 'Amount')).toBe('Sales[Amount]')
  })

  it('computes sections, finds tables, and resolves theme-aware table styles with visible-row striping', () => {
    const tbl = makeSalesTable()
    expect(getTableSections(tbl)).toEqual({
      headerRow: 0,
      dataRange: { startRow: 1, startCol: 0, endRow: 3, endCol: 4 },
      totalsRow: 4
    })

    const wb = makeWorkbook({}, [tbl])
    expect(findTableAtCell(wb.sheets[0]!, 2, 2)?.name).toBe('Sales')
    expect(findTableAtCell(wb.sheets[0]!, 6, 0)).toBeNull()
    expect(findTableByName(wb, 'sales')?.sheetIndex).toBe(0)

    // Header cell is bold with fill
    const headerStyle = resolveTableCellStyle(wb.sheets[0]!, 0, 1, 'light')
    expect(headerStyle?.bold).toBe(true)
    expect(headerStyle?.fill).toBeTruthy()

    // Alternating visible-row stripes skip hidden row 1: row 2 becomes 0th visible data row (unstriped or striped), row 3 alternates
    const sRow2 = resolveTableCellStyle(wb.sheets[0]!, 2, 1, 'light', new Set([1]))
    const sRow3 = resolveTableCellStyle(wb.sheets[0]!, 3, 1, 'light', new Set([1]))
    expect(sRow2?.fill).not.toBe(sRow3?.fill)

    // First column emphasis (showFirstColumn: true) makes data col 0 bold
    expect(resolveTableCellStyle(wb.sheets[0]!, 2, 0, 'dark')?.bold).toBe(true)

    // Totals row has bold + top thin & bottom double borders
    const totStyle = resolveTableCellStyle(wb.sheets[0]!, 4, 1, 'light')
    expect(totStyle?.bold).toBe(true)
    expect(totStyle?.borders?.top?.style).toBe('thin')
    expect(totStyle?.borders?.bottom?.style).toBe('double')
  })

  it('parses structured ref specs, rewrites table/column renames (skipping strings), and converts to A1', () => {
    expect(parseStructuredRefSpec('Amount')).toEqual({ items: [], startColName: 'Amount' })
    expect(parseStructuredRefSpec('@Qty')).toEqual({ items: ['#This Row'], startColName: 'Qty' })
    expect(parseStructuredRefSpec('[#Headers],[#Data],[Qty]:[Amount]')).toEqual({
      items: ['#Headers', '#Data'],
      startColName: 'Qty',
      endColName: 'Amount'
    })

    const renamedTable = rewriteStructuredRefsInFormula(
      '=SUM(Sales[Amount])+"Sales[Amount]"+Sales[[#Totals],[Cost \'[USD\']]]',
      { oldTableName: 'Sales', newTableName: 'Orders' }
    )
    expect(renamedTable).toBe('=SUM(Orders[Amount])+"Sales[Amount]"+Orders[[#Totals],[Cost \'[USD\']]]')

    const renamedCol = rewriteStructuredRefsInFormula(
      '=SUM(Sales[Cost \'[USD\']])+Sales[@[Cost \'[USD\']]]',
      { tableName: 'Sales', oldColName: 'Cost [USD]', newColName: 'Net #Price' }
    )
    expect(renamedCol).toBe("=SUM(Sales[Net '#Price])+Sales[@[Net '#Price]]")

    const tbl = makeSalesTable()
    const wb = makeWorkbook({}, [tbl], undefined, {
      sheets: [
        {
          name: 'Summary',
          rowCount: 10,
          colCount: 10,
          cells: {},
          merges: [],
          colWidths: {},
          rowHeights: {}
        }
      ]
    })
    // Same-sheet conversion of implicit [@Qty]*[@Price] on row 2 -> B3*C3
    expect(convertTableStructuredRefsToA1('=[@Qty]*[@Price]', wb, 0, 2, 0, tbl)).toBe('=B3*C3')
    // Cross-sheet conversion of Sales[Amount] on Summary -> Sheet1!D2:D4
    expect(convertTableStructuredRefsToA1('=SUM(Sales[Amount])', wb, 1, 0, 0, tbl)).toBe('=SUM(Sheet1!D2:D4)')
    // Escaped special-char column ref conversion
    expect(convertTableStructuredRefsToA1("=SUM(Sales[Cost '[USD']])", wb, 0, 6, 0, tbl)).toBe('=SUM(E2:E4)')
  })
})

describe('structured reference formula parser & evaluator', () => {
  it('evaluates column, implicit @, explicit @, #Headers/#Data/#Totals/#All, multi-col spans, escaped chars, cross-sheet, errors, and SUBTOTAL with table filters', () => {
    const specialTable = makeSalesTable({
      range: { startRow: 0, startCol: 0, endRow: 4, endCol: 7 },
      columns: [
        { id: 1, name: 'Item', totalsRowLabel: 'Total' },
        { id: 2, name: 'Qty', totalsRowFunction: 'sum' },
        { id: 3, name: 'Price', totalsRowFunction: 'average' },
        { id: 4, name: 'Amount', totalsRowFunction: 'sum' },
        { id: 5, name: 'Cost [USD]' },
        { id: 6, name: 'Tax #1' },
        { id: 7, name: 'Email @Work' },
        { id: 8, name: "O'Brien" }
      ],
      autoFilter: {
        range: { startRow: 0, startCol: 0, endRow: 3, endCol: 7 },
        columns: {
          0: { kind: 'values', values: ['Apple', 'Cherry'] } // filters out row 2 ('Banana')
        }
      }
    })

    const wb = makeWorkbook(
      {
        A1: { value: 'Item' },
        B1: { value: 'Qty' },
        C1: { value: 'Price' },
        D1: { value: 'Amount' },
        E1: { value: 'Cost [USD]' },
        F1: { value: 'Tax #1' },
        G1: { value: 'Email @Work' },
        H1: { value: "O'Brien" },
        // Row 1 (index 1): Apple
        A2: { value: 'Apple' },
        B2: { value: 2 },
        C2: { value: 10 },
        D2: { formula: '=[@Qty]*[@Price]' },
        E2: { value: 5 },
        F2: { value: 1 },
        G2: { value: 10 },
        H2: { value: 100 },
        // Row 2 (index 2): Banana (filtered out by table autoFilter!)
        A3: { value: 'Banana' },
        B3: { value: 3 },
        C3: { value: 20 },
        D3: { formula: '=Sales[@Qty]*Sales[@Price]' },
        E3: { value: 6 },
        F3: { value: 2 },
        G3: { value: 20 },
        H3: { value: 200 },
        // Row 3 (index 3): Cherry (manually hidden!)
        A4: { value: 'Cherry' },
        B4: { value: 4 },
        C4: { value: 30 },
        D4: { formula: '=Sales[[#This Row],[Qty]]*Sales[[#This Row],[Price]]' },
        E4: { value: 7 },
        F4: { value: 3 },
        G4: { value: 30 },
        H4: { value: 300 },
        // Row 4 (index 4): Totals Row
        A5: { value: 'Total' },
        D5: { formula: '=SUBTOTAL(109,Sales[Amount])' },
        // Formula checks outside table
        A7: { formula: '=SUM(Sales[Amount])' }, // 20 + 60 + 120 = 200
        B7: { formula: '=SUM(Sales[[#Data],[Amount]])' }, // 200
        C7: { formula: '=COUNTA(Sales[#Headers])' }, // 8
        D7: { formula: '=ROWS(Sales[#All])' }, // 5
        E7: { formula: '=SUM(Sales[[Qty]:[Price]])' }, // (2+3+4)+(10+20+30) = 69
        F7: { formula: "=SUM(Sales[Cost '[USD']])" }, // 5+6+7 = 18
        G7: { formula: "=SUM(Sales[Tax '#1])" }, // 1+2+3 = 6
        H7: { formula: "=SUM(Sales[Email '@Work])+SUM(Sales[O''Brien])" }, // 60 + 600 = 660
        // SUBTOTAL(9) skips table-filtered row 2 (60), includes manually hidden row 3 (120) -> 20+120=140
        A8: { formula: '=SUBTOTAL(9,Sales[Amount])' },
        // SUBTOTAL(109) skips BOTH table-filtered row 2 and manually hidden row 3 -> 20
        B8: { formula: '=SUBTOTAL(109,Sales[Amount])' },
        // Multi-col implicit [@[Qty]:[Price]] on row 2 -> inside table check via row 2 col I? Put on A9 for outside error
        C8: { formula: '=SUM(NoSuchTable[Amount])' }, // #NAME?
        D8: { formula: '=SUM(Sales[NoSuchCol])' }, // #REF!
        E8: { formula: '=[@Qty]' } // outside table -> #REF! or #VALUE!
      },
      [specialTable],
      { hiddenRows: [2, 3] }, // row 2 filtered, row 3 manually hidden
      {
        sheets: [
          {
            name: 'Summary',
            rowCount: 10,
            colCount: 10,
            cells: {
              A1: { formula: '=SUM(Sales[Amount])' },
              A2: { formula: '=Sales[[#Totals],[Amount]]' }
            },
            merges: [],
            colWidths: {},
            rowHeights: {}
          }
        ]
      }
    )

    expect(evaluateSheetFilterHiddenRows(wb.sheets[0]!)).toEqual(new Set([2]))

    const calc = recalculateWorkbook(wb)
    const s1 = calc.sheets[0]!.cells
    const s2 = calc.sheets[1]!.cells

    expect(s1.D2?.value).toBe(20)
    expect(s1.D3?.value).toBe(60)
    expect(s1.D4?.value).toBe(120)
    expect(s1.D5?.value).toBe(20) // SUBTOTAL(109) skips filtered row 2 AND manual hidden row 3
    expect(s1.A7?.value).toBe(200)
    expect(s1.B7?.value).toBe(200)
    expect(s1.C7?.value).toBe(8)
    expect(s1.D7?.value).toBe(5)
    expect(s1.E7?.value).toBe(69)
    expect(s1.F7?.value).toBe(18)
    expect(s1.G7?.value).toBe(6)
    expect(s1.H7?.value).toBe(660)
    expect(s1.A8?.value).toBe(140)
    expect(s1.B8?.value).toBe(20)
    expect(s1.C8?.value).toBe('#NAME?')
    expect(s1.D8?.value).toBe('#REF!')
    expect(['#REF!', '#VALUE!']).toContain(s1.E8?.value)
    expect(s2.A1?.value).toBe(200)
    expect(s2.A2?.value).toBe(20)
  })

  it('returns #REF! for #Totals when totalsRowCount=0, #Headers when headerRowCount=0, and #Data on malformed 0-data-row tables', () => {
    const tNoTotals = makeSalesTable({
      name: 'NoTot',
      displayName: 'NoTot',
      range: { startRow: 0, startCol: 0, endRow: 0, endCol: 1 },
      headerRowCount: 1,
      totalsRowCount: 0,
      columns: [
        { id: 1, name: 'A' },
        { id: 2, name: 'B' }
      ]
    })
    const tNoHeaders = makeSalesTable({
      id: 2,
      name: 'NoHdr',
      displayName: 'NoHdr',
      range: { startRow: 3, startCol: 0, endRow: 4, endCol: 1 },
      headerRowCount: 0,
      totalsRowCount: 0,
      columns: [
        { id: 1, name: 'A' },
        { id: 2, name: 'B' }
      ]
    })
    const wb = makeWorkbook(
      {
        D1: { formula: '=SUM(NoTot[#Totals])' },
        D2: { formula: '=SUM(NoTot[A])' }, // malformed 0-data-row -> #REF!
        D3: { formula: '=SUM(NoHdr[#Headers])' }
      },
      [tNoTotals, tNoHeaders]
    )
    const calc = recalculateWorkbook(wb)
    expect(calc.sheets[0]!.cells.D1?.value).toBe('#REF!')
    expect(calc.sheets[0]!.cells.D2?.value).toBe('#REF!')
    expect(calc.sheets[0]!.cells.D3?.value).toBe('#REF!')
  })

  it('preserves cell-like column names inside structured refs on shiftRelativeCellRefs / shiftFormulaRefs and brackets punctuation on @Col rename (Review Fixes #5 & #13)', () => {
    // #5: Q1 and B2 inside [...] must NOT be shifted as A1 cell references!
    expect(shiftRelativeCellRefs('=Sales[Q1]+Sales[@B2]+A2', 2, 0)).toBe('=Sales[Q1]+Sales[@B2]+A4')
    expect(shiftFormulaRefs('=SUM(Sales[Q1],A2)', 'row', 0, 3)).toBe('=SUM(Sales[Q1],A5)')

    // #13: Renaming @Qty to punctuation-containing names must bracket as [@[...]] for Excel validity
    expect(
      rewriteStructuredRefsInFormula('=Sales[@Qty]*2', {
        tableName: 'Sales',
        oldColName: 'Qty',
        newColName: 'Net-Qty'
      })
    ).toBe('=Sales[@[Net-Qty]]*2')
    expect(
      rewriteStructuredRefsInFormula('=[@Qty]*2', {
        tableName: 'Sales',
        oldColName: 'Qty',
        newColName: 'Qty (USD)',
        rewriteImplicit: true
      })
    ).toBe('=[@[Qty (USD)]]*2')
  })
})
