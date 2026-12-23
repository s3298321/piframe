import { createStyleManager } from '@piframe/ui/core'
import {
  attachTooltip,
  createAskAboutPill,
  createButton,
  createFilePaneHeader,
  createFindBar,
  createIconButton,
  createInput,
  createLoadingState,
  createStateCard,
  createToolbar,
  createToolbarGroup,
  createToolbarSeparator,
  type DomMenuItem
} from '@piframe/ui/dom'
import * as pdfjsLib from 'pdfjs-dist'
import { AnnotationMode, type PDFDocumentLoadingTask, type PDFDocumentProxy } from 'pdfjs-dist'
import { PdfPageSlot } from './page-renderer'
import {
  anchoredScrollTop,
  computePageOffsets,
  computePageWidth,
  formatZoomPercent,
  getFileBasename,
  PAGE_GAP,
  pageAt,
  parsePageNumber,
  parseZoomPercent,
  stepZoom,
  wheelZoom
} from './pdf-view'
import stylesCss from './styles.css?inline'
import type { FileHandlerContext, FloatingAskOffer, ThemeState } from './types'
import { configurePdfWorkerSrc, createManagedPdfWorker, type ManagedPdfWorker } from './worker'

// Configure workerSrc immediately on module load so PDF.js always points to the local bundle.
configurePdfWorkerSrc()

const STYLE_ELEMENT_ID = 'piframe-pdf-styles'
const PRINT_BODY_CLASS = 'piframe-pdf-printing'
const HIGHLIGHT_NAME = 'piframe-pdf-ask-quote'
const THEME_APPLIED_EVENT = 'piframe:theme-applied'
const DEFAULT_PAGE_SIZE = { width: 612, height: 792 }
const INTERSECTION_ROOT_MARGIN = '800px 0px'
const PRINT_SCALE = 2
const MAX_PRINT_CANVAS_PIXELS = 12_000_000

const styleManager = createStyleManager(STYLE_ELEMENT_ID, stylesCss)

function markPdfHighlight(range: Range | null): void {
  if (
    typeof CSS === 'undefined' ||
    !('highlights' in CSS) ||
    typeof Highlight === 'undefined'
  ) {
    return
  }
  if (range) {
    CSS.highlights.set(HIGHLIGHT_NAME, new Highlight(range))
  } else {
    CSS.highlights.delete(HIGHLIGHT_NAME)
  }
}

interface SearchHit {
  page: number
  excerpt: string
}

/**
 * Mounts the standalone PDF.js document viewer into a piframe WorkspaceView container.
 * Returns a cleanup function that cancels active renders, destroys the PDF document & worker,
 * unregisters listeners, and removes injected styles.
 */
