import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { createCell, parseNotebook, serializeNotebook } from '../core/notebook'
import { quoteSelectionText } from '../core/quote-selection'
import {
  canStepReadingScale,
  clampReadingScale,
  formatReadingScale,
  parseReadingPercent,
  stepReadingScale
} from '../core/reading-scale'
import {
  NOTEBOOK_EVENT_NAME,
  type ChatQuote,
  type FileHandlerContext,
  type FloatingAskOffer,
  type NotebookCell as NotebookCellModel,
  type NotebookCellType,
  type NotebookDocument,
  type NotebookEnvDiscoveryResult,
  type NotebookEnvSelection,
  type NotebookKernelStatus,
  type NotebookOutput,
  type NotebookRunEvent,
  type PythonEnvironment,
  type ThemeState
} from '../shared/types'
import type { CellTextSelection } from './CellCodeEditor'
import { Icon } from './icons'
import { NotebookCell } from './NotebookCell'
import { NotebookToolbar } from './NotebookToolbar'

const AUTOSAVE_DELAY_MS = 500

type SaveStatus = 'Saved' | 'Saving…' | 'Not saved' | ''

interface DraftState {
  path: string
  content: string
  savedContent: string
  hash: string
}

interface ConflictState {
  diskContent: string
  diskHash: string
  diskMtimeMs: number
}

