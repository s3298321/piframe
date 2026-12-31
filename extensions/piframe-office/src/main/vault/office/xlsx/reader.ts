/**
 * Native zero-dependency OOXML `.xlsx` workbook reader.
 * Parses ZIP + XML parts via `../ooxml` into `SpreadsheetWorkbookData` and `OfficeFormatWarning[]`.
 */

import {
  CF_ICON_SET_COUNTS,
  MODELED_CF_TYPES
} from '../../../../core/spreadsheet/conditional-formatting'
import { formatCellDisplay } from '../../../../core/spreadsheet/formulas'
import { parseSqref } from '../../../../core/spreadsheet/refs'
import type {
  OfficeFormatWarning,
  SpreadsheetAutoFilter,
  SpreadsheetCellBorders,
  SpreadsheetCellData,
  SpreadsheetCellValue,
  SpreadsheetCfColorScaleStop,
  SpreadsheetCfIconSetName,
  SpreadsheetCfOperator,
  SpreadsheetCfValueObject,
  SpreadsheetCfValueObjectType,
  SpreadsheetColumnFilter,
  SpreadsheetConditionalFormatRule,
  SpreadsheetConditionalFormatRuleType,
  SpreadsheetDataValidationErrorStyle,
  SpreadsheetDataValidationOperator,
  SpreadsheetDataValidationRule,
  SpreadsheetDataValidationType,
  SpreadsheetDefinedName,
  SpreadsheetFilterCriterion,
  SpreadsheetFreezePane,
  SpreadsheetMergeRange,
  SpreadsheetSheetData,
  SpreadsheetTable,
  SpreadsheetTableColumn,
  SpreadsheetTableStyleInfo,
  SpreadsheetTableTotalsFunction,
  SpreadsheetWorkbookData
} from '../../../../shared/types'
import {
  type XmlElement,
  ZipArchive,
  childElements,
  getLocalName,
  getText,
  parseXml
} from '../ooxml'
import { StyleBook, parseThemeColors } from './styles'
import { parseWorksheetCharts } from './charts'
import {
  DEFAULT_MIN_COLS,
  DEFAULT_MIN_ROWS,
  type OoxmlRelationship,
  X14_DATA_VALIDATIONS_EXT_URI,
  createEmptySheetData,
  decodeXstring,
  excelColWidthToPx,
  excelRowHeightPtToPx,
  excelSerialToDate,
  findChildLocal,
  findChildrenLocal,
  formatA1,
  formatDateValue,
  formatRangeA1,
  getAttrLocal,
  isDateNumFmt,
  isRelType,
  parseA1,
  parseOoxmlBool,
  parseRangeA1,
  parseRelationships,
  relsPathForPart,
  resolveOoxmlTarget,
  shiftSharedFormula
} from './types'

export interface XlsxReadResult {
  workbook: SpreadsheetWorkbookData
  warnings: OfficeFormatWarning[]
}

export interface ParsedSheetPane {
  state?: string
  xSplit?: number
  ySplit?: number
  topLeftCell?: string
}

interface SharedFormulaMaster {
  baseRow: number
  baseCol: number
  formula: string
}

/** Extracts concatenated plain text from an OOXML `<si>` or `<is>` element, ignoring `<rPh>` phonetic runs. */
export function extractRichTextElement(container: XmlElement | undefined): string {
  if (container === undefined) {
    return ''
  }
  let out = ''
  for (const child of container.children) {
    if (child.type !== 'element') {
      continue
    }
    const local = getLocalName(child.name)
    if (local === 't') {
      out += decodeXstring(getText(child))
    } else if (local === 'r') {
      const tEl = findChildLocal(child, 't')
      if (tEl !== undefined) {
        out += decodeXstring(getText(tEl))
      }
    }
  }
  return out
}

function parseSharedStrings(xmlText: string | null): string[] {
  if (xmlText === null || xmlText.trim().length === 0) {
    return []
  }
  const root = parseXml(xmlText)
  const strings: string[] = []
  for (const si of findChildrenLocal(root, 'si')) {
    strings.push(extractRichTextElement(si))
  }
  return strings
}

function parseXmlIfPresent(zip: ZipArchive, entryPath: string): XmlElement | null {
  const xmlText = zip.readText(entryPath)
  if (xmlText === null || xmlText.trim().length === 0) {
    return null
  }
  return parseXml(xmlText)
}

function hasNonEmptyDrawingContent(zip: ZipArchive, entryPath: string): boolean {
  const xmlText = zip.readText(entryPath)
  if (xmlText === null || xmlText.trim().length === 0) {
    return false
  }
  try {
    const root = parseXml(xmlText)
    // Google Sheets / Excel exports often include an empty `<xdr:wsDr/>` placeholder with no shapes or images.
    return childElements(root).length > 0
  } catch {
    return true
  }
}

interface ChartAuditState {
  nextChartSeq: number
  hasUnsupportedCharts: boolean
  hasNonChartDrawings: boolean
  parsedChartPaths: Set<string>
  parsedDrawingPaths: Set<string>
}

function detectArchiveWarnings(
  zip: ZipArchive,
  addWarning: (code: string, message: string) => void,
  chartAudit?: ChartAuditState
): void {
  if (chartAudit?.hasUnsupportedCharts) {
    addWarning('charts', 'Workbook contains chart types that are not fully rendered in the editor.')
  }
  if (chartAudit?.hasNonChartDrawings) {
    addWarning(
      'drawings',
      'Workbook contains drawings or images that are not shown in the editor.'
    )
  }

  for (const fileName of zip.list()) {
    const lower = fileName.toLowerCase()
    if (
      lower.startsWith('xl/charts/') &&
      !lower.includes('/_rels/') &&
      lower.endsWith('.xml') &&
      !/^xl\/charts\/(style|colors)[^/]*\.xml$/i.test(lower)
    ) {
      if (!chartAudit?.parsedChartPaths.has(lower)) {
        addWarning('charts', 'Workbook contains charts that are not shown in the editor.')
      }
    } else if (lower.startsWith('xl/pivottables/') || lower.startsWith('xl/pivotcache/')) {
      addWarning('pivots', 'Workbook contains PivotTables that are not editable.')
    } else if (lower === 'xl/vbaproject.bin') {
      addWarning('macros', 'Workbook contains VBA macros.')
    } else if (lower.startsWith('xl/media/')) {
      addWarning(
        'drawings',
        'Workbook contains drawings or images that are not shown in the editor.'
      )
    } else if (
      lower.startsWith('xl/drawings/') &&
      !lower.includes('/_rels/') &&
      lower.endsWith('.xml') &&
      !chartAudit?.parsedDrawingPaths.has(lower) &&
      hasNonEmptyDrawingContent(zip, fileName)
    ) {
      addWarning(
        'drawings',
        'Workbook contains drawings or images that are not shown in the editor.'
      )
    }
  }
}

function findWorkbookPath(zip: ZipArchive): string {
  const rootRels = parseXmlIfPresent(zip, '_rels/.rels')
  if (rootRels !== null) {
    for (const rel of parseRelationships(rootRels)) {
      if (isRelType(rel.type, 'officeDocument')) {
        return resolveOoxmlTarget('', rel.target)
      }
    }
  }
  return 'xl/workbook.xml'
}

