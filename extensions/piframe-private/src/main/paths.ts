/**
 * Strict vault path validation, symlink containment, SHA-256 hashing, and atomic file writes
 * for `piframe-private`.
 */

import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'

export const PI_DIR = '.pi'
export const PIFRAME_DIR = '.piframe'
export const RESERVED_DIRS = new Set<string>([PI_DIR, PIFRAME_DIR])
export const TEMP_FILE_SUFFIX = '.piframe.tmp'
export const PIFRAME_FILE_LAYER_LOCKED_PREFIX = 'PIFRAME_FILE_LAYER_LOCKED:'

export class VaultPathError extends Error {
  readonly code: 'EINVAL' | 'EACCES' | 'ENOENT'

  constructor(code: 'EINVAL' | 'EACCES' | 'ENOENT', message: string) {
    super(message)
    this.name = 'VaultPathError'
    this.code = code
  }
}

export class VaultFileLayerLockedError extends Error {
  readonly code = 'ELOCKED'

  constructor(message = 'Vault private files are locked. Unlock the vault to continue.') {
    super(
      message.startsWith(PIFRAME_FILE_LAYER_LOCKED_PREFIX)
        ? message
        : `${PIFRAME_FILE_LAYER_LOCKED_PREFIX} ${message}`
    )
    this.name = 'VaultFileLayerLockedError'
  }
}

export function getFileExtension(filename: string): string {
  const base = path.posix.basename(filename)
  const dotIdx = base.lastIndexOf('.')
  if (dotIdx <= 0 || dotIdx === base.length - 1) return ''
  return base.slice(dotIdx + 1).toLowerCase()
}

export function computeSha256(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

export function normalizeRelPath(rawPath: string, options?: { allowEmpty?: boolean }): string {
  if (typeof rawPath !== 'string') {
    throw new VaultPathError('EINVAL', 'Path must be a string.')
  }
  if (rawPath.includes('\0')) {
    throw new VaultPathError('EINVAL', 'Path must not contain NUL bytes.')
  }
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) {
    if (options?.allowEmpty) return ''
    throw new VaultPathError('EINVAL', 'Path must not be empty.')
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new VaultPathError('EINVAL', `Absolute paths are not allowed: ${rawPath}`)
  }
  const segments: string[] = []
  for (const segment of trimmed.replaceAll('\\', '/').split('/')) {
    if (segment === '' || segment === '.') continue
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

export function validateEntryName(name: string): string {
  if (typeof name !== 'string') {
    throw new VaultPathError('EINVAL', 'Name must be a string.')
  }
  if (name.includes('\0')) {
    throw new VaultPathError('EINVAL', 'Name must not contain NUL bytes.')
  }
  const trimmed = name.trim()
  if (trimmed.length === 0 || trimmed === '.' || trimmed === '..') {
    throw new VaultPathError('EINVAL', `Invalid entry name: ${name}`)
  }
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    throw new VaultPathError('EINVAL', `Entry name must not contain path separators: ${name}`)
  }
  if (RESERVED_DIRS.has(trimmed)) {
    throw new VaultPathError('EACCES', `Reserved entry name: ${trimmed}`)
  }
  return trimmed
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
  if (relative === '') return true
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
  options?: { allowEmpty?: boolean; mustExist?: boolean }
): string {
  const normalized = normalizeRelPath(relPath, { allowEmpty: options?.allowEmpty })
  if (normalized.length > 0 && isInsideReservedDir(normalized)) {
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
  } catch (err) {
    if (getNodeErrorCode(err) !== 'ENOENT') throw err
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
    } catch (err) {
      if (err instanceof VaultPathError) throw err
      if (getNodeErrorCode(err) !== 'ENOENT') throw err
      if (ancestor === realRoot) break
      const parent = path.dirname(ancestor)
      if (parent === ancestor) break
      ancestor = parent
    }
  }

  return candidate
}

export function isExtensionDataPath(relPath: string): boolean {
  const parts = relPath.split('/')
  if (parts.length < 4) return false
  const [root, tier, extId] = parts
  if (!extId || extId === '.' || extId === '..') return false
  if (root === PI_DIR && tier === 'piframe-extension-data') return true
  if (root === PIFRAME_DIR && tier === 'extension-data') return true
  return false
}

/**
 * Resolves a vault-relative file path strictly inside its intended extension-data directory
 * (`.pi/piframe-extension-data/<extId>/...` or `.piframe/extension-data/<extId>/...`)
 * with full canonical containment of the target path and its closest existing ancestor.
 */
