import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ExtensionBackendFilesApi } from '../../src/shared/types'
import {
  readOfficeFile,
  writeOfficeDocument,
  writeOfficeSpreadsheet
} from '../../src/main/project/office/index'

function createInMemoryFilesApi(): {
  api: ExtensionBackendFilesApi
  store: Map<string, Uint8Array>
} {
  const store = new Map<string, Uint8Array>()
  const hashOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
  const api: ExtensionBackendFilesApi = {
    stat(relPath) {
      const bytes = store.get(relPath)
      if (!bytes) throw new Error(`ENOENT: ${relPath}`)
      const name = path.posix.basename(relPath)
      const dot = name.lastIndexOf('.')
      return {
        path: relPath,
        name,
        extension: dot > 0 ? name.slice(dot + 1).toLowerCase() : '',
        size: bytes.byteLength,
        mtimeMs: 1234,
        hash: hashOf(bytes)
      }
    },
    readBytes(relPath) {
      const bytes = store.get(relPath)
      if (!bytes) throw new Error(`ENOENT: ${relPath}`)
      return {
        ...this.stat(relPath),
        bytes: new Uint8Array(bytes)
      }
    },
    writeBytes(relPath, bytes, expectedHash) {
      const existing = store.get(relPath)
      if (expectedHash && existing && hashOf(existing) !== expectedHash) {
        return { status: 'conflict', diskMtimeMs: 1234, diskHash: hashOf(existing) }
      }
      store.set(relPath, new Uint8Array(bytes))
      return { status: 'ok', mtimeMs: 1235, hash: hashOf(bytes) }
    }
  }
  return { api, store }
}

describe('piframe-office via host ctx.files (decoupled from disk)', () => {
  let projectDir: string

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(tmpdir(), 'piframe-office-host-'))
  })

  afterEach(() => {
    rmSync(projectDir, { recursive: true, force: true })
  })

  it('writes and reads .docx and .xlsx purely through injected ctx.files without touching disk', async () => {
    const { api, store } = createInMemoryFilesApi()

    const docWrite = await writeOfficeDocument(
      projectDir,
      'private/memo.docx',
      { html: '<p>Confidential memo text</p>' },
      null,
      api
    )
    expect(docWrite.status).toBe('ok')
    expect(store.has('private/memo.docx')).toBe(true)

    const docRead = await readOfficeFile(projectDir, 'private/memo.docx', api)
    expect(docRead.kind).toBe('document')
    if (docRead.kind === 'document') {
      expect(docRead.html).toContain('Confidential memo text')
    }

    const xlsWrite = await writeOfficeSpreadsheet(
      projectDir,
      'private/budget.xlsx',
      {
        sheets: [
          {
            name: 'Budget',
            cells: { A1: { value: 'Secret Item' }, B1: { value: 4200 } },
            merges: [],
            colWidths: {},
            rowHeights: {},
            rowCount: 10,
            colCount: 5
          }
        ],
        activeSheetIndex: 0
      },
      null,
      api
    )
    expect(xlsWrite.status).toBe('ok')

    const xlsRead = await readOfficeFile(projectDir, 'private/budget.xlsx', api)
    expect(xlsRead.kind).toBe('spreadsheet')
    if (xlsRead.kind === 'spreadsheet') {
      expect(xlsRead.workbook.sheets[0]?.cells['A1']?.value).toBe('Secret Item')
      expect(xlsRead.workbook.sheets[0]?.cells['B1']?.value).toBe(4200)
    }
  })
})
