/**
 * Core types for the native TypeScript Excel formula parser and evaluator:
 * AST nodes, Excel error values, reference/range descriptors, and evaluation context.
 */

export const FORMULA_ERRORS = {
  DIV0: '#DIV/0!',
  NA: '#N/A',
  NAME: '#NAME?',
  NULL: '#NULL!',
  NUM: '#NUM!',
  REF: '#REF!',
  VALUE: '#VALUE!',
  CALC: '#CALC!',
  CYCLE: '#CYCLE!',
  ERROR: '#ERROR!'
} as const

export type FormulaErrorCode = (typeof FORMULA_ERRORS)[keyof typeof FORMULA_ERRORS] | `#${string}`

export const ERROR_CODE_RE = /^(?:#N\/A|#[A-Z0-9/]+[!?])$/

export class FormulaError extends Error {
  readonly code: FormulaErrorCode

  constructor(code: FormulaErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'FormulaError'
    this.code = code
  }
}

export class CycleDetectedError extends Error {
  readonly originKey: string

  constructor(originKey: string) {
    super(FORMULA_ERRORS.CYCLE)
    this.name = 'CycleDetectedError'
    this.originKey = originKey
  }
}

export function isFormulaError(value: unknown): value is FormulaError {
  return value instanceof FormulaError
}

export function makeError(code: FormulaErrorCode): FormulaError {
  return new FormulaError(code)
}

/** Scalar value inside the formula evaluator (empty cell is `null`). */
export type ScalarValue = number | string | boolean | null | FormulaError

/** A single resolved or lazy cell/range reference (0-based inclusive bounds, null = unbounded). */
export interface RangeArea {
  sheetIdx: number
  fromRow: number | null
  fromCol: number | null
  toRow: number | null
  toCol: number | null
}

export interface RefValue {
  readonly kind: 'ref'
  readonly areas: readonly RangeArea[]
}

export interface ArrayValue {
  readonly kind: 'array'
  readonly rows: readonly (readonly ScalarValue[])[]
}

/** Omitted function argument (e.g. `IF(TRUE, , 1)`). */
export interface OmittedValue {
  readonly kind: 'omitted'
}

export const OMITTED_VALUE: OmittedValue = { kind: 'omitted' }

export type EvalValue = ScalarValue | RefValue | ArrayValue | OmittedValue

export function isRefValue(v: EvalValue): v is RefValue {
  return typeof v === 'object' && v !== null && 'kind' in v && v.kind === 'ref'
}

export function isArrayValue(v: EvalValue): v is ArrayValue {
  return typeof v === 'object' && v !== null && 'kind' in v && v.kind === 'array'
}

export function isOmittedValue(v: EvalValue): v is OmittedValue {
  return typeof v === 'object' && v !== null && 'kind' in v && v.kind === 'omitted'
}

// ---------------------------------------------------------------------------
// AST Nodes
// ---------------------------------------------------------------------------

export type UnaryOperator = '+' | '-'
export type BinaryOperator =
  | '^'
  | '*'
  | '/'
  | '+'
  | '-'
  | '&'
  | '='
  | '<>'
  | '<'
  | '<='
  | '>'
  | '>='

export type FormulaNode =
  | { type: 'number'; value: number }
  | { type: 'string'; value: string }
  | { type: 'boolean'; value: boolean }
  | { type: 'error'; code: FormulaErrorCode }
  | { type: 'empty' }
  | { type: 'name'; name: string; sheet?: string }
  | { type: 'structuredRef'; tableName?: string; spec: string }
  | { type: 'cell'; sheet?: string; sheetEnd?: string; row: number; col: number }
  | { type: 'colRef'; sheet?: string; sheetEnd?: string; col: number }
  | { type: 'rowRef'; sheet?: string; sheetEnd?: string; row: number }
  | { type: 'range'; left: FormulaNode; right: FormulaNode }
  | { type: 'intersect'; left: FormulaNode; right: FormulaNode }
  | { type: 'union'; items: FormulaNode[] }
  | { type: 'unary'; op: UnaryOperator; operand: FormulaNode }
  | { type: 'percent'; operand: FormulaNode }
  | { type: 'binary'; op: BinaryOperator; left: FormulaNode; right: FormulaNode }
  | { type: 'call'; name: string; args: FormulaNode[] }
  | { type: 'array'; rows: FormulaNode[][] }

export interface SheetBounds {
  maxRow: number
  maxCol: number
}

export interface EvalContext {
  readonly sheetIdx: number
  readonly row: number
  readonly col: number
  readonly depth: number
  readonly maxRangeCells: number
  readonly arrayMode?: boolean
  resolveSheetIndex(sheetName: string | undefined): number
  getSheetBounds(sheetIdx: number): SheetBounds
  resolveCell(sheetIdx: number, row: number, col: number): ScalarValue
  resolveDefinedName?(name: string, sheetName: string | undefined): EvalValue
  resolveStructuredRef?(tableName: string | undefined, spec: string): EvalValue
  getLexicalBinding?(name: string): EvalValue | undefined
  withLexicalBinding?<T>(name: string, value: EvalValue, fn: () => T): T
  withArrayMode?<T>(enabled: boolean, fn: () => T): T
  isRowHidden?(sheetIdx: number, row: number, includeManualHidden: boolean): boolean
  getCellFormula?(sheetIdx: number, row: number, col: number): string | undefined
  evaluateNode(node: FormulaNode): EvalValue
  resolveToScalar(value: EvalValue): ScalarValue
  resolveAreaToMatrix(area: RangeArea): ScalarValue[][]
  resolveAreaBounds(area: RangeArea): {
    sheetIdx: number
    fromRow: number
    fromCol: number
    toRow: number
    toCol: number
  } | null
}
