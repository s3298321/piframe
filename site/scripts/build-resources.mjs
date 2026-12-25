// Gathers build-time resources before Astro runs:
//  - favicons & brand icons generated from ../resources/icon.png + ../resources/logo.svg;
//  - the 13 first-party extensions scanned from ../extensions/*/package.json;
//  - GitHub repo stars and newest published v* release carrying piframe-mac-arm64.dmg,
//    cached 1 hour in .cache/github.json outside CI (offline-safe).
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const REPO = 's3298321/piframe'
const REPO_URL = `https://github.com/${REPO}`
const APP_ASSET = 'piframe-mac-arm64.dmg'
const APP_TAG = /^v\d+\.\d+\.\d+$/
const UNSIGNED_MARKER = 'piframe:unsigned'

function classifyExtension(pkg) {
  const pf = pkg.piframe ?? {}
  if (pf.fileLayer) return 'Privacy'
  if (Array.isArray(pf.workspaces) && pf.workspaces.length > 0) return 'Workspaces'
  if (Array.isArray(pf.fileHandlers) && pf.fileHandlers.length > 0) return 'File handlers'
  return 'Chat & tools'
}

function collectSurfaces(pkg) {
  const pf = pkg.piframe ?? {}
  const surfaces = []
  if (Array.isArray(pf.fileHandlers) && pf.fileHandlers.length > 0) surfaces.push('File handler')
  if (Array.isArray(pf.workspaces) && pf.workspaces.length > 0) surfaces.push('Workspace')
  if (Array.isArray(pf.chatBlocks) && pf.chatBlocks.length > 0) surfaces.push('Chat block')
  if (Array.isArray(pf.settingsTabs) && pf.settingsTabs.length > 0) surfaces.push('Settings tab')
  if (pf.fileLayer) surfaces.push('File layer')
  if (Array.isArray(pkg.pi?.skills) && pkg.pi.skills.length > 0) surfaces.push('Pi skill')
  if (surfaces.length === 0) surfaces.push('Pi tools')
  return surfaces
}

export function scanExtensions(repoDir) {
  const extRoot = join(repoDir, 'extensions')
  if (!existsSync(extRoot)) return []
  const dirs = readdirSync(extRoot)
    .filter((name) => {
      const full = join(extRoot, name)
      return statSync(full).isDirectory() && existsSync(join(full, 'package.json'))
    })
    .sort()

  const categoryOrder = ['File handlers', 'Workspaces', 'Chat & tools', 'Privacy']
  return dirs
    .map((dir) => {
      const pkg = JSON.parse(readFileSync(join(extRoot, dir, 'package.json'), 'utf8'))
      const fileExtensions = (pkg.piframe?.fileHandlers ?? []).flatMap((h) => h.extensions ?? [])
      const filenames = (pkg.piframe?.fileHandlers ?? []).flatMap((h) => h.filenames ?? [])
      return {
        id: dir,
        name: String(pkg.name ?? dir),
        version: String(pkg.version ?? '0.1.0'),
        description: String(pkg.description ?? ''),
        category: classifyExtension(pkg),
        surfaces: collectSurfaces(pkg),
        fileExtensions: [...new Set(fileExtensions)],
        filenames: [...new Set(filenames)],
        installSpec: `npm:${String(pkg.name ?? dir)}`,
        repoUrl: `${REPO_URL}/tree/main/extensions/${dir}`
      }
    })
    .sort((a, b) => {
      const ca = categoryOrder.indexOf(a.category)
      const cb = categoryOrder.indexOf(b.category)
      return ca - cb || a.name.localeCompare(b.name)
    })
}

async function defaultFetchJson(url, headers = {}, timeout = 8000) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) })
  if (!response.ok) throw new Error(`${url}: ${response.status}`)
  return response.json()
}

function compareSemver(a, b) {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i]
  }
  return 0
}

