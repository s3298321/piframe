/**
 * Pure formula-editing ergonomics helpers:
 * - Reference extraction & color-index assignment (`extractFormulaReferenceHighlights`)
 * - Excel point-mode cursor detection (`isFormulaRefInsertPosition`)
 * - Live reference insertion / drag-replacement (`insertOrReplaceFormulaRef`)
 * - `F4` `$`-anchor cycling (`cycleFormulaRefAnchorAtCursor`)
 *
 * Zero external dependencies.
 */

import {
  colLettersToIndex,
  EXCEL_MAX_COL,
  EXCEL_MAX_ROW,
  normalizeRange,
  type CellRange
} from './refs'

export interface FormulaHighlightRef {
  range: CellRange
  colorIndex: number
  text: string
}

export interface FormulaPickSpan {
  start: number
  end: number
}

const HIGHLIGHT_PALETTE_SIZE = 6
const INSERT_TRIGGER_CHARS = new Set([
  '=',
  '(',
  ',',
  ';',
  '+',
  '-',
  '*',
  '/',
  '^',
  '&',
  '<',
  '>',
  ':'
])

interface ParsedEndpoint {
  colAbs: boolean
  colLetters: string
  rowAbs: boolean
  rowDigits: string
  row: number
  col: number
}

interface ScannedRefToken {
  start: number
  end: number
  sheetPrefix: string
  sheetName: string | null
  first: ParsedEndpoint
  second: ParsedEndpoint | null
  text: string
}

function isIdentChar(ch: string | undefined): boolean {
  if (!ch) return false
  return /[A-Za-z0-9_.$]/.test(ch)
}

function parseEndpointAt(
  formula: string,
  pos: number
): { endpoint: ParsedEndpoint; nextPos: number } | null {
  let i = pos
  let colAbs = false
  if (formula[i] === '$') {
    colAbs = true
    i++
  }
  const colStart = i
  while (i < formula.length && /[A-Za-z]/.test(formula[i]!)) i++
  const colLetters = formula.slice(colStart, i)
  if (colLetters.length === 0 || colLetters.length > 3) return null

  let rowAbs = false
  if (formula[i] === '$') {
    rowAbs = true
    i++
  }
  const rowStart = i
  if (i >= formula.length || !/[1-9]/.test(formula[i]!)) return null
  while (i < formula.length && /[0-9]/.test(formula[i]!)) i++
  const rowDigits = formula.slice(rowStart, i)

  const col = colLettersToIndex(colLetters.toUpperCase())
  const row = Number.parseInt(rowDigits, 10) - 1
  if (col < 0 || col > EXCEL_MAX_COL || row < 0 || row > EXCEL_MAX_ROW) return null

  return {
    endpoint: {
      colAbs,
      colLetters,
      rowAbs,
      rowDigits,
      row,
      col
    },
    nextPos: i
  }
}

