/**
 * Clean-room BIFF8 (`.xls`) workbook reader.
 * Unpacks MS-CFB containers via `./cfb`, parses Globals and Worksheet BIFF8 record substreams
 * (including multi-chunk SST CONTINUE boundaries and shared formulas), and maps the workbook
 * into `SpreadsheetWorkbookData` plus `OfficeFormatWarning[]`.
 */

import { formatCellDisplay } from '../../../../core/spreadsheet/formulas'
import type {
  OfficeFormatWarning,
  SpreadsheetCellData,
  SpreadsheetCellStyle,
  SpreadsheetCellValue,
  SpreadsheetMergeRange,
  SpreadsheetSheetData,
  SpreadsheetWorkbookData
} from '../../../../shared/types'
import {
  type Biff8FormulaDecodeContext,
  decompileBiff8Formula
} from './biff8-formula'
import {
  BIFF8_MAX_COLS,
  BIFF8_MAX_ROWS,
  BIFF8_RECORD,
  BIFF8_VERSION,
  BOF_TYPE_GLOBALS,
  BOF_TYPE_WORKSHEET,
  BUILTIN_NUMFMTS,
  DEFAULT_BIFF8_PALETTE,
  biff8ErrorToString,
  colIndexToLetters,
  decodeRkNumber,
  excelSerialToDate,
  icvToHex,
  isDateNumFmt,
  readBiff8String
} from './biff8-types'
import { findCfbStream, hasCfbEntry, readCfb } from './cfb'

/** Result returned by `readBiff8Workbook`. */
export interface Biff8ReadResult {
  workbook: SpreadsheetWorkbookData
  warnings: OfficeFormatWarning[]
}

const LEGACY_XLS_WARNING: OfficeFormatWarning = {
  code: 'legacy-xls',
  message: 'Legacy .xls (BIFF8) format. Convert to .xlsx for full modern Excel compatibility.'
}

const DEFAULT_MIN_ROWS = 1
const DEFAULT_MIN_COLS = 1
const EXCEL_CHAR_TO_PX = 8
const AUTOMATIC_COLOR_INDEX = 0x7fff

const BOF_TYPE_CHART = 0x0020
const LEGACY_BOF_IDS = new Set([0x0009, 0x0209, 0x0409])

interface RawRecord {
  id: number
  payload: Buffer
  offset: number
  nextOffset: number
}

interface ParsedFont {
  bold: boolean
  italic: boolean
  underline: boolean
  icv: number
}

interface ParsedXf {
  ifnt: number
  ifmt: number
  align?: 'left' | 'center' | 'right'
  wrap: boolean
  fillPattern: number
  icvFore: number
}

interface BoundSheetEntry {
  lbPlyPos: number
  hsState: number
  dt: number
  name: string
}

type SupBookEntry =
  | { kind: 'internal' }
  | { kind: 'addin' }
  | { kind: 'external'; bookName: string }

interface ExternSheetEntry {
  firstSheet: number
  lastSheet: number
  externalBookName?: string
}

interface SharedFormulaRange {
  rwFirst: number
  rwLast: number
  colFirst: number
  colLast: number
  rgce: Buffer
  rgb: Buffer
}

interface PendingSharedFormulaCell {
  addr: string
  row: number
  col: number
  baseRow: number
  baseCol: number
}

/** Reads a BIFF8 `.xls` binary buffer into `SpreadsheetWorkbookData` and `OfficeFormatWarning[]`. */
export function readBiff8Workbook(buf: Buffer): Biff8ReadResult {
  const cfb = readCfb(buf)

  const warnings: OfficeFormatWarning[] = [LEGACY_XLS_WARNING]
  const seenWarnings = new Set<string>([LEGACY_XLS_WARNING.code])
  const addWarning = (code: string, message: string): void => {
    if (!seenWarnings.has(code)) {
      seenWarnings.add(code)
      warnings.push({ code, message })
    }
  }

  if (hasCfbEntry(cfb, '_VBA_PROJECT_CUR')) {
    addWarning('vba-macros', 'Workbook contains VBA macros.')
  }

  const stream = findCfbStream(cfb, 'Workbook')
  if (stream === null) {
    if (findCfbStream(cfb, 'Book') !== null) {
      throw new Error(
        'Legacy BIFF5/Excel 95 .xls workbooks ("Book" stream) are not supported. Save as Excel 97-2003 (.xls) or .xlsx.'
      )
    }
    throw new Error('Invalid .xls file: missing Workbook stream in CFB container.')
  }

  const globals = parseGlobalsSubstream(stream, addWarning)
  const sheets: SpreadsheetSheetData[] = []
  const boundIndexToWorksheetIndex = new Map<number, number>()

  const allBoundSheetNames = globals.boundSheets.map((bs) => bs.name)

  for (let i = 0; i < globals.boundSheets.length; i += 1) {
    const bs = globals.boundSheets[i]!
    if (bs.dt === 0x02) {
      addWarning('charts', 'Workbook contains chart sheets that are not shown in the editor.')
      continue
    }
    if (bs.dt === 0x01 || bs.dt === 0x06) {
      addWarning('vba-macros', 'Workbook contains VBA macros.')
      continue
    }
    if (bs.dt !== 0x00) {
      continue
    }

    const ws = parseWorksheetSubstream(
      stream,
      bs,
      globals,
      allBoundSheetNames,
      addWarning
    )
    boundIndexToWorksheetIndex.set(i, sheets.length)
    sheets.push(ws)
  }

  if (sheets.length === 0) {
    sheets.push(createEmptySheetData('Sheet1'))
  }

  const mappedActive = boundIndexToWorksheetIndex.get(globals.activeTab)
  const activeSheetIndex =
    mappedActive !== undefined && mappedActive >= 0 && mappedActive < sheets.length
      ? mappedActive
      : 0

  return {
    workbook: {
      sheets,
      activeSheetIndex
    },
    warnings
  }
}

