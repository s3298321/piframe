/**
 * Zero-dependency Excel formula lexer and recursive-descent parser.
 *
 * Operator precedence (lowest to highest, matching Excel):
 *   1. Comparisons: = <> < <= > >=
 *   2. Concatenation: &
 *   3. Addition / Subtraction: + -
 *   4. Multiplication / Division: * /
 *   5. Exponentiation: ^
 *   6. Percent (postfix): %
 *   7. Unary: + -
 *   8. Range: :  (and parenthesized union: (A1:A2, B1:B2))
 *   9. Primary: literals, cell/col/row refs, sheet prefixes, function calls, arrays, (expr)
 */

import { colLettersToIndex } from './refs'
import {
  type BinaryOperator,
  ERROR_CODE_RE,
  FORMULA_ERRORS,
  type FormulaErrorCode,
  type FormulaNode,
  makeError
} from './formula-types'

const MAX_EXCEL_ROW = 1_048_576
const MAX_EXCEL_COL = 16_383 // XFD (0-based)
const MAX_PARSE_DEPTH = 256
const CELL_TOKEN_RE = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d*)$/
const COL_TOKEN_RE = /^\$([A-Za-z]{1,3})$/
const ROW_TOKEN_RE = /^\$([1-9]\d*)$/
const PLAIN_COL_RE = /^[A-Za-z]{1,3}$/

type TokenKind =
  | 'number'
  | 'string'
  | 'boolean'
  | 'error'
  | 'sheet'
  | 'cell'
  | 'colRef'
  | 'rowRef'
  | 'ident'
  | 'op'
  | 'lparen'
  | 'rparen'
  | 'lbrace'
  | 'rbrace'
  | 'comma'
  | 'semi'
  | 'colon'
  | 'percent'
  | 'eof'

interface Token {
  kind: TokenKind
  text: string
  numValue?: number
  boolValue?: boolean
  row?: number
  col?: number
  pos: number
}

const AST_CACHE_LIMIT = 2048
const astCache = new Map<string, FormulaNode>()

/** Parse an Excel formula expression (without leading '=') into an AST. */
export function parseFormula(expression: string): FormulaNode {
  const cached = astCache.get(expression)
  if (cached) return cached

  const tokens = tokenizeFormula(expression)
  const parser = new FormulaParser(tokens)
  const ast = parser.parse()

  if (astCache.size >= AST_CACHE_LIMIT) {
    const firstKey = astCache.keys().next().value
    if (firstKey !== undefined) astCache.delete(firstKey)
  }
  astCache.set(expression, ast)
  return ast
}

