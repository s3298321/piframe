import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createExcelEditTool, createExcelReadTool } from '../../src/pi/excel-tools'

describe('Excel Pi tools (excel_read & excel_edit)', () => {
  let tempDir: string
  const readTool = createExcelReadTool()
  const editTool = createExcelEditTool()

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'piframe-excel-tools-')))
  })

  afterEach(() => {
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
})
