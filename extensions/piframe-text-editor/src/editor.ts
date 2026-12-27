import { clampReadingScale, createStyleManager } from '@piframe/ui/core'
import {
  attachTooltip,
  createAskAboutPill,
  createBadge,
  createBanner,
  createButton,
  createFilePaneHeader,
  createLoadingState,
  createStateCard
} from '@piframe/ui/dom'
import { createCodeEditor, type CodeEditorHandle } from './code-editor'
import { detectLanguage, formatLanguageLabel, getFileBasename } from './languages'
import stylesCss from './styles.css?inline'
import type { FileHandlerContext, FloatingAskOffer, ThemeState } from './types'

const STYLE_ELEMENT_ID = 'piframe-text-editor-styles'
const MAX_TEXT_FILE_BYTES = 5 * 1024 * 1024
const BINARY_PROBE_CHARS = 8192
const AUTOSAVE_DELAY_MS = 500
const THEME_APPLIED_EVENT = 'piframe:theme-applied'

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

const styleManager = createStyleManager(STYLE_ELEMENT_ID, stylesCss)

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function containsBinaryNul(text: string): boolean {
  const sample = text.slice(0, BINARY_PROBE_CHARS)
  return sample.includes('\u0000')
}

function canAutoFocusEditor(root: HTMLElement): boolean {
  if (!root.isConnected || root.closest('[inert]')) return false
  const active = document.activeElement
  if (!active || active === document.body || active === document.documentElement) return true
  if (root.contains(active)) return true
  if (active.closest('[role="dialog"], [aria-modal="true"]')) return false
  const tag = active.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return false
  if (
    active instanceof HTMLElement &&
    (active.isContentEditable ||
      active.getAttribute('contenteditable') === 'true' ||
      active.getAttribute('contenteditable') === '')
  ) {
    return false
  }
  return true
}

/**
 * Mounts the CodeMirror 6 text/code viewer & editor into a piframe WorkspaceView container.
 * Reuses the autosave, SHA-256 conflict detection, external change reload, reading scale,
 * and floating "Ask about this" quote workflow from piframe's original built-in workspace.
 */
