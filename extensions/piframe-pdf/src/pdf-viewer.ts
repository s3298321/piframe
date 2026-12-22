import * as pdfjsLib from 'pdfjs-dist'
import { AnnotationMode, type PDFDocumentLoadingTask, type PDFDocumentProxy } from 'pdfjs-dist'
import { createIcon } from './icons'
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
const HIGHLIGHT_NAME = 'piframe-pdf-ask-quote'
const THEME_APPLIED_EVENT = 'piframe:theme-applied'
const DEFAULT_PAGE_SIZE = { width: 612, height: 792 }
const INTERSECTION_ROOT_MARGIN = '800px 0px'
const PRINT_SCALE = 2
const MAX_PRINT_CANVAS_PIXELS = 12_000_000

let activeStyleMountCount = 0

function acquireStyles(): void {
  activeStyleMountCount += 1
  if (typeof document === 'undefined') return
  if (document.getElementById(STYLE_ELEMENT_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ELEMENT_ID
  style.textContent = stylesCss
  document.head.appendChild(style)
}

function releaseStyles(): void {
  activeStyleMountCount = Math.max(0, activeStyleMountCount - 1)
  if (activeStyleMountCount > 0 || typeof document === 'undefined') return
  document.getElementById(STYLE_ELEMENT_ID)?.remove()
}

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
  acquireStyles()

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
  let menuOpen = false
  let printing = false
  let activePrintRoot: HTMLDivElement | null = null
  let activePrintObjectUrls: string[] = []
  let activeAfterPrintHandler: (() => void) | null = null
  let searchTimer: ReturnType<typeof setTimeout> | null = null
  let searchGeneration = 0
  const pageTextCache = new Map<number, string>()

  let askOffer: FloatingAskOffer | null = null
  let pageSlots: PdfPageSlot[] = []
  const intersectedPages = new Set<number>()
  let intersectionObserver: IntersectionObserver | null = null
  let resizeObserver: ResizeObserver | null = null

  // --- Root layout ---
  const root = document.createElement('div')
  root.className = 'piframe-pdf-root'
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

  // Header (height & options menu match piframe-text-editor)
  const header = document.createElement('div')
  header.className = 'pdf-header'

  const titleEl = document.createElement('h1')
  titleEl.className = 'pdf-file-title'
  titleEl.textContent = fileName
  titleEl.title = filePath

  const badgeEl = document.createElement('span')
  badgeEl.className = 'pdf-badge'
  badgeEl.textContent = 'PDF'

  const menuHost = document.createElement('div')
  menuHost.className = 'workspace-menu-host'

  const menuTrigger = document.createElement('button')
  menuTrigger.type = 'button'
  menuTrigger.className = 'ghost workspace-menu-trigger'
  menuTrigger.setAttribute('aria-label', 'File options')
  menuTrigger.setAttribute('aria-expanded', 'false')
  menuTrigger.setAttribute('aria-haspopup', 'menu')
  menuTrigger.title = 'File options'
  menuTrigger.appendChild(createIcon('moreHorizontal', 16))
  menuHost.appendChild(menuTrigger)

  const menuPanel = document.createElement('div')
  menuPanel.className = 'workspace-options-panel'
  menuPanel.setAttribute('role', 'menu')
  menuPanel.style.display = 'none'

  const menuHeading = document.createElement('div')
  menuHeading.className = 'workspace-menu-heading'
  menuHeading.textContent = 'File options'
  menuPanel.appendChild(menuHeading)

  const printMenuItem = document.createElement('button')
  printMenuItem.type = 'button'
  printMenuItem.className = 'workspace-menu-item'
  printMenuItem.setAttribute('role', 'menuitem')
  printMenuItem.disabled = true
  const printMenuLabel = document.createElement('span')
  printMenuLabel.className = 'workspace-menu-label'
  printMenuLabel.textContent = 'Print…'
  const printMenuHint = document.createElement('span')
  printMenuHint.className = 'workspace-menu-hint'
  printMenuHint.textContent = '⌘P'
  printMenuItem.append(printMenuLabel, printMenuHint)
  menuPanel.appendChild(printMenuItem)

  let revealMenuItem: HTMLButtonElement | null = null
  if (ctx.onRevealInFinder) {
    revealMenuItem = document.createElement('button')
    revealMenuItem.type = 'button'
    revealMenuItem.className = 'workspace-menu-item'
    revealMenuItem.setAttribute('role', 'menuitem')
    const revealLabel = document.createElement('span')
    revealLabel.className = 'workspace-menu-label'
    revealLabel.textContent = 'Reveal in Finder'
    revealMenuItem.appendChild(revealLabel)
    menuPanel.appendChild(revealMenuItem)
  }

  menuHost.appendChild(menuPanel)
  header.append(titleEl, badgeEl, menuHost)

  // Toolbar
  const toolbar = document.createElement('div')
  toolbar.className = 'pdf-toolbar'

  // Page nav group
  const pageGroup = document.createElement('div')
  pageGroup.className = 'pdf-toolbar-group'

  const prevPageBtn = document.createElement('button')
  prevPageBtn.type = 'button'
  prevPageBtn.className = 'pdf-tool-btn'
  prevPageBtn.setAttribute('aria-label', 'Previous page')
  prevPageBtn.title = 'Previous page'
  prevPageBtn.disabled = true
  prevPageBtn.appendChild(createIcon('chevronUp'))

  const pageForm = document.createElement('form')
  pageForm.className = 'pdf-page-form'

  const pageInput = document.createElement('input')
  pageInput.type = 'text'
  pageInput.inputMode = 'numeric'
  pageInput.setAttribute('aria-label', 'Current page')
  pageInput.value = '1'
  pageInput.disabled = true

  const pageCountEl = document.createElement('span')
  pageCountEl.className = 'pdf-page-count'
  pageCountEl.textContent = '/ 0'

  pageForm.append(pageInput, pageCountEl)

  const nextPageBtn = document.createElement('button')
  nextPageBtn.type = 'button'
  nextPageBtn.className = 'pdf-tool-btn'
  nextPageBtn.setAttribute('aria-label', 'Next page')
  nextPageBtn.title = 'Next page'
  nextPageBtn.disabled = true
  nextPageBtn.appendChild(createIcon('chevronDown'))

  pageGroup.append(prevPageBtn, pageForm, nextPageBtn)

  // Zoom group
  const zoomGroup = document.createElement('div')
  zoomGroup.className = 'pdf-toolbar-group'

  const zoomOutBtn = document.createElement('button')
  zoomOutBtn.type = 'button'
  zoomOutBtn.className = 'pdf-tool-btn'
  zoomOutBtn.setAttribute('aria-label', 'Zoom out')
  zoomOutBtn.title = 'Zoom out'
  zoomOutBtn.appendChild(createIcon('minus'))

  const zoomValueBtn = document.createElement('button')
  zoomValueBtn.type = 'button'
  zoomValueBtn.className = 'pdf-zoom-value'
  zoomValueBtn.title = 'Click to set zoom'
  zoomValueBtn.textContent = formatZoomPercent(zoom)

  const zoomInput = document.createElement('input')
  zoomInput.type = 'text'
  zoomInput.className = 'pdf-zoom-input'
  zoomInput.setAttribute('aria-label', 'Zoom percentage')
  zoomInput.style.display = 'none'

  const zoomInBtn = document.createElement('button')
  zoomInBtn.type = 'button'
  zoomInBtn.className = 'pdf-tool-btn'
  zoomInBtn.setAttribute('aria-label', 'Zoom in')
  zoomInBtn.title = 'Zoom in'
  zoomInBtn.appendChild(createIcon('plus'))

  const fitWidthBtn = document.createElement('button')
  fitWidthBtn.type = 'button'
  fitWidthBtn.className = 'pdf-tool-text-btn active'
  fitWidthBtn.setAttribute('aria-label', 'Fit width')
  fitWidthBtn.title = 'Fit width'
  fitWidthBtn.append(createIcon('fitWidth', 14), document.createTextNode('Fit width'))

  zoomGroup.append(zoomOutBtn, zoomValueBtn, zoomInput, zoomInBtn, fitWidthBtn)

  // Right group (print & search)
  const rightGroup = document.createElement('div')
  rightGroup.className = 'pdf-toolbar-group pdf-toolbar-right'

  const printBtn = document.createElement('button')
  printBtn.type = 'button'
  printBtn.className = 'pdf-tool-btn'
  printBtn.setAttribute('aria-label', 'Print PDF')
  printBtn.title = 'Print PDF (⌘P)'
  printBtn.disabled = true
  printBtn.appendChild(createIcon('printer'))

  const searchToggleBtn = document.createElement('button')
  searchToggleBtn.type = 'button'
  searchToggleBtn.className = 'pdf-tool-btn'
  searchToggleBtn.setAttribute('aria-label', 'Search in PDF')
  searchToggleBtn.title = 'Search in PDF (⌘F)'
  searchToggleBtn.appendChild(createIcon('search'))

  rightGroup.append(printBtn, searchToggleBtn)
  toolbar.append(pageGroup, zoomGroup, rightGroup)

  // Find overlay
  const findOverlay = document.createElement('div')
  findOverlay.className = 'document-find'
  findOverlay.setAttribute('role', 'search')
  findOverlay.setAttribute('aria-label', 'Find in PDF')
  findOverlay.style.display = 'none'

  const findFieldRow = document.createElement('div')
  findFieldRow.className = 'document-find-field'

  const findInput = document.createElement('input')
  findInput.type = 'search'
  findInput.placeholder = 'Search inside PDF…'
  findInput.setAttribute('aria-label', 'Search inside PDF')

  const findCloseBtn = document.createElement('button')
  findCloseBtn.type = 'button'
  findCloseBtn.className = 'pdf-tool-btn'
  findCloseBtn.setAttribute('aria-label', 'Close search')
  findCloseBtn.appendChild(createIcon('close'))

  findFieldRow.append(findInput, findCloseBtn)

  const findResultsEl = document.createElement('div')
  findResultsEl.className = 'document-find-results'
  findResultsEl.style.display = 'none'

  findOverlay.append(findFieldRow, findResultsEl)

  // Scroll viewport
  const scroller = document.createElement('div')
  scroller.className = 'pdf-scroll'

  const loadingEl = document.createElement('div')
  loadingEl.className = 'pdf-loading'
  loadingEl.textContent = 'Opening PDF…'

  const stateView = document.createElement('div')
  stateView.className = 'pdf-state-view'
  stateView.style.display = 'none'

  const pagesEl = document.createElement('div')
  pagesEl.className = 'pdf-pages'
  pagesEl.style.display = 'none'

  scroller.append(loadingEl, stateView, pagesEl)

  // Floating "Ask about this" button
  const askButton = document.createElement('button')
  askButton.type = 'button'
  askButton.className = 'ask-about'
  askButton.textContent = 'Ask about this'
  askButton.style.display = 'none'
  askButton.addEventListener('mousedown', (event) => {
    event.preventDefault()
  })
  askButton.addEventListener('click', () => {
    if (!askOffer) return
    const current = askOffer
    renderAskOffer(null)
    current.onAttach?.()
    ctx.chat.askAbout(current.quote)
  })

  root.append(header, toolbar, findOverlay, scroller, askButton)
  container.appendChild(root)

  // --- Helpers ---
  const renderAskOffer = (offer: FloatingAskOffer | null): void => {
    askOffer = offer
    if (disposed || !offer) {
      askButton.style.display = 'none'
      return
    }
    const maxX = Math.max(72, (typeof window !== 'undefined' ? window.innerWidth : 800) - 72)
    const clampedX = Math.min(Math.max(offer.x, 72), maxX)
    const clampedY = Math.max(52, offer.y)
    askButton.style.left = `${clampedX}px`
    askButton.style.top = `${clampedY}px`
    askButton.style.display = ''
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

  const setMenuOpen = (open: boolean): void => {
    menuOpen = open
    menuPanel.style.display = open ? '' : 'none'
    menuTrigger.classList.toggle('open', open)
    menuTrigger.setAttribute('aria-expanded', String(open))
  }

  const cleanupPrintSheet = (): void => {
    if (activeAfterPrintHandler) {
      window.removeEventListener('afterprint', activeAfterPrintHandler)
      activeAfterPrintHandler = null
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
    printBtn.title = printing ? 'Preparing print…' : 'Print PDF (⌘P)'
    printMenuItem.disabled = !hasDoc || printing
    printMenuLabel.textContent = printing ? 'Preparing print…' : 'Print…'
    if (document.activeElement !== pageInput) {
      pageInput.value = hasDoc ? String(currentPage) : '0'
    }
    pageCountEl.textContent = `/ ${totalPages}`

    const formatted = formatZoomPercent(zoom)
    zoomValueBtn.textContent = formatted
    zoomValueBtn.style.display = editingZoom ? 'none' : ''
    zoomInput.style.display = editingZoom ? '' : 'none'
    fitWidthBtn.classList.toggle('active', Math.abs(zoom - 1) <= 0.01)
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
    setMenuOpen(false)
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

    const card = document.createElement('div')
    card.className = 'pdf-state-card'
    if (options.isError) {
      card.setAttribute('role', 'alert')
    }

    const icon = createIcon('warning', 28)
    icon.classList.add('pdf-state-icon')

    const h2 = document.createElement('h2')
    h2.textContent = headingText

    const p = document.createElement('p')
    p.textContent = detailText

    card.append(icon, h2, p)

    if (options.showRetry) {
      const retryBtn = document.createElement('button')
      retryBtn.type = 'button'
      retryBtn.className = 'pdf-btn'
      retryBtn.textContent = 'Retry'
      retryBtn.addEventListener('click', () => {
        void loadDocument({ preservePosition: false })
      })
      card.appendChild(retryBtn)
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
      if (findOpen && findInput.value.trim()) {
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
  const setFindOpen = (open: boolean): void => {
    findOpen = open
    findOverlay.style.display = open ? '' : 'none'
    searchToggleBtn.classList.toggle('active', open)
    if (open) {
      findInput.focus()
      findInput.select()
      if (findInput.value.trim()) scheduleSearch()
    } else if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
  }

  const renderSearchResults = (hits: SearchHit[], searching: boolean): void => {
    const trimmed = findInput.value.trim()
    if (!trimmed) {
      findResultsEl.style.display = 'none'
      findResultsEl.replaceChildren()
      return
    }
    findResultsEl.style.display = ''
    findResultsEl.replaceChildren()

    if (searching) {
      const status = document.createElement('p')
      status.className = 'pdf-search-status'
      status.textContent = 'Searching…'
      findResultsEl.appendChild(status)
      return
    }

    if (hits.length === 0) {
      const status = document.createElement('p')
      status.className = 'pdf-search-status'
      status.textContent = 'No matches found.'
      findResultsEl.appendChild(status)
      return
    }

    for (const hit of hits) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'document-search-hit'
      const strong = document.createElement('strong')
      strong.textContent = `Page ${hit.page}`
      const excerpt = document.createElement('span')
      excerpt.textContent = hit.excerpt
      btn.append(strong, excerpt)
      btn.addEventListener('click', () => {
        jumpToPage(hit.page)
      })
      findResultsEl.appendChild(btn)
    }
  }

  const scheduleSearch = (): void => {
    if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    const query = findInput.value.trim()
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
  prevPageBtn.addEventListener('click', () => {
    jumpToPage(currentPage - 1)
  })

  nextPageBtn.addEventListener('click', () => {
    jumpToPage(currentPage + 1)
  })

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

  zoomOutBtn.addEventListener('click', () => {
    setZoomFactor(stepZoom(zoom, 'out'))
  })

  zoomInBtn.addEventListener('click', () => {
    setZoomFactor(stepZoom(zoom, 'in'))
  })

  fitWidthBtn.addEventListener('click', () => {
    setZoomFactor(1)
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

  menuTrigger.addEventListener('click', (event) => {
    event.stopPropagation()
    setMenuOpen(!menuOpen)
  })

  printMenuItem.addEventListener('click', () => {
    setMenuOpen(false)
    void printDocument()
  })

  revealMenuItem?.addEventListener('click', () => {
    setMenuOpen(false)
    ctx.onRevealInFinder?.()
  })

  printBtn.addEventListener('click', () => {
    void printDocument()
  })

  searchToggleBtn.addEventListener('click', () => {
    setFindOpen(!findOpen)
  })

  findCloseBtn.addEventListener('click', () => {
    setFindOpen(false)
  })

  findInput.addEventListener('input', () => {
    scheduleSearch()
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
      setMenuOpen(false)
      setFindOpen(true)
      return
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'p') {
      event.preventDefault()
      void printDocument()
      return
    }
    if (event.key === 'Escape') {
      if (menuOpen) setMenuOpen(false)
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
    if (target?.closest?.('.ask-about')) return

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

  const onDocumentMouseDown = (event: MouseEvent): void => {
    if (!menuOpen) return
    if (!menuHost.contains(event.target as Node)) {
      setMenuOpen(false)
    }
  }

  window.addEventListener('keydown', onWindowKeyDown)
  window.addEventListener(THEME_APPLIED_EVENT, onThemeApplied)
  document.addEventListener('mousedown', onDocumentMouseDown)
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
    document.removeEventListener('mousedown', onDocumentMouseDown)
    document.removeEventListener('mouseup', onDocumentMouseUp)
    scroller.removeEventListener('scroll', onScroll)
    scroller.removeEventListener('wheel', onWheel)
    resizeObserver?.disconnect()
    resizeObserver = null
    offThemeChange?.()
    offTextScaleChange?.()
    offExternalChange?.()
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
