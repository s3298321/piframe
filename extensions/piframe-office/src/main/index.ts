/**
 * `piframe.main` backend entry for `piframe-office`.
 *
 * Registers RPC methods for Word (`.docx`, `.doc`) and Excel (`.xlsx`, `.xls`) I/O,
 * format conversion, copy saving, plain-text extraction, and PDF export.
 *
 * Security: Every `relPath` / `targetRelPath` is strictly validated against `ctx.projectPath`
 * via `normalizeRelPath` + `resolveProjectPath` (`realpathSync` inside-root & symlink-escape
 * checks), and all writes enforce SHA-256 optimistic conflict protection.
 */

import { statSync } from 'node:fs'
import path from 'node:path'
import {
  clearSpreadsheetDirtyIfVersionMatches,
  getLiveSpreadsheetView,
  getSpreadsheetDirtyInfo,
  resolveSpreadsheetSaveRequest,
  setLiveSpreadsheetView,
  setSpreadsheetDirty,
  trackSpreadsheetWrite
} from '../shared/spreadsheet-view-state'
import type {
  DocumentWritePayload,
  FileTreeContextAction,
  OfficeExportPdfResult,
  OfficeSaveCopyPayload,
  PiframeMainContext,
  SpreadsheetWorkbookData
} from '../shared/types'
import { getFileExtension } from './project/files'
import {
  buildPrintableDocumentHtml,
  convertOfficeToModern,
  createOfficeFileInFolder,
  defaultPdfExportPath,
  extractOfficePlainText,
  readOfficeFile,
  renderPrintableHtmlToPdfBuffer,
  saveOfficeCopy,
  writeOfficeDocument,
  writeOfficeSpreadsheet,
  writePdfAtomic
} from './project/office/index'
import {
  buildPrintableSpreadsheetHtml,
  loadElectronModule
} from './project/office/pdf-export'
import {
  isInsideReservedDir,
  normalizeRelPath,
  resolveProjectPath,
  ProjectPathError
} from './project/paths'

const FILE_LAYER_LOCKED_MARKER = 'PIFRAME_FILE_LAYER_LOCKED:'

const FOLDER_CREATE_CONTEXT_ACTIONS: FileTreeContextAction[] = [
  { id: 'new-excel', label: 'New Excel document here', icon: 'table' },
  { id: 'new-word', label: 'New Word document here', icon: 'fileText' }
]

const ROOT_CREATE_CONTEXT_ACTIONS: FileTreeContextAction[] = [
  { id: 'new-excel', label: 'New Excel document', icon: 'table' },
  { id: 'new-word', label: 'New Word document', icon: 'fileText' }
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireParamsObject(params: unknown, method: string): Record<string, unknown> {
  if (!isRecord(params)) {
    throw new ProjectPathError('EINVAL', `${method}: params must be an object.`)
  }
  return params
}

function requireStringParam(obj: Record<string, unknown>, key: string, method: string): string {
  const value = obj[key]
  if (typeof value !== 'string') {
    throw new ProjectPathError('EINVAL', `${method}: '${key}' must be a string.`)
  }
  return value
}

function parseExpectedHash(obj: Record<string, unknown>, method: string): string | null {
  const raw = obj.expectedHash
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string') {
    throw new ProjectPathError('EINVAL', `${method}: 'expectedHash' must be a string or null.`)
  }
  return raw
}

function requireProjectPath(ctx: PiframeMainContext): string {
  const projectPath = ctx.projectPath
  if (typeof projectPath !== 'string' || projectPath.trim().length === 0) {
    throw new ProjectPathError('ENOENT', 'No project is currently open.')
  }
  return projectPath
}

function validateDocumentWritePayload(raw: unknown, method: string): DocumentWritePayload {
  if (!isRecord(raw) || typeof raw.html !== 'string') {
    throw new ProjectPathError('EINVAL', `${method}: payload must contain an 'html' string.`)
  }
  const out: DocumentWritePayload = { html: raw.html }
  if (raw.pageMargins !== undefined) {
    if (!isRecord(raw.pageMargins)) {
      throw new ProjectPathError('EINVAL', `${method}: invalid pageMargins object.`)
    }
    const { top, right, bottom, left } = raw.pageMargins
    if (
      typeof top === 'number' &&
      typeof right === 'number' &&
      typeof bottom === 'number' &&
      typeof left === 'number'
    ) {
      out.pageMargins = { top, right, bottom, left }
    }
  }
  return out
}

