import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SpreadsheetWorkbookData } from '../../src/shared/types'
import { clearRangeFormatting } from '../../src/core/spreadsheet'
import {
  convertOfficeToModern,
  createEmptyOfficeFile,
  extractOfficePlainText,
  readOfficeFile,
  saveOfficeCopy,
  writeOfficeSpreadsheet
} from '../../src/main/project/office/index'
import {
  type XmlElement,
  ZipArchive,
  el,
  findChild,
  findChildren,
  findDescendant,
  getAttr,
  getText,
  parseXml,
  serializeXml
} from '../../src/main/project/office/ooxml'
import {
  createEmptyXlsBuffer,
  createEmptyXlsxBuffer,
  readXlsBuffer,
  readXlsxBuffer,
  writeXlsBuffer,
  writeXlsxBuffer
} from '../../src/main/project/office/spreadsheet-io'
import {
  StyleBook,
  parseSheetPane,
  parseThemeColors,
  shiftSharedFormula
} from '../../src/main/project/office/xlsx'

const tempDirs: string[] = []

function makeTempProject(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'piframe-sheet-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const NS_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const NS_CT = 'http://schemas.openxmlformats.org/package/2006/content-types'

/** Helper to construct a raw OOXML `.xlsx` ZIP archive directly from XML ASTs for edge-case testing. */
function buildRawXlsxArchive(options: {
  sheets: Array<{ name: string; xml: XmlElement }>
  styles?: XmlElement
  sharedStrings?: XmlElement
  workbookPr?: Record<string, string | number | boolean>
  activeTab?: number
  extraEntries?: Record<string, string | Buffer>
  extraWbRels?: XmlElement[]
  extraCtOverrides?: XmlElement[]
}): Buffer {
  const zip = ZipArchive.create()
  const ctOverrides: XmlElement[] = [
    el('Override', {
      PartName: '/xl/workbook.xml',
      ContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
    })
  ]
  const wbRels: XmlElement[] = []
  const sheetNodes: XmlElement[] = []

  options.sheets.forEach((s, idx) => {
    const num = idx + 1
    const rId = `rId${num}`
    const target = `worksheets/sheet${num}.xml`
    zip.set(`xl/${target}`, serializeXml(s.xml, { declaration: true }))
    sheetNodes.push(el('sheet', { name: s.name, sheetId: num, 'r:id': rId }))
    wbRels.push(
      el('Relationship', {
        Id: rId,
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet',
        Target: target
      })
    )
    ctOverrides.push(
      el('Override', {
        PartName: `/xl/${target}`,
        ContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml'
      })
    )
  })

  let nextRel = options.sheets.length + 1
  if (options.styles !== undefined) {
    zip.set('xl/styles.xml', serializeXml(options.styles, { declaration: true }))
    wbRels.push(
      el('Relationship', {
        Id: `rId${nextRel++}`,
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles',
        Target: 'styles.xml'
      })
    )
    ctOverrides.push(
      el('Override', {
        PartName: '/xl/styles.xml',
        ContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml'
      })
    )
  }

  if (options.sharedStrings !== undefined) {
    zip.set('xl/sharedStrings.xml', serializeXml(options.sharedStrings, { declaration: true }))
    wbRels.push(
      el('Relationship', {
        Id: `rId${nextRel++}`,
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings',
        Target: 'sharedStrings.xml'
      })
    )
    ctOverrides.push(
      el('Override', {
        PartName: '/xl/sharedStrings.xml',
        ContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml'
      })
    )
  }

  if (options.extraWbRels) {
    wbRels.push(...options.extraWbRels)
  }
  if (options.extraCtOverrides) {
    ctOverrides.push(...options.extraCtOverrides)
  }

  const ctXml = el('Types', { xmlns: NS_CT }, [
    el('Default', {
      Extension: 'rels',
      ContentType: 'application/vnd.openxmlformats-package.relationships+xml'
    }),
    el('Default', { Extension: 'xml', ContentType: 'application/xml' }),
    ...ctOverrides
  ])
  const rootRelsXml = el('Relationships', { xmlns: NS_RELS }, [
    el('Relationship', {
      Id: 'rId1',
      Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
      Target: 'xl/workbook.xml'
    })
  ])
  const wbChildren: XmlElement[] = []
  if (options.workbookPr !== undefined) {
    wbChildren.push(el('workbookPr', options.workbookPr))
  }
  wbChildren.push(el('bookViews', null, [el('workbookView', { activeTab: options.activeTab ?? 0 })]))
  wbChildren.push(el('sheets', null, sheetNodes))

  const wbXml = el('workbook', { xmlns: NS_MAIN, 'xmlns:r': NS_R }, wbChildren)
  const wbRelsXml = el('Relationships', { xmlns: NS_RELS }, wbRels)

  zip.set('[Content_Types].xml', serializeXml(ctXml, { declaration: true }))
  zip.set('_rels/.rels', serializeXml(rootRelsXml, { declaration: true }))
  zip.set('xl/workbook.xml', serializeXml(wbXml, { declaration: true }))
  zip.set('xl/_rels/workbook.xml.rels', serializeXml(wbRelsXml, { declaration: true }))

  if (options.extraEntries) {
    for (const [entryPath, content] of Object.entries(options.extraEntries)) {
      zip.set(entryPath, content)
    }
  }

  return zip.toBuffer()
}

/** Finds a `<c r="ADDR">` element in a parsed worksheet XML root. */
function findCellEl(wsRoot: XmlElement, addr: string): XmlElement | undefined {
  const sheetData = findChild(wsRoot, 'sheetData')
  for (const row of findChildren(sheetData, 'row')) {
    for (const c of findChildren(row, 'c')) {
      if (getAttr(c, 'r') === addr) {
        return c
      }
    }
  }
  return undefined
}

/** Resolves a worksheet's zip path by sheet name from a raw `.xlsx` ZipArchive. */
function getWorksheetRootByName(zip: ZipArchive, sheetName: string): XmlElement {
  const wbRoot = parseXml(zip.readText('xl/workbook.xml')!)
  const wbRelsRoot = parseXml(zip.readText('xl/_rels/workbook.xml.rels')!)
  const relMap = new Map<string, string>()
  for (const rel of findChildren(wbRelsRoot, 'Relationship')) {
    relMap.set(getAttr(rel, 'Id')!, getAttr(rel, 'Target')!)
  }
  const sheetsEl = findChild(wbRoot, 'sheets')
  const sheetEl = findChildren(sheetsEl, 'sheet').find((s) => getAttr(s, 'name') === sheetName)
  if (!sheetEl) {
    throw new Error(`Sheet "${sheetName}" not found in workbook.xml`)
  }
  const target = relMap.get(getAttr(sheetEl, 'r:id')!)!
  const partPath = target.startsWith('/') ? target.slice(1) : `xl/${target}`
  return parseXml(zip.readText(partPath)!)
}

describe('spreadsheet-io (.xlsx and .xls)', () => {
  it('round-trips .xlsx values, formulas, styles, merges, column widths, and row heights', async () => {
    const input: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'Budget',
          rowCount: 10,
          colCount: 5,
          colWidths: { 0: 192, 1: 128 },
          rowHeights: { 0: 36, 3: 28 },
          merges: [{ startRow: 0, startCol: 0, endRow: 0, endCol: 1 }],
          cells: {
            A1: {
              value: 'Q1 Budget',
              display: 'Q1 Budget',
              style: {
                bold: true,
                italic: true,
                underline: true,
                color: '#FFFFFF',
                fill: '#1E3A8A',
                align: 'center',
                wrap: true
              }
            },
            A2: { value: 'Rent', display: 'Rent' },
            B2: { value: 1200, display: '$1,200.00', style: { numFmt: '$#,##0.00', align: 'right' } },
            A3: { value: 'Cloud', display: 'Cloud' },
            B3: { value: 350.5, display: '$350.50', style: { numFmt: '$#,##0.00' } },
            A4: { value: 'Total', display: 'Total', style: { bold: true } },
            B4: {
              formula: '=SUM(B2:B3)',
              value: 1550.5,
              display: '1550.5',
              style: { bold: true, numFmt: '$#,##0.00' }
            },
            C2: { value: true, display: 'TRUE' }
          }
        },
        {
          name: 'Notes',
          rowCount: 4,
          colCount: 2,
          colWidths: {},
          rowHeights: {},
          merges: [],
          cells: {
            A1: { value: 'Reviewed', display: 'Reviewed' }
          }
        }
      ]
    }

    const buf = await writeXlsxBuffer(input)
    expect(buf.byteLength).toBeGreaterThan(500)

    const { workbook, warnings } = await readXlsxBuffer(buf)
    expect(warnings).toEqual([])
    expect(workbook.sheets.map((s) => s.name)).toEqual(['Budget', 'Notes'])

    const budget = workbook.sheets[0]!
    expect(budget.cells.A1?.value).toBe('Q1 Budget')
    expect(budget.cells.A1?.style).toMatchObject({
      bold: true,
      italic: true,
      underline: true,
      color: '#FFFFFF',
      fill: '#1E3A8A',
      align: 'center',
      wrap: true
    })
    expect(budget.cells.B2?.value).toBe(1200)
    expect(budget.cells.B2?.style?.numFmt).toBe('$#,##0.00')
    expect(budget.cells.B2?.style?.align).toBe('right')
    expect(budget.cells.B4?.formula).toBe('=SUM(B2:B3)')
    expect(budget.cells.B4?.value).toBe(1550.5)
    expect(budget.cells.C2?.value).toBe(true)
    expect(budget.merges).toEqual([{ startRow: 0, startCol: 0, endRow: 0, endCol: 1 }])
    expect(budget.colWidths[0]).toBe(192)
    expect(budget.colWidths[1]).toBe(128)
    expect(budget.rowHeights[0]).toBe(36)
    expect(budget.rowHeights[3]).toBe(28)

    // Verify underlying OOXML XML stores Excel char widths and point heights, not raw CSS px.
    const zip = ZipArchive.fromBuffer(buf)
    const rawBudget = getWorksheetRootByName(zip, 'Budget')
    const cols = findChildren(findChild(rawBudget, 'cols'), 'col')
    const col1 = cols.find((c) => getAttr(c, 'min') === '1')
    const col2 = cols.find((c) => getAttr(c, 'min') === '2')
    expect(Number(getAttr(col1, 'width'))).toBe(24)
    expect(Number(getAttr(col2, 'width'))).toBe(16)

    const rows = findChildren(findChild(rawBudget, 'sheetData'), 'row')
    const row1 = rows.find((r) => getAttr(r, 'r') === '1')
    const row4 = rows.find((r) => getAttr(r, 'r') === '4')
    expect(Number(getAttr(row1, 'ht'))).toBe(27)
    expect(Number(getAttr(row4, 'ht'))).toBe(21)

    expect(workbook.sheets[1]?.cells.A1?.value).toBe('Reviewed')
  })

  it('reads dates, rich text, inline strings, shared formulas, errors, and detects warnings', async () => {
    const stylesXml = el('styleSheet', { xmlns: NS_MAIN }, [
      el('fonts', { count: 1 }, [
        el('font', null, [el('sz', { val: 11 }), el('name', { val: 'Calibri' })])
      ]),
      el('fills', { count: 2 }, [
        el('fill', null, [el('patternFill', { patternType: 'none' })]),
        el('fill', null, [el('patternFill', { patternType: 'gray125' })])
      ]),
      el('borders', { count: 1 }, [
        el('border', null, [el('left'), el('right'), el('top'), el('bottom'), el('diagonal')])
      ]),
      el('cellXfs', { count: 2 }, [
        el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0 }),
        // Built-in numFmtId 14 = 'm/d/yy' (date format)
        el('xf', { numFmtId: 14, fontId: 0, fillId: 0, borderId: 0, applyNumberFormat: 1 })
      ])
    ])

    const sstXml = el('sst', { xmlns: NS_MAIN, count: 2, uniqueCount: 2 }, [
      // Rich text with leading/trailing whitespace and phonetic run (rPh should be ignored)
      el('si', null, [
        el('r', null, [el('t', { 'xml:space': 'preserve' }, 'Hello ')]),
        el('r', null, [el('rPr', null, [el('b')]), el('t', null, 'World')]),
        el('rPh', { sb: 0, eb: 5 }, [el('t', null, 'IGNORED')])
      ]),
      el('si', null, [el('t', { 'xml:space': 'preserve' }, '  padded_x000A_line2  ')])
    ])

    const sheetXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetData', null, [
        el('row', { r: 1 }, [
          // 46096 = 2026-03-15 in 1900 date system
          el('c', { r: 'A1', s: 1 }, [el('v', null, '46096')]),
          // Inline string with rich text runs
          el('c', { r: 'B1', t: 'inlineStr' }, [
            el('is', null, [
              el('r', null, [el('t', { 'xml:space': 'preserve' }, 'Inline ')]),
              el('r', null, [el('t', null, 'Text')])
            ])
          ]),
          // ISO date cell (type="d")
          el('c', { r: 'C1', t: 'd' }, [el('v', null, '2026-07-04')]),
          // Error cell (type="e")
          el('c', { r: 'D1', t: 'e' }, [el('v', null, '#DIV/0!')])
        ]),
        el('row', { r: 2 }, [
          el('c', { r: 'A2', t: 's' }, [el('v', null, '0')]),
          el('c', { r: 'B2', t: 's' }, [el('v', null, '1')]),
          el('c', { r: 'C2' }, [el('v', null, '10')]),
          // Master shared formula: C2*$E$1+Sheet2!A2
          el('c', { r: 'D2' }, [
            el('f', { t: 'shared', ref: 'D2:D4', si: 0 }, 'C2*$E$1+Sheet2!A2'),
            el('v', null, '20')
          ])
        ]),
        el('row', { r: 3 }, [
          el('c', { r: 'C3' }, [el('v', null, '15')]),
          // Dependent shared formula (si=0) -> should shift to =C3*$E$1+Sheet2!A3
          el('c', { r: 'D3' }, [
            el('f', { t: 'shared', si: 0 }),
            el('v', null, '30')
          ]),
          // Formula with string result (t="str")
          el('c', { r: 'E3', t: 'str' }, [
            el('f', null, 'CONCAT("A", "B")'),
            el('v', null, 'AB')
          ])
        ]),
        el('row', { r: 4 }, [
          el('c', { r: 'C4' }, [el('v', null, '20')]),
          el('c', { r: 'D4' }, [
            el('f', { t: 'shared', si: 0 }),
            el('v', null, '40')
          ])
        ])
      ])
    ])

    const rawBuf = buildRawXlsxArchive({
      sheets: [{ name: 'Data', xml: sheetXml }],
      styles: stylesXml,
      sharedStrings: sstXml,
      extraEntries: {
        'xl/charts/chart1.xml': '<chartSpace/>',
        'xl/pivotTables/pivotTable1.xml': '<pivotTableDefinition/>',
        'xl/vbaProject.bin': Buffer.from([0x01, 0x02, 0x03]),
        'xl/drawings/drawing1.xml':
          '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"><xdr:twoCellAnchor/></xdr:wsDr>'
      }
    })

    const { workbook, warnings } = await readXlsxBuffer(rawBuf)
    const sheet = workbook.sheets[0]!
    expect(sheet.cells.A1?.value).toBe('2026-03-15')
    expect(sheet.cells.A1?.display).toBe('2026-03-15')
    expect(sheet.cells.B1?.value).toBe('Inline Text')
    expect(sheet.cells.C1?.value).toBe('2026-07-04')
    expect(sheet.cells.D1?.value).toBe('#DIV/0!')
    expect(sheet.cells.A2?.value).toBe('Hello World')
    expect(sheet.cells.B2?.value).toBe('  padded\nline2  ')
    expect(sheet.cells.D2?.formula).toBe('=C2*$E$1+Sheet2!A2')
    expect(sheet.cells.D2?.value).toBe(20)
    expect(sheet.cells.D3?.formula).toBe('=C3*$E$1+Sheet2!A3')
    expect(sheet.cells.D3?.value).toBe(30)
    expect(sheet.cells.D4?.formula).toBe('=C4*$E$1+Sheet2!A4')
    expect(sheet.cells.D4?.value).toBe(40)
    expect(sheet.cells.E3?.formula).toBe('=CONCAT("A", "B")')
    expect(sheet.cells.E3?.value).toBe('AB')

    const codes = warnings.map((w) => w.code)
    expect(codes).toContain('charts')
    expect(codes).toContain('pivots')
    expect(codes).toContain('macros')
    expect(codes).toContain('drawings')
  })

  it('supports date1904 workbooks, theme/indexed colors, tints, and shared formula edge cases', async () => {
    const themeXml = el(
      'a:theme',
      { 'xmlns:a': 'http://schemas.openxmlformats.org/drawingml/2006/main', name: 'Custom' },
      [
        el('a:themeElements', null, [
          el('a:clrScheme', { name: 'Custom' }, [
            el('a:dk1', null, [el('a:sysClr', { val: 'windowText', lastClr: '000000' })]),
            el('a:lt1', null, [el('a:sysClr', { val: 'window', lastClr: 'FFFFFF' })]),
            el('a:dk2', null, [el('a:srgbClr', { val: '1F497D' })]),
            el('a:lt2', null, [el('a:srgbClr', { val: 'EEECE1' })]),
            el('a:accent1', null, [el('a:srgbClr', { val: '2563EB' })])
          ])
        ])
      ]
    )

    const stylesXml = el('styleSheet', { xmlns: NS_MAIN }, [
      el('fonts', { count: 3 }, [
        el('font', null, [
          el('sz', { val: 11 }),
          el('color', { theme: 1 }),
          el('name', { val: 'Calibri' })
        ]),
        // Theme accent1 color
        el('font', null, [
          el('b'),
          el('sz', { val: 12 }),
          el('color', { theme: 4 }),
          el('name', { val: 'Arial' })
        ]),
        // Indexed color 10 = #FF0000 in standard palette
        el('font', null, [
          el('color', { indexed: 10 }),
          el('name', { val: 'Calibri' })
        ])
      ]),
      el('fills', { count: 3 }, [
        el('fill', null, [el('patternFill', { patternType: 'none' })]),
        el('fill', null, [el('patternFill', { patternType: 'gray125' })]),
        // Fill with bgColor fallback when fgColor is absent
        el('fill', null, [
          el('patternFill', { patternType: 'solid' }, [el('bgColor', { rgb: 'FFFEF08A' })])
        ])
      ]),
      el('borders', { count: 1 }, [
        el('border', null, [el('left'), el('right'), el('top'), el('bottom'), el('diagonal')])
      ]),
      el('cellXfs', { count: 4 }, [
        el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0 }),
        // Date format (numFmtId 14)
        el('xf', { numFmtId: 14, fontId: 0, fillId: 0, borderId: 0, applyNumberFormat: 1 }),
        // Theme accent1 font + bgColor fill
        el('xf', { numFmtId: 0, fontId: 1, fillId: 2, borderId: 0, applyFont: 1, applyFill: 1 }),
        // Indexed font color
        el('xf', { numFmtId: 0, fontId: 2, fillId: 0, borderId: 0, applyFont: 1 })
      ])
    ])

    const sheetXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetData', null, [
        el('row', { r: 1 }, [
          // 44634 in 1904 date system = 2026-03-15
          el('c', { r: 'A1', s: 1 }, [el('v', null, '44634')]),
          // Theme accent1 + fill
          el('c', { r: 'B1', s: 2, t: 'inlineStr' }, [el('is', null, [el('t', null, 'Themed')])]),
          // Indexed red
          el('c', { r: 'C1', s: 3, t: 'inlineStr' }, [el('is', null, [el('t', null, 'Indexed')])]),
          // Unstyled default cell with fontId=0 theme=1 should NOT get spurious #000000 style
          el('c', { r: 'D1', s: 0, t: 'inlineStr' }, [el('is', null, [el('t', null, 'Plain')])])
        ])
      ])
    ])

    const rawBuf = buildRawXlsxArchive({
      sheets: [{ name: 'Dates1904', xml: sheetXml }],
      styles: stylesXml,
      workbookPr: { date1904: 1 },
      extraEntries: {
        'xl/theme/theme1.xml': serializeXml(themeXml, { declaration: true })
      },
      extraWbRels: [
        el('Relationship', {
          Id: 'rId99',
          Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme',
          Target: 'theme/theme1.xml'
        })
      ]
    })

    const { workbook } = await readXlsxBuffer(rawBuf)
    const sheet = workbook.sheets[0]!
    expect(sheet.cells.A1?.value).toBe('2026-03-15')
    expect(sheet.cells.B1?.style).toMatchObject({
      bold: true,
      color: '#2563EB',
      fill: '#FEF08A'
    })
    expect(sheet.cells.C1?.style?.color).toBe('#FF0000')
    expect(sheet.cells.D1?.style).toBeUndefined()

    // Direct unit check on shared formula shifter (anchors, string literals, functions, 2D shift)
    expect(shiftSharedFormula('SUM($A1:B$2)+LOG10(C1)+"A1"', 2, 1)).toBe(
      'SUM($A3:C$2)+LOG10(D3)+"A1"'
    )
    expect(shiftSharedFormula("'My Sheet'!A1+$B$1", 1, 2)).toBe("'My Sheet'!C2+$B$1")
  })

  it('patches existing .xlsx in place preserving untouched parts, sheets, borders, fonts, frozen panes, and metadata while cleaning calcChain', async () => {
    const origStyles = el('styleSheet', { xmlns: NS_MAIN }, [
      el('fonts', { count: 3 }, [
        el('font', null, [el('sz', { val: 11 }), el('name', { val: 'Calibri' })]),
        el('font', null, [el('b'), el('sz', { val: 16 }), el('name', { val: 'Georgia' })]),
        el('font', null, [el('sz', { val: 12 }), el('name', { val: 'Courier New' })])
      ]),
      el('fills', { count: 2 }, [
        el('fill', null, [el('patternFill', { patternType: 'none' })]),
        el('fill', null, [el('patternFill', { patternType: 'gray125' })])
      ]),
      el('borders', { count: 2 }, [
        el('border', null, [el('left'), el('right'), el('top'), el('bottom'), el('diagonal')]),
        el('border', null, [
          el('left'),
          el('right'),
          el('top'),
          el('bottom', { style: 'thick' }, [el('color', { rgb: 'FF000000' })]),
          el('diagonal')
        ])
      ]),
      el('cellXfs', { count: 3 }, [
        el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0, xfId: 0 }),
        el('xf', {
          numFmtId: 0,
          fontId: 1,
          fillId: 0,
          borderId: 1,
          xfId: 0,
          applyFont: 1,
          applyBorder: 1
        }),
        el('xf', { numFmtId: 0, fontId: 2, fillId: 0, borderId: 0, xfId: 0, applyFont: 1 })
      ])
    ])

    const origSst = el('sst', { xmlns: NS_MAIN, count: 2, uniqueCount: 2 }, [
      el('si', null, [el('t', null, 'Original Title')]),
      el('si', null, [el('t', null, 'Keep Me')])
    ])

    const summaryXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetViews', null, [el('sheetView', { tabSelected: 1, workbookViewId: 0 })]),
      el('sheetData', null, [
        el('row', { r: 1 }, [
          el('c', { r: 'A1', s: 1, t: 's' }, [el('v', null, '0')]),
          el('c', { r: 'B1' }, [el('v', null, '42')])
        ])
      ])
    ])

    const archiveXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetViews', null, [
        el('sheetView', { workbookViewId: 0 }, [
          el('pane', { ySplit: 1, topLeftCell: 'A2', activePane: 'bottomLeft', state: 'frozen' })
        ])
      ]),
      el('sheetData', null, [
        el('row', { r: 1 }, [el('c', { r: 'A1', s: 2, t: 's' }, [el('v', null, '1')])])
      ])
    ])

    const corePropsXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">' +
      '<dc:creator>Piframe Author</dc:creator></cp:coreProperties>'
    const untouchedChartPayload = '<c:chartSpace><c:title>Untouched Chart</c:title></c:chartSpace>'

    const origBytes = buildRawXlsxArchive({
      sheets: [
        { name: 'Summary', xml: summaryXml },
        { name: 'Archive', xml: archiveXml }
      ],
      styles: origStyles,
      sharedStrings: origSst,
      extraEntries: {
        'docProps/core.xml': corePropsXml,
        'xl/charts/chart1.xml': untouchedChartPayload,
        'xl/calcChain.xml': '<calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>'
      },
      extraWbRels: [
        el('Relationship', {
          Id: 'rId50',
          Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain',
          Target: 'calcChain.xml'
        })
      ],
      extraCtOverrides: [
        el('Override', {
          PartName: '/xl/calcChain.xml',
          ContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml'
        })
      ]
    })

    const { workbook } = await readXlsxBuffer(origBytes)

    // Edit Summary!A1, clear Summary!B1, reorder Archive first, and add a third sheet.
    const summary = workbook.sheets[0]!
    summary.cells.A1 = {
      ...summary.cells.A1,
      value: 'Updated Title',
      display: 'Updated Title'
    }
    delete summary.cells.B1

    const archive = workbook.sheets[1]!
    const patchedBytes = await writeXlsxBuffer(
      {
        activeSheetIndex: 1,
        sheets: [
          archive,
          summary,
          {
            name: 'NewSheet',
            cells: { A1: { value: 'Fresh', display: 'Fresh' } },
            merges: [],
            colWidths: {},
            rowHeights: {},
            rowCount: 1,
            colCount: 1
          }
        ]
      },
      origBytes
    )

    // Verify via native readback.
    const reread = await readXlsxBuffer(patchedBytes)
    expect(reread.workbook.activeSheetIndex).toBe(1)
    expect(reread.workbook.sheets.map((s) => s.name)).toEqual(['Archive', 'Summary', 'NewSheet'])
    expect(reread.workbook.sheets[0]?.cells.A1?.value).toBe('Keep Me')
    expect(reread.workbook.sheets[1]?.cells.A1?.value).toBe('Updated Title')
    expect(reread.workbook.sheets[1]?.cells.B1).toBeUndefined()
    expect(reread.workbook.sheets[2]?.cells.A1?.value).toBe('Fresh')

    // Verify raw archive entries & XML preservation.
    const zip = ZipArchive.fromBuffer(patchedBytes)
    expect(zip.readText('docProps/core.xml')).toBe(corePropsXml)
    expect(zip.readText('xl/charts/chart1.xml')).toBe(untouchedChartPayload)
    // Stale calcChain must be cleaned up on in-place patch.
    expect(zip.has('xl/calcChain.xml')).toBe(false)
    expect(zip.readText('[Content_Types].xml')).not.toContain('calcChain')
    expect(zip.readText('xl/_rels/workbook.xml.rels')).not.toContain('calcChain')

    const styleBook = StyleBook.fromXml(
      parseXml(zip.readText('xl/styles.xml')!),
      parseThemeColors(null)
    )

    const vArchive = getWorksheetRootByName(zip, 'Archive')
    expect(parseSheetPane(vArchive)).toMatchObject({ state: 'frozen', ySplit: 1 })
    const archiveA1Xf = Number(getAttr(findCellEl(vArchive, 'A1'), 's'))
    expect(styleBook.inspectCellXf(archiveA1Xf)?.font?.name).toBe('Courier New')
    expect(styleBook.inspectCellXf(archiveA1Xf)?.font?.size).toBe(12)

    const vSummary = getWorksheetRootByName(zip, 'Summary')
    const summaryA1Xf = Number(getAttr(findCellEl(vSummary, 'A1'), 's'))
    const summaryA1Style = styleBook.inspectCellXf(summaryA1Xf)
    expect(summaryA1Style?.font?.name).toBe('Georgia')
    expect(summaryA1Style?.font?.size).toBe(16)
    expect(summaryA1Style?.font?.bold).toBe(true)
    expect(summaryA1Style?.border?.bottom?.style).toBe('thick')
    expect(findCellEl(vSummary, 'B1')).toBeUndefined()

    const vNew = getWorksheetRootByName(zip, 'NewSheet')
    expect(findCellEl(vNew, 'A1')).toBeDefined()
  })

  it('clears removed styles, numFmt, and deleted cell styles during in-place .xlsx patch', async () => {
    const origStyles = el('styleSheet', { xmlns: NS_MAIN }, [
      el('numFmts', { count: 1 }, [el('numFmt', { numFmtId: 164, formatCode: '$#,##0.00' })]),
      el('fonts', { count: 3 }, [
        el('font', null, [el('sz', { val: 11 }), el('name', { val: 'Calibri' })]),
        el('font', null, [
          el('b'),
          el('i'),
          el('u'),
          el('sz', { val: 14 }),
          el('color', { rgb: 'FFFF0000' }),
          el('name', { val: 'Georgia' }),
          el('family', { val: 2 }),
          el('scheme', { val: 'minor' })
        ]),
        el('font', null, [el('b'), el('sz', { val: 11 }), el('name', { val: 'Calibri' })])
      ]),
      el('fills', { count: 4 }, [
        el('fill', null, [el('patternFill', { patternType: 'none' })]),
        el('fill', null, [el('patternFill', { patternType: 'gray125' })]),
        el('fill', null, [
          el('patternFill', { patternType: 'solid' }, [el('fgColor', { rgb: 'FFFFFF00' })])
        ]),
        el('fill', null, [
          el('patternFill', { patternType: 'solid' }, [el('fgColor', { rgb: 'FF00FF00' })])
        ])
      ]),
      el('borders', { count: 2 }, [
        el('border', null, [el('left'), el('right'), el('top'), el('bottom'), el('diagonal')]),
        el('border', null, [
          el('left'),
          el('right'),
          el('top'),
          el('bottom', { style: 'thin' }, [el('color', { rgb: 'FF000000' })]),
          el('diagonal', { style: 'thin' }, [el('color', { rgb: 'FF0000FF' })])
        ])
      ]),
      el('cellXfs', { count: 3 }, [
        el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0, xfId: 0 }),
        el(
          'xf',
          {
            numFmtId: 164,
            fontId: 1,
            fillId: 2,
            borderId: 1,
            xfId: 0,
            applyNumberFormat: 1,
            applyFont: 1,
            applyFill: 1,
            applyBorder: 1,
            applyAlignment: 1
          },
          [
            el('alignment', {
              horizontal: 'center',
              vertical: 'top',
              wrapText: 1,
              textRotation: 45,
              shrinkToFit: 1
            })
          ]
        ),
        el('xf', {
          numFmtId: 0,
          fontId: 2,
          fillId: 3,
          borderId: 0,
          xfId: 0,
          applyFont: 1,
          applyFill: 1
        })
      ])
    ])

    const origSst = el('sst', { xmlns: NS_MAIN, count: 1, uniqueCount: 1 }, [
      el('si', null, [el('t', null, 'Delete Me')])
    ])

    const sheetXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetData', null, [
        el('row', { r: 1 }, [
          el('c', { r: 'A1', s: 1 }, [el('v', null, '1234.5')]),
          el('c', { r: 'B1', s: 2, t: 's' }, [el('v', null, '0')])
        ])
      ])
    ])

    const origBytes = buildRawXlsxArchive({
      sheets: [{ name: 'Sheet1', xml: sheetXml }],
      styles: origStyles,
      sharedStrings: origSst
    })

    const { workbook } = await readXlsxBuffer(origBytes)
    expect(workbook.sheets[0]?.cells.A1?.style).toMatchObject({
      bold: true,
      italic: true,
      underline: true,
      color: '#FF0000',
      fill: '#FFFF00',
      align: 'center',
      wrap: true,
      numFmt: '$#,##0.00'
    })

    // Remove all modeled styles from A1 (matching operations.ts deleting cell.style) and delete B1.
    const sheet = workbook.sheets[0]!
    sheet.cells.A1 = { value: 1234.5, display: '1234.5' }
    delete sheet.cells.B1

    const patchedBytes = await writeXlsxBuffer(workbook, origBytes)
    const reread = await readXlsxBuffer(patchedBytes)
    expect(reread.workbook.sheets[0]?.cells.A1?.style).toBeUndefined()
    expect(reread.workbook.sheets[0]?.cells.B1).toBeUndefined()

    // Verify unmodeled font family/scheme, alignment textRotation/shrinkToFit, and diagonal border on A1 survived while modeled styles & numFmt cleared.
    const zip = ZipArchive.fromBuffer(patchedBytes)
    const styleBook = StyleBook.fromXml(parseXml(zip.readText('xl/styles.xml')!))
    const rawSheet = getWorksheetRootByName(zip, 'Sheet1')
    const a1El = findCellEl(rawSheet, 'A1')
    const a1XfIdx = Number(getAttr(a1El, 's'))
    const a1Style = styleBook.inspectCellXf(a1XfIdx)!

    expect(a1Style.font?.name).toBe('Calibri')
    expect(a1Style.font?.size).toBe(11)
    expect(a1Style.font?.bold).toBe(false)
    expect(a1Style.font?.italic).toBe(false)
    expect(a1Style.font?.underline).toBe(false)
    expect(a1Style.font?.color).toBeUndefined()
    expect(a1Style.fill?.patternType).toBe('none')
    expect(a1Style.numFmt === undefined || a1Style.numFmt === 'General').toBe(true)
    expect(a1Style.border?.bottom).toBeUndefined()
    expect(a1Style.border?.diagonal?.style).toBe('thin')
    expect(a1Style.xf.alignment?.vertical).toBeUndefined()
    expect(a1Style.xf.alignment?.horizontal).toBeUndefined()
    const rawStylesXml = zip.readText('xl/styles.xml')!
    expect(rawStylesXml).toContain('textRotation="45"')
    expect(rawStylesXml).toContain('shrinkToFit="1"')
    expect(a1Style.xf.alignment?.wrapText).toBe(false)

    // B1 had no unmodeled styles left and was deleted, so its <c> element is removed cleanly.
    expect(findCellEl(rawSheet, 'B1')).toBeUndefined()
  })

  it('round-trips legacy .xls (BIFF8) files natively with values, formulas, styles, colors, fills, merges, and dimensions', () => {
    const input: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'LegacySheet',
          rowCount: 5,
          colCount: 3,
          colWidths: { 0: 144, 1: 112 },
          rowHeights: { 0: 32, 1: 24 },
          merges: [{ startRow: 0, startCol: 0, endRow: 0, endCol: 1 }],
          cells: {
            A1: {
              value: 'Sales Report',
              display: 'Sales Report',
              style: {
                bold: true,
                italic: true,
                underline: true,
                color: '#FFFFFF',
                fill: '#1E3A8A',
                align: 'center',
                wrap: true
              }
            },
            A2: { value: 100, display: '100', style: { numFmt: '#,##0', align: 'right' } },
            B2: { value: 250, display: '250', style: { numFmt: '#,##0' } },
            C2: { formula: '=A2+B2', value: 350, display: '350', style: { bold: true } }
          }
        }
      ]
    }

    const xlsBuf = writeXlsBuffer(input)
    // BIFF8/OLE2 magic header: D0 CF 11 E0 A1 B1 1A E1
    expect(xlsBuf.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))).toBe(true)

    const { workbook, warnings } = readXlsBuffer(xlsBuf)
    expect(warnings.some((w) => w.code === 'legacy-xls')).toBe(true)
    expect(workbook.sheets.length).toBe(1)

    const sheet = workbook.sheets[0]!
    expect(sheet.name).toBe('LegacySheet')
    expect(sheet.cells.A1?.value).toBe('Sales Report')
    expect(sheet.cells.A1?.style).toMatchObject({
      bold: true,
      italic: true,
      underline: true,
      color: '#FFFFFF',
      fill: '#1E3A8A',
      align: 'center',
      wrap: true
    })
    expect(sheet.cells.A2?.value).toBe(100)
    expect(sheet.cells.A2?.style?.numFmt).toBe('#,##0')
    expect(sheet.cells.A2?.style?.align).toBe('right')
    expect(sheet.cells.B2?.value).toBe(250)
    expect(sheet.cells.C2?.formula).toBe('=A2+B2')
    expect(sheet.cells.C2?.value).toBe(350)
    expect(sheet.cells.C2?.style?.bold).toBe(true)
    expect(sheet.merges).toEqual([{ startRow: 0, startCol: 0, endRow: 0, endCol: 1 }])
    expect(sheet.colWidths[0]).toBe(144)
    expect(sheet.colWidths[1]).toBe(112)
    expect(sheet.rowHeights[0]).toBe(32)
    expect(sheet.rowHeights[1]).toBe(24)
  })

  it('creates valid empty .xlsx and .xls buffers and project files', async () => {
    const emptyXlsx = await createEmptyXlsxBuffer()
    const zip = ZipArchive.fromBuffer(emptyXlsx)
    expect(zip.has('[Content_Types].xml')).toBe(true)
    expect(zip.has('_rels/.rels')).toBe(true)
    expect(zip.has('xl/workbook.xml')).toBe(true)
    expect(zip.has('xl/_rels/workbook.xml.rels')).toBe(true)
    expect(zip.has('xl/styles.xml')).toBe(true)
    expect(zip.has('xl/sharedStrings.xml')).toBe(true)
    expect(zip.has('xl/worksheets/sheet1.xml')).toBe(true)
    const wbRoot = parseXml(zip.readText('xl/workbook.xml')!)
    expect(getAttr(findDescendant(wbRoot, 'sheet'), 'name')).toBe('Sheet1')
    expect(getText(findDescendant(parseXml(zip.readText('xl/sharedStrings.xml')!), 'sst'))).toBe('')

    const parsedXlsx = await readXlsxBuffer(emptyXlsx)
    expect(parsedXlsx.workbook.sheets[0]?.name).toBe('Sheet1')

    const emptyXls = createEmptyXlsBuffer()
    const parsedXls = readXlsBuffer(emptyXls)
    expect(parsedXls.workbook.sheets[0]?.name).toBe('Sheet1')

    const project = makeTempProject()
    await createEmptyOfficeFile(path.join(project, 'blank.xlsx'))
    await createEmptyOfficeFile(path.join(project, 'blank.xls'))

    const r1 = await readOfficeFile(project, 'blank.xlsx')
    const r2 = await readOfficeFile(project, 'blank.xls')
    expect(r1.kind).toBe('spreadsheet')
    expect(r2.kind).toBe('spreadsheet')
  })

  it('enforces SHA-256 conflict detection, converts .xls to .xlsx, saves copy, and extracts Markdown', async () => {
    const project = makeTempProject()
    const workbook: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'Revenue',
          rowCount: 3,
          colCount: 2,
          colWidths: {},
          rowHeights: {},
          merges: [],
          cells: {
            A1: { value: 'Item', display: 'Item' },
            B1: { value: 'Amount', display: 'Amount' },
            A2: { value: 'Widget', display: 'Widget' },
            B2: { value: 50, display: '50' },
            A3: { value: 'Total', display: 'Total' },
            B3: { formula: '=SUM(B2:B2)', value: 50, display: '50' }
          }
        }
      ]
    }

    const w1 = await writeOfficeSpreadsheet(project, 'finance/rev.xlsx', workbook)
    expect(w1.status).toBe('ok')
    if (w1.status !== 'ok') {
      throw new Error('Expected w1 to succeed')
    }

    // External modification causes conflict when saving with stale hash.
    const conflict = await writeOfficeSpreadsheet(
      project,
      'finance/rev.xlsx',
      workbook,
      '1111111111111111111111111111111111111111111111111111111111111111'
    )
    expect(conflict.status).toBe('conflict')
    if (conflict.status === 'conflict') {
      expect(conflict.diskHash).toBe(w1.hash)
    }

    const w2 = await writeOfficeSpreadsheet(project, 'finance/rev.xlsx', workbook, w1.hash)
    expect(w2.status).toBe('ok')

    // Markdown plain-text extraction for AI read tool
    const md = await extractOfficePlainText(path.join(project, 'finance/rev.xlsx'))
    expect(md).toContain('## Sheet: Revenue')
    expect(md).toContain('| Item | Amount |')
    expect(md).toContain('| Widget | 50 |')
    expect(md).toContain('B3: `=SUM(B2:B2)`')

    // Legacy .xls -> .xlsx conversion
    const xlsBytes = writeXlsBuffer(workbook)
    writeFileSync(path.join(project, 'finance/legacy.xls'), xlsBytes)
    const converted = await convertOfficeToModern(project, 'finance/legacy.xls')
    expect(converted.relPath).toBe('finance/legacy.xlsx')
    const convertedRead = await readOfficeFile(project, converted.relPath)
    expect(convertedRead.kind).toBe('spreadsheet')
    if (convertedRead.kind === 'spreadsheet') {
      expect(convertedRead.format).toBe('xlsx')
      expect(convertedRead.workbook.sheets[0]?.cells.A2?.value).toBe('Widget')
      expect(convertedRead.workbook.sheets[0]?.cells.B3?.formula).toBe('=SUM(B2:B2)')
      expect(convertedRead.workbook.sheets[0]?.cells.B3?.value).toBe(50)
    }

    // Save copy
    const copy = await saveOfficeCopy(project, 'finance/rev.xlsx', {
      kind: 'spreadsheet',
      workbook
    })
    expect(copy.relPath).toBe('finance/rev (copy).xlsx')
    expect(existsSync(path.join(project, copy.relPath))).toBe(true)
    expect(readFileSync(path.join(project, copy.relPath)).byteLength).toBeGreaterThan(500)
  })

  it('ignores empty placeholder wsDr drawings and omits default black text on unfilled cells', async () => {
    const stylesXml = el('styleSheet', { xmlns: NS_MAIN }, [
      el('fonts', { count: 3 }, [
        el('font', null, [
          el('sz', { val: 10 }),
          el('color', { rgb: 'FF000000' }),
          el('name', { val: 'Arial' })
        ]),
        el('font', null, [el('color', { theme: 1 }), el('name', { val: 'Arial' })]),
        el('font', null, [el('b'), el('color', { rgb: 'FF000000' }), el('name', { val: 'Arial' })])
      ]),
      el('fills', { count: 3 }, [
        el('fill', null, [el('patternFill', { patternType: 'none' })]),
        el('fill', null, [el('patternFill', { patternType: 'gray125' })]),
        el('fill', null, [
          el('patternFill', { patternType: 'solid' }, [el('fgColor', { rgb: 'FFFEF3C7' })])
        ])
      ]),
      el('borders', { count: 1 }, [el('border')]),
      el('cellXfs', { count: 4 }, [
        el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0, xfId: 0 }),
        el('xf', { numFmtId: 0, fontId: 1, fillId: 0, borderId: 0, xfId: 0, applyFont: 1 }),
        el('xf', { numFmtId: 0, fontId: 2, fillId: 0, borderId: 0, xfId: 0, applyFont: 1 }),
        el('xf', {
          numFmtId: 0,
          fontId: 0,
          fillId: 2,
          borderId: 0,
          xfId: 0,
          applyFont: 1,
          applyFill: 1
        })
      ])
    ])

    const sheetXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetData', null, [
        el('row', { r: 1 }, [
          el('c', { r: 'A1', s: 0 }, [el('v', null, '10')]),
          el('c', { r: 'B1', s: 1 }, [el('v', null, '20')]),
          el('c', { r: 'C1', s: 2 }, [el('v', null, '30')]),
          el('c', { r: 'D1', s: 3 }, [el('v', null, '40')])
        ])
      ])
    ])

    const rawBuf = buildRawXlsxArchive({
      sheets: [{ name: 'Sheet1', xml: sheetXml }],
      styles: stylesXml,
      extraEntries: {
        'xl/drawings/drawing1.xml':
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"/>',
        'xl/drawings/_rels/drawing1.xml.rels':
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'
      }
    })

    const { workbook, warnings } = await readXlsxBuffer(rawBuf)
    expect(warnings.map((w) => w.code)).not.toContain('drawings')

    const sheet = workbook.sheets[0]!
    expect(sheet.cells.A1?.style).toBeUndefined()
    expect(sheet.cells.B1?.style).toBeUndefined()
    expect(sheet.cells.C1?.style).toEqual({ bold: true })
    expect(sheet.cells.D1?.style).toEqual({ color: '#000000', fill: '#FEF3C7' })
  })
})