function tokenizeFormula(input: string): Token[] {
  const tokens: Token[] = []
  const len = input.length
  let i = 0

  while (i < len) {
    const ch = input[i]!

    // Skip whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++
      continue
    }

    // String literal "..." with "" escape
    if (ch === '"') {
      const start = i
      i++
      let value = ''
      let closed = false
      while (i < len) {
        const c = input[i]!
        if (c === '"') {
          if (input[i + 1] === '"') {
            value += '"'
            i += 2
            continue
          }
          i++
          closed = true
          break
        }
        value += c
        i++
      }
      if (!closed) {
        throw makeError(FORMULA_ERRORS.ERROR)
      }
      tokens.push({ kind: 'string', text: value, pos: start })
      continue
    }

    // Quoted sheet name: 'My Sheet'! with '' escape
    if (ch === "'") {
      const start = i
      i++
      let name = ''
      let closed = false
      while (i < len) {
        const c = input[i]!
        if (c === "'") {
          if (input[i + 1] === "'") {
            name += "'"
            i += 2
            continue
          }
          i++
          closed = true
          break
        }
        name += c
        i++
      }
      if (!closed || input[i] !== '!') {
        throw makeError(FORMULA_ERRORS.ERROR)
      }
      i++ // consume '!'
      tokens.push({ kind: 'sheet', text: name, pos: start })
      continue
    }

    // Error literal: #DIV/0!, #N/A, #NAME?, #NULL!, #NUM!, #REF!, #VALUE!, #CYCLE!
    if (ch === '#') {
      const start = i
      i++
      while (i < len && /[A-Za-z0-9/_!?]/.test(input[i]!)) {
        const c = input[i]!
        i++
        if (c === '!' || c === '?') break
      }
      const raw = input.slice(start, i).toUpperCase()
      if (raw === '#N/A' || ERROR_CODE_RE.test(raw)) {
        tokens.push({ kind: 'error', text: raw, pos: start })
        continue
      }
      throw makeError(FORMULA_ERRORS.ERROR)
    }

    // Number literal (integer, decimal, scientific notation)
    if (isDigit(ch) || (ch === '.' && i + 1 < len && isDigit(input[i + 1]!))) {
      const start = i
      while (i < len && isDigit(input[i]!)) i++
      if (i < len && input[i] === '.') {
        i++
        while (i < len && isDigit(input[i]!)) i++
      }
      if (i < len && (input[i] === 'e' || input[i] === 'E')) {
        const expStart = i
        i++
        if (i < len && (input[i] === '+' || input[i] === '-')) i++
        const digitsStart = i
        while (i < len && isDigit(input[i]!)) i++
        if (i === digitsStart) {
          // Not a valid exponent, rewind to before 'e'
          i = expStart
        }
      }
      const raw = input.slice(start, i)
      const numValue = Number(raw)
      if (!Number.isFinite(numValue)) {
        throw makeError(FORMULA_ERRORS.NUM)
      }
      tokens.push({ kind: 'number', text: raw, numValue, pos: start })
      continue
    }

    // Two-character comparison operators: <>, <=, >=
    const two = input.slice(i, i + 2)
    if (two === '<>' || two === '<=' || two === '>=') {
      tokens.push({ kind: 'op', text: two, pos: i })
      i += 2
      continue
    }

    // Single-character operators and delimiters
    if (
      ch === '+' ||
      ch === '-' ||
      ch === '*' ||
      ch === '/' ||
      ch === '^' ||
      ch === '&' ||
      ch === '=' ||
      ch === '<' ||
      ch === '>'
    ) {
      tokens.push({ kind: 'op', text: ch, pos: i })
      i++
      continue
    }
    if (ch === '%') {
      tokens.push({ kind: 'percent', text: '%', pos: i })
      i++
      continue
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen', text: '(', pos: i })
      i++
      continue
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', text: ')', pos: i })
      i++
      continue
    }
    if (ch === '{') {
      tokens.push({ kind: 'lbrace', text: '{', pos: i })
      i++
      continue
    }
    if (ch === '}') {
      tokens.push({ kind: 'rbrace', text: '}', pos: i })
      i++
      continue
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma', text: ',', pos: i })
      i++
      continue
    }
    if (ch === ';') {
      tokens.push({ kind: 'semi', text: ';', pos: i })
      i++
      continue
    }
    if (ch === ':') {
      tokens.push({ kind: 'colon', text: ':', pos: i })
      i++
      continue
    }

    // Identifier, cell reference, anchored col/row reference, boolean, or unquoted sheet prefix
    if (isIdentStart(ch)) {
      const start = i
      i++
      while (i < len && isIdentPart(input[i]!)) i++
      const raw = input.slice(start, i)

      // Unquoted sheet prefix: Sheet2!
      if (i < len && input[i] === '!') {
        i++
        tokens.push({ kind: 'sheet', text: raw, pos: start })
        continue
      }

      // If immediately followed by '(', it is ALWAYS a function call identifier (e.g. LOG10(, TRUE() )
      if (i < len && input[i] === '(') {
        tokens.push({ kind: 'ident', text: raw, pos: start })
        continue
      }

      // Boolean literals
      const upper = raw.toUpperCase()
      if (upper === 'TRUE' || upper === 'FALSE') {
        tokens.push({
          kind: 'boolean',
          text: upper,
          boolValue: upper === 'TRUE',
          pos: start
        })
        continue
      }

      // Cell reference (e.g. A1, $A$1, AA10)
      const cellMatch = CELL_TOKEN_RE.exec(raw)
      if (cellMatch) {
        const col = colLettersToIndex(cellMatch[2]!)
        const rowNum = Number(cellMatch[4]!)
        if (col >= 0 && col <= MAX_EXCEL_COL && rowNum >= 1 && rowNum <= MAX_EXCEL_ROW) {
          tokens.push({ kind: 'cell', text: raw, row: rowNum - 1, col, pos: start })
          continue
        }
      }

      // Anchored whole-column reference ($A, $AA)
      const colMatch = COL_TOKEN_RE.exec(raw)
      if (colMatch) {
        const col = colLettersToIndex(colMatch[1]!)
        if (col >= 0 && col <= MAX_EXCEL_COL) {
          tokens.push({ kind: 'colRef', text: raw, col, pos: start })
          continue
        }
      }

      // Anchored whole-row reference ($1, $10)
      const rowMatch = ROW_TOKEN_RE.exec(raw)
      if (rowMatch) {
        const rowNum = Number(rowMatch[1]!)
        if (rowNum >= 1 && rowNum <= MAX_EXCEL_ROW) {
          tokens.push({ kind: 'rowRef', text: raw, row: rowNum - 1, pos: start })
          continue
        }
      }

      tokens.push({ kind: 'ident', text: raw, pos: start })
      continue
    }

    throw makeError(FORMULA_ERRORS.ERROR)
  }

  tokens.push({ kind: 'eof', text: '', pos: len })
  return tokens
}

