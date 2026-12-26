import { cssLanguage } from '@codemirror/lang-css'
import { htmlLanguage } from '@codemirror/lang-html'
import {
  javascriptLanguage,
  jsxLanguage,
  tsxLanguage,
  typescriptLanguage
} from '@codemirror/lang-javascript'
import { markdownLanguage } from '@codemirror/lang-markdown'
import {
  StreamLanguage,
  syntaxHighlighting,
  type Language,
  type StreamParser,
  type StringStream
} from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import { tagHighlighter, tags } from '@lezer/highlight'

/**
 * Class-based syntax highlighter scoped via CSS to `.pmd-page .writing-code-line`.
 * Scoping styles in CSS prevents syntax colors from leaking onto Markdown prose
 * outside fenced code blocks and switches Bond/Panda themes without reconfiguring CM6.
 */
const codeBlockHighlighter = tagHighlighter([
  {
    tag: [
      tags.keyword,
      tags.controlKeyword,
      tags.moduleKeyword,
      tags.definitionKeyword,
      tags.operatorKeyword,
      tags.modifier,
      tags.self
    ],
    class: 'pmd-tok-keyword'
  },
  {
    tag: [
      tags.operator,
      tags.derefOperator,
      tags.bitwiseOperator,
      tags.arithmeticOperator,
      tags.logicOperator,
      tags.compareOperator,
      tags.updateOperator,
      tags.definitionOperator,
      tags.typeOperator,
      tags.controlOperator
    ],
    class: 'pmd-tok-operator'
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.docString, tags.character],
    class: 'pmd-tok-string'
  },
  { tag: [tags.regexp, tags.escape], class: 'pmd-tok-regexp' },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
    class: 'pmd-tok-comment'
  },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.function(tags.definition(tags.variableName)),
      tags.function(tags.definition(tags.propertyName))
    ],
    class: 'pmd-tok-fn'
  },
  {
    tag: [
      tags.number,
      tags.integer,
      tags.float,
      tags.bool,
      tags.null,
      tags.atom,
      tags.constant(tags.variableName)
    ],
    class: 'pmd-tok-number'
  },
  {
    tag: [
      tags.className,
      tags.typeName,
      tags.definition(tags.className),
      tags.definition(tags.typeName),
      tags.namespace,
      tags.macroName,
      tags.annotation
    ],
    class: 'pmd-tok-type'
  },
  { tag: [tags.tagName], class: 'pmd-tok-tag' },
  {
    tag: [tags.attributeName, tags.propertyName, tags.definition(tags.propertyName)],
    class: 'pmd-tok-property'
  },
  {
    tag: [
      tags.variableName,
      tags.definition(tags.variableName),
      tags.local(tags.variableName),
      tags.special(tags.variableName),
      tags.standard(tags.variableName)
    ],
    class: 'pmd-tok-variable'
  },
  { tag: [tags.meta], class: 'pmd-tok-meta' },
  { tag: [tags.inserted], class: 'pmd-tok-inserted' },
  { tag: [tags.deleted], class: 'pmd-tok-deleted' },
  { tag: [tags.invalid], class: 'pmd-tok-invalid' }
])

export const codeBlockSyntaxHighlighting: Extension = syntaxHighlighting(codeBlockHighlighter)

function consumeQuotedString(stream: StringStream, quote: string): boolean {
  let escaped = false
  while (!stream.eol()) {
    const ch = stream.next()
    if (escaped) {
      escaped = false
    } else if (ch === '\\') {
      escaped = true
    } else if (ch === quote) {
      return true
    }
  }
  return false
}

function consumeBlockComment(stream: StringStream): boolean {
  while (!stream.eol()) {
    if (stream.match('*/')) return true
    stream.next()
  }
  return false
}

const NUMBER_RE =
  /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d[\d_]*)?)/

// ---------- JSON / JSONC ----------
interface JsonState {
  inBlockComment: boolean
}