/** Parses frozen/split pane metadata from a worksheet `<sheetViews>` element. */
export function parseSheetPane(wsRoot: XmlElement): ParsedSheetPane | undefined {
  const sheetViews = findChildLocal(wsRoot, 'sheetViews')
  const sheetView = findChildLocal(sheetViews, 'sheetView')
  const pane = findChildLocal(sheetView, 'pane')
  if (pane === undefined) {
    return undefined
  }
  const state = getAttrLocal(pane, 'state')
  const xSplitRaw = getAttrLocal(pane, 'xSplit')
  const ySplitRaw = getAttrLocal(pane, 'ySplit')
  const topLeftCell = getAttrLocal(pane, 'topLeftCell')
  const xSplit = xSplitRaw !== undefined ? Number.parseFloat(xSplitRaw) : undefined
  const ySplit = ySplitRaw !== undefined ? Number.parseFloat(ySplitRaw) : undefined
  return {
    state,
    xSplit: xSplit !== undefined && Number.isFinite(xSplit) ? xSplit : undefined,
    ySplit: ySplit !== undefined && Number.isFinite(ySplit) ? ySplit : undefined,
    topLeftCell
  }
}

function parseWorksheet(
  wsRoot: XmlElement,
  sheetName: string,
  sharedStrings: readonly string[],
  styleBook: StyleBook,
  date1904: boolean,
  zip?: ZipArchive,
  wsPartPath?: string,
  chartAudit?: ChartAuditState
): SpreadsheetSheetData {
  const cells: Record<string, SpreadsheetCellData> = {}
  const merges: SpreadsheetMergeRange[] = []
  const colWidths: Record<number, number> = {}
  const rowHeights: Record<number, number> = {}

  let maxRow = 0
  let maxCol = 0

  // Parse frozen pane metadata (only state="frozen" or "frozenSplit" uses row/column counts).
  const parsedPane = parseSheetPane(wsRoot)
  let freezePane: SpreadsheetFreezePane | undefined
  if (
    parsedPane !== undefined &&
    (parsedPane.state === 'frozen' || parsedPane.state === 'frozenSplit')
  ) {
    const fRows =
      parsedPane.ySplit !== undefined && Number.isFinite(parsedPane.ySplit)
        ? Math.max(0, Math.floor(parsedPane.ySplit))
        : 0
    const fCols =
      parsedPane.xSplit !== undefined && Number.isFinite(parsedPane.xSplit)
        ? Math.max(0, Math.floor(parsedPane.xSplit))
        : 0
    if (fRows > 0 || fCols > 0) {
      freezePane = { rows: fRows, cols: fCols }
    }
  }

  // Parse <mergeCells> first so we can skip non-master merged cells.
  const nonMasterMerged = new Set<string>()
  const seenMerges = new Set<string>()
  const mergeCellsEl = findChildLocal(wsRoot, 'mergeCells')
  if (mergeCellsEl !== undefined) {
    for (const mcEl of findChildrenLocal(mergeCellsEl, 'mergeCell')) {
      const ref = getAttrLocal(mcEl, 'ref')
      if (ref === undefined) continue
      const parsed = parseRangeA1(ref)
      if (parsed === null) continue
      const key = formatRangeA1(parsed)
      if (seenMerges.has(key)) continue
      seenMerges.add(key)
      merges.push(parsed)
      maxRow = Math.max(maxRow, parsed.endRow + 1)
      maxCol = Math.max(maxCol, parsed.endCol + 1)

      for (let r = parsed.startRow; r <= parsed.endRow; r += 1) {
        for (let c = parsed.startCol; c <= parsed.endCol; c += 1) {
          if (r !== parsed.startRow || c !== parsed.startCol) {
            nonMasterMerged.add(formatA1(r, c))
          }
        }
      }
    }
  }

  // Parse <cols> widths and hidden columns.
  const hiddenCols: number[] = []
  const colsEl = findChildLocal(wsRoot, 'cols')
  if (colsEl !== undefined) {
    for (const colEl of findChildrenLocal(colsEl, 'col')) {
      const minRaw = getAttrLocal(colEl, 'min')
      const maxRaw = getAttrLocal(colEl, 'max')
      if (minRaw === undefined || maxRaw === undefined) {
        continue
      }
      const minCol = Number.parseInt(minRaw, 10)
      const maxColAttr = Number.parseInt(maxRaw, 10)
      if (
        !Number.isInteger(minCol) ||
        !Number.isInteger(maxColAttr) ||
        minCol < 1 ||
        maxColAttr < minCol
      ) {
        continue
      }
      const span = maxColAttr - minCol + 1

      // Hidden columns: model practical spans (<= 1024); skip trailing full-sheet spans (> 1024)
      // so writer preserves untouched trailing spans cleanly.
      const isHidden = parseOoxmlBool(getAttrLocal(colEl, 'hidden'), false)
      if (isHidden && span <= 1024) {
        for (let c = minCol; c <= maxColAttr; c += 1) {
          hiddenCols.push(c - 1)
        }
      }

      const widthRaw = getAttrLocal(colEl, 'width')
      if (widthRaw === undefined) {
        continue
      }
      const width = Number.parseFloat(widthRaw)
      if (!Number.isFinite(width) || width <= 0) {
        continue
      }
      // Avoid expanding Excel's full-sheet trailing default <col min="N" max="16384"> spans.
      const customWidth = parseOoxmlBool(getAttrLocal(colEl, 'customWidth'), false)
      if (span > 1024 && !customWidth) {
        continue
      }
      const clampedMax = span > 1024 ? minCol + 255 : maxColAttr
      const widthPx = excelColWidthToPx(width)
      for (let c = minCol; c <= clampedMax; c += 1) {
        colWidths[c - 1] = widthPx
      }
    }
  }

  // Parse <sheetData> rows & cells.
  const sharedFormulas = new Map<string, SharedFormulaMaster>()
  const hiddenRows: number[] = []
  const sheetDataEl = findChildLocal(wsRoot, 'sheetData')
  const nonMasterXfMap = new Map<string, number>()

  if (sheetDataEl !== undefined) {
    let prevRowNumber = 0

    for (const rowEl of findChildrenLocal(sheetDataEl, 'row')) {
      const rAttr = getAttrLocal(rowEl, 'r')
      const parsedRowNum = rAttr !== undefined ? Number.parseInt(rAttr, 10) : Number.NaN
      const rowNumber =
        Number.isInteger(parsedRowNum) && parsedRowNum >= 1 ? parsedRowNum : prevRowNumber + 1
      prevRowNumber = rowNumber

      if (parseOoxmlBool(getAttrLocal(rowEl, 'hidden'), false)) {
        hiddenRows.push(rowNumber - 1)
      }

      const htRaw = getAttrLocal(rowEl, 'ht')
      if (htRaw !== undefined) {
        const ht = Number.parseFloat(htRaw)
        if (Number.isFinite(ht) && ht > 0) {
          rowHeights[rowNumber - 1] = excelRowHeightPtToPx(ht)
        }
      }

      let prevCol = -1
      let rowHasPopulated = false

      for (const cEl of findChildrenLocal(rowEl, 'c')) {
        const refAttr = getAttrLocal(cEl, 'r')
        const parsedCoord = refAttr !== undefined ? parseA1(refAttr) : null
        const row0 = parsedCoord !== null ? parsedCoord.row : rowNumber - 1
        const col0 = parsedCoord !== null ? parsedCoord.col : prevCol + 1
        prevCol = col0

        const addr = formatA1(row0, col0)
        const sAttr = getAttrLocal(cEl, 's')
        const xfIdx =
          sAttr !== undefined && /^\d+$/.test(sAttr.trim())
            ? Number.parseInt(sAttr.trim(), 10)
            : undefined

        if (nonMasterMerged.has(addr)) {
          if (xfIdx !== undefined) {
            nonMasterXfMap.set(addr, xfIdx)
          }
          continue
        }

        const style = styleBook.extractCellStyle(xfIdx)
        const numFmt = styleBook.getNumFmt(xfIdx)

        const fEl = findChildLocal(cEl, 'f')
        let formula: string | undefined
        if (fEl !== undefined) {
          const fType = getAttrLocal(fEl, 't')
          const si = getAttrLocal(fEl, 'si')
          const rawFormulaText = getText(fEl).trim()

          let resolvedFormula: string | undefined
          if (fType === 'shared' && si !== undefined) {
            if (rawFormulaText.length > 0) {
              sharedFormulas.set(si, {
                baseRow: row0,
                baseCol: col0,
                formula: rawFormulaText
              })
              resolvedFormula = rawFormulaText
            } else {
              const master = sharedFormulas.get(si)
              if (master !== undefined) {
                resolvedFormula = shiftSharedFormula(
                  master.formula,
                  row0 - master.baseRow,
                  col0 - master.baseCol
                )
              }
            }
          } else if (rawFormulaText.length > 0) {
            resolvedFormula = rawFormulaText
          }

          if (resolvedFormula !== undefined && resolvedFormula.length > 0) {
            formula = resolvedFormula.startsWith('=') ? resolvedFormula : `=${resolvedFormula}`
          }
        }

        const cellType = getAttrLocal(cEl, 't') ?? 'n'
        const vEl = findChildLocal(cEl, 'v')
        const isEl = findChildLocal(cEl, 'is')

        let value: SpreadsheetCellValue = null
        let hasValue = false
        let isDate = false

        if (cellType === 's') {
          if (vEl !== undefined) {
            const idx = Number.parseInt(getText(vEl).trim(), 10)
            if (Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length) {
              value = sharedStrings[idx]!
              hasValue = true
            }
          }
        } else if (cellType === 'inlineStr') {
          if (isEl !== undefined) {
            value = extractRichTextElement(isEl)
            hasValue = true
          }
        } else if (cellType === 'str') {
          if (vEl !== undefined) {
            value = decodeXstring(getText(vEl))
            hasValue = true
          }
        } else if (cellType === 'b') {
          if (vEl !== undefined) {
            const rawBool = getText(vEl).trim().toLowerCase()
            value = rawBool === '1' || rawBool === 'true'
            hasValue = true
          }
        } else if (cellType === 'e') {
          if (vEl !== undefined) {
            const rawErr = getText(vEl).trim()
            value = rawErr.length > 0 ? rawErr : '#ERROR!'
            hasValue = true
          }
        } else if (cellType === 'd') {
          if (vEl !== undefined) {
            const rawDate = getText(vEl).trim()
            if (rawDate.length > 0) {
              const parsedDate = new Date(rawDate)
              value = Number.isNaN(parsedDate.getTime()) ? rawDate : formatDateValue(parsedDate)
              hasValue = true
              isDate = true
            }
          }
        } else {
          // Numeric (default when `t` is omitted or `t="n"`)
          if (vEl !== undefined) {
            const rawNum = getText(vEl).trim()
            if (rawNum.length > 0) {
              const num = Number(rawNum)
              if (Number.isFinite(num)) {
                if (isDateNumFmt(numFmt)) {
                  value = formatDateValue(excelSerialToDate(num, date1904))
                  isDate = true
                } else {
                  value = Object.is(num, -0) ? 0 : num
                }
                hasValue = true
              }
            }
          }
        }

        if (!hasValue && formula === undefined && style === undefined) {
          continue
        }

        rowHasPopulated = true
        maxRow = Math.max(maxRow, row0 + 1)
        maxCol = Math.max(maxCol, col0 + 1)

        const display = isDate
          ? typeof value === 'string'
            ? value
            : ''
          : value === null
            ? ''
            : formatCellDisplay(value, style?.numFmt, { date1904 })

        const cellData: SpreadsheetCellData = {
          value,
          display
        }
        if (formula !== undefined) {
          cellData.formula = formula
        }
        if (style !== undefined) {
          cellData.style = style
        }

        cells[addr] = cellData
      }

      if (rowHasPopulated) {
        maxRow = Math.max(maxRow, rowNumber)
      }
    }
  }

  // Reconcile perimeter borders of merged cells (Excel stores right/bottom borders on non-master perimeter cells).
  for (const merge of merges) {
    const masterAddr = formatA1(merge.startRow, merge.startCol)
    const masterCell = cells[masterAddr]
    const existingBorders = masterCell?.style?.borders
    const reconciled: SpreadsheetCellBorders = existingBorders ? { ...existingBorders } : {}

    const extractNonMasterBorders = (r: number, c: number): SpreadsheetCellBorders | undefined => {
      if (r === merge.startRow && c === merge.startCol) return existingBorders
      const xfIdx = nonMasterXfMap.get(formatA1(r, c))
      return xfIdx !== undefined ? styleBook.extractCellStyle(xfIdx)?.borders : undefined
    }

    if (!reconciled.top) {
      for (let c = merge.startCol; c <= merge.endCol; c++) {
        const b = extractNonMasterBorders(merge.startRow, c)?.top
        if (b) {
          reconciled.top = b
          break
        }
      }
    }
    if (!reconciled.left) {
      for (let r = merge.startRow; r <= merge.endRow; r++) {
        const b = extractNonMasterBorders(r, merge.startCol)?.left
        if (b) {
          reconciled.left = b
          break
        }
      }
    }
    if (merge.endCol > merge.startCol) {
      const rightFromEdge =
        extractNonMasterBorders(merge.startRow, merge.endCol)?.right ??
        extractNonMasterBorders(merge.endRow, merge.endCol)?.right
      if (rightFromEdge) {
        reconciled.right = rightFromEdge
      }
    }
    if (merge.endRow > merge.startRow) {
      const bottomFromEdge =
        extractNonMasterBorders(merge.endRow, merge.startCol)?.bottom ??
        extractNonMasterBorders(merge.endRow, merge.endCol)?.bottom
      if (bottomFromEdge) {
        reconciled.bottom = bottomFromEdge
      }
    }

    if (Object.keys(reconciled).length > 0) {
      if (masterCell) {
        masterCell.style = { ...(masterCell.style ?? {}), borders: reconciled }
      } else {
        cells[masterAddr] = {
          style: { borders: reconciled }
        }
      }
    }
  }

  const autoFilter = parseWorksheetAutoFilter(wsRoot)
  if (autoFilter !== undefined) {
    maxRow = Math.max(maxRow, autoFilter.range.endRow + 1)
    maxCol = Math.max(maxCol, autoFilter.range.endCol + 1)
  }

  const dataValidations = parseWorksheetDataValidations(wsRoot)
  const conditionalFormats = parseWorksheetConditionalFormats(wsRoot, styleBook)
  const tables =
    zip && wsPartPath ? parseWorksheetTables(wsRoot, zip, wsPartPath) : undefined
  if (tables !== undefined) {
    for (const tbl of tables) {
      maxRow = Math.max(maxRow, tbl.range.endRow + 1)
      maxCol = Math.max(maxCol, tbl.range.endCol + 1)
    }
  }

  const sheetData: SpreadsheetSheetData = {
    name: sheetName,
    cells,
    merges,
    colWidths,
    rowHeights,
    rowCount: Math.max(maxRow, DEFAULT_MIN_ROWS),
    colCount: Math.max(maxCol, DEFAULT_MIN_COLS)
  }
  if (autoFilter !== undefined) {
    sheetData.autoFilter = autoFilter
  }
  if (freezePane !== undefined) {
    sheetData.freezePane = freezePane
  }
  if (hiddenRows.length > 0) {
    sheetData.hiddenRows = [...new Set(hiddenRows)].sort((a, b) => a - b)
  }
  if (hiddenCols.length > 0) {
    sheetData.hiddenCols = [...new Set(hiddenCols)].sort((a, b) => a - b)
  }
  if (dataValidations !== undefined && dataValidations.length > 0) {
    sheetData.dataValidations = dataValidations
  }
  if (conditionalFormats !== undefined && conditionalFormats.length > 0) {
    sheetData.conditionalFormats = conditionalFormats
  }
  if (tables !== undefined && tables.length > 0) {
    sheetData.tables = tables
  }
  if (zip !== undefined && wsPartPath !== undefined) {
    const chartRes = parseWorksheetCharts(wsRoot, wsPartPath, zip, chartAudit?.nextChartSeq ?? 1)
    if (chartAudit) {
      chartAudit.nextChartSeq += chartRes.charts.length
      if (chartRes.hasUnsupportedCharts) chartAudit.hasUnsupportedCharts = true
      if (chartRes.hasNonChartDrawings) chartAudit.hasNonChartDrawings = true
      for (const p of chartRes.parsedChartPaths) chartAudit.parsedChartPaths.add(p)
      for (const p of chartRes.parsedDrawingPaths) chartAudit.parsedDrawingPaths.add(p)
    }
    if (chartRes.charts.length > 0) {
      sheetData.charts = chartRes.charts
    }
  }
  return sheetData
}

