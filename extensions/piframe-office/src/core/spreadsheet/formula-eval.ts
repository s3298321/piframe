/**
 * AST evaluator for native Excel formulas.
 * Handles operators, Excel type coercions, cell/range/union references,
 * implicit intersection, error propagation, and built-in function dispatch.
 */

import { FORMULA_FUNCTIONS } from './formula-functions'
import {
  checkFiniteNumber,
  compareScalars,
  toNumber,
  toStringValue
} from './formula-helpers'
import {
  type EvalContext,
  type EvalValue,
  FORMULA_ERRORS,
  type FormulaNode,
  OMITTED_VALUE,
  type RangeArea,
  type ScalarValue,
  type SheetBounds,
  isArrayValue,
  isFormulaError,
  isOmittedValue,
  isRefValue,
  makeError
} from './formula-types'

export interface EvaluatorCallbacks {
  sheetIdx: number
  row: number
  col: number
  depth: number
  maxRangeCells: number
  resolveSheetIndex: (sheetName: string | undefined) => number
  getSheetBounds: (sheetIdx: number) => SheetBounds
  resolveCell: (sheetIdx: number, row: number, col: number) => ScalarValue
  resolveDefinedName?: (name: string, sheetName: string | undefined) => EvalValue
  resolveStructuredRef?: (tableName: string | undefined, spec: string) => EvalValue
  isRowHidden?: (sheetIdx: number, row: number, includeManualHidden: boolean) => boolean
  getCellFormula?: (sheetIdx: number, row: number, col: number) => string | undefined
  areaMatrixCache?: Map<string, ScalarValue[][]>
}

export interface FormulaAstEvalResult {
  value: EvalValue
  scalar: ScalarValue
  resolveAreaBounds: (
    area: RangeArea
  ) => { sheetIdx: number; fromRow: number; fromCol: number; toRow: number; toCol: number } | null
}

function buildEvalContext(callbacks: EvaluatorCallbacks): EvalContext {
  const lexicalStack: Array<{ key: string; value: EvalValue }> = []
  let arrayMode = false

  const ctx: EvalContext = {
    sheetIdx: callbacks.sheetIdx,
    row: callbacks.row,
    col: callbacks.col,
    depth: callbacks.depth,
    maxRangeCells: callbacks.maxRangeCells,
    get arrayMode() {
      return arrayMode
    },
    resolveSheetIndex: callbacks.resolveSheetIndex,
    getSheetBounds: callbacks.getSheetBounds,
    resolveCell: callbacks.resolveCell,
    ...(callbacks.resolveDefinedName ? { resolveDefinedName: callbacks.resolveDefinedName } : {}),
    ...(callbacks.resolveStructuredRef
      ? { resolveStructuredRef: callbacks.resolveStructuredRef }
      : {}),
    ...(callbacks.isRowHidden ? { isRowHidden: callbacks.isRowHidden } : {}),
    ...(callbacks.getCellFormula ? { getCellFormula: callbacks.getCellFormula } : {}),
    getLexicalBinding: (name: string): EvalValue | undefined => {
      const lower = name.toLowerCase()
      for (let i = lexicalStack.length - 1; i >= 0; i--) {
        if (lexicalStack[i]!.key === lower) return lexicalStack[i]!.value
      }
      return undefined
    },
    withLexicalBinding: <T>(name: string, value: EvalValue, fn: () => T): T => {
      lexicalStack.push({ key: name.toLowerCase(), value })
      try {
        return fn()
      } finally {
        lexicalStack.pop()
      }
    },
    withArrayMode: <T>(enabled: boolean, fn: () => T): T => {
      const prev = arrayMode
      arrayMode = enabled
      try {
        return fn()
      } finally {
        arrayMode = prev
      }
    },
    evaluateNode: (node) => evalNode(node, ctx),
    resolveToScalar: (val) => resolveEvalToScalar(val, ctx),
    resolveAreaToMatrix: (area) => materializeArea(area, ctx, callbacks.areaMatrixCache),
    resolveAreaBounds: (area) => resolveBounds(area, ctx)
  }
  return ctx
}

/** Evaluate a parsed formula AST and return its raw EvalValue without scalar collapse. */
export function evaluateFormulaAstRaw(ast: FormulaNode, callbacks: EvaluatorCallbacks): EvalValue {
  const ctx = buildEvalContext(callbacks)
  return evalNode(ast, ctx)
}

/**
 * Evaluate a parsed formula AST and return both the raw EvalValue (preserving `ref`/`array`
 * results for range consumers like Data Validation) and its resolved scalar value.
 */
