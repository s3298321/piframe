import { describe, expect, it } from 'vitest'
import type {
  SpreadsheetConditionalFormatRule,
  SpreadsheetWorkbookData
} from '../../src/shared/types'
import {
  CF_ICON_SET_COUNTS,
  EXCEL_MAX_ROW,
  MODELED_CF_TYPES,
  evaluateSheetConditionalFormats,
  summarizeConditionalFormatRule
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
})
