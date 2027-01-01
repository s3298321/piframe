import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX
} from 'react'
import { clampReadingScale } from '@piframe/ui/core'
import {
  AskAboutPill,
  Banner,
  Button,
  LoadingState,
  StateCard
} from '@piframe/ui/react'
import {
  SPREADSHEET_REQUEST_SAVE_EVENT,
  type BinaryWarningResult,
  type ChatQuote,
  type DocumentFileContentResult,
  type DocumentPageMargins,
  type FileHandlerContext,
  type FileHandlerHeaderMenuItem,
  type OfficeExportPdfResult,
  type OfficeSiblingFileResult,
  type OfficeWriteResult,
  type SpreadsheetFileContentResult,
  type SpreadsheetSaveRequestPayload,
  type SpreadsheetWorkbookData,
  type TextLayout,
  type ThemeState
} from '@shared/types'
import {
  loadCachedWordTextLayout,
  normalizeTextLayout,
  saveCachedWordTextLayout
} from '../view-state'

export interface FloatingAskOffer {
  quote: ChatQuote
  x: number
  y: number
  onAttach?: () => void
}

export type OfficeEditorMode = 'word' | 'spreadsheet'
type SaveStatus = 'Saved' | 'Unsaved' | 'Saving…' | 'Not saved' | ''

type OfficeLoadedFile =
  | DocumentFileContentResult
  | SpreadsheetFileContentResult
  | BinaryWarningResult

type OfficeDraft =
  | {
      kind: 'document'
      format: 'docx' | 'doc'
      path: string
      html: string
      savedHtml: string
      pageMargins?: DocumentPageMargins
      hash: string
      readOnly: boolean
    }
  | {
      kind: 'spreadsheet'
      format: 'xlsx' | 'xls'
      path: string
      workbook: SpreadsheetWorkbookData
      savedWorkbook: SpreadsheetWorkbookData
      hash: string
    }

interface ConflictState {
  diskHash: string
  diskMtimeMs: number
  latestFile?: DocumentFileContentResult | SpreadsheetFileContentResult
}

export interface OfficeShellRenderArgs {
  file: DocumentFileContentResult | SpreadsheetFileContentResult
  reloadVersion: number
  textLayout: TextLayout
  onDocumentChange: (html: string) => void
  onSpreadsheetChange: (workbook: SpreadsheetWorkbookData) => void
  onSpreadsheetBaseline: (workbook: SpreadsheetWorkbookData) => void
  onSaveNow: () => void
  onOffer: (offer: FloatingAskOffer | null) => void
  onAskAbout: (quote: ChatQuote) => void
  onConvertToModern: () => void
  onSaveAsCopy: () => void
  onError: (message: string) => void
}

export interface OfficeFileShellProps {
  mode: OfficeEditorMode
  ctx: FileHandlerContext
  flushRef?: { current: (() => Promise<void>) | null }
  renderEditor: (args: OfficeShellRenderArgs) => JSX.Element
}

function getBasename(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  return idx >= 0 ? relPath.slice(idx + 1) : relPath
}

function normalizePosixRelPath(relPath: string): string {
  return relPath.replaceAll('\\', '/').replace(/^\/+/, '').replace(/\/+$/, '')
}

function normalizeProjectPathForMatch(projectPath: string): string {
  return projectPath
    .replaceAll('\\', '/')
    .replace(/\/+$/, '')
    .replace(/^\/private(?=\/(?:var|tmp|etc)(?:\/|$))/, '')
}

let mountInstanceSeq = 0
function nextMountId(): string {
  mountInstanceSeq += 1
  return `office-mount-${Date.now()}-${mountInstanceSeq}`
}

interface FlushOutcome {
  ok: boolean
  conflict?: boolean
  error?: string
}

function isMacPlatform(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent)
  )
}

function getExtBadge(relPath: string): string {
  const base = getBasename(relPath)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot + 1).toUpperCase()
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function isDraftDirty(draft: OfficeDraft): boolean {
  if (draft.kind === 'document') {
    return !draft.readOnly && draft.html !== draft.savedHtml
  }
  return draft.workbook !== draft.savedWorkbook
}

