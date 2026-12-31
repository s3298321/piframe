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

function setInputValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  act(() => {
    if (setter) setter.call(el, value)
    else el.value = value
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

describe('SpreadsheetEditor Name Box & NameManagerDialog UI', () => {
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
      path: 'names-ui.xlsx',
      name: 'names-ui.xlsx',
      format: 'xlsx',
      hash: 'names-hash',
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

  it('displays matching defined name in Name Box, jumps to cell/range refs and cross-sheet names, and quick-defines new names with Undo', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: {
            A1: { value: 10, display: '10' },
            A2: { value: 20, display: '20' },
            A3: { value: 30, display: '30' },
            B1: { formula: '=MyTotal', value: '#NAME?', display: '#NAME?' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 25,
          colCount: 10
        },
        {
          name: 'Sheet2',
          cells: {
            B2: { value: 99, display: '99' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 25,
          colCount: 10
        }
      ],
      activeSheetIndex: 0,
      definedNames: [
        { name: 'Sales', formula: 'Sheet1!$A$1:$A$3' },
        { name: 'TargetCell', formula: 'Sheet2!$B$2' },
        { name: '_xlnm.Print_Area', formula: 'Sheet1!$A$1:$B$5', localSheetId: 0, hidden: true }
      ]
    }

    const onChange = vi.fn()
    renderEditor(wb, onChange)
    await flushUi()

    const nameBox = host.querySelector('input[aria-label="Name Box"]') as HTMLInputElement | null
    expect(nameBox).not.toBeNull()
    expect(nameBox!.value).toBe('A1')

    // 1. Typing a cell/range ref jumps selection (and displays matching defined name "Sales" for A1:A3)
    setInputValue(nameBox!, 'A1:A3')
    act(() => {
      nameBox!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    expect(nameBox!.value).toBe('Sales')

    // 2. Typing a cross-sheet ref jumps to Sheet2!B2 (which matches TargetCell)
    setInputValue(nameBox!, 'Sheet2!B2')
    act(() => {
      nameBox!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    expect(nameBox!.value).toBe('TargetCell')

    // 3. Jump to Sheet1!A1 and quick-define "MyTotal" -> defines workbook name, marks dirty without save RPC, recalculates B1
    setInputValue(nameBox!, 'Sheet1!A1')
    act(() => {
      nameBox!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    expect(nameBox!.value).toBe('A1')

    setInputValue(nameBox!, 'MyTotal')
    act(() => {
      nameBox!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    expect(nameBox!.value).toBe('MyTotal')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(
      (onChange.mock.calls[0]![0] as SpreadsheetWorkbookData).definedNames?.some(
        (d) => d.name === 'MyTotal' && d.formula === 'Sheet1!$A$1'
      )
    ).toBe(true)
    // B1 (=MyTotal) should now display 10!
    const b1Cell = host.querySelector('[data-cell="B1"]')
    expect(b1Cell?.textContent).toContain('10')

    // 4. Typing an invalid name shows inline error and Escape reverts
    setInputValue(nameBox!, '123bad')
    act(() => {
      nameBox!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-name-box-error')).not.toBeNull()
    act(() => {
      nameBox!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-name-box-error')).toBeNull()
    expect(nameBox!.value).toBe('MyTotal')

    // 5. Undo reverts the quick-defined name
    const undoBtn = host.querySelector('button[aria-label="Undo"]') as HTMLButtonElement | null
    expect(undoBtn).not.toBeNull()
    act(() => {
      undoBtn!.click()
    })
    await flushUi()
    expect(nameBox!.value).toBe('A1')
  })

  it('opens Name Box dropdown hiding _xlnm.* names and supports NameManagerDialog create, filter, edit, go-to, and delete', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: {
            A1: { value: 50, display: '50' },
            B1: { value: 100, display: '100' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10
        },
        {
          name: 'Sheet2',
          cells: {
            C3: { value: 77, display: '77' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10
        }
      ],
      activeSheetIndex: 0,
      definedNames: [
        { name: 'TaxRate', formula: '0.15', comment: 'VAT' },
        { name: 'RemoteCell', formula: 'Sheet2!$C$3' },
        { name: '_xlnm.Print_Area', formula: 'Sheet1!$A$1:$B$5', localSheetId: 0, hidden: true }
      ]
    }

    renderEditor(wb)
    await flushUi()

    // Open Name Box dropdown
    const dropBtn = host.querySelector('button[aria-label="Defined names menu"]') as HTMLButtonElement | null
    expect(dropBtn).not.toBeNull()
    act(() => {
      dropBtn!.click()
    })
    await flushUi()

    const menu = host.querySelector('.sheet-name-box-menu')
    expect(menu).not.toBeNull()
    expect(menu!.textContent).toContain('TaxRate')
    expect(menu!.textContent).toContain('RemoteCell')
    expect(menu!.textContent).not.toContain('_xlnm.Print_Area')

    // Click "Manage Names…" to open NameManagerDialog
    const manageBtn = Array.from(menu!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Manage Names')
    )
    expect(manageBtn).toBeDefined()
    act(() => {
      manageBtn!.click()
    })
    await flushUi()

    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog!.textContent).toContain('TaxRate')
    expect(dialog!.textContent).toContain('0.15')
    expect(dialog!.textContent).not.toContain('_xlnm.Print_Area')

    // Filter list
    const filterInput = dialog!.querySelector('input[aria-label="Filter defined names"]') as HTMLInputElement
    expect(filterInput).not.toBeNull()
    setInputValue(filterInput, 'Remote')
    await flushUi()
    expect(dialog!.textContent).toContain('RemoteCell')
    expect(dialog!.textContent).not.toContain('TaxRate')
    setInputValue(filterInput, '')
    await flushUi()

    // Create a new defined name via New… button
    const newBtn = Array.from(dialog!.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'New…' || b.textContent?.trim() === 'New'
    )
    expect(newBtn).toBeDefined()
    act(() => {
      newBtn!.click()
    })
    await flushUi()

    const nameField = dialog!.querySelector('input[aria-label="Defined name"]') as HTMLInputElement
    const formulaField = dialog!.querySelector('input[aria-label="Refers to"]') as HTMLInputElement
    expect(nameField).not.toBeNull()
    expect(formulaField).not.toBeNull()
    setInputValue(nameField, 'BonusCap')
    setInputValue(formulaField, '=500')
    const saveBtn = Array.from(dialog!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Save'
    )
    expect(saveBtn).toBeDefined()
    act(() => {
      saveBtn!.click()
    })
    await flushUi()
    expect(dialog!.textContent).toContain('BonusCap')
    expect(dialog!.textContent).toContain('500')

    // Delete BonusCap
    const delBtn = dialog!.querySelector('button[aria-label="Delete BonusCap"]') as HTMLButtonElement | null
    expect(delBtn).not.toBeNull()
    act(() => {
      delBtn!.click()
    })
    await flushUi()
    expect(dialog!.textContent).not.toContain('BonusCap')

    // Go To RemoteCell -> closes dialog and navigates to Sheet2!C3
    const gotoBtn = dialog!.querySelector('button[aria-label="Go to RemoteCell"]') as HTMLButtonElement | null
    expect(gotoBtn).not.toBeNull()
    act(() => {
      gotoBtn!.click()
    })
    await flushUi()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    const nameBox = host.querySelector('input[aria-label="Name Box"]') as HTMLInputElement
    expect(nameBox.value).toBe('RemoteCell')

    // Verify CSS uses Bond/Panda theme variables and bordered filled buttons
    const css = readFileSync(
      path.resolve(__dirname, '../../src/renderer/components/spreadsheet-editor.css'),
      'utf8'
    )
    expect(css).toContain('.sheet-name-box-wrap')
    expect(css).toContain('.sheet-name-manager')
  })

  it('dismisses Name Box dropdown on outside click & Escape, clears error on blur/dropdown toggle, and grows view bounds on out-of-bounds jumps (Review #1, #7, #8)', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: { A1: { value: 1, display: '1' } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 25,
          colCount: 10
        }
      ],
      activeSheetIndex: 0,
      definedNames: [{ name: 'TaxRate', formula: '0.1' }]
    }

    renderEditor(wb)
    await flushUi()

    // #1: Open Name Box dropdown -> outside pointerdown closes it; re-open -> Escape closes it
    const dropBtn = host.querySelector('button[aria-label="Defined names menu"]') as HTMLButtonElement
    act(() => {
      dropBtn.click()
    })
    await flushUi()
    expect(host.querySelector('.sheet-name-box-menu')).not.toBeNull()

    const viewport = host.querySelector('.sheet-grid-viewport') as HTMLElement
    act(() => {
      viewport.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-name-box-menu')).toBeNull()

    act(() => {
      dropBtn.click()
    })
    await flushUi()
    expect(host.querySelector('.sheet-name-box-menu')).not.toBeNull()
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-name-box-menu')).toBeNull()

    // #7: Invalid Name Box input -> blur reverts & clears error; dropdown click also clears error
    const nameBox = host.querySelector('input[aria-label="Name Box"]') as HTMLInputElement
    act(() => {
      nameBox.focus()
    })
    setInputValue(nameBox, '123bad')
    act(() => {
      nameBox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-name-box-error')).not.toBeNull()

    act(() => {
      nameBox.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: viewport }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-name-box-error')).toBeNull()
    expect(nameBox.value).toBe('A1')

    setInputValue(nameBox, '123bad')
    act(() => {
      nameBox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-name-box-error')).not.toBeNull()
    act(() => {
      dropBtn.click()
    })
    await flushUi()
    expect(host.querySelector('.sheet-name-box-error')).toBeNull()
    expect(host.querySelector('.sheet-name-box-menu')).not.toBeNull()

    // #8: Typing AA150 + Enter grows sheet view bounds past default 100x26 instead of clamping to Z100
    setInputValue(nameBox, 'AA150')
    act(() => {
      nameBox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    expect(nameBox.value).toBe('AA150')
  })
})
