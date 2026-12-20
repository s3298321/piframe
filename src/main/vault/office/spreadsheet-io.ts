/**
 * Spreadsheet IO for `.xlsx` (native OOXML ZIP+XML with in-place patching) and `.xls`
 * (native MS-CFB/BIFF8). Converts both formats to/from the shared `SpreadsheetWorkbookData`
 * representation with zero third-party Office dependencies.
 */

import type { OfficeFormatWarning, SpreadsheetWorkbookData } from '../../../shared/types'
import {
  createEmptyBiff8WorkbookBuffer,
  readBiff8Workbook,
  writeBiff8Workbook
} from './xls/index'
import {
  colIndexToLetter,
  createEmptyXlsxWorkbookBuffer,
  formatA1,
  letterToColIndex,
  parseA1,
  readXlsxWorkbook,
  writeXlsxWorkbook
} from './xlsx/index'

export interface SpreadsheetReadResult {
  workbook: SpreadsheetWorkbookData
  warnings: OfficeFormatWarning[]
}

export { colIndexToLetter, formatA1, letterToColIndex, parseA1 }

/** Parses an `.xlsx` buffer natively into `SpreadsheetWorkbookData` and warnings. */
export async function readXlsxBuffer(buf: Buffer): Promise<SpreadsheetReadResult> {
  return readXlsxWorkbook(buf)
}

/**
 * Writes `SpreadsheetWorkbookData` to an `.xlsx` buffer.
 * When `existingBytes` is provided, loads and patches the existing archive in place
 * so untouched ZIP entries, sheets, unmodeled styles, and workbook metadata are preserved.
 */
export async function writeXlsxBuffer(
  workbook: SpreadsheetWorkbookData,
  existingBytes?: Buffer
): Promise<Buffer> {
  return writeXlsxWorkbook(workbook, existingBytes)
}

/** Parses a legacy `.xls` (BIFF8) buffer via our native MS-CFB/BIFF8 reader. */
export function readXlsBuffer(buf: Buffer): SpreadsheetReadResult {
  return readBiff8Workbook(buf)
}

/** Writes `SpreadsheetWorkbookData` to a legacy `.xls` (BIFF8) buffer via our native MS-CFB/BIFF8 writer. */
export function writeXlsBuffer(workbook: SpreadsheetWorkbookData): Buffer {
  return writeBiff8Workbook(workbook)
}

/** Creates a valid, minimal empty `.xlsx` buffer containing a single blank sheet (`Sheet1`). */
export async function createEmptyXlsxBuffer(): Promise<Buffer> {
  return createEmptyXlsxWorkbookBuffer()
}

/** Creates a valid, minimal empty `.xls` (BIFF8) buffer containing a single blank sheet (`Sheet1`). */
export function createEmptyXlsBuffer(): Buffer {
  return createEmptyBiff8WorkbookBuffer()
}
