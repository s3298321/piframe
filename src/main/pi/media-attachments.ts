/**
 * Chat attachment staging, base64 image encoding (`prompt.images`), and persisted
 * per-session non-image file attachment storage (`~/.piframe/chat-attachments/<sessionId>/`).
 *
 * - Images are staged ephemerally under `os.tmpdir()/piframe-chat-media-*` for composer
 *   thumbnails (`piframe-asset://chat-media/<storageName>`), encoded to base64 on send,
 *   and deleted once Pi embeds the preview.
 * - Non-image project files are referenced in place by project-relative path (no copy).
 * - External/pasted non-image files are staged ephemerally under
 *   `<chatMediaStagingDir>/files/<id>/<sanitizedName>` (never served by `piframe-asset://`),
 *   copied into `<piframeHome>/chat-attachments/<sessionId>/<id>/<sanitizedName>` on send,
 *   and cleaned up via per-session or global cleanup controls (or session deletion).
 */

import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, join, resolve } from 'node:path'
import type {
  ChatAttachment,
  ChatAttachmentCleanupResult,
  ChatAttachmentStorageStats,
  StagedChatMediaResult
} from '../../shared/types'
import {
  getChatMediaStagingDir,
  getRealProjectRoot,
  isPathInsideRoot,
  isValidChatMediaFileName,
  peekChatMediaStagingDir,
  resetChatMediaStagingDir,
  resolveProjectPath,
  toChatMediaUrl,
  toProjectRelPath
} from '../project/paths'
import { resolvePiframeHomeDir } from '../project/piframe-store'
import type { ImageContent, PiImageNormalizer } from './types'

export const MAX_CHAT_IMAGE_BYTES = 20 * 1024 * 1024
export const MAX_CHAT_FILE_BYTES = 100 * 1024 * 1024
export const CHAT_ATTACHMENTS_DIRNAME = 'chat-attachments'

const DRAFT_FILES_SUBDIR = 'files'
const SESSION_ATTACHMENT_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/
const DRAFT_ID_RE = /^[a-f0-9]{16,64}$/
const PROTECTED_FILE_REJECT_REASON = 'Protected files cannot be attached directly to chat.'
const MAX_SANITIZED_FILENAME_LEN = 180

export interface MediaStagingInput {
  name?: string
  mimeType?: string
  sourcePath?: string
  bytes?: Uint8Array | ArrayBuffer
}

export interface StageChatMediaOptions {
  stagingDirOverride?: string
  projectPath?: string | null
  isProtectedProjectPath?: (relPath: string) => boolean
}

export interface CommittedFileAttachment {
  id: string
  name: string
  source: 'staged' | 'project'
  path: string
  size: number
  draftStorageName?: string
  committedDir?: string
}

export interface PreparedFileAttachments {
  files: CommittedFileAttachment[]
  finalize: () => void
  rollback: () => void
}

interface ImageFormatInfo {
  mimeType: string
  ext: string
}

const IMAGE_FORMAT_BY_EXT: Record<string, ImageFormatInfo> = {
  png: { mimeType: 'image/png', ext: 'png' },
  jpg: { mimeType: 'image/jpeg', ext: 'jpg' },
  jpeg: { mimeType: 'image/jpeg', ext: 'jpg' },
  webp: { mimeType: 'image/webp', ext: 'webp' },
  gif: { mimeType: 'image/gif', ext: 'gif' },
  bmp: { mimeType: 'image/bmp', ext: 'bmp' },
  avif: { mimeType: 'image/avif', ext: 'avif' }
}

const IMAGE_FORMAT_BY_MIME: Record<string, ImageFormatInfo> = {
  'image/png': IMAGE_FORMAT_BY_EXT.png!,
  'image/jpeg': IMAGE_FORMAT_BY_EXT.jpg!,
  'image/jpg': IMAGE_FORMAT_BY_EXT.jpg!,
  'image/webp': IMAGE_FORMAT_BY_EXT.webp!,
  'image/gif': IMAGE_FORMAT_BY_EXT.gif!,
  'image/bmp': IMAGE_FORMAT_BY_EXT.bmp!,
  'image/x-ms-bmp': IMAGE_FORMAT_BY_EXT.bmp!,
  'image/avif': IMAGE_FORMAT_BY_EXT.avif!
}

