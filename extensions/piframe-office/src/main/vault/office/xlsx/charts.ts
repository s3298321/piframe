/**
 * Native zero-dependency OOXML DrawingML (`xl/drawings/drawing*.xml`) and
 * ChartML (`xl/charts/chart*.xml`) parser and serializer.
 */

import { EMU_PER_PX, resolveChartData } from '../../../../core/spreadsheet/charts'
import type {
  SpreadsheetChart,
  SpreadsheetChartAnchor,
  SpreadsheetChartGrouping,
  SpreadsheetChartLegendPosition,
  SpreadsheetChartSeries,
  SpreadsheetChartType,
  SpreadsheetWorkbookData
} from '../../../../shared/types'
import {
  type XmlElement,
  type XmlNode,
  type ZipArchive,
  childElements,
  el,
  getLocalName,
  getText,
  parseXml
} from '../ooxml'

function cloneXmlNode(node: XmlNode): XmlNode {
  if (node.type === 'text') return { type: 'text', text: node.text }
  return cloneElement(node)
}

function cloneElement(element: XmlElement): XmlElement {
  return {
    type: 'element',
    name: element.name,
    attrs: { ...element.attrs },
    children: element.children.map(cloneXmlNode)
  }
}
import {
  NS_CHART,
  NS_DRAWINGML,
  NS_OFFICE_RELS,
  NS_SPREADSHEET_DRAWING,
  findChildLocal,
  findChildrenLocal,
  getAttrLocal,
  isRelType,
  parseOoxmlBool,
  parseRelationships,
  relsPathForPart,
  resolveOoxmlTarget
} from './types'

export interface ParsedWorksheetChartsResult {
  charts: SpreadsheetChart[]
  hasUnsupportedCharts: boolean
  hasNonChartDrawings: boolean
  parsedChartPaths: Set<string>
  parsedDrawingPaths: Set<string>
}

const DEFAULT_COL_PX = 100
const DEFAULT_ROW_PX = 26

const SUPPORTED_PLOT_ELEMENTS = new Set([
  'barChart',
  'lineChart',
  'areaChart',
  'pieChart',
  'doughnutChart',
  'scatterChart'
])

const UNSUPPORTED_PLOT_ELEMENTS = new Set([
  'bar3DChart',
  'line3DChart',
  'area3DChart',
  'pie3DChart',
  'ofPieChart',
  'radarChart',
  'surfaceChart',
  'surface3DChart',
  'bubbleChart',
  'stockChart'
])

function emuToPx(raw: string | undefined): number {
  const n = Number.parseFloat(raw ?? '')
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.round(n / EMU_PER_PX))
}

function pxToEmu(px: number): number {
  return Math.max(0, Math.round(px * EMU_PER_PX))
}

function parseIntAttrOrText(parent: XmlElement | undefined, childName: string, fallback = 0): number {
  const child = findChildLocal(parent, childName)
  if (!child) return fallback
  const n = Number.parseInt(getText(child).trim(), 10)
  return Number.isFinite(n) ? Math.max(0, n) : fallback
}

function parseAnchorElement(anchorEl: XmlElement): SpreadsheetChartAnchor {
  const local = getLocalName(anchorEl.name)
  if (local === 'twoCellAnchor') {
    const fromEl = findChildLocal(anchorEl, 'from')
    const toEl = findChildLocal(anchorEl, 'to')
    const fromCol = parseIntAttrOrText(fromEl, 'col', 0)
    const fromRow = parseIntAttrOrText(fromEl, 'row', 0)
    const fromColOffPx = emuToPx(getText(findChildLocal(fromEl, 'colOff') ?? el('x')))
    const fromRowOffPx = emuToPx(getText(findChildLocal(fromEl, 'rowOff') ?? el('x')))
    const toCol = Math.max(fromCol, parseIntAttrOrText(toEl, 'col', fromCol + 5))
    const toRow = Math.max(fromRow, parseIntAttrOrText(toEl, 'row', fromRow + 12))
    const toColOffPx = emuToPx(getText(findChildLocal(toEl, 'colOff') ?? el('x')))
    const toRowOffPx = emuToPx(getText(findChildLocal(toEl, 'rowOff') ?? el('x')))
    return {
      fromCol,
      fromRow,
      fromColOffPx,
      fromRowOffPx,
      toCol,
      toRow,
      toColOffPx,
      toRowOffPx
    }
  }

  if (local === 'oneCellAnchor') {
    const fromEl = findChildLocal(anchorEl, 'from')
    const extEl = findChildLocal(anchorEl, 'ext')
    const fromCol = parseIntAttrOrText(fromEl, 'col', 0)
    const fromRow = parseIntAttrOrText(fromEl, 'row', 0)
    const fromColOffPx = emuToPx(getText(findChildLocal(fromEl, 'colOff') ?? el('x')))
    const fromRowOffPx = emuToPx(getText(findChildLocal(fromEl, 'rowOff') ?? el('x')))
    const wPx = Math.max(220, emuToPx(getAttrLocal(extEl, 'cx')))
    const hPx = Math.max(160, emuToPx(getAttrLocal(extEl, 'cy')))
    const totalX = fromColOffPx + wPx
    const totalY = fromRowOffPx + hPx
    const extraCols = Math.floor(totalX / DEFAULT_COL_PX)
    const extraRows = Math.floor(totalY / DEFAULT_ROW_PX)
    return {
      fromCol,
      fromRow,
      fromColOffPx,
      fromRowOffPx,
      toCol: fromCol + extraCols,
      toRow: fromRow + extraRows,
      toColOffPx: totalX - extraCols * DEFAULT_COL_PX,
      toRowOffPx: totalY - extraRows * DEFAULT_ROW_PX
    }
  }

  // absoluteAnchor fallback
  const posEl = findChildLocal(anchorEl, 'pos')
  const extEl = findChildLocal(anchorEl, 'ext')
  const xPx = emuToPx(getAttrLocal(posEl, 'x'))
  const yPx = emuToPx(getAttrLocal(posEl, 'y'))
  const wPx = Math.max(220, emuToPx(getAttrLocal(extEl, 'cx')))
  const hPx = Math.max(160, emuToPx(getAttrLocal(extEl, 'cy')))
  const fromCol = Math.floor(xPx / DEFAULT_COL_PX)
  const fromRow = Math.floor(yPx / DEFAULT_ROW_PX)
  const toCol = Math.floor((xPx + wPx) / DEFAULT_COL_PX)
  const toRow = Math.floor((yPx + hPx) / DEFAULT_ROW_PX)
  return {
    fromCol,
    fromRow,
    fromColOffPx: xPx - fromCol * DEFAULT_COL_PX,
    fromRowOffPx: yPx - fromRow * DEFAULT_ROW_PX,
    toCol: Math.max(fromCol, toCol),
    toRow: Math.max(fromRow, toRow),
    toColOffPx: xPx + wPx - toCol * DEFAULT_COL_PX,
    toRowOffPx: yPx + hPx - toRow * DEFAULT_ROW_PX
  }
}

