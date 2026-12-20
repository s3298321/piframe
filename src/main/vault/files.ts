/**
 * Vault file operations: classification, binary/UTF-8 detection, reading,
 * atomic writing with SHA-256 conflict detection, CRUD, drag-and-drop import,
 * and recursive VaultTreeNode building with context scope markers.
 */

import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import type {
  BinaryWarningResult,
  FileContentResult,
  FileWriteResult,
  MediaFileContentResult,
  NotebookFileContentResult,
  PdfFileContentResult,
  TextFileContentResult,
  VaultTreeNode
} from '../../shared/types'
import { createEmptyNotebook, serializeNotebook } from '../../core/notebook'
import type { ContextScopeManager } from './context-scope'
import {
  getRealVaultRoot,
  isHiddenSystemEntry,
  isInsidePiframeDir,
  isPythonVenvDir,
  isSymlinkEscapingVault,
  normalizeRelPath,
  resolveVaultPath,
  toAssetUrl,
  validateEntryName,
  VaultPathError
} from './paths'

export const BINARY_PROBE_BYTES = 8192
export const MAX_TEXT_FILE_BYTES = 5 * 1024 * 1024
export const MAX_NOTEBOOK_FILE_BYTES = 25 * 1024 * 1024
export const MAX_FORCE_UTF8_BYTES = 20 * 1024 * 1024
export const TEMP_FILE_SUFFIX = '.piframe.tmp'

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  avif: 'image/avif'
}

const VIDEO_MIME_BY_EXT: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mpeg: 'video/mpeg',
  mpg: 'video/mpeg',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  flv: 'video/x-flv',
  wmv: 'video/x-ms-wmv',
  '3gp': 'video/3gpp'
}

const LANGUAGE_BY_EXT: Record<string, string> = {
  md: 'markdown',
  markdown: 'markdown',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  json: 'json',
  jsonc: 'json',
  ipynb: 'json',
  py: 'python',
  rs: 'rust',
  go: 'go',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  rb: 'ruby',
  php: 'php',
  html: 'html',
  htm: 'html',
  css: 'css',
  scss: 'scss',
  less: 'less',
  xml: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  ini: 'ini',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  fish: 'bash',
  sql: 'sql',
  graphql: 'graphql',
  gql: 'graphql',
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  txt: 'plaintext',
  log: 'plaintext',
  csv: 'csv',
  tsv: 'tsv'
}

const LANGUAGE_BY_FILENAME: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  '.gitignore': 'plaintext',
  '.env': 'plaintext'
}

/** Extracts lowercase extension without leading dot, or "" for extensionless/dotfiles. */
export function getFileExtension(filename: string): string {
  const base = path.posix.basename(filename)
  const dotIdx = base.lastIndexOf('.')
  if (dotIdx <= 0 || dotIdx === base.length - 1) {
    return ''
  }
  return base.slice(dotIdx + 1).toLowerCase()
}

/** Detects syntax highlighting language name for a filename/extension. */
export function detectLanguage(filename: string, extension = getFileExtension(filename)): string {
  const lowerBase = path.posix.basename(filename).toLowerCase()
  const byName = LANGUAGE_BY_FILENAME[lowerBase]
  if (byName !== undefined) {
    return byName
  }
  return LANGUAGE_BY_EXT[extension] ?? 'plaintext'
}

/** Returns MIME type for supported media/PDF extensions, or null if not media/PDF. */
export function getMediaMimeType(extension: string): string | null {
  if (extension === 'pdf') {
    return 'application/pdf'
  }
  return IMAGE_MIME_BY_EXT[extension] ?? VIDEO_MIME_BY_EXT[extension] ?? null
}

