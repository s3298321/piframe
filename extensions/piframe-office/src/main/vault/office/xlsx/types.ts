/**
 * Shared OOXML SpreadsheetML (`.xlsx`) constants, namespaces, built-in formats,
 * color/theme helpers, Excel date serial conversions, A1 address utilities,
 * XML local-name query helpers, and shared-formula reference shifting.
 */

import type { SpreadsheetMergeRange, SpreadsheetSheetData } from '../../../../shared/types'
import {
  type XmlElement,
  type XmlNode,
  getLocalName
} from '../ooxml'

// --- OOXML Namespaces & Content Types ---

export const NS_SPREADSHEETML = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
export const NS_OFFICE_RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
export const NS_PACKAGE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'
export const NS_CONTENT_TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types'
export const NS_X14 = 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main'
export const NS_XM = 'http://schemas.microsoft.com/office/excel/2006/main'
export const NS_DRAWINGML = 'http://schemas.openxmlformats.org/drawingml/2006/main'
export const NS_SPREADSHEET_DRAWING =
  'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'
export const NS_CHART = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
export const X14_DATA_VALIDATIONS_EXT_URI = '{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}'

export const REL_TYPE_OFFICE_DOCUMENT =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument'
export const REL_TYPE_WORKSHEET =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet'
export const REL_TYPE_STYLES =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles'
export const REL_TYPE_SHARED_STRINGS =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings'
export const REL_TYPE_THEME =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme'
export const REL_TYPE_CALC_CHAIN =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain'
export const REL_TYPE_CHARTSHEET =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet'
export const REL_TYPE_DRAWING =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing'
export const REL_TYPE_CHART =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart'

export const CT_RELS = 'application/vnd.openxmlformats-package.relationships+xml'
export const CT_XML = 'application/xml'
export const CT_WORKBOOK =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
export const CT_WORKSHEET =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml'
export const CT_STYLES =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml'
export const CT_SHARED_STRINGS =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml'
export const CT_CALC_CHAIN =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml'
export const CT_DRAWING = 'application/vnd.openxmlformats-officedocument.drawing+xml'
export const CT_CHART = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml'

// --- Dimensions & Unit Conversions ---

export const DEFAULT_MIN_ROWS = 1
export const DEFAULT_MIN_COLS = 1
export const EXCEL_CHAR_TO_PX = 8
export const MAX_XLSX_ROWS = 1_048_576
export const MAX_XLSX_COLS = 16_384

export function excelColWidthToPx(chars: number): number {
  return Math.max(1, Math.round(chars * EXCEL_CHAR_TO_PX))
}

export function pxToExcelColWidth(px: number): number {
  return px / EXCEL_CHAR_TO_PX
}

export function excelRowHeightPtToPx(pt: number): number {
  return Math.max(1, Math.round((pt * 4) / 3))
}

export function pxToExcelRowHeightPt(px: number): number {
  return (px * 3) / 4
}

export function createEmptySheetData(name: string): SpreadsheetSheetData {
  return {
    name,
    cells: {},
    merges: [],
    colWidths: {},
    rowHeights: {},
    rowCount: DEFAULT_MIN_ROWS,
    colCount: DEFAULT_MIN_COLS
  }
}

// --- A1 Address & Range Utilities ---

/** Converts a 0-based column index (0 -> "A", 25 -> "Z", 26 -> "AA") to Excel column letters. */
export function colIndexToLetter(col0: number): string {
  let n = col0 + 1
  let result = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    result = String.fromCharCode(65 + rem) + result
    n = Math.floor((n - 1) / 26)
  }
  return result
}

/** Converts Excel column letters ("A" -> 0, "AA" -> 26) to a 0-based column index. */
export function letterToColIndex(letters: string): number {
  let col = 0
  const upper = letters.toUpperCase()
  for (let i = 0; i < upper.length; i += 1) {
    col = col * 26 + (upper.charCodeAt(i) - 64)
  }
  return col - 1
}

