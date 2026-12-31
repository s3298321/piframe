import { describe, expect, it } from 'vitest'
import type {
  SpreadsheetCellData,
  SpreadsheetChart,
  SpreadsheetWorkbookData
} from '@shared/types'
import {
  EMU_PER_PX,
  MIN_CHART_HEIGHT,
  MIN_CHART_WIDTH,
  addChart,
  computeNiceAxisScale,
  convertTableToRange,
  createTable,
  defineName,
  deleteChart,
  deleteCols,
  deleteRows,
  duplicateSheet,
  inferChartFromRange,
  insertCols,
  insertRows,
  isExternalWorkbookFormula,
  moveResizeChart,
  pixelRectToTwoCellAnchor,
  recalculateWorkbook,
  renameSheet,
  resolveChartData,
  resolveChartPixelRect,
  setTableColumnFilter,
  updateChart,
  updateTable
} from '../../src/core/spreadsheet'

function makeWb(
  cells: Record<string, SpreadsheetCellData>,
  extra?: Partial<SpreadsheetWorkbookData['sheets'][0]>,
  extraSheets?: SpreadsheetWorkbookData['sheets']
): SpreadsheetWorkbookData {
  return recalculateWorkbook({
    activeSheetIndex: 0,
    sheets: [
      {
        name: 'Sales',
        rowCount: 30,
        colCount: 15,
        cells,
        merges: [],
        colWidths: {},
        rowHeights: {},
        ...extra
      },
      ...(extraSheets ?? [])
    ]
  })
}

describe('Chart inference, scale & anchor geometry', () => {
  it('infers column/row/scatter/combo series formulas and default anchor from a range', () => {
    const wb = makeWb({
      A1: { value: 'Month' },
      B1: { value: 'Revenue' },
      C1: { value: 'Cost' },
      A2: { value: 'Jan' },
      B2: { value: 100 },
      C2: { value: 60 },
      A3: { value: 'Feb' },
      B3: { value: 140 },
      C3: { value: 75 },
      A4: { value: 'Mar' },
      B4: { value: 180 },
      C4: { value: 90 }
    })

    const colInferred = inferChartFromRange(
      wb,
      0,
      { startRow: 0, startCol: 0, endRow: 3, endCol: 2 },
      { type: 'column' }
    )
    expect(colInferred.series).toHaveLength(2)
    expect(colInferred.series[0]!.nameFormula).toBe('Sales!$B$1')
    expect(colInferred.series[0]!.categoriesFormula).toBe('Sales!$A$2:$A$4')
    expect(colInferred.series[0]!.valuesFormula).toBe('Sales!$B$2:$B$4')
    expect(colInferred.series[1]!.nameFormula).toBe('Sales!$C$1')
    expect(colInferred.series[1]!.valuesFormula).toBe('Sales!$C$2:$C$4')
    expect(colInferred.anchor.fromCol).toBeGreaterThanOrEqual(3)

    // Series in rows
    const rowInferred = inferChartFromRange(
      wb,
      0,
      { startRow: 0, startCol: 0, endRow: 3, endCol: 2 },
      { type: 'line', seriesInRows: true }
    )
    expect(rowInferred.series).toHaveLength(3)
    expect(rowInferred.series[0]!.nameFormula).toBe('Sales!$A$2')
    expect(rowInferred.series[0]!.categoriesFormula).toBe('Sales!$B$1:$C$1')
    expect(rowInferred.series[0]!.valuesFormula).toBe('Sales!$B$2:$C$2')

    // Combo assigns column to early series and line to last series
    const comboInferred = inferChartFromRange(
      wb,
      0,
      { startRow: 0, startCol: 0, endRow: 3, endCol: 2 },
      { type: 'combo' }
    )
    expect(comboInferred.series[0]!.chartType).toBe('column')
    expect(comboInferred.series[1]!.chartType).toBe('line')

    // Scatter treats first numeric col as X and subsequent numeric cols as Y
    const scatterWb = makeWb({
      A1: { value: 'X' },
      B1: { value: 'Y1' },
      C1: { value: 'Y2' },
      A2: { value: 1 },
      B2: { value: 10 },
      C2: { value: 20 },
      A3: { value: 2 },
      B3: { value: 15 },
      C3: { value: 25 }
    })
    const scatterInferred = inferChartFromRange(
      scatterWb,
      0,
      { startRow: 0, startCol: 0, endRow: 2, endCol: 2 },
      { type: 'scatter' }
    )
    expect(scatterInferred.series).toHaveLength(2)
    expect(scatterInferred.series[0]!.xValuesFormula).toBe('Sales!$A$2:$A$3')
    expect(scatterInferred.series[0]!.valuesFormula).toBe('Sales!$B$2:$B$3')
    expect(scatterInferred.series[1]!.xValuesFormula).toBe('Sales!$A$2:$A$3')
    expect(scatterInferred.series[1]!.valuesFormula).toBe('Sales!$C$2:$C$3')
  })

  it('computes nice axis scales and accurate anchor <-> pixel rect conversions', () => {
    const colScale = computeNiceAxisScale(12, 87, { zeroBaseline: true })
    expect(colScale.min).toBe(0)
    expect(colScale.max).toBeGreaterThanOrEqual(87)
    expect(colScale.ticks[0]).toBe(0)

    const negScale = computeNiceAxisScale(-45, 30, { zeroBaseline: true })
    expect(negScale.min).toBeLessThanOrEqual(-45)
    expect(negScale.max).toBeGreaterThanOrEqual(30)
    expect(negScale.ticks).toContain(0)

    const pctScale = computeNiceAxisScale(0, 1, { percentStacked: true })
    expect(pctScale.min).toBe(0)
    expect(pctScale.max).toBe(1)
    expect(pctScale.ticks).toEqual([0, 0.25, 0.5, 0.75, 1])

    const flatScale = computeNiceAxisScale(50, 50, { zeroBaseline: false })
    expect(flatScale.max).toBeGreaterThan(flatScale.min)

    expect(EMU_PER_PX).toBe(9525)
    const colOffsets = [0, 100, 200, 320, 420, 520, 620, 720]
    const rowOffsets = [0, 26, 52, 78, 104, 130, 156, 182, 208, 234, 260, 286, 312]
    const rect = { left: 120, top: 35, width: 410, height: 220 }
    const anchor = pixelRectToTwoCellAnchor(rect, colOffsets, rowOffsets)
    const back = resolveChartPixelRect(anchor, colOffsets, rowOffsets)
    expect(back).toEqual(rect)

    // Min size clamping
    const tinyAnchor = pixelRectToTwoCellAnchor(
      { left: 10, top: 10, width: 50, height: 40 },
      colOffsets,
      rowOffsets
    )
    const clamped = resolveChartPixelRect(tinyAnchor, colOffsets, rowOffsets)
    expect(clamped.width).toBe(MIN_CHART_WIDTH)
    expect(clamped.height).toBe(MIN_CHART_HEIGHT)
  })
})

