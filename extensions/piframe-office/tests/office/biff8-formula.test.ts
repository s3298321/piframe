/**
 * Unit tests for clean-room BIFF8 shared types/helpers (`biff8-types.ts`)
 * and BIFF8 RPN formula compiler & decompiler (`biff8-formula.ts`).
 */

import { describe, expect, it } from 'vitest'
import {
  BIFF8_FUNCTIONS,
  BIFF8_FUNCTION_INDEX_BY_NAME,
  compileBiff8Formula,
  decompileBiff8Formula,
  type Biff8FormulaDecodeContext,
  type Biff8FormulaEncodeContext
} from '../../src/main/project/office/xls/biff8-formula'
import {
  BIFF8_ERROR_TO_STRING,
  BIFF8_RECORD,
  BUILTIN_NUMFMTS,
  DEFAULT_BIFF8_PALETTE,
  STRING_TO_BIFF8_ERROR,
  biff8ErrorToString,
  dateToExcelSerial,
  decodeRkNumber,
  encodeBiff8ShortString,
  encodeBiff8UnicodeString,
  excelSerialToDate,
  findOrAddPaletteColor,
  icvToHex,
  isDateNumFmt,
  readBiff8String,
  stringToBiff8Error
} from '../../src/main/project/office/xls/biff8-types'

function createContexts(sheetNames: readonly string[] = ['Sheet1', 'Sheet2', 'Q1 Data', 'Q2 Data']) {
  const externSheets: Array<{ firstSheet: number; lastSheet: number; externalBookName?: string }> = []

  const encodeCtx: Biff8FormulaEncodeContext = {
    sheetNames,
    resolveExternSheetIndex: (firstSheet: number, lastSheet: number): number => {
      const existing = externSheets.findIndex(
        (e) => e.firstSheet === firstSheet && e.lastSheet === lastSheet && e.externalBookName === undefined
      )
      if (existing !== -1) return existing
      externSheets.push({ firstSheet, lastSheet })
      return externSheets.length - 1
    }
  }

  const decodeCtx: Biff8FormulaDecodeContext = {
    sheetNames,
    externSheets,
    definedNames: ['TaxRate', 'TotalSales'],
    cellRow: 0,
    cellCol: 0
  }

  return { encodeCtx, decodeCtx, externSheets }
}

function roundTrip(formula: string, sheetNames?: readonly string[]): { rgce: Buffer; decoded: string } {
  const { encodeCtx, decodeCtx } = createContexts(sheetNames)
  const rgce = compileBiff8Formula(formula, encodeCtx)
  expect(rgce, `Expected formula to compile: ${formula}`).not.toBeNull()
  const decoded = decompileBiff8Formula(rgce!, decodeCtx)
  return { rgce: rgce!, decoded }
}

