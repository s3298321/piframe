import { createSvgCodeEditor, type SvgCodeEditorHandle } from './code-editor'
import { createIcon } from './icons'
import {
  canStepReadingScale,
  clampReadingScale,
  formatReadingScale,
  parseReadingPercent,
  stepReadingScale
} from './reading-scale'
import stylesCss from './styles.css?inline'
import {
  clampZoom,
  computeFitZoom,
  formatByteSize,
  formatSvgDimensions,
  formatZoomPercent,
  getFileBasename,
  inspectSvgDocument,
  parseZoomPercent,
  stepZoom,
  wheelZoom,
  type SvgMetadata
} from './svg-utils'
import { createTooltipController } from './tooltip'
import type {
  FileHandlerContext,
  FloatingAskOffer,
  SvgBackdropMode,
  SvgViewMode,
  ThemeState
} from './types'

const STYLE_ELEMENT_ID = 'piframe-svg-styles'
const MAX_SVG_FILE_BYTES = 5 * 1024 * 1024
const AUTOSAVE_DELAY_MS = 500
const THEME_APPLIED_EVENT = 'piframe:theme-applied'

type SaveStatus = 'Saved' | 'Saving…' | 'Not saved' | ''
type ZoomMode = 'fit' | 'manual'

interface DraftState {
  path: string
  content: string
  savedContent: string
  hash: string
}

interface ConflictState {
  diskContent: string
  diskHash: string
  diskMtimeMs: number
}

let activeStyleMountCount = 0

