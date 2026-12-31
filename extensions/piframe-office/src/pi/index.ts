/**
 * Standard Pi extension entry for `piframe-office`.
 *
 * Registers zero-dependency Office agent tools (`excel_read`, `excel_edit`,
 * `excel_open_sheet`, `word_read`, `word_edit`) plus the `/office` slash command.
 * Works identically inside PiFrame and standalone `pi` CLI.
 */

import {
  createExcelEditTool,
  createExcelOpenSheetTool,
  createExcelReadTool
} from './excel-tools'
import type { PiExtensionAPI } from './tool-utils'
import { createWordEditTool, createWordReadTool } from './word-tools'

const SUPPORTED_SUMMARY =
  'piframe-office: Word (.docx, .doc) & Excel (.xlsx, .xls) viewers/editors and Pi tools (excel_read, excel_edit, excel_open_sheet, word_read, word_edit) with native OOXML/BIFF8 I/O, formula evaluation, AutoFilter, and SHA-256 conflict protection.'

export {
  createExcelEditTool,
  createExcelOpenSheetTool,
  createExcelReadTool
} from './excel-tools'
export { createWordEditTool, createWordReadTool } from './word-tools'

export default function piframeOfficeExtension(pi: PiExtensionAPI): void {
  if (typeof pi?.registerTool === 'function') {
    pi.registerTool(createExcelReadTool())
    pi.registerTool(createExcelEditTool())
    pi.registerTool(createExcelOpenSheetTool())
    pi.registerTool(createWordReadTool())
    pi.registerTool(createWordEditTool())
  }

  if (typeof pi?.registerCommand === 'function') {
    pi.registerCommand('office', {
      description: 'Show supported Word & Excel formats and Pi tools provided by piframe-office',
      handler: (_args, ctx) => {
        ctx.ui?.notify?.(SUPPORTED_SUMMARY, 'info')
      }
    })
  }
}
