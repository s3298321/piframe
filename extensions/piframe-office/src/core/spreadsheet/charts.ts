/**
 * Pure Excel Embedded Chart helpers:
 * - Live series data resolution via `evaluateWorkbookExpression` with index-aligned `plotVisibleOnly`
 *   filtering and targeted external-link / formula-less cache fallback
 * - Smart range-to-chart inference (`inferChartFromRange`)
 * - Nice linear/percent axis scale computation (`computeNiceAxisScale`)
 * - OOXML `<xdr:twoCellAnchor>` <-> pixel rectangle math (`resolveChartPixelRect`, `pixelRectToTwoCellAnchor`)
 * - Structural row/col shift, sheet rename, and Excel Table structured-ref sync
 *
 * Zero external dependencies.
 */

import type {
  SpreadsheetCellData,
  SpreadsheetChart,
  SpreadsheetChartAnchor,
  SpreadsheetChartGrouping,
  SpreadsheetChartSeries,
  SpreadsheetChartType,
  SpreadsheetTable,
  SpreadsheetWorkbookData
} from '@shared/types'
import { evaluateWorkbookExpression, formatCellDisplay } from './formulas'
import { isRefValue } from './formula-types'
import {
  colIndexToLetters,
  EXCEL_MAX_COL,
  EXCEL_MAX_ROW,
  formatCellRef,
  formatSheetPrefix,
  renameSheetInFormula,
  shiftFormulaRefs,
  shiftSheetFormulaRefs,
  type CellRange,
  type ShiftAxis
} from './refs'
import { convertTableStructuredRefsToA1, rewriteStructuredRefsInFormula } from './tables'

export const EMU_PER_PX = 9525
export const MIN_CHART_WIDTH = 220
export const MIN_CHART_HEIGHT = 160
const MAX_SERIES_POINTS = 5_000

export const CHART_PALETTE_LIGHT: readonly string[] = [
  '#2563EB', // Blue
  '#EA580C', // Orange
  '#16A34A', // Green
  '#9333EA', // Purple
  '#DC2626', // Red
  '#0891B2', // Cyan
  '#CA8A04', // Amber
  '#DB2777', // Pink
  '#4F46E5', // Indigo
  '#65A30D'  // Lime
] as const

export const CHART_PALETTE_DARK: readonly string[] = [
  '#60A5FA', // Blue
  '#FB923C', // Orange
  '#4ADE80', // Green
  '#C084FC', // Purple
  '#F87171', // Red
  '#22D3EE', // Cyan
  '#FACC15', // Amber
  '#F472B6', // Pink
  '#818CF8', // Indigo
  '#A3E635'  // Lime
] as const

export interface ResolvedChartSeries {
  id: string
  name: string
  color: string
  chartType: 'column' | 'bar' | 'line' | 'area' | 'pie' | 'doughnut' | 'scatter'
  smooth: boolean
  showMarkers: boolean
  values: Array<number | null>
  xValues?: Array<number | null>
}

export interface ResolvedChartData {
  categories: string[]
  series: ResolvedChartSeries[]
  hasNumericData: boolean
  /** True when live in-workbook formulas errored and no valid numeric data could be resolved. */
  hasFormulaError?: boolean
}

export interface NiceAxisScale {
  min: number
  max: number
  step: number
  ticks: number[]
}

export interface ChartPixelRect {
  left: number
  top: number
  width: number
  height: number
}

interface RefSlot {
  cell: SpreadsheetCellData | undefined
  visible: boolean
}

interface FormulaSlotsResult {
  kind: 'slots' | 'external' | 'empty' | 'error'
  slots: RefSlot[]
}

/** Detect external workbook references such as `'[Ext.xlsx]Sheet1'!$A$1:$A$3` or `[1]Sheet1!$A$1`. */
export function isExternalWorkbookFormula(formula: string): boolean {
  const trimmed = formula.trim().replace(/^=/, '').trim()
  if (!trimmed) return false
  // External refs always contain `[book]` BEFORE a `!` sheet separator (never inside a table ref `Table[Col]`).
  const bangIdx = trimmed.indexOf('!')
  if (bangIdx < 0) return false
  const prefix = trimmed.slice(0, bangIdx)
  return /\[[^\]]+\]/.test(prefix)
}

function getCellText(cell: SpreadsheetCellData | undefined): string {
  if (!cell) return ''
  if (cell.display !== undefined) return cell.display
  if (cell.value === undefined || cell.value === null) return ''
  return formatCellDisplay(cell.value, cell.style?.numFmt)
}

function getCellNumeric(cell: SpreadsheetCellData | undefined): number | null {
  if (!cell) return null
  if (typeof cell.value === 'number' && Number.isFinite(cell.value)) return cell.value
  return null
}

