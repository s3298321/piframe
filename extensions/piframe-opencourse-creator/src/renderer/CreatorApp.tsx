import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { subscribeWorkspaceNavigation, type HostNavigationResult } from '@piframe/navigation'
import { ConfirmDialog, PillBar } from '@piframe/ui/react'
import type {
  CourseCreatorNavigatePayload,
  ThemeState,
  WorkspaceExtensionContext
} from '../shared/types'
import { sameScreen, type CreatorScreen } from './routes'
import { createCreatorClient } from './rpc-client'
import { CourseEditorView, type CourseEditorHandle } from './views/CourseEditorView'
import { CreatorLibraryView } from './views/CreatorLibraryView'
import { CreatorOverviewView } from './views/CreatorOverviewView'

export function CreatorApp({ ctx }: { ctx: WorkspaceExtensionContext }): JSX.Element {
  const client = useMemo(() => createCreatorClient(ctx.rpc), [ctx.rpc])
  const [screen, setScreen] = useState<CreatorScreen>({ name: 'library' })
  const [theme, setTheme] = useState<ThemeState>(ctx.theme)
  const [editorDirty, setEditorDirty] = useState<{ unsaved: boolean; neverSaved: boolean }>({
    unsaved: false,
    neverSaved: false
  })
  const [pendingNav, setPendingNav] = useState<CreatorScreen | null>(null)
  const [topbarCenter, setTopbarCenter] = useState<HTMLDivElement | null>(null)
  const [topbarRight, setTopbarRight] = useState<HTMLDivElement | null>(null)
  const editorHandleRef = useRef<CourseEditorHandle | null>(null)
  const screenRef = useRef<CreatorScreen>(screen)
  screenRef.current = screen
  const editorDirtyRef = useRef(editorDirty)
  editorDirtyRef.current = editorDirty

  useEffect(() => {
    return ctx.onThemeChange?.((next) => setTheme(next))
  }, [ctx])

  // Report library / overview active view to backend (editor reports its own fine-grained target)
  useEffect(() => {
    if (screen.name === 'library') {
      void client.setActiveView({ kind: 'library' }).catch(() => {})
    } else if (screen.name === 'overview') {
      void client.setActiveView({ kind: 'overview', courseId: screen.courseId }).catch(() => {})
    }
  }, [client, screen])

  // When Pi creates a new course via course_creator_create_course, open it in the editor
  // if we're currently on the library screen.
  useEffect(() => {
    return client.onOpenCourse((courseId) => {
      setScreen((cur) => (cur.name === 'library' ? { name: 'editor', courseId } : cur))
    })
  }, [client])

  const commitNavigate = useCallback((next: CreatorScreen): void => {
    setScreen((prev) => (sameScreen(prev, next) ? prev : next))
  }, [])

  useEffect(() => {
    return subscribeWorkspaceNavigation(ctx.navigation, () => ({
      navigate: (rawPayload: unknown): HostNavigationResult => {
        const payload = (rawPayload ?? {}) as Partial<CourseCreatorNavigatePayload>
        const view = payload.view
        if (view !== 'library' && view !== 'overview' && view !== 'editor') {
          return { ok: false, error: `Invalid view '${String(view)}'.` }
        }
        if (payload.mode !== undefined && payload.mode !== 'manual' && payload.mode !== 'ai') {
          return { ok: false, error: `Invalid mode '${String(payload.mode)}'.` }
        }

        const current = screenRef.current
        const dirty =
          current.name === 'editor' &&
          (editorDirtyRef.current.unsaved ||
            editorDirtyRef.current.neverSaved ||
            Boolean(editorHandleRef.current?.unsaved) ||
            Boolean(editorHandleRef.current?.neverSaved))
        const unsavedError =
          'The currently open course has unsaved changes. Save it with course_creator_save_course or ask the user before navigating away.'

        if (view === 'library') {
          if (dirty) {
            return { ok: false, error: unsavedError }
          }
          if (current.name === 'editor') {
            void editorHandleRef.current?.discard().catch(() => {})
          }
          commitNavigate({ name: 'library' })
          return { ok: true, state: { view: 'library' } }
        }

        const courseId = typeof payload.course_id === 'string' ? payload.course_id.trim() : ''
        if (!courseId) {
          return { ok: false, error: `Missing course_id for view '${view}'.` }
        }

        if (view === 'overview') {
          if (dirty) {
            return { ok: false, error: unsavedError }
          }
          if (current.name === 'editor') {
            void editorHandleRef.current?.discard().catch(() => {})
          }
          commitNavigate({ name: 'overview', courseId })
          return { ok: true, state: { view: 'overview', course_id: courseId } }
        }

        const leavingOpenCourse = current.name === 'editor' && current.courseId !== courseId
        if (leavingOpenCourse && dirty) {
          return { ok: false, error: unsavedError }
        }

        if (current.name === 'editor' && current.courseId === courseId) {
          const handle = editorHandleRef.current
          if (!handle) {
            return { ok: false, error: `Course editor for '${courseId}' is not ready.` }
          }
          if (payload.ref !== undefined) {
            const sel = handle.selectElement(payload.ref)
            if (!sel.ok) {
              return {
                ok: false,
                error:
                  sel.error ??
                  `Element '${String(payload.ref)}' was not found in course '${courseId}'.`
              }
            }
          }
          if (payload.mode !== undefined) {
            handle.setMode(payload.mode)
          }
          return {
            ok: true,
            state: {
              view: 'editor',
              course_id: courseId,
              ...(payload.ref !== undefined ? { ref: payload.ref } : {}),
              ...(payload.mode !== undefined ? { mode: payload.mode } : {})
            }
          }
        }

        if (current.name === 'editor' && current.courseId !== courseId) {
          void editorHandleRef.current?.discard().catch(() => {})
        }
        commitNavigate({
          name: 'editor',
          courseId,
          ...(payload.ref !== undefined ? { initialSelected: payload.ref } : {}),
          ...(payload.mode !== undefined ? { initialMode: payload.mode } : {}),
          from: current.name === 'library' ? 'library' : 'overview'
        })
        return {
          ok: true,
          state: {
            view: 'editor',
            course_id: courseId,
            ...(payload.ref !== undefined ? { ref: payload.ref } : {}),
            ...(payload.mode !== undefined ? { mode: payload.mode } : {})
          }
        }
      }
    }))
  }, [ctx.navigation, commitNavigate])

  const navigate = useCallback(
    (next: CreatorScreen): void => {
      if (
        screen.name === 'editor' &&
        (next.name !== 'editor' || next.courseId !== screen.courseId) &&
        (editorDirty.unsaved || editorDirty.neverSaved)
      ) {
        setPendingNav(next)
        return
      }
      if (screen.name === 'editor' && next.name !== 'editor') {
        void editorHandleRef.current?.discard().catch(() => {})
      }
      commitNavigate(next)
    },
    [screen, editorDirty, commitNavigate]
  )

  const handleConfirmLeave = async (): Promise<void> => {
    const target = pendingNav
    setPendingNav(null)
    if (!target) return
    try {
      await editorHandleRef.current?.discard()
    } catch {
      // Best-effort cleanup.
    }
    setEditorDirty({ unsaved: false, neverSaved: false })
    commitNavigate(target)
  }

  const backAction = (): { label: string; target: CreatorScreen } | null => {
    switch (screen.name) {
      case 'overview':
        return { label: 'All courses', target: { name: 'library' } }
      case 'editor':
        return editorDirty.neverSaved || screen.from === 'library'
          ? { label: 'All courses', target: { name: 'library' } }
          : { label: 'Course overview', target: { name: 'overview', courseId: screen.courseId } }
      default:
        return null
    }
  }

  const back = backAction()

  return (
    <div
      className="occ-root"
      data-pf-transparent-pane=""
      data-appearance={theme.effectiveAppearance}
    >
      <header className={`occ-topbar${back || screen.name === 'editor' ? '' : ' is-empty'}`}>
        <div className="occ-topbar-left">
          {back && (
            <PillBar className="crumbs">
              <a
                role="button"
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    navigate(back.target)
                  }
                }}
                onClick={() => navigate(back.target)}
              >
                ← {back.label}
              </a>
            </PillBar>
          )}
        </div>
        <div ref={setTopbarCenter} className="occ-topbar-center" />
        <div ref={setTopbarRight} className="occ-topbar-right" />
      </header>

      <div className="occ-workspace-stage">
        {screen.name === 'library' && (
          <CreatorLibraryView client={client} navigate={navigate} />
        )}

        {screen.name === 'overview' && (
          <CreatorOverviewView
            courseId={screen.courseId}
            client={client}
            navigate={navigate}
          />
        )}

        {screen.name === 'editor' && (
          <CourseEditorView
            key={screen.courseId}
            courseId={screen.courseId}
            initialSelected={screen.initialSelected}
            initialMode={screen.initialMode}
            projectPath={ctx.projectPath}
            appearance={theme.effectiveAppearance}
            client={client}
            topbarCenter={topbarCenter}
            topbarRight={topbarRight}
            onOpenChat={ctx.chat.openChat}
            onAskAbout={ctx.chat.askAbout}
            onOpenExternal={ctx.onOpenExternal}
            onDirtyChange={setEditorDirty}
            onHandleChange={(h) => {
              editorHandleRef.current = h
            }}
          />
        )}
      </div>

      {pendingNav && (
        <ConfirmDialog
          request={{
            title: editorDirty.neverSaved ? 'Discard unsaved course?' : 'Discard unsaved changes?',
            detail: editorDirty.neverSaved
              ? 'This course has not been saved yet. Leaving now will discard its draft and any uploaded files.'
              : 'You have unsaved edits in this course. Leaving now will discard them and keep the last saved version.',
            confirmLabel: 'Discard',
            cancelLabel: 'Keep editing',
            danger: true
          }}
          onResult={(confirmed) => {
            if (confirmed) void handleConfirmLeave()
            else setPendingNav(null)
          }}
        />
      )}
    </div>
  )
}
