/**
 * Pure Excel Table (`<tableParts>`) helpers:
 * - Table name validation & default naming
 * - Section geometry (`#Headers`, `#Data`, `#Totals`, `#All`)
 * - Structured reference escaping, parsing, resolution, rename rewriting & A1 conversion
 * - Built-in Excel TableStyleLight/Medium/Dark palettes (Bond dark & Panda light)
 * - Unified sheet + table filter hidden-row evaluation
 *
 * Zero external dependencies.
 */

import type {
  SpreadsheetCellStyle,
  SpreadsheetSheetData,
  SpreadsheetTable,
  SpreadsheetTableTotalsFunction,
  SpreadsheetWorkbookData
} from '@shared/types'
import { evaluateAutoFilterHiddenRows } from './autofilter'
import {
  colLettersToIndex,
  EXCEL_MAX_COL,
  EXCEL_MAX_ROW,
  formatCellRef,
  formatRangeRef,
  formatSheetPrefix,
  type CellRange
} from './refs'

export interface TableStylePresetMeta {
  name: string
  label: string
  category: 'light' | 'medium' | 'dark'
  swatchHeader: string
  swatchStripe: string
}

interface TablePalette {
  headerFill: string
  headerColor: string
  stripeFill: string
  colStripeFill: string
  totalsFill?: string
  borderColor: string
}

export const TABLE_STYLE_PRESETS: readonly TableStylePresetMeta[] = [
  { name: 'TableStyleLight1', label: 'Light Gray', category: 'light', swatchHeader: '#E5E7EB', swatchStripe: '#F3F4F6' },
  { name: 'TableStyleLight2', label: 'Light Blue', category: 'light', swatchHeader: '#DBEAFE', swatchStripe: '#EFF6FF' },
  { name: 'TableStyleLight3', label: 'Light Orange', category: 'light', swatchHeader: '#FFEDD5', swatchStripe: '#FFF7ED' },
  { name: 'TableStyleLight4', label: 'Light Green', category: 'light', swatchHeader: '#DCFCE7', swatchStripe: '#F0FDF4' },
  { name: 'TableStyleMedium1', label: 'Medium Gray', category: 'medium', swatchHeader: '#4B5563', swatchStripe: '#F3F4F6' },
  { name: 'TableStyleMedium2', label: 'Medium Blue', category: 'medium', swatchHeader: '#2563EB', swatchStripe: '#EFF6FF' },
  { name: 'TableStyleMedium3', label: 'Medium Orange', category: 'medium', swatchHeader: '#EA580C', swatchStripe: '#FFF7ED' },
  { name: 'TableStyleMedium4', label: 'Medium Green', category: 'medium', swatchHeader: '#16A34A', swatchStripe: '#F0FDF4' },
  { name: 'TableStyleMedium5', label: 'Medium Indigo', category: 'medium', swatchHeader: '#4F46E5', swatchStripe: '#EEF2FF' },
  { name: 'TableStyleDark1', label: 'Dark Slate', category: 'dark', swatchHeader: '#1F2937', swatchStripe: '#E5E7EB' },
  { name: 'TableStyleDark2', label: 'Dark Navy', category: 'dark', swatchHeader: '#1E3A8A', swatchStripe: '#DBEAFE' },
  { name: 'TableStyleDark3', label: 'Dark Forest', category: 'dark', swatchHeader: '#14532D', swatchStripe: '#DCFCE7' }
] as const

