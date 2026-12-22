/**
 * Zero-dependency ZIP archive reader, writer, and in-place patcher built on Node 22 `node:zlib`.
 *
 * Supports:
 * - Reading ZIP archives from `Buffer | Uint8Array` (EOCD comment search, ZIP64 EOCD & extra
 *   field `0x0001`, Central Directory, Local File Headers, bit 3 data descriptors, Store method 0
 *   & Deflate method 8, UTF-8 filename flag bit 11, and IEEE CRC-32 validation).
 * - In-place modification: untouched entries preserve their exact raw compressed bytes and
 *   metadata without re-compression.
 * - Security guardrails: safe path normalization (blocking path traversal, NUL bytes, and
 *   drive letters) plus configurable entry count, per-entry size, and total uncompressed size
 *   limits enforced both from headers and during inflation (`maxOutputLength`).
 */

import { crc32 as zlibCrc32, deflateRawSync, inflateRawSync } from 'node:zlib'

export const ZIP_COMPRESSION_STORE = 0
export const ZIP_COMPRESSION_DEFLATE = 8

export type ZipCompressionMethod = 0 | 8

const SIG_LOCAL_FILE_HEADER = 0x04034b50
const SIG_CENTRAL_DIR_HEADER = 0x02014b50
const SIG_EOCD = 0x06054b50
const SIG_ZIP64_EOCD = 0x06064b50
const SIG_ZIP64_EOCD_LOCATOR = 0x07064b50

const FLAG_ENCRYPTED = 0x0001
const FLAG_DATA_DESCRIPTOR = 0x0008
const FLAG_UTF8 = 0x0800

const EXTRA_ZIP64 = 0x0001

const MAX_UINT16 = 0xffff
const MAX_UINT32 = 0xffffffff
const EOCD_MIN_SIZE = 22
const MAX_EOCD_COMMENT_LENGTH = 0xffff
const ZIP64_LOCATOR_SIZE = 20

const DEFAULT_MAX_ENTRIES = 10_000
const DEFAULT_MAX_ENTRY_SIZE = 50 * 1024 * 1024 // 50 MiB
const DEFAULT_MAX_TOTAL_SIZE = 200 * 1024 * 1024 // 200 MiB

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true })

export class ZipError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ZipError'
  }
}

export interface ZipReadOptions {
  /** Maximum number of entries allowed in the archive. Default: 10,000. */
  maxEntries?: number
  /** Maximum uncompressed size of a single entry in bytes. Default: 50 MiB. */
  maxEntrySize?: number
  /** Maximum total uncompressed size across all entries in bytes. Default: 200 MiB. */
  maxTotalSize?: number
}

export interface ZipWriteEntryOptions {
  /** Compression method: `0` (Store) or `8` (Deflate). Defaults to Deflate for non-empty content, Store for empty content. */
  compression?: ZipCompressionMethod
  /** Deflate compression level (0-9). Default: 6. */
  level?: number
  /** Modification timestamp encoded as MS-DOS date/time. Defaults to current time. */
  mtime?: Date
}

export interface ZipEntryInfo {
  path: string
  compressionMethod: number
  crc32: number
  compressedSize: number
  uncompressedSize: number
  isDirectory: boolean
  isUtf8: boolean
}

interface ResolvedZipLimits {
  maxEntries: number
  maxEntrySize: number
  maxTotalSize: number
}

interface RawZipEntry {
  kind: 'raw'
  path: string
  isDirectory: boolean
  versionMadeBy: number
  versionNeeded: number
  flags: number
  compressionMethod: number
  modTime: number
  modDate: number
  crc32: number
  compressedSize: number
  uncompressedSize: number
  internalFileAttrs: number
  externalFileAttrs: number
  extraField: Buffer
  comment: Buffer
  compressedData: Buffer
}

interface ModifiedZipEntry {
  kind: 'modified'
  path: string
  isDirectory: false
  data: Buffer
  compressionMethod: ZipCompressionMethod
  level: number
  modTime: number
  modDate: number
  crc32: number
}

type InternalZipEntry = RawZipEntry | ModifiedZipEntry