const VALID_TOTALS_FUNCTIONS = new Set<SpreadsheetTableTotalsFunction>([
  'none',
  'average',
  'count',
  'countNums',
  'max',
  'min',
  'stdDev',
  'sum',
  'var',
  'custom'
])

const MODELED_TABLE_ATTRS = new Set([
  'xmlns',
  'id',
  'name',
  'displayName',
  'ref',
  'headerRowCount',
  'totalsRowCount',
  'totalsRowShown'
])

const MODELED_TABLE_COL_ATTRS = new Set([
  'id',
  'name',
  'totalsRowFunction',
  'totalsRowLabel'
])

function parseWorksheetTables(
  wsRoot: XmlElement,
  zip: ZipArchive,
  wsPartPath: string
): SpreadsheetTable[] | undefined {
  const tablePartsEl = findChildLocal(wsRoot, 'tableParts')
  if (tablePartsEl === undefined) return undefined
  const tablePartEls = findChildrenLocal(tablePartsEl, 'tablePart')
  if (tablePartEls.length === 0) return undefined

  const wsRelsRoot = parseXmlIfPresent(zip, relsPathForPart(wsPartPath))
  if (wsRelsRoot === null) return undefined
  const relsById = new Map<string, OoxmlRelationship>()
  for (const rel of parseRelationships(wsRelsRoot)) {
    relsById.set(rel.id, rel)
  }

  const tables: SpreadsheetTable[] = []
  for (const tpEl of tablePartEls) {
    const rId = getAttrLocal(tpEl, 'id')
    if (!rId) continue
    const rel = relsById.get(rId)
    if (!rel || !isRelType(rel.type, 'table')) continue
    const tablePath = resolveOoxmlTarget(wsPartPath, rel.target)
    const tblRoot = parseXmlIfPresent(zip, tablePath)
    if (tblRoot === null) continue

    const refAttr = getAttrLocal(tblRoot, 'ref')
    if (!refAttr) continue
    const range = parseRangeA1(refAttr)
    if (!range) continue

    const idRaw = Number.parseInt(getAttrLocal(tblRoot, 'id') ?? '', 10)
    const id = Number.isInteger(idRaw) && idRaw > 0 ? idRaw : tables.length + 1
    const displayName = (getAttrLocal(tblRoot, 'displayName') ?? getAttrLocal(tblRoot, 'name') ?? `Table${id}`).trim()
    const name = (getAttrLocal(tblRoot, 'name') ?? displayName).trim()
    const headerRowCountRaw = Number.parseInt(getAttrLocal(tblRoot, 'headerRowCount') ?? '1', 10)
    const headerRowCount = Number.isInteger(headerRowCountRaw) && headerRowCountRaw >= 0 ? headerRowCountRaw : 1
    const totalsRowCountRaw = Number.parseInt(getAttrLocal(tblRoot, 'totalsRowCount') ?? '0', 10)
    const totalsRowCount = Number.isInteger(totalsRowCountRaw) && totalsRowCountRaw >= 0 ? totalsRowCountRaw : 0
    const totalsRowShownAttr = getAttrLocal(tblRoot, 'totalsRowShown')
    const totalsRowShown =
      totalsRowShownAttr !== undefined ? parseOoxmlBool(totalsRowShownAttr, false) : undefined

    const ooxmlAttrs: Record<string, string> = {}
    for (const [k, v] of Object.entries(tblRoot.attrs)) {
      if (MODELED_TABLE_ATTRS.has(k)) continue
      ooxmlAttrs[k] = v
    }

    const tableColsEl = findChildLocal(tblRoot, 'tableColumns')
    const columns: SpreadsheetTableColumn[] = []
    for (const colEl of findChildrenLocal(tableColsEl, 'tableColumn')) {
      const cIdRaw = Number.parseInt(getAttrLocal(colEl, 'id') ?? '', 10)
      const cId = Number.isInteger(cIdRaw) && cIdRaw > 0 ? cIdRaw : columns.length + 1
      const cName = decodeXstring(getAttrLocal(colEl, 'name') ?? `Column${columns.length + 1}`)
      const fnAttr = getAttrLocal(colEl, 'totalsRowFunction')
      const totalsRowFunction =
        fnAttr && VALID_TOTALS_FUNCTIONS.has(fnAttr as SpreadsheetTableTotalsFunction)
          ? (fnAttr as SpreadsheetTableTotalsFunction)
          : undefined
      const labelAttr = getAttrLocal(colEl, 'totalsRowLabel')
      const totalsRowLabel = labelAttr !== undefined ? decodeXstring(labelAttr) : undefined
      const totFormulaEl = findChildLocal(colEl, 'totalsRowFormula')
      const totalsRowFormula = totFormulaEl ? getText(totFormulaEl).trim() : undefined
      const calcFormulaEl = findChildLocal(colEl, 'calculatedColumnFormula')
      const calculatedColumnFormula = calcFormulaEl ? getText(calcFormulaEl).trim() : undefined

      const colOoxmlAttrs: Record<string, string> = {}
      for (const [k, v] of Object.entries(colEl.attrs)) {
        if (MODELED_TABLE_COL_ATTRS.has(k)) continue
        colOoxmlAttrs[k] = v
      }

      columns.push({
        id: cId,
        name: cName,
        ...(totalsRowFunction !== undefined ? { totalsRowFunction } : {}),
        ...(totalsRowLabel !== undefined ? { totalsRowLabel } : {}),
        ...(totalsRowFormula !== undefined && totalsRowFormula.length > 0 ? { totalsRowFormula } : {}),
        ...(calculatedColumnFormula !== undefined && calculatedColumnFormula.length > 0
          ? { calculatedColumnFormula }
          : {}),
        ...(Object.keys(colOoxmlAttrs).length > 0 ? { ooxmlAttrs: colOoxmlAttrs } : {})
      })
    }

    // Ensure column count matches range width
    const expectedCols = range.endCol - range.startCol + 1
    while (columns.length < expectedCols) {
      columns.push({ id: columns.length + 1, name: `Column${columns.length + 1}` })
    }

    const styleEl = findChildLocal(tblRoot, 'tableStyleInfo')
    const style: SpreadsheetTableStyleInfo = {
      name: getAttrLocal(styleEl, 'name') ?? 'TableStyleMedium2',
      showFirstColumn: parseOoxmlBool(getAttrLocal(styleEl, 'showFirstColumn'), false),
      showLastColumn: parseOoxmlBool(getAttrLocal(styleEl, 'showLastColumn'), false),
      showRowStripes: parseOoxmlBool(getAttrLocal(styleEl, 'showRowStripes'), true),
      showColumnStripes: parseOoxmlBool(getAttrLocal(styleEl, 'showColumnStripes'), false)
    }

    const tableAutoFilter = parseWorksheetAutoFilter(tblRoot)
    const showFilterButton = tableAutoFilter !== undefined

    tables.push({
      id,
      name,
      displayName,
      range,
      headerRowCount,
      totalsRowCount,
      ...(totalsRowShown !== undefined ? { totalsRowShown } : {}),
      columns,
      style,
      showFilterButton,
      ...(tableAutoFilter !== undefined ? { autoFilter: tableAutoFilter } : {}),
      ...(Object.keys(ooxmlAttrs).length > 0 ? { ooxmlAttrs } : {})
    })
  }

  return tables.length > 0 ? tables : undefined
}

