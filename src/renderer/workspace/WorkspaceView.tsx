import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type JSX
} from 'react'
import type {
  ChatQuote,
  DocumentFileContentResult,
  DocumentPageMargins,
  FileContentResult,
  OfficeSaveCopyPayload,
  SpreadsheetFileContentResult,
  SpreadsheetWorkbookData,
  TextFileContentResult,
  VaultSettings
} from '@shared/types'
import { AskOfferButton, type FloatingAskOffer } from './AskOfferButton'
import { BinaryWarningView } from './BinaryWarningView'
import { CodeEditor } from './CodeEditor'
import { WorkspaceIcon } from './icons'
import { MarkdownEditor, type MarkdownEditorHandle } from './MarkdownEditor'
import { MediaViewer } from './MediaViewer'
import { NotebookView } from '../notebook/NotebookView'
import { PdfViewer } from './PdfViewer'
import { ReadingSize } from './ReadingSize'
import { SpreadsheetEditor } from './SpreadsheetEditor'
import { WordEditor } from './WordEditor'
import './workspace.css'

export interface WorkspaceViewProps {
  vaultPath: string
  activeFilePath: string | null
  isInContext: boolean
  settings: VaultSettings
  onUpdateSettings: (patch: Partial<VaultSettings>) => void
  onFileRenamed: (oldPath: string, newPath: string) => void
  onAskAbout: (quote: ChatQuote) => void
  /** Incremented when external watcher signals active file changed on disk */
  externalChangeVersion: number
}

type DraftState =
  | {
      kind: 'markdown' | 'text' | 'notebook'
      path: string
      content: string
      savedContent: string
      hash: string
    }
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

type ConflictState =
  | {
      kind: 'text'
      diskContent: string
      diskHash: string
      diskMtimeMs: number
    }
  | {
      kind: 'office'
      diskHash: string
      diskMtimeMs: number
      latestFile?: DocumentFileContentResult | SpreadsheetFileContentResult
    }

function isDraftDirty(draft: DraftState): boolean {
  switch (draft.kind) {
    case 'markdown':
    case 'text':
    case 'notebook':
      return draft.content !== draft.savedContent
    case 'document':
      return !draft.readOnly && draft.html !== draft.savedHtml
    case 'spreadsheet':
      return draft.workbook !== draft.savedWorkbook
  }
}

function createDraftFromFile(loaded: FileContentResult): DraftState | null {
  switch (loaded.kind) {
    case 'markdown':
    case 'text':
    case 'notebook':
      return {
        kind: loaded.kind,
        path: loaded.path,
        content: loaded.content,
        savedContent: loaded.content,
        hash: loaded.hash
      }
    case 'document':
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
    case 'spreadsheet':
      return {
        kind: 'spreadsheet',
        format: loaded.format,
        path: loaded.path,
        workbook: loaded.workbook,
        savedWorkbook: loaded.workbook,
        hash: loaded.hash
      }
    default:
      return null
  }
}

function stripMdExtension(name: string): string {
  return name.toLowerCase().endsWith('.md') ? name.slice(0, -3) : name
}

function dirnamePosix(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  return idx < 0 ? '' : relPath.slice(0, idx)
}

function joinPosix(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name
}

/**
 * Single-file workspace container (no tabs): renders Markdown live preview + sketches,
 * read-only PDF viewer, standalone media viewer, binary warning card, or CodeMirror text editor.
 */
