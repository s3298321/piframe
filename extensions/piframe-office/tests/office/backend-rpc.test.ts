import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import piframeOfficeExtension from '../../index'
import activate from '../../src/main/index'
import { createEmptyDocxBuffer, writeDocxBuffer } from '../../src/main/project/office/docx-writer'
import { readOfficeFile } from '../../src/main/project/office/index'
import { buildPrintableSpreadsheetHtml } from '../../src/main/project/office/pdf-export'
import { createEmptyXlsBuffer, writeXlsxBuffer } from '../../src/main/project/office/spreadsheet-io'
import {
  clearLiveSpreadsheetViewForTests,
  isSpreadsheetDirty,
  requestSpreadsheetSave,
  setSpreadsheetDirty,
  trackSpreadsheetWrite,
  waitForInFlightSpreadsheetWrite
} from '../../src/shared/spreadsheet-view-state'
import { SPREADSHEET_REQUEST_SAVE_EVENT } from '../../src/shared/types'
import type {
  BackendRpcHandler,
  DocumentFileContentResult,
  OfficeSiblingFileResult,
  OfficeWriteResult,
  PiframeMainContext,
  SpreadsheetFileContentResult,
  SpreadsheetWorkbookData
} from '../../src/shared/types'

const tempDirs: string[] = []

function makeTempDir(prefix = 'piframe-office-rpc-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createHarness(projectPath: string | null) {
  const handlers = new Map<string, BackendRpcHandler>()
  const events: Array<{ event: string; payload?: unknown }> = []
  const ctx: PiframeMainContext = {
    extensionId: 'piframe-office',
    extensionDir: process.cwd(),
    projectPath,
    registerRpc: (method, handler) => {
      handlers.set(method, handler)
    },
    emit: (event, payload) => {
      events.push({ event, payload })
    }
  }
  const dispose = activate(ctx)
  return {
    handlers,
    events,
    dispose,
    call: async <T = unknown>(method: string, params?: unknown): Promise<T> => {
      const fn = handlers.get(method)
      if (!fn) throw new Error(`Missing RPC method: ${method}`)
      return (await fn(params)) as T
    }
  }
}

