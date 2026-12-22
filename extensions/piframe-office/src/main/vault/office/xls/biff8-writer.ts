/**
 * Clean-room BIFF8 (`.xls`) workbook writer.
 * Serializes `SpreadsheetWorkbookData` into a standards-compliant BIFF8 `Workbook` stream
 * (with dynamic palette, font, format, XF, SST/CONTINUE, SUPBOOK/EXTERNSHEET, formula RPN,
 * layout, and merge records) wrapped in an MS-CFB v3 container via `./cfb`.
 */

import { parseCellRef } from '../../../../core/spreadsheet/refs'
import type {
  SpreadsheetCellStyle,
  SpreadsheetCellValue,
  SpreadsheetMergeRange,
  SpreadsheetSheetData,
  SpreadsheetWorkbookData
} from '../../../../shared/types'
import { type Biff8FormulaEncodeContext, compileBiff8Formula } from './biff8-formula'
import {
  BIFF8_MAX_COLS,
  BIFF8_MAX_RECORD_DATA,
  BIFF8_MAX_ROWS,
  BIFF8_RECORD,
  BIFF8_VERSION,
  BOF_TYPE_GLOBALS,
  BOF_TYPE_WORKSHEET,
  BUILTIN_NUMFMTS,
  DEFAULT_BIFF8_PALETTE,
  dateToExcelSerial,
  encodeBiff8ShortString,
  encodeBiff8UnicodeString,
  findOrAddPaletteColor,
  isDateNumFmt,
  isLatin1String,
  normalizeHexColor,
  stringToBiff8Error
} from './biff8-types'
import { writeCfb } from './cfb'

const AUTOMATIC_COLOR_INDEX = 0x7fff
const DEFAULT_CELL_XF_INDEX = 15
const FIRST_CUSTOM_NUMFMT_ID = 164
const MAX_MERGES_PER_RECORD = 1027
const DEFAULT_FONT_HEIGHT_TWIPS = 200
const DEFAULT_FONT_NAME = 'Arial'
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/

interface FontSpec {
  bold: boolean
  italic: boolean
  underline: boolean
  icv: number
}

interface XfSpec {
  ifnt: number
  ifmt: number
  isStyle: boolean
  alc: number
  wrap: boolean
  fillPattern: number
  icvFore: number
  icvBack: number
}

interface ExternSheetSpec {
  firstSheet: number
  lastSheet: number
}

type PreparedCell =
  | { kind: 'sst'; row: number; col: number; ixfe: number; isst: number }
  | { kind: 'number'; row: number; col: number; ixfe: number; value: number }
  | { kind: 'bool'; row: number; col: number; ixfe: number; value: boolean }
  | { kind: 'error'; row: number; col: number; ixfe: number; errorCode: number }
  | { kind: 'blank'; row: number; col: number; ixfe: number }
  | {
      kind: 'formula'
      row: number
      col: number
      ixfe: number
      rgce: Buffer
      cached: FormulaCachedValue
    }

type FormulaCachedValue =
  | { kind: 'number'; value: number }
  | { kind: 'string'; value: string }
  | { kind: 'bool'; value: boolean }
  | { kind: 'error'; errorCode: number }
  | { kind: 'empty' }

interface PreparedSheet {
  name: string
  cells: PreparedCell[]
  merges: SpreadsheetMergeRange[]
  colWidths: Array<{ col: number; widthPx: number }>
  rowHeights: Map<number, number>
}

interface SstBucketOffset {
  chunkIndex: number
  offsetInRecord: number
}

interface BuiltinNumFmtLookup {
  byFormat: ReadonlyMap<string, number>
}

const BUILTIN_NUMFMT_LOOKUP: BuiltinNumFmtLookup = (() => {
  const map = new Map<string, number>()
  for (const [idStr, fmt] of Object.entries(BUILTIN_NUMFMTS)) {
    const id = Number(idStr)
    if (!map.has(fmt)) {
      map.set(fmt, id)
    }
  }
  return { byFormat: map }
})()