const VALID_CF_OPERATORS = new Set<SpreadsheetCfOperator>([
  'lessThan',
  'lessThanOrEqual',
  'equal',
  'notEqual',
  'greaterThanOrEqual',
  'greaterThan',
  'between',
  'notBetween'
])

const VALID_CFVO_TYPES = new Set<SpreadsheetCfValueObjectType>([
  'min',
  'max',
  'num',
  'percent',
  'percentile',
  'formula'
])

function parseCfvoElement(cfvoEl: XmlElement): SpreadsheetCfValueObject | null {
  const rawType = getAttrLocal(cfvoEl, 'type') as SpreadsheetCfValueObjectType | undefined
  if (!rawType || !VALID_CFVO_TYPES.has(rawType)) return null
  const valAttr = getAttrLocal(cfvoEl, 'val')
  const gteAttr = getAttrLocal(cfvoEl, 'gte')
  const out: SpreadsheetCfValueObject = { type: rawType }
  if (valAttr !== undefined && rawType !== 'min' && rawType !== 'max') {
    out.value = valAttr
  }
  if (gteAttr !== undefined && !parseOoxmlBool(gteAttr, true)) {
    out.gte = false
  }
  return out
}

function parseWorksheetConditionalFormats(
  wsRoot: XmlElement,
  styleBook: StyleBook
): SpreadsheetConditionalFormatRule[] | undefined {
  const cfBlocks = findChildrenLocal(wsRoot, 'conditionalFormatting')
  if (cfBlocks.length === 0) return undefined

  const rawRules: Array<Omit<SpreadsheetConditionalFormatRule, 'id'>> = []

  for (const cfEl of cfBlocks) {
    const sqrefRaw = getAttrLocal(cfEl, 'sqref')
    if (!sqrefRaw) continue
    const ranges = parseSqref(sqrefRaw)
    if (ranges.length === 0) continue

    for (const ruleEl of findChildrenLocal(cfEl, 'cfRule')) {
      const rawType = getAttrLocal(ruleEl, 'type') as SpreadsheetConditionalFormatRuleType | undefined
      if (!rawType || !MODELED_CF_TYPES.has(rawType)) continue

      const priorityRaw = getAttrLocal(ruleEl, 'priority')
      const priorityNum = priorityRaw !== undefined ? Number.parseInt(priorityRaw, 10) : rawRules.length + 1
      const priority = Number.isInteger(priorityNum) && priorityNum > 0 ? priorityNum : rawRules.length + 1
      const stopIfTrue = parseOoxmlBool(getAttrLocal(ruleEl, 'stopIfTrue'), false)

      if (rawType === 'colorScale') {
        const csEl = findChildLocal(ruleEl, 'colorScale')
        if (!csEl) continue
        const cfvos = findChildrenLocal(csEl, 'cfvo').map(parseCfvoElement)
        const colors = findChildrenLocal(csEl, 'color')
        if (cfvos.length < 2 || cfvos.length !== colors.length) continue
        const stops: SpreadsheetCfColorScaleStop[] = []
        let valid = true
        for (let i = 0; i < cfvos.length; i++) {
          const cfvo = cfvos[i]
          const hex = styleBook.resolveColor(colors[i])
          if (!cfvo || !hex) {
            valid = false
            break
          }
          stops.push({
            type: cfvo.type,
            ...(cfvo.value !== undefined ? { value: cfvo.value } : {}),
            color: hex
          })
        }
        if (!valid || stops.length < 2) continue
        rawRules.push({
          ranges,
          priority,
          type: 'colorScale',
          colorScale: stops
        })
        continue
      }

      if (rawType === 'dataBar') {
        const dbEl = findChildLocal(ruleEl, 'dataBar')
        if (!dbEl) continue
        const cfvos = findChildrenLocal(dbEl, 'cfvo')
        const colorEl = findChildLocal(dbEl, 'color')
        const colorHex = styleBook.resolveColor(colorEl) ?? '#2563EB'
        const minObj = cfvos[0] ? parseCfvoElement(cfvos[0]) ?? undefined : undefined
        const maxObj = cfvos[1] ? parseCfvoElement(cfvos[1]) ?? undefined : undefined
        const showValue = parseOoxmlBool(getAttrLocal(dbEl, 'showValue'), true)
        rawRules.push({
          ranges,
          priority,
          type: 'dataBar',
          dataBar: {
            ...(minObj ? { min: minObj } : {}),
            ...(maxObj ? { max: maxObj } : {}),
            color: colorHex,
            ...(showValue ? {} : { showValue: false })
          }
        })
        continue
      }

      if (rawType === 'iconSet') {
        const isEl = findChildLocal(ruleEl, 'iconSet')
        if (!isEl) continue
        const rawIconName = getAttrLocal(isEl, 'iconSet')
        const iconName = (rawIconName ?? '3TrafficLights1') as SpreadsheetCfIconSetName
        // Skip unrecognized extension icon sets (e.g., 5Boxes, 3Triangles) so writer preserves them verbatim.
        if (!(iconName in CF_ICON_SET_COUNTS)) continue
        const cfvos = findChildrenLocal(isEl, 'cfvo')
          .map(parseCfvoElement)
          .filter((x): x is SpreadsheetCfValueObject => x !== null)
        // OOXML <iconSet> includes an implicit 0th floor <cfvo>; strip it to get N-1 boundary thresholds.
        const thresholds = cfvos.length >= 2 ? cfvos.slice(1) : cfvos
        const reverse = parseOoxmlBool(getAttrLocal(isEl, 'reverse'), false)
        const showValue = parseOoxmlBool(getAttrLocal(isEl, 'showValue'), true)
        rawRules.push({
          ranges,
          priority,
          type: 'iconSet',
          iconSet: {
            name: iconName,
            thresholds,
            ...(reverse ? { reverse: true } : {}),
            ...(showValue ? {} : { showValue: false })
          }
        })
        continue
      }

      // Differential-style rule
      const dxfIdRaw = getAttrLocal(ruleEl, 'dxfId')
      const dxfId = dxfIdRaw !== undefined ? Number.parseInt(dxfIdRaw, 10) : undefined
      const style = styleBook.extractDxfStyle(dxfId)
      const formulas = findChildrenLocal(ruleEl, 'formula').map((f) => getText(f))

      const rule: Omit<SpreadsheetConditionalFormatRule, 'id'> = {
        ranges,
        priority,
        ...(stopIfTrue ? { stopIfTrue: true } : {}),
        type: rawType,
        ...(style ? { style } : {})
      }

      if (rawType === 'cellIs') {
        const opRaw = getAttrLocal(ruleEl, 'operator') as SpreadsheetCfOperator | undefined
        rule.operator = opRaw && VALID_CF_OPERATORS.has(opRaw) ? opRaw : 'equal'
        if (formulas[0] !== undefined) rule.formula1 = formulas[0]
        if (formulas[1] !== undefined) rule.formula2 = formulas[1]
      } else if (
        rawType === 'containsText' ||
        rawType === 'notContainsText' ||
        rawType === 'beginsWith' ||
        rawType === 'endsWith'
      ) {
        const textAttr = getAttrLocal(ruleEl, 'text')
        if (textAttr !== undefined) {
          rule.text = textAttr
        } else if (formulas[0]) {
          const m = /"((?:[^"]|"")*)"/.exec(formulas[0])
          rule.text = m ? m[1]!.replaceAll('""', '"') : ''
        }
      } else if (rawType === 'top10') {
        const rankRaw = getAttrLocal(ruleEl, 'rank')
        const rankNum = rankRaw !== undefined ? Number.parseInt(rankRaw, 10) : 10
        rule.rank = Number.isInteger(rankNum) && rankNum >= 1 ? Math.min(1000, rankNum) : 10
        if (parseOoxmlBool(getAttrLocal(ruleEl, 'percent'), false)) rule.percent = true
        if (parseOoxmlBool(getAttrLocal(ruleEl, 'bottom'), false)) rule.bottom = true
      } else if (rawType === 'aboveAverage') {
        const aboveAttr = getAttrLocal(ruleEl, 'aboveAverage')
        if (aboveAttr !== undefined && !parseOoxmlBool(aboveAttr, true)) {
          rule.above = false
        }
        if (parseOoxmlBool(getAttrLocal(ruleEl, 'equalAverage'), false)) {
          rule.equalAverage = true
        }
        const stdDevRaw = getAttrLocal(ruleEl, 'stdDev')
        if (stdDevRaw !== undefined) {
          const sd = Number.parseInt(stdDevRaw, 10)
          if (sd === 1 || sd === 2 || sd === 3) rule.stdDev = sd
        }
      } else if (rawType === 'expression') {
        if (formulas[0] !== undefined) rule.formula1 = formulas[0]
      }

      rawRules.push(rule)
    }
  }

  if (rawRules.length === 0) return undefined
  rawRules.sort((a, b) => a.priority - b.priority)
  return rawRules.map((r, idx) => ({
    id: `cf-${idx + 1}`,
    ...r
  }))
}

