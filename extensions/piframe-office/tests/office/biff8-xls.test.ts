import { describe, expect, it } from 'vitest'
import type {
  SpreadsheetMergeRange,
  SpreadsheetSheetData,
  SpreadsheetWorkbookData
} from '../../src/shared/types'
import {
  BIFF8_RECORD,
  BIFF8_VERSION,
  BOF_TYPE_GLOBALS,
  BOF_TYPE_WORKSHEET,
  encodeBiff8ShortString
} from '../../src/main/project/office/xls/biff8-types'
import {
  createEmptyBiff8WorkbookBuffer,
  findCfbStream,
  isCfbBuffer,
  readBiff8Workbook,
  readCfb,
  writeBiff8Workbook,
  writeCfb
} from '../../src/main/project/office/xls/index'

function makeRec(id: number, payload: Buffer): Buffer {
  const out = Buffer.allocUnsafe(4 + payload.length)
  out.writeUInt16LE(id, 0)
  out.writeUInt16LE(payload.length, 2)
  payload.copy(out, 4)
  return out
}

function makeBof(dt: number): Buffer {
  const payload = Buffer.alloc(16)
  payload.writeUInt16LE(BIFF8_VERSION, 0)
  payload.writeUInt16LE(dt, 2)
  return makeRec(BIFF8_RECORD.BOF, payload)
}

function makeBoundSheet(name: string, lbPlyPos: number, dt = 0x00): Buffer {
  const nameBuf = encodeBiff8ShortString(name)
  const payload = Buffer.alloc(6 + nameBuf.length)
  payload.writeUInt32LE(lbPlyPos, 0)
  payload.writeUInt8(0, 4)
  payload.writeUInt8(dt, 5)
  nameBuf.copy(payload, 6)
  return makeRec(BIFF8_RECORD.BOUNDSHEET, payload)
}

function buildSyntheticWorkbookCfb(
  globalsBody: Buffer[],
  sheets: Array<{ name: string; dt?: number; body: Buffer[] }>,
  extraStreams: Array<{ name: string; data: Buffer }> = []
): Buffer {
  const bsRecords: Buffer[] = []
  const bsPosOffsets: number[] = []

  const preBs = Buffer.concat([makeBof(BOF_TYPE_GLOBALS), ...globalsBody])
  let offset = preBs.length
  for (const s of sheets) {
    bsPosOffsets.push(offset + 4)
    const rec = makeBoundSheet(s.name, 0, s.dt ?? 0x00)
    bsRecords.push(rec)
    offset += rec.length
  }

  const globals = Buffer.concat([preBs, ...bsRecords, makeRec(BIFF8_RECORD.EOF, Buffer.alloc(0))])
  const sheetBufs = sheets.map((s) =>
    Buffer.concat([makeBof(BOF_TYPE_WORKSHEET), ...s.body, makeRec(BIFF8_RECORD.EOF, Buffer.alloc(0))])
  )

  const stream = Buffer.concat([globals, ...sheetBufs])
  let sheetPos = globals.length
  for (let i = 0; i < sheetBufs.length; i += 1) {
    stream.writeUInt32LE(sheetPos, bsPosOffsets[i]!)
    sheetPos += sheetBufs[i]!.length
  }

  return writeCfb([{ name: 'Workbook', data: stream }, ...extraStreams])
}

