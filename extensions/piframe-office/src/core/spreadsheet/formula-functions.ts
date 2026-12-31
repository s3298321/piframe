/**
 * Comprehensive zero-dependency built-in Excel function library:
 * Math & Trig, Statistical, Logical, Lookup & Reference, Text, Date & Time,
 * Information, and Financial functions.
 */

import {
  datePartsToExcelSerial,
  excelSerialToDateParts,
  formatExcelValue
} from './numfmt'
import { EXTRA_FORMULA_FUNCTIONS } from './formula-functions-ext'
import {
  asSingleArea,
  checkFiniteNumber,
  collectNumericArgs,
  compareScalars,
  compileCriteria,
  daysInMonth,
  evalValueToMatrix,
  flattenEvalArgs,
  getDatePartsFromSerial,
  hasWildcard,
  matchesLookupValue,
  parseExcelNumberString,
  propagateIfError,
  toBoolean,
  toDateSerial,
  toNumber,
  toStringValue,
  wildcardToRegex
} from './formula-helpers'
import {
  CycleDetectedError,
  type EvalContext,
  type EvalValue,
  FORMULA_ERRORS,
  type FormulaNode,
  OMITTED_VALUE,
  type RangeArea,
  type ScalarValue,
  isArrayValue,
  isFormulaError,
  isOmittedValue,
  isRefValue,
  makeError
} from './formula-types'

export type FormulaFunctionHandler = (args: readonly FormulaNode[], ctx: EvalContext) => EvalValue

function evalArgs(args: readonly FormulaNode[], ctx: EvalContext): EvalValue[] {
  return args.map((node) => ctx.evaluateNode(node))
}

function evalScalar(node: FormulaNode | undefined, ctx: EvalContext): ScalarValue {
  if (!node || node.type === 'empty') return null
  return ctx.resolveToScalar(ctx.evaluateNode(node))
}

function requireArgCount(
  args: readonly FormulaNode[],
  min: number,
  max: number = Infinity
): void {
  if (args.length < min || args.length > max) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }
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

function evalScalarSafely(node: FormulaNode, ctx: EvalContext): ScalarValue {
  try {
    return ctx.resolveToScalar(ctx.evaluateNode(node))
  } catch (err: unknown) {
    if (err instanceof CycleDetectedError) throw err
    if (isFormulaError(err)) return err
    throw err
  }
}

// ===========================================================================
// Math & Statistical Functions
// ===========================================================================

function fnSum(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  const nums = collectNumericArgs(evalArgs(args, ctx), ctx)
  let total = 0
  for (const n of nums) total += n
  return checkFiniteNumber(total)
}

function fnAverage(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  const nums = collectNumericArgs(evalArgs(args, ctx), ctx)
  if (nums.length === 0) throw makeError(FORMULA_ERRORS.DIV0)
  let total = 0
  for (const n of nums) total += n
  return checkFiniteNumber(total / nums.length)
}

function fnMin(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  const nums = collectNumericArgs(evalArgs(args, ctx), ctx)
  if (nums.length === 0) return 0
  let best = nums[0]!
  for (let i = 1; i < nums.length; i++) {
    if (nums[i]! < best) best = nums[i]!
  }
  return best
}

function fnMax(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  const nums = collectNumericArgs(evalArgs(args, ctx), ctx)
  if (nums.length === 0) return 0
  let best = nums[0]!
  for (let i = 1; i < nums.length; i++) {
    if (nums[i]! > best) best = nums[i]!
  }
  return best
}

function fnCount(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  let count = 0
  for (const node of args) {
    const val = evalSafely(node, ctx)
    if (isOmittedValue(val)) continue
    if (isRefValue(val)) {
      for (const area of val.areas) {
        const matrix = ctx.resolveAreaToMatrix(area)
        for (const row of matrix) {
          for (const cell of row) {
            if (typeof cell === 'number') count++
          }
        }
      }
    } else if (isArrayValue(val)) {
      for (const row of val.rows) {
        for (const cell of row) {
          if (typeof cell === 'number') count++
        }
      }
    } else if (!isFormulaError(val) && val !== null) {
      if (typeof val === 'number' || typeof val === 'boolean') {
        count++
      } else if (parseExcelNumberString(val) !== null) {
        count++
      }
    }
  }
  return count
}

function fnCountA(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  let count = 0
  for (const node of args) {
    const val = evalSafely(node, ctx)
    if (isOmittedValue(val)) continue
    if (isRefValue(val)) {
      for (const area of val.areas) {
        const matrix = ctx.resolveAreaToMatrix(area)
        for (const row of matrix) {
          for (const cell of row) {
            if (cell !== null) count++
          }
        }
      }
    } else if (isArrayValue(val)) {
      for (const row of val.rows) {
        for (const cell of row) {
          if (cell !== null) count++
        }
      }
    } else if (val !== null) {
      count++
    }
  }
  return count
}

function fnCountBlank(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const val = ctx.evaluateNode(args[0]!)
  const matrix = evalValueToMatrix(val, ctx)
  let blanks = 0
  for (const row of matrix) {
    for (const cell of row) {
      if (cell === null || cell === '') blanks++
    }
  }
  return blanks
}

function resolveSumRangeMatrix(
  critVal: EvalValue,
  sumVal: EvalValue | undefined,
  ctx: EvalContext
): { critMatrix: ScalarValue[][]; sumMatrix: ScalarValue[][] } {
  const critMatrix = evalValueToMatrix(critVal, ctx)
  if (!sumVal || isOmittedValue(sumVal)) {
    return { critMatrix, sumMatrix: critMatrix }
  }
  // Excel anchors sum_range at its top-left cell and matches criteria_range dimensions.
  const critRows = critMatrix.length
  const critCols = critMatrix[0]?.length ?? 0
  const sumArea = asSingleArea(sumVal)
  if (sumArea) {
    const bounds = ctx.resolveAreaBounds(sumArea)
    if (!bounds) throw makeError(FORMULA_ERRORS.REF)
    const anchored: RangeArea = {
      sheetIdx: bounds.sheetIdx,
      fromRow: bounds.fromRow,
      fromCol: bounds.fromCol,
      toRow: bounds.fromRow + Math.max(0, critRows - 1),
      toCol: bounds.fromCol + Math.max(0, critCols - 1)
    }
    return { critMatrix, sumMatrix: ctx.resolveAreaToMatrix(anchored) }
  }
  return { critMatrix, sumMatrix: evalValueToMatrix(sumVal, ctx) }
}

function fnCountIf(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 2)
  const rangeMatrix = evalValueToMatrix(ctx.evaluateNode(args[0]!), ctx)
  const criteria = evalScalar(args[1], ctx)
  const matcher = compileCriteria(criteria)
  let count = 0
  for (const row of rangeMatrix) {
    for (const cell of row) {
      if (matcher(cell)) count++
    }
  }
  return count
}

function fnSumIf(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 3)
  const critVal = ctx.evaluateNode(args[0]!)
  const criteria = evalScalar(args[1], ctx)
  const sumVal = args[2] ? ctx.evaluateNode(args[2]) : undefined
  const { critMatrix, sumMatrix } = resolveSumRangeMatrix(critVal, sumVal, ctx)
  const matcher = compileCriteria(criteria)
  let total = 0
  for (let r = 0; r < critMatrix.length; r++) {
    const cRow = critMatrix[r]!
    const sRow = sumMatrix[r]
    for (let c = 0; c < cRow.length; c++) {
      if (matcher(cRow[c] ?? null)) {
        const sv = sRow?.[c] ?? null
        if (typeof sv === 'number') total += sv
      }
    }
  }
  return checkFiniteNumber(total)
}

function fnAverageIf(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 3)
  const critVal = ctx.evaluateNode(args[0]!)
  const criteria = evalScalar(args[1], ctx)
  const avgVal = args[2] ? ctx.evaluateNode(args[2]) : undefined
  const { critMatrix, sumMatrix } = resolveSumRangeMatrix(critVal, avgVal, ctx)
  const matcher = compileCriteria(criteria)
  let total = 0
  let count = 0
  for (let r = 0; r < critMatrix.length; r++) {
    const cRow = critMatrix[r]!
    const sRow = sumMatrix[r]
    for (let c = 0; c < cRow.length; c++) {
      if (matcher(cRow[c] ?? null)) {
        const sv = sRow?.[c] ?? null
        if (typeof sv === 'number') {
          total += sv
          count++
        }
      }
    }
  }
  if (count === 0) throw makeError(FORMULA_ERRORS.DIV0)
  return checkFiniteNumber(total / count)
}

