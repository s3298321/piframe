/**
 * Portable `.zip` archive exporter built directly on Node 22 `node:zlib`
 * (zero OS subprocesses, cross-platform, deterministic, size-capped) and
 * optional Electron native dialog loader.
 */
import { createReadStream, existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32 as zlibCrc32, createDeflateRaw, deflateRawSync } from 'node:zlib'
import { extensionOf, LIMITS } from '../core/import'
import { referencedAssets } from '../core/manifest'
import { resolveInside } from '../core/safepath'
import { validateManifest } from '../core/schema'
import { currentFormat, portableManifest } from '../core/course-document'
import type { CourseDocument, ExportZipResult } from '../shared/types'

const SIG_LOCAL_FILE_HEADER = 0x04034b50
const SIG_CENTRAL_DIR_HEADER = 0x02014b50
const SIG_EOCD = 0x06054b50

const FLAG_UTF8 = 0x0800
const METHOD_STORE = 0
const METHOD_DEFLATE = 8
const VERSION_MADE_BY_UNIX_20 = (3 << 8) | 20
const VERSION_NEEDED_20 = 20
const UNIX_REGULAR_FILE_ATTRS = (0o100644 << 16) >>> 0
const MAX_UINT16 = 0xffff
const MAX_UINT32 = 0xffffffff
const EOCD_SIZE = 22

/** Media and font formats that are already compressed; storing them avoids wasted CPU. */
const PRECOMPRESSED_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.mp4',
  '.webm',
  '.mp3',
  '.ogg',
  '.woff2'
])

export interface ElectronDialogLike {
  showOpenDialog?: (
    winOrOpts: unknown,
    maybeOpts?: unknown
  ) => Promise<{ canceled: boolean; filePaths: string[] }>
  showSaveDialog?: (
    winOrOpts: unknown,
    maybeOpts?: unknown
  ) => Promise<{ canceled: boolean; filePath?: string }>
}

export interface ElectronModuleLike {
  dialog?: ElectronDialogLike
  BrowserWindow?: { getFocusedWindow?: () => unknown }
}

export async function loadElectronModule(): Promise<ElectronModuleLike | null> {
  try {
    const req = (globalThis as { require?: NodeRequire }).require
    if (typeof req === 'function') {
      const mod = req('electron') as ElectronModuleLike | string
      if (mod && typeof mod === 'object') return mod
    }
  } catch {
    // Not in Electron CJS context.
  }
  try {
    const specifier = 'electron'
    const mod = (await import(/* @vite-ignore */ specifier)) as ElectronModuleLike & {
      default?: ElectronModuleLike
    }
    if (mod && typeof mod === 'object') {
      return 'dialog' in mod ? mod : (mod.default ?? null)
    }
  } catch {
    // Running outside Electron (e.g. Vitest or vanilla Node).
  }
  return null
}

function encodeDosDateTime(date: Date): { modTime: number; modDate: number } {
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

interface EncodedZipEntry {
  nameBuf: Buffer
  compressionMethod: number
  crc32: number
  compressedData: Buffer
  uncompressedSize: number
  modTime: number
  modDate: number
}

function shouldStore(entryPath: string, size: number): boolean {
  return size === 0 || PRECOMPRESSED_EXTENSIONS.has(extensionOf(entryPath))
}

async function encodeFileEntry(
  entryPath: string,
  diskPath: string,
  maxRemainingBytes: number
): Promise<EncodedZipEntry> {
  const stat = statSync(diskPath)
  const uncompressedSize = stat.size
  if (uncompressedSize > LIMITS.memberBytes) {
    throw new Error(`${entryPath} exceeds the maximum file size limit.`)
  }
  const nameBuf = Buffer.from(entryPath, 'utf8')
  if (nameBuf.byteLength > MAX_UINT16) {
    throw new Error(`Archive entry path is too long: ${entryPath}`)
  }

  const useStore = shouldStore(entryPath, uncompressedSize)
  const { modTime, modDate } = encodeDosDateTime(stat.mtime)

  let runningCrc = 0
  let totalRead = 0
  const compressedChunks: Buffer[] = []
  let compressedBytes = 0

  const hashTransform = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      totalRead += chunk.byteLength
      if (totalRead > LIMITS.memberBytes) {
        callback(new Error(`${entryPath} exceeds the maximum file size limit.`))
        return
      }
      runningCrc = zlibCrc32(chunk, runningCrc)
      callback(null, chunk)
    }
  })

  const collector = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      compressedBytes += chunk.byteLength
      if (compressedBytes > maxRemainingBytes) {
        callback(new Error('The exported course exceeds the import size limit.'))
        return
      }
      compressedChunks.push(chunk)
      callback()
    }
  })

  const source = createReadStream(diskPath)
  if (useStore) {
    await pipeline(source, hashTransform, collector)
  } else {
    await pipeline(source, hashTransform, createDeflateRaw({ level: 6 }), collector)
  }

  return {
    nameBuf,
    compressionMethod: useStore ? METHOD_STORE : METHOD_DEFLATE,
    crc32: runningCrc >>> 0,
    compressedData: Buffer.concat(compressedChunks, compressedBytes),
    uncompressedSize: totalRead,
    modTime,
    modDate
  }
}

