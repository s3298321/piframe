/**
 * Strict MAJOR.MINOR.PATCH version parsing and comparison for app releases.
 * No pre-release suffixes or build metadata so release ordering is unambiguous.
 */
export const VERSION_PATTERN = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/

export type Version = readonly [major: number, minor: number, patch: number]

export function parseVersion(text: unknown): Version | null {
  if (typeof text !== 'string') return null
  const match = VERSION_PATTERN.exec(text)
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

/** Negative when a < b, zero when equal, positive when a > b. Throws on malformed versions. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) throw new Error(`Not a release version: ${!x ? a : b}`)
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}