function parseCriteriaPairs(
  pairNodes: readonly FormulaNode[],
  ctx: EvalContext,
  expectedRows?: number,
  expectedCols?: number
): {
  rows: number
  cols: number
  pairs: Array<{ matrix: ScalarValue[][]; matcher: (v: ScalarValue) => boolean }>
} {
  if (pairNodes.length < 2 || pairNodes.length % 2 !== 0) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }
  const pairs: Array<{ matrix: ScalarValue[][]; matcher: (v: ScalarValue) => boolean }> = []
  let rows = expectedRows ?? -1
  let cols = expectedCols ?? -1
  for (let i = 0; i < pairNodes.length; i += 2) {
    const matrix = evalValueToMatrix(ctx.evaluateNode(pairNodes[i]!), ctx)
    const rCount = matrix.length
    const cCount = matrix[0]?.length ?? 0
    if (rows < 0) {
      rows = rCount
      cols = cCount
    } else if (rCount !== rows || cCount !== cols) {
      throw makeError(FORMULA_ERRORS.VALUE)
    }
    const criteria = evalScalar(pairNodes[i + 1], ctx)
    pairs.push({ matrix, matcher: compileCriteria(criteria) })
  }
  return { rows, cols, pairs }
}

function fnCountIfs(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2)
  const { rows, cols, pairs } = parseCriteriaPairs(args, ctx)
  let count = 0
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let ok = true
      for (const p of pairs) {
        if (!p.matcher(p.matrix[r]?.[c] ?? null)) {
          ok = false
          break
        }
      }
      if (ok) count++
    }
  }
  return count
}

function fnSumIfs(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 3)
  const sumMatrix = evalValueToMatrix(ctx.evaluateNode(args[0]!), ctx)
  const rows = sumMatrix.length
  const cols = sumMatrix[0]?.length ?? 0
  const { pairs } = parseCriteriaPairs(args.slice(1), ctx, rows, cols)
  let total = 0
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let ok = true
      for (const p of pairs) {
        if (!p.matcher(p.matrix[r]?.[c] ?? null)) {
          ok = false
          break
        }
      }
      if (ok) {
        const sv = sumMatrix[r]?.[c] ?? null
        if (typeof sv === 'number') total += sv
      }
    }
  }
  return checkFiniteNumber(total)
}

function fnAverageIfs(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 3)
  const avgMatrix = evalValueToMatrix(ctx.evaluateNode(args[0]!), ctx)
  const rows = avgMatrix.length
  const cols = avgMatrix[0]?.length ?? 0
  const { pairs } = parseCriteriaPairs(args.slice(1), ctx, rows, cols)
  let total = 0
  let count = 0
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let ok = true
      for (const p of pairs) {
        if (!p.matcher(p.matrix[r]?.[c] ?? null)) {
          ok = false
          break
        }
      }
      if (ok) {
        const sv = avgMatrix[r]?.[c] ?? null
        if (typeof sv === 'number') {
          total += sv
          count++
        }
      }
    }
  }
  if (count === 0) throw makeError(FORMULA_ERRORS.DIV0)
  return checkFiniteNumber(total / count)
}

function fnSumProduct(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  const matrices = args.map((n) => evalValueToMatrix(ctx.evaluateNode(n), ctx))
  const rows = matrices[0]!.length
  const cols = matrices[0]![0]?.length ?? 0
  for (let i = 1; i < matrices.length; i++) {
    if (matrices[i]!.length !== rows || (matrices[i]![0]?.length ?? 0) !== cols) {
      throw makeError(FORMULA_ERRORS.VALUE)
    }
  }
  let sum = 0
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let prod = 1
      for (const m of matrices) {
        const cell = m[r]?.[c] ?? null
        if (isFormulaError(cell)) throw cell
        prod *= typeof cell === 'number' ? cell : 0
      }
      sum += prod
    }
  }
  return checkFiniteNumber(sum)
}

function fnProduct(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  const nums = collectNumericArgs(evalArgs(args, ctx), ctx)
  if (nums.length === 0) return 0
  let prod = 1
  for (const n of nums) prod *= n
  return checkFiniteNumber(prod)
}

function fnMedian(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  const nums = collectNumericArgs(evalArgs(args, ctx), ctx)
  if (nums.length === 0) throw makeError(FORMULA_ERRORS.NUM)
  nums.sort((a, b) => a - b)
  const mid = Math.floor(nums.length / 2)
  if (nums.length % 2 === 1) return nums[mid]!
  return (nums[mid - 1]! + nums[mid]!) / 2
}

function computeVariance(nums: number[], isPopulation: boolean): number {
  const minCount = isPopulation ? 1 : 2
  if (nums.length < minCount) throw makeError(FORMULA_ERRORS.DIV0)
  let sum = 0
  for (const n of nums) sum += n
  const mean = sum / nums.length
  let sqDiff = 0
  for (const n of nums) {
    const d = n - mean
    sqDiff += d * d
  }
  const denom = isPopulation ? nums.length : nums.length - 1
  return checkFiniteNumber(sqDiff / denom)
}

function fnVarS(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  return computeVariance(collectNumericArgs(evalArgs(args, ctx), ctx), false)
}

function fnVarP(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  return computeVariance(collectNumericArgs(evalArgs(args, ctx), ctx), true)
}

function fnStdevS(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  return Math.sqrt(computeVariance(collectNumericArgs(evalArgs(args, ctx), ctx), false))
}

function fnStdevP(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  return Math.sqrt(computeVariance(collectNumericArgs(evalArgs(args, ctx), ctx), true))
}

function roundSymmetric(value: number, digits: number, mode: 'nearest' | 'up' | 'down'): number {
  const d = Math.trunc(digits)
  const factor = Math.pow(10, d)
  if (!Number.isFinite(factor) || factor === 0) {
    if (d < 0) return 0
    return checkFiniteNumber(value)
  }
  const sign = value < 0 ? -1 : 1
  const scaled = Math.abs(value) * factor
  let rounded: number
  if (mode === 'nearest') {
    rounded = Math.floor(scaled + 0.5 + 1e-12)
  } else if (mode === 'up') {
    rounded = Math.ceil(scaled - 1e-12)
  } else {
    rounded = Math.floor(scaled + 1e-12)
  }
  return checkFiniteNumber((sign * rounded) / factor)
}

function fnRound(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 2)
  return roundSymmetric(toNumber(evalScalar(args[0], ctx)), toNumber(evalScalar(args[1], ctx)), 'nearest')
}

function fnRoundUp(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 2)
  return roundSymmetric(toNumber(evalScalar(args[0], ctx)), toNumber(evalScalar(args[1], ctx)), 'up')
}

function fnRoundDown(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 2)
  return roundSymmetric(toNumber(evalScalar(args[0], ctx)), toNumber(evalScalar(args[1], ctx)), 'down')
}

function fnTrunc(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 2)
  const num = toNumber(evalScalar(args[0], ctx))
  const digits = args[1] && args[1].type !== 'empty' ? toNumber(evalScalar(args[1], ctx)) : 0
  return roundSymmetric(num, digits, 'down')
}

function fnInt(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  return Math.floor(toNumber(evalScalar(args[0], ctx)))
}

function fnAbs(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  return Math.abs(toNumber(evalScalar(args[0], ctx)))
}

function fnMod(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 2)
  const n = toNumber(evalScalar(args[0], ctx))
  const d = toNumber(evalScalar(args[1], ctx))
  if (d === 0) throw makeError(FORMULA_ERRORS.DIV0)
  return checkFiniteNumber(n - d * Math.floor(n / d))
}

