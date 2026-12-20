/**
 * Chat image & video attachment staging, model capability resolution, and provider payload injection.
 *
 * Images are passed natively through pi-coding-agent's `ImageContent` pipeline (which normalizes,
 * resizes, and translates images for every pi-ai provider API).
 *
 * Videos are stored inside `<vault>/.piframe/chat-media/`, referenced in user turns via lightweight
 * markers (`[[piframe-video:<id>]]`) so JSONL transcripts stay compact, and injected into the exact
 * wire format expected by each video-capable provider API in `before_provider_request`.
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
import type { ImageContent } from '@earendil-works/pi-ai'
import type {
  ChatAttachment,
  ChatAttachmentKind,
  PiModelInputModality,
  StagedChatMediaResult
} from '../../shared/types'
import {
  isValidChatMediaFileName,
  PIFRAME_CHAT_MEDIA_DIR,
  resolveVaultPath,
  toChatMediaUrl
} from '../vault/paths'
import { LLAMA_PROVIDER_ID } from './llama'

export const MAX_CHAT_IMAGE_BYTES = 20 * 1024 * 1024
export const MAX_CHAT_VIDEO_BYTES = 50 * 1024 * 1024
export const MAX_GOOGLE_INLINE_VIDEO_BYTES = 20 * 1024 * 1024
export const MAX_BEDROCK_INLINE_VIDEO_BYTES = 25 * 1024 * 1024

export const VIDEO_OMITTED_PLACEHOLDER = '(video omitted: model does not support videos)'
export const VIDEO_MISSING_PLACEHOLDER = '(video omitted: attachment file is no longer available)'

const VIDEO_MARKER_RE = /\[\[piframe-video:([a-zA-Z0-9_-]+)\]\]/g

export interface MediaStagingInput {
  name?: string
  mimeType?: string
  sourcePath?: string
  bytes?: Uint8Array | ArrayBuffer
}

export interface ModelCapabilityLike {
  api: string
  provider: string
  id: string
  name?: string
  input: readonly string[]
}

export type VideoPayloadTransport =
  | 'google-inline'
  | 'google-interactions'
  | 'bedrock-converse'
  | 'openai-chat-video-url'
  | 'llama-cpp-input-video'
  | 'openai-responses-video'

interface MediaFormatInfo {
  kind: ChatAttachmentKind
  mimeType: string
  ext: string
}

const IMAGE_FORMAT_BY_EXT: Record<string, MediaFormatInfo> = {
  png: { kind: 'image', mimeType: 'image/png', ext: 'png' },
  jpg: { kind: 'image', mimeType: 'image/jpeg', ext: 'jpg' },
  jpeg: { kind: 'image', mimeType: 'image/jpeg', ext: 'jpg' },
  webp: { kind: 'image', mimeType: 'image/webp', ext: 'webp' },
  gif: { kind: 'image', mimeType: 'image/gif', ext: 'gif' },
  bmp: { kind: 'image', mimeType: 'image/bmp', ext: 'bmp' },
  avif: { kind: 'image', mimeType: 'image/avif', ext: 'avif' }
}

const VIDEO_FORMAT_BY_EXT: Record<string, MediaFormatInfo> = {
  mp4: { kind: 'video', mimeType: 'video/mp4', ext: 'mp4' },
  m4v: { kind: 'video', mimeType: 'video/mp4', ext: 'mp4' },
  webm: { kind: 'video', mimeType: 'video/webm', ext: 'webm' },
  mov: { kind: 'video', mimeType: 'video/quicktime', ext: 'mov' },
  mpeg: { kind: 'video', mimeType: 'video/mpeg', ext: 'mpeg' },
  mpg: { kind: 'video', mimeType: 'video/mpeg', ext: 'mpg' },
  avi: { kind: 'video', mimeType: 'video/x-msvideo', ext: 'avi' },
  mkv: { kind: 'video', mimeType: 'video/x-matroska', ext: 'mkv' },
  flv: { kind: 'video', mimeType: 'video/x-flv', ext: 'flv' },
  wmv: { kind: 'video', mimeType: 'video/x-ms-wmv', ext: 'wmv' },
  '3gp': { kind: 'video', mimeType: 'video/3gpp', ext: '3gp' },
  '3gpp': { kind: 'video', mimeType: 'video/3gpp', ext: '3gp' }
}

const MEDIA_FORMAT_BY_MIME: Record<string, MediaFormatInfo> = {
  'image/png': IMAGE_FORMAT_BY_EXT.png!,
  'image/jpeg': IMAGE_FORMAT_BY_EXT.jpg!,
  'image/jpg': IMAGE_FORMAT_BY_EXT.jpg!,
  'image/webp': IMAGE_FORMAT_BY_EXT.webp!,
  'image/gif': IMAGE_FORMAT_BY_EXT.gif!,
  'image/bmp': IMAGE_FORMAT_BY_EXT.bmp!,
  'image/x-ms-bmp': IMAGE_FORMAT_BY_EXT.bmp!,
  'image/avif': IMAGE_FORMAT_BY_EXT.avif!,
  'video/mp4': VIDEO_FORMAT_BY_EXT.mp4!,
  'video/x-m4v': VIDEO_FORMAT_BY_EXT.mp4!,
  'video/webm': VIDEO_FORMAT_BY_EXT.webm!,
  'video/quicktime': VIDEO_FORMAT_BY_EXT.mov!,
  'video/mov': VIDEO_FORMAT_BY_EXT.mov!,
  'video/mpeg': VIDEO_FORMAT_BY_EXT.mpeg!,
  'video/mpg': VIDEO_FORMAT_BY_EXT.mpg!,
  'video/x-msvideo': VIDEO_FORMAT_BY_EXT.avi!,
  'video/avi': VIDEO_FORMAT_BY_EXT.avi!,
  'video/x-matroska': VIDEO_FORMAT_BY_EXT.mkv!,
  'video/mkv': VIDEO_FORMAT_BY_EXT.mkv!,
  'video/x-flv': VIDEO_FORMAT_BY_EXT.flv!,
  'video/flv': VIDEO_FORMAT_BY_EXT.flv!,
  'video/x-ms-wmv': VIDEO_FORMAT_BY_EXT.wmv!,
  'video/wmv': VIDEO_FORMAT_BY_EXT.wmv!,
  'video/3gpp': VIDEO_FORMAT_BY_EXT['3gp']!
}

type BedrockVideoFormat =
  | 'flv'
  | 'mkv'
  | 'mov'
  | 'mp4'
  | 'mpeg'
  | 'mpg'
  | 'three_gp'
  | 'webm'
  | 'wmv'

const BEDROCK_VIDEO_FORMAT_BY_MIME: Record<string, BedrockVideoFormat> = {
  'video/mp4': 'mp4',
  'video/x-m4v': 'mp4',
  'video/quicktime': 'mov',
  'video/mov': 'mov',
  'video/x-matroska': 'mkv',
  'video/mkv': 'mkv',
  'video/webm': 'webm',
  'video/x-flv': 'flv',
  'video/flv': 'flv',
  'video/mpeg': 'mpeg',
  'video/mpg': 'mpg',
  'video/x-ms-wmv': 'wmv',
  'video/wmv': 'wmv',
  'video/3gpp': 'three_gp'
}

const BEDROCK_VIDEO_FORMAT_BY_EXT: Record<string, BedrockVideoFormat> = {
  mp4: 'mp4',
  m4v: 'mp4',
  mov: 'mov',
  mkv: 'mkv',
  webm: 'webm',
  flv: 'flv',
  mpeg: 'mpeg',
  mpg: 'mpg',
  wmv: 'wmv',
  '3gp': 'three_gp',
  '3gpp': 'three_gp'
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

function sniffMediaFormat(header: Uint8Array): MediaFormatInfo | null {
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
  // ISO BMFF (mp4 / mov / 3gp / avif): bytes 4..7 === 'ftyp'
  if (
    header.byteLength >= 12 &&
    header[4] === 0x66 &&
    header[5] === 0x74 &&
    header[6] === 0x79 &&
    header[7] === 0x70
  ) {
    const brand = String.fromCharCode(header[8]!, header[9]!, header[10]!, header[11]!)
    if (brand === 'avif' || brand === 'avis') return IMAGE_FORMAT_BY_EXT.avif!
    if (brand === 'qt  ') return VIDEO_FORMAT_BY_EXT.mov!
    if (brand.startsWith('3gp')) return VIDEO_FORMAT_BY_EXT['3gp']!
    return VIDEO_FORMAT_BY_EXT.mp4!
  }
  // EBML (WebM / MKV)
  if (
    header.byteLength >= 4 &&
    header[0] === 0x1a &&
    header[1] === 0x45 &&
    header[2] === 0xdf &&
    header[3] === 0xa3
  ) {
    return VIDEO_FORMAT_BY_EXT.webm!
  }
  // AVI: RIFF....AVI
  if (
    header.byteLength >= 12 &&
    header[0] === 0x52 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x46 &&
    header[8] === 0x41 &&
    header[9] === 0x56 &&
    header[10] === 0x49 &&
    header[11] === 0x20
  ) {
    return VIDEO_FORMAT_BY_EXT.avi!
  }
  // FLV
  if (header.byteLength >= 3 && header[0] === 0x46 && header[1] === 0x4c && header[2] === 0x56) {
    return VIDEO_FORMAT_BY_EXT.flv!
  }
  // ASF / WMV
  if (
    header.byteLength >= 4 &&
    header[0] === 0x30 &&
    header[1] === 0x26 &&
    header[2] === 0xb2 &&
    header[3] === 0x75
  ) {
    return VIDEO_FORMAT_BY_EXT.wmv!
  }
  // MPEG program stream / video elementary stream
  if (
    header.byteLength >= 4 &&
    header[0] === 0x00 &&
    header[1] === 0x00 &&
    header[2] === 0x01 &&
    (header[3] === 0xba || header[3] === 0xb3)
  ) {
    return VIDEO_FORMAT_BY_EXT.mpeg!
  }
  return null
}

function classifyMedia(
  name: string,
  mimeType: string | undefined,
  header: Uint8Array
): MediaFormatInfo | null {
  const ext = getExtension(name)
  const byExt = IMAGE_FORMAT_BY_EXT[ext] ?? VIDEO_FORMAT_BY_EXT[ext] ?? null
  const normalizedMime = normalizeMime(mimeType)
  const byMime = normalizedMime ? MEDIA_FORMAT_BY_MIME[normalizedMime] ?? null : null
  const sniffed = sniffMediaFormat(header)

  // Prefer explicit extension for containers that share EBML (mkv vs webm) or ISO BMFF (mov vs mp4).
  if (byExt && (!sniffed || sniffed.kind === byExt.kind)) {
    return byExt
  }
  if (byMime && (!sniffed || sniffed.kind === byMime.kind)) {
    return byMime
  }
  return sniffed
}

function normalizeBytes(input: Uint8Array | ArrayBuffer): Uint8Array {
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) {
    const view = input as ArrayBufferView
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  }
  throw new Error('Expected binary data for media attachment.')
}

function formatSizeMb(bytes: number): string {
  const mb = bytes / (1024 * 1024)
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`
}

export function getChatMediaDir(vaultPath: string): string {
  const dir = join(vaultPath, PIFRAME_CHAT_MEDIA_DIR)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

export function resolveChatMediaPath(vaultPath: string, storageName: string): string {
  if (!isValidChatMediaFileName(storageName)) {
    throw new Error(`Invalid chat attachment filename: ${storageName}`)
  }
  return join(getChatMediaDir(vaultPath), storageName)
}

/**
 * Validate and stage dropped or pasted image/video files into `<vault>/.piframe/chat-media/`.
 */
