// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SpreadsheetEditor } from '../../src/renderer/components/SpreadsheetEditor'
import { recalculateWorkbook } from '../../src/core/spreadsheet/formulas'
import type {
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
    path: 'sheets/ergo.xlsx',
    name: 'ergo.xlsx',
    workbook: recalculateWorkbook(workbook),
    hash: 'hash-ergo-1',
    size: 1024,
    mtimeMs: Date.now(),
    warnings: []
  }
}

function clickCell(container: HTMLElement, row: number, col: number, opts?: MouseEventInit): HTMLElement {
  const cell = container.querySelector<HTMLElement>(
    `.sheet-cell[data-row="${row}"][data-col="${col}"]`
  )
  expect(cell).toBeTruthy()
  act(() => {
    cell!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, ...opts }))
    cell!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, ...opts }))
    cell!.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, ...opts }))
  })
  return cell!
}

describe('SpreadsheetEditor Task 3 — Fill Handle, Navigation, Resize/Auto-Fit & Multiline', () => {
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

  function renderEditor(workbook: SpreadsheetWorkbookData) {
    const onChange = vi.fn<(workbook: SpreadsheetWorkbookData) => void>()
    root = createRoot(host)
    act(() => {
      root!.render(
        <SpreadsheetEditor
          file={makeFile(workbook)}
          onChange={onChange}
          onSaveNow={vi.fn()}
        />
      )
    })
    return { onChange }
  }

  it('drags fill handle down for smart series, supports Alt copyOnly, double-click fills down, and renders once with frozen panes', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: {
            A1: { value: 1 },
            A2: { value: 2 },
            B1: { formula: '=A1*10' },
            C1: { value: 1 },
            C2: { value: 2 },
            C3: { value: 3 },
            C4: { value: 4 },
            D1: { formula: '=C1*5' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10,
          freezePane: { rows: 1, cols: 1 }
        }
      ]
    }
    const { onChange } = renderEditor(wb)
    await flushUi()

    // Select A1:A2
    clickCell(host, 0, 0)
    clickCell(host, 1, 0, { shiftKey: true })
    await flushUi()

    // Exactly one fill handle across all frozen-pane quadrants
    const handles = host.querySelectorAll<HTMLElement>('.sheet-fill-handle')
    expect(handles).toHaveLength(1)

    // Drag fill handle down to A4 (row 3, col 0)
    const targetCellA4 = host.querySelector<HTMLElement>('.sheet-cell[data-row="3"][data-col="0"]')!
    expect(targetCellA4).toBeTruthy()
    act(() => {
      handles[0]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    })
    act(() => {
      targetCellA4.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 60, clientY: 120 }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-fill-preview-rect')).toBeTruthy()
    act(() => {
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await flushUi()

    let latest = onChange.mock.calls.at(-1)?.[0]
    expect(latest?.sheets[0]!.cells.A3?.value).toBe(3)
    expect(latest?.sheets[0]!.cells.A4?.value).toBe(4)

    // Alt-drag A1:A2 down to A4 copies 1, 2 instead of extrapolating
    clickCell(host, 0, 0)
    clickCell(host, 1, 0, { shiftKey: true })
    await flushUi()
    const handle2 = host.querySelector<HTMLElement>('.sheet-fill-handle')!
    act(() => {
      handle2.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      targetCellA4.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, altKey: true }))
    })
    await flushUi()
    latest = onChange.mock.calls.at(-1)?.[0]
    expect(latest?.sheets[0]!.cells.A3?.value).toBe(1)
    expect(latest?.sheets[0]!.cells.A4?.value).toBe(2)

    // Double-click fill handle on D1 fills down alongside populated C1:C4
    clickCell(host, 0, 3)
    await flushUi()
    const handleD1 = host.querySelector<HTMLElement>('.sheet-fill-handle')!
    act(() => {
      handleD1.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await flushUi()
    latest = onChange.mock.calls.at(-1)?.[0]
    expect(latest?.sheets[0]!.cells.D2?.formula).toBe('=C2*5')
    expect(latest?.sheets[0]!.cells.D4?.formula).toBe('=C4*5')
    expect(latest?.sheets[0]!.cells.D4?.value).toBe(20)
  })

  it('supports Cmd+D, Cmd+R, Cmd+Arrow skipping hidden rows, Cmd+A smart region -> full sheet, Home/End/PageUp/PageDown', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: {
            A1: { value: 10 },
            B1: { value: 20 },
            A2: { value: 30 },
            B2: { value: 40 },
            // row 2 (A3) blank, row 3 (A4) hidden populated, row 4 (A5) visible populated
            A4: { value: 99 },
            A5: { value: 50 },
            E10: { value: 'far' }
          },
          hiddenRows: [3],
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 30,
          colCount: 10
        }
      ]
    }
    const { onChange } = renderEditor(wb)
    await flushUi()

    const viewport = host.querySelector<HTMLElement>('.sheet-grid-viewport')!
    const nameBox = () => host.querySelector<HTMLInputElement>('input[aria-label="Name Box"]')!.value

    // Select A1, Cmd+ArrowDown -> A2 (contiguous edge)
    clickCell(host, 0, 0)
    await flushUi()
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', metaKey: true, bubbles: true }))
    })
    await flushUi()
    expect(nameBox()).toBe('A2')

    // Cmd+ArrowDown from A2 skips blank A3 and hidden row 3 (A4) -> lands on A5
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', metaKey: true, bubbles: true }))
    })
    await flushUi()
    expect(nameBox()).toBe('A5')

    // Cmd+Home -> A1
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', metaKey: true, bubbles: true }))
    })
    await flushUi()
    expect(nameBox()).toBe('A1')

    // Cmd+Shift+ArrowRight -> A1:B1
    act(() => {
      viewport.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', metaKey: true, shiftKey: true, bubbles: true })
      )
    })
    await flushUi()
    expect(nameBox()).toBe('A1:B1')

    // Cmd+A first press -> smart region A1:B2; second press -> full sheet
    clickCell(host, 0, 0)
    await flushUi()
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true }))
    })
    await flushUi()
    expect(nameBox()).toBe('A1:B2')

    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true }))
    })
    await flushUi()
    expect(nameBox()).toMatch(/^A1:[A-Z]+\d+$/)
    expect(nameBox()).not.toBe('A1:B2')

    // Cmd+End -> E10
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', metaKey: true, bubbles: true }))
    })
    await flushUi()
    expect(nameBox()).toBe('E10')

    // Home -> A10
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    })
    await flushUi()
    expect(nameBox()).toBe('A10')

    // PageDown & PageUp
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }))
    })
    await flushUi()
    const afterPgDnRow = Number(nameBox().replace(/^A/, ''))
    expect(afterPgDnRow).toBeGreaterThan(10)

    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
    })
    await flushUi()
    expect(nameBox()).toBe('A10')

    // Cmd+D on C1:C2 (with C1=10? Use A1:A2 -> clear A2 first or test B2->B3 via Cmd+D on B2:B3)
    clickCell(host, 0, 1)
    clickCell(host, 1, 1, { shiftKey: true })
    await flushUi()
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', metaKey: true, bubbles: true }))
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)?.[0].sheets[0]!.cells.B2?.value).toBe(20)

    // Cmd+R on B1:C1 fills C1 from B1
    clickCell(host, 0, 1)
    clickCell(host, 0, 2, { shiftKey: true })
    await flushUi()
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', metaKey: true, bubbles: true }))
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)?.[0].sheets[0]!.cells.C1?.value).toBe(20)
  })

  it('supports row-height drag resize and double-click Auto-Fit for rows and columns', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: {
            A1: { value: 'Line 1\nLine 2\nLine 3' },
            B1: { value: 'A very long header value that requires extra column width' }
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

    const rowHandle = host.querySelector<HTMLElement>('.sheet-row-header[data-row-header="0"] .sheet-row-resize-handle')!
    expect(rowHandle).toBeTruthy()

    // Drag row 0 height down by 30px
    act(() => {
      rowHandle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientY: 100 }))
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientY: 130 }))
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientY: 130 }))
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)?.[0].sheets[0]!.rowHeights[0]).toBeGreaterThanOrEqual(50)

    // Double-click row resize handle -> autoFitRowHeights
    act(() => {
      rowHandle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)?.[0].sheets[0]!.rowHeights[0]).toBeGreaterThanOrEqual(54)

    // Double-click col B resize handle -> autoFitColumnWidths
    const colBHandle = host.querySelector<HTMLElement>('.sheet-col-header[data-col-header="1"] .sheet-col-resize-handle')!
    act(() => {
      colBHandle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)?.[0].sheets[0]!.colWidths[1]).toBeGreaterThan(200)
  })

  it('uses multiline textarea with Alt+Enter, enables wrap and expands row height on commit, and enforces Data Validation', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: {
            A1: { value: 'Hello' },
            B1: { value: 5 }
          },
          dataValidations: [
            {
              ranges: [{ startRow: 0, startCol: 1, endRow: 0, endCol: 1 }],
              type: 'whole',
              allowBlank: true,
              operator: 'between',
              formula1: '1',
              formula2: '10',
              errorStyle: 'stop',
              showErrorMessage: true,
              errorTitle: 'Invalid',
              error: 'Must be 1..10'
            }
          ],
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

    // Double-click A1 -> opens <textarea className="sheet-cell-editor">
    const cellA1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="0"]')!
    act(() => {
      cellA1.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await flushUi()

    const editor = host.querySelector<HTMLTextAreaElement>('textarea.sheet-cell-editor')!
    expect(editor).toBeTruthy()
    editor.setSelectionRange(5, 5)

    // Alt+Enter inserts newline without committing
    act(() => {
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector('textarea.sheet-cell-editor')).toBeTruthy()
    expect(editor.value).toBe('Hello\n')

    // Append second line and press Enter to commit
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      setter.call(editor, 'Hello\nWorld')
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flushUi()
    act(() => {
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()

    const latest = onChange.mock.calls.at(-1)?.[0]
    expect(latest?.sheets[0]!.cells.A1?.value).toBe('Hello\nWorld')
    expect(latest?.sheets[0]!.cells.A1?.style?.wrap).toBe(true)
    expect(latest?.sheets[0]!.rowHeights[0]).toBeGreaterThan(24)

    // Data Validation on B1 blocks multiline invalid string
    const cellB1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="1"]')!
    act(() => {
      cellB1.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await flushUi()
    const editorB1 = host.querySelector<HTMLTextAreaElement>('textarea.sheet-cell-editor')!
    act(() => {
      setter.call(editorB1, 'bad\nvalue')
      editorB1.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flushUi()
    act(() => {
      editorB1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()

    // Validation dialog shown & B1 unchanged
    expect(document.body.textContent).toContain('Must be 1..10')
    expect(onChange.mock.calls.at(-1)?.[0].sheets[0]!.cells.B1?.value).toBe(5)
  })
})