function fnPower(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 2)
  const base = toNumber(evalScalar(args[0], ctx))
  const exp = toNumber(evalScalar(args[1], ctx))
  if (base === 0 && exp === 0) throw makeError(FORMULA_ERRORS.NUM)
  if (base === 0 && exp < 0) throw makeError(FORMULA_ERRORS.DIV0)
  return checkFiniteNumber(Math.pow(base, exp))
}

function fnSqrt(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const n = toNumber(evalScalar(args[0], ctx))
  if (n < 0) throw makeError(FORMULA_ERRORS.NUM)
  return Math.sqrt(n)
}

function fnExp(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  return checkFiniteNumber(Math.exp(toNumber(evalScalar(args[0], ctx))))
}

function fnLn(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const n = toNumber(evalScalar(args[0], ctx))
  if (n <= 0) throw makeError(FORMULA_ERRORS.NUM)
  return checkFiniteNumber(Math.log(n))
}

function fnLog(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 2)
  const n = toNumber(evalScalar(args[0], ctx))
  const base = args[1] && args[1].type !== 'empty' ? toNumber(evalScalar(args[1], ctx)) : 10
  if (n <= 0 || base <= 0) throw makeError(FORMULA_ERRORS.NUM)
  if (base === 1) throw makeError(FORMULA_ERRORS.DIV0)
  return checkFiniteNumber(Math.log(n) / Math.log(base))
}

function fnLog10(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const n = toNumber(evalScalar(args[0], ctx))
  if (n <= 0) throw makeError(FORMULA_ERRORS.NUM)
  return checkFiniteNumber(Math.log10(n))
}

function fnPi(args: readonly FormulaNode[]): EvalValue {
  requireArgCount(args, 0, 0)
  return Math.PI
}

function fnSign(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const n = toNumber(evalScalar(args[0], ctx))
  return n > 0 ? 1 : n < 0 ? -1 : 0
}

function fnCeiling(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 2)
  const num = toNumber(evalScalar(args[0], ctx))
  const sig = toNumber(evalScalar(args[1], ctx))
  if (sig === 0 || num === 0) return 0
  if (num > 0 && sig < 0) throw makeError(FORMULA_ERRORS.NUM)
  if (num < 0 && sig > 0) {
    return checkFiniteNumber(-Math.floor(Math.abs(num) / sig + 1e-12) * sig)
  }
  const absSig = Math.abs(sig)
  return checkFiniteNumber(Math.sign(num) * Math.ceil(Math.abs(num) / absSig - 1e-12) * absSig)
}

function fnFloor(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 2)
  const num = toNumber(evalScalar(args[0], ctx))
  const sig = toNumber(evalScalar(args[1], ctx))
  if (sig === 0) throw makeError(FORMULA_ERRORS.DIV0)
  if (num === 0) return 0
  if (num > 0 && sig < 0) throw makeError(FORMULA_ERRORS.NUM)
  if (num < 0 && sig > 0) {
    return checkFiniteNumber(-Math.ceil(Math.abs(num) / sig - 1e-12) * sig)
  }
  const absSig = Math.abs(sig)
  return checkFiniteNumber(Math.sign(num) * Math.floor(Math.abs(num) / absSig + 1e-12) * absSig)
}

// ===========================================================================
// Logical Functions
// ===========================================================================

function fnIf(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 3)
  const cond = toBoolean(evalScalar(args[0], ctx))
  if (cond) {
    const branch = args[1]!
    if (branch.type === 'empty') return 0
    return ctx.evaluateNode(branch)
  }
  if (args.length < 3) return false
  const branch = args[2]!
  if (branch.type === 'empty') return 0
  return ctx.evaluateNode(branch)
}

function fnIfs(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  if (args.length < 2 || args.length % 2 !== 0) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }
  for (let i = 0; i < args.length; i += 2) {
    const cond = toBoolean(evalScalar(args[i], ctx))
    if (cond) {
      const resultNode = args[i + 1]!
      return resultNode.type === 'empty' ? 0 : ctx.evaluateNode(resultNode)
    }
  }
  throw makeError(FORMULA_ERRORS.NA)
}

function resolveScalarSafely(val: EvalValue, ctx: EvalContext): ScalarValue {
  try {
    return ctx.resolveToScalar(val)
  } catch (err: unknown) {
    if (err instanceof CycleDetectedError) throw err
    if (isFormulaError(err)) return err
    throw err
  }
}

function fnIfError(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 2)
  const res = evalSafely(args[0]!, ctx)
  const scalar = isRefValue(res) || isArrayValue(res) ? resolveScalarSafely(res, ctx) : res
  if (isFormulaError(scalar)) {
    return args[1]!.type === 'empty' ? 0 : ctx.evaluateNode(args[1]!)
  }
  return res
}

function fnIfNa(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 2)
  const res = evalSafely(args[0]!, ctx)
  const scalar = isRefValue(res) || isArrayValue(res) ? resolveScalarSafely(res, ctx) : res
  if (isFormulaError(scalar)) {
    if (scalar.code === FORMULA_ERRORS.NA) {
      return args[1]!.type === 'empty' ? 0 : ctx.evaluateNode(args[1]!)
    }
    throw scalar
  }
  return res
}

function fnSwitch(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 3)
  const expr = evalScalar(args[0], ctx)
  propagateIfError(expr)
  const restCount = args.length - 1
  const hasDefault = restCount % 2 === 1
  const pairEnd = hasDefault ? args.length - 1 : args.length

  for (let i = 1; i < pairEnd; i += 2) {
    const candidate = evalScalar(args[i], ctx)
    if (!isFormulaError(candidate) && compareScalars(expr, candidate) === 0) {
      const valNode = args[i + 1]!
      return valNode.type === 'empty' ? 0 : ctx.evaluateNode(valNode)
    }
  }
  if (hasDefault) {
    const defNode = args[args.length - 1]!
    return defNode.type === 'empty' ? 0 : ctx.evaluateNode(defNode)
  }
  throw makeError(FORMULA_ERRORS.NA)
}

function collectBooleans(args: readonly EvalValue[], ctx: EvalContext): boolean[] {
  const bools: boolean[] = []
  for (const arg of args) {
    if (isOmittedValue(arg)) continue
    if (isRefValue(arg)) {
      for (const area of arg.areas) {
        const matrix = ctx.resolveAreaToMatrix(area)
        for (const row of matrix) {
          for (const cell of row) {
            if (isFormulaError(cell)) throw cell
            if (typeof cell === 'boolean') bools.push(cell)
            else if (typeof cell === 'number') bools.push(cell !== 0)
          }
        }
      }
    } else if (isArrayValue(arg)) {
      for (const row of arg.rows) {
        for (const cell of row) {
          if (isFormulaError(cell)) throw cell
          if (typeof cell === 'boolean') bools.push(cell)
          else if (typeof cell === 'number') bools.push(cell !== 0)
        }
      }
    } else {
      if (isFormulaError(arg)) throw arg
      if (arg === null) continue
      bools.push(toBoolean(arg))
    }
  }
  return bools
}

function fnAnd(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  const bools = collectBooleans(evalArgs(args, ctx), ctx)
  if (bools.length === 0) throw makeError(FORMULA_ERRORS.VALUE)
  return bools.every(Boolean)
}

function fnOr(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  const bools = collectBooleans(evalArgs(args, ctx), ctx)
  if (bools.length === 0) throw makeError(FORMULA_ERRORS.VALUE)
  return bools.some(Boolean)
}

function fnXor(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  const bools = collectBooleans(evalArgs(args, ctx), ctx)
  if (bools.length === 0) throw makeError(FORMULA_ERRORS.VALUE)
  let trueCount = 0
  for (const b of bools) {
    if (b) trueCount++
  }
  return trueCount % 2 === 1
}

function fnNot(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  return !toBoolean(evalScalar(args[0], ctx))
}

function fnTrue(args: readonly FormulaNode[]): EvalValue {
  requireArgCount(args, 0, 0)
  return true
}

function fnFalse(args: readonly FormulaNode[]): EvalValue {
  requireArgCount(args, 0, 0)
  return false
}

// ===========================================================================
// Lookup & Reference Functions
// ===========================================================================