class FormulaParser {
  private readonly tokens: Token[]
  private pos = 0
  private depth = 0

  constructor(tokens: Token[]) {
    this.tokens = tokens
  }

  private enterDepth(): void {
    this.depth++
    if (this.depth > MAX_PARSE_DEPTH) {
      throw makeError(FORMULA_ERRORS.ERROR)
    }
  }

  private leaveDepth(): void {
    this.depth--
  }

  parse(): FormulaNode {
    if (this.peek().kind === 'eof') {
      throw makeError(FORMULA_ERRORS.ERROR)
    }
    const expr = this.parseComparison()
    if (this.peek().kind !== 'eof') {
      throw makeError(FORMULA_ERRORS.ERROR)
    }
    return expr
  }

  private peek(offset = 0): Token {
    return this.tokens[this.pos + offset] ?? this.tokens[this.tokens.length - 1]!
  }

  private consume(): Token {
    const tok = this.tokens[this.pos]!
    if (this.pos < this.tokens.length - 1) this.pos++
    return tok
  }

  private matchOp(...ops: string[]): Token | null {
    const tok = this.peek()
    if (tok.kind === 'op' && ops.includes(tok.text)) {
      return this.consume()
    }
    return null
  }

  private expect(kind: TokenKind): Token {
    const tok = this.peek()
    if (tok.kind !== kind) {
      throw makeError(FORMULA_ERRORS.ERROR)
    }
    return this.consume()
  }

  // 1. Comparisons: = <> < <= > >=
  private parseComparison(): FormulaNode {
    let left = this.parseConcat()
    while (true) {
      const opTok = this.matchOp('=', '<>', '<', '<=', '>', '>=')
      if (!opTok) break
      const right = this.parseConcat()
      left = { type: 'binary', op: opTok.text as BinaryOperator, left, right }
    }
    return left
  }

  // 2. Concatenation: &
  private parseConcat(): FormulaNode {
    let left = this.parseAdditive()
    while (this.matchOp('&')) {
      const right = this.parseAdditive()
      left = { type: 'binary', op: '&', left, right }
    }
    return left
  }

  // 3. Addition / Subtraction: + -
  private parseAdditive(): FormulaNode {
    let left = this.parseMultiplicative()
    while (true) {
      const opTok = this.matchOp('+', '-')
      if (!opTok) break
      const right = this.parseMultiplicative()
      left = { type: 'binary', op: opTok.text as BinaryOperator, left, right }
    }
    return left
  }

  // 4. Multiplication / Division: * /
  private parseMultiplicative(): FormulaNode {
    let left = this.parsePower()
    while (true) {
      const opTok = this.matchOp('*', '/')
      if (!opTok) break
      const right = this.parsePower()
      left = { type: 'binary', op: opTok.text as BinaryOperator, left, right }
    }
    return left
  }

  // 5. Exponentiation: ^ (Excel evaluates ^ left-to-right; unary binds tighter than ^)
  private parsePower(): FormulaNode {
    let left = this.parsePercent()
    while (this.matchOp('^')) {
      const right = this.parsePercent()
      left = { type: 'binary', op: '^', left, right }
    }
    return left
  }

