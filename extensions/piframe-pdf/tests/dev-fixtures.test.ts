import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
import { afterEach, describe, expect, it } from 'vitest'

const SEED_PATH = path.resolve(import.meta.dirname, '../dev-fixtures/seed.mjs')

const tempDirs: string[] = []
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('piframe-pdf dev-fixtures seed', () => {
  it('generates a valid 2-page PDF with selectable text and outline bookmarks', async () => {
    expect(existsSync(SEED_PATH)).toBe(true)
    const projectDir = mkdtempSync(path.join(tmpdir(), 'piframe-pdf-seed-'))
    tempDirs.push(projectDir)

    const mod = (await import(pathToFileURL(SEED_PATH).href)) as {
      seed: (ctx: { projectDir: string }) => Promise<void> | void
    }
    await mod.seed({ projectDir })

    const pdfPath = path.join(projectDir, 'documents', 'sample-spec.pdf')
    expect(existsSync(pdfPath)).toBe(true)

    const bytes = readFileSync(pdfPath)
    const rawLatin1 = bytes.toString('latin1')
    expect(rawLatin1.startsWith('%PDF-1.4')).toBe(true)
    expect(rawLatin1).toContain('%%EOF')
    expect(rawLatin1).toContain('/Outlines')

    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(bytes),
      useSystemFonts: true,
      disableFontFace: true,
      verbosity: 0
    })
    const pdfDoc = await loadingTask.promise
    try {
      expect(pdfDoc.numPages).toBe(2)

      const page1 = await pdfDoc.getPage(1)
      const text1 = (await page1.getTextContent()).items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
      expect(text1).toContain('piframe')

      const page2 = await pdfDoc.getPage(2)
      const text2 = (await page2.getTextContent()).items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
      expect(text2.trim().length).toBeGreaterThan(10)

      const outline = await pdfDoc.getOutline()
      expect(Array.isArray(outline)).toBe(true)
      expect(outline!.length).toBeGreaterThanOrEqual(2)
    } finally {
      await loadingTask.destroy()
    }
  })
})