interface GlobalsState {
  date1904: boolean
  activeTab: number
  palette: string[]
  fonts: ParsedFont[]
  formats: Map<number, string>
  xfs: ParsedXf[]
  boundSheets: BoundSheetEntry[]
  sst: string[]
  externSheets: ExternSheetEntry[]
  definedNames: string[]
}

function readNextRecord(stream: Buffer, offset: number): RawRecord | null {
  if (offset < 0 || offset + 4 > stream.length) {
    return null
  }
  const id = stream.readUInt16LE(offset)
  const length = stream.readUInt16LE(offset + 2)
  const dataStart = offset + 4
  const dataEnd = Math.min(stream.length, dataStart + length)
  return {
    id,
    payload: stream.subarray(dataStart, dataEnd),
    offset,
    nextOffset: dataEnd
  }
}

function collectContinuePayloads(
  stream: Buffer,
  firstPayload: Buffer,
  startOffset: number
): { chunks: Buffer[]; nextOffset: number } {
  const chunks: Buffer[] = [firstPayload]
  let cursor = startOffset
  while (cursor + 4 <= stream.length) {
    const nextId = stream.readUInt16LE(cursor)
    if (nextId !== BIFF8_RECORD.CONTINUE) {
      break
    }
    const cont = readNextRecord(stream, cursor)
    if (cont === null) break
    chunks.push(cont.payload)
    cursor = cont.nextOffset
  }
  return { chunks, nextOffset: cursor }
}

function parseGlobalsSubstream(
  stream: Buffer,
  addWarning: (code: string, message: string) => void
): GlobalsState {
  const first = readNextRecord(stream, 0)
  if (first === null) {
    throw new Error('Invalid .xls Workbook stream: empty or truncated.')
  }
  if (LEGACY_BOF_IDS.has(first.id)) {
    throw new Error(
      'Legacy pre-BIFF8 .xls workbooks (BIFF2-BIFF5) are not supported. Save as Excel 97-2003 (.xls) or .xlsx.'
    )
  }
  if (first.id !== BIFF8_RECORD.BOF || first.payload.length < 4) {
    throw new Error(`Invalid .xls Workbook stream: expected BOF (0x0809), got 0x${first.id.toString(16)}.`)
  }
  const bofVersion = first.payload.readUInt16LE(0)
  const bofType = first.payload.readUInt16LE(2)
  if (bofVersion !== BIFF8_VERSION) {
    throw new Error(
      `Unsupported BIFF version 0x${bofVersion.toString(16)} in .xls Workbook stream (expected BIFF8 0x0600).`
    )
  }
  if (bofType !== BOF_TYPE_GLOBALS) {
    throw new Error(
      `Invalid .xls Workbook stream: expected Globals BOF (0x0005), got 0x${bofType.toString(16)}.`
    )
  }

  let date1904 = false
  let activeTab = 0
  const palette: string[] = [...DEFAULT_BIFF8_PALETTE]
  const fonts: ParsedFont[] = []
  const formats = new Map<number, string>()
  for (const [idKey, fmt] of Object.entries(BUILTIN_NUMFMTS)) {
    formats.set(Number(idKey), fmt)
  }
  const xfs: ParsedXf[] = []
  const boundSheets: BoundSheetEntry[] = []
  let sst: string[] = []
  const supBooks: SupBookEntry[] = []
  const rawXtis: Array<{ iSupBook: number; firstSheet: number; lastSheet: number }> = []
  const definedNames: string[] = []

  let cursor = first.nextOffset
  let bofDepth = 1

  while (cursor < stream.length && bofDepth > 0) {
    const rec = readNextRecord(stream, cursor)
    if (rec === null) break
    cursor = rec.nextOffset

    if (rec.id === BIFF8_RECORD.BOF) {
      bofDepth += 1
      continue
    }
    if (rec.id === BIFF8_RECORD.EOF) {
      bofDepth -= 1
      continue
    }
    if (bofDepth !== 1) {
      continue
    }

    switch (rec.id) {
      case BIFF8_RECORD.FILEPASS:
        throw new Error('Encrypted .xls workbooks are not supported.')

      case BIFF8_RECORD.DATE1904:
        if (rec.payload.length >= 2) {
          date1904 = rec.payload.readUInt16LE(0) !== 0
        }
        break

      case BIFF8_RECORD.WINDOW1:
        if (rec.payload.length >= 12) {
          activeTab = rec.payload.readUInt16LE(10)
        }
        break

      case BIFF8_RECORD.PALETTE:
        parsePaletteRecord(rec.payload, palette)
        break

      case BIFF8_RECORD.FONT: {
        // MS-XLS skips font index 4: the 5th FONT record is index 5.
        if (fonts.length === 4) {
          fonts.push({ bold: false, italic: false, underline: false, icv: AUTOMATIC_COLOR_INDEX })
        }
        fonts.push(parseFontRecord(rec.payload))
        break
      }

      case BIFF8_RECORD.FORMAT:
        if (rec.payload.length >= 4) {
          const ifmt = rec.payload.readUInt16LE(0)
          const fmtStr = readBiff8String(rec.payload, 2, 2).text
          formats.set(ifmt, fmtStr)
        }
        break

      case BIFF8_RECORD.XF:
        xfs.push(parseXfRecord(rec.payload))
        break

      case BIFF8_RECORD.BOUNDSHEET:
        if (rec.payload.length >= 8) {
          const lbPlyPos = rec.payload.readUInt32LE(0)
          const hsState = rec.payload.readUInt8(4)
          const dt = rec.payload.readUInt8(5)
          const name = readBiff8String(rec.payload, 6, 1).text
          boundSheets.push({ lbPlyPos, hsState, dt, name })
        }
        break

      case BIFF8_RECORD.SUPBOOK:
        supBooks.push(parseSupBookRecord(rec.payload))
        break

      case BIFF8_RECORD.EXTERNSHEET: {
        const { chunks, nextOffset } = collectContinuePayloads(stream, rec.payload, cursor)
        cursor = nextOffset
        const combined = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks)
        parseExternSheetRecord(combined, rawXtis)
        break
      }

      case BIFF8_RECORD.NAME:
        definedNames.push(parseNameRecord(rec.payload))
        break

      case BIFF8_RECORD.SST: {
        const { chunks, nextOffset } = collectContinuePayloads(stream, rec.payload, cursor)
        cursor = nextOffset
        sst = readSstChunks(chunks)
        break
      }

      case BIFF8_RECORD.CHART:
        addWarning('charts', 'Workbook contains charts that are not shown in the editor.')
        break

      default:
        break
    }
  }

  const externSheets: ExternSheetEntry[] = rawXtis.map((xti) => {
    const sup = supBooks[xti.iSupBook]
    if (sup !== undefined && sup.kind === 'external') {
      return {
        firstSheet: xti.firstSheet,
        lastSheet: xti.lastSheet,
        externalBookName: sup.bookName
      }
    }
    return {
      firstSheet: xti.firstSheet,
      lastSheet: xti.lastSheet
    }
  })

  return {
    date1904,
    activeTab,
    palette,
    fonts,
    formats,
    xfs,
    boundSheets,
    sst,
    externSheets,
    definedNames
  }
}

