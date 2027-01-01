import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildPrintableDocumentHtml,
  defaultPdfExportPath,
  twipsToInches,
  writePdfAtomic
} from '../../src/main/project/office/pdf-export'

const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'piframe-pdf-export-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('pdf-export', () => {
  it('computes defaultPdfExportPath at the project root for root and nested .doc/.docx files', () => {
    const projectRoot = path.join('/Users', 'alice', 'MyProject')
    expect(defaultPdfExportPath(projectRoot, 'report.docx')).toBe(path.join(projectRoot, 'report.pdf'))
    expect(defaultPdfExportPath(projectRoot, 'memo.doc')).toBe(path.join(projectRoot, 'memo.pdf'))
    expect(defaultPdfExportPath(projectRoot, 'notes/sub/spec.docx')).toBe(
      path.join(projectRoot, 'spec.pdf')
    )
    expect(defaultPdfExportPath(projectRoot, 'archive\\2026\\legacy.doc')).toBe(
      path.join(projectRoot, 'legacy.pdf')
    )
  })

  it('converts twips to inches with default fallback and [0.25, 3] clamping', () => {
    expect(twipsToInches(undefined)).toBe(0.75)
    expect(twipsToInches(undefined, 1)).toBe(1)
    expect(twipsToInches(0)).toBe(0.75)
    expect(twipsToInches(-100)).toBe(0.75)
    expect(twipsToInches(Number.NaN)).toBe(0.75)
    expect(twipsToInches(1440)).toBe(1)
    expect(twipsToInches(1080)).toBe(0.75)
    expect(twipsToInches(720)).toBe(0.5)
    expect(twipsToInches(100)).toBe(0.25)
    expect(twipsToInches(10_000)).toBe(3)
  })

  it('builds CSP-locked printable HTML with escaped title, sanitized XSS payloads, and preserved table/style markup', () => {
    const html = buildPrintableDocumentHtml(
      {
        html: [
          '<h1>Quarterly &amp; Annual</h1>',
          '<script>window.evil = 1</script>',
          '<p onclick="alert(1)" style="text-align: center; color: #223344">Summary</p>',
          '<a href="javascript:alert(2)">BadLink</a>',
          '<a href="https://example.com">GoodLink</a>',
          '<img src="x" onerror="alert(3)">',
          `<img src="${TINY_PNG_DATA_URI}" width="64" height="64" alt="Dot">`,
          '<table><tbody><tr><th style="background-color: #e2e8f0" colspan="2"><p>Header</p></th></tr>',
          '<tr><td style="background-color: #dbeafe"><p>Cell A</p></td><td><p>Cell B</p></td></tr></tbody></table>'
        ].join('')
      },
      'Q1 <Report> & "Notes"'
    )

    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain(
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\';">'
    )
    expect(html).toContain('<title>Q1 &lt;Report&gt; &amp; &quot;Notes&quot;</title>')

    // XSS stripped
    expect(html).not.toContain('<script')
    expect(html).not.toContain('window.evil')
    expect(html).not.toContain('onclick')
    expect(html).not.toContain('onerror')
    expect(html).not.toContain('javascript:')

    // Safe markup & table styles preserved
    expect(html).toContain('<h1>Quarterly &amp; Annual</h1>')
    expect(html).toContain('style="text-align: center; color: #223344"')
    expect(html).toContain('href="https://example.com"')
    expect(html).toContain(`src="${TINY_PNG_DATA_URI}"`)
    expect(html).toContain('<th style="background-color: #e2e8f0" colspan="2">')
    expect(html).toContain('<td style="background-color: #dbeafe">')
    expect(html).toContain('page-break-inside: avoid')
  })

  it('writes PDF bytes atomically, enforces .pdf extension, overwrites existing files cleanly, and leaves no temp files', () => {
    const dir = makeTempDir()
    const pdfHeader = Buffer.from('%PDF-1.4\n%fake-pdf-v1\n', 'utf8')

    // Appends `.pdf` when missing
    const noExtTarget = path.join(dir, 'nested', 'exported')
    const writtenPath = writePdfAtomic(noExtTarget, pdfHeader)
    expect(writtenPath).toBe(`${noExtTarget}.pdf`)
    expect(existsSync(writtenPath)).toBe(true)
    expect(readFileSync(writtenPath).equals(pdfHeader)).toBe(true)

    // Overwrites existing `.pdf` atomically
    const pdfV2 = Buffer.from('%PDF-1.4\n%fake-pdf-v2-updated\n', 'utf8')
    const overwrittenPath = writePdfAtomic(writtenPath, pdfV2)
    expect(overwrittenPath).toBe(writtenPath)
    expect(readFileSync(writtenPath).equals(pdfV2)).toBe(true)

    // No `.piframe.tmp` artifacts remain
    const entries = readdirSync(path.dirname(writtenPath))
    expect(entries).toEqual(['exported.pdf'])
  })
})
