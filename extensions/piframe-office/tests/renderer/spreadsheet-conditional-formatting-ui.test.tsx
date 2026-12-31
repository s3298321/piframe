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

describe('SpreadsheetEditor Conditional Formatting UI', () => {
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
      path: 'cf.xlsx',
      name: 'cf.xlsx',
      format: 'xlsx',
      hash: 'cf-hash',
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

  it('renders tri-state differential overrides, colorScale auto contrast, simultaneous dataBar + iconSet without zIndex trap, and showValue:false (Review Focus #2 & #4)', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'KPI',
          cells: {
            A1: { value: 90, display: '90', style: { bold: true, underline: true } },
            A2: { value: 5, display: '5' },
            B1: { value: 80, display: '80' },
            C1: { value: 60, display: '60' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10,
          conditionalFormats: [
            {
              id: 'cf-tri',
              ranges: [{ startRow: 0, startCol: 0, endRow: 0, endCol: 0 }],
              priority: 1,
              type: 'cellIs',
              operator: 'greaterThan',
              formula1: '50',
              style: { bold: false, underline: false, fill: '#FFC7CE', color: '#9C0006' }
            },
            {
              id: 'cf-scale',
              ranges: [{ startRow: 1, startCol: 0, endRow: 1, endCol: 0 }],
              priority: 2,
              type: 'colorScale',
              colorScale: [
                { type: 'num', value: '0', color: '#000000' },
                { type: 'num', value: '100', color: '#FFFFFF' }
              ]
            },
            {
              id: 'cf-bar',
              ranges: [{ startRow: 0, startCol: 1, endRow: 0, endCol: 1 }],
              priority: 3,
              type: 'dataBar',
              dataBar: { min: { type: 'num', value: '0' }, max: { type: 'num', value: '100' }, color: '#2563EB' }
            },
            {
              id: 'cf-icon',
              ranges: [{ startRow: 0, startCol: 1, endRow: 0, endCol: 1 }],
              priority: 4,
              type: 'iconSet',
              iconSet: {
                name: '3TrafficLights1',
                thresholds: [
                  { type: 'num', value: '30' },
                  { type: 'num', value: '70' }
                ]
              }
            },
            {
              id: 'cf-bar-hide',
              ranges: [{ startRow: 0, startCol: 2, endRow: 0, endCol: 2 }],
              priority: 5,
              type: 'dataBar',
              dataBar: {
                min: { type: 'num', value: '0' },
                max: { type: 'num', value: '100' },
                color: '#16A34A',
                showValue: false
              }
            }
          ]
        }
      ]
    }
    renderEditor(wb)
    await flushUi()

    // Review Focus #2: A1 tri-state bold:false & underline:false override base bold+underline
    const a1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="0"]')!
    expect(a1.style.fontWeight).toBe('')
    expect(a1.style.textDecoration).toBe('')
    expect(a1.style.backgroundColor).toBe('rgb(255, 199, 206)')
    expect(a1.style.color).toBe('rgb(156, 0, 6)')

    // A2 dark colorScale gets light autoContrastText (#F8FAFC -> rgb(248, 250, 252))
    const a2 = host.querySelector<HTMLElement>('.sheet-cell[data-row="1"][data-col="0"]')!
    expect(a2.style.color).toBe('rgb(248, 250, 252)')

    // Review Focus #4: B1 renders BOTH .sheet-cf-databar AND .sheet-cf-icon with zIndex === ''
    const b1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="1"]')!
    expect(b1.style.zIndex).toBe('')
    const bar = b1.querySelector<HTMLElement>('.sheet-cf-databar')
    expect(bar).toBeTruthy()
    expect(bar!.style.width).toBe('80%')
    expect(b1.querySelector('.sheet-cf-icon svg')).toBeTruthy()
    expect(b1.querySelector('.sheet-cell-text')?.textContent).toBe('80')

    // C1 has showValue:false -> text hidden while bar renders
    const c1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="2"]')!
    expect(c1.querySelector('.sheet-cf-databar')).toBeTruthy()
    expect(c1.querySelector('.sheet-cell-text')?.textContent ?? '').toBe('')
  })

  it('manages conditional formatting rules (add, reorder, stopIfTrue, delete, clear, Undo) via ConditionalFormatDialog', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sales',
          cells: {
            A1: { value: 20, display: '20' },
            A2: { value: 85, display: '85' }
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

    // Select A1:A2
    const a1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="0"]')!
    const a2 = host.querySelector<HTMLElement>('.sheet-cell[data-row="1"][data-col="0"]')!
    act(() => {
      a1.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      a2.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))
    })
    await flushUi()

    // Open Conditional Formatting dialog via toolbar
    const cfBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Conditional formatting"]')!
    expect(cfBtn).toBeTruthy()
    act(() => {
      cfBtn.click()
    })
    await flushUi()

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog).toBeTruthy()

    // Click "+ New Rule"
    const newBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('New Rule')
    )!
    expect(newBtn).toBeTruthy()
    act(() => {
      newBtn.click()
    })
    await flushUi()

    // Default rule type is cellIs; set operator greaterThan and formula1 "50", save
    const opSel = dialog.querySelector<HTMLSelectElement>('select[aria-label="Condition operator"]')!
    setInputValue(opSel, 'greaterThan')
    const valInput = dialog.querySelector<HTMLInputElement>('input[aria-label="Condition value"]')!
    setInputValue(valInput, '50')
    await flushUi()

    const saveRuleBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Save Rule'
    )!
    act(() => {
      saveRuleBtn.click()
    })
    await flushUi()

    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.conditionalFormats).toHaveLength(1)
    // A2 (85 > 50) immediately renders with preset Light Red Fill (#FFC7CE)
    expect(a2.style.backgroundColor).toBe('rgb(255, 199, 206)')

    // Add a second rule: Data Bar
    const newBtn2 = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('New Rule')
    )!
    act(() => {
      newBtn2.click()
    })
    await flushUi()
    const typeSel = dialog.querySelector<HTMLSelectElement>('select[aria-label="Rule type"]')!
    setInputValue(typeSel, 'dataBar')
    await flushUi()
    const saveRuleBtn2 = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Save Rule'
    )!
    act(() => {
      saveRuleBtn2.click()
    })
    await flushUi()

    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.conditionalFormats).toHaveLength(2)
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.conditionalFormats![0]!.type).toBe('dataBar')

    // Move first rule down -> cellIs moves back to priority 1
    const moveDownBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Move rule down"]')!
    act(() => {
      moveDownBtn.click()
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.conditionalFormats![0]!.type).toBe('cellIs')

    // Toggle Stop if true on first rule
    const stopCheckbox = dialog.querySelector<HTMLInputElement>('input[aria-label="Stop if true"]')!
    act(() => {
      stopCheckbox.click()
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.conditionalFormats![0]!.stopIfTrue).toBe(true)

    // Delete first rule
    const delBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Delete rule"]')!
    act(() => {
      delBtn.click()
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.conditionalFormats).toHaveLength(1)

    // Clear selection rules, close dialog, Undo restores cleared rule
    const clearSelBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Clear Selection')
    )!
    act(() => {
      clearSelBtn.click()
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.conditionalFormats).toBeUndefined()

    const closeBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Close'
    )!
    act(() => {
      closeBtn.click()
    })
    await flushUi()

    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!.click()
    })
    await flushUi()
    expect(onChange.mock.calls.at(-1)![0].sheets[0]!.conditionalFormats).toHaveLength(1)
  })

  it('opens dialog from cell context menu and uses only valid Bond/Panda CSS tokens', async () => {
    const css = readFileSync(
      path.resolve(__dirname, '../../src/renderer/components/spreadsheet-editor.css'),
      'utf8'
    )
    expect(css).toContain('.sheet-cf-databar')
    expect(css).toContain('.sheet-cf-icon')
    expect(css).not.toContain('--bg-elevated')
    expect(css).not.toContain('--surface')
    expect(css).not.toContain('var(--text)')

    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: { A1: { value: 10, display: '10' } },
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

    const a1 = host.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="0"]')!
    act(() => {
      a1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 80, clientY: 80 }))
    })
    await flushUi()

    const cfMenuItem = [...host.querySelectorAll<HTMLButtonElement>('.sheet-context-menu button')].find(
      (b) => b.textContent?.trim() === 'Conditional Formatting…'
    )!
    expect(cfMenuItem).toBeTruthy()
    act(() => {
      cfMenuItem.click()
    })
    await flushUi()
    expect(document.querySelector('[role="dialog"]')).toBeTruthy()
  })

  it('preserves custom thresholds/borders/numFmt/colorScale/dataBar bounds on Edit and allows unchecking flags or switching rule type cleanly (Review Fix #2)', async () => {
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'EditTest',
          cells: { A1: { value: 50, display: '50' } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 20,
          colCount: 10,
          conditionalFormats: [
            {
              id: 'cf-icon-custom',
              ranges: [{ startRow: 0, startCol: 0, endRow: 4, endCol: 0 }],
              priority: 1,
              type: 'iconSet',
              iconSet: {
                name: '3Arrows',
                thresholds: [
                  { type: 'num', value: '10', gte: false },
                  { type: 'num', value: '90', gte: true }
                ]
              }
            },
            {
              id: 'cf-styled',
              ranges: [{ startRow: 0, startCol: 0, endRow: 4, endCol: 0 }],
              priority: 2,
              stopIfTrue: true,
              type: 'top10',
              rank: 5,
              percent: true,
              bottom: true,
              style: {
                fill: '#FFC7CE',
                borders: { bottom: { style: 'double', color: '#9C0006' } },
                numFmt: '$#,##0'
              }
            }
          ]
        }
      ]
    }
    const onChange = vi.fn<(next: SpreadsheetWorkbookData) => void>()
    renderEditor(wb, onChange)
    await flushUi()

    act(() => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Conditional formatting"]')!.click()
    })
    await flushUi()
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!

    // 1. Edit custom iconSet -> toggle Reverse icon order -> custom numeric thresholds MUST survive!
    const editButtons = [...dialog.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent?.trim() === 'Edit'
    )
    act(() => {
      editButtons[0]!.click()
    })
    await flushUi()
    const revCheckbox = [...dialog.querySelectorAll<HTMLLabelElement>('label')]
      .find((l) => l.textContent?.includes('Reverse icon order'))!
      .querySelector<HTMLInputElement>('input')!
    act(() => {
      revCheckbox.click()
    })
    await flushUi()
    act(() => {
      ;[...dialog.querySelectorAll<HTMLButtonElement>('button')]
        .find((b) => b.textContent?.trim() === 'Save Rule')!
        .click()
    })
    await flushUi()
    const savedIcon = onChange.mock.calls.at(-1)![0].sheets[0]!.conditionalFormats![0]!
    expect(savedIcon.iconSet).toEqual({
      name: '3Arrows',
      thresholds: [
        { type: 'num', value: '10', gte: false },
        { type: 'num', value: '90', gte: true }
      ],
      reverse: true
    })

    // 2. Edit top10 rule -> uncheck Percent, switch Bottom->Top, uncheck Stop if true -> borders/numFmt survive & flags clear!
    const editButtons2 = [...dialog.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent?.trim() === 'Edit'
    )
    act(() => {
      editButtons2[1]!.click()
    })
    await flushUi()
    setInputValue(dialog.querySelector<HTMLSelectElement>('select[aria-label="Top or bottom"]')!, 'top')
    const pctCb = [...dialog.querySelectorAll<HTMLLabelElement>('label')]
      .find((l) => l.textContent?.includes('Percent (%)'))!
      .querySelector<HTMLInputElement>('input')!
    const stopCb = [...dialog.querySelectorAll<HTMLLabelElement>('label')]
      .find((l) => l.textContent?.includes('Stop if true'))!
      .querySelector<HTMLInputElement>('input')!
    act(() => {
      pctCb.click()
      stopCb.click()
    })
    await flushUi()
    act(() => {
      ;[...dialog.querySelectorAll<HTMLButtonElement>('button')]
        .find((b) => b.textContent?.trim() === 'Save Rule')!
        .click()
    })
    await flushUi()
    const savedTop = onChange.mock.calls.at(-1)![0].sheets[0]!.conditionalFormats![1]!
    expect(savedTop.bottom).toBeUndefined()
    expect(savedTop.percent).toBeUndefined()
    expect(savedTop.stopIfTrue).toBeUndefined()
    expect(savedTop.style?.borders?.bottom?.style).toBe('double')
    expect(savedTop.style?.numFmt).toBe('$#,##0')
  })
})
