/**
 * Legacy `.doc` conversion & fallback extraction:
 * 1) macOS `/usr/bin/textutil` via `execFile` (explicit argv, no shell)
 * 2) Cross-platform LibreOffice (`soffice`/`libreoffice`) with isolated temp UserInstallation profile
 * 3) Zero-dependency CFBF/OLE text extractor (read-only fallback)
 */

import { execFile } from 'node:child_process'
import {
  accessSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { OfficeFormatWarning } from '../../../shared/types'
import { findCfbStream, isCfbBuffer, readCfb } from './xls/cfb'

const CONVERTER_TIMEOUT_MS = 30_000
const MAX_EXEC_BUFFER_BYTES = 16 * 1024 * 1024

export type LegacyDocConverterBackend = 'textutil' | 'libreoffice' | 'fallback'

export interface LegacyDocConverterInfo {
  backend: LegacyDocConverterBackend
  commandPath?: string
}

export type ConvertDocToDocxResult =
  | {
      kind: 'docx'
      buffer: Buffer
      converter: 'textutil' | 'libreoffice'
      warnings: OfficeFormatWarning[]
    }
  | {
      kind: 'fallback-html'
      html: string
      readOnly: true
      readOnlyReason: string
      warnings: OfficeFormatWarning[]
    }

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = statSync(filePath)
    if (!stat.isFile()) {
      return false
    }
    if (process.platform === 'win32') {
      return true
    }
    accessSync(filePath, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

function findInPath(names: string[]): string | undefined {
  const pathEnv = process.env.PATH
  if (!pathEnv) {
    return undefined
  }
  const dirs = pathEnv.split(path.delimiter).filter((dir) => dir.length > 0)
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (isExecutableFile(candidate)) {
        return candidate
      }
    }
  }
  return undefined
}

function findLibreOfficeBinary(): string | undefined {
  const names =
    process.platform === 'win32'
      ? ['soffice.exe', 'libreoffice.exe']
      : ['soffice', 'libreoffice']

  const onPath = findInPath(names)
  if (onPath !== undefined) {
    return onPath
  }

  const standardPaths: string[] =
    process.platform === 'darwin'
      ? ['/Applications/LibreOffice.app/Contents/MacOS/soffice']
      : process.platform === 'win32'
        ? [
            'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
            'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe'
          ]
        : [
            '/usr/bin/soffice',
            '/usr/bin/libreoffice',
            '/usr/local/bin/soffice',
            '/usr/local/bin/libreoffice',
            '/snap/bin/libreoffice'
          ]

  for (const candidate of standardPaths) {
    if (isExecutableFile(candidate)) {
      return candidate
    }
  }
  return undefined
}

/** Detects the best available backend for converting legacy `.doc` files. */
export function detectLegacyDocConverter(): LegacyDocConverterInfo {
  if (process.platform === 'darwin' && isExecutableFile('/usr/bin/textutil')) {
    return {
      backend: 'textutil',
      commandPath: '/usr/bin/textutil'
    }
  }

  const libreOffice = findLibreOfficeBinary()
  if (libreOffice !== undefined) {
    return {
      backend: 'libreoffice',
      commandPath: libreOffice
    }
  }

  return { backend: 'fallback' }
}

function execFilePromise(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        timeout: CONVERTER_TIMEOUT_MS,
        maxBuffer: MAX_EXEC_BUFFER_BYTES,
        windowsHide: true
      },
      (err, _stdout, stderr) => {
        if (err !== null) {
          const detail = stderr.trim()
          reject(
            new Error(
              detail.length > 0
                ? `${path.basename(command)} failed: ${detail}`
                : `${path.basename(command)} failed: ${err.message}`
            )
          )
          return
        }
        resolve()
      }
    )
  })
}

function escapeHtmlText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function isPrintableCharCode(code: number): boolean {
  if (code === 0x09 || code === 0x0a || code === 0x0d) {
    return true
  }
  if (code >= 0x20 && code <= 0x7e) {
    return true
  }
  if (code >= 0xa0 && code <= 0x024f) {
    return true
  }
  if (code >= 0x0400 && code <= 0x04ff) {
    return true
  }
  if (code >= 0x2000 && code <= 0x206f) {
    return true
  }
  return false
}

