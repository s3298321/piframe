/**
 * Pure Excel Conditional Formatting evaluation engine.
 *
 * Evaluates differential-style rules (`cellIs`, text, blanks, errors, duplicate/unique,
 * `top10`, `aboveAverage`, `expression`) and visual range formats (`colorScale`, `dataBar`,
 * `iconSet`) with bounded range statistics over populated cells, ISO date string coercion,
 * tri-state differential font flags, independent per-overlay visual composition, and Excel
 * `priority` / `stopIfTrue` precedence.
 */

import type {
  SpreadsheetCellBorders,
  SpreadsheetCellData,
  SpreadsheetCellValue,
  SpreadsheetCfColorScaleStop,
  SpreadsheetCfIconSetName,
  SpreadsheetCfOperator,
  SpreadsheetCfValueObject,
  SpreadsheetConditionalFormatRule,
  SpreadsheetConditionalFormatRuleType,
  SpreadsheetDifferentialStyle,
  SpreadsheetMergeRange,
  SpreadsheetSheetData,
  SpreadsheetWorkbookData
} from '@shared/types'
import { ERROR_CODE_RE } from './formula-types'
import { evaluateWorkbookExpression, formatCellDisplay } from './formulas'
import { datePartsToExcelSerial } from './numfmt'
import {
  type CellCoord,
  formatCellRef,
  parseCellRef,
  shiftRelativeCellRefs
} from './refs'

export const MODELED_CF_TYPES: ReadonlySet<SpreadsheetConditionalFormatRuleType> = new Set([
  'cellIs',
  'containsText',
  'notContainsText',
  'beginsWith',
  'endsWith',
  'containsBlanks',
  'notContainsBlanks',
  'containsErrors',
  'notContainsErrors',
  'duplicateValues',
  'uniqueValues',
  'top10',
  'aboveAverage',
  'expression',
  'colorScale',
  'dataBar',
  'iconSet'
])

export const CF_ICON_SET_COUNTS: Readonly<Record<SpreadsheetCfIconSetName, 3 | 4 | 5>> = {
  '3Arrows': 3,
  '3ArrowsGray': 3,
  '3Flags': 3,
  '3TrafficLights1': 3,
  '3TrafficLights2': 3,
  '3Signs': 3,
  '3Symbols': 3,
  '3Symbols2': 3,
  '4Arrows': 4,
  '4ArrowsGray': 4,
  '4RedToBlack': 4,
  '4Rating': 4,
  '4TrafficLights': 4,
  '5Arrows': 5,
  '5ArrowsGray': 5,
  '5Rating': 5,
  '5Quarters': 5
}

export interface ResolvedDataBar {
  /** Bar fill ratio clamped to `0..1`. */
  ratio: number
  /** Normalized `#RRGGBB` fill color. */
  color: string
  /** Whether to show cell text alongside the bar. */
  showValue: boolean
}

export interface ResolvedIcon {
  set: SpreadsheetCfIconSetName
  /** 0-based icon index from lowest (`0`) to highest (`count - 1`), already accounting for `reverse`. */
  index: number
  /** Total icons in the set (3, 4, or 5). */
  count: number
  /** Whether to show cell text alongside the icon. */
  showValue: boolean
}

export interface ResolvedConditionalFormat {
  /** Merged differential style properties from matching rules (plus colorScale fill when applicable). */
  style?: SpreadsheetDifferentialStyle
  /** Contrast foreground ink chosen for an interpolated `colorScale` background when no explicit text color applies. */
  autoContrastText?: string
  dataBar?: ResolvedDataBar
  icon?: ResolvedIcon
}

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const NUMERIC_LITERAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/

function parseIsoDateToSerial(raw: string): number | null {
  const m = ISO_DATE_ONLY_RE.exec(raw.trim())
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const check = new Date(Date.UTC(year, month - 1, day))
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null
  }
  return datePartsToExcelSerial(year, month, day, 0, 0, 0, false)
}