export function evaluateFormulaAstValue(
  ast: FormulaNode,
  callbacks: EvaluatorCallbacks
): FormulaAstEvalResult {
  const ctx = buildEvalContext(callbacks)

  const value = evalNode(ast, ctx)
  let scalar: ScalarValue
  if (isRefValue(value)) {
    const first = value.areas[0]
    if (
      value.areas.length === 1 &&
      first !== undefined &&
      first.fromRow !== null &&
      first.toRow !== null &&
      first.fromCol !== null &&
      first.toCol !== null &&
      first.fromRow === first.toRow &&
      first.fromCol === first.toCol
    ) {
      scalar = resolveEvalToScalar(value, ctx)
    } else {
      scalar = null
    }
  } else {
    scalar = resolveEvalToScalar(value, ctx)
  }

  return {
    value,
    scalar,
    resolveAreaBounds: (area) => resolveBounds(area, ctx)
  }
}

/** Evaluate a parsed formula AST in the given cell/workbook context. */
export function evaluateFormulaAst(ast: FormulaNode, callbacks: EvaluatorCallbacks): ScalarValue {
  const ctx = buildEvalContext(callbacks)
  const raw = evalNode(ast, ctx)
  return resolveEvalToScalar(raw, ctx)
}

function evalNode(node: FormulaNode, ctx: EvalContext): EvalValue {
  switch (node.type) {
    case 'number':
      return node.value
    case 'string':
      return node.value
    case 'boolean':
      return node.value
    case 'error':
      return makeError(node.code)
    case 'empty':
      return OMITTED_VALUE
    case 'name': {
      if (node.sheet === undefined && ctx.getLexicalBinding) {
        const bound = ctx.getLexicalBinding(node.name)
        if (bound !== undefined) return bound
      }
      if (ctx.resolveDefinedName) {
        return ctx.resolveDefinedName(node.name, node.sheet)
      }
      throw makeError(FORMULA_ERRORS.NAME)
    }
    case 'structuredRef': {
      if (ctx.resolveStructuredRef) {
        return ctx.resolveStructuredRef(node.tableName, node.spec)
      }
      throw makeError(FORMULA_ERRORS.NAME)
    }
    case 'cell': {
      const sheetIndices = resolveNodeSheetIndices(node.sheet, node.sheetEnd, ctx)
      return {
        kind: 'ref',
        areas: sheetIndices.map((sheetIdx) => ({
          sheetIdx,
          fromRow: node.row,
          fromCol: node.col,
          toRow: node.row,
          toCol: node.col
        }))
      }
    }
    case 'colRef': {
      const sheetIndices = resolveNodeSheetIndices(node.sheet, node.sheetEnd, ctx)
      return {
        kind: 'ref',
        areas: sheetIndices.map((sheetIdx) => ({
          sheetIdx,
          fromRow: null,
          fromCol: node.col,
          toRow: null,
          toCol: node.col
        }))
      }
    }
    case 'rowRef': {
      const sheetIndices = resolveNodeSheetIndices(node.sheet, node.sheetEnd, ctx)
      return {
        kind: 'ref',
        areas: sheetIndices.map((sheetIdx) => ({
          sheetIdx,
          fromRow: node.row,
          fromCol: null,
          toRow: node.row,
          toCol: null
        }))
      }
    }
    case 'range':
      return evalRange(node.left, node.right, ctx)
    case 'intersect':
      return evalIntersect(node.left, node.right, ctx)
    case 'union':
      return evalUnion(node.items, ctx)
    case 'array': {
      const rows: ScalarValue[][] = node.rows.map((rowNodes) =>
        rowNodes.map((cellNode) => resolveEvalToScalar(evalNode(cellNode, ctx), ctx))
      )
      return { kind: 'array', rows }
    }
    case 'unary': {
      const val = resolveEvalToScalar(evalNode(node.operand, ctx), ctx)
      if (isFormulaError(val)) throw val
      if (node.op === '+') return val
      const num = toNumber(val)
      return Object.is(-num, -0) ? 0 : -num
    }
    case 'percent': {
      const val = resolveEvalToScalar(evalNode(node.operand, ctx), ctx)
      const num = toNumber(val)
      return checkFiniteNumber(num / 100)
    }
    case 'binary':
      return evalBinary(node.op, node.left, node.right, ctx)
    case 'call': {
      const handler = Object.prototype.hasOwnProperty.call(FORMULA_FUNCTIONS, node.name)
        ? FORMULA_FUNCTIONS[node.name]
        : undefined
      if (!handler) {
        throw makeError(FORMULA_ERRORS.NAME)
      }
      return handler(node.args, ctx)
    }
  }
}