function extractReadableChunksFromBytes(bytes: Uint8Array): string[] {
  const chunks: string[] = []

  // Scan UTF-16LE runs (Word 97-2003 stores Unicode text in UTF-16LE).
  let current = ''
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const code = bytes[i]! | (bytes[i + 1]! << 8)
    if (isPrintableCharCode(code)) {
      current += String.fromCharCode(code)
    } else {
      const cleaned = current.trim()
      if (cleaned.length >= 4 && /[A-Za-z0-9]/.test(cleaned)) {
        chunks.push(cleaned)
      }
      current = ''
    }
  }
  if (current.trim().length >= 4 && /[A-Za-z0-9]/.test(current)) {
    chunks.push(current.trim())
  }

  if (chunks.length > 0) {
    return chunks
  }

  // Fallback to single-byte ASCII/CP1252 printable runs.
  let ascii = ''
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]!
    if (b === 0x09 || b === 0x0a || b === 0x0d || (b >= 0x20 && b <= 0x7e)) {
      ascii += String.fromCharCode(b)
    } else {
      const cleaned = ascii.trim()
      if (cleaned.length >= 4 && /[A-Za-z0-9]/.test(cleaned)) {
        chunks.push(cleaned)
      }
      ascii = ''
    }
  }
  if (ascii.trim().length >= 4 && /[A-Za-z0-9]/.test(ascii)) {
    chunks.push(ascii.trim())
  }
  return chunks
}