afterEach(() => {
  clearLiveSpreadsheetViewForTests()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('piframe-office Pi TUI entry (index.ts)', () => {
  it('registers /office command with zero runtime dependencies and notifies summary', () => {
    const commands = new Map<
      string,
      { description?: string; handler: (args: string, ctx: { ui?: { notify?: (msg: string, type?: 'info' | 'warning' | 'error') => void } }) => void }
    >()
    piframeOfficeExtension({
      registerCommand: (name, opts) => {
        commands.set(name, opts)
      }
    })

    const cmd = commands.get('office')
    expect(cmd).toBeDefined()
    const notices: Array<{ msg: string; type?: string }> = []
    cmd!.handler('', {
      ui: {
        notify: (msg, type) => notices.push({ msg, type })
      }
    })
    expect(notices).toHaveLength(1)
    expect(notices[0]!.msg).toContain('.docx')
    expect(notices[0]!.msg).toContain('.xlsx')
    expect(notices[0]!.type).toBe('info')
  })
})

describe('piframe-office backend RPC & path security', () => {
  it('activates cleanly when projectPath is null and rejects RPC calls until a project is open', async () => {
    const harness = createHarness(null)
    expect(harness.handlers.has('office.readDocument')).toBe(true)
    expect(harness.handlers.has('office.writeDocument')).toBe(true)
    expect(harness.handlers.has('office.readSpreadsheet')).toBe(true)
    expect(harness.handlers.has('office.writeSpreadsheet')).toBe(true)
    expect(harness.handlers.has('office.exportDocumentPdf')).toBe(true)
    expect(harness.handlers.has('office.exportSpreadsheetPdf')).toBe(true)

    await expect(harness.call('office.readDocument', { relPath: 'memo.docx' })).rejects.toThrow(
      /No project/i
    )
    harness.dispose()
  })

  it('rejects path traversal, absolute paths, Windows drives, NUL bytes, .piframe, and escaping symlinks', async () => {
    const project = makeTempDir('piframe-office-project-')
    const outside = makeTempDir('piframe-office-outside-')
    const outsideDoc = path.join(outside, 'secret.docx')
    writeFileSync(outsideDoc, await createEmptyDocxBuffer())

    const escapingFileLink = path.join(project, 'escape.docx')
    symlinkSync(outsideDoc, escapingFileLink)

    const escapingDirLink = path.join(project, 'linked-dir')
    symlinkSync(outside, escapingDirLink)

    const brokenLink = path.join(project, 'broken.docx')
    symlinkSync(path.join(outside, 'does-not-exist.docx'), brokenLink)

    mkdirSync(path.join(project, '.pi'), { recursive: true })
    writeFileSync(path.join(project, '.pi', 'internal.docx'), await createEmptyDocxBuffer())
    mkdirSync(path.join(project, '.piframe'), { recursive: true })
    writeFileSync(path.join(project, '.piframe', 'internal.docx'), await createEmptyDocxBuffer())

    const harness = createHarness(project)

    const badPaths = [
      '../secret.docx',
      'nested/../../secret.docx',
      '/etc/passwd.docx',
      'C:\\Windows\\system.docx',
      'bad\0name.docx',
      '.pi/internal.docx',
      '.piframe/internal.docx',
      'escape.docx',
      'linked-dir/secret.docx',
      'broken.docx'
    ]

    for (const relPath of badPaths) {
      await expect(harness.call('office.readDocument', { relPath })).rejects.toThrow()
      await expect(
        harness.call('office.writeDocument', {
          relPath,
          payload: { html: '<p>hijack</p>' }
        })
      ).rejects.toThrow()
    }

    // Also verify targetRelPath on PDF export rejects traversal/escaping symlinks
    writeFileSync(path.join(project, 'ok.docx'), await createEmptyDocxBuffer())
    await expect(
      harness.call('office.exportDocumentPdf', {
        relPath: 'ok.docx',
        targetRelPath: '../evil.pdf'
      })
    ).rejects.toThrow(/traversal/i)
    await expect(
      harness.call('office.exportDocumentPdf', {
        relPath: 'ok.docx',
        targetRelPath: 'linked-dir/evil.pdf'
      })
    ).rejects.toThrow(/symlink/i)
  })

  it('round-trips Word .docx read/write with SHA-256 optimistic conflict checks, copy, and text extraction', async () => {
    const project = makeTempDir('piframe-office-word-')
    const docPath = path.join(project, 'docs', 'memo.docx')
    mkdirSync(path.dirname(docPath), { recursive: true })
    writeFileSync(docPath, await writeDocxBuffer({ html: '<h1>Memo</h1><p>Initial draft</p>' }))

    const harness = createHarness(project)

    const loaded = await harness.call<DocumentFileContentResult>('office.readDocument', {
      relPath: 'docs/memo.docx'
    })
    expect(loaded.kind).toBe('document')
    expect(loaded.format).toBe('docx')
    expect(loaded.html).toContain('Initial draft')

    // Reject wrong extension on readDocument
    await expect(
      harness.call('office.readDocument', { relPath: 'docs/sheet.xlsx' })
    ).rejects.toThrow(/Not a Word document/i)

    // Matching hash succeeds
    const writeOk = await harness.call<OfficeWriteResult>('office.writeDocument', {
      relPath: 'docs/memo.docx',
      payload: { html: '<h1>Memo</h1><p>Updated draft</p>' },
      expectedHash: loaded.hash
    })
    expect(writeOk.status).toBe('ok')
    if (writeOk.status !== 'ok') throw new Error('expected ok')

    // Stale hash returns conflict without overwriting
    const conflict = await harness.call<OfficeWriteResult>('office.writeDocument', {
      relPath: 'docs/memo.docx',
      payload: { html: '<p>Stale overwrite</p>' },
      expectedHash: loaded.hash
    })
    expect(conflict.status).toBe('conflict')
    if (conflict.status !== 'conflict') throw new Error('expected conflict')
    expect(conflict.diskHash).toBe(writeOk.hash)

    // Extract text reflects updated draft
    const extracted = await harness.call<{ text: string }>('office.extractText', {
      relPath: 'docs/memo.docx'
    })
    expect(extracted.text).toContain('Updated draft')

    // Save a copy creates a sibling file
    const copied = await harness.call<OfficeSiblingFileResult>('office.saveCopy', {
      relPath: 'docs/memo.docx',
      payload: { kind: 'document', payload: { html: '<p>Copy content</p>' } }
    })
    expect(copied.relPath).toBe('docs/memo (copy).docx')
    expect(existsSync(path.join(project, copied.relPath))).toBe(true)
  })

  it('round-trips Excel .xlsx/.xls read/write, SHA-256 conflicts, conversion, and printable HTML', async () => {
    const project = makeTempDir('piframe-office-excel-')
    const workbook: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Budget',
          cells: {
            A1: { value: 'Item', style: { bold: true } },
            B1: { value: 'Cost', style: { bold: true } },
            A2: { value: 'Servers' },
            B2: { value: 420 },
            A3: { value: 'Total' },
            B3: { formula: '=B2*2', value: 840, display: '840' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 10,
          colCount: 5
        }
      ],
      activeSheetIndex: 0
    }
    writeFileSync(path.join(project, 'budget.xlsx'), await writeXlsxBuffer(workbook))
    writeFileSync(path.join(project, 'legacy.xls'), createEmptyXlsBuffer())

    const harness = createHarness(project)

    const loaded = await harness.call<SpreadsheetFileContentResult>('office.readSpreadsheet', {
      relPath: 'budget.xlsx'
    })
    expect(loaded.kind).toBe('spreadsheet')
    expect(loaded.format).toBe('xlsx')
    expect(loaded.workbook.sheets[0]!.cells.A2?.value).toBe('Servers')

    // Write update with matching hash
    const updatedWb: SpreadsheetWorkbookData = {
      ...loaded.workbook,
      sheets: [
        {
          ...loaded.workbook.sheets[0]!,
          cells: {
            ...loaded.workbook.sheets[0]!.cells,
            B2: { value: 500 }
          }
        }
      ]
    }
    const writeOk = await harness.call<OfficeWriteResult>('office.writeSpreadsheet', {
      relPath: 'budget.xlsx',
      workbook: updatedWb,
      expectedHash: loaded.hash
    })
    expect(writeOk.status).toBe('ok')

    // Stale hash detects conflict
    const writeConflict = await harness.call<OfficeWriteResult>('office.writeSpreadsheet', {
      relPath: 'budget.xlsx',
      workbook: updatedWb,
      expectedHash: loaded.hash
    })
    expect(writeConflict.status).toBe('conflict')

    // Convert legacy .xls -> .xlsx
    const converted = await harness.call<OfficeSiblingFileResult>('office.convertToModern', {
      relPath: 'legacy.xls'
    })
    expect(converted.relPath).toBe('legacy.xlsx')
    expect(readFileSync(path.join(project, converted.relPath)).length).toBeGreaterThan(0)

    // Printable HTML for spreadsheet PDF export is CSP-locked & escapes content
    const printable = buildPrintableSpreadsheetHtml(updatedWb, 'Q1 <Budget>')
    expect(printable).toContain('Content-Security-Policy')
    expect(printable).toContain('<title>Q1 &lt;Budget&gt;</title>')
    expect(printable).toContain('Servers')
    expect(printable).toContain('500')

    // Live spreadsheet active-sheet view state RPCs round-trip per project/file
    expect(
      await harness.call('office.getSpreadsheetView', { relPath: 'budget.xlsx' })
    ).toBeNull()
    await harness.call('office.setSpreadsheetView', {
      relPath: 'budget.xlsx',
      sheetIndex: 0,
      sheetName: 'Q1'
    })
    expect(
      await harness.call('office.getSpreadsheetView', { relPath: 'budget.xlsx' })
    ).toMatchObject({
      relPath: 'budget.xlsx',
      sheetIndex: 0,
      sheetName: 'Q1',
      source: 'user'
    })
  })

  it('tracks spreadsheet dirty revisions, awaits in-flight writes, and resolves/rejects save requests', async () => {
    const project = makeTempDir('piframe-office-dirty-')
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: { A1: { value: 1 } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 10,
          colCount: 5
        }
      ],
      activeSheetIndex: 0
    }
    writeFileSync(path.join(project, 'plan.xlsx'), await writeXlsxBuffer(wb))
    const harness = createHarness(project)

    // Dirty state toggles and ignores stale lower revisions (Review Focus #1)
    expect(isSpreadsheetDirty(project, 'plan.xlsx')).toBe(false)
    await harness.call('office.setSpreadsheetDirty', {
      relPath: 'plan.xlsx',
      dirty: true,
      revision: 2
    })
    expect(isSpreadsheetDirty(project, 'plan.xlsx')).toBe(true)
    await harness.call('office.setSpreadsheetDirty', {
      relPath: 'plan.xlsx',
      dirty: false,
      revision: 1
    })
    expect(isSpreadsheetDirty(project, 'plan.xlsx')).toBe(true)
    await harness.call('office.setSpreadsheetDirty', {
      relPath: 'plan.xlsx',
      dirty: false,
      revision: 2
    })
    expect(isSpreadsheetDirty(project, 'plan.xlsx')).toBe(false)

    // In-flight write tracking makes concurrent readers wait until write finishes (Review Focus #2)
    let releaseWrite!: () => void
    const writeGate = new Promise<string>((resolve) => {
      releaseWrite = () => resolve('done')
    })
    let waited = false
    const tracked = trackSpreadsheetWrite(project, 'plan.xlsx', () => writeGate)
    const waiter = waitForInFlightSpreadsheetWrite(project, 'plan.xlsx').then(() => {
      waited = true
    })
    await Promise.resolve()
    expect(waited).toBe(false)
    releaseWrite()
    await Promise.all([tracked, waiter])
    expect(waited).toBe(true)

    // office.writeSpreadsheet clears dirty on ok only if revision did not advance mid-write
    setSpreadsheetDirty(project, 'plan.xlsx', true, 5)
    const loaded = await harness.call<SpreadsheetFileContentResult>('office.readSpreadsheet', {
      relPath: 'plan.xlsx'
    })
    const writeRes = await harness.call<OfficeWriteResult>('office.writeSpreadsheet', {
      relPath: 'plan.xlsx',
      workbook: loaded.workbook,
      expectedHash: loaded.hash
    })
    expect(writeRes.status).toBe('ok')
    expect(isSpreadsheetDirty(project, 'plan.xlsx')).toBe(false)

    // requestSpreadsheetSave <-> office.reportSpreadsheetSaveResult handshake (ok, error, timeout)
    const emitted: Array<{ event: string; payload: { projectPath: string; relPath: string; requestId: string } }> = []
    const okPromise = requestSpreadsheetSave(
      project,
      'plan.xlsx',
      (event, payload) => {
        emitted.push({ event, payload })
        void harness.call('office.reportSpreadsheetSaveResult', {
          relPath: payload.relPath,
          requestId: payload.requestId,
          ok: true
        })
      },
      1000
    )
    expect(await okPromise).toEqual({ ok: true })
    expect(emitted[0]!.event).toBe(SPREADSHEET_REQUEST_SAVE_EVENT)
    expect(emitted[0]!.payload.relPath).toBe('plan.xlsx')

    const errPromise = requestSpreadsheetSave(
      project,
      'plan.xlsx',
      (_event, payload) => {
        void harness.call('office.reportSpreadsheetSaveResult', {
          relPath: payload.relPath,
          requestId: payload.requestId,
          ok: false,
          error: 'External conflict'
        })
      },
      1000
    )
    expect(await errPromise).toEqual({ ok: false, error: 'External conflict' })

    const timeoutRes = await requestSpreadsheetSave(project, 'plan.xlsx', () => {}, 30)
    expect(timeoutRes.ok).toBe(false)
    expect(timeoutRes.error).toMatch(/timed out/i)

    harness.dispose()
  })

  it('handles remount mountId transitions, serializes concurrent writes lazily, preserves dirty on mid-write edit/conflict, and scopes save resolution by projectPath/relPath', async () => {
    const project = makeTempDir('piframe-office-remount-')
    const otherProject = makeTempDir('piframe-office-other-')
    const wb: SpreadsheetWorkbookData = {
      sheets: [
        {
          name: 'Sheet1',
          cells: { A1: { value: 1 } },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 10,
          colCount: 5
        }
      ],
      activeSheetIndex: 0
    }
    writeFileSync(path.join(project, 'book.xlsx'), await writeXlsxBuffer(wb))
    const harness = createHarness(project)
    const otherHarness = createHarness(otherProject)

    // Critical #1: mount m1 reaches seq 5 (dirty: false), then remount m2 starts at seq 1 & edits at seq 2 -> MUST mark dirty: true, while stale m1 RPCs are ignored
    await harness.call('office.setSpreadsheetDirty', {
      relPath: 'book.xlsx',
      dirty: true,
      mountId: 'm1',
      seq: 4,
      claimMount: true
    })
    await harness.call('office.setSpreadsheetDirty', {
      relPath: 'book.xlsx',
      dirty: false,
      mountId: 'm1',
      seq: 5
    })
    expect(isSpreadsheetDirty(project, 'book.xlsx')).toBe(false)

    // Remount as m2 starting seq back at 1
    await harness.call('office.setSpreadsheetDirty', {
      relPath: 'book.xlsx',
      dirty: false,
      mountId: 'm2',
      seq: 1,
      claimMount: true
    })
    await harness.call('office.setSpreadsheetDirty', {
      relPath: 'book.xlsx',
      dirty: true,
      mountId: 'm2',
      seq: 2
    })
    expect(isSpreadsheetDirty(project, 'book.xlsx')).toBe(true)

    // Stale RPC from old mount m1 (even with higher seq 6) MUST NOT clobber active mount m2
    await harness.call('office.setSpreadsheetDirty', {
      relPath: 'book.xlsx',
      dirty: false,
      mountId: 'm1',
      seq: 6
    })
    expect(isSpreadsheetDirty(project, 'book.xlsx')).toBe(true)

    // Critical #2: trackSpreadsheetWrite accepts lazy thunk and serializes overlapping writes (second does NOT start until first completes)
    const order: string[] = []
    let releaseFirst!: () => void
    const first = trackSpreadsheetWrite(project, 'book.xlsx', () => {
      order.push('start-1')
      return new Promise<string>((resolve) => {
        releaseFirst = () => {
          order.push('end-1')
          resolve('one')
        }
      })
    })
    const second = trackSpreadsheetWrite(project, 'book.xlsx', async () => {
      order.push('start-2')
      order.push('end-2')
      return 'two'
    })
    await Promise.resolve()
    expect(order).toEqual(['start-1'])
    releaseFirst()
    expect(await Promise.all([first, second])).toEqual(['one', 'two'])
    expect(order).toEqual(['start-1', 'end-1', 'start-2', 'end-2'])

    // Important #9: conflict write preserves dirty: true
    const loaded = await harness.call<SpreadsheetFileContentResult>('office.readSpreadsheet', {
      relPath: 'book.xlsx'
    })
    const conflictRes = await harness.call<OfficeWriteResult>('office.writeSpreadsheet', {
      relPath: 'book.xlsx',
      workbook: loaded.workbook,
      expectedHash: 'wrong-hash'
    })
    expect(conflictRes.status).toBe('conflict')
    expect(isSpreadsheetDirty(project, 'book.xlsx')).toBe(true)

    // Important #4: reportSpreadsheetSaveResult from a DIFFERENT project cannot resolve project's pending waiter
    let capturedReqId = ''
    const savePromise = requestSpreadsheetSave(
      project,
      'book.xlsx',
      (_event, payload) => {
        capturedReqId = payload.requestId
      },
      500
    )
    const wrongProjectReport = await otherHarness.call<{ resolved: boolean }>(
      'office.reportSpreadsheetSaveResult',
      {
        relPath: 'book.xlsx',
        requestId: capturedReqId,
        ok: true
      }
    )
    expect(wrongProjectReport.resolved).toBe(false)
    const rightProjectReport = await harness.call<{ resolved: boolean }>(
      'office.reportSpreadsheetSaveResult',
      {
        relPath: 'book.xlsx',
        requestId: capturedReqId,
        ok: true
      }
    )
    expect(rightProjectReport.resolved).toBe(true)
    expect(await savePromise).toEqual({ ok: true })

    harness.dispose()
    otherHarness.dispose()
  })

  it('renders borders, strikethrough, font size/family, valign, indent, and sanitizes fontFamily in printable spreadsheet HTML', () => {
    const wb: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'Summary',
          cells: {
            A1: {
              value: 'Total Revenue',
              display: 'Total Revenue',
              style: {
                bold: true,
                underline: true,
                strike: true,
                fontSize: 16,
                fontFamily: 'Georgia',
                valign: 'top',
                indent: 2,
                borders: {
                  top: { style: 'thin' },
                  bottom: { style: 'double', color: '#1E40AF' }
                }
              }
            },
            B1: {
              value: 'Injected',
              display: 'Injected',
              style: {
                fontFamily: 'Arial; background: url(https://evil.test/x.png)'
              }
            }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 10,
          colCount: 5
        }
      ]
    }

    const html = buildPrintableSpreadsheetHtml(wb, 'Finance')
    expect(html).toContain('text-decoration: underline line-through')
    expect(html).toContain('font-size: 16pt')
    expect(html).toContain('font-family: Georgia')
    expect(html).toContain('vertical-align: top')
    expect(html).toContain('padding-left: 32px')
    expect(html).toContain('border-top: 1px solid #1e293b')
    expect(html).toContain('border-bottom: 3px double #1E40AF')
    // Review Focus #5: unsafe fontFamily must NOT inject CSS declarations or url()
    expect(html).not.toContain('url(https://evil.test')
    expect(html).not.toContain('background: url')
    // Spreadsheet gridlines must be thinner than 1px so 1px dashed/dotted borders win border-collapse
    expect(html).toContain('.sheet-section td { border: 0.5pt solid #cbd5e1;')
  })

  it('renders conditional formatting (tri-state font override, colorScale auto contrast, dataBar gradient + showValue:false, iconSet SVG) in printable HTML', () => {
    const wb: SpreadsheetWorkbookData = {
      activeSheetIndex: 0,
      sheets: [
        {
          name: 'KPI',
          cells: {
            A1: { value: 90, display: '90', style: { bold: true, underline: true } },
            A2: { value: 10, display: '10' },
            B1: { value: 75, display: '75' },
            C1: { value: 100, display: '100' }
          },
          merges: [],
          colWidths: {},
          rowHeights: {},
          rowCount: 10,
          colCount: 5,
          conditionalFormats: [
            {
              id: 'cf-tristate',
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
              dataBar: {
                min: { type: 'num', value: '0' },
                max: { type: 'num', value: '100' },
                color: '#2563EB',
                showValue: false
              }
            },
            {
              id: 'cf-icon',
              ranges: [{ startRow: 0, startCol: 2, endRow: 0, endCol: 2 }],
              priority: 4,
              type: 'iconSet',
              iconSet: {
                name: '3TrafficLights1',
                thresholds: [
                  { type: 'num', value: '30' },
                  { type: 'num', value: '70' }
                ]
              }
            }
          ]
        }
      ]
    }

    const html = buildPrintableSpreadsheetHtml(wb, 'KPI Report')
    // A1: tri-state bold:false & underline:false override base bold+underline, while conditional fill/color apply
    const a1Cell = /<td[^>]*>90<\/td>/.exec(html)?.[0] ?? ''
    expect(a1Cell).toContain('background-color: #FFC7CE')
    expect(a1Cell).toContain('color: #9C0006')
    expect(a1Cell).not.toContain('font-weight: 700')
    expect(a1Cell).not.toContain('underline')
    // A2: dark interpolated colorScale gets light autoContrastText
    const a2Cell = /<td[^>]*>10<\/td>/.exec(html)?.[0] ?? ''
    expect(a2Cell).toContain('color: #F8FAFC')
    // B1: dataBar linear-gradient + showValue:false omits "75"
    expect(html).toContain('linear-gradient(to right')
    expect(html).not.toContain('>75<')
    // C1: iconSet renders inline SVG alongside "100"
    expect(html).toContain('<svg')
    expect(html).toContain('100')
  })

  it('registers folder and root context actions that create valid .xlsx and .docx files (blocking .pi/.piframe and respecting locked file layers)', async () => {
    const project = makeTempDir('piframe-office-ctx-actions-')
    mkdirSync(path.join(project, 'reports'), { recursive: true })

    const providers: any[] = []
    let disposedCount = 0
    const ctx: PiframeMainContext = {
      extensionId: 'piframe-office',
      extensionDir: process.cwd(),
      projectPath: project,
      registerRpc: () => {},
      emit: () => {},
      registerFileTreeContextActions: (provider) => {
        providers.push(provider)
        return () => {
          disposedCount++
        }
      }
    }
    const dispose = activate(ctx)
    expect(providers).toHaveLength(1)
    const provider = providers[0]!

    // Folder node gets "New Excel document here" and "New Word document here"
    const folderActions = await provider.getContextActions(project, {
      path: 'reports',
      name: 'reports',
      kind: 'folder',
      extension: ''
    })
    expect(folderActions).toEqual([
      { id: 'new-excel', label: 'New Excel document here', icon: 'table' },
      { id: 'new-word', label: 'New Word document here', icon: 'fileText' }
    ])

    // Root gets "New Excel document" and "New Word document"
    const rootActions = await provider.getRootContextActions!(project)
    expect(rootActions).toEqual([
      { id: 'new-excel', label: 'New Excel document', icon: 'table' },
      { id: 'new-word', label: 'New Word document', icon: 'fileText' }
    ])

    // Files and reserved .pi / .piframe folders get no actions
    expect(
      await provider.getContextActions(project, { path: 'reports/a.xlsx', name: 'a.xlsx', kind: 'file', extension: 'xlsx' })
    ).toEqual([])
    expect(
      await provider.getContextActions(project, { path: '.pi', name: '.pi', kind: 'folder', extension: '' })
    ).toEqual([])
    expect(
      await provider.getContextActions(project, { path: '.piframe', name: '.piframe', kind: 'folder', extension: '' })
    ).toEqual([])

    // Running new-excel in 'reports' creates a valid OOXML Untitled.xlsx and returns openPath/renamePath
    const res1 = await provider.runContextAction(project, 'new-excel', 'reports')
    expect(res1).toEqual({
      status: 'ok',
      openPath: 'reports/Untitled.xlsx',
      renamePath: 'reports/Untitled.xlsx'
    })
    // Running again picks non-colliding Untitled-2.xlsx
    const res2 = await provider.runContextAction(project, 'new-excel', 'reports')
    expect(res2).toEqual({
      status: 'ok',
      openPath: 'reports/Untitled-2.xlsx',
      renamePath: 'reports/Untitled-2.xlsx'
    })
    // Running new-word at project root '' creates a valid OOXML Untitled.docx
    const res3 = await provider.runContextAction(project, 'new-word', '')
    expect(res3).toEqual({
      status: 'ok',
      openPath: 'Untitled.docx',
      renamePath: 'Untitled.docx'
    })

    // Verify both created files are real, readable OOXML documents (not empty 0-byte files!)
    const readXlsx = await readOfficeFile(project, 'reports/Untitled.xlsx')
    expect(readXlsx.kind).toBe('spreadsheet')
    if (readXlsx.kind === 'spreadsheet') {
      expect(readXlsx.format).toBe('xlsx')
      expect(readXlsx.workbook.sheets).toHaveLength(1)
    }
    const readDocx = await readOfficeFile(project, 'Untitled.docx')
    expect(readDocx.kind).toBe('document')
    if (readDocx.kind === 'document') {
      expect(readDocx.format).toBe('docx')
    }

    // Reserved folder target is rejected even if invoked directly
    const badRes = await provider.runContextAction(project, 'new-excel', '.piframe')
    expect(badRes.status).toBe('error')

    // Locked file layer error maps cleanly to needs_auth
    const lockedProviders: any[] = []
    const lockedDispose = activate({
      extensionId: 'piframe-office',
      extensionDir: process.cwd(),
      projectPath: project,
      registerRpc: () => {},
      emit: () => {},
      files: {
        stat: () => {
          throw new Error('ENOENT')
        },
        readBytes: () => {
          throw new Error('ENOENT')
        },
        writeBytes: () => {
          throw new Error('PIFRAME_FILE_LAYER_LOCKED: Unlock private files first.')
        }
      },
      registerFileTreeContextActions: (p) => {
        lockedProviders.push(p)
        return () => {}
      }
    })
    const lockedRes = await lockedProviders[0]!.runContextAction(project, 'new-excel', 'reports')
    expect(lockedRes).toEqual({
      status: 'needs_auth',
      mode: 'unlock',
      reason: 'PIFRAME_FILE_LAYER_LOCKED: Unlock private files first.'
    })

    lockedDispose()
    dispose()
    expect(disposedCount).toBe(1)
  })
})