const jsonLanguage = StreamLanguage.define<JsonState>({
  startState: () => ({ inBlockComment: false }),
  token(stream, state) {
    if (state.inBlockComment) {
      if (consumeBlockComment(stream)) state.inBlockComment = false
      return 'comment'
    }
    if (stream.eatSpace()) return null
    if (stream.match('//')) {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.match('/*')) {
      if (!consumeBlockComment(stream)) state.inBlockComment = true
      return 'comment'
    }
    if (stream.peek() === '"') {
      stream.next()
      consumeQuotedString(stream, '"')
      return /^\s*:/.test(stream.string.slice(stream.pos)) ? 'propertyName' : 'string'
    }
    if (stream.match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/)) return 'number'
    if (stream.match(/^(?:true|false)\b/)) return 'bool'
    if (stream.match(/^null\b/)) return 'null'
    stream.next()
    return null
  }
})

// ---------- Python ----------
const PYTHON_KEYWORDS = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break',
  'case', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'finally',
  'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'match',
  'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield'
])

const PYTHON_BUILTINS = new Set([
  'abs', 'all', 'any', 'bool', 'bytes', 'callable', 'classmethod', 'dict', 'dir',
  'enumerate', 'eval', 'exec', 'filter', 'float', 'format', 'frozenset', 'getattr',
  'hasattr', 'hash', 'hex', 'id', 'input', 'int', 'isinstance', 'issubclass', 'iter',
  'len', 'list', 'map', 'max', 'min', 'next', 'object', 'open', 'ord', 'pow', 'print',
  'property', 'range', 'repr', 'reversed', 'round', 'set', 'setattr', 'slice', 'sorted',
  'staticmethod', 'str', 'sum', 'super', 'tuple', 'type', 'vars', 'zip', 'self', 'cls'
])

interface PythonState {
  tripleQuote: string | null
  expectDef: 'fn' | 'class' | null
}

