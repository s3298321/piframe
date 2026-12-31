// @vitest-environment jsdom
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpreadsheetChart, SpreadsheetWorkbookData } from '@shared/types'
import { MIN_CHART_HEIGHT, MIN_CHART_WIDTH, type ResolvedChartData } from '../../src/core/spreadsheet'
import { ChartOverlay } from '../../src/renderer/components/ChartOverlay'
import { ChartSvg } from '../../src/renderer/components/ChartSvg'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeAnchor() {
  return {
    fromCol: 1,
    fromRow: 1,
    fromColOffPx: 0,
    fromRowOffPx: 0,
    toCol: 5,
    toRow: 11,
    toColOffPx: 0,
    toRowOffPx: 0
  }
}

describe('ChartSvg & ChartOverlay (Review Focus #5)', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    if (root) {
      act(() => root?.unmount())
      root = null
    }
    host.remove()
  })

  it('renders Column (clustered/stacked/100%/negative), Bar, Line (null gap + markers), Area, Pie (incl. 100% single slice), Doughnut, Scatter, Combo, hover tooltip, and empty/error/unsupported states', () => {
    root = createRoot(host)

    // 1. Clustered column with negative value + hover tooltip
    const colChart: SpreadsheetChart = {
      id: 'c1',
      type: 'column',
      grouping: 'clustered',
      title: 'Profit & Loss',
      anchor: makeAnchor(),
      series: [],
      legendPosition: 'bottom',
      showGridlines: true,
      showDataLabels: true
    }
    const colData: ResolvedChartData = {
      categories: ['Q1', 'Q2', 'Q3'],
      series: [
        { id: 's1', name: 'Profit', color: '#2563EB', chartType: 'column', smooth: false, showMarkers: false, values: [120, -40, 200] },
        { id: 's2', name: 'Target', color: '#EA580C', chartType: 'column', smooth: false, showMarkers: false, values: [100, 50, 150] }
      ],
      hasNumericData: true
    }
    act(() => {
      root!.render(<ChartSvg chart={colChart} data={colData} width={440} height={280} theme="light" interactive />)
    })
    expect(host.querySelector('svg[role="img"]')).not.toBeNull()
    const bars = host.querySelectorAll('rect[data-series-index]')
    expect(bars.length).toBe(6)

    // Hover a bar -> shows tooltip with series name, category & value; leave hides it
    act(() => {
      bars[0]!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    const tooltip = host.querySelector('.sheet-chart-tooltip')
    expect(tooltip).not.toBeNull()
    expect(tooltip!.textContent).toContain('Profit')
    expect(tooltip!.textContent).toContain('Q1')
    expect(tooltip!.textContent).toContain('120')
    act(() => {
      bars[0]!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    })
    expect(host.querySelector('.sheet-chart-tooltip')).toBeNull()

    // 2. 100% stacked Bar chart shows 0%..100% axis ticks
    act(() => {
      root!.render(
        <ChartSvg
          chart={{ ...colChart, type: 'bar', grouping: 'percentStacked' }}
          data={{
            ...colData,
            series: [
              { ...colData.series[0]!, chartType: 'bar', values: [30, 50, 20] },
              { ...colData.series[1]!, chartType: 'bar', values: [70, 50, 80] }
            ]
          }}
          width={440}
          height={280}
          theme="dark"
        />
      )
    })
    expect(host.textContent).toContain('100%')
    expect(host.querySelectorAll('rect[data-series-index]').length).toBe(6)

    // 3. Line chart with null gap splits into 2 path segments (`M ... M ...`) + renders markers
    const lineData: ResolvedChartData = {
      categories: ['A', 'B', 'C', 'D'],
      series: [
        { id: 's1', name: 'Trend', color: '#16A34A', chartType: 'line', smooth: false, showMarkers: true, values: [10, null, 30, 40] }
      ],
      hasNumericData: true
    }
    act(() => {
      root!.render(
        <ChartSvg chart={{ ...colChart, type: 'line', grouping: 'standard' }} data={lineData} width={440} height={280} theme="light" />
      )
    })
    const linePath = host.querySelector('path[data-series-line="0"]')
    expect(linePath).not.toBeNull()
    expect(host.querySelectorAll('circle[data-series-index="0"]').length).toBe(3)

    // 4. Area chart
    act(() => {
      root!.render(
        <ChartSvg
          chart={{ ...colChart, type: 'area', grouping: 'stacked' }}
          data={{
            categories: ['A', 'B', 'C'],
            series: [{ ...lineData.series[0]!, chartType: 'area', values: [10, 20, 30] }],
            hasNumericData: true
          }}
          width={440}
          height={280}
          theme="dark"
        />
      )
    })
    expect(host.querySelector('path[data-series-area="0"]')).not.toBeNull()

    // 5. Single-slice 100% Pie renders full <circle> (no degenerate arc) & Doughnut renders ring
    act(() => {
      root!.render(
        <ChartSvg
          chart={{ ...colChart, type: 'pie' }}
          data={{
            categories: ['Only'],
            series: [{ id: 's1', name: 'Mix', color: '#2563EB', chartType: 'pie', smooth: false, showMarkers: false, values: [100] }],
            hasNumericData: true
          }}
          width={360}
          height={260}
          theme="light"
        />
      )
    })
    expect(host.querySelector('circle[data-pie-slice="0"]')).not.toBeNull()

    act(() => {
      root!.render(
        <ChartSvg
          chart={{ ...colChart, type: 'doughnut' }}
          data={{
            categories: ['A', 'B'],
            series: [{ id: 's1', name: 'Mix', color: '#2563EB', chartType: 'doughnut', smooth: false, showMarkers: false, values: [40, 60] }],
            hasNumericData: true
          }}
          width={360}
          height={260}
          theme="light"
        />
      )
    })
    expect(host.querySelectorAll('path[data-pie-slice]').length).toBe(2)

    // 6. Scatter XY chart renders <circle> points
    act(() => {
      root!.render(
        <ChartSvg
          chart={{ ...colChart, type: 'scatter' }}
          data={{
            categories: [],
            series: [{ id: 's1', name: 'XY', color: '#9333EA', chartType: 'scatter', smooth: false, showMarkers: true, xValues: [1, 2, 5], values: [10, 25, 40] }],
            hasNumericData: true
          }}
          width={400}
          height={260}
          theme="dark"
        />
      )
    })
    expect(host.querySelectorAll('circle[data-series-index="0"]').length).toBe(3)

    // 7. Combo chart renders BOTH column bars AND line path
    act(() => {
      root!.render(
        <ChartSvg
          chart={{ ...colChart, type: 'combo' }}
          data={{
            categories: ['Jan', 'Feb'],
            series: [
              { id: 's1', name: 'Rev', color: '#2563EB', chartType: 'column', smooth: false, showMarkers: false, values: [100, 140] },
              { id: 's2', name: 'Margin', color: '#EA580C', chartType: 'line', smooth: false, showMarkers: true, values: [20, 35] }
            ],
            hasNumericData: true
          }}
          width={420}
          height={260}
          theme="light"
        />
      )
    })
    expect(host.querySelectorAll('rect[data-series-index="0"]').length).toBe(2)
    expect(host.querySelector('path[data-series-line="1"]')).not.toBeNull()

    // 8. Empty, Broken Ref, and Unsupported placeholders
    act(() => {
      root!.render(
        <ChartSvg chart={colChart} data={{ categories: [], series: [], hasNumericData: false }} width={360} height={220} theme="dark" />
      )
    })
    expect(host.textContent).toContain('No numeric data in range')

    act(() => {
      root!.render(
        <ChartSvg chart={colChart} data={{ categories: [], series: [], hasNumericData: false, hasFormulaError: true }} width={360} height={220} theme="dark" />
      )
    })
    expect(host.textContent).toContain('Invalid chart data reference')

    act(() => {
      root!.render(
        <ChartSvg chart={{ ...colChart, unsupportedType: 'bar3DChart' }} data={{ categories: [], series: [], hasNumericData: false }} width={360} height={220} theme="dark" />
      )
    })
    expect(host.textContent).toContain('Unsupported chart type: bar3DChart')
  })

  it('selects chart, drags to move, resizes with MIN_CHART_WIDTH/HEIGHT clamping, and guards [inert] in ChartOverlay', () => {
    const chart: SpreadsheetChart = {
      id: 'chart-1',
      type: 'column',
      title: 'Sales',
      anchor: makeAnchor(), // fromCol=1 (100px), fromRow=1 (26px) -> toCol=5 (500px), toRow=11 (286px) => 400x260
      series: [{ id: 's1', name: 'Val', valuesFormula: 'Sheet1!$A$1:$A$2' }]
    }
    const wb: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'Sheet1',
          rowCount: 20,
          colCount: 12,
          cells: { A1: { value: 10 }, A2: { value: 20 } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          charts: [chart]
        }
      ]
    }
    const colOffsets = Array.from({ length: 13 }, (_, i) => i * 100)
    const rowOffsets = Array.from({ length: 21 }, (_, i) => i * 26)
    const editorRootRef = createRef<HTMLDivElement>()
    const onSelectChart = vi.fn()
    const onEditChart = vi.fn()
    const onDeleteChart = vi.fn()
    const onMoveResizeChart = vi.fn()

    root = createRoot(host)
    const renderOverlay = (selectedChartId: string | null) => {
      act(() => {
        root!.render(
          <div ref={editorRootRef}>
            <ChartOverlay
              workbook={wb}
              sheetIndex={0}
              charts={[chart]}
              colOffsets={colOffsets}
              rowOffsets={rowOffsets}
              defaultColWidth={100}
              defaultRowHeight={26}
              theme="dark"
              selectedChartId={selectedChartId}
              editorRootRef={editorRootRef}
              onSelectChart={onSelectChart}
              onEditChart={onEditChart}
              onDeleteChart={onDeleteChart}
              onMoveResizeChart={onMoveResizeChart}
            />
          </div>
        )
      })
    }

    renderOverlay(null)
    const card = host.querySelector('.sheet-chart-card') as HTMLElement
    expect(card).not.toBeNull()
    act(() => {
      card.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 150, clientY: 80 }))
    })
    expect(onSelectChart).toHaveBeenCalledWith('chart-1')

    // Re-render selected -> 8 handles + Edit/Delete buttons appear
    renderOverlay('chart-1')
    expect(host.querySelectorAll('.sheet-chart-handle').length).toBe(8)

    // Drag to move (+100px right, +52px down)
    act(() => {
      card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 150, clientY: 80 }))
    })
    act(() => {
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 250, clientY: 132 }))
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 250, clientY: 132 }))
    })
    expect(onMoveResizeChart).toHaveBeenCalledTimes(1)
    const movedAnchor = onMoveResizeChart.mock.calls[0]![1]
    expect(movedAnchor.fromCol).toBe(2)
    expect(movedAnchor.fromRow).toBe(3)

    // Drag SE resize handle way inward -> clamped to MIN_CHART_WIDTH x MIN_CHART_HEIGHT
    const seHandle = host.querySelector('.sheet-chart-handle[data-handle="se"]') as HTMLElement
    expect(seHandle).not.toBeNull()
    act(() => {
      seHandle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 500, clientY: 286 }))
    })
    act(() => {
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 150, clientY: 60 }))
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 150, clientY: 60 }))
    })
    expect(onMoveResizeChart).toHaveBeenCalledTimes(2)
    const resizedAnchor = onMoveResizeChart.mock.calls[1]![1]
    const widthPx =
      colOffsets[resizedAnchor.toCol]! + resizedAnchor.toColOffPx - (colOffsets[resizedAnchor.fromCol]! + resizedAnchor.fromColOffPx)
    const heightPx =
      rowOffsets[resizedAnchor.toRow]! + resizedAnchor.toRowOffPx - (rowOffsets[resizedAnchor.fromRow]! + resizedAnchor.fromRowOffPx)
    expect(widthPx).toBe(MIN_CHART_WIDTH)
    expect(heightPx).toBe(MIN_CHART_HEIGHT)

    // [inert] guard blocks window drag moves/commits AND releases stuck dragging class on pointerup while inert (Review Fix #12)
    act(() => {
      card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 150, clientY: 80 }))
    })
    host.setAttribute('inert', '')
    act(() => {
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 350, clientY: 200 }))
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 350, clientY: 200 }))
    })
    host.removeAttribute('inert')
    expect(onMoveResizeChart).toHaveBeenCalledTimes(2)
    expect(card.className).not.toContain('dragging')

    // Review Fix #5: pointerdown on card body does NOT call preventDefault (so browser dblclick isn't suppressed)
    const pdEvent = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 150, clientY: 80 })
    act(() => {
      card.dispatchEvent(pdEvent)
    })
    expect(pdEvent.defaultPrevented).toBe(false)
    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 150, clientY: 80 }))
    })
  })

  it('skips null X points in Scatter and renders swapped axis titles on horizontal bar charts (Review Fixes #8 & #9)', () => {
    root = createRoot(host)
    // #8: Scatter with explicit null X value must NOT fabricate X = i + 1
    const scatterChart: SpreadsheetChart = {
      id: 'sc-null',
      type: 'scatter',
      anchor: makeAnchor(),
      series: []
    }
    act(() => {
      root!.render(
        <ChartSvg
          chart={scatterChart}
          data={{
            categories: [],
            series: [
              {
                id: 's1',
                name: 'XY',
                color: '#2563EB',
                chartType: 'scatter',
                smooth: false,
                showMarkers: true,
                xValues: [1, null, 5],
                values: [10, 20, 30]
              }
            ],
            hasNumericData: true
          }}
          width={400}
          height={260}
          theme="light"
        />
      )
    })
    expect(host.querySelectorAll('circle[data-series-index="0"]').length).toBe(2)

    // #9: Horizontal bar chart puts xAxisTitle (category axis) on left (rotated) and yAxisTitle (value axis) on bottom!
    const barChart: SpreadsheetChart = {
      id: 'bar-ax',
      type: 'bar',
      anchor: makeAnchor(),
      series: [],
      xAxisTitle: 'Category Axis',
      yAxisTitle: 'Value Axis'
    }
    act(() => {
      root!.render(
        <ChartSvg
          chart={barChart}
          data={{
            categories: ['A', 'B'],
            series: [{ id: 's1', name: 'V', color: '#2563EB', chartType: 'bar', smooth: false, showMarkers: false, values: [10, 20] }],
            hasNumericData: true
          }}
          width={420}
          height={260}
          theme="light"
        />
      )
    })
    const texts = Array.from(host.querySelectorAll('text'))
    const catTitle = texts.find((t) => t.textContent === 'Category Axis')
    const valTitle = texts.find((t) => t.textContent === 'Value Axis')
    expect(catTitle?.getAttribute('transform')).toContain('rotate(-90')
    expect(valTitle?.getAttribute('transform')).toBeNull()
  })
})