function evaluateFormulaToSlots(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  rawFormula: string | undefined
): FormulaSlotsResult {
  if (rawFormula === undefined) return { kind: 'empty', slots: [] }
  const expr = rawFormula.trim().replace(/^=/, '').trim()
  if (!expr) return { kind: 'empty', slots: [] }
  if (isExternalWorkbookFormula(expr)) return { kind: 'external', slots: [] }

  const res = evaluateWorkbookExpression(wb, sheetIndex, 0, 0, expr)
  if (res.errorCode) {
    return { kind: 'error', slots: [] }
  }
  const ev = res.evalValue
  if (!ev || !isRefValue(ev)) {
    // Scalar fallback (e.g. single constant or formula)
    if (typeof res.scalar === 'number' && Number.isFinite(res.scalar)) {
      return { kind: 'slots', slots: [{ cell: { value: res.scalar }, visible: true }] }
    }
    if (typeof res.scalar === 'string') {
      if (res.scalar.startsWith('#')) return { kind: 'error', slots: [] }
      return { kind: 'slots', slots: [{ cell: { value: res.scalar, display: res.scalar }, visible: true }] }
    }
    return { kind: 'error', slots: [] }
  }

  const slots: RefSlot[] = []
  for (const area of ev.areas) {
    const targetSheet = wb.sheets[area.sheetIdx]
    if (!targetSheet) return { kind: 'error', slots: [] }
    const hiddenRows = new Set(targetSheet.hiddenRows ?? [])
    const hiddenCols = new Set(targetSheet.hiddenCols ?? [])
    const bounds = res.sheetBounds[area.sheetIdx] ?? { maxRow: 0, maxCol: 0 }
    const r0 = area.fromRow ?? 0
    const r1 = Math.min(area.toRow ?? bounds.maxRow, Math.max(bounds.maxRow, r0))
    const c0 = area.fromCol ?? 0
    const c1 = Math.min(area.toCol ?? bounds.maxCol, Math.max(bounds.maxCol, c0))

    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (slots.length >= MAX_SERIES_POINTS) break
        const cell = targetSheet.cells[formatCellRef(r, c)]
        const visible = !hiddenRows.has(r) && !hiddenCols.has(c)
        slots.push({ cell, visible })
      }
      if (slots.length >= MAX_SERIES_POINTS) break
    }
  }

  return { kind: 'slots', slots }
}

function resolveSeriesName(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  series: SpreadsheetChartSeries,
  index: number
): string {
  if (series.nameFormula && series.nameFormula.trim().length > 0) {
    const evalRes = evaluateFormulaToSlots(wb, sheetIndex, series.nameFormula)
    if (evalRes.kind === 'slots' && evalRes.slots.length > 0) {
      const joined = evalRes.slots
        .map((s) => getCellText(s.cell))
        .filter((t) => t.length > 0)
        .join(' ')
        .trim()
      if (joined.length > 0) return joined
    }
  }
  if (series.name && series.name.trim().length > 0) return series.name.trim()
  return `Series ${index + 1}`
}

function resolveEffectiveSeriesType(
  chartType: SpreadsheetChartType,
  series: SpreadsheetChartSeries
): ResolvedChartSeries['chartType'] {
  if (chartType === 'combo') {
    return series.chartType ?? 'column'
  }
  return chartType
}

/**
 * Evaluate a chart's live series data from `wb`, honoring index-aligned `plotVisibleOnly`
 * filtering and targeted external-link / formula-less cache fallback.
 */
