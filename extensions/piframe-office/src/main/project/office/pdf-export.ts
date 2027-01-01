/**
 * Office (`.doc`, `.docx`, `.xlsx`, `.xls`) PDF export backend:
 * builds CSP-locked, sanitized printable HTML, renders to PDF via a hidden
 * sandboxed Electron `BrowserWindow`, and writes the result atomically.
 *
 * Loads `electron` dynamically so the bundle works cleanly in both Electron
 * main process and standalone Node/Vitest environments.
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
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import {
  type ResolvedIcon,
  evaluateSheetConditionalFormats
} from '../../../core/spreadsheet/conditional-formatting'
import { formatCellDisplay } from '../../../core/spreadsheet/formulas'
import type {
  DocumentPageMargins,
  DocumentWritePayload,
  SpreadsheetBorderSide,
  SpreadsheetSheetData,
  SpreadsheetWorkbookData
} from '../../../shared/types'
import { TEMP_FILE_SUFFIX } from '../files'
import { sanitizeOfficeHtml } from './docx-reader'
import { formatA1, parseA1 } from './spreadsheet-io'

const TWIPS_PER_INCH = 1440
const DEFAULT_MARGIN_INCHES = 0.75
const MIN_MARGIN_INCHES = 0.25
const MAX_MARGIN_INCHES = 3

interface ElectronBrowserWindowLike {
  loadFile: (filePath: string) => Promise<void>
  webContents: {
    printToPDF: (options: Record<string, unknown>) => Promise<Uint8Array | Buffer>
  }
  isDestroyed: () => boolean
  destroy: () => void
}

export interface ElectronSaveDialogOptions {
  title?: string
  defaultPath?: string
  filters?: Array<{ name: string; extensions: string[] }>
  properties?: string[]
}

export interface ElectronModuleLike {
  BrowserWindow?: {
    new (options: Record<string, unknown>): ElectronBrowserWindowLike
    getFocusedWindow?: () => unknown
  }
  dialog?: {
    showSaveDialog: (
      ...args: unknown[]
    ) => Promise<{ canceled: boolean; filePath?: string }>
  }
}

export async function loadElectronModule(): Promise<ElectronModuleLike | null> {
  try {
    const req = createRequire(import.meta.url)
    const mod = req('electron') as ElectronModuleLike | string
    if (mod && typeof mod === 'object') {
      return mod
    }
  } catch {
    // Fall through to dynamic ESM import.
  }
  try {
    const specifier = 'electron'
    const mod = (await import(/* @vite-ignore */ specifier)) as ElectronModuleLike
    if (mod && typeof mod === 'object') {
      return mod
    }
  } catch {
    // Electron is unavailable outside the Electron main process.
  }
  return null
}

function escapeHtmlText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * Computes the default save path at the project root for exporting `relPath` as PDF
 * (e.g. `notes/sub/spec.docx` -> `<projectPath>/spec.pdf`).
 */
export function defaultPdfExportPath(projectPath: string, relPath: string): string {
  const posixRel = relPath.replaceAll('\\', '/')
  const baseName = path.posix.basename(posixRel)
  const parsed = path.posix.parse(baseName)
  const stem = parsed.name.trim().length > 0 ? parsed.name.trim() : 'document'
  return path.join(projectPath, `${stem}.pdf`)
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
.sheet-section {
  page-break-after: always;
  break-after: page;
}
.sheet-section:last-child {
  page-break-after: auto;
  break-after: auto;
}
.sheet-section td { border: 0.5pt solid #cbd5e1; }
.sheet-empty {
  color: #64748b;
  font-style: italic;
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

function safeCssColor(color: string | undefined): string | null {
  if (!color) return null
  const trimmed = color.trim()
  if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed)) return trimmed
  if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/.test(trimmed)) {
    return trimmed
  }
  return null
}

function safeCssFontFamily(raw: string | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim().slice(0, 80)
  // Strict allowlist: font names containing letters, digits, spaces, hyphens, underscores, commas only.
  if (!/^[a-zA-Z0-9 ,_-]+$/.test(trimmed)) return null
  return trimmed
}

