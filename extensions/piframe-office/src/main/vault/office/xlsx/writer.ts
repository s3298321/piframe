/**
 * Native zero-dependency OOXML `.xlsx` workbook writer and in-place patcher.
 * Supports creating brand-new valid `.xlsx` archives from scratch AND patching
 * existing `.xlsx` archives in place while preserving untouched ZIP entries,
 * unmodeled styles/borders/fonts, frozen panes, rich text, and workbook metadata.
 */

import {
  CF_ICON_SET_COUNTS,
  MODELED_CF_TYPES
} from '../../../../core/spreadsheet/conditional-formatting'
import { formatSqref } from '../../../../core/spreadsheet/refs'
import { isCrossSheetValidationRule } from '../../../../core/spreadsheet/validation'
import type {
  SpreadsheetAutoFilter,
  SpreadsheetCellBorders,
  SpreadsheetCellData,
  SpreadsheetCellStyle,
  SpreadsheetCfValueObject,
  SpreadsheetChart,
  SpreadsheetColumnFilter,
  SpreadsheetConditionalFormatRule,
  SpreadsheetConditionalFormatRuleType,
  SpreadsheetDataValidationRule,
  SpreadsheetDefinedName,
  SpreadsheetFilterCriterion,
  SpreadsheetMergeRange,
  SpreadsheetSheetData,
  SpreadsheetTable,
  SpreadsheetWorkbookData
} from '../../../../shared/types'
import {
  type XmlElement,
  ZipArchive,
  el,
  getLocalName,
  getText,
  parseXml,
  serializeXml
} from '../ooxml'
import { extractRichTextElement } from './reader'
import { StyleBook, parseThemeColors } from './styles'
import {
  buildChartAnchorElement,
  buildChartXmlElement,
  buildDrawingRootElement,
  extractNonChartDrawingAnchors
} from './charts'
import {
  CT_CHART,
  CT_DRAWING,
  CT_RELS,
  CT_SHARED_STRINGS,
  CT_STYLES,
  CT_WORKBOOK,
  CT_WORKSHEET,
  CT_XML,
  NS_CONTENT_TYPES,
  NS_OFFICE_RELS,
  NS_PACKAGE_RELS,
  NS_SPREADSHEETML,
  NS_X14,
  NS_XM,
  type OoxmlRelationship,
  REL_TYPE_CHART,
  REL_TYPE_DRAWING,
  REL_TYPE_OFFICE_DOCUMENT,
  REL_TYPE_SHARED_STRINGS,
  REL_TYPE_STYLES,
  REL_TYPE_WORKSHEET,
  X14_DATA_VALIDATIONS_EXT_URI,
  createEmptySheetData,
  excelSerialToDate,
  findChildLocal,
  findChildrenLocal,
  formatA1,
  formatDateValue,
  formatRangeA1,
  getAttrLocal,
  hexToArgb,
  isDateNumFmt,
  isExcelErrorString,
  isRelType,
  parseA1,
  parseOoxmlBool,
  parseRelationships,
  pxToExcelColWidth,
  pxToExcelRowHeightPt,
  relsPathForPart,
  resolveOoxmlTarget
} from './types'

const REL_TYPE_TABLE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/table'
const CT_TABLE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml'

// Canonical child order inside <worksheet> per ECMA-376 CT_Worksheet.
const WORKSHEET_CHILD_ORDER: Readonly<Record<string, number>> = {
  sheetPr: 1,
  dimension: 2,
  sheetViews: 3,
  sheetFormatPr: 4,
  cols: 5,
  sheetData: 6,
  sheetCalcPr: 7,
  sheetProtection: 8,
  protectedRanges: 9,
  scenarios: 10,
  autoFilter: 11,
  sortState: 12,
  dataConsolidate: 13,
  customSheetViews: 14,
  mergeCells: 15,
  phoneticPr: 16,
  conditionalFormatting: 17,
  dataValidations: 18,
  hyperlinks: 19,
  printOptions: 20,
  pageMargins: 21,
  pageSetup: 22,
  headerFooter: 23,
  rowBreaks: 24,
  colBreaks: 25,
  customProperties: 26,
  cellWatches: 27,
  ignoredErrors: 28,
  smartTags: 29,
  drawing: 30,
  drawingHF: 31,
  picture: 32,
  oleObjects: 33,
  controls: 34,
  webPublishItems: 35,
  tableParts: 36,
  extLst: 37
}

// Canonical child order inside <workbook> per ECMA-376 CT_Workbook.
const WORKBOOK_CHILD_ORDER: Readonly<Record<string, number>> = {
  fileVersion: 1,
  fileSharing: 2,
  workbookPr: 3,
  workbookProtection: 4,
  bookViews: 5,
  sheets: 6,
  functionGroups: 7,
  externalReferences: 8,
  definedNames: 9,
  calcPr: 10,
  oleSize: 11,
  customWorkbookViews: 12,
  pivotCaches: 13,
  smartTagPr: 14,
  smartTagTypes: 15,
  webPublishing: 16,
  fileRecoveryPr: 17,
  webPublishObjects: 18,
  extLst: 19
}

function cloneElement(node: XmlElement): XmlElement {
  return {
    type: 'element',
    name: node.name,
    attrs: { ...node.attrs },
    children: node.children.map((child) =>
      child.type === 'text' ? { type: 'text', text: child.text } : cloneElement(child)
    )
  }
}

function needsXmlSpacePreserve(value: string): boolean {
  if (value.length === 0) return false
  return (
    /^\s|\s$/.test(value) ||
    value.includes('\n') ||
    value.includes('\r') ||
    value.includes('\t')
  )
}

function makeTextEl(value: string): XmlElement {
  return el('t', needsXmlSpacePreserve(value) ? { 'xml:space': 'preserve' } : null, value)
}

/**
 * Mutable Shared Strings Table (`xl/sharedStrings.xml`) that preserves existing `<si>`
 * elements (including rich text runs) while deduplicating newly added plain strings.
 */
class SstBook {
  private readonly entries: XmlElement[] = []
  private readonly textByIndex: string[] = []
  private readonly plainTextToIndex = new Map<string, number>()
  private totalRefCount = 0

  static createEmpty(): SstBook {
    return new SstBook()
  }

  static fromXml(sstRoot: XmlElement | null): SstBook {
    const book = new SstBook()
    if (sstRoot === null) {
      return book
    }
    for (const si of findChildrenLocal(sstRoot, 'si')) {
      const cloned = cloneElement(si)
      const idx = book.entries.length
      const plain = extractRichTextElement(cloned)
      book.entries.push(cloned)
      book.textByIndex.push(plain)

      // Only reuse an existing entry as a plain string target if it has a single <t> child (no rich text).
      const elementChildren = cloned.children.filter((c) => c.type === 'element')
      if (
        elementChildren.length === 1 &&
        getLocalName(elementChildren[0]!.name) === 't' &&
        !book.plainTextToIndex.has(plain)
      ) {
        book.plainTextToIndex.set(plain, idx)
      }
    }
    return book
  }

  getTextAt(index: number): string | undefined {
    return index >= 0 && index < this.textByIndex.length ? this.textByIndex[index] : undefined
  }

  recordExistingRef(): void {
    this.totalRefCount += 1
  }

  addPlainString(value: string): number {
    this.totalRefCount += 1
    const existing = this.plainTextToIndex.get(value)
    if (existing !== undefined) {
      return existing
    }
    const idx = this.entries.length
    this.entries.push(el('si', null, [makeTextEl(value)]))
    this.textByIndex.push(value)
    this.plainTextToIndex.set(value, idx)
    return idx
  }

  toXml(): XmlElement {
    return el(
      'sst',
      {
        xmlns: NS_SPREADSHEETML,
        count: Math.max(this.totalRefCount, this.entries.length),
        uniqueCount: this.entries.length
      },
      this.entries
    )
  }
}

interface ColSegment {
  min: number
  max: number
  attrs: Record<string, string>
}

function attrsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (const k of keysA) {
    if (a[k] !== b[k]) return false
  }
  return true
}

function splitAndPatchColSegment(
  segments: ColSegment[],
  col1: number,
  updater: (matchedAttrs: Record<string, string> | null) => Record<string, string>
): ColSegment[] {
  const nextSegments: ColSegment[] = []
  let matchedAttrs: Record<string, string> | null = null

  for (const seg of segments) {
    if (col1 < seg.min || col1 > seg.max) {
      nextSegments.push(seg)
      continue
    }
    if (seg.min < col1) {
      nextSegments.push({ min: seg.min, max: col1 - 1, attrs: { ...seg.attrs } })
    }
    matchedAttrs = { ...seg.attrs }
    if (seg.max > col1) {
      nextSegments.push({ min: col1 + 1, max: seg.max, attrs: { ...seg.attrs } })
    }
  }

  nextSegments.push({ min: col1, max: col1, attrs: updater(matchedAttrs) })
  return nextSegments
}

function patchColsElement(
  existingColsEl: XmlElement | undefined,
  colWidths: Record<number, number>,
  hiddenCols?: readonly number[]
): XmlElement | undefined {
  let segments: ColSegment[] = []

  if (existingColsEl !== undefined) {
    for (const colEl of findChildrenLocal(existingColsEl, 'col')) {
      const minRaw = getAttrLocal(colEl, 'min')
      const maxRaw = getAttrLocal(colEl, 'max')
      const min = minRaw !== undefined ? Number.parseInt(minRaw, 10) : Number.NaN
      const max = maxRaw !== undefined ? Number.parseInt(maxRaw, 10) : Number.NaN
      if (Number.isInteger(min) && Number.isInteger(max) && min >= 1 && max >= min) {
        const attrs = { ...colEl.attrs }
        delete attrs.min
        delete attrs.max
        // Authoritatively clear `hidden` on modeled spans (<= 1024); preserve trailing full-sheet spans (> 1024).
        if (max - min + 1 <= 1024) {
          delete attrs.hidden
        }
        if (Object.keys(attrs).length > 0) {
          segments.push({ min, max, attrs })
        }
      }
    }
  }

  // Apply each target column width, splitting any overlapping multi-column <col> span cleanly.
  const targetCols = Object.entries(colWidths)
    .map(([colKey, widthPx]) => ({
      col1: Number.parseInt(colKey, 10) + 1,
      widthPx
    }))
    .filter(
      (item) =>
        Number.isInteger(item.col1) &&
        item.col1 >= 1 &&
        Number.isFinite(item.widthPx) &&
        item.widthPx > 0
    )
    .sort((a, b) => a.col1 - b.col1)

  for (const { col1, widthPx } of targetCols) {
    const excelWidth = String(pxToExcelColWidth(widthPx))
    segments = splitAndPatchColSegment(segments, col1, (matched) => ({
      ...(matched ?? {}),
      width: excelWidth,
      customWidth: '1'
    }))
  }

  // Apply each hidden column (supplying default Excel width when absent so Excel opens cleanly).
  const targetHiddenCols = [...new Set((hiddenCols ?? []).filter((c) => Number.isInteger(c) && c >= 0))]
    .map((c) => c + 1)
    .sort((a, b) => a - b)

  for (const col1 of targetHiddenCols) {
    segments = splitAndPatchColSegment(segments, col1, (matched) => ({
      ...(matched ?? {}),
      ...(matched?.width ? {} : { width: '12.5' }),
      hidden: '1'
    }))
  }

  if (segments.length === 0) {
    return undefined
  }

  segments.sort((a, b) => a.min - b.min || a.max - b.max)

  // Coalesce adjacent segments with identical attributes.
  const coalesced: ColSegment[] = []
  for (const seg of segments) {
    const prev = coalesced[coalesced.length - 1]
    if (prev && prev.max + 1 === seg.min && attrsEqual(prev.attrs, seg.attrs)) {
      prev.max = seg.max
    } else {
      coalesced.push({ min: seg.min, max: seg.max, attrs: { ...seg.attrs } })
    }
  }

  return el(
    'cols',
    null,
    coalesced.map((seg) =>
      el('col', {
        min: seg.min,
        max: seg.max,
        ...seg.attrs
      })
    )
  )
}

interface ExistingCellRecord {
  row0: number
  col0: number
  xfIdx: number
  type: string
  rawV?: string
  hasFormula: boolean
}

