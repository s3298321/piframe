/**
 * Official npm extension catalog discovery for first-run onboarding.
 *
 * Queries the public npm registry for packages maintained by OFFICIAL_NPM_MAINTAINER
 * whose package name starts with OFFICIAL_PACKAGE_PREFIX, verifies maintainer ownership
 * on both search and /latest manifest responses, and reads `piframe.topics` and surface
 * descriptors dynamically without hardcoding individual extension names.
 */

import type {
  OfficialExtensionCatalogEntry,
  OfficialExtensionCatalogResult
} from '../../shared/types'

export const OFFICIAL_NPM_MAINTAINER = 's3298321'
export const OFFICIAL_PACKAGE_PREFIX = 'piframe-'
export const NPM_REGISTRY_ORIGIN = 'https://registry.npmjs.org'

const DEFAULT_TIMEOUT_MS = 10_000
const DEFAULT_CONCURRENCY = 6
const IGNORED_FALLBACK_KEYWORDS = new Set([
  'piframe',
  'pi',
  'pi-package',
  'pi-extension',
  'extension',
  'plugin'
])

export interface FetchOfficialCatalogOptions {
  maintainer?: string
  prefix?: string
  registryOrigin?: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
  concurrency?: number
}

interface NpmSearchUser {
  username?: unknown
  name?: unknown
}

interface NpmSearchPackage {
  name?: unknown
  version?: unknown
  description?: unknown
  publisher?: NpmSearchUser
  maintainers?: unknown
}

interface NpmSearchResponse {
  objects?: Array<{ package?: NpmSearchPackage }>
}

interface NpmLatestManifest {
  name?: unknown
  version?: unknown
  description?: unknown
  maintainers?: unknown
  keywords?: unknown
  pi?: { extensions?: unknown; skills?: unknown }
  piframe?: {
    topics?: unknown
    fileHandlers?: unknown
    workspaces?: unknown
    chatBlocks?: unknown
    settingsTabs?: unknown
    titleBarItems?: unknown
    fileLayer?: unknown
  }
}

