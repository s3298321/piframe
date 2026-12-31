import { describe, expect, it } from 'vitest'
import type { SpreadsheetSheetData, SpreadsheetWorkbookData } from '@shared/types'
import {
  CYCLE_ERROR_CODE,
  formatCellDisplay,
  recalculateWorkbook
} from '../../src/core/spreadsheet'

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
    rowCount: 20,
    colCount: 20
  }
}

function evalFormula(
  formula: string,
  extraCells: SpreadsheetSheetData['cells'] = {},
  extraSheets: SpreadsheetSheetData[] = []
): unknown {
  const wb: SpreadsheetWorkbookData = {
    sheets: [
      makeSheet('Sheet1', {
        ...extraCells,
        Z10: { formula }
      }),
      ...extraSheets
    ],
    activeSheetIndex: 0
  }
  const result = recalculateWorkbook(wb)
  return result.sheets[0]!.cells.Z10?.value
}

describe('formula operators, precedence, and references', () => {
  it('enforces Excel operator precedence and associativity', () => {
    expect(evalFormula('=2 + 3 * 4')).toBe(14)
    expect(evalFormula('=(2 + 3) * 4')).toBe(20)
    expect(evalFormula('=10 - 2^2')).toBe(6)
    expect(evalFormula('=-2^2')).toBe(4) // Excel: unary minus binds tighter than ^
    expect(evalFormula('=-(2^2)')).toBe(-4)
    expect(evalFormula('=2^-3')).toBe(0.125)
    expect(evalFormula('=2^3^2')).toBe(64) // Excel: left-associative ^
    expect(evalFormula('=50% + 25%')).toBe(0.75)
    expect(evalFormula('=200 * 15%')).toBe(30)
    expect(evalFormula('=+5 + --3')).toBe(8)
    expect(evalFormula('="Hello" & " " & "World" & "!"')).toBe('Hello World!')
    expect(evalFormula('="Say ""Hi"""')).toBe('Say "Hi"')
    expect(evalFormula('="Val=" & 10 + 5')).toBe('Val=15')
  })

  it('performs Excel comparisons including case-insensitive strings and type ordering', () => {
    expect(evalFormula('=5 = 5')).toBe(true)
    expect(evalFormula('=5 <> 6')).toBe(true)
    expect(evalFormula('=3 < 5')).toBe(true)
    expect(evalFormula('=5 <= 5')).toBe(true)
    expect(evalFormula('=7 > 5')).toBe(true)
    expect(evalFormula('=7 >= 8')).toBe(false)
    expect(evalFormula('="apple" = "APPLE"')).toBe(true)
    expect(evalFormula('="apple" < "Banana"')).toBe(true)
    expect(evalFormula('=100 < "a"')).toBe(true) // number < string
    expect(evalFormula('="z" < FALSE')).toBe(true) // string < boolean
    expect(evalFormula('=A1 = 0')).toBe(true) // empty cell equals 0
    expect(evalFormula('=A1 = ""')).toBe(true) // empty cell equals ""
    expect(evalFormula('=A1 = FALSE')).toBe(true) // empty cell equals FALSE
  })

  it('supports anchored refs, whole columns/rows, unions, array literals, and cross-sheet refs', () => {
    const cells: SpreadsheetSheetData['cells'] = {
      A1: { value: 1 },
      A2: { value: 2 },
      B1: { value: 3 },
      B2: { value: 4 },
      C1: { value: 10 },
      C2: { value: 20 }
    }
    const extraSheets = [
      makeSheet("O'Brien's Sheet", {
        A1: { value: 7 },
        A2: { value: 8 }
      }),
      makeSheet('Data', {
        A1: { value: 5 },
        A2: { value: 15 },
        B1: { value: 25 }
      })
    ]

    expect(evalFormula('=$A$1 + A$2 + $B1 + B2', cells)).toBe(10)
    expect(evalFormula('=SUM(A:B)', cells)).toBe(10)
    expect(evalFormula('=SUM(1:1)', cells)).toBe(14)
    expect(evalFormula('=SUM((A1:A2, C1:C2))', cells)).toBe(33)
    expect(evalFormula('=SUM({1,2;3,4})')).toBe(10)
    expect(evalFormula("=SUM('O''Brien''s Sheet'!A1:A2)", cells, extraSheets)).toBe(15)
    expect(evalFormula('=SUM(Data!A:A)', cells, extraSheets)).toBe(20)
    expect(evalFormula('=SUM(Data!1:1)', cells, extraSheets)).toBe(30)
    expect(evalFormula('=NoSuchSheet!A1', cells, extraSheets)).toBe('#REF!')
  })

  it('propagates standard Excel errors and does not swallow #CYCLE! in IFERROR', () => {
    expect(evalFormula('=1/0')).toBe('#DIV/0!')
    expect(evalFormula('=0^0')).toBe('#NUM!')
    expect(evalFormula('=SQRT(-1)')).toBe('#NUM!')
    expect(evalFormula('="abc" + 1')).toBe('#VALUE!')
    expect(evalFormula('=UNKNOWNFUNC(1, 2)')).toBe('#NAME?')
    expect(evalFormula('=CONSTRUCTOR()')).toBe('#NAME?')
    expect(evalFormula('=TOSTRING()')).toBe('#NAME?')
    expect(evalFormula('=UNKNOWN_IDENT')).toBe('#NAME?')
    expect(evalFormula('=#REF! + 1')).toBe('#REF!')
    expect(evalFormula('=#N/A + 1')).toBe('#N/A')
    expect(evalFormula('=#NULL! & "x"')).toBe('#NULL!')
    expect(evalFormula(`=${'('.repeat(300)}1${')'.repeat(300)}`)).toBe('#ERROR!')
    expect(evalFormula(`=${'{'.repeat(300)}1${'}'.repeat(300)}`)).toBe('#ERROR!')

    // Direct cycle wrapped in IFERROR must still report #CYCLE!
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        makeSheet('Sheet1', {
          A1: { formula: '=IFERROR(A1 + 1, 0)' },
          B1: { formula: '=C1 + 1' },
          C1: { formula: '=D1 + 1' },
          D1: { formula: '=B1 + 1' }
        })
      ],
      activeSheetIndex: 0
    }
    const res = recalculateWorkbook(wb)
    expect(res.sheets[0]!.cells.A1?.value).toBe(CYCLE_ERROR_CODE)
    expect(res.sheets[0]!.cells.B1?.value).toBe(CYCLE_ERROR_CODE)
    expect(res.sheets[0]!.cells.C1?.value).toBe(CYCLE_ERROR_CODE)
    expect(res.sheets[0]!.cells.D1?.value).toBe(CYCLE_ERROR_CODE)
  })
})

