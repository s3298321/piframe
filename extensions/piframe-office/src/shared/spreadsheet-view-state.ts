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
  SPREADSHEET_REQUEST_SAVE_EVENT,
  SPREADSHEET_SELECT_SHEET_EVENT,
  type LiveSpreadsheetViewInfo,
  type SpreadsheetSaveRequestPayload,
  type SpreadsheetWorkbookData
} from './types'

export { SPREADSHEET_REQUEST_SAVE_EVENT, SPREADSHEET_SELECT_SHEET_EVENT }
export type { LiveSpreadsheetViewInfo, SpreadsheetSaveRequestPayload }

export interface LiveSpreadsheetViewRecord extends LiveSpreadsheetViewInfo {
  vaultPath: string
}

interface SpreadsheetDirtyRecord {
  dirty: boolean
  revision: number
  updatedAt: number
}

interface SpreadsheetSaveWaiter {
  resolve: (result: { ok: boolean; error?: string }) => void
  timer: ReturnType<typeof setTimeout>
}

interface OfficeGlobalViewStore {
  views: Map<string, LiveSpreadsheetViewRecord>
  dirtyStates?: Map<string, SpreadsheetDirtyRecord>
  inFlightWrites?: Map<string, Promise<unknown>>
  saveWaiters?: Map<string, SpreadsheetSaveWaiter>
  saveSeq?: number
}

const VIEW_STORE_SYMBOL = Symbol.for('piframe-office.spreadsheetViewState.v1')
const MAX_TRACKED_VIEWS = 250

function getViewStore(): Required<OfficeGlobalViewStore> {
  const g = globalThis as Record<symbol, unknown>
  let store = g[VIEW_STORE_SYMBOL] as OfficeGlobalViewStore | undefined
  if (!store || !(store.views instanceof Map)) {
    store = { views: new Map<string, LiveSpreadsheetViewRecord>() }
    g[VIEW_STORE_SYMBOL] = store
  }
  if (!(store.dirtyStates instanceof Map)) {
    store.dirtyStates = new Map<string, SpreadsheetDirtyRecord>()
  }
  if (!(store.inFlightWrites instanceof Map)) {
    store.inFlightWrites = new Map<string, Promise<unknown>>()
  }
  if (!(store.saveWaiters instanceof Map)) {
    store.saveWaiters = new Map<string, SpreadsheetSaveWaiter>()
  }
  if (typeof store.saveSeq !== 'number') {
    store.saveSeq = 0
  }
  return store as Required<OfficeGlobalViewStore>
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

export function getSpreadsheetDirtyRevision(vaultPath: string, relPath: string): number {
  if (!vaultPath || !relPath) return 0
  return getViewStore().dirtyStates.get(viewKey(vaultPath, relPath))?.revision ?? 0
}

export function setSpreadsheetDirty(
  vaultPath: string,
  relPath: string,
  dirty: boolean,
  revision?: number
): number {
  if (!vaultPath || !relPath) return 0
  const store = getViewStore()
  const key = viewKey(vaultPath, relPath)
  const existing = store.dirtyStates.get(key)
  const nextRevision =
    typeof revision === 'number' && Number.isFinite(revision)
      ? Math.max(0, Math.floor(revision))
      : (existing?.revision ?? 0) + 1

  if (existing && nextRevision < existing.revision) {
    return existing.revision
  }

  store.dirtyStates.set(key, {
    dirty,
    revision: nextRevision,
    updatedAt: Date.now()
  })
  if (store.dirtyStates.size > MAX_TRACKED_VIEWS) {
    const oldest = [...store.dirtyStates.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)
    for (let i = 0; i < oldest.length - MAX_TRACKED_VIEWS; i++) {
      store.dirtyStates.delete(oldest[i]![0])
    }
  }
  return nextRevision
}

export function isSpreadsheetDirty(vaultPath: string, relPath: string): boolean {
  if (!vaultPath || !relPath) return false
  return getViewStore().dirtyStates.get(viewKey(vaultPath, relPath))?.dirty === true
}

export function trackSpreadsheetWrite<T>(
  vaultPath: string,
  relPath: string,
  writePromise: Promise<T>
): Promise<T> {
  if (!vaultPath || !relPath) return writePromise
  const store = getViewStore()
  const key = viewKey(vaultPath, relPath)
  const prev = store.inFlightWrites.get(key)
  const settled = (prev ? prev.catch(() => undefined).then(() => writePromise) : writePromise).then(
    (value) => value,
    (err) => {
      throw err
    }
  )
  const sentinel = settled.catch(() => undefined)
  store.inFlightWrites.set(key, sentinel)
  void sentinel.finally(() => {
    if (store.inFlightWrites.get(key) === sentinel) {
      store.inFlightWrites.delete(key)
    }
  })
  return settled
}

export async function waitForInFlightSpreadsheetWrite(
  vaultPath: string,
  relPath: string
): Promise<void> {
  if (!vaultPath || !relPath) return
  const store = getViewStore()
  const key = viewKey(vaultPath, relPath)
  while (true) {
    const active = store.inFlightWrites.get(key)
    if (!active) return
    await active.catch(() => undefined)
    if (store.inFlightWrites.get(key) === active) return
  }
}

export function requestSpreadsheetSave(
  vaultPath: string,
  relPath: string,
  emit: (event: string, payload: SpreadsheetSaveRequestPayload) => void,
  timeoutMs = 5000
): Promise<{ ok: boolean; error?: string }> {
  const store = getViewStore()
  const canonicalVault = canonicalizeVaultPath(vaultPath)
  const normalizedRel = normalizePosixRelPath(relPath)
  store.saveSeq += 1
  const requestId = `save-${Date.now()}-${store.saveSeq}`

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const waiter = store.saveWaiters.get(requestId)
      if (!waiter) return
      store.saveWaiters.delete(requestId)
      resolve({
        ok: false,
        error: `Timed out after ${timeoutMs}ms waiting for spreadsheet editor to save.`
      })
    }, Math.max(10, timeoutMs))

    store.saveWaiters.set(requestId, { resolve, timer })
    try {
      emit(SPREADSHEET_REQUEST_SAVE_EVENT, {
        vaultPath: canonicalVault,
        relPath: normalizedRel,
        requestId
      })
    } catch (cause: unknown) {
      const waiter = store.saveWaiters.get(requestId)
      if (waiter) {
        clearTimeout(waiter.timer)
        store.saveWaiters.delete(requestId)
        resolve({
          ok: false,
          error: cause instanceof Error ? cause.message : String(cause)
        })
      }
    }
  })
}

export function resolveSpreadsheetSaveRequest(
  requestId: string,
  result: { ok: boolean; error?: string }
): boolean {
  if (!requestId) return false
  const store = getViewStore()
  const waiter = store.saveWaiters.get(requestId)
  if (!waiter) return false
  clearTimeout(waiter.timer)
  store.saveWaiters.delete(requestId)
  waiter.resolve(result)
  return true
}

export function clearLiveSpreadsheetViewForTests(): void {
  const store = getViewStore()
  store.views.clear()
  store.dirtyStates.clear()
  store.inFlightWrites.clear()
  for (const waiter of store.saveWaiters.values()) {
    clearTimeout(waiter.timer)
  }
  store.saveWaiters.clear()
  store.saveSeq = 0
}
