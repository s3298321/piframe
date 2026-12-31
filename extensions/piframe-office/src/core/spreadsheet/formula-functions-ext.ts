/**
 * Extended zero-dependency built-in Excel function library (Project 5):
 *  - Dynamic & Reference: INDIRECT, OFFSET, ADDRESS, XMATCH, LOOKUP, HYPERLINK
 *  - Conditional & Statistical: MINIFS, MAXIFS, LARGE, SMALL, RANK(.EQ/.AVG),
 *    PERCENTILE(.INC/.EXC), QUARTILE(.INC/.EXC), MODE(.SNGL), CORREL, SLOPE, INTERCEPT, SUBTOTAL
 *  - Modern & Composable Array: LET, FILTER, UNIQUE, SORT, SORTBY, SEQUENCE, TRANSPOSE
 *  - Text & Information: TEXTBEFORE, TEXTAFTER, TEXTSPLIT, VALUETOTEXT, FORMULATEXT, ISFORMULA, ISREF
 *  - Math & Trig: MROUND, QUOTIENT, FACT, COMBIN, PERMUT, RAND, RANDBETWEEN,
 *    SIN, COS, TAN, ASIN, ACOS, ATAN, ATAN2, RADIANS, DEGREES
 *  - Date & Time: DAYS, WORKDAY, WEEKNUM, ISOWEEKNUM, YEARFRAC, DATEVALUE, TIMEVALUE
 *  - Financial: XNPV, XIRR, RATE, NPER, IPMT, PPMT, EFFECT, NOMINAL
 */

import {
  asSingleArea,
  checkFiniteNumber,
  compareScalars,
  compileCriteria,
  evalValueToMatrix,
  getDatePartsFromSerial,
  matchesLookupValue,
  propagateIfError,
  toBoolean,
  toDateSerial,
  toNumber,
  toStringValue
} from './formula-helpers'
import { parseFormula } from './formula-parser'
import {
  CycleDetectedError,
  type EvalContext,
  type EvalValue,
  FORMULA_ERRORS,
  type FormulaNode,
  type RangeArea,
  type ScalarValue,
  isArrayValue,
  isFormulaError,
  isOmittedValue,
  isRefValue,
  makeError
} from './formula-types'
import { datePartsToExcelSerial, excelSerialToDateParts, formatGeneralNumber } from './numfmt'
import { EXCEL_MAX_COL, EXCEL_MAX_ROW, colIndexToLetters, formatSheetPrefix } from './refs'

export type ExtendedFunctionHandler = (args: readonly FormulaNode[], ctx: EvalContext) => EvalValue

function requireArgs(args: readonly FormulaNode[], min: number, max: number = Infinity): void {
  if (args.length < min || args.length > max) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }
}

function evalScalar(node: FormulaNode | undefined, ctx: EvalContext): ScalarValue {
  if (!node || node.type === 'empty') return null
  return ctx.resolveToScalar(ctx.evaluateNode(node))
}

function evalScalarOpt(node: FormulaNode | undefined, ctx: EvalContext): ScalarValue | undefined {
  if (!node || node.type === 'empty') return undefined
  return ctx.resolveToScalar(ctx.evaluateNode(node))
}

function evalSafely(node: FormulaNode, ctx: EvalContext): EvalValue {
  try {
    return ctx.evaluateNode(node)
  } catch (err: unknown) {
    if (err instanceof CycleDetectedError) throw err
    if (isFormulaError(err)) return err
    throw err
  }
}

function extractFlatVector(val: EvalValue, ctx: EvalContext): ScalarValue[] {
  const matrix = evalValueToMatrix(val, ctx)
  const out: ScalarValue[] = []
  for (const row of matrix) {
    for (const cell of row) out.push(cell)
  }
  return out
}

function extractNumericVector(val: EvalValue, ctx: EvalContext): number[] {
  const matrix = evalValueToMatrix(val, ctx)
  const out: number[] = []
  for (const row of matrix) {
    for (const cell of row) {
      if (isFormulaError(cell)) throw cell
      if (typeof cell === 'number') out.push(cell)
    }
  }
  return out
}

// ===========================================================================
// 1. Dynamic & Reference Functions
// ===========================================================================

const R1C1_PART_RE = /^R(?:\[([+-]?\d+)\]|(\d+))?C(?:\[([+-]?\d+)\]|(\d+))?$/i

function parseR1C1Cell(
  part: string,
  baseRow: number,
  baseCol: number
): { row: number; col: number } | null {
  const m = R1C1_PART_RE.exec(part.trim())
  if (!m) return null
  let row: number
  if (m[1] !== undefined) row = baseRow + Number(m[1])
  else if (m[2] !== undefined) row = Number(m[2]) - 1
  else row = baseRow

  let col: number
  if (m[3] !== undefined) col = baseCol + Number(m[3])
  else if (m[4] !== undefined) col = Number(m[4]) - 1
  else col = baseCol

  if (row < 0 || row > EXCEL_MAX_ROW || col < 0 || col > EXCEL_MAX_COL) return null
  return { row, col }
}

function parseR1C1Ref(refText: string, ctx: EvalContext): EvalValue {
  const trimmed = refText.trim()
  if (!trimmed) throw makeError(FORMULA_ERRORS.REF)

  let sheetName: string | undefined
  let body = trimmed
  const bangIdx = trimmed.lastIndexOf('!')
  if (bangIdx !== -1) {
    let rawSheet = trimmed.slice(0, bangIdx).trim()
    if (rawSheet.startsWith("'") && rawSheet.endsWith("'") && rawSheet.length >= 2) {
      rawSheet = rawSheet.slice(1, -1).replace(/''/g, "'")
    }
    sheetName = rawSheet
    body = trimmed.slice(bangIdx + 1).trim()
  }

  const sheetIdx = ctx.resolveSheetIndex(sheetName)
  if (sheetIdx < 0) throw makeError(FORMULA_ERRORS.REF)

  const colonIdx = body.indexOf(':')
  if (colonIdx === -1) {
    const pt = parseR1C1Cell(body, ctx.row, ctx.col)
    if (!pt) throw makeError(FORMULA_ERRORS.REF)
    return {
      kind: 'ref',
      areas: [{ sheetIdx, fromRow: pt.row, fromCol: pt.col, toRow: pt.row, toCol: pt.col }]
    }
  }
  const p1 = parseR1C1Cell(body.slice(0, colonIdx), ctx.row, ctx.col)
  const p2 = parseR1C1Cell(body.slice(colonIdx + 1), ctx.row, ctx.col)
  if (!p1 || !p2) throw makeError(FORMULA_ERRORS.REF)
  return {
    kind: 'ref',
    areas: [
      {
        sheetIdx,
        fromRow: Math.min(p1.row, p2.row),
        fromCol: Math.min(p1.col, p2.col),
        toRow: Math.max(p1.row, p2.row),
        toCol: Math.max(p1.col, p2.col)
      }
    ]
  }
}

function fnIndirect(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 2)
  const refScalar = evalScalar(args[0], ctx)
  propagateIfError(refScalar)
  const refText = toStringValue(refScalar).trim()
  if (!refText) throw makeError(FORMULA_ERRORS.REF)

  const a1Scalar = evalScalarOpt(args[1], ctx)
  const isA1 = a1Scalar === undefined || a1Scalar === null ? true : toBoolean(a1Scalar)

  if (!isA1) {
    return parseR1C1Ref(refText, ctx)
  }

  let ast: FormulaNode
  try {
    ast = parseFormula(refText)
  } catch {
    throw makeError(FORMULA_ERRORS.REF)
  }

  const allowedTypes = new Set(['cell', 'colRef', 'rowRef', 'range', 'union', 'intersect', 'name'])
  if (!allowedTypes.has(ast.type)) {
    throw makeError(FORMULA_ERRORS.REF)
  }

  try {
    const evaluated = ctx.evaluateNode(ast)
    if (!isRefValue(evaluated)) throw makeError(FORMULA_ERRORS.REF)
    return evaluated
  } catch (err: unknown) {
    if (err instanceof CycleDetectedError) throw err
    throw makeError(FORMULA_ERRORS.REF)
  }
}

function fnOffset(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 3, 5)
  const refVal = ctx.evaluateNode(args[0]!)
  const area = asSingleArea(refVal)
  if (!area) throw makeError(FORMULA_ERRORS.VALUE)

  const bounds = ctx.resolveAreaBounds(area)
  if (!bounds) throw makeError(FORMULA_ERRORS.REF)

  const rowOffset = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  const colOffset = Math.trunc(toNumber(evalScalar(args[2], ctx)))
  const baseHeight = bounds.toRow - bounds.fromRow + 1
  const baseWidth = bounds.toCol - bounds.fromCol + 1

  const hScalar = evalScalarOpt(args[3], ctx)
  const wScalar = evalScalarOpt(args[4], ctx)
  const height = hScalar !== undefined && hScalar !== null ? Math.trunc(toNumber(hScalar)) : baseHeight
  const width = wScalar !== undefined && wScalar !== null ? Math.trunc(toNumber(wScalar)) : baseWidth

  if (height === 0 || width === 0) throw makeError(FORMULA_ERRORS.REF)

  const startRow = height > 0 ? bounds.fromRow + rowOffset : bounds.fromRow + rowOffset + height + 1
  const endRow = height > 0 ? startRow + height - 1 : bounds.fromRow + rowOffset
  const startCol = width > 0 ? bounds.fromCol + colOffset : bounds.fromCol + colOffset + width + 1
  const endCol = width > 0 ? startCol + width - 1 : bounds.fromCol + colOffset

  if (startRow < 0 || startCol < 0 || endRow > EXCEL_MAX_ROW || endCol > EXCEL_MAX_COL) {
    throw makeError(FORMULA_ERRORS.REF)
  }

  return {
    kind: 'ref',
    areas: [
      {
        sheetIdx: bounds.sheetIdx,
        fromRow: startRow,
        fromCol: startCol,
        toRow: endRow,
        toCol: endCol
      }
    ]
  }
}