describe('math, trig, and statistical functions', () => {
  const table: SpreadsheetSheetData['cells'] = {
    A1: { value: 'Apples' },
    B1: { value: 'East' },
    C1: { value: 10 },
    A2: { value: 'Oranges' },
    B2: { value: 'West' },
    C2: { value: 20 },
    A3: { value: 'Apricots' },
    B3: { value: 'East' },
    C3: { value: 30 },
    A4: { value: 'Apples' },
    B4: { value: 'West' },
    C4: { value: 40 },
    D1: { value: 'text' },
    D2: { value: true },
    D3: { value: 5 },
    D4: { value: '' }
  }

  it('evaluates SUM, SUMIF, SUMIFS, SUMPRODUCT, AVERAGE, AVERAGEIF, AVERAGEIFS', () => {
    expect(evalFormula('=SUM(C1:C4)', table)).toBe(100)
    expect(evalFormula('=SUMIF(A1:A4, "Apples", C1:C4)', table)).toBe(50)
    expect(evalFormula('=SUMIF(A1:A4, "Ap*", C1:C4)', table)).toBe(80)
    expect(evalFormula('=SUMIF(C1:C4, ">15")', table)).toBe(90)
    expect(evalFormula('=SUMIFS(C1:C4, A1:A4, "Ap*", B1:B4, "East")', table)).toBe(40)
    expect(evalFormula('=SUMPRODUCT({1,2,3}, {4,5,6})')).toBe(32)
    expect(evalFormula('=SUMPRODUCT(C1:C4, C1:C4)', table)).toBe(3000)

    expect(evalFormula('=AVERAGE(C1:C4)', table)).toBe(25)
    expect(evalFormula('=AVERAGEIF(B1:B4, "East", C1:C4)', table)).toBe(20)
    expect(evalFormula('=AVERAGEIF(B1:B4, "North", C1:C4)', table)).toBe('#DIV/0!')
    expect(evalFormula('=AVERAGEIFS(C1:C4, B1:B4, "West", C1:C4, ">=20")', table)).toBe(30)
  })

  it('evaluates MIN, MAX, COUNT, COUNTA, COUNTBLANK, COUNTIF, COUNTIFS', () => {
    expect(evalFormula('=MIN(-10, -2, -5)')).toBe(-10)
    expect(evalFormula('=MAX(-10, -2, -5)')).toBe(-2)
    expect(evalFormula('=MIN(D1:D2)', table)).toBe(0)
    expect(evalFormula('=COUNT(D1:D4)', table)).toBe(1)
    expect(evalFormula('=COUNTA(D1:D5)', table)).toBe(4) // text, true, 5, "" (D5 is null)
    expect(evalFormula('=COUNTBLANK(D1:D5)', table)).toBe(2) // "" and null
    expect(evalFormula('=COUNTIF(A1:A4, "ap*")', table)).toBe(3)
    expect(evalFormula('=COUNTIFS(A1:A4, "Apples", B1:B4, "East")', table)).toBe(1)
  })

  it('evaluates rounding, arithmetic, log/exp, ceiling/floor, product, median, stdev, var', () => {
    expect(evalFormula('=ROUND(2.5, 0)')).toBe(3)
    expect(evalFormula('=ROUND(-2.5, 0)')).toBe(-3)
    expect(evalFormula('=ROUND(1234, -2)')).toBe(1200)
    expect(evalFormula('=ROUNDUP(3.141, 2)')).toBe(3.15)
    expect(evalFormula('=ROUNDUP(-3.141, 2)')).toBe(-3.15)
    expect(evalFormula('=ROUNDDOWN(3.99, 1)')).toBe(3.9)
    expect(evalFormula('=ROUNDDOWN(-3.99, 0)')).toBe(-3)
    expect(evalFormula('=INT(-3.2)')).toBe(-4)
    expect(evalFormula('=TRUNC(-3.9)')).toBe(-3)
    expect(evalFormula('=TRUNC(3.14159, 2)')).toBe(3.14)
    expect(evalFormula('=ABS(-42)')).toBe(42)
    expect(evalFormula('=MOD(10, 3)')).toBe(1)
    expect(evalFormula('=MOD(-10, 3)')).toBe(2)
    expect(evalFormula('=MOD(10, 0)')).toBe('#DIV/0!')
    expect(evalFormula('=POWER(2, 10)')).toBe(1024)
    expect(evalFormula('=SQRT(81)')).toBe(9)
    expect(evalFormula('=EXP(0)')).toBe(1)
    expect(evalFormula('=LN(EXP(3))')).toBeCloseTo(3, 10)
    expect(evalFormula('=LOG(8, 2)')).toBeCloseTo(3, 10)
    expect(evalFormula('=LOG10(1000)')).toBeCloseTo(3, 10)
    expect(evalFormula('=PI()')).toBeCloseTo(Math.PI, 12)
    expect(evalFormula('=SIGN(-5)')).toBe(-1)
    expect(evalFormula('=SIGN(0)')).toBe(0)
    expect(evalFormula('=SIGN(7)')).toBe(1)
    expect(evalFormula('=CEILING(4.2, 2)')).toBe(6)
    expect(evalFormula('=CEILING(-4.5, 2)')).toBe(-4)
    expect(evalFormula('=FLOOR(5.9, 2)')).toBe(4)
    expect(evalFormula('=FLOOR(-4.5, 2)')).toBe(-6)
    expect(evalFormula('=PRODUCT(2, 3, 4)')).toBe(24)
    expect(evalFormula('=MEDIAN(10, 2, 8, 4)')).toBe(6)
    expect(evalFormula('=MEDIAN(10, 2, 8)')).toBe(8)
    expect(evalFormula('=VAR(2, 4, 4, 4, 5, 5, 7, 9)')).toBeCloseTo(32 / 7, 10)
    expect(evalFormula('=VAR.S(2, 4, 4, 4, 5, 5, 7, 9)')).toBeCloseTo(32 / 7, 10)
    expect(evalFormula('=VAR.P(2, 4, 4, 4, 5, 5, 7, 9)')).toBeCloseTo(4, 10)
    expect(evalFormula('=STDEV(2, 4, 4, 4, 5, 5, 7, 9)')).toBeCloseTo(Math.sqrt(32 / 7), 10)
    expect(evalFormula('=STDEV.S(2, 4, 4, 4, 5, 5, 7, 9)')).toBeCloseTo(Math.sqrt(32 / 7), 10)
    expect(evalFormula('=STDEV.P(2, 4, 4, 4, 5, 5, 7, 9)')).toBeCloseTo(2, 10)
  })
})