export function resolveChartData(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  chart: SpreadsheetChart,
  theme: 'dark' | 'light' = 'dark'
): ResolvedChartData {
  const palette = theme === 'light' ? CHART_PALETTE_LIGHT : CHART_PALETTE_DARK
  const plotVisibleOnly = chart.plotVisibleOnly !== false
  const isScatter = chart.type === 'scatter'

  if (chart.series.length === 0) {
    return { categories: [], series: [], hasNumericData: false }
  }

  if (isScatter) {
    let hasNumericData = false
    let hadError = false
    const resolvedSeries: ResolvedChartSeries[] = chart.series.map((s, idx) => {
      const name = resolveSeriesName(wb, sheetIndex, s, idx)
      const color = s.color || palette[idx % palette.length]!
      const xEval = evaluateFormulaToSlots(wb, sheetIndex, s.xValuesFormula)
      const yEval = evaluateFormulaToSlots(wb, sheetIndex, s.valuesFormula)

      if (xEval.kind === 'error' || yEval.kind === 'error') {
        hadError = true
        return {
          id: s.id,
          name,
          color,
          chartType: 'scatter',
          smooth: Boolean(s.smooth),
          showMarkers: s.showMarkers !== false,
          values: [],
          xValues: []
        }
      }

      const rawX: Array<{ val: number | null; visible: boolean }> =
        xEval.kind === 'slots'
          ? xEval.slots.map((slot) => ({ val: getCellNumeric(slot.cell), visible: slot.visible }))
          : (s.cachedXValues ?? []).map((v) => ({ val: v, visible: true }))
      const rawY: Array<{ val: number | null; visible: boolean }> =
        yEval.kind === 'slots'
          ? yEval.slots.map((slot) => ({ val: getCellNumeric(slot.cell), visible: slot.visible }))
          : (s.cachedValues ?? []).map((v) => ({ val: v, visible: true }))

      const count = Math.max(rawX.length, rawY.length)
      const xOut: Array<number | null> = []
      const yOut: Array<number | null> = []
      for (let i = 0; i < count; i++) {
        const xe = rawX[i]
        const ye = rawY[i]
        const xVis = xe ? xe.visible : true
        const yVis = ye ? ye.visible : true
        if (plotVisibleOnly && (!xVis || !yVis)) continue
        const xv = xe ? xe.val : i + 1
        const yv = ye ? ye.val : null
        xOut.push(xv)
        yOut.push(yv)
        if (xv !== null && yv !== null) hasNumericData = true
      }

      return {
        id: s.id,
        name,
        color,
        chartType: 'scatter',
        smooth: Boolean(s.smooth),
        showMarkers: s.showMarkers !== false,
        values: yOut,
        xValues: xOut
      }
    })

    return {
      categories: [],
      series: resolvedSeries,
      hasNumericData,
      ...(hadError && !hasNumericData ? { hasFormulaError: true } : {})
    }
  }

  // Category charts: Column, Bar, Line, Area, Pie, Doughnut, Combo
  let hadError = false
  const catSourceSeries = chart.series.find(
    (s) =>
      (s.categoriesFormula && s.categoriesFormula.trim().length > 0) ||
      (s.cachedCategories && s.cachedCategories.length > 0)
  )
  const catEval = catSourceSeries
    ? evaluateFormulaToSlots(wb, sheetIndex, catSourceSeries.categoriesFormula)
    : { kind: 'empty' as const, slots: [] }
  if (catEval.kind === 'error') hadError = true

  const rawCategories: Array<{ text: string; visible: boolean }> =
    catEval.kind === 'slots'
      ? catEval.slots.map((slot) => ({ text: getCellText(slot.cell), visible: slot.visible }))
      : catEval.kind === 'external' || catEval.kind === 'empty'
        ? (catSourceSeries?.cachedCategories ?? []).map((t) => ({ text: t, visible: true }))
        : []

  const rawSeriesEntries = chart.series.map((s, idx) => {
    const name = resolveSeriesName(wb, sheetIndex, s, idx)
    const color = s.color || palette[idx % palette.length]!
    const effType = resolveEffectiveSeriesType(chart.type, s)
    const valEval = evaluateFormulaToSlots(wb, sheetIndex, s.valuesFormula)
    if (valEval.kind === 'error') hadError = true
    const entries: Array<{ val: number | null; visible: boolean }> =
      valEval.kind === 'slots'
        ? valEval.slots.map((slot) => ({ val: getCellNumeric(slot.cell), visible: slot.visible }))
        : valEval.kind === 'external' || valEval.kind === 'empty'
          ? (s.cachedValues ?? []).map((v) => ({ val: v, visible: true }))
          : []
    return {
      series: s,
      name,
      color,
      chartType: effType,
      errored: valEval.kind === 'error',
      entries
    }
  })

  const maxLen = Math.max(
    rawCategories.length,
    ...rawSeriesEntries.map((e) => e.entries.length)
  )

  const keptIndices: number[] = []
  for (let i = 0; i < maxLen; i++) {
    if (!plotVisibleOnly) {
      keptIndices.push(i)
      continue
    }
    const catEntry = rawCategories[i]
    const catVisible = catEntry ? catEntry.visible : true
    const anySeriesVisible =
      rawSeriesEntries.length === 0 ||
      rawSeriesEntries.some((se) => {
        const entry = se.entries[i]
        return entry ? entry.visible : false
      })
    const allSeriesShorter = rawSeriesEntries.every((se) => i >= se.entries.length)
    if (catVisible && (anySeriesVisible || allSeriesShorter)) {
      keptIndices.push(i)
    }
  }

  const categories = keptIndices.map((idx) =>
    rawCategories[idx] !== undefined ? rawCategories[idx]!.text : String(idx + 1)
  )

  let hasNumericData = false
  const resolvedSeries: ResolvedChartSeries[] = rawSeriesEntries.map((se) => {
    const values: Array<number | null> = se.errored
      ? []
      : keptIndices.map((idx) => {
          const entry = se.entries[idx]
          if (!entry) return null
          if (plotVisibleOnly && !entry.visible) return null
          if (entry.val !== null) hasNumericData = true
          return entry.val
        })
    return {
      id: se.series.id,
      name: se.name,
      color: se.color,
      chartType: se.chartType,
      smooth: Boolean(se.series.smooth),
      showMarkers: se.series.showMarkers ?? (se.chartType === 'line' ? false : true),
      values
    }
  })

  return {
    categories,
    series: resolvedSeries,
    hasNumericData,
    ...(hadError && !hasNumericData ? { hasFormulaError: true } : {})
  }
}

function formatAbsCellRef(sheetPrefix: string, row: number, col: number): string {
  return `${sheetPrefix}$${colIndexToLetters(col)}$${row + 1}`
}

function formatAbsRangeRef(
  sheetPrefix: string,
  r0: number,
  c0: number,
  r1: number,
  c1: number
): string {
  const start = `$${colIndexToLetters(c0)}$${r0 + 1}`
  if (r0 === r1 && c0 === c1) return `${sheetPrefix}${start}`
  const end = `$${colIndexToLetters(c1)}$${r1 + 1}`
  return `${sheetPrefix}${start}:${end}`
}