function getExtension(name: string): string {
  const base = basename(name)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot + 1).toLowerCase()
}

function normalizeMime(raw?: string): string {
  if (!raw) return ''
  return raw.split(';')[0]?.trim().toLowerCase() ?? ''
}

function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    chmodSync(dir, 0o700)
  } catch {
    // Ignore chmod errors on non-POSIX filesystems.
  }
}

/** Sanitizes an attachment filename into a safe single-segment basename preserving extensions. */
export function sanitizeAttachmentFileName(rawName: string): string {
  if (typeof rawName !== 'string') return 'file'
  const normalizedSlashes = rawName.replaceAll('\\', '/')
  const segments = normalizedSlashes.split('/').filter((seg) => seg.length > 0)
  const last = segments[segments.length - 1] ?? ''
  // eslint-disable-next-line no-control-regex
  const cleaned = last.replace(/[\x00-\x1f\x7f]/g, '').trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'file'
  if (cleaned.length <= MAX_SANITIZED_FILENAME_LEN) return cleaned

  const dot = cleaned.lastIndexOf('.')
  if (dot > 0 && dot < cleaned.length - 1) {
    const ext = cleaned.slice(dot)
    if (ext.length <= 24) {
      const stemBudget = Math.max(1, MAX_SANITIZED_FILENAME_LEN - ext.length)
      return `${cleaned.slice(0, stemBudget).trimEnd()}${ext}`
    }
  }
  return cleaned.slice(0, MAX_SANITIZED_FILENAME_LEN).trimEnd() || 'file'
}

/** Returns true iff `id` is a safe single-segment session or attachment directory ID. */
export function isValidSessionAttachmentId(id: string): boolean {
  return typeof id === 'string' && SESSION_ATTACHMENT_ID_RE.test(id)
}

/** Returns true iff `storageName` is a valid staged non-image draft key (`<id>/<filename>`). */
export function isValidDraftFileStorageName(storageName: string): boolean {
  if (typeof storageName !== 'string') return false
  const slash = storageName.indexOf('/')
  if (slash <= 0 || slash !== storageName.lastIndexOf('/')) return false
  const id = storageName.slice(0, slash)
  const fileName = storageName.slice(slash + 1)
  if (!DRAFT_ID_RE.test(id)) return false
  if (
    !fileName ||
    fileName === '.' ||
    fileName === '..' ||
    fileName.includes('\\') ||
    fileName.includes('\0')
  ) {
    return false
  }
  return true
}

/** Returns the root directory for persisted per-session chat attachments (`~/.piframe/chat-attachments`). */
export function getChatAttachmentsRootDir(piframeHomeDirOverride?: string): string {
  return join(resolvePiframeHomeDir(piframeHomeDirOverride), CHAT_ATTACHMENTS_DIRNAME)
}

function sniffImageFormat(header: Uint8Array): ImageFormatInfo | null {
  if (
    header.byteLength >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47
  ) {
    return IMAGE_FORMAT_BY_EXT.png!
  }
  if (header.byteLength >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return IMAGE_FORMAT_BY_EXT.jpg!
  }
  if (
    header.byteLength >= 6 &&
    header[0] === 0x47 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x38
  ) {
    return IMAGE_FORMAT_BY_EXT.gif!
  }
  if (
    header.byteLength >= 12 &&
    header[0] === 0x52 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x46 &&
    header[8] === 0x57 &&
    header[9] === 0x45 &&
    header[10] === 0x42 &&
    header[11] === 0x50
  ) {
    return IMAGE_FORMAT_BY_EXT.webp!
  }
  if (header.byteLength >= 2 && header[0] === 0x42 && header[1] === 0x4d) {
    return IMAGE_FORMAT_BY_EXT.bmp!
  }
  if (
    header.byteLength >= 12 &&
    header[4] === 0x66 &&
    header[5] === 0x74 &&
    header[6] === 0x79 &&
    header[7] === 0x70
  ) {
    const brand = String.fromCharCode(header[8]!, header[9]!, header[10]!, header[11]!)
    if (brand === 'avif' || brand === 'avis') return IMAGE_FORMAT_BY_EXT.avif!
  }
  return null
}