export function stageChatMediaEntries(
  vaultPath: string,
  entries: readonly MediaStagingInput[]
): StagedChatMediaResult {
  const mediaDir = getChatMediaDir(vaultPath)
  const attachments: ChatAttachment[] = []
  const rejected: Array<{ name: string; reason: string }> = []

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]
    if (!entry || typeof entry !== 'object') continue

    const rawName =
      typeof entry.name === 'string' && entry.name.trim().length > 0
        ? basename(entry.name.trim())
        : typeof entry.sourcePath === 'string' && entry.sourcePath.trim().length > 0
          ? basename(entry.sourcePath.trim())
          : `attachment-${i + 1}`

    try {
      let size = 0
      let header: Uint8Array = new Uint8Array(0)
      let bytesToWrite: Uint8Array | null = null
      let sourceFilePath: string | null = null

      if (typeof entry.sourcePath === 'string' && entry.sourcePath.trim().length > 0) {
        const candidatePath = entry.sourcePath.trim()
        if (!existsSync(candidatePath)) {
          rejected.push({ name: rawName, reason: 'File could not be found.' })
          continue
        }
        const st = statSync(candidatePath)
        if (!st.isFile()) {
          rejected.push({ name: rawName, reason: 'Folders cannot be attached to chat.' })
          continue
        }
        size = st.size
        if (size === 0) {
          rejected.push({ name: rawName, reason: 'File is empty.' })
          continue
        }
        if (size > MAX_CHAT_VIDEO_BYTES) {
          rejected.push({
            name: rawName,
            reason: `File exceeds the ${formatSizeMb(MAX_CHAT_VIDEO_BYTES)} limit.`
          })
          continue
        }
        sourceFilePath = candidatePath
        const buf = readFileSync(candidatePath)
        header = buf.subarray(0, 32)
      } else if (entry.bytes !== undefined) {
        const rawBytes = normalizeBytes(entry.bytes)
        size = rawBytes.byteLength
        if (size === 0) {
          rejected.push({ name: rawName, reason: 'File is empty.' })
          continue
        }
        if (size > MAX_CHAT_VIDEO_BYTES) {
          rejected.push({
            name: rawName,
            reason: `File exceeds the ${formatSizeMb(MAX_CHAT_VIDEO_BYTES)} limit.`
          })
          continue
        }
        bytesToWrite = rawBytes
        header = rawBytes.subarray(0, 32)
      } else {
        rejected.push({ name: rawName, reason: 'No file data was provided.' })
        continue
      }

      const format = classifyMedia(rawName, entry.mimeType, header)
      if (!format) {
        rejected.push({
          name: rawName,
          reason: 'Unsupported file type. Only images and videos can be attached.'
        })
        continue
      }

      const maxBytes = format.kind === 'image' ? MAX_CHAT_IMAGE_BYTES : MAX_CHAT_VIDEO_BYTES
      if (size > maxBytes) {
        rejected.push({
          name: rawName,
          reason: `${format.kind === 'image' ? 'Image' : 'Video'} exceeds the ${formatSizeMb(maxBytes)} limit.`
        })
        continue
      }

      const id = randomUUID()
      const storageName = `${id}.${format.ext}`
      const targetPath = join(mediaDir, storageName)
      if (sourceFilePath) {
        copyFileSync(sourceFilePath, targetPath)
      } else if (bytesToWrite) {
        writeFileSync(targetPath, bytesToWrite, { mode: 0o600 })
      }

      const displayName =
        rawName.includes('.') || !format.ext ? rawName : `${rawName}.${format.ext}`
      attachments.push({
        id,
        kind: format.kind,
        name: displayName,
        mimeType: format.mimeType,
        size,
        storageName,
        url: toChatMediaUrl(storageName)
      })
    } catch (error) {
      rejected.push({
        name: rawName,
        reason: error instanceof Error ? error.message : String(error)
      })
    }
  }

  return { attachments, rejected }
}

