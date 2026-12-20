/**
 * Main-process Office vault IO barrel: classification, reading, atomic writes with
 * SHA-256 conflict detection, format conversion, copy creation, empty file creation,
 * and plain-text extraction for `.docx`, `.doc`, `.xlsx`, and `.xls`.
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type {
  BinaryWarningResult,
  DocumentFileContentResult,
  DocumentWritePayload,
  OfficeSaveCopyPayload,
  OfficeWriteResult,
  SpreadsheetFileContentResult,
  SpreadsheetWorkbookData
} from '../../../shared/types'
import { atomicWriteBytes, computeSha256, getFileExtension } from '../files'
import { normalizeRelPath, resolveVaultPath, VaultPathError } from '../paths'
import { readDocxBuffer, sanitizeOfficeHtml } from './docx-reader'
import { createEmptyDocxBuffer, writeDocxBuffer } from './docx-writer'
import { extractOfficePlainText, MAX_OFFICE_FILE_BYTES } from './extract-text'
import {
  convertDocToDocxBuffer,
  convertDocxBufferToDocBuffer,
  detectLegacyDocConverter
} from './legacy-doc'
import {
  buildPrintableDocumentHtml,
  defaultPdfExportPath,
  renderPrintableHtmlToPdfBuffer,
  twipsToInches,
  writePdfAtomic
} from './pdf-export'
import {
  createEmptyXlsBuffer,
  createEmptyXlsxBuffer,
  readXlsBuffer,
  readXlsxBuffer,
  writeXlsBuffer,
  writeXlsxBuffer
} from './spreadsheet-io'

const OFFICE_EXTENSIONS = new Set<string>(['docx', 'doc', 'xlsx', 'xls'])

function normalizeExt(rawExt: string): string {
  return rawExt.trim().replace(/^\./, '').toLowerCase()
}

/** Returns true if `ext` is a supported Office extension (`docx`, `doc`, `xlsx`, `xls`). */
export function isOfficeExtension(ext: string): boolean {
  return OFFICE_EXTENSIONS.has(normalizeExt(ext))
}

function uniqueSiblingName(parentAbs: string, stem: string, ext: string): string {
  const first = `${stem}.${ext}`
  if (!existsSync(path.join(parentAbs, first))) {
    return first
  }
  let counter = 2
  while (counter < 10_000) {
    const candidate = `${stem}-${counter}.${ext}`
    if (!existsSync(path.join(parentAbs, candidate))) {
      return candidate
    }
    counter += 1
  }
  return `${stem}-${randomUUID().slice(0, 8)}.${ext}`
}

function uniqueCopyName(parentAbs: string, stem: string, ext: string): string {
  const first = `${stem} (copy).${ext}`
  if (!existsSync(path.join(parentAbs, first))) {
    return first
  }
  let counter = 2
  while (counter < 10_000) {
    const candidate = `${stem} (copy ${counter}).${ext}`
    if (!existsSync(path.join(parentAbs, candidate))) {
      return candidate
    }
    counter += 1
  }
  return `${stem} (copy ${randomUUID().slice(0, 8)}).${ext}`
}

/**
 * Reads an Office file (`.docx`, `.doc`, `.xlsx`, `.xls`) from the vault into
 * `DocumentFileContentResult`, `SpreadsheetFileContentResult`, or `BinaryWarningResult`
 * when exceeding `MAX_OFFICE_FILE_BYTES`.
 */
export async function readOfficeFile(
  vaultPath: string,
  relPath: string
): Promise<DocumentFileContentResult | SpreadsheetFileContentResult | BinaryWarningResult> {
  const normalized = normalizeRelPath(relPath)
  const absPath = resolveVaultPath(vaultPath, normalized, { mustExist: true })
  const stat = statSync(absPath)

  if (!stat.isFile()) {
    throw new VaultPathError('EINVAL', `Not a file: ${normalized}`)
  }

  const name = path.posix.basename(normalized)
  const ext = getFileExtension(name)

  if (!isOfficeExtension(ext)) {
    throw new VaultPathError('EINVAL', `Unsupported Office extension: ${normalized}`)
  }

  if (stat.size > MAX_OFFICE_FILE_BYTES) {
    return {
      kind: 'binary',
      path: normalized,
      name,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      reason: 'too-large'
    }
  }

  const rawBuf = readFileSync(absPath)
  const hash = computeSha256(rawBuf)

  if (ext === 'docx') {
    const parsed = await readDocxBuffer(rawBuf)
    return {
      kind: 'document',
      format: 'docx',
      path: normalized,
      name,
      html: parsed.html,
      hash,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      pageMargins: parsed.pageMargins,
      warnings: parsed.warnings,
      readOnly: false
    }
  }

  if (ext === 'doc') {
    const converted = await convertDocToDocxBuffer(absPath)
    if (converted.kind === 'docx') {
      const parsed = await readDocxBuffer(converted.buffer)
      return {
        kind: 'document',
        format: 'doc',
        path: normalized,
        name,
        html: parsed.html,
        hash,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        pageMargins: parsed.pageMargins,
        warnings: [...converted.warnings, ...parsed.warnings],
        readOnly: false
      }
    }
    return {
      kind: 'document',
      format: 'doc',
      path: normalized,
      name,
      html: sanitizeOfficeHtml(converted.html),
      hash,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      warnings: converted.warnings,
      readOnly: true,
      readOnlyReason: converted.readOnlyReason
    }
  }

  if (ext === 'xlsx') {
    const parsed = await readXlsxBuffer(rawBuf)
    return {
      kind: 'spreadsheet',
      format: 'xlsx',
      path: normalized,
      name,
      workbook: parsed.workbook,
      hash,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      warnings: parsed.warnings
    }
  }

  const parsed = readXlsBuffer(rawBuf)
  return {
    kind: 'spreadsheet',
    format: 'xls',
    path: normalized,
    name,
    workbook: parsed.workbook,
    hash,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    warnings: parsed.warnings
  }
}