function resolveImageFormat(
  name: string,
  mimeType: string | undefined,
  header: Uint8Array
): ImageFormatInfo | null {
  const sniffed = sniffImageFormat(header)
  if (sniffed) return sniffed
  const byMime = IMAGE_FORMAT_BY_MIME[normalizeMime(mimeType)]
  if (byMime) return byMime
  const byExt = IMAGE_FORMAT_BY_EXT[getExtension(name)]
  if (byExt) return byExt
  return null
}

function readHeaderBytes(sourcePath: string, size: number): Uint8Array {
  if (size <= 0) return new Uint8Array(0)
  const len = Math.min(32, size)
  const buf = Buffer.alloc(len)
  const fd = openSync(sourcePath, 'r')
  try {
    const bytesRead = readSync(fd, buf, 0, len, 0)
    return buf.subarray(0, bytesRead)
  } finally {
    closeSync(fd)
  }
}

function normalizeBytes(input: Uint8Array | ArrayBuffer): Uint8Array {
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) {
    const view = input as ArrayBufferView
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  }
  throw new Error('Expected Uint8Array or ArrayBuffer.')
}

function ensureChatMediaDir(stagingDirOverride?: string): string {
  const dir = getChatMediaStagingDir(stagingDirOverride)
  ensurePrivateDir(dir)
  return dir
}

function resolveStagingOptions(
  stagingDirOrOptions?: string | StageChatMediaOptions
): StageChatMediaOptions {
  if (typeof stagingDirOrOptions === 'string') {
    return { stagingDirOverride: stagingDirOrOptions }
  }
  return stagingDirOrOptions ?? {}
}

/**
 * Stages dropped, pasted, or picked attachments:
 * - Images: copied into ephemeral OS temp chat-media dir for base64 `prompt.images`.
 * - Project non-image files: referenced in place (`source: 'project'`, no copy).
 * - External/in-memory non-image files: copied into `<stagingDir>/files/<id>/<sanitizedName>`.
 */