export function WorkspaceView({
  vaultPath,
  activeFilePath,
  isInContext,
  settings,
  onUpdateSettings,
  onFileRenamed,
  onAskAbout,
  externalChangeVersion
}: WorkspaceViewProps): JSX.Element {
  const [file, setFile] = useState<FileContentResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [forcingUtf8, setForcingUtf8] = useState(false)
  const [exportingPdf, setExportingPdf] = useState(false)
  const [status, setStatus] = useState<'Saved' | 'Saving…' | 'Not saved' | ''>('')
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState<ConflictState | null>(null)
  const [offer, setOffer] = useState<FloatingAskOffer | null>(null)
  const [epoch, setEpoch] = useState(0)
  const [menuOpen, setMenuOpen] = useState(false)
  const [titleInput, setTitleInput] = useState('')

  const editorRef = useRef<MarkdownEditorHandle>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const titleBeforeEdit = useRef('')
  const activePathRef = useRef(activeFilePath)
  activePathRef.current = activeFilePath

  const draftRef = useRef<DraftState | null>(null)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const savingPromise = useRef<Promise<void> | null>(null)
  const conflictRef = useRef(false)

  const flush = useCallback(async (forceOverwrite = false): Promise<void> => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
    if (savingPromise.current) {
      await savingPromise.current
      const afterWait = draftRef.current
      if (!forceOverwrite && (!afterWait || !isDraftDirty(afterWait))) return
    }
    const draft = draftRef.current
    if (!draft) return
    if (draft.kind === 'document' && draft.readOnly) return
    if (conflictRef.current && !forceOverwrite) return
    if (!forceOverwrite && !isDraftDirty(draft)) return

    const task = (async () => {
      const isStillActive = (): boolean => activePathRef.current === draft.path
      try {
        if (isStillActive()) setStatus('Saving…')
        const expectedHash = forceOverwrite ? null : draft.hash

        if (draft.kind === 'document') {
          const snapshotHtml = draft.html
          const result = await window.piframe.office.writeDocument(
            draft.path,
            { html: snapshotHtml, pageMargins: draft.pageMargins },
            expectedHash
          )
          if (result.status === 'conflict') {
            if (isStillActive()) {
              conflictRef.current = true
              setConflict({
                kind: 'office',
                diskHash: result.diskHash,
                diskMtimeMs: result.diskMtimeMs
              })
              setStatus('Not saved')
              setError('This file changed on disk while you were editing it.')
            }
            return
          }
          if (draftRef.current?.path === draft.path && draftRef.current.kind === 'document') {
            draftRef.current.savedHtml = snapshotHtml
            draftRef.current.hash = result.hash
          }
          if (isStillActive()) {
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

        if (draft.kind === 'spreadsheet') {
          const snapshotWorkbook = draft.workbook
          const result = await window.piframe.office.writeSpreadsheet(
            draft.path,
            snapshotWorkbook,
            expectedHash
          )
          if (result.status === 'conflict') {
            if (isStillActive()) {
              conflictRef.current = true
              setConflict({
                kind: 'office',
                diskHash: result.diskHash,
                diskMtimeMs: result.diskMtimeMs
              })
              setStatus('Not saved')
              setError('This file changed on disk while you were editing it.')
            }
            return
          }
          if (draftRef.current?.path === draft.path && draftRef.current.kind === 'spreadsheet') {
            draftRef.current.savedWorkbook = snapshotWorkbook
            draftRef.current.hash = result.hash
          }
          if (isStillActive()) {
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
          return
        }

        let snapshot = draft.content
        if (draft.kind === 'markdown') {
          await editorRef.current?.waitForImages()
          const beforeFlush = draft.content
          snapshot = (await editorRef.current?.flushSketches(beforeFlush)) ?? beforeFlush
          if (draftRef.current === draft && draft.content === beforeFlush) {
            draft.content = snapshot
          }
        }
        const result = await window.piframe.files.write(draft.path, snapshot, expectedHash)
        if (result.status === 'conflict') {
          if (isStillActive()) {
            conflictRef.current = true
            setConflict({
              kind: 'text',
              diskContent: result.diskContent,
              diskHash: result.diskHash,
              diskMtimeMs: result.diskMtimeMs
            })
            setStatus('Not saved')
            setError('This file changed on disk while you were editing it.')
          }
          return
        }
        if (
          draftRef.current?.path === draft.path &&
          (draftRef.current.kind === 'markdown' ||
            draftRef.current.kind === 'text' ||
            draftRef.current.kind === 'notebook')
        ) {
          draftRef.current.savedContent = snapshot
          draftRef.current.hash = result.hash
        }
        if (isStillActive()) {
          conflictRef.current = false
          setConflict(null)
          setError('')
          setStatus(
            draftRef.current &&
              (draftRef.current.kind === 'markdown' ||
                draftRef.current.kind === 'text' ||
                draftRef.current.kind === 'notebook') &&
              draftRef.current.content === snapshot
              ? 'Saved'
              : 'Saving…'
          )
        }
      } catch (cause: unknown) {
        if (isStillActive()) {
          setStatus('Not saved')
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }
    })()

    savingPromise.current = task
    try {
      await task
    } finally {
      savingPromise.current = null
    }
  }, [])

  // Load the active file whenever activeFilePath changes.
  useEffect(() => {
    let cancelled = false
    setOffer(null)
    setMenuOpen(false)
    setError('')
    setConflict(null)

    if (!activeFilePath) {
      if (saveTimer.current) {
        clearTimeout(saveTimer.current)
        saveTimer.current = null
      }
      conflictRef.current = false
      draftRef.current = null
      setFile(null)
      setStatus('')
      setTitleInput('')
      return
    }

    setLoading(true)
    void (async () => {
      // Flush previous non-conflicted draft while its conflictRef guard is still intact.
      await flush()
      if (cancelled) return
      conflictRef.current = false
      setConflict(null)
      setError('')
      const loaded = await window.piframe.files.read(activeFilePath)
      if (cancelled) return
      setFile(loaded)
      const nextDraft = createDraftFromFile(loaded)
      draftRef.current = nextDraft
      if (nextDraft) {
        setStatus(nextDraft.kind === 'document' && nextDraft.readOnly ? '' : 'Saved')
        if (loaded.kind === 'markdown') {
          const clean = stripMdExtension(loaded.name)
          setTitleInput(clean)
          titleBeforeEdit.current = clean
        }
      } else {
        setStatus('')
      }
      setEpoch((value) => value + 1)
      setLoading(false)
    })().catch((cause: unknown) => {
      if (!cancelled) {
        conflictRef.current = false
        setConflict(null)
        setFile(null)
        draftRef.current = null
        setError(cause instanceof Error ? cause.message : String(cause))
        setLoading(false)
      }
    })

    return () => {
      cancelled = true
      if (saveTimer.current) {
        clearTimeout(saveTimer.current)
        saveTimer.current = null
      }
      void flush()
    }
  }, [activeFilePath, flush])

  // Handle external disk modifications reported by vault watcher.
  useEffect(() => {
    if (!externalChangeVersion || !activeFilePath) return
    let cancelled = false

    void window.piframe.files
      .read(activeFilePath)
      .then((latest) => {
        if (cancelled || activePathRef.current !== activeFilePath) return
        const nextDraft = createDraftFromFile(latest)
        if (!nextDraft) {
          setFile(latest)
          return
        }
        const draft = draftRef.current
        if (!draft || draft.path !== activeFilePath || draft.kind !== nextDraft.kind) {
          draftRef.current = nextDraft
          setFile(latest)
          setEpoch((value) => value + 1)
          return
        }
        if (nextDraft.hash === draft.hash) return
        if (!isDraftDirty(draft)) {
          draftRef.current = nextDraft
          setFile(latest)
          setEpoch((value) => value + 1)
          setStatus(nextDraft.kind === 'document' && nextDraft.readOnly ? '' : 'Saved')
          setConflict(null)
          conflictRef.current = false
        } else if (latest.kind === 'markdown' || latest.kind === 'text' || latest.kind === 'notebook') {
          conflictRef.current = true
          setConflict({
            kind: 'text',
            diskContent: latest.content,
            diskHash: latest.hash,
            diskMtimeMs: latest.mtimeMs
          })
          setError('This file changed on disk while you were editing it.')
        } else if (latest.kind === 'document' || latest.kind === 'spreadsheet') {
          conflictRef.current = true
          setConflict({
            kind: 'office',
            diskHash: latest.hash,
            diskMtimeMs: latest.mtimeMs,
            latestFile: latest
          })
          setError('This file changed on disk while you were editing it.')
        }
      })
      .catch(() => {})

    return () => {
      cancelled = true
    }
  }, [externalChangeVersion, activeFilePath])

  // Close options dropdown when clicking outside or pressing Escape.
  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  const scheduleAutosave = useCallback(
    (delayMs: number) => {
      setStatus('Saving…')
      if (saveTimer.current) clearTimeout(saveTimer.current)
      saveTimer.current = setTimeout(() => {
        void flush()
      }, delayMs)
    },
    [flush]
  )

  const handleDraftChange = useCallback(
    (nextContent: string) => {
      const current = draftRef.current
      if (
        !current ||
        (current.kind !== 'markdown' && current.kind !== 'text' && current.kind !== 'notebook')
      ) {
        return
      }
      if (nextContent === current.content) return
      current.content = nextContent
      scheduleAutosave(500)
    },
    [scheduleAutosave]
  )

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

  const handleResolveConflict = (keepLocal: boolean): void => {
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

    if (
      conflict.kind === 'text' &&
      (currentDraft.kind === 'markdown' ||
        currentDraft.kind === 'text' ||
        currentDraft.kind === 'notebook')
    ) {
      currentDraft.content = conflict.diskContent
      currentDraft.savedContent = conflict.diskContent
      currentDraft.hash = conflict.diskHash
      conflictRef.current = false
      setConflict(null)
      setError('')
      setStatus('Saved')
      setFile((current) =>
        current && (current.kind === 'markdown' || current.kind === 'text' || current.kind === 'notebook')
          ? { ...current, content: conflict.diskContent, hash: conflict.diskHash, mtimeMs: conflict.diskMtimeMs }
          : current
      )
      setEpoch((value) => value + 1)
      return
    }

    if (conflict.kind === 'office') {
      const applyReloadedOffice = (
        reloaded: DocumentFileContentResult | SpreadsheetFileContentResult
      ): void => {
        draftRef.current = createDraftFromFile(reloaded)
        conflictRef.current = false
        setConflict(null)
        setError('')
        setStatus(reloaded.kind === 'document' && reloaded.readOnly ? '' : 'Saved')
        setFile(reloaded)
        setEpoch((value) => value + 1)
      }

      if (conflict.latestFile) {
        applyReloadedOffice(conflict.latestFile)
        return
      }

      const targetPath = currentDraft.path
      void window.piframe.files
        .read(targetPath)
        .then((reloaded) => {
          if (activePathRef.current !== targetPath) return
          if (reloaded.kind === 'document' || reloaded.kind === 'spreadsheet') {
            applyReloadedOffice(reloaded)
          }
        })
        .catch((cause: unknown) => {
          setError(cause instanceof Error ? cause.message : String(cause))
        })
    }
  }

  const handleConvertToModern = useCallback(async (): Promise<void> => {
    if (!file) return
    const isLegacyDoc = file.kind === 'document' && file.format === 'doc'
    const isLegacyXls = file.kind === 'spreadsheet' && file.format === 'xls'
    if (!isLegacyDoc && !isLegacyXls) return
    setMenuOpen(false)
    setError('')
    try {
      await flush()
      const converted = await window.piframe.office.convertToModern(file.path)
      onFileRenamed(file.path, converted.path)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [file, flush, onFileRenamed])

  const handleSaveAsCopy = useCallback(async (): Promise<void> => {
    const current = draftRef.current
    if (!current || (current.kind !== 'document' && current.kind !== 'spreadsheet')) return
    if (saveTimer.current) {
      clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
    setError('')
    try {
      const payload: OfficeSaveCopyPayload =
        current.kind === 'document'
          ? {
              kind: 'document',
              payload: { html: current.html, pageMargins: current.pageMargins }
            }
          : {
              kind: 'spreadsheet',
              workbook: current.workbook
            }
      const copied = await window.piframe.office.saveAsCopy(current.path, payload)
      if (saveTimer.current) {
        clearTimeout(saveTimer.current)
        saveTimer.current = null
      }
      // Abandon unsaved draft on the original file so switching to the copy does not overwrite it.
      draftRef.current = null
      conflictRef.current = false
      setConflict(null)
      onFileRenamed(current.path, copied.path)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [onFileRenamed])

  const handleExportPdf = useCallback(async (): Promise<void> => {
    if (!file || file.kind !== 'document' || exportingPdf) return
    setMenuOpen(false)
    setExportingPdf(true)
    const targetPath = file.path
    try {
      const currentDraft = draftRef.current
      const html =
        currentDraft?.kind === 'document' && currentDraft.path === targetPath
          ? currentDraft.html
          : file.html
      const pageMargins =
        currentDraft?.kind === 'document' && currentDraft.path === targetPath
          ? currentDraft.pageMargins
          : file.pageMargins
      const result = await window.piframe.office.exportDocumentPdf(targetPath, {
        html,
        pageMargins
      })
      if (result.status === 'ok' && activePathRef.current === targetPath) {
        setError('')
      }
    } catch (cause: unknown) {
      if (activePathRef.current === targetPath) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      setExportingPdf(false)
    }
  }, [file, exportingPdf])

  const handleForceOpenUtf8 = async (): Promise<void> => {
    if (!activeFilePath || forcingUtf8) return
    setForcingUtf8(true)
    setError('')
    try {
      const forced = (await window.piframe.files.readForceUtf8(activeFilePath)) as TextFileContentResult
      setFile(forced)
      draftRef.current = {
        path: forced.path,
        kind: forced.kind,
        content: forced.content,
        savedContent: forced.content,
        hash: forced.hash
      }
      setStatus('Saved')
      setEpoch((value) => value + 1)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setForcingUtf8(false)
    }
  }

  const commitTitleRename = async (): Promise<void> => {
    if (!file || file.kind !== 'markdown') return
    const cleaned = titleInput.trim()
    const currentStem = stripMdExtension(file.name)
    if (!cleaned || cleaned === currentStem) {
      setTitleInput(currentStem)
      return
    }
    if (/[\\/:*?"<>|\u0000-\u001f]/.test(cleaned) || cleaned.startsWith('.')) {
      setError('File names cannot contain \\ / : * ? " < > | or start with a dot.')
      setTitleInput(currentStem)
      return
    }
    try {
      await flush()
      const newFileName = cleaned.toLowerCase().endsWith('.md') ? cleaned : `${cleaned}.md`
      const renamedNode = await window.piframe.files.rename(file.path, newFileName)
      const nextPath = renamedNode?.path || joinPosix(dirnamePosix(file.path), newFileName)
      titleBeforeEdit.current = stripMdExtension(newFileName)
      setTitleInput(titleBeforeEdit.current)
      onFileRenamed(file.path, nextPath)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setTitleInput(currentStem)
    }
  }

  const handleAttachQuote = useCallback(
    (quote: ChatQuote) => {
      setOffer(null)
      onAskAbout(quote)
    },
    [onAskAbout]
  )

  if (!activeFilePath) {
    return (
      <main className="writing-page workspace-empty-host">
        <div className="workspace-empty">
          <WorkspaceIcon name="fileText" className="workspace-empty-icon" size={32} />
          <h2>No file selected</h2>
          <p>Select a file from the sidebar or create a new Markdown note to start writing.</p>
        </div>
      </main>
    )
  }

  const isMarkdown = file?.kind === 'markdown'
  const isDocument = file?.kind === 'document'
  const isSpreadsheet = file?.kind === 'spreadsheet'
  const isLegacyDoc = isDocument && file.format === 'doc'
  const isLegacyXls = isSpreadsheet && file.format === 'xls'
  const isTextLike = file?.kind === 'markdown' || file?.kind === 'text' || file?.kind === 'notebook'
  const isEditableFile = isTextLike || (isDocument && !file.readOnly) || isSpreadsheet
  const showReadingSize = isTextLike || isDocument
  const layout = isMarkdown || isDocument ? settings.textLayout : 'wide'

  return (
    <main
      className="writing-page"
      data-layout={layout}
      style={{ '--reading-scale': settings.textScale } as CSSProperties}
    >
      <div className="writing-page-heading">
        {isMarkdown ? (
          <h1>
            <input
              className="writing-page-title"
              type="text"
              aria-label="Note title"
              placeholder="Untitled"
              value={titleInput}
              maxLength={200}
              onFocus={() => {
                titleBeforeEdit.current = titleInput
              }}
              onChange={(event) => setTitleInput(event.target.value)}
              onBlur={() => {
                void commitTitleRename()
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitTitleRename().then(() => editorRef.current?.focusAtStart())
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setTitleInput(titleBeforeEdit.current)
                  event.currentTarget.blur()
                }
              }}
            />
          </h1>
        ) : (
          <h1 className="writing-file-title">{file?.name ?? activeFilePath.split('/').pop()}</h1>
        )}

        {status && (
          <span className="meta workspace-save-status" role="status">
            {status}
          </span>
        )}

        <span
          className={`workspace-context-pill ${isInContext ? 'in-context' : 'private'}`}
          title={
            isInContext
              ? 'This file is included in AI context and accessible to agent tools'
              : 'This file is private and completely hidden from AI tools'
          }
        >
          <WorkspaceIcon name={isInContext ? 'sparkles' : 'lock'} size={12} />
          <span>{isInContext ? 'Included in context' : 'Private'}</span>
        </span>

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
              <div className="workspace-menu-heading">{isMarkdown ? 'Note options' : 'File options'}</div>
              {isMarkdown && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={settings.showLineNumbers}
                  className={`workspace-menu-item${settings.showLineNumbers ? ' checked' : ''}`}
                  onClick={() => {
                    onUpdateSettings({ showLineNumbers: !settings.showLineNumbers })
                  }}
                >
                  <span className="workspace-menu-label">Line numbers</span>
                  <span className="workspace-menu-hint">{settings.showLineNumbers ? 'On' : 'Off'}</span>
                </button>
              )}
              {(isMarkdown || isDocument) && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={settings.textLayout === 'wide'}
                  className={`workspace-menu-item${settings.textLayout === 'wide' ? ' checked' : ''}`}
                  onClick={() => {
                    onUpdateSettings({ textLayout: settings.textLayout === 'wide' ? 'thin' : 'wide' })
                  }}
                >
                  <span className="workspace-menu-label">Wide text</span>
                  <span className="workspace-menu-hint">
                    {settings.textLayout === 'wide' ? 'On' : 'Off'}
                  </span>
                </button>
              )}
              {isDocument && (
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
                  void window.piframe.files.revealInFinder(activeFilePath).catch((cause: unknown) => {
                    setError(cause instanceof Error ? cause.message : String(cause))
                  })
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
          {!conflict && isEditableFile && (
            <button type="button" className="action-button secondary" onClick={() => void flush()}>
              Retry save
            </button>
          )}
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

      {loading && <div className="workspace-loading">Opening file…</div>}

      {!loading && file?.kind === 'markdown' && (
        <MarkdownEditor
          key={`${file.path}:${epoch}`}
          ref={editorRef}
          filePath={file.path}
          initial={file.content}
          assetsDir={settings.assetsDir}
          isInContext={isInContext}
          showLineNumbers={settings.showLineNumbers}
          textLayout={settings.textLayout}
          sketchSettings={settings.sketch}
          onChange={handleDraftChange}
          onOffer={setOffer}
          onError={setError}
          onSave={() => void flush()}
        />
      )}

      {!loading && file?.kind === 'text' && (
        <CodeEditor
          key={`${file.path}:${epoch}`}
          filePath={file.path}
          language={file.language}
          initialDoc={file.content}
          textScale={settings.textScale}
          isInContext={isInContext}
          onChange={handleDraftChange}
          onSave={() => void flush()}
          onOffer={setOffer}
        />
      )}

      {!loading && file?.kind === 'notebook' && (
        <NotebookView
          key={`${file.path}:${epoch}`}
          vaultPath={vaultPath}
          filePath={file.path}
          initialContent={file.content}
          textScale={settings.textScale}
          isInContext={isInContext}
          onChange={handleDraftChange}
          onSave={() => void flush()}
          onOffer={setOffer}
        />
      )}

      {!loading && file?.kind === 'document' && (
        <WordEditor
          key={file.path}
          file={file}
          isInContext={isInContext}
          textLayout={settings.textLayout}
          reloadVersion={epoch}
          onChange={handleDocumentChange}
          onSaveNow={() => void flush()}
          onOffer={setOffer}
          onConvertToModern={() => void handleConvertToModern()}
          onSaveAsCopy={() => void handleSaveAsCopy()}
          onError={setError}
        />
      )}

      {!loading && file?.kind === 'spreadsheet' && (
        <SpreadsheetEditor
          key={file.path}
          file={file}
          reloadVersion={epoch}
          onChange={handleSpreadsheetChange}
          onSaveNow={() => void flush()}
          onConvertToModern={() => void handleConvertToModern()}
          onSaveAsCopy={() => void handleSaveAsCopy()}
          onError={setError}
        />
      )}

      {!loading && file?.kind === 'pdf' && (
        <PdfViewer key={file.path} file={file} isInContext={isInContext} onOffer={setOffer} />
      )}

      {!loading && (file?.kind === 'image' || file?.kind === 'video') && (
        <MediaViewer key={file.path} file={file} />
      )}

      {!loading && file?.kind === 'binary' && (
        <BinaryWarningView
          file={file}
          loading={forcingUtf8}
          onForceOpenUtf8={() => void handleForceOpenUtf8()}
        />
      )}

      {showReadingSize && (
        <ReadingSize
          scale={settings.textScale}
          onChange={(textScale) => onUpdateSettings({ textScale })}
        />
      )}

      <AskOfferButton offer={offer} onAttach={handleAttachQuote} />
    </main>
  )
}