function resolveLimits(options?: ZipReadOptions): ResolvedZipLimits {
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_ENTRIES
  const maxEntrySize = options?.maxEntrySize ?? DEFAULT_MAX_ENTRY_SIZE
  const maxTotalSize = options?.maxTotalSize ?? DEFAULT_MAX_TOTAL_SIZE

  if (!Number.isInteger(maxEntries) || maxEntries < 0) {
    throw new ZipError(`Invalid maxEntries limit: ${maxEntries}`)
  }
  if (!Number.isFinite(maxEntrySize) || maxEntrySize < 0) {
    throw new ZipError(`Invalid maxEntrySize limit: ${maxEntrySize}`)
  }
  if (!Number.isFinite(maxTotalSize) || maxTotalSize < 0) {
    throw new ZipError(`Invalid maxTotalSize limit: ${maxTotalSize}`)
  }

  return { maxEntries, maxEntrySize, maxTotalSize }
}

/**
 * Normalizes and validates a ZIP file entry path.
 * - Converts `\` to `/`, strips leading `/` and `./`, and collapses repeated `/`.
 * - Rejects NUL bytes, Windows drive-letter prefixes, `..` traversal segments, trailing `/`,
 *   and empty paths.
 */
export function normalizeZipPath(rawPath: string): string {
  return normalizeEntryPathInternal(rawPath, false).path
}

function normalizeEntryPathInternal(
  rawPath: string,
  allowDirectory: boolean
): { path: string; isDirectory: boolean } {
  if (rawPath.includes('\0')) {
    throw new ZipError(`Unsafe ZIP entry path containing NUL byte: ${JSON.stringify(rawPath)}`)
  }

  const unified = rawPath.replaceAll('\\', '/')
  if (/^[A-Za-z]:/.test(unified)) {
    throw new ZipError(`Unsafe ZIP entry path with drive prefix: ${rawPath}`)
  }

  const hasTrailingSlash = unified.endsWith('/')
  if (hasTrailingSlash && !allowDirectory) {
    throw new ZipError(`ZIP file entry path must not end with '/': ${rawPath}`)
  }

  const rawSegments = unified.split('/')
  const cleanSegments: string[] = []

  for (const seg of rawSegments) {
    if (seg === '' || seg === '.') {
      continue
    }
    if (seg === '..') {
      throw new ZipError(`Unsafe ZIP entry path with traversal segment '..': ${rawPath}`)
    }
    cleanSegments.push(seg)
  }

  if (cleanSegments.length === 0) {
    throw new ZipError(`Invalid empty ZIP entry path: ${JSON.stringify(rawPath)}`)
  }

  if (/^[A-Za-z]:/.test(cleanSegments[0]!)) {
    throw new ZipError(`Unsafe ZIP entry path with drive prefix: ${rawPath}`)
  }

  const joined = cleanSegments.join('/')
  return {
    path: hasTrailingSlash ? `${joined}/` : joined,
    isDirectory: hasTrailingSlash
  }
}

function encodeDosDateTime(date: Date): { modTime: number; modDate: number } {
  // Clamp to MS-DOS representable range (1980-01-01 to 2107-12-31).
  let year = date.getUTCFullYear()
  let month = date.getUTCMonth() + 1
  let day = date.getUTCDate()
  let hours = date.getUTCHours()
  let minutes = date.getUTCMinutes()
  let seconds = date.getUTCSeconds()

  if (year < 1980) {
    year = 1980
    month = 1
    day = 1
    hours = 0
    minutes = 0
    seconds = 0
  } else if (year > 2107) {
    year = 2107
    month = 12
    day = 31
    hours = 23
    minutes = 59
    seconds = 58
  }

  const modTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | ((seconds >> 1) & 0x1f)
  const modDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f)
  return { modTime, modDate }
}

function decodeEntryName(nameBytes: Buffer, isUtf8: boolean): string {
  if (isUtf8) {
    return nameBytes.toString('utf8')
  }
  try {
    return UTF8_FATAL_DECODER.decode(nameBytes)
  } catch {
    return nameBytes.toString('latin1')
  }
}

function toSafeUint64(value: bigint, label: string): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ZipError(`ZIP64 ${label} exceeds safe integer range`)
  }
  return Number(value)
}

function computeCrc32(data: Uint8Array): number {
  return zlibCrc32(data) >>> 0
}

function findEocdOffset(buf: Buffer): number {
  if (buf.length < EOCD_MIN_SIZE) {
    throw new ZipError('Invalid ZIP archive: buffer is shorter than EOCD record')
  }

  const minOffset = Math.max(0, buf.length - EOCD_MIN_SIZE - MAX_EOCD_COMMENT_LENGTH)
  for (let offset = buf.length - EOCD_MIN_SIZE; offset >= minOffset; offset -= 1) {
    if (buf.readUInt32LE(offset) !== SIG_EOCD) {
      continue
    }
    const commentLen = buf.readUInt16LE(offset + 20)
    if (offset + EOCD_MIN_SIZE + commentLen === buf.length) {
      return offset
    }
  }

  throw new ZipError('Invalid ZIP archive: End of Central Directory (EOCD) record not found')
}