/**
 * Stage an image or video dragged from the vault file tree into `<vault>/.piframe/chat-media/`.
 */
export function stageVaultChatMedia(vaultPath: string, relPath: string): StagedChatMediaResult {
  const absPath = resolveVaultPath(vaultPath, relPath, { mustExist: true })
  return stageChatMediaEntries(vaultPath, [
    {
      name: basename(absPath),
      sourcePath: absPath
    }
  ])
}

export function discardChatMedia(vaultPath: string, storageName: string): void {
  if (!isValidChatMediaFileName(storageName)) return
  const target = join(vaultPath, PIFRAME_CHAT_MEDIA_DIR, storageName)
  if (existsSync(target)) {
    rmSync(target, { force: true })
  }
}

export function readChatMediaBytes(vaultPath: string, storageName: string): Uint8Array | null {
  if (!isValidChatMediaFileName(storageName)) return null
  const target = join(vaultPath, PIFRAME_CHAT_MEDIA_DIR, storageName)
  if (!existsSync(target)) return null
  try {
    return new Uint8Array(readFileSync(target))
  } catch {
    return null
  }
}

export type ImageNormalizer = (
  bytes: Uint8Array,
  mimeType: string
) => { bytes: Uint8Array; mimeType: string } | null

export function readChatImageContent(
  vaultPath: string,
  attachment: ChatAttachment,
  normalizeImage?: ImageNormalizer
): ImageContent {
  const rawBytes = readChatMediaBytes(vaultPath, attachment.storageName)
  if (!rawBytes) {
    throw new Error(`Attached image "${attachment.name}" is no longer available.`)
  }
  const normalized = normalizeImage ? normalizeImage(rawBytes, attachment.mimeType) : null
  const finalBytes = normalized?.bytes ?? rawBytes
  const finalMime = normalized?.mimeType ?? attachment.mimeType
  return {
    type: 'image',
    data: Buffer.from(finalBytes).toString('base64'),
    mimeType: finalMime
  }
}

