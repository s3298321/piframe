/**
 * Renderer-safe resolution of Markdown link hrefs to project-relative file paths.
 */

import type { ProjectTreeNode } from '../shared/types'

const LINE_SUFFIX_RE = /^(.+?):\d+(?::\d+|-\d+)?$/
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/

function safeDecodeComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value.replace(/%[0-9a-fA-F]{2}/g, (match) => {
      try {
        return decodeURIComponent(match)
      } catch {
        return match
      }
    })
  }
}

function stripQueryAndHash(raw: string): string {
  const queryIdx = raw.indexOf('?')
  const hashIdx = raw.indexOf('#')
  let end = raw.length
  if (queryIdx >= 0 && queryIdx < end) end = queryIdx
  if (hashIdx >= 0 && hashIdx < end) end = hashIdx
  return raw.slice(0, end)
}

function normalizePosixAbsolute(raw: string): string | null {
  if (raw.includes('\0')) return null
  const unified = raw.replaceAll('\\', '/')

  let prefix = ''
  let rest = unified
  if (/^[a-zA-Z]:\//.test(unified)) {
    prefix = `${unified[0]!.toLowerCase()}:/`
    rest = unified.slice(3)
  } else if (unified.startsWith('/')) {
    prefix = '/'
    rest = unified.slice(1)
  } else {
    return null
  }

  const segments: string[] = []
  for (const segment of rest.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      segments.pop()
      continue
    }
    segments.push(segment)
  }

  return `${prefix}${segments.join('/')}`
}

function normalizePosixRelative(raw: string): string | null {
  if (raw.includes('\0')) return null
  const unified = raw.replaceAll('\\', '/')
  const segments: string[] = []
  for (const segment of unified.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (segments.length === 0) return null
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return segments.length > 0 ? segments.join('/') : null
}

function resolveAbsoluteInsideProject(absPath: string, projectPath: string): string | null {
  const normalizedProject = normalizePosixAbsolute(projectPath)
  const normalizedCandidate = normalizePosixAbsolute(absPath)
  if (!normalizedProject || !normalizedCandidate) return null

  const projectPrefix = normalizedProject.endsWith('/') ? normalizedProject : `${normalizedProject}/`
  if (!normalizedCandidate.startsWith(projectPrefix)) return null

  const rel = normalizedCandidate.slice(projectPrefix.length)
  return rel.length > 0 ? rel : null
}

function resolvePiframeAssetHref(trimmed: string): string | null {
  const schemePrefix = 'piframe-asset://project/'
  if (trimmed.toLowerCase().startsWith(schemePrefix)) {
    const rawAfterHost = stripQueryAndHash(trimmed.slice(schemePrefix.length))
    if (!rawAfterHost) return null
    for (const rawSeg of rawAfterHost.split('/')) {
      const decodedRaw = safeDecodeComponent(rawSeg)
      if (
        decodedRaw === '.' ||
        decodedRaw === '..' ||
        decodedRaw.includes('/') ||
        decodedRaw.includes('\\') ||
        decodedRaw.includes('\0')
      ) {
        return null
      }
    }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'piframe-asset:' || parsed.hostname !== 'project') {
    return null
  }
  const rawPathname = parsed.pathname.replace(/^\/+/, '')
  if (!rawPathname) return null

  const decodedSegments: string[] = []
  for (const rawSeg of rawPathname.split('/')) {
    if (rawSeg === '') continue
    const decoded = safeDecodeComponent(rawSeg)
    if (
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('\0')
    ) {
      return null
    }
    decodedSegments.push(decoded)
  }
  return decodedSegments.length > 0 ? decodedSegments.join('/') : null
}

function resolveFileUrlHref(trimmed: string, projectPath: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'file:') return null
  if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') return null

  let absPath = safeDecodeComponent(parsed.pathname)
  // file:///C:/Users/... -> C:/Users/...
  if (/^\/[a-zA-Z]:\//.test(absPath)) {
    absPath = absPath.slice(1)
  }
  return resolveAbsoluteInsideProject(absPath, projectPath)
}

/**
 * Resolves a Markdown link `href` to a candidate project-relative POSIX path if (and only if)
 * the link targets a path inside `projectPath` (relative path, project absolute path, `file://`
 * URL inside the project, or `piframe-asset://project/...` URL).
 *
 * Returns `null` for external URLs (`http(s):`, `mailto:`, etc.), fragment-only links,
 * protocol-relative URLs, paths escaping the project, or absolute paths outside `projectPath`.
 */
export function resolveProjectFileHref(href: string, projectPath: string): string | null {
  if (!href || !projectPath) return null
  const trimmed = href.trim()
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('?') || trimmed.startsWith('//')) {
    return null
  }

  if (/^piframe-asset:\/\//i.test(trimmed)) {
    return resolvePiframeAssetHref(trimmed)
  }

  if (/^file:\/\//i.test(trimmed)) {
    return resolveFileUrlHref(trimmed, projectPath)
  }

  if (SCHEME_RE.test(trimmed) && !WINDOWS_DRIVE_RE.test(trimmed)) {
    return null
  }

  const withoutQueryHash = stripQueryAndHash(trimmed)
  if (!withoutQueryHash) return null
  const decoded = safeDecodeComponent(withoutQueryHash)
  if (!decoded || decoded.includes('\0')) return null

  if (decoded.startsWith('/') || WINDOWS_DRIVE_RE.test(decoded)) {
    return resolveAbsoluteInsideProject(decoded, projectPath)
  }

  return normalizePosixRelative(decoded)
}

function findFileNodeExact(nodes: readonly ProjectTreeNode[], relPath: string): ProjectTreeNode | null {
  for (const node of nodes) {
    if (node.path === relPath) {
      return node.kind === 'file' ? node : null
    }
    if (node.kind === 'folder' && node.children && relPath.startsWith(`${node.path}/`)) {
      const hit = findFileNodeExact(node.children, relPath)
      if (hit) return hit
    }
  }
  return null
}

/**
 * Looks up a project file node in `nodes` matching `candidateRelPath` (only files, never folders).
 * If no exact match exists, also tries stripping trailing `:line`, `:line:col`, or `:line-end`
 * suffixes commonly appended by coding assistants (e.g. `src/app.ts:42`).
 */
export function findProjectFileNode(
  nodes: readonly ProjectTreeNode[],
  candidateRelPath: string
): ProjectTreeNode | null {
  if (!candidateRelPath) return null
  const exact = findFileNodeExact(nodes, candidateRelPath)
  if (exact) return exact

  const match = LINE_SUFFIX_RE.exec(candidateRelPath)
  if (match && match[1]) {
    return findFileNodeExact(nodes, match[1])
  }
  return null
}
