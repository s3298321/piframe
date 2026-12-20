/**
 * Word document (`.doc`/`.docx`) PDF export backend:
 * builds CSP-locked, sanitized printable HTML, renders to PDF via a hidden
 * sandboxed Electron `BrowserWindow`, and writes the result atomically.
 */

import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as electron from 'electron'
import type { DocumentPageMargins, DocumentWritePayload } from '../../../shared/types'
import { TEMP_FILE_SUFFIX } from '../files'
import { sanitizeOfficeHtml } from './docx-reader'

const TWIPS_PER_INCH = 1440
const DEFAULT_MARGIN_INCHES = 0.75
const MIN_MARGIN_INCHES = 0.25
const MAX_MARGIN_INCHES = 3

function escapeHtmlText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * Computes the default save path at the vault root for exporting `relPath` as PDF
 * (e.g. `notes/sub/spec.docx` -> `<vaultPath>/spec.pdf`).
 */
export function defaultPdfExportPath(vaultPath: string, relPath: string): string {
  const posixRel = relPath.replaceAll('\\', '/')
  const baseName = path.posix.basename(posixRel)
  const parsed = path.posix.parse(baseName)
  const stem = parsed.name.trim().length > 0 ? parsed.name.trim() : 'document'
  return path.join(vaultPath, `${stem}.pdf`)
}

/**
 * Converts OOXML twips (1 inch = 1440 twips) to inches, clamping to `[0.25, 3]`.
 */
export function twipsToInches(
  twips: number | undefined,
  fallbackInches = DEFAULT_MARGIN_INCHES
): number {
  const clampedFallback = Math.min(MAX_MARGIN_INCHES, Math.max(MIN_MARGIN_INCHES, fallbackInches))
  if (twips === undefined || !Number.isFinite(twips) || twips <= 0) {
    return clampedFallback
  }
  const inches = twips / TWIPS_PER_INCH
  return Math.min(MAX_MARGIN_INCHES, Math.max(MIN_MARGIN_INCHES, inches))
}

const PRINT_STYLESHEET = `
:root {
  color-scheme: light;
}
*, *::before, *::after {
  box-sizing: border-box;
}
html, body {
  margin: 0;
  padding: 0;
  background: #ffffff;
  color: #111111;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif;
  font-size: 11pt;
  line-height: 1.55;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
main {
  width: 100%;
  overflow-wrap: break-word;
}
h1, h2, h3, h4, h5, h6 {
  color: #111111;
  font-weight: 700;
  line-height: 1.25;
  margin: 1.15em 0 0.45em;
  page-break-after: avoid;
  break-after: avoid;
}
h1:first-child, h2:first-child, h3:first-child, p:first-child {
  margin-top: 0;
}
h1 { font-size: 20pt; }
h2 { font-size: 16pt; }
h3 { font-size: 13.5pt; }
h4 { font-size: 12pt; }
h5 { font-size: 11pt; }
h6 { font-size: 10.5pt; color: #333333; }
p {
  margin: 0 0 0.7em;
  orphans: 3;
  widows: 3;
}
blockquote {
  margin: 0.8em 0;
  padding: 0.25em 0 0.25em 1em;
  border-left: 3px solid #cccccc;
  color: #333333;
}
ul, ol {
  margin: 0.4em 0 0.8em;
  padding-left: 1.6em;
}
li {
  margin: 0.2em 0;
}
li > p {
  margin: 0 0 0.25em;
}
hr {
  border: 0;
  border-top: 1px solid #cccccc;
  margin: 1.2em 0;
}
a {
  color: #0b57d0;
  text-decoration: underline;
}
code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.92em;
  background: #f4f4f5;
  padding: 0.1em 0.3em;
  border-radius: 3px;
}
pre {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 9.5pt;
  background: #f6f8fa;
  border: 1px solid #e2e8f0;
  border-radius: 4px;
  padding: 0.75em 0.9em;
  white-space: pre-wrap;
  word-break: break-word;
  page-break-inside: avoid;
  break-inside: avoid;
}
pre code {
  background: transparent;
  padding: 0;
}
mark {
  padding: 0.05em 0.15em;
  border-radius: 2px;
}
table {
  width: 100%;
  border-collapse: collapse;
  margin: 0.9em 0;
  font-size: 10pt;
}
th, td {
  border: 1px solid #cbd5e1;
  padding: 6px 8px;
  vertical-align: top;
  text-align: left;
}
th {
  font-weight: 700;
  background-color: #f8fafc;
}
th p, td p {
  margin: 0 0 0.3em;
}
th p:last-child, td p:last-child {
  margin-bottom: 0;
}
tr {
  page-break-inside: avoid;
  break-inside: avoid;
}
img {
  max-width: 100%;
  height: auto;
  display: inline-block;
  page-break-inside: avoid;
  break-inside: avoid;
}
`.trim()

