import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import { createPortal } from 'react-dom'
import {
  AskAboutPill,
  Banner,
  Button,
  ConfirmDialog,
  LoadingState,
  PillBar,
  SegmentedControl,
  Tabs
} from '@piframe/ui/react'
import { availableBlockSlug } from '../../core/block-slugs'
import { currentFormat, newDraftRef } from '../../core/course-document'
import {
  copyElement,
  deleteElement,
  editElement,
  insertLessonBlock,
  locateElement,
  reorderElement
} from '../../core/course-editor'
import type {
  AuthoringCourse,
  AuthoringTarget,
  Block,
  ChatQuote,
  CourseManifest,
  Flashcard,
  Lesson,
  Module,
  SavePreview
} from '../../shared/types'
import { useAuthoringMotion } from '../authoring/useAuthoringMotion'
import {
  CourseFields,
  EditorAppearanceProvider,
  EditorAttachments,
  EditorClientProvider,
  EditorValidation,
  ElementFields
} from '../editor/CourseEditorFields'
import CourseEditorLayout from '../editor/CourseEditorLayout'
import CourseEditorOutline from '../editor/CourseEditorOutline'
import {
  BlockPreview,
  CourseOverviewPreview,
  FlashcardPreview,
  LessonPreview,
  ProjectPreview,
  type PreviewEditing
} from '../editor/CourseEditorPreview'
import CourseLessonWorkspace, {
  ElementsPalette,
  type ElementDrag
} from '../editor/CourseLessonWorkspace'
import type { CreatorClient } from '../rpc-client'

const uuid = newDraftRef

function retainCollapsed(
  refs: string[],
  manifest: CourseManifest,
  map?: Record<string, string>
): string[] {
  return [...new Set(refs.map((ref) => map?.[ref] ?? ref))].filter((ref) => {
    const element = locateElement(manifest, ref)?.element
    return element && 'lessons' in element
  })
}

function fieldPath(manifest: CourseManifest, id: string | null): string {
  for (const [m, mod] of manifest.modules.entries()) {
    if (mod.nodeId === id) return `/modules/${m}`
    if (mod.type === 'project') continue
    for (const [l, lesson] of mod.lessons.entries()) {
      if (lesson.nodeId === id) return `/modules/${m}/lessons/${l}`
      for (const [b, block] of lesson.blocks.entries()) {
        if (block.nodeId === id) return `/modules/${m}/lessons/${l}/blocks/${b}`
      }
      for (const [c, card] of (lesson.flashcards ?? []).entries()) {
        if (card.nodeId === id) return `/modules/${m}/lessons/${l}/flashcards/${c}`
      }
    }
  }
  return ''
}

function resolveAuthoringTarget(
  manifest: CourseManifest | null,
  selected: string | null
): AuthoringTarget {
  if (!manifest || !selected) return { kind: 'overview' }
  const loc = locateElement(manifest, selected)
  if (!loc) return { kind: 'overview' }
  const kind =
    loc.kind === 'module' && 'type' in loc.element && loc.element.type === 'project'
      ? 'project'
      : loc.kind
  return { kind, ref: selected }
}

function findParentModuleId(manifest: CourseManifest, ref: string): string | null {
  const loc = locateElement(manifest, ref)
  if (!loc || loc.kind === 'module') return null
  if (loc.kind === 'lesson') return loc.parentId
  if (loc.parentId) {
    const lessonLoc = locateElement(manifest, loc.parentId)
    return lessonLoc?.parentId ?? null
  }
  return null
}

export interface CourseEditorHandle {
  courseId: string
  unsaved: boolean
  neverSaved: boolean
  flush: () => Promise<void>
  discard: () => Promise<void>
  selectElement: (ref: string | null) => { ok: boolean; error?: string }
  setMode: (mode: 'manual' | 'ai') => void
}

