/**
 * Top-level ../docs/*.md renderer using markdown-it, github-slugger, and Prism
 * CSS classes (zero inline styles so CloudFront's strict CSP stays happy).
 * Subdirectories such as docs/superpowers/ are ignored.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, posix, resolve } from 'node:path'
import MarkdownIt from 'markdown-it'
import GithubSlugger from 'github-slugger'
import Prism from 'prismjs'
import loadLanguages from 'prismjs/components/index.js'
import { SITE } from '../site.config'

loadLanguages(['json', 'bash', 'typescript', 'javascript', 'python', 'diff', 'yaml', 'markdown', 'toml'])

const DOCS_DIR = resolve(process.env.DOCS_DIR ?? join(process.cwd(), '..', 'docs'))

export const DOC_GROUPS: { title: string; slugs: string[] }[] = [
  { title: 'Getting started', slugs: ['getting-started', 'working-with-piframe'] },
  { title: 'Extensions', slugs: ['extensions', 'building-extensions'] },
  { title: 'Architecture', slugs: ['pi-compatibility', 'storage-and-privacy'] }
]

export const DOC_TITLES: Record<string, string> = {
  'getting-started': 'Getting started',
  'working-with-piframe': 'Working with piframe',
  extensions: 'Extensions',
  'building-extensions': 'Building extensions',
  'pi-compatibility': 'Pi compatibility',
  'storage-and-privacy': 'Storage and privacy'
}

export interface Heading {
  depth: number
  text: string
  id: string
}

export interface Doc {
  slug: string
  file: string
  title: string
  navTitle: string
  description: string
  group: string
  html: string
  headings: Heading[]
  editUrl: string
}

const ALIASES: Record<string, string> = {
  jsonc: 'json',
  json5: 'json',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'bash',
  ts: 'typescript',
  js: 'javascript',
  py: 'python',
  yml: 'yaml',
  md: 'markdown',
  text: 'text'
}

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

function highlight(code: string, lang: string): string {
  const name = ALIASES[lang] ?? lang
  const grammar = name && name !== 'text' ? Prism.languages[name] : undefined
  const body = grammar ? Prism.highlight(code, grammar, name) : escapeHtml(code)
  const label = lang ? `<span class="code-lang">${escapeHtml(lang)}</span>` : ''
  return `<pre class="code language-${escapeHtml(name || 'text')}">${label}<code>${body}</code></pre>`
}

const plain = (s: string): string =>
  s.replace(/`([^`]*)`/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_]/g, '').trim()

function renderer(slugs: Set<string>, slugger: GithubSlugger, headings: Heading[]) {
  const md = new MarkdownIt({ html: false, linkify: true, typographer: false, highlight })

  md.core.ruler.push('heading_ids', (state) => {
    const tokens = state.tokens
    for (let i = 0; i < tokens.length; i++) {
      const open = tokens[i]!
      if (open.type !== 'heading_open') continue
      const inline = tokens[i + 1]!
      const text = (inline.children ?? [])
        .filter((t) => t.type === 'text' || t.type === 'code_inline')
        .map((t) => t.content)
        .join('')
      const id = slugger.slug(text)
      open.attrSet('id', id)
      headings.push({ depth: Number(open.tag.slice(1)), text, id })
    }
    return true
  })

  md.renderer.rules.heading_close = (tokens, idx, options, _env, self) => {
    const open = tokens[idx - 2]!
    const id = open.type === 'heading_open' ? open.attrGet('id') : null
    const anchor =
      Number(open.tag.slice(1)) > 1 && id
        ? `<a class="heading-anchor" href="#${id}" aria-label="Link to this section">#</a>`
        : ''
    return anchor + self.renderToken(tokens, idx, options)
  }

  const linkOpen =
    md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx]!
    const href = String(token.attrGet('href') ?? '')
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      token.attrSet('rel', 'noopener noreferrer')
    } else if (href && !href.startsWith('#')) {
      const [relPath = '', hash = ''] = href.split('#')
      const target = posix.normalize(posix.join('docs', relPath))
      const doc = /^docs\/([^/]+)\.md$/.exec(target)?.[1]
      if (doc && slugs.has(doc)) {
        token.attrSet('href', `/docs/${doc}${hash ? `#${hash}` : ''}`)
      } else {
        token.attrSet(
          'href',
          `${SITE.repoUrl}/${target.endsWith('/') || !target.includes('.') ? 'tree' : 'blob'}/${SITE.docsBranch}/${target}${hash ? `#${hash}` : ''}`
        )
        token.attrSet('rel', 'noopener noreferrer')
      }
    }
    return linkOpen(tokens, idx, options, env, self)
  }

  md.renderer.rules.table_open = () => '<div class="table-wrap"><table>'
  md.renderer.rules.table_close = () => '</table></div>'
  return md
}

let cache: Doc[] | null = null

export function getDocs(): Doc[] {
  if (cache) return cache
  const files = readdirSync(DOCS_DIR)
    .filter((name) => name.endsWith('.md') && statSync(join(DOCS_DIR, name)).isFile())
    .sort()
  const slugs = new Set(files.map((file) => file.replace(/\.md$/, '')))
  const groupOf = (slug: string): string =>
    DOC_GROUPS.find((g) => g.slugs.includes(slug))?.title ?? 'Reference'

  const docs = files.map((file): Doc => {
    const slug = file.replace(/\.md$/, '')
    const source = readFileSync(join(DOCS_DIR, file), 'utf8')
    const headings: Heading[] = []
    const md = renderer(slugs, new GithubSlugger(), headings)
    const html = md.render(source)
    const title = plain(/^#\s+(.+)$/m.exec(source)?.[1] ?? slug)
    const paragraph =
      source
        .split(/\n\s*\n/)
        .map((block) => block.trim())
        .find((block) => block && !/^[#|`>\-*\d]/.test(block)) ?? ''
    const navTitle = DOC_TITLES[slug] ?? title
    return {
      slug,
      file,
      title,
      navTitle,
      group: groupOf(slug),
      html,
      headings,
      description: plain(paragraph.replace(/\s+/g, ' ')).slice(0, 220),
      editUrl: `${SITE.repoUrl}/edit/${SITE.docsBranch}/docs/${file}`
    }
  })

  const order = DOC_GROUPS.flatMap((g) => g.slugs)
  const rank = (slug: string): number => (order.includes(slug) ? order.indexOf(slug) : order.length)
  cache = docs.sort((a, b) => rank(a.slug) - rank(b.slug) || a.title.localeCompare(b.title))
  return cache
}

export function getDoc(slug: string): Doc | undefined {
  return getDocs().find((d) => d.slug === slug)
}

export function docGroups(): { title: string; docs: Doc[] }[] {
  const docs = getDocs()
  const titles = [...new Set([...DOC_GROUPS.map((g) => g.title), ...docs.map((d) => d.group)])]
  return titles
    .map((title) => ({ title, docs: docs.filter((d) => d.group === title) }))
    .filter((g) => g.docs.length)
}

/** Release notes Markdown from GitHub Releases: strips piframe:unsigned markers. */
export function renderNotes(markdown: string): string {
  const md = new MarkdownIt({ html: false, linkify: true, highlight })
  const linkOpen =
    md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    tokens[idx]!.attrSet('rel', 'noopener noreferrer nofollow')
    return linkOpen(tokens, idx, options, env, self)
  }
  const notes = markdown.replace(
    /<!--\s*piframe:unsigned\s*-->[\s\S]*?<!--\s*\/piframe:unsigned\s*-->/g,
    ''
  )
  return md.render(notes.replace(/<!--[\s\S]*?-->/g, ''))
}