const LIGHT_MODE_PALETTES: Readonly<Record<string, TablePalette>> = {
  TableStyleLight1: { headerFill: '#E5E7EB', headerColor: '#111827', stripeFill: '#F5F6F8', colStripeFill: '#F3F4F6', borderColor: '#9CA3AF' },
  TableStyleLight2: { headerFill: '#DBEAFE', headerColor: '#1E3A8A', stripeFill: '#EFF6FF', colStripeFill: '#EBF3FE', borderColor: '#60A5FA' },
  TableStyleLight3: { headerFill: '#FFEDD5', headerColor: '#7C2D12', stripeFill: '#FFF7ED', colStripeFill: '#FEF3E6', borderColor: '#FB923C' },
  TableStyleLight4: { headerFill: '#DCFCE7', headerColor: '#14532D', stripeFill: '#F0FDF4', colStripeFill: '#EBFBEE', borderColor: '#4ADE80' },
  TableStyleMedium1: { headerFill: '#4B5563', headerColor: '#FFFFFF', stripeFill: '#F3F4F6', colStripeFill: '#ECEEF1', totalsFill: '#E5E7EB', borderColor: '#6B7280' },
  TableStyleMedium2: { headerFill: '#2563EB', headerColor: '#FFFFFF', stripeFill: '#EFF6FF', colStripeFill: '#E6F0FE', totalsFill: '#DBEAFE', borderColor: '#3B82F6' },
  TableStyleMedium3: { headerFill: '#EA580C', headerColor: '#FFFFFF', stripeFill: '#FFF7ED', colStripeFill: '#FDEEE0', totalsFill: '#FFEDD5', borderColor: '#F97316' },
  TableStyleMedium4: { headerFill: '#16A34A', headerColor: '#FFFFFF', stripeFill: '#F0FDF4', colStripeFill: '#E6F9EC', totalsFill: '#DCFCE7', borderColor: '#22C55E' },
  TableStyleMedium5: { headerFill: '#4F46E5', headerColor: '#FFFFFF', stripeFill: '#EEF2FF', colStripeFill: '#E6EBFE', totalsFill: '#E0E7FF', borderColor: '#6366F1' },
  TableStyleDark1: { headerFill: '#1F2937', headerColor: '#FFFFFF', stripeFill: '#E5E7EB', colStripeFill: '#E2E6EB', totalsFill: '#D1D5DB', borderColor: '#374151' },
  TableStyleDark2: { headerFill: '#1E3A8A', headerColor: '#FFFFFF', stripeFill: '#DBEAFE', colStripeFill: '#D6E7FE', totalsFill: '#BFDBFE', borderColor: '#1D4ED8' },
  TableStyleDark3: { headerFill: '#14532D', headerColor: '#FFFFFF', stripeFill: '#DCFCE7', colStripeFill: '#D3F7DF', totalsFill: '#BBF7D0', borderColor: '#15803D' }
}

const DARK_MODE_PALETTES: Readonly<Record<string, TablePalette>> = {
  TableStyleLight1: { headerFill: '#2D333B', headerColor: '#F3F4F6', stripeFill: '#21262D', colStripeFill: '#232830', borderColor: '#525B66' },
  TableStyleLight2: { headerFill: '#1E3354', headerColor: '#DBEAFE', stripeFill: '#182436', colStripeFill: '#1B283C', borderColor: '#3B82F6' },
  TableStyleLight3: { headerFill: '#432818', headerColor: '#FFEDD5', stripeFill: '#2C1F17', colStripeFill: '#31231A', borderColor: '#F97316' },
  TableStyleLight4: { headerFill: '#193826', headerColor: '#DCFCE7', stripeFill: '#16271E', colStripeFill: '#192C22', borderColor: '#22C55E' },
  TableStyleMedium1: { headerFill: '#3F4754', headerColor: '#F9FAFB', stripeFill: '#232830', colStripeFill: '#262B34', totalsFill: '#2E3440', borderColor: '#6B7280' },
  TableStyleMedium2: { headerFill: '#1D4ED8', headerColor: '#FFFFFF', stripeFill: '#1A273D', colStripeFill: '#1E2C44', totalsFill: '#1E3A5F', borderColor: '#3B82F6' },
  TableStyleMedium3: { headerFill: '#C2410C', headerColor: '#FFFFFF', stripeFill: '#302018', colStripeFill: '#36241B', totalsFill: '#442A1B', borderColor: '#F97316' },
  TableStyleMedium4: { headerFill: '#15803D', headerColor: '#FFFFFF', stripeFill: '#172A20', colStripeFill: '#1A3024', totalsFill: '#1C3A29', borderColor: '#22C55E' },
  TableStyleMedium5: { headerFill: '#4338CA', headerColor: '#FFFFFF', stripeFill: '#211F3B', colStripeFill: '#262444', totalsFill: '#2D2A54', borderColor: '#6366F1' },
  TableStyleDark1: { headerFill: '#111827', headerColor: '#F9FAFB', stripeFill: '#262C36', colStripeFill: '#2A303B', totalsFill: '#1F242D', borderColor: '#6B7280' },
  TableStyleDark2: { headerFill: '#1E3A8A', headerColor: '#FFFFFF', stripeFill: '#1C2C49', colStripeFill: '#203252', totalsFill: '#1D335B', borderColor: '#3B82F6' },
  TableStyleDark3: { headerFill: '#14532D', headerColor: '#FFFFFF', stripeFill: '#183024', colStripeFill: '#1B3629', totalsFill: '#193D2A', borderColor: '#22C55E' }
}

const VALID_TABLE_NAME_RE = /^[\p{L}_\\][\p{L}\p{N}_.]*$/u
const A1_LIKE_RE = /^([A-Za-z]{1,3})([1-9]\d*)$/
const R1C1_LIKE_RE = /^[Rr]\d*[Cc]\d*$/

export type StructuredRefItem = '#All' | '#Data' | '#Headers' | '#Totals' | '#This Row'

export interface TableSections {
  headerRow: number | null
  dataRange: CellRange | null
  totalsRow: number | null
}

export interface ParsedStructuredRefSpec {
  items: ReadonlyArray<StructuredRefItem>
  startColName?: string
  endColName?: string
}

