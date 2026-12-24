/**
 * Zero-dependency streaming ZIP archive extractor built on Node 22 `node:zlib`
 * (Electron-free, ZIP64-capable, CRC-32-verified, zip-slip and zip-bomb hardened).
 */
import { createWriteStream, mkdirSync, rmSync } from 'node:fs'
import { open as openFile, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32 as zlibCrc32, createInflateRaw } from 'node:zlib'
import {
  classifyEntry,
  COURSE_POLICY,
  stripCommonRoot,
  type ArchivePolicy
} from '../core/import'
import { isInside, resolveInside } from '../core/safepath'

const SIG_LOCAL_FILE_HEADER = 0x04034b50
const SIG_CENTRAL_DIR_HEADER = 0x02014b50
const SIG_EOCD = 0x06054b50
const SIG_ZIP64_EOCD = 0x06064b50
const SIG_ZIP64_EOCD_LOCATOR = 0x07064b50

const FLAG_ENCRYPTED = 0x0001
const FLAG_UTF8 = 0x0800

const METHOD_STORE = 0
const METHOD_DEFLATE = 8

const EXTRA_ZIP64 = 0x0001

const MAX_UINT16 = 0xffff
const MAX_UINT32 = 0xffffffff
const EOCD_MIN_SIZE = 22
const MAX_EOCD_COMMENT_LENGTH = 0xffff
const ZIP64_LOCATOR_SIZE = 20
const ZIP64_EOCD_MIN_SIZE = 56
const STREAM_CHUNK_BYTES = 64 * 1024

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true })

interface ZipSource {
  readonly size: number
  readRange(offset: number, length: number): Promise<Buffer>
  createReadStream(offset: number, length: number): Readable
  close(): Promise<void>
}

interface CentralDirEntry {
  fileName: string
  flags: number
  compressionMethod: number
  crc32: number
  compressedSize: number
  uncompressedSize: number
  externalFileAttributes: number
  localHeaderOffset: number
}

interface ParsedEocd {
  entryCount: number
  cdSize: number
  cdOffset: number
}

function createBufferSource(buffer: Buffer): ZipSource {
  return {
    size: buffer.byteLength,
    async readRange(offset: number, length: number): Promise<Buffer> {
      if (offset < 0 || length < 0 || offset + length > buffer.byteLength) {
        throw new Error('Unexpected end of archive.')
      }
      return buffer.subarray(offset, offset + length)
    },
    createReadStream(offset: number, length: number): Readable {
      async function* chunks(): AsyncGenerator<Buffer> {
        let pos = offset
        const end = offset + length
        while (pos < end) {
          const next = Math.min(pos + STREAM_CHUNK_BYTES, end)
          yield buffer.subarray(pos, next)
          pos = next
        }
      }
      return Readable.from(chunks())
    },
    async close(): Promise<void> {
      // No underlying file descriptor to close.
    }
  }
}

async function createFileSource(zipPath: string): Promise<ZipSource> {
  const handle: FileHandle = await openFile(zipPath, 'r')
  try {
    const { size } = await handle.stat()
    return {
      size,
      async readRange(offset: number, length: number): Promise<Buffer> {
        if (offset < 0 || length < 0 || offset + length > size) {
          throw new Error('Unexpected end of archive.')
        }
        const out = Buffer.allocUnsafe(length)
        let filled = 0
        while (filled < length) {
          const { bytesRead } = await handle.read(out, filled, length - filled, offset + filled)
          if (bytesRead === 0) {
            throw new Error('Unexpected end of archive.')
          }
          filled += bytesRead
        }
        return out
      },
      createReadStream(offset: number, length: number): Readable {
        async function* chunks(): AsyncGenerator<Buffer> {
          let remaining = length
          let pos = offset
          while (remaining > 0) {
            const toRead = Math.min(remaining, STREAM_CHUNK_BYTES)
            const chunk = Buffer.allocUnsafe(toRead)
            const { bytesRead } = await handle.read(chunk, 0, toRead, pos)
            if (bytesRead === 0) {
              throw new Error('Unexpected end of archive.')
            }
            yield bytesRead === toRead ? chunk : chunk.subarray(0, bytesRead)
            pos += bytesRead
            remaining -= bytesRead
          }
        }
        return Readable.from(chunks())
      },
      async close(): Promise<void> {
        await handle.close()
      }
    }
  } catch (err) {
    await handle.close().catch(() => undefined)
    throw err
  }
}