export function stageChatMediaEntries(
  entries: readonly MediaStagingInput[],
  stagingDirOrOptions?: string | StageChatMediaOptions
): StagedChatMediaResult {
  const options = resolveStagingOptions(stagingDirOrOptions)
  const attachments: ChatAttachment[] = []
  const rejected: Array<{ name: string; reason: string }> = []

  let realProjectRoot: string | null = null
  if (options.projectPath) {
    try {
      realProjectRoot = getRealProjectRoot(options.projectPath)
    } catch {
      realProjectRoot = null
    }
  }

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]
    if (!entry) continue
    const rawName =
      typeof entry.name === 'string' && entry.name.trim().length > 0
        ? entry.name.trim()
        : entry.sourcePath
          ? basename(entry.sourcePath)
          : `file-${i + 1}`
    const displayName = sanitizeAttachmentFileName(rawName)

    let bytes: Uint8Array | null = null
    let sourcePath: string | null = null
    let size = 0

    if (typeof entry.sourcePath === 'string' && entry.sourcePath.trim().length > 0) {
      sourcePath = entry.sourcePath.trim()
      try {
        const stat = statSync(sourcePath)
        if (stat.isDirectory()) {
          rejected.push({ name: displayName, reason: 'Folders cannot be attached.' })
          continue
        }
        if (!stat.isFile()) {
          rejected.push({ name: displayName, reason: 'Not a regular file.' })
          continue
        }
        size = stat.size
      } catch {
        rejected.push({ name: displayName, reason: 'File could not be read.' })
        continue
      }
    } else if (entry.bytes !== undefined) {
      try {
        bytes = normalizeBytes(entry.bytes)
        size = bytes.byteLength
      } catch {
        rejected.push({ name: displayName, reason: 'Invalid file payload.' })
        continue
      }
    } else {
      rejected.push({ name: displayName, reason: 'Empty attachment.' })
      continue
    }

    // Detect if sourcePath resolves inside the open project.
    let projectRelPath: string | null = null
    if (sourcePath && realProjectRoot) {
      try {
        const realSource = realpathSync(sourcePath)
        const rel = toProjectRelPath(realProjectRoot, realSource)
        if (rel !== null && rel.length > 0) {
          if (options.isProtectedProjectPath?.(rel)) {
            rejected.push({ name: displayName, reason: PROTECTED_FILE_REJECT_REASON })
            continue
          }
          projectRelPath = rel
        }
      } catch {
        // Treat as external if realpath fails.
      }
    }

    let header: Uint8Array
    try {
      header = bytes ? bytes.subarray(0, 32) : readHeaderBytes(sourcePath!, size)
    } catch {
      rejected.push({ name: displayName, reason: 'Could not read file header.' })
      continue
    }

    const imageFormat = resolveImageFormat(displayName, entry.mimeType, header)
    if (imageFormat) {
      if (size === 0) {
        rejected.push({ name: displayName, reason: 'File is empty.' })
        continue
      }
      if (size > MAX_CHAT_IMAGE_BYTES) {
        rejected.push({
          name: displayName,
          reason: `Image exceeds maximum size (${Math.round(MAX_CHAT_IMAGE_BYTES / (1024 * 1024))} MB).`
        })
        continue
      }

      const mediaDir = ensureChatMediaDir(options.stagingDirOverride)
      const id = randomUUID().replace(/-/g, '')
      const storageName = `${id}.${imageFormat.ext}`
      const destPath = join(mediaDir, storageName)

      try {
        if (sourcePath) {
          copyFileSync(sourcePath, destPath)
        } else if (bytes) {
          writeFileSync(destPath, bytes)
        }
      } catch {
        rejected.push({ name: displayName, reason: 'Failed to stage image attachment.' })
        continue
      }

      attachments.push({
        id,
        kind: 'image',
        name: displayName,
        mimeType: imageFormat.mimeType,
        size,
        storageName,
        url: toChatMediaUrl(storageName)
      })
      continue
    }

    // Non-image file inside the open project: reference in place without copying.
    const normalizedMime = normalizeMime(entry.mimeType)
    if (projectRelPath !== null) {
      attachments.push({
        id: randomUUID().replace(/-/g, ''),
        kind: 'file',
        source: 'project',
        name: displayName,
        mimeType: normalizedMime,
        size,
        filePath: projectRelPath,
        storageName: '',
        url: ''
      })
      continue
    }

    // External or in-memory non-image file: stage ephemerally under `<stagingDir>/files/<id>/<sanitizedName>`.
    if (size > MAX_CHAT_FILE_BYTES) {
      rejected.push({
        name: displayName,
        reason: `File exceeds maximum size (${Math.round(MAX_CHAT_FILE_BYTES / (1024 * 1024))} MB).`
      })
      continue
    }

    const mediaDir = ensureChatMediaDir(options.stagingDirOverride)
    const id = randomUUID().replace(/-/g, '')
    const draftDir = join(mediaDir, DRAFT_FILES_SUBDIR, id)
    const storageName = `${id}/${displayName}`
    const destPath = join(draftDir, displayName)

    try {
      ensurePrivateDir(draftDir)
      if (sourcePath) {
        copyFileSync(sourcePath, destPath)
      } else if (bytes) {
        writeFileSync(destPath, bytes)
      }
    } catch {
      try {
        rmSync(draftDir, { recursive: true, force: true })
      } catch {
        // Best-effort cleanup.
      }
      rejected.push({ name: displayName, reason: 'Failed to stage file attachment.' })
      continue
    }

    attachments.push({
      id,
      kind: 'file',
      source: 'staged',
      name: displayName,
      mimeType: normalizedMime,
      size,
      storageName,
      url: ''
    })
  }

  return { attachments, rejected }
}

/** Stages an existing file from the project (images are staged for base64; non-images are referenced in place). */
export function stageProjectChatMedia(
  projectPath: string,
  relPath: string,
  stagingDirOrOptions?: string | StageChatMediaOptions
): StagedChatMediaResult {
  const options = resolveStagingOptions(stagingDirOrOptions)
  if (options.isProtectedProjectPath?.(relPath)) {
    return {
      attachments: [],
      rejected: [{ name: sanitizeAttachmentFileName(relPath), reason: PROTECTED_FILE_REJECT_REASON }]
    }
  }
  const absPath = resolveProjectPath(projectPath, relPath, { mustExist: true })
  return stageChatMediaEntries([{ name: basename(absPath), sourcePath: absPath }], {
    ...options,
    projectPath
  })
}

