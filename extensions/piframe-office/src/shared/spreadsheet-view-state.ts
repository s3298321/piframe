/**
 * Shared in-memory Electron Main store tracking the live active sheet of open
 * spreadsheets across `piframe-office`'s `main.mjs` RPC backend and `pi-extension.mjs`
 * Pi tools (two separate ESM bundles inside the same Electron Main process).
 *
 * Zero disk writes — gracefully returns `null` when running in standalone `pi` CLI.
 */

import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import {
  SPREADSHEET_SELECT_SHEET_EVENT,
  type LiveSpreadsheetViewInfo,
  type SpreadsheetWorkbookData
} from './types'

export { SPREADSHEET_SELECT_SHEET_EVENT }
export type { LiveSpreadsheetViewInfo }

export interface LiveSpreadsheetViewRecord extends LiveSpreadsheetViewInfo {
  vaultPath: string
}

interface OfficeGlobalViewStore {
  views: Map<string, LiveSpreadsheetViewRecord>
}

const VIEW_STORE_SYMBOL = Symbol.for('piframe-office.spreadsheetViewState.v1')
const MAX_TRACKED_VIEWS = 250

function getViewStore(): OfficeGlobalViewStore {
  const g = globalThis as Record<symbol, unknown>
  let store = g[VIEW_STORE_SYMBOL] as OfficeGlobalViewStore | undefined
  if (!store || !(store.views instanceof Map)) {
    store = { views: new Map<string, LiveSpreadsheetViewRecord>() }
    g[VIEW_STORE_SYMBOL] = store
  }
  return store
}

function canonicalizeVaultPath(vaultPath: string): string {
  const resolved = path.resolve(vaultPath)
  try {
    return existsSync(resolved) ? realpathSync(resolved) : resolved
  } catch {
    return resolved
  }
}

function normalizePosixRelPath(relPath: string): string {
  return relPath.replaceAll('\\', '/').replace(/^\/+/, '').replace(/\/+$/, '')
}

function viewKey(vaultPath: string, relPath: string): string {
  return `${canonicalizeVaultPath(vaultPath)}::${normalizePosixRelPath(relPath)}`
}

export function setLiveSpreadsheetView(
  vaultPath: string,
  relPath: string,
  input: {
    sheetIndex: number
    sheetName: string
    source: 'user' | 'agent'
  }
): LiveSpreadsheetViewRecord {
  const canonicalVault = canonicalizeVaultPath(vaultPath)
  const normalizedRel = normalizePosixRelPath(relPath)
  const key = `${canonicalVault}::${normalizedRel}`
  const store = getViewStore()

  const record: LiveSpreadsheetViewRecord = {
    vaultPath: canonicalVault,
    relPath: normalizedRel,
    sheetIndex: Math.max(0, Math.floor(input.sheetIndex)),
    sheetName: input.sheetName,
    source: input.source,
    updatedAt: Date.now()
  }

  store.views.set(key, record)
  if (store.views.size > MAX_TRACKED_VIEWS) {
    const oldest = [...store.views.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)
    for (let i = 0; i < oldest.length - MAX_TRACKED_VIEWS; i++) {
      store.views.delete(oldest[i]![0])
    }
  }
  return record
}

export function getLiveSpreadsheetView(
  vaultPath: string,
  relPath: string
): LiveSpreadsheetViewRecord | null {
  if (!vaultPath || !relPath) return null
  const store = getViewStore()
  return store.views.get(viewKey(vaultPath, relPath)) ?? null
}

/**
 * Resolves a live view record against a workbook's sheets (matching exact name,
 * then case-insensitive name, then sheetIndex if in bounds).
 */
export function resolveLiveSheetIndex(
  wb: SpreadsheetWorkbookData,
  liveView: LiveSpreadsheetViewInfo | null
): number | null {
  if (!liveView || wb.sheets.length === 0) return null
  const exact = wb.sheets.findIndex((s) => s.name === liveView.sheetName)
  if (exact >= 0) return exact
  const lower = liveView.sheetName.toLowerCase()
  const ci = wb.sheets.findIndex((s) => s.name.toLowerCase() === lower)
  if (ci >= 0) return ci
  if (
    Number.isInteger(liveView.sheetIndex) &&
    liveView.sheetIndex >= 0 &&
    liveView.sheetIndex < wb.sheets.length
  ) {
    return liveView.sheetIndex
  }
  return null
}

export function clearLiveSpreadsheetViewForTests(): void {
  getViewStore().views.clear()
}