function parsePaletteRecord(payload: Buffer, palette: string[]): void {
  if (payload.length < 2) return
  const count = payload.readUInt16LE(0)
  for (let i = 0; i < count; i += 1) {
    const off = 2 + i * 4
    if (off + 3 > payload.length) break
    const idx = 8 + i
    if (idx >= 64) break
    const r = payload.readUInt8(off)
    const g = payload.readUInt8(off + 1)
    const b = payload.readUInt8(off + 2)
    palette[idx] = `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`
  }
}

function toHex2(value: number): string {
  return value.toString(16).toUpperCase().padStart(2, '0')
}

function parseFontRecord(payload: Buffer): ParsedFont {
  if (payload.length < 14) {
    return { bold: false, italic: false, underline: false, icv: AUTOMATIC_COLOR_INDEX }
  }
  const grbit = payload.readUInt16LE(2)
  const icv = payload.readUInt16LE(4)
  const bls = payload.readUInt16LE(6)
  const uls = payload.readUInt8(10)
  return {
    bold: bls >= 700,
    italic: (grbit & 0x0002) !== 0,
    underline: uls !== 0,
    icv
  }
}

function parseXfRecord(payload: Buffer): ParsedXf {
  if (payload.length < 20) {
    return {
      ifnt: 0,
      ifmt: 0,
      wrap: false,
      fillPattern: 0,
      icvFore: 64
    }
  }
  const ifnt = payload.readUInt16LE(0)
  const ifmt = payload.readUInt16LE(2)
  const alignByte = payload.readUInt8(6)
  const alc = alignByte & 0x07
  const wrap = (alignByte & 0x08) !== 0
  let align: 'left' | 'center' | 'right' | undefined
  if (alc === 1) align = 'left'
  else if (alc === 2) align = 'center'
  else if (alc === 3) align = 'right'

  // MS-XLS 2.4.353 XF: fls occupies bits 26..31 of the 32-bit border/pattern field at offset 14.
  const fillPattern = (payload.readUInt32LE(14) >>> 26) & 0x3f
  const colorWord = payload.readUInt16LE(18)
  const icvFore = colorWord & 0x007f

  return {
    ifnt,
    ifmt,
    align,
    wrap,
    fillPattern,
    icvFore
  }
}

function parseSupBookRecord(payload: Buffer): SupBookEntry {
  if (payload.length === 4) {
    const tag = payload.readUInt16LE(2)
    if (tag === 0x0401) return { kind: 'internal' }
    if (tag === 0x3a01) return { kind: 'addin' }
  }
  if (payload.length >= 4) {
    const rawName = readBiff8String(payload, 2, 2).text
    // Strip MS-XLS virtual path encoding control bytes (\x01, \x02, etc.).
    const cleaned = rawName.replace(/^[\x00-\x08]+/, '').replace(/[\x00-\x08]/g, '/')
    return { kind: 'external', bookName: cleaned || 'External' }
  }
  return { kind: 'internal' }
}