function fnAddress(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 5)
  const rowNum = Math.trunc(toNumber(evalScalar(args[0], ctx)))
  const colNum = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  if (rowNum < 1 || rowNum > EXCEL_MAX_ROW + 1 || colNum < 1 || colNum > EXCEL_MAX_COL + 1) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }

  const absScalar = evalScalarOpt(args[2], ctx)
  const absNum = absScalar !== undefined && absScalar !== null ? Math.trunc(toNumber(absScalar)) : 1
  if (absNum < 1 || absNum > 4) throw makeError(FORMULA_ERRORS.VALUE)

  const a1Scalar = evalScalarOpt(args[3], ctx)
  const isA1 = a1Scalar !== undefined && a1Scalar !== null ? toBoolean(a1Scalar) : true

  const sheetScalar = evalScalarOpt(args[4], ctx)
  const sheetText =
    sheetScalar !== undefined && sheetScalar !== null ? toStringValue(sheetScalar) : ''
  const prefix = sheetText.length > 0 ? formatSheetPrefix(sheetText) : ''

  if (isA1) {
    const colLetters = colIndexToLetters(colNum - 1)
    const rowAbs = absNum === 1 || absNum === 2 ? '$' : ''
    const colAbs = absNum === 1 || absNum === 3 ? '$' : ''
    return `${prefix}${colAbs}${colLetters}${rowAbs}${rowNum}`
  }

  const rowPart = absNum === 1 || absNum === 2 ? `R${rowNum}` : `R[${rowNum}]`
  const colPart = absNum === 1 || absNum === 3 ? `C${colNum}` : `C[${colNum}]`
  return `${prefix}${rowPart}${colPart}`
}

function fnXmatch(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 4)
  const lookupVal = evalScalar(args[0], ctx)
  propagateIfError(lookupVal)

  const matrix = evalValueToMatrix(ctx.evaluateNode(args[1]!), ctx)
  const rows = matrix.length
  const cols = matrix[0]?.length ?? 0
  if (rows > 1 && cols > 1) throw makeError(FORMULA_ERRORS.VALUE)
  const items: ScalarValue[] = rows === 1 ? [...matrix[0]!] : matrix.map((r) => r[0] ?? null)

  const mmScalar = evalScalarOpt(args[2], ctx)
  const matchMode = mmScalar !== undefined && mmScalar !== null ? Math.trunc(toNumber(mmScalar)) : 0
  if (matchMode !== 0 && matchMode !== -1 && matchMode !== 1 && matchMode !== 2) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }

  const smScalar = evalScalarOpt(args[3], ctx)
  const searchMode = smScalar !== undefined && smScalar !== null ? Math.trunc(toNumber(smScalar)) : 1
  if (searchMode !== 1 && searchMode !== -1 && searchMode !== 2 && searchMode !== -2) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }

  const allowWildcards = matchMode === 2

  // Binary search modes (2 = ascending, -2 = descending)
  if ((searchMode === 2 || searchMode === -2) && !allowWildcards) {
    const asc = searchMode === 2
    // Compact comparable entries while preserving their original 0-based indices so blanks/errors never discard halves.
    const validIndices: number[] = []
    for (let i = 0; i < items.length; i++) {
      const cell = items[i]!
      if (!isFormulaError(cell) && cell !== null) {
        validIndices.push(i)
      }
    }
    let lo = 0
    let hi = validIndices.length - 1
    let exactIdx = -1
    let bestSmaller = -1
    let bestLarger = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const origIdx = validIndices[mid]!
      const cell = items[origIdx]!
      if (matchesLookupValue(cell, lookupVal, false)) {
        exactIdx = origIdx
        break
      }
      const cmp = compareScalars(cell, lookupVal)
      if (cmp < 0) {
        bestSmaller = origIdx
        if (asc) lo = mid + 1
        else hi = mid - 1
      } else {
        bestLarger = origIdx
        if (asc) hi = mid - 1
        else lo = mid + 1
      }
    }
    if (exactIdx !== -1) return exactIdx + 1
    if (matchMode === -1 && bestSmaller !== -1) return bestSmaller + 1
    if (matchMode === 1 && bestLarger !== -1) return bestLarger + 1
    throw makeError(FORMULA_ERRORS.NA)
  }

  const step = searchMode === -1 ? -1 : 1
  const start = step === 1 ? 0 : items.length - 1
  const end = step === 1 ? items.length : -1

  // Exact or wildcard match first
  for (let i = start; i !== end; i += step) {
    if (matchesLookupValue(items[i]!, lookupVal, allowWildcards)) {
      return i + 1
    }
  }

  if (matchMode === 0 || matchMode === 2) {
    throw makeError(FORMULA_ERRORS.NA)
  }

  // Approximate: -1 = largest item < lookupVal; 1 = smallest item > lookupVal
  let bestIdx = -1
  let bestVal: ScalarValue = null
  for (let i = start; i !== end; i += step) {
    const cell = items[i]!
    if (isFormulaError(cell) || cell === null) continue
    if (typeof cell !== typeof lookupVal) continue
    const cmp = compareScalars(cell, lookupVal)
    if (matchMode === -1 && cmp < 0) {
      if (bestIdx === -1 || compareScalars(cell, bestVal) > 0) {
        bestIdx = i
        bestVal = cell
      }
    } else if (matchMode === 1 && cmp > 0) {
      if (bestIdx === -1 || compareScalars(cell, bestVal) < 0) {
        bestIdx = i
        bestVal = cell
      }
    }
  }
  if (bestIdx !== -1) return bestIdx + 1
  throw makeError(FORMULA_ERRORS.NA)
}

function fnLookup(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 3)
  const lookupVal = evalScalar(args[0], ctx)
  propagateIfError(lookupVal)

  const matrix = evalValueToMatrix(ctx.evaluateNode(args[1]!), ctx)
  const rows = matrix.length
  const cols = matrix[0]?.length ?? 0

  let keys: ScalarValue[]
  let results: ScalarValue[]

  if (args.length === 3 && args[2]!.type !== 'empty') {
    keys = rows === 1 ? [...matrix[0]!] : matrix.map((r) => r[0] ?? null)
    const resMatrix = evalValueToMatrix(ctx.evaluateNode(args[2]!), ctx)
    results =
      resMatrix.length === 1 ? [...resMatrix[0]!] : resMatrix.map((r) => r[0] ?? null)
  } else {
    // Array form: if wider than tall, search first row & return last row; else search first col & return last col.
    if (cols > rows) {
      keys = [...matrix[0]!]
      results = [...matrix[rows - 1]!]
    } else {
      keys = matrix.map((r) => r[0] ?? null)
      results = matrix.map((r) => r[cols - 1] ?? null)
    }
  }

  let matchIdx = -1
  for (let i = 0; i < keys.length; i++) {
    const cell = keys[i]!
    if (isFormulaError(cell) || cell === null) continue
    if (typeof cell !== typeof lookupVal) continue
    const cmp = compareScalars(cell, lookupVal)
    if (cmp <= 0) {
      matchIdx = i
    } else {
      break
    }
  }

  if (matchIdx === -1) throw makeError(FORMULA_ERRORS.NA)
  const result = results[matchIdx] ?? null
  if (isFormulaError(result)) throw result
  return result
}

function fnHyperlink(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 2)
  const link = evalScalar(args[0], ctx)
  propagateIfError(link)
  if (args.length === 2 && args[1]!.type !== 'empty') {
    const friendly = evalScalar(args[1], ctx)
    propagateIfError(friendly)
    return friendly
  }
  return toStringValue(link)
}

// ===========================================================================
// 2. Conditional & Statistical Functions
// ===========================================================================