function fnVlookup(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 3, 4)
  const lookup = evalScalar(args[0], ctx)
  propagateIfError(lookup)
  const table = evalValueToMatrix(ctx.evaluateNode(args[1]!), ctx)
  const colIdx = Math.trunc(toNumber(evalScalar(args[2], ctx)))
  const approx =
    args[3] && args[3].type !== 'empty' ? toBoolean(evalScalar(args[3], ctx)) : true

  const colCount = table[0]?.length ?? 0
  if (colIdx < 1) throw makeError(FORMULA_ERRORS.VALUE)
  if (colIdx > colCount) throw makeError(FORMULA_ERRORS.REF)

  if (!approx) {
    for (let r = 0; r < table.length; r++) {
      const candidate = table[r]?.[0] ?? null
      if (matchesLookupValue(candidate, lookup, true)) {
        return table[r]?.[colIdx - 1] ?? null
      }
    }
    throw makeError(FORMULA_ERRORS.NA)
  }

  // Approximate match: largest value <= lookup in ascending first column.
  let bestRow = -1
  for (let r = 0; r < table.length; r++) {
    const candidate = table[r]?.[0] ?? null
    if (candidate === null || isFormulaError(candidate)) continue
    if (typeof candidate !== typeof lookup) continue
    const cmp = compareScalars(candidate, lookup)
    if (cmp <= 0) {
      bestRow = r
    } else {
      break
    }
  }
  if (bestRow < 0) throw makeError(FORMULA_ERRORS.NA)
  return table[bestRow]?.[colIdx - 1] ?? null
}

function fnHlookup(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 3, 4)
  const lookup = evalScalar(args[0], ctx)
  propagateIfError(lookup)
  const table = evalValueToMatrix(ctx.evaluateNode(args[1]!), ctx)
  const rowIdx = Math.trunc(toNumber(evalScalar(args[2], ctx)))
  const approx =
    args[3] && args[3].type !== 'empty' ? toBoolean(evalScalar(args[3], ctx)) : true

  if (rowIdx < 1) throw makeError(FORMULA_ERRORS.VALUE)
  if (rowIdx > table.length) throw makeError(FORMULA_ERRORS.REF)

  const headerRow = table[0] ?? []
  if (!approx) {
    for (let c = 0; c < headerRow.length; c++) {
      if (matchesLookupValue(headerRow[c] ?? null, lookup, true)) {
        return table[rowIdx - 1]?.[c] ?? null
      }
    }
    throw makeError(FORMULA_ERRORS.NA)
  }

  let bestCol = -1
  for (let c = 0; c < headerRow.length; c++) {
    const candidate = headerRow[c] ?? null
    if (candidate === null || isFormulaError(candidate)) continue
    if (typeof candidate !== typeof lookup) continue
    const cmp = compareScalars(candidate, lookup)
    if (cmp <= 0) {
      bestCol = c
    } else {
      break
    }
  }
  if (bestCol < 0) throw makeError(FORMULA_ERRORS.NA)
  return table[rowIdx - 1]?.[bestCol] ?? null
}

function flatten1DVector(matrix: ScalarValue[][]): { values: ScalarValue[]; isRow: boolean } {
  const rows = matrix.length
  const cols = matrix[0]?.length ?? 0
  if (rows === 1) {
    return { values: [...(matrix[0] ?? [])], isRow: true }
  }
  if (cols === 1) {
    return { values: matrix.map((r) => r[0] ?? null), isRow: false }
  }
  throw makeError(FORMULA_ERRORS.VALUE)
}

function fnXlookup(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 3, 6)
  const lookup = evalScalar(args[0], ctx)
  propagateIfError(lookup)
  const lookupMat = evalValueToMatrix(ctx.evaluateNode(args[1]!), ctx)
  const returnMat = evalValueToMatrix(ctx.evaluateNode(args[2]!), ctx)
  const hasNotFound = args[3] !== undefined && args[3].type !== 'empty'
  const matchMode =
    args[4] && args[4].type !== 'empty' ? Math.trunc(toNumber(evalScalar(args[4], ctx))) : 0
  const searchMode =
    args[5] && args[5].type !== 'empty' ? Math.trunc(toNumber(evalScalar(args[5], ctx))) : 1

  const { values: keys, isRow } = flatten1DVector(lookupMat)
  const returnLen = isRow ? (returnMat[0]?.length ?? 0) : returnMat.length
  if (keys.length !== returnLen) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }

  const returnAt = (idx: number): EvalValue => {
    if (isRow) {
      if (returnMat.length === 1) return returnMat[0]?.[idx] ?? null
      return { kind: 'array', rows: returnMat.map((r) => [r[idx] ?? null]) }
    }
    const row = returnMat[idx] ?? [null]
    if (row.length === 1) return row[0] ?? null
    return { kind: 'array', rows: [row] }
  }

  const notFound = (): EvalValue => {
    if (hasNotFound) return ctx.evaluateNode(args[3]!)
    throw makeError(FORMULA_ERRORS.NA)
  }

  const allowWildcards = matchMode === 2
  const indices: number[] = []
  if (searchMode === -1 || searchMode === -2) {
    for (let i = keys.length - 1; i >= 0; i--) indices.push(i)
  } else {
    for (let i = 0; i < keys.length; i++) indices.push(i)
  }

  if (matchMode === 0 || matchMode === 2) {
    for (const i of indices) {
      if (matchesLookupValue(keys[i] ?? null, lookup, allowWildcards)) {
        return returnAt(i)
      }
    }
    return notFound()
  }

  if (matchMode === -1 || matchMode === 1) {
    let bestIdx = -1
    let bestVal: ScalarValue = null
    for (const i of indices) {
      const cand = keys[i] ?? null
      if (cand === null || isFormulaError(cand)) continue
      if (typeof cand !== typeof lookup) continue
      const cmp = compareScalars(cand, lookup)
      if (cmp === 0) return returnAt(i)
      if (matchMode === -1 && cmp < 0) {
        if (bestIdx < 0 || compareScalars(cand, bestVal) > 0) {
          bestIdx = i
          bestVal = cand
        }
      } else if (matchMode === 1 && cmp > 0) {
        if (bestIdx < 0 || compareScalars(cand, bestVal) < 0) {
          bestIdx = i
          bestVal = cand
        }
      }
    }
    return bestIdx >= 0 ? returnAt(bestIdx) : notFound()
  }

  throw makeError(FORMULA_ERRORS.VALUE)
}

function fnIndex(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 3)
  const targetVal = ctx.evaluateNode(args[0]!)
  const rawRow =
    args[1] && args[1].type !== 'empty' ? Math.trunc(toNumber(evalScalar(args[1], ctx))) : 0
  const hasColArg = args[2] !== undefined && args[2].type !== 'empty'
  const rawCol = hasColArg ? Math.trunc(toNumber(evalScalar(args[2], ctx))) : undefined

  if (rawRow < 0 || (rawCol !== undefined && rawCol < 0)) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }

  const singleArea = asSingleArea(targetVal)
  if (singleArea) {
    const bounds = ctx.resolveAreaBounds(singleArea)
    if (!bounds) throw makeError(FORMULA_ERRORS.REF)
    const rowCount = bounds.toRow - bounds.fromRow + 1
    const colCount = bounds.toCol - bounds.fromCol + 1

    let rIdx = rawRow
    let cIdx = rawCol
    if (cIdx === undefined) {
      if (rowCount === 1 && colCount > 1) {
        cIdx = rIdx
        rIdx = 1
      } else {
        cIdx = colCount === 1 ? 1 : 0
      }
    }

    if (rIdx > rowCount || cIdx > colCount) throw makeError(FORMULA_ERRORS.REF)
    const fromRow = rIdx === 0 ? bounds.fromRow : bounds.fromRow + rIdx - 1
    const toRow = rIdx === 0 ? bounds.toRow : fromRow
    const fromCol = cIdx === 0 ? bounds.fromCol : bounds.fromCol + cIdx - 1
    const toCol = cIdx === 0 ? bounds.toCol : fromCol

    return {
      kind: 'ref',
      areas: [{ sheetIdx: bounds.sheetIdx, fromRow, fromCol, toRow, toCol }]
    }
  }

  const matrix = evalValueToMatrix(targetVal, ctx)
  const rowCount = matrix.length
  const colCount = matrix[0]?.length ?? 0

  let rIdx = rawRow
  let cIdx = rawCol
  if (cIdx === undefined) {
    if (rowCount === 1 && colCount > 1) {
      cIdx = rIdx
      rIdx = 1
    } else {
      cIdx = colCount === 1 ? 1 : 0
    }
  }

  if (rIdx > rowCount || cIdx > colCount) throw makeError(FORMULA_ERRORS.REF)
  if (rIdx > 0 && cIdx > 0) {
    return matrix[rIdx - 1]?.[cIdx - 1] ?? null
  }
  if (rIdx === 0 && cIdx > 0) {
    return { kind: 'array', rows: matrix.map((r) => [r[cIdx - 1] ?? null]) }
  }
  if (rIdx > 0 && cIdx === 0) {
    return { kind: 'array', rows: [matrix[rIdx - 1] ?? []] }
  }
  return { kind: 'array', rows: matrix }
}

