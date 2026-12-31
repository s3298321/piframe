import { describe, expect, it } from 'vitest'
import type { SpreadsheetCellData, SpreadsheetWorkbookData } from '@shared/types'
import { recalculateWorkbook } from '../../src/core/spreadsheet/formulas'
import {
  clearTableAutoFilter,
  convertTableToRange,
  createTable,
  defineName,
  deleteCols,
  deleteRows,
  deleteTable,
  duplicateSheet,
  enableAutoFilter,
  getTableColumnStats,
  hideRows,
  insertCols,
  insertRows,
  setCellInput,
  setCellsBatch,
  setTableColumnFilter,
  setTableColumnTotal,
  sortTableByColumn,
  updateTable
} from '../../src/core/spreadsheet'

function makeWb(
  cells: Record<string, SpreadsheetCellData>,
  extra?: Partial<SpreadsheetWorkbookData['sheets'][0]>,
  wbExtra?: Partial<SpreadsheetWorkbookData>
): SpreadsheetWorkbookData {
  return recalculateWorkbook({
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
        ...extra
      },
      ...(wbExtra?.sheets ?? [])
    ]
  })
}

describe('Excel table CRUD, Totals Row, and Convert to Range', () => {
  it('createTable reads/deduplicates headers, enforces >=1 data row, supports hasHeaders:false safely, and rejects overlaps/name collisions', () => {
    const wb = makeWb({
      A1: { value: 'Sales' },
      B1: { value: '' },
      C1: { value: 'Sales' },
      A2: { value: 10 },
      B2: { value: 20 },
      C2: { value: 30 }
    })

    const withTbl = createTable(wb, 0, {
      range: { startRow: 0, startCol: 0, endRow: 1, endCol: 2 },
      name: 'Orders'
    })
    const tbl = withTbl.sheets[0]!.tables?.[0]!
    expect(tbl).toBeDefined()
    expect(tbl.name).toBe('Orders')
    expect(tbl.columns.map((c) => c.name)).toEqual(['Sales', 'Column2', 'Sales2'])
    expect(withTbl.sheets[0]!.cells.B1?.value).toBe('Column2')
    expect(withTbl.sheets[0]!.cells.C1?.value).toBe('Sales2')

    // Rejects overlapping table
    expect(() =>
      createTable(withTbl, 0, { range: { startRow: 1, startCol: 1, endRow: 3, endCol: 3 } })
    ).toThrow(/overlap/i)

    // Rejects duplicate table name
    expect(() =>
      createTable(withTbl, 0, {
        range: { startRow: 5, startCol: 0, endRow: 6, endCol: 1 },
        name: 'orders'
      })
    ).toThrow(/already in use/i)

    // Rejects workbook defined name colliding with existing table name
    expect(() =>
      defineName(withTbl, { name: 'orders', formula: 'Sheet1!$A$1' })
    ).toThrow(/table/i)

    // 1-row selection expands to >= 1 data row
    const oneRow = createTable(wb, 0, {
      range: { startRow: 5, startCol: 0, endRow: 5, endCol: 1 },
      name: 'Mini'
    })
    expect(oneRow.sheets[0]!.tables?.[0]!.range).toEqual({
      startRow: 5,
      startCol: 0,
      endRow: 6,
      endCol: 1
    })

    // hasHeaders: false shifts cells down 1 row AND inserts row if occupied below so nothing is overwritten!
    const wbNoHdr = makeWb({
      A1: { value: 'Apple' },
      B1: { value: 5 },
      A2: { value: 'DoNotOverwrite' }
    })
    const createdNoHdr = createTable(wbNoHdr, 0, {
      range: { startRow: 0, startCol: 0, endRow: 0, endCol: 1 },
      hasHeaders: false,
      name: 'NoHdr'
    })
    const s = createdNoHdr.sheets[0]!
    expect(s.tables?.[0]!.range).toEqual({ startRow: 0, startCol: 0, endRow: 1, endCol: 1 })
    expect(s.cells.A1?.value).toBe('Column1')
    expect(s.cells.B1?.value).toBe('Column2')
    expect(s.cells.A2?.value).toBe('Apple')
    expect(s.cells.B2?.value).toBe(5)
    expect(s.cells.A3?.value).toBe('DoNotOverwrite')
  })

  it('updateTable renames across formulas, safely inserts row on Totals Row collision, and preserves totals config on OFF -> ON toggle', () => {
    let wb = makeWb({
      A1: { value: 'Item' },
      B1: { value: 'Amount' },
      A2: { value: 'A' },
      B2: { value: 10 },
      A3: { value: 'B' },
      B3: { value: 25 },
      // Occupies row 3 (A4) right below table!
      A4: { value: 'BelowTable' },
      D1: { formula: '=SUM(Sales[Amount])' }
    })
    wb = createTable(wb, 0, {
      range: { startRow: 0, startCol: 0, endRow: 2, endCol: 1 },
      name: 'Sales'
    })
    expect(wb.sheets[0]!.cells.D1?.value).toBe(35)

    // Rename Sales -> Revenue rewrites D1 formula
    wb = updateTable(wb, 0, 'Sales', { name: 'Revenue' })
    expect(wb.sheets[0]!.cells.D1?.formula).toBe('=SUM(Revenue[Amount])')
    expect(wb.sheets[0]!.cells.D1?.value).toBe(35)

    // Toggle Totals Row ON when A4 has 'BelowTable': inserts row so 'BelowTable' shifts to A5!
    wb = updateTable(wb, 0, 'Revenue', { totalsRowCount: 1 })
    expect(wb.sheets[0]!.cells.A5?.value).toBe('BelowTable')
    expect(wb.sheets[0]!.tables?.[0]!.range.endRow).toBe(3)
    expect(wb.sheets[0]!.cells.A4?.value).toBe('Total')
    expect(wb.sheets[0]!.cells.B4?.formula).toBe('=SUBTOTAL(109,Revenue[Amount])')
    expect(wb.sheets[0]!.cells.B4?.value).toBe(35)

    // Change col 1 total to average (SUBTOTAL 101)
    wb = setTableColumnTotal(wb, 0, 'Revenue', 1, 'average')
    expect(wb.sheets[0]!.cells.B4?.formula).toBe('=SUBTOTAL(101,Revenue[Amount])')
    expect(wb.sheets[0]!.cells.B4?.value).toBe(17.5)

    // Toggle Totals Row OFF -> clears B4/A4, shrinks endRow to 2, preserves column totals config
    wb = updateTable(wb, 0, 'Revenue', { totalsRowCount: 0 })
    expect(wb.sheets[0]!.tables?.[0]!.range.endRow).toBe(2)
    expect(wb.sheets[0]!.cells.B4).toBeUndefined()
    expect(wb.sheets[0]!.tables?.[0]!.columns[1]!.totalsRowFunction).toBe('average')

    // Toggle Totals Row back ON -> restores saved 'average' & 'Total' label!
    wb = updateTable(wb, 0, 'Revenue', { totalsRowCount: 1 })
    expect(wb.sheets[0]!.cells.A4?.value).toBe('Total')
    expect(wb.sheets[0]!.cells.B4?.formula).toBe('=SUBTOTAL(101,Revenue[Amount])')
    expect(wb.sheets[0]!.cells.B4?.value).toBe(17.5)
  })

  it('convertTableToRange converts structured refs (including escaped col names) to A1, preserves visual hierarchy, and unhides only table-filtered rows', () => {
    let wb = makeWb({
      A1: { value: 'Item' },
      B1: { value: 'Cost [USD]' },
      A2: { value: 'Apple' },
      B2: { value: 10 },
      A3: { value: 'Banana' },
      B3: { value: 20 },
      A4: { value: 'Cherry' },
      B4: { value: 30 },
      D1: { formula: "=SUM(Orders[Cost '[USD']])" },
      D2: { formula: "=SUBTOTAL(9,Orders[Cost '[USD']])" },
      D3: { formula: "=SUBTOTAL(109,Orders[Cost '[USD']])" }
    })
    wb = createTable(wb, 0, {
      range: { startRow: 0, startCol: 0, endRow: 3, endCol: 1 },
      name: 'Orders'
    })
    // Manually hide row 3 (Cherry) AND filter table to exclude row 2 (Banana)
    wb = hideRows(wb, 0, [3])
    wb = setTableColumnFilter(wb, 0, 'Orders', 0, { kind: 'values', values: ['Apple', 'Cherry'] })
    wb = recalculateWorkbook(wb)

    expect(wb.sheets[0]!.hiddenRows).toEqual([2, 3])
    // SUBTOTAL(9) skips table-filtered row 2 (20), includes manual hidden row 3 (30) -> 10 + 30 = 40
    expect(wb.sheets[0]!.cells.D2?.value).toBe(40)
    // SUBTOTAL(109) skips BOTH filtered row 2 and manual hidden row 3 -> 10
    expect(wb.sheets[0]!.cells.D3?.value).toBe(10)

    // Convert to range -> converts D1 to =SUM(B2:B4), removes table, unhides row 2, keeps manual hidden row 3!
    wb = convertTableToRange(wb, 0, 'Orders')
    expect(wb.sheets[0]!.tables ?? []).toHaveLength(0)
    expect(wb.sheets[0]!.cells.D1?.formula).toBe('=SUM(B2:B4)')
    expect(wb.sheets[0]!.cells.D1?.value).toBe(60)
    expect(wb.sheets[0]!.cells.A1?.style?.bold).toBe(true)
    expect(wb.sheets[0]!.hiddenRows).toEqual([3])

    // deleteTable with clearCells: true
    let wbDel = createTable(
      makeWb({ A1: { value: 'H' }, A2: { value: 1 } }),
      0,
      { range: { startRow: 0, startCol: 0, endRow: 1, endCol: 0 }, name: 'Tmp' }
    )
    wbDel = deleteTable(wbDel, 0, 'Tmp', { clearCells: true })
    expect(wbDel.sheets[0]!.tables ?? []).toHaveLength(0)
    expect(wbDel.sheets[0]!.cells.A1).toBeUndefined()
    expect(wbDel.sheets[0]!.cells.A2).toBeUndefined()
  })
})

