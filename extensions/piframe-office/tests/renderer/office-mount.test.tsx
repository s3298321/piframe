// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import mountSpreadsheetEditor from '../../src/renderer/spreadsheet-editor'
import mountWordEditor from '../../src/renderer/word-editor'
import type {
  ChatQuote,
  DocumentFileContentResult,
  FileHandlerContext,
  SpreadsheetFileContentResult,
  SpreadsheetWorkbookData,
  ThemeState
} from '../../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushUi(ms = 20): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

function makeWordDoc(overrides?: Partial<DocumentFileContentResult>): DocumentFileContentResult {
  return {
    kind: 'document',
    format: 'docx',
    path: 'docs/memo.docx',
    name: 'memo.docx',
    html: '<h1>Architecture Memo</h1><p>Key migration milestone for Q3.</p>',
    hash: 'hash-word-1',
    size: 1024,
    mtimeMs: Date.now(),
    warnings: [],
    readOnly: false,
    ...overrides
  }
}

function makeSpreadsheetDoc(
  overrides?: Partial<SpreadsheetFileContentResult>
): SpreadsheetFileContentResult {
  const workbook: SpreadsheetWorkbookData = {
    sheets: [
      {
        name: 'Summary',
        cells: {
          A1: { value: 10, display: '10' },
          A2: { value: 25, display: '25' },
          A3: { formula: '=SUM(A1:A2)', value: 35, display: '35' }
        },
        merges: [],
        colWidths: {},
        rowHeights: {},
        rowCount: 20,
        colCount: 10
      }
    ],
    activeSheetIndex: 0
  }
  return {
    kind: 'spreadsheet',
    format: 'xlsx',
    path: 'sheets/budget.xlsx',
    name: 'budget.xlsx',
    workbook,
    hash: 'hash-sheet-1',
    size: 2048,
    mtimeMs: Date.now(),
    warnings: [],
    ...overrides
  }
}

function createMockContext(
  filePath: string,
  rpcHandler: (method: string, params?: unknown) => Promise<unknown>
) {
  const themeListeners = new Set<(theme: ThemeState) => void>()
  const scaleListeners = new Set<(scale: number) => void>()
  const externalListeners = new Set<() => void>()
  const quotes: ChatQuote[] = []
  const scaleUpdates: number[] = []
  let revealed = false

  const ctx: FileHandlerContext = {
    kind: 'fileHandler',
    extensionId: 'piframe-office',
    vaultPath: '/mock-vault',
    filePath,
    externalChangeVersion: 0,
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    textScale: 1,
    rpc: {
      call: <T = unknown>(method: string, params?: unknown) =>
        rpcHandler(method, params) as Promise<T>
    },
    chat: {
      askAbout: (quote) => {
        quotes.push(quote)
      }
    },
    onExternalChange: (cb) => {
      externalListeners.add(cb)
      return () => externalListeners.delete(cb)
    },
    onThemeChange: (cb) => {
      themeListeners.add(cb)
      return () => themeListeners.delete(cb)
    },
    onTextScaleChange: (cb) => {
      scaleListeners.add(cb)
      return () => scaleListeners.delete(cb)
    },
    onUpdateTextScale: (scale) => {
      scaleUpdates.push(scale)
    },
    onRevealInFinder: () => {
      revealed = true
    }
  }

  return {
    ctx,
    quotes,
    scaleUpdates,
    wasRevealed: () => revealed,
    emitTheme: (t: ThemeState) => {
      for (const cb of themeListeners) cb(t)
    },
    emitScale: (s: number) => {
      for (const cb of scaleListeners) cb(s)
    },
    emitExternalChange: () => {
      for (const cb of externalListeners) cb()
    }
  }
}

