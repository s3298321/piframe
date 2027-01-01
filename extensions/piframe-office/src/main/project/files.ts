/**
 * Low-level file utilities shared by the Office project I/O modules.
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const TEMP_FILE_SUFFIX = '.piframe.tmp'

/** Extracts lowercase extension without leading dot, or "" for extensionless/dotfiles. */
export function getFileExtension(filename: string): string {
  const base = path.posix.basename(filename)
  const dotIdx = base.lastIndexOf('.')
  if (dotIdx <= 0 || dotIdx === base.length - 1) {
    return ''
  }
  return base.slice(dotIdx + 1).toLowerCase()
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
