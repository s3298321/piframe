/**
 * Pure Excel Defined Name (`<definedNames>`) helpers: validation, visibility,
 * scope resolution, target navigation, selection matching, absolute-formula
 * formatting, and scope/LET-aware formula reference rewriting.
 */

import type { SpreadsheetDefinedName, SpreadsheetWorkbookData } from '@shared/types'
import { isRefValue } from './formula-types'
import { evaluateWorkbookExpression } from './formulas'
import {
  type CellRange,
  EXCEL_MAX_COL,
  EXCEL_MAX_ROW,
  colIndexToLetters,
  colLettersToIndex,
  formatSheetPrefix
} from './refs'

const MAX_DEFINED_NAME_LEN = 255
const DEFINED_NAME_RE = /^[\p{L}_\\][\p{L}\p{N}_.?\\]*$/u
const A1_COLLISION_RE = /^([A-Za-z]{1,3})([1-9]\d*)$/
const R1C1_COLLISION_RE = /^(?:R|C|R\d*C\d*)$/i
const UNICODE_IDENT_START_RE = /^[\p{L}_\\$]$/u
const UNICODE_IDENT_PART_RE = /^[\p{L}\p{N}_.?\\$]$/u

/** Validate a user-editable Excel defined name per OOXML/Excel naming rules. */
export function validateDefinedName(
  rawName: string
): { valid: true } | { valid: false; error: string } {
  if (typeof rawName !== 'string') {
    return { valid: false, error: 'Name must be a string.' }
  }
  const name = rawName.trim()
  if (name.length === 0) {
    return { valid: false, error: 'Name cannot be empty.' }
  }
  if (name.length > MAX_DEFINED_NAME_LEN) {
    return { valid: false, error: `Name cannot exceed ${MAX_DEFINED_NAME_LEN} characters.` }
  }
  if (/\s/.test(name) || rawName !== name) {
    return { valid: false, error: 'Name cannot contain spaces.' }
  }
  if (!DEFINED_NAME_RE.test(name)) {
    return {
      valid: false,
      error: 'Name must start with a letter, _, or \\ and contain only letters, digits, _, ., ?, or \\.'
    }
  }
  const upper = name.toUpperCase()
  if (upper === 'TRUE' || upper === 'FALSE') {
    return { valid: false, error: `Name cannot be "${upper}".` }
  }
  if (upper.startsWith('_XLNM.')) {
    return { valid: false, error: 'Names starting with "_xlnm." are reserved for Excel built-ins.' }
  }
  if (R1C1_COLLISION_RE.test(name)) {
    return { valid: false, error: `Name "${name}" conflicts with an R1C1 reference.` }
  }
  const a1Match = A1_COLLISION_RE.exec(name)
  if (a1Match) {
    const col = colLettersToIndex(a1Match[1]!)
    const row = Number(a1Match[2]!)
    if (col >= 0 && col <= EXCEL_MAX_COL && row >= 1 && row <= EXCEL_MAX_ROW + 1) {
      return { valid: false, error: `Name "${name}" conflicts with a cell reference.` }
    }
  }
  return { valid: true }
}

/** Whether `dn` is an Excel built-in reserved `_xlnm.*` name. */
export function isBuiltInDefinedName(dn: Pick<SpreadsheetDefinedName, 'name'>): boolean {
  return dn.name.toLowerCase().startsWith('_xlnm.')
}

/** Whether `dn` should be visible in user-facing UI (Name Box, Name Manager, default `excel_read`). */
export function isVisibleDefinedName(dn: SpreadsheetDefinedName): boolean {
  return !dn.hidden && !isBuiltInDefinedName(dn)
}

/** Find a defined name matching exact `(name, localSheetId)` scope (case-insensitive on name). */
export function findDefinedName(
  wb: SpreadsheetWorkbookData,
  name: string,
  localSheetId?: number
): SpreadsheetDefinedName | undefined {
  const list = wb.definedNames
  if (!list || list.length === 0) return undefined
  const lower = name.trim().toLowerCase()
  return list.find(
    (dn) => dn.name.toLowerCase() === lower && dn.localSheetId === localSheetId
  )
}

/** Resolve the effective defined name visible from `sheetIdx` (sheet-scoped shadows workbook-scoped). */
export function resolveDefinedNameForSheet(
  wb: SpreadsheetWorkbookData,
  name: string,
  sheetIdx: number
): SpreadsheetDefinedName | undefined {
  return findDefinedName(wb, name, sheetIdx) ?? findDefinedName(wb, name, undefined)
}

