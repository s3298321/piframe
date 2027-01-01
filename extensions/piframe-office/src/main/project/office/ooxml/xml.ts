/**
 * Zero-dependency pure-TypeScript XML parser, ordered AST builder, serializer, and query helpers
 * designed for OOXML (`.docx` / `.xlsx`).
 *
 * Features:
 * - Preserves exact child ordering (mixed content and run order are never lost).
 * - Preserves namespace prefixes (`w:p`, `r:id`, `a:blip`, `xml:space`, `xmlns:*`).
 * - Handles XML declarations, processing instructions, comments, CDATA sections, self-closing
 *   tags, single- and double-quoted attributes, and XML 1.0 entity decoding (single-pass).
 * - Rejects `<!DOCTYPE>` declarations (no DTD/XXE/entity expansion) and enforces nesting depth
 *   limits with an iterative parser stack.
 */

const DEFAULT_MAX_XML_DEPTH = 512

// Illegal XML 1.0 control characters (everything < 0x20 except \t=0x09, \n=0x0A, \r=0x0D).
const ILLEGAL_XML_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g

const NAMED_XML_ENTITIES = new Map<string, string>([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"]
])

export class XmlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'XmlError'
  }
}

export interface XmlElement {
  type: 'element'
  name: string
  attrs: Record<string, string>
  children: XmlNode[]
}

export interface XmlText {
  type: 'text'
  text: string
}

export type XmlNode = XmlElement | XmlText

export interface ParseXmlOptions {
  /** Maximum allowed element nesting depth. Default: 512. */
  maxDepth?: number
}

export interface SerializeXmlOptions {
  /** Prepend an XML declaration header. Default: false. */
  declaration?: boolean
  /** `standalone` attribute in the XML declaration when `declaration: true`. Default: `'yes'`. Pass `null` to omit. */
  standalone?: 'yes' | 'no' | null
}

export type XmlAttrValue = string | number | boolean | null | undefined
export type XmlAttrs = Record<string, XmlAttrValue>
export type XmlChildInput =
  | XmlNode
  | string
  | number
  | null
  | undefined
  | false
  | XmlChildInput[]

// --- Character classification helpers ---

function isXmlWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d
}

function isNameStartChar(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    code === 0x5f || // _
    code === 0x3a || // :
    (code >= 0xc0 && code <= 0xd6) ||
    (code >= 0xd8 && code <= 0xf6) ||
    (code >= 0xf8 && code <= 0x2ff) ||
    (code >= 0x370 && code <= 0x37d) ||
    (code >= 0x37f && code <= 0x1fff) ||
    (code >= 0x200c && code <= 0x200d) ||
    (code >= 0x2070 && code <= 0x218f) ||
    (code >= 0x2c00 && code <= 0x2fef) ||
    (code >= 0x3001 && code <= 0xd7ff) ||
    (code >= 0xf900 && code <= 0xfdcf) ||
    (code >= 0xfdf0 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0xeffff)
  )
}

function isNameChar(code: number): boolean {
  return (
    isNameStartChar(code) ||
    (code >= 0x30 && code <= 0x39) || // 0-9
    code === 0x2d || // -
    code === 0x2e || // .
    code === 0xb7 ||
    (code >= 0x0300 && code <= 0x036f) ||
    (code >= 0x203f && code <= 0x2040)
  )
}

function setOwnAttr(target: Record<string, string>, key: string, value: string): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true
    })
  } else {
    target[key] = value
  }
}

function normalizeEol(input: string): string {
  if (!input.includes('\r')) {
    return input
  }
  return input.replace(/\r\n?/g, '\n')
}

function positionLabel(input: string, offset: number): string {
  let line = 1
  let col = 1
  const limit = Math.min(offset, input.length)
  for (let i = 0; i < limit; i += 1) {
    if (input.charCodeAt(i) === 0x0a) {
      line += 1
      col = 1
    } else {
      col += 1
    }
  }
  return `line ${line}, col ${col}`
}

/**
 * Decodes XML 1.0 predefined entities (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`) and
 * numeric character references (`&#...;` and `&#x...;`) in a single pass.
 */
