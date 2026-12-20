/**
 * Shared BIFF8 (`.xls`) record constants, built-in number formats, default color palette,
 * error maps, RK number decoding, Excel serial date conversion, and BIFF8 Unicode string helpers.
 */

import {
  colIndexToLetters,
  colLettersToIndex,
  formatSheetPrefix
} from '../../../../core/spreadsheet/refs'

export { colIndexToLetters, colLettersToIndex, formatSheetPrefix }

/** Maximum payload byte length of a single BIFF8 record before a CONTINUE record is required. */
export const BIFF8_MAX_RECORD_DATA = 8224

/** BIFF8 format version constant written in BOF records (Excel 97-2003). */
export const BIFF8_VERSION = 0x0600

/** BOF substream type for Workbook Globals. */
export const BOF_TYPE_GLOBALS = 0x0005

/** BOF substream type for a Worksheet or Dialog Sheet. */
export const BOF_TYPE_WORKSHEET = 0x0010

/** Maximum row count representable in BIFF8 (rows 0..65535). */
export const BIFF8_MAX_ROWS = 65536

/** Maximum column count representable in BIFF8 (columns 0..255, A..IV). */
export const BIFF8_MAX_COLS = 256

/** BIFF8 record type IDs per MS-XLS. */
export const BIFF8_RECORD = {
  FORMULA: 0x0006,
  EOF: 0x000a,
  CALCCOUNT: 0x000c,
  CALCMODE: 0x000d,
  PRECISION: 0x000e,
  REFMODE: 0x000f,
  DELTA: 0x0010,
  ITERATION: 0x0011,
  EXTERNSHEET: 0x0017,
  NAME: 0x0018,
  NOTE: 0x001c,
  SELECTION: 0x001d,
  DATE1904: 0x0022,
  FILEPASS: 0x002f,
  FONT: 0x0031,
  CONTINUE: 0x003c,
  WINDOW1: 0x003d,
  CODEPAGE: 0x0042,
  DEFCOLWIDTH: 0x0055,
  WRITEACCESS: 0x005c,
  OBJ: 0x005d,
  SAVERECALC: 0x005f,
  COLINFO: 0x007d,
  WSBOOL: 0x0081,
  BOUNDSHEET: 0x0085,
  PALETTE: 0x0092,
  SXVIEW: 0x00b0,
  MULRK: 0x00bd,
  MULBLANK: 0x00be,
  MMS: 0x00c1,
  RSTRING: 0x00d6,
  DBCELL: 0x00d7,
  BOOKBOOL: 0x00da,
  XF: 0x00e0,
  INTERFACEHDR: 0x00e1,
  INTERFACEEND: 0x00e2,
  MERGECELLS: 0x00e5,
  MSODRAWING: 0x00ec,
  SST: 0x00fc,
  LABELSST: 0x00fd,
  EXTSST: 0x00ff,
  TABID: 0x013d,
  USESELFS: 0x0160,
  SUPBOOK: 0x01ae,
  TXO: 0x01b6,
  HLINK: 0x01b8,
  DIMENSIONS: 0x0200,
  BLANK: 0x0201,
  NUMBER: 0x0203,
  LABEL: 0x0204,
  BOOLERR: 0x0205,
  STRING: 0x0207,
  ROW: 0x0208,
  INDEX: 0x020b,
  ARRAY: 0x0221,
  DEFAULTROWHEIGHT: 0x0225,
  WINDOW2: 0x023e,
  RK: 0x027e,
  STYLE: 0x0293,
  FORMAT: 0x041e,
  SHRFMLA: 0x04bc,
  BOF: 0x0809,
  CHART: 0x1002
} as const

export type Biff8RecordId = (typeof BIFF8_RECORD)[keyof typeof BIFF8_RECORD]

/** Standard BIFF8 built-in number format table (IDs 0..49 per MS-XLS / ECMA-376). */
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

const DATE_TOKEN_RE = /(?:^|[^a-z])(?:y{2,4}|m{1,5}|d{1,4}|h{1,2}|s{1,2}|am\/pm|a\/p)(?:$|[^a-z])/i
const ELAPSED_TIME_BRACKET_RE = /^\[(?:h+|m+|s+)\]$/i