describe('table interactive hooks, structural sync, duplicateSheet, and table sorting', () => {
  it('syncs header edits across formulas, auto-expands & auto-fills calculated columns on setCellInput, and keeps setCellsBatch non-expanding by default', () => {
    let wb = makeWb({
      A1: { value: 'Qty' },
      B1: { value: 'Price' },
      C1: { value: 'Total' },
      A2: { value: 2 },
      B2: { value: 10 },
      A3: { value: 3 },
      B3: { value: 20 },
      E1: { formula: '=SUM(Sales[Total])' }
    })
    wb = createTable(wb, 0, {
      range: { startRow: 0, startCol: 0, endRow: 2, endCol: 2 },
      name: 'Sales'
    })

    // Enter calculated formula in C2 via setCellInput -> auto-fills C3 & sets calculatedColumnFormula!
    wb = setCellInput(wb, 0, 1, 2, '=[@Qty]*[@Price]')
    expect(wb.sheets[0]!.cells.C2?.value).toBe(20)
    expect(wb.sheets[0]!.cells.C3?.formula).toBe('=[@Qty]*[@Price]')
    expect(wb.sheets[0]!.cells.C3?.value).toBe(60)
    expect(wb.sheets[0]!.cells.E1?.value).toBe(80)
    expect(wb.sheets[0]!.tables?.[0]!.columns[2]!.calculatedColumnFormula).toBe('[@Qty]*[@Price]')

    // Auto-expand downward by typing in A4 (row 3, col 0) -> expands range to endRow=3 and fills C4!
    wb = setCellInput(wb, 0, 3, 0, '4')
    wb = setCellInput(wb, 0, 3, 1, '5')
    expect(wb.sheets[0]!.tables?.[0]!.range.endRow).toBe(3)
    expect(wb.sheets[0]!.cells.C4?.formula).toBe('=[@Qty]*[@Price]')
    expect(wb.sheets[0]!.cells.C4?.value).toBe(20)
    expect(wb.sheets[0]!.cells.E1?.value).toBe(100)

    // Auto-expand right by typing on a data row (row 1, col 3) -> synthesizes Column4 header!
    wb = setCellInput(wb, 0, 1, 3, 'Note')
    expect(wb.sheets[0]!.tables?.[0]!.range.endCol).toBe(3)
    expect(wb.sheets[0]!.tables?.[0]!.columns[3]!.name).toBe('Column4')
    expect(wb.sheets[0]!.cells.D1?.value).toBe('Column4')

    // Editing header cell C1 -> renames column and rewrites E1 formula!
    wb = setCellInput(wb, 0, 0, 2, 'Revenue')
    expect(wb.sheets[0]!.tables?.[0]!.columns[2]!.name).toBe('Revenue')
    expect(wb.sheets[0]!.cells.E1?.formula).toBe('=SUM(Sales[Revenue])')
    expect(wb.sheets[0]!.cells.E1?.value).toBe(100)

    // Bulk setCellsBatch does NOT auto-expand by default
    const afterBatch = setCellsBatch(wb, 0, [{ row: 4, col: 0, rawInput: '99' }])
    expect(afterBatch.sheets[0]!.tables?.[0]!.range.endRow).toBe(3)
  })

  it('syncs tables on insert/delete rows/cols (preserving >=1 data row), duplicateSheet, and table-scoped sort/filter', () => {
    let wb = makeWb({
      A1: { value: 'Item' },
      B1: { value: 'Val' },
      A2: { value: 'Charlie' },
      B2: { value: 30 },
      A3: { value: 'Alpha' },
      B3: { value: 10 },
      D2: { value: 'OutsideStayFixed' },
      D3: { value: 'OutsideStayFixed2' },
      C2: { formula: '=[@Val]*2' },
      E1: { formula: '=SUM(Items[Val])' }
    })
    wb = createTable(wb, 0, {
      range: { startRow: 0, startCol: 0, endRow: 2, endCol: 1 },
      name: 'Items',
      totalsRow: true
    })
    // Now range is 0..3 (row 0 header, rows 1..2 data, row 3 totals)
    expect(wb.sheets[0]!.tables?.[0]!.range.endRow).toBe(3)

    // Sort table by column 1 ascending -> swaps rows 1 & 2 ONLY inside table cols A..B, leaving D2/D3 untouched and header/totals fixed!
    wb = sortTableByColumn(wb, 0, 'Items', 1, 'asc')
    expect(wb.sheets[0]!.cells.A1?.value).toBe('Item')
    expect(wb.sheets[0]!.cells.A2?.value).toBe('Alpha')
    expect(wb.sheets[0]!.cells.B2?.value).toBe(10)
    expect(wb.sheets[0]!.cells.A3?.value).toBe('Charlie')
    expect(wb.sheets[0]!.cells.B3?.value).toBe(30)
    expect(wb.sheets[0]!.cells.D2?.value).toBe('OutsideStayFixed')
    expect(wb.sheets[0]!.cells.A4?.value).toBe('Total')

    // getTableColumnStats & clearTableAutoFilter
    const stats = getTableColumnStats(wb.sheets[0]!, 'Items', 0)
    expect(stats?.uniqueValues.map((u) => u.label)).toEqual(['Alpha', 'Charlie'])
    wb = setTableColumnFilter(wb, 0, 'Items', 0, { kind: 'values', values: ['Alpha'] })
    expect(wb.sheets[0]!.hiddenRows).toEqual([2])
    wb = clearTableAutoFilter(wb, 0, 'Items')
    expect(wb.sheets[0]!.hiddenRows).toBeUndefined()

    // Insert col inside table (col 1) -> adds new column descriptor
    wb = insertCols(wb, 0, 1, 1)
    expect(wb.sheets[0]!.tables?.[0]!.columns).toHaveLength(3)
    // Delete that inserted col -> restores 2 columns
    wb = deleteCols(wb, 0, 1, 1)
    expect(wb.sheets[0]!.tables?.[0]!.columns).toHaveLength(2)

    // Insert row inside data -> expands endRow
    wb = insertRows(wb, 0, 2, 1)
    expect(wb.sheets[0]!.tables?.[0]!.range.endRow).toBe(4)

    // Delete all data rows while header remains -> keeps >= 1 blank data row!
    let wbMin = createTable(
      makeWb({ A1: { value: 'H' }, A2: { value: 'OnlyData' } }),
      0,
      { range: { startRow: 0, startCol: 0, endRow: 1, endCol: 0 }, name: 'MinTbl' }
    )
    wbMin = deleteRows(wbMin, 0, 1, 1)
    expect(wbMin.sheets[0]!.tables?.[0]!.range).toEqual({
      startRow: 0,
      startCol: 0,
      endRow: 1,
      endCol: 0
    })
    expect(wbMin.sheets[0]!.cells.A2).toBeUndefined()

    // duplicateSheet allocates fresh unique ID & name, keeps explicit Items[Val] pointing to original Items
    const dup = duplicateSheet(wb, 0)
    const origTbl = dup.sheets[0]!.tables?.[0]!
    const copyTbl = dup.sheets[1]!.tables?.[0]!
    expect(copyTbl.id).not.toBe(origTbl.id)
    expect(copyTbl.name).not.toBe(origTbl.name)
    expect(dup.sheets[1]!.cells.E1?.formula).toBe('=SUM(Items[Val])')
  })

  it('guards side-by-side tables on convertTableToRange and converts definedNames + other tables formulas (Review Fixes #2 & #9)', () => {
    let wb = makeWb({
      A1: { value: 'Qty' },
      B1: { value: 'Amt' },
      A2: { value: 2 },
      B2: { formula: '=[@Qty]*10' },
      E1: { value: 'Qty' },
      F1: { value: 'Amt' },
      E2: { value: 5 },
      F2: { formula: '=[@Qty]*100' },
      G1: { value: 'RefT1' },
      G2: { formula: '=SUM(Table1[Amt])' }
    })
    wb = createTable(wb, 0, { range: { startRow: 0, startCol: 0, endRow: 1, endCol: 1 }, name: 'Table1' })
    wb = createTable(wb, 0, { range: { startRow: 0, startCol: 4, endRow: 1, endCol: 6 }, name: 'Table2' })
    wb.sheets[0]!.tables![1]!.columns[2]!.calculatedColumnFormula = 'SUM(Table1[Amt])'
    wb = defineName(wb, { name: 'T1Total', formula: 'SUM(Table1[Amt])' })

    // Convert Table1 -> Table2's F2 (=[@Qty]*100) MUST NOT be corrupted, while definedName & Table2's calculatedColumnFormula rewrite!
    wb = convertTableToRange(wb, 0, 'Table1')
    expect(wb.sheets[0]!.cells.B2?.formula).toBe('=A2*10')
    expect(wb.sheets[0]!.cells.F2?.formula).toBe('=[@Qty]*100')
    expect(wb.sheets[0]!.cells.F2?.value).toBe(500)
    expect(wb.definedNames?.[0]?.formula).toBe('SUM(B2)')
    expect(wb.sheets[0]!.tables?.[0]!.columns[2]!.calculatedColumnFormula).toBe('SUM(B2)')
  })

  it('normalizes relative A1 calculated columns on edit and downward auto-expand (Review Fix #6)', () => {
    let wb = makeWb({
      A1: { value: 'Qty' },
      B1: { value: 'Price' },
      C1: { value: 'Total' },
      A2: { value: 2 },
      B2: { value: 10 },
      A3: { value: 3 },
      B3: { value: 20 }
    })
    wb = createTable(wb, 0, { range: { startRow: 0, startCol: 0, endRow: 2, endCol: 2 }, name: 'Sales' })

    // Enter relative A1 formula in C3 (row 2, not first data row!) -> fills C2 as =A2*B2 and normalizes calculatedColumnFormula to A2*B2
    wb = setCellInput(wb, 0, 2, 2, '=A3*B3')
    expect(wb.sheets[0]!.cells.C2?.formula).toBe('=A2*B2')
    expect(wb.sheets[0]!.tables?.[0]!.columns[2]!.calculatedColumnFormula).toBe('A2*B2')

    // Now update C2 to =A2*B2*2 -> MUST match and update C3 to =A3*B3*2!
    wb = setCellInput(wb, 0, 1, 2, '=A2*B2*2')
    expect(wb.sheets[0]!.cells.C3?.formula).toBe('=A3*B3*2')
    expect(wb.sheets[0]!.cells.C3?.value).toBe(120)

    // Manually override last row C3 with a literal, then auto-expand row 4 -> C4 must still use calculatedColumnFormula (=A4*B4*2), NOT C3's override!
    wb = setCellInput(wb, 0, 2, 2, '999')
    wb = setCellInput(wb, 0, 3, 0, '4')
    wb = setCellInput(wb, 0, 3, 1, '5')
    expect(wb.sheets[0]!.cells.C4?.formula).toBe('=A4*B4*2')
    expect(wb.sheets[0]!.cells.C4?.value).toBe(40)
  })

  it('preserves table/manual hidden rows in enableAutoFilter, handles simultaneous resize+totals & resize-with-totals, preserves totals on last-data-row delete, and checks sheet autoFilter overlap + hasHeaders:false formula shift (Review Fixes #7, #8, #10, #11)', () => {
    // #7: enableAutoFilter must NOT wipe active table-filtered rows or manual hides
    let wbAf = makeWb({
      A1: { value: 'K' },
      A2: { value: 'Keep' },
      A3: { value: 'Drop' },
      A4: { value: 'ManHide' },
      E1: { value: 'Other' },
      E2: { value: 'X' }
    })
    wbAf = createTable(wbAf, 0, { range: { startRow: 0, startCol: 0, endRow: 3, endCol: 0 }, name: 'T' })
    wbAf = setTableColumnFilter(wbAf, 0, 'T', 0, { kind: 'values', values: ['Keep', 'ManHide'] })
    wbAf = hideRows(wbAf, 0, [3])
    expect(wbAf.sheets[0]!.hiddenRows).toEqual([2, 3])
    wbAf = enableAutoFilter(wbAf, 0, { startRow: 0, startCol: 4, endRow: 1, endCol: 4 }, 20)
    expect(wbAf.sheets[0]!.hiddenRows).toEqual([2, 3])

    // #8 + upgraded resize-with-totals: simultaneous range + totalsRowCount:1 checks collision against NEW endRow, and resizing endRow while totalsRowCount=1 moves totals cleanly
    let wbRes = makeWb({
      A1: { value: 'Item' },
      B1: { value: 'Amt' },
      A2: { value: 'A' },
      B2: { value: 10 },
      A3: { value: 'B' },
      B3: { value: 20 },
      A4: { value: 'GuardBelow' }
    })
    wbRes = createTable(wbRes, 0, { range: { startRow: 0, startCol: 0, endRow: 1, endCol: 1 }, name: 'ResTbl' })
    wbRes = updateTable(wbRes, 0, 'ResTbl', {
      range: { startRow: 0, startCol: 0, endRow: 2, endCol: 1 },
      totalsRowCount: 1
    })
    // GuardBelow was at row 3 (new endRow+1) -> must be shifted to row 4, NOT overwritten!
    expect(wbRes.sheets[0]!.cells.A5?.value).toBe('GuardBelow')
    expect(wbRes.sheets[0]!.cells.A4?.value).toBe('Total')
    expect(wbRes.sheets[0]!.cells.B4?.value).toBe(30)

    // Resizing endRow while totalsRowCount === 1 moves totals from row 3 -> row 4 and clears old row 3 totals!
    wbRes = updateTable(wbRes, 0, 'ResTbl', {
      range: { startRow: 0, startCol: 0, endRow: 4, endCol: 1 }
    })
    expect(wbRes.sheets[0]!.cells.A4).toBeUndefined()
    expect(wbRes.sheets[0]!.cells.B4).toBeUndefined()
    expect(wbRes.sheets[0]!.cells.A5?.value).toBe('Total')
    expect(wbRes.sheets[0]!.cells.B5?.formula).toBe('=SUBTOTAL(109,ResTbl[Amt])')

    // #10: Deleting the only data row when totalsRowCount === 1 keeps 1 blank data row & totals on endRow!
    let wbDelTot = makeWb({
      A1: { value: 'Item' },
      B1: { value: 'Amt' },
      A2: { value: 'Only' },
      B2: { value: 42 }
    })
    wbDelTot = createTable(wbDelTot, 0, {
      range: { startRow: 0, startCol: 0, endRow: 1, endCol: 1 },
      name: 'DelTot',
      totalsRow: true
    })
    wbDelTot = deleteRows(wbDelTot, 0, 1, 1)
    expect(wbDelTot.sheets[0]!.tables?.[0]!.range).toEqual({
      startRow: 0,
      startCol: 0,
      endRow: 2,
      endCol: 1
    })
    expect(wbDelTot.sheets[0]!.cells.A2).toBeUndefined()
    expect(wbDelTot.sheets[0]!.cells.B2).toBeUndefined()
    expect(wbDelTot.sheets[0]!.cells.A3?.value).toBe('Total')
    expect(wbDelTot.sheets[0]!.cells.B3?.formula).toBe('=SUBTOTAL(109,DelTot[Amt])')

    // #11: createTable rejects partially overlapping sheet autoFilter, and hasHeaders:false shifts formulas down by +1
    let wbOverlap = makeWb({ A1: { value: 'H' }, A2: { value: 1 }, B1: { value: 'H2' }, B2: { value: 2 } })
    wbOverlap.sheets[0]!.autoFilter = {
      range: { startRow: 0, startCol: 0, endRow: 1, endCol: 0 },
      columns: {}
    }
    expect(() =>
      createTable(wbOverlap, 0, { range: { startRow: 0, startCol: 0, endRow: 1, endCol: 1 }, name: 'Bad' })
    ).toThrow(/AutoFilter/i)

    let wbNoHdr = makeWb({
      A1: { value: 10 },
      B1: { formula: '=A1*2' }
    })
    wbNoHdr = createTable(wbNoHdr, 0, {
      range: { startRow: 0, startCol: 0, endRow: 0, endCol: 1 },
      hasHeaders: false,
      name: 'Shifted'
    })
    expect(wbNoHdr.sheets[0]!.cells.B2?.formula).toBe('=A2*2')
    expect(wbNoHdr.sheets[0]!.cells.B2?.value).toBe(20)
  })
})
