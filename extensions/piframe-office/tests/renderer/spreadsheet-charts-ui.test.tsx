// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SpreadsheetEditor } from '../../src/renderer/components/SpreadsheetEditor'
import type {
  SpreadsheetFileContentResult,
  SpreadsheetWorkbookData
} from '../../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushUi(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 15))
  })
}

function setInputValue(
  el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  value: string
): void {
  const proto =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  act(() => {
    if (setter) setter.call(el, value)
    else el.value = value
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

function makeSampleWorkbook(): SpreadsheetWorkbookData {
  return {
    activeSheetIndex: 0,
    sheets: [
      {
        name: 'Sales',
        cells: {
          A1: { value: 'Month', display: 'Month' },
          B1: { value: 'Revenue', display: 'Revenue' },
          C1: { value: 'Cost', display: 'Cost' },
          A2: { value: 'Jan', display: 'Jan' },
          B2: { value: 100, display: '100' },
          C2: { value: 60, display: '60' },
          A3: { value: 'Feb', display: 'Feb' },
          B3: { value: 150, display: '150' },
          C3: { value: 80, display: '80' },
          A4: { value: 'Mar', display: 'Mar' },
          B4: { value: 200, display: '200' },
          C4: { value: 110, display: '110' }
        },
        merges: [],
        colWidths: {},
        rowHeights: {},
        rowCount: 30,
        colCount: 15
      }
    ]
  }
}

describe('SpreadsheetEditor Embedded Charts UI (ChartDialog + Live SVG + Keyboard + Stacking)', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    host = document.createElement('div')
    host.style.width = '1100px'
    host.style.height = '700px'
    document.body.appendChild(host)
  })

  afterEach(() => {
    if (root) {
      act(() => root?.unmount())
      root = null
    }
    host.remove()
  })

  function renderEditor(
    workbook: SpreadsheetWorkbookData,
    onChange: (wb: SpreadsheetWorkbookData) => void = () => {},
    format: 'xlsx' | 'xls' = 'xlsx'
  ): void {
    const file: SpreadsheetFileContentResult = {
      kind: 'spreadsheet',
      path: `charts.${format}`,
      name: `charts.${format}`,
      format,
      hash: 'charts-hash',
      size: 100,
      mtimeMs: 1,
      warnings: [],
      workbook
    }
    root = createRoot(host)
    act(() => {
      root!.render(
        <SpreadsheetEditor
          file={file}
          onChange={onChange}
          onSaveNow={() => {}}
        />
      )
    })
  }

  it('inserts a chart via toolbar ChartDialog with live preview, updates live on cell edit, edits via Edit mode, deletes with Delete + Undo, and disables on .xls', async () => {
    const onChange = vi.fn()
    renderEditor(makeSampleWorkbook(), onChange)
    await flushUi()

    const chartBtn = host.querySelector('button[aria-label="Chart"]') as HTMLButtonElement | null
    expect(chartBtn).not.toBeNull()
    expect(chartBtn!.disabled).toBe(false)

    // 1. Click Chart button while on A1 -> opens Create Chart dialog pre-filled with A1:C4 and live preview
    act(() => {
      chartBtn!.click()
    })
    await flushUi()

    const dialog = document.querySelector('[role="dialog"]') as HTMLElement | null
    expect(dialog).not.toBeNull()
    expect(dialog!.textContent).toContain('Insert Chart')
    const rangeInput = dialog!.querySelector('input[aria-label="Data range"]') as HTMLInputElement | null
    expect(rangeInput?.value).toBe('A1:C4')
    expect(dialog!.querySelector('svg[role="img"]')).not.toBeNull()

    // Switch type to Line & set title
    const lineTypeBtn = Array.from(dialog!.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Line'
    ) as HTMLButtonElement | undefined
    expect(lineTypeBtn).toBeDefined()
    act(() => {
      lineTypeBtn!.click()
    })
    const titleInput = dialog!.querySelector('input[aria-label="Chart title"]') as HTMLInputElement | null
    expect(titleInput).not.toBeNull()
    setInputValue(titleInput!, 'Monthly Trend')
    await flushUi()

    // Submit Insert Chart
    const submitBtn = Array.from(dialog!.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Insert Chart'
    ) as HTMLButtonElement | undefined
    expect(submitBtn).toBeDefined()
    act(() => {
      submitBtn!.click()
    })
    await flushUi()

    // Chart card renders inside .sheet-cells-layer!
    const cellsLayer = host.querySelector('.sheet-cells-layer')
    const chartCard = cellsLayer?.querySelector('.sheet-chart-card') as HTMLElement | null
    expect(chartCard).not.toBeNull()
    expect(chartCard!.querySelector('svg[role="img"]')?.getAttribute('aria-label')).toBe('Monthly Trend')

    // 2. Live reactivity: edit cell B2 from 100 -> 500 -> SVG path updates live!
    const pathBefore = chartCard!.querySelector('path[data-series-line="0"]')?.getAttribute('d')
    const b2 = host.querySelector('[data-cell="B2"]') as HTMLElement
    act(() => {
      b2.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      b2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await flushUi()
    const cellEditor = host.querySelector('.sheet-cell-editor') as HTMLTextAreaElement
    setInputValue(cellEditor, '500')
    act(() => {
      cellEditor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    const pathAfter = host.querySelector('.sheet-chart-card path[data-series-line="0"]')?.getAttribute('d')
    expect(pathAfter).not.toBe(pathBefore)

    // 3. Select chart, click Edit, change title to "Renamed Chart", Save -> updates SVG, Undo reverts
    const cardNow = host.querySelector('.sheet-chart-card') as HTMLElement
    act(() => {
      cardNow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    })
    await flushUi()
    const editChartBtn = host.querySelector('button[aria-label="Edit chart"]') as HTMLButtonElement | null
    expect(editChartBtn).not.toBeNull()
    act(() => {
      editChartBtn!.click()
    })
    await flushUi()

    const editDialog = document.querySelector('[role="dialog"]') as HTMLElement | null
    expect(editDialog).not.toBeNull()
    expect(editDialog!.textContent).toContain('Edit Chart')
    const editTitle = editDialog!.querySelector('input[aria-label="Chart title"]') as HTMLInputElement
    setInputValue(editTitle, 'Renamed Chart')
    const saveBtn = Array.from(editDialog!.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Save'
    ) as HTMLButtonElement
    act(() => {
      saveBtn.click()
    })
    await flushUi()
    expect(host.querySelector('.sheet-chart-card svg[role="img"]')?.getAttribute('aria-label')).toBe('Renamed Chart')

    // 4. Delete selected chart via Delete key, then Undo restores it!
    const grid = host.querySelector('.sheet-grid-viewport') as HTMLElement
    act(() => {
      ;(host.querySelector('.sheet-chart-card') as HTMLElement).dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, button: 0 })
      )
    })
    await flushUi()
    act(() => {
      grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-chart-card')).toBeNull()

    const undoBtn = host.querySelector('button[aria-label="Undo"]') as HTMLButtonElement
    act(() => {
      undoBtn.click()
    })
    await flushUi()
    expect(host.querySelector('.sheet-chart-card')).not.toBeNull()

    // Escape deselects selected chart
    act(() => {
      ;(host.querySelector('.sheet-chart-card') as HTMLElement).dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, button: 0 })
      )
    })
    await flushUi()
    expect(host.querySelector('.sheet-chart-card.selected')).not.toBeNull()
    act(() => {
      grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-chart-card.selected')).toBeNull()

    // 5. Legacy .xls disables Chart button
    act(() => root?.unmount())
    root = null
    renderEditor(makeSampleWorkbook(), () => {}, 'xls')
    await flushUi()
    const xlsChartBtn = host.querySelector('button[aria-label="Chart"]') as HTMLButtonElement | null
    expect(xlsChartBtn?.disabled).toBe(true)
  })

  it('keeps .sheet-charts-layer at z-index: 3 inside .sheet-cells-layer (below frozen panes) with Bond/Panda tokens and 6-col Combo series grid (Review Fix #6)', () => {
    const css = readFileSync(
      path.resolve(__dirname, '../../src/renderer/components/spreadsheet-editor.css'),
      'utf8'
    )
    expect(css).toMatch(/\.sheet-charts-layer\s*\{[^}]*z-index:\s*3\b/)
    expect(css).toMatch(/\.sheet-chart-type-btn\s*\{[^}]*background-clip:\s*padding-box/)
    expect(css).toMatch(/\.sheet-chart-series-item\.combo\s*\{/)
  })

  it('overrides nameFormula when editing series name, clears stale selectedChartId on Undo, and includes meta.context on Ask about chart (Review Fixes #7, #10, #11)', async () => {
    const onAskAbout = vi.fn()
    const file: SpreadsheetFileContentResult = {
      kind: 'spreadsheet',
      path: 'charts-fixes.xlsx',
      name: 'charts-fixes.xlsx',
      format: 'xlsx',
      hash: 'charts-fix-hash',
      size: 100,
      mtimeMs: 1,
      warnings: [],
      workbook: makeSampleWorkbook()
    }
    root = createRoot(host)
    act(() => {
      root!.render(
        <SpreadsheetEditor
          file={file}
          onChange={() => {}}
          onSaveNow={() => {}}
          onAskAbout={onAskAbout}
        />
      )
    })
    await flushUi()

    // Insert a range-inferred chart (sets nameFormula = Sales!$B$1)
    act(() => {
      ;(host.querySelector('button[aria-label="Chart"]') as HTMLButtonElement).click()
    })
    await flushUi()
    act(() => {
      const btn = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
        (b) => b.textContent?.trim() === 'Insert Chart'
      ) as HTMLButtonElement
      btn.click()
    })
    await flushUi()

    // Select chart & click Ask -> must populate meta.context with chart ID and tool hints (#10)
    act(() => {
      ;(host.querySelector('.sheet-chart-card') as HTMLElement).dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, button: 0 })
      )
    })
    await flushUi()
    const askBtn = host.querySelector('button[aria-label="Ask about chart"]') as HTMLButtonElement
    expect(askBtn).not.toBeNull()
    act(() => {
      askBtn.click()
    })
    expect(onAskAbout).toHaveBeenCalledTimes(1)
    expect(onAskAbout.mock.calls[0]![0].meta?.context).toContain('chart-1')
    expect(onAskAbout.mock.calls[0]![0].meta?.context).toContain('excel_read')

    // Edit series 1 name (which had nameFormula) -> must clear nameFormula and render new custom name (#7)
    act(() => {
      ;(host.querySelector('button[aria-label="Edit chart"]') as HTMLButtonElement).click()
    })
    await flushUi()
    const serNameInput = document.querySelector('input[aria-label="Series 1 name"]') as HTMLInputElement
    expect(serNameInput).not.toBeNull()
    setInputValue(serNameInput, 'Custom Rev')
    act(() => {
      const saveBtn = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
        (b) => b.textContent?.trim() === 'Save'
      ) as HTMLButtonElement
      saveBtn.click()
    })
    await flushUi()
    expect(host.querySelector('.sheet-chart-card')?.textContent).toContain('Custom Rev')

    // Undo twice (reverts edit + reverts insert) while chart-1 was selected -> selectedChartId clears cleanly so toolbar Chart tooltip resets (#11)
    const undoBtn = host.querySelector('button[aria-label="Undo"]') as HTMLButtonElement
    act(() => {
      undoBtn.click()
    })
    await flushUi()
    act(() => {
      undoBtn.click()
    })
    await flushUi()
    expect(host.querySelector('.sheet-chart-card')).toBeNull()
    const chartToolbarBtn = host.querySelector('button[aria-label="Chart"]') as HTMLButtonElement
    expect(chartToolbarBtn.getAttribute('title') ?? chartToolbarBtn.getAttribute('data-tooltip') ?? '').not.toContain('Edit selected chart')
  })
})
