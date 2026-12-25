/**
 * Pure update policy rules: version freshness, allowed HTTPS hosts/redirects,
 * check cadence, and macOS bundle replaceability checks.
 */
import { compareVersions, parseVersion } from './semver'

/** How often an automatic check runs when enabled. */
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '::1' ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  )
}

export function isNewer(current: string, candidate: string): boolean {
  if (!parseVersion(current) || !parseVersion(candidate)) return false
  return compareVersions(candidate, current) > 0
}

/**
 * GitHub answers a release asset with a redirect to its storage host, so downloads
 * follow redirects manually with every hop verified against this allowlist.
 * Plain HTTP is allowed only to loopback hosts when a local test feed is active.
 */
const UPDATE_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
])

export function allowedUpdateUrl(raw: string, options: { loopback?: boolean } = {}): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.username || url.password) return false
  if (options.loopback && url.protocol === 'http:' && isLoopbackHost(url.hostname)) return true
  return url.protocol === 'https:' && UPDATE_HOSTS.has(url.hostname.toLowerCase())
}

export function checkDue(lastCheckAt: number | null, now: number): boolean {
  return lastCheckAt === null || now - lastCheckAt >= CHECK_INTERVAL_MS
}

export type NotInstallable = 'unpackaged' | 'mounted' | 'translocated' | 'not-bundle' | 'read-only'

export type InstallTarget =
  | { ok: true; bundle: string }
  | { ok: false; reason: NotInstallable }

/**
 * Resolves the `.app` bundle this process runs from if it can safely replace itself.
 * Rejects unpackaged dev builds, non-bundle executables, and macOS App Translocation.
 */
export function installTarget(exePath: string, packaged: boolean): InstallTarget {
  if (!packaged) return { ok: false, reason: 'unpackaged' }
  const match = /^(\/.+?\.app)\/Contents\/MacOS\/[^/]+$/.exec(exePath)
  if (!match) return { ok: false, reason: 'not-bundle' }
  const bundle = match[1]!
  if (bundle.includes('/AppTranslocation/')) return { ok: false, reason: 'translocated' }
  return { ok: true, bundle }
}

/** Classifies why a bundle cannot be written to: mounted DMG volume vs read-only folder. */
export function notWritable(bundle: string): NotInstallable {
  return bundle.startsWith('/Volumes/') ? 'mounted' : 'read-only'
}

/** User-facing guidance when this copy of piframe cannot replace itself in place. */
export function installTargetMessage(reason: NotInstallable): string {
  switch (reason) {
    case 'unpackaged':
      return 'This is a development build, which does not update itself.'
    case 'mounted':
      return 'piframe is running from its disk image. Move it to Applications to update it from here.'
    case 'translocated':
      return 'macOS is running piframe from a temporary copy. Move it to Applications and open it from there to update it from here.'
    case 'read-only':
      return 'piframe cannot replace itself where it is installed. Download the new version instead.'
    case 'not-bundle':
      return 'piframe is not running from an app bundle, so it cannot replace itself.'
  }
}