function evalMinMaxIfs(
  args: readonly FormulaNode[],
  ctx: EvalContext,
  mode: 'min' | 'max'
): EvalValue {
  if (args.length < 3 || (args.length - 1) % 2 !== 0) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }
  const targetMatrix = evalValueToMatrix(ctx.evaluateNode(args[0]!), ctx)
  const rows = targetMatrix.length
  const cols = targetMatrix[0]?.length ?? 0

  const pairs: Array<{ matrix: ScalarValue[][]; matcher: (v: ScalarValue) => boolean }> = []
  for (let i = 1; i < args.length; i += 2) {
    const cMat = evalValueToMatrix(ctx.evaluateNode(args[i]!), ctx)
    if (cMat.length !== rows || (cMat[0]?.length ?? 0) !== cols) {
      throw makeError(FORMULA_ERRORS.VALUE)
    }
    const crit = evalScalar(args[i + 1], ctx)
    pairs.push({ matrix: cMat, matcher: compileCriteria(crit) })
  }

  let best: number | null = null
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let ok = true
      for (const pair of pairs) {
        if (!pair.matcher(pair.matrix[r]![c]!)) {
          ok = false
          break
        }
      }
      if (!ok) continue
      const cell = targetMatrix[r]![c]!
      if (typeof cell === 'number') {
        if (best === null || (mode === 'min' ? cell < best : cell > best)) {
          best = cell
        }
      }
    }
  }
  return best === null ? 0 : best
}

function fnLarge(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 2)
  const nums = extractNumericVector(ctx.evaluateNode(args[0]!), ctx)
  const k = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  if (k < 1 || k > nums.length) throw makeError(FORMULA_ERRORS.NUM)
  nums.sort((a, b) => b - a)
  return nums[k - 1]!
}

function fnSmall(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 2)
  const nums = extractNumericVector(ctx.evaluateNode(args[0]!), ctx)
  const k = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  if (k < 1 || k > nums.length) throw makeError(FORMULA_ERRORS.NUM)
  nums.sort((a, b) => a - b)
  return nums[k - 1]!
}

function evalRank(args: readonly FormulaNode[], ctx: EvalContext, avgTies: boolean): EvalValue {
  requireArgs(args, 2, 3)
  const target = toNumber(evalScalar(args[0], ctx))
  const nums = extractNumericVector(ctx.evaluateNode(args[1]!), ctx)
  const orderScalar = evalScalarOpt(args[2], ctx)
  const ascending = orderScalar !== undefined && orderScalar !== null && toNumber(orderScalar) !== 0

  let ahead = 0
  let ties = 0
  for (const n of nums) {
    if (n === target) ties++
    else if (ascending ? n < target : n > target) ahead++
  }
  if (ties === 0) throw makeError(FORMULA_ERRORS.NA)
  if (!avgTies || ties === 1) return ahead + 1
  return ahead + 1 + (ties - 1) / 2
}

function evalPercentile(
  args: readonly FormulaNode[],
  ctx: EvalContext,
  exclusive: boolean
): EvalValue {
  requireArgs(args, 2, 2)
  const nums = extractNumericVector(ctx.evaluateNode(args[0]!), ctx)
  if (nums.length === 0) throw makeError(FORMULA_ERRORS.NUM)
  const k = toNumber(evalScalar(args[1], ctx))
  nums.sort((a, b) => a - b)
  const n = nums.length

  if (exclusive) {
    if (k <= 0 || k >= 1) throw makeError(FORMULA_ERRORS.NUM)
    const pos = k * (n + 1) - 1
    if (pos < 0 || pos > n - 1) throw makeError(FORMULA_ERRORS.NUM)
    const lo = Math.floor(pos)
    const hi = Math.ceil(pos)
    const frac = pos - lo
    return checkFiniteNumber(nums[lo]! + frac * (nums[hi]! - nums[lo]!))
  }

  if (k < 0 || k > 1) throw makeError(FORMULA_ERRORS.NUM)
  const pos = k * (n - 1)
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  const frac = pos - lo
  return checkFiniteNumber(nums[lo]! + frac * (nums[hi]! - nums[lo]!))
}

function evalQuartile(
  args: readonly FormulaNode[],
  ctx: EvalContext,
  exclusive: boolean
): EvalValue {
  requireArgs(args, 2, 2)
  const nums = extractNumericVector(ctx.evaluateNode(args[0]!), ctx)
  if (nums.length === 0) throw makeError(FORMULA_ERRORS.NUM)
  const quart = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  if (exclusive ? quart < 1 || quart > 3 : quart < 0 || quart > 4) {
    throw makeError(FORMULA_ERRORS.NUM)
  }
  const k = quart / 4
  nums.sort((a, b) => a - b)
  const n = nums.length
  if (exclusive) {
    const pos = k * (n + 1) - 1
    if (pos < 0 || pos > n - 1) throw makeError(FORMULA_ERRORS.NUM)
    const lo = Math.floor(pos)
    const hi = Math.ceil(pos)
    return checkFiniteNumber(nums[lo]! + (pos - lo) * (nums[hi]! - nums[lo]!))
  }
  const pos = k * (n - 1)
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return checkFiniteNumber(nums[lo]! + (pos - lo) * (nums[hi]! - nums[lo]!))
}

function fnMode(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1)
  const counts = new Map<number, number>()
  const order: number[] = []
  for (const arg of args) {
    const val = ctx.evaluateNode(arg)
    if (isOmittedValue(val)) continue
    if (isRefValue(val) || isArrayValue(val)) {
      for (const n of extractNumericVector(val, ctx)) {
        if (!counts.has(n)) order.push(n)
        counts.set(n, (counts.get(n) ?? 0) + 1)
      }
    } else {
      const n = toNumber(val)
      if (!counts.has(n)) order.push(n)
      counts.set(n, (counts.get(n) ?? 0) + 1)
    }
  }
  let bestVal: number | null = null
  let bestCount = 1
  for (const n of order) {
    const c = counts.get(n)!
    if (c > bestCount) {
      bestCount = c
      bestVal = n
    }
  }
  if (bestVal === null) throw makeError(FORMULA_ERRORS.NA)
  return bestVal
}

function extractNumericPairs(
  aNode: FormulaNode,
  bNode: FormulaNode,
  ctx: EvalContext
): { xs: number[]; ys: number[] } {
  const aVec = extractFlatVector(ctx.evaluateNode(aNode), ctx)
  const bVec = extractFlatVector(ctx.evaluateNode(bNode), ctx)
  if (aVec.length !== bVec.length) throw makeError(FORMULA_ERRORS.NA)
  const xs: number[] = []
  const ys: number[] = []
  for (let i = 0; i < aVec.length; i++) {
    const av = aVec[i]!
    const bv = bVec[i]!
    if (isFormulaError(av)) throw av
    if (isFormulaError(bv)) throw bv
    if (typeof av === 'number' && typeof bv === 'number') {
      xs.push(av)
      ys.push(bv)
    }
  }
  return { xs, ys }
}

function fnCorrel(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 2)
  const { xs, ys } = extractNumericPairs(args[0]!, args[1]!, ctx)
  const n = xs.length
  if (n < 2) throw makeError(FORMULA_ERRORS.DIV0)
  const mx = xs.reduce((a, b) => a + b, 0) / n
  const my = ys.reduce((a, b) => a + b, 0) / n
  let sxy = 0
  let sxx = 0
  let syy = 0
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - mx
    const dy = ys[i]! - my
    sxy += dx * dy
    sxx += dx * dx
    syy += dy * dy
  }
  if (sxx === 0 || syy === 0) throw makeError(FORMULA_ERRORS.DIV0)
  return checkFiniteNumber(sxy / Math.sqrt(sxx * syy))
}

function fnSlope(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 2)
  // Excel SLOPE(known_y's, known_x's)
  const { xs: ys, ys: xs } = extractNumericPairs(args[0]!, args[1]!, ctx)
  const n = xs.length
  if (n < 2) throw makeError(FORMULA_ERRORS.DIV0)
  const mx = xs.reduce((a, b) => a + b, 0) / n
  const my = ys.reduce((a, b) => a + b, 0) / n
  let sxy = 0
  let sxx = 0
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - mx
    sxy += dx * (ys[i]! - my)
    sxx += dx * dx
  }
  if (sxx === 0) throw makeError(FORMULA_ERRORS.DIV0)
  return checkFiniteNumber(sxy / sxx)
}

function fnIntercept(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 2)
  // Excel INTERCEPT(known_y's, known_x's)
  const { xs: ys, ys: xs } = extractNumericPairs(args[0]!, args[1]!, ctx)
  const n = xs.length
  if (n < 2) throw makeError(FORMULA_ERRORS.DIV0)
  const mx = xs.reduce((a, b) => a + b, 0) / n
  const my = ys.reduce((a, b) => a + b, 0) / n
  let sxy = 0
  let sxx = 0
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - mx
    sxy += dx * (ys[i]! - my)
    sxx += dx * dx
  }
  if (sxx === 0) throw makeError(FORMULA_ERRORS.DIV0)
  const slope = sxy / sxx
  return checkFiniteNumber(my - slope * mx)
}