/** Formats 0-based `(row0, col0)` into an A1 address (e.g. `(0, 0)` -> `"A1"`). */
export function formatA1(row0: number, col0: number): string {
  return `${colIndexToLetter(col0)}${row0 + 1}`
}

/** Parses an A1 cell address (e.g. `"B3"`) into 0-based `{ row, col }`, or null if invalid. */
export function parseA1(addr: string): { row: number; col: number } | null {
  const match = /^\$?([A-Za-z]+)\$?([1-9]\d*)$/.exec(addr.trim())
  if (match === null) {
    return null
  }
  const col = letterToColIndex(match[1]!)
  const row = Number.parseInt(match[2]!, 10) - 1
  if (col < 0 || row < 0) {
    return null
  }
  return { row, col }
}

export function parseRangeA1(range: string): SpreadsheetMergeRange | null {
  const parts = range.split(':')
  if (parts.length !== 2) {
    return null
  }
  const start = parseA1(parts[0]!)
  const end = parseA1(parts[1]!)
  if (start === null || end === null) {
    return null
  }
  return {
    startRow: Math.min(start.row, end.row),
    startCol: Math.min(start.col, end.col),
    endRow: Math.max(start.row, end.row),
    endCol: Math.max(start.col, end.col)
  }
}

export function formatRangeA1(merge: SpreadsheetMergeRange): string {
  return `${formatA1(merge.startRow, merge.startCol)}:${formatA1(merge.endRow, merge.endCol)}`
}

// --- Built-in Number Formats (ECMA-376 §18.8.30) ---

export const BUILTIN_NUMFMTS: Readonly<Record<number, string>> = {
  0: 'General',
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  5: '$#,##0;($#,##0)',
  6: '$#,##0;[Red]($#,##0)',
  7: '$#,##0.00;($#,##0.00)',
  8: '$#,##0.00;[Red]($#,##0.00)',
  9: '0%',
  10: '0.00%',
  11: '0.00E+00',
  12: '# ?/?',
  13: '# ??/??',
  14: 'm/d/yy',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM',
  20: 'h:mm',
  21: 'h:mm:ss',
  22: 'm/d/yy h:mm',
  37: '#,##0;(#,##0)',
  38: '#,##0;[Red](#,##0)',
  39: '#,##0.00;(#,##0.00)',
  40: '#,##0.00;[Red](#,##0.00)',
  41: '_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)',
  42: '_($* #,##0_);_($* (#,##0);_($* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)',
  44: '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)',
  45: 'mm:ss',
  46: '[h]:mm:ss',
  47: 'mmss.0',
  48: '##0.0E+0',
  49: '@'
}

const DATE_TOKEN_RE =
  /(?:^|[^a-z])(?:y{2,4}|m{1,5}|d{1,4}|h{1,2}|s{1,2}|am\/pm|a\/p)(?:$|[^a-z])/i
const ELAPSED_TIME_BRACKET_RE = /^\[(?:h+|m+|s+)\]$/i

/** Returns true when an Excel number format string represents a date or time format. */
export function isDateNumFmt(numFmt: string | undefined): boolean {
  if (!numFmt) return false
  const trimmed = numFmt.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === 'general') return false

  let cleaned = ''
  let i = 0
  while (i < trimmed.length) {
    const ch = trimmed[i]!
    if (ch === ';') {
      cleaned += ' '
      i += 1
      continue
    }
    if (ch === '"') {
      i += 1
      while (i < trimmed.length && trimmed[i] !== '"') {
        i += 1
      }
      i += 1
      cleaned += ' '
      continue
    }
    if (ch === '\\' || ch === '_' || ch === '*') {
      i += 2
      cleaned += ' '
      continue
    }
    if (ch === '[') {
      const close = trimmed.indexOf(']', i + 1)
      if (close === -1) break
      const bracket = trimmed.slice(i, close + 1)
      if (ELAPSED_TIME_BRACKET_RE.test(bracket)) {
        return true
      }
      cleaned += ' '
      i = close + 1
      continue
    }
    cleaned += ch
    i += 1
  }

  return DATE_TOKEN_RE.test(cleaned)
}

