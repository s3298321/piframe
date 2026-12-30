// Gathers build-time resources before Astro runs:
//  - favicons & brand icons generated from ../resources/icon.png + ../resources/logo.svg;
//  - the 16 first-party extensions scanned from ../extensions/*/package.json;
//  - GitHub repo stars and newest published v* release carrying piframe-mac-arm64.dmg,
//    cached 1 hour in .cache/github.json outside CI (offline-safe).
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const REPO = 's3298321/piframe'
const REPO_URL = `https://github.com/${REPO}`
const OFFICIAL_NPM_MAINTAINER = 's3298321'
const OFFICIAL_PACKAGE_PREFIX = 'piframe-'
const NPM_REGISTRY_ORIGIN = 'https://registry.npmjs.org'
const APP_ASSET = 'piframe-mac-arm64.dmg'
const APP_TAG = /^v\d+\.\d+\.\d+$/
const UNSIGNED_MARKER = 'piframe:unsigned'
const SCREENSHOT_EXTS = ['.png', '.webp', '.jpg', '.jpeg']
const CATEGORY_ORDER = ['File handlers', 'Workspaces', 'Chat & tools', 'Privacy']

function resolveSafeExtAsset(extDir, relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) return null
  const root = resolve(extDir)
  const target = resolve(root, relPath.trim())
  const rel = relative(root, target)
  if (!rel || rel.startsWith('..') || rel.includes('/../')) return null
  return existsSync(target) && statSync(target).isFile() ? target : null
}