// ============================================================================
// Provider & Model Capability Resolution
// ============================================================================

const GOOGLE_VIDEO_MODEL_RE = /(?:^|\/)(?:gemini-|deep-research-)/i
const GOOGLE_NON_VIDEO_MODEL_RE = /(?:^|\/)(?:gemma-|imagen-|veo-|embedding|text-embedding|-image(?::|$))/i
const BEDROCK_VIDEO_MODEL_RE = /(?:^|\.)(?:amazon\.nova-|twelvelabs\.pegasus)/i
const OPENAI_COMPAT_VIDEO_MODEL_RE =
  /(?:^|\/|~)(?:(?:google\/)?gemini-|amazon\/nova-|(?:qwen\/)?qwen(?:\d|\-vl|\-omni)|(?:moonshotai\/)?kimi-|(?:z-ai\/)?glm-|internvl|vila|cosmos|llava-video)/i

const OPENAI_COMPAT_MULTI_VENDOR_PROVIDERS = new Set([
  'openrouter',
  'opencode',
  'opencode-go',
  'cloudflare-ai-gateway',
  'nvidia',
  'fireworks',
  'together',
  'huggingface'
])

const QWEN_PROVIDERS = new Set([
  'qwen-token-plan',
  'qwen-token-plan-cn',
  'qwen-token-plan-individual',
  'qwen-token-plan-individual-cn'
])

const MOONSHOT_PROVIDERS = new Set(['moonshotai', 'moonshotai-cn', 'kimi-coding'])
const ZAI_PROVIDERS = new Set(['zai', 'zai-coding-cn'])

export function modelSupportsImages(model: ModelCapabilityLike): boolean {
  return model.input.includes('image')
}

/**
 * Determine how (and whether) a given model/provider accepts native video inputs.
 * Returns `null` when the model or provider API does not support native video inputs.
 */