interface ParsedEocd {
  entryCount: number
  cdSize: number
  cdOffset: number
}

function parseEocd(buf: Buffer): ParsedEocd {
  const eocdOffset = findEocdOffset(buf)
  const diskNumber = buf.readUInt16LE(eocdOffset + 4)
  const cdStartDisk = buf.readUInt16LE(eocdOffset + 6)
  const diskEntries = buf.readUInt16LE(eocdOffset + 8)
  const totalEntries = buf.readUInt16LE(eocdOffset + 10)
  const cdSize = buf.readUInt32LE(eocdOffset + 12)
  const cdOffset = buf.readUInt32LE(eocdOffset + 16)

  const needsZip64 =
    diskNumber === MAX_UINT16 ||
    cdStartDisk === MAX_UINT16 ||
    diskEntries === MAX_UINT16 ||
    totalEntries === MAX_UINT16 ||
    cdSize === MAX_UINT32 ||
    cdOffset === MAX_UINT32

  if (needsZip64) {
    const locatorOffset = eocdOffset - ZIP64_LOCATOR_SIZE
    if (locatorOffset < 0 || buf.readUInt32LE(locatorOffset) !== SIG_ZIP64_EOCD_LOCATOR) {
      throw new ZipError('Invalid ZIP64 archive: ZIP64 EOCD locator not found')
    }
    const zip64Disk = buf.readUInt32LE(locatorOffset + 4)
    const zip64EocdOffset = toSafeUint64(buf.readBigUInt64LE(locatorOffset + 8), 'EOCD offset')
    const totalDisks = buf.readUInt32LE(locatorOffset + 16)
    if (zip64Disk !== 0 || totalDisks > 1) {
      throw new ZipError('Multi-disk ZIP64 archives are not supported')
    }
    if (zip64EocdOffset + 56 > buf.length || buf.readUInt32LE(zip64EocdOffset) !== SIG_ZIP64_EOCD) {
      throw new ZipError('Invalid ZIP64 archive: ZIP64 EOCD record is missing or truncated')
    }

    const z64Disk = buf.readUInt32LE(zip64EocdOffset + 16)
    const z64CdDisk = buf.readUInt32LE(zip64EocdOffset + 20)
    const z64DiskEntries = toSafeUint64(buf.readBigUInt64LE(zip64EocdOffset + 24), 'disk entry count')
    const z64TotalEntries = toSafeUint64(buf.readBigUInt64LE(zip64EocdOffset + 32), 'total entry count')
    const z64CdSize = toSafeUint64(buf.readBigUInt64LE(zip64EocdOffset + 40), 'Central Directory size')
    const z64CdOffset = toSafeUint64(buf.readBigUInt64LE(zip64EocdOffset + 48), 'Central Directory offset')

    if (z64Disk !== 0 || z64CdDisk !== 0 || z64DiskEntries !== z64TotalEntries) {
      throw new ZipError('Multi-disk ZIP64 archives are not supported')
    }

    return {
      entryCount: z64TotalEntries,
      cdSize: z64CdSize,
      cdOffset: z64CdOffset
    }
  }

  if (diskNumber !== 0 || cdStartDisk !== 0 || diskEntries !== totalEntries) {
    throw new ZipError('Multi-disk ZIP archives are not supported')
  }

  return {
    entryCount: totalEntries,
    cdSize,
    cdOffset
  }
}