/** Removes a previously staged draft image or draft non-image file from the per-process OS temp dir. */
export function discardChatMedia(storageName: string, stagingDirOverride?: string): void {
  if (typeof storageName !== 'string' || !storageName) return
  const dir = peekChatMediaStagingDir(stagingDirOverride)
  if (!dir) return

  if (isValidChatMediaFileName(storageName)) {
    const target = join(dir, storageName)
    try {
      if (existsSync(target)) rmSync(target, { force: true })
    } catch {
      // Best-effort cleanup.
    }
    return
  }

  if (isValidDraftFileStorageName(storageName)) {
    const id = storageName.slice(0, storageName.indexOf('/'))
    const targetDir = join(dir, DRAFT_FILES_SUBDIR, id)
    try {
      if (existsSync(targetDir)) rmSync(targetDir, { recursive: true, force: true })
    } catch {
      // Best-effort cleanup.
    }
  }
}

/** Removes the per-process staged chat media temp folder (called on app quit). */
export function cleanupChatMediaStagingDir(stagingDirOverride?: string): void {
  const dir = peekChatMediaStagingDir(stagingDirOverride)
  if (!dir) return
  try {
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true })
    }
  } catch {
    // Best-effort cleanup.
  }
  if (!stagingDirOverride) {
    resetChatMediaStagingDir()
  }
}

/** Reads staged chat image attachments and converts them to base64 `ImageContent` records for `prompt.images`. */
export function readChatImageContents(
  attachments: readonly ChatAttachment[],
  normalizeImage?: PiImageNormalizer,
  stagingDirOverride?: string
): ImageContent[] {
  const mediaDir = peekChatMediaStagingDir(stagingDirOverride)
  if (!mediaDir) return []
  const out: ImageContent[] = []
  for (const att of attachments) {
    if (att.kind !== 'image' || !isValidChatMediaFileName(att.storageName)) continue
    const absPath = join(mediaDir, att.storageName)
    if (!existsSync(absPath)) continue
    let bytes: Uint8Array = readFileSync(absPath)
    let mimeType = att.mimeType
    if (normalizeImage) {
      const normalized = normalizeImage(bytes, mimeType)
      if (normalized) {
        bytes = normalized.bytes
        mimeType = normalized.mimeType
      }
    }
    out.push({
      type: 'image',
      data: Buffer.from(bytes).toString('base64'),
      mimeType
    })
  }
  return out
}

function measureDirFiles(dir: string): { fileCount: number; totalBytes: number } {
  let fileCount = 0
  let totalBytes = 0
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return { fileCount: 0, totalBytes: 0 }
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      const sub = measureDirFiles(full)
      fileCount += sub.fileCount
      totalBytes += sub.totalBytes
    } else if (entry.isFile()) {
      try {
        const st = statSync(full)
        fileCount += 1
        totalBytes += st.size
      } catch {
        // Ignore racing deletions.
      }
    }
  }
  return { fileCount, totalBytes }
}

function removeDirIfEmpty(dir: string): void {
  try {
    if (existsSync(dir) && readdirSync(dir).length === 0) {
      rmSync(dir, { recursive: true, force: true })
    }
  } catch {
    // Best-effort cleanup.
  }
}

/** Returns file count and total bytes stored for a single session under `~/.piframe/chat-attachments/<sessionId>`. */
export function getSessionAttachmentStats(
  sessionId: string,
  piframeHomeDirOverride?: string
): ChatAttachmentStorageStats {
  if (!isValidSessionAttachmentId(sessionId)) {
    return { fileCount: 0, totalBytes: 0, sessionCount: 0 }
  }
  const sessionDir = join(getChatAttachmentsRootDir(piframeHomeDirOverride), sessionId)
  if (!existsSync(sessionDir)) {
    return { fileCount: 0, totalBytes: 0, sessionCount: 0 }
  }
  const { fileCount, totalBytes } = measureDirFiles(sessionDir)
  return {
    fileCount,
    totalBytes,
    sessionCount: fileCount > 0 ? 1 : 0
  }
}