export function decodeXmlEntities(raw: string): string {
  if (!raw.includes('&')) {
    return raw
  }

  let out = ''
  let lastIndex = 0
  let ampIndex = raw.indexOf('&')

  while (ampIndex !== -1) {
    out += raw.slice(lastIndex, ampIndex)
    const semiIndex = raw.indexOf(';', ampIndex + 1)
    if (semiIndex === -1) {
      throw new XmlError(`Unterminated XML entity starting at "${raw.slice(ampIndex, ampIndex + 16)}"`)
    }

    const body = raw.slice(ampIndex + 1, semiIndex)
    if (body.length === 0) {
      throw new XmlError('Empty XML entity "&;"')
    }

    if (body.charCodeAt(0) === 0x23) {
      // Numeric character reference: &#...; or &#x...;
      const isHex = body.charCodeAt(1) === 0x78 || body.charCodeAt(1) === 0x58
      const digits = isHex ? body.slice(2) : body.slice(1)
      const validDigits = isHex ? /^[0-9a-fA-F]+$/ : /^[0-9]+$/
      if (!validDigits.test(digits)) {
        throw new XmlError(`Invalid numeric XML character reference "&${body};"`)
      }
      const codePoint = Number.parseInt(digits, isHex ? 16 : 10)
      if (
        !Number.isInteger(codePoint) ||
        codePoint <= 0 ||
        codePoint > 0x10ffff ||
        (codePoint >= 0xd800 && codePoint <= 0xdfff)
      ) {
        throw new XmlError(`Invalid Unicode code point in XML character reference "&${body};"`)
      }
      out += String.fromCodePoint(codePoint)
    } else {
      const replacement = NAMED_XML_ENTITIES.get(body)
      if (replacement === undefined) {
        throw new XmlError(`Unknown XML entity "&${body};"`)
      }
      out += replacement
    }

    lastIndex = semiIndex + 1
    ampIndex = raw.indexOf('&', lastIndex)
  }

  if (lastIndex < raw.length) {
    out += raw.slice(lastIndex)
  }
  return out
}

function appendTextNode(parent: XmlElement, value: string): void {
  if (value.length === 0) {
    return
  }
  const prev = parent.children[parent.children.length - 1]
  if (prev !== undefined && prev.type === 'text') {
    prev.text += value
  } else {
    parent.children.push({ type: 'text', text: value })
  }
}

/**
 * Parses an XML document string into a strongly-typed ordered `XmlElement` root AST.
 */