function parseExternSheetRecord(
  payload: Buffer,
  out: Array<{ iSupBook: number; firstSheet: number; lastSheet: number }>
): void {
  if (payload.length < 2) return
  const count = payload.readUInt16LE(0)
  for (let i = 0; i < count; i += 1) {
    const off = 2 + i * 6
    if (off + 6 > payload.length) break
    const iSupBook = payload.readUInt16LE(off)
    const firstSheet = payload.readInt16LE(off + 2)
    const lastSheet = payload.readInt16LE(off + 4)
    out.push({ iSupBook, firstSheet, lastSheet })
  }
}

function parseNameRecord(payload: Buffer): string {
  if (payload.length < 15) return ''
  const grbit = payload.readUInt16LE(0)
  const cch = payload.readUInt8(3)
  const flags = payload.readUInt8(14)
  const isUtf16 = (flags & 0x01) !== 0
  const byteLen = cch * (isUtf16 ? 2 : 1)
  if (15 + byteLen > payload.length) return ''

  if ((grbit & 0x0020) !== 0 && cch === 1 && !isUtf16) {
    const code = payload.readUInt8(15)
    return BUILTIN_DEFINED_NAMES[code] ?? `_xlnm.Builtin_${code}`
  }

  return payload.toString(isUtf16 ? 'utf16le' : 'latin1', 15, 15 + byteLen)
}

const BUILTIN_DEFINED_NAMES: Readonly<Record<number, string>> = {
  0x00: 'Consolidate_Area',
  0x01: 'Auto_Open',
  0x02: 'Auto_Close',
  0x03: 'Extract',
  0x04: 'Database',
  0x05: 'Criteria',
  0x06: 'Print_Area',
  0x07: 'Print_Titles',
  0x08: 'Recorder',
  0x09: 'Data_Form',
  0x0a: 'Auto_Activate',
  0x0b: 'Auto_Deactivate',
  0x0c: 'Sheet_Title',
  0x0d: '_FilterDatabase'
}

/**
 * Multi-chunk BIFF8 Unicode string reader for `SST` (0x00FC) and `STRING` (0x0207) across
 * `CONTINUE` (0x003C) boundaries. Properly consumes the 1-byte continuation `grbit` flag
 * (`0x00` Latin-1 / `0x01` UTF-16LE) whenever string character data crosses into a new
 * `CONTINUE` chunk, while skipping rich-text runs and FarEast phonetic extensions as raw bytes.
 */
class SstRecordReader {
  private readonly chunks: readonly Buffer[]
  private chunkIdx = 0
  private pos = 0

  constructor(chunks: readonly Buffer[], initialOffset: number) {
    this.chunks = chunks
    this.pos = initialOffset
  }

  readUnicodeString(): string | null {
    if (!this.advanceToAvailable()) {
      return null
    }
    const cch = this.readUInt16LE()
    if (cch === null) return null
    const flags = this.readUInt8()
    if (flags === null) return null

    let isUtf16 = (flags & 0x01) !== 0
    const hasExt = (flags & 0x04) !== 0
    const hasRich = (flags & 0x08) !== 0

    let richRunCount = 0
    if (hasRich) {
      const r = this.readUInt16LE()
      if (r === null) return null
      richRunCount = r
    }

    let extByteLen = 0
    if (hasExt) {
      const e = this.readUInt32LE()
      if (e === null) return null
      extByteLen = e
    }

    const parts: string[] = []
    let remainingChars = cch

    while (remainingChars > 0) {
      if (!this.hasBytesInCurrentChunk()) {
        if (!this.advanceChunk()) {
          break
        }
        // MS-XLS 2.4.58: every CONTINUE chunk that continues string character bytes begins
        // with a 1-byte grbit compression flag (bit 0: 0=Latin-1, 1=UTF-16LE).
        const contFlags = this.chunks[this.chunkIdx]!.readUInt8(this.pos)
        this.pos += 1
        isUtf16 = (contFlags & 0x01) !== 0
      }

      const chunk = this.chunks[this.chunkIdx]!
      const bytesPerChar = isUtf16 ? 2 : 1
      const availBytes = chunk.length - this.pos
      const charsToRead = Math.min(remainingChars, Math.floor(availBytes / bytesPerChar))

      if (charsToRead <= 0) {
        // Consume any stray odd byte at end of chunk before advancing.
        this.pos = chunk.length
        continue
      }

      const byteLen = charsToRead * bytesPerChar
      parts.push(chunk.toString(isUtf16 ? 'utf16le' : 'latin1', this.pos, this.pos + byteLen))
      this.pos += byteLen
      remainingChars -= charsToRead
    }

    if (richRunCount > 0) {
      this.skipRawBytes(richRunCount * 4)
    }
    if (extByteLen > 0) {
      this.skipRawBytes(extByteLen)
    }

    return parts.length === 0 ? '' : parts.length === 1 ? parts[0]! : parts.join('')
  }

  private hasBytesInCurrentChunk(): boolean {
    return this.chunkIdx < this.chunks.length && this.pos < this.chunks[this.chunkIdx]!.length
  }

  private advanceChunk(): boolean {
    this.chunkIdx += 1
    this.pos = 0
    while (this.chunkIdx < this.chunks.length && this.chunks[this.chunkIdx]!.length === 0) {
      this.chunkIdx += 1
    }
    return this.chunkIdx < this.chunks.length
  }

