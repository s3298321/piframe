import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX
} from 'react'
import { quoteSelectionText } from '@piframe/ui/core'
import {
  AskAboutPill,
  Badge,
  Banner,
  Button,
  Icon,
  IconButton,
  LoadingState,
  Textarea,
  Toolbar,
  ToolbarGroup
} from '@piframe/ui/react'
import { renderMarkdown } from '../../core/markdown'
import {
  MAX_NOTEBOOK_CELLS,
  type ChatQuote,
  type CourseProgress,
  type CourseView,
  type NotebookCell,
  type NotebookStatus,
  type PythonEnvSelection
} from '../../shared/types'
import { CellOutputView } from '../components/CellOutputView'
import { CourseSidebar } from '../components/CourseSidebar'
import { PythonCodeEditor, type CodeTextSelection } from '../components/PythonCodeEditor'
import { isElementActive, loadViewState, saveViewState } from '../nav-state'
import type { Screen } from '../routes'
import type { OpenCourseClient } from '../rpc-client'

interface NotebookViewSavedState extends Record<string, unknown> {
  scrollTop?: number
  activeCellId?: string | null
}

interface NotebookAskOffer {
  text: string
  x: number
  y: number
  cellNumber?: number
  part?: 'source' | 'output'
  lineStart?: number
  lineEnd?: number
  onAttach?: () => void
}

const AUTOSAVE_MS = 500

function formatExecutionCount(count: number | undefined, running: boolean): string {
  if (running) return '[*]'
  return count !== undefined ? `[${count}]` : '[ ]'
}

function MarkdownPreview({ source }: { source: string }): JSX.Element {
  const html = useMemo(() => ({ __html: renderMarkdown(source) }), [source])
  return <div dangerouslySetInnerHTML={html} />
}

