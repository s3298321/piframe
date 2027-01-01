/**
 * Main-process Office project IO barrel: classification, reading, atomic writes with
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
  ExtensionBackendFilesApi,
  OfficeSaveCopyPayload,
  OfficeWriteResult,
  SpreadsheetFileContentResult,
  SpreadsheetWorkbookData
} from '../../../shared/types'
import { atomicWriteBytes, computeSha256, getFileExtension } from '../files'
import { isInsideReservedDir, normalizeRelPath, resolveProjectPath, ProjectPathError } from '../paths'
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

function existsViaHostOrDisk(
  projectPath: string,
  relPath: string,
  files?: ExtensionBackendFilesApi
): boolean {
  if (files) {
    try {
      files.stat(relPath)
      return true
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('PIFRAME_FILE_LAYER_LOCKED:')) {
        throw err
      }
      return false
    }
  }
  try {
    return existsSync(resolveProjectPath(projectPath, relPath))
  } catch {
    return false
  }
}

function uniqueSiblingName(
  projectPath: string,
  parentRel: string,
  stem: string,
  ext: string,
  files?: ExtensionBackendFilesApi
): string {
  const joinRel = (name: string): string => (parentRel === '.' || parentRel === '' ? name : `${parentRel}/${name}`)
  const first = `${stem}.${ext}`
  if (!existsViaHostOrDisk(projectPath, joinRel(first), files)) {
    return first
  }
  let counter = 2
  while (counter < 10_000) {
    const candidate = `${stem}-${counter}.${ext}`
    if (!existsViaHostOrDisk(projectPath, joinRel(candidate), files)) {
      return candidate
    }
    counter += 1
  }
  return `${stem}-${randomUUID().slice(0, 8)}.${ext}`
}

function uniqueCopyName(
  projectPath: string,
  parentRel: string,
  stem: string,
  ext: string,
  files?: ExtensionBackendFilesApi
): string {
  const joinRel = (name: string): string => (parentRel === '.' || parentRel === '' ? name : `${parentRel}/${name}`)
  const first = `${stem} (copy).${ext}`
  if (!existsViaHostOrDisk(projectPath, joinRel(first), files)) {
    return first
  }
  let counter = 2
  while (counter < 10_000) {
    const candidate = `${stem} (copy ${counter}).${ext}`
    if (!existsViaHostOrDisk(projectPath, joinRel(candidate), files)) {
      return candidate
    }
    counter += 1
  }
  return `${stem} (copy ${randomUUID().slice(0, 8)}).${ext}`
}

/**
 * Reads an Office file (`.docx`, `.doc`, `.xlsx`, `.xls`) from the project into
 * `DocumentFileContentResult`, `SpreadsheetFileContentResult`, or `BinaryWarningResult`
 * when exceeding `MAX_OFFICE_FILE_BYTES`.
 */
