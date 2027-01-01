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
  projectPath: string
}

interface SpreadsheetDirtyRecord {
  dirty: boolean
  mountId: string | null
  seq: number
  version: number
  unmountedError?: string
  updatedAt: number
}

export interface SpreadsheetDirtyOptions {
  mountId?: string
  seq?: number
  claimMount?: boolean
  unmounted?: boolean
  error?: string
}

export interface SpreadsheetDirtyInfo {
  dirty: boolean
  hasActiveEditor: boolean
  version: number
  unmountedError?: string
}

interface SpreadsheetSaveWaiter {
  projectPath: string
  relPath: string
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

function canonicalizeProjectPath(projectPath: string): string {
  const resolved = path.resolve(projectPath)
  try {
    return existsSync(resolved) ? realpathSync(resolved) : resolved
  } catch {
    return resolved
  }
}

function normalizePosixRelPath(relPath: string): string {
  return relPath.replaceAll('\\', '/').replace(/^\/+/, '').replace(/\/+$/, '')
}

function viewKey(projectPath: string, relPath: string): string {
  return `${canonicalizeProjectPath(projectPath)}::${normalizePosixRelPath(relPath)}`
}

export function setLiveSpreadsheetView(
  projectPath: string,
  relPath: string,
  input: {
    sheetIndex: number
    sheetName: string
    source: 'user' | 'agent'
  }
): LiveSpreadsheetViewRecord {
  const canonicalProject = canonicalizeProjectPath(projectPath)
  const normalizedRel = normalizePosixRelPath(relPath)
  const key = `${canonicalProject}::${normalizedRel}`
  const store = getViewStore()

  const record: LiveSpreadsheetViewRecord = {
    projectPath: canonicalProject,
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
  projectPath: string,
  relPath: string
): LiveSpreadsheetViewRecord | null {
  if (!projectPath || !relPath) return null
  const store = getViewStore()
  return store.views.get(viewKey(projectPath, relPath)) ?? null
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

export function getSpreadsheetDirtyInfo(
  projectPath: string,
  relPath: string
): SpreadsheetDirtyInfo {
  if (!projectPath || !relPath) {
    return { dirty: false, hasActiveEditor: false, version: 0 }
  }
  const rec = getViewStore().dirtyStates.get(viewKey(projectPath, relPath))
  if (!rec) {
    return { dirty: false, hasActiveEditor: false, version: 0 }
  }
  return {
    dirty: rec.dirty,
    hasActiveEditor: rec.mountId !== null,
    version: rec.version,
    unmountedError: rec.unmountedError
  }
}

export function getSpreadsheetDirtyRevision(projectPath: string, relPath: string): number {
  if (!projectPath || !relPath) return 0
  return getViewStore().dirtyStates.get(viewKey(projectPath, relPath))?.version ?? 0
}

export function setSpreadsheetDirty(
  projectPath: string,
  relPath: string,
  dirty: boolean,
  revisionOrOpts?: number | SpreadsheetDirtyOptions
): number {
  if (!projectPath || !relPath) return 0
  const store = getViewStore()
  const key = viewKey(projectPath, relPath)
  const existing = store.dirtyStates.get(key)

  // Support legacy numeric revision (backward compat for simple callers/tests) or mount-scoped options
  if (typeof revisionOrOpts === 'number' || revisionOrOpts === undefined) {
    const rev =
      typeof revisionOrOpts === 'number' && Number.isFinite(revisionOrOpts)
        ? Math.max(0, Math.floor(revisionOrOpts))
        : (existing?.version ?? 0) + 1
    if (existing && rev < existing.version) {
      return existing.version
    }
    store.dirtyStates.set(key, {
      dirty,
      mountId: existing?.mountId ?? 'legacy',
      seq: rev,
      version: rev,
      unmountedError: dirty ? existing?.unmountedError : undefined,
      updatedAt: Date.now()
    })
    return rev
  }

  const opts = revisionOrOpts
  const nextSeq =
    typeof opts.seq === 'number' && Number.isFinite(opts.seq)
      ? Math.max(0, Math.floor(opts.seq))
      : (existing?.seq ?? 0) + 1

  if (opts.mountId) {
    if (opts.claimMount) {
      // A newly mounted editor claims ownership of this file, resetting per-mount seq cleanly
      // while bumping Main's monotonic version so any in-flight prior write cannot clobber it.
      const nextVersion = (existing?.version ?? 0) + 1
      store.dirtyStates.set(key, {
        dirty,
        mountId: opts.mountId,
        seq: nextSeq,
        version: nextVersion,
        unmountedError: undefined,
        updatedAt: Date.now()
      })
      return nextVersion
    }

    // If another mount currently owns this file, ignore stale RPCs from older mounts.
    if (existing && existing.mountId !== null && existing.mountId !== opts.mountId) {
      return existing.version
    }

    // Ignore out-of-order lower seq from the same mount.
    if (existing && existing.mountId === opts.mountId && nextSeq < existing.seq) {
      return existing.version
    }

    const nextVersion = (existing?.version ?? 0) + 1
    if (opts.unmounted) {
      store.dirtyStates.set(key, {
        dirty,
        mountId: null,
        seq: nextSeq,
        version: nextVersion,
        unmountedError: dirty
          ? opts.error || 'Spreadsheet had unsaved changes that could not be saved when closing the editor.'
          : undefined,
        updatedAt: Date.now()
      })
      return nextVersion
    }

    store.dirtyStates.set(key, {
      dirty,
      mountId: opts.mountId,
      seq: nextSeq,
      version: nextVersion,
      unmountedError: undefined,
      updatedAt: Date.now()
    })
    return nextVersion
  }

  const nextVersion = (existing?.version ?? 0) + 1
  store.dirtyStates.set(key, {
    dirty,
    mountId: opts.unmounted ? null : (existing?.mountId ?? null),
    seq: nextSeq,
    version: nextVersion,
    unmountedError: opts.unmounted && dirty ? opts.error : undefined,
    updatedAt: Date.now()
  })

  if (store.dirtyStates.size > MAX_TRACKED_VIEWS) {
    const oldest = [...store.dirtyStates.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)
    for (let i = 0; i < oldest.length - MAX_TRACKED_VIEWS; i++) {
      store.dirtyStates.delete(oldest[i]![0])
    }
  }
  return nextVersion
}

export function clearSpreadsheetDirtyIfVersionMatches(
  projectPath: string,
  relPath: string,
  expectedVersion: number
): boolean {
  if (!projectPath || !relPath) return false
  const store = getViewStore()
  const key = viewKey(projectPath, relPath)
  const existing = store.dirtyStates.get(key)
  if (!existing) return true
  if (existing.version !== expectedVersion) return false
  store.dirtyStates.set(key, {
    ...existing,
    dirty: false,
    version: existing.version + 1,
    unmountedError: undefined,
    updatedAt: Date.now()
  })
  return true
}

export function isSpreadsheetDirty(projectPath: string, relPath: string): boolean {
  if (!projectPath || !relPath) return false
  return getViewStore().dirtyStates.get(viewKey(projectPath, relPath))?.dirty === true
}

export function trackSpreadsheetWrite<T>(
  projectPath: string,
  relPath: string,
  writeFn: () => Promise<T>
): Promise<T> {
  if (!projectPath || !relPath) return writeFn()
  const store = getViewStore()
  const key = viewKey(projectPath, relPath)
  const prev = store.inFlightWrites.get(key)
  const settled = (prev ? prev.catch(() => undefined).then(() => writeFn()) : Promise.resolve().then(() => writeFn())).then(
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
  projectPath: string,
  relPath: string
): Promise<void> {
  if (!projectPath || !relPath) return
  const store = getViewStore()
  const key = viewKey(projectPath, relPath)
  while (true) {
    const active = store.inFlightWrites.get(key)
    if (!active) return
    await active.catch(() => undefined)
    if (store.inFlightWrites.get(key) === active) return
  }
}

export function requestSpreadsheetSave(
  projectPath: string,
  relPath: string,
  emit: (event: string, payload: SpreadsheetSaveRequestPayload) => void,
  timeoutMs = 5000
): Promise<{ ok: boolean; error?: string }> {
  const store = getViewStore()
  const canonicalProject = canonicalizeProjectPath(projectPath)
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

    store.saveWaiters.set(requestId, {
      projectPath: canonicalProject,
      relPath: normalizedRel,
      resolve,
      timer
    })
    try {
      emit(SPREADSHEET_REQUEST_SAVE_EVENT, {
        projectPath: canonicalProject,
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
  result: { ok: boolean; error?: string },
  scope?: { projectPath?: string; relPath?: string }
): boolean {
  if (!requestId) return false
  const store = getViewStore()
  const waiter = store.saveWaiters.get(requestId)
  if (!waiter) return false
  if (scope?.projectPath && canonicalizeProjectPath(scope.projectPath) !== waiter.projectPath) {
    return false
  }
  if (scope?.relPath && normalizePosixRelPath(scope.relPath) !== waiter.relPath) {
    return false
  }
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