/**
 * Evaluate `dn.formula` to determine whether it resolves to a navigable single-area range.
 * Returns `{ sheetIndex, range }` or `null` for constants, errors, arrays, or multi-area unions.
 */
export function resolveDefinedNameTarget(
  wb: SpreadsheetWorkbookData,
  dn: SpreadsheetDefinedName,
  activeSheetIndex: number,
  anchor?: { row: number; col: number }
): { sheetIndex: number; range: CellRange } | null {
  const evalSheet =
    dn.localSheetId !== undefined && dn.localSheetId >= 0 && dn.localSheetId < wb.sheets.length
      ? dn.localSheetId
      : Math.max(0, Math.min(activeSheetIndex, Math.max(0, wb.sheets.length - 1)))
  const expr = dn.formula.trim().replace(/^=/, '').trim()
  if (!expr) return null

  const evaluated = evaluateWorkbookExpression(
    wb,
    evalSheet,
    anchor?.row ?? 0,
    anchor?.col ?? 0,
    expr
  )
  if (evaluated.errorCode || !evaluated.evalValue || !isRefValue(evaluated.evalValue)) {
    return null
  }
  if (evaluated.evalValue.areas.length !== 1) return null
  const area = evaluated.evalValue.areas[0]!
  if (area.sheetIdx < 0 || area.sheetIdx >= wb.sheets.length) return null

  const startRow = Math.max(0, Math.min(EXCEL_MAX_ROW, area.fromRow ?? 0))
  const endRow = Math.max(startRow, Math.min(EXCEL_MAX_ROW, area.toRow ?? EXCEL_MAX_ROW))
  const startCol = Math.max(0, Math.min(EXCEL_MAX_COL, area.fromCol ?? 0))
  const endCol = Math.max(startCol, Math.min(EXCEL_MAX_COL, area.toCol ?? EXCEL_MAX_COL))

  return {
    sheetIndex: area.sheetIdx,
    range: { startRow, startCol, endRow, endCol }
  }
}

/**
 * Find the highest-priority visible defined name whose resolved target exactly matches
 * `(sheetIndex, range)` (prefers sheet-scoped on `sheetIndex` over workbook-scoped).
 */
export function findMatchingDefinedNameForSelection(
  wb: SpreadsheetWorkbookData,
  sheetIndex: number,
  range: CellRange,
  anchor?: { row: number; col: number }
): SpreadsheetDefinedName | undefined {
  const list = wb.definedNames
  if (!list || list.length === 0) return undefined

  const normStartRow = Math.min(range.startRow, range.endRow)
  const normEndRow = Math.max(range.startRow, range.endRow)
  const normStartCol = Math.min(range.startCol, range.endCol)
  const normEndCol = Math.max(range.startCol, range.endCol)

  const matchesRange = (dn: SpreadsheetDefinedName): boolean => {
    const target = resolveDefinedNameTarget(wb, dn, sheetIndex, anchor)
    if (!target || target.sheetIndex !== sheetIndex) return false
    return (
      target.range.startRow === normStartRow &&
      target.range.endRow === normEndRow &&
      target.range.startCol === normStartCol &&
      target.range.endCol === normEndCol
    )
  }

  for (const dn of list) {
    if (!isVisibleDefinedName(dn)) continue
    if (dn.localSheetId === sheetIndex && matchesRange(dn)) return dn
  }
  for (const dn of list) {
    if (!isVisibleDefinedName(dn)) continue
    if (dn.localSheetId === undefined && matchesRange(dn)) return dn
  }
  return undefined
}

/** Format an absolute OOXML defined-name formula (without leading `=`) for `(sheetName, range)`. */
export function formatDefinedNameFormulaForSelection(
  sheetName: string,
  range: CellRange
): string {
  const startRow = Math.min(range.startRow, range.endRow)
  const endRow = Math.max(range.startRow, range.endRow)
  const startCol = Math.min(range.startCol, range.endCol)
  const endCol = Math.max(range.startCol, range.endCol)
  const prefix = formatSheetPrefix(sheetName)
  const startRef = `$${colIndexToLetters(startCol)}$${startRow + 1}`
  if (startRow === endRow && startCol === endCol) {
    return `${prefix}${startRef}`
  }
  const endRef = `$${colIndexToLetters(endCol)}$${endRow + 1}`
  return `${prefix}${startRef}:${endRef}`
}

export interface RenameDefinedNameOptions {
  /** Rewrite bare occurrences of `oldName` (not shadowed by LET). */
  rewriteBare: boolean
  /** Rewrite explicit `<sheetName>!oldName` to `<sheetName>!newName`. */
  rewriteSheetPrefix?: string
  /** Rewrite explicit `<sheetName>!oldName` to bare `newName` (when widening sheet → workbook). */
  stripSheetPrefix?: string
}