/** Returns true when an Excel number format string formats dates or times. */
export function isDateNumFmt(numFmt: string): boolean {
  if (!numFmt) return false
  const trimmed = numFmt.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === 'general') return false

  // Inspect only the positive (first) section if semicolon-separated, stripping literals and escapes.
  let cleaned = ''
  let i = 0
  while (i < trimmed.length) {
    const ch = trimmed[i]!
    if (ch === ';') {
      // Check subsequent sections too if needed, separate with space so tokens don't merge.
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

/** Standard BIFF8 default 64-entry color palette (0..7 fixed EGA, 8..63 customizable palette). */
export const DEFAULT_BIFF8_PALETTE: readonly string[] = [
  // 0..7: Fixed built-in EGA colors
  '#000000',
  '#FFFFFF',
  '#FF0000',
  '#00FF00',
  '#0000FF',
  '#FFFF00',
  '#FF00FF',
  '#00FFFF',
  // 8..63: Default 56-color Excel 97-2003 palette
  '#000000',
  '#FFFFFF',
  '#FF0000',
  '#00FF00',
  '#0000FF',
  '#FFFF00',
  '#FF00FF',
  '#00FFFF',
  '#800000',
  '#008000',
  '#000080',
  '#808000',
  '#800080',
  '#008080',
  '#C0C0C0',
  '#808080',
  '#9999FF',
  '#993366',
  '#FFFFCC',
  '#CCFFFF',
  '#660066',
  '#FF8080',
  '#0066CC',
  '#CCCCFF',
  '#000080',
  '#FF00FF',
  '#FFFF00',
  '#00FFFF',
  '#800080',
  '#800000',
  '#008080',
  '#0000FF',
  '#00CCFF',
  '#CCFFFF',
  '#CCFFCC',
  '#FFFF99',
  '#99CCFF',
  '#FF99CC',
  '#CC99FF',
  '#FFCC99',
  '#3366FF',
  '#33CCCC',
  '#99CC00',
  '#FFCC00',
  '#FF9900',
  '#FF6600',
  '#666699',
  '#969696',
  '#003366',
  '#339966',
  '#003300',
  '#333300',
  '#993300',
  '#993366',
  '#333399',
  '#333333'
]

const paletteAllocatedSlots = new WeakMap<string[], Set<number>>()

/** Normalize a CSS hex string (`#RGB`, `#RRGGBB`, `RRGGBB`, or `AARRGGBB`) to `#RRGGBB`, or null. */
export function normalizeHexColor(hex: string): string | null {
  const clean = hex.trim().replace(/^#/, '').toUpperCase()
  if (/^[0-9A-F]{6}$/.test(clean)) {
    return `#${clean}`
  }
  if (/^[0-9A-F]{3}$/.test(clean)) {
    return `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`
  }
  if (/^[0-9A-F]{8}$/.test(clean)) {
    return `#${clean.slice(2)}`
  }
  return null
}

/** Resolve a BIFF8 palette color index (`icv`) to `#RRGGBB`, or undefined for automatic/system colors. */
export function icvToHex(icv: number, palette: readonly string[] = DEFAULT_BIFF8_PALETTE): string | undefined {
  if (!Number.isInteger(icv) || icv < 0 || icv >= 64) {
    return undefined
  }
  const entry = palette[icv] ?? DEFAULT_BIFF8_PALETTE[icv]
  if (entry === undefined) return undefined
  return normalizeHexColor(entry) ?? entry.toUpperCase()
}

/**
 * Find an existing slot (8..63) for `hex` in `palette`, or allocate an unused custom slot in 8..63.
 * Falls back to the nearest RGB color in 8..63 if all 56 custom slots are already in use.
 */
export function findOrAddPaletteColor(hex: string, palette: string[]): number {
  const normalized = normalizeHexColor(hex)
  if (normalized === null) {
    return 8
  }

  // Ensure fixed 0..7 prefix exists if the caller passed an empty or short array.
  while (palette.length < 8) {
    palette.push(DEFAULT_BIFF8_PALETTE[palette.length]!)
  }

  let used = paletteAllocatedSlots.get(palette)
  if (used === undefined) {
    used = new Set<number>()
    paletteAllocatedSlots.set(palette, used)
  }

  const limit = Math.min(palette.length, 64)
  for (let i = 8; i < limit; i += 1) {
    if (palette[i]?.toUpperCase() === normalized) {
      used.add(i)
      return i
    }
  }

  // Append into custom slots 8..63 if palette is still growing.
  if (palette.length < 64) {
    const idx = palette.length
    palette.push(normalized)
    used.add(idx)
    return idx
  }

  // Overwrite an unallocated default slot from 63 down to 8 to preserve basic colors 8..23 longest.
  for (let i = 63; i >= 8; i -= 1) {
    if (!used.has(i)) {
      palette[i] = normalized
      used.add(i)
      return i
    }
  }

  // All 56 custom slots are allocated: fall back to nearest RGB distance in 8..63.
  const targetRgb = parseRgb(normalized)
  let bestIdx = 8
  let bestDist = Number.POSITIVE_INFINITY
  for (let i = 8; i < 64; i += 1) {
    const candidateHex = normalizeHexColor(palette[i] ?? DEFAULT_BIFF8_PALETTE[i]!)
    if (candidateHex === null) continue
    const rgb = parseRgb(candidateHex)
    const dr = rgb[0] - targetRgb[0]
    const dg = rgb[1] - targetRgb[1]
    const db = rgb[2] - targetRgb[2]
    const dist = dr * dr + dg * dg + db * db
    if (dist < bestDist) {
      bestDist = dist
      bestIdx = i
    }
  }
  return bestIdx
}

function parseRgb(hex: string): [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16)
  ]
}

/** BIFF8 error code byte to Excel error literal string. */
export const BIFF8_ERROR_TO_STRING: Readonly<Record<number, string>> = {
  0x00: '#NULL!',
  0x07: '#DIV/0!',
  0x0f: '#VALUE!',
  0x17: '#REF!',
  0x1d: '#NAME?',
  0x24: '#NUM!',
  0x2a: '#N/A'
}

/** Excel error literal string (uppercase) to BIFF8 error code byte. */
export const STRING_TO_BIFF8_ERROR: Readonly<Record<string, number>> = {
  '#NULL!': 0x00,
  '#DIV/0!': 0x07,
  '#VALUE!': 0x0f,
  '#REF!': 0x17,
  '#NAME?': 0x1d,
  '#NUM!': 0x24,
  '#N/A': 0x2a
}

/** Convert a BIFF8 error code byte to its display string (defaults to `#VALUE!` for unknown codes). */
export function biff8ErrorToString(code: number): string {
  return BIFF8_ERROR_TO_STRING[code] ?? '#VALUE!'
}

/** Convert an Excel error string to its BIFF8 error code byte, or undefined if unrecognized. */
export function stringToBiff8Error(errorText: string): number | undefined {
  return STRING_TO_BIFF8_ERROR[errorText.trim().toUpperCase()]
}

const rkScratch = Buffer.allocUnsafe(8)

/**
 * Decode a 32-bit BIFF8 `RkNumber` value (MS-XLS 2.5.217).
 * Bit 0 (`fX100`) divides the decoded value by 100; bit 1 (`fInt`) selects signed 30-bit integer vs IEEE-754 float64.
 */
export function decodeRkNumber(rk: number): number {
  const isDiv100 = (rk & 0x01) !== 0
  const isInt = (rk & 0x02) !== 0
  let value: number
  if (isInt) {
    // Arithmetic right shift preserves the sign bit of the 30-bit signed integer.
    value = rk >> 2
  } else {
    rkScratch.writeUInt32LE(0, 0)
    rkScratch.writeUInt32LE((rk & 0xfffffffc) >>> 0, 4)
    value = rkScratch.readDoubleLE(0)
  }
  if (isDiv100) {
    value /= 100
  }
  return Object.is(value, -0) ? 0 : value
}

const MS_PER_DAY = 86_400_000
const EPOCH_1900_ADJUSTED_MS = Date.UTC(1899, 11, 30)
const EPOCH_1900_PRE_BUG_MS = Date.UTC(1899, 11, 31)
const MARCH_1_1900_MS = Date.UTC(1900, 2, 1)
const EPOCH_1904_MS = Date.UTC(1904, 0, 1)
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * Convert an Excel serial date number to an ISO-8601 date (`YYYY-MM-DD`) or UTC timestamp string.
 * Supports both the 1900 system (including Lotus 1-2-3's fictional 1900-02-29 at serial 60) and the 1904 system.
 */
export function excelSerialToDate(serial: number, date1904 = false): string {
  if (!Number.isFinite(serial)) return ''

  const wholeDays = Math.floor(serial)
  const fracDay = serial - wholeDays
  const timeMs = Math.round(fracDay * MS_PER_DAY)

  if (!date1904 && wholeDays === 60) {
    if (timeMs === 0) return '1900-02-29'
    const timePart = new Date(timeMs).toISOString().slice(10)
    return `1900-02-29${timePart}`
  }

  let utcMs: number
  if (date1904) {
    utcMs = EPOCH_1904_MS + wholeDays * MS_PER_DAY + timeMs
  } else if (wholeDays < 60) {
    utcMs = EPOCH_1900_PRE_BUG_MS + wholeDays * MS_PER_DAY + timeMs
  } else {
    utcMs = EPOCH_1900_ADJUSTED_MS + wholeDays * MS_PER_DAY + timeMs
  }

  const date = new Date(utcMs)
  if (Number.isNaN(date.getTime())) return ''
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

/**
 * Convert an ISO-8601 date string or `Date` to an Excel serial date number, or null if invalid.
 * Supports both the 1900 system (with serial 60 = 1900-02-29) and the 1904 system.
 */
export function dateToExcelSerial(input: string | Date, date1904 = false): number | null {
  if (typeof input === 'string') {
    const trimmed = input.trim()
    if (!date1904 && trimmed.startsWith('1900-02-29')) {
      if (trimmed === '1900-02-29') return 60
      const parsedTime = Date.parse(`1970-01-01${trimmed.slice(10)}`)
      if (Number.isNaN(parsedTime)) return null
      return 60 + parsedTime / MS_PER_DAY
    }
    const dateOnly = ISO_DATE_ONLY_RE.exec(trimmed)
    if (dateOnly !== null) {
      const year = Number(dateOnly[1])
      const month = Number(dateOnly[2])
      const day = Number(dateOnly[3])
      if (month < 1 || month > 12 || day < 1 || day > 31) return null
      const utcMs = Date.UTC(year, month - 1, day)
      const check = new Date(utcMs)
      if (
        check.getUTCFullYear() !== year ||
        check.getUTCMonth() !== month - 1 ||
        check.getUTCDate() !== day
      ) {
        return null
      }
      return utcMsToExcelSerial(utcMs, date1904)
    }
    const parsed = Date.parse(trimmed)
    if (Number.isNaN(parsed)) return null
    return utcMsToExcelSerial(parsed, date1904)
  }

  const ms = input.getTime()
  if (Number.isNaN(ms)) return null
  return utcMsToExcelSerial(ms, date1904)
}

function utcMsToExcelSerial(utcMs: number, date1904: boolean): number {
  if (date1904) {
    return (utcMs - EPOCH_1904_MS) / MS_PER_DAY
  }
  if (utcMs < MARCH_1_1900_MS) {
    return (utcMs - EPOCH_1900_PRE_BUG_MS) / MS_PER_DAY
  }
  return (utcMs - EPOCH_1900_ADJUSTED_MS) / MS_PER_DAY
}

/** Result of reading a BIFF8 Unicode string from a record payload. */
export interface Biff8StringReadResult {
  text: string
  bytesRead: number
}

/** Returns true if every UTF-16 code unit in `text` fits in 1-byte BIFF8 compressed Latin-1 (`<= 0xFF`). */
export function isLatin1String(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 0xff) {
      return false
    }
  }
  return true
}

/**
 * Read a BIFF8 `ShortXLUnicodeString` (`countBytes = 1`) or `XLUnicodeString` (`countBytes = 2`),
 * handling `fHighByte` (Latin-1 vs UTF-16LE), `fRichSt` (rich-text runs), and `fExtSt` (phonetic ext).
 * Bounds-checked so truncated buffers never throw RangeErrors.
 */
export function readBiff8String(
  buf: Buffer,
  offset: number,
  countBytes: 1 | 2
): Biff8StringReadResult {
  if (offset < 0 || offset + countBytes > buf.length) {
    return { text: '', bytesRead: 0 }
  }

  const cch = countBytes === 1 ? buf.readUInt8(offset) : buf.readUInt16LE(offset)
  let pos = offset + countBytes

  if (pos >= buf.length) {
    return { text: '', bytesRead: pos - offset }
  }

  const flags = buf.readUInt8(pos)
  pos += 1

  const isUtf16 = (flags & 0x01) !== 0
  const hasExt = (flags & 0x04) !== 0
  const hasRich = (flags & 0x08) !== 0

  let richRunCount = 0
  if (hasRich) {
    if (pos + 2 > buf.length) {
      return { text: '', bytesRead: buf.length - offset }
    }
    richRunCount = buf.readUInt16LE(pos)
    pos += 2
  }

  let extByteLen = 0
  if (hasExt) {
    if (pos + 4 > buf.length) {
      return { text: '', bytesRead: buf.length - offset }
    }
    extByteLen = buf.readUInt32LE(pos)
    pos += 4
  }

  const bytesPerChar = isUtf16 ? 2 : 1
  const requestedCharBytes = cch * bytesPerChar
  const availCharBytes = Math.min(requestedCharBytes, Math.max(0, buf.length - pos))
  const usableCharBytes = isUtf16 ? availCharBytes - (availCharBytes % 2) : availCharBytes

  const text =
    usableCharBytes > 0
      ? buf.toString(isUtf16 ? 'utf16le' : 'latin1', pos, pos + usableCharBytes)
      : ''

  pos = Math.min(buf.length, pos + requestedCharBytes)

  if (hasRich) {
    pos = Math.min(buf.length, pos + richRunCount * 4)
  }
  if (hasExt) {
    pos = Math.min(buf.length, pos + extByteLen)
  }

  return { text, bytesRead: pos - offset }
}

/**
 * Encode a string as a BIFF8 `ShortXLUnicodeString` (1-byte length + flags + Latin-1 or UTF-16LE bytes).
 * Used by `BOUNDSHEET` and `PtgStr`. Truncates to 255 code units if longer.
 */
export function encodeBiff8ShortString(text: string): Buffer {
  const str = text.length > 255 ? text.slice(0, 255) : text
  const latin1 = isLatin1String(str)
  const charBytes = latin1 ? str.length : str.length * 2
  const out = Buffer.allocUnsafe(2 + charBytes)
  out.writeUInt8(str.length, 0)
  out.writeUInt8(latin1 ? 0x00 : 0x01, 1)
  if (charBytes > 0) {
    out.write(str, 2, latin1 ? 'latin1' : 'utf16le')
  }
  return out
}

/**
 * Encode a string as a BIFF8 `XLUnicodeString` (2-byte length + flags + Latin-1 or UTF-16LE bytes).
 * Used by `FORMAT`, `STRING`, `LABEL`, etc. Truncates to 65535 code units if longer.
 */
export function encodeBiff8UnicodeString(text: string): Buffer {
  const str = text.length > 0xffff ? text.slice(0, 0xffff) : text
  const latin1 = isLatin1String(str)
  const charBytes = latin1 ? str.length : str.length * 2
  const out = Buffer.allocUnsafe(3 + charBytes)
  out.writeUInt16LE(str.length, 0)
  out.writeUInt8(latin1 ? 0x00 : 0x01, 2)
  if (charBytes > 0) {
    out.write(str, 3, latin1 ? 'latin1' : 'utf16le')
  }
  return out
}
