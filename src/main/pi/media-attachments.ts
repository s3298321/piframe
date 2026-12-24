/**
 * Image-only chat attachment staging and base64 encoding for `prompt.images`.
 *
 * Staged images are stored ephemerally under `os.tmpdir()/piframe-chat-media/` so the
 * renderer can display composer thumbnails via `piframe-asset://chat-media/<storageName>`
 * without touching the opened folder. Once sent, base64 `ImageContent` is embedded directly
 * in Pi's JSONL session file and temporary staged files are cleaned up.
 */

import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, join } from 'node:path'
import type { ChatAttachment, StagedChatMediaResult } from '../../shared/types'
import {
  getChatMediaStagingDir,
  isValidChatMediaFileName,
  peekChatMediaStagingDir,
  resetChatMediaStagingDir,
  resolveVaultPath,
  toChatMediaUrl
} from '../vault/paths'
import type { ImageContent, PiImageNormalizer } from './types'

export const MAX_CHAT_IMAGE_BYTES = 20 * 1024 * 1024

export interface MediaStagingInput {
  name?: string
  mimeType?: string
  sourcePath?: string
  bytes?: Uint8Array | ArrayBuffer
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
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Stages dropped/pasted image entries into the ephemeral OS temp chat-media directory. */
export function stageChatMediaEntries(
  entries: readonly MediaStagingInput[],
  stagingDirOverride?: string
): StagedChatMediaResult {
  const attachments: ChatAttachment[] = []
  const rejected: Array<{ name: string; reason: string }> = []
  const mediaDir = ensureChatMediaDir(stagingDirOverride)

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]
    if (!entry) continue
    const displayName =
      typeof entry.name === 'string' && entry.name.trim().length > 0
        ? basename(entry.name.trim())
        : entry.sourcePath
          ? basename(entry.sourcePath)
          : `image-${i + 1}`

    let bytes: Uint8Array | null = null
    let sourcePath: string | null = null
    let size = 0

    if (typeof entry.sourcePath === 'string' && entry.sourcePath.trim().length > 0) {
      sourcePath = entry.sourcePath.trim()
      try {
        const stat = statSync(sourcePath)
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
        rejected.push({ name: displayName, reason: 'Invalid image payload.' })
        continue
      }
    } else {
      rejected.push({ name: displayName, reason: 'Empty attachment.' })
      continue
    }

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

    let header: Uint8Array
    try {
      header = bytes ? bytes.subarray(0, 32) : readFileSync(sourcePath!).subarray(0, 32)
    } catch {
      rejected.push({ name: displayName, reason: 'Could not read image header.' })
      continue
    }

    const format = resolveImageFormat(displayName, entry.mimeType, header)
    if (!format) {
      rejected.push({
        name: displayName,
        reason: 'Only image attachments (PNG, JPEG, WebP, GIF, BMP, AVIF) are supported.'
      })
      continue
    }

    const id = randomUUID().replace(/-/g, '')
    const storageName = `${id}.${format.ext}`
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
      mimeType: format.mimeType,
      size,
      storageName,
      url: toChatMediaUrl(storageName)
    })
  }

  return { attachments, rejected }
}

/** Stages an existing image file from the vault into the ephemeral OS temp chat-media directory. */
export function stageVaultChatMedia(
  vaultPath: string,
  relPath: string,
  stagingDirOverride?: string
): StagedChatMediaResult {
  const absPath = resolveVaultPath(vaultPath, relPath, { mustExist: true })
  return stageChatMediaEntries(
    [{ name: basename(absPath), sourcePath: absPath }],
    stagingDirOverride
  )
}

/** Removes a previously staged image from the per-process OS temp chat-media directory. */
export function discardChatMedia(storageName: string, stagingDirOverride?: string): void {
  if (!isValidChatMediaFileName(storageName)) return
  const dir = peekChatMediaStagingDir(stagingDirOverride)
  if (!dir) return
  const target = join(dir, storageName)
  try {
    if (existsSync(target)) rmSync(target, { force: true })
  } catch {
    // Best-effort cleanup.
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

/** Drafts belong to the vault service. Only accepted prompts belong to a session. */
export class ChatMediaStore {
  private readonly drafts = new Set<string>()
  private readonly pending = new Map<string, Map<string, string>>()

  constructor(private readonly dir?: string, private readonly normalize?: PiImageNormalizer) {}

  private remember(result: StagedChatMediaResult): StagedChatMediaResult {
    for (const attachment of result.attachments) this.drafts.add(attachment.storageName)
    return result
  }

  stage(entries: MediaStagingInput[]): StagedChatMediaResult {
    return this.remember(stageChatMediaEntries(entries, this.dir))
  }

  stageVault(vault: string, file: string): StagedChatMediaResult {
    return this.remember(stageVaultChatMedia(vault, file, this.dir))
  }

  discard(name: string): void {
    this.drafts.delete(name)
    discardChatMedia(name, this.dir)
  }

  prepare(attachments: ChatAttachment[]): ImageContent[] {
    const images = readChatImageContents(attachments, this.normalize, this.dir)
    if (images.length !== attachments.length) {
      throw new Error('An attached image is unavailable. Remove it or attach it again.')
    }
    return images
  }

  // A queued steer may be accepted long before its user message is displayed.
  accept(id: string, attachments: ChatAttachment[], images: ImageContent[]): void {
    const pending = this.pending.get(id) ?? new Map<string, string>()
    this.pending.set(id, pending)
    attachments.forEach(({ storageName }, i) => {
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