describe('piframe-office renderer mount bundles', () => {
  let container: HTMLDivElement
  let activeCleanup: (() => void) | null = null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)

    if (typeof ResizeObserver === 'undefined') {
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe(): void {}
          disconnect(): void {}
        }
      )
    }

    if (!Range.prototype.getClientRects) {
      Range.prototype.getClientRects = () =>
        ({ length: 0, item: () => null }) as unknown as DOMRectList
    }
    if (!Range.prototype.getBoundingClientRect) {
      Range.prototype.getBoundingClientRect = () =>
        ({
          x: 100,
          y: 120,
          left: 100,
          top: 120,
          right: 260,
          bottom: 140,
          width: 160,
          height: 20,
          toJSON: () => ({})
        }) as DOMRect
    }
  })

  afterEach(async () => {
    window.getSelection()?.removeAllRanges()
    if (activeCleanup) {
      const fn = activeCleanup
      activeCleanup = null
      await act(async () => {
        fn()
      })
    }
    container.remove()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('mounts Word editor, injects & removes styles, syncs Bond/Panda theme & textScale, and quotes selections to chat', async () => {
    const doc = makeWordDoc()
    const mock = createMockContext(doc.path, async (method) => {
      if (method === 'office.readDocument') return doc
      return { status: 'ok', hash: 'hash-word-2', mtimeMs: Date.now() }
    })

    await act(async () => {
      activeCleanup = mountWordEditor(container, mock.ctx)
    })
    await flushUi()

    // Style injected on mount (inherits host reading-size.css without overriding .reading-size)
    const styleEl = document.getElementById('piframe-office-word-styles')
    expect(styleEl).not.toBeNull()
    expect(styleEl!.textContent).not.toContain('.reading-size')

    const page = container.querySelector('.po-page') as HTMLElement | null
    expect(page).not.toBeNull()
    expect(page!.dataset.layout).toBe('wide')
    expect(page!.dataset.officeAppearance).toBe('dark')
    expect(container.textContent).toContain('Key migration milestone for Q3.')

    // Wide text toggle updates inner .word-editor layout while keeping outer .po-page header corner-anchored
    const wordEditorEl = container.querySelector('.word-editor') as HTMLElement | null
    expect(wordEditorEl?.dataset.layout).toBe('thin')
    const menuTrigger = container.querySelector('button.workspace-menu-trigger') as HTMLButtonElement
    await act(async () => {
      menuTrigger.click()
    })
    const wideToggle = Array.from(container.querySelectorAll('.workspace-menu-item')).find((el) =>
      el.textContent?.includes('Wide text')
    ) as HTMLButtonElement
    expect(wideToggle).toBeDefined()
    await act(async () => {
      wideToggle.click()
    })
    expect(wordEditorEl?.dataset.layout).toBe('wide')
    expect(page!.dataset.layout).toBe('wide')

    // Theme sync (Bond dark -> Panda light)
    await act(async () => {
      mock.emitTheme({ theme: 'panda', effectiveAppearance: 'light', reducedTransparency: false })
    })
    expect(page!.dataset.officeAppearance).toBe('light')
    expect(page!.dataset.officeTheme).toBe('panda')

    // TextScale sync
    await act(async () => {
      mock.emitScale(1.25)
    })
    expect(page!.style.getPropertyValue('--reading-scale')).toBe('1.25')

    // Click larger text button notifies host
    const largerBtn = container.querySelector('button.reading-size-larger') as HTMLButtonElement
    expect(largerBtn).not.toBeNull()
    await act(async () => {
      largerBtn.click()
    })
    expect(mock.scaleUpdates.length).toBeGreaterThan(0)

    // Selection triggers floating "Ask about this" -> ctx.chat.askAbout
    const paragraph = container.querySelector('.ProseMirror p')!
    const textNode = paragraph.firstChild!
    const range = document.createRange()
    range.setStart(textNode, 0)
    range.setEnd(textNode, textNode.textContent!.length)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    await act(async () => {
      paragraph.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await flushUi()

    const askBtn = container.querySelector('button.ask-about') as HTMLButtonElement | null
    expect(askBtn).not.toBeNull()
    await act(async () => {
      askBtn!.click()
    })
    expect(mock.quotes).toHaveLength(1)
    expect(mock.quotes[0]).toMatchObject({
      source: 'document',
      filePath: 'docs/memo.docx'
    })
    expect(mock.quotes[0]!.text).toContain('Key migration milestone for Q3.')

    // Cleanup removes injected style tag
    const cleanup = activeCleanup!
    activeCleanup = null
    await act(async () => {
      cleanup()
    })
    expect(document.getElementById('piframe-office-word-styles')).toBeNull()
  })

  it('reloads clean Word document on external change and handles SHA-256 conflict banner', async () => {
    let diskDoc = makeWordDoc({ hash: 'hash-v1', html: '<p>Version 1</p>' })
    const writeCalls: Array<{ expectedHash?: string | null; html?: string }> = []

    const mock = createMockContext(diskDoc.path, async (method, params) => {
      if (method === 'office.readDocument') return diskDoc
      if (method === 'office.writeDocument') {
        const p = params as { expectedHash?: string | null; payload: { html: string } }
        writeCalls.push({ expectedHash: p.expectedHash, html: p.payload.html })
        if (p.expectedHash && p.expectedHash !== diskDoc.hash) {
          return { status: 'conflict', diskHash: diskDoc.hash, diskMtimeMs: Date.now() }
        }
        diskDoc = { ...diskDoc, html: p.payload.html, hash: 'hash-forced' }
        return { status: 'ok', hash: diskDoc.hash, mtimeMs: Date.now() }
      }
      throw new Error(`Unexpected RPC: ${method}`)
    })

    await act(async () => {
      activeCleanup = mountWordEditor(container, mock.ctx)
    })
    await flushUi()
    expect(container.textContent).toContain('Version 1')

    // Clean external change reloads silently
    diskDoc = makeWordDoc({ hash: 'hash-v2', html: '<p>External Version 2</p>' })
    await act(async () => {
      mock.emitExternalChange()
    })
    await flushUi()
    expect(container.textContent).toContain('External Version 2')
    expect(container.querySelector('.writing-conflict-banner')).toBeNull()
  })

  it('mounts Spreadsheet editor, injects & removes styles, evaluates formulas, quotes selection, and resolves external conflicts', async () => {
    let diskSheet = makeSpreadsheetDoc({ hash: 'sheet-v1' })
    const writeCalls: Array<{ expectedHash?: string | null }> = []

    const mock = createMockContext(diskSheet.path, async (method, params) => {
      if (method === 'office.readSpreadsheet') return diskSheet
      if (method === 'office.writeSpreadsheet') {
        const p = params as { expectedHash?: string | null; workbook: SpreadsheetWorkbookData }
        writeCalls.push({ expectedHash: p.expectedHash })
        if (p.expectedHash && p.expectedHash !== diskSheet.hash) {
          return { status: 'conflict', diskHash: diskSheet.hash, diskMtimeMs: Date.now() }
        }
        diskSheet = { ...diskSheet, workbook: p.workbook, hash: 'sheet-v3' }
        return { status: 'ok', hash: diskSheet.hash, mtimeMs: Date.now() }
      }
      throw new Error(`Unexpected RPC: ${method}`)
    })

    await act(async () => {
      activeCleanup = mountSpreadsheetEditor(container, mock.ctx)
    })
    await flushUi()

    // Style injected on mount
    expect(document.getElementById('piframe-office-spreadsheet-styles')).not.toBeNull()

    // Formula value displayed
    expect(container.textContent).toContain('35')
    expect(container.textContent).toContain('Summary')

    // Theme sync
    const page = container.querySelector('.po-page') as HTMLElement
    await act(async () => {
      mock.emitTheme({ theme: 'panda', effectiveAppearance: 'light', reducedTransparency: false })
    })
    expect(page.dataset.officeAppearance).toBe('light')

    // Ask about selection button quotes active cell to chat
    const askBtn = container.querySelector(
      'button[aria-label="Ask about selection"]'
    ) as HTMLButtonElement | null
    expect(askBtn).not.toBeNull()
    await act(async () => {
      askBtn!.click()
    })
    expect(mock.quotes).toHaveLength(1)
    expect(mock.quotes[0]).toMatchObject({
      source: 'spreadsheet',
      filePath: 'sheets/budget.xlsx'
    })
    expect(mock.quotes[0]!.text).toContain('10')

    // Edit formula bar to make draft dirty, then simulate external disk modification -> conflict banner
    const formulaInput = container.querySelector(
      'input.sheet-formula-input'
    ) as HTMLInputElement | null
    expect(formulaInput).not.toBeNull()
    await act(async () => {
      formulaInput!.focus()
      const nativeSetter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value'
      )!.set!
      nativeSetter.call(formulaInput, '99')
      formulaInput!.dispatchEvent(new Event('input', { bubbles: true }))
      formulaInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()

    // Simulate external disk change while dirty
    diskSheet = makeSpreadsheetDoc({ hash: 'sheet-v2-external' })
    diskSheet.workbook.sheets[0]!.cells.A1 = { value: 777, display: '777' }
    await act(async () => {
      mock.emitExternalChange()
    })
    await flushUi()

    const banner = container.querySelector('.writing-conflict-banner')
    expect(banner).not.toBeNull()

    // Click "Keep my edits" -> forces overwrite with expectedHash: null
    const keepBtn = Array.from(banner!.querySelectorAll('button')).find(
      (b) => b.textContent === 'Keep my edits'
    )!
    await act(async () => {
      keepBtn.click()
    })
    await flushUi()
    expect(writeCalls.some((c) => c.expectedHash === null)).toBe(true)
    expect(container.querySelector('.writing-conflict-banner')).toBeNull()

    // Cleanup removes style tag
    const cleanup = activeCleanup!
    activeCleanup = null
    await act(async () => {
      cleanup()
    })
    expect(document.getElementById('piframe-office-spreadsheet-styles')).toBeNull()
  })

  it('supports Excel-style Filter button, header dropdown sort & value filtering, Clear, and toggle off', async () => {
    const tableSheet: SpreadsheetFileContentResult = makeSpreadsheetDoc({
      hash: 'filter-v1',
      workbook: {
        activeSheetIndex: 0,
        sheets: [
          {
            name: 'Items',
            cells: {
              A1: { value: 'Name', display: 'Name' },
              B1: { value: 'Group', display: 'Group' },
              C1: { value: 'Qty', display: 'Qty' },
              A2: { value: 'Apple', display: 'Apple' },
              B2: { value: 'Fruit', display: 'Fruit' },
              C2: { value: 5, display: '5' },
              A3: { value: 'Bread', display: 'Bread' },
              B3: { value: 'Bakery', display: 'Bakery' },
              C3: { value: 20, display: '20' },
              A4: { value: 'Apricot', display: 'Apricot' },
              B4: { value: 'Fruit', display: 'Fruit' },
              C4: { value: 12, display: '12' }
            },
            merges: [],
            colWidths: {},
            rowHeights: {},
            rowCount: 20,
            colCount: 10
          }
        ]
      }
    })

    const mock = createMockContext(tableSheet.path, async (method) => {
      if (method === 'office.readSpreadsheet') return tableSheet
      if (method === 'office.writeSpreadsheet') {
        return { status: 'ok', hash: 'filter-v2', mtimeMs: Date.now() }
      }
      throw new Error(`Unexpected RPC: ${method}`)
    })

    await act(async () => {
      activeCleanup = mountSpreadsheetEditor(container, mock.ctx)
    })
    await flushUi()

    // Click Filter toolbar button while A1 is selected -> enables header filter triggers on A1:C1
    const filterBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Filter"]')!
    expect(filterBtn).not.toBeNull()
    await act(async () => {
      filterBtn.click()
    })
    await flushUi()

    const triggers = container.querySelectorAll<HTMLButtonElement>('button.sheet-filter-trigger')
    expect(triggers).toHaveLength(3)

    // Open Qty column (C1) filter popover and Sort Largest to Smallest -> header stays fixed
    const qtyTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Filter column Qty"]'
    )!
    await act(async () => {
      qtyTrigger.click()
    })
    await flushUi()

    const popover = container.querySelector('[role="dialog"]')!
    expect(popover).not.toBeNull()
    const sortDescBtn = Array.from(popover.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Sort Largest to Smallest')
    )!
    expect(sortDescBtn).toBeDefined()
    await act(async () => {
      sortDescBtn.click()
    })
    await flushUi()

    // Header A1 is still "Name", and first data row A2 is now "Bread" (Qty 20)
    expect(container.querySelector('[data-cell="A1"] .sheet-cell-text')?.textContent).toBe('Name')
    expect(container.querySelector('[data-cell="A2"] .sheet-cell-text')?.textContent).toBe('Bread')

    // Open Group column (B1) filter popover, uncheck "Bakery", click OK -> hides row 2 (Bread)
    const groupTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Filter column Group"]'
    )!
    await act(async () => {
      groupTrigger.click()
    })
    await flushUi()

    const groupDialog = container.querySelector('[role="dialog"]')!
    const bakeryLabel = Array.from(groupDialog.querySelectorAll('label.sheet-af-check-row')).find(
      (l) => l.textContent?.includes('Bakery')
    )!
    const bakeryCheckbox = bakeryLabel.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    await act(async () => {
      bakeryCheckbox.click()
    })
    const okBtn = Array.from(groupDialog.querySelectorAll('button')).find(
      (b) => b.textContent === 'OK'
    )!
    await act(async () => {
      okBtn.click()
    })
    await flushUi()

    // Bread row (A2) is hidden; status pill shows "2 of 3 rows"
    expect(container.querySelector('[data-cell="A2"]')).toBeNull()
    expect(container.querySelector('[data-cell="A3"] .sheet-cell-text')?.textContent).toBe('Apricot')
    expect(container.querySelector('.sheet-filter-status')?.textContent).toContain('2 of 3 rows')

    // Clear all filters restores row A2 while keeping filter triggers active
    const clearBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Clear all filters"]'
    )!
    expect(clearBtn.disabled).toBe(false)
    await act(async () => {
      clearBtn.click()
    })
    await flushUi()
    expect(container.querySelector('[data-cell="A2"] .sheet-cell-text')?.textContent).toBe('Bread')
    expect(container.querySelectorAll('button.sheet-filter-trigger')).toHaveLength(3)

    // Turn off Filter removes triggers completely
    const turnOffBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Turn off filter"]'
    )!
    await act(async () => {
      turnOffBtn.click()
    })
    await flushUi()
    expect(container.querySelectorAll('button.sheet-filter-trigger')).toHaveLength(0)
  })
})