/** Serializes `SpreadsheetWorkbookData` into an MS-CFB v3 `.xls` (BIFF8) binary buffer. */
export function writeBiff8Workbook(workbook: SpreadsheetWorkbookData): Buffer {
  const inputSheets: readonly SpreadsheetSheetData[] =
    workbook.sheets.length > 0 ? workbook.sheets : [createDefaultEmptySheet()]

  const sheetNames = inputSheets.map((s, idx) => sanitizeSheetName(s.name, idx))
  const activeSheetIndex =
    workbook.activeSheetIndex !== undefined &&
    workbook.activeSheetIndex >= 0 &&
    workbook.activeSheetIndex < inputSheets.length
      ? workbook.activeSheetIndex
      : 0

  // Dynamic workbook tables built across all sheets before emitting Globals.
  const palette: string[] = [...DEFAULT_BIFF8_PALETTE]

  // 4 default fonts (indices 0..3). Per MS-XLS, font index 4 is skipped so custom fonts start at 5.
  const fontSpecs: FontSpec[] = [
    { bold: false, italic: false, underline: false, icv: AUTOMATIC_COLOR_INDEX },
    { bold: false, italic: false, underline: false, icv: AUTOMATIC_COLOR_INDEX },
    { bold: false, italic: false, underline: false, icv: AUTOMATIC_COLOR_INDEX },
    { bold: false, italic: false, underline: false, icv: AUTOMATIC_COLOR_INDEX }
  ]
  const fontIndexByKey = new Map<string, number>()

  const getOrAddFont = (style: SpreadsheetCellStyle): number => {
    const bold = style.bold === true
    const italic = style.italic === true
    const underline = style.underline === true
    let icv = AUTOMATIC_COLOR_INDEX
    if (style.color !== undefined) {
      const normalized = normalizeHexColor(style.color)
      if (normalized !== null) {
        icv = findOrAddPaletteColor(normalized, palette)
      }
    }
    if (!bold && !italic && !underline && icv === AUTOMATIC_COLOR_INDEX) {
      return 0
    }
    const key = `${bold ? 1 : 0}|${italic ? 1 : 0}|${underline ? 1 : 0}|${icv}`
    const existing = fontIndexByKey.get(key)
    if (existing !== undefined) {
      return existing
    }
    // Logical BIFF8 font index skips 4 (record index 4 -> logical index 5).
    const logicalIdx = fontSpecs.length >= 4 ? fontSpecs.length + 1 : fontSpecs.length
    fontSpecs.push({ bold, italic, underline, icv })
    fontIndexByKey.set(key, logicalIdx)
    return logicalIdx
  }

  const customFormats: Array<{ id: number; fmt: string }> = []
  const customFmtIdByText = new Map<string, number>()
  let nextCustomFmtId = FIRST_CUSTOM_NUMFMT_ID

  const getOrAddNumFmt = (numFmt: string | undefined): number => {
    if (numFmt === undefined) return 0
    const trimmed = numFmt.trim()
    if (trimmed.length === 0 || trimmed === 'General') return 0
    const builtin = BUILTIN_NUMFMT_LOOKUP.byFormat.get(numFmt)
    if (builtin !== undefined) return builtin
    const existing = customFmtIdByText.get(numFmt)
    if (existing !== undefined) return existing
    const id = nextCustomFmtId
    nextCustomFmtId += 1
    customFormats.push({ id, fmt: numFmt })
    customFmtIdByText.set(numFmt, id)
    return id
  }

  // 15 required Style XFs (indices 0..14) + default Cell XF (index 15).
  const xfSpecs: XfSpec[] = []
  for (let i = 0; i < 15; i += 1) {
    xfSpecs.push({
      ifnt: 0,
      ifmt: 0,
      isStyle: true,
      alc: 0,
      wrap: false,
      fillPattern: 0,
      icvFore: 64,
      icvBack: 65
    })
  }
  xfSpecs.push({
    ifnt: 0,
    ifmt: 0,
    isStyle: false,
    alc: 0,
    wrap: false,
    fillPattern: 0,
    icvFore: 64,
    icvBack: 65
  })
  const cellXfIndexByKey = new Map<string, number>()

  const getOrAddCellXf = (style: SpreadsheetCellStyle | undefined): number => {
    if (style === undefined) return DEFAULT_CELL_XF_INDEX
    const ifnt = getOrAddFont(style)
    const ifmt = getOrAddNumFmt(style.numFmt)
    const alc = style.align === 'left' ? 1 : style.align === 'center' ? 2 : style.align === 'right' ? 3 : 0
    const wrap = style.wrap === true
    let fillPattern = 0
    let icvFore = 64
    const icvBack = 65
    if (style.fill !== undefined) {
      const normalized = normalizeHexColor(style.fill)
      if (normalized !== null) {
        fillPattern = 1
        icvFore = findOrAddPaletteColor(normalized, palette)
      }
    }
    if (ifnt === 0 && ifmt === 0 && alc === 0 && !wrap && fillPattern === 0) {
      return DEFAULT_CELL_XF_INDEX
    }
    const key = `${ifnt}|${ifmt}|${alc}|${wrap ? 1 : 0}|${fillPattern}|${icvFore}`
    const existing = cellXfIndexByKey.get(key)
    if (existing !== undefined) {
      return existing
    }
    const idx = xfSpecs.length
    xfSpecs.push({
      ifnt,
      ifmt,
      isStyle: false,
      alc,
      wrap,
      fillPattern,
      icvFore,
      icvBack
    })
    cellXfIndexByKey.set(key, idx)
    return idx
  }

  // Shared String Table (SST) deduplication.
  const sstStrings: string[] = []
  const sstIndexByText = new Map<string, number>()
  let sstTotalRefs = 0

  const addSstString = (text: string): number => {
    sstTotalRefs += 1
    const existing = sstIndexByText.get(text)
    if (existing !== undefined) {
      return existing
    }
    const idx = sstStrings.length
    sstStrings.push(text)
    sstIndexByText.set(text, idx)
    return idx
  }

  // EXTERNSHEET XTI table: pre-seed one single-sheet XTI per worksheet plus dynamic 3D ranges.
  const externSheets: ExternSheetSpec[] = sheetNames.map((_, idx) => ({
    firstSheet: idx,
    lastSheet: idx
  }))
  const externSheetByKey = new Map<string, number>(
    externSheets.map((entry, idx) => [`${entry.firstSheet}:${entry.lastSheet}`, idx])
  )

  const encodeCtx: Biff8FormulaEncodeContext = {
    sheetNames,
    resolveExternSheetIndex: (firstSheet: number, lastSheet: number): number => {
      const key = `${firstSheet}:${lastSheet}`
      const existing = externSheetByKey.get(key)
      if (existing !== undefined) {
        return existing
      }
      const idx = externSheets.length
      externSheets.push({ firstSheet, lastSheet })
      externSheetByKey.set(key, idx)
      return idx
    }
  }

  // Phase 1: Prepare every worksheet (populates palette, fonts, formats, XFs, SST, and XTIs).
  const preparedSheets: PreparedSheet[] = inputSheets.map((sheet, sheetIdx) => {
    const cells: PreparedCell[] = []

    for (const [rawAddr, cellData] of Object.entries(sheet.cells)) {
      const coord = parseCellRef(rawAddr)
      if (coord === null || coord.row >= BIFF8_MAX_ROWS || coord.col >= BIFF8_MAX_COLS) {
        continue
      }

      const ixfe = getOrAddCellXf(cellData.style)
      const hasFormula = cellData.formula !== undefined && cellData.formula.trim().length > 0
      const numFmt = cellData.style?.numFmt

      if (hasFormula) {
        const rgce = compileBiff8Formula(cellData.formula!, encodeCtx)
        if (rgce !== null && rgce.length <= BIFF8_MAX_RECORD_DATA - 22) {
          cells.push({
            kind: 'formula',
            row: coord.row,
            col: coord.col,
            ixfe,
            rgce,
            cached: toFormulaCachedValue(cellData.value, numFmt)
          })
          continue
        }
      }

      const val = cellData.value
      if (typeof val === 'number' && Number.isFinite(val)) {
        cells.push({
          kind: 'number',
          row: coord.row,
          col: coord.col,
          ixfe,
          value: Object.is(val, -0) ? 0 : val
        })
      } else if (typeof val === 'boolean') {
        cells.push({
          kind: 'bool',
          row: coord.row,
          col: coord.col,
          ixfe,
          value: val
        })
      } else if (typeof val === 'string') {
        const errCode = stringToBiff8Error(val)
        if (errCode !== undefined) {
          cells.push({
            kind: 'error',
            row: coord.row,
            col: coord.col,
            ixfe,
            errorCode: errCode
          })
        } else if (
          numFmt !== undefined &&
          isDateNumFmt(numFmt) &&
          ISO_DATE_RE.test(val.trim())
        ) {
          const serial = dateToExcelSerial(val, false)
          if (serial !== null) {
            cells.push({
              kind: 'number',
              row: coord.row,
              col: coord.col,
              ixfe,
              value: serial
            })
          } else {
            cells.push({
              kind: 'sst',
              row: coord.row,
              col: coord.col,
              ixfe,
              isst: addSstString(val)
            })
          }
        } else {
          cells.push({
            kind: 'sst',
            row: coord.row,
            col: coord.col,
            ixfe,
            isst: addSstString(val)
          })
        }
      } else if (ixfe !== DEFAULT_CELL_XF_INDEX) {
        cells.push({
          kind: 'blank',
          row: coord.row,
          col: coord.col,
          ixfe
        })
      }
    }

    cells.sort((a, b) => (a.row !== b.row ? a.row - b.row : a.col - b.col))

    const merges: SpreadsheetMergeRange[] = []
    for (const m of sheet.merges) {
      const startRow = Math.min(m.startRow, m.endRow)
      const endRow = Math.max(m.startRow, m.endRow)
      const startCol = Math.min(m.startCol, m.endCol)
      const endCol = Math.max(m.startCol, m.endCol)
      if (
        startRow >= 0 &&
        endRow < BIFF8_MAX_ROWS &&
        startCol >= 0 &&
        endCol < BIFF8_MAX_COLS
      ) {
        merges.push({ startRow, startCol, endRow, endCol })
      }
    }

    const colWidths: Array<{ col: number; widthPx: number }> = []
    for (const [colKey, widthPx] of Object.entries(sheet.colWidths)) {
      const col = Number.parseInt(colKey, 10)
      if (
        Number.isInteger(col) &&
        col >= 0 &&
        col < BIFF8_MAX_COLS &&
        Number.isFinite(widthPx) &&
        widthPx > 0
      ) {
        colWidths.push({ col, widthPx })
      }
    }
    colWidths.sort((a, b) => a.col - b.col)

    const rowHeights = new Map<number, number>()
    for (const [rowKey, heightPx] of Object.entries(sheet.rowHeights)) {
      const row = Number.parseInt(rowKey, 10)
      if (
        Number.isInteger(row) &&
        row >= 0 &&
        row < BIFF8_MAX_ROWS &&
        Number.isFinite(heightPx) &&
        heightPx > 0
      ) {
        rowHeights.set(row, heightPx)
      }
    }

    return {
      name: sheetNames[sheetIdx]!,
      cells,
      merges,
      colWidths,
      rowHeights
    }
  })

  // Phase 2: Build Globals substream and record exact byte offsets for BOUNDSHEET patching.
  const globalsParts: Buffer[] = []
  let globalsByteLen = 0
  const pushGlobal = (record: Buffer): void => {
    globalsParts.push(record)
    globalsByteLen += record.length
  }

  pushGlobal(buildBofRecord(BOF_TYPE_GLOBALS))
  pushGlobal(buildUint16Record(BIFF8_RECORD.CODEPAGE, 1200))
  pushGlobal(buildUint16Record(BIFF8_RECORD.DATE1904, 0))
  pushGlobal(buildWindow1Record(activeSheetIndex))

  for (const font of fontSpecs) {
    pushGlobal(buildFontRecord(font))
  }
  for (const fmt of customFormats) {
    pushGlobal(buildFormatRecord(fmt.id, fmt.fmt))
  }
  for (const xf of xfSpecs) {
    pushGlobal(buildXfRecord(xf))
  }
  pushGlobal(buildNormalStyleRecord())
  pushGlobal(buildPaletteRecord(palette))

  const boundSheetPosOffsets: number[] = []
  for (const sheet of preparedSheets) {
    // lbPlyPos sits immediately after the 4-byte BIFF8 record header.
    boundSheetPosOffsets.push(globalsByteLen + 4)
    pushGlobal(buildBoundSheetRecord(sheet.name, 0))
  }

  pushGlobal(buildInternalSupBookRecord(preparedSheets.length))
  pushGlobal(buildExternSheetRecord(externSheets))

  const sstStartOffset = globalsByteLen
  const { records: sstRecords, dsst, buckets } = buildSstRecords(sstStrings, sstTotalRefs)
  const sstRecordStartOffsets: number[] = []
  for (const rec of sstRecords) {
    sstRecordStartOffsets.push(globalsByteLen)
    pushGlobal(rec)
  }
  pushGlobal(buildExtSstRecord(dsst, buckets, sstRecordStartOffsets, sstStartOffset))
  pushGlobal(makeRecord(BIFF8_RECORD.EOF, Buffer.alloc(0)))

  const globalsBuf = Buffer.concat(globalsParts)

  // Phase 3: Build Worksheet substreams.
  const sheetBuffers = preparedSheets.map((sheet, idx) =>
    buildWorksheetSubstream(sheet, idx === activeSheetIndex)
  )

  // Phase 4: Concatenate Workbook stream and patch every BOUNDSHEET.lbPlyPos.
  const workbookStream = Buffer.concat([globalsBuf, ...sheetBuffers])
  let sheetOffset = globalsBuf.length
  for (let i = 0; i < sheetBuffers.length; i += 1) {
    workbookStream.writeUInt32LE(sheetOffset, boundSheetPosOffsets[i]!)
    sheetOffset += sheetBuffers[i]!.length
  }

  return writeCfb([{ name: 'Workbook', data: workbookStream }])
}