const NESTED_SUBTOTAL_RE = /^=\s*(?:_xlfn\.)?subtotal\s*\(/i

function fnSubtotal(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2)
  const fnNum = Math.trunc(toNumber(evalScalar(args[0], ctx)))
  const ignoreManualHidden = fnNum >= 101 && fnNum <= 111
  const code = ignoreManualHidden ? fnNum - 100 : fnNum
  if (code < 1 || code > 11) throw makeError(FORMULA_ERRORS.VALUE)

  const allValues: ScalarValue[] = []
  const numericValues: number[] = []

  const collectArea = (area: RangeArea): void => {
    const bounds = ctx.resolveAreaBounds(area)
    if (!bounds) throw makeError(FORMULA_ERRORS.REF)
    for (let r = bounds.fromRow; r <= bounds.toRow; r++) {
      if (ctx.isRowHidden?.(bounds.sheetIdx, r, ignoreManualHidden)) continue
      for (let c = bounds.fromCol; c <= bounds.toCol; c++) {
        const cellFormula = ctx.getCellFormula?.(bounds.sheetIdx, r, c)
        if (cellFormula && NESTED_SUBTOTAL_RE.test(cellFormula)) continue
        const v = ctx.resolveCell(bounds.sheetIdx, r, c)
        if (isFormulaError(v) && code !== 2 && code !== 3) throw v
        allValues.push(v)
        if (typeof v === 'number') numericValues.push(v)
      }
    }
  }

  for (let i = 1; i < args.length; i++) {
    const val = evalSafely(args[i]!, ctx)
    if (isOmittedValue(val)) continue
    if (isRefValue(val)) {
      for (const area of val.areas) collectArea(area)
    } else if (isArrayValue(val)) {
      for (const row of val.rows) {
        for (const v of row) {
          if (isFormulaError(v) && code !== 2 && code !== 3) throw v
          allValues.push(v)
          if (typeof v === 'number') numericValues.push(v)
        }
      }
    } else {
      if (isFormulaError(val) && code !== 2 && code !== 3) throw val
      allValues.push(val)
      if (typeof val === 'number') numericValues.push(val)
    }
  }

  switch (code) {
    case 1: {
      if (numericValues.length === 0) throw makeError(FORMULA_ERRORS.DIV0)
      return checkFiniteNumber(numericValues.reduce((a, b) => a + b, 0) / numericValues.length)
    }
    case 2:
      return numericValues.length
    case 3:
      return allValues.filter((v) => v !== null).length
    case 4:
      return numericValues.length === 0 ? 0 : Math.max(...numericValues)
    case 5:
      return numericValues.length === 0 ? 0 : Math.min(...numericValues)
    case 6:
      return numericValues.length === 0
        ? 0
        : checkFiniteNumber(numericValues.reduce((a, b) => a * b, 1))
    case 7:
    case 8:
    case 10:
    case 11: {
      const isSample = code === 7 || code === 10
      const minN = isSample ? 2 : 1
      if (numericValues.length < minN) throw makeError(FORMULA_ERRORS.DIV0)
      const mean = numericValues.reduce((a, b) => a + b, 0) / numericValues.length
      const sq = numericValues.reduce((acc, x) => acc + (x - mean) * (x - mean), 0)
      const variance = sq / (isSample ? numericValues.length - 1 : numericValues.length)
      return checkFiniteNumber(code === 7 || code === 8 ? Math.sqrt(variance) : variance)
    }
    case 9:
      return checkFiniteNumber(numericValues.reduce((a, b) => a + b, 0))
    default:
      throw makeError(FORMULA_ERRORS.VALUE)
  }
}

// ===========================================================================
// 3. Modern & Composable Array Functions
// ===========================================================================

function fnLet(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  if (args.length < 3 || args.length % 2 === 0) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }
  if (!ctx.withLexicalBinding) {
    throw makeError(FORMULA_ERRORS.ERROR)
  }

  const bindStep = (pairIdx: number): EvalValue => {
    const nameIdx = pairIdx * 2
    if (nameIdx === args.length - 1) {
      return ctx.evaluateNode(args[nameIdx]!)
    }
    const nameNode = args[nameIdx]!
    if (nameNode.type !== 'name' || nameNode.sheet !== undefined) {
      throw makeError(FORMULA_ERRORS.VALUE)
    }
    const boundVal = ctx.evaluateNode(args[nameIdx + 1]!)
    return ctx.withLexicalBinding!(nameNode.name, boundVal, () => bindStep(pairIdx + 1))
  }

  return bindStep(0)
}

function isTruthyFilterCell(val: ScalarValue): boolean {
  if (isFormulaError(val)) throw val
  if (val === null) return false
  if (typeof val === 'boolean') return val
  if (typeof val === 'number') return val !== 0
  throw makeError(FORMULA_ERRORS.VALUE)
}

function fnFilter(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 3)
  const data = evalValueToMatrix(ctx.evaluateNode(args[0]!), ctx)
  const includeVal = ctx.withArrayMode
    ? ctx.withArrayMode(true, () => ctx.evaluateNode(args[1]!))
    : ctx.evaluateNode(args[1]!)
  const include = evalValueToMatrix(includeVal, ctx)

  const dRows = data.length
  const dCols = data[0]?.length ?? 0
  const iRows = include.length
  const iCols = include[0]?.length ?? 0

  let filtered: ScalarValue[][] = []

  if (iRows === dRows && iCols === 1) {
    for (let r = 0; r < dRows; r++) {
      if (isTruthyFilterCell(include[r]![0]!)) {
        filtered.push([...data[r]!])
      }
    }
  } else if (iCols === dCols && iRows === 1) {
    const keepCols: number[] = []
    for (let c = 0; c < dCols; c++) {
      if (isTruthyFilterCell(include[0]![c]!)) keepCols.push(c)
    }
    if (keepCols.length > 0) {
      filtered = data.map((row) => keepCols.map((c) => row[c] ?? null))
    }
  } else {
    throw makeError(FORMULA_ERRORS.VALUE)
  }

  if (filtered.length === 0) {
    if (args.length === 3 && args[2]!.type !== 'empty') {
      return ctx.evaluateNode(args[2]!)
    }
    throw makeError(FORMULA_ERRORS.CALC)
  }
  return { kind: 'array', rows: filtered }
}

function scalarKey(v: ScalarValue): string {
  if (v === null) return 'null:'
  if (isFormulaError(v)) return `err:${v.code}`
  if (typeof v === 'string') return `str:${v.toLowerCase()}`
  if (typeof v === 'boolean') return `bool:${v ? 1 : 0}`
  return `num:${Object.is(v, -0) ? 0 : v}`
}

function fnUnique(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 3)
  const data = evalValueToMatrix(ctx.evaluateNode(args[0]!), ctx)
  const byColScalar = evalScalarOpt(args[1], ctx)
  const byCol = byColScalar !== undefined && byColScalar !== null ? toBoolean(byColScalar) : false
  const exactOnceScalar = evalScalarOpt(args[2], ctx)
  const exactlyOnce =
    exactOnceScalar !== undefined && exactOnceScalar !== null ? toBoolean(exactOnceScalar) : false

  const rows = data.length
  const cols = data[0]?.length ?? 0

  if (byCol) {
    const keys: string[] = []
    const counts = new Map<string, number>()
    for (let c = 0; c < cols; c++) {
      const k = data.map((r) => scalarKey(r[c] ?? null)).join('\u0001')
      keys.push(k)
      counts.set(k, (counts.get(k) ?? 0) + 1)
    }
    const seen = new Set<string>()
    const keepCols: number[] = []
    for (let c = 0; c < cols; c++) {
      const k = keys[c]!
      if (exactlyOnce) {
        if (counts.get(k) === 1) keepCols.push(c)
      } else if (!seen.has(k)) {
        seen.add(k)
        keepCols.push(c)
      }
    }
    if (keepCols.length === 0) throw makeError(FORMULA_ERRORS.CALC)
    return {
      kind: 'array',
      rows: data.map((r) => keepCols.map((c) => r[c] ?? null))
    }
  }

  const keys = data.map((r) => r.map(scalarKey).join('\u0001'))
  const counts = new Map<string, number>()
  for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1)

  const seen = new Set<string>()
  const out: ScalarValue[][] = []
  for (let r = 0; r < rows; r++) {
    const k = keys[r]!
    if (exactlyOnce) {
      if (counts.get(k) === 1) out.push([...data[r]!])
    } else if (!seen.has(k)) {
      seen.add(k)
      out.push([...data[r]!])
    }
  }
  if (out.length === 0) throw makeError(FORMULA_ERRORS.CALC)
  return { kind: 'array', rows: out }
}

function compareSortCells(a: ScalarValue, b: ScalarValue, dir: number): number {
  const aBlank = a === null || a === ''
  const bBlank = b === null || b === ''
  if (aBlank && bBlank) return 0
  if (aBlank) return 1
  if (bBlank) return -1
  if (isFormulaError(a) && isFormulaError(b)) return 0
  if (isFormulaError(a)) return 1
  if (isFormulaError(b)) return -1
  return compareScalars(a, b) * dir
}