/** Removes all persisted chat attachments for a single session. */
export function cleanupSessionAttachments(
  sessionId: string,
  piframeHomeDirOverride?: string
): ChatAttachmentCleanupResult {
  if (!isValidSessionAttachmentId(sessionId)) {
    return { removedFiles: 0, freedBytes: 0, removedSessions: 0 }
  }
  const sessionDir = join(getChatAttachmentsRootDir(piframeHomeDirOverride), sessionId)
  if (!existsSync(sessionDir)) {
    return { removedFiles: 0, freedBytes: 0, removedSessions: 0 }
  }
  const { fileCount, totalBytes } = measureDirFiles(sessionDir)
  try {
    rmSync(sessionDir, { recursive: true, force: true })
  } catch {
    return { removedFiles: 0, freedBytes: 0, removedSessions: 0 }
  }
  return {
    removedFiles: fileCount,
    freedBytes: totalBytes,
    removedSessions: fileCount > 0 ? 1 : 0
  }
}

/** Returns aggregate file count, session count, and bytes across all sessions under `~/.piframe/chat-attachments/`. */
export function getAllAttachmentStats(piframeHomeDirOverride?: string): ChatAttachmentStorageStats {
  const rootDir = getChatAttachmentsRootDir(piframeHomeDirOverride)
  if (!existsSync(rootDir)) {
    return { fileCount: 0, totalBytes: 0, sessionCount: 0 }
  }
  let entries
  try {
    entries = readdirSync(rootDir, { withFileTypes: true })
  } catch {
    return { fileCount: 0, totalBytes: 0, sessionCount: 0 }
  }
  let fileCount = 0
  let totalBytes = 0
  let sessionCount = 0
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue
    if (!isValidSessionAttachmentId(entry.name)) continue
    const measured = measureDirFiles(join(rootDir, entry.name))
    if (measured.fileCount > 0) {
      fileCount += measured.fileCount
      totalBytes += measured.totalBytes
      sessionCount += 1
    }
  }
  return { fileCount, totalBytes, sessionCount }
}

/** Removes all persisted chat attachments across all sessions. */
export function cleanupAllAttachments(piframeHomeDirOverride?: string): ChatAttachmentCleanupResult {
  const rootDir = getChatAttachmentsRootDir(piframeHomeDirOverride)
  if (!existsSync(rootDir)) {
    return { removedFiles: 0, freedBytes: 0, removedSessions: 0 }
  }
  let entries
  try {
    entries = readdirSync(rootDir, { withFileTypes: true })
  } catch {
    return { removedFiles: 0, freedBytes: 0, removedSessions: 0 }
  }
  let removedFiles = 0
  let freedBytes = 0
  let removedSessions = 0
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue
    if (!isValidSessionAttachmentId(entry.name)) continue
    const sessionDir = join(rootDir, entry.name)
    const measured = measureDirFiles(sessionDir)
    try {
      rmSync(sessionDir, { recursive: true, force: true })
      removedFiles += measured.fileCount
      freedBytes += measured.totalBytes
      if (measured.fileCount > 0) removedSessions += 1
    } catch {
      // Best-effort cleanup.
    }
  }
  return { removedFiles, freedBytes, removedSessions }
}

/**
 * Validates that `filePath` is an existing regular file strictly inside
 * `<piframeHome>/chat-attachments/` (blocking traversal and symlink escapes).
 */
export function resolveRevealableAttachmentPath(
  filePath: string,
  piframeHomeDirOverride?: string
): string | null {
  if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0')) return null
  const rootDir = getChatAttachmentsRootDir(piframeHomeDirOverride)
  if (!existsSync(rootDir)) return null
  try {
    const realRoot = realpathSync(rootDir)
    const candidate = resolve(filePath)
    const realTarget = realpathSync(candidate)
    if (!isPathInsideRoot(realRoot, realTarget) || realTarget === realRoot) return null
    const st = statSync(realTarget)
    if (!st.isFile()) return null
    return realTarget
  } catch {
    return null
  }
}

