import {
  AnnotationMode,
  TextLayer,
  type PDFDocumentProxy,
  type RenderTask
} from 'pdfjs-dist'

export interface PdfPageSlotOptions {
  pageNumber: number
  onMeasured: (pageNumber: number, width: number, height: number) => void
}

const MAX_CANVAS_PIXELS = 12_000_000

/**
 * Manages a single PDF page slot: HiDPI `<canvas>` rendering + selectable PDF.js `TextLayer`,
 * with cancellation and offscreen memory cleanup for virtualized/lazy scrolling.
 */
export class PdfPageSlot {
  readonly pageNumber: number
  readonly element: HTMLDivElement
  readonly canvas: HTMLCanvasElement
  readonly textLayerEl: HTMLDivElement

  private errorEl: HTMLParagraphElement | null = null
  private renderTask: RenderTask | undefined
  private textLayer: TextLayer | undefined
  private pendingRender: Promise<void> | null = null
  private renderGeneration = 0
  private active = false
  private renderedScale: number | null = null
  private readonly onMeasured: (pageNumber: number, width: number, height: number) => void

  constructor(options: PdfPageSlotOptions) {
    this.pageNumber = options.pageNumber
    this.onMeasured = options.onMeasured

    this.element = document.createElement('div')
    this.element.className = 'pdf-page'
    this.element.dataset.pdfPage = String(options.pageNumber)

    this.canvas = document.createElement('canvas')
    this.canvas.setAttribute('aria-label', `PDF page ${options.pageNumber}`)

    this.textLayerEl = document.createElement('div')
    this.textLayerEl.className = 'textLayer'
    this.textLayerEl.dataset.ask = 'pdf'
    this.textLayerEl.dataset.page = String(options.pageNumber)

    this.element.append(this.canvas, this.textLayerEl)
  }

  /** Position and size the page container according to the current layout/zoom. */
  setGeometry(top: number, width: number, height: number, scale: number): void {
    this.element.style.top = `${top}px`
    if (width > 0) this.element.style.width = `${width}px`
    if (height > 0) this.element.style.height = `${height}px`
    this.element.style.setProperty('--total-scale-factor', String(scale))
  }

  /** Render (or re-render at a new scale) this page's canvas and text layer. */
  activate(pdf: PDFDocumentProxy, scale: number): void {
    if (
      this.active &&
      this.renderedScale !== null &&
      Math.abs(this.renderedScale - scale) < 1e-4
    ) {
      return
    }

    this.cancelInFlight()
    this.active = true
    this.renderedScale = scale
    this.clearError()

    const generation = ++this.renderGeneration
    delete this.canvas.dataset.rendered
    delete this.element.dataset.rendered

    void (async () => {
      const page = await pdf.getPage(this.pageNumber)
      const content = await page.getTextContent()
      if (generation !== this.renderGeneration || !this.active) return

      const original = page.getViewport({ scale: 1 })
      this.onMeasured(this.pageNumber, original.width, original.height)
      // `onMeasured` can synchronously trigger relayout + re-activation at a new scale.
      if (generation !== this.renderGeneration || !this.active) return

      // PDF.js forbids overlapping render() calls on the same <canvas> until the
      // previous RenderTask promise has completely settled after cancellation.
      while (this.pendingRender) {
        const inflight = this.pendingRender
        this.cancelInFlight()
        await inflight
        if (generation !== this.renderGeneration || !this.active) return
      }

      const viewport = page.getViewport({ scale })

      this.element.style.width = `${viewport.width}px`
      this.element.style.height = `${viewport.height}px`
      this.element.style.setProperty(
        '--total-scale-factor',
        String(scale * (page.userUnit || 1))
      )

      const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
      const density = Math.min(
        dpr,
        2,
        Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, viewport.width * viewport.height))
      )
      this.canvas.width = Math.max(1, Math.floor(viewport.width * density))
      this.canvas.height = Math.max(1, Math.floor(viewport.height * density))
      this.canvas.style.width = `${viewport.width}px`
      this.canvas.style.height = `${viewport.height}px`

      this.textLayerEl.replaceChildren()

      const renderTask = page.render({
        canvas: this.canvas,
        viewport,
        transform: density === 1 ? undefined : [density, 0, 0, density, 0, 0],
        annotationMode: AnnotationMode.DISABLE
      })
      const textLayer = new TextLayer({
        textContentSource: content,
        container: this.textLayerEl,
        viewport
      })

      const renderSettled = Promise.resolve(renderTask.promise).then(
        () => undefined,
        () => undefined
      )
      this.renderTask = renderTask
      this.textLayer = textLayer
      this.pendingRender = renderSettled

      try {
        await Promise.all([renderTask.promise, textLayer.render()])
      } finally {
        if (this.pendingRender === renderSettled) this.pendingRender = null
        if (this.renderTask === renderTask) this.renderTask = undefined
        if (this.textLayer === textLayer) this.textLayer = undefined
      }
      if (generation !== this.renderGeneration || !this.active) return

      this.canvas.dataset.rendered = 'true'
      this.element.dataset.rendered = 'true'
    })().catch((cause: unknown) => {
      if (
        generation !== this.renderGeneration ||
        !this.active ||
        (cause as { name?: string })?.name === 'RenderingCancelledException'
      ) {
        return
      }
      this.showError(cause instanceof Error ? cause.message : String(cause))
    })
  }

  /** Cancel rendering and release canvas backing store when far offscreen. */
  deactivate(): void {
    if (!this.active && this.renderedScale === null) return
    this.active = false
    this.renderedScale = null
    this.renderGeneration += 1
    this.cancelInFlight()
    delete this.canvas.dataset.rendered
    delete this.element.dataset.rendered
    this.canvas.width = 0
    this.canvas.height = 0
    this.textLayerEl.replaceChildren()
    this.clearError()
  }

  /** Permanently tear down this page slot and remove its DOM node. */
  destroy(): void {
    this.deactivate()
    this.element.remove()
  }

  private cancelInFlight(): void {
    try {
      this.renderTask?.cancel()
    } catch {
      // Ignore cancellation errors.
    }
    try {
      this.textLayer?.cancel()
    } catch {
      // Ignore cancellation errors.
    }
    this.renderTask = undefined
    this.textLayer = undefined
  }

  private showError(message: string): void {
    if (!this.errorEl) {
      this.errorEl = document.createElement('p')
      this.errorEl.className = 'pdf-page-error'
      this.errorEl.setAttribute('role', 'alert')
      this.element.appendChild(this.errorEl)
    }
    this.errorEl.textContent = `Page ${this.pageNumber}: ${message}`
  }

  private clearError(): void {
    if (this.errorEl) {
      this.errorEl.remove()
      this.errorEl = null
    }
  }
}
