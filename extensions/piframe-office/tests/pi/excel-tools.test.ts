import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createExcelEditTool,
  createExcelOpenSheetTool,
  createExcelReadTool
} from '../../src/pi/excel-tools'
import { writeFileSync } from 'node:fs'
import { writeXlsxBuffer } from '../../src/main/project/office/spreadsheet-io'
import {
  clearLiveSpreadsheetViewForTests,
  resolveSpreadsheetSaveRequest,
  setLiveSpreadsheetView,
  setSpreadsheetDirty,
  SPREADSHEET_REQUEST_SAVE_EVENT,
  SPREADSHEET_SELECT_SHEET_EVENT,
  trackSpreadsheetWrite
} from '../../src/shared/spreadsheet-view-state'
import type { SpreadsheetSaveRequestPayload } from '../../src/shared/types'

describe('Excel Pi tools (excel_read & excel_edit)', () => {
  let tempDir: string
  const readTool = createExcelReadTool()
  const editTool = createExcelEditTool()
  const openSheetTool = createExcelOpenSheetTool()

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-excel-tools-')))
    clearLiveSpreadsheetViewForTests()
    delete (globalThis as { __PIFRAME__?: unknown }).__PIFRAME__
  })

  afterEach(() => {
    clearLiveSpreadsheetViewForTests()
    delete (globalThis as { __PIFRAME__?: unknown }).__PIFRAME__
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('creates a new .xlsx workbook transactionally with ranges, fillRange formulas, styles, merges, AutoFilter, and reads it with A1 grid headers', async () => {
    const ctx = { cwd: tempDir }

    const createRes = await editTool.execute(
      'tc-1',
      {
        path: 'reports/sales.xlsx',
        createIfMissing: true,
        operations: [
          { op: 'renameSheet', sheet: 0, newName: 'Q1 Sales' },
          {
            op: 'setRange',
            startCell: 'A1',
            values: [
              ['Item', 'Category', 'Qty', 'Price', 'Total'],
              ['Apples', 'Fruit', 10, 2.5, '=C2*D2'],
              ['Bread', 'Bakery', 4, 3.0, null],
              ['Apricot', 'Fruit', 6, 4.0, null]
            ]
          },
          { op: 'fillRange', sourceRange: 'E2', targetRange: 'E3:E4' },
          {
            op: 'appendRows',
            rows: [['Total', '', '=SUM(C2:C4)', '', '=SUM(E2:E4)']]
          },
          {
            op: 'styleRange',
            range: 'A1:E1',
            style: { bold: true, fill: '#172a46', color: '#ffffff', align: 'center' }
          },
          {
            op: 'styleRange',
            range: 'D2:E5',
            style: { numFmt: '$#,##0.00' }
          },
          { op: 'setColWidths', autoFit: true },
          { op: 'setAutoFilter', action: 'enable', range: 'A1:E4' },
          {
            op: 'setAutoFilter',
            action: 'setColumn',
            col: 'B',
            filter: { kind: 'values', values: ['Fruit'] }
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )

    expect(createRes.isError).toBeUndefined()
    expect(existsSync(path.join(tempDir, 'reports/sales.xlsx'))).toBe(true)
    const createText = createRes.content[0]!.text
    expect(createText).toContain('Created')
    expect(createText).toContain('Q1 Sales!E2')
    expect(createText).toContain('$25.00')
    expect(createText).toContain('Q1 Sales!E5')
    expect(createText).toContain('$61.00')
    expect(createRes.details.formulaErrorCount).toBe(0)

    // Read back with table mode (default skips filtered-out Bread row 3)
    const tableRes = await readTool.execute(
      'tc-2',
      { path: 'reports/sales.xlsx' },
      undefined,
      undefined,
      ctx
    )
    expect(tableRes.isError).toBeUndefined()
    const tableText = tableRes.content[0]!.text
    expect(tableText).toContain('| Row | A | B | C | D | E |')
    expect(tableText).toContain('| 1 | Item | Category | Qty | Price | Total |')
    expect(tableText).toContain('| 2 | Apples | Fruit | 10 | $2.50 | $25.00 |')
    expect(tableText).not.toContain('Bread')
    expect(tableText).toContain('| 4 | Apricot | Fruit | 6 | $4.00 | $24.00 |')
    expect(tableText).toContain('1 hidden/filtered row omitted')
    expect(tableText).toContain('`=C4*D4`')

    // Read with includeHiddenRows: true shows Bread marked [hidden]
    const hiddenRes = await readTool.execute(
      'tc-3',
      { path: 'reports/sales.xlsx', includeHiddenRows: true },
      undefined,
      undefined,
      ctx
    )
    expect(hiddenRes.content[0]!.text).toContain('| 3 [hidden] | Bread | Bakery |')

    // Read in cells mode with styles
    const cellsRes = await readTool.execute(
      'tc-4',
      { path: 'reports/sales.xlsx', mode: 'cells', range: 'A1:E2', includeStyles: true },
      undefined,
      undefined,
      ctx
    )
    expect(cellsRes.content[0]!.text).toContain('"bold": true')
    expect(cellsRes.content[0]!.text).toContain('"=C2*D2"')

    // Cross-sheet search
    const searchRes = await readTool.execute(
      'tc-5',
      { path: 'reports/sales.xlsx', search: 'apricot' },
      undefined,
      undefined,
      ctx
    )
    expect(searchRes.content[0]!.text).toContain('Q1 Sales!A4')
    expect(searchRes.details.matchCount).toBe(1)
  })

  it('supports dryRun, transactional rollback on invalid op, expectedHash conflict check, formula error detection, and path traversal guard', async () => {
    const ctx = { cwd: tempDir }

    // Seed workbook
    const seed = await editTool.execute(
      'seed',
      {
        path: 'budget.xlsx',
        createIfMissing: true,
        operations: [
          {
            op: 'setRange',
            startCell: 'A1',
            values: [
              ['Name', 'Val'],
              ['Alpha', 100],
              ['Beta', 0]
            ]
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    const hashV1 = String(seed.details.hash)

    // 1. Dry run reports formula error (#DIV/0!) without modifying disk
    const dryRes = await editTool.execute(
      'dry',
      {
        path: 'budget.xlsx',
        dryRun: true,
        operations: [{ op: 'setCells', cells: { C2: '=B2/B3' } }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(dryRes.isError).toBeUndefined()
    expect(dryRes.content[0]!.text).toContain('Dry run succeeded')
    expect(dryRes.content[0]!.text).toContain('#DIV/0!')
    expect(dryRes.details.formulaErrorCount).toBe(1)

    const verifyUnchanged = await readTool.execute('chk', { path: 'budget.xlsx' }, undefined, undefined, ctx)
    expect(verifyUnchanged.details.hash).toBe(hashV1)
    expect(verifyUnchanged.content[0]!.text).not.toContain('#DIV/0!')

    // 2. Transactional rollback: op 0 succeeds, op 1 fails -> disk remains untouched
    const failBatch = await editTool.execute(
      'fail',
      {
        path: 'budget.xlsx',
        operations: [
          { op: 'setCells', cells: { B2: 999 } },
          { op: 'deleteSheet', sheet: 'NonExistentSheet' }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(failBatch.isError).toBe(true)
    expect(failBatch.content[0]!.text).toContain('NonExistentSheet')

    const afterFail = await readTool.execute('chk2', { path: 'budget.xlsx' }, undefined, undefined, ctx)
    expect(afterFail.details.hash).toBe(hashV1)
    expect(afterFail.content[0]!.text).toContain('| 2 | Alpha | 100 |')

    // 3. Stale expectedHash rejected
    const conflictRes = await editTool.execute(
      'conflict',
      {
        path: 'budget.xlsx',
        expectedHash: '0000000000000000',
        operations: [{ op: 'setCells', cells: { B2: 500 } }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(conflictRes.isError).toBe(true)
    expect(conflictRes.content[0]!.text).toContain('Conflict')

    // 4. Path escape rejected
    const escapeRes = await readTool.execute(
      'escape',
      { path: '../outside.xlsx' },
      undefined,
      undefined,
      ctx
    )
    expect(escapeRes.isError).toBe(true)
  })

  it('supports structural operations (insert/delete rows & cols, merges, multi-sheet ops, sort)', async () => {
    const ctx = { cwd: tempDir }

    await editTool.execute(
      'struct-1',
      {
        path: 'multi.xlsx',
        createIfMissing: true,
        operations: [
          {
            op: 'setRange',
            startCell: 'A1',
            values: [
              ['Item', 'Score'],
              ['Charlie', 10],
              ['Alpha', 30],
              ['Bravo', 20]
            ]
          },
          { op: 'sort', col: 'B', direction: 'desc', range: 'A1:B4', hasHeader: true },
          { op: 'insertRows', atRow: 2, count: 1 },
          { op: 'setCells', cells: { A2: 'TopPick', B2: 99 } },
          { op: 'addSheet', name: 'Summary', activate: true },
          { op: 'setCells', cells: { A1: 'Best Score', B1: '=MAX(Sheet1!B2:B5)' } },
          { op: 'mergeCells', range: 'A3:B3' }
        ]
      },
      undefined,
      undefined,
      ctx
    )

    const overview = await readTool.execute(
      'ov',
      { path: 'multi.xlsx', mode: 'overview' },
      undefined,
      undefined,
      ctx
    )
    expect(overview.content[0]!.text).toContain('Sheet1')
    expect(overview.content[0]!.text).toContain('Summary')
    expect(overview.content[0]!.text).toContain('A3:B3')

    const summary = await readTool.execute(
      'sum',
      { path: 'multi.xlsx', sheet: 'Summary' },
      undefined,
      undefined,
      ctx
    )
    expect(summary.content[0]!.text).toContain('| 1 | Best Score | 99 |')

    const sheet1 = await readTool.execute(
      's1',
      { path: 'multi.xlsx', sheet: 'Sheet1' },
      undefined,
      undefined,
      ctx
    )
    expect(sheet1.content[0]!.text).toContain('| 2 | TopPick | 99 |')
    expect(sheet1.content[0]!.text).toContain('| 3 | Alpha | 30 |')
  })

  it('flushes formula recalculation before sort, setAutoFilter, and autoFit inside a single excel_edit batch', async () => {
    const ctx = { cwd: tempDir }

    const res = await editTool.execute(
      'flush-1',
      {
        path: 'computed-sort.xlsx',
        createIfMissing: true,
        operations: [
          {
            op: 'setRange',
            startCell: 'A1',
            values: [
              ['Item', 'Qty', 'Unit', 'Total', 'Tier'],
              ['Alpha', 2, 10, '=B2*C2', '=IF(D2>=50,"High","Low")'],
              ['Beta', 5, 20, '=B3*C3', '=IF(D3>=50,"High","Low")'],
              ['Gamma', 3, 25, '=B4*C4', '=IF(D4>=50,"High","Low")']
            ]
          },
          { op: 'setAutoFilter', action: 'enable', range: 'A1:E4' },
          { op: 'sort', col: 'D', direction: 'desc' },
          { op: 'setColWidths', autoFit: true },
          {
            op: 'setAutoFilter',
            action: 'setColumn',
            col: 'E',
            filter: { kind: 'values', values: ['High'] }
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )

    expect(res.isError).toBeUndefined()
    const read = await readTool.execute(
      'flush-read',
      { path: 'computed-sort.xlsx' },
      undefined,
      undefined,
      ctx
    )
    const text = read.content[0]!.text
    // Sorted desc by computed Total: Beta (100), Gamma (75); Alpha (20, "Low") filtered out.
    expect(text).toContain('| 2 | Beta | 5 | 20 | 100 | High |')
    expect(text).toContain('| 3 | Gamma | 3 | 25 | 75 | High |')
    expect(text).not.toContain('Alpha')
    expect(text).toContain('1 hidden/filtered row omitted')
  })

  it('batches large multi-sheet setRange, appendRows, and multi-row shifts without O(N^2) recalculation blowup', async () => {
    const ctx = { cwd: tempDir }
    const rowCount = 250
    const header = ['RowId', 'Account', 'Desc', 'Flow', 'Category', 'Amount', 'Bucket', 'Spend', 'Currency', 'Tag']
    const dataRows = Array.from({ length: rowCount }, (_, i) => {
      const r = i + 2
      const isExpense = i % 3 !== 0
      const cat = i % 2 === 0 ? 'Groceries' : 'Software'
      const amt = isExpense ? -((i % 50) + 1) : 100
      return [
        i + 1,
        'Main',
        `Tx ${i + 1}`,
        isExpense ? 'Expense' : 'Income',
        cat,
        amt,
        `=IF(D${r}<>"Expense","",IF(E${r}="Groceries","Green","Yellow"))`,
        `=IF(D${r}="Expense",ROUND(MAX(0,-F${r}),2),"")`,
        'EUR',
        `tag-${i % 10}`
      ]
    })

    const appendCount = 50
    const extraRows = Array.from({ length: appendCount }, (_, i) => {
      const r = rowCount + 2 + i
      return [
        rowCount + i + 1,
        'Main',
        `Extra ${i + 1}`,
        'Expense',
        'Groceries',
        -10,
        `=IF(D${r}<>"Expense","",IF(E${r}="Groceries","Green","Yellow"))`,
        `=IF(D${r}="Expense",ROUND(MAX(0,-F${r}),2),"")`,
        'EUR',
        'extra'
      ]
    })

    const startMs = performance.now()
    const res = await editTool.execute(
      'perf-1',
      {
        path: 'large-ledger.xlsx',
        createIfMissing: true,
        operations: [
          { op: 'renameSheet', sheet: 0, newName: 'Transactions' },
          { op: 'setRange', sheet: 'Transactions', startCell: 'A1', values: [header, ...dataRows] },
          { op: 'appendRows', sheet: 'Transactions', rows: extraRows },
          { op: 'insertRows', sheet: 'Transactions', atRow: 2, count: 5 },
          { op: 'deleteRows', sheet: 'Transactions', atRow: 2, count: 5 },
          { op: 'addSheet', name: 'Summary', activate: false },
          {
            op: 'setRange',
            sheet: 'Summary',
            startCell: 'A1',
            values: [
              ['Metric', 'Value'],
              ['Green Spend', '=SUMIFS(Transactions!$H$2:$H$301,Transactions!$G$2:$G$301,"Green")'],
              ['Yellow Spend', '=SUMIFS(Transactions!$H$2:$H$301,Transactions!$G$2:$G$301,"Yellow")'],
              ['Expense Count', '=COUNTIF(Transactions!$D$2:$D$301,"Expense")']
            ]
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    const elapsedMs = performance.now() - startMs

    expect(res.isError).toBeUndefined()
    expect(res.details.formulaErrorCount).toBe(0)
    // With 3,000+ cells & 600+ formulas, batched execution + write must stay well under 1s (not O(N^2)).
    expect(elapsedMs).toBeLessThan(1000)

    // Verify expected summary totals match independent computation.
    let expectedGreen = 0
    let expectedYellow = 0
    let expectedCount = 0
    for (let i = 0; i < rowCount; i++) {
      if (i % 3 !== 0) {
        expectedCount++
        const spend = (i % 50) + 1
        if (i % 2 === 0) expectedGreen += spend
        else expectedYellow += spend
      }
    }
    expectedGreen += appendCount * 10
    expectedCount += appendCount

    const summary = await readTool.execute(
      'perf-read',
      { path: 'large-ledger.xlsx', sheet: 'Summary' },
      undefined,
      undefined,
      ctx
    )
    const summaryText = summary.content[0]!.text
    expect(summaryText).toContain(`| 2 | Green Spend | ${expectedGreen} |`)
    expect(summaryText).toContain(`| 3 | Yellow Spend | ${expectedYellow} |`)
    expect(summaryText).toContain(`| 4 | Expense Count | ${expectedCount} |`)
  })

  it('reports and defaults to the live UI-open sheet in excel_read, and switches sheets via excel_open_sheet and setActiveSheet', async () => {
    const ctx = { cwd: tempDir, ui: { piframe: { sessionId: 'sess-1' } } }

    await editTool.execute(
      'seed-sheets',
      {
        path: 'reports/tracker.xlsx',
        createIfMissing: true,
        operations: [
          { op: 'renameSheet', sheet: 0, newName: 'Transactions' },
          { op: 'setCells', sheet: 'Transactions', cells: { A1: 'TxHeader' } },
          { op: 'addSheet', name: 'Monthly', activate: false },
          { op: 'setCells', sheet: 'Monthly', cells: { A1: 'MonthlyHeader' } },
          { op: 'addSheet', name: 'Forecast', activate: false },
          { op: 'setCells', sheet: 'Forecast', cells: { A1: 'ForecastHeader' } }
        ]
      },
      undefined,
      undefined,
      ctx
    )

    // Disk activeSheetIndex is 0 (Transactions), while the user is viewing Forecast in UI.
    setLiveSpreadsheetView(tempDir, 'reports/tracker.xlsx', {
      sheetIndex: 2,
      sheetName: 'Forecast',
      source: 'user'
    })

    const readRes = await readTool.execute(
      'read-ui-active',
      { path: 'reports/tracker.xlsx' },
      undefined,
      undefined,
      ctx
    )
    expect(readRes.isError).toBeUndefined()
    const readText = readRes.content[0]!.text
    expect(readText).toContain('Currently open sheet in UI:')
    expect(readText).toContain('Forecast')
    expect(readText).toContain('(currently open in UI)')
    expect(readText).toContain('### Sheet: Forecast')
    expect(readText).toContain('ForecastHeader')
    expect(readRes.details.uiActiveSheet).toEqual({ index: 2, name: 'Forecast' })

    // Outside piframe host, excel_open_sheet returns a clear unavailability error.
    const noHostRes = await openSheetTool.execute(
      'open-no-host',
      { path: 'reports/tracker.xlsx', sheet: 'Monthly' },
      undefined,
      undefined,
      ctx
    )
    expect(noHostRes.isError).toBe(true)
    expect(noHostRes.content[0]!.text).toContain('piframe')

    // With piframe host bridge installed, excel_open_sheet opens the file and emits selectSheet.
    const openFile = vi.fn(async () => ({
      ok: true,
      state: { path: 'reports/tracker.xlsx', kind: 'file' as const }
    }))
    const emit = vi.fn()
    ;(globalThis as { __PIFRAME__?: unknown }).__PIFRAME__ = {
      apiVersion: 2,
      getProjectPath: () => tempDir,
      navigation: { openFile },
      emit
    }

    const openRes = await openSheetTool.execute(
      'open-monthly',
      { path: 'reports/tracker.xlsx', sheet: 'Monthly' },
      undefined,
      undefined,
      ctx
    )
    expect(openRes.isError).toBeUndefined()
    expect(openFile).toHaveBeenCalledWith('reports/tracker.xlsx', { sessionId: 'sess-1' })
    expect(emit).toHaveBeenCalledWith('piframe-office', SPREADSHEET_SELECT_SHEET_EVENT, {
      relPath: 'reports/tracker.xlsx',
      sheetIndex: 1,
      sheetName: 'Monthly'
    })
    expect(openRes.details).toMatchObject({
      path: 'reports/tracker.xlsx',
      sheetIndex: 1,
      sheetName: 'Monthly'
    })

    // Subsequent excel_read without sheet now defaults to Monthly.
    const readAfterOpen = await readTool.execute(
      'read-after-open',
      { path: 'reports/tracker.xlsx' },
      undefined,
      undefined,
      ctx
    )
    expect(readAfterOpen.content[0]!.text).toContain('### Sheet: Monthly')

    // Invalid sheet name fails without calling openFile/emit.
    openFile.mockClear()
    emit.mockClear()
    const badSheet = await openSheetTool.execute(
      'open-bad',
      { path: 'reports/tracker.xlsx', sheet: 'NonExistent' },
      undefined,
      undefined,
      ctx
    )
    expect(badSheet.isError).toBe(true)
    expect(openFile).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()

    // excel_edit setActiveSheet also emits selectSheet and updates live view state.
    const setActiveRes = await editTool.execute(
      'edit-set-active',
      {
        path: 'reports/tracker.xlsx',
        operations: [{ op: 'setActiveSheet', sheet: 'Transactions' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(setActiveRes.isError).toBeUndefined()
    expect(emit).toHaveBeenCalledWith('piframe-office', SPREADSHEET_SELECT_SHEET_EVENT, {
      relPath: 'reports/tracker.xlsx',
      sheetIndex: 0,
      sheetName: 'Transactions'
    })
  })

  it('supports setDataValidation, clearDataValidation, excel_read validation modes, warnings, and strictValidation', async () => {
    const ctx = { cwd: tempDir }

    // 1. Create workbook with Lists sheet + 4 validation rules
    const setupRes = await editTool.execute(
      'dv-1',
      {
        path: 'reports/validated.xlsx',
        createIfMissing: true,
        operations: [
          { op: 'renameSheet', sheet: 0, newName: 'Tasks' },
          { op: 'addSheet', name: 'Lists', activate: false },
          {
            op: 'setRange',
            sheet: 'Lists',
            startCell: 'A1',
            values: [['Alice'], ['Bob'], ['Charlie']]
          },
          {
            op: 'setRange',
            sheet: 'Tasks',
            startCell: 'A1',
            values: [
              ['Priority', 'Owner', 'Score', 'Code', 'Status'],
              ['High', 'Alice', 50, 'OK', 'Open']
            ]
          },
          {
            op: 'setDataValidation',
            sheet: 'Tasks',
            range: 'A2:A20',
            type: 'list',
            values: ['Low', 'Medium', 'High'],
            allowBlank: false,
            showDropDown: true,
            showInputMessage: true,
            promptTitle: 'Priority',
            prompt: 'Select Low, Medium, or High'
          },
          {
            op: 'setDataValidation',
            sheet: 'Tasks',
            range: 'B2:B20',
            type: 'list',
            formula1: '=Lists!$A$1:$A$3'
          },
          {
            op: 'setDataValidation',
            sheet: 'Tasks',
            range: 'C2:C20',
            type: 'whole',
            operator: 'between',
            formula1: '1',
            formula2: '100'
          },
          {
            op: 'setDataValidation',
            sheet: 'Tasks',
            range: 'D2:D20',
            type: 'custom',
            formula1: '=LEN(D2)<=5'
          },
          {
            op: 'setDataValidation',
            sheet: 'Tasks',
            range: 'E2:E20',
            type: 'list',
            formula1: '=StatusList'
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(setupRes.isError).toBeUndefined()
    expect(setupRes.content[0]!.text).toContain('5 validations')

    // 2. Rejects values containing commas with clear guidance
    const commaRes = await editTool.execute(
      'dv-comma',
      {
        path: 'reports/validated.xlsx',
        operations: [
          {
            op: 'setDataValidation',
            sheet: 'Tasks',
            range: 'A2:A5',
            type: 'list',
            values: ['One,Two', 'Three']
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(commaRes.isError).toBe(true)
    expect(commaRes.content[0]!.text.toLowerCase()).toContain('comma')

    // 3. excel_read overview, table, cells, validations modes
    const overviewRes = await readTool.execute(
      'dv-read-ov',
      { path: 'reports/validated.xlsx', mode: 'overview' },
      undefined,
      undefined,
      ctx
    )
    expect(overviewRes.content[0]!.text).toContain('5 validations')

    const tableRes = await readTool.execute(
      'dv-read-tbl',
      { path: 'reports/validated.xlsx', mode: 'table', sheet: 'Tasks' },
      undefined,
      undefined,
      ctx
    )
    expect(tableRes.content[0]!.text).toContain('### Data Validations')
    expect(tableRes.content[0]!.text).toContain('Low, Medium, High')
    expect(tableRes.content[0]!.text).toContain('Alice, Bob, Charlie')

    const cellsRes = await readTool.execute(
      'dv-read-cells',
      { path: 'reports/validated.xlsx', mode: 'cells', sheet: 'Tasks' },
      undefined,
      undefined,
      ctx
    )
    const cellsText = cellsRes.content[0]!.text
    // First JSON block stays a flat A1 cell map
    const jsonBlocks = [...cellsText.matchAll(/```json\n([\s\S]*?)\n```/g)]
    expect(jsonBlocks.length).toBe(2)
    const firstJson = JSON.parse(jsonBlocks[0]![1]!)
    expect(firstJson.A2).toBeDefined()
    expect(firstJson.dataValidations).toBeUndefined()
    expect(cellsText).toContain('### Data Validations')
    const secondJson = JSON.parse(jsonBlocks[1]![1]!)
    expect(Array.isArray(secondJson)).toBe(true)
    expect(secondJson.length).toBe(5)

    // 4. Non-blocking warning on invalid write (default strictValidation: false)
    const warnRes = await editTool.execute(
      'dv-warn',
      {
        path: 'reports/validated.xlsx',
        operations: [{ op: 'setCells', sheet: 'Tasks', cells: { C2: 999 } }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(warnRes.isError).toBeUndefined()
    expect(warnRes.content[0]!.text).toContain('Validation warnings')
    expect(warnRes.content[0]!.text).toContain('Tasks!C2')

    const valModeRes = await readTool.execute(
      'dv-read-vals',
      { path: 'reports/validated.xlsx', mode: 'validations', sheet: 'Tasks' },
      undefined,
      undefined,
      ctx
    )
    expect(valModeRes.isError).toBeUndefined()
    expect(valModeRes.content[0]!.text).toContain('Alice')
    expect(valModeRes.content[0]!.text).toContain('C2')

    // 5. strictValidation: true
    // 5a. Pre-existing invalid C2 does NOT block valid write to B2
    const strictOk = await editTool.execute(
      'dv-strict-ok',
      {
        path: 'reports/validated.xlsx',
        strictValidation: true,
        operations: [{ op: 'setCells', sheet: 'Tasks', cells: { B2: 'Bob' } }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(strictOk.isError).toBeUndefined()

    // 5b. Fail-open on #NAME? rule source (=StatusList in E2) succeeds, while candidate =NO_SUCH_FN() in C3 fails (Review Focus #5)
    const strictNamedOk = await editTool.execute(
      'dv-strict-named',
      {
        path: 'reports/validated.xlsx',
        strictValidation: true,
        operations: [{ op: 'setCells', sheet: 'Tasks', cells: { E2: 'Anything' } }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(strictNamedOk.isError).toBeUndefined()

    const strictBadFn = await editTool.execute(
      'dv-strict-badfn',
      {
        path: 'reports/validated.xlsx',
        strictValidation: true,
        operations: [{ op: 'setCells', sheet: 'Tasks', cells: { C3: '=NO_SUCH_FN()' } }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(strictBadFn.isError).toBe(true)

    // 5c. Explicit blank written to allowBlank: false cell (A2) aborts under strictValidation
    const strictBlank = await editTool.execute(
      'dv-strict-blank',
      {
        path: 'reports/validated.xlsx',
        strictValidation: true,
        operations: [{ op: 'setCells', sheet: 'Tasks', cells: { A2: '' } }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(strictBlank.isError).toBe(true)

    // 5d. Interleaved setCells + insertRows tracks shifted coordinates accurately
    const strictShifted = await editTool.execute(
      'dv-strict-shift',
      {
        path: 'reports/validated.xlsx',
        strictValidation: true,
        operations: [
          { op: 'setCells', sheet: 'Tasks', cells: { C3: 500 } },
          { op: 'insertRows', sheet: 'Tasks', atRow: 2, count: 1 }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(strictShifted.isError).toBe(true)
    expect(strictShifted.content[0]!.text).toContain('C4')

    // 6. clearDataValidation (partial and full sheet)
    const clearPartial = await editTool.execute(
      'dv-clear-partial',
      {
        path: 'reports/validated.xlsx',
        operations: [{ op: 'clearDataValidation', sheet: 'Tasks', range: 'C2:C20' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(clearPartial.isError).toBeUndefined()
    expect(clearPartial.content[0]!.text).toContain('4 validations')

    const clearAll = await editTool.execute(
      'dv-clear-all',
      {
        path: 'reports/validated.xlsx',
        operations: [{ op: 'clearDataValidation', sheet: 'Tasks' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(clearAll.isError).toBeUndefined()
    expect(clearAll.content[0]!.text).not.toContain('validation')
  })

  it('supports setFreezePane, hideCols/unhideCols, hideRows/unhideRows, and excel_read includeHiddenCols', async () => {
    const ctx = { cwd: tempDir }

    const createRes = await editTool.execute(
      'fh-1',
      {
        path: 'reports/freeze.xlsx',
        createIfMissing: true,
        operations: [
          {
            op: 'setRange',
            startCell: 'A1',
            values: [
              ['Name', 'Secret', 'Dept', 'Helper1', 'Helper2', 'Total'],
              ['Alice', 'S1', 'Eng', 'H1', 'H2', 100],
              ['HiddenRow', 'S2', 'Ops', 'H3', 'H4', 200]
            ]
          },
          { op: 'setFreezePane', rows: 1, cols: 2 },
          { op: 'hideCols', cols: ['B', 'D:E'] },
          { op: 'hideRows', rows: [3] }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(createRes.isError).toBeUndefined()

    const overview = await readTool.execute(
      'fh-ov',
      { path: 'reports/freeze.xlsx', mode: 'overview' },
      undefined,
      undefined,
      ctx
    )
    expect(overview.content[0]!.text).toContain('frozen 1 row × 2 cols')
    expect(overview.content[0]!.text).toContain('3 hidden cols')
    expect(overview.content[0]!.text).toContain('1 hidden row')

    // Default table omits hidden cols B, D, E and hidden row 3
    const tableDefault = await readTool.execute(
      'fh-tbl-default',
      { path: 'reports/freeze.xlsx', mode: 'table' },
      undefined,
      undefined,
      ctx
    )
    const tblText = tableDefault.content[0]!.text
    expect(tblText).toContain('| Row | A | C | F |')
    expect(tblText).not.toContain('Secret')
    expect(tblText).not.toContain('Helper1')
    expect(tblText).toContain('3 hidden columns omitted')

    // includeHiddenCols: true reveals hidden cols with [hidden] header marker
    const tableAllCols = await readTool.execute(
      'fh-tbl-all',
      { path: 'reports/freeze.xlsx', mode: 'table', includeHiddenCols: true },
      undefined,
      undefined,
      ctx
    )
    expect(tableAllCols.content[0]!.text).toContain('B [hidden]')
    expect(tableAllCols.content[0]!.text).toContain('Secret')

    // cells & search respect includeHiddenCols
    const cellsDefault = await readTool.execute(
      'fh-cells-def',
      { path: 'reports/freeze.xlsx', mode: 'cells' },
      undefined,
      undefined,
      ctx
    )
    expect(cellsDefault.content[0]!.text).not.toContain('"B2"')

    const cellsInc = await readTool.execute(
      'fh-cells-inc',
      { path: 'reports/freeze.xlsx', mode: 'cells', includeHiddenCols: true },
      undefined,
      undefined,
      ctx
    )
    expect(cellsInc.content[0]!.text).toContain('"B2"')

    const searchDefault = await readTool.execute(
      'fh-search-def',
      { path: 'reports/freeze.xlsx', search: 'Secret' },
      undefined,
      undefined,
      ctx
    )
    expect(searchDefault.content[0]!.text).toContain('No matching cells found')

    const searchInc = await readTool.execute(
      'fh-search-inc',
      { path: 'reports/freeze.xlsx', search: 'Secret', includeHiddenCols: true },
      undefined,
      undefined,
      ctx
    )
    expect(searchInc.content[0]!.text).toContain('B1')

    // Partial unhideCols, then full unhideCols + unhideRows + unfreeze
    const partialUnhide = await editTool.execute(
      'fh-unhide-1',
      {
        path: 'reports/freeze.xlsx',
        operations: [{ op: 'unhideCols', cols: ['B'] }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(partialUnhide.content[0]!.text).toContain('2 hidden cols')

    const clearAllRes = await editTool.execute(
      'fh-unhide-2',
      {
        path: 'reports/freeze.xlsx',
        operations: [
          { op: 'unhideCols' },
          { op: 'unhideRows' },
          { op: 'setFreezePane', rows: 0, cols: 0 }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(clearAllRes.isError).toBeUndefined()
    expect(clearAllRes.content[0]!.text).not.toContain('frozen')
    expect(clearAllRes.content[0]!.text).not.toContain('hidden col')
    expect(clearAllRes.content[0]!.text).not.toContain('hidden row')
  })

  it('exposes valid rows JSON schema for setFreezePane/hideRows/unhideRows and rejects hiding all cols or rows', async () => {
    // Finding #1: rows schema must allow integer (setFreezePane), 1-based row/range array (hideRows/unhideRows), and 2D array (appendRows)
    const opProps = (
      editTool.parameters as {
        properties: { operations: { items: { properties: Record<string, Record<string, unknown>> } } }
      }
    ).properties.operations.items.properties
    const rowsSchema = opProps.rows as { anyOf?: Array<Record<string, unknown>> }
    expect(Array.isArray(rowsSchema.anyOf)).toBe(true)
    expect(rowsSchema.anyOf?.some((s) => s.type === 'integer')).toBe(true)
    expect(
      rowsSchema.anyOf?.some(
        (s) =>
          s.type === 'array' &&
          Array.isArray((s.items as { anyOf?: unknown[] } | undefined)?.anyOf)
      )
    ).toBe(true)

    // Finding #8: hiding all columns or all rows returns an explicit error instead of reporting silent success
    const ctx = { cwd: tempDir }
    const created = await editTool.execute(
      'guard-create',
      {
        path: 'reports/guard.xlsx',
        createIfMissing: true,
        operations: [{ op: 'setRange', startCell: 'A1', values: [['Only']] }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(created.isError).toBeUndefined()

    const hideAllCols = await editTool.execute(
      'guard-cols',
      {
        path: 'reports/guard.xlsx',
        operations: [{ op: 'hideCols', cols: ['A:Z'] }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(hideAllCols.isError).toBe(true)
    expect(hideAllCols.content[0]!.text).toContain('cannot hide all columns')

    const hideAllRows = await editTool.execute(
      'guard-rows',
      {
        path: 'reports/guard.xlsx',
        operations: [{ op: 'hideRows', rows: ['1:100'] }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(hideAllRows.isError).toBe(true)
    expect(hideAllRows.content[0]!.text).toContain('cannot hide all rows')
  })

  it('auto-saves dirty spreadsheets before excel_read, excel_edit, and excel_open_sheet, waits for in-flight unmount writes, and blocks when save fails', async () => {
    const ctx = { cwd: tempDir }
    const relPath = 'reports/live-dirty.xlsx'

    // Seed initial file on disk with A1 = "Original"
    const seeded = await editTool.execute(
      'sync-seed',
      {
        path: relPath,
        createIfMissing: true,
        operations: [
          {
            op: 'setRange',
            startCell: 'A1',
            values: [
              ['Original', 'KeepMe'],
              ['Row2', 10]
            ]
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(seeded.isError).toBeUndefined()

    const emitted: Array<{ extId: string; event: string; payload: unknown }> = []
    let onSaveRequest: ((payload: SpreadsheetSaveRequestPayload) => void) | null = null

    ;(globalThis as { __PIFRAME__?: unknown }).__PIFRAME__ = {
      getProjectPath: () => tempDir,
      emit: (extId: string, event: string, payload: unknown) => {
        emitted.push({ extId, event, payload })
        if (event === SPREADSHEET_REQUEST_SAVE_EVENT && onSaveRequest) {
          onSaveRequest(payload as SpreadsheetSaveRequestPayload)
        }
      },
      navigation: {
        openFile: async (p: string) => ({ ok: true, state: { path: p, kind: 'file' as const } })
      }
    }

    // 1. excel_read on dirty spreadsheet triggers save first, then reads newly saved value
    setSpreadsheetDirty(tempDir, relPath, true, 1)
    onSaveRequest = (payload) => {
      void (async () => {
        const buf = await writeXlsxBuffer({
          sheets: [
            {
              name: 'Sheet1',
              cells: {
                A1: { value: 'UserEdited' },
                B1: { value: 'KeepMe' }
              },
              merges: [],
              colWidths: {},
              rowHeights: {},
              rowCount: 10,
              colCount: 5
            }
          ],
          activeSheetIndex: 0
        })
        writeFileSync(path.join(tempDir, relPath), buf)
        setSpreadsheetDirty(tempDir, relPath, false, 1)
        resolveSpreadsheetSaveRequest(payload.requestId, { ok: true })
      })()
    }

    const readAfterAutoSave = await readTool.execute(
      'sync-read-1',
      { path: relPath, mode: 'table' },
      undefined,
      undefined,
      ctx
    )
    expect(readAfterAutoSave.isError).toBeUndefined()
    expect(readAfterAutoSave.content[0]!.text).toContain('UserEdited')
    expect(emitted.some((e) => e.event === SPREADSHEET_REQUEST_SAVE_EVENT)).toBe(true)

    // 2. excel_edit on dirty spreadsheet saves user's unsaved change first, then applies agent edit on top
    setSpreadsheetDirty(tempDir, relPath, true, 2)
    onSaveRequest = (payload) => {
      void (async () => {
        const buf = await writeXlsxBuffer({
          sheets: [
            {
              name: 'Sheet1',
              cells: {
                A1: { value: 'UserLatest' },
                B1: { value: 'KeepMe' }
              },
              merges: [],
              colWidths: {},
              rowHeights: {},
              rowCount: 10,
              colCount: 5
            }
          ],
          activeSheetIndex: 0
        })
        writeFileSync(path.join(tempDir, relPath), buf)
        setSpreadsheetDirty(tempDir, relPath, false, 2)
        resolveSpreadsheetSaveRequest(payload.requestId, { ok: true })
      })()
    }

    const editAfterAutoSave = await editTool.execute(
      'sync-edit-1',
      {
        path: relPath,
        operations: [{ op: 'setRange', startCell: 'C1', values: [['AgentAdded']] }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(editAfterAutoSave.isError).toBeUndefined()
    const verifyMerged = await readTool.execute(
      'sync-read-merged',
      { path: relPath, mode: 'table' },
      undefined,
      undefined,
      ctx
    )
    expect(verifyMerged.content[0]!.text).toContain('UserLatest')
    expect(verifyMerged.content[0]!.text).toContain('AgentAdded')

    // 3. When save fails (e.g. disk conflict), BOTH excel_read and excel_edit block with isError: true (Review Focus #4)
    setSpreadsheetDirty(tempDir, relPath, true, 3)
    onSaveRequest = (payload) => {
      resolveSpreadsheetSaveRequest(payload.requestId, {
        ok: false,
        error: 'External conflict on disk'
      })
    }

    const blockedRead = await readTool.execute(
      'sync-read-blocked',
      { path: relPath, mode: 'table' },
      undefined,
      undefined,
      ctx
    )
    expect(blockedRead.isError).toBe(true)
    expect(blockedRead.content[0]!.text).toContain('External conflict on disk')

    const blockedEdit = await editTool.execute(
      'sync-edit-blocked',
      {
        path: relPath,
        operations: [{ op: 'setRange', startCell: 'A1', values: [['ShouldNotOverwrite']] }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(blockedEdit.isError).toBe(true)
    expect(blockedEdit.content[0]!.text).toContain('External conflict on disk')

    // Also block excel_open_sheet when dirty save fails
    const blockedOpen = await openSheetTool.execute(
      'sync-open-blocked',
      { path: relPath, sheet: 'Sheet1' },
      undefined,
      undefined,
      ctx
    )
    expect(blockedOpen.isError).toBe(true)

    // 4. In-flight unmount write barrier: excel_read waits for active write without emitting requestSave (Review Focus #2)
    setSpreadsheetDirty(tempDir, relPath, false, 4)
    emitted.length = 0
    let releaseUnmountWrite!: () => void
    const unmountPromise = new Promise<void>((resolve) => {
      releaseUnmountWrite = resolve
    }).then(async () => {
      const buf = await writeXlsxBuffer({
        sheets: [
          {
            name: 'Sheet1',
            cells: { A1: { value: 'FromUnmountFlush' } },
            merges: [],
            colWidths: {},
            rowHeights: {},
            rowCount: 10,
            colCount: 5
          }
        ],
        activeSheetIndex: 0
      })
      writeFileSync(path.join(tempDir, relPath), buf)
    })
    trackSpreadsheetWrite(tempDir, relPath, () => unmountPromise)

    const readPending = readTool.execute(
      'sync-read-inflight',
      { path: relPath, mode: 'table' },
      undefined,
      undefined,
      ctx
    )
    releaseUnmountWrite()
    const inflightResult = await readPending
    expect(inflightResult.isError).toBeUndefined()
    expect(inflightResult.content[0]!.text).toContain('FromUnmountFlush')
    expect(emitted).toHaveLength(0)

    // 5. Important #7: excel_edit with dryRun: true while dirty blocks WITHOUT emitting requestSave or touching disk
    setSpreadsheetDirty(tempDir, relPath, true, { mountId: 'm-dry', seq: 1, claimMount: true })
    emitted.length = 0
    const dryRunBlocked = await editTool.execute(
      'sync-dryrun-dirty',
      {
        path: relPath,
        dryRun: true,
        operations: [{ op: 'setRange', startCell: 'A1', values: [['DryRunVal']] }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(dryRunBlocked.isError).toBe(true)
    expect(dryRunBlocked.content[0]!.text).toMatch(/unsaved changes/i)
    expect(emitted).toHaveLength(0)

    // 6. Important #3: unmounted editor with failed/conflicted save fails fast (<200ms, NOT 5s timeout)
    setSpreadsheetDirty(tempDir, relPath, true, {
      mountId: 'm-dry',
      seq: 2,
      unmounted: true,
      error: 'Conflict prevented saving when editor closed'
    })
    const startFastFail = performance.now()
    const fastFailRead = await readTool.execute(
      'sync-fast-fail',
      { path: relPath, mode: 'table' },
      undefined,
      undefined,
      ctx
    )
    expect(performance.now() - startFastFail).toBeLessThan(200)
    expect(fastFailRead.isError).toBe(true)
    expect(fastFailRead.content[0]!.text).toContain('Conflict prevented saving')

    // 7. Important #9: no host bridge while dirty returns isError: true
    delete (globalThis as { __PIFRAME__?: unknown }).__PIFRAME__
    setSpreadsheetDirty(tempDir, relPath, true, { mountId: 'm-nobridge', seq: 1, claimMount: true })
    const noBridgeRead = await readTool.execute(
      'sync-no-bridge',
      { path: relPath, mode: 'table' },
      undefined,
      undefined,
      ctx
    )
    expect(noBridgeRead.isError).toBe(true)
    expect(noBridgeRead.content[0]!.text).toMatch(/cannot be saved automatically/i)
  })

  it('supports rich styling, borderPreset, clearFormatting, schema validation, and includeStyles readback in Pi Excel tools', async () => {
    const opProps = (
      editTool.parameters as {
        properties: {
          operations: {
            items: {
              properties: Record<string, { enum?: string[]; type?: string }>
            }
          }
        }
      }
    ).properties.operations.items.properties

    expect(opProps.op?.enum).toContain('clearFormatting')
    expect(opProps.borderPreset?.enum).toContain('topAndDoubleBottom')
    expect(opProps.borderStyle?.enum).toContain('double')
    expect(opProps.borderColor?.type).toBe('string')

    const ctx = { cwd: tempDir }
    const res = await editTool.execute(
      'rich-style-1',
      {
        path: 'reports/styled.xlsx',
        createIfMissing: true,
        operations: [
          {
            op: 'setRange',
            startCell: 'A1',
            values: [
              ['Item', 'Amount'],
              ['Revenue', 1200],
              ['Total', '=B2']
            ]
          },
          {
            op: 'styleRange',
            range: 'A1:B1',
            style: {
              bold: true,
              strike: true,
              fontSize: 16,
              fontFamily: 'Georgia',
              valign: 'top',
              indent: 2,
              borders: {
                bottom: { style: 'medium', color: '#2563EB' }
              }
            }
          },
          {
            op: 'styleRange',
            range: 'A3:B3',
            borderPreset: 'topAndDoubleBottom',
            borderColor: '#1E40AF'
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(res.isError).toBeUndefined()

    // Read back with includeStyles: true
    const readRes = await readTool.execute(
      'rich-style-read',
      { path: 'reports/styled.xlsx', mode: 'cells', includeStyles: true },
      undefined,
      undefined,
      ctx
    )
    expect(readRes.isError).toBeUndefined()
    const readText = readRes.content[0]!.text
    expect(readText).toContain('"strike": true')
    expect(readText).toContain('"fontSize": 16')
    expect(readText).toContain('"fontFamily": "Georgia"')
    expect(readText).toContain('"valign": "top"')
    expect(readText).toContain('"indent": 2')
    expect(readText).toContain('"style": "double"')
    expect(readText).toContain('#1E40AF')

    // Invalid styling parameters fail transactionally
    const badFont = await editTool.execute(
      'rich-style-bad-font',
      {
        path: 'reports/styled.xlsx',
        operations: [{ op: 'styleRange', range: 'A1', style: { fontSize: 200 } }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(badFont.isError).toBe(true)

    const badValign = await editTool.execute(
      'rich-style-bad-valign',
      {
        path: 'reports/styled.xlsx',
        operations: [{ op: 'styleRange', range: 'A1', style: { valign: 'diagonal' } }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(badValign.isError).toBe(true)

    const badPreset = await editTool.execute(
      'rich-style-bad-preset',
      {
        path: 'reports/styled.xlsx',
        operations: [{ op: 'styleRange', range: 'A1', borderPreset: 'zigzag' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(badPreset.isError).toBe(true)

    const badBorderColor = await editTool.execute(
      'rich-style-bad-border-color',
      {
        path: 'reports/styled.xlsx',
        operations: [{ op: 'styleRange', range: 'A1', borderPreset: 'outer', borderColor: 'navy' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(badBorderColor.isError).toBe(true)

    const badSideColor = await editTool.execute(
      'rich-style-bad-side-color',
      {
        path: 'reports/styled.xlsx',
        operations: [
          { op: 'styleRange', range: 'A1', style: { borders: { top: { style: 'thin', color: '#12345' } } } }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(badSideColor.isError).toBe(true)

    // clearFormatting strips styles & borders while keeping values and formulas
    const clearRes = await editTool.execute(
      'rich-style-clear',
      {
        path: 'reports/styled.xlsx',
        operations: [{ op: 'clearFormatting', range: 'A1:B3' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(clearRes.isError).toBeUndefined()

    const afterClear = await readTool.execute(
      'rich-style-after-clear',
      { path: 'reports/styled.xlsx', mode: 'cells', includeStyles: true },
      undefined,
      undefined,
      ctx
    )
    expect(afterClear.content[0]!.text).toContain('Total')
    expect(afterClear.content[0]!.text).toContain('=B2')
    expect(afterClear.content[0]!.text).not.toContain('"strike"')
    expect(afterClear.content[0]!.text).not.toContain('"borders"')
  })

  it('supports conditional formatting in excel_edit (add/update/delete/clear) and excel_read (mode: conditionalFormats & overview)', async () => {
    const ctx = { cwd: tempDir }

    // 1. Create workbook with multiple CF rule types
    const createRes = await editTool.execute(
      'cf-create',
      {
        path: 'reports/cf.xlsx',
        createIfMissing: true,
        operations: [
          {
            op: 'setRange',
            startCell: 'A1',
            values: [
              ['Item', 'Score', 'Status'],
              ['Alpha', 95, 'Done'],
              ['Beta', 40, 'Late'],
              ['Gamma', 75, 'Open']
            ]
          },
          {
            op: 'addConditionalFormat',
            range: 'B2:B4',
            type: 'cellIs',
            operator: 'greaterThan',
            formula1: '80',
            stopIfTrue: true,
            style: { bold: true, fill: '#dcfce7', color: '#166534' }
          },
          {
            op: 'addConditionalFormat',
            range: 'A2:C4',
            type: 'expression',
            formula1: '=$C2="Late"',
            priority: 2,
            style: { fill: '#FEE2E2', color: '#991B1B' }
          },
          {
            op: 'addConditionalFormat',
            range: 'B2:B4',
            type: 'colorScale',
            priority: 3,
            colorScale: [
              { type: 'min', color: '#F8696B' },
              { type: 'max', color: '#63BE7B' }
            ]
          },
          {
            op: 'addConditionalFormat',
            range: 'B2:B4',
            type: 'dataBar',
            priority: 4,
            dataBar: { color: '#2563EB', showValue: true }
          },
          {
            op: 'addConditionalFormat',
            range: 'B2:B4',
            type: 'iconSet',
            priority: 5,
            iconSet: {
              name: '3TrafficLights1',
              thresholds: [
                { type: 'percent', value: '33' },
                { type: 'percent', value: '67' }
              ]
            }
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(createRes.isError).toBeUndefined()

    // 2. Overview reports rule count
    const overview = await readTool.execute(
      'cf-overview',
      { path: 'reports/cf.xlsx', mode: 'overview' },
      undefined,
      undefined,
      ctx
    )
    expect(overview.content[0]!.text).toContain('5 conditional formats')

    // 3. mode: 'conditionalFormats' returns full details
    const cfRead = await readTool.execute(
      'cf-read',
      { path: 'reports/cf.xlsx', mode: 'conditionalFormats' },
      undefined,
      undefined,
      ctx
    )
    expect(cfRead.isError).toBeUndefined()
    const cfText = cfRead.content[0]!.text
    expect(cfText).toContain('cf-1')
    expect(cfText).toContain('cellIs')
    expect(cfText).toContain('#DCFCE7')
    expect(cfText).toContain('=$C2="Late"')
    expect(cfText).toContain('colorScale')
    expect(cfText).toContain('dataBar')
    expect(cfText).toContain('3TrafficLights1')

    // 4. updateConditionalFormat patches style & priority
    const updateRes = await editTool.execute(
      'cf-update',
      {
        path: 'reports/cf.xlsx',
        operations: [
          {
            op: 'updateConditionalFormat',
            id: 'cf-2',
            priority: 1,
            style: { italic: true, fill: '#FEF3C7' }
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(updateRes.isError).toBeUndefined()

    const afterUpdate = await readTool.execute(
      'cf-after-update',
      { path: 'reports/cf.xlsx', mode: 'conditionalFormats' },
      undefined,
      undefined,
      ctx
    )
    expect(afterUpdate.content[0]!.text).toContain('#FEF3C7')

    // 5. deleteConditionalFormat removes rule by id
    const delRes = await editTool.execute(
      'cf-del',
      {
        path: 'reports/cf.xlsx',
        operations: [{ op: 'deleteConditionalFormat', id: 'cf-5' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(delRes.isError).toBeUndefined()

    // 6. clearConditionalFormat (partial range subtraction, then full sheet)
    const clearPartial = await editTool.execute(
      'cf-clear-part',
      {
        path: 'reports/cf.xlsx',
        operations: [{ op: 'clearConditionalFormat', range: 'B2:B4' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(clearPartial.isError).toBeUndefined()
    const afterPartial = await readTool.execute(
      'cf-after-partial',
      { path: 'reports/cf.xlsx', mode: 'overview' },
      undefined,
      undefined,
      ctx
    )
    // Only the A2:C4 expression rule survives (with B2:B4 subtracted)
    expect(afterPartial.content[0]!.text).toContain('1 conditional format')

    const clearAll = await editTool.execute(
      'cf-clear-all',
      {
        path: 'reports/cf.xlsx',
        operations: [{ op: 'clearConditionalFormat' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(clearAll.isError).toBeUndefined()
    const afterAll = await readTool.execute(
      'cf-after-all',
      { path: 'reports/cf.xlsx', mode: 'overview' },
      undefined,
      undefined,
      ctx
    )
    expect(afterAll.content[0]!.text).not.toContain('conditional format')

    // 7. Transactional validation errors
    const badType = await editTool.execute(
      'cf-bad-type',
      {
        path: 'reports/cf.xlsx',
        operations: [{ op: 'addConditionalFormat', range: 'A1:A5', type: 'sparkles' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(badType.isError).toBe(true)

    const badColor = await editTool.execute(
      'cf-bad-color',
      {
        path: 'reports/cf.xlsx',
        operations: [{ op: 'addConditionalFormat', range: 'A1:A5', type: 'dataBar', dataBar: { color: 'navy' } }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(badColor.isError).toBe(true)

    const missingFormula = await editTool.execute(
      'cf-missing-formula',
      {
        path: 'reports/cf.xlsx',
        operations: [{ op: 'addConditionalFormat', range: 'A1:A5', type: 'expression' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(missingFormula.isError).toBe(true)

    const badIconSet = await editTool.execute(
      'cf-bad-icon',
      {
        path: 'reports/cf.xlsx',
        operations: [{ op: 'addConditionalFormat', range: 'A1:A5', type: 'iconSet', iconSet: { name: '99Stars', thresholds: [] } }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(badIconSet.isError).toBe(true)

    const unknownId = await editTool.execute(
      'cf-unknown-id',
      {
        path: 'reports/cf.xlsx',
        operations: [{ op: 'deleteConditionalFormat', id: 'cf-does-not-exist' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(unknownId.isError).toBe(true)

    // Review Fix #1: editTool.parameters.properties.operations.items.properties.type.enum MUST include all 17 CF rule types
    const opsProps = (
      (editTool.parameters.properties as Record<string, any>).operations.items.properties as Record<
        string,
        any
      >
    )
    const typeEnum: string[] = opsProps.type.enum
    for (const cfType of [
      'cellIs',
      'containsText',
      'duplicateValues',
      'top10',
      'aboveAverage',
      'expression',
      'colorScale',
      'dataBar',
      'iconSet'
    ]) {
      expect(typeEnum).toContain(cfType)
    }

    // Review Fix #7: reject extra iconSet thresholds, non-boolean top10/aboveAverage flags, and incomplete type switches on updateConditionalFormat
    const seedRes = await editTool.execute(
      'cf-fix7-seed',
      {
        path: 'reports/cf.xlsx',
        operations: [
          {
            op: 'addConditionalFormat',
            range: 'B2:B4',
            type: 'cellIs',
            operator: 'greaterThan',
            formula1: '50',
            style: { fill: '#FFC7CE', color: '#9C0006', bold: true }
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(seedRes.isError).toBeUndefined()

    const tooManyThresholds = await editTool.execute(
      'cf-fix7-thresh',
      {
        path: 'reports/cf.xlsx',
        operations: [
          {
            op: 'addConditionalFormat',
            range: 'B2:B4',
            type: 'iconSet',
            iconSet: {
              name: '3TrafficLights1',
              thresholds: [
                { type: 'percent', value: '0' },
                { type: 'percent', value: '33' },
                { type: 'percent', value: '67' }
              ]
            }
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(tooManyThresholds.isError).toBe(true)

    const stringBool = await editTool.execute(
      'cf-fix7-bool',
      {
        path: 'reports/cf.xlsx',
        operations: [
          {
            op: 'addConditionalFormat',
            range: 'B2:B4',
            type: 'top10',
            rank: 5,
            percent: 'false' as unknown as boolean
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(stringBool.isError).toBe(true)

    const invalidTypeSwitch = await editTool.execute(
      'cf-fix7-switch',
      {
        path: 'reports/cf.xlsx',
        operations: [{ op: 'updateConditionalFormat', id: 'cf-1', type: 'colorScale' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(invalidTypeSwitch.isError).toBe(true)
  })

  it('supports defineName, updateDefinedName, deleteDefinedName in excel_edit and definedNames/overview inspection in excel_read', async () => {
    const ctx = { cwd: tempDir }

    // Seed workbook with data + a hidden built-in _xlnm.Print_Area
    const seedBytes = await writeXlsxBuffer({
      sheets: [
        {
          name: 'Sales',
          cells: {
            A1: { value: 10 },
            A2: { value: 20 },
            A3: { value: 30 }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 100,
          colCount: 26
        },
        {
          name: 'Config',
          cells: { A1: { value: 0.2 } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 100,
          colCount: 26
        }
      ],
      activeSheetIndex: 0,
      definedNames: [
        { name: '_xlnm.Print_Area', formula: 'Sales!$A$1:$B$5', localSheetId: 0, hidden: true }
      ]
    })
    writeFileSync(path.join(tempDir, 'names.xlsx'), seedBytes)

    // 1. Define workbook & sheet-scoped names, use them in formulas
    const defRes = await editTool.execute(
      'dn-1',
      {
        path: 'names.xlsx',
        operations: [
          { op: 'defineName', name: 'TaxRate', formula: '0.1', comment: 'Default VAT' },
          { op: 'defineName', name: 'Amounts', formula: 'Sales!$A$1:$A$3' },
          { op: 'defineName', name: 'LocalRate', formula: 'Config!$A$1', scope: 'sheet', sheet: 'Config' },
          {
            op: 'setCells',
            sheet: 'Sales',
            cells: {
              B1: '=SUM(Amounts)',
              B2: '=B1*(1-TaxRate)'
            }
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(defRes.isError).toBeUndefined()
    expect(defRes.content[0]!.text).toContain('60')
    expect(defRes.content[0]!.text).toContain('54')

    // 2. Duplicate without overwrite fails; with overwrite succeeds; string boolean rejected
    const dupFail = await editTool.execute(
      'dn-dup',
      {
        path: 'names.xlsx',
        operations: [{ op: 'defineName', name: 'TaxRate', formula: '0.2' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(dupFail.isError).toBe(true)

    const badBool = await editTool.execute(
      'dn-bad-bool',
      {
        path: 'names.xlsx',
        operations: [
          {
            op: 'defineName',
            name: 'TaxRate',
            formula: '0.2',
            overwrite: 'false' as unknown as boolean
          }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(badBool.isError).toBe(true)

    // 3. Read overview -> shows concise Defined names summary without _xlnm.*
    const overviewRes = await readTool.execute(
      'dn-ov',
      { path: 'names.xlsx', mode: 'overview' },
      undefined,
      undefined,
      ctx
    )
    expect(overviewRes.isError).toBeUndefined()
    const overviewText = overviewRes.content[0]!.text
    expect(overviewText).toContain('Defined names (3)')
    expect(overviewText).toContain('TaxRate')
    expect(overviewText).toContain('Amounts')
    expect(overviewText).toContain('LocalRate')
    expect(overviewText).not.toContain('_xlnm.Print_Area')

    // 4. Read mode: 'definedNames' -> full details + evaluated previews, hidden excluded by default
    const dnModeRes = await readTool.execute(
      'dn-list',
      { path: 'names.xlsx', mode: 'definedNames' },
      undefined,
      undefined,
      ctx
    )
    expect(dnModeRes.isError).toBeUndefined()
    const dnText = dnModeRes.content[0]!.text
    expect(dnText).toContain('TaxRate')
    expect(dnText).toContain('Default VAT')
    expect(dnText).toContain('0.1')
    expect(dnText).toContain('Config')
    expect(dnText).not.toContain('_xlnm.Print_Area')

    // includeHiddenNames: true reveals _xlnm.Print_Area
    const dnHiddenRes = await readTool.execute(
      'dn-list-hidden',
      { path: 'names.xlsx', mode: 'definedNames', includeHiddenNames: true },
      undefined,
      undefined,
      ctx
    )
    expect(dnHiddenRes.isError).toBeUndefined()
    expect(dnHiddenRes.content[0]!.text).toContain('_xlnm.Print_Area')

    // 5. Update (rename + widen + comment) and Delete
    const updRes = await editTool.execute(
      'dn-upd',
      {
        path: 'names.xlsx',
        operations: [
          { op: 'updateDefinedName', name: 'TaxRate', newName: 'VatRate', formula: '0.25', comment: 'Updated' },
          { op: 'updateDefinedName', name: 'LocalRate', scope: 'sheet', sheet: 'Config', newScope: 'workbook' },
          { op: 'deleteDefinedName', name: 'Amounts' }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(updRes.isError).toBeUndefined()

    const afterTable = await readTool.execute(
      'dn-after',
      { path: 'names.xlsx', mode: 'definedNames' },
      undefined,
      undefined,
      ctx
    )
    expect(afterTable.content[0]!.text).toContain('VatRate')
    expect(afterTable.content[0]!.text).toContain('Updated')
    expect(afterTable.content[0]!.text).not.toContain('Amounts')

    // Built-in _xlnm.Print_Area cannot be deleted
    const delBuiltin = await editTool.execute(
      'dn-del-builtin',
      {
        path: 'names.xlsx',
        operations: [{ op: 'deleteDefinedName', name: '_xlnm.Print_Area', scope: 'sheet', sheet: 'Sales' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(delBuiltin.isError).toBe(true)

    // Review #9: Passing sheet without scope in defineName scopes to that sheet; passing scope: "workbook" + sheet errors
    const inferredSheetRes = await editTool.execute(
      'dn-inferred-sheet',
      {
        path: 'names.xlsx',
        operations: [{ op: 'defineName', name: 'InferredLocal', formula: '7', sheet: 'Config' }]
      },
      undefined,
      undefined,
      ctx
    )
    expect(inferredSheetRes.isError).toBeUndefined()
    const checkInferred = await readTool.execute(
      'dn-check-inferred',
      { path: 'names.xlsx', mode: 'definedNames' },
      undefined,
      undefined,
      ctx
    )
    expect(checkInferred.content[0]!.text).toContain('**InferredLocal** (Sheet "Config")')

    const conflictingScope = await editTool.execute(
      'dn-conflict-scope',
      {
        path: 'names.xlsx',
        operations: [
          { op: 'defineName', name: 'BadCombo', formula: '1', scope: 'workbook', sheet: 'Config' }
        ]
      },
      undefined,
      undefined,
      ctx
    )
    expect(conflictingScope.isError).toBe(true)
  })
})