function validateWorkbookPayload(raw: unknown, method: string): SpreadsheetWorkbookData {
  if (!isRecord(raw) || !Array.isArray(raw.sheets)) {
    throw new ProjectPathError('EINVAL', `${method}: workbook must contain a 'sheets' array.`)
  }
  return raw as unknown as SpreadsheetWorkbookData
}

function validateSaveCopyPayload(raw: unknown, method: string): OfficeSaveCopyPayload {
  if (!isRecord(raw)) {
    throw new ProjectPathError('EINVAL', `${method}: payload must be an object.`)
  }
  if (raw.kind === 'document') {
    return {
      kind: 'document',
      payload: validateDocumentWritePayload(raw.payload, method)
    }
  }
  if (raw.kind === 'spreadsheet') {
    return {
      kind: 'spreadsheet',
      workbook: validateWorkbookPayload(raw.workbook, method)
    }
  }
  throw new ProjectPathError('EINVAL', `${method}: payload.kind must be 'document' or 'spreadsheet'.`)
}

async function resolvePdfExportTarget(
  projectPath: string,
  normalizedSourceRelPath: string,
  targetRelPath: unknown
): Promise<string | null> {
  if (targetRelPath !== undefined && targetRelPath !== null) {
    if (typeof targetRelPath !== 'string') {
      throw new ProjectPathError('EINVAL', `'targetRelPath' must be a string.`)
    }
    const normalizedTarget = normalizeRelPath(targetRelPath)
    return resolveProjectPath(projectPath, normalizedTarget)
  }

  const electronMod = await loadElectronModule()
  const dialogApi = electronMod?.dialog
  if (dialogApi && typeof dialogApi.showSaveDialog === 'function') {
    const defaultPath = defaultPdfExportPath(projectPath, normalizedSourceRelPath)
    const saveOptions = {
      title: 'Export as PDF',
      defaultPath,
      filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
      properties: ['createDirectory', 'showOverwriteConfirmation']
    }
    const focused = electronMod?.BrowserWindow?.getFocusedWindow?.()
    const result = focused
      ? await dialogApi.showSaveDialog(focused, saveOptions)
      : await dialogApi.showSaveDialog(saveOptions)
    if (result.canceled || !result.filePath) {
      return null
    }
    return result.filePath
  }

  // Fallback when dialog API is unavailable (e.g. headless tests): validate inside project root
  const baseName = path.posix.basename(normalizedSourceRelPath)
  const parsed = path.posix.parse(baseName)
  const stem = parsed.name.trim().length > 0 ? parsed.name.trim() : 'document'
  return resolveProjectPath(projectPath, `${stem}.pdf`)
}

