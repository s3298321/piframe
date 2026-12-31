// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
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

describe('SpreadsheetEditor click selection stability & number format display', () => {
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
      path: 'finance.xlsx',
      name: 'finance.xlsx',
      format: 'xlsx',
      hash: 'test-hash',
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

  it('does not extend selection to an adjacent cell when layout shifts under a stationary mouse cursor, while preserving real click-drag selection', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Net Worth',
          cells: {
            C7: { value: 0, display: '0.00', style: { numFmt: '#,##0.00;(#,##0.00);0.00' } },
            C8: { value: 139000, display: '139,000.00', style: { numFmt: '#,##0.00;(#,##0.00);0.00' } }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 30,
          colCount: 10
        }
      ]
    }
    renderEditor(wb)
    await flushUi()

    const c7 = host.querySelector<HTMLElement>('.sheet-cell[data-row="6"][data-col="2"]')!
    const c8 = host.querySelector<HTMLElement>('.sheet-cell[data-row="7"][data-col="2"]')!
    expect(c7).toBeTruthy()
    expect(c8).toBeTruthy()

    // Simulate mousedown on C8, then grid shifting underneath a stationary cursor so mouseover/mouseenter fires on C7 at the exact same clientX/clientY
    act(() => {
      c8.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, button: 0, buttons: 1, clientX: 300, clientY: 220 })
      )
    })
    await flushUi()
    act(() => {
      c7.dispatchEvent(
        new MouseEvent('mouseover', { bubbles: true, button: 0, buttons: 1, clientX: 300, clientY: 220 })
      )
    })
    await flushUi()
    act(() => {
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, buttons: 0 }))
    })
    await flushUi()

    expect((host.querySelector('input[aria-label="Name Box"]') as HTMLInputElement | null)?.value).toBe('C8')

    // Real click-and-drag from C8 up to C7 (pointer actually moves 26px with left button held) MUST select C7:C8
    act(() => {
      c8.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, button: 0, buttons: 1, clientX: 300, clientY: 220 })
      )
    })
    await flushUi()
    act(() => {
      c7.dispatchEvent(
        new MouseEvent('mouseover', { bubbles: true, button: 0, buttons: 1, clientX: 300, clientY: 194 })
      )
    })
    await flushUi()
    act(() => {
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, buttons: 0 }))
    })
    await flushUi()

    expect((host.querySelector('input[aria-label="Name Box"]') as HTMLInputElement | null)?.value).toBe('C7:C8')
  })

  it('displays human-friendly labels for custom Excel number formats and uses a fixed-width toolbar select', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Formats',
          cells: {
            A1: { value: 139000, display: '139,000.00', style: { numFmt: '#,##0.00;(#,##0.00);0.00' } },
            B1: { value: 42, display: '€42.00', style: { numFmt: '_("€"* #,##0.00_);_("€"* \\(#,##0.00\\);_("€"* "-"??_);_(@_)' } },
            C1: { value: 10, display: '10', style: { numFmt: 'General' } }
          },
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

    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Number format"]')!
    expect(select).toBeTruthy()
    // Fixed width (never autoWidth) so selecting custom formats cannot wrap/unwrap the toolbar
    expect(select.classList.contains('sheet-numfmt-select')).toBe(true)
    expect(select.classList.contains('pf-select--auto')).toBe(false)

    // A1 has custom 3-section number format -> friendly label, raw format preserved as value & tooltip
    expect(select.value).toBe('#,##0.00;(#,##0.00);0.00')
    const selectedOptA1 = select.options[select.selectedIndex]!
    expect(selectedOptA1.textContent).toBe('Number (Custom)')
    expect(select.title).toContain('#,##0.00;(#,##0.00);0.00')

    // B1 has Accounting format -> labeled "Accounting"
    const b1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="1"]')!
    act(() => {
      b1.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flushUi()
    expect(select.options[select.selectedIndex]!.textContent).toBe('Accounting')

    // C1 has explicit "General" -> maps cleanly to General without adding a duplicate option
    const c1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="2"]')!
    act(() => {
      c1.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flushUi()
    expect(select.value).toBe('')
    expect(select.options[select.selectedIndex]!.textContent).toBe('General')
    expect([...select.options].filter((o) => o.textContent === 'General')).toHaveLength(1)

    const css = readFileSync(
      path.resolve(__dirname, '../../src/renderer/components/spreadsheet-editor.css'),
      'utf8'
    )
    expect(css).toContain('.sheet-numfmt-select')
  })

  it('reorders sheet tabs via drag-and-drop, tracks active sheet index, supports Undo, and ignores no-op drops', async () => {
    const makeSheet = (name: string) => ({
      name,
      cells: { A1: { value: name, display: name } },
      merges: [],
      colWidths: {},
      rowHeights: {},
      rowCount: 10,
      colCount: 5
    })
    const wb: SpreadsheetWorkbookData = {
      activeSheetIndex: 1, // "Monthly" active
      sheets: [
        makeSheet('Transactions'),
        makeSheet('Monthly'),
        makeSheet('Holdings'),
        makeSheet('Net Worth')
      ]
    }
    const onChange = vi.fn<(next: SpreadsheetWorkbookData) => void>()
    renderEditor(wb, onChange)
    await flushUi()

    const getTabs = () => [...host.querySelectorAll<HTMLButtonElement>('.sheet-tab[role="tab"]')]
    const mockTabRects = () => {
      getTabs().forEach((tab, i) => {
        vi.spyOn(tab, 'getBoundingClientRect').mockReturnValue({
          x: i * 100,
          y: 0,
          left: i * 100,
          right: (i + 1) * 100,
          top: 0,
          bottom: 26,
          width: 100,
          height: 26,
          toJSON: () => ({})
        } as DOMRect)
      })
    }
    const makeDragEvent = (type: string, clientX: number): Event => {
      const ev = new Event(type, { bubbles: true, cancelable: true }) as Event & {
        clientX: number
        dataTransfer: {
          effectAllowed: string
          dropEffect: string
          setData: ReturnType<typeof vi.fn>
          getData: ReturnType<typeof vi.fn>
        }
      }
      ev.clientX = clientX
      ev.dataTransfer = {
        effectAllowed: 'none',
        dropEffect: 'none',
        setData: vi.fn(),
        getData: vi.fn(() => '')
      }
      return ev
    }

    expect(getTabs().map((t) => t.textContent)).toEqual([
      'Transactions',
      'Monthly',
      'Holdings',
      'Net Worth'
    ])
    expect(getTabs().every((t) => t.draggable)).toBe(true)

    // 1. Drag "Transactions" (0) to right half of "Holdings" (2, rect 200..300 -> clientX 280 -> slot 3, toIndex 2)
    mockTabRects()
    act(() => {
      getTabs()[0]!.dispatchEvent(makeDragEvent('dragstart', 50))
    })
    await flushUi()
    expect(getTabs()[0]!.classList.contains('dragging')).toBe(true)

    act(() => {
      getTabs()[2]!.dispatchEvent(makeDragEvent('dragover', 280))
    })
    await flushUi()
    expect(getTabs()[3]!.classList.contains('drop-before')).toBe(true)

    act(() => {
      getTabs()[2]!.dispatchEvent(makeDragEvent('drop', 280))
      getTabs()[0]!.dispatchEvent(makeDragEvent('dragend', 280))
    })
    await flushUi()

    expect(getTabs().map((t) => t.textContent)).toEqual([
      'Monthly',
      'Holdings',
      'Transactions',
      'Net Worth'
    ])
    // Active sheet ("Monthly") shifted from index 1 -> 0 and stayed active!
    expect(getTabs()[0]!.getAttribute('aria-selected')).toBe('true')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0]![0].sheets.map((s) => s.name)).toEqual([
      'Monthly',
      'Holdings',
      'Transactions',
      'Net Worth'
    ])

    // 2. Drag "Net Worth" (3) to left half of "Monthly" (0, clientX 20 -> slot 0, toIndex 0)
    mockTabRects()
    act(() => {
      getTabs()[3]!.dispatchEvent(makeDragEvent('dragstart', 350))
    })
    await flushUi()
    act(() => {
      getTabs()[0]!.dispatchEvent(makeDragEvent('dragover', 20))
    })
    await flushUi()
    expect(getTabs()[0]!.classList.contains('drop-before')).toBe(true)
    act(() => {
      getTabs()[0]!.dispatchEvent(makeDragEvent('drop', 20))
      getTabs()[3]!.dispatchEvent(makeDragEvent('dragend', 20))
    })
    await flushUi()
    expect(getTabs().map((t) => t.textContent)).toEqual([
      'Net Worth',
      'Monthly',
      'Holdings',
      'Transactions'
    ])
    expect(getTabs()[1]!.getAttribute('aria-selected')).toBe('true')

    // 3. No-op drop onto own slot does not fire onChange
    const callsBeforeNoop = onChange.mock.calls.length
    mockTabRects()
    act(() => {
      getTabs()[1]!.dispatchEvent(makeDragEvent('dragstart', 150))
      getTabs()[1]!.dispatchEvent(makeDragEvent('dragover', 120))
      getTabs()[1]!.dispatchEvent(makeDragEvent('drop', 120))
      getTabs()[1]!.dispatchEvent(makeDragEvent('dragend', 120))
    })
    await flushUi()
    expect(onChange.mock.calls.length).toBe(callsBeforeNoop)

    // 4. Undo restores previous order
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!.click()
    })
    await flushUi()
    expect(getTabs().map((t) => t.textContent)).toEqual([
      'Monthly',
      'Holdings',
      'Transactions',
      'Net Worth'
    ])

    const css = readFileSync(
      path.resolve(__dirname, '../../src/renderer/components/spreadsheet-editor.css'),
      'utf8'
    )
    expect(css).toContain('.sheet-tab.dragging')
    expect(css).toContain('.sheet-tab.drop-before')
    expect(css).toContain('.sheet-tab.drop-after')
  })
})