describe('logical functions', () => {
  it('evaluates IF, IFS, IFERROR, IFNA, AND, OR, NOT, XOR, TRUE, FALSE, SWITCH', () => {
    // Lazy short-circuiting prevents #DIV/0! in untaken branch
    expect(evalFormula('=IF(A1=0, "zero", 10/A1)', { A1: { value: 0 } })).toBe('zero')
    expect(evalFormula('=IF(FALSE, 1)')).toBe(false)
    expect(evalFormula('=IF(TRUE, , 5)')).toBe(0)
    expect(evalFormula('=IFS(1>2, "a", 2=2, "b", TRUE, "c")')).toBe('b')
    expect(evalFormula('=IFS(FALSE, 1)')).toBe('#N/A')
    expect(evalFormula('=IFERROR(1/0, "safe")')).toBe('safe')
    expect(evalFormula('=IFERROR(42, "safe")')).toBe(42)
    expect(evalFormula('=IFNA(NA(), "missing")')).toBe('missing')
    expect(evalFormula('=IFNA(1/0, "missing")')).toBe('#DIV/0!')
    expect(evalFormula('=AND(TRUE, 1, 5>3)')).toBe(true)
    expect(evalFormula('=AND(TRUE, FALSE)')).toBe(false)
    expect(evalFormula('=OR(FALSE, 0, 2=2)')).toBe(true)
    expect(evalFormula('=OR(FALSE, 0)')).toBe(false)
    expect(evalFormula('=NOT(FALSE)')).toBe(true)
    expect(evalFormula('=XOR(TRUE, FALSE, FALSE)')).toBe(true)
    expect(evalFormula('=XOR(TRUE, TRUE)')).toBe(false)
    expect(evalFormula('=TRUE()')).toBe(true)
    expect(evalFormula('=FALSE()')).toBe(false)
    expect(evalFormula('=SWITCH("b", "a", 1, "B", 2, 99)')).toBe(2)
    expect(evalFormula('=SWITCH("z", "a", 1, "b", 2, 99)')).toBe(99)
    expect(evalFormula('=SWITCH("z", "a", 1)')).toBe('#N/A')
  })
})