/** Computes SHA-256 hex digest of a buffer or UTF-8 string. */
export function computeSha256(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

/** Writes bytes atomically via a same-directory temp file and rename. */
export function atomicWriteBytes(absPath: string, data: Uint8Array | string): void {
  const dir = path.dirname(absPath)
  const base = path.basename(absPath)
  const tmpPath = path.join(dir, `.${base}.${randomUUID()}${TEMP_FILE_SUFFIX}`)
  try {
    writeFileSync(tmpPath, data, { flag: 'wx' })
    renameSync(tmpPath, absPath)
  } catch (err: unknown) {
    try {
      if (existsSync(tmpPath)) {
        unlinkSync(tmpPath)
      }
    } catch {
      // Best-effort temp cleanup.
    }
    throw err
  }
}

/** Inspects up to BINARY_PROBE_BYTES for NUL bytes or excessive non-whitespace control bytes. */
export function detectBinaryBuffer(buf: Uint8Array): boolean {
  const probeLen = Math.min(buf.byteLength, BINARY_PROBE_BYTES)
  if (probeLen === 0) {
    return false
  }

  let controlCount = 0
  for (let i = 0; i < probeLen; i += 1) {
    const byte = buf[i]!
    if (byte === 0x00) {
      return true
    }
    const isAllowedWhitespace =
      byte === 0x08 || byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d
    if ((byte < 0x20 && !isAllowedWhitespace) || byte === 0x7f) {
      controlCount += 1
    }
  }

  return controlCount / probeLen > 0.1
}

/**
 * Reads a file from the vault, classifying it as markdown, text, pdf, image, video,
 * or returning a BinaryWarningResult if too large, binary, or invalid UTF-8.
 */
export function readVaultFile(vaultPath: string, relPath: string): FileContentResult {
  const normalized = normalizeRelPath(relPath)
  const absPath = resolveVaultPath(vaultPath, normalized, { mustExist: true })
  const stat = statSync(absPath)

  if (!stat.isFile()) {
    throw new VaultPathError('EINVAL', `Not a file: ${normalized}`)
  }

  const name = path.posix.basename(normalized)
  const ext = getFileExtension(name)

  if (ext === 'pdf') {
    const result: PdfFileContentResult = {
      kind: 'pdf',
      path: normalized,
      name,
      url: toAssetUrl(normalized),
      size: stat.size,
      mtimeMs: stat.mtimeMs
    }
    return result
  }

  const imageMime = IMAGE_MIME_BY_EXT[ext]
  if (imageMime !== undefined) {
    const result: MediaFileContentResult = {
      kind: 'image',
      path: normalized,
      name,
      url: toAssetUrl(normalized),
      mimeType: imageMime,
      size: stat.size,
      mtimeMs: stat.mtimeMs
    }
    return result
  }

  const videoMime = VIDEO_MIME_BY_EXT[ext]
  if (videoMime !== undefined) {
    const result: MediaFileContentResult = {
      kind: 'video',
      path: normalized,
      name,
      url: toAssetUrl(normalized),
      mimeType: videoMime,
      size: stat.size,
      mtimeMs: stat.mtimeMs
    }
    return result
  }

  if (ext === 'ipynb') {
    if (stat.size > MAX_NOTEBOOK_FILE_BYTES) {
      const warning: BinaryWarningResult = {
        kind: 'binary',
        path: normalized,
        name,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        reason: 'too-large'
      }
      return warning
    }

    const buf = readFileSync(absPath)
    if (detectBinaryBuffer(buf)) {
      const warning: BinaryWarningResult = {
        kind: 'binary',
        path: normalized,
        name,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        reason: 'binary'
      }
      return warning
    }

    let content: string
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(buf)
    } catch {
      const warning: BinaryWarningResult = {
        kind: 'binary',
        path: normalized,
        name,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        reason: 'invalid-utf8'
      }
      return warning
    }

    const notebookResult: NotebookFileContentResult = {
      kind: 'notebook',
      path: normalized,
      name,
      content,
      mtimeMs: stat.mtimeMs,
      hash: computeSha256(buf),
      size: stat.size
    }
    return notebookResult
  }

  if (stat.size > MAX_TEXT_FILE_BYTES) {
    const warning: BinaryWarningResult = {
      kind: 'binary',
      path: normalized,
      name,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      reason: 'too-large'
    }
    return warning
  }

  const buf = readFileSync(absPath)
  if (detectBinaryBuffer(buf)) {
    const warning: BinaryWarningResult = {
      kind: 'binary',
      path: normalized,
      name,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      reason: 'binary'
    }
    return warning
  }

  let content: string
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    const warning: BinaryWarningResult = {
      kind: 'binary',
      path: normalized,
      name,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      reason: 'invalid-utf8'
    }
    return warning
  }

  const isMarkdown = ext === 'md' || ext === 'markdown'
  const textResult: TextFileContentResult = {
    kind: isMarkdown ? 'markdown' : 'text',
    path: normalized,
    name,
    content,
    language: isMarkdown ? 'markdown' : detectLanguage(name, ext),
    mtimeMs: stat.mtimeMs,
    hash: computeSha256(buf),
    size: stat.size
  }
  return textResult
}

