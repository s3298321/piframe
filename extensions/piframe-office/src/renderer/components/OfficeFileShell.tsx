import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type JSX
} from 'react'
import type {
  BinaryWarningResult,
  ChatQuote,
  DocumentFileContentResult,
  DocumentPageMargins,
  FileHandlerContext,
  OfficeExportPdfResult,
  OfficeSiblingFileResult,
  OfficeWriteResult,
  SpreadsheetFileContentResult,
  SpreadsheetWorkbookData,
  TextLayout,
  ThemeState
} from '@shared/types'
import { clampReadingScale } from '../../core/reading-scale'
import { AskOfferButton, type FloatingAskOffer } from './AskOfferButton'
import { WorkspaceIcon } from './icons'
import { ReadingSize } from './ReadingSize'

export type OfficeEditorMode = 'word' | 'spreadsheet'
type SaveStatus = 'Saved' | 'Saving…' | 'Not saved' | ''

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
  const [menuOpen, setMenuOpen] = useState(false)
  const [exportingPdf, setExportingPdf] = useState(false)
  const [textLayout, setTextLayout] = useState<TextLayout>('thin')
  const [theme, setTheme] = useState<ThemeState>(ctx.theme)
  const [textScale, setTextScale] = useState<number>(() => clampReadingScale(ctx.textScale ?? 1))
  const [offer, setOffer] = useState<FloatingAskOffer | null>(null)

  const disposedRef = useRef(false)
  const draftRef = useRef<OfficeDraft | null>(null)
  const conflictRef = useRef(false)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const savingPromiseRef = useRef<Promise<void> | null>(null)
  const recentWrittenHashesRef = useRef<Set<string>>(new Set())
  const menuRef = useRef<HTMLDivElement | null>(null)

  const rememberWrittenHash = useCallback((hash: string) => {
    recentWrittenHashesRef.current.add(hash)
    if (recentWrittenHashesRef.current.size > 16) {
      const oldest = recentWrittenHashesRef.current.values().next().value
      if (oldest) recentWrittenHashesRef.current.delete(oldest)
    }
  }, [])

  const flush = useCallback(
    async (forceOverwrite = false): Promise<void> => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      if (savingPromiseRef.current) {
        await savingPromiseRef.current
        const afterWait = draftRef.current
        if (!forceOverwrite && (!afterWait || !isDraftDirty(afterWait))) return
      }

      const activeDraft = draftRef.current
      if (!activeDraft) return
      if (activeDraft.kind === 'document' && activeDraft.readOnly) return
      if (conflictRef.current && !forceOverwrite) return
      if (!forceOverwrite && !isDraftDirty(activeDraft)) return

      const expectedHash = forceOverwrite ? null : activeDraft.hash

      const task = (async () => {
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
              return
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
            return
          }

          const snapshotWorkbook = activeDraft.workbook
          const result = await ctx.rpc.call<OfficeWriteResult>('office.writeSpreadsheet', {
            relPath: activeDraft.path,
            workbook: snapshotWorkbook,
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
            return
          }
          rememberWrittenHash(result.hash)
          if (draftRef.current === activeDraft && activeDraft.kind === 'spreadsheet') {
            activeDraft.savedWorkbook = snapshotWorkbook
            activeDraft.hash = result.hash
          }
          if (!disposedRef.current) {
            conflictRef.current = false
            setConflict(null)
            setError('')
            setStatus(
              draftRef.current?.kind === 'spreadsheet' &&
                draftRef.current.workbook === snapshotWorkbook
                ? 'Saved'
                : 'Saving…'
            )
          }
        } catch (cause: unknown) {
          if (!disposedRef.current) {
            setStatus('Not saved')
            setError(cause instanceof Error ? cause.message : String(cause))
          }
        }
      })()

      savingPromiseRef.current = task
      try {
        await task
      } finally {
        savingPromiseRef.current = null
      }
    },
    [ctx.rpc, rememberWrittenHash]
  )

  useEffect(() => {
    if (flushRef) {
      flushRef.current = () => flush(false)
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
      // Best-effort flush on unmount when dirty & not conflicted.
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
        } else {
          void ctx.rpc
            .call('office.writeSpreadsheet', {
              relPath: finalDraft.path,
              workbook: finalDraft.workbook,
              expectedHash: finalDraft.hash
            })
            .catch(() => undefined)
        }
      }
    }
  }, [ctx.rpc, filePath, readRpcMethod])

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

  // Global Cmd/Ctrl+S shortcut & Escape menu dismissal
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void flush()
      } else if (event.key === 'Escape' && menuOpen) {
        setMenuOpen(false)
      }
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (menuOpen && menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [flush, menuOpen])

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

  const handleSpreadsheetChange = useCallback(
    (nextWorkbook: SpreadsheetWorkbookData) => {
      const current = draftRef.current
      if (!current || current.kind !== 'spreadsheet') return
      if (nextWorkbook === current.workbook) return
      current.workbook = nextWorkbook
      scheduleAutosave(500)
    },
    [scheduleAutosave]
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
    [conflict, ctx.rpc, filePath, flush, readRpcMethod]
  )

  const handleConvertToModern = useCallback(async () => {
    if (!file) return
    const isLegacyDoc = file.kind === 'document' && file.format === 'doc'
    const isLegacyXls = file.kind === 'spreadsheet' && file.format === 'xls'
    if (!isLegacyDoc && !isLegacyXls) return
    setMenuOpen(false)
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
    setMenuOpen(false)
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
    setMenuOpen(false)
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

  const handleUpdateScale = useCallback(
    (nextScale: number) => {
      const clamped = clampReadingScale(nextScale)
      setTextScale(clamped)
      ctx.onUpdateTextScale?.(clamped)
    },
    [ctx]
  )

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
  const pageLayout: TextLayout = isDocument ? textLayout : 'wide'

  return (
    <div
      className="po-page writing-page"
      data-layout={pageLayout}
      data-office-theme={theme.theme}
      data-office-appearance={theme.effectiveAppearance}
      style={{ '--reading-scale': String(textScale) } as CSSProperties}
    >
      <div className="writing-page-heading">
        <h1 className="writing-file-title" title={filePath}>
          {file?.name ?? fileName}
        </h1>
        {formatBadge && <span className="po-format-chip">{formatBadge}</span>}
        {status && (
          <span className="meta workspace-save-status" role="status">
            {status}
          </span>
        )}
        <div className="workspace-menu-host" ref={menuRef}>
          <button
            type="button"
            className={`ghost workspace-menu-trigger${menuOpen ? ' open' : ''}`}
            aria-label="File options"
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <WorkspaceIcon name="more" size={16} />
          </button>

          {menuOpen && (
            <div className="workspace-options-panel" role="menu">
              <div className="workspace-menu-heading">File options</div>
              {isEditable && (
                <button
                  type="button"
                  role="menuitem"
                  className="workspace-menu-item"
                  onClick={() => {
                    setMenuOpen(false)
                    void flush()
                  }}
                >
                  <span className="workspace-menu-label">Save now</span>
                  <span className="workspace-menu-hint">⌘S</span>
                </button>
              )}
              {isDocument && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={textLayout === 'wide'}
                  className="workspace-menu-item"
                  onClick={() => {
                    setTextLayout((prev) => (prev === 'wide' ? 'thin' : 'wide'))
                    setMenuOpen(false)
                  }}
                >
                  <span className="workspace-menu-label">Wide text</span>
                  <span className="workspace-menu-hint">
                    {textLayout === 'wide' ? 'On' : 'Off'}
                  </span>
                </button>
              )}
              {(isDocument || isSpreadsheet) && (
                <button
                  type="button"
                  role="menuitem"
                  className="workspace-menu-item"
                  disabled={exportingPdf}
                  onClick={() => {
                    void handleExportPdf()
                  }}
                >
                  <span className="workspace-menu-label">
                    {exportingPdf ? 'Exporting PDF…' : 'Export as PDF'}
                  </span>
                </button>
              )}
              {(isDocument || isSpreadsheet) && (
                <button
                  type="button"
                  role="menuitem"
                  className="workspace-menu-item"
                  onClick={() => {
                    void handleSaveAsCopy()
                  }}
                >
                  <span className="workspace-menu-label">Save a copy</span>
                </button>
              )}
              {isLegacyDoc && (
                <button
                  type="button"
                  role="menuitem"
                  className="workspace-menu-item"
                  onClick={() => {
                    void handleConvertToModern()
                  }}
                >
                  <span className="workspace-menu-label">Convert to .docx</span>
                </button>
              )}
              {isLegacyXls && (
                <button
                  type="button"
                  role="menuitem"
                  className="workspace-menu-item"
                  onClick={() => {
                    void handleConvertToModern()
                  }}
                >
                  <span className="workspace-menu-label">Convert to .xlsx</span>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className="workspace-menu-item"
                onClick={() => {
                  setMenuOpen(false)
                  ctx.onRevealInFinder?.()
                }}
              >
                <span className="workspace-menu-label">Reveal in Finder</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="writing-error" role="alert">
          <span>{error}</span>
          {!conflict && isEditable && (
            <button type="button" className="action-button secondary" onClick={() => void flush()}>
              Retry save
            </button>
          )}
        </div>
      )}

      {infoNotice && (
        <div className="po-info-banner" role="status">
          <span>{infoNotice}</span>
          <button
            type="button"
            className="action-button secondary"
            onClick={() => setInfoNotice('')}
          >
            Dismiss
          </button>
        </div>
      )}

      {conflict && (
        <div className="writing-conflict-banner" role="alert">
          <span>External change detected on disk.</span>
          <div className="writing-conflict-actions">
            <button
              type="button"
              className="action-button secondary"
              onClick={() => handleResolveConflict(true)}
            >
              Keep my edits
            </button>
            <button
              type="button"
              className="action-button"
              onClick={() => handleResolveConflict(false)}
            >
              Reload from disk
            </button>
          </div>
        </div>
      )}

      {loading && <div className="po-loading">Opening {fileName}…</div>}

      {!loading && file?.kind === 'binary' && (
        <div className="writing-file-view">
          <div className="writing-file-card">
            <h2>
              {file.name} is too large ({formatByteSize(file.size)})
            </h2>
            <p>
              This Office file exceeds the 25 MB in-app editor limit. Reveal it in Finder to open it
              with an external application.
            </p>
            {ctx.onRevealInFinder && (
              <button
                type="button"
                className="action-button secondary"
                onClick={() => ctx.onRevealInFinder?.()}
              >
                Reveal in Finder
              </button>
            )}
          </div>
        </div>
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

      {!loading && isDocument && <ReadingSize scale={textScale} onChange={handleUpdateScale} />}
      <AskOfferButton offer={offer} onAttach={handleAskAbout} />
    </div>
  )
}
