/**
 * Strict project path validation, canonicalization, symlink escape checks,
 * hidden system entry rules, and piframe-asset URL helpers.
 */

import { chmodSync, existsSync, lstatSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

export const PIFRAME_ASSET_SCHEME = 'piframe-asset'
export const PIFRAME_ASSET_HOST = 'project'
export const PIFRAME_CHAT_MEDIA_HOST = 'chat-media'
export const PIFRAME_CHAT_MEDIA_TEMP_SUBDIR = 'piframe-chat-media'

const CHAT_MEDIA_FILENAME_RE = /^[a-zA-Z0-9_-]+\.[a-z0-9]{2,6}$/

let processChatMediaStagingDir: string | null = null

/**
 * Returns the per-process ephemeral OS temp directory (`0o700`) used to stage chat image
 * attachments, lazily created on first use via `mkdtempSync`.
 */
export function getChatMediaStagingDir(overrideDir?: string): string {
  if (overrideDir) {
    return path.resolve(overrideDir)
  }
  if (processChatMediaStagingDir === null || !existsSync(processChatMediaStagingDir)) {
    const dir = mkdtempSync(path.join(tmpdir(), `${PIFRAME_CHAT_MEDIA_TEMP_SUBDIR}-`))
    try {
      chmodSync(dir, 0o700)
    } catch {
      // Ignore chmod errors on non-POSIX filesystems.
    }
    processChatMediaStagingDir = dir
  }
  return processChatMediaStagingDir
}

/** Returns the active chat-media staging directory if already created, without creating one. */
export function peekChatMediaStagingDir(overrideDir?: string): string | null {
  if (overrideDir) {
    return path.resolve(overrideDir)
  }
  return processChatMediaStagingDir
}

/** Resets the cached per-process chat-media staging path after cleanup. */
export function resetChatMediaStagingDir(): void {
  processChatMediaStagingDir = null
}

export type ProjectPathErrorCode = 'EINVAL' | 'EACCES' | 'ENOENT'

export class ProjectPathError extends Error {
  readonly code: ProjectPathErrorCode

  constructor(code: ProjectPathErrorCode, message: string) {
    super(message)
    this.name = 'ProjectPathError'
    this.code = code
  }
}

export interface NormalizeRelPathOptions {
  allowEmpty?: boolean
}

export interface ResolveProjectPathOptions {
  allowEmpty?: boolean
  mustExist?: boolean
}

/**
 * Validates and canonicalizes a project-relative POSIX path.
 * Rejects NUL bytes, absolute paths, Windows drive prefixes, and `..` traversal.
 */
export function normalizeRelPath(rawPath: string, options?: NormalizeRelPathOptions): string {
  if (typeof rawPath !== 'string') {
    throw new ProjectPathError('EINVAL', 'Path must be a string.')
  }
  if (rawPath.includes('\0')) {
    throw new ProjectPathError('EINVAL', 'Path must not contain NUL bytes.')
  }

  const trimmed = rawPath.trim()
  if (trimmed.length === 0) {
    if (options?.allowEmpty) {
      return ''
    }
    throw new ProjectPathError('EINVAL', 'Path must not be empty.')
  }

  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new ProjectPathError('EINVAL', `Absolute paths are not allowed: ${rawPath}`)
  }

  const posixRaw = trimmed.replaceAll('\\', '/')
  const rawSegments = posixRaw.split('/')
  const segments: string[] = []

  for (const segment of rawSegments) {
    if (segment === '' || segment === '.') {
      continue
    }
    if (segment === '..') {
      throw new ProjectPathError('EINVAL', `Path traversal is not allowed: ${rawPath}`)
    }
    segments.push(segment)
  }

  const normalized = segments.join('/')
  if (normalized.length === 0 && !options?.allowEmpty) {
    throw new ProjectPathError('EINVAL', `Path must not resolve to empty: ${rawPath}`)
  }

  return normalized
}

/**
 * Validates a single file or folder name for create/rename operations.
 */