export function parseXml(xml: string, options?: ParseXmlOptions): XmlElement {
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_XML_DEPTH
  if (!Number.isInteger(maxDepth) || maxDepth < 1) {
    throw new XmlError(`Invalid maxDepth option: ${maxDepth}`)
  }

  const stripped = xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml
  const src = normalizeEol(stripped)
  const len = src.length
  let pos = 0

  const stack: XmlElement[] = []
  let root: XmlElement | null = null

  function fail(message: string, at = pos): never {
    throw new XmlError(`${message} (${positionLabel(src, at)})`)
  }

  const skipWhitespace = (): void => {
    while (pos < len && isXmlWhitespace(src.charCodeAt(pos))) {
      pos += 1
    }
  }

  const readName = (): string => {
    if (pos >= len) {
      fail('Expected valid XML name')
    }
    const firstCp = src.codePointAt(pos)!
    if (!isNameStartChar(firstCp)) {
      fail('Expected valid XML name')
    }
    const start = pos
    pos += firstCp > 0xffff ? 2 : 1
    while (pos < len) {
      const cp = src.codePointAt(pos)!
      if (!isNameChar(cp)) {
        break
      }
      pos += cp > 0xffff ? 2 : 1
    }
    return src.slice(start, pos)
  }

  const readAttrValue = (): string => {
    if (pos >= len) {
      fail('Expected quoted attribute value')
    }
    const quoteCode = src.charCodeAt(pos)
    if (quoteCode !== 0x22 && quoteCode !== 0x27) {
      fail('Attribute value must be enclosed in single or double quotes')
    }
    const quoteChar = src[pos]!
    pos += 1
    const start = pos
    const closeIdx = src.indexOf(quoteChar, start)
    if (closeIdx === -1) {
      fail('Unterminated attribute value', start - 1)
    }
    const raw = src.slice(start, closeIdx)
    if (raw.includes('<')) {
      fail('Illegal "<" character inside attribute value', start + raw.indexOf('<'))
    }
    pos = closeIdx + 1

    // XML 1.0 §3.3.3: raw whitespace (\t, \n) in attribute values normalizes to space
    // before character references (like &#10;) are decoded.
    const normalized = raw.includes('\n') || raw.includes('\t')
      ? raw.replace(/[\t\n]/g, ' ')
      : raw
    try {
      return decodeXmlEntities(normalized)
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err), start)
    }
  }

  while (pos < len) {
    const lt = src.indexOf('<', pos)

    if (lt === -1) {
      // Trailing text after the last tag.
      const trailing = src.slice(pos)
      if (stack.length > 0) {
        if (trailing.includes(']]>')) {
          fail('Illegal "]]>" sequence in character data', pos + trailing.indexOf(']]>'))
        }
        try {
          appendTextNode(stack[stack.length - 1]!, decodeXmlEntities(trailing))
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), pos)
        }
      } else if (trailing.trim().length > 0) {
        fail('Unexpected character data outside root element')
      }
      pos = len
      break
    }

    if (lt > pos) {
      const textSlice = src.slice(pos, lt)
      if (stack.length > 0) {
        if (textSlice.includes(']]>')) {
          fail('Illegal "]]>" sequence in character data', pos + textSlice.indexOf(']]>'))
        }
        try {
          appendTextNode(stack[stack.length - 1]!, decodeXmlEntities(textSlice))
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), pos)
        }
      } else if (textSlice.trim().length > 0) {
        fail('Unexpected character data outside root element')
      }
      pos = lt
    }

    // Now src[pos] === '<'.
    if (pos + 1 >= len) {
      fail('Unexpected end of input after "<"')
    }

    const nextCode = src.charCodeAt(pos + 1)

    if (nextCode === 0x21) {
      // '<!' -> Comment, CDATA, or DOCTYPE
      if (src.startsWith('<!--', pos)) {
        const commentStart = pos + 4
        const commentEnd = src.indexOf('-->', commentStart)
        if (commentEnd === -1) {
          fail('Unterminated XML comment', pos)
        }
        const body = src.slice(commentStart, commentEnd)
        if (body.includes('--') || body.endsWith('-')) {
          fail('Invalid "--" sequence inside XML comment', commentStart)
        }
        pos = commentEnd + 3
        continue
      }

      if (src.startsWith('<![CDATA[', pos)) {
        if (stack.length === 0) {
          fail('CDATA section is not allowed outside root element', pos)
        }
        const cdataStart = pos + 9
        const cdataEnd = src.indexOf(']]>', cdataStart)
        if (cdataEnd === -1) {
          fail('Unterminated CDATA section', pos)
        }
        appendTextNode(stack[stack.length - 1]!, src.slice(cdataStart, cdataEnd))
        pos = cdataEnd + 3
        continue
      }

      if (src.startsWith('<!DOCTYPE', pos)) {
        fail('DOCTYPE declarations are not allowed in XML input', pos)
      }

      fail('Unsupported or malformed XML markup declaration', pos)
    }

    if (nextCode === 0x3f) {
      // '<?' -> XML declaration or Processing Instruction
      const piStart = pos + 2
      const piEnd = src.indexOf('?>', piStart)
      if (piEnd === -1) {
        fail('Unterminated XML processing instruction', pos)
      }
      const targetStart = piStart
      pos = targetStart
      const target = readName()
      if (target.toLowerCase() === 'xml' && (target !== 'xml' || root !== null || stack.length > 0)) {
        if (target !== 'xml') {
          fail(`Reserved XML processing instruction target "${target}"`, targetStart)
        }
        if (root !== null || stack.length > 0) {
          fail('XML declaration is only allowed at the start of the document', targetStart)
        }
      }
      if (pos < piEnd && !isXmlWhitespace(src.charCodeAt(pos))) {
        fail('Expected whitespace after processing instruction target', pos)
      }
      pos = piEnd + 2
      continue
    }

    if (nextCode === 0x2f) {
      // '</' -> Closing tag
      const closeStart = pos
      pos += 2
      const tagName = readName()
      skipWhitespace()
      if (pos >= len || src.charCodeAt(pos) !== 0x3e) {
        fail(`Expected ">" to close tag </${tagName}>`)
      }
      pos += 1

      const open = stack.pop()
      if (open === undefined) {
        fail(`Unexpected closing tag </${tagName}> with no matching opening tag`, closeStart)
      }
      if (open.name !== tagName) {
        fail(`Mismatched closing tag </${tagName}>; expected </${open.name}>`, closeStart)
      }
      continue
    }

    // Opening or self-closing tag
    const tagStart = pos
    pos += 1
    const tagName = readName()
    const attrs: Record<string, string> = {}
    let selfClosing = false

    while (pos < len) {
      const wsStart = pos
      skipWhitespace()
      const hadWhitespace = pos > wsStart

      if (pos >= len) {
        fail(`Unterminated start tag <${tagName}>`, tagStart)
      }

      const ch = src.charCodeAt(pos)
      if (ch === 0x3e) {
        // '>'
        pos += 1
        break
      }
      if (ch === 0x2f) {
        // '/>'
        if (pos + 1 >= len || src.charCodeAt(pos + 1) !== 0x3e) {
          fail(`Expected ">" after "/" in self-closing tag <${tagName}/>`, pos)
        }
        selfClosing = true
        pos += 2
        break
      }

      if (!hadWhitespace) {
        fail(`Expected whitespace before attribute in <${tagName}>`, pos)
      }

      const attrName = readName()
      if (Object.prototype.hasOwnProperty.call(attrs, attrName)) {
        fail(`Duplicate attribute "${attrName}" on <${tagName}>`, pos)
      }
      skipWhitespace()
      if (pos >= len || src.charCodeAt(pos) !== 0x3d) {
        fail(`Expected "=" after attribute "${attrName}" in <${tagName}>`, pos)
      }
      pos += 1
      skipWhitespace()
      setOwnAttr(attrs, attrName, readAttrValue())
    }

    if (stack.length + 1 > maxDepth) {
      fail(`XML nesting depth exceeds maximum (${maxDepth})`, tagStart)
    }

    const element: XmlElement = {
      type: 'element',
      name: tagName,
      attrs,
      children: []
    }

    if (stack.length > 0) {
      stack[stack.length - 1]!.children.push(element)
    } else {
      if (root !== null) {
        fail(`Multiple root elements are not allowed (unexpected <${tagName}>)`, tagStart)
      }
      root = element
    }

    if (!selfClosing) {
      stack.push(element)
    }
  }

  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1]!
    throw new XmlError(`Unclosed XML element <${unclosed.name}>`)
  }

  if (root === null) {
    throw new XmlError('Empty XML document: no root element found')
  }

  return root
}

