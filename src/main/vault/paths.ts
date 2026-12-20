/**
 * Strict vault path validation, canonicalization, symlink escape checks,
 * hidden system entry rules, and piframe-asset URL helpers.
 */

import { lstatSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'

export const PIFRAME_DIR = '.piframe'
export const PIFRAME_CHAT_MEDIA_DIR = '.piframe/chat-media'
export const PIFRAME_ASSET_SCHEME = 'piframe-asset'
export const PIFRAME_ASSET_HOST = 'vault'
export const PIFRAME_CHAT_MEDIA_HOST = 'chat-media'

const CHAT_MEDIA_FILENAME_RE = /^[a-zA-Z0-9_-]+\.[a-z0-9]{2,6}$/

const SYSTEM_HIDDEN_SEGMENTS = new Set<string>(['.piframe', '.DS_Store', '.git'])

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
  allowPiframe?: boolean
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

/**
 * Normalizes a configured assetsDir setting, rejecting traversal or `.piframe`.
 */
export function normalizeAssetsDir(rawAssetsDir: string): string {
  const normalized = normalizeRelPath(rawAssetsDir)
  if (isInsidePiframeDir(normalized)) {
    throw new VaultPathError('EACCES', 'assetsDir cannot point inside .piframe.')
  }
  return normalized
}

/**
 * Validates a single file or folder name for create/rename operations.
 */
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
  if (trimmed === PIFRAME_DIR) {
    throw new VaultPathError('EACCES', `Reserved entry name: ${PIFRAME_DIR}`)
  }
  return trimmed
}

/** Returns true if the normalized relative path is `.piframe` or inside `.piframe/`. */
export function isInsidePiframeDir(relPath: string): boolean {
  return relPath === PIFRAME_DIR || relPath.startsWith(`${PIFRAME_DIR}/`)
}

/** Returns true if `candidate` equals `realRoot` or is strictly inside `realRoot`. */
export function isPathInsideRoot(realRoot: string, candidate: string): boolean {
  const relative = path.relative(realRoot, candidate)
  if (relative === '') {
    return true
  }
  return !relative.startsWith('..') && !path.isAbsolute(relative)
}