/**
 * Reads any file as lossy UTF-8 (replacing invalid sequences), capping reads at 20 MiB.
 */
export function readVaultFileForceUtf8(vaultPath: string, relPath: string): TextFileContentResult {
  const normalized = normalizeRelPath(relPath)
  const absPath = resolveVaultPath(vaultPath, normalized, { mustExist: true })
  const stat = statSync(absPath)

  if (!stat.isFile()) {
    throw new VaultPathError('EINVAL', `Not a file: ${normalized}`)
  }

  const bytesToRead = Math.min(stat.size, MAX_FORCE_UTF8_BYTES)
  const buf = Buffer.allocUnsafe(bytesToRead)
  const fd = openSync(absPath, 'r')
  let totalRead = 0
  try {
    while (totalRead < bytesToRead) {
      const n = readSync(fd, buf, totalRead, bytesToRead - totalRead, totalRead)
      if (n <= 0) {
        break
      }
      totalRead += n
    }
  } finally {
    closeSync(fd)
  }

  const slice = totalRead === bytesToRead ? buf : buf.subarray(0, totalRead)
  const content = new TextDecoder('utf-8', { fatal: false }).decode(slice)
  const name = path.posix.basename(normalized)
  const ext = getFileExtension(name)
  const isMarkdown = ext === 'md' || ext === 'markdown'

  return {
    kind: isMarkdown ? 'markdown' : 'text',
    path: normalized,
    name,
    content,
    language: isMarkdown ? 'markdown' : detectLanguage(name, ext),
    mtimeMs: stat.mtimeMs,
    hash: computeSha256(slice),
    size: stat.size,
    forcedUtf8: true
  }
}

/**
 * Atomically writes UTF-8 text to a vault file.
 * If `expectedHash` is provided and the existing file's SHA-256 differs, returns a conflict
 * result without modifying disk.
 */
export function writeVaultFile(
  vaultPath: string,
  relPath: string,
  content: string,
  expectedHash?: string | null
): FileWriteResult {
  const normalized = normalizeRelPath(relPath)
  const absPath = resolveVaultPath(vaultPath, normalized)

  if (expectedHash !== undefined && expectedHash !== null && existsSync(absPath)) {
    const diskStat = statSync(absPath)
    if (!diskStat.isFile()) {
      throw new VaultPathError('EINVAL', `Cannot overwrite non-file: ${normalized}`)
    }
    const diskBuf = readFileSync(absPath)
    const diskHash = computeSha256(diskBuf)
    if (diskHash !== expectedHash) {
      return {
        status: 'conflict',
        diskContent: new TextDecoder('utf-8', { fatal: false }).decode(diskBuf),
        diskMtimeMs: diskStat.mtimeMs,
        diskHash
      }
    }
  }

  mkdirSync(path.dirname(absPath), { recursive: true })
  const data = Buffer.from(content, 'utf8')
  atomicWriteBytes(absPath, data)

  const stat = statSync(absPath)
  return {
    status: 'ok',
    mtimeMs: stat.mtimeMs,
    hash: computeSha256(data)
  }
}

/** Creates a new file inside `parentRelPath` (empty string for vault root). Seeds empty `.ipynb` files with a valid nbformat 4.5 notebook. */
export function createVaultFile(
  vaultPath: string,
  parentRelPath: string,
  name: string,
  initialContent: string | undefined,
  assetsDir: string,
  scope: ContextScopeManager
): VaultTreeNode {
  const safeParent = normalizeRelPath(parentRelPath, { allowEmpty: true })
  const safeName = validateEntryName(name)
  const targetRel = safeParent.length > 0 ? `${safeParent}/${safeName}` : safeName

  const parentAbs = resolveVaultPath(vaultPath, safeParent, { allowEmpty: true, mustExist: true })
  if (!statSync(parentAbs).isDirectory()) {
    throw new VaultPathError('EINVAL', `Parent is not a folder: ${safeParent}`)
  }

  const targetAbs = resolveVaultPath(vaultPath, targetRel)
  if (existsSync(targetAbs)) {
    throw new VaultPathError('EINVAL', `File already exists: ${targetRel}`)
  }

  const contentToWrite =
    getFileExtension(safeName) === 'ipynb' &&
    (initialContent === undefined || initialContent.length === 0)
      ? serializeNotebook(createEmptyNotebook())
      : (initialContent ?? '')

  atomicWriteBytes(targetAbs, Buffer.from(contentToWrite, 'utf8'))
  return buildSingleNode(vaultPath, targetRel, assetsDir, scope)
}

