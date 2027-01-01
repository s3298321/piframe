import { describe, expect, it } from 'vitest'
import type { SpreadsheetTable, SpreadsheetWorkbookData } from '@shared/types'
import { recalculateWorkbook } from '../../src/core/spreadsheet/formulas'
import { ZipArchive, getLocalName, parseXml, serializeXml } from '../../src/main/project/office/ooxml'
import { readXlsxWorkbook, writeXlsxWorkbook } from '../../src/main/project/office/xlsx'
import { findChildLocal, findChildrenLocal, getAttrLocal } from '../../src/main/project/office/xlsx/types'

function makeSalesTable(): SpreadsheetTable {
  return {
    id: 1,
    name: 'Sales',
    displayName: 'Sales',
    range: { startRow: 0, startCol: 0, endRow: 3, endCol: 3 },
    headerRowCount: 1,
    totalsRowCount: 1,
    totalsRowShown: true,
    columns: [
      { id: 1, name: 'Item', totalsRowLabel: 'Total' },
      { id: 2, name: 'Qty', totalsRowFunction: 'sum', ooxmlAttrs: { dataDxfId: '2' } },
      { id: 3, name: 'Price', totalsRowFunction: 'average' },
      {
        id: 4,
        name: 'Amount',
        totalsRowFunction: 'custom',
        totalsRowFormula: 'SUBTOTAL(109,Sales[Amount])*1',
        calculatedColumnFormula: '[@Qty]*[@Price]'
      }
    ],
    style: {
      name: 'TableStyleMedium2',
      showFirstColumn: true,
      showLastColumn: false,
      showRowStripes: true,
      showColumnStripes: true
    },
    showFilterButton: true,
    autoFilter: {
      range: { startRow: 0, startCol: 0, endRow: 2, endCol: 3 },
      columns: {
        0: { kind: 'values', values: ['Apple'] }
      }
    },
    ooxmlAttrs: { comment: 'KeepMe' }
  }
}