const VALID_DV_TYPES = new Set<SpreadsheetDataValidationType>([
  'any',
  'whole',
  'decimal',
  'list',
  'date',
  'time',
  'textLength',
  'custom'
])

const VALID_DV_OPERATORS = new Set<SpreadsheetDataValidationOperator>([
  'between',
  'notBetween',
  'equal',
  'notEqual',
  'greaterThan',
  'lessThan',
  'greaterThanOrEqual',
  'lessThanOrEqual'
])

const VALID_DV_ERROR_STYLES = new Set<SpreadsheetDataValidationErrorStyle>([
  'stop',
  'warning',
  'information'
])

function normalizeDvFormulaText(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const decoded = decodeXstring(raw).trim()
  if (!decoded) return undefined
  // Strip accidental single leading '=' on non-literal formulas (OOXML stores without '=').
  if (decoded.startsWith('=') && !decoded.startsWith('="')) {
    const stripped = decoded.slice(1).trim()
    return stripped || undefined
  }
  return decoded
}

function parseSingleDataValidationElement(
  dvEl: XmlElement,
  isX14: boolean
): SpreadsheetDataValidationRule | null {
  const sqrefText = isX14
    ? getText(findChildLocal(dvEl, 'sqref') ?? dvEl)
    : (getAttrLocal(dvEl, 'sqref') ?? '')
  const ranges = parseSqref(sqrefText)
  if (ranges.length === 0) return null

  const rawType = getAttrLocal(dvEl, 'type')
  const mappedType = rawType === undefined || rawType === 'none' ? 'any' : rawType
  const type: SpreadsheetDataValidationType = VALID_DV_TYPES.has(
    mappedType as SpreadsheetDataValidationType
  )
    ? (mappedType as SpreadsheetDataValidationType)
    : 'any'

  const rawOp = getAttrLocal(dvEl, 'operator')
  const needsOperator =
    type === 'whole' ||
    type === 'decimal' ||
    type === 'date' ||
    type === 'time' ||
    type === 'textLength'
  const operator: SpreadsheetDataValidationOperator | undefined = needsOperator
    ? rawOp && VALID_DV_OPERATORS.has(rawOp as SpreadsheetDataValidationOperator)
      ? (rawOp as SpreadsheetDataValidationOperator)
      : 'between'
    : undefined

  const allowBlank = parseOoxmlBool(getAttrLocal(dvEl, 'allowBlank'), false)
  // OOXML showDropDown is inverted: "1" hides dropdown, omitted/"0" shows dropdown.
  const hideDropDown = parseOoxmlBool(getAttrLocal(dvEl, 'showDropDown'), false)
  const showDropDown = type === 'list' ? !hideDropDown : undefined

  const showInputMessage = parseOoxmlBool(getAttrLocal(dvEl, 'showInputMessage'), false)
  const showErrorMessage = parseOoxmlBool(getAttrLocal(dvEl, 'showErrorMessage'), false)

  const rawErrStyle = getAttrLocal(dvEl, 'errorStyle')
  const errorStyle: SpreadsheetDataValidationErrorStyle =
    rawErrStyle && VALID_DV_ERROR_STYLES.has(rawErrStyle as SpreadsheetDataValidationErrorStyle)
      ? (rawErrStyle as SpreadsheetDataValidationErrorStyle)
      : 'stop'

  const promptTitleRaw = getAttrLocal(dvEl, 'promptTitle')
  const promptRaw = getAttrLocal(dvEl, 'prompt')
  const errorTitleRaw = getAttrLocal(dvEl, 'errorTitle')
  const errorRaw = getAttrLocal(dvEl, 'error')

  const f1El = findChildLocal(dvEl, 'formula1')
  const f2El = findChildLocal(dvEl, 'formula2')
  const formula1 = normalizeDvFormulaText(
    f1El ? getText(isX14 ? (findChildLocal(f1El, 'f') ?? f1El) : f1El) : undefined
  )
  const formula2 = normalizeDvFormulaText(
    f2El ? getText(isX14 ? (findChildLocal(f2El, 'f') ?? f2El) : f2El) : undefined
  )

  const rule: SpreadsheetDataValidationRule = {
    ranges,
    type,
    allowBlank
  }
  if (operator !== undefined) rule.operator = operator
  if (formula1 !== undefined) rule.formula1 = formula1
  if (formula2 !== undefined) rule.formula2 = formula2
  if (showDropDown !== undefined) rule.showDropDown = showDropDown
  if (showInputMessage) rule.showInputMessage = true
  if (promptTitleRaw !== undefined) rule.promptTitle = decodeXstring(promptTitleRaw)
  if (promptRaw !== undefined) rule.prompt = decodeXstring(promptRaw)
  rule.showErrorMessage = showErrorMessage
  if (showErrorMessage || rawErrStyle !== undefined) rule.errorStyle = errorStyle
  if (errorTitleRaw !== undefined) rule.errorTitle = decodeXstring(errorTitleRaw)
  if (errorRaw !== undefined) rule.error = decodeXstring(errorRaw)

  return rule
}