export function resolveVideoTransport(
  model: ModelCapabilityLike,
  explicitVideoSupport?: boolean
): VideoPayloadTransport | null {
  const api = model.api
  const provider = model.provider
  const id = model.id
  const hasVision = model.input.includes('image')

  if (api === 'google-generative-ai' || api === 'google-vertex') {
    if (explicitVideoSupport === true) return 'google-inline'
    if (explicitVideoSupport === false) return null
    if (hasVision && GOOGLE_VIDEO_MODEL_RE.test(id) && !GOOGLE_NON_VIDEO_MODEL_RE.test(id)) {
      return 'google-inline'
    }
    return null
  }

  if (api === 'google-interactions') {
    if (explicitVideoSupport === false) return null
    if (hasVision && GOOGLE_VIDEO_MODEL_RE.test(id) && !GOOGLE_NON_VIDEO_MODEL_RE.test(id)) {
      return 'google-interactions'
    }
    return null
  }

  if (api === 'bedrock-converse-stream') {
    if (explicitVideoSupport === false) return null
    if (hasVision && BEDROCK_VIDEO_MODEL_RE.test(id)) {
      return 'bedrock-converse'
    }
    return null
  }

  if (api === 'openai-completions') {
    if (provider === LLAMA_PROVIDER_ID) {
      return explicitVideoSupport === true ? 'llama-cpp-input-video' : null
    }
    if (explicitVideoSupport === true) {
      return 'openai-chat-video-url'
    }
    if (explicitVideoSupport === false || !hasVision) {
      return null
    }
    if (QWEN_PROVIDERS.has(provider)) {
      return /(?:^|\/)(?:qwen|kimi|glm)/i.test(id) ? 'openai-chat-video-url' : null
    }
    if (MOONSHOT_PROVIDERS.has(provider) || ZAI_PROVIDERS.has(provider)) {
      return 'openai-chat-video-url'
    }
    if (OPENAI_COMPAT_MULTI_VENDOR_PROVIDERS.has(provider)) {
      if (GOOGLE_NON_VIDEO_MODEL_RE.test(id)) return null
      return OPENAI_COMPAT_VIDEO_MODEL_RE.test(id) ? 'openai-chat-video-url' : null
    }
    return null
  }

  if (
    api === 'openai-responses' ||
    api === 'azure-openai-responses' ||
    api === 'openai-codex-responses'
  ) {
    return explicitVideoSupport === true ? 'openai-responses-video' : null
  }

  // anthropic-messages, mistral-conversations, pi-messages do not accept native video inputs.
  return null
}

export function getModelInputModalities(
  model: ModelCapabilityLike,
  explicitVideoSupport?: boolean
): PiModelInputModality[] {
  const modalities: PiModelInputModality[] = []
  for (const entry of model.input) {
    if ((entry === 'text' || entry === 'image' || entry === 'video') && !modalities.includes(entry)) {
      modalities.push(entry)
    }
  }
  if (!modalities.includes('text')) {
    modalities.unshift('text')
  }
  if (
    resolveVideoTransport(model, explicitVideoSupport) !== null &&
    !modalities.includes('video')
  ) {
    modalities.push('video')
  }
  return modalities
}

export function toBedrockVideoFormat(
  mimeType: string,
  fileName?: string
): BedrockVideoFormat | null {
  const normalized = normalizeMime(mimeType)
  if (normalized && normalized in BEDROCK_VIDEO_FORMAT_BY_MIME) {
    return BEDROCK_VIDEO_FORMAT_BY_MIME[normalized]!
  }
  if (fileName) {
    const ext = getExtension(fileName)
    if (ext && ext in BEDROCK_VIDEO_FORMAT_BY_EXT) {
      return BEDROCK_VIDEO_FORMAT_BY_EXT[ext]!
    }
  }
  return null
}

export function normalizeGoogleVideoMimeType(mimeType: string): string {
  const normalized = normalizeMime(mimeType)
  if (normalized === 'video/quicktime') return 'video/mov'
  if (normalized === 'video/x-msvideo') return 'video/avi'
  if (normalized === 'video/x-ms-wmv') return 'video/wmv'
  return normalized || 'video/mp4'
}

export function getInlineVideoMaxBytes(transport: VideoPayloadTransport): number {
  switch (transport) {
    case 'google-inline':
    case 'google-interactions':
      return MAX_GOOGLE_INLINE_VIDEO_BYTES
    case 'bedrock-converse':
      return MAX_BEDROCK_INLINE_VIDEO_BYTES
    case 'openai-chat-video-url':
    case 'llama-cpp-input-video':
    case 'openai-responses-video':
      return MAX_CHAT_VIDEO_BYTES
  }
}

/**
 * Validate attachments against the currently selected model before sending a prompt.
 * Throws a user-facing error message if any attachment is unsupported or exceeds limits.
 */
