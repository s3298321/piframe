// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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

  function renderEditor(workbook: SpreadsheetWorkbookData): void {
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
          onChange={() => {}}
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

    expect(host.querySelector('.sheet-name-box')?.textContent).toBe('C8')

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

    expect(host.querySelector('.sheet-name-box')?.textContent).toBe('C7:C8')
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
})