describe('xlsx dataValidations round-trip and patching', () => {
  it('round-trips standard dataValidations with all fields and verifies inverted showDropDown XML semantics', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Tasks',
          cells: {
            A1: { value: 'Status', display: 'Status' },
            A2: { value: 'Open', display: 'Open' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 10,
          colCount: 5,
          dataValidations: [
            {
              ranges: [
                { startRow: 1, startCol: 0, endRow: 20, endCol: 0 },
                { startRow: 1, startCol: 2, endRow: 20, endCol: 2 }
              ],
              type: 'list',
              formula1: '"Urgent!,Normal,Low"',
              allowBlank: true,
              showDropDown: true,
              showInputMessage: true,
              promptTitle: 'Choose status',
              prompt: 'Pick one option',
              showErrorMessage: true,
              errorStyle: 'stop',
              errorTitle: 'Bad Status',
              error: 'Must be Urgent!, Normal, or Low'
            },
            {
              ranges: [{ startRow: 1, startCol: 1, endRow: 20, endCol: 1 }],
              type: 'list',
              formula1: '"Yes,No"',
              allowBlank: false,
              showDropDown: false,
              showErrorMessage: true,
              errorStyle: 'warning',
              errorTitle: 'Check',
              error: 'Expected Yes or No'
            },
            {
              ranges: [{ startRow: 1, startCol: 3, endRow: 20, endCol: 3 }],
              type: 'whole',
              operator: 'between',
              formula1: '1',
              formula2: '100',
              allowBlank: true,
              showErrorMessage: true,
              errorStyle: 'information'
            },
            {
              ranges: [{ startRow: 1, startCol: 4, endRow: 20, endCol: 4 }],
              type: 'custom',
              formula1: 'E2>0',
              allowBlank: false,
              showErrorMessage: true,
              errorStyle: 'stop'
            }
          ]
        }
      ]
    }

    const buf = await writeXlsxBuffer(wb)
    const zip = await ZipArchive.fromBuffer(buf)
    const wsXml = zip.readText('xl/worksheets/sheet1.xml')!
    const wsRoot = parseXml(wsXml)
    const dvs = findChild(wsRoot, 'dataValidations')
    expect(dvs).toBeDefined()
    const dvEls = findChildren(dvs!, 'dataValidation')
    expect(dvEls).toHaveLength(4)

    // Review Focus #1 & #2: showDropDown: true omits showDropDown="1", quoted "Urgent!" stays in standard <dataValidations>
    expect(getAttr(dvEls[0]!, 'showDropDown')).toBeUndefined()
    expect(getAttr(dvEls[0]!, 'sqref')).toBe('A2:A21 C2:C21')
    expect(findChild(wsRoot, 'extLst')).toBeUndefined()

    // Review Focus #1: showDropDown: false emits showDropDown="1"
    expect(getAttr(dvEls[1]!, 'showDropDown')).toBe('1')
    expect(getAttr(dvEls[1]!, 'errorStyle')).toBe('warning')

    const { workbook: roundTripped } = await readXlsxBuffer(buf)
    const rules = roundTripped.sheets[0]!.dataValidations!
    expect(rules).toHaveLength(4)
    expect(rules[0]).toMatchObject({
      ranges: [
        { startRow: 1, startCol: 0, endRow: 20, endCol: 0 },
        { startRow: 1, startCol: 2, endRow: 20, endCol: 2 }
      ],
      type: 'list',
      formula1: '"Urgent!,Normal,Low"',
      allowBlank: true,
      showDropDown: true,
      showInputMessage: true,
      promptTitle: 'Choose status',
      prompt: 'Pick one option',
      showErrorMessage: true,
      errorStyle: 'stop',
      errorTitle: 'Bad Status',
      error: 'Must be Urgent!, Normal, or Low'
    })
    expect(rules[1]).toMatchObject({
      type: 'list',
      formula1: '"Yes,No"',
      allowBlank: false,
      showDropDown: false,
      errorStyle: 'warning'
    })
    expect(rules[2]).toMatchObject({
      type: 'whole',
      operator: 'between',
      formula1: '1',
      formula2: '100',
      errorStyle: 'information'
    })
    expect(rules[3]).toMatchObject({
      type: 'custom',
      formula1: 'E2>0',
      allowBlank: false
    })
  })

  it('round-trips cross-sheet x14:dataValidations and preserves sibling <ext> entries on in-place patch', async () => {
    const sparklineExtUri = '{05C60535-1F16-4fd2-B633-F4F36F0B64E0}'
    const sheetXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetData', null, [el('row', { r: 1 }, [el('c', { r: 'A1' }, [el('v', null, '1')])])]),
      el('extLst', null, [
        el('ext', { uri: sparklineExtUri }, [el('x14:sparklineGroups')])
      ])
    ])
    const listsXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetData', null, [
        el('row', { r: 1 }, [el('c', { r: 'A1', t: 'inlineStr' }, [el('is', null, [el('t', null, 'Alpha')])])])
      ])
    ])
    const baseBuf = buildRawXlsxArchive({
      sheets: [
        { name: 'Main', xml: sheetXml },
        { name: 'Lists', xml: listsXml }
      ]
    })

    const { workbook } = await readXlsxBuffer(baseBuf)
    workbook.sheets[0]!.dataValidations = [
      {
        ranges: [{ startRow: 1, startCol: 1, endRow: 20, endCol: 1 }],
        type: 'list',
        formula1: 'Lists!$A$1:$A$5',
        allowBlank: true,
        showDropDown: true,
        showErrorMessage: true,
        errorStyle: 'stop'
      },
      {
        ranges: [{ startRow: 1, startCol: 2, endRow: 20, endCol: 2 }],
        type: 'list',
        formula1: 'Lists!$B$1:$B$5',
        allowBlank: true,
        showDropDown: false,
        showErrorMessage: true
      }
    ]

    const patchedBuf = await writeXlsxBuffer(workbook, baseBuf)
    const zip = await ZipArchive.fromBuffer(patchedBuf)
    const wsRoot = parseXml(zip.readText('xl/worksheets/sheet1.xml')!)

    // Cross-sheet rules must NOT be emitted in standard <dataValidations>
    expect(findChild(wsRoot, 'dataValidations')).toBeUndefined()

    // Sibling sparklines <ext> preserved alongside x14:dataValidations <ext>
    const extLst = findChild(wsRoot, 'extLst')
    expect(extLst).toBeDefined()
    const exts = findChildren(extLst!, 'ext')
    expect(exts).toHaveLength(2)
    expect(exts.some((e) => getAttr(e, 'uri') === sparklineExtUri)).toBe(true)
    const x14Ext = exts.find(
      (e) => getAttr(e, 'uri')?.toUpperCase() === '{CCE6A557-97BC-4B89-ADB6-D9C93CAAB3DF}'
    )
    expect(x14Ext).toBeDefined()

    const { workbook: reread } = await readXlsxBuffer(patchedBuf)
    expect(reread.sheets[0]!.dataValidations).toHaveLength(2)
    expect(reread.sheets[0]!.dataValidations![0]).toMatchObject({
      type: 'list',
      formula1: 'Lists!$A$1:$A$5',
      showDropDown: true,
      allowBlank: true
    })
    expect(reread.sheets[0]!.dataValidations![1]).toMatchObject({
      type: 'list',
      formula1: 'Lists!$B$1:$B$5',
      showDropDown: false
    })

    // Removing cross-sheet validations leaves sibling <ext> intact
    reread.sheets[0]!.dataValidations = undefined
    const clearedBuf = await writeXlsxBuffer(reread, patchedBuf)
    const clearedZip = await ZipArchive.fromBuffer(clearedBuf)
    const clearedRoot = parseXml(clearedZip.readText('xl/worksheets/sheet1.xml')!)
    const remainingExts = findChildren(findChild(clearedRoot, 'extLst')!, 'ext')
    expect(remainingExts).toHaveLength(1)
    expect(getAttr(remainingExts[0]!, 'uri')).toBe(sparklineExtUri)
  })

  it('round-trips full-column and full-row sqref without inflating sheet rowCount or colCount', async () => {
    const sheetXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetData', null, [el('row', { r: 1 }, [el('c', { r: 'A1' }, [el('v', null, '1')])])]),
      el('dataValidations', { count: 1 }, [
        el('dataValidation', { type: 'list', allowBlank: '1', sqref: 'B:B 2:2' }, [
          el('formula1', null, '"Yes,No"')
        ])
      ])
    ])
    const rawBuf = buildRawXlsxArchive({ sheets: [{ name: 'Sheet1', xml: sheetXml }] })
    const { workbook } = await readXlsxBuffer(rawBuf)
    const sheet = workbook.sheets[0]!
    // Review Focus #3: must not inflate rowCount/colCount
    expect(sheet.rowCount).toBeLessThan(100)
    expect(sheet.colCount).toBeLessThan(100)
    expect(sheet.dataValidations).toHaveLength(1)

    const outBuf = await writeXlsxBuffer(workbook, rawBuf)
    const outZip = await ZipArchive.fromBuffer(outBuf)
    const outRoot = parseXml(outZip.readText('xl/worksheets/sheet1.xml')!)
    const dvEl = findChildren(findChild(outRoot, 'dataValidations')!, 'dataValidation')[0]!
    expect(getAttr(dvEl, 'sqref')).toBe('B:B 2:2')
  })

  it('preserves showErrorMessage: false when omitted or "0" in OOXML without mutating to "1" on save', async () => {
    const sheetXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetData', null, [el('row', { r: 1 }, [el('c', { r: 'A1' }, [el('v', null, 'Yes')])])]),
      el('dataValidations', { count: 2 }, [
        el('dataValidation', { type: 'list', allowBlank: '1', sqref: 'A1' }, [
          el('formula1', null, '"Yes,No"')
        ]),
        el('dataValidation', { type: 'list', showErrorMessage: '0', sqref: 'A2' }, [
          el('formula1', null, '"Yes,No"')
        ])
      ])
    ])
    const rawBuf = buildRawXlsxArchive({ sheets: [{ name: 'Sheet1', xml: sheetXml }] })
    const { workbook } = await readXlsxBuffer(rawBuf)
    expect(workbook.sheets[0]!.dataValidations![0]!.showErrorMessage).toBe(false)
    expect(workbook.sheets[0]!.dataValidations![1]!.showErrorMessage).toBe(false)

    const savedBuf = await writeXlsxBuffer(workbook, rawBuf)
    const savedZip = await ZipArchive.fromBuffer(savedBuf)
    const savedRoot = parseXml(savedZip.readText('xl/worksheets/sheet1.xml')!)
    const savedDvs = findChildren(findChild(savedRoot, 'dataValidations')!, 'dataValidation')
    expect(getAttr(savedDvs[0]!, 'showErrorMessage')).toBeUndefined()
    expect(getAttr(savedDvs[1]!, 'showErrorMessage')).toBeUndefined()
  })
})