function scanFormulaReferences(formula: string): ScannedRefToken[] {
  const trimmed = formula.trimStart()
  if (!trimmed.startsWith('=')) return []

  const tokens: ScannedRefToken[] = []
  let i = 0
  const len = formula.length

  while (i < len) {
    const ch = formula[i]!

    // Skip double-quoted string literals (supporting "" escapes)
    if (ch === '"') {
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
      continue
    }

    // Try quoted sheet prefix: 'Sheet Name'!
    if (ch === "'") {
      const start = i
      let j = i + 1
      let unescaped = ''
      let closed = false
      while (j < len) {
        if (formula[j] === "'") {
          if (formula[j + 1] === "'") {
            unescaped += "'"
            j += 2
            continue
          }
          j++
          closed = true
          break
        }
        unescaped += formula[j]
        j++
      }
      if (closed && formula[j] === '!') {
        const afterBang = j + 1
        const ep1 = parseEndpointAt(formula, afterBang)
        if (ep1 && !isIdentChar(formula[ep1.nextPos]) && formula[ep1.nextPos] !== '(') {
          let end = ep1.nextPos
          let ep2: ParsedEndpoint | null = null
          if (formula[end] === ':') {
            const parsed2 = parseEndpointAt(formula, end + 1)
            if (parsed2 && !isIdentChar(formula[parsed2.nextPos]) && formula[parsed2.nextPos] !== '(') {
              ep2 = parsed2.endpoint
              end = parsed2.nextPos
            }
          }
          tokens.push({
            start,
            end,
            sheetPrefix: formula.slice(start, afterBang),
            sheetName: unescaped,
            first: ep1.endpoint,
            second: ep2,
            text: formula.slice(start, end)
          })
          i = end
          continue
        }
      }
      i = j
      continue
    }

    // Try unquoted sheet prefix (Sheet2!) or bare ref ($A$1)
    if (/[A-Za-z0-9_$]/.test(ch) && !isIdentChar(formula[i - 1])) {
      const start = i

      // Check unquoted sheet prefix: [A-Za-z0-9_.\s? no spaces in unquoted]!
      let bangIdx = i
      while (bangIdx < len && /[A-Za-z0-9_.]/.test(formula[bangIdx]!)) bangIdx++
      if (bangIdx > start && formula[bangIdx] === '!') {
        const afterBang = bangIdx + 1
        const ep1 = parseEndpointAt(formula, afterBang)
        if (ep1 && !isIdentChar(formula[ep1.nextPos]) && formula[ep1.nextPos] !== '(') {
          let end = ep1.nextPos
          let ep2: ParsedEndpoint | null = null
          if (formula[end] === ':') {
            const parsed2 = parseEndpointAt(formula, end + 1)
            if (parsed2 && !isIdentChar(formula[parsed2.nextPos]) && formula[parsed2.nextPos] !== '(') {
              ep2 = parsed2.endpoint
              end = parsed2.nextPos
            }
          }
          tokens.push({
            start,
            end,
            sheetPrefix: formula.slice(start, afterBang),
            sheetName: formula.slice(start, bangIdx),
            first: ep1.endpoint,
            second: ep2,
            text: formula.slice(start, end)
          })
          i = end
          continue
        }
      }

      // Check bare cell / range reference
      const ep1 = parseEndpointAt(formula, start)
      if (ep1 && !isIdentChar(formula[ep1.nextPos]) && formula[ep1.nextPos] !== '(' && formula[ep1.nextPos] !== '!') {
        let end = ep1.nextPos
        let ep2: ParsedEndpoint | null = null
        if (formula[end] === ':') {
          const parsed2 = parseEndpointAt(formula, end + 1)
          if (parsed2 && !isIdentChar(formula[parsed2.nextPos]) && formula[parsed2.nextPos] !== '(') {
            ep2 = parsed2.endpoint
            end = parsed2.nextPos
          }
        }
        tokens.push({
          start,
          end,
          sheetPrefix: '',
          sheetName: null,
          first: ep1.endpoint,
          second: ep2,
          text: formula.slice(start, end)
        })
        i = end
        continue
      }
    }

    i++
  }

  return tokens
}

function isInsideStringLiteral(formula: string, cursorPos: number): boolean {
  const limit = Math.min(cursorPos, formula.length)
  let inString = false
  for (let i = 0; i < limit; i++) {
    if (formula[i] === '"') {
      if (inString && formula[i + 1] === '"' && i + 1 < limit) {
        i++
        continue
      }
      inString = !inString
    }
  }
  return inString
}

/**
 * Extract all cell/range references visible on `currentSheetName` from an in-progress
 * formula, assigning a stable 0..5 `colorIndex` per distinct normalized reference key.
 */
export function extractFormulaReferenceHighlights(
  formula: string,
  currentSheetName: string,
  originSheetName?: string
): FormulaHighlightRef[] {
  const tokens = scanFormulaReferences(formula)
  if (tokens.length === 0) return []

  const curLower = currentSheetName.toLowerCase()
  const originLower = (originSheetName ?? currentSheetName).toLowerCase()
  const colorByKey = new Map<string, number>()
  let nextColor = 0
  const highlights: FormulaHighlightRef[] = []

  for (const tok of tokens) {
    const targetSheetLower = tok.sheetName !== null ? tok.sheetName.toLowerCase() : originLower
    const range = tok.second
      ? normalizeRange(
          { row: tok.first.row, col: tok.first.col },
          { row: tok.second.row, col: tok.second.col }
        )
      : {
          startRow: tok.first.row,
          startCol: tok.first.col,
          endRow: tok.first.row,
          endCol: tok.first.col
        }

    const key = `${targetSheetLower}!${range.startRow}:${range.startCol}:${range.endRow}:${range.endCol}`
    let colorIndex = colorByKey.get(key)
    if (colorIndex === undefined) {
      colorIndex = nextColor % HIGHLIGHT_PALETTE_SIZE
      nextColor++
      colorByKey.set(key, colorIndex)
    }

    if (targetSheetLower !== curLower) continue
    highlights.push({ range, colorIndex, text: tok.text })
  }

  return highlights
}