function resolveNodeSheetIndices(
  sheetName: string | undefined,
  sheetEnd: string | undefined,
  ctx: EvalContext
): number[] {
  if (sheetEnd !== undefined) {
    const s0 = ctx.resolveSheetIndex(sheetName)
    const s1 = ctx.resolveSheetIndex(sheetEnd)
    if (s0 < 0 || s1 < 0) throw makeError(FORMULA_ERRORS.REF)
    const lo = Math.min(s0, s1)
    const hi = Math.max(s0, s1)
    const out: number[] = []
    for (let i = lo; i <= hi; i++) out.push(i)
    return out
  }

  const direct = ctx.resolveSheetIndex(sheetName)
  if (direct >= 0) return [direct]

  // Quoted 3D sheet range: 'Q1 Sales:Q3 Sales'!B2
  if (sheetName !== undefined && sheetName.includes(':')) {
    let colonPos = sheetName.indexOf(':')
    while (colonPos > 0 && colonPos < sheetName.length - 1) {
      const leftName = sheetName.slice(0, colonPos)
      const rightName = sheetName.slice(colonPos + 1)
      const s0 = ctx.resolveSheetIndex(leftName)
      const s1 = ctx.resolveSheetIndex(rightName)
      if (s0 >= 0 && s1 >= 0) {
        const lo = Math.min(s0, s1)
        const hi = Math.max(s0, s1)
        const out: number[] = []
        for (let i = lo; i <= hi; i++) out.push(i)
        return out
      }
      colonPos = sheetName.indexOf(':', colonPos + 1)
    }
  }

  throw makeError(FORMULA_ERRORS.REF)
}

function evalRange(leftNode: FormulaNode, rightNode: FormulaNode, ctx: EvalContext): EvalValue {
  const leftVal = evalNode(leftNode, ctx)
  if (!isRefValue(leftVal) || leftVal.areas.length === 0) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }

  // In Excel, `Sheet2!A1:B5` and `Q1:Q3!A1:B5` apply the left sheet(s) to both endpoints when the right endpoint has no sheet prefix.
  const rightHasExplicitSheet =
    (rightNode.type === 'cell' || rightNode.type === 'colRef' || rightNode.type === 'rowRef') &&
    rightNode.sheet !== undefined

  const rightVal = evalNode(rightNode, ctx)
  if (!isRefValue(rightVal) || rightVal.areas.length !== 1) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }
  const rightArea = rightVal.areas[0]!

  if (rightHasExplicitSheet) {
    if (leftVal.areas.length !== 1 || rightArea.sheetIdx !== leftVal.areas[0]!.sheetIdx) {
      throw makeError(FORMULA_ERRORS.REF)
    }
  }

  const areas: RangeArea[] = leftVal.areas.map((leftArea) => {
    const fromRow =
      leftArea.fromRow !== null && rightArea.fromRow !== null
        ? Math.min(leftArea.fromRow, rightArea.fromRow)
        : null
    const toRow =
      leftArea.toRow !== null && rightArea.toRow !== null
        ? Math.max(leftArea.toRow, rightArea.toRow)
        : null
    const fromCol =
      leftArea.fromCol !== null && rightArea.fromCol !== null
        ? Math.min(leftArea.fromCol, rightArea.fromCol)
        : null
    const toCol =
      leftArea.toCol !== null && rightArea.toCol !== null
        ? Math.max(leftArea.toCol, rightArea.toCol)
        : null
    return { sheetIdx: leftArea.sheetIdx, fromRow, fromCol, toRow, toCol }
  })

  return { kind: 'ref', areas }
}

function evalIntersect(leftNode: FormulaNode, rightNode: FormulaNode, ctx: EvalContext): EvalValue {
  const leftVal = evalNode(leftNode, ctx)
  const rightVal = evalNode(rightNode, ctx)
  if (!isRefValue(leftVal) || !isRefValue(rightVal)) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }

  const areas: RangeArea[] = []
  for (const la of leftVal.areas) {
    const lb = resolveBounds(la, ctx)
    if (!lb) continue
    for (const ra of rightVal.areas) {
      if (ra.sheetIdx !== lb.sheetIdx) continue
      const rb = resolveBounds(ra, ctx)
      if (!rb) continue
      const fromRow = Math.max(lb.fromRow, rb.fromRow)
      const toRow = Math.min(lb.toRow, rb.toRow)
      const fromCol = Math.max(lb.fromCol, rb.fromCol)
      const toCol = Math.min(lb.toCol, rb.toCol)
      if (fromRow <= toRow && fromCol <= toCol) {
        areas.push({ sheetIdx: lb.sheetIdx, fromRow, fromCol, toRow, toCol })
      }
    }
  }

  if (areas.length === 0) {
    throw makeError(FORMULA_ERRORS.NULL)
  }
  return { kind: 'ref', areas }
}

