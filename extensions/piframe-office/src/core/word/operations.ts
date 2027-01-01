/**
 * Pure Word document block AST, Markdown -> TipTap HTML converter,
 * formatting-preserving text replacement, section lookup, and surgical table operations.
 * Zero runtime npm dependencies.
 */

import {
  type HtmlElementNode,
  type HtmlNode,
  parseHtmlFragment,
  sanitizeOfficeHtml
} from '../../main/project/office/docx-reader'

export type WordBlockKind =
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'table'
  | 'blockquote'
  | 'code'
  | 'hr'
  | 'other'

export interface WordBlock {
  index: number
  kind: WordBlockKind
  /** Heading level (1..6) when `kind === 'heading'`. */
  level?: number
  /** Exact serialized HTML of this top-level block. */
  html: string
  /** Clean Markdown representation of this block. */
  markdown: string
  /** Plain text content of this block (for search & outline). */
  text: string
  /** Row count when `kind === 'table'`. */
  tableRows?: number
  /** Column count when `kind === 'table'`. */
  tableCols?: number
}

const VOID_HTML_TAGS = new Set(['br', 'hr', 'img', 'col'])

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Serialize an `HtmlNode[]` AST back to valid HTML without losing attributes or inline styles. */
export function serializeHtmlNodes(nodes: HtmlNode[]): string {
  let out = ''
  for (const node of nodes) {
    if (node.kind === 'text') {
      out += escapeHtmlText(node.text)
      continue
    }
    const tag = node.tag.toLowerCase()
    const attrParts: string[] = []
    for (const [key, val] of Object.entries(node.attrs)) {
      attrParts.push(`${key}="${escapeHtmlAttr(val)}"`)
    }
    const attrStr = attrParts.length > 0 ? ` ${attrParts.join(' ')}` : ''
    if (VOID_HTML_TAGS.has(tag)) {
      out += `<${tag}${attrStr}>`
    } else {
      out += `<${tag}${attrStr}>${serializeHtmlNodes(node.children)}</${tag}>`
    }
  }
  return out
}

function collectPlainText(nodes: HtmlNode[]): string {
  let out = ''
  for (const node of nodes) {
    if (node.kind === 'text') {
      out += node.text
    } else if (node.tag.toLowerCase() === 'br') {
      out += '\n'
    } else {
      out += collectPlainText(node.children)
    }
  }
  return out
}

function inlineNodesToMarkdown(nodes: HtmlNode[]): string {
  let out = ''
  for (const node of nodes) {
    if (node.kind === 'text') {
      out += node.text
      continue
    }
    const tag = node.tag.toLowerCase()
    if (tag === 'br') {
      out += '\n'
    } else if (tag === 'img') {
      const alt = node.attrs.alt?.trim()
      out += alt && alt.length > 0 ? `[image: ${alt}]` : '[image]'
    } else if (tag === 'a') {
      const label = inlineNodesToMarkdown(node.children).trim()
      const href = node.attrs.href?.trim()
      out += href && label.length > 0 ? `[${label}](${href})` : label
    } else if (tag === 'code') {
      out += `\`${inlineNodesToMarkdown(node.children)}\``
    } else if (tag === 'strong' || tag === 'b') {
      const inner = inlineNodesToMarkdown(node.children)
      out += inner.length > 0 ? `**${inner}**` : ''
    } else if (tag === 'em' || tag === 'i') {
      const inner = inlineNodesToMarkdown(node.children)
      out += inner.length > 0 ? `*${inner}*` : ''
    } else if (tag === 's' || tag === 'del' || tag === 'strike') {
      const inner = inlineNodesToMarkdown(node.children)
      out += inner.length > 0 ? `~~${inner}~~` : ''
    } else {
      out += inlineNodesToMarkdown(node.children)
    }
  }
  return out
}

function escapePipeCell(text: string): string {
  return text.replaceAll('|', '\\|').replace(/\r?\n/g, ' ').trim()
}

