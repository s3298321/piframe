import { createCodeEditor, type CodeEditorHandle } from './code-editor'
import { detectLanguage, formatLanguageLabel, getFileBasename } from './languages'
import {
  canStepReadingScale,
  clampReadingScale,
  formatReadingScale,
  parseReadingPercent,
  stepReadingScale
} from './reading-scale'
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

function ensureStylesInjected(): void {
  if (typeof document === 'undefined') return
  if (document.getElementById(STYLE_ELEMENT_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ELEMENT_ID
  style.textContent = stylesCss
  document.head.appendChild(style)
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function containsBinaryNul(text: string): boolean {
  const sample = text.slice(0, BINARY_PROBE_CHARS)
  return sample.includes('\u0000')
}

function createMoreIcon(): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', '16')
  svg.setAttribute('height', '16')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  for (const cx of ['12', '19', '5']) {
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
    circle.setAttribute('cx', cx)
    circle.setAttribute('cy', '12')
    circle.setAttribute('r', '1')
    svg.appendChild(circle)
  }
  return svg
}

/**
 * Mounts the CodeMirror 6 text/code viewer & editor into a piframe WorkspaceView container.
 * Reuses the autosave, SHA-256 conflict detection, external change reload, reading scale,
 * and floating "Ask about this" quote workflow from piframe's original built-in workspace.
 */
export function mount(container: HTMLElement, ctx: FileHandlerContext): () => void {
  ensureStylesInjected()

  const filePath = ctx.filePath
  const fileName = getFileBasename(filePath)
  const language = detectLanguage(filePath)

  let disposed = false
  let draft: DraftState | null = null
  let conflict: ConflictState | null = null
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  let savingPromise: Promise<void> | null = null
  let editorHandle: CodeEditorHandle | null = null
  let wordWrap = false
  let menuOpen = false
  let textScale = clampReadingScale(ctx.textScale ?? 1)
  let currentTheme: ThemeState = ctx.theme
  let askOffer: FloatingAskOffer | null = null

  // --- Root layout ---
  const root = document.createElement('div')
  root.className = 'pte-page writing-page'
  root.dataset.layout = 'wide'
  root.style.setProperty('--reading-scale', String(textScale))

  // Header
  const heading = document.createElement('div')
  heading.className = 'writing-page-heading'

  const titleEl = document.createElement('h1')
  titleEl.className = 'writing-file-title'
  titleEl.textContent = fileName
  titleEl.title = filePath

  const langChip = document.createElement('span')
  langChip.className = 'pte-lang-chip'
  langChip.textContent = formatLanguageLabel(language)

  const statusEl = document.createElement('span')
  statusEl.className = 'meta workspace-save-status'
  statusEl.setAttribute('role', 'status')
  statusEl.style.display = 'none'

  const menuHost = document.createElement('div')
  menuHost.className = 'workspace-menu-host'

  const menuTrigger = document.createElement('button')
  menuTrigger.type = 'button'
  menuTrigger.className = 'ghost workspace-menu-trigger'
  menuTrigger.setAttribute('aria-label', 'File options')
  menuTrigger.setAttribute('aria-expanded', 'false')
  menuTrigger.setAttribute('aria-haspopup', 'menu')
  menuTrigger.appendChild(createMoreIcon())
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

  const saveItem = document.createElement('button')
  saveItem.type = 'button'
  saveItem.className = 'workspace-menu-item'
  saveItem.setAttribute('role', 'menuitem')
  const saveLabel = document.createElement('span')
  saveLabel.className = 'workspace-menu-label'
  saveLabel.textContent = 'Save now'
  const saveHint = document.createElement('span')
  saveHint.className = 'workspace-menu-hint'
  saveHint.textContent = '⌘S'
  saveItem.append(saveLabel, saveHint)
  menuPanel.appendChild(saveItem)

  const revealItem = document.createElement('button')
  revealItem.type = 'button'
  revealItem.className = 'workspace-menu-item'
  revealItem.setAttribute('role', 'menuitem')
  const revealLabel = document.createElement('span')
  revealLabel.className = 'workspace-menu-label'
  revealLabel.textContent = 'Reveal in Finder'
  revealItem.appendChild(revealLabel)
  menuPanel.appendChild(revealItem)

  menuHost.appendChild(menuPanel)
  heading.append(titleEl, langChip, statusEl, menuHost)

  // Error banner
  const errorBanner = document.createElement('div')
  errorBanner.className = 'writing-error'
  errorBanner.setAttribute('role', 'alert')
  errorBanner.style.display = 'none'
  const errorText = document.createElement('span')
  const retryBtn = document.createElement('button')
  retryBtn.type = 'button'
  retryBtn.className = 'pte-btn secondary'
  retryBtn.textContent = 'Retry save'
  errorBanner.append(errorText, retryBtn)

  // Conflict banner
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
  keepLocalBtn.className = 'pte-btn secondary'
  keepLocalBtn.textContent = 'Keep my edits'
  const reloadDiskBtn = document.createElement('button')
  reloadDiskBtn.type = 'button'
  reloadDiskBtn.className = 'pte-btn'
  reloadDiskBtn.textContent = 'Reload from disk'
  conflictActions.append(keepLocalBtn, reloadDiskBtn)
  conflictBanner.append(conflictMsg, conflictActions)

  // Body area (loading / warning card / editor)
  const loadingEl = document.createElement('div')
  loadingEl.className = 'pte-loading'
  loadingEl.textContent = 'Opening file…'

  const warningView = document.createElement('div')
  warningView.className = 'writing-file-view'
  warningView.style.display = 'none'

  const editorContainer = document.createElement('div')
  editorContainer.className = 'writing-file-editor'
  editorContainer.style.display = 'none'
  const editorHost = document.createElement('div')
  editorHost.className = 'editor-host'
  editorContainer.appendChild(editorHost)

  // Floating reading-size pill (bottom-left)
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

  // Floating Ask-about-this button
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
    heading,
    errorBanner,
    conflictBanner,
    loadingEl,
    warningView,
    editorContainer,
    readingStrip,
    askButton
  )
  container.appendChild(root)

  // --- UI state helpers ---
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
    if (disposed || !offer) {
      askButton.style.display = 'none'
      return
    }
    const clampedX = Math.min(Math.max(offer.x, 72), Math.max(72, window.innerWidth - 72))
    const clampedY = Math.max(52, offer.y)
    askButton.style.left = `${clampedX}px`
    askButton.style.top = `${clampedY}px`
    askButton.style.display = ''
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
    loadingEl.style.display = 'none'
    warningView.style.display = 'none'
    editorContainer.style.display = ''
    readingStrip.style.display = ''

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
  }

  const showWarningCard = (
    headingText: string,
    detailText: string,
    onOpenAnyway: () => Promise<void>
  ): void => {
    if (disposed) return
    loadingEl.style.display = 'none'
    editorContainer.style.display = 'none'
    readingStrip.style.display = 'none'
    warningView.style.display = 'flex'
    warningView.innerHTML = ''

    const card = document.createElement('div')
    card.className = 'writing-file-card'

    const h2 = document.createElement('h2')
    h2.textContent = headingText

    const p = document.createElement('p')
    p.textContent = detailText

    const actions = document.createElement('div')
    actions.className = 'writing-file-card-actions'

    const openBtn = document.createElement('button')
    openBtn.type = 'button'
    openBtn.className = 'pte-btn secondary'
    openBtn.textContent = 'Open anyway as UTF-8'
    openBtn.addEventListener('click', () => {
      openBtn.disabled = true
      openBtn.textContent = 'Opening…'
      void onOpenAnyway().catch((cause: unknown) => {
        openBtn.disabled = false
        openBtn.textContent = 'Open anyway as UTF-8'
        setError(cause instanceof Error ? cause.message : String(cause))
      })
    })

    actions.appendChild(openBtn)
    card.append(h2, p, actions)
    warningView.appendChild(card)
  }

  // --- Wire UI interactions ---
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

  saveItem.addEventListener('click', () => {
    setMenuOpen(false)
    void flush()
  })

  revealItem.addEventListener('click', () => {
    setMenuOpen(false)
    if (ctx.onRevealInFinder) {
      ctx.onRevealInFinder()
      return
    }
    const winPiframe = (
      window as unknown as { piframe?: { files?: { revealInFinder?: (p: string) => Promise<void> } } }
    ).piframe
    void winPiframe?.files?.revealInFinder?.(filePath).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause))
    })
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

  const onDocumentPointerDown = (event: PointerEvent): void => {
    if (menuOpen && !menuHost.contains(event.target as Node)) {
      setMenuOpen(false)
    }
  }

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && menuOpen) {
      setMenuOpen(false)
    }
  }

  const onThemeApplied = (): void => {
    editorHandle?.setTheme()
  }

  document.addEventListener('pointerdown', onDocumentPointerDown, true)
  window.addEventListener('keydown', onWindowKeyDown)
  window.addEventListener(THEME_APPLIED_EVENT, onThemeApplied)

  const offThemeChange = ctx.onThemeChange?.((nextTheme) => {
    currentTheme = nextTheme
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

  syncReadingScaleUi()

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
  }
}

export default mount
