import { describe, expect, it } from 'vitest'
import {
  clearAllAutoFilters,
  deleteCol,
  deleteRow,
  detectAutoFilterRange,
  disableAutoFilter,
  enableAutoFilter,
  filterByCellValue,
  getAutoFilterColumnStats,
  getAutoFilterStatusSummary,
  insertCol,
  insertRow,
  matchesExcelWildcard,
  reapplyAutoFilter,
  serializeRangeToTsv,
  setAutoFilterColumnFilter,
  setCellInput,
  sortAutoFilterByColor,
  sortAutoFilterByColumn,
  toggleAutoFilter
} from '../../src/core/spreadsheet'
import { readXlsxWorkbook } from '../../src/main/project/office/xlsx/reader'
import { writeXlsxWorkbook } from '../../src/main/project/office/xlsx/writer'
import type { SpreadsheetWorkbookData } from '../../src/shared/types'

function buildSampleWorkbook(): SpreadsheetWorkbookData {
  return {
    activeSheetIndex: 0,
    sheets: [
      {
        name: 'Sales',
        cells: {
          // Header row (row 0)
          A1: { value: 'Item', display: 'Item' },
          B1: { value: 'Category', display: 'Category' },
          C1: { value: 'Amount', display: 'Amount' },
          D1: { value: 'Total', display: 'Total' },
          // Data rows (rows 1..5)
          A2: { value: 'Apples', display: 'Apples', style: { fill: '#dcfce7' } },
          B2: { value: 'Fruit', display: 'Fruit' },
          C2: { value: 10, display: '10' },
          D2: { formula: '=C2*$F$1', value: 20, display: '20' },

          A3: { value: 'Bread', display: 'Bread', style: { fill: '#fef3c7' } },
          B3: { value: 'Bakery', display: 'Bakery' },
          C3: { value: 40, display: '40' },
          D3: { formula: '=C3*$F$1', value: 80, display: '80' },

          A4: { value: 'Apricot', display: 'Apricot', style: { fill: '#dcfce7' } },
          B4: { value: 'Fruit', display: 'Fruit' },
          C4: { value: 25, display: '25' },
          D4: { formula: '=C4*$F$1', value: 50, display: '50' },

          A5: { value: 'Carrot', display: 'Carrot' },
          B5: { value: 'Produce', display: 'Produce' },
          C5: { value: 15, display: '15' },
          D5: { formula: '=C5*$F$1', value: 30, display: '30' },

          A6: { value: 'Donut', display: 'Donut', style: { color: '#ef4444' } },
          B6: { value: null, display: '' },
          C6: { value: 50, display: '50' },
          D6: { formula: '=C6*$F$1', value: 100, display: '100' },

          // Separate constant outside the table (blank column E separates them!)
          F1: { value: 2, display: '2' }
        },
        merges: [],
        colWidths: {},
        rowHeights: {},
        rowCount: 100,
        colCount: 26
      }
    ]
  }
}