function findConventionImage(extDir, stem) {
  for (const ext of SCREENSHOT_EXTS) {
    const candidate = join(extDir, `${stem}${ext}`)
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return null
}

/**
 * Discovers an optional screenshot for an extension via:
 *  1. `package.json` -> `piframe.screenshot` (string path, or `{ dark?, light?, alt? }`), or
 *  2. Convention files at the extension root: `screenshot-dark.{png,webp,jpg}` /
 *     `screenshot-light.{png,webp,jpg}` or `screenshot.{png,webp,jpg}`.
 */
export function resolveExtensionScreenshot(extDir, pkg = {}) {
  const name = String(pkg.name ?? extDir.split('/').pop() ?? 'extension')
  const declared = pkg.piframe?.screenshot
  let darkSource = null
  let lightSource = null
  let alt = `${name} extension preview`

  if (typeof declared === 'string') {
    const found = resolveSafeExtAsset(extDir, declared)
    darkSource = found
    lightSource = found
  } else if (declared && typeof declared === 'object') {
    darkSource = resolveSafeExtAsset(extDir, declared.dark)
    lightSource = resolveSafeExtAsset(extDir, declared.light)
    if (!darkSource && lightSource) darkSource = lightSource
    if (!lightSource && darkSource) lightSource = darkSource
    if (typeof declared.alt === 'string' && declared.alt.trim()) {
      alt = declared.alt.trim()
    }
  } else {
    const convDark = findConventionImage(extDir, 'screenshot-dark')
    const convLight = findConventionImage(extDir, 'screenshot-light')
    if (convDark || convLight) {
      darkSource = convDark ?? convLight
      lightSource = convLight ?? convDark
    } else {
      const single = findConventionImage(extDir, 'screenshot')
      darkSource = single
      lightSource = single
    }
  }

  if (!darkSource || !lightSource) return null
  return { darkSource, lightSource, alt }
}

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

function collectTopics(pkg) {
  const raw = pkg.piframe?.topics
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const out = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

function sortExtensions(list) {
  return [...list].sort((a, b) => {
    const ca = CATEGORY_ORDER.indexOf(a.category)
    const cb = CATEGORY_ORDER.indexOf(b.category)
    return (ca === -1 ? 99 : ca) - (cb === -1 ? 99 : cb) || a.name.localeCompare(b.name)
  })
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

  return sortExtensions(
    dirs.map((dir) => {
      const extDir = join(extRoot, dir)
      const pkg = JSON.parse(readFileSync(join(extDir, 'package.json'), 'utf8'))
      const fileExtensions = (pkg.piframe?.fileHandlers ?? []).flatMap((h) => h.extensions ?? [])
      const filenames = (pkg.piframe?.fileHandlers ?? []).flatMap((h) => h.filenames ?? [])
      const foundShot = resolveExtensionScreenshot(extDir, pkg)
      const screenshot = foundShot
        ? foundShot.darkSource === foundShot.lightSource
          ? {
              dark: `/extensions/${dir}/preview.webp`,
              light: `/extensions/${dir}/preview.webp`,
              fullDark: `/extensions/${dir}/preview-full.webp`,
              fullLight: `/extensions/${dir}/preview-full.webp`,
              alt: foundShot.alt
            }
          : {
              dark: `/extensions/${dir}/preview-dark.webp`,
              light: `/extensions/${dir}/preview-light.webp`,
              fullDark: `/extensions/${dir}/preview-dark-full.webp`,
              fullLight: `/extensions/${dir}/preview-light-full.webp`,
              alt: foundShot.alt
            }
        : null
      return {
        id: dir,
        name: String(pkg.name ?? dir),
        version: String(pkg.version ?? '0.1.0'),
        description: String(pkg.description ?? ''),
        category: classifyExtension(pkg),
        surfaces: collectSurfaces(pkg),
        topics: collectTopics(pkg),
        fileExtensions: [...new Set(fileExtensions)],
        filenames: [...new Set(filenames)],
        installSpec: `npm:${String(pkg.name ?? dir)}`,
        repoUrl: `${REPO_URL}/tree/main/extensions/${dir}`,
        screenshot
      }
    })
  )
}

function normalizeHandle(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function hasMaintainer(maintainers, targetLower, publisher = null) {
  if (Array.isArray(maintainers)) {
    for (const entry of maintainers) {
      if (!entry || typeof entry !== 'object') continue
      if (
        normalizeHandle(entry.username) === targetLower ||
        normalizeHandle(entry.name) === targetLower
      ) {
        return true
      }
    }
  }
  if (publisher && typeof publisher === 'object') {
    if (
      normalizeHandle(publisher.username) === targetLower ||
      normalizeHandle(publisher.name) === targetLower
    ) {
      return true
    }
  }
  return false
}

function normalizeRepoUrl(pkg, pkgName) {
  const rawRepo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url
  if (typeof rawRepo === 'string' && rawRepo.trim()) {
    let url = rawRepo.trim().replace(/^git\+/, '').replace(/\.git$/, '')
    if (/^github:/i.test(url)) {
      url = `https://github.com/${url.replace(/^github:/i, '')}`
    }
    if (/^https?:\/\//i.test(url)) return url
  }
  if (typeof pkg.homepage === 'string' && /^https?:\/\//i.test(pkg.homepage.trim())) {
    return pkg.homepage.trim()
  }
  return `https://www.npmjs.com/package/${encodeURIComponent(pkgName)}`
}

async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length)
  let nextIndex = 0
  const limit = Math.max(1, Math.min(concurrency, items.length))
  async function runWorker() {
    while (nextIndex < items.length) {
      const idx = nextIndex++
      results[idx] = await worker(items[idx])
    }
  }
  await Promise.all(Array.from({ length: limit }, () => runWorker()))
  return results
}

export async function fetchOfficialNpmExtensions({
  maintainer = OFFICIAL_NPM_MAINTAINER,
  prefix = OFFICIAL_PACKAGE_PREFIX,
  registryOrigin = NPM_REGISTRY_ORIGIN,
  cacheFile = null,
  ci = Boolean(process.env.CI),
  fetchJson = defaultFetchJson,
  concurrency = 6
} = {}) {
  let stale = null
  if (cacheFile && existsSync(cacheFile)) {
    try {
      const parsed = JSON.parse(readFileSync(cacheFile, 'utf8'))
      if (Array.isArray(parsed)) stale = parsed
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

  const maintainerLower = normalizeHandle(maintainer)
  const origin = registryOrigin.replace(/\/+$/, '')
  const headers = { accept: 'application/json', 'user-agent': 'piframe.dev build' }
  const searchUrl = `${origin}/-/v1/search?text=${encodeURIComponent(`maintainer:${maintainer}`)}&size=250`

  let searchData
  try {
    searchData = await fetchJson(searchUrl, headers)
  } catch (error) {
    console.warn(`  npm extension catalog: ${error.message}`)
    return stale
  }

  const objects = Array.isArray(searchData?.objects) ? searchData.objects : []
  const candidates = []
  const seen = new Set()
  for (const item of objects) {
    const pkg = item?.package
    if (!pkg || typeof pkg.name !== 'string') continue
    const name = pkg.name.trim()
    if (!name.startsWith(prefix) || seen.has(name)) continue
    if (!hasMaintainer(pkg.maintainers, maintainerLower, pkg.publisher)) continue
    seen.add(name)
    candidates.push({
      name,
      version: typeof pkg.version === 'string' ? pkg.version.trim() : '0.1.0',
      description: typeof pkg.description === 'string' ? pkg.description.trim() : ''
    })
  }

  const fetched = await mapWithConcurrency(candidates, concurrency, async (candidate) => {
    const latestUrl = `${origin}/${encodeURIComponent(candidate.name)}/latest`
    try {
      const manifest = await fetchJson(latestUrl, headers)
      if (!manifest || typeof manifest !== 'object') return null
      if (typeof manifest.name === 'string' && manifest.name.trim() !== candidate.name) return null
      if (!hasMaintainer(manifest.maintainers, maintainerLower)) return null

      const fileExtensions = (manifest.piframe?.fileHandlers ?? []).flatMap((h) => h.extensions ?? [])
      const filenames = (manifest.piframe?.fileHandlers ?? []).flatMap((h) => h.filenames ?? [])
      return {
        id: candidate.name,
        name: candidate.name,
        version: String(manifest.version ?? candidate.version),
        description: String(manifest.description ?? candidate.description),
        category: classifyExtension(manifest),
        surfaces: collectSurfaces(manifest),
        topics: collectTopics(manifest),
        fileExtensions: [...new Set(fileExtensions)],
        filenames: [...new Set(filenames)],
        installSpec: `npm:${candidate.name}`,
        repoUrl: normalizeRepoUrl(manifest, candidate.name),
        screenshot: null
      }
    } catch {
      return null
    }
  })

  const entries = sortExtensions(fetched.filter(Boolean))
  if (cacheFile && entries.length > 0) {
    mkdirSync(resolve(cacheFile, '..'), { recursive: true })
    writeFileSync(cacheFile, JSON.stringify(entries))
  }
  return entries.length > 0 ? entries : stale
}

export function mergeExtensionsWithNpm(localExtensions, npmExtensions) {
  if (!Array.isArray(npmExtensions) || npmExtensions.length === 0) {
    return sortExtensions(localExtensions)
  }
  const byName = new Map()
  for (const local of localExtensions) {
    byName.set(local.name, { ...local })
  }
  for (const remote of npmExtensions) {
    const local = byName.get(remote.name)
    if (local) {
      const remoteNewer =
        Boolean(remote.version && local.version) && compareSemver(remote.version, local.version) > 0
      if (remoteNewer) {
        byName.set(remote.name, {
          ...local,
          version: remote.version || local.version,
          description: remote.description || local.description,
          category: remote.category || local.category,
          surfaces: remote.surfaces?.length ? remote.surfaces : local.surfaces,
          topics: remote.topics?.length ? remote.topics : (local.topics ?? []),
          fileExtensions: remote.fileExtensions?.length ? remote.fileExtensions : local.fileExtensions,
          filenames: remote.filenames?.length ? remote.filenames : local.filenames,
          screenshot: local.screenshot ?? remote.screenshot ?? null,
          repoUrl: local.repoUrl || remote.repoUrl
        })
      } else {
        byName.set(remote.name, {
          ...local,
          topics: local.topics?.length ? local.topics : (remote.topics ?? [])
        })
      }
    } else {
      byName.set(remote.name, { ...remote })
    }
  }
  return sortExtensions([...byName.values()])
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

async function syncExtensionScreenshots(repoDir, pubDir, extensions) {
  const outRoot = join(pubDir, 'extensions')
  rmSync(outRoot, { recursive: true, force: true })

  const tasks = []
  for (const ext of extensions) {
    if (!ext.screenshot) continue
    const extDir = join(repoDir, 'extensions', ext.id)
    const pkg = JSON.parse(readFileSync(join(extDir, 'package.json'), 'utf8'))
    const found = resolveExtensionScreenshot(extDir, pkg)
    if (!found) continue

    const destDir = join(outRoot, ext.id)
    mkdirSync(destDir, { recursive: true })

    if (found.darkSource === found.lightSource) {
      tasks.push(
        sharp(found.darkSource)
          .resize({ width: 1440, withoutEnlargement: true })
          .webp({ quality: 92, smartSubsample: true })
          .toFile(join(destDir, 'preview.webp')),
        sharp(found.darkSource)
          .resize({ width: 2880, withoutEnlargement: true })
          .webp({ quality: 94, smartSubsample: true })
          .toFile(join(destDir, 'preview-full.webp'))
      )
    } else {
      tasks.push(
        sharp(found.darkSource)
          .resize({ width: 1440, withoutEnlargement: true })
          .webp({ quality: 92, smartSubsample: true })
          .toFile(join(destDir, 'preview-dark.webp')),
        sharp(found.lightSource)
          .resize({ width: 1440, withoutEnlargement: true })
          .webp({ quality: 92, smartSubsample: true })
          .toFile(join(destDir, 'preview-light.webp')),
        sharp(found.darkSource)
          .resize({ width: 2880, withoutEnlargement: true })
          .webp({ quality: 94, smartSubsample: true })
          .toFile(join(destDir, 'preview-dark-full.webp')),
        sharp(found.lightSource)
          .resize({ width: 2880, withoutEnlargement: true })
          .webp({ quality: 94, smartSubsample: true })
          .toFile(join(destDir, 'preview-light-full.webp'))
      )
    }
  }
  await Promise.all(tasks)
}

async function main() {
  const siteDir = resolve(import.meta.dirname, '..')
  const repoDir = resolve(siteDir, '..')
  const pubDir = join(siteDir, 'public')
  const cacheFile = join(siteDir, '.cache', 'github.json')
  const npmCacheFile = join(siteDir, '.cache', 'npm-extensions.json')

  const localExtensions = scanExtensions(repoDir)
  const [, gh, npmExtensions] = await Promise.all([
    copyBrandAssets(repoDir, pubDir),
    fetchGithubMetadata({ cacheFile }),
    fetchOfficialNpmExtensions({ cacheFile: npmCacheFile }),
    syncExtensionScreenshots(repoDir, pubDir, localExtensions)
  ])
  const extensions = mergeExtensionsWithNpm(localExtensions, npmExtensions)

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
