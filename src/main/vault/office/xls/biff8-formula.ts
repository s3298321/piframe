/**
 * Clean-room BIFF8 (`.xls`) RPN formula decompiler and compiler, plus the complete
 * MS-XLS built-in function table (Excel 97-2003 Ftab).
 */

import {
  BIFF8_MAX_COLS,
  BIFF8_MAX_ROWS,
  biff8ErrorToString,
  colIndexToLetters,
  colLettersToIndex,
  encodeBiff8ShortString,
  readBiff8String,
  stringToBiff8Error
} from './biff8-types'

/** Metadata for a built-in BIFF8 worksheet function in MS-XLS Ftab. */
export interface Biff8FunctionInfo {
  readonly name: string
  readonly minArgs: number
  readonly maxArgs: number
}

/** Complete MS-XLS BIFF8 built-in worksheet function table (index -> info). */
export const BIFF8_FUNCTIONS: Readonly<Record<number, Biff8FunctionInfo>> = {
  0: { name: 'COUNT', minArgs: 1, maxArgs: 30 },
  1: { name: 'IF', minArgs: 2, maxArgs: 3 },
  2: { name: 'ISNA', minArgs: 1, maxArgs: 1 },
  3: { name: 'ISERROR', minArgs: 1, maxArgs: 1 },
  4: { name: 'SUM', minArgs: 1, maxArgs: 30 },
  5: { name: 'AVERAGE', minArgs: 1, maxArgs: 30 },
  6: { name: 'MIN', minArgs: 1, maxArgs: 30 },
  7: { name: 'MAX', minArgs: 1, maxArgs: 30 },
  8: { name: 'ROW', minArgs: 0, maxArgs: 1 },
  9: { name: 'COLUMN', minArgs: 0, maxArgs: 1 },
  10: { name: 'NA', minArgs: 0, maxArgs: 0 },
  11: { name: 'NPV', minArgs: 2, maxArgs: 30 },
  12: { name: 'STDEV', minArgs: 1, maxArgs: 30 },
  13: { name: 'DOLLAR', minArgs: 1, maxArgs: 2 },
  14: { name: 'FIXED', minArgs: 1, maxArgs: 3 },
  15: { name: 'SIN', minArgs: 1, maxArgs: 1 },
  16: { name: 'COS', minArgs: 1, maxArgs: 1 },
  17: { name: 'TAN', minArgs: 1, maxArgs: 1 },
  18: { name: 'ATAN', minArgs: 1, maxArgs: 1 },
  19: { name: 'PI', minArgs: 0, maxArgs: 0 },
  20: { name: 'SQRT', minArgs: 1, maxArgs: 1 },
  21: { name: 'EXP', minArgs: 1, maxArgs: 1 },
  22: { name: 'LN', minArgs: 1, maxArgs: 1 },
  23: { name: 'LOG10', minArgs: 1, maxArgs: 1 },
  24: { name: 'ABS', minArgs: 1, maxArgs: 1 },
  25: { name: 'INT', minArgs: 1, maxArgs: 1 },
  26: { name: 'SIGN', minArgs: 1, maxArgs: 1 },
  27: { name: 'ROUND', minArgs: 2, maxArgs: 2 },
  28: { name: 'LOOKUP', minArgs: 2, maxArgs: 3 },
  29: { name: 'INDEX', minArgs: 2, maxArgs: 4 },
  30: { name: 'REPT', minArgs: 2, maxArgs: 2 },
  31: { name: 'MID', minArgs: 3, maxArgs: 3 },
  32: { name: 'LEN', minArgs: 1, maxArgs: 1 },
  33: { name: 'VALUE', minArgs: 1, maxArgs: 1 },
  34: { name: 'TRUE', minArgs: 0, maxArgs: 0 },
  35: { name: 'FALSE', minArgs: 0, maxArgs: 0 },
  36: { name: 'AND', minArgs: 1, maxArgs: 30 },
  37: { name: 'OR', minArgs: 1, maxArgs: 30 },
  38: { name: 'NOT', minArgs: 1, maxArgs: 1 },
  39: { name: 'MOD', minArgs: 2, maxArgs: 2 },
  40: { name: 'DCOUNT', minArgs: 3, maxArgs: 3 },
  41: { name: 'DSUM', minArgs: 3, maxArgs: 3 },
  42: { name: 'DAVERAGE', minArgs: 3, maxArgs: 3 },
  43: { name: 'DMIN', minArgs: 3, maxArgs: 3 },
  44: { name: 'DMAX', minArgs: 3, maxArgs: 3 },
  45: { name: 'DSTDEV', minArgs: 3, maxArgs: 3 },
  46: { name: 'VAR', minArgs: 1, maxArgs: 30 },
  47: { name: 'DVAR', minArgs: 3, maxArgs: 3 },
  48: { name: 'TEXT', minArgs: 2, maxArgs: 2 },
  49: { name: 'LINEST', minArgs: 1, maxArgs: 4 },
  50: { name: 'TREND', minArgs: 1, maxArgs: 4 },
  51: { name: 'LOGEST', minArgs: 1, maxArgs: 4 },
  52: { name: 'GROWTH', minArgs: 1, maxArgs: 4 },
  53: { name: 'GOTO', minArgs: 1, maxArgs: 1 },
  54: { name: 'HALT', minArgs: 0, maxArgs: 1 },
  56: { name: 'PV', minArgs: 3, maxArgs: 5 },
  57: { name: 'FV', minArgs: 3, maxArgs: 5 },
  58: { name: 'NPER', minArgs: 3, maxArgs: 5 },
  59: { name: 'PMT', minArgs: 3, maxArgs: 5 },
  60: { name: 'RATE', minArgs: 3, maxArgs: 6 },
  61: { name: 'MIRR', minArgs: 3, maxArgs: 3 },
  62: { name: 'IRR', minArgs: 1, maxArgs: 2 },
  63: { name: 'RAND', minArgs: 0, maxArgs: 0 },
  64: { name: 'MATCH', minArgs: 2, maxArgs: 3 },
  65: { name: 'DATE', minArgs: 3, maxArgs: 3 },
  66: { name: 'TIME', minArgs: 3, maxArgs: 3 },
  67: { name: 'DAY', minArgs: 1, maxArgs: 1 },
  68: { name: 'MONTH', minArgs: 1, maxArgs: 1 },
  69: { name: 'YEAR', minArgs: 1, maxArgs: 1 },
  70: { name: 'WEEKDAY', minArgs: 1, maxArgs: 2 },
  71: { name: 'HOUR', minArgs: 1, maxArgs: 1 },
  72: { name: 'MINUTE', minArgs: 1, maxArgs: 1 },
  73: { name: 'SECOND', minArgs: 1, maxArgs: 1 },
  74: { name: 'NOW', minArgs: 0, maxArgs: 0 },
  75: { name: 'AREAS', minArgs: 1, maxArgs: 1 },
  76: { name: 'ROWS', minArgs: 1, maxArgs: 1 },
  77: { name: 'COLUMNS', minArgs: 1, maxArgs: 1 },
  78: { name: 'OFFSET', minArgs: 3, maxArgs: 5 },
  82: { name: 'SEARCH', minArgs: 2, maxArgs: 3 },
  83: { name: 'TRANSPOSE', minArgs: 1, maxArgs: 1 },
  86: { name: 'TYPE', minArgs: 1, maxArgs: 1 },
  97: { name: 'ATAN2', minArgs: 2, maxArgs: 2 },
  98: { name: 'ASIN', minArgs: 1, maxArgs: 1 },
  99: { name: 'ACOS', minArgs: 1, maxArgs: 1 },
  100: { name: 'CHOOSE', minArgs: 2, maxArgs: 30 },
  101: { name: 'HLOOKUP', minArgs: 3, maxArgs: 4 },
  102: { name: 'VLOOKUP', minArgs: 3, maxArgs: 4 },
  105: { name: 'ISREF', minArgs: 1, maxArgs: 1 },
  109: { name: 'LOG', minArgs: 1, maxArgs: 2 },
  111: { name: 'CHAR', minArgs: 1, maxArgs: 1 },
  112: { name: 'LOWER', minArgs: 1, maxArgs: 1 },
  113: { name: 'UPPER', minArgs: 1, maxArgs: 1 },
  114: { name: 'PROPER', minArgs: 1, maxArgs: 1 },
  115: { name: 'LEFT', minArgs: 1, maxArgs: 2 },
  116: { name: 'RIGHT', minArgs: 1, maxArgs: 2 },
  117: { name: 'EXACT', minArgs: 2, maxArgs: 2 },
  118: { name: 'TRIM', minArgs: 1, maxArgs: 1 },
  119: { name: 'REPLACE', minArgs: 4, maxArgs: 4 },
  120: { name: 'SUBSTITUTE', minArgs: 3, maxArgs: 4 },
  121: { name: 'CODE', minArgs: 1, maxArgs: 1 },
  124: { name: 'FIND', minArgs: 2, maxArgs: 3 },
  125: { name: 'CELL', minArgs: 1, maxArgs: 2 },
  126: { name: 'ISERR', minArgs: 1, maxArgs: 1 },
  127: { name: 'ISTEXT', minArgs: 1, maxArgs: 1 },
  128: { name: 'ISNUMBER', minArgs: 1, maxArgs: 1 },
  129: { name: 'ISBLANK', minArgs: 1, maxArgs: 1 },
  130: { name: 'T', minArgs: 1, maxArgs: 1 },
  131: { name: 'N', minArgs: 1, maxArgs: 1 },
  140: { name: 'DATEVALUE', minArgs: 1, maxArgs: 1 },
  141: { name: 'TIMEVALUE', minArgs: 1, maxArgs: 1 },
  142: { name: 'SLN', minArgs: 3, maxArgs: 3 },
  143: { name: 'SYD', minArgs: 4, maxArgs: 4 },
  144: { name: 'DDB', minArgs: 4, maxArgs: 5 },
  148: { name: 'INDIRECT', minArgs: 1, maxArgs: 2 },
  162: { name: 'CLEAN', minArgs: 1, maxArgs: 1 },
  163: { name: 'MDETERM', minArgs: 1, maxArgs: 1 },
  164: { name: 'MINVERSE', minArgs: 1, maxArgs: 1 },
  165: { name: 'MMULT', minArgs: 2, maxArgs: 2 },
  167: { name: 'IPMT', minArgs: 4, maxArgs: 6 },
  168: { name: 'PPMT', minArgs: 4, maxArgs: 6 },
  169: { name: 'COUNTA', minArgs: 1, maxArgs: 30 },
  183: { name: 'PRODUCT', minArgs: 1, maxArgs: 30 },
  184: { name: 'FACT', minArgs: 1, maxArgs: 1 },
  189: { name: 'DPRODUCT', minArgs: 3, maxArgs: 3 },
  190: { name: 'ISNONTEXT', minArgs: 1, maxArgs: 1 },
  193: { name: 'STDEVP', minArgs: 1, maxArgs: 30 },
  194: { name: 'VARP', minArgs: 1, maxArgs: 30 },
  195: { name: 'DSTDEVP', minArgs: 3, maxArgs: 3 },
  196: { name: 'DVARP', minArgs: 3, maxArgs: 3 },
  197: { name: 'TRUNC', minArgs: 1, maxArgs: 2 },
  198: { name: 'ISLOGICAL', minArgs: 1, maxArgs: 1 },
  199: { name: 'DCOUNTA', minArgs: 3, maxArgs: 3 },
  204: { name: 'USDOLLAR', minArgs: 1, maxArgs: 2 },
  205: { name: 'FINDB', minArgs: 2, maxArgs: 3 },
  206: { name: 'SEARCHB', minArgs: 2, maxArgs: 3 },
  207: { name: 'REPLACEB', minArgs: 4, maxArgs: 4 },
  208: { name: 'LEFTB', minArgs: 1, maxArgs: 2 },
  209: { name: 'RIGHTB', minArgs: 1, maxArgs: 2 },
  210: { name: 'MIDB', minArgs: 3, maxArgs: 3 },
  211: { name: 'LENB', minArgs: 1, maxArgs: 1 },
  212: { name: 'ROUNDUP', minArgs: 2, maxArgs: 2 },
  213: { name: 'ROUNDDOWN', minArgs: 2, maxArgs: 2 },
  214: { name: 'ASC', minArgs: 1, maxArgs: 1 },
  215: { name: 'DBCS', minArgs: 1, maxArgs: 1 },
  216: { name: 'RANK', minArgs: 2, maxArgs: 3 },
  219: { name: 'ADDRESS', minArgs: 2, maxArgs: 5 },
  220: { name: 'DAYS360', minArgs: 2, maxArgs: 3 },
  221: { name: 'TODAY', minArgs: 0, maxArgs: 0 },
  222: { name: 'VDB', minArgs: 5, maxArgs: 7 },
  227: { name: 'MEDIAN', minArgs: 1, maxArgs: 30 },
  228: { name: 'SUMPRODUCT', minArgs: 1, maxArgs: 30 },
  229: { name: 'SINH', minArgs: 1, maxArgs: 1 },
  230: { name: 'COSH', minArgs: 1, maxArgs: 1 },
  231: { name: 'TANH', minArgs: 1, maxArgs: 1 },
  232: { name: 'ASINH', minArgs: 1, maxArgs: 1 },
  233: { name: 'ACOSH', minArgs: 1, maxArgs: 1 },
  234: { name: 'ATANH', minArgs: 1, maxArgs: 1 },
  235: { name: 'DGET', minArgs: 3, maxArgs: 3 },
  244: { name: 'INFO', minArgs: 1, maxArgs: 1 },
  247: { name: 'DB', minArgs: 4, maxArgs: 5 },
  252: { name: 'FREQUENCY', minArgs: 2, maxArgs: 2 },
  261: { name: 'ERROR.TYPE', minArgs: 1, maxArgs: 1 },
  269: { name: 'AVEDEV', minArgs: 1, maxArgs: 30 },
  270: { name: 'BETADIST', minArgs: 3, maxArgs: 5 },
  271: { name: 'GAMMALN', minArgs: 1, maxArgs: 1 },
  272: { name: 'BETAINV', minArgs: 3, maxArgs: 5 },
  273: { name: 'BINOMDIST', minArgs: 4, maxArgs: 4 },
  274: { name: 'CHIDIST', minArgs: 2, maxArgs: 2 },
  275: { name: 'CHIINV', minArgs: 2, maxArgs: 2 },
  276: { name: 'COMBIN', minArgs: 2, maxArgs: 2 },
  277: { name: 'CONFIDENCE', minArgs: 3, maxArgs: 3 },
  278: { name: 'CRITBINOM', minArgs: 3, maxArgs: 3 },
  279: { name: 'EVEN', minArgs: 1, maxArgs: 1 },
  280: { name: 'EXPONDIST', minArgs: 3, maxArgs: 3 },
  281: { name: 'FDIST', minArgs: 3, maxArgs: 3 },
  282: { name: 'FINV', minArgs: 3, maxArgs: 3 },
  283: { name: 'FISHER', minArgs: 1, maxArgs: 1 },
  284: { name: 'FISHERINV', minArgs: 1, maxArgs: 1 },
  285: { name: 'FLOOR', minArgs: 2, maxArgs: 2 },
  286: { name: 'GAMMADIST', minArgs: 4, maxArgs: 4 },
  287: { name: 'GAMMAINV', minArgs: 3, maxArgs: 3 },
  288: { name: 'CEILING', minArgs: 2, maxArgs: 2 },
  289: { name: 'HYPGEOMDIST', minArgs: 4, maxArgs: 4 },
  290: { name: 'LOGNORMDIST', minArgs: 3, maxArgs: 3 },
  291: { name: 'LOGINV', minArgs: 3, maxArgs: 3 },
  292: { name: 'NEGBINOMDIST', minArgs: 3, maxArgs: 3 },
  293: { name: 'NORMDIST', minArgs: 4, maxArgs: 4 },
  294: { name: 'NORMSDIST', minArgs: 1, maxArgs: 1 },
  295: { name: 'NORMINV', minArgs: 3, maxArgs: 3 },
  296: { name: 'NORMSINV', minArgs: 1, maxArgs: 1 },
  297: { name: 'STANDARDIZE', minArgs: 3, maxArgs: 3 },
  298: { name: 'ODD', minArgs: 1, maxArgs: 1 },
  299: { name: 'PERMUT', minArgs: 2, maxArgs: 2 },
  300: { name: 'POISSON', minArgs: 3, maxArgs: 3 },
  301: { name: 'TDIST', minArgs: 3, maxArgs: 3 },
  302: { name: 'WEIBULL', minArgs: 4, maxArgs: 4 },
  303: { name: 'SUMXMY2', minArgs: 2, maxArgs: 2 },
  304: { name: 'SUMX2MY2', minArgs: 2, maxArgs: 2 },
  305: { name: 'SUMX2PY2', minArgs: 2, maxArgs: 2 },
  306: { name: 'CHITEST', minArgs: 2, maxArgs: 2 },
  307: { name: 'CORREL', minArgs: 2, maxArgs: 2 },
  308: { name: 'COVAR', minArgs: 2, maxArgs: 2 },
  309: { name: 'FORECAST', minArgs: 3, maxArgs: 3 },
  310: { name: 'FTEST', minArgs: 2, maxArgs: 2 },
  311: { name: 'INTERCEPT', minArgs: 2, maxArgs: 2 },
  312: { name: 'PEARSON', minArgs: 2, maxArgs: 2 },
  313: { name: 'RSQ', minArgs: 2, maxArgs: 2 },
  314: { name: 'STEYX', minArgs: 2, maxArgs: 2 },
  315: { name: 'SLOPE', minArgs: 2, maxArgs: 2 },
  316: { name: 'TTEST', minArgs: 4, maxArgs: 4 },
  317: { name: 'PROB', minArgs: 3, maxArgs: 4 },
  318: { name: 'DEVSQ', minArgs: 1, maxArgs: 30 },
  319: { name: 'GEOMEAN', minArgs: 1, maxArgs: 30 },
  320: { name: 'HARMEAN', minArgs: 1, maxArgs: 30 },
  321: { name: 'SUMSQ', minArgs: 1, maxArgs: 30 },
  322: { name: 'KURT', minArgs: 1, maxArgs: 30 },
  323: { name: 'SKEW', minArgs: 1, maxArgs: 30 },
  324: { name: 'ZTEST', minArgs: 2, maxArgs: 3 },
  325: { name: 'LARGE', minArgs: 2, maxArgs: 2 },
  326: { name: 'SMALL', minArgs: 2, maxArgs: 2 },
  327: { name: 'QUARTILE', minArgs: 2, maxArgs: 2 },
  328: { name: 'PERCENTILE', minArgs: 2, maxArgs: 2 },
  329: { name: 'PERCENTRANK', minArgs: 2, maxArgs: 3 },
  330: { name: 'MODE', minArgs: 1, maxArgs: 30 },
  331: { name: 'TRIMMEAN', minArgs: 2, maxArgs: 2 },
  332: { name: 'TINV', minArgs: 2, maxArgs: 2 },
  336: { name: 'CONCATENATE', minArgs: 1, maxArgs: 30 },
  337: { name: 'POWER', minArgs: 2, maxArgs: 2 },
  342: { name: 'RADIANS', minArgs: 1, maxArgs: 1 },
  343: { name: 'DEGREES', minArgs: 1, maxArgs: 1 },
  344: { name: 'SUBTOTAL', minArgs: 2, maxArgs: 30 },
  345: { name: 'SUMIF', minArgs: 2, maxArgs: 3 },
  346: { name: 'COUNTIF', minArgs: 2, maxArgs: 2 },
  347: { name: 'COUNTBLANK', minArgs: 1, maxArgs: 1 },
  350: { name: 'ISPMT', minArgs: 4, maxArgs: 4 },
  351: { name: 'DATEDIF', minArgs: 3, maxArgs: 3 },
  352: { name: 'DATESTRING', minArgs: 1, maxArgs: 1 },
  353: { name: 'NUMBERSTRING', minArgs: 2, maxArgs: 2 },
  354: { name: 'ROMAN', minArgs: 1, maxArgs: 2 },
  358: { name: 'GETPIVOTDATA', minArgs: 2, maxArgs: 30 },
  359: { name: 'HYPERLINK', minArgs: 1, maxArgs: 2 },
  360: { name: 'PHONETIC', minArgs: 1, maxArgs: 1 },
  361: { name: 'AVERAGEA', minArgs: 1, maxArgs: 30 },
  362: { name: 'MAXA', minArgs: 1, maxArgs: 30 },
  363: { name: 'MINA', minArgs: 1, maxArgs: 30 },
  364: { name: 'STDEVPA', minArgs: 1, maxArgs: 30 },
  365: { name: 'VARPA', minArgs: 1, maxArgs: 30 },
  366: { name: 'STDEVA', minArgs: 1, maxArgs: 30 },
  367: { name: 'VARA', minArgs: 1, maxArgs: 30 },
  368: { name: 'BAHTTEXT', minArgs: 1, maxArgs: 1 }
}