function findChartRelIdInAnchor(anchorEl: XmlElement): { relId: string; isChartEx: boolean } | null {
  const frameEl = findChildLocal(anchorEl, 'graphicFrame')
  if (!frameEl) return null
  const graphicEl = findChildLocal(frameEl, 'graphic')
  const dataEl = findChildLocal(graphicEl, 'graphicData')
  if (!dataEl) return null
  for (const child of childElements(dataEl)) {
    const local = getLocalName(child.name)
    if (local === 'chart') {
      const relId = getAttrLocal(child, 'id')
      if (relId) {
        const uri = (getAttrLocal(dataEl, 'uri') ?? '').toLowerCase()
        const isChartEx = uri.includes('chartex') || child.name.toLowerCase().startsWith('cx:')
        return { relId, isChartEx }
      }
    }
  }
  return null
}

function extractTextFromRichEl(richEl: XmlElement | undefined): string | undefined {
  if (!richEl) return undefined
  const parts: string[] = []
  for (const p of findChildrenLocal(richEl, 'p')) {
    let line = ''
    for (const child of childElements(p)) {
      const local = getLocalName(child.name)
      if (local === 'r' || local === 'fld') {
        const t = findChildLocal(child, 't')
        if (t) line += getText(t)
      }
    }
    if (line.length > 0) parts.push(line)
  }
  const joined = parts.join('\n').trim()
  return joined.length > 0 ? joined : undefined
}

function extractChartTitleText(titleEl: XmlElement | undefined): string | undefined {
  if (!titleEl) return undefined
  const txEl = findChildLocal(titleEl, 'tx')
  if (!txEl) return undefined
  const richEl = findChildLocal(txEl, 'rich')
  const richText = extractTextFromRichEl(richEl)
  if (richText) return richText
  const strRefEl = findChildLocal(txEl, 'strRef')
  const strCacheEl = findChildLocal(strRefEl, 'strCache')
  if (strCacheEl) {
    const vals = findChildrenLocal(strCacheEl, 'pt')
      .map((pt) => getText(findChildLocal(pt, 'v') ?? el('v')))
      .filter((v) => v.length > 0)
    if (vals.length > 0) return vals.join(' ').trim()
  }
  return undefined
}

function parseStrCache(cacheEl: XmlElement | undefined): string[] | undefined {
  if (!cacheEl) return undefined
  const pts = findChildrenLocal(cacheEl, 'pt')
  if (pts.length === 0) return undefined
  const ptCountRaw = getAttrLocal(findChildLocal(cacheEl, 'ptCount'), 'val')
  const ptCount = ptCountRaw !== undefined ? Number.parseInt(ptCountRaw, 10) : pts.length
  const len = Number.isInteger(ptCount) && ptCount > 0 ? Math.max(ptCount, pts.length) : pts.length
  const out = Array<string>(len).fill('')
  for (let i = 0; i < pts.length; i++) {
    const pt = pts[i]!
    const idxRaw = getAttrLocal(pt, 'idx')
    const idx = idxRaw !== undefined ? Number.parseInt(idxRaw, 10) : i
    if (Number.isInteger(idx) && idx >= 0 && idx < out.length) {
      out[idx] = getText(findChildLocal(pt, 'v') ?? el('v'))
    }
  }
  return out
}

function parseNumCache(cacheEl: XmlElement | undefined): Array<number | null> | undefined {
  if (!cacheEl) return undefined
  const pts = findChildrenLocal(cacheEl, 'pt')
  if (pts.length === 0) return undefined
  const ptCountRaw = getAttrLocal(findChildLocal(cacheEl, 'ptCount'), 'val')
  const ptCount = ptCountRaw !== undefined ? Number.parseInt(ptCountRaw, 10) : pts.length
  const len = Number.isInteger(ptCount) && ptCount > 0 ? Math.max(ptCount, pts.length) : pts.length
  const out = Array<number | null>(len).fill(null)
  for (let i = 0; i < pts.length; i++) {
    const pt = pts[i]!
    const idxRaw = getAttrLocal(pt, 'idx')
    const idx = idxRaw !== undefined ? Number.parseInt(idxRaw, 10) : i
    if (Number.isInteger(idx) && idx >= 0 && idx < out.length) {
      const raw = getText(findChildLocal(pt, 'v') ?? el('v')).trim()
      const num = Number(raw)
      out[idx] = raw.length > 0 && Number.isFinite(num) ? num : null
    }
  }
  return out
}

