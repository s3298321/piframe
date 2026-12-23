/**
 * Course ZIP archive extraction policy: zip-slip guards, symlink rejection,
 * extension allowlist, size/member limits, and Finder root-folder stripping.
 */

export const ALLOWED_EXTENSIONS: ReadonlySet<string> = new Set([
  '.json',
  '.md',
  '.txt',
  '.html',
  '.htm',
  '.css',
  '.js',
  '.mjs',
  '.map',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.mp4',
  '.webm',
  '.mp3',
  '.ogg',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf'
])

export const LIMITS = {
  archiveBytes: 200 * 1024 * 1024,
  memberBytes: 100 * 1024 * 1024,
  members: 5_000,
  unpackedBytes: 1024 * 1024 * 1024
} as const

export interface ArchivePolicy {
  extensions: ReadonlySet<string>
  limits: { archiveBytes: number; memberBytes: number; members: number; unpackedBytes?: number }
}

export const COURSE_POLICY: ArchivePolicy = {
  extensions: ALLOWED_EXTENSIONS,
  limits: LIMITS
}

export type EntryVerdict =
  | { kind: 'file'; path: string }
  | { kind: 'skip' }
  | { kind: 'reject'; reason: string }

export function extensionOf(filePath: string): string {
  const base = filePath.slice(filePath.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot).toLowerCase()
}

function isMacMetadata(filePath: string): boolean {
  if (filePath === '.DS_Store' || filePath.startsWith('__MACOSX/')) return true
  const base = filePath.slice(filePath.lastIndexOf('/') + 1)
  return base === '.DS_Store' || base.startsWith('._')
}

export function classifyEntry(
  name: string,
  meta: { isSymlink: boolean; size: number },
  policy: ArchivePolicy = COURSE_POLICY
): EntryVerdict {
  if (name.includes('\0')) return { kind: 'reject', reason: 'entry name contains a null byte' }
  if (name.endsWith('/')) return { kind: 'skip' }
  if (isMacMetadata(name)) return { kind: 'skip' }

  if (!name) return { kind: 'reject', reason: 'empty entry name' }
  if (name.includes('\\')) return { kind: 'reject', reason: `backslash in path: ${name}` }
  if (name.startsWith('/')) return { kind: 'reject', reason: `absolute path: ${name}` }
  if (/^[A-Za-z]:/.test(name)) return { kind: 'reject', reason: `absolute path: ${name}` }
  if (name.startsWith('~')) return { kind: 'reject', reason: `home-relative path: ${name}` }

  const segments = name.split('/')
  if (segments.some((segment) => segment === '..')) {
    return { kind: 'reject', reason: `path escapes the archive: ${name}` }
  }
  if (segments.some((segment) => segment === '.' || segment === '')) {
    return { kind: 'reject', reason: `malformed path: ${name}` }
  }

  if (meta.isSymlink) return { kind: 'reject', reason: `symlink: ${name}` }

  if (meta.size > policy.limits.memberBytes) {
    return {
      kind: 'reject',
      reason: `${name} is larger than ${policy.limits.memberBytes / 1024 / 1024} MB`
    }
  }

  const ext = extensionOf(name)
  if (!policy.extensions.has(ext)) {
    return { kind: 'reject', reason: `file type not allowed: ${name}` }
  }

  return { kind: 'file', path: name }
}

export function stripCommonRoot(names: string[]): string | null {
  const paths = names.filter((name) => !name.endsWith('/') && !isMacMetadata(name))
  if (paths.length === 0) return null

  const first = paths[0]!.split('/')
  if (first.length < 2) return null
  const root = first[0]!
  return paths.every((name) => name.startsWith(`${root}/`)) ? root : null
}