function encodeBufferEntry(
  entryPath: string,
  data: Buffer,
  mtime: Date,
  maxRemainingBytes: number
): EncodedZipEntry {
  const nameBuf = Buffer.from(entryPath, 'utf8')
  if (nameBuf.byteLength > MAX_UINT16) {
    throw new Error(`Archive entry path is too long: ${entryPath}`)
  }
  const useStore = shouldStore(entryPath, data.byteLength)
  const compressedData = useStore ? data : deflateRawSync(data, { level: 6 })
  if (compressedData.byteLength > maxRemainingBytes) {
    throw new Error('The exported course exceeds the import size limit.')
  }
  const { modTime, modDate } = encodeDosDateTime(mtime)
  return {
    nameBuf,
    compressionMethod: useStore ? METHOD_STORE : METHOD_DEFLATE,
    crc32: zlibCrc32(data) >>> 0,
    compressedData,
    uncompressedSize: data.byteLength,
    modTime,
    modDate
  }
}

function serializeZipEntries(entries: EncodedZipEntry[], maxArchiveBytes: number): Uint8Array {
  if (entries.length > MAX_UINT16) {
    throw new Error('Archive exceeds maximum supported entry count.')
  }

  const localParts: Buffer[] = []
  const cdParts: Buffer[] = []
  let localOffset = 0
  let cdSize = 0

  for (const entry of entries) {
    if (
      localOffset > MAX_UINT32 ||
      entry.compressedData.byteLength > MAX_UINT32 ||
      entry.uncompressedSize > MAX_UINT32
    ) {
      throw new Error('The exported course exceeds the import size limit.')
    }

    const lfh = Buffer.allocUnsafe(30)
    lfh.writeUInt32LE(SIG_LOCAL_FILE_HEADER, 0)
    lfh.writeUInt16LE(VERSION_NEEDED_20, 4)
    lfh.writeUInt16LE(FLAG_UTF8, 6)
    lfh.writeUInt16LE(entry.compressionMethod, 8)
    lfh.writeUInt16LE(entry.modTime, 10)
    lfh.writeUInt16LE(entry.modDate, 12)
    lfh.writeUInt32LE(entry.crc32, 14)
    lfh.writeUInt32LE(entry.compressedData.byteLength, 18)
    lfh.writeUInt32LE(entry.uncompressedSize, 22)
    lfh.writeUInt16LE(entry.nameBuf.byteLength, 26)
    lfh.writeUInt16LE(0, 28)

    localParts.push(lfh, entry.nameBuf, entry.compressedData)

    const cdh = Buffer.allocUnsafe(46)
    cdh.writeUInt32LE(SIG_CENTRAL_DIR_HEADER, 0)
    cdh.writeUInt16LE(VERSION_MADE_BY_UNIX_20, 4)
    cdh.writeUInt16LE(VERSION_NEEDED_20, 6)
    cdh.writeUInt16LE(FLAG_UTF8, 8)
    cdh.writeUInt16LE(entry.compressionMethod, 10)
    cdh.writeUInt16LE(entry.modTime, 12)
    cdh.writeUInt16LE(entry.modDate, 14)
    cdh.writeUInt32LE(entry.crc32, 16)
    cdh.writeUInt32LE(entry.compressedData.byteLength, 20)
    cdh.writeUInt32LE(entry.uncompressedSize, 24)
    cdh.writeUInt16LE(entry.nameBuf.byteLength, 28)
    cdh.writeUInt16LE(0, 30)
    cdh.writeUInt16LE(0, 32)
    cdh.writeUInt16LE(0, 34)
    cdh.writeUInt16LE(0, 36)
    cdh.writeUInt32LE(UNIX_REGULAR_FILE_ATTRS, 38)
    cdh.writeUInt32LE(localOffset, 42)

    cdParts.push(cdh, entry.nameBuf)

    localOffset += 30 + entry.nameBuf.byteLength + entry.compressedData.byteLength
    cdSize += 46 + entry.nameBuf.byteLength

    if (localOffset + cdSize + EOCD_SIZE > maxArchiveBytes) {
      throw new Error('The exported course exceeds the import size limit.')
    }
  }

  const eocd = Buffer.allocUnsafe(EOCD_SIZE)
  eocd.writeUInt32LE(SIG_EOCD, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdSize, 12)
  eocd.writeUInt32LE(localOffset, 16)
  eocd.writeUInt16LE(0, 20)

  const totalSize = localOffset + cdSize + EOCD_SIZE
  const archiveBuffer = Buffer.concat([...localParts, ...cdParts, eocd], totalSize)
  return new Uint8Array(archiveBuffer.buffer, archiveBuffer.byteOffset, archiveBuffer.byteLength)
}