function isSymlink(entry: CentralDirEntry): boolean {
  return ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000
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
    throw new Error(`ZIP64 ${label} exceeds safe integer range.`)
  }
  return Number(value)
}

async function parseEocd(source: ZipSource): Promise<ParsedEocd> {
  if (source.size < EOCD_MIN_SIZE) {
    throw new Error('Invalid ZIP archive: file is too small.')
  }

  const tailLen = Math.min(source.size, EOCD_MIN_SIZE + MAX_EOCD_COMMENT_LENGTH)
  const tailStart = source.size - tailLen
  const tail = await source.readRange(tailStart, tailLen)

  let relEocdOffset = -1
  for (let offset = tail.byteLength - EOCD_MIN_SIZE; offset >= 0; offset -= 1) {
    if (tail.readUInt32LE(offset) !== SIG_EOCD) continue
    const commentLen = tail.readUInt16LE(offset + 20)
    if (offset + EOCD_MIN_SIZE + commentLen === tail.byteLength) {
      relEocdOffset = offset
      break
    }
  }

  if (relEocdOffset < 0) {
    throw new Error('Invalid ZIP archive: end of central directory record not found.')
  }

  const diskNumber = tail.readUInt16LE(relEocdOffset + 4)
  const cdStartDisk = tail.readUInt16LE(relEocdOffset + 6)
  const diskEntries = tail.readUInt16LE(relEocdOffset + 8)
  const totalEntries = tail.readUInt16LE(relEocdOffset + 10)
  const cdSize = tail.readUInt32LE(relEocdOffset + 12)
  const cdOffset = tail.readUInt32LE(relEocdOffset + 16)

  const needsZip64 =
    diskNumber === MAX_UINT16 ||
    cdStartDisk === MAX_UINT16 ||
    diskEntries === MAX_UINT16 ||
    totalEntries === MAX_UINT16 ||
    cdSize === MAX_UINT32 ||
    cdOffset === MAX_UINT32

  if (needsZip64) {
    const absEocdOffset = tailStart + relEocdOffset
    const locatorOffset = absEocdOffset - ZIP64_LOCATOR_SIZE
    if (locatorOffset < 0) {
      throw new Error('Invalid ZIP64 archive: locator record not found.')
    }
    const locator = await source.readRange(locatorOffset, ZIP64_LOCATOR_SIZE)
    if (locator.readUInt32LE(0) !== SIG_ZIP64_EOCD_LOCATOR) {
      throw new Error('Invalid ZIP64 archive: locator signature mismatch.')
    }
    const zip64Disk = locator.readUInt32LE(4)
    const zip64EocdOffset = toSafeUint64(locator.readBigUInt64LE(8), 'EOCD offset')
    const totalDisks = locator.readUInt32LE(16)
    if (zip64Disk !== 0 || totalDisks > 1) {
      throw new Error('Multi-disk ZIP archives are not supported.')
    }
    if (zip64EocdOffset + ZIP64_EOCD_MIN_SIZE > source.size) {
      throw new Error('Invalid ZIP64 archive: EOCD record is truncated.')
    }

    const z64 = await source.readRange(zip64EocdOffset, ZIP64_EOCD_MIN_SIZE)
    if (z64.readUInt32LE(0) !== SIG_ZIP64_EOCD) {
      throw new Error('Invalid ZIP64 archive: EOCD signature mismatch.')
    }
    const z64Disk = z64.readUInt32LE(16)
    const z64CdDisk = z64.readUInt32LE(20)
    const z64DiskEntries = toSafeUint64(z64.readBigUInt64LE(24), 'disk entry count')
    const z64TotalEntries = toSafeUint64(z64.readBigUInt64LE(32), 'total entry count')
    const z64CdSize = toSafeUint64(z64.readBigUInt64LE(40), 'central directory size')
    const z64CdOffset = toSafeUint64(z64.readBigUInt64LE(48), 'central directory offset')

    if (z64Disk !== 0 || z64CdDisk !== 0 || z64DiskEntries !== z64TotalEntries) {
      throw new Error('Multi-disk ZIP archives are not supported.')
    }

    return {
      entryCount: z64TotalEntries,
      cdSize: z64CdSize,
      cdOffset: z64CdOffset
    }
  }

  if (diskNumber !== 0 || cdStartDisk !== 0 || diskEntries !== totalEntries) {
    throw new Error('Multi-disk ZIP archives are not supported.')
  }

  return { entryCount: totalEntries, cdSize, cdOffset }
}

