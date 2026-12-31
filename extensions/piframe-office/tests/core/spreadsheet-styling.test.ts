import { describe, expect, it } from 'vitest'
import {
  applyRangeBorders,
  applyRangeStyle,
  clearRangeFormatting
} from '../../src/core/spreadsheet'
import type { SpreadsheetWorkbookData } from '../../src/shared/types'

function makeWorkbook(): SpreadsheetWorkbookData {
  return {
    activeSheetIndex: 0,
    sheets: [
      {
        name: 'Sheet1',
        cells: {
          A1: { value: 'Title', display: 'Title' },
          B1: { value: 1234.5, display: '$1,234.50', style: { bold: true, numFmt: '$#,##0.00' } },
          C1: { value: 50, formula: '=25*2', display: '50' }
        },
        merges: [],
        colWidths: {},
        rowHeights: {},
        rowCount: 20,
        colCount: 10
      }
    ]
  }
}

describe('spreadsheet rich cell styling, border presets & clear formatting', () => {
  it('applies and clears strike, fontSize (with non-shrinking row-height growth), fontFamily, valign, indent, and per-side borders', () => {
    let wb = makeWorkbook()

    wb = applyRangeStyle(wb, 0, { startRow: 0, startCol: 0, endRow: 0, endCol: 0 }, {
      strike: true,
      fontSize: 18,
      fontFamily: '  Georgia  ',
      valign: 'top',
      indent: 2,
      borders: {
        top: { style: 'thin', color: '#2563eb' },
        bottom: { style: 'double' }
      }
    })

    const a1 = wb.sheets[0]!.cells.A1!
    expect(a1.style).toEqual({
      strike: true,
      fontSize: 18,
      fontFamily: 'Georgia',
      valign: 'top',
      indent: 2,
      borders: {
        top: { style: 'thin', color: '#2563EB' },
        bottom: { style: 'double' }
      }
    })
    // Auto row-height growth for 18pt font (Math.ceil(18 * 1.333 * 1.35 + 8) = 41)
    expect(wb.sheets[0]!.rowHeights[0]).toBeGreaterThanOrEqual(40)
    const grownHeight = wb.sheets[0]!.rowHeights[0]!

    // Reducing fontSize does NOT shrink existing rowHeight; clamping works (6..72, indent 0..15)
    wb = applyRangeStyle(wb, 0, { startRow: 0, startCol: 0, endRow: 0, endCol: 0 }, {
      fontSize: 4,
      indent: 99,
      borders: {
        top: undefined,
        left: { style: 'medium', color: '#ef4444' }
      }
    })
    expect(wb.sheets[0]!.rowHeights[0]).toBe(grownHeight)
    expect(wb.sheets[0]!.cells.A1!.style?.fontSize).toBe(6)
    expect(wb.sheets[0]!.cells.A1!.style?.indent).toBe(15)
    expect(wb.sheets[0]!.cells.A1!.style?.borders).toEqual({
      bottom: { style: 'double' },
      left: { style: 'medium', color: '#EF4444' }
    })

    // Clearing individual fields cleans sparse properties
    wb = applyRangeStyle(wb, 0, { startRow: 0, startCol: 0, endRow: 0, endCol: 0 }, {
      strike: false,
      fontSize: undefined,
      fontFamily: '',
      valign: undefined,
      indent: 0,
      borders: undefined
    })
    expect(wb.sheets[0]!.cells.A1!.style).toBeUndefined()
  })

  it('applies all 10 border presets accurately on a 3x3 range and respects overlapping merges', () => {
    const base = makeWorkbook()
    const r3x3 = { startRow: 1, startCol: 1, endRow: 3, endCol: 3 } // B2:D4

    // outer
    const outer = applyRangeBorders(base, 0, r3x3, 'outer', { style: 'medium', color: '#1e40af' })
    expect(outer.sheets[0]!.cells.B2!.style?.borders).toEqual({
      top: { style: 'medium', color: '#1E40AF' },
      left: { style: 'medium', color: '#1E40AF' }
    })
    expect(outer.sheets[0]!.cells.C3).toBeUndefined() // interior cell untouched
    expect(outer.sheets[0]!.cells.D4!.style?.borders).toEqual({
      bottom: { style: 'medium', color: '#1E40AF' },
      right: { style: 'medium', color: '#1E40AF' }
    })

    // inner
    const inner = applyRangeBorders(base, 0, r3x3, 'inner', { style: 'dashed' })
    expect(inner.sheets[0]!.cells.B2!.style?.borders).toEqual({
      bottom: { style: 'dashed' },
      right: { style: 'dashed' }
    })
    expect(inner.sheets[0]!.cells.C3!.style?.borders).toEqual({
      top: { style: 'dashed' },
      bottom: { style: 'dashed' },
      left: { style: 'dashed' },
      right: { style: 'dashed' }
    })

    // all, then none clears style-only cells completely
    const all = applyRangeBorders(base, 0, r3x3, 'all')
    expect(all.sheets[0]!.cells.C3!.style?.borders).toEqual({
      top: { style: 'thin' },
      right: { style: 'thin' },
      bottom: { style: 'thin' },
      left: { style: 'thin' }
    })
    const cleared = applyRangeBorders(all, 0, r3x3, 'none')
    expect(cleared.sheets[0]!.cells.C3).toBeUndefined()
    expect(cleared.sheets[0]!.cells.B2).toBeUndefined()

    // topAndDoubleBottom (financial total row)
    const acct = applyRangeBorders(
      base,
      0,
      { startRow: 4, startCol: 0, endRow: 4, endCol: 2 },
      'topAndDoubleBottom',
      { color: '#111827' }
    )
    expect(acct.sheets[0]!.cells.A5!.style?.borders).toEqual({
      top: { style: 'thin', color: '#111827' },
      bottom: { style: 'double', color: '#111827' }
    })

    // top, bottom, left, right, topAndBottom
    const tb = applyRangeBorders(base, 0, { startRow: 5, startCol: 0, endRow: 5, endCol: 1 }, 'topAndBottom', {
      style: 'thick'
    })
    expect(tb.sheets[0]!.cells.A6!.style?.borders).toEqual({
      top: { style: 'thick' },
      bottom: { style: 'thick' }
    })
    expect(applyRangeBorders(base, 0, { startRow: 5, startCol: 0, endRow: 5, endCol: 0 }, 'top').sheets[0]!.cells.A6!.style?.borders).toEqual({
      top: { style: 'thin' }
    })
    expect(applyRangeBorders(base, 0, { startRow: 5, startCol: 0, endRow: 5, endCol: 0 }, 'bottom').sheets[0]!.cells.A6!.style?.borders).toEqual({
      bottom: { style: 'thin' }
    })
    expect(applyRangeBorders(base, 0, { startRow: 5, startCol: 0, endRow: 5, endCol: 0 }, 'left').sheets[0]!.cells.A6!.style?.borders).toEqual({
      left: { style: 'thin' }
    })
    expect(applyRangeBorders(base, 0, { startRow: 5, startCol: 0, endRow: 5, endCol: 0 }, 'right').sheets[0]!.cells.A6!.style?.borders).toEqual({
      right: { style: 'thin' }
    })

    // Overlapping merge expansion: merge B2:C3 overlapped by A1:B2 -> expands to A1:C3, merge master B2 gets right & bottom outer edges
    const withMerge: SpreadsheetWorkbookData = {
      ...base,
      sheets: [
        {
          ...base.sheets[0]!,
          merges: [{ startRow: 1, startCol: 1, endRow: 2, endCol: 2 }] // B2:C3
        }
      ]
    }
    const mergedOuter = applyRangeBorders(
      withMerge,
      0,
      { startRow: 0, startCol: 0, endRow: 1, endCol: 1 }, // A1:B2 partially overlaps B2:C3
      'outer',
      { style: 'medium' }
    )
    // Expanded range is A1:C3 -> B2:C3 lies on bottom (row 2) and right (col 2) of A1:C3
    expect(mergedOuter.sheets[0]!.cells.B2!.style?.borders).toEqual({
      right: { style: 'medium' },
      bottom: { style: 'medium' }
    })
    // Covered cell C3 should NOT receive separate standalone borders
    expect(mergedOuter.sheets[0]!.cells.C3).toBeUndefined()
  })

  it('clears all formatting via clearRangeFormatting while preserving values/formulas and removing style-only cells', () => {
    let wb = makeWorkbook()
    wb = applyRangeBorders(wb, 0, { startRow: 0, startCol: 0, endRow: 1, endCol: 2 }, 'all')
    wb = applyRangeStyle(wb, 0, { startRow: 0, startCol: 0, endRow: 0, endCol: 2 }, {
      bold: true,
      strike: true,
      fontSize: 16,
      fill: '#FEF3C7'
    })

    const cleared = clearRangeFormatting(wb, 0, { startRow: 0, startCol: 0, endRow: 1, endCol: 2 })
    expect(cleared.sheets[0]!.cells.A1).toEqual({ value: 'Title', display: 'Title' })
    expect(cleared.sheets[0]!.cells.B1).toEqual({ value: 1234.5, display: '1234.5' })
    expect(cleared.sheets[0]!.cells.C1).toEqual({ value: 50, formula: '=25*2', display: '50' })
    // Empty row 2 cells that only had borders are deleted cleanly
    expect(cleared.sheets[0]!.cells.A2).toBeUndefined()
    expect(cleared.sheets[0]!.cells.B2).toBeUndefined()
  })

  it('expands 3-digit hex border colors to #RRGGBB and drops unparseable border colors', () => {
    const wb = makeWorkbook()
    const expanded = applyRangeStyle(wb, 0, { startRow: 0, startCol: 0, endRow: 0, endCol: 0 }, {
      borders: {
        top: { style: 'thin', color: '#0af' },
        bottom: { style: 'medium', color: 'navy' }
      }
    })
    expect(expanded.sheets[0]!.cells.A1!.style?.borders).toEqual({
      top: { style: 'thin', color: '#00AAFF' },
      bottom: { style: 'medium' }
    })
  })
})