export function activate(ctx: PiframeMainContext): () => void {
  ctx.registerRpc('office.readFile', async (params) => {
    const projectPath = requireProjectPath(ctx)
    const obj = requireParamsObject(params, 'office.readFile')
    const relPath = requireStringParam(obj, 'relPath', 'office.readFile')
    return await readOfficeFile(projectPath, relPath, ctx.files)
  })

  ctx.registerRpc('office.readDocument', async (params) => {
    const projectPath = requireProjectPath(ctx)
    const obj = requireParamsObject(params, 'office.readDocument')
    const relPath = requireStringParam(obj, 'relPath', 'office.readDocument')
    const normalized = normalizeRelPath(relPath)
    const ext = getFileExtension(path.posix.basename(normalized))
    if (ext !== 'docx' && ext !== 'doc') {
      throw new ProjectPathError('EINVAL', `Not a Word document extension (.docx/.doc): ${normalized}`)
    }
    return await readOfficeFile(projectPath, normalized, ctx.files)
  })

  ctx.registerRpc('office.writeDocument', async (params) => {
    const projectPath = requireProjectPath(ctx)
    const obj = requireParamsObject(params, 'office.writeDocument')
    const relPath = requireStringParam(obj, 'relPath', 'office.writeDocument')
    const payload = validateDocumentWritePayload(obj.payload, 'office.writeDocument')
    const expectedHash = parseExpectedHash(obj, 'office.writeDocument')
    return await writeOfficeDocument(projectPath, relPath, payload, expectedHash, ctx.files)
  })

  ctx.registerRpc('office.readSpreadsheet', async (params) => {
    const projectPath = requireProjectPath(ctx)
    const obj = requireParamsObject(params, 'office.readSpreadsheet')
    const relPath = requireStringParam(obj, 'relPath', 'office.readSpreadsheet')
    const normalized = normalizeRelPath(relPath)
    const ext = getFileExtension(path.posix.basename(normalized))
    if (ext !== 'xlsx' && ext !== 'xls') {
      throw new ProjectPathError(
        'EINVAL',
        `Not a spreadsheet extension (.xlsx/.xls): ${normalized}`
      )
    }
    return await readOfficeFile(projectPath, normalized, ctx.files)
  })

  ctx.registerRpc('office.writeSpreadsheet', async (params) => {
    const projectPath = requireProjectPath(ctx)
    const obj = requireParamsObject(params, 'office.writeSpreadsheet')
    const relPath = requireStringParam(obj, 'relPath', 'office.writeSpreadsheet')
    const normalized = normalizeRelPath(relPath)
    const workbook = validateWorkbookPayload(obj.workbook, 'office.writeSpreadsheet')
    const expectedHash = parseExpectedHash(obj, 'office.writeSpreadsheet')
    const unmountMountId = typeof obj.unmountMountId === 'string' ? obj.unmountMountId : undefined
    return await trackSpreadsheetWrite(projectPath, normalized, async () => {
      const preWriteVersion = getSpreadsheetDirtyInfo(projectPath, normalized).version
      try {
        const result = await writeOfficeSpreadsheet(
          projectPath,
          normalized,
          workbook,
          expectedHash,
          ctx.files
        )
        if (result.status === 'ok') {
          if (unmountMountId) {
            setSpreadsheetDirty(projectPath, normalized, false, {
              mountId: unmountMountId,
              unmounted: true
            })
          } else {
            clearSpreadsheetDirtyIfVersionMatches(projectPath, normalized, preWriteVersion)
          }
        } else if (unmountMountId) {
          setSpreadsheetDirty(projectPath, normalized, true, {
            mountId: unmountMountId,
            unmounted: true,
            error: 'Spreadsheet changed on disk before unsaved edits could be flushed on close.'
          })
        }
        return result
      } catch (cause: unknown) {
        if (unmountMountId) {
          setSpreadsheetDirty(projectPath, normalized, true, {
            mountId: unmountMountId,
            unmounted: true,
            error: cause instanceof Error ? cause.message : String(cause)
          })
        }
        throw cause
      }
    })
  })

  ctx.registerRpc('office.convertToModern', async (params) => {
    const projectPath = requireProjectPath(ctx)
    const obj = requireParamsObject(params, 'office.convertToModern')
    const relPath = requireStringParam(obj, 'relPath', 'office.convertToModern')
    return await convertOfficeToModern(projectPath, relPath, ctx.files)
  })

  ctx.registerRpc('office.saveCopy', async (params) => {
    const projectPath = requireProjectPath(ctx)
    const obj = requireParamsObject(params, 'office.saveCopy')
    const relPath = requireStringParam(obj, 'relPath', 'office.saveCopy')
    const payload = validateSaveCopyPayload(obj.payload, 'office.saveCopy')
    return await saveOfficeCopy(projectPath, relPath, payload, ctx.files)
  })

  ctx.registerRpc('office.extractText', async (params) => {
    const projectPath = requireProjectPath(ctx)
    const obj = requireParamsObject(params, 'office.extractText')
    const relPath = requireStringParam(obj, 'relPath', 'office.extractText')
    const normalized = normalizeRelPath(relPath)
    const absPath = resolveProjectPath(projectPath, normalized, { mustExist: true })
    if (!statSync(absPath).isFile()) {
      throw new ProjectPathError('EINVAL', `Not a file: ${normalized}`)
    }
    return { text: await extractOfficePlainText(absPath) }
  })

  ctx.registerRpc('office.exportDocumentPdf', async (params): Promise<OfficeExportPdfResult> => {
    const projectPath = requireProjectPath(ctx)
    const obj = requireParamsObject(params, 'office.exportDocumentPdf')
    const relPath = requireStringParam(obj, 'relPath', 'office.exportDocumentPdf')
    const normalized = normalizeRelPath(relPath)
    if (ctx.files) {
      ctx.files.stat(normalized)
    } else {
      const absPath = resolveProjectPath(projectPath, normalized, { mustExist: true })
      if (!statSync(absPath).isFile()) {
        throw new ProjectPathError('EINVAL', `Not a file: ${normalized}`)
      }
    }
    const ext = getFileExtension(path.posix.basename(normalized))
    if (ext !== 'doc' && ext !== 'docx') {
      throw new ProjectPathError(
        'EINVAL',
        `PDF export is only supported for .doc and .docx files: ${normalized}`
      )
    }

    const targetPath = await resolvePdfExportTarget(projectPath, normalized, obj.targetRelPath)
    if (!targetPath) {
      return { status: 'canceled' }
    }

    let docPayload: DocumentWritePayload
    if (obj.payload !== undefined) {
      docPayload = validateDocumentWritePayload(obj.payload, 'office.exportDocumentPdf')
    } else {
      const loaded = await readOfficeFile(projectPath, normalized, ctx.files)
      if (loaded.kind !== 'document') {
        throw new ProjectPathError('EINVAL', `Not a Word document: ${normalized}`)
      }
      docPayload = { html: loaded.html, pageMargins: loaded.pageMargins }
    }

    const title = path.posix.parse(path.posix.basename(normalized)).name
    const printableHtml = buildPrintableDocumentHtml(docPayload, title)
    const pdfBytes = await renderPrintableHtmlToPdfBuffer(printableHtml, docPayload.pageMargins)
    const writtenPath = writePdfAtomic(targetPath, pdfBytes)
    return { status: 'ok', filePath: writtenPath }
  })

  ctx.registerRpc('office.exportSpreadsheetPdf', async (params): Promise<OfficeExportPdfResult> => {
    const projectPath = requireProjectPath(ctx)
    const obj = requireParamsObject(params, 'office.exportSpreadsheetPdf')
    const relPath = requireStringParam(obj, 'relPath', 'office.exportSpreadsheetPdf')
    const normalized = normalizeRelPath(relPath)
    if (ctx.files) {
      ctx.files.stat(normalized)
    } else {
      const absPath = resolveProjectPath(projectPath, normalized, { mustExist: true })
      if (!statSync(absPath).isFile()) {
        throw new ProjectPathError('EINVAL', `Not a file: ${normalized}`)
      }
    }
    const ext = getFileExtension(path.posix.basename(normalized))
    if (ext !== 'xls' && ext !== 'xlsx') {
      throw new ProjectPathError(
        'EINVAL',
        `Spreadsheet PDF export is only supported for .xls and .xlsx files: ${normalized}`
      )
    }

    const targetPath = await resolvePdfExportTarget(projectPath, normalized, obj.targetRelPath)
    if (!targetPath) {
      return { status: 'canceled' }
    }

    let workbook: SpreadsheetWorkbookData
    if (obj.workbook !== undefined) {
      workbook = validateWorkbookPayload(obj.workbook, 'office.exportSpreadsheetPdf')
    } else {
      const loaded = await readOfficeFile(projectPath, normalized, ctx.files)
      if (loaded.kind !== 'spreadsheet') {
        throw new ProjectPathError('EINVAL', `Not a spreadsheet: ${normalized}`)
      }
      workbook = loaded.workbook
    }

    const title = path.posix.parse(path.posix.basename(normalized)).name
    const printableHtml = buildPrintableSpreadsheetHtml(workbook, title)
    const pdfBytes = await renderPrintableHtmlToPdfBuffer(printableHtml, undefined, {
      landscape: true
    })
    const writtenPath = writePdfAtomic(targetPath, pdfBytes)
    return { status: 'ok', filePath: writtenPath }
  })

  ctx.registerRpc('office.setSpreadsheetView', (params) => {
    const projectPath = requireProjectPath(ctx)
    const obj = requireParamsObject(params, 'office.setSpreadsheetView')
    const relPath = requireStringParam(obj, 'relPath', 'office.setSpreadsheetView')
    const normalized = normalizeRelPath(relPath)
    const sheetIndex =
      typeof obj.sheetIndex === 'number' && Number.isInteger(obj.sheetIndex) && obj.sheetIndex >= 0
        ? obj.sheetIndex
        : 0
    const sheetName = requireStringParam(obj, 'sheetName', 'office.setSpreadsheetView')
    const source = obj.source === 'agent' ? 'agent' : 'user'
    return setLiveSpreadsheetView(projectPath, normalized, { sheetIndex, sheetName, source })
  })

  ctx.registerRpc('office.getSpreadsheetView', (params) => {
    const projectPath = requireProjectPath(ctx)
    const obj = requireParamsObject(params, 'office.getSpreadsheetView')
    const relPath = requireStringParam(obj, 'relPath', 'office.getSpreadsheetView')
    const normalized = normalizeRelPath(relPath)
    return getLiveSpreadsheetView(projectPath, normalized)
  })

  ctx.registerRpc('office.setSpreadsheetDirty', (params) => {
    const projectPath = requireProjectPath(ctx)
    const obj = requireParamsObject(params, 'office.setSpreadsheetDirty')
    const relPath = requireStringParam(obj, 'relPath', 'office.setSpreadsheetDirty')
    const normalized = normalizeRelPath(relPath)
    const dirty = Boolean(obj.dirty)
    const mountId = typeof obj.mountId === 'string' && obj.mountId.length > 0 ? obj.mountId : undefined
    const seq = typeof obj.seq === 'number' ? obj.seq : undefined
    const claimMount = Boolean(obj.claimMount)
    const unmounted = Boolean(obj.unmounted)
    const error = typeof obj.error === 'string' && obj.error.trim().length > 0 ? obj.error : undefined
    const legacyRevision = typeof obj.revision === 'number' ? obj.revision : undefined

    const recordedRevision =
      mountId || claimMount || unmounted
        ? setSpreadsheetDirty(projectPath, normalized, dirty, {
            mountId,
            seq,
            claimMount,
            unmounted,
            error
          })
        : setSpreadsheetDirty(projectPath, normalized, dirty, legacyRevision)
    return { relPath: normalized, dirty, revision: recordedRevision }
  })

  ctx.registerRpc('office.reportSpreadsheetSaveResult', (params) => {
    const projectPath = requireProjectPath(ctx)
    const obj = requireParamsObject(params, 'office.reportSpreadsheetSaveResult')
    const relPath = requireStringParam(obj, 'relPath', 'office.reportSpreadsheetSaveResult')
    const normalized = normalizeRelPath(relPath)
    const requestId = requireStringParam(obj, 'requestId', 'office.reportSpreadsheetSaveResult')
    const ok = Boolean(obj.ok)
    const error = typeof obj.error === 'string' && obj.error.trim().length > 0 ? obj.error : undefined
    const mountId = typeof obj.mountId === 'string' && obj.mountId.length > 0 ? obj.mountId : undefined
    const seq = typeof obj.seq === 'number' ? obj.seq : undefined
    const resolved = resolveSpreadsheetSaveRequest(
      requestId,
      ok ? { ok: true } : { ok: false, error },
      { projectPath, relPath: normalized }
    )
    if (resolved && ok) {
      if (mountId) {
        setSpreadsheetDirty(projectPath, normalized, false, { mountId, seq })
      } else {
        const rev =
          typeof obj.revision === 'number'
            ? obj.revision
            : getSpreadsheetDirtyInfo(projectPath, normalized).version
        setSpreadsheetDirty(projectPath, normalized, false, rev)
      }
    }
    return { relPath: normalized, requestId, resolved }
  })

  const unregisterContextActions = ctx.registerFileTreeContextActions?.({
    getContextActions: (_projectPath, node) => {
      if (node.kind !== 'folder') return []
      try {
        const normalized = normalizeRelPath(node.path, { allowEmpty: true })
        if (!normalized || isInsideReservedDir(normalized)) {
          return []
        }
      } catch {
        return []
      }
      return FOLDER_CREATE_CONTEXT_ACTIONS
    },
    getRootContextActions: () => ROOT_CREATE_CONTEXT_ACTIONS,
    runContextAction: async (projectPath, actionId, logicalRelPath) => {
      const format =
        actionId === 'new-excel' ? 'xlsx' : actionId === 'new-word' ? 'docx' : null
      if (!format) {
        return { status: 'error', message: `Unknown Office context action: ${actionId}` }
      }
      try {
        const created = await createOfficeFileInFolder(
          projectPath,
          logicalRelPath,
          format,
          ctx.files
        )
        return {
          status: 'ok',
          openPath: created.relPath,
          renamePath: created.relPath
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        if (message.includes(FILE_LAYER_LOCKED_MARKER)) {
          return {
            status: 'needs_auth',
            mode: 'unlock',
            reason: message
          }
        }
        return { status: 'error', message }
      }
    }
  })

  return () => {
    unregisterContextActions?.()
    // RPC handlers are cleaned up by PiframeExtensionManager on reload/dispose.
  }
}

export default activate