// --- Excel Date Serial Conversions ---

const MS_PER_DAY = 86_400_000
const EPOCH_1899_12_30_UTC = Date.UTC(1899, 11, 30)
const EPOCH_1899_12_31_UTC = Date.UTC(1899, 11, 31)
const EPOCH_1904_01_01_UTC = Date.UTC(1904, 0, 1)

/** Converts an Excel serial number into a UTC `Date`, honoring the 1900 leap-year bug and `date1904` flag. */
export function excelSerialToDate(serial: number, date1904 = false): Date {
  if (date1904) {
    return new Date(EPOCH_1904_01_01_UTC + Math.round(serial * MS_PER_DAY))
  }
  // In the 1900 system, serial 60 is the fictional 1900-02-29 (Lotus 1-2-3 bug).
  const baseEpoch = serial < 60 ? EPOCH_1899_12_31_UTC : EPOCH_1899_12_30_UTC
  return new Date(baseEpoch + Math.round(serial * MS_PER_DAY))
}

/** Formats a `Date` to `"YYYY-MM-DD"` (if midnight UTC) or full ISO-8601 string. */
export function formatDateValue(date: Date): string {
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  if (
    date.getUTCHours() === 0 &&
    date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 &&
    date.getUTCMilliseconds() === 0
  ) {
    return date.toISOString().slice(0, 10)
  }
  return date.toISOString()
}

// --- Color & Theme Helpers ---

/** Standard Excel 64-entry indexed color palette (indices 0..63 per ECMA-376 §18.8.27). */
export const DEFAULT_INDEXED_COLORS: readonly string[] = [
  '#000000', '#FFFFFF', '#FF0000', '#00FF00', '#0000FF', '#FFFF00', '#FF00FF', '#00FFFF',
  '#000000', '#FFFFFF', '#FF0000', '#00FF00', '#0000FF', '#FFFF00', '#FF00FF', '#00FFFF',
  '#800000', '#008000', '#000080', '#808000', '#800080', '#008080', '#C0C0C0', '#808080',
  '#9999FF', '#993366', '#FFFFCC', '#CCFFFF', '#660066', '#FF8080', '#0066CC', '#CCCCFF',
  '#000080', '#FF00FF', '#FFFF00', '#00FFFF', '#800080', '#800000', '#008080', '#0000FF',
  '#00CCFF', '#CCFFFF', '#CCFFCC', '#FFFF99', '#99CCFF', '#FF99CC', '#CC99FF', '#FFCC99',
  '#3366FF', '#33CCCC', '#99CC00', '#FFCC00', '#FF9900', '#FF6600', '#666699', '#969696',
  '#003366', '#339966', '#003300', '#333300', '#993300', '#993366', '#333399', '#333333'
]

/**
 * Default Office theme palette in SpreadsheetML theme index order:
 * 0=lt1, 1=dk1, 2=lt2, 3=dk2, 4..9=accent1..6, 10=hlink, 11=folHlink.
 */
export const DEFAULT_THEME_COLORS: readonly string[] = [
  '#FFFFFF', // 0: lt1
  '#000000', // 1: dk1
  '#E7E6E6', // 2: lt2
  '#44546A', // 3: dk2
  '#4472C4', // 4: accent1
  '#ED7D31', // 5: accent2
  '#A5A5A5', // 6: accent3
  '#FFC000', // 7: accent4
  '#5B9BD5', // 8: accent5
  '#70AD47', // 9: accent6
  '#0563C1', // 10: hlink
  '#954F72' // 11: folHlink
]