function parseWorksheetDataValidations(
  wsRoot: XmlElement
): SpreadsheetDataValidationRule[] | undefined {
  const rules: SpreadsheetDataValidationRule[] = []

  const dvsEl = findChildLocal(wsRoot, 'dataValidations')
  if (dvsEl !== undefined) {
    for (const dvEl of findChildrenLocal(dvsEl, 'dataValidation')) {
      const parsed = parseSingleDataValidationElement(dvEl, false)
      if (parsed) rules.push(parsed)
    }
  }

  const extLstEl = findChildLocal(wsRoot, 'extLst')
  if (extLstEl !== undefined) {
    const targetUriUpper = X14_DATA_VALIDATIONS_EXT_URI.toUpperCase()
    for (const extEl of findChildrenLocal(extLstEl, 'ext')) {
      const uri = getAttrLocal(extEl, 'uri')?.toUpperCase()
      const x14Dvs = findChildLocal(extEl, 'dataValidations')
      if (x14Dvs === undefined && uri !== targetUriUpper) continue
      if (x14Dvs === undefined) continue
      for (const dvEl of findChildrenLocal(x14Dvs, 'dataValidation')) {
        const parsed = parseSingleDataValidationElement(dvEl, true)
        if (parsed) rules.push(parsed)
      }
    }
  }

  return rules.length > 0 ? rules : undefined
}