function isNumericCell(cell: SpreadsheetCellData | undefined): boolean {
  return typeof cell?.value === 'number' && Number.isFinite(cell.value)
}

function isTextCell(cell: SpreadsheetCellData | undefined): boolean {
  return typeof cell?.value === 'string' && cell.value.trim().length > 0
}

/**
 * Infer chart series formulas and a clean default anchor placement from a user-selected `range`.
 */
export function inferChartFromRange(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  range: CellRange,
  options: {
    type: SpreadsheetChartType
    grouping?: SpreadsheetChartGrouping
    seriesInRows?: boolean
    title?: string
  }
): {
  series: SpreadsheetChartSeries[]
  anchor: SpreadsheetChartAnchor
  title?: string
  grouping?: SpreadsheetChartGrouping
} {
  const sheet = wb.sheets[sheetIndex]
  const r0 = Math.min(range.startRow, range.endRow)
  const r1 = Math.max(range.startRow, range.endRow)
  const c0 = Math.min(range.startCol, range.endCol)
  const c1 = Math.max(range.startCol, range.endCol)
  const numRows = r1 - r0 + 1
  const numCols = c1 - c0 + 1
  const sheetPrefix = sheet ? formatSheetPrefix(sheet.name) : ''

  // Default anchor placed 1 column right of selection (spanning 5 cols x 12 rows)
  const anchorFromCol = c1 + 2 <= EXCEL_MAX_COL - 5 ? c1 + 2 : 1
  const anchor: SpreadsheetChartAnchor = {
    fromCol: anchorFromCol,
    fromRow: Math.max(0, r0),
    fromColOffPx: 0,
    fromRowOffPx: 0,
    toCol: Math.min(EXCEL_MAX_COL, anchorFromCol + 5),
    toRow: Math.min(EXCEL_MAX_ROW, Math.max(0, r0) + 12),
    toColOffPx: 0,
    toRowOffPx: 0
  }

  const getCell = (r: number, c: number): SpreadsheetCellData | undefined =>
    sheet?.cells[formatCellRef(r, c)]

  // Determine orientation
  const seriesInRows =
    options.seriesInRows !== undefined
      ? options.seriesInRows
      : numCols > numRows && numRows <= 3 && numCols >= 4 && options.type !== 'scatter'

  const series: SpreadsheetChartSeries[] = []

  if (options.type === 'scatter') {
    // Detect optional header row
    let hasHeaderRow = false
    if (numRows >= 2) {
      let topRowText = 0
      for (let c = c0; c <= c1; c++) {
        if (isTextCell(getCell(r0, c))) topRowText++
      }
      if (topRowText > 0) hasHeaderRow = true
    }
    const dataR0 = hasHeaderRow ? r0 + 1 : r0
    if (numCols >= 2) {
      const xFormula = formatAbsRangeRef(sheetPrefix, dataR0, c0, r1, c0)
      for (let c = c0 + 1; c <= c1; c++) {
        const sIdx = series.length
        series.push({
          id: `s-${sIdx + 1}`,
          ...(hasHeaderRow ? { nameFormula: formatAbsCellRef(sheetPrefix, r0, c) } : { name: `Series ${sIdx + 1}` }),
          xValuesFormula: xFormula,
          valuesFormula: formatAbsRangeRef(sheetPrefix, dataR0, c, r1, c),
          showMarkers: true
        })
      }
    } else {
      series.push({
        id: 's-1',
        ...(hasHeaderRow ? { nameFormula: formatAbsCellRef(sheetPrefix, r0, c0) } : { name: 'Series 1' }),
        valuesFormula: formatAbsRangeRef(sheetPrefix, dataR0, c0, r1, c0),
        showMarkers: true
      })
    }
    return {
      series,
      anchor,
      ...(options.title ? { title: options.title } : {})
    }
  }

  if (seriesInRows) {
    // Check if first col holds series names (text) and first row holds category labels (text)
    let hasSeriesNames = false
    if (numCols >= 2) {
      for (let r = r0; r <= r1; r++) {
        if (isTextCell(getCell(r, c0)) && !isNumericCell(getCell(r, c0))) {
          hasSeriesNames = true
          break
        }
      }
    }
    let hasCatRow = false
    if (numRows >= 2) {
      const checkStartCol = hasSeriesNames ? c0 + 1 : c0
      let textCount = 0
      let numCount = 0
      for (let c = checkStartCol; c <= c1; c++) {
        if (isNumericCell(getCell(r0, c))) numCount++
        else if (isTextCell(getCell(r0, c))) textCount++
      }
      if (textCount > 0 && numCount === 0) hasCatRow = true
    }
    const dataC0 = hasSeriesNames ? c0 + 1 : c0
    const firstSeriesRow = hasCatRow ? r0 + 1 : r0
    const catFormula = hasCatRow ? formatAbsRangeRef(sheetPrefix, r0, dataC0, r0, c1) : undefined
    const maxSeries = options.type === 'pie' || options.type === 'doughnut' ? 1 : r1 - firstSeriesRow + 1

    for (let i = 0; i < maxSeries; i++) {
      const r = firstSeriesRow + i
      if (r > r1) break
      series.push({
        id: `s-${i + 1}`,
        ...(hasSeriesNames ? { nameFormula: formatAbsCellRef(sheetPrefix, r, c0) } : { name: `Series ${i + 1}` }),
        ...(catFormula ? { categoriesFormula: catFormula } : {}),
        valuesFormula: formatAbsRangeRef(sheetPrefix, r, dataC0, r, c1)
      })
    }
  } else {
    // Columns as series (standard Excel layout)
    let hasHeaderRow = false
    if (numRows >= 2) {
      let textCount = 0
      let numCount = 0
      for (let c = c0; c <= c1; c++) {
        if (isNumericCell(getCell(r0, c))) numCount++
        else if (isTextCell(getCell(r0, c))) textCount++
      }
      if (textCount > 0 && numCount === 0) hasHeaderRow = true
    }
    const dataR0 = hasHeaderRow ? r0 + 1 : r0

    let hasCatCol = false
    if (numCols >= 2) {
      let textCount = 0
      let numCount = 0
      for (let r = dataR0; r <= r1; r++) {
        if (isNumericCell(getCell(r, c0))) numCount++
        else if (isTextCell(getCell(r, c0))) textCount++
      }
      if (textCount > 0 && numCount === 0) hasCatCol = true
    }

    const firstValCol = hasCatCol ? c0 + 1 : c0
    const catFormula = hasCatCol ? formatAbsRangeRef(sheetPrefix, dataR0, c0, r1, c0) : undefined
    const maxSeries = options.type === 'pie' || options.type === 'doughnut' ? 1 : c1 - firstValCol + 1

    for (let i = 0; i < maxSeries; i++) {
      const c = firstValCol + i
      if (c > c1) break
      series.push({
        id: `s-${i + 1}`,
        ...(hasHeaderRow ? { nameFormula: formatAbsCellRef(sheetPrefix, r0, c) } : { name: `Series ${i + 1}` }),
        ...(catFormula ? { categoriesFormula: catFormula } : {}),
        valuesFormula: formatAbsRangeRef(sheetPrefix, dataR0, c, r1, c)
      })
    }
  }

  // For combo charts, default all series except the last to 'column', and the last to 'line'
  if (options.type === 'combo') {
    for (let i = 0; i < series.length; i++) {
      series[i]!.chartType = series.length >= 2 && i === series.length - 1 ? 'line' : 'column'
    }
  }

  const defaultGrouping: SpreadsheetChartGrouping | undefined =
    options.grouping ??
    (options.type === 'column' || options.type === 'bar' || options.type === 'combo'
      ? 'clustered'
      : options.type === 'line' || options.type === 'area'
        ? 'standard'
        : undefined)

  return {
    series,
    anchor,
    ...(options.title ? { title: options.title } : {}),
    ...(defaultGrouping ? { grouping: defaultGrouping } : {})
  }
}