describe('OOXML <tableParts> and xl/tables/table*.xml lossless round-trip', () => {
  it('writes and reads back tables with totals, calculatedColumnFormula, autoFilter, style info, and structured formulas', () => {
    const wb: SpreadsheetWorkbookData = recalculateWorkbook({
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'Sheet1',
          rowCount: 20,
          colCount: 10,
          cells: {
            A1: { value: 'Item' },
            B1: { value: 'Qty' },
            C1: { value: 'Price' },
            D1: { value: 'Amount' },
            A2: { value: 'Apple' },
            B2: { value: 2 },
            C2: { value: 10 },
            D2: { formula: '=[@Qty]*[@Price]' },
            A3: { value: 'Banana' },
            B3: { value: 3 },
            C3: { value: 20 },
            D3: { formula: '=[@Qty]*[@Price]' },
            A4: { value: 'Total' },
            B4: { formula: '=SUBTOTAL(109,Sales[Qty])' },
            C4: { formula: '=SUBTOTAL(101,Sales[Price])' },
            D4: { formula: '=SUBTOTAL(109,Sales[Amount])*1' },
            F1: { formula: '=SUM(Sales[Amount])' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          hiddenRows: [2],
          tables: [makeSalesTable()]
        }
      ]
    })

    const buf = writeXlsxWorkbook(wb)
    const zip = ZipArchive.fromBuffer(buf)

    // Verify OOXML parts exist & canonical structure
    expect(zip.has('xl/tables/table1.xml')).toBe(true)
    expect(zip.has('xl/worksheets/_rels/sheet1.xml.rels')).toBe(true)

    const ctXml = parseXml(zip.readText('[Content_Types].xml')!)
    const tableOverride = findChildrenLocal(ctXml, 'Override').find(
      (o) => getAttrLocal(o, 'PartName') === '/xl/tables/table1.xml'
    )
    expect(getAttrLocal(tableOverride, 'ContentType')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml'
    )

    const wsXml = parseXml(zip.readText('xl/worksheets/sheet1.xml')!)
    const wsChildNames = wsXml.children
      .filter((c) => c.type === 'element')
      .map((c) => getLocalName(c.name))
    expect(wsChildNames).toContain('tableParts')
    expect(wsChildNames.indexOf('tableParts')).toBeGreaterThan(wsChildNames.indexOf('sheetData'))

    // Read back and verify full parity
    const readRes = readXlsxWorkbook(buf)
    const parsedTbl = readRes.workbook.sheets[0]!.tables?.[0]!
    expect(parsedTbl).toBeDefined()
    expect(parsedTbl.id).toBe(1)
    expect(parsedTbl.name).toBe('Sales')
    expect(parsedTbl.displayName).toBe('Sales')
    expect(parsedTbl.range).toEqual({ startRow: 0, startCol: 0, endRow: 3, endCol: 3 })
    expect(parsedTbl.headerRowCount).toBe(1)
    expect(parsedTbl.totalsRowCount).toBe(1)
    expect(parsedTbl.totalsRowShown).toBe(true)
    expect(parsedTbl.style).toEqual({
      name: 'TableStyleMedium2',
      showFirstColumn: true,
      showLastColumn: false,
      showRowStripes: true,
      showColumnStripes: true
    })
    expect(parsedTbl.showFilterButton).toBe(true)
    expect(parsedTbl.autoFilter?.columns[0]).toEqual({ kind: 'values', values: ['Apple'] })
    expect(parsedTbl.columns[0]!.totalsRowLabel).toBe('Total')
    expect(parsedTbl.columns[1]!.totalsRowFunction).toBe('sum')
    expect(parsedTbl.columns[1]!.ooxmlAttrs?.dataDxfId).toBe('2')
    expect(parsedTbl.columns[3]!.totalsRowFunction).toBe('custom')
    expect(parsedTbl.columns[3]!.totalsRowFormula).toBe('SUBTOTAL(109,Sales[Amount])*1')
    expect(parsedTbl.columns[3]!.calculatedColumnFormula).toBe('[@Qty]*[@Price]')
    expect(parsedTbl.ooxmlAttrs?.comment).toBe('KeepMe')

    const recalc = recalculateWorkbook(readRes.workbook)
    expect(recalc.sheets[0]!.cells.F1?.value).toBe(80)
    expect(recalc.sheets[0]!.cells.B4?.value).toBe(2) // SUBTOTAL(109) skips filtered row 2
  })

  it('preserves non-table worksheet rels and unmodeled attrs while pruning orphaned table parts on edit and sheet deletion', () => {
    const tbl1 = makeSalesTable()
    const tbl2: SpreadsheetTable = {
      id: 2,
      name: 'Budget',
      displayName: 'Budget',
      range: { startRow: 0, startCol: 0, endRow: 2, endCol: 1 },
      headerRowCount: 1,
      totalsRowCount: 0,
      columns: [
        { id: 1, name: 'Cat' },
        { id: 2, name: 'Amt' }
      ],
      style: {
        name: 'TableStyleLight2',
        showFirstColumn: false,
        showLastColumn: false,
        showRowStripes: true,
        showColumnStripes: false
      },
      showFilterButton: true
    }

    const baseWb: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'Sheet1',
          rowCount: 20,
          colCount: 10,
          cells: { A1: { value: 'Item' }, A2: { value: 'Apple' } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          tables: [tbl1]
        },
        {
          name: 'Sheet2',
          rowCount: 20,
          colCount: 10,
          cells: { A1: { value: 'Cat' }, B1: { value: 'Amt' } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          tables: [tbl2]
        }
      ]
    }

    // Write base ZIP and inject a non-table hyperlink relationship into sheet1.xml.rels
    const rawBaseBuf = writeXlsxWorkbook(baseWb)
    const baseZip = ZipArchive.fromBuffer(rawBaseBuf)
    const s1Rels = parseXml(baseZip.readText('xl/worksheets/_rels/sheet1.xml.rels')!)
    s1Rels.children.push({
      type: 'element',
      name: 'Relationship',
      attrs: {
        Id: 'rId99',
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
        Target: 'https://example.com',
        TargetMode: 'External'
      },
      children: []
    })
    baseZip.set('xl/worksheets/_rels/sheet1.xml.rels', serializeXml(s1Rels, { declaration: true }))
    const baseWithHyperlink = baseZip.toBuffer()

    // Patch: keep Sheet1 with a replacement table (Table3), delete Sheet2 (which owned Budget -> table2.xml)
    const tbl3: SpreadsheetTable = {
      id: 3,
      name: 'Orders',
      displayName: 'Orders',
      range: { startRow: 5, startCol: 0, endRow: 7, endCol: 1 },
      headerRowCount: 1,
      totalsRowCount: 0,
      columns: [
        { id: 1, name: 'Code' },
        { id: 2, name: 'Val' }
      ],
      style: {
        name: 'TableStyleDark1',
        showFirstColumn: false,
        showLastColumn: false,
        showRowStripes: true,
        showColumnStripes: false
      },
      showFilterButton: false,
      ooxmlAttrs: { comment: 'OrdersComment' }
    }

    const patchedWb: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          ...baseWb.sheets[0]!,
          tables: [tbl3]
        }
      ]
    }

    const patchedBuf = writeXlsxWorkbook(patchedWb, baseWithHyperlink)
    const patchedZip = ZipArchive.fromBuffer(patchedBuf)

    // Only xl/tables/table1.xml should exist (orphaned table2.xml pruned!)
    const tableFiles = patchedZip.list().filter((p) => p.toLowerCase().startsWith('xl/tables/'))
    expect(tableFiles).toEqual(['xl/tables/table1.xml'])

    // Hyperlink rel rId99 on sheet1 MUST still be intact!
    const patchedRels = parseXml(patchedZip.readText('xl/worksheets/_rels/sheet1.xml.rels')!)
    const hyperlinkRel = findChildrenLocal(patchedRels, 'Relationship').find(
      (r) => getAttrLocal(r, 'Id') === 'rId99'
    )
    expect(hyperlinkRel).toBeDefined()
    expect(getAttrLocal(hyperlinkRel, 'Target')).toBe('https://example.com')

    // [Content_Types].xml must have /xl/tables/table1.xml and NOT /xl/tables/table2.xml
    const ct = parseXml(patchedZip.readText('[Content_Types].xml')!)
    const ctTableParts = findChildrenLocal(ct, 'Override')
      .map((o) => getAttrLocal(o, 'PartName'))
      .filter((p) => p?.startsWith('/xl/tables/'))
    expect(ctTableParts).toEqual(['/xl/tables/table1.xml'])

    // Round-trip read verifies Table3 & its ooxmlAttrs
    const readPatched = readXlsxWorkbook(patchedBuf)
    expect(readPatched.workbook.sheets).toHaveLength(1)
    expect(readPatched.workbook.sheets[0]!.tables).toHaveLength(1)
    expect(readPatched.workbook.sheets[0]!.tables![0]!.name).toBe('Orders')
    expect(readPatched.workbook.sheets[0]!.tables![0]!.showFilterButton).toBe(false)
    expect(readPatched.workbook.sheets[0]!.tables![0]!.ooxmlAttrs?.comment).toBe('OrdersComment')

    // Verify <tableParts> is clean when last table is removed
    const noTablesBuf = writeXlsxWorkbook(
      { activeSheetIndex: 0, sheets: [{ ...baseWb.sheets[0]!, tables: [] }] },
      patchedBuf
    )
    const noTablesZip = ZipArchive.fromBuffer(noTablesBuf)
    expect(noTablesZip.list().filter((p) => p.toLowerCase().startsWith('xl/tables/'))).toEqual([])
    const noTablesWs = parseXml(noTablesZip.readText('xl/worksheets/sheet1.xml')!)
    expect(findChildLocal(noTablesWs, 'tableParts')).toBeUndefined()
    // Hyperlink rel rId99 STILL preserved even when all tables are removed!
    const finalRels = parseXml(noTablesZip.readText('xl/worksheets/_rels/sheet1.xml.rels')!)
    expect(
      findChildrenLocal(finalRels, 'Relationship').find((r) => getAttrLocal(r, 'Id') === 'rId99')
    ).toBeDefined()
  })

  it('preserves xmlns declarations for Excel 365 prefixed table attrs, emits relative ../tables/ targets on patch, and prunes custom-named table parts (Review Fixes #1, #3, #4)', () => {
    const baseWb: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'Sheet1',
          rowCount: 10,
          colCount: 5,
          cells: { A1: { value: 'Item' }, A2: { value: 'Pen' } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          tables: [makeSalesTable()]
        }
      ]
    }
    const rawBuf = writeXlsxWorkbook(baseWb)
    const zip = ZipArchive.fromBuffer(rawBuf)

    // Inject Excel 365 mc/xr namespaces & prefixed attrs onto table1.xml, and rename part to custom path xl/tables/salesCustom.xml
    const tblXmlStr = zip.readText('xl/tables/table1.xml')!
    const xl365Tbl = tblXmlStr.replace(
      '<table ',
      '<table xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:xr="http://schemas.microsoft.com/office/spreadsheetml/2014/revision" mc:Ignorable="xr" xr:uid="{11111111-2222-3333-4444-555555555555}" '
    )
    zip.delete('xl/tables/table1.xml')
    zip.set('xl/tables/salesCustom.xml', xl365Tbl)
    const relsXml = zip.readText('xl/worksheets/_rels/sheet1.xml.rels')!.replace(
      '../tables/table1.xml',
      '../tables/salesCustom.xml'
    )
    zip.set('xl/worksheets/_rels/sheet1.xml.rels', relsXml)
    const ctXml = zip.readText('[Content_Types].xml')!.replace(
      '/xl/tables/table1.xml',
      '/xl/tables/salesCustom.xml'
    )
    zip.set('[Content_Types].xml', ctXml)
    const customBuf = zip.toBuffer()

    // Read & patch-save
    const parsed = readXlsxWorkbook(customBuf)
    const patchedBuf = writeXlsxWorkbook(parsed.workbook, customBuf)
    const patchedZip = ZipArchive.fromBuffer(patchedBuf)

    // #3: Patched sheet1.xml.rels MUST use relative target ../tables/table1.xml (not /xl/tables/table1.xml)
    const patchedRels = parseXml(patchedZip.readText('xl/worksheets/_rels/sheet1.xml.rels')!)
    const tblRel = findChildrenLocal(patchedRels, 'Relationship').find((r) =>
      (getAttrLocal(r, 'Type') ?? '').endsWith('/table')
    )
    expect(getAttrLocal(tblRel, 'Target')).toBe('../tables/table1.xml')

    // #4: Custom-named xl/tables/salesCustom.xml MUST be pruned from ZIP and [Content_Types].xml
    expect(patchedZip.has('xl/tables/salesCustom.xml')).toBe(false)
    const patchedCt = parseXml(patchedZip.readText('[Content_Types].xml')!)
    const customOverride = findChildrenLocal(patchedCt, 'Override').find(
      (o) => getAttrLocal(o, 'PartName') === '/xl/tables/salesCustom.xml'
    )
    expect(customOverride).toBeUndefined()

    // #1: Every prefixed attribute emitted on <table> MUST have its xmlns:<prefix> declared on <table>!
    const outTblRoot = parseXml(patchedZip.readText('xl/tables/table1.xml')!)
    for (const attrName of Object.keys(outTblRoot.attrs)) {
      if (attrName.startsWith('xmlns:') || !attrName.includes(':')) continue
      const prefix = attrName.slice(0, attrName.indexOf(':'))
      expect(outTblRoot.attrs[`xmlns:${prefix}`]).toBeDefined()
    }
    expect(outTblRoot.attrs['xr:uid']).toBe('{11111111-2222-3333-4444-555555555555}')
    expect(outTblRoot.attrs['xmlns:xr']).toBe(
      'http://schemas.microsoft.com/office/spreadsheetml/2014/revision'
    )
  })
})