export async function readOfficeFile(
  projectPath: string,
  relPath: string,
  files?: ExtensionBackendFilesApi
): Promise<DocumentFileContentResult | SpreadsheetFileContentResult | BinaryWarningResult> {
  const normalized = normalizeRelPath(relPath)
  const name = path.posix.basename(normalized)
  const ext = getFileExtension(name)

  if (!isOfficeExtension(ext)) {
    throw new ProjectPathError('EINVAL', `Unsupported Office extension: ${normalized}`)
  }

  let size: number
  let mtimeMs: number
  let rawBuf: Buffer
  let hash: string
  let plaintextAbsPath: string | null = null

  if (files) {
    const stat = files.stat(normalized)
    size = stat.size
    mtimeMs = stat.mtimeMs
    if (size > MAX_OFFICE_FILE_BYTES) {
      return {
        kind: 'binary',
        path: normalized,
        name,
        size,
        mtimeMs,
        reason: 'too-large'
      }
    }
    if (ext === 'doc') {
      try {
        const candidateAbs = resolveProjectPath(projectPath, normalized, { mustExist: true })
        if (statSync(candidateAbs).isFile()) {
          plaintextAbsPath = candidateAbs
        }
      } catch {
        plaintextAbsPath = null
      }
      if (!plaintextAbsPath) {
        throw new ProjectPathError(
          'EINVAL',
          'Legacy .doc files cannot be opened while private because external converters require a plaintext disk path. Convert to .docx or make the file public first.'
        )
      }
    }
    const bytesResult = files.readBytes(normalized)
    rawBuf = Buffer.from(
      bytesResult.bytes.buffer,
      bytesResult.bytes.byteOffset,
      bytesResult.bytes.byteLength
    )
    hash = bytesResult.hash
  } else {
    const absPath = resolveProjectPath(projectPath, normalized, { mustExist: true })
    const stat = statSync(absPath)

    if (!stat.isFile()) {
      throw new ProjectPathError('EINVAL', `Not a file: ${normalized}`)
    }

    size = stat.size
    mtimeMs = stat.mtimeMs
    plaintextAbsPath = absPath

    if (size > MAX_OFFICE_FILE_BYTES) {
      return {
        kind: 'binary',
        path: normalized,
        name,
        size,
        mtimeMs,
        reason: 'too-large'
      }
    }

    rawBuf = readFileSync(absPath)
    hash = computeSha256(rawBuf)
  }

  if (ext === 'docx') {
    const parsed = await readDocxBuffer(rawBuf)
    return {
      kind: 'document',
      format: 'docx',
      path: normalized,
      name,
      html: parsed.html,
      hash,
      size,
      mtimeMs,
      pageMargins: parsed.pageMargins,
      warnings: parsed.warnings,
      readOnly: false
    }
  }

  if (ext === 'doc') {
    const converted = await convertDocToDocxBuffer(plaintextAbsPath!)
    if (converted.kind === 'docx') {
      const parsed = await readDocxBuffer(converted.buffer)
      return {
        kind: 'document',
        format: 'doc',
        path: normalized,
        name,
        html: parsed.html,
        hash,
        size,
        mtimeMs,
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
      size,
      mtimeMs,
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
      size,
      mtimeMs,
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
    size,
    mtimeMs,
    warnings: parsed.warnings
  }
}

/**
 * Atomically writes a Word document (`.docx` or `.doc`) to the project with SHA-256
 * conflict detection when `expectedHash` is provided.
 */
export async function writeOfficeDocument(
  projectPath: string,
  relPath: string,
  payload: DocumentWritePayload,
  expectedHash?: string | null,
  files?: ExtensionBackendFilesApi
): Promise<OfficeWriteResult> {
  const normalized = normalizeRelPath(relPath)
  const ext = getFileExtension(path.posix.basename(normalized))

  if (ext !== 'docx' && ext !== 'doc') {
    throw new ProjectPathError('EINVAL', `Not a Word document path: ${normalized}`)
  }

  if (files) {
    if (expectedHash !== undefined && expectedHash !== null) {
      try {
        const diskStat = files.stat(normalized)
        if (diskStat.hash !== expectedHash) {
          return {
            status: 'conflict',
            diskMtimeMs: diskStat.mtimeMs,
            diskHash: diskStat.hash
          }
        }
      } catch {
        // File does not exist yet.
      }
    }
    const docxBytes = await writeDocxBuffer(payload)
    const outBytes = ext === 'doc' ? await convertDocxBufferToDocBuffer(docxBytes) : docxBytes
    return files.writeBytes(normalized, new Uint8Array(outBytes), expectedHash ?? null)
  }

  const absPath = resolveProjectPath(projectPath, normalized)

  if (expectedHash !== undefined && expectedHash !== null && existsSync(absPath)) {
    const diskStat = statSync(absPath)
    if (!diskStat.isFile()) {
      throw new ProjectPathError('EINVAL', `Cannot overwrite non-file: ${normalized}`)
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
 * Atomically writes a spreadsheet (`.xlsx` or `.xls`) to the project with SHA-256
 * conflict detection. For existing `.xlsx` files, patches the workbook in place.
 */
export async function writeOfficeSpreadsheet(
  projectPath: string,
  relPath: string,
  workbook: SpreadsheetWorkbookData,
  expectedHash?: string | null,
  files?: ExtensionBackendFilesApi
): Promise<OfficeWriteResult> {
  const normalized = normalizeRelPath(relPath)
  const ext = getFileExtension(path.posix.basename(normalized))

  if (ext !== 'xlsx' && ext !== 'xls') {
    throw new ProjectPathError('EINVAL', `Not a spreadsheet path: ${normalized}`)
  }

  if (files) {
    let existingBytes: Buffer | undefined
    try {
      const existing = files.readBytes(normalized)
      existingBytes = Buffer.from(
        existing.bytes.buffer,
        existing.bytes.byteOffset,
        existing.bytes.byteLength
      )
      if (expectedHash !== undefined && expectedHash !== null && existing.hash !== expectedHash) {
        return {
          status: 'conflict',
          diskMtimeMs: existing.mtimeMs,
          diskHash: existing.hash
        }
      }
    } catch {
      existingBytes = undefined
    }

    const outBytes =
      ext === 'xlsx' ? await writeXlsxBuffer(workbook, existingBytes) : writeXlsBuffer(workbook)
    return files.writeBytes(normalized, new Uint8Array(outBytes), expectedHash ?? null)
  }

  const absPath = resolveProjectPath(projectPath, normalized)

  let existingBytes: Buffer | undefined
  if (existsSync(absPath)) {
    const diskStat = statSync(absPath)
    if (!diskStat.isFile()) {
      throw new ProjectPathError('EINVAL', `Cannot overwrite non-file: ${normalized}`)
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
 * Converts a legacy `.doc` to `.docx` or `.xls` to `.xlsx` as a sibling file in the project.
 */
export async function convertOfficeToModern(
  projectPath: string,
  relPath: string,
  files?: ExtensionBackendFilesApi
): Promise<{ relPath: string; name: string }> {
  const normalized = normalizeRelPath(relPath)
  const baseName = path.posix.basename(normalized)
  const ext = getFileExtension(baseName)
  if (ext !== 'doc' && ext !== 'xls') {
    throw new ProjectPathError(
      'EINVAL',
      `Only legacy .doc and .xls files can be converted: ${normalized}`
    )
  }

  const targetExt = ext === 'doc' ? 'docx' : 'xlsx'
  const stem = baseName.slice(0, -(ext.length + 1))
  const parentRel = path.posix.dirname(normalized)

  const destName = uniqueSiblingName(projectPath, parentRel, stem, targetExt, files)
  const destRel = parentRel === '.' ? destName : `${parentRel}/${destName}`

  let outBytes: Buffer
  if (ext === 'doc') {
    const absPath = resolveProjectPath(projectPath, normalized, { mustExist: true })
    if (!statSync(absPath).isFile()) {
      throw new ProjectPathError('EINVAL', `Not a file: ${normalized}`)
    }
    const converted = await convertDocToDocxBuffer(absPath)
    if (converted.kind === 'docx') {
      outBytes = converted.buffer
    } else {
      outBytes = await writeDocxBuffer({ html: sanitizeOfficeHtml(converted.html) })
    }
  } else {
    let rawBuf: Buffer
    if (files) {
      const read = files.readBytes(normalized)
      rawBuf = Buffer.from(read.bytes.buffer, read.bytes.byteOffset, read.bytes.byteLength)
    } else {
      const absPath = resolveProjectPath(projectPath, normalized, { mustExist: true })
      if (!statSync(absPath).isFile()) {
        throw new ProjectPathError('EINVAL', `Not a file: ${normalized}`)
      }
      rawBuf = readFileSync(absPath)
    }
    const parsed = readXlsBuffer(rawBuf)
    outBytes = await writeXlsxBuffer(parsed.workbook)
  }

  if (files) {
    files.writeBytes(destRel, new Uint8Array(outBytes), null)
  } else {
    const destAbs = resolveProjectPath(projectPath, destRel)
    atomicWriteBytes(destAbs, outBytes)
  }
  return { relPath: destRel, name: destName }
}

/**
 * Saves a sibling copy of an Office document or spreadsheet in the project.
 */
export async function saveOfficeCopy(
  projectPath: string,
  relPath: string,
  payload: OfficeSaveCopyPayload,
  files?: ExtensionBackendFilesApi
): Promise<{ relPath: string; name: string }> {
  const normalized = normalizeRelPath(relPath)
  const baseName = path.posix.basename(normalized)
  const origExt = getFileExtension(baseName)
  const stem = origExt.length > 0 ? baseName.slice(0, -(origExt.length + 1)) : baseName
  const parentRel = path.posix.dirname(normalized)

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

  const copyName = uniqueCopyName(projectPath, parentRel, stem, copyExt, files)
  const copyRel = parentRel === '.' ? copyName : `${parentRel}/${copyName}`

  if (files) {
    files.writeBytes(copyRel, new Uint8Array(outBytes), null)
  } else {
    const copyAbs = resolveProjectPath(projectPath, copyRel)
    mkdirSync(path.dirname(copyAbs), { recursive: true })
    atomicWriteBytes(copyAbs, outBytes)
  }
  return { relPath: copyRel, name: copyName }
}

/**
 * Creates a valid, minimal Office document (`Untitled.xlsx` or `Untitled.docx`,
 * auto-numbered on collision) inside `folderRelPath` (or the project root when empty).
 * Validates project containment, blocks `.pi`/`.piframe`, and routes writes through
 * `files.writeBytes` when provided so encrypted file layers work transparently.
 */
export async function createOfficeFileInFolder(
  projectPath: string,
  folderRelPath: string,
  format: 'xlsx' | 'docx',
  files?: ExtensionBackendFilesApi
): Promise<{ relPath: string; name: string }> {
  const normalizedFolder = normalizeRelPath(folderRelPath, { allowEmpty: true })
  if (normalizedFolder.length > 0 && isInsideReservedDir(normalizedFolder)) {
    throw new ProjectPathError(
      'EACCES',
      `Cannot create Office documents inside reserved directory: ${normalizedFolder}`
    )
  }
  if (normalizedFolder.length > 0) {
    const folderAbs = resolveProjectPath(projectPath, normalizedFolder, {
      mustExist: !files
    })
    if (existsSync(folderAbs) && !statSync(folderAbs).isDirectory()) {
      throw new ProjectPathError('EINVAL', `Not a folder: ${normalizedFolder}`)
    }
  }

  const fileName = uniqueSiblingName(projectPath, normalizedFolder, 'Untitled', format, files)
  const relPath = normalizedFolder.length > 0 ? `${normalizedFolder}/${fileName}` : fileName
  const bytes = format === 'xlsx' ? await createEmptyXlsxBuffer() : await createEmptyDocxBuffer()

  if (files) {
    resolveProjectPath(projectPath, relPath)
    files.writeBytes(relPath, new Uint8Array(bytes), null)
  } else {
    const destAbs = resolveProjectPath(projectPath, relPath)
    mkdirSync(path.dirname(destAbs), { recursive: true })
    atomicWriteBytes(destAbs, bytes)
  }
  return { relPath, name: fileName }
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