function acquireStyles(): void {
  activeStyleMountCount += 1
  if (typeof document === 'undefined') return
  const existing = document.getElementById(STYLE_ELEMENT_ID)
  if (existing) {
    existing.textContent = stylesCss
    return
  }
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

function createSvgPreviewUrl(renderableSource: string): { url: string; revoke: () => void } {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined') {
    const blob = new Blob([renderableSource], { type: 'image/svg+xml;charset=utf-8' })
    const objectUrl = URL.createObjectURL(blob)
    return {
      url: objectUrl,
      revoke: () => {
        try {
          URL.revokeObjectURL(objectUrl)
        } catch {
          // Ignore revoke errors.
        }
      }
    }
  }
  return {
    url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(renderableSource)}`,
    revoke: () => {}
  }
}

/**
 * Mounts the SVG viewer & code editor into a piframe WorkspaceView container.
 * Opens in rendered image view by default and allows instant switching between
 * rendered view and syntax-highlighted code view.
 */
export function mount(container: HTMLElement, ctx: FileHandlerContext): () => void {
  acquireStyles()

  const filePath = ctx.filePath
  const fileName = getFileBasename(filePath)

  let disposed = false
  let viewMode: SvgViewMode = 'rendered'
  let backdropMode: SvgBackdropMode = 'checkerboard'
  let zoomMode: ZoomMode = 'fit'
  let zoom = 1
  let editingZoom = false
  let metadata: SvgMetadata | null = null
  let renderedSourceKey: string | null = null
  let activePreviewRevoke: (() => void) | null = null
  let renderGeneration = 0

  let draft: DraftState | null = null
  let conflict: ConflictState | null = null
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  let savingPromise: Promise<void> | null = null
  let copyFeedbackTimer: ReturnType<typeof setTimeout> | null = null

  let editorHandle: SvgCodeEditorHandle | null = null
  let wordWrap = false
  let menuOpen = false
  let textScale = clampReadingScale(ctx.textScale ?? 1)
  let currentTheme: ThemeState = ctx.theme
  let askOffer: FloatingAskOffer | null = null
  let resizeObserver: ResizeObserver | null = null
  let switchResizeObserver: ResizeObserver | null = null
  const tooltips = createTooltipController()

  // Drag-to-pan state
  let panning = false
  let panPointerId: number | null = null
  let panStartX = 0
  let panStartY = 0
  let panStartScrollLeft = 0
  let panStartScrollTop = 0

  // --- Root layout ---
  const root = document.createElement('div')
  root.className = 'piframe-svg-root'
  root.dataset.viewMode = viewMode
  root.style.setProperty('--reading-scale', String(textScale))

  const applyTheme = (theme: ThemeState): void => {
    currentTheme = theme
    root.dataset.theme = theme.theme
    root.dataset.appearance = theme.effectiveAppearance
  }
  applyTheme(ctx.theme)

  // --- Header ---
  const header = document.createElement('div')
  header.className = 'svg-header'

  const titleEl = document.createElement('h1')
  titleEl.className = 'svg-file-title'
  titleEl.textContent = fileName
  titleEl.title = filePath

  const badgeEl = document.createElement('span')
  badgeEl.className = 'svg-badge'
  badgeEl.textContent = 'SVG'

  const statusEl = document.createElement('span')
  statusEl.className = 'meta workspace-save-status'
  statusEl.setAttribute('role', 'status')
  statusEl.style.display = 'none'

  // Sliding pill Rendered / Code switch (matches opencourse .section-switch)
  const modeSwitch = document.createElement('div')
  modeSwitch.className = 'svg-mode-switch'
  modeSwitch.dataset.at = viewMode
  modeSwitch.setAttribute('role', 'radiogroup')
  modeSwitch.setAttribute('aria-label', 'SVG view mode')

  const modeThumb = document.createElement('span')
  modeThumb.className = 'svg-mode-switch-thumb'
  modeThumb.setAttribute('aria-hidden', 'true')

  const renderedModeBtn = document.createElement('button')
  renderedModeBtn.type = 'button'
  renderedModeBtn.setAttribute('role', 'radio')
  renderedModeBtn.setAttribute('aria-checked', 'true')
  renderedModeBtn.tabIndex = 0
  renderedModeBtn.dataset.mode = 'rendered'
  renderedModeBtn.textContent = 'Rendered'
  tooltips.attach(renderedModeBtn, 'Rendered image view (⇧⌘V)')

  const codeModeBtn = document.createElement('button')
  codeModeBtn.type = 'button'
  codeModeBtn.setAttribute('role', 'radio')
  codeModeBtn.setAttribute('aria-checked', 'false')
  codeModeBtn.tabIndex = -1
  codeModeBtn.dataset.mode = 'code'
  codeModeBtn.textContent = 'Code'
  tooltips.attach(codeModeBtn, 'SVG source code view (⇧⌘V)')

  modeSwitch.append(modeThumb, renderedModeBtn, codeModeBtn)

  // Options menu
  const menuHost = document.createElement('div')
  menuHost.className = 'workspace-menu-host'

  const menuTrigger = document.createElement('button')
  menuTrigger.type = 'button'
  menuTrigger.className = 'ghost workspace-menu-trigger'
  menuTrigger.setAttribute('aria-label', 'File options')
  menuTrigger.setAttribute('aria-expanded', 'false')
  menuTrigger.setAttribute('aria-haspopup', 'menu')
  menuTrigger.appendChild(createIcon('moreHorizontal', 16))
  tooltips.attach(menuTrigger, 'File options')
  menuHost.appendChild(menuTrigger)

  const menuPanel = document.createElement('div')
  menuPanel.className = 'workspace-options-panel'
  menuPanel.setAttribute('role', 'menu')
  menuPanel.style.display = 'none'

  const menuHeading = document.createElement('div')
  menuHeading.className = 'workspace-menu-heading'
  menuHeading.textContent = 'File options'
  menuPanel.appendChild(menuHeading)

  const wrapItem = document.createElement('button')
  wrapItem.type = 'button'
  wrapItem.className = 'workspace-menu-item'
  wrapItem.setAttribute('role', 'menuitemcheckbox')
  wrapItem.setAttribute('aria-checked', 'false')
  const wrapLabel = document.createElement('span')
  wrapLabel.className = 'workspace-menu-label'
  wrapLabel.textContent = 'Word wrap'
  const wrapHint = document.createElement('span')
  wrapHint.className = 'workspace-menu-hint'
  wrapHint.textContent = 'Off'
  wrapItem.append(wrapLabel, wrapHint)
  menuPanel.appendChild(wrapItem)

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
  header.append(titleEl, badgeEl, statusEl, modeSwitch, menuHost)

  // --- Error & Conflict banners ---
  const errorBanner = document.createElement('div')
  errorBanner.className = 'writing-error'
  errorBanner.setAttribute('role', 'alert')
  errorBanner.style.display = 'none'
  const errorText = document.createElement('span')
  const retryBtn = document.createElement('button')
  retryBtn.type = 'button'
  retryBtn.className = 'svg-btn secondary'
  retryBtn.textContent = 'Retry save'
  errorBanner.append(errorText, retryBtn)

  const conflictBanner = document.createElement('div')
  conflictBanner.className = 'writing-conflict-banner'
  conflictBanner.setAttribute('role', 'alert')
  conflictBanner.style.display = 'none'
  const conflictMsg = document.createElement('span')
  conflictMsg.textContent = 'External change detected on disk.'
  const conflictActions = document.createElement('div')
  conflictActions.className = 'writing-conflict-actions'
  const keepLocalBtn = document.createElement('button')
  keepLocalBtn.type = 'button'
  keepLocalBtn.className = 'svg-btn secondary'
  keepLocalBtn.textContent = 'Keep my edits'
  const reloadDiskBtn = document.createElement('button')
  reloadDiskBtn.type = 'button'
  reloadDiskBtn.className = 'svg-btn'
  reloadDiskBtn.textContent = 'Reload from disk'
  conflictActions.append(keepLocalBtn, reloadDiskBtn)
  conflictBanner.append(conflictMsg, conflictActions)

  // --- Loading & Large-file Warning views ---
  const loadingEl = document.createElement('div')
  loadingEl.className = 'svg-loading'
  loadingEl.textContent = 'Opening SVG…'

  const warningView = document.createElement('div')
  warningView.className = 'svg-state-view'
  warningView.style.display = 'none'

  // --- Rendered view (toolbar + image viewport) ---
  const renderedView = document.createElement('div')
  renderedView.className = 'svg-rendered-view'
  renderedView.style.display = 'none'

  const toolbar = document.createElement('div')
  toolbar.className = 'svg-toolbar'

  // Zoom group
  const zoomGroup = document.createElement('div')
  zoomGroup.className = 'svg-toolbar-group'

  const zoomOutBtn = document.createElement('button')
  zoomOutBtn.type = 'button'
  zoomOutBtn.className = 'svg-tool-btn'
  zoomOutBtn.setAttribute('aria-label', 'Zoom out')
  zoomOutBtn.appendChild(createIcon('minus'))
  tooltips.attach(zoomOutBtn, 'Zoom out (⌘−)')

  const zoomValueBtn = document.createElement('button')
  zoomValueBtn.type = 'button'
  zoomValueBtn.className = 'svg-zoom-value'
  zoomValueBtn.textContent = formatZoomPercent(zoom)
  tooltips.attach(zoomValueBtn, 'Click to enter a custom zoom percentage')

  const zoomInput = document.createElement('input')
  zoomInput.type = 'text'
  zoomInput.className = 'svg-zoom-input'
  zoomInput.setAttribute('aria-label', 'Zoom percentage')
  zoomInput.style.display = 'none'

  const zoomInBtn = document.createElement('button')
  zoomInBtn.type = 'button'
  zoomInBtn.className = 'svg-tool-btn'
  zoomInBtn.setAttribute('aria-label', 'Zoom in')
  zoomInBtn.appendChild(createIcon('plus'))
  tooltips.attach(zoomInBtn, 'Zoom in (⌘+)')

  const fitBtn = document.createElement('button')
  fitBtn.type = 'button'
  fitBtn.className = 'svg-tool-text-btn active'
  fitBtn.setAttribute('aria-label', 'Fit to viewport')
  fitBtn.append(createIcon('fit', 13), document.createTextNode('Fit'))
  tooltips.attach(fitBtn, 'Fit SVG to viewport (⌘0)')

  const actualSizeBtn = document.createElement('button')
  actualSizeBtn.type = 'button'
  actualSizeBtn.className = 'svg-tool-text-btn'
  actualSizeBtn.setAttribute('aria-label', 'Actual size')
  actualSizeBtn.textContent = '100%'
  tooltips.attach(actualSizeBtn, 'Actual size — 100% (⌘1)')

  zoomGroup.append(zoomOutBtn, zoomValueBtn, zoomInput, zoomInBtn, fitBtn, actualSizeBtn)

  const divider = document.createElement('div')
  divider.className = 'svg-toolbar-divider'
  divider.setAttribute('aria-hidden', 'true')

  // Backdrop group
  const backdropGroup = document.createElement('div')
  backdropGroup.className = 'svg-toolbar-group'
  backdropGroup.setAttribute('role', 'group')
  backdropGroup.setAttribute('aria-label', 'Canvas background')

  const makeBackdropBtn = (
    mode: SvgBackdropMode,
    iconName: 'checkerboard' | 'sun' | 'moon',
    ariaLabel: string,
    tooltipText: string
  ): HTMLButtonElement => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'svg-tool-btn'
    btn.dataset.backdrop = mode
    btn.setAttribute('aria-label', ariaLabel)
    btn.setAttribute('aria-pressed', String(mode === backdropMode))
    btn.appendChild(createIcon(iconName, 14))
    tooltips.attach(btn, tooltipText)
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

  // Right toolbar group (dimensions + copy)
  const rightGroup = document.createElement('div')
  rightGroup.className = 'svg-toolbar-group svg-toolbar-right'

  const dimensionsEl = document.createElement('span')
  dimensionsEl.className = 'svg-dimensions'
  const dimensionsTooltip = tooltips.attach(dimensionsEl, '')

  const copyBtn = document.createElement('button')
  copyBtn.type = 'button'
  copyBtn.className = 'svg-tool-btn'
  copyBtn.setAttribute('aria-label', 'Copy SVG code')
  copyBtn.appendChild(createIcon('copy', 14))
  const copyTooltip = tooltips.attach(copyBtn, 'Copy SVG source code')

  rightGroup.append(dimensionsEl, copyBtn)
  toolbar.append(zoomGroup, divider, backdropGroup, rightGroup)

  // Image viewport & error/empty state
  const scroller = document.createElement('div')
  scroller.className = 'svg-scroll'

  const stage = document.createElement('div')
  stage.className = 'svg-stage'

  const canvasFrame = document.createElement('div')
  canvasFrame.className = 'svg-canvas-frame'
  canvasFrame.dataset.backdrop = backdropMode

  const previewImg = document.createElement('img')
  previewImg.className = 'svg-preview-img'
  previewImg.alt = fileName
  previewImg.draggable = false

  canvasFrame.appendChild(previewImg)
  stage.appendChild(canvasFrame)
  scroller.appendChild(stage)

  const renderStateView = document.createElement('div')
  renderStateView.className = 'svg-state-view'
  renderStateView.style.display = 'none'

  renderedView.append(toolbar, scroller, renderStateView)

  // --- Code view ---
  const codeView = document.createElement('div')
  codeView.className = 'svg-code-view'
  codeView.style.display = 'none'

  const editorHost = document.createElement('div')
  editorHost.className = 'editor-host'
  codeView.appendChild(editorHost)

  // Floating reading-size pill (bottom-left, visible in Code view)
  const readingStrip = document.createElement('div')
  readingStrip.className = 'reading-size-strip'
  readingStrip.style.display = 'none'

  const readingGroup = document.createElement('div')
  readingGroup.className = 'reading-size'
  readingGroup.setAttribute('role', 'group')
  readingGroup.setAttribute('aria-label', 'Text size')
  readingGroup.addEventListener('mousedown', (event) => {
    if (!(event.target instanceof HTMLInputElement)) {
      event.preventDefault()
    }
  })

  const largerBtn = document.createElement('button')
  largerBtn.type = 'button'
  largerBtn.className = 'reading-size-larger'
  largerBtn.setAttribute('aria-label', 'Larger text')
  largerBtn.title = 'Larger text'
  largerBtn.innerHTML = 'A<span aria-hidden="true">+</span>'

  const valueBtn = document.createElement('button')
  valueBtn.type = 'button'
  valueBtn.className = 'reading-size-value'
  valueBtn.title = 'Type a text size'

  const valueInput = document.createElement('input')
  valueInput.type = 'text'
  valueInput.inputMode = 'numeric'
  valueInput.maxLength = 5
  valueInput.className = 'reading-size-field'
  valueInput.setAttribute('aria-label', 'Text size in percent, from 50 to 200')
  valueInput.style.display = 'none'

  const smallerBtn = document.createElement('button')
  smallerBtn.type = 'button'
  smallerBtn.className = 'reading-size-smaller'
  smallerBtn.setAttribute('aria-label', 'Smaller text')
  smallerBtn.title = 'Smaller text'
  smallerBtn.innerHTML = 'A<span aria-hidden="true">−</span>'

  readingGroup.append(largerBtn, valueBtn, valueInput, smallerBtn)
  readingStrip.appendChild(readingGroup)

  // Floating Ask-about-this button (for Code view selection)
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

  root.append(
    header,
    errorBanner,
    conflictBanner,
    loadingEl,
    warningView,
    renderedView,
    codeView,
    readingStrip,
    askButton
  )
  container.appendChild(root)

  // --- Helpers ---
  const setStatus = (next: SaveStatus): void => {
    if (disposed) return
    statusEl.textContent = next
    statusEl.style.display = next ? '' : 'none'
  }

  const setError = (message: string): void => {
    if (disposed) return
    errorText.textContent = message
    errorBanner.style.display = message ? 'flex' : 'none'
    retryBtn.style.display = message && !conflict && draft ? '' : 'none'
  }

  const setConflict = (next: ConflictState | null): void => {
    conflict = next
    if (disposed) return
    conflictBanner.style.display = next ? 'flex' : 'none'
    retryBtn.style.display = errorText.textContent && !next && draft ? '' : 'none'
  }

  const setMenuOpen = (open: boolean): void => {
    menuOpen = open
    menuTrigger.setAttribute('aria-expanded', String(open))
    menuTrigger.classList.toggle('open', open)
    menuPanel.style.display = open ? '' : 'none'
  }

  const renderAskOffer = (offer: FloatingAskOffer | null): void => {
    askOffer = offer
    if (disposed || !offer || viewMode !== 'code') {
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

  const revokePreviewUrl = (): void => {
    activePreviewRevoke?.()
    activePreviewRevoke = null
  }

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
      btn.classList.toggle('active', active)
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
    copyBtn.disabled = !draft

    zoomValueBtn.textContent = formatZoomPercent(zoom)
    zoomValueBtn.style.display = editingZoom ? 'none' : ''
    zoomInput.style.display = editingZoom ? '' : 'none'

    fitBtn.classList.toggle('active', hasRender && zoomMode === 'fit')
    actualSizeBtn.classList.toggle(
      'active',
      hasRender && zoomMode === 'manual' && Math.abs(zoom - 1) <= 0.005
    )

    if (metadata) {
      const dims = formatSvgDimensions(metadata)
      dimensionsEl.textContent = dims
      dimensionsTooltip.setLabel(
        metadata.viewBox
          ? `SVG dimensions (${dims}) · viewBox: ${metadata.viewBox.minX} ${metadata.viewBox.minY} ${metadata.viewBox.width} ${metadata.viewBox.height}`
          : `SVG dimensions (${dims})`
      )
    } else {
      dimensionsEl.textContent = ''
      dimensionsTooltip.setLabel('')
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

  const showRenderStateCard = (
    headingText: string,
    detailText: string,
    options: { isError?: boolean; showCodeAction?: boolean } = {}
  ): void => {
    scroller.style.display = 'none'
    renderStateView.style.display = 'flex'
    renderStateView.replaceChildren()

    const card = document.createElement('div')
    card.className = 'svg-state-card'
    if (options.isError) {
      card.setAttribute('role', 'alert')
    }

    const icon = createIcon(options.isError ? 'warning' : 'image', 28)
    icon.classList.add('svg-state-icon')

    const h2 = document.createElement('h2')
    h2.textContent = headingText

    const p = document.createElement('p')
    p.textContent = detailText

    card.append(icon, h2, p)

    if (options.showCodeAction !== false) {
      const actions = document.createElement('div')
      actions.className = 'svg-state-actions'

      const switchBtn = document.createElement('button')
      switchBtn.type = 'button'
      switchBtn.className = 'svg-btn'
      switchBtn.textContent = 'Switch to Code'
      switchBtn.addEventListener('click', () => {
        setViewMode('code')
      })
      actions.appendChild(switchBtn)
      card.appendChild(actions)
    }

    renderStateView.appendChild(card)
  }

  const renderSvgPreview = (source: string, force = false): void => {
    if (disposed) return
    if (!force && renderedSourceKey === source) {
      if (metadata) {
        if (zoomMode === 'fit') {
          recomputeFitIfNeeded()
        } else {
          applyPreviewDimensions()
          syncToolbarUi()
        }
      }
      return
    }

    renderedSourceKey = source
    const generation = ++renderGeneration
    const inspected = inspectSvgDocument(source)

    revokePreviewUrl()

    if (inspected.kind === 'empty') {
      metadata = null
      previewImg.removeAttribute('src')
      syncToolbarUi()
      showRenderStateCard(fileName, 'This SVG file is empty.', {
        isError: false,
        showCodeAction: true
      })
      return
    }

    if (inspected.kind === 'invalid') {
      metadata = null
      previewImg.removeAttribute('src')
      syncToolbarUi()
      showRenderStateCard('Invalid SVG markup', inspected.message, {
        isError: true,
        showCodeAction: true
      })
      return
    }

    metadata = inspected.metadata
    renderStateView.style.display = 'none'
    scroller.style.display = 'flex'

    const preview = createSvgPreviewUrl(inspected.renderableSource)
    activePreviewRevoke = preview.revoke

    previewImg.onload = () => {
      if (disposed || generation !== renderGeneration || !metadata) return
      if (
        !metadata.hasIntrinsicSize &&
        previewImg.naturalWidth > 0 &&
        previewImg.naturalHeight > 0
      ) {
        metadata = {
          ...metadata,
          width: previewImg.naturalWidth,
          height: previewImg.naturalHeight,
          hasIntrinsicSize: true
        }
      }
      if (zoomMode === 'fit') {
        recomputeFitIfNeeded()
      } else {
        applyPreviewDimensions()
        syncToolbarUi()
      }
    }

    previewImg.onerror = () => {
      if (disposed || generation !== renderGeneration) return
      metadata = null
      syncToolbarUi()
      showRenderStateCard(
        'Unable to render SVG image',
        'The browser could not render this SVG as an image. Switch to Code view to inspect its markup.',
        { isError: true, showCodeAction: true }
      )
    }

    previewImg.src = preview.url

    if (zoomMode === 'fit') {
      recomputeFitIfNeeded()
    } else {
      applyPreviewDimensions()
      syncToolbarUi()
    }
  }

  const ensureCodeEditorMounted = (): void => {
    if (disposed || !draft) return
    if (!editorHandle) {
      editorHost.replaceChildren()
      editorHandle = createSvgCodeEditor({
        parent: editorHost,
        filePath,
        initialDoc: draft.content,
        textScale,
        wordWrap,
        theme: currentTheme,
        onChange: handleDraftChange,
        onSave: () => {
          void flush()
        },
        onOffer: renderAskOffer
      })
    } else if (editorHandle.getDoc() !== draft.content) {
      editorHandle.setDocExternal(draft.content)
    }
  }

  const measureModeThumb = (): void => {
    const activeBtn = modeSwitch.querySelector<HTMLButtonElement>('[aria-checked="true"]')
    if (!activeBtn) return
    const bounds = activeBtn.getBoundingClientRect()
    const switchBounds = modeSwitch.getBoundingClientRect()
    if (bounds.width <= 0) return
    modeSwitch.style.setProperty('--svg-mode-thumb-x', `${bounds.left - switchBounds.left - 2}px`)
    modeSwitch.style.setProperty('--svg-mode-thumb-width', `${bounds.width}px`)
    if (modeSwitch.dataset.ready !== 'true') {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          if (!disposed) modeSwitch.dataset.ready = 'true'
        })
      } else {
        modeSwitch.dataset.ready = 'true'
      }
    }
  }

  const syncViewModeUi = (): void => {
    root.dataset.viewMode = viewMode
    modeSwitch.dataset.at = viewMode
    const isRendered = viewMode === 'rendered'

    renderedModeBtn.setAttribute('aria-checked', String(isRendered))
    renderedModeBtn.tabIndex = isRendered ? 0 : -1
    codeModeBtn.setAttribute('aria-checked', String(!isRendered))
    codeModeBtn.tabIndex = !isRendered ? 0 : -1
    measureModeThumb()

    if (!draft) return

    loadingEl.style.display = 'none'
    warningView.style.display = 'none'
    renderedView.style.display = isRendered ? 'flex' : 'none'
    codeView.style.display = isRendered ? 'none' : ''
    readingStrip.style.display = isRendered ? 'none' : ''

    if (isRendered) {
      renderAskOffer(null)
      renderSvgPreview(draft.content)
    } else {
      ensureCodeEditorMounted()
      editorHandle?.requestMeasure()
    }
  }

  const setViewMode = (nextMode: SvgViewMode): void => {
    if (viewMode === nextMode) return
    viewMode = nextMode
    syncViewModeUi()
    if (nextMode === 'code') {
      editorHandle?.focus()
    }
  }

  const syncReadingScaleUi = (): void => {
    root.style.setProperty('--reading-scale', String(textScale))
    const formatted = formatReadingScale(textScale)
    valueBtn.textContent = formatted
    valueBtn.setAttribute('aria-label', `Text size ${formatted}. Press to type a size`)
    largerBtn.disabled = !canStepReadingScale(textScale, 1)
    smallerBtn.disabled = !canStepReadingScale(textScale, -1)
    editorHandle?.setTextScale(textScale)
  }

  const applyLocalTextScale = (nextScale: number, notifyHost: boolean): void => {
    const clamped = clampReadingScale(nextScale)
    textScale = clamped
    syncReadingScaleUi()
    if (notifyHost) {
      ctx.onUpdateTextScale?.(clamped)
    }
  }

  const isDirty = (d: DraftState): boolean => d.content !== d.savedContent

  // --- Save & conflict lifecycle ---
  const flush = async (forceOverwrite = false): Promise<void> => {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (savingPromise) {
      await savingPromise
      if (!forceOverwrite && (!draft || !isDirty(draft))) return
    }
    const activeDraft = draft
    if (!activeDraft) return
    if (conflict && !forceOverwrite) return
    if (!forceOverwrite && !isDirty(activeDraft)) return

    const snapshot = activeDraft.content
    const expectedHash = forceOverwrite ? null : activeDraft.hash

    const task = (async () => {
      try {
        setStatus('Saving…')
        const result = await ctx.files.writeText(activeDraft.path, snapshot, expectedHash)
        if (result.status === 'conflict') {
          setConflict({
            diskContent: result.diskContent,
            diskHash: result.diskHash,
            diskMtimeMs: result.diskMtimeMs
          })
          setStatus('Not saved')
          setError('This file changed on disk while you were editing it.')
          return
        }
        if (draft === activeDraft) {
          draft.savedContent = snapshot
          draft.hash = result.hash
        }
        setConflict(null)
        setError('')
        setStatus(draft && draft.content === snapshot ? 'Saved' : 'Saving…')
      } catch (cause: unknown) {
        setStatus('Not saved')
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    })()

    savingPromise = task
    try {
      await task
    } finally {
      savingPromise = null
    }
  }

  const scheduleAutosave = (): void => {
    setStatus('Saving…')
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      void flush()
    }, AUTOSAVE_DELAY_MS)
  }

  function handleDraftChange(nextContent: string): void {
    if (!draft) return
    if (nextContent === draft.content) return
    draft.content = nextContent
    scheduleAutosave()
  }

  const resolveConflict = (keepLocal: boolean): void => {
    if (!conflict || !draft) return
    if (keepLocal) {
      draft.hash = conflict.diskHash
      setConflict(null)
      setError('')
      void flush(true)
      return
    }
    draft.content = conflict.diskContent
    draft.savedContent = conflict.diskContent
    draft.hash = conflict.diskHash
    editorHandle?.setDocExternal(conflict.diskContent)
    setConflict(null)
    setError('')
    setStatus('Saved')
    if (viewMode === 'rendered') {
      renderSvgPreview(draft.content, true)
    }
  }

  const copySvgSource = async (): Promise<void> => {
    if (!draft) return
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(draft.content)
      }
      copyBtn.replaceChildren(createIcon('check', 14))
      copyTooltip.setLabel('Copied SVG code!')
      if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer)
      copyFeedbackTimer = setTimeout(() => {
        copyFeedbackTimer = null
        if (!disposed) {
          copyBtn.replaceChildren(createIcon('copy', 14))
          copyTooltip.setLabel('Copy SVG source code')
        }
      }, 1500)
    } catch {
      // Ignore clipboard permission errors in restricted contexts.
    }
  }

  const openDocumentContent = (content: string, hash: string): void => {
    if (disposed) return
    draft = {
      path: filePath,
      content,
      savedContent: content,
      hash
    }
    setConflict(null)
    setError('')
    setStatus('')
    syncViewModeUi()
  }

  const showLargeFileWarning = (
    headingText: string,
    detailText: string,
    onOpenAnyway: () => Promise<void>
  ): void => {
    if (disposed) return
    loadingEl.style.display = 'none'
    renderedView.style.display = 'none'
    codeView.style.display = 'none'
    readingStrip.style.display = 'none'
    warningView.style.display = 'flex'
    warningView.replaceChildren()

    const card = document.createElement('div')
    card.className = 'svg-state-card'

    const icon = createIcon('warning', 28)
    icon.classList.add('svg-state-icon')

    const h2 = document.createElement('h2')
    h2.textContent = headingText

    const p = document.createElement('p')
    p.textContent = detailText

    const actions = document.createElement('div')
    actions.className = 'svg-state-actions'

    const openBtn = document.createElement('button')
    openBtn.type = 'button'
    openBtn.className = 'svg-btn secondary'
    openBtn.textContent = 'Open anyway'
    openBtn.addEventListener('click', () => {
      openBtn.disabled = true
      openBtn.textContent = 'Opening…'
      void onOpenAnyway().catch((cause: unknown) => {
        openBtn.disabled = false
        openBtn.textContent = 'Open anyway'
        setError(cause instanceof Error ? cause.message : String(cause))
      })
    })

    actions.appendChild(openBtn)
    card.append(icon, h2, p, actions)
    warningView.appendChild(card)
  }

  // --- Wire UI interactions ---
  renderedModeBtn.addEventListener('click', () => {
    setViewMode('rendered')
  })

  codeModeBtn.addEventListener('click', () => {
    setViewMode('code')
  })

  modeSwitch.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const modes: SvgViewMode[] = ['rendered', 'code']
    const currentIdx = modes.indexOf(viewMode)
    const nextMode =
      event.key === 'Home'
        ? modes[0]!
        : event.key === 'End'
          ? modes[modes.length - 1]!
          : modes[(currentIdx + (event.key === 'ArrowLeft' ? -1 : 1) + modes.length) % modes.length]!
    setViewMode(nextMode)
    const nextBtn = modeSwitch.querySelector<HTMLButtonElement>(`[data-mode="${nextMode}"]`)
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => nextBtn?.focus())
    } else {
      nextBtn?.focus()
    }
  })

  menuTrigger.addEventListener('click', () => {
    setMenuOpen(!menuOpen)
  })

  wrapItem.addEventListener('click', () => {
    wordWrap = !wordWrap
    wrapItem.setAttribute('aria-checked', String(wordWrap))
    wrapHint.textContent = wordWrap ? 'On' : 'Off'
    editorHandle?.setWordWrap(wordWrap)
    setMenuOpen(false)
  })

  revealMenuItem?.addEventListener('click', () => {
    setMenuOpen(false)
    ctx.onRevealInFinder?.()
  })

  retryBtn.addEventListener('click', () => {
    void flush()
  })

  keepLocalBtn.addEventListener('click', () => {
    resolveConflict(true)
  })

  reloadDiskBtn.addEventListener('click', () => {
    resolveConflict(false)
  })

  zoomOutBtn.addEventListener('click', () => {
    setManualZoom(stepZoom(zoom, 'out'))
  })

  zoomInBtn.addEventListener('click', () => {
    setManualZoom(stepZoom(zoom, 'in'))
  })

  fitBtn.addEventListener('click', () => {
    setFitZoom()
  })

  actualSizeBtn.addEventListener('click', () => {
    setManualZoom(1)
  })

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

  for (const btn of [checkerBtn, lightBgBtn, darkBgBtn]) {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.backdrop as SvgBackdropMode
      backdropMode = mode
      syncBackdropUi()
    })
  }

  copyBtn.addEventListener('click', () => {
    void copySvgSource()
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

  // Drag-to-pan on rendered stage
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

  // Reading scale controls (Code view)
  largerBtn.addEventListener('click', () => {
    applyLocalTextScale(stepReadingScale(textScale, 1), true)
  })

  smallerBtn.addEventListener('click', () => {
    applyLocalTextScale(stepReadingScale(textScale, -1), true)
  })

  const commitScaleInput = (): void => {
    const parsed = parseReadingPercent(valueInput.value)
    valueInput.style.display = 'none'
    valueBtn.style.display = ''
    if (parsed !== null && parsed !== textScale) {
      applyLocalTextScale(parsed, true)
    }
  }

  valueBtn.addEventListener('click', () => {
    valueInput.value = String(Math.round(textScale * 100))
    valueBtn.style.display = 'none'
    valueInput.style.display = ''
    valueInput.focus()
    valueInput.select()
  })

  valueInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      commitScaleInput()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      valueInput.style.display = 'none'
      valueBtn.style.display = ''
    }
  })

  valueInput.addEventListener('blur', commitScaleInput)

  // ResizeObserver for auto-fit updates & sliding mode switch thumb
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => {
      if (disposed || viewMode !== 'rendered') return
      if (zoomMode === 'fit') {
        recomputeFitIfNeeded()
      } else {
        updatePannableState()
      }
    })
    resizeObserver.observe(scroller)

    switchResizeObserver = new ResizeObserver(() => {
      if (!disposed) measureModeThumb()
    })
    switchResizeObserver.observe(modeSwitch)
    switchResizeObserver.observe(renderedModeBtn)
    switchResizeObserver.observe(codeModeBtn)
  }

  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (!disposed) measureModeThumb()
    })
  } else {
    measureModeThumb()
  }

  // Document & window listeners
  const onDocumentPointerDown = (event: PointerEvent): void => {
    if (menuOpen && !menuHost.contains(event.target as Node)) {
      setMenuOpen(false)
    }
  }

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'v') {
      event.preventDefault()
      setMenuOpen(false)
      setViewMode(viewMode === 'rendered' ? 'code' : 'rendered')
      return
    }

    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 's') {
      if (!event.defaultPrevented) {
        event.preventDefault()
        void flush()
      }
      return
    }

    if (event.key === 'Escape') {
      if (menuOpen) setMenuOpen(false)
      renderAskOffer(null)
      return
    }

    if (viewMode !== 'rendered' || !metadata) return

    const target = event.target as HTMLElement | null
    const isEditable =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target?.isContentEditable
    if (isEditable) return

    if (event.metaKey || event.ctrlKey) {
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

  const onThemeApplied = (): void => {
    editorHandle?.setTheme()
  }

  document.addEventListener('pointerdown', onDocumentPointerDown, true)
  window.addEventListener('keydown', onWindowKeyDown)
  window.addEventListener(THEME_APPLIED_EVENT, onThemeApplied)

  const offThemeChange = ctx.onThemeChange?.((nextTheme) => {
    applyTheme(nextTheme)
    editorHandle?.setTheme(nextTheme)
  })

  const offTextScaleChange = ctx.onTextScaleChange?.((nextScale) => {
    applyLocalTextScale(nextScale, false)
  })

  const offExternalChange = ctx.onExternalChange?.(() => {
    if (disposed || !draft) return
    void ctx.files
      .readText(filePath)
      .then((latest) => {
        if (disposed || !draft) return
        if (latest.hash === draft.hash) return
        if (!isDirty(draft)) {
          draft.content = latest.content
          draft.savedContent = latest.content
          draft.hash = latest.hash
          editorHandle?.setDocExternal(latest.content)
          setConflict(null)
          setError('')
          if (viewMode === 'code') {
            setStatus('Saved')
          }
          if (viewMode === 'rendered') {
            renderSvgPreview(latest.content, true)
          }
        } else {
          setConflict({
            diskContent: latest.content,
            diskHash: latest.hash,
            diskMtimeMs: latest.mtimeMs
          })
          setError('This file changed on disk while you were editing it.')
        }
      })
      .catch(() => {
        // Ignore transient watcher read failures.
      })
  })

  syncReadingScaleUi()
  syncToolbarUi()

  // --- Initial file load ---
  const loadSvgNow = async (): Promise<void> => {
    const loaded = await ctx.files.readText(filePath)
    if (disposed) return
    openDocumentContent(loaded.content, loaded.hash)
  }

  void (async () => {
    try {
      if (typeof ctx.files.stat === 'function') {
        const stat = await ctx.files.stat(filePath)
        if (disposed) return
        if (stat && stat.size > MAX_SVG_FILE_BYTES) {
          showLargeFileWarning(
            `${fileName} is large (${formatByteSize(stat.size)})`,
            'Opening very large SVG files may slow down rendering or editing. You can still open it.',
            loadSvgNow
          )
          return
        }
      }

      await loadSvgNow()
    } catch (cause: unknown) {
      if (!disposed) {
        loadingEl.style.display = 'none'
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    }
  })()

  // --- Cleanup ---
  return () => {
    disposed = true
    document.removeEventListener('pointerdown', onDocumentPointerDown, true)
    window.removeEventListener('keydown', onWindowKeyDown)
    window.removeEventListener(THEME_APPLIED_EVENT, onThemeApplied)
    offThemeChange?.()
    offTextScaleChange?.()
    offExternalChange?.()
    resizeObserver?.disconnect()
    resizeObserver = null
    switchResizeObserver?.disconnect()
    switchResizeObserver = null
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (copyFeedbackTimer) {
      clearTimeout(copyFeedbackTimer)
      copyFeedbackTimer = null
    }
    if (draft && !conflict && isDirty(draft)) {
      const finalDraft = draft
      void ctx.files
        .writeText(finalDraft.path, finalDraft.content, finalDraft.hash)
        .catch(() => undefined)
    }
    revokePreviewUrl()
    tooltips.destroy()
    editorHandle?.destroy()
    editorHandle = null
    root.remove()
    releaseStyles()
  }
}

export default mount