/**
 * Sanitizes document HTML and wraps it in a standalone, CSP-locked,
 * white-paper printable HTML document ready for `BrowserWindow.webContents.printToPDF`.
 */
export function buildPrintableDocumentHtml(payload: DocumentWritePayload, title: string): string {
  const safeBody = sanitizeOfficeHtml(payload.html)
  const safeTitle = escapeHtmlText(title.trim().length > 0 ? title.trim() : 'Document')

  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\';">',
    `<title>${safeTitle}</title>`,
    `<style>${PRINT_STYLESHEET}</style>`,
    '</head>',
    `<body><main>${safeBody}</main></body>`,
    '</html>'
  ].join('\n')
}

/**
 * Renders a printable HTML document string into a PDF buffer using a hidden,
 * sandboxed, JavaScript-disabled Electron `BrowserWindow`.
 */
export async function renderPrintableHtmlToPdfBuffer(
  printableHtml: string,
  pageMargins?: DocumentPageMargins
): Promise<Buffer> {
  const BrowserWindowCtor = (
    electron as unknown as { BrowserWindow?: typeof electron.BrowserWindow }
  ).BrowserWindow

  if (typeof BrowserWindowCtor !== 'function') {
    throw new Error('PDF export requires the Electron main process (BrowserWindow unavailable).')
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-pdf-'))
  const tmpHtmlPath = path.join(tmpDir, 'document.html')
  let win: electron.BrowserWindow | null = null

  try {
    writeFileSync(tmpHtmlPath, printableHtml, 'utf8')

    win = new BrowserWindowCtor({
      show: false,
      width: 816,
      height: 1056,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        javascript: false
      }
    })

    await win.loadFile(tmpHtmlPath)

    const pdfBytes = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'Letter',
      margins: {
        top: twipsToInches(pageMargins?.top),
        bottom: twipsToInches(pageMargins?.bottom),
        left: twipsToInches(pageMargins?.left),
        right: twipsToInches(pageMargins?.right)
      }
    })

    return Buffer.from(pdfBytes)
  } finally {
    if (win !== null && !win.isDestroyed()) {
      win.destroy()
    }
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

function getNodeErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

/**
 * Ensures `targetAbsPath` ends with `.pdf` and writes `pdfBytes` atomically
 * via a same-directory temp file and rename. Returns the final written path.
 */
export function writePdfAtomic(targetAbsPath: string, pdfBytes: Buffer): string {
  const trimmed = targetAbsPath.trim()
  if (trimmed.length === 0) {
    throw new Error('Target PDF path must not be empty.')
  }

  const finalPath =
    path.extname(trimmed).toLowerCase() === '.pdf' ? trimmed : `${trimmed}.pdf`
  const dir = path.dirname(finalPath)
  const base = path.basename(finalPath)
  mkdirSync(dir, { recursive: true })

  const tmpPath = path.join(dir, `.${base}.${randomUUID()}${TEMP_FILE_SUFFIX}`)
  try {
    writeFileSync(tmpPath, pdfBytes, { flag: 'wx' })
    try {
      renameSync(tmpPath, finalPath)
    } catch (renameErr: unknown) {
      const code = getNodeErrorCode(renameErr)
      if (code === 'EXDEV' || code === 'EEXIST' || code === 'EPERM') {
        copyFileSync(tmpPath, finalPath)
        unlinkSync(tmpPath)
      } else {
        throw renameErr
      }
    }
    return finalPath
  } catch (err: unknown) {
    try {
      if (existsSync(tmpPath)) {
        unlinkSync(tmpPath)
      }
    } catch {
      // Best-effort temp cleanup.
    }
    throw err
  }
}