export function resolveExtensionDataPath(
  vaultPath: string,
  relPath: string,
  options?: { mustExist?: boolean }
): { normalized: string; absPath: string } {
  const normalized = normalizeRelPath(relPath)
  if (!isExtensionDataPath(normalized)) {
    throw new VaultPathError(
      'EACCES',
      `Path must be inside .pi/piframe-extension-data/<ext>/ or .piframe/extension-data/<ext>/: ${relPath}`
    )
  }

  const realRoot = realpathSync(vaultPath)
  const parts = normalized.split('/')
  const [rootDir, tierDir, extId] = parts as [string, string, string]
  const expectedExtRoot = path.resolve(realRoot, rootDir, tierDir, extId)

  // Verify no existing prefix segment up to `<vault>/<root>/<tier>/<extId>` is a symlink
  // or resolves outside its exact canonical location.
  let prefixPath = realRoot
  for (const seg of [rootDir, tierDir, extId]) {
    prefixPath = path.join(prefixPath, seg)
    let prefixStat
    try {
      prefixStat = lstatSync(prefixPath)
    } catch (err) {
      if (getNodeErrorCode(err) === 'ENOENT') {
        break
      }
      throw err
    }
    if (prefixStat.isSymbolicLink()) {
      throw new VaultPathError(
        'EACCES',
        `Extension-data directory must not be a symlink: ${relPath}`
      )
    }
    let realPrefix: string
    try {
      realPrefix = realpathSync(prefixPath)
    } catch {
      throw new VaultPathError('EACCES', `Unresolvable extension-data directory: ${relPath}`)
    }
    if (realPrefix !== prefixPath) {
      throw new VaultPathError(
        'EACCES',
        `Extension-data directory resolves outside canonical root: ${relPath}`
      )
    }
  }

  const candidate = path.resolve(realRoot, normalized)
  if (!isPathInsideRoot(expectedExtRoot, candidate) || candidate === expectedExtRoot) {
    throw new VaultPathError('EACCES', `Path escapes extension-data root: ${relPath}`)
  }

  let existsOnDisk = false
  try {
    lstatSync(candidate)
    existsOnDisk = true
  } catch (err) {
    if (getNodeErrorCode(err) !== 'ENOENT') throw err
  }

  if (existsOnDisk) {
    let realCandidate: string
    try {
      realCandidate = realpathSync(candidate)
    } catch {
      throw new VaultPathError('EACCES', `Unresolvable or broken symlink: ${relPath}`)
    }
    if (!isPathInsideRoot(expectedExtRoot, realCandidate) || realCandidate === expectedExtRoot) {
      throw new VaultPathError('EACCES', `Symlink escapes extension-data root: ${relPath}`)
    }
    return { normalized, absPath: realCandidate }
  }

  if (options?.mustExist) {
    throw new VaultPathError('ENOENT', `Path does not exist in vault: ${relPath}`)
  }

  const extRootExists = existsSync(expectedExtRoot)
  let ancestor = path.dirname(candidate)
  let canonicalAbs = candidate
  while (isPathInsideRoot(realRoot, ancestor)) {
    try {
      const realAncestor = realpathSync(ancestor)
      if (!isPathInsideRoot(realRoot, realAncestor)) {
        throw new VaultPathError('EACCES', `Ancestor symlink escapes vault root: ${relPath}`)
      }
      if (extRootExists && !isPathInsideRoot(expectedExtRoot, realAncestor)) {
        throw new VaultPathError(
          'EACCES',
          `Ancestor symlink escapes extension-data root: ${relPath}`
        )
      }
      const tail = path.relative(ancestor, candidate)
      canonicalAbs = tail ? path.join(realAncestor, tail) : realAncestor
      if (!isPathInsideRoot(expectedExtRoot, canonicalAbs) || canonicalAbs === expectedExtRoot) {
        throw new VaultPathError('EACCES', `Resolved path escapes extension-data root: ${relPath}`)
      }
      break
    } catch (err) {
      if (err instanceof VaultPathError) throw err
      if (getNodeErrorCode(err) !== 'ENOENT') throw err
      if (ancestor === realRoot) break
      const parent = path.dirname(ancestor)
      if (parent === ancestor) break
      ancestor = parent
    }
  }

  return { normalized, absPath: canonicalAbs }
}

export function isSymlinkEscapingVault(realRoot: string, absPath: string): boolean {
  try {
    const stat = lstatSync(absPath)
    if (!stat.isSymbolicLink()) return false
    const realTarget = realpathSync(absPath)
    return !isPathInsideRoot(realRoot, realTarget)
  } catch {
    return true
  }
}

export function atomicWriteBytes(absPath: string, data: Uint8Array | string): void {
  const dir = path.dirname(absPath)
  const base = path.basename(absPath)
  const tmpPath = path.join(dir, `.${base}.${randomUUID()}${TEMP_FILE_SUFFIX}`)
  try {
    writeFileSync(tmpPath, data, { flag: 'wx' })
    renameSync(tmpPath, absPath)
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath)
    } catch {
      // Best-effort cleanup.
    }
    throw err
  }
}