function buildCellElement(
  addr: string,
  cellData: SpreadsheetCellData,
  xfIdx: number,
  existing: ExistingCellRecord | undefined,
  styleBook: StyleBook,
  sst: SstBook,
  date1904: boolean
): XmlElement | null {
  const attrs: Record<string, string> = { r: addr }
  if (xfIdx !== 0) {
    attrs.s = String(xfIdx)
  }

  const children: XmlElement[] = []
  const hasFormula = cellData.formula !== undefined && cellData.formula.trim().length > 0

  if (hasFormula) {
    const stripped = cellData.formula!.trim().replace(/^=/, '')
    children.push(el('f', null, stripped))

    const val = cellData.value
    if (val !== undefined && val !== null) {
      if (typeof val === 'number' && Number.isFinite(val)) {
        children.push(el('v', null, String(Object.is(val, -0) ? 0 : val)))
      } else if (typeof val === 'boolean') {
        attrs.t = 'b'
        children.push(el('v', null, val ? '1' : '0'))
      } else if (typeof val === 'string') {
        if (isExcelErrorString(val)) {
          attrs.t = 'e'
        } else {
          attrs.t = 'str'
        }
        children.push(el('v', null, val))
      }
    }

    return el('c', attrs, children)
  }

  const val = cellData.value
  if (val === undefined || val === null) {
    if (xfIdx === 0) {
      return null
    }
    return el('c', attrs)
  }

  if (typeof val === 'string') {
    // Preserve untouched rich-text shared string index if text is unchanged.
    if (
      existing !== undefined &&
      !existing.hasFormula &&
      existing.type === 's' &&
      existing.rawV !== undefined
    ) {
      const oldIdx = Number.parseInt(existing.rawV, 10)
      if (Number.isInteger(oldIdx) && sst.getTextAt(oldIdx) === val) {
        sst.recordExistingRef()
        attrs.t = 's'
        children.push(el('v', null, String(oldIdx)))
        return el('c', attrs, children)
      }
    }

    // Preserve untouched numeric date serial if the formatted ISO date is unchanged.
    if (
      existing !== undefined &&
      !existing.hasFormula &&
      (existing.type === 'n' || existing.type === '') &&
      existing.rawV !== undefined &&
      isDateNumFmt(styleBook.getNumFmt(xfIdx))
    ) {
      const oldNum = Number(existing.rawV)
      if (Number.isFinite(oldNum) && formatDateValue(excelSerialToDate(oldNum, date1904)) === val) {
        children.push(el('v', null, existing.rawV))
        return el('c', attrs, children)
      }
    }

    const sstIdx = sst.addPlainString(val)
    attrs.t = 's'
    children.push(el('v', null, String(sstIdx)))
    return el('c', attrs, children)
  }

  if (typeof val === 'number') {
    if (!Number.isFinite(val)) {
      return xfIdx !== 0 ? el('c', attrs) : null
    }
    children.push(el('v', null, String(Object.is(val, -0) ? 0 : val)))
    return el('c', attrs, children)
  }

  if (typeof val === 'boolean') {
    attrs.t = 'b'
    children.push(el('v', null, val ? '1' : '0'))
    return el('c', attrs, children)
  }

  return xfIdx !== 0 ? el('c', attrs) : null
}

function collectNonMasterMergeAddresses(merges: readonly SpreadsheetMergeRange[]): Set<string> {
  const out = new Set<string>()
  for (const m of merges) {
    for (let r = m.startRow; r <= m.endRow; r += 1) {
      for (let c = m.startCol; c <= m.endCol; c += 1) {
        if (r !== m.startRow || c !== m.startCol) {
          out.add(formatA1(r, c))
        }
      }
    }
  }
  return out
}

function upsertWorksheetChild(
  children: XmlElement[],
  localName: string,
  replacement: XmlElement | undefined
): XmlElement[] {
  const filtered = children.filter((c) => getLocalName(c.name) !== localName)
  if (replacement !== undefined) {
    filtered.push(replacement)
  }
  filtered.sort((a, b) => {
    const aOrd = WORKSHEET_CHILD_ORDER[getLocalName(a.name)] ?? 99
    const bOrd = WORKSHEET_CHILD_ORDER[getLocalName(b.name)] ?? 99
    return aOrd - bOrd
  })
  return filtered
}

function createBlankWorksheetRoot(): XmlElement {
  return el(
    'worksheet',
    {
      xmlns: NS_SPREADSHEETML,
      'xmlns:r': NS_OFFICE_RELS
    },
    [
      el('dimension', { ref: 'A1' }),
      el('sheetViews', null, [el('sheetView', { workbookViewId: 0 })]),
      el('sheetFormatPr', { defaultRowHeight: 15 }),
      el('sheetData')
    ]
  )
}

function patchWorksheetXml(
  existingWsRoot: XmlElement | null,
  sheet: SpreadsheetSheetData,
  isActiveTab: boolean,
  styleBook: StyleBook,
  sst: SstBook,
  date1904: boolean,
  tablePartRelIds?: readonly string[],
  drawingRelId?: string | null
): XmlElement {
  const wsRoot = existingWsRoot !== null ? cloneElement(existingWsRoot) : createBlankWorksheetRoot()
  let wsChildren = wsRoot.children.filter((c): c is XmlElement => c.type === 'element')

  // 1. Update <sheetViews> tabSelected and frozen <pane> (preserving non-frozen split panes untouched).
  let sheetViewsEl = findChildLocal(wsChildren, 'sheetViews')
  if (sheetViewsEl === undefined) {
    sheetViewsEl = el('sheetViews', null, [
      el('sheetView', isActiveTab ? { tabSelected: 1, workbookViewId: 0 } : { workbookViewId: 0 })
    ])
  } else {
    const firstView = findChildLocal(sheetViewsEl, 'sheetView')
    if (firstView !== undefined) {
      if (isActiveTab) {
        firstView.attrs.tabSelected = '1'
      } else {
        delete firstView.attrs.tabSelected
      }
    }
  }
  const firstViewEl = findChildLocal(sheetViewsEl, 'sheetView')
  if (firstViewEl !== undefined) {
    const freezeRows = sheet.freezePane ? Math.max(0, Math.floor(sheet.freezePane.rows)) : 0
    const freezeCols = sheet.freezePane ? Math.max(0, Math.floor(sheet.freezePane.cols)) : 0
    const viewChildren = firstViewEl.children.filter((c): c is XmlElement => c.type === 'element')
    const existingPane = viewChildren.find((c) => getLocalName(c.name) === 'pane')
    const existingPaneState = existingPane ? getAttrLocal(existingPane, 'state') : undefined
    const existingIsFrozen = existingPaneState === 'frozen' || existingPaneState === 'frozenSplit'

    if (freezeRows > 0 || freezeCols > 0) {
      const activePane =
        freezeRows > 0 && freezeCols > 0
          ? 'bottomRight'
          : freezeRows > 0
            ? 'bottomLeft'
            : 'topRight'
      const topLeftCell = formatA1(freezeRows, freezeCols)
      const paneEl = el('pane', {
        ...(freezeCols > 0 ? { xSplit: freezeCols } : {}),
        ...(freezeRows > 0 ? { ySplit: freezeRows } : {}),
        topLeftCell,
        activePane,
        state: 'frozen'
      })
      const selEl = el('selection', {
        pane: activePane,
        activeCell: topLeftCell,
        sqref: topLeftCell
      })
      const remaining = viewChildren.filter((c) => {
        const local = getLocalName(c.name)
        return local !== 'pane' && local !== 'selection'
      })
      firstViewEl.children = [paneEl, selEl, ...remaining]
    } else if (existingIsFrozen) {
      // Unfrozen: remove frozen <pane> and pane-qualified <selection> children.
      firstViewEl.children = viewChildren.filter((c) => {
        const local = getLocalName(c.name)
        if (local === 'pane') return false
        if (local === 'selection' && getAttrLocal(c, 'pane') !== undefined) return false
        return true
      })
    }
  }
  wsChildren = upsertWorksheetChild(wsChildren, 'sheetViews', sheetViewsEl)

  // 2. Patch <cols>.
  const existingColsEl = findChildLocal(wsChildren, 'cols')
  const patchedColsEl = patchColsElement(existingColsEl, sheet.colWidths, sheet.hiddenCols)
  wsChildren = upsertWorksheetChild(wsChildren, 'cols', patchedColsEl)

  // 3. Deduplicate target merges and compute non-master addresses.
  const targetMerges: SpreadsheetMergeRange[] = []
  const seenMergeKeys = new Set<string>()
  for (const m of sheet.merges) {
    const norm: SpreadsheetMergeRange = {
      startRow: Math.min(m.startRow, m.endRow),
      startCol: Math.min(m.startCol, m.endCol),
      endRow: Math.max(m.startRow, m.endRow),
      endCol: Math.max(m.startCol, m.endCol)
    }
    const key = formatRangeA1(norm)
    if (!seenMergeKeys.has(key)) {
      seenMergeKeys.add(key)
      targetMerges.push(norm)
    }
  }
  const targetNonMasterMerges = collectNonMasterMergeAddresses(targetMerges)

  // 4. Index existing <sheetData> rows and cells for in-place patching.
  const existingRowAttrs = new Map<number, Record<string, string>>()
  const existingCells = new Map<string, ExistingCellRecord>()

  const existingSheetData = findChildLocal(wsChildren, 'sheetData')
  if (existingSheetData !== undefined) {
    let prevRowNum = 0
    for (const rowEl of findChildrenLocal(existingSheetData, 'row')) {
      const rAttr = getAttrLocal(rowEl, 'r')
      const parsedR = rAttr !== undefined ? Number.parseInt(rAttr, 10) : Number.NaN
      const rowNum = Number.isInteger(parsedR) && parsedR >= 1 ? parsedR : prevRowNum + 1
      prevRowNum = rowNum

      const preservedAttrs: Record<string, string> = { ...rowEl.attrs }
      delete preservedAttrs.r
      // Remove stale spans hint so Excel recalculates row spans accurately.
      delete preservedAttrs.spans
      existingRowAttrs.set(rowNum, preservedAttrs)

      let prevCol = -1
      for (const cEl of findChildrenLocal(rowEl, 'c')) {
        const refAttr = getAttrLocal(cEl, 'r')
        const parsedCoord = refAttr !== undefined ? parseA1(refAttr) : null
        const row0 = parsedCoord !== null ? parsedCoord.row : rowNum - 1
        const col0 = parsedCoord !== null ? parsedCoord.col : prevCol + 1
        prevCol = col0

        const addr = formatA1(row0, col0)
        const sAttr = getAttrLocal(cEl, 's')
        const xfIdx =
          sAttr !== undefined && /^\d+$/.test(sAttr.trim())
            ? Number.parseInt(sAttr.trim(), 10)
            : 0
        const vEl = findChildLocal(cEl, 'v')
        const fEl = findChildLocal(cEl, 'f')
        existingCells.set(addr, {
          row0,
          col0,
          xfIdx,
          type: getAttrLocal(cEl, 't') ?? 'n',
          rawV: vEl !== undefined ? getText(vEl) : undefined,
          hasFormula: fEl !== undefined
        })
      }
    }
  }

  // 5. Build target cell elements grouped by 1-based row number.
  const cellsByRow = new Map<number, Array<{ col0: number; el: XmlElement }>>()
  const addCellToRow = (row0: number, col0: number, cellEl: XmlElement): void => {
    const rowNum = row0 + 1
    let bucket = cellsByRow.get(rowNum)
    if (bucket === undefined) {
      bucket = []
      cellsByRow.set(rowNum, bucket)
    }
    bucket.push({ col0, el: cellEl })
  }

  let minRow0 = Number.POSITIVE_INFINITY
  let maxRow0 = -1
  let minCol0 = Number.POSITIVE_INFINITY
  let maxCol0 = -1
  const recordBounds = (row0: number, col0: number): void => {
    if (row0 < minRow0) minRow0 = row0
    if (row0 > maxRow0) maxRow0 = row0
    if (col0 < minCol0) minCol0 = col0
    if (col0 > maxCol0) maxCol0 = col0
  }

  const mergeByMasterAddr = new Map<string, SpreadsheetMergeRange>()
  for (const m of targetMerges) {
    mergeByMasterAddr.set(formatA1(m.startRow, m.startCol), m)
  }

  const projectMergeBorderForCoord = (
    masterBorders: SpreadsheetCellBorders | undefined,
    merge: SpreadsheetMergeRange,
    row0: number,
    col0: number
  ): SpreadsheetCellBorders | undefined => {
    if (!masterBorders) return undefined
    const projected: SpreadsheetCellBorders = {}
    if (row0 === merge.startRow && masterBorders.top) projected.top = masterBorders.top
    if (row0 === merge.endRow && masterBorders.bottom) projected.bottom = masterBorders.bottom
    if (col0 === merge.startCol && masterBorders.left) projected.left = masterBorders.left
    if (col0 === merge.endCol && masterBorders.right) projected.right = masterBorders.right
    return Object.keys(projected).length > 0 ? projected : undefined
  }

  const handledAddresses = new Set<string>()
  for (const [rawAddr, cellData] of Object.entries(sheet.cells)) {
    const pos = parseA1(rawAddr)
    if (pos === null) {
      continue
    }
    const addr = formatA1(pos.row, pos.col)
    if (targetNonMasterMerges.has(addr)) {
      continue
    }
    handledAddresses.add(addr)

    const existing = existingCells.get(addr)
    const merge = mergeByMasterAddr.get(addr)
    let effectiveStyle = cellData.style
    if (merge && cellData.style?.borders) {
      const projected = projectMergeBorderForCoord(cellData.style.borders, merge, pos.row, pos.col)
      effectiveStyle = { ...cellData.style }
      if (projected) effectiveStyle.borders = projected
      else delete effectiveStyle.borders
    }
    const nextXfIdx = styleBook.patchStyleIndex(existing?.xfIdx ?? 0, effectiveStyle)
    const built = buildCellElement(addr, cellData, nextXfIdx, existing, styleBook, sst, date1904)
    if (built !== null) {
      addCellToRow(pos.row, pos.col, built)
      recordBounds(pos.row, pos.col)
    }
  }

  // Authoritatively reconcile all non-master merged cells against master fill & perimeter borders
  // so merged boxes render uninterrupted borders in Excel AND clearing borders strips stale XML.
  for (const merge of targetMerges) {
    const masterAddr = formatA1(merge.startRow, merge.startCol)
    const masterStyle = sheet.cells[masterAddr]?.style
    for (let r = merge.startRow; r <= merge.endRow; r++) {
      for (let c = merge.startCol; c <= merge.endCol; c++) {
        if (r === merge.startRow && c === merge.startCol) continue
        const addr = formatA1(r, c)
        handledAddresses.add(addr)
        const existing = existingCells.get(addr)
        const edgeBorders = projectMergeBorderForCoord(masterStyle?.borders, merge, r, c)
        let projectedStyle: SpreadsheetCellStyle | undefined
        if (masterStyle?.fill || edgeBorders) {
          projectedStyle = {}
          if (masterStyle?.fill) projectedStyle.fill = masterStyle.fill
          if (edgeBorders) projectedStyle.borders = edgeBorders
        }
        const nextXfIdx = styleBook.patchStyleIndex(existing?.xfIdx ?? 0, projectedStyle)
        if (nextXfIdx !== 0) {
          addCellToRow(r, c, el('c', { r: addr, s: nextXfIdx }))
          recordBounds(r, c)
        }
      }
    }
  }

  // Reconcile existing cells that were removed.
  for (const [addr, existing] of existingCells.entries()) {
    if (handledAddresses.has(addr)) {
      continue
    }

    // Deleted cell: clear value and modeled styles; drop <c> completely if back to default style 0.
    const clearedXfIdx = styleBook.patchStyleIndex(existing.xfIdx, undefined)
    if (clearedXfIdx !== 0) {
      addCellToRow(existing.row0, existing.col0, el('c', { r: addr, s: clearedXfIdx }))
      recordBounds(existing.row0, existing.col0)
    }
  }

  for (const m of targetMerges) {
    recordBounds(m.startRow, m.startCol)
    recordBounds(m.endRow, m.endCol)
  }

  // Collect all row numbers that have cells, custom row heights, hidden flags, or preserved row metadata.
  const allRowNumbers = new Set<number>()
  for (const rowNum of cellsByRow.keys()) {
    allRowNumbers.add(rowNum)
  }
  const targetHiddenRowNums = new Set<number>()
  if (sheet.hiddenRows !== undefined) {
    for (const row0 of sheet.hiddenRows) {
      if (Number.isInteger(row0) && row0 >= 0) {
        const rowNum = row0 + 1
        targetHiddenRowNums.add(rowNum)
        allRowNumbers.add(rowNum)
      }
    }
  }
  const targetRowHeights = new Map<number, number>()
  for (const [rowKey, heightPx] of Object.entries(sheet.rowHeights)) {
    const row0 = Number.parseInt(rowKey, 10)
    if (Number.isInteger(row0) && row0 >= 0 && Number.isFinite(heightPx) && heightPx > 0) {
      const rowNum = row0 + 1
      targetRowHeights.set(rowNum, pxToExcelRowHeightPt(heightPx))
      allRowNumbers.add(rowNum)
    }
  }
  for (const [rowNum, attrs] of existingRowAttrs.entries()) {
    if (
      attrs.ht !== undefined ||
      attrs.hidden !== undefined ||
      attrs.outlineLevel !== undefined ||
      attrs.s !== undefined
    ) {
      allRowNumbers.add(rowNum)
    }
  }

  const sortedRowNumbers = [...allRowNumbers].sort((a, b) => a - b)
  const rowElements: XmlElement[] = []
  for (const rowNum of sortedRowNumbers) {
    const bucket = cellsByRow.get(rowNum)
    const attrs: Record<string, string> = {
      ...(existingRowAttrs.get(rowNum) ?? {}),
      r: String(rowNum)
    }
    const targetHt = targetRowHeights.get(rowNum)
    if (targetHt !== undefined) {
      attrs.ht = String(targetHt)
      attrs.customHeight = '1'
    }
    if (targetHiddenRowNums.has(rowNum)) {
      attrs.hidden = '1'
    } else if (sheet.hiddenRows !== undefined || sheet.autoFilter !== undefined || existingWsRoot !== null) {
      delete attrs.hidden
    }

    if (bucket !== undefined && bucket.length > 0) {
      bucket.sort((a, b) => a.col0 - b.col0)
      rowElements.push(
        el(
          'row',
          attrs,
          bucket.map((item) => item.el)
        )
      )
    } else if (
      targetHt !== undefined ||
      attrs.ht !== undefined ||
      attrs.hidden !== undefined ||
      attrs.outlineLevel !== undefined ||
      attrs.s !== undefined
    ) {
      rowElements.push(el('row', attrs))
    }
  }

  wsChildren = upsertWorksheetChild(wsChildren, 'sheetData', el('sheetData', null, rowElements))

  // 6. Patch <autoFilter>.
  const autoFilterEl = sheet.autoFilter ? buildAutoFilterElement(sheet.autoFilter) : undefined
  wsChildren = upsertWorksheetChild(wsChildren, 'autoFilter', autoFilterEl)

  // 7. Patch <mergeCells>.
  const mergeCellsEl =
    targetMerges.length > 0
      ? el(
          'mergeCells',
          { count: targetMerges.length },
          targetMerges.map((m) => el('mergeCell', { ref: formatRangeA1(m) }))
        )
      : undefined
  wsChildren = upsertWorksheetChild(wsChildren, 'mergeCells', mergeCellsEl)

  // 7a. Patch <conditionalFormatting> at the <cfRule> level, preserving unmodeled rules with unique priorities.
  wsChildren = patchWorksheetConditionalFormattings(wsChildren, sheet.conditionalFormats, styleBook)

  // 7b. Patch <dataValidations> (standard) and <extLst> x14:dataValidations (cross-sheet).
  const allValidations = (sheet.dataValidations ?? []).filter((r) => r.ranges.length > 0)
  const standardValidations: SpreadsheetDataValidationRule[] = []
  const x14Validations: SpreadsheetDataValidationRule[] = []
  for (const rule of allValidations) {
    if (isCrossSheetValidationRule(rule)) {
      x14Validations.push(rule)
    } else {
      standardValidations.push(rule)
    }
  }
  const dataValidationsEl =
    standardValidations.length > 0 ? buildDataValidationsElement(standardValidations) : undefined
  wsChildren = upsertWorksheetChild(wsChildren, 'dataValidations', dataValidationsEl)
  wsChildren = patchWorksheetX14DataValidations(wsChildren, x14Validations)

  // 7c. Patch <drawing> (canonical order 30, before <tableParts> 36).
  if (drawingRelId !== undefined) {
    const drawingEl = drawingRelId ? el('drawing', { 'r:id': drawingRelId }) : undefined
    wsChildren = upsertWorksheetChild(wsChildren, 'drawing', drawingEl)
  }

  // 7d. Patch <tableParts>.
  const tablePartsEl =
    tablePartRelIds && tablePartRelIds.length > 0
      ? el(
          'tableParts',
          { count: tablePartRelIds.length },
          tablePartRelIds.map((rId) => el('tablePart', { 'r:id': rId }))
        )
      : undefined
  wsChildren = upsertWorksheetChild(wsChildren, 'tableParts', tablePartsEl)

  // 8. Update <dimension ref="..."/>.
  const dimRef =
    maxRow0 >= 0 && maxCol0 >= 0
      ? minRow0 === maxRow0 && minCol0 === maxCol0
        ? formatA1(minRow0, minCol0)
        : `${formatA1(minRow0, minCol0)}:${formatA1(maxRow0, maxCol0)}`
      : 'A1'
  wsChildren = upsertWorksheetChild(wsChildren, 'dimension', el('dimension', { ref: dimRef }))

  wsRoot.children = wsChildren
  if (wsRoot.attrs.xmlns === undefined) {
    wsRoot.attrs.xmlns = NS_SPREADSHEETML
  }
  if (
    ((tablePartRelIds && tablePartRelIds.length > 0) || Boolean(drawingRelId)) &&
    wsRoot.attrs['xmlns:r'] === undefined
  ) {
    wsRoot.attrs['xmlns:r'] = NS_OFFICE_RELS
  }
  return wsRoot
}