/** Reverse lookup map from uppercase built-in function name to BIFF8 Ftab index. */
export const BIFF8_FUNCTION_INDEX_BY_NAME: Readonly<Record<string, number>> = (() => {
  const map: Record<string, number> = {}
  for (const [key, info] of Object.entries(BIFF8_FUNCTIONS)) {
    map[info.name] = Number(key)
  }
  return map
})()

/** Context required to decompile a BIFF8 formula `rgce` token stream into an A1 formula string. */
export interface Biff8FormulaDecodeContext {
  sheetNames: readonly string[]
  externSheets: ReadonlyArray<{ firstSheet: number; lastSheet: number; externalBookName?: string }>
  definedNames: readonly string[]
  cellRow: number
  cellCol: number
}

/** Context required to compile an A1 formula string into a BIFF8 RPN `rgce` buffer. */
export interface Biff8FormulaEncodeContext {
  sheetNames: readonly string[]
  /** Maps 0-based sheet index span to an EXTERNSHEET ixti (or allocates a new ixti). */
  resolveExternSheetIndex: (firstSheet: number, lastSheet: number) => number
}

// Operator precedence levels (lowest to highest, matching Excel evaluation order)
const PREC_COMPARE = 10
const PREC_CONCAT = 20
const PREC_ADD = 30
const PREC_MUL = 40
const PREC_POWER = 50
const PREC_PERCENT = 60
const PREC_UNARY = 70
const PREC_UNION = 80
const PREC_ISECT = 90
const PREC_RANGE = 100
const PREC_ATOM = 110