function fnMatch(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 3)
  const lookup = evalScalar(args[0], ctx)
  propagateIfError(lookup)
  const lookupMat = evalValueToMatrix(ctx.evaluateNode(args[1]!), ctx)
  const matchType =
    args[2] && args[2].type !== 'empty' ? Math.trunc(toNumber(evalScalar(args[2], ctx))) : 1

  const { values } = flatten1DVector(lookupMat)

  if (matchType === 0) {
    for (let i = 0; i < values.length; i++) {
      if (matchesLookupValue(values[i] ?? null, lookup, true)) {
        return i + 1
      }
    }
    throw makeError(FORMULA_ERRORS.NA)
  }

  if (matchType > 0) {
    let best = -1
    for (let i = 0; i < values.length; i++) {
      const cand = values[i] ?? null
      if (cand === null || isFormulaError(cand)) continue
      if (typeof cand !== typeof lookup) continue
      const cmp = compareScalars(cand, lookup)
      if (cmp <= 0) best = i
      else break
    }
    if (best < 0) throw makeError(FORMULA_ERRORS.NA)
    return best + 1
  }

  // matchType < 0: smallest value >= lookup in descending array.
  let best = -1
  for (let i = 0; i < values.length; i++) {
    const cand = values[i] ?? null
    if (cand === null || isFormulaError(cand)) continue
    if (typeof cand !== typeof lookup) continue
    const cmp = compareScalars(cand, lookup)
    if (cmp >= 0) best = i
    else break
  }
  if (best < 0) throw makeError(FORMULA_ERRORS.NA)
  return best + 1
}

function fnChoose(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2)
  const index = Math.trunc(toNumber(evalScalar(args[0], ctx)))
  if (index < 1 || index >= args.length) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }
  const chosen = args[index]!
  return chosen.type === 'empty' ? 0 : ctx.evaluateNode(chosen)
}

function fnRow(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 0, 1)
  if (args.length === 0 || args[0]!.type === 'empty') {
    return ctx.row + 1
  }
  const val = ctx.evaluateNode(args[0]!)
  const area = asSingleArea(val)
  if (!area) throw makeError(FORMULA_ERRORS.VALUE)
  const bounds = ctx.resolveAreaBounds(area)
  if (!bounds) throw makeError(FORMULA_ERRORS.REF)
  return bounds.fromRow + 1
}

function fnColumn(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 0, 1)
  if (args.length === 0 || args[0]!.type === 'empty') {
    return ctx.col + 1
  }
  const val = ctx.evaluateNode(args[0]!)
  const area = asSingleArea(val)
  if (!area) throw makeError(FORMULA_ERRORS.VALUE)
  const bounds = ctx.resolveAreaBounds(area)
  if (!bounds) throw makeError(FORMULA_ERRORS.REF)
  return bounds.fromCol + 1
}

function fnRows(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const val = ctx.evaluateNode(args[0]!)
  const area = asSingleArea(val)
  if (area) {
    const bounds = ctx.resolveAreaBounds(area)
    if (!bounds) throw makeError(FORMULA_ERRORS.REF)
    return bounds.toRow - bounds.fromRow + 1
  }
  const matrix = evalValueToMatrix(val, ctx)
  return matrix.length
}

function fnColumns(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const val = ctx.evaluateNode(args[0]!)
  const area = asSingleArea(val)
  if (area) {
    const bounds = ctx.resolveAreaBounds(area)
    if (!bounds) throw makeError(FORMULA_ERRORS.REF)
    return bounds.toCol - bounds.fromCol + 1
  }
  const matrix = evalValueToMatrix(val, ctx)
  return matrix[0]?.length ?? 0
}

// ===========================================================================
// Text Functions
// ===========================================================================

function fnConcat(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  const items = flattenEvalArgs(evalArgs(args, ctx), ctx)
  let out = ''
  for (const item of items) {
    out += toStringValue(item)
  }
  return out
}

function fnConcatenate(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1)
  let out = ''
  for (const node of args) {
    out += toStringValue(evalScalar(node, ctx))
  }
  return out
}

function fnTextJoin(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 3)
  const delimiter = toStringValue(evalScalar(args[0], ctx))
  const ignoreEmpty = toBoolean(evalScalar(args[1], ctx))
  const items = flattenEvalArgs(evalArgs(args.slice(2), ctx), ctx)
  const parts: string[] = []
  for (const item of items) {
    const text = toStringValue(item)
    if (ignoreEmpty && text === '') continue
    parts.push(text)
  }
  return parts.join(delimiter)
}

function fnLeft(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 2)
  const text = toStringValue(evalScalar(args[0], ctx))
  const count = args[1] && args[1].type !== 'empty' ? Math.trunc(toNumber(evalScalar(args[1], ctx))) : 1
  if (count < 0) throw makeError(FORMULA_ERRORS.VALUE)
  return text.slice(0, count)
}

function fnRight(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 2)
  const text = toStringValue(evalScalar(args[0], ctx))
  const count = args[1] && args[1].type !== 'empty' ? Math.trunc(toNumber(evalScalar(args[1], ctx))) : 1
  if (count < 0) throw makeError(FORMULA_ERRORS.VALUE)
  return count === 0 ? '' : text.slice(-count)
}

function fnMid(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 3, 3)
  const text = toStringValue(evalScalar(args[0], ctx))
  const start = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  const count = Math.trunc(toNumber(evalScalar(args[2], ctx)))
  if (start < 1 || count < 0) throw makeError(FORMULA_ERRORS.VALUE)
  return text.slice(start - 1, start - 1 + count)
}

function fnLen(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  return toStringValue(evalScalar(args[0], ctx)).length
}

function fnTrim(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const text = toStringValue(evalScalar(args[0], ctx))
  return text.replace(/^ +| +$/g, '').replace(/ {2,}/g, ' ')
}

function fnLower(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  return toStringValue(evalScalar(args[0], ctx)).toLowerCase()
}

function fnUpper(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  return toStringValue(evalScalar(args[0], ctx)).toUpperCase()
}

function fnProper(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const text = toStringValue(evalScalar(args[0], ctx)).toLowerCase()
  return text.replace(/(^|[^a-z])([a-z])/g, (_, sep: string, ch: string) => sep + ch.toUpperCase())
}

function fnFind(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 3)
  const findText = toStringValue(evalScalar(args[0], ctx))
  const withinText = toStringValue(evalScalar(args[1], ctx))
  const startNum =
    args[2] && args[2].type !== 'empty' ? Math.trunc(toNumber(evalScalar(args[2], ctx))) : 1
  if (startNum < 1 || startNum > withinText.length + 1) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }
  const idx = withinText.indexOf(findText, startNum - 1)
  if (idx < 0) throw makeError(FORMULA_ERRORS.VALUE)
  return idx + 1
}