const ITEM_CANONICAL_MAP: Readonly<Record<string, StructuredRefItem>> = {
  '#all': '#All',
  '#data': '#Data',
  '#headers': '#Headers',
  '#totals': '#Totals',
  '#this row': '#This Row'
}

const SUBTOTAL_CODES: Readonly<Record<SpreadsheetTableTotalsFunction, number | null>> = {
  none: null,
  custom: null,
  average: 101,
  countNums: 102,
  count: 103,
  max: 104,
  min: 105,
  stdDev: 107,
  sum: 109,
  var: 110
}

export function getSubtotalCodeForTotalsFunction(
  fn: SpreadsheetTableTotalsFunction
): number | null {
  return SUBTOTAL_CODES[fn] ?? null
}

export function validateTableName(
  wb: SpreadsheetWorkbookData,
  rawName: string,
  ignoreTableId?: number
): { valid: boolean; error?: string } {
  const name = rawName.trim()
  if (!name) return { valid: false, error: 'Table name cannot be empty.' }
  if (name.length > 255) return { valid: false, error: 'Table name must be 255 characters or fewer.' }
  if (!VALID_TABLE_NAME_RE.test(name)) {
    return {
      valid: false,
      error: 'Table name must start with a letter or underscore and contain no spaces or symbols.'
    }
  }
  const a1 = A1_LIKE_RE.exec(name)
  if (a1) {
    const col = colLettersToIndex(a1[1]!.toUpperCase())
    const row = Number.parseInt(a1[2]!, 10) - 1
    if (col >= 0 && col <= EXCEL_MAX_COL && row >= 0 && row <= EXCEL_MAX_ROW) {
      return { valid: false, error: `Table name "${name}" cannot look like a cell reference.` }
    }
  }
  if (R1C1_LIKE_RE.test(name) || name.toUpperCase() === 'C' || name.toUpperCase() === 'R') {
    return { valid: false, error: `Table name "${name}" cannot look like an R1C1 reference.` }
  }

  const lower = name.toLowerCase()
  for (const sheet of wb.sheets) {
    for (const tbl of sheet.tables ?? []) {
      if (ignoreTableId !== undefined && tbl.id === ignoreTableId) continue
      if (tbl.name.toLowerCase() === lower || tbl.displayName.toLowerCase() === lower) {
        return { valid: false, error: `Table name "${name}" is already in use.` }
      }
    }
  }
  for (const dn of wb.definedNames ?? []) {
    if (dn.localSheetId === undefined && dn.name.toLowerCase() === lower) {
      return {
        valid: false,
        error: `Table name "${name}" conflicts with workbook defined name "${dn.name}".`
      }
    }
  }

  return { valid: true }
}

export function generateDefaultTableName(wb: SpreadsheetWorkbookData): string {
  for (let i = 1; i < 10_000; i++) {
    const candidate = `Table${i}`
    if (validateTableName(wb, candidate).valid) return candidate
  }
  return `Table_${Date.now()}`
}

export function generateNextTableId(wb: SpreadsheetWorkbookData): number {
  let maxId = 0
  for (const sheet of wb.sheets) {
    for (const tbl of sheet.tables ?? []) {
      if (tbl.id > maxId) maxId = tbl.id
    }
  }
  return maxId + 1
}

export function getTableSections(table: SpreadsheetTable): TableSections {
  const { startRow, startCol, endRow, endCol } = table.range
  const hasHeader = table.headerRowCount > 0
  const hasTotals = table.totalsRowCount > 0
  const headerRow = hasHeader ? startRow : null
  const totalsRow = hasTotals ? endRow : null
  const dataStart = startRow + (hasHeader ? 1 : 0)
  const dataEnd = endRow - (hasTotals ? 1 : 0)
  const dataRange: CellRange | null =
    dataStart <= dataEnd
      ? { startRow: dataStart, startCol, endRow: dataEnd, endCol }
      : null
  return { headerRow, dataRange, totalsRow }
}

export function findTableAtCell(
  sheet: SpreadsheetSheetData,
  row: number,
  col: number
): SpreadsheetTable | null {
  for (const tbl of sheet.tables ?? []) {
    if (
      row >= tbl.range.startRow &&
      row <= tbl.range.endRow &&
      col >= tbl.range.startCol &&
      col <= tbl.range.endCol
    ) {
      return tbl
    }
  }
  return null
}

export function findTableByName(
  wb: SpreadsheetWorkbookData,
  name: string
): { sheetIndex: number; table: SpreadsheetTable } | null {
  const lower = name.trim().toLowerCase()
  if (!lower) return null
  for (let i = 0; i < wb.sheets.length; i++) {
    const sheet = wb.sheets[i]!
    for (const tbl of sheet.tables ?? []) {
      if (tbl.displayName.toLowerCase() === lower || tbl.name.toLowerCase() === lower) {
        return { sheetIndex: i, table: tbl }
      }
    }
  }
  return null
}