function extractSeriesColor(serEl: XmlElement): string | undefined {
  const spPr = findChildLocal(serEl, 'spPr')
  if (!spPr) return undefined
  const solidFill = findChildLocal(spPr, 'solidFill')
  const lnSolidFill = findChildLocal(findChildLocal(spPr, 'ln'), 'solidFill')
  const srgb =
    findChildLocal(solidFill, 'srgbClr') ?? findChildLocal(lnSolidFill, 'srgbClr')
  const val = getAttrLocal(srgb, 'val')?.trim()
  if (val && /^[0-9A-Fa-f]{6}$/.test(val)) {
    return `#${val.toUpperCase()}`
  }
  return undefined
}

function parseSeriesElement(
  serEl: XmlElement,
  seq: number,
  plotLocal: string,
  comboSeriesType?: 'column' | 'line' | 'area'
): { series: SpreadsheetChartSeries; hasDataLabels: boolean } {
  const txEl = findChildLocal(serEl, 'tx')
  const txStrRef = findChildLocal(txEl, 'strRef')
  const nameFormulaRaw = txStrRef ? getText(findChildLocal(txStrRef, 'f') ?? el('f')).trim() : ''
  const txCache = parseStrCache(findChildLocal(txStrRef, 'strCache'))
  const txLiteral = findChildLocal(txEl, 'v') ? getText(findChildLocal(txEl, 'v')!).trim() : undefined
  const name = txLiteral || (txCache && txCache[0] ? txCache[0] : undefined)

  let categoriesFormula: string | undefined
  let cachedCategories: string[] | undefined
  let valuesFormula: string | undefined
  let cachedValues: Array<number | null> | undefined
  let xValuesFormula: string | undefined
  let cachedXValues: Array<number | null> | undefined

  if (plotLocal === 'scatterChart') {
    const xValEl = findChildLocal(serEl, 'xVal')
    const xNumRef = findChildLocal(xValEl, 'numRef')
    const xStrRef = findChildLocal(xValEl, 'strRef')
    const xf = getText(findChildLocal(xNumRef ?? xStrRef, 'f') ?? el('f')).trim()
    if (xf) xValuesFormula = xf
    cachedXValues =
      parseNumCache(findChildLocal(xNumRef, 'numCache')) ??
      parseNumCache(findChildLocal(xValEl, 'numLit'))

    const yValEl = findChildLocal(serEl, 'yVal')
    const yNumRef = findChildLocal(yValEl, 'numRef')
    const yf = getText(findChildLocal(yNumRef, 'f') ?? el('f')).trim()
    if (yf) valuesFormula = yf
    cachedValues =
      parseNumCache(findChildLocal(yNumRef, 'numCache')) ??
      parseNumCache(findChildLocal(yValEl, 'numLit'))
  } else {
    const catEl = findChildLocal(serEl, 'cat')
    const catStrRef = findChildLocal(catEl, 'strRef')
    const catNumRef = findChildLocal(catEl, 'numRef')
    const catMulti = findChildLocal(catEl, 'multiLvlStrRef')
    const cf = getText(findChildLocal(catStrRef ?? catNumRef ?? catMulti, 'f') ?? el('f')).trim()
    if (cf) categoriesFormula = cf
    const strCache =
      parseStrCache(findChildLocal(catStrRef, 'strCache')) ??
      parseStrCache(findChildLocal(catEl, 'strLit'))
    if (strCache) {
      cachedCategories = strCache
    } else {
      const numCache =
        parseNumCache(findChildLocal(catNumRef, 'numCache')) ??
        parseNumCache(findChildLocal(catEl, 'numLit'))
      if (numCache) cachedCategories = numCache.map((v) => (v === null ? '' : String(v)))
    }

    const valEl = findChildLocal(serEl, 'val')
    const valNumRef = findChildLocal(valEl, 'numRef')
    const vf = getText(findChildLocal(valNumRef, 'f') ?? el('f')).trim()
    if (vf) valuesFormula = vf
    cachedValues =
      parseNumCache(findChildLocal(valNumRef, 'numCache')) ??
      parseNumCache(findChildLocal(valEl, 'numLit'))
  }

  const color = extractSeriesColor(serEl)
  const smoothEl = findChildLocal(serEl, 'smooth')
  const smooth = smoothEl !== undefined ? parseOoxmlBool(getAttrLocal(smoothEl, 'val'), true) : undefined
  const markerEl = findChildLocal(serEl, 'marker')
  const markerSym = getAttrLocal(findChildLocal(markerEl, 'symbol'), 'val')?.toLowerCase()
  const showMarkers =
    markerSym === 'none'
      ? false
      : markerSym !== undefined
        ? true
        : undefined
  const dLblsEl = findChildLocal(serEl, 'dLbls')
  const serShowVal = findChildLocal(dLblsEl, 'showVal')
  const hasDataLabels =
    serShowVal !== undefined && parseOoxmlBool(getAttrLocal(serShowVal, 'val'), false)

  return {
    series: {
      id: `s-${seq}`,
      ...(name ? { name } : {}),
      ...(nameFormulaRaw ? { nameFormula: nameFormulaRaw } : {}),
      ...(categoriesFormula ? { categoriesFormula } : {}),
      ...(valuesFormula ? { valuesFormula } : {}),
      ...(xValuesFormula ? { xValuesFormula } : {}),
      ...(comboSeriesType ? { chartType: comboSeriesType } : {}),
      ...(color ? { color } : {}),
      ...(smooth !== undefined ? { smooth } : {}),
      ...(showMarkers !== undefined ? { showMarkers } : {}),
      ...(cachedCategories ? { cachedCategories } : {}),
      ...(cachedValues ? { cachedValues } : {}),
      ...(cachedXValues ? { cachedXValues } : {})
    },
    hasDataLabels
  }
}

function parseGroupingAttr(plotEl: XmlElement, fallback?: SpreadsheetChartGrouping): SpreadsheetChartGrouping | undefined {
  const val = getAttrLocal(findChildLocal(plotEl, 'grouping'), 'val')
  if (val === 'clustered' || val === 'stacked' || val === 'percentStacked' || val === 'standard') {
    return val
  }
  return fallback
}

