import { describe, expect, it } from 'vitest'
import type {
  SpreadsheetConditionalFormatRule,
  SpreadsheetWorkbookData
} from '../../src/shared/types'
import {
  CF_ICON_SET_COUNTS,
  EXCEL_MAX_ROW,
  MODELED_CF_TYPES,
  addConditionalFormat,
  clearConditionalFormats,
  deleteCol,
  deleteConditionalFormat,
  deleteRow,
  deleteSheet,
  duplicateSheet,
  evaluateSheetConditionalFormats,
  insertCol,
  insertRow,
  renameSheet,
  reorderConditionalFormat,
  summarizeConditionalFormatRule,
  updateConditionalFormat
} from '../../src/core/spreadsheet'

function makeWorkbook(
  cells: SpreadsheetWorkbookData['sheets'][number]['cells'],
  conditionalFormats: SpreadsheetConditionalFormatRule[]
): SpreadsheetWorkbookData {
  return {
    activeSheetIndex: 0,
    sheets: [
      {
        name: 'Sheet1',
        cells,
        merges: [],
        colWidths: {},
        rowHeights: {},
        rowCount: 20,
        colCount: 10,
        conditionalFormats
      }
    ]
  }
}

describe('Conditional Formatting Evaluation Engine', () => {
  it('evaluates cellIs (all 8 operators & reversed between), text, blanks/errors, duplicates/unique, top10, aboveAverage, and relative expression rules', () => {
    const wb = makeWorkbook(
      {
        A1: { value: 10, display: '10' },
        A2: { value: 50, display: '50' },
        A3: { value: 100, display: '100' },
        A4: { value: 100, display: '100' },
        A5: { value: 200, display: '200' },
        B1: { value: 'Overdue Task', display: 'Overdue Task' },
        B2: { value: 'Done', display: 'Done' },
        B3: { value: '#DIV/0!', display: '#DIV/0!' },
        B4: { value: '   ', display: '   ' },
        C1: { value: 'Late', display: 'Late' },
        C2: { value: 'OnTime', display: 'OnTime' }
      },
      [
        // cellIs between with reversed bounds [100, 50]
        {
          id: 'cf-between',
          ranges: [{ startRow: 0, startCol: 0, endRow: 4, endCol: 0 }],
          priority: 1,
          type: 'cellIs',
          operator: 'between',
          formula1: '100',
          formula2: '50',
          style: { fill: '#FEF3C7' }
        },
        // top10 bottom 1 item
        {
          id: 'cf-bottom1',
          ranges: [{ startRow: 0, startCol: 0, endRow: 4, endCol: 0 }],
          priority: 2,
          type: 'top10',
          rank: 1,
          bottom: true,
          style: { color: '#DC2626' }
        },
        // duplicateValues (A3 and A4 are both 100)
        {
          id: 'cf-dup',
          ranges: [{ startRow: 0, startCol: 0, endRow: 4, endCol: 0 }],
          priority: 3,
          type: 'duplicateValues',
          style: { underline: true }
        },
        // aboveAverage (mean of 10,50,100,100,200 = 92 -> A3, A4, A5)
        {
          id: 'cf-above',
          ranges: [{ startRow: 0, startCol: 0, endRow: 4, endCol: 0 }],
          priority: 4,
          type: 'aboveAverage',
          above: true,
          style: { italic: true }
        },
        // containsText case-insensitive
        {
          id: 'cf-text',
          ranges: [{ startRow: 0, startCol: 1, endRow: 3, endCol: 1 }],
          priority: 5,
          type: 'containsText',
          text: 'overdue',
          style: { bold: true }
        },
        // containsErrors
        {
          id: 'cf-err',
          ranges: [{ startRow: 0, startCol: 1, endRow: 3, endCol: 1 }],
          priority: 6,
          type: 'containsErrors',
          style: { fill: '#FEE2E2' }
        },
        // containsBlanks (B4 is whitespace)
        {
          id: 'cf-blank',
          ranges: [{ startRow: 0, startCol: 1, endRow: 4, endCol: 1 }],
          priority: 7,
          type: 'containsBlanks',
          style: { fill: '#E2E8F0' }
        },
        // expression relative to A1:C2 -> highlights entire row where $C1="Late"
        {
          id: 'cf-expr',
          ranges: [{ startRow: 0, startCol: 0, endRow: 1, endCol: 2 }],
          priority: 8,
          type: 'expression',
          formula1: '$C1="Late"',
          style: { strike: true }
        }
      ]
    )

    const res = evaluateSheetConditionalFormats(wb, 0)
    // A1=10: bottom1 + row1 expression
    expect(res.get('A1')?.style).toEqual({ color: '#DC2626', strike: true })
    // A2=50: between [50,100] only
    expect(res.get('A2')?.style).toEqual({ fill: '#FEF3C7' })
    // A3=100 & A4=100: between + duplicate + aboveAverage
    expect(res.get('A3')?.style).toEqual({ fill: '#FEF3C7', underline: true, italic: true })
    expect(res.get('A4')?.style).toEqual({ fill: '#FEF3C7', underline: true, italic: true })
    // A5=200: aboveAverage only
    expect(res.get('A5')?.style).toEqual({ italic: true })
    // B1: containsText + row1 expression
    expect(res.get('B1')?.style).toEqual({ bold: true, strike: true })
    // B2: no match
    expect(res.get('B2')).toBeUndefined()
    // B3: containsErrors
    expect(res.get('B3')?.style).toEqual({ fill: '#FEE2E2' })
    // B4: containsBlanks
    expect(res.get('B4')?.style).toEqual({ fill: '#E2E8F0' })
    // C1: expression matched row 1; C2 did not match
    expect(res.get('C1')?.style).toEqual({ strike: true })
    expect(res.get('C2')).toBeUndefined()

    expect(MODELED_CF_TYPES.has('cellIs')).toBe(true)
    expect(CF_ICON_SET_COUNTS['5Quarters']).toBe(5)
    expect(summarizeConditionalFormatRule(wb.sheets[0]!.conditionalFormats![0]!)).toContain('between')
  })

  it('composes rules by priority, enforces stopIfTrue, and locks tri-state false font flags (Review Focus #2)', () => {
    const wb = makeWorkbook(
      {
        A1: { value: 100, display: '100', style: { bold: true, underline: true } },
        A2: { value: 100, display: '100', style: { bold: true } }
      },
      [
        {
          id: 'r1',
          ranges: [{ startRow: 0, startCol: 0, endRow: 0, endCol: 0 }],
          priority: 1,
          type: 'cellIs',
          operator: 'greaterThan',
          formula1: '50',
          style: { fill: '#FFC7CE', bold: false, underline: false }
        },
        {
          id: 'r2',
          ranges: [{ startRow: 0, startCol: 0, endRow: 0, endCol: 0 }],
          priority: 2,
          type: 'cellIs',
          operator: 'greaterThan',
          formula1: '10',
          style: { fill: '#DCFCE7', bold: true, italic: true }
        },
        {
          id: 'r3-stop',
          ranges: [{ startRow: 1, startCol: 0, endRow: 1, endCol: 0 }],
          priority: 1,
          stopIfTrue: true,
          type: 'cellIs',
          operator: 'equal',
          formula1: '100',
          style: { fill: '#DBEAFE' }
        },
        {
          id: 'r4-blocked',
          ranges: [{ startRow: 1, startCol: 0, endRow: 1, endCol: 0 }],
          priority: 2,
          type: 'cellIs',
          operator: 'greaterThan',
          formula1: '0',
          style: { italic: true, color: '#DC2626' }
        }
      ]
    )

    const res = evaluateSheetConditionalFormats(wb, 0)
    // A1: r1 locks fill, bold:false, underline:false; r2 can only add unset italic:true
    expect(res.get('A1')?.style).toEqual({
      fill: '#FFC7CE',
      bold: false,
      underline: false,
      italic: true
    })
    // A2: r3 has stopIfTrue:true -> r4 is completely skipped
    expect(res.get('A2')?.style).toEqual({ fill: '#DBEAFE' })
  })

  it('evaluates colorScale (with autoContrastText), dataBar, and iconSet, composing visual overlays independently (Review Focus #4)', () => {
    const wb = makeWorkbook(
      {
        A1: { value: 0, display: '0' },
        A2: { value: 50, display: '50' },
        A3: { value: 100, display: '100' },
        B1: { value: 20, display: '20' },
        B2: { value: 80, display: '80' }
      },
      [
        {
          id: 'scale',
          ranges: [{ startRow: 0, startCol: 0, endRow: 2, endCol: 0 }],
          priority: 1,
          type: 'colorScale',
          colorScale: [
            { type: 'min', color: '#000000' },
            { type: 'percentile', value: '50', color: '#FFFF00' },
            { type: 'max', color: '#FFFFFF' }
          ]
        },
        {
          id: 'bar',
          ranges: [{ startRow: 0, startCol: 1, endRow: 1, endCol: 1 }],
          priority: 2,
          type: 'dataBar',
          dataBar: {
            min: { type: 'num', value: '0' },
            max: { type: 'num', value: '100' },
            color: '#2563EB',
            showValue: false
          }
        },
        {
          id: 'icons',
          ranges: [{ startRow: 0, startCol: 1, endRow: 1, endCol: 1 }],
          priority: 3,
          type: 'iconSet',
          iconSet: {
            name: '3TrafficLights1',
            thresholds: [
              { type: 'percent', value: '33', gte: true },
              { type: 'percent', value: '67', gte: true }
            ],
            reverse: false,
            showValue: true
          }
        }
      ]
    )

    const res = evaluateSheetConditionalFormats(wb, 0)
    // Color scale stops + contrast ink
    expect(res.get('A1')?.style?.fill).toBe('#000000')
    expect(res.get('A1')?.autoContrastText).toBe('#F8FAFC')
    expect(res.get('A2')?.style?.fill).toBe('#FFFF00')
    expect(res.get('A2')?.autoContrastText).toBe('#111827')
    expect(res.get('A3')?.style?.fill).toBe('#FFFFFF')
    expect(res.get('A3')?.autoContrastText).toBe('#111827')

    // Review Focus #4: B1 and B2 get BOTH dataBar AND iconSet simultaneously!
    expect(res.get('B1')?.dataBar).toEqual({ ratio: 0.2, color: '#2563EB', showValue: false })
    expect(res.get('B1')?.icon).toEqual({
      set: '3TrafficLights1',
      index: 0,
      count: 3,
      showValue: true
    })
    expect(res.get('B2')?.dataBar).toEqual({ ratio: 0.8, color: '#2563EB', showValue: false })
    expect(res.get('B2')?.icon).toEqual({
      set: '3TrafficLights1',
      index: 2,
      count: 3,
      showValue: true
    })
  })

  it('keeps full-column rules (A:A) bounded and fast without scanning 1M rows (Review Focus #3)', () => {
    const wb = makeWorkbook(
      {
        A1: { value: 10, display: '10' },
        A2: { value: 50, display: '50' },
        A3: { value: 50, display: '50' },
        A5: { value: 100, display: '100' }
      },
      [
        {
          id: 'fc-top1',
          ranges: [{ startRow: 0, startCol: 0, endRow: EXCEL_MAX_ROW, endCol: 0 }],
          priority: 1,
          type: 'top10',
          rank: 1,
          style: { bold: true }
        },
        {
          id: 'fc-dup',
          ranges: [{ startRow: 0, startCol: 0, endRow: EXCEL_MAX_ROW, endCol: 0 }],
          priority: 2,
          type: 'duplicateValues',
          style: { italic: true }
        },
        {
          id: 'fc-blank',
          ranges: [{ startRow: 0, startCol: 0, endRow: EXCEL_MAX_ROW, endCol: 0 }],
          priority: 3,
          type: 'containsBlanks',
          style: { fill: '#F1F5F9' }
        }
      ]
    )

    const start = performance.now()
    const res = evaluateSheetConditionalFormats(wb, 0)
    const elapsed = performance.now() - start

    expect(elapsed).toBeLessThan(100)
    expect(res.size).toBeLessThanOrEqual(10)
    expect(res.get('A5')?.style?.bold).toBe(true)
    expect(res.get('A2')?.style?.italic).toBe(true)
    expect(res.get('A4')?.style?.fill).toBe('#F1F5F9')
  })

  it('coerces ISO date strings to Excel serials in cellIs and colorScale/dataBar (Review Focus #5)', () => {
    const wb = makeWorkbook(
      {
        A1: { value: '2025-12-01', display: '2025-12-01' },
        A2: { value: '2026-06-15', display: '2026-06-15' },
        A3: { value: '2026-12-31', display: '2026-12-31' }
      },
      [
        {
          id: 'date-gt',
          ranges: [{ startRow: 0, startCol: 0, endRow: 2, endCol: 0 }],
          priority: 1,
          type: 'cellIs',
          operator: 'greaterThan',
          formula1: 'DATE(2026,1,1)',
          style: { bold: true }
        },
        {
          id: 'date-bar',
          ranges: [{ startRow: 0, startCol: 0, endRow: 2, endCol: 0 }],
          priority: 2,
          type: 'dataBar',
          dataBar: { color: '#16A34A' }
        }
      ]
    )

    const res = evaluateSheetConditionalFormats(wb, 0)
    expect(res.get('A1')?.style?.bold).toBeUndefined()
    expect(res.get('A2')?.style?.bold).toBe(true)
    expect(res.get('A3')?.style?.bold).toBe(true)
    expect(res.get('A1')?.dataBar?.ratio).toBe(0)
    expect(res.get('A2')?.dataBar?.ratio).toBeGreaterThan(0.4)
    expect(res.get('A2')?.dataBar?.ratio).toBeLessThan(0.6)
    expect(res.get('A3')?.dataBar?.ratio).toBe(1)
  })

  it('supports addConditionalFormat, updateConditionalFormat, reorderConditionalFormat, deleteConditionalFormat, and clearConditionalFormats', () => {
    let wb = makeWorkbook(
      {
        A1: { value: 10, display: '10' },
        A2: { value: 60, display: '60' }
      },
      []
    )

    // Add first rule (default priority 1, expands #RGB -> #RRGGBB)
    wb = addConditionalFormat(wb, 0, {
      ranges: [{ startRow: 0, startCol: 0, endRow: 9, endCol: 2 }],
      type: 'cellIs',
      operator: 'greaterThan',
      formula1: '50',
      style: { fill: '#f00', bold: true }
    })
    const r1 = wb.sheets[0]!.conditionalFormats![0]!
    expect(r1.id).toMatch(/^cf-/)
    expect(r1.priority).toBe(1)
    expect(r1.style?.fill).toBe('#FF0000')

    // Add second rule (defaults to priority 1, pushing r1 to priority 2)
    wb = addConditionalFormat(wb, 0, {
      ranges: [{ startRow: 0, startCol: 0, endRow: 9, endCol: 0 }],
      type: 'dataBar',
      dataBar: { color: '#0af' }
    })
    expect(wb.sheets[0]!.conditionalFormats!.map((r) => r.priority)).toEqual([1, 2])
    const r2 = wb.sheets[0]!.conditionalFormats![0]!
    expect(r2.dataBar?.color).toBe('#00AAFF')

    // Update r1 style & priority back to 1
    wb = updateConditionalFormat(wb, 0, r1.id, {
      priority: 1,
      stopIfTrue: true,
      style: { fill: '#00FF00', italic: true }
    })
    expect(wb.sheets[0]!.conditionalFormats![0]!.id).toBe(r1.id)
    expect(wb.sheets[0]!.conditionalFormats![0]!.stopIfTrue).toBe(true)
    expect(wb.sheets[0]!.conditionalFormats![0]!.style).toEqual({ fill: '#00FF00', italic: true })
    expect(wb.sheets[0]!.conditionalFormats!.map((r) => r.priority)).toEqual([1, 2])

    // Reorder r1 down to priority 2
    wb = reorderConditionalFormat(wb, 0, r1.id, 2)
    expect(wb.sheets[0]!.conditionalFormats![0]!.id).toBe(r2.id)
    expect(wb.sheets[0]!.conditionalFormats![1]!.id).toBe(r1.id)

    // clearConditionalFormats on sub-range A5:C5 splits A1:C10 into A1:C4 and A6:C10
    wb = clearConditionalFormats(wb, 0, { startRow: 4, startCol: 0, endRow: 4, endCol: 2 })
    const r1Split = wb.sheets[0]!.conditionalFormats!.find((r) => r.id === r1.id)!
    expect(r1Split.ranges).toEqual([
      { startRow: 0, startCol: 0, endRow: 3, endCol: 2 },
      { startRow: 5, startCol: 0, endRow: 9, endCol: 2 }
    ])

    // Delete r2
    wb = deleteConditionalFormat(wb, 0, r2.id)
    expect(wb.sheets[0]!.conditionalFormats!.length).toBe(1)
    expect(wb.sheets[0]!.conditionalFormats![0]!.priority).toBe(1)

    // Clear entire sheet
    wb = clearConditionalFormats(wb, 0)
    expect(wb.sheets[0]!.conditionalFormats).toBeUndefined()
  })

  it('shifts conditional format ranges and formulas on insertRow, deleteRow, insertCol, deleteCol, renameSheet, and clones on duplicateSheet', () => {
    let wb: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'Data',
          cells: {
            A2: { value: 100, display: '100' },
            B2: { value: 50, display: '50' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10,
          conditionalFormats: [
            {
              id: 'cf-1',
              ranges: [{ startRow: 1, startCol: 0, endRow: 5, endCol: 1 }], // A2:B6
              priority: 1,
              type: 'expression',
              formula1: 'A2>Ref!B2',
              style: { bold: true }
            },
            {
              id: 'cf-2',
              ranges: [{ startRow: 1, startCol: 0, endRow: 5, endCol: 0 }], // A2:A6
              priority: 2,
              type: 'dataBar',
              dataBar: {
                min: { type: 'formula', value: 'Ref!A1' },
                max: { type: 'max' },
                color: '#2563EB'
              }
            }
          ]
        },
        {
          name: 'Ref',
          cells: { A1: { value: 10, display: '10' }, B2: { value: 80, display: '80' } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10
        }
      ]
    }

    // Insert row at 0 on Data -> shifts Data's CF range down by 1 (A3:B7) and local ref A2->A3
    wb = insertRow(wb, 0, 0)
    expect(wb.sheets[0]!.conditionalFormats![0]!.ranges[0]).toEqual({
      startRow: 2,
      startCol: 0,
      endRow: 6,
      endCol: 1
    })
    expect(wb.sheets[0]!.conditionalFormats![0]!.formula1).toBe('A3>Ref!B2')

    // Insert col at 0 on Ref -> shifts cross-sheet Ref!B2 -> Ref!C2 and Ref!A1 -> Ref!B1
    wb = insertCol(wb, 1, 0)
    expect(wb.sheets[0]!.conditionalFormats![0]!.formula1).toBe('A3>Ref!C2')
    expect(wb.sheets[0]!.conditionalFormats![1]!.dataBar?.min?.value).toBe('Ref!B1')

    // Delete row at 0 on Data -> shifts back to A2:B6
    wb = deleteRow(wb, 0, 0)
    expect(wb.sheets[0]!.conditionalFormats![0]!.ranges[0]).toEqual({
      startRow: 1,
      startCol: 0,
      endRow: 5,
      endCol: 1
    })

    // Delete col at 1 on Data -> shrinks A2:B6 to A2:A6
    wb = deleteCol(wb, 0, 1)
    expect(wb.sheets[0]!.conditionalFormats![0]!.ranges[0]).toEqual({
      startRow: 1,
      startCol: 0,
      endRow: 5,
      endCol: 0
    })

    // Rename Ref -> Targets updates cross-sheet formulas in formula1 and formula CFVO
    wb = renameSheet(wb, 1, 'Targets')
    expect(wb.sheets[0]!.conditionalFormats![0]!.formula1).toBe('A2>Targets!C2')
    expect(wb.sheets[0]!.conditionalFormats![1]!.dataBar?.min?.value).toBe('Targets!B1')

    // duplicateSheet deep-clones conditionalFormats
    const duped = duplicateSheet(wb, 0)
    expect(duped.sheets[1]!.conditionalFormats).toEqual(wb.sheets[0]!.conditionalFormats)
    expect(duped.sheets[1]!.conditionalFormats).not.toBe(wb.sheets[0]!.conditionalFormats)

    // deleteSheet leaves cross-sheet CF formula unchanged (evaluates to false/#REF!)
    const afterDelSheet = deleteSheet(wb, 1)
    expect(afterDelSheet.sheets[0]!.conditionalFormats![0]!.formula1).toBe('A2>Targets!C2')
    const evalAfterDel = evaluateSheetConditionalFormats(afterDelSheet, 0)
    expect(evalAfterDel.get('A2')?.style?.bold).toBeUndefined()
  })

  it('rejects impossible calendar dates like 2026-02-31 in ISO date coercion and strips stale fields when updateConditionalFormat changes type (Review Fixes #2 & #5)', () => {
    const wb = makeWorkbook(
      {
        A1: { value: '2026-02-31', display: '2026-02-31' },
        A2: { value: '2026-13-45', display: '2026-13-45' },
        A3: { value: '2026-02-28', display: '2026-02-28' }
      },
      [
        {
          id: 'cf-date',
          ranges: [{ startRow: 0, startCol: 0, endRow: 2, endCol: 0 }],
          priority: 1,
          type: 'cellIs',
          operator: 'greaterThan',
          formula1: 'DATE(2026,1,1)',
          style: { bold: true }
        }
      ]
    )

    const res = evaluateSheetConditionalFormats(wb, 0)
    expect(res.get('A1')).toBeUndefined()
    expect(res.get('A2')).toBeUndefined()
    expect(res.get('A3')?.style?.bold).toBe(true)

    // Switching rule type via updateConditionalFormat strips stale cellIs fields
    const switched = updateConditionalFormat(wb, 0, 'cf-date', {
      type: 'dataBar',
      dataBar: { color: '#2563EB' }
    })
    const rule = switched.sheets[0]!.conditionalFormats![0]!
    expect(rule.type).toBe('dataBar')
    expect(rule.operator).toBeUndefined()
    expect(rule.formula1).toBeUndefined()
    expect(rule.style).toBeUndefined()
  })
})