function parseZip64ExtraField(
  extra: Buffer,
  needUncompressed: boolean,
  needCompressed: boolean,
  needOffset: boolean
): { uncompressedSize?: number; compressedSize?: number; localHeaderOffset?: number } {
  let cursor = 0
  while (cursor + 4 <= extra.length) {
    const headerId = extra.readUInt16LE(cursor)
    const dataSize = extra.readUInt16LE(cursor + 2)
    cursor += 4
    if (cursor + dataSize > extra.length) {
      break
    }
    if (headerId === EXTRA_ZIP64) {
      let fieldOffset = cursor
      const result: { uncompressedSize?: number; compressedSize?: number; localHeaderOffset?: number } = {}
      if (needUncompressed) {
        if (fieldOffset + 8 > cursor + dataSize) {
          throw new ZipError('Truncated ZIP64 extra field (uncompressed size)')
        }
        result.uncompressedSize = toSafeUint64(extra.readBigUInt64LE(fieldOffset), 'uncompressed size')
        fieldOffset += 8
      }
      if (needCompressed) {
        if (fieldOffset + 8 > cursor + dataSize) {
          throw new ZipError('Truncated ZIP64 extra field (compressed size)')
        }
        result.compressedSize = toSafeUint64(extra.readBigUInt64LE(fieldOffset), 'compressed size')
        fieldOffset += 8
      }
      if (needOffset) {
        if (fieldOffset + 8 > cursor + dataSize) {
          throw new ZipError('Truncated ZIP64 extra field (local header offset)')
        }
        result.localHeaderOffset = toSafeUint64(extra.readBigUInt64LE(fieldOffset), 'local header offset')
      }
      return result
    }
    cursor += dataSize
  }
  throw new ZipError('ZIP64 extra field required for entry but not found')
}

function stripZip64ExtraField(extra: Buffer): Buffer {
  if (extra.length === 0) {
    return extra
  }
  const chunks: Buffer[] = []
  let cursor = 0
  let stripped = false
  while (cursor + 4 <= extra.length) {
    const headerId = extra.readUInt16LE(cursor)
    const dataSize = extra.readUInt16LE(cursor + 2)
    const end = cursor + 4 + dataSize
    if (end > extra.length) {
      return extra
    }
    if (headerId === EXTRA_ZIP64) {
      stripped = true
    } else {
      chunks.push(extra.subarray(cursor, end))
    }
    cursor = end
  }
  return stripped ? Buffer.concat(chunks) : extra
}

/**
 * In-memory ZIP archive supporting reading, in-place entry patching, creation, and serialization.
 */
export class ZipArchive {
  private readonly entriesMap = new Map<string, InternalZipEntry>()
  private readonly limits: ResolvedZipLimits

  private constructor(limits: ResolvedZipLimits) {
    this.limits = limits
  }

  /** Creates a new empty `ZipArchive`. */
  static create(options?: ZipReadOptions): ZipArchive {
    return new ZipArchive(resolveLimits(options))
  }