/**
 * Atomically writes a Word document (`.docx` or `.doc`) to the vault with SHA-256
 * conflict detection when `expectedHash` is provided.
 */
export async function writeOfficeDocument(
  vaultPath: string,
  relPath: string,
  payload: DocumentWritePayload,
  expectedHash?: string | null
): Promise<OfficeWriteResult> {
  const normalized = normalizeRelPath(relPath)
  const absPath = resolveVaultPath(vaultPath, normalized)
  const ext = getFileExtension(path.posix.basename(normalized))

  if (ext !== 'docx' && ext !== 'doc') {
    throw new VaultPathError('EINVAL', `Not a Word document path: ${normalized}`)
  }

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
        diskMtimeMs: diskStat.mtimeMs,
        diskHash
      }
    }
  }

  const docxBytes = await writeDocxBuffer(payload)
  const outBytes = ext === 'doc' ? await convertDocxBufferToDocBuffer(docxBytes) : docxBytes

  mkdirSync(path.dirname(absPath), { recursive: true })
  atomicWriteBytes(absPath, outBytes)

  const stat = statSync(absPath)
  return {
    status: 'ok',
    mtimeMs: stat.mtimeMs,
    hash: computeSha256(outBytes)
  }
}

/**
 * Atomically writes a spreadsheet (`.xlsx` or `.xls`) to the vault with SHA-256
 * conflict detection. For existing `.xlsx` files, patches the workbook in place.
 */
export async function writeOfficeSpreadsheet(
  vaultPath: string,
  relPath: string,
  workbook: SpreadsheetWorkbookData,
  expectedHash?: string | null
): Promise<OfficeWriteResult> {
  const normalized = normalizeRelPath(relPath)
  const absPath = resolveVaultPath(vaultPath, normalized)
  const ext = getFileExtension(path.posix.basename(normalized))

  if (ext !== 'xlsx' && ext !== 'xls') {
    throw new VaultPathError('EINVAL', `Not a spreadsheet path: ${normalized}`)
  }

  let existingBytes: Buffer | undefined
  if (existsSync(absPath)) {
    const diskStat = statSync(absPath)
    if (!diskStat.isFile()) {
      throw new VaultPathError('EINVAL', `Cannot overwrite non-file: ${normalized}`)
    }
    existingBytes = readFileSync(absPath)
    if (expectedHash !== undefined && expectedHash !== null) {
      const diskHash = computeSha256(existingBytes)
      if (diskHash !== expectedHash) {
        return {
          status: 'conflict',
          diskMtimeMs: diskStat.mtimeMs,
          diskHash
        }
      }
    }
  }

  const outBytes =
    ext === 'xlsx' ? await writeXlsxBuffer(workbook, existingBytes) : writeXlsBuffer(workbook)

  mkdirSync(path.dirname(absPath), { recursive: true })
  atomicWriteBytes(absPath, outBytes)

  const stat = statSync(absPath)
  return {
    status: 'ok',
    mtimeMs: stat.mtimeMs,
    hash: computeSha256(outBytes)
  }
}

/**
 * Converts a legacy `.doc` to `.docx` or `.xls` to `.xlsx` as a sibling file in the vault.
 */
