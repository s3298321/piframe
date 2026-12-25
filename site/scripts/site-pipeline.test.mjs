import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'

const repoDir = resolve(import.meta.dirname, '..', '..')

test('top-level docs discovery includes all 6 user docs and ignores docs/superpowers', async () => {
  const { listTopLevelDocFiles } = await import('./verify-dist.mjs')
  const files = listTopLevelDocFiles(repoDir)
  assert.deepEqual(files.sort(), [
    'building-extensions.md',
    'extensions.md',
    'getting-started.md',
    'pi-compatibility.md',
    'storage-and-privacy.md',
    'working-with-piframe.md'
  ])
  assert.ok(!files.some((f) => f.includes('superpowers')))
})

test('extension scanner reads all 13 extensions with npm:<name> install specs and surfaces', async () => {
  const { scanExtensions } = await import('./build-resources.mjs')
  const list = scanExtensions(repoDir)
  assert.equal(list.length, 13)
  const md = list.find((e) => e.name === 'piframe-markdown')
  assert.ok(md)
  assert.equal(md.installSpec, 'npm:piframe-markdown')
  assert.equal(md.category, 'File handlers')
  assert.ok(md.fileExtensions.includes('.md'))
  assert.ok(md.surfaces.includes('File handler'))
  assert.ok(md.surfaces.includes('Settings tab'))

  const priv = list.find((e) => e.name === 'piframe-private')
  assert.ok(priv)
  assert.equal(priv.category, 'Privacy')
  assert.ok(priv.surfaces.includes('File layer'))

  const org = list.find((e) => e.name === 'piframe-organizer')
  assert.ok(org)
  assert.equal(org.category, 'Workspaces')
  assert.ok(org.surfaces.includes('Workspace'))
})

test('GitHub metadata fetch degrades gracefully when offline with no cache', async () => {
  const { fetchGithubMetadata } = await import('./build-resources.mjs')
  const result = await fetchGithubMetadata({
    cacheFile: null,
    fetchJson: async () => {
      throw new Error('ENOTFOUND')
    }
  })
  assert.deepEqual(result, { repo: null, release: null })
})

test('verify-dist HTML audit enforces strict CSP and safe download URLs', async () => {
  const { auditHtml } = await import('./verify-dist.mjs')
  const resolvers = {
    currentFile: '/dist/index.html',
    pageFor: (pathname) =>
      pathname === '/download'
        ? '/dist/download/index.html'
        : pathname === '/_astro/index.abc.css'
          ? '/dist/_astro/index.abc.css'
          : null,
    idsFor: (file) => (file === '/dist/index.html' ? new Set(['top']) : new Set())
  }

  // Valid HTML with JSON-LD + same-page anchor + valid versioned DMG + /download
  const clean = `<!doctype html><html><head>
    <link rel="stylesheet" href="/_astro/index.abc.css">
    <script type="application/ld+json">{"@type":"SoftwareApplication"}</script>
  </head><body>
    <a href="#top">Top</a>
    <a href="https://github.com/s3298321/piframe/releases/download/v0.1.0/piframe-mac-arm64.dmg" data-download>Download</a>
    <a href="/download" data-download>All downloads</a>
    <script type="module" src="/_astro/site.abc.js"></script>
  </body></html>`
  assert.deepEqual(auditHtml('/index.html', clean, resolvers), [])

  // Violations
  const bad = `<!doctype html><html><head>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
    <style>body { color: red; }</style>
    <script>alert(1)</script>
  </head><body>
    <div style="color:red">bad</div>
    <a href="https://github.com/s3298321/piframe/releases/latest/download/piframe-mac-arm64.dmg" data-download>Bad</a>
  </body></html>`
  const problems = auditHtml('/bad.html', bad, resolvers)
  assert.ok(problems.some((p) => p.includes('inline script')))
  assert.ok(problems.some((p) => p.includes('inline <style>')))
  assert.ok(problems.some((p) => p.includes('style attribute')))
  assert.ok(problems.some((p) => p.includes('releases/latest')))
  assert.ok(problems.some((p) => p.includes('external stylesheet')))
})