export function CourseEditorView({
  courseId,
  initialSelected,
  initialMode,
  projectPath,
  appearance,
  client,
  topbarCenter,
  topbarRight,
  onOpenChat,
  onAskAbout,
  onOpenExternal,
  onDirtyChange,
  onHandleChange
}: {
  courseId: string
  initialSelected?: string | null
  initialMode?: 'manual' | 'ai'
  projectPath: string
  appearance: 'dark' | 'light'
  client: CreatorClient
  topbarCenter?: HTMLElement | null
  topbarRight?: HTMLElement | null
  onOpenChat: () => void
  onAskAbout: (quote: ChatQuote) => void
  onOpenExternal?: (url: string) => Promise<void>
  onDirtyChange: (state: { unsaved: boolean; neverSaved: boolean }) => void
  onHandleChange: (handle: CourseEditorHandle | null) => void
}): JSX.Element {
  const storageKey = `piframe-creator:${projectPath}:${courseId}`
  const readSavedUi = (): { mode?: string; selected?: string | null; collapsed?: unknown } => {
    try {
      return JSON.parse(localStorage.getItem(`${storageKey}:editor`) ?? '{}') ?? {}
    } catch {
      return {}
    }
  }

  const [data, setData] = useState<AuthoringCourse | null>(null)
  const [manifest, setManifest] = useState<CourseManifest | null>(null)
  const [selected, setSelected] = useState<string | null>(() =>
    initialSelected !== undefined ? initialSelected : (readSavedUi().selected ?? null)
  )
  const [collapsed, setCollapsed] = useState<string[]>(() => {
    const saved = readSavedUi().collapsed
    return Array.isArray(saved) ? saved.filter((ref): ref is string => typeof ref === 'string') : []
  })
  const [mode, setMode] = useState<'manual' | 'ai'>(() =>
    initialMode ?? (readSavedUi().mode === 'ai' ? 'ai' : 'manual')
  )
  const [aiEditing, setAiEditing] = useState(false)
  const [status, setStatus] = useState('')
  const [errors, setErrors] = useState<string[]>([])
  const [validationDismissed, setValidationDismissed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [remoteDirty, setRemoteDirty] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [sidebarTab, setSidebarTab] = useState<'outline' | 'elements'>('outline')
  const [sidebarChange, setSidebarChange] = useState<'tab' | 'mode'>()
  const [activeElement, setActiveElement] = useState<string | null>(null)
  const [drag, setDrag] = useState<ElementDrag | null>(null)
  const [pendingDeletion, setPendingDeletion] = useState<SavePreview | null>(null)
  const [confirmReloadOpen, setConfirmReloadOpen] = useState(false)
  const [askOffer, setAskOffer] = useState<{ text: string; x: number; y: number } | null>(null)

  const motion = useAuthoringMotion(manifest, selected, mode)
  const manualOutline = mode === 'manual'
  const showElements = manualOutline && sidebarTab === 'elements'
  const editingLocked = busy || aiEditing || conflict

  const currentRef = useRef<CourseManifest | null>(null)
  const persistedRef = useRef<CourseManifest | null>(null)
  const versionRef = useRef({ revision: 0, draft: 0 })
  const queueRef = useRef<Promise<void>>(Promise.resolve())
  const writingRef = useRef(false)
  const savingRef = useRef(false)
  const conflictedRef = useRef(false)
  const mountedRef = useRef(true)
  const deferredRemoteRef = useRef<{ data: AuthoringCourse; map?: Record<string, string> } | null>(
    null
  )
  const receiveRemoteRef = useRef<
    (next: AuthoringCourse, nodeRefMap?: Record<string, string>) => void
  >(() => {})

  useEffect(() => {
    try {
      localStorage.setItem(
        `${storageKey}:editor`,
        JSON.stringify({ mode, selected, collapsed })
      )
    } catch {
      // Optional.
    }
  }, [storageKey, mode, selected, collapsed])

  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const modeRef = useRef(mode)
  modeRef.current = mode

  const switchMode = useCallback(
    (next: 'manual' | 'ai'): void => {
      if (next === modeRef.current) return
      modeRef.current = next
      setSidebarChange('mode')
      setMode(next)
      if (next === 'ai') {
        onOpenChat()
      }
    },
    [onOpenChat]
  )

  const selectElement = useCallback(
    (ref: string | null): { ok: boolean; error?: string } => {
      if (ref === null) {
        setActiveElement(null)
        setSelected(null)
        return { ok: true }
      }
      const currentManifest = currentRef.current
      if (!currentManifest) {
        return { ok: false, error: `Course '${courseId}' is still loading.` }
      }
      const found = locateElement(currentManifest, ref)
      if (!found) {
        return { ok: false, error: `Element '${ref}' was not found in course '${courseId}'.` }
      }
      const parentModId = findParentModuleId(currentManifest, ref)
      if (parentModId) {
        setCollapsed((prev) =>
          prev.includes(parentModId) ? prev.filter((id) => id !== parentModId) : prev
        )
      }
      if (found.kind === 'block' || found.kind === 'flashcard') {
        setActiveElement(ref)
        setSelected(found.parentId)
      } else {
        setActiveElement(null)
        setSelected(ref)
      }
      return { ok: true }
    },
    [courseId]
  )

  const switchTab = (next: 'outline' | 'elements'): void => {
    if (next === sidebarTab) return
    setSidebarChange('tab')
    setSidebarTab(next)
  }

  useEffect(() => {
    setDrag(null)
  }, [manifest, selected, mode, editingLocked])

  useEffect(() => {
    if (!manifest || !selected) return
    const found = locateElement(manifest, selected)
    if (found?.kind === 'block' || found?.kind === 'flashcard') {
      setActiveElement(selected)
      setSelected(found.parentId)
    }
  }, [manifest, selected])

  const load = useCallback(async (): Promise<void> => {
    const result = await client.openEditSession(courseId)
    if (!mountedRef.current) return
    currentRef.current = result.draft.manifest
    persistedRef.current = result.draft.manifest
    versionRef.current = { revision: result.document.revision, draft: result.draft.draftVersion }
    conflictedRef.current = result.draft.baseRevision !== result.document.revision
    setConflict(conflictedRef.current)
    setRemoteDirty(result.draft.dirty)
    setData(result)
    setManifest(result.draft.manifest)
    const prevSelected = selectedRef.current
    const mapped = prevSelected ? (result.document.nodeRefMap?.[prevSelected] ?? prevSelected) : null
    const found = mapped ? locateElement(result.draft.manifest, mapped) : null
    const nextSelected = found
      ? found.kind === 'block' || found.kind === 'flashcard'
        ? found.parentId
        : mapped
      : null
    if (found && (found.kind === 'block' || found.kind === 'flashcard')) {
      setActiveElement(mapped)
    }
    setSelected(nextSelected)
    setCollapsed((val) => {
      const retained = retainCollapsed(val, result.draft.manifest, result.document.nodeRefMap)
      const parentModId = mapped && found ? findParentModuleId(result.draft.manifest, mapped) : null
      return parentModId ? retained.filter((id) => id !== parentModId) : retained
    })
    setStatus(
      conflictedRef.current
        ? 'These unsaved edits are based on an older version of the course. Reload the latest to keep editing.'
        : ''
    )
  }, [client, courseId])

  useEffect(() => {
    mountedRef.current = true
    void load().catch((err: Error) => {
      if (mountedRef.current) setStatus(err.message)
    })
    return () => {
      mountedRef.current = false
    }
  }, [load])

  const flush = useCallback((): Promise<void> => {
    const run = async (): Promise<void> => {
      if (conflictedRef.current) {
        throw new Error('These edits conflict with another update. Reload the latest to keep editing.')
      }
      while (currentRef.current && currentRef.current !== persistedRef.current) {
        const snapshot = currentRef.current
        writingRef.current = true
        let result
        try {
          result = await client.saveDraft(
            courseId,
            snapshot,
            versionRef.current.revision,
            versionRef.current.draft
          )
        } finally {
          writingRef.current = false
        }
        if ('status' in result) {
          conflictedRef.current = true
          if (mountedRef.current) setConflict(true)
          throw new Error('The draft changed concurrently. Reload the latest to keep editing.')
        }
        versionRef.current.draft = result.draftVersion
        persistedRef.current = snapshot
        if (mountedRef.current) setRemoteDirty(result.dirty)
        if (deferredRemoteRef.current) {
          const pending = deferredRemoteRef.current
          deferredRemoteRef.current = null
          receiveRemoteRef.current(pending.data, pending.map)
        }
      }
    }
    queueRef.current = queueRef.current
      .catch(() => {})
      .then(run)
      .catch((error: Error) => {
        if (mountedRef.current) setStatus(error.message)
        throw error
      })
    return queueRef.current
  }, [client, courseId])

  // Subscribe to Pi AI edits and AI busy indicator
  useEffect(() => {
    receiveRemoteRef.current = (next, nodeRefMap) => {
      if (!mountedRef.current) return
      if (writingRef.current) {
        deferredRemoteRef.current = { data: next, map: nodeRefMap }
        return
      }
      const old = currentRef.current
      if (old) motion.prepare(old, next.draft.manifest, true)
      currentRef.current = persistedRef.current = next.draft.manifest
      versionRef.current = { revision: next.document.revision, draft: next.draft.draftVersion }
      conflictedRef.current = false
      setConflict(false)
      setData(next)
      setManifest(next.draft.manifest)
      setErrors([])
      setRemoteDirty(next.draft.dirty)
      setCollapsed((val) => retainCollapsed(val, next.draft.manifest, nodeRefMap))
      setActiveElement((val) => {
        const ref = val ? (nodeRefMap?.[val] ?? val) : null
        return ref && locateElement(next.draft.manifest, ref) ? ref : null
      })
      setSelected((val) => {
        if (!val) return null
        const mapped = nodeRefMap?.[val] ?? val
        if (locateElement(next.draft.manifest, mapped)) return mapped
        let parent = old && locateElement(old, val)?.parentId
        while (parent) {
          if (locateElement(next.draft.manifest, parent)) return parent
          parent = old && locateElement(old, parent)?.parentId
        }
        return null
      })
      setStatus('')
    }

    const offDraft = client.onDraftChanged((id, next, map) => {
      if (id === courseId) receiveRemoteRef.current(next, map)
    })
    const offRun = client.onRunStateChanged((id, isEditing) => {
      if (id === courseId && mountedRef.current) setAiEditing(isEditing)
    })
    return () => {
      offDraft()
      offRun()
    }
  }, [client, courseId, motion])

  // Debounced push of manual edits to main's EditSession so Pi always sees latest state
  useEffect(() => {
    if (!manifest || currentRef.current === persistedRef.current) return
    const timer = setTimeout(() => {
      void flush().catch(() => {})
    }, 150)
    return () => clearTimeout(timer)
  }, [manifest, flush])

  // Report live active view (including selected element ref) to backend for Pi awareness
  useEffect(() => {
    const target = resolveAuthoringTarget(manifest, selected)
    void client
      .setActiveView({
        kind: 'editor',
        courseId,
        mode,
        target,
        draftVersion: versionRef.current.draft
      })
      .catch(() => {})
  }, [client, courseId, mode, selected, manifest])

  // AI mode: preview selection "Ask about this" floating pill
  useEffect(() => {
    if (mode !== 'ai') {
      setAskOffer(null)
      return
    }
    const handleSelection = (): void => {
      const previewEl = motion.previewRef.current
      const sel = window.getSelection()
      if (!previewEl || !sel || sel.isCollapsed || sel.rangeCount === 0) {
        setAskOffer(null)
        return
      }
      const range = sel.getRangeAt(0)
      if (!previewEl.contains(range.commonAncestorContainer)) {
        setAskOffer(null)
        return
      }
      const anchorEl =
        range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
          ? (range.commonAncestorContainer as HTMLElement)
          : range.commonAncestorContainer.parentElement
      if (anchorEl?.closest('[data-ask="none"]')) {
        setAskOffer(null)
        return
      }
      const text = sel.toString().trim()
      if (text.length < 2) {
        setAskOffer(null)
        return
      }
      const rect = range.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) {
        setAskOffer(null)
        return
      }
      setAskOffer({
        text: text.slice(0, 2000),
        x: Math.max(80, Math.min(window.innerWidth - 80, rect.left + rect.width / 2)),
        y: Math.max(56, rect.top - 8)
      })
    }
    document.addEventListener('selectionchange', handleSelection)
    return () => document.removeEventListener('selectionchange', handleSelection)
  }, [mode, motion.previewRef])

  const mutate = (fn: (m: CourseManifest) => CourseManifest): void => {
    if (!currentRef.current || editingLocked || conflictedRef.current) return
    const next = fn(currentRef.current)
    currentRef.current = next
    setManifest(next)
    setErrors([])
  }

  const executeSave = useCallback(
    async (confirmDeletion = false): Promise<void> => {
      if (editingLocked || savingRef.current || !currentRef.current) return
      savingRef.current = true
      setBusy(true)
      try {
        await flush()
        const result = await client.saveCourse(
          courseId,
          versionRef.current.revision,
          versionRef.current.draft,
          confirmDeletion
        )
        if (result.status === 'confirmation-required') {
          setPendingDeletion(result.preview)
          return
        }
        if (result.status === 'invalid') {
          setErrors(result.errors)
          setValidationDismissed(false)
          setStatus('')
          return
        }
        if (result.status !== 'ok') {
          setStatus('The course changed concurrently. Reload the latest before saving.')
          conflictedRef.current = true
          setConflict(true)
          return
        }
        const savedRefs = result.nodeRefMap
        setCollapsed((val) => [...new Set(val.map((ref) => savedRefs?.[ref] ?? ref))])
        setSelected((val) => (val ? (savedRefs?.[val] ?? val) : null))
        setActiveElement((val) => (val ? (savedRefs?.[val] ?? val) : null))
        await load()
        setErrors([])
      } catch (err) {
        setStatus((err as Error).message)
      } finally {
        savingRef.current = false
        setBusy(false)
      }
    },
    [client, courseId, editingLocked, flush, load]
  )

  const saveHandlerRef = useRef(executeSave)
  saveHandlerRef.current = executeSave

  useEffect(() => {
    const onSave = (): void => {
      void saveHandlerRef.current(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === 's'
      ) {
        event.preventDefault()
        onSave()
      }
    }
    document.addEventListener('authoring:save', onSave)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('authoring:save', onSave)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  const unsaved = (manifest !== null && manifest !== persistedRef.current) || remoteDirty
  const neverSaved = data !== null && !data.document.manifest

  useEffect(() => {
    onDirtyChange({ unsaved, neverSaved })
  }, [onDirtyChange, unsaved, neverSaved])

  useEffect(() => {
    onHandleChange({
      courseId,
      unsaved,
      neverSaved,
      flush,
      discard: async () => {
        await client.discardDraft(courseId)
      },
      selectElement,
      setMode: switchMode
    })
    return () => onHandleChange(null)
  }, [onHandleChange, courseId, unsaved, neverSaved, flush, client, selectElement, switchMode])

  const addModule = (project = false): void => {
    const nodeId = uuid()
    const mod: Module = project
      ? {
          nodeId,
          type: 'project',
          slug: availableBlockSlug(
            'project',
            currentRef.current?.modules.map((m) => m.slug) ?? []
          ),
          title: 'New project',
          project: { nodeId: uuid(), definition: '', requirements: [], deliverables: [] }
        }
      : {
          nodeId,
          slug: availableBlockSlug(
            'module',
            currentRef.current?.modules.map((m) => m.slug) ?? []
          ),
          title: 'New module',
          lessons: []
        }
    mutate((m) => ({ ...currentFormat(m), modules: [...m.modules, mod] }))
    setSelected(nodeId)
  }

  const addLesson = (moduleId: string): void => {
    const nodeId = uuid()
    const existingSlugs = (
      currentRef.current?.modules.find((m) => m.nodeId === moduleId && m.type !== 'project')
        ?.lessons ?? []
    ).map((l) => l.slug)
    const lesson: Lesson = {
      nodeId,
      slug: availableBlockSlug('lesson', existingSlugs),
      title: 'New lesson',
      blocks: []
    }
    mutate((m) => {
      const copy = structuredClone(m)
      const mod = copy.modules.find((item) => item.nodeId === moduleId)
      if (mod && mod.type !== 'project') mod.lessons.push(lesson)
      return copy
    })
    setSelected(nodeId)
  }

  const addCard = (lessonId: string): void => {
    const nodeId = uuid()
    mutate((m) => {
      const copy = structuredClone(m)
      const found = locateElement(copy, lessonId)
      if (found && 'blocks' in found.element) {
        const cards = (found.element.flashcards ??= [])
        cards.push({
          nodeId,
          id: availableBlockSlug(
            'card',
            cards.map((c) => c.id)
          ),
          question: '',
          answer: ''
        })
      }
      return currentFormat(copy)
    })
    setActiveElement(nodeId)
  }

  const quickAddBlock = (type: Block['type']): void => {
    if (!currentRef.current || !selected) return
    const loc = locateElement(currentRef.current, selected)
    if (!loc || loc.kind !== 'lesson' || !('blocks' in loc.element)) return
    const res = insertLessonBlock(
      currentRef.current,
      selected,
      type,
      loc.element.blocks.length,
      uuid
    )
    mutate(() => res.manifest)
    if (res.id) setActiveElement(res.id)
  }

  const toggleCollapsed = (id: string): void =>
    setCollapsed((val) => (val.includes(id) ? val.filter((ref) => ref !== id) : [...val, id]))

  const saveLabel = aiEditing
    ? 'AI editing…'
    : unsaved
      ? 'Unsaved changes'
      : neverSaved
        ? 'Not saved yet'
        : 'All changes saved'
  const showValidation = errors.length > 0 && !validationDismissed
  const location = manifest && selected ? locateElement(manifest, selected) : undefined

  const previewEditing: PreviewEditing = {
    appearance,
    client,
    editable: mode === 'manual',
    locked: editingLocked,
    onEdit: () => switchMode('manual'),
    onChange: (ref, fields) => mutate((m) => editElement(m, ref, fields)),
    onOpenExternal
  }

  if (!manifest) {
    return (
      <div className="body">
        <div className="content scroll">
          <div className="detail">
            {status ? (
              <Banner tone="err">{status}</Banner>
            ) : (
              <LoadingState label="Opening course editor…" />
            )}
          </div>
        </div>
      </div>
    )
  }

  const modeSwitch = (
    <SegmentedControl
      ariaLabel="Course editing mode"
      variant="glass"
      value={mode}
      onChange={(next) => switchMode(next)}
      options={[
        { value: 'manual', label: 'Manual', icon: 'edit' },
        { value: 'ai', label: 'AI', icon: 'sparkles' }
      ]}
    />
  )

  const savePill = (
    <PillBar className="author-save-pill">
      {conflict && (
        <Button
          variant="ghost"
          disabled={busy || aiEditing}
          onClick={() => setConfirmReloadOpen(true)}
        >
          Reload latest
        </Button>
      )}
      <span
        className={`author-save-state${aiEditing || unsaved ? ' unsaved' : ''}`}
        role="status"
      >
        {saveLabel}
      </span>
      <Button
        variant="ghost"
        icon="save"
        title="Save (⌘S)"
        disabled={editingLocked || (!unsaved && !neverSaved)}
        onClick={() => void executeSave(false)}
      >
        {busy ? 'Saving…' : 'Save'}
      </Button>
    </PillBar>
  )

  return (
    <div className={`course-editor${mode === 'ai' ? ' ai-mode' : ''}`}>
      {topbarCenter ? createPortal(modeSwitch, topbarCenter) : null}
      {topbarRight ? createPortal(savePill, topbarRight) : null}

      {(!topbarCenter || !topbarRight) && (
        <header className="author-header">
          <div className="author-mode-slot">{!topbarCenter ? modeSwitch : null}</div>
          <div className="actions author-header-actions">{!topbarRight ? savePill : null}</div>
        </header>
      )}

      {(showValidation || status) && (
        <div className="author-notice">
          {showValidation && (
            <Banner
              tone="err"
              onDismiss={() => setValidationDismissed(true)}
            >
              <div>
                <strong>Course validation</strong>
                {errors.map((err) => (
                  <div key={err}>{err}</div>
                ))}
              </div>
            </Banner>
          )}
          {status && (
            <Banner tone="info" onDismiss={() => setStatus('')}>
              {status}
            </Banner>
          )}
        </div>
      )}

      <EditorClientProvider value={client}>
        <EditorAppearanceProvider value={appearance}>
          <EditorAttachments value={data?.document.attachments ?? []}>
            <CourseEditorLayout mode={mode} storageScope={projectPath}>
              <aside
                id="author-outline"
                className="author-outline"
                data-view={mode}
                data-tab={sidebarTab}
                data-change={sidebarChange}
              >
                {manualOutline && (
                  <div className="author-sidebar-tabs">
                    <Tabs
                      value={sidebarTab}
                      ariaLabel="Course sidebar"
                      items={[
                        { id: 'outline', label: 'Outline' },
                        { id: 'elements', label: 'Elements' }
                      ]}
                      onChange={switchTab}
                    />
                  </div>
                )}
                <div className="author-sidebar-content">
                  <div
                    id="author-panel-outline"
                    ref={motion.outlineRef}
                    className="author-tab-panel"
                    hidden={showElements}
                    inert={showElements}
                  >
                    <CourseEditorOutline
                      manifest={manifest}
                      selected={selected}
                      collapsed={collapsed}
                      manual={manualOutline}
                      locked={editingLocked}
                      onSelect={setSelected}
                      onToggle={toggleCollapsed}
                      onAddLesson={addLesson}
                      onAddModule={addModule}
                    />
                  </div>
                  <div
                    id="author-panel-elements"
                    className="author-tab-panel"
                    hidden={!showElements}
                    inert={!showElements}
                  >
                    <ElementsPalette
                      enabled={!editingLocked && location?.kind === 'lesson'}
                      onDrag={setDrag}
                      onQuickAdd={quickAddBlock}
                    />
                  </div>
                </div>
              </aside>

              <section
                hidden={mode === 'ai'}
                inert={mode === 'ai'}
                className="author-form pf-sheet-controls scroll"
              >
                <fieldset disabled={editingLocked} inert={editingLocked}>
                  {location && selected && (
                    <div className="author-element-actions actions">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={location.index === 0}
                        onClick={() => mutate((m) => reorderElement(m, selected, -1))}
                      >
                        ↑ Move up
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={location.index === location.siblings.length - 1}
                        onClick={() => mutate((m) => reorderElement(m, selected, 1))}
                      >
                        ↓ Move down
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          const res = copyElement(currentRef.current!, selected, uuid)
                          mutate(() => res.manifest)
                          setSelected(res.id)
                        }}
                      >
                        Duplicate
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          mutate((m) => deleteElement(m, selected))
                          setSelected(null)
                        }}
                      >
                        Delete
                      </Button>
                    </div>
                  )}

                  {location?.kind === 'lesson' && selected ? (
                    <CourseLessonWorkspace
                      key={selected}
                      lesson={location.element as Lesson}
                      manifest={manifest}
                      courseId={courseId}
                      path={fieldPath(manifest, selected)}
                      errors={errors}
                      locked={editingLocked || mode !== 'manual'}
                      drag={drag}
                      onDrag={setDrag}
                      mutate={mutate}
                      activeElement={activeElement}
                      onActiveElement={setActiveElement}
                      onAddCard={() => addCard(selected)}
                    />
                  ) : (
                    <EditorValidation value={{ path: fieldPath(manifest, selected), errors }}>
                      {location && selected ? (
                        <ElementFields
                          key={selected}
                          element={location.element}
                          courseId={courseId}
                          set={(fields) => mutate((m) => editElement(m, selected, fields))}
                        />
                      ) : (
                        <CourseFields
                          manifest={manifest}
                          courseId={courseId}
                          set={(fields) => mutate((m) => ({ ...m, ...fields }))}
                        />
                      )}
                    </EditorValidation>
                  )}
                </fieldset>
              </section>

              <section
                id="author-preview"
                ref={motion.previewRef}
                className="author-preview scroll"
                data-ask={mode === 'ai' ? 'preview' : undefined}
              >
                <div className="content-inner">
                  <div className="author-preview-label" data-ask="none">
                    <span>Preview</span>
                    {mode === 'ai' && (
                      <span className="meta">
                        Use Pi chat on the right to edit · Select preview text to quote
                      </span>
                    )}
                  </div>
                  <div
                    className="author-preview-part"
                    data-authoring-preview-key={selected ?? 'overview'}
                  >
                    {!location ? (
                      <CourseOverviewPreview
                        courseId={courseId}
                        manifest={manifest}
                        client={client}
                        onOpenExternal={onOpenExternal}
                      />
                    ) : 'blocks' in location.element ? (
                      <LessonPreview
                        key={selected}
                        lesson={location.element}
                        manifest={manifest}
                        courseId={courseId}
                        {...previewEditing}
                      />
                    ) : 'project' in location.element ? (
                      <>
                        <h1>{location.element.title}</h1>
                        <ProjectPreview project={location.element.project} />
                      </>
                    ) : 'lessons' in location.element ? (
                      <>
                        <h1>{location.element.title}</h1>
                        {location.element.lessons.map((lesson) => (
                          <p key={lesson.nodeId}>{lesson.title}</p>
                        ))}
                      </>
                    ) : 'answer' in location.element ? (
                      <FlashcardPreview
                        key={selected}
                        card={location.element as Flashcard}
                        courseId={courseId}
                        client={client}
                      />
                    ) : (
                      <BlockPreview
                        key={selected}
                        block={location.element as Block}
                        courseId={courseId}
                        {...previewEditing}
                      />
                    )}
                  </div>
                </div>
              </section>
            </CourseEditorLayout>
          </EditorAttachments>
        </EditorAppearanceProvider>
      </EditorClientProvider>

      {mode === 'ai' && askOffer && (
        <AskAboutPill
          x={askOffer.x}
          y={askOffer.y}
          onAsk={() => {
            const target = resolveAuthoringTarget(manifest, selected)
            onAskAbout({
              text: askOffer.text,
              source: 'extension',
              meta: {
                label: `Course Creator · ${manifest.title}`,
                context: `courseId=${courseId}, target=${target.kind}${target.kind !== 'overview' ? ` (${target.ref})` : ''}`
              }
            })
            setAskOffer(null)
            window.getSelection()?.removeAllRanges()
          }}
        />
      )}

      {pendingDeletion && (
        <ConfirmDialog
          request={{
            title: `Save and delete ${pendingDeletion.deleted.length} course element${pendingDeletion.deleted.length === 1 ? '' : 's'}?`,
            detail:
              `${pendingDeletion.deleted
                .slice(0, 10)
                .map((n) => `• ${n.label}`)
                .join('\n')}` +
              (pendingDeletion.deleted.length > 10 ? '\n…' : '') +
              `\n\nAny saved learner progress (${pendingDeletion.affectedProgressItems} items) and ${pendingDeletion.workspaces} exercise/project workspace(s) for these elements will be removed.`,
            confirmLabel: 'Save & delete',
            cancelLabel: 'Cancel',
            danger: true
          }}
          onResult={(confirmed) => {
            setPendingDeletion(null)
            if (confirmed) void executeSave(true)
          }}
        />
      )}

      {confirmReloadOpen && (
        <ConfirmDialog
          request={{
            title: 'Reload the latest version?',
            detail: 'Conflicting unsaved edits in this editor will be discarded.',
            confirmLabel: 'Reload',
            cancelLabel: 'Cancel',
            danger: true
          }}
          onResult={(confirmed) => {
            setConfirmReloadOpen(false)
            if (confirmed) {
              conflictedRef.current = false
              setConflict(false)
              setStatus('')
              void load().catch((err: Error) => setStatus(err.message))
            }
          }}
        />
      )}
    </div>
  )
}