describe('biff8-types', () => {
  it('exposes core BIFF8 record ID constants and built-in formats', () => {
    expect(BIFF8_RECORD.BOF).toBe(0x0809)
    expect(BIFF8_RECORD.EOF).toBe(0x000a)
    expect(BIFF8_RECORD.SST).toBe(0x00fc)
    expect(BIFF8_RECORD.CONTINUE).toBe(0x003c)
    expect(BIFF8_RECORD.FORMULA).toBe(0x0006)
    expect(BIFF8_RECORD.SHRFMLA).toBe(0x04bc)
    expect(BUILTIN_NUMFMTS[0]).toBe('General')
    expect(BUILTIN_NUMFMTS[14]).toBe('m/d/yy')
    expect(BUILTIN_NUMFMTS[22]).toBe('m/d/yy h:mm')
    expect(BUILTIN_NUMFMTS[49]).toBe('@')
  })

  it('detects date/time number formats without false positives', () => {
    expect(isDateNumFmt('m/d/yy')).toBe(true)
    expect(isDateNumFmt('yyyy-mm-dd')).toBe(true)
    expect(isDateNumFmt('d-mmm-yy')).toBe(true)
    expect(isDateNumFmt('m/d/yy h:mm')).toBe(true)
    expect(isDateNumFmt('h:mm:ss AM/PM')).toBe(true)
    expect(isDateNumFmt('[h]:mm:ss')).toBe(true)
    expect(isDateNumFmt('[$-409]mmmm d, yyyy')).toBe(true)

    expect(isDateNumFmt('General')).toBe(false)
    expect(isDateNumFmt('0.00')).toBe(false)
    expect(isDateNumFmt('#,##0.00')).toBe(false)
    expect(isDateNumFmt('$#,##0;[Red]($#,##0)')).toBe(false)
    expect(isDateNumFmt('0.00%')).toBe(false)
    expect(isDateNumFmt('0.00E+00')).toBe(false)
    expect(isDateNumFmt('#,##0 "days"')).toBe(false)
    expect(isDateNumFmt('@')).toBe(false)
  })

  it('resolves palette colors and allocates custom colors cleanly', () => {
    expect(DEFAULT_BIFF8_PALETTE).toHaveLength(64)
    expect(icvToHex(0)).toBe('#000000')
    expect(icvToHex(10)).toBe('#FF0000')
    expect(icvToHex(64)).toBeUndefined()
    expect(icvToHex(65)).toBeUndefined()
    expect(icvToHex(0x7fff)).toBeUndefined()

    const palette = [...DEFAULT_BIFF8_PALETTE]
    const redIdx = findOrAddPaletteColor('#ff0000', palette)
    expect(redIdx).toBe(10)

    const custom1 = findOrAddPaletteColor('#123456', palette)
    expect(custom1).toBeGreaterThanOrEqual(8)
    expect(custom1).toBeLessThan(64)
    expect(icvToHex(custom1, palette)).toBe('#123456')
    expect(findOrAddPaletteColor('#123456', palette)).toBe(custom1)

    // Filling all 56 custom slots should not overwrite earlier custom slots and should fall back to nearest color
    const freshPalette = [...DEFAULT_BIFF8_PALETTE]
    const assigned = new Set<number>()
    for (let i = 0; i < 56; i += 1) {
      const hex = `#${(i * 4 + 1).toString(16).padStart(2, '0')}22${(255 - i * 4).toString(16).padStart(2, '0')}`
      const idx = findOrAddPaletteColor(hex, freshPalette)
      assigned.add(idx)
    }
    expect(assigned.size).toBe(56)
    const fallbackIdx = findOrAddPaletteColor('#0122FF', freshPalette)
    expect(fallbackIdx).toBeGreaterThanOrEqual(8)
    expect(fallbackIdx).toBeLessThan(64)
  })

  it('maps BIFF8 error codes bidirectionally', () => {
    for (const [codeStr, text] of Object.entries(BIFF8_ERROR_TO_STRING)) {
      const code = Number(codeStr)
      expect(biff8ErrorToString(code)).toBe(text)
      expect(stringToBiff8Error(text)).toBe(code)
      expect(STRING_TO_BIFF8_ERROR[text]).toBe(code)
    }
    expect(biff8ErrorToString(0xff)).toBe('#VALUE!')
    expect(stringToBiff8Error('#UNKNOWN!')).toBeUndefined()
  })

  it('decodes all four RK number variants without signed-shift bugs', () => {
    // IEEE-754 float64 (bit 1 = 0, bit 0 = 0): 1.0 = 0x3FF00000_00000000
    expect(decodeRkNumber(0x3ff00000)).toBe(1)
    // IEEE-754 float64 / 100 (bit 1 = 0, bit 0 = 1): 1.0 / 100 = 0.01
    expect(decodeRkNumber(0x3ff00001)).toBe(0.01)
    // Negative IEEE-754 float64: -2.0 = 0xC0000000_00000000
    expect(decodeRkNumber(0xc0000000)).toBe(-2)
    // 30-bit signed positive int (bit 1 = 1, bit 0 = 0): 12345678 -> (12345678 << 2) | 2 = 0x02F1853A
    expect(decodeRkNumber(0x02f1853a)).toBe(12345678)
    // 30-bit signed positive int / 100 (bit 1 = 1, bit 0 = 1): 123456.78
    expect(decodeRkNumber(0x02f1853b)).toBe(123456.78)
    // 30-bit signed negative int: -1 -> ((-1) << 2) | 2 = -2 (0xFFFFFFFE unsigned)
    expect(decodeRkNumber(0xfffffffe)).toBe(-1)
    // 30-bit signed negative int / 100: -1234 -> -12.34
    expect(decodeRkNumber(((-1234 << 2) | 3) >>> 0)).toBe(-12.34)
    // Minimum 30-bit signed int: -536870912
    expect(decodeRkNumber(0x80000002)).toBe(-536870912)
    // Maximum 30-bit signed int: 536870911
    expect(decodeRkNumber(0x7ffffffe)).toBe(536870911)
  })

  it('converts Excel serial dates in both 1900 (with leap-year bug) and 1904 systems', () => {
    // 1900 date system
    expect(excelSerialToDate(1, false)).toBe('1900-01-01')
    expect(excelSerialToDate(59, false)).toBe('1900-02-28')
    expect(excelSerialToDate(60, false)).toBe('1900-02-29')
    expect(excelSerialToDate(61, false)).toBe('1900-03-01')
    expect(excelSerialToDate(45658, false)).toBe('2025-01-01')
    expect(excelSerialToDate(45658.5, false)).toBe('2025-01-01T12:00:00.000Z')

    expect(dateToExcelSerial('1900-01-01', false)).toBe(1)
    expect(dateToExcelSerial('1900-02-28', false)).toBe(59)
    expect(dateToExcelSerial('1900-02-29', false)).toBe(60)
    expect(dateToExcelSerial('1900-03-01', false)).toBe(61)
    expect(dateToExcelSerial('2025-01-01', false)).toBe(45658)
    expect(dateToExcelSerial('2025-01-01T12:00:00.000Z', false)).toBe(45658.5)

    // 1904 date system
    expect(excelSerialToDate(0, true)).toBe('1904-01-01')
    expect(excelSerialToDate(1, true)).toBe('1904-01-02')
    expect(excelSerialToDate(44196, true)).toBe('2025-01-01')
    expect(dateToExcelSerial('1904-01-01', true)).toBe(0)
    expect(dateToExcelSerial('2025-01-01', true)).toBe(44196)
  })

  it('encodes and decodes BIFF8 short and 2-byte Unicode strings including rich-text and ext skips', () => {
    const shortAscii = encodeBiff8ShortString('Sheet1')
    expect(shortAscii.readUInt8(0)).toBe(6)
    expect(shortAscii.readUInt8(1)).toBe(0x00)
    expect(readBiff8String(shortAscii, 0, 1)).toEqual({ text: 'Sheet1', bytesRead: shortAscii.length })

    const shortUtf16 = encodeBiff8ShortString('売上データ')
    expect(shortUtf16.readUInt8(0)).toBe(5)
    expect(shortUtf16.readUInt8(1)).toBe(0x01)
    expect(readBiff8String(shortUtf16, 0, 1)).toEqual({ text: '売上データ', bytesRead: shortUtf16.length })

    const longUtf16 = encodeBiff8UnicodeString('Hello 世界 — café')
    expect(longUtf16.readUInt16LE(0)).toBe(15)
    expect(longUtf16.readUInt8(2)).toBe(0x01)
    expect(readBiff8String(longUtf16, 0, 2)).toEqual({
      text: 'Hello 世界 — café',
      bytesRead: longUtf16.length
    })

    // Rich-text (fRichSt = 0x08) + phonetic ext (fExtSt = 0x04) skip verification
    const richExt = Buffer.alloc(2 + 1 + 2 + 4 + 3 + 2 * 4 + 5)
    let p = 0
    richExt.writeUInt16LE(3, p); p += 2 // cch = 3
    richExt.writeUInt8(0x0c, p); p += 1 // fRichSt | fExtSt (Latin-1)
    richExt.writeUInt16LE(2, p); p += 2 // cRun = 2 (8 bytes)
    richExt.writeUInt32LE(5, p); p += 4 // cbExtRst = 5
    richExt.write('ABC', p, 'latin1'); p += 3
    p += 8 + 5
    expect(readBiff8String(richExt, 0, 2)).toEqual({ text: 'ABC', bytesRead: p })
  })
})