function getTableRows(tableEl: HtmlElementNode): HtmlElementNode[] {
  const trs: HtmlElementNode[] = []
  for (const child of tableEl.children) {
    if (child.kind !== 'element') continue
    const tag = child.tag.toLowerCase()
    if (tag === 'tr') {
      trs.push(child)
    } else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
      for (const grand of child.children) {
        if (grand.kind === 'element' && grand.tag.toLowerCase() === 'tr') {
          trs.push(grand)
        }
      }
    }
  }
  return trs
}

function getRowCells(trEl: HtmlElementNode): HtmlElementNode[] {
  return trEl.children.filter(
    (c): c is HtmlElementNode =>
      c.kind === 'element' && (c.tag.toLowerCase() === 'td' || c.tag.toLowerCase() === 'th')
  )
}

function tableElementToMarkdown(tableEl: HtmlElementNode): {
  markdown: string
  rows: number
  cols: number
} {
  const trs = getTableRows(tableEl)
  const grid: string[][] = []
  let maxCols = 0
  for (const tr of trs) {
    const rowCells: string[] = []
    for (const cell of getRowCells(tr)) {
      rowCells.push(escapePipeCell(inlineNodesToMarkdown(cell.children)))
      const colspan = Number.parseInt(cell.attrs.colspan ?? '1', 10)
      if (Number.isInteger(colspan) && colspan > 1) {
        for (let k = 1; k < colspan; k++) rowCells.push('')
      }
    }
    if (rowCells.length > 0) {
      maxCols = Math.max(maxCols, rowCells.length)
      grid.push(rowCells)
    }
  }
  if (grid.length === 0 || maxCols === 0) {
    return { markdown: '', rows: trs.length, cols: 0 }
  }
  const pad = (r: string[]): string[] => {
    const copy = [...r]
    while (copy.length < maxCols) copy.push('')
    return copy
  }
  const header = pad(grid[0]!)
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`
  ]
  for (let i = 1; i < grid.length; i++) {
    lines.push(`| ${pad(grid[i]!).join(' | ')} |`)
  }
  return { markdown: lines.join('\n'), rows: grid.length, cols: maxCols }
}

function listElementToMarkdown(listEl: HtmlElementNode, ordered: boolean, depth: number): string {
  const lines: string[] = []
  const indent = '  '.repeat(depth)
  let index = 1
  for (const child of listEl.children) {
    if (child.kind !== 'element' || child.tag.toLowerCase() !== 'li') continue
    const prefix = ordered ? `${index}. ` : '- '
    index++
    const itemParts: string[] = []
    const nested: string[] = []
    for (const liChild of child.children) {
      if (liChild.kind === 'element') {
        const subTag = liChild.tag.toLowerCase()
        if (subTag === 'ul') {
          nested.push(listElementToMarkdown(liChild, false, depth + 1))
          continue
        }
        if (subTag === 'ol') {
          nested.push(listElementToMarkdown(liChild, true, depth + 1))
          continue
        }
        if (subTag === 'p') {
          const text = inlineNodesToMarkdown(liChild.children).trim()
          if (text) itemParts.push(text)
          continue
        }
      }
      const text = inlineNodesToMarkdown([liChild]).trim()
      if (text) itemParts.push(text)
    }
    lines.push(`${indent}${prefix}${itemParts.join(' ')}`)
    for (const sub of nested) {
      if (sub) lines.push(sub)
    }
  }
  return lines.join('\n')
}

function blockNodeToInfo(node: HtmlNode, index: number): WordBlock | null {
  if (node.kind === 'text') {
    const trimmed = node.text.trim()
    if (!trimmed) return null
    return {
      index,
      kind: 'paragraph',
      html: `<p>${escapeHtmlText(trimmed)}</p>`,
      markdown: trimmed,
      text: trimmed
    }
  }

  const tag = node.tag.toLowerCase()
  const html = serializeHtmlNodes([node])

  if (/^h[1-6]$/.test(tag)) {
    const level = Number.parseInt(tag[1]!, 10)
    const md = inlineNodesToMarkdown(node.children).trim()
    const text = collectPlainText(node.children).trim()
    return {
      index,
      kind: 'heading',
      level,
      html,
      markdown: `${'#'.repeat(level)} ${md}`,
      text
    }
  }

  if (tag === 'p') {
    const md = inlineNodesToMarkdown(node.children).trim()
    const text = collectPlainText(node.children).trim()
    return {
      index,
      kind: 'paragraph',
      html,
      markdown: md,
      text
    }
  }

  if (tag === 'ul' || tag === 'ol') {
    const md = listElementToMarkdown(node, tag === 'ol', 0)
    const text = collectPlainText(node.children).trim()
    return { index, kind: 'list', html, markdown: md, text }
  }

  if (tag === 'table') {
    const { markdown, rows, cols } = tableElementToMarkdown(node)
    const text = collectPlainText(node.children).trim()
    return {
      index,
      kind: 'table',
      html,
      markdown,
      text,
      tableRows: rows,
      tableCols: cols
    }
  }

  if (tag === 'blockquote') {
    const innerBlocks = parseDocumentBlocks(serializeHtmlNodes(node.children))
    const innerMd =
      innerBlocks.length > 0
        ? innerBlocks.map((b) => b.markdown).join('\n\n')
        : inlineNodesToMarkdown(node.children).trim()
    const quoted = innerMd
      .split('\n')
      .map((line) => (line.trim().length > 0 ? `> ${line}` : '>'))
      .join('\n')
    return {
      index,
      kind: 'blockquote',
      html,
      markdown: quoted,
      text: collectPlainText(node.children).trim()
    }
  }

  if (tag === 'pre') {
    const code = collectPlainText(node.children).replace(/\r\n?/g, '\n')
    return {
      index,
      kind: 'code',
      html,
      markdown: `\`\`\`\n${code}\n\`\`\``,
      text: code
    }
  }

  if (tag === 'hr') {
    return { index, kind: 'hr', html: '<hr>', markdown: '---', text: '' }
  }

  const text = collectPlainText(node.children).trim()
  const md = inlineNodesToMarkdown(node.children).trim()
  return { index, kind: 'other', html, markdown: md, text }
}