function parseLegendPos(chartEl: XmlElement): SpreadsheetChartLegendPosition {
  const legendEl = findChildLocal(chartEl, 'legend')
  if (!legendEl) return 'none'
  const pos = getAttrLocal(findChildLocal(legendEl, 'legendPos'), 'val')
  if (pos === 't') return 'top'
  if (pos === 'b') return 'bottom'
  if (pos === 'l') return 'left'
  if (pos === 'r' || pos === 'tr') return 'right'
  return 'bottom'
}

function parseSingleChartXml(
  chartRoot: XmlElement,
  chartId: string,
  anchor: SpreadsheetChartAnchor,
  sourcePath: string,
  isChartEx: boolean
): SpreadsheetChart {
  if (isChartEx) {
    return {
      id: chartId,
      type: 'column',
      anchor,
      series: [],
      unsupportedType: 'chartEx',
      ooxmlSourcePath: sourcePath,
      ooxmlModified: false
    }
  }

  const chartEl = findChildLocal(chartRoot, 'chart')
  if (!chartEl) {
    return {
      id: chartId,
      type: 'column',
      anchor,
      series: [],
      unsupportedType: 'unknownChart',
      ooxmlSourcePath: sourcePath,
      ooxmlModified: false
    }
  }

  const title = extractChartTitleText(findChildLocal(chartEl, 'title'))
  const legendPosition = parseLegendPos(chartEl)
  const plotVisOnlyEl = findChildLocal(chartEl, 'plotVisOnly')
  const plotVisibleOnly =
    plotVisOnlyEl !== undefined ? parseOoxmlBool(getAttrLocal(plotVisOnlyEl, 'val'), true) : true

  const plotAreaEl = findChildLocal(chartEl, 'plotArea')
  const supportedPlots: XmlElement[] = []
  let unsupportedLocal: string | undefined

  if (plotAreaEl) {
    for (const child of childElements(plotAreaEl)) {
      const local = getLocalName(child.name)
      if (SUPPORTED_PLOT_ELEMENTS.has(local)) {
        supportedPlots.push(child)
      } else if (UNSUPPORTED_PLOT_ELEMENTS.has(local)) {
        unsupportedLocal = local
      }
    }
  }

  if (supportedPlots.length === 0 || unsupportedLocal !== undefined) {
    return {
      id: chartId,
      type: 'column',
      ...(title ? { title } : {}),
      anchor,
      series: [],
      legendPosition,
      plotVisibleOnly,
      unsupportedType: unsupportedLocal ?? 'unknownChart',
      ooxmlSourcePath: sourcePath,
      ooxmlModified: false
    }
  }

  // Axis titles & gridlines
  const catAxEls = findChildrenLocal(plotAreaEl, 'catAx')
  const valAxEls = findChildrenLocal(plotAreaEl, 'valAx')
  const xAxisTitle = extractChartTitleText(findChildLocal(catAxEls[0] ?? valAxEls[0], 'title'))
  const yAxisTitle = extractChartTitleText(
    findChildLocal(valAxEls[catAxEls.length > 0 ? 0 : 1], 'title')
  )
  const hasMajorGridlines = valAxEls.some((ax) => findChildLocal(ax, 'majorGridlines') !== undefined)

  // Determine overall chart type & parse series
  let chartType: SpreadsheetChartType = 'column'
  let grouping: SpreadsheetChartGrouping | undefined
  const series: SpreadsheetChartSeries[] = []
  let showDataLabels = false
  let serSeq = 1

  if (supportedPlots.length > 1) {
    chartType = 'combo'
    grouping = 'clustered'
    for (const plotEl of supportedPlots) {
      const local = getLocalName(plotEl.name)
      const serType: 'column' | 'line' | 'area' =
        local === 'lineChart' ? 'line' : local === 'areaChart' ? 'area' : 'column'
      const plotDLbls = findChildLocal(plotEl, 'dLbls')
      if (
        plotDLbls &&
        parseOoxmlBool(getAttrLocal(findChildLocal(plotDLbls, 'showVal'), 'val'), false)
      ) {
        showDataLabels = true
      }
      for (const serEl of findChildrenLocal(plotEl, 'ser')) {
        const parsed = parseSeriesElement(serEl, serSeq++, local, serType)
        series.push(parsed.series)
        if (parsed.hasDataLabels) showDataLabels = true
      }
    }
  } else {
    const plotEl = supportedPlots[0]!
    const local = getLocalName(plotEl.name)
    if (local === 'barChart') {
      const barDir = getAttrLocal(findChildLocal(plotEl, 'barDir'), 'val')
      chartType = barDir === 'bar' ? 'bar' : 'column'
      grouping = parseGroupingAttr(plotEl, 'clustered')
    } else if (local === 'lineChart') {
      chartType = 'line'
      grouping = parseGroupingAttr(plotEl, 'standard')
    } else if (local === 'areaChart') {
      chartType = 'area'
      grouping = parseGroupingAttr(plotEl, 'standard')
    } else if (local === 'pieChart') {
      chartType = 'pie'
    } else if (local === 'doughnutChart') {
      chartType = 'doughnut'
    } else if (local === 'scatterChart') {
      chartType = 'scatter'
    }

    const plotDLbls = findChildLocal(plotEl, 'dLbls')
    if (
      plotDLbls &&
      parseOoxmlBool(getAttrLocal(findChildLocal(plotDLbls, 'showVal'), 'val'), false)
    ) {
      showDataLabels = true
    }

    for (const serEl of findChildrenLocal(plotEl, 'ser')) {
      const parsed = parseSeriesElement(serEl, serSeq++, local)
      series.push(parsed.series)
      if (parsed.hasDataLabels) showDataLabels = true
    }
  }

  return {
    id: chartId,
    type: chartType,
    ...(grouping ? { grouping } : {}),
    ...(title ? { title } : {}),
    anchor,
    series,
    legendPosition,
    ...(xAxisTitle ? { xAxisTitle } : {}),
    ...(yAxisTitle ? { yAxisTitle } : {}),
    showGridlines: chartType === 'pie' || chartType === 'doughnut' ? false : hasMajorGridlines,
    showDataLabels,
    plotVisibleOnly,
    ooxmlSourcePath: sourcePath,
    ooxmlModified: false
  }
}

