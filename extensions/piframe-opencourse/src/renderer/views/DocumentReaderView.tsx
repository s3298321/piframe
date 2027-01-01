import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX
} from 'react'
import * as pdfjs from 'pdfjs-dist'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { quoteSelectionText } from '@piframe/ui/core'
import {
  AskAboutPill,
  Banner,
  Button,
  FindBar,
  IconButton,
  Input,
  LoadingState,
  PasswordInput,
  Toolbar
} from '@piframe/ui/react'
import { documentProgressPercent } from '../../core/documents/progress'
import { parsePageNumber, parseZoomPercent, stepZoom } from '../../core/documents/view'
import type { ChatQuote, DocumentSearch, DocumentView } from '../../shared/types'
import DocumentOutline from '../components/DocumentOutline'
import { DocumentReviewControls } from '../components/PersonalCardsModal'
import { isElementActive, loadViewState, saveViewState } from '../nav-state'
import { createManagedPdfWorker } from '../pdf/worker'
import type { Screen } from '../routes'
import type { OpenCourseClient } from '../rpc-client'

interface DocumentReaderSavedState extends Record<string, unknown> {
  page?: number
  zoom?: number
  scrollTop?: number
  scrollLeft?: number
}

const GAP = 24

function PdfCanvasPage({
  pdf,
  pageNumber,
  scale,
  top,
  onMeasured
}: {
  pdf: PDFDocumentProxy
  pageNumber: number
  scale: number
  top: number
  onMeasured: (num: number, width: number, height: number) => void
}): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textLayerRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)

  useEffect(() => {
    let cancelled = false
    let renderTask: ReturnType<PDFPageProxy['render']> | null = null
    let textLayer: pdfjs.TextLayer | null = null

    void pdf
      .getPage(pageNumber)
      .then(async (page) => {
        if (cancelled) return
        const baseViewport = page.getViewport({ scale: 1 })
        onMeasured(pageNumber, baseViewport.width, baseViewport.height)

        const viewport = page.getViewport({ scale })
        setSize({ width: viewport.width, height: viewport.height })

        const canvas = canvasRef.current
        if (!canvas) return
        const dpr = Math.min(window.devicePixelRatio || 1, 2)
        canvas.width = Math.max(1, Math.floor(viewport.width * dpr))
        canvas.height = Math.max(1, Math.floor(viewport.height * dpr))
        canvas.style.width = `${viewport.width}px`
        canvas.style.height = `${viewport.height}px`

        const ctx = canvas.getContext('2d')
        if (!ctx) return
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        renderTask = page.render({ canvasContext: ctx, canvas, viewport })
        await renderTask.promise

        if (cancelled || !textLayerRef.current) return
        const container = textLayerRef.current
        container.innerHTML = ''
        container.style.setProperty('--total-scale-factor', String(viewport.scale))
        const textContent = await page.getTextContent()
        if (cancelled) return
        textLayer = new pdfjs.TextLayer({
          textContentSource: textContent,
          container,
          viewport
        })
        await textLayer.render()
      })
      .catch(() => undefined)

    return () => {
      cancelled = true
      renderTask?.cancel()
      textLayer?.cancel()
    }
  }, [pdf, pageNumber, scale, onMeasured])

  return (
    <div
      className="pdf-page"
      data-ask="document"
      data-page={pageNumber}
      style={{
        top,
        width: size?.width,
        height: size?.height
      }}
    >
      <canvas ref={canvasRef} />
      <div className="textLayer" ref={textLayerRef} />
    </div>
  )
}