/** Creates a new folder inside `parentRelPath` (empty string for vault root). */
export function createVaultFolder(
  vaultPath: string,
  parentRelPath: string,
  name: string,
  assetsDir: string,
  scope: ContextScopeManager
): VaultTreeNode {
  const safeParent = normalizeRelPath(parentRelPath, { allowEmpty: true })
  const safeName = validateEntryName(name)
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
  return buildSingleNode(vaultPath, targetRel, assetsDir, scope)
}

/** Renames a file or folder in place and updates context scope entries accordingly. */
export function renameVaultEntry(
  vaultPath: string,
  relPath: string,
  newName: string,
  assetsDir: string,
  scope: ContextScopeManager
): { oldRelPath: string; newRelPath: string; node: VaultTreeNode } {
  const oldRel = normalizeRelPath(relPath)
  const safeNewName = validateEntryName(newName)
  const parentDir = path.posix.dirname(oldRel)
  const newRel = parentDir === '.' ? safeNewName : `${parentDir}/${safeNewName}`

  const oldAbs = resolveVaultPath(vaultPath, oldRel, { mustExist: true })
  if (oldRel === newRel) {
    return {
      oldRelPath: oldRel,
      newRelPath: newRel,
      node: buildSingleNode(vaultPath, newRel, assetsDir, scope)
    }
  }

  const newAbs = resolveVaultPath(vaultPath, newRel)
  const isCaseOnlyRename = oldRel.toLowerCase() === newRel.toLowerCase()
  if (!isCaseOnlyRename && existsSync(newAbs)) {
    throw new VaultPathError('EINVAL', `Target already exists: ${newRel}`)
  }

  renameSync(oldAbs, newAbs)
  scope.handleRename(oldRel, newRel)

  return {
    oldRelPath: oldRel,
    newRelPath: newRel,
    node: buildSingleNode(vaultPath, newRel, assetsDir, scope)
  }
}

/** Deletes a file or folder recursively and cleans up context scope entries. */
export function deleteVaultEntry(
  vaultPath: string,
  relPath: string,
  scope: ContextScopeManager
): string {
  const normalized = normalizeRelPath(relPath)
  const absPath = resolveVaultPath(vaultPath, normalized, { mustExist: true })
  rmSync(absPath, { recursive: true, force: false })
  scope.handleDelete(normalized)
  return normalized
}

/** Moves a file or folder into `targetFolderRelPath` (empty string for vault root). */
export function moveVaultEntry(
  vaultPath: string,
  sourceRelPath: string,
  targetFolderRelPath: string,
  assetsDir: string,
  scope: ContextScopeManager
): { oldRelPath: string; newRelPath: string; node: VaultTreeNode } {
  const sourceRel = normalizeRelPath(sourceRelPath)
  const targetFolderRel = normalizeRelPath(targetFolderRelPath, { allowEmpty: true })

  if (targetFolderRel === sourceRel || targetFolderRel.startsWith(`${sourceRel}/`)) {
    throw new VaultPathError('EINVAL', `Cannot move folder into itself: ${sourceRel}`)
  }

  const sourceAbs = resolveVaultPath(vaultPath, sourceRel, { mustExist: true })
  const targetFolderAbs = resolveVaultPath(vaultPath, targetFolderRel, {
    allowEmpty: true,
    mustExist: true
  })
  if (!statSync(targetFolderAbs).isDirectory()) {
    throw new VaultPathError('EINVAL', `Move target is not a folder: ${targetFolderRel}`)
  }

  const baseName = path.posix.basename(sourceRel)
  const destRel = targetFolderRel.length > 0 ? `${targetFolderRel}/${baseName}` : baseName
  if (destRel === sourceRel) {
    return {
      oldRelPath: sourceRel,
      newRelPath: destRel,
      node: buildSingleNode(vaultPath, destRel, assetsDir, scope)
    }
  }

  const destAbs = resolveVaultPath(vaultPath, destRel)
  if (existsSync(destAbs)) {
    throw new VaultPathError('EINVAL', `Target already exists: ${destRel}`)
  }

  renameSync(sourceAbs, destAbs)
  scope.handleMove(sourceRel, destRel)

  return {
    oldRelPath: sourceRel,
    newRelPath: destRel,
    node: buildSingleNode(vaultPath, destRel, assetsDir, scope)
  }
}