/** Parse a TipTap HTML document into an ordered list of addressable top-level blocks. */
export function parseDocumentBlocks(html: string): WordBlock[] {
  const nodes = parseHtmlFragment(html)
  const blocks: WordBlock[] = []

  const collect = (items: HtmlNode[]): void => {
    for (const node of items) {
      if (node.kind === 'element' && node.tag.toLowerCase() === 'div') {
        collect(node.children)
        continue
      }
      const info = blockNodeToInfo(node, blocks.length)
      if (info) blocks.push(info)
    }
  }

  collect(nodes)
  return blocks
}

/** Reassemble top-level blocks back into a sanitized HTML document string. */
export function serializeDocumentBlocks(blocks: WordBlock[]): string {
  if (blocks.length === 0) return '<p></p>'
  return blocks.map((b) => b.html).join('')
}

/** Render inline Markdown syntax into sanitized TipTap-compatible inline HTML. */
export function renderInlineMarkdown(raw: string): string {
  let out = ''
  let i = 0
  const len = raw.length

  while (i < len) {
    const ch = raw[i]!

    // Backslash escape for punctuation
    if (ch === '\\' && i + 1 < len && /[\\`*_{}[\]()#+\-.!~|]/.test(raw[i + 1]!)) {
      out += escapeHtmlText(raw[i + 1]!)
      i += 2
      continue
    }

    // Inline code: `...`
    if (ch === '`') {
      const close = raw.indexOf('`', i + 1)
      if (close > i + 1) {
        out += `<code>${escapeHtmlText(raw.slice(i + 1, close))}</code>`
        i = close + 1
        continue
      }
    }

    // Link: [label](url)
    if (ch === '[') {
      const closeBracket = raw.indexOf(']', i + 1)
      if (closeBracket > i + 1 && raw[closeBracket + 1] === '(') {
        const closeParen = raw.indexOf(')', closeBracket + 2)
        if (closeParen > closeBracket + 2) {
          const label = raw.slice(i + 1, closeBracket)
          const href = raw.slice(closeBracket + 2, closeParen).trim()
          if (/^(https?:|mailto:|#)/i.test(href)) {
            out += `<a href="${escapeHtmlAttr(href)}">${renderInlineMarkdown(label)}</a>`
            i = closeParen + 1
            continue
          }
        }
      }
    }

    // Bold + italic: ***...***
    if (raw.startsWith('***', i)) {
      const close = raw.indexOf('***', i + 3)
      if (close > i + 3) {
        out += `<strong><em>${renderInlineMarkdown(raw.slice(i + 3, close))}</em></strong>`
        i = close + 3
        continue
      }
    }

    // Bold: **...** or __...__
    if (raw.startsWith('**', i) || raw.startsWith('__', i)) {
      const delim = raw.slice(i, i + 2)
      const close = raw.indexOf(delim, i + 2)
      if (close > i + 2) {
        out += `<strong>${renderInlineMarkdown(raw.slice(i + 2, close))}</strong>`
        i = close + 2
        continue
      }
    }

    // Strikethrough: ~~...~~
    if (raw.startsWith('~~', i)) {
      const close = raw.indexOf('~~', i + 2)
      if (close > i + 2) {
        out += `<s>${renderInlineMarkdown(raw.slice(i + 2, close))}</s>`
        i = close + 2
        continue
      }
    }

    // Italic: *...* or _..._
    if ((ch === '*' || ch === '_') && raw[i + 1] !== ' ' && raw[i + 1] !== ch) {
      const close = raw.indexOf(ch, i + 1)
      if (close > i + 1 && raw[close - 1] !== ' ') {
        // Avoid matching underscores inside identifiers like foo_bar_baz
        const prev = i > 0 ? raw[i - 1]! : ''
        const next = close + 1 < len ? raw[close + 1]! : ''
        const insideWord = ch === '_' && /[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next)
        if (!insideWord) {
          out += `<em>${renderInlineMarkdown(raw.slice(i + 1, close))}</em>`
          i = close + 1
          continue
        }
      }
    }

    out += escapeHtmlText(ch)
    i++
  }

  return out
}

function splitMarkdownTableRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1)
  const cells: string[] = []
  let current = ''
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|'
      i++
    } else if (trimmed[i] === '|') {
      cells.push(current.trim())
      current = ''
    } else {
      current += trimmed[i]
    }
  }
  cells.push(current.trim())
  return cells
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('|')) return false
  const cells = splitMarkdownTableRow(trimmed)
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c.trim()))
}