export function argbToHex(argb: string | undefined): string | undefined {
  if (argb === undefined) {
    return undefined
  }
  const clean = argb.trim().replace(/^#/, '')
  if (clean.length === 8) {
    // Ignore fully transparent ARGB values (`00......`).
    if (clean.slice(0, 2) === '00') {
      return undefined
    }
    if (/^[0-9a-fA-F]{8}$/.test(clean)) {
      return `#${clean.slice(2).toUpperCase()}`
    }
  }
  if (clean.length === 6 && /^[0-9a-fA-F]{6}$/.test(clean)) {
    return `#${clean.toUpperCase()}`
  }
  return undefined
}

export function hexToArgb(hex: string | undefined): string | undefined {
  if (hex === undefined) {
    return undefined
  }
  const clean = hex.trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return `FF${clean.toUpperCase()}`
  }
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    const r = clean[0]!
    const g = clean[1]!
    const b = clean[2]!
    return `FF${r}${r}${g}${g}${b}${b}`.toUpperCase()
  }
  if (/^[0-9a-fA-F]{8}$/.test(clean)) {
    return clean.toUpperCase()
  }
  return undefined
}

/** Applies OOXML tint adjustment (`-1.0` to `+1.0`) to a `#RRGGBB` color via HSL luminance scaling. */
export function applyColorTint(hex: string, tint: number): string {
  if (!Number.isFinite(tint) || tint === 0) {
    return hex.toUpperCase()
  }
  const clean = hex.replace(/^#/, '')
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255

  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  let h = 0
  let s = 0
  let l = (max + min) / 2

  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === r) {
      h = (g - b) / d + (g < b ? 6 : 0)
    } else if (max === g) {
      h = (b - r) / d + 2
    } else {
      h = (r - g) / d + 4
    }
    h /= 6
  }

  const clampedTint = Math.max(-1, Math.min(1, tint))
  l = clampedTint < 0 ? l * (1 + clampedTint) : l * (1 - clampedTint) + clampedTint
  l = Math.max(0, Math.min(1, l))

  let nr: number
  let ng: number
  let nb: number
  if (s === 0) {
    nr = l
    ng = l
    nb = l
  } else {
    const hue2rgb = (p: number, q: number, tIn: number): number => {
      let t = tIn
      if (t < 0) t += 1
      if (t > 1) t -= 1
      if (t < 1 / 6) return p + (q - p) * 6 * t
      if (t < 1 / 2) return q
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
      return p
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s
    const p = 2 * l - q
    nr = hue2rgb(p, q, h + 1 / 3)
    ng = hue2rgb(p, q, h)
    nb = hue2rgb(p, q, h - 1 / 3)
  }

  const toByte = (v: number): string =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase()

  return `#${toByte(nr)}${toByte(ng)}${toByte(nb)}`
}

// --- OOXML Path Resolution & Relationship Helpers ---

export interface OoxmlRelationship {
  id: string
  type: string
  target: string
  targetMode?: string
}

/** Resolves an OOXML relationship `Target` relative to the owning part's directory. */
export function resolveOoxmlTarget(ownerPartPath: string, target: string): string {
  const cleanTarget = target.replaceAll('\\', '/')
  let combined: string
  if (cleanTarget.startsWith('/')) {
    combined = cleanTarget.slice(1)
  } else {
    const lastSlash = ownerPartPath.lastIndexOf('/')
    const baseDir = lastSlash === -1 ? '' : ownerPartPath.slice(0, lastSlash + 1)
    combined = `${baseDir}${cleanTarget}`
  }

  const segments: string[] = []
  for (const seg of combined.split('/')) {
    if (seg === '' || seg === '.') {
      continue
    }
    if (seg === '..') {
      segments.pop()
    } else {
      segments.push(seg)
    }
  }
  return segments.join('/')
}

/** Computes the `.rels` path for an OOXML part (e.g. `xl/workbook.xml` -> `xl/_rels/workbook.xml.rels`). */
export function relsPathForPart(partPath: string): string {
  if (partPath === '' || partPath === '/') {
    return '_rels/.rels'
  }
  const lastSlash = partPath.lastIndexOf('/')
  if (lastSlash === -1) {
    return `_rels/${partPath}.rels`
  }
  const dir = partPath.slice(0, lastSlash)
  const file = partPath.slice(lastSlash + 1)
  return `${dir}/_rels/${file}.rels`
}

