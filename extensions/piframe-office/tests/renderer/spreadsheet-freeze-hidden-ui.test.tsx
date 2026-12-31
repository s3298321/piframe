// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SpreadsheetEditor } from '../../src/renderer/components/SpreadsheetEditor'
import type {
  ChatQuote,
  SpreadsheetFileContentResult,
  SpreadsheetWorkbookData
} from '../../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushUi(ms = 20): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

function makeFile(workbook: SpreadsheetWorkbookData): SpreadsheetFileContentResult {
  return {
    kind: 'spreadsheet',
    format: 'xlsx',
    path: 'sheets/freeze.xlsx',
    name: 'freeze.xlsx',
    workbook,
    hash: 'hash-fh-1',
    size: 1024,
    mtimeMs: Date.now(),
    warnings: []
  }
}

function clickCell(container: HTMLElement, row: number, col: number): HTMLElement {
  const cell = container.querySelector<HTMLElement>(
    `.sheet-cell[data-row="${row}"][data-col="${col}"]`
  )
  expect(cell).toBeTruthy()
  act(() => {
    cell!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  return cell!
}

describe('SpreadsheetEditor Freeze Panes & Hidden Columns/Rows UI', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    if (root) {
      act(() => {
        root!.unmount()
      })
      root = null
    }
    host.remove()
    document.body.innerHTML = ''
  })

  function renderEditor(
    workbook: SpreadsheetWorkbookData,
    options?: {
      onChange?: (workbook: SpreadsheetWorkbookData) => void
      onAskAbout?: (quote: ChatQuote) => void
    }
  ) {
    const onChange = options?.onChange ?? vi.fn<(workbook: SpreadsheetWorkbookData) => void>()
    root = createRoot(host)
    act(() => {
      root!.render(
        <SpreadsheetEditor
          file={makeFile(workbook)}
          onChange={onChange}
          onSaveNow={vi.fn()}
          onAskAbout={options?.onAskAbout}
        />
      )
    })
    return { onChange }
  }

  it('hides and unhides columns via header menu, steps focus off hidden col, adds gap indicator, and skips hidden col on ArrowRight', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Data',
          cells: {
            A1: { value: 'ColA', display: 'ColA' },
            B1: { value: 'ColB', display: 'ColB' },
            C1: { value: 'ColC', display: 'ColC' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10
        }
      ]
    }
    const { onChange } = renderEditor(wb)
    await flushUi()

    // Focus B1 first so hiding col B tests stepping focus onto a visible column (Review Focus #3)
    clickCell(host, 0, 1)
    await flushUi()

    const colBHeader = host.querySelector<HTMLElement>('.sheet-col-header[data-col-header="1"]')!
    expect(colBHeader).toBeTruthy()
    act(() => {
      colBHeader.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 80, clientY: 20 }))
    })
    await flushUi()

    const hideColBtn = [...host.querySelectorAll<HTMLButtonElement>('.sheet-context-menu button')].find(
      (b) => b.textContent?.trim() === 'Hide column'
    )!
    expect(hideColBtn).toBeTruthy()
    act(() => {
      hideColBtn.click()
    })
    await flushUi()

    // Col B header & cells removed; col A header has hidden-gap-right
    expect(host.querySelector('.sheet-col-header[data-col-header="1"]')).toBeNull()
    expect(host.querySelector('.sheet-cell[data-col="1"]')).toBeNull()
    expect(
      host.querySelector('.sheet-col-header[data-col-header="0"]')?.classList.contains('hidden-gap-right')
    ).toBe(true)

    // Focus stepped away from hidden col 1
    const nameBox = host.querySelector('input[aria-label="Name Box"]') as HTMLInputElement
    expect(nameBox.value).not.toContain('B')

    // Click A1 then ArrowRight -> lands directly on C1 (skips hidden col B)
    clickCell(host, 0, 0)
    await flushUi()
    const viewport = host.querySelector<HTMLElement>('.sheet-grid-viewport')!
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    await flushUi()
    expect((host.querySelector('input[aria-label="Name Box"]') as HTMLInputElement | null)?.value).toBe('C1')

    // Right-click col A header -> Unhide columns restores col B
    const colAHeader = host.querySelector<HTMLElement>('.sheet-col-header[data-col-header="0"]')!
    act(() => {
      colAHeader.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 50, clientY: 20 }))
    })
    await flushUi()
    const unhideBtn = [...host.querySelectorAll<HTMLButtonElement>('.sheet-context-menu button')].find(
      (b) => b.textContent?.trim() === 'Unhide columns'
    )!
    expect(unhideBtn).toBeTruthy()
    act(() => {
      unhideBtn.click()
    })
    await flushUi()
    expect(host.querySelector('.sheet-col-header[data-col-header="1"]')).toBeTruthy()

    // Undo re-hides col B
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!.click()
    })
    await flushUi()
    expect(host.querySelector('.sheet-col-header[data-col-header="1"]')).toBeNull()
    expect(onChange).toHaveBeenCalled()
  })

  it('hides and unhides rows via row header menu and omits hidden columns from Ask about selection', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Data',
          cells: {
            A1: { value: 'Name', display: 'Name' },
            B1: { value: 'Secret', display: 'Secret' },
            C1: { value: 'Total', display: 'Total' },
            A2: { value: 'Row2', display: 'Row2' },
            B2: { value: 'S2', display: 'S2' },
            C2: { value: '10', display: '10' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10,
          hiddenCols: [1]
        }
      ]
    }
    const onAskAbout = vi.fn()
    renderEditor(wb, { onAskAbout })
    await flushUi()

    // Right-click row 2 header (index 1) -> Hide row
    const row2Header = host.querySelector<HTMLElement>('.sheet-row-header[data-row-header="1"]')!
    act(() => {
      row2Header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 60 }))
    })
    await flushUi()
    const hideRowBtn = [...host.querySelectorAll<HTMLButtonElement>('.sheet-context-menu button')].find(
      (b) => b.textContent?.trim() === 'Hide row'
    )!
    expect(hideRowBtn).toBeTruthy()
    act(() => {
      hideRowBtn.click()
    })
    await flushUi()
    expect(host.querySelector('.sheet-row-header[data-row-header="1"]')).toBeNull()
    expect(
      host.querySelector('.sheet-row-header[data-row-header="0"]')?.classList.contains('hidden-gap-below')
    ).toBe(true)

    // Unhide row via row 1 header context menu
    const row1Header = host.querySelector<HTMLElement>('.sheet-row-header[data-row-header="0"]')!
    act(() => {
      row1Header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 30 }))
    })
    await flushUi()
    const unhideRowBtn = [...host.querySelectorAll<HTMLButtonElement>('.sheet-context-menu button')].find(
      (b) => b.textContent?.trim() === 'Unhide rows'
    )!
    expect(unhideRowBtn).toBeTruthy()
    act(() => {
      unhideRowBtn.click()
    })
    await flushUi()
    expect(host.querySelector('.sheet-row-header[data-row-header="1"]')).toBeTruthy()

    // Select A1:C1 (row 0, cols 0..2) and click Ask -> skips hidden col B ("Secret")
    clickCell(host, 0, 0)
    await flushUi()
    const cellC1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="2"]')!
    act(() => {
      cellC1.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))
    })
    await flushUi()
    const askBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Ask about selection"]')!
    act(() => {
      askBtn.click()
    })
    await flushUi()
    expect(onAskAbout).toHaveBeenCalledTimes(1)
    const quote = onAskAbout.mock.calls[0]![0] as ChatQuote
    expect(quote.text).toContain('Name')
    expect(quote.text).toContain('Total')
    expect(quote.text).not.toContain('Secret')

    // Keep readFileSync/path referenced cleanly for Task 5 CSS check
    expect(typeof readFileSync).toBe('function')
    expect(typeof path.resolve).toBe('function')
  })

  it('freezes top row, first col, active selection, unfreezes via toolbar Freeze menu, and renders 4 quadrants with zero duplicates', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sales',
          cells: {
            A1: { value: 'Region', display: 'Region' },
            B1: { value: 'Owner', display: 'Owner' },
            C1: { value: 'Q1', display: 'Q1' },
            A2: { value: 'North', display: 'North' },
            B2: { value: 'Alice', display: 'Alice' },
            C2: { value: 100, display: '100' },
            A3: { value: 'South', display: 'South' },
            B3: { value: 'Bob', display: 'Bob' },
            C3: { value: 200, display: '200' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 30,
          colCount: 10
        }
      ]
    }
    const onChange = vi.fn<(wb: SpreadsheetWorkbookData) => void>()
    renderEditor(wb, { onChange })
    await flushUi()

    const freezeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Freeze panes"]')!
    expect(freezeBtn).toBeTruthy()

    // Open Freeze menu: Unfreeze Panes starts disabled
    act(() => {
      freezeBtn.click()
    })
    await flushUi()
    const menu = host.querySelector('.sheet-freeze-menu')!
    expect(menu).toBeTruthy()
    const unfreezeInit = [...menu.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Unfreeze Panes')
    )!
    expect(unfreezeInit.disabled).toBe(true)

    // Click Freeze Top Row
    const freezeTopRow = [...menu.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Freeze Top Row')
    )!
    act(() => {
      freezeTopRow.click()
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.freezePane).toEqual({ rows: 1, cols: 0 })
    const topPane = host.querySelector('.sheet-frozen-rows-pane')!
    expect(topPane).toBeTruthy()
    expect(topPane.querySelector('.sheet-cell[data-row="0"][data-col="0"]')).toBeTruthy()
    expect(host.querySelector('.sheet-cells-layer .sheet-cell[data-row="0"][data-col="0"]')).toBeNull()

    // Select C3 (row 2, col 2) and click Freeze Panes -> 2 rows x 2 cols
    clickCell(host, 2, 2)
    await flushUi()
    act(() => {
      freezeBtn.click()
    })
    await flushUi()
    const freezeAtSel = [...host.querySelectorAll<HTMLButtonElement>('.sheet-freeze-menu button')].find(
      (b) => b.textContent?.includes('Freeze Panes') && !b.textContent?.includes('Unfreeze')
    )!
    act(() => {
      freezeAtSel.click()
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.freezePane).toEqual({ rows: 2, cols: 2 })

    // Verify all 4 quadrants hold their disjoint cells with zero duplicates
    const corner = host.querySelector('.sheet-frozen-corner-sticky')!
    const topRows = host.querySelector('.sheet-frozen-rows-pane')!
    const leftCols = host.querySelector('.sheet-frozen-cols-pane')!
    const body = host.querySelector('.sheet-cells-layer')!
    expect(corner.querySelector('.sheet-cell[data-row="0"][data-col="0"]')).toBeTruthy()
    expect(corner.querySelector('.sheet-cell[data-row="1"][data-col="1"]')).toBeTruthy()
    expect(topRows.querySelector('.sheet-cell[data-row="0"][data-col="2"]')).toBeTruthy()
    expect(leftCols.querySelector('.sheet-cell[data-row="2"][data-col="0"]')).toBeTruthy()
    expect(body.querySelector('.sheet-cell[data-row="2"][data-col="2"]')).toBeTruthy()

    const renderedAddresses = [...host.querySelectorAll<HTMLElement>('.sheet-cell')].map(
      (el) => el.dataset.cell
    )
    expect(new Set(renderedAddresses).size).toBe(renderedAddresses.length)

    // Unfreeze Panes removes frozen layers; Undo restores them
    act(() => {
      freezeBtn.click()
    })
    await flushUi()
    const unfreezeBtn = [...host.querySelectorAll<HTMLButtonElement>('.sheet-freeze-menu button')].find(
      (b) => b.textContent?.includes('Unfreeze Panes')
    )!
    expect(unfreezeBtn.disabled).toBe(false)
    act(() => {
      unfreezeBtn.click()
    })
    await flushUi()
    expect(host.querySelector('.sheet-frozen-rows-pane')).toBeNull()
    expect(host.querySelector('.sheet-frozen-corner-sticky')).toBeNull()

    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!.click()
    })
    await flushUi()
    expect(host.querySelector('.sheet-frozen-corner-sticky')).toBeTruthy()
  })

  it('renders active cell rect, inline editor, AutoFilter trigger, and Data Validation trigger inside the frozen pane quadrant and uses valid CSS tokens', async () => {
    const css = readFileSync(
      path.resolve(__dirname, '../../src/renderer/components/spreadsheet-editor.css'),
      'utf8'
    )
    expect(css).not.toContain('--bg-elevated')
    expect(css).not.toContain('--surface')
    expect(css).not.toContain('var(--text)')

    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Tasks',
          cells: {
            A1: { value: 'Status', display: 'Status' },
            B1: { value: 'Owner', display: 'Owner' },
            A2: { value: 'Open', display: 'Open' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 30,
          colCount: 10,
          freezePane: { rows: 1, cols: 0 },
          autoFilter: {
            range: { startRow: 0, startCol: 0, endRow: 10, endCol: 1 },
            columns: {}
          },
          dataValidations: [
            {
              ranges: [{ startRow: 0, startCol: 0, endRow: 10, endCol: 0 }],
              type: 'list',
              formula1: '"Open,Closed"',
              allowBlank: true,
              showDropDown: true
            }
          ]
        }
      ]
    }
    renderEditor(wb)
    await flushUi()

    // Review Focus #5: click A1 inside frozen row 1 -> active ring, AutoFilter, DV chevron, and inline editor all live in .sheet-frozen-rows-pane
    const topPane = host.querySelector('.sheet-frozen-rows-pane')!
    expect(topPane).toBeTruthy()
    clickCell(host, 0, 0)
    await flushUi()

    expect(topPane.querySelector('.sheet-active-cell-rect')).toBeTruthy()
    expect(host.querySelector('.sheet-cells-layer .sheet-active-cell-rect')).toBeNull()
    expect(topPane.querySelector('.sheet-filter-trigger')).toBeTruthy()
    expect(topPane.querySelector('button[aria-label="Open dropdown list"]')).toBeTruthy()

    // Double-click A1 -> inline editor renders inside .sheet-frozen-rows-pane
    const a1Cell = topPane.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="0"]')!
    act(() => {
      a1Cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await flushUi()
    expect(topPane.querySelector('.sheet-cell-editor')).toBeTruthy()
    expect(host.querySelector('.sheet-cells-layer .sheet-cell-editor')).toBeNull()
  })

  it('preserves multi-column and multi-row header selection on right-click to hide multiple columns/rows', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Multi',
          cells: {
            A1: { value: 'A' },
            B1: { value: 'B' },
            C1: { value: 'C' },
            D1: { value: 'D' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10
        }
      ]
    }
    const onChange = vi.fn<(wb: SpreadsheetWorkbookData) => void>()
    renderEditor(wb, { onChange })
    await flushUi()

    // Shift-select columns B..C, then right-click column C header
    const colB = host.querySelector<HTMLElement>('.sheet-col-header[data-col-header="1"]')!
    const colC = host.querySelector<HTMLElement>('.sheet-col-header[data-col-header="2"]')!
    act(() => {
      colB.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flushUi()
    act(() => {
      colC.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))
    })
    await flushUi()
    act(() => {
      colC.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 120, clientY: 20 }))
    })
    await flushUi()
    const hideColsBtn = [...host.querySelectorAll<HTMLButtonElement>('.sheet-context-menu button')].find(
      (b) => b.textContent?.trim() === 'Hide columns'
    )
    expect(hideColsBtn).toBeTruthy()
    act(() => {
      hideColsBtn!.click()
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.hiddenCols).toEqual([1, 2])

    // Shift-select rows 2..3 (indices 1..2), then right-click row 3 header
    const row2 = host.querySelector<HTMLElement>('.sheet-row-header[data-row-header="1"]')!
    const row3 = host.querySelector<HTMLElement>('.sheet-row-header[data-row-header="2"]')!
    act(() => {
      row2.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flushUi()
    act(() => {
      row3.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))
    })
    await flushUi()
    act(() => {
      row3.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 80 }))
    })
    await flushUi()
    const hideRowsBtn = [...host.querySelectorAll<HTMLButtonElement>('.sheet-context-menu button')].find(
      (b) => b.textContent?.trim() === 'Hide rows'
    )
    expect(hideRowsBtn).toBeTruthy()
    act(() => {
      hideRowsBtn!.click()
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.hiddenRows).toEqual([1, 2])
  })

  it('keeps active cell rect visible when all frozen rows are hidden, layers DV prompt above frozen panes, navigates past grown totalCols, and uses overlay freeze dividers & composable header shadows', async () => {
    // Findings #3 & #7: CSS uses ::after freeze dividers above opaque cells and composable custom-property header shadows
    const css = readFileSync(
      path.resolve(__dirname, '../../src/renderer/components/spreadsheet-editor.css'),
      'utf8'
    )
    expect(css).toContain('.sheet-frozen-rows-pane::after')
    expect(css).toContain('.sheet-frozen-cols-pane::after')
    expect(css).toContain('.sheet-frozen-corner-sticky::before')
    expect(css).toContain('.sheet-frozen-corner-sticky::after')
    expect(css).toContain('--hdr-sel-shadow')
    expect(css).toContain('--hdr-gap-start-shadow')
    expect(css).toContain('--hdr-gap-end-shadow')

    // Finding #4: freezePane { rows: 1, cols: 0 } with hiddenRows: [0] (frozenHeight === 0) must still render active cell rect
    const hiddenFrozenWb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'HiddenFrozen',
          cells: { A1: { value: 'HiddenHeader' }, A2: { value: 'Row2' } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 10,
          colCount: 10,
          freezePane: { rows: 1, cols: 0 },
          hiddenRows: [0]
        }
      ]
    }
    renderEditor(hiddenFrozenWb)
    await flushUi()
    expect(host.querySelector('.sheet-frozen-rows-pane')).toBeNull()
    expect(host.querySelector('.sheet-active-cell-rect')).toBeTruthy()
    act(() => {
      root?.unmount()
    })
    root = null

    // Finding #5: DV prompt renders in top-level .sheet-dv-prompt-layer above frozen panes and clears frozenWidth horizontally
    const dvFrozenWb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'DvFrozen',
          cells: {
            A1: { value: 'ID' },
            B1: { value: 'Val' },
            B2: { value: 10 }
          },
          merges: [],
          colWidths: { 0: 120, 1: 120 },
          rowHeights: {},
          rowCount: 30,
          colCount: 26,
          freezePane: { rows: 1, cols: 1 },
          dataValidations: [
            {
              ranges: [{ startRow: 1, startCol: 1, endRow: 1, endCol: 1 }],
              type: 'whole',
              operator: 'between',
              formula1: '1',
              formula2: '100',
              allowBlank: true,
              showInputMessage: true,
              promptTitle: 'Enter value',
              prompt: '1 to 100'
            }
          ]
        }
      ]
    }
    renderEditor(dvFrozenWb)
    await flushUi()
    clickCell(host, 1, 1)
    await flushUi()
    const promptLayer = host.querySelector('.sheet-dv-prompt-layer')
    expect(promptLayer).toBeTruthy()
    expect(promptLayer!.querySelector('.sheet-dv-prompt')).toBeTruthy()
    expect(host.querySelector('.sheet-cells-layer .sheet-dv-prompt')).toBeNull()

    // Scroll horizontally past B2's left (120px): prompt minLeft must clear scrollLeft + frozenWidth (200 + 120 + 4 = 324)
    const viewport = host.querySelector<HTMLElement>('.sheet-grid-viewport')!
    Object.defineProperty(viewport, 'clientWidth', { value: 800, configurable: true })
    Object.defineProperty(viewport, 'clientHeight', { value: 500, configurable: true })
    viewport.scrollLeft = 200
    act(() => {
      viewport.dispatchEvent(new Event('scroll'))
    })
    await flushUi()
    const promptEl = host.querySelector<HTMLElement>('.sheet-dv-prompt')!
    expect(Number.parseFloat(promptEl.style.left)).toBeGreaterThanOrEqual(324)
    act(() => {
      root?.unmount()
    })
    root = null

    // Finding #6: handleGridKeyDown must track updated totalCols after inserting a column past 26 cols
    const growWb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Grow',
          cells: { A1: { value: 'Start' }, Z1: { value: 'Col26' } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 10,
          colCount: 26
        }
      ]
    }
    renderEditor(growWb)
    await flushUi()
    // Right-click col A header and insert column -> totalCols grows from 26 to 27
    const colA = host.querySelector<HTMLElement>('.sheet-col-header[data-col-header="0"]')!
    act(() => {
      colA.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 60, clientY: 16 }))
    })
    await flushUi()
    const insertColBtn = [
      ...host.querySelectorAll<HTMLButtonElement>('.sheet-context-menu button')
    ].find((b) => b.textContent?.includes('Insert column'))!
    act(() => {
      insertColBtn.click()
    })
    await flushUi()
    // Navigate to col 25 (Z1) then press ArrowRight -> should reach col 26 (AA1)
    const vp = host.querySelector<HTMLElement>('.sheet-grid-viewport')!
    for (let i = 0; i < 26; i++) {
      act(() => {
        vp.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      })
    }
    await flushUi()
    expect((host.querySelector('input[aria-label="Name Box"]') as HTMLInputElement | null)?.value).toBe('AA1')
  })
})