  // 6. Postfix percent: %
  private parsePercent(): FormulaNode {
    let expr = this.parseUnary()
    while (this.peek().kind === 'percent') {
      this.consume()
      expr = { type: 'percent', operand: expr }
    }
    return expr
  }

  // 7. Unary + / -
  private parseUnary(): FormulaNode {
    const opTok = this.matchOp('+', '-')
    if (opTok) {
      this.enterDepth()
      try {
        const operand = this.parseUnary()
        return { type: 'unary', op: opTok.text as '+' | '-', operand }
      } finally {
        this.leaveDepth()
      }
    }
    return this.parseRange()
  }

  // 8. Range operator: :
  private parseRange(): FormulaNode {
    let left = this.parsePrimary()
    while (this.peek().kind === 'colon') {
      this.consume()
      const right = this.parsePrimary()
      const coerced = coerceRangeEndpoints(left, right)
      left = { type: 'range', left: coerced.left, right: coerced.right }
    }
    return left
  }

  // 9. Primary expressions
  private parsePrimary(): FormulaNode {
    const tok = this.peek()

    if (tok.kind === 'number') {
      this.consume()
      return { type: 'number', value: tok.numValue! }
    }

    if (tok.kind === 'string') {
      this.consume()
      return { type: 'string', value: tok.text }
    }

    if (tok.kind === 'boolean') {
      this.consume()
      return { type: 'boolean', value: tok.boolValue! }
    }

    if (tok.kind === 'error') {
      this.consume()
      return { type: 'error', code: tok.text as FormulaErrorCode }
    }

    if (tok.kind === 'cell') {
      this.consume()
      return { type: 'cell', row: tok.row!, col: tok.col! }
    }

    if (tok.kind === 'colRef') {
      this.consume()
      return { type: 'colRef', col: tok.col! }
    }

    if (tok.kind === 'rowRef') {
      this.consume()
      return { type: 'rowRef', row: tok.row! }
    }

    // Sheet prefix: Sheet2!A1, 'My Sheet'!A1:B5, Sheet2!C:C, Sheet2!1:10, Sheet2!#REF!
    if (tok.kind === 'sheet') {
      this.consume()
      return this.parseSheetTarget(tok.text)
    }

    // Identifier or function call
    if (tok.kind === 'ident') {
      this.consume()
      if (this.peek().kind === 'lparen') {
        return this.parseFunctionCall(tok.text)
      }
      return { type: 'name', name: tok.text }
    }

    // Parenthesized expression or reference union: (A1:A2, C1:C2)
    if (tok.kind === 'lparen') {
      this.enterDepth()
      try {
        this.consume()
        const first = this.parseComparison()
        if (this.peek().kind === 'comma') {
          const items: FormulaNode[] = [first]
          while (this.peek().kind === 'comma') {
            this.consume()
            items.push(this.parseComparison())
          }
          this.expect('rparen')
          return { type: 'union', items }
        }
        this.expect('rparen')
        return first
      } finally {
        this.leaveDepth()
      }
    }

    // Array literal: {1,2;3,4}
    if (tok.kind === 'lbrace') {
      return this.parseArrayLiteral()
    }

    throw makeError(FORMULA_ERRORS.ERROR)
  }

  private parseSheetTarget(sheetName: string): FormulaNode {
    const next = this.peek()
    if (next.kind === 'cell') {
      this.consume()
      return { type: 'cell', sheet: sheetName, row: next.row!, col: next.col! }
    }
    if (next.kind === 'colRef') {
      this.consume()
      return { type: 'colRef', sheet: sheetName, col: next.col! }
    }
    if (next.kind === 'rowRef') {
      this.consume()
      return { type: 'rowRef', sheet: sheetName, row: next.row! }
    }
    if (next.kind === 'error') {
      this.consume()
      return { type: 'error', code: next.text as FormulaErrorCode }
    }
    if (next.kind === 'ident') {
      this.consume()
      if (this.peek().kind === 'colon') {
        const col = tryParsePlainCol(next.text)
        if (col !== null) {
          return { type: 'colRef', sheet: sheetName, col }
        }
      }
      return { type: 'name', name: next.text, sheet: sheetName }
    }
    if (next.kind === 'number' && this.peek(1).kind === 'colon') {
      const row = tryParsePlainRow(next.numValue!)
      if (row !== null) {
        this.consume()
        return { type: 'rowRef', sheet: sheetName, row }
      }
    }
    throw makeError(FORMULA_ERRORS.REF)
  }

