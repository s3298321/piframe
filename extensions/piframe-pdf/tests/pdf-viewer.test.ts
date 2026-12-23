// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileBytesResult, FileHandlerContext, ThemeState } from '../src/types'

interface MockPageSpec {
  width?: number
  height?: number
  text?: string
  renderError?: Error
}

interface MockDocumentHandle {
  numPages: number
  pages: Map<
    number,
    {
      renderCalls: Array<{ scale: number; transform?: number[] }>
      cancelRender: ReturnType<typeof vi.fn>
      cancelTextLayer: ReturnType<typeof vi.fn>
    }
  >
  destroy: ReturnType<typeof vi.fn>
}

const pdfMockState = vi.hoisted(() => ({
  getDocumentImpl: null as null | ((params: { data: Uint8Array; worker?: unknown }) => unknown),
  lastReceivedData: null as Uint8Array | null,
  globalWorkerOptions: { workerSrc: '', workerPort: null as unknown }
}))

vi.mock('pdfjs-dist', () => {
  class MockTextLayer {
    private readonly container: HTMLElement
    private readonly items: Array<{ str: string }>
    cancelled = false

    constructor(params: {
      textContentSource: { items: Array<{ str: string }> }
      container: HTMLElement
    }) {
      this.container = params.container
      this.items = params.textContentSource.items ?? []
    }

    async render(): Promise<void> {
      if (this.cancelled) return
      for (const item of this.items) {
        const span = document.createElement('span')
        span.textContent = item.str
        this.container.appendChild(span)
      }
    }

    cancel(): void {
      this.cancelled = true
    }
  }

  return {
    AnnotationMode: { DISABLE: 0, ENABLE: 1 },
    GlobalWorkerOptions: pdfMockState.globalWorkerOptions,
    PDFWorker: {
      create: vi.fn((params: { port?: unknown }) => ({
        port: params?.port ?? null,
        destroy: vi.fn()
      }))
    },
    TextLayer: MockTextLayer,
    getDocument: vi.fn((params: { data: Uint8Array; worker?: unknown }) => {
      pdfMockState.lastReceivedData = params.data
      if (!pdfMockState.getDocumentImpl) {
        throw new Error('Mock getDocumentImpl not configured')
      }
      return pdfMockState.getDocumentImpl(params)
    })
  }
})

import * as pdfjsLib from 'pdfjs-dist'
import mount from '../src/pdf-viewer'
import { createManagedPdfWorker, resetPdfWorkerCache } from '../src/worker'

const BOND_THEME: ThemeState = {
  theme: 'bond',
  effectiveAppearance: 'dark',
  reducedTransparency: false
}

const PANDA_THEME: ThemeState = {
  theme: 'panda',
  effectiveAppearance: 'light',
  reducedTransparency: false
}

async function flushMicrotasks(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
  await new Promise((resolve) => setTimeout(resolve, 0))
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}

function createMockPdfDocument(specs: MockPageSpec[]): {
  task: { promise: Promise<unknown>; destroy: ReturnType<typeof vi.fn> }
  handle: MockDocumentHandle
} {
  const pages = new Map<
    number,
    {
      renderCalls: Array<{ scale: number; transform?: number[] }>
      cancelRender: ReturnType<typeof vi.fn>
      cancelTextLayer: ReturnType<typeof vi.fn>
    }
  >()

  const destroy = vi.fn(async () => undefined)

  const doc = {
    numPages: specs.length,
    getPage: vi.fn(async (pageNum: number) => {
      const spec = specs[pageNum - 1] ?? {}
      const width = spec.width ?? 600
      const height = spec.height ?? 800
      let entry = pages.get(pageNum)
      if (!entry) {
        entry = {
          renderCalls: [],
          cancelRender: vi.fn(),
          cancelTextLayer: vi.fn()
        }
        pages.set(pageNum, entry)
      }

      return {
        userUnit: 1,
        getViewport: ({ scale }: { scale: number }) => ({
          width: width * scale,
          height: height * scale,
          scale
        }),
        getTextContent: vi.fn(async () => ({
          items: [{ str: spec.text ?? `Sample text on page ${pageNum}` }]
        })),
        render: vi.fn(
          (params: { viewport: { scale: number }; transform?: number[] }) => {
            entry!.renderCalls.push({
              scale: params.viewport.scale,
              transform: params.transform
            })
            return {
              promise: spec.renderError ? Promise.reject(spec.renderError) : Promise.resolve(),
              cancel: entry!.cancelRender
            }
          }
        )
      }
    }),
    destroy
  }

  return {
    task: {
      promise: Promise.resolve(doc),
      destroy
    },
    handle: {
      numPages: specs.length,
      pages,
      destroy
    }
  }
}