export async function convertOfficeToModern(
  vaultPath: string,
  relPath: string
): Promise<{ relPath: string; name: string }> {
  const normalized = normalizeRelPath(relPath)
  const absPath = resolveVaultPath(vaultPath, normalized, { mustExist: true })
  const stat = statSync(absPath)
  if (!stat.isFile()) {
    throw new VaultPathError('EINVAL', `Not a file: ${normalized}`)
  }

  const baseName = path.posix.basename(normalized)
  const ext = getFileExtension(baseName)
  if (ext !== 'doc' && ext !== 'xls') {
    throw new VaultPathError(
      'EINVAL',
      `Only legacy .doc and .xls files can be converted: ${normalized}`
    )
  }

  const targetExt = ext === 'doc' ? 'docx' : 'xlsx'
  const stem = baseName.slice(0, -(ext.length + 1))
  const parentRel = path.posix.dirname(normalized)
  const parentAbs = path.dirname(absPath)

  const destName = uniqueSiblingName(parentAbs, stem, targetExt)
  const destRel = parentRel === '.' ? destName : `${parentRel}/${destName}`
  const destAbs = resolveVaultPath(vaultPath, destRel)

  let outBytes: Buffer
  if (ext === 'doc') {
    const converted = await convertDocToDocxBuffer(absPath)
    if (converted.kind === 'docx') {
      outBytes = converted.buffer
    } else {
      outBytes = await writeDocxBuffer({ html: sanitizeOfficeHtml(converted.html) })
    }
  } else {
    const rawBuf = readFileSync(absPath)
    const parsed = readXlsBuffer(rawBuf)
    outBytes = await writeXlsxBuffer(parsed.workbook)
  }

  atomicWriteBytes(destAbs, outBytes)
  return { relPath: destRel, name: destName }
}

/**
 * Saves a sibling copy of an Office document or spreadsheet in the vault.
 */
export async function saveOfficeCopy(
  vaultPath: string,
  relPath: string,
  payload: OfficeSaveCopyPayload
): Promise<{ relPath: string; name: string }> {
  const normalized = normalizeRelPath(relPath)
  const absPath = resolveVaultPath(vaultPath, normalized)
  const baseName = path.posix.basename(normalized)
  const origExt = getFileExtension(baseName)
  const stem = origExt.length > 0 ? baseName.slice(0, -(origExt.length + 1)) : baseName
  const parentRel = path.posix.dirname(normalized)
  const parentAbs = path.dirname(absPath)

  let copyExt: string
  let outBytes: Buffer

  if (payload.kind === 'document') {
    const canWriteDoc = detectLegacyDocConverter().backend !== 'fallback'
    copyExt = origExt === 'doc' && canWriteDoc ? 'doc' : 'docx'
    const docxBytes = await writeDocxBuffer(payload.payload)
    outBytes = copyExt === 'doc' ? await convertDocxBufferToDocBuffer(docxBytes) : docxBytes
  } else {
    copyExt = origExt === 'xls' ? 'xls' : 'xlsx'
    outBytes =
      copyExt === 'xls' ? writeXlsBuffer(payload.workbook) : await writeXlsxBuffer(payload.workbook)
  }

  mkdirSync(parentAbs, { recursive: true })
  const copyName = uniqueCopyName(parentAbs, stem, copyExt)
  const copyRel = parentRel === '.' ? copyName : `${parentRel}/${copyName}`
  const copyAbs = resolveVaultPath(vaultPath, copyRel)

  atomicWriteBytes(copyAbs, outBytes)
  return { relPath: copyRel, name: copyName }
}

/**
 * Creates a valid, minimal empty Office file (`.docx`, `.doc`, `.xlsx`, or `.xls`)
 * atomically at `absPath`.
 */
export async function createEmptyOfficeFile(absPath: string, ext?: string): Promise<void> {
  const resolvedExt = normalizeExt(ext ?? getFileExtension(path.basename(absPath)))
  if (!isOfficeExtension(resolvedExt)) {
    throw new Error(`Unsupported Office extension: ${resolvedExt || '(none)'}`)
  }

  let bytes: Buffer
  if (resolvedExt === 'docx') {
    bytes = await createEmptyDocxBuffer()
  } else if (resolvedExt === 'doc') {
    const emptyDocx = await createEmptyDocxBuffer()
    bytes = await convertDocxBufferToDocBuffer(emptyDocx)
  } else if (resolvedExt === 'xlsx') {
    bytes = await createEmptyXlsxBuffer()
  } else {
    bytes = createEmptyXlsBuffer()
  }

  mkdirSync(path.dirname(absPath), { recursive: true })
  atomicWriteBytes(absPath, bytes)
}

export {
  buildPrintableDocumentHtml,
  defaultPdfExportPath,
  extractOfficePlainText,
  MAX_OFFICE_FILE_BYTES,
  renderPrintableHtmlToPdfBuffer,
  twipsToInches,
  writePdfAtomic
}