function buildTableXmlElement(table: SpreadsheetTable, tableId: number): XmlElement {
  const declaredPrefixes = new Set<string>(['xml'])
  if (table.ooxmlAttrs) {
    for (const k of Object.keys(table.ooxmlAttrs)) {
      if (k.startsWith('xmlns:')) {
        declaredPrefixes.add(k.slice('xmlns:'.length))
      }
    }
  }
  const safeTableAttrs: Record<string, string> = {}
  if (table.ooxmlAttrs) {
    for (const [k, v] of Object.entries(table.ooxmlAttrs)) {
      if (k === 'xmlns') continue
      if (k.startsWith('xmlns:')) {
        safeTableAttrs[k] = v
        continue
      }
      const colonIdx = k.indexOf(':')
      if (colonIdx > 0 && !declaredPrefixes.has(k.slice(0, colonIdx))) {
        continue
      }
      safeTableAttrs[k] = v
    }
  }

  const attrs: Record<string, string | number | undefined> = {
    xmlns: NS_SPREADSHEETML,
    id: tableId,
    name: table.name || table.displayName,
    displayName: table.displayName || table.name,
    ref: formatRangeA1(table.range),
    ...(table.headerRowCount !== 1 ? { headerRowCount: table.headerRowCount } : {}),
    ...(table.totalsRowCount > 0 ? { totalsRowCount: table.totalsRowCount } : {}),
    ...(table.totalsRowShown !== undefined ? { totalsRowShown: table.totalsRowShown ? 1 : 0 } : {}),
    ...safeTableAttrs
  }

  const children: XmlElement[] = []

  // 1. Optional <autoFilter> (when showFilterButton && headerRowCount > 0)
  if (table.showFilterButton && table.headerRowCount > 0) {
    const dataEndRow = table.range.endRow - (table.totalsRowCount > 0 ? 1 : 0)
    const af: SpreadsheetAutoFilter = {
      range: {
        startRow: table.range.startRow,
        startCol: table.range.startCol,
        endRow: Math.max(table.range.startRow, dataEndRow),
        endCol: table.range.endCol
      },
      columns: table.autoFilter?.columns ? { ...table.autoFilter.columns } : {},
      ...(table.autoFilter?.sort ? { sort: { ...table.autoFilter.sort } } : {})
    }
    children.push(buildAutoFilterElement(af))
  }

  // 2. <tableColumns>
  const colEls = table.columns.map((col, idx) => {
    const colDeclared = new Set<string>(declaredPrefixes)
    if (col.ooxmlAttrs) {
      for (const k of Object.keys(col.ooxmlAttrs)) {
        if (k.startsWith('xmlns:')) colDeclared.add(k.slice('xmlns:'.length))
      }
    }
    const safeColAttrs: Record<string, string> = {}
    if (col.ooxmlAttrs) {
      for (const [k, v] of Object.entries(col.ooxmlAttrs)) {
        if (k === 'xmlns') continue
        if (k.startsWith('xmlns:')) {
          safeColAttrs[k] = v
          continue
        }
        const colonIdx = k.indexOf(':')
        if (colonIdx > 0 && !colDeclared.has(k.slice(0, colonIdx))) continue
        safeColAttrs[k] = v
      }
    }
    const colAttrs: Record<string, string | number | undefined> = {
      id: col.id > 0 ? col.id : idx + 1,
      name: col.name,
      ...(col.totalsRowFunction && col.totalsRowFunction !== 'none'
        ? { totalsRowFunction: col.totalsRowFunction }
        : {}),
      ...(col.totalsRowLabel !== undefined && col.totalsRowLabel !== ''
        ? { totalsRowLabel: col.totalsRowLabel }
        : {}),
      ...safeColAttrs
    }
    const colChildren: XmlElement[] = []
    if (col.calculatedColumnFormula && col.calculatedColumnFormula.trim().length > 0) {
      colChildren.push(el('calculatedColumnFormula', null, col.calculatedColumnFormula.replace(/^=/, '')))
    }
    if (col.totalsRowFormula && col.totalsRowFormula.trim().length > 0) {
      colChildren.push(el('totalsRowFormula', null, col.totalsRowFormula.replace(/^=/, '')))
    }
    return el('tableColumn', colAttrs, colChildren)
  })
  children.push(el('tableColumns', { count: colEls.length }, colEls))

  // 3. <tableStyleInfo>
  children.push(
    el('tableStyleInfo', {
      name: table.style.name || 'TableStyleMedium2',
      showFirstColumn: table.style.showFirstColumn ? 1 : 0,
      showLastColumn: table.style.showLastColumn ? 1 : 0,
      showRowStripes: table.style.showRowStripes ? 1 : 0,
      showColumnStripes: table.style.showColumnStripes ? 1 : 0
    })
  )

  return el('table', attrs, children)
}