/** Parses an OOXML `.rels` root element into a list of relationships. */
export function parseRelationships(relsRoot: XmlElement): OoxmlRelationship[] {
  const rels: OoxmlRelationship[] = []
  for (const child of findChildrenLocal(relsRoot, 'Relationship')) {
    const id = getAttrLocal(child, 'Id')
    const type = getAttrLocal(child, 'Type')
    const target = getAttrLocal(child, 'Target')
    const targetMode = getAttrLocal(child, 'TargetMode')
    if (id !== undefined && type !== undefined && target !== undefined) {
      rels.push({ id, type, target, targetMode })
    }
  }
  return rels
}

/** Matches an OOXML relationship type URI regardless of transitional vs strict OOXML namespace prefix. */
export function isRelType(relType: string, suffix: string): boolean {
  return relType === suffix || relType.endsWith(`/${suffix}`)
}

// --- XML Local-Name Query Helpers ---

export function findChildLocal(
  parent: XmlElement | XmlNode[] | undefined,
  localName: string
): XmlElement | undefined {
  if (parent === undefined) {
    return undefined
  }
  const nodes = Array.isArray(parent) ? parent : parent.children
  for (const child of nodes) {
    if (child.type === 'element' && getLocalName(child.name) === localName) {
      return child
    }
  }
  return undefined
}

export function findChildrenLocal(
  parent: XmlElement | XmlNode[] | undefined,
  localName: string
): XmlElement[] {
  if (parent === undefined) {
    return []
  }
  const nodes = Array.isArray(parent) ? parent : parent.children
  const out: XmlElement[] = []
  for (const child of nodes) {
    if (child.type === 'element' && getLocalName(child.name) === localName) {
      out.push(child)
    }
  }
  return out
}

export function getAttrLocal(element: XmlElement | undefined, name: string): string | undefined {
  if (element === undefined) {
    return undefined
  }
  if (Object.prototype.hasOwnProperty.call(element.attrs, name)) {
    return element.attrs[name]
  }
  for (const [k, v] of Object.entries(element.attrs)) {
    if (getLocalName(k) === name) {
      return v
    }
  }
  return undefined
}

/** Parses an OOXML boolean attribute (`"1"`, `"true"`, `"0"`, `"false"`). */
export function parseOoxmlBool(val: string | undefined, defaultIfPresent = true): boolean {
  if (val === undefined) {
    return defaultIfPresent
  }
  const lower = val.trim().toLowerCase()
  return lower === '1' || lower === 'true'
}

// --- OOXML ST_Xstring Escaping (`_xHHHH_`) ---

const XSTRING_DECODE_RE = /_x([0-9a-fA-F]{4})_/g

/** Decodes OOXML `_xHHHH_` escape sequences (e.g. `_x000D_` -> `\r`, `_x000A_` -> `\n`). */
export function decodeXstring(value: string): string {
  if (!value.includes('_x')) {
    return value
  }
  return value.replace(XSTRING_DECODE_RE, (_match, hex: string) => {
    const code = Number.parseInt(hex, 16)
    return String.fromCharCode(code)
  })
}

// --- Shared Formula Reference Shifting ---

const SHARED_CELL_OR_RANGE_RE =
  /(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d*)(?::(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d*))?/y
const SHARED_SHEET_PREFIX_RE = /(?:'(?:[^']|'')+'|[A-Za-z_][A-Za-z0-9_.]*)!/y
const EXCEL_ERROR_LITERAL_RE = /^#(NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|GETTING_DATA)$/i

export function isExcelErrorString(value: string): boolean {
  return EXCEL_ERROR_LITERAL_RE.test(value.trim())
}

