import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import type {
  BundledPythonStatus,
  ChatQuote,
  ChatQuoteCell,
  NotebookCell as NotebookCellModel,
  NotebookCellType,
  NotebookDocument,
  NotebookKernelStatus,
  NotebookOutput,
  VenvRecord
} from '@shared/types'
import { createCell, parseNotebook, serializeNotebook } from '../../core/notebook'
import { quoteSelectionText } from '../../core/quote-selection'
import ActionButton, { Icon } from '../components/ActionButton'
import type { FloatingAskOffer } from '../workspace/AskOfferButton'
import type { CellTextSelection } from './CellCodeEditor'
import { CreateVenvDialog } from './CreateVenvDialog'
import { NotebookCell } from './NotebookCell'
import { NotebookToolbar } from './NotebookToolbar'

function appendCellOutput(outputs: NotebookOutput[], next: NotebookOutput): NotebookOutput[] {
  if (next.output_type === 'stream' && outputs.length > 0) {
    const previous = outputs[outputs.length - 1]
    if (previous && previous.output_type === 'stream' && previous.name === next.name) {
      return [
        ...outputs.slice(0, -1),
        { ...previous, text: previous.text + next.text }
      ]
    }
  }
  return [...outputs, next]
}

function parseInitialDocument(raw: string): { doc: NotebookDocument | null; error: string | null } {
  try {
    return { doc: parseNotebook(raw), error: null }
  } catch (cause: unknown) {
    return {
      doc: null,
      error: cause instanceof Error ? cause.message : String(cause)
    }
  }
}

export interface NotebookViewProps {
  vaultPath: string
  filePath: string
  initialContent: string
  textScale: number
  isInContext: boolean
  onChange: (serialized: string) => void
  onSave: () => void
  onOffer: (offer: FloatingAskOffer | null) => void
}

/**
 * Interactive Jupyter-style `.ipynb` notebook workspace with mandatory Python virtual environment
 * binding/creation gate, persistent kernel execution, rich outputs, and seamless autosave serialization.
 */