export function mount(container: HTMLElement, ctx: FileHandlerContext): () => void {
  const releaseStyles = styleManager.acquire()

  const filePath = ctx.filePath
  const fileName = getFileBasename(filePath)

  let disposed = false
  let loadGeneration = 0
  let pdf: PDFDocumentProxy | null = null
  let loadingTask: PDFDocumentLoadingTask | undefined
  let managedWorker: ManagedPdfWorker | null = null
  let loadedHash: string | null = null

  let currentPage = 1
  let totalPages = 0
  let zoom = 1
  let editingZoom = false
  let paneWidth = 640
  let viewportHeight = 900
  let sizes: Record<number, { width: number; height: number }> = {}
  let offsets: number[] = [PAGE_GAP]

  let findOpen = false
  let printing = false
  let activePrintRoot: HTMLDivElement | null = null
  let activePrintObjectUrls: string[] = []
  let activeAfterPrintHandler: (() => void) | null = null
  let searchTimer: ReturnType<typeof setTimeout> | null = null
  let searchGeneration = 0
  let searchHits: SearchHit[] = []
  let activeHitIndex = -1
  const pageTextCache = new Map<number, string>()

  let askOffer: FloatingAskOffer | null = null
  let pageSlots: PdfPageSlot[] = []
  const intersectedPages = new Set<number>()
  let intersectionObserver: IntersectionObserver | null = null
  let resizeObserver: ResizeObserver | null = null

  const tooltipCleanups: Array<() => void> = []
  const addTooltip = (target: HTMLElement, label: string) => {
    const handle = attachTooltip(target, label)
    tooltipCleanups.push(handle.destroy)
    return handle
  }

  // --- Root layout ---
  const root = document.createElement('div')
  root.className = 'pf-pane piframe-pdf-root'
  const applyTextScale = (scale: number | undefined): void => {
    const safeScale =
      typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : 1
    root.style.setProperty('--reading-scale', String(safeScale))
  }
  applyTextScale(ctx.textScale)

  const applyTheme = (theme: ThemeState): void => {
    root.dataset.theme = theme.theme
    root.dataset.appearance = theme.effectiveAppearance
  }
  applyTheme(ctx.theme)

  // --- Standardized Pane Header + Options Menu ---
  const headerHandle = createFilePaneHeader({
    title: fileName,
    titleTooltip: filePath,
    badge: 'PDF',
    menuHeading: 'File options',
    menuLabel: 'File options',
    getMenuItems: (): DomMenuItem[] => {
      const hasDoc = Boolean(pdf && totalPages > 0)
      const items: DomMenuItem[] = [
        {
          id: 'print',
          label: printing ? 'Preparing print…' : 'Print…',
          icon: 'printer',
          hint: '⌘P',
          disabled: !hasDoc || printing,
          onSelect: () => {
            void printDocument()
          }
        }
      ]
      if (ctx.onRevealInFinder) {
        items.push({
          id: 'reveal',
          label: 'Reveal in Finder',
          icon: 'folderOpen',
          onSelect: () => {
            ctx.onRevealInFinder?.()
          }
        })
      }
      return items
    }
  })
  if (headerHandle.menuTrigger) {
    addTooltip(headerHandle.menuTrigger, 'File options')
  }

  // --- Toolbar ---
  const toolbar = createToolbar({ ariaLabel: 'PDF controls' })

  // Page nav group
  const pageGroup = createToolbarGroup()

  const prevPageBtn = createIconButton({
    icon: 'chevronUp',
    size: 'sm',
    ariaLabel: 'Previous page',
    disabled: true,
    onClick: () => jumpToPage(currentPage - 1)
  })
  addTooltip(prevPageBtn, 'Previous page')

  const pageForm = document.createElement('form')
  pageForm.className = 'pdf-page-form'

  const pageInput = createInput({
    type: 'text',
    size: 'sm',
    value: '1',
    ariaLabel: 'Current page',
    disabled: true,
    className: 'pdf-page-input'
  })
  pageInput.inputMode = 'numeric'

  const pageCountEl = document.createElement('span')
  pageCountEl.className = 'pdf-page-count'
  pageCountEl.textContent = '/ 0'

  pageForm.append(pageInput, pageCountEl)

  const nextPageBtn = createIconButton({
    icon: 'chevronDown',
    size: 'sm',
    ariaLabel: 'Next page',
    disabled: true,
    onClick: () => jumpToPage(currentPage + 1)
  })
  addTooltip(nextPageBtn, 'Next page')

  pageGroup.append(prevPageBtn, pageForm, nextPageBtn)

  // Zoom group
  const zoomGroup = createToolbarGroup()

  const zoomOutBtn = createIconButton({
    icon: 'minus',
    size: 'sm',
    ariaLabel: 'Zoom out',
    onClick: () => setZoomFactor(stepZoom(zoom, 'out'))
  })
  addTooltip(zoomOutBtn, 'Zoom out')

  const zoomValueBtn = createButton({
    label: formatZoomPercent(zoom),
    variant: 'ghost',
    size: 'sm',
    className: 'pf-btn--ink pdf-zoom-value',
    ariaLabel: 'Zoom percentage'
  })
  addTooltip(zoomValueBtn, 'Click to set zoom')

  const zoomInput = createInput({
    type: 'text',
    size: 'sm',
    ariaLabel: 'Zoom percentage',
    className: 'pdf-zoom-input'
  })
  zoomInput.style.display = 'none'

  const zoomInBtn = createIconButton({
    icon: 'plus',
    size: 'sm',
    ariaLabel: 'Zoom in',
    onClick: () => setZoomFactor(stepZoom(zoom, 'in'))
  })
  addTooltip(zoomInBtn, 'Zoom in')

  const fitWidthBtn = createButton({
    label: 'Fit width',
    icon: 'fitWidth',
    iconSize: 14,
    variant: 'ghost',
    size: 'sm',
    active: true,
    ariaLabel: 'Fit width',
    onClick: () => setZoomFactor(1)
  })
  fitWidthBtn.setAttribute('aria-pressed', 'true')
  addTooltip(fitWidthBtn, 'Fit width')

  zoomGroup.append(zoomOutBtn, zoomValueBtn, zoomInput, zoomInBtn, fitWidthBtn)

  // Right group (print & search)
  const toolbarSpacer = document.createElement('div')
  toolbarSpacer.className = 'pf-toolbar-spacer'

  const rightGroup = createToolbarGroup()

  const printBtn = createIconButton({
    icon: 'printer',
    size: 'sm',
    ariaLabel: 'Print PDF',
    disabled: true,
    onClick: () => {
      void printDocument()
    }
  })
  const printTooltip = addTooltip(printBtn, 'Print PDF (⌘P)')

  const searchToggleBtn = createIconButton({
    icon: 'search',
    size: 'sm',
    ariaLabel: 'Search in PDF',
    onClick: () => setFindOpen(!findOpen)
  })
  searchToggleBtn.setAttribute('aria-pressed', 'false')
  addTooltip(searchToggleBtn, 'Search in PDF (⌘F)')

  rightGroup.append(printBtn, searchToggleBtn)
  toolbar.append(pageGroup, createToolbarSeparator(), zoomGroup, toolbarSpacer, rightGroup)

  // --- Viewport wrapper (hosts floating find bar & scrollable pages) ---
  const viewportWrap = document.createElement('div')
  viewportWrap.className = 'pdf-viewport-wrap'

  const findBar = createFindBar({
    variant: 'floating',
    placeholder: 'Search inside PDF…',
    onInput: () => scheduleSearch(),
    onNext: () => stepSearchHit(1),
    onPrev: () => stepSearchHit(-1),
    onClose: () => setFindOpen(false)
  })
  findBar.input.setAttribute('aria-label', 'Search inside PDF')
  findBar.element.style.display = 'none'

  const findResultsEl = document.createElement('div')
  findResultsEl.className = 'document-find-results'
  findResultsEl.style.display = 'none'
  findBar.element.appendChild(findResultsEl)

  // Scroll viewport
  const scroller = document.createElement('div')
  scroller.className = 'pdf-scroll'

  const loadingEl = createLoadingState('Opening PDF…')

  const stateView = document.createElement('div')
  stateView.className = 'pf-state-wrap'
  stateView.style.display = 'none'

  const pagesEl = document.createElement('div')
  pagesEl.className = 'pdf-pages'
  pagesEl.style.display = 'none'

  scroller.append(loadingEl, stateView, pagesEl)
  viewportWrap.append(findBar.element, scroller)

  // Floating "Ask about this" pill
  const askPill = createAskAboutPill({
    onAsk: () => {
      if (!askOffer) return
      const current = askOffer
      renderAskOffer(null)
      current.onAttach?.()
      ctx.chat.askAbout(current.quote)
    }
  })

  root.append(headerHandle.element, toolbar, viewportWrap, askPill.element)
  container.appendChild(root)

  // --- Helpers ---
  const renderAskOffer = (offer: FloatingAskOffer | null): void => {
    askOffer = offer
    if (disposed || !offer) {
      askPill.hide()
      return
    }
    const maxX = Math.max(72, (typeof window !== 'undefined' ? window.innerWidth : 800) - 72)
    const clampedX = Math.min(Math.max(offer.x, 72), maxX)
    const clampedY = Math.max(52, offer.y)
    askPill.show(clampedX, clampedY)
  }

  const getBasePageSize = (): { width: number; height: number } => {
    return sizes[1] ?? Object.values(sizes)[0] ?? DEFAULT_PAGE_SIZE
  }

  const getPageScale = (pageNum: number): number => {
    const base = getBasePageSize()
    const pageWidth = computePageWidth(paneWidth, zoom, PAGE_GAP)
    const width = sizes[pageNum]?.width ?? base.width
    return pageWidth / (width > 0 ? width : base.width)
  }

  const cleanupPrintSheet = (): void => {
    if (activeAfterPrintHandler) {
      window.removeEventListener('afterprint', activeAfterPrintHandler)
      activeAfterPrintHandler = null
    }
    if (typeof document !== 'undefined') {
      document.body.classList.remove(PRINT_BODY_CLASS)
    }
    if (activePrintRoot) {
      activePrintRoot.remove()
      activePrintRoot = null
    }
    for (const url of activePrintObjectUrls) {
      try {
        URL.revokeObjectURL(url)
      } catch {
        // Ignore revoke errors.
      }
    }
    activePrintObjectUrls = []
  }

  const syncToolbarUi = (): void => {
    const hasDoc = Boolean(pdf && totalPages > 0)
    prevPageBtn.disabled = !hasDoc || currentPage <= 1
    nextPageBtn.disabled = !hasDoc || currentPage >= totalPages
    pageInput.disabled = !hasDoc
    printBtn.disabled = !hasDoc || printing
    printTooltip.update(printing ? 'Preparing print…' : 'Print PDF (⌘P)')
    if (document.activeElement !== pageInput) {
      pageInput.value = hasDoc ? String(currentPage) : '0'
    }
    pageCountEl.textContent = `/ ${totalPages}`

    const formatted = formatZoomPercent(zoom)
    const zoomLabel = zoomValueBtn.querySelector('.pf-btn-label')
    if (zoomLabel) {
      zoomLabel.textContent = formatted
    } else {
      zoomValueBtn.textContent = formatted
    }
    zoomValueBtn.style.display = editingZoom ? 'none' : ''
    zoomInput.style.display = editingZoom ? '' : 'none'
    const isFitWidth = Math.abs(zoom - 1) <= 0.01
    fitWidthBtn.classList.toggle('is-active', isFitWidth)
    fitWidthBtn.setAttribute('aria-pressed', String(isFitWidth))
  }

  const canvasToPrintNode = async (
    canvas: HTMLCanvasElement
  ): Promise<{ node: HTMLElement; objectUrl?: string }> => {
    if (typeof canvas.toBlob === 'function' && typeof URL.createObjectURL === 'function') {
      const blob = await new Promise<Blob | null>((resolve) => {
        try {
          canvas.toBlob((result) => resolve(result), 'image/png')
        } catch {
          resolve(null)
        }
      })
      if (blob) {
        try {
          const objectUrl = URL.createObjectURL(blob)
          const img = document.createElement('img')
          img.src = objectUrl
          img.alt = ''
          canvas.width = 0
          canvas.height = 0
          return { node: img, objectUrl }
        } catch {
          // Fall back to appending the canvas directly if object URLs are unsupported.
        }
      }
    }
    return { node: canvas }
  }

  const printDocument = async (): Promise<void> => {
    if (!pdf || totalPages <= 0 || printing || disposed) return
    const targetPdf = pdf
    const pageCount = totalPages
    headerHandle.menuHandle?.close(false)
    cleanupPrintSheet()

    printing = true
    syncToolbarUi()

    const printRoot = document.createElement('div')
    printRoot.className = 'piframe-pdf-print-root'
    printRoot.setAttribute('aria-hidden', 'true')
    const objectUrls: string[] = []

    try {
      for (let pageNum = 1; pageNum <= pageCount; pageNum += 1) {
        if (disposed || pdf !== targetPdf) return
        const page = await targetPdf.getPage(pageNum)
        if (disposed || pdf !== targetPdf) return

        const baseViewport = page.getViewport({ scale: 1 })
        const scale = Math.min(
          PRINT_SCALE,
          Math.sqrt(
            MAX_PRINT_CANVAS_PIXELS / Math.max(1, baseViewport.width * baseViewport.height)
          )
        )
        const viewport = page.getViewport({ scale })

        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.floor(viewport.width))
        canvas.height = Math.max(1, Math.floor(viewport.height))

        const renderTask = page.render({
          canvas,
          viewport,
          annotationMode: AnnotationMode.ENABLE
        })
        await renderTask.promise
        if (disposed || pdf !== targetPdf) {
          canvas.width = 0
          canvas.height = 0
          return
        }

        const { node, objectUrl } = await canvasToPrintNode(canvas)
        if (objectUrl) objectUrls.push(objectUrl)

        const pageWrap = document.createElement('div')
        pageWrap.className = 'piframe-pdf-print-page'
        pageWrap.appendChild(node)
        printRoot.appendChild(pageWrap)
      }

      if (disposed || pdf !== targetPdf) return
      document.body.classList.add(PRINT_BODY_CLASS)
      document.body.appendChild(printRoot)
      activePrintRoot = printRoot
      activePrintObjectUrls = objectUrls

      const onAfterPrint = (): void => {
        cleanupPrintSheet()
      }
      activeAfterPrintHandler = onAfterPrint
      window.addEventListener('afterprint', onAfterPrint)

      if (typeof window.print === 'function') {
        window.print()
      }
    } catch {
      document.body.classList.remove(PRINT_BODY_CLASS)
      for (const url of objectUrls) {
        try {
          URL.revokeObjectURL(url)
        } catch {
          // Ignore revoke errors.
        }
      }
      printRoot.remove()
    } finally {
      printing = false
      if (!disposed) {
        syncToolbarUi()
      }
    }
  }

  const showStateCard = (
    headingText: string,
    detailText: string,
    options: { isError?: boolean; showRetry?: boolean } = {}
  ): void => {
    loadingEl.style.display = 'none'
    pagesEl.style.display = 'none'
    stateView.style.display = 'flex'
    stateView.replaceChildren()

    const actions: HTMLElement[] = []
    if (options.showRetry) {
      actions.push(
        createButton({
          label: 'Retry',
          variant: 'secondary',
          onClick: () => {
            void loadDocument({ preservePosition: false })
          }
        })
      )
    }

    const card = createStateCard({
      icon: 'warning',
      title: headingText,
      description: detailText,
      actions
    })
    if (options.isError) {
      card.setAttribute('role', 'alert')
    }

    stateView.appendChild(card)
  }

  const updateVisiblePageRenders = (): void => {
    if (!pdf || pageSlots.length === 0) return

    const scrollTop = scroller.scrollTop
    const effectiveHeight = scroller.clientHeight || viewportHeight || 900
    const minTop = scrollTop - effectiveHeight
    const maxBottom = scrollTop + effectiveHeight * 2

    for (let index = 0; index < pageSlots.length; index += 1) {
      const pageNum = index + 1
      const slot = pageSlots[index]!
      const top = offsets[index] ?? PAGE_GAP
      const bottom = offsets[index + 1] ?? top + DEFAULT_PAGE_SIZE.height
      const inViewportWindow = bottom >= minTop && top <= maxBottom
      const shouldRender = inViewportWindow || intersectedPages.has(pageNum)

      if (shouldRender) {
        slot.activate(pdf, getPageScale(pageNum))
      } else {
        slot.deactivate()
      }
    }
  }

  const relayoutPages = (preserveAnchor: boolean): void => {
    if (!pdf || pageSlots.length === 0) return
    const previousOffsets = offsets
    const base = getBasePageSize()
    const pageWidth = computePageWidth(paneWidth, zoom, PAGE_GAP)
    const nextOffsets = computePageOffsets(totalPages, sizes, pageWidth, base, PAGE_GAP)
    offsets = nextOffsets

    const totalHeight = nextOffsets[nextOffsets.length - 1] ?? 0
    pagesEl.style.height = `${totalHeight}px`

    for (let index = 0; index < pageSlots.length; index += 1) {
      const pageNum = index + 1
      const slot = pageSlots[index]!
      const dim = sizes[pageNum] ?? base
      const scale = getPageScale(pageNum)
      const top = nextOffsets[index] ?? PAGE_GAP
      slot.setGeometry(top, dim.width * scale, dim.height * scale, scale)
    }

    if (preserveAnchor && previousOffsets.length === nextOffsets.length && previousOffsets.length > 1) {
      scroller.scrollTop = anchoredScrollTop(previousOffsets, nextOffsets, scroller.scrollTop, PAGE_GAP)
    }

    updateVisiblePageRenders()
  }

  const handleMeasuredPage = (pageNum: number, width: number, height: number): void => {
    if (disposed) return
    const existing = sizes[pageNum]
    if (existing && existing.width === width && existing.height === height) return
    sizes[pageNum] = { width, height }
    relayoutPages(true)
  }

  const jumpToPage = (targetPage: number): void => {
    if (!pdf || !Number.isSafeInteger(targetPage) || targetPage < 1 || targetPage > totalPages) {
      return
    }
    currentPage = targetPage
    renderAskOffer(null)
    const nextTop = Math.max(0, (offsets[targetPage - 1] ?? PAGE_GAP) - PAGE_GAP)
    scroller.scrollTop = nextTop
    syncToolbarUi()
    updateVisiblePageRenders()
  }

  const setZoomFactor = (nextZoom: number): void => {
    if (!Number.isFinite(nextZoom) || nextZoom <= 0) return
    if (Math.abs(nextZoom - zoom) < 1e-5) {
      syncToolbarUi()
      return
    }
    zoom = nextZoom
    syncToolbarUi()
    relayoutPages(true)
  }

  const teardownPages = (): void => {
    intersectionObserver?.disconnect()
    intersectionObserver = null
    intersectedPages.clear()
    for (const slot of pageSlots) {
      slot.destroy()
    }
    pageSlots = []
    pagesEl.replaceChildren()
  }

  const destroyCurrentDocument = async (): Promise<void> => {
    const prevTask = loadingTask
    const prevWorker = managedWorker
    loadingTask = undefined
    managedWorker = null
    pdf = null
    totalPages = 0
    if (prevTask) {
      try {
        await prevTask.destroy()
      } catch {
        // Ignore teardown failures.
      }
    }
    prevWorker?.destroy()
  }

  const setupPageSlots = (doc: PDFDocumentProxy): void => {
    teardownPages()
    totalPages = doc.numPages
    sizes = {}

    if (typeof IntersectionObserver === 'function') {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          if (disposed || !pdf) return
          for (const entry of entries) {
            const pageAttr = (entry.target as HTMLElement).dataset.pdfPage
            const pageNum = Number(pageAttr)
            if (!Number.isInteger(pageNum) || pageNum < 1) continue
            if (entry.isIntersecting) {
              intersectedPages.add(pageNum)
            } else {
              intersectedPages.delete(pageNum)
            }
          }
          updateVisiblePageRenders()
        },
        {
          root: scroller,
          rootMargin: INTERSECTION_ROOT_MARGIN,
          threshold: 0
        }
      )
    }

    for (let pageNum = 1; pageNum <= totalPages; pageNum += 1) {
      const slot = new PdfPageSlot({
        pageNumber: pageNum,
        onMeasured: handleMeasuredPage
      })
      pageSlots.push(slot)
      pagesEl.appendChild(slot.element)
      intersectionObserver?.observe(slot.element)
    }
  }

  const loadDocument = async (options: {
    preservePosition: boolean
    skipIfSameHash?: boolean
  }): Promise<void> => {
    const generation = ++loadGeneration
    const savedPage = currentPage
    const savedScrollTop = scroller.scrollTop

    if (!options.preservePosition) {
      loadingEl.style.display = ''
      stateView.style.display = 'none'
      pagesEl.style.display = 'none'
    }

    let nextTask: PDFDocumentLoadingTask | undefined
    let nextWorker: ManagedPdfWorker | null = null

    try {
      const result = await ctx.files.readBytes(filePath)
      if (disposed || generation !== loadGeneration) return

      if (options.skipIfSameHash && loadedHash !== null && result.hash === loadedHash) {
        return
      }

      if (!result.bytes || result.bytes.byteLength === 0) {
        await destroyCurrentDocument()
        teardownPages()
        loadedHash = result.hash
        currentPage = 1
        syncToolbarUi()
        showStateCard(fileName, 'This PDF file is empty and has no pages to display.')
        return
      }

      // Clone bytes so PDF.js worker postMessage buffer transfer never detaches a shared buffer.
      const cleanBytes = new Uint8Array(result.bytes.byteLength)
      cleanBytes.set(result.bytes)

      configurePdfWorkerSrc()
      nextWorker = await createManagedPdfWorker()
      if (disposed || generation !== loadGeneration) {
        nextWorker?.destroy()
        return
      }

      nextTask = nextWorker
        ? pdfjsLib.getDocument({ data: cleanBytes, worker: nextWorker.worker })
        : pdfjsLib.getDocument({ data: cleanBytes })

      const nextDoc = await nextTask.promise
      if (disposed || generation !== loadGeneration) {
        await nextTask.destroy().catch(() => undefined)
        nextWorker?.destroy()
        return
      }

      if (!nextDoc || nextDoc.numPages <= 0) {
        await nextTask.destroy().catch(() => undefined)
        nextWorker?.destroy()
        await destroyCurrentDocument()
        teardownPages()
        loadedHash = result.hash
        currentPage = 1
        syncToolbarUi()
        showStateCard(fileName, 'This PDF document contains no pages.')
        return
      }

      await destroyCurrentDocument()
      if (disposed || generation !== loadGeneration) {
        await nextTask.destroy().catch(() => undefined)
        nextWorker?.destroy()
        return
      }

      loadingTask = nextTask
      managedWorker = nextWorker
      pdf = nextDoc
      loadedHash = result.hash
      pageTextCache.clear()
      markPdfHighlight(null)
      renderAskOffer(null)

      loadingEl.style.display = 'none'
      stateView.style.display = 'none'
      pagesEl.style.display = ''

      setupPageSlots(nextDoc)
      currentPage = options.preservePosition
        ? Math.min(Math.max(1, savedPage), nextDoc.numPages)
        : 1

      relayoutPages(false)

      if (options.preservePosition) {
        const maxScroll = Math.max(0, (offsets[offsets.length - 1] ?? 0) - (scroller.clientHeight || viewportHeight))
        scroller.scrollTop = Math.min(savedScrollTop, maxScroll)
        const restoredPage = pageAt(offsets, scroller.scrollTop + PAGE_GAP + 20)
        currentPage = Math.min(Math.max(1, restoredPage), nextDoc.numPages)
        updateVisiblePageRenders()
      } else {
        scroller.scrollTop = 0
      }

      syncToolbarUi()
      if (findOpen && findBar.input.value.trim()) {
        scheduleSearch()
      }
    } catch (cause: unknown) {
      if (nextTask) {
        void nextTask.destroy().catch(() => undefined)
      }
      nextWorker?.destroy()
      if (disposed || generation !== loadGeneration) return
      await destroyCurrentDocument()
      teardownPages()
      syncToolbarUi()
      showStateCard(fileName, cause instanceof Error ? cause.message : String(cause), {
        isError: true,
        showRetry: true
      })
    }
  }

  // --- In-PDF search ---
  const syncActiveSearchHit = (): void => {
    const buttons = findResultsEl.querySelectorAll<HTMLButtonElement>('.document-search-hit')
    buttons.forEach((btn, idx) => {
      btn.classList.toggle('is-active', idx === activeHitIndex)
    })
    if (searchHits.length === 0) {
      findBar.setCount('')
    } else if (activeHitIndex >= 0) {
      findBar.setCount(`${activeHitIndex + 1} / ${searchHits.length}`)
    } else {
      findBar.setCount(`${searchHits.length}`)
    }
  }

  const stepSearchHit = (direction: 1 | -1): void => {
    if (searchHits.length === 0) return
    if (activeHitIndex < 0) {
      activeHitIndex = direction > 0 ? 0 : searchHits.length - 1
    } else {
      activeHitIndex = (activeHitIndex + direction + searchHits.length) % searchHits.length
    }
    syncActiveSearchHit()
    const hit = searchHits[activeHitIndex]
    if (hit) jumpToPage(hit.page)
  }

  const setFindOpen = (open: boolean): void => {
    findOpen = open
    findBar.element.style.display = open ? '' : 'none'
    searchToggleBtn.classList.toggle('is-active', open)
    searchToggleBtn.setAttribute('aria-pressed', String(open))
    if (open) {
      findBar.focus()
      if (findBar.input.value.trim()) scheduleSearch()
    } else if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
  }

  const renderSearchResults = (hits: SearchHit[], searching: boolean): void => {
    searchHits = hits
    activeHitIndex = -1
    const trimmed = findBar.input.value.trim()
    if (!trimmed) {
      findResultsEl.style.display = 'none'
      findResultsEl.replaceChildren()
      findBar.setCount('')
      return
    }
    findResultsEl.style.display = ''
    findResultsEl.replaceChildren()

    if (searching) {
      findBar.setCount('…')
      const status = document.createElement('p')
      status.className = 'pdf-search-status'
      status.textContent = 'Searching…'
      findResultsEl.appendChild(status)
      return
    }

    if (hits.length === 0) {
      findBar.setCount('0')
      const status = document.createElement('p')
      status.className = 'pdf-search-status'
      status.textContent = 'No matches found.'
      findResultsEl.appendChild(status)
      return
    }

    hits.forEach((hit, idx) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'document-search-hit'
      const strong = document.createElement('strong')
      strong.textContent = `Page ${hit.page}`
      const excerpt = document.createElement('span')
      excerpt.textContent = hit.excerpt
      btn.append(strong, excerpt)
      btn.addEventListener('click', () => {
        activeHitIndex = idx
        syncActiveSearchHit()
        jumpToPage(hit.page)
      })
      findResultsEl.appendChild(btn)
    })
    syncActiveSearchHit()
  }

  const scheduleSearch = (): void => {
    if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    const query = findBar.input.value.trim()
    if (!findOpen || !pdf || !query) {
      renderSearchResults([], false)
      return
    }

    const generation = ++searchGeneration
    renderSearchResults([], true)

    searchTimer = setTimeout(() => {
      const activePdf = pdf
      if (!activePdf || disposed || generation !== searchGeneration) return

      void (async () => {
        const needle = query.toLowerCase()
        const found: SearchHit[] = []
        for (let p = 1; p <= activePdf.numPages && found.length < 60; p += 1) {
          if (disposed || generation !== searchGeneration) return
          let pageText = pageTextCache.get(p)
          if (pageText === undefined) {
            const pdfPage = await activePdf.getPage(p)
            const content = await pdfPage.getTextContent()
            pageText = content.items
              .map((item) => ('str' in item ? item.str : ''))
              .join(' ')
              .replace(/\s+/g, ' ')
            pageTextCache.set(p, pageText)
          }
          const idx = pageText.toLowerCase().indexOf(needle)
          if (idx >= 0) {
            const start = Math.max(0, idx - 48)
            const end = Math.min(pageText.length, idx + needle.length + 72)
            const prefix = start > 0 ? '…' : ''
            const suffix = end < pageText.length ? '…' : ''
            found.push({
              page: p,
              excerpt: `${prefix}${pageText.slice(start, end)}${suffix}`
            })
          }
        }
        if (!disposed && generation === searchGeneration) {
          renderSearchResults(found, false)
        }
      })().catch(() => {
        if (!disposed && generation === searchGeneration) {
          renderSearchResults([], false)
        }
      })
    }, 180)
  }

  // --- Wire UI events ---
  const commitPageInput = (): void => {
    const parsed = parsePageNumber(pageInput.value, totalPages)
    if (parsed !== null) {
      jumpToPage(parsed)
    }
    pageInput.value = totalPages > 0 ? String(parsed ?? currentPage) : '0'
  }

  pageForm.addEventListener('submit', (event) => {
    event.preventDefault()
    commitPageInput()
    pageInput.blur()
  })

  pageInput.addEventListener('blur', () => {
    commitPageInput()
  })

  const commitZoomInput = (): void => {
    if (!editingZoom) return
    const parsed = parseZoomPercent(zoomInput.value)
    editingZoom = false
    if (parsed !== null) {
      setZoomFactor(parsed)
    } else {
      syncToolbarUi()
    }
  }

  zoomValueBtn.addEventListener('click', () => {
    editingZoom = true
    zoomInput.value = String(Math.round(zoom * 100))
    syncToolbarUi()
    zoomInput.focus()
    zoomInput.select()
  })

  zoomInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      commitZoomInput()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      editingZoom = false
      syncToolbarUi()
    }
  })

  zoomInput.addEventListener('blur', () => {
    commitZoomInput()
  })

  const onScroll = (): void => {
    if (!pdf || totalPages <= 0) return
    const currentTop = scroller.scrollTop
    const nextPage = pageAt(offsets, currentTop + PAGE_GAP + 20)
    if (nextPage !== currentPage) {
      currentPage = nextPage
      syncToolbarUi()
    }
    updateVisiblePageRenders()
  }

  const onWheel = (event: WheelEvent): void => {
    if (!event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    setZoomFactor(wheelZoom(zoom, event.deltaY))
  }

  scroller.addEventListener('scroll', onScroll, { passive: true })
  scroller.addEventListener('wheel', onWheel, { passive: false })

  // Track scroller width/height with ResizeObserver
  const updateScrollerMetrics = (): void => {
    const nextWidth = scroller.clientWidth || 640
    const nextHeight = scroller.clientHeight || 900
    const widthChanged = nextWidth !== paneWidth
    paneWidth = nextWidth
    viewportHeight = nextHeight
    if (widthChanged && pdf) {
      relayoutPages(true)
    } else if (pdf) {
      updateVisiblePageRenders()
    }
  }

  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => {
      if (!disposed) updateScrollerMetrics()
    })
    resizeObserver.observe(scroller)
  }

  // Keyboard shortcuts
  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      headerHandle.menuHandle?.close(false)
      setFindOpen(true)
      return
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'p') {
      event.preventDefault()
      void printDocument()
      return
    }
    if (event.key === 'Escape') {
      headerHandle.menuHandle?.close(false)
      if (findOpen) setFindOpen(false)
      renderAskOffer(null)
      return
    }
    const target = event.target as HTMLElement | null
    const isEditable =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target?.isContentEditable
    if (isEditable) return

    if (event.metaKey || event.ctrlKey) {
      if (event.key === '=' || event.key === '+') {
        event.preventDefault()
        setZoomFactor(stepZoom(zoom, 'in'))
      } else if (event.key === '-') {
        event.preventDefault()
        setZoomFactor(stepZoom(zoom, 'out'))
      } else if (event.key === '0') {
        event.preventDefault()
        setZoomFactor(1)
      }
    }
  }

  // "Ask about this" text selection on PDF TextLayer
  const onDocumentMouseUp = (event: MouseEvent): void => {
    if (disposed) return
    const target = event.target as Element | null
    if (target?.closest?.('.pf-ask-about, .ask-about')) return

    const selection = window.getSelection()
    const selectedText = selection?.toString().trim() ?? ''
    if (!selection || !selectedText || !selection.rangeCount || selection.isCollapsed) {
      renderAskOffer(null)
      return
    }

    const range = selection.getRangeAt(0)
    const toEl = (node: Node): Element | null =>
      node instanceof Element ? node : node.parentElement
    const startLayer = toEl(range.startContainer)?.closest('[data-ask="pdf"]')
    const endLayer = toEl(range.endContainer)?.closest('[data-ask="pdf"]')
    if (!startLayer || !endLayer || !scroller.contains(startLayer)) {
      renderAskOffer(null)
      return
    }

    const box = range.getBoundingClientRect()
    if (!box.width && !box.height) {
      renderAskOffer(null)
      return
    }

    const parsedPage = Number(startLayer.getAttribute('data-page'))
    const pageNumber = Number.isInteger(parsedPage) && parsedPage > 0 ? parsedPage : currentPage
    const cloned = range.cloneRange()

    renderAskOffer({
      quote: {
        text: `[Page ${pageNumber}] ${selectedText}`,
        source: 'pdf',
        filePath,
        meta: { pageNumber }
      },
      x: box.left + box.width / 2,
      y: Math.max(60, box.top),
      onAttach: () => {
        markPdfHighlight(cloned)
        window.getSelection()?.removeAllRanges()
      }
    })
  }

  const onThemeApplied = (): void => {
    const docEl = document.documentElement
    const appearance = docEl.getAttribute('data-appearance')
    const themeAttr = docEl.getAttribute('data-theme')
    if (appearance === 'dark' || appearance === 'light') {
      root.dataset.appearance = appearance
    }
    if (themeAttr) {
      root.dataset.theme = themeAttr
    }
  }

  window.addEventListener('keydown', onWindowKeyDown)
  window.addEventListener(THEME_APPLIED_EVENT, onThemeApplied)
  document.addEventListener('mouseup', onDocumentMouseUp)

  const offThemeChange = ctx.onThemeChange?.((nextTheme) => {
    if (!disposed) applyTheme(nextTheme)
  })

  const offTextScaleChange = ctx.onTextScaleChange?.((nextScale) => {
    if (!disposed) applyTextScale(nextScale)
  })

  const offExternalChange = ctx.onExternalChange?.(() => {
    if (disposed) return
    void loadDocument({ preservePosition: true, skipIfSameHash: true })
  })

  syncToolbarUi()
  void loadDocument({ preservePosition: false })

  // --- Cleanup ---
  return () => {
    disposed = true
    loadGeneration += 1
    searchGeneration += 1
    if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    window.removeEventListener('keydown', onWindowKeyDown)
    window.removeEventListener(THEME_APPLIED_EVENT, onThemeApplied)
    document.removeEventListener('mouseup', onDocumentMouseUp)
    scroller.removeEventListener('scroll', onScroll)
    scroller.removeEventListener('wheel', onWheel)
    resizeObserver?.disconnect()
    resizeObserver = null
    offThemeChange?.()
    offTextScaleChange?.()
    offExternalChange?.()
    headerHandle.destroy()
    for (const destroyTooltip of tooltipCleanups) {
      destroyTooltip()
    }
    tooltipCleanups.length = 0
    cleanupPrintSheet()
    markPdfHighlight(null)
    renderAskOffer(null)
    teardownPages()
    void destroyCurrentDocument()
    root.remove()
    releaseStyles()
  }
}

export default mount