const VALID_WRITER_CFVO_TYPES = new Set(['min', 'max', 'num', 'percent', 'percentile', 'formula'])
const ISO_DATE_OPERAND_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function isModeledCfRuleElement(ruleEl: XmlElement, styleBook: StyleBook): boolean {
  const rawType = getAttrLocal(ruleEl, 'type') as SpreadsheetConditionalFormatRuleType | undefined
  if (!rawType || !MODELED_CF_TYPES.has(rawType)) return false
  if (rawType === 'colorScale') {
    const csEl = findChildLocal(ruleEl, 'colorScale')
    if (!csEl) return false
    const cfvos = findChildrenLocal(csEl, 'cfvo')
    const colors = findChildrenLocal(csEl, 'color')
    if (cfvos.length < 2 || cfvos.length !== colors.length) return false
    for (let i = 0; i < cfvos.length; i++) {
      const t = getAttrLocal(cfvos[i], 'type')
      if (!t || !VALID_WRITER_CFVO_TYPES.has(t)) return false
      if (!styleBook.resolveColor(colors[i])) return false
    }
    return true
  }
  if (rawType === 'dataBar') {
    return findChildLocal(ruleEl, 'dataBar') !== undefined
  }
  if (rawType === 'iconSet') {
    const isEl = findChildLocal(ruleEl, 'iconSet')
    if (!isEl) return false
    const rawName = getAttrLocal(isEl, 'iconSet')
    const iconName = rawName ?? '3TrafficLights1'
    if (!(iconName in CF_ICON_SET_COUNTS)) return false
  }
  return true
}

function formatCellIsFormulaForOoxml(formula: string | undefined): string {
  const stripped = stripLeadingEquals(formula)
  const m = ISO_DATE_OPERAND_RE.exec(stripped)
  if (m) {
    const year = Number(m[1])
    const month = Number(m[2])
    const day = Number(m[3])
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const check = new Date(Date.UTC(year, month - 1, day))
      if (
        check.getUTCFullYear() === year &&
        check.getUTCMonth() + 1 === month &&
        check.getUTCDate() === day
      ) {
        return `DATE(${year},${month},${day})`
      }
    }
  }
  return stripped
}

function buildCfvoElement(cfvo: SpreadsheetCfValueObject, emitGte = false): XmlElement {
  const attrs: Record<string, string | number | undefined> = { type: cfvo.type }
  if (cfvo.type !== 'min' && cfvo.type !== 'max' && cfvo.value !== undefined) {
    attrs.val = cfvo.value
  }
  if (emitGte && cfvo.gte === false) {
    attrs.gte = 0
  }
  return el('cfvo', attrs)
}

function escapeExcelStringLiteral(raw: string): string {
  return raw.replaceAll('"', '""')
}

function stripLeadingEquals(formula: string | undefined): string {
  if (!formula) return ''
  const trimmed = formula.trim()
  return trimmed.startsWith('=') ? trimmed.slice(1) : trimmed
}

function buildCfRuleElement(
  rule: SpreadsheetConditionalFormatRule,
  priority: number,
  styleBook: StyleBook
): XmlElement {
  const anchorRef = formatA1(rule.ranges[0]?.startRow ?? 0, rule.ranges[0]?.startCol ?? 0)
  const attrs: Record<string, string | number | undefined> = {
    type: rule.type,
    priority
  }
  if (rule.stopIfTrue) {
    attrs.stopIfTrue = 1
  }

  if (rule.type === 'colorScale') {
    const stops = rule.colorScale ?? []
    const cfvoChildren = stops.map((s) => buildCfvoElement(s))
    const colorChildren = stops.map((s) =>
      el('color', { rgb: hexToArgb(s.color) ?? 'FFFFFFFF' })
    )
    return el('cfRule', attrs, [el('colorScale', null, [...cfvoChildren, ...colorChildren])])
  }

  if (rule.type === 'dataBar') {
    const db = rule.dataBar ?? { color: '#2563EB' }
    const dbAttrs: Record<string, string | number | undefined> = {}
    if (db.showValue === false) dbAttrs.showValue = 0
    return el('cfRule', attrs, [
      el('dataBar', dbAttrs, [
        buildCfvoElement(db.min ?? { type: 'min' }),
        buildCfvoElement(db.max ?? { type: 'max' }),
        el('color', { rgb: hexToArgb(db.color) ?? 'FF2563EB' })
      ])
    ])
  }

  if (rule.type === 'iconSet') {
    const cfg = rule.iconSet ?? {
      name: '3TrafficLights1' as const,
      thresholds: [
        { type: 'percent' as const, value: '33' },
        { type: 'percent' as const, value: '67' }
      ]
    }
    const isAttrs: Record<string, string | number | undefined> = {}
    if (cfg.name !== '3TrafficLights1') isAttrs.iconSet = cfg.name
    if (cfg.reverse) isAttrs.reverse = 1
    if (cfg.showValue === false) isAttrs.showValue = 0
    // ECMA-376 <iconSet> always leads with the implicit floor <cfvo type="percent" val="0"/>.
    const cfvos = [
      el('cfvo', { type: 'percent', val: 0 }),
      ...cfg.thresholds.map((t) => buildCfvoElement(t, true))
    ]
    return el('cfRule', attrs, [el('iconSet', isAttrs, cfvos)])
  }

  // Differential-style rule -> attach dxfId
  if (rule.style && Object.keys(rule.style).length > 0) {
    attrs.dxfId = styleBook.ensureDxf(rule.style)
  }

  const children: XmlElement[] = []
  switch (rule.type) {
    case 'cellIs': {
      attrs.operator = rule.operator ?? 'equal'
      const f1 = formatCellIsFormulaForOoxml(rule.formula1)
      if (f1.length > 0) children.push(el('formula', null, f1))
      if (rule.operator === 'between' || rule.operator === 'notBetween') {
        const f2 = formatCellIsFormulaForOoxml(rule.formula2)
        if (f2.length > 0) children.push(el('formula', null, f2))
      }
      break
    }
    case 'containsText': {
      const txt = rule.text ?? ''
      attrs.operator = 'containsText'
      attrs.text = txt
      children.push(
        el('formula', null, `NOT(ISERROR(SEARCH("${escapeExcelStringLiteral(txt)}",${anchorRef})))`)
      )
      break
    }
    case 'notContainsText': {
      const txt = rule.text ?? ''
      attrs.operator = 'notContains'
      attrs.text = txt
      children.push(
        el('formula', null, `ISERROR(SEARCH("${escapeExcelStringLiteral(txt)}",${anchorRef}))`)
      )
      break
    }
    case 'beginsWith': {
      const txt = rule.text ?? ''
      attrs.operator = 'beginsWith'
      attrs.text = txt
      children.push(
        el(
          'formula',
          null,
          `LEFT(${anchorRef},${txt.length})="${escapeExcelStringLiteral(txt)}"`
        )
      )
      break
    }
    case 'endsWith': {
      const txt = rule.text ?? ''
      attrs.operator = 'endsWith'
      attrs.text = txt
      children.push(
        el(
          'formula',
          null,
          `RIGHT(${anchorRef},${txt.length})="${escapeExcelStringLiteral(txt)}"`
        )
      )
      break
    }
    case 'containsBlanks':
      children.push(el('formula', null, `LEN(TRIM(${anchorRef}))=0`))
      break
    case 'notContainsBlanks':
      children.push(el('formula', null, `LEN(TRIM(${anchorRef}))>0`))
      break
    case 'containsErrors':
      children.push(el('formula', null, `ISERROR(${anchorRef})`))
      break
    case 'notContainsErrors':
      children.push(el('formula', null, `NOT(ISERROR(${anchorRef}))`))
      break
    case 'top10':
      attrs.rank = Math.min(1000, Math.max(1, Math.floor(rule.rank ?? 10)))
      if (rule.percent) attrs.percent = 1
      if (rule.bottom) attrs.bottom = 1
      break
    case 'aboveAverage':
      if (rule.above === false) attrs.aboveAverage = 0
      if (rule.equalAverage) attrs.equalAverage = 1
      if (rule.stdDev === 1 || rule.stdDev === 2 || rule.stdDev === 3) {
        attrs.stdDev = rule.stdDev
      }
      break
    case 'expression': {
      const f1 = stripLeadingEquals(rule.formula1)
      if (f1.length > 0) children.push(el('formula', null, f1))
      break
    }
    case 'duplicateValues':
    case 'uniqueValues':
      break
  }

  return el('cfRule', attrs, children)
}

function patchWorksheetConditionalFormattings(
  wsChildren: XmlElement[],
  rules: readonly SpreadsheetConditionalFormatRule[] | undefined,
  styleBook: StyleBook
): XmlElement[] {
  // 1. Preserve unmodeled <cfRule> elements at the child level grouped by their original sqref.
  const preservedBySqref = new Map<string, XmlElement[]>()
  for (const child of wsChildren) {
    if (getLocalName(child.name) !== 'conditionalFormatting') continue
    const sqref = getAttrLocal(child, 'sqref')
    if (!sqref) continue
    for (const ruleEl of findChildrenLocal(child, 'cfRule')) {
      if (!isModeledCfRuleElement(ruleEl, styleBook)) {
        const list = preservedBySqref.get(sqref) ?? []
        list.push(cloneElement(ruleEl))
        preservedBySqref.set(sqref, list)
      }
    }
  }

  // 2. Build modeled rules grouped by canonical sqref with dense priorities 1..N.
  const groupedRules = new Map<string, XmlElement[]>()
  const sortedModeled = (rules ?? [])
    .filter((r) => r.ranges && r.ranges.length > 0)
    .slice()
    .sort((a, b) => a.priority - b.priority)

  let nextPriority = 1
  for (const rule of sortedModeled) {
    const sqref = formatSqref(rule.ranges)
    if (!sqref) continue
    const ruleEl = buildCfRuleElement(rule, nextPriority++, styleBook)
    const bucket = groupedRules.get(sqref) ?? []
    bucket.push(ruleEl)
    groupedRules.set(sqref, bucket)
  }

  // 3. Append preserved unmodeled <cfRule> elements with strictly unique remapped priorities N+1..
  for (const [sqref, unmodeledList] of preservedBySqref.entries()) {
    const bucket = groupedRules.get(sqref) ?? []
    for (const unmodeledEl of unmodeledList) {
      unmodeledEl.attrs.priority = String(nextPriority++)
      bucket.push(unmodeledEl)
    }
    groupedRules.set(sqref, bucket)
  }

  // 4. Replace <conditionalFormatting> blocks and preserve canonical ECMA-376 worksheet child order.
  const filtered = wsChildren.filter((c) => getLocalName(c.name) !== 'conditionalFormatting')
  for (const [sqref, ruleEls] of groupedRules.entries()) {
    if (ruleEls.length > 0) {
      filtered.push(el('conditionalFormatting', { sqref }, ruleEls))
    }
  }
  filtered.sort((a, b) => {
    const aOrd = WORKSHEET_CHILD_ORDER[getLocalName(a.name)] ?? 99
    const bOrd = WORKSHEET_CHILD_ORDER[getLocalName(b.name)] ?? 99
    return aOrd - bOrd
  })
  return filtered
}

function buildDataValidationAttrs(
  rule: SpreadsheetDataValidationRule,
  includeSqref: boolean
): Record<string, string | number | undefined> {
  const attrs: Record<string, string | number | undefined> = {}
  if (rule.type !== 'any') {
    attrs.type = rule.type
  }
  const needsOperator =
    rule.type === 'whole' ||
    rule.type === 'decimal' ||
    rule.type === 'date' ||
    rule.type === 'time' ||
    rule.type === 'textLength'
  if (needsOperator && rule.operator && rule.operator !== 'between') {
    attrs.operator = rule.operator
  }
  if (rule.allowBlank) {
    attrs.allowBlank = 1
  }
  // OOXML showDropDown is inverted: omit when showing dropdown, emit "1" ONLY when hidden.
  if (rule.type === 'list' && rule.showDropDown === false) {
    attrs.showDropDown = 1
  }
  if (rule.showInputMessage) {
    attrs.showInputMessage = 1
  }
  if (rule.showErrorMessage) {
    attrs.showErrorMessage = 1
  }
  if (rule.errorStyle && rule.errorStyle !== 'stop') {
    attrs.errorStyle = rule.errorStyle
  }
  if (rule.promptTitle !== undefined && rule.promptTitle.length > 0) {
    attrs.promptTitle = rule.promptTitle
  }
  if (rule.prompt !== undefined && rule.prompt.length > 0) {
    attrs.prompt = rule.prompt
  }
  if (rule.errorTitle !== undefined && rule.errorTitle.length > 0) {
    attrs.errorTitle = rule.errorTitle
  }
  if (rule.error !== undefined && rule.error.length > 0) {
    attrs.error = rule.error
  }
  if (includeSqref) {
    attrs.sqref = formatSqref(rule.ranges)
  }
  return attrs
}

function buildDataValidationsElement(rules: readonly SpreadsheetDataValidationRule[]): XmlElement {
  const children: XmlElement[] = rules.map((rule) => {
    const dvChildren: XmlElement[] = []
    if (rule.formula1 !== undefined && rule.formula1.length > 0) {
      dvChildren.push(el('formula1', null, rule.formula1))
    }
    if (rule.formula2 !== undefined && rule.formula2.length > 0) {
      dvChildren.push(el('formula2', null, rule.formula2))
    }
    return el('dataValidation', buildDataValidationAttrs(rule, true), dvChildren)
  })
  return el('dataValidations', { count: children.length }, children)
}