// --- Escaping & Serialization ---

/** Escapes text for XML character data content (strips illegal XML 1.0 control characters). */
export function escapeXmlText(value: string): string {
  return value
    .replace(ILLEGAL_XML_CONTROL_RE, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\r', '&#xD;')
}

/** Escapes a value for double-quoted XML attributes (preserving `\t`, `\n`, `\r` as numeric refs). */
export function escapeXmlAttr(value: string): string {
  return value
    .replace(ILLEGAL_XML_CONTROL_RE, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
    .replaceAll('\t', '&#x9;')
    .replaceAll('\n', '&#xA;')
    .replaceAll('\r', '&#xD;')
}

/** Creates an `XmlText` node. */
export function text(value: string): XmlText {
  return { type: 'text', text: value }
}

function collectChildren(input: XmlChildInput, out: XmlNode[]): void {
  if (input === null || input === undefined || input === false) {
    return
  }
  if (Array.isArray(input)) {
    for (const item of input) {
      collectChildren(item, out)
    }
    return
  }
  if (typeof input === 'string') {
    if (input.length > 0) {
      out.push({ type: 'text', text: input })
    }
    return
  }
  if (typeof input === 'number') {
    out.push({ type: 'text', text: String(input) })
    return
  }
  out.push(input)
}

/**
 * Builds an `XmlElement` AST node concisely.
 * Null/undefined attributes and null/undefined/false children are automatically omitted.
 */
export function el(
  name: string,
  attrs?: XmlAttrs | null,
  children?: XmlChildInput | XmlChildInput[]
): XmlElement {
  const normalizedAttrs: Record<string, string> = {}
  if (attrs !== undefined && attrs !== null) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null) {
        continue
      }
      setOwnAttr(normalizedAttrs, k, typeof v === 'string' ? v : String(v))
    }
  }

  const normalizedChildren: XmlNode[] = []
  if (children !== undefined) {
    collectChildren(children, normalizedChildren)
  }

  return {
    type: 'element',
    name,
    attrs: normalizedAttrs,
    children: normalizedChildren
  }
}

function serializeNode(node: XmlNode, chunks: string[]): void {
  if (node.type === 'text') {
    chunks.push(escapeXmlText(node.text))
    return
  }

  let open = `<${node.name}`
  for (const [key, val] of Object.entries(node.attrs)) {
    open += ` ${key}="${escapeXmlAttr(val)}"`
  }

  if (node.children.length === 0) {
    chunks.push(`${open}/>`)
    return
  }

  chunks.push(`${open}>`)
  for (const child of node.children) {
    serializeNode(child, chunks)
  }
  chunks.push(`</${node.name}>`)
}

/**
 * Serializes an `XmlNode` (typically a root `XmlElement`) to an XML string.
 * Pass `{ declaration: true }` to prepend `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`.
 */