  /** Parses an existing ZIP archive from a `Buffer` or `Uint8Array`. */
  static fromBuffer(input: Buffer | Uint8Array, options?: ZipReadOptions): ZipArchive {
    const limits = resolveLimits(options)
    const buf = Buffer.isBuffer(input)
      ? input
      : Buffer.from(input.buffer, input.byteOffset, input.byteLength)

    const { entryCount, cdSize, cdOffset } = parseEocd(buf)

    if (entryCount > limits.maxEntries) {
      throw new ZipError(
        `ZIP archive entry count (${entryCount}) exceeds limit (${limits.maxEntries})`
      )
    }

    if (cdOffset + cdSize > buf.length) {
      throw new ZipError('Invalid ZIP archive: Central Directory extends past end of buffer')
    }

    const archive = new ZipArchive(limits)
    const cdEnd = cdOffset + cdSize
    let cursor = cdOffset
    let totalDeclaredUncompressed = 0

    for (let i = 0; i < entryCount; i += 1) {
      if (cursor + 46 > cdEnd) {
        throw new ZipError('Invalid ZIP archive: truncated Central Directory header')
      }
      if (buf.readUInt32LE(cursor) !== SIG_CENTRAL_DIR_HEADER) {
        throw new ZipError(`Invalid ZIP archive: bad Central Directory signature at offset ${cursor}`)
      }

      const versionMadeBy = buf.readUInt16LE(cursor + 4)
      const versionNeeded = buf.readUInt16LE(cursor + 6)
      const flags = buf.readUInt16LE(cursor + 8)
      const compressionMethod = buf.readUInt16LE(cursor + 10)
      const modTime = buf.readUInt16LE(cursor + 12)
      const modDate = buf.readUInt16LE(cursor + 14)
      const crc = buf.readUInt32LE(cursor + 16)
      let compressedSize = buf.readUInt32LE(cursor + 20)
      let uncompressedSize = buf.readUInt32LE(cursor + 24)
      const fileNameLength = buf.readUInt16LE(cursor + 28)
      const extraFieldLength = buf.readUInt16LE(cursor + 30)
      const fileCommentLength = buf.readUInt16LE(cursor + 32)
      const internalFileAttrs = buf.readUInt16LE(cursor + 36)
      const externalFileAttrs = buf.readUInt32LE(cursor + 38)
      let localHeaderOffset = buf.readUInt32LE(cursor + 42)

      const headerTotal = 46 + fileNameLength + extraFieldLength + fileCommentLength
      if (cursor + headerTotal > cdEnd) {
        throw new ZipError('Invalid ZIP archive: Central Directory entry extends past directory end')
      }

      if ((flags & FLAG_ENCRYPTED) !== 0) {
        throw new ZipError('Encrypted ZIP entries are not supported')
      }

      const nameStart = cursor + 46
      const extraStart = nameStart + fileNameLength
      const commentStart = extraStart + extraFieldLength

      const nameBytes = buf.subarray(nameStart, extraStart)
      const extraBytes = buf.subarray(extraStart, commentStart)
      const commentBytes = buf.subarray(commentStart, commentStart + fileCommentLength)
      cursor += headerTotal

      const rawName = decodeEntryName(nameBytes, (flags & FLAG_UTF8) !== 0)
      const normalized = normalizeEntryPathInternal(rawName, true)

      const needZ64Uncompressed = uncompressedSize === MAX_UINT32
      const needZ64Compressed = compressedSize === MAX_UINT32
      const needZ64Offset = localHeaderOffset === MAX_UINT32
      if (needZ64Uncompressed || needZ64Compressed || needZ64Offset) {
        const z64 = parseZip64ExtraField(
          extraBytes,
          needZ64Uncompressed,
          needZ64Compressed,
          needZ64Offset
        )
        if (z64.uncompressedSize !== undefined) {
          uncompressedSize = z64.uncompressedSize
        }
        if (z64.compressedSize !== undefined) {
          compressedSize = z64.compressedSize
        }
        if (z64.localHeaderOffset !== undefined) {
          localHeaderOffset = z64.localHeaderOffset
        }
      }

      if (uncompressedSize > limits.maxEntrySize) {
        throw new ZipError(
          `ZIP entry "${normalized.path}" uncompressed size (${uncompressedSize}) exceeds limit (${limits.maxEntrySize})`
        )
      }
      totalDeclaredUncompressed += uncompressedSize
      if (totalDeclaredUncompressed > limits.maxTotalSize) {
        throw new ZipError(
          `ZIP archive total uncompressed size (${totalDeclaredUncompressed}) exceeds limit (${limits.maxTotalSize})`
        )
      }

      if (localHeaderOffset + 30 > buf.length) {
        throw new ZipError(
          `Invalid ZIP archive: Local File Header for "${normalized.path}" is out of bounds`
        )
      }
      if (buf.readUInt32LE(localHeaderOffset) !== SIG_LOCAL_FILE_HEADER) {
        throw new ZipError(
          `Invalid ZIP archive: bad Local File Header signature for "${normalized.path}"`
        )
      }

      const lfhFlags = buf.readUInt16LE(localHeaderOffset + 6)
      if ((lfhFlags & FLAG_ENCRYPTED) !== 0) {
        throw new ZipError('Encrypted ZIP entries are not supported')
      }

      const lfhNameLen = buf.readUInt16LE(localHeaderOffset + 26)
      const lfhExtraLen = buf.readUInt16LE(localHeaderOffset + 28)
      const dataOffset = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen
      const dataEnd = dataOffset + compressedSize

      if (dataEnd > buf.length) {
        throw new ZipError(
          `Invalid ZIP archive: compressed data for "${normalized.path}" extends past end of archive`
        )
      }

      if (compressionMethod === ZIP_COMPRESSION_STORE && compressedSize !== uncompressedSize) {
        throw new ZipError(
          `Invalid ZIP archive: stored entry "${normalized.path}" has mismatched compressed (${compressedSize}) and uncompressed (${uncompressedSize}) sizes`
        )
      }

      // Copy slice so retaining the archive doesn't pin an unrelated larger backing buffer.
      const compressedData = Buffer.from(buf.subarray(dataOffset, dataEnd))
      const preservedExtra = Buffer.from(stripZip64ExtraField(extraBytes))
      const preservedComment = Buffer.from(commentBytes)

      archive.entriesMap.set(normalized.path, {
        kind: 'raw',
        path: normalized.path,
        isDirectory: normalized.isDirectory,
        versionMadeBy,
        versionNeeded,
        flags,
        compressionMethod,
        modTime,
        modDate,
        crc32: crc,
        compressedSize,
        uncompressedSize,
        internalFileAttrs,
        externalFileAttrs,
        extraField: preservedExtra,
        comment: preservedComment,
        compressedData
      })
    }

    return archive
  }