describe('xlsx freezePane and hiddenCols round-trip and patching', () => {
  it('round-trips frozen top row, frozen first col, frozen both, and unfreezing on in-place patch', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'TopRow',
          cells: { A1: { value: 'H1', display: 'H1' } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 10,
          colCount: 5,
          freezePane: { rows: 1, cols: 0 }
        },
        {
          name: 'FirstCol',
          cells: { A1: { value: 'H1', display: 'H1' } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 10,
          colCount: 5,
          freezePane: { rows: 0, cols: 1 }
        },
        {
          name: 'Both',
          cells: { A1: { value: 'H1', display: 'H1' } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 10,
          colCount: 5,
          freezePane: { rows: 2, cols: 3 }
        }
      ]
    }

    const buf = await writeXlsxBuffer(wb)
    const zip = await ZipArchive.fromBuffer(buf)

    const ws1 = parseXml(zip.readText('xl/worksheets/sheet1.xml')!)
    const pane1 = findDescendant(ws1, 'pane')!
    expect(getAttr(pane1, 'state')).toBe('frozen')
    expect(getAttr(pane1, 'ySplit')).toBe('1')
    expect(getAttr(pane1, 'xSplit')).toBeUndefined()
    expect(getAttr(pane1, 'topLeftCell')).toBe('A2')
    expect(getAttr(pane1, 'activePane')).toBe('bottomLeft')

    const ws2 = parseXml(zip.readText('xl/worksheets/sheet2.xml')!)
    const pane2 = findDescendant(ws2, 'pane')!
    expect(getAttr(pane2, 'state')).toBe('frozen')
    expect(getAttr(pane2, 'xSplit')).toBe('1')
    expect(getAttr(pane2, 'ySplit')).toBeUndefined()
    expect(getAttr(pane2, 'topLeftCell')).toBe('B1')
    expect(getAttr(pane2, 'activePane')).toBe('topRight')

    const ws3 = parseXml(zip.readText('xl/worksheets/sheet3.xml')!)
    const pane3 = findDescendant(ws3, 'pane')!
    expect(getAttr(pane3, 'xSplit')).toBe('3')
    expect(getAttr(pane3, 'ySplit')).toBe('2')
    expect(getAttr(pane3, 'topLeftCell')).toBe('D3')
    expect(getAttr(pane3, 'activePane')).toBe('bottomRight')

    const { workbook: reread } = await readXlsxBuffer(buf)
    expect(reread.sheets[0]!.freezePane).toEqual({ rows: 1, cols: 0 })
    expect(reread.sheets[1]!.freezePane).toEqual({ rows: 0, cols: 1 })
    expect(reread.sheets[2]!.freezePane).toEqual({ rows: 2, cols: 3 })

    // Unfreezing removes <pane> and pane-qualified <selection> on in-place patch
    delete reread.sheets[2]!.freezePane
    const unfrozenBuf = await writeXlsxBuffer(reread, buf)
    const unfrozenZip = await ZipArchive.fromBuffer(unfrozenBuf)
    const unfrozenWs3 = parseXml(unfrozenZip.readText('xl/worksheets/sheet3.xml')!)
    expect(findDescendant(unfrozenWs3, 'pane')).toBeUndefined()
    const selections = findChildren(findDescendant(unfrozenWs3, 'sheetView')!, 'selection')
    expect(selections.some((s) => getAttr(s, 'pane') !== undefined)).toBe(false)
  })

  it('does not misread non-frozen split panes (twips) as freezePane and preserves them on patch', async () => {
    const splitSheetXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetViews', null, [
        el('sheetView', { workbookViewId: 0 }, [
          el('pane', { state: 'split', xSplit: 2400, ySplit: 1200, topLeftCell: 'C5' })
        ])
      ]),
      el('sheetData', null, [el('row', { r: 1 }, [el('c', { r: 'A1' }, [el('v', null, '1')])])])
    ])
    const defaultStateSplitXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetViews', null, [
        el('sheetView', { workbookViewId: 0 }, [el('pane', { xSplit: 2400, ySplit: 1200 })])
      ]),
      el('sheetData', null, [el('row', { r: 1 }, [el('c', { r: 'A1' }, [el('v', null, '2')])])])
    ])

    const rawBuf = buildRawXlsxArchive({
      sheets: [
        { name: 'ExplicitSplit', xml: splitSheetXml },
        { name: 'OmittedStateSplit', xml: defaultStateSplitXml }
      ]
    })

    // Review Focus #1: neither should be misread as frozen rows/cols
    const { workbook } = await readXlsxBuffer(rawBuf)
    expect(workbook.sheets[0]!.freezePane).toBeUndefined()
    expect(workbook.sheets[1]!.freezePane).toBeUndefined()

    const patchedBuf = await writeXlsxBuffer(workbook, rawBuf)
    const patchedZip = await ZipArchive.fromBuffer(patchedBuf)
    const patchedPane1 = findDescendant(parseXml(patchedZip.readText('xl/worksheets/sheet1.xml')!), 'pane')
    const patchedPane2 = findDescendant(parseXml(patchedZip.readText('xl/worksheets/sheet2.xml')!), 'pane')
    expect(getAttr(patchedPane1!, 'state')).toBe('split')
    expect(getAttr(patchedPane1!, 'ySplit')).toBe('1200')
    expect(getAttr(patchedPane2!, 'xSplit')).toBe('2400')
  })

  it('round-trips hiddenCols without width, splits multi-col spans on unhide, coalesces, and preserves trailing spans > 1024', async () => {
    const sheetXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('cols', null, [
        el('col', { min: 3, max: 3, hidden: 1 }),
        el('col', { min: 5, max: 7, width: 14, customWidth: 1, hidden: 1 }),
        el('col', { min: 11, max: 16384, hidden: 1 })
      ]),
      el('sheetData', null, [el('row', { r: 1 }, [el('c', { r: 'A1' }, [el('v', null, '1')])])])
    ])
    const rawBuf = buildRawXlsxArchive({ sheets: [{ name: 'Sheet1', xml: sheetXml }] })

    // Review Focus #2 + trailing span rule
    const { workbook } = await readXlsxBuffer(rawBuf)
    expect(workbook.sheets[0]!.hiddenCols).toEqual([2, 4, 5, 6])

    // Unhide col F (index 5, 1-based col 6) inside 5..7 span, and hide newly adjacent cols [1, 2, 3]
    workbook.sheets[0]!.hiddenCols = [1, 2, 3, 4, 6]
    const patchedBuf = await writeXlsxBuffer(workbook, rawBuf)
    const patchedZip = await ZipArchive.fromBuffer(patchedBuf)
    const colsEl = findChild(parseXml(patchedZip.readText('xl/worksheets/sheet1.xml')!), 'cols')!
    const colEls = findChildren(colsEl, 'col')

    // Trailing span 11..16384 preserved untouched
    const trailing = colEls.find((c) => getAttr(c, 'min') === '11' && getAttr(c, 'max') === '16384')
    expect(trailing).toBeDefined()
    expect(getAttr(trailing!, 'hidden')).toBe('1')

    // Split col 6 (index 5) keeps width="14" without hidden="1"
    const col6 = colEls.find((c) => getAttr(c, 'min') === '6' && getAttr(c, 'max') === '6')
    expect(col6).toBeDefined()
    expect(getAttr(col6!, 'hidden')).toBeUndefined()
    expect(getAttr(col6!, 'width')).toBe('14')

    // Newly hidden cols 2..4 (indices 1,2,3) coalesced with valid width and hidden="1"
    const coalesced = colEls.find((c) => getAttr(c, 'min') === '2' && getAttr(c, 'max') === '4')
    expect(coalesced).toBeDefined()
    expect(getAttr(coalesced!, 'hidden')).toBe('1')
    expect(Number(getAttr(coalesced!, 'width'))).toBeGreaterThan(0)

    const { workbook: reread } = await readXlsxBuffer(patchedBuf)
    expect(reread.sheets[0]!.hiddenCols).toEqual([1, 2, 3, 4, 6])
  })
})

