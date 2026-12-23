import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX
} from 'react'
import { clampReadingScale } from '@piframe/ui/core'
import {
  AskAboutPill,
  Banner,
  Button,
  FilePaneHeader,
  LoadingState,
  ReadingSizePill,
  StateCard,
  type MenuItem
} from '@piframe/ui/react'
import { normalizeMarkdownSettings } from '../core/settings'
import { formatShortcutLabel } from '../core/sketch'
import {
  DEFAULT_MARKDOWN_SETTINGS,
  type FileHandlerContext,
  type FloatingAskOffer,
  type MarkdownExtensionSettings,
  type ThemeState
} from '../shared/types'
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
  const [theme, setTheme] = useState<ThemeState>(ctx.theme)
  const [textScale, setTextScale] = useState<number>(() => clampReadingScale(ctx.textScale ?? 1))
  const [askOffer, setAskOffer] = useState<FloatingAskOffer | null>(null)
  const [settings, setSettings] = useState<MarkdownExtensionSettings>(DEFAULT_MARKDOWN_SETTINGS)

  const editorRef = useRef<MarkdownEditorHandle>(null)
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

  // Global Cmd/Ctrl+S
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        if (!event.defaultPrevented) {
          event.preventDefault()
          void flush()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [flush])

  const persistSetting = useCallback(
    (key: string, value: unknown): void => {
      if (!ctx.settings) return
      void ctx.settings.set(key, value, 'project').catch(() => {
        void ctx.settings?.set(key, value, 'user').catch(() => undefined)
      })
    },
    [ctx.settings]
  )

  const toggleLineNumbers = useCallback((): void => {
    setSettings((prev) => {
      const next = !prev.showLineNumbers
      persistSetting('showLineNumbers', next)
      return { ...prev, showLineNumbers: next }
    })
  }, [persistSetting])

  const toggleWideText = useCallback((): void => {
    setSettings((prev) => {
      const next = prev.textLayout === 'wide' ? 'thin' : 'wide'
      persistSetting('textLayout', next)
      return { ...prev, textLayout: next }
    })
  }, [persistSetting])

  const handleInsertSketch = useCallback((): void => {
    editorRef.current?.insertSketch()
  }, [])

  const handleOpenSettings = useCallback((): void => {
    ctx.onOpenSettings?.(`ext:${ctx.extensionId}:markdown`)
  }, [ctx])

  const handleRevealInFinder = useCallback((): void => {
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
  }, [ctx, filePath])

  const handleAttachAskOffer = (): void => {
    if (!askOffer) return
    const current = askOffer
    setAskOffer(null)
    current.onAttach?.()
    ctx.chat.askAbout(current.quote)
  }

  const menuItems = useMemo<MenuItem[]>(() => {
    const items: MenuItem[] = [
      {
        id: 'line-numbers',
        label: 'Line numbers',
        hint: settings.showLineNumbers ? 'On' : 'Off',
        checked: settings.showLineNumbers,
        checkType: 'checkbox',
        className: 'workspace-menu-item',
        onSelect: toggleLineNumbers
      },
      {
        id: 'wide-text',
        label: 'Wide text',
        hint: settings.textLayout === 'wide' ? 'On' : 'Off',
        checked: settings.textLayout === 'wide',
        checkType: 'checkbox',
        className: 'workspace-menu-item',
        onSelect: toggleWideText
      }
    ]
    if (initialDoc !== null) {
      items.push({
        id: 'insert-sketch',
        label: 'Insert sketch',
        hint: formatShortcutLabel(settings.sketch.shortcut),
        separatorBefore: true,
        className: 'workspace-menu-item',
        onSelect: handleInsertSketch
      })
    }
    if (ctx.onOpenSettings) {
      items.push({
        id: 'markdown-settings',
        label: 'Markdown settings…',
        separatorBefore: initialDoc === null,
        className: 'workspace-menu-item',
        onSelect: handleOpenSettings
      })
    }
    items.push({
      id: 'reveal-in-finder',
      label: 'Reveal in Finder',
      className: 'workspace-menu-item',
      onSelect: handleRevealInFinder
    })
    return items
  }, [
    ctx.onOpenSettings,
    handleInsertSketch,
    handleOpenSettings,
    handleRevealInFinder,
    initialDoc,
    settings.showLineNumbers,
    settings.sketch.shortcut,
    settings.textLayout,
    toggleLineNumbers,
    toggleWideText
  ])

  const askX = askOffer ? Math.min(Math.max(askOffer.x, 72), Math.max(72, window.innerWidth - 72)) : 0
  const askY = askOffer ? Math.max(52, askOffer.y) : 0

  return (
    <div
      className="pmd-page pf-pane writing-page"
      data-layout="wide"
      style={{ '--reading-scale': String(textScale) } as CSSProperties}
    >
      <FilePaneHeader
        title={fileName}
        titleTooltip={filePath}
        status={status || undefined}
        statusTone={status === 'Not saved' ? 'err' : status === 'Saving…' ? 'dirty' : 'muted'}
        menuHeading="Note options"
        menuLabel="Note options"
        menuItems={menuItems}
      />

      {error && (
        <Banner
          tone="err"
          variant="bar"
          actions={
            !conflict && draftRef.current ? (
              <Button variant="secondary" size="sm" onClick={() => void flush()}>
                Retry save
              </Button>
            ) : undefined
          }
        >
          {error}
        </Banner>
      )}

      {conflict && (
        <Banner
          tone="warn"
          variant="bar"
          role="alert"
          className="writing-conflict-banner"
          actions={
            <div className="writing-conflict-actions">
              <Button variant="secondary" size="sm" onClick={() => resolveConflict(true)}>
                Keep my edits
              </Button>
              <Button variant="primary" size="sm" onClick={() => resolveConflict(false)}>
                Reload from disk
              </Button>
            </div>
          }
        >
          External change detected on disk.
        </Banner>
      )}

      {loading && <LoadingState label="Opening file…" />}

      {!loading && warning && (
        <StateCard
          centered
          icon="warning"
          title={warning.heading}
          description={warning.detail}
          actions={
            <Button
              variant="secondary"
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
            </Button>
          }
        />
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

          <ReadingSizePill
            scale={textScale}
            onChange={(next) => applyLocalTextScale(next, true)}
          />
        </>
      )}

      {askOffer && <AskAboutPill x={askX} y={askY} onAsk={handleAttachAskOffer} />}
    </div>
  )
}
