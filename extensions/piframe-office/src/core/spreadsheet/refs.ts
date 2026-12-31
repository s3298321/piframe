/**
 * A1 cell/range reference parsing, formatting, and formula reference shifting.
 * All row and column indices are 0-based inclusive.
 */

export interface CellCoord {
  row: number
  col: number
}

export interface CellRange {
  startRow: number
  startCol: number
  endRow: number
  endCol: number
}

export type ShiftAxis = 'row' | 'col'

/** Maximum 0-based Excel row index (row 1,048,576). */
export const EXCEL_MAX_ROW = 1_048_575
/** Maximum 0-based Excel column index (column XFD, 16,384th column). */
export const EXCEL_MAX_COL = 16_383

interface ParsedTokenRef {
  colAbs: boolean
  col: number
  rowAbs: boolean
  row: number
}

const CELL_REF_RE = /^\s*\$?([A-Za-z]+)\$?([1-9]\d*)\s*$/
const FULL_COL_RANGE_RE = /^\s*\$?([A-Za-z]+)\s*:\s*\$?([A-Za-z]+)\s*$/
const FULL_ROW_RANGE_RE = /^\s*\$?([1-9]\d*)\s*:\s*\$?([1-9]\d*)\s*$/
const SIMPLE_SHEET_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.]*$/
const CELL_OR_RANGE_TOKEN_RE =
  /(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d*)(?::(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d*))?/y
const FULL_COL_RANGE_TOKEN_RE = /(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})/y
const FULL_ROW_RANGE_TOKEN_RE = /(\$?)([1-9]\d*):(\$?)([1-9]\d*)/y
const SHEET_PREFIX_RE = /(?:'((?:[^']|'')+)'|([\p{L}_\\][\p{L}\p{N}_.?\\]*(?::[\p{L}_\\][\p{L}\p{N}_.?\\]*)?))!/uy
const UNICODE_IDENT_CHAR_RE = /^[\p{L}\p{N}_$.?\\!]$/u

export interface ShiftFormulaOptions {
  /** Also shift `$`-anchored absolute references and full-column/full-row refs (used for defined names). */
  shiftAbsolute?: boolean
}

const COL_LETTERS_CACHE: string[] = []

/** Convert a 0-based column index to Excel column letters (0 -> "A", 25 -> "Z", 26 -> "AA"). */
export function colIndexToLetters(col: number): string {
  if (!Number.isInteger(col) || col < 0) return ''
  const cached = COL_LETTERS_CACHE[col]
  if (cached !== undefined) return cached
  let n = col
  let result = ''
  while (n >= 0) {
    result = String.fromCharCode((n % 26) + 65) + result
    n = Math.floor(n / 26) - 1
  }
  if (col < 16384) {
    COL_LETTERS_CACHE[col] = result
  }
  return result
}

/** Convert Excel column letters to a 0-based index ("A" -> 0, "AA" -> 26), or -1 if invalid. */
export function colLettersToIndex(letters: string): number {
  const clean = letters.trim().toUpperCase()
  if (!/^[A-Z]+$/.test(clean)) return -1
  let index = 0
  for (let i = 0; i < clean.length; i++) {
    index = index * 26 + (clean.charCodeAt(i) - 64)
  }
  return index - 1
}

/** Parse an A1 cell reference (with optional `$` anchors) into 0-based coordinates, or null. */
export function parseCellRef(ref: string): CellCoord | null {
  const match = CELL_REF_RE.exec(ref)
  if (!match) return null
  const col = colLettersToIndex(match[1]!)
  const rowNum = Number(match[2]!)
  if (col < 0 || !Number.isSafeInteger(rowNum) || rowNum < 1) return null
  return { row: rowNum - 1, col }
}

/** Format 0-based row and column coordinates as an A1 reference ((0, 0) -> "A1"). */
export function formatCellRef(row: number, col: number): string {
  return `${colIndexToLetters(col)}${row + 1}`
}