function createMockContext(options: {
  filePath?: string
  bytes?: Uint8Array
  hash?: string
  theme?: ThemeState
  readBytesError?: Error
} = {}) {
  const filePath = options.filePath ?? 'docs/paper.pdf'
  let currentBytes = options.bytes ?? new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])
  let currentHash = options.hash ?? 'hash-v1'
  let readError = options.readBytesError ?? null

  const externalListeners = new Set<() => void>()
  const themeListeners = new Set<(theme: ThemeState) => void>()

  const readBytes = vi.fn(async (_relPath: string): Promise<FileBytesResult> => {
    if (readError) throw readError
    return {
      path: filePath,
      name: filePath.split('/').pop() ?? filePath,
      extension: 'pdf',
      size: currentBytes.byteLength,
      mtimeMs: 1000,
      hash: currentHash,
      bytes: currentBytes
    }
  })

  const askAbout = vi.fn()
  const onRevealInFinder = vi.fn()

  const ctx: FileHandlerContext = {
    kind: 'fileHandler',
    extensionId: 'piframe-pdf',
    vaultPath: '/vault',
    filePath,
    externalChangeVersion: 0,
    theme: options.theme ?? BOND_THEME,
    files: { readBytes },
    chat: { askAbout },
    onExternalChange: (handler) => {
      externalListeners.add(handler)
      return () => externalListeners.delete(handler)
    },
    onThemeChange: (handler) => {
      themeListeners.add(handler)
      return () => themeListeners.delete(handler)
    },
    onRevealInFinder
  }

  return {
    ctx,
    spies: { readBytes, askAbout, onRevealInFinder },
    setDisk: (nextBytes: Uint8Array, nextHash: string, nextError: Error | null = null) => {
      currentBytes = nextBytes
      currentHash = nextHash
      readError = nextError
    },
    triggerExternalChange: () => {
      for (const listener of externalListeners) listener()
    },
    triggerThemeChange: (theme: ThemeState) => {
      for (const listener of themeListeners) listener(theme)
    }
  }
}