function isIdentChar(ch: string): boolean {
  return /[A-Za-z0-9_.]/.test(ch)
}

function shiftSingleRef(
  colAbs: boolean,
  colLetters: string,
  rowAbs: boolean,
  rowDigits: string,
  deltaRow: number,
  deltaCol: number
): string | null {
  const baseCol = letterToColIndex(colLetters)
  const baseRow = Number.parseInt(rowDigits, 10) - 1
  if (baseCol < 0 || baseCol >= MAX_XLSX_COLS || baseRow < 0 || baseRow >= MAX_XLSX_ROWS) {
    return null
  }
  const nextCol = colAbs ? baseCol : baseCol + deltaCol
  const nextRow = rowAbs ? baseRow : baseRow + deltaRow
  if (nextCol < 0 || nextCol >= MAX_XLSX_COLS || nextRow < 0 || nextRow >= MAX_XLSX_ROWS) {
    return '#REF!'
  }
  return `${colAbs ? '$' : ''}${colIndexToLetter(nextCol)}${rowAbs ? '$' : ''}${nextRow + 1}`
}

/**
 * Translates a master shared formula to a dependent cell offset by `(deltaRow, deltaCol)`.
 * Respects `$` absolute anchors, ignores string literals and function names, and shifts
 * relative references including sheet-qualified references.
 */
export function shiftSharedFormula(
  formula: string,
  deltaRow: number,
  deltaCol: number
): string {
  if (deltaRow === 0 && deltaCol === 0) {
    return formula
  }

  let out = ''
  let i = 0
  const len = formula.length

  while (i < len) {
    const ch = formula[i]!

    // Preserve string literals verbatim ("" escapes a double quote inside Excel strings).
    if (ch === '"') {
      const start = i
      i += 1
      while (i < len) {
        if (formula[i] === '"') {
          i += 1
          if (i < len && formula[i] === '"') {
            i += 1
            continue
          }
          break
        }
        i += 1
      }
      out += formula.slice(start, i)
      continue
    }

    // Preserve sheet prefix verbatim, then immediately attempt to shift the following ref.
    SHARED_SHEET_PREFIX_RE.lastIndex = i
    const sheetMatch = SHARED_SHEET_PREFIX_RE.exec(formula)
    if (sheetMatch !== null && (i === 0 || !isIdentChar(formula[i - 1]!))) {
      out += sheetMatch[0]
      i = SHARED_SHEET_PREFIX_RE.lastIndex
      // Fall through to check for cell/range immediately after `!`.
    }

    const prevCh = i > 0 ? formula[i - 1]! : ''
    const canStartRef = i === 0 || prevCh === '!' || !isIdentChar(prevCh)

    if (canStartRef) {
      SHARED_CELL_OR_RANGE_RE.lastIndex = i
      const refMatch = SHARED_CELL_OR_RANGE_RE.exec(formula)
      if (refMatch !== null) {
        const endPos = SHARED_CELL_OR_RANGE_RE.lastIndex
        const nextCh = endPos < len ? formula[endPos]! : ''
        // Skip function names (followed by '(') and longer identifiers (followed by word char).
        if (nextCh !== '(' && !isIdentChar(nextCh)) {
          const left = shiftSingleRef(
            refMatch[1] === '$',
            refMatch[2]!,
            refMatch[3] === '$',
            refMatch[4]!,
            deltaRow,
            deltaCol
          )
          if (left !== null) {
            if (refMatch[6] !== undefined && refMatch[8] !== undefined) {
              const right = shiftSingleRef(
                refMatch[5] === '$',
                refMatch[6],
                refMatch[7] === '$',
                refMatch[8],
                deltaRow,
                deltaCol
              )
              if (right !== null) {
                out += left === '#REF!' || right === '#REF!' ? '#REF!' : `${left}:${right}`
                i = endPos
                continue
              }
            } else {
              out += left
              i = endPos
              continue
            }
          }
        }
      }
    }

    out += formula[i]!
    i += 1
  }

  return out
}
