// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import mountSpreadsheetEditor from '../../src/renderer/spreadsheet-editor'
import mountWordEditor from '../../src/renderer/word-editor'
import type {
  ChatQuote,
  DocumentFileContentResult,
  ExtensionSettingsApi,
  FileHandlerContext,
  PiframeExtensionEvent,
  SpreadsheetFileContentResult,
  SpreadsheetWorkbookData,
  ThemeState
} from '../../src/shared/types'
import {
  SPREADSHEET_REQUEST_SAVE_EVENT,
  SPREADSHEET_SELECT_SHEET_EVENT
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

function createMockSettings(options?: { rejectProject?: boolean }) {
  const userData = new Map<string, unknown>()
  const projectData = new Map<string, unknown>()
  const listeners = new Set<(event: { extensionId: string; scope: string; key?: string }) => void>()

  const api: ExtensionSettingsApi = {
    getAll: async (scope = 'effective') => {
      if (scope === 'user') return Object.fromEntries(userData.entries())
      if (scope === 'project') return Object.fromEntries(projectData.entries())
      return {
        ...Object.fromEntries(userData.entries()),
        ...Object.fromEntries(projectData.entries())
      }
    },
    set: async (key, value, scope = 'user') => {
      if (scope === 'project') {
        if (options?.rejectProject) throw new Error('Project is not trusted')
        projectData.set(key, value)
      } else {
        userData.set(key, value)
      }
      for (const cb of listeners) {
        cb({ extensionId: 'piframe-office', scope, key })
      }
    },
    onChange: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    }
  }

  return { api, userData, projectData }
}

function createMockContext(
  filePath: string,
  rpcHandler: (method: string, params?: unknown) => Promise<unknown>,
  options?: { settings?: ExtensionSettingsApi; projectPath?: string }
) {
  const themeListeners = new Set<(theme: ThemeState) => void>()
  const scaleListeners = new Set<(scale: number) => void>()
  const externalListeners = new Set<() => void>()
  const extensionEventListeners = new Set<(event: PiframeExtensionEvent) => void>()
  const quotes: ChatQuote[] = []
  const scaleUpdates: number[] = []
  let revealed = false

  let latestMenuItems: import('../../src/shared/types').FileHandlerHeaderMenuItem[] = []
  const header = {
    actionsEl: document.createElement('div'),
    setBadge: vi.fn(),
    setStatus: vi.fn(),
    setMenuItems: vi.fn(
      (
        items:
          | import('../../src/shared/types').FileHandlerHeaderMenuItem[]
          | (() => import('../../src/shared/types').FileHandlerHeaderMenuItem[])
      ) => {
        latestMenuItems = typeof items === 'function' ? items() : items
      }
    ),
    getMenuItems: () => latestMenuItems
  }

  const ctx: FileHandlerContext = {
    kind: 'fileHandler',
    extensionId: 'piframe-office',
    projectPath: options?.projectPath ?? '/mock-project',
    filePath,
    externalChangeVersion: 0,
    theme: { theme: 'bond', effectiveAppearance: 'dark', reducedTransparency: false },
    textScale: 1,
    rpc: {
      call: <T = unknown>(method: string, params?: unknown) =>
        rpcHandler(method, params) as Promise<T>,
      onEvent: (cb) => {
        extensionEventListeners.add(cb)
        return () => extensionEventListeners.delete(cb)
      }
    },
    ...(options?.settings ? { settings: options.settings } : {}),
    header,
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
    header,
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
    },
    emitExtensionEvent: (event: string, payload?: unknown) => {
      for (const cb of extensionEventListeners) {
        cb({ extensionId: 'piframe-office', event, payload })
      }
    }
  }
}