export function escapeStructuredName(name: string): string {
  return name.replace(/['#\[\]@]/g, (ch) => `'${ch}`)
}

export function unescapeStructuredName(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "'" && i + 1 < raw.length) {
      out += raw[i + 1]
      i++
    } else {
      out += raw[i]
    }
  }
  return out
}

export function formatStructuredColRef(tableName: string, colName: string): string {
  return `${tableName}[${escapeStructuredName(colName)}]`
}

export function buildTotalsRowFormula(
  tableName: string,
  colName: string,
  fn: SpreadsheetTableTotalsFunction
): string | null {
  const code = getSubtotalCodeForTotalsFunction(fn)
  if (code === null) return null
  return `=SUBTOTAL(${code},${formatStructuredColRef(tableName, colName)})`
}

/**
 * Split top-level comma-separated segments inside a nested structured reference spec,
 * respecting `[...]` depth and Excel `'` escapes.
 */
function splitTopLevelSpecParts(spec: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < spec.length; i++) {
    const ch = spec[i]!
    if (ch === "'" && i + 1 < spec.length) {
      i++
      continue
    }
    if (ch === '[') depth++
    else if (ch === ']') depth = Math.max(0, depth - 1)
    else if (ch === ',' && depth === 0) {
      parts.push(spec.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(spec.slice(start).trim())
  return parts.filter((p) => p.length > 0)
}

function stripOuterBrackets(part: string): string | null {
  const trimmed = part.trim()
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null
  // Verify the opening '[' matches the final ']'
  let depth = 0
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!
    if (ch === "'" && i + 1 < trimmed.length) {
      i++
      continue
    }
    if (ch === '[') depth++
    else if (ch === ']') {
      depth--
      if (depth === 0 && i < trimmed.length - 1) return null
    }
  }
  return depth === 0 ? trimmed.slice(1, -1) : null
}

function parseBracketedColSpan(part: string): { startColName: string; endColName?: string } | null {
  const trimmed = part.trim()
  // Check for `[Col1]:[Col2]` at top level
  let depth = 0
  let colonIdx = -1
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!
    if (ch === "'" && i + 1 < trimmed.length) {
      i++
      continue
    }
    if (ch === '[') depth++
    else if (ch === ']') depth = Math.max(0, depth - 1)
    else if (ch === ':' && depth === 0) {
      colonIdx = i
      break
    }
  }
  if (colonIdx >= 0) {
    const leftRaw = stripOuterBrackets(trimmed.slice(0, colonIdx))
    const rightRaw = stripOuterBrackets(trimmed.slice(colonIdx + 1))
    if (leftRaw === null || rightRaw === null) return null
    return {
      startColName: unescapeStructuredName(leftRaw),
      endColName: unescapeStructuredName(rightRaw)
    }
  }
  const single = stripOuterBrackets(trimmed)
  if (single !== null) {
    return { startColName: unescapeStructuredName(single) }
  }
  return null
}

/**
 * Parse the inner spec string of an Excel structured reference (everything between the outer `[` and `]`).
 * Supports simple (`Amount`, `@Qty`, `#Totals`, ``), nested (`[#Headers],[#Data],[Col1]:[Col2]`),
 * and `@[Col Name]` / `@[Col1]:[Col2]` forms.
 */
export function parseStructuredRefSpec(rawSpec: string): ParsedStructuredRefSpec | null {
  const trimmed = rawSpec.trim()
  if (trimmed === '') {
    return { items: [] }
  }

  // Shorthand `@` forms: `@`, `@Col`, `@[Col Name]`, `@[Col1]:[Col2]`
  if (trimmed.startsWith('@')) {
    const rest = trimmed.slice(1).trim()
    if (rest === '') {
      return { items: ['#This Row'] }
    }
    if (rest.startsWith('[')) {
      const span = parseBracketedColSpan(rest)
      if (!span) return null
      return {
        items: ['#This Row'],
        startColName: span.startColName,
        ...(span.endColName !== undefined ? { endColName: span.endColName } : {})
      }
    }
    return { items: ['#This Row'], startColName: unescapeStructuredName(rest) }
  }

  // Nested bracketed syntax: `[#Totals],[Amount]` or `[Col1]:[Col3]`
  if (trimmed.startsWith('[')) {
    const parts = splitTopLevelSpecParts(trimmed)
    const items: StructuredRefItem[] = []
    let startColName: string | undefined
    let endColName: string | undefined

    for (const part of parts) {
      const inner = stripOuterBrackets(part)
      if (inner !== null) {
        const canonicalItem = ITEM_CANONICAL_MAP[inner.trim().toLowerCase()]
        if (canonicalItem) {
          if (!items.includes(canonicalItem)) items.push(canonicalItem)
          continue
        }
      }
      const span = parseBracketedColSpan(part)
      if (!span || startColName !== undefined) return null
      startColName = span.startColName
      endColName = span.endColName
    }

    return {
      items,
      ...(startColName !== undefined ? { startColName } : {}),
      ...(endColName !== undefined ? { endColName } : {})
    }
  }

  // Simple unbracketed `#Item` (e.g. `#Totals`, `#Headers`, `#Data`, `#All`)
  const canonicalItem = ITEM_CANONICAL_MAP[trimmed.toLowerCase()]
  if (canonicalItem) {
    return { items: [canonicalItem] }
  }

  // Simple single column name: `Amount`, `Cost '[USD']`
  return { items: [], startColName: unescapeStructuredName(trimmed) }
}

/**
 * Resolve a structured reference against a workbook to a concrete 0-based `CellRange`
 * on `sheetIndex`, or an Excel error code (`#NAME?`, `#REF!`, `#VALUE!`).
 */
export function resolveStructuredRefToRange(
  wb: SpreadsheetWorkbookData,
  tableName: string | undefined,
  spec: string,
  callerSheetIdx: number,
  callerRow: number,
  callerCol: number
): { sheetIndex: number; range: CellRange } | { error: '#NAME?' | '#REF!' | '#VALUE!' } {
  let sheetIndex: number
  let table: SpreadsheetTable | null = null

  if (tableName !== undefined && tableName.length > 0) {
    const found = findTableByName(wb, tableName)
    if (!found) return { error: '#NAME?' }
    sheetIndex = found.sheetIndex
    table = found.table
  } else {
    const callerSheet = wb.sheets[callerSheetIdx]
    if (!callerSheet) return { error: '#REF!' }
    table = findTableAtCell(callerSheet, callerRow, callerCol)
    if (!table) return { error: '#REF!' }
    sheetIndex = callerSheetIdx
  }

  const parsed = parseStructuredRefSpec(spec)
  if (!parsed) return { error: '#REF!' }

  const sections = getTableSections(table)

  // Resolve row bounds
  let startRow: number
  let endRow: number
  const items = parsed.items

  if (items.length === 0 || (items.length === 1 && items[0] === '#Data')) {
    if (!sections.dataRange) return { error: '#REF!' }
    startRow = sections.dataRange.startRow
    endRow = sections.dataRange.endRow
  } else if (items.includes('#This Row')) {
    if (
      sheetIndex !== callerSheetIdx ||
      callerRow < table.range.startRow ||
      callerRow > table.range.endRow
    ) {
      return { error: '#VALUE!' }
    }
    startRow = callerRow
    endRow = callerRow
  } else if (items.includes('#All')) {
    startRow = table.range.startRow
    endRow = table.range.endRow
  } else {
    const wantsHeaders = items.includes('#Headers')
    const wantsData = items.includes('#Data')
    const wantsTotals = items.includes('#Totals')
    if (wantsHeaders && sections.headerRow === null) return { error: '#REF!' }
    if (wantsTotals && sections.totalsRow === null) return { error: '#REF!' }
    if (wantsData && !sections.dataRange) return { error: '#REF!' }
    if (wantsHeaders && wantsTotals && !wantsData) return { error: '#REF!' }

    const rowCandidates: number[] = []
    if (wantsHeaders && sections.headerRow !== null) rowCandidates.push(sections.headerRow)
    if (wantsData && sections.dataRange) {
      rowCandidates.push(sections.dataRange.startRow, sections.dataRange.endRow)
    }
    if (wantsTotals && sections.totalsRow !== null) rowCandidates.push(sections.totalsRow)
    if (rowCandidates.length === 0) return { error: '#REF!' }
    startRow = Math.min(...rowCandidates)
    endRow = Math.max(...rowCandidates)
  }

  // Resolve column bounds
  let startCol = table.range.startCol
  let endCol = table.range.endCol

  if (parsed.startColName !== undefined) {
    const startIdx = table.columns.findIndex(
      (c) => c.name.toLowerCase() === parsed.startColName!.toLowerCase()
    )
    if (startIdx < 0) return { error: '#REF!' }
    const col1 = table.range.startCol + startIdx
    if (parsed.endColName !== undefined) {
      const endIdx = table.columns.findIndex(
        (c) => c.name.toLowerCase() === parsed.endColName!.toLowerCase()
      )
      if (endIdx < 0) return { error: '#REF!' }
      const col2 = table.range.startCol + endIdx
      startCol = Math.min(col1, col2)
      endCol = Math.max(col1, col2)
    } else {
      startCol = col1
      endCol = col1
    }
  }

  return {
    sheetIndex,
    range: { startRow, startCol, endRow, endCol }
  }
}

function getPaletteForStyleName(styleName: string, theme: 'dark' | 'light'): TablePalette | null {
  if (!styleName || styleName.toLowerCase() === 'none') return null
  const table = theme === 'dark' ? DARK_MODE_PALETTES : LIGHT_MODE_PALETTES
  const exact = table[styleName]
  if (exact) return exact
  // Map any standard OOXML TableStyleLight1..21 / Medium1..28 / Dark1..11 cleanly onto our palette
  const m = /^TableStyle(Light|Medium|Dark)(\d+)$/i.exec(styleName)
  if (!m) return table.TableStyleMedium2!
  const kind = m[1]!.toLowerCase()
  const idx = Math.max(1, Number.parseInt(m[2]!, 10))
  if (kind === 'light') {
    const key = `TableStyleLight${((idx - 1) % 4) + 1}`
    return table[key] ?? table.TableStyleLight2!
  }
  if (kind === 'dark') {
    const key = `TableStyleDark${((idx - 1) % 3) + 1}`
    return table[key] ?? table.TableStyleDark1!
  }
  const key = `TableStyleMedium${((idx - 1) % 5) + 1}`
  return table[key] ?? table.TableStyleMedium2!
}

/**
 * Resolve visual table styling for cell `(row, col)` in `sheet`.
 * Layered beneath explicit `cell.style` and `cfStyle` by `SpreadsheetEditor`.
 */
export function resolveTableCellStyle(
  sheet: SpreadsheetSheetData,
  row: number,
  col: number,
  theme: 'dark' | 'light',
  hiddenRows?: ReadonlySet<number>
): SpreadsheetCellStyle | null {
  const table = findTableAtCell(sheet, row, col)
  if (!table) return null

  const palette = getPaletteForStyleName(table.style.name, theme)
  const sections = getTableSections(table)
  const out: SpreadsheetCellStyle = {}

  if (sections.headerRow !== null && row === sections.headerRow) {
    out.bold = true
    if (palette) {
      out.fill = palette.headerFill
      out.color = palette.headerColor
      out.borders = {
        bottom: { style: 'thin', color: palette.borderColor }
      }
    }
    return out
  }

  if (sections.totalsRow !== null && row === sections.totalsRow) {
    out.bold = true
    const borderColor = palette?.borderColor ?? '#6B7280'
    if (palette?.totalsFill) out.fill = palette.totalsFill
    out.borders = {
      top: { style: 'thin', color: borderColor },
      bottom: { style: 'double', color: borderColor }
    }
    return out
  }

  // Data row
  if (sections.dataRange) {
    const colOffset = col - table.range.startCol
    if (
      (table.style.showFirstColumn && colOffset === 0) ||
      (table.style.showLastColumn && col === table.range.endCol)
    ) {
      out.bold = true
    }

    if (palette) {
      let fillApplied = false
      if (table.style.showRowStripes) {
        let visibleIdx = 0
        for (let r = sections.dataRange.startRow; r < row; r++) {
          if (!hiddenRows?.has(r)) visibleIdx++
        }
        if (visibleIdx % 2 === 1) {
          out.fill = palette.stripeFill
          fillApplied = true
        }
      }
      if (!fillApplied && table.style.showColumnStripes && colOffset % 2 === 1) {
        out.fill = palette.colStripeFill
      }
    }
  }

  return Object.keys(out).length > 0 ? out : null
}

/**
 * Scan balanced `[...]` starting at `openIdx` inside a formula string, respecting `'` escapes.
 */
function scanBalancedStructuredBrackets(formula: string, openIdx: number): number {
  let depth = 0
  for (let i = openIdx; i < formula.length; i++) {
    const ch = formula[i]!
    if (ch === "'" && i + 1 < formula.length) {
      i++
      continue
    }
    if (ch === '[') depth++
    else if (ch === ']') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function formatSpecWithRenamedCol(
  rawSpec: string,
  oldColLower: string,
  newColName: string
): string {
  const escapedNew = escapeStructuredName(newColName)
  const trimmed = rawSpec.trim()
  if (trimmed === '') return rawSpec

  if (trimmed.startsWith('@')) {
    const rest = trimmed.slice(1).trim()
    if (rest === '') return rawSpec
    if (rest.startsWith('[')) {
      const rebuilt = formatSpecWithRenamedCol(rest, oldColLower, newColName)
      return `@${rebuilt}`
    }
    if (unescapeStructuredName(rest).toLowerCase() === oldColLower) {
      const needsBrackets = /[\s:,\[\]#'@]/.test(newColName)
      return needsBrackets ? `@[${escapedNew}]` : `@${escapedNew}`
    }
    return rawSpec
  }

  if (trimmed.startsWith('[')) {
    const parts = splitTopLevelSpecParts(trimmed)
    const nextParts = parts.map((part) => {
      // Handle `[Col1]:[Col2]`
      let depth = 0
      let colonIdx = -1
      for (let i = 0; i < part.length; i++) {
        const ch = part[i]!
        if (ch === "'" && i + 1 < part.length) {
          i++
          continue
        }
        if (ch === '[') depth++
        else if (ch === ']') depth = Math.max(0, depth - 1)
        else if (ch === ':' && depth === 0) {
          colonIdx = i
          break
        }
      }
      if (colonIdx >= 0) {
        const left = stripOuterBrackets(part.slice(0, colonIdx))
        const right = stripOuterBrackets(part.slice(colonIdx + 1))
        if (left !== null && right !== null) {
          const nextL =
            unescapeStructuredName(left).toLowerCase() === oldColLower ? escapedNew : left
          const nextR =
            unescapeStructuredName(right).toLowerCase() === oldColLower ? escapedNew : right
          return `[${nextL}]:[${nextR}]`
        }
      }
      const inner = stripOuterBrackets(part)
      if (inner !== null) {
        if (ITEM_CANONICAL_MAP[inner.trim().toLowerCase()]) return part
        if (unescapeStructuredName(inner).toLowerCase() === oldColLower) {
          return `[${escapedNew}]`
        }
      }
      return part
    })
    return nextParts.join(',')
  }

  if (ITEM_CANONICAL_MAP[trimmed.toLowerCase()]) return rawSpec
  if (unescapeStructuredName(trimmed).toLowerCase() === oldColLower) {
    return escapedNew
  }
  return rawSpec
}

function isIdentCharForFormula(ch: string | undefined): boolean {
  if (!ch) return false
  return /[\p{L}\p{N}_.\\]/u.test(ch)
}

/**
 * Rewrite structured references inside a formula when a table or column header is renamed
 * (skipping double-quoted string literals).
 */
export function rewriteStructuredRefsInFormula(
  formula: string,
  options: {
    oldTableName?: string
    newTableName?: string
    tableName?: string
    oldColName?: string
    newColName?: string
    /** When rewriting a column rename for formulas residing inside `tableName`, also rewrite implicit `[@Col]` refs. */
    rewriteImplicit?: boolean
  }
): string {
  if (!formula.trimStart().startsWith('=')) return formula
  const oldTblLower = options.oldTableName?.toLowerCase()
  const targetTblLower = options.tableName?.toLowerCase()
  const oldColLower = options.oldColName?.toLowerCase()

  let out = ''
  let i = 0
  const len = formula.length

  while (i < len) {
    const ch = formula[i]!

    // Preserve double-quoted strings verbatim
    if (ch === '"') {
      const start = i
      i++
      while (i < len) {
        if (formula[i] === '"') {
          if (formula[i + 1] === '"') {
            i += 2
            continue
          }
          i++
          break
        }
        i++
      }
      out += formula.slice(start, i)
      continue
    }

    // Preserve quoted sheet names verbatim ('My Sheet'!)
    if (ch === "'") {
      const start = i
      i++
      while (i < len) {
        if (formula[i] === "'") {
          if (formula[i + 1] === "'") {
            i += 2
            continue
          }
          i++
          break
        }
        i++
      }
      out += formula.slice(start, i)
      continue
    }

    // Implicit structured ref: `[@Col]` or `[[#Data],[Col]]`
    if (ch === '[' && !isIdentCharForFormula(formula[i - 1])) {
      const closeIdx = scanBalancedStructuredBrackets(formula, i)
      if (closeIdx > i) {
        const inner = formula.slice(i + 1, closeIdx)
        const nextInner =
          options.rewriteImplicit && oldColLower !== undefined && options.newColName !== undefined
            ? formatSpecWithRenamedCol(inner, oldColLower, options.newColName)
            : inner
        out += `[${nextInner}]`
        i = closeIdx + 1
        continue
      }
    }

    // Table-qualified structured ref: `TableName[...]`
    if (isIdentCharForFormula(ch) && !isIdentCharForFormula(formula[i - 1])) {
      const start = i
      while (i < len && isIdentCharForFormula(formula[i])) i++
      const ident = formula.slice(start, i)
      if (i < len && formula[i] === '[') {
        const closeIdx = scanBalancedStructuredBrackets(formula, i)
        if (closeIdx > i) {
          const inner = formula.slice(i + 1, closeIdx)
          const identLower = ident.toLowerCase()
          const nextIdent =
            oldTblLower !== undefined && options.newTableName !== undefined && identLower === oldTblLower
              ? options.newTableName
              : ident
          const nextInner =
            targetTblLower !== undefined &&
            oldColLower !== undefined &&
            options.newColName !== undefined &&
            identLower === targetTblLower
              ? formatSpecWithRenamedCol(inner, oldColLower, options.newColName)
              : inner
          out += `${nextIdent}[${nextInner}]`
          i = closeIdx + 1
          continue
        }
      }
      out += ident
      continue
    }

    out += ch
    i++
  }

  return out
}

/**
 * Convert structured references targeting `table` inside `formula` into concrete A1 refs
 * (used when converting a table back to a plain range).
 */
export function convertTableStructuredRefsToA1(
  formula: string,
  wb: SpreadsheetWorkbookData,
  formulaSheetIdx: number,
  formulaRow: number,
  tableSheetIdx: number,
  table: SpreadsheetTable
): string {
  if (!formula.trimStart().startsWith('=')) return formula

  const tableLower = table.displayName.toLowerCase()
  const tableNameLower = table.name.toLowerCase()
  const tableSheetName = wb.sheets[tableSheetIdx]?.name ?? ''
  const needsSheetPrefix = formulaSheetIdx !== tableSheetIdx && tableSheetName.length > 0
  const sheetPrefix = needsSheetPrefix ? formatSheetPrefix(tableSheetName) : ''

  const resolveReplacement = (
    explicitName: string | undefined,
    spec: string
  ): string | null => {
    const isThisTable =
      explicitName !== undefined
        ? explicitName.toLowerCase() === tableLower || explicitName.toLowerCase() === tableNameLower
        : formulaSheetIdx === tableSheetIdx &&
          formulaRow >= table.range.startRow &&
          formulaRow <= table.range.endRow
    if (!isThisTable) return null

    const resolved = resolveStructuredRefToRange(
      wb,
      table.displayName,
      spec,
      formulaSheetIdx,
      formulaRow,
      table.range.startCol
    )
    if ('error' in resolved) return resolved.error
    const r = resolved.range
    const a1 =
      r.startRow === r.endRow && r.startCol === r.endCol
        ? formatCellRef(r.startRow, r.startCol)
        : formatRangeRef(r)
    return `${sheetPrefix}${a1}`
  }

  let out = ''
  let i = 0
  const len = formula.length

  while (i < len) {
    const ch = formula[i]!

    if (ch === '"') {
      const start = i
      i++
      while (i < len) {
        if (formula[i] === '"') {
          if (formula[i + 1] === '"') {
            i += 2
            continue
          }
          i++
          break
        }
        i++
      }
      out += formula.slice(start, i)
      continue
    }

    if (ch === "'") {
      const start = i
      i++
      while (i < len) {
        if (formula[i] === "'") {
          if (formula[i + 1] === "'") {
            i += 2
            continue
          }
          i++
          break
        }
        i++
      }
      out += formula.slice(start, i)
      continue
    }

    if (ch === '[' && !isIdentCharForFormula(formula[i - 1])) {
      const closeIdx = scanBalancedStructuredBrackets(formula, i)
      if (closeIdx > i) {
        const inner = formula.slice(i + 1, closeIdx)
        const repl = resolveReplacement(undefined, inner)
        out += repl ?? formula.slice(i, closeIdx + 1)
        i = closeIdx + 1
        continue
      }
    }

    if (isIdentCharForFormula(ch) && !isIdentCharForFormula(formula[i - 1])) {
      const start = i
      while (i < len && isIdentCharForFormula(formula[i])) i++
      const ident = formula.slice(start, i)
      if (i < len && formula[i] === '[') {
        const closeIdx = scanBalancedStructuredBrackets(formula, i)
        if (closeIdx > i) {
          const inner = formula.slice(i + 1, closeIdx)
          const repl = resolveReplacement(ident, inner)
          out += repl ?? formula.slice(start, closeIdx + 1)
          i = closeIdx + 1
          continue
        }
      }
      out += ident
      continue
    }

    out += ch
    i++
  }

  return out
}

/**
 * Compute the exact union of rows hidden by `sheet.autoFilter` and every active
 * `table.autoFilter` on `sheet` (never hiding a table's own header or totals row).
 */
export function evaluateSheetFilterHiddenRows(sheet: SpreadsheetSheetData): Set<number> {
  const hidden = new Set<number>()

  if (sheet.autoFilter && Object.keys(sheet.autoFilter.columns).length > 0) {
    for (const r of evaluateAutoFilterHiddenRows(sheet)) {
      hidden.add(r)
    }
  }

  for (const tbl of sheet.tables ?? []) {
    if (!tbl.autoFilter || Object.keys(tbl.autoFilter.columns).length === 0) continue
    const sections = getTableSections(tbl)
    if (!sections.dataRange) continue
    // Evaluate table autoFilter strictly over table's header + data rows (excluding totals row)
    const tableFilterSheet: SpreadsheetSheetData = {
      ...sheet,
      autoFilter: {
        ...tbl.autoFilter,
        range: {
          startRow: sections.headerRow ?? sections.dataRange.startRow,
          startCol: tbl.range.startCol,
          endRow: sections.dataRange.endRow,
          endCol: tbl.range.endCol
        }
      }
    }
    for (const r of evaluateAutoFilterHiddenRows(tableFilterSheet)) {
      if (r !== sections.headerRow && r !== sections.totalsRow) {
        hidden.add(r)
      }
    }
  }

  return hidden
}
