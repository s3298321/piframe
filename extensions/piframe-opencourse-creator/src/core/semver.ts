/**
 * Course version: strict three-part SemVer `MAJOR.MINOR.PATCH` matching course-schema.json.
 */
export const VERSION_PATTERN = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/

export const DEFAULT_COURSE_VERSION = '0.1.0'

export type Version = readonly [major: number, minor: number, patch: number]

export function parseVersion(text: unknown): Version | null {
  if (typeof text !== 'string') return null
  const match = VERSION_PATTERN.exec(text)
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

export function isVersion(text: unknown): text is string {
  return parseVersion(text) !== null
}

export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) throw new Error(`Not a course version: ${!x ? a : b}`)
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}