function patchWorksheetX14DataValidations(
  wsChildren: XmlElement[],
  x14Rules: readonly SpreadsheetDataValidationRule[]
): XmlElement[] {
  const existingExtLst = wsChildren.find((child) => getLocalName(child.name) === 'extLst')
  const targetUriUpper = X14_DATA_VALIDATIONS_EXT_URI.toUpperCase()
  const preservedExts: XmlElement[] = []

  if (existingExtLst !== undefined) {
    for (const extEl of findChildrenLocal(existingExtLst, 'ext')) {
      const uri = getAttrLocal(extEl, 'uri')?.toUpperCase()
      const hasX14Dv = findChildLocal(extEl, 'dataValidations') !== undefined
      if (uri === targetUriUpper || hasX14Dv) {
        continue
      }
      preservedExts.push(cloneElement(extEl))
    }
  }

  if (x14Rules.length > 0) {
    const dvEls = x14Rules.map((rule) => {
      const dvChildren: XmlElement[] = []
      if (rule.formula1 !== undefined && rule.formula1.length > 0) {
        dvChildren.push(el('x14:formula1', null, [el('xm:f', null, rule.formula1)]))
      }
      if (rule.formula2 !== undefined && rule.formula2.length > 0) {
        dvChildren.push(el('x14:formula2', null, [el('xm:f', null, rule.formula2)]))
      }
      dvChildren.push(el('xm:sqref', null, formatSqref(rule.ranges)))
      return el('x14:dataValidation', buildDataValidationAttrs(rule, false), dvChildren)
    })

    preservedExts.push(
      el(
        'ext',
        { uri: X14_DATA_VALIDATIONS_EXT_URI, 'xmlns:x14': NS_X14 },
        [el('x14:dataValidations', { count: dvEls.length, 'xmlns:xm': NS_XM }, dvEls)]
      )
    )
  }

  const nextExtLst = preservedExts.length > 0 ? el('extLst', null, preservedExts) : undefined
  return upsertWorksheetChild(wsChildren, 'extLst', nextExtLst)
}

function buildCustomFilterElements(criterion: SpreadsheetFilterCriterion): XmlElement[] {
  const val = criterion.value ?? ''
  switch (criterion.op) {
    case 'equals':
      return [el('customFilter', { operator: 'equal', val })]
    case 'notEquals':
      return [el('customFilter', { operator: 'notEqual', val })]
    case 'beginsWith':
      return [el('customFilter', { operator: 'equal', val: `${val}*` })]
    case 'endsWith':
      return [el('customFilter', { operator: 'equal', val: `*${val}` })]
    case 'contains':
      return [el('customFilter', { operator: 'equal', val: `*${val}*` })]
    case 'notContains':
      return [el('customFilter', { operator: 'notEqual', val: `*${val}*` })]
    case 'gt':
      return [el('customFilter', { operator: 'greaterThan', val })]
    case 'gte':
      return [el('customFilter', { operator: 'greaterThanOrEqual', val })]
    case 'lt':
      return [el('customFilter', { operator: 'lessThan', val })]
    case 'lte':
      return [el('customFilter', { operator: 'lessThanOrEqual', val })]
    case 'between':
      return [
        el('customFilter', { operator: 'greaterThanOrEqual', val }),
        el('customFilter', { operator: 'lessThanOrEqual', val: criterion.value2 ?? '' })
      ]
    default:
      return []
  }
}

function buildFilterColumnElement(colId: number, filter: SpreadsheetColumnFilter): XmlElement | null {
  if (filter.kind === 'values') {
    const hasBlank = filter.values.includes('')
    const nonBlank = filter.values.filter((v) => v !== '')
    const attrs: Record<string, string | number | undefined> = hasBlank ? { blank: 1 } : {}
    return el(
      'filterColumn',
      { colId },
      [el('filters', attrs, nonBlank.map((val) => el('filter', { val })))]
    )
  }

  if (filter.kind === 'condition') {
    const { first, second, logic } = filter
    if (!second && (first.op === 'topN' || first.op === 'bottomN')) {
      return el('filterColumn', { colId }, [
        el('top10', {
          top: first.op === 'topN' ? 1 : 0,
          percent: first.value2 === 'percent' ? 1 : 0,
          val: first.value ?? '10'
        })
      ])
    }
    if (!second && (first.op === 'aboveAverage' || first.op === 'belowAverage')) {
      return el('filterColumn', { colId }, [el('dynamicFilter', { type: first.op })])
    }
    const items = [
      ...buildCustomFilterElements(first),
      ...(second ? buildCustomFilterElements(second) : [])
    ]
    if (items.length === 0) return null
    const useAnd = first.op === 'between' || (second !== undefined && logic === 'and')
    return el('filterColumn', { colId }, [
      el('customFilters', useAnd ? { and: 1 } : null, items)
    ])
  }

  // Color filters stay active via row hidden="1" in sheetData; skip custom dxfId reference in OOXML.
  return null
}

function buildAutoFilterElement(autoFilter: SpreadsheetAutoFilter): XmlElement {
  const children: XmlElement[] = []
  const sortedCols = Object.keys(autoFilter.columns)
    .map((k) => Number(k))
    .filter(
      (col) =>
        Number.isInteger(col) &&
        col >= autoFilter.range.startCol &&
        col <= autoFilter.range.endCol
    )
    .sort((a, b) => a - b)

  for (const col of sortedCols) {
    const filter = autoFilter.columns[col]
    if (!filter) continue
    const fcEl = buildFilterColumnElement(col - autoFilter.range.startCol, filter)
    if (fcEl !== null) children.push(fcEl)
  }

  if (
    autoFilter.sort &&
    autoFilter.sort.kind === 'value' &&
    autoFilter.range.endRow > autoFilter.range.startRow
  ) {
    const dataRangeRef = formatRangeA1({
      startRow: autoFilter.range.startRow + 1,
      startCol: autoFilter.range.startCol,
      endRow: autoFilter.range.endRow,
      endCol: autoFilter.range.endCol
    })
    const colRangeRef = formatRangeA1({
      startRow: autoFilter.range.startRow + 1,
      startCol: autoFilter.sort.col,
      endRow: autoFilter.range.endRow,
      endCol: autoFilter.sort.col
    })
    children.push(
      el('sortState', { ref: dataRangeRef }, [
        el('sortCondition', {
          ref: colRangeRef,
          ...(autoFilter.sort.direction === 'desc' ? { descending: 1 } : {})
        })
      ])
    )
  }

  return el('autoFilter', { ref: formatRangeA1(autoFilter.range) }, children)
}

function allocateNextId(usedIds: Set<string>, prefix: string): string {
  let n = 1
  while (usedIds.has(`${prefix}${n}`)) {
    n += 1
  }
  const id = `${prefix}${n}`
  usedIds.add(id)
  return id
}

function allocateNextSheetPath(zip: ZipArchive, reservedPaths: Set<string>, workbookDir: string): string {
  let n = 1
  while (true) {
    const candidate = `${workbookDir}worksheets/sheet${n}.xml`
    if (!reservedPaths.has(candidate) && !zip.has(candidate)) {
      reservedPaths.add(candidate)
      return candidate
    }
    n += 1
  }
}

function toRelativeTarget(workbookDir: string, fullPath: string): string {
  const fromParts = workbookDir
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean)
  const toParts = fullPath
    .replace(/^\/+/g, '')
    .split('/')
    .filter(Boolean)
  let common = 0
  while (
    common < fromParts.length &&
    common < toParts.length &&
    fromParts[common]!.toLowerCase() === toParts[common]!.toLowerCase()
  ) {
    common++
  }
  const ups = fromParts.length - common
  const relSegments = [...Array<string>(ups).fill('..'), ...toParts.slice(common)]
  return relSegments.join('/')
}

function ensureContentTypeOverride(
  ctRoot: XmlElement,
  partPath: string,
  contentType: string
): void {
  const partName = partPath.startsWith('/') ? partPath : `/${partPath}`
  for (const child of findChildrenLocal(ctRoot, 'Override')) {
    const existing = getAttrLocal(child, 'PartName')
    if (existing !== undefined && existing.toLowerCase() === partName.toLowerCase()) {
      child.attrs.ContentType = contentType
      return
    }
  }
  ctRoot.children.push(el('Override', { PartName: partName, ContentType: contentType }))
}

function removeContentTypeOverride(ctRoot: XmlElement, partPath: string): void {
  const partName = (partPath.startsWith('/') ? partPath : `/${partPath}`).toLowerCase()
  ctRoot.children = ctRoot.children.filter((c) => {
    if (c.type !== 'element' || getLocalName(c.name) !== 'Override') {
      return true
    }
    const existing = getAttrLocal(c, 'PartName')
    return existing === undefined || existing.toLowerCase() !== partName
  })
}

function upsertWorkbookChild(
  children: XmlElement[],
  localName: string,
  replacement: XmlElement
): XmlElement[] {
  const filtered = children.filter((c) => getLocalName(c.name) !== localName)
  filtered.push(replacement)
  filtered.sort((a, b) => {
    const aOrd = WORKBOOK_CHILD_ORDER[getLocalName(a.name)] ?? 99
    const bOrd = WORKBOOK_CHILD_ORDER[getLocalName(b.name)] ?? 99
    return aOrd - bOrd
  })
  return filtered
}

function buildDefinedNamesEl(
  definedNames?: readonly SpreadsheetDefinedName[],
  preservedRawEls?: readonly XmlElement[]
): XmlElement | null {
  const children: XmlElement[] = []
  if (definedNames) {
    for (const dn of definedNames) {
      const attrs: Record<string, string | number | undefined> = {
        ...(dn.ooxmlAttrs ?? {}),
        name: dn.name
      }
      if (dn.localSheetId !== undefined) {
        attrs.localSheetId = dn.localSheetId
      }
      if (dn.comment !== undefined && dn.comment.length > 0) {
        attrs.comment = dn.comment
      }
      if (dn.hidden) {
        attrs.hidden = '1'
      }
      children.push(el('definedName', attrs, dn.formula))
    }
  }
  if (preservedRawEls) {
    for (const raw of preservedRawEls) {
      children.push(raw)
    }
  }
  return children.length > 0 ? el('definedNames', null, children) : null
}