export function DocumentReaderView({
  documentId,
  initialPage,
  pageJumpRequest,
  projectPath,
  active = true,
  client,
  onPageChange,
  onAskAbout,
  navigate
}: {
  documentId: string
  initialPage?: number
  pageJumpRequest?: { page: number; seq: number } | null
  projectPath?: string
  active?: boolean
  client: OpenCourseClient
  onPageChange: (page: number) => void
  onAskAbout: (quote: ChatQuote) => void
  navigate: (screen: Screen) => void
}): JSX.Element {
  const routeKey = `document:${documentId}`
  const initialSaved = useMemo(
    () => loadViewState<DocumentReaderSavedState>(projectPath, routeKey),
    [projectPath, routeKey]
  )
  const [doc, setDoc] = useState<DocumentView | null>(null)
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [needsPassword, setNeedsPassword] = useState(false)
  const [password, setPassword] = useState('')
  const [submittedPassword, setSubmittedPassword] = useState<string | undefined>(undefined)

  const initialRequestedPage = pageJumpRequest?.page ?? initialPage
  const [page, setPage] = useState(initialRequestedPage ?? initialSaved.page ?? 1)
  const [pageInput, setPageInput] = useState(String(initialRequestedPage ?? initialSaved.page ?? 1))
  const [positionReady, setPositionReady] = useState(false)
  const [savingProgress, setSavingProgress] = useState(false)
  const [outlineRevealSignal, setOutlineRevealSignal] = useState(0)
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [zoom, setZoom] = useState(() =>
    typeof initialSaved.zoom === 'number' && initialSaved.zoom >= 0.25 && initialSaved.zoom <= 3
      ? initialSaved.zoom
      : 1
  )
  const [editingZoom, setEditingZoom] = useState(false)
  const [paneWidth, setPaneWidth] = useState(640)
  const [sizes, setSizes] = useState<Record<number, { width: number; height: number }>>({})
  const [findOpen, setFindOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState<DocumentSearch | null>(null)
  const [activeHitIndex, setActiveHitIndex] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [offer, setOffer] = useState<{ text: string; x: number; y: number } | null>(null)

  const rootRef = useRef<HTMLDivElement>(null)
  const readerRef = useRef<HTMLDivElement>(null)
  const savedPageRef = useRef(1)
  const lastHandledJumpSeqRef = useRef<number | null>(null)
  const scrollSaveTimer = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (!active) setOffer(null)
  }, [active])

  useEffect(() => {
    saveViewState<DocumentReaderSavedState>(projectPath, routeKey, { zoom })
  }, [projectPath, routeKey, zoom])

  useEffect(() => {
    return () => {
      window.clearTimeout(scrollSaveTimer.current)
    }
  }, [])

  const initialPageRef = useRef(initialPage)
  initialPageRef.current = initialPage
  const pageJumpRequestRef = useRef(pageJumpRequest)
  pageJumpRequestRef.current = pageJumpRequest
  const positionReadyRef = useRef(positionReady)
  positionReadyRef.current = positionReady

  const refresh = useCallback(() => {
    void client
      .getDocument(documentId)
      .then((d) => {
        setDoc(d)
        setTitleDraft(d.title)
        if (
          !initialPageRef.current &&
          !pageJumpRequestRef.current &&
          d.lastPage > 1 &&
          !positionReadyRef.current
        ) {
          setPage(d.lastPage)
          setPageInput(String(d.lastPage))
        }
      })
      .catch((err: Error) => setError(err.message))
  }, [client, documentId])

  useEffect(() => {
    refresh()
    return client.onDocumentsChanged((id) => {
      if (!id || id === documentId) refresh()
    })
  }, [client, documentId, refresh])

  useEffect(() => {
    if (!doc?.pdfUrl) return
    let cancelled = false
    let managedWorker: Awaited<ReturnType<typeof createManagedPdfWorker>> = null
    let task: pdfjs.PDFDocumentLoadingTask | null = null

    setPdfError(null)
    setNeedsPassword(false)

    void (async () => {
      try {
        managedWorker = await createManagedPdfWorker()
        if (cancelled) {
          managedWorker?.destroy()
          return
        }
        task = pdfjs.getDocument({
          url: doc.pdfUrl,
          password: submittedPassword,
          ...(managedWorker ? { worker: managedWorker.worker } : {})
        })
        const proxy = await task.promise
        if (cancelled) {
          void task.destroy()
          return
        }
        setPdf(proxy)
      } catch (err) {
        if (cancelled) return
        const e = err as { name?: string; message?: string }
        if (e?.name === 'PasswordException') {
          setNeedsPassword(true)
        } else {
          setPdfError(e?.message ?? 'Could not open PDF.')
        }
      }
    })()

    return () => {
      cancelled = true
      setPdf(null)
      void task?.destroy()
      managedWorker?.destroy()
    }
  }, [doc?.pdfUrl, submittedPassword])

  useEffect(() => {
    const el = readerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const obs = new ResizeObserver(() => setPaneWidth(Math.max(300, el.clientWidth)))
    obs.observe(el)
    setPaneWidth(Math.max(300, el.clientWidth))
    return () => obs.disconnect()
  }, [])

  const measured = useCallback((number: number, width: number, height: number) => {
    setSizes((current) =>
      current[number]?.width === width && current[number]?.height === height
        ? current
        : { ...current, [number]: { width, height } }
    )
  }, [])

  const count = pdf?.numPages ?? doc?.pages ?? 1
  const base = sizes[1] ?? Object.values(sizes)[0] ?? { width: 612, height: 792 }
  const pageWidth = Math.max(1, paneWidth - GAP * 2) * zoom
  const pageScale = useCallback(
    (num: number) => pageWidth / (sizes[num]?.width ?? base.width),
    [pageWidth, sizes, base.width]
  )

  const offsets = useMemo(() => {
    const positions = [GAP]
    for (let n = 1; n <= count; n++) {
      positions.push(positions.at(-1)! + (sizes[n]?.height ?? base.height) * pageScale(n) + GAP)
    }
    return positions
  }, [count, sizes, base.height, pageScale])

  const jump = useCallback(
    (num: number, top = 0) => {
      const clamped = Math.max(1, Math.min(count, num))
      setPage(clamped)
      setPageInput(String(clamped))
      setOffer(null)
      onPageChange(clamped)
      if (savedPageRef.current !== clamped) {
        savedPageRef.current = clamped
        void client.setDocumentPage(documentId, clamped).catch(() => undefined)
      }
      const targetTop = Math.max(
        0,
        (offsets[clamped - 1] ?? GAP) + top * pageScale(clamped) - GAP
      )
      if (readerRef.current) {
        readerRef.current.scrollTop = targetTop
      }
      saveViewState<DocumentReaderSavedState>(projectPath, routeKey, {
        page: clamped,
        scrollTop: targetTop
      })
    },
    [client, count, documentId, offsets, onPageChange, pageScale, projectPath, routeKey]
  )

  useLayoutEffect(() => {
    if (positionReady || !doc || !pdf) return
    const saved = loadViewState<DocumentReaderSavedState>(projectPath, routeKey)
    const requestedPage = pageJumpRequest?.page ?? initialPage
    const startPage = Math.max(
      1,
      Math.min(pdf.numPages, requestedPage ?? saved.page ?? doc.lastPage ?? 1)
    )
    savedPageRef.current = startPage
    setPage(startPage)
    setPageInput(String(startPage))
    onPageChange(startPage)
    if (readerRef.current) {
      if (requestedPage !== undefined) {
        readerRef.current.scrollTop = Math.max(0, (offsets[startPage - 1] ?? GAP) - GAP)
      } else if (typeof saved.scrollTop === 'number' && saved.scrollTop > 0) {
        readerRef.current.scrollTop = saved.scrollTop
        if (typeof saved.scrollLeft === 'number' && saved.scrollLeft > 0) {
          readerRef.current.scrollLeft = saved.scrollLeft
        }
      } else if (startPage > 1) {
        readerRef.current.scrollTop = Math.max(0, (offsets[startPage - 1] ?? GAP) - GAP)
      }
    }
    setPositionReady(true)
  }, [positionReady, doc, pdf, initialPage, pageJumpRequest?.page, onPageChange, projectPath, routeKey, offsets])

  useEffect(() => {
    if (!pageJumpRequest) return
    if (lastHandledJumpSeqRef.current === pageJumpRequest.seq) return
    if (!pdf || !positionReady) {
      const targetPage =
        pdf || doc ? Math.max(1, Math.min(count, pageJumpRequest.page)) : Math.max(1, pageJumpRequest.page)
      setPage(targetPage)
      setPageInput(String(targetPage))
      onPageChange(targetPage)
      return
    }
    lastHandledJumpSeqRef.current = pageJumpRequest.seq
    jump(pageJumpRequest.page)
  }, [pageJumpRequest, pdf, doc, positionReady, count, jump, onPageChange])

  useEffect(() => {
    if (!findOpen || !query.trim()) {
      setSearch(null)
      setActiveHitIndex(0)
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void client
        .searchDocument(documentId, query)
        .then((res) => {
          if (!cancelled) {
            setSearch(res)
            setActiveHitIndex(0)
          }
        })
        .catch((err: Error) => {
          if (!cancelled) setError(err.message)
        })
    }, 200)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [client, documentId, findOpen, query])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!active || !isElementActive(rootRef.current)) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setFindOpen(true)
      }
      if (event.key === 'Escape') {
        setFindOpen(false)
        setOffer(null)
      }
    }
    const onMouseUp = (event: MouseEvent): void => {
      if (!active || !isElementActive(rootRef.current)) return
      if ((event.target as Element | null)?.closest('.ask-about')) return
      const sel = window.getSelection()
      const text = quoteSelectionText(sel).trim()
      if (!sel || !text || sel.rangeCount === 0) {
        setOffer(null)
        return
      }
      const range = sel.getRangeAt(0)
      const node = range.commonAncestorContainer
      const el = node instanceof Element ? node : node.parentElement
      if (!el?.closest('[data-ask="document"]') || !rootRef.current?.contains(el)) {
        setOffer(null)
        return
      }
      const box = range.getBoundingClientRect()
      if (!box.width && !box.height) return
      setOffer({ text, x: box.left + box.width / 2, y: box.top })
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [active])

  const visiblePages = useMemo(() => {
    const pages: number[] = []
    for (let n = Math.max(1, page - 2); n <= Math.min(count, page + 3); n++) pages.push(n)
    return pages
  }, [page, count])

  const sections = useMemo(
    () => [...(doc?.sections ?? [])].sort((a, b) => a.page - b.page || (a.top ?? 0) - (b.top ?? 0)),
    [doc?.sections]
  )
  const currentSection = sections.reduce(
    (found, section, index) => (section.page <= page ? index : found),
    -1
  )

  const readPage = Math.min(doc?.readPage ?? 0, count)
  const progressPercent = documentProgressPercent({ pages: count, readPage })
  const progressDescription = readPage
    ? `Read through page ${readPage} of ${count}`
    : 'No reading progress marked yet'
  const zoomPercent = Number((zoom * 100).toPrecision(12))

  const markProgress = async (): Promise<void> => {
    if (!doc || !pdf || savingProgress) return
    setSavingProgress(true)
    setError(null)
    try {
      setDoc(await client.setDocumentProgress(documentId, page))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSavingProgress(false)
    }
  }

  const commitTitle = async (): Promise<void> => {
    if (!doc || !titleDraft.trim() || titleDraft.trim() === doc.title) {
      setEditingTitle(false)
      return
    }
    try {
      setDoc(await client.renameDocument(documentId, titleDraft.trim()))
      setEditingTitle(false)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const stepSearchHit = useCallback(
    (delta: 1 | -1) => {
      const hits = search?.hits ?? []
      if (!hits.length) return
      const nextIndex = (activeHitIndex + delta + hits.length) % hits.length
      setActiveHitIndex(nextIndex)
      const hit = hits[nextIndex]
      if (hit) jump(hit.page)
    },
    [activeHitIndex, jump, search?.hits]
  )

  return (
    <div className="body document-reader" ref={rootRef}>
      <aside className="document-sidebar">
        <div className="document-sidebar-head">
          {doc ? (
            editingTitle ? (
              <div className="document-title-edit">
                <Input
                  type="text"
                  controlSize="sm"
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={() => void commitTitle()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void commitTitle()
                    if (e.key === 'Escape') {
                      setTitleDraft(doc.title)
                      setEditingTitle(false)
                    }
                  }}
                />
              </div>
            ) : (
              <button
                type="button"
                className="document-title"
                title="Click to rename document"
                onClick={() => setEditingTitle(true)}
              >
                {doc.title}
              </button>
            )
          ) : (
            <h2>Loading document…</h2>
          )}
        </div>

        <nav className="document-outline" aria-label="Document headings">
          {doc?.sections.length ? (
            <DocumentOutline
              storageKey={`piframe-oc-outline:${documentId}`}
              positionReady={positionReady}
              sections={doc.sections}
              currentId={sections[currentSection]?.id}
              jump={jump}
              revealSignal={outlineRevealSignal}
            />
          ) : (
            <div className="document-outline-empty">
              <p className="meta">
                {doc?.status === 'indexing'
                  ? 'Finding headings…'
                  : 'No reliable headings found. Navigate by page.'}
              </p>
            </div>
          )}
        </nav>
      </aside>

      <main className="document-center">
        <Toolbar nowrap className="document-toolbar" ariaLabel="Document controls">
          <DocumentReviewControls
            client={client}
            documentId={documentId}
            navigate={navigate}
            from={{ name: 'document', documentId }}
          />
          <IconButton
            icon="chevronLeft"
            size="sm"
            onClick={() => jump(page - 1)}
            disabled={page <= 1}
            aria-label="Previous page"
            tooltip="Previous page"
          />
          <form onSubmit={(e) => e.preventDefault()}>
            <label className="sr-only" htmlFor="document-page">
              Page
            </label>
            <Input
              id="document-page"
              type="text"
              controlSize="sm"
              inputMode="numeric"
              autoComplete="off"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={(e) => {
                const parsed = parsePageNumber(e.currentTarget.value, count)
                if (parsed !== null) jump(parsed)
                else setPageInput(String(page))
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  e.currentTarget.blur()
                }
                if (e.key === 'Escape') setPageInput(String(page))
              }}
            />
            <span className="meta">/ {count}</span>
          </form>
          <IconButton
            icon="chevronRight"
            size="sm"
            onClick={() => jump(page + 1)}
            disabled={page >= count}
            aria-label="Next page"
            tooltip="Next page"
          />

          <div className="document-reading-progress">
            <button
              type="button"
              className="document-progress-jump"
              aria-label="Go to last read page"
              title={
                readPage
                  ? `Go to page ${readPage} · ${progressDescription}`
                  : progressDescription
              }
              disabled={!readPage || !pdf}
              onClick={() => {
                jump(readPage)
                setOutlineRevealSignal((s) => s + 1)
              }}
            >
              <progress
                aria-label="Reading progress"
                aria-valuetext={progressDescription}
                max={Math.max(1, count)}
                value={readPage}
              />
            </button>
            <span className="document-progress-percent" title={progressDescription}>
              {progressPercent}%
            </span>
            <Button
              icon="check"
              variant="secondary"
              size="sm"
              disabled={!doc || !pdf || savingProgress}
              onClick={() => void markProgress()}
              tooltip={`Mark page ${page} as the last page read`}
            >
              {savingProgress ? 'Saving…' : 'Mark progress'}
            </Button>
          </div>

          <IconButton
            icon="minus"
            size="sm"
            aria-label="Zoom out"
            tooltip="Zoom out"
            onClick={() => setZoom((v) => stepZoom(v, 'out'))}
          />
          {editingZoom ? (
            <Input
              aria-label="Zoom percentage"
              type="text"
              controlSize="sm"
              inputMode="decimal"
              defaultValue={zoomPercent}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onBlur={(e) => {
                const parsed = parseZoomPercent(e.currentTarget.value)
                if (parsed !== null) setZoom(parsed)
                setEditingZoom(false)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  e.currentTarget.blur()
                }
                if (e.key === 'Escape') setEditingZoom(false)
              }}
            />
          ) : (
            <Button
              variant="ghost"
              size="sm"
              aria-label="Edit zoom percentage"
              onClick={() => setEditingZoom(true)}
            >
              {zoomPercent}%
            </Button>
          )}
          <IconButton
            icon="plus"
            size="sm"
            aria-label="Zoom in"
            tooltip="Zoom in"
            disabled={zoom >= 3}
            onClick={() => setZoom((v) => stepZoom(v, 'in'))}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setZoom(1)
              if (readerRef.current) readerRef.current.scrollLeft = 0
            }}
            tooltip="Fit page width"
          >
            Fit
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon="search"
            active={findOpen}
            aria-pressed={findOpen}
            onClick={() => setFindOpen((v) => !v)}
          >
            Find
          </Button>
        </Toolbar>

        {(error || pdfError) && (
          <Banner tone="err" variant="bar">
            {error ?? pdfError}
          </Banner>
        )}
        {doc?.status === 'indexing' && (
          <Banner tone="info" variant="bar">
            Building text search · {doc.indexedPages}
            {doc.pages ? ` of ${doc.pages}` : ''} pages indexed. You can read now.
          </Banner>
        )}
        {doc?.status === 'error' && !needsPassword && (
          <Banner
            tone="warn"
            variant="bar"
            actions={
              <Button
                variant="secondary"
                size="sm"
                icon="refresh"
                onClick={() =>
                  void client
                    .retryDocumentIndex(documentId)
                    .then(refresh)
                    .catch((err: Error) => setError(err.message))
                }
              >
                Retry text index
              </Button>
            }
          >
            {doc.error}
          </Banner>
        )}
        {doc?.status === 'ready' && doc.searchablePages === 0 && (
          <Banner tone="info" variant="bar">
            This PDF contains images without extractable text. You can read it; text selection and
            document search need OCR.
          </Banner>
        )}

        {needsPassword && (
          <form
            className="document-unlock"
            onSubmit={(e) => {
              e.preventDefault()
              setSubmittedPassword(password)
              void client.retryDocumentIndex(documentId, password).catch(() => undefined)
              setPassword('')
            }}
          >
            <label>
              This PDF needs a password
              <PasswordInput
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoFocus
              />
            </label>
            <Button type="submit" variant="primary" icon="lock">
              Unlock PDF
            </Button>
          </form>
        )}

        {findOpen && (
          <FindBar
            variant="floating"
            className="document-find-floating"
            value={query}
            onChange={setQuery}
            onPrev={() => stepSearchHit(-1)}
            onNext={() => stepSearchHit(1)}
            onClose={() => setFindOpen(false)}
            placeholder="Find in document…"
            matchCountText={
              search
                ? search.complete
                  ? search.hits.length
                    ? `${search.hits.length}${search.more ? '+' : ''} results`
                    : 'No matches'
                  : `${search.indexedPages}/${search.pages} indexed`
                : undefined
            }
          >
            {search && (
              <div className="document-find-results">
                {search.hits.map((hit, idx) => (
                  <button
                    type="button"
                    key={hit.page}
                    className={`document-search-hit${idx === activeHitIndex ? ' active' : ''}`}
                    onClick={() => {
                      setActiveHitIndex(idx)
                      jump(hit.page)
                    }}
                  >
                    <strong>Page {hit.page}</strong>
                    <span>{hit.excerpt}</span>
                  </button>
                ))}
                {search.more && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      void client
                        .searchDocument(documentId, query, search.hits.length)
                        .then((next) =>
                          setSearch((current) =>
                            current ? { ...next, hits: [...current.hits, ...next.hits] } : next
                          )
                        )
                        .catch((err: Error) => setError(err.message))
                    }
                  >
                    More results
                  </Button>
                )}
              </div>
            )}
          </FindBar>
        )}

        <div
          className="pdf-scroll scroll"
          ref={readerRef}
          onScroll={(e) => {
            if (!pdf) return
            const top = e.currentTarget.scrollTop
            const left = e.currentTarget.scrollLeft
            let next = 1
            for (let n = 1; n <= count; n++) {
              if ((offsets[n - 1] ?? 0) <= top + GAP + 20) next = n
              else break
            }
            if (next !== page) {
              setPage(next)
              setPageInput(String(next))
              onPageChange(next)
              if (savedPageRef.current !== next) {
                savedPageRef.current = next
                void client.setDocumentPage(documentId, next).catch(() => undefined)
              }
            }
            window.clearTimeout(scrollSaveTimer.current)
            scrollSaveTimer.current = window.setTimeout(() => {
              saveViewState<DocumentReaderSavedState>(projectPath, routeKey, {
                page: next,
                scrollTop: top,
                scrollLeft: left
              })
            }, 150)
            setOffer(null)
          }}
        >
          {!pdf && !needsPassword && !pdfError && <LoadingState label="Opening PDF…" />}
          {pdf && (
            <div
              className="pdf-pages"
              style={{
                height: offsets.at(-1),
                width: zoom <= 1 ? paneWidth : Math.max(paneWidth, pageWidth + GAP * 2)
              }}
            >
              {visiblePages.map((num) => (
                <PdfCanvasPage
                  key={num}
                  pdf={pdf}
                  pageNumber={num}
                  scale={pageScale(num)}
                  top={offsets[num - 1] ?? GAP}
                  onMeasured={measured}
                />
              ))}
            </div>
          )}
        </div>
      </main>

      {offer && (
        <AskAboutPill
          x={Math.min(Math.max(offer.x, 64), window.innerWidth - 64)}
          y={offer.y}
          onAsk={() => {
            const docTitle = doc?.title ?? documentId
            onAskAbout({
              text: offer.text,
              source: 'extension',
              meta: {
                documentId,
                page,
                label: `${docTitle} (page ${page})`,
                context:
                  `OpenCourse PDF document "${docTitle}" (document_id="${documentId}"), page ${page}${count ? ` of ${count}` : ''}. ` +
                  `To read surrounding pages or search this PDF, call opencourse_read_document_pages(document_id="${documentId}", start_page=${page}, count=1) or opencourse_search_document(document_id="${documentId}", query=...).`
              }
            })
            setOffer(null)
          }}
        />
      )}
    </div>
  )
}