/** Drafts belong to the project service. Only accepted prompts belong to a session. */
export class ChatMediaStore {
  private readonly drafts = new Set<string>()
  private readonly pending = new Map<string, Map<string, string>>()

  constructor(
    private readonly dir?: string,
    private readonly normalize?: PiImageNormalizer,
    private readonly piframeHomeDir?: string
  ) {}

  private remember(result: StagedChatMediaResult): StagedChatMediaResult {
    for (const attachment of result.attachments) {
      if (attachment.storageName) this.drafts.add(attachment.storageName)
    }
    return result
  }

  stage(
    entries: MediaStagingInput[],
    projectContext?: Pick<StageChatMediaOptions, 'projectPath' | 'isProtectedProjectPath'>
  ): StagedChatMediaResult {
    return this.remember(
      stageChatMediaEntries(entries, {
        stagingDirOverride: this.dir,
        ...projectContext
      })
    )
  }

  stageProject(
    project: string,
    file: string,
    isProtectedProjectPath?: (relPath: string) => boolean
  ): StagedChatMediaResult {
    return this.remember(
      stageProjectChatMedia(project, file, {
        stagingDirOverride: this.dir,
        isProtectedProjectPath
      })
    )
  }

  discard(name: string): void {
    if (!name) return
    this.drafts.delete(name)
    discardChatMedia(name, this.dir)
  }

  prepare(attachments: ChatAttachment[]): ImageContent[] {
    const imageAttachments = attachments.filter((att) => att.kind === 'image')
    const images = readChatImageContents(imageAttachments, this.normalize, this.dir)
    if (images.length !== imageAttachments.length) {
      throw new Error('An attached image is unavailable. Remove it or attach it again.')
    }
    return images
  }

  /**
   * Copies staged draft non-image files into `~/.piframe/chat-attachments/<sessionId>/<attId>/<name>`
   * and re-validates project file references. Call `finalize()` once Pi preflight accepts the prompt
   * (deleting drafts) or `rollback()` on failure (removing copied session files, keeping drafts).
   */
  commitFiles(
    sessionId: string,
    attachments: readonly ChatAttachment[],
    projectContext?: Pick<StageChatMediaOptions, 'projectPath' | 'isProtectedProjectPath'>
  ): PreparedFileAttachments {
    const fileAttachments = attachments.filter((att) => att.kind === 'file')
    if (fileAttachments.length === 0) {
      return { files: [], finalize: () => {}, rollback: () => {} }
    }
    if (!isValidSessionAttachmentId(sessionId)) {
      throw new Error('Invalid session identifier for file attachments.')
    }

    const rootDir = getChatAttachmentsRootDir(this.piframeHomeDir)
    const sessionDir = join(rootDir, sessionId)
    const committed: CommittedFileAttachment[] = []
    const createdDirs: string[] = []

    const rollback = (): void => {
      for (const dir of createdDirs) {
        try {
          rmSync(dir, { recursive: true, force: true })
        } catch {
          // Best-effort rollback.
        }
      }
      removeDirIfEmpty(sessionDir)
    }

    try {
      for (const att of fileAttachments) {
        if (att.source === 'project') {
          if (!projectContext?.projectPath || !att.filePath) {
            throw new Error(`Attached project file "${att.name}" is unavailable.`)
          }
          if (projectContext.isProtectedProjectPath?.(att.filePath)) {
            throw new Error(PROTECTED_FILE_REJECT_REASON)
          }
          const absPath = resolveProjectPath(projectContext.projectPath, att.filePath, {
            mustExist: true
          })
          const realProjectRoot = getRealProjectRoot(projectContext.projectPath)
          const realSource = realpathSync(absPath)
          const normalizedRel = toProjectRelPath(realProjectRoot, realSource)
          if (!normalizedRel) {
            throw new Error(`Attached project file "${att.name}" is unavailable.`)
          }
          if (projectContext.isProtectedProjectPath?.(normalizedRel)) {
            throw new Error(PROTECTED_FILE_REJECT_REASON)
          }
          const st = statSync(realSource)
          if (!st.isFile()) {
            throw new Error(`Attached project file "${att.name}" is not a regular file.`)
          }
          committed.push({
            id: att.id,
            name: att.name,
            source: 'project',
            path: normalizedRel,
            size: st.size
          })
          continue
        }

        // Staged external file: copy from ephemeral draft to persisted session directory.
        if (!isValidDraftFileStorageName(att.storageName)) {
          throw new Error(`Attached file "${att.name}" is unavailable. Remove it or attach it again.`)
        }
        const stagingDir = peekChatMediaStagingDir(this.dir)
        if (!stagingDir) {
          throw new Error(`Attached file "${att.name}" is unavailable. Remove it or attach it again.`)
        }
        const draftPath = join(stagingDir, DRAFT_FILES_SUBDIR, att.storageName)
        if (!existsSync(draftPath)) {
          throw new Error(`Attached file "${att.name}" is unavailable. Remove it or attach it again.`)
        }
        const draftStat = statSync(draftPath)
        if (!draftStat.isFile()) {
          throw new Error(`Attached file "${att.name}" is unavailable. Remove it or attach it again.`)
        }

        const attDirId = isValidSessionAttachmentId(att.id)
          ? att.id
          : randomUUID().replace(/-/g, '')
        const safeName = sanitizeAttachmentFileName(att.name || basename(draftPath))
        ensurePrivateDir(rootDir)
        ensurePrivateDir(sessionDir)
        const destDir = join(sessionDir, attDirId)
        ensurePrivateDir(destDir)
        createdDirs.push(destDir)
        const destPath = join(destDir, safeName)
        copyFileSync(draftPath, destPath)

        committed.push({
          id: attDirId,
          name: safeName,
          source: 'staged',
          path: destPath,
          size: draftStat.size,
          draftStorageName: att.storageName,
          committedDir: destDir
        })
      }
    } catch (err) {
      rollback()
      throw err
    }

    let settled = false
    return {
      files: committed,
      finalize: () => {
        if (settled) return
        settled = true
        for (const item of committed) {
          if (item.draftStorageName) {
            this.discard(item.draftStorageName)
          }
        }
      },
      rollback: () => {
        if (settled) return
        settled = true
        rollback()
      }
    }
  }