function makeRecord(id: number, payload: Buffer): Buffer {
  const out = Buffer.allocUnsafe(4 + payload.length)
  out.writeUInt16LE(id, 0)
  out.writeUInt16LE(payload.length, 2)
  if (payload.length > 0) {
    payload.copy(out, 4)
  }
  return out
}

function buildUint16Record(id: number, value: number): Buffer {
  const payload = Buffer.allocUnsafe(2)
  payload.writeUInt16LE(value, 0)
  return makeRecord(id, payload)
}

function buildBofRecord(substreamType: number): Buffer {
  const payload = Buffer.alloc(16)
  payload.writeUInt16LE(BIFF8_VERSION, 0)
  payload.writeUInt16LE(substreamType, 2)
  payload.writeUInt16LE(0x0dbb, 4) // rupBuild (Excel 97+)
  payload.writeUInt16LE(0x07cc, 6) // rupYear (1996)
  payload.writeUInt32LE(0x00000041, 8) // fWin flags
  payload.writeUInt32LE(0x00000006, 12) // lowest BIFF version (BIFF8)
  return makeRecord(BIFF8_RECORD.BOF, payload)
}

function buildWindow1Record(activeSheetIndex: number): Buffer {
  const payload = Buffer.alloc(18)
  payload.writeUInt16LE(0x0000, 0) // xWn
  payload.writeUInt16LE(0x0000, 2) // yWn
  payload.writeUInt16LE(0x4000, 4) // dxWn
  payload.writeUInt16LE(0x2800, 6) // dyWn
  payload.writeUInt16LE(0x0038, 8) // grbit: hscroll + vscroll + tabs visible
  payload.writeUInt16LE(activeSheetIndex, 10) // itabCur
  payload.writeUInt16LE(0, 12) // itabFirst
  payload.writeUInt16LE(1, 14) // ctabSel
  payload.writeUInt16LE(600, 16) // wTabRatio
  return makeRecord(BIFF8_RECORD.WINDOW1, payload)
}

