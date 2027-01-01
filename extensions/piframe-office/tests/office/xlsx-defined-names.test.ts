import { describe, expect, it } from 'vitest'
import { recalculateWorkbook } from '../../src/core/spreadsheet/formulas'
import { ZipArchive, el, getLocalName, getText, parseXml, serializeXml } from '../../src/main/project/office/ooxml'
import { findChildrenLocal, getAttrLocal } from '../../src/main/project/office/xlsx/types'
import { readXlsxBuffer } from '../../src/main/project/office/spreadsheet-io'
import { readXlsxWorkbook, writeXlsxWorkbook } from '../../src/main/project/office/xlsx'
import type { SpreadsheetSheetData, SpreadsheetWorkbookData } from '../../src/shared/types'

function makeSheet(
  name: string,
  cells: SpreadsheetSheetData['cells'] = {}
): SpreadsheetSheetData {
  return {
    name,
    cells,
    merges: [],
    colWidths: {},
    rowHeights: {},
    rowCount: 100,
    colCount: 26
  }
}

describe('Task 4: OOXML <definedNames> Read, Write & Lossless Patch Round-Trip', () => {
  it('round-trips workbook-scoped, sheet-scoped, comments, hidden/_xlnm.*, and unmodeled attributes in fresh write & read', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        makeSheet('Sales', {
          A1: { value: 10 },
          A2: { value: 20 },
          B1: { formula: '=SUM(Amounts)*TaxRate' }
        }),
        makeSheet('Config', {
          A1: { formula: '=LocalFactor*10' }
        })
      ],
      activeSheetIndex: 0,
      definedNames: [
        { name: 'TaxRate', formula: '0.1', comment: 'Default VAT', ooxmlAttrs: { publishToServer: '1' } },
        { name: 'Amounts', formula: 'Sales!$A$1:$A$2' },
        { name: 'LocalFactor', formula: '3', localSheetId: 1 },
        { name: '_xlnm.Print_Area', formula: 'Sales!$A$1:$B$5', localSheetId: 0, hidden: true }
      ]
    }

    const bytes = writeXlsxWorkbook(wb)
    const parsed = readXlsxWorkbook(bytes)

    expect(parsed.workbook.definedNames).toEqual([
      { name: 'TaxRate', formula: '0.1', comment: 'Default VAT', ooxmlAttrs: { publishToServer: '1' } },
      { name: 'Amounts', formula: 'Sales!$A$1:$A$2' },
      { name: 'LocalFactor', formula: '3', localSheetId: 1 },
      { name: '_xlnm.Print_Area', formula: 'Sales!$A$1:$B$5', localSheetId: 0, hidden: true }
    ])

    // Verify canonical XML placement (<definedNames> after <sheets> and before <calcPr> if present)
    const zip = ZipArchive.fromBuffer(bytes)
    const wbXml = parseXml(zip.readText('xl/workbook.xml')!)
    const childNames = wbXml.children
      .filter((c) => c.type === 'element')
      .map((c) => getLocalName(c.name))
    expect(childNames.indexOf('definedNames')).toBeGreaterThan(childNames.indexOf('sheets'))

    // Recalculating the round-tripped workbook resolves loaded defined names cleanly
    const readFull = await readXlsxBuffer(bytes)
    const recalced = recalculateWorkbook(readFull.workbook)
    expect(recalced.sheets[0]!.cells.B1?.value).toBeCloseTo(3, 10)
    expect(recalced.sheets[1]!.cells.A1?.value).toBe(30)
  })

  it('strips defensive leading "=" on read, removes <definedNames> when all deleted, and preserves chartsheet-scoped <definedName> on patch', () => {
    const baseWb: SpreadsheetWorkbookData = {
      sheets: [makeSheet('Data', { A1: { value: 5 } })],
      activeSheetIndex: 0
    }
    const baseBytes = writeXlsxWorkbook(baseWb)

    // Inject a chartsheet before 'Data' in xl/workbook.xml + workbook.xml.rels + <definedNames>
    const zip = ZipArchive.fromBuffer(baseBytes)
    const wbRoot = parseXml(zip.readText('xl/workbook.xml')!)
    const relsRoot = parseXml(zip.readText('xl/_rels/workbook.xml.rels')!)

    relsRoot.children.push(
      el('Relationship', {
        Id: 'rIdChart1',
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet',
        Target: 'chartsheets/sheet1.xml'
      })
    )
    zip.set('xl/chartsheets/sheet1.xml', '<chartsheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>')

    const sheetsEl = wbRoot.children.find(
      (c) => c.type === 'element' && getLocalName(c.name) === 'sheets'
    )
    if (sheetsEl && sheetsEl.type === 'element') {
      sheetsEl.children.unshift(
        el('sheet', { name: 'Chart1', sheetId: '99', 'r:id': 'rIdChart1' })
      )
    }
    wbRoot.children.push(
      el('definedNames', null, [
        el('definedName', { name: '_xlnm.Print_Area', localSheetId: '0', hidden: '1' }, 'Chart1!$A$1'),
        el('definedName', { name: 'LocalRate', localSheetId: '1' }, '=0.25'),
        el('definedName', { name: '_xlnm._FilterDatabase', localSheetId: '1', hidden: '1' }, 'Data!$A$1:$A$5')
      ])
    )
    wbRoot.children.push(el('calcPr', { calcId: '191029' }))

    zip.set('xl/workbook.xml', serializeXml(wbRoot, { declaration: true }))
    zip.set('xl/_rels/workbook.xml.rels', serializeXml(relsRoot, { declaration: true }))
    const injectedBytes = zip.toBuffer()

    // Reader skips chartsheet-scoped name from workbook.definedNames, maps worksheet LocalRate localSheetId 1 -> 0, strips '='
    const parsed = readXlsxWorkbook(injectedBytes)
    expect(parsed.workbook.sheets).toHaveLength(1)
    expect(parsed.workbook.definedNames).toEqual([
      { name: 'LocalRate', formula: '0.25', localSheetId: 0 },
      { name: '_xlnm._FilterDatabase', formula: 'Data!$A$1:$A$5', localSheetId: 0, hidden: true }
    ])

    // Patching keeps chartsheet-scoped _xlnm.Print_Area remapped to chartsheet's post-patch index (1) and preserves canonical order before <calcPr>
    const patchedBytes = writeXlsxWorkbook(parsed.workbook, injectedBytes)
    const patchedZip = ZipArchive.fromBuffer(patchedBytes)
    const patchedWbXml = parseXml(patchedZip.readText('xl/workbook.xml')!)
    const elNames = patchedWbXml.children
      .filter((c) => c.type === 'element')
      .map((c) => getLocalName(c.name))
    expect(elNames.indexOf('sheets')).toBeLessThan(elNames.indexOf('definedNames'))
    expect(elNames.indexOf('definedNames')).toBeLessThan(elNames.indexOf('calcPr'))

    const dnContainer = patchedWbXml.children.find(
      (c) => c.type === 'element' && getLocalName(c.name) === 'definedNames'
    )
    expect(dnContainer).toBeDefined()
    const dnEls = dnContainer && dnContainer.type === 'element' ? findChildrenLocal(dnContainer, 'definedName') : []
    const chartPrint = dnEls.find((d) => getAttrLocal(d, 'name') === '_xlnm.Print_Area')
    expect(chartPrint).toBeDefined()
    // Chart1 is appended after Data in finalSheetEls -> index 1
    expect(getAttrLocal(chartPrint, 'localSheetId')).toBe('1')
    expect(getText(chartPrint!)).toBe('Chart1!$A$1')

    // Deleting all defined names on a normal workbook removes <definedNames> completely on patch
    const withOne = writeXlsxWorkbook({
      sheets: [makeSheet('Sheet1')],
      definedNames: [{ name: 'Temp', formula: '1' }]
    })
    const cleared = writeXlsxWorkbook({ sheets: [makeSheet('Sheet1')] }, withOne)
    const clearedWbXml = parseXml(ZipArchive.fromBuffer(cleared).readText('xl/workbook.xml')!)
    const hasDefinedNames = clearedWbXml.children.some(
      (c) => c.type === 'element' && getLocalName(c.name) === 'definedNames'
    )
    expect(hasDefinedNames).toBe(false)
  })
})
