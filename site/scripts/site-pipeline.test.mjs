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

test('extension scanner reads all 14 extensions with npm:<name> install specs and surfaces', async () => {
  const { scanExtensions } = await import('./build-resources.mjs')
  const list = scanExtensions(repoDir)
  assert.equal(list.length, 14)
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

test('hero Read the docs link aligns with the Download button rather than the full download stack', async () => {
  const { readFileSync } = await import('node:fs')
  const siteCss = readFileSync(resolve(repoDir, 'site', 'src', 'styles', 'site.css'), 'utf8')

  const btnLgHeight = /\.btn\.lg\s*\{[^}]*height:\s*([^;]+);/s.exec(siteCss)?.[1]?.trim()
  const heroActionsBlock = /\.hero-actions\s*\{([^}]*)\}/.exec(siteCss)?.[1] ?? ''
  const heroArrowLinkBlock = /\.hero-actions\s*>\s*\.arrow-link\s*\{([^}]*)\}/.exec(siteCss)?.[1] ?? ''

  assert.ok(btnLgHeight, '.btn.lg height rule should exist')
  assert.match(heroActionsBlock, /align-items:\s*flex-start;/, '.hero-actions must align to top so .download-meta does not pull sibling links down')
  assert.equal(
    /(?:min-)?height:\s*([^;]+);/.exec(heroArrowLinkBlock)?.[1]?.trim(),
    btnLgHeight,
    '.hero-actions > .arrow-link height must match .btn.lg height to vertically center with the Download button'
  )
})

test('download page build-from-source pre block contains no template indentation whitespace', async () => {
  const { readFileSync } = await import('node:fs')
  const downloadAstro = readFileSync(resolve(repoDir, 'site', 'src', 'pages', 'download.astro'), 'utf8')
  const preBlock = /<pre><code>([\s\S]*?)<\/code><\/pre>/.exec(downloadAstro)?.[1]
  assert.ok(preBlock, 'download.astro should render a <pre><code> block')
  assert.ok(!preBlock.includes('\n'), '<pre><code> JSX expression must stay single-line so Astro does not emit template indentation/blank lines')
})

test('homepage preserves slogan and includes knowledge-work use cases section', async () => {
  const { readFileSync } = await import('node:fs')
  const indexAstro = readFileSync(resolve(repoDir, 'site', 'src', 'pages', 'index.astro'), 'utf8')
  assert.ok(indexAstro.includes('There are many agent harnesses.'), 'homepage must preserve slogan line 1')
  assert.ok(indexAstro.includes('This is one of them.'), 'homepage must preserve slogan line 2')
  assert.ok(indexAstro.includes('id="use-cases"'), 'homepage must expose #use-cases section')
  assert.ok(indexAstro.includes('knowledge work'), 'homepage must frame piframe for knowledge work')
  for (const name of ['uc-science', 'uc-analysis', 'uc-office', 'uc-study', 'uc-productivity', 'uc-engineering']) {
    assert.ok(indexAstro.includes(`${name}-dark.png`), `homepage missing ${name}-dark.png`)
    assert.ok(indexAstro.includes(`${name}-light.png`), `homepage missing ${name}-light.png`)
  }
  assert.ok(indexAstro.includes('data-lightbox'), 'homepage must include screenshot lightbox dialog')
})