  private parseFunctionCall(rawName: string): FormulaNode {
    this.enterDepth()
    try {
      this.expect('lparen')
      const args: FormulaNode[] = []
      if (this.peek().kind !== 'rparen') {
        while (true) {
          if (this.peek().kind === 'comma') {
            args.push({ type: 'empty' })
          } else if (this.peek().kind === 'rparen') {
            args.push({ type: 'empty' })
            break
          } else {
            args.push(this.parseComparison())
          }
          if (this.peek().kind === 'comma') {
            this.consume()
            continue
          }
          break
        }
      }
      this.expect('rparen')
      return { type: 'call', name: normalizeFunctionName(rawName), args }
    } finally {
      this.leaveDepth()
    }
  }

  private parseArrayLiteral(): FormulaNode {
    this.enterDepth()
    try {
      this.expect('lbrace')
      const rows: FormulaNode[][] = []
      let currentRow: FormulaNode[] = []

      if (this.peek().kind !== 'rbrace') {
        while (true) {
          currentRow.push(this.parseComparison())
          const next = this.peek()
          if (next.kind === 'comma') {
            this.consume()
            continue
          }
          if (next.kind === 'semi') {
            this.consume()
            rows.push(currentRow)
            currentRow = []
            continue
          }
          break
        }
      }
      if (currentRow.length > 0) {
        rows.push(currentRow)
      }
      this.expect('rbrace')
      if (rows.length === 0) {
        throw makeError(FORMULA_ERRORS.VALUE)
      }
      return { type: 'array', rows }
    } finally {
      this.leaveDepth()
    }
  }
}

function normalizeFunctionName(raw: string): string {
  const upper = raw.toUpperCase()
  if (upper.startsWith('_XLFN.')) {
    return upper.slice(6)
  }
  return upper
}

function tryParsePlainCol(text: string): number | null {
  if (!PLAIN_COL_RE.test(text)) return null
  const col = colLettersToIndex(text)
  return col >= 0 && col <= MAX_EXCEL_COL ? col : null
}

function tryParsePlainRow(num: number): number | null {
  if (!Number.isInteger(num) || num < 1 || num > MAX_EXCEL_ROW) return null
  return num - 1
}

function coerceRangeEndpoints(
  left: FormulaNode,
  right: FormulaNode
): { left: FormulaNode; right: FormulaNode } {
  let l = left
  let r = right

  // Convert bare column names (e.g. A:C, $A:C, A:$C) to colRef nodes.
  if (l.type === 'name' && (r.type === 'name' || r.type === 'colRef')) {
    const lCol = tryParsePlainCol(l.name)
    if (lCol !== null) {
      l = { type: 'colRef', sheet: l.sheet, col: lCol }
    }
  }
  if (l.type === 'colRef' && r.type === 'name') {
    const rCol = tryParsePlainCol(r.name)
    if (rCol !== null) {
      r = { type: 'colRef', sheet: r.sheet, col: rCol }
    }
  }

  // Convert bare row numbers (e.g. 1:5, $1:5, 1:$5) to rowRef nodes.
  if (l.type === 'number' && (r.type === 'number' || r.type === 'rowRef')) {
    const lRow = tryParsePlainRow(l.value)
    if (lRow !== null) {
      l = { type: 'rowRef', row: lRow }
    }
  }
  if (l.type === 'rowRef' && r.type === 'number') {
    const rRow = tryParsePlainRow(r.value)
    if (rRow !== null) {
      r = { type: 'rowRef', row: rRow }
    }
  }

  return { left: l, right: r }
}

function isDigit(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return code >= 48 && code <= 57
}

function isIdentStart(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    ch === '_' ||
    ch === '$'
  )
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || isDigit(ch) || ch === '.'
}