const LIST_LINE_RE = /^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/

function parseMarkdownList(
  lines: string[],
  startIdx: number
): { html: string; nextIdx: number } {
  interface ListItem {
    indent: number
    ordered: boolean
    text: string
  }
  const items: ListItem[] = []
  let idx = startIdx
  while (idx < lines.length) {
    const match = LIST_LINE_RE.exec(lines[idx]!)
    if (!match) break
    items.push({
      indent: match[1]!.replace(/\t/g, '  ').length,
      ordered: match[3] !== undefined,
      text: match[4]!
    })
    idx++
  }

  const buildLevel = (start: number, minIndent: number): { html: string; end: number } => {
    const ordered = items[start]!.ordered
    const tag = ordered ? 'ol' : 'ul'
    let html = `<${tag}>`
    let i = start
    while (i < items.length && items[i]!.indent >= minIndent) {
      if (items[i]!.indent > minIndent) {
        // Malformed deeper indent without parent; treat at current level
        break
      }
      if (items[i]!.ordered !== ordered) break
      const item = items[i]!
      i++
      let nestedHtml = ''
      while (i < items.length && items[i]!.indent > minIndent) {
        const sub = buildLevel(i, items[i]!.indent)
        nestedHtml += sub.html
        i = sub.end
      }
      html += `<li><p>${renderInlineMarkdown(item.text)}</p>${nestedHtml}</li>`
    }
    html += `</${tag}>`
    return { html, end: i }
  }

  let combined = ''
  let cursor = 0
  while (cursor < items.length) {
    const res = buildLevel(cursor, items[cursor]!.indent)
    combined += res.html
    cursor = res.end
  }
  return { html: combined, nextIdx: idx }
}