export async function buildPortableCourseArchiveBytes(options: {
  document: CourseDocument
  packageDir: string
  enumeratePackageFiles: (root: string) => string[]
}): Promise<{ bytes: Uint8Array; filename: string }> {
  const { document, packageDir, enumeratePackageFiles } = options
  if (!document.manifest) {
    throw new Error('Save a valid course before exporting it.')
  }
  const packed = currentFormat(portableManifest(document.manifest))
  const errors = validateManifest(packed)
  if (errors.length > 0) throw new Error(errors.join('; '))

  const committed = new Set(referencedAssets(document.manifest))
  const uncommitted = new Set(
    (document.attachments ?? [])
      .filter((a) => a.managed && !a.files.some((f) => committed.has(f)))
      .flatMap((a) => a.files)
  )

  const fileEntries: Array<{ relPath: string; diskPath: string }> = []
  const includedRealPaths = new Set<string>()
  const hasPackageDir = existsSync(packageDir)

  if (hasPackageDir) {
    for (const file of enumeratePackageFiles(packageDir)) {
      if (file === 'course.json' || uncommitted.has(file)) continue
      const from = resolveInside(packageDir, file)
      if (!from) throw new Error('Invalid package asset.')
      const posixRel = file.replaceAll('\\', '/')
      fileEntries.push({ relPath: posixRel, diskPath: from })
      includedRealPaths.add(realpathSync(from))
    }
  }

  for (const file of referencedAssets(packed)) {
    if (file === 'course.json') continue
    const resolved = hasPackageDir ? resolveInside(packageDir, file) : null
    if (!resolved || !includedRealPaths.has(resolved)) {
      throw new Error(`Missing attachment: ${file}`)
    }
  }

  fileEntries.sort((a, b) => a.relPath.localeCompare(b.relPath))

  const encodedEntries: EncodedZipEntry[] = []
  let estimatedBytes = EOCD_SIZE

  const manifestBytes = Buffer.from(JSON.stringify(packed, null, 2) + '\n', 'utf8')
  const manifestEntry = encodeBufferEntry(
    'course.json',
    manifestBytes,
    new Date(),
    Math.max(0, LIMITS.archiveBytes - estimatedBytes - 76 - 'course.json'.length * 2)
  )
  encodedEntries.push(manifestEntry)
  estimatedBytes +=
    76 + manifestEntry.nameBuf.byteLength * 2 + manifestEntry.compressedData.byteLength

  for (const { relPath, diskPath } of fileEntries) {
    const nameByteLen = Buffer.byteLength(relPath, 'utf8')
    const overhead = 76 + nameByteLen * 2
    const remaining = LIMITS.archiveBytes - estimatedBytes - overhead
    if (remaining < 0) {
      throw new Error('The exported course exceeds the import size limit.')
    }
    const encoded = await encodeFileEntry(relPath, diskPath, remaining)
    encodedEntries.push(encoded)
    estimatedBytes += overhead + encoded.compressedData.byteLength
  }

  const bytes = serializeZipEntries(encodedEntries, LIMITS.archiveBytes)
  return { bytes, filename: `${packed.slug || 'course'}.zip` }
}

export async function exportPortableCourseZip(options: {
  document: CourseDocument
  packageDir: string
  enumeratePackageFiles: (root: string) => string[]
  destinationPath?: string
}): Promise<ExportZipResult> {
  const { bytes, filename } = await buildPortableCourseArchiveBytes(options)
  if (options.destinationPath) {
    mkdirSync(path.dirname(options.destinationPath), { recursive: true })
    writeFileSync(options.destinationPath, bytes)
    return { saved: options.destinationPath, filename }
  }

  const electronMod = await loadElectronModule()
  const showSaveDialog = electronMod?.dialog?.showSaveDialog
  if (typeof showSaveDialog === 'function') {
    const focused = electronMod?.BrowserWindow?.getFocusedWindow?.()
    const dialogOpts = {
      title: 'Export course',
      defaultPath: filename,
      filters: [{ name: 'Course archive', extensions: ['zip'] }]
    }
    const picked = focused
      ? await showSaveDialog(focused, dialogOpts)
      : await showSaveDialog(dialogOpts)
    if (picked.canceled || !picked.filePath) {
      return { saved: null, filename }
    }
    writeFileSync(picked.filePath, bytes)
    return { saved: picked.filePath, filename }
  }

  return { saved: null, filename, bytes }
}
