/**
 * Release feed schema and validation for piframe GitHub Releases.
 * Reads the published releases list and selects the newest non-draft, non-prerelease
 * `vMAJOR.MINOR.PATCH` release carrying `piframe-mac-arm64.dmg` with a valid SHA-256 digest.
 */
import { compareVersions, parseVersion } from './semver'

export const RELEASE_REPO = { owner: 's3298321', repo: 'piframe' } as const

/** The asset downloaded by an update. Pinned to electron-builder.yml's dmg.artifactName by test. */
export const RELEASE_ASSET = 'piframe-mac-arm64.dmg'

/** Where to direct users whose copy cannot replace itself in place. */
export const DOWNLOAD_PAGE = `https://github.com/${RELEASE_REPO.owner}/${RELEASE_REPO.repo}/releases`

/** Upper bound for a valid piframe macOS DMG (1 GiB). */
export const MAX_ASSET_BYTES = 1024 * 1024 * 1024

export function releaseFeedUrl(): string {
  return `https://api.github.com/repos/${RELEASE_REPO.owner}/${RELEASE_REPO.repo}/releases?per_page=30`
}

export interface Release {
  /** MAJOR.MINOR.PATCH, without the leading `v`. */
  version: string
  /** GitHub release page URL, for "What's new". */
  notesUrl: string
  asset: { url: string; size: number; sha256: string }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Validates one GitHub release JSON object as an installable Release, or null if anything is off.
 * `options.feedOrigin` is set only when testing against a local loopback feed (`PIFRAME_UPDATE_FEED`).
 */
export function parseRelease(raw: unknown, options: { feedOrigin?: string } = {}): Release | null {
  if (!isObject(raw)) return null
  if (raw['draft'] === true || raw['prerelease'] === true) return null
  const tag = raw['tag_name']
  if (typeof tag !== 'string' || !tag.startsWith('v')) return null
  const version = tag.slice(1)
  if (!parseVersion(version)) return null

  const pages =
    options.feedOrigin ?? `https://github.com/${RELEASE_REPO.owner}/${RELEASE_REPO.repo}/releases/`
  const notesUrl = raw['html_url']
  if (typeof notesUrl !== 'string' || !notesUrl.startsWith(pages) || notesUrl.length > 500) {
    return null
  }

  const assets = Array.isArray(raw['assets']) ? raw['assets'] : []
  const asset = assets.find((entry) => isObject(entry) && entry['name'] === RELEASE_ASSET)
  if (!isObject(asset)) return null

  const url = asset['browser_download_url']
  const size = asset['size']
  const digest = asset['digest']
  if (typeof url !== 'string' || url.length > 1000) return null
  try {
    const parsed = new URL(url)
    if (
      options.feedOrigin
        ? parsed.origin !== new URL(options.feedOrigin).origin
        : parsed.protocol !== 'https:' || parsed.hostname !== 'github.com'
    ) {
      return null
    }
  } catch {
    return null
  }
  if (
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > MAX_ASSET_BYTES
  ) {
    return null
  }
  const sha256 =
    typeof digest === 'string'
      ? /^sha256:([0-9a-f]{64})$/i.exec(digest)?.[1]?.toLowerCase()
      : undefined
  if (!sha256) return null
  return { version, notesUrl, asset: { url, size, sha256 } }
}

/**
 * Selects the highest-version installable release from GitHub's releases array
 * (regardless of creation timestamp order), or parses a single release object
 * from a local test feed.
 */
export function selectRelease(
  raw: unknown,
  options: { feedOrigin?: string } = {}
): Release | null {
  if (Array.isArray(raw)) {
    let best: Release | null = null
    for (const entry of raw) {
      const found = parseRelease(entry, options)
      if (found && (!best || compareVersions(found.version, best.version) > 0)) {
        best = found
      }
    }
    return best
  }
  return parseRelease(raw, options)
}