function uniqueImportName(targetFolderAbs: string, baseName: string): string {
  const safeBase = validateEntryName(baseName)
  if (!existsSync(path.join(targetFolderAbs, safeBase))) {
    return safeBase
  }

  const ext = path.extname(safeBase)
  const stem = ext.length > 0 ? safeBase.slice(0, -ext.length) : safeBase
  let counter = 2
  while (counter < 10_000) {
    const candidate = `${stem}-${counter}${ext}`
    if (!existsSync(path.join(targetFolderAbs, candidate))) {
      return candidate
    }
    counter += 1
  }
  return `${stem}-${randomUUID().slice(0, 8)}${ext}`
}

function copyDirectoryRecursiveSafe(srcDir: string, destDir: string): void {
  mkdirSync(destDir, { recursive: true })
  const entries = readdirSync(srcDir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name === '.piframe' || entry.name === '.DS_Store' || entry.name === '.git') {
      continue
    }
    const srcChild = path.join(srcDir, entry.name)
    const destChild = path.join(destDir, entry.name)
    const stat = lstatSync(srcChild)
    if (stat.isSymbolicLink()) {
      continue
    }
    if (stat.isDirectory()) {
      copyDirectoryRecursiveSafe(srcChild, destChild)
    } else if (stat.isFile()) {
      copyFileSync(srcChild, destChild)
    }
  }
}

/** Imports external files/folders dropped into `targetFolderRelPath` by copying them into the vault. */
export function importDroppedEntries(
  vaultPath: string,
  targetFolderRelPath: string,
  sourcePaths: string[],
  assetsDir: string,
  scope: ContextScopeManager
): VaultTreeNode[] {
  const targetFolderRel = normalizeRelPath(targetFolderRelPath, { allowEmpty: true })
  const targetFolderAbs = resolveVaultPath(vaultPath, targetFolderRel, {
    allowEmpty: true,
    mustExist: true
  })
  if (!statSync(targetFolderAbs).isDirectory()) {
    throw new VaultPathError('EINVAL', `Import target is not a folder: ${targetFolderRel}`)
  }

  const imported: VaultTreeNode[] = []

  for (const rawSource of sourcePaths) {
    if (typeof rawSource !== 'string' || rawSource.trim().length === 0) {
      continue
    }
    const srcAbs = path.resolve(rawSource)
    let srcStat
    try {
      srcStat = lstatSync(srcAbs)
    } catch {
      continue
    }
    if (srcStat.isSymbolicLink()) {
      continue
    }

    const baseName = path.basename(srcAbs)
    if (baseName === '.piframe' || baseName === '.git' || baseName === '.DS_Store') {
      continue
    }

    const destName = uniqueImportName(targetFolderAbs, baseName)
    const destRel = targetFolderRel.length > 0 ? `${targetFolderRel}/${destName}` : destName
    const destAbs = resolveVaultPath(vaultPath, destRel)

    if (srcStat.isDirectory()) {
      copyDirectoryRecursiveSafe(srcAbs, destAbs)
    } else if (srcStat.isFile()) {
      copyFileSync(srcAbs, destAbs)
    } else {
      continue
    }

    imported.push(buildSingleNode(vaultPath, destRel, assetsDir, scope))
  }

  return imported
}

interface TreeScanContext {
  realRoot: string
  assetsDir: string
  directFiles: Set<string>
  directFolders: Set<string>
  referencedAssets: Set<string>
}