function fnSearch(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 3)
  const findText = toStringValue(evalScalar(args[0], ctx))
  const withinText = toStringValue(evalScalar(args[1], ctx))
  const startNum =
    args[2] && args[2].type !== 'empty' ? Math.trunc(toNumber(evalScalar(args[2], ctx))) : 1
  if (startNum < 1 || startNum > withinText.length + 1) {
    throw makeError(FORMULA_ERRORS.VALUE)
  }
  const slice = withinText.slice(startNum - 1)
  if (hasWildcard(findText)) {
    const regex = wildcardToRegex(findText, false)
    const match = regex.exec(slice)
    if (!match) throw makeError(FORMULA_ERRORS.VALUE)
    return startNum + match.index
  }
  const idx = slice.toLowerCase().indexOf(findText.toLowerCase())
  if (idx < 0) throw makeError(FORMULA_ERRORS.VALUE)
  return startNum + idx
}

function fnSubstitute(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 3, 4)
  const text = toStringValue(evalScalar(args[0], ctx))
  const oldText = toStringValue(evalScalar(args[1], ctx))
  const newText = toStringValue(evalScalar(args[2], ctx))
  if (oldText === '') return text

  if (args.length === 4 && args[3]!.type !== 'empty') {
    const instance = Math.trunc(toNumber(evalScalar(args[3], ctx)))
    if (instance < 1) throw makeError(FORMULA_ERRORS.VALUE)
    let count = 0
    let from = 0
    while (from <= text.length) {
      const idx = text.indexOf(oldText, from)
      if (idx < 0) return text
      count++
      if (count === instance) {
        return text.slice(0, idx) + newText + text.slice(idx + oldText.length)
      }
      from = idx + oldText.length
    }
    return text
  }

  return text.split(oldText).join(newText)
}

function fnReplace(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 4, 4)
  const oldText = toStringValue(evalScalar(args[0], ctx))
  const start = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  const count = Math.trunc(toNumber(evalScalar(args[2], ctx)))
  const newText = toStringValue(evalScalar(args[3], ctx))
  if (start < 1 || count < 0) throw makeError(FORMULA_ERRORS.VALUE)
  return oldText.slice(0, start - 1) + newText + oldText.slice(start - 1 + count)
}

function fnValue(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const val = evalScalar(args[0], ctx)
  propagateIfError(val)
  if (typeof val === 'number') return val
  if (typeof val === 'boolean' || val === null) throw makeError(FORMULA_ERRORS.VALUE)
  const num = parseExcelNumberString(val)
  if (num !== null) return num
  // Fallback: try parsing date string to serial number
  try {
    return toDateSerial(val)
  } catch {
    throw makeError(FORMULA_ERRORS.VALUE)
  }
}

function fnText(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 2)
  const val = evalScalar(args[0], ctx)
  propagateIfError(val)
  const fmt = toStringValue(evalScalar(args[1], ctx))
  if (val === null) return formatExcelValue(0, fmt)
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE'
  if (typeof val === 'number') return formatExcelValue(val, fmt)
  const asNum = parseExcelNumberString(val)
  if (asNum !== null) return formatExcelValue(asNum, fmt)
  return formatExcelValue(val, fmt)
}

function fnRept(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 2)
  const text = toStringValue(evalScalar(args[0], ctx))
  const times = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  if (times < 0) throw makeError(FORMULA_ERRORS.VALUE)
  if (text.length * times > 32_767) throw makeError(FORMULA_ERRORS.VALUE)
  return text.repeat(times)
}

function fnExact(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 2)
  const a = toStringValue(evalScalar(args[0], ctx))
  const b = toStringValue(evalScalar(args[1], ctx))
  return a === b
}

function fnChar(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const code = Math.trunc(toNumber(evalScalar(args[0], ctx)))
  if (code < 1 || code > 255) throw makeError(FORMULA_ERRORS.VALUE)
  return String.fromCharCode(code)
}

function fnCode(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const text = toStringValue(evalScalar(args[0], ctx))
  if (text.length === 0) throw makeError(FORMULA_ERRORS.VALUE)
  return text.charCodeAt(0)
}

function fnClean(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const text = toStringValue(evalScalar(args[0], ctx))
  let out = ''
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) >= 32) out += text[i]!
  }
  return out
}

// ===========================================================================
// Date & Time Functions
// ===========================================================================

function fnDate(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 3, 3)
  let year = Math.trunc(toNumber(evalScalar(args[0], ctx)))
  const month = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  const day = Math.trunc(toNumber(evalScalar(args[2], ctx)))
  if (year < 0 || year >= 10_000) throw makeError(FORMULA_ERRORS.NUM)
  if (year < 1900) year += 1900

  const utc = new Date(Date.UTC(year, month - 1, day))
  const serial = datePartsToExcelSerial(
    utc.getUTCFullYear(),
    utc.getUTCMonth() + 1,
    utc.getUTCDate()
  )
  if (serial === null || serial < 0) throw makeError(FORMULA_ERRORS.NUM)
  return serial
}

function fnYear(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  return getDatePartsFromSerial(toDateSerial(evalScalar(args[0], ctx))).year
}

function fnMonth(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  return getDatePartsFromSerial(toDateSerial(evalScalar(args[0], ctx))).month
}

function fnDay(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  return getDatePartsFromSerial(toDateSerial(evalScalar(args[0], ctx))).day
}

function fnToday(args: readonly FormulaNode[]): EvalValue {
  requireArgCount(args, 0, 0)
  const now = new Date()
  const serial = datePartsToExcelSerial(now.getFullYear(), now.getMonth() + 1, now.getDate())
  if (serial === null) throw makeError(FORMULA_ERRORS.NUM)
  return serial
}

function fnNow(args: readonly FormulaNode[]): EvalValue {
  requireArgCount(args, 0, 0)
  const now = new Date()
  const serial = datePartsToExcelSerial(
    now.getFullYear(),
    now.getMonth() + 1,
    now.getDate(),
    now.getHours(),
    now.getMinutes(),
    now.getSeconds()
  )
  if (serial === null) throw makeError(FORMULA_ERRORS.NUM)
  return serial
}

function fnTime(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 3, 3)
  const h = Math.trunc(toNumber(evalScalar(args[0], ctx)))
  const m = Math.trunc(toNumber(evalScalar(args[1], ctx)))
  const s = Math.trunc(toNumber(evalScalar(args[2], ctx)))
  const totalSeconds = h * 3600 + m * 60 + s
  if (totalSeconds < 0) throw makeError(FORMULA_ERRORS.NUM)
  return (totalSeconds % 86_400) / 86_400
}

function fnHour(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  return getDatePartsFromSerial(toDateSerial(evalScalar(args[0], ctx))).hours
}

function fnMinute(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  return getDatePartsFromSerial(toDateSerial(evalScalar(args[0], ctx))).minutes
}

function fnSecond(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  return getDatePartsFromSerial(toDateSerial(evalScalar(args[0], ctx))).seconds
}

function fnDatedif(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 3, 3)
  const startSerial = Math.floor(toDateSerial(evalScalar(args[0], ctx)))
  const endSerial = Math.floor(toDateSerial(evalScalar(args[1], ctx)))
  const unit = toStringValue(evalScalar(args[2], ctx)).trim().toUpperCase()
  if (startSerial < 0 || endSerial < 0 || startSerial > endSerial) {
    throw makeError(FORMULA_ERRORS.NUM)
  }

  const s = excelSerialToDateParts(startSerial, false)
  const e = excelSerialToDateParts(endSerial, false)

  switch (unit) {
    case 'D':
      return endSerial - startSerial
    case 'Y': {
      let years = e.year - s.year
      if (e.month < s.month || (e.month === s.month && e.day < s.day)) {
        years--
      }
      return Math.max(0, years)
    }
    case 'M': {
      let months = (e.year - s.year) * 12 + (e.month - s.month)
      if (e.day < s.day) months--
      return Math.max(0, months)
    }
    case 'YM': {
      let months = (e.year - s.year) * 12 + (e.month - s.month)
      if (e.day < s.day) months--
      return Math.max(0, months) % 12
    }
    case 'MD': {
      if (e.day >= s.day) return e.day - s.day
      const prevMonth = e.month === 1 ? 12 : e.month - 1
      const prevYear = e.month === 1 ? e.year - 1 : e.year
      const prevDays = daysInMonth(prevYear, prevMonth)
      return prevDays - s.day + e.day
    }
    case 'YD': {
      const sameYearEnd = datePartsToExcelSerial(s.year, e.month, e.day)
      const startRef = datePartsToExcelSerial(s.year, s.month, s.day)
      if (sameYearEnd === null || startRef === null) throw makeError(FORMULA_ERRORS.NUM)
      if (sameYearEnd >= startRef) return sameYearEnd - startRef
      const nextYearEnd = datePartsToExcelSerial(s.year + 1, e.month, e.day)
      if (nextYearEnd === null) throw makeError(FORMULA_ERRORS.NUM)
      return nextYearEnd - startRef
    }
    default:
      throw makeError(FORMULA_ERRORS.NUM)
  }
}