/** Normalize two corner coordinates into a top-left-to-bottom-right inclusive CellRange. */
export function normalizeRange(a: CellCoord, b: CellCoord): CellRange {
  return {
    startRow: Math.min(a.row, b.row),
    startCol: Math.min(a.col, b.col),
    endRow: Math.max(a.row, b.row),
    endCol: Math.max(a.col, b.col)
  }
}

/** Format a CellRange as "B4" for a single cell or "A1:D5" for a multi-cell range. */
export function formatRangeRef(range: CellRange): string {
  const startRow = Math.min(range.startRow, range.endRow)
  const endRow = Math.max(range.startRow, range.endRow)
  const startCol = Math.min(range.startCol, range.endCol)
  const endCol = Math.max(range.startCol, range.endCol)
  const start = formatCellRef(startRow, startCol)
  if (startRow === endRow && startCol === endCol) return start
  return `${start}:${formatCellRef(endRow, endCol)}`
}

/** Parse an A1 single-cell or A1:B2 range string into a normalized CellRange, or null. */
export function parseRangeRef(ref: string): CellRange | null {
  const parts = ref.split(':')
  if (parts.length === 1) {
    const cell = parseCellRef(parts[0]!)
    return cell ? normalizeRange(cell, cell) : null
  }
  if (parts.length === 2) {
    const start = parseCellRef(parts[0]!)
    const end = parseCellRef(parts[1]!)
    return start && end ? normalizeRange(start, end) : null
  }
  return null
}

/** Whether `range` spans all rows in Excel (`0..EXCEL_MAX_ROW`). */
export function isFullColRange(range: CellRange): boolean {
  return (
    Math.min(range.startRow, range.endRow) === 0 &&
    Math.max(range.startRow, range.endRow) >= EXCEL_MAX_ROW
  )
}

/** Whether `range` spans all columns in Excel (`0..EXCEL_MAX_COL`). */
export function isFullRowRange(range: CellRange): boolean {
  return (
    Math.min(range.startCol, range.endCol) === 0 &&
    Math.max(range.startCol, range.endCol) >= EXCEL_MAX_COL
  )
}

/**
 * Parse a single OOXML `sqref` token (`A1`, `A1:C10`, `B:D`, `2:5`) into a normalized CellRange.
 */
export function parseSqrefRange(token: string): CellRange | null {
  const trimmed = token.trim()
  if (!trimmed) return null
  const standard = parseRangeRef(trimmed)
  if (standard) return standard

  const colMatch = FULL_COL_RANGE_RE.exec(trimmed)
  if (colMatch) {
    const c1 = colLettersToIndex(colMatch[1]!)
    const c2 = colLettersToIndex(colMatch[2]!)
    if (c1 >= 0 && c2 >= 0 && c1 <= EXCEL_MAX_COL && c2 <= EXCEL_MAX_COL) {
      return {
        startRow: 0,
        endRow: EXCEL_MAX_ROW,
        startCol: Math.min(c1, c2),
        endCol: Math.max(c1, c2)
      }
    }
    return null
  }

  const rowMatch = FULL_ROW_RANGE_RE.exec(trimmed)
  if (rowMatch) {
    const r1 = Number(rowMatch[1]!) - 1
    const r2 = Number(rowMatch[2]!) - 1
    if (
      Number.isSafeInteger(r1) &&
      Number.isSafeInteger(r2) &&
      r1 >= 0 &&
      r2 >= 0 &&
      r1 <= EXCEL_MAX_ROW &&
      r2 <= EXCEL_MAX_ROW
    ) {
      return {
        startRow: Math.min(r1, r2),
        endRow: Math.max(r1, r2),
        startCol: 0,
        endCol: EXCEL_MAX_COL
      }
    }
    return null
  }

  return null
}

