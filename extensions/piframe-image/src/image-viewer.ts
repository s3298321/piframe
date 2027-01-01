import { createStyleManager } from '@piframe/ui/core'
import {
  attachTooltip,
  createButton,
  createIconButton,
  createInput,
  createLoadingState,
  createStateCard,
  createToolbar,
  createToolbarGroup,
  createToolbarSeparator
} from '@piframe/ui/dom'
import {
  buildVersionedAssetUrl,
  clampZoom,
  computeFitZoom,
  formatByteSize,
  formatImageDimensions,
  formatImageMetaSummary,
  formatZoomPercent,
  getFileBasename,
  getFormatBadge,
  parseZoomPercent,
  stepZoom,
  wheelZoom
} from './image-utils'
import stylesCss from './styles.css?inline'
import type {
  FileHandlerContext,
  FileStatResult,
  ImageBackdropMode,
  ImageMetadata,
  ThemeState
} from './types'

const STYLE_ELEMENT_ID = 'piframe-image-styles'

const styleManager = createStyleManager(STYLE_ELEMENT_ID, stylesCss)

type ZoomMode = 'fit' | 'manual'

/**
 * Mounts the read-only raster image viewer into a piframe WorkspaceView container.
 * Streams image bytes over `piframe-asset://` via `ctx.files.getAssetUrl` with
 * SHA-256 cache-busting on external disk changes.
 */