export function NotebookView({
  courseId,
  projectPath,
  active = true,
  appearance,
  readingScale,
  client,
  envSelection,
  onAskAbout,
  navigate
}: {
  courseId: string
  projectPath?: string
  active?: boolean
  appearance: 'dark' | 'light'
  readingScale: number
  client: OpenCourseClient
  envSelection: PythonEnvSelection | null
  onOpenEnvPicker: () => void
  onAskAbout: (quote: ChatQuote) => void
  navigate: (screen: Screen) => void
}): JSX.Element {
  const routeKey = `notebook:${courseId}`
  const [course, setCourse] = useState<CourseView | null>(null)
  const [progress, setProgress] = useState<CourseProgress | null>(null)
  const [cells, setCells] = useState<NotebookCell[] | null>(null)
  const [activeCellId, setActiveCellId] = useState<string | null>(null)
  const [editingMarkdownIds, setEditingMarkdownIds] = useState<Set<string>>(() => new Set())
  const [dirty, setDirty] = useState(false)
  const [status, setStatus] = useState<NotebookStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [offer, setOffer] = useState<NotebookAskOffer | null>(null)

  const cellsRef = useRef<NotebookCell[]>([])
  const revisionRef = useRef(0)
  const dirtyRef = useRef(false)
  const saveTimer = useRef<number | undefined>(undefined)
  const scrollSaveTimer = useRef<number | undefined>(undefined)
  const runAllTokenRef = useRef(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const restoredForRouteRef = useRef<string | null>(null)

  useEffect(() => {
    if (!active) setOffer(null)
  }, [active])

  useEffect(() => {
    let alive = true
    restoredForRouteRef.current = null
    const saved = loadViewState<NotebookViewSavedState>(projectPath, routeKey)
    const load = async (): Promise<void> => {
      try {
        const [c, p, doc, st] = await Promise.all([
          client.getCourse(courseId),
          client.getProgress(courseId),
          client.getNotebook(courseId),
          client.getNotebookStatus(courseId)
        ])
        if (!alive) return
        setCourse(c)
        setProgress(p)
        setCells(doc.cells)
        cellsRef.current = doc.cells
        revisionRef.current = doc.revision
        const savedActive =
          typeof saved.activeCellId === 'string' &&
          doc.cells.some((cell) => cell.id === saved.activeCellId)
            ? saved.activeCellId
            : (doc.cells[0]?.id ?? null)
        setActiveCellId(savedActive)
        setStatus(st)
      } catch (err) {
        if (alive) setError((err as Error).message)
      }
    }
    void load()

    const offNb = client.onNotebookEvent((event) => {
      if (event.type === 'status' && event.courseId === courseId) {
        setStatus(event.status)
      } else if (
        event.type === 'execution' &&
        event.target.kind === 'notebook' &&
        event.target.courseId === courseId
      ) {
        setCells((prev) => {
          if (!prev) return prev
          const next = prev.map((cell) =>
            cell.id === event.target.cellId ? { ...cell, execution: event.execution } : cell
          )
          cellsRef.current = next
          return next
        })
      } else if (event.type === 'document' && event.courseId === courseId) {
        revisionRef.current = event.document.revision
      }
    })
    const offCourses = client.onCoursesChanged(() => {
      void client
        .getCourse(courseId)
        .then((next) => {
          if (!alive) return
          if (!next) {
            navigate({ name: 'library' })
            return
          }
          setCourse(next)
        })
        .catch(() => undefined)
    })
    return () => {
      alive = false
      offNb()
      offCourses()
      window.clearTimeout(saveTimer.current)
      window.clearTimeout(scrollSaveTimer.current)
    }
  }, [client, courseId, projectPath, routeKey, navigate])

  useLayoutEffect(() => {
    if (!course || !progress || !cells) return
    if (restoredForRouteRef.current === routeKey) return
    restoredForRouteRef.current = routeKey
    const saved = loadViewState<NotebookViewSavedState>(projectPath, routeKey)
    if (scrollRef.current && typeof saved.scrollTop === 'number' && saved.scrollTop > 0) {
      scrollRef.current.scrollTop = saved.scrollTop
    }
  }, [course, progress, cells, projectPath, routeKey])

  useEffect(() => {
    if (activeCellId) {
      saveViewState<NotebookViewSavedState>(projectPath, routeKey, { activeCellId })
    }
  }, [projectPath, routeKey, activeCellId])

  const handleCellEditorSelection = useCallback(
    (cellId: string, selection: CodeTextSelection | null): void => {
      if (!active || !isElementActive(rootRef.current)) return
      if (!selection) {
        setOffer(null)
        return
      }
      const idx = cellsRef.current.findIndex((c) => c.id === cellId)
      setOffer({
        text: selection.text,
        x: selection.x,
        y: selection.y,
        ...(idx >= 0 ? { cellNumber: idx + 1 } : {}),
        part: 'source',
        lineStart: selection.lineStart,
        lineEnd: selection.lineEnd,
        onAttach: selection.collapse
      })
    },
    [active]
  )

  useEffect(() => {
    const toEl = (node: Node): Element | null => (node instanceof Element ? node : node.parentElement)
    const onMouseUp = (event: MouseEvent): void => {
      if (!active || !isElementActive(rootRef.current)) return
      if (
        (event.target as Element | null)?.closest(
          '.ask-about, .nb-cell-editor, .nb-markdown-textarea'
        )
      ) {
        return
      }
      const sel = window.getSelection()
      const text = quoteSelectionText(sel).trim()
      if (!sel || !text || sel.rangeCount === 0) {
        setOffer(null)
        return
      }
      const range = sel.getRangeAt(0)
      if (
        toEl(range.startContainer)?.closest('.nb-cell-editor, .cm-editor') ||
        toEl(range.endContainer)?.closest('.nb-cell-editor, .cm-editor')
      ) {
        return
      }
      const start = toEl(range.startContainer)?.closest('.nb-markdown-preview, .nb-outputs')
      const end = toEl(range.endContainer)?.closest('.nb-markdown-preview, .nb-outputs')
      if (!start || start !== end || !rootRef.current?.contains(start)) {
        setOffer(null)
        return
      }
      const box = range.getBoundingClientRect()
      if (!box.width && !box.height) return
      const cellId = start.closest('[data-cell-id]')?.getAttribute('data-cell-id') ?? null
      const idx = cellId ? cellsRef.current.findIndex((c) => c.id === cellId) : -1
      setOffer({
        text,
        x: box.left + box.width / 2,
        y: Math.max(60, box.top),
        ...(idx >= 0 ? { cellNumber: idx + 1 } : {}),
        part: start.matches('.nb-outputs') ? 'output' : 'source',
        onAttach: () => window.getSelection()?.removeAllRanges()
      })
    }
    document.addEventListener('mouseup', onMouseUp)
    return () => document.removeEventListener('mouseup', onMouseUp)
  }, [active])

  const flush = useCallback(async (): Promise<void> => {
    window.clearTimeout(saveTimer.current)
    if (!dirtyRef.current) return
    const res = await client.saveNotebook(
      courseId,
      revisionRef.current,
      cellsRef.current.map((c) => ({
        id: c.id,
        content: c.content,
        ...(c.cellType === 'markdown' ? { cellType: 'markdown' as const } : {})
      }))
    )
    if (res.ok) {
      revisionRef.current = res.document.revision
      dirtyRef.current = false
      setDirty(false)
    } else {
      // Refresh revision and retry once so local edits persist smoothly.
      revisionRef.current = res.document.revision
      const retry = await client.saveNotebook(
        courseId,
        revisionRef.current,
        cellsRef.current.map((c) => ({
          id: c.id,
          content: c.content,
          ...(c.cellType === 'markdown' ? { cellType: 'markdown' as const } : {})
        }))
      )
      if (retry.ok) {
        revisionRef.current = retry.document.revision
        dirtyRef.current = false
        setDirty(false)
      }
    }
  }, [client, courseId])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!active || !isElementActive(rootRef.current)) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void flush().catch((err: Error) => setError(err.message))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, flush])

  const changeCells = useCallback(
    (next: NotebookCell[]) => {
      setCells(next)
      cellsRef.current = next
      dirtyRef.current = true
      setDirty(true)
      window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => {
        void flush().catch((err: Error) => setError(err.message))
      }, AUTOSAVE_MS)
    },
    [flush]
  )

  const envReady = envSelection?.environment?.status === 'ready' || status?.envReady === true
  const isBusy = status?.kernel === 'busy' || status?.kernel === 'starting'

  const addCell = useCallback(
    (cellType: 'code' | 'markdown', afterIndex?: number): void => {
      const list = cellsRef.current
      if (list.length >= MAX_NOTEBOOK_CELLS) return
      const created: NotebookCell = {
        id: crypto.randomUUID(),
        ...(cellType === 'markdown' ? { cellType: 'markdown' } : {}),
        content: ''
      }
      const next = [...list]
      if (afterIndex !== undefined && afterIndex >= 0 && afterIndex < next.length) {
        next.splice(afterIndex + 1, 0, created)
      } else {
        next.push(created)
      }
      changeCells(next)
      setActiveCellId(created.id)
      if (cellType === 'markdown') {
        setEditingMarkdownIds((prev) => new Set(prev).add(created.id))
      }
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(`[data-cell-id="${created.id}"] .cm-content, [data-cell-id="${created.id}"] textarea`)
          ?.focus()
      )
    },
    [changeCells]
  )

  const runCell = useCallback(
    async (cellId: string, advance = false): Promise<boolean> => {
      if (!envReady || status?.kernel === 'busy' || status?.kernel === 'stopping') return false
      setError(null)
      try {
        await flush()
        const result = await client.runPythonCell({
          courseId,
          cellId,
          kind: 'notebook',
          requestId: crypto.randomUUID()
        })
        setCells((prev) => {
          if (!prev) return prev
          const next = prev.map((c) => (c.id === cellId ? { ...c, execution: result } : c))
          cellsRef.current = next
          return next
        })
        if (advance) {
          const list = cellsRef.current
          const idx = list.findIndex((c) => c.id === cellId)
          const nextCell = list[idx + 1]
          if (nextCell) {
            setActiveCellId(nextCell.id)
            requestAnimationFrame(() =>
              document
                .querySelector<HTMLElement>(`[data-cell-id="${nextCell.id}"] .cm-content`)
                ?.focus()
            )
          } else if (idx === list.length - 1 && list.length < MAX_NOTEBOOK_CELLS) {
            addCell('code', idx)
          }
        }
        return result.status === 'complete'
      } catch (err) {
        setError((err as Error).message)
        return false
      }
    },
    [addCell, client, courseId, envReady, flush, status?.kernel]
  )

  const runAll = useCallback(async (): Promise<void> => {
    if (!envReady) return
    const codeCells = cellsRef.current.filter((c) => c.cellType !== 'markdown')
    if (codeCells.length === 0) return
    const token = ++runAllTokenRef.current
    setError(null)
    await flush()
    for (const cell of codeCells) {
      if (runAllTokenRef.current !== token) break
      const ok = await runCell(cell.id, false)
      if (!ok || runAllTokenRef.current !== token) break
    }
  }, [envReady, flush, runCell])

  const interruptKernel = useCallback((): void => {
    runAllTokenRef.current += 1
    void client.interruptNotebook(courseId).catch((err: Error) => setError(err.message))
  }, [client, courseId])

  const restartKernel = useCallback((): void => {
    runAllTokenRef.current += 1
    void client.stopNotebook(courseId, true).catch((err: Error) => setError(err.message))
  }, [client, courseId])

  const shutdownKernel = useCallback((): void => {
    runAllTokenRef.current += 1
    void client.stopNotebook(courseId, false).catch((err: Error) => setError(err.message))
  }, [client, courseId])

  const clearAllOutputs = useCallback((): void => {
    void flush()
      .then(() => client.clearAllNotebookOutputs(courseId))
      .then((doc) => {
        setCells(doc.cells)
        cellsRef.current = doc.cells
        revisionRef.current = doc.revision
      })
      .catch((err: Error) => setError(err.message))
  }, [client, courseId, flush])

  const finishEditMarkdown = (cellId: string, advance = false): void => {
    setEditingMarkdownIds((prev) => {
      if (!prev.has(cellId)) return prev
      const next = new Set(prev)
      next.delete(cellId)
      return next
    })
    if (advance) {
      const idx = cellsRef.current.findIndex((c) => c.id === cellId)
      const nextCell = cellsRef.current[idx + 1]
      if (nextCell) {
        setActiveCellId(nextCell.id)
      }
    }
  }

  if (!course || !progress || !cells) {
    return (
      <div className="body">
        <div className="content scroll">
          <div className="content-inner">
            <LoadingState label="Opening notebook…" />
            {error && <Banner tone="err">{error}</Banner>}
          </div>
        </div>
      </div>
    )
  }

  const hasOutputs = cells.some((c) => (c.execution?.outputs?.length ?? 0) > 0)
  const activeIndex = cells.findIndex((c) => c.id === activeCellId)

  return (
    <div
      className="body lesson-body notebook-body"
      style={{ '--reading-scale': readingScale } as CSSProperties}
    >
      <CourseSidebar
        course={course}
        progress={progress}
        current={{ notebook: true }}
        navigate={navigate}
      />

      <div className="nb-root" ref={rootRef}>
        <Toolbar className="nb-toolbar" ariaLabel="Notebook controls">
          <ToolbarGroup>
            <Button
              variant="secondary"
              size="sm"
              icon="playFilled"
              disabled={!envReady || isBusy}
              onClick={() => void runAll()}
            >
              Run All
            </Button>
            {isBusy && (
              <Button variant="danger-subtle" size="sm" icon="stopFilled" onClick={interruptKernel}>
                Interrupt
              </Button>
            )}
            <Button
              variant="ghost"
              ink
              size="sm"
              icon="restart"
              disabled={!envReady || status?.kernel === 'stopping'}
              onClick={restartKernel}
            >
              Restart Kernel
            </Button>
            <Button
              variant="ghost"
              ink
              size="sm"
              icon="power"
              disabled={!status || status.kernel === 'stopped' || status.kernel === 'stopping'}
              onClick={shutdownKernel}
            >
              Shutdown Kernel
            </Button>
            <Button
              variant="ghost"
              ink
              size="sm"
              icon="eraser"
              disabled={!hasOutputs || isBusy}
              onClick={clearAllOutputs}
            >
              Clear Outputs
            </Button>
          </ToolbarGroup>

          <span className="pf-toolbar-spacer" />

          <span className="nb-save-status" role="status">
            {dirty ? 'Saving…' : 'Saved'}
          </span>

          <ToolbarGroup>
            <Button
              variant="ghost"
              ink
              size="sm"
              icon="plus"
              disabled={cells.length >= MAX_NOTEBOOK_CELLS}
              onClick={() => addCell('code', activeIndex >= 0 ? activeIndex : undefined)}
            >
              Code
            </Button>
            <Button
              variant="ghost"
              ink
              size="sm"
              icon="plus"
              disabled={cells.length >= MAX_NOTEBOOK_CELLS}
              onClick={() => addCell('markdown', activeIndex >= 0 ? activeIndex : undefined)}
            >
              Markdown
            </Button>
          </ToolbarGroup>
        </Toolbar>

        <div
          className="nb-scroll"
          ref={scrollRef}
          onScroll={(e) => {
            const top = e.currentTarget.scrollTop
            window.clearTimeout(scrollSaveTimer.current)
            scrollSaveTimer.current = window.setTimeout(() => {
              saveViewState<NotebookViewSavedState>(projectPath, routeKey, { scrollTop: top })
            }, 150)
          }}
        >
          <div className="nb-canvas">
            {error && (
              <Banner tone="err" className="nb-error-banner" onDismiss={() => setError(null)}>
                {error}
              </Banner>
            )}

            {cells.length === 0 ? (
              <div className="nb-empty-cells">
                This notebook has no cells yet. Add a Code or Markdown cell below.
              </div>
            ) : (
              <div className="nb-cells">
                {cells.map((cell, index) => {
                  const isMarkdown = cell.cellType === 'markdown'
                  const isCode = !isMarkdown
                  const running = status?.runningCellId === cell.id
                  const active = activeCellId === cell.id
                  const editingMd = isMarkdown && editingMarkdownIds.has(cell.id)
                  const cellClasses = [
                    'nb-cell',
                    isMarkdown ? 'cell-markdown' : 'cell-code',
                    active ? 'active' : '',
                    running ? 'running' : '',
                    editingMd ? 'editing' : ''
                  ]
                    .filter(Boolean)
                    .join(' ')

                  return (
                    <section
                      key={cell.id}
                      className={cellClasses}
                      data-cell-id={cell.id}
                      data-cell-type={isMarkdown ? 'markdown' : 'code'}
                      onClick={() => setActiveCellId(cell.id)}
                    >
                      <div className="nb-cell-header">
                        <div className="nb-cell-header-start">
                          {isCode ? (
                            <>
                              {running ? (
                                <button
                                  type="button"
                                  className="nb-cell-run-btn running"
                                  aria-label="Interrupt cell"
                                  title="Interrupt execution"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    interruptKernel()
                                  }}
                                >
                                  <Icon name="stopFilled" size={13} />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="nb-cell-run-btn"
                                  aria-label="Run cell"
                                  title={envReady ? 'Run cell (Shift+Enter)' : undefined}
                                  disabled={!envReady || isBusy}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    void runCell(cell.id, false)
                                  }}
                                >
                                  <Icon name="playFilled" size={13} />
                                </button>
                              )}
                              <span className="nb-cell-count" data-testid="cell-execution-count">
                                {formatExecutionCount(cell.execution?.count, running)}
                              </span>
                              <Badge variant="tag" mono>
                                py
                              </Badge>
                            </>
                          ) : (
                            editingMd && (
                              <>
                                <button
                                  type="button"
                                  className="nb-cell-run-btn"
                                  aria-label="Render markdown"
                                  title="Render markdown (Shift+Enter)"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    finishEditMarkdown(cell.id, false)
                                  }}
                                >
                                  <Icon name="playFilled" size={13} />
                                </button>
                                <Badge variant="tag" mono>
                                  md
                                </Badge>
                              </>
                            )
                          )}
                        </div>

                        <div
                          className="nb-cell-actions"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {isMarkdown && !editingMd && (
                            <IconButton
                              icon="edit"
                              size="sm"
                              aria-label="Edit markdown"
                              tooltip="Edit markdown"
                              onClick={() => {
                                setActiveCellId(cell.id)
                                setEditingMarkdownIds((prev) => new Set(prev).add(cell.id))
                              }}
                            />
                          )}
                          <IconButton
                            icon="chevronUp"
                            size="sm"
                            aria-label="Move cell up"
                            tooltip="Move cell up"
                            disabled={index === 0}
                            onClick={() => {
                              const copy = [...cells]
                              ;[copy[index - 1], copy[index]] = [copy[index]!, copy[index - 1]!]
                              changeCells(copy)
                            }}
                          />
                          <IconButton
                            icon="chevronDown"
                            size="sm"
                            aria-label="Move cell down"
                            tooltip="Move cell down"
                            disabled={index === cells.length - 1}
                            onClick={() => {
                              const copy = [...cells]
                              ;[copy[index + 1], copy[index]] = [copy[index]!, copy[index + 1]!]
                              changeCells(copy)
                            }}
                          />
                          <IconButton
                            icon="fileCode"
                            size="sm"
                            aria-label="Insert code cell below"
                            tooltip="Insert code cell below"
                            disabled={cells.length >= MAX_NOTEBOOK_CELLS}
                            onClick={() => addCell('code', index)}
                          />
                          <IconButton
                            icon="fileText"
                            size="sm"
                            aria-label="Insert markdown cell below"
                            tooltip="Insert markdown cell below"
                            disabled={cells.length >= MAX_NOTEBOOK_CELLS}
                            onClick={() => addCell('markdown', index)}
                          />
                          {isCode && (cell.execution?.outputs?.length ?? 0) > 0 && (
                            <IconButton
                              icon="eraser"
                              size="sm"
                              aria-label="Clear cell output"
                              tooltip="Clear cell output"
                              disabled={running}
                              onClick={() => {
                                void flush()
                                  .then(() => client.clearNotebookOutput(courseId, cell.id))
                                  .then((doc) => {
                                    setCells(doc.cells)
                                    cellsRef.current = doc.cells
                                    revisionRef.current = doc.revision
                                  })
                                  .catch((err: Error) => setError(err.message))
                              }}
                            />
                          )}
                          <IconButton
                            icon="trash"
                            variant="danger"
                            size="sm"
                            aria-label="Delete cell"
                            tooltip="Delete cell"
                            disabled={running}
                            onClick={() => {
                              const next = cells.filter((c) => c.id !== cell.id)
                              changeCells(next)
                              setEditingMarkdownIds((prev) => {
                                if (!prev.has(cell.id)) return prev
                                const copy = new Set(prev)
                                copy.delete(cell.id)
                                return copy
                              })
                              if (activeCellId === cell.id) {
                                setActiveCellId(next[Math.min(index, next.length - 1)]?.id ?? null)
                              }
                            }}
                          />
                        </div>
                      </div>

                      {isCode ? (
                        <>
                          <div className="nb-cell-editor-wrap">
                            <PythonCodeEditor
                              value={cell.content}
                              appearance={appearance}
                              textScale={readingScale}
                              placeholderText="# Write Python code…"
                              ariaLabel={`Python code cell ${index + 1}`}
                              onChange={(code) =>
                                changeCells(
                                  cells.map((c) => (c.id === cell.id ? { ...c, content: code } : c))
                                )
                              }
                              onRun={() => void runCell(cell.id, false)}
                              onRunAdvance={() => void runCell(cell.id, true)}
                              onSave={() => void flush().catch(() => undefined)}
                              onFocus={() => setActiveCellId(cell.id)}
                              onTextSelection={(selection) =>
                                handleCellEditorSelection(cell.id, selection)
                              }
                            />
                          </div>
                          {cell.execution && (
                            <CellOutputView
                              outputs={cell.execution.outputs}
                              truncated={cell.execution.truncated}
                            />
                          )}
                        </>
                      ) : editingMd ? (
                        <div className="nb-cell-editor-wrap">
                          <Textarea
                            className="nb-markdown-textarea"
                            autoFocus
                            placeholder="Write Markdown or LaTeX ($...$)…"
                            aria-label={`Markdown cell ${index + 1}`}
                            value={cell.content}
                            onChange={(e) =>
                              changeCells(
                                cells.map((c) =>
                                  c.id === cell.id ? { ...c, content: e.target.value } : c
                                )
                              )
                            }
                            onMouseUp={(e) => {
                              const ta = e.currentTarget
                              const selected = ta.value
                                .slice(ta.selectionStart, ta.selectionEnd)
                                .trim()
                              if (!selected) {
                                setOffer(null)
                                return
                              }
                              const rect = ta.getBoundingClientRect()
                              setOffer({
                                text: selected,
                                x: e.clientX || rect.left + rect.width / 2,
                                y: Math.max(60, (e.clientY || rect.top) - 8),
                                cellNumber: index + 1,
                                part: 'source',
                                onAttach: () => {
                                  const pos = ta.selectionEnd
                                  ta.setSelectionRange(pos, pos)
                                }
                              })
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                e.preventDefault()
                                finishEditMarkdown(cell.id, false)
                              } else if (e.key === 'Enter' && (e.shiftKey || e.metaKey || e.ctrlKey)) {
                                e.preventDefault()
                                finishEditMarkdown(cell.id, e.shiftKey)
                              }
                            }}
                          />
                        </div>
                      ) : (
                        <div
                          className="nb-markdown-preview prose"
                          data-testid="markdown-preview"
                          onDoubleClick={(e) => {
                            e.stopPropagation()
                            setActiveCellId(cell.id)
                            setEditingMarkdownIds((prev) => new Set(prev).add(cell.id))
                          }}
                        >
                          {cell.content.trim().length > 0 ? (
                            <MarkdownPreview source={cell.content} />
                          ) : (
                            <span className="nb-markdown-empty">
                              Empty Markdown cell — double-click to edit
                            </span>
                          )}
                        </div>
                      )}
                    </section>
                  )
                })}
              </div>
            )}

            <div className="nb-bottom-actions">
              <Button
                variant="secondary"
                size="sm"
                icon="plus"
                disabled={cells.length >= MAX_NOTEBOOK_CELLS}
                onClick={() => addCell('code')}
              >
                Add Code Cell
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon="plus"
                disabled={cells.length >= MAX_NOTEBOOK_CELLS}
                onClick={() => addCell('markdown')}
              >
                Add Markdown Cell
              </Button>
            </div>
          </div>
        </div>
      </div>

      {offer && (
        <AskAboutPill
          x={Math.min(Math.max(offer.x, 72), Math.max(72, window.innerWidth - 72))}
          y={Math.max(52, offer.y)}
          onAsk={() => {
            const current = offer
            setOffer(null)
            current.onAttach?.()
            const cellSuffix =
              current.cellNumber !== undefined ? ` (cell ${current.cellNumber})` : ''
            onAskAbout({
              text: current.text,
              source: 'extension',
              ...(current.lineStart !== undefined ? { lineStart: current.lineStart } : {}),
              ...(current.lineEnd !== undefined ? { lineEnd: current.lineEnd } : {}),
              meta: {
                courseId,
                ...(current.cellNumber !== undefined ? { cellNumber: current.cellNumber } : {}),
                ...(current.part ? { part: current.part } : {}),
                label: `${course.title} — Python notebook${cellSuffix}`,
                context:
                  `OpenCourse Python notebook for "${course.title}" (course_id="${courseId}")${cellSuffix}. ` +
                  `To inspect notebook cells and outputs or course lessons, call opencourse_read_notebook(course_id="${courseId}") or opencourse_list_course_sections(course_id="${courseId}").`
              }
            })
          }}
        />
      )}
    </div>
  )
}