/** Format a CellRange as an OOXML `sqref` token (`A1`, `A1:C10`, `B:B`, `B:D`, `2:2`, `2:5`). */
export function formatSqrefRange(range: CellRange): string {
  const startRow = Math.min(range.startRow, range.endRow)
  const endRow = Math.max(range.startRow, range.endRow)
  const startCol = Math.min(range.startCol, range.endCol)
  const endCol = Math.max(range.startCol, range.endCol)

  if (startRow === 0 && endRow >= EXCEL_MAX_ROW && !(startCol === 0 && endCol >= EXCEL_MAX_COL)) {
    return `${colIndexToLetters(startCol)}:${colIndexToLetters(endCol)}`
  }
  if (startCol === 0 && endCol >= EXCEL_MAX_COL && !(startRow === 0 && endRow >= EXCEL_MAX_ROW)) {
    return `${startRow + 1}:${endRow + 1}`
  }
  return formatRangeRef({ startRow, startCol, endRow, endCol })
}

/** Parse a space-separated OOXML `sqref` string into normalized CellRanges (dropping invalid tokens). */
export function parseSqref(sqref: string): CellRange[] {
  const out: CellRange[] = []
  for (const token of sqref.trim().split(/\s+/)) {
    if (!token) continue
    const parsed = parseSqrefRange(token)
    if (parsed) out.push(parsed)
  }
  return out
}

/** Format an array of CellRanges into a space-separated OOXML `sqref` string. */
export function formatSqref(ranges: readonly CellRange[]): string {
  return ranges.map((r) => formatSqrefRange(r)).join(' ')
}

function isSimpleSheetName(sheetName: string): boolean {
  const parsedAsCell = parseCellRef(sheetName)
  const collidesWithCellRef =
    parsedAsCell !== null &&
    parsedAsCell.col <= EXCEL_MAX_COL &&
    parsedAsCell.row <= EXCEL_MAX_ROW
  return SIMPLE_SHEET_NAME_RE.test(sheetName) && !collidesWithCellRef
}

/** Format a sheet name prefix for formulas, quoting names with spaces or special characters. */
export function formatSheetPrefix(sheetName: string): string {
  if (isSimpleSheetName(sheetName)) {
    return `${sheetName}!`
  }
  return `'${sheetName.replace(/'/g, "''")}'!`
}