function extractFallbackParagraphs(buf: Buffer): string[] {
  // Handle RTF files saved with a `.doc` extension.
  const headAscii = buf.subarray(0, 16).toString('latin1')
  if (headAscii.startsWith('{\\rtf')) {
    const raw = buf.toString('latin1')
    const stripped = raw
      .replace(/\\par[d]?/g, '\n')
      .replace(/\\[a-z]+-?\d*\s?/gi, '')
      .replace(/[{}]/g, '')
    return stripped
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  }

  // Handle OLE2/CFBF Word 97-2003 binary documents via our native MS-CFB reader.
  if (isCfbBuffer(buf)) {
    try {
      const container = readCfb(buf)
      const wordStream = findCfbStream(container, 'WordDocument')
      if (wordStream !== null) {
        // Skip the 512-byte FIB header where metadata lives before document text.
        const bodyStart = Math.min(wordStream.length, 512)
        const extracted = extractReadableChunksFromBytes(wordStream.subarray(bodyStart))
        if (extracted.length > 0) {
          return extracted
            .join('\n')
            .split(/\r\n|\r|\n/)
            .map((line) => line.trim())
            .filter((line) => line.length > 0)
        }
      }
    } catch {
      // Fall through to raw byte scan below.
    }
  }

  const chunks = extractReadableChunksFromBytes(buf)
  return chunks
    .join('\n')
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

function buildFallbackHtmlFromDocBytes(buf: Buffer): string {
  const paragraphs = extractFallbackParagraphs(buf)
  if (paragraphs.length === 0) {
    return '<p></p>'
  }
  return paragraphs.map((line) => `<p>${escapeHtmlText(line)}</p>`).join('')
}

/**
 * Converts a legacy `.doc` file on disk into an in-memory `.docx` buffer using
 * macOS `textutil` or LibreOffice, or falls back to a zero-dependency read-only
 * CFBF/OLE text extraction when no converter binary is available.
 */
export async function convertDocToDocxBuffer(absPath: string): Promise<ConvertDocToDocxResult> {
  const detector = detectLegacyDocConverter()

  if (detector.backend === 'textutil' && detector.commandPath !== undefined) {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-doc-'))
    try {
      const outPath = path.join(tmpDir, 'converted.docx')
      await execFilePromise(detector.commandPath, ['-convert', 'docx', '-output', outPath, absPath])
      const buffer = readFileSync(outPath)
      return {
        kind: 'docx',
        buffer,
        converter: 'textutil',
        warnings: [
          {
            code: 'legacy-doc',
            message:
              'Legacy .doc file converted via macOS textutil. Convert to .docx for best formatting fidelity.'
          }
        ]
      }
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err)
      const rawBuf = readFileSync(absPath)
      return {
        kind: 'fallback-html',
        html: buildFallbackHtmlFromDocBytes(rawBuf),
        readOnly: true,
        readOnlyReason: `Could not convert legacy .doc file (${reason}). Showing read-only extracted text.`,
        warnings: [
          {
            code: 'legacy-doc-fallback',
            message:
              'Legacy .doc conversion failed; displaying read-only text extracted from the binary file.'
          }
        ]
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  if (detector.backend === 'libreoffice' && detector.commandPath !== undefined) {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-doc-'))
    try {
      const profileDir = path.join(tmpDir, 'lo-profile')
      const outDir = path.join(tmpDir, 'out')
      mkdirSync(profileDir, { recursive: true })
      mkdirSync(outDir, { recursive: true })
      const inputCopy = path.join(tmpDir, 'input.doc')
      copyFileSync(absPath, inputCopy)

      const profileUrl = pathToFileURL(profileDir).href
      await execFilePromise(detector.commandPath, [
        `-env:UserInstallation=${profileUrl}`,
        '--headless',
        '--norestore',
        '--nolockcheck',
        '--convert-to',
        'docx',
        '--outdir',
        outDir,
        inputCopy
      ])

      const outPath = path.join(outDir, 'input.docx')
      if (!existsSync(outPath)) {
        throw new Error('LibreOffice did not produce a converted .docx file.')
      }
      const buffer = readFileSync(outPath)
      return {
        kind: 'docx',
        buffer,
        converter: 'libreoffice',
        warnings: [
          {
            code: 'legacy-doc',
            message:
              'Legacy .doc file converted via LibreOffice. Convert to .docx for best formatting fidelity.'
          }
        ]
      }
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err)
      const rawBuf = readFileSync(absPath)
      return {
        kind: 'fallback-html',
        html: buildFallbackHtmlFromDocBytes(rawBuf),
        readOnly: true,
        readOnlyReason: `Could not convert legacy .doc file (${reason}). Showing read-only extracted text.`,
        warnings: [
          {
            code: 'legacy-doc-fallback',
            message:
              'Legacy .doc conversion failed; displaying read-only text extracted from the binary file.'
          }
        ]
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  const rawBuf = readFileSync(absPath)
  return {
    kind: 'fallback-html',
    html: buildFallbackHtmlFromDocBytes(rawBuf),
    readOnly: true,
    readOnlyReason:
      'No .doc converter found. Install LibreOffice (or open on macOS with textutil) to edit legacy .doc files.',
    warnings: [
      {
        code: 'legacy-doc-fallback',
        message:
          'Legacy .doc opened in read-only fallback mode because neither textutil nor LibreOffice is available.'
      }
    ]
  }
}

/**
 * Converts an in-memory `.docx` buffer to a legacy `.doc` buffer using
 * macOS `textutil` or LibreOffice. Throws if no converter backend is installed.
 */
export async function convertDocxBufferToDocBuffer(docxBytes: Buffer): Promise<Buffer> {
  const detector = detectLegacyDocConverter()
  if (detector.backend === 'fallback' || detector.commandPath === undefined) {
    throw new Error(
      'Cannot write legacy .doc file: neither macOS textutil nor LibreOffice is available. Convert to .docx instead.'
    )
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'piframe-doc-write-'))
  try {
    const inputPath = path.join(tmpDir, 'input.docx')
    writeFileSync(inputPath, docxBytes)

    if (detector.backend === 'textutil') {
      const outPath = path.join(tmpDir, 'output.doc')
      await execFilePromise(detector.commandPath, [
        '-convert',
        'doc',
        '-output',
        outPath,
        inputPath
      ])
      return readFileSync(outPath)
    }

    const profileDir = path.join(tmpDir, 'lo-profile')
    const outDir = path.join(tmpDir, 'out')
    mkdirSync(profileDir, { recursive: true })
    mkdirSync(outDir, { recursive: true })
    const profileUrl = pathToFileURL(profileDir).href

    await execFilePromise(detector.commandPath, [
      `-env:UserInstallation=${profileUrl}`,
      '--headless',
      '--norestore',
      '--nolockcheck',
      '--convert-to',
      'doc',
      '--outdir',
      outDir,
      inputPath
    ])

    const outPath = path.join(outDir, 'input.doc')
    if (!existsSync(outPath)) {
      throw new Error('LibreOffice did not produce a converted .doc file.')
    }
    return readFileSync(outPath)
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
}