describe('xlsx rich styling, borders, and merged-cell perimeter round-trip', () => {
  it('round-trips strike, fontSize, fontFamily, valign, indent, and all 6 border styles with sparse default fonts', async () => {
    const wb: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'Styled',
          cells: {
            A1: { value: 'Plain' },
            B1: {
              value: 'Header',
              style: {
                bold: true,
                strike: true,
                fontSize: 16,
                fontFamily: 'Georgia',
                valign: 'top',
                indent: 2,
                borders: {
                  top: { style: 'thin' },
                  right: { style: 'medium', color: '#2563EB' },
                  bottom: { style: 'double', color: '#111827' },
                  left: { style: 'dashed', color: '#EF4444' }
                }
              }
            },
            C1: {
              value: 'Middle',
              style: {
                valign: 'middle',
                borders: {
                  top: { style: 'thick' },
                  bottom: { style: 'dotted' }
                }
              }
            },
            D1: {
              value: 'Bottom',
              style: { valign: 'bottom' }
            }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 10,
          colCount: 6
        }
      ]
    }

    const buf = await writeXlsxBuffer(wb)
    const { workbook: reread } = await readXlsxBuffer(buf)
    const sheet = reread.sheets[0]!

    // Default cell remains completely sparse (no default fontFamily/fontSize bloat)
    expect(sheet.cells.A1?.style).toBeUndefined()
    expect(sheet.cells.B1?.style).toEqual({
      bold: true,
      strike: true,
      fontSize: 16,
      fontFamily: 'Georgia',
      valign: 'top',
      indent: 2,
      borders: {
        top: { style: 'thin' },
        right: { style: 'medium', color: '#2563EB' },
        bottom: { style: 'double', color: '#111827' },
        left: { style: 'dashed', color: '#EF4444' }
      }
    })
    expect(sheet.cells.C1?.style).toEqual({
      valign: 'middle',
      borders: {
        top: { style: 'thick' },
        bottom: { style: 'dotted' }
      }
    })
    expect(sheet.cells.D1?.style).toEqual({ valign: 'bottom' })

    // Verify OOXML uses vertical="center" for valign="middle"
    const zip = ZipArchive.fromBuffer(buf)
    const stylesXml = zip.readText('xl/styles.xml')!
    expect(stylesXml).toContain('vertical="center"')
    expect(stylesXml).toContain('indent="2"')
  })

  it('preserves untouched unmodeled border sides (slantDashDot + theme tint) and diagonal borders on single-side edits', async () => {
    // Review Focus #2
    const origStyles = el('styleSheet', { xmlns: NS_MAIN }, [
      el('fonts', { count: 1 }, [el('font', null, [el('sz', { val: 11 }), el('name', { val: 'Calibri' })])]),
      el('fills', { count: 2 }, [
        el('fill', null, [el('patternFill', { patternType: 'none' })]),
        el('fill', null, [el('patternFill', { patternType: 'gray125' })])
      ]),
      el('borders', { count: 2 }, [
        el('border', null, [el('left'), el('right'), el('top'), el('bottom'), el('diagonal')]),
        el('border', { diagonalUp: 1 }, [
          el('left', { style: 'slantDashDot' }, [el('color', { theme: 4, tint: '0.4' })]),
          el('right'),
          el('top'),
          el('bottom'),
          el('diagonal', { style: 'thin' }, [el('color', { rgb: 'FF00AA00' })])
        ])
      ]),
      el('cellXfs', { count: 2 }, [
        el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0, xfId: 0 }),
        el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 1, xfId: 0, applyBorder: 1 })
      ])
    ])
    const sheetXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetData', null, [el('row', { r: 1 }, [el('c', { r: 'A1', s: 1 }, [el('v', null, '10')])])])
    ])
    const origBuf = buildRawXlsxArchive({
      sheets: [{ name: 'Sheet1', xml: sheetXml }],
      styles: origStyles
    })

    const { workbook } = await readXlsxBuffer(origBuf)
    // Add top border while keeping existing left border untouched
    const curBorders = workbook.sheets[0]!.cells.A1!.style!.borders!
    expect(curBorders.left?.style).toBe('dashed')
    workbook.sheets[0]!.cells.A1!.style!.borders = {
      ...curBorders,
      top: { style: 'medium', color: '#2563EB' }
    }

    const patchedBuf = await writeXlsxBuffer(workbook, origBuf)
    const zip = ZipArchive.fromBuffer(patchedBuf)
    const stylesRoot = parseXml(zip.readText('xl/styles.xml')!)
    const rawSheet = getWorksheetRootByName(zip, 'Sheet1')
    const a1XfIdx = Number(getAttr(findCellEl(rawSheet, 'A1'), 's'))
    const xfs = findChildren(findChild(stylesRoot, 'cellXfs')!, 'xf')
    const borderId = Number(getAttr(xfs[a1XfIdx]!, 'borderId'))
    const borders = findChildren(findChild(stylesRoot, 'borders')!, 'border')
    const borderEl = borders[borderId]!

    expect(getAttr(borderEl, 'diagonalUp')).toBe('1')
    const leftEl = findChild(borderEl, 'left')!
    expect(getAttr(leftEl, 'style')).toBe('slantDashDot')
    const leftColor = findChild(leftEl, 'color')!
    expect(getAttr(leftColor, 'theme')).toBe('4')
    expect(getAttr(leftColor, 'tint')).toBe('0.4')
    const topEl = findChild(borderEl, 'top')!
    expect(getAttr(topEl, 'style')).toBe('medium')
    const diagEl = findChild(borderEl, 'diagonal')!
    expect(getAttr(diagEl, 'style')).toBe('thin')
  })

  it('reconciles merged-cell perimeter borders on read/write and strips stale non-master borders when cleared', async () => {
    // Review Focus #1
    const wb: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'Merged',
          cells: {
            A1: {
              value: 'Merged Box',
              style: {
                fill: '#FEF3C7',
                borders: {
                  top: { style: 'medium', color: '#1E40AF' },
                  right: { style: 'medium', color: '#1E40AF' },
                  bottom: { style: 'double', color: '#1E40AF' },
                  left: { style: 'medium', color: '#1E40AF' }
                }
              }
            }
          },
          merges: [{ startRow: 0, startCol: 0, endRow: 1, endCol: 2 }], // A1:C2
          colWidths: {},
          rowHeights: {},
          rowCount: 10,
          colCount: 6
        }
      ]
    }

    const buf = await writeXlsxBuffer(wb)
    // Verify perimeter cells C1, A2, B2, C2 received outer border edges in XML
    const zip = ZipArchive.fromBuffer(buf)
    const styleBook = StyleBook.fromXml(parseXml(zip.readText('xl/styles.xml')!))
    const rawSheet = getWorksheetRootByName(zip, 'Merged')
    const c1Style = styleBook.inspectCellXf(Number(getAttr(findCellEl(rawSheet, 'C1'), 's')))!
    const c2Style = styleBook.inspectCellXf(Number(getAttr(findCellEl(rawSheet, 'C2'), 's')))!
    expect(c1Style.border?.top?.style).toBe('medium')
    expect(c1Style.border?.right?.style).toBe('medium')
    expect(c1Style.border?.bottom).toBeUndefined()
    expect(c2Style.border?.right?.style).toBe('medium')
    expect(c2Style.border?.bottom?.style).toBe('double')

    // Read back -> master A1 reconstructs all 4 perimeter borders
    const { workbook: reread } = await readXlsxBuffer(buf)
    expect(reread.sheets[0]!.cells.A1!.style?.borders).toEqual({
      top: { style: 'medium', color: '#1E40AF' },
      right: { style: 'medium', color: '#1E40AF' },
      bottom: { style: 'double', color: '#1E40AF' },
      left: { style: 'medium', color: '#1E40AF' }
    })

    // Clear all borders & fill from A1, patch in place -> reload MUST NOT resurrect old perimeter borders!
    delete reread.sheets[0]!.cells.A1!.style
    const clearedBuf = await writeXlsxBuffer(reread, buf)
    const { workbook: afterClear } = await readXlsxBuffer(clearedBuf)
    expect(afterClear.sheets[0]!.cells.A1!.style).toBeUndefined()
  })

  it('drops empty bordered merged cells cleanly on clearRangeFormatting, preserves theme="1" borders on light fills, and preserves unmodeled vertical="justify"', async () => {
    // 1. Empty bordered merge read -> clearRangeFormatting MUST delete ghost master cell cleanly
    const emptyMergeWb: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'EmptyMerge',
          cells: {
            A1: {
              style: {
                borders: {
                  top: { style: 'thin' },
                  right: { style: 'thin' },
                  bottom: { style: 'thin' },
                  left: { style: 'thin' }
                }
              }
            }
          },
          merges: [{ startRow: 0, startCol: 0, endRow: 1, endCol: 1 }],
          colWidths: {},
          rowHeights: {},
          rowCount: 10,
          colCount: 6
        }
      ]
    }
    const emptyMergeBuf = await writeXlsxBuffer(emptyMergeWb)
    const { workbook: readEmptyMerge } = await readXlsxBuffer(emptyMergeBuf)
    expect(readEmptyMerge.sheets[0]!.cells.A1?.style?.borders?.bottom?.style).toBe('thin')
    const afterClearEmpty = clearRangeFormatting(readEmptyMerge, 0, {
      startRow: 0,
      startCol: 0,
      endRow: 1,
      endCol: 1
    })
    expect(afterClearEmpty.sheets[0]!.cells.A1).toBeUndefined()

    // 2. theme="1" border on a light-filled cell MUST preserve explicit dark color (not strip to auto ink)
    // 3. Unmodeled vertical="justify" alignment MUST survive unrelated style edits (e.g., bold: true)
    const craftedStyles = el('styleSheet', { xmlns: NS_MAIN }, [
      el('fonts', { count: 1 }, [el('font', null, [el('sz', { val: 11 }), el('name', { val: 'Calibri' })])]),
      el('fills', { count: 3 }, [
        el('fill', null, [el('patternFill', { patternType: 'none' })]),
        el('fill', null, [el('patternFill', { patternType: 'gray125' })]),
        el('fill', null, [el('patternFill', { patternType: 'solid' }, [el('fgColor', { rgb: 'FFFEF3C7' })])])
      ]),
      el('borders', { count: 2 }, [
        el('border', null, [el('left'), el('right'), el('top'), el('bottom'), el('diagonal')]),
        el('border', null, [
          el('left'),
          el('right'),
          el('top'),
          el('bottom', { style: 'medium' }, [el('color', { theme: 1 })]),
          el('diagonal')
        ])
      ]),
      el('cellXfs', { count: 3 }, [
        el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0, xfId: 0 }),
        el('xf', { numFmtId: 0, fontId: 0, fillId: 2, borderId: 1, xfId: 0, applyFill: 1, applyBorder: 1 }),
        el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0, xfId: 0, applyAlignment: 1 }, [
          el('alignment', { vertical: 'justify' })
        ])
      ])
    ])
    const craftedSheet = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetData', null, [
        el('row', { r: 1 }, [el('c', { r: 'A1', s: 1, t: 'inlineStr' }, [el('is', null, [el('t', null, 'Header')])])]),
        el('row', { r: 2 }, [el('c', { r: 'A2', s: 2, t: 'inlineStr' }, [el('is', null, [el('t', null, 'Justified')])])])
      ])
    ])
    const craftedBuf = buildRawXlsxArchive({
      sheets: [{ name: 'ThemeAndJustify', xml: craftedSheet }],
      styles: craftedStyles
    })

    const { workbook: loaded } = await readXlsxBuffer(craftedBuf)
    // theme="1" resolves to #000000; on a light-filled cell (#FEF3C7) it must NOT be stripped to undefined!
    expect(loaded.sheets[0]!.cells.A1!.style?.fill).toBe('#FEF3C7')
    expect(loaded.sheets[0]!.cells.A1!.style?.borders?.bottom).toEqual({
      style: 'medium',
      color: '#000000'
    })

    // Toggle bold on A2 -> vertical="justify" must survive in-place patch!
    loaded.sheets[0]!.cells.A2!.style = { bold: true }
    const patchedBuf = await writeXlsxBuffer(loaded, craftedBuf)
    const patchedZip = ZipArchive.fromBuffer(patchedBuf)
    const patchedWs = getWorksheetRootByName(patchedZip, 'ThemeAndJustify')
    const a2XfIdx = Number(getAttr(findCellEl(patchedWs, 'A2'), 's'))
    const stylesRoot = parseXml(patchedZip.readText('xl/styles.xml')!)
    const xfs = findChildren(findChild(stylesRoot, 'cellXfs')!, 'xf')
    const alignEl = findChild(xfs[a2XfIdx]!, 'alignment')
    expect(alignEl).toBeDefined()
    expect(getAttr(alignEl!, 'vertical')).toBe('justify')
  })
})

