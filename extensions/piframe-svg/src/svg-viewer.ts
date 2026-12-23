import { clampReadingScale, createStyleManager } from '@piframe/ui/core'
import {
  attachTooltip,
  createAskAboutPill,
  createBanner,
  createButton,
  createFilePaneHeader,
  createIcon,
  createIconButton,
  createInput,
  createLoadingState,
  createReadingSizePill,
  createSegmentedControl,
  createStateCard,
  createToolbar,
  createToolbarGroup,
  createToolbarSeparator,
  type DomMenuItem
} from '@piframe/ui/dom'
import { createSvgCodeEditor, type SvgCodeEditorHandle } from './code-editor'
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

const styleManager = createStyleManager(STYLE_ELEMENT_ID, stylesCss)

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
  const releaseStyles = styleManager.acquire()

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
  let textScale = clampReadingScale(ctx.textScale ?? 1)
  let currentTheme: ThemeState = ctx.theme
  let askOffer: FloatingAskOffer | null = null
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
  root.className = 'pf-pane piframe-svg-root'
  root.dataset.viewMode = viewMode
  root.style.setProperty('--reading-scale', String(textScale))

  const applyTheme = (theme: ThemeState): void => {
    currentTheme = theme
    root.dataset.theme = theme.theme
    root.dataset.appearance = theme.effectiveAppearance
  }
  applyTheme(ctx.theme)

  // --- Sliding Rendered / Code Segmented Control ---
  const modeControl = createSegmentedControl<SvgViewMode>({
    ariaLabel: 'SVG view mode',
    value: viewMode,
    className: 'svg-mode-switch',
    items: [
      { value: 'rendered', label: 'Rendered' },
      { value: 'code', label: 'Code' }
    ],
    onChange: (next) => setViewMode(next)
  })
  const modeButtons = Array.from(
    modeControl.element.querySelectorAll<HTMLButtonElement>('.pf-segmented-option')
  )
  const [renderedModeBtn, codeModeBtn] = modeButtons
  if (renderedModeBtn) {
    renderedModeBtn.dataset.mode = 'rendered'
    addTooltip(renderedModeBtn, 'Rendered image view (⇧⌘V)')
  }
  if (codeModeBtn) {
    codeModeBtn.dataset.mode = 'code'
    addTooltip(codeModeBtn, 'SVG source code view (⇧⌘V)')
  }

  // --- Standardized Pane Header + Options Menu ---
  const headerHandle = createFilePaneHeader({
    title: fileName,
    titleTooltip: filePath,
    badge: 'SVG',
    center: modeControl.element,
    menuHeading: 'File options',
    menuLabel: 'File options',
    getMenuItems: (): DomMenuItem[] => {
      const items: DomMenuItem[] = [
        {
          id: 'word-wrap',
          label: 'Word wrap',
          checked: wordWrap,
          checkType: 'checkbox',
          hint: wordWrap ? 'On' : 'Off',
          onSelect: () => {
            wordWrap = !wordWrap
            editorHandle?.setWordWrap(wordWrap)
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
  headerHandle.statusEl.setAttribute('role', 'status')
  if (headerHandle.menuTrigger) {
    addTooltip(headerHandle.menuTrigger, 'File options')
  }

  // --- Error & Conflict Banners ---
  const retryBtn = createButton({
    label: 'Retry save',
    variant: 'secondary',
    size: 'sm',
    onClick: () => {
      void flush()
    }
  })
  const errorBanner = createBanner({
    message: '',
    tone: 'err',
    variant: 'bar',
    actions: [retryBtn],
    className: 'svg-error-banner'
  })
  errorBanner.style.display = 'none'
  const errorText = errorBanner.querySelector<HTMLSpanElement>('.pf-banner-main > span')!

  const keepLocalBtn = createButton({
    label: 'Keep my edits',
    variant: 'secondary',
    size: 'sm',
    onClick: () => resolveConflict(true)
  })
  const reloadDiskBtn = createButton({
    label: 'Reload from disk',
    variant: 'primary',
    size: 'sm',
    onClick: () => resolveConflict(false)
  })
  const conflictBanner = createBanner({
    message: 'External change detected on disk.',
    tone: 'warn',
    variant: 'bar',
    actions: [keepLocalBtn, reloadDiskBtn],
    className: 'svg-conflict-banner'
  })
  conflictBanner.setAttribute('role', 'alert')
  conflictBanner.style.display = 'none'

  // --- Loading & Large-file Warning Views ---
  const loadingEl = createLoadingState('Opening SVG…')

  const warningView = document.createElement('div')
  warningView.className = 'pf-state-wrap'
  warningView.style.display = 'none'

  // --- Rendered View (toolbar + image viewport) ---
  const renderedView = document.createElement('div')
  renderedView.className = 'svg-rendered-view'
  renderedView.style.display = 'none'

  const toolbar = createToolbar({ ariaLabel: 'SVG controls' })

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
    className: 'pf-btn--ink svg-zoom-value',
    ariaLabel: 'Zoom percentage'
  })
  addTooltip(zoomValueBtn, 'Click to enter a custom zoom percentage')

  const zoomInput = createInput({
    type: 'text',
    size: 'sm',
    ariaLabel: 'Zoom percentage',
    className: 'svg-zoom-input'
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
  addTooltip(fitBtn, 'Fit SVG to viewport (⌘0)')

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
    mode: SvgBackdropMode,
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

  // Right toolbar group (dimensions + copy)
  const toolbarSpacer = document.createElement('div')
  toolbarSpacer.className = 'pf-toolbar-spacer'

  const rightGroup = createToolbarGroup()

  const dimensionsEl = document.createElement('span')
  dimensionsEl.className = 'svg-dimensions'
  const dimensionsTooltip = addTooltip(dimensionsEl, '')

  const copyBtn = createIconButton({
    icon: 'copy',
    iconSize: 14,
    size: 'sm',
    ariaLabel: 'Copy SVG code',
    onClick: () => {
      void copySvgSource()
    }
  })
  const copyTooltip = addTooltip(copyBtn, 'Copy SVG source code')

  rightGroup.append(dimensionsEl, copyBtn)
  toolbar.append(zoomGroup, createToolbarSeparator(), backdropGroup, toolbarSpacer, rightGroup)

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
  renderStateView.className = 'pf-state-wrap'
  renderStateView.style.display = 'none'

  renderedView.append(toolbar, scroller, renderStateView)

  // --- Code View ---
  const codeView = document.createElement('div')
  codeView.className = 'svg-code-view'
  codeView.style.display = 'none'

  const editorHost = document.createElement('div')
  editorHost.className = 'editor-host'
  codeView.appendChild(editorHost)

  // Floating reading-size pill (bottom-left, visible in Code view)
  const readingPill = createReadingSizePill({
    scale: textScale,
    onChange: (next) => applyLocalTextScale(next, true)
  })
  readingPill.element.style.display = 'none'

  // Floating Ask-about-this pill (for Code view selection)
  const askPill = createAskAboutPill({
    onAsk: () => {
      if (!askOffer) return
      const current = askOffer
      renderAskOffer(null)
      current.onAttach?.()
      ctx.chat.askAbout(current.quote)
    }
  })

  root.append(
    headerHandle.element,
    errorBanner,
    conflictBanner,
    loadingEl,
    warningView,
    renderedView,
    codeView,
    readingPill.element,
    askPill.element
  )
  container.appendChild(root)

  // --- Helpers ---
  const setStatus = (next: SaveStatus): void => {
    if (disposed) return
    headerHandle.setStatus(next, next === 'Not saved' ? 'err' : 'muted')
  }

  const setError = (message: string): void => {
    if (disposed) return
    errorText.textContent = message
    errorBanner.style.display = message ? '' : 'none'
    retryBtn.style.display = message && !conflict && draft ? '' : 'none'
  }

  const setConflict = (next: ConflictState | null): void => {
    conflict = next
    if (disposed) return
    conflictBanner.style.display = next ? '' : 'none'
    retryBtn.style.display = errorText.textContent && !next && draft ? '' : 'none'
  }

  const renderAskOffer = (offer: FloatingAskOffer | null): void => {
    askOffer = offer
    if (disposed || !offer || viewMode !== 'code') {
      askPill.hide()
      return
    }
    const maxX = Math.max(72, (typeof window !== 'undefined' ? window.innerWidth : 800) - 72)
    const clampedX = Math.min(Math.max(offer.x, 72), maxX)
    const clampedY = Math.max(52, offer.y)
    askPill.show(clampedX, clampedY)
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
    copyBtn.disabled = !draft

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
      const dims = formatSvgDimensions(metadata)
      dimensionsEl.textContent = dims
      dimensionsTooltip.update(
        metadata.viewBox
          ? `SVG dimensions (${dims}) · viewBox: ${metadata.viewBox.minX} ${metadata.viewBox.minY} ${metadata.viewBox.width} ${metadata.viewBox.height}`
          : `SVG dimensions (${dims})`
      )
    } else {
      dimensionsEl.textContent = ''
      dimensionsTooltip.update('')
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

    const actions: HTMLElement[] = []
    if (options.showCodeAction !== false) {
      actions.push(
        createButton({
          label: 'Switch to Code',
          variant: 'primary',
          onClick: () => setViewMode('code')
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

  const syncViewModeUi = (): void => {
    root.dataset.viewMode = viewMode
    modeControl.setValue(viewMode)
    const isRendered = viewMode === 'rendered'
    if (renderedModeBtn) renderedModeBtn.tabIndex = isRendered ? 0 : -1
    if (codeModeBtn) codeModeBtn.tabIndex = !isRendered ? 0 : -1

    if (!draft) return

    loadingEl.style.display = 'none'
    warningView.style.display = 'none'
    renderedView.style.display = isRendered ? 'flex' : 'none'
    codeView.style.display = isRendered ? 'none' : ''
    readingPill.element.style.display = isRendered ? 'none' : ''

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
    readingPill.update(textScale)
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
      copyBtn.replaceChildren(createIcon('check', { size: 14 }))
      copyTooltip.update('Copied SVG code!')
      if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer)
      copyFeedbackTimer = setTimeout(() => {
        copyFeedbackTimer = null
        if (!disposed) {
          copyBtn.replaceChildren(createIcon('copy', { size: 14 }))
          copyTooltip.update('Copy SVG source code')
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
    readingPill.element.style.display = 'none'
    warningView.style.display = 'flex'
    warningView.replaceChildren()

    const openBtn = createButton({
      label: 'Open anyway',
      variant: 'secondary',
      onClick: () => {
        openBtn.disabled = true
        const lbl = openBtn.querySelector('.pf-btn-label')
        if (lbl) lbl.textContent = 'Opening…'
        void onOpenAnyway().catch((cause: unknown) => {
          openBtn.disabled = false
          if (lbl) lbl.textContent = 'Open anyway'
          setError(cause instanceof Error ? cause.message : String(cause))
        })
      }
    })

    const card = createStateCard({
      icon: 'warning',
      title: headingText,
      description: detailText,
      actions: [openBtn]
    })
    warningView.appendChild(card)
  }

  // --- Wire UI interactions ---
  modeControl.element.addEventListener('keydown', (event) => {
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
    const nextBtn = modeControl.element.querySelector<HTMLButtonElement>(`[data-mode="${nextMode}"]`)
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => nextBtn?.focus())
    } else {
      nextBtn?.focus()
    }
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

  // ResizeObserver for auto-fit updates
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
  }

  // Document & window listeners
  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'v') {
      event.preventDefault()
      headerHandle.menuHandle?.close(false)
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
      headerHandle.menuHandle?.close(false)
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
    window.removeEventListener('keydown', onWindowKeyDown)
    window.removeEventListener(THEME_APPLIED_EVENT, onThemeApplied)
    offThemeChange?.()
    offTextScaleChange?.()
    offExternalChange?.()
    resizeObserver?.disconnect()
    resizeObserver = null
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
    headerHandle.destroy()
    modeControl.destroy()
    for (const destroyTooltip of tooltipCleanups) {
      destroyTooltip()
    }
    tooltipCleanups.length = 0
    editorHandle?.destroy()
    editorHandle = null
    root.remove()
    releaseStyles()
  }
}

export default mount