/** Parse all embedded charts attached to a worksheet via `<drawing r:id="..."/>`. */
export function parseWorksheetCharts(
  wsRoot: XmlElement,
  wsPartPath: string,
  zip: ZipArchive,
  startChartSeq: number
): ParsedWorksheetChartsResult {
  const charts: SpreadsheetChart[] = []
  const parsedChartPaths = new Set<string>()
  const parsedDrawingPaths = new Set<string>()
  let hasUnsupportedCharts = false
  let hasNonChartDrawings = false
  let seq = startChartSeq

  const drawingEls = findChildrenLocal(wsRoot, 'drawing')
  if (drawingEls.length === 0) {
    return { charts, hasUnsupportedCharts, hasNonChartDrawings, parsedChartPaths, parsedDrawingPaths }
  }

  const wsRelsText = zip.readText(relsPathForPart(wsPartPath))
  if (!wsRelsText || wsRelsText.trim().length === 0) {
    return { charts, hasUnsupportedCharts, hasNonChartDrawings, parsedChartPaths, parsedDrawingPaths }
  }
  const wsRels = parseRelationships(parseXml(wsRelsText))
  const wsRelById = new Map(wsRels.map((r) => [r.id, r]))

  for (const drawingEl of drawingEls) {
    const rId = getAttrLocal(drawingEl, 'id')
    if (!rId) continue
    const rel = wsRelById.get(rId)
    if (!rel) continue
    const drawingPath = resolveOoxmlTarget(wsPartPath, rel.target)
    const drawingText = zip.readText(drawingPath)
    if (!drawingText || drawingText.trim().length === 0) continue
    parsedDrawingPaths.add(drawingPath.toLowerCase())

    const drawingRoot = parseXml(drawingText)
    const drRelsText = zip.readText(relsPathForPart(drawingPath))
    const drRels =
      drRelsText && drRelsText.trim().length > 0 ? parseRelationships(parseXml(drRelsText)) : []
    const drRelById = new Map(drRels.map((r) => [r.id, r]))

    for (const anchorEl of childElements(drawingRoot)) {
      const local = getLocalName(anchorEl.name)
      if (
        local !== 'twoCellAnchor' &&
        local !== 'oneCellAnchor' &&
        local !== 'absoluteAnchor'
      ) {
        continue
      }

      const chartRef = findChartRelIdInAnchor(anchorEl)
      if (!chartRef) {
        hasNonChartDrawings = true
        continue
      }

      const chartRel = drRelById.get(chartRef.relId)
      if (!chartRel) continue
      const chartPath = resolveOoxmlTarget(drawingPath, chartRel.target)
      const chartText = zip.readText(chartPath)
      if (!chartText || chartText.trim().length === 0) continue

      parsedChartPaths.add(chartPath.toLowerCase())
      const anchor = parseAnchorElement(anchorEl)
      const chartRoot = parseXml(chartText)
      const parsedChart = parseSingleChartXml(
        chartRoot,
        `chart-${seq++}`,
        anchor,
        chartPath,
        chartRef.isChartEx
      )
      if (parsedChart.unsupportedType) {
        hasUnsupportedCharts = true
      }
      charts.push(parsedChart)
    }
  }

  return { charts, hasUnsupportedCharts, hasNonChartDrawings, parsedChartPaths, parsedDrawingPaths }
}

/**
 * Extract all non-chart anchors (images, shapes, connectors, etc.) from an existing
 * `<xdr:wsDr>` so patch saves preserve them verbatim alongside updated charts.
 */
export function extractNonChartDrawingAnchors(
  drawingRoot: XmlElement,
  drawingRelsRoot: XmlElement | null
): {
  anchorEls: XmlElement[]
  keptRelIds: Set<string>
  removedChartTargets: string[]
} {
  const anchorEls: XmlElement[] = []
  const keptRelIds = new Set<string>()
  const removedChartTargets: string[] = []

  for (const child of childElements(drawingRoot)) {
    const local = getLocalName(child.name)
    const isAnchor =
      local === 'twoCellAnchor' || local === 'oneCellAnchor' || local === 'absoluteAnchor'
    if (isAnchor && findChartRelIdInAnchor(child) !== null) {
      continue
    }
    anchorEls.push(cloneElement(child))
  }

  if (drawingRelsRoot) {
    for (const relEl of findChildrenLocal(drawingRelsRoot, 'Relationship')) {
      const id = getAttrLocal(relEl, 'Id')
      const type = getAttrLocal(relEl, 'Type') ?? ''
      const target = getAttrLocal(relEl, 'Target') ?? ''
      const isChartRel =
        isRelType(type, 'chart') || type.toLowerCase().endsWith('/chartex')
      if (isChartRel) {
        if (target) removedChartTargets.push(target)
      } else if (id) {
        keptRelIds.add(id)
      }
    }
  }

  return { anchorEls, keptRelIds, removedChartTargets }
}

function buildTitleElement(text: string): XmlElement {
  return el('c:title', null, [
    el('c:tx', null, [
      el('c:rich', null, [
        el('a:bodyPr', null),
        el('a:lstStyle', null),
        el('a:p', null, [el('a:r', null, [el('a:t', null, text)])])
      ])
    ]),
    el('c:overlay', { val: '0' })
  ])
}

function buildStrCacheElement(values: readonly string[]): XmlElement {
  return el('c:strCache', null, [
    el('c:ptCount', { val: values.length }),
    ...values.map((v, idx) => el('c:pt', { idx }, [el('c:v', null, v)]))
  ])
}