function parseZip64ExtraField(
  extra: Buffer,
  needUncompressed: boolean,
  needCompressed: boolean,
  needOffset: boolean,
  needDiskStart: boolean
): {
  uncompressedSize?: number
  compressedSize?: number
  localHeaderOffset?: number
  diskStart?: number
} {
  let cursor = 0
  while (cursor + 4 <= extra.byteLength) {
    const headerId = extra.readUInt16LE(cursor)
    const dataSize = extra.readUInt16LE(cursor + 2)
    cursor += 4
    if (cursor + dataSize > extra.byteLength) break
    if (headerId === EXTRA_ZIP64) {
      let fieldOffset = cursor
      const end = cursor + dataSize
      const out: {
        uncompressedSize?: number
        compressedSize?: number
        localHeaderOffset?: number
        diskStart?: number
      } = {}
      if (needUncompressed) {
        if (fieldOffset + 8 > end) throw new Error('Truncated ZIP64 extra field.')
        out.uncompressedSize = toSafeUint64(extra.readBigUInt64LE(fieldOffset), 'uncompressed size')
        fieldOffset += 8
      }
      if (needCompressed) {
        if (fieldOffset + 8 > end) throw new Error('Truncated ZIP64 extra field.')
        out.compressedSize = toSafeUint64(extra.readBigUInt64LE(fieldOffset), 'compressed size')
        fieldOffset += 8
      }
      if (needOffset) {
        if (fieldOffset + 8 > end) throw new Error('Truncated ZIP64 extra field.')
        out.localHeaderOffset = toSafeUint64(
          extra.readBigUInt64LE(fieldOffset),
          'local header offset'
        )
        fieldOffset += 8
      }
      if (needDiskStart) {
        if (fieldOffset + 4 > end) throw new Error('Truncated ZIP64 extra field.')
        out.diskStart = extra.readUInt32LE(fieldOffset)
      }
      return out
    }
    cursor += dataSize
  }
  throw new Error('ZIP64 extra field required for entry but not found.')
}

