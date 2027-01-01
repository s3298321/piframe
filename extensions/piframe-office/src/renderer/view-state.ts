/**
 * Lightweight renderer-side persistence helpers for `piframe-office` view state:
 * - Word `textLayout` local cache (instant render before async `ctx.settings` resolves,
 *   plus fallback when `ctx.settings` is unavailable).
 * - Spreadsheet active sheet per `(projectPath, filePath)` so navigating away and back
 *   restores the last-viewed sheet tab without dirtying the workbook file on disk.
 */

import type { SpreadsheetWorkbookData, TextLayout } from '@shared/types'

export interface PersistedSpreadsheetSheetState {
  sheetName: string
  sheetIndex: number
}

const MAX_TRACKED_SHEETS = 200
const SHEET_INDEX_KEY_PREFIX = 'piframe-office:sheets:'
const WORD_LAYOUT_KEY_PREFIX = 'piframe-office:word-layout:'

function getStorage(): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function normalizeTextLayout(raw: unknown): TextLayout | null {
  if (raw === 'wide' || raw === 'thin') return raw
  return null
}

function wordLayoutStorageKey(projectPath: string | undefined): string {
  return `${WORD_LAYOUT_KEY_PREFIX}${projectPath ?? ''}`
}

export function loadCachedWordTextLayout(projectPath: string | undefined): TextLayout | null {
  const storage = getStorage()
  if (!storage) return null
  try {
    return normalizeTextLayout(storage.getItem(wordLayoutStorageKey(projectPath)))
  } catch {
    return null
  }
}

export function saveCachedWordTextLayout(
  projectPath: string | undefined,
  layout: TextLayout
): void {
  const storage = getStorage()
  if (!storage) return
  try {
    storage.setItem(wordLayoutStorageKey(projectPath), layout)
  } catch {
    // Non-fatal under storage quota or sandbox restrictions.
  }
}

function sheetsStorageKey(projectPath: string | undefined): string {
  return `${SHEET_INDEX_KEY_PREFIX}${projectPath ?? ''}`
}

interface StoredSheetMap {
  [filePath: string]: {
    sheetName: string
    sheetIndex: number
    updatedAt: number
  }
}

function readSheetMap(projectPath: string | undefined): StoredSheetMap {
  const storage = getStorage()
  if (!storage) return {}
  try {
    const raw = storage.getItem(sheetsStorageKey(projectPath))
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as StoredSheetMap
  } catch {
    return {}
  }
}

function writeSheetMap(projectPath: string | undefined, map: StoredSheetMap): void {
  const storage = getStorage()
  if (!storage) return
  try {
    const entries = Object.entries(map)
    if (entries.length > MAX_TRACKED_SHEETS) {
      entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0))
      const trimmed: StoredSheetMap = {}
      for (const [k, v] of entries.slice(0, MAX_TRACKED_SHEETS)) {
        trimmed[k] = v
      }
      storage.setItem(sheetsStorageKey(projectPath), JSON.stringify(trimmed))
      return
    }
    storage.setItem(sheetsStorageKey(projectPath), JSON.stringify(map))
  } catch {
    // Non-fatal under storage quota or sandbox restrictions.
  }
}

export function loadSpreadsheetSheetState(
  projectPath: string | undefined,
  filePath: string
): PersistedSpreadsheetSheetState | null {
  if (!filePath) return null
  const entry = readSheetMap(projectPath)[filePath]
  if (
    !entry ||
    typeof entry !== 'object' ||
    typeof entry.sheetName !== 'string' ||
    typeof entry.sheetIndex !== 'number' ||
    !Number.isInteger(entry.sheetIndex) ||
    entry.sheetIndex < 0
  ) {
    return null
  }
  return {
    sheetName: entry.sheetName,
    sheetIndex: entry.sheetIndex
  }
}

export function saveSpreadsheetSheetState(
  projectPath: string | undefined,
  filePath: string,
  state: PersistedSpreadsheetSheetState
): void {
  if (!filePath) return
  const map = readSheetMap(projectPath)
  map[filePath] = {
    sheetName: state.sheetName,
    sheetIndex: state.sheetIndex,
    updatedAt: Date.now()
  }
  writeSheetMap(projectPath, map)
}

/**
 * Resolves the initial sheet index for a workbook by checking persisted view state first
 * (matching by sheet name, then by index if valid), falling back to the workbook's
 * own `activeSheetIndex` from disk.
 */
export function resolveSpreadsheetSheetIndex(
  projectPath: string | undefined,
  filePath: string,
  workbook: SpreadsheetWorkbookData
): number {
  const count = workbook.sheets.length
  if (count === 0) return 0

  const saved = loadSpreadsheetSheetState(projectPath, filePath)
  if (saved) {
    const byName = workbook.sheets.findIndex((sheet) => sheet.name === saved.sheetName)
    if (byName >= 0) return byName
    if (saved.sheetIndex >= 0 && saved.sheetIndex < count) return saved.sheetIndex
  }

  const fromDisk = workbook.activeSheetIndex ?? 0
  return Math.min(Math.max(0, fromDisk), count - 1)
}