interface StackItem {
  text: string
  prec: number
}

interface BinaryOpSpec {
  readonly symbol: string
  readonly prec: number
  readonly nonAssocRight: boolean
}

const BINARY_OP_BY_PTG: Readonly<Record<number, BinaryOpSpec>> = {
  0x03: { symbol: '+', prec: PREC_ADD, nonAssocRight: false },
  0x04: { symbol: '-', prec: PREC_ADD, nonAssocRight: true },
  0x05: { symbol: '*', prec: PREC_MUL, nonAssocRight: false },
  0x06: { symbol: '/', prec: PREC_MUL, nonAssocRight: true },
  0x07: { symbol: '^', prec: PREC_POWER, nonAssocRight: true },
  0x08: { symbol: '&', prec: PREC_CONCAT, nonAssocRight: false },
  0x09: { symbol: '<', prec: PREC_COMPARE, nonAssocRight: true },
  0x0a: { symbol: '<=', prec: PREC_COMPARE, nonAssocRight: true },
  0x0b: { symbol: '=', prec: PREC_COMPARE, nonAssocRight: true },
  0x0c: { symbol: '>=', prec: PREC_COMPARE, nonAssocRight: true },
  0x0d: { symbol: '>', prec: PREC_COMPARE, nonAssocRight: true },
  0x0e: { symbol: '<>', prec: PREC_COMPARE, nonAssocRight: true },
  0x0f: { symbol: ' ', prec: PREC_ISECT, nonAssocRight: false },
  0x10: { symbol: ',', prec: PREC_UNION, nonAssocRight: false },
  0x11: { symbol: ':', prec: PREC_RANGE, nonAssocRight: false }
}

/**
 * Decompile a BIFF8 formula RPN byte stream (`rgce`, with optional trailing `rgb` array/mem data)
 * into an Excel A1 formula prefixed with `=` (e.g. `=SUM(A1:A5)`), or `''` if empty/undecodable.
 * Bounds-checked so truncated or unknown tokens never throw.
 */
