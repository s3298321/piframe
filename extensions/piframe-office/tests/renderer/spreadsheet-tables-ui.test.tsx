// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SpreadsheetEditor } from '../../src/renderer/components/SpreadsheetEditor'
import { createTable } from '../../src/core/spreadsheet'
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
    sheets: [
      {
        name: 'Sales',
        cells: {
          A1: { value: 'Item', display: 'Item' },
          B1: { value: 'Qty', display: 'Qty' },
          C1: { value: 'Price', display: 'Price' },
          A2: { value: 'Apple', display: 'Apple' },
          B2: { value: 2, display: '2' },
          C2: { value: 10, display: '10' },
          A3: { value: 'Banana', display: 'Banana' },
          B3: { value: 4, display: '4' },
          C3: { value: 20, display: '20' }
        },
        merges: [],
        colWidths: {},
        rowHeights: {},
        rowCount: 25,
        colCount: 10
      }
    ],
    activeSheetIndex: 0
  }
}

describe('SpreadsheetEditor Excel Tables UI', () => {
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
    onChange: (wb: SpreadsheetWorkbookData) => void = () => {},
    format: 'xlsx' | 'xls' = 'xlsx'
  ): void {
    const file: SpreadsheetFileContentResult = {
      kind: 'spreadsheet',
      path: `tables.${format}`,
      name: `tables.${format}`,
      format,
      hash: 'tables-hash',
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

  it('creates a table via Cmd+T / toolbar Table button, renders header/stripe styling and AutoFilter chevrons, and disables on .xls', async () => {
    const onChange = vi.fn()
    renderEditor(makeSampleWorkbook(), onChange)
    await flushUi()

    const tableBtn = host.querySelector('button[aria-label="Table"]') as HTMLButtonElement | null
    expect(tableBtn).not.toBeNull()
    expect(tableBtn!.disabled).toBe(false)

    // Focus cell A1 and press Cmd+T
    const grid = host.querySelector('.sheet-grid-viewport') as HTMLElement | null
    expect(grid).not.toBeNull()
    act(() => {
      grid!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 't', metaKey: true, bubbles: true, cancelable: true })
      )
    })
    await flushUi()

    const dialog = document.querySelector('[role="dialog"]') as HTMLElement | null
    expect(dialog).not.toBeNull()
    expect(dialog!.textContent).toContain('Create Table')

    const rangeInput = dialog!.querySelector('input[aria-label="Table range"]') as HTMLInputElement | null
    const nameInput = dialog!.querySelector('input[aria-label="Table name"]') as HTMLInputElement | null
    expect(rangeInput?.value).toBe('A1:C3')
    expect(nameInput?.value).toBe('Table1')

    const createSubmit = Array.from(dialog!.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Create Table'
    )
    expect(createSubmit).toBeDefined()
    act(() => {
      createSubmit!.click()
    })
    await flushUi()

    expect(onChange).toHaveBeenCalledTimes(1)
    const savedWb = onChange.mock.calls[0]![0] as SpreadsheetWorkbookData
    expect(savedWb.sheets[0]!.tables).toHaveLength(1)
    expect(savedWb.sheets[0]!.tables![0]!.displayName).toBe('Table1')

    // Header cell A1 gets table header styling & AutoFilter chevron
    const a1 = host.querySelector('[data-cell="A1"]') as HTMLElement | null
    expect(a1).not.toBeNull()
    expect(a1!.style.backgroundColor).not.toBe('')
    expect(a1!.querySelector('.sheet-filter-trigger')).not.toBeNull()
    // Bottom-right cell C3 renders resize grip indicator
    const c3 = host.querySelector('[data-cell="C3"]') as HTMLElement | null
    expect(c3?.querySelector('.sheet-table-resize-grip')).not.toBeNull()

    // Re-render as .xls legacy format -> Table button is disabled
    act(() => {
      root?.unmount()
    })
    root = null
    renderEditor(makeSampleWorkbook(), () => {}, 'xls')
    await flushUi()
    const xlsTableBtn = host.querySelector('button[aria-label="Table"]') as HTMLButtonElement | null
    expect(xlsTableBtn?.disabled).toBe(true)
  })

  it('respects style precedence: table style < explicit cell.style.fill < Conditional Formatting (Review Focus #5)', async () => {
    let wb = makeSampleWorkbook()
    // Row 3 (index 2, visibleIdx=1) is a striped data row:
    // - A3 has explicit fill overriding table stripe
    // - B3 gets the table stripe fill
    // - C3 has explicit fill AND matching CF rule overriding both
    wb.sheets[0]!.cells.A3 = {
      value: 'Banana',
      display: 'Banana',
      style: { fill: '#FFE599' }
    }
    wb.sheets[0]!.cells.B3 = { value: 4, display: '4' }
    wb.sheets[0]!.cells.C3 = {
      value: 20,
      display: '20',
      style: { fill: '#FFE599' }
    }
    wb.sheets[0]!.conditionalFormats = [
      {
        id: 'cf-override',
        ranges: [{ startRow: 2, startCol: 2, endRow: 2, endCol: 2 }],
        priority: 1,
        type: 'cellIs',
        operator: 'greaterThan',
        formula1: '5',
        style: { fill: '#C6EFCE', color: '#006100' }
      }
    ]
    wb = createTable(wb, 0, { range: { startRow: 0, startCol: 0, endRow: 2, endCol: 2 }, name: 'StyledTbl' })

    renderEditor(wb)
    await flushUi()

    const a1 = host.querySelector('[data-cell="A1"]') as HTMLElement
    const a3 = host.querySelector('[data-cell="A3"]') as HTMLElement
    const b3 = host.querySelector('[data-cell="B3"]') as HTMLElement
    const c3 = host.querySelector('[data-cell="C3"]') as HTMLElement

    // Header row A1 gets header fill
    expect(a1.style.backgroundColor).not.toBe('')
    // B3 gets table stripe fill (non-empty)
    expect(b3.style.backgroundColor).not.toBe('')
    // A3 keeps explicit fill #FFE599 -> rgb(255, 229, 153) over table stripe
    expect(a3.style.backgroundColor).toBe('rgb(255, 229, 153)')
    // C3 gets CF fill #C6EFCE -> rgb(198, 239, 206) overriding both table & explicit fill
    expect(c3.style.backgroundColor).toBe('rgb(198, 239, 206)')
  })

  it('opens Table Options, toggles Total Row, changes Totals function via dropdown with Escape/inert dismissal, and converts to range (Review Focus #5)', async () => {
    let wb = makeSampleWorkbook()
    wb.sheets[0]!.cells.E1 = { formula: '=SUM(SalesTbl[Price])', value: 30, display: '30' }
    wb = createTable(wb, 0, { range: { startRow: 0, startCol: 0, endRow: 2, endCol: 2 }, name: 'SalesTbl' })

    const onChange = vi.fn()
    renderEditor(wb, onChange)
    await flushUi()

    // Click toolbar Table button while active cell A1 is inside SalesTbl -> opens Table Options
    const tableBtn = host.querySelector('button[aria-label="Table"]') as HTMLButtonElement
    expect(tableBtn.getAttribute('aria-pressed') ?? tableBtn.className).toBeTruthy()
    act(() => {
      tableBtn.click()
    })
    await flushUi()

    const dialog = document.querySelector('[role="dialog"]') as HTMLElement | null
    expect(dialog).not.toBeNull()
    expect(dialog!.textContent).toContain('Table Options')

    // Toggle Total Row checkbox
    const totalCheckbox = Array.from(dialog!.querySelectorAll('label')).find((l) =>
      l.textContent?.includes('Total Row')
    )?.querySelector('input[type="checkbox"]') as HTMLInputElement | null
    expect(totalCheckbox).not.toBeNull()
    act(() => {
      totalCheckbox!.click()
    })
    await flushUi()

    // Save Table Options
    const saveBtn = Array.from(dialog!.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Save'
    )
    expect(saveBtn).toBeDefined()
    act(() => {
      saveBtn!.click()
    })
    await flushUi()

    // Select C4 (Totals row cell for Price column)
    const c4 = host.querySelector('[data-cell="C4"]') as HTMLElement | null
    expect(c4).not.toBeNull()
    expect(c4!.textContent).toContain('30')
    act(() => {
      c4!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    })
    await flushUi()

    const totalsTrigger = host.querySelector('button[aria-label="Totals function"]') as HTMLButtonElement | null
    expect(totalsTrigger).not.toBeNull()

    // Open totals dropdown, verify [inert] guards Escape, then un-inert and press Escape to dismiss
    act(() => {
      totalsTrigger!.click()
    })
    await flushUi()
    expect(document.querySelector('.sheet-table-totals-menu')).not.toBeNull()

    host.setAttribute('inert', '')
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flushUi()
    expect(document.querySelector('.sheet-table-totals-menu')).not.toBeNull()
    host.removeAttribute('inert')

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flushUi()
    expect(document.querySelector('.sheet-table-totals-menu')).toBeNull()

    // Re-open totals dropdown and select Average -> SUBTOTAL(101, SalesTbl[Price]) = 15
    act(() => {
      const btn = host.querySelector('button[aria-label="Totals function"]') as HTMLButtonElement
      btn.click()
    })
    await flushUi()
    const avgOption = Array.from(document.querySelectorAll('.sheet-table-totals-menu button')).find(
      (b) => b.textContent?.trim() === 'Average'
    ) as HTMLButtonElement | undefined
    expect(avgOption).toBeDefined()
    act(() => {
      avgOption!.click()
    })
    await flushUi()

    const c4After = host.querySelector('[data-cell="C4"]') as HTMLElement
    expect(c4After.textContent).toContain('15')
    const latestAfterAvg = onChange.mock.calls.at(-1)![0] as SpreadsheetWorkbookData
    expect(latestAfterAvg.sheets[0]!.cells.C4?.formula).toBe('=SUBTOTAL(101,SalesTbl[Price])')

    // Open Table Options again and click Convert to Range
    act(() => {
      ;(host.querySelector('button[aria-label="Table"]') as HTMLButtonElement).click()
    })
    await flushUi()
    const convBtn = Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent?.includes('Convert to Range')
    ) as HTMLButtonElement | undefined
    expect(convBtn).toBeDefined()
    act(() => {
      convBtn!.click()
    })
    await flushUi()

    const latestAfterConv = onChange.mock.calls.at(-1)![0] as SpreadsheetWorkbookData
    expect(latestAfterConv.sheets[0]!.tables ?? []).toHaveLength(0)
    expect(latestAfterConv.sheets[0]!.cells.E1?.formula).toBe('=SUM(C2:C3)')
  })

  it('filters table via header AutoFilter chevron, jumps to Table #Data via Name Box dropdown, and auto-expands on row endRow+1 edit (Review Focus #5)', async () => {
    let wb = makeSampleWorkbook()
    wb = createTable(wb, 0, { range: { startRow: 0, startCol: 0, endRow: 2, endCol: 2 }, name: 'OrdersTbl' })

    const onChange = vi.fn()
    renderEditor(wb, onChange)
    await flushUi()

    // 1. Name Box dropdown lists OrdersTbl and jumps selection to A2:C3 (#Data)
    const dropBtn = host.querySelector('button[aria-label="Defined names menu"]') as HTMLButtonElement
    act(() => {
      dropBtn.click()
    })
    await flushUi()
    const nameMenu = host.querySelector('.sheet-name-box-menu') as HTMLElement
    expect(nameMenu.textContent).toContain('OrdersTbl')
    const tblMenuItem = Array.from(nameMenu.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('OrdersTbl')
    ) as HTMLButtonElement
    act(() => {
      tblMenuItem.click()
    })
    await flushUi()
    const nameBox = host.querySelector('input[aria-label="Name Box"]') as HTMLInputElement
    expect(nameBox.value).toBe('OrdersTbl')

    // 2. Click A1 table header AutoFilter chevron -> filter to only "Apple"
    const a1FilterBtn = host.querySelector('[data-cell="A1"] .sheet-filter-trigger') as HTMLButtonElement
    expect(a1FilterBtn).not.toBeNull()
    act(() => {
      a1FilterBtn.click()
    })
    await flushUi()
    const afMenu = document.querySelector('.sheet-autofilter-popover') as HTMLElement | null
    expect(afMenu).not.toBeNull()
    const bananaCheckbox = Array.from(afMenu!.querySelectorAll('label')).find((l) =>
      l.textContent?.includes('Banana')
    )?.querySelector('input[type="checkbox"]') as HTMLInputElement | null
    expect(bananaCheckbox).not.toBeNull()
    act(() => {
      bananaCheckbox!.click()
    })
    const applyAf = Array.from(afMenu!.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'OK' || b.textContent?.trim() === 'Apply'
    ) as HTMLButtonElement | undefined
    expect(applyAf).toBeDefined()
    act(() => {
      applyAf!.click()
    })
    await flushUi()
    const afterFilterWb = onChange.mock.calls.at(-1)![0] as SpreadsheetWorkbookData
    expect(afterFilterWb.sheets[0]!.hiddenRows).toContain(2)

    // 3. Edit cell A4 (row endRow + 1) -> auto-expands OrdersTbl to A1:C4
    const a4 = host.querySelector('[data-cell="A4"]') as HTMLElement
    act(() => {
      a4.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      a4.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await flushUi()
    const cellInput = host.querySelector('.sheet-cell-editor') as HTMLTextAreaElement | null
    expect(cellInput).not.toBeNull()
    setInputValue(cellInput!, 'Cherry')
    act(() => {
      cellInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    const afterExpandWb = onChange.mock.calls.at(-1)![0] as SpreadsheetWorkbookData
    expect(afterExpandWb.sheets[0]!.tables![0]!.range.endRow).toBe(3)
  })
})