export async function fetchGithubMetadata({
  repo = REPO,
  assetName = APP_ASSET,
  cacheFile = null,
  token = process.env.GITHUB_TOKEN,
  ci = Boolean(process.env.CI),
  fetchJson = defaultFetchJson
} = {}) {
  let stale = null
  if (cacheFile && existsSync(cacheFile)) {
    try {
      stale = JSON.parse(readFileSync(cacheFile, 'utf8'))
    } catch {
      stale = null
    }
  }
  const fresh =
    stale &&
    cacheFile &&
    !ci &&
    Date.now() - statSync(cacheFile).mtimeMs < 60 * 60_000
  if (fresh) {
    return stale
  }

  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': 'piframe.dev build',
    ...(token ? { authorization: `Bearer ${token}` } : {})
  }
  const result = { repo: null, release: null }

  try {
    const r = await fetchJson(`https://api.github.com/repos/${repo}`, headers)
    result.repo = {
      stars: r.stargazers_count,
      forks: r.forks_count,
      description: r.description ?? null,
      license: r.license?.spdx_id ?? null
    }
  } catch (error) {
    console.warn(`  GitHub repository: ${error.message}`)
  }

  try {
    const list = await fetchJson(`https://api.github.com/repos/${repo}/releases?per_page=30`, headers)
    const published = (entry) => entry && entry.draft !== true && entry.prerelease !== true
    const candidates = Array.isArray(list)
      ? list
          .filter((r) => published(r) && APP_TAG.test(String(r.tag_name ?? '')))
          .map((r) => ({
            release: r,
            version: String(r.tag_name).replace(/^v/, ''),
            asset: r.assets?.find((a) => a.name === assetName) ?? null
          }))
          .filter((entry) => entry.asset && entry.asset.browser_download_url)
          .sort((a, b) => compareSemver(b.version, a.version))
      : []
    const best = candidates[0]
    if (best) {
      const { release: app, version, asset } = best
      result.release = {
        version,
        tag: String(app.tag_name),
        url: String(app.html_url),
        publishedAt: String(app.published_at),
        notes: String(app.body ?? ''),
        unsigned: new RegExp(`<!--\\s*${UNSIGNED_MARKER}\\s*-->`).test(String(app.body ?? '')),
        downloadUrl: asset.browser_download_url,
        asset: { size: asset.size, downloads: asset.download_count }
      }
    }
  } catch (error) {
    console.warn(`  GitHub releases: ${error.message.includes('404') ? 'none published yet' : error.message}`)
  }

  const merged = {
    repo: result.repo ?? stale?.repo ?? null,
    release: result.release ?? stale?.release ?? null
  }

  if (cacheFile && (merged.repo || merged.release)) {
    mkdirSync(resolve(cacheFile, '..'), { recursive: true })
    writeFileSync(cacheFile, JSON.stringify(merged))
  }

  return merged
}

async function copyBrandAssets(repoDir, pubDir) {
  const iconPng = join(repoDir, 'resources', 'icon.png')
  const logoSvg = join(repoDir, 'resources', 'logo.svg')
  const brandDir = join(pubDir, 'brand')
  rmSync(brandDir, { recursive: true, force: true })
  mkdirSync(brandDir, { recursive: true })

  if (existsSync(logoSvg)) {
    cpSync(logoSvg, join(pubDir, 'logo.svg'))
  }
  if (existsSync(iconPng)) {
    const sizes = [
      [32, join(pubDir, 'favicon-32.png')],
      [180, join(pubDir, 'apple-touch-icon-180.png')],
      [192, join(pubDir, 'favicon-192.png')],
      [512, join(pubDir, 'favicon-512.png')],
      [256, join(brandDir, 'icon-256.png')]
    ]
    await Promise.all(
      sizes.map(([size, dest]) =>
        sharp(iconPng).resize(size, size, { fit: 'contain' }).png({ compressionLevel: 9 }).toFile(dest)
      )
    )
  }
}

async function main() {
  const siteDir = resolve(import.meta.dirname, '..')
  const repoDir = resolve(siteDir, '..')
  const pubDir = join(siteDir, 'public')
  const cacheFile = join(siteDir, '.cache', 'github.json')

  const [, gh] = await Promise.all([
    copyBrandAssets(repoDir, pubDir),
    fetchGithubMetadata({ cacheFile })
  ])
  const extensions = scanExtensions(repoDir)

  mkdirSync(join(siteDir, 'src', 'data'), { recursive: true })
  writeFileSync(
    join(siteDir, 'src', 'data', 'generated.json'),
    JSON.stringify({ ...gh, extensions, builtAt: new Date().toISOString() }, null, 2)
  )
  console.log(
    `Site resources: ${gh.repo ? `${gh.repo.stars} stars` : 'no repository data'}, ${
      gh.release ? `release ${gh.release.version}` : 'no release'
    }, ${extensions.length} extensions.`
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