function parseOoxmlCustomCriterion(customEl: XmlElement): SpreadsheetFilterCriterion | null {
  const op = getAttrLocal(customEl, 'operator') ?? 'equal'
  const val = getAttrLocal(customEl, 'val') ?? ''
  if (op === 'equal' || op === 'notEqual') {
    const negated = op === 'notEqual'
    if (val.startsWith('*') && val.endsWith('*') && val.length >= 2) {
      return { op: negated ? 'notContains' : 'contains', value: val.slice(1, -1) }
    }
    if (!negated && val.endsWith('*') && !val.startsWith('*')) {
      return { op: 'beginsWith', value: val.slice(0, -1) }
    }
    if (!negated && val.startsWith('*') && !val.endsWith('*')) {
      return { op: 'endsWith', value: val.slice(1) }
    }
    return { op: negated ? 'notEquals' : 'equals', value: val }
  }
  if (op === 'greaterThan') return { op: 'gt', value: val }
  if (op === 'greaterThanOrEqual') return { op: 'gte', value: val }
  if (op === 'lessThan') return { op: 'lt', value: val }
  if (op === 'lessThanOrEqual') return { op: 'lte', value: val }
  return null
}

function parseWorksheetAutoFilter(wsRoot: XmlElement): SpreadsheetAutoFilter | undefined {
  const afEl = findChildLocal(wsRoot, 'autoFilter')
  if (afEl === undefined) return undefined
  const refAttr = getAttrLocal(afEl, 'ref')
  if (refAttr === undefined) return undefined
  const parsedRange = parseRangeA1(refAttr)
  if (parsedRange === null) return undefined

  const columns: Record<number, SpreadsheetColumnFilter> = {}
  for (const fcEl of findChildrenLocal(afEl, 'filterColumn')) {
    const colIdRaw = getAttrLocal(fcEl, 'colId')
    if (colIdRaw === undefined) continue
    const colId = Number.parseInt(colIdRaw, 10)
    if (!Number.isInteger(colId) || colId < 0) continue
    const sheetCol = parsedRange.startCol + colId
    if (sheetCol > parsedRange.endCol) continue

    const filtersEl = findChildLocal(fcEl, 'filters')
    if (filtersEl !== undefined) {
      const values: string[] = []
      if (parseOoxmlBool(getAttrLocal(filtersEl, 'blank'), false)) {
        values.push('')
      }
      for (const fEl of findChildrenLocal(filtersEl, 'filter')) {
        const val = getAttrLocal(fEl, 'val')
        if (val !== undefined) values.push(decodeXstring(val))
      }
      columns[sheetCol] = { kind: 'values', values }
      continue
    }

    const customFiltersEl = findChildLocal(fcEl, 'customFilters')
    if (customFiltersEl !== undefined) {
      const items = findChildrenLocal(customFiltersEl, 'customFilter')
        .map(parseOoxmlCustomCriterion)
        .filter((c): c is SpreadsheetFilterCriterion => c !== null)
      if (items.length > 0) {
        const andAttr = getAttrLocal(customFiltersEl, 'and')
        const logic =
          andAttr !== undefined
            ? parseOoxmlBool(andAttr, false)
              ? 'and'
              : 'or'
            : items.length === 1
              ? 'and'
              : 'or'
        // Recognize standard Excel `between` (gte AND lte).
        if (
          logic === 'and' &&
          items.length === 2 &&
          items[0]!.op === 'gte' &&
          items[1]!.op === 'lte'
        ) {
          columns[sheetCol] = {
            kind: 'condition',
            logic: 'and',
            first: { op: 'between', value: items[0]!.value, value2: items[1]!.value }
          }
        } else {
          columns[sheetCol] = {
            kind: 'condition',
            logic,
            first: items[0]!,
            ...(items[1] ? { second: items[1] } : {})
          }
        }
      }
      continue
    }

    const top10El = findChildLocal(fcEl, 'top10')
    if (top10El !== undefined) {
      const isTop = parseOoxmlBool(getAttrLocal(top10El, 'top'), true)
      const isPercent = parseOoxmlBool(getAttrLocal(top10El, 'percent'), false)
      const val = getAttrLocal(top10El, 'val') ?? '10'
      columns[sheetCol] = {
        kind: 'condition',
        logic: 'and',
        first: {
          op: isTop ? 'topN' : 'bottomN',
          value: val,
          value2: isPercent ? 'percent' : 'items'
        }
      }
      continue
    }

    const dynamicEl = findChildLocal(fcEl, 'dynamicFilter')
    if (dynamicEl !== undefined) {
      const dynType = getAttrLocal(dynamicEl, 'type')
      if (dynType === 'aboveAverage' || dynType === 'belowAverage') {
        columns[sheetCol] = {
          kind: 'condition',
          logic: 'and',
          first: { op: dynType }
        }
      }
    }
  }

  let sort: SpreadsheetAutoFilter['sort']
  const sortStateEl = findChildLocal(afEl, 'sortState')
  if (sortStateEl !== undefined) {
    const condEl = findChildLocal(sortStateEl, 'sortCondition')
    const condRef = getAttrLocal(condEl, 'ref')
    const condRange = condRef ? parseRangeA1(condRef) : null
    if (condRange) {
      const descending = parseOoxmlBool(getAttrLocal(condEl, 'descending'), false)
      sort = {
        col: condRange.startCol,
        kind: 'value',
        direction: descending ? 'desc' : 'asc'
      }
    }
  }

  return {
    range: parsedRange,
    columns,
    ...(sort ? { sort } : {})
  }
}