/**
 * Compute clean human-readable axis ticks (`1 / 2 / 5 * 10^k`).
 */
export function computeNiceAxisScale(
  minVal: number,
  maxVal: number,
  options?: { zeroBaseline?: boolean; percentStacked?: boolean; targetTicks?: number }
): NiceAxisScale {
  if (options?.percentStacked) {
    return { min: 0, max: 1, step: 0.25, ticks: [0, 0.25, 0.5, 0.75, 1] }
  }

  const targetTicks = Math.max(2, options?.targetTicks ?? 5)
  let lo = Number.isFinite(minVal) ? minVal : 0
  let hi = Number.isFinite(maxVal) ? maxVal : 1
  if (lo > hi) {
    const tmp = lo
    lo = hi
    hi = tmp
  }

  if (options?.zeroBaseline) {
    if (lo > 0) lo = 0
    if (hi < 0) hi = 0
  }

  if (lo === hi) {
    if (lo === 0) {
      return { min: 0, max: 1, step: 0.25, ticks: [0, 0.25, 0.5, 0.75, 1] }
    }
    const pad = Math.abs(lo) * 0.2 || 1
    lo -= pad
    hi += pad
    if (options?.zeroBaseline) {
      if (lo > 0) lo = 0
      if (hi < 0) hi = 0
    }
  }

  const rawRange = hi - lo
  const rawStep = rawRange / targetTicks
  const exp = Math.floor(Math.log10(rawStep))
  const pow10 = Math.pow(10, exp)
  const frac = rawStep / pow10
  const niceFrac = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10
  const step = niceFrac * pow10

  const niceMin = Math.floor(lo / step + 1e-9) * step
  const niceMax = Math.ceil(hi / step - 1e-9) * step
  const ticks: number[] = []
  const count = Math.min(20, Math.max(2, Math.round((niceMax - niceMin) / step) + 1))
  for (let i = 0; i < count; i++) {
    const raw = niceMin + i * step
    // Clean floating-point noise (e.g. 0.30000000000000004)
    const rounded = Math.abs(raw) < step * 1e-9 ? 0 : Number(raw.toPrecision(12))
    ticks.push(rounded)
  }

  return {
    min: ticks[0] ?? niceMin,
    max: ticks[ticks.length - 1] ?? niceMax,
    step,
    ticks
  }
}