export function NotebookView({
  vaultPath,
  filePath,
  initialContent,
  textScale,
  isInContext,
  onChange,
  onSave,
  onOffer
}: NotebookViewProps): JSX.Element {
  const parsedInitial = useMemo(() => parseInitialDocument(initialContent), [initialContent])
  const [doc, setDoc] = useState<NotebookDocument | null>(parsedInitial.doc)
  const parseError = parsedInitial.error

  const [venvs, setVenvs] = useState<VenvRecord[]>([])
  const [boundVenvRecord, setBoundVenvRecord] = useState<VenvRecord | null>(null)
  const [bundledStatus, setBundledStatus] = useState<BundledPythonStatus | null>(null)
  const [kernelStatus, setKernelStatus] = useState<NotebookKernelStatus | null>(null)

  const [activeCellId, setActiveCellId] = useState<string | null>(
    () => parsedInitial.doc?.cells[0]?.id ?? null
  )
  const [focusCellId, setFocusCellId] = useState<string | null>(null)
  const [editingMarkdownIds, setEditingMarkdownIds] = useState<Set<string>>(() => new Set())

  const [venvPickerOpen, setVenvPickerOpen] = useState(false)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const [venvGateMessage, setVenvGateMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)

  const docRef = useRef<NotebookDocument | null>(doc)
  docRef.current = doc
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const filePathRef = useRef(filePath)
  filePathRef.current = filePath
  const offerRef = useRef({ onOffer, isInContext })
  offerRef.current = { onOffer, isInContext }
  const rootRef = useRef<HTMLDivElement>(null)
  const runAllTokenRef = useRef(0)

  const commitDocument = useCallback((next: NotebookDocument): void => {
    docRef.current = next
    setDoc(next)
    onChangeRef.current(serializeNotebook(next))
  }, [])

  const updateDocumentLocal = useCallback((updater: (current: NotebookDocument) => NotebookDocument): void => {
    const current = docRef.current
    if (!current) return
    const next = updater(current)
    docRef.current = next
    setDoc(next)
  }, [])

  const refreshEnvironmentState = useCallback(async (): Promise<{
    venvs: VenvRecord[]
    boundVenv: VenvRecord | null
    bundledStatus: BundledPythonStatus
    kernelStatus: NotebookKernelStatus
  }> => {
    const [listed, bound, bundled, status] = await Promise.all([
      window.piframe.venvs.list(),
      window.piframe.notebook.getVenv(filePath),
      window.piframe.venvs.bundledStatus(),
      window.piframe.notebook.getStatus(filePath)
    ])
    setVenvs(listed)
    setBoundVenvRecord(bound)
    setBundledStatus(bundled)
    setKernelStatus(status)
    const resolvedBound = bound
      ? (listed.find((item) => item.path === bound.path) ?? bound)
      : null
    return {
      venvs: listed,
      boundVenv: resolvedBound,
      bundledStatus: bundled,
      kernelStatus: status
    }
  }, [filePath])

  // Load venv list, bound notebook venv, bundled python status, and live kernel status.
  useEffect(() => {
    let cancelled = false
    setVenvGateMessage(null)
    setErrorMessage(null)

    void refreshEnvironmentState().catch((cause: unknown) => {
      if (!cancelled) {
        setErrorMessage(cause instanceof Error ? cause.message : String(cause))
      }
    })

    return () => {
      cancelled = true
    }
  }, [refreshEnvironmentState])

  // Subscribe to streaming kernel and cell execution events for this notebook.
  useEffect(() => {
    const offEvent = window.piframe.notebook.onEvent((event) => {
      if (event.notebookPath !== filePathRef.current) return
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
              cell.id === event.cellId
                ? { ...cell, outputs: [] }
                : cell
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
    return offEvent
  }, [commitDocument, updateDocumentLocal])

  const cellQuote = useCallback(
    (cellId: string | null, source: 'code' | 'editor', part: ChatQuoteCell['part'], text: string): ChatQuote => ({
      text,
      source,
      filePath: filePathRef.current,
      isPrivateFile: !offerRef.current.isInContext,
      cell: { number: (docRef.current?.cells.findIndex((cell) => cell.id === cellId) ?? -1) + 1, part }
    }),
    []
  )

  const offerCellEditorQuote = useCallback(
    (cellId: string, source: 'code' | 'editor', selection: CellTextSelection | null): void => {
      if (!selection) {
        offerRef.current.onOffer(null)
        return
      }
      offerRef.current.onOffer({
        quote: {
          ...cellQuote(cellId, source, 'source', selection.text),
          lineStart: selection.lineStart,
          lineEnd: selection.lineEnd
        },
        x: selection.x,
        y: selection.y,
        onAttach: selection.collapse
      })
    },
    [cellQuote]
  )

  // "Ask about this" for text selected in rendered Markdown cells and cell outputs; cell editors report their own.
  useEffect(() => {
    const toElement = (node: Node): Element | null => (node instanceof Element ? node : node.parentElement)
    const rendered = '.nb-markdown-preview, .nb-outputs'
    const onMouseUp = (event: MouseEvent): void => {
      if ((event.target as Element | null)?.closest?.('.ask-about, .nb-cell-editor')) return
      const selection = window.getSelection()
      const text = quoteSelectionText(selection).trim()
      if (!selection || !text) {
        offerRef.current.onOffer(null)
        return
      }
      const range = selection.getRangeAt(0)
      const region = toElement(range.startContainer)?.closest(rendered)
      const endRegion = toElement(range.endContainer)?.closest(rendered)
      const box = range.getBoundingClientRect()
      if (!region || region !== endRegion || !rootRef.current?.contains(region) || (!box.width && !box.height)) {
        offerRef.current.onOffer(null)
        return
      }
      const cellId = region.closest('[data-cell-id]')?.getAttribute('data-cell-id') ?? null
      const quote = region.matches('.nb-outputs')
        ? cellQuote(cellId, 'code', 'output', text)
        : cellQuote(cellId, 'editor', 'source', text)
      offerRef.current.onOffer({
        quote,
        x: box.left + box.width / 2,
        y: Math.max(60, box.top),
        onAttach: () => window.getSelection()?.removeAllRanges()
      })
    }

    document.addEventListener('mouseup', onMouseUp)
    return () => {
      document.removeEventListener('mouseup', onMouseUp)
      offerRef.current.onOffer(null)
    }
  }, [cellQuote])

  const boundVenv = useMemo((): VenvRecord | null => {
    if (!boundVenvRecord) return null
    return venvs.find((item) => item.path === boundVenvRecord.path) ?? boundVenvRecord
  }, [boundVenvRecord, venvs])

  const openVenvGatePrompt = useCallback((venv: VenvRecord | null): void => {
    if (!venv) {
      setVenvGateMessage(
        'Select an existing Python virtual environment or create a new one before running cells.'
      )
    } else if (venv.status === 'needs-repair') {
      setVenvGateMessage(
        `Environment "${venv.name}" needs repair before running cells. Repair it or select another environment.`
      )
    } else {
      setVenvGateMessage(
        `Environment "${venv.name}" is ${venv.status}. Select another environment or create a new one.`
      )
    }
    setVenvPickerOpen(true)
  }, [])

  const ensureReadyVenv = useCallback((): boolean => {
    if (boundVenv && boundVenv.status === 'ready') {
      return true
    }
    openVenvGatePrompt(boundVenv)
    void refreshEnvironmentState().catch(() => undefined)
    return false
  }, [boundVenv, openVenvGatePrompt, refreshEnvironmentState])

  const handleRunFailure = useCallback(
    async (cause: unknown): Promise<void> => {
      setErrorMessage(cause instanceof Error ? cause.message : String(cause))
      try {
        const refreshed = await refreshEnvironmentState()
        if (!refreshed.boundVenv || refreshed.boundVenv.status !== 'ready') {
          openVenvGatePrompt(refreshed.boundVenv)
        }
      } catch {
        // Keep original run failure message visible.
      }
    },
    [openVenvGatePrompt, refreshEnvironmentState]
  )

  const handleSelectVenv = useCallback(
    async (venvPath: string): Promise<void> => {
      runAllTokenRef.current += 1
      const target = venvs.find((item) => item.path === venvPath) ?? null
      setBusyAction('select')
      setErrorMessage(null)
      try {
        const nextStatus = await window.piframe.notebook.setVenv(filePath, venvPath)
        setKernelStatus(nextStatus)
        const updatedBound = target ?? (await window.piframe.notebook.getVenv(filePath))
        setBoundVenvRecord(updatedBound)
        setVenvPickerOpen(false)
        if (updatedBound?.status === 'ready') {
          setVenvGateMessage(null)
        }
      } catch (cause: unknown) {
        setErrorMessage(cause instanceof Error ? cause.message : String(cause))
      } finally {
        setBusyAction(null)
      }
    },
    [filePath, venvs]
  )

  const handleCreatedVenv = useCallback(
    async (created: VenvRecord): Promise<void> => {
      runAllTokenRef.current += 1
      setCreateDialogOpen(false)
      setBusyAction('bind')
      setErrorMessage(null)
      try {
        const nextStatus = await window.piframe.notebook.setVenv(filePath, created.path)
        const listed = await window.piframe.venvs.list()
        const resolved = listed.find((item) => item.path === created.path) ?? created
        setVenvs(listed.some((item) => item.path === created.path) ? listed : [created, ...listed])
        setBoundVenvRecord(resolved)
        setKernelStatus(nextStatus)
        setVenvPickerOpen(false)
        setVenvGateMessage(null)
      } catch (cause: unknown) {
        setErrorMessage(cause instanceof Error ? cause.message : String(cause))
      } finally {
        setBusyAction(null)
      }
    },
    [filePath]
  )

  const handleLocateExistingVenv = useCallback(async (): Promise<void> => {
    setErrorMessage(null)
    try {
      const picked = await window.piframe.venvs.pickLocation(vaultPath)
      if (!picked) return
      setBusyAction('register')
      const registered = await window.piframe.venvs.registerExisting(picked)
      const listed = await window.piframe.venvs.list()
      setVenvs(listed.some((item) => item.path === registered.path) ? listed : [registered, ...listed])
      if (registered.status === 'ready') {
        runAllTokenRef.current += 1
        const nextStatus = await window.piframe.notebook.setVenv(filePath, registered.path)
        setBoundVenvRecord(registered)
        setKernelStatus(nextStatus)
        setVenvPickerOpen(false)
        setVenvGateMessage(null)
      } else {
        setErrorMessage(
          registered.statusMessage ||
            `Registered "${registered.name}", but its status is ${registered.status}.`
        )
      }
    } catch (cause: unknown) {
      setErrorMessage(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusyAction(null)
    }
  }, [filePath, vaultPath])

  const handleRepairVenv = useCallback(
    async (venvPath: string): Promise<void> => {
      setBusyAction('repair')
      setErrorMessage(null)
      try {
        const repaired = await window.piframe.venvs.repair(venvPath)
        const listed = await window.piframe.venvs.list()
        setVenvs(listed.some((item) => item.path === repaired.path) ? listed : [repaired, ...listed])
        if (boundVenvRecord?.path === repaired.path) {
          setBoundVenvRecord(repaired)
          if (repaired.status === 'ready') {
            setVenvGateMessage(null)
          }
        }
      } catch (cause: unknown) {
        setErrorMessage(cause instanceof Error ? cause.message : String(cause))
      } finally {
        setBusyAction(null)
      }
    },
    [boundVenvRecord]
  )

  const handleRemoveVenv = useCallback(
    async (venvPath: string): Promise<void> => {
      setBusyAction('remove')
      setErrorMessage(null)
      try {
        await window.piframe.venvs.remove(venvPath)
        const listed = await window.piframe.venvs.list()
        setVenvs(listed)
        if (boundVenvRecord?.path === venvPath) {
          runAllTokenRef.current += 1
          setBoundVenvRecord(null)
          const status = await window.piframe.notebook.getStatus(filePath)
          setKernelStatus(status)
        }
      } catch (cause: unknown) {
        setErrorMessage(cause instanceof Error ? cause.message : String(cause))
      } finally {
        setBusyAction(null)
      }
    },
    [boundVenvRecord, filePath]
  )

  const handleRunCell = useCallback(
    async (cellId: string, advance = false): Promise<void> => {
      if (!ensureReadyVenv()) return
      const current = docRef.current
      if (!current) return
      const index = current.cells.findIndex((cell) => cell.id === cellId)
      if (index < 0) return
      const cell = current.cells[index]!
      if (cell.cell_type !== 'code') return

      setErrorMessage(null)
      try {
        const nextStatus = await window.piframe.notebook.runCell({
          notebookPath: filePath,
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
    [commitDocument, ensureReadyVenv, filePath, handleRunFailure]
  )

  const handleRunAll = useCallback(async (): Promise<void> => {
    if (!ensureReadyVenv()) return
    const current = docRef.current
    if (!current) return
    const codeCells = current.cells.filter((cell) => cell.cell_type === 'code')
    if (codeCells.length === 0) return

    const runToken = ++runAllTokenRef.current
    setErrorMessage(null)
    for (const cell of codeCells) {
      if (runAllTokenRef.current !== runToken) break
      try {
        const nextStatus = await window.piframe.notebook.runCell({
          notebookPath: filePath,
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
  }, [ensureReadyVenv, filePath, handleRunFailure])

  const handleInterrupt = useCallback(async (): Promise<void> => {
    runAllTokenRef.current += 1
    setErrorMessage(null)
    try {
      const nextStatus = await window.piframe.notebook.interrupt(filePath)
      setKernelStatus(nextStatus)
    } catch (cause: unknown) {
      setErrorMessage(cause instanceof Error ? cause.message : String(cause))
    }
  }, [filePath])

  const handleRestart = useCallback(async (): Promise<void> => {
    runAllTokenRef.current += 1
    setErrorMessage(null)
    try {
      const nextStatus = await window.piframe.notebook.restart(filePath)
      setKernelStatus(nextStatus)
    } catch (cause: unknown) {
      setErrorMessage(cause instanceof Error ? cause.message : String(cause))
    }
  }, [filePath])

  const handleClearAllOutputs = useCallback((): void => {
    const current = docRef.current
    if (!current) return
    commitDocument({
      ...current,
      cells: current.cells.map((cell) =>
        cell.cell_type === 'code'
          ? { ...cell, outputs: [], execution_count: null }
          : cell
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
      if (insertAfterIndex !== undefined && insertAfterIndex >= 0 && insertAfterIndex < cells.length) {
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
    // A double-click to edit also selects a word in the preview that is about to unmount.
    offerRef.current.onOffer(null)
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

  if (parseError || !doc) {
    return (
      <div className="writing-file-view">
        <div className="writing-file-card">
          <Icon name="warning" className="writing-file-card-icon" />
          <h2>Unable to open notebook</h2>
          <p>{parseError || 'This file is not a valid Jupyter notebook (.ipynb).'}</p>
        </div>
      </div>
    )
  }

  const hasOutputs = doc.cells.some((cell) => cell.outputs.length > 0)
  const queuedSet = new Set(kernelStatus?.queuedCellIds ?? [])
  // -1 when no cell is selected, which makes the toolbar add buttons append.
  const activeCellIndex = doc.cells.findIndex((cell) => cell.id === activeCellId)

  return (
    <div className="nb-root" data-notebook-path={filePath} ref={rootRef}>
      <NotebookToolbar
        venvs={venvs}
        boundVenv={boundVenv}
        bundledStatus={bundledStatus}
        kernelStatus={kernelStatus}
        pickerOpen={venvPickerOpen}
        gateMessage={venvGateMessage}
        busyAction={busyAction}
        hasOutputs={hasOutputs}
        onTogglePicker={() => {
          setVenvGateMessage(null)
          setVenvPickerOpen((open) => {
            const next = !open
            if (next) void refreshEnvironmentState().catch(() => undefined)
            return next
          })
        }}
        onClosePicker={() => {
          setVenvGateMessage(null)
          setVenvPickerOpen(false)
        }}
        onSelectVenv={(venvPath) => void handleSelectVenv(venvPath)}
        onOpenCreateVenv={() => {
          setVenvPickerOpen(false)
          setCreateDialogOpen(true)
        }}
        onLocateExistingVenv={() => void handleLocateExistingVenv()}
        onRepairVenv={(venvPath) => void handleRepairVenv(venvPath)}
        onRemoveVenv={(venvPath) => void handleRemoveVenv(venvPath)}
        onRunAll={() => void handleRunAll()}
        onInterrupt={() => void handleInterrupt()}
        onRestart={() => void handleRestart()}
        onClearOutputs={handleClearAllOutputs}
        onAddCell={(cellType) => handleAddCell(cellType, activeCellIndex)}
      />

      <div className="nb-scroll">
        <div className="nb-canvas">
          {errorMessage && (
            <div className="nb-error-bar" role="alert">
              <span>{errorMessage}</span>
              <button type="button" className="ghost" onClick={() => setErrorMessage(null)}>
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
                  textScale={textScale}
                  onSelect={() => {
                    setActiveCellId(cell.id)
                    setFocusCellId((current) => (current === cell.id ? null : current))
                  }}
                  onSourceChange={(nextSource) => handleSourceChange(cell.id, nextSource)}
                  onRun={() => void handleRunCell(cell.id, false)}
                  onRunAdvance={() => void handleRunCell(cell.id, true)}
                  onStop={() => void handleInterrupt()}
                  onSave={onSave}
                  onStartEditMarkdown={() => handleStartEditMarkdown(cell.id)}
                  onFinishEditMarkdown={(advance) => handleFinishEditMarkdown(cell.id, advance)}
                  onMoveUp={() => handleMoveCell(index, -1)}
                  onMoveDown={() => handleMoveCell(index, 1)}
                  onInsertBelow={(cellType) => handleAddCell(cellType, index)}
                  onClearOutput={() => handleClearCellOutput(cell.id)}
                  onDelete={() => handleDeleteCell(cell.id)}
                  onTextSelection={(selection) =>
                    offerCellEditorQuote(cell.id, cell.cell_type === 'code' ? 'code' : 'editor', selection)
                  }
                />
              ))}
            </div>
          )}

          <div className="nb-bottom-actions">
            <ActionButton
              icon="plus"
              className="secondary"
              onClick={() => handleAddCell('code')}
            >
              Add Code Cell
            </ActionButton>
            <ActionButton
              icon="plus"
              className="secondary"
              onClick={() => handleAddCell('markdown')}
            >
              Add Markdown Cell
            </ActionButton>
          </div>
        </div>
      </div>

      <CreateVenvDialog
        open={createDialogOpen}
        vaultPath={vaultPath}
        bundledStatus={bundledStatus}
        onCreated={(created) => void handleCreatedVenv(created)}
        onClose={() => setCreateDialogOpen(false)}
      />
    </div>
  )
}