export function validateEntryName(name: string): string {
  if (typeof name !== 'string') {
    throw new ProjectPathError('EINVAL', 'Name must be a string.')
  }
  if (name.includes('\0')) {
    throw new ProjectPathError('EINVAL', 'Name must not contain NUL bytes.')
  }

  const trimmed = name.trim()
  if (trimmed.length === 0 || trimmed === '.' || trimmed === '..') {
    throw new ProjectPathError('EINVAL', `Invalid entry name: ${name}`)
  }
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    throw new ProjectPathError('EINVAL', `Entry name must not contain path separators: ${name}`)
  }
  return trimmed
}

/** Returns true if `candidate` equals `realRoot` or is strictly inside `realRoot`. */
export function isPathInsideRoot(realRoot: string, candidate: string): boolean {
  const relative = path.relative(realRoot, candidate)
  if (relative === '') {
    return true
  }
  return !relative.startsWith('..') && !path.isAbsolute(relative)
}

/** Resolves the canonical filesystem path of the project root (resolving OS symlinks such as /var -> /private/var). */
export function getRealProjectRoot(projectPath: string): string {
  return realpathSync(projectPath)
}

function getNodeErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

/**
 * Resolves a project-relative path to a canonical absolute path inside `projectPath`,
 * enforcing lexical containment and `fs.realpathSync` symlink checks.
 */
export function resolveProjectPath(
  projectPath: string,
  relPath: string,
  options?: ResolveProjectPathOptions
): string {
  const normalized = normalizeRelPath(relPath, { allowEmpty: options?.allowEmpty })

  const realRoot = getRealProjectRoot(projectPath)
  const candidate = normalized.length > 0 ? path.resolve(realRoot, normalized) : realRoot

  if (!isPathInsideRoot(realRoot, candidate)) {
    throw new ProjectPathError('EACCES', `Path escapes project root: ${relPath}`)
  }

  let existsOnDisk = false
  try {
    lstatSync(candidate)
    existsOnDisk = true
  } catch (err: unknown) {
    if (getNodeErrorCode(err) !== 'ENOENT') {
      throw err
    }
  }

  if (existsOnDisk) {
    let realCandidate: string
    try {
      realCandidate = realpathSync(candidate)
    } catch {
      throw new ProjectPathError('EACCES', `Unresolvable or broken symlink: ${relPath}`)
    }
    if (!isPathInsideRoot(realRoot, realCandidate)) {
      throw new ProjectPathError('EACCES', `Symlink escapes project root: ${relPath}`)
    }
    return candidate
  }

  if (options?.mustExist) {
    throw new ProjectPathError('ENOENT', `Path does not exist in project: ${relPath}`)
  }

  // Verify the nearest existing ancestor does not symlink outside the project.
  let ancestor = path.dirname(candidate)
  while (isPathInsideRoot(realRoot, ancestor)) {
    try {
      const realAncestor = realpathSync(ancestor)
      if (!isPathInsideRoot(realRoot, realAncestor)) {
        throw new ProjectPathError('EACCES', `Ancestor symlink escapes project root: ${relPath}`)
      }
      break
    } catch (err: unknown) {
      if (err instanceof ProjectPathError) {
        throw err
      }
      if (getNodeErrorCode(err) !== 'ENOENT') {
        throw err
      }
      if (ancestor === realRoot) {
        break
      }
      const parent = path.dirname(ancestor)
      if (parent === ancestor) {
        break
      }
      ancestor = parent
    }
  }

  return candidate
}

/**
 * Returns true if `absPath` is a symlink that is broken or resolves outside `realProjectRoot`.
 */
export function isSymlinkEscapingProject(realProjectRoot: string, absPath: string): boolean {
  try {
    const stat = lstatSync(absPath)
    if (!stat.isSymbolicLink()) {
      return false
    }
    const realTarget = realpathSync(absPath)
    return !isPathInsideRoot(realProjectRoot, realTarget)
  } catch {
    return true
  }
}

/** Converts an absolute path inside `realProjectRoot` to a project-relative POSIX path, or null if outside. */
export function toProjectRelPath(realProjectRoot: string, absPath: string): string | null {
  if (!isPathInsideRoot(realProjectRoot, absPath)) {
    return null
  }
  const rel = path.relative(realProjectRoot, absPath)
  if (rel === '') {
    return ''
  }
  return rel.split(path.sep).join('/')
}