function resolveOffsetAt(
  index: number,
  offsets: readonly number[],
  fallbackSize: number
): number {
  const clamped = Math.max(0, Math.floor(index))
  if (clamped < offsets.length) return offsets[clamped]!
  const lastIdx = Math.max(0, offsets.length - 1)
  const lastOffset = offsets[lastIdx] ?? 0
  return lastOffset + (clamped - lastIdx) * fallbackSize
}

function findIndexAndRemainder(
  px: number,
  offsets: readonly number[],
  fallbackSize: number,
  maxIndex: number
): { index: number; offsetPx: number } {
  const safePx = Math.max(0, Math.round(px))
  const len = offsets.length
  if (len <= 1) {
    const idx = Math.min(maxIndex, Math.floor(safePx / fallbackSize))
    return { index: idx, offsetPx: safePx - idx * fallbackSize }
  }
  const maxOffset = offsets[len - 1]!
  if (safePx >= maxOffset) {
    const extraCols = Math.floor((safePx - maxOffset) / fallbackSize)
    const idx = Math.min(maxIndex, len - 1 + extraCols)
    const base = maxOffset + (idx - (len - 1)) * fallbackSize
    return { index: idx, offsetPx: Math.max(0, safePx - base) }
  }

  let lo = 0
  let hi = len - 2
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const start = offsets[mid]!
    const end = offsets[mid + 1]!
    if (safePx < start) {
      hi = mid - 1
    } else if (safePx >= end) {
      lo = mid + 1
    } else {
      return { index: Math.min(maxIndex, mid), offsetPx: safePx - start }
    }
  }
  const idx = Math.min(maxIndex, Math.max(0, lo))
  return { index: idx, offsetPx: Math.max(0, safePx - (offsets[idx] ?? 0)) }
}

/** Convert a cell-based `<xdr:twoCellAnchor>` into grid-canvas pixel coordinates. */
export function resolveChartPixelRect(
  anchor: SpreadsheetChartAnchor,
  colOffsets: readonly number[],
  rowOffsets: readonly number[],
  defaultColWidth = 100,
  defaultRowHeight = 26
): ChartPixelRect {
  const left = Math.max(
    0,
    Math.round(resolveOffsetAt(anchor.fromCol, colOffsets, defaultColWidth) + anchor.fromColOffPx)
  )
  const top = Math.max(
    0,
    Math.round(resolveOffsetAt(anchor.fromRow, rowOffsets, defaultRowHeight) + anchor.fromRowOffPx)
  )
  const right = Math.round(
    resolveOffsetAt(anchor.toCol, colOffsets, defaultColWidth) + anchor.toColOffPx
  )
  const bottom = Math.round(
    resolveOffsetAt(anchor.toRow, rowOffsets, defaultRowHeight) + anchor.toRowOffPx
  )
  return {
    left,
    top,
    width: Math.max(MIN_CHART_WIDTH, right - left),
    height: Math.max(MIN_CHART_HEIGHT, bottom - top)
  }
}

/** Convert grid-canvas pixel coordinates back into a `<xdr:twoCellAnchor>`. */
export function pixelRectToTwoCellAnchor(
  rect: ChartPixelRect,
  colOffsets: readonly number[],
  rowOffsets: readonly number[],
  defaultColWidth = 100,
  defaultRowHeight = 26
): SpreadsheetChartAnchor {
  const left = Math.max(0, Math.round(rect.left))
  const top = Math.max(0, Math.round(rect.top))
  const width = Math.max(MIN_CHART_WIDTH, Math.round(rect.width))
  const height = Math.max(MIN_CHART_HEIGHT, Math.round(rect.height))

  const fromX = findIndexAndRemainder(left, colOffsets, defaultColWidth, EXCEL_MAX_COL)
  const fromY = findIndexAndRemainder(top, rowOffsets, defaultRowHeight, EXCEL_MAX_ROW)
  const toX = findIndexAndRemainder(left + width, colOffsets, defaultColWidth, EXCEL_MAX_COL)
  const toY = findIndexAndRemainder(top + height, rowOffsets, defaultRowHeight, EXCEL_MAX_ROW)

  return {
    fromCol: fromX.index,
    fromRow: fromY.index,
    fromColOffPx: fromX.offsetPx,
    fromRowOffPx: fromY.offsetPx,
    toCol: toX.index,
    toRow: toY.index,
    toColOffPx: toX.offsetPx,
    toRowOffPx: toY.offsetPx
  }
}

export function cloneChart(chart: SpreadsheetChart): SpreadsheetChart {
  return {
    ...chart,
    anchor: { ...chart.anchor },
    series: chart.series.map((s) => ({
      ...s,
      ...(s.cachedCategories ? { cachedCategories: [...s.cachedCategories] } : {}),
      ...(s.cachedValues ? { cachedValues: [...s.cachedValues] } : {}),
      ...(s.cachedXValues ? { cachedXValues: [...s.cachedXValues] } : {})
    }))
  }
}

