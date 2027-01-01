/**
 * Strict project path validation, canonicalization, and symlink escape protection.
 * Rejects traversal (`..`), absolute paths, Windows drive prefixes, NUL bytes,
 * `.pi` and `.piframe` access, and symlinks resolving outside `projectPath`.
 */

import { lstatSync, realpathSync } from 'node:fs'
import path from 'node:path'

export const PI_DIR = '.pi'
export const PIFRAME_DIR = '.piframe'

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
  allowPiDir?: boolean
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

/** Returns true if the normalized relative path is `.pi` or inside `.pi/`. */
export function isInsidePiDir(relPath: string): boolean {
  return relPath === PI_DIR || relPath.startsWith(`${PI_DIR}/`)
}

/** Returns true if the normalized relative path is `.piframe` or inside `.piframe/`. */
export function isInsidePiframeDir(relPath: string): boolean {
  return relPath === PIFRAME_DIR || relPath.startsWith(`${PIFRAME_DIR}/`)
}

/** Returns true if the normalized relative path is inside `.pi/` or `.piframe/`. */
export function isInsideReservedDir(relPath: string): boolean {
  return isInsidePiDir(relPath) || isInsidePiframeDir(relPath)
}

/** Returns true if `candidate` equals `realRoot` or is strictly inside `realRoot`. */
export function isPathInsideRoot(realRoot: string, candidate: string): boolean {
  const relative = path.relative(realRoot, candidate)
  if (relative === '') {
    return true
  }
  return !relative.startsWith('..') && !path.isAbsolute(relative)
}

/** Resolves the canonical filesystem path of the project root. */
export function getRealProjectRoot(projectPath: string): string {
  if (typeof projectPath !== 'string' || projectPath.trim().length === 0) {
    throw new ProjectPathError('ENOENT', 'No project is currently open.')
  }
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
 * enforcing lexical containment, `.pi/` and `.piframe/` protection, and `fs.realpathSync` symlink checks.
 */
export function resolveProjectPath(
  projectPath: string,
  relPath: string,
  options?: ResolveProjectPathOptions
): string {
  const normalized = normalizeRelPath(relPath, { allowEmpty: options?.allowEmpty })
  if (!options?.allowPiDir && normalized.length > 0 && isInsideReservedDir(normalized)) {
    const blocked = isInsidePiframeDir(normalized) ? PIFRAME_DIR : PI_DIR
    throw new ProjectPathError('EACCES', `Access to ${blocked} is not allowed: ${relPath}`)
  }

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
