import { describe, expect, it } from 'vitest'
import { evaluateSheetConditionalFormats } from '../../src/core/spreadsheet/conditional-formatting'
import {
  findMatchingDefinedNameForSelection,
  formatDefinedNameFormulaForSelection,
  isVisibleDefinedName,
  resolveDefinedNameTarget,
  validateDefinedName
} from '../../src/core/spreadsheet/defined-names'
import { parseFormula } from '../../src/core/spreadsheet/formula-parser'
import {
  defineName,
  deleteCols,
  deleteDefinedName,
  deleteRows,
  deleteSheet,
  duplicateSheet,
  insertCols,
  insertRows,
  renameSheet,
  reorderSheet,
  updateDefinedName
} from '../../src/core/spreadsheet/operations'
import { recalculateWorkbook } from '../../src/core/spreadsheet/formulas'
import { resolveValidationListOptions } from '../../src/core/spreadsheet/validation'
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

describe('Task 1: Defined Names, Grammar Upgrades & Unified Evaluation', () => {
  it('validates defined names per Excel rules (including Unicode, backslash, and question mark)', () => {
    for (const ok of ['TaxRate', '_rate', '\\Cost', 'Preise.DE', 'Taux_TVA', '売上', 'Tax?1']) {
      expect(validateDefinedName(ok), `expected "${ok}" to be valid`).toEqual({ valid: true })
    }
    for (const bad of [
      '',
      '   ',
      '1abc',
      'Tax Rate',
      'A1',
      'xfd1048576',
      'R',
      'C',
      'r1c1',
      'RC',
      'TRUE',
      'false',
      '_xlnm.Print_Area',
      'Rate$1'
    ]) {
      expect(validateDefinedName(bad).valid, `expected "${bad}" to be invalid`).toBe(false)
    }

    expect(isVisibleDefinedName({ name: 'Sales', formula: 'Sheet1!$A$1:$A$3' })).toBe(true)
    expect(isVisibleDefinedName({ name: 'Hidden', formula: '1', hidden: true })).toBe(false)
    expect(isVisibleDefinedName({ name: '_xlnm.Print_Area', formula: 'Sheet1!$A$1:$D$10' })).toBe(false)
  })

  it('evaluates workbook-scoped, sheet-scoped, Unicode, and cyclic defined names in formulas', () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        makeSheet('Sheet1', {
          A1: { value: 10 },
          A2: { value: 20 },
          A3: { value: 30 },
          B1: { formula: '=SUM(Sales)' },
          B2: { formula: '=NetTotal' },
          B3: { formula: '=Rate' },
          B4: { formula: '=Sheet2!Rate' },
          B5: { formula: '=Sheet1!TaxRate' },
          B6: { formula: '=SUM(売上)' },
          B7: { formula: '=CycleA' }
        }),
        makeSheet('Sheet2', {
          A1: { formula: '=Rate' },
          A2: { formula: '=TaxRate' }
        })
      ],
      definedNames: [
        { name: 'TaxRate', formula: '0.1' },
        { name: 'Sales', formula: 'Sheet1!$A$1:$A$3' },
        { name: 'NetTotal', formula: 'SUM(Sales)*(1-TaxRate)' },
        { name: 'Rate', formula: '0.05' },
        { name: 'Rate', formula: '0.25', localSheetId: 1 },
        { name: '売上', formula: 'Sheet1!$A$1:$A$3' },
        { name: 'CycleA', formula: 'CycleB+1' },
        { name: 'CycleB', formula: 'CycleA+1' }
      ]
    }

    const out = recalculateWorkbook(wb)
    expect(out.sheets[0]!.cells.B1?.value).toBe(60)
    expect(out.sheets[0]!.cells.B2?.value).toBeCloseTo(54, 10)
    expect(out.sheets[0]!.cells.B3?.value).toBe(0.05)
    expect(out.sheets[0]!.cells.B4?.value).toBe(0.25)
    // Sheet-qualified lookup of a workbook-scoped name returns #NAME? per Excel
    expect(out.sheets[0]!.cells.B5?.value).toBe('#NAME?')
    expect(out.sheets[0]!.cells.B6?.value).toBe(60)
    expect(out.sheets[0]!.cells.B7?.value).toBe('#CYCLE!')
    // Sheet2 local Rate shadows workbook Rate
    expect(out.sheets[1]!.cells.A1?.value).toBe(0.25)
    expect(out.sheets[1]!.cells.A2?.value).toBe(0.1)
  })

  it('resolves named ranges in Data Validation lists and Conditional Formatting formula rules', () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          ...makeSheet('Main', {
            A1: { value: 120 },
            A2: { value: 50 }
          }),
          conditionalFormats: [
            {
              id: 'cf-1',
              type: 'expression',
              ranges: [{ startRow: 0, startCol: 0, endRow: 1, endCol: 0 }],
              priority: 1,
              formula1: 'A1>Threshold',
              style: { fill: '#dcfce7' }
            }
          ]
        },
        makeSheet('Lists', {
          A1: { value: 'Open', display: 'Open' },
          A2: { value: 'Done', display: 'Done' },
          A3: { value: 'Closed', display: 'Closed' }
        })
      ],
      definedNames: [
        { name: 'StatusList', formula: 'Lists!$A$1:$A$3' },
        { name: 'Threshold', formula: '100' }
      ]
    }

    const list = resolveValidationListOptions(wb, 0, 0, 1, {
      ranges: [{ startRow: 0, startCol: 1, endRow: 5, endCol: 1 }],
      type: 'list',
      formula1: 'StatusList',
      allowBlank: true,
      showDropDown: true,
      showInputMessage: false,
      showErrorMessage: true,
      errorStyle: 'stop'
    })
    expect(list.unresolvedName).toBeUndefined()
    expect(list.error).toBeUndefined()
    expect(list.options.map((o) => o.value)).toEqual(['Open', 'Done', 'Closed'])

    const cfMap = evaluateSheetConditionalFormats(wb, 0)
    expect(cfMap.get('A1')?.style?.fill).toBe('#dcfce7')
    expect(cfMap.get('A2')?.style?.fill).toBeUndefined()
  })

  it('supports 3D sheet ranges, range intersection (#NULL! on disjoint), and _xlfn._xlws. prefix stripping', () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        makeSheet('Q1', {
          B2: { value: 10 },
          B3: { value: 20 },
          A1: { value: 1 },
          B1: { value: 2 },
          C1: { value: 3 },
          A2: { value: 4 },
          C2: { value: 6 },
          A3: { value: 7 },
          C3: { value: 9 }
        }),
        makeSheet('Q2', { B2: { value: 30 }, B3: { value: 40 } }),
        makeSheet('Q3', { B2: { value: 50 }, B3: { value: 60 } }),
        makeSheet('Q1 Sales', { B2: { value: 100 }, B3: { value: 200 } }),
        makeSheet('Q2 Sales', { B2: { value: 300 }, B3: { value: 400 } }),
        makeSheet('Q3 Sales', { B2: { value: 500 }, B3: { value: 600 } }),
        makeSheet('Summary', {
          A1: { formula: '=SUM(Q1:Q3!B2)' },
          A2: { formula: "=AVERAGE('Q1 Sales:Q3 Sales'!B2:B3)" },
          A3: { formula: '=SUM(Q1!A1:C3 Q1!B2:D4)' },
          A4: { formula: '=Q1!A1:A2 Q1!C1:C2' }
        })
      ]
    }

    const out = recalculateWorkbook(wb)
    expect(out.sheets[6]!.cells.A1?.value).toBe(90)
    expect(out.sheets[6]!.cells.A2?.value).toBe(350)
    // Intersection of A1:C3 and B2:D4 is B2:C3 => B2(10)+C2(6)+B3(20)+C3(9) = 45
    expect(out.sheets[6]!.cells.A3?.value).toBe(45)
    expect(out.sheets[6]!.cells.A4?.value).toBe('#NULL!')

    const ast = parseFormula('_xlfn._xlws.SUM(1, 2)')
    expect(ast.type).toBe('call')
    if (ast.type === 'call') {
      expect(ast.name).toBe('SUM')
    }
  })

  it('resolves navigable targets, matches active selection, and formats absolute formulas for selections', () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [makeSheet('Q1 Data'), makeSheet('Sheet2')],
      definedNames: [
        { name: 'GlobalBlock', formula: "'Q1 Data'!$A$1:$C$3" },
        { name: 'LocalBlock', formula: "'Q1 Data'!$A$1:$C$3", localSheetId: 0 },
        { name: 'ConstOnly', formula: '42' }
      ]
    }

    const target = resolveDefinedNameTarget(wb, wb.definedNames![0]!, 1)
    expect(target).toEqual({
      sheetIndex: 0,
      range: { startRow: 0, startCol: 0, endRow: 2, endCol: 2 }
    })
    expect(resolveDefinedNameTarget(wb, wb.definedNames![2]!, 0)).toBeNull()

    const matched = findMatchingDefinedNameForSelection(wb, 0, {
      startRow: 0,
      startCol: 0,
      endRow: 2,
      endCol: 2
    })
    expect(matched?.name).toBe('LocalBlock')

    expect(
      formatDefinedNameFormulaForSelection('Q1 Data', {
        startRow: 0,
        startCol: 0,
        endRow: 2,
        endCol: 2
      })
    ).toBe("'Q1 Data'!$A$1:$C$3")
    expect(
      formatDefinedNameFormulaForSelection('Sheet2', {
        startRow: 4,
        startCol: 1,
        endRow: 4,
        endCol: 1
      })
    ).toBe('Sheet2!$B$5')
  })
})

