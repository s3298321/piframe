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
    path: 'sheets/clip-find.xlsx',
    name: 'clip-find.xlsx',
    workbook: recalculateWorkbook(workbook),
    hash: 'hash-clip-1',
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
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, ...opts }))
    cell!.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, ...opts }))
  })
  return cell!
}

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('SpreadsheetEditor Task 5 — Rich Clipboard, Paste Special, Format Painter, Find & Replace & Status Bar', () => {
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

  function renderEditor(workbook: SpreadsheetWorkbookData, container: HTMLElement = host) {
    const onChange = vi.fn<(workbook: SpreadsheetWorkbookData) => void>()
    root = createRoot(container)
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

  it('preserves formulas and styles on rich Copy/Paste, implements single-use Cut with outline/Escape, and disables Paste Special during Cut', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: {
            B1: { value: 10 },
            B2: { value: 20 },
            A1: { formula: '=B1*2', style: { bold: true, fill: '#ff0000' } },
            D1: { value: 50, style: { italic: true } }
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

    const viewport = host.querySelector<HTMLElement>('.sheet-grid-viewport')!

    // Copy A1 -> Paste into A2 (shifts =B1*2 -> =B2*2 and preserves bold + fill)
    clickCell(host, 0, 0)
    await flushUi()
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true }))
    })
    await flushUi()
    clickCell(host, 1, 0)
    await flushUi()
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', metaKey: true, bubbles: true }))
    })
    await flushUi()
    let latest = onChange.mock.calls.at(-1)?.[0]
    expect(latest?.sheets[0]!.cells.A2?.formula).toBe('=B2*2')
    expect(latest?.sheets[0]!.cells.A2?.value).toBe(40)
    expect(latest?.sheets[0]!.cells.A2?.style?.bold).toBe(true)
    expect(latest?.sheets[0]!.cells.A2?.style?.fill).toBe('#ff0000')

    // Cut A1 -> draws .sheet-cut-source-rect without clearing A1 yet
    clickCell(host, 0, 0)
    await flushUi()
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', metaKey: true, bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-cut-source-rect')).toBeTruthy()
    expect(onChange.mock.calls.at(-1)?.[0].sheets[0]!.cells.A1?.formula).toBe('=B1*2')

    // While cut is pending, Paste Special menu items are disabled & Cmd+Shift+V is a no-op
    const cellC1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="2"]')!
    act(() => {
      cellC1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 80 }))
    })
    await flushUi()
    const pasteValuesMenuBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('.sheet-context-item')).find(
      (b) => b.textContent?.includes('Paste Values')
    )
    expect(pasteValuesMenuBtn?.disabled).toBe(true)

    const changeCountBeforeShiftV = onChange.mock.calls.length
    act(() => {
      viewport.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'v', metaKey: true, shiftKey: true, bubbles: true })
      )
    })
    await flushUi()
    expect(onChange.mock.calls.length).toBe(changeCountBeforeShiftV)

    // Paste into C1 -> moves A1 to C1, clears A1, and clears cut outline (single-use cut)
    clickCell(host, 0, 2)
    await flushUi()
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', metaKey: true, bubbles: true }))
    })
    await flushUi()
    latest = onChange.mock.calls.at(-1)?.[0]
    expect(latest?.sheets[0]!.cells.A1).toBeUndefined()
    expect(latest?.sheets[0]!.cells.C1?.style?.bold).toBe(true)
    expect(host.querySelector('.sheet-cut-source-rect')).toBeNull()

    // Cut C1 then press Escape -> cancels pending cut
    clickCell(host, 0, 2)
    await flushUi()
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', metaKey: true, bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-cut-source-rect')).toBeTruthy()
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-cut-source-rect')).toBeNull()
  })

  it('supports Paste Special (Cmd+Shift+V Values + context menu Formulas/Formatting/Transpose) and Format Painter (once & sticky)', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: {
            A1: { value: 10, style: { bold: true, fill: '#ffee00' } },
            B1: { formula: '=A1*3', style: { fill: '#aabbcc' } },
            C1: { value: 99, style: { italic: true } },
            D1: { value: 1 },
            D2: { value: 2 }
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
    const viewport = host.querySelector<HTMLElement>('.sheet-grid-viewport')!

    // Copy B1 (=A1*3 -> 30) and Cmd+Shift+V into C1 -> pastes value 30, keeps C1 italic
    clickCell(host, 0, 1)
    await flushUi()
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true }))
    })
    await flushUi()
    clickCell(host, 0, 2)
    await flushUi()
    act(() => {
      viewport.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'v', metaKey: true, shiftKey: true, bubbles: true })
      )
    })
    await flushUi()
    let latest = onChange.mock.calls.at(-1)?.[0]
    expect(latest?.sheets[0]!.cells.C1?.value).toBe(30)
    expect(latest?.sheets[0]!.cells.C1?.formula).toBeUndefined()
    expect(latest?.sheets[0]!.cells.C1?.style?.italic).toBe(true)

    // Copy A1:B1 and right-click E1 -> Paste Transposed -> fills E1:E2
    clickCell(host, 0, 0)
    clickCell(host, 0, 1, { shiftKey: true })
    await flushUi()
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true }))
    })
    await flushUi()
    const cellE1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="4"]')!
    act(() => {
      cellE1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 400, clientY: 80 }))
    })
    await flushUi()
    const transposeBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('.sheet-context-item')).find(
      (b) => b.textContent?.includes('Paste Transposed')
    )!
    expect(transposeBtn).toBeTruthy()
    act(() => {
      transposeBtn.click()
    })
    await flushUi()
    latest = onChange.mock.calls.at(-1)?.[0]
    expect(latest?.sheets[0]!.cells.E1?.value).toBe(10)
    expect(latest?.sheets[0]!.cells.E2?.formula).toBe('=D2*3')

    // Format Painter single-click (once): copy A1 style onto D1
    clickCell(host, 0, 0)
    await flushUi()
    const painterBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Format Painter"]')!
    expect(painterBtn).toBeTruthy()
    act(() => {
      painterBtn.click()
    })
    await flushUi()
    expect(painterBtn.getAttribute('aria-pressed')).toBe('true')
    clickCell(host, 0, 3)
    await flushUi()
    latest = onChange.mock.calls.at(-1)?.[0]
    expect(latest?.sheets[0]!.cells.D1?.value).toBe(1)
    expect(latest?.sheets[0]!.cells.D1?.style?.fill).toBe('#ffee00')
    expect(painterBtn.getAttribute('aria-pressed')).toBe('false')

    // Format Painter double-click (sticky): applies to D2 and stays active until Escape
    clickCell(host, 0, 0)
    await flushUi()
    act(() => {
      painterBtn.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await flushUi()
    expect(painterBtn.getAttribute('aria-pressed')).toBe('true')
    clickCell(host, 1, 3)
    await flushUi()
    expect(onChange.mock.calls.at(-1)?.[0].sheets[0]!.cells.D2?.style?.fill).toBe('#ffee00')
    expect(painterBtn.getAttribute('aria-pressed')).toBe('true')

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flushUi()
    expect(painterBtn.getAttribute('aria-pressed')).toBe('false')
  })

  it('supports Find & Replace bar (Ctrl+H, Cmd+Option+F, chips, formula skip hint, Replace All, inert guard) and Selection Status Bar', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: {
            A1: { value: 10 },
            A3: { value: 20 },
            A4: { value: 999 }, // hidden row
            B3: { value: 'apple' },
            C1: { value: 'apple pie' },
            C2: { formula: '=A1+A3' } // display "30"
          },
          merges: [{ startRow: 0, startCol: 0, endRow: 1, endCol: 1 }], // A1:B2 merged
          hiddenRows: [3],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10
        }
      ]
    }
    const { onChange } = renderEditor(wb)
    await flushUi()

    // Single-cell selection hides Selection Status Bar
    clickCell(host, 0, 0)
    await flushUi()
    expect(host.querySelector('.sheet-selection-stats')).toBeNull()

    // Multi-cell selection A1:B5 -> Count: 3 (A1 once, A3, B3; skips hidden A4), Sum: 30, Avg: 15, Min: 10, Max: 20
    clickCell(host, 0, 0)
    clickCell(host, 4, 1, { shiftKey: true })
    await flushUi()
    const statsEl = host.querySelector<HTMLElement>('.sheet-selection-stats')!
    expect(statsEl).toBeTruthy()
    expect(statsEl.textContent).toContain('Count: 3')
    expect(statsEl.textContent).toContain('Sum: 30')
    expect(statsEl.textContent).toContain('Avg: 15')
    expect(statsEl.textContent).toContain('Min: 10')
    expect(statsEl.textContent).toContain('Max: 20')

    // Open Find & Replace via Ctrl+H
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', ctrlKey: true, bubbles: true }))
    })
    await flushUi()
    const findInput = host.querySelector<HTMLInputElement>('input[aria-label="Find in sheet"]')!
    const replaceInput = host.querySelector<HTMLInputElement>('input[aria-label="Replace with"]')!
    expect(findInput).toBeTruthy()
    expect(replaceInput).toBeTruthy()

    // Searching "30" matches C2 formula display; clicking Replace shows skipped formula hint
    act(() => {
      setInputValue(findInput, '30')
      setInputValue(replaceInput, '99')
    })
    await flushUi()
    const replaceBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('.sheet-find-replace-bar button')).find(
      (b) => b.textContent?.trim() === 'Replace'
    )!
    act(() => {
      replaceBtn.click()
    })
    await flushUi()
    expect(host.querySelector('.sheet-find-replace-bar')?.textContent).toContain('Skipped formula')

    // Replace All "apple" -> "pear" replaces B3 and C1 in one Undo step
    act(() => {
      setInputValue(findInput, 'apple')
      setInputValue(replaceInput, 'pear')
    })
    await flushUi()
    const replaceAllBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('.sheet-find-replace-bar button')).find(
      (b) => b.textContent?.trim() === 'Replace All'
    )!
    act(() => {
      replaceAllBtn.click()
    })
    await flushUi()
    const latest = onChange.mock.calls.at(-1)?.[0]
    expect(latest?.sheets[0]!.cells.B3?.value).toBe('pear')
    expect(latest?.sheets[0]!.cells.C1?.value).toBe('pear pie')
    expect(host.querySelector('.sheet-find-replace-bar')?.textContent).toContain('Replaced 2 cells')

    // Close bar, park inside [inert], and verify Ctrl+H & Cmd+Option+F are ignored
    const closeBtn = host.querySelector<HTMLButtonElement>('.sheet-find-replace-bar button[aria-label="Close find bar"]')!
    act(() => {
      closeBtn.click()
    })
    await flushUi()
    expect(host.querySelector('.sheet-find-replace-bar')).toBeNull()

    host.setAttribute('inert', '')
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', ctrlKey: true, bubbles: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, altKey: true, bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-find-replace-bar')).toBeNull()
    host.removeAttribute('inert')
  })

  it('opens Find & Replace on real macOS Option+F (key="ƒ", code="KeyF"), honors rich clipboard in native paste, and clears pending Cut on edit/Undo', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: {
            B1: { value: 10 },
            B2: { value: 20 },
            A1: { formula: '=B1*2', style: { bold: true, fill: '#00ff00' } },
            C1: { value: 'Keep' }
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
    const viewport = host.querySelector<HTMLElement>('.sheet-grid-viewport')!

    // Real macOS Cmd+Option+F produces key='ƒ' with code='KeyF'
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ƒ', code: 'KeyF', metaKey: true, altKey: true, bubbles: true })
      )
    })
    await flushUi()
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Replace with"]')).toBeTruthy()
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Close find bar"]')!.click()
    })
    await flushUi()

    // Native paste event (e.g. Edit -> Paste) after Cmd+C preserves formula & style
    clickCell(host, 0, 0)
    await flushUi()
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true }))
    })
    await flushUi()
    clickCell(host, 1, 0)
    await flushUi()
    act(() => {
      const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
      Object.defineProperty(pasteEvent, 'clipboardData', {
        value: { getData: () => '20' }
      })
      viewport.dispatchEvent(pasteEvent)
    })
    await flushUi()
    let latest = onChange.mock.calls.at(-1)?.[0]
    expect(latest?.sheets[0]!.cells.A2?.formula).toBe('=B2*2')
    expect(latest?.sheets[0]!.cells.A2?.style?.fill).toBe('#00ff00')

    // Pending Cut is cleared when another mutation (e.g. Undo or Delete) occurs
    clickCell(host, 0, 2) // C1 ('Keep')
    await flushUi()
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', metaKey: true, bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-cut-source-rect')).toBeTruthy()

    // Trigger Undo -> must cancel pending cut outline & buffer
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-cut-source-rect')).toBeNull()

    // Subsequent Cmd+V onto D1 must NOT clear C1
    clickCell(host, 0, 3)
    await flushUi()
    act(() => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', metaKey: true, bubbles: true }))
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)?.[0].sheets[0]!.cells.C1?.value).toBe('Keep')
  })
})