export function decompileBiff8Formula(
  rgce: Buffer,
  ctx: Biff8FormulaDecodeContext,
  rgb?: Buffer
): string {
  if (rgce.length === 0) return ''

  const stack: StackItem[] = []
  let pos = 0
  let rgbPos = 0

  while (pos < rgce.length) {
    const ptg = rgce.readUInt8(pos)
    pos += 1

    // Control tokens (0x01..0x1F)
    if (ptg === 0x01 || ptg === 0x02) {
      // PtgExp / PtgTbl: shared or array formula pointer (rw: u16, col: u16)
      if (pos + 4 > rgce.length) return ''
      return ''
    }

    const binOp = BINARY_OP_BY_PTG[ptg]
    if (binOp !== undefined) {
      if (stack.length < 2) return ''
      const right = stack.pop()!
      const left = stack.pop()!
      const leftText = left.prec < binOp.prec ? `(${left.text})` : left.text
      const needsRightParen = binOp.nonAssocRight
        ? right.prec <= binOp.prec
        : right.prec < binOp.prec
      const rightText = needsRightParen ? `(${right.text})` : right.text
      stack.push({ text: `${leftText}${binOp.symbol}${rightText}`, prec: binOp.prec })
      continue
    }

    if (ptg === 0x12) {
      // PtgUplus
      if (stack.length < 1) return ''
      const operand = stack.pop()!
      const text = operand.prec < PREC_UNARY ? `(${operand.text})` : operand.text
      stack.push({ text: `+${text}`, prec: PREC_UNARY })
      continue
    }

    if (ptg === 0x13) {
      // PtgUminus
      if (stack.length < 1) return ''
      const operand = stack.pop()!
      const text = operand.prec < PREC_UNARY ? `(${operand.text})` : operand.text
      stack.push({ text: `-${text}`, prec: PREC_UNARY })
      continue
    }

    if (ptg === 0x14) {
      // PtgPercent
      if (stack.length < 1) return ''
      const operand = stack.pop()!
      const text = operand.prec < PREC_PERCENT ? `(${operand.text})` : operand.text
      stack.push({ text: `${text}%`, prec: PREC_PERCENT })
      continue
    }

    if (ptg === 0x15) {
      // PtgParen
      if (stack.length < 1) return ''
      const operand = stack.pop()!
      stack.push({ text: `(${operand.text})`, prec: PREC_ATOM })
      continue
    }

    if (ptg === 0x16) {
      // PtgMissArg
      stack.push({ text: '', prec: PREC_ATOM })
      continue
    }

    if (ptg === 0x17) {
      // PtgStr (ShortXLUnicodeString: 1-byte cch, 1-byte flags, cch * (1 or 2) char bytes)
      if (pos + 2 > rgce.length) return ''
      const cch = rgce.readUInt8(pos)
      const strFlags = rgce.readUInt8(pos + 1)
      const neededBytes = 2 + cch * ((strFlags & 0x01) !== 0 ? 2 : 1)
      if (pos + neededBytes > rgce.length) return ''
      const strResult = readBiff8String(rgce, pos, 1)
      if (strResult.bytesRead === 0) return ''
      pos += strResult.bytesRead
      const escaped = strResult.text.replace(/"/g, '""')
      stack.push({ text: `"${escaped}"`, prec: PREC_ATOM })
      continue
    }

    if (ptg === 0x18) {
      // PtgElf* extended natural-language label token (rare): 1-byte subtype + payload
      if (pos >= rgce.length) return ''
      const etpg = rgce.readUInt8(pos)
      pos += 1
      const skip = getElfPayloadLength(etpg)
      if (skip < 0 || pos + skip > rgce.length) return ''
      pos += skip
      stack.push({ text: '#NAME?', prec: PREC_ATOM })
      continue
    }

    if (ptg === 0x19) {
      // PtgAttr
      if (pos + 3 > rgce.length) return ''
      const grbit = rgce.readUInt8(pos)
      const wAttr = rgce.readUInt16LE(pos + 1)
      pos += 3
      if ((grbit & 0x04) !== 0) {
        // tAttrChoose: (wAttr + 1) uint16 jump offsets
        const jumpBytes = (wAttr + 1) * 2
        if (pos + jumpBytes > rgce.length) return ''
        pos += jumpBytes
      } else if ((grbit & 0x10) !== 0) {
        // tAttrSum: single-arg SUM optimization
        if (stack.length < 1) return ''
        const arg = stack.pop()!
        stack.push({ text: `SUM(${arg.text})`, prec: PREC_ATOM })
      }
      // tAttrVolatile (0x01), tAttrIf (0x02), tAttrSkip (0x08), tAttrAssign (0x20), tAttrSpace (0x40/0x41)
      continue
    }

    if (ptg === 0x1c) {
      // PtgErr
      if (pos + 1 > rgce.length) return ''
      const errCode = rgce.readUInt8(pos)
      pos += 1
      stack.push({ text: biff8ErrorToString(errCode), prec: PREC_ATOM })
      continue
    }

    if (ptg === 0x1d) {
      // PtgBool
      if (pos + 1 > rgce.length) return ''
      const b = rgce.readUInt8(pos)
      pos += 1
      stack.push({ text: b !== 0 ? 'TRUE' : 'FALSE', prec: PREC_ATOM })
      continue
    }

    if (ptg === 0x1e) {
      // PtgInt (unsigned 16-bit integer)
      if (pos + 2 > rgce.length) return ''
      const val = rgce.readUInt16LE(pos)
      pos += 2
      stack.push({ text: String(val), prec: PREC_ATOM })
      continue
    }

    if (ptg === 0x1f) {
      // PtgNum (IEEE-754 float64)
      if (pos + 8 > rgce.length) return ''
      const val = rgce.readDoubleLE(pos)
      pos += 8
      stack.push({ text: formatFormulaNumber(val), prec: PREC_ATOM })
      continue
    }

    // Classified tokens (0x20..0x7F): normalize to Reference class base (0x20..0x3F)
    if (ptg < 0x20 || ptg >= 0x80) {
      return ''
    }
    const base = ptg >= 0x60 ? ptg - 0x40 : ptg >= 0x40 ? ptg - 0x20 : ptg

    switch (base) {
      case 0x20: {
        // PtgArray (7 unused bytes in rgce; literal values live in trailing rgb)
        if (pos + 7 > rgce.length) return ''
        pos += 7
        if (rgb !== undefined && rgbPos < rgb.length) {
          const decoded = decodePtgExtraArray(rgb, rgbPos)
          rgbPos = decoded.nextOffset
          stack.push({ text: decoded.text, prec: PREC_ATOM })
        } else {
          stack.push({ text: '{}', prec: PREC_ATOM })
        }
        break
      }

      case 0x21: {
        // PtgFunc (2-byte iftab, fixed arg count)
        if (pos + 2 > rgce.length) return ''
        const iftab = rgce.readUInt16LE(pos)
        pos += 2
        const fn = BIFF8_FUNCTIONS[iftab]
        if (fn === undefined || stack.length < fn.minArgs) return ''
        const args = popArgs(stack, fn.minArgs)
        stack.push({ text: `${fn.name}(${args.join(',')})`, prec: PREC_ATOM })
        break
      }

      case 0x22: {
        // PtgFuncVar (1-byte cparams, 2-byte iftab)
        if (pos + 3 > rgce.length) return ''
        const cparams = rgce.readUInt8(pos) & 0x7f
        const iftab = rgce.readUInt16LE(pos + 1) & 0x7fff
        pos += 3
        if (stack.length < cparams) return ''
        const args = popArgs(stack, cparams)
        if (iftab === 255) {
          // User-defined / add-in function: first arg on stack is the function name
          if (args.length < 1) return ''
          const fnName = args[0]!
          stack.push({ text: `${fnName}(${args.slice(1).join(',')})`, prec: PREC_ATOM })
        } else {
          const fn = BIFF8_FUNCTIONS[iftab]
          const fnName = fn !== undefined ? fn.name : `FUNC_${iftab}`
          stack.push({ text: `${fnName}(${args.join(',')})`, prec: PREC_ATOM })
        }
        break
      }

      case 0x23: {
        // PtgName (2-byte 1-based nameIndex + 2 reserved bytes)
        if (pos + 4 > rgce.length) return ''
        const nameIdx = rgce.readUInt16LE(pos)
        pos += 4
        const name = nameIdx >= 1 ? ctx.definedNames[nameIdx - 1] : undefined
        stack.push({ text: name ?? '#NAME?', prec: PREC_ATOM })
        break
      }

      case 0x24: {
        // PtgRef (rw: u16, grbitCol: u16)
        if (pos + 4 > rgce.length) return ''
        const rw = rgce.readUInt16LE(pos)
        const grbitCol = rgce.readUInt16LE(pos + 2)
        pos += 4
        stack.push({ text: decodeAbsoluteRef(rw, grbitCol), prec: PREC_ATOM })
        break
      }

      case 0x25: {
        // PtgArea (rwFirst, rwLast, grbitColFirst, grbitColLast)
        if (pos + 8 > rgce.length) return ''
        const rwFirst = rgce.readUInt16LE(pos)
        const rwLast = rgce.readUInt16LE(pos + 2)
        const colFirst = rgce.readUInt16LE(pos + 4)
        const colLast = rgce.readUInt16LE(pos + 6)
        pos += 8
        const start = decodeAbsoluteRef(rwFirst, colFirst)
        const end = decodeAbsoluteRef(rwLast, colLast)
        stack.push({ text: `${start}:${end}`, prec: PREC_ATOM })
        break
      }

      case 0x26: {
        // PtgMemArea (4 reserved + 2-byte cce; also consumes PtgExtraMem in rgb if present)
        if (pos + 6 > rgce.length) return ''
        pos += 6
        if (rgb !== undefined && rgbPos + 2 <= rgb.length) {
          const count = rgb.readUInt16LE(rgbPos)
          rgbPos = Math.min(rgb.length, rgbPos + 2 + count * 8)
        }
        break
      }

      case 0x27:
      case 0x28: {
        // PtgMemErr / PtgMemNoMem (4 reserved + 2-byte cce)
        if (pos + 6 > rgce.length) return ''
        pos += 6
        break
      }

      case 0x29:
      case 0x2e:
      case 0x2f: {
        // PtgMemFunc / PtgMemAreaN / PtgMemNoMemN (2-byte cce)
        if (pos + 2 > rgce.length) return ''
        pos += 2
        break
      }

      case 0x2a: {
        // PtgRefErr (4 unused bytes)
        if (pos + 4 > rgce.length) return ''
        pos += 4
        stack.push({ text: '#REF!', prec: PREC_ATOM })
        break
      }

      case 0x2b: {
        // PtgAreaErr (8 unused bytes)
        if (pos + 8 > rgce.length) return ''
        pos += 8
        stack.push({ text: '#REF!', prec: PREC_ATOM })
        break
      }

      case 0x2c: {
        // PtgRefN (relative shared/name formula ref: rw offset/abs + grbitCol)
        if (pos + 4 > rgce.length) return ''
        const rwRaw = rgce.readUInt16LE(pos)
        const grbitCol = rgce.readUInt16LE(pos + 2)
        pos += 4
        stack.push({ text: decodeRelativeRef(rwRaw, grbitCol, ctx.cellRow, ctx.cellCol), prec: PREC_ATOM })
        break
      }

      case 0x2d: {
        // PtgAreaN (relative shared/name formula area)
        if (pos + 8 > rgce.length) return ''
        const rwFirst = rgce.readUInt16LE(pos)
        const rwLast = rgce.readUInt16LE(pos + 2)
        const colFirst = rgce.readUInt16LE(pos + 4)
        const colLast = rgce.readUInt16LE(pos + 6)
        pos += 8
        const start = decodeRelativeRef(rwFirst, colFirst, ctx.cellRow, ctx.cellCol)
        const end = decodeRelativeRef(rwLast, colLast, ctx.cellRow, ctx.cellCol)
        stack.push({ text: `${start}:${end}`, prec: PREC_ATOM })
        break
      }

      case 0x39: {
        // PtgNameX (ixti: u16, nameIdx: u16, reserved: u16)
        if (pos + 6 > rgce.length) return ''
        const ixti = rgce.readUInt16LE(pos)
        const nameIdx = rgce.readUInt16LE(pos + 2)
        pos += 6
        const ext = ctx.externSheets[ixti]
        const name = nameIdx >= 1 ? ctx.definedNames[nameIdx - 1] : undefined
        if (ext?.externalBookName !== undefined && name !== undefined) {
          stack.push({ text: `[${ext.externalBookName}]${name}`, prec: PREC_ATOM })
        } else {
          stack.push({ text: name ?? '#NAME?', prec: PREC_ATOM })
        }
        break
      }

      case 0x3a: {
        // PtgRef3d (ixti: u16, rw: u16, grbitCol: u16)
        if (pos + 6 > rgce.length) return ''
        const ixti = rgce.readUInt16LE(pos)
        const rw = rgce.readUInt16LE(pos + 2)
        const grbitCol = rgce.readUInt16LE(pos + 4)
        pos += 6
        const prefix = formatExternSheetPrefix(ixti, ctx)
        const ref = decodeAbsoluteRef(rw, grbitCol)
        stack.push({ text: prefix === null ? '#REF!' : `${prefix}${ref}`, prec: PREC_ATOM })
        break
      }

      case 0x3b: {
        // PtgArea3d (ixti: u16, rwFirst, rwLast, grbitColFirst, grbitColLast)
        if (pos + 10 > rgce.length) return ''
        const ixti = rgce.readUInt16LE(pos)
        const rwFirst = rgce.readUInt16LE(pos + 2)
        const rwLast = rgce.readUInt16LE(pos + 4)
        const colFirst = rgce.readUInt16LE(pos + 6)
        const colLast = rgce.readUInt16LE(pos + 8)
        pos += 10
        const prefix = formatExternSheetPrefix(ixti, ctx)
        const start = decodeAbsoluteRef(rwFirst, colFirst)
        const end = decodeAbsoluteRef(rwLast, colLast)
        stack.push({ text: prefix === null ? '#REF!' : `${prefix}${start}:${end}`, prec: PREC_ATOM })
        break
      }

      case 0x3c: {
        // PtgRefErr3d (ixti: u16, 4 unused bytes)
        if (pos + 6 > rgce.length) return ''
        const ixti = rgce.readUInt16LE(pos)
        pos += 6
        const prefix = formatExternSheetPrefix(ixti, ctx)
        stack.push({ text: prefix === null ? '#REF!' : `${prefix}#REF!`, prec: PREC_ATOM })
        break
      }

      case 0x3d: {
        // PtgAreaErr3d (ixti: u16, 8 unused bytes)
        if (pos + 10 > rgce.length) return ''
        const ixti = rgce.readUInt16LE(pos)
        pos += 10
        const prefix = formatExternSheetPrefix(ixti, ctx)
        stack.push({ text: prefix === null ? '#REF!' : `${prefix}#REF!`, prec: PREC_ATOM })
        break
      }

      default:
        return ''
    }
  }

  if (stack.length !== 1) return ''
  return `=${stack[0]!.text}`
}

function popArgs(stack: StackItem[], count: number): string[] {
  const args = new Array<string>(count)
  for (let i = count - 1; i >= 0; i -= 1) {
    args[i] = stack.pop()!.text
  }
  return args
}

function decodeAbsoluteRef(rw: number, grbitCol: number): string {
  const col = grbitCol & 0x00ff
  const colRel = (grbitCol & 0x4000) !== 0
  const rowRel = (grbitCol & 0x8000) !== 0
  return `${colRel ? '' : '$'}${colIndexToLetters(col)}${rowRel ? '' : '$'}${rw + 1}`
}

function decodeRelativeRef(rwRaw: number, grbitCol: number, cellRow: number, cellCol: number): string {
  const colRel = (grbitCol & 0x4000) !== 0
  const rowRel = (grbitCol & 0x8000) !== 0

  let absRow: number
  if (rowRel) {
    const rowOffset = rwRaw >= 0x8000 ? rwRaw - 0x10000 : rwRaw
    absRow = (cellRow + rowOffset) & 0xffff
  } else {
    absRow = rwRaw
  }

  const colRaw = grbitCol & 0x00ff
  let absCol: number
  if (colRel) {
    const colOffset = colRaw >= 0x80 ? colRaw - 0x100 : colRaw
    absCol = (cellCol + colOffset) & 0xff
  } else {
    absCol = colRaw
  }

  return `${colRel ? '' : '$'}${colIndexToLetters(absCol)}${rowRel ? '' : '$'}${absRow + 1}`
}

const SIMPLE_SHEET_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.]*$/

