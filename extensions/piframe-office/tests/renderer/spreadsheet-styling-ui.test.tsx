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

function clickCell(host: HTMLElement, row: number, col: number, shiftKey = false): void {
  const cell = host.querySelector<HTMLElement>(`.sheet-cell[data-row="${row}"][data-col="${col}"]`)!
  expect(cell).toBeTruthy()
  act(() => {
    cell.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey }))
  })
}

describe('SpreadsheetEditor Rich Cell Styling & Borders UI', () => {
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
      act(() => {
        root?.unmount()
      })
      root = null
    }
    host.remove()
  })

  function renderEditor(
    workbook: SpreadsheetWorkbookData,
    onChange: (wb: SpreadsheetWorkbookData) => void = () => {}
  ): void {
    const file: SpreadsheetFileContentResult = {
      kind: 'spreadsheet',
      path: 'styled.xlsx',
      name: 'styled.xlsx',
      format: 'xlsx',
      hash: 'style-hash',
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

  it('toggles strikethrough via button and Cmd/Ctrl+Shift+X without triggering Cut, while Cmd/Ctrl+X still cuts', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: {
            A1: { value: 'KeepMe', display: 'KeepMe', style: { underline: true } },
            B1: { value: 'CutMe', display: 'CutMe' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10
        }
      ]
    }
    const onChange = vi.fn<(next: SpreadsheetWorkbookData) => void>()
    renderEditor(wb, onChange)
    await flushUi()

    const strikeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Strikethrough"]')!
    expect(strikeBtn).toBeTruthy()

    // Click Strikethrough -> composable underline + line-through
    act(() => {
      strikeBtn.click()
    })
    await flushUi()
    const a1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="0"]')!
    expect(a1.style.textDecoration).toContain('underline')
    expect(a1.style.textDecoration).toContain('line-through')
    expect(a1.textContent).toContain('KeepMe')

    // Review Focus #4: Cmd/Ctrl+Shift+X toggles strikethrough OFF without cutting KeepMe
    const vp = host.querySelector<HTMLElement>('.sheet-grid-viewport')!
    act(() => {
      vp.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'x', metaKey: true, shiftKey: true, bubbles: true })
      )
    })
    await flushUi()
    expect(a1.style.textDecoration).toBe('underline')
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.cells.A1?.value).toBe('KeepMe')

    // Cmd/Ctrl+X (without Shift) on B1 initiates Excel-style deferred cut (clears B1 on paste)
    clickCell(host, 0, 1)
    await flushUi()
    act(() => {
      vp.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'x', metaKey: true, shiftKey: false, bubbles: true })
      )
    })
    await flushUi()
    expect(host.querySelector('.sheet-cut-source-rect')).toBeTruthy()
    clickCell(host, 0, 2)
    await flushUi()
    act(() => {
      vp.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'v', metaKey: true, shiftKey: false, bubbles: true })
      )
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.cells.B1).toBeUndefined()
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.cells.C1?.value).toBe('CutMe')
  })

  it('applies border presets with style & color via Borders popover without zIndex stacking trap, and supports Undo', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Finance',
          cells: {
            A1: { value: 'Rev', display: 'Rev' },
            B1: { value: 100, display: '100' },
            A2: { value: 'Total', display: 'Total' },
            B2: { value: 100, display: '100' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10
        }
      ]
    }
    const onChange = vi.fn<(next: SpreadsheetWorkbookData) => void>()
    renderEditor(wb, onChange)
    await flushUi()

    // Select A1:B2
    clickCell(host, 0, 0)
    await flushUi()
    clickCell(host, 1, 1, true)
    await flushUi()

    const bordersBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Borders"]')!
    expect(bordersBtn).toBeTruthy()
    act(() => {
      bordersBtn.click()
    })
    await flushUi()

    const popover = host.querySelector('.sheet-borders-popover')!
    expect(popover).toBeTruthy()
    // Verify 10 presets present
    expect(popover.querySelectorAll('.sheet-borders-preset-btn').length).toBe(10)

    // Pick Medium style + #2563EB color + Outer Box
    const styleSelect = popover.querySelector<HTMLSelectElement>('select[aria-label="Border style"]')!
    act(() => {
      styleSelect.value = 'medium'
      styleSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flushUi()
    const blueSwatch = popover.querySelector<HTMLButtonElement>('button[aria-label="Border color #2563EB"]')!
    act(() => {
      blueSwatch.click()
    })
    await flushUi()
    const outerBtn = popover.querySelector<HTMLButtonElement>('button[aria-label="Outer box borders"]')!
    act(() => {
      outerBtn.click()
    })
    await flushUi()

    const latest = onChange.mock.calls.at(-1)![0].sheets[0]!
    expect(latest.cells.A1!.style?.borders).toEqual({
      top: { style: 'medium', color: '#2563EB' },
      left: { style: 'medium', color: '#2563EB' }
    })
    expect(latest.cells.B2!.style?.borders).toEqual({
      bottom: { style: 'medium', color: '#2563EB' },
      right: { style: 'medium', color: '#2563EB' }
    })

    // Review Focus #3: bordered cell MUST NOT set inline zIndex (avoids stacking-context trap over filter/DV triggers)
    const a1El = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="0"]')!
    expect(a1El.style.borderTop).toContain('2px solid')
    expect(a1El.style.zIndex).toBe('')

    // Apply Accounting Total (top thin + double bottom) on A2:B2
    clickCell(host, 1, 0)
    await flushUi()
    clickCell(host, 1, 1, true)
    await flushUi()
    act(() => {
      bordersBtn.click()
    })
    await flushUi()
    const acctBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Top and double bottom borders"]')!
    act(() => {
      acctBtn.click()
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.cells.A2!.style?.borders?.bottom?.style).toBe(
      'double'
    )

    // Clear borders, then Undo restores them
    act(() => {
      bordersBtn.click()
    })
    await flushUi()
    const clearBordersBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Clear borders"]')!
    act(() => {
      clearBordersBtn.click()
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.cells.A2!.style?.borders).toBeUndefined()

    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!.click()
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.cells.A2!.style?.borders?.bottom?.style).toBe(
      'double'
    )
  })

  it('controls font family, font size, vertical align, indent, and clear formatting via Format popover and respects inert/theme tokens', async () => {
    const css = readFileSync(
      path.resolve(__dirname, '../../src/renderer/components/spreadsheet-editor.css'),
      'utf8'
    )
    expect(css).toContain('--sheet-border-fg')
    expect(css).not.toContain('--bg-elevated')
    expect(css).not.toContain('--surface')
    expect(css).not.toContain('var(--text)')

    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Styled',
          cells: {
            A1: { value: 'Heading', display: 'Heading' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10
        }
      ]
    }
    const onChange = vi.fn<(next: SpreadsheetWorkbookData) => void>()
    renderEditor(wb, onChange)
    await flushUi()

    const formatBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Cell format"]')!
    expect(formatBtn).toBeTruthy()
    act(() => {
      formatBtn.click()
    })
    await flushUi()

    const fmtPop = host.querySelector('.sheet-format-popover')!
    expect(fmtPop).toBeTruthy()
    const sizeSelect = fmtPop.querySelector<HTMLSelectElement>('select[aria-label="Font size"]')!
    expect(sizeSelect.options[0]!.textContent).toBe('Default')

    // Apply Georgia, 18pt (grows row height), top valign, indent +2
    const famSelect = fmtPop.querySelector<HTMLSelectElement>('select[aria-label="Font family"]')!
    act(() => {
      famSelect.value = 'Georgia'
      famSelect.dispatchEvent(new Event('change', { bubbles: true }))
      sizeSelect.value = '18'
      sizeSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flushUi()
    act(() => {
      fmtPop.querySelector<HTMLButtonElement>('button[aria-label="Align top"]')!.click()
      fmtPop.querySelector<HTMLButtonElement>('button[aria-label="Increase indent"]')!.click()
      fmtPop.querySelector<HTMLButtonElement>('button[aria-label="Increase indent"]')!.click()
    })
    await flushUi()

    const latest = onChange.mock.calls.at(-1)![0].sheets[0]!
    expect(latest.cells.A1!.style).toEqual({
      fontFamily: 'Georgia',
      fontSize: 18,
      valign: 'top',
      indent: 2
    })
    expect(latest.rowHeights[0]).toBeGreaterThanOrEqual(40)

    const a1El = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="0"]')!
    expect(a1El.classList.contains('valign-top')).toBe(true)
    expect(a1El.style.fontFamily).toContain('Georgia')
    expect(Number.parseFloat(a1El.style.paddingLeft)).toBe(30) // 6 + 2 * 12

    // Opening Borders closes Format popover (mutual exclusion)
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Borders"]')!.click()
    })
    await flushUi()
    expect(host.querySelector('.sheet-format-popover')).toBeNull()
    expect(host.querySelector('.sheet-borders-popover')).toBeTruthy()

    // Escape while inside [inert] does not close popover
    host.setAttribute('inert', '')
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-borders-popover')).toBeTruthy()
    host.removeAttribute('inert')

    // Clear formatting via cell context menu strips style while preserving value
    act(() => {
      a1El.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 80, clientY: 80 }))
    })
    await flushUi()
    const clearFmtBtn = [...host.querySelectorAll<HTMLButtonElement>('.sheet-context-menu button')].find(
      (b) => b.textContent?.trim() === 'Clear formatting'
    )!
    expect(clearFmtBtn).toBeTruthy()
    act(() => {
      clearFmtBtn.click()
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.cells.A1).toEqual({
      value: 'Heading',
      display: 'Heading'
    })
  })
})