/**
 * Convert clean Markdown into sanitized TipTap-compatible HTML consumed by `writeDocxBuffer`.
 */
export function markdownToOfficeHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const blocks: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]!
    const trimmed = line.trim()

    if (!trimmed) {
      i++
      continue
    }

    // Fenced code block
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed)
    if (fenceMatch) {
      const fence = fenceMatch[1]!
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i]!.trim().startsWith(fence)) {
        codeLines.push(lines[i]!)
        i++
      }
      if (i < lines.length) i++
      blocks.push(`<pre><code>${escapeHtmlText(codeLines.join('\n'))}</code></pre>`)
      continue
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      blocks.push('<hr>')
      i++
      continue
    }

    // ATX Heading
    const headingMatch = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(trimmed)
    if (headingMatch) {
      const level = headingMatch[1]!.length
      blocks.push(`<h${level}>${renderInlineMarkdown(headingMatch[2]!)}</h${level}>`)
      i++
      continue
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ''))
        i++
      }
      blocks.push(`<blockquote>${markdownToOfficeHtml(quoteLines.join('\n'))}</blockquote>`)
      continue
    }

    // GFM Pipe Table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1]!)
    ) {
      const headerCells = splitMarkdownTableRow(line)
      i += 2
      const bodyRows: string[][] = []
      while (i < lines.length && lines[i]!.trim().includes('|') && lines[i]!.trim().length > 0) {
        bodyRows.push(splitMarkdownTableRow(lines[i]!))
        i++
      }
      const colCount = Math.max(
        headerCells.length,
        ...bodyRows.map((r) => r.length)
      )
      const padRow = (cells: string[]): string[] => {
        const out = [...cells]
        while (out.length < colCount) out.push('')
        return out
      }
      const trs: string[] = [
        `<tr>${padRow(headerCells)
          .map((c) => `<th><p>${renderInlineMarkdown(c)}</p></th>`)
          .join('')}</tr>`
      ]
      for (const row of bodyRows) {
        trs.push(
          `<tr>${padRow(row)
            .map((c) => `<td><p>${renderInlineMarkdown(c)}</p></td>`)
            .join('')}</tr>`
        )
      }
      blocks.push(`<table><tbody>${trs.join('')}</tbody></table>`)
      continue
    }

    // List (ul / ol)
    if (LIST_LINE_RE.test(line)) {
      const { html, nextIdx } = parseMarkdownList(lines, i)
      blocks.push(html)
      i = nextIdx
      continue
    }

    // Paragraph (collect contiguous plain lines)
    const paraLines: string[] = []
    while (i < lines.length) {
      const curr = lines[i]!
      const currTrim = curr.trim()
      if (
        !currTrim ||
        /^(`{3,}|~{3,})/.test(currTrim) ||
        /^(?:---+|\*\*\*+|___+)$/.test(currTrim) ||
        /^#{1,6}\s+/.test(currTrim) ||
        currTrim.startsWith('>') ||
        LIST_LINE_RE.test(curr) ||
        (currTrim.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]!))
      ) {
        break
      }
      paraLines.push(currTrim)
      i++
    }
    if (paraLines.length > 0) {
      blocks.push(`<p>${paraLines.map(renderInlineMarkdown).join('<br>')}</p>`)
    }
  }

  return sanitizeOfficeHtml(blocks.join('') || '<p></p>')
}

/** Convert user-supplied `{ markdown?, html? }` content into sanitized TipTap HTML blocks. */
export function resolveWordContentHtml(input: { markdown?: string; html?: string }): string {
  if (typeof input.html === 'string' && typeof input.markdown === 'string') {
    throw new Error('Provide either "markdown" or "html", not both.')
  }
  if (typeof input.html === 'string') {
    return sanitizeOfficeHtml(input.html)
  }
  if (typeof input.markdown === 'string') {
    return markdownToOfficeHtml(input.markdown)
  }
  throw new Error('Either "markdown" or "html" content must be provided.')
}

export interface ReplaceTextOptions {
  blockIndex?: number
  matchCase?: boolean
  regex?: boolean
  replaceAll?: boolean
  expectedCount?: number
}

export interface ReplaceTextResult {
  html: string
  replacements: number
  matchedBlocks: number[]
}

function buildSearchRegex(find: string, matchCase: boolean, useRegex: boolean): RegExp {
  const source = useRegex ? find : find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(source, matchCase ? 'g' : 'gi')
}

function replaceInHtmlTextNodes(
  nodes: HtmlNode[],
  pattern: RegExp,
  replacement: string,
  replaceAll: boolean,
  state: { count: number; stop: boolean }
): HtmlNode[] {
  return nodes.map((node) => {
    if (state.stop) return node
    if (node.kind === 'text') {
      pattern.lastIndex = 0
      if (!pattern.test(node.text)) return node
      pattern.lastIndex = 0
      let nextText = ''
      let lastIdx = 0
      let match: RegExpExecArray | null
      while ((match = pattern.exec(node.text)) !== null) {
        if (match[0].length === 0) {
          pattern.lastIndex++
          continue
        }
        nextText += node.text.slice(lastIdx, match.index) + replacement
        lastIdx = match.index + match[0].length
        state.count++
        if (!replaceAll) {
          state.stop = true
          break
        }
      }
      nextText += node.text.slice(lastIdx)
      return { kind: 'text', text: nextText }
    }
    return {
      ...node,
      children: replaceInHtmlTextNodes(node.children, pattern, replacement, replaceAll, state)
    }
  })
}

/**
 * Find-and-replace text across a Word document (or a single block) while preserving inline
 * formatting tags (`<strong>`, `<em>`, links, colors, highlights).
 */
export function replaceTextInDocumentHtml(
  html: string,
  find: string,
  replace: string,
  options: ReplaceTextOptions = {}
): ReplaceTextResult {
  if (!find) {
    throw new Error('replaceText: "find" must be a non-empty string.')
  }
  const matchCase = options.matchCase ?? true
  const useRegex = options.regex ?? false
  const replaceAll = options.replaceAll ?? false
  const pattern = buildSearchRegex(find, matchCase, useRegex)

  const blocks = parseDocumentBlocks(html)
  if (options.blockIndex !== undefined) {
    if (
      !Number.isInteger(options.blockIndex) ||
      options.blockIndex < 0 ||
      options.blockIndex >= blocks.length
    ) {
      throw new Error(
        `replaceText: blockIndex ${options.blockIndex} out of range (0..${Math.max(0, blocks.length - 1)}).`
      )
    }
  }

  const state = { count: 0, stop: false }
  const matchedBlocks: number[] = []
  const nextBlocks = blocks.map((block, idx) => {
    if (options.blockIndex !== undefined && idx !== options.blockIndex) return block
    if (state.stop) return block
    const before = state.count
    const parsed = parseHtmlFragment(block.html)
    const replacedNodes = replaceInHtmlTextNodes(parsed, pattern, replace, replaceAll, state)
    if (state.count > before) {
      matchedBlocks.push(idx)
      return { ...block, html: serializeHtmlNodes(replacedNodes) }
    }
    return block
  })

  if (options.expectedCount !== undefined && state.count !== options.expectedCount) {
    throw new Error(
      `replaceText: expected ${options.expectedCount} match(es) for "${find}", but found ${state.count}.`
    )
  }
  if (state.count === 0) {
    throw new Error(`replaceText: no match found for "${find}".`)
  }

  return {
    html: serializeDocumentBlocks(nextBlocks),
    replacements: state.count,
    matchedBlocks
  }
}

/**
 * Find the block index right after a heading's section (before the next heading of equal or
 * higher level, or end of document). Matches heading text case-insensitively (exact first, then substring).
 */
export function findHeadingSectionEnd(blocks: WordBlock[], headingQuery: string): number {
  const needle = headingQuery.trim().toLowerCase()
  if (!needle) {
    throw new Error('insertBlocks: "heading" must be a non-empty string when position="underHeading".')
  }

  const headingBlocks = blocks.filter((b) => b.kind === 'heading')
  let target = headingBlocks.find((b) => b.text.trim().toLowerCase() === needle)
  if (!target) {
    target = headingBlocks.find((b) => b.text.trim().toLowerCase().includes(needle))
  }
  if (!target) {
    const available = headingBlocks.map((h) => `"${h.text}"`).join(', ') || '(no headings in document)'
    throw new Error(`Heading "${headingQuery}" not found. Available headings: ${available}`)
  }

  const targetLevel = target.level ?? 1
  for (let i = target.index + 1; i < blocks.length; i++) {
    const curr = blocks[i]!
    if (curr.kind === 'heading' && (curr.level ?? 1) <= targetLevel) {
      return i
    }
  }
  return blocks.length
}

function locateTableBlockIndex(
  blocks: WordBlock[],
  selector: { blockIndex?: number; tableIndex?: number }
): number {
  if (selector.blockIndex !== undefined) {
    const block = blocks[selector.blockIndex]
    if (!block || block.kind !== 'table') {
      throw new Error(`Block [${selector.blockIndex}] is not a table.`)
    }
    return selector.blockIndex
  }

  const tableBlocks = blocks.filter((b) => b.kind === 'table')
  const idx = selector.tableIndex ?? 0
  if (idx < 0 || idx >= tableBlocks.length) {
    throw new Error(
      `tableIndex ${idx} out of range (document contains ${tableBlocks.length} table(s)).`
    )
  }
  return tableBlocks[idx]!.index
}

/** Update a single cell inside a Word table while preserving surrounding rows, cells, and styles. */
export function updateTableCellInHtml(
  html: string,
  params: {
    blockIndex?: number
    tableIndex?: number
    row: number
    col: number
    markdown?: string
    html?: string
  }
): string {
  const blocks = parseDocumentBlocks(html)
  const targetBlockIdx = locateTableBlockIndex(blocks, params)
  const nodes = parseHtmlFragment(blocks[targetBlockIdx]!.html)
  const tableEl = nodes.find(
    (n): n is HtmlElementNode => n.kind === 'element' && n.tag.toLowerCase() === 'table'
  )
  if (!tableEl) throw new Error('Failed to parse table element.')

  const rows = getTableRows(tableEl)
  if (!Number.isInteger(params.row) || params.row < 0 || params.row >= rows.length) {
    throw new Error(`updateTableCell: row ${params.row} out of range (0..${Math.max(0, rows.length - 1)}).`)
  }
  const cells = getRowCells(rows[params.row]!)
  if (!Number.isInteger(params.col) || params.col < 0 || params.col >= cells.length) {
    throw new Error(`updateTableCell: col ${params.col} out of range (0..${Math.max(0, cells.length - 1)}).`)
  }

  const cellContentHtml = resolveWordContentHtml({ markdown: params.markdown, html: params.html })
  cells[params.col]!.children = parseHtmlFragment(cellContentHtml)

  const nextBlocks = blocks.map((b, idx) =>
    idx === targetBlockIdx ? { ...b, html: serializeHtmlNodes(nodes) } : b
  )
  return serializeDocumentBlocks(nextBlocks)
}

/** Append a new row to an existing Word table. */
export function appendTableRowInHtml(
  html: string,
  params: {
    blockIndex?: number
    tableIndex?: number
    cells: string[]
    format?: 'markdown' | 'html'
  }
): string {
  const blocks = parseDocumentBlocks(html)
  const targetBlockIdx = locateTableBlockIndex(blocks, params)
  const nodes = parseHtmlFragment(blocks[targetBlockIdx]!.html)
  const tableEl = nodes.find(
    (n): n is HtmlElementNode => n.kind === 'element' && n.tag.toLowerCase() === 'table'
  )
  if (!tableEl) throw new Error('Failed to parse table element.')

  const existingRows = getTableRows(tableEl)
  const existingCols = existingRows.reduce((max, tr) => Math.max(max, getRowCells(tr).length), 0)
  const colCount = Math.max(existingCols, params.cells.length, 1)

  const tdNodes: HtmlElementNode[] = []
  for (let c = 0; c < colCount; c++) {
    const raw = params.cells[c] ?? ''
    const cellHtml =
      params.format === 'html'
        ? sanitizeOfficeHtml(raw || '<p></p>')
        : `<p>${renderInlineMarkdown(raw)}</p>`
    tdNodes.push({
      kind: 'element',
      tag: 'td',
      attrs: {},
      children: parseHtmlFragment(cellHtml)
    })
  }
  const newRow: HtmlElementNode = { kind: 'element', tag: 'tr', attrs: {}, children: tdNodes }

  const tbody = tableEl.children.find(
    (c): c is HtmlElementNode => c.kind === 'element' && c.tag.toLowerCase() === 'tbody'
  )
  if (tbody) {
    tbody.children.push(newRow)
  } else {
    tableEl.children.push(newRow)
  }

  const nextBlocks = blocks.map((b, idx) =>
    idx === targetBlockIdx ? { ...b, html: serializeHtmlNodes(nodes) } : b
  )
  return serializeDocumentBlocks(nextBlocks)
}

/** Delete a row from an existing Word table by 0-based row index. */
export function deleteTableRowInHtml(
  html: string,
  params: {
    blockIndex?: number
    tableIndex?: number
    row: number
  }
): string {
  const blocks = parseDocumentBlocks(html)
  const targetBlockIdx = locateTableBlockIndex(blocks, params)
  const nodes = parseHtmlFragment(blocks[targetBlockIdx]!.html)
  const tableEl = nodes.find(
    (n): n is HtmlElementNode => n.kind === 'element' && n.tag.toLowerCase() === 'table'
  )
  if (!tableEl) throw new Error('Failed to parse table element.')

  const rows = getTableRows(tableEl)
  if (!Number.isInteger(params.row) || params.row < 0 || params.row >= rows.length) {
    throw new Error(`deleteTableRow: row ${params.row} out of range (0..${Math.max(0, rows.length - 1)}).`)
  }
  if (rows.length <= 1) {
    throw new Error('deleteTableRow: cannot delete the only remaining row in a table (use deleteBlocks instead).')
  }

  const targetTr = rows[params.row]!
  const removeTr = (container: HtmlElementNode): boolean => {
    const idx = container.children.indexOf(targetTr)
    if (idx >= 0) {
      container.children.splice(idx, 1)
      return true
    }
    for (const child of container.children) {
      if (child.kind === 'element' && removeTr(child)) return true
    }
    return false
  }
  removeTr(tableEl)

  const nextBlocks = blocks.map((b, idx) =>
    idx === targetBlockIdx ? { ...b, html: serializeHtmlNodes(nodes) } : b
  )
  return serializeDocumentBlocks(nextBlocks)
}