function needsSheetQuoting(name: string): boolean {
  if (!SIMPLE_SHEET_NAME_RE.test(name)) return true
  // Names looking like A1 cell refs (e.g. "Q1" or "R1C1") must be quoted in Excel formulas.
  return /^[A-Za-z]{1,3}[1-9]\d*$/.test(name) || /^R\d+C\d+$/i.test(name)
}

function formatExternSheetPrefix(ixti: number, ctx: Biff8FormulaDecodeContext): string | null {
  const ext = ctx.externSheets[ixti]
  if (ext === undefined) return null

  const { firstSheet, lastSheet, externalBookName } = ext
  if (firstSheet < 0 || lastSheet < 0 || firstSheet >= 0xfffe || lastSheet >= 0xfffe) {
    return null
  }

  const firstName = ctx.sheetNames[firstSheet]
  const lastName = ctx.sheetNames[lastSheet]
  if (firstName === undefined || lastName === undefined) {
    return null
  }

  if (externalBookName !== undefined) {
    const span = firstSheet === lastSheet ? firstName : `${firstName}:${lastName}`
    const escaped = `[${externalBookName}]${span}`.replace(/'/g, "''")
    return `'${escaped}'!`
  }

  if (firstSheet === lastSheet) {
    if (needsSheetQuoting(firstName)) {
      return `'${firstName.replace(/'/g, "''")}'!`
    }
    return `${firstName}!`
  }

  if (needsSheetQuoting(firstName) || needsSheetQuoting(lastName)) {
    const escaped = `${firstName}:${lastName}`.replace(/'/g, "''")
    return `'${escaped}'!`
  }
  return `${firstName}:${lastName}!`
}

function formatFormulaNumber(val: number): string {
  if (!Number.isFinite(val)) return '#NUM!'
  return String(Object.is(val, -0) ? 0 : val)
}

function getElfPayloadLength(etpg: number): number {
  switch (etpg) {
    case 0x01: // PtgElfLel
    case 0x02: // PtgElfRw
    case 0x03: // PtgElfCol
    case 0x06: // PtgElfRwV
    case 0x07: // PtgElfColV
    case 0x0a: // PtgElfRadical
    case 0x0b: // PtgElfRadicalS
    case 0x0f: // PtgElfColS
    case 0x10: // PtgElfColSV
    case 0x11: // PtgElfRadicalLel
      return 4
    case 0x1d: // PtgSxName
      return 4
    default:
      return -1
  }
}

function decodePtgExtraArray(rgb: Buffer, startOffset: number): { text: string; nextOffset: number } {
  if (startOffset + 3 > rgb.length) {
    return { text: '{}', nextOffset: rgb.length }
  }
  const cols = rgb.readUInt8(startOffset) + 1
  const rows = rgb.readUInt16LE(startOffset + 1) + 1
  let pos = startOffset + 3
  const rowTexts: string[] = []

  for (let r = 0; r < rows; r += 1) {
    const colTexts: string[] = []
    for (let c = 0; c < cols; c += 1) {
      if (pos >= rgb.length) {
        return { text: '{}', nextOffset: rgb.length }
      }
      const tag = rgb.readUInt8(pos)
      pos += 1
      if (tag === 0x00) {
        // Empty (8 reserved bytes)
        pos = Math.min(rgb.length, pos + 8)
        colTexts.push('')
      } else if (tag === 0x01) {
        // IEEE-754 float64
        if (pos + 8 > rgb.length) return { text: '{}', nextOffset: rgb.length }
        colTexts.push(formatFormulaNumber(rgb.readDoubleLE(pos)))
        pos += 8
      } else if (tag === 0x02) {
        // XLUnicodeString (2-byte cch)
        const s = readBiff8String(rgb, pos, 2)
        pos += s.bytesRead
        colTexts.push(`"${s.text.replace(/"/g, '""')}"`)
      } else if (tag === 0x04) {
        // Boolean (1 byte + 7 reserved)
        if (pos + 8 > rgb.length) return { text: '{}', nextOffset: rgb.length }
        colTexts.push(rgb.readUInt8(pos) !== 0 ? 'TRUE' : 'FALSE')
        pos += 8
      } else if (tag === 0x10) {
        // Error (1 byte + 7 reserved)
        if (pos + 8 > rgb.length) return { text: '{}', nextOffset: rgb.length }
        colTexts.push(biff8ErrorToString(rgb.readUInt8(pos)))
        pos += 8
      } else {
        return { text: '{}', nextOffset: rgb.length }
      }
    }
    rowTexts.push(colTexts.join(','))
  }

  return { text: `{${rowTexts.join(';')}}`, nextOffset: pos }
}

// ============================================================================
// Compiler: Excel A1 Formula -> BIFF8 RPN (`rgce`)
// ============================================================================

type OperandClass = 'R' | 'V' | 'A'

type BinaryOp =
  | '+'
  | '-'
  | '*'
  | '/'
  | '^'
  | '&'
  | '='
  | '<>'
  | '<'
  | '<='
  | '>'
  | '>='
  | ':'
  | ' '
  | ','

interface CellRefPart {
  readonly col: number
  readonly row: number
  readonly colAbs: boolean
  readonly rowAbs: boolean
}

type FormulaToken =
  | { readonly kind: 'number'; readonly value: number; readonly leadingSpace: boolean }
  | { readonly kind: 'string'; readonly value: string; readonly leadingSpace: boolean }
  | { readonly kind: 'bool'; readonly value: boolean; readonly leadingSpace: boolean }
  | { readonly kind: 'error'; readonly code: number; readonly leadingSpace: boolean }
  | {
      readonly kind: 'sheetPrefix'
      readonly firstSheet: string
      readonly lastSheet: string
      readonly leadingSpace: boolean
    }
  | { readonly kind: 'cellRef'; readonly ref: CellRefPart; readonly leadingSpace: boolean }
  | { readonly kind: 'ident'; readonly name: string; readonly leadingSpace: boolean }
  | {
      readonly kind: 'op'
      readonly op: '+' | '-' | '*' | '/' | '^' | '&' | '=' | '<>' | '<' | '<=' | '>' | '>=' | '%' | ':'
      readonly leadingSpace: boolean
    }
  | { readonly kind: 'lparen'; readonly leadingSpace: boolean }
  | { readonly kind: 'rparen'; readonly leadingSpace: boolean }
  | { readonly kind: 'comma'; readonly leadingSpace: boolean }
  | { readonly kind: 'eof'; readonly leadingSpace: boolean }

type ExprNode =
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'bool'; readonly value: boolean }
  | { readonly kind: 'error'; readonly code: number }
  | { readonly kind: 'missArg' }
  | {
      readonly kind: 'cellRef'
      readonly ref: CellRefPart
      readonly firstSheet?: string
      readonly lastSheet?: string
    }
  | {
      readonly kind: 'areaRef'
      readonly start: CellRefPart
      readonly end: CellRefPart
      readonly firstSheet?: string
      readonly lastSheet?: string
    }
  | { readonly kind: 'unary'; readonly op: '+' | '-'; readonly operand: ExprNode }
  | { readonly kind: 'percent'; readonly operand: ExprNode }
  | { readonly kind: 'paren'; readonly inner: ExprNode }
  | { readonly kind: 'binary'; readonly op: BinaryOp; readonly left: ExprNode; readonly right: ExprNode }
  | { readonly kind: 'call'; readonly name: string; readonly args: readonly ExprNode[] }

/**
 * Compile an Excel A1 formula string (with or without leading `=`) into a BIFF8 RPN `rgce` Buffer.
 * Returns `null` if the formula contains syntax errors or constructs not supported in BIFF8
 * (unknown functions, out-of-bounds coordinates, unknown sheet names, strings > 255 chars, etc.).
 */
export function compileBiff8Formula(
  formula: string,
  ctx: Biff8FormulaEncodeContext
): Buffer | null {
  const trimmed = formula.trim()
  if (trimmed.length === 0) return null
  const body = trimmed.startsWith('=') ? trimmed.slice(1).trim() : trimmed
  if (body.length === 0) return null

  const tokens = tokenizeFormula(body)
  if (tokens === null) return null

  const ast = parseTokens(tokens)
  if (ast === null) return null

  const sheetIndexByLower = new Map<string, number>()
  for (let i = 0; i < ctx.sheetNames.length; i += 1) {
    sheetIndexByLower.set(ctx.sheetNames[i]!.toLowerCase(), i)
  }

  const chunks: Buffer[] = []
  const ok = emitNode(ast, 'V', ctx, sheetIndexByLower, chunks)
  if (!ok) return null

  return Buffer.concat(chunks)
}

const CELL_REF_SCAN_RE = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d*)(?![A-Za-z0-9_$.!(])/
const NUMBER_SCAN_RE = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/
const IDENT_SCAN_RE = /^[A-Za-z_][A-Za-z0-9_.]*/
const UNQUOTED_SHEET_SCAN_RE = /^([A-Za-z_][A-Za-z0-9_.]*)(?::([A-Za-z_][A-Za-z0-9_.]*))?!/

function tokenizeFormula(input: string): FormulaToken[] | null {
  const tokens: FormulaToken[] = []
  let i = 0

  while (i < input.length) {
    let leadingSpace = false
    while (i < input.length && /\s/.test(input[i]!)) {
      leadingSpace = true
      i += 1
    }
    if (i >= input.length) break

    const ch = input[i]!

    // String literal "..." with "" escape
    if (ch === '"') {
      let value = ''
      i += 1
      let closed = false
      while (i < input.length) {
        if (input[i] === '"') {
          if (input[i + 1] === '"') {
            value += '"'
            i += 2
            continue
          }
          i += 1
          closed = true
          break
        }
        value += input[i]
        i += 1
      }
      if (!closed) return null
      tokens.push({ kind: 'string', value, leadingSpace })
      continue
    }

    // Quoted sheet prefix 'Sheet Name'! or 'Sheet 1:Sheet 3'!
    if (ch === "'") {
      let raw = ''
      i += 1
      let closed = false
      while (i < input.length) {
        if (input[i] === "'") {
          if (input[i + 1] === "'") {
            raw += "'"
            i += 2
            continue
          }
          i += 1
          closed = true
          break
        }
        raw += input[i]
        i += 1
      }
      if (!closed || input[i] !== '!') return null
      i += 1
      const colonIdx = raw.indexOf(':')
      if (colonIdx !== -1) {
        tokens.push({
          kind: 'sheetPrefix',
          firstSheet: raw.slice(0, colonIdx),
          lastSheet: raw.slice(colonIdx + 1),
          leadingSpace
        })
      } else {
        tokens.push({ kind: 'sheetPrefix', firstSheet: raw, lastSheet: raw, leadingSpace })
      }
      continue
    }

    // Error literal (#NULL!, #DIV/0!, #VALUE!, #REF!, #NAME?, #NUM!, #N/A)
    if (ch === '#') {
      const errMatch = /^#(?:NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A)/i.exec(input.slice(i))
      if (errMatch === null) return null
      const code = stringToBiff8Error(errMatch[0])
      if (code === undefined) return null
      tokens.push({ kind: 'error', code, leadingSpace })
      i += errMatch[0].length
      continue
    }

    // Two-character comparison operators
    const twoChar = input.slice(i, i + 2)
    if (twoChar === '<=' || twoChar === '>=' || twoChar === '<>') {
      tokens.push({ kind: 'op', op: twoChar, leadingSpace })
      i += 2
      continue
    }

    // Single-character operators and punctuation
    if (
      ch === '+' ||
      ch === '-' ||
      ch === '*' ||
      ch === '/' ||
      ch === '^' ||
      ch === '&' ||
      ch === '=' ||
      ch === '<' ||
      ch === '>' ||
      ch === '%' ||
      ch === ':'
    ) {
      tokens.push({ kind: 'op', op: ch, leadingSpace })
      i += 1
      continue
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen', leadingSpace })
      i += 1
      continue
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', leadingSpace })
      i += 1
      continue
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma', leadingSpace })
      i += 1
      continue
    }

    const rest = input.slice(i)

    // Number literal
    if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < input.length && input[i + 1]! >= '0' && input[i + 1]! <= '9')) {
      const numMatch = NUMBER_SCAN_RE.exec(rest)
      if (numMatch === null) return null
      const val = Number(numMatch[0])
      if (!Number.isFinite(val)) return null
      tokens.push({ kind: 'number', value: val, leadingSpace })
      i += numMatch[0].length
      continue
    }

    // Unquoted sheet prefix (Sheet2! or Sheet1:Sheet3!)
    const unquotedSheet = UNQUOTED_SHEET_SCAN_RE.exec(rest)
    if (unquotedSheet !== null) {
      const firstSheet = unquotedSheet[1]!
      const lastSheet = unquotedSheet[2] ?? firstSheet
      tokens.push({ kind: 'sheetPrefix', firstSheet, lastSheet, leadingSpace })
      i += unquotedSheet[0].length
      continue
    }

    // Cell reference ($A$1, B2, IV65536)
    const cellMatch = CELL_REF_SCAN_RE.exec(rest)
    if (cellMatch !== null) {
      const col = colLettersToIndex(cellMatch[2]!)
      const row = Number.parseInt(cellMatch[4]!, 10) - 1
      // Validate BIFF8 coordinate bounds (A..IV, 1..65536)
      if (col < 0 || col >= BIFF8_MAX_COLS || !Number.isSafeInteger(row) || row < 0 || row >= BIFF8_MAX_ROWS) {
        return null
      }
      tokens.push({
        kind: 'cellRef',
        ref: {
          col,
          row,
          colAbs: cellMatch[1] === '$',
          rowAbs: cellMatch[3] === '$'
        },
        leadingSpace
      })
      i += cellMatch[0].length
      continue
    }

    // Identifier or boolean literal
    const identMatch = IDENT_SCAN_RE.exec(rest)
    if (identMatch !== null) {
      const rawIdent = identMatch[0]
      const upper = rawIdent.toUpperCase()
      const afterIdent = input[i + rawIdent.length]
      if ((upper === 'TRUE' || upper === 'FALSE') && afterIdent !== '(') {
        tokens.push({ kind: 'bool', value: upper === 'TRUE', leadingSpace })
      } else {
        tokens.push({ kind: 'ident', name: upper, leadingSpace })
      }
      i += rawIdent.length
      continue
    }

    // Unsupported character (e.g. `{` array literal, `@` implicit intersection, etc.)
    return null
  }

  tokens.push({ kind: 'eof', leadingSpace: false })
  return tokens
}