function evalUnion(items: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  const areas: RangeArea[] = []
  for (const item of items) {
    const val = evalNode(item, ctx)
    if (!isRefValue(val)) {
      throw makeError(FORMULA_ERRORS.VALUE)
    }
    for (const area of val.areas) {
      areas.push(area)
    }
  }
  return { kind: 'ref', areas }
}

function applyBinaryScalar(
  op: Extract<FormulaNode, { type: 'binary' }>['op'],
  left: ScalarValue,
  right: ScalarValue
): ScalarValue {
  if (isFormulaError(left)) return left
  if (isFormulaError(right)) return right
  try {
    switch (op) {
      case '+':
        return checkFiniteNumber(toNumber(left) + toNumber(right))
      case '-':
        return checkFiniteNumber(toNumber(left) - toNumber(right))
      case '*':
        return checkFiniteNumber(toNumber(left) * toNumber(right))
      case '/': {
        const denom = toNumber(right)
        if (denom === 0) return makeError(FORMULA_ERRORS.DIV0)
        return checkFiniteNumber(toNumber(left) / denom)
      }
      case '^': {
        const base = toNumber(left)
        const exp = toNumber(right)
        if (base === 0 && exp === 0) return makeError(FORMULA_ERRORS.NUM)
        if (base === 0 && exp < 0) return makeError(FORMULA_ERRORS.DIV0)
        return checkFiniteNumber(Math.pow(base, exp))
      }
      case '&':
        return toStringValue(left) + toStringValue(right)
      case '=':
        return compareScalars(left, right) === 0
      case '<>':
        return compareScalars(left, right) !== 0
      case '<':
        return compareScalars(left, right) < 0
      case '<=':
        return compareScalars(left, right) <= 0
      case '>':
        return compareScalars(left, right) > 0
      case '>=':
        return compareScalars(left, right) >= 0
    }
  } catch (err: unknown) {
    if (isFormulaError(err)) return err
    throw err
  }
}

function toBroadcastMatrix(val: EvalValue, ctx: EvalContext): ScalarValue[][] {
  if (isArrayValue(val)) return val.rows.map((r) => [...r])
  if (isRefValue(val)) {
    if (val.areas.length !== 1) throw makeError(FORMULA_ERRORS.VALUE)
    return ctx.resolveAreaToMatrix(val.areas[0]!)
  }
  if (isOmittedValue(val)) return [[null]]
  return [[val]]
}

function evalBinary(
  op: Extract<FormulaNode, { type: 'binary' }>['op'],
  leftNode: FormulaNode,
  rightNode: FormulaNode,
  ctx: EvalContext
): EvalValue {
  const rawLeft = evalNode(leftNode, ctx)
  const rawRight = evalNode(rightNode, ctx)

  if (
    ctx.arrayMode &&
    (isArrayValue(rawLeft) ||
      isArrayValue(rawRight) ||
      isRefValue(rawLeft) ||
      isRefValue(rawRight))
  ) {
    const lm = toBroadcastMatrix(rawLeft, ctx)
    const rm = toBroadcastMatrix(rawRight, ctx)
    const lRows = lm.length
    const lCols = lm[0]?.length ?? 0
    const rRows = rm.length
    const rCols = rm[0]?.length ?? 0
    if (lRows > 1 || lCols > 1 || rRows > 1 || rCols > 1) {
      const outRows = Math.max(lRows, rRows)
      const outCols = Math.max(lCols, rCols)
      if (outRows * outCols > ctx.maxRangeCells) throw makeError(FORMULA_ERRORS.NUM)
      const rows: ScalarValue[][] = []
      for (let r = 0; r < outRows; r++) {
        const rowArr: ScalarValue[] = []
        for (let c = 0; c < outCols; c++) {
          const lv =
            r < lRows && c < lCols
              ? lm[r]![c]!
              : lRows === 1 && c < lCols
                ? lm[0]![c]!
                : lCols === 1 && r < lRows
                  ? lm[r]![0]!
                  : lRows === 1 && lCols === 1
                    ? lm[0]![0]!
                    : makeError(FORMULA_ERRORS.NA)
          const rv =
            r < rRows && c < rCols
              ? rm[r]![c]!
              : rRows === 1 && c < rCols
                ? rm[0]![c]!
                : rCols === 1 && r < rRows
                  ? rm[r]![0]!
                  : rRows === 1 && rCols === 1
                    ? rm[0]![0]!
                    : makeError(FORMULA_ERRORS.NA)
          rowArr.push(applyBinaryScalar(op, lv, rv))
        }
        rows.push(rowArr)
      }
      return { kind: 'array', rows }
    }
  }

  const left = resolveEvalToScalar(rawLeft, ctx)
  if (isFormulaError(left)) throw left
  const right = resolveEvalToScalar(rawRight, ctx)
  if (isFormulaError(right)) throw right
  const result = applyBinaryScalar(op, left, right)
  if (isFormulaError(result)) throw result
  return result
}