function addMonthsToSerial(serial: number, months: number, endOfMonth: boolean): number {
  const parts = getDatePartsFromSerial(Math.floor(serial))
  const totalMonths = parts.year * 12 + (parts.month - 1) + Math.trunc(months)
  const targetYear = Math.floor(totalMonths / 12)
  const targetMonth = ((totalMonths % 12) + 12) % 12 + 1
  const maxDay = daysInMonth(targetYear, targetMonth)
  const targetDay = endOfMonth ? maxDay : Math.min(parts.day, maxDay)
  const result = datePartsToExcelSerial(targetYear, targetMonth, targetDay)
  if (result === null || result < 0) throw makeError(FORMULA_ERRORS.NUM)
  return result
}

function fnEdate(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 2)
  const serial = toDateSerial(evalScalar(args[0], ctx))
  const months = toNumber(evalScalar(args[1], ctx))
  return addMonthsToSerial(serial, months, false)
}

function fnEomonth(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 2)
  const serial = toDateSerial(evalScalar(args[0], ctx))
  const months = toNumber(evalScalar(args[1], ctx))
  return addMonthsToSerial(serial, months, true)
}

function fnWeekday(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 2)
  const serial = toDateSerial(evalScalar(args[0], ctx))
  const retType =
    args[1] && args[1].type !== 'empty' ? Math.trunc(toNumber(evalScalar(args[1], ctx))) : 1
  const dow = getDatePartsFromSerial(serial).dayOfWeek // 0=Sun..6=Sat

  switch (retType) {
    case 1:
    case 17:
      return dow + 1 // Sun=1..Sat=7
    case 2:
    case 11:
      return dow === 0 ? 7 : dow // Mon=1..Sun=7
    case 3:
      return dow === 0 ? 6 : dow - 1 // Mon=0..Sun=6
    case 12:
      return ((dow + 5) % 7) + 1 // Tue=1..Mon=7
    case 13:
      return ((dow + 4) % 7) + 1 // Wed=1..Tue=7
    case 14:
      return ((dow + 3) % 7) + 1 // Thu=1..Wed=7
    case 15:
      return ((dow + 2) % 7) + 1 // Fri=1..Thu=7
    case 16:
      return ((dow + 1) % 7) + 1 // Sat=1..Fri=7
    default:
      throw makeError(FORMULA_ERRORS.NUM)
  }
}

function fnNetworkdays(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2, 3)
  const start = Math.floor(toDateSerial(evalScalar(args[0], ctx)))
  const end = Math.floor(toDateSerial(evalScalar(args[1], ctx)))
  if (start < 0 || end < 0) throw makeError(FORMULA_ERRORS.NUM)

  const holidays = new Set<number>()
  if (args[2] && args[2].type !== 'empty') {
    const items = flattenEvalArgs([ctx.evaluateNode(args[2])], ctx)
    for (const item of items) {
      if (item === null) continue
      holidays.add(Math.floor(toDateSerial(item)))
    }
  }

  const sign = start <= end ? 1 : -1
  const lo = Math.min(start, end)
  const hi = Math.max(start, end)
  // Guard against absurdly huge date spans
  if (hi - lo > 400_000) throw makeError(FORMULA_ERRORS.NUM)

  let workdays = 0
  for (let d = lo; d <= hi; d++) {
    const dow = excelSerialToDateParts(d, false).dayOfWeek
    if (dow !== 0 && dow !== 6 && !holidays.has(d)) {
      workdays++
    }
  }
  return sign * workdays
}

// ===========================================================================
// Information Functions
// ===========================================================================

function fnIsBlank(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const val = evalScalarSafely(args[0]!, ctx)
  return val === null
}

function fnIsError(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const val = evalScalarSafely(args[0]!, ctx)
  return isFormulaError(val)
}

function fnIsErr(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const val = evalScalarSafely(args[0]!, ctx)
  return isFormulaError(val) && val.code !== FORMULA_ERRORS.NA
}

function fnIsNa(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const val = evalScalarSafely(args[0]!, ctx)
  return isFormulaError(val) && val.code === FORMULA_ERRORS.NA
}

function fnIsNumber(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const val = evalScalarSafely(args[0]!, ctx)
  return typeof val === 'number'
}

function fnIsText(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const val = evalScalarSafely(args[0]!, ctx)
  return typeof val === 'string'
}

function fnIsLogical(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const val = evalScalarSafely(args[0]!, ctx)
  return typeof val === 'boolean'
}

function fnN(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const val = evalScalar(args[0], ctx)
  propagateIfError(val)
  if (typeof val === 'number') return val
  if (typeof val === 'boolean') return val ? 1 : 0
  return 0
}

function fnNa(args: readonly FormulaNode[]): EvalValue {
  requireArgCount(args, 0, 0)
  throw makeError(FORMULA_ERRORS.NA)
}

function fnType(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 1)
  const raw = evalSafely(args[0]!, ctx)
  if (isArrayValue(raw)) return 64
  const val = isRefValue(raw) ? resolveScalarSafely(raw, ctx) : raw
  if (isOmittedValue(val) || val === null || typeof val === 'number') return 1
  if (typeof val === 'string') return 2
  if (typeof val === 'boolean') return 4
  if (isFormulaError(val)) return 16
  return 1
}

// ===========================================================================
// Financial Functions
// ===========================================================================

function fnPmt(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 3, 5)
  const rate = toNumber(evalScalar(args[0], ctx))
  const nper = toNumber(evalScalar(args[1], ctx))
  const pv = toNumber(evalScalar(args[2], ctx))
  const fv = args[3] && args[3].type !== 'empty' ? toNumber(evalScalar(args[3], ctx)) : 0
  const type = args[4] && args[4].type !== 'empty' ? toNumber(evalScalar(args[4], ctx)) : 0

  if (nper === 0) throw makeError(FORMULA_ERRORS.DIV0)
  if (rate === 0) return checkFiniteNumber(-(pv + fv) / nper)
  const pvif = Math.pow(1 + rate, nper)
  const denom = (1 + rate * type) * (pvif - 1)
  if (denom === 0) throw makeError(FORMULA_ERRORS.DIV0)
  return checkFiniteNumber((-rate * (pv * pvif + fv)) / denom)
}

function fnFv(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 3, 5)
  const rate = toNumber(evalScalar(args[0], ctx))
  const nper = toNumber(evalScalar(args[1], ctx))
  const pmt = toNumber(evalScalar(args[2], ctx))
  const pv = args[3] && args[3].type !== 'empty' ? toNumber(evalScalar(args[3], ctx)) : 0
  const type = args[4] && args[4].type !== 'empty' ? toNumber(evalScalar(args[4], ctx)) : 0

  if (rate === 0) return checkFiniteNumber(-(pv + pmt * nper))
  const pvif = Math.pow(1 + rate, nper)
  return checkFiniteNumber(-(pv * pvif + (pmt * (1 + rate * type) * (pvif - 1)) / rate))
}

function fnPv(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 3, 5)
  const rate = toNumber(evalScalar(args[0], ctx))
  const nper = toNumber(evalScalar(args[1], ctx))
  const pmt = toNumber(evalScalar(args[2], ctx))
  const fv = args[3] && args[3].type !== 'empty' ? toNumber(evalScalar(args[3], ctx)) : 0
  const type = args[4] && args[4].type !== 'empty' ? toNumber(evalScalar(args[4], ctx)) : 0

  if (rate === 0) return checkFiniteNumber(-(fv + pmt * nper))
  const pvif = Math.pow(1 + rate, nper)
  if (pvif === 0) throw makeError(FORMULA_ERRORS.DIV0)
  return checkFiniteNumber(-(fv + (pmt * (1 + rate * type) * (pvif - 1)) / rate) / pvif)
}

