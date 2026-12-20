import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX
} from 'react'
import * as pdfjsLib from 'pdfjs-dist'
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist'
import type { PdfFileContentResult } from '@shared/types'
import { anchoredScrollTop, pageAt, parsePageNumber, parseZoomPercent, stepZoom } from '../../core/pdf-view'
import { quoteSelectionText } from '../../core/quote-selection'
import type { FloatingAskOffer } from './AskOfferButton'
import { WorkspaceIcon } from './icons'
import { PdfPage } from './PdfPage'

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString()

const GAP = 24
const HIGHLIGHT_NAME = 'ask-quote'

function markPdfHighlight(range: Range | null): void {
  if (typeof CSS === 'undefined' || !('highlights' in CSS) || typeof Highlight === 'undefined') return
  if (range) CSS.highlights.set(HIGHLIGHT_NAME, new Highlight(range))
  else CSS.highlights.delete(HIGHLIGHT_NAME)
}

interface SearchHit {
  page: number
  excerpt: string
}

export interface PdfViewerProps {
  file: PdfFileContentResult
  isInContext: boolean
  onOffer: (offer: FloatingAskOffer | null) => void
}

/** Read-only virtualized PDF viewer ported from opencourse-notebook with zoom, search, and "Ask about this". */
export function PdfViewer({ file, isInContext, onOffer }: PdfViewerProps): JSX.Element {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [page, setPage] = useState(1)
  const [pageInput, setPageInput] = useState('1')
  const [zoom, setZoom] = useState(1)
  const [editingZoom, setEditingZoom] = useState(false)
  const [zoomInput, setZoomInput] = useState('100%')
  const [paneWidth, setPaneWidth] = useState(640)
  const [viewportRange, setViewportRange] = useState({ top: 0, height: 900 })
  const [sizes, setSizes] = useState<Record<number, { width: number; height: number }>>({})

  const [findOpen, setFindOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [searching, setSearching] = useState(false)

  const scroller = useRef<HTMLDivElement>(null)
  const findField = useRef<HTMLInputElement>(null)
  const pageTextCache = useRef(new Map<number, string>())
  const onOfferRef = useRef(onOffer)
  onOfferRef.current = onOffer

  // Load PDF document via piframe-asset:// URL.
  useEffect(() => {
    let disposed = false
    let task: PDFDocumentLoadingTask | undefined
    setPdf(null)
    setError(null)
    setLoading(true)
    setPage(1)
    setPageInput('1')
    setSizes({})
    setHits([])
    pageTextCache.current.clear()

    void (async () => {
      const response = await fetch(file.url)
      if (!response.ok) throw new Error(`Failed to load PDF (${response.status})`)
      const data = new Uint8Array(await response.arrayBuffer())
      if (disposed) return
      task = pdfjsLib.getDocument({ data })
      const doc = await task.promise
      if (!disposed) {
        setPdf(doc)
        setLoading(false)
      }
    })().catch((cause: unknown) => {
      if (!disposed) {
        setError(cause instanceof Error ? cause.message : String(cause))
        setLoading(false)
      }
    })

    return () => {
      disposed = true
      markPdfHighlight(null)
      onOfferRef.current(null)
      void task?.destroy().catch(() => {})
    }
  }, [file.url])

  // Track scroller width and viewport height for page scaling and virtualization.
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const update = (): void => {
      setPaneWidth(el.clientWidth)
      setViewportRange({ top: el.scrollTop, height: el.clientHeight || 900 })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const measured = useCallback((number: number, width: number, height: number) => {
    setSizes((current) =>
      current[number]?.width === width && current[number]?.height === height
        ? current
        : { ...current, [number]: { width, height } }
    )
  }, [])

  const base = sizes[1] ?? Object.values(sizes)[0] ?? { width: 612, height: 792 }
  const pageWidth = Math.max(160, Math.min(paneWidth - GAP * 2, 920)) * zoom
  const pageScale = useCallback(
    (number: number) => pageWidth / (sizes[number]?.width ?? base.width),
    [pageWidth, sizes, base.width]
  )

  const count = pdf?.numPages ?? 1
  const offsets = useMemo(() => {
    const positions = [GAP]
    for (let number = 1; number <= count; number++) {
      positions.push(positions.at(-1)! + (sizes[number]?.height ?? base.height) * pageScale(number) + GAP)
    }
    return positions
  }, [count, sizes, base.height, pageScale])

  const totalHeight = offsets.at(-1) ?? 0
  const previousOffsets = useRef(offsets)

  useLayoutEffect(() => {
    const el = scroller.current
    if (el && previousOffsets.current !== offsets) {
      el.scrollTop = anchoredScrollTop(previousOffsets.current, offsets, el.scrollTop, GAP)
    }
    previousOffsets.current = offsets
  }, [offsets])

  useEffect(() => {
    setPageInput(String(page))
  }, [page])

  useEffect(() => {
    setZoomInput(`${Math.round(zoom * 100)}%`)
  }, [zoom])

  const jumpToPage = useCallback(
    (targetPage: number) => {
      if (!Number.isSafeInteger(targetPage) || targetPage < 1 || targetPage > count) return
      setPage(targetPage)
      onOfferRef.current(null)
      if (scroller.current) {
        const nextTop = Math.max(0, (offsets[targetPage - 1] ?? GAP) - GAP)
        scroller.current.scrollTop = nextTop
        setViewportRange((prev) => ({ ...prev, top: nextTop }))
      }
    },
    [count, offsets]
  )

  const commitPage = (raw: string): void => {
    const parsed = parsePageNumber(raw, count)
    if (parsed !== null) jumpToPage(parsed)
    setPageInput(String(parsed ?? page))
  }

  const commitZoom = (raw: string): void => {
    const parsed = parseZoomPercent(raw)
    if (parsed !== null) setZoom(parsed)
    setEditingZoom(false)
  }

  const onScroll = (): void => {
    const el = scroller.current
    if (!el) return
    const currentTop = el.scrollTop
    setViewportRange({ top: currentTop, height: el.clientHeight || 900 })
    const currentPage = pageAt(offsets, currentTop + GAP + 20)
    if (currentPage !== page) setPage(currentPage)
  }

  // Keyboard shortcuts (Mod-f for search, Escape to close search/offer).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setFindOpen(true)
        requestAnimationFrame(() => findField.current?.focus())
      } else if (event.key === 'Escape') {
        setFindOpen(false)
        onOfferRef.current(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // In-PDF text search across pages (debounced 220ms).
  useEffect(() => {
    if (!findOpen || !pdf || !query.trim()) {
      setHits([])
      setSearching(false)
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = setTimeout(() => {
      void (async () => {
        const needle = query.trim().toLowerCase()
        const found: SearchHit[] = []
        for (let p = 1; p <= pdf.numPages && found.length < 60; p++) {
          if (cancelled) return
          let pageText = pageTextCache.current.get(p)
          if (pageText === undefined) {
            const pdfPage = await pdf.getPage(p)
            const content = await pdfPage.getTextContent()
            pageText = content.items
              .map((item) => ('str' in item ? item.str : ''))
              .join(' ')
              .replace(/\s+/g, ' ')
            pageTextCache.current.set(p, pageText)
          }
          const idx = pageText.toLowerCase().indexOf(needle)
          if (idx >= 0) {
            const start = Math.max(0, idx - 48)
            const end = Math.min(pageText.length, idx + needle.length + 72)
            const prefix = start > 0 ? '…' : ''
            const suffix = end < pageText.length ? '…' : ''
            found.push({ page: p, excerpt: `${prefix}${pageText.slice(start, end)}${suffix}` })
          }
        }
        if (!cancelled) {
          setHits(found)
          setSearching(false)
        }
      })().catch(() => {
        if (!cancelled) setSearching(false)
      })
    }, 220)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [findOpen, pdf, query])

  // "Ask about this" text selection listener on PDF TextLayer.
  useEffect(() => {
    const onMouseUp = (event: MouseEvent): void => {
      if ((event.target as Element | null)?.closest?.('.ask-about')) return
      const selection = window.getSelection()
      const text = quoteSelectionText(selection).trim()
      if (!selection || !text || !selection.rangeCount) {
        onOfferRef.current(null)
        return
      }
      const range = selection.getRangeAt(0)
      const toEl = (node: Node): Element | null => (node instanceof Element ? node : node.parentElement)
      const startLayer = toEl(range.startContainer)?.closest('[data-ask="pdf"]')
      const endLayer = toEl(range.endContainer)?.closest('[data-ask="pdf"]')
      if (!startLayer || !endLayer || !scroller.current?.contains(startLayer)) {
        onOfferRef.current(null)
        return
      }
      const box = range.getBoundingClientRect()
      if (!box.width && !box.height) {
        onOfferRef.current(null)
        return
      }
      const pageNumber = Number(startLayer.getAttribute('data-page')) || page
      const cloned = range.cloneRange()
      onOfferRef.current({
        quote: {
          text,
          source: 'pdf',
          filePath: file.path,
          isPrivateFile: !isInContext,
          pageNumber
        },
        x: box.left + box.width / 2,
        y: Math.max(60, box.top),
        onAttach: () => {
          markPdfHighlight(cloned)
          window.getSelection()?.removeAllRanges()
        }
      })
    }

    document.addEventListener('mouseup', onMouseUp)
    return () => document.removeEventListener('mouseup', onMouseUp)
  }, [file.path, isInContext, page])

  // Virtualized page window: render visible pages plus a 1-viewport buffer above/below.
  const visiblePages = useMemo(() => {
    if (!pdf) return []
    const minTop = viewportRange.top - viewportRange.height
    const maxBottom = viewportRange.top + viewportRange.height * 2
    const list: number[] = []
    for (let p = 1; p <= count; p++) {
      const top = offsets[p - 1] ?? 0
      const bottom = offsets[p] ?? top + base.height
      if (bottom >= minTop && top <= maxBottom) list.push(p)
    }
    return list
  }, [pdf, count, offsets, viewportRange, base.height])

  return (
    <div className="pdf-viewer">
      <div className="pdf-toolbar">
        <div className="pdf-toolbar-group">
          <button
            type="button"
            className="ghost pdf-tool-btn"
            aria-label="Previous page"
            title="Previous page"
            disabled={page <= 1}
            onClick={() => jumpToPage(page - 1)}
          >
            <WorkspaceIcon name="chevronUp" />
          </button>
          <form
            className="pdf-page-form"
            onSubmit={(event) => {
              event.preventDefault()
              commitPage(pageInput)
            }}
          >
            <input
              type="text"
              inputMode="numeric"
              aria-label="Current page"
              value={pageInput}
              onChange={(event) => setPageInput(event.target.value)}
              onBlur={() => commitPage(pageInput)}
            />
            <span className="pdf-page-count">/ {count}</span>
          </form>
          <button
            type="button"
            className="ghost pdf-tool-btn"
            aria-label="Next page"
            title="Next page"
            disabled={page >= count}
            onClick={() => jumpToPage(page + 1)}
          >
            <WorkspaceIcon name="chevronDown" />
          </button>
        </div>

        <div className="pdf-toolbar-group">
          <button
            type="button"
            className="ghost pdf-tool-btn"
            aria-label="Zoom out"
            title="Zoom out"
            onClick={() => setZoom((z) => stepZoom(z, 'out'))}
          >
            <WorkspaceIcon name="minus" />
          </button>
          {editingZoom ? (
            <input
              autoFocus
              className="pdf-zoom-input"
              type="text"
              aria-label="Zoom percentage"
              value={zoomInput}
              onChange={(event) => setZoomInput(event.target.value)}
              onBlur={() => commitZoom(zoomInput)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  commitZoom(zoomInput)
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setEditingZoom(false)
                }
              }}
            />
          ) : (
            <button
              type="button"
              className="ghost pdf-zoom-value"
              title="Click to set zoom"
              onClick={() => {
                setZoomInput(String(Math.round(zoom * 100)))
                setEditingZoom(true)
              }}
            >
              {Math.round(zoom * 100)}%
            </button>
          )}
          <button
            type="button"
            className="ghost pdf-tool-btn"
            aria-label="Zoom in"
            title="Zoom in"
            onClick={() => setZoom((z) => stepZoom(z, 'in'))}
          >
            <WorkspaceIcon name="plus" />
          </button>
          {Math.abs(zoom - 1) > 0.01 && (
            <button
              type="button"
              className="ghost pdf-tool-reset"
              onClick={() => setZoom(1)}
            >
              Reset
            </button>
          )}
        </div>

        <div className="pdf-toolbar-group pdf-toolbar-right">
          <button
            type="button"
            className={`ghost pdf-tool-btn${findOpen ? ' active' : ''}`}
            aria-label="Search in PDF"
            title="Search in PDF (⌘F)"
            onClick={() => {
              setFindOpen((open) => !open)
              if (!findOpen) requestAnimationFrame(() => findField.current?.focus())
            }}
          >
            <WorkspaceIcon name="search" />
          </button>
        </div>
      </div>

      {findOpen && (
        <div className="document-find" role="search" aria-label="Find in PDF">
          <div className="document-find-field">
            <input
              ref={findField}
              type="search"
              placeholder="Search inside PDF…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <button
              type="button"
              className="ghost pdf-tool-btn"
              aria-label="Close search"
              onClick={() => setFindOpen(false)}
            >
              <WorkspaceIcon name="close" />
            </button>
          </div>
          {query.trim() && (
            <div className="document-find-results">
              {searching && <p className="pdf-search-status">Searching…</p>}
              {!searching && hits.length === 0 && <p className="pdf-search-status">No matches found.</p>}
              {hits.map((hit, idx) => (
                <button
                  key={`${hit.page}-${idx}`}
                  type="button"
                  className="document-search-hit"
                  onClick={() => jumpToPage(hit.page)}
                >
                  <strong>Page {hit.page}</strong>
                  <span>{hit.excerpt}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="pdf-scroll" ref={scroller} onScroll={onScroll}>
        {loading && <div className="pdf-loading">Opening PDF…</div>}
        {error && (
          <div className="writing-file-view">
            <div className="writing-file-card" role="alert">
              <WorkspaceIcon name="warning" className="writing-file-card-icon" size={28} />
              <h2>{file.name}</h2>
              <p>{error}</p>
            </div>
          </div>
        )}
        {pdf && (
          <div className="pdf-pages" style={{ height: totalHeight }}>
            {visiblePages.map((pageNum) => (
              <PdfPage
                key={pageNum}
                pdf={pdf}
                number={pageNum}
                scale={pageScale(pageNum)}
                top={offsets[pageNum - 1] ?? GAP}
                measured={measured}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