describe('xlsx conditionalFormats and dxfs round-trip and patching', () => {
  it('round-trips all modeled conditional formatting rule types, dxfs, canonical child order, and implicit iconSet floor cfvo', async () => {
    const wb: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'CF',
          cells: {
            A1: { value: 10 },
            A2: { value: 50 },
            A3: { value: 100 },
            B1: { value: 'Overdue' },
            B2: { value: '#DIV/0!' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10,
          dataValidations: [
            {
              ranges: [{ startRow: 0, startCol: 0, endRow: 2, endCol: 0 }],
              type: 'whole',
              operator: 'greaterThanOrEqual',
              formula1: '0',
              allowBlank: true
            }
          ],
          conditionalFormats: [
            {
              id: 'cf-1',
              ranges: [{ startRow: 0, startCol: 0, endRow: 2, endCol: 0 }],
              priority: 1,
              stopIfTrue: true,
              type: 'cellIs',
              operator: 'greaterThan',
              formula1: '40',
              style: { bold: true, fill: '#FFC7CE', color: '#9C0006', borders: { bottom: { style: 'double', color: '#9C0006' } }, numFmt: '$#,##0' }
            },
            {
              id: 'cf-2',
              ranges: [{ startRow: 0, startCol: 1, endRow: 2, endCol: 1 }],
              priority: 2,
              type: 'containsText',
              text: 'Overdue',
              style: { italic: true, fill: '#FEF3C7' }
            },
            {
              id: 'cf-3',
              ranges: [{ startRow: 0, startCol: 1, endRow: 2, endCol: 1 }],
              priority: 3,
              type: 'containsBlanks',
              style: { fill: '#E2E8F0' }
            },
            {
              id: 'cf-4',
              ranges: [{ startRow: 0, startCol: 1, endRow: 2, endCol: 1 }],
              priority: 4,
              type: 'containsErrors',
              style: { color: '#DC2626' }
            },
            {
              id: 'cf-5',
              ranges: [{ startRow: 0, startCol: 0, endRow: 2, endCol: 0 }],
              priority: 5,
              type: 'duplicateValues',
              style: { underline: true }
            },
            {
              id: 'cf-6',
              ranges: [{ startRow: 0, startCol: 0, endRow: 2, endCol: 0 }],
              priority: 6,
              type: 'top10',
              rank: 20,
              percent: true,
              bottom: true,
              style: { strike: true }
            },
            {
              id: 'cf-7',
              ranges: [{ startRow: 0, startCol: 0, endRow: 2, endCol: 0 }],
              priority: 7,
              type: 'aboveAverage',
              above: false,
              equalAverage: true,
              stdDev: 1,
              style: { color: '#1D4ED8' }
            },
            {
              id: 'cf-8',
              ranges: [{ startRow: 0, startCol: 0, endRow: 2, endCol: 1 }],
              priority: 8,
              type: 'expression',
              formula1: '=$A1>25',
              style: { fill: '#DCFCE7' }
            },
            {
              id: 'cf-9',
              ranges: [{ startRow: 0, startCol: 0, endRow: 2, endCol: 0 }],
              priority: 9,
              type: 'colorScale',
              colorScale: [
                { type: 'min', color: '#F8696B' },
                { type: 'percentile', value: '50', color: '#FFEB84' },
                { type: 'max', color: '#63BE7B' }
              ]
            },
            {
              id: 'cf-10',
              ranges: [{ startRow: 0, startCol: 0, endRow: 2, endCol: 0 }],
              priority: 10,
              type: 'dataBar',
              dataBar: {
                min: { type: 'num', value: '0' },
                max: { type: 'max' },
                color: '#2563EB',
                showValue: false
              }
            },
            {
              id: 'cf-11',
              ranges: [{ startRow: 0, startCol: 0, endRow: 2, endCol: 0 }],
              priority: 11,
              type: 'iconSet',
              iconSet: {
                name: '3Arrows',
                thresholds: [
                  { type: 'percent', value: '33', gte: false },
                  { type: 'percent', value: '67', gte: true }
                ],
                reverse: true,
                showValue: false
              }
            }
          ]
        }
      ]
    }

    const buf = await writeXlsxBuffer(wb)
    const zip = ZipArchive.fromBuffer(buf)

    // Verify canonical worksheet child ordering (<conditionalFormatting> before <dataValidations>)
    const wsRoot = getWorksheetRootByName(zip, 'CF')
    const childNames = wsRoot.children
      .filter((c): c is XmlElement => c.type === 'element')
      .map((c) => c.name)
    const firstCfIdx = childNames.indexOf('conditionalFormatting')
    const dvIdx = childNames.indexOf('dataValidations')
    expect(firstCfIdx).toBeGreaterThan(-1)
    expect(dvIdx).toBeGreaterThan(firstCfIdx)

    // Verify <dxfs> emitted in xl/styles.xml
    const stylesRoot = parseXml(zip.readText('xl/styles.xml')!)
    const dxfsEl = findChild(stylesRoot, 'dxfs')
    expect(dxfsEl).toBeDefined()
    expect(Number(getAttr(dxfsEl!, 'count'))).toBeGreaterThanOrEqual(8)

    // Verify canonical Excel <formula> on text/blank/error rules and 3 <cfvo>s on 3Arrows iconSet
    const cfEls = findChildren(wsRoot, 'conditionalFormatting')
    const allRules = cfEls.flatMap((cf) => findChildren(cf, 'cfRule'))
    const containsTextRule = allRules.find((r) => getAttr(r, 'type') === 'containsText')!
    expect(getText(findChild(containsTextRule, 'formula')!)).toContain('SEARCH("Overdue",B1)')
    const blanksRule = allRules.find((r) => getAttr(r, 'type') === 'containsBlanks')!
    expect(getText(findChild(blanksRule, 'formula')!)).toBe('LEN(TRIM(B1))=0')
    const errorsRule = allRules.find((r) => getAttr(r, 'type') === 'containsErrors')!
    expect(getText(findChild(errorsRule, 'formula')!)).toBe('ISERROR(B1)')
    const iconRule = allRules.find((r) => getAttr(r, 'type') === 'iconSet')!
    const iconSetEl = findChild(iconRule, 'iconSet')!
    const iconCfvos = findChildren(iconSetEl, 'cfvo')
    expect(iconCfvos.length).toBe(3)
    expect(getAttr(iconCfvos[0]!, 'val')).toBe('0')
    expect(getAttr(iconCfvos[1]!, 'gte')).toBe('0')

    // Read back and verify full fidelity
    const { workbook: reread } = await readXlsxBuffer(buf)
    const cfs = reread.sheets[0]!.conditionalFormats!
    expect(cfs.length).toBe(11)
    expect(cfs[0]!.stopIfTrue).toBe(true)
    expect(cfs[0]!.style).toEqual({
      bold: true,
      fill: '#FFC7CE',
      color: '#9C0006',
      borders: { bottom: { style: 'double', color: '#9C0006' } },
      numFmt: '$#,##0'
    })
    expect(cfs[1]!.text).toBe('Overdue')
    expect(cfs[5]!.percent).toBe(true)
    expect(cfs[5]!.bottom).toBe(true)
    expect(cfs[6]!.above).toBe(false)
    expect(cfs[6]!.equalAverage).toBe(true)
    expect(cfs[6]!.stdDev).toBe(1)
    expect(cfs[7]!.formula1).toBe('$A1>25')
    expect(cfs[8]!.colorScale).toEqual([
      { type: 'min', color: '#F8696B' },
      { type: 'percentile', value: '50', color: '#FFEB84' },
      { type: 'max', color: '#63BE7B' }
    ])
    expect(cfs[9]!.dataBar).toEqual({
      min: { type: 'num', value: '0' },
      max: { type: 'max' },
      color: '#2563EB',
      showValue: false
    })
    expect(cfs[10]!.iconSet).toEqual({
      name: '3Arrows',
      thresholds: [
        { type: 'percent', value: '33', gte: false },
        { type: 'percent', value: '67' }
      ],
      reverse: true,
      showValue: false
    })
  })

  it('reads Excel <dxf> solid-fill <bgColor> and tri-state <b val="0"/> / <u val="none"/> without mutating existing dxfIds (Review Focus #2)', async () => {
    const styles = el('styleSheet', { xmlns: NS_MAIN }, [
      el('fonts', { count: 1 }, [el('font', null, [el('sz', { val: 11 }), el('name', { val: 'Calibri' })])]),
      el('fills', { count: 2 }, [
        el('fill', null, [el('patternFill', { patternType: 'none' })]),
        el('fill', null, [el('patternFill', { patternType: 'gray125' })])
      ]),
      el('borders', { count: 1 }, [
        el('border', null, [el('left'), el('right'), el('top'), el('bottom'), el('diagonal')])
      ]),
      el('cellXfs', { count: 1 }, [el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0, xfId: 0 })]),
      el('dxfs', { count: 2 }, [
        // dxf 0: unreferenced by modeled rules (e.g., table or unmodeled rule) — must stay at index 0
        el('dxf', null, [el('font', null, [el('i')])]),
        // dxf 1: Excel-style solid <bgColor> fill + tri-state <b val="0"/> + <u val="none"/>
        el('dxf', null, [
          el('font', null, [el('b', { val: 0 }), el('u', { val: 'none' }), el('color', { rgb: 'FF9C0006' })]),
          el('fill', null, [el('patternFill', null, [el('bgColor', { rgb: 'FFFFC7CE' })])])
        ])
      ])
    ])
    const sheetXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetData', null, [el('row', { r: 1 }, [el('c', { r: 'A1' }, [el('v', null, '100')])])]),
      el('conditionalFormatting', { sqref: 'A1:A5' }, [
        el('cfRule', { type: 'cellIs', dxfId: 1, priority: 1, operator: 'greaterThan' }, [
          el('formula', null, '50')
        ])
      ])
    ])
    const origBuf = buildRawXlsxArchive({
      sheets: [{ name: 'Sheet1', xml: sheetXml }],
      styles
    })

    const { workbook } = await readXlsxBuffer(origBuf)
    expect(workbook.sheets[0]!.conditionalFormats![0]!.style).toEqual({
      bold: false,
      underline: false,
      color: '#9C0006',
      fill: '#FFC7CE'
    })

    // Add a second modeled rule and patch -> dxf 0 must remain intact at index 0
    workbook.sheets[0]!.conditionalFormats!.push({
      id: 'cf-new',
      ranges: [{ startRow: 0, startCol: 0, endRow: 4, endCol: 0 }],
      priority: 2,
      type: 'cellIs',
      operator: 'lessThan',
      formula1: '10',
      style: { bold: true, fill: '#DCFCE7' }
    })
    const patchedBuf = await writeXlsxBuffer(workbook, origBuf)
    const patchedZip = ZipArchive.fromBuffer(patchedBuf)
    const patchedStyles = parseXml(patchedZip.readText('xl/styles.xml')!)
    const dxfs = findChildren(findChild(patchedStyles, 'dxfs')!, 'dxf')
    expect(dxfs.length).toBeGreaterThanOrEqual(3)
    expect(findChild(findChild(dxfs[0]!, 'font')!, 'i')).toBeDefined()

    const { workbook: reread } = await readXlsxBuffer(patchedBuf)
    expect(reread.sheets[0]!.conditionalFormats![0]!.style).toEqual({
      bold: false,
      underline: false,
      color: '#9C0006',
      fill: '#FFC7CE'
    })
  })

  it('preserves unmodeled <cfRule> (timePeriod & unknown iconSet) inside mixed <conditionalFormatting> blocks with unique remapped priorities and preserves x14:conditionalFormattings (Review Focus #1)', async () => {
    const styles = el('styleSheet', { xmlns: NS_MAIN }, [
      el('fonts', { count: 1 }, [el('font', null, [el('sz', { val: 11 }), el('name', { val: 'Calibri' })])]),
      el('fills', { count: 2 }, [
        el('fill', null, [el('patternFill', { patternType: 'none' })]),
        el('fill', null, [el('patternFill', { patternType: 'gray125' })])
      ]),
      el('borders', { count: 1 }, [
        el('border', null, [el('left'), el('right'), el('top'), el('bottom'), el('diagonal')])
      ]),
      el('cellXfs', { count: 1 }, [el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0, xfId: 0 })]),
      el('dxfs', { count: 2 }, [
        el('dxf', null, [el('fill', null, [el('patternFill', null, [el('bgColor', { rgb: 'FFFFC7CE' })])])]),
        el('dxf', null, [el('fill', null, [el('patternFill', null, [el('bgColor', { rgb: 'FFDCFCE7' })])])])
      ])
    ])
    const sheetXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetData', null, [el('row', { r: 1 }, [el('c', { r: 'A1' }, [el('v', null, '42')])])]),
      el('conditionalFormatting', { sqref: 'A1:A10' }, [
        el('cfRule', { type: 'cellIs', dxfId: 0, priority: 1, operator: 'greaterThan' }, [
          el('formula', null, '10')
        ]),
        el('cfRule', { type: 'timePeriod', dxfId: 1, priority: 2, timePeriod: 'today' }, [
          el('formula', null, 'FLOOR(A1,1)=TODAY()')
        ]),
        el('cfRule', { type: 'iconSet', priority: 3 }, [
          el('iconSet', { iconSet: '5Boxes' }, [
            el('cfvo', { type: 'percent', val: 0 }),
            el('cfvo', { type: 'percent', val: 20 }),
            el('cfvo', { type: 'percent', val: 40 }),
            el('cfvo', { type: 'percent', val: 60 }),
            el('cfvo', { type: 'percent', val: 80 })
          ])
        ])
      ]),
      el('extLst', null, [
        el('ext', { uri: '{78C0D931-6437-407D-A8EE-F0AAD7539E65}' }, [
          el('x14:conditionalFormattings', null, [el('x14:conditionalFormatting')])
        ])
      ])
    ])
    const origBuf = buildRawXlsxArchive({
      sheets: [{ name: 'Mixed', xml: sheetXml }],
      styles
    })

    const { workbook } = await readXlsxBuffer(origBuf)
    // Only the modeled cellIs rule is exposed in sheet.conditionalFormats (unmodeled timePeriod & 5Boxes skipped cleanly)
    expect(workbook.sheets[0]!.conditionalFormats!.length).toBe(1)
    expect(workbook.sheets[0]!.conditionalFormats![0]!.type).toBe('cellIs')

    // Add a second modeled rule on A1:A10 and patch in place
    workbook.sheets[0]!.conditionalFormats!.push({
      id: 'cf-added',
      ranges: [{ startRow: 0, startCol: 0, endRow: 9, endCol: 0 }],
      priority: 2,
      type: 'dataBar',
      dataBar: { color: '#2563EB' }
    })

    const patchedBuf = await writeXlsxBuffer(workbook, origBuf)
    const patchedZip = ZipArchive.fromBuffer(patchedBuf)
    const patchedWs = getWorksheetRootByName(patchedZip, 'Mixed')
    const cfRules = findChildren(patchedWs, 'conditionalFormatting').flatMap((cf) =>
      findChildren(cf, 'cfRule')
    )
    expect(cfRules.length).toBe(4)

    // All 4 priorities MUST be strictly unique (modeled 1,2; preserved unmodeled remapped to 3,4)
    const priorities = cfRules.map((r) => Number(getAttr(r, 'priority')))
    expect(new Set(priorities).size).toBe(4)
    expect(priorities.sort((a, b) => a - b)).toEqual([1, 2, 3, 4])

    // Both unmodeled rules preserved verbatim
    const timeRule = cfRules.find((r) => getAttr(r, 'type') === 'timePeriod')
    expect(timeRule).toBeDefined()
    expect(getAttr(timeRule!, 'timePeriod')).toBe('today')
    const boxesRule = cfRules.find(
      (r) => getAttr(r, 'type') === 'iconSet' && getAttr(findChild(r, 'iconSet'), 'iconSet') === '5Boxes'
    )
    expect(boxesRule).toBeDefined()
    expect(findChildren(findChild(boxesRule!, 'iconSet')!, 'cfvo').length).toBe(5)

    // x14:conditionalFormattings preserved untouched in extLst
    expect(patchedZip.readText('xl/worksheets/sheet1.xml')!).toContain('x14:conditionalFormattings')
  })

  it('preserves malformed colorScale/dataBar rules on patch, writes ISO date cellIs formulas as DATE(), and parses <u val="0"/> as underline:false (Review Fixes #3, #4, #6)', async () => {
    const styles = el('styleSheet', { xmlns: NS_MAIN }, [
      el('fonts', { count: 1 }, [el('font', null, [el('sz', { val: 11 }), el('name', { val: 'Calibri' })])]),
      el('fills', { count: 2 }, [
        el('fill', null, [el('patternFill', { patternType: 'none' })]),
        el('fill', null, [el('patternFill', { patternType: 'gray125' })])
      ]),
      el('borders', { count: 1 }, [
        el('border', null, [el('left'), el('right'), el('top'), el('bottom'), el('diagonal')])
      ]),
      el('cellXfs', { count: 1 }, [el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0, xfId: 0 })]),
      el('dxfs', { count: 1 }, [
        // Fix #6: <u val="0"/> must parse as underline: false (not true)
        el('dxf', null, [el('font', null, [el('u', { val: 0 })])])
      ])
    ])
    const sheetXml = el('worksheet', { xmlns: NS_MAIN }, [
      el('sheetData', null, [el('row', { r: 1 }, [el('c', { r: 'A1' }, [el('v', null, '10')])])]),
      el('conditionalFormatting', { sqref: 'A1:A5' }, [
        el('cfRule', { type: 'cellIs', dxfId: 0, priority: 1, operator: 'greaterThan' }, [
          el('formula', null, '5')
        ]),
        // Fix #3: malformed colorScale (cfvo/color count mismatch) skipped by reader -> MUST survive patch!
        el('cfRule', { type: 'colorScale', priority: 2 }, [
          el('colorScale', null, [
            el('cfvo', { type: 'min' }),
            el('cfvo', { type: 'max' }),
            el('color', { rgb: 'FF0000FF' })
          ])
        ])
      ])
    ])
    const origBuf = buildRawXlsxArchive({
      sheets: [{ name: 'Edge', xml: sheetXml }],
      styles
    })

    const { workbook } = await readXlsxBuffer(origBuf)
    expect(workbook.sheets[0]!.conditionalFormats).toHaveLength(1)
    expect(workbook.sheets[0]!.conditionalFormats![0]!.style?.underline).toBe(false)

    // Fix #4: cellIs rule with unquoted ISO date string must serialize as DATE(2026,1,15) in XML
    workbook.sheets[0]!.conditionalFormats!.push({
      id: 'cf-iso',
      ranges: [{ startRow: 0, startCol: 1, endRow: 4, endCol: 1 }],
      priority: 2,
      type: 'cellIs',
      operator: 'greaterThan',
      formula1: '2026-01-15',
      style: { bold: true }
    })

    const patchedBuf = await writeXlsxBuffer(workbook, origBuf)
    const patchedZip = ZipArchive.fromBuffer(patchedBuf)
    const patchedWs = getWorksheetRootByName(patchedZip, 'Edge')
    const allRules = findChildren(patchedWs, 'conditionalFormatting').flatMap((cf) =>
      findChildren(cf, 'cfRule')
    )
    // Malformed colorScale preserved verbatim alongside the 2 modeled rules
    expect(allRules.some((r) => getAttr(r, 'type') === 'colorScale')).toBe(true)
    expect(allRules).toHaveLength(3)
    const isoRule = allRules.find(
      (r) => getAttr(r, 'type') === 'cellIs' && getText(findChild(r, 'formula')!) === 'DATE(2026,1,15)'
    )
    expect(isoRule).toBeDefined()
  })
})