export function generateNextChartId(wb: SpreadsheetWorkbookData): string {
  const used = new Set<string>()
  for (const s of wb.sheets) {
    for (const c of s.charts ?? []) used.add(c.id)
  }
  let n = 1
  while (used.has(`chart-${n}`)) n++
  return `chart-${n}`
}

function shiftChartFormulaString(
  formula: string | undefined,
  axis: ShiftAxis,
  atIndex: number,
  delta: number,
  isTargetSheet: boolean,
  targetSheetName: string
): string | undefined {
  if (!formula || !formula.trim()) return formula
  if (isExternalWorkbookFormula(formula)) return formula
  const hadEq = formula.trim().startsWith('=')
  let next = hadEq ? formula.trim() : `=${formula.trim()}`
  if (isTargetSheet) {
    next = shiftFormulaRefs(next, axis, atIndex, delta, { shiftAbsolute: true })
  }
  next = shiftSheetFormulaRefs(next, targetSheetName, axis, atIndex, delta, { shiftAbsolute: true })
  return hadEq ? next : next.slice(1)
}

function shiftAnchorIndex(
  val: number,
  atIndex: number,
  delta: number,
  maxBound: number
): number {
  if (delta > 0) {
    return val >= atIndex ? Math.min(maxBound, val + delta) : val
  }
  const delEnd = atIndex - delta - 1
  if (val > delEnd) return Math.max(0, val + delta)
  if (val >= atIndex) return atIndex
  return val
}

function clearSeriesCaches(s: SpreadsheetChartSeries): SpreadsheetChartSeries {
  const next = { ...s }
  delete next.cachedCategories
  delete next.cachedValues
  delete next.cachedXValues
  return next
}

/** Shift chart series formulas (with `shiftAbsolute: true`) and target-sheet anchors on row/col insert/delete. */
export function shiftChartsForAxis(
  charts: readonly SpreadsheetChart[] | undefined,
  axis: ShiftAxis,
  atIndex: number,
  delta: number,
  isTargetSheet: boolean,
  targetSheetName: string
): SpreadsheetChart[] | undefined {
  if (!charts || charts.length === 0) return undefined
  return charts.map((chart) => {
    let formulaChanged = false
    const nextSeries = chart.series.map((s) => {
      const nextName = shiftChartFormulaString(s.nameFormula, axis, atIndex, delta, isTargetSheet, targetSheetName)
      const nextCat = shiftChartFormulaString(s.categoriesFormula, axis, atIndex, delta, isTargetSheet, targetSheetName)
      const nextVal = shiftChartFormulaString(s.valuesFormula, axis, atIndex, delta, isTargetSheet, targetSheetName)
      const nextX = shiftChartFormulaString(s.xValuesFormula, axis, atIndex, delta, isTargetSheet, targetSheetName)
      const sChanged =
        nextName !== s.nameFormula ||
        nextCat !== s.categoriesFormula ||
        nextVal !== s.valuesFormula ||
        nextX !== s.xValuesFormula
      if (!sChanged) return { ...s }
      formulaChanged = true
      const cleaned = clearSeriesCaches(s)
      return {
        ...cleaned,
        ...(nextName !== undefined ? { nameFormula: nextName } : {}),
        ...(nextCat !== undefined ? { categoriesFormula: nextCat } : {}),
        ...(nextVal !== undefined ? { valuesFormula: nextVal } : {}),
        ...(nextX !== undefined ? { xValuesFormula: nextX } : {})
      }
    })

    const nextAnchor: SpreadsheetChartAnchor = { ...chart.anchor }
    if (isTargetSheet) {
      if (axis === 'row') {
        nextAnchor.fromRow = shiftAnchorIndex(nextAnchor.fromRow, atIndex, delta, EXCEL_MAX_ROW)
        nextAnchor.toRow = Math.max(
          nextAnchor.fromRow,
          shiftAnchorIndex(nextAnchor.toRow, atIndex, delta, EXCEL_MAX_ROW)
        )
      } else {
        nextAnchor.fromCol = shiftAnchorIndex(nextAnchor.fromCol, atIndex, delta, EXCEL_MAX_COL)
        nextAnchor.toCol = Math.max(
          nextAnchor.fromCol,
          shiftAnchorIndex(nextAnchor.toCol, atIndex, delta, EXCEL_MAX_COL)
        )
      }
    }

    return {
      ...chart,
      anchor: nextAnchor,
      series: nextSeries,
      ...(formulaChanged && !chart.unsupportedType ? { ooxmlModified: true } : {})
    }
  })
}