function parseTokens(tokens: readonly FormulaToken[]): ExprNode | null {
  let cursor = 0

  const peek = (): FormulaToken => tokens[cursor]!
  const advance = (): FormulaToken => {
    const tok = tokens[cursor]!
    cursor += 1
    return tok
  }

  const parseComparison = (): ExprNode | null => {
    let left = parseConcat()
    if (left === null) return null
    while (true) {
      const tok = peek()
      if (
        tok.kind === 'op' &&
        (tok.op === '=' ||
          tok.op === '<>' ||
          tok.op === '<' ||
          tok.op === '<=' ||
          tok.op === '>' ||
          tok.op === '>=')
      ) {
        advance()
        const right = parseConcat()
        if (right === null) return null
        left = { kind: 'binary', op: tok.op, left, right }
      } else {
        break
      }
    }
    return left
  }

  const parseConcat = (): ExprNode | null => {
    let left = parseAdditive()
    if (left === null) return null
    while (true) {
      const tok = peek()
      if (tok.kind === 'op' && tok.op === '&') {
        advance()
        const right = parseAdditive()
        if (right === null) return null
        left = { kind: 'binary', op: '&', left, right }
      } else {
        break
      }
    }
    return left
  }

  const parseAdditive = (): ExprNode | null => {
    let left = parseMultiplicative()
    if (left === null) return null
    while (true) {
      const tok = peek()
      if (tok.kind === 'op' && (tok.op === '+' || tok.op === '-')) {
        advance()
        const right = parseMultiplicative()
        if (right === null) return null
        left = { kind: 'binary', op: tok.op, left, right }
      } else {
        break
      }
    }
    return left
  }

  const parseMultiplicative = (): ExprNode | null => {
    let left = parsePower()
    if (left === null) return null
    while (true) {
      const tok = peek()
      if (tok.kind === 'op' && (tok.op === '*' || tok.op === '/')) {
        advance()
        const right = parsePower()
        if (right === null) return null
        left = { kind: 'binary', op: tok.op, left, right }
      } else {
        break
      }
    }
    return left
  }

  const parsePower = (): ExprNode | null => {
    let left = parsePercent()
    if (left === null) return null
    while (true) {
      const tok = peek()
      if (tok.kind === 'op' && tok.op === '^') {
        advance()
        const right = parsePercent()
        if (right === null) return null
        left = { kind: 'binary', op: '^', left, right }
      } else {
        break
      }
    }
    return left
  }

  const parsePercent = (): ExprNode | null => {
    let expr = parseUnary()
    if (expr === null) return null
    while (true) {
      const tok = peek()
      if (tok.kind === 'op' && tok.op === '%') {
        advance()
        expr = { kind: 'percent', operand: expr }
      } else {
        break
      }
    }
    return expr
  }

  const parseUnary = (): ExprNode | null => {
    const tok = peek()
    if (tok.kind === 'op' && (tok.op === '+' || tok.op === '-')) {
      advance()
      const operand = parseUnary()
      if (operand === null) return null
      return { kind: 'unary', op: tok.op, operand }
    }
    return parseIntersect()
  }

  const parseIntersect = (): ExprNode | null => {
    let left = parseRange()
    if (left === null) return null
    while (isRefExpression(left)) {
      const tok = peek()
      if (
        tok.leadingSpace &&
        (tok.kind === 'cellRef' || tok.kind === 'sheetPrefix' || tok.kind === 'lparen')
      ) {
        const right = parseRange()
        if (right === null) return null
        left = { kind: 'binary', op: ' ', left, right }
      } else {
        break
      }
    }
    return left
  }

  const parseRange = (): ExprNode | null => {
    let left = parsePrimary()
    if (left === null) return null
    while (true) {
      const tok = peek()
      if (tok.kind === 'op' && tok.op === ':') {
        advance()
        const right = parsePrimary()
        if (right === null) return null
        if (left.kind === 'cellRef' && right.kind === 'cellRef' && right.firstSheet === undefined) {
          left = {
            kind: 'areaRef',
            start: left.ref,
            end: right.ref,
            firstSheet: left.firstSheet,
            lastSheet: left.lastSheet
          }
        } else {
          left = { kind: 'binary', op: ':', left, right }
        }
      } else {
        break
      }
    }
    return left
  }

  const parsePrimary = (): ExprNode | null => {
    const tok = peek()

    if (tok.kind === 'number') {
      advance()
      return { kind: 'number', value: tok.value }
    }
    if (tok.kind === 'string') {
      advance()
      return { kind: 'string', value: tok.value }
    }
    if (tok.kind === 'bool') {
      advance()
      return { kind: 'bool', value: tok.value }
    }
    if (tok.kind === 'error') {
      advance()
      return { kind: 'error', code: tok.code }
    }

    if (tok.kind === 'sheetPrefix') {
      advance()
      const next = peek()
      if (next.kind === 'cellRef') {
        advance()
        return {
          kind: 'cellRef',
          ref: next.ref,
          firstSheet: tok.firstSheet,
          lastSheet: tok.lastSheet
        }
      }
      return null
    }

    if (tok.kind === 'cellRef') {
      advance()
      return { kind: 'cellRef', ref: tok.ref }
    }

    if (tok.kind === 'ident') {
      advance()
      if (peek().kind !== 'lparen') {
        // Bare identifier (defined name not supported by simple encoder -> return null)
        return null
      }
      advance() // consume '('
      const args: ExprNode[] = []
      if (peek().kind !== 'rparen') {
        while (true) {
          const cur = peek()
          if (cur.kind === 'comma') {
            args.push({ kind: 'missArg' })
          } else if (cur.kind === 'rparen') {
            args.push({ kind: 'missArg' })
            break
          } else {
            const arg = parseComparison()
            if (arg === null) return null
            args.push(arg)
          }
          if (peek().kind === 'comma') {
            advance()
            continue
          }
          break
        }
      }
      if (peek().kind !== 'rparen') return null
      advance() // consume ')'
      return { kind: 'call', name: tok.name, args }
    }

    if (tok.kind === 'lparen') {
      advance()
      let inner = parseComparison()
      if (inner === null) return null
      // Parenthesized union of references, e.g. (A1:A5, C1:C5)
      while (peek().kind === 'comma') {
        advance()
        const right = parseComparison()
        if (right === null) return null
        inner = { kind: 'binary', op: ',', left: inner, right }
      }
      if (peek().kind !== 'rparen') return null
      advance()
      return { kind: 'paren', inner }
    }

    return null
  }

  const expr = parseComparison()
  if (expr === null || peek().kind !== 'eof') {
    return null
  }
  return expr
}

