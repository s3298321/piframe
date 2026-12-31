/**
 * Standard Pi extension entry for `piframe-office`.
 *
 * Registers `excel_read`, `excel_edit`, `word_read`, `word_edit`, and `/office`.
 * Packaged builds point `"pi": { "extensions": ["./dist/piframe/pi-extension.mjs"] }`
 * at the pre-bundled zero-dependency ESM output of `src/pi/index.ts`.
 */

export {
  createExcelEditTool,
  createExcelOpenSheetTool,
  createExcelReadTool,
  createWordEditTool,
  createWordReadTool,
  default
} from './src/pi/index'