function buildFontRecord(font: FontSpec): Buffer {
  const nameBuf = encodeBiff8ShortString(DEFAULT_FONT_NAME)
  const payload = Buffer.alloc(14 + nameBuf.length)
  payload.writeUInt16LE(DEFAULT_FONT_HEIGHT_TWIPS, 0)
  payload.writeUInt16LE(font.italic ? 0x0002 : 0x0000, 2)
  payload.writeUInt16LE(font.icv, 4)
  payload.writeUInt16LE(font.bold ? 700 : 400, 6)
  payload.writeUInt16LE(0, 8) // sss
  payload.writeUInt8(font.underline ? 1 : 0, 10) // uls
  payload.writeUInt8(0, 11) // bFamily
  payload.writeUInt8(0, 12) // bCharSet
  payload.writeUInt8(0, 13) // reserved
  nameBuf.copy(payload, 14)
  return makeRecord(BIFF8_RECORD.FONT, payload)
}

function buildFormatRecord(ifmt: number, fmt: string): Buffer {
  const strBuf = encodeBiff8UnicodeString(fmt)
  const payload = Buffer.allocUnsafe(2 + strBuf.length)
  payload.writeUInt16LE(ifmt, 0)
  strBuf.copy(payload, 2)
  return makeRecord(BIFF8_RECORD.FORMAT, payload)
}