async function readCentralDirectory(
  source: ZipSource,
  maxMembers: number
): Promise<CentralDirEntry[] | { error: string }> {
  const { entryCount, cdSize, cdOffset } = await parseEocd(source)
  if (entryCount > maxMembers) {
    return { error: `The archive has more than ${maxMembers} files.` }
  }
  if (cdOffset + cdSize > source.size) {
    throw new Error('Invalid ZIP archive: central directory extends past end of file.')
  }

  const cd = await source.readRange(cdOffset, cdSize)
  const entries: CentralDirEntry[] = []
  let cursor = 0

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > cd.byteLength) {
      throw new Error('Invalid ZIP archive: truncated central directory entry.')
    }
    if (cd.readUInt32LE(cursor) !== SIG_CENTRAL_DIR_HEADER) {
      throw new Error('Invalid ZIP archive: bad central directory signature.')
    }

    const flags = cd.readUInt16LE(cursor + 8)
    const compressionMethod = cd.readUInt16LE(cursor + 10)
    const crc32 = cd.readUInt32LE(cursor + 16)
    let compressedSize = cd.readUInt32LE(cursor + 20)
    let uncompressedSize = cd.readUInt32LE(cursor + 24)
    const fileNameLength = cd.readUInt16LE(cursor + 28)
    const extraFieldLength = cd.readUInt16LE(cursor + 30)
    const fileCommentLength = cd.readUInt16LE(cursor + 32)
    let diskStart = cd.readUInt16LE(cursor + 34)
    const externalFileAttributes = cd.readUInt32LE(cursor + 38)
    let localHeaderOffset = cd.readUInt32LE(cursor + 42)

    const headerTotal = 46 + fileNameLength + extraFieldLength + fileCommentLength
    if (cursor + headerTotal > cd.byteLength) {
      throw new Error('Invalid ZIP archive: central directory entry exceeds directory bounds.')
    }

    const nameStart = cursor + 46
    const extraStart = nameStart + fileNameLength
    const nameBytes = cd.subarray(nameStart, extraStart)
    const extraBytes = cd.subarray(extraStart, extraStart + extraFieldLength)
    cursor += headerTotal

    const needZ64Uncompressed = uncompressedSize === MAX_UINT32
    const needZ64Compressed = compressedSize === MAX_UINT32
    const needZ64Offset = localHeaderOffset === MAX_UINT32
    const needZ64DiskStart = diskStart === MAX_UINT16
    if (needZ64Uncompressed || needZ64Compressed || needZ64Offset || needZ64DiskStart) {
      const z64 = parseZip64ExtraField(
        extraBytes,
        needZ64Uncompressed,
        needZ64Compressed,
        needZ64Offset,
        needZ64DiskStart
      )
      if (z64.uncompressedSize !== undefined) uncompressedSize = z64.uncompressedSize
      if (z64.compressedSize !== undefined) compressedSize = z64.compressedSize
      if (z64.localHeaderOffset !== undefined) localHeaderOffset = z64.localHeaderOffset
      if (z64.diskStart !== undefined) diskStart = z64.diskStart
    }

    if (diskStart !== 0) {
      throw new Error('Multi-disk ZIP archives are not supported.')
    }

    const fileName = decodeEntryName(nameBytes, (flags & FLAG_UTF8) !== 0)
    entries.push({
      fileName,
      flags,
      compressionMethod,
      crc32,
      compressedSize,
      uncompressedSize,
      externalFileAttributes,
      localHeaderOffset
    })
  }

  return entries
}

async function extractEntry(
  source: ZipSource,
  entry: CentralDirEntry,
  target: string,
  policy: ArchivePolicy,
  totals: { extractedBytes: number }
): Promise<void> {
  if ((entry.flags & FLAG_ENCRYPTED) !== 0) {
    throw new Error(`Encrypted archive entries are not supported: ${entry.fileName}`)
  }
  if (entry.compressionMethod !== METHOD_STORE && entry.compressionMethod !== METHOD_DEFLATE) {
    throw new Error(
      `Unsupported compression method (${entry.compressionMethod}) for ${entry.fileName}`
    )
  }
  if (entry.compressionMethod === METHOD_STORE && entry.compressedSize !== entry.uncompressedSize) {
    throw new Error(`Corrupt stored entry size for ${entry.fileName}`)
  }

  if (entry.localHeaderOffset + 30 > source.size) {
    throw new Error(`Local file header out of bounds for ${entry.fileName}`)
  }
  const lfh = await source.readRange(entry.localHeaderOffset, 30)
  if (lfh.readUInt32LE(0) !== SIG_LOCAL_FILE_HEADER) {
    throw new Error(`Invalid local file header signature for ${entry.fileName}`)
  }
  if ((lfh.readUInt16LE(6) & FLAG_ENCRYPTED) !== 0) {
    throw new Error(`Encrypted archive entries are not supported: ${entry.fileName}`)
  }

  const lfhNameLen = lfh.readUInt16LE(26)
  const lfhExtraLen = lfh.readUInt16LE(28)
  const dataOffset = entry.localHeaderOffset + 30 + lfhNameLen + lfhExtraLen
  if (dataOffset + entry.compressedSize > source.size) {
    throw new Error(`Compressed data extends past end of archive for ${entry.fileName}`)
  }

  mkdirSync(dirname(target), { recursive: true })

  let entryBytes = 0
  let runningCrc = 0
  const maxMemberBytes = policy.limits.memberBytes
  const maxUnpackedBytes = policy.limits.unpackedBytes

  const verifier = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      entryBytes += chunk.byteLength
      totals.extractedBytes += chunk.byteLength

      if (entryBytes > maxMemberBytes) {
        callback(new Error(`${entry.fileName} is larger than ${maxMemberBytes / 1024 / 1024} MB`))
        return
      }
      if (entryBytes > entry.uncompressedSize) {
        callback(new Error(`Archive entry "${entry.fileName}" exceeds declared uncompressed size.`))
        return
      }
      if (maxUnpackedBytes !== undefined && totals.extractedBytes > maxUnpackedBytes) {
        callback(
          new Error(`The archive unpacks to more than ${maxUnpackedBytes / 1024 / 1024} MB.`)
        )
        return
      }

      runningCrc = zlibCrc32(chunk, runningCrc)
      callback(null, chunk)
    },
    flush(callback) {
      if (entryBytes !== entry.uncompressedSize) {
        callback(new Error(`Archive entry "${entry.fileName}" uncompressed size mismatch.`))
        return
      }
      if (runningCrc >>> 0 !== entry.crc32) {
        callback(new Error(`Archive entry "${entry.fileName}" failed CRC-32 verification.`))
        return
      }
      callback()
    }
  })

  const rawStream = source.createReadStream(dataOffset, entry.compressedSize)
  const writer = createWriteStream(target)

  try {
    if (entry.compressionMethod === METHOD_DEFLATE) {
      await pipeline(rawStream, createInflateRaw(), verifier, writer)
    } else {
      await pipeline(rawStream, verifier, writer)
    }
  } catch (err) {
    rmSync(target, { force: true })
    throw err
  }
}