export function mount(container: HTMLElement, ctx: FileHandlerContext): () => void {
  const releaseStyles = styleManager.acquire()

  const filePath = ctx.filePath
  const fileName = getFileBasename(filePath)

  let disposed = false
  let backdropMode: ImageBackdropMode = 'checkerboard'
  let zoomMode: ZoomMode = 'fit'
  let zoom = 1
  let editingZoom = false
  let metadata: ImageMetadata | null = null
  let currentHash: string | null = null
  let hasError = false
  let requestEpoch = 0
  let renderEpoch = 0
  let resizeObserver: ResizeObserver | null = null

  const tooltipCleanups: Array<() => void> = []
  const addTooltip = (target: HTMLElement, label: string) => {
    const handle = attachTooltip(target, label)
    tooltipCleanups.push(handle.destroy)
    return handle
  }

  // Drag-to-pan state
  let panning = false
  let panPointerId: number | null = null
  let panStartX = 0
  let panStartY = 0
  let panStartScrollLeft = 0
  let panStartScrollTop = 0

  // --- Root layout ---
  const root = document.createElement('div')
  root.className = 'pf-pane piframe-image-root'

  const applyTheme = (theme: ThemeState): void => {
    root.dataset.theme = theme.theme
    root.dataset.appearance = theme.effectiveAppearance
  }
  applyTheme(ctx.theme)

  // --- Core-owned Pane Header registration ---
  ctx.header?.setBadge(getFormatBadge(filePath))

  // --- Loading view ---
  const loadingEl = createLoadingState('Opening image…')

  // --- Main image view (toolbar + viewport + state card) ---
  const imageView = document.createElement('div')
  imageView.className = 'image-view'
  imageView.style.display = 'none'

  const toolbar = createToolbar({ ariaLabel: 'Image controls' })

  // Zoom group
  const zoomGroup = createToolbarGroup()

  const zoomOutBtn = createIconButton({
    icon: 'minus',
    size: 'sm',
    ariaLabel: 'Zoom out',
    onClick: () => setManualZoom(stepZoom(zoom, 'out'))
  })
  addTooltip(zoomOutBtn, 'Zoom out (⌘−)')

  const zoomValueBtn = createButton({
    label: formatZoomPercent(zoom),
    variant: 'ghost',
    size: 'sm',
    className: 'pf-btn--ink image-zoom-value',
    ariaLabel: 'Zoom percentage'
  })
  addTooltip(zoomValueBtn, 'Click to enter a custom zoom percentage')

  const zoomInput = createInput({
    type: 'text',
    size: 'sm',
    ariaLabel: 'Zoom percentage',
    className: 'image-zoom-input'
  })
  zoomInput.style.display = 'none'

  const zoomInBtn = createIconButton({
    icon: 'plus',
    size: 'sm',
    ariaLabel: 'Zoom in',
    onClick: () => setManualZoom(stepZoom(zoom, 'in'))
  })
  addTooltip(zoomInBtn, 'Zoom in (⌘+)')

  const fitBtn = createButton({
    label: 'Fit',
    icon: 'fit',
    iconSize: 13,
    variant: 'ghost',
    size: 'sm',
    active: true,
    ariaLabel: 'Fit to viewport',
    onClick: () => setFitZoom()
  })
  fitBtn.setAttribute('aria-pressed', 'true')
  addTooltip(fitBtn, 'Fit image to viewport (⌘0)')

  const actualSizeBtn = createButton({
    label: '100%',
    variant: 'ghost',
    size: 'sm',
    ariaLabel: 'Actual size',
    onClick: () => setManualZoom(1)
  })
  actualSizeBtn.setAttribute('aria-pressed', 'false')
  addTooltip(actualSizeBtn, 'Actual size — 100% (⌘1)')

  zoomGroup.append(zoomOutBtn, zoomValueBtn, zoomInput, zoomInBtn, fitBtn, actualSizeBtn)

  // Backdrop group
  const backdropGroup = createToolbarGroup()
  backdropGroup.setAttribute('role', 'group')
  backdropGroup.setAttribute('aria-label', 'Canvas background')

  const makeBackdropBtn = (
    mode: ImageBackdropMode,
    iconName: 'checkerboard' | 'sun' | 'moon',
    ariaLabel: string,
    tooltipText: string
  ): HTMLButtonElement => {
    const btn = createIconButton({
      icon: iconName,
      iconSize: 14,
      size: 'sm',
      active: mode === backdropMode,
      ariaLabel,
      onClick: () => {
        backdropMode = mode
        syncBackdropUi()
      }
    })
    btn.dataset.backdrop = mode
    btn.setAttribute('aria-pressed', String(mode === backdropMode))
    addTooltip(btn, tooltipText)
    return btn
  }

  const checkerBtn = makeBackdropBtn(
    'checkerboard',
    'checkerboard',
    'Transparency grid background',
    'Checkerboard background (shows transparent areas)'
  )
  const lightBgBtn = makeBackdropBtn(
    'light',
    'sun',
    'Light background',
    'Light background (white canvas)'
  )
  const darkBgBtn = makeBackdropBtn(
    'dark',
    'moon',
    'Dark background',
    'Dark background (dark canvas)'
  )
  backdropGroup.append(checkerBtn, lightBgBtn, darkBgBtn)

  // Right toolbar group (dimensions + file size)
  const toolbarSpacer = document.createElement('div')
  toolbarSpacer.className = 'pf-toolbar-spacer'

  const rightGroup = createToolbarGroup()
  const metaEl = document.createElement('span')
  metaEl.className = 'image-meta'
  const metaTooltip = addTooltip(metaEl, '')
  rightGroup.appendChild(metaEl)

  toolbar.append(zoomGroup, createToolbarSeparator(), backdropGroup, toolbarSpacer, rightGroup)

  // Viewport & stage
  const scroller = document.createElement('div')
  scroller.className = 'image-scroll'

  const stage = document.createElement('div')
  stage.className = 'image-stage'

  const canvasFrame = document.createElement('div')
  canvasFrame.className = 'image-canvas-frame'
  canvasFrame.dataset.backdrop = backdropMode

  const previewImg = document.createElement('img')
  previewImg.className = 'image-preview-img'
  previewImg.alt = fileName
  previewImg.draggable = false

  canvasFrame.appendChild(previewImg)
  stage.appendChild(canvasFrame)
  scroller.appendChild(stage)

  const stateView = document.createElement('div')
  stateView.className = 'pf-state-wrap'
  stateView.style.display = 'none'

  imageView.append(toolbar, scroller, stateView)
  root.append(loadingEl, imageView)
  container.appendChild(root)

  // --- Helpers ---
  const updatePannableState = (): void => {
    const canPan =
      scroller.scrollWidth > scroller.clientWidth + 1 ||
      scroller.scrollHeight > scroller.clientHeight + 1
    scroller.classList.toggle('pannable', canPan)
  }

  const applyPreviewDimensions = (): void => {
    if (!metadata) return
    const widthPx = Math.max(1, Math.round(metadata.width * zoom))
    const heightPx = Math.max(1, Math.round(metadata.height * zoom))
    previewImg.style.width = `${widthPx}px`
    previewImg.style.height = `${heightPx}px`
    previewImg.setAttribute('width', String(widthPx))
    previewImg.setAttribute('height', String(heightPx))
    updatePannableState()
  }

  const syncBackdropUi = (): void => {
    canvasFrame.dataset.backdrop = backdropMode
    for (const btn of [checkerBtn, lightBgBtn, darkBgBtn]) {
      const active = btn.dataset.backdrop === backdropMode
      btn.classList.toggle('is-active', active)
      btn.setAttribute('aria-pressed', String(active))
    }
  }

  const syncToolbarUi = (): void => {
    const hasRender = Boolean(metadata)
    zoomOutBtn.disabled = !hasRender
    zoomInBtn.disabled = !hasRender
    zoomValueBtn.disabled = !hasRender
    fitBtn.disabled = !hasRender
    actualSizeBtn.disabled = !hasRender

    const formatted = formatZoomPercent(zoom)
    const zoomLabel = zoomValueBtn.querySelector('.pf-btn-label')
    if (zoomLabel) {
      zoomLabel.textContent = formatted
    } else {
      zoomValueBtn.textContent = formatted
    }
    zoomValueBtn.style.display = editingZoom ? 'none' : ''
    zoomInput.style.display = editingZoom ? '' : 'none'

    const isFit = hasRender && zoomMode === 'fit'
    fitBtn.classList.toggle('is-active', isFit)
    fitBtn.setAttribute('aria-pressed', String(isFit))

    const isActual = hasRender && zoomMode === 'manual' && Math.abs(zoom - 1) <= 0.005
    actualSizeBtn.classList.toggle('is-active', isActual)
    actualSizeBtn.setAttribute('aria-pressed', String(isActual))

    if (metadata) {
      metaEl.textContent = formatImageMetaSummary(metadata.width, metadata.height, metadata.size)
      const dims = formatImageDimensions(metadata.width, metadata.height)
      metaTooltip.update(
        metadata.size !== null
          ? `${fileName} · ${dims} px · ${formatByteSize(metadata.size)}`
          : `${fileName} · ${dims} px`
      )
    } else {
      metaEl.textContent = ''
      metaTooltip.update('')
    }

    syncBackdropUi()
  }

  const recomputeFitIfNeeded = (): void => {
    if (!metadata || zoomMode !== 'fit') return
    const vw = scroller.clientWidth || 640
    const vh = scroller.clientHeight || 480
    zoom = computeFitZoom(vw, vh, metadata.width, metadata.height)
    applyPreviewDimensions()
    syncToolbarUi()
  }

  const setManualZoom = (nextZoom: number): void => {
    if (!metadata) return
    zoomMode = 'manual'
    zoom = clampZoom(nextZoom)
    applyPreviewDimensions()
    syncToolbarUi()
  }

  const setFitZoom = (): void => {
    if (!metadata) return
    zoomMode = 'fit'
    recomputeFitIfNeeded()
  }

  const showStateCard = (
    headingText: string,
    detailText: string,
    options: { isError: boolean; showRetry: boolean }
  ): void => {
    loadingEl.style.display = 'none'
    imageView.style.display = 'flex'
    scroller.style.display = 'none'
    stateView.style.display = 'flex'
    stateView.replaceChildren()

    const actions: HTMLElement[] = []
    if (options.showRetry) {
      actions.push(
        createButton({
          label: 'Retry',
          variant: 'primary',
          onClick: () => {
            void loadImage({ force: true })
          }
        })
      )
    }

    const card = createStateCard({
      icon: options.isError ? 'warning' : 'image',
      title: headingText,
      description: detailText,
      actions
    })
    if (options.isError) {
      card.setAttribute('role', 'alert')
    }

    stateView.appendChild(card)
  }

  const enterErrorState = (headingText: string, detailText: string): void => {
    hasError = true
    currentHash = null
    metadata = null
    editingZoom = false
    previewImg.onload = null
    previewImg.onerror = null
    previewImg.removeAttribute('src')
    syncToolbarUi()
    showStateCard(headingText, detailText, { isError: true, showRetry: true })
  }

  const loadImage = async (options: { force?: boolean } = {}): Promise<void> => {
    const reqId = ++requestEpoch
    const force = Boolean(options.force)

    try {
      const stat: FileStatResult | null =
        typeof ctx.files.stat === 'function' ? await ctx.files.stat(filePath) : null
      if (disposed || reqId !== requestEpoch) return

      const nextHash = stat?.hash || null
      if (!force && !hasError && nextHash && nextHash === currentHash) {
        return
      }

      if (stat && stat.size === 0) {
        renderEpoch += 1
        hasError = false
        currentHash = nextHash
        metadata = null
        editingZoom = false
        previewImg.onload = null
        previewImg.onerror = null
        previewImg.removeAttribute('src')
        syncToolbarUi()
        showStateCard(fileName, 'This image file is empty.', { isError: false, showRetry: false })
        return
      }

      const assetUrl = await ctx.files.getAssetUrl(filePath)
      if (disposed || reqId !== requestEpoch) return

      const activeRenderEpoch = ++renderEpoch
      hasError = false
      currentHash = nextHash
      const fileSize = stat ? stat.size : null
      const versionToken = nextHash || String(activeRenderEpoch)
      const nextSrc = buildVersionedAssetUrl(assetUrl, versionToken)

      previewImg.onload = () => {
        if (disposed || activeRenderEpoch !== renderEpoch) return
        const natW = previewImg.naturalWidth
        const natH = previewImg.naturalHeight
        if (!Number.isFinite(natW) || !Number.isFinite(natH) || natW <= 0 || natH <= 0) {
          enterErrorState(
            'Unable to display image',
            'The image could not be decoded or reported empty dimensions.'
          )
          return
        }

        metadata = {
          width: natW,
          height: natH,
          size: fileSize
        }
        loadingEl.style.display = 'none'
        stateView.style.display = 'none'
        stateView.replaceChildren()
        imageView.style.display = 'flex'
        scroller.style.display = 'flex'

        if (zoomMode === 'fit') {
          recomputeFitIfNeeded()
        } else {
          applyPreviewDimensions()
          syncToolbarUi()
        }
      }

      previewImg.onerror = () => {
        if (disposed || activeRenderEpoch !== renderEpoch) return
        enterErrorState(
          'Unable to display image',
          'The browser could not decode this image file. It may be corrupted, locked, or in an unsupported format.'
        )
      }

      previewImg.src = nextSrc
    } catch (cause: unknown) {
      if (disposed || reqId !== requestEpoch) return
      renderEpoch += 1
      const detail = cause instanceof Error ? cause.message : String(cause)
      enterErrorState('Unable to display image', detail || 'Failed to read image file.')
    }
  }

  // --- Wire UI interactions ---
  const commitZoomInput = (): void => {
    if (!editingZoom) return
    const parsed = parseZoomPercent(zoomInput.value)
    editingZoom = false
    if (parsed !== null) {
      setManualZoom(parsed)
    } else {
      syncToolbarUi()
    }
  }

  zoomValueBtn.addEventListener('click', () => {
    if (!metadata) return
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

  // Wheel zoom (Ctrl/Cmd + wheel) and double-click Fit / 100% toggle
  const onWheel = (event: WheelEvent): void => {
    if (!metadata || (!event.ctrlKey && !event.metaKey)) return
    event.preventDefault()
    setManualZoom(wheelZoom(zoom, event.deltaY))
  }
  scroller.addEventListener('wheel', onWheel, { passive: false })

  scroller.addEventListener('dblclick', () => {
    if (!metadata) return
    if (zoomMode === 'fit') {
      setManualZoom(1)
    } else {
      setFitZoom()
    }
  })

  // Drag-to-pan
  const endPan = (): void => {
    if (!panning) return
    panning = false
    if (panPointerId !== null && typeof scroller.releasePointerCapture === 'function') {
      try {
        scroller.releasePointerCapture(panPointerId)
      } catch {
        // Ignore if not captured.
      }
    }
    panPointerId = null
    scroller.classList.remove('panning')
  }

  scroller.addEventListener('pointerdown', (event: PointerEvent) => {
    if (event.button !== 0 || !scroller.classList.contains('pannable')) return
    panning = true
    panPointerId = event.pointerId
    panStartX = event.clientX
    panStartY = event.clientY
    panStartScrollLeft = scroller.scrollLeft
    panStartScrollTop = scroller.scrollTop
    scroller.classList.add('panning')
    if (typeof scroller.setPointerCapture === 'function') {
      try {
        scroller.setPointerCapture(event.pointerId)
      } catch {
        // Ignore capture failure in test environments.
      }
    }
  })

  scroller.addEventListener('pointermove', (event: PointerEvent) => {
    if (!panning) return
    scroller.scrollLeft = panStartScrollLeft - (event.clientX - panStartX)
    scroller.scrollTop = panStartScrollTop - (event.clientY - panStartY)
  })

  scroller.addEventListener('pointerup', endPan)
  scroller.addEventListener('pointercancel', endPan)

  // ResizeObserver for auto-fit updates
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => {
      if (disposed || !metadata) return
      if (zoomMode === 'fit') {
        recomputeFitIfNeeded()
      } else {
        updatePannableState()
      }
    })
    resizeObserver.observe(scroller)
  }

  // Window keyboard shortcuts (guarded against parked [inert] views & editable targets)
  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (disposed || !root.isConnected || root.closest('[inert]') || !metadata) return

    const target = event.target as HTMLElement | null
    const isEditable =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target?.isContentEditable
    if (isEditable) return

    if ((event.metaKey || event.ctrlKey) && !event.altKey) {
      if (event.key === '=' || event.key === '+') {
        event.preventDefault()
        setManualZoom(stepZoom(zoom, 'in'))
      } else if (event.key === '-') {
        event.preventDefault()
        setManualZoom(stepZoom(zoom, 'out'))
      } else if (event.key === '0') {
        event.preventDefault()
        setFitZoom()
      } else if (event.key === '1') {
        event.preventDefault()
        setManualZoom(1)
      }
    }
  }

  window.addEventListener('keydown', onWindowKeyDown)

  const offThemeChange = ctx.onThemeChange?.((nextTheme) => {
    applyTheme(nextTheme)
  })

  const offExternalChange = ctx.onExternalChange?.(() => {
    if (disposed) return
    void loadImage({ force: false })
  })

  syncToolbarUi()
  void loadImage({ force: true })

  // --- Cleanup ---
  return () => {
    disposed = true
    window.removeEventListener('keydown', onWindowKeyDown)
    offThemeChange?.()
    offExternalChange?.()
    resizeObserver?.disconnect()
    resizeObserver = null
    previewImg.onload = null
    previewImg.onerror = null
    for (const destroyTooltip of tooltipCleanups) {
      destroyTooltip()
    }
    tooltipCleanups.length = 0
    root.remove()
    releaseStyles()
  }
}

export default mount