  getSessionStats(sessionId: string): ChatAttachmentStorageStats {
    return getSessionAttachmentStats(sessionId, this.piframeHomeDir)
  }

  cleanupSession(sessionId: string): ChatAttachmentCleanupResult {
    return cleanupSessionAttachments(sessionId, this.piframeHomeDir)
  }

  getAllStats(): ChatAttachmentStorageStats {
    return getAllAttachmentStats(this.piframeHomeDir)
  }

  cleanupAll(): ChatAttachmentCleanupResult {
    return cleanupAllAttachments(this.piframeHomeDir)
  }

  resolveRevealablePath(filePath: string): string | null {
    return resolveRevealableAttachmentPath(filePath, this.piframeHomeDir)
  }

  // A queued steer may be accepted long before its user message is displayed.
  accept(id: string, attachments: ChatAttachment[], images: ImageContent[]): void {
    const imageAttachments = attachments.filter((att) => att.kind === 'image')
    if (imageAttachments.length === 0) return
    const pending = this.pending.get(id) ?? new Map<string, string>()
    this.pending.set(id, pending)
    imageAttachments.forEach(({ storageName }, i) => {
      this.drafts.delete(storageName)
      pending.set(storageName, images[i]!.data)
    })
  }

  previewReady(id: string, content: unknown): void {
    const pending = this.pending.get(id)
    if (!pending || !Array.isArray(content)) return
    for (const block of content) {
      if (block?.type !== 'image') continue
      for (const [name, data] of pending) {
        if (block.data !== data) continue
        pending.delete(name)
        this.discard(name)
        break
      }
    }
    if (!pending.size) this.pending.delete(id)
  }

  releaseSession(id: string): void {
    for (const name of this.pending.get(id)?.keys() ?? []) this.discard(name)
    this.pending.delete(id)
  }

  dispose(): void {
    for (const id of this.pending.keys()) this.releaseSession(id)
    for (const name of this.drafts) this.discard(name)
  }
}