const pythonLanguage = StreamLanguage.define<PythonState>({
  startState: () => ({ tripleQuote: null, expectDef: null }),
  token(stream, state) {
    if (state.tripleQuote) {
      while (!stream.eol()) {
        if (stream.match(state.tripleQuote)) {
          state.tripleQuote = null
          break
        }
        if (stream.next() === '\\') stream.next()
      }
      return 'string'
    }
    if (stream.eatSpace()) return null
    if (stream.peek() === '#') {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.match(/^@[A-Za-z_][\w.]*/)) return 'meta'
    if (stream.match(/^[fFrRbBuU]{0,2}(?:"""|''')/)) {
      state.tripleQuote = stream.current().slice(-3)
      while (!stream.eol()) {
        if (stream.match(state.tripleQuote)) {
          state.tripleQuote = null
          break
        }
        if (stream.next() === '\\') stream.next()
      }
      return 'string'
    }
    if (stream.match(/^[fFrRbBuU]{0,2}["']/)) {
      consumeQuotedString(stream, stream.current().slice(-1))
      return 'string'
    }
    if (stream.match(NUMBER_RE)) return 'number'
    if (stream.match(/^[A-Za-z_]\w*/)) {
      const word = stream.current()
      if (state.expectDef) {
        const kind = state.expectDef
        state.expectDef = null
        return kind === 'class' ? 'className' : 'variableName.function'
      }
      if (word === 'def') {
        state.expectDef = 'fn'
        return 'keyword'
      }
      if (word === 'class') {
        state.expectDef = 'class'
        return 'keyword'
      }
      if (word === 'True' || word === 'False') return 'bool'
      if (word === 'None') return 'null'
      if (PYTHON_KEYWORDS.has(word)) return 'keyword'
      if (PYTHON_BUILTINS.has(word)) return 'typeName'
      if (stream.peek() === '(') return 'variableName.function'
      if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) return 'typeName'
      return 'variableName'
    }
    if (stream.match(/^(?:==|!=|<=|>=|->|:=|\*\*|\/\/|[+\-*/%=<>!&|^~])/)) return 'operator'
    stream.next()
    return null
  }
})

// ---------- Shell / Bash ----------
const SHELL_KEYWORDS = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until',
  'case', 'esac', 'function', 'select', 'time', 'export', 'local', 'readonly',
  'declare', 'typeset', 'unset', 'return', 'exit', 'break', 'continue', 'source',
  'set', 'shift', 'trap', 'eval', 'exec', 'echo', 'printf', 'cd', 'pwd', 'true', 'false'
])

interface ShellState {
  quote: string | null
}

const shellLanguage = StreamLanguage.define<ShellState>({
  startState: () => ({ quote: null }),
  token(stream, state) {
    if (state.quote) {
      if (consumeQuotedString(stream, state.quote)) state.quote = null
      return 'string'
    }
    if (stream.eatSpace()) return null
    if (stream.peek() === '#') {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.peek() === '"' || stream.peek() === "'") {
      const q = stream.next()!
      if (!consumeQuotedString(stream, q)) state.quote = q
      return 'string'
    }
    if (stream.match(/^\$\{[^}]*\}|^\$[A-Za-z_]\w*|^\$[0-9?#@*$!-]/)) return 'variableName.special'
    if (stream.match(/^--?[A-Za-z0-9][\w-]*/)) return 'propertyName'
    if (stream.match(/^(?:&&|\|\||>>|<<|2>&1|[|&;<>]=?)/)) return 'operator'
    if (stream.match(/^[A-Za-z_]\w*(?==)/)) return 'propertyName'
    if (stream.match(NUMBER_RE)) return 'number'
    if (stream.match(/^[A-Za-z_][\w-]*/)) {
      const word = stream.current()
      if (word === 'true' || word === 'false') return 'bool'
      if (SHELL_KEYWORDS.has(word)) return 'keyword'
      return 'variableName'
    }
    stream.next()
    return null
  }
})

// ---------- C-family & mainstream languages ----------
interface CLikeConfig {
  keywords: Set<string>
  types?: Set<string>
  atoms?: Set<string>
  hashComments?: boolean
  preprocessor?: boolean
  backtickStrings?: boolean
  rustMacros?: boolean
  decorators?: boolean
}

interface CLikeState {
  inBlockComment: boolean
  expectFn: boolean
  expectType: boolean
}

function createCLikeLanguage(config: CLikeConfig): Language {
  const atoms = config.atoms ?? new Set(['true', 'false', 'null', 'nil', 'nullptr', 'None', 'NULL'])
  const types = config.types ?? new Set<string>()

  const parser: StreamParser<CLikeState> = {
    startState: () => ({ inBlockComment: false, expectFn: false, expectType: false }),
    token(stream, state) {
      if (state.inBlockComment) {
        if (consumeBlockComment(stream)) state.inBlockComment = false
        return 'comment'
      }
      if (stream.eatSpace()) return null
      if (stream.match('//')) {
        stream.skipToEnd()
        return 'comment'
      }
      if (stream.match('/*')) {
        if (!consumeBlockComment(stream)) state.inBlockComment = true
        return 'comment'
      }
      if (config.hashComments && stream.peek() === '#') {
        stream.skipToEnd()
        return 'comment'
      }
      if (config.preprocessor && stream.sol() && stream.match(/^#\s*[a-zA-Z_]\w*/)) {
        return 'meta'
      }
      if (config.rustMacros && stream.match(/^#!?\[[^\]]*\]/)) {
        return 'meta'
      }
      if (config.decorators && stream.match(/^@[A-Za-z_]\w*/)) {
        return 'meta'
      }
      if (stream.peek() === '"' || stream.peek() === "'") {
        const q = stream.next()!
        consumeQuotedString(stream, q)
        return 'string'
      }
      if (config.backtickStrings && stream.peek() === '`') {
        stream.next()
        consumeQuotedString(stream, '`')
        return 'string'
      }
      if (stream.match(NUMBER_RE)) return 'number'
      if (stream.match(/^[A-Za-z_$]\w*/)) {
        const word = stream.current()
        if (config.rustMacros && stream.peek() === '!') {
          stream.next()
          return 'macroName'
        }
        if (state.expectType) {
          state.expectType = false
          return 'className'
        }
        if (state.expectFn) {
          state.expectFn = false
          return 'variableName.function'
        }
        if (word === 'fn' || word === 'func' || word === 'function' || word === 'def') {
          state.expectFn = true
          return 'keyword'
        }
        if (word === 'struct' || word === 'class' || word === 'enum' || word === 'trait' || word === 'interface' || word === 'type' || word === 'protocol') {
          state.expectType = true
          return 'keyword'
        }
        if (atoms.has(word)) return word === 'true' || word === 'false' ? 'bool' : 'null'
        if (config.keywords.has(word)) return 'keyword'
        if (types.has(word)) return 'typeName'
        if (stream.peek() === '(') return 'variableName.function'
        if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) return 'typeName'
        return 'variableName'
      }
      if (stream.match(/^(?:==|!=|<=|>=|=>|->|::|&&|\|\||:=|[+\-*/%=<>!&|^~?:])/)) {
        return 'operator'
      }
      stream.next()
      return null
    }
  }

  return StreamLanguage.define(parser)
}

const cppLanguage = createCLikeLanguage({
  preprocessor: true,
  keywords: new Set([
    'alignas', 'alignof', 'auto', 'break', 'case', 'catch', 'class', 'const', 'constexpr',
    'const_cast', 'continue', 'default', 'delete', 'do', 'dynamic_cast', 'else', 'enum',
    'explicit', 'export', 'extern', 'for', 'friend', 'goto', 'if', 'inline', 'mutable',
    'namespace', 'new', 'noexcept', 'operator', 'private', 'protected', 'public', 'register',
    'reinterpret_cast', 'return', 'sizeof', 'static', 'static_assert', 'static_cast', 'struct',
    'switch', 'template', 'this', 'throw', 'try', 'typedef', 'typeid', 'typename', 'union',
    'using', 'virtual', 'volatile', 'while', 'co_await', 'co_return', 'co_yield', 'concept', 'requires'
  ]),
  types: new Set([
    'void', 'bool', 'char', 'short', 'int', 'long', 'float', 'double', 'signed', 'unsigned',
    'size_t', 'ssize_t', 'ptrdiff_t', 'int8_t', 'int16_t', 'int32_t', 'int64_t',
    'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t', 'string', 'vector', 'map', 'set'
  ])
})

const rustLanguage = createCLikeLanguage({
  rustMacros: true,
  keywords: new Set([
    'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum',
    'extern', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move', 'mut',
    'pub', 'ref', 'return', 'self', 'Self', 'static', 'struct', 'super', 'trait', 'type',
    'unsafe', 'use', 'where', 'while'
  ]),
  types: new Set([
    'bool', 'char', 'str', 'i8', 'i16', 'i32', 'i64', 'i128', 'isize',
    'u8', 'u16', 'u32', 'u64', 'u128', 'usize', 'f32', 'f64',
    'String', 'Vec', 'Option', 'Result', 'Box', 'Rc', 'Arc', 'HashMap', 'HashSet'
  ])
})

const goLanguage = createCLikeLanguage({
  backtickStrings: true,
  keywords: new Set([
    'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough',
    'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'map', 'package', 'range',
    'return', 'select', 'struct', 'switch', 'type', 'var'
  ]),
  types: new Set([
    'any', 'bool', 'byte', 'comparable', 'complex64', 'complex128', 'error', 'float32', 'float64',
    'int', 'int8', 'int16', 'int32', 'int64', 'rune', 'string', 'uint', 'uint8', 'uint16',
    'uint32', 'uint64', 'uintptr'
  ])
})

const javaLikeLanguage = createCLikeLanguage({
  decorators: true,
  keywords: new Set([
    'abstract', 'as', 'assert', 'async', 'await', 'break', 'case', 'catch', 'class', 'const',
    'continue', 'data', 'default', 'do', 'else', 'enum', 'extends', 'final', 'finally', 'for',
    'fun', 'func', 'guard', 'if', 'implements', 'import', 'in', 'init', 'instanceof', 'interface',
    'internal', 'is', 'let', 'namespace', 'new', 'object', 'open', 'override', 'package',
    'private', 'protected', 'protocol', 'public', 'readonly', 'record', 'return', 'sealed',
    'static', 'struct', 'super', 'suspend', 'switch', 'synchronized', 'this', 'throw', 'throws',
    'try', 'typealias', 'using', 'val', 'var', 'virtual', 'when', 'where', 'while', 'yield'
  ]),
  types: new Set([
    'void', 'boolean', 'bool', 'byte', 'char', 'short', 'int', 'long', 'float', 'double',
    'string', 'object', 'dynamic', 'Int', 'Long', 'Double', 'Float', 'Bool', 'String', 'Any', 'Unit'
  ])
})

const rubyLanguage = createCLikeLanguage({
  hashComments: true,
  keywords: new Set([
    'BEGIN', 'END', 'alias', 'and', 'begin', 'break', 'case', 'class', 'def', 'defined?',
    'do', 'else', 'elsif', 'end', 'ensure', 'for', 'if', 'in', 'module', 'next', 'not',
    'or', 'redo', 'rescue', 'retry', 'return', 'self', 'super', 'then', 'undef', 'unless',
    'until', 'when', 'while', 'yield', 'require', 'require_relative', 'include', 'extend',
    'attr_reader', 'attr_writer', 'attr_accessor', 'private', 'protected', 'public'
  ])
})

const phpLanguage = createCLikeLanguage({
  hashComments: true,
  keywords: new Set([
    'abstract', 'and', 'array', 'as', 'break', 'callable', 'case', 'catch', 'class', 'clone',
    'const', 'continue', 'declare', 'default', 'do', 'echo', 'else', 'elseif', 'empty', 'enum',
    'extends', 'final', 'finally', 'fn', 'for', 'foreach', 'function', 'global', 'goto', 'if',
    'implements', 'include', 'include_once', 'instanceof', 'interface', 'isset', 'list', 'match',
    'namespace', 'new', 'or', 'print', 'private', 'protected', 'public', 'readonly', 'require',
    'require_once', 'return', 'static', 'switch', 'throw', 'trait', 'try', 'unset', 'use',
    'var', 'while', 'xor', 'yield'
  ]),
  types: new Set(['int', 'float', 'string', 'bool', 'void', 'mixed', 'never', 'object', 'iterable'])
})

// ---------- SQL ----------
const SQL_KEYWORDS = new Set([
  'ADD', 'ALL', 'ALTER', 'AND', 'AS', 'ASC', 'BEGIN', 'BETWEEN', 'BY', 'CASCADE', 'CASE',
  'CAST', 'CHECK', 'COALESCE', 'COLUMN', 'COMMIT', 'CONSTRAINT', 'CREATE', 'CROSS', 'DATABASE',
  'DEFAULT', 'DELETE', 'DESC', 'DISTINCT', 'DROP', 'ELSE', 'END', 'EXCEPT', 'EXISTS', 'EXPLAIN',
  'FOREIGN', 'FROM', 'FULL', 'GROUP', 'HAVING', 'IF', 'ILIKE', 'IN', 'INDEX', 'INNER', 'INSERT',
  'INTERSECT', 'INTO', 'IS', 'JOIN', 'KEY', 'LEFT', 'LIKE', 'LIMIT', 'NOT', 'NULL', 'OFFSET',
  'ON', 'OR', 'ORDER', 'OUTER', 'OVER', 'PARTITION', 'PRIMARY', 'REFERENCES', 'RETURNING',
  'RIGHT', 'ROLLBACK', 'SELECT', 'SET', 'TABLE', 'TEMP', 'TEMPORARY', 'THEN', 'TRANSACTION',
  'TRIGGER', 'UNION', 'UNIQUE', 'UPDATE', 'USING', 'VALUES', 'VIEW', 'WHEN', 'WHERE', 'WITH'
])

const SQL_TYPES = new Set([
  'BIGINT', 'BINARY', 'BLOB', 'BOOL', 'BOOLEAN', 'CHAR', 'DATE', 'DATETIME', 'DECIMAL',
  'DOUBLE', 'FLOAT', 'INT', 'INTEGER', 'JSON', 'JSONB', 'NUMERIC', 'REAL', 'SERIAL',
  'SMALLINT', 'TEXT', 'TIME', 'TIMESTAMP', 'UUID', 'VARCHAR'
])

interface SqlState {
  inBlockComment: boolean
}

const sqlLanguage = StreamLanguage.define<SqlState>({
  startState: () => ({ inBlockComment: false }),
  token(stream, state) {
    if (state.inBlockComment) {
      if (consumeBlockComment(stream)) state.inBlockComment = false
      return 'comment'
    }
    if (stream.eatSpace()) return null
    if (stream.match('--')) {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.match('/*')) {
      if (!consumeBlockComment(stream)) state.inBlockComment = true
      return 'comment'
    }
    if (stream.peek() === "'") {
      stream.next()
      consumeQuotedString(stream, "'")
      return 'string'
    }
    if (stream.peek() === '"') {
      stream.next()
      consumeQuotedString(stream, '"')
      return 'propertyName'
    }
    if (stream.match(NUMBER_RE)) return 'number'
    if (stream.match(/^[A-Za-z_]\w*/)) {
      const upper = stream.current().toUpperCase()
      if (upper === 'TRUE' || upper === 'FALSE') return 'bool'
      if (upper === 'NULL') return 'null'
      if (SQL_KEYWORDS.has(upper)) return 'keyword'
      if (SQL_TYPES.has(upper)) return 'typeName'
      if (stream.peek() === '(') return 'variableName.function'
      return 'variableName'
    }
    if (stream.match(/^(?:<>|!=|<=|>=|\|\||[=<>+\-*/%])/)) return 'operator'
    stream.next()
    return null
  }
})

// ---------- YAML / TOML / INI / ENV ----------
const configLanguage = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null
    if (stream.peek() === '#' || (stream.sol() && stream.peek() === ';')) {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.sol() && stream.match(/^---\s*$|^\.\.\.\s*$/)) return 'meta'
    if (stream.sol() && stream.match(/^\[[^\]]+\]/)) return 'typeName'
    if (stream.sol() && stream.match(/^\s*-\s+/)) return 'operator'
    if (stream.peek() === '"' || stream.peek() === "'") {
      const q = stream.next()!
      consumeQuotedString(stream, q)
      return 'string'
    }
    if (stream.match(/^[A-Za-z0-9_.-]+(?=\s*[:=])/)) return 'propertyName'
    if (stream.match(/^[:=]/)) return 'operator'
    if (stream.match(/^(?:true|false|yes|no|on|off)\b/i)) return 'bool'
    if (stream.match(/^(?:null|~)\b/i)) return 'null'
    if (stream.match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?=\s|$|,|\]|\})/)) return 'number'
    if (stream.match(/^[^\s#:"'[\]{},]+/)) return 'string'
    stream.next()
    return null
  }
})

// ---------- Diff / Patch ----------
const diffLanguage = StreamLanguage.define({
  token(stream) {
    if (stream.sol()) {
      if (stream.match(/^(?:diff --git|index |--- |\+\+\+ )/)) {
        stream.skipToEnd()
        return 'meta'
      }
      if (stream.match(/^@@[^@]*@@/)) return 'keyword'
      if (stream.peek() === '+') {
        stream.skipToEnd()
        return 'inserted'
      }
      if (stream.peek() === '-') {
        stream.skipToEnd()
        return 'deleted'
      }
    }
    stream.skipToEnd()
    return null
  }
})

// ---------- Dockerfile ----------
const DOCKERFILE_INSTRUCTIONS = new Set([
  'ADD', 'ARG', 'CMD', 'COPY', 'ENTRYPOINT', 'ENV', 'EXPOSE', 'FROM',
  'HEALTHCHECK', 'LABEL', 'MAINTAINER', 'ONBUILD', 'RUN', 'SHELL',
  'STOPSIGNAL', 'USER', 'VOLUME', 'WORKDIR'
])

const dockerfileLanguage = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null
    if (stream.peek() === '#') {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.sol() && stream.match(/^[A-Za-z]+/)) {
      return DOCKERFILE_INSTRUCTIONS.has(stream.current().toUpperCase()) ? 'keyword' : 'variableName'
    }
    if (stream.peek() === '"' || stream.peek() === "'") {
      const q = stream.next()!
      consumeQuotedString(stream, q)
      return 'string'
    }
    if (stream.match(/^\$\{[^}]*\}|^\$[A-Za-z_]\w*/)) return 'variableName.special'
    if (stream.match(/^--[A-Za-z0-9_-]+=?/)) return 'propertyName'
    stream.next()
    return null
  }
})

// ---------- Makefile ----------
const makefileLanguage = StreamLanguage.define({
  token(stream) {
    if (stream.sol() && stream.peek() === '#') {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.eatSpace()) return null
    if (stream.peek() === '#') {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.sol() && stream.match(/^[A-Za-z0-9_.-]+(?=\s*:)/)) return 'variableName.function'
    if (stream.sol() && stream.match(/^[A-Za-z_]\w*(?=\s*(?::=|\?=|\+=|=))/)) return 'propertyName'
    if (stream.match(/^\$[({][^)}]*[)}]|^\$[@<^*?]/)) return 'variableName.special'
    if (stream.peek() === '"' || stream.peek() === "'") {
      const q = stream.next()!
      consumeQuotedString(stream, q)
      return 'string'
    }
    if (stream.match(/^(?:ifeq|ifneq|ifdef|ifndef|else|endif|include|define|endef|export|override)\b/)) {
      return 'keyword'
    }
    stream.next()
    return null
  }
})

const CODE_LANGUAGES: Record<string, Language> = {
  javascript: javascriptLanguage,
  js: javascriptLanguage,
  mjs: javascriptLanguage,
  cjs: javascriptLanguage,
  jsx: jsxLanguage,
  typescript: typescriptLanguage,
  ts: typescriptLanguage,
  mts: typescriptLanguage,
  cts: typescriptLanguage,
  tsx: tsxLanguage,
  html: htmlLanguage,
  htm: htmlLanguage,
  xml: htmlLanguage,
  svg: htmlLanguage,
  css: cssLanguage,
  scss: cssLanguage,
  less: cssLanguage,
  markdown: markdownLanguage,
  md: markdownLanguage,
  mdx: markdownLanguage,
  json: jsonLanguage,
  jsonc: jsonLanguage,
  json5: jsonLanguage,
  python: pythonLanguage,
  py: pythonLanguage,
  python3: pythonLanguage,
  pyi: pythonLanguage,
  bash: shellLanguage,
  sh: shellLanguage,
  shell: shellLanguage,
  zsh: shellLanguage,
  fish: shellLanguage,
  console: shellLanguage,
  c: cppLanguage,
  h: cppLanguage,
  cpp: cppLanguage,
  'c++': cppLanguage,
  cc: cppLanguage,
  cxx: cppLanguage,
  hpp: cppLanguage,
  hh: cppLanguage,
  rust: rustLanguage,
  rs: rustLanguage,
  go: goLanguage,
  golang: goLanguage,
  java: javaLikeLanguage,
  kotlin: javaLikeLanguage,
  kt: javaLikeLanguage,
  kts: javaLikeLanguage,
  swift: javaLikeLanguage,
  csharp: javaLikeLanguage,
  cs: javaLikeLanguage,
  'c#': javaLikeLanguage,
  ruby: rubyLanguage,
  rb: rubyLanguage,
  php: phpLanguage,
  sql: sqlLanguage,
  postgres: sqlLanguage,
  postgresql: sqlLanguage,
  sqlite: sqlLanguage,
  mysql: sqlLanguage,
  yaml: configLanguage,
  yml: configLanguage,
  toml: configLanguage,
  ini: configLanguage,
  cfg: configLanguage,
  conf: configLanguage,
  env: configLanguage,
  dotenv: configLanguage,
  diff: diffLanguage,
  patch: diffLanguage,
  dockerfile: dockerfileLanguage,
  docker: dockerfileLanguage,
  makefile: makefileLanguage,
  make: makefileLanguage
}

/**
 * Resolves a Markdown fenced code block info string (e.g. `ts`, `python`, `language-json`)
 * to a synchronous CodeMirror 6 `Language` parser.
 */
export function resolveCodeBlockLanguage(info: string): Language | null {
  const token = info.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  if (!token) return null
  const normalized = token.replace(/^language-/, '').replace(/^\./, '')
  return CODE_LANGUAGES[normalized] ?? null
}