describe('resolveChartData — live refs, aligned plotVisibleOnly, and targeted cache fallback (Review Focus #1)', () => {
  it('evaluates A1, cross-sheet, defined names, and Excel Table refs with aligned hidden-row filtering and scatter pair dropping', () => {
    let wb = makeWb(
      {
        A1: { value: 'Item' },
        B1: { value: 'Amt' },
        A2: { value: 'Apple' },
        B2: { value: 10 },
        A3: { value: 'Banana' },
        B3: { value: 25 },
        A4: { value: 'Cherry' },
        B4: { value: 40 }
      },
      undefined,
      [
        {
          name: 'Other',
          rowCount: 10,
          colCount: 5,
          cells: {
            A1: { value: 'X1' },
            A2: { value: 1 },
            A3: { value: 2 },
            A4: { value: 3 },
            B2: { value: 100 },
            B3: { value: 200 },
            B4: { value: 300 }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          hiddenRows: [2] // hides row index 2 (X=2, Y=200)
        }
      ]
    )
    wb = createTable(wb, 0, { range: { startRow: 0, startCol: 0, endRow: 3, endCol: 1 }, name: 'Orders' })
    wb = defineName(wb, { name: 'AmtRange', formula: 'Sales!$B$2:$B$4' })
    // Filter out 'Banana' (row index 2)
    wb = setTableColumnFilter(wb, 0, 'Orders', 0, { kind: 'values', values: ['Apple', 'Cherry'] })

    const chart: SpreadsheetChart = {
      id: 'chart-1',
      type: 'column',
      anchor: { fromCol: 4, fromRow: 0, fromColOffPx: 0, fromRowOffPx: 0, toCol: 9, toRow: 10, toColOffPx: 0, toRowOffPx: 0 },
      series: [
        {
          id: 's1',
          name: 'TableAmt',
          categoriesFormula: 'Orders[Item]',
          valuesFormula: 'Orders[Amt]'
        },
        {
          id: 's2',
          name: 'NamedAmt',
          categoriesFormula: 'Sales!$A$2:$A$4',
          valuesFormula: 'AmtRange'
        }
      ],
      plotVisibleOnly: true
    }

    const res = resolveChartData(wb, 0, chart, 'light')
    expect(res.hasNumericData).toBe(true)
    expect(res.categories).toEqual(['Apple', 'Cherry'])
    expect(res.series[0]!.values).toEqual([10, 40])
    expect(res.series[1]!.values).toEqual([10, 40])

    // plotVisibleOnly: false includes filtered row
    const resAll = resolveChartData(wb, 0, { ...chart, plotVisibleOnly: false }, 'light')
    expect(resAll.categories).toEqual(['Apple', 'Banana', 'Cherry'])
    expect(resAll.series[0]!.values).toEqual([10, 25, 40])

    // Scatter chart: hiding row index 2 on Other drops pair (2, 200) cleanly without shifting
    const scatterChart: SpreadsheetChart = {
      id: 'chart-2',
      type: 'scatter',
      anchor: chart.anchor,
      series: [
        {
          id: 'sc1',
          name: 'XY',
          xValuesFormula: 'Other!$A$2:$A$4',
          valuesFormula: 'Other!$B$2:$B$4'
        }
      ],
      plotVisibleOnly: true
    }
    const scRes = resolveChartData(wb, 0, scatterChart, 'dark')
    expect(scRes.series[0]!.xValues).toEqual([1, 3])
    expect(scRes.series[0]!.values).toEqual([100, 300])
  })

  it('uses cached fallback ONLY for external links or missing formulas, never for live broken in-workbook refs', () => {
    const wb = makeWb({ A1: { value: 1 } })
    expect(isExternalWorkbookFormula("'[External.xlsx]Sheet1'!$A$1:$A$3")).toBe(true)
    expect(isExternalWorkbookFormula('[1]Sheet1!$A$1:$A$3')).toBe(true)
    expect(isExternalWorkbookFormula('Orders[Amount]')).toBe(false)
    expect(isExternalWorkbookFormula('Sales!$A$1:$A$3')).toBe(false)

    // External workbook ref -> falls back to cache
    const extChart: SpreadsheetChart = {
      id: 'c-ext',
      type: 'line',
      anchor: { fromCol: 0, fromRow: 0, fromColOffPx: 0, fromRowOffPx: 0, toCol: 5, toRow: 10, toColOffPx: 0, toRowOffPx: 0 },
      series: [
        {
          id: 's1',
          name: 'Ext',
          categoriesFormula: "'[Ext.xlsx]Data'!$A$2:$A$4",
          valuesFormula: "'[Ext.xlsx]Data'!$B$2:$B$4",
          cachedCategories: ['Q1', 'Q2', 'Q3'],
          cachedValues: [11, 22, 33]
        }
      ]
    }
    const extRes = resolveChartData(wb, 0, extChart)
    expect(extRes.hasNumericData).toBe(true)
    expect(extRes.hasFormulaError).toBeFalsy()
    expect(extRes.categories).toEqual(['Q1', 'Q2', 'Q3'])
    expect(extRes.series[0]!.values).toEqual([11, 22, 33])

    // Live broken in-workbook formula (#REF! / #NAME?) -> does NOT fall back to stale cache!
    const brokenChart: SpreadsheetChart = {
      id: 'c-broken',
      type: 'column',
      anchor: extChart.anchor,
      series: [
        {
          id: 's1',
          name: 'Broken',
          categoriesFormula: 'Sales!#REF!',
          valuesFormula: 'MissingSheet!$B$2:$B$4',
          cachedCategories: ['Stale1', 'Stale2'],
          cachedValues: [999, 888]
        }
      ]
    }
    const brokenRes = resolveChartData(wb, 0, brokenChart)
    expect(brokenRes.hasNumericData).toBe(false)
    expect(brokenRes.hasFormulaError).toBe(true)
    expect(brokenRes.series[0]!.values).toEqual([])
  })
})

describe('Chart CRUD & structural mutation synchronization (Review Focus #2)', () => {
  it('supports addChart, updateChart, moveResizeChart, deleteChart, row/col shifts, sheet/table renames, convertTableToRange, and duplicateSheet', () => {
    let wb = makeWb({
      A1: { value: 'Item' },
      B1: { value: 'Val' },
      A2: { value: 'Alpha' },
      B2: { value: 10 },
      A3: { value: 'Beta' },
      B3: { value: 20 }
    })
    wb = createTable(wb, 0, { range: { startRow: 0, startCol: 0, endRow: 2, endCol: 1 }, name: 'Metrics' })

    // Add chart from range
    wb = addChart(wb, 0, {
      type: 'column',
      title: 'Sales Chart',
      dataRange: { startRow: 0, startCol: 0, endRow: 2, endCol: 1 },
      anchor: { fromCol: 4, fromRow: 2, fromColOffPx: 0, fromRowOffPx: 0, toCol: 9, toRow: 12, toColOffPx: 0, toRowOffPx: 0 }
    })
    const c1 = wb.sheets[0]!.charts![0]!
    expect(c1.id).toBe('chart-1')
    expect(c1.series[0]!.valuesFormula).toBe('Sales!$B$2:$B$3')

    // Simulate imported unmodified chart + moveResizeChart keeps ooxmlModified = false
    wb.sheets[0]!.charts![0]!.ooxmlSourcePath = 'xl/charts/chart1.xml'
    wb.sheets[0]!.charts![0]!.ooxmlModified = false
    wb = moveResizeChart(wb, 0, c1.id, { ...c1.anchor, fromCol: 5, toCol: 10 })
    expect(wb.sheets[0]!.charts![0]!.anchor.fromCol).toBe(5)
    expect(wb.sheets[0]!.charts![0]!.ooxmlModified).toBe(false)

    // insertRows at row 0 shifts series formula $B$2:$B$3 -> $B$3:$B$4 AND anchor fromRow 2 -> 3, flips ooxmlModified = true
    wb = insertRows(wb, 0, 0, 1)
    expect(wb.sheets[0]!.charts![0]!.series[0]!.valuesFormula).toBe('Sales!$B$3:$B$4')
    expect(wb.sheets[0]!.charts![0]!.anchor.fromRow).toBe(3)
    expect(wb.sheets[0]!.charts![0]!.ooxmlModified).toBe(true)

    // deleteRows at row 0 restores $B$2:$B$3 and anchor fromRow 2
    wb = deleteRows(wb, 0, 0, 1)
    expect(wb.sheets[0]!.charts![0]!.series[0]!.valuesFormula).toBe('Sales!$B$2:$B$3')
    expect(wb.sheets[0]!.charts![0]!.anchor.fromRow).toBe(2)

    // insertCols / deleteCols shifts anchor & formula
    wb = insertCols(wb, 0, 0, 1)
    expect(wb.sheets[0]!.charts![0]!.series[0]!.valuesFormula).toBe('Sales!$C$2:$C$3')
    expect(wb.sheets[0]!.charts![0]!.anchor.fromCol).toBe(6)
    wb = deleteCols(wb, 0, 0, 1)
    expect(wb.sheets[0]!.charts![0]!.series[0]!.valuesFormula).toBe('Sales!$B$2:$B$3')
    expect(wb.sheets[0]!.charts![0]!.anchor.fromCol).toBe(5)

    // renameSheet rewrites sheet prefixes in chart formulas
    wb = renameSheet(wb, 0, 'Q1 Sales')
    expect(wb.sheets[0]!.charts![0]!.series[0]!.valuesFormula).toBe("'Q1 Sales'!$B$2:$B$3")

    // Structured ref chart: updateTable rename + convertTableToRange rewrite series formulas!
    wb = addChart(wb, 0, {
      type: 'line',
      series: [{ name: 'T', categoriesFormula: 'Metrics[Item]', valuesFormula: 'Metrics[Val]' }]
    })
    const c2Id = wb.sheets[0]!.charts![1]!.id
    wb = updateTable(wb, 0, 'Metrics', { name: 'KPI' })
    expect(wb.sheets[0]!.charts![1]!.series[0]!.valuesFormula).toBe('KPI[Val]')
    wb = convertTableToRange(wb, 0, 'KPI')
    expect(wb.sheets[0]!.charts![1]!.series[0]!.valuesFormula).toBe('B2:B3')

    // updateChart clears stale caches & updates props
    wb = updateChart(wb, 0, c2Id, {
      title: 'Updated Line',
      series: [{ id: 's-new', name: 'New', valuesFormula: "'Q1 Sales'!$B$2:$B$3", cachedValues: [1, 2] }]
    })
    expect(wb.sheets[0]!.charts![1]!.title).toBe('Updated Line')
    expect(wb.sheets[0]!.charts![1]!.series[0]!.cachedValues).toBeUndefined()

    // duplicateSheet allocates fresh IDs and preserves ooxmlSourcePath on cloned unmodified/unsupported charts
    wb.sheets[0]!.charts![0]!.ooxmlSourcePath = 'xl/charts/chart9.xml'
    wb.sheets[0]!.charts![0]!.ooxmlModified = false
    wb.sheets[0]!.charts![0]!.unsupportedType = 'bar3DChart'
    const dup = duplicateSheet(wb, 0)
    expect(dup.sheets[1]!.charts).toHaveLength(2)
    expect(dup.sheets[1]!.charts![0]!.id).not.toBe(dup.sheets[0]!.charts![0]!.id)
    expect(dup.sheets[1]!.charts![0]!.ooxmlSourcePath).toBe('xl/charts/chart9.xml')
    expect(dup.sheets[1]!.charts![0]!.unsupportedType).toBe('bar3DChart')

    // deleteChart removes chart
    wb = deleteChart(wb, 0, c2Id)
    expect(wb.sheets[0]!.charts).toHaveLength(1)
  })
})