function isRefExpression(node: ExprNode): boolean {
  if (node.kind === 'cellRef' || node.kind === 'areaRef') return true
  if (node.kind === 'paren') return isRefExpression(node.inner)
  if (node.kind === 'binary' && (node.op === ':' || node.op === ' ' || node.op === ',')) return true
  return false
}

const BINARY_PTG_BY_OP: Readonly<Record<BinaryOp, number>> = {
  '+': 0x03,
  '-': 0x04,
  '*': 0x05,
  '/': 0x06,
  '^': 0x07,
  '&': 0x08,
  '<': 0x09,
  '<=': 0x0a,
  '=': 0x0b,
  '>=': 0x0c,
  '>': 0x0d,
  '<>': 0x0e,
  ' ': 0x0f,
  ',': 0x10,
  ':': 0x11
}

function classOffset(opClass: OperandClass): number {
  switch (opClass) {
    case 'R':
      return 0x00
    case 'V':
      return 0x20
    case 'A':
      return 0x40
  }
}

// Functions where all arguments accept references/ranges (R class).
const ALL_REF_ARG_FUNCTIONS = new Set<number>([
  0, 4, 5, 6, 7, 12, 36, 37, 46, 169, 183, 193, 194, 227, 269, 318, 319, 320, 321, 322, 323, 330,
  361, 362, 363, 364, 365, 366, 367
])

// Functions where arg 0 expects a reference (R class) and remaining args expect scalar values.
const FIRST_REF_ARG_FUNCTIONS = new Set<number>([
  8, 9, 29, 61, 62, 75, 76, 77, 78, 105, 324, 325, 326, 327, 328, 329, 331, 346, 347
])

// Functions where arg 1 expects a reference (R class).
const SECOND_REF_ARG_FUNCTIONS = new Set<number>([64, 101, 102, 125, 216, 358])

// Database functions: arg 0 (database) and arg 2 (criteria) are references.
const DB_FUNCTIONS = new Set<number>([40, 41, 42, 43, 44, 45, 47, 189, 195, 196, 199, 235])

// Functions capable of returning a reference when invoked in a reference context.
const REF_RETURNING_FUNCTIONS = new Set<number>([1, 29, 78, 100, 148])