describe('biff8-formula', () => {
  it('populates the BIFF8 function table with core Excel 97-2003 functions', () => {
    expect(BIFF8_FUNCTIONS[0]?.name).toBe('COUNT')
    expect(BIFF8_FUNCTIONS[1]?.name).toBe('IF')
    expect(BIFF8_FUNCTIONS[4]?.name).toBe('SUM')
    expect(BIFF8_FUNCTIONS[27]?.name).toBe('ROUND')
    expect(BIFF8_FUNCTIONS[64]?.name).toBe('MATCH')
    expect(BIFF8_FUNCTIONS[102]?.name).toBe('VLOOKUP')
    expect(BIFF8_FUNCTIONS[221]?.name).toBe('TODAY')
    expect(BIFF8_FUNCTIONS[345]?.name).toBe('SUMIF')
    expect(BIFF8_FUNCTIONS[346]?.name).toBe('COUNTIF')
    expect(BIFF8_FUNCTIONS[359]?.name).toBe('HYPERLINK')
    expect(BIFF8_FUNCTION_INDEX_BY_NAME['VLOOKUP']).toBe(102)
    expect(BIFF8_FUNCTION_INDEX_BY_NAME['ERROR.TYPE']).toBe(261)
  })

  it('round-trips operator precedence, unary operators, percent, and parentheses', () => {
    expect(roundTrip('=1+2*3').decoded).toBe('=1+2*3')
    expect(roundTrip('=(1+2)*3').decoded).toBe('=(1+2)*3')
    expect(roundTrip('=10-3-2').decoded).toBe('=10-3-2')
    expect(roundTrip('=10-(3-2)').decoded).toBe('=10-(3-2)')
    expect(roundTrip('=2^3^2').decoded).toBe('=2^3^2')
    expect(roundTrip('=2^(3^2)').decoded).toBe('=2^(3^2)')
    expect(roundTrip('=-2^2').decoded).toBe('=-2^2')
    expect(roundTrip('=-(2^2)').decoded).toBe('=-(2^2)')
    expect(roundTrip('=+A1').decoded).toBe('=+A1')
    expect(roundTrip('=-A1').decoded).toBe('=-A1')
    expect(roundTrip('=50%').decoded).toBe('=50%')
    expect(roundTrip('=(A1+B1)%').decoded).toBe('=(A1+B1)%')
    expect(roundTrip('="a"&"b"&"c"').decoded).toBe('="a"&"b"&"c"')
    expect(roundTrip('=A1=B1').decoded).toBe('=A1=B1')
    expect(roundTrip('=A1<>B1').decoded).toBe('=A1<>B1')
    expect(roundTrip('=A1<B1').decoded).toBe('=A1<B1')
    expect(roundTrip('=A1<=B1').decoded).toBe('=A1<=B1')
    expect(roundTrip('=A1>B1').decoded).toBe('=A1>B1')
    expect(roundTrip('=A1>=B1').decoded).toBe('=A1>=B1')
    expect(roundTrip('=A1+B1*C1/D1-E1').decoded).toBe('=A1+B1*C1/D1-E1')
  })

  it('round-trips literals: integers, floats, strings with escaped quotes, Unicode strings, booleans, and errors', () => {
    expect(roundTrip('=0').decoded).toBe('=0')
    expect(roundTrip('=65535').decoded).toBe('=65535')
    expect(roundTrip('=65536').decoded).toBe('=65536')
    expect(roundTrip('=3.14159').decoded).toBe('=3.14159')
    expect(roundTrip('="hello ""world"""').decoded).toBe('="hello ""world"""')
    expect(roundTrip('="日本語テスト"').decoded).toBe('="日本語テスト"')
    expect(roundTrip('=TRUE').decoded).toBe('=TRUE')
    expect(roundTrip('=FALSE').decoded).toBe('=FALSE')
    expect(roundTrip('=#DIV/0!').decoded).toBe('=#DIV/0!')
    expect(roundTrip('=#REF!').decoded).toBe('=#REF!')
    expect(roundTrip('=#N/A').decoded).toBe('=#N/A')
    expect(roundTrip('=#NAME?').decoded).toBe('=#NAME?')
    expect(roundTrip('=#VALUE!').decoded).toBe('=#VALUE!')
    expect(roundTrip('=#NUM!').decoded).toBe('=#NUM!')
    expect(roundTrip('=#NULL!').decoded).toBe('=#NULL!')

    // Check PtgInt vs PtgNum encoding
    const intCompiled = roundTrip('=42').rgce
    expect(intCompiled.readUInt8(0)).toBe(0x1e)
    const numCompiled = roundTrip('=100000').rgce
    expect(numCompiled.readUInt8(0)).toBe(0x1f)
  })

  it('round-trips relative/absolute cell references, 2D areas, and 3D cross-sheet refs', () => {
    expect(roundTrip('=A1').decoded).toBe('=A1')
    expect(roundTrip('=$A1').decoded).toBe('=$A1')
    expect(roundTrip('=A$1').decoded).toBe('=A$1')
    expect(roundTrip('=$A$1').decoded).toBe('=$A$1')
    expect(roundTrip('=IV65536').decoded).toBe('=IV65536')
    expect(roundTrip('=A1:D10').decoded).toBe('=A1:D10')
    expect(roundTrip('=$A$1:$D$10').decoded).toBe('=$A$1:$D$10')
    expect(roundTrip('=Sheet2!A1').decoded).toBe('=Sheet2!A1')
    expect(roundTrip("='Q1 Data'!$B$2:$B$5").decoded).toBe("='Q1 Data'!$B$2:$B$5")
    expect(roundTrip("=Sheet2!A1 + 'Q1 Data'!B2:B5").decoded).toBe("=Sheet2!A1+'Q1 Data'!B2:B5")
    expect(roundTrip('=SUM(Sheet1:Sheet2!A1:A5)').decoded).toBe('=SUM(Sheet1:Sheet2!A1:A5)')
    expect(roundTrip("=SUM('Q1 Data:Q2 Data'!B2:B10)").decoded).toBe("=SUM('Q1 Data:Q2 Data'!B2:B10)")
  })

  it('emits proper R vs V operand classes for ranges vs scalar value expressions', () => {
    const { encodeCtx } = createContexts()

    // Value expression: A1+B1 -> both PtgRefV (0x44)
    const addRgce = compileBiff8Formula('=A1+B1', encodeCtx)!
    expect(addRgce.readUInt8(0)).toBe(0x44) // PtgRefV
    expect(addRgce.readUInt8(5)).toBe(0x44) // PtgRefV
    expect(addRgce.readUInt8(10)).toBe(0x03) // PtgAdd

    // Range argument: SUM(A1:A5) -> PtgAreaR (0x25) + PtgFuncVarV (0x42)
    const sumRgce = compileBiff8Formula('=SUM(A1:A5)', encodeCtx)!
    expect(sumRgce.readUInt8(0)).toBe(0x25) // PtgAreaR
    expect(sumRgce.readUInt8(9)).toBe(0x42) // PtgFuncVarV
    expect(sumRgce.readUInt8(10)).toBe(1) // cparams = 1
    expect(sumRgce.readUInt16LE(11)).toBe(4) // iftab = SUM (4)

    // 3D range inside SUM: SUM('Q1 Data'!B2:B5) -> PtgArea3dR (0x3B)
    const sum3dRgce = compileBiff8Formula("=SUM('Q1 Data'!B2:B5)", encodeCtx)!
    expect(sum3dRgce.readUInt8(0)).toBe(0x3b) // PtgArea3dR

    // 3D scalar ref in addition: Sheet2!A1+1 -> PtgRef3dV (0x5A)
    const add3dRgce = compileBiff8Formula('=Sheet2!A1+1', encodeCtx)!
    expect(add3dRgce.readUInt8(0)).toBe(0x5a) // PtgRef3dV

    // Fixed-arity function ROUND(A1, 2) -> PtgFuncV (0x41)
    const roundRgce = compileBiff8Formula('=ROUND(A1, 2)', encodeCtx)!
    expect(roundRgce.readUInt8(0)).toBe(0x44) // PtgRefV
    expect(roundRgce.readUInt8(5)).toBe(0x1e) // PtgInt
    expect(roundRgce.readUInt8(8)).toBe(0x41) // PtgFuncV
    expect(roundRgce.readUInt16LE(9)).toBe(27) // iftab = ROUND (27)
  })

  it('round-trips built-in PtgFunc and PtgFuncVar functions including nested calls and missing args', () => {
    const cases: Array<[string, string]> = [
      ['=SUM(A1:A5)', '=SUM(A1:A5)'],
      ['=AVERAGE(A1:A10, B1:B10)', '=AVERAGE(A1:A10,B1:B10)'],
      ['=IF(A1>=10, "ok", "no")', '=IF(A1>=10,"ok","no")'],
      ['=VLOOKUP(A1, $B$1:$D$20, 3, FALSE)', '=VLOOKUP(A1,$B$1:$D$20,3,FALSE)'],
      ['=INDEX(A1:C5, 2, 3)', '=INDEX(A1:C5,2,3)'],
      ['=INDEX(A1:C5, , 2)', '=INDEX(A1:C5,,2)'],
      ['=MATCH("foo", A1:A10, 0)', '=MATCH("foo",A1:A10,0)'],
      ['=CONCATENATE(A1, " - ", B1)', '=CONCATENATE(A1," - ",B1)'],
      ['=AND(A1>0, B1<10, NOT(C1=0))', '=AND(A1>0,B1<10,NOT(C1=0))'],
      ['=OR(A1=1, A1=2)', '=OR(A1=1,A1=2)'],
      ['=ROUND(A1*B1, 2)', '=ROUND(A1*B1,2)'],
      ['=COUNTIF(A1:A20, ">5")', '=COUNTIF(A1:A20,">5")'],
      ['=SUMIF(A1:A20, "Active", B1:B20)', '=SUMIF(A1:A20,"Active",B1:B20)'],
      ['=TODAY()', '=TODAY()'],
      ['=DATE(2025, 1, 15)', '=DATE(2025,1,15)'],
      ['=IF(ISNA(MATCH(A1,B1:B10,0)),0,INDEX(C1:C10,MATCH(A1,B1:B10,0)))', '=IF(ISNA(MATCH(A1,B1:B10,0)),0,INDEX(C1:C10,MATCH(A1,B1:B10,0)))'],
      ['=SUM(A1:C3 B2:D4)', '=SUM(A1:C3 B2:D4)'],
      ['=SUM((A1:A5,C1:C5))', '=SUM((A1:A5,C1:C5))']
    ]

    for (const [input, expected] of cases) {
      expect(roundTrip(input).decoded).toBe(expected)
    }

    // Also accepts formulas without leading '='
    expect(roundTrip('SUM(A1:A3)').decoded).toBe('=SUM(A1:A3)')
  })

  it('decodes PtgRefN and PtgAreaN relative offsets for shared formulas', () => {
    const { decodeCtx } = createContexts()

    // Shared formula: =A{row}+B{row} placed in column C (col 2), rows 2..5
    // At any cell (r, c):
    //   ref1 = col offset -2 (0xFE), row offset 0 (0x0000), both relative (0xC000)
    //   ref2 = col offset -1 (0xFF), row offset 0 (0x0000), col relative + row absolute $1 (row=0, 0x4000)
    const rgce = Buffer.alloc(5 + 5 + 1)
    let p = 0
    // PtgRefN V-class (0x4C): rowOffset=0, colOffset=-2 (0xFE) | 0xC000
    rgce.writeUInt8(0x4c, p); p += 1
    rgce.writeUInt16LE(0x0000, p); p += 2
    rgce.writeUInt16LE(0xc000 | 0xfe, p); p += 2
    // PtgRefN V-class (0x4C): absRow=0 ($1), colOffset=-1 (0xFF) | 0x4000
    rgce.writeUInt8(0x4c, p); p += 1
    rgce.writeUInt16LE(0x0000, p); p += 2
    rgce.writeUInt16LE(0x4000 | 0xff, p); p += 2
    // PtgAdd (0x03)
    rgce.writeUInt8(0x03, p)

    expect(decompileBiff8Formula(rgce, { ...decodeCtx, cellRow: 1, cellCol: 2 })).toBe('=A2+B$1')
    expect(decompileBiff8Formula(rgce, { ...decodeCtx, cellRow: 4, cellCol: 2 })).toBe('=A5+B$1')

    // PtgAreaN (0x2D R-class) inside tAttrSum (0x19 0x10 0x00 0x00)
    // Relative range from (rowOffset=-2, colOffset=0) to (rowOffset=-1, colOffset=0)
    const areaShr = Buffer.alloc(9 + 4)
    p = 0
    areaShr.writeUInt8(0x2d, p); p += 1
    areaShr.writeUInt16LE(0xfffe, p); p += 2 // rwFirst = -2
    areaShr.writeUInt16LE(0xffff, p); p += 2 // rwLast = -1
    areaShr.writeUInt16LE(0xc000 | 0x00, p); p += 2 // colFirst = +0 (rel)
    areaShr.writeUInt16LE(0xc000 | 0x00, p); p += 2 // colLast = +0 (rel)
    // PtgAttr tAttrSum
    areaShr.writeUInt8(0x19, p); p += 1
    areaShr.writeUInt8(0x10, p); p += 1
    areaShr.writeUInt16LE(0x0000, p)

    expect(decompileBiff8Formula(areaShr, { ...decodeCtx, cellRow: 5, cellCol: 1 })).toBe('=SUM(B4:B5)')
  })

  it('decodes PtgAttr (tAttrSum, tAttrIf, tAttrSkip, tAttrChoose, tAttrSpace, tAttrVolatile), PtgName, PtgMem*, and PtgArray', () => {
    const { decodeCtx } = createContexts()

    // IF(A1>0, TaxRate, 0) with real Excel tAttrVolatile, tAttrIf, tAttrSkip, and PtgName
    const chunks: Buffer[] = [
      Buffer.from([0x19, 0x01, 0x00, 0x00]), // tAttrVolatile
      Buffer.from([0x19, 0x40, 0x00, 0x01]), // tAttrSpace
      Buffer.from([0x44, 0x00, 0x00, 0x00, 0xc0]), // PtgRefV A1
      Buffer.from([0x1e, 0x00, 0x00]), // PtgInt 0
      Buffer.from([0x0d]), // PtgGT
      Buffer.from([0x19, 0x02, 0x09, 0x00]), // tAttrIf
      Buffer.from([0x43, 0x01, 0x00, 0x00, 0x00]), // PtgNameV idx=1 -> TaxRate
      Buffer.from([0x19, 0x08, 0x05, 0x00]), // tAttrSkip
      Buffer.from([0x1e, 0x00, 0x00]), // PtgInt 0
      Buffer.from([0x19, 0x08, 0x03, 0x00]), // tAttrSkip
      Buffer.from([0x42, 0x03, 0x01, 0x00]) // PtgFuncVarV(3, IF)
    ]
    expect(decompileBiff8Formula(Buffer.concat(chunks), decodeCtx)).toBe('=IF(A1>0,TaxRate,0)')

    // CHOOSE(1, 10, 20) with tAttrChoose (wAttr = 2 -> (2 + 1) * 2 = 6 bytes jump table)
    const chooseChunks: Buffer[] = [
      Buffer.from([0x1e, 0x01, 0x00]), // PtgInt 1
      Buffer.from([0x19, 0x04, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]), // tAttrChoose
      Buffer.from([0x1e, 0x0a, 0x00]), // PtgInt 10
      Buffer.from([0x1e, 0x14, 0x00]), // PtgInt 20
      Buffer.from([0x42, 0x03, 0x64, 0x00]) // PtgFuncVarV(3, CHOOSE=100)
    ]
    expect(decompileBiff8Formula(Buffer.concat(chooseChunks), decodeCtx)).toBe('=CHOOSE(1,10,20)')

    // PtgArray (0x40 + 7 zero bytes) with trailing rgb: 2 cols x 2 rows = {1,2;"a",TRUE}
    const arrayRgce = Buffer.from([0x40, 0, 0, 0, 0, 0, 0, 0])
    const num1 = Buffer.alloc(9); num1.writeUInt8(0x01, 0); num1.writeDoubleLE(1, 1)
    const num2 = Buffer.alloc(9); num2.writeUInt8(0x01, 0); num2.writeDoubleLE(2, 1)
    const strA = Buffer.concat([Buffer.from([0x02]), encodeBiff8UnicodeString('a')])
    const boolT = Buffer.from([0x04, 1, 0, 0, 0, 0, 0, 0, 0])
    const arrayRgb = Buffer.concat([Buffer.from([1, 1, 0]), num1, num2, strA, boolT])
    expect(decompileBiff8Formula(arrayRgce, decodeCtx, arrayRgb)).toBe('={1,2;"a",TRUE}')
  })

  it('returns null from compiler on unsupported constructs and safely handles malformed rgce buffers', () => {
    const { encodeCtx, decodeCtx } = createContexts()

    // Unsupported constructs return null cleanly
    expect(compileBiff8Formula('', encodeCtx)).toBeNull()
    expect(compileBiff8Formula('=', encodeCtx)).toBeNull()
    expect(compileBiff8Formula('=XLOOKUP(A1,B1:B5,C1:C5)', encodeCtx)).toBeNull()
    expect(compileBiff8Formula('=UnknownSheet!A1', encodeCtx)).toBeNull()
    expect(compileBiff8Formula('=XFD1', encodeCtx)).toBeNull() // col > 255
    expect(compileBiff8Formula('=A65537', encodeCtx)).toBeNull() // row > 65536
    expect(compileBiff8Formula('=ROUND(A1)', encodeCtx)).toBeNull() // too few args
    expect(compileBiff8Formula('="unterminated', encodeCtx)).toBeNull()
    expect(compileBiff8Formula(`="${'x'.repeat(256)}"`, encodeCtx)).toBeNull() // PtgStr > 255 chars

    // Malformed / truncated rgce buffers never throw
    const malformedBuffers: Buffer[] = [
      Buffer.alloc(0),
      Buffer.from([0x1f, 0x01, 0x02]), // truncated PtgNum
      Buffer.from([0x44, 0x00, 0x00]), // truncated PtgRef
      Buffer.from([0x25, 0x00, 0x00, 0x01]), // truncated PtgArea
      Buffer.from([0x17, 0x10, 0x00, 0x41]), // truncated PtgStr
      Buffer.from([0x19, 0x04, 0x20, 0x00]), // truncated tAttrChoose
      Buffer.from([0x03]), // PtgAdd with empty stack
      Buffer.from([0x42, 0x05, 0x04, 0x00]), // PtgFuncVar stack underflow
      Buffer.from([0xff, 0xfe, 0xfd]), // unknown token bytes
      Buffer.from([0x01, 0x00, 0x00, 0x00, 0x00]) // PtgExp
    ]

    for (const buf of malformedBuffers) {
      expect(() => decompileBiff8Formula(buf, decodeCtx)).not.toThrow()
      expect(decompileBiff8Formula(buf, decodeCtx)).toBe('')
    }
  })
})
