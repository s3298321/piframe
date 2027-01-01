/**
 * Pure HTML path, size, URL cache-busting, and sibling-asset detection helpers.
 */

export const MAX_HTML_CODE_BYTES = 5 * 1024 * 1024

const WEB_ASSET_EXTENSIONS = new Set([
  '.css',
  '.js',
  '.mjs',
  '.json',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.avif',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.wasm',
  '.xml',
  '.csv',
  '.html',
  '.htm',
  '.mp3',
  '.wav',
  '.ogg',
  '.mp4',
  '.webm'
])

function normalizeProjectRelPath(relPath: string): string {
  return relPath.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '')
}

/** Extract the file basename from a project-relative POSIX (or Windows) path. */
export function getFileBasename(relPath: string): string {
  const normalized = relPath.replaceAll('\\', '/')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

/** Format a byte length for human display. */
export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Append or replace the `v=<revision>` query parameter on an asset URL so the
 * sandboxed iframe bypasses stale HTTP/protocol cache entries on reload.
 */
export function buildCacheBustedAssetUrl(baseAssetUrl: string, revision: number): string {
  try {
    const parsed = new URL(baseAssetUrl)
    parsed.searchParams.set('v', String(revision))
    return parsed.toString()
  } catch {
    const hashIdx = baseAssetUrl.indexOf('#')
    const baseAndQuery = hashIdx >= 0 ? baseAssetUrl.slice(0, hashIdx) : baseAssetUrl
    const hash = hashIdx >= 0 ? baseAssetUrl.slice(hashIdx) : ''
    const queryIdx = baseAndQuery.indexOf('?')
    if (queryIdx < 0) {
      return `${baseAndQuery}?v=${revision}${hash}`
    }
    const base = baseAndQuery.slice(0, queryIdx)
    const params = new URLSearchParams(baseAndQuery.slice(queryIdx + 1))
    params.set('v', String(revision))
    return `${base}?${params.toString()}${hash}`
  }
}

/**
 * Determine whether a project-level change event refers to a sibling web asset
 * that could affect the currently open HTML document's rendered output.
 */
export function isRelevantSiblingAssetChange(
  openHtmlRelPath: string,
  changedRelPath: string | undefined
): boolean {
  if (!changedRelPath) return false
  const normalizedOpen = normalizeProjectRelPath(openHtmlRelPath)
  const normalizedChanged = normalizeProjectRelPath(changedRelPath)
  if (!normalizedChanged || normalizedChanged === normalizedOpen) {
    return false
  }

  const segments = normalizedChanged.split('/')
  if (segments.some((segment) => segment === '.pi' || segment === '.piframe')) {
    return false
  }

  const slashIdx = normalizedOpen.lastIndexOf('/')
  const openDirPrefix = slashIdx >= 0 ? normalizedOpen.slice(0, slashIdx + 1) : ''
  if (openDirPrefix !== '' && !normalizedChanged.startsWith(openDirPrefix)) {
    return false
  }

  const basename = getFileBasename(normalizedChanged)
  const dotIdx = basename.lastIndexOf('.')
  if (dotIdx <= 0) return false
  const ext = basename.slice(dotIdx).toLowerCase()
  return WEB_ASSET_EXTENSIONS.has(ext)
}
