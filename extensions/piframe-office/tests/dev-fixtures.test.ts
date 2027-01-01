import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { readDocxBuffer } from '../src/main/project/office/docx-reader'
import { readXlsxBuffer } from '../src/main/project/office/spreadsheet-io'

const SEED_PATH = path.resolve(import.meta.dirname, '../dev-fixtures/seed.mjs')

const tempDirs: string[] = []
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('piframe-office dev-fixtures seed', () => {
  it('generates valid .docx and .xlsx fixtures readable by piframe-office codecs', async () => {
    expect(existsSync(SEED_PATH)).toBe(true)
    const projectDir = mkdtempSync(path.join(tmpdir(), 'piframe-office-seed-'))
    tempDirs.push(projectDir)

    const mod = (await import(pathToFileURL(SEED_PATH).href)) as {
      seed: (ctx: { projectDir: string }) => Promise<void> | void
    }
    await mod.seed({ projectDir })

    const docxPath = path.join(projectDir, 'documents', 'project-brief.docx')
    const xlsxPath = path.join(projectDir, 'spreadsheets', 'budget-tracker.xlsx')
    expect(existsSync(docxPath)).toBe(true)
    expect(existsSync(xlsxPath)).toBe(true)

    const doc = await readDocxBuffer(readFileSync(docxPath))
    expect(doc.html).toContain('Local Workspace Brief')
    expect(doc.html).toContain('<table')
    expect(doc.html).toContain('Markdown')

    const wb = await readXlsxBuffer(readFileSync(xlsxPath))
    expect(wb.workbook.sheets.length).toBeGreaterThanOrEqual(2)
    const firstSheet = wb.workbook.sheets[0]!
    const cells = Object.values(firstSheet.cells)
    expect(cells.some((c) => typeof c.formula === 'string' && /SUM/i.test(c.formula))).toBe(true)
    expect(cells.some((c) => typeof c.formula === 'string' && /AVERAGE/i.test(c.formula))).toBe(
      true
    )
  })
})