function buildXfRecord(xf: XfSpec): Buffer {
  const payload = Buffer.alloc(20)
  payload.writeUInt16LE(xf.ifnt, 0)
  payload.writeUInt16LE(xf.ifmt, 2)
  if (xf.isStyle) {
    payload.writeUInt16LE(0xfff5, 4) // fLocked=1, fStyle=1, ixfParent=0xFFF
    payload.writeUInt8(0x20, 6) // alc=0, alcV=bottom
    payload.writeUInt8(0x00, 9)
  } else {
    payload.writeUInt16LE(0x0001, 4) // fLocked=1, fStyle=0, ixfParent=0
    const alignByte = (xf.alc & 0x07) | (xf.wrap ? 0x08 : 0x00) | 0x20
    payload.writeUInt8(alignByte, 6)
    let attrFlags = 0
    if (xf.ifmt !== 0) attrFlags |= 0x04 // atrNum
    if (xf.ifnt !== 0) attrFlags |= 0x08 // atrFnt
    if (xf.alc !== 0 || xf.wrap) attrFlags |= 0x10 // atrAlc
    if (xf.fillPattern !== 0) attrFlags |= 0x40 // atrPat
    payload.writeUInt8(attrFlags, 9)
  }
  payload.writeUInt32LE(((xf.fillPattern & 0x3f) << 26) >>> 0, 14)
  const colorWord = (xf.icvFore & 0x7f) | ((xf.icvBack & 0x7f) << 7)
  payload.writeUInt16LE(colorWord, 18)
  return makeRecord(BIFF8_RECORD.XF, payload)
}

function buildNormalStyleRecord(): Buffer {
  const payload = Buffer.from([0x00, 0x80, 0x00, 0xff])
  return makeRecord(BIFF8_RECORD.STYLE, payload)
}

function buildPaletteRecord(palette: readonly string[]): Buffer {
  const count = 56
  const payload = Buffer.alloc(2 + count * 4)
  payload.writeUInt16LE(count, 0)
  for (let i = 0; i < count; i += 1) {
    const hex = normalizeHexColor(palette[8 + i] ?? DEFAULT_BIFF8_PALETTE[8 + i]!) ?? '#000000'
    const off = 2 + i * 4
    payload.writeUInt8(Number.parseInt(hex.slice(1, 3), 16), off)
    payload.writeUInt8(Number.parseInt(hex.slice(3, 5), 16), off + 1)
    payload.writeUInt8(Number.parseInt(hex.slice(5, 7), 16), off + 2)
    payload.writeUInt8(0, off + 3)
  }
  return makeRecord(BIFF8_RECORD.PALETTE, payload)
}

function buildBoundSheetRecord(name: string, lbPlyPos: number): Buffer {
  const nameBuf = encodeBiff8ShortString(name)
  const payload = Buffer.allocUnsafe(6 + nameBuf.length)
  payload.writeUInt32LE(lbPlyPos, 0)
  payload.writeUInt8(0x00, 4) // hsState = visible
  payload.writeUInt8(0x00, 5) // dt = worksheet
  nameBuf.copy(payload, 6)
  return makeRecord(BIFF8_RECORD.BOUNDSHEET, payload)
}

function buildInternalSupBookRecord(sheetCount: number): Buffer {
  const payload = Buffer.allocUnsafe(4)
  payload.writeUInt16LE(sheetCount, 0)
  payload.writeUInt16LE(0x0401, 2)
  return makeRecord(BIFF8_RECORD.SUPBOOK, payload)
}

function buildExternSheetRecord(externSheets: readonly ExternSheetSpec[]): Buffer {
  const payload = Buffer.allocUnsafe(2 + externSheets.length * 6)
  payload.writeUInt16LE(externSheets.length, 0)
  for (let i = 0; i < externSheets.length; i += 1) {
    const entry = externSheets[i]!
    const off = 2 + i * 6
    payload.writeUInt16LE(0, off) // iSupBook = 0 (internal workbook)
    payload.writeInt16LE(entry.firstSheet, off + 2)
    payload.writeInt16LE(entry.lastSheet, off + 4)
  }
  return makeRecord(BIFF8_RECORD.EXTERNSHEET, payload)
}

function buildSstRecords(
  strings: readonly string[],
  totalRefs: number
): { records: Buffer[]; dsst: number; buckets: SstBucketOffset[] } {
  const dsst = Math.max(8, Math.ceil(Math.max(1, strings.length) / 128))
  const buckets: SstBucketOffset[] = []
  const records: Buffer[] = []

  let chunkBuf = Buffer.allocUnsafe(BIFF8_MAX_RECORD_DATA)
  let chunkPos = 8
  let isFirstChunk = true
  chunkBuf.writeUInt32LE(totalRefs, 0)
  chunkBuf.writeUInt32LE(strings.length, 4)

  const flushChunk = (): void => {
    const recId = isFirstChunk ? BIFF8_RECORD.SST : BIFF8_RECORD.CONTINUE
    records.push(makeRecord(recId, chunkBuf.subarray(0, chunkPos)))
    isFirstChunk = false
    chunkBuf = Buffer.allocUnsafe(BIFF8_MAX_RECORD_DATA)
    chunkPos = 0
  }

  for (let i = 0; i < strings.length; i += 1) {
    const raw = strings[i]!
    const text = raw.length > 0xffff ? raw.slice(0, 0xffff) : raw
    const latin1 = isLatin1String(text)
    const bpc = latin1 ? 1 : 2
    const minStartBytes = text.length === 0 ? 3 : 3 + bpc

    // Never split a string header or first character across a CONTINUE boundary.
    if (chunkPos + minStartBytes > BIFF8_MAX_RECORD_DATA) {
      flushChunk()
    }

    if (i % dsst === 0) {
      buckets.push({
        chunkIndex: records.length,
        offsetInRecord: 4 + chunkPos
      })
    }

    chunkBuf.writeUInt16LE(text.length, chunkPos)
    chunkBuf.writeUInt8(latin1 ? 0x00 : 0x01, chunkPos + 2)
    chunkPos += 3

    let charOffset = 0
    while (charOffset < text.length) {
      const availBytes = BIFF8_MAX_RECORD_DATA - chunkPos
      const charsToWrite = Math.min(text.length - charOffset, Math.floor(availBytes / bpc))
      if (charsToWrite > 0) {
        const slice = text.slice(charOffset, charOffset + charsToWrite)
        chunkBuf.write(slice, chunkPos, latin1 ? 'latin1' : 'utf16le')
        chunkPos += charsToWrite * bpc
        charOffset += charsToWrite
      }
      if (charOffset < text.length) {
        flushChunk()
        // MS-XLS 2.4.58: emit 1-byte continuation compression flag at start of CONTINUE payload.
        chunkBuf.writeUInt8(latin1 ? 0x00 : 0x01, 0)
        chunkPos = 1
      }
    }
  }

  flushChunk()
  return { records, dsst, buckets }
}