/** Resolves the canonical filesystem path of the vault root (resolving OS symlinks such as /var -> /private/var). */
export function getRealVaultRoot(vaultPath: string): string {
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
 * enforcing lexical containment, `.piframe/` protection, and `fs.realpathSync` symlink checks.
 */
export function resolveVaultPath(
  vaultPath: string,
  relPath: string,
  options?: ResolveVaultPathOptions
): string {
  const normalized = normalizeRelPath(relPath, { allowEmpty: options?.allowEmpty })
  if (!options?.allowPiframe && normalized.length > 0 && isInsidePiframeDir(normalized)) {
    throw new VaultPathError('EACCES', `Access to ${PIFRAME_DIR} is not allowed: ${relPath}`)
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

/**
 * Returns true if `absPath` is a symlink that is broken or resolves outside `realVaultRoot`.
 */
export function isSymlinkEscapingVault(realVaultRoot: string, absPath: string): boolean {
  try {
    const stat = lstatSync(absPath)
    if (!stat.isSymbolicLink()) {
      return false
    }
    const realTarget = realpathSync(absPath)
    return !isPathInsideRoot(realVaultRoot, realTarget)
  } catch {
    return true
  }
}

/**
 * Returns true for entries hidden from the vault tree UI:
 * - `.piframe`, `.DS_Store`, `.git` anywhere in the path
 * - `assetsDir` (and its contents) ONLY when its top-level folder name starts with `.`
 */
export function isHiddenSystemEntry(relPath: string, assetsDir: string): boolean {
  const normalized = normalizeRelPath(relPath, { allowEmpty: true })
  if (normalized.length === 0) {
    return false
  }

  const segments = normalized.split('/')
  for (const segment of segments) {
    if (SYSTEM_HIDDEN_SEGMENTS.has(segment)) {
      return true
    }
  }

  let normalizedAssetsDir: string
  try {
    normalizedAssetsDir = normalizeRelPath(assetsDir)
  } catch {
    return false
  }

  const topAssetsSegment = normalizedAssetsDir.split('/')[0] ?? ''
  if (topAssetsSegment.startsWith('.')) {
    if (
      normalized === normalizedAssetsDir ||
      normalized.startsWith(`${normalizedAssetsDir}/`) ||
      normalized === topAssetsSegment ||
      normalized.startsWith(`${topAssetsSegment}/`)
    ) {
      return true
    }
  }

  return false
}

/**
 * Returns true if `dirAbsPath` is a Python virtual environment root (contains a `pyvenv.cfg` file).
 */
export function isPythonVenvDir(dirAbsPath: string): boolean {
  try {
    return statSync(path.join(dirAbsPath, 'pyvenv.cfg')).isFile()
  } catch {
    return false
  }
}

/**
 * Returns true if `relPath` is a Python virtual environment directory or lies inside one
 * under `realVaultRoot` (detected via `pyvenv.cfg` at any directory prefix).
 */
export function isInsidePythonVenv(realVaultRoot: string, relPath: string): boolean {
  const normalized = normalizeRelPath(relPath, { allowEmpty: true })
  if (normalized.length === 0) {
    return false
  }
  const segments = normalized.split('/')
  let current = realVaultRoot
  for (const segment of segments) {
    current = path.join(current, segment)
    if (isPythonVenvDir(current)) {
      return true
    }
  }
  return false
}

/** Converts an absolute path inside `realVaultRoot` to a vault-relative POSIX path, or null if outside. */
export function toVaultRelPath(realVaultRoot: string, absPath: string): string | null {
  if (!isPathInsideRoot(realVaultRoot, absPath)) {
    return null
  }
  const rel = path.relative(realVaultRoot, absPath)
  if (rel === '') {
    return ''
  }
  return rel.split(path.sep).join('/')
}

/** Builds a `piframe-asset://vault/...` URL for a vault-relative POSIX path. */
export function toAssetUrl(relPath: string): string {
  const normalized = normalizeRelPath(relPath)
  if (isInsidePiframeDir(normalized)) {
    throw new VaultPathError('EACCES', `Cannot create asset URL for ${PIFRAME_DIR} path: ${relPath}`)
  }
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

/** Builds a `piframe-asset://chat-media/<fileName>` URL for a chat attachment stored in `.piframe/chat-media/`. */
export function toChatMediaUrl(fileName: string): string {
  if (!isValidChatMediaFileName(fileName)) {
    throw new VaultPathError('EINVAL', `Invalid chat media filename: ${fileName}`)
  }
  return `${PIFRAME_ASSET_SCHEME}://${PIFRAME_CHAT_MEDIA_HOST}/${encodeURIComponent(fileName)}`
}

/**
 * Parses a `piframe-asset://chat-media/<fileName>` URL back to a validated single-segment filename.
 * Returns null if malformed, wrong scheme/host, or containing path separators/traversal.
 */
export function fromChatMediaUrl(rawUrl: string): string | null {
  // Check raw path segments BEFORE WHATWG URL collapses `..` / `%2e%2e` dot-segments.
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
 * Parses a `piframe-asset://vault/...` URL back to a validated vault-relative POSIX path.
 * Returns null if malformed, wrong scheme/host, traversal, or inside `.piframe/`.
 */
export function fromAssetUrl(rawUrl: string): string | null {
  // Check raw path segments BEFORE WHATWG URL collapses `..` / `%2e%2e` dot-segments.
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
    const normalized = normalizeRelPath(decodedSegments.join('/'))
    if (isInsidePiframeDir(normalized)) {
      return null
    }
    return normalized
  } catch {
    return null
  }
}
