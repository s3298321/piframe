import { clampReadingScale, createStyleManager } from '@piframe/ui/core'
import {
  attachTooltip,
  createAskAboutPill,
  createBanner,
  createButton,
  createIconButton,
  createLoadingState,
  createSegmentedControl,
  createStateCard
} from '@piframe/ui/dom'
import { createHtmlCodeEditor, type HtmlCodeEditorHandle } from './code-editor'
import {
  buildCacheBustedAssetUrl,
  formatByteSize,
  getFileBasename,
  isRelevantSiblingAssetChange,
  MAX_HTML_CODE_BYTES
} from './html-utils'
import stylesCss from './styles.css?inline'
import type {
  FileHandlerContext,
  FloatingAskOffer,
  HtmlViewMode,
  ThemeState
} from './types'

const STYLE_ELEMENT_ID = 'piframe-html-styles'
const AUTOSAVE_DELAY_MS = 500
const SIBLING_RELOAD_DEBOUNCE_MS = 250
const THEME_APPLIED_EVENT = 'piframe:theme-applied'
const IFRAME_SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-modals'

const styleManager = createStyleManager(STYLE_ELEMENT_ID, stylesCss)

type SaveStatus = 'Saved' | 'Saving…' | 'Not saved' | ''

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

/**
 * Mounts the project-isolated HTML viewer & code editor into a piframe WorkspaceView container.
 * Renders HTML inside a sandboxed iframe backed by `piframe-asset://project/` with zero external
 * web or out-of-project access, and supports instant Rendered ↔ Code switching.
 */