function buildExtSstRecord(
  dsst: number,
  buckets: readonly SstBucketOffset[],
  sstRecordStartOffsets: readonly number[],
  fallbackOffset: number
): Buffer {
  const payload = Buffer.alloc(2 + buckets.length * 8)
  payload.writeUInt16LE(dsst, 0)
  for (let i = 0; i < buckets.length; i += 1) {
    const b = buckets[i]!
    const recordStart = sstRecordStartOffsets[b.chunkIndex] ?? fallbackOffset
    const off = 2 + i * 8
    payload.writeUInt32LE(recordStart + b.offsetInRecord, off)
    payload.writeUInt16LE(b.offsetInRecord, off + 4)
    payload.writeUInt16LE(0, off + 6)
  }
  return makeRecord(BIFF8_RECORD.EXTSST, payload)
}

function buildWorksheetSubstream(sheet: PreparedSheet, isActive: boolean): Buffer {
  const parts: Buffer[] = []

  parts.push(buildBofRecord(BOF_TYPE_WORKSHEET))
  parts.push(buildUint16Record(BIFF8_RECORD.CALCMODE, 1))
  parts.push(buildUint16Record(BIFF8_RECORD.CALCCOUNT, 100))
  parts.push(buildUint16Record(BIFF8_RECORD.REFMODE, 1))
  parts.push(buildUint16Record(BIFF8_RECORD.ITERATION, 0))
  parts.push(buildDeltaRecord(0.001))
  parts.push(buildUint16Record(BIFF8_RECORD.SAVERECALC, 1))
  parts.push(buildUint16Record(BIFF8_RECORD.DEFCOLWIDTH, 8))

  for (const { col, widthPx } of sheet.colWidths) {
    parts.push(buildColInfoRecord(col, widthPx))
  }

  // Compute DIMENSIONS and per-row column spans.
  const rowBounds = new Map<number, { colMic: number; colMac: number }>()
  let minRow = Number.POSITIVE_INFINITY
  let maxRow = -1
  let minCol = Number.POSITIVE_INFINITY
  let maxCol = -1

  for (const cell of sheet.cells) {
    if (cell.row < minRow) minRow = cell.row
    if (cell.row > maxRow) maxRow = cell.row
    if (cell.col < minCol) minCol = cell.col
    if (cell.col > maxCol) maxCol = cell.col

    const existing = rowBounds.get(cell.row)
    if (existing === undefined) {
      rowBounds.set(cell.row, { colMic: cell.col, colMac: cell.col + 1 })
    } else {
      if (cell.col < existing.colMic) existing.colMic = cell.col
      if (cell.col + 1 > existing.colMac) existing.colMac = cell.col + 1
    }
  }

  for (const merge of sheet.merges) {
    if (merge.startRow < minRow) minRow = merge.startRow
    if (merge.endRow > maxRow) maxRow = merge.endRow
    if (merge.startCol < minCol) minCol = merge.startCol
    if (merge.endCol > maxCol) maxCol = merge.endCol
  }

  const rwMic = maxRow >= 0 ? minRow : 0
  const rwMac = maxRow >= 0 ? maxRow + 1 : 0
  const colMic = maxCol >= 0 ? minCol : 0
  const colMac = maxCol >= 0 ? maxCol + 1 : 0
  parts.push(buildDimensionsRecord(rwMic, rwMac, colMic, colMac))

  // Emit ROW records in ascending row order for every populated or custom-height row.
  const allRows = new Set<number>()
  for (const r of rowBounds.keys()) allRows.add(r)
  for (const r of sheet.rowHeights.keys()) allRows.add(r)
  const sortedRows = [...allRows].sort((a, b) => a - b)

  for (const rw of sortedRows) {
    const bounds = rowBounds.get(rw)
    const heightPx = sheet.rowHeights.get(rw)
    parts.push(buildRowRecord(rw, bounds?.colMic ?? 0, bounds?.colMac ?? 0, heightPx))
  }

  // Emit sorted cell records.
  for (const cell of sheet.cells) {
    switch (cell.kind) {
      case 'sst':
        parts.push(buildLabelSstRecord(cell.row, cell.col, cell.ixfe, cell.isst))
        break
      case 'number':
        parts.push(buildNumberRecord(cell.row, cell.col, cell.ixfe, cell.value))
        break
      case 'bool':
        parts.push(buildBoolErrRecord(cell.row, cell.col, cell.ixfe, cell.value ? 1 : 0, 0))
        break
      case 'error':
        parts.push(buildBoolErrRecord(cell.row, cell.col, cell.ixfe, cell.errorCode, 1))
        break
      case 'blank':
        parts.push(buildBlankRecord(cell.row, cell.col, cell.ixfe))
        break
      case 'formula':
        parts.push(buildFormulaRecord(cell.row, cell.col, cell.ixfe, cell.rgce, cell.cached))
        if (cell.cached.kind === 'string') {
          for (const strRec of buildStringRecords(cell.cached.value)) {
            parts.push(strRec)
          }
        }
        break
    }
  }

  parts.push(buildWindow2Record(isActive))

  // Emit MERGECELLS records chunked at max 1027 ranges per record.
  for (let i = 0; i < sheet.merges.length; i += MAX_MERGES_PER_RECORD) {
    const slice = sheet.merges.slice(i, i + MAX_MERGES_PER_RECORD)
    parts.push(buildMergeCellsRecord(slice))
  }

  parts.push(makeRecord(BIFF8_RECORD.EOF, Buffer.alloc(0)))
  return Buffer.concat(parts)
}