export function validateAttachmentsForModel(
  model: ModelCapabilityLike | undefined,
  attachments: readonly ChatAttachment[],
  explicitVideoSupport?: boolean
): void {
  if (attachments.length === 0) return
  if (!model) {
    throw new Error('Select a model before sending media attachments.')
  }
  const label = model.name || model.id
  const hasImages = attachments.some((a) => a.kind === 'image')
  const videos = attachments.filter((a) => a.kind === 'video')

  if (hasImages && !modelSupportsImages(model)) {
    throw new Error(
      `The selected model (${label}) does not support image inputs. Switch to a vision-capable model or remove the image.`
    )
  }

  if (videos.length > 0) {
    const transport = resolveVideoTransport(model, explicitVideoSupport)
    if (!transport) {
      throw new Error(
        `The selected model (${label}) does not support video inputs. Switch to a video-capable model or remove the video.`
      )
    }
    const maxBytes = getInlineVideoMaxBytes(transport)
    for (const video of videos) {
      if (video.size > maxBytes) {
        throw new Error(
          `Video "${video.name}" (${formatSizeMb(video.size)}) exceeds the ${formatSizeMb(maxBytes)} inline limit for ${model.provider}.`
        )
      }
      if (transport === 'bedrock-converse' && !toBedrockVideoFormat(video.mimeType, video.name)) {
        throw new Error(
          `Amazon Bedrock does not support video format "${video.mimeType}" (${video.name}). Supported formats: mp4, mov, mkv, webm, flv, mpeg, mpg, wmv, 3gp.`
        )
      }
    }
  }
}

// ============================================================================
// Video Marker Encoding & Provider Payload Injection
// ============================================================================

export function formatVideoMarker(attachmentId: string): string {
  return `[[piframe-video:${attachmentId}]]`
}

export function stripVideoMarkers(text: string, replacement = ''): string {
  if (!text.includes('[[piframe-video:')) return text
  const replaced = text.replace(VIDEO_MARKER_RE, replacement)
  return replacement === ''
    ? replaced.replace(/\n{3,}/g, '\n\n').trim()
    : replaced
}

function hasVideoMarkerText(text: string): boolean {
  return text.includes('[[piframe-video:')
}

interface TextSegment {
  kind: 'text'
  text: string
}

interface VideoSegment {
  kind: 'video'
  id: string
}

type SplitSegment = TextSegment | VideoSegment

function splitTextByVideoMarkers(text: string): SplitSegment[] {
  const segments: SplitSegment[] = []
  VIDEO_MARKER_RE.lastIndex = 0
  let lastIndex = 0
  let match: RegExpExecArray | null = VIDEO_MARKER_RE.exec(text)
  while (match !== null) {
    if (match.index > lastIndex) {
      const slice = text.slice(lastIndex, match.index)
      if (slice.trim().length > 0) {
        segments.push({ kind: 'text', text: slice.replace(/^\n+|\n+$/g, '') })
      }
    }
    if (match[1]) {
      segments.push({ kind: 'video', id: match[1] })
    }
    lastIndex = match.index + match[0].length
    match = VIDEO_MARKER_RE.exec(text)
  }
  if (lastIndex < text.length) {
    const tail = text.slice(lastIndex)
    if (tail.trim().length > 0) {
      segments.push({ kind: 'text', text: tail.replace(/^\n+|\n+$/g, '') })
    }
  }
  return segments
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function payloadContainsVideoMarkers(value: unknown): boolean {
  if (typeof value === 'string') return hasVideoMarkerText(value)
  if (Array.isArray(value)) return value.some(payloadContainsVideoMarkers)
  if (value instanceof Uint8Array) return false
  if (isRecord(value)) {
    for (const v of Object.values(value)) {
      if (payloadContainsVideoMarkers(v)) return true
    }
  }
  return false
}

function replaceMarkersWithPlaceholderDeep(value: unknown, placeholder: string): unknown {
  if (typeof value === 'string') {
    return hasVideoMarkerText(value) ? stripVideoMarkers(value, placeholder) : value
  }
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item) => {
      const updated = replaceMarkersWithPlaceholderDeep(item, placeholder)
      if (updated !== item) changed = true
      return updated
    })
    return changed ? next : value
  }
  if (value instanceof Uint8Array || !isRecord(value)) {
    return value
  }
  let changed = false
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    const updated = replaceMarkersWithPlaceholderDeep(v, placeholder)
    if (updated !== v) changed = true
    out[k] = updated
  }
  return changed ? out : value
}

export type VideoAttachmentLookup = (attachmentId: string) => ChatAttachment | undefined
export type VideoBytesReader = (storageName: string) => Uint8Array | null

/**
 * Transform an outgoing provider API payload (from `before_provider_request`), replacing any
 * `[[piframe-video:<id>]]` markers with the provider's native video content block — or downgrading
 * them cleanly to a text notice when the currently active model does not support video.
 */