describe('lookup and reference functions', () => {
  const data: SpreadsheetSheetData['cells'] = {
    A1: { value: 'ID' },
    B1: { value: 'Name' },
    C1: { value: 'Price' },
    A2: { value: 10 },
    B2: { value: 'Widget' },
    C2: { value: 100 },
    A3: { value: 20 },
    B3: { value: 'Gadget' },
    C3: { value: 250 },
    A4: { value: 30 },
    B4: { value: 'Gizmo' },
    C4: { value: 400 },
    A5: { value: 20 },
    B5: { value: 'Gadget v2' },
    C5: { value: 300 }
  }

  it('evaluates VLOOKUP, HLOOKUP, XLOOKUP, INDEX, MATCH, CHOOSE, ROW, COLUMN, ROWS, COLUMNS', () => {
    expect(evalFormula('=VLOOKUP(20, A2:C4, 2, FALSE)', data)).toBe('Gadget')
    expect(evalFormula('=VLOOKUP(25, A2:C4, 3, TRUE)', data)).toBe(250)
    expect(evalFormula('=VLOOKUP(99, A2:C4, 2, FALSE)', data)).toBe('#N/A')
    expect(evalFormula('=VLOOKUP(20, A2:C4, 5, FALSE)', data)).toBe('#REF!')

    expect(evalFormula('=HLOOKUP("Price", A1:C4, 3, FALSE)', data)).toBe(250)

    expect(evalFormula('=XLOOKUP(30, A2:A5, B2:B5)', data)).toBe('Gizmo')
    expect(evalFormula('=XLOOKUP(99, A2:A5, B2:B5, "Not Found")', data)).toBe('Not Found')
    expect(evalFormula('=XLOOKUP(20, A2:A5, B2:B5, "", 0, -1)', data)).toBe('Gadget v2')
    expect(evalFormula('=XLOOKUP(25, A2:A4, B2:B4, "", -1)', data)).toBe('Gadget')
    expect(evalFormula('=XLOOKUP(25, A2:A4, B2:B4, "", 1)', data)).toBe('Gizmo')
    expect(evalFormula('=XLOOKUP("Giz*", B2:B4, C2:C4, "", 2)', data)).toBe(400)

    expect(evalFormula('=INDEX(A2:C4, 2, 3)', data)).toBe(250)
    expect(evalFormula('=INDEX(A1:C1, 2)', data)).toBe('Name')
    expect(evalFormula('=SUM(C2:INDEX(C2:C4, 2))', data)).toBe(350)

    expect(evalFormula('=MATCH("Gadget", B2:B4, 0)', data)).toBe(2)
    expect(evalFormula('=MATCH(25, A2:A4, 1)', data)).toBe(2)
    expect(evalFormula('=MATCH(15, {30, 20, 10}, -1)')).toBe(2)

    expect(evalFormula('=CHOOSE(2, "first", "second", "third")')).toBe('second')
    expect(evalFormula('=ROW()', data)).toBe(10) // Z10 is row 10
    expect(evalFormula('=COLUMN()', data)).toBe(26) // Z is column 26
    expect(evalFormula('=ROW(B5:D10)', data)).toBe(5)
    expect(evalFormula('=COLUMN(B5:D10)', data)).toBe(2)
    expect(evalFormula('=ROWS(A1:C5)', data)).toBe(5)
    expect(evalFormula('=COLUMNS(A1:C5)', data)).toBe(3)
  })
})

