import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionToolContext, ToolDefinition } from '@earendil-works/pi-coding-agent'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createIsolatedBuiltinTools, ShadowWorkspace } from '../../src/main/pi'
import { VaultManager } from '../../src/main/vault'
import {
  writeOfficeDocument,
  writeOfficeSpreadsheet
} from '../../src/main/vault/office'
import type { SpreadsheetWorkbookData } from '../../src/shared/types'

const PUBLIC_DOCX_MARKER = 'PUBLIC_QUARTERLY_SUMMARY_2026'
const SECRET_DOCX_MARKER = 'SECRET_EXECUTIVE_COMPENSATION_999'
const PUBLIC_XLSX_MARKER = 'PublicRevenueRow'
const SECRET_XLSX_MARKER = 'SECRET_PAYROLL_TABLE_888'

function getTool(
  tools: ToolDefinition[],
  name: string
): ToolDefinition {
  const found = tools.find((tool) => tool.name === name)
  if (!found) {
    throw new Error(`Expected tool '${name}' to exist`)
  }
  return found
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

function dummyCtx(cwd: string): ExtensionToolContext {
  return {
    cwd,
    sessionManager: {
      getSessionId: () => 'office-iso-session',
      getSessionFile: () => undefined
    }
  } as unknown as ExtensionToolContext
}

function buildWorkbook(label: string, amount: number): SpreadsheetWorkbookData {
  return {
    sheets: [
      {
        name: 'Summary',
        cells: {
          A1: { value: 'Item', display: 'Item', style: { bold: true } },
          B1: { value: 'Amount', display: 'Amount', style: { bold: true } },
          A2: { value: label, display: label },
          B2: { value: amount, display: String(amount) },
          A3: { value: 'Total', display: 'Total' },
          B3: { formula: '=B2*2', value: amount * 2, display: String(amount * 2) }
        },
        merges: [],
        colWidths: {},
        rowHeights: {},
        rowCount: 3,
        colCount: 2
      }
    ],
    activeSheetIndex: 0
  }
}

describe('pi Context Isolation & VaultManager integration for Office files', () => {
  let tempRoot: string
  let vaultDir: string
  let userDataDir: string
  let vaultManager: VaultManager
  let shadow: ShadowWorkspace
  let realVaultPath: string

  beforeEach(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'piframe-office-iso-'))
    vaultDir = join(tempRoot, 'vault')
    userDataDir = join(tempRoot, 'user-data')
    mkdirSync(vaultDir, { recursive: true })
    mkdirSync(userDataDir, { recursive: true })

    vaultManager = new VaultManager({
      userDataDir,
      watchDebounceMs: 25,
      showItemInFolder: () => {}
    })
    const opened = vaultManager.open(vaultDir)
    realVaultPath = opened.vault.path

    vaultManager.createFolder('', 'public')
    vaultManager.createFolder('', 'private')

    await writeOfficeDocument(realVaultPath, 'public/report.docx', {
      html: `<h1>Quarterly Report</h1><p>${PUBLIC_DOCX_MARKER}</p><table><tr><th>Metric</th><th>Value</th></tr><tr><td>Growth</td><td>24%</td></tr></table>`
    })
    await writeOfficeDocument(realVaultPath, 'private/secret.docx', {
      html: `<h1>Confidential</h1><p>${SECRET_DOCX_MARKER}</p>`
    })
    await writeOfficeSpreadsheet(
      realVaultPath,
      'public/budget.xlsx',
      buildWorkbook(PUBLIC_XLSX_MARKER, 1250)
    )
    await writeOfficeSpreadsheet(
      realVaultPath,
      'private/payroll.xlsx',
      buildWorkbook(SECRET_XLSX_MARKER, 95000)
    )

    vaultManager.addPathToContext('public')

    shadow = new ShadowWorkspace(vaultManager, 'office-iso-test')
    shadow.syncFromVault()
  })

  afterEach(() => {
    shadow.dispose()
    vaultManager.close()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('extracts readable text for in-context .docx and .xlsx via pi read tool', async () => {
    const tools = createIsolatedBuiltinTools(realVaultPath, vaultManager, shadow)
    const readTool = getTool(tools, 'read')

    const docxResult = await readTool.execute(
      'r-docx',
      { path: 'public/report.docx' },
      undefined,
      undefined,
      dummyCtx(realVaultPath)
    )
    const docxText = textOf(docxResult)
    expect(docxText).toContain('Quarterly Report')
    expect(docxText).toContain(PUBLIC_DOCX_MARKER)
    expect(docxText).toContain('Growth')
    expect(docxText).toContain('24%')

    const xlsxResult = await readTool.execute(
      'r-xlsx',
      { path: 'public/budget.xlsx' },
      undefined,
      undefined,
      dummyCtx(realVaultPath)
    )
    const xlsxText = textOf(xlsxResult)
    expect(xlsxText).toContain('Summary')
    expect(xlsxText).toContain(PUBLIC_XLSX_MARKER)
    expect(xlsxText).toContain('1250')
    expect(xlsxText).toContain('=B2*2')
  })

  it('blocks private/excluded Office files, path traversal, and symlinks with ENOENT', async () => {
    const tools = createIsolatedBuiltinTools(realVaultPath, vaultManager, shadow)
    const readTool = getTool(tools, 'read')

    const assertEnoentNoLeak = (err: unknown, forbidden: string): boolean => {
      const e = err as NodeJS.ErrnoException
      return (
        e instanceof Error &&
        e.code === 'ENOENT' &&
        !e.message.includes(forbidden) &&
        !/permission denied/i.test(e.message)
      )
    }

    await expect(
      readTool.execute(
        'priv-docx',
        { path: 'private/secret.docx' },
        undefined,
        undefined,
        dummyCtx(realVaultPath)
      )
    ).rejects.toSatisfy((err: unknown) => assertEnoentNoLeak(err, SECRET_DOCX_MARKER))

    await expect(
      readTool.execute(
        'priv-xlsx',
        { path: 'private/payroll.xlsx' },
        undefined,
        undefined,
        dummyCtx(realVaultPath)
      )
    ).rejects.toSatisfy((err: unknown) => assertEnoentNoLeak(err, SECRET_XLSX_MARKER))

    await expect(
      readTool.execute(
        'trav-docx',
        { path: 'public/../private/secret.docx' },
        undefined,
        undefined,
        dummyCtx(realVaultPath)
      )
    ).rejects.toSatisfy((err: unknown) => assertEnoentNoLeak(err, SECRET_DOCX_MARKER))

    symlinkSync(
      join(realVaultPath, 'private', 'payroll.xlsx'),
      join(realVaultPath, 'public', 'sneaky-link.xlsx')
    )
    await expect(
      readTool.execute(
        'sym-xlsx',
        { path: 'public/sneaky-link.xlsx' },
        undefined,
        undefined,
        dummyCtx(realVaultPath)
      )
    ).rejects.toSatisfy((err: unknown) => assertEnoentNoLeak(err, SECRET_XLSX_MARKER))
  })

  it('initializes valid non-empty Office files on createFile and routes read/write/conflict via VaultManager', async () => {
    const createdDocx = await vaultManager.createFile('public', 'blank.docx', '')
    expect(createdDocx.path).toBe('public/blank.docx')
    expect(statSync(join(realVaultPath, 'public', 'blank.docx')).size).toBeGreaterThan(0)

    const loadedDocx = await vaultManager.readFile('public/blank.docx')
    expect(loadedDocx.kind).toBe('document')
    if (loadedDocx.kind !== 'document') throw new Error('Expected document')
    expect(loadedDocx.format).toBe('docx')

    const writeOk = await vaultManager.writeOfficeDocument(
      'public/blank.docx',
      { html: '<p>Updated body</p>' },
      loadedDocx.hash
    )
    expect(writeOk.status).toBe('ok')

    const conflictRes = await vaultManager.writeOfficeDocument(
      'public/blank.docx',
      { html: '<p>Stale edit</p>' },
      loadedDocx.hash
    )
    expect(conflictRes.status).toBe('conflict')

    const createdXlsx = await vaultManager.createFile('public', 'blank.xlsx', '')
    expect(createdXlsx.path).toBe('public/blank.xlsx')
    expect(statSync(join(realVaultPath, 'public', 'blank.xlsx')).size).toBeGreaterThan(0)

    const loadedXlsx = await vaultManager.readFile('public/blank.xlsx')
    expect(loadedXlsx.kind).toBe('spreadsheet')
    if (loadedXlsx.kind !== 'spreadsheet') throw new Error('Expected spreadsheet')
    expect(loadedXlsx.format).toBe('xlsx')
    expect(loadedXlsx.workbook.sheets.length).toBeGreaterThan(0)
  })

  it('refuses text edit on in-context binary Office files while returning ENOENT for private Office files', async () => {
    const tools = createIsolatedBuiltinTools(realVaultPath, vaultManager, shadow)
    const editTool = getTool(tools, 'edit')

    const docxBefore = readFileSync(join(realVaultPath, 'public', 'report.docx'))
    const xlsxBefore = readFileSync(join(realVaultPath, 'public', 'budget.xlsx'))
    const privateBefore = readFileSync(join(realVaultPath, 'private', 'secret.docx'))

    await expect(
      editTool.execute(
        'edit-pub-docx',
        {
          path: 'public/report.docx',
          edits: [{ oldText: PUBLIC_DOCX_MARKER, newText: 'CORRUPTED' }]
        },
        undefined,
        undefined,
        dummyCtx(realVaultPath)
      )
    ).rejects.toThrow(/binary Office file/i)

    await expect(
      editTool.execute(
        'edit-pub-xlsx',
        {
          path: 'public/budget.xlsx',
          edits: [{ oldText: PUBLIC_XLSX_MARKER, newText: 'CORRUPTED' }]
        },
        undefined,
        undefined,
        dummyCtx(realVaultPath)
      )
    ).rejects.toThrow(/binary Office file/i)

    // Private Office files must still fail with ENOENT (never reveal file type or existence).
    await expect(
      editTool.execute(
        'edit-priv-docx',
        {
          path: 'private/secret.docx',
          edits: [{ oldText: SECRET_DOCX_MARKER, newText: 'HACKED' }]
        },
        undefined,
        undefined,
        dummyCtx(realVaultPath)
      )
    ).rejects.toSatisfy((err: unknown) => {
      const e = err as NodeJS.ErrnoException
      return (
        e instanceof Error &&
        (e.code === 'ENOENT' || /ENOENT/i.test(e.message)) &&
        !/binary Office file/i.test(e.message) &&
        !e.message.includes(SECRET_DOCX_MARKER)
      )
    })

    // Disk bytes must remain completely untouched.
    expect(readFileSync(join(realVaultPath, 'public', 'report.docx'))).toEqual(docxBefore)
    expect(readFileSync(join(realVaultPath, 'public', 'budget.xlsx'))).toEqual(xlsxBefore)
    expect(readFileSync(join(realVaultPath, 'private', 'secret.docx'))).toEqual(privateBefore)
  })
})