export function injectVideosIntoProviderPayload(
  payload: unknown,
  model: ModelCapabilityLike | undefined,
  lookupAttachment: VideoAttachmentLookup,
  readBytes: VideoBytesReader,
  explicitVideoSupport?: boolean
): unknown {
  if (!payload || !payloadContainsVideoMarkers(payload)) {
    return payload
  }

  const transport = model ? resolveVideoTransport(model, explicitVideoSupport) : null
  if (!transport) {
    return replaceMarkersWithPlaceholderDeep(payload, VIDEO_OMITTED_PLACEHOLDER)
  }

  if (!isRecord(payload)) {
    return replaceMarkersWithPlaceholderDeep(payload, VIDEO_OMITTED_PLACEHOLDER)
  }

  const loadVideo = (
    id: string
  ): { attachment: ChatAttachment; bytes: Uint8Array; base64: string } | null => {
    const attachment = lookupAttachment(id)
    if (!attachment || attachment.kind !== 'video') return null
    const bytes = readBytes(attachment.storageName)
    if (!bytes || bytes.byteLength === 0) return null
    return { attachment, bytes, base64: Buffer.from(bytes).toString('base64') }
  }

  switch (transport) {
    case 'google-inline':
      return injectIntoGoogleContents(payload, loadVideo)
    case 'google-interactions':
      return injectIntoGoogleInteractions(payload, loadVideo)
    case 'bedrock-converse':
      return injectIntoBedrockConverse(payload, loadVideo)
    case 'openai-chat-video-url':
      return injectIntoOpenAiChatCompletions(payload, loadVideo, 'video_url')
    case 'llama-cpp-input-video':
      return injectIntoOpenAiChatCompletions(payload, loadVideo, 'input_video')
    case 'openai-responses-video':
      return injectIntoOpenAiResponses(payload, loadVideo)
  }
}

type VideoLoader = (
  id: string
) => { attachment: ChatAttachment; bytes: Uint8Array; base64: string } | null

function injectIntoGoogleContents(
  payload: Record<string, unknown>,
  loadVideo: VideoLoader
): Record<string, unknown> {
  if (!Array.isArray(payload.contents)) return payload
  const nextContents = payload.contents.map((entry) => {
    if (!isRecord(entry) || entry.role !== 'user' || !Array.isArray(entry.parts)) return entry
    const nextParts: unknown[] = []
    let changed = false
    for (const part of entry.parts) {
      if (!isRecord(part) || typeof part.text !== 'string' || !hasVideoMarkerText(part.text)) {
        nextParts.push(part)
        continue
      }
      changed = true
      const segments = splitTextByVideoMarkers(part.text)
      for (const seg of segments) {
        if (seg.kind === 'text') {
          nextParts.push({ ...part, text: seg.text })
        } else {
          const loaded = loadVideo(seg.id)
          if (loaded) {
            nextParts.push({
              inlineData: {
                mimeType: normalizeGoogleVideoMimeType(loaded.attachment.mimeType),
                data: loaded.base64
              }
            })
          } else {
            nextParts.push({ text: VIDEO_MISSING_PLACEHOLDER })
          }
        }
      }
    }
    if (!changed) return entry
    return {
      ...entry,
      parts: nextParts.length > 0 ? nextParts : [{ text: '' }]
    }
  })
  return { ...payload, contents: nextContents }
}

function injectIntoGoogleInteractions(
  payload: Record<string, unknown>,
  loadVideo: VideoLoader
): Record<string, unknown> {
  if (!Array.isArray(payload.input)) return payload
  const nextInput = payload.input.map((step) => {
    if (!isRecord(step) || step.type !== 'user_input' || !Array.isArray(step.content)) return step
    const nextContent: unknown[] = []
    let changed = false
    for (const item of step.content) {
      if (
        !isRecord(item) ||
        item.type !== 'text' ||
        typeof item.text !== 'string' ||
        !hasVideoMarkerText(item.text)
      ) {
        nextContent.push(item)
        continue
      }
      changed = true
      const segments = splitTextByVideoMarkers(item.text)
      for (const seg of segments) {
        if (seg.kind === 'text') {
          nextContent.push({ type: 'text', text: seg.text })
        } else {
          const loaded = loadVideo(seg.id)
          if (loaded) {
            nextContent.push({
              type: 'video',
              mime_type: normalizeGoogleVideoMimeType(loaded.attachment.mimeType),
              data: loaded.base64
            })
          } else {
            nextContent.push({ type: 'text', text: VIDEO_MISSING_PLACEHOLDER })
          }
        }
      }
    }
    if (!changed) return step
    return {
      ...step,
      content: nextContent.length > 0 ? nextContent : [{ type: 'text', text: '' }]
    }
  })
  return { ...payload, input: nextInput }
}

function injectIntoBedrockConverse(
  payload: Record<string, unknown>,
  loadVideo: VideoLoader
): Record<string, unknown> {
  if (!Array.isArray(payload.messages)) return payload
  const nextMessages = payload.messages.map((msg) => {
    if (!isRecord(msg) || msg.role !== 'user' || !Array.isArray(msg.content)) return msg
    const nextContent: unknown[] = []
    let changed = false
    for (const block of msg.content) {
      if (!isRecord(block) || typeof block.text !== 'string' || !hasVideoMarkerText(block.text)) {
        nextContent.push(block)
        continue
      }
      changed = true
      const segments = splitTextByVideoMarkers(block.text)
      for (const seg of segments) {
        if (seg.kind === 'text') {
          nextContent.push({ text: seg.text })
        } else {
          const loaded = loadVideo(seg.id)
          const format = loaded
            ? toBedrockVideoFormat(loaded.attachment.mimeType, loaded.attachment.name)
            : null
          if (loaded && format) {
            nextContent.push({
              video: {
                format,
                source: {
                  bytes: loaded.bytes
                }
              }
            })
          } else {
            nextContent.push({
              text: loaded ? VIDEO_OMITTED_PLACEHOLDER : VIDEO_MISSING_PLACEHOLDER
            })
          }
        }
      }
    }
    if (!changed) return msg
    return {
      ...msg,
      content: nextContent.length > 0 ? nextContent : [{ text: '(empty)' }]
    }
  })
  return { ...payload, messages: nextMessages }
}