async function extractOpenZip(
  source: ZipSource,
  staging: string,
  policy: ArchivePolicy
): Promise<{ error?: string }> {
  try {
    const parsed = await readCentralDirectory(source, policy.limits.members)
    if (!Array.isArray(parsed)) return parsed
    const entries = parsed

    const unpacked = entries.reduce((sum, entry) => sum + entry.uncompressedSize, 0)
    if (policy.limits.unpackedBytes !== undefined && unpacked > policy.limits.unpackedBytes) {
      return {
        error: `The archive unpacks to more than ${policy.limits.unpackedBytes / 1024 / 1024} MB.`
      }
    }

    const root = stripCommonRoot(entries.map((e) => e.fileName))
    const totals = { extractedBytes: 0 }
    let written = 0

    for (const entry of entries) {
      const verdict = classifyEntry(
        entry.fileName,
        { isSymlink: isSymlink(entry), size: entry.uncompressedSize },
        policy
      )
      if (verdict.kind === 'skip') continue
      if (verdict.kind === 'reject') return { error: verdict.reason }

      const relative = root ? verdict.path.slice(root.length + 1) : verdict.path
      if (!relative) continue

      const target = join(staging, relative)
      if (!isInside(staging, target)) {
        return { error: `Path escapes the archive: ${entry.fileName}` }
      }

      await extractEntry(source, entry, target, policy, totals)
      if (!resolveInside(staging, relative)) {
        rmSync(target, { force: true })
        return { error: `Path escapes the archive: ${entry.fileName}` }
      }
      written += 1
    }

    if (written === 0) return { error: 'The archive is empty.' }
    return {}
  } catch (err) {
    return { error: (err as Error).message }
  } finally {
    await source.close().catch(() => undefined)
  }
}

export async function extractArchiveFile(
  zipPath: string,
  staging: string,
  policy: ArchivePolicy = COURSE_POLICY
): Promise<{ error?: string }> {
  let source: ZipSource
  try {
    source = await createFileSource(zipPath)
  } catch (err) {
    return { error: `Could not read the archive: ${(err as Error).message}` }
  }
  if (source.size > policy.limits.archiveBytes) {
    await source.close().catch(() => undefined)
    return {
      error: `The archive is larger than ${policy.limits.archiveBytes / 1024 / 1024} MB.`
    }
  }
  return extractOpenZip(source, staging, policy)
}

export async function extractArchiveBuffer(
  bytes: Uint8Array,
  staging: string,
  policy: ArchivePolicy = COURSE_POLICY
): Promise<{ error?: string }> {
  if (bytes.byteLength > policy.limits.archiveBytes) {
    return {
      error: `The archive is larger than ${policy.limits.archiveBytes / 1024 / 1024} MB.`
    }
  }
  const buffer = Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return extractOpenZip(createBufferSource(buffer), staging, policy)
}
