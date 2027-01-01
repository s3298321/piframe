/**
 * Public barrel for the clean-room MS-CFB and BIFF8 (`.xls`) engine.
 */

import { type Biff8ReadResult, readBiff8Workbook } from './biff8-reader'
import { writeBiff8Workbook } from './biff8-writer'
import {
  type CfbContainer,
  type CfbEntry,
  type CfbWriteStream,
  findCfbStream,
  hasCfbEntry,
  isCfbBuffer,
  readCfb,
  writeCfb
} from './cfb'

export type { Biff8ReadResult, CfbContainer, CfbEntry, CfbWriteStream }

export {
  findCfbStream,
  hasCfbEntry,
  isCfbBuffer,
  readBiff8Workbook,
  readCfb,
  writeBiff8Workbook,
  writeCfb
}

/** Creates a minimal valid empty BIFF8 `.xls` workbook buffer containing a single blank `Sheet1`. */
export function createEmptyBiff8WorkbookBuffer(): Buffer {
  return writeBiff8Workbook({
    activeSheetIndex: 0,
    sheets: [
      {
        name: 'Sheet1',
        cells: {},
        merges: [],
        colWidths: {},
        rowHeights: {},
        rowCount: 1,
        colCount: 1
      }
    ]
  })
}