function writeFreshXlsxWorkbook(target: SpreadsheetWorkbookData): Buffer {
  const targetSheets =
    target.sheets.length > 0 ? target.sheets : [createEmptySheetData('Sheet1')]
  const activeSheetIndex =
    target.activeSheetIndex !== undefined &&
    target.activeSheetIndex >= 0 &&
    target.activeSheetIndex < targetSheets.length
      ? target.activeSheetIndex
      : 0

  const zip = ZipArchive.create()
  const styleBook = StyleBook.createEmpty()
  const sst = SstBook.createEmpty()

  const sheetEntries: XmlElement[] = []
  const wbRels: XmlElement[] = []
  const ctOverrides: XmlElement[] = [
    el('Override', { PartName: '/xl/workbook.xml', ContentType: CT_WORKBOOK }),
    el('Override', { PartName: '/xl/styles.xml', ContentType: CT_STYLES }),
    el('Override', { PartName: '/xl/sharedStrings.xml', ContentType: CT_SHARED_STRINGS })
  ]

  let nextTableFileNum = 1
  let nextDrawingFileNum = 1
  let nextChartFileNum = 1
  const usedTableIds = new Set<number>()
  const allocTableId = (preferred: number): number => {
    if (Number.isInteger(preferred) && preferred > 0 && !usedTableIds.has(preferred)) {
      usedTableIds.add(preferred)
      return preferred
    }
    let id = 1
    while (usedTableIds.has(id)) id++
    usedTableIds.add(id)
    return id
  }

  for (let i = 0; i < targetSheets.length; i += 1) {
    const sheet = targetSheets[i]!
    const sheetNum = i + 1
    const rId = `rId${sheetNum}`
    const relTarget = `worksheets/sheet${sheetNum}.xml`
    const fullPath = `xl/${relTarget}`

    const wsRelEls: XmlElement[] = []
    let wsRelSeq = 1
    const allocWsRelId = (): string => `rId${wsRelSeq++}`

    // Charts -> drawingN.xml + chartK.xml
    const sheetCharts = (sheet.charts ?? []).filter((c) => !c.unsupportedType)
    let drawingRelId: string | null = null
    if (sheetCharts.length > 0) {
      const drNum = nextDrawingFileNum++
      const drPath = `xl/drawings/drawing${drNum}.xml`
      const drRelEls: XmlElement[] = []
      const anchors: XmlElement[] = []
      for (let cIdx = 0; cIdx < sheetCharts.length; cIdx++) {
        const ch = sheetCharts[cIdx]!
        const chNum = nextChartFileNum++
        const chPath = `xl/charts/chart${chNum}.xml`
        const chRId = `rId${cIdx + 1}`
        const chXml = buildChartXmlElement(target, i, ch)
        zip.set(chPath, serializeXml(chXml, { declaration: true }))
        drRelEls.push(
          el('Relationship', {
            Id: chRId,
            Type: REL_TYPE_CHART,
            Target: `../charts/chart${chNum}.xml`
          })
        )
        ctOverrides.push(el('Override', { PartName: `/${chPath}`, ContentType: CT_CHART }))
        anchors.push(buildChartAnchorElement(ch, chRId, ch.title || `Chart ${chNum}`, cIdx + 2))
      }
      zip.set(drPath, serializeXml(buildDrawingRootElement(anchors), { declaration: true }))
      zip.set(
        relsPathForPart(drPath),
        serializeXml(el('Relationships', { xmlns: NS_PACKAGE_RELS }, drRelEls), { declaration: true })
      )
      ctOverrides.push(el('Override', { PartName: `/${drPath}`, ContentType: CT_DRAWING }))
      drawingRelId = allocWsRelId()
      wsRelEls.push(
        el('Relationship', {
          Id: drawingRelId,
          Type: REL_TYPE_DRAWING,
          Target: `../drawings/drawing${drNum}.xml`
        })
      )
    }

    const sheetTables = sheet.tables ?? []
    const tableRelIds: string[] = []
    if (sheetTables.length > 0) {
      for (let tIdx = 0; tIdx < sheetTables.length; tIdx++) {
        const tbl = sheetTables[tIdx]!
        const tblFileNum = nextTableFileNum++
        const tblPartPath = `xl/tables/table${tblFileNum}.xml`
        const tblRId = allocWsRelId()
        const tblId = allocTableId(tbl.id)
        const tblXml = buildTableXmlElement(tbl, tblId)
        zip.set(tblPartPath, serializeXml(tblXml, { declaration: true }))
        wsRelEls.push(
          el('Relationship', {
            Id: tblRId,
            Type: REL_TYPE_TABLE,
            Target: `../tables/table${tblFileNum}.xml`
          })
        )
        ctOverrides.push(
          el('Override', {
            PartName: `/${tblPartPath}`,
            ContentType: CT_TABLE
          })
        )
        tableRelIds.push(tblRId)
      }
    }

    if (wsRelEls.length > 0) {
      const wsRelsXml = el('Relationships', { xmlns: NS_PACKAGE_RELS }, wsRelEls)
      zip.set(relsPathForPart(fullPath), serializeXml(wsRelsXml, { declaration: true }))
    }

    const wsRoot = patchWorksheetXml(
      null,
      sheet,
      i === activeSheetIndex,
      styleBook,
      sst,
      false,
      tableRelIds,
      drawingRelId
    )
    zip.set(fullPath, serializeXml(wsRoot, { declaration: true }))

    sheetEntries.push(
      el('sheet', {
        name: sheet.name,
        sheetId: sheetNum,
        'r:id': rId
      })
    )
    wbRels.push(
      el('Relationship', {
        Id: rId,
        Type: REL_TYPE_WORKSHEET,
        Target: relTarget
      })
    )
    ctOverrides.push(
      el('Override', {
        PartName: `/${fullPath}`,
        ContentType: CT_WORKSHEET
      })
    )
  }

  const stylesRelId = `rId${targetSheets.length + 1}`
  const sstRelId = `rId${targetSheets.length + 2}`
  wbRels.push(
    el('Relationship', { Id: stylesRelId, Type: REL_TYPE_STYLES, Target: 'styles.xml' }),
    el('Relationship', {
      Id: sstRelId,
      Type: REL_TYPE_SHARED_STRINGS,
      Target: 'sharedStrings.xml'
    })
  )

  const contentTypesXml = el('Types', { xmlns: NS_CONTENT_TYPES }, [
    el('Default', { Extension: 'rels', ContentType: CT_RELS }),
    el('Default', { Extension: 'xml', ContentType: CT_XML }),
    ...ctOverrides
  ])

  const rootRelsXml = el('Relationships', { xmlns: NS_PACKAGE_RELS }, [
    el('Relationship', {
      Id: 'rId1',
      Type: REL_TYPE_OFFICE_DOCUMENT,
      Target: 'xl/workbook.xml'
    })
  ])

  const definedNamesEl = buildDefinedNamesEl(target.definedNames)
  const workbookChildren: XmlElement[] = [
    el('bookViews', null, [el('workbookView', { activeTab: activeSheetIndex })]),
    el('sheets', null, sheetEntries)
  ]
  if (definedNamesEl !== null) {
    workbookChildren.push(definedNamesEl)
  }

  const workbookXml = el(
    'workbook',
    {
      xmlns: NS_SPREADSHEETML,
      'xmlns:r': NS_OFFICE_RELS
    },
    workbookChildren
  )

  const wbRelsXml = el('Relationships', { xmlns: NS_PACKAGE_RELS }, wbRels)

  zip.set('[Content_Types].xml', serializeXml(contentTypesXml, { declaration: true }))
  zip.set('_rels/.rels', serializeXml(rootRelsXml, { declaration: true }))
  zip.set('xl/workbook.xml', serializeXml(workbookXml, { declaration: true }))
  zip.set('xl/_rels/workbook.xml.rels', serializeXml(wbRelsXml, { declaration: true }))
  zip.set('xl/styles.xml', serializeXml(styleBook.toXml(), { declaration: true }))
  zip.set('xl/sharedStrings.xml', serializeXml(sst.toXml(), { declaration: true }))

  return zip.toBuffer()
}