function createDraftFromFile(loaded: OfficeLoadedFile): OfficeDraft | null {
  if (loaded.kind === 'document') {
    return {
      kind: 'document',
      format: loaded.format,
      path: loaded.path,
      html: loaded.html,
      savedHtml: loaded.html,
      pageMargins: loaded.pageMargins,
      hash: loaded.hash,
      readOnly: loaded.readOnly
    }
  }
  if (loaded.kind === 'spreadsheet') {
    return {
      kind: 'spreadsheet',
      format: loaded.format,
      path: loaded.path,
      workbook: loaded.workbook,
      savedWorkbook: loaded.workbook,
      hash: loaded.hash
    }
  }
  return null
}

/**
 * Shared lifecycle & UI shell for both Word (`.docx`/`.doc`) and Excel (`.xlsx`/`.xls`)
 * file handlers. Handles RPC loading, debounced autosave, `Cmd/Ctrl+S`, flush-on-unmount,
 * SHA-256 conflict detection/resolution, self-write hash filtering on `onExternalChange`,
 * Bond/Panda theme sync, textScale sync, PDF export, legacy conversion, and chat quoting.
 */
export function OfficeFileShell({
  mode,
  ctx,
  flushRef,
  renderEditor
}: OfficeFileShellProps): JSX.Element {
  const filePath = ctx.filePath
  const fileName = getBasename(filePath)
  const formatBadge = getExtBadge(filePath)
  const readRpcMethod = mode === 'word' ? 'office.readDocument' : 'office.readSpreadsheet'

  const [file, setFile] = useState<OfficeLoadedFile | null>(null)
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState<SaveStatus>('')
  const [error, setError] = useState('')
  const [infoNotice, setInfoNotice] = useState('')
  const [conflict, setConflict] = useState<ConflictState | null>(null)
  const [reloadVersion, setReloadVersion] = useState(0)
  const [exportingPdf, setExportingPdf] = useState(false)
  const [textLayout, setTextLayout] = useState<TextLayout>(
    () => loadCachedWordTextLayout(ctx.projectPath) ?? 'thin'
  )
  const [theme, setTheme] = useState<ThemeState>(ctx.theme)
  const [textScale, setTextScale] = useState<number>(() => clampReadingScale(ctx.textScale ?? 1))
  const [offer, setOffer] = useState<FloatingAskOffer | null>(null)

  const pageRef = useRef<HTMLDivElement | null>(null)
  const disposedRef = useRef(false)
  const draftRef = useRef<OfficeDraft | null>(null)
  const conflictRef = useRef(false)
  const mountIdRef = useRef<string>(nextMountId())
  const dirtySeqRef = useRef(0)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const savingPromiseRef = useRef<Promise<FlushOutcome> | null>(null)
  const inFlightSnapshotWorkbookRef = useRef<SpreadsheetWorkbookData | null>(null)
  const recentWrittenHashesRef = useRef<Set<string>>(new Set())

  const reportSpreadsheetDirty = useCallback(
    (
      dirty: boolean,
      options?: { claimMount?: boolean; unmounted?: boolean; error?: string }
    ): void => {
      if (mode !== 'spreadsheet') return
      dirtySeqRef.current += 1
      const seq = dirtySeqRef.current
      void ctx.rpc
        .call('office.setSpreadsheetDirty', {
          relPath: filePath,
          dirty,
          mountId: mountIdRef.current,
          seq,
          ...(options?.claimMount ? { claimMount: true } : {}),
          ...(options?.unmounted ? { unmounted: true } : {}),
          ...(options?.error ? { error: options.error } : {})
        })
        .catch(() => undefined)
    },
    [ctx.rpc, filePath, mode]
  )

  const rememberWrittenHash = useCallback((hash: string) => {
    recentWrittenHashesRef.current.add(hash)
    if (recentWrittenHashesRef.current.size > 16) {
      const oldest = recentWrittenHashesRef.current.values().next().value
      if (oldest) recentWrittenHashesRef.current.delete(oldest)
    }
  }, [])

  const flush = useCallback(
    async (forceOverwrite = false): Promise<FlushOutcome> => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      if (savingPromiseRef.current) {
        const prevOutcome = await savingPromiseRef.current
        if (!prevOutcome.ok && !forceOverwrite) {
          return prevOutcome
        }
        const afterWait = draftRef.current
        if (!forceOverwrite && (!afterWait || !isDraftDirty(afterWait))) {
          return { ok: true }
        }
      }

      const activeDraft = draftRef.current
      if (!activeDraft) return { ok: true }
      if (activeDraft.kind === 'document' && activeDraft.readOnly) return { ok: true }
      if (conflictRef.current && !forceOverwrite) {
        return {
          ok: false,
          conflict: true,
          error: 'Spreadsheet has an unresolved external conflict. Please resolve it in the editor first.'
        }
      }
      if (!forceOverwrite && !isDraftDirty(activeDraft)) return { ok: true }

      const expectedHash = forceOverwrite ? null : activeDraft.hash

      const task = (async (): Promise<FlushOutcome> => {
        try {
          if (!disposedRef.current) setStatus('Saving…')

          if (activeDraft.kind === 'document') {
            const snapshotHtml = activeDraft.html
            const result = await ctx.rpc.call<OfficeWriteResult>('office.writeDocument', {
              relPath: activeDraft.path,
              payload: {
                html: snapshotHtml,
                pageMargins: activeDraft.pageMargins
              },
              expectedHash
            })
            if (result.status === 'conflict') {
              if (!disposedRef.current) {
                conflictRef.current = true
                setConflict({
                  diskHash: result.diskHash,
                  diskMtimeMs: result.diskMtimeMs
                })
                setStatus('Not saved')
                setError('This file changed on disk while you were editing it.')
              }
              return {
                ok: false,
                conflict: true,
                error: 'This file changed on disk while you were editing it.'
              }
            }
            rememberWrittenHash(result.hash)
            if (draftRef.current === activeDraft && activeDraft.kind === 'document') {
              activeDraft.savedHtml = snapshotHtml
              activeDraft.hash = result.hash
            }
            if (!disposedRef.current) {
              conflictRef.current = false
              setConflict(null)
              setError('')
              setStatus(
                draftRef.current?.kind === 'document' && draftRef.current.html === snapshotHtml
                  ? 'Saved'
                  : 'Saving…'
              )
            }
            return { ok: true }
          }

          const snapshotWorkbook = activeDraft.workbook
          inFlightSnapshotWorkbookRef.current = snapshotWorkbook
          const result = await ctx.rpc.call<OfficeWriteResult>('office.writeSpreadsheet', {
            relPath: activeDraft.path,
            workbook: snapshotWorkbook,
            expectedHash
          })
          if (result.status === 'conflict') {
            if (!disposedRef.current) {
              reportSpreadsheetDirty(true)
              conflictRef.current = true
              setConflict({
                diskHash: result.diskHash,
                diskMtimeMs: result.diskMtimeMs
              })
              setStatus('Not saved')
              setError('This file changed on disk while you were editing it.')
            }
            return {
              ok: false,
              conflict: true,
              error: 'This file changed on disk while you were editing it.'
            }
          }
          rememberWrittenHash(result.hash)
          if (draftRef.current === activeDraft && activeDraft.kind === 'spreadsheet') {
            activeDraft.savedWorkbook = snapshotWorkbook
            activeDraft.hash = result.hash
          }
          const stillDirty =
            draftRef.current?.kind === 'spreadsheet' &&
            draftRef.current.workbook !== snapshotWorkbook
          if (!disposedRef.current) {
            reportSpreadsheetDirty(stillDirty)
            conflictRef.current = false
            setConflict(null)
            setError('')
            setStatus(stillDirty ? 'Unsaved' : 'Saved')
          }
          return { ok: true }
        } catch (cause: unknown) {
          const message = cause instanceof Error ? cause.message : String(cause)
          if (activeDraft.kind === 'spreadsheet' && !disposedRef.current) {
            reportSpreadsheetDirty(true)
          }
          if (!disposedRef.current) {
            setStatus('Not saved')
            setError(message)
          }
          return { ok: false, error: message }
        } finally {
          inFlightSnapshotWorkbookRef.current = null
        }
      })()

      savingPromiseRef.current = task
      try {
        return await task
      } finally {
        if (savingPromiseRef.current === task) {
          savingPromiseRef.current = null
        }
      }
    },
    [ctx.rpc, rememberWrittenHash, reportSpreadsheetDirty]
  )

  useEffect(() => {
    if (flushRef) {
      flushRef.current = async () => {
        await flush(false)
      }
    }
    return () => {
      if (flushRef) {
        flushRef.current = null
      }
    }
  }, [flush, flushRef])

  const scheduleAutosave = useCallback(
    (delayMs: number) => {
      setStatus('Saving…')
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      saveTimerRef.current = setTimeout(() => {
        void flush()
      }, delayMs)
    },
    [flush]
  )

  // Initial file load
  useEffect(() => {
    disposedRef.current = false
    let cancelled = false

    setLoading(true)
    setError('')
    setInfoNotice('')
    setConflict(null)
    conflictRef.current = false

    void (async () => {
      try {
        const loaded = await ctx.rpc.call<OfficeLoadedFile>(readRpcMethod, { relPath: filePath })
        if (cancelled || disposedRef.current) return
        setFile(loaded)
        const nextDraft = createDraftFromFile(loaded)
        draftRef.current = nextDraft
        if (nextDraft) {
          setStatus(nextDraft.kind === 'document' && nextDraft.readOnly ? '' : 'Saved')
          if (nextDraft.kind === 'spreadsheet') {
            reportSpreadsheetDirty(false, { claimMount: true })
          }
        } else {
          setStatus('')
        }
        setReloadVersion((v) => v + 1)
      } catch (cause: unknown) {
        if (!cancelled && !disposedRef.current) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      } finally {
        if (!cancelled && !disposedRef.current) {
          setLoading(false)
        }
      }
    })()

    return () => {
      cancelled = true
      disposedRef.current = true
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      // Best-effort flush on unmount when dirty & not conflicted (skip if identical snapshot is already in flight).
      const finalDraft = draftRef.current
      if (finalDraft && !conflictRef.current && isDraftDirty(finalDraft)) {
        if (finalDraft.kind === 'document') {
          void ctx.rpc
            .call('office.writeDocument', {
              relPath: finalDraft.path,
              payload: { html: finalDraft.html, pageMargins: finalDraft.pageMargins },
              expectedHash: finalDraft.hash
            })
            .catch(() => undefined)
        } else if (finalDraft.workbook !== inFlightSnapshotWorkbookRef.current) {
          void ctx.rpc
            .call('office.writeSpreadsheet', {
              relPath: finalDraft.path,
              workbook: finalDraft.workbook,
              expectedHash: finalDraft.hash,
              unmountMountId: mountIdRef.current
            })
            .catch(() => undefined)
        }
      } else if (finalDraft?.kind === 'spreadsheet') {
        if (conflictRef.current) {
          reportSpreadsheetDirty(true, {
            unmounted: true,
            error: 'Spreadsheet was closed with an unresolved external conflict.'
          })
        } else {
          reportSpreadsheetDirty(false, { unmounted: true })
        }
      }
    }
  }, [ctx.rpc, filePath, readRpcMethod, reportSpreadsheetDirty])

  // Subscribe to host theme changes
  useEffect(() => {
    setTheme(ctx.theme)
    const off = ctx.onThemeChange?.((nextTheme) => {
      setTheme(nextTheme)
    })
    return () => {
      off?.()
    }
  }, [ctx])

  // Subscribe to host textScale changes
  useEffect(() => {
    setTextScale(clampReadingScale(ctx.textScale ?? 1))
    const off = ctx.onTextScaleChange?.((nextScale) => {
      setTextScale(clampReadingScale(nextScale))
    })
    return () => {
      off?.()
    }
  }, [ctx])

  // Load & subscribe to persisted Word textLayout from extension settings
  useEffect(() => {
    if (mode !== 'word' || !ctx.settings) return
    let active = true
    const loadLayout = async (): Promise<void> => {
      try {
        const raw = await ctx.settings!.getAll('effective')
        if (!active || disposedRef.current) return
        const resolved = normalizeTextLayout(raw.textLayout)
        if (resolved) {
          setTextLayout(resolved)
          saveCachedWordTextLayout(ctx.projectPath, resolved)
        }
      } catch {
        // Fall back to local cached layout if settings storage is unavailable.
      }
    }
    void loadLayout()
    const off = ctx.settings.onChange?.(() => {
      void loadLayout()
    })
    return () => {
      active = false
      off?.()
    }
  }, [ctx.settings, ctx.projectPath, mode])

  const handleToggleWideText = useCallback(() => {
    setTextLayout((prev) => {
      const next: TextLayout = prev === 'wide' ? 'thin' : 'wide'
      saveCachedWordTextLayout(ctx.projectPath, next)
      if (ctx.settings) {
        void ctx.settings.set('textLayout', next, 'project').catch(() => {
          void ctx.settings?.set('textLayout', next, 'user').catch(() => undefined)
        })
      }
      return next
    })
  }, [ctx.settings, ctx.projectPath])

  // Subscribe to external disk changes (ignores our own backend-written hashes)
  useEffect(() => {
    const off = ctx.onExternalChange?.(() => {
      void (async () => {
        if (savingPromiseRef.current) {
          await savingPromiseRef.current
        }
        if (disposedRef.current) return
        const latest = await ctx.rpc.call<OfficeLoadedFile>(readRpcMethod, { relPath: filePath })
        if (disposedRef.current) return
        const nextDraft = createDraftFromFile(latest)
        if (!nextDraft) {
          setFile(latest)
          return
        }
        const currentDraft = draftRef.current
        if (!currentDraft || currentDraft.kind !== nextDraft.kind) {
          draftRef.current = nextDraft
          setFile(latest)
          setReloadVersion((v) => v + 1)
          return
        }
        if (
          nextDraft.hash === currentDraft.hash ||
          recentWrittenHashesRef.current.has(nextDraft.hash)
        ) {
          return
        }
        if (!isDraftDirty(currentDraft)) {
          draftRef.current = nextDraft
          setFile(latest)
          setReloadVersion((v) => v + 1)
          setConflict(null)
          conflictRef.current = false
          setError('')
          setStatus(nextDraft.kind === 'document' && nextDraft.readOnly ? '' : 'Saved')
        } else if (latest.kind === 'document' || latest.kind === 'spreadsheet') {
          conflictRef.current = true
          setConflict({
            diskHash: latest.hash,
            diskMtimeMs: latest.mtimeMs,
            latestFile: latest
          })
          setError('This file changed on disk while you were editing it.')
        }
      })().catch(() => {
        // Ignore transient watcher read errors.
      })
    })
    return () => {
      off?.()
    }
  }, [ctx, filePath, readRpcMethod])

  // Auto-save dirty spreadsheets when switching to another workspace (ancestor becomes inert).
  useEffect(() => {
    if (mode !== 'spreadsheet') return
    const rootEl = pageRef.current
    if (!rootEl || typeof MutationObserver === 'undefined') return

    let wasInert = Boolean(rootEl.closest('[inert]'))
    const observer = new MutationObserver(() => {
      if (disposedRef.current) return
      const nowInert = Boolean(rootEl.closest('[inert]'))
      if (!wasInert && nowInert) {
        const active = draftRef.current
        if (active && isDraftDirty(active) && !conflictRef.current) {
          void flush()
        }
      }
      wasInert = nowInert
    })

    let parent = rootEl.parentElement
    while (parent) {
      observer.observe(parent, { attributes: true, attributeFilter: ['inert'] })
      parent = parent.parentElement
    }

    return () => {
      observer.disconnect()
    }
  }, [flush, mode])

  // Best-effort flush on window close/reload for dirty spreadsheets.
  useEffect(() => {
    if (mode !== 'spreadsheet') return
    const onBeforeUnload = (): void => {
      const active = draftRef.current
      if (active && isDraftDirty(active) && !conflictRef.current) {
        void flush()
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [flush, mode])

  // Respond to agent save requests (e.g. before excel_read / excel_edit runs).
  useEffect(() => {
    if (mode !== 'spreadsheet' || !ctx.rpc.onEvent) return
    const expectedRel = normalizePosixRelPath(filePath)
    const expectedProject = ctx.projectPath ? normalizeProjectPathForMatch(ctx.projectPath) : ''
    const off = ctx.rpc.onEvent((evt) => {
      if (evt.event !== SPREADSHEET_REQUEST_SAVE_EVENT) return
      const payload = evt.payload as SpreadsheetSaveRequestPayload | undefined
      if (!payload || typeof payload.requestId !== 'string' || typeof payload.relPath !== 'string') {
        return
      }
      if (normalizePosixRelPath(payload.relPath) !== expectedRel) return
      if (
        expectedProject &&
        typeof payload.projectPath === 'string' &&
        payload.projectPath.trim().length > 0 &&
        normalizeProjectPathForMatch(payload.projectPath) !== expectedProject
      ) {
        return
      }

      void (async () => {
        const report = async (ok: boolean, errorMsg?: string): Promise<void> => {
          try {
            await ctx.rpc.call('office.reportSpreadsheetSaveResult', {
              relPath: filePath,
              requestId: payload.requestId,
              ok,
              mountId: mountIdRef.current,
              seq: dirtySeqRef.current,
              ...(errorMsg ? { error: errorMsg } : {})
            })
          } catch {
            // Ignore RPC failures if host is shutting down.
          }
        }

        if (conflictRef.current) {
          await report(
            false,
            'Spreadsheet has an unresolved external conflict. Please resolve it in the editor first.'
          )
          return
        }

        let lastOutcome: FlushOutcome = { ok: true }
        for (let attempt = 0; attempt < 3; attempt++) {
          if (disposedRef.current) break
          const cur = draftRef.current
          if (!cur || !isDraftDirty(cur)) {
            if (savingPromiseRef.current) {
              lastOutcome = await savingPromiseRef.current
            }
            break
          }
          lastOutcome = await flush(false)
          if (!lastOutcome.ok) {
            await report(false, lastOutcome.error || 'Failed to save spreadsheet.')
            return
          }
        }

        if (conflictRef.current) {
          await report(
            false,
            'Spreadsheet has an unresolved external conflict. Please resolve it in the editor first.'
          )
          return
        }
        const finalDraft = draftRef.current
        if (!lastOutcome.ok) {
          await report(false, lastOutcome.error || 'Failed to save spreadsheet.')
          return
        }
        if (finalDraft && isDraftDirty(finalDraft)) {
          await report(false, 'Spreadsheet still has unsaved changes after save attempt.')
          return
        }
        await report(true)
      })()
    })
    return () => {
      off()
    }
  }, [ctx.rpc, ctx.projectPath, filePath, flush, mode])

  // Global Cmd/Ctrl+S shortcut
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (pageRef.current?.closest('[inert]')) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void flush()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [flush])

  const handleDocumentChange = useCallback(
    (nextHtml: string) => {
      const current = draftRef.current
      if (!current || current.kind !== 'document' || current.readOnly) return
      if (nextHtml === current.html) return
      current.html = nextHtml
      scheduleAutosave(current.format === 'doc' ? 1000 : 500)
    },
    [scheduleAutosave]
  )

  const handleSpreadsheetBaseline = useCallback((baseline: SpreadsheetWorkbookData) => {
    const current = draftRef.current
    if (!current || current.kind !== 'spreadsheet') return
    if (isDraftDirty(current)) return
    current.workbook = baseline
    current.savedWorkbook = baseline
  }, [])

  const handleSpreadsheetChange = useCallback(
    (nextWorkbook: SpreadsheetWorkbookData) => {
      const current = draftRef.current
      if (!current || current.kind !== 'spreadsheet') return
      if (nextWorkbook === current.workbook) return
      current.workbook = nextWorkbook
      const dirty = isDraftDirty(current)
      setStatus(dirty ? 'Unsaved' : 'Saved')
      reportSpreadsheetDirty(dirty)
    },
    [reportSpreadsheetDirty]
  )

  const handleResolveConflict = useCallback(
    (keepLocal: boolean) => {
      const currentDraft = draftRef.current
      if (!conflict || !currentDraft) return
      if (keepLocal) {
        conflictRef.current = false
        currentDraft.hash = conflict.diskHash
        setConflict(null)
        setError('')
        void flush(true)
        return
      }

      const applyReloaded = (
        reloaded: DocumentFileContentResult | SpreadsheetFileContentResult
      ): void => {
        draftRef.current = createDraftFromFile(reloaded)
        conflictRef.current = false
        setConflict(null)
        setError('')
        setStatus(reloaded.kind === 'document' && reloaded.readOnly ? '' : 'Saved')
        if (reloaded.kind === 'spreadsheet') {
          reportSpreadsheetDirty(false)
        }
        setFile(reloaded)
        setReloadVersion((v) => v + 1)
      }

      if (conflict.latestFile) {
        applyReloaded(conflict.latestFile)
        return
      }

      void ctx.rpc
        .call<OfficeLoadedFile>(readRpcMethod, { relPath: filePath })
        .then((reloaded) => {
          if (disposedRef.current) return
          if (reloaded.kind === 'document' || reloaded.kind === 'spreadsheet') {
            applyReloaded(reloaded)
          }
        })
        .catch((cause: unknown) => {
          if (!disposedRef.current) {
            setError(cause instanceof Error ? cause.message : String(cause))
          }
        })
    },
    [conflict, ctx.rpc, filePath, flush, readRpcMethod, reportSpreadsheetDirty]
  )

  const handleConvertToModern = useCallback(async () => {
    if (!file) return
    const isLegacyDoc = file.kind === 'document' && file.format === 'doc'
    const isLegacyXls = file.kind === 'spreadsheet' && file.format === 'xls'
    if (!isLegacyDoc && !isLegacyXls) return
    setError('')
    try {
      await flush()
      const converted = await ctx.rpc.call<OfficeSiblingFileResult>('office.convertToModern', {
        relPath: file.path
      })
      if (!disposedRef.current) {
        setInfoNotice(`Converted copy saved to ${converted.relPath}`)
      }
    } catch (cause: unknown) {
      if (!disposedRef.current) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    }
  }, [ctx.rpc, file, flush])

  const handleSaveAsCopy = useCallback(async () => {
    const current = draftRef.current
    if (!current) return
    setError('')
    try {
      const payload =
        current.kind === 'document'
          ? {
              kind: 'document' as const,
              payload: { html: current.html, pageMargins: current.pageMargins }
            }
          : {
              kind: 'spreadsheet' as const,
              workbook: current.workbook
            }
      const copied = await ctx.rpc.call<OfficeSiblingFileResult>('office.saveCopy', {
        relPath: current.path,
        payload
      })
      if (!disposedRef.current) {
        setInfoNotice(`Saved copy to ${copied.relPath}`)
      }
    } catch (cause: unknown) {
      if (!disposedRef.current) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    }
  }, [ctx.rpc])

  const handleExportPdf = useCallback(async () => {
    if (!file || (file.kind !== 'document' && file.kind !== 'spreadsheet') || exportingPdf) return
    setExportingPdf(true)
    setError('')
    try {
      const currentDraft = draftRef.current
      let result: OfficeExportPdfResult
      if (file.kind === 'document') {
        const html =
          currentDraft?.kind === 'document' ? currentDraft.html : file.html
        const pageMargins =
          currentDraft?.kind === 'document' ? currentDraft.pageMargins : file.pageMargins
        result = await ctx.rpc.call<OfficeExportPdfResult>('office.exportDocumentPdf', {
          relPath: file.path,
          payload: { html, pageMargins }
        })
      } else {
        const workbook =
          currentDraft?.kind === 'spreadsheet' ? currentDraft.workbook : file.workbook
        result = await ctx.rpc.call<OfficeExportPdfResult>('office.exportSpreadsheetPdf', {
          relPath: file.path,
          workbook
        })
      }
      if (!disposedRef.current && result.status === 'ok') {
        setInfoNotice(`Exported PDF to ${result.filePath}`)
      }
    } catch (cause: unknown) {
      if (!disposedRef.current) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      if (!disposedRef.current) {
        setExportingPdf(false)
      }
    }
  }, [ctx.rpc, exportingPdf, file])

  const handleAskAbout = useCallback(
    (quote: ChatQuote) => {
      setOffer(null)
      ctx.chat.askAbout(quote)
    },
    [ctx.chat]
  )

  const isDocument = file?.kind === 'document'
  const isSpreadsheet = file?.kind === 'spreadsheet'
  const isLegacyDoc = isDocument && file.format === 'doc'
  const isLegacyXls = isSpreadsheet && file.format === 'xls'
  const isEditable = (isDocument && !file.readOnly) || isSpreadsheet

  const isSpreadsheetDirtyNow =
    isSpreadsheet && (status === 'Unsaved' || status === 'Not saved')

  const menuItems = useMemo<FileHandlerHeaderMenuItem[]>(() => {
    const items: FileHandlerHeaderMenuItem[] = []
    if (isSpreadsheet) {
      items.push({
        id: 'save',
        label: 'Save',
        hint: isMacPlatform() ? '⌘S' : 'Ctrl+S',
        disabled: !isSpreadsheetDirtyNow,
        onSelect: () => {
          void flush()
        }
      })
    }
    if (isDocument) {
      items.push({
        id: 'wide-text',
        label: 'Wide text',
        hint: textLayout === 'wide' ? 'On' : 'Off',
        checked: textLayout === 'wide',
        checkType: 'checkbox',
        hideCheck: true,
        closeOnSelect: false,
        onSelect: handleToggleWideText
      })
    }
    if (isDocument || isSpreadsheet) {
      items.push({
        id: 'export-pdf',
        label: exportingPdf ? 'Exporting PDF…' : 'Export as PDF',
        disabled: exportingPdf,
        onSelect: () => {
          void handleExportPdf()
        }
      })
    }
    if (isLegacyDoc) {
      items.push({
        id: 'convert-docx',
        label: 'Convert to .docx',
        onSelect: () => {
          void handleConvertToModern()
        }
      })
    }
    if (isLegacyXls) {
      items.push({
        id: 'convert-xlsx',
        label: 'Convert to .xlsx',
        onSelect: () => {
          void handleConvertToModern()
        }
      })
    }
    return items
  }, [
    exportingPdf,
    flush,
    handleConvertToModern,
    handleExportPdf,
    handleToggleWideText,
    isDocument,
    isLegacyDoc,
    isLegacyXls,
    isSpreadsheet,
    isSpreadsheetDirtyNow,
    textLayout
  ])

  const statusTone =
    status === 'Not saved'
      ? 'err'
      : status === 'Saving…' || status === 'Unsaved'
        ? 'dirty'
        : 'muted'

  useEffect(() => {
    ctx.header?.setBadge(formatBadge || null)
  }, [ctx.header, formatBadge])

  useEffect(() => {
    ctx.header?.setStatus(status || null, statusTone)
  }, [ctx.header, status, statusTone])

  useEffect(() => {
    ctx.header?.setMenuItems(menuItems)
  }, [ctx.header, menuItems])

  const clampedOffer = offer
    ? {
        x: Math.min(Math.max(offer.x, 72), Math.max(72, window.innerWidth - 72)),
        y: Math.max(52, offer.y)
      }
    : null

  return (
    <div
      ref={pageRef}
      className="po-page pf-pane writing-page"
      data-layout="wide"
      data-office-theme={theme.theme}
      data-office-appearance={theme.effectiveAppearance}
      style={{ '--reading-scale': String(textScale) } as CSSProperties}
    >

      {error && (
        <Banner
          tone="err"
          variant="bar"
          actions={
            !conflict && isEditable ? (
              <Button variant="secondary" size="sm" onClick={() => void flush()}>
                Retry save
              </Button>
            ) : undefined
          }
        >
          {error}
        </Banner>
      )}

      {infoNotice && (
        <Banner tone="info" variant="bar" onDismiss={() => setInfoNotice('')}>
          {infoNotice}
        </Banner>
      )}

      {conflict && (
        <Banner
          tone="warn"
          variant="bar"
          role="alert"
          className="writing-conflict-banner"
          actions={
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => handleResolveConflict(true)}
              >
                Keep my edits
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => handleResolveConflict(false)}
              >
                Reload from disk
              </Button>
            </>
          }
        >
          External change detected on disk.
        </Banner>
      )}

      {loading && <LoadingState label={`Opening ${fileName}…`} />}

      {!loading && file?.kind === 'binary' && (
        <StateCard
          centered
          icon="warning"
          title={`${file.name} is too large (${formatByteSize(file.size)})`}
          description="This Office file exceeds the 25 MB in-app editor limit. Reveal it in Finder to open it with an external application."
          actions={
            ctx.onRevealInFinder ? (
              <Button
                variant="secondary"
                icon="folderOpen"
                onClick={() => ctx.onRevealInFinder?.()}
              >
                Reveal in Finder
              </Button>
            ) : undefined
          }
        />
      )}

      {!loading &&
        file &&
        (file.kind === 'document' || file.kind === 'spreadsheet') &&
        renderEditor({
          file,
          reloadVersion,
          textLayout,
          onDocumentChange: handleDocumentChange,
          onSpreadsheetChange: handleSpreadsheetChange,
          onSpreadsheetBaseline: handleSpreadsheetBaseline,
          onSaveNow: () => {
            void flush()
          },
          onOffer: setOffer,
          onAskAbout: handleAskAbout,
          onConvertToModern: () => {
            void handleConvertToModern()
          },
          onSaveAsCopy: () => {
            void handleSaveAsCopy()
          },
          onError: setError
        })}

      {offer && clampedOffer && (
        <AskAboutPill
          x={clampedOffer.x}
          y={clampedOffer.y}
          onAsk={() => {
            offer.onAttach?.()
            handleAskAbout(offer.quote)
          }}
        />
      )}
    </div>
  )
}
