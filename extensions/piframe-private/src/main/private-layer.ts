/**
 * `PrivateFileLayer` — implements `VaultFileLayerRegistration` for post-quantum
 * per-file encryption (`.pifenc`), folder privacy markers (`.pifprivate`), and
 * vault-level key wrapping (`.piflock-vault`).
 *
 * Key isolation:
 * - The unwrapped 256-bit Vault Master Key (VMK) is kept exclusively inside a private
 *   instance field and zeroed via `vmk.fill(0)` on `lock()`, `onVaultClosed()`, and `dispose()`.
 * - Decrypted file bytes are never cached across calls and never written to temp files on disk.
 */

import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync
} from 'node:fs'
import path from 'node:path'
import type {
  FileBinaryWriteResult,
  FileBytesResult,
  FileLayerActionResult,
  FileStatResult,
  FileTextResult,
  FileTreeContextAction,
  FileWriteContext,
  FileWriteResult,
  PrivateRpcStatus,
  VaultFileLayerAssetResult,
  VaultFileLayerRegistration,
  VaultFileLayerStatusSnapshot,
  VaultTreeNode
} from '../shared/types'
import {
  ALGORITHM_SUMMARY,
  createVaultKeyHeader,
  decryptFileEnvelope,
  DEFAULT_SCRYPT_PARAMS,
  encryptFileEnvelope,
  parseVaultKeyHeader,
  rewrapVaultKeyHeader,
  type ScryptParams,
  unwrapVaultKeyHeader,
  zeroBuffer
} from './crypto'
import {
  atomicWriteBytes,
  computeSha256,
  getFileExtension,
  isInsidePiframeDir,
  isInsideReservedDir,
  isSymlinkEscapingVault,
  normalizeRelPath,
  PI_DIR,
  PIFRAME_DIR,
  RESERVED_DIRS,
  resolveExtensionDataPath,
  resolveVaultPath,
  TEMP_FILE_SUFFIX,
  validateEntryName,
  VaultFileLayerLockedError,
  VaultPathError
} from './paths'

function isSameFileOnDisk(pathA: string, pathB: string): boolean {
  if (pathA === pathB) return true
  try {
    const statA = statSync(pathA, { bigint: true })
    const statB = statSync(pathB, { bigint: true })
    return statA.dev === statB.dev && statA.ino === statB.ino
  } catch {
    return false
  }
}

export const ENC_SUFFIX = '.pifenc'
export const VAULT_KEY_FILE = '.piflock-vault'
export const FOLDER_MARKER_FILE = '.pifprivate'

const FOLDER_MARKER_CONTENT = `${JSON.stringify(
  { format: 'piframe-private-folder', version: 1 },
  null,
  2
)}\n`

export const ACTION_MAKE_FILE_PRIVATE = 'make-file-private'
export const ACTION_MAKE_FILE_PUBLIC = 'make-file-public'
export const ACTION_MAKE_FOLDER_PRIVATE = 'make-folder-private'
export const ACTION_MAKE_FOLDER_PUBLIC = 'make-folder-public'

const SKIP_DIRS = new Set<string>([PI_DIR, PIFRAME_DIR])
const RESERVED_DIR_PRIVATE_FORBIDDEN_MSG = `Files and folders inside ${PI_DIR} or ${PIFRAME_DIR} cannot be made private.`
const MARKDOWN_EXTENSIONS = new Set<string>(['md', 'markdown', 'mdx', 'mkd', 'mdown'])

function isMarkdownPath(relPath: string): boolean {
  return MARKDOWN_EXTENSIONS.has(getFileExtension(path.posix.basename(relPath)))
}