export function mount(container: HTMLElement, ctx: FileHandlerContext): () => void {
  const releaseStyles = styleManager.acquire()

  const filePath = ctx.filePath
  const fileName = getFileBasename(filePath)

  let disposed = false
  let initGeneration = 0
  let modeSwitchGeneration = 0
  let initComplete = false

  let viewMode: HtmlViewMode = ctx.autoFocus ? 'code' : 'rendered'
  let fileSize = 0
  let isLargeFile = false
  let largeFileCodeAllowed = false
  let baseAssetUrl: string | null = null
  let reloadVersion = 0
  let iframeHasLoaded = false
  let iframeNeedsReload = false

  let draft: DraftState | null = null
  let conflict: ConflictState | null = null
  let hasSaveError = false
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  let savingPromise: Promise<void> | null = null
  let siblingReloadTimer: ReturnType<typeof setTimeout> | null = null

  let editorHandle: HtmlCodeEditorHandle | null = null
  let wordWrap = false
  let textScale = clampReadingScale(ctx.textScale ?? 1)
  let currentTheme: ThemeState = ctx.theme
  let askOffer: FloatingAskOffer | null = null

  const tooltipCleanups: Array<() => void> = []
  const addTooltip = (target: HTMLElement, label: string) => {
    const handle = attachTooltip(target, label)
    tooltipCleanups.push(handle.destroy)
    return handle
  }

  // --- Root layout ---
  const root = document.createElement('div')
  root.className = 'pf-pane piframe-html-root'
  root.dataset.viewMode = viewMode
  root.style.setProperty('--reading-scale', String(textScale))

  const applyTheme = (theme: ThemeState): void => {
    currentTheme = theme
    root.dataset.theme = theme.theme
    root.dataset.appearance = theme.effectiveAppearance
  }
  applyTheme(ctx.theme)

  const isParked = (): boolean => !root.isConnected || root.closest('[inert]') !== null

  // --- Core-owned Header controls ---
  const reloadBtn = createIconButton({
    icon: 'refresh',
    size: 'sm',
    ariaLabel: 'Reload page',
    onClick: () => {
      reloadRenderedFrame()
    }
  })
  addTooltip(reloadBtn, 'Reload page')
  reloadBtn.style.display = viewMode === 'rendered' ? '' : 'none'

  const modeControl = createSegmentedControl<HtmlViewMode>({
    ariaLabel: 'HTML view mode',
    value: viewMode,
    className: 'html-mode-switch',
    items: [
      { value: 'rendered', label: 'Rendered' },
      { value: 'code', label: 'Code' }
    ],
    onChange: (next) => {
      void setViewMode(next)
    }
  })
  const modeButtons = Array.from(
    modeControl.element.querySelectorAll<HTMLButtonElement>('.pf-segmented-option')
  )
  const [renderedModeBtn, codeModeBtn] = modeButtons
  if (renderedModeBtn) {
    renderedModeBtn.dataset.mode = 'rendered'
    addTooltip(renderedModeBtn, 'Rendered HTML view (⇧⌘V)')
  }
  if (codeModeBtn) {
    codeModeBtn.dataset.mode = 'code'
    addTooltip(codeModeBtn, 'HTML source code view (⇧⌘V)')
  }

  ctx.header?.setBadge('HTML')
  ctx.header?.actionsEl.append(reloadBtn, modeControl.element)
  ctx.header?.setMenuItems(() => {
    const items = []
    if (viewMode === 'rendered') {
      items.push({
        id: 'reload-page',
        label: 'Reload page',
        icon: 'refresh',
        onSelect: () => {
          reloadRenderedFrame()
        }
      })
    }
    items.push({
      id: 'word-wrap',
      label: 'Word wrap',
      checked: wordWrap,
      checkType: 'checkbox' as const,
      hideCheck: true,
      closeOnSelect: false,
      hint: wordWrap ? 'On' : 'Off',
      onSelect: () => {
        wordWrap = !wordWrap
        editorHandle?.setWordWrap(wordWrap)
      }
    })
    return items
  })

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
    className: 'html-error-banner'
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
    className: 'html-conflict-banner'
  })
  conflictBanner.setAttribute('role', 'alert')
  conflictBanner.style.display = 'none'

  // --- Views ---
  const loadingEl = createLoadingState('Opening HTML…')

  const emptyStateView = document.createElement('div')
  emptyStateView.className = 'pf-state-wrap'
  emptyStateView.style.display = 'none'

  const showEmptyStateCard = (): void => {
    emptyStateView.replaceChildren(
      createStateCard({
        icon: 'fileCode',
        title: 'Empty HTML file',
        description: 'This HTML file has no content yet. Switch to Code view to start editing.',
        actions: [
          createButton({
            label: 'Edit HTML',
            variant: 'primary',
            onClick: () => {
              void setViewMode('code')
            }
          })
        ]
      })
    )
  }

  const warningView = document.createElement('div')
  warningView.className = 'pf-state-wrap'
  warningView.style.display = 'none'

  const renderedView = document.createElement('div')
  renderedView.className = 'piframe-html-rendered'
  renderedView.style.display = 'none'

  const iframe = document.createElement('iframe')
  iframe.className = 'piframe-html-frame'
  iframe.setAttribute('sandbox', IFRAME_SANDBOX)
  iframe.setAttribute('referrerpolicy', 'same-origin')
  iframe.referrerPolicy = 'same-origin'
  iframe.title = fileName
  renderedView.appendChild(iframe)

  const codeView = document.createElement('div')
  codeView.className = 'piframe-html-code'
  codeView.style.display = 'none'

  const editorHost = document.createElement('div')
  editorHost.className = 'editor-host'
  codeView.appendChild(editorHost)

  // Floating Ask-about-this pill (for Code view selection)
  const askPill = createAskAboutPill({
    onAsk: () => {
      if (!askOffer) return
      const current = askOffer
      renderAskOffer(null)
      current.onAttach?.()
      const lineStart = current.quote.lineStart
      const lineEnd = current.quote.lineEnd
      const lineSuffix =
        typeof lineStart === 'number'
          ? typeof lineEnd === 'number' && lineEnd !== lineStart
            ? `:${lineStart}-${lineEnd}`
            : `:${lineStart}`
          : ''
      const lineSummary =
        typeof lineStart === 'number'
          ? typeof lineEnd === 'number' && lineEnd !== lineStart
            ? `lines ${lineStart}-${lineEnd}`
            : `line ${lineStart}`
          : ''
      ctx.chat.askAbout({
        ...current.quote,
        meta: {
          ...current.quote.meta,
          label: `${fileName}${lineSuffix}`,
          context: `HTML file ${filePath}${lineSummary ? ` (${lineSummary})` : ''} — inspect or edit with standard file tools`
        }
      })
    }
  })

  root.append(
    errorBanner,
    conflictBanner,
    loadingEl,
    emptyStateView,
    warningView,
    renderedView,
    codeView,
    askPill.element
  )
  container.appendChild(root)

  // --- Helpers ---
  const setStatus = (next: SaveStatus): void => {
    if (disposed) return
    ctx.header?.setStatus(
      next || null,
      next === 'Not saved' ? 'err' : next === 'Saving…' ? 'dirty' : 'muted'
    )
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

  const isDirty = (d: DraftState): boolean => d.content !== d.savedContent

  const isEmptyDraft = (): boolean =>
    draft !== null && !isLargeFile && draft.content.trim() === ''

  const reloadRenderedFrame = (): void => {
    if (disposed || !baseAssetUrl || isEmptyDraft()) return
    iframeHasLoaded = true
    iframeNeedsReload = false
    iframe.src = buildCacheBustedAssetUrl(baseAssetUrl, ++reloadVersion)
  }

  const focusCodeEditor = (): void => {
    editorHandle?.focus()
  }

  const ensureCodeEditorMounted = (): void => {
    if (disposed || !draft) return
    if (!editorHandle) {
      editorHost.replaceChildren()
      editorHandle = createHtmlCodeEditor({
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

  const showLargeFileWarning = (): void => {
    warningView.replaceChildren()
    const openBtn = createButton({
      label: 'Open in Code anyway',
      variant: 'secondary',
      onClick: () => {
        openBtn.disabled = true
        const lbl = openBtn.querySelector('.pf-btn-label')
        if (lbl) lbl.textContent = 'Opening…'
        void ctx.files
          .readText(filePath)
          .then((loaded) => {
            if (disposed) return
            largeFileCodeAllowed = true
            fileSize = loaded.size
            draft = {
              path: filePath,
              content: loaded.content,
              savedContent: loaded.content,
              hash: loaded.hash
            }
            setConflict(null)
            hasSaveError = false
            setError('')
            setStatus('')
            syncViewModeUi()
            focusCodeEditor()
          })
          .catch((cause: unknown) => {
            if (disposed) return
            openBtn.disabled = false
            if (lbl) lbl.textContent = 'Open in Code anyway'
            setError(cause instanceof Error ? cause.message : String(cause))
          })
      }
    })
    const backBtn = createButton({
      label: 'Back to Rendered',
      variant: 'primary',
      onClick: () => {
        void setViewMode('rendered')
      }
    })
    warningView.appendChild(
      createStateCard({
        icon: 'warning',
        title: `${fileName} is large (${formatByteSize(fileSize)})`,
        description:
          'Opening very large HTML files in Code view may slow down the editor. You can still open it or switch back to Rendered view.',
        actions: [openBtn, backBtn]
      })
    )
  }

  const syncHeaderUi = (): void => {
    const isRendered = viewMode === 'rendered'
    reloadBtn.style.display = isRendered ? '' : 'none'
    modeControl.setValue(viewMode)
    if (renderedModeBtn) renderedModeBtn.tabIndex = isRendered ? 0 : -1
    if (codeModeBtn) codeModeBtn.tabIndex = !isRendered ? 0 : -1
  }

  const syncViewModeUi = (): void => {
    root.dataset.viewMode = viewMode
    syncHeaderUi()
    if (!initComplete) return

    loadingEl.style.display = 'none'

    if (viewMode === 'rendered') {
      renderAskOffer(null)
      warningView.style.display = 'none'
      warningView.replaceChildren()
      codeView.style.display = 'none'
      if (isEmptyDraft()) {
        renderedView.style.display = 'none'
        showEmptyStateCard()
        emptyStateView.style.display = 'flex'
      } else {
        emptyStateView.style.display = 'none'
        emptyStateView.replaceChildren()
        renderedView.style.display = 'flex'
        if (!iframeHasLoaded || iframeNeedsReload) {
          reloadRenderedFrame()
        }
      }
      return
    }

    emptyStateView.style.display = 'none'
    emptyStateView.replaceChildren()
    renderedView.style.display = 'none'
    if (isLargeFile && !largeFileCodeAllowed) {
      codeView.style.display = 'none'
      showLargeFileWarning()
      warningView.style.display = 'flex'
      return
    }

    warningView.style.display = 'none'
    warningView.replaceChildren()
    codeView.style.display = ''
    ensureCodeEditorMounted()
    editorHandle?.requestMeasure()
  }

  // --- Save & conflict lifecycle ---
  const flush = async (forceOverwrite = false): Promise<void> => {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (savingPromise) {
      await savingPromise
      if (disposed) return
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
          hasSaveError = false
          setConflict({
            diskContent: result.diskContent,
            diskHash: result.diskHash,
            diskMtimeMs: result.diskMtimeMs
          })
          if (disposed) return
          setStatus('Not saved')
          setError('This file changed on disk while you were editing it.')
          return
        }
        if (draft === activeDraft) {
          draft.savedContent = snapshot
          draft.hash = result.hash
        }
        iframeNeedsReload = true
        hasSaveError = false
        setConflict(null)
        if (disposed) return
        setError('')
        setStatus(draft && draft.content === snapshot ? 'Saved' : 'Saving…')
      } catch (cause: unknown) {
        hasSaveError = true
        if (disposed) return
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
      saveTimer = null
      void flush()
    }, AUTOSAVE_DELAY_MS)
  }

  function handleDraftChange(nextContent: string): void {
    if (!draft || nextContent === draft.content) return
    draft.content = nextContent
    scheduleAutosave()
  }

  const resolveConflict = (keepLocal: boolean): void => {
    if (!conflict || !draft) return
    if (keepLocal) {
      draft.hash = conflict.diskHash
      hasSaveError = false
      setConflict(null)
      setError('')
      void flush(true)
      return
    }
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    draft.content = conflict.diskContent
    draft.savedContent = conflict.diskContent
    draft.hash = conflict.diskHash
    iframeNeedsReload = true
    editorHandle?.setDocExternal(conflict.diskContent)
    hasSaveError = false
    setConflict(null)
    setError('')
    setStatus('Saved')
    if (viewMode === 'rendered') {
      syncViewModeUi()
    }
  }

  const setViewMode = async (nextMode: HtmlViewMode): Promise<void> => {
    if (disposed) return
    if (viewMode === nextMode) {
      syncHeaderUi()
      return
    }

    const switchGen = ++modeSwitchGeneration

    if (nextMode === 'rendered' && viewMode === 'code') {
      if (conflict) {
        syncHeaderUi()
        return
      }
      if (draft && isDirty(draft)) {
        await flush()
        if (disposed || switchGen !== modeSwitchGeneration) return
        if (conflict || hasSaveError || (draft && isDirty(draft))) {
          syncHeaderUi()
          return
        }
      } else if (hasSaveError) {
        syncHeaderUi()
        return
      }
    }

    viewMode = nextMode
    syncViewModeUi()
    if (nextMode === 'code' && initComplete && (!isLargeFile || largeFileCodeAllowed)) {
      editorHandle?.focus()
    }
  }

  // --- Wire UI interactions ---
  modeControl.element.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const modes: HtmlViewMode[] = ['rendered', 'code']
    const currentIdx = modes.indexOf(viewMode)
    const nextMode =
      event.key === 'Home'
        ? modes[0]!
        : event.key === 'End'
          ? modes[modes.length - 1]!
          : modes[
              (currentIdx + (event.key === 'ArrowLeft' ? -1 : 1) + modes.length) % modes.length
            ]!
    void setViewMode(nextMode).then(() => {
      if (disposed || viewMode !== nextMode) return
      const nextBtn = modeControl.element.querySelector<HTMLButtonElement>(
        `[data-mode="${nextMode}"]`
      )
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          if (!disposed) nextBtn?.focus()
        })
      } else {
        nextBtn?.focus()
      }
    })
  })

  // Window listeners (always bail when inactive or inside [inert])
  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (disposed || isParked()) return

    if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'v') {
      event.preventDefault()
      void setViewMode(viewMode === 'rendered' ? 'code' : 'rendered')
      return
    }

    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 's') {
      if (!event.defaultPrevented && viewMode === 'code') {
        event.preventDefault()
        void flush()
      }
      return
    }

    if (event.key === 'Escape') {
      renderAskOffer(null)
    }
  }

  const onThemeApplied = (): void => {
    if (disposed || isParked()) return
    editorHandle?.setTheme()
  }

  window.addEventListener('keydown', onWindowKeyDown)
  window.addEventListener(THEME_APPLIED_EVENT, onThemeApplied)

  const offThemeChange = ctx.onThemeChange?.((nextTheme) => {
    if (disposed) return
    applyTheme(nextTheme)
    editorHandle?.setTheme(nextTheme)
  })

  const offTextScaleChange = ctx.onTextScaleChange?.((nextScale) => {
    if (disposed) return
    textScale = clampReadingScale(nextScale)
    root.style.setProperty('--reading-scale', String(textScale))
    editorHandle?.setTextScale(textScale)
  })

  const offExternalChange = ctx.onExternalChange?.(() => {
    if (disposed || !initComplete) return
    if (isLargeFile && !largeFileCodeAllowed) {
      if (viewMode === 'rendered') {
        reloadRenderedFrame()
      } else {
        iframeNeedsReload = true
      }
      return
    }
    if (!draft) return
    void ctx.files
      .readText(filePath)
      .then((latest) => {
        if (disposed || !draft) return
        if (latest.hash === draft.hash) return
        fileSize = latest.size
        if (!isDirty(draft)) {
          draft.content = latest.content
          draft.savedContent = latest.content
          draft.hash = latest.hash
          editorHandle?.setDocExternal(latest.content)
          hasSaveError = false
          setConflict(null)
          setError('')
          iframeNeedsReload = true
          if (viewMode === 'code') {
            setStatus('Saved')
          } else {
            syncViewModeUi()
          }
        } else {
          if (saveTimer) {
            clearTimeout(saveTimer)
            saveTimer = null
          }
          setStatus('Not saved')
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

  const offProjectChange = ctx.onProjectChange?.((event) => {
    if (disposed || !initComplete || isParked()) return
    if (event.type !== 'file-changed' && event.type !== 'file-removed') {
      return
    }
    if (!isRelevantSiblingAssetChange(filePath, event.path)) return
    if (viewMode !== 'rendered') {
      iframeNeedsReload = true
      return
    }
    if (isEmptyDraft()) return
    if (siblingReloadTimer) clearTimeout(siblingReloadTimer)
    siblingReloadTimer = setTimeout(() => {
      siblingReloadTimer = null
      if (disposed || isParked()) return
      if (viewMode !== 'rendered') {
        iframeNeedsReload = true
        return
      }
      reloadRenderedFrame()
    }, SIBLING_RELOAD_DEBOUNCE_MS)
  })

  // --- Initial file load ---
  const loadGen = ++initGeneration
  void (async () => {
    try {
      const stat =
        typeof ctx.files.stat === 'function' ? await ctx.files.stat(filePath) : null
      if (disposed || loadGen !== initGeneration) return
      if (stat) {
        fileSize = stat.size
        isLargeFile = stat.size > MAX_HTML_CODE_BYTES
      }

      if (typeof ctx.files.getAssetUrl === 'function') {
        baseAssetUrl = await ctx.files.getAssetUrl(filePath)
        if (disposed || loadGen !== initGeneration) return
      }

      if (!isLargeFile) {
        const loaded = await ctx.files.readText(filePath)
        if (disposed || loadGen !== initGeneration) return
        fileSize = loaded.size
        draft = {
          path: filePath,
          content: loaded.content,
          savedContent: loaded.content,
          hash: loaded.hash
        }
      }

      initComplete = true
      setConflict(null)
      hasSaveError = false
      setError('')
      syncViewModeUi()
      if (viewMode === 'code' && (!isLargeFile || largeFileCodeAllowed)) {
        focusCodeEditor()
      }
    } catch (cause: unknown) {
      if (disposed || loadGen !== initGeneration) return
      loadingEl.style.display = 'none'
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  })()

  // --- Cleanup ---
  return () => {
    disposed = true
    initGeneration++
    modeSwitchGeneration++
    window.removeEventListener('keydown', onWindowKeyDown)
    window.removeEventListener(THEME_APPLIED_EVENT, onThemeApplied)
    offThemeChange?.()
    offTextScaleChange?.()
    offExternalChange?.()
    offProjectChange?.()
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (siblingReloadTimer) {
      clearTimeout(siblingReloadTimer)
      siblingReloadTimer = null
    }
    const inFlightSave = savingPromise
    if (inFlightSave) {
      void inFlightSave.finally(() => {
        if (draft && isDirty(draft) && !conflict && !hasSaveError) {
          void ctx.files.writeText(draft.path, draft.content, draft.hash).catch(() => undefined)
        }
      })
    } else if (draft && !conflict && !hasSaveError && isDirty(draft)) {
      const finalDraft = draft
      void ctx.files
        .writeText(finalDraft.path, finalDraft.content, finalDraft.hash)
        .catch(() => undefined)
    }
    iframe.removeAttribute('src')
    reloadBtn.remove()
    modeControl.element.remove()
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