interface ParenFrame {
  isLet: boolean
  argIndex: number
  isBindingNamePos: boolean
  pendingName: string | null
  activeBindings: Set<string>
}

function readCodePointAt(text: string, index: number): string {
  const cp = text.codePointAt(index)
  if (cp === undefined) return ''
  return cp > 0xffff ? text.slice(index, index + 2) : text[index]!
}

function isUnicodeIdentStart(ch: string): boolean {
  return ch.length > 0 && UNICODE_IDENT_START_RE.test(ch)
}

function isUnicodeIdentPart(ch: string): boolean {
  return ch.length > 0 && UNICODE_IDENT_PART_RE.test(ch)
}

function scanQuoted(text: string, start: number, quoteChar: string): number {
  let i = start + 1
  while (i < text.length) {
    if (text[i] === quoteChar) {
      if (text[i + 1] === quoteChar) {
        i += 2
        continue
      }
      return i + 1
    }
    i++
  }
  return text.length
}

/** Check whether there is a comma at paren/brace depth 0 after `fromIdx` before the enclosing `)`. */
function hasCommaBeforeClosingParen(text: string, fromIdx: number): boolean {
  let depth = 0
  let i = fromIdx
  while (i < text.length) {
    const ch = text[i]!
    if (ch === '"') {
      i = scanQuoted(text, i, '"')
      continue
    }
    if (ch === "'") {
      i = scanQuoted(text, i, "'")
      continue
    }
    if (ch === '(' || ch === '{') depth++
    else if (ch === ')' || ch === '}') {
      if (ch === ')' && depth === 0) return false
      if (depth > 0) depth--
    } else if (ch === ',' && depth === 0) {
      return true
    }
    i++
  }
  return false
}

/**
 * Scope-aware and LET-aware tokenizer rewriter for defined-name renames and scope widening.
 * Never touches string literals, function calls (`FOO(`), unquoted 3D sheet prefixes (`Jan:Mar!`),
 * or identifiers shadowed/captured by enclosing `LET(...)` bindings.
 */