function buildDeltaRecord(delta: number): Buffer {
  const payload = Buffer.allocUnsafe(8)
  payload.writeDoubleLE(delta, 0)
  return makeRecord(BIFF8_RECORD.DELTA, payload)
}

function buildColInfoRecord(col: number, widthPx: number): Buffer {
  const payload = Buffer.alloc(12)
  const coldx = Math.min(0xffff, Math.max(1, Math.round((widthPx / 8) * 256)))
  payload.writeUInt16LE(col, 0)
  payload.writeUInt16LE(col, 2)
  payload.writeUInt16LE(coldx, 4)
  payload.writeUInt16LE(DEFAULT_CELL_XF_INDEX, 6)
  payload.writeUInt16LE(0x0002, 8) // fUserSet custom width
  payload.writeUInt16LE(0, 10)
  return makeRecord(BIFF8_RECORD.COLINFO, payload)
}

function buildDimensionsRecord(
  rwMic: number,
  rwMac: number,
  colMic: number,
  colMac: number
): Buffer {
  const payload = Buffer.alloc(14)
  payload.writeUInt32LE(rwMic, 0)
  payload.writeUInt32LE(rwMac, 4)
  payload.writeUInt16LE(colMic, 8)
  payload.writeUInt16LE(colMac, 10)
  payload.writeUInt16LE(0, 12)
  return makeRecord(BIFF8_RECORD.DIMENSIONS, payload)
}

function buildRowRecord(
  rw: number,
  colMic: number,
  colMac: number,
  heightPx: number | undefined
): Buffer {
  const payload = Buffer.alloc(16)
  payload.writeUInt16LE(rw, 0)
  payload.writeUInt16LE(colMic, 2)
  payload.writeUInt16LE(colMac, 4)
  if (heightPx !== undefined) {
    const twips = Math.min(0x7fff, Math.max(20, Math.round(((heightPx * 3) / 4) * 20)))
    payload.writeUInt16LE(twips, 6)
    payload.writeUInt16LE(0x0140, 12) // fUnsynced (0x0040) | always-1 reserved bit (0x0100)
  } else {
    payload.writeUInt16LE(0x00ff, 6)
    payload.writeUInt16LE(0x0100, 12)
  }
  payload.writeUInt16LE(DEFAULT_CELL_XF_INDEX, 14)
  return makeRecord(BIFF8_RECORD.ROW, payload)
}

function buildLabelSstRecord(rw: number, col: number, ixfe: number, isst: number): Buffer {
  const payload = Buffer.allocUnsafe(10)
  payload.writeUInt16LE(rw, 0)
  payload.writeUInt16LE(col, 2)
  payload.writeUInt16LE(ixfe, 4)
  payload.writeUInt32LE(isst, 6)
  return makeRecord(BIFF8_RECORD.LABELSST, payload)
}

function buildNumberRecord(rw: number, col: number, ixfe: number, value: number): Buffer {
  const payload = Buffer.allocUnsafe(14)
  payload.writeUInt16LE(rw, 0)
  payload.writeUInt16LE(col, 2)
  payload.writeUInt16LE(ixfe, 4)
  payload.writeDoubleLE(value, 6)
  return makeRecord(BIFF8_RECORD.NUMBER, payload)
}

function buildBoolErrRecord(
  rw: number,
  col: number,
  ixfe: number,
  bBoolErr: number,
  fError: number
): Buffer {
  const payload = Buffer.allocUnsafe(8)
  payload.writeUInt16LE(rw, 0)
  payload.writeUInt16LE(col, 2)
  payload.writeUInt16LE(ixfe, 4)
  payload.writeUInt8(bBoolErr, 6)
  payload.writeUInt8(fError, 7)
  return makeRecord(BIFF8_RECORD.BOOLERR, payload)
}

function buildBlankRecord(rw: number, col: number, ixfe: number): Buffer {
  const payload = Buffer.allocUnsafe(6)
  payload.writeUInt16LE(rw, 0)
  payload.writeUInt16LE(col, 2)
  payload.writeUInt16LE(ixfe, 4)
  return makeRecord(BIFF8_RECORD.BLANK, payload)
}