function getFileBasename(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

function appendCellOutput(outputs: NotebookOutput[], next: NotebookOutput): NotebookOutput[] {
  if (next.output_type === 'stream' && outputs.length > 0) {
    const previous = outputs[outputs.length - 1]
    if (previous && previous.output_type === 'stream' && previous.name === next.name) {
      return [...outputs.slice(0, -1), { ...previous, text: previous.text + next.text }]
    }
  }
  return [...outputs, next]
}

export interface NotebookAppProps {
  ctx: FileHandlerContext
  onRegisterFlush?: (flushNow: () => void) => void
}

export function NotebookApp({ ctx, onRegisterFlush }: NotebookAppProps): JSX.Element {
  const filePath = ctx.filePath
  const fileName = getFileBasename(filePath)

  const [loading, setLoading] = useState(true)
  const [parseError, setParseError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [doc, setDoc] = useState<NotebookDocument | null>(null)

  const [saveStatus, setSaveStatus] = useState<SaveStatus>('')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<ConflictState | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)

  const [themeState, setThemeState] = useState<ThemeState>(ctx.theme)
  const [textScale, setTextScale] = useState<number>(() => clampReadingScale(ctx.textScale ?? 1))
  const [editingScale, setEditingScale] = useState(false)
  const [scaleInput, setScaleInput] = useState('')

  const [environments, setEnvironments] = useState<PythonEnvironment[]>([])
  const [selectedEnvRecord, setSelectedEnvRecord] = useState<PythonEnvironment | null>(null)
  const [envsLoaded, setEnvsLoaded] = useState(false)
  const [kernelStatus, setKernelStatus] = useState<NotebookKernelStatus | null>(null)

  const [activeCellId, setActiveCellId] = useState<string | null>(null)
  const [focusCellId, setFocusCellId] = useState<string | null>(null)
  const [editingMarkdownIds, setEditingMarkdownIds] = useState<Set<string>>(() => new Set())

  const [pickerOpen, setPickerOpen] = useState(false)
  const [gateMessage, setGateMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [askOffer, setAskOffer] = useState<FloatingAskOffer | null>(null)

  const docRef = useRef<NotebookDocument | null>(doc)
  docRef.current = doc
  const draftRef = useRef<DraftState | null>(null)
  const conflictRef = useRef<ConflictState | null>(conflict)
  conflictRef.current = conflict
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const savingPromiseRef = useRef<Promise<void> | null>(null)
  const disposedRef = useRef(false)
  const runAllTokenRef = useRef(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const menuHostRef = useRef<HTMLDivElement>(null)
  const scaleFieldRef = useRef<HTMLInputElement>(null)

  const isDirty = (d: DraftState | null): boolean => Boolean(d && d.content !== d.savedContent)

  const flush = useCallback(
    async (forceOverwrite = false): Promise<void> => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      if (savingPromiseRef.current) {
        await savingPromiseRef.current
        if (!forceOverwrite && !isDirty(draftRef.current)) return
      }
      const activeDraft = draftRef.current
      if (!activeDraft) return
      if (conflictRef.current && !forceOverwrite) return
      if (!forceOverwrite && !isDirty(activeDraft)) return

      const snapshot = activeDraft.content
      const expectedHash = forceOverwrite ? null : activeDraft.hash

      const task = (async () => {
        try {
          if (!disposedRef.current) setSaveStatus('Saving…')
          const result = await ctx.files.writeText(activeDraft.path, snapshot, expectedHash)
          if (result.status === 'conflict') {
            if (!disposedRef.current) {
              setConflict({
                diskContent: result.diskContent,
                diskHash: result.diskHash,
                diskMtimeMs: result.diskMtimeMs
              })
              setSaveStatus('Not saved')
              setSaveError('This notebook changed on disk while you were editing it.')
            }
            return
          }
          if (draftRef.current === activeDraft) {
            activeDraft.savedContent = snapshot
            activeDraft.hash = result.hash
          }
          if (!disposedRef.current) {
            setConflict(null)
            setSaveError(null)
            setSaveStatus(
              draftRef.current && draftRef.current.content === snapshot ? 'Saved' : 'Saving…'
            )
          }
        } catch (cause: unknown) {
          if (!disposedRef.current) {
            setSaveStatus('Not saved')
            setSaveError(cause instanceof Error ? cause.message : String(cause))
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
    [ctx.files]
  )

  const scheduleAutosave = useCallback((): void => {
    if (!disposedRef.current) setSaveStatus('Saving…')
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = setTimeout(() => {
      void flush()
    }, AUTOSAVE_DELAY_MS)
  }, [flush])

  // Register synchronous fire-and-forget flush callback for unmount cleanup.
  useEffect(() => {
    onRegisterFlush?.(() => {
      disposedRef.current = true
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      const activeDraft = draftRef.current
      if (activeDraft && !conflictRef.current && isDirty(activeDraft)) {
        void ctx.files
          .writeText(activeDraft.path, activeDraft.content, activeDraft.hash)
          .catch(() => undefined)
      }
    })
  }, [ctx.files, onRegisterFlush])

  const commitDocument = useCallback(
    (next: NotebookDocument): void => {
      docRef.current = next
      setDoc(next)
      const serialized = serializeNotebook(next)
      const currentDraft = draftRef.current
      if (currentDraft && currentDraft.content !== serialized) {
        currentDraft.content = serialized
        scheduleAutosave()
      }
    },
    [scheduleAutosave]
  )

  const updateDocumentLocal = useCallback(
    (updater: (current: NotebookDocument) => NotebookDocument): void => {
      const current = docRef.current
      if (!current) return
      const next = updater(current)
      docRef.current = next
      setDoc(next)
    },
    []
  )

  // Initial `.ipynb` load via ctx.files.readText
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setParseError(null)
    setLoadError(null)

    void ctx.files
      .readText(filePath)
      .then((loaded) => {
        if (cancelled) return
        draftRef.current = {
          path: filePath,
          content: loaded.content,
          savedContent: loaded.content,
          hash: loaded.hash
        }
        try {
          const parsed = parseNotebook(loaded.content)
          docRef.current = parsed
          setDoc(parsed)
          setActiveCellId(parsed.cells[0]?.id ?? null)
          setSaveStatus('Saved')
        } catch (cause: unknown) {
          setParseError(cause instanceof Error ? cause.message : String(cause))
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setLoadError(cause instanceof Error ? cause.message : String(cause))
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [ctx.files, filePath])

  // External file change handling
  useEffect(() => {
    return ctx.onExternalChange?.(() => {
      const activeDraft = draftRef.current
      if (disposedRef.current || !activeDraft) return
      void ctx.files
        .readText(filePath)
        .then((latest) => {
          if (disposedRef.current || draftRef.current !== activeDraft) return
          if (latest.hash === activeDraft.hash) return
          if (!isDirty(activeDraft)) {
            activeDraft.content = latest.content
            activeDraft.savedContent = latest.content
            activeDraft.hash = latest.hash
            try {
              const parsed = parseNotebook(latest.content)
              docRef.current = parsed
              setDoc(parsed)
              setParseError(null)
              setConflict(null)
              setSaveError(null)
              setSaveStatus('Saved')
            } catch (cause: unknown) {
              setParseError(cause instanceof Error ? cause.message : String(cause))
            }
          } else {
            setConflict({
              diskContent: latest.content,
              diskHash: latest.hash,
              diskMtimeMs: latest.mtimeMs
            })
            setSaveError('This notebook changed on disk while you were editing it.')
          }
        })
        .catch(() => undefined)
    })
  }, [ctx, filePath])

  // Theme & textScale host subscriptions
  useEffect(() => {
    return ctx.onThemeChange?.((next) => setThemeState(next))
  }, [ctx])

  useEffect(() => {
    return ctx.onTextScaleChange?.((next) => setTextScale(clampReadingScale(next)))
  }, [ctx])

  // Global Cmd/Ctrl+S + Escape for menu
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
      if (menuOpen && menuHostRef.current && !menuHostRef.current.contains(event.target as Node)) {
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

  // Discover existing Python environments, current selection, and kernel status
  const refreshEnvironmentState = useCallback(async (): Promise<{
    environments: PythonEnvironment[]
    selectedEnv: PythonEnvironment | null
    kernelStatus: NotebookKernelStatus
  }> => {
    const [discovered, selection, status] = await Promise.all([
      ctx.rpc.call<NotebookEnvDiscoveryResult>('env.discover'),
      ctx.rpc.call<NotebookEnvSelection>('env.getSelection', { relPath: filePath }),
      ctx.rpc.call<NotebookKernelStatus>('kernel.status', { relPath: filePath })
    ])
    const listed = discovered?.environments ?? []
    const bound = selection?.environment ?? null
    const resolvedSelected = bound
      ? (listed.find((item) => item.pythonPath === bound.pythonPath) ?? bound)
      : null
    if (!disposedRef.current) {
      setEnvironments(listed)
      setSelectedEnvRecord(resolvedSelected)
      setKernelStatus(status)
      setEnvsLoaded(true)
    }
    return {
      environments: listed,
      selectedEnv: resolvedSelected,
      kernelStatus: status
    }
  }, [ctx.rpc, filePath])

  useEffect(() => {
    let cancelled = false
    setGateMessage(null)
    setErrorMessage(null)

    void refreshEnvironmentState().catch((cause: unknown) => {
      if (!cancelled) {
        setEnvsLoaded(true)
        setErrorMessage(cause instanceof Error ? cause.message : String(cause))
      }
    })

    return () => {
      cancelled = true
    }
  }, [refreshEnvironmentState])

  // Subscribe to backend streaming notebook events via ctx.rpc.onEvent
  useEffect(() => {
    return ctx.rpc.onEvent((extEvent) => {
      if (extEvent.event !== NOTEBOOK_EVENT_NAME) return
      const event = extEvent.payload as NotebookRunEvent | undefined
      if (!event || event.notebookPath !== filePath) return

      switch (event.kind) {
        case 'status':
        case 'cell-queued':
          setKernelStatus(event.status)
          break

        case 'cell-started':
          setKernelStatus(event.status)
          updateDocumentLocal((current) => ({
            ...current,
            cells: current.cells.map((cell) =>
              cell.id === event.cellId ? { ...cell, outputs: [] } : cell
            )
          }))
          break

        case 'cell-output':
          updateDocumentLocal((current) => ({
            ...current,
            cells: current.cells.map((cell) =>
              cell.id === event.cellId
                ? { ...cell, outputs: appendCellOutput(cell.outputs, event.output) }
                : cell
            )
          }))
          break

        case 'cell-done': {
          setKernelStatus(event.status)
          if (!event.ok || event.interrupted) {
            runAllTokenRef.current += 1
          }
          const current = docRef.current
          if (!current) break
          const next: NotebookDocument = {
            ...current,
            cells: current.cells.map((cell) =>
              cell.id === event.cellId
                ? {
                    ...cell,
                    execution_count:
                      event.executionCount > 0 ? event.executionCount : cell.execution_count
                  }
                : cell
            )
          }
          commitDocument(next)
          if (event.error && !event.interrupted) {
            setErrorMessage(event.error)
          }
          break
        }
      }
    })
  }, [commitDocument, ctx.rpc, filePath, updateDocumentLocal])

  // Ask-about-this selection quoting for CodeMirror cells, rendered markdown, and cell outputs
  const buildCellQuote = useCallback(
    (
      cellId: string | null,
      source: 'code' | 'editor',
      part: 'source' | 'output',
      text: string,
      lineStart?: number,
      lineEnd?: number
    ): ChatQuote => {
      const cellNumber = (docRef.current?.cells.findIndex((c) => c.id === cellId) ?? -1) + 1
      return {
        text,
        source,
        filePath,
        ...(lineStart !== undefined ? { lineStart } : {}),
        ...(lineEnd !== undefined ? { lineEnd } : {}),
        meta: { cellNumber, part }
      }
    },
    [filePath]
  )

  const handleCellEditorSelection = useCallback(
    (cellId: string, source: 'code' | 'editor', selection: CellTextSelection | null): void => {
      if (!selection) {
        setAskOffer(null)
        return
      }
      setAskOffer({
        quote: buildCellQuote(
          cellId,
          source,
          'source',
          selection.text,
          selection.lineStart,
          selection.lineEnd
        ),
        x: selection.x,
        y: selection.y,
        onAttach: selection.collapse
      })
    },
    [buildCellQuote]
  )

  useEffect(() => {
    const toElement = (node: Node): Element | null =>
      node instanceof Element ? node : node.parentElement
    const rendered = '.nb-markdown-preview, .nb-outputs'
    const onMouseUp = (event: MouseEvent): void => {
      if ((event.target as Element | null)?.closest?.('.ask-about, .nb-cell-editor')) return
      const selection = window.getSelection()
      const text = quoteSelectionText(selection).trim()
      if (!selection || !text) {
        setAskOffer(null)
        return
      }
      const range = selection.getRangeAt(0)
      const region = toElement(range.startContainer)?.closest(rendered)
      const endRegion = toElement(range.endContainer)?.closest(rendered)
      const box = range.getBoundingClientRect()
      if (
        !region ||
        region !== endRegion ||
        !rootRef.current?.contains(region) ||
        (!box.width && !box.height)
      ) {
        setAskOffer(null)
        return
      }
      const cellId = region.closest('[data-cell-id]')?.getAttribute('data-cell-id') ?? null
      const quote = region.matches('.nb-outputs')
        ? buildCellQuote(cellId, 'code', 'output', text)
        : buildCellQuote(cellId, 'editor', 'source', text)
      setAskOffer({
        quote,
        x: box.left + box.width / 2,
        y: Math.max(60, box.top),
        onAttach: () => window.getSelection()?.removeAllRanges()
      })
    }

    document.addEventListener('mouseup', onMouseUp)
    return () => {
      document.removeEventListener('mouseup', onMouseUp)
    }
  }, [buildCellQuote])

  const selectedEnv = useMemo((): PythonEnvironment | null => {
    if (!selectedEnvRecord) return null
    return (
      environments.find((item) => item.pythonPath === selectedEnvRecord.pythonPath) ??
      selectedEnvRecord
    )
  }, [selectedEnvRecord, environments])

  const readyEnvs = useMemo(
    () => environments.filter((env) => env.status === 'ready'),
    [environments]
  )

  const openEnvGatePrompt = useCallback((env: PythonEnvironment | null): void => {
    if (!env) {
      setGateMessage(
        'Select an existing Python 3 environment (or enter a custom interpreter path) before running cells.'
      )
    } else {
      setGateMessage(
        `Selected interpreter "${env.name}" is ${env.status}. Choose another existing Python 3 environment.`
      )
    }
    setPickerOpen(true)
  }, [])

  const ensureReadyEnv = useCallback((): boolean => {
    if (selectedEnv && selectedEnv.status === 'ready') {
      return true
    }
    openEnvGatePrompt(selectedEnv)
    void refreshEnvironmentState().catch(() => undefined)
    return false
  }, [selectedEnv, openEnvGatePrompt, refreshEnvironmentState])

  const handleRunFailure = useCallback(
    async (cause: unknown): Promise<void> => {
      setErrorMessage(cause instanceof Error ? cause.message : String(cause))
      try {
        const refreshed = await refreshEnvironmentState()
        if (!refreshed.selectedEnv || refreshed.selectedEnv.status !== 'ready') {
          openEnvGatePrompt(refreshed.selectedEnv)
        }
      } catch {
        // Keep original error visible.
      }
    },
    [openEnvGatePrompt, refreshEnvironmentState]
  )

  const handleSelectEnv = useCallback(
    async (pythonPath: string): Promise<void> => {
      runAllTokenRef.current += 1
      setBusyAction('select')
      setErrorMessage(null)
      try {
        const res = await ctx.rpc.call<{
          environment: PythonEnvironment | null
          status: NotebookKernelStatus
        }>('env.select', { relPath: filePath, pythonPath })
        setKernelStatus(res.status)
        setSelectedEnvRecord(res.environment)
        setPickerOpen(false)
        setGateMessage(null)
      } catch (cause: unknown) {
        setErrorMessage(cause instanceof Error ? cause.message : String(cause))
      } finally {
        setBusyAction(null)
      }
    },
    [ctx.rpc, filePath]
  )

  const handleAddCustomPath = useCallback(
    async (pythonPath: string): Promise<void> => {
      const added = await ctx.rpc.call<{ environment: PythonEnvironment }>('env.addCustom', {
        pythonPath
      })
      const selected = await ctx.rpc.call<{
        environment: PythonEnvironment | null
        status: NotebookKernelStatus
      }>('env.select', { relPath: filePath, pythonPath: added.environment.pythonPath })
      const discovered = await ctx.rpc.call<NotebookEnvDiscoveryResult>('env.discover')
      setEnvironments(discovered.environments)
      setSelectedEnvRecord(selected.environment ?? added.environment)
      setKernelStatus(selected.status)
      setPickerOpen(false)
      setGateMessage(null)
      setErrorMessage(null)
    },
    [ctx.rpc, filePath]
  )

  const handleRemoveCustomEnv = useCallback(
    async (pythonPath: string): Promise<void> => {
      setBusyAction('remove')
      setErrorMessage(null)
      try {
        await ctx.rpc.call('env.removeCustom', { pythonPath })
        await refreshEnvironmentState()
      } catch (cause: unknown) {
        setErrorMessage(cause instanceof Error ? cause.message : String(cause))
      } finally {
        setBusyAction(null)
      }
    },
    [ctx.rpc, refreshEnvironmentState]
  )

  const handleRunCell = useCallback(
    async (cellId: string, advance = false): Promise<void> => {
      if (!ensureReadyEnv()) return
      const current = docRef.current
      if (!current) return
      const index = current.cells.findIndex((cell) => cell.id === cellId)
      if (index < 0) return
      const cell = current.cells[index]!
      if (cell.cell_type !== 'code') return

      setErrorMessage(null)
      try {
        const nextStatus = await ctx.rpc.call<NotebookKernelStatus>('kernel.runCell', {
          relPath: filePath,
          cellId: cell.id,
          code: cell.source
        })
        setKernelStatus(nextStatus)
      } catch (cause: unknown) {
        await handleRunFailure(cause)
        return
      }

      if (advance) {
        const latest = docRef.current
        if (!latest) return
        const latestIndex = latest.cells.findIndex((item) => item.id === cellId)
        const nextCell = latest.cells[latestIndex + 1]
        if (nextCell) {
          setActiveCellId(nextCell.id)
          setFocusCellId(nextCell.id)
        } else {
          const added = createCell('code')
          commitDocument({ ...latest, cells: [...latest.cells, added] })
          setActiveCellId(added.id)
          setFocusCellId(added.id)
        }
      }
    },
    [commitDocument, ctx.rpc, ensureReadyEnv, filePath, handleRunFailure]
  )

  const handleRunAll = useCallback(async (): Promise<void> => {
    if (!ensureReadyEnv()) return
    const current = docRef.current
    if (!current) return
    const codeCells = current.cells.filter((cell) => cell.cell_type === 'code')
    if (codeCells.length === 0) return

    const runToken = ++runAllTokenRef.current
    setErrorMessage(null)
    for (const cell of codeCells) {
      if (runAllTokenRef.current !== runToken) break
      try {
        const nextStatus = await ctx.rpc.call<NotebookKernelStatus>('kernel.runCell', {
          relPath: filePath,
          cellId: cell.id,
          code: cell.source
        })
        setKernelStatus(nextStatus)
        if (runAllTokenRef.current !== runToken || nextStatus.state === 'error') break
      } catch (cause: unknown) {
        await handleRunFailure(cause)
        break
      }
    }
  }, [ctx.rpc, ensureReadyEnv, filePath, handleRunFailure])

  const handleInterrupt = useCallback(async (): Promise<void> => {
    runAllTokenRef.current += 1
    setErrorMessage(null)
    try {
      const nextStatus = await ctx.rpc.call<NotebookKernelStatus>('kernel.interrupt', {
        relPath: filePath
      })
      setKernelStatus(nextStatus)
    } catch (cause: unknown) {
      setErrorMessage(cause instanceof Error ? cause.message : String(cause))
    }
  }, [ctx.rpc, filePath])

  const handleRestart = useCallback(async (): Promise<void> => {
    runAllTokenRef.current += 1
    setErrorMessage(null)
    try {
      const nextStatus = await ctx.rpc.call<NotebookKernelStatus>('kernel.restart', {
        relPath: filePath
      })
      setKernelStatus(nextStatus)
    } catch (cause: unknown) {
      setErrorMessage(cause instanceof Error ? cause.message : String(cause))
    }
  }, [ctx.rpc, filePath])

  const handleShutdown = useCallback(async (): Promise<void> => {
    runAllTokenRef.current += 1
    setErrorMessage(null)
    try {
      const nextStatus = await ctx.rpc.call<NotebookKernelStatus>('kernel.shutdown', {
        relPath: filePath
      })
      setKernelStatus(nextStatus)
    } catch (cause: unknown) {
      setErrorMessage(cause instanceof Error ? cause.message : String(cause))
    }
  }, [ctx.rpc, filePath])

  const handleClearAllOutputs = useCallback((): void => {
    const current = docRef.current
    if (!current) return
    commitDocument({
      ...current,
      cells: current.cells.map((cell) =>
        cell.cell_type === 'code' ? { ...cell, outputs: [], execution_count: null } : cell
      )
    })
  }, [commitDocument])

  const handleSourceChange = useCallback(
    (cellId: string, nextSource: string): void => {
      const current = docRef.current
      if (!current) return
      commitDocument({
        ...current,
        cells: current.cells.map((cell) =>
          cell.id === cellId ? { ...cell, source: nextSource } : cell
        )
      })
    },
    [commitDocument]
  )

  const handleAddCell = useCallback(
    (cellType: NotebookCellType, insertAfterIndex?: number): void => {
      const current = docRef.current
      if (!current) return
      const created = createCell(cellType)
      const cells = [...current.cells]
      if (
        insertAfterIndex !== undefined &&
        insertAfterIndex >= 0 &&
        insertAfterIndex < cells.length
      ) {
        cells.splice(insertAfterIndex + 1, 0, created)
      } else {
        cells.push(created)
      }
      commitDocument({ ...current, cells })
      setActiveCellId(created.id)
      setFocusCellId(created.id)
      if (cellType === 'markdown') {
        setEditingMarkdownIds((prev) => new Set(prev).add(created.id))
      }
    },
    [commitDocument]
  )

  const handleMoveCell = useCallback(
    (index: number, delta: -1 | 1): void => {
      const current = docRef.current
      if (!current) return
      const targetIndex = index + delta
      if (targetIndex < 0 || targetIndex >= current.cells.length) return
      const cells = [...current.cells]
      const moved = cells[index]!
      cells[index] = cells[targetIndex]!
      cells[targetIndex] = moved
      commitDocument({ ...current, cells })
      setActiveCellId(moved.id)
    },
    [commitDocument]
  )

  const handleClearCellOutput = useCallback(
    (cellId: string): void => {
      const current = docRef.current
      if (!current) return
      commitDocument({
        ...current,
        cells: current.cells.map((cell) =>
          cell.id === cellId ? { ...cell, outputs: [], execution_count: null } : cell
        )
      })
    },
    [commitDocument]
  )

  const handleDeleteCell = useCallback(
    (cellId: string): void => {
      const current = docRef.current
      if (!current) return
      const idx = current.cells.findIndex((cell) => cell.id === cellId)
      if (idx < 0) return
      const cells = current.cells.filter((cell) => cell.id !== cellId)
      commitDocument({ ...current, cells })
      setEditingMarkdownIds((prev) => {
        if (!prev.has(cellId)) return prev
        const next = new Set(prev)
        next.delete(cellId)
        return next
      })
      const fallback = cells[Math.min(idx, cells.length - 1)]
      setActiveCellId(fallback?.id ?? null)
    },
    [commitDocument]
  )

  const handleStartEditMarkdown = useCallback((cellId: string): void => {
    setAskOffer(null)
    setActiveCellId(cellId)
    setEditingMarkdownIds((prev) => new Set(prev).add(cellId))
  }, [])

  const handleFinishEditMarkdown = useCallback((cellId: string, advance = false): void => {
    setEditingMarkdownIds((prev) => {
      if (!prev.has(cellId)) return prev
      const next = new Set(prev)
      next.delete(cellId)
      return next
    })
    if (advance && docRef.current) {
      const idx = docRef.current.cells.findIndex((cell) => cell.id === cellId)
      const nextCell = docRef.current.cells[idx + 1]
      if (nextCell) {
        setActiveCellId(nextCell.id)
        if (nextCell.cell_type === 'code') {
          setFocusCellId(nextCell.id)
        }
      }
    }
  }, [])

  const resolveConflict = useCallback(
    (keepLocal: boolean): void => {
      const activeConflict = conflictRef.current
      const activeDraft = draftRef.current
      if (!activeConflict || !activeDraft) return
      if (keepLocal) {
        activeDraft.hash = activeConflict.diskHash
        setConflict(null)
        setSaveError(null)
        void flush(true)
        return
      }
      activeDraft.content = activeConflict.diskContent
      activeDraft.savedContent = activeConflict.diskContent
      activeDraft.hash = activeConflict.diskHash
      try {
        const parsed = parseNotebook(activeConflict.diskContent)
        docRef.current = parsed
        setDoc(parsed)
        setParseError(null)
      } catch (cause: unknown) {
        setParseError(cause instanceof Error ? cause.message : String(cause))
      }
      setConflict(null)
      setSaveError(null)
      setSaveStatus('Saved')
    },
    [flush]
  )

  const applyScale = useCallback(
    (next: number): void => {
      const clamped = clampReadingScale(next)
      setTextScale(clamped)
      ctx.onUpdateTextScale?.(clamped)
    },
    [ctx]
  )

  const commitScaleInput = useCallback((): void => {
    const parsed = parseReadingPercent(scaleInput)
    setEditingScale(false)
    if (parsed !== null && parsed !== textScale) {
      applyScale(parsed)
    }
  }, [applyScale, scaleInput, textScale])

  const hasOutputs = Boolean(doc?.cells.some((cell) => cell.outputs.length > 0))
  const queuedSet = new Set(kernelStatus?.queuedCellIds ?? [])
  const activeCellIndex = doc ? doc.cells.findIndex((cell) => cell.id === activeCellId) : -1
  const needsEnvBanner = envsLoaded && (!selectedEnv || selectedEnv.status !== 'ready')

  return (
    <div
      className="pnb-page writing-page"
      data-layout="wide"
      style={{ '--reading-scale': String(textScale) } as React.CSSProperties}
    >
      <div className="writing-page-heading">
        <h1 className="writing-file-title" title={filePath}>
          {fileName}
        </h1>
        {saveStatus && (
          <span className="meta workspace-save-status" role="status">
            {saveStatus}
          </span>
        )}
        <div className="workspace-menu-host" ref={menuHostRef}>
          <button
            type="button"
            className={`workspace-menu-trigger${menuOpen ? ' open' : ''}`}
            aria-label="Notebook options"
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            onClick={() => setMenuOpen((o) => !o)}
          >
            <Icon name="more" size={16} />
          </button>
          {menuOpen && (
            <div className="workspace-options-panel" role="menu">
              <div className="workspace-menu-heading">Notebook options</div>
              <button
                type="button"
                className="workspace-menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false)
                  void flush()
                }}
              >
                <span>Save now</span>
                <span className="workspace-menu-hint">⌘S</span>
              </button>
              <button
                type="button"
                className="workspace-menu-item"
                role="menuitem"
                disabled={!kernelStatus || kernelStatus.state === 'stopped'}
                onClick={() => {
                  setMenuOpen(false)
                  void handleShutdown()
                }}
              >
                <span>Shutdown kernel</span>
              </button>
              {ctx.onRevealInFinder && (
                <button
                  type="button"
                  className="workspace-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false)
                    ctx.onRevealInFinder?.()
                  }}
                >
                  <span>Reveal in Finder</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {saveError && (
        <div className="writing-error" role="alert">
          <span>{saveError}</span>
          {!conflict && draftRef.current && (
            <button type="button" className="pnb-btn secondary" onClick={() => void flush()}>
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
              className="pnb-btn secondary"
              onClick={() => resolveConflict(true)}
            >
              Keep my edits
            </button>
            <button type="button" className="pnb-btn" onClick={() => resolveConflict(false)}>
              Reload from disk
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="pnb-loading">Opening notebook…</div>
      ) : loadError || parseError || !doc ? (
        <div className="writing-file-view">
          <div className="writing-file-card">
            <Icon name="warning" size={24} />
            <h2>Unable to open notebook</h2>
            <p>{loadError || parseError || 'This file is not a valid Jupyter notebook (.ipynb).'}</p>
          </div>
        </div>
      ) : (
        <div className="nb-root" data-notebook-path={filePath} ref={rootRef}>
          <NotebookToolbar
            environments={environments}
            selectedEnv={selectedEnv}
            kernelStatus={kernelStatus}
            pickerOpen={pickerOpen}
            gateMessage={gateMessage}
            busyAction={busyAction}
            hasOutputs={hasOutputs}
            onTogglePicker={() => {
              setGateMessage(null)
              setPickerOpen((open) => {
                const next = !open
                if (next) void refreshEnvironmentState().catch(() => undefined)
                return next
              })
            }}
            onClosePicker={() => {
              setGateMessage(null)
              setPickerOpen(false)
            }}
            onRefreshEnvs={() => void refreshEnvironmentState().catch(() => undefined)}
            onSelectEnv={(pythonPath) => void handleSelectEnv(pythonPath)}
            onAddCustomPath={handleAddCustomPath}
            onRemoveCustomEnv={(pythonPath) => void handleRemoveCustomEnv(pythonPath)}
            onRunAll={() => void handleRunAll()}
            onInterrupt={() => void handleInterrupt()}
            onRestart={() => void handleRestart()}
            onClearOutputs={handleClearAllOutputs}
            onAddCell={(cellType) => handleAddCell(cellType, activeCellIndex)}
          />

          <div className="nb-scroll">
            <div className="nb-canvas">
              {needsEnvBanner && (
                <div className="nb-env-banner" role="status" data-testid="env-prompt-banner">
                  <div className="nb-env-banner-text">
                    <span className="nb-env-banner-title">
                      {selectedEnv
                        ? `Selected Python interpreter "${selectedEnv.name}" is ${selectedEnv.status}`
                        : 'Select an existing Python 3 environment to run cells'}
                    </span>
                    <span className="nb-env-banner-sub">
                      {readyEnvs.length > 0
                        ? `Found ${readyEnvs.length} existing Python ${readyEnvs.length === 1 ? 'environment' : 'environments'} on this machine.`
                        : 'No Python 3 environments were auto-detected. Enter a custom Python executable or venv path.'}
                    </span>
                  </div>
                  <div className="nb-env-banner-actions">
                    {readyEnvs.slice(0, 2).map((env) => (
                      <button
                        key={env.pythonPath}
                        type="button"
                        className="pnb-btn secondary"
                        disabled={busyAction !== null}
                        onClick={() => void handleSelectEnv(env.pythonPath)}
                      >
                        Use {env.name} (Py {env.pythonVersion})
                      </button>
                    ))}
                    <button
                      type="button"
                      className="pnb-btn"
                      onClick={() => setPickerOpen(true)}
                    >
                      Choose Environment…
                    </button>
                  </div>
                </div>
              )}

              {errorMessage && (
                <div className="nb-error-bar" role="alert">
                  <span>{errorMessage}</span>
                  <button
                    type="button"
                    className="pnb-btn ghost"
                    onClick={() => setErrorMessage(null)}
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {doc.cells.length === 0 ? (
                <div className="nb-empty-cells">
                  This notebook has no cells yet. Add a Code or Markdown cell below.
                </div>
              ) : (
                <div className="nb-cells">
                  {doc.cells.map((cell: NotebookCellModel, index: number) => (
                    <NotebookCell
                      key={cell.id}
                      cell={cell}
                      index={index}
                      totalCells={doc.cells.length}
                      active={activeCellId === cell.id}
                      running={kernelStatus?.runningCellId === cell.id}
                      queued={queuedSet.has(cell.id)}
                      editingMarkdown={editingMarkdownIds.has(cell.id)}
                      autoFocusEditor={focusCellId === cell.id}
                      themeState={themeState}
                      textScale={textScale}
                      onSelect={() => {
                        setActiveCellId(cell.id)
                        setFocusCellId((current) => (current === cell.id ? null : current))
                      }}
                      onSourceChange={(nextSource) => handleSourceChange(cell.id, nextSource)}
                      onRun={() => void handleRunCell(cell.id, false)}
                      onRunAdvance={() => void handleRunCell(cell.id, true)}
                      onStop={() => void handleInterrupt()}
                      onSave={() => void flush()}
                      onStartEditMarkdown={() => handleStartEditMarkdown(cell.id)}
                      onFinishEditMarkdown={(advance) =>
                        handleFinishEditMarkdown(cell.id, advance)
                      }
                      onMoveUp={() => handleMoveCell(index, -1)}
                      onMoveDown={() => handleMoveCell(index, 1)}
                      onInsertBelow={(cellType) => handleAddCell(cellType, index)}
                      onClearOutput={() => handleClearCellOutput(cell.id)}
                      onDelete={() => handleDeleteCell(cell.id)}
                      onTextSelection={(selection) =>
                        handleCellEditorSelection(
                          cell.id,
                          cell.cell_type === 'code' ? 'code' : 'editor',
                          selection
                        )
                      }
                    />
                  ))}
                </div>
              )}

              <div className="nb-bottom-actions">
                <button
                  type="button"
                  className="pnb-btn secondary"
                  onClick={() => handleAddCell('code')}
                >
                  <Icon name="plus" size={13} />
                  <span>Add Code Cell</span>
                </button>
                <button
                  type="button"
                  className="pnb-btn secondary"
                  onClick={() => handleAddCell('markdown')}
                >
                  <Icon name="plus" size={13} />
                  <span>Add Markdown Cell</span>
                </button>
              </div>
            </div>
          </div>

          <div className="reading-size-strip">
            <div
              className="reading-size"
              role="group"
              aria-label="Text size"
              onMouseDown={(event) => {
                if (!(event.target instanceof HTMLInputElement)) {
                  event.preventDefault()
                }
              }}
            >
              <button
                type="button"
                className="reading-size-larger"
                aria-label="Larger text"
                title="Larger text"
                disabled={!canStepReadingScale(textScale, 1)}
                onClick={() => applyScale(stepReadingScale(textScale, 1))}
              >
                A<span aria-hidden="true">+</span>
              </button>
              {editingScale ? (
                <input
                  ref={scaleFieldRef}
                  type="text"
                  inputMode="numeric"
                  maxLength={5}
                  className="reading-size-field"
                  aria-label="Text size in percent, from 50 to 200"
                  value={scaleInput}
                  autoFocus
                  onChange={(e) => setScaleInput(e.target.value)}
                  onBlur={commitScaleInput}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      commitScaleInput()
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      setEditingScale(false)
                    }
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="reading-size-value"
                  title="Type a text size"
                  aria-label={`Text size ${formatReadingScale(textScale)}. Press to type a size`}
                  onClick={() => {
                    setScaleInput(String(Math.round(textScale * 100)))
                    setEditingScale(true)
                  }}
                >
                  {formatReadingScale(textScale)}
                </button>
              )}
              <button
                type="button"
                className="reading-size-smaller"
                aria-label="Smaller text"
                title="Smaller text"
                disabled={!canStepReadingScale(textScale, -1)}
                onClick={() => applyScale(stepReadingScale(textScale, -1))}
              >
                A<span aria-hidden="true">−</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {askOffer && (
        <button
          type="button"
          className="ask-about"
          style={{
            left: `${Math.min(Math.max(askOffer.x, 72), Math.max(72, window.innerWidth - 72))}px`,
            top: `${Math.max(52, askOffer.y)}px`
          }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            const current = askOffer
            setAskOffer(null)
            current.onAttach?.()
            ctx.chat.askAbout(current.quote)
          }}
        >
          Ask about this
        </button>
      )}
    </div>
  )
}