function fnSort(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 4)
  const data = evalValueToMatrix(ctx.evaluateNode(args[0]!), ctx)
  const sortIdxScalar = evalScalarOpt(args[1], ctx)
  const sortIndex =
    sortIdxScalar !== undefined && sortIdxScalar !== null ? Math.trunc(toNumber(sortIdxScalar)) : 1
  const sortOrdScalar = evalScalarOpt(args[2], ctx)
  const sortOrder =
    sortOrdScalar !== undefined && sortOrdScalar !== null ? Math.trunc(toNumber(sortOrdScalar)) : 1
  if (sortOrder !== 1 && sortOrder !== -1) throw makeError(FORMULA_ERRORS.VALUE)
  const byColScalar = evalScalarOpt(args[3], ctx)
  const byCol = byColScalar !== undefined && byColScalar !== null ? toBoolean(byColScalar) : false

  const rows = data.length
  const cols = data[0]?.length ?? 0

  if (byCol) {
    if (sortIndex < 1 || sortIndex > rows) throw makeError(FORMULA_ERRORS.VALUE)
    const keyRow = data[sortIndex - 1]!
    const indices = Array.from({ length: cols }, (_, c) => c)
    indices.sort((a, b) => compareSortCells(keyRow[a] ?? null, keyRow[b] ?? null, sortOrder))
    return {
      kind: 'array',
      rows: data.map((r) => indices.map((c) => r[c] ?? null))
    }
  }

  if (sortIndex < 1 || sortIndex > cols) throw makeError(FORMULA_ERRORS.VALUE)
  const keyCol = sortIndex - 1
  const sorted = data.map((r) => [...r])
  sorted.sort((a, b) => compareSortCells(a[keyCol] ?? null, b[keyCol] ?? null, sortOrder))
  return { kind: 'array', rows: sorted }
}

function fnSortBy(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  if (args.length < 2) throw makeError(FORMULA_ERRORS.VALUE)
  const data = evalValueToMatrix(ctx.evaluateNode(args[0]!), ctx)
  const rows = data.length
  const cols = data[0]?.length ?? 0

  const sortSpecs: Array<{ keys: ScalarValue[]; order: number; byCol: boolean }> = []
  let i = 1
  while (i < args.length) {
    const byMat = evalValueToMatrix(ctx.evaluateNode(args[i]!), ctx)
    const bRows = byMat.length
    const bCols = byMat[0]?.length ?? 0
    let keys: ScalarValue[]
    let byCol: boolean
    if (bRows === rows && bCols === 1) {
      keys = byMat.map((r) => r[0] ?? null)
      byCol = false
    } else if (bCols === cols && bRows === 1) {
      keys = [...byMat[0]!]
      byCol = true
    } else {
      throw makeError(FORMULA_ERRORS.VALUE)
    }
    let order = 1
    if (i + 1 < args.length) {
      const ordScalar = evalScalarOpt(args[i + 1], ctx)
      if (ordScalar !== undefined && ordScalar !== null) {
        order = Math.trunc(toNumber(ordScalar))
        if (order !== 1 && order !== -1) throw makeError(FORMULA_ERRORS.VALUE)
      }
    }
    sortSpecs.push({ keys, order, byCol })
    i += 2
  }

  const byColMode = sortSpecs[0]!.byCol
  if (sortSpecs.some((s) => s.byCol !== byColMode)) throw makeError(FORMULA_ERRORS.VALUE)

  const count = byColMode ? cols : rows
  const indices = Array.from({ length: count }, (_, idx) => idx)
  indices.sort((a, b) => {
    for (const spec of sortSpecs) {
      const cmp = compareSortCells(spec.keys[a] ?? null, spec.keys[b] ?? null, spec.order)
      if (cmp !== 0) return cmp
    }
    return a - b
  })

  if (byColMode) {
    return { kind: 'array', rows: data.map((r) => indices.map((c) => r[c] ?? null)) }
  }
  return { kind: 'array', rows: indices.map((r) => [...data[r]!]) }
}

function fnSequence(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 4)
  const rows = Math.trunc(toNumber(evalScalar(args[0], ctx)))
  const colsScalar = evalScalarOpt(args[1], ctx)
  const cols = colsScalar !== undefined && colsScalar !== null ? Math.trunc(toNumber(colsScalar)) : 1
  const startScalar = evalScalarOpt(args[2], ctx)
  const start = startScalar !== undefined && startScalar !== null ? toNumber(startScalar) : 1
  const stepScalar = evalScalarOpt(args[3], ctx)
  const step = stepScalar !== undefined && stepScalar !== null ? toNumber(stepScalar) : 1

  if (rows < 1 || cols < 1 || rows * cols > ctx.maxRangeCells) {
    throw makeError(FORMULA_ERRORS.NUM)
  }

  const out: ScalarValue[][] = []
  let current = start
  for (let r = 0; r < rows; r++) {
    const rowArr: ScalarValue[] = []
    for (let c = 0; c < cols; c++) {
      rowArr.push(checkFiniteNumber(current))
      current += step
    }
    out.push(rowArr)
  }
  return { kind: 'array', rows: out }
}

function fnTranspose(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 1)
  const data = evalValueToMatrix(ctx.evaluateNode(args[0]!), ctx)
  const rows = data.length
  const cols = data[0]?.length ?? 0
  const out: ScalarValue[][] = []
  for (let c = 0; c < cols; c++) {
    const rowArr: ScalarValue[] = []
    for (let r = 0; r < rows; r++) {
      rowArr.push(data[r]?.[c] ?? null)
    }
    out.push(rowArr)
  }
  return { kind: 'array', rows: out }
}

// ===========================================================================
// 4. Text & Information Functions
// ===========================================================================

function evalTextBeforeAfter(
  args: readonly FormulaNode[],
  ctx: EvalContext,
  mode: 'before' | 'after'
): EvalValue {
  requireArgs(args, 2, 6)
  const textScalar = evalScalar(args[0], ctx)
  propagateIfError(textScalar)
  const text = toStringValue(textScalar)

  const delimScalar = evalScalar(args[1], ctx)
  propagateIfError(delimScalar)
  const delim = toStringValue(delimScalar)

  const instScalar = evalScalarOpt(args[2], ctx)
  const instanceNum =
    instScalar !== undefined && instScalar !== null ? Math.trunc(toNumber(instScalar)) : 1
  if (instanceNum === 0) throw makeError(FORMULA_ERRORS.VALUE)

  const mmScalar = evalScalarOpt(args[3], ctx)
  const caseInsensitive =
    mmScalar !== undefined && mmScalar !== null && Math.trunc(toNumber(mmScalar)) === 1

  const meScalar = evalScalarOpt(args[4], ctx)
  const matchEnd = meScalar !== undefined && meScalar !== null && Math.trunc(toNumber(meScalar)) === 1

  const ifNotFound = args.length >= 6 && args[5]!.type !== 'empty' ? args[5] : undefined

  if (delim.length === 0) {
    if (mode === 'before') return instanceNum > 0 ? '' : text
    return instanceNum > 0 ? text : ''
  }

  const hay = caseInsensitive ? text.toLowerCase() : text
  const needle = caseInsensitive ? delim.toLowerCase() : delim

  const positions: number[] = []
  let pos = 0
  while (pos <= hay.length - needle.length) {
    const hit = hay.indexOf(needle, pos)
    if (hit === -1) break
    positions.push(hit)
    pos = hit + needle.length
  }

  const targetIdx = instanceNum > 0 ? instanceNum - 1 : positions.length + instanceNum
  if (targetIdx < 0 || targetIdx >= positions.length) {
    if (matchEnd && Math.abs(instanceNum) === positions.length + 1) {
      if (mode === 'before') return instanceNum > 0 ? text : ''
      return instanceNum > 0 ? '' : text
    }
    if (ifNotFound) return evalScalar(ifNotFound, ctx)
    throw makeError(FORMULA_ERRORS.NA)
  }

  const matchPos = positions[targetIdx]!
  return mode === 'before' ? text.slice(0, matchPos) : text.slice(matchPos + delim.length)
}

function splitWithDelim(text: string, delim: string, caseInsensitive: boolean): string[] {
  if (!delim) return [text]
  const hay = caseInsensitive ? text.toLowerCase() : text
  const needle = caseInsensitive ? delim.toLowerCase() : delim
  const parts: string[] = []
  let start = 0
  while (start <= text.length) {
    const hit = hay.indexOf(needle, start)
    if (hit === -1) {
      parts.push(text.slice(start))
      break
    }
    parts.push(text.slice(start, hit))
    start = hit + needle.length
  }
  return parts
}

function fnTextSplit(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 6)
  const textScalar = evalScalar(args[0], ctx)
  propagateIfError(textScalar)
  const text = toStringValue(textScalar)

  const colDelimScalar = evalScalarOpt(args[1], ctx)
  const colDelim =
    colDelimScalar !== undefined && colDelimScalar !== null ? toStringValue(colDelimScalar) : ''
  const rowDelimScalar = evalScalarOpt(args[2], ctx)
  const rowDelim =
    rowDelimScalar !== undefined && rowDelimScalar !== null ? toStringValue(rowDelimScalar) : ''
  const ignoreEmptyScalar = evalScalarOpt(args[3], ctx)
  const ignoreEmpty =
    ignoreEmptyScalar !== undefined && ignoreEmptyScalar !== null
      ? toBoolean(ignoreEmptyScalar)
      : false
  const mmScalar = evalScalarOpt(args[4], ctx)
  const caseInsensitive =
    mmScalar !== undefined && mmScalar !== null && Math.trunc(toNumber(mmScalar)) === 1
  const padVal: ScalarValue =
    args.length >= 6 && args[5]!.type !== 'empty'
      ? evalScalar(args[5], ctx)
      : makeError(FORMULA_ERRORS.NA)

  let rawRows = rowDelim ? splitWithDelim(text, rowDelim, caseInsensitive) : [text]
  if (ignoreEmpty && rowDelim) rawRows = rawRows.filter((r) => r.length > 0)

  const splitRows: ScalarValue[][] = rawRows.map((rowStr) => {
    let cols = colDelim ? splitWithDelim(rowStr, colDelim, caseInsensitive) : [rowStr]
    if (ignoreEmpty && colDelim) cols = cols.filter((c) => c.length > 0)
    return cols
  })

  const maxCols = splitRows.reduce((m, r) => Math.max(m, r.length), 0)
  if (splitRows.length === 0 || maxCols === 0) throw makeError(FORMULA_ERRORS.VALUE)
  for (const r of splitRows) {
    while (r.length < maxCols) r.push(padVal)
  }
  return { kind: 'array', rows: splitRows }
}