function fnNpv(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 2)
  const rate = toNumber(evalScalar(args[0], ctx))
  if (rate === -1) throw makeError(FORMULA_ERRORS.DIV0)
  const cashFlows = collectNumericArgs(evalArgs(args.slice(1), ctx), ctx)
  let total = 0
  for (let i = 0; i < cashFlows.length; i++) {
    total += cashFlows[i]! / Math.pow(1 + rate, i + 1)
  }
  return checkFiniteNumber(total)
}

function fnIrr(args: readonly FormulaNode[], ctx: EvalContext): EvalValue {
  requireArgCount(args, 1, 2)
  const cashFlows = collectNumericArgs([ctx.evaluateNode(args[0]!)], ctx)
  const guess = args[1] && args[1].type !== 'empty' ? toNumber(evalScalar(args[1], ctx)) : 0.1

  let hasPos = false
  let hasNeg = false
  for (const cf of cashFlows) {
    if (cf > 0) hasPos = true
    if (cf < 0) hasNeg = true
  }
  if (!hasPos || !hasNeg) throw makeError(FORMULA_ERRORS.NUM)

  const npvAt = (r: number): number => {
    let sum = 0
    for (let i = 0; i < cashFlows.length; i++) {
      sum += cashFlows[i]! / Math.pow(1 + r, i)
    }
    return sum
  }

  const dNpvAt = (r: number): number => {
    let sum = 0
    for (let i = 1; i < cashFlows.length; i++) {
      sum -= (i * cashFlows[i]!) / Math.pow(1 + r, i + 1)
    }
    return sum
  }

  // Newton-Raphson iterations from guess
  let rate = guess
  for (let iter = 0; iter < 100; iter++) {
    if (rate <= -1) break
    const f = npvAt(rate)
    if (Math.abs(f) < 1e-10) return checkFiniteNumber(rate)
    const df = dNpvAt(rate)
    if (!Number.isFinite(df) || Math.abs(df) < 1e-14) break
    const next = rate - f / df
    if (!Number.isFinite(next)) break
    if (Math.abs(next - rate) < 1e-10) return checkFiniteNumber(next)
    rate = next
  }

  // Fallback: bracket search + bisection over (-0.99, 10]
  const grid = [-0.99, -0.9, -0.5, -0.2, 0, 0.1, 0.25, 0.5, 1, 2, 5, 10]
  for (let g = 0; g < grid.length - 1; g++) {
    let lo = grid[g]!
    let hi = grid[g + 1]!
    let fLo = npvAt(lo)
    const fHi = npvAt(hi)
    if (Math.abs(fLo) < 1e-10) return checkFiniteNumber(lo)
    if (Math.abs(fHi) < 1e-10) return checkFiniteNumber(hi)
    if (fLo * fHi < 0) {
      for (let iter = 0; iter < 100; iter++) {
        const mid = (lo + hi) / 2
        const fMid = npvAt(mid)
        if (Math.abs(fMid) < 1e-10 || Math.abs(hi - lo) < 1e-12) {
          return checkFiniteNumber(mid)
        }
        if (fLo * fMid < 0) {
          hi = mid
        } else {
          lo = mid
          fLo = fMid
        }
      }
      return checkFiniteNumber((lo + hi) / 2)
    }
  }

  throw makeError(FORMULA_ERRORS.NUM)
}

// ===========================================================================
// Function Registry
// ===========================================================================

export const FORMULA_FUNCTIONS: Readonly<Record<string, FormulaFunctionHandler>> = {
  // Math & Trig / Statistical
  SUM: fnSum,
  SUMIF: fnSumIf,
  SUMIFS: fnSumIfs,
  SUMPRODUCT: fnSumProduct,
  AVERAGE: fnAverage,
  AVERAGEIF: fnAverageIf,
  AVERAGEIFS: fnAverageIfs,
  MIN: fnMin,
  MAX: fnMax,
  COUNT: fnCount,
  COUNTA: fnCountA,
  COUNTBLANK: fnCountBlank,
  COUNTIF: fnCountIf,
  COUNTIFS: fnCountIfs,
  ROUND: fnRound,
  ROUNDUP: fnRoundUp,
  ROUNDDOWN: fnRoundDown,
  INT: fnInt,
  TRUNC: fnTrunc,
  ABS: fnAbs,
  MOD: fnMod,
  POWER: fnPower,
  SQRT: fnSqrt,
  EXP: fnExp,
  LN: fnLn,
  LOG: fnLog,
  LOG10: fnLog10,
  PI: fnPi,
  SIGN: fnSign,
  CEILING: fnCeiling,
  'CEILING.MATH': fnCeiling,
  FLOOR: fnFloor,
  'FLOOR.MATH': fnFloor,
  PRODUCT: fnProduct,
  MEDIAN: fnMedian,
  STDEV: fnStdevS,
  'STDEV.S': fnStdevS,
  'STDEV.P': fnStdevP,
  STDEVP: fnStdevP,
  VAR: fnVarS,
  'VAR.S': fnVarS,
  'VAR.P': fnVarP,
  VARP: fnVarP,

  // Logical
  IF: fnIf,
  IFS: fnIfs,
  IFERROR: fnIfError,
  IFNA: fnIfNa,
  AND: fnAnd,
  OR: fnOr,
  NOT: fnNot,
  XOR: fnXor,
  TRUE: fnTrue,
  FALSE: fnFalse,
  SWITCH: fnSwitch,

  // Lookup & Reference
  VLOOKUP: fnVlookup,
  HLOOKUP: fnHlookup,
  XLOOKUP: fnXlookup,
  INDEX: fnIndex,
  MATCH: fnMatch,
  CHOOSE: fnChoose,
  ROW: fnRow,
  COLUMN: fnColumn,
  ROWS: fnRows,
  COLUMNS: fnColumns,

  // Text
  CONCAT: fnConcat,
  CONCATENATE: fnConcatenate,
  TEXTJOIN: fnTextJoin,
  LEFT: fnLeft,
  RIGHT: fnRight,
  MID: fnMid,
  LEN: fnLen,
  TRIM: fnTrim,
  LOWER: fnLower,
  UPPER: fnUpper,
  PROPER: fnProper,
  FIND: fnFind,
  SEARCH: fnSearch,
  SUBSTITUTE: fnSubstitute,
  REPLACE: fnReplace,
  VALUE: fnValue,
  TEXT: fnText,
  REPT: fnRept,
  EXACT: fnExact,
  CHAR: fnChar,
  CODE: fnCode,
  CLEAN: fnClean,

  // Date & Time
  DATE: fnDate,
  YEAR: fnYear,
  MONTH: fnMonth,
  DAY: fnDay,
  TODAY: fnToday,
  NOW: fnNow,
  DATEDIF: fnDatedif,
  EDATE: fnEdate,
  EOMONTH: fnEomonth,
  WEEKDAY: fnWeekday,
  NETWORKDAYS: fnNetworkdays,
  TIME: fnTime,
  HOUR: fnHour,
  MINUTE: fnMinute,
  SECOND: fnSecond,

  // Information
  ISBLANK: fnIsBlank,
  ISERROR: fnIsError,
  ISERR: fnIsErr,
  ISNA: fnIsNa,
  ISNUMBER: fnIsNumber,
  ISTEXT: fnIsText,
  ISLOGICAL: fnIsLogical,
  N: fnN,
  NA: fnNa,
  TYPE: fnType,

  // Financial
  PMT: fnPmt,
  FV: fnFv,
  PV: fnPv,
  NPV: fnNpv,
  IRR: fnIrr,

  // Extended Excel function library
  ...EXTRA_FORMULA_FUNCTIONS
}

// Keep unused import warning away if needed
export { OMITTED_VALUE }
