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

test('docs/building-extensions.md uses real ExtensionHost context names (ctx.rpc, ctx.chat.askAbout)', async () => {
  const { readFileSync } = await import('node:fs')
  const doc = readFileSync(resolve(repoDir, 'docs', 'building-extensions.md'), 'utf8')
  assert.ok(doc.includes('ctx.rpc'), 'missing ctx.rpc')
  assert.ok(doc.includes('ctx.chat.askAbout'), 'missing ctx.chat.askAbout')
  assert.ok(doc.includes('FileHandlerContext'), 'missing FileHandlerContext')
  assert.ok(!doc.includes('ctx.backend'), 'stale ctx.backend reference')
  assert.ok(!doc.includes('ctx.quote'), 'stale ctx.quote reference')
  assert.ok(!doc.includes('PiframeExtensionContext'), 'nonexistent PiframeExtensionContext')
})

test('fetchGithubMetadata picks highest semver release containing the DMG asset', async () => {
  const { fetchGithubMetadata } = await import('./build-resources.mjs')
  const releases = [
    {
      tag_name: 'v0.3.0',
      draft: false,
      prerelease: false,
      html_url: 'https://github.com/s3298321/piframe/releases/tag/v0.3.0',
      published_at: '2026-12-26T00:00:00Z',
      body: '',
      assets: [] // missing DMG
    },
    {
      tag_name: 'v0.1.2',
      draft: false,
      prerelease: false,
      html_url: 'https://github.com/s3298321/piframe/releases/tag/v0.1.2',
      published_at: '2026-12-25T12:00:00Z',
      body: '',
      assets: [{ name: 'piframe-mac-arm64.dmg', browser_download_url: 'https://github.com/s3298321/piframe/releases/download/v0.1.2/piframe-mac-arm64.dmg', size: 100, download_count: 1 }]
    },
    {
      tag_name: 'v0.1.10',
      draft: false,
      prerelease: false,
      html_url: 'https://github.com/s3298321/piframe/releases/tag/v0.1.10',
      published_at: '2026-12-25T10:00:00Z',
      body: '',
      assets: [{ name: 'piframe-mac-arm64.dmg', browser_download_url: 'https://github.com/s3298321/piframe/releases/download/v0.1.10/piframe-mac-arm64.dmg', size: 200, download_count: 2 }]
    }
  ]
  const res = await fetchGithubMetadata({
    cacheFile: null,
    fetchJson: async (url) => (url.includes('/releases') ? releases : { stargazers_count: 5, forks_count: 1 })
  })
  assert.equal(res.release?.version, '0.1.10')
  assert.equal(res.release?.asset?.size, 200)
})

test('fetchGithubMetadata preserves cached release on partial GitHub API failure', async () => {
  const { mkdtempSync, rmSync, writeFileSync, utimesSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { fetchGithubMetadata } = await import('./build-resources.mjs')

  const dir = mkdtempSync(join(tmpdir(), 'piframe-gh-cache-'))
  const cacheFile = join(dir, 'github.json')
  const cachedRelease = {
    version: '0.1.0',
    tag: 'v0.1.0',
    url: 'https://github.com/s3298321/piframe/releases/tag/v0.1.0',
    publishedAt: '2026-12-25T00:00:00Z',
    notes: '',
    unsigned: false,
    downloadUrl: 'https://github.com/s3298321/piframe/releases/download/v0.1.0/piframe-mac-arm64.dmg',
    asset: { size: 146000000, downloads: 1 }
  }
  writeFileSync(cacheFile, JSON.stringify({ repo: { stars: 1, forks: 0, description: null, license: null }, release: cachedRelease }))
  // Make cache stale (>1h old) so fetch runs
  const old = new Date(Date.now() - 2 * 60 * 60_000)
  utimesSync(cacheFile, old, old)

  try {
    const res = await fetchGithubMetadata({
      cacheFile,
      fetchJson: async (url) => {
        if (url.includes('/releases')) throw new Error('503')
        return { stargazers_count: 9, forks_count: 2 }
      }
    })
    assert.equal(res.repo?.stars, 9)
    assert.equal(res.release?.version, '0.1.0', 'stale cached release must not be clobbered by partial failure')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('site.css system-light fallback matches @piframe/ui Panda tokens verbatim', async () => {
  const { readFileSync } = await import('node:fs')
  const tokensCss = readFileSync(resolve(repoDir, 'packages', 'piframe-ui', 'src', 'styles', 'tokens.css'), 'utf8')
  const siteCss = readFileSync(resolve(repoDir, 'site', 'src', 'styles', 'site.css'), 'utf8')

  const pandaBlock = /:root\[data-appearance='light'\],\s*:root\[data-theme='panda'\]\s*\{([\s\S]*?)\n\}/.exec(tokensCss)?.[1] ?? ''
  const sysLightBlock = /@media\s*\(prefers-color-scheme:\s*light\)\s*\{\s*:root:not\(\[data-appearance\]\)\s*\{([\s\S]*?)\n\s*\}\s*\}/.exec(siteCss)?.[1] ?? ''
  assert.ok(pandaBlock && sysLightBlock)

  const parseVars = (css) => {
    const map = new Map()
    for (const [, k, v] of css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) map.set(k, v.trim())
    return map
  }
  const panda = parseVars(pandaBlock)
  const sys = parseVars(sysLightBlock)

  const required = [
    '--fg', '--muted', '--bg', '--card', '--code-bg', '--accent', '--accent-fg',
    '--border', '--border-strong', '--hover-bg', '--chip-bg', '--chip-fg',
    '--ok', '--ok-bg', '--ok-border', '--warn', '--warn-bg', '--warn-border',
    '--err', '--err-bg', '--err-border', '--overlay', '--shadow-rgb',
    '--logo-coral', '--logo-blue', '--logo-yellow'
  ]
  for (const key of required) {
    assert.equal(sys.get(key), panda.get(key), `system-light token ${key} drifted from tokens.css`)
  }
})

test('docs index page is not duplicate-indexed by Pagefind or sitemap', async () => {
  const { readFileSync } = await import('node:fs')
  const docsIndex = readFileSync(resolve(repoDir, 'site', 'src', 'pages', 'docs', 'index.astro'), 'utf8')
  const astroConfig = readFileSync(resolve(repoDir, 'site', 'astro.config.mjs'), 'utf8')
  assert.ok(docsIndex.includes('indexable={false}'), 'docs/index.astro must opt out of duplicate Pagefind indexing')
  assert.ok(docsIndex.includes('canonicalPath={`/docs/${first.slug}`}'), 'docs/index.astro must set canonical to first doc')
  assert.ok(astroConfig.includes('404|docs'), 'astro.config.mjs sitemap filter must exclude duplicate /docs index')
})