export function renameDefinedNameInFormula(
  formula: string,
  oldName: string,
  newName: string,
  opts: RenameDefinedNameOptions
): string {
  if (!formula) return formula
  const oldLower = oldName.toLowerCase()
  const newLower = newName.toLowerCase()
  const rewriteSheetLower = opts.rewriteSheetPrefix?.toLowerCase()
  const stripSheetLower = opts.stripSheetPrefix?.toLowerCase()

  if (oldLower === newLower && stripSheetLower === undefined) {
    return formula
  }

  const stack: ParenFrame[] = []
  let out = ''
  let i = 0
  const len = formula.length

  const isShadowedByLet = (identLower: string): boolean => {
    for (let s = stack.length - 1; s >= 0; s--) {
      if (stack[s]!.activeBindings.has(identLower)) return true
    }
    return false
  }

  while (i < len) {
    const ch = formula[i]!

    // String literal
    if (ch === '"') {
      const end = scanQuoted(formula, i, '"')
      out += formula.slice(i, end)
      i = end
      continue
    }

    // Quoted sheet prefix: 'My Sheet'!Target
    if (ch === "'") {
      const end = scanQuoted(formula, i, "'")
      if (end < len && formula[end] === '!') {
        const rawPrefix = formula.slice(i, end + 1)
        const unquotedSheet = formula.slice(i + 1, end - 1).replace(/''/g, "'")
        const sheetLower = unquotedSheet.toLowerCase()
        const afterBang = end + 1
        const nextCp = afterBang < len ? readCodePointAt(formula, afterBang) : ''
        if (isUnicodeIdentStart(nextCp)) {
          let j = afterBang + nextCp.length
          while (j < len) {
            const nc = readCodePointAt(formula, j)
            if (!isUnicodeIdentPart(nc)) break
            j += nc.length
          }
          const targetIdent = formula.slice(afterBang, j)
          const isFunc = j < len && formula[j] === '('
          if (!isFunc && targetIdent.toLowerCase() === oldLower) {
            if (
              stripSheetLower !== undefined &&
              sheetLower === stripSheetLower &&
              !isShadowedByLet(newLower)
            ) {
              out += newName
              i = j
              continue
            }
            if (rewriteSheetLower !== undefined && sheetLower === rewriteSheetLower) {
              out += `${rawPrefix}${newName}`
              i = j
              continue
            }
          }
          out += rawPrefix + targetIdent
          i = j
          continue
        }
        out += rawPrefix
        i = afterBang
        continue
      }
      out += formula.slice(i, end)
      i = end
      continue
    }

    // Track commas, parentheses, and array-literal braces for LET lexical scopes
    if (ch === ',') {
      const top = stack[stack.length - 1]
      if (top && top.isLet) {
        if (top.argIndex % 2 === 1 && top.pendingName !== null) {
          top.activeBindings.add(top.pendingName)
          top.pendingName = null
        }
        top.argIndex += 1
        top.isBindingNamePos =
          top.argIndex % 2 === 0 && hasCommaBeforeClosingParen(formula, i + 1)
      }
      out += ch
      i++
      continue
    }

    if (ch === '(' || ch === '{') {
      stack.push({
        isLet: false,
        argIndex: 0,
        isBindingNamePos: false,
        pendingName: null,
        activeBindings: new Set()
      })
      out += ch
      i++
      continue
    }

    if (ch === ')' || ch === '}') {
      stack.pop()
      out += ch
      i++
      continue
    }

    // Identifier, function call, unquoted 3D sheet range prefix, or unquoted sheet prefix
    const firstCp = readCodePointAt(formula, i)
    if (isUnicodeIdentStart(firstCp)) {
      let j = i + firstCp.length
      while (j < len) {
        const nc = readCodePointAt(formula, j)
        if (!isUnicodeIdentPart(nc)) break
        j += nc.length
      }
      const ident = formula.slice(i, j)

      // Unquoted 3D sheet range prefix: Jan:Mar! (emit verbatim so start sheet is never rewritten as a defined name)
      if (j < len && formula[j] === ':') {
        const secondStart = j + 1
        if (secondStart < len) {
          const secondFirst = readCodePointAt(formula, secondStart)
          if (isUnicodeIdentStart(secondFirst)) {
            let k = secondStart + secondFirst.length
            while (k < len) {
              const nc = readCodePointAt(formula, k)
              if (!isUnicodeIdentPart(nc)) break
              k += nc.length
            }
            if (k < len && formula[k] === '!') {
              out += formula.slice(i, k + 1)
              i = k + 1
              continue
            }
          }
        }
      }

      // Unquoted sheet prefix: Sheet1!Target
      if (j < len && formula[j] === '!') {
        const rawPrefix = formula.slice(i, j + 1)
        const sheetLower = ident.toLowerCase()
        const afterBang = j + 1
        const targetFirst = afterBang < len ? readCodePointAt(formula, afterBang) : ''
        if (isUnicodeIdentStart(targetFirst)) {
          let k = afterBang + targetFirst.length
          while (k < len) {
            const nc = readCodePointAt(formula, k)
            if (!isUnicodeIdentPart(nc)) break
            k += nc.length
          }
          const targetIdent = formula.slice(afterBang, k)
          const isFunc = k < len && formula[k] === '('
          if (!isFunc && targetIdent.toLowerCase() === oldLower) {
            if (
              stripSheetLower !== undefined &&
              sheetLower === stripSheetLower &&
              !isShadowedByLet(newLower)
            ) {
              out += newName
              i = k
              continue
            }
            if (rewriteSheetLower !== undefined && sheetLower === rewriteSheetLower) {
              out += `${rawPrefix}${newName}`
              i = k
              continue
            }
          }
          out += rawPrefix + targetIdent
          i = k
          continue
        }
        out += rawPrefix
        i = afterBang
        continue
      }

      // Function call: check for LET(
      if (j < len && formula[j] === '(') {
        const normFunc = ident.toUpperCase().replace(/^_XLFN\.(?:_XLWS\.)?/, '')
        const isLetCall = normFunc === 'LET'
        stack.push({
          isLet: isLetCall,
          argIndex: 0,
          isBindingNamePos: isLetCall && hasCommaBeforeClosingParen(formula, j + 1),
          pendingName: null,
          activeBindings: new Set()
        })
        out += ident + '('
        i = j + 1
        continue
      }

      // Bare identifier: check if it is a LET binding name declaration
      const top = stack[stack.length - 1]
      if (top && top.isLet && top.isBindingNamePos && top.pendingName === null) {
        top.pendingName = ident.toLowerCase()
        out += ident
        i = j
        continue
      }

      // Bare identifier: rewrite if requested and neither oldName nor newName is shadowed by LET
      if (
        opts.rewriteBare &&
        ident.toLowerCase() === oldLower &&
        !isShadowedByLet(oldLower) &&
        !isShadowedByLet(newLower)
      ) {
        out += newName
      } else {
        out += ident
      }
      i = j
      continue
    }

    out += ch
    i++
  }

  return out
}