describe('text functions', () => {
  it('evaluates all text manipulation, search, and conversion functions', () => {
    const cells: SpreadsheetSheetData['cells'] = {
      A1: { value: 'a' },
      A2: { value: '' },
      A3: { value: 'c' }
    }
    expect(evalFormula('=CONCAT(A1:A3, "!")', cells)).toBe('ac!')
    expect(evalFormula('=CONCATENATE("Hi", " ", 42)')).toBe('Hi 42')
    expect(evalFormula('=TEXTJOIN("-", TRUE, A1:A3)', cells)).toBe('a-c')
    expect(evalFormula('=TEXTJOIN("-", FALSE, A1:A3)', cells)).toBe('a--c')
    expect(evalFormula('=LEFT("Spreadsheet", 6)')).toBe('Spread')
    expect(evalFormula('=RIGHT("Spreadsheet", 5)')).toBe('sheet')
    expect(evalFormula('=MID("Spreadsheet", 7, 5)')).toBe('sheet')
    expect(evalFormula('=LEN("Hello")')).toBe(5)
    expect(evalFormula('=TRIM("  hello   world  ")')).toBe('hello world')
    expect(evalFormula('=LOWER("HeLLo")')).toBe('hello')
    expect(evalFormula('=UPPER("HeLLo")')).toBe('HELLO')
    expect(evalFormula('=PROPER("hello world-wide")')).toBe('Hello World-Wide')
    expect(evalFormula('=FIND("B", "aBcB")')).toBe(2)
    expect(evalFormula('=FIND("B", "aBcB", 3)')).toBe(4)
    expect(evalFormula('=FIND("x", "abc")')).toBe('#VALUE!')
    expect(evalFormula('=SEARCH("b?d", "aBcDe")')).toBe(2)
    expect(evalFormula('=SUBSTITUTE("foo bar foo", "foo", "baz")')).toBe('baz bar baz')
    expect(evalFormula('=SUBSTITUTE("foo bar foo", "foo", "baz", 2)')).toBe('foo bar baz')
    expect(evalFormula('=REPLACE("abcdef", 2, 3, "XY")')).toBe('aXYef')
    expect(evalFormula('=VALUE("$1,234.50")')).toBe(1234.5)
    expect(evalFormula('=VALUE("25%")')).toBe(0.25)
    expect(evalFormula('=TEXT(1234.5, "$#,##0.00")')).toBe('$1,234.50')
    expect(evalFormula('=REPT("ab", 3)')).toBe('ababab')
    expect(evalFormula('=EXACT("abc", "ABC")')).toBe(false)
    expect(evalFormula('=EXACT("abc", "abc")')).toBe(true)
    expect(evalFormula('=CHAR(65)')).toBe('A')
    expect(evalFormula('=CODE("Apple")')).toBe(65)
    expect(evalFormula('=CLEAN("Hi" & CHAR(7) & "There")')).toBe('HiThere')
  })
})