function coerceNumericValue(val: SpreadsheetCellValue | undefined): number | null {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null
  }
  if (typeof val === 'string') {
    const trimmed = val.trim()
    if (!trimmed || ERROR_CODE_RE.test(trimmed)) return null
    const dateSerial = parseIsoDateToSerial(trimmed)
    if (dateSerial !== null) return dateSerial
  }
  return null
}

function isBlankCell(cell: SpreadsheetCellData | undefined): boolean {
  if (!cell) return true
  if (cell.value === undefined || cell.value === null) return true
  if (typeof cell.value === 'string' && cell.value.trim() === '') return true
  return false
}

function isErrorCell(cell: SpreadsheetCellData | undefined): boolean {
  if (!cell) return false
  if (typeof cell.value === 'string' && ERROR_CODE_RE.test(cell.value.trim())) return true
  if (typeof cell.display === 'string' && ERROR_CODE_RE.test(cell.display.trim())) return true
  return false
}

function getCellTextForCf(cell: SpreadsheetCellData | undefined): string {
  if (!cell) return ''
  if (cell.display !== undefined) return cell.display
  if (cell.value !== undefined && cell.value !== null) {
    return formatCellDisplay(cell.value, cell.style?.numFmt)
  }
  return ''
}

function rangeContainsCoord(ranges: readonly SpreadsheetMergeRange[], row: number, col: number): boolean {
  for (const r of ranges) {
    if (row >= r.startRow && row <= r.endRow && col >= r.startCol && col <= r.endCol) {
      return true
    }
  }
  return false
}

interface PopulatedCellEntry {
  row: number
  col: number
  address: string
  cell: SpreadsheetCellData
}

function collectPopulatedCellsInRanges(
  populated: readonly PopulatedCellEntry[],
  ranges: readonly SpreadsheetMergeRange[]
): PopulatedCellEntry[] {
  const out: PopulatedCellEntry[] = []
  for (const entry of populated) {
    if (rangeContainsCoord(ranges, entry.row, entry.col)) {
      out.push(entry)
    }
  }
  return out
}

