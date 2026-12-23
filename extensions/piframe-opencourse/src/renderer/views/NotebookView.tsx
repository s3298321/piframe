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
import { renderMarkdown } from '../../core/markdown'
import { quoteSelectionText } from '../../core/quote-selection'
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
import { PythonCodeEditor } from '../components/PythonCodeEditor'
import ReadingSize from '../components/ReadingSize'
import { isElementActive, loadViewState, saveViewState } from '../nav-state'
import type { Screen } from '../routes'
import type { OpenCourseClient } from '../rpc-client'

interface NotebookViewSavedState extends Record<string, unknown> {
  scrollTop?: number
  activeCellId?: string | null
}

const AUTOSAVE_MS = 500

type NbIconName =
  | 'play'
  | 'stop'
  | 'restart'
  | 'power'
  | 'eraser'
  | 'plus'
  | 'trash'
  | 'up'
  | 'down'
  | 'edit'
  | 'fileCode'
  | 'fileText'

function NbIcon({ name, size = 14 }: { name: NbIconName; size?: number }): JSX.Element {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true
  }
  switch (name) {
    case 'play':
      return (
        <svg {...common}>
          <polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'stop':
      return (
        <svg {...common}>
          <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'restart':
      return (
        <svg {...common}>
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5" />
        </svg>
      )
    case 'power':
      return (
        <svg {...common}>
          <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
          <line x1="12" y1="2" x2="12" y2="12" />
        </svg>
      )
    case 'eraser':
      return (
        <svg {...common}>
          <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
          <path d="M22 21H7" />
          <path d="m5 11 9 9" />
        </svg>
      )
    case 'plus':
      return (
        <svg {...common}>
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
      )
    case 'trash':
      return (
        <svg {...common}>
          <polyline points="3 6 5 6 21 6" />
          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
          <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
        </svg>
      )
    case 'up':
      return (
        <svg {...common}>
          <polyline points="18 15 12 9 6 15" />
        </svg>
      )
    case 'down':
      return (
        <svg {...common}>
          <polyline points="6 9 12 15 18 9" />
        </svg>
      )
    case 'edit':
      return (
        <svg {...common}>
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
        </svg>
      )
    case 'fileCode':
      return (
        <svg {...common}>
          <polyline points="16 18 22 12 16 6" />
          <polyline points="8 6 2 12 8 18" />
        </svg>
      )
    case 'fileText':
      return (
        <svg {...common}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="16" y1="13" x2="8" y2="13" />
          <line x1="16" y1="17" x2="8" y2="17" />
        </svg>
      )
  }
}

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
  vaultPath,
  active = true,
  appearance,
  readingScale,
  onReadingScaleChange,
  client,
  envSelection,
  onAskAbout,
  navigate
}: {
  courseId: string
  vaultPath?: string
  active?: boolean
  appearance: 'dark' | 'light'
  readingScale: number
  onReadingScaleChange: (scale: number) => void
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
  const [offer, setOffer] = useState<{ text: string; x: number; y: number } | null>(null)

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
    const saved = loadViewState<NotebookViewSavedState>(vaultPath, routeKey)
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
    return () => {
      alive = false
      offNb()
      window.clearTimeout(saveTimer.current)
      window.clearTimeout(scrollSaveTimer.current)
    }
  }, [client, courseId, vaultPath, routeKey])

  useLayoutEffect(() => {
    if (!course || !progress || !cells) return
    if (restoredForRouteRef.current === routeKey) return
    restoredForRouteRef.current = routeKey
    const saved = loadViewState<NotebookViewSavedState>(vaultPath, routeKey)
    if (scrollRef.current && typeof saved.scrollTop === 'number' && saved.scrollTop > 0) {
      scrollRef.current.scrollTop = saved.scrollTop
    }
  }, [course, progress, cells, vaultPath, routeKey])

  useEffect(() => {
    if (activeCellId) {
      saveViewState<NotebookViewSavedState>(vaultPath, routeKey, { activeCellId })
    }
  }, [vaultPath, routeKey, activeCellId])

  useEffect(() => {
    const toEl = (node: Node): Element | null => (node instanceof Element ? node : node.parentElement)
    const onMouseUp = (event: MouseEvent): void => {
      if (!active || !isElementActive(rootRef.current)) return
      if ((event.target as Element | null)?.closest('.ask-about, .nb-cell-editor-wrap')) return
      const sel = window.getSelection()
      const text = quoteSelectionText(sel).trim()
      if (!sel || !text || sel.rangeCount === 0) {
        setOffer(null)
        return
      }
      const range = sel.getRangeAt(0)
      const start = toEl(range.startContainer)?.closest('.nb-markdown-preview, .nb-outputs')
      const end = toEl(range.endContainer)?.closest('.nb-markdown-preview, .nb-outputs')
      if (!start || start !== end || !rootRef.current?.contains(start)) {
        setOffer(null)
        return
      }
      const box = range.getBoundingClientRect()
      if (!box.width && !box.height) return
      setOffer({ text, x: box.left + box.width / 2, y: Math.max(60, box.top) })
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
            <p className="meta">Opening notebook…</p>
            {error && <p className="error">{error}</p>}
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
        <div className="nb-toolbar" role="toolbar" aria-label="Notebook controls">
          <div className="nb-toolbar-group">
            <button
              type="button"
              className="pnb-btn secondary"
              disabled={!envReady || isBusy}
              onClick={() => void runAll()}
            >
              <NbIcon name="play" size={12} />
              <span>Run All</span>
            </button>
            {isBusy && (
              <button type="button" className="pnb-btn danger" onClick={interruptKernel}>
                <NbIcon name="stop" size={12} />
                <span>Interrupt</span>
              </button>
            )}
            <button
              type="button"
              className="pnb-btn ghost"
              disabled={!envReady || status?.kernel === 'stopping'}
              onClick={restartKernel}
            >
              <NbIcon name="restart" size={13} />
              <span>Restart Kernel</span>
            </button>
            <button
              type="button"
              className="pnb-btn ghost"
              disabled={!status || status.kernel === 'stopped' || status.kernel === 'stopping'}
              onClick={shutdownKernel}
            >
              <NbIcon name="power" size={13} />
              <span>Shutdown Kernel</span>
            </button>
            <button
              type="button"
              className="pnb-btn ghost"
              disabled={!hasOutputs || isBusy}
              onClick={clearAllOutputs}
            >
              <NbIcon name="eraser" size={13} />
              <span>Clear Outputs</span>
            </button>
          </div>

          <span className="nb-toolbar-spacer" />

          <span className="nb-save-status" role="status">
            {dirty ? 'Saving…' : 'Saved'}
          </span>

          <div className="nb-toolbar-group">
            <button
              type="button"
              className="pnb-btn ghost"
              disabled={cells.length >= MAX_NOTEBOOK_CELLS}
              onClick={() => addCell('code', activeIndex >= 0 ? activeIndex : undefined)}
            >
              <NbIcon name="plus" size={13} />
              <span>Code</span>
            </button>
            <button
              type="button"
              className="pnb-btn ghost"
              disabled={cells.length >= MAX_NOTEBOOK_CELLS}
              onClick={() => addCell('markdown', activeIndex >= 0 ? activeIndex : undefined)}
            >
              <NbIcon name="plus" size={13} />
              <span>Markdown</span>
            </button>
          </div>
        </div>

        <div
          className="nb-scroll"
          ref={scrollRef}
          onScroll={(e) => {
            const top = e.currentTarget.scrollTop
            window.clearTimeout(scrollSaveTimer.current)
            scrollSaveTimer.current = window.setTimeout(() => {
              saveViewState<NotebookViewSavedState>(vaultPath, routeKey, { scrollTop: top })
            }, 150)
          }}
        >
          <div className="nb-canvas">
            {error && (
              <div className="nb-error-bar" role="alert">
                <span>{error}</span>
                <button type="button" className="pnb-btn ghost" onClick={() => setError(null)}>
                  Dismiss
                </button>
              </div>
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
                                  <NbIcon name="stop" />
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
                                  <NbIcon name="play" />
                                </button>
                              )}
                              <span className="nb-cell-count" data-testid="cell-execution-count">
                                {formatExecutionCount(cell.execution?.count, running)}
                              </span>
                              <span className="nb-cell-type-badge">py</span>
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
                                  <NbIcon name="play" />
                                </button>
                                <span className="nb-cell-type-badge">md</span>
                              </>
                            )
                          )}
                        </div>

                        <div
                          className="nb-cell-actions"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {isMarkdown && !editingMd && (
                            <button
                              type="button"
                              className="nb-cell-icon-btn"
                              aria-label="Edit markdown"
                              title="Edit markdown"
                              onClick={() => {
                                setActiveCellId(cell.id)
                                setEditingMarkdownIds((prev) => new Set(prev).add(cell.id))
                              }}
                            >
                              <NbIcon name="edit" />
                            </button>
                          )}
                          <button
                            type="button"
                            className="nb-cell-icon-btn"
                            aria-label="Move cell up"
                            title="Move cell up"
                            disabled={index === 0}
                            onClick={() => {
                              const copy = [...cells]
                              ;[copy[index - 1], copy[index]] = [copy[index]!, copy[index - 1]!]
                              changeCells(copy)
                            }}
                          >
                            <NbIcon name="up" />
                          </button>
                          <button
                            type="button"
                            className="nb-cell-icon-btn"
                            aria-label="Move cell down"
                            title="Move cell down"
                            disabled={index === cells.length - 1}
                            onClick={() => {
                              const copy = [...cells]
                              ;[copy[index + 1], copy[index]] = [copy[index]!, copy[index + 1]!]
                              changeCells(copy)
                            }}
                          >
                            <NbIcon name="down" />
                          </button>
                          <button
                            type="button"
                            className="nb-cell-icon-btn"
                            aria-label="Insert code cell below"
                            title="Insert code cell below"
                            disabled={cells.length >= MAX_NOTEBOOK_CELLS}
                            onClick={() => addCell('code', index)}
                          >
                            <NbIcon name="fileCode" />
                          </button>
                          <button
                            type="button"
                            className="nb-cell-icon-btn"
                            aria-label="Insert markdown cell below"
                            title="Insert markdown cell below"
                            disabled={cells.length >= MAX_NOTEBOOK_CELLS}
                            onClick={() => addCell('markdown', index)}
                          >
                            <NbIcon name="fileText" />
                          </button>
                          {isCode && (cell.execution?.outputs?.length ?? 0) > 0 && (
                            <button
                              type="button"
                              className="nb-cell-icon-btn"
                              aria-label="Clear cell output"
                              title="Clear cell output"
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
                            >
                              <NbIcon name="eraser" />
                            </button>
                          )}
                          <button
                            type="button"
                            className="nb-cell-icon-btn danger"
                            aria-label="Delete cell"
                            title="Delete cell"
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
                          >
                            <NbIcon name="trash" />
                          </button>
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
                          <textarea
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
              <button
                type="button"
                className="pnb-btn secondary"
                disabled={cells.length >= MAX_NOTEBOOK_CELLS}
                onClick={() => addCell('code')}
              >
                <NbIcon name="plus" size={13} />
                <span>Add Code Cell</span>
              </button>
              <button
                type="button"
                className="pnb-btn secondary"
                disabled={cells.length >= MAX_NOTEBOOK_CELLS}
                onClick={() => addCell('markdown')}
              >
                <NbIcon name="plus" size={13} />
                <span>Add Markdown Cell</span>
              </button>
            </div>
          </div>
        </div>

        <ReadingSize scale={readingScale} onChange={onReadingScaleChange} />
      </div>

      {offer && (
        <button
          type="button"
          className="ask-about"
          style={{
            left: Math.min(Math.max(offer.x, 72), window.innerWidth - 72),
            top: offer.y
          }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            onAskAbout({
              text: offer.text,
              source: 'extension',
              meta: {
                courseId,
                label: `${course.title} — Python notebook`,
                context:
                  `OpenCourse Python notebook for "${course.title}" (course_id="${courseId}"). ` +
                  `To inspect notebook cells and outputs or course lessons, call opencourse_read_notebook(course_id="${courseId}") or opencourse_list_course_sections(course_id="${courseId}").`
              }
            })
            setOffer(null)
          }}
        >
          Ask about this
        </button>
      )}
    </div>
  )
}