  /** Lists entry paths in archive order. Excludes directory entries by default. */
  list(options?: { includeDirectories?: boolean }): string[] {
    const includeDirs = options?.includeDirectories === true
    const paths: string[] = []
    for (const entry of this.entriesMap.values()) {
      if (includeDirs || !entry.isDirectory) {
        paths.push(entry.path)
      }
    }
    return paths
  }

  /** Returns metadata for entries in archive order. Excludes directory entries by default. */
  entries(options?: { includeDirectories?: boolean }): ZipEntryInfo[] {
    const includeDirs = options?.includeDirectories === true
    const list: ZipEntryInfo[] = []
    for (const entry of this.entriesMap.values()) {
      if (includeDirs || !entry.isDirectory) {
        list.push(toEntryInfo(entry))
      }
    }
    return list
  }

  /** Returns true if a file entry with the given normalized path exists in the archive. */
  has(entryPath: string): boolean {
    const normalized = normalizeZipPath(entryPath)
    const entry = this.entriesMap.get(normalized)
    return entry !== undefined && !entry.isDirectory
  }

  /** Returns metadata for a single file entry, or `undefined` if not present. */
  getEntryInfo(entryPath: string): ZipEntryInfo | undefined {
    const normalized = normalizeZipPath(entryPath)
    const entry = this.entriesMap.get(normalized)
    if (entry === undefined || entry.isDirectory) {
      return undefined
    }
    return toEntryInfo(entry)
  }

  /**
   * Reads and decompresses a file entry as a `Buffer`, validating size limits and CRC-32.
   * Returns `null` if the entry does not exist.
   */
  readBuffer(entryPath: string): Buffer | null {
    const normalized = normalizeZipPath(entryPath)
    const entry = this.entriesMap.get(normalized)
    if (entry === undefined || entry.isDirectory) {
      return null
    }

    if (entry.kind === 'modified') {
      return Buffer.from(entry.data)
    }

    let output: Buffer
    if (entry.compressionMethod === ZIP_COMPRESSION_STORE) {
      if (entry.compressedData.byteLength > this.limits.maxEntrySize) {
        throw new ZipError(
          `ZIP entry "${entry.path}" size (${entry.compressedData.byteLength}) exceeds limit (${this.limits.maxEntrySize})`
        )
      }
      output = Buffer.from(entry.compressedData)
    } else if (entry.compressionMethod === ZIP_COMPRESSION_DEFLATE) {
      // Enforce both header-declared uncompressedSize and maxEntrySize inside zlib to defeat
      // forged-header zip bombs before large allocations occur. Node requires maxOutputLength >= 1.
      const maxOutputLength = Math.max(1, Math.min(entry.uncompressedSize, this.limits.maxEntrySize))
      try {
        output = inflateRawSync(entry.compressedData, { maxOutputLength })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        throw new ZipError(`Failed to inflate ZIP entry "${entry.path}": ${message}`)
      }
      if (output.byteLength > this.limits.maxEntrySize) {
        throw new ZipError(
          `ZIP entry "${entry.path}" size (${output.byteLength}) exceeds limit (${this.limits.maxEntrySize})`
        )
      }
    } else {
      throw new ZipError(
        `Unsupported ZIP compression method (${entry.compressionMethod}) for entry "${entry.path}"`
      )
    }

    if (output.byteLength !== entry.uncompressedSize) {
      throw new ZipError(
        `ZIP entry "${entry.path}" uncompressed size mismatch: expected ${entry.uncompressedSize}, got ${output.byteLength}`
      )
    }

    const actualCrc = computeCrc32(output)
    if (actualCrc !== entry.crc32) {
      throw new ZipError(
        `ZIP entry "${entry.path}" CRC-32 mismatch: expected 0x${entry.crc32.toString(16).padStart(8, '0')}, got 0x${actualCrc.toString(16).padStart(8, '0')}`
      )
    }

    return output
  }

  /**
   * Reads a file entry decoded as UTF-8 text, validating size limits and CRC-32.
   * Returns `null` if the entry does not exist.
   */
  readText(entryPath: string): string | null {
    const buf = this.readBuffer(entryPath)
    return buf !== null ? buf.toString('utf8') : null
  }