function getFunctionArgClass(fnIndex: number, argIndex: number, argNode: ExprNode): OperandClass {
  if (ALL_REF_ARG_FUNCTIONS.has(fnIndex)) return 'R'
  if (FIRST_REF_ARG_FUNCTIONS.has(fnIndex)) return argIndex === 0 ? 'R' : 'V'
  if (SECOND_REF_ARG_FUNCTIONS.has(fnIndex)) return argIndex === 1 ? 'R' : 'V'
  if (DB_FUNCTIONS.has(fnIndex)) return argIndex === 0 || argIndex === 2 ? 'R' : 'V'
  if (fnIndex === 11 || fnIndex === 344) return argIndex >= 1 ? 'R' : 'V' // NPV, SUBTOTAL
  if (fnIndex === 28) return argIndex >= 1 ? 'R' : 'V' // LOOKUP
  if (fnIndex === 345) return argIndex === 0 || argIndex === 2 ? 'R' : 'V' // SUMIF
  if (fnIndex === 228 || fnIndex === 252) return 'A' // SUMPRODUCT, FREQUENCY
  if (isRefExpression(argNode) && argNode.kind === 'areaRef') return 'R'
  return 'V'
}

function encodeColGrbit(col: number, colAbs: boolean, rowAbs: boolean): number {
  let grbit = col & 0x00ff
  if (!colAbs) grbit |= 0x4000
  if (!rowAbs) grbit |= 0x8000
  return grbit
}

function resolveSheetSpan(
  firstSheet: string,
  lastSheet: string,
  ctx: Biff8FormulaEncodeContext,
  sheetIndexByLower: ReadonlyMap<string, number>
): number | null {
  const firstIdx = sheetIndexByLower.get(firstSheet.toLowerCase())
  const lastIdx = sheetIndexByLower.get(lastSheet.toLowerCase())
  if (firstIdx === undefined || lastIdx === undefined) return null
  const ixti = ctx.resolveExternSheetIndex(firstIdx, lastIdx)
  if (!Number.isInteger(ixti) || ixti < 0 || ixti > 0xffff) return null
  return ixti
}

function emitNode(
  node: ExprNode,
  expectedClass: OperandClass,
  ctx: Biff8FormulaEncodeContext,
  sheetIndexByLower: ReadonlyMap<string, number>,
  out: Buffer[]
): boolean {
  switch (node.kind) {
    case 'number': {
      if (Number.isInteger(node.value) && node.value >= 0 && node.value <= 0xffff) {
        const b = Buffer.allocUnsafe(3)
        b.writeUInt8(0x1e, 0) // PtgInt
        b.writeUInt16LE(node.value, 1)
        out.push(b)
      } else {
        const b = Buffer.allocUnsafe(9)
        b.writeUInt8(0x1f, 0) // PtgNum
        b.writeDoubleLE(node.value, 1)
        out.push(b)
      }
      return true
    }

    case 'string': {
      // PtgStr uses a 1-byte character count (max 255 code units).
      if (node.value.length > 255) return false
      const encoded = encodeBiff8ShortString(node.value)
      const b = Buffer.allocUnsafe(1 + encoded.length)
      b.writeUInt8(0x17, 0) // PtgStr
      encoded.copy(b, 1)
      out.push(b)
      return true
    }

    case 'bool': {
      const b = Buffer.allocUnsafe(2)
      b.writeUInt8(0x1d, 0) // PtgBool
      b.writeUInt8(node.value ? 1 : 0, 1)
      out.push(b)
      return true
    }

    case 'error': {
      const b = Buffer.allocUnsafe(2)
      b.writeUInt8(0x1c, 0) // PtgErr
      b.writeUInt8(node.code, 1)
      out.push(b)
      return true
    }

    case 'missArg': {
      out.push(Buffer.from([0x16])) // PtgMissArg
      return true
    }

    case 'cellRef': {
      const { ref, firstSheet, lastSheet } = node
      if (firstSheet !== undefined) {
        const ixti = resolveSheetSpan(firstSheet, lastSheet ?? firstSheet, ctx, sheetIndexByLower)
        if (ixti === null) return false
        const b = Buffer.allocUnsafe(7)
        b.writeUInt8(0x3a + classOffset(expectedClass), 0) // PtgRef3d
        b.writeUInt16LE(ixti, 1)
        b.writeUInt16LE(ref.row, 3)
        b.writeUInt16LE(encodeColGrbit(ref.col, ref.colAbs, ref.rowAbs), 5)
        out.push(b)
        return true
      }
      const b = Buffer.allocUnsafe(5)
      b.writeUInt8(0x24 + classOffset(expectedClass), 0) // PtgRef
      b.writeUInt16LE(ref.row, 1)
      b.writeUInt16LE(encodeColGrbit(ref.col, ref.colAbs, ref.rowAbs), 3)
      out.push(b)
      return true
    }

    case 'areaRef': {
      const { start, end, firstSheet, lastSheet } = node
      const swapRows = start.row > end.row
      const swapCols = start.col > end.col
      const rwFirst = swapRows ? end.row : start.row
      const rwLast = swapRows ? start.row : end.row
      const rwFirstAbs = swapRows ? end.rowAbs : start.rowAbs
      const rwLastAbs = swapRows ? start.rowAbs : end.rowAbs
      const colFirst = swapCols ? end.col : start.col
      const colLast = swapCols ? start.col : end.col
      const colFirstAbs = swapCols ? end.colAbs : start.colAbs
      const colLastAbs = swapCols ? start.colAbs : end.colAbs

      if (firstSheet !== undefined) {
        const ixti = resolveSheetSpan(firstSheet, lastSheet ?? firstSheet, ctx, sheetIndexByLower)
        if (ixti === null) return false
        const b = Buffer.allocUnsafe(11)
        b.writeUInt8(0x3b + classOffset(expectedClass), 0) // PtgArea3d
        b.writeUInt16LE(ixti, 1)
        b.writeUInt16LE(rwFirst, 3)
        b.writeUInt16LE(rwLast, 5)
        b.writeUInt16LE(encodeColGrbit(colFirst, colFirstAbs, rwFirstAbs), 7)
        b.writeUInt16LE(encodeColGrbit(colLast, colLastAbs, rwLastAbs), 9)
        out.push(b)
        return true
      }
      const b = Buffer.allocUnsafe(9)
      b.writeUInt8(0x25 + classOffset(expectedClass), 0) // PtgArea
      b.writeUInt16LE(rwFirst, 1)
      b.writeUInt16LE(rwLast, 3)
      b.writeUInt16LE(encodeColGrbit(colFirst, colFirstAbs, rwFirstAbs), 5)
      b.writeUInt16LE(encodeColGrbit(colLast, colLastAbs, rwLastAbs), 7)
      out.push(b)
      return true
    }

    case 'unary': {
      if (!emitNode(node.operand, 'V', ctx, sheetIndexByLower, out)) return false
      out.push(Buffer.from([node.op === '+' ? 0x12 : 0x13]))
      return true
    }

    case 'percent': {
      if (!emitNode(node.operand, 'V', ctx, sheetIndexByLower, out)) return false
      out.push(Buffer.from([0x14]))
      return true
    }

    case 'paren': {
      if (!emitNode(node.inner, expectedClass, ctx, sheetIndexByLower, out)) return false
      out.push(Buffer.from([0x15]))
      return true
    }

    case 'binary': {
      const operandClass: OperandClass =
        node.op === ':' || node.op === ' ' || node.op === ',' ? 'R' : 'V'
      if (!emitNode(node.left, operandClass, ctx, sheetIndexByLower, out)) return false
      if (!emitNode(node.right, operandClass, ctx, sheetIndexByLower, out)) return false
      out.push(Buffer.from([BINARY_PTG_BY_OP[node.op]]))
      return true
    }

    case 'call': {
      const fnIndex = BIFF8_FUNCTION_INDEX_BY_NAME[node.name]
      if (fnIndex === undefined) return false
      const fnInfo = BIFF8_FUNCTIONS[fnIndex]!
      if (node.args.length < fnInfo.minArgs || node.args.length > fnInfo.maxArgs) {
        return false
      }
      if (node.args.length > 0x7f) return false

      for (let i = 0; i < node.args.length; i += 1) {
        const argNode = node.args[i]!
        const argClass = getFunctionArgClass(fnIndex, i, argNode)
        if (!emitNode(argNode, argClass, ctx, sheetIndexByLower, out)) {
          return false
        }
      }

      const fnClass: OperandClass =
        expectedClass === 'R' && REF_RETURNING_FUNCTIONS.has(fnIndex)
          ? 'R'
          : expectedClass === 'A'
            ? 'A'
            : 'V'

      if (fnInfo.minArgs === fnInfo.maxArgs) {
        // Fixed-arity function -> PtgFunc
        const b = Buffer.allocUnsafe(3)
        b.writeUInt8(0x21 + classOffset(fnClass), 0)
        b.writeUInt16LE(fnIndex, 1)
        out.push(b)
      } else {
        // Variable-arity function -> PtgFuncVar
        const b = Buffer.allocUnsafe(4)
        b.writeUInt8(0x22 + classOffset(fnClass), 0)
        b.writeUInt8(node.args.length, 1)
        b.writeUInt16LE(fnIndex, 2)
        out.push(b)
      }
      return true
    }
  }
}
