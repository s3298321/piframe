import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createExcelEditTool, createExcelReadTool } from '../../src/pi/excel-tools'
import { clearLiveSpreadsheetViewForTests } from '../../src/shared/spreadsheet-view-state'

describe('Pi Excel tools — Excel Tables (excel_read & excel_edit)', () => {
  let tempDir: string
  const readTool = createExcelReadTool()
  const editTool = createExcelEditTool()

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-excel-tables-')))
    clearLiveSpreadsheetViewForTests()
  })

  afterEach(() => {
    clearLiveSpreadsheetViewForTests()
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('creates, inspects (mode=tables/overview/table), updates (rename + columnTotals), converts to range, and deletes tables via Pi tools', async () => {
    const ctx = { cwd: tempDir }

    // 1. Create workbook + Sales table + structured formulas
    const createRes = await editTool.execute(
      'tc-tbl-1',
      {
        path: 'orders.xlsx',
        createIfMissing: true,
        operations: [
          {
            op: 'setRange',
            startCell: 'A1',
            values: [
              ['Item', 'Qty', 'Price', 'Amount'],
              ['Apple', 2, 10, '=[@Qty]*[@Price]'],
              ['Banana', 3, 20, '=[@Qty]*[@Price]']
            ]
          },
          {
            op: 'createTable',
            range: 'A1:D3',
            name: 'Sales',
            style: 'TableStyleMedium4',
            totalsRow: true
          },
          {
            op: 'setCells',
            cells: { F1: '=SUM(Sales[Amount])' }
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(createRes.isError).toBeUndefined()
    expect(createRes.content[0]!.text).toContain('createTable(Sales)')

    // 2. Read mode="tables" (also checks Review Fix #12: table id & calculatedColumnFormula)
    const readTables = await readTool.execute(
      'tc-tbl-2',
      { path: 'orders.xlsx', mode: 'tables' },
      undefined,
      undefined,
      ctx
    )
    expect(readTables.isError).toBeUndefined()
    const tablesText = readTables.content[0]!.text
    expect(tablesText).toContain('Sales')
    expect(tablesText).toContain('id: 1')
    expect(tablesText).toContain('A1:D4')
    expect(tablesText).toContain('TableStyleMedium4')
    expect(tablesText).toContain('Amount')

    // 3. Read mode="overview" & mode="table" include concise table summary + evaluated structured refs
    const readOverview = await readTool.execute(
      'tc-tbl-3',
      { path: 'orders.xlsx', mode: 'overview' },
      undefined,
      undefined,
      ctx
    )
    expect(readOverview.content[0]!.text).toContain('Sales')
    expect(readOverview.content[0]!.text).toContain('A1:D4')

    const readGrid = await readTool.execute(
      'tc-tbl-4',
      { path: 'orders.xlsx', mode: 'table', range: 'A1:F4' },
      undefined,
      undefined,
      ctx
    )
    expect(readGrid.content[0]!.text).toContain('80')
    expect(readGrid.content[0]!.text).toContain('Sales')

    // 4. updateTable: rename Sales -> Orders + set columnTotals
    const updRes = await editTool.execute(
      'tc-tbl-5',
      {
        path: 'orders.xlsx',
        operations: [
          {
            op: 'updateTable',
            table: 'Sales',
            name: 'Orders',
            columnTotals: {
              Item: { label: 'Grand Total' },
              Qty: { function: 'sum' },
              Price: { function: 'average' },
              Amount: { function: 'sum' }
            }
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(updRes.isError).toBeUndefined()

    const readAfterUpd = await readTool.execute(
      'tc-tbl-6',
      { path: 'orders.xlsx', mode: 'cells', range: 'A1:F4', includeFormulas: true },
      undefined,
      undefined,
      ctx
    )
    expect(readAfterUpd.content[0]!.text).toContain('=SUM(Orders[Amount])')
    expect(readAfterUpd.content[0]!.text).toContain('Grand Total')
    expect(readAfterUpd.content[0]!.text).toContain('=SUBTOTAL(101,Orders[Price])')

    // 5. convertTableToRange -> rewrites F1 to A1 & removes table metadata
    const convRes = await editTool.execute(
      'tc-tbl-7',
      {
        path: 'orders.xlsx',
        operations: [{ op: 'convertTableToRange', table: 'Orders' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(convRes.isError).toBeUndefined()

    const readAfterConv = await readTool.execute(
      'tc-tbl-8',
      { path: 'orders.xlsx', mode: 'tables' },
      undefined,
      undefined,
      ctx
    )
    expect(readAfterConv.content[0]!.text).toContain('No tables')

    const readF1 = await readTool.execute(
      'tc-tbl-9',
      { path: 'orders.xlsx', mode: 'cells', range: 'F1:F1', includeFormulas: true },
      undefined,
      undefined,
      ctx
    )
    expect(readF1.content[0]!.text).toContain('=SUM(D2:D3)')

    // 6. Create & deleteTable with clearCells: true
    const delRes = await editTool.execute(
      'tc-tbl-10',
      {
        path: 'orders.xlsx',
        operations: [
          { op: 'createTable', range: 'A1:B2', name: 'TmpTbl' },
          { op: 'deleteTable', table: 'TmpTbl', clearCells: true }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(delRes.isError).toBeUndefined()
    const readA1 = await readTool.execute(
      'tc-tbl-11',
      { path: 'orders.xlsx', mode: 'cells', range: 'A1:B2' },
      undefined,
      undefined,
      ctx
    )
    expect(readA1.content[0]!.text).not.toContain('Apple')
  })
})