  /**
   * Adds or replaces a file entry in the archive.
   * Untouched entries remain intact without re-compression when serialized.
   */
  set(
    entryPath: string,
    content: Buffer | Uint8Array | string,
    options?: ZipWriteEntryOptions
  ): this {
    const normalized = normalizeZipPath(entryPath)
    const data =
      typeof content === 'string'
        ? Buffer.from(content, 'utf8')
        : Buffer.from(content)

    const compression: ZipCompressionMethod =
      options?.compression ??
      (data.byteLength === 0 ? ZIP_COMPRESSION_STORE : ZIP_COMPRESSION_DEFLATE)

    if (compression !== ZIP_COMPRESSION_STORE && compression !== ZIP_COMPRESSION_DEFLATE) {
      throw new ZipError(`Unsupported ZIP write compression method: ${String(compression)}`)
    }

    const level = options?.level ?? 6
    const { modTime, modDate } = encodeDosDateTime(options?.mtime ?? new Date())
    const crc = computeCrc32(data)

    this.entriesMap.set(normalized, {
      kind: 'modified',
      path: normalized,
      isDirectory: false,
      data,
      compressionMethod: compression,
      level,
      modTime,
      modDate,
      crc32: crc
    })

    return this
  }

  /** Deletes a file entry if present. Returns `true` if an entry was removed. */
  delete(entryPath: string): boolean {
    const normalized = normalizeZipPath(entryPath)
    const existing = this.entriesMap.get(normalized)
    if (existing === undefined || existing.isDirectory) {
      return false
    }
    return this.entriesMap.delete(normalized)
  }