  private advanceToAvailable(): boolean {
    while (this.chunkIdx < this.chunks.length) {
      if (this.pos < this.chunks[this.chunkIdx]!.length) {
        return true
      }
      this.chunkIdx += 1
      this.pos = 0
    }
    return false
  }

  private readUInt8(): number | null {
    if (!this.advanceToAvailable()) return null
    const val = this.chunks[this.chunkIdx]!.readUInt8(this.pos)
    this.pos += 1
    return val
  }

  private readUInt16LE(): number | null {
    const b0 = this.readUInt8()
    const b1 = this.readUInt8()
    if (b0 === null || b1 === null) return null
    return b0 | (b1 << 8)
  }

  private readUInt32LE(): number | null {
    const b0 = this.readUInt8()
    const b1 = this.readUInt8()
    const b2 = this.readUInt8()
    const b3 = this.readUInt8()
    if (b0 === null || b1 === null || b2 === null || b3 === null) return null
    return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0
  }

  private skipRawBytes(count: number): void {
    let remaining = count
    while (remaining > 0) {
      if (!this.advanceToAvailable()) return
      const chunk = this.chunks[this.chunkIdx]!
      const take = Math.min(remaining, chunk.length - this.pos)
      this.pos += take
      remaining -= take
    }
  }
}

function readSstChunks(chunks: readonly Buffer[]): string[] {
  const first = chunks[0]
  if (first === undefined || first.length < 8) {
    return []
  }
  const cstUnique = first.readUInt32LE(4)
  const reader = new SstRecordReader(chunks, 8)
  const strings: string[] = []
  for (let i = 0; i < cstUnique; i += 1) {
    const text = reader.readUnicodeString()
    if (text === null) break
    strings.push(text)
  }
  return strings
}

function resolveStyleFromXf(ixfe: number, globals: GlobalsState): SpreadsheetCellStyle | undefined {
  const xf = globals.xfs[ixfe]
  if (xf === undefined) {
    return undefined
  }

  const style: SpreadsheetCellStyle = {}
  let hasAny = false

  const font = globals.fonts[xf.ifnt]
  if (font !== undefined) {
    if (font.bold) {
      style.bold = true
      hasAny = true
    }
    if (font.italic) {
      style.italic = true
      hasAny = true
    }
    if (font.underline) {
      style.underline = true
      hasAny = true
    }
    if (font.icv < 64) {
      const hex = icvToHex(font.icv, globals.palette)
      // Omit default black on base font index 0 unless explicitly styled on a non-default font.
      if (hex !== undefined && !(xf.ifnt === 0 && hex === '#000000')) {
        style.color = hex
        hasAny = true
      }
    }
  }

  if (xf.fillPattern !== 0 && xf.icvFore < 64) {
    const fillHex = icvToHex(xf.icvFore, globals.palette)
    if (fillHex !== undefined) {
      style.fill = fillHex
      hasAny = true
    }
  }

  if (xf.align !== undefined) {
    style.align = xf.align
    hasAny = true
  }

  if (xf.wrap) {
    style.wrap = true
    hasAny = true
  }

  const numFmt = globals.formats.get(xf.ifmt)
  if (numFmt !== undefined && numFmt.length > 0 && numFmt !== 'General') {
    style.numFmt = numFmt
    hasAny = true
  }

  return hasAny ? style : undefined
}

