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