function stripFencedCodeBlocks(markdown: string): string {
  const lines = markdown.split(/\r?\n/)
  const out: string[] = []
  let activeFence: { char: '`' | '~'; len: number } | null = null
  for (const line of lines) {
    const trimmed = line.trimStart()
    if (!activeFence) {
      const m = /^(`{3,}|~{3,})/.exec(trimmed)
      if (m) {
        activeFence = { char: m[1]![0] as '`' | '~', len: m[1]!.length }
        continue
      }
      out.push(line)
    } else {
      const closeRe = activeFence.char === '`' ? /^`{3,}\s*$/ : /^~{3,}\s*$/
      if (closeRe.test(trimmed) && trimmed.trim().length >= activeFence.len) {
        activeFence = null
      }
    }
  }
  return out.join('\n')
}

function resolveLocalEmbedTarget(mdLogicalRelPath: string, rawTarget: string): string | null {
  let target = rawTarget.trim()
  if (!target) return null
  if (target.startsWith('<') && target.endsWith('>')) {
    target = target.slice(1, -1).trim()
  } else {
    // Strip optional title suffix: `path "title"` or `path 'title'`
    const wsIdx = target.search(/\s/)
    if (wsIdx > 0) {
      target = target.slice(0, wsIdx)
    }
  }
  // Strip query string / fragment
  const clean = target.split(/[?#]/)[0]?.trim() ?? ''
  if (!clean) return null
  // Ignore remote/scheme/absolute URLs
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean) || clean.startsWith('/') || clean.startsWith('\\')) {
    return null
  }
  let decoded = clean
  try {
    decoded = decodeURIComponent(clean)
  } catch {
    decoded = clean
  }
  const mdDir = path.posix.dirname(mdLogicalRelPath)
  const joined = mdDir === '.' ? decoded : `${mdDir}/${decoded}`
  const normalizedPosix = path.posix.normalize(joined.replaceAll('\\', '/'))
  if (
    !normalizedPosix ||
    normalizedPosix === '.' ||
    normalizedPosix === '..' ||
    normalizedPosix.startsWith('../') ||
    normalizedPosix.startsWith('/')
  ) {
    return null
  }
  try {
    const safe = normalizeRelPath(normalizedPosix)
    // Never treat sibling Markdown notes or system dirs as embedded attachments
    if (isMarkdownPath(safe)) return null
    const firstSeg = safe.split('/')[0] ?? ''
    if (SKIP_DIRS.has(firstSeg)) return null
    return safe
  } catch {
    return null
  }
}

/**
 * Extracts deduplicated vault-relative paths of local embedded assets (`![...](...)` and
 * `<img src="...">`) referenced by a Markdown document (ignoring fenced code blocks and remote URLs).
 */
export function extractMarkdownLocalEmbeds(
  markdownText: string,
  mdLogicalRelPath: string
): string[] {
  const body = stripFencedCodeBlocks(markdownText)
  const found = new Set<string>()

  // Standard Markdown embeds: ![alt](target) — supports one level of balanced parentheses in filenames
  const mdEmbedRe = /!\[[^\]]*\]\((<[^>]+>|(?:[^()\s]|\([^()\s]*\))+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/g
  let match: RegExpExecArray | null
  while ((match = mdEmbedRe.exec(body)) !== null) {
    const resolved = resolveLocalEmbedTarget(mdLogicalRelPath, match[1] ?? '')
    if (resolved) found.add(resolved)
  }

  // HTML <img src="..."> tags
  const imgTagRe = /<img\b[^>]*\bsrc=(?:"([^"]+)"|'([^']+)')/gi
  while ((match = imgTagRe.exec(body)) !== null) {
    const resolved = resolveLocalEmbedTarget(mdLogicalRelPath, match[1] ?? match[2] ?? '')
    if (resolved) found.add(resolved)
  }

  return [...found]
}

export interface PrivateFileLayerOptions {
  /** Optional scrypt parameters override (primarily for fast automated tests). */
  kdfParams?: ScryptParams
}

function splitFileNameStemAndExt(fileName: string): { stem: string; ext: string } {
  const dotIdx = fileName.lastIndexOf('.')
  if (dotIdx <= 0 || dotIdx === fileName.length - 1) {
    return { stem: fileName, ext: '' }
  }
  return {
    stem: fileName.slice(0, dotIdx),
    ext: fileName.slice(dotIdx)
  }
}

const DUPLICATE_COPY_SUFFIX_RE = /^(.+?) - Copy(?: (\d+))?$/

function uniqueDuplicateName(
  baseName: string,
  isTaken: (candidate: string) => boolean,
  options?: { isFolder?: boolean }
): string {
  const safeBase = validateEntryName(baseName)
  const { stem, ext } = options?.isFolder
    ? { stem: safeBase, ext: '' }
    : splitFileNameStemAndExt(safeBase)
  const match = DUPLICATE_COPY_SUFFIX_RE.exec(stem)
  const hasCopySuffix = Boolean(match && match[1]!.trim().length > 0)
  const rootStem = hasCopySuffix ? match![1]! : stem

  let startCounter = 2
  if (hasCopySuffix) {
    const existingNum = match![2] ? Number.parseInt(match![2], 10) : 1
    startCounter = Number.isFinite(existingNum) && existingNum >= 1 ? existingNum + 1 : 2
  } else {
    const firstCandidate = `${rootStem} - Copy${ext}`
    if (!isTaken(firstCandidate)) {
      return firstCandidate
    }
  }

  for (let counter = startCounter; counter < 10_000; counter += 1) {
    const candidate = `${rootStem} - Copy ${counter}${ext}`
    if (!isTaken(candidate)) {
      return candidate
    }
  }
  return `${rootStem} - Copy ${randomUUID().slice(0, 8)}${ext}`
}

function compareTreeNodes(a: VaultTreeNode, b: VaultTreeNode): number {
  if (a.kind !== b.kind) {
    return a.kind === 'folder' ? -1 : 1
  }
  if (a.kind === 'file') {
    const stemCmp = splitFileNameStemAndExt(a.name).stem.localeCompare(
      splitFileNameStemAndExt(b.name).stem,
      undefined,
      { sensitivity: 'base', numeric: true }
    )
    if (stemCmp !== 0) return stemCmp
  }
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })
}

function isEncryptedFilename(name: string): boolean {
  return name.endsWith(ENC_SUFFIX) && name.length > ENC_SUFFIX.length
}

function stripEncSuffix(relOrName: string): string {
  return relOrName.slice(0, -ENC_SUFFIX.length)
}

function assertNotReservedName(name: string): void {
  if (name === VAULT_KEY_FILE || name === FOLDER_MARKER_FILE || name.endsWith(ENC_SUFFIX)) {
    throw new VaultPathError('EACCES', `Reserved private-file name: ${name}`)
  }
}

export class PrivateFileLayer implements VaultFileLayerRegistration {
  readonly id = 'private-files'
  readonly label = 'Private Files'

  private readonly kdfParams: ScryptParams
  private vmk: Buffer | null = null
  private unlockedVaultRoot: string | null = null
  private readonly listeners = new Set<() => void>()

  constructor(options?: PrivateFileLayerOptions) {
    this.kdfParams = options?.kdfParams ?? DEFAULT_SCRYPT_PARAMS
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        // Isolate listener failures.
      }
    }
  }

  private getVaultKeyAbsPath(vaultPath: string): string {
    return resolveVaultPath(vaultPath, VAULT_KEY_FILE)
  }

  private isInitialized(vaultPath: string): boolean {
    try {
      const keyAbs = this.getVaultKeyAbsPath(vaultPath)
      return existsSync(keyAbs) && statSync(keyAbs).isFile()
    } catch {
      return false
    }
  }

  private isUnlockedForVault(vaultPath: string): boolean {
    if (!this.vmk || !this.unlockedVaultRoot) return false
    try {
      return realpathSync(vaultPath) === this.unlockedVaultRoot
    } catch {
      return false
    }
  }

  private requireVmk(vaultPath: string): Buffer {
    if (!this.isUnlockedForVault(vaultPath) || !this.vmk) {
      throw new VaultFileLayerLockedError(
        'Vault private files are locked. Enter your vault password to access this file.'
      )
    }
    return this.vmk
  }

  private wipeKey(): void {
    if (this.vmk) {
      zeroBuffer(this.vmk)
      this.vmk = null
    }
    this.unlockedVaultRoot = null
  }

  lock(): void {
    const hadKey = this.vmk !== null
    this.wipeKey()
    if (hadKey) {
      this.emitChange()
    }
  }

  onVaultClosed(): void {
    this.wipeKey()
  }

  dispose(): void {
    this.wipeKey()
    this.listeners.clear()
  }

  // --- Password / Vault Key Lifecycle ---

  setupPassword(vaultPath: string, password: string): PrivateRpcStatus {
    const trimmed = typeof password === 'string' ? password : ''
    if (trimmed.length < 4) {
      throw new Error('Password must be at least 4 characters.')
    }
    const keyAbs = this.getVaultKeyAbsPath(vaultPath)
    if (existsSync(keyAbs)) {
      throw new Error('Vault password is already configured.')
    }
    const { header, vmk } = createVaultKeyHeader(trimmed, this.kdfParams)
    try {
      atomicWriteBytes(keyAbs, `${JSON.stringify(header, null, 2)}\n`)
    } catch (err) {
      zeroBuffer(vmk)
      throw err
    }
    this.wipeKey()
    this.vmk = vmk
    this.unlockedVaultRoot = realpathSync(vaultPath)
    this.emitChange()
    return this.getRpcStatus(vaultPath)
  }

  unlock(vaultPath: string, password: string): PrivateRpcStatus {
    const keyAbs = this.getVaultKeyAbsPath(vaultPath)
    if (!existsSync(keyAbs)) {
      throw new Error('Private files are not initialized in this vault.')
    }
    const header = parseVaultKeyHeader(readFileSync(keyAbs, 'utf8'))
    const unwrapped = unwrapVaultKeyHeader(header, password)
    this.wipeKey()
    this.vmk = unwrapped
    this.unlockedVaultRoot = realpathSync(vaultPath)
    this.emitChange()
    return this.getRpcStatus(vaultPath)
  }

  changePassword(
    vaultPath: string,
    currentPassword: string,
    newPassword: string
  ): PrivateRpcStatus {
    if (typeof newPassword !== 'string' || newPassword.length < 4) {
      throw new Error('New password must be at least 4 characters.')
    }
    const keyAbs = this.getVaultKeyAbsPath(vaultPath)
    if (!existsSync(keyAbs)) {
      throw new Error('Private files are not initialized in this vault.')
    }
    const existingHeader = parseVaultKeyHeader(readFileSync(keyAbs, 'utf8'))
    const verifiedVmk = unwrapVaultKeyHeader(existingHeader, currentPassword)
    try {
      const nextHeader = rewrapVaultKeyHeader(verifiedVmk, newPassword, this.kdfParams)
      atomicWriteBytes(keyAbs, `${JSON.stringify(nextHeader, null, 2)}\n`)
      // Keep vault unlocked with the verified VMK.
      this.wipeKey()
      this.vmk = verifiedVmk
      this.unlockedVaultRoot = realpathSync(vaultPath)
    } catch (err) {
      zeroBuffer(verifiedVmk)
      throw err
    }
    this.emitChange()
    return this.getRpcStatus(vaultPath)
  }

  getStatus(vaultPath: string): VaultFileLayerStatusSnapshot {
    const initialized = this.isInitialized(vaultPath)
    const protectedFileCount = this.countEncryptedFiles(vaultPath)
    const locked = initialized ? !this.isUnlockedForVault(vaultPath) : false
    return {
      initialized,
      locked,
      protectedFileCount
    }
  }

  getRpcStatus(vaultPath: string | null): PrivateRpcStatus {
    if (!vaultPath) {
      return {
        vaultPath: null,
        initialized: false,
        locked: false,
        protectedFileCount: 0,
        algorithmSummary: ALGORITHM_SUMMARY
      }
    }
    return {
      vaultPath,
      ...this.getStatus(vaultPath),
      algorithmSummary: ALGORITHM_SUMMARY
    }
  }

  // --- Metadata & Path Mapping ---

  isMetadataPath(diskRelPath: string): boolean {
    const base = path.posix.basename(diskRelPath)
    return base === VAULT_KEY_FILE || base === FOLDER_MARKER_FILE
  }

  toLogicalPath(diskRelPath: string): string | null {
    if (this.isMetadataPath(diskRelPath)) return null
    const base = path.posix.basename(diskRelPath)
    if (isEncryptedFilename(base)) {
      return stripEncSuffix(diskRelPath)
    }
    return diskRelPath
  }

  private hasEncryptedSibling(vaultPath: string, logicalRelPath: string): string | null {
    const encRel = `${logicalRelPath}${ENC_SUFFIX}`
    try {
      const encAbs = resolveVaultPath(vaultPath, encRel, { mustExist: true })
      if (statSync(encAbs).isFile()) {
        return encAbs
      }
    } catch {
      // Not an encrypted file.
    }
    return null
  }

  private hasPlaintextFile(vaultPath: string, logicalRelPath: string): boolean {
    try {
      const plainAbs = resolveVaultPath(vaultPath, logicalRelPath, { mustExist: true })
      return statSync(plainAbs).isFile()
    } catch {
      return false
    }
  }

  private isFolderMarkedPrivate(vaultPath: string, folderRelPath: string): boolean {
    const normalized = normalizeRelPath(folderRelPath, { allowEmpty: true })
    if (normalized.length === 0) return false
    const markerRel = `${normalized}/${FOLDER_MARKER_FILE}`
    try {
      const markerAbs = resolveVaultPath(vaultPath, markerRel, { mustExist: true })
      return statSync(markerAbs).isFile()
    } catch {
      return false
    }
  }

  isProtectedPath(vaultPath: string, logicalRelPath: string): boolean {
    const normalized = normalizeRelPath(logicalRelPath, { allowEmpty: true })
    if (normalized.length === 0 || isInsideReservedDir(normalized)) return false
    if (this.hasEncryptedSibling(vaultPath, normalized) !== null) {
      // If a plaintext sibling also exists (collision), logicalRelPath refers to the plaintext one.
      return !this.hasPlaintextFile(vaultPath, normalized)
    }
    return this.isFolderMarkedPrivate(vaultPath, normalized)
  }

  transformTree(_vaultPath: string, nodes: VaultTreeNode[]): VaultTreeNode[] {
    const transformLevel = (
      items: VaultTreeNode[],
      isRoot: boolean
    ): { nodes: VaultTreeNode[]; hasPrivateMarker: boolean } => {
      let hasPrivateMarker = false
      const plainNames = new Set<string>()

      for (const item of items) {
        if (item.kind === 'file') {
          if (item.name === FOLDER_MARKER_FILE) {
            hasPrivateMarker = true
            continue
          }
          if (isRoot && item.name === VAULT_KEY_FILE) {
            continue
          }
          if (!isEncryptedFilename(item.name)) {
            plainNames.add(item.name)
          }
        }
      }

      const out: VaultTreeNode[] = []
      for (const item of items) {
        if (item.kind === 'file') {
          if (item.name === FOLDER_MARKER_FILE) continue
          if (isRoot && item.name === VAULT_KEY_FILE) continue

          if (isEncryptedFilename(item.name)) {
            const logicalName = stripEncSuffix(item.name)
            // Collision safety: if a plaintext file with the same name also exists on disk,
            // preserve both without hiding either.
            if (plainNames.has(logicalName)) {
              out.push({
                ...item,
                badge: 'lock',
                protected: true
              })
            } else {
              const parentDir = path.posix.dirname(item.path)
              const logicalPath =
                parentDir === '.' ? logicalName : `${parentDir}/${logicalName}`
              out.push({
                ...item,
                path: logicalPath,
                name: logicalName,
                extension: getFileExtension(logicalName),
                badge: 'lock',
                protected: true
              })
            }
            continue
          }

          out.push(item)
          continue
        }

        if (isInsideReservedDir(item.path)) {
          out.push(item)
          continue
        }

        const childResult = transformLevel(item.children ?? [], false)
        out.push({
          ...item,
          ...(childResult.hasPrivateMarker ? { badge: 'lock' as const, protected: true } : {}),
          children: childResult.nodes
        })
      }

      out.sort(compareTreeNodes)
      return { nodes: out, hasPrivateMarker }
    }

    return transformLevel(nodes, true).nodes
  }

  // --- Transparent File Primitives ---

  private readDecryptedFile(
    vaultPath: string,
    logicalRelPath: string
  ): {
    normalized: string
    name: string
    extension: string
    mtimeMs: number
    plaintext: Buffer
    hash: string
  } | null {
    const normalized = normalizeRelPath(logicalRelPath)
    if (isInsideReservedDir(normalized)) return null
    // If plaintext file exists on disk (collision), let normal disk I/O handle it.
    if (this.hasPlaintextFile(vaultPath, normalized)) return null
    const encAbs = this.hasEncryptedSibling(vaultPath, normalized)
    if (!encAbs) return null

    const vmk = this.requireVmk(vaultPath)
    const stat = statSync(encAbs)
    const raw = readFileSync(encAbs)
    const plaintext = decryptFileEnvelope(vmk, raw)
    const name = path.posix.basename(normalized)
    return {
      normalized,
      name,
      extension: getFileExtension(name),
      mtimeMs: stat.mtimeMs,
      plaintext,
      hash: computeSha256(plaintext)
    }
  }

  statFile(vaultPath: string, logicalRelPath: string): FileStatResult | null {
    const dec = this.readDecryptedFile(vaultPath, logicalRelPath)
    if (!dec) return null
    return {
      path: dec.normalized,
      name: dec.name,
      extension: dec.extension,
      size: dec.plaintext.byteLength,
      mtimeMs: dec.mtimeMs,
      hash: dec.hash
    }
  }

  readText(vaultPath: string, logicalRelPath: string): FileTextResult | null {
    const dec = this.readDecryptedFile(vaultPath, logicalRelPath)
    if (!dec) return null
    return {
      path: dec.normalized,
      name: dec.name,
      extension: dec.extension,
      size: dec.plaintext.byteLength,
      mtimeMs: dec.mtimeMs,
      hash: dec.hash,
      content: dec.plaintext.toString('utf8')
    }
  }

  readBytes(vaultPath: string, logicalRelPath: string): FileBytesResult | null {
    const dec = this.readDecryptedFile(vaultPath, logicalRelPath)
    if (!dec) return null
    return {
      path: dec.normalized,
      name: dec.name,
      extension: dec.extension,
      size: dec.plaintext.byteLength,
      mtimeMs: dec.mtimeMs,
      hash: dec.hash,
      bytes: new Uint8Array(
        dec.plaintext.buffer,
        dec.plaintext.byteOffset,
        dec.plaintext.byteLength
      )
    }
  }

  readAssetBytes(vaultPath: string, logicalRelPath: string): VaultFileLayerAssetResult | null {
    const normalized = normalizeRelPath(logicalRelPath)
    if (isInsideReservedDir(normalized)) return null
    if (this.hasPlaintextFile(vaultPath, normalized)) return null
    const encAbs = this.hasEncryptedSibling(vaultPath, normalized)
    if (!encAbs) return null
    if (!this.isUnlockedForVault(vaultPath) || !this.vmk) {
      return { status: 'locked' }
    }
    const raw = readFileSync(encAbs)
    const plaintext = decryptFileEnvelope(this.vmk, raw)
    return {
      status: 'ok',
      bytes: new Uint8Array(plaintext.buffer, plaintext.byteOffset, plaintext.byteLength),
      isProtected: true
    }
  }

  // --- Extension-Data Private File Service Operations (for `'vault.privacy'` service) ---

  private resolveExtensionDataPair(
    vaultPath: string,
    logicalRelPath: string
  ): { normalized: string; plainAbs: string; encAbs: string; encRelPath: string } {
    const cleaned = normalizeRelPath(logicalRelPath)
    if (cleaned.endsWith(ENC_SUFFIX)) {
      throw new VaultPathError('EINVAL', `Provide logical path without ${ENC_SUFFIX}: ${logicalRelPath}`)
    }
    const { normalized, absPath: plainAbs } = resolveExtensionDataPath(vaultPath, cleaned)
    const encRelPath = `${normalized}${ENC_SUFFIX}`
    const { absPath: encAbs } = resolveExtensionDataPath(vaultPath, encRelPath)
    return { normalized, plainAbs, encAbs, encRelPath }
  }

  isExtensionDataFilePrivate(vaultPath: string, logicalRelPath: string): boolean {
    const { encAbs } = this.resolveExtensionDataPair(vaultPath, logicalRelPath)
    return existsSync(encAbs) && statSync(encAbs).isFile()
  }

  makeExtensionDataFilePrivate(
    vaultPath: string,
    logicalRelPath: string
  ): { encryptedRelPath: string } {
    const vmk = this.requireVmk(vaultPath)
    const { plainAbs, encAbs, encRelPath } = this.resolveExtensionDataPair(
      vaultPath,
      logicalRelPath
    )
    if (existsSync(encAbs) && statSync(encAbs).isFile() && !existsSync(plainAbs)) {
      return { encryptedRelPath: encRelPath }
    }
    if (!existsSync(plainAbs) || !statSync(plainAbs).isFile()) {
      throw new VaultPathError('ENOENT', `File does not exist: ${logicalRelPath}`)
    }
    const plaintext = readFileSync(plainAbs)
    const envelope = encryptFileEnvelope(vmk, plaintext)
    mkdirSync(path.dirname(encAbs), { recursive: true })
    atomicWriteBytes(encAbs, envelope)
    unlinkSync(plainAbs)
    return { encryptedRelPath: encRelPath }
  }

  makeExtensionDataFilePublic(
    vaultPath: string,
    logicalRelPath: string
  ): { relPath: string } {
    const vmk = this.requireVmk(vaultPath)
    const { normalized, plainAbs, encAbs } = this.resolveExtensionDataPair(
      vaultPath,
      logicalRelPath
    )
    if (existsSync(plainAbs) && statSync(plainAbs).isFile() && !existsSync(encAbs)) {
      return { relPath: normalized }
    }
    if (!existsSync(encAbs) || !statSync(encAbs).isFile()) {
      throw new VaultPathError('ENOENT', `Private file does not exist: ${logicalRelPath}`)
    }
    const raw = readFileSync(encAbs)
    const plaintext = decryptFileEnvelope(vmk, raw)
    mkdirSync(path.dirname(plainAbs), { recursive: true })
    atomicWriteBytes(plainAbs, plaintext)
    unlinkSync(encAbs)
    return { relPath: normalized }
  }

  readExtensionDataPrivateText(vaultPath: string, logicalRelPath: string): string {
    const vmk = this.requireVmk(vaultPath)
    const { encAbs } = this.resolveExtensionDataPair(vaultPath, logicalRelPath)
    if (!existsSync(encAbs) || !statSync(encAbs).isFile()) {
      throw new VaultPathError('ENOENT', `Private file does not exist: ${logicalRelPath}`)
    }
    const raw = readFileSync(encAbs)
    const plaintext = decryptFileEnvelope(vmk, raw)
    return plaintext.toString('utf8')
  }

  writeExtensionDataPrivateText(
    vaultPath: string,
    logicalRelPath: string,
    content: string
  ): { encryptedRelPath: string } {
    const vmk = this.requireVmk(vaultPath)
    const { plainAbs, encAbs, encRelPath } = this.resolveExtensionDataPair(
      vaultPath,
      logicalRelPath
    )
    const envelope = encryptFileEnvelope(vmk, Buffer.from(content, 'utf8'))
    mkdirSync(path.dirname(encAbs), { recursive: true })
    atomicWriteBytes(encAbs, envelope)
    if (existsSync(plainAbs)) {
      try {
        unlinkSync(plainAbs)
      } catch {
        // Best-effort cleanup of stale plaintext sibling.
      }
    }
    return { encryptedRelPath: encRelPath }
  }

  renameExtensionDataPrivateFile(
    vaultPath: string,
    oldLogicalRelPath: string,
    newLogicalRelPath: string
  ): { encryptedRelPath: string } {
    this.requireVmk(vaultPath)
    const oldPair = this.resolveExtensionDataPair(vaultPath, oldLogicalRelPath)
    const newPair = this.resolveExtensionDataPair(vaultPath, newLogicalRelPath)
    if (!existsSync(oldPair.encAbs) || !statSync(oldPair.encAbs).isFile()) {
      throw new VaultPathError('ENOENT', `Private file does not exist: ${oldLogicalRelPath}`)
    }
    if (oldPair.encAbs !== newPair.encAbs) {
      mkdirSync(path.dirname(newPair.encAbs), { recursive: true })
      if (isSameFileOnDisk(oldPair.encAbs, newPair.encAbs)) {
        const tmpAbs = `${oldPair.encAbs}.${randomUUID()}${TEMP_FILE_SUFFIX}`
        renameSync(oldPair.encAbs, tmpAbs)
        try {
          renameSync(tmpAbs, newPair.encAbs)
        } catch (err) {
          try {
            renameSync(tmpAbs, oldPair.encAbs)
          } catch {
            // Best-effort rollback of previous private file.
          }
          throw err
        }
      } else {
        renameSync(oldPair.encAbs, newPair.encAbs)
      }
    }
    return { encryptedRelPath: newPair.encRelPath }
  }

  deleteExtensionDataPrivateFile(
    vaultPath: string,
    logicalRelPath: string
  ): { deleted: boolean } {
    this.requireVmk(vaultPath)
    const { encAbs } = this.resolveExtensionDataPair(vaultPath, logicalRelPath)
    if (!existsSync(encAbs)) {
      return { deleted: false }
    }
    unlinkSync(encAbs)
    return { deleted: true }
  }

  private shouldInterceptWrite(
    vaultPath: string,
    normalized: string,
    context?: FileWriteContext
  ): boolean {
    if (isInsideReservedDir(normalized)) return false
    if (this.hasPlaintextFile(vaultPath, normalized)) return false
    if (this.hasEncryptedSibling(vaultPath, normalized) !== null) return true
    const parentDir = path.posix.dirname(normalized)
    if (parentDir !== '.' && this.isFolderMarkedPrivate(vaultPath, parentDir)) {
      return true
    }
    // If a file handler viewing a protected file creates a new companion file (e.g. a pasted
    // image or inline sketch in `.assets/`), encrypt the newly written file immediately.
    if (context?.sourceFilePath) {
      try {
        const sourceNormalized = normalizeRelPath(context.sourceFilePath)
        if (sourceNormalized !== normalized && this.isProtectedPath(vaultPath, sourceNormalized)) {
          return true
        }
      } catch {
        // Ignore invalid context paths.
      }
    }
    return false
  }

  writeText(
    vaultPath: string,
    logicalRelPath: string,
    content: string,
    expectedHash?: string | null,
    context?: FileWriteContext
  ): FileWriteResult | null {
    const normalized = normalizeRelPath(logicalRelPath)
    if (isInsideReservedDir(normalized)) return null
    assertNotReservedName(path.posix.basename(normalized))
    if (!this.shouldInterceptWrite(vaultPath, normalized, context)) return null

    const vmk = this.requireVmk(vaultPath)
    const encRel = `${normalized}${ENC_SUFFIX}`
    const encAbs = resolveVaultPath(vaultPath, encRel)

    if (expectedHash && existsSync(encAbs)) {
      const diskStat = statSync(encAbs)
      const diskPlain = decryptFileEnvelope(vmk, readFileSync(encAbs))
      const diskHash = computeSha256(diskPlain)
      if (diskHash !== expectedHash) {
        return {
          status: 'conflict',
          diskContent: new TextDecoder('utf-8', { fatal: false }).decode(diskPlain),
          diskMtimeMs: diskStat.mtimeMs,
          diskHash
        }
      }
    }

    const plainBytes = Buffer.from(content, 'utf8')
    const envelope = encryptFileEnvelope(vmk, plainBytes)
    mkdirSync(path.dirname(encAbs), { recursive: true })
    atomicWriteBytes(encAbs, envelope)
    const stat = statSync(encAbs)
    return {
      status: 'ok',
      mtimeMs: stat.mtimeMs,
      hash: computeSha256(plainBytes)
    }
  }

  writeBytes(
    vaultPath: string,
    logicalRelPath: string,
    bytes: Uint8Array,
    expectedHash?: string | null,
    context?: FileWriteContext
  ): FileBinaryWriteResult | null {
    const normalized = normalizeRelPath(logicalRelPath)
    if (isInsideReservedDir(normalized)) return null
    assertNotReservedName(path.posix.basename(normalized))
    if (!this.shouldInterceptWrite(vaultPath, normalized, context)) return null

    const vmk = this.requireVmk(vaultPath)
    const encRel = `${normalized}${ENC_SUFFIX}`
    const encAbs = resolveVaultPath(vaultPath, encRel)

    if (expectedHash && existsSync(encAbs)) {
      const diskStat = statSync(encAbs)
      const diskPlain = decryptFileEnvelope(vmk, readFileSync(encAbs))
      const diskHash = computeSha256(diskPlain)
      if (diskHash !== expectedHash) {
        return {
          status: 'conflict',
          diskMtimeMs: diskStat.mtimeMs,
          diskHash
        }
      }
    }

    const envelope = encryptFileEnvelope(vmk, bytes)
    mkdirSync(path.dirname(encAbs), { recursive: true })
    atomicWriteBytes(encAbs, envelope)
    const stat = statSync(encAbs)
    return {
      status: 'ok',
      mtimeMs: stat.mtimeMs,
      hash: computeSha256(bytes)
    }
  }

  createFile(
    vaultPath: string,
    parentRelPath: string,
    name: string,
    initialContent?: string
  ): VaultTreeNode | null {
    const safeParent = normalizeRelPath(parentRelPath, { allowEmpty: true })
    if (isInsideReservedDir(safeParent) || (safeParent.length === 0 && RESERVED_DIRS.has(name.trim()))) {
      return null
    }
    if (!this.isFolderMarkedPrivate(vaultPath, safeParent)) {
      return null
    }
    const safeName = validateEntryName(name)
    assertNotReservedName(safeName)

    const vmk = this.requireVmk(vaultPath)
    const targetLogical = safeParent.length > 0 ? `${safeParent}/${safeName}` : safeName
    const parentAbs = resolveVaultPath(vaultPath, safeParent, { allowEmpty: true, mustExist: true })
    if (!statSync(parentAbs).isDirectory()) {
      throw new VaultPathError('EINVAL', `Parent is not a folder: ${safeParent}`)
    }

    const plainAbs = resolveVaultPath(vaultPath, targetLogical)
    const encAbs = resolveVaultPath(vaultPath, `${targetLogical}${ENC_SUFFIX}`)
    if (existsSync(plainAbs) || existsSync(encAbs)) {
      throw new VaultPathError('EINVAL', `File already exists: ${targetLogical}`)
    }

    const plainBytes = Buffer.from(initialContent ?? '', 'utf8')
    atomicWriteBytes(encAbs, encryptFileEnvelope(vmk, plainBytes))
    const stat = statSync(encAbs)
    return {
      path: targetLogical,
      name: safeName,
      kind: 'file',
      extension: getFileExtension(safeName),
      size: plainBytes.byteLength,
      mtimeMs: stat.mtimeMs,
      badge: 'lock',
      protected: true
    }
  }

  createFolder(vaultPath: string, parentRelPath: string, name: string): VaultTreeNode | null {
    const safeParent = normalizeRelPath(parentRelPath, { allowEmpty: true })
    if (isInsideReservedDir(safeParent) || (safeParent.length === 0 && RESERVED_DIRS.has(name.trim()))) {
      return null
    }
    if (!this.isFolderMarkedPrivate(vaultPath, safeParent)) {
      return null
    }
    const safeName = validateEntryName(name)
    assertNotReservedName(safeName)

    const targetRel = safeParent.length > 0 ? `${safeParent}/${safeName}` : safeName
    const parentAbs = resolveVaultPath(vaultPath, safeParent, { allowEmpty: true, mustExist: true })
    if (!statSync(parentAbs).isDirectory()) {
      throw new VaultPathError('EINVAL', `Parent is not a folder: ${safeParent}`)
    }
    const targetAbs = resolveVaultPath(vaultPath, targetRel)
    if (existsSync(targetAbs)) {
      throw new VaultPathError('EINVAL', `Folder already exists: ${targetRel}`)
    }
    mkdirSync(targetAbs)
    atomicWriteBytes(path.join(targetAbs, FOLDER_MARKER_FILE), FOLDER_MARKER_CONTENT)
    const stat = statSync(targetAbs)
    return {
      path: targetRel,
      name: safeName,
      kind: 'folder',
      extension: '',
      mtimeMs: stat.mtimeMs,
      badge: 'lock',
      protected: true,
      children: []
    }
  }

  rename(
    vaultPath: string,
    logicalRelPath: string,
    newName: string
  ): { oldRelPath: string; newRelPath: string; node: VaultTreeNode } | null {
    const oldLogical = normalizeRelPath(logicalRelPath)
    if (isInsideReservedDir(oldLogical)) return null

    if (this.hasPlaintextFile(vaultPath, oldLogical)) return null
    const oldEncAbs = this.hasEncryptedSibling(vaultPath, oldLogical)
    if (!oldEncAbs) return null

    const safeNewName = validateEntryName(newName)
    assertNotReservedName(safeNewName)

    const parentDir = path.posix.dirname(oldLogical)
    const newLogical = parentDir === '.' ? safeNewName : `${parentDir}/${safeNewName}`
    if (oldLogical === newLogical) {
      const stat = statSync(oldEncAbs)
      return {
        oldRelPath: oldLogical,
        newRelPath: newLogical,
        node: {
          path: newLogical,
          name: safeNewName,
          kind: 'file',
          extension: getFileExtension(safeNewName),
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          badge: 'lock',
          protected: true
        }
      }
    }

    const newPlainAbs = resolveVaultPath(vaultPath, newLogical)
    const newEncAbs = resolveVaultPath(vaultPath, `${newLogical}${ENC_SUFFIX}`)
    const isCaseOnly = oldLogical.toLowerCase() === newLogical.toLowerCase()
    if (!isCaseOnly && (existsSync(newPlainAbs) || existsSync(newEncAbs))) {
      throw new VaultPathError('EINVAL', `Target already exists: ${newLogical}`)
    }

    renameSync(oldEncAbs, newEncAbs)
    const stat = statSync(newEncAbs)
    return {
      oldRelPath: oldLogical,
      newRelPath: newLogical,
      node: {
        path: newLogical,
        name: safeNewName,
        kind: 'file',
        extension: getFileExtension(safeNewName),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        badge: 'lock',
        protected: true
      }
    }
  }

  private copyDirectoryWithPrivacy(
    vaultPath: string,
    srcDirAbs: string,
    destDirAbs: string,
    forceEncrypt: boolean,
    vmk: Buffer
  ): void {
    const realRoot = realpathSync(vaultPath)
    const walk = (srcDir: string, destDir: string, encryptHere: boolean): void => {
      mkdirSync(destDir, { recursive: true })
      const srcHasMarker = existsSync(path.join(srcDir, FOLDER_MARKER_FILE))
      const shouldEncrypt = encryptHere || srcHasMarker
      if (shouldEncrypt) {
        atomicWriteBytes(path.join(destDir, FOLDER_MARKER_FILE), FOLDER_MARKER_CONTENT)
      }
      for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
        if (
          SKIP_DIRS.has(entry.name) ||
          entry.name === VAULT_KEY_FILE ||
          entry.name === FOLDER_MARKER_FILE ||
          entry.name.endsWith(TEMP_FILE_SUFFIX)
        ) {
          continue
        }
        const srcChild = path.join(srcDir, entry.name)
        if (isSymlinkEscapingVault(realRoot, srcChild)) continue
        let stat
        try {
          stat = lstatSync(srcChild)
        } catch {
          continue
        }
        if (stat.isSymbolicLink()) continue
        if (stat.isDirectory()) {
          walk(srcChild, path.join(destDir, entry.name), shouldEncrypt)
        } else if (stat.isFile()) {
          if (isEncryptedFilename(entry.name)) {
            const plain = decryptFileEnvelope(vmk, readFileSync(srcChild))
            atomicWriteBytes(path.join(destDir, entry.name), encryptFileEnvelope(vmk, plain))
          } else if (shouldEncrypt) {
            const plain = readFileSync(srcChild)
            atomicWriteBytes(
              path.join(destDir, `${entry.name}${ENC_SUFFIX}`),
              encryptFileEnvelope(vmk, plain)
            )
          } else {
            atomicWriteBytes(path.join(destDir, entry.name), readFileSync(srcChild))
          }
        }
      }
    }
    walk(srcDirAbs, destDirAbs, forceEncrypt)
  }

  duplicate(vaultPath: string, logicalRelPath: string): VaultTreeNode | null {
    const sourceLogical = normalizeRelPath(logicalRelPath)
    if (isInsideReservedDir(sourceLogical)) return null

    const parentDir = path.posix.dirname(sourceLogical)
    const targetFolder = parentDir === '.' ? '' : parentDir
    const baseName = path.posix.basename(sourceLogical)

    // Case 1: Encrypted file
    if (!this.hasPlaintextFile(vaultPath, sourceLogical)) {
      const sourceEncAbs = this.hasEncryptedSibling(vaultPath, sourceLogical)
      if (sourceEncAbs) {
        const vmk = this.requireVmk(vaultPath)
        const plaintext = decryptFileEnvelope(vmk, readFileSync(sourceEncAbs))
        const parentAbs = path.dirname(sourceEncAbs)
        const destName = uniqueDuplicateName(baseName, (candidate) => {
          return (
            existsSync(path.join(parentAbs, candidate)) ||
            existsSync(path.join(parentAbs, `${candidate}${ENC_SUFFIX}`))
          )
        })
        assertNotReservedName(destName)
        const destLogical = targetFolder.length > 0 ? `${targetFolder}/${destName}` : destName
        const destEncAbs = resolveVaultPath(vaultPath, `${destLogical}${ENC_SUFFIX}`)
        atomicWriteBytes(destEncAbs, encryptFileEnvelope(vmk, plaintext))
        const stat = statSync(destEncAbs)
        return {
          path: destLogical,
          name: destName,
          kind: 'file',
          extension: getFileExtension(destName),
          size: plaintext.byteLength,
          mtimeMs: stat.mtimeMs,
          badge: 'lock',
          protected: true
        }
      }
    }

    // Case 2: Folder containing protected items or inside a private folder
    let sourceAbs: string | null = null
    try {
      const candidateAbs = resolveVaultPath(vaultPath, sourceLogical, { mustExist: true })
      if (statSync(candidateAbs).isDirectory()) {
        sourceAbs = candidateAbs
      }
    } catch {
      sourceAbs = null
    }

    if (sourceAbs) {
      const targetPrivate = this.isFolderMarkedPrivate(vaultPath, targetFolder)
      const hasProtected = this.folderContainsProtectedItems(vaultPath, sourceLogical)
      if (!targetPrivate && !hasProtected) return null
      const vmk = this.requireVmk(vaultPath)
      const parentAbs = path.dirname(sourceAbs)
      const destName = uniqueDuplicateName(
        baseName,
        (candidate) =>
          existsSync(path.join(parentAbs, candidate)) ||
          existsSync(path.join(parentAbs, `${candidate}${ENC_SUFFIX}`)),
        { isFolder: true }
      )
      assertNotReservedName(destName)
      const destLogical = targetFolder.length > 0 ? `${targetFolder}/${destName}` : destName
      const destAbs = resolveVaultPath(vaultPath, destLogical)
      this.copyDirectoryWithPrivacy(vaultPath, sourceAbs, destAbs, targetPrivate, vmk)
      const stat = statSync(destAbs)
      const destPrivate = targetPrivate || this.isFolderMarkedPrivate(vaultPath, destLogical)
      return {
        path: destLogical,
        name: destName,
        kind: 'folder',
        extension: '',
        mtimeMs: stat.mtimeMs,
        ...(destPrivate ? { badge: 'lock', protected: true } : {}),
        children: []
      }
    }

    return null
  }

  copy(
    vaultPath: string,
    sourceLogicalRelPath: string,
    targetFolderRelPath: string
  ): VaultTreeNode | null {
    const sourceLogical = normalizeRelPath(sourceLogicalRelPath)
    const targetFolder = normalizeRelPath(targetFolderRelPath, { allowEmpty: true })
    if (isInsideReservedDir(sourceLogical)) return null

    const targetFolderAbs = resolveVaultPath(vaultPath, targetFolder, {
      allowEmpty: true,
      mustExist: true
    })
    if (!statSync(targetFolderAbs).isDirectory()) {
      throw new VaultPathError('EINVAL', `Copy target is not a folder: ${targetFolder}`)
    }

    const baseName = path.posix.basename(sourceLogical)
    const isTaken = (candidate: string): boolean =>
      existsSync(path.join(targetFolderAbs, candidate)) ||
      existsSync(path.join(targetFolderAbs, `${candidate}${ENC_SUFFIX}`))
    const pickDestName = (isFolder: boolean): string => {
      const dest = isTaken(baseName)
        ? uniqueDuplicateName(baseName, isTaken, { isFolder })
        : validateEntryName(baseName)
      assertNotReservedName(dest)
      return dest
    }

    const targetIsPrivate =
      !isInsideReservedDir(targetFolder) && this.isFolderMarkedPrivate(vaultPath, targetFolder)

    // Case 1: Source is an encrypted file
    if (!this.hasPlaintextFile(vaultPath, sourceLogical)) {
      const sourceEncAbs = this.hasEncryptedSibling(vaultPath, sourceLogical)
      if (sourceEncAbs) {
        if (isInsideReservedDir(targetFolder)) {
          const blocked = isInsidePiframeDir(targetFolder) ? PIFRAME_DIR : PI_DIR
          throw new VaultPathError('EACCES', `Private files cannot be copied into ${blocked}.`)
        }
        const vmk = this.requireVmk(vaultPath)
        const plaintext = decryptFileEnvelope(vmk, readFileSync(sourceEncAbs))
        const destName = pickDestName(false)
        const destLogical = targetFolder.length > 0 ? `${targetFolder}/${destName}` : destName
        const destEncAbs = resolveVaultPath(vaultPath, `${destLogical}${ENC_SUFFIX}`)
        atomicWriteBytes(destEncAbs, encryptFileEnvelope(vmk, plaintext))
        const stat = statSync(destEncAbs)
        return {
          path: destLogical,
          name: destName,
          kind: 'file',
          extension: getFileExtension(destName),
          size: plaintext.byteLength,
          mtimeMs: stat.mtimeMs,
          badge: 'lock',
          protected: true
        }
      }
    }

    // Case 2: Plaintext file or folder
    const sourceAbs = resolveVaultPath(vaultPath, sourceLogical, { mustExist: true })
    const sourceStat = statSync(sourceAbs)

    if (sourceStat.isFile()) {
      if (!targetIsPrivate) return null
      const vmk = this.requireVmk(vaultPath)
      const plaintext = readFileSync(sourceAbs)
      const destName = pickDestName(false)
      const destLogical = targetFolder.length > 0 ? `${targetFolder}/${destName}` : destName
      const destEncAbs = resolveVaultPath(vaultPath, `${destLogical}${ENC_SUFFIX}`)
      atomicWriteBytes(destEncAbs, encryptFileEnvelope(vmk, plaintext))
      const stat = statSync(destEncAbs)
      return {
        path: destLogical,
        name: destName,
        kind: 'file',
        extension: getFileExtension(destName),
        size: plaintext.byteLength,
        mtimeMs: stat.mtimeMs,
        badge: 'lock',
        protected: true
      }
    }

    if (sourceStat.isDirectory()) {
      const hasProtected = this.folderContainsProtectedItems(vaultPath, sourceLogical)
      if (!targetIsPrivate && !hasProtected) return null
      if (targetFolder === sourceLogical || targetFolder.startsWith(`${sourceLogical}/`)) {
        throw new VaultPathError('EINVAL', `Cannot copy folder into itself: ${sourceLogical}`)
      }
      if (isInsideReservedDir(targetFolder)) {
        const blocked = isInsidePiframeDir(targetFolder) ? PIFRAME_DIR : PI_DIR
        throw new VaultPathError(
          'EACCES',
          `Private files and folders cannot be copied into ${blocked}.`
        )
      }
      const vmk = this.requireVmk(vaultPath)
      const destName = pickDestName(true)
      const destLogical = targetFolder.length > 0 ? `${targetFolder}/${destName}` : destName
      const destAbs = resolveVaultPath(vaultPath, destLogical)
      this.copyDirectoryWithPrivacy(vaultPath, sourceAbs, destAbs, targetIsPrivate, vmk)
      const stat = statSync(destAbs)
      const destPrivate = targetIsPrivate || this.isFolderMarkedPrivate(vaultPath, destLogical)
      return {
        path: destLogical,
        name: destName,
        kind: 'folder',
        extension: '',
        mtimeMs: stat.mtimeMs,
        ...(destPrivate ? { badge: 'lock', protected: true } : {}),
        children: []
      }
    }

    return null
  }

  delete(vaultPath: string, logicalRelPath: string): string | null {
    const normalized = normalizeRelPath(logicalRelPath)
    if (isInsideReservedDir(normalized)) return null
    if (this.hasPlaintextFile(vaultPath, normalized)) return null
    const encAbs = this.hasEncryptedSibling(vaultPath, normalized)
    if (!encAbs) return null
    unlinkSync(encAbs)
    return normalized
  }

  private folderContainsProtectedItems(vaultPath: string, folderRelPath: string): boolean {
    if (this.isFolderMarkedPrivate(vaultPath, folderRelPath)) return true
    let folderAbs: string
    try {
      folderAbs = resolveVaultPath(vaultPath, folderRelPath, { mustExist: true })
      if (!statSync(folderAbs).isDirectory()) return false
    } catch {
      return false
    }
    const realRoot = realpathSync(vaultPath)
    const walk = (dirAbs: string): boolean => {
      let entries
      try {
        entries = readdirSync(dirAbs, { withFileTypes: true })
      } catch {
        return false
      }
      for (const entry of entries) {
        if (entry.name === FOLDER_MARKER_FILE || isEncryptedFilename(entry.name)) {
          return true
        }
        const childAbs = path.join(dirAbs, entry.name)
        if (isSymlinkEscapingVault(realRoot, childAbs)) continue
        try {
          const stat = lstatSync(childAbs)
          if (!stat.isSymbolicLink() && stat.isDirectory() && walk(childAbs)) {
            return true
          }
        } catch {
          // Ignore unreadable entries.
        }
      }
      return false
    }
    return walk(folderAbs)
  }

  move(
    vaultPath: string,
    sourceLogicalRelPath: string,
    targetFolderRelPath: string
  ): { oldRelPath: string; newRelPath: string; node: VaultTreeNode } | null {
    const sourceLogical = normalizeRelPath(sourceLogicalRelPath)
    const targetFolder = normalizeRelPath(targetFolderRelPath, { allowEmpty: true })

    // Only intercept moving an encrypted file; public files and folders fall through normally.
    if (isInsideReservedDir(sourceLogical)) return null
    if (this.hasPlaintextFile(vaultPath, sourceLogical)) return null
    const sourceEncAbs = this.hasEncryptedSibling(vaultPath, sourceLogical)
    if (!sourceEncAbs) {
      if (isInsideReservedDir(targetFolder) && this.folderContainsProtectedItems(vaultPath, sourceLogical)) {
        const blocked = isInsidePiframeDir(targetFolder) ? PIFRAME_DIR : PI_DIR
        throw new VaultPathError(
          'EACCES',
          `Private files and folders cannot be moved into ${blocked}.`
        )
      }
      return null
    }

    if (isInsideReservedDir(targetFolder)) {
      const blocked = isInsidePiframeDir(targetFolder) ? PIFRAME_DIR : PI_DIR
      throw new VaultPathError('EACCES', `Private files cannot be moved into ${blocked}.`)
    }

    const targetFolderAbs = resolveVaultPath(vaultPath, targetFolder, {
      allowEmpty: true,
      mustExist: true
    })
    if (!statSync(targetFolderAbs).isDirectory()) {
      throw new VaultPathError('EINVAL', `Move target is not a folder: ${targetFolder}`)
    }

    const baseName = path.posix.basename(sourceLogical)
    const destLogical = targetFolder.length > 0 ? `${targetFolder}/${baseName}` : baseName
    if (destLogical === sourceLogical) {
      const stat = statSync(sourceEncAbs)
      return {
        oldRelPath: sourceLogical,
        newRelPath: destLogical,
        node: {
          path: destLogical,
          name: baseName,
          kind: 'file',
          extension: getFileExtension(baseName),
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          badge: 'lock',
          protected: true
        }
      }
    }

    const destPlainAbs = resolveVaultPath(vaultPath, destLogical)
    const destEncAbs = resolveVaultPath(vaultPath, `${destLogical}${ENC_SUFFIX}`)
    if (existsSync(destPlainAbs) || existsSync(destEncAbs)) {
      throw new VaultPathError('EINVAL', `Target already exists: ${destLogical}`)
    }

    renameSync(sourceEncAbs, destEncAbs)
    const stat = statSync(destEncAbs)
    return {
      oldRelPath: sourceLogical,
      newRelPath: destLogical,
      node: {
        path: destLogical,
        name: baseName,
        kind: 'file',
        extension: getFileExtension(baseName),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        badge: 'lock',
        protected: true
      }
    }
  }

  resolveRevealPath(vaultPath: string, logicalRelPath: string): string | null {
    const normalized = normalizeRelPath(logicalRelPath, { allowEmpty: true })
    if (normalized.length === 0 || isInsideReservedDir(normalized)) return null
    if (this.hasPlaintextFile(vaultPath, normalized)) return null
    return this.hasEncryptedSibling(vaultPath, normalized)
  }

  importDropped(
    vaultPath: string,
    targetFolderRelPath: string,
    sourcePaths: string[]
  ): VaultTreeNode[] | null {
    const targetFolder = normalizeRelPath(targetFolderRelPath, { allowEmpty: true })
    if (isInsideReservedDir(targetFolder) || !this.isFolderMarkedPrivate(vaultPath, targetFolder)) {
      return null
    }

    const vmk = this.requireVmk(vaultPath)
    const targetFolderAbs = resolveVaultPath(vaultPath, targetFolder, {
      allowEmpty: true,
      mustExist: true
    })
    if (!statSync(targetFolderAbs).isDirectory()) {
      throw new VaultPathError('EINVAL', `Import target is not a folder: ${targetFolder}`)
    }

    const uniqueName = (folderAbs: string, baseName: string): string => {
      const safe = validateEntryName(baseName)
      const isTaken = (candidate: string): boolean =>
        existsSync(path.join(folderAbs, candidate)) ||
        existsSync(path.join(folderAbs, `${candidate}${ENC_SUFFIX}`))
      if (!isTaken(safe)) return safe
      const ext = path.extname(safe)
      const stem = ext.length > 0 ? safe.slice(0, -ext.length) : safe
      for (let counter = 2; counter < 10_000; counter += 1) {
        const candidate = `${stem}-${counter}${ext}`
        if (!isTaken(candidate)) return candidate
      }
      return `${stem}-${randomUUID().slice(0, 8)}${ext}`
    }

    const importDirEncrypted = (srcDir: string, destDir: string): void => {
      mkdirSync(destDir, { recursive: true })
      atomicWriteBytes(path.join(destDir, FOLDER_MARKER_FILE), FOLDER_MARKER_CONTENT)
      for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
        if (
          SKIP_DIRS.has(entry.name) ||
          entry.name === VAULT_KEY_FILE ||
          entry.name === FOLDER_MARKER_FILE ||
          entry.name.endsWith(TEMP_FILE_SUFFIX)
        ) {
          continue
        }
        const srcChild = path.join(srcDir, entry.name)
        const stat = lstatSync(srcChild)
        if (stat.isSymbolicLink()) continue
        if (stat.isDirectory()) {
          importDirEncrypted(srcChild, path.join(destDir, entry.name))
        } else if (stat.isFile()) {
          const bytes = readFileSync(srcChild)
          atomicWriteBytes(
            path.join(destDir, `${entry.name}${ENC_SUFFIX}`),
            encryptFileEnvelope(vmk, bytes)
          )
        }
      }
    }

    const imported: VaultTreeNode[] = []
    for (const rawSource of sourcePaths) {
      if (typeof rawSource !== 'string' || rawSource.trim().length === 0) continue
      const srcAbs = path.resolve(rawSource)
      let srcStat
      try {
        srcStat = lstatSync(srcAbs)
      } catch {
        continue
      }
      if (srcStat.isSymbolicLink()) continue
      const baseName = path.basename(srcAbs)
      if (
        SKIP_DIRS.has(baseName) ||
        baseName === VAULT_KEY_FILE ||
        baseName === FOLDER_MARKER_FILE ||
        baseName.endsWith(ENC_SUFFIX)
      ) {
        continue
      }

      const destName = uniqueName(targetFolderAbs, baseName)
      const destLogical = targetFolder.length > 0 ? `${targetFolder}/${destName}` : destName

      if (srcStat.isDirectory()) {
        const destAbs = resolveVaultPath(vaultPath, destLogical)
        importDirEncrypted(srcAbs, destAbs)
        const stat = statSync(destAbs)
        imported.push({
          path: destLogical,
          name: destName,
          kind: 'folder',
          extension: '',
          mtimeMs: stat.mtimeMs,
          badge: 'lock',
          protected: true,
          children: []
        })
      } else if (srcStat.isFile()) {
        const destEncAbs = resolveVaultPath(vaultPath, `${destLogical}${ENC_SUFFIX}`)
        const bytes = readFileSync(srcAbs)
        atomicWriteBytes(destEncAbs, encryptFileEnvelope(vmk, bytes))
        const stat = statSync(destEncAbs)
        imported.push({
          path: destLogical,
          name: destName,
          kind: 'file',
          extension: getFileExtension(destName),
          size: bytes.byteLength,
          mtimeMs: stat.mtimeMs,
          badge: 'lock',
          protected: true
        })
      }
    }

    return imported
  }

  // --- Context Actions (Make Private / Make Public) ---

  getContextActions(_vaultPath: string, node: VaultTreeNode): FileTreeContextAction[] {
    let normalized = ''
    try {
      normalized = normalizeRelPath(node.path, { allowEmpty: true })
    } catch {
      return []
    }
    if (isInsideReservedDir(normalized)) {
      return []
    }
    if (node.kind === 'folder') {
      return node.protected
        ? [
            {
              id: ACTION_MAKE_FOLDER_PUBLIC,
              label: 'Make Folder Non-Private',
              icon: 'unlock',
              separatorBefore: true
            }
          ]
        : [
            {
              id: ACTION_MAKE_FOLDER_PRIVATE,
              label: 'Make Folder Private',
              icon: 'lock',
              separatorBefore: true
            }
          ]
    }
    return node.protected
      ? [
          {
            id: ACTION_MAKE_FILE_PUBLIC,
            label: 'Make Non-Private',
            icon: 'unlock',
            separatorBefore: true
          }
        ]
      : [
          {
            id: ACTION_MAKE_FILE_PRIVATE,
            label: 'Make Private',
            icon: 'lock',
            separatorBefore: true
          }
        ]
  }

  async runContextAction(
    vaultPath: string,
    actionId: string,
    logicalRelPath: string
  ): Promise<FileLayerActionResult> {
    const normalized = normalizeRelPath(logicalRelPath)
    if (isInsideReservedDir(normalized)) {
      return {
        status: 'error',
        message: RESERVED_DIR_PRIVATE_FORBIDDEN_MSG
      }
    }
    const initialized = this.isInitialized(vaultPath)

    if (actionId === ACTION_MAKE_FILE_PRIVATE || actionId === ACTION_MAKE_FOLDER_PRIVATE) {
      if (!initialized) {
        return {
          status: 'needs_auth',
          mode: 'setup',
          reason: 'Set a vault password to encrypt private files in this vault.'
        }
      }
      if (!this.isUnlockedForVault(vaultPath)) {
        return {
          status: 'needs_auth',
          mode: 'unlock',
          reason: 'Unlock private files to encrypt this item.'
        }
      }
      try {
        if (actionId === ACTION_MAKE_FILE_PRIVATE) {
          this.encryptPlainFileInPlace(vaultPath, normalized)
        } else {
          this.encryptFolderRecursive(vaultPath, normalized)
        }
        return { status: 'ok' }
      } catch (err) {
        return { status: 'error', message: (err as Error).message }
      }
    }

    if (actionId === ACTION_MAKE_FILE_PUBLIC || actionId === ACTION_MAKE_FOLDER_PUBLIC) {
      if (!initialized) {
        return {
          status: 'error',
          message: `Cannot decrypt because ${VAULT_KEY_FILE} is missing from this vault.`
        }
      }
      if (!this.isUnlockedForVault(vaultPath)) {
        return {
          status: 'needs_auth',
          mode: 'unlock',
          reason: 'Unlock private files to decrypt this item.'
        }
      }
      try {
        if (actionId === ACTION_MAKE_FILE_PUBLIC) {
          this.decryptFileInPlace(vaultPath, normalized)
        } else {
          this.decryptFolderRecursive(vaultPath, normalized)
        }
        return { status: 'ok' }
      } catch (err) {
        return { status: 'error', message: (err as Error).message }
      }
    }

    return { status: 'error', message: `Unknown private file action: ${actionId}` }
  }

  private encryptSinglePlainFile(vaultPath: string, logicalRelPath: string): Buffer {
    if (isInsideReservedDir(logicalRelPath)) {
      throw new VaultPathError('EACCES', RESERVED_DIR_PRIVATE_FORBIDDEN_MSG)
    }
    const vmk = this.requireVmk(vaultPath)
    const base = path.posix.basename(logicalRelPath)
    assertNotReservedName(base)

    const plainAbs = resolveVaultPath(vaultPath, logicalRelPath, { mustExist: true })
    if (!statSync(plainAbs).isFile()) {
      throw new VaultPathError('EINVAL', `Not a file: ${logicalRelPath}`)
    }
    const encAbs = resolveVaultPath(vaultPath, `${logicalRelPath}${ENC_SUFFIX}`)
    if (existsSync(encAbs)) {
      throw new VaultPathError('EINVAL', `Encrypted target already exists: ${logicalRelPath}${ENC_SUFFIX}`)
    }

    const plaintext = readFileSync(plainAbs)
    const envelope = encryptFileEnvelope(vmk, plaintext)
    atomicWriteBytes(encAbs, envelope)
    if (!existsSync(encAbs)) {
      throw new Error(`Failed to persist encrypted file: ${logicalRelPath}`)
    }
    unlinkSync(plainAbs)
    return plaintext
  }

  private encryptPlainFileInPlace(vaultPath: string, logicalRelPath: string): void {
    const plaintext = this.encryptSinglePlainFile(vaultPath, logicalRelPath)
    if (isMarkdownPath(logicalRelPath)) {
      const embeds = extractMarkdownLocalEmbeds(plaintext.toString('utf8'), logicalRelPath)
      this.encryptEmbeddedAssets(vaultPath, embeds)
    }
  }

  private encryptEmbeddedAssets(vaultPath: string, assetRelPaths: Iterable<string>): void {
    for (const assetRel of assetRelPaths) {
      if (!this.hasPlaintextFile(vaultPath, assetRel)) continue
      if (this.hasEncryptedSibling(vaultPath, assetRel) !== null) continue
      try {
        this.encryptSinglePlainFile(vaultPath, assetRel)
      } catch {
        // Best-effort for linked assets (e.g. skip reserved/missing/unreadable entries).
      }
    }
  }

  private collectEmbedsReferencedByPrivateMarkdown(
    vaultPath: string,
    vmk: Buffer
  ): Set<string> {
    const referenced = new Set<string>()
    let realRoot: string
    try {
      realRoot = realpathSync(vaultPath)
    } catch {
      return referenced
    }

    const walk = (dirAbs: string, dirRel: string): void => {
      let entries
      try {
        entries = readdirSync(dirAbs, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (
          SKIP_DIRS.has(entry.name) ||
          entry.name === VAULT_KEY_FILE ||
          entry.name === FOLDER_MARKER_FILE ||
          entry.name.endsWith(TEMP_FILE_SUFFIX)
        ) {
          continue
        }
        const childAbs = path.join(dirAbs, entry.name)
        if (isSymlinkEscapingVault(realRoot, childAbs)) continue
        let stat
        try {
          stat = lstatSync(childAbs)
        } catch {
          continue
        }
        if (stat.isSymbolicLink()) continue
        const childRel = dirRel ? `${dirRel}/${entry.name}` : entry.name
        if (stat.isDirectory()) {
          walk(childAbs, childRel)
        } else if (stat.isFile() && isEncryptedFilename(entry.name)) {
          const logicalRel = stripEncSuffix(childRel)
          if (!isMarkdownPath(logicalRel)) continue
          try {
            const plain = decryptFileEnvelope(vmk, readFileSync(childAbs))
            for (const embed of extractMarkdownLocalEmbeds(plain.toString('utf8'), logicalRel)) {
              referenced.add(embed)
            }
          } catch {
            // Skip unreadable/corrupt entries.
          }
        }
      }
    }

    walk(realRoot, '')
    return referenced
  }

  private decryptSingleFile(vaultPath: string, logicalRelPath: string): {
    plainRel: string
    plaintext: Buffer
  } {
    const vmk = this.requireVmk(vaultPath)
    // Support both logical path (`foo.md`) and raw collision path (`foo.md.pifenc`).
    const encRel = isEncryptedFilename(path.posix.basename(logicalRelPath))
      ? logicalRelPath
      : `${logicalRelPath}${ENC_SUFFIX}`
    const plainRel = stripEncSuffix(encRel)

    const encAbs = resolveVaultPath(vaultPath, encRel, { mustExist: true })
    if (!statSync(encAbs).isFile()) {
      throw new VaultPathError('EINVAL', `Not an encrypted file: ${logicalRelPath}`)
    }
    const plainAbs = resolveVaultPath(vaultPath, plainRel)
    if (existsSync(plainAbs)) {
      throw new VaultPathError(
        'EINVAL',
        `Cannot make non-private because a plaintext file already exists at ${plainRel}.`
      )
    }

    const plaintext = decryptFileEnvelope(vmk, readFileSync(encAbs))
    atomicWriteBytes(plainAbs, plaintext)
    if (!existsSync(plainAbs)) {
      throw new Error(`Failed to persist decrypted file: ${plainRel}`)
    }
    unlinkSync(encAbs)
    return { plainRel, plaintext }
  }

  private decryptEmbeddedAssetsIfUnreferenced(
    vaultPath: string,
    assetRelPaths: Iterable<string>
  ): void {
    const candidates = [...new Set(assetRelPaths)].filter(
      (assetRel) =>
        this.hasEncryptedSibling(vaultPath, assetRel) !== null &&
        !this.hasPlaintextFile(vaultPath, assetRel)
    )
    if (candidates.length === 0) return

    const vmk = this.requireVmk(vaultPath)
    const stillReferenced = this.collectEmbedsReferencedByPrivateMarkdown(vaultPath, vmk)
    for (const assetRel of candidates) {
      if (stillReferenced.has(assetRel)) continue
      try {
        this.decryptSingleFile(vaultPath, assetRel)
      } catch {
        // Best-effort for linked assets.
      }
    }
  }

  private decryptFileInPlace(vaultPath: string, logicalRelPath: string): void {
    const { plainRel, plaintext } = this.decryptSingleFile(vaultPath, logicalRelPath)
    if (isMarkdownPath(plainRel)) {
      const embeds = extractMarkdownLocalEmbeds(plaintext.toString('utf8'), plainRel)
      this.decryptEmbeddedAssetsIfUnreferenced(vaultPath, embeds)
    }
  }

  private encryptFolderRecursive(vaultPath: string, folderRelPath: string): void {
    if (isInsideReservedDir(folderRelPath)) {
      throw new VaultPathError('EACCES', RESERVED_DIR_PRIVATE_FORBIDDEN_MSG)
    }
    const vmk = this.requireVmk(vaultPath)
    const realRoot = realpathSync(vaultPath)
    const rootFolderAbs = resolveVaultPath(vaultPath, folderRelPath, { mustExist: true })
    if (!statSync(rootFolderAbs).isDirectory()) {
      throw new VaultPathError('EINVAL', `Not a folder: ${folderRelPath}`)
    }

    const embeddedAssets = new Set<string>()
    const walk = (dirAbs: string, dirRel: string): void => {
      atomicWriteBytes(path.join(dirAbs, FOLDER_MARKER_FILE), FOLDER_MARKER_CONTENT)
      const entries = readdirSync(dirAbs, { withFileTypes: true })
      for (const entry of entries) {
        if (
          SKIP_DIRS.has(entry.name) ||
          entry.name === VAULT_KEY_FILE ||
          entry.name === FOLDER_MARKER_FILE ||
          entry.name.endsWith(TEMP_FILE_SUFFIX)
        ) {
          continue
        }
        const childAbs = path.join(dirAbs, entry.name)
        if (isSymlinkEscapingVault(realRoot, childAbs)) continue
        let stat
        try {
          stat = lstatSync(childAbs)
        } catch {
          continue
        }
        if (stat.isSymbolicLink()) continue
        const childRel = `${dirRel}/${entry.name}`
        if (stat.isDirectory()) {
          walk(childAbs, childRel)
        } else if (stat.isFile() && !isEncryptedFilename(entry.name)) {
          const encAbs = `${childAbs}${ENC_SUFFIX}`
          if (existsSync(encAbs)) continue
          const plaintext = readFileSync(childAbs)
          atomicWriteBytes(encAbs, encryptFileEnvelope(vmk, plaintext))
          if (existsSync(encAbs)) {
            unlinkSync(childAbs)
          }
          if (isMarkdownPath(childRel)) {
            for (const embed of extractMarkdownLocalEmbeds(plaintext.toString('utf8'), childRel)) {
              embeddedAssets.add(embed)
            }
          }
        }
      }
    }

    walk(rootFolderAbs, folderRelPath)
    if (embeddedAssets.size > 0) {
      this.encryptEmbeddedAssets(vaultPath, embeddedAssets)
    }
  }

  private decryptFolderRecursive(vaultPath: string, folderRelPath: string): void {
    const vmk = this.requireVmk(vaultPath)
    const realRoot = realpathSync(vaultPath)
    const rootFolderAbs = resolveVaultPath(vaultPath, folderRelPath, { mustExist: true })
    if (!statSync(rootFolderAbs).isDirectory()) {
      throw new VaultPathError('EINVAL', `Not a folder: ${folderRelPath}`)
    }

    const embeddedAssets = new Set<string>()
    const walk = (dirAbs: string, dirRel: string): void => {
      const markerAbs = path.join(dirAbs, FOLDER_MARKER_FILE)
      if (existsSync(markerAbs)) {
        unlinkSync(markerAbs)
      }
      const entries = readdirSync(dirAbs, { withFileTypes: true })
      for (const entry of entries) {
        if (
          SKIP_DIRS.has(entry.name) ||
          entry.name === VAULT_KEY_FILE ||
          entry.name === FOLDER_MARKER_FILE ||
          entry.name.endsWith(TEMP_FILE_SUFFIX)
        ) {
          continue
        }
        const childAbs = path.join(dirAbs, entry.name)
        if (isSymlinkEscapingVault(realRoot, childAbs)) continue
        let stat
        try {
          stat = lstatSync(childAbs)
        } catch {
          continue
        }
        if (stat.isSymbolicLink()) continue
        const childRel = `${dirRel}/${entry.name}`
        if (stat.isDirectory()) {
          walk(childAbs, childRel)
        } else if (stat.isFile() && isEncryptedFilename(entry.name)) {
          const plainAbs = stripEncSuffix(childAbs)
          if (existsSync(plainAbs)) continue
          const plaintext = decryptFileEnvelope(vmk, readFileSync(childAbs))
          atomicWriteBytes(plainAbs, plaintext)
          if (existsSync(plainAbs)) {
            unlinkSync(childAbs)
          }
          const logicalRel = stripEncSuffix(childRel)
          if (isMarkdownPath(logicalRel)) {
            for (const embed of extractMarkdownLocalEmbeds(plaintext.toString('utf8'), logicalRel)) {
              embeddedAssets.add(embed)
            }
          }
        }
      }
    }

    walk(rootFolderAbs, folderRelPath)
    if (embeddedAssets.size > 0) {
      this.decryptEmbeddedAssetsIfUnreferenced(vaultPath, embeddedAssets)
    }
  }

  private countEncryptedFiles(vaultPath: string): number {
    let realRoot: string
    try {
      realRoot = realpathSync(vaultPath)
    } catch {
      return 0
    }
    let count = 0
    const walk = (dirAbs: string): void => {
      let entries
      try {
        entries = readdirSync(dirAbs, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (SKIP_DIRS.has(entry.name) || entry.name.endsWith(TEMP_FILE_SUFFIX)) continue
        const childAbs = path.join(dirAbs, entry.name)
        if (isSymlinkEscapingVault(realRoot, childAbs)) continue
        let stat
        try {
          stat = statSync(childAbs)
        } catch {
          continue
        }
        if (stat.isDirectory()) {
          walk(childAbs)
        } else if (stat.isFile() && isEncryptedFilename(entry.name)) {
          count += 1
        }
      }
    }
    walk(realRoot)
    return count
  }
}