function createTreeScanContext(
  vaultPath: string,
  assetsDir: string,
  scope: ContextScopeManager
): TreeScanContext {
  const realRoot = getRealVaultRoot(vaultPath)
  const { entries } = scope.getState()
  const directFiles = new Set<string>()
  const directFolders = new Set<string>()
  for (const entry of entries) {
    if (entry.kind === 'folder') {
      directFolders.add(entry.path)
    } else {
      directFiles.add(entry.path)
    }
  }
  const referencedAssets = scope.getReferencedAssets()
  return { realRoot, assetsDir, directFiles, directFolders, referencedAssets }
}

function compareTreeNodes(a: VaultTreeNode, b: VaultTreeNode): number {
  if (a.kind !== b.kind) {
    return a.kind === 'folder' ? -1 : 1
  }
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
}

function scanDirectory(
  dirAbs: string,
  parentRel: string,
  parentInContext: boolean,
  ctx: TreeScanContext
): VaultTreeNode[] {
  let entries
  try {
    entries = readdirSync(dirAbs, { withFileTypes: true })
  } catch {
    return []
  }

  const nodes: VaultTreeNode[] = []

  for (const entry of entries) {
    if (entry.name.endsWith(TEMP_FILE_SUFFIX)) {
      continue
    }
    const relPath = parentRel.length > 0 ? `${parentRel}/${entry.name}` : entry.name
    if (isInsidePiframeDir(relPath) || isHiddenSystemEntry(relPath, ctx.assetsDir)) {
      continue
    }

    const absPath = path.join(dirAbs, entry.name)
    if (isSymlinkEscapingVault(ctx.realRoot, absPath)) {
      continue
    }

    let stat
    try {
      stat = statSync(absPath)
    } catch {
      continue
    }

    if (stat.isDirectory()) {
      if (isPythonVenvDir(absPath)) {
        continue
      }
      const directInContext = ctx.directFolders.has(relPath)
      const inContext = parentInContext || directInContext
      const children = scanDirectory(absPath, relPath, inContext, ctx)
      nodes.push({
        path: relPath,
        name: entry.name,
        kind: 'folder',
        extension: '',
        mtimeMs: stat.mtimeMs,
        inContext,
        directInContext,
        children
      })
    } else if (stat.isFile()) {
      const directInContext = ctx.directFiles.has(relPath)
      const inContext = parentInContext || directInContext || ctx.referencedAssets.has(relPath)
      nodes.push({
        path: relPath,
        name: entry.name,
        kind: 'file',
        extension: getFileExtension(entry.name),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        inContext,
        directInContext
      })
    }
  }

  nodes.sort(compareTreeNodes)
  return nodes
}

/**
 * Recursively scans the vault directory and returns a sorted `VaultTreeNode[]`
 * (folders first, then alphabetical), skipping hidden system entries and escaping symlinks,
 * with `inContext` and `directInContext` populated on every node.
 */
export function buildVaultTree(
  vaultPath: string,
  assetsDir: string,
  scope: ContextScopeManager
): VaultTreeNode[] {
  const ctx = createTreeScanContext(vaultPath, assetsDir, scope)
  return scanDirectory(ctx.realRoot, '', false, ctx)
}

/** Builds a single VaultTreeNode for a file or folder at `relPath`. */
export function buildSingleNode(
  vaultPath: string,
  relPath: string,
  assetsDir: string,
  scope: ContextScopeManager
): VaultTreeNode {
  const ctx = createTreeScanContext(vaultPath, assetsDir, scope)
  const absPath = path.resolve(ctx.realRoot, relPath)
  const stat = statSync(absPath)
  const name = path.posix.basename(relPath)

  let inheritedInContext = false
  for (const folder of ctx.directFolders) {
    if (relPath.startsWith(`${folder}/`)) {
      inheritedInContext = true
      break
    }
  }

  if (stat.isDirectory()) {
    const directInContext = ctx.directFolders.has(relPath)
    const inContext = inheritedInContext || directInContext
    return {
      path: relPath,
      name,
      kind: 'folder',
      extension: '',
      mtimeMs: stat.mtimeMs,
      inContext,
      directInContext,
      children: scanDirectory(absPath, relPath, inContext, ctx)
    }
  }

  const directInContext = ctx.directFiles.has(relPath)
  const inContext = inheritedInContext || directInContext || ctx.referencedAssets.has(relPath)
  return {
    path: relPath,
    name,
    kind: 'file',
    extension: getFileExtension(name),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    inContext,
    directInContext
  }
}