export function serializeXml(node: XmlNode, options?: SerializeXmlOptions): string {
  const chunks: string[] = []
  if (options?.declaration === true) {
    const standalone = options.standalone === undefined ? 'yes' : options.standalone
    const standalonePart = standalone !== null ? ` standalone="${standalone}"` : ''
    chunks.push(`<?xml version="1.0" encoding="UTF-8"${standalonePart}?>`)
  }
  serializeNode(node, chunks)
  return chunks.join('')
}

// --- Ergonomic AST query helpers ---

/** Type guard returning true if `node` is an `XmlElement`. */
export function isElement(node: XmlNode | undefined): node is XmlElement {
  return node !== undefined && node.type === 'element'
}

/** Type guard returning true if `node` is an `XmlText`. */
export function isText(node: XmlNode | undefined): node is XmlText {
  return node !== undefined && node.type === 'text'
}

/** Returns the local name of a potentially namespace-prefixed XML name (`w:p` -> `p`). */
export function getLocalName(qualifiedName: string): string {
  const colon = qualifiedName.indexOf(':')
  return colon === -1 ? qualifiedName : qualifiedName.slice(colon + 1)
}

/** Returns all direct `XmlElement` children of `parent`. */
export function childElements(parent: XmlElement | XmlNode[] | undefined): XmlElement[] {
  if (parent === undefined) {
    return []
  }
  const nodes = Array.isArray(parent) ? parent : parent.children
  const out: XmlElement[] = []
  for (const child of nodes) {
    if (child.type === 'element') {
      out.push(child)
    }
  }
  return out
}

/** Finds the first direct child `XmlElement` matching `name`. */
export function findChild(
  parent: XmlElement | XmlNode[] | undefined,
  name: string
): XmlElement | undefined {
  if (parent === undefined) {
    return undefined
  }
  const nodes = Array.isArray(parent) ? parent : parent.children
  for (const child of nodes) {
    if (child.type === 'element' && child.name === name) {
      return child
    }
  }
  return undefined
}

/** Finds all direct child `XmlElement`s matching `name` in document order. */
export function findChildren(
  parent: XmlElement | XmlNode[] | undefined,
  name: string
): XmlElement[] {
  if (parent === undefined) {
    return []
  }
  const nodes = Array.isArray(parent) ? parent : parent.children
  const out: XmlElement[] = []
  for (const child of nodes) {
    if (child.type === 'element' && child.name === name) {
      out.push(child)
    }
  }
  return out
}

/** Depth-first search for the first descendant `XmlElement` matching `name`. */
export function findDescendant(
  parent: XmlElement | XmlNode[] | undefined,
  name: string
): XmlElement | undefined {
  if (parent === undefined) {
    return undefined
  }
  const nodes = Array.isArray(parent) ? parent : parent.children
  for (const child of nodes) {
    if (child.type !== 'element') {
      continue
    }
    if (child.name === name) {
      return child
    }
    const nested = findDescendant(child.children, name)
    if (nested !== undefined) {
      return nested
    }
  }
  return undefined
}

/** Depth-first search collecting all descendant `XmlElement`s matching `name` in document order. */
export function findDescendants(
  parent: XmlElement | XmlNode[] | undefined,
  name: string
): XmlElement[] {
  const out: XmlElement[] = []
  if (parent === undefined) {
    return out
  }
  const walk = (nodes: XmlNode[]): void => {
    for (const child of nodes) {
      if (child.type !== 'element') {
        continue
      }
      if (child.name === name) {
        out.push(child)
      }
      walk(child.children)
    }
  }
  walk(Array.isArray(parent) ? parent : parent.children)
  return out
}

/** Returns the string value of attribute `name` on `element`, or `undefined` if absent. */
export function getAttr(element: XmlElement | undefined, name: string): string | undefined {
  if (element === undefined) {
    return undefined
  }
  return Object.prototype.hasOwnProperty.call(element.attrs, name)
    ? element.attrs[name]
    : undefined
}

/**
 * Returns the concatenated text content of `node` (recursive, matching DOM `textContent`),
 * or `''` if `node` is `undefined`.
 */
export function getText(node: XmlNode | undefined): string {
  if (node === undefined) {
    return ''
  }
  if (node.type === 'text') {
    return node.text
  }
  if (node.children.length === 0) {
    return ''
  }
  if (node.children.length === 1 && node.children[0]!.type === 'text') {
    return node.children[0]!.text
  }
  let out = ''
  const walk = (nodes: XmlNode[]): void => {
    for (const child of nodes) {
      if (child.type === 'text') {
        out += child.text
      } else {
        walk(child.children)
      }
    }
  }
  walk(node.children)
  return out
}
