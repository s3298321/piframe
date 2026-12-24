/**
 * Strict vault path validation, canonicalization, and symlink escape protection.
 * Rejects traversal (`..`), absolute paths, Windows drive prefixes, NUL bytes,
 * `.pi` and `.piframe` access, and symlinks resolving outside `vaultPath`.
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

/**
 * Validates and canonicalizes a vault-relative POSIX path.
 * Rejects NUL bytes, absolute paths, Windows drive prefixes, and `..` traversal.
 */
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

/** Resolves the canonical filesystem path of the vault root. */
export function getRealVaultRoot(vaultPath: string): string {
  if (typeof vaultPath !== 'string' || vaultPath.trim().length === 0) {
    throw new VaultPathError('ENOENT', 'No vault is currently open.')
  }
  return realpathSync(vaultPath)
}

function getNodeErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

/**
 * Resolves a vault-relative path to a canonical absolute path inside `vaultPath`,
 * enforcing lexical containment, `.pi/` and `.piframe/` protection, and `fs.realpathSync` symlink checks.
 */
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

  const realRoot = getRealVaultRoot(vaultPath)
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

  // Verify the nearest existing ancestor does not symlink outside the vault.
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
