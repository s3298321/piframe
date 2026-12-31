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
    path: 'sheets/tasks.xlsx',
    name: 'tasks.xlsx',
    workbook,
    hash: 'hash-dv-1',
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

function setNativeInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('SpreadsheetEditor Data Validation UI', () => {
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
    onChange = vi.fn()
  ): { onChange: ReturnType<typeof vi.fn> } {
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

  it('renders dropdown chevron on focused list cell, picks via click and Alt+ArrowDown, and supports Undo', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Tasks',
          cells: {
            A1: { value: 'Status', display: 'Status' },
            A2: { value: 'Open', display: 'Open' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10,
          dataValidations: [
            {
              ranges: [{ startRow: 1, startCol: 0, endRow: 10, endCol: 0 }],
              type: 'list',
              formula1: '"Open,In Progress,Done"',
              allowBlank: true,
              showDropDown: true,
              showErrorMessage: true,
              errorStyle: 'stop'
            }
          ]
        }
      ]
    }
    const { onChange } = renderEditor(wb)
    await flushUi()

    // Focus A2 (row 1, col 0)
    clickCell(host, 1, 0)
    await flushUi()

    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Open dropdown list"]')
    expect(trigger).toBeTruthy()

    // Open dropdown by clicking chevron
    act(() => {
      trigger!.click()
    })
    await flushUi()

    const listbox = document.querySelector('[role="listbox"]')
    expect(listbox).toBeTruthy()
    const options = [...listbox!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map((o) => o.textContent?.trim())).toEqual(['Open', 'In Progress', 'Done'])

    // Click "Done"
    act(() => {
      options[2]!.click()
    })
    await flushUi()

    expect(onChange).toHaveBeenCalled()
    const latestWb = onChange.mock.calls.at(-1)![0] as SpreadsheetWorkbookData
    expect(latestWb.sheets[0]!.cells.A2?.value).toBe('Done')

    // Open dropdown via Alt+ArrowDown on viewport (currently "Done" at index 2) and ArrowUp -> "In Progress" + Enter
    const viewport = host.querySelector<HTMLElement>('.sheet-grid-viewport')!
    act(() => {
      viewport.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true })
      )
    })
    await flushUi()
    const listbox2 = document.querySelector<HTMLElement>('[role="listbox"]')
    expect(listbox2).toBeTruthy()
    act(() => {
      listbox2!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
      listbox2!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    const afterKbWb = onChange.mock.calls.at(-1)![0] as SpreadsheetWorkbookData
    expect(afterKbWb.sheets[0]!.cells.A2?.value).toBe('In Progress')

    // Undo reverts to Done
    const undoBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!
    act(() => {
      undoBtn.click()
    })
    await flushUi()
    const afterUndoWb = onChange.mock.calls.at(-1)![0] as SpreadsheetWorkbookData
    expect(afterUndoWb.sheets[0]!.cells.A2?.value).toBe('Done')
  })

  it('shows search filter input when list has > 8 options and shows non-blocking notice on unresolved #NAME?', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Tasks',
          cells: {},
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10,
          dataValidations: [
            {
              ranges: [{ startRow: 0, startCol: 0, endRow: 0, endCol: 0 }],
              type: 'list',
              formula1: '"One,Two,Three,Four,Five,Six,Seven,Eight,Nine,Ten"',
              allowBlank: true,
              showDropDown: true
            },
            {
              ranges: [{ startRow: 0, startCol: 1, endRow: 0, endCol: 1 }],
              type: 'list',
              formula1: 'UnresolvedNamedList',
              allowBlank: true,
              showDropDown: true,
              showErrorMessage: true,
              errorStyle: 'stop'
            }
          ]
        }
      ]
    }
    renderEditor(wb)
    await flushUi()

    clickCell(host, 0, 0)
    await flushUi()
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Open dropdown list"]')!.click()
    })
    await flushUi()

    const search = document.querySelector<HTMLInputElement>(
      'input[aria-label="Filter dropdown options"]'
    )
    expect(search).toBeTruthy()
    act(() => {
      setNativeInputValue(search!, 'sev')
    })
    await flushUi()
    const filtered = [...document.querySelectorAll('[role="option"]')]
    expect(filtered.map((o) => o.textContent?.trim())).toEqual(['Seven'])

    // Click B1 (unresolved named range)
    clickCell(host, 0, 1)
    await flushUi()
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Open dropdown list"]')!.click()
    })
    await flushUi()
    expect(document.body.textContent).toContain('Source formula could not be resolved')
  })

  it('displays floating input prompt on cell focus and hides it during inline edit', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Tasks',
          cells: {},
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10,
          dataValidations: [
            {
              ranges: [{ startRow: 1, startCol: 0, endRow: 5, endCol: 0 }],
              type: 'whole',
              operator: 'between',
              formula1: '1',
              formula2: '10',
              allowBlank: true,
              showInputMessage: true,
              promptTitle: 'Score Input',
              prompt: 'Enter a number from 1 to 10'
            }
          ]
        }
      ]
    }
    renderEditor(wb)
    await flushUi()

    clickCell(host, 1, 0)
    await flushUi()
    const prompt = host.querySelector('.sheet-dv-prompt')
    expect(prompt).toBeTruthy()
    expect(prompt!.textContent).toContain('Score Input')
    expect(prompt!.textContent).toContain('Enter a number from 1 to 10')

    // Entering inline edit hides prompt
    const cell = host.querySelector<HTMLElement>('.sheet-cell[data-row="1"][data-col="0"]')!
    act(() => {
      cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await flushUi()
    expect(host.querySelector('.sheet-dv-prompt')).toBeNull()
  })

  it('enforces stop, warning, information, and silent (showErrorMessage: false) alerts on commit', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Rules',
          cells: {
            A1: { value: 5, display: '5' },
            B1: { value: 5, display: '5' },
            C1: { value: 5, display: '5' },
            D1: { value: 5, display: '5' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10,
          dataValidations: [
            {
              ranges: [{ startRow: 0, startCol: 0, endRow: 0, endCol: 0 }],
              type: 'whole',
              operator: 'between',
              formula1: '1',
              formula2: '10',
              allowBlank: true,
              showErrorMessage: true,
              errorStyle: 'stop',
              errorTitle: 'Out of Range',
              error: 'Must be 1..10'
            },
            {
              ranges: [{ startRow: 0, startCol: 1, endRow: 0, endCol: 1 }],
              type: 'whole',
              operator: 'between',
              formula1: '1',
              formula2: '10',
              allowBlank: true,
              showErrorMessage: true,
              errorStyle: 'warning'
            },
            {
              ranges: [{ startRow: 0, startCol: 2, endRow: 0, endCol: 2 }],
              type: 'whole',
              operator: 'between',
              formula1: '1',
              formula2: '10',
              allowBlank: true,
              showErrorMessage: true,
              errorStyle: 'information'
            },
            {
              ranges: [{ startRow: 0, startCol: 3, endRow: 0, endCol: 3 }],
              type: 'whole',
              operator: 'between',
              formula1: '1',
              formula2: '10',
              allowBlank: true,
              showErrorMessage: false,
              errorStyle: 'stop'
            }
          ]
        }
      ]
    }
    const { onChange } = renderEditor(wb)
    await flushUi()

    const typeAndCommit = async (row: number, col: number, text: string) => {
      const cell = clickCell(host, row, col)
      await flushUi()
      act(() => {
        cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      })
      await flushUi()
      const input = host.querySelector<HTMLInputElement>('.sheet-cell-editor')!
      act(() => {
        setNativeInputValue(input, text)
      })
      await flushUi()
      act(() => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      await flushUi()
    }

    // 1. Stop: blocks commit, Cancel reverts
    await typeAndCommit(0, 0, '99')
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('Out of Range')
    expect(onChange).not.toHaveBeenCalled()
    const cancelBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(
      (b) => b.textContent?.trim() === 'Cancel'
    )!
    act(() => {
      cancelBtn.click()
    })
    await flushUi()
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()

    // 2. Warning: Continue commits invalid value
    await typeAndCommit(0, 1, '99')
    const continueBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(
      (b) => b.textContent?.trim() === 'Continue'
    )!
    expect(continueBtn).toBeTruthy()
    act(() => {
      continueBtn.click()
    })
    await flushUi()
    expect((onChange.mock.calls.at(-1)![0] as SpreadsheetWorkbookData).sheets[0]!.cells.B1?.value).toBe(99)

    // 3. Information: OK commits
    await typeAndCommit(0, 2, '99')
    const okBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(
      (b) => b.textContent?.trim() === 'OK'
    )!
    expect(okBtn).toBeTruthy()
    act(() => {
      okBtn.click()
    })
    await flushUi()
    expect((onChange.mock.calls.at(-1)![0] as SpreadsheetWorkbookData).sheets[0]!.cells.C1?.value).toBe(99)

    // 4. showErrorMessage: false commits silently without alert dialog
    await typeAndCommit(0, 3, '99')
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect((onChange.mock.calls.at(-1)![0] as SpreadsheetWorkbookData).sheets[0]!.cells.D1?.value).toBe(99)
  })

  it('highlights invalid cells when toggled via cell context menu and clears highlight when fixed', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Tasks',
          cells: {
            A1: { value: 5, display: '5' },
            A2: { value: 99, display: '99' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10,
          dataValidations: [
            {
              ranges: [{ startRow: 0, startCol: 0, endRow: 5, endCol: 0 }],
              type: 'whole',
              operator: 'between',
              formula1: '1',
              formula2: '10',
              allowBlank: true,
              showErrorMessage: false
            }
          ]
        }
      ]
    }
    renderEditor(wb)
    await flushUi()

    const cellA2 = host.querySelector<HTMLElement>('.sheet-cell[data-row="1"][data-col="0"]')!
    expect(cellA2.classList.contains('sheet-cell-invalid')).toBe(false)

    // Open cell context menu and click "Highlight invalid cells"
    act(() => {
      cellA2.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 50, clientY: 50 }))
    })
    await flushUi()
    const toggleItem = [...host.querySelectorAll<HTMLButtonElement>('.sheet-context-menu button')].find(
      (b) => b.textContent?.includes('Highlight invalid cells')
    )!
    expect(toggleItem).toBeTruthy()
    act(() => {
      toggleItem.click()
    })
    await flushUi()

    expect(
      host.querySelector('.sheet-cell[data-row="1"][data-col="0"]')?.classList.contains('sheet-cell-invalid')
    ).toBe(true)
    expect(
      host.querySelector('.sheet-cell[data-row="0"][data-col="0"]')?.classList.contains('sheet-cell-invalid')
    ).toBe(false)

    // Fix A2 -> highlight clears
    act(() => {
      cellA2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    await flushUi()
    const input = host.querySelector<HTMLInputElement>('.sheet-cell-editor')!
    act(() => {
      setNativeInputValue(input, '7')
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    expect(
      host.querySelector('.sheet-cell[data-row="1"][data-col="0"]')?.classList.contains('sheet-cell-invalid')
    ).toBe(false)
  })

  it('creates a new list rule via toolbar Validation dialog with Input Message and Error Alert', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Tasks',
          cells: { A1: { value: 'Status', display: 'Status' } },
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

    clickCell(host, 1, 0) // A2
    await flushUi()

    const valBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Data validation"]')
    expect(valBtn).toBeTruthy()
    act(() => {
      valBtn!.click()
    })
    await flushUi()

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog).toBeTruthy()

    // Select Allow = list
    const allowSelect = dialog!.querySelector<HTMLSelectElement>('select[aria-label="Allow"]')!
    act(() => {
      allowSelect.value = 'list'
      allowSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flushUi()

    // Inline form validation prevents saving empty source
    const saveBtn = [...dialog!.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Save'
    )!
    act(() => {
      saveBtn.click()
    })
    await flushUi()
    expect(dialog!.querySelector('[role="alert"]')).toBeTruthy()
    expect(onChange).not.toHaveBeenCalled()

    // Fill list source
    const sourceInput = dialog!.querySelector<HTMLInputElement>('input[aria-label="Source"]')!
    act(() => {
      setNativeInputValue(sourceInput, 'Open, In Progress, Done')
    })
    await flushUi()

    // Switch to Input Message tab
    const inputMsgTab = [...dialog!.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (b) => b.textContent?.trim() === 'Input Message'
    )!
    act(() => {
      inputMsgTab.click()
    })
    await flushUi()
    const showPromptCb = dialog!.querySelector<HTMLInputElement>(
      'input[aria-label="Show input message when cell is selected"]'
    )!
    act(() => {
      showPromptCb.click()
    })
    await flushUi()
    const promptTitleInput = dialog!.querySelector<HTMLInputElement>(
      'input[aria-label="Prompt title"]'
    )!
    act(() => {
      setNativeInputValue(promptTitleInput, 'Pick Status')
    })
    await flushUi()

    // Save
    act(() => {
      saveBtn.click()
    })
    await flushUi()

    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(onChange).toHaveBeenCalled()
    const updatedWb = onChange.mock.calls.at(-1)![0] as SpreadsheetWorkbookData
    expect(updatedWb.sheets[0]!.dataValidations).toHaveLength(1)
    expect(updatedWb.sheets[0]!.dataValidations![0]).toMatchObject({
      type: 'list',
      formula1: '"Open,In Progress,Done"',
      showDropDown: true,
      showInputMessage: true,
      promptTitle: 'Pick Status'
    })
    // Dropdown chevron appears immediately on A2
    expect(host.querySelector('button[aria-label="Open dropdown list"]')).toBeTruthy()
  })

  it('supports Apply to all other cells with the same settings, relative-formula anchor shifting, and Clear All', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: {},
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 60,
          colCount: 10,
          dataValidations: [
            {
              ranges: [{ startRow: 1, startCol: 0, endRow: 49, endCol: 0 }], // A2:A50
              type: 'custom',
              formula1: 'A2>0',
              allowBlank: true,
              showErrorMessage: true,
              errorStyle: 'stop'
            }
          ]
        }
      ]
    }
    const { onChange } = renderEditor(wb)
    await flushUi()

    // Click A5 (row 4, col 0) inside A2:A50 (Review Focus #4)
    clickCell(host, 4, 0)
    await flushUi()
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Data validation"]')!.click()
    })
    await flushUi()

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog).toBeTruthy()
    const applyAllCb = dialog.querySelector<HTMLInputElement>(
      'input[aria-label="Apply these changes to all other cells with the same settings"]'
    )!
    expect(applyAllCb).toBeTruthy()
    expect(applyAllCb.checked).toBe(false)

    // Unchecked -> formula shifted from anchor A2 to A5 (=A5>0) and badge shows A5
    const formulaInput = dialog.querySelector<HTMLInputElement>('input[aria-label="Formula"]')!
    expect(formulaInput.value).toBe('=A5>0')
    expect(dialog.textContent).toContain('A5')

    // Checked -> badge shows A2:A50 and formula switches back to =A2>0
    act(() => {
      applyAllCb.click()
    })
    await flushUi()
    expect(applyAllCb.checked).toBe(true)
    expect(formulaInput.value).toBe('=A2>0')
    expect(dialog.textContent).toContain('A2:A50')

    // Save with applyAll checked -> updates full A2:A50 rule in place without fragmenting
    act(() => {
      setNativeInputValue(formulaInput, '=A2>=10')
    })
    await flushUi()
    const saveBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Save'
    )!
    act(() => {
      saveBtn.click()
    })
    await flushUi()

    const afterApplyAll = onChange.mock.calls.at(-1)![0] as SpreadsheetWorkbookData
    expect(afterApplyAll.sheets[0]!.dataValidations).toHaveLength(1)
    expect(afterApplyAll.sheets[0]!.dataValidations![0]!.ranges).toEqual([
      { startRow: 1, startCol: 0, endRow: 49, endCol: 0 }
    ])
    expect(afterApplyAll.sheets[0]!.dataValidations![0]!.formula1).toBe('A2>=10')

    // Re-open on A5 with applyAll unchecked -> save only A5 with shifted formula A5>=10
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Data validation"]')!.click()
    })
    await flushUi()
    const dialog2 = document.querySelector<HTMLElement>('[role="dialog"]')!
    const formulaInput2 = dialog2.querySelector<HTMLInputElement>('input[aria-label="Formula"]')!
    expect(formulaInput2.value).toBe('=A5>=10')
    const saveBtn2 = [...dialog2.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Save'
    )!
    act(() => {
      saveBtn2.click()
    })
    await flushUi()
    const afterSubSave = onChange.mock.calls.at(-1)![0] as SpreadsheetWorkbookData
    expect(afterSubSave.sheets[0]!.dataValidations).toHaveLength(2)
    expect(afterSubSave.sheets[0]!.dataValidations![1]).toMatchObject({
      ranges: [{ startRow: 4, startCol: 0, endRow: 4, endCol: 0 }],
      formula1: 'A5>=10'
    })

    // Re-open on A5 and Clear All removes rule on A5, Undo restores it
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Data validation"]')!.click()
    })
    await flushUi()
    const dialog3 = document.querySelector<HTMLElement>('[role="dialog"]')!
    const clearBtn = [...dialog3.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Clear All'
    )!
    act(() => {
      clearBtn.click()
    })
    await flushUi()
    const afterClear = onChange.mock.calls.at(-1)![0] as SpreadsheetWorkbookData
    expect(afterClear.sheets[0]!.dataValidations).toHaveLength(1)

    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!.click()
    })
    await flushUi()
    const afterUndo = onChange.mock.calls.at(-1)![0] as SpreadsheetWorkbookData
    expect(afterUndo.sheets[0]!.dataValidations).toHaveLength(2)
  })

  it('uses valid theme CSS tokens, toggles chevron cleanly, closes dropdown on scroll, flips prompt near bottom, and resets formula on Allow change', async () => {
    // Critical #1: spreadsheet-editor.css must use --card / --fg (never undefined --bg-elevated / --surface / --text)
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
          cells: {},
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 40,
          colCount: 10,
          dataValidations: [
            {
              ranges: [{ startRow: 0, startCol: 0, endRow: 30, endCol: 0 }],
              type: 'list',
              formula1: '"Open,Closed"',
              allowBlank: true,
              showDropDown: true,
              showInputMessage: true,
              promptTitle: 'Status',
              prompt: 'Pick one'
            }
          ]
        }
      ]
    }
    renderEditor(wb)
    await flushUi()

    // Important #3: clicking chevron twice toggles dropdown open then closed
    clickCell(host, 0, 0)
    await flushUi()
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Open dropdown list"]')!
    act(() => {
      trigger.click()
    })
    await flushUi()
    expect(document.querySelector('[role="listbox"]')).toBeTruthy()
    act(() => {
      trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      trigger.click()
    })
    await flushUi()
    expect(document.querySelector('[role="listbox"]')).toBeNull()

    // Important #5: scrolling grid viewport closes open dropdown
    act(() => {
      trigger.click()
    })
    await flushUi()
    expect(document.querySelector('[role="listbox"]')).toBeTruthy()
    const viewport = host.querySelector<HTMLElement>('.sheet-grid-viewport')!
    act(() => {
      viewport.dispatchEvent(new Event('scroll', { bubbles: false }))
    })
    await flushUi()
    expect(document.querySelector('[role="listbox"]')).toBeNull()

    // Important #6: prompt flips above when active cell is near bottom of viewport (row 22 * 26px = 572px vs height 600px)
    clickCell(host, 22, 0)
    await flushUi()
    const promptEl = host.querySelector<HTMLElement>('.sheet-dv-prompt')!
    expect(promptEl).toBeTruthy()
    expect(promptEl.classList.contains('sheet-dv-prompt--above')).toBe(true)

    // Important #7: switching Allow from list to whole clears incompatible formula1
    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Data validation"]')!.click()
    })
    await flushUi()
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const allowSelect = dialog.querySelector<HTMLSelectElement>('select[aria-label="Allow"]')!
    act(() => {
      allowSelect.value = 'whole'
      allowSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flushUi()
    const minInput = dialog.querySelector<HTMLInputElement>('input[aria-label="Minimum"]')!
    expect(minInput.value).toBe('')
  })
})