test('extension scanner discovers optional screenshots for visual extensions and skips headless ones', async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { scanExtensions, resolveExtensionScreenshot } = await import('./build-resources.mjs')

  const list = scanExtensions(repoDir)
  const byId = new Map(list.map((e) => [e.id, e]))

  for (const id of [
    'piframe-markdown',
    'piframe-notebook',
    'piframe-office',
    'piframe-pdf',
    'piframe-svg',
    'piframe-text-editor',
    'piframe-opencourse',
    'piframe-opencourse-creator',
    'piframe-organizer'
  ]) {
    assert.equal(byId.get(id)?.screenshot?.dark, `/extensions/${id}/preview.webp`, `${id} should expose screenshot`)
  }
  for (const id of ['piframe-private', 'piframe-ask-questions']) {
    assert.equal(byId.get(id)?.screenshot, null, `${id} should not force a screenshot`)
  }

  // Verify manifest override, dark/light convention pair, and path traversal rejection
  const dir = mkdtempSync(join(tmpdir(), 'piframe-ext-shot-'))
  try {
    assert.equal(resolveExtensionScreenshot(dir, { name: 'empty' }), null)

    writeFileSync(join(dir, 'custom.png'), 'x')
    const declared = resolveExtensionScreenshot(dir, {
      name: 'demo',
      piframe: { screenshot: { dark: './custom.png', alt: 'Demo shot' } }
    })
    assert.equal(declared?.alt, 'Demo shot')
    assert.equal(declared?.darkSource, join(dir, 'custom.png'))
    assert.equal(declared?.lightSource, join(dir, 'custom.png'))

    // Path traversal outside extDir must be rejected
    assert.equal(
      resolveExtensionScreenshot(dir, { name: 'bad', piframe: { screenshot: '../outside.png' } }),
      null
    )

    writeFileSync(join(dir, 'screenshot-dark.png'), 'd')
    writeFileSync(join(dir, 'screenshot-light.png'), 'l')
    const pair = resolveExtensionScreenshot(dir, { name: 'themed' })
    assert.equal(pair?.darkSource, join(dir, 'screenshot-dark.png'))
    assert.equal(pair?.lightSource, join(dir, 'screenshot-light.png'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('all 14 first-party extensions declare non-empty piframe.topics', async () => {
  const { readdirSync, readFileSync, existsSync } = await import('node:fs')
  const { join } = await import('node:path')
  const extRoot = join(repoDir, 'extensions')
  const dirs = readdirSync(extRoot).filter((d) => existsSync(join(extRoot, d, 'package.json'))).sort()
  assert.equal(dirs.length, 14)
  for (const dir of dirs) {
    const pkg = JSON.parse(readFileSync(join(extRoot, dir, 'package.json'), 'utf8'))
    assert.ok(
      Array.isArray(pkg.piframe?.topics) && pkg.piframe.topics.length > 0,
      `${dir}/package.json must declare non-empty piframe.topics`
    )
    for (const topic of pkg.piframe.topics) {
      assert.equal(typeof topic, 'string')
      assert.ok(topic.trim().length > 0)
    }
  }
})

test('fetchOfficialNpmExtensions verifies s3298321 maintainer on search and /latest, rejects spoofs, and degrades gracefully offline', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { fetchOfficialNpmExtensions } = await import('./build-resources.mjs')

  const dir = mkdtempSync(join(tmpdir(), 'piframe-npm-cache-'))
  const cacheFile = join(dir, 'npm-extensions.json')
  try {
    const fetchedUrls = []
    const result = await fetchOfficialNpmExtensions({
      cacheFile,
      ci: true,
      fetchJson: async (url) => {
        fetchedUrls.push(url)
        if (url.includes('/-/v1/search')) {
          return {
            objects: [
              {
                package: {
                  name: 'piframe-lab',
                  version: '0.4.0',
                  description: 'External lab extension',
                  publisher: { username: 's3298321' },
                  maintainers: [{ username: 's3298321' }]
                }
              },
              {
                package: {
                  name: 'piframe-spoof',
                  version: '1.0.0',
                  description: 'Mentions s3298321 only in description',
                  publisher: { username: 'attacker' },
                  maintainers: [{ username: 'attacker' }]
                }
              },
              {
                package: {
                  name: 'unrelated-pkg',
                  version: '1.0.0',
                  description: 'Not prefixed with piframe-',
                  publisher: { username: 's3298321' },
                  maintainers: [{ username: 's3298321' }]
                }
              },
              {
                package: {
                  name: 'piframe-hijacked',
                  version: '0.2.0',
                  description: 'Search had maintainer but /latest does not',
                  publisher: { username: 's3298321' },
                  maintainers: [{ username: 's3298321' }]
                }
              }
            ]
          }
        }
        if (url.endsWith('/piframe-lab/latest')) {
          return {
            name: 'piframe-lab',
            version: '0.4.0',
            description: 'External lab extension',
            maintainers: [{ name: 's3298321' }],
            repository: { url: 'git+https://github.com/s3298321/piframe-lab.git' },
            piframe: {
              apiVersion: 1,
              topics: ['Science', 'Research'],
              workspaces: [{ id: 'lab', label: 'Lab', entry: './dist/lab.mjs' }]
            }
          }
        }
        if (url.endsWith('/piframe-hijacked/latest')) {
          return {
            name: 'piframe-hijacked',
            version: '0.2.0',
            description: 'Hijacked',
            maintainers: [{ name: 'other-user' }],
            piframe: { apiVersion: 1, topics: ['Coding'] }
          }
        }
        throw new Error(`404 ${url}`)
      }
    })

    assert.equal(result?.length, 1)
    assert.equal(result[0].name, 'piframe-lab')
    assert.deepEqual(result[0].topics, ['Science', 'Research'])
    assert.equal(result[0].category, 'Workspaces')
    assert.equal(result[0].repoUrl, 'https://github.com/s3298321/piframe-lab')
    assert.ok(!fetchedUrls.some((u) => u.includes('piframe-spoof')))
    assert.ok(!fetchedUrls.some((u) => u.includes('unrelated-pkg')))

    // Offline without cache degrades gracefully to null
    const offline = await fetchOfficialNpmExtensions({
      cacheFile: join(dir, 'missing-cache.json'),
      ci: true,
      fetchJson: async () => {
        throw new Error('ENOTFOUND')
      }
    })
    assert.equal(offline, null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('mergeExtensionsWithNpm includes external npm packages, preserves local screenshots, and falls back offline', async () => {
  const { mergeExtensionsWithNpm } = await import('./build-resources.mjs')

  const local = [
    {
      id: 'piframe-markdown',
      name: 'piframe-markdown',
      version: '0.1.0',
      description: 'Local markdown',
      category: 'File handlers',
      surfaces: ['File handler'],
      topics: ['Writing'],
      fileExtensions: ['.md'],
      filenames: [],
      installSpec: 'npm:piframe-markdown',
      repoUrl: 'https://github.com/s3298321/piframe/tree/main/extensions/piframe-markdown',
      screenshot: { dark: '/extensions/piframe-markdown/preview.webp', light: '/extensions/piframe-markdown/preview.webp', alt: 'Preview' }
    }
  ]

  const npmEntries = [
    {
      id: 'piframe-markdown',
      name: 'piframe-markdown',
      version: '0.2.0',
      description: 'Published markdown',
      category: 'File handlers',
      surfaces: ['File handler', 'Settings tab'],
      topics: ['Writing', 'Study'],
      fileExtensions: ['.md'],
      filenames: [],
      installSpec: 'npm:piframe-markdown',
      repoUrl: 'https://www.npmjs.com/package/piframe-markdown',
      screenshot: null
    },
    {
      id: 'piframe-lab',
      name: 'piframe-lab',
      version: '0.4.0',
      description: 'External npm-only extension',
      category: 'Workspaces',
      surfaces: ['Workspace'],
      topics: ['Science'],
      fileExtensions: [],
      filenames: [],
      installSpec: 'npm:piframe-lab',
      repoUrl: 'https://github.com/s3298321/piframe-lab',
      screenshot: null
    }
  ]

  const merged = mergeExtensionsWithNpm(local, npmEntries)
  assert.equal(merged.length, 2)
  const md = merged.find((e) => e.name === 'piframe-markdown')
  const lab = merged.find((e) => e.name === 'piframe-lab')
  assert.equal(md.version, '0.2.0')
  assert.deepEqual(md.topics, ['Writing', 'Study'])
  assert.equal(md.screenshot?.dark, '/extensions/piframe-markdown/preview.webp', 'local screenshot must be preserved')
  assert.equal(md.repoUrl, 'https://github.com/s3298321/piframe/tree/main/extensions/piframe-markdown', 'local monorepo URL preserved')
  assert.equal(lab.name, 'piframe-lab')
  assert.deepEqual(lab.topics, ['Science'])

  // Offline fallback returns local list unchanged
  const fallback = mergeExtensionsWithNpm(local, null)
  assert.equal(fallback.length, 1)
  assert.equal(fallback[0].name, 'piframe-markdown')

  // When npm has the same version as the local monorepo package, local unpublished edits take precedence
  const sameVersionMerged = mergeExtensionsWithNpm(local, [
    {
      ...npmEntries[0],
      version: '0.1.0',
      description: 'Stale published description',
      topics: []
    }
  ])
  assert.equal(sameVersionMerged[0].description, 'Local markdown')
  assert.deepEqual(sameVersionMerged[0].topics, ['Writing'])
})

test('extensions directory uses masonry tile columns so text-only cards do not stretch to match screenshot cards', async () => {
  const { readFileSync } = await import('node:fs')
  const siteCss = readFileSync(resolve(repoDir, 'site', 'src', 'styles', 'site.css'), 'utf8')
  const cardsBlock = /\.ext-cards\s*\{([^}]*)\}/.exec(siteCss)?.[1] ?? ''
  const cardBlock = /\.ext-card\s*\{([^}]*)\}/.exec(siteCss)?.[1] ?? ''
  const cardPBlock = /\.ext-card\s+p\s*\{([^}]*)\}/.exec(siteCss)?.[1] ?? ''

  assert.match(cardsBlock, /column-count:\s*2;/, '.ext-cards should pack tiles in masonry columns')
  assert.match(cardBlock, /break-inside:\s*avoid;/, '.ext-card must not split across columns')
  assert.ok(!/flex:\s*1/.test(cardPBlock), '.ext-card p must not flex-grow and create empty vertical voids')
})

test('homepage hero renders interactive Markdown + Pi chat simulation instead of a static hero screenshot', async () => {
  const { readFileSync } = await import('node:fs')
  const indexAstro = readFileSync(resolve(repoDir, 'site', 'src', 'pages', 'index.astro'), 'utf8')
  const heroDemoAstro = readFileSync(resolve(repoDir, 'site', 'src', 'components', 'HeroDemo.astro'), 'utf8')
  assert.ok(indexAstro.includes('<HeroDemo />'), 'homepage hero must render HeroDemo')
  assert.ok(!indexAstro.includes('hero-dark.png'), 'homepage should not import static hero-dark.png')
  assert.ok(heroDemoAstro.includes('data-hero-demo'), 'HeroDemo must expose simulation root')
  assert.ok(heroDemoAstro.includes('data-hero-thread'), 'HeroDemo must expose chat thread')
  assert.ok(heroDemoAstro.includes('data-hero-rte-cell'), 'HeroDemo must expose live-editable Markdown cell')
})

test('lightbox triggers supply dedicated full-resolution screenshot URLs instead of cloning thumbnails', async () => {
  const { readFileSync } = await import('node:fs')
  const indexAstro = readFileSync(resolve(repoDir, 'site', 'src', 'pages', 'index.astro'), 'utf8')
  const extAstro = readFileSync(resolve(repoDir, 'site', 'src', 'pages', 'extensions.astro'), 'utf8')
  const { scanExtensions } = await import('./build-resources.mjs')

  assert.ok(indexAstro.includes('width: 2880'), 'use-case lightbox should generate 2880px Retina images')
  assert.ok(indexAstro.includes('data-lightbox-dark='), 'use-case lightbox trigger must pass full-res dark URL')
  assert.ok(indexAstro.includes('data-lightbox-light='), 'use-case lightbox trigger must pass full-res light URL')
  assert.ok(extAstro.includes('data-lightbox-dark='), 'extension lightbox trigger must pass full-res URL')

  const md = scanExtensions(repoDir).find((e) => e.id === 'piframe-markdown')
  assert.equal(md?.screenshot?.dark, '/extensions/piframe-markdown/preview.webp')
  assert.equal(md?.screenshot?.fullDark, '/extensions/piframe-markdown/preview-full.webp')

  const siteCss = readFileSync(resolve(repoDir, 'site', 'src', 'styles', 'site.css'), 'utf8')
  const frameImgBlock = /\.window-frame\s+img\s*\{([^}]*)\}/.exec(siteCss)?.[1] ?? ''
  assert.ok(!/display\s*:\s*block/.test(frameImgBlock), '.window-frame img must not override .theme-pic-light display: none')
})

test('GitHubButton icon, label, and star count share consistent vertical alignment metrics', async () => {
  const { readFileSync } = await import('node:fs')
  const siteCss = readFileSync(resolve(repoDir, 'site', 'src', 'styles', 'site.css'), 'utf8')
  const iconAstro = readFileSync(resolve(repoDir, 'site', 'src', 'components', 'Icon.astro'), 'utf8')

  const ghLinkBlock = /\.gh-link\s*\{([^}]*)\}/.exec(siteCss)?.[1] ?? ''
  const ghCountBlock = /\.gh-count\s*\{([^}]*)\}/.exec(siteCss)?.[1] ?? ''

  assert.match(ghLinkBlock, /line-height:\s*1;/, '.gh-link must set line-height: 1 so text is centered without inherited 1.55 leading')
  assert.match(ghLinkBlock, /white-space:\s*nowrap;/, '.gh-link must prevent wrapping')
  assert.match(ghCountBlock, /line-height:\s*1;/, '.gh-count must set line-height: 1')
  assert.match(ghCountBlock, /font-variant-numeric:\s*tabular-nums;/, '.gh-count must keep tabular-nums')
  assert.ok(!/font-family:\s*var\(--font-code\)/.test(ghCountBlock), '.gh-count must inherit the label font family to avoid cross-font baseline drift')
  assert.ok(!/font-size:/.test(ghCountBlock), '.gh-count must inherit the button font size so sm and lg variants align with their label')

  const ghIconPath = /name === 'github'[\s\S]*?<path d="([^"]+)"/.exec(iconAstro)?.[1] ?? ''
  assert.ok(ghIconPath.startsWith('M15 21'), 'github icon should span y=3..21 to match sibling 24x24 header icons')
})
