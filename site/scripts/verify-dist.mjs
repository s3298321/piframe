// Checks the built site the way a visitor — and CloudFront's strict CSP — meets it.
// Fails (exit 1) when:
//  - a top-level file in ../docs/*.md produced no /docs/<slug> page, or docs/superpowers leaked;
//  - an internal link, file reference, or #anchor does not exist;
//  - a page carries an inline script (other than JSON-LD), inline <style>, style= attribute,
//    or third-party stylesheet/script request;
//  - a data-download link points to /releases/latest/download/ or anywhere outside /download or
//    the fixed versioned DMG URL;
//  - the Pagefind search index is missing.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP_DMG = /^https:\/\/github\.com\/s3298321\/piframe\/releases\/download\/v\d+\.\d+\.\d+\/piframe-mac-arm64\.dmg$/

export function listTopLevelDocFiles(repoDir) {
  const docsDir = join(repoDir, 'docs')
  if (!existsSync(docsDir)) return []
  return readdirSync(docsDir)
    .filter((name) => {
      const full = join(docsDir, name)
      return name.endsWith('.md') && statSync(full).isFile()
    })
    .sort()
}

export function auditHtml(where, text, { pageFor, idsFor, currentFile = where }) {
  const problems = []

  for (const tag of text.match(/<script\b[^>]*>/gi) ?? []) {
    const src = /\bsrc="([^"]+)"/i.exec(tag)?.[1]
    if (src) {
      if (/^https?:\/\//i.test(src)) problems.push(`${where}: external script ${src}`)
    } else if (!/type="application\/ld\+json"/i.test(tag)) {
      problems.push(`${where}: inline script ${tag}`)
    }
  }

  for (const tag of text.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = /\brel="([^"]+)"/i.exec(tag)?.[1] ?? ''
    const href = /\bhref="([^"]+)"/i.exec(tag)?.[1] ?? ''
    if (/\bstylesheet\b/i.test(rel) && /^https?:\/\//i.test(href)) {
      problems.push(`${where}: external stylesheet ${href}`)
    }
  }

  if (/<style\b/i.test(text)) problems.push(`${where}: inline <style>`)
  if (/\sstyle="/i.test(text)) problems.push(`${where}: style attribute`)

  for (const [, href] of text.matchAll(/\shref="([^"]+)"/g)) {
    if (/^(https?:|mailto:)/i.test(href)) {
      if (href.includes('/releases/latest/download/')) {
        problems.push(`${where}: download link uses releases/latest: ${href}`)
      }
      continue
    }
    const [path = '', hash = ''] = href.split('#')
    const target = path ? pageFor(path) : currentFile
    if (!target) {
      problems.push(`${where}: broken link ${href}`)
      continue
    }
    if (hash && target.endsWith('.html')) {
      const ids = idsFor(target)
      if (ids && !ids.has(decodeURIComponent(hash))) {
        problems.push(`${where}: missing anchor ${href}`)
      }
    }
  }

  for (const match of text.matchAll(/<a\b[^>]*>/g)) {
    const tag = match[0]
    const href = /\bhref="([^"]*)"/.exec(tag)?.[1]
    if (!href) continue
    if (/\bdata-download\b/.test(tag) && href !== '/download' && !APP_DMG.test(href)) {
      problems.push(`${where}: download button points at ${href}`)
    }
  }

  return problems
}

function runCli() {
  const site = resolve(import.meta.dirname, '..')
  const repo = resolve(site, '..')
  const dist = join(site, 'dist')
  const problems = []

  const collectHtml = (dir) =>
    readdirSync(dir).flatMap((name) => {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) {
        return name === 'pagefind' || name === '_astro' ? [] : collectHtml(full)
      }
      return name.endsWith('.html') ? [full] : []
    })

  const pages = new Map(collectHtml(dist).map((file) => [file, readFileSync(file, 'utf8')]))
  const pageFor = (pathname) => {
    const clean = decodeURIComponent(pathname.split('?')[0]).replace(/\/$/, '')
    for (const candidate of [join(dist, clean, 'index.html'), join(dist, `${clean}.html`), join(dist, clean)]) {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
    }
    return null
  }
  const idCache = new Map()
  const idsFor = (file) => {
    if (!idCache.has(file)) {
      const content = pages.get(file) ?? (existsSync(file) ? readFileSync(file, 'utf8') : '')
      idCache.set(file, new Set([...content.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])))
    }
    return idCache.get(file)
  }

  for (const doc of listTopLevelDocFiles(repo)) {
    if (!pageFor(`/docs/${doc.replace(/\.md$/, '')}`)) problems.push(`docs/${doc} has no page`)
  }
  if (existsSync(join(dist, 'docs', 'superpowers'))) {
    problems.push('dist/docs/superpowers should not be published')
  }

  for (const [file, text] of pages) {
    const where = file.slice(dist.length)
    problems.push(...auditHtml(where, text, { pageFor, idsFor, currentFile: file }))
  }

  if (!existsSync(join(dist, 'pagefind', 'pagefind.js'))) {
    problems.push('pagefind/ is missing: build with `npm run build`, which indexes the docs')
  }

  if (problems.length) {
    console.error(`verify-dist: ${problems.length} problem${problems.length === 1 ? '' : 's'}\n  ${problems.join('\n  ')}`)
    process.exit(1)
  }
  console.log(`verify-dist: ${pages.size} pages, every link and anchor resolves, no inline script or style.`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli()
}