function injectIntoOpenAiChatCompletions(
  payload: Record<string, unknown>,
  loadVideo: VideoLoader,
  partStyle: 'video_url' | 'input_video'
): Record<string, unknown> {
  if (!Array.isArray(payload.messages)) return payload

  const makeVideoPart = (loaded: { attachment: ChatAttachment; base64: string }): unknown => {
    const dataUrl = `data:${loaded.attachment.mimeType};base64,${loaded.base64}`
    if (partStyle === 'input_video') {
      return {
        type: 'input_video',
        input_video: { url: dataUrl }
      }
    }
    return {
      type: 'video_url',
      video_url: { url: dataUrl }
    }
  }

  const nextMessages = payload.messages.map((msg) => {
    if (!isRecord(msg) || msg.role !== 'user') return msg

    if (typeof msg.content === 'string') {
      if (!hasVideoMarkerText(msg.content)) return msg
      const segments = splitTextByVideoMarkers(msg.content)
      const parts: unknown[] = []
      for (const seg of segments) {
        if (seg.kind === 'text') {
          parts.push({ type: 'text', text: seg.text })
        } else {
          const loaded = loadVideo(seg.id)
          if (loaded) parts.push(makeVideoPart(loaded))
          else parts.push({ type: 'text', text: VIDEO_MISSING_PLACEHOLDER })
        }
      }
      return {
        ...msg,
        content: parts.length > 0 ? parts : [{ type: 'text', text: '' }]
      }
    }

    if (!Array.isArray(msg.content)) return msg
    const nextContent: unknown[] = []
    let changed = false
    for (const part of msg.content) {
      if (
        !isRecord(part) ||
        part.type !== 'text' ||
        typeof part.text !== 'string' ||
        !hasVideoMarkerText(part.text)
      ) {
        nextContent.push(part)
        continue
      }
      changed = true
      const segments = splitTextByVideoMarkers(part.text)
      for (const seg of segments) {
        if (seg.kind === 'text') {
          nextContent.push({ type: 'text', text: seg.text })
        } else {
          const loaded = loadVideo(seg.id)
          if (loaded) nextContent.push(makeVideoPart(loaded))
          else nextContent.push({ type: 'text', text: VIDEO_MISSING_PLACEHOLDER })
        }
      }
    }
    if (!changed) return msg
    return {
      ...msg,
      content: nextContent.length > 0 ? nextContent : [{ type: 'text', text: '' }]
    }
  })
  return { ...payload, messages: nextMessages }
}

function injectIntoOpenAiResponses(
  payload: Record<string, unknown>,
  loadVideo: VideoLoader
): Record<string, unknown> {
  if (!Array.isArray(payload.input)) return payload
  const nextInput = payload.input.map((item) => {
    if (!isRecord(item) || item.role !== 'user') return item

    if (typeof item.content === 'string') {
      if (!hasVideoMarkerText(item.content)) return item
      const segments = splitTextByVideoMarkers(item.content)
      const parts: unknown[] = []
      for (const seg of segments) {
        if (seg.kind === 'text') {
          parts.push({ type: 'input_text', text: seg.text })
        } else {
          const loaded = loadVideo(seg.id)
          if (loaded) {
            parts.push({
              type: 'input_video',
              video_url: `data:${loaded.attachment.mimeType};base64,${loaded.base64}`
            })
          } else {
            parts.push({ type: 'input_text', text: VIDEO_MISSING_PLACEHOLDER })
          }
        }
      }
      return {
        ...item,
        content: parts.length > 0 ? parts : [{ type: 'input_text', text: '' }]
      }
    }

    if (!Array.isArray(item.content)) return item
    const nextContent: unknown[] = []
    let changed = false
    for (const part of item.content) {
      if (
        !isRecord(part) ||
        part.type !== 'input_text' ||
        typeof part.text !== 'string' ||
        !hasVideoMarkerText(part.text)
      ) {
        nextContent.push(part)
        continue
      }
      changed = true
      const segments = splitTextByVideoMarkers(part.text)
      for (const seg of segments) {
        if (seg.kind === 'text') {
          nextContent.push({ type: 'input_text', text: seg.text })
        } else {
          const loaded = loadVideo(seg.id)
          if (loaded) {
            nextContent.push({
              type: 'input_video',
              video_url: `data:${loaded.attachment.mimeType};base64,${loaded.base64}`
            })
          } else {
            nextContent.push({ type: 'input_text', text: VIDEO_MISSING_PLACEHOLDER })
          }
        }
      }
    }
    if (!changed) return item
    return {
      ...item,
      content: nextContent.length > 0 ? nextContent : [{ type: 'input_text', text: '' }]
    }
  })
  return { ...payload, input: nextInput }
}