/** Rewrite sheet prefixes in chart series formulas when a worksheet is renamed. */
export function renameSheetInCharts(
  charts: readonly SpreadsheetChart[] | undefined,
  oldName: string,
  newName: string
): SpreadsheetChart[] | undefined {
  if (!charts || charts.length === 0) return undefined
  const rewrite = (f: string | undefined): string | undefined => {
    if (!f || !f.trim() || isExternalWorkbookFormula(f)) return f
    const hadEq = f.trim().startsWith('=')
    const next = renameSheetInFormula(hadEq ? f.trim() : `=${f.trim()}`, oldName, newName)
    return hadEq ? next : next.slice(1)
  }
  return charts.map((chart) => {
    let changed = false
    const nextSeries = chart.series.map((s) => {
      const nextName = rewrite(s.nameFormula)
      const nextCat = rewrite(s.categoriesFormula)
      const nextVal = rewrite(s.valuesFormula)
      const nextX = rewrite(s.xValuesFormula)
      if (
        nextName === s.nameFormula &&
        nextCat === s.categoriesFormula &&
        nextVal === s.valuesFormula &&
        nextX === s.xValuesFormula
      ) {
        return { ...s }
      }
      changed = true
      return {
        ...s,
        ...(nextName !== undefined ? { nameFormula: nextName } : {}),
        ...(nextCat !== undefined ? { categoriesFormula: nextCat } : {}),
        ...(nextVal !== undefined ? { valuesFormula: nextVal } : {}),
        ...(nextX !== undefined ? { xValuesFormula: nextX } : {})
      }
    })
    return {
      ...chart,
      series: nextSeries,
      ...(changed && !chart.unsupportedType ? { ooxmlModified: true } : {})
    }
  })
}

/** Rewrite structured table/column references inside chart series formulas. */
export function rewriteStructuredRefsInCharts(
  charts: readonly SpreadsheetChart[] | undefined,
  options: {
    oldTableName?: string
    newTableName?: string
    tableName?: string
    oldColName?: string
    newColName?: string
  }
): SpreadsheetChart[] | undefined {
  if (!charts || charts.length === 0) return undefined
  const rewrite = (f: string | undefined): string | undefined => {
    if (!f || !f.trim() || isExternalWorkbookFormula(f)) return f
    const hadEq = f.trim().startsWith('=')
    const next = rewriteStructuredRefsInFormula(hadEq ? f.trim() : `=${f.trim()}`, options)
    return hadEq ? next : next.slice(1)
  }
  return charts.map((chart) => {
    let changed = false
    const nextSeries = chart.series.map((s) => {
      const nextName = rewrite(s.nameFormula)
      const nextCat = rewrite(s.categoriesFormula)
      const nextVal = rewrite(s.valuesFormula)
      const nextX = rewrite(s.xValuesFormula)
      if (
        nextName === s.nameFormula &&
        nextCat === s.categoriesFormula &&
        nextVal === s.valuesFormula &&
        nextX === s.xValuesFormula
      ) {
        return { ...s }
      }
      changed = true
      const cleaned = clearSeriesCaches(s)
      return {
        ...cleaned,
        ...(nextName !== undefined ? { nameFormula: nextName } : {}),
        ...(nextCat !== undefined ? { categoriesFormula: nextCat } : {}),
        ...(nextVal !== undefined ? { valuesFormula: nextVal } : {}),
        ...(nextX !== undefined ? { xValuesFormula: nextX } : {})
      }
    })
    return {
      ...chart,
      series: nextSeries,
      ...(changed && !chart.unsupportedType ? { ooxmlModified: true } : {})
    }
  })
}

/** Convert structured references targeting `table` inside chart series formulas into concrete A1 refs. */
export function convertTableStructuredRefsInCharts(
  charts: readonly SpreadsheetChart[] | undefined,
  wb: SpreadsheetWorkbookData,
  sheetIdx: number,
  tableSheetIdx: number,
  table: SpreadsheetTable
): SpreadsheetChart[] | undefined {
  if (!charts || charts.length === 0) return undefined
  const convert = (f: string | undefined): string | undefined => {
    if (!f || !f.trim() || isExternalWorkbookFormula(f)) return f
    const hadEq = f.trim().startsWith('=')
    const next = convertTableStructuredRefsToA1(
      hadEq ? f.trim() : `=${f.trim()}`,
      wb,
      sheetIdx,
      0,
      tableSheetIdx,
      table,
      -1
    )
    return hadEq ? next : next.slice(1)
  }
  return charts.map((chart) => {
    let changed = false
    const nextSeries = chart.series.map((s) => {
      const nextName = convert(s.nameFormula)
      const nextCat = convert(s.categoriesFormula)
      const nextVal = convert(s.valuesFormula)
      const nextX = convert(s.xValuesFormula)
      if (
        nextName === s.nameFormula &&
        nextCat === s.categoriesFormula &&
        nextVal === s.valuesFormula &&
        nextX === s.xValuesFormula
      ) {
        return { ...s }
      }
      changed = true
      const cleaned = clearSeriesCaches(s)
      return {
        ...cleaned,
        ...(nextName !== undefined ? { nameFormula: nextName } : {}),
        ...(nextCat !== undefined ? { categoriesFormula: nextCat } : {}),
        ...(nextVal !== undefined ? { valuesFormula: nextVal } : {}),
        ...(nextX !== undefined ? { xValuesFormula: nextX } : {})
      }
    })
    return {
      ...chart,
      series: nextSeries,
      ...(changed && !chart.unsupportedType ? { ooxmlModified: true } : {})
    }
  })
}