describe('date and time functions', () => {
  it('evaluates DATE, YEAR, MONTH, DAY, TODAY, NOW, DATEDIF, EDATE, EOMONTH, WEEKDAY, NETWORKDAYS, TIME, HOUR, MINUTE, SECOND', () => {
    expect(evalFormula('=DATE(2024, 1, 1)')).toBe(45292)
    expect(evalFormula('=DATE(2024, 13, 1)')).toBe(evalFormula('=DATE(2025, 1, 1)'))
    expect(evalFormula('=YEAR(DATE(2024, 3, 15))')).toBe(2024)
    expect(evalFormula('=MONTH(DATE(2024, 3, 15))')).toBe(3)
    expect(evalFormula('=DAY(DATE(2024, 3, 15))')).toBe(15)
    expect(evalFormula('=YEAR("2024-07-04")')).toBe(2024)

    const today = evalFormula('=TODAY()')
    const now = evalFormula('=NOW()')
    expect(typeof today).toBe('number')
    expect(typeof now).toBe('number')
    expect((now as number) >= (today as number)).toBe(true)
    expect((now as number) - (today as number)).toBeLessThan(1)

    expect(evalFormula('=DATEDIF(DATE(2020, 1, 15), DATE(2024, 3, 10), "Y")')).toBe(4)
    expect(evalFormula('=DATEDIF(DATE(2020, 1, 15), DATE(2024, 3, 10), "M")')).toBe(49)
    expect(evalFormula('=DATEDIF(DATE(2020, 1, 15), DATE(2024, 3, 10), "YM")')).toBe(1)
    expect(evalFormula('=DATEDIF(DATE(2024, 1, 1), DATE(2024, 1, 11), "D")')).toBe(10)
    expect(evalFormula('=DATEDIF(DATE(2024, 1, 15), DATE(2024, 2, 10), "MD")')).toBe(26)
    expect(evalFormula('=DATEDIF(DATE(2025, 1, 1), DATE(2024, 1, 1), "D")')).toBe('#NUM!')

    expect(evalFormula('=TEXT(EDATE(DATE(2024, 1, 31), 1), "yyyy-mm-dd")')).toBe('2024-02-29')
    expect(evalFormula('=TEXT(EOMONTH(DATE(2024, 1, 10), 1), "yyyy-mm-dd")')).toBe('2024-02-29')
    expect(evalFormula('=WEEKDAY(DATE(2024, 1, 1))')).toBe(2) // Monday -> 2 (Sun=1)
    expect(evalFormula('=WEEKDAY(DATE(2024, 1, 1), 2)')).toBe(1) // Monday -> 1 (Mon=1)
    expect(evalFormula('=WEEKDAY(DATE(2024, 1, 1), 3)')).toBe(0) // Monday -> 0 (Mon=0)

    // 2024-01-01 (Mon) to 2024-01-07 (Sun) = 5 workdays; minus Jan 1 holiday = 4
    expect(evalFormula('=NETWORKDAYS(DATE(2024, 1, 1), DATE(2024, 1, 7))')).toBe(5)
    expect(
      evalFormula('=NETWORKDAYS(DATE(2024, 1, 1), DATE(2024, 1, 7), DATE(2024, 1, 1))')
    ).toBe(4)

    expect(evalFormula('=TIME(14, 30, 45)')).toBeCloseTo((14 * 3600 + 30 * 60 + 45) / 86400, 10)
    expect(evalFormula('=HOUR(TIME(14, 30, 45))')).toBe(14)
    expect(evalFormula('=MINUTE(TIME(14, 30, 45))')).toBe(30)
    expect(evalFormula('=SECOND(TIME(14, 30, 45))')).toBe(45)
  })
})