function fnValueToText(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 2)
  const val = evalScalar(args[0], ctx)
  const fmtScalar = evalScalarOpt(args[1], ctx)
  const strict = fmtScalar !== undefined && fmtScalar !== null && Math.trunc(toNumber(fmtScalar)) === 1
  if (isFormulaError(val)) return val.code
  if (val === null) return ''
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE'
  if (typeof val === 'number') return formatGeneralNumber(val)
  return strict ? `"${val.replaceAll('"', '""')}"` : val
}

function fnFormulaText(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 1)
  const refVal = ctx.evaluateNode(args[0]!)
  const area = asSingleArea(refVal)
  if (!area) throw makeError(FORMULA_ERRORS.NA)
  const bounds = ctx.resolveAreaBounds(area)
  if (!bounds) throw makeError(FORMULA_ERRORS.NA)
  const f = ctx.getCellFormula?.(bounds.sheetIdx, bounds.fromRow, bounds.fromCol)
  if (!f) throw makeError(FORMULA_ERRORS.NA)
  return f
}

function fnIsFormula(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 1)
  const refVal = evalSafely(args[0]!, ctx)
  const area = asSingleArea(refVal)
  if (!area) throw makeError(FORMULA_ERRORS.VALUE)
  const bounds = ctx.resolveAreaBounds(area)
  if (!bounds) return false
  return ctx.getCellFormula?.(bounds.sheetIdx, bounds.fromRow, bounds.fromCol) !== undefined
}

function fnIsRef(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 1)
  const val = evalSafely(args[0]!, ctx)
  return isRefValue(val)
}

// ===========================================================================
// 5. Math & Trig Functions
// ===========================================================================

function fnMround(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 2)
  const num = toNumber(evalScalar(args[0], ctx))
  const mult = toNumber(evalScalar(args[1], ctx))
  if (mult === 0) return 0
  if ((num > 0 && mult < 0) || (num < 0 && mult > 0)) {
    throw makeError(FORMULA_ERRORS.NUM)
  }
  const absMult = Math.abs(mult)
  const rounded = Math.round(Math.abs(num) / absMult) * absMult
  return checkFiniteNumber(num < 0 ? -rounded : rounded)
}

function fnQuotient(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 2)
  const num = toNumber(evalScalar(args[0], ctx))
  const den = toNumber(evalScalar(args[1], ctx))
  if (den === 0) throw makeError(FORMULA_ERRORS.DIV0)
  return Math.trunc(num / den)
}

function fnFact(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 1)
  const n = Math.trunc(toNumber(evalScalar(args[0], ctx)))
  if (n < 0 || n > 170) throw makeError(FORMULA_ERRORS.NUM)
  let res = 1
  for (let i = 2; i <= n; i++) res *= i
  return checkFiniteNumber(res)
}

function fnCombin(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 2)
  const n = Math.trunc(toNumber(evalScalar(args[0], ctx)))
  const k = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  if (n < 0 || k < 0 || k > n) throw makeError(FORMULA_ERRORS.NUM)
  const kk = Math.min(k, n - k)
  let res = 1
  for (let i = 1; i <= kk; i++) {
    res = (res * (n - kk + i)) / i
  }
  return checkFiniteNumber(Math.round(res))
}

function fnPermut(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 2)
  const n = Math.trunc(toNumber(evalScalar(args[0], ctx)))
  const k = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  if (n < 0 || k < 0 || k > n) throw makeError(FORMULA_ERRORS.NUM)
  let res = 1
  for (let i = 0; i < k; i++) res *= n - i
  return checkFiniteNumber(res)
}

function fnRand(args: readonly FormulaNode[]): EvalValue {
  requireArgs(args, 0, 0)
  return Math.random()
}

function fnRandBetween(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 2)
  const bottom = Math.ceil(toNumber(evalScalar(args[0], ctx)))
  const top = Math.floor(toNumber(evalScalar(args[1], ctx)))
  if (bottom > top) throw makeError(FORMULA_ERRORS.NUM)
  return Math.floor(Math.random() * (top - bottom + 1)) + bottom
}

function fnSin(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 1)
  return checkFiniteNumber(Math.sin(toNumber(evalScalar(args[0], ctx))))
}

function fnCos(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 1)
  return checkFiniteNumber(Math.cos(toNumber(evalScalar(args[0], ctx))))
}

function fnTan(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 1)
  return checkFiniteNumber(Math.tan(toNumber(evalScalar(args[0], ctx))))
}

function fnAsin(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 1)
  const x = toNumber(evalScalar(args[0], ctx))
  if (x < -1 || x > 1) throw makeError(FORMULA_ERRORS.NUM)
  return checkFiniteNumber(Math.asin(x))
}

function fnAcos(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 1)
  const x = toNumber(evalScalar(args[0], ctx))
  if (x < -1 || x > 1) throw makeError(FORMULA_ERRORS.NUM)
  return checkFiniteNumber(Math.acos(x))
}

function fnAtan(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 1)
  return checkFiniteNumber(Math.atan(toNumber(evalScalar(args[0], ctx))))
}

function fnAtan2(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 2)
  // Excel ATAN2(x_num, y_num) has reversed argument order from JS Math.atan2(y, x).
  const x = toNumber(evalScalar(args[0], ctx))
  const y = toNumber(evalScalar(args[1], ctx))
  if (x === 0 && y === 0) throw makeError(FORMULA_ERRORS.DIV0)
  return checkFiniteNumber(Math.atan2(y, x))
}

function fnRadians(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 1)
  return checkFiniteNumber((toNumber(evalScalar(args[0], ctx)) * Math.PI) / 180)
}

function fnDegrees(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 1)
  return checkFiniteNumber((toNumber(evalScalar(args[0], ctx)) * 180) / Math.PI)
}

// ===========================================================================
// 6. Date & Time Functions
// ===========================================================================

function fnDays(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 2)
  const endDate = Math.floor(toDateSerial(evalScalar(args[0], ctx)))
  const startDate = Math.floor(toDateSerial(evalScalar(args[1], ctx)))
  return endDate - startDate
}

function dayOfWeekFromSerial(serial: number): number {
  const parts = excelSerialToDateParts(Math.floor(serial))
  if (!parts) throw makeError(FORMULA_ERRORS.NUM)
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay() // 0=Sun..6=Sat
}

function fnWorkday(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 3)
  let current = Math.floor(toDateSerial(evalScalar(args[0], ctx)))
  const days = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  const holidays = new Set<number>()
  if (args.length === 3 && args[2]!.type !== 'empty') {
    for (const v of extractFlatVector(ctx.evaluateNode(args[2]!), ctx)) {
      if (v === null || v === '') continue
      holidays.add(Math.floor(toDateSerial(v)))
    }
  }
  if (days === 0) return current
  const step = days > 0 ? 1 : -1
  let remaining = Math.abs(days)
  while (remaining > 0) {
    current += step
    const dow = dayOfWeekFromSerial(current)
    if (dow !== 0 && dow !== 6 && !holidays.has(current)) {
      remaining--
    }
  }
  return current
}

