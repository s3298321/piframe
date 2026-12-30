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
    const nameBox = host.querySelector('.sheet-name-box')!
    expect(nameBox.textContent).not.toContain('B')

    // Click A1 then ArrowRight -> lands directly on C1 (skips hidden col B)
    clickCell(host, 0, 0)
    await flushUi()
    const viewport = host.querySelector<HTMLElement>('.sheet-grid-viewport')!
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-name-box')?.textContent).toBe('C1')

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
})
