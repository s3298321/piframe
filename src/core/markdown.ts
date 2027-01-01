import MarkdownIt from 'markdown-it'
import type { StateCore, StateInline, Token } from 'markdown-it'
import DOMPurify from 'dompurify'
import { renderFormula } from './formula'
import { unescapeHtml } from './html'
import { resolveProjectFileHref } from './project-link'

export const ALLOWED_TAGS = [
  'p', 'br', 'hr', 'strong', 'em', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'img', 'table', 'thead', 'tbody', 'tr',
  'th', 'td', 'del', 's', 'ins', 'sup', 'sub', 'span', 'div'
]

export const ALLOWED_ATTR = ['href', 'title', 'rel', 'src', 'alt', 'class', 'style', 'align', 'tabindex']

/** Allow http(s), mailto, piframe-asset, and relative URIs (rejecting javascript:/vbscript:/file:/data:). */
export const ALLOWED_URI_REGEXP =
  /^(?:(?:https?|mailto|piframe-asset):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i

const SAFE_IMAGE_SRC_REGEXP = /^(?:https?|piframe-asset):/i

export interface RenderMarkdownOptions {
  /** Active project root path; allows `file://` links targeting files inside the project to resolve safely. */
  projectPath?: string
}

function inlineFormula(state: StateInline, silent: boolean): boolean {
  const { src, pos, posMax } = state
  const dollar = src[pos] === '$'
  if (!dollar && !src.startsWith('\\(', pos)) return false
  const start = pos + (dollar ? 1 : 2)
  if (
    start >= posMax ||
    (dollar && (src[pos - 1] === '$' || src[start] === '$' || /\s/.test(src[start]!)))
  ) {
    return false
  }

  const close = dollar ? '$' : '\\)'
  for (let end = start; end < posMax; end++) {
    const ch = src[end]
    if (ch === '\n' || ch === '`') break
    if (end + close.length <= posMax && src.startsWith(close, end)) {
      // A dollar followed by a digit usually starts a currency amount.
      if (end === start || (dollar && (/\s/.test(src[end - 1]!) || /[\d$]/.test(src[end + 1] ?? '')))) {
        break
      }
      if (!silent) {
        const token = state.push('piframe_inline_formula', '', 0)
        token.content = src.slice(start, end)
        token.markup = src.slice(pos, start)
        token.meta = { mathStart: start }
      }
      state.pos = end + close.length
      return true
    }
    if (ch === '\\') {
      if (!dollar && src[end + 1] === '(') break
      if (src[end + 1] !== '\n') end++
    }
  }
  return false
}

/** Protect bare pipe characters inside inline math within GFM table rows. */
function protectTableMath(state: StateCore): void {
  if (state.inlineMode || !state.src.includes('|') || !state.src.includes('-')) return
  const lines = state.src.split('\n')
  const candidates = lines.map((line) => {
    if (!line.includes('|') || !(line.includes('$') || line.includes('\\('))) return line
    const tokens: Token[] = []
    state.md.inline.parse(line, state.md, state.env, tokens)
    const pipes = new Set<number>()
    for (const token of tokens) {
      const start = token.meta?.mathStart
      if (token.type !== 'piframe_inline_formula' || typeof start !== 'number') continue
      for (const match of token.content.matchAll(/(?<!\\)\|/g)) {
        pipes.add(start + match.index)
      }
    }
    return pipes.size ? line.replace(/\|/g, (pipe, offset: number) => (pipes.has(offset) ? '\\|' : pipe)) : line
  })
  if (candidates.every((line, i) => line === lines[i])) return

  const blocks: Token[] = []
  state.md.block.parse(candidates.join('\n'), state.md, { ...state.env }, blocks)
  for (const block of blocks) {
    if (block.type !== 'table_open' || !block.map) continue
    const [start, end] = block.map
    if (!/(?<!\\)\|/.test(candidates[start]!) && !lines[start + 1]?.includes('|')) continue
    for (let row = start; row < end; row++) lines[row] = candidates[row]!
  }
  state.src = lines.join('\n')
}

function createMarkdownParser() {
  const md = new MarkdownIt('commonmark', {
    html: false,
    linkify: true,
    typographer: true
  })
  md.enable(['table', 'strikethrough'])

  const defaultValidateLink = md.validateLink.bind(md)
  md.validateLink = (url: string): boolean => {
    if (/^file:\/\//i.test(url.trim())) return true
    return defaultValidateLink(url)
  }

  const defaultLinkOpen = md.renderer.rules.link_open
  const defaultLinkClose = md.renderer.rules.link_close

  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx]!
    const href = String(token.attrGet('href') ?? '')
    if (/^file:\/\//i.test(href.trim())) {
      const projectPath = typeof env?.projectPath === 'string' ? env.projectPath : ''
      const relPath = projectPath ? resolveProjectFileHref(href, projectPath) : null
      if (relPath) {
        const encoded = relPath
          .split('/')
          .map((segment) => encodeURIComponent(segment))
          .join('/')
        token.attrSet('href', `piframe-asset://project/${encoded}`)
      } else {
        token.meta = { ...(token.meta ?? {}), dropLink: true }
        let depth = 1
        for (let j = idx + 1; j < tokens.length; j++) {
          if (tokens[j]!.type === 'link_open') depth++
          else if (tokens[j]!.type === 'link_close') {
            depth--
            if (depth === 0) {
              tokens[j]!.meta = { ...(tokens[j]!.meta ?? {}), dropLink: true }
              break
            }
          }
        }
        return ''
      }
    }
    return defaultLinkOpen
      ? defaultLinkOpen(tokens, idx, options, env, self)
      : self.renderToken(tokens, idx, options)
  }

  md.renderer.rules.link_close = (tokens, idx, options, env, self) => {
    if (tokens[idx]?.meta?.dropLink) return ''
    return defaultLinkClose
      ? defaultLinkClose(tokens, idx, options, env, self)
      : self.renderToken(tokens, idx, options)
  }

  const defaultImageRule = md.renderer.rules.image
  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx]!
    const src = String(token.attrGet('src') ?? '')
    if (!SAFE_IMAGE_SRC_REGEXP.test(src.trim())) {
      const srcIdx = token.attrIndex('src')
      if (srcIdx >= 0 && token.attrs) {
        token.attrs.splice(srcIdx, 1)
      }
    }
    return defaultImageRule
      ? defaultImageRule(tokens, idx, options, env, self)
      : self.renderToken(tokens, idx, options)
  }

  md.core.ruler.before('block', 'piframe_table_math', protectTableMath)

  md.block.ruler.before(
    'lheading',
    'piframe_formula',
    (state, start, end, silent) => {
      if (state.sCount[start]! - state.blkIndent >= 4) return false
      const lineText = (i: number): string =>
        state.src.slice(state.bMarks[i]! + state.tShift[i]!, state.eMarks[i]!).trimEnd()
      const opening = lineText(start)
      const close = opening.startsWith('$$') ? '$$' : opening.startsWith('\\[') ? '\\]' : null
      if (!close) return false
      let last = start
      if (!opening.slice(2).endsWith(close)) {
        do {
          last++
          if (last >= end || state.isEmpty(last) || state.sCount[last]! < state.blkIndent) return false
          const line = lineText(last)
          if (
            /^(?:`{3,}|~{3,})/.test(line) ||
            ((line.startsWith('$$') || line.startsWith('\\[')) && line !== close)
          ) {
            return false
          }
        } while (!lineText(last).endsWith(close))
      }
      if (!silent) {
        const token = state.push('piframe_formula', '', 0)
        token.content = state.getLines(start, last + 1, state.blkIndent, false).trim()
        token.map = [start, last + 1]
        state.line = last + 1
      }
      return true
    },
    { alt: ['paragraph'] }
  )

  md.inline.ruler.before('text', 'piframe_inline_formula', inlineFormula)
  md.renderer.rules.piframe_inline_formula = (tokens, i) =>
    `<span class="piframe-math-source">${md.utils.escapeHtml(tokens[i]!.content)}</span>`
  md.renderer.rules.piframe_formula = (tokens, i) =>
    `<div class="piframe-math-source">${md.utils.escapeHtml(tokens[i]!.content)}</div>`

  const asText = md.renderer.renderInlineAsText.bind(md.renderer)
  md.renderer.renderInlineAsText = (tokens, options, env) =>
    tokens
      .map((token) => {
        if (token.type !== 'piframe_inline_formula') return asText([token], options, env)
        return token.markup + token.content + (token.markup === '$' ? '$' : '\\)')
      })
      .join('')

  return md
}

const parser = createMarkdownParser()

function sanitizeHtml(dirty: string): string {
  if (DOMPurify.isSupported) {
    return DOMPurify.sanitize(dirty, {
      ALLOWED_TAGS,
      ALLOWED_ATTR,
      ALLOWED_URI_REGEXP
    })
  }
  // In non-DOM environments (Node unit tests), markdown-it already runs with html: false.
  return dirty
}

function hydrateMathPlaceholders(html: string): string {
  if (!html.includes('class="piframe-math-source"')) return html
  return html.replace(
    /<(span|div) class="piframe-math-source">([\s\S]*?)<\/\1>/g,
    (_match, tag: string, escaped: string) =>
      renderFormula(unescapeHtml(escaped), tag === 'span' ? 'inline' : 'display')
  )
}

/**
 * Synchronously render Markdown (CommonMark + GFM tables/strikethrough + KaTeX MathML)
 * into sanitized HTML for chat answers, tables, and prose views.
 */
export function renderMarkdown(md: string, options?: RenderMarkdownOptions): string {
  const env = options?.projectPath ? { projectPath: options.projectPath } : {}
  const dirty = parser.render(md ?? '', env)
  return hydrateMathPlaceholders(sanitizeHtml(dirty))
}

/** Synchronously render inline Markdown (with inline KaTeX MathML) into sanitized HTML. */
export function renderMarkdownInline(md: string, options?: RenderMarkdownOptions): string {
  const env = options?.projectPath ? { projectPath: options.projectPath } : {}
  const dirty = parser.renderInline(md ?? '', env)
  return hydrateMathPlaceholders(sanitizeHtml(dirty))
}