describe('information and financial functions', () => {
  it('evaluates ISBLANK, ISERROR, ISERR, ISNA, ISNUMBER, ISTEXT, ISLOGICAL, N, NA, TYPE', () => {
    expect(evalFormula('=ISBLANK(A1)')).toBe(true)
    expect(evalFormula('=ISBLANK(A1)', { A1: { value: '' } })).toBe(false)
    expect(evalFormula('=ISERROR(1/0)')).toBe(true)
    expect(evalFormula('=ISERROR(NA())')).toBe(true)
    expect(evalFormula('=ISERR(1/0)')).toBe(true)
    expect(evalFormula('=ISERR(NA())')).toBe(false)
    expect(evalFormula('=ISNA(NA())')).toBe(true)
    expect(evalFormula('=ISNA(1/0)')).toBe(false)
    expect(evalFormula('=ISNUMBER(42)')).toBe(true)
    expect(evalFormula('=ISNUMBER("42")')).toBe(false)
    expect(evalFormula('=ISTEXT("hi")')).toBe(true)
    expect(evalFormula('=ISLOGICAL(TRUE)')).toBe(true)
    expect(evalFormula('=N(TRUE)')).toBe(1)
    expect(evalFormula('=N("text")')).toBe(0)
    expect(evalFormula('=N(7.5)')).toBe(7.5)
    expect(evalFormula('=NA()')).toBe('#N/A')
    expect(evalFormula('=TYPE(10)')).toBe(1)
    expect(evalFormula('=TYPE("abc")')).toBe(2)
    expect(evalFormula('=TYPE(TRUE)')).toBe(4)
    expect(evalFormula('=TYPE(1/0)')).toBe(16)
    expect(evalFormula('=TYPE({1,2})')).toBe(64)
  })

  it('evaluates PMT, FV, PV, NPV, and IRR', () => {
    // $10,000 loan at 8%/12 monthly for 10 months
    expect(evalFormula('=PMT(0.08/12, 10, 10000)')).toBeCloseTo(-1037.032089, 5)
    expect(evalFormula('=PMT(0, 10, 1000)')).toBe(-100)
    expect(evalFormula('=FV(0.06/12, 10, -200, -500, 1)')).toBeCloseTo(2581.403374, 4)
    expect(evalFormula('=PV(0.08/12, 240, 500)')).toBeCloseTo(-59777.14585, 3)
    expect(evalFormula('=NPV(0.1, -10000, 3000, 4200, 6800)')).toBeCloseTo(1188.443412, 4)

    const cfCells: SpreadsheetSheetData['cells'] = {
      A1: { value: -70000 },
      A2: { value: 12000 },
      A3: { value: 15000 },
      A4: { value: 18000 },
      A5: { value: 21000 },
      A6: { value: 26000 }
    }
    expect(evalFormula('=IRR(A1:A6)', cfCells)).toBeCloseTo(0.086630948, 6)
    expect(evalFormula('=IRR({100, 200, 300})')).toBe('#NUM!')
  })
})

describe('Excel number and date formatter', () => {
  it('formats numbers, currencies, percentages, scientific, fractions, and multi-section codes', () => {
    expect(formatCellDisplay(1234.567, '0.00')).toBe('1234.57')
    expect(formatCellDisplay(1234.567, '#,##0.00')).toBe('1,234.57')
    expect(formatCellDisplay(5, '0.##')).toBe('5')
    expect(formatCellDisplay(5.2, '0.##')).toBe('5.2')
    expect(formatCellDisplay(0.5, '#.00')).toBe('.50')
    expect(formatCellDisplay(42, '0000')).toBe('0042')
    expect(formatCellDisplay(1500000, '#,##0,"K"')).toBe('1,500K')

    expect(formatCellDisplay(0.125, '0%')).toBe('13%')
    expect(formatCellDisplay(0.125, '0.00%')).toBe('12.50%')
    expect(formatCellDisplay(-0.25, '0%')).toBe('-25%')

    expect(formatCellDisplay(1234.5, '$#,##0.00')).toBe('$1,234.50')
    expect(formatCellDisplay(-1234.5, '$#,##0.00')).toBe('-$1,234.50')
    expect(formatCellDisplay(1234.5, '€#,##0.00')).toBe('€1,234.50')
    expect(formatCellDisplay(1234.5, '£#,##0.00')).toBe('£1,234.50')
    expect(formatCellDisplay(1234.5, '[$€-407]#,##0.00')).toBe('€1,234.50')

    // Multi-section pos;neg;zero;text + [Red] color stripping
    const acct = '$#,##0.00;[Red]($#,##0.00);"-";"Label: "@'
    expect(formatCellDisplay(500, acct)).toBe('$500.00')
    expect(formatCellDisplay(-500, acct)).toBe('($500.00)')
    expect(formatCellDisplay(0, acct)).toBe('-')
    expect(formatCellDisplay('Total', acct)).toBe('Label: Total')

    // Conditional sections preserve minus sign unless negative condition explicitly handles it
    expect(formatCellDisplay(-50, '[=0]"-";#,##0')).toBe('-50')
    expect(formatCellDisplay(0, '[=0]"-";#,##0')).toBe('-')
    expect(formatCellDisplay(-50, '[>100]"High";#,##0')).toBe('-50')
    expect(formatCellDisplay(-50, '[<>0]#,##0;"-"')).toBe('-50')
    expect(formatCellDisplay(-50, '[<100]#,##0;0')).toBe('-50')
    expect(formatCellDisplay(-50, '[<0]($#,##0);$#,##0')).toBe('($50)')

    // Scientific notation
    expect(formatCellDisplay(1234.5, '0.00E+00')).toBe('1.23E+03')
    expect(formatCellDisplay(0.00456, '0.00E+00')).toBe('4.56E-03')
    expect(formatCellDisplay(12345, '##0.0E+0')).toBe('12.3E+3')

    // Fraction
    expect(formatCellDisplay(2.25, '# ?/?')).toBe('2 1/4')
  })

  it('formats 1900 and 1904 serial dates, times, AM/PM, elapsed hours, and quoted literals', () => {
    expect(formatCellDisplay(45292, 'yyyy-mm-dd')).toBe('2024-01-01')
    expect(formatCellDisplay(45292, 'mm/dd/yyyy')).toBe('01/01/2024')
    expect(formatCellDisplay(45292, 'd-mmm-yy')).toBe('1-Jan-24')
    expect(formatCellDisplay(45292, 'dddd, mmmm d, yyyy')).toBe('Monday, January 1, 2024')
    expect(formatCellDisplay(45292.625, 'yyyy-mm-dd hh:mm:ss')).toBe('2024-01-01 15:00:00')
    expect(formatCellDisplay(0.5416666667, 'h:mm AM/PM')).toBe('1:00 PM')
    expect(formatCellDisplay(0, 'h:mm AM/PM')).toBe('12:00 AM')
    expect(formatCellDisplay(0.5, 'h:mm AM/PM')).toBe('12:00 PM')
    expect(formatCellDisplay(1.5, '[h]:mm:ss')).toBe('36:00:00')
    expect(formatCellDisplay(45292, '"Date: "yyyy-mm-dd')).toBe('Date: 2024-01-01')

    // 1904 date system: serial 0 = 1904-01-01, serial 366 = 1905-01-01
    expect(formatCellDisplay(0, 'yyyy-mm-dd', { date1904: true })).toBe('1904-01-01')
    expect(formatCellDisplay(366, 'yyyy-mm-dd', { date1904: true })).toBe('1905-01-01')

    // ISO date string formatting
    expect(formatCellDisplay('2024-03-15', 'd-mmm-yy')).toBe('15-Mar-24')
    expect(formatCellDisplay('#DIV/0!', '$#,##0.00')).toBe('#DIV/0!')
  })
})