describe('BIFF8 .xls reader and writer', () => {
  it('round-trips multi-sheet workbooks with activeSheetIndex', () => {
    const input: SpreadsheetWorkbookData = {
      activeSheetIndex: 1,
      sheets: [
        {
          name: 'Overview',
          rowCount: 3,
          colCount: 2,
          colWidths: {},
          rowHeights: {},
          merges: [],
          cells: {
            A1: { value: 'Sheet One', display: 'Sheet One' },
            B2: { value: 42, display: '42' }
          }
        },
        {
          name: 'Q1 Data',
          rowCount: 4,
          colCount: 3,
          colWidths: {},
          rowHeights: {},
          merges: [],
          cells: {
            A1: { value: 'Active Tab', display: 'Active Tab' },
            B2: { value: 99.5, display: '99.5' }
          }
        },
        {
          name: 'Summary',
          rowCount: 2,
          colCount: 2,
          colWidths: {},
          rowHeights: {},
          merges: [],
          cells: {
            A1: { value: 'Done', display: 'Done' }
          }
        }
      ]
    }

    const buf = writeBiff8Workbook(input)
    expect(isCfbBuffer(buf)).toBe(true)

    const { workbook, warnings } = readBiff8Workbook(buf)
    expect(warnings.some((w) => w.code === 'legacy-xls')).toBe(true)
    expect(workbook.activeSheetIndex).toBe(1)
    expect(workbook.sheets.map((s) => s.name)).toEqual(['Overview', 'Q1 Data', 'Summary'])
    expect(workbook.sheets[0]?.cells.A1?.value).toBe('Sheet One')
    expect(workbook.sheets[0]?.cells.B2?.value).toBe(42)
    expect(workbook.sheets[1]?.cells.A1?.value).toBe('Active Tab')
    expect(workbook.sheets[1]?.cells.B2?.value).toBe(99.5)
    expect(workbook.sheets[2]?.cells.A1?.value).toBe('Done')
  })

  it('round-trips ASCII, Latin-1, UTF-16 Unicode/CJK/symbols, numbers, booleans, errors, and 1900 dates', () => {
    const input: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'Types',
          rowCount: 20,
          colCount: 4,
          colWidths: {},
          rowHeights: {},
          merges: [],
          cells: {
            // Strings
            A1: { value: 'Plain ASCII 123', display: 'Plain ASCII 123' },
            A2: { value: 'café naïve £100', display: 'café naïve £100' },
            A3: { value: '日本語テスト Привет ∑∞≠', display: '日本語テスト Привет ∑∞≠' },
            A4: { value: '', display: '' },
            // Numbers
            B1: { value: 0, display: '0' },
            B2: { value: -0, display: '0' },
            B3: { value: 123456, display: '123456' },
            B4: { value: -98765.4321, display: '-98765.4321' },
            B5: { value: 1.25e-12, display: '1.25e-12' },
            B6: { value: 9.87654321e15, display: '9876543210000000' },
            // Booleans & Errors
            C1: { value: true, display: 'TRUE' },
            C2: { value: false, display: 'FALSE' },
            C3: { value: '#DIV/0!', display: '#DIV/0!' },
            C4: { value: '#N/A', display: '#N/A' },
            C5: { value: '#REF!', display: '#REF!' },
            C6: { value: '#NAME?', display: '#NAME?' },
            C7: { value: '#VALUE!', display: '#VALUE!' },
            C8: { value: '#NUM!', display: '#NUM!' },
            C9: { value: '#NULL!', display: '#NULL!' },
            // Dates (1900 system)
            D1: { value: '2026-03-15', display: '2026-03-15', style: { numFmt: 'yyyy-mm-dd' } },
            D2: { value: '1999-12-31', display: '12/31/99', style: { numFmt: 'm/d/yy' } }
          }
        }
      ]
    }

    const buf = writeBiff8Workbook(input)
    const { workbook } = readBiff8Workbook(buf)
    const cells = workbook.sheets[0]!.cells

    expect(cells.A1?.value).toBe('Plain ASCII 123')
    expect(cells.A2?.value).toBe('café naïve £100')
    expect(cells.A3?.value).toBe('日本語テスト Привет ∑∞≠')
    expect(cells.A4?.value).toBe('')

    expect(cells.B1?.value).toBe(0)
    expect(cells.B2?.value).toBe(0)
    expect(cells.B3?.value).toBe(123456)
    expect(cells.B4?.value).toBeCloseTo(-98765.4321, 10)
    expect(cells.B5?.value).toBeCloseTo(1.25e-12, 20)
    expect(cells.B6?.value).toBe(9.87654321e15)

    expect(cells.C1?.value).toBe(true)
    expect(cells.C1?.display).toBe('TRUE')
    expect(cells.C2?.value).toBe(false)
    expect(cells.C2?.display).toBe('FALSE')
    expect(cells.C3?.value).toBe('#DIV/0!')
    expect(cells.C4?.value).toBe('#N/A')
    expect(cells.C5?.value).toBe('#REF!')
    expect(cells.C6?.value).toBe('#NAME?')
    expect(cells.C7?.value).toBe('#VALUE!')
    expect(cells.C8?.value).toBe('#NUM!')
    expect(cells.C9?.value).toBe('#NULL!')

    expect(cells.D1?.value).toBe('2026-03-15')
    expect(cells.D1?.display).toBe('2026-03-15')
    expect(cells.D1?.style?.numFmt).toBe('yyyy-mm-dd')
    expect(cells.D2?.value).toBe('1999-12-31')
    expect(cells.D2?.style?.numFmt).toBe('m/d/yy')
  })

  it('decodes synthetic 1904 date system (DATE1904 = 1), RK, and MULRK records', () => {
    // 1904-01-01 + 44634 days = 2026-03-15
    const date1904Payload = Buffer.alloc(2)
    date1904Payload.writeUInt16LE(1, 0)

    // XF 0..15 minimal where XF 0 has numFmt 14 ('m/d/yy'), XF 1 has numFmt 0 ('General')
    const xfDate = Buffer.alloc(20)
    xfDate.writeUInt16LE(0, 0)
    xfDate.writeUInt16LE(14, 2)

    const xfGeneral = Buffer.alloc(20)
    xfGeneral.writeUInt16LE(0, 0)
    xfGeneral.writeUInt16LE(0, 2)

    // NUMBER at A1 (row 0, col 0, ixfe 0): serial 44634 -> 2026-03-15 under 1904 system
    const numDate = Buffer.alloc(14)
    numDate.writeUInt16LE(0, 0)
    numDate.writeUInt16LE(0, 2)
    numDate.writeUInt16LE(0, 4)
    numDate.writeDoubleLE(44634, 6)

    // RK at B1 (row 0, col 1, ixfe 1): signed int30 (-500) -> (-500 << 2) | 0x02
    const rkPayload = Buffer.alloc(10)
    rkPayload.writeUInt16LE(0, 0)
    rkPayload.writeUInt16LE(1, 2)
    rkPayload.writeUInt16LE(1, 4)
    rkPayload.writeInt32LE((-500 << 2) | 0x02, 6)

    // MULRK at A2:B2 (row 1, col 0..1): 1234/100 = 12.34 and float64 1.5
    const floatScratch = Buffer.alloc(8)
    floatScratch.writeDoubleLE(1.5, 0)
    const rkFloat15 = floatScratch.readUInt32LE(4) & 0xfffffffc

    const mulRk = Buffer.alloc(4 + 2 * 6 + 2)
    mulRk.writeUInt16LE(1, 0) // row 1
    mulRk.writeUInt16LE(0, 2) // colFirst 0
    mulRk.writeUInt16LE(1, 4) // ixfe 1
    mulRk.writeInt32LE((1234 << 2) | 0x03, 6) // int30 + div100 -> 12.34
    mulRk.writeUInt16LE(1, 10) // ixfe 1
    mulRk.writeUInt32LE(rkFloat15, 12) // float64 -> 1.5
    mulRk.writeUInt16LE(1, 16) // colLast 1

    const buf = buildSyntheticWorkbookCfb(
      [
        makeRec(BIFF8_RECORD.DATE1904, date1904Payload),
        makeRec(BIFF8_RECORD.XF, xfDate),
        makeRec(BIFF8_RECORD.XF, xfGeneral)
      ],
      [
        {
          name: 'Mac1904',
          body: [
            makeRec(BIFF8_RECORD.NUMBER, numDate),
            makeRec(BIFF8_RECORD.RK, rkPayload),
            makeRec(BIFF8_RECORD.MULRK, mulRk)
          ]
        }
      ]
    )

    const { workbook } = readBiff8Workbook(buf)
    const cells = workbook.sheets[0]!.cells
    expect(cells.A1?.value).toBe('2026-03-15')
    expect(cells.B1?.value).toBe(-500)
    expect(cells.A2?.value).toBeCloseTo(12.34, 10)
    expect(cells.B2?.value).toBe(1.5)
  })

  it('round-trips local and cross-sheet formulas with numeric, string, boolean, and error cached results', () => {
    const longCachedString = 'Result_' + 'X'.repeat(8500)
    const input: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'Sheet1',
          rowCount: 10,
          colCount: 5,
          colWidths: {},
          rowHeights: {},
          merges: [],
          cells: {
            A1: { value: 10, display: '10' },
            A2: { value: 20, display: '20' },
            A3: { value: 30, display: '30' },
            B1: { value: 3, display: '3' },
            C1: { formula: '=SUM(A1:A3)', value: 60, display: '60' },
            C2: { formula: '=IF(A1>5,"hi","lo")', value: 'hi', display: 'hi' },
            C3: { formula: '=A1*B1+10', value: 40, display: '40' },
            C4: { formula: '=Sheet2!A1', value: 500, display: '500' },
            C5: { formula: "='Q1 Data'!B2", value: 777, display: '777' },
            C6: { formula: '=A1>5', value: true, display: 'TRUE' },
            C7: { formula: '=A1/0', value: '#DIV/0!', display: '#DIV/0!' },
            C8: { formula: '=A1&"!"', value: longCachedString, display: longCachedString }
          }
        },
        {
          name: 'Sheet2',
          rowCount: 2,
          colCount: 2,
          colWidths: {},
          rowHeights: {},
          merges: [],
          cells: {
            A1: { value: 500, display: '500' }
          }
        },
        {
          name: 'Q1 Data',
          rowCount: 3,
          colCount: 3,
          colWidths: {},
          rowHeights: {},
          merges: [],
          cells: {
            B2: { value: 777, display: '777' }
          }
        }
      ]
    }

    const buf = writeBiff8Workbook(input)
    const { workbook } = readBiff8Workbook(buf)
    const cells = workbook.sheets[0]!.cells

    expect(cells.C1?.formula).toBe('=SUM(A1:A3)')
    expect(cells.C1?.value).toBe(60)
    expect(cells.C2?.formula).toBe('=IF(A1>5,"hi","lo")')
    expect(cells.C2?.value).toBe('hi')
    expect(cells.C3?.formula).toBe('=A1*B1+10')
    expect(cells.C3?.value).toBe(40)
    expect(cells.C4?.formula).toBe('=Sheet2!A1')
    expect(cells.C4?.value).toBe(500)
    expect(cells.C5?.formula).toBe("='Q1 Data'!B2")
    expect(cells.C5?.value).toBe(777)
    expect(cells.C6?.formula).toBe('=A1>5')
    expect(cells.C6?.value).toBe(true)
    expect(cells.C7?.formula).toBe('=A1/0')
    expect(cells.C7?.value).toBe('#DIV/0!')
    expect(cells.C8?.formula).toBe('=A1&"!"')
    expect(cells.C8?.value).toBe(longCachedString)
  })

  it('resolves synthetic SHRFMLA shared formulas across master and slave FORMULA PtgExp cells', () => {
    // Shared formula in C1:C3: =A1+B1 (using PtgRefN relative col offsets -2 and -1, row offset 0)
    // PtgRefN (0x4C): rwOffset=0, colOffset=-2 (0xFE) with colRel|rowRel (0xC000) -> 0xC0FE
    // PtgRefN (0x4C): rwOffset=0, colOffset=-1 (0xFF) with colRel|rowRel (0xC000) -> 0xC0FF
    // PtgAdd (0x03)
    const sharedRgce = Buffer.from([
      0x4c, 0x00, 0x00, 0xfe, 0xc0,
      0x4c, 0x00, 0x00, 0xff, 0xc0,
      0x03
    ])

    const makeFormulaPtgExp = (rw: number, col: number, cachedVal: number): Buffer => {
      const payload = Buffer.alloc(22 + 5)
      payload.writeUInt16LE(rw, 0)
      payload.writeUInt16LE(col, 2)
      payload.writeUInt16LE(0, 4) // ixfe
      payload.writeDoubleLE(cachedVal, 6)
      payload.writeUInt16LE(5, 20) // cce = 5
      payload.writeUInt8(0x01, 22) // PtgExp
      payload.writeUInt16LE(0, 23) // baseRow = 0
      payload.writeUInt16LE(2, 25) // baseCol = 2 (C1)
      return makeRec(BIFF8_RECORD.FORMULA, payload)
    }

    const shrfmlaPayload = Buffer.alloc(10 + sharedRgce.length)
    shrfmlaPayload.writeUInt16LE(0, 0) // rwFirst = 0
    shrfmlaPayload.writeUInt16LE(2, 2) // rwLast = 2
    shrfmlaPayload.writeUInt8(2, 4) // colFirst = 2
    shrfmlaPayload.writeUInt8(2, 5) // colLast = 2
    shrfmlaPayload.writeUInt16LE(sharedRgce.length, 8)
    sharedRgce.copy(shrfmlaPayload, 10)

    const buf = buildSyntheticWorkbookCfb([], [
      {
        name: 'Shared',
        body: [
          makeFormulaPtgExp(0, 2, 11),
          makeRec(BIFF8_RECORD.SHRFMLA, shrfmlaPayload),
          makeFormulaPtgExp(1, 2, 22),
          makeFormulaPtgExp(2, 2, 33)
        ]
      }
    ])

    const { workbook } = readBiff8Workbook(buf)
    const cells = workbook.sheets[0]!.cells
    expect(cells.C1?.formula).toBe('=A1+B1')
    expect(cells.C1?.value).toBe(11)
    expect(cells.C2?.formula).toBe('=A2+B2')
    expect(cells.C2?.value).toBe(22)
    expect(cells.C3?.formula).toBe('=A3+B3')
    expect(cells.C3?.value).toBe(33)
  })

  it('round-trips full cell styles, custom palette colors, font index 4 skip, alignments, wrap, numFmts, and styled BLANK cells', () => {
    const input: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'Styled',
          rowCount: 10,
          colCount: 5,
          colWidths: {},
          rowHeights: {},
          merges: [],
          cells: {
            A1: {
              value: 'Header',
              display: 'Header',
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
            A2: {
              value: 'Left Red',
              display: 'Left Red',
              style: { bold: true, color: '#DC2626', align: 'left' }
            },
            A3: {
              value: 'Italic Green',
              display: 'Italic Green',
              style: { italic: true, color: '#16A34A', fill: '#DCFCE7', align: 'right' }
            },
            A4: {
              value: 'Underlined Amber',
              display: 'Underlined Amber',
              style: { underline: true, color: '#D97706', fill: '#FEF3C7' }
            },
            A5: {
              value: 'Explicit Black',
              display: 'Explicit Black',
              style: { color: '#000000' }
            },
            A6: {
              value: 'Custom Purple',
              display: 'Custom Purple',
              style: { bold: true, color: '#7C3AED', fill: '#EDE9FE' }
            },
            B1: {
              value: 1234.56,
              display: '$1,234.56',
              style: { numFmt: '$#,##0.00', align: 'right' }
            },
            B2: {
              value: 0.425,
              display: '42.5%',
              style: { numFmt: '0.0%' }
            },
            B3: {
              value: '2026-07-04',
              display: '2026-07-04',
              style: { numFmt: 'yyyy-mm-dd' }
            },
            B4: {
              value: 98765,
              display: '98,765',
              style: { numFmt: '#,##0' }
            },
            C1: {
              value: 'Plain Default',
              display: 'Plain Default'
            },
            D1: {
              value: null,
              display: '',
              style: { fill: '#FDE68A' }
            }
          }
        }
      ]
    }

    const buf = writeBiff8Workbook(input)
    const { workbook } = readBiff8Workbook(buf)
    const cells = workbook.sheets[0]!.cells

    expect(cells.A1?.style).toEqual({
      bold: true,
      italic: true,
      underline: true,
      color: '#FFFFFF',
      fill: '#1E3A8A',
      align: 'center',
      wrap: true
    })
    expect(cells.A2?.style).toEqual({
      bold: true,
      color: '#DC2626',
      align: 'left'
    })
    expect(cells.A3?.style).toEqual({
      italic: true,
      color: '#16A34A',
      fill: '#DCFCE7',
      align: 'right'
    })
    expect(cells.A4?.style).toEqual({
      underline: true,
      color: '#D97706',
      fill: '#FEF3C7'
    })
    expect(cells.A5?.style).toEqual({ color: '#000000' })
    expect(cells.A6?.style).toEqual({
      bold: true,
      color: '#7C3AED',
      fill: '#EDE9FE'
    })
    expect(cells.B1?.value).toBe(1234.56)
    expect(cells.B1?.style).toEqual({ numFmt: '$#,##0.00', align: 'right' })
    expect(cells.B2?.value).toBe(0.425)
    expect(cells.B2?.style).toEqual({ numFmt: '0.0%' })
    expect(cells.B3?.value).toBe('2026-07-04')
    expect(cells.B3?.style).toEqual({ numFmt: 'yyyy-mm-dd' })
    expect(cells.B4?.value).toBe(98765)
    expect(cells.B4?.style).toEqual({ numFmt: '#,##0' })
    expect(cells.C1?.style).toBeUndefined()
    expect(cells.D1?.value).toBeNull()
    expect(cells.D1?.style).toEqual({ fill: '#FDE68A' })
  })

  it('round-trips column widths, row heights in CSS px, and > 1027 merged ranges chunked across MERGECELLS records', () => {
    const merges: SpreadsheetMergeRange[] = []
    for (let r = 0; r < 1100; r += 1) {
      merges.push({ startRow: r, startCol: 0, endRow: r, endCol: 1 })
    }

    const input: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'Layout',
          rowCount: 1100,
          colCount: 5,
          colWidths: { 0: 192, 1: 128, 4: 80 },
          rowHeights: { 0: 36, 3: 28, 10: 48 },
          merges,
          cells: {
            A1: { value: 'Top Merged', display: 'Top Merged' }
          }
        }
      ]
    }

    const buf = writeBiff8Workbook(input)

    // Confirm multiple MERGECELLS records were written in the Workbook stream.
    const cfb = readCfb(buf)
    const wbStream = findCfbStream(cfb, 'Workbook')!
    let mergeRecordCount = 0
    let pos = 0
    while (pos + 4 <= wbStream.length) {
      const id = wbStream.readUInt16LE(pos)
      const len = wbStream.readUInt16LE(pos + 2)
      if (id === BIFF8_RECORD.MERGECELLS) mergeRecordCount += 1
      pos += 4 + len
    }
    expect(mergeRecordCount).toBe(2)

    const { workbook } = readBiff8Workbook(buf)
    const sheet = workbook.sheets[0]!
    expect(sheet.merges.length).toBe(1100)
    expect(sheet.merges[0]).toEqual({ startRow: 0, startCol: 0, endRow: 0, endCol: 1 })
    expect(sheet.merges[1099]).toEqual({ startRow: 1099, startCol: 0, endRow: 1099, endCol: 1 })
    expect(sheet.colWidths[0]).toBe(192)
    expect(sheet.colWidths[1]).toBe(128)
    expect(sheet.colWidths[4]).toBe(80)
    expect(sheet.rowHeights[0]).toBe(36)
    expect(sheet.rowHeights[3]).toBe(28)
    expect(sheet.rowHeights[10]).toBe(48)
  })

  it('round-trips large SST (> 20 KiB total + > 9000-char Latin-1 and UTF-16 strings straddling CONTINUE boundaries)', () => {
    const longLatin1 = Array.from({ length: 9500 }, (_, i) => String.fromCharCode(65 + (i % 26))).join('')
    const longUtf16 = '漢字テスト'.repeat(1900) // 9500 UTF-16 code units = 19,000 bytes (> 2 CONTINUE chunks!)

    const cells: SpreadsheetSheetData['cells'] = {
      A1: { value: longLatin1, display: longLatin1 },
      A2: { value: longUtf16, display: longUtf16 }
    }
    // Add 300 more unique strings (~15 KiB) so total SST well exceeds 20 KiB and spans many CONTINUE records.
    for (let i = 0; i < 300; i += 1) {
      const text = `Row-${i}-payload-${'abcdefghij'.repeat(5)}-${i % 2 === 0 ? 'é' : '中'}`
      cells[`B${i + 1}`] = { value: text, display: text }
    }

    const input: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'BigSST',
          rowCount: 300,
          colCount: 2,
          colWidths: {},
          rowHeights: {},
          merges: [],
          cells
        }
      ]
    }

    const buf = writeBiff8Workbook(input)

    // Verify SST was actually split across CONTINUE records and every record <= 8224 bytes.
    const cfb = readCfb(buf)
    const wbStream = findCfbStream(cfb, 'Workbook')!
    let continueCount = 0
    let pos = 0
    while (pos + 4 <= wbStream.length) {
      const id = wbStream.readUInt16LE(pos)
      const len = wbStream.readUInt16LE(pos + 2)
      expect(len).toBeLessThanOrEqual(8224)
      if (id === BIFF8_RECORD.CONTINUE) continueCount += 1
      pos += 4 + len
    }
    expect(continueCount).toBeGreaterThanOrEqual(4)

    const { workbook } = readBiff8Workbook(buf)
    const readCells = workbook.sheets[0]!.cells
    expect(readCells.A1?.value).toBe(longLatin1)
    expect(readCells.A2?.value).toBe(longUtf16)
    expect(readCells.B1?.value).toBe(cells.B1?.value)
    expect(readCells.B150?.value).toBe(cells.B150?.value)
    expect(readCells.B300?.value).toBe(cells.B300?.value)
  })

  it('handles synthetic SST CONTINUE boundary with encoding switch (Latin-1 -> UTF-16) plus rich-text and FarEast ext bytes', () => {
    // String 0: 6 chars, rich-text (2 runs = 8 bytes) + ext (4 bytes):
    //   Chunk 0 (SST): cstTotal=2, cstUnique=2, cch=6, flags=0x0C (rich+ext, Latin-1), cRun=2, cbExt=4, first 3 chars "ABC"
    //   Chunk 1 (CONTINUE): contFlag=0x01 (switches to UTF-16LE!), remaining 3 chars "日本語" (6 bytes),
    //     first 4 bytes of rich-text runs
    //   Chunk 2 (CONTINUE): remaining 4 bytes of rich-text runs + 4 bytes of ext (no compression flag!) +
    //     String 1: "After" (cch=5, flags=0x00, "After")
    const sstChunk0 = Buffer.alloc(8 + 2 + 1 + 2 + 4 + 3)
    sstChunk0.writeUInt32LE(2, 0) // cstTotal
    sstChunk0.writeUInt32LE(2, 4) // cstUnique
    sstChunk0.writeUInt16LE(6, 8) // cch = 6
    sstChunk0.writeUInt8(0x0c, 10) // fRichSt (0x08) | fExtSt (0x04), Latin-1 (0x00)
    sstChunk0.writeUInt16LE(2, 11) // cRun = 2 (8 bytes)
    sstChunk0.writeUInt32LE(4, 13) // cbExtRst = 4 bytes
    sstChunk0.write('ABC', 17, 'latin1')

    const contChunk1 = Buffer.alloc(1 + 6 + 4)
    contChunk1.writeUInt8(0x01, 0) // continuation switches to UTF-16LE!
    contChunk1.write('日本語', 1, 'utf16le')
    contChunk1.writeUInt32LE(0x11223344, 7) // first 4 bytes of rich-text runs

    const contChunk2 = Buffer.alloc(4 + 4 + 3 + 5)
    contChunk2.writeUInt32LE(0x55667788, 0) // last 4 bytes of rich-text runs
    contChunk2.writeUInt32LE(0xdeadbeef, 4) // 4 bytes of FarEast ext
    contChunk2.writeUInt16LE(5, 8) // String 1 cch = 5
    contChunk2.writeUInt8(0x00, 10) // Latin-1
    contChunk2.write('After', 11, 'latin1')

    const makeLabelSst = (rw: number, col: number, isst: number): Buffer => {
      const p = Buffer.alloc(10)
      p.writeUInt16LE(rw, 0)
      p.writeUInt16LE(col, 2)
      p.writeUInt16LE(0, 4)
      p.writeUInt32LE(isst, 6)
      return makeRec(BIFF8_RECORD.LABELSST, p)
    }

    const buf = buildSyntheticWorkbookCfb(
      [
        makeRec(BIFF8_RECORD.SST, sstChunk0),
        makeRec(BIFF8_RECORD.CONTINUE, contChunk1),
        makeRec(BIFF8_RECORD.CONTINUE, contChunk2)
      ],
      [
        {
          name: 'RichSplit',
          body: [makeLabelSst(0, 0, 0), makeLabelSst(1, 0, 1)]
        }
      ]
    )

    const { workbook } = readBiff8Workbook(buf)
    expect(workbook.sheets[0]?.cells.A1?.value).toBe('ABC日本語')
    expect(workbook.sheets[0]?.cells.A2?.value).toBe('After')
  })

  it('creates and reads back a minimal empty BIFF8 .xls workbook', () => {
    const emptyBuf = createEmptyBiff8WorkbookBuffer()
    expect(isCfbBuffer(emptyBuf)).toBe(true)

    const { workbook, warnings } = readBiff8Workbook(emptyBuf)
    expect(workbook.sheets.length).toBe(1)
    expect(workbook.sheets[0]?.name).toBe('Sheet1')
    expect(workbook.sheets[0]?.cells).toEqual({})
    expect(workbook.activeSheetIndex).toBe(0)
    expect(warnings.some((w) => w.code === 'legacy-xls')).toBe(true)
  })

  it('detects VBA macros, chart sheets, and PivotTables warnings', () => {
    const buf = buildSyntheticWorkbookCfb(
      [],
      [
        {
          name: 'Data',
          dt: 0x00,
          body: [makeRec(BIFF8_RECORD.SXVIEW, Buffer.alloc(4))]
        },
        {
          name: 'SalesChart',
          dt: 0x02,
          body: []
        }
      ],
      [{ name: '_VBA_PROJECT_CUR', data: Buffer.from([0x01, 0x02, 0x03]) }]
    )

    const { workbook, warnings } = readBiff8Workbook(buf)
    expect(workbook.sheets.map((s) => s.name)).toEqual(['Data'])
    const codes = warnings.map((w) => w.code)
    expect(codes).toContain('legacy-xls')
    expect(codes).toContain('vba-macros')
    expect(codes).toContain('charts')
    expect(codes).toContain('pivot-tables')
  })

  it('throws clear errors for encrypted FILEPASS workbooks, legacy BIFF5 Book streams, and corrupt buffers', () => {
    // 1. Synthetic FILEPASS encrypted workbook
    const encryptedBuf = buildSyntheticWorkbookCfb(
      [makeRec(BIFF8_RECORD.FILEPASS, Buffer.alloc(6))],
      [{ name: 'Sheet1', body: [] }]
    )
    expect(() => readBiff8Workbook(encryptedBuf)).toThrow(/Encrypted \.xls workbooks are not supported/i)

    // 2. Legacy BIFF5 "Book" stream
    const biff5Buf = writeCfb([{ name: 'Book', data: Buffer.from([0x09, 0x08, 0x08, 0x00, 0x00, 0x05, 0x05, 0x00, 0x00, 0x00, 0x00, 0x00]) }])
    expect(() => readBiff8Workbook(biff5Buf)).toThrow(/BIFF5/i)

    // 3. Corrupt non-CFB buffer
    expect(() => readBiff8Workbook(Buffer.from('not an xls file at all'))).toThrow()

    // 4. CFB container missing Workbook stream
    const noWbCfb = writeCfb([{ name: 'SummaryInformation', data: Buffer.from([1, 2, 3, 4]) }])
    expect(() => readBiff8Workbook(noWbCfb)).toThrow(/missing Workbook stream/i)
  })

  it('round-trips Unicode sheet names and 3D multi-sheet range formulas', () => {
    const input: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: '売上データ',
          rowCount: 2,
          colCount: 2,
          colWidths: {},
          rowHeights: {},
          merges: [],
          cells: {
            A1: { value: 100, display: '100' },
            B1: { formula: '=SUM(Sheet2:Sheet3!A1)', value: 350, display: '350' }
          }
        },
        {
          name: 'Sheet2',
          rowCount: 2,
          colCount: 2,
          colWidths: {},
          rowHeights: {},
          merges: [],
          cells: { A1: { value: 150, display: '150' } }
        },
        {
          name: 'Sheet3',
          rowCount: 2,
          colCount: 2,
          colWidths: {},
          rowHeights: {},
          merges: [],
          cells: { A1: { value: 200, display: '200' } }
        }
      ]
    }

    const buf = writeBiff8Workbook(input)
    const { workbook } = readBiff8Workbook(buf)
    expect(workbook.sheets[0]?.name).toBe('売上データ')
    expect(workbook.sheets[0]?.cells.B1?.formula).toBe('=SUM(Sheet2:Sheet3!A1)')
    expect(workbook.sheets[0]?.cells.B1?.value).toBe(350)
  })

  it('decodes synthetic LABEL, RSTRING, MULBLANK, and NAME (PtgName) records', () => {
    // NAME record #1: "TaxRate"
    const nameStr = 'TaxRate'
    const namePayload = Buffer.alloc(15 + nameStr.length)
    namePayload.writeUInt16LE(0, 0) // grbit
    namePayload.writeUInt8(0, 2) // chKey
    namePayload.writeUInt8(nameStr.length, 3) // cch
    namePayload.writeUInt16LE(0, 4) // cce
    namePayload.writeUInt8(0x00, 14) // Latin-1 flags
    namePayload.write(nameStr, 15, 'latin1')

    // XF 0: plain; XF 1: yellow solid fill (icvFore=13 '#FFFF00')
    const xfPlain = Buffer.alloc(20)
    const xfYellow = Buffer.alloc(20)
    xfYellow.writeUInt32LE((1 << 26) >>> 0, 14)
    xfYellow.writeUInt16LE(13 | (65 << 7), 18)

    // LABEL at A1: "Legacy Label"
    const labelText = 'Legacy Label'
    const labelPayload = Buffer.alloc(9 + labelText.length)
    labelPayload.writeUInt16LE(0, 0)
    labelPayload.writeUInt16LE(0, 2)
    labelPayload.writeUInt16LE(0, 4)
    labelPayload.writeUInt16LE(labelText.length, 6)
    labelPayload.writeUInt8(0x00, 8)
    labelPayload.write(labelText, 9, 'latin1')

    // RSTRING at B1: "RichText" + 1 formatting run
    const rstrText = 'RichText'
    const rstrPayload = Buffer.alloc(9 + rstrText.length + 6)
    rstrPayload.writeUInt16LE(0, 0)
    rstrPayload.writeUInt16LE(1, 2)
    rstrPayload.writeUInt16LE(0, 4)
    rstrPayload.writeUInt16LE(rstrText.length, 6)
    rstrPayload.writeUInt8(0x00, 8)
    rstrPayload.write(rstrText, 9, 'latin1')

    // MULBLANK at A2:B2 with XF 0 (plain, skipped) and XF 1 (yellow fill, kept)
    const mulBlank = Buffer.alloc(10)
    mulBlank.writeUInt16LE(1, 0) // row 1
    mulBlank.writeUInt16LE(0, 2) // colFirst = 0
    mulBlank.writeUInt16LE(0, 4) // A2 ixfe = 0
    mulBlank.writeUInt16LE(1, 6) // B2 ixfe = 1
    mulBlank.writeUInt16LE(1, 8) // colLast = 1

    // FORMULA at C1 referencing defined name #1: PtgName (0x43, nameIdx=1, reserved=0)
    const fPayload = Buffer.alloc(22 + 5)
    fPayload.writeUInt16LE(0, 0)
    fPayload.writeUInt16LE(2, 2)
    fPayload.writeUInt16LE(0, 4)
    fPayload.writeDoubleLE(0.08, 6)
    fPayload.writeUInt16LE(5, 20)
    fPayload.writeUInt8(0x43, 22) // PtgNameV
    fPayload.writeUInt16LE(1, 23) // 1-based name index
    fPayload.writeUInt16LE(0, 25)

    const buf = buildSyntheticWorkbookCfb(
      [
        makeRec(BIFF8_RECORD.XF, xfPlain),
        makeRec(BIFF8_RECORD.XF, xfYellow),
        makeRec(BIFF8_RECORD.NAME, namePayload)
      ],
      [
        {
          name: 'LegacyRecs',
          body: [
            makeRec(BIFF8_RECORD.LABEL, labelPayload),
            makeRec(BIFF8_RECORD.RSTRING, rstrPayload),
            makeRec(BIFF8_RECORD.MULBLANK, mulBlank),
            makeRec(BIFF8_RECORD.FORMULA, fPayload)
          ]
        }
      ]
    )

    const { workbook } = readBiff8Workbook(buf)
    const cells = workbook.sheets[0]!.cells
    expect(cells.A1?.value).toBe('Legacy Label')
    expect(cells.B1?.value).toBe('RichText')
    expect(cells.A2).toBeUndefined()
    expect(cells.B2?.value).toBeNull()
    expect(cells.B2?.style?.fill).toBe('#FFFF00')
    expect(cells.C1?.formula).toBe('=TaxRate')
    expect(cells.C1?.value).toBe(0.08)
  })
})