function parseWorksheetSubstream(
  stream: Buffer,
  boundSheet: BoundSheetEntry,
  globals: GlobalsState,
  allBoundSheetNames: readonly string[],
  addWarning: (code: string, message: string) => void
): SpreadsheetSheetData {
  const cells: Record<string, SpreadsheetCellData> = {}
  const merges: SpreadsheetMergeRange[] = []
  const seenMerges = new Set<string>()
  const colWidths: Record<number, number> = {}
  const rowHeights: Record<number, number> = {}

  let maxRow = 0
  let maxCol = 0

  const first = readNextRecord(stream, boundSheet.lbPlyPos)
  if (first === null || first.id !== BIFF8_RECORD.BOF || first.payload.length < 4) {
    return createEmptySheetData(boundSheet.name || 'Sheet')
  }

  const bofType = first.payload.readUInt16LE(2)
  if (bofType !== BOF_TYPE_WORKSHEET) {
    return createEmptySheetData(boundSheet.name || 'Sheet')
  }

  const styleCache = new Map<number, SpreadsheetCellStyle | undefined>()
  const getStyle = (ixfe: number): SpreadsheetCellStyle | undefined => {
    if (styleCache.has(ixfe)) {
      return styleCache.get(ixfe)
    }
    const resolved = resolveStyleFromXf(ixfe, globals)
    styleCache.set(ixfe, resolved)
    return resolved
  }

  const sharedFormulas: SharedFormulaRange[] = []
  const pendingSharedCells: PendingSharedFormulaCell[] = []
  let awaitingStringAddr: string | null = null

  const setNumericCell = (row: number, col: number, ixfe: number, rawNum: number): void => {
    const num = Object.is(rawNum, -0) ? 0 : rawNum
    const style = getStyle(ixfe)
    const numFmt = style?.numFmt
    let value: SpreadsheetCellValue = num
    if (numFmt !== undefined && isDateNumFmt(numFmt) && num >= 0) {
      const iso = excelSerialToDate(num, globals.date1904)
      if (iso.length > 0) {
        value = iso
      }
    }
    const display = formatCellDisplay(value, numFmt)
    const data: SpreadsheetCellData = { value, display }
    if (style !== undefined) {
      data.style = style
    }
    cells[formatA1(row, col)] = data
    maxRow = Math.max(maxRow, row + 1)
    maxCol = Math.max(maxCol, col + 1)
  }

  const setStringCell = (row: number, col: number, ixfe: number, text: string): void => {
    const style = getStyle(ixfe)
    const data: SpreadsheetCellData = { value: text, display: text }
    if (style !== undefined) {
      data.style = style
    }
    cells[formatA1(row, col)] = data
    maxRow = Math.max(maxRow, row + 1)
    maxCol = Math.max(maxCol, col + 1)
  }

  const setBlankCell = (row: number, col: number, ixfe: number): void => {
    const style = getStyle(ixfe)
    if (style === undefined) return
    cells[formatA1(row, col)] = { value: null, display: '', style }
    maxRow = Math.max(maxRow, row + 1)
    maxCol = Math.max(maxCol, col + 1)
  }

  let cursor = first.nextOffset
  let bofDepth = 1

  while (cursor < stream.length && bofDepth > 0) {
    const rec = readNextRecord(stream, cursor)
    if (rec === null) break
    cursor = rec.nextOffset

    if (rec.id === BIFF8_RECORD.BOF) {
      bofDepth += 1
      if (rec.payload.length >= 4 && rec.payload.readUInt16LE(2) === BOF_TYPE_CHART) {
        addWarning('charts', 'Workbook contains charts that are not shown in the editor.')
      }
      continue
    }
    if (rec.id === BIFF8_RECORD.EOF) {
      bofDepth -= 1
      continue
    }
    if (bofDepth !== 1) {
      continue
    }

    // Clear awaiting STRING pointer once a non-companion record is encountered.
    if (
      rec.id !== BIFF8_RECORD.STRING &&
      rec.id !== BIFF8_RECORD.SHRFMLA &&
      rec.id !== BIFF8_RECORD.ARRAY
    ) {
      awaitingStringAddr = null
    }

    switch (rec.id) {
      case BIFF8_RECORD.DIMENSIONS:
        if (rec.payload.length >= 12) {
          const rwMac = Math.min(rec.payload.readUInt32LE(4), BIFF8_MAX_ROWS)
          const colMac = Math.min(rec.payload.readUInt16LE(10), BIFF8_MAX_COLS)
          maxRow = Math.max(maxRow, rwMac)
          maxCol = Math.max(maxCol, colMac)
        }
        break

      case BIFF8_RECORD.COLINFO:
        if (rec.payload.length >= 10) {
          const colFirst = rec.payload.readUInt16LE(0)
          const colLast = Math.min(rec.payload.readUInt16LE(2), BIFF8_MAX_COLS - 1)
          const coldx = rec.payload.readUInt16LE(4)
          const grbit = rec.payload.readUInt16LE(8)
          const isHidden = (grbit & 0x0001) !== 0
          if (coldx > 0 && !isHidden) {
            const widthPx = Math.max(1, Math.round((coldx / 256) * EXCEL_CHAR_TO_PX))
            for (let c = colFirst; c <= colLast; c += 1) {
              colWidths[c] = widthPx
            }
          }
        }
        break

      case BIFF8_RECORD.ROW:
        if (rec.payload.length >= 14) {
          const rw = rec.payload.readUInt16LE(0)
          const miyRw = rec.payload.readUInt16LE(6)
          const grbit = rec.payload.readUInt16LE(12)
          const isCustomHeight = (grbit & 0x0040) !== 0
          const isZeroHeight = (grbit & 0x0020) !== 0
          const isDefaultFlag = (miyRw & 0x8000) !== 0
          if (isCustomHeight && !isZeroHeight && !isDefaultFlag) {
            const twips = miyRw & 0x7fff
            if (twips > 0) {
              rowHeights[rw] = Math.max(1, Math.round(((twips / 20) * 4) / 3))
            }
          }
        }
        break

      case BIFF8_RECORD.MERGECELLS:
        if (rec.payload.length >= 2) {
          const count = rec.payload.readUInt16LE(0)
          for (let i = 0; i < count; i += 1) {
            const off = 2 + i * 8
            if (off + 8 > rec.payload.length) break
            const rwFirst = rec.payload.readUInt16LE(off)
            const rwLast = rec.payload.readUInt16LE(off + 2)
            const colFirst = rec.payload.readUInt16LE(off + 4)
            const colLast = rec.payload.readUInt16LE(off + 6)
            const startRow = Math.min(rwFirst, rwLast)
            const endRow = Math.max(rwFirst, rwLast)
            const startCol = Math.min(colFirst, colLast)
            const endCol = Math.max(colFirst, colLast)
            const key = `${startRow}:${startCol}:${endRow}:${endCol}`
            if (!seenMerges.has(key)) {
              seenMerges.add(key)
              merges.push({ startRow, startCol, endRow, endCol })
              maxRow = Math.max(maxRow, endRow + 1)
              maxCol = Math.max(maxCol, endCol + 1)
            }
          }
        }
        break

      case BIFF8_RECORD.BLANK:
        if (rec.payload.length >= 6) {
          const rw = rec.payload.readUInt16LE(0)
          const col = rec.payload.readUInt16LE(2)
          const ixfe = rec.payload.readUInt16LE(4)
          setBlankCell(rw, col, ixfe)
        }
        break

      case BIFF8_RECORD.MULBLANK:
        if (rec.payload.length >= 8) {
          const rw = rec.payload.readUInt16LE(0)
          const colFirst = rec.payload.readUInt16LE(2)
          const colLast = rec.payload.readUInt16LE(rec.payload.length - 2)
          const count = colLast - colFirst + 1
          for (let i = 0; i < count; i += 1) {
            const off = 4 + i * 2
            if (off + 2 > rec.payload.length - 2) break
            const ixfe = rec.payload.readUInt16LE(off)
            setBlankCell(rw, colFirst + i, ixfe)
          }
        }
        break

      case BIFF8_RECORD.RK:
        if (rec.payload.length >= 10) {
          const rw = rec.payload.readUInt16LE(0)
          const col = rec.payload.readUInt16LE(2)
          const ixfe = rec.payload.readUInt16LE(4)
          const rk = rec.payload.readInt32LE(6)
          setNumericCell(rw, col, ixfe, decodeRkNumber(rk))
        }
        break

      case BIFF8_RECORD.MULRK:
        if (rec.payload.length >= 12) {
          const rw = rec.payload.readUInt16LE(0)
          const colFirst = rec.payload.readUInt16LE(2)
          const colLast = rec.payload.readUInt16LE(rec.payload.length - 2)
          const count = colLast - colFirst + 1
          for (let i = 0; i < count; i += 1) {
            const off = 4 + i * 6
            if (off + 6 > rec.payload.length - 2) break
            const ixfe = rec.payload.readUInt16LE(off)
            const rk = rec.payload.readInt32LE(off + 2)
            setNumericCell(rw, colFirst + i, ixfe, decodeRkNumber(rk))
          }
        }
        break

      case BIFF8_RECORD.NUMBER:
        if (rec.payload.length >= 14) {
          const rw = rec.payload.readUInt16LE(0)
          const col = rec.payload.readUInt16LE(2)
          const ixfe = rec.payload.readUInt16LE(4)
          const num = rec.payload.readDoubleLE(6)
          setNumericCell(rw, col, ixfe, num)
        }
        break

      case BIFF8_RECORD.BOOLERR:
        if (rec.payload.length >= 8) {
          const rw = rec.payload.readUInt16LE(0)
          const col = rec.payload.readUInt16LE(2)
          const ixfe = rec.payload.readUInt16LE(4)
          const rawVal = rec.payload.readUInt8(6)
          const isError = rec.payload.readUInt8(7) !== 0
          const style = getStyle(ixfe)
          const value: SpreadsheetCellValue = isError
            ? biff8ErrorToString(rawVal)
            : rawVal !== 0
          const display = typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : value
          const data: SpreadsheetCellData = { value, display }
          if (style !== undefined) {
            data.style = style
          }
          cells[formatA1(rw, col)] = data
          maxRow = Math.max(maxRow, rw + 1)
          maxCol = Math.max(maxCol, col + 1)
        }
        break

      case BIFF8_RECORD.LABELSST:
        if (rec.payload.length >= 10) {
          const rw = rec.payload.readUInt16LE(0)
          const col = rec.payload.readUInt16LE(2)
          const ixfe = rec.payload.readUInt16LE(4)
          const isst = rec.payload.readUInt32LE(6)
          setStringCell(rw, col, ixfe, globals.sst[isst] ?? '')
        }
        break

      case BIFF8_RECORD.LABEL:
      case BIFF8_RECORD.RSTRING:
        if (rec.payload.length >= 9) {
          const rw = rec.payload.readUInt16LE(0)
          const col = rec.payload.readUInt16LE(2)
          const ixfe = rec.payload.readUInt16LE(4)
          const text = readBiff8String(rec.payload, 6, 2).text
          setStringCell(rw, col, ixfe, text)
        }
        break

      case BIFF8_RECORD.FORMULA:
        if (rec.payload.length >= 22) {
          const rw = rec.payload.readUInt16LE(0)
          const col = rec.payload.readUInt16LE(2)
          const ixfe = rec.payload.readUInt16LE(4)
          const style = getStyle(ixfe)
          const numFmt = style?.numFmt
          const addr = formatA1(rw, col)

          let value: SpreadsheetCellValue = null
          let isStringResult = false
          const specialMarker = rec.payload.readUInt16LE(12)
          if (specialMarker === 0xffff) {
            const kindByte = rec.payload.readUInt8(6)
            if (kindByte === 0x00) {
              isStringResult = true
              value = ''
            } else if (kindByte === 0x01) {
              value = rec.payload.readUInt8(8) !== 0
            } else if (kindByte === 0x02) {
              value = biff8ErrorToString(rec.payload.readUInt8(8))
            } else {
              value = null
            }
          } else {
            const rawNum = rec.payload.readDoubleLE(6)
            const num = Object.is(rawNum, -0) ? 0 : rawNum
            if (numFmt !== undefined && isDateNumFmt(numFmt) && num >= 0) {
              const iso = excelSerialToDate(num, globals.date1904)
              value = iso.length > 0 ? iso : num
            } else {
              value = num
            }
          }

          const cce = rec.payload.readUInt16LE(20)
          const rgceEnd = Math.min(rec.payload.length, 22 + cce)
          const rgce = rec.payload.subarray(22, rgceEnd)
          const rgb = rgceEnd < rec.payload.length ? rec.payload.subarray(rgceEnd) : undefined

          let formula: string | undefined
          if (cce === 5 && rgce.length === 5 && rgce.readUInt8(0) === 0x01) {
            // PtgExp: shared formula reference resolved after SHRFMLA records are collected.
            pendingSharedCells.push({
              addr,
              row: rw,
              col,
              baseRow: rgce.readUInt16LE(1),
              baseCol: rgce.readUInt16LE(3)
            })
          } else if (rgce.length > 0) {
            const ctx: Biff8FormulaDecodeContext = {
              sheetNames: allBoundSheetNames,
              externSheets: globals.externSheets,
              definedNames: globals.definedNames,
              cellRow: rw,
              cellCol: col
            }
            const decoded = decompileBiff8Formula(rgce, ctx, rgb)
            if (decoded.length > 0) {
              formula = decoded
            }
          }

          const display = formatCellDisplay(value, numFmt)
          const data: SpreadsheetCellData = { value, display }
          if (formula !== undefined) {
            data.formula = formula
          }
          if (style !== undefined) {
            data.style = style
          }
          cells[addr] = data
          maxRow = Math.max(maxRow, rw + 1)
          maxCol = Math.max(maxCol, col + 1)

          awaitingStringAddr = isStringResult ? addr : null
        }
        break

      case BIFF8_RECORD.STRING: {
        const { chunks, nextOffset } = collectContinuePayloads(stream, rec.payload, cursor)
        cursor = nextOffset
        if (awaitingStringAddr !== null) {
          const targetCell = cells[awaitingStringAddr]
          if (targetCell !== undefined) {
            const reader = new SstRecordReader(chunks, 0)
            const text = reader.readUnicodeString() ?? ''
            targetCell.value = text
            targetCell.display = text
          }
          awaitingStringAddr = null
        }
        break
      }

      case BIFF8_RECORD.SHRFMLA:
        if (rec.payload.length >= 10) {
          const rwFirst = rec.payload.readUInt16LE(0)
          const rwLast = rec.payload.readUInt16LE(2)
          const colFirst = rec.payload.readUInt8(4)
          const colLast = rec.payload.readUInt8(5)
          const cce = rec.payload.readUInt16LE(8)
          const rgceEnd = Math.min(rec.payload.length, 10 + cce)
          sharedFormulas.push({
            rwFirst,
            rwLast,
            colFirst,
            colLast,
            rgce: rec.payload.subarray(10, rgceEnd),
            rgb: rgceEnd < rec.payload.length ? rec.payload.subarray(rgceEnd) : Buffer.alloc(0)
          })
        }
        break

      case BIFF8_RECORD.SXVIEW:
        addWarning('pivot-tables', 'Workbook contains PivotTables that are not editable.')
        break

      case BIFF8_RECORD.CHART:
        addWarning('charts', 'Workbook contains charts that are not shown in the editor.')
        break

      default:
        break
    }
  }

  // Resolve all shared formula (PtgExp) cells using collected SHRFMLA definitions.
  for (const pending of pendingSharedCells) {
    const shrfmla = findSharedFormula(sharedFormulas, pending)
    if (shrfmla === undefined) continue
    const ctx: Biff8FormulaDecodeContext = {
      sheetNames: allBoundSheetNames,
      externSheets: globals.externSheets,
      definedNames: globals.definedNames,
      cellRow: pending.row,
      cellCol: pending.col
    }
    const decoded = decompileBiff8Formula(
      shrfmla.rgce,
      ctx,
      shrfmla.rgb.length > 0 ? shrfmla.rgb : undefined
    )
    const targetCell = cells[pending.addr]
    if (targetCell !== undefined && decoded.length > 0) {
      targetCell.formula = decoded
    }
  }

  // Prune empty styled BLANK records for non-master cells inside merged ranges.
  for (const merge of merges) {
    for (let r = merge.startRow; r <= merge.endRow; r += 1) {
      for (let c = merge.startCol; c <= merge.endCol; c += 1) {
        if (r === merge.startRow && c === merge.startCol) continue
        const addr = formatA1(r, c)
        const existing = cells[addr]
        if (
          existing !== undefined &&
          existing.formula === undefined &&
          (existing.value === null || existing.value === undefined)
        ) {
          delete cells[addr]
        }
      }
    }
  }

  return {
    name: boundSheet.name || 'Sheet',
    cells,
    merges,
    colWidths,
    rowHeights,
    rowCount: Math.max(maxRow, DEFAULT_MIN_ROWS),
    colCount: Math.max(maxCol, DEFAULT_MIN_COLS)
  }
}

function findSharedFormula(
  sharedFormulas: readonly SharedFormulaRange[],
  pending: PendingSharedFormulaCell
): SharedFormulaRange | undefined {
  // Prefer exact match on base cell coordinates (rwFirst, colFirst), then range containment.
  for (const sf of sharedFormulas) {
    if (sf.rwFirst === pending.baseRow && sf.colFirst === pending.baseCol) {
      return sf
    }
  }
  for (const sf of sharedFormulas) {
    if (
      pending.row >= sf.rwFirst &&
      pending.row <= sf.rwLast &&
      pending.col >= sf.colFirst &&
      pending.col <= sf.colLast
    ) {
      return sf
    }
  }
  return undefined
}

function formatA1(row: number, col: number): string {
  return `${colIndexToLetters(col)}${row + 1}`
}

function createEmptySheetData(name: string): SpreadsheetSheetData {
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