function borderSideToPrintCss(side: SpreadsheetBorderSide | undefined): string | null {
  if (!side) return null
  const color = safeCssColor(side.color) ?? '#1e293b'
  switch (side.style) {
    case 'thin':
      return `1px solid ${color}`
    case 'medium':
      return `2px solid ${color}`
    case 'thick':
      return `3px solid ${color}`
    case 'dashed':
      return `1px dashed ${color}`
    case 'dotted':
      return `1px dotted ${color}`
    case 'double':
      return `3px double ${color}`
    default:
      return null
  }
}

function hexToRgba(hex: string, alpha: number): string | null {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim())
  if (!m) return null
  const n = Number.parseInt(m[1]!, 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

function renderPrintIconSvg(icon: ResolvedIcon): string {
  // Strictly hardcoded SVG shapes/colors indexed by icon set & rank — zero user input interpolated.
  const pct = icon.count > 1 ? icon.index / (icon.count - 1) : 1
  const color =
    icon.set.includes('Gray')
      ? '#64748b'
      : icon.set === '4RedToBlack'
        ? ['#1e293b', '#64748b', '#f87171', '#dc2626'][icon.index] ?? '#dc2626'
        : pct >= 0.66
          ? '#16a34a'
          : pct >= 0.33
            ? '#eab308'
            : '#dc2626'

  let body: string
  if (icon.set.includes('Arrows')) {
    const rot =
      icon.count === 3
        ? [180, 90, 0][icon.index] ?? 0
        : icon.count === 4
          ? [180, 135, 45, 0][icon.index] ?? 0
          : [180, 135, 90, 45, 0][icon.index] ?? 0
    body = `<g transform="rotate(${rot} 6 6)"><path d="M6 1.5L10.5 6H7.5V10.5H4.5V6H1.5Z" fill="${color}"/></g>`
  } else if (icon.set === '3Flags') {
    body = `<path d="M3 1.5v9M3 2h7l-1.8 2.5L10 7H3" fill="${color}" stroke="${color}" stroke-width="1"/>`
  } else if (icon.set.includes('Rating')) {
    const bars = icon.count
    const filled = icon.index + 1
    const parts: string[] = []
    for (let i = 0; i < bars; i++) {
      const h = 3 + i * 2
      const x = 1 + i * (10 / bars)
      const w = Math.max(1.4, 10 / bars - 0.8)
      const fill = i < filled ? '#2563eb' : '#cbd5e1'
      parts.push(`<rect x="${x.toFixed(1)}" y="${11 - h}" width="${w.toFixed(1)}" height="${h}" fill="${fill}"/>`)
    }
    body = parts.join('')
  } else if (icon.set === '5Quarters') {
    const r = 4.5
    if (icon.index === 0) {
      body = `<circle cx="6" cy="6" r="${r}" fill="none" stroke="#475569" stroke-width="1.2"/>`
    } else if (icon.index === 4) {
      body = `<circle cx="6" cy="6" r="${r}" fill="#475569"/>`
    } else {
      const angle = (icon.index / 4) * Math.PI * 2 - Math.PI / 2
      const x = (6 + r * Math.cos(angle)).toFixed(2)
      const y = (6 + r * Math.sin(angle)).toFixed(2)
      const largeArc = icon.index > 2 ? 1 : 0
      body = `<circle cx="6" cy="6" r="${r}" fill="none" stroke="#475569" stroke-width="1"/><path d="M6 6L6 1.5A4.5 4.5 0 ${largeArc} 1 ${x} ${y}Z" fill="#475569"/>`
    }
  } else if (icon.set === '3Symbols' || icon.set === '3Symbols2') {
    if (icon.index === 2) {
      body = `<circle cx="6" cy="6" r="5" fill="#16a34a"/><path d="M3.5 6.2L5.3 8L8.8 4.2" fill="none" stroke="#ffffff" stroke-width="1.5" stroke-linecap="round"/>`
    } else if (icon.index === 1) {
      body = `<circle cx="6" cy="6" r="5" fill="#eab308"/><path d="M6 3.2v3.3M6 8.5v.8" stroke="#ffffff" stroke-width="1.5" stroke-linecap="round"/>`
    } else {
      body = `<circle cx="6" cy="6" r="5" fill="#dc2626"/><path d="M4 4l4 4M8 4l-4 4" stroke="#ffffff" stroke-width="1.5" stroke-linecap="round"/>`
    }
  } else {
    // Traffic lights / signs / circles
    body = `<circle cx="6" cy="6" r="4.5" fill="${color}"/>`
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" width="11" height="11" style="display:inline-block;vertical-align:middle;margin-right:4px" aria-hidden="true">${body}</svg>`
}

function renderSheetSectionHtml(
  sheet: SpreadsheetSheetData,
  workbook: SpreadsheetWorkbookData,
  sheetIndex: number
): string {
  const heading = `<h2>${escapeHtmlText(sheet.name)}</h2>`
  const cfMap = evaluateSheetConditionalFormats(workbook, sheetIndex)
  const coords: Array<{ row: number; col: number }> = []
  for (const addr of Object.keys(sheet.cells)) {
    const parsed = parseA1(addr)
    if (parsed) coords.push(parsed)
  }
  if (coords.length === 0) {
    return `<section class="sheet-section">${heading}<p class="sheet-empty">(Empty sheet)</p></section>`
  }

  let minRow = Number.POSITIVE_INFINITY
  let maxRow = 0
  let minCol = Number.POSITIVE_INFINITY
  let maxCol = 0
  for (const c of coords) {
    minRow = Math.min(minRow, c.row)
    maxRow = Math.max(maxRow, c.row)
    minCol = Math.min(minCol, c.col)
    maxCol = Math.max(maxCol, c.col)
  }

  const rowsHtml: string[] = []
  for (let r = minRow; r <= maxRow; r += 1) {
    const cellsHtml: string[] = []
    for (let c = minCol; c <= maxCol; c += 1) {
      const addr = formatA1(r, c)
      const cell = sheet.cells[addr]
      const cf = cfMap.get(addr)
      const cfStyle = cf?.style
      const st = cell?.style

      const hideValue = cf?.dataBar?.showValue === false || cf?.icon?.showValue === false
      const rawText = hideValue
        ? ''
        : cell === undefined
          ? ''
          : cfStyle?.numFmt && cell.value !== undefined && cell.value !== null
            ? formatCellDisplay(cell.value, cfStyle.numFmt)
            : cell.display !== undefined && cell.display.length > 0
              ? cell.display
              : cell.value !== undefined && cell.value !== null
                ? String(cell.value)
                : cell.formula ?? ''

      const styles: string[] = []
      const effBold = cfStyle?.bold !== undefined ? cfStyle.bold : Boolean(st?.bold)
      const effItalic = cfStyle?.italic !== undefined ? cfStyle.italic : Boolean(st?.italic)
      const effUnderline = cfStyle?.underline !== undefined ? cfStyle.underline : Boolean(st?.underline)
      const effStrike = cfStyle?.strike !== undefined ? cfStyle.strike : Boolean(st?.strike)

      if (effBold) styles.push('font-weight: 700')
      if (effItalic) styles.push('font-style: italic')
      const deco = [effUnderline ? 'underline' : '', effStrike ? 'line-through' : '']
        .filter(Boolean)
        .join(' ')
      if (deco) styles.push(`text-decoration: ${deco}`)
      if (typeof st?.fontSize === 'number' && Number.isFinite(st.fontSize) && st.fontSize >= 6 && st.fontSize <= 72) {
        styles.push(`font-size: ${st.fontSize}pt`)
      }
      const fontFam = safeCssFontFamily(st?.fontFamily)
      if (fontFam) styles.push(`font-family: ${fontFam}`)
      if (st?.align === 'center' || st?.align === 'right' || st?.align === 'left') {
        styles.push(`text-align: ${st.align}`)
      }
      if (st?.valign === 'top' || st?.valign === 'middle' || st?.valign === 'bottom') {
        styles.push(`vertical-align: ${st.valign}`)
      }
      if (typeof st?.indent === 'number' && Number.isFinite(st.indent) && st.indent > 0) {
        const clampedIndent = Math.min(15, Math.floor(st.indent))
        styles.push(`padding-left: ${8 + clampedIndent * 12}px`)
      }
      const explicitFg = safeCssColor(cfStyle?.color ?? st?.color)
      const fg = explicitFg ?? safeCssColor(cf?.autoContrastText)
      if (fg) styles.push(`color: ${fg}`)
      const bg = safeCssColor(cfStyle?.fill ?? st?.fill)
      if (bg) styles.push(`background-color: ${bg}`)

      if (cf?.dataBar) {
        const barColor = safeCssColor(cf.dataBar.color) ?? '#2563EB'
        const barTint = hexToRgba(barColor, 0.32) ?? barColor
        const pct = (Math.round(cf.dataBar.ratio * 1000) / 10).toFixed(1)
        styles.push(
          `background-image: linear-gradient(to right, ${barTint} 0%, ${barTint} ${pct}%, transparent ${pct}%, transparent 100%)`
        )
      }

      const effTop = cfStyle?.borders?.top ?? st?.borders?.top
      const effRight = cfStyle?.borders?.right ?? st?.borders?.right
      const effBottom = cfStyle?.borders?.bottom ?? st?.borders?.bottom
      const effLeft = cfStyle?.borders?.left ?? st?.borders?.left
      const bt = borderSideToPrintCss(effTop)
      const br = borderSideToPrintCss(effRight)
      const bb = borderSideToPrintCss(effBottom)
      const bl = borderSideToPrintCss(effLeft)
      if (bt) styles.push(`border-top: ${bt}`)
      if (br) styles.push(`border-right: ${br}`)
      if (bb) styles.push(`border-bottom: ${bb}`)
      if (bl) styles.push(`border-left: ${bl}`)

      const styleAttr = styles.length > 0 ? ` style="${styles.join('; ')}"` : ''
      const iconHtml = cf?.icon ? renderPrintIconSvg(cf.icon) : ''
      cellsHtml.push(`<td${styleAttr}>${iconHtml}${escapeHtmlText(rawText)}</td>`)
    }
    rowsHtml.push(`<tr>${cellsHtml.join('')}</tr>`)
  }

  return `<section class="sheet-section">${heading}<table><tbody>${rowsHtml.join('')}</tbody></table></section>`
}

/**
 * Renders a spreadsheet workbook into a CSP-locked printable HTML document for PDF export.
 */
export function buildPrintableSpreadsheetHtml(
  workbook: SpreadsheetWorkbookData,
  title: string
): string {
  const safeTitle = escapeHtmlText(title.trim().length > 0 ? title.trim() : 'Spreadsheet')
  const body = workbook.sheets
    .map((sheet, idx) => renderSheetSectionHtml(sheet, workbook, idx))
    .join('\n')
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\';">',
    `<title>${safeTitle}</title>`,
    `<style>${PRINT_STYLESHEET}</style>`,
    '</head>',
    `<body><main>${body}</main></body>`,
    '</html>'
  ].join('\n')
}

/**
 * Renders a printable HTML document string into a PDF buffer using a hidden,
 * sandboxed, JavaScript-disabled Electron `BrowserWindow`.
 */
export async function renderPrintableHtmlToPdfBuffer(
  printableHtml: string,
  pageMargins?: DocumentPageMargins,
  options?: { landscape?: boolean; electronModule?: ElectronModuleLike | null }
): Promise<Buffer> {
  const electronMod =
    options?.electronModule !== undefined ? options.electronModule : await loadElectronModule()
  const BrowserWindowCtor = electronMod?.BrowserWindow

  if (typeof BrowserWindowCtor !== 'function') {
    throw new Error('PDF export requires the Electron main process (BrowserWindow unavailable).')
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-pdf-'))
  const tmpHtmlPath = path.join(tmpDir, 'document.html')
  let win: ElectronBrowserWindowLike | null = null

  try {
    writeFileSync(tmpHtmlPath, printableHtml, 'utf8')

    win = new BrowserWindowCtor({
      show: false,
      width: options?.landscape ? 1056 : 816,
      height: options?.landscape ? 816 : 1056,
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
      landscape: Boolean(options?.landscape),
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

  const finalPath = path.extname(trimmed).toLowerCase() === '.pdf' ? trimmed : `${trimmed}.pdf`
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
