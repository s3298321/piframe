/**
 * Format-agnostic project file primitives: stat, text/byte reads, atomic writes with
 * SHA-256 conflict detection, CRUD, drag-and-drop import, and recursive ProjectTreeNode building.
 */

import { createHash, randomUUID } from 'node:crypto'
import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import type {
  FileBinaryWriteResult,
  FileBytesResult,
  FileStatResult,
  FileTextResult,
  FileWriteResult,
  ProjectTreeNode
} from '../../shared/types'
import { applyGitignoreToTree } from './gitignore'
import {
  getRealProjectRoot,
  isSymlinkEscapingProject,
  normalizeRelPath,
  resolveProjectPath,
  validateEntryName,
  ProjectPathError
} from './paths'

export const TEMP_FILE_SUFFIX = '.piframe.tmp'

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  apng: 'image/apng',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  pdf: 'application/pdf',
  json: 'application/json',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  ico: 'image/x-icon',
  wasm: 'application/wasm',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  xml: 'application/xml; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  webmanifest: 'application/manifest+json',
  map: 'application/json'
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

/** Returns MIME type for common asset extensions, or null if unknown. */
export function getMediaMimeType(extension: string): string | null {
  return MIME_BY_EXT[extension.toLowerCase()] ?? null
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

/** Returns metadata + SHA-256 hash for an existing project file. */
export function statProjectFile(projectPath: string, relPath: string): FileStatResult {
  const normalized = normalizeRelPath(relPath)
  const absPath = resolveProjectPath(projectPath, normalized, { mustExist: true })
  const stat = statSync(absPath)
  if (!stat.isFile()) {
    throw new ProjectPathError('EINVAL', `Not a file: ${normalized}`)
  }
  const bytes = readFileSync(absPath)
  const name = path.posix.basename(normalized)
  return {
    path: normalized,
    name,
    extension: getFileExtension(name),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    hash: computeSha256(bytes)
  }
}

/** Reads an existing project file as UTF-8 text along with metadata and SHA-256 hash. */
export function readProjectText(projectPath: string, relPath: string): FileTextResult {
  const normalized = normalizeRelPath(relPath)
  const absPath = resolveProjectPath(projectPath, normalized, { mustExist: true })
  const stat = statSync(absPath)
  if (!stat.isFile()) {
    throw new ProjectPathError('EINVAL', `Not a file: ${normalized}`)
  }
  const buf = readFileSync(absPath)
  const name = path.posix.basename(normalized)
  return {
    path: normalized,
    name,
    extension: getFileExtension(name),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    hash: computeSha256(buf),
    content: buf.toString('utf8')
  }
}

/** Reads an existing project file as raw bytes along with metadata and SHA-256 hash. */
export function readProjectBytes(projectPath: string, relPath: string): FileBytesResult {
  const normalized = normalizeRelPath(relPath)
  const absPath = resolveProjectPath(projectPath, normalized, { mustExist: true })
  const stat = statSync(absPath)
  if (!stat.isFile()) {
    throw new ProjectPathError('EINVAL', `Not a file: ${normalized}`)
  }
  const buf = readFileSync(absPath)
  const name = path.posix.basename(normalized)
  return {
    path: normalized,
    name,
    extension: getFileExtension(name),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    hash: computeSha256(buf),
    bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  }
}

/** Writes UTF-8 text atomically to a project file with optional SHA-256 conflict detection. */
export function writeProjectText(
  projectPath: string,
  relPath: string,
  content: string,
  expectedHash?: string | null
): FileWriteResult {
  const normalized = normalizeRelPath(relPath)
  const absPath = resolveProjectPath(projectPath, normalized)

  if (expectedHash && existsSync(absPath)) {
    const diskStat = statSync(absPath)
    if (!diskStat.isFile()) {
      throw new ProjectPathError('EINVAL', `Not a file: ${normalized}`)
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

/** Writes raw bytes atomically to a project file with optional SHA-256 conflict detection. */
export function writeProjectBytes(
  projectPath: string,
  relPath: string,
  bytes: Uint8Array,
  expectedHash?: string | null
): FileBinaryWriteResult {
  const normalized = normalizeRelPath(relPath)
  const absPath = resolveProjectPath(projectPath, normalized)

  if (expectedHash && existsSync(absPath)) {
    const diskStat = statSync(absPath)
    if (!diskStat.isFile()) {
      throw new ProjectPathError('EINVAL', `Not a file: ${normalized}`)
    }
    const diskBuf = readFileSync(absPath)
    const diskHash = computeSha256(diskBuf)
    if (diskHash !== expectedHash) {
      return {
        status: 'conflict',
        diskMtimeMs: diskStat.mtimeMs,
        diskHash
      }
    }
  }

  mkdirSync(path.dirname(absPath), { recursive: true })
  atomicWriteBytes(absPath, bytes)

  const stat = statSync(absPath)
  return {
    status: 'ok',
    mtimeMs: stat.mtimeMs,
    hash: computeSha256(bytes)
  }
}

/** Creates a new file inside `parentRelPath` (empty string for project root). */
export function createProjectFile(
  projectPath: string,
  parentRelPath: string,
  name: string,
  initialContent?: string
): ProjectTreeNode {
  const safeParent = normalizeRelPath(parentRelPath, { allowEmpty: true })
  const safeName = validateEntryName(name)
  const targetRel = safeParent.length > 0 ? `${safeParent}/${safeName}` : safeName

  const parentAbs = resolveProjectPath(projectPath, safeParent, { allowEmpty: true, mustExist: true })
  if (!statSync(parentAbs).isDirectory()) {
    throw new ProjectPathError('EINVAL', `Parent is not a folder: ${safeParent}`)
  }

  const targetAbs = resolveProjectPath(projectPath, targetRel)
  if (existsSync(targetAbs)) {
    throw new ProjectPathError('EINVAL', `File already exists: ${targetRel}`)
  }

  atomicWriteBytes(targetAbs, Buffer.from(initialContent ?? '', 'utf8'))
  return buildSingleNode(projectPath, targetRel)
}

/** Creates a new folder inside `parentRelPath` (empty string for project root). */
export function createProjectFolder(
  projectPath: string,
  parentRelPath: string,
  name: string
): ProjectTreeNode {
  const safeParent = normalizeRelPath(parentRelPath, { allowEmpty: true })
  const safeName = validateEntryName(name)
  const targetRel = safeParent.length > 0 ? `${safeParent}/${safeName}` : safeName

  const parentAbs = resolveProjectPath(projectPath, safeParent, { allowEmpty: true, mustExist: true })
  if (!statSync(parentAbs).isDirectory()) {
    throw new ProjectPathError('EINVAL', `Parent is not a folder: ${safeParent}`)
  }

  const targetAbs = resolveProjectPath(projectPath, targetRel)
  if (existsSync(targetAbs)) {
    throw new ProjectPathError('EINVAL', `Folder already exists: ${targetRel}`)
  }

  mkdirSync(targetAbs)
  return buildSingleNode(projectPath, targetRel)
}

/** Renames a file or folder in place. */
export function renameProjectEntry(
  projectPath: string,
  relPath: string,
  newName: string
): { oldRelPath: string; newRelPath: string; node: ProjectTreeNode } {
  const oldRel = normalizeRelPath(relPath)
  const safeNewName = validateEntryName(newName)
  const parentDir = path.posix.dirname(oldRel)
  const newRel = parentDir === '.' ? safeNewName : `${parentDir}/${safeNewName}`

  const oldAbs = resolveProjectPath(projectPath, oldRel, { mustExist: true })
  if (oldRel === newRel) {
    return {
      oldRelPath: oldRel,
      newRelPath: newRel,
      node: buildSingleNode(projectPath, newRel)
    }
  }

  const newAbs = resolveProjectPath(projectPath, newRel)
  const isCaseOnlyRename = oldRel.toLowerCase() === newRel.toLowerCase()
  if (!isCaseOnlyRename && existsSync(newAbs)) {
    throw new ProjectPathError('EINVAL', `Target already exists: ${newRel}`)
  }

  renameSync(oldAbs, newAbs)

  return {
    oldRelPath: oldRel,
    newRelPath: newRel,
    node: buildSingleNode(projectPath, newRel)
  }
}

/** Splits a filename into its stem (before the last dot) and extension (including leading dot). */
export function splitFileNameStemAndExt(fileName: string): { stem: string; ext: string } {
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

/**
 * Generates a unique sibling duplicate name using `" - Copy"` and `" - Copy N"` increments
 * before the extension (or at the end for folders, extensionless files, and dotfiles).
 */
export function uniqueDuplicateName(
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

/** Duplicates a file or folder into the same parent folder using `" - Copy"` / `" - Copy N"`. */
export function duplicateProjectEntry(projectPath: string, relPath: string): ProjectTreeNode {
  const sourceRel = normalizeRelPath(relPath)
  const sourceAbs = resolveProjectPath(projectPath, sourceRel, { mustExist: true })
  const sourceStat = statSync(sourceAbs)
  if (!sourceStat.isFile() && !sourceStat.isDirectory()) {
    throw new ProjectPathError('EINVAL', `Cannot duplicate entry: ${sourceRel}`)
  }

  const isFolder = sourceStat.isDirectory()
  const parentRel = path.posix.dirname(sourceRel)
  const baseName = path.posix.basename(sourceRel)
  const parentAbs = path.dirname(sourceAbs)
  const destName = uniqueDuplicateName(
    baseName,
    (candidate) => existsSync(path.join(parentAbs, candidate)),
    { isFolder }
  )
  const destRel = parentRel === '.' ? destName : `${parentRel}/${destName}`
  const destAbs = resolveProjectPath(projectPath, destRel)

  if (isFolder) {
    copyDirectoryRecursiveSafe(sourceAbs, destAbs)
  } else {
    copyFileSync(sourceAbs, destAbs, fsConstants.COPYFILE_EXCL)
  }
  return buildSingleNode(projectPath, destRel)
}

/** Alias kept for callers importing `duplicateProjectFile`. */
export const duplicateProjectFile = duplicateProjectEntry

/** Copies a file or folder into `targetFolderRelPath` (empty string for project root), keeping the original. */
export function copyProjectEntry(
  projectPath: string,
  sourceRelPath: string,
  targetFolderRelPath: string
): ProjectTreeNode {
  const sourceRel = normalizeRelPath(sourceRelPath)
  const targetFolderRel = normalizeRelPath(targetFolderRelPath, { allowEmpty: true })

  const sourceAbs = resolveProjectPath(projectPath, sourceRel, { mustExist: true })
  const sourceStat = statSync(sourceAbs)
  if (!sourceStat.isFile() && !sourceStat.isDirectory()) {
    throw new ProjectPathError('EINVAL', `Cannot copy entry: ${sourceRel}`)
  }

  const isFolder = sourceStat.isDirectory()
  if (isFolder && (targetFolderRel === sourceRel || targetFolderRel.startsWith(`${sourceRel}/`))) {
    throw new ProjectPathError('EINVAL', `Cannot copy folder into itself: ${sourceRel}`)
  }

  const targetFolderAbs = resolveProjectPath(projectPath, targetFolderRel, {
    allowEmpty: true,
    mustExist: true
  })
  if (!statSync(targetFolderAbs).isDirectory()) {
    throw new ProjectPathError('EINVAL', `Copy target is not a folder: ${targetFolderRel}`)
  }

  const baseName = path.posix.basename(sourceRel)
  const destName = existsSync(path.join(targetFolderAbs, baseName))
    ? uniqueDuplicateName(
        baseName,
        (candidate) => existsSync(path.join(targetFolderAbs, candidate)),
        { isFolder }
      )
    : baseName
  const destRel = targetFolderRel.length > 0 ? `${targetFolderRel}/${destName}` : destName
  const destAbs = resolveProjectPath(projectPath, destRel)

  if (isFolder) {
    copyDirectoryRecursiveSafe(sourceAbs, destAbs)
  } else {
    copyFileSync(sourceAbs, destAbs, fsConstants.COPYFILE_EXCL)
  }
  return buildSingleNode(projectPath, destRel)
}

/** Deletes a file or folder recursively. */
export function deleteProjectEntry(projectPath: string, relPath: string): string {
  const normalized = normalizeRelPath(relPath)
  const absPath = resolveProjectPath(projectPath, normalized, { mustExist: true })
  rmSync(absPath, { recursive: true, force: false })
  return normalized
}

/** Moves a file or folder into `targetFolderRelPath` (empty string for project root). */
export function moveProjectEntry(
  projectPath: string,
  sourceRelPath: string,
  targetFolderRelPath: string
): { oldRelPath: string; newRelPath: string; node: ProjectTreeNode } {
  const sourceRel = normalizeRelPath(sourceRelPath)
  const targetFolderRel = normalizeRelPath(targetFolderRelPath, { allowEmpty: true })

  if (targetFolderRel === sourceRel || targetFolderRel.startsWith(`${sourceRel}/`)) {
    throw new ProjectPathError('EINVAL', `Cannot move folder into itself: ${sourceRel}`)
  }

  const sourceAbs = resolveProjectPath(projectPath, sourceRel, { mustExist: true })
  const targetFolderAbs = resolveProjectPath(projectPath, targetFolderRel, {
    allowEmpty: true,
    mustExist: true
  })
  if (!statSync(targetFolderAbs).isDirectory()) {
    throw new ProjectPathError('EINVAL', `Move target is not a folder: ${targetFolderRel}`)
  }

  const baseName = path.posix.basename(sourceRel)
  const destRel = targetFolderRel.length > 0 ? `${targetFolderRel}/${baseName}` : baseName
  if (destRel === sourceRel) {
    return {
      oldRelPath: sourceRel,
      newRelPath: destRel,
      node: buildSingleNode(projectPath, destRel)
    }
  }

  const destAbs = resolveProjectPath(projectPath, destRel)
  if (existsSync(destAbs)) {
    throw new ProjectPathError('EINVAL', `Target already exists: ${destRel}`)
  }

  renameSync(sourceAbs, destAbs)

  return {
    oldRelPath: sourceRel,
    newRelPath: destRel,
    node: buildSingleNode(projectPath, destRel)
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
    if (entry.name.endsWith(TEMP_FILE_SUFFIX)) {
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

/** Imports external files/folders dropped into `targetFolderRelPath` by copying them into the project. */
export function importDroppedEntries(
  projectPath: string,
  targetFolderRelPath: string,
  sourcePaths: string[]
): ProjectTreeNode[] {
  const targetFolderRel = normalizeRelPath(targetFolderRelPath, { allowEmpty: true })
  const targetFolderAbs = resolveProjectPath(projectPath, targetFolderRel, {
    allowEmpty: true,
    mustExist: true
  })
  if (!statSync(targetFolderAbs).isDirectory()) {
    throw new ProjectPathError('EINVAL', `Import target is not a folder: ${targetFolderRel}`)
  }

  const imported: ProjectTreeNode[] = []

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
    const destName = uniqueImportName(targetFolderAbs, baseName)
    const destRel = targetFolderRel.length > 0 ? `${targetFolderRel}/${destName}` : destName
    const destAbs = resolveProjectPath(projectPath, destRel)

    if (srcStat.isDirectory()) {
      copyDirectoryRecursiveSafe(srcAbs, destAbs)
    } else if (srcStat.isFile()) {
      copyFileSync(srcAbs, destAbs)
    } else {
      continue
    }

    imported.push(buildSingleNode(projectPath, destRel))
  }

  return imported
}

function compareTreeNodes(a: ProjectTreeNode, b: ProjectTreeNode): number {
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

function scanDirectory(dirAbs: string, parentRel: string, realRoot: string): ProjectTreeNode[] {
  let entries
  try {
    entries = readdirSync(dirAbs, { withFileTypes: true })
  } catch {
    return []
  }

  const nodes: ProjectTreeNode[] = []

  for (const entry of entries) {
    if (entry.name.endsWith(TEMP_FILE_SUFFIX)) {
      continue
    }
    const relPath = parentRel.length > 0 ? `${parentRel}/${entry.name}` : entry.name

    const absPath = path.join(dirAbs, entry.name)
    if (isSymlinkEscapingProject(realRoot, absPath)) {
      continue
    }

    let stat
    try {
      stat = statSync(absPath)
    } catch {
      continue
    }

    if (stat.isDirectory()) {
      const children = scanDirectory(absPath, relPath, realRoot)
      nodes.push({
        path: relPath,
        name: entry.name,
        kind: 'folder',
        extension: '',
        mtimeMs: stat.mtimeMs,
        children
      })
    } else if (stat.isFile()) {
      nodes.push({
        path: relPath,
        name: entry.name,
        kind: 'file',
        extension: getFileExtension(entry.name),
        size: stat.size,
        mtimeMs: stat.mtimeMs
      })
    }
  }

  nodes.sort(compareTreeNodes)
  return nodes
}

/**
 * Recursively scans the project directory and returns a sorted `ProjectTreeNode[]`
 * (folders first, then alphabetical), skipping hidden system entries and escaping symlinks.
 */
export function buildProjectTree(projectPath: string): ProjectTreeNode[] {
  const realRoot = getRealProjectRoot(projectPath)
  return applyGitignoreToTree(realRoot, scanDirectory(realRoot, '', realRoot))
}

/** Builds a single ProjectTreeNode for a file or folder at `relPath`. */
export function buildSingleNode(projectPath: string, relPath: string): ProjectTreeNode {
  const realRoot = getRealProjectRoot(projectPath)
  const absPath = path.resolve(realRoot, relPath)
  const stat = statSync(absPath)
  const name = path.posix.basename(relPath)

  if (stat.isDirectory()) {
    return {
      path: relPath,
      name,
      kind: 'folder',
      extension: '',
      mtimeMs: stat.mtimeMs,
      children: scanDirectory(absPath, relPath, realRoot)
    }
  }

  return {
    path: relPath,
    name,
    kind: 'file',
    extension: getFileExtension(name),
    size: stat.size,
    mtimeMs: stat.mtimeMs
  }
}