export function mount(container: HTMLElement, ctx: FileHandlerContext): () => void {
  const releaseStyles = styleManager.acquire()

  const filePath = ctx.filePath
  const fileName = getFileBasename(filePath)
  const language = detectLanguage(filePath)

  let disposed = false
  let autoFocusPending = Boolean(ctx.autoFocus)
  let draft: DraftState | null = null
  let conflict: ConflictState | null = null
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  let savingPromise: Promise<void> | null = null
  let editorHandle: CodeEditorHandle | null = null
  let wordWrap = false
  let textScale = clampReadingScale(ctx.textScale ?? 1)
  let currentTheme: ThemeState = ctx.theme
  let askOffer: FloatingAskOffer | null = null
  let warningEl: HTMLDivElement | null = null

  // --- Root layout ---
  const root = document.createElement('div')
  root.className = 'pf-pane pte-page'
  root.dataset.layout = 'wide'
  root.style.setProperty('--reading-scale', String(textScale))

  // Header
  const header = createFilePaneHeader({
    title: fileName,
    titleTooltip: filePath,
    menuHeading: 'File options',
    menuLabel: 'File options',
    getMenuItems: () => [
      {
        id: 'word-wrap',
        label: 'Word wrap',
        hint: wordWrap ? 'On' : 'Off',
        checked: wordWrap,
        checkType: 'checkbox',
        hideCheck: true,
        closeOnSelect: false,
        onSelect: () => {
          wordWrap = !wordWrap
          editorHandle?.setWordWrap(wordWrap)
        }
      },
      {
        id: 'reveal',
        label: 'Reveal in Finder',
        onSelect: () => {
          if (ctx.onRevealInFinder) {
            ctx.onRevealInFinder()
            return
          }
          const winPiframe = (
            window as unknown as {
              piframe?: { files?: { revealInFinder?: (p: string) => Promise<void> } }
            }
          ).piframe
          void winPiframe?.files?.revealInFinder?.(filePath).catch((cause: unknown) => {
            setError(cause instanceof Error ? cause.message : String(cause))
          })
        }
      }
    ]
  })
  header.statusEl.setAttribute('role', 'status')

  const langBadge = createBadge({
    label: formatLanguageLabel(language),
    className: 'pte-lang-chip'
  })
  header.titleEl.after(langBadge)

  const menuTooltip = header.menuTrigger ? attachTooltip(header.menuTrigger, 'File options') : null

  // Error banner
  const retryBtn = createButton({
    label: 'Retry save',
    variant: 'secondary',
    size: 'sm',
    onClick: () => {
      void flush()
    }
  })
  retryBtn.hidden = true
  retryBtn.style.display = 'none'

  const errorBanner = createBanner({
    message: '',
    tone: 'err',
    variant: 'bar',
    actions: [retryBtn],
    className: 'pte-error-banner'
  })
  errorBanner.hidden = true
  errorBanner.style.display = 'none'
  const errorText = errorBanner.querySelector<HTMLSpanElement>('.pf-banner-main > span')!

  // Conflict banner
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
    className: 'pte-conflict-banner'
  })
  conflictBanner.hidden = true
  conflictBanner.style.display = 'none'

  // Body area (loading / warning card / editor)
  const loadingEl = createLoadingState('Opening file…')

  const editorContainer = document.createElement('div')
  editorContainer.className = 'writing-file-editor'
  editorContainer.hidden = true
  editorContainer.style.display = 'none'
  const editorHost = document.createElement('div')
  editorHost.className = 'editor-host'
  editorContainer.appendChild(editorHost)

  // Floating Ask-about-this pill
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
    header.element,
    errorBanner,
    conflictBanner,
    loadingEl,
    editorContainer,
    askPill.element
  )
  container.appendChild(root)

  // --- UI state helpers ---
  const setStatus = (next: SaveStatus): void => {
    if (disposed) return
    const tone = next === 'Not saved' ? 'err' : next === 'Saving…' ? 'dirty' : 'muted'
    header.setStatus(next, tone)
  }

  const setError = (message: string): void => {
    if (disposed) return
    errorText.textContent = message
    errorBanner.hidden = !message
    errorBanner.style.display = message ? '' : 'none'
    const showRetry = Boolean(message && !conflict && draft)
    retryBtn.hidden = !showRetry
    retryBtn.style.display = showRetry ? '' : 'none'
  }

  const setConflict = (next: ConflictState | null): void => {
    conflict = next
    if (disposed) return
    conflictBanner.hidden = !next
    conflictBanner.style.display = next ? '' : 'none'
    const showRetry = Boolean(errorText.textContent && !next && draft)
    retryBtn.hidden = !showRetry
    retryBtn.style.display = showRetry ? '' : 'none'
  }

  const renderAskOffer = (offer: FloatingAskOffer | null): void => {
    askOffer = offer
    if (disposed || !offer) {
      askPill.hide()
      return
    }
    const clampedX = Math.min(Math.max(offer.x, 72), Math.max(72, window.innerWidth - 72))
    const clampedY = Math.max(52, offer.y)
    askPill.show(clampedX, clampedY)
  }

  const applyLocalTextScale = (nextScale: number): void => {
    const clamped = clampReadingScale(nextScale)
    textScale = clamped
    root.style.setProperty('--reading-scale', String(clamped))
    editorHandle?.setTextScale(clamped)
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

  const handleDraftChange = (nextContent: string): void => {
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
  }

  const mountEditorWithContent = (content: string, hash: string): void => {
    if (disposed) return
    loadingEl.hidden = true
    loadingEl.style.display = 'none'
    warningEl?.remove()
    warningEl = null
    editorContainer.hidden = false
    editorContainer.style.display = ''

    draft = {
      path: filePath,
      content,
      savedContent: content,
      hash
    }
    setConflict(null)
    setError('')
    setStatus('Saved')

    editorHandle?.destroy()
    editorHost.innerHTML = ''
    editorHandle = createCodeEditor({
      parent: editorHost,
      filePath,
      language,
      initialDoc: content,
      textScale,
      wordWrap,
      theme: currentTheme,
      onChange: handleDraftChange,
      onSave: () => {
        void flush()
      },
      onOffer: renderAskOffer
    })

    if (autoFocusPending) {
      autoFocusPending = false
      if (canAutoFocusEditor(root)) {
        editorHandle.focusAtStart()
      }
    }
  }

  const showWarningCard = (
    headingText: string,
    detailText: string,
    onOpenAnyway: () => Promise<void>
  ): void => {
    if (disposed) return
    loadingEl.hidden = true
    loadingEl.style.display = 'none'
    editorContainer.hidden = true
    editorContainer.style.display = 'none'
    warningEl?.remove()

    const openBtn = createButton({
      label: 'Open anyway as UTF-8',
      variant: 'secondary',
      onClick: () => {
        openBtn.disabled = true
        const lbl = openBtn.querySelector('.pf-btn-label')
        if (lbl) lbl.textContent = 'Opening…'
        void onOpenAnyway().catch((cause: unknown) => {
          openBtn.disabled = false
          if (lbl) lbl.textContent = 'Open anyway as UTF-8'
          setError(cause instanceof Error ? cause.message : String(cause))
        })
      }
    })

    warningEl = createStateCard({
      icon: 'warning',
      title: headingText,
      description: detailText,
      actions: [openBtn],
      centered: true
    })
    root.insertBefore(warningEl, editorContainer)
  }

  // --- Wire global listeners ---
  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      if (!event.defaultPrevented) {
        event.preventDefault()
        void flush()
      }
    }
  }

  const onThemeApplied = (): void => {
    editorHandle?.setTheme()
  }

  window.addEventListener('keydown', onWindowKeyDown)
  window.addEventListener(THEME_APPLIED_EVENT, onThemeApplied)

  const offThemeChange = ctx.onThemeChange?.((nextTheme) => {
    currentTheme = nextTheme
    editorHandle?.setTheme(nextTheme)
  })

  const offTextScaleChange = ctx.onTextScaleChange?.((nextScale) => {
    applyLocalTextScale(nextScale)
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
          setStatus('Saved')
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

  // --- Initial file load ---
  const loadTextNow = async (): Promise<void> => {
    const loaded = await ctx.files.readText(filePath)
    if (disposed) return
    mountEditorWithContent(loaded.content, loaded.hash)
  }

  void (async () => {
    try {
      if (typeof ctx.files.stat === 'function') {
        const stat = await ctx.files.stat(filePath)
        if (disposed) return
        if (stat && stat.size > MAX_TEXT_FILE_BYTES) {
          showWarningCard(
            `${fileName} is large (${formatByteSize(stat.size)})`,
            'Opening very large text files may slow down the editor. You can still open it as UTF-8 text.',
            loadTextNow
          )
          return
        }
      }

      const loaded = await ctx.files.readText(filePath)
      if (disposed) return
      if (containsBinaryNul(loaded.content)) {
        showWarningCard(
          `${fileName} looks like a binary file`,
          'Null bytes were detected in this file. Editing it as UTF-8 text may corrupt binary data.',
          async () => {
            mountEditorWithContent(loaded.content, loaded.hash)
          }
        )
        return
      }
      mountEditorWithContent(loaded.content, loaded.hash)
    } catch (cause: unknown) {
      if (!disposed) {
        loadingEl.hidden = true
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
    menuTooltip?.destroy()
    header.destroy()
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (draft && !conflict && isDirty(draft)) {
      const finalDraft = draft
      void ctx.files
        .writeText(finalDraft.path, finalDraft.content, finalDraft.hash)
        .catch(() => undefined)
    }
    editorHandle?.destroy()
    editorHandle = null
    root.remove()
    releaseStyles()
  }
}

export default mount