  /**
   * Serializes the archive into a ZIP `Buffer`.
   * Untouched raw entries are written using their original compressed bytes and metadata.
   */
  toBuffer(): Buffer {
    const localParts: Buffer[] = []
    const cdParts: Buffer[] = []
    let currentOffset = 0
    let entryCount = 0

    for (const entry of this.entriesMap.values()) {
      const nameBuf = Buffer.from(entry.path, 'utf8')
      if (nameBuf.byteLength > MAX_UINT16) {
        throw new ZipError(`ZIP entry path exceeds 65535 bytes: "${entry.path}"`)
      }

      let versionMadeBy: number
      let versionNeeded: number
      let flags: number
      let compressionMethod: number
      let modTime: number
      let modDate: number
      let crc: number
      let compressedData: Buffer
      let uncompressedSize: number
      let internalFileAttrs: number
      let externalFileAttrs: number
      let extraField: Buffer
      let comment: Buffer

      if (entry.kind === 'raw') {
        versionMadeBy = entry.versionMadeBy
        versionNeeded = Math.max(entry.versionNeeded, 20)
        // Clear bit 3 (data descriptor) because we write authoritative CRC & sizes in LFH.
        // Set UTF-8 flag because we always encode entry paths as UTF-8.
        flags = (entry.flags & ~FLAG_DATA_DESCRIPTOR) | FLAG_UTF8
        compressionMethod = entry.compressionMethod
        modTime = entry.modTime
        modDate = entry.modDate
        crc = entry.crc32
        compressedData = entry.compressedData
        uncompressedSize = entry.uncompressedSize
        internalFileAttrs = entry.internalFileAttrs
        externalFileAttrs = entry.externalFileAttrs
        extraField = entry.extraField
        comment = entry.comment
      } else {
        versionMadeBy = 20 // 2.0 / MS-DOS
        versionNeeded = 20 // 2.0 (Deflate)
        flags = FLAG_UTF8
        compressionMethod = entry.compressionMethod
        modTime = entry.modTime
        modDate = entry.modDate
        crc = entry.crc32
        uncompressedSize = entry.data.byteLength
        compressedData =
          compressionMethod === ZIP_COMPRESSION_DEFLATE
            ? deflateRawSync(entry.data, { level: entry.level })
            : entry.data
        internalFileAttrs = 0
        externalFileAttrs = 0
        extraField = Buffer.alloc(0)
        comment = Buffer.alloc(0)
      }

      const compressedSize = compressedData.byteLength
      if (
        compressedSize > MAX_UINT32 ||
        uncompressedSize > MAX_UINT32 ||
        currentOffset > MAX_UINT32
      ) {
        throw new ZipError(`ZIP entry "${entry.path}" exceeds 4 GiB standard ZIP limit`)
      }

      // Local File Header (30 bytes + name)
      const lfh = Buffer.alloc(30 + nameBuf.byteLength)
      lfh.writeUInt32LE(SIG_LOCAL_FILE_HEADER, 0)
      lfh.writeUInt16LE(versionNeeded, 4)
      lfh.writeUInt16LE(flags, 6)
      lfh.writeUInt16LE(compressionMethod, 8)
      lfh.writeUInt16LE(modTime, 10)
      lfh.writeUInt16LE(modDate, 12)
      lfh.writeUInt32LE(crc, 14)
      lfh.writeUInt32LE(compressedSize, 18)
      lfh.writeUInt32LE(uncompressedSize, 22)
      lfh.writeUInt16LE(nameBuf.byteLength, 26)
      lfh.writeUInt16LE(0, 28) // LFH extra field length
      nameBuf.copy(lfh, 30)

      // Central Directory File Header (46 bytes + name + extra + comment)
      const cdh = Buffer.alloc(46 + nameBuf.byteLength + extraField.byteLength + comment.byteLength)
      cdh.writeUInt32LE(SIG_CENTRAL_DIR_HEADER, 0)
      cdh.writeUInt16LE(versionMadeBy, 4)
      cdh.writeUInt16LE(versionNeeded, 6)
      cdh.writeUInt16LE(flags, 8)
      cdh.writeUInt16LE(compressionMethod, 10)
      cdh.writeUInt16LE(modTime, 12)
      cdh.writeUInt16LE(modDate, 14)
      cdh.writeUInt32LE(crc, 16)
      cdh.writeUInt32LE(compressedSize, 20)
      cdh.writeUInt32LE(uncompressedSize, 24)
      cdh.writeUInt16LE(nameBuf.byteLength, 28)
      cdh.writeUInt16LE(extraField.byteLength, 30)
      cdh.writeUInt16LE(comment.byteLength, 32)
      cdh.writeUInt16LE(0, 34) // disk number start
      cdh.writeUInt16LE(internalFileAttrs, 36)
      cdh.writeUInt32LE(externalFileAttrs, 38)
      cdh.writeUInt32LE(currentOffset, 42)
      nameBuf.copy(cdh, 46)
      if (extraField.byteLength > 0) {
        extraField.copy(cdh, 46 + nameBuf.byteLength)
      }
      if (comment.byteLength > 0) {
        comment.copy(cdh, 46 + nameBuf.byteLength + extraField.byteLength)
      }

      localParts.push(lfh, compressedData)
      cdParts.push(cdh)
      currentOffset += lfh.byteLength + compressedSize
      entryCount += 1
    }

    if (entryCount > MAX_UINT16) {
      throw new ZipError(`ZIP archive entry count (${entryCount}) exceeds 65535 standard ZIP limit`)
    }

    const cdOffset = currentOffset
    let cdSize = 0
    for (const part of cdParts) {
      cdSize += part.byteLength
    }
    if (cdOffset > MAX_UINT32 || cdSize > MAX_UINT32) {
      throw new ZipError('ZIP archive Central Directory exceeds 4 GiB standard ZIP limit')
    }

    // End of Central Directory Record (22 bytes)
    const eocd = Buffer.alloc(EOCD_MIN_SIZE)
    eocd.writeUInt32LE(SIG_EOCD, 0)
    eocd.writeUInt16LE(0, 4) // disk number
    eocd.writeUInt16LE(0, 6) // CD start disk
    eocd.writeUInt16LE(entryCount, 8)
    eocd.writeUInt16LE(entryCount, 10)
    eocd.writeUInt32LE(cdSize, 12)
    eocd.writeUInt32LE(cdOffset, 16)
    eocd.writeUInt16LE(0, 20) // comment length

    return Buffer.concat([...localParts, ...cdParts, eocd])
  }
}

function toEntryInfo(entry: InternalZipEntry): ZipEntryInfo {
  if (entry.kind === 'raw') {
    return {
      path: entry.path,
      compressionMethod: entry.compressionMethod,
      crc32: entry.crc32,
      compressedSize: entry.compressedSize,
      uncompressedSize: entry.uncompressedSize,
      isDirectory: entry.isDirectory,
      isUtf8: (entry.flags & FLAG_UTF8) !== 0
    }
  }
  return {
    path: entry.path,
    compressionMethod: entry.compressionMethod,
    crc32: entry.crc32,
    compressedSize: entry.data.byteLength,
    uncompressedSize: entry.data.byteLength,
    isDirectory: false,
    isUtf8: true
  }
}
