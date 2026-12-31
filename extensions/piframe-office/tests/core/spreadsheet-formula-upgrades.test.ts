import { describe, expect, it } from 'vitest'
import { recalculateWorkbook } from '../../src/core/spreadsheet/formulas'
import { resolveValidationListOptions } from '../../src/core/spreadsheet/validation'
import type { SpreadsheetSheetData, SpreadsheetWorkbookData } from '../../src/shared/types'

function makeSheet(
  name: string,
  cells: SpreadsheetSheetData['cells'] = {},
  extra: Partial<SpreadsheetSheetData> = {}
): SpreadsheetSheetData {
  return {
    name,
    cells,
    merges: [],
    colWidths: {},
    rowHeights: {},
    rowCount: 100,
    colCount: 26,
    ...extra
  }
}

describe('Task 3: Built-in Formula Function Upgrades', () => {
  it('supports Dynamic & Reference functions: INDIRECT, OFFSET, ADDRESS, XMATCH, LOOKUP, HYPERLINK', () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        makeSheet('Main', {
          A1: { value: 10 },
          A2: { value: 20 },
          A3: { value: 30 },
          A4: { value: 40 },
          B1: { value: 'Apple' },
          B2: { value: 'Banana' },
          B3: { value: 'Apricot' },
          B4: { value: 'Cherry' },
          // INDIRECT A1, dynamic, cross-sheet, named range, R1C1 absolute & relative, invalid
          C1: { formula: '=INDIRECT("A2")' },
          C2: { formula: '=INDIRECT("A" & ROW())' },
          C3: { formula: '=INDIRECT("Other!A1")' },
          C4: { formula: '=SUM(INDIRECT("NumList"))' },
          C5: { formula: '=INDIRECT("R2C1", FALSE)' },
          C6: { formula: '=INDIRECT("R[-4]C[-2]", FALSE)' }, // at C6 (row 5, col 2) -> R2C1 = A2 = 20
          C7: { formula: '=INDIRECT("not a ref!!!")' },
          // OFFSET inside SUM, dynamic height/width, out-of-bounds
          D1: { formula: '=SUM(OFFSET(A1, 1, 0, 2, 1))' }, // A2:A3 = 50
          D2: { formula: '=OFFSET(A1, -1, 0)' }, // #REF!
          // ADDRESS abs modes 1..4, R1C1, quoted sheet
          D3: { formula: '=ADDRESS(2, 3)' },
          D4: { formula: '=ADDRESS(2, 3, 2)' },
          D5: { formula: '=ADDRESS(2, 3, 3)' },
          D6: { formula: '=ADDRESS(2, 3, 4, TRUE, "Q1 Data")' },
          D7: { formula: '=ADDRESS(2, 3, 1, FALSE)' },
          // XMATCH exact, next smaller (-1), next larger (1), wildcard (2), reverse (-1), binary (2)
          E1: { formula: '=XMATCH(25, A1:A4, -1)' }, // 20 -> 2
          E2: { formula: '=XMATCH(25, A1:A4, 1)' }, // 30 -> 3
          E3: { formula: '=XMATCH("Ap*", B1:B4, 2, 1)' }, // Apple -> 1
          E4: { formula: '=XMATCH("Ap*", B1:B4, 2, -1)' }, // Apricot -> 3
          E5: { formula: '=XMATCH(30, A1:A4, 0, 2)' }, // binary asc -> 3
          // LOOKUP vector & array
          F1: { formula: '=LOOKUP(25, A1:A4, B1:B4)' }, // Banana
          F2: { formula: '=LOOKUP(35, A1:B4)' }, // Apricot
          // HYPERLINK
          F3: { formula: '=HYPERLINK("https://example.com", "Docs")' },
          F4: { formula: '=HYPERLINK("https://example.com")' }
        }),
        makeSheet('Other', {
          A1: { value: 99 },
          A2: { value: 'Red', display: 'Red' },
          A3: { value: 'Blue', display: 'Blue' }
        })
      ],
      definedNames: [{ name: 'NumList', formula: 'Main!$A$1:$A$4' }]
    }

    const out = recalculateWorkbook(wb)
    const c = out.sheets[0]!.cells
    expect(c.C1?.value).toBe(20)
    expect(c.C2?.value).toBe(20)
    expect(c.C3?.value).toBe(99)
    expect(c.C4?.value).toBe(100)
    expect(c.C5?.value).toBe(20)
    expect(c.C6?.value).toBe(20)
    expect(c.C7?.value).toBe('#REF!')

    expect(c.D1?.value).toBe(50)
    expect(c.D2?.value).toBe('#REF!')
    expect(c.D3?.value).toBe('$C$2')
    expect(c.D4?.value).toBe('C$2')
    expect(c.D5?.value).toBe('$C2')
    expect(c.D6?.value).toBe("'Q1 Data'!C2")
    expect(c.D7?.value).toBe('R2C3')

    expect(c.E1?.value).toBe(2)
    expect(c.E2?.value).toBe(3)
    expect(c.E3?.value).toBe(1)
    expect(c.E4?.value).toBe(3)
    expect(c.E5?.value).toBe(3)

    expect(c.F1?.value).toBe('Banana')
    expect(c.F2?.value).toBe('Apricot')
    expect(c.F3?.value).toBe('Docs')
    expect(c.F4?.value).toBe('https://example.com')

    // OFFSET inside Data Validation list
    const dvList = resolveValidationListOptions(out, 0, 0, 6, {
      ranges: [{ startRow: 0, startCol: 6, endRow: 0, endCol: 6 }],
      type: 'list',
      formula1: 'OFFSET(Other!$A$2, 0, 0, 2, 1)',
      allowBlank: true,
      showDropDown: true,
      showInputMessage: false,
      showErrorMessage: true,
      errorStyle: 'stop'
    })
    expect(dvList.options.map((o) => o.value)).toEqual(['Red', 'Blue'])
  })

  it('supports Conditional & Statistical functions including SUBTOTAL(1..11 vs 101..111) and nested SUBTOTAL skipping', () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        makeSheet(
          'Stats',
          {
            A1: { value: 'Cat' },
            B1: { value: 'Val' },
            C1: { value: 'Y' },
            A2: { value: 'X' },
            B2: { value: 10 },
            C2: { value: 20 },
            A3: { value: 'Y' },
            B3: { value: 20 },
            C3: { value: 40 },
            A4: { value: 'X' },
            B4: { value: 20 },
            C4: { value: 40 },
            A5: { value: 'X' },
            B5: { value: 50 },
            C5: { value: 100 },
            // Nested subtotal in row 6 (index 5)
            B6: { formula: '=SUBTOTAL(9, B2:B5)' },
            // Manually hidden row outside AutoFilter (row 8, index 7)
            B8: { value: 1000 },
            // Queries
            D1: { formula: '=MINIFS(B2:B5, A2:A5, "X")' },
            D2: { formula: '=MAXIFS(B2:B5, A2:A5, "X")' },
            D3: { formula: '=MAXIFS(B2:B5, A2:A5, "NONE")' },
            D4: { formula: '=LARGE(B2:B5, 2)' },
            D5: { formula: '=SMALL(B2:B5, 2)' },
            D6: { formula: '=RANK.EQ(20, B2:B5)' },
            D7: { formula: '=RANK.AVG(20, B2:B5)' },
            D8: { formula: '=PERCENTILE.INC(B2:B5, 0.5)' },
            D9: { formula: '=QUARTILE.INC(B2:B5, 3)' },
            D10: { formula: '=MODE.SNGL(B2:B5)' },
            D11: { formula: '=CORREL(B2:B5, C2:C5)' },
            D12: { formula: '=SLOPE(C2:C5, B2:B5)' },
            D13: { formula: '=INTERCEPT(C2:C5, B2:B5)' },
            // SUBTOTAL(9, B2:B8): skips AutoFilter-hidden row 3 (index 2, val 20) & nested SUBTOTAL B6, INCLUDES manually hidden B8 (1000) => 10+20+50+1000 = 1080
            E1: { formula: '=SUBTOTAL(9, B2:B8)' },
            // SUBTOTAL(109, B2:B8): skips ALL hidden rows (row 3 & row 8) & nested SUBTOTAL B6 => 10+20+50 = 80
            E2: { formula: '=SUBTOTAL(109, B2:B8)' },
            E3: { formula: '=SUBTOTAL(102, B2:B8)' } // COUNT of non-hidden non-subtotal cells = 3
          },
          {
            autoFilter: {
              range: { startRow: 0, startCol: 0, endRow: 4, endCol: 1 },
              columns: { 0: { kind: 'values', values: ['X'] } }
            },
            // Row index 2 (row 3, Cat="Y") hidden by AutoFilter; row index 7 (row 8) manually hidden
            hiddenRows: [2, 7]
          }
        )
      ]
    }

    const out = recalculateWorkbook(wb)
    const c = out.sheets[0]!.cells
    expect(c.D1?.value).toBe(10)
    expect(c.D2?.value).toBe(50)
    expect(c.D3?.value).toBe(0)
    expect(c.D4?.value).toBe(20)
    expect(c.D5?.value).toBe(20)
    expect(c.D6?.value).toBe(2) // 50 is 1st, 20 is tied for 2nd/3rd
    expect(c.D7?.value).toBe(2.5)
    expect(c.D8?.value).toBe(20)
    expect(c.D9?.value).toBe(27.5)
    expect(c.D10?.value).toBe(20)
    expect(c.D11?.value).toBeCloseTo(1, 10)
    expect(c.D12?.value).toBeCloseTo(2, 10)
    expect(c.D13?.value).toBeCloseTo(0, 10)
    expect(c.B6?.value).toBe(80)
    expect(c.E1?.value).toBe(1080)
    expect(c.E2?.value).toBe(80)
    expect(c.E3?.value).toBe(3)
  })

  it('supports Modern & Composable Array functions: LET, FILTER, UNIQUE, SORT, SORTBY, SEQUENCE, TRANSPOSE', () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        makeSheet('Modern', {
          A1: { value: 'Bob' },
          B1: { value: 30 },
          A2: { value: 'Alice' },
          B2: { value: 10 },
          A3: { value: 'Bob' },
          B3: { value: 20 },
          A4: { value: 'Cara' },
          B4: { value: 40 },
          // LET with sequential deps, shadowing definedName Rate, and returning RefValue into SUM
          C1: { formula: '=LET(x, 5, y, x * 2, x + y)' },
          C2: { formula: '=LET(Rate, 10, Rate * 3) + Rate' },
          C3: { formula: '=SUM(LET(rng, B1:B4, rng))' },
          // FILTER & _xlfn._xlws.FILTER
          C4: { formula: '=SUM(_xlfn._xlws.FILTER(B1:B4, A1:A4="Bob"))' },
          C5: { formula: '=FILTER(B1:B4, A1:A4="Nobody", "Empty")' },
          C6: { formula: '=FILTER(B1:B4, A1:A4="Nobody")' },
          // UNIQUE
          C7: { formula: '=TEXTJOIN(",", TRUE, UNIQUE(A1:A4))' },
          C8: { formula: '=TEXTJOIN(",", TRUE, UNIQUE(A1:A4, FALSE, TRUE))' },
          // SORT & _xlfn._xlws.SORT & SORTBY
          C9: { formula: '=INDEX(_xlfn._xlws.SORT(A1:B4, 2, -1), 1, 1)' }, // Cara (40)
          C10: { formula: '=INDEX(SORTBY(A1:A4, B1:B4, 1), 1, 1)' }, // Alice (10)
          // SEQUENCE & TRANSPOSE
          C11: { formula: '=SUM(SEQUENCE(4, 1, 1, 2))' }, // 1+3+5+7 = 16
          C12: { formula: '=INDEX(TRANSPOSE(A1:B2), 2, 1)' } // B1 = 30
        })
      ],
      definedNames: [{ name: 'Rate', formula: '2' }]
    }

    const out = recalculateWorkbook(wb)
    const c = out.sheets[0]!.cells
    expect(c.C1?.value).toBe(15)
    expect(c.C2?.value).toBe(32)
    expect(c.C3?.value).toBe(100)
    expect(c.C4?.value).toBe(50)
    expect(c.C5?.value).toBe('Empty')
    expect(c.C6?.value).toBe('#CALC!')
    expect(c.C7?.value).toBe('Bob,Alice,Cara')
    expect(c.C8?.value).toBe('Alice,Cara')
    expect(c.C9?.value).toBe('Cara')
    expect(c.C10?.value).toBe('Alice')
    expect(c.C11?.value).toBe(16)
    expect(c.C12?.value).toBe(30)
  })

  it('supports Text & Info, Math & Trig (including Excel ATAN2(x, y)), Date & Time, and Financial functions', () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        makeSheet('AllCats', {
          A1: { value: 42 },
          A2: { formula: '=A1*2' },
          // Text & Info
          B1: { formula: '=TEXTBEFORE("a-b-c", "-", 2)' },
          B2: { formula: '=TEXTAFTER("a-b-c", "-", -1)' },
          B3: { formula: '=INDEX(TEXTSPLIT("x,y,z", ","), 1, 2)' },
          B4: { formula: '=VALUETOTEXT("hi", 1)' },
          B5: { formula: '=FORMULATEXT(A2)' },
          B6: { formula: '=FORMULATEXT(A1)' },
          B7: { formula: '=ISFORMULA(A2)' },
          B8: { formula: '=ISREF(A1:A2)' },
          B9: { formula: '=ISREF(123)' },
          // Math & Trig
          C1: { formula: '=MROUND(10, 3)' },
          C2: { formula: '=QUOTIENT(10, 3)' },
          C3: { formula: '=FACT(5)' },
          C4: { formula: '=COMBIN(5, 2)' },
          C5: { formula: '=PERMUT(5, 2)' },
          C6: { formula: '=RAND()' },
          C7: { formula: '=RANDBETWEEN(5, 5)' },
          C8: { formula: '=DEGREES(ATAN2(0, 1))' }, // Excel ATAN2(x=0, y=1) = 90 degrees!
          C9: { formula: '=SIN(RADIANS(30))' },
          // Date & Time
          D1: { formula: '=DAYS(DATE(2026, 1, 15), DATE(2026, 1, 1))' },
          D2: { formula: '=WORKDAY(DATE(2026, 1, 2), 3, DATE(2026, 1, 5))' }, // Fri Jan 2 + 3 workdays skipping Mon Jan 5 -> Thu Jan 8
          D3: { formula: '=ISOWEEKNUM(DATE(2026, 1, 1))' },
          D4: { formula: '=WEEKNUM(DATE(2026, 1, 4), 1)' }, // Sun Jan 4 -> week 2
          D5: { formula: '=YEARFRAC(DATE(2026, 1, 1), DATE(2026, 7, 1), 0)' },
          D6: { formula: '=DATEVALUE("2026-03-15")' },
          D7: { formula: '=TIMEVALUE("12:00:00")' },
          // Financial
          E1: { value: -1000 },
          E2: { value: 600 },
          E3: { value: 600 },
          F1: { formula: '=DATE(2026, 1, 1)' },
          F2: { formula: '=DATE(2027, 1, 1)' },
          F3: { formula: '=DATE(2028, 1, 1)' },
          G1: { formula: '=XNPV(0.1, E1:E3, F1:F3)' },
          G2: { formula: '=XIRR(E1:E3, F1:F3)' },
          G3: { formula: '=NPER(0.05/12, -100, 1000)' },
          G4: { formula: '=RATE(12, -100, 1000)' },
          G5: { formula: '=IPMT(0.1/12, 1, 12, 1200)' },
          G6: { formula: '=PPMT(0.1/12, 1, 12, 1200)' },
          G7: { formula: '=EFFECT(0.12, 12)' },
          G8: { formula: '=NOMINAL(EFFECT(0.12, 12), 12)' }
        })
      ]
    }

    const out = recalculateWorkbook(wb)
    const c = out.sheets[0]!.cells
    expect(c.B1?.value).toBe('a-b')
    expect(c.B2?.value).toBe('c')
    expect(c.B3?.value).toBe('y')
    expect(c.B4?.value).toBe('"hi"')
    expect(c.B5?.value).toBe('=A1*2')
    expect(c.B6?.value).toBe('#N/A')
    expect(c.B7?.value).toBe(true)
    expect(c.B8?.value).toBe(true)
    expect(c.B9?.value).toBe(false)

    expect(c.C1?.value).toBe(9)
    expect(c.C2?.value).toBe(3)
    expect(c.C3?.value).toBe(120)
    expect(c.C4?.value).toBe(10)
    expect(c.C5?.value).toBe(20)
    expect(typeof c.C6?.value).toBe('number')
    expect((c.C6?.value as number) >= 0 && (c.C6?.value as number) < 1).toBe(true)
    expect(c.C7?.value).toBe(5)
    expect(c.C8?.value).toBeCloseTo(90, 8)
    expect(c.C9?.value).toBeCloseTo(0.5, 8)

    expect(c.D1?.value).toBe(14)
    expect(c.D2?.value).toBe(46030) // 2026-01-08 serial
    expect(c.D3?.value).toBe(1)
    expect(c.D4?.value).toBe(2)
    expect(c.D5?.value).toBeCloseTo(0.5, 6)
    expect(c.D6?.value).toBe(46096) // 2026-03-15
    expect(c.D7?.value).toBeCloseTo(0.5, 8)

    expect(c.G1?.value).toBeCloseTo(41.3223, 2)
    expect(c.G2?.value).toBeCloseTo(0.13066, 3)
    expect(c.G3?.value).toBeCloseTo(10.24, 1)
    expect(c.G4?.value).toBeCloseTo(0.029228, 4)
    expect(c.G5?.value).toBeCloseTo(-10, 4)
    expect((c.G5?.value as number) + (c.G6?.value as number)).toBeCloseTo(-105.499, 2)
    expect(c.G7?.value).toBeCloseTo(0.126825, 5)
    expect(c.G8?.value).toBeCloseTo(0.12, 6)
  })

  it('fixes IPMT/PPMT type=1 periods >= 2, XMATCH binary search with blanks, and YEARFRAC basis=1 leap-year spans (Review #2, #6, #10)', () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        makeSheet('Edge', {
          A1: { value: 10 },
          // A2 intentionally blank
          A3: { value: 30 },
          A4: { value: 40 },
          // #2: type = 1 (beginning-of-period) 2-period loan of 1000 @ 10%
          B1: { formula: '=IPMT(0.1, 1, 2, 1000, 0, 1)' },
          B2: { formula: '=IPMT(0.1, 2, 2, 1000, 0, 1)' },
          B3: { formula: '=PPMT(0.1, 1, 2, 1000, 0, 1)' },
          B4: { formula: '=PPMT(0.1, 2, 2, 1000, 0, 1)' },
          // #6: XMATCH binary ascending with blank cell at mid index 1
          C1: { formula: '=XMATCH(10, A1:A4, 0, 2)' },
          C2: { formula: '=XMATCH(40, A1:A4, 0, 2)' },
          // #10: YEARFRAC basis=1 across a full leap year (2024-01-01 to 2025-01-01) = 1.0
          D1: { formula: '=YEARFRAC(DATE(2024, 1, 1), DATE(2025, 1, 1), 1)' },
          D2: { formula: '=YEARFRAC(DATE(2024, 1, 1), DATE(2024, 7, 1), 1)' }
        })
      ]
    }

    const out = recalculateWorkbook(wb)
    const c = out.sheets[0]!.cells
    expect(c.B1?.value).toBeCloseTo(0, 6)
    expect(c.B2?.value).toBeCloseTo(-47.6190476, 4)
    expect((c.B3?.value as number) + (c.B4?.value as number)).toBeCloseTo(-1000, 4)

    expect(c.C1?.value).toBe(1)
    expect(c.C2?.value).toBe(4)

    expect(c.D1?.value).toBeCloseTo(1, 10)
    expect(c.D2?.value).toBeCloseTo(182 / 366, 8)
  })
})