function computeIsoWeekNum(serial: number): number {
  const parts = getDatePartsFromSerial(serial)
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day))
  const dayNum = date.getUTCDay() || 7
  date.setUTCDate(date.getUTCDate() + 4 - dayNum)
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1))
  return Math.ceil(((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
}

function fnIsoWeekNum(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 1)
  return computeIsoWeekNum(toDateSerial(evalScalar(args[0], ctx)))
}

function fnWeekNum(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 2)
  const serial = Math.floor(toDateSerial(evalScalar(args[0], ctx)))
  const rtScalar = evalScalarOpt(args[1], ctx)
  const returnType = rtScalar !== undefined && rtScalar !== null ? Math.trunc(toNumber(rtScalar)) : 1
  if (returnType === 21) return computeIsoWeekNum(serial)

  // Map Excel return_type -> week start day (0=Sun..6=Sat)
  const weekStartMap: Record<number, number> = {
    1: 0,
    2: 1,
    11: 1,
    12: 2,
    13: 3,
    14: 4,
    15: 5,
    16: 6,
    17: 0
  }
  const weekStart = weekStartMap[returnType]
  if (weekStart === undefined) throw makeError(FORMULA_ERRORS.NUM)

  const parts = getDatePartsFromSerial(serial)
  const jan1Serial = datePartsToExcelSerial(parts.year, 1, 1)
  if (jan1Serial === null) throw makeError(FORMULA_ERRORS.NUM)
  const jan1Dow = dayOfWeekFromSerial(jan1Serial)
  const offset = (jan1Dow - weekStart + 7) % 7
  const dayOfYear = serial - jan1Serial
  return Math.floor((dayOfYear + offset) / 7) + 1
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

function fnYearFrac(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 3)
  let s1 = Math.floor(toDateSerial(evalScalar(args[0], ctx)))
  let s2 = Math.floor(toDateSerial(evalScalar(args[1], ctx)))
  const basisScalar = evalScalarOpt(args[2], ctx)
  const basis = basisScalar !== undefined && basisScalar !== null ? Math.trunc(toNumber(basisScalar)) : 0
  if (basis < 0 || basis > 4) throw makeError(FORMULA_ERRORS.NUM)

  if (s1 > s2) {
    const tmp = s1
    s1 = s2
    s2 = tmp
  }
  if (s1 === s2) return 0

  const p1 = getDatePartsFromSerial(s1)
  const p2 = getDatePartsFromSerial(s2)

  if (basis === 0) {
    // US (NASD) 30/360
    let d1 = p1.day
    let d2 = p2.day
    if (d1 === 31) d1 = 30
    if (d2 === 31 && d1 >= 30) d2 = 30
    const days360 = (p2.year - p1.year) * 360 + (p2.month - p1.month) * 30 + (d2 - d1)
    return checkFiniteNumber(days360 / 360)
  }
  if (basis === 4) {
    // European 30/360
    const d1 = Math.min(p1.day, 30)
    const d2 = Math.min(p2.day, 30)
    const days360 = (p2.year - p1.year) * 360 + (p2.month - p1.month) * 30 + (d2 - d1)
    return checkFiniteNumber(days360 / 360)
  }
  const actualDays = s2 - s1
  if (basis === 2) return checkFiniteNumber(actualDays / 360)
  if (basis === 3) return checkFiniteNumber(actualDays / 365)

  // basis === 1: Actual/Actual (Excel standard leap-year rule)
  const withinOneYear =
    p1.year === p2.year ||
    (p2.year === p1.year + 1 &&
      (p2.month < p1.month || (p2.month === p1.month && p2.day <= p1.day)))
  if (withinOneYear) {
    let denom = 365
    if (isLeapYear(p1.year)) {
      const feb29 = datePartsToExcelSerial(p1.year, 2, 29)
      if (feb29 !== null && feb29 >= s1 && feb29 <= s2) denom = 366
    }
    if (denom === 365 && p2.year !== p1.year && isLeapYear(p2.year)) {
      const feb29 = datePartsToExcelSerial(p2.year, 2, 29)
      if (feb29 !== null && feb29 >= s1 && feb29 <= s2) denom = 366
    }
    return checkFiniteNumber(actualDays / denom)
  }
  let totalYearDays = 0
  const yearCount = p2.year - p1.year + 1
  for (let y = p1.year; y <= p2.year; y++) {
    totalYearDays += isLeapYear(y) ? 366 : 365
  }
  return checkFiniteNumber(actualDays / (totalYearDays / yearCount))
}

function fnDateValue(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 1)
  const val = evalScalar(args[0], ctx)
  propagateIfError(val)
  if (typeof val !== 'string') throw makeError(FORMULA_ERRORS.VALUE)
  return Math.floor(toDateSerial(val))
}

const TIME_24_RE = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/
const TIME_12_RE = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*(AM|PM)$/i

function fnTimeValue(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 1, 1)
  const val = evalScalar(args[0], ctx)
  propagateIfError(val)
  if (typeof val !== 'string') throw makeError(FORMULA_ERRORS.VALUE)
  const s = val.trim()

  const m12 = TIME_12_RE.exec(s)
  if (m12) {
    let h = Number(m12[1])
    const min = Number(m12[2])
    const sec = m12[3] !== undefined ? Number(m12[3]) : 0
    const ampm = m12[5]!.toUpperCase()
    if (h < 1 || h > 12 || min > 59 || sec > 59) throw makeError(FORMULA_ERRORS.VALUE)
    if (ampm === 'AM' && h === 12) h = 0
    else if (ampm === 'PM' && h !== 12) h += 12
    return checkFiniteNumber((h * 3600 + min * 60 + sec) / 86400)
  }

  const m24 = TIME_24_RE.exec(s)
  if (m24) {
    const h = Number(m24[1])
    const min = Number(m24[2])
    const sec = m24[3] !== undefined ? Number(m24[3]) : 0
    if (min > 59 || sec > 59) throw makeError(FORMULA_ERRORS.VALUE)
    return checkFiniteNumber(((h * 3600 + min * 60 + sec) / 86400) % 1)
  }

  // Also accept ISO datetime string and take fractional day
  const serial = toDateSerial(s)
  return checkFiniteNumber(serial - Math.floor(serial))
}

// ===========================================================================
// 7. Financial Functions
// ===========================================================================

function extractCashFlowsAndDates(
  valNode: FormulaNode,
  dateNode: FormulaNode,
  ctx: EvalContext
): { values: number[]; dates: number[] } {
  const rawVals = extractFlatVector(ctx.evaluateNode(valNode), ctx)
  const rawDates = extractFlatVector(ctx.evaluateNode(dateNode), ctx)
  if (rawVals.length !== rawDates.length || rawVals.length === 0) {
    throw makeError(FORMULA_ERRORS.NUM)
  }
  const values: number[] = []
  const dates: number[] = []
  for (let i = 0; i < rawVals.length; i++) {
    const v = rawVals[i]!
    const d = rawDates[i]!
    if (isFormulaError(v)) throw v
    if (isFormulaError(d)) throw d
    if (typeof v !== 'number') throw makeError(FORMULA_ERRORS.VALUE)
    values.push(v)
    dates.push(Math.floor(toDateSerial(d)))
  }
  const d0 = dates[0]!
  for (const d of dates) {
    if (d < d0) throw makeError(FORMULA_ERRORS.NUM)
  }
  return { values, dates }
}

function computeXnpv(rate: number, values: readonly number[], dates: readonly number[]): number {
  const d0 = dates[0]!
  let sum = 0
  for (let i = 0; i < values.length; i++) {
    sum += values[i]! / Math.pow(1 + rate, (dates[i]! - d0) / 365)
  }
  return sum
}

function fnXnpv(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 3, 3)
  const rate = toNumber(evalScalar(args[0], ctx))
  if (rate <= -1) throw makeError(FORMULA_ERRORS.NUM)
  const { values, dates } = extractCashFlowsAndDates(args[1]!, args[2]!, ctx)
  return checkFiniteNumber(computeXnpv(rate, values, dates))
}

function fnXirr(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 3)
  const { values, dates } = extractCashFlowsAndDates(args[0]!, args[1]!, ctx)
  const guessScalar = evalScalarOpt(args[2], ctx)
  let r = guessScalar !== undefined && guessScalar !== null ? toNumber(guessScalar) : 0.1

  const hasPos = values.some((v) => v > 0)
  const hasNeg = values.some((v) => v < 0)
  if (!hasPos || !hasNeg) throw makeError(FORMULA_ERRORS.NUM)

  const d0 = dates[0]!
  for (let iter = 0; iter < 100; iter++) {
    if (r <= -0.999999) break
    let f = 0
    let df = 0
    for (let i = 0; i < values.length; i++) {
      const exp = (dates[i]! - d0) / 365
      const denom = Math.pow(1 + r, exp)
      f += values[i]! / denom
      if (exp !== 0) {
        df -= (exp * values[i]!) / (denom * (1 + r))
      }
    }
    if (Math.abs(f) < 1e-10) return checkFiniteNumber(r)
    if (df === 0 || !Number.isFinite(df)) break
    const next = r - f / df
    if (!Number.isFinite(next) || next <= -0.999999) break
    if (Math.abs(next - r) < 1e-12) return checkFiniteNumber(next)
    r = next
  }

  // Bisection fallback
  const grid = [-0.99, -0.9, -0.5, -0.2, 0, 0.1, 0.25, 0.5, 1, 2, 5, 10]
  for (let g = 0; g < grid.length - 1; g++) {
    let lo = grid[g]!
    let hi = grid[g + 1]!
    let fLo = computeXnpv(lo, values, dates)
    const fHi = computeXnpv(hi, values, dates)
    if (Math.abs(fLo) < 1e-10) return checkFiniteNumber(lo)
    if (Math.abs(fHi) < 1e-10) return checkFiniteNumber(hi)
    if (fLo * fHi < 0) {
      for (let iter = 0; iter < 100; iter++) {
        const mid = (lo + hi) / 2
        const fMid = computeXnpv(mid, values, dates)
        if (Math.abs(fMid) < 1e-10 || Math.abs(hi - lo) < 1e-12) {
          return checkFiniteNumber(mid)
        }
        if (fLo * fMid < 0) hi = mid
        else {
          lo = mid
          fLo = fMid
        }
      }
      return checkFiniteNumber((lo + hi) / 2)
    }
  }
  throw makeError(FORMULA_ERRORS.NUM)
}