describe('Excel-style AutoFilter engine', () => {
  it('detects AutoFilter ranges like Excel for single cell, full columns, header row, and explicit zones', () => {
    const wb = buildSampleWorkbook()
    const sheet = wb.sheets[0]!

    // 1. Single cell inside table -> stops at blank column E (does NOT include F1)
    expect(detectAutoFilterRange(sheet, { startRow: 2, startCol: 1, endRow: 2, endCol: 1 }, 100)).toEqual({
      startRow: 0,
      startCol: 0,
      endRow: 5,
      endCol: 3
    })

    // 2. Full columns A:B -> first populated row to last populated row in A:B
    expect(detectAutoFilterRange(sheet, { startRow: 0, startCol: 0, endRow: 99, endCol: 1 }, 100)).toEqual({
      startRow: 0,
      startCol: 0,
      endRow: 5,
      endCol: 1
    })

    // 3. Single header row A1:C1 -> expands downward through contiguous data rows
    expect(detectAutoFilterRange(sheet, { startRow: 0, startCol: 0, endRow: 0, endCol: 2 }, 100)).toEqual({
      startRow: 0,
      startCol: 0,
      endRow: 5,
      endCol: 2
    })

    // 4. Explicit multi-row zone B2:D5 -> preserved verbatim (first row B2:D2 acts as headers)
    expect(detectAutoFilterRange(sheet, { startRow: 1, startCol: 1, endRow: 4, endCol: 3 }, 100)).toEqual({
      startRow: 1,
      startCol: 1,
      endRow: 4,
      endCol: 3
    })
  })

  it('filters by unique values, (Blanks), cascading columns, clear, reapply, and cell value', () => {
    let wb = enableAutoFilter(
      buildSampleWorkbook(),
      0,
      { startRow: 0, startCol: 0, endRow: 0, endCol: 0 },
      100
    )

    // Filter Category (col 1) to Fruit + (Blanks)
    wb = setAutoFilterColumnFilter(wb, 0, 1, { kind: 'values', values: ['Fruit', ''] })
    expect(wb.sheets[0]!.hiddenRows).toEqual([2, 4]) // Bread (row 2) and Carrot (row 4) hidden

    const status = getAutoFilterStatusSummary(wb.sheets[0]!)
    expect(status).toEqual({ visibleCount: 3, totalCount: 5, hasActiveFilters: true })

    // Cascading checklist: Item (col 0) only shows items from rows passing Category filter
    const itemStats = getAutoFilterColumnStats(wb.sheets[0]!, 0)!
    expect(itemStats.uniqueValues.map((u) => u.key)).toEqual(['Apples', 'Apricot', 'Donut'])
    // Category (col 1) itself still lists ALL categories so user can re-enable unchecked items
    const catStats = getAutoFilterColumnStats(wb.sheets[0]!, 1)!
    expect(catStats.uniqueValues.map((u) => u.label)).toEqual(['Bakery', 'Fruit', 'Produce', '(Blanks)'])
    expect(catStats.selectedKeys).toEqual(new Set(['Fruit', '']))

    // Copy TSV skips hidden rows when requested
    const tsv = serializeRangeToTsv(
      wb.sheets[0]!,
      { startRow: 0, startCol: 0, endRow: 5, endCol: 1 },
      { skipHiddenRows: true }
    )
    expect(tsv).toBe('Item\tCategory\nApples\tFruit\nApricot\tFruit\nDonut\t')

    // Edit cell inside filtered table: row does not vanish until Reapply
    wb = setCellInput(wb, 0, 1, 1, 'Snacks') // Apples -> Snacks
    expect(wb.sheets[0]!.hiddenRows).toEqual([2, 4])
    wb = reapplyAutoFilter(wb, 0)
    expect(wb.sheets[0]!.hiddenRows).toEqual([1, 2, 4])

    // Clear all filters keeps AutoFilter enabled while showing all rows
    wb = clearAllAutoFilters(wb, 0)
    expect(wb.sheets[0]!.autoFilter).toBeDefined()
    expect(wb.sheets[0]!.hiddenRows).toBeUndefined()

    // Toggle off removes AutoFilter entirely
    wb = toggleAutoFilter(wb, 0, { startRow: 0, startCol: 0, endRow: 0, endCol: 0 }, 100)
    expect(wb.sheets[0]!.autoFilter).toBeUndefined()

    // Filter by selected cell's value auto-enables AutoFilter and filters that column
    wb = filterByCellValue(wb, 0, 2, 1, 100) // B3 = 'Bakery'
    expect(wb.sheets[0]!.autoFilter?.range).toEqual({
      startRow: 0,
      startCol: 0,
      endRow: 5,
      endCol: 3
    })
    expect(wb.sheets[0]!.hiddenRows).toEqual([1, 3, 4, 5])
  })

  it('supports wildcard text filters, number filters (between, topN, above/below avg, AND/OR), and color filters', () => {
    const base = enableAutoFilter(
      buildSampleWorkbook(),
      0,
      { startRow: 0, startCol: 0, endRow: 0, endCol: 0 },
      100
    )

    // Wildcard matcher
    expect(matchesExcelWildcard('Apricot', 'ap*t', true)).toBe(true)
    expect(matchesExcelWildcard('Apples', 'ap?les', true)).toBe(true)
    expect(matchesExcelWildcard('a*b', 'a~*b', true)).toBe(true)
    expect(matchesExcelWildcard('axb', 'a~*b', true)).toBe(false)

    // Text filter: beginsWith 'Ap' -> Apples (row 1), Apricot (row 3)
    const beginsAp = setAutoFilterColumnFilter(base, 0, 0, {
      kind: 'condition',
      logic: 'and',
      first: { op: 'beginsWith', value: 'Ap' }
    })
    expect(beginsAp.sheets[0]!.hiddenRows).toEqual([2, 4, 5])

    // Number filter: between 15 and 40 -> rows 2 (40), 3 (25), 4 (15) visible; rows 1 (10), 5 (50) hidden
    const between = setAutoFilterColumnFilter(base, 0, 2, {
      kind: 'condition',
      logic: 'and',
      first: { op: 'between', value: '15', value2: '40' }
    })
    expect(between.sheets[0]!.hiddenRows).toEqual([1, 5])

    // Number filter: Top 2 items -> 50 (row 5) and 40 (row 2)
    const top2 = setAutoFilterColumnFilter(base, 0, 2, {
      kind: 'condition',
      logic: 'and',
      first: { op: 'topN', value: '2', value2: 'items' }
    })
    expect(top2.sheets[0]!.hiddenRows).toEqual([1, 3, 4])

    // Number filter: Above Average (avg of [10,40,25,15,50] = 28 -> 40 & 50 visible)
    const aboveAvg = setAutoFilterColumnFilter(base, 0, 2, {
      kind: 'condition',
      logic: 'and',
      first: { op: 'aboveAverage' }
    })
    expect(aboveAvg.sheets[0]!.hiddenRows).toEqual([1, 3, 4])

    // Custom OR condition: Amount < 15 OR Amount > 45 -> 10 (row 1) and 50 (row 5)
    const customOr = setAutoFilterColumnFilter(base, 0, 2, {
      kind: 'condition',
      logic: 'or',
      first: { op: 'lt', value: '15' },
      second: { op: 'gt', value: '45' }
    })
    expect(customOr.sheets[0]!.hiddenRows).toEqual([2, 3, 4])

    // Filter by fill color #dcfce7 -> Apples (row 1) & Apricot (row 3)
    const byFill = setAutoFilterColumnFilter(base, 0, 0, {
      kind: 'color',
      target: 'fill',
      color: '#dcfce7'
    })
    expect(byFill.sheets[0]!.hiddenRows).toEqual([2, 4, 5])

    // Filter by font color #ef4444 -> Donut (row 5)
    const byFont = setAutoFilterColumnFilter(base, 0, 0, {
      kind: 'color',
      target: 'font',
      color: '#ef4444'
    })
    expect(byFont.sheets[0]!.hiddenRows).toEqual([1, 2, 3, 4])
  })

  it('sorts AutoFilter data rows while keeping the header row fixed, rewriting relative formula refs, and preserving filters', () => {
    let wb = enableAutoFilter(
      buildSampleWorkbook(),
      0,
      { startRow: 0, startCol: 0, endRow: 0, endCol: 0 },
      100
    )
    // Filter to Category = Fruit (Apples=10, Apricot=25)
    wb = setAutoFilterColumnFilter(wb, 0, 1, { kind: 'values', values: ['Fruit'] })

    // Sort by Amount descending -> header row 0 MUST stay "Item / Category / Amount / Total"
    wb = sortAutoFilterByColumn(wb, 0, 2, 'desc')
    const sheet = wb.sheets[0]!
    expect(sheet.cells.A1?.value).toBe('Item')
    expect(sheet.cells.C1?.value).toBe('Amount')
    // Data rows sorted desc: Donut(50), Bread(40), Apricot(25), Carrot(15), Apples(10)
    expect([
      sheet.cells.A2?.value,
      sheet.cells.A3?.value,
      sheet.cells.A4?.value,
      sheet.cells.A5?.value,
      sheet.cells.A6?.value
    ]).toEqual(['Donut', 'Bread', 'Apricot', 'Carrot', 'Apples'])
    // Formulas relocated with relative row ref adjusted and $F$1 fixed!
    expect(sheet.cells.D2?.formula).toBe('=C2*$F$1')
    expect(sheet.cells.D2?.value).toBe(100)
    expect(sheet.cells.D6?.formula).toBe('=C6*$F$1')
    expect(sheet.cells.D6?.value).toBe(20)
    // Active filter re-evaluated after sort: Apricot (row 3) & Apples (row 5) remain visible!
    expect(sheet.hiddenRows).toEqual([1, 2, 4])
    expect(sheet.autoFilter?.sort).toEqual({ col: 2, kind: 'value', direction: 'desc' })

    // Sort by fill color (#dcfce7 put on top)
    wb = sortAutoFilterByColor(wb, 0, 0, 'fill', '#dcfce7')
    const afterColorSort = wb.sheets[0]!
    expect(afterColorSort.cells.A2?.value).toBe('Apricot')
    expect(afterColorSort.cells.A3?.value).toBe('Apples')
    // Now visible Fruit rows are rows 1 and 2; hidden are 3, 4, 5
    expect(afterColorSort.hiddenRows).toEqual([3, 4, 5])
  })

  it('shifts AutoFilter range and hiddenRows on row/col insert & delete and round-trips through XLSX', () => {
    let wb = enableAutoFilter(
      buildSampleWorkbook(),
      0,
      { startRow: 0, startCol: 0, endRow: 0, endCol: 0 },
      100
    )
    wb = setAutoFilterColumnFilter(wb, 0, 1, { kind: 'values', values: ['Fruit'] })
    wb = setAutoFilterColumnFilter(wb, 0, 2, {
      kind: 'condition',
      logic: 'and',
      first: { op: 'gte', value: '20' }
    })
    wb = sortAutoFilterByColumn(wb, 0, 2, 'desc')

    // Round-trip through native OOXML .xlsx writer & reader
    const buf = writeXlsxWorkbook(wb)
    const reread = readXlsxWorkbook(buf).workbook.sheets[0]!
    expect(reread.autoFilter?.range).toEqual({ startRow: 0, startCol: 0, endRow: 5, endCol: 3 })
    expect(reread.autoFilter?.columns[1]).toEqual({ kind: 'values', values: ['Fruit'] })
    expect(reread.autoFilter?.columns[2]).toEqual({
      kind: 'condition',
      logic: 'and',
      first: { op: 'gte', value: '20' }
    })
    expect(reread.autoFilter?.sort).toEqual({ col: 2, kind: 'value', direction: 'desc' })
    expect(reread.hiddenRows).toEqual(wb.sheets[0]!.hiddenRows)

    // Row & col insert/delete shift AutoFilter cleanly
    let shifted = insertRow(wb, 0, 0)
    expect(shifted.sheets[0]!.autoFilter?.range).toEqual({ startRow: 1, startCol: 0, endRow: 6, endCol: 3 })
    shifted = insertCol(shifted, 0, 0)
    expect(shifted.sheets[0]!.autoFilter?.range).toEqual({ startRow: 1, startCol: 1, endRow: 6, endCol: 4 })
    expect(shifted.sheets[0]!.autoFilter?.columns[2]).toEqual({ kind: 'values', values: ['Fruit'] })
    shifted = deleteCol(shifted, 0, 0)
    shifted = deleteRow(shifted, 0, 0)
    expect(shifted.sheets[0]!.autoFilter?.range).toEqual({ startRow: 0, startCol: 0, endRow: 5, endCol: 3 })

    // Disable AutoFilter and confirm XLSX writer removes <autoFilter> and hidden rows
    const disabled = disableAutoFilter(wb, 0)
    const cleanBuf = writeXlsxWorkbook(disabled, buf)
    const cleanSheet = readXlsxWorkbook(cleanBuf).workbook.sheets[0]!
    expect(cleanSheet.autoFilter).toBeUndefined()
    expect(cleanSheet.hiddenRows).toBeUndefined()
  })
})