describe('recalculateWorkbook performance on repeated multi-column SUMIFS ranges', () => {
  it('reuses materialized range matrices across hundreds of SUMIFS over thousands of rows', () => {
    const dataCells: SpreadsheetSheetData['cells'] = {
      A1: { value: 'Month' },
      B1: { value: 'Group' },
      C1: { value: 'Amount' }
    }
    const rowCount = 3000
    for (let i = 0; i < rowCount; i++) {
      const r = i + 2
      const month = `M${(i % 30) + 1}`
      const group = i % 3 === 0 ? 'Green' : i % 3 === 1 ? 'Yellow' : 'Red'
      dataCells[`A${r}`] = { value: month }
      dataCells[`B${r}`] = { value: group }
      dataCells[`C${r}`] = { value: (i % 10) + 1 }
    }

    const summaryCells: SpreadsheetSheetData['cells'] = {}
    const groups = ['Green', 'Yellow', 'Red']
    for (let m = 0; m < 30; m++) {
      const r = m + 2
      summaryCells[`A${r}`] = { value: `M${m + 1}` }
      // 10 SUMIFS per row = 300 SUMIFS referencing the same 3 columns of 3,000 rows
      for (let k = 0; k < 10; k++) {
        const g = groups[k % 3]!
        const colLetter = String.fromCharCode(66 + k)
        summaryCells[`${colLetter}${r}`] = {
          formula: `=SUMIFS(Data!$C$2:$C$3001,Data!$A$2:$A$3001,A${r},Data!$B$2:$B$3001,"${g}")`
        }
      }
    }

    const wb: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'Data',
          cells: dataCells,
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: rowCount + 1,
          colCount: 3
        },
        {
          name: 'Summary',
          cells: summaryCells,
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 32,
          colCount: 12
        }
      ]
    }

    const t0 = performance.now()
    const out = recalculateWorkbook(wb)
    const elapsedMs = performance.now() - t0

    // Verify M1 / Green total independently.
    let expectedM1Green = 0
    for (let i = 0; i < rowCount; i++) {
      if (i % 30 === 0 && i % 3 === 0) expectedM1Green += (i % 10) + 1
    }
    expect(out.sheets[1]!.cells.B2?.value).toBe(expectedM1Green)
    expect(elapsedMs).toBeLessThan(250)
  })
})