function resolveBounds(
  area: RangeArea,
  ctx: EvalContext
): { sheetIdx: number; fromRow: number; fromCol: number; toRow: number; toCol: number } | null {
  if (area.sheetIdx < 0) return null
  const bounds = ctx.getSheetBounds(area.sheetIdx)
  const fromRow = Math.max(0, area.fromRow ?? 0)
  const fromCol = Math.max(0, area.fromCol ?? 0)
  let toRow = area.toRow === null ? Math.max(bounds.maxRow, fromRow) : area.toRow
  let toCol = area.toCol === null ? Math.max(bounds.maxCol, fromCol) : area.toCol

  const rowSpan = toRow - fromRow + 1
  const colSpan = toCol - fromCol + 1
  if (rowSpan * colSpan > ctx.maxRangeCells) {
    toRow = Math.min(toRow, Math.max(bounds.maxRow, fromRow))
    toCol = Math.min(toCol, Math.max(bounds.maxCol, fromCol))
  }
  if (toRow < fromRow || toCol < fromCol) return null
  if ((toRow - fromRow + 1) * (toCol - fromCol + 1) > ctx.maxRangeCells) {
    throw makeError(FORMULA_ERRORS.NUM)
  }
  return { sheetIdx: area.sheetIdx, fromRow, fromCol, toRow, toCol }
}

function materializeArea(
  area: RangeArea,
  ctx: EvalContext,
  areaMatrixCache?: Map<string, ScalarValue[][]>
): ScalarValue[][] {
  const bounds = resolveBounds(area, ctx)
  if (!bounds) return [[makeError(FORMULA_ERRORS.REF)]]
  const canCache = areaMatrixCache !== undefined && ctx.depth === 0
  const cacheKey = canCache
    ? `${bounds.sheetIdx}:${bounds.fromRow}:${bounds.fromCol}:${bounds.toRow}:${bounds.toCol}`
    : ''
  if (canCache) {
    const cached = areaMatrixCache.get(cacheKey)
    if (cached) return cached
  }
  const matrix: ScalarValue[][] = []
  for (let r = bounds.fromRow; r <= bounds.toRow; r++) {
    const rowValues: ScalarValue[] = []
    for (let c = bounds.fromCol; c <= bounds.toCol; c++) {
      rowValues.push(ctx.resolveCell(bounds.sheetIdx, r, c))
    }
    matrix.push(rowValues)
  }
  if (canCache) {
    areaMatrixCache.set(cacheKey, matrix)
  }
  return matrix
}

function resolveEvalToScalar(val: EvalValue, ctx: EvalContext): ScalarValue {
  if (isOmittedValue(val)) return null
  if (isArrayValue(val)) {
    return val.rows[0]?.[0] ?? null
  }
  if (isRefValue(val)) {
    if (val.areas.length !== 1) {
      throw makeError(FORMULA_ERRORS.VALUE)
    }
    const bounds = resolveBounds(val.areas[0]!, ctx)
    if (!bounds) throw makeError(FORMULA_ERRORS.REF)
    if (bounds.fromRow === bounds.toRow && bounds.fromCol === bounds.toCol) {
      return ctx.resolveCell(bounds.sheetIdx, bounds.fromRow, bounds.fromCol)
    }
    // Implicit intersection for 1D ranges on the same sheet; fallback to top-left cell.
    if (bounds.sheetIdx === ctx.sheetIdx) {
      if (bounds.fromCol === bounds.toCol && ctx.row >= bounds.fromRow && ctx.row <= bounds.toRow) {
        return ctx.resolveCell(bounds.sheetIdx, ctx.row, bounds.fromCol)
      }
      if (bounds.fromRow === bounds.toRow && ctx.col >= bounds.fromCol && ctx.col <= bounds.toCol) {
        return ctx.resolveCell(bounds.sheetIdx, bounds.fromRow, ctx.col)
      }
    }
    return ctx.resolveCell(bounds.sheetIdx, bounds.fromRow, bounds.fromCol)
  }
  return val
}