function calcPmt(rate: number, nper: number, pv: number, fv: number, type: number): number {
  if (rate === 0) return -(pv + fv) / nper
  const pvif = Math.pow(1 + rate, nper)
  return (-rate * (pv * pvif + fv)) / ((1 + rate * type) * (pvif - 1))
}

function fnNper(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 3, 5)
  const rate = toNumber(evalScalar(args[0], ctx))
  const pmt = toNumber(evalScalar(args[1], ctx))
  const pv = toNumber(evalScalar(args[2], ctx))
  const fvScalar = evalScalarOpt(args[3], ctx)
  const fv = fvScalar !== undefined && fvScalar !== null ? toNumber(fvScalar) : 0
  const typeScalar = evalScalarOpt(args[4], ctx)
  const type = typeScalar !== undefined && typeScalar !== null && toNumber(typeScalar) !== 0 ? 1 : 0

  if (rate === 0) {
    if (pmt === 0) throw makeError(FORMULA_ERRORS.DIV0)
    return checkFiniteNumber(-(pv + fv) / pmt)
  }
  const num = pmt * (1 + rate * type) - fv * rate
  const den = pv * rate + pmt * (1 + rate * type)
  if (den === 0 || num / den <= 0) throw makeError(FORMULA_ERRORS.NUM)
  return checkFiniteNumber(Math.log(num / den) / Math.log(1 + rate))
}

function fnRate(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 3, 6)
  const nper = toNumber(evalScalar(args[0], ctx))
  const pmt = toNumber(evalScalar(args[1], ctx))
  const pv = toNumber(evalScalar(args[2], ctx))
  const fvScalar = evalScalarOpt(args[3], ctx)
  const fv = fvScalar !== undefined && fvScalar !== null ? toNumber(fvScalar) : 0
  const typeScalar = evalScalarOpt(args[4], ctx)
  const type = typeScalar !== undefined && typeScalar !== null && toNumber(typeScalar) !== 0 ? 1 : 0
  const guessScalar = evalScalarOpt(args[5], ctx)
  let r = guessScalar !== undefined && guessScalar !== null ? toNumber(guessScalar) : 0.1

  if (nper <= 0) throw makeError(FORMULA_ERRORS.NUM)

  const evalF = (x: number): number => {
    if (Math.abs(x) < 1e-12) return pv + pmt * nper + fv
    const y = Math.pow(1 + x, nper)
    return pv * y + pmt * (1 + x * type) * ((y - 1) / x) + fv
  }

  for (let iter = 0; iter < 100; iter++) {
    const f = evalF(r)
    if (Math.abs(f) < 1e-10) return checkFiniteNumber(r)
    const h = 1e-7
    const df = (evalF(r + h) - evalF(r - h)) / (2 * h)
    if (df === 0 || !Number.isFinite(df)) break
    const next = r - f / df
    if (!Number.isFinite(next) || next <= -1) break
    if (Math.abs(next - r) < 1e-12) return checkFiniteNumber(next)
    r = next
  }
  throw makeError(FORMULA_ERRORS.NUM)
}

function calcIpmt(
  rate: number,
  per: number,
  nper: number,
  pv: number,
  fv: number,
  type: number
): number {
  if (per < 1 || per > nper) throw makeError(FORMULA_ERRORS.NUM)
  if (type === 1 && per === 1) return 0
  const pmt = calcPmt(rate, nper, pv, fv, type)
  if (rate === 0) return 0
  const k = per - 1
  const f = Math.pow(1 + rate, k)
  const balance = pv * f + pmt * (1 + rate * type) * ((f - 1) / rate)
  const interest = -balance * rate
  return type === 1 ? interest / (1 + rate) : interest
}

function fnIpmt(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 4, 6)
  const rate = toNumber(evalScalar(args[0], ctx))
  const per = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  const nper = toNumber(evalScalar(args[2], ctx))
  const pv = toNumber(evalScalar(args[3], ctx))
  const fvScalar = evalScalarOpt(args[4], ctx)
  const fv = fvScalar !== undefined && fvScalar !== null ? toNumber(fvScalar) : 0
  const typeScalar = evalScalarOpt(args[5], ctx)
  const type = typeScalar !== undefined && typeScalar !== null && toNumber(typeScalar) !== 0 ? 1 : 0
  return checkFiniteNumber(calcIpmt(rate, per, nper, pv, fv, type))
}

function fnPpmt(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 4, 6)
  const rate = toNumber(evalScalar(args[0], ctx))
  const per = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  const nper = toNumber(evalScalar(args[2], ctx))
  const pv = toNumber(evalScalar(args[3], ctx))
  const fvScalar = evalScalarOpt(args[4], ctx)
  const fv = fvScalar !== undefined && fvScalar !== null ? toNumber(fvScalar) : 0
  const typeScalar = evalScalarOpt(args[5], ctx)
  const type = typeScalar !== undefined && typeScalar !== null && toNumber(typeScalar) !== 0 ? 1 : 0
  const pmt = calcPmt(rate, nper, pv, fv, type)
  const ipmt = calcIpmt(rate, per, nper, pv, fv, type)
  return checkFiniteNumber(pmt - ipmt)
}

function fnEffect(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 2)
  const nom = toNumber(evalScalar(args[0], ctx))
  const npery = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  if (nom <= 0 || npery < 1) throw makeError(FORMULA_ERRORS.NUM)
  return checkFiniteNumber(Math.pow(1 + nom / npery, npery) - 1)
}

function fnNominal(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgs(args, 2, 2)
  const eff = toNumber(evalScalar(args[0], ctx))
  const npery = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  if (eff <= 0 || npery < 1) throw makeError(FORMULA_ERRORS.NUM)
  return checkFiniteNumber(npery * (Math.pow(1 + eff, 1 / npery) - 1))
}

export const EXTRA_FORMULA_FUNCTIONS: Readonly<Record<string, ExtendedFunctionHandler>> = {
  // Dynamic & Reference
  INDIRECT: fnIndirect,
  OFFSET: fnOffset,
  ADDRESS: fnAddress,
  XMATCH: fnXmatch,
  LOOKUP: fnLookup,
  HYPERLINK: fnHyperlink,

  // Conditional & Statistical
  MINIFS: (args, ctx) => evalMinMaxIfs(args, ctx, 'min'),
  MAXIFS: (args, ctx) => evalMinMaxIfs(args, ctx, 'max'),
  LARGE: fnLarge,
  SMALL: fnSmall,
  RANK: (args, ctx) => evalRank(args, ctx, false),
  'RANK.EQ': (args, ctx) => evalRank(args, ctx, false),
  'RANK.AVG': (args, ctx) => evalRank(args, ctx, true),
  PERCENTILE: (args, ctx) => evalPercentile(args, ctx, false),
  'PERCENTILE.INC': (args, ctx) => evalPercentile(args, ctx, false),
  'PERCENTILE.EXC': (args, ctx) => evalPercentile(args, ctx, true),
  QUARTILE: (args, ctx) => evalQuartile(args, ctx, false),
  'QUARTILE.INC': (args, ctx) => evalQuartile(args, ctx, false),
  'QUARTILE.EXC': (args, ctx) => evalQuartile(args, ctx, true),
  MODE: fnMode,
  'MODE.SNGL': fnMode,
  CORREL: fnCorrel,
  SLOPE: fnSlope,
  INTERCEPT: fnIntercept,
  SUBTOTAL: fnSubtotal,

  // Modern & Composable Array
  LET: fnLet,
  FILTER: fnFilter,
  UNIQUE: fnUnique,
  SORT: fnSort,
  SORTBY: fnSortBy,
  SEQUENCE: fnSequence,
  TRANSPOSE: fnTranspose,

  // Text & Information
  TEXTBEFORE: (args, ctx) => evalTextBeforeAfter(args, ctx, 'before'),
  TEXTAFTER: (args, ctx) => evalTextBeforeAfter(args, ctx, 'after'),
  TEXTSPLIT: fnTextSplit,
  VALUETOTEXT: fnValueToText,
  FORMULATEXT: fnFormulaText,
  ISFORMULA: fnIsFormula,
  ISREF: fnIsRef,

  // Math & Trig
  MROUND: fnMround,
  QUOTIENT: fnQuotient,
  FACT: fnFact,
  COMBIN: fnCombin,
  PERMUT: fnPermut,
  RAND: fnRand,
  RANDBETWEEN: fnRandBetween,
  SIN: fnSin,
  COS: fnCos,
  TAN: fnTan,
  ASIN: fnAsin,
  ACOS: fnAcos,
  ATAN: fnAtan,
  ATAN2: fnAtan2,
  RADIANS: fnRadians,
  DEGREES: fnDegrees,

  // Date & Time
  DAYS: fnDays,
  WORKDAY: fnWorkday,
  WEEKNUM: fnWeekNum,
  ISOWEEKNUM: fnIsoWeekNum,
  YEARFRAC: fnYearFrac,
  DATEVALUE: fnDateValue,
  TIMEVALUE: fnTimeValue,

  // Financial
  XNPV: fnXnpv,
  XIRR: fnXirr,
  RATE: fnRate,
  NPER: fnNper,
  IPMT: fnIpmt,
  PPMT: fnPpmt,
  EFFECT: fnEffect,
  NOMINAL: fnNominal
}
