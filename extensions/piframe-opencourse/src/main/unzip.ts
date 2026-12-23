/**
 * Safe ZIP archive extraction using `yauzl` (Electron-free, zip-slip hardened).
 */
import { createWriteStream, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fromBuffer, open as openZip, type Entry, type ZipFile } from 'yauzl'
import {
  classifyEntry,
  COURSE_POLICY,
  stripCommonRoot,
  type ArchivePolicy
} from '../core/import'
import { resolveInside } from '../core/safepath'

function isSymlink(entry: Entry): boolean {
  return ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000
}

function openArchivePath(zipPath: string): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    openZip(zipPath, { lazyEntries: true, autoClose: false }, (err, zipfile) => {
      if (err || !zipfile) reject(err ?? new Error('Could not read the archive.'))
      else resolve(zipfile)
    })
  })
}

function openArchiveBuffer(buffer: Buffer): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    fromBuffer(buffer, { lazyEntries: true, autoClose: false }, (err, zipfile) => {
      if (err || !zipfile) reject(err ?? new Error('Could not read the archive.'))
      else resolve(zipfile)
    })
  })
}

function readEntries(zip: ZipFile): Promise<Entry[]> {
  return new Promise((resolve, reject) => {
    const entries: Entry[] = []
    zip.on('entry', (entry: Entry) => {
      entries.push(entry)
      zip.readEntry()
    })
    zip.on('end', () => resolve(entries))
    zip.on('error', reject)
    zip.readEntry()
  })
}

function extractEntry(zip: ZipFile, entry: Entry, target: string): Promise<void> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (err, stream) => {
      if (err || !stream) return reject(err ?? new Error(`Could not read ${entry.fileName}`))
      mkdirSync(dirname(target), { recursive: true })
      pipeline(stream, createWriteStream(target)).then(resolve, reject)
    })
  })
}

async function extractOpenZip(
  zip: ZipFile,
  staging: string,
  policy: ArchivePolicy
): Promise<{ error?: string }> {
  try {
    const entries = await readEntries(zip)
    if (entries.length > policy.limits.members) {
      return { error: `The archive has more than ${policy.limits.members} files.` }
    }
    const unpacked = entries.reduce((sum, entry) => sum + entry.uncompressedSize, 0)
    if (policy.limits.unpackedBytes !== undefined && unpacked > policy.limits.unpackedBytes) {
      return {
        error: `The archive unpacks to more than ${policy.limits.unpackedBytes / 1024 / 1024} MB.`
      }
    }

    const root = stripCommonRoot(entries.map((e) => e.fileName))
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
      await extractEntry(zip, entry, target)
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
    zip.close()
  }
}

export async function extractArchiveFile(
  zipPath: string,
  staging: string,
  policy: ArchivePolicy = COURSE_POLICY
): Promise<{ error?: string }> {
  let zip: ZipFile
  try {
    zip = await openArchivePath(zipPath)
  } catch (err) {
    return { error: `Could not read the archive: ${(err as Error).message}` }
  }
  return extractOpenZip(zip, staging, policy)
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
  let zip: ZipFile
  try {
    zip = await openArchiveBuffer(Buffer.from(bytes))
  } catch (err) {
    return { error: `Could not read the archive: ${(err as Error).message}` }
  }
  return extractOpenZip(zip, staging, policy)
}