function buildFormulaRecord(
  rw: number,
  col: number,
  ixfe: number,
  rgce: Buffer,
  cached: FormulaCachedValue
): Buffer {
  const payload = Buffer.alloc(22 + rgce.length)
  payload.writeUInt16LE(rw, 0)
  payload.writeUInt16LE(col, 2)
  payload.writeUInt16LE(ixfe, 4)

  switch (cached.kind) {
    case 'number':
      payload.writeDoubleLE(cached.value, 6)
      break
    case 'string':
      payload.writeUInt8(0x00, 6)
      payload.writeUInt16LE(0xffff, 12)
      break
    case 'bool':
      payload.writeUInt8(0x01, 6)
      payload.writeUInt8(cached.value ? 1 : 0, 8)
      payload.writeUInt16LE(0xffff, 12)
      break
    case 'error':
      payload.writeUInt8(0x02, 6)
      payload.writeUInt8(cached.errorCode, 8)
      payload.writeUInt16LE(0xffff, 12)
      break
    case 'empty':
      payload.writeUInt8(0x03, 6)
      payload.writeUInt16LE(0xffff, 12)
      break
  }

  payload.writeUInt16LE(0x0000, 14) // grbit
  payload.writeUInt32LE(0, 16) // chn
  payload.writeUInt16LE(rgce.length, 20)
  rgce.copy(payload, 22)
  return makeRecord(BIFF8_RECORD.FORMULA, payload)
}

function buildStringRecords(rawText: string): Buffer[] {
  const text = rawText.length > 0xffff ? rawText.slice(0, 0xffff) : rawText
  const latin1 = isLatin1String(text)
  const bpc = latin1 ? 1 : 2
  const totalPayload = 3 + text.length * bpc

  if (totalPayload <= BIFF8_MAX_RECORD_DATA) {
    return [makeRecord(BIFF8_RECORD.STRING, encodeBiff8UnicodeString(text))]
  }

  // Split long cached formula string across STRING + CONTINUE records with 1-byte compression flag.
  const records: Buffer[] = []
  let charOffset = 0
  let first = true

  while (charOffset < text.length) {
    if (first) {
      const maxChars = Math.floor((BIFF8_MAX_RECORD_DATA - 3) / bpc)
      const take = Math.min(text.length - charOffset, maxChars)
      const payload = Buffer.allocUnsafe(3 + take * bpc)
      payload.writeUInt16LE(text.length, 0)
      payload.writeUInt8(latin1 ? 0x00 : 0x01, 2)
      payload.write(text.slice(charOffset, charOffset + take), 3, latin1 ? 'latin1' : 'utf16le')
      records.push(makeRecord(BIFF8_RECORD.STRING, payload))
      charOffset += take
      first = false
    } else {
      const maxChars = Math.floor((BIFF8_MAX_RECORD_DATA - 1) / bpc)
      const take = Math.min(text.length - charOffset, maxChars)
      const payload = Buffer.allocUnsafe(1 + take * bpc)
      payload.writeUInt8(latin1 ? 0x00 : 0x01, 0)
      payload.write(text.slice(charOffset, charOffset + take), 1, latin1 ? 'latin1' : 'utf16le')
      records.push(makeRecord(BIFF8_RECORD.CONTINUE, payload))
      charOffset += take
    }
  }

  return records
}

function buildWindow2Record(isActive: boolean): Buffer {
  const payload = Buffer.alloc(18)
  const grbit = 0x00b6 | (isActive ? 0x0600 : 0x0000)
  payload.writeUInt16LE(grbit, 0)
  payload.writeUInt16LE(0, 2) // rwTop
  payload.writeUInt16LE(0, 4) // colLeft
  payload.writeUInt32LE(0x00000040, 6) // icvHdr = automatic
  payload.writeUInt16LE(0, 10)
  payload.writeUInt16LE(0, 12)
  payload.writeUInt32LE(0, 14)
  return makeRecord(BIFF8_RECORD.WINDOW2, payload)
}

function buildMergeCellsRecord(merges: readonly SpreadsheetMergeRange[]): Buffer {
  const payload = Buffer.allocUnsafe(2 + merges.length * 8)
  payload.writeUInt16LE(merges.length, 0)
  for (let i = 0; i < merges.length; i += 1) {
    const m = merges[i]!
    const off = 2 + i * 8
    payload.writeUInt16LE(m.startRow, off)
    payload.writeUInt16LE(m.endRow, off + 2)
    payload.writeUInt16LE(m.startCol, off + 4)
    payload.writeUInt16LE(m.endCol, off + 6)
  }
  return makeRecord(BIFF8_RECORD.MERGECELLS, payload)
}

function toFormulaCachedValue(
  value: SpreadsheetCellValue | undefined,
  numFmt: string | undefined
): FormulaCachedValue {
  if (value === undefined || value === null) {
    return { kind: 'empty' }
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return { kind: 'number', value: Object.is(value, -0) ? 0 : value }
  }
  if (typeof value === 'boolean') {
    return { kind: 'bool', value }
  }
  if (typeof value === 'string') {
    const errCode = stringToBiff8Error(value)
    if (errCode !== undefined) {
      return { kind: 'error', errorCode: errCode }
    }
    if (numFmt !== undefined && isDateNumFmt(numFmt) && ISO_DATE_RE.test(value.trim())) {
      const serial = dateToExcelSerial(value, false)
      if (serial !== null) {
        return { kind: 'number', value: serial }
      }
    }
    return { kind: 'string', value }
  }
  return { kind: 'empty' }
}

function sanitizeSheetName(name: string, index: number): string {
  const cleaned = name.replace(/[:\\/?*[\]]/g, '').trim()
  if (cleaned.length === 0) {
    return `Sheet${index + 1}`
  }
  return cleaned.length > 31 ? cleaned.slice(0, 31) : cleaned
}

function createDefaultEmptySheet(): SpreadsheetSheetData {
  return {
    name: 'Sheet1',
    cells: {},
    merges: [],
    colWidths: {},
    rowHeights: {},
    rowCount: 1,
    colCount: 1
  }
}