function patchExistingXlsxWorkbook(
  target: SpreadsheetWorkbookData,
  existingBytes: Buffer
): Buffer {
  const zip = ZipArchive.fromBuffer(existingBytes)
  const sourceZip = ZipArchive.fromBuffer(existingBytes)

  // Locate workbook path via _rels/.rels.
  let workbookPath = 'xl/workbook.xml'
  const rootRelsText = zip.readText('_rels/.rels')
  if (rootRelsText !== null && rootRelsText.trim().length > 0) {
    const rootRels = parseXml(rootRelsText)
    for (const rel of parseRelationships(rootRels)) {
      if (isRelType(rel.type, 'officeDocument')) {
        workbookPath = resolveOoxmlTarget('', rel.target)
        break
      }
    }
  }

  const wbXmlText = zip.readText(workbookPath)
  if (wbXmlText === null || wbXmlText.trim().length === 0) {
    return writeFreshXlsxWorkbook(target)
  }

  const lastSlash = workbookPath.lastIndexOf('/')
  const workbookDir = lastSlash === -1 ? '' : workbookPath.slice(0, lastSlash + 1)
  const wbRelsPath = relsPathForPart(workbookPath)

  const wbRoot = parseXml(wbXmlText)
  const wbRelsText = zip.readText(wbRelsPath)
  const wbRelsRoot =
    wbRelsText !== null && wbRelsText.trim().length > 0
      ? parseXml(wbRelsText)
      : el('Relationships', { xmlns: NS_PACKAGE_RELS })

  const ctText = zip.readText('[Content_Types].xml')
  const ctRoot =
    ctText !== null && ctText.trim().length > 0
      ? parseXml(ctText)
      : el('Types', { xmlns: NS_CONTENT_TYPES }, [
          el('Default', { Extension: 'rels', ContentType: CT_RELS }),
          el('Default', { Extension: 'xml', ContentType: CT_XML }),
          el('Override', { PartName: `/${workbookPath}`, ContentType: CT_WORKBOOK })
        ])

  const workbookPr = findChildLocal(wbRoot, 'workbookPr')
  const date1904 = parseOoxmlBool(getAttrLocal(workbookPr, 'date1904'), false)

  // Parse workbook relationships and clean up stale calcChain.
  const relsList = parseRelationships(wbRelsRoot)
  const relsById = new Map<string, OoxmlRelationship>()
  const usedRelIds = new Set<string>()

  let stylesPath: string | undefined
  let sharedStringsPath: string | undefined
  let themePath: string | undefined
  const calcChainRelIds = new Set<string>()
  const calcChainPaths: string[] = []

  for (const rel of relsList) {
    usedRelIds.add(rel.id)
    if (isRelType(rel.type, 'calcChain')) {
      calcChainRelIds.add(rel.id)
      calcChainPaths.push(resolveOoxmlTarget(workbookPath, rel.target))
      continue
    }
    relsById.set(rel.id, rel)
    if (isRelType(rel.type, 'styles')) {
      stylesPath = resolveOoxmlTarget(workbookPath, rel.target)
    } else if (isRelType(rel.type, 'sharedStrings')) {
      sharedStringsPath = resolveOoxmlTarget(workbookPath, rel.target)
    } else if (isRelType(rel.type, 'theme')) {
      themePath = resolveOoxmlTarget(workbookPath, rel.target)
    }
  }

  // Delete stale calcChain part & references so Excel cleanly rebuilds calculation order.
  if (calcChainRelIds.size > 0 || zip.has(`${workbookDir}calcChain.xml`)) {
    calcChainPaths.push(`${workbookDir}calcChain.xml`)
    for (const ccPath of calcChainPaths) {
      zip.delete(ccPath)
      removeContentTypeOverride(ctRoot, ccPath)
    }
    wbRelsRoot.children = wbRelsRoot.children.filter((c) => {
      if (c.type !== 'element' || getLocalName(c.name) !== 'Relationship') return true
      const id = getAttrLocal(c, 'Id')
      return id === undefined || !calcChainRelIds.has(id)
    })
  }

  // Load theme, styles, and shared strings.
  const themeText =
    themePath !== undefined ? zip.readText(themePath) : zip.readText(`${workbookDir}theme/theme1.xml`)
  const themeColors = parseThemeColors(
    themeText !== null && themeText.trim().length > 0 ? parseXml(themeText) : null
  )

  const resolvedStylesPath = stylesPath ?? `${workbookDir}styles.xml`
  const stylesText = zip.readText(resolvedStylesPath)
  const styleBook = StyleBook.fromXml(
    stylesText !== null && stylesText.trim().length > 0 ? parseXml(stylesText) : null,
    themeColors
  )
  if (stylesPath === undefined) {
    const newId = allocateNextId(usedRelIds, 'rId')
    wbRelsRoot.children.push(
      el('Relationship', {
        Id: newId,
        Type: REL_TYPE_STYLES,
        Target: toRelativeTarget(workbookDir, resolvedStylesPath)
      })
    )
    ensureContentTypeOverride(ctRoot, resolvedStylesPath, CT_STYLES)
  }

  const resolvedSstPath = sharedStringsPath ?? `${workbookDir}sharedStrings.xml`
  const sstText = zip.readText(resolvedSstPath)
  const sst = SstBook.fromXml(
    sstText !== null && sstText.trim().length > 0 ? parseXml(sstText) : null
  )
  if (sharedStringsPath === undefined) {
    const newId = allocateNextId(usedRelIds, 'rId')
    wbRelsRoot.children.push(
      el('Relationship', {
        Id: newId,
        Type: REL_TYPE_SHARED_STRINGS,
        Target: toRelativeTarget(workbookDir, resolvedSstPath)
      })
    )
    ensureContentTypeOverride(ctRoot, resolvedSstPath, CT_SHARED_STRINGS)
  }

  // Reconcile existing worksheets with targetSheets.
  const targetSheets =
    target.sheets.length > 0 ? target.sheets : [createEmptySheetData('Sheet1')]
  const activeSheetIndex =
    target.activeSheetIndex !== undefined &&
    target.activeSheetIndex >= 0 &&
    target.activeSheetIndex < targetSheets.length
      ? target.activeSheetIndex
      : 0

  interface ExistingSheetInfo {
    el: XmlElement
    name: string
    sheetId: number
    rId: string
    partPath: string
    isWorksheet: boolean
  }

  const sheetsContainer = findChildLocal(wbRoot, 'sheets')
  const rawExistingSheets = findChildrenLocal(sheetsContainer, 'sheet')
  const existingWorksheets: ExistingSheetInfo[] = []
  const preservedNonWorksheets: Array<{ origIdx: number; el: XmlElement }> = []
  let maxSheetId = 0

  for (let i = 0; i < rawExistingSheets.length; i += 1) {
    const sEl = rawExistingSheets[i]!
    const name = getAttrLocal(sEl, 'name') ?? `Sheet${i + 1}`
    const sheetIdRaw = getAttrLocal(sEl, 'sheetId')
    const sheetId = sheetIdRaw !== undefined ? Number.parseInt(sheetIdRaw, 10) : i + 1
    if (Number.isInteger(sheetId) && sheetId > maxSheetId) {
      maxSheetId = sheetId
    }
    const rId = getAttrLocal(sEl, 'id') ?? ''
    const rel = relsById.get(rId)
    if (rel !== undefined && !isRelType(rel.type, 'worksheet')) {
      preservedNonWorksheets.push({ origIdx: i, el: cloneElement(sEl) })
      continue
    }
    const partPath =
      rel !== undefined
        ? resolveOoxmlTarget(workbookPath, rel.target)
        : `${workbookDir}worksheets/sheet${i + 1}.xml`
    existingWorksheets.push({
      el: cloneElement(sEl),
      name,
      sheetId: Number.isInteger(sheetId) ? sheetId : i + 1,
      rId,
      partPath,
      isWorksheet: true
    })
  }

  const usedExistingIndices = new Set<number>()
  const matchedByTargetIdx = new Map<number, ExistingSheetInfo>()

  // Pass 1: exact sheet name match.
  for (let i = 0; i < targetSheets.length; i += 1) {
    const tSheet = targetSheets[i]!
    const foundIdx = existingWorksheets.findIndex(
      (ex, idx) => ex.name === tSheet.name && !usedExistingIndices.has(idx)
    )
    if (foundIdx !== -1) {
      usedExistingIndices.add(foundIdx)
      matchedByTargetIdx.set(i, existingWorksheets[foundIdx]!)
    }
  }

  // Pass 2: positional index match for renamed sheets.
  for (let i = 0; i < targetSheets.length; i += 1) {
    if (matchedByTargetIdx.has(i)) continue
    if (i < existingWorksheets.length && !usedExistingIndices.has(i)) {
      usedExistingIndices.add(i)
      matchedByTargetIdx.set(i, existingWorksheets[i]!)
    }
  }

  // Snapshot original [Content_Types].xml Overrides so companion chart parts preserve exact content types.
  const sourceContentTypes = new Map<string, string>()
  for (const ov of findChildrenLocal(ctRoot, 'Override')) {
    const pn = getAttrLocal(ov, 'PartName')
    const ct = getAttrLocal(ov, 'ContentType')
    if (pn && ct) sourceContentTypes.set(pn.toLowerCase(), ct)
  }

  // Remove deleted worksheets from archive, rels, and content types (recording any referenced table/drawing/chart parts first).
  const candidateOrphanTablePaths = new Set<string>(
    zip.list().filter((p) => /^xl\/tables\/table\d+\.xml$/i.test(p))
  )
  const candidateOrphanChartAndDrawingPaths = new Set<string>()

  const collectChartAndCompanionsForPrune = (chartPartPath: string): void => {
    candidateOrphanChartAndDrawingPaths.add(chartPartPath)
    const chRelsPath = relsPathForPart(chartPartPath)
    const chRelsText = sourceZip.readText(chRelsPath)
    if (chRelsText && chRelsText.trim().length > 0) {
      candidateOrphanChartAndDrawingPaths.add(chRelsPath)
      const chRelsRoot = parseXml(chRelsText)
      for (const relEl of findChildrenLocal(chRelsRoot, 'Relationship')) {
        if (getAttrLocal(relEl, 'TargetMode')?.toLowerCase() === 'external') continue
        const tgt = getAttrLocal(relEl, 'Target')
        if (!tgt) continue
        const resolved = resolveOoxmlTarget(chartPartPath, tgt)
        if (/^xl\/charts\//i.test(resolved)) {
          candidateOrphanChartAndDrawingPaths.add(resolved)
        }
      }
    }
  }

  const collectDrawingAndChartsForPrune = (drawingPartPath: string): void => {
    candidateOrphanChartAndDrawingPaths.add(drawingPartPath)
    const drRelsPath = relsPathForPart(drawingPartPath)
    const drRelsText = sourceZip.readText(drRelsPath)
    if (drRelsText && drRelsText.trim().length > 0) {
      candidateOrphanChartAndDrawingPaths.add(drRelsPath)
      const drRelsRoot = parseXml(drRelsText)
      for (const relEl of findChildrenLocal(drRelsRoot, 'Relationship')) {
        if (getAttrLocal(relEl, 'TargetMode')?.toLowerCase() === 'external') continue
        const type = getAttrLocal(relEl, 'Type') ?? ''
        const tgt = getAttrLocal(relEl, 'Target')
        if (!tgt) continue
        if (isRelType(type, 'chart') || type.toLowerCase().endsWith('/chartex')) {
          collectChartAndCompanionsForPrune(resolveOoxmlTarget(drawingPartPath, tgt))
        }
      }
    }
  }

  const collectRemovedTableRels = (wsPartPath: string, relsRoot: XmlElement | null): void => {
    if (!relsRoot) return
    for (const relEl of findChildrenLocal(relsRoot, 'Relationship')) {
      const type = getAttrLocal(relEl, 'Type') ?? ''
      const target = getAttrLocal(relEl, 'Target')
      if (!target) continue
      if (isRelType(type, 'table')) {
        candidateOrphanTablePaths.add(resolveOoxmlTarget(wsPartPath, target))
      }
    }
  }

  const deletedRelIds = new Set<string>()
  for (let idx = 0; idx < existingWorksheets.length; idx += 1) {
    if (usedExistingIndices.has(idx)) continue
    const removed = existingWorksheets[idx]!
    if (removed.rId.length > 0) {
      deletedRelIds.add(removed.rId)
    }
    const removedRelsPath = relsPathForPart(removed.partPath)
    const removedRelsText = zip.readText(removedRelsPath)
    if (removedRelsText && removedRelsText.trim().length > 0) {
      const removedRelsRoot = parseXml(removedRelsText)
      collectRemovedTableRels(removed.partPath, removedRelsRoot)
      for (const relEl of findChildrenLocal(removedRelsRoot, 'Relationship')) {
        const type = getAttrLocal(relEl, 'Type') ?? ''
        const tgt = getAttrLocal(relEl, 'Target')
        if (tgt && isRelType(type, 'drawing')) {
          collectDrawingAndChartsForPrune(resolveOoxmlTarget(removed.partPath, tgt))
        }
      }
    }
    zip.delete(removed.partPath)
    zip.delete(removedRelsPath)
    removeContentTypeOverride(ctRoot, removed.partPath)
  }

  if (deletedRelIds.size > 0) {
    wbRelsRoot.children = wbRelsRoot.children.filter((c) => {
      if (c.type !== 'element' || getLocalName(c.name) !== 'Relationship') return true
      const id = getAttrLocal(c, 'Id')
      return id === undefined || !deletedRelIds.has(id)
    })
  }

  const reservedPaths = new Set<string>(
    [...matchedByTargetIdx.values()].map((info) => info.partPath)
  )

  // Reserve drawing/chart/companion paths owned by preserved non-worksheets (e.g. chartsheets)
  // so worksheet patching never overwrites or prunes them.
  const reservedChartAndDrawingPaths = new Set<string>()
  const reserveChartAndCompanions = (chartPartPath: string): void => {
    reservedChartAndDrawingPaths.add(chartPartPath.toLowerCase())
    const chRelsPath = relsPathForPart(chartPartPath)
    const chRelsText = sourceZip.readText(chRelsPath)
    if (chRelsText && chRelsText.trim().length > 0) {
      reservedChartAndDrawingPaths.add(chRelsPath.toLowerCase())
      const chRelsRoot = parseXml(chRelsText)
      for (const relEl of findChildrenLocal(chRelsRoot, 'Relationship')) {
        if (getAttrLocal(relEl, 'TargetMode')?.toLowerCase() === 'external') continue
        const tgt = getAttrLocal(relEl, 'Target')
        if (!tgt) continue
        const resolved = resolveOoxmlTarget(chartPartPath, tgt)
        if (/^xl\/charts\//i.test(resolved)) {
          reservedChartAndDrawingPaths.add(resolved.toLowerCase())
        }
      }
    }
  }
  const reserveDrawingAndCharts = (drawingPartPath: string): void => {
    reservedChartAndDrawingPaths.add(drawingPartPath.toLowerCase())
    const drRelsPath = relsPathForPart(drawingPartPath)
    const drRelsText = sourceZip.readText(drRelsPath)
    if (drRelsText && drRelsText.trim().length > 0) {
      reservedChartAndDrawingPaths.add(drRelsPath.toLowerCase())
      const drRelsRoot = parseXml(drRelsText)
      for (const relEl of findChildrenLocal(drRelsRoot, 'Relationship')) {
        if (getAttrLocal(relEl, 'TargetMode')?.toLowerCase() === 'external') continue
        const type = getAttrLocal(relEl, 'Type') ?? ''
        const tgt = getAttrLocal(relEl, 'Target')
        if (!tgt) continue
        if (isRelType(type, 'chart') || type.toLowerCase().endsWith('/chartex')) {
          reserveChartAndCompanions(resolveOoxmlTarget(drawingPartPath, tgt))
        }
      }
    }
  }
  for (const nonWs of preservedNonWorksheets) {
    const rId = getAttrLocal(nonWs.el, 'id') ?? ''
    const rel = relsById.get(rId)
    if (!rel) continue
    const nonWsPath = resolveOoxmlTarget(workbookPath, rel.target)
    const nonWsRelsText = sourceZip.readText(relsPathForPart(nonWsPath))
    if (!nonWsRelsText || nonWsRelsText.trim().length === 0) continue
    const nonWsRelsRoot = parseXml(nonWsRelsText)
    for (const relEl of findChildrenLocal(nonWsRelsRoot, 'Relationship')) {
      if (getAttrLocal(relEl, 'TargetMode')?.toLowerCase() === 'external') continue
      const type = getAttrLocal(relEl, 'Type') ?? ''
      const tgt = getAttrLocal(relEl, 'Target')
      if (!tgt) continue
      const resolved = resolveOoxmlTarget(nonWsPath, tgt)
      if (isRelType(type, 'drawing')) {
        reserveDrawingAndCharts(resolved)
      } else if (isRelType(type, 'chart') || type.toLowerCase().endsWith('/chartex')) {
        reserveChartAndCompanions(resolved)
      }
    }
  }

  const writtenTablePaths = new Set<string>()
  const writtenChartAndDrawingPaths = new Set<string>()
  let nextPatchTableNum = 1
  let nextPatchDrawingNum = 1
  let nextPatchChartNum = 1
  const usedPatchTableIds = new Set<number>()
  const allocPatchTableId = (preferred: number): number => {
    if (Number.isInteger(preferred) && preferred > 0 && !usedPatchTableIds.has(preferred)) {
      usedPatchTableIds.add(preferred)
      return preferred
    }
    let id = 1
    while (usedPatchTableIds.has(id)) id++
    usedPatchTableIds.add(id)
    return id
  }

  const syncWorksheetTablesAndDrawings = (
    wsPartPath: string,
    sheetIndex: number,
    tables: readonly SpreadsheetTable[] | undefined,
    charts: readonly SpreadsheetChart[] | undefined
  ): { tableRelIds: string[]; drawingRelId: string | null } => {
    const wsRelsPath = relsPathForPart(wsPartPath)
    const wsDir = wsPartPath.includes('/') ? wsPartPath.slice(0, wsPartPath.lastIndexOf('/')) : ''
    const existingRelsText = zip.readText(wsRelsPath)
    const existingRelsRoot =
      existingRelsText !== null && existingRelsText.trim().length > 0
        ? parseXml(existingRelsText)
        : null

    const preservedRelEls: XmlElement[] = []
    const usedWsRelIds = new Set<string>()
    let existingDrawingPath: string | null = null
    if (existingRelsRoot) {
      collectRemovedTableRels(wsPartPath, existingRelsRoot)
      for (const relEl of findChildrenLocal(existingRelsRoot, 'Relationship')) {
        const type = getAttrLocal(relEl, 'Type') ?? ''
        if (isRelType(type, 'table')) continue
        if (isRelType(type, 'drawing')) {
          const tgt = getAttrLocal(relEl, 'Target')
          if (tgt) {
            const resolvedDr = resolveOoxmlTarget(wsPartPath, tgt)
            if (existingDrawingPath === null) existingDrawingPath = resolvedDr
            collectDrawingAndChartsForPrune(resolvedDr)
          }
          continue
        }
        preservedRelEls.push(cloneElement(relEl))
        const id = getAttrLocal(relEl, 'Id')
        if (id) usedWsRelIds.add(id)
      }
    }

    // 1. Sync tables
    const tableRelIds: string[] = []
    for (const tbl of tables ?? []) {
      const tblNum = nextPatchTableNum++
      const tblPartPath = `xl/tables/table${tblNum}.xml`
      writtenTablePaths.add(tblPartPath.toLowerCase())
      const tblId = allocPatchTableId(tbl.id)
      const tblXml = buildTableXmlElement(tbl, tblId)
      zip.set(tblPartPath, serializeXml(tblXml, { declaration: true }))
      ensureContentTypeOverride(ctRoot, tblPartPath, CT_TABLE)

      const relId = allocateNextId(usedWsRelIds, 'rId')
      preservedRelEls.push(
        el('Relationship', {
          Id: relId,
          Type: REL_TYPE_TABLE,
          Target: toRelativeTarget(wsDir, tblPartPath)
        })
      )
      tableRelIds.push(relId)
    }

    // 2. Sync drawings & charts (preserving non-chart anchors like <xdr:pic>/<xdr:sp> and unmodified/unsupported charts!)
    let preservedAnchors: XmlElement[] = []
    const preservedDrRelEls: XmlElement[] = []
    const usedDrRelIds = new Set<string>()
    if (existingDrawingPath) {
      const existingDrText = sourceZip.readText(existingDrawingPath)
      const existingDrRoot =
        existingDrText && existingDrText.trim().length > 0 ? parseXml(existingDrText) : null
      const existingDrRelsText = sourceZip.readText(relsPathForPart(existingDrawingPath))
      const existingDrRelsRoot =
        existingDrRelsText && existingDrRelsText.trim().length > 0
          ? parseXml(existingDrRelsText)
          : null
      if (existingDrRoot) {
        const extracted = extractNonChartDrawingAnchors(existingDrRoot, existingDrRelsRoot)
        preservedAnchors = extracted.anchorEls
        if (existingDrRelsRoot) {
          for (const relEl of findChildrenLocal(existingDrRelsRoot, 'Relationship')) {
            const id = getAttrLocal(relEl, 'Id')
            if (id && extracted.keptRelIds.has(id)) {
              preservedDrRelEls.push(cloneElement(relEl))
              usedDrRelIds.add(id)
            }
          }
        }
      }
    }

    const chartAnchors: XmlElement[] = []
    while (
      reservedChartAndDrawingPaths.has(`xl/drawings/drawing${nextPatchDrawingNum}.xml`) ||
      writtenChartAndDrawingPaths.has(`xl/drawings/drawing${nextPatchDrawingNum}.xml`)
    ) {
      nextPatchDrawingNum++
    }
    const targetDrPath = `xl/drawings/drawing${nextPatchDrawingNum}.xml`
    const targetDrDir = 'xl/drawings'
    let shapeSeq = 100

    for (const ch of charts ?? []) {
      const canCopyRaw =
        ch.ooxmlSourcePath !== undefined &&
        ch.ooxmlModified !== true &&
        sourceZip.has(ch.ooxmlSourcePath)
      if (!canCopyRaw && ch.unsupportedType) {
        // Unsupported chart with no source archive bytes cannot be freshly synthesized
        continue
      }

      while (
        reservedChartAndDrawingPaths.has(`xl/charts/chart${nextPatchChartNum}.xml`) ||
        writtenChartAndDrawingPaths.has(`xl/charts/chart${nextPatchChartNum}.xml`)
      ) {
        nextPatchChartNum++
      }
      const chNum = nextPatchChartNum++
      const chPath = `xl/charts/chart${chNum}.xml`
      writtenChartAndDrawingPaths.add(chPath.toLowerCase())

      if (canCopyRaw && ch.ooxmlSourcePath) {
        const rawBytes = sourceZip.readBuffer(ch.ooxmlSourcePath)!
        zip.set(chPath, rawBytes)
        const srcCt = sourceContentTypes.get(`/${ch.ooxmlSourcePath}`.toLowerCase()) ?? CT_CHART
        ensureContentTypeOverride(ctRoot, chPath, srcCt)

        // Copy companion xl/charts/_rels/<chart>.rels + referenced style*.xml / colors*.xml parts
        const srcChRelsPath = relsPathForPart(ch.ooxmlSourcePath)
        const srcChRelsText = sourceZip.readText(srcChRelsPath)
        if (srcChRelsText && srcChRelsText.trim().length > 0) {
          const srcChRelsRoot = parseXml(srcChRelsText)
          const nextChRelEls: XmlElement[] = []
          for (const relEl of findChildrenLocal(srcChRelsRoot, 'Relationship')) {
            const id = getAttrLocal(relEl, 'Id') ?? ''
            const type = getAttrLocal(relEl, 'Type') ?? ''
            const tgt = getAttrLocal(relEl, 'Target') ?? ''
            if (!id || !tgt) continue
            if (getAttrLocal(relEl, 'TargetMode')?.toLowerCase() === 'external') {
              nextChRelEls.push(cloneElement(relEl))
              continue
            }
            const resolvedComp = resolveOoxmlTarget(ch.ooxmlSourcePath, tgt)
            if (!/^xl\/charts\//i.test(resolvedComp)) {
              // Shared non-chart part (e.g. ../theme/theme1.xml, ../media/image1.png): preserve reference in place.
              nextChRelEls.push(
                el('Relationship', {
                  Id: id,
                  Type: type,
                  Target: toRelativeTarget('xl/charts', resolvedComp)
                })
              )
              continue
            }
            const compBytes = sourceZip.readBuffer(resolvedComp)
            if (!compBytes) continue
            let destComp = resolvedComp
            if (
              writtenChartAndDrawingPaths.has(destComp.toLowerCase()) ||
              reservedChartAndDrawingPaths.has(destComp.toLowerCase())
            ) {
              const dot = resolvedComp.lastIndexOf('.')
              destComp =
                dot > 0
                  ? `${resolvedComp.slice(0, dot)}_${chNum}${resolvedComp.slice(dot)}`
                  : `${resolvedComp}_${chNum}`
            }
            zip.set(destComp, compBytes)
            writtenChartAndDrawingPaths.add(destComp.toLowerCase())
            const compCt = sourceContentTypes.get(`/${resolvedComp}`.toLowerCase())
            if (compCt) ensureContentTypeOverride(ctRoot, destComp, compCt)
            nextChRelEls.push(
              el('Relationship', {
                Id: id,
                Type: type,
                Target: toRelativeTarget('xl/charts', destComp)
              })
            )
          }
          if (nextChRelEls.length > 0) {
            const destChRelsPath = relsPathForPart(chPath)
            zip.set(
              destChRelsPath,
              serializeXml(el('Relationships', { xmlns: NS_PACKAGE_RELS }, nextChRelEls), {
                declaration: true
              })
            )
            writtenChartAndDrawingPaths.add(destChRelsPath.toLowerCase())
          }
        }
      } else {
        const chXml = buildChartXmlElement(target, sheetIndex, ch)
        zip.set(chPath, serializeXml(chXml, { declaration: true }))
        ensureContentTypeOverride(ctRoot, chPath, CT_CHART)
      }

      const chRelId = allocateNextId(usedDrRelIds, 'rId')
      preservedDrRelEls.push(
        el('Relationship', {
          Id: chRelId,
          Type: REL_TYPE_CHART,
          Target: toRelativeTarget(targetDrDir, chPath)
        })
      )
      chartAnchors.push(
        buildChartAnchorElement(ch, chRelId, ch.title || `Chart ${chNum}`, shapeSeq++)
      )
    }

    let drawingRelId: string | null = null
    const allAnchors = [...preservedAnchors, ...chartAnchors]
    if (allAnchors.length > 0) {
      nextPatchDrawingNum++
      writtenChartAndDrawingPaths.add(targetDrPath.toLowerCase())
      zip.set(targetDrPath, serializeXml(buildDrawingRootElement(allAnchors), { declaration: true }))
      ensureContentTypeOverride(ctRoot, targetDrPath, CT_DRAWING)

      const targetDrRelsPath = relsPathForPart(targetDrPath)
      if (preservedDrRelEls.length > 0) {
        zip.set(
          targetDrRelsPath,
          serializeXml(el('Relationships', { xmlns: NS_PACKAGE_RELS }, preservedDrRelEls), {
            declaration: true
          })
        )
        writtenChartAndDrawingPaths.add(targetDrRelsPath.toLowerCase())
      }

      drawingRelId = allocateNextId(usedWsRelIds, 'rId')
      preservedRelEls.push(
        el('Relationship', {
          Id: drawingRelId,
          Type: REL_TYPE_DRAWING,
          Target: toRelativeTarget(wsDir, targetDrPath)
        })
      )
    }

    if (preservedRelEls.length > 0) {
      const nextRelsXml = el('Relationships', { xmlns: NS_PACKAGE_RELS }, preservedRelEls)
      zip.set(wsRelsPath, serializeXml(nextRelsXml, { declaration: true }))
    } else if (existingRelsRoot) {
      zip.delete(wsRelsPath)
    }

    return { tableRelIds, drawingRelId }
  }

  // Patch matched worksheets and create newly added worksheets in target order.
  const finalSheetEls: XmlElement[] = []
  for (let i = 0; i < targetSheets.length; i += 1) {
    const tSheet = targetSheets[i]!
    const matched = matchedByTargetIdx.get(i)
    const isActive = i === activeSheetIndex

    if (matched !== undefined) {
      const existingWsText = zip.readText(matched.partPath)
      const existingWsRoot =
        existingWsText !== null && existingWsText.trim().length > 0
          ? parseXml(existingWsText)
          : null
      const { tableRelIds, drawingRelId } = syncWorksheetTablesAndDrawings(
        matched.partPath,
        i,
        tSheet.tables,
        tSheet.charts
      )
      const patchedWs = patchWorksheetXml(
        existingWsRoot,
        tSheet,
        isActive,
        styleBook,
        sst,
        date1904,
        tableRelIds,
        drawingRelId
      )
      zip.set(matched.partPath, serializeXml(patchedWs, { declaration: true }))

      matched.el.attrs.name = tSheet.name
      finalSheetEls.push(matched.el)
    } else {
      maxSheetId += 1
      const newRelId = allocateNextId(usedRelIds, 'rId')
      const newPartPath = allocateNextSheetPath(zip, reservedPaths, workbookDir)

      const { tableRelIds, drawingRelId } = syncWorksheetTablesAndDrawings(
        newPartPath,
        i,
        tSheet.tables,
        tSheet.charts
      )
      const freshWs = patchWorksheetXml(
        null,
        tSheet,
        isActive,
        styleBook,
        sst,
        date1904,
        tableRelIds,
        drawingRelId
      )
      zip.set(newPartPath, serializeXml(freshWs, { declaration: true }))

      wbRelsRoot.children.push(
        el('Relationship', {
          Id: newRelId,
          Type: REL_TYPE_WORKSHEET,
          Target: toRelativeTarget(workbookDir, newPartPath)
        })
      )
      ensureContentTypeOverride(ctRoot, newPartPath, CT_WORKSHEET)

      finalSheetEls.push(
        el('sheet', {
          name: tSheet.name,
          sheetId: maxSheetId,
          'r:id': newRelId
        })
      )
    }
  }

  // Prune any orphaned table parts (including custom-named paths) and their [Content_Types].xml overrides.
  for (const oldTablePath of candidateOrphanTablePaths) {
    if (!writtenTablePaths.has(oldTablePath.toLowerCase())) {
      zip.delete(oldTablePath)
      removeContentTypeOverride(ctRoot, oldTablePath)
    }
  }

  // Prune any orphaned drawing, chart, companion style/colors, and .rels parts & their [Content_Types].xml overrides.
  for (const oldPartPath of candidateOrphanChartAndDrawingPaths) {
    const key = oldPartPath.toLowerCase()
    if (!writtenChartAndDrawingPaths.has(key) && !reservedChartAndDrawingPaths.has(key)) {
      zip.delete(oldPartPath)
      removeContentTypeOverride(ctRoot, oldPartPath)
    }
  }

  const origNonWsIdxToFinalIdx = new Map<number, number>()
  for (const nonWs of preservedNonWorksheets) {
    origNonWsIdxToFinalIdx.set(nonWs.origIdx, finalSheetEls.length)
    finalSheetEls.push(nonWs.el)
  }

  // Preserve any chartsheet/non-worksheet-scoped <definedName> entries with remapped localSheetId.
  const preservedChartsheetDefinedNames: XmlElement[] = []
  if (origNonWsIdxToFinalIdx.size > 0) {
    const existingDnContainer = findChildLocal(wbRoot, 'definedNames')
    for (const dnEl of findChildrenLocal(existingDnContainer, 'definedName')) {
      const localIdRaw = getAttrLocal(dnEl, 'localSheetId')
      if (localIdRaw === undefined || localIdRaw.trim().length === 0) continue
      const origId = Number.parseInt(localIdRaw, 10)
      const mappedFinalIdx = origNonWsIdxToFinalIdx.get(origId)
      if (mappedFinalIdx !== undefined) {
        const cloned = cloneElement(dnEl)
        cloned.attrs.localSheetId = String(mappedFinalIdx)
        preservedChartsheetDefinedNames.push(cloned)
      }
    }
  }

  // Update <bookViews>, <sheets>, and <definedNames> in workbook.xml.
  let wbChildren = wbRoot.children.filter((c): c is XmlElement => c.type === 'element')
  let bookViewsEl = findChildLocal(wbChildren, 'bookViews')
  if (bookViewsEl === undefined) {
    bookViewsEl = el('bookViews', null, [el('workbookView', { activeTab: activeSheetIndex })])
  } else {
    const wbViewEl = findChildLocal(bookViewsEl, 'workbookView')
    if (wbViewEl !== undefined) {
      wbViewEl.attrs.activeTab = String(activeSheetIndex)
    } else {
      bookViewsEl.children.push(el('workbookView', { activeTab: activeSheetIndex }))
    }
  }
  wbChildren = upsertWorkbookChild(wbChildren, 'bookViews', bookViewsEl)
  wbChildren = upsertWorkbookChild(wbChildren, 'sheets', el('sheets', null, finalSheetEls))
  const nextDefinedNamesEl = buildDefinedNamesEl(
    target.definedNames,
    preservedChartsheetDefinedNames
  )
  if (nextDefinedNamesEl !== null) {
    wbChildren = upsertWorkbookChild(wbChildren, 'definedNames', nextDefinedNamesEl)
  } else {
    wbChildren = wbChildren.filter((c) => getLocalName(c.name) !== 'definedNames')
  }
  wbRoot.children = wbChildren
  if (wbRoot.attrs.xmlns === undefined) {
    wbRoot.attrs.xmlns = NS_SPREADSHEETML
  }
  if (wbRoot.attrs['xmlns:r'] === undefined) {
    wbRoot.attrs['xmlns:r'] = NS_OFFICE_RELS
  }

  // Write modified XML parts back into the archive; untouched parts stay raw and un-recompressed.
  zip.set(workbookPath, serializeXml(wbRoot, { declaration: true }))
  zip.set(wbRelsPath, serializeXml(wbRelsRoot, { declaration: true }))
  zip.set('[Content_Types].xml', serializeXml(ctRoot, { declaration: true }))
  zip.set(resolvedStylesPath, serializeXml(styleBook.toXml(), { declaration: true }))
  zip.set(resolvedSstPath, serializeXml(sst.toXml(), { declaration: true }))

  return zip.toBuffer()
}

/**
 * Writes `SpreadsheetWorkbookData` to an `.xlsx` buffer natively.
 * When `existingBytes` is provided, patches the existing archive in place to preserve
 * untouched ZIP parts, workbook metadata, borders, fonts, and frozen panes.
 */
export function writeXlsxWorkbook(
  workbook: SpreadsheetWorkbookData,
  existingBytes?: Buffer
): Buffer {
  if (existingBytes !== undefined && existingBytes.byteLength > 0) {
    return patchExistingXlsxWorkbook(workbook, existingBytes)
  }
  return writeFreshXlsxWorkbook(workbook)
}

/** Creates a minimal valid empty `.xlsx` buffer containing a single blank sheet (`Sheet1`). */
export function createEmptyXlsxWorkbookBuffer(): Buffer {
  return writeFreshXlsxWorkbook({
    sheets: [createEmptySheetData('Sheet1')],
    activeSheetIndex: 0
  })
}