/** Parses an `.xlsx` buffer natively using our zero-dependency OOXML ZIP + XML layer. */
export function readXlsxWorkbook(buf: Buffer): XlsxReadResult {
  const zip = ZipArchive.fromBuffer(buf)

  const warnings: OfficeFormatWarning[] = []
  const seenWarnings = new Set<string>()
  const addWarning = (code: string, message: string): void => {
    if (!seenWarnings.has(code)) {
      seenWarnings.add(code)
      warnings.push({ code, message })
    }
  }

  // Validate [Content_Types].xml if present.
  parseXmlIfPresent(zip, '[Content_Types].xml')

  const workbookPath = findWorkbookPath(zip)
  const workbookRoot = parseXmlIfPresent(zip, workbookPath)
  if (workbookRoot === null) {
    throw new Error(`Invalid .xlsx archive: missing workbook XML at "${workbookPath}"`)
  }

  const workbookPr = findChildLocal(workbookRoot, 'workbookPr')
  const date1904 = parseOoxmlBool(getAttrLocal(workbookPr, 'date1904'), false)

  const bookViews = findChildLocal(workbookRoot, 'bookViews')
  const workbookView = findChildLocal(bookViews, 'workbookView')
  const activeTabRaw = getAttrLocal(workbookView, 'activeTab')
  const rawActiveTab = activeTabRaw !== undefined ? Number.parseInt(activeTabRaw, 10) : 0

  // Parse workbook relationships.
  const relsById = new Map<string, OoxmlRelationship>()
  let stylesPath: string | undefined
  let sharedStringsPath: string | undefined
  let themePath: string | undefined

  const wbRelsRoot = parseXmlIfPresent(zip, relsPathForPart(workbookPath))
  if (wbRelsRoot !== null) {
    for (const rel of parseRelationships(wbRelsRoot)) {
      relsById.set(rel.id, rel)
      if (isRelType(rel.type, 'styles')) {
        stylesPath = resolveOoxmlTarget(workbookPath, rel.target)
      } else if (isRelType(rel.type, 'sharedStrings')) {
        sharedStringsPath = resolveOoxmlTarget(workbookPath, rel.target)
      } else if (isRelType(rel.type, 'theme')) {
        themePath = resolveOoxmlTarget(workbookPath, rel.target)
      }
    }
  }

  if (stylesPath === undefined && zip.has('xl/styles.xml')) {
    stylesPath = 'xl/styles.xml'
  }
  if (sharedStringsPath === undefined && zip.has('xl/sharedStrings.xml')) {
    sharedStringsPath = 'xl/sharedStrings.xml'
  }
  if (themePath === undefined && zip.has('xl/theme/theme1.xml')) {
    themePath = 'xl/theme/theme1.xml'
  }

  const themeColors = parseThemeColors(
    themePath !== undefined ? parseXmlIfPresent(zip, themePath) : null
  )
  const styleBook = StyleBook.fromXml(
    stylesPath !== undefined ? parseXmlIfPresent(zip, stylesPath) : null,
    themeColors
  )
  const sharedStrings =
    sharedStringsPath !== undefined ? parseSharedStrings(zip.readText(sharedStringsPath)) : []

  // Parse worksheets in workbook tab order.
  const sheets: SpreadsheetSheetData[] = []
  const xmlSheetIndexToParsedIndex = new Map<number, number>()
  const chartAudit: ChartAuditState = {
    nextChartSeq: 1,
    hasUnsupportedCharts: false,
    hasNonChartDrawings: false,
    parsedChartPaths: new Set<string>(),
    parsedDrawingPaths: new Set<string>()
  }
  const sheetsEl = findChildLocal(workbookRoot, 'sheets')
  const sheetEls = findChildrenLocal(sheetsEl, 'sheet')

  for (let i = 0; i < sheetEls.length; i += 1) {
    const sheetEl = sheetEls[i]!
    const sheetName = getAttrLocal(sheetEl, 'name') ?? `Sheet${i + 1}`
    const rId = getAttrLocal(sheetEl, 'id')
    const rel = rId !== undefined ? relsById.get(rId) : undefined

    if (rel !== undefined && isRelType(rel.type, 'chartsheet')) {
      addWarning('charts', 'Workbook contains charts that are not shown in the editor.')
      continue
    }

    const targetPath =
      rel !== undefined
        ? resolveOoxmlTarget(workbookPath, rel.target)
        : `xl/worksheets/sheet${i + 1}.xml`

    xmlSheetIndexToParsedIndex.set(i, sheets.length)
    const wsRoot = parseXmlIfPresent(zip, targetPath)
    if (wsRoot === null) {
      sheets.push(createEmptySheetData(sheetName))
      continue
    }

    sheets.push(
      parseWorksheet(
        wsRoot,
        sheetName,
        sharedStrings,
        styleBook,
        date1904,
        zip,
        targetPath,
        chartAudit
      )
    )
  }

  detectArchiveWarnings(zip, addWarning, chartAudit)

  if (sheets.length === 0) {
    sheets.push(createEmptySheetData('Sheet1'))
  }

  // Parse workbook & sheet-scoped <definedNames>.
  const definedNames: SpreadsheetDefinedName[] = []
  const definedNamesEl = findChildLocal(workbookRoot, 'definedNames')
  for (const dnEl of findChildrenLocal(definedNamesEl, 'definedName')) {
    const name = getAttrLocal(dnEl, 'name')?.trim()
    if (!name) continue
    const formula = decodeXstring(getText(dnEl)).trim().replace(/^=/, '')
    const localSheetIdRaw = getAttrLocal(dnEl, 'localSheetId')
    let localSheetId: number | undefined
    if (localSheetIdRaw !== undefined && localSheetIdRaw.trim().length > 0) {
      const parsedId = Number.parseInt(localSheetIdRaw, 10)
      if (!Number.isInteger(parsedId) || parsedId < 0) continue
      const mapped = xmlSheetIndexToParsedIndex.get(parsedId)
      if (mapped === undefined) {
        // Scoped to a non-worksheet (e.g. chartsheet): preserved directly by xlsx/writer.ts on patch.
        continue
      }
      localSheetId = mapped
    }
    const comment = getAttrLocal(dnEl, 'comment')
    const hidden = parseOoxmlBool(getAttrLocal(dnEl, 'hidden'), false)
    const ooxmlAttrs: Record<string, string> = {}
    for (const [attrKey, attrVal] of Object.entries(dnEl.attrs)) {
      const localAttr = getLocalName(attrKey)
      if (
        localAttr === 'name' ||
        localAttr === 'localSheetId' ||
        localAttr === 'comment' ||
        localAttr === 'hidden'
      ) {
        continue
      }
      ooxmlAttrs[attrKey] = attrVal
    }
    definedNames.push({
      name,
      formula,
      ...(localSheetId !== undefined ? { localSheetId } : {}),
      ...(comment !== undefined && comment.length > 0 ? { comment } : {}),
      ...(hidden ? { hidden: true } : {}),
      ...(Object.keys(ooxmlAttrs).length > 0 ? { ooxmlAttrs } : {})
    })
  }

  const activeSheetIndex =
    Number.isInteger(rawActiveTab) && rawActiveTab >= 0 && rawActiveTab < sheets.length
      ? rawActiveTab
      : 0

  return {
    workbook: {
      sheets,
      activeSheetIndex,
      ...(definedNames.length > 0 ? { definedNames } : {})
    },
    warnings
  }
}