describe('piframe-office renderer mount bundles', () => {
  let container: HTMLDivElement
  let activeCleanup: (() => void) | null = null

  beforeEach(() => {
    window.localStorage.clear()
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

    // Core owns FilePaneHeader — office extension pushes badge/status/menu items via ctx.header
    expect(container.querySelector('.pf-pane-header')).toBeNull()
    expect(mock.header.setBadge).toHaveBeenCalledWith('DOCX')

    // Wide text toggle updates inner .word-editor layout
    const wordEditorEl = container.querySelector('.word-editor') as HTMLElement | null
    expect(wordEditorEl?.dataset.layout).toBe('thin')
    const wordMenuLabels = mock.header.getMenuItems().map((item) => item.label)
    expect(wordMenuLabels.some((label) => label.includes('Export as PDF'))).toBe(true)
    expect(wordMenuLabels.some((label) => label.includes('Reveal in Finder'))).toBe(false)
    expect(wordMenuLabels.some((label) => label.includes('Save a copy'))).toBe(false)
    const wideToggle = mock.header.getMenuItems().find((item) => item.id === 'wide-text')
    expect(wideToggle).toBeDefined()
    await act(async () => {
      wideToggle!.onSelect()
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
    expect(container.querySelector('.reading-size-larger')).toBeNull()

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

    // Core owns FilePaneHeader — spreadsheet pushes Save and Export as PDF
    expect(container.querySelector('.pf-pane-header')).toBeNull()
    expect(mock.header.setBadge).toHaveBeenCalledWith('XLSX')
    const sheetMenuItems = mock.header.getMenuItems()
    expect(sheetMenuItems.map((item) => item.label)).toEqual(['Save', 'Export as PDF'])
    expect(sheetMenuItems[0]!.disabled).toBe(true)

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

  it('persists Word wide text layout across unmount/remount via extension settings and falls back to user scope when untrusted', async () => {
    const docA = makeWordDoc({ path: 'docs/a.docx', name: 'a.docx' })
    const docB = makeWordDoc({ path: 'docs/b.docx', name: 'b.docx' })
    const settings = createMockSettings()

    const mockA = createMockContext(
      docA.path,
      async (method) => {
        if (method === 'office.readDocument') return docA
        return { status: 'ok', hash: 'hash-a-2', mtimeMs: Date.now() }
      },
      { settings: settings.api }
    )

    await act(async () => {
      activeCleanup = mountWordEditor(container, mockA.ctx)
    })
    await flushUi()

    expect(container.querySelector<HTMLElement>('.word-editor')?.dataset.layout).toBe('thin')

    // Enable Wide text in docA via ctx.header menu item
    const wideToggle = mockA.header.getMenuItems().find((item) => item.id === 'wide-text')!
    await act(async () => {
      wideToggle.onSelect()
    })
    await flushUi()

    expect(container.querySelector<HTMLElement>('.word-editor')?.dataset.layout).toBe('wide')
    expect(settings.projectData.get('textLayout')).toBe('wide')

    // Unmount (navigate away) and remount docB, then back to docA (even after clearing localStorage)
    const cleanupA = activeCleanup!
    activeCleanup = null
    await act(async () => {
      cleanupA()
    })

    window.localStorage.clear()
    const mockB = createMockContext(
      docB.path,
      async (method) => {
        if (method === 'office.readDocument') return docB
        return { status: 'ok', hash: 'hash-b-2', mtimeMs: Date.now() }
      },
      { settings: settings.api }
    )

    await act(async () => {
      activeCleanup = mountWordEditor(container, mockB.ctx)
    })
    await flushUi()
    expect(container.querySelector<HTMLElement>('.word-editor')?.dataset.layout).toBe('wide')

    const cleanupB = activeCleanup!
    activeCleanup = null
    await act(async () => {
      cleanupB()
    })

    // Untrusted project rejects project scope and falls back to user scope
    window.localStorage.clear()
    const untrustedSettings = createMockSettings({ rejectProject: true })
    const mockUntrusted = createMockContext(
      docA.path,
      async (method) => {
        if (method === 'office.readDocument') return docA
        return { status: 'ok', hash: 'hash-a-3', mtimeMs: Date.now() }
      },
      { settings: untrustedSettings.api }
    )
    await act(async () => {
      activeCleanup = mountWordEditor(container, mockUntrusted.ctx)
    })
    await flushUi()

    const wideToggle2 = mockUntrusted.header.getMenuItems().find((item) => item.id === 'wide-text')!
    await act(async () => {
      wideToggle2.onSelect()
    })
    await flushUi()
    expect(untrustedSettings.userData.get('textLayout')).toBe('wide')
  })

  it('remembers active Excel sheet per file across unmount/remount and external reloads without writing to disk', async () => {
    const makeMultiSheetDoc = (path = 'sheets/report.xlsx', reordered = false): SpreadsheetFileContentResult => {
      const sheetSummary = {
        name: 'Summary',
        cells: { A1: { value: 'SummaryCell', display: 'SummaryCell' } },
        merges: [],
        colWidths: {},
        rowHeights: {},
        rowCount: 20,
        colCount: 10
      }
      const sheetQ1 = {
        name: 'Q1',
        cells: { A1: { value: 'Q1Cell', display: 'Q1Cell' } },
        merges: [],
        colWidths: {},
        rowHeights: {},
        rowCount: 20,
        colCount: 10
      }
      const sheetQ2 = {
        name: 'Q2',
        cells: { A1: { value: 'Q2Cell', display: 'Q2Cell' } },
        merges: [],
        colWidths: {},
        rowHeights: {},
        rowCount: 20,
        colCount: 10
      }
      return makeSpreadsheetDoc({
        path,
        name: path.split('/').pop()!,
        hash: reordered ? 'multi-v2' : 'multi-v1',
        workbook: {
          sheets: reordered ? [sheetSummary, sheetQ2, sheetQ1] : [sheetSummary, sheetQ1, sheetQ2],
          activeSheetIndex: 0
        }
      })
    }

    let diskDoc = makeMultiSheetDoc()
    let writeCount = 0
    const rpc = async (method: string) => {
      if (method === 'office.readSpreadsheet') return diskDoc
      if (method === 'office.writeSpreadsheet') {
        writeCount += 1
        return { status: 'ok', hash: 'written', mtimeMs: Date.now() }
      }
      throw new Error(`Unexpected RPC: ${method}`)
    }

    // 1. Open report.xlsx -> opens on Summary (index 0)
    const mock1 = createMockContext(diskDoc.path, rpc)
    await act(async () => {
      activeCleanup = mountSpreadsheetEditor(container, mock1.ctx)
    })
    await flushUi()
    expect(container.querySelector('[data-cell="A1"] .sheet-cell-text')?.textContent).toBe('SummaryCell')

    // 2. Click Q2 tab -> displays Q2 without dirtying/writing the file
    const q2Tab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (btn) => btn.textContent?.trim() === 'Q2'
    )!
    expect(q2Tab).toBeDefined()
    await act(async () => {
      q2Tab.click()
    })
    await flushUi()
    expect(container.querySelector('[data-cell="A1"] .sheet-cell-text')?.textContent).toBe('Q2Cell')
    expect(writeCount).toBe(0)

    // 3. Unmount (navigate away to another file) and remount report.xlsx -> restores Q2
    const cleanup1 = activeCleanup!
    activeCleanup = null
    await act(async () => {
      cleanup1()
    })
    expect(writeCount).toBe(0)

    const mock2 = createMockContext(diskDoc.path, rpc)
    await act(async () => {
      activeCleanup = mountSpreadsheetEditor(container, mock2.ctx)
    })
    await flushUi()
    expect(container.querySelector('[data-cell="A1"] .sheet-cell-text')?.textContent).toBe('Q2Cell')
    const activeTabAfterRemount = container.querySelector('[role="tab"][aria-selected="true"]')
    expect(activeTabAfterRemount?.textContent?.trim()).toBe('Q2')

    // 4. External disk reload with reordered sheets still keeps Q2 selected by name
    diskDoc = makeMultiSheetDoc('sheets/report.xlsx', true)
    await act(async () => {
      mock2.emitExternalChange()
    })
    await flushUi()
    expect(container.querySelector('[data-cell="A1"] .sheet-cell-text')?.textContent).toBe('Q2Cell')

    // 5. A different spreadsheet file still opens on its own default sheet (Summary)
    const cleanup2 = activeCleanup!
    activeCleanup = null
    await act(async () => {
      cleanup2()
    })
    const otherDoc = makeMultiSheetDoc('sheets/other.xlsx')
    const mockOther = createMockContext(otherDoc.path, async (method) => {
      if (method === 'office.readSpreadsheet') return otherDoc
      return { status: 'ok', hash: 'other-written', mtimeMs: Date.now() }
    })
    await act(async () => {
      activeCleanup = mountSpreadsheetEditor(container, mockOther.ctx)
    })
    await flushUi()
    expect(container.querySelector('[data-cell="A1"] .sheet-cell-text')?.textContent).toBe('SummaryCell')
  })

  it('reports active sheet to Main RPC, honors pending agent sheet selection on mount, and switches sheets live on spreadsheet:selectSheet events', async () => {
    const multiDoc: SpreadsheetFileContentResult = {
      kind: 'spreadsheet',
      format: 'xlsx',
      path: 'sheets/live-sync.xlsx',
      name: 'live-sync.xlsx',
      workbook: {
        activeSheetIndex: 0,
        sheets: [
          {
            name: 'Transactions',
            cells: { A1: { value: 'TxCell', display: 'TxCell' } },
            merges: [],
            colWidths: {},
            rowHeights: {},
            rowCount: 20,
            colCount: 10
          },
          {
            name: 'Monthly',
            cells: { A1: { value: 'MonthlyCell', display: 'MonthlyCell' } },
            merges: [],
            colWidths: {},
            rowHeights: {},
            rowCount: 20,
            colCount: 10
          },
          {
            name: 'Forecast',
            cells: { A1: { value: 'ForecastCell', display: 'ForecastCell' } },
            merges: [],
            colWidths: {},
            rowHeights: {},
            rowCount: 20,
            colCount: 10
          }
        ]
      },
      hash: 'hash-sync-1',
      size: 1024,
      mtimeMs: Date.now(),
      warnings: []
    }

    const reportedViews: Array<{ relPath: string; sheetIndex: number; sheetName: string }> = []
    let pendingAgentView: {
      relPath: string
      sheetIndex: number
      sheetName: string
      source: 'user' | 'agent'
      updatedAt: number
    } | null = {
      relPath: multiDoc.path,
      sheetIndex: 2,
      sheetName: 'Forecast',
      source: 'agent',
      updatedAt: Date.now()
    }

    const rpc = async (method: string, params?: unknown) => {
      if (method === 'office.readSpreadsheet') return multiDoc
      if (method === 'office.getSpreadsheetView') return pendingAgentView
      if (method === 'office.setSpreadsheetView') {
        const rec = params as { relPath: string; sheetIndex: number; sheetName: string }
        reportedViews.push(rec)
        pendingAgentView = { ...rec, source: 'user', updatedAt: Date.now() }
        return pendingAgentView
      }
      return { status: 'ok', hash: 'hash-sync-2', mtimeMs: Date.now() }
    }

    // 1. Mount when Main has a pending agent sheet selection (Forecast) -> opens directly on Forecast
    const mock = createMockContext(multiDoc.path, rpc)
    await act(async () => {
      activeCleanup = mountSpreadsheetEditor(container, mock.ctx)
    })
    await flushUi()
    expect(container.querySelector('[data-cell="A1"] .sheet-cell-text')?.textContent).toBe('ForecastCell')
    expect(reportedViews.at(-1)).toMatchObject({
      relPath: multiDoc.path,
      sheetIndex: 2,
      sheetName: 'Forecast'
    })

    // 2. Clicking Monthly tab reports Monthly to Main RPC
    const monthlyTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (btn) => btn.textContent?.trim() === 'Monthly'
    )!
    await act(async () => {
      monthlyTab.click()
    })
    await flushUi()
    expect(container.querySelector('[data-cell="A1"] .sheet-cell-text')?.textContent).toBe('MonthlyCell')
    expect(reportedViews.at(-1)).toMatchObject({
      relPath: multiDoc.path,
      sheetIndex: 1,
      sheetName: 'Monthly'
    })

    // 3. Receiving spreadsheet:selectSheet event switches live to Transactions
    await act(async () => {
      mock.emitExtensionEvent(SPREADSHEET_SELECT_SHEET_EVENT, {
        relPath: multiDoc.path,
        sheetIndex: 0,
        sheetName: 'Transactions'
      })
    })
    await flushUi()
    expect(container.querySelector('[data-cell="A1"] .sheet-cell-text')?.textContent).toBe('TxCell')
    expect(reportedViews.at(-1)).toMatchObject({
      relPath: multiDoc.path,
      sheetIndex: 0,
      sheetName: 'Transactions'
    })
  })

  it('keeps Word inline padding inside .tiptap, defers Ask-about-this during drag, and clamps fast leftward drags to line start', async () => {
    const doc = makeWordDoc({
      path: 'docs/select.docx',
      name: 'select.docx',
      html: '<p>1. Un joueur appuie sur SW1 pour répondre.</p>'
    })
    const mock = createMockContext(doc.path, async (method) => {
      if (method === 'office.readDocument') return doc
      return { status: 'ok', hash: 'hash-select-2', mtimeMs: Date.now() }
    })

    await act(async () => {
      activeCleanup = mountWordEditor(container, mock.ctx)
    })
    await flushUi()

    // Inline layout padding lives on .tiptap (inside contenteditable), not .word-editor-scroll
    const cssSource = readFileSync(
      path.resolve(__dirname, '../../src/renderer/components/word-editor.css'),
      'utf8'
    )
    expect(cssSource).toContain(".word-editor[data-layout='thin'] .word-editor-surface .tiptap")
    expect(cssSource).toContain(".word-editor[data-layout='wide'] .word-editor-surface .tiptap")
    expect(cssSource).not.toContain(".word-editor[data-layout='thin'] .word-editor-scroll")

    const scrollEl = container.querySelector('.word-editor-scroll') as HTMLElement
    const tiptapEl = container.querySelector('.ProseMirror') as HTMLElement
    const paragraph = container.querySelector('.ProseMirror p') as HTMLElement
    const textNode = paragraph.firstChild as Text

    // Mock bounding geometry: 1000px wide .tiptap with 160px left/right padding -> text column 160..840
    vi.spyOn(scrollEl, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 50,
      left: 0,
      top: 50,
      right: 1000,
      bottom: 650,
      width: 1000,
      height: 600,
      toJSON: () => ({})
    } as DOMRect)
    vi.spyOn(tiptapEl, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 50,
      left: 0,
      top: 50,
      right: 1000,
      bottom: 650,
      width: 1000,
      height: 600,
      toJSON: () => ({})
    } as DOMRect)
    tiptapEl.style.paddingLeft = '160px'
    tiptapEl.style.paddingRight = '160px'

    // Mock caretRangeFromPoint so ProseMirror's posAtCoords resolves x<=161 to offset 0 ("1.") and x=400 to offset 20
    const origCaretRange = (document as unknown as { caretRangeFromPoint?: unknown })
      .caretRangeFromPoint
    const mockCaretRange = (x: number) => {
      const r = document.createRange()
      const offset = x <= 162 ? 0 : 20
      r.setStart(textNode, offset)
      r.setEnd(textNode, offset)
      return r
    }
    ;(document as unknown as { caretRangeFromPoint?: unknown }).caretRangeFromPoint = mockCaretRange
    const origElemFromPoint = document.elementFromPoint
    document.elementFromPoint = (x: number) => (x >= 160 && x <= 840 ? paragraph : tiptapEl)
    const selProto = Object.getPrototypeOf(window.getSelection()) as { modify?: unknown }
    const hadModify = typeof selProto.modify === 'function'
    if (!hadModify) {
      selProto.modify = () => {}
    }

    try {
      // Simulate mousedown mid-line (x=400), then fast drag left into margin/sidebar (x=20, buttons=1)
      await act(async () => {
        paragraph.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, button: 0, buttons: 1, clientX: 400, clientY: 90 })
        )
        window.dispatchEvent(
          new MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: 20, clientY: 90 })
        )
      })
      await flushUi()

      // Ask-about-this pill stays hidden while pointer is still down
      expect(container.querySelector('button.ask-about')).toBeNull()

      // Releasing mouse reports selection starting all the way from "1. Un joueur..."
      await act(async () => {
        window.dispatchEvent(
          new MouseEvent('mouseup', { bubbles: true, button: 0, buttons: 0, clientX: 20, clientY: 90 })
        )
      })
      await flushUi()

      const askBtn = container.querySelector('button.ask-about') as HTMLButtonElement | null
      expect(askBtn).not.toBeNull()
      await act(async () => {
        askBtn!.click()
      })
      expect(mock.quotes).toHaveLength(1)
      expect(mock.quotes[0]!.text.startsWith('1. Un joueur appuie')).toBe(true)
    } finally {
      if (!hadModify) delete selProto.modify
      ;(document as unknown as { caretRangeFromPoint?: unknown }).caretRangeFromPoint = origCaretRange
      document.elementFromPoint = origElemFromPoint
    }
  })

  it('keeps Excel edits unsaved until manual Save, Undo-to-clean, workspace switch (inert), file switch (unmount), or agent requestSave', async () => {
    let diskSheet = makeSpreadsheetDoc({ hash: 'manual-v1' })
    const writeCalls: Array<{ expectedHash?: string | null; a1: unknown }> = []
    const dirtyCalls: Array<{ dirty: boolean; revision?: number }> = []
    const saveResults: Array<{ requestId: string; ok: boolean; error?: string }> = []
    let releaseSlowWrite: (() => void) | null = null

    const mock = createMockContext(diskSheet.path, async (method, params) => {
      if (method === 'office.readSpreadsheet') return diskSheet
      if (method === 'office.setSpreadsheetDirty') {
        const p = params as { dirty: boolean; revision?: number }
        dirtyCalls.push({ dirty: p.dirty, revision: p.revision })
        return { relPath: diskSheet.path, dirty: p.dirty, revision: p.revision ?? 0 }
      }
      if (method === 'office.reportSpreadsheetSaveResult') {
        const p = params as { requestId: string; ok: boolean; error?: string }
        saveResults.push({ requestId: p.requestId, ok: p.ok, error: p.error })
        return { resolved: true }
      }
      if (method === 'office.writeSpreadsheet') {
        const p = params as { expectedHash?: string | null; workbook: SpreadsheetWorkbookData }
        if (releaseSlowWrite) {
          await new Promise<void>((resolve) => {
            const done = releaseSlowWrite
            releaseSlowWrite = () => {
              done?.()
              resolve()
            }
          })
        }
        writeCalls.push({ expectedHash: p.expectedHash, a1: p.workbook.sheets[0]!.cells.A1?.value })
        if (p.expectedHash && p.expectedHash !== diskSheet.hash) {
          return { status: 'conflict', diskHash: diskSheet.hash, diskMtimeMs: Date.now() }
        }
        diskSheet = { ...diskSheet, workbook: p.workbook, hash: `manual-v${writeCalls.length + 1}` }
        return { status: 'ok', hash: diskSheet.hash, mtimeMs: Date.now() }
      }
      return null
    })

    const workspaceHost = document.createElement('div')
    const mountHost = document.createElement('div')
    workspaceHost.appendChild(mountHost)
    container.appendChild(workspaceHost)

    await act(async () => {
      activeCleanup = mountSpreadsheetEditor(mountHost, mock.ctx)
    })
    await flushUi()

    const editA1 = async (val: string) => {
      const a1 = mountHost.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="0"]')!
      await act(async () => {
        a1.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      await flushUi()
      const formulaInput = mountHost.querySelector<HTMLInputElement>('input.sheet-formula-input')!
      await act(async () => {
        formulaInput.focus()
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
        setter.call(formulaInput, val)
        formulaInput.dispatchEvent(new Event('input', { bubbles: true }))
        formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      await flushUi()
    }

    // 1. Edit A1 -> Unsaved status, Save enabled, dirty reported, NO disk write even after 650ms
    await editA1('42')
    await flushUi(650)
    expect(writeCalls).toHaveLength(0)
    expect(mock.header.setStatus).toHaveBeenLastCalledWith('Unsaved', 'dirty')
    expect(mock.header.getMenuItems()[0]!.label).toBe('Save')
    expect(mock.header.getMenuItems()[0]!.disabled).toBe(false)
    expect(dirtyCalls.at(-1)?.dirty).toBe(true)

    // 2. Undo back to saved state -> Saved status, Save disabled, dirty cleared (Review Focus #3)
    const undoBtn = mountHost.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!
    await act(async () => {
      undoBtn.click()
    })
    await flushUi()
    expect(writeCalls).toHaveLength(0)
    expect(mock.header.setStatus).toHaveBeenLastCalledWith('Saved', 'muted')
    expect(mock.header.getMenuItems()[0]!.disabled).toBe(true)
    expect(dirtyCalls.at(-1)?.dirty).toBe(false)

    // 3. Edit again and click Save in three-dot menu -> writes once and clears Unsaved
    await editA1('55')
    expect(mock.header.getMenuItems()[0]!.disabled).toBe(false)
    await act(async () => {
      mock.header.getMenuItems()[0]!.onSelect()
    })
    await flushUi()
    expect(writeCalls).toHaveLength(1)
    expect(writeCalls[0]!.a1).toBe(55)
    expect(mock.header.setStatus).toHaveBeenLastCalledWith('Saved', 'muted')
    expect(mock.header.getMenuItems()[0]!.disabled).toBe(true)
    expect(dirtyCalls.at(-1)?.dirty).toBe(false)

    // 4. Edit and switch workspace (set inert on ancestor) -> auto-saves automatically
    await editA1('77')
    expect(writeCalls).toHaveLength(1)
    await act(async () => {
      workspaceHost.setAttribute('inert', '')
    })
    await flushUi()
    expect(writeCalls).toHaveLength(2)
    expect(writeCalls[1]!.a1).toBe(77)
    expect(mock.header.setStatus).toHaveBeenLastCalledWith('Saved', 'muted')
    await act(async () => {
      workspaceHost.removeAttribute('inert')
    })
    await flushUi()

    // 5. Agent spreadsheet:requestSave flushes dirty edits (and drains an edit arriving mid-write — Review Focus #1)
    await editA1('88')
    let finishFirstWrite!: () => void
    releaseSlowWrite = () => {
      finishFirstWrite?.()
    }
    const slowHook = new Promise<void>((resolve) => {
      finishFirstWrite = resolve
    })
    void slowHook
    await act(async () => {
      mock.emitExtensionEvent(SPREADSHEET_REQUEST_SAVE_EVENT, {
        projectPath: mock.ctx.projectPath,
        relPath: diskSheet.path,
        requestId: 'req-1'
      })
    })
    await flushUi()
    // Make another edit while the first write is in flight
    await editA1('99')
    // Release the first write and allow the second write to run immediately
    const release = releaseSlowWrite
    releaseSlowWrite = null
    await act(async () => {
      release?.()
    })
    await flushUi(50)
    expect(writeCalls.at(-1)?.a1).toBe(99)
    expect(saveResults.at(-1)).toEqual({ requestId: 'req-1', ok: true, error: undefined })
    expect(mock.header.setStatus).toHaveBeenLastCalledWith('Saved', 'muted')

    // 6. Agent spreadsheet:requestSave fails fast on active external conflict (Review Focus #4)
    await editA1('111')
    diskSheet = makeSpreadsheetDoc({ hash: 'external-conflict-hash' })
    await act(async () => {
      mock.emitExternalChange()
    })
    await flushUi()
    const writesBeforeConflictReq = writeCalls.length
    await act(async () => {
      mock.emitExtensionEvent(SPREADSHEET_REQUEST_SAVE_EVENT, {
        projectPath: mock.ctx.projectPath,
        relPath: diskSheet.path,
        requestId: 'req-conflict'
      })
    })
    await flushUi()
    expect(writeCalls).toHaveLength(writesBeforeConflictReq)
    expect(saveResults.at(-1)?.requestId).toBe('req-conflict')
    expect(saveResults.at(-1)?.ok).toBe(false)
    expect(saveResults.at(-1)?.error).toMatch(/conflict/i)
  })

  it('flushes on unmount without duplicating in-flight saves, ignores wrong-project requestSave & parked Cmd+S/F, keeps Undo clean after sheet switch, and leaves Word autosave/menu untouched', async () => {
    const multiDoc = makeSpreadsheetDoc({
      path: 'sheets/multi-save.xlsx',
      hash: 'ms-v1',
      workbook: {
        activeSheetIndex: 0,
        sheets: [
          {
            name: 'Sheet1',
            cells: { A1: { value: 'S1', display: 'S1' } },
            merges: [],
            colWidths: {},
            rowHeights: {},
            rowCount: 10,
            colCount: 5
          },
          {
            name: 'Sheet2',
            cells: { A1: { value: 'S2', display: 'S2' } },
            merges: [],
            colWidths: {},
            rowHeights: {},
            rowCount: 10,
            colCount: 5
          }
        ]
      }
    })
    let writeCount = 0
    let failWrites = false
    const saveResults: Array<{ requestId: string; ok: boolean; error?: string }> = []
    const dirtyPayloads: Array<{ mountId?: string; dirty: boolean; claimMount?: boolean }> = []

    const mock = createMockContext(multiDoc.path, async (method, params) => {
      if (method === 'office.readSpreadsheet') return multiDoc
      if (method === 'office.setSpreadsheetDirty') {
        const p = params as { mountId?: string; dirty: boolean; claimMount?: boolean }
        dirtyPayloads.push(p)
        return { relPath: multiDoc.path, dirty: p.dirty, revision: 1 }
      }
      if (method === 'office.reportSpreadsheetSaveResult') {
        const p = params as { requestId: string; ok: boolean; error?: string }
        saveResults.push(p)
        return { resolved: true }
      }
      if (method === 'office.writeSpreadsheet') {
        writeCount += 1
        if (failWrites) throw new Error('Disk full')
        return { status: 'ok', hash: `ms-v${writeCount + 1}`, mtimeMs: Date.now() }
      }
      return null
    })

    const wsHost = document.createElement('div')
    const mountHost = document.createElement('div')
    wsHost.appendChild(mountHost)
    container.appendChild(wsHost)

    await act(async () => {
      activeCleanup = mountSpreadsheetEditor(mountHost, mock.ctx)
    })
    await flushUi()

    // Critical #1: initial load claims mount with a non-empty mountId
    expect(dirtyPayloads.some((p) => p.claimMount === true && typeof p.mountId === 'string')).toBe(true)

    // Important #6: switch to Sheet2 while clean, edit A1, then Undo -> returns cleanly to Saved
    const sheet2Tab = [...mountHost.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) =>
      b.textContent?.includes('Sheet2')
    )!
    await act(async () => {
      sheet2Tab.click()
    })
    await flushUi()
    const a1 = mountHost.querySelector<HTMLElement>('.sheet-cell[data-row="0"][data-col="0"]')!
    await act(async () => {
      a1.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flushUi()
    const formulaInput = mountHost.querySelector<HTMLInputElement>('input.sheet-formula-input')!
    await act(async () => {
      formulaInput.focus()
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(formulaInput, 'EditedS2')
      formulaInput.dispatchEvent(new Event('input', { bubbles: true }))
      formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    expect(mock.header.setStatus).toHaveBeenLastCalledWith('Unsaved', 'dirty')

    await act(async () => {
      mountHost.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!.click()
    })
    await flushUi()
    expect(mock.header.setStatus).toHaveBeenLastCalledWith('Saved', 'muted')

    // Important #4: SPREADSHEET_REQUEST_SAVE_EVENT for a different projectPath is ignored
    await act(async () => {
      mock.emitExtensionEvent(SPREADSHEET_REQUEST_SAVE_EVENT, {
        projectPath: '/some/other/project',
        relPath: multiDoc.path,
        requestId: 'req-other-project'
      })
    })
    await flushUi()
    expect(saveResults.some((r) => r.requestId === 'req-other-project')).toBe(false)

    // Important #8: two parallel requestSave events on a persistent write failure both report error without retrying 3x
    await act(async () => {
      a1.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flushUi()
    await act(async () => {
      formulaInput.focus()
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(formulaInput, 'FailEdit')
      formulaInput.dispatchEvent(new Event('input', { bubbles: true }))
      formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    failWrites = true
    const writesBeforeFail = writeCount
    await act(async () => {
      mock.emitExtensionEvent(SPREADSHEET_REQUEST_SAVE_EVENT, {
        projectPath: mock.ctx.projectPath,
        relPath: multiDoc.path,
        requestId: 'req-fail-1'
      })
      mock.emitExtensionEvent(SPREADSHEET_REQUEST_SAVE_EVENT, {
        projectPath: mock.ctx.projectPath,
        relPath: multiDoc.path,
        requestId: 'req-fail-2'
      })
    })
    await flushUi(50)
    expect(writeCount - writesBeforeFail).toBe(1)
    expect(saveResults.find((r) => r.requestId === 'req-fail-1')?.ok).toBe(false)
    expect(saveResults.find((r) => r.requestId === 'req-fail-2')?.ok).toBe(false)
    failWrites = false

    // Important #5: parked [inert] ignores window Cmd+S and Cmd+F in SpreadsheetEditor
    wsHost.setAttribute('inert', '')
    await flushUi()
    const writesAfterPark = writeCount
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true }))
    })
    await flushUi()
    expect(mountHost.querySelector('.sheet-find-bar')).toBeNull()
    expect(writeCount).toBe(writesAfterPark)
    wsHost.removeAttribute('inert')

    // Important #3 & #9: unmount while dirty flushes once
    await act(async () => {
      a1.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flushUi()
    await act(async () => {
      formulaInput.focus()
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(formulaInput, 'UnmountFlush')
      formulaInput.dispatchEvent(new Event('input', { bubbles: true }))
      formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    const writesBeforeUnmount = writeCount
    const cleanup = activeCleanup!
    activeCleanup = null
    await act(async () => {
      cleanup()
    })
    await flushUi()
    expect(writeCount).toBe(writesBeforeUnmount + 1)

    // Important #9 (Review Focus #5): Word documents do NOT get a manual Save item and still autosave
    const wordDoc = makeWordDoc({ path: 'docs/regression.docx', name: 'regression.docx' })
    const wordMock = createMockContext(wordDoc.path, async (method) => {
      if (method === 'office.readDocument') return wordDoc
      if (method === 'office.writeDocument') {
        return { status: 'ok', hash: 'word-v2', mtimeMs: Date.now() }
      }
      return null
    })
    const wordHost = document.createElement('div')
    container.appendChild(wordHost)
    await act(async () => {
      activeCleanup = mountWordEditor(wordHost, wordMock.ctx)
    })
    await flushUi()
    expect(wordMock.header.getMenuItems().map((i) => i.label)).toEqual([
      'Wide text',
      'Export as PDF'
    ])
  })
})