function buildNumCacheElement(values: ReadonlyArray<number | null>): XmlElement {
  const pts: XmlElement[] = []
  for (let idx = 0; idx < values.length; idx++) {
    const v = values[idx]
    if (v !== null && v !== undefined && Number.isFinite(v)) {
      pts.push(el('c:pt', { idx }, [el('c:v', null, String(v))]))
    }
  }
  return el('c:numCache', null, [
    el('c:formatCode', null, 'General'),
    el('c:ptCount', { val: values.length }),
    ...pts
  ])
}

function buildSeriesXmlElement(
  series: SpreadsheetChartSeries,
  resolved: ReturnType<typeof resolveChartData>['series'][number] | undefined,
  categories: readonly string[],
  serIndex: number,
  plotLocal: string,
  showDataLabels: boolean
): XmlElement {
  const children: XmlElement[] = [
    el('c:idx', { val: serIndex }),
    el('c:order', { val: serIndex })
  ]

  // <c:tx>
  if (series.nameFormula && series.nameFormula.trim().length > 0) {
    children.push(
      el('c:tx', null, [
        el('c:strRef', null, [
          el('c:f', null, series.nameFormula.replace(/^=/, '')),
          ...(resolved?.name ? [buildStrCacheElement([resolved.name])] : [])
        ])
      ])
    )
  } else if (series.name && series.name.trim().length > 0) {
    children.push(el('c:tx', null, [el('c:v', null, series.name.trim())]))
  }

  // <c:spPr> explicit color
  if (series.color && /^#?[0-9A-Fa-f]{6}$/.test(series.color.trim())) {
    const hex6 = series.color.trim().replace(/^#/, '').toUpperCase()
    if (plotLocal === 'lineChart' || plotLocal === 'scatterChart') {
      children.push(
        el('c:spPr', null, [
          el('a:ln', { w: 28575 }, [el('a:solidFill', null, [el('a:srgbClr', { val: hex6 })])])
        ])
      )
    } else {
      children.push(
        el('c:spPr', null, [el('a:solidFill', null, [el('a:srgbClr', { val: hex6 })])])
      )
    }
  }

  // Line / Scatter markers
  if (plotLocal === 'lineChart' || plotLocal === 'scatterChart') {
    const markers = series.showMarkers ?? (plotLocal === 'scatterChart')
    children.push(el('c:marker', null, [el('c:symbol', { val: markers ? 'circle' : 'none' })]))
  }

  if (showDataLabels) {
    children.push(el('c:dLbls', null, [el('c:showVal', { val: '1' })]))
  }

  if (plotLocal === 'scatterChart') {
    const xVals = resolved?.xValues ?? series.cachedXValues ?? []
    const yVals = resolved?.values ?? series.cachedValues ?? []
    if (series.xValuesFormula && series.xValuesFormula.trim().length > 0) {
      children.push(
        el('c:xVal', null, [
          el('c:numRef', null, [
            el('c:f', null, series.xValuesFormula.replace(/^=/, '')),
            buildNumCacheElement(xVals)
          ])
        ])
      )
    } else if (xVals.length > 0) {
      children.push(el('c:xVal', null, [el('c:numLit', null, buildNumCacheElement(xVals).children)]))
    }
    if (series.valuesFormula && series.valuesFormula.trim().length > 0) {
      children.push(
        el('c:yVal', null, [
          el('c:numRef', null, [
            el('c:f', null, series.valuesFormula.replace(/^=/, '')),
            buildNumCacheElement(yVals)
          ])
        ])
      )
    } else if (yVals.length > 0) {
      children.push(el('c:yVal', null, [el('c:numLit', null, buildNumCacheElement(yVals).children)]))
    }
    if (series.smooth) {
      children.push(el('c:smooth', { val: '1' }))
    }
  } else {
    const vals = resolved?.values ?? series.cachedValues ?? []
    if (series.categoriesFormula && series.categoriesFormula.trim().length > 0) {
      children.push(
        el('c:cat', null, [
          el('c:strRef', null, [
            el('c:f', null, series.categoriesFormula.replace(/^=/, '')),
            buildStrCacheElement(categories)
          ])
        ])
      )
    } else if (categories.length > 0) {
      children.push(el('c:cat', null, [el('c:strLit', null, buildStrCacheElement(categories).children)]))
    }
    if (series.valuesFormula && series.valuesFormula.trim().length > 0) {
      children.push(
        el('c:val', null, [
          el('c:numRef', null, [
            el('c:f', null, series.valuesFormula.replace(/^=/, '')),
            buildNumCacheElement(vals)
          ])
        ])
      )
    } else if (vals.length > 0) {
      children.push(el('c:val', null, [el('c:numLit', null, buildNumCacheElement(vals).children)]))
    }
    if (plotLocal === 'lineChart' && series.smooth) {
      children.push(el('c:smooth', { val: '1' }))
    }
  }

  return el('c:ser', null, children)
}

/** Build a valid OOXML `<c:chartSpace>` XML element with freshly evaluated caches. */
export function buildChartXmlElement(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  chart: SpreadsheetChart
): XmlElement {
  const resolved = resolveChartData(wb, sheetIndex, chart, 'light')
  const showDataLabels = chart.showDataLabels === true
  const showGridlines = chart.showGridlines !== false
  const catAxId = 1001
  const valAxId = 1002

  const plotChildren: XmlElement[] = [el('c:layout', null)]

  const addCategoryAxes = (isHorizontalBar: boolean): void => {
    const catAxChildren: XmlElement[] = [
      el('c:axId', { val: catAxId }),
      el('c:scaling', null, [el('c:orientation', { val: 'minMax' })]),
      el('c:delete', { val: '0' }),
      el('c:axPos', { val: isHorizontalBar ? 'l' : 'b' })
    ]
    if (chart.xAxisTitle) catAxChildren.push(buildTitleElement(chart.xAxisTitle))
    catAxChildren.push(
      el('c:tickLblPos', { val: 'nextTo' }),
      el('c:crossAx', { val: valAxId }),
      el('c:crosses', { val: 'autoZero' })
    )

    const valAxChildren: XmlElement[] = [
      el('c:axId', { val: valAxId }),
      el('c:scaling', null, [el('c:orientation', { val: 'minMax' })]),
      el('c:delete', { val: '0' }),
      el('c:axPos', { val: isHorizontalBar ? 'b' : 'l' })
    ]
    if (showGridlines) valAxChildren.push(el('c:majorGridlines', null))
    if (chart.yAxisTitle) valAxChildren.push(buildTitleElement(chart.yAxisTitle))
    valAxChildren.push(
      el('c:tickLblPos', { val: 'nextTo' }),
      el('c:crossAx', { val: catAxId }),
      el('c:crosses', { val: 'autoZero' })
    )

    plotChildren.push(el('c:catAx', null, catAxChildren), el('c:valAx', null, valAxChildren))
  }

  if (chart.type === 'combo') {
    const colSeries: Array<{ s: SpreadsheetChartSeries; idx: number }> = []
    const lineSeries: Array<{ s: SpreadsheetChartSeries; idx: number }> = []
    const areaSeries: Array<{ s: SpreadsheetChartSeries; idx: number }> = []
    chart.series.forEach((s, idx) => {
      const t = s.chartType ?? 'column'
      if (t === 'line') lineSeries.push({ s, idx })
      else if (t === 'area') areaSeries.push({ s, idx })
      else colSeries.push({ s, idx })
    })

    if (colSeries.length > 0) {
      plotChildren.push(
        el('c:barChart', null, [
          el('c:barDir', { val: 'col' }),
          el('c:grouping', { val: chart.grouping ?? 'clustered' }),
          ...colSeries.map(({ s, idx }) =>
            buildSeriesXmlElement(s, resolved.series[idx], resolved.categories, idx, 'barChart', showDataLabels)
          ),
          ...(showDataLabels ? [el('c:dLbls', null, [el('c:showVal', { val: '1' })])] : []),
          el('c:axId', { val: catAxId }),
          el('c:axId', { val: valAxId })
        ])
      )
    }
    if (areaSeries.length > 0) {
      plotChildren.push(
        el('c:areaChart', null, [
          el('c:grouping', { val: 'standard' }),
          ...areaSeries.map(({ s, idx }) =>
            buildSeriesXmlElement(s, resolved.series[idx], resolved.categories, idx, 'areaChart', showDataLabels)
          ),
          el('c:axId', { val: catAxId }),
          el('c:axId', { val: valAxId })
        ])
      )
    }
    if (lineSeries.length > 0) {
      plotChildren.push(
        el('c:lineChart', null, [
          el('c:grouping', { val: 'standard' }),
          ...lineSeries.map(({ s, idx }) =>
            buildSeriesXmlElement(s, resolved.series[idx], resolved.categories, idx, 'lineChart', showDataLabels)
          ),
          el('c:axId', { val: catAxId }),
          el('c:axId', { val: valAxId })
        ])
      )
    }
    addCategoryAxes(false)
  } else if (chart.type === 'column' || chart.type === 'bar') {
    const grp = chart.grouping ?? 'clustered'
    plotChildren.push(
      el('c:barChart', null, [
        el('c:barDir', { val: chart.type === 'bar' ? 'bar' : 'col' }),
        el('c:grouping', { val: grp }),
        ...chart.series.map((s, idx) =>
          buildSeriesXmlElement(s, resolved.series[idx], resolved.categories, idx, 'barChart', showDataLabels)
        ),
        ...(showDataLabels ? [el('c:dLbls', null, [el('c:showVal', { val: '1' })])] : []),
        ...(grp === 'stacked' || grp === 'percentStacked' ? [el('c:overlap', { val: '100' })] : []),
        el('c:axId', { val: catAxId }),
        el('c:axId', { val: valAxId })
      ])
    )
    addCategoryAxes(chart.type === 'bar')
  } else if (chart.type === 'line') {
    plotChildren.push(
      el('c:lineChart', null, [
        el('c:grouping', { val: chart.grouping ?? 'standard' }),
        ...chart.series.map((s, idx) =>
          buildSeriesXmlElement(s, resolved.series[idx], resolved.categories, idx, 'lineChart', showDataLabels)
        ),
        ...(showDataLabels ? [el('c:dLbls', null, [el('c:showVal', { val: '1' })])] : []),
        el('c:axId', { val: catAxId }),
        el('c:axId', { val: valAxId })
      ])
    )
    addCategoryAxes(false)
  } else if (chart.type === 'area') {
    plotChildren.push(
      el('c:areaChart', null, [
        el('c:grouping', { val: chart.grouping ?? 'standard' }),
        ...chart.series.map((s, idx) =>
          buildSeriesXmlElement(s, resolved.series[idx], resolved.categories, idx, 'areaChart', showDataLabels)
        ),
        ...(showDataLabels ? [el('c:dLbls', null, [el('c:showVal', { val: '1' })])] : []),
        el('c:axId', { val: catAxId }),
        el('c:axId', { val: valAxId })
      ])
    )
    addCategoryAxes(false)
  } else if (chart.type === 'pie' || chart.type === 'doughnut') {
    const plotName = chart.type === 'doughnut' ? 'c:doughnutChart' : 'c:pieChart'
    plotChildren.push(
      el(plotName, null, [
        el('c:varyColors', { val: '1' }),
        ...chart.series.map((s, idx) =>
          buildSeriesXmlElement(s, resolved.series[idx], resolved.categories, idx, chart.type === 'doughnut' ? 'doughnutChart' : 'pieChart', showDataLabels)
        ),
        ...(showDataLabels ? [el('c:dLbls', null, [el('c:showVal', { val: '1' })])] : []),
        ...(chart.type === 'doughnut' ? [el('c:holeSize', { val: '55' })] : [])
      ])
    )
  } else if (chart.type === 'scatter') {
    const hasSmooth = chart.series.some((s) => s.smooth)
    const scatterStyle = hasSmooth ? 'smoothMarker' : 'lineMarker'
    plotChildren.push(
      el('c:scatterChart', null, [
        el('c:scatterStyle', { val: scatterStyle }),
        ...chart.series.map((s, idx) =>
          buildSeriesXmlElement(s, resolved.series[idx], [], idx, 'scatterChart', showDataLabels)
        ),
        ...(showDataLabels ? [el('c:dLbls', null, [el('c:showVal', { val: '1' })])] : []),
        el('c:axId', { val: catAxId }),
        el('c:axId', { val: valAxId })
      ])
    )
    // Scatter uses two <c:valAx> axes
    const xAxChildren: XmlElement[] = [
      el('c:axId', { val: catAxId }),
      el('c:scaling', null, [el('c:orientation', { val: 'minMax' })]),
      el('c:delete', { val: '0' }),
      el('c:axPos', { val: 'b' }),
      ...(showGridlines ? [el('c:majorGridlines', null)] : []),
      ...(chart.xAxisTitle ? [buildTitleElement(chart.xAxisTitle)] : []),
      el('c:tickLblPos', { val: 'nextTo' }),
      el('c:crossAx', { val: valAxId }),
      el('c:crosses', { val: 'autoZero' })
    ]
    const yAxChildren: XmlElement[] = [
      el('c:axId', { val: valAxId }),
      el('c:scaling', null, [el('c:orientation', { val: 'minMax' })]),
      el('c:delete', { val: '0' }),
      el('c:axPos', { val: 'l' }),
      ...(showGridlines ? [el('c:majorGridlines', null)] : []),
      ...(chart.yAxisTitle ? [buildTitleElement(chart.yAxisTitle)] : []),
      el('c:tickLblPos', { val: 'nextTo' }),
      el('c:crossAx', { val: catAxId }),
      el('c:crosses', { val: 'autoZero' })
    ]
    plotChildren.push(el('c:valAx', null, xAxChildren), el('c:valAx', null, yAxChildren))
  }

  const chartChildren: XmlElement[] = []
  if (chart.title && chart.title.trim().length > 0) {
    chartChildren.push(buildTitleElement(chart.title.trim()))
    chartChildren.push(el('c:autoTitleDeleted', { val: '0' }))
  } else {
    chartChildren.push(el('c:autoTitleDeleted', { val: '1' }))
  }
  chartChildren.push(el('c:plotArea', null, plotChildren))

  const legendPos = chart.legendPosition ?? 'none'
  if (legendPos !== 'none') {
    const posCode =
      legendPos === 'top' ? 't' : legendPos === 'left' ? 'l' : legendPos === 'right' ? 'r' : 'b'
    chartChildren.push(
      el('c:legend', null, [el('c:legendPos', { val: posCode }), el('c:overlay', { val: '0' })])
    )
  }

  chartChildren.push(el('c:plotVisOnly', { val: chart.plotVisibleOnly === false ? '0' : '1' }))

  return el(
    'c:chartSpace',
    {
      xmlns: NS_CHART,
      'xmlns:c': NS_CHART,
      'xmlns:a': NS_DRAWINGML,
      'xmlns:r': NS_OFFICE_RELS
    },
    [el('c:chart', null, chartChildren)]
  )
}

/** Build an OOXML `<xdr:twoCellAnchor>` placing a chart in `xl/drawings/drawingN.xml`. */
export function buildChartAnchorElement(
  chart: SpreadsheetChart,
  chartRelId: string,
  chartName: string,
  shapeId: number
): XmlElement {
  const a = chart.anchor
  return el('xdr:twoCellAnchor', null, [
    el('xdr:from', null, [
      el('xdr:col', null, String(Math.max(0, Math.floor(a.fromCol)))),
      el('xdr:colOff', null, String(pxToEmu(a.fromColOffPx))),
      el('xdr:row', null, String(Math.max(0, Math.floor(a.fromRow)))),
      el('xdr:rowOff', null, String(pxToEmu(a.fromRowOffPx)))
    ]),
    el('xdr:to', null, [
      el('xdr:col', null, String(Math.max(0, Math.floor(a.toCol)))),
      el('xdr:colOff', null, String(pxToEmu(a.toColOffPx))),
      el('xdr:row', null, String(Math.max(0, Math.floor(a.toRow)))),
      el('xdr:rowOff', null, String(pxToEmu(a.toRowOffPx)))
    ]),
    el('xdr:graphicFrame', { macro: '' }, [
      el('xdr:nvGraphicFramePr', null, [
        el('xdr:cNvPr', { id: shapeId, name: chartName }),
        el('xdr:cNvGraphicFramePr', null)
      ]),
      el('xdr:xfrm', null, [
        el('a:off', { x: '0', y: '0' }),
        el('a:ext', { cx: '0', cy: '0' })
      ]),
      el('a:graphic', null, [
        el('a:graphicData', { uri: NS_CHART }, [
          el('c:chart', {
            'xmlns:c': NS_CHART,
            'xmlns:r': NS_OFFICE_RELS,
            'r:id': chartRelId
          })
        ])
      ])
    ]),
    el('xdr:clientData', null)
  ])
}

/** Wrap anchor elements in a valid `<xdr:wsDr>` drawing root element. */
export function buildDrawingRootElement(anchors: XmlElement[]): XmlElement {
  return el(
    'xdr:wsDr',
    {
      'xmlns:xdr': NS_SPREADSHEET_DRAWING,
      'xmlns:a': NS_DRAWINGML,
      'xmlns:r': NS_OFFICE_RELS
    },
    anchors
  )
}
