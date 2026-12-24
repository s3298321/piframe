/**
 * Strict vault path validation and canonicalization for `piframe-notebook` backend RPCs.
 * Rejects NUL bytes, absolute paths, `..` traversal, `.pi/` and `.piframe/` paths, and escaping symlinks.
 */

import { lstatSync, realpathSync } from 'node:fs'
import path from 'node:path'

export const PI_DIR = '.pi'
export const PIFRAME_DIR = '.piframe'

export type VaultPathErrorCode = 'EINVAL' | 'EACCES' | 'ENOENT'

export class VaultPathError extends Error {
  readonly code: VaultPathErrorCode

  constructor(code: VaultPathErrorCode, message: string) {
    super(message)
    this.name = 'VaultPathError'
    this.code = code
  }
}

export interface NormalizeRelPathOptions {
  allowEmpty?: boolean
}

export interface ResolveVaultPathOptions {
  allowEmpty?: boolean
  allowPiDir?: boolean
  mustExist?: boolean
}

export function normalizeRelPath(rawPath: string, options?: NormalizeRelPathOptions): string {
  if (typeof rawPath !== 'string') {
    throw new VaultPathError('EINVAL', 'Path must be a string.')
  }
  if (rawPath.includes('\0')) {
    throw new VaultPathError('EINVAL', 'Path must not contain NUL bytes.')
  }

  const trimmed = rawPath.trim()
  if (trimmed.length === 0) {
    if (options?.allowEmpty) {
      return ''
    }
    throw new VaultPathError('EINVAL', 'Path must not be empty.')
  }

  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new VaultPathError('EINVAL', `Absolute paths are not allowed: ${rawPath}`)
  }

  const posixRaw = trimmed.replaceAll('\\', '/')
  const rawSegments = posixRaw.split('/')
  const segments: string[] = []

  for (const segment of rawSegments) {
    if (segment === '' || segment === '.') {
      continue
    }
    if (segment === '..') {
      throw new VaultPathError('EINVAL', `Path traversal is not allowed: ${rawPath}`)
    }
    segments.push(segment)
  }

  const normalized = segments.join('/')
  if (normalized.length === 0 && !options?.allowEmpty) {
    throw new VaultPathError('EINVAL', `Path must not resolve to empty: ${rawPath}`)
  }

  return normalized
}

export function isInsidePiDir(relPath: string): boolean {
  return relPath === PI_DIR || relPath.startsWith(`${PI_DIR}/`)
}

export function isInsidePiframeDir(relPath: string): boolean {
  return relPath === PIFRAME_DIR || relPath.startsWith(`${PIFRAME_DIR}/`)
}

export function isInsideReservedDir(relPath: string): boolean {
  return isInsidePiDir(relPath) || isInsidePiframeDir(relPath)
}

export function isPathInsideRoot(realRoot: string, candidate: string): boolean {
  const relative = path.relative(realRoot, candidate)
  if (relative === '') {
    return true
  }
  return !relative.startsWith('..') && !path.isAbsolute(relative)
}

function getNodeErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

export function resolveVaultPath(
  vaultPath: string,
  relPath: string,
  options?: ResolveVaultPathOptions
): string {
  const normalized = normalizeRelPath(relPath, { allowEmpty: options?.allowEmpty })
  if (!options?.allowPiDir && normalized.length > 0 && isInsideReservedDir(normalized)) {
    const blocked = isInsidePiframeDir(normalized) ? PIFRAME_DIR : PI_DIR
    throw new VaultPathError('EACCES', `Access to ${blocked} is not allowed: ${relPath}`)
  }

  const realRoot = realpathSync(vaultPath)
  const candidate = normalized.length > 0 ? path.resolve(realRoot, normalized) : realRoot

  if (!isPathInsideRoot(realRoot, candidate)) {
    throw new VaultPathError('EACCES', `Path escapes vault root: ${relPath}`)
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
      throw new VaultPathError('EACCES', `Unresolvable or broken symlink: ${relPath}`)
    }
    if (!isPathInsideRoot(realRoot, realCandidate)) {
      throw new VaultPathError('EACCES', `Symlink escapes vault root: ${relPath}`)
    }
    return candidate
  }

  if (options?.mustExist) {
    throw new VaultPathError('ENOENT', `Path does not exist in vault: ${relPath}`)
  }

  let ancestor = path.dirname(candidate)
  while (isPathInsideRoot(realRoot, ancestor)) {
    try {
      const realAncestor = realpathSync(ancestor)
      if (!isPathInsideRoot(realRoot, realAncestor)) {
        throw new VaultPathError('EACCES', `Ancestor symlink escapes vault root: ${relPath}`)
      }
      break
    } catch (err: unknown) {
      if (err instanceof VaultPathError) {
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