describe('Task 2: Defined-Name CRUD & Structural Lifecycle Sync', () => {
  it('supports defineName, updateDefinedName, deleteDefinedName with validation and built-in protection', () => {
    let wb: SpreadsheetWorkbookData = {
      sheets: [
        makeSheet('Sheet1', {
          A1: { value: 100 },
          B1: { formula: '=A1*Rate' }
        }),
        makeSheet('Sheet2', {
          A1: { formula: '=Rate' }
        })
      ],
      definedNames: [{ name: '_xlnm.Print_Area', formula: 'Sheet1!$A$1:$B$5', localSheetId: 0, hidden: true }]
    }

    // Invalid name / empty formula / unparseable formula rejected
    expect(() => defineName(wb, { name: 'A1', formula: '10' })).toThrow()
    expect(() => defineName(wb, { name: 'BadForm', formula: '' })).toThrow()
    expect(() => defineName(wb, { name: 'BadForm', formula: 'SUM(1,' })).toThrow()

    // Define workbook Rate and sheet-scoped Rate on Sheet2
    wb = defineName(wb, { name: 'Rate', formula: '=0.1', comment: 'Default rate' })
    expect(wb.definedNames?.find((d) => d.name === 'Rate')?.formula).toBe('0.1')
    expect(wb.sheets[0]!.cells.B1?.value).toBeCloseTo(10, 10)
    expect(wb.sheets[1]!.cells.A1?.value).toBe(0.1)

    // Duplicate in same scope rejected unless overwrite: true
    expect(() => defineName(wb, { name: 'rate', formula: '0.2' })).toThrow()
    wb = defineName(wb, { name: 'Rate', formula: '0.2', overwrite: true })
    expect(wb.sheets[0]!.cells.B1?.value).toBeCloseTo(20, 10)

    // Same name in different scope allowed
    wb = defineName(wb, { name: 'Rate', formula: '0.5', localSheetId: 1 })
    expect(wb.sheets[1]!.cells.A1?.value).toBe(0.5)
    expect(wb.sheets[0]!.cells.B1?.value).toBeCloseTo(20, 10)

    // Cannot edit or delete _xlnm.* built-in
    expect(() =>
      updateDefinedName(wb, { name: '_xlnm.Print_Area', localSheetId: 0 }, { formula: 'Sheet1!$A$1' })
    ).toThrow()
    expect(() => deleteDefinedName(wb, '_xlnm.Print_Area', 0)).toThrow()

    // Delete workbook Rate -> Sheet1 B1 becomes #NAME?, Sheet2 local Rate stays 0.5
    wb = deleteDefinedName(wb, 'Rate')
    expect(wb.sheets[0]!.cells.B1?.value).toBe('#NAME?')
    expect(wb.sheets[1]!.cells.A1?.value).toBe(0.5)
  })

  it('performs scope-aware and LET-aware formula rewrites on rename and scope widening across cells, DV, CF, and definedNames', () => {
    let wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          ...makeSheet('Sheet1', {
            A1: { value: 100 },
            B1: { formula: '=A1*Rate' },
            C1: { formula: '=LET(Rate, 10, Rate*2) + Rate' },
            D1: { formula: '=Sheet2!Rate' },
            E1: { formula: '=Foo' }
          }),
          dataValidations: [
            {
              ranges: [{ startRow: 0, startCol: 0, endRow: 0, endCol: 0 }],
              type: 'decimal',
              operator: 'greaterThan',
              formula1: 'Rate',
              allowBlank: true,
              showDropDown: true,
              showInputMessage: false,
              showErrorMessage: true,
              errorStyle: 'stop'
            }
          ],
          conditionalFormats: [
            {
              id: 'cf-rate',
              type: 'expression',
              ranges: [{ startRow: 0, startCol: 0, endRow: 0, endCol: 0 }],
              priority: 1,
              formula1: 'A1>Rate',
              style: { bold: true }
            }
          ]
        },
        makeSheet('Sheet2', {
          A1: { formula: '=Rate' },
          B1: { formula: '=Sheet1!Foo' }
        }),
        makeSheet('Sheet3', {
          A1: { formula: '=Sheet1!Foo' },
          B1: { formula: '=Bar' }
        })
      ],
      definedNames: [
        { name: 'Rate', formula: '0.1' },
        { name: 'DoubleRate', formula: 'Rate*2' },
        { name: 'Rate', formula: '0.5', localSheetId: 1 },
        { name: 'Foo', formula: 'Sheet1!$A$1', localSheetId: 0 },
        { name: 'Bar', formula: '999', localSheetId: 2 }
      ]
    }

    // Rename workbook Rate -> TaxRate
    wb = updateDefinedName(wb, { name: 'Rate' }, { name: 'TaxRate' })
    expect(wb.sheets[0]!.cells.B1?.formula).toBe('=A1*TaxRate')
    // LET(Rate, 10, Rate*2) stays untouched while trailing + Rate becomes + TaxRate!
    expect(wb.sheets[0]!.cells.C1?.formula).toBe('=LET(Rate, 10, Rate*2) + TaxRate')
    // Explicit Sheet2!Rate stays untouched!
    expect(wb.sheets[0]!.cells.D1?.formula).toBe('=Sheet2!Rate')
    // Sheet2 bare Rate is shadowed by Sheet2's local Rate -> untouched!
    expect(wb.sheets[1]!.cells.A1?.formula).toBe('=Rate')
    // DV, CF, and other definedNames updated
    expect(wb.sheets[0]!.dataValidations?.[0]?.formula1).toBe('TaxRate')
    expect(wb.sheets[0]!.conditionalFormats?.[0]?.formula1).toBe('A1>TaxRate')
    expect(wb.definedNames?.find((d) => d.name === 'DoubleRate')?.formula).toBe('TaxRate*2')

    // Widen Sheet1!Foo -> workbook Bar
    wb = updateDefinedName(wb, { name: 'Foo', localSheetId: 0 }, { name: 'Bar', localSheetId: null })
    expect(wb.sheets[0]!.cells.E1?.formula).toBe('=Bar')
    // Sheet2 had =Sheet1!Foo and no local Bar -> stripped to =Bar!
    expect(wb.sheets[1]!.cells.B1?.formula).toBe('=Bar')
    // Sheet3 has a local Bar shadowing workbook Bar -> Sheet3!A1 must NOT be rewritten to bare =Bar (would bind wrong name)!
    expect(wb.sheets[2]!.cells.A1?.formula).toBe('=Sheet1!Foo')
    expect(wb.sheets[2]!.cells.B1?.formula).toBe('=Bar')
  })

  it('synchronizes definedNames across row/col insert/delete (including full-col/row refs) and sheet rename/reorder/duplicate/delete', () => {
    let wb: SpreadsheetWorkbookData = {
      sheets: [
        makeSheet('Sheet1', {
          A1: { value: 1 },
          A2: { value: 2 },
          A3: { value: 3 }
        }),
        makeSheet('Sheet2', { B2: { value: 10 } }),
        makeSheet('Sheet3', {
          B2: { value: 20 },
          C1: { formula: '=SUM(Sheet1:Sheet2!B2)' }
        })
      ],
      definedNames: [
        { name: 'AbsRange', formula: 'Sheet1!$A$2:$A$5' },
        { name: 'FullRows', formula: 'Sheet1!$2:$5' },
        { name: 'DynCol', formula: 'OFFSET(Sheet1!$A$1, 0, 0, COUNTA(Sheet1!$A:$A), 1)' },
        { name: 'LocalS1', formula: 'Sheet1!$A$1', localSheetId: 0 },
        { name: 'LocalS2', formula: 'Sheet2!$B$2', localSheetId: 1 },
        { name: 'LocalS3', formula: 'Sheet3!$B$2', localSheetId: 2 },
        { name: '_xlnm.Print_Area', formula: 'Sheet1!$A$1:$C$5', localSheetId: 0, hidden: true }
      ]
    }

    // Insert 2 rows at row 0 on Sheet1 -> absolute refs & full-row refs shift
    wb = insertRows(wb, 0, 0, 2)
    expect(wb.definedNames?.find((d) => d.name === 'AbsRange')?.formula).toBe('Sheet1!$A$4:$A$7')
    expect(wb.definedNames?.find((d) => d.name === 'FullRows')?.formula).toBe('Sheet1!$4:$7')

    // Insert 1 col at col 0 on Sheet1 -> both $A$1 and full-col $A:$A shift to $B
    wb = insertCols(wb, 0, 0, 1)
    expect(wb.definedNames?.find((d) => d.name === 'DynCol')?.formula).toBe(
      'OFFSET(Sheet1!$B$3, 0, 0, COUNTA(Sheet1!$B:$B), 1)'
    )

    // Delete 1 col at col 0 -> shifts back to $A
    wb = deleteCols(wb, 0, 0, 1)
    expect(wb.definedNames?.find((d) => d.name === 'DynCol')?.formula).toBe(
      'OFFSET(Sheet1!$A$3, 0, 0, COUNTA(Sheet1!$A:$A), 1)'
    )

    // Delete 2 rows at row 0 -> shifts back
    wb = deleteRows(wb, 0, 0, 2)
    expect(wb.definedNames?.find((d) => d.name === 'AbsRange')?.formula).toBe('Sheet1!$A$2:$A$5')

    // Rename Sheet1 -> Q1 Data (updates both definedNames and 3D Sheet1:Sheet2! prefix)
    wb = renameSheet(wb, 0, 'Q1 Data')
    expect(wb.definedNames?.find((d) => d.name === 'AbsRange')?.formula).toBe("'Q1 Data'!$A$2:$A$5")
    expect(wb.sheets[2]!.cells.C1?.formula).toBe("=SUM('Q1 Data:Sheet2'!B2)")

    // Reorder Sheet3 (idx 2) -> idx 0: LocalS3 -> 0, LocalS1 -> 1, LocalS2 -> 2
    wb = reorderSheet(wb, 2, 0)
    expect(wb.definedNames?.find((d) => d.name === 'LocalS3')?.localSheetId).toBe(0)
    expect(wb.definedNames?.find((d) => d.name === 'LocalS1')?.localSheetId).toBe(1)
    expect(wb.definedNames?.find((d) => d.name === 'LocalS2')?.localSheetId).toBe(2)

    // Duplicate Q1 Data (now idx 1) -> copy at idx 2, LocalS2 shifts to 3, LocalS1 cloned to idx 2, _xlnm NOT cloned
    wb = duplicateSheet(wb, 1)
    const copyName = wb.sheets[2]!.name
    expect(wb.definedNames?.find((d) => d.name === 'LocalS2')?.localSheetId).toBe(3)
    const clonedLocal = wb.definedNames?.find((d) => d.name === 'LocalS1' && d.localSheetId === 2)
    expect(clonedLocal?.formula).toBe(`'${copyName}'!$A$1`)
    expect(wb.definedNames?.filter((d) => d.name === '_xlnm.Print_Area')).toHaveLength(1)

    // Delete duplicated sheet (idx 2) -> removes cloned LocalS1, LocalS2 shifts back to 2
    wb = deleteSheet(wb, 2)
    expect(wb.definedNames?.find((d) => d.name === 'LocalS1' && d.localSheetId === 2)).toBeUndefined()
    expect(wb.definedNames?.find((d) => d.name === 'LocalS2')?.localSheetId).toBe(2)
  })

  it('handles LET array literals, LET/local-scope variable capture, and 3D start-sheet prefixes safely on rename/widen (Review #3, #4, #5)', () => {
    let wb: SpreadsheetWorkbookData = {
      sheets: [
        makeSheet('Jan', {
          A1: { formula: '=LET(x, {1,2}, Rate, 5, Rate) + Rate' },
          A2: { formula: '=LET(Bar, 10, Foo)' },
          A3: { formula: '=LET(Bar, 10, Jan!LocalFoo + Bar)' },
          A4: { formula: '=LocalFoo' },
          A5: { formula: '=SUM(Jan:Mar!B2) + Jan' },
          B2: { value: 1 }
        }),
        makeSheet('Feb', {
          A1: { formula: '=Foo' },
          B2: { value: 2 }
        }),
        makeSheet('Mar', { B2: { value: 3 } })
      ],
      definedNames: [
        { name: 'Rate', formula: '0.1' },
        { name: 'Foo', formula: '100' },
        { name: 'Bar', formula: '999', localSheetId: 1 },
        { name: 'LocalFoo', formula: '50', localSheetId: 0 },
        { name: 'LocalBar', formula: '77', localSheetId: 0 },
        { name: 'Jan', formula: '42' }
      ]
    }

    // #3: {1,2} inside LET must not desync LET argument positions
    wb = updateDefinedName(wb, { name: 'Rate' }, { name: 'TaxRate' })
    expect(wb.sheets[0]!.cells.A1?.formula).toBe('=LET(x, {1,2}, Rate, 5, Rate) + TaxRate')

    // #4a & #4c: Renaming workbook Foo -> Bar must NOT rewrite inside LET(Bar, ...) OR on Feb (which has local Bar)
    wb = updateDefinedName(wb, { name: 'Foo' }, { name: 'Bar' })
    expect(wb.sheets[0]!.cells.A2?.formula).toBe('=LET(Bar, 10, Foo)')
    expect(wb.sheets[1]!.cells.A1?.formula).toBe('=Foo')

    // #4b & #4d: Widening Jan!LocalFoo -> workbook LocalBar (where Jan itself has local LocalBar) must not capture LET or Jan's local LocalBar
    wb = updateDefinedName(wb, { name: 'LocalFoo', localSheetId: 0 }, { name: 'LocalBar', localSheetId: null })
    expect(wb.sheets[0]!.cells.A3?.formula).toBe('=LET(Bar, 10, Jan!LocalFoo + Bar)')
    expect(wb.sheets[0]!.cells.A4?.formula).toBe('=LocalFoo')

    // #5: Renaming workbook name "Jan" -> "January" must NOT corrupt 3D prefix Jan:Mar!B2
    wb = updateDefinedName(wb, { name: 'Jan' }, { name: 'January' })
    expect(wb.sheets[0]!.cells.A5?.formula).toBe('=SUM(Jan:Mar!B2) + January')
  })
})