/**
 * Return true when `cursorPos` inside a `=...` formula sits immediately after an operator
 * or delimiter where clicking a grid cell should insert a reference (Excel "Point" mode).
 */
export function isFormulaRefInsertPosition(formula: string, cursorPos: number): boolean {
  const trimmed = formula.trimStart()
  if (!trimmed.startsWith('=')) return false
  if (cursorPos <= 0 || cursorPos > formula.length) return false
  if (isInsideStringLiteral(formula, cursorPos)) return false

  let i = cursorPos - 1
  while (i >= 0 && /\s/.test(formula[i]!)) i--
  if (i < 0) return false
  return INSERT_TRIGGER_CHARS.has(formula[i]!)
}

/**
 * Insert a picked cell/range reference at `[cursorStart, cursorEnd]`, or replace the
 * active `activePickSpan` while dragging/re-picking the same formula operand.
 */
export function insertOrReplaceFormulaRef(
  formula: string,
  cursorStart: number,
  cursorEnd: number,
  refText: string,
  activePickSpan?: FormulaPickSpan | null
): { value: string; caretPos: number; pickSpan: FormulaPickSpan } {
  const start = activePickSpan
    ? Math.max(0, Math.min(activePickSpan.start, formula.length))
    : Math.max(0, Math.min(cursorStart, formula.length))
  const end = activePickSpan
    ? Math.max(start, Math.min(activePickSpan.end, formula.length))
    : Math.max(start, Math.min(cursorEnd, formula.length))

  const value = `${formula.slice(0, start)}${refText}${formula.slice(end)}`
  const caretPos = start + refText.length
  return {
    value,
    caretPos,
    pickSpan: { start, end: caretPos }
  }
}

function nextAnchorState(colAbs: boolean, rowAbs: boolean): { colAbs: boolean; rowAbs: boolean } {
  // Excel 4-state cycle: A1 -> $A$1 -> A$1 -> $A1 -> A1
  if (!colAbs && !rowAbs) return { colAbs: true, rowAbs: true }
  if (colAbs && rowAbs) return { colAbs: false, rowAbs: true }
  if (!colAbs && rowAbs) return { colAbs: true, rowAbs: false }
  return { colAbs: false, rowAbs: false }
}

function formatEndpointWithAnchor(
  ep: ParsedEndpoint,
  colAbs: boolean,
  rowAbs: boolean
): string {
  return `${colAbs ? '$' : ''}${ep.colLetters}${rowAbs ? '$' : ''}${ep.rowDigits}`
}

/**
 * Cycle `$` anchors (`A1 -> $A$1 -> A$1 -> $A1 -> A1`) on the cell or range reference
 * touching `cursorPos` inside a formula (`F4`).
 */
export function cycleFormulaRefAnchorAtCursor(
  formula: string,
  cursorPos: number
): { value: string; selStart: number; selEnd: number } | null {
  if (!formula.trimStart().startsWith('=')) return null
  if (isInsideStringLiteral(formula, cursorPos)) return null

  const tokens = scanFormulaReferences(formula)
  const hit = tokens.find((t) => cursorPos >= t.start && cursorPos <= t.end)
  if (!hit) return null

  const next = nextAnchorState(hit.first.colAbs, hit.first.rowAbs)
  const firstStr = formatEndpointWithAnchor(hit.first, next.colAbs, next.rowAbs)
  const replacement = hit.second
    ? `${hit.sheetPrefix}${firstStr}:${formatEndpointWithAnchor(hit.second, next.colAbs, next.rowAbs)}`
    : `${hit.sheetPrefix}${firstStr}`

  const value = `${formula.slice(0, hit.start)}${replacement}${formula.slice(hit.end)}`
  return {
    value,
    selStart: hit.start,
    selEnd: hit.start + replacement.length
  }
}