function normalizeHandle(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function hasMaintainer(maintainers: unknown, targetLower: string, publisher?: NpmSearchUser): boolean {
  if (Array.isArray(maintainers)) {
    for (const entry of maintainers) {
      if (!entry || typeof entry !== 'object') continue
      const rec = entry as NpmSearchUser
      if (
        normalizeHandle(rec.username) === targetLower ||
        normalizeHandle(rec.name) === targetLower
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

function sanitizeTopicLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  return trimmed
}

function titleCaseKeyword(raw: string): string {
  return raw
    .split(/[\s-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ')
}

function extractTopics(manifest: NpmLatestManifest): string[] {
  const rawTopics = manifest.piframe?.topics
  if (Array.isArray(rawTopics)) {
    const seen = new Set<string>()
    const out: string[] = []
    for (const item of rawTopics) {
      const label = sanitizeTopicLabel(item)
      if (!label) continue
      const key = label.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(label)
    }
    return out
  }

  if (Array.isArray(manifest.keywords)) {
    const seen = new Set<string>()
    const out: string[] = []
    for (const item of manifest.keywords) {
      const label = sanitizeTopicLabel(item)
      if (!label) continue
      const lower = label.toLowerCase()
      if (IGNORED_FALLBACK_KEYWORDS.has(lower)) continue
      const formatted = titleCaseKeyword(label)
      if (!formatted) continue
      const key = formatted.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(formatted)
    }
    return out
  }

  return []
}

function deriveSurfaces(manifest: NpmLatestManifest): string[] {
  const surfaces: string[] = []
  const pf = manifest.piframe
  if (pf && typeof pf === 'object') {
    if (Array.isArray(pf.fileHandlers) && pf.fileHandlers.length > 0) surfaces.push('File handler')
    if (Array.isArray(pf.workspaces) && pf.workspaces.length > 0) surfaces.push('Workspace')
    if (Array.isArray(pf.chatBlocks) && pf.chatBlocks.length > 0) surfaces.push('Chat block')
    if (Array.isArray(pf.settingsTabs) && pf.settingsTabs.length > 0) surfaces.push('Settings tab')
    if (Array.isArray(pf.titleBarItems) && pf.titleBarItems.length > 0) surfaces.push('Title bar')
    if (pf.fileLayer) surfaces.push('File layer')
  }
  if (surfaces.length === 0) {
    const piExts = manifest.pi?.extensions
    if (Array.isArray(piExts) && piExts.length > 0) {
      surfaces.push('Pi tools')
    }
  }
  return surfaces
}

async function fetchJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number
): Promise<T> {
  const signal =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined
  const response = await fetchImpl(url, {
    headers: { accept: 'application/json' },
    ...(signal ? { signal } : {})
  })
  if (!response.ok) {
    throw new Error(`npm registry returned HTTP ${response.status} for ${url}`)
  }
  return (await response.json()) as T
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const limit = Math.max(1, Math.min(concurrency, items.length))

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const idx = nextIndex++
      results[idx] = await worker(items[idx]!)
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()))
  return results
}

export async function fetchOfficialExtensionCatalog(
  options: FetchOfficialCatalogOptions = {}
): Promise<OfficialExtensionCatalogResult> {
  const maintainer = (options.maintainer ?? OFFICIAL_NPM_MAINTAINER).trim()
  const maintainerLower = maintainer.toLowerCase()
  const prefix = options.prefix ?? OFFICIAL_PACKAGE_PREFIX
  const origin = (options.registryOrigin ?? NPM_REGISTRY_ORIGIN).replace(/\/+$/, '')
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY

  const searchUrl = `${origin}/-/v1/search?text=${encodeURIComponent(`maintainer:${maintainer}`)}&size=250`
  let searchData: NpmSearchResponse
  try {
    searchData = await fetchJson<NpmSearchResponse>(fetchImpl, searchUrl, timeoutMs)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(`Could not load official extensions from npm registry: ${detail}`)
  }

  const objects = Array.isArray(searchData?.objects) ? searchData.objects : []
  const candidates: Array<{ name: string; version: string; description: string }> = []
  const seenNames = new Set<string>()

  for (const item of objects) {
    const pkg = item?.package
    if (!pkg || typeof pkg.name !== 'string') continue
    const name = pkg.name.trim()
    if (!name.startsWith(prefix) || seenNames.has(name)) continue
    if (!hasMaintainer(pkg.maintainers, maintainerLower, pkg.publisher)) continue
    seenNames.add(name)
    candidates.push({
      name,
      version: typeof pkg.version === 'string' ? pkg.version.trim() : '',
      description: typeof pkg.description === 'string' ? pkg.description.trim() : ''
    })
  }

  const fetched = await mapWithConcurrency(candidates, concurrency, async (candidate) => {
    const latestUrl = `${origin}/${encodeURIComponent(candidate.name)}/latest`
    try {
      const manifest = await fetchJson<NpmLatestManifest>(fetchImpl, latestUrl, timeoutMs)
      if (!manifest || typeof manifest !== 'object') return null
      if (typeof manifest.name === 'string' && manifest.name.trim() !== candidate.name) return null
      if (!hasMaintainer(manifest.maintainers, maintainerLower)) return null

      const version =
        typeof manifest.version === 'string' && manifest.version.trim()
          ? manifest.version.trim()
          : candidate.version
      const description =
        typeof manifest.description === 'string' && manifest.description.trim()
          ? manifest.description.trim()
          : candidate.description

      return {
        name: candidate.name,
        version,
        description,
        installSpec: `npm:${candidate.name}`,
        topics: extractTopics(manifest),
        surfaces: deriveSurfaces(manifest)
      } satisfies OfficialExtensionCatalogEntry
    } catch {
      // Partial /latest manifest failure must not break the rest of the catalog.
      return null
    }
  })

  const entries = fetched
    .filter((entry): entry is OfficialExtensionCatalogEntry => entry !== null)
    .sort((a, b) => a.name.localeCompare(b.name))

  const topicCounts = new Map<string, { label: string; count: number }>()
  for (const entry of entries) {
    for (const topic of entry.topics) {
      const key = topic.toLowerCase()
      const existing = topicCounts.get(key)
      if (existing) {
        existing.count += 1
      } else {
        topicCounts.set(key, { label: topic, count: 1 })
      }
    }
  }

  const topics = [...topicCounts.values()]
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .map((item) => item.label)

  return { entries, topics }
}