function evalRuleFormulaAt(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  rawFormula: string | undefined,
  anchorRow: number,
  anchorCol: number,
  row: number,
  col: number
): { value: SpreadsheetCellValue; isError: boolean } {
  if (!rawFormula) return { value: null, isError: false }
  const trimmed = rawFormula.trim()
  if (!trimmed) return { value: null, isError: false }

  // Fast path: plain numeric literal
  if (NUMERIC_LITERAL_RE.test(trimmed)) {
    const n = Number(trimmed)
    if (Number.isFinite(n)) return { value: n, isError: false }
  }

  // Fast path: plain quoted string literal (no internal quotes except escaped "")
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    let validPlain = true
    for (let i = 1; i < trimmed.length - 1; i++) {
      if (trimmed[i] === '"') {
        if (trimmed[i + 1] === '"' && i + 1 < trimmed.length - 1) {
          i++
        } else {
          validPlain = false
          break
        }
      }
    }
    if (validPlain) {
      const inner = trimmed.slice(1, -1).replaceAll('""', '"')
      return { value: inner, isError: false }
    }
  }

  // Fast path: unquoted ISO date literal (e.g., "2026-01-01" stored directly as operand)
  const isoSerial = parseIsoDateToSerial(trimmed)
  if (isoSerial !== null) {
    return { value: isoSerial, isError: false }
  }

  const withEquals = trimmed.startsWith('=') ? trimmed : `=${trimmed}`
  const dRow = row - anchorRow
  const dCol = col - anchorCol
  const shifted = dRow !== 0 || dCol !== 0 ? shiftRelativeCellRefs(withEquals, dRow, dCol) : withEquals
  const expr = shifted.startsWith('=') ? shifted.slice(1) : shifted
  const res = evaluateWorkbookExpression(wb, sheetIndex, row, col, expr)
  if (res.errorCode) {
    return { value: res.errorCode, isError: true }
  }
  return { value: res.scalar, isError: false }
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim())
  if (!m) return null
  const n = Number.parseInt(m[1]!, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function formatHexRgb(r: number, g: number, b: number): string {
  const clampByte = (x: number): number => Math.min(255, Math.max(0, Math.round(x)))
  return (
    '#' +
    [clampByte(r), clampByte(g), clampByte(b)]
      .map((c) => c.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  )
}

function interpolateHexColor(c1: string, c2: string, t: number): string {
  const rgb1 = parseHexRgb(c1)
  const rgb2 = parseHexRgb(c2)
  if (!rgb1 || !rgb2) return c2.toUpperCase()
  const clamped = Math.min(1, Math.max(0, t))
  return formatHexRgb(
    rgb1[0] + (rgb2[0] - rgb1[0]) * clamped,
    rgb1[1] + (rgb2[1] - rgb1[1]) * clamped,
    rgb1[2] + (rgb2[2] - rgb1[2]) * clamped
  )
}

function contrastInkForHex(hex: string): string {
  const rgb = parseHexRgb(hex)
  if (!rgb) return '#111827'
  const lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]
  return lum > 150 ? '#111827' : '#F8FAFC'
}

function computePercentile(sortedNums: readonly number[], pct: number): number {
  if (sortedNums.length === 0) return 0
  if (sortedNums.length === 1) return sortedNums[0]!
  const clamped = Math.min(100, Math.max(0, pct))
  const pos = (clamped / 100) * (sortedNums.length - 1)
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sortedNums[lo]!
  return sortedNums[lo]! + (sortedNums[hi]! - sortedNums[lo]!) * (pos - lo)
}

function resolveCfvoValue(
  cfvo: SpreadsheetCfValueObject,
  sortedNums: readonly number[],
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  anchorRow: number,
  anchorCol: number
): number {
  const minVal = sortedNums.length > 0 ? sortedNums[0]! : 0
  const maxVal = sortedNums.length > 0 ? sortedNums[sortedNums.length - 1]! : 0
  switch (cfvo.type) {
    case 'min':
      return minVal
    case 'max':
      return maxVal
    case 'num': {
      const n = Number(cfvo.value ?? 0)
      return Number.isFinite(n) ? n : 0
    }
    case 'percent': {
      const p = Number(cfvo.value ?? 0)
      if (!Number.isFinite(p)) return minVal
      return minVal + (maxVal - minVal) * (p / 100)
    }
    case 'percentile': {
      const p = Number(cfvo.value ?? 0)
      return Number.isFinite(p) ? computePercentile(sortedNums, p) : minVal
    }
    case 'formula': {
      const evaluated = evalRuleFormulaAt(wb, sheetIndex, cfvo.value, anchorRow, anchorCol, anchorRow, anchorCol)
      const coerced = coerceNumericValue(evaluated.value)
      return coerced ?? 0
    }
  }
}

interface RulePrecomputedState {
  rule: SpreadsheetConditionalFormatRule
  anchorRow: number
  anchorCol: number
  /** For duplicateValues / uniqueValues: map from normalized key -> count. */
  valueCounts?: Map<string, number>
  /** For top10: numeric cutoff threshold (null if no numeric values). */
  top10Cutoff?: number | null
  /** For aboveAverage: computed threshold (null if no numeric values). */
  avgThreshold?: number | null
  /** For colorScale: resolved numeric stop values + colors. */
  colorStops?: Array<{ value: number; color: string }>
  /** For dataBar: resolved [min, max] bounds. */
  barBounds?: { min: number; max: number; color: string; showValue: boolean }
  /** For iconSet: resolved ascending threshold values + gte flags. */
  iconThresholds?: {
    set: SpreadsheetCfIconSetName
    count: 3 | 4 | 5
    thresholds: Array<{ value: number; gte: boolean }>
    reverse: boolean
    showValue: boolean
  }
}

function duplicateValueKey(cell: SpreadsheetCellData | undefined): string | null {
  if (isBlankCell(cell) || !cell) return null
  if (typeof cell.value === 'number' && Number.isFinite(cell.value)) {
    return `n:${cell.value}`
  }
  if (typeof cell.value === 'boolean') {
    return `b:${cell.value}`
  }
  if (typeof cell.value === 'string') {
    return `s:${cell.value.trim().toLowerCase()}`
  }
  return null
}

function precomputeRuleState(
  rule: SpreadsheetConditionalFormatRule,
  populated: readonly PopulatedCellEntry[],
  wb: SpreadsheetWorkbookData,
  sheetIndex: number
): RulePrecomputedState {
  const anchorRow = rule.ranges[0]?.startRow ?? 0
  const anchorCol = rule.ranges[0]?.startCol ?? 0
  const state: RulePrecomputedState = { rule, anchorRow, anchorCol }

  if (rule.type === 'duplicateValues' || rule.type === 'uniqueValues') {
    const counts = new Map<string, number>()
    for (const entry of collectPopulatedCellsInRanges(populated, rule.ranges)) {
      const k = duplicateValueKey(entry.cell)
      if (k !== null) {
        counts.set(k, (counts.get(k) ?? 0) + 1)
      }
    }
    state.valueCounts = counts
  } else if (
    rule.type === 'top10' ||
    rule.type === 'aboveAverage' ||
    rule.type === 'colorScale' ||
    rule.type === 'dataBar' ||
    rule.type === 'iconSet'
  ) {
    const nums: number[] = []
    for (const entry of collectPopulatedCellsInRanges(populated, rule.ranges)) {
      const n = coerceNumericValue(entry.cell.value)
      if (n !== null) nums.push(n)
    }
    nums.sort((a, b) => a - b)

    if (rule.type === 'top10') {
      if (nums.length === 0) {
        state.top10Cutoff = null
      } else {
        const rawRank = Math.min(1000, Math.max(1, Math.floor(rule.rank ?? 10)))
        const k = rule.percent
          ? Math.max(1, Math.min(nums.length, Math.floor((nums.length * rawRank) / 100)))
          : Math.min(nums.length, rawRank)
        state.top10Cutoff = rule.bottom ? nums[k - 1]! : nums[nums.length - k]!
      }
    } else if (rule.type === 'aboveAverage') {
      if (nums.length === 0) {
        state.avgThreshold = null
      } else {
        const mean = nums.reduce((acc, n) => acc + n, 0) / nums.length
        let sd = 0
        if (rule.stdDev && rule.stdDev > 0 && nums.length > 1) {
          const variance =
            nums.reduce((acc, n) => acc + (n - mean) * (n - mean), 0) / (nums.length - 1)
          sd = Math.sqrt(variance)
        }
        const offset = (rule.stdDev ?? 0) * sd
        state.avgThreshold = rule.above === false ? mean - offset : mean + offset
      }
    } else if (rule.type === 'colorScale' && rule.colorScale && rule.colorScale.length >= 2) {
      state.colorStops = rule.colorScale.map((stop: SpreadsheetCfColorScaleStop) => ({
        value: resolveCfvoValue(stop, nums, wb, sheetIndex, anchorRow, anchorCol),
        color: stop.color
      }))
    } else if (rule.type === 'dataBar' && rule.dataBar) {
      const minObj: SpreadsheetCfValueObject = rule.dataBar.min ?? { type: 'min' }
      const maxObj: SpreadsheetCfValueObject = rule.dataBar.max ?? { type: 'max' }
      state.barBounds = {
        min: resolveCfvoValue(minObj, nums, wb, sheetIndex, anchorRow, anchorCol),
        max: resolveCfvoValue(maxObj, nums, wb, sheetIndex, anchorRow, anchorCol),
        color: rule.dataBar.color,
        showValue: rule.dataBar.showValue !== false
      }
    } else if (rule.type === 'iconSet' && rule.iconSet) {
      const setName = rule.iconSet.name
      const count = CF_ICON_SET_COUNTS[setName]
      if (count) {
        const thresholds = rule.iconSet.thresholds.slice(0, count - 1).map((cfvo) => ({
          value: resolveCfvoValue(cfvo, nums, wb, sheetIndex, anchorRow, anchorCol),
          gte: cfvo.gte !== false
        }))
        state.iconThresholds = {
          set: setName,
          count,
          thresholds,
          reverse: Boolean(rule.iconSet.reverse),
          showValue: rule.iconSet.showValue !== false
        }
      }
    }
  }

  return state
}

function compareCellIs(
  cell: SpreadsheetCellData | undefined,
  operator: SpreadsheetCfOperator,
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  state: RulePrecomputedState,
  row: number,
  col: number
): boolean {
  if (isBlankCell(cell) || isErrorCell(cell) || !cell) return false
  const f1 = evalRuleFormulaAt(wb, sheetIndex, state.rule.formula1, state.anchorRow, state.anchorCol, row, col)
  if (f1.isError) return false

  const cellNum = coerceNumericValue(cell.value)
  const v1Num = coerceNumericValue(f1.value)

  if (operator === 'between' || operator === 'notBetween') {
    const f2 = evalRuleFormulaAt(wb, sheetIndex, state.rule.formula2, state.anchorRow, state.anchorCol, row, col)
    if (f2.isError) return false
    const v2Num = coerceNumericValue(f2.value)
    if (cellNum === null || v1Num === null || v2Num === null) return false
    const lo = Math.min(v1Num, v2Num)
    const hi = Math.max(v1Num, v2Num)
    const inside = cellNum >= lo && cellNum <= hi
    return operator === 'between' ? inside : !inside
  }

  if (operator === 'equal' || operator === 'notEqual') {
    let eq = false
    if (cellNum !== null && v1Num !== null) {
      eq = cellNum === v1Num
    } else if (typeof cell.value === 'boolean' && typeof f1.value === 'boolean') {
      eq = cell.value === f1.value
    } else {
      const a = String(cell.value ?? '').trim().toLowerCase()
      const b = String(f1.value ?? '').trim().toLowerCase()
      eq = a === b
    }
    return operator === 'equal' ? eq : !eq
  }

  if (cellNum === null || v1Num === null) return false
  switch (operator) {
    case 'greaterThan':
      return cellNum > v1Num
    case 'greaterThanOrEqual':
      return cellNum >= v1Num
    case 'lessThan':
      return cellNum < v1Num
    case 'lessThanOrEqual':
      return cellNum <= v1Num
  }
}

function mergeDifferentialStyleLocked(
  target: SpreadsheetDifferentialStyle,
  locked: Set<string>,
  incoming: SpreadsheetDifferentialStyle | undefined
): boolean {
  if (!incoming) return false
  let applied = false

  const copyField = <K extends keyof Omit<SpreadsheetDifferentialStyle, 'borders'>>(key: K): void => {
    if (incoming[key] !== undefined && !locked.has(key)) {
      target[key] = incoming[key]
      locked.add(key)
      applied = true
    }
  }

  copyField('bold')
  copyField('italic')
  copyField('underline')
  copyField('strike')
  copyField('color')
  copyField('fill')
  copyField('numFmt')

  if (incoming.borders) {
    const sides = ['top', 'right', 'bottom', 'left'] as const
    for (const side of sides) {
      const val = incoming.borders[side]
      const lockKey = `border:${side}`
      if (val && !locked.has(lockKey)) {
        if (!target.borders) target.borders = {} as SpreadsheetCellBorders
        target.borders[side] = { ...val }
        locked.add(lockKey)
        applied = true
      }
    }
  }

  return applied
}

/**
 * Evaluates all conditional formatting rules on `sheetIndex` for the given `targetCells`
 * (or bounded populated/blank cells when `targetCells` is omitted).
 */
export function evaluateSheetConditionalFormats(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  targetCells?: ReadonlyArray<CellCoord>
): Map<string, ResolvedConditionalFormat> {
  const results = new Map<string, ResolvedConditionalFormat>()
  const sheet: SpreadsheetSheetData | undefined = wb.sheets[sheetIndex]
  const rules = sheet?.conditionalFormats
  if (!sheet || !rules || rules.length === 0) return results

  // Parse populated cells once
  const populated: PopulatedCellEntry[] = []
  let maxPopRow = -1
  let maxPopCol = -1
  for (const [address, cell] of Object.entries(sheet.cells)) {
    const coord = parseCellRef(address)
    if (!coord) continue
    populated.push({ row: coord.row, col: coord.col, address, cell })
    if (coord.row > maxPopRow) maxPopRow = coord.row
    if (coord.col > maxPopCol) maxPopCol = coord.col
  }

  // Sort rules by ascending Excel priority (tie-break by original array order)
  const orderedRules = rules
    .map((rule, idx) => ({ rule, idx }))
    .sort((a, b) => (a.rule.priority !== b.rule.priority ? a.rule.priority - b.rule.priority : a.idx - b.idx))
    .map((x) => x.rule)

  // Determine bounded coordinates to evaluate
  let coordsToEval: CellCoord[]
  if (targetCells !== undefined) {
    coordsToEval = targetCells as CellCoord[]
  } else {
    const seen = new Set<string>()
    coordsToEval = []
    const pushCoord = (row: number, col: number): void => {
      const k = `${row}:${col}`
      if (seen.has(k)) return
      seen.add(k)
      coordsToEval.push({ row, col })
    }
    for (const entry of populated) {
      pushCoord(entry.row, entry.col)
    }
    // For containsBlanks / expression rules that can match empty cells, bound to populated sheet bbox
    const boundRow = Math.max(0, maxPopRow)
    const boundCol = Math.max(0, maxPopCol)
    for (const rule of orderedRules) {
      if (rule.type !== 'containsBlanks' && rule.type !== 'expression') continue
      for (const r of rule.ranges) {
        const rStart = Math.max(0, r.startRow)
        const rEnd = Math.min(boundRow, r.endRow)
        const cStart = Math.max(0, r.startCol)
        const cEnd = Math.min(boundCol, r.endCol)
        if (rEnd < rStart || cEnd < cStart) continue
        // Safety cap to prevent gigantic sparse sheets from materializing millions of blank cells
        if ((rEnd - rStart + 1) * (cEnd - cStart + 1) > 25_000) continue
        for (let row = rStart; row <= rEnd; row++) {
          for (let col = cStart; col <= cEnd; col++) {
            pushCoord(row, col)
          }
        }
      }
    }
  }

  if (coordsToEval.length === 0) return results

  // Precompute per-rule range statistics once (filtering to rules that intersect at least one target coord)
  const activeStates: RulePrecomputedState[] = []
  for (const rule of orderedRules) {
    if (!rule.ranges || rule.ranges.length === 0) continue
    let intersects = false
    for (const coord of coordsToEval) {
      if (rangeContainsCoord(rule.ranges, coord.row, coord.col)) {
        intersects = true
        break
      }
    }
    if (!intersects) continue
    activeStates.push(precomputeRuleState(rule, populated, wb, sheetIndex))
  }

  if (activeStates.length === 0) return results

  // Evaluate each target coordinate against applicable active rules in priority order
  for (const coord of coordsToEval) {
    const address = formatCellRef(coord.row, coord.col)
    const cell = sheet.cells[address]
    const mergedStyle: SpreadsheetDifferentialStyle = {}
    const lockedFields = new Set<string>()
    let hasStyle = false
    let autoContrastText: string | undefined
    let dataBar: ResolvedDataBar | undefined
    let icon: ResolvedIcon | undefined

    for (const state of activeStates) {
      const rule = state.rule
      if (!rangeContainsCoord(rule.ranges, coord.row, coord.col)) continue

      // Visual overlay rules
      if (rule.type === 'colorScale') {
        const stops = state.colorStops
        if (!stops || stops.length < 2 || lockedFields.has('fill')) continue
        const numVal = coerceNumericValue(cell?.value)
        if (numVal === null) continue
        let fillHex: string
        if (numVal <= stops[0]!.value) {
          fillHex = stops[0]!.color.toUpperCase()
        } else if (numVal >= stops[stops.length - 1]!.value) {
          fillHex = stops[stops.length - 1]!.color.toUpperCase()
        } else {
          fillHex = stops[stops.length - 1]!.color.toUpperCase()
          for (let i = 0; i < stops.length - 1; i++) {
            const lo = stops[i]!
            const hi = stops[i + 1]!
            if (numVal >= lo.value && numVal <= hi.value) {
              const span = hi.value - lo.value
              fillHex = span === 0 ? hi.color.toUpperCase() : interpolateHexColor(lo.color, hi.color, (numVal - lo.value) / span)
              break
            }
          }
        }
        mergedStyle.fill = fillHex
        lockedFields.add('fill')
        autoContrastText = contrastInkForHex(fillHex)
        hasStyle = true
        continue
      }

      if (rule.type === 'dataBar') {
        const bounds = state.barBounds
        if (!bounds || dataBar !== undefined) continue
        const numVal = coerceNumericValue(cell?.value)
        if (numVal === null) continue
        const span = bounds.max - bounds.min
        const ratio =
          span > 0
            ? Math.min(1, Math.max(0, (numVal - bounds.min) / span))
            : numVal >= bounds.max
              ? 1
              : 0
        dataBar = { ratio, color: bounds.color, showValue: bounds.showValue }
        continue
      }

      if (rule.type === 'iconSet') {
        const cfg = state.iconThresholds
        if (!cfg || icon !== undefined) continue
        const numVal = coerceNumericValue(cell?.value)
        if (numVal === null) continue
        let rawIndex = 0
        for (let k = cfg.thresholds.length - 1; k >= 0; k--) {
          const t = cfg.thresholds[k]!
          if (t.gte ? numVal >= t.value : numVal > t.value) {
            rawIndex = k + 1
            break
          }
        }
        const finalIndex = cfg.reverse ? cfg.count - 1 - rawIndex : rawIndex
        icon = {
          set: cfg.set,
          index: finalIndex,
          count: cfg.count,
          showValue: cfg.showValue
        }
        continue
      }

      // Differential-style rules
      let matched = false
      switch (rule.type) {
        case 'cellIs':
          matched = compareCellIs(cell, rule.operator ?? 'equal', wb, sheetIndex, state, coord.row, coord.col)
          break
        case 'containsText': {
          const needle = (rule.text ?? '').toLowerCase()
          matched = needle.length > 0 && !isBlankCell(cell) && getCellTextForCf(cell).toLowerCase().includes(needle)
          break
        }
        case 'notContainsText': {
          const needle = (rule.text ?? '').toLowerCase()
          matched = needle.length > 0 && !getCellTextForCf(cell).toLowerCase().includes(needle)
          break
        }
        case 'beginsWith': {
          const needle = (rule.text ?? '').toLowerCase()
          matched = needle.length > 0 && !isBlankCell(cell) && getCellTextForCf(cell).toLowerCase().startsWith(needle)
          break
        }
        case 'endsWith': {
          const needle = (rule.text ?? '').toLowerCase()
          matched = needle.length > 0 && !isBlankCell(cell) && getCellTextForCf(cell).toLowerCase().endsWith(needle)
          break
        }
        case 'containsBlanks':
          matched = isBlankCell(cell)
          break
        case 'notContainsBlanks':
          matched = !isBlankCell(cell)
          break
        case 'containsErrors':
          matched = isErrorCell(cell)
          break
        case 'notContainsErrors':
          matched = !isErrorCell(cell)
          break
        case 'duplicateValues': {
          const k = duplicateValueKey(cell)
          matched = k !== null && (state.valueCounts?.get(k) ?? 0) > 1
          break
        }
        case 'uniqueValues': {
          const k = duplicateValueKey(cell)
          matched = k !== null && (state.valueCounts?.get(k) ?? 0) === 1
          break
        }
        case 'top10': {
          const cutoff = state.top10Cutoff
          const numVal = coerceNumericValue(cell?.value)
          if (cutoff !== null && cutoff !== undefined && numVal !== null) {
            matched = rule.bottom ? numVal <= cutoff : numVal >= cutoff
          }
          break
        }
        case 'aboveAverage': {
          const threshold = state.avgThreshold
          const numVal = coerceNumericValue(cell?.value)
          if (threshold !== null && threshold !== undefined && numVal !== null) {
            if (rule.above === false) {
              matched = rule.equalAverage ? numVal <= threshold : numVal < threshold
            } else {
              matched = rule.equalAverage ? numVal >= threshold : numVal > threshold
            }
          }
          break
        }
        case 'expression': {
          const ev = evalRuleFormulaAt(wb, sheetIndex, rule.formula1, state.anchorRow, state.anchorCol, coord.row, coord.col)
          if (!ev.isError) {
            matched = ev.value === true || (typeof ev.value === 'number' && ev.value !== 0)
          }
          break
        }
      }

      if (matched) {
        if (mergeDifferentialStyleLocked(mergedStyle, lockedFields, rule.style)) {
          hasStyle = true
        }
        if (rule.stopIfTrue) {
          break
        }
      }
    }

    if (hasStyle || dataBar !== undefined || icon !== undefined) {
      const resolved: ResolvedConditionalFormat = {}
      if (hasStyle) resolved.style = mergedStyle
      if (autoContrastText !== undefined && !lockedFields.has('color')) {
        resolved.autoContrastText = autoContrastText
      }
      if (dataBar !== undefined) resolved.dataBar = dataBar
      if (icon !== undefined) resolved.icon = icon
      results.set(address, resolved)
    }
  }

  return results
}

const OPERATOR_LABELS: Readonly<Record<SpreadsheetCfOperator, string>> = {
  lessThan: '<',
  lessThanOrEqual: '≤',
  equal: '=',
  notEqual: '≠',
  greaterThanOrEqual: '≥',
  greaterThan: '>',
  between: 'between',
  notBetween: 'not between'
}

/** Formats a concise human-readable description of a conditional formatting rule for UI & Pi tools. */
export function summarizeConditionalFormatRule(rule: SpreadsheetConditionalFormatRule): string {
  switch (rule.type) {
    case 'cellIs': {
      const op = rule.operator ?? 'equal'
      if (op === 'between' || op === 'notBetween') {
        return `Cell Value ${OPERATOR_LABELS[op]} ${rule.formula1 ?? ''} and ${rule.formula2 ?? ''}`
      }
      return `Cell Value ${OPERATOR_LABELS[op]} ${rule.formula1 ?? ''}`
    }
    case 'containsText':
      return `Text contains "${rule.text ?? ''}"`
    case 'notContainsText':
      return `Text does not contain "${rule.text ?? ''}"`
    case 'beginsWith':
      return `Text begins with "${rule.text ?? ''}"`
    case 'endsWith':
      return `Text ends with "${rule.text ?? ''}"`
    case 'containsBlanks':
      return 'Blanks'
    case 'notContainsBlanks':
      return 'Not Blank'
    case 'containsErrors':
      return 'Errors'
    case 'notContainsErrors':
      return 'No Errors'
    case 'duplicateValues':
      return 'Duplicate Values'
    case 'uniqueValues':
      return 'Unique Values'
    case 'top10': {
      const dir = rule.bottom ? 'Bottom' : 'Top'
      const rank = rule.rank ?? 10
      return `${dir} ${rank}${rule.percent ? '%' : ''}`
    }
    case 'aboveAverage': {
      const base = rule.above === false ? 'Below Average' : 'Above Average'
      return rule.stdDev ? `${base} (${rule.stdDev}σ)` : base
    }
    case 'expression': {
      const f = rule.formula1 ?? ''
      return `Formula: ${f.startsWith('=') ? f : `=${f}`}`
    }
    case 'colorScale':
      return `${rule.colorScale?.length ?? 2}-Color Scale`
    case 'dataBar':
      return 'Data Bar'
    case 'iconSet':
      return `Icon Set (${rule.iconSet?.name ?? '3TrafficLights1'})`
  }
}