describe('piframe-pdf mount lifecycle and viewer features', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    vi.clearAllMocks()
    resetPdfWorkerCache()
    pdfMockState.lastReceivedData = null
    container = document.createElement('div')
    document.body.appendChild(container)
    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      value: 2
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    container.remove()
    document.getElementById('piframe-pdf-styles')?.remove()
  })

  it('loads PDF bytes via readBytes, clones buffer, renders HiDPI canvases + TextLayer, and cleans up styles on unmount', async () => {
    const { task, handle } = createMockPdfDocument([
      { text: 'First page intro' },
      { text: 'Second page methodology' },
      { text: 'Third page conclusion' }
    ])
    pdfMockState.getDocumentImpl = () => task

    const originalBytes = new Uint8Array([1, 2, 3, 4, 5])
    const { ctx, spies } = createMockContext({
      filePath: 'papers/study.pdf',
      bytes: originalBytes
    })

    const cleanup = mount(container, ctx)
    expect(document.getElementById('piframe-pdf-styles')).not.toBeNull()
    expect(container.querySelector('.pf-loading')?.textContent).toContain('Opening PDF')

    await flushMicrotasks()

    expect(spies.readBytes).toHaveBeenCalledWith('papers/study.pdf')
    expect(pdfjsLib.getDocument).toHaveBeenCalledTimes(1)
    // Verify clean copy was passed (distinct ArrayBuffer from caller's bytes)
    expect(pdfMockState.lastReceivedData).not.toBeNull()
    expect(pdfMockState.lastReceivedData).not.toBe(originalBytes)
    expect(pdfMockState.lastReceivedData!.buffer).not.toBe(originalBytes.buffer)
    expect(Array.from(pdfMockState.lastReceivedData!)).toEqual([1, 2, 3, 4, 5])

    // Header & toolbar state
    expect(container.querySelector('.pf-pane-title')?.textContent).toBe('study.pdf')
    expect(container.querySelector('.pdf-page-count')?.textContent).toBe('/ 3')
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Current page"]')?.value).toBe('1')
    expect(container.querySelector('.pdf-zoom-value')?.textContent).toBe('100%')

    // HiDPI canvas rendering (dpr = 2 -> transform [2,0,0,2,0,0]) and TextLayer spans
    const page1 = container.querySelector<HTMLElement>('.pdf-page[data-pdf-page="1"]')!
    const canvas1 = page1.querySelector('canvas')!
    expect(canvas1.dataset.rendered).toBe('true')
    expect(handle.pages.get(1)?.renderCalls[0]?.transform).toEqual([2, 0, 0, 2, 0, 0])
    expect(page1.querySelector('.textLayer')?.textContent).toContain('First page intro')

    // Cleanup removes DOM, injected style tag, and destroys PDF document
    cleanup()
    await flushMicrotasks()
    expect(container.querySelector('.piframe-pdf-root')).toBeNull()
    expect(document.getElementById('piframe-pdf-styles')).toBeNull()
    expect(handle.destroy).toHaveBeenCalledTimes(1)
  })

  it('uses IntersectionObserver for lazy page rendering and disconnects on cleanup', async () => {
    const observed = new Set<Element>()
    const observerState: {
      callback: ((entries: Array<{ target: Element; isIntersecting: boolean }>) => void) | null
    } = { callback: null }
    const disconnect = vi.fn()

    class MockIntersectionObserver {
      constructor(cb: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void) {
        observerState.callback = cb
      }
      observe(el: Element): void {
        observed.add(el)
      }
      unobserve(el: Element): void {
        observed.delete(el)
      }
      disconnect(): void {
        disconnect()
      }
    }
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)

    // 10 tall pages so page 10 is far outside the initial viewport window
    const specs: MockPageSpec[] = Array.from({ length: 10 }, (_, idx) => ({
      width: 600,
      height: 800,
      text: `Page ${idx + 1} content`
    }))
    const { task, handle } = createMockPdfDocument(specs)
    pdfMockState.getDocumentImpl = () => task

    const { ctx } = createMockContext()
    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    expect(observed.size).toBe(10)
    // Page 10 is far offscreen initially and not yet rendered
    expect(handle.pages.has(10)).toBe(false)

    // Simulate IntersectionObserver reporting page 10 entering visibility buffer
    const page10El = container.querySelector<HTMLElement>('.pdf-page[data-pdf-page="10"]')!
    observerState.callback?.([{ target: page10El, isIntersecting: true }])
    await flushMicrotasks()

    expect(handle.pages.has(10)).toBe(true)
    expect(page10El.querySelector('canvas')?.dataset.rendered).toBe('true')
    expect(page10El.querySelector('.textLayer')?.textContent).toContain('Page 10 content')

    // Simulate page 10 leaving intersection -> deactivated to reclaim canvas memory
    observerState.callback?.([{ target: page10El, isIntersecting: false }])
    expect(page10El.querySelector('canvas')?.width).toBe(0)
    expect(page10El.querySelector('canvas')?.dataset.rendered).toBeUndefined()

    cleanup()
    expect(disconnect).toHaveBeenCalled()
  })

  it('supports zoom in/out, fit width, editable zoom input, and Ctrl+wheel zoom', async () => {
    const { task } = createMockPdfDocument([{ text: 'Zoomable page' }, { text: 'Page two' }])
    pdfMockState.getDocumentImpl = () => task

    const { ctx } = createMockContext()
    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    const zoomInBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!
    const zoomOutBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom out"]')!
    const fitWidthBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Fit width"]')!
    const zoomValueBtn = container.querySelector<HTMLButtonElement>('.pdf-zoom-value')!
    const zoomInput = container.querySelector<HTMLInputElement>('.pdf-zoom-input')!
    const scroller = container.querySelector<HTMLDivElement>('.pdf-scroll')!

    expect(zoomValueBtn.textContent).toBe('100%')
    expect(fitWidthBtn.classList.contains('is-active')).toBe(true)

    zoomInBtn.click()
    expect(zoomValueBtn.textContent).toBe('125%')
    expect(fitWidthBtn.classList.contains('is-active')).toBe(false)

    zoomOutBtn.click()
    expect(zoomValueBtn.textContent).toBe('100%')

    // Edit zoom percentage via inline input
    zoomValueBtn.click()
    expect(zoomInput.style.display).not.toBe('none')
    zoomInput.value = '175%'
    zoomInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(zoomValueBtn.textContent).toBe('175%')

    // Invalid input does not change zoom
    zoomValueBtn.click()
    zoomInput.value = '999%'
    zoomInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(zoomValueBtn.textContent).toBe('175%')

    // Fit width resets to 100%
    fitWidthBtn.click()
    expect(zoomValueBtn.textContent).toBe('100%')
    expect(fitWidthBtn.classList.contains('is-active')).toBe(true)

    // Ctrl+wheel zooms smoothly
    const wheelEvent = new WheelEvent('wheel', {
      deltaY: -100,
      ctrlKey: true,
      cancelable: true
    })
    scroller.dispatchEvent(wheelEvent)
    expect(wheelEvent.defaultPrevented).toBe(true)
    expect(Number.parseInt(zoomValueBtn.textContent ?? '100', 10)).toBeGreaterThan(100)

    cleanup()
  })

  it('supports prev/next page buttons, jump-to-page input, and scroll page tracking', async () => {
    const { task } = createMockPdfDocument([
      { text: 'Page 1' },
      { text: 'Page 2' },
      { text: 'Page 3' },
      { text: 'Page 4' }
    ])
    pdfMockState.getDocumentImpl = () => task

    const { ctx } = createMockContext()
    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    const prevBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Previous page"]')!
    const nextBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')!
    const pageInput = container.querySelector<HTMLInputElement>('input[aria-label="Current page"]')!
    const pageForm = container.querySelector<HTMLFormElement>('.pdf-page-form')!
    const scroller = container.querySelector<HTMLDivElement>('.pdf-scroll')!

    expect(prevBtn.disabled).toBe(true)
    expect(nextBtn.disabled).toBe(false)
    expect(pageInput.value).toBe('1')

    // Next page
    nextBtn.click()
    expect(pageInput.value).toBe('2')
    expect(prevBtn.disabled).toBe(false)
    expect(scroller.scrollTop).toBeGreaterThan(0)

    // Jump directly to page 4
    pageInput.value = '4'
    pageForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    expect(pageInput.value).toBe('4')
    expect(nextBtn.disabled).toBe(true)

    // Invalid jump reverts to current page
    pageInput.value = '99'
    pageForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    expect(pageInput.value).toBe('4')

    // Previous page
    prevBtn.click()
    expect(pageInput.value).toBe('3')
    expect(nextBtn.disabled).toBe(false)

    // Scrolling back to top updates current page to 1
    scroller.scrollTop = 0
    scroller.dispatchEvent(new Event('scroll'))
    expect(pageInput.value).toBe('1')

    cleanup()
  })

  it('shows floating Ask about this button on PDF text selection and quotes with page number', async () => {
    const { task } = createMockPdfDocument([
      { text: 'Intro paragraph' },
      { text: 'Transformers use self-attention.' }
    ])
    pdfMockState.getDocumentImpl = () => task

    const { ctx, spies } = createMockContext({ filePath: 'papers/attention.pdf' })
    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    const page2Span = container.querySelector('.pdf-page[data-pdf-page="2"] .textLayer span')!
    expect(page2Span).not.toBeNull()
    const textNode = page2Span.firstChild!

    const range = document.createRange()
    range.setStart(textNode, 0)
    range.setEnd(textNode, textNode.textContent!.length)
    range.getBoundingClientRect = () =>
      ({
        left: 120,
        top: 220,
        right: 320,
        bottom: 240,
        width: 200,
        height: 20,
        x: 120,
        y: 220,
        toJSON: () => ({})
      }) as DOMRect

    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)

    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))

    const askBtn = container.querySelector<HTMLButtonElement>('.pf-ask-about')!
    expect(askBtn.hidden).toBe(false)
    expect(askBtn.textContent).toBe('Ask about this')

    askBtn.click()

    expect(spies.askAbout).toHaveBeenCalledTimes(1)
    expect(spies.askAbout).toHaveBeenCalledWith({
      text: '[Page 2] Transformers use self-attention.',
      source: 'pdf',
      filePath: 'papers/attention.pdf',
      meta: { pageNumber: 2 }
    })
    expect(askBtn.hidden).toBe(true)

    cleanup()
  })

  it('reloads on external changes preserving current page and skipping identical hashes', async () => {
    const first = createMockPdfDocument([
      { text: 'v1 page 1' },
      { text: 'v1 page 2' },
      { text: 'v1 page 3' }
    ])
    const second = createMockPdfDocument([
      { text: 'v2 page 1' },
      { text: 'v2 page 2 updated' },
      { text: 'v2 page 3' }
    ])

    let callIndex = 0
    pdfMockState.getDocumentImpl = () => {
      callIndex += 1
      return callIndex === 1 ? first.task : second.task
    }

    const { ctx, spies, setDisk, triggerExternalChange } = createMockContext({
      hash: 'hash-v1'
    })

    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    // Navigate to page 2
    container.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')!.click()
    const pageInput = container.querySelector<HTMLInputElement>('input[aria-label="Current page"]')!
    expect(pageInput.value).toBe('2')

    // Same hash external event -> skips PDF reload
    triggerExternalChange()
    await flushMicrotasks()
    expect(spies.readBytes).toHaveBeenCalledTimes(2)
    expect(pdfjsLib.getDocument).toHaveBeenCalledTimes(1)

    // New hash external event -> reloads and preserves page 2
    setDisk(new Uint8Array([9, 8, 7, 6]), 'hash-v2')
    triggerExternalChange()
    await flushMicrotasks()

    expect(pdfjsLib.getDocument).toHaveBeenCalledTimes(2)
    expect(first.handle.destroy).toHaveBeenCalledTimes(1)
    expect(pageInput.value).toBe('2')
    const page2Text = container.querySelector('.pdf-page[data-pdf-page="2"] .textLayer')?.textContent
    expect(page2Text).toContain('v2 page 2 updated')

    cleanup()
  })

  it('syncs Bond (dark) and Panda (light) theme state live and handles empty/error states with Retry', async () => {
    const valid = createMockPdfDocument([{ text: 'Recovered PDF' }])
    pdfMockState.getDocumentImpl = () => valid.task

    // 1. Start with a read error
    const { ctx, setDisk, triggerThemeChange } = createMockContext({
      theme: BOND_THEME,
      readBytesError: new Error('Disk read failed')
    })

    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    const root = container.querySelector<HTMLElement>('.piframe-pdf-root')!
    expect(root.dataset.theme).toBe('bond')
    expect(root.dataset.appearance).toBe('dark')

    // Live theme switch -> Panda (light)
    triggerThemeChange(PANDA_THEME)
    expect(root.dataset.theme).toBe('panda')
    expect(root.dataset.appearance).toBe('light')

    // Error card shown with alert role & Retry button
    const alertCard = container.querySelector('[role="alert"]')!
    expect(alertCard.textContent).toContain('Disk read failed')

    // Fix disk to empty PDF -> shows empty-PDF state
    setDisk(new Uint8Array(0), 'empty-hash', null)
    container.querySelector<HTMLButtonElement>('.pf-state-card .pf-btn')!.click()
    await flushMicrotasks()
    expect(container.textContent).toContain('empty')

    // Fix disk to valid PDF and reload via external change -> renders page
    setDisk(new Uint8Array([1, 2, 3]), 'valid-hash', null)
    cleanup()

    const { ctx: retryCtx, setDisk: setRetryDisk } = createMockContext({
      readBytesError: new Error('Temporary IO error')
    })
    const cleanup2 = mount(container, retryCtx)
    await flushMicrotasks()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Temporary IO error')

    setRetryDisk(new Uint8Array([1, 2, 3]), 'recovered-hash', null)
    container.querySelector<HTMLButtonElement>('.pf-state-card .pf-btn')!.click()
    await flushMicrotasks()
    expect(container.querySelector('.pdf-page[data-pdf-page="1"] .textLayer')?.textContent).toContain(
      'Recovered PDF'
    )

    cleanup2()
  })

  it('searches across PDF pages via Cmd/Ctrl+F and jumps to selected hit', async () => {
    const { task } = createMockPdfDocument([
      { text: 'Table of contents' },
      { text: 'Quantum entanglement experiment results' },
      { text: 'References and appendix' }
    ])
    pdfMockState.getDocumentImpl = () => task

    const { ctx } = createMockContext()
    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }))
    const findOverlay = container.querySelector<HTMLElement>('.pf-find-bar')!
    expect(findOverlay.style.display).not.toBe('none')

    const findInput = container.querySelector<HTMLInputElement>('input[type="search"]')!
    findInput.value = 'entanglement'
    findInput.dispatchEvent(new Event('input', { bubbles: true }))

    await new Promise((resolve) => setTimeout(resolve, 250))
    await flushMicrotasks()

    const hitBtn = container.querySelector<HTMLButtonElement>('.document-search-hit')!
    expect(hitBtn).not.toBeNull()
    expect(hitBtn.textContent).toContain('Page 2')

    hitBtn.click()
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Current page"]')?.value).toBe('2')

    cleanup()
  })

  it('creates a blob module worker from piframe-ext:// when Worker & fetch exist and cleans it up', async () => {
    const terminated = vi.fn()
    const createdUrls: string[] = []
    const revokedUrls: string[] = []

    class MockWorker {
      url: string
      options: WorkerOptions | undefined
      terminate = terminated
      constructor(url: string | URL, options?: WorkerOptions) {
        this.url = String(url)
        this.options = options
      }
    }

    vi.stubGlobal('Worker', MockWorker)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => '/* pdf worker stub */'
      }))
    )
    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    URL.createObjectURL = vi.fn(() => {
      const url = 'blob:piframe-test-worker'
      createdUrls.push(url)
      return url
    })
    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedUrls.push(url)
    })

    try {
      const managed = await createManagedPdfWorker(
        'piframe-ext://piframe-pdf/dist/piframe/pdf-viewer.mjs?v=1'
      )
      expect(managed).not.toBeNull()
      expect(pdfMockState.globalWorkerOptions.workerSrc).toBe(
        'piframe-ext://piframe-pdf/dist/piframe/pdf.worker.mjs'
      )
      expect(createdUrls).toEqual(['blob:piframe-test-worker'])
      expect(pdfjsLib.PDFWorker.create).toHaveBeenCalledTimes(1)

      managed!.destroy()
      expect(terminated).toHaveBeenCalledTimes(1)
      expect(revokedUrls).toEqual(['blob:piframe-test-worker'])
    } finally {
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
    }
  })

  it('never overlaps canvas render() calls when onMeasured triggers relayout or zoom interrupts a slow render', async () => {
    const activeCanvases = new Set<HTMLCanvasElement>()
    const deferredCancels: Array<() => void> = []
    let renderCountByPage = new Map<number, number>()
    let slowFirstZoomRender = false

    const doc = {
      numPages: 3,
      getPage: vi.fn(async (pageNum: number) => {
        // Page 2 has non-default A4 width (595 vs 612 placeholder) so onMeasured triggers relayout + re-activation
        const width = pageNum === 2 ? 595 : 612
        const height = 842
        return {
          userUnit: 1,
          getViewport: ({ scale }: { scale: number }) => ({
            width: width * scale,
            height: height * scale,
            scale
          }),
          getTextContent: vi.fn(async () => ({
            items: [{ str: `Invoice page ${pageNum}` }]
          })),
          render: vi.fn((params: { canvas: HTMLCanvasElement; viewport: { scale: number } }) => {
            const { canvas } = params
            if (activeCanvases.has(canvas)) {
              return {
                promise: Promise.reject(
                  new Error(
                    'Cannot use the same canvas during multiple render() operations. Use different canvas or ensure previous operations were cancelled or completed.'
                  )
                ),
                cancel: vi.fn()
              }
            }
            activeCanvases.add(canvas)
            renderCountByPage.set(pageNum, (renderCountByPage.get(pageNum) ?? 0) + 1)

            if (slowFirstZoomRender && pageNum === 1) {
              slowFirstZoomRender = false
              let rejectRender!: (err: Error) => void
              const promise = new Promise<void>((_resolve, reject) => {
                rejectRender = reject
              }).finally(() => {
                activeCanvases.delete(canvas)
              })
              return {
                promise,
                cancel: vi.fn(() => {
                  // Simulate async PDF.js cancellation settlement releasing the canvas on a later tick
                  deferredCancels.push(() => {
                    const err = new Error('Rendering cancelled')
                    err.name = 'RenderingCancelledException'
                    rejectRender(err)
                  })
                })
              }
            }

            const promise = new Promise<void>((resolve) => {
              setTimeout(() => {
                activeCanvases.delete(canvas)
                resolve()
              }, 10)
            })
            return {
              promise,
              cancel: vi.fn()
            }
          })
        }
      }),
      destroy: vi.fn(async () => undefined)
    }

    pdfMockState.getDocumentImpl = () => ({
      promise: Promise.resolve(doc),
      destroy: doc.destroy
    })

    const { ctx } = createMockContext({ filePath: 'invoices/facture.pdf' })
    const cleanup = mount(container, ctx)
    await new Promise((resolve) => setTimeout(resolve, 40))
    await flushMicrotasks()

    // Page 2 measured a different width than placeholder -> relayout must NOT cause concurrent canvas render error
    expect(container.querySelector('.pdf-page-error')).toBeNull()
    expect(
      container.querySelector<HTMLCanvasElement>('.pdf-page[data-pdf-page="2"] canvas')?.dataset
        .rendered
    ).toBe('true')

    // Now start a slow zoom render on Page 1, then immediately zoom again before cancel settles
    slowFirstZoomRender = true
    const zoomInBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!
    zoomInBtn.click()
    await flushMicrotasks()

    // Second zoom interrupts the slow render; canvas stays locked until deferredCancels runs
    zoomInBtn.click()
    await flushMicrotasks()
    expect(deferredCancels.length).toBe(1)
    expect(container.querySelector('.pdf-page-error')).toBeNull()

    // Release the cancelled render -> second render proceeds cleanly with zero error
    deferredCancels.shift()!()
    await new Promise((resolve) => setTimeout(resolve, 40))
    await flushMicrotasks()

    expect(container.querySelector('.pdf-page-error')).toBeNull()
    expect(
      container.querySelector<HTMLCanvasElement>('.pdf-page[data-pdf-page="1"] canvas')?.dataset
        .rendered
    ).toBe('true')
    expect(renderCountByPage.get(1)).toBeGreaterThanOrEqual(2)

    cleanup()
  })

  it('uses the three-dot File options menu with Reveal in Finder and Print, and matches header scale CSS', async () => {
    const { task } = createMockPdfDocument([
      { text: 'Page 1 content' },
      { text: 'Page 2 content' },
      { text: 'Page 3 content' }
    ])
    pdfMockState.getDocumentImpl = () => task

    const printSpy = vi.fn()
    vi.stubGlobal('print', printSpy)

    const { ctx, spies } = createMockContext({ filePath: 'invoices/facture.pdf' })
    const cleanup = mount(container, ctx)
    await flushMicrotasks()

    // Old direct Reveal in Finder button in header is replaced by the three-dot File options trigger
    expect(container.querySelector('.pf-pane-header button[aria-label="Reveal in Finder"]')).toBeNull()
    const menuTrigger = container.querySelector<HTMLButtonElement>(
      '.pf-pane-header button.workspace-menu-trigger[aria-label="File options"]'
    )!
    expect(menuTrigger).not.toBeNull()
    expect(menuTrigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.body.querySelector('.pf-menu-panel')).toBeNull()

    // Open menu -> contains Print… and Reveal in Finder
    menuTrigger.click()
    expect(menuTrigger.getAttribute('aria-expanded')).toBe('true')
    const menuPanel = document.body.querySelector<HTMLElement>('.pf-menu-panel')!
    expect(menuPanel).not.toBeNull()

    const items = Array.from(menuPanel.querySelectorAll<HTMLButtonElement>('.pf-menu-item'))
    const labels = items.map((el) => el.querySelector('.pf-menu-item-label')?.textContent)
    expect(labels).toEqual(['Print…', 'Reveal in Finder'])

    // Click Reveal in Finder -> triggers callback and closes menu
    items[1]!.click()
    expect(spies.onRevealInFinder).toHaveBeenCalledTimes(1)
    expect(document.body.querySelector('.pf-menu-panel')).toBeNull()

    // Reopen and close with outside click
    menuTrigger.click()
    expect(document.body.querySelector('.pf-menu-panel')).not.toBeNull()
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(document.body.querySelector('.pf-menu-panel')).toBeNull()

    // Print via toolbar button -> renders all 3 pages into .piframe-pdf-print-root, sets body print class, and invokes window.print()
    expect(document.body.classList.contains('piframe-pdf-printing')).toBe(false)
    const printBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Print PDF"]')!
    expect(printBtn).not.toBeNull()
    expect(printBtn.disabled).toBe(false)
    printBtn.click()
    await vi.waitFor(() => {
      expect(printSpy).toHaveBeenCalledTimes(1)
    })
    expect(document.body.classList.contains('piframe-pdf-printing')).toBe(true)
    const printRoot = document.body.querySelector('.piframe-pdf-print-root')
    expect(printRoot).not.toBeNull()
    expect(printRoot!.querySelectorAll('.piframe-pdf-print-page').length).toBe(3)

    // afterprint cleans up the temporary print sheet and removes body print class
    window.dispatchEvent(new Event('afterprint'))
    expect(document.body.querySelector('.piframe-pdf-print-root')).toBeNull()
    expect(document.body.classList.contains('piframe-pdf-printing')).toBe(false)

    // Cmd/Ctrl+P shortcut also triggers print
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', metaKey: true, bubbles: true }))
    await vi.waitFor(() => {
      expect(printSpy).toHaveBeenCalledTimes(2)
    })
    expect(document.body.querySelector('.piframe-pdf-print-root')).not.toBeNull()
    expect(document.body.classList.contains('piframe-pdf-printing')).toBe(true)

    // Unmount cleans up any lingering print sheet and removes body print class
    cleanup()
    expect(document.body.querySelector('.piframe-pdf-print-root')).toBeNull()
    expect(document.body.classList.contains('piframe-pdf-printing')).toBe(false)
  })
})