/** Builds a `piframe-asset://project/...` URL for a project-relative POSIX path. */
export function toAssetUrl(relPath: string): string {
  const normalized = normalizeRelPath(relPath)
  const encoded = normalized
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `${PIFRAME_ASSET_SCHEME}://${PIFRAME_ASSET_HOST}/${encoded}`
}

/** Returns true iff `fileName` is a safe single-segment chat-media filename (`<id>.<ext>`). */
export function isValidChatMediaFileName(fileName: string): boolean {
  return typeof fileName === 'string' && CHAT_MEDIA_FILENAME_RE.test(fileName)
}

/** Builds a `piframe-asset://chat-media/<fileName>` URL for a staged chat attachment. */
export function toChatMediaUrl(fileName: string): string {
  if (!isValidChatMediaFileName(fileName)) {
    throw new ProjectPathError('EINVAL', `Invalid chat media filename: ${fileName}`)
  }
  return `${PIFRAME_ASSET_SCHEME}://${PIFRAME_CHAT_MEDIA_HOST}/${encodeURIComponent(fileName)}`
}

/**
 * Parses a `piframe-asset://chat-media/<fileName>` URL back to a validated single-segment filename.
 * Returns null if malformed, wrong scheme/host, or containing path separators/traversal.
 */
export function fromChatMediaUrl(rawUrl: string): string | null {
  const schemePrefix = `${PIFRAME_ASSET_SCHEME}://${PIFRAME_CHAT_MEDIA_HOST}/`
  if (rawUrl.toLowerCase().startsWith(schemePrefix)) {
    const rawAfterHost = rawUrl.slice(schemePrefix.length).split(/[?#]/)[0] ?? ''
    if (rawAfterHost.length === 0 || rawAfterHost.includes('/')) {
      return null
    }
    let decodedRaw: string
    try {
      decodedRaw = decodeURIComponent(rawAfterHost)
    } catch {
      return null
    }
    if (
      decodedRaw === '..' ||
      decodedRaw === '.' ||
      decodedRaw.includes('/') ||
      decodedRaw.includes('\\') ||
      decodedRaw.includes('\0')
    ) {
      return null
    }
  }

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return null
  }
  if (parsed.protocol !== `${PIFRAME_ASSET_SCHEME}:` || parsed.hostname !== PIFRAME_CHAT_MEDIA_HOST) {
    return null
  }
  const rawPathname = parsed.pathname.replace(/^\/+/, '')
  if (rawPathname.length === 0 || rawPathname.includes('/')) {
    return null
  }
  let decoded: string
  try {
    decoded = decodeURIComponent(rawPathname)
  } catch {
    return null
  }
  return isValidChatMediaFileName(decoded) ? decoded : null
}

/**
 * Parses a `piframe-asset://project/...` URL back to a validated project-relative POSIX path.
 * Returns null if malformed, wrong scheme/host, or containing path traversal.
 */
export function fromAssetUrl(rawUrl: string): string | null {
  const schemePrefix = `${PIFRAME_ASSET_SCHEME}://${PIFRAME_ASSET_HOST}/`
  if (rawUrl.toLowerCase().startsWith(schemePrefix)) {
    const rawAfterHost = rawUrl.slice(schemePrefix.length).split(/[?#]/)[0] ?? ''
    for (const rawSeg of rawAfterHost.split('/')) {
      let decodedRaw: string
      try {
        decodedRaw = decodeURIComponent(rawSeg)
      } catch {
        return null
      }
      if (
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
    parsed = new URL(rawUrl)
  } catch {
    return null
  }

  if (parsed.protocol !== `${PIFRAME_ASSET_SCHEME}:` || parsed.hostname !== PIFRAME_ASSET_HOST) {
    return null
  }

  const rawPathname = parsed.pathname.replace(/^\/+/, '')
  if (rawPathname.length === 0) {
    return null
  }

  const decodedSegments: string[] = []
  for (const segment of rawPathname.split('/')) {
    let decoded: string
    try {
      decoded = decodeURIComponent(segment)
    } catch {
      return null
    }
    if (decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0') || decoded === '..') {
      return null
    }
    decodedSegments.push(decoded)
  }

  try {
    return normalizeRelPath(decodedSegments.join('/'))
  } catch {
    return null
  }
}
