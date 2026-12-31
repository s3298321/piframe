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
    path: 'sheets/formula-ergo.xlsx',
    name: 'formula-ergo.xlsx',
    workbook: recalculateWorkbook(workbook),
    hash: 'hash-formula-1',
    size: 1024,
    mtimeMs: Date.now(),
    warnings: []
  }
}

function setTextareaValue(el: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.setSelectionRange(value.length, value.length)
}

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.setSelectionRange(value.length, value.length)
}

describe('SpreadsheetEditor Task 4 — Formula Point-and-Click, Cross-Sheet Picking, Highlights & F4', () => {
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

  it('inserts and drags cell/range references while editing a formula, clears pickSpan on typing +, and evaluates on Enter', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: {
            A1: { value: 10 },
            A2: { value: 20 },
            A3: { value: 30 },
            B1: { value: 5 }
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

    // Start editing C1 with "=SUM("
    const cellC1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="2"]')!
    act(() => {
      cellC1.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await flushUi()

    const editor = host.querySelector<HTMLTextAreaElement>('textarea.sheet-cell-editor')!
    expect(editor).toBeTruthy()
    act(() => {
      setTextareaValue(editor, '=SUM(')
    })
    await flushUi()

    // Mousedown on A1 and drag over A3 -> inserts A1:A3 without committing
    const cellA1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="0"]')!
    const cellA3 = host.querySelector<HTMLElement>('.sheet-cell[data-row="2"][data-col="0"]')!
    act(() => {
      cellA1.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, buttons: 1 }))
    })
    await flushUi()
    expect(host.querySelector<HTMLTextAreaElement>('textarea.sheet-cell-editor')?.value).toBe('=SUM(A1')

    act(() => {
      cellA3.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, buttons: 1 }))
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector<HTMLTextAreaElement>('textarea.sheet-cell-editor')?.value).toBe('=SUM(A1:A3')

    // Type ")+" (clears pickSpan), then click B1 -> appends B1 instead of replacing A1:A3
    const editorAfter = host.querySelector<HTMLTextAreaElement>('textarea.sheet-cell-editor')!
    act(() => {
      setTextareaValue(editorAfter, '=SUM(A1:A3)+')
    })
    await flushUi()

    const cellB1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="1"]')!
    act(() => {
      cellB1.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, buttons: 1 }))
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector<HTMLTextAreaElement>('textarea.sheet-cell-editor')?.value).toBe('=SUM(A1:A3)+B1')

    // Commit on Enter
    act(() => {
      editorAfter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()

    const latest = onChange.mock.calls.at(-1)?.[0]
    expect(latest?.sheets[0]!.cells.C1?.formula).toBe('=SUM(A1:A3)+B1')
    expect(latest?.sheets[0]!.cells.C1?.value).toBe(65)
  })

  it('supports cross-sheet formula picking, Escape restoration, and unqualified ref when returning to origin sheet', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: { B2: { value: 7 } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10
        },
        {
          name: 'Sheet2',
          cells: { B2: { value: 42 } },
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

    // Start editing A1 on Sheet1 via formula bar with "="
    const formulaInput = host.querySelector<HTMLInputElement>('input[aria-label="Formula bar"]')!
    act(() => {
      formulaInput.focus()
      setInputValue(formulaInput, '=')
    })
    await flushUi()

    // Click Sheet2 tab while editing formula -> switches view to Sheet2 without committing
    const sheet2Tab = host.querySelector<HTMLButtonElement>('.sheet-tab[data-sheet-index="1"]')!
    act(() => {
      sheet2Tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      sheet2Tab.click()
    })
    await flushUi()
    expect(sheet2Tab.getAttribute('aria-selected')).toBe('true')

    // Click B2 on Sheet2 -> inserts Sheet2!B2
    const sheet2B2 = host.querySelector<HTMLElement>('.sheet-cell[data-row="1"][data-col="1"]')!
    act(() => {
      sheet2B2.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, buttons: 1 }))
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await flushUi()
    expect(formulaInput.value).toBe('=Sheet2!B2')

    // Commit on Enter -> switches back to Sheet1 and writes =Sheet2!B2 into Sheet1!A1
    act(() => {
      formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    const sheet1Tab = host.querySelector<HTMLButtonElement>('.sheet-tab[data-sheet-index="0"]')!
    expect(sheet1Tab.getAttribute('aria-selected')).toBe('true')
    const latest = onChange.mock.calls.at(-1)?.[0]
    expect(latest?.sheets[0]!.cells.A1?.formula).toBe('=Sheet2!B2')
    expect(latest?.sheets[0]!.cells.A1?.value).toBe(42)

    // Now test Escape during cross-sheet pick -> restores Sheet1 without modifying A2
    const cellA2 = host.querySelector<HTMLElement>('.sheet-cell[data-row="1"][data-col="0"]')!
    act(() => {
      cellA2.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      cellA2.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
      formulaInput.focus()
      setInputValue(formulaInput, '=')
    })
    await flushUi()
    act(() => {
      sheet2Tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      sheet2Tab.click()
    })
    await flushUi()
    expect(sheet2Tab.getAttribute('aria-selected')).toBe('true')
    act(() => {
      formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flushUi()
    expect(sheet1Tab.getAttribute('aria-selected')).toBe('true')
    expect(onChange.mock.calls.at(-1)?.[0].sheets[0]!.cells.A2).toBeUndefined()

    // Now test switching to Sheet2 and back to Sheet1 -> clicking B2 inserts unqualified "B2"
    act(() => {
      formulaInput.focus()
      setInputValue(formulaInput, '=')
    })
    await flushUi()
    act(() => {
      sheet2Tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      sheet2Tab.click()
    })
    await flushUi()
    act(() => {
      sheet1Tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      sheet1Tab.click()
    })
    await flushUi()
    const sheet1B2 = host.querySelector<HTMLElement>('.sheet-cell[data-row="1"][data-col="1"]')!
    act(() => {
      sheet1B2.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, buttons: 1 }))
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await flushUi()
    expect(formulaInput.value).toBe('=B2')
  })

  it('preserves mid-formula caret position when switching sheets during cross-sheet picking', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: {},
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10
        },
        {
          name: 'Sheet2',
          cells: { B2: { value: 15 } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10
        }
      ]
    }
    renderEditor(wb)
    await flushUi()

    // Edit A1 inline with "=SUM()" and caret at index 5 (between parens)
    const cellA1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="0"]')!
    act(() => {
      cellA1.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await flushUi()
    const editor = host.querySelector<HTMLTextAreaElement>('textarea.sheet-cell-editor')!
    act(() => {
      setTextareaValue(editor, '=SUM()')
      editor.setSelectionRange(5, 5)
    })
    await flushUi()

    // Switch to Sheet2 tab and click B2 -> inserts inside parens: "=SUM(Sheet2!B2)"
    const sheet2Tab = host.querySelector<HTMLButtonElement>('.sheet-tab[data-sheet-index="1"]')!
    act(() => {
      sheet2Tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      sheet2Tab.click()
    })
    await flushUi()

    const sheet2B2 = host.querySelector<HTMLElement>('.sheet-cell[data-row="1"][data-col="1"]')!
    act(() => {
      sheet2B2.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, buttons: 1 }))
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await flushUi()
    const formulaInput = host.querySelector<HTMLInputElement>('input[aria-label="Formula bar"]')!
    expect(formulaInput.value).toBe('=SUM(Sheet2!B2)')
  })

  it('renders color-coded formula reference highlights across frozen quadrants and cycles $ anchors on F4', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: {
            A1: { value: 1 },
            B2: { value: 2 },
            C3: { value: 3 }
          },
          freezePane: { rows: 1, cols: 1 },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10
        }
      ]
    }
    renderEditor(wb)
    await flushUi()

    // Edit D1 inline with "=A1+B2:C3"
    const cellD1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="3"]')!
    act(() => {
      cellD1.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await flushUi()
    const editor = host.querySelector<HTMLTextAreaElement>('textarea.sheet-cell-editor')!
    act(() => {
      setTextareaValue(editor, '=A1+B2:C3')
    })
    await flushUi()

    const highlights = host.querySelectorAll<HTMLElement>('.sheet-formula-ref-highlight')
    expect(highlights).toHaveLength(2)
    expect(highlights[0]!.dataset.colorIndex).not.toBe(highlights[1]!.dataset.colorIndex)

    // F4 with caret on A1 (index 2) cycles A1 -> $A$1 -> A$1 -> $A1 -> A1
    editor.setSelectionRange(2, 2)
    act(() => {
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'F4', bubbles: true }))
    })
    await flushUi()
    expect(editor.value).toBe('=$A$1+B2:C3')

    editor.setSelectionRange(4, 4)
    act(() => {
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'F4', bubbles: true }))
    })
    await flushUi()
    expect(editor.value).toBe('=A$1+B2:C3')

    // F4 also works in formula bar
    const formulaInput = host.querySelector<HTMLInputElement>('input[aria-label="Formula bar"]')!
    formulaInput.focus()
    formulaInput.setSelectionRange(3, 3)
    act(() => {
      formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'F4', bubbles: true }))
    })
    await flushUi()
    expect(formulaInput.value).toBe('=$A1+B2:C3')
  })
})
