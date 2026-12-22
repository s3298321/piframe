import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type JSX
} from 'react'
import {
  canStepReadingScale,
  clampReadingScale,
  formatReadingScale,
  parseReadingPercent,
  stepReadingScale
} from '../core/reading-scale'
import { normalizeMarkdownSettings } from '../core/settings'
import { formatShortcutLabel } from '../core/sketch'
import {
  DEFAULT_MARKDOWN_SETTINGS,
  type FileHandlerContext,
  type FloatingAskOffer,
  type MarkdownExtensionSettings,
  type ThemeState
} from '../shared/types'
import { MarkdownIcon } from './icons'
import { MarkdownEditor, type MarkdownEditorHandle } from './MarkdownEditor'

const MAX_MARKDOWN_FILE_BYTES = 5 * 1024 * 1024
const BINARY_PROBE_CHARS = 8192
const AUTOSAVE_DELAY_MS = 500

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

interface WarningState {
  heading: string
  detail: string
  onOpenAnyway: () => Promise<void>
}

function getFileBasename(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  return idx >= 0 ? relPath.slice(idx + 1) : relPath
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function containsBinaryNul(text: string): boolean {
  return text.slice(0, BINARY_PROBE_CHARS).includes('\u0000')
}

export interface MarkdownAppProps {
  ctx: FileHandlerContext
  onRegisterFlush?: (fn: () => void) => void
}

export function MarkdownApp({ ctx, onRegisterFlush }: MarkdownAppProps): JSX.Element {
  const filePath = ctx.filePath
  const fileName = getFileBasename(filePath)

  const [loading, setLoading] = useState(true)
  const [initialDoc, setInitialDoc] = useState<string | null>(null)
  const [warning, setWarning] = useState<WarningState | null>(null)
  const [openingWarning, setOpeningWarning] = useState(false)
  const [status, setStatus] = useState<SaveStatus>('')
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState<ConflictState | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [theme, setTheme] = useState<ThemeState>(ctx.theme)
  const [textScale, setTextScale] = useState<number>(() => clampReadingScale(ctx.textScale ?? 1))
  const [editingScale, setEditingScale] = useState(false)
  const [scaleInput, setScaleInput] = useState('')
  const [askOffer, setAskOffer] = useState<FloatingAskOffer | null>(null)
  const [settings, setSettings] = useState<MarkdownExtensionSettings>(DEFAULT_MARKDOWN_SETTINGS)

  const editorRef = useRef<MarkdownEditorHandle>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const scaleInputRef = useRef<HTMLInputElement>(null)
  const disposedRef = useRef(false)
  const draftRef = useRef<DraftState | null>(null)
  const conflictRef = useRef<ConflictState | null>(null)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const savingPromiseRef = useRef<Promise<void> | null>(null)

  const isDirty = (d: DraftState): boolean => d.content !== d.savedContent

  const setConflictState = useCallback((next: ConflictState | null) => {
    conflictRef.current = next
    if (!disposedRef.current) setConflict(next)
  }, [])

  const flush = useCallback(
    async (forceOverwrite = false): Promise<void> => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      if (savingPromiseRef.current) {
        await savingPromiseRef.current
        if (!forceOverwrite && (!draftRef.current || !isDirty(draftRef.current))) return
      }
      const activeDraft = draftRef.current
      if (!activeDraft) return
      if (conflictRef.current && !forceOverwrite) return
      if (!forceOverwrite && !isDirty(activeDraft)) return

      const task = (async () => {
        try {
          if (!disposedRef.current) setStatus('Saving…')
          await editorRef.current?.waitForImages()
          let snapshot = activeDraft.content
          if (editorRef.current) {
            const flushed = await editorRef.current.flushSketches(snapshot)
            if (flushed !== snapshot) {
              const previousSnapshot = snapshot
              snapshot = flushed
              if (draftRef.current === activeDraft && activeDraft.content === previousSnapshot) {
                activeDraft.content = flushed
              }
            }
          }
          const expectedHash = forceOverwrite ? null : activeDraft.hash
          const result = await ctx.files.writeText(activeDraft.path, snapshot, expectedHash)
          if (result.status === 'conflict') {
            setConflictState({
              diskContent: result.diskContent,
              diskHash: result.diskHash,
              diskMtimeMs: result.diskMtimeMs
            })
            if (!disposedRef.current) {
              setStatus('Not saved')
              setError('This file changed on disk while you were editing it.')
            }
            return
          }
          if (draftRef.current === activeDraft) {
            activeDraft.savedContent = snapshot
            activeDraft.hash = result.hash
          }
          setConflictState(null)
          if (!disposedRef.current) {
            setError('')
            setStatus(draftRef.current && draftRef.current.content === snapshot ? 'Saved' : 'Saving…')
          }
        } catch (cause: unknown) {
          if (!disposedRef.current) {
            setStatus('Not saved')
            setError(cause instanceof Error ? cause.message : String(cause))
          }
        }
      })()

      savingPromiseRef.current = task
      try {
        await task
      } finally {
        savingPromiseRef.current = null
      }
    },
    [ctx.files, setConflictState]
  )

  const scheduleAutosave = useCallback((): void => {
    if (!disposedRef.current) setStatus('Saving…')
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = setTimeout(() => {
      void flush()
    }, AUTOSAVE_DELAY_MS)
  }, [flush])

  const handleDraftChange = useCallback(
    (nextContent: string): void => {
      const current = draftRef.current
      if (!current) return
      if (nextContent === current.content) return
      current.content = nextContent
      scheduleAutosave()
    },
    [scheduleAutosave]
  )

  const resolveConflict = useCallback(
    (keepLocal: boolean): void => {
      const currentConflict = conflictRef.current
      const currentDraft = draftRef.current
      if (!currentConflict || !currentDraft) return
      if (keepLocal) {
        currentDraft.hash = currentConflict.diskHash
        setConflictState(null)
        setError('')
        void flush(true)
        return
      }
      currentDraft.content = currentConflict.diskContent
      currentDraft.savedContent = currentConflict.diskContent
      currentDraft.hash = currentConflict.diskHash
      editorRef.current?.setDocExternal(currentConflict.diskContent)
      setConflictState(null)
      setError('')
      setStatus('Saved')
    },
    [flush, setConflictState]
  )

  const applyLocalTextScale = useCallback(
    (nextScale: number, notifyHost: boolean): void => {
      const clamped = clampReadingScale(nextScale)
      setTextScale(clamped)
      if (notifyHost) {
        ctx.onUpdateTextScale?.(clamped)
      }
      queueMicrotask(() => editorRef.current?.requestMeasure())
    },
    [ctx]
  )

  const loadSettings = useCallback(async (): Promise<void> => {
    if (!ctx.settings) return
    try {
      const raw = await ctx.settings.getAll('effective')
      if (!disposedRef.current) {
        setSettings(normalizeMarkdownSettings(raw))
      }
    } catch {
      // Fall back to default settings if storage is unavailable.
    }
  }, [ctx.settings])

  useEffect(() => {
    void loadSettings()
    const offSettings = ctx.settings?.onChange(() => {
      void loadSettings()
    })
    return () => {
      offSettings?.()
    }
  }, [ctx.settings, loadSettings])

  useEffect(() => {
    disposedRef.current = false
    onRegisterFlush?.(() => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      const finalDraft = draftRef.current
      const assets = editorRef.current?.getSketchAssets() ?? null
      const inFlight = savingPromiseRef.current
      if (!finalDraft || conflictRef.current) return
      void (async () => {
        try {
          if (inFlight) {
            await inFlight.catch(() => undefined)
          }
          if (conflictRef.current) return
          if (isDirty(finalDraft)) {
            let snapshot = finalDraft.content
            if (assets) {
              const remapped = await assets.flush(snapshot)
              for (const [oldLink, newLink] of remapped) {
                snapshot = snapshot.split(oldLink).join(newLink)
              }
            }
            const writeResult = await ctx.files.writeText(finalDraft.path, snapshot, finalDraft.hash)
            if (writeResult.status === 'ok' && assets) {
              await assets.cleanupUnused(snapshot)
            }
          } else if (assets) {
            await assets.cleanupUnused(finalDraft.savedContent)
          }
        } catch {
          // Best-effort flush and sketch cleanup on unmount.
        }
      })()
    })

    return () => {
      disposedRef.current = true
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
    }
  }, [ctx.files, onRegisterFlush])

  // Initial file load
  useEffect(() => {
    let alive = true
    const mountContent = (content: string, hash: string): void => {
      if (!alive) return
      draftRef.current = {
        path: filePath,
        content,
        savedContent: content,
        hash
      }
      setConflictState(null)
      setWarning(null)
      setError('')
      setStatus('Saved')
      setInitialDoc(content)
      setLoading(false)
    }

    const loadNow = async (): Promise<void> => {
      const loaded = await ctx.files.readText(filePath)
      mountContent(loaded.content, loaded.hash)
    }

    void (async () => {
      try {
        if (typeof ctx.files.stat === 'function') {
          const stat = await ctx.files.stat(filePath)
          if (!alive) return
          if (stat && stat.size > MAX_MARKDOWN_FILE_BYTES) {
            setLoading(false)
            setWarning({
              heading: `${fileName} is large (${formatByteSize(stat.size)})`,
              detail:
                'Opening very large Markdown files may slow down live preview. You can still open it as UTF-8 text.',
              onOpenAnyway: loadNow
            })
            return
          }
        }

        const loaded = await ctx.files.readText(filePath)
        if (!alive) return
        if (containsBinaryNul(loaded.content)) {
          setLoading(false)
          setWarning({
            heading: `${fileName} looks like a binary file`,
            detail: 'Null bytes were detected in this file. Editing it as UTF-8 text may corrupt binary data.',
            onOpenAnyway: async () => {
              mountContent(loaded.content, loaded.hash)
            }
          })
          return
        }
        mountContent(loaded.content, loaded.hash)
      } catch (cause: unknown) {
        if (!alive) return
        setLoading(false)
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    })()

    return () => {
      alive = false
    }
  }, [ctx.files, fileName, filePath, setConflictState])

  // Host theme, scale, external change subscriptions
  useEffect(() => {
    const offTheme = ctx.onThemeChange?.((nextTheme) => {
      setTheme(nextTheme)
    })
    const offScale = ctx.onTextScaleChange?.((nextScale) => {
      applyLocalTextScale(nextScale, false)
    })
    const offExternal = ctx.onExternalChange?.(() => {
      const currentDraft = draftRef.current
      if (disposedRef.current || !currentDraft) return
      void ctx.files
        .readText(filePath)
        .then((latest) => {
          if (disposedRef.current || draftRef.current !== currentDraft) return
          if (latest.hash === currentDraft.hash) return
          if (!isDirty(currentDraft)) {
            currentDraft.content = latest.content
            currentDraft.savedContent = latest.content
            currentDraft.hash = latest.hash
            editorRef.current?.setDocExternal(latest.content)
            setConflictState(null)
            setError('')
            setStatus('Saved')
          } else {
            setConflictState({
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
    return () => {
      offTheme?.()
      offScale?.()
      offExternal?.()
    }
  }, [applyLocalTextScale, ctx, filePath, setConflictState])

  // Menu dismiss & global Cmd/Ctrl+S
  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      if (menuOpen && menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        if (!event.defaultPrevented) {
          event.preventDefault()
          void flush()
        }
        return
      }
      if (event.key === 'Escape' && menuOpen) {
        setMenuOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [flush, menuOpen])

  useEffect(() => {
    if (editingScale) {
      scaleInputRef.current?.focus()
      scaleInputRef.current?.select()
    }
  }, [editingScale])

  const persistSetting = (key: string, value: unknown): void => {
    if (!ctx.settings) return
    void ctx.settings.set(key, value, 'project').catch(() => {
      void ctx.settings?.set(key, value, 'user').catch(() => undefined)
    })
  }

  const toggleLineNumbers = (): void => {
    const next = !settings.showLineNumbers
    setSettings((prev) => ({ ...prev, showLineNumbers: next }))
    persistSetting('showLineNumbers', next)
  }

  const toggleWideText = (): void => {
    const next = settings.textLayout === 'wide' ? 'thin' : 'wide'
    setSettings((prev) => ({ ...prev, textLayout: next }))
    persistSetting('textLayout', next)
  }

  const handleInsertSketch = (): void => {
    setMenuOpen(false)
    editorRef.current?.insertSketch()
  }

  const handleOpenSettings = (): void => {
    setMenuOpen(false)
    ctx.onOpenSettings?.(`ext:${ctx.extensionId}:markdown`)
  }

  const handleRevealInFinder = (): void => {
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
  }

  const commitScaleInput = (): void => {
    const parsed = parseReadingPercent(scaleInput)
    setEditingScale(false)
    if (parsed !== null && parsed !== textScale) {
      applyLocalTextScale(parsed, true)
    }
  }

  const handleAttachAskOffer = (): void => {
    if (!askOffer) return
    const current = askOffer
    setAskOffer(null)
    current.onAttach?.()
    ctx.chat.askAbout(current.quote)
  }

  const formattedScale = formatReadingScale(textScale)
  const askX = askOffer ? Math.min(Math.max(askOffer.x, 72), Math.max(72, window.innerWidth - 72)) : 0
  const askY = askOffer ? Math.max(52, askOffer.y) : 0

  return (
    <div
      className="pmd-page writing-page"
      data-layout="wide"
      style={{ '--reading-scale': String(textScale) } as CSSProperties}
    >
      <div className="writing-page-heading">
        <h1 className="writing-file-title" title={filePath}>
          {fileName}
        </h1>

        {status && (
          <span className="meta workspace-save-status" role="status">
            {status}
          </span>
        )}

        <div className="workspace-menu-host" ref={menuRef}>
          <button
            type="button"
            className={`ghost workspace-menu-trigger${menuOpen ? ' open' : ''}`}
            aria-label="Note options"
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <MarkdownIcon name="more" size={16} />
          </button>

          {menuOpen && (
            <div className="workspace-options-panel" role="menu">
              <div className="workspace-menu-heading">Note options</div>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={settings.showLineNumbers}
                className={`workspace-menu-item${settings.showLineNumbers ? ' checked' : ''}`}
                onClick={toggleLineNumbers}
              >
                <span className="workspace-menu-label">Line numbers</span>
                <span className="workspace-menu-hint">{settings.showLineNumbers ? 'On' : 'Off'}</span>
              </button>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={settings.textLayout === 'wide'}
                className={`workspace-menu-item${settings.textLayout === 'wide' ? ' checked' : ''}`}
                onClick={toggleWideText}
              >
                <span className="workspace-menu-label">Wide text</span>
                <span className="workspace-menu-hint">
                  {settings.textLayout === 'wide' ? 'On' : 'Off'}
                </span>
              </button>
              {initialDoc !== null && (
                <button
                  type="button"
                  role="menuitem"
                  className="workspace-menu-item"
                  onClick={handleInsertSketch}
                >
                  <span className="workspace-menu-label">Insert sketch</span>
                  <span className="workspace-menu-hint">
                    {formatShortcutLabel(settings.sketch.shortcut)}
                  </span>
                </button>
              )}
              {ctx.onOpenSettings && (
                <button
                  type="button"
                  role="menuitem"
                  className="workspace-menu-item"
                  onClick={handleOpenSettings}
                >
                  <span className="workspace-menu-label">Markdown settings…</span>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className="workspace-menu-item"
                onClick={handleRevealInFinder}
              >
                <span className="workspace-menu-label">Reveal in Finder</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="writing-error" role="alert">
          <span>{error}</span>
          {!conflict && draftRef.current && (
            <button type="button" className="pmd-btn secondary" onClick={() => void flush()}>
              Retry save
            </button>
          )}
        </div>
      )}

      {conflict && (
        <div className="writing-conflict-banner" role="alert">
          <span>External change detected on disk.</span>
          <div className="writing-conflict-actions">
            <button type="button" className="pmd-btn secondary" onClick={() => resolveConflict(true)}>
              Keep my edits
            </button>
            <button type="button" className="pmd-btn" onClick={() => resolveConflict(false)}>
              Reload from disk
            </button>
          </div>
        </div>
      )}

      {loading && <div className="pmd-loading">Opening file…</div>}

      {!loading && warning && (
        <div className="writing-file-view">
          <div className="writing-file-card">
            <h2>{warning.heading}</h2>
            <p>{warning.detail}</p>
            <div className="writing-file-card-actions">
              <button
                type="button"
                className="pmd-btn secondary"
                disabled={openingWarning}
                onClick={() => {
                  setOpeningWarning(true)
                  void warning.onOpenAnyway().catch((cause: unknown) => {
                    setOpeningWarning(false)
                    setError(cause instanceof Error ? cause.message : String(cause))
                  })
                }}
              >
                {openingWarning ? 'Opening…' : 'Open anyway as UTF-8'}
              </button>
            </div>
          </div>
        </div>
      )}

      {!loading && initialDoc !== null && (
        <>
          <MarkdownEditor
            ref={editorRef}
            filePath={filePath}
            initial={initialDoc}
            assetsDir={settings.assetsDir}
            files={ctx.files}
            showLineNumbers={settings.showLineNumbers}
            textLayout={settings.textLayout}
            sketchSettings={settings.sketch}
            theme={theme}
            onChange={handleDraftChange}
            onOffer={setAskOffer}
            onError={setError}
            onSave={() => void flush()}
          />

          <div className="reading-size-strip">
            <div
              className="reading-size"
              role="group"
              aria-label="Text size"
              onMouseDown={(event) => {
                if (!(event.target instanceof HTMLInputElement)) {
                  event.preventDefault()
                }
              }}
            >
              <button
                type="button"
                className="reading-size-larger"
                aria-label="Larger text"
                title="Larger text"
                disabled={!canStepReadingScale(textScale, 1)}
                onClick={() => applyLocalTextScale(stepReadingScale(textScale, 1), true)}
              >
                A<span aria-hidden="true">+</span>
              </button>
              {editingScale ? (
                <input
                  ref={scaleInputRef}
                  type="text"
                  inputMode="numeric"
                  maxLength={5}
                  className="reading-size-field"
                  aria-label="Text size in percent, from 50 to 200"
                  value={scaleInput}
                  onChange={(event) => setScaleInput(event.target.value)}
                  onBlur={commitScaleInput}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      commitScaleInput()
                    } else if (event.key === 'Escape') {
                      event.preventDefault()
                      setEditingScale(false)
                    }
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="reading-size-value"
                  title="Type a text size"
                  aria-label={`Text size ${formattedScale}. Press to type a size`}
                  onClick={() => {
                    setScaleInput(String(Math.round(textScale * 100)))
                    setEditingScale(true)
                  }}
                >
                  {formattedScale}
                </button>
              )}
              <button
                type="button"
                className="reading-size-smaller"
                aria-label="Smaller text"
                title="Smaller text"
                disabled={!canStepReadingScale(textScale, -1)}
                onClick={() => applyLocalTextScale(stepReadingScale(textScale, -1), true)}
              >
                A<span aria-hidden="true">−</span>
              </button>
            </div>
          </div>
        </>
      )}

      {askOffer && (
        <button
          type="button"
          className="ask-about"
          style={{ left: `${askX}px`, top: `${askY}px` }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={handleAttachAskOffer}
        >
          Ask about this
        </button>
      )}
    </div>
  )
}