function formatSheetRangePrefix(startSheet: string, endSheet: string): string {
  if (isSimpleSheetName(startSheet) && isSimpleSheetName(endSheet)) {
    return `${startSheet}:${endSheet}!`
  }
  const escaped = `${startSheet}:${endSheet}`.replace(/'/g, "''")
  return `'${escaped}'!`
}

/**
 * Shift unqualified A1 references in a formula for row/column insert (`delta > 0`) or delete (`delta < 0`).
 * Respects `$` absolute anchors by default (pass `{ shiftAbsolute: true }` for defined names).
 */
export function shiftFormulaRefs(
  formula: string,
  axis: ShiftAxis,
  atIndex: number,
  delta: number,
  options?: ShiftFormulaOptions
): string {
  if (delta === 0 || !formula) return formula
  return rewriteFormulaRefs(formula, { kind: 'local' }, axis, atIndex, delta, options)
}

/**
 * Shift references in a formula that explicitly target `sheetName` (e.g. `Sheet2!A1` or `'My Sheet'!A1`).
 */
export function shiftSheetFormulaRefs(
  formula: string,
  sheetName: string,
  axis: ShiftAxis,
  atIndex: number,
  delta: number,
  options?: ShiftFormulaOptions
): string {
  if (delta === 0 || !formula) return formula
  return rewriteFormulaRefs(
    formula,
    { kind: 'sheet', sheetNameLower: sheetName.toLowerCase() },
    axis,
    atIndex,
    delta,
    options
  )
}

/**
 * Shift relative (non-`$`) local row and/or column references in a formula by `(rowDelta, colDelta)`
 * when a cell or row is copied or relocated (e.g. fill-down, copy/paste, or AutoFilter sorting).
 * Absolute `$`-anchored row or column components remain fixed.
 */
export function shiftRelativeCellRefs(
  formula: string,
  rowDelta: number,
  colDelta: number
): string {
  if ((rowDelta === 0 && colDelta === 0) || !formula || !formula.startsWith('=')) return formula
  let out = ''
  let i = 0
  while (i < formula.length) {
    const ch = formula[i]!
    if (ch === '"') {
      const end = scanStringLiteral(formula, i)
      out += formula.slice(i, end)
      i = end
      continue
    }
    if (ch === '[') {
      const end = scanStructuredBrackets(formula, i)
      out += formula.slice(i, end)
      i = end
      continue
    }
    if (!isIdentChar(formula[i - 1])) {
      SHEET_PREFIX_RE.lastIndex = i
      const sheetMatch = SHEET_PREFIX_RE.exec(formula)
      if (sheetMatch) {
        const afterPrefix = SHEET_PREFIX_RE.lastIndex
        const token = matchCellOrRange(formula, afterPrefix)
        if (token) {
          // Preserve cross-sheet reference targets unchanged on local copy/sort.
          out += formula.slice(i, token.nextIndex)
          i = token.nextIndex
          continue
        }
        out += sheetMatch[0]
        i = afterPrefix
        continue
      }

      const token = matchCellOrRange(formula, i)
      if (token) {
        const shiftEnd = (ref: ParsedTokenRef): ParsedTokenRef | null => {
          const nextRow = ref.rowAbs ? ref.row : ref.row + rowDelta
          const nextCol = ref.colAbs ? ref.col : ref.col + colDelta
          if (nextRow < 0 || nextCol < 0) return null
          return { ...ref, row: nextRow, col: nextCol }
        }
        if (!token.end) {
          const moved = shiftEnd(token.start)
          out += moved ? formatTokenRef(moved) : '#REF!'
        } else {
          const movedStart = shiftEnd(token.start)
          const movedEnd = shiftEnd(token.end)
          out +=
            movedStart && movedEnd
              ? `${formatTokenRef(movedStart)}:${formatTokenRef(movedEnd)}`
              : '#REF!'
        }
        i = token.nextIndex
        continue
      }
    }
    out += ch
    i++
  }
  return out
}

/**
 * Shift relative (non-`$`) local row references in a formula by `rowDelta` when a row is
 * relocated (e.g. during AutoFilter sorting). Absolute `$`-anchored row refs stay fixed.
 */
export function shiftRelativeRowRefs(formula: string, rowDelta: number): string {
  return shiftRelativeCellRefs(formula, rowDelta, 0)
}

/** Update explicit sheet prefixes (including 3D `Sheet1:Sheet3!` prefixes) in a formula when a sheet is renamed. */
export function renameSheetInFormula(formula: string, oldName: string, newName: string): string {
  if (!formula || oldName.toLowerCase() === newName.toLowerCase()) return formula
  const oldLower = oldName.toLowerCase()
  const replacementPrefix = formatSheetPrefix(newName)
  let out = ''
  let i = 0
  while (i < formula.length) {
    if (formula[i] === '"') {
      const end = scanStringLiteral(formula, i)
      out += formula.slice(i, end)
      i = end
      continue
    }
    if (!isIdentChar(formula[i - 1])) {
      SHEET_PREFIX_RE.lastIndex = i
      const sheetMatch = SHEET_PREFIX_RE.exec(formula)
      if (sheetMatch) {
        const rawSheet =
          sheetMatch[1] !== undefined ? sheetMatch[1].replace(/''/g, "'") : sheetMatch[2]!
        if (rawSheet.toLowerCase() === oldLower) {
          out += replacementPrefix
        } else if (rawSheet.includes(':')) {
          const colonIdx = rawSheet.indexOf(':')
          const leftPart = rawSheet.slice(0, colonIdx)
          const rightPart = rawSheet.slice(colonIdx + 1)
          const leftMatches = leftPart.toLowerCase() === oldLower
          const rightMatches = rightPart.toLowerCase() === oldLower
          if (leftMatches || rightMatches) {
            out += formatSheetRangePrefix(
              leftMatches ? newName : leftPart,
              rightMatches ? newName : rightPart
            )
          } else {
            out += sheetMatch[0]
          }
        } else {
          out += sheetMatch[0]
        }
        i = SHEET_PREFIX_RE.lastIndex
        continue
      }
    }
    out += formula[i]
    i++
  }
  return out
}

type ShiftTarget = { kind: 'local' } | { kind: 'sheet'; sheetNameLower: string }

function rewriteFormulaRefs(
  formula: string,
  target: ShiftTarget,
  axis: ShiftAxis,
  atIndex: number,
  delta: number,
  options?: ShiftFormulaOptions
): string {
  const shiftAbsolute = options?.shiftAbsolute === true
  let out = ''
  let i = 0
  while (i < formula.length) {
    const ch = formula[i]!
    if (ch === '"') {
      const end = scanStringLiteral(formula, i)
      out += formula.slice(i, end)
      i = end
      continue
    }
    if (ch === '[') {
      const end = scanStructuredBrackets(formula, i)
      out += formula.slice(i, end)
      i = end
      continue
    }

    if (!isIdentChar(formula[i - 1])) {
      SHEET_PREFIX_RE.lastIndex = i
      const sheetMatch = SHEET_PREFIX_RE.exec(formula)
      if (sheetMatch) {
        const prefix = sheetMatch[0]
        const rawSheet =
          sheetMatch[1] !== undefined ? sheetMatch[1].replace(/''/g, "'") : sheetMatch[2]!
        const afterPrefix = SHEET_PREFIX_RE.lastIndex
        const token = matchCellOrRange(formula, afterPrefix)
        if (token) {
          if (target.kind === 'sheet' && rawSheet.toLowerCase() === target.sheetNameLower) {
            const shifted = shiftToken(token.start, token.end, axis, atIndex, delta, shiftAbsolute)
            out += shifted === '#REF!' ? '#REF!' : `${prefix}${shifted}`
          } else {
            out += prefix + formula.slice(afterPrefix, token.nextIndex)
          }
          i = token.nextIndex
          continue
        }
        if (shiftAbsolute) {
          const fullToken = matchFullAxisRange(formula, afterPrefix, axis)
          if (fullToken) {
            if (target.kind === 'sheet' && rawSheet.toLowerCase() === target.sheetNameLower) {
              const shifted = shiftFullAxisToken(fullToken, axis, atIndex, delta)
              out += shifted === '#REF!' ? '#REF!' : `${prefix}${shifted}`
            } else {
              out += prefix + formula.slice(afterPrefix, fullToken.nextIndex)
            }
            i = fullToken.nextIndex
            continue
          }
        }
        out += prefix
        i = afterPrefix
        continue
      }

      const token = matchCellOrRange(formula, i)
      if (token) {
        if (target.kind === 'local') {
          out += shiftToken(token.start, token.end, axis, atIndex, delta, shiftAbsolute)
        } else {
          out += formula.slice(i, token.nextIndex)
        }
        i = token.nextIndex
        continue
      }

      if (shiftAbsolute) {
        const fullToken = matchFullAxisRange(formula, i, axis)
        if (fullToken) {
          if (target.kind === 'local') {
            out += shiftFullAxisToken(fullToken, axis, atIndex, delta)
          } else {
            out += formula.slice(i, fullToken.nextIndex)
          }
          i = fullToken.nextIndex
          continue
        }
      }
    }

    out += ch
    i++
  }
  return out
}

function scanStringLiteral(text: string, start: number): number {
  let i = start + 1
  while (i < text.length) {
    if (text[i] === '"') {
      if (text[i + 1] === '"') {
        i += 2
        continue
      }
      return i + 1
    }
    i++
  }
  return text.length
}

/** Scan a balanced structured-reference `[...]` span (respecting `'` escapes) returning index after `]`. */
function scanStructuredBrackets(text: string, start: number): number {
  let depth = 0
  let i = start
  while (i < text.length) {
    const ch = text[i]!
    if (ch === "'" && i + 1 < text.length) {
      i += 2
      continue
    }
    if (ch === '[') depth++
    else if (ch === ']') {
      depth--
      if (depth === 0) return i + 1
    }
    i++
  }
  return start + 1
}

function isIdentChar(ch: string | undefined): boolean {
  if (!ch) return false
  return UNICODE_IDENT_CHAR_RE.test(ch)
}

interface MatchedFullAxisToken {
  startAbs: boolean
  startVal: number
  endAbs: boolean
  endVal: number
  nextIndex: number
}

function matchFullAxisRange(
  formula: string,
  startIndex: number,
  axis: ShiftAxis
): MatchedFullAxisToken | null {
  const re = axis === 'col' ? FULL_COL_RANGE_TOKEN_RE : FULL_ROW_RANGE_TOKEN_RE
  re.lastIndex = startIndex
  const match = re.exec(formula)
  if (!match) return null
  const nextIndex = re.lastIndex
  const after = formula[nextIndex]
  if (after === '(' || after === '!' || isIdentChar(after)) {
    return null
  }
  if (axis === 'col') {
    const startCol = colLettersToIndex(match[2]!)
    const endCol = colLettersToIndex(match[4]!)
    if (startCol < 0 || endCol < 0 || startCol > EXCEL_MAX_COL || endCol > EXCEL_MAX_COL) {
      return null
    }
    return {
      startAbs: match[1] === '$',
      startVal: startCol,
      endAbs: match[3] === '$',
      endVal: endCol,
      nextIndex
    }
  }
  const startRow = Number(match[2]!) - 1
  const endRow = Number(match[4]!) - 1
  if (
    !Number.isSafeInteger(startRow) ||
    !Number.isSafeInteger(endRow) ||
    startRow < 0 ||
    endRow < 0 ||
    startRow > EXCEL_MAX_ROW ||
    endRow > EXCEL_MAX_ROW
  ) {
    return null
  }
  return {
    startAbs: match[1] === '$',
    startVal: startRow,
    endAbs: match[3] === '$',
    endVal: endRow,
    nextIndex
  }
}

function shiftFullAxisToken(
  token: MatchedFullAxisToken,
  axis: ShiftAxis,
  atIndex: number,
  delta: number
): string {
  const fmt = (val: number, abs: boolean): string =>
    axis === 'col' ? `${abs ? '$' : ''}${colIndexToLetters(val)}` : `${abs ? '$' : ''}${val + 1}`

  if (delta > 0) {
    const nextStart = token.startVal < atIndex ? token.startVal : token.startVal + delta
    const nextEnd = token.endVal < atIndex ? token.endVal : token.endVal + delta
    return `${fmt(nextStart, token.startAbs)}:${fmt(nextEnd, token.endAbs)}`
  }

  const delEnd = atIndex - delta - 1
  const lo = Math.min(token.startVal, token.endVal)
  const hi = Math.max(token.startVal, token.endVal)
  if (lo >= atIndex && hi <= delEnd) {
    return '#REF!'
  }
  const nextStart = shiftRangeEndpointDelete(
    token.startVal,
    false,
    token.startVal <= token.endVal,
    atIndex,
    delta
  )
  const nextEnd = shiftRangeEndpointDelete(
    token.endVal,
    false,
    token.endVal < token.startVal,
    atIndex,
    delta
  )
  if (nextStart === null || nextEnd === null) return '#REF!'
  return `${fmt(nextStart, token.startAbs)}:${fmt(nextEnd, token.endAbs)}`
}

interface MatchedRefToken {
  start: ParsedTokenRef
  end: ParsedTokenRef | null
  nextIndex: number
}

function matchCellOrRange(formula: string, startIndex: number): MatchedRefToken | null {
  CELL_OR_RANGE_TOKEN_RE.lastIndex = startIndex
  const match = CELL_OR_RANGE_TOKEN_RE.exec(formula)
  if (!match) return null
  const nextIndex = CELL_OR_RANGE_TOKEN_RE.lastIndex
  const after = formula[nextIndex]
  // Reject function calls like LOG10(...) or identifiers like A1_foo or sheet names like A1!
  if (after === '(' || after === '!' || (after !== undefined && /[A-Za-z0-9_$]/.test(after))) {
    return null
  }
  const startCol = colLettersToIndex(match[2]!)
  const startRow = Number(match[4]!) - 1
  if (startCol < 0 || !Number.isSafeInteger(startRow) || startRow < 0) return null
  const start: ParsedTokenRef = {
    colAbs: match[1] === '$',
    col: startCol,
    rowAbs: match[3] === '$',
    row: startRow
  }
  if (match[6] === undefined) {
    return { start, end: null, nextIndex }
  }
  const endCol = colLettersToIndex(match[6])
  const endRow = Number(match[8]!) - 1
  if (endCol < 0 || !Number.isSafeInteger(endRow) || endRow < 0) return null
  return {
    start,
    end: {
      colAbs: match[5] === '$',
      col: endCol,
      rowAbs: match[7] === '$',
      row: endRow
    },
    nextIndex
  }
}

function shiftToken(
  start: ParsedTokenRef,
  end: ParsedTokenRef | null,
  axis: ShiftAxis,
  atIndex: number,
  delta: number,
  shiftAbsolute = false
): string {
  if (!end) {
    const shifted = shiftSingleRef(start, axis, atIndex, delta, shiftAbsolute)
    return shifted ? formatTokenRef(shifted) : '#REF!'
  }

  const startVal = axis === 'row' ? start.row : start.col
  const endVal = axis === 'row' ? end.row : end.col
  const startAbs = shiftAbsolute ? false : axis === 'row' ? start.rowAbs : start.colAbs
  const endAbs = shiftAbsolute ? false : axis === 'row' ? end.rowAbs : end.colAbs

  if (delta > 0) {
    const nextStart = startAbs || startVal < atIndex ? startVal : startVal + delta
    const nextEnd = endAbs || endVal < atIndex ? endVal : endVal + delta
    return `${formatTokenRef(withAxisValue(start, axis, nextStart))}:${formatTokenRef(
      withAxisValue(end, axis, nextEnd)
    )}`
  }

  const delEnd = atIndex - delta - 1
  const lo = Math.min(startVal, endVal)
  const hi = Math.max(startVal, endVal)
  // If both endpoints are shiftable and the entire span is deleted, the range is invalidated.
  if (!startAbs && !endAbs && lo >= atIndex && hi <= delEnd) {
    return '#REF!'
  }

  const nextStart = shiftRangeEndpointDelete(startVal, startAbs, startVal <= endVal, atIndex, delta)
  const nextEnd = shiftRangeEndpointDelete(endVal, endAbs, endVal < startVal, atIndex, delta)
  if (nextStart === null || nextEnd === null) return '#REF!'
  return `${formatTokenRef(withAxisValue(start, axis, nextStart))}:${formatTokenRef(
    withAxisValue(end, axis, nextEnd)
  )}`
}

function shiftSingleRef(
  ref: ParsedTokenRef,
  axis: ShiftAxis,
  atIndex: number,
  delta: number,
  shiftAbsolute = false
): ParsedTokenRef | null {
  const isAbs = shiftAbsolute ? false : axis === 'row' ? ref.rowAbs : ref.colAbs
  if (isAbs) return ref
  const value = axis === 'row' ? ref.row : ref.col
  if (delta > 0) {
    return value >= atIndex ? withAxisValue(ref, axis, value + delta) : ref
  }
  const delEnd = atIndex - delta - 1
  if (value >= atIndex && value <= delEnd) return null
  if (value > delEnd) return withAxisValue(ref, axis, value + delta)
  return ref
}

function shiftRangeEndpointDelete(
  value: number,
  isAbs: boolean,
  isLowerEnd: boolean,
  atIndex: number,
  delta: number
): number | null {
  if (isAbs) return value
  const delEnd = atIndex - delta - 1
  if (value < atIndex) return value
  if (value > delEnd) return value + delta
  // Endpoint falls inside the deleted band: shrink the surviving edge.
  const clamped = isLowerEnd ? atIndex : atIndex - 1
  return clamped >= 0 ? clamped : null
}

function withAxisValue(ref: ParsedTokenRef, axis: ShiftAxis, value: number): ParsedTokenRef {
  return axis === 'row' ? { ...ref, row: value } : { ...ref, col: value }
}

function formatTokenRef(ref: ParsedTokenRef): string {
  const colPrefix = ref.colAbs ? '$' : ''
  const rowPrefix = ref.rowAbs ? '$' : ''
  return `${colPrefix}${colIndexToLetters(ref.col)}${rowPrefix}${ref.row + 1}`
}
