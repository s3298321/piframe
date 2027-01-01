import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { subscribeWorkspaceNavigation, type HostNavigationResult } from '@piframe/navigation'
import { clampReadingScale } from '@piframe/ui/core'
import { PillBar } from '@piframe/ui/react'
import type {
  ActiveOpenCourseView,
  NotebookStatus,
  OpenCourseNavigatePayload,
  OpenCourseNavigationTarget,
  PythonEnvSelection,
  ReviewCount,
  ReviewSession,
  ReviewTarget,
  ThemeState,
  WorkspaceExtensionContext
} from '../shared/types'
import { PythonEnvSwitcher } from './components/PythonEnvPicker'
import {
  isDocumentsScreen,
  loadNavState,
  sameScreen,
  saveNavState,
  type CoursesScreen,
  type DocumentsScreen
} from './nav-state'
import { targetBackScreen, type Screen } from './routes'
import { createOpenCourseClient } from './rpc-client'
import { CourseDetailView } from './views/CourseDetailView'
import { DocumentOverviewView } from './views/DocumentOverviewView'
import { DocumentReaderView } from './views/DocumentReaderView'
import { DocumentsView } from './views/DocumentsView'
import { LessonView } from './views/LessonView'
import { LibraryView } from './views/LibraryView'
import { NotebookView } from './views/NotebookView'
import { ProjectView } from './views/ProjectView'
import { ReviewView } from './views/ReviewView'

export function OpenCourseApp({ ctx }: { ctx: WorkspaceExtensionContext }): JSX.Element {
  const client = useMemo(() => createOpenCourseClient(ctx.rpc), [ctx.rpc])
  const initialNav = useMemo(() => loadNavState(ctx.projectPath), [ctx.projectPath])

  const [activeSection, setActiveSection] = useState<'courses' | 'documents'>(
    initialNav.activeSection
  )
  const [coursesScreen, setCoursesScreen] = useState<CoursesScreen>(initialNav.coursesScreen)
  const [documentsScreen, setDocumentsScreen] = useState<DocumentsScreen>(
    initialNav.documentsScreen
  )
  const [visitedDocuments, setVisitedDocuments] = useState<boolean>(
    () => initialNav.activeSection === 'documents' || initialNav.documentsScreen.name !== 'documents'
  )
  const [reviewState, setReviewState] = useState<{
    session: ReviewSession
    from: Screen
  } | null>(null)

  const [theme, setTheme] = useState<ThemeState>(ctx.theme)
  const [textScale, setTextScale] = useState<number>(clampReadingScale(ctx.textScale ?? 1))
  const [envSelection, setEnvSelection] = useState<PythonEnvSelection | null>(null)
  const [kernelStatus, setKernelStatus] = useState<NotebookStatus | null>(null)
  const [envPickerOpen, setEnvPickerOpen] = useState(false)
  const [activeExerciseBlockId, setActiveExerciseBlockId] = useState<string | null>(null)
  const [activeDocPage, setActiveDocPage] = useState<number>(1)
  const [coursesCount, setCoursesCount] = useState<number | undefined>(undefined)
  const [documentsCount, setDocumentsCount] = useState<number | undefined>(undefined)
  const pageJumpSeqRef = useRef(0)
  const [pageJumpState, setPageJumpState] = useState<{
    documentId: string
    request: { page: number; seq: number }
  } | null>(null)

  const navigate = useCallback((next: Screen): void => {
    if (next.name === 'review') {
      setEnvPickerOpen(false)
      setReviewState({ session: next.session, from: next.from })
      return
    }
    setReviewState(null)
    if (isDocumentsScreen(next)) {
      setEnvPickerOpen(false)
      setActiveSection('documents')
      setVisitedDocuments(true)
      if (next.name !== 'document') {
        setPageJumpState(null)
      }
      setDocumentsScreen((prev) => (sameScreen(prev, next) ? prev : next))
      return
    }
    setActiveSection('courses')
    setCoursesScreen((prev) => (sameScreen(prev, next) ? prev : next))
  }, [])

  const selectContentTab = useCallback(
    (tab: 'courses' | 'documents'): void => {
      navigate(tab === 'documents' ? { name: 'documents' } : { name: 'library' })
    },
    [navigate]
  )

  // Handle cold-start pending navigation and live opener events.
  useEffect(() => {
    let alive = true
    let receivedLive = false
    const applyTarget = (target: OpenCourseNavigationTarget | null | undefined): void => {
      if (!alive || !target) return
      if (target.kind === 'course' && target.courseId) {
        navigate({ name: 'course', courseId: target.courseId })
      } else if (target.kind === 'documentOverview' && target.documentId) {
        navigate({ name: 'documentOverview', documentId: target.documentId })
      }
    }
    void client
      .consumePendingNavigation()
      .then((target) => {
        if (!receivedLive) applyTarget(target)
      })
      .catch(() => undefined)
    const off = client.onNavigate((target) => {
      receivedLive = true
      applyTarget(target)
      void client.consumePendingNavigation().catch(() => undefined)
    })
    return () => {
      alive = false
      off()
    }
  }, [client, navigate])

  // Handle host workspace navigation commands (e.g. from Pi opencourse_navigate tool).
  useEffect(() => {
    const requireId = (raw: unknown): string | null =>
      typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null

    return subscribeWorkspaceNavigation(ctx.navigation, () => ({
      navigate: async (rawPayload: unknown): Promise<HostNavigationResult> => {
        if (!rawPayload || typeof rawPayload !== 'object') {
          return { ok: false, error: 'Missing navigation payload.' }
        }
        const payload = rawPayload as Partial<OpenCourseNavigatePayload>
        switch (payload.view) {
          case 'library':
            navigate({ name: 'library' })
            return { ok: true, state: { view: 'library' } }

          case 'course': {
            const courseId = requireId(payload.course_id)
            if (!courseId) return { ok: false, error: 'Missing required course_id.' }
            navigate({ name: 'course', courseId })
            return { ok: true, state: { view: 'course', course_id: courseId } }
          }

          case 'lesson': {
            const courseId = requireId(payload.course_id)
            const moduleId = requireId(payload.module_id)
            const lessonId = requireId(payload.lesson_id)
            if (!courseId || !moduleId || !lessonId) {
              return {
                ok: false,
                error: 'course_id, module_id, and lesson_id are required for view "lesson".'
              }
            }
            navigate({ name: 'lesson', courseId, moduleId, lessonId })
            return {
              ok: true,
              state: {
                view: 'lesson',
                course_id: courseId,
                module_id: moduleId,
                lesson_id: lessonId
              }
            }
          }

          case 'notebook': {
            const courseId = requireId(payload.course_id)
            if (!courseId) return { ok: false, error: 'Missing required course_id.' }
            navigate({ name: 'notebook', courseId })
            return { ok: true, state: { view: 'notebook', course_id: courseId } }
          }

          case 'project': {
            const courseId = requireId(payload.course_id)
            const moduleId = requireId(payload.module_id)
            if (!courseId || !moduleId) {
              return {
                ok: false,
                error: 'course_id and module_id are required for view "project".'
              }
            }
            navigate({ name: 'project', courseId, moduleId })
            return {
              ok: true,
              state: { view: 'project', course_id: courseId, module_id: moduleId }
            }
          }

          case 'documents':
            navigate({ name: 'documents' })
            return { ok: true, state: { view: 'documents' } }

          case 'document_overview': {
            const documentId = requireId(payload.document_id)
            if (!documentId) return { ok: false, error: 'Missing required document_id.' }
            navigate({ name: 'documentOverview', documentId })
            return { ok: true, state: { view: 'document_overview', document_id: documentId } }
          }

          case 'document': {
            const documentId = requireId(payload.document_id)
            if (!documentId) return { ok: false, error: 'Missing required document_id.' }
            if (payload.page !== undefined) {
              if (
                typeof payload.page !== 'number' ||
                !Number.isInteger(payload.page) ||
                payload.page < 1
              ) {
                return { ok: false, error: 'page must be a positive integer.' }
              }
              const seq = ++pageJumpSeqRef.current
              setPageJumpState({ documentId, request: { page: payload.page, seq } })
              navigate({ name: 'document', documentId, initialPage: payload.page })
              return {
                ok: true,
                state: { view: 'document', document_id: documentId, page: payload.page }
              }
            }
            setPageJumpState(null)
            navigate({ name: 'document', documentId })
            return { ok: true, state: { view: 'document', document_id: documentId } }
          }

          case 'review': {
            const targetKind = payload.target_kind
            if (targetKind !== 'course' && targetKind !== 'document') {
              return {
                ok: false,
                error: 'target_kind ("course" or "document") is required for view "review".'
              }
            }
            const targetId =
              targetKind === 'course'
                ? requireId(payload.course_id)
                : requireId(payload.document_id)
            if (!targetId) {
              return {
                ok: false,
                error:
                  targetKind === 'course'
                    ? 'Missing required course_id for course review.'
                    : 'Missing required document_id for document review.'
              }
            }
            const count: ReviewCount = payload.review_count ?? 10
            if (count !== 10 && count !== 15 && count !== 20) {
              return { ok: false, error: 'review_count must be 10, 15, or 20.' }
            }
            const target: ReviewTarget = { kind: targetKind, id: targetId }
            try {
              const session = await client.startReview(target, count)
              const cardsArray = (session as unknown as { cards?: unknown[] })?.cards
              const cardCount =
                typeof session?.total === 'number'
                  ? session.total
                  : Array.isArray(cardsArray)
                    ? cardsArray.length
                    : 0
              const hasPlayableCard =
                cardCount > 0 &&
                (session.card !== null && session.card !== undefined
                  ? true
                  : Array.isArray(cardsArray) && cardsArray.length > 0)
              if (!session || !hasPlayableCard) {
                if (session?.id) {
                  void client.endReview(session.id).catch(() => undefined)
                }
                return { ok: false, error: 'No flashcards due for review.' }
              }
              navigate({ name: 'review', session, from: targetBackScreen(target) })
              return {
                ok: true,
                state: {
                  view: 'review',
                  target_kind: targetKind,
                  ...(targetKind === 'course'
                    ? { course_id: targetId }
                    : { document_id: targetId }),
                  sessionId: session.id,
                  cardCount
                }
              }
            } catch (err) {
              return {
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              }
            }
          }

          default:
            return {
              ok: false,
              error: `Unsupported OpenCourse view '${String(payload.view)}'.`
            }
        }
      }
    }))
  }, [ctx.navigation, client, navigate])

  // Keep both content tab counts live even when the other library view isn't mounted yet.
  useEffect(() => {
    if (coursesScreen.name === 'library') return
    let alive = true
    const refresh = (): void => {
      void client
        .listCourses()
        .then((list) => {
          if (alive) setCoursesCount(list.length)
        })
        .catch(() => undefined)
    }
    refresh()
    const off = client.onCoursesChanged(refresh)
    return () => {
      alive = false
      off()
    }
  }, [client, coursesScreen.name])

  useEffect(() => {
    if (visitedDocuments && documentsScreen.name === 'documents') return
    let alive = true
    const refresh = (): void => {
      void client
        .listDocuments()
        .then((list) => {
          if (alive) setDocumentsCount(list.length)
        })
        .catch(() => undefined)
    }
    refresh()
    const off = client.onDocumentsChanged(refresh)
    return () => {
      alive = false
      off()
    }
  }, [client, visitedDocuments, documentsScreen.name])

  // Persist navigation state per project so reloads/restarts land in the exact same place.
  useEffect(() => {
    saveNavState(ctx.projectPath, {
      activeSection,
      coursesScreen,
      documentsScreen
    })
  }, [ctx.projectPath, activeSection, coursesScreen, documentsScreen])

  const activeCourseId =
    coursesScreen.name === 'course' ||
    coursesScreen.name === 'lesson' ||
    coursesScreen.name === 'notebook' ||
    coursesScreen.name === 'project'
      ? coursesScreen.courseId
      : null

  const showCourseEnvSwitcher =
    !reviewState && activeSection === 'courses' && activeCourseId !== null

  useEffect(() => {
    const offTheme = ctx.onThemeChange?.((next) => setTheme(next))
    const offScale = ctx.onTextScaleChange?.((next) => setTextScale(clampReadingScale(next)))
    return () => {
      offTheme?.()
      offScale?.()
    }
  }, [ctx])

  const refreshEnvSelection = useCallback(() => {
    void client
      .getEnvSelection(activeCourseId)
      .then(setEnvSelection)
      .catch(() => undefined)
  }, [client, activeCourseId])

  useEffect(() => {
    refreshEnvSelection()
    return client.onEnvChanged(() => refreshEnvSelection())
  }, [client, refreshEnvSelection])

  useEffect(() => {
    if (!activeCourseId) {
      setKernelStatus(null)
      return
    }
    let alive = true
    void client
      .getNotebookStatus(activeCourseId)
      .then((st) => {
        if (alive) setKernelStatus(st)
      })
      .catch(() => undefined)
    const off = client.onNotebookEvent((event) => {
      if (event.type === 'status' && event.courseId === activeCourseId) {
        setKernelStatus(event.status)
      }
    })
    return () => {
      alive = false
      off()
    }
  }, [client, activeCourseId])

  const activeScreen: Screen = reviewState
    ? { name: 'review', session: reviewState.session, from: reviewState.from }
    : activeSection === 'courses'
      ? coursesScreen
      : documentsScreen

  // Report live active view to the backend (in memory) for Pi awareness tools
  useEffect(() => {
    let view: ActiveOpenCourseView
    switch (activeScreen.name) {
      case 'library':
        view = { kind: 'library' }
        break
      case 'course':
        view = { kind: 'course', courseId: activeScreen.courseId }
        break
      case 'lesson':
        view = {
          kind: 'lesson',
          courseId: activeScreen.courseId,
          moduleId: activeScreen.moduleId,
          lessonId: activeScreen.lessonId,
          exerciseBlockId: activeExerciseBlockId
        }
        break
      case 'notebook':
        view = { kind: 'notebook', courseId: activeScreen.courseId }
        break
      case 'project':
        view = {
          kind: 'project',
          courseId: activeScreen.courseId,
          moduleId: activeScreen.moduleId
        }
        break
      case 'documents':
        view = { kind: 'documents' }
        break
      case 'documentOverview':
        view = { kind: 'documentOverview', documentId: activeScreen.documentId }
        break
      case 'document':
        view = { kind: 'document', documentId: activeScreen.documentId, page: activeDocPage }
        break
      case 'review':
        view = { kind: 'review', target: activeScreen.session.target }
        break
    }
    void client.setActiveView(view).catch(() => undefined)
  }, [client, activeScreen, activeExerciseBlockId, activeDocPage])

  const backAction = (): { label: string; target: Screen } | null => {
    if (reviewState) return null
    if (activeSection === 'courses') {
      switch (coursesScreen.name) {
        case 'course':
          return { label: 'All courses', target: { name: 'library' } }
        case 'lesson':
        case 'notebook':
        case 'project':
          return {
            label: 'Course overview',
            target: { name: 'course', courseId: coursesScreen.courseId }
          }
        default:
          return null
      }
    }
    switch (documentsScreen.name) {
      case 'documentOverview':
      case 'document':
        return { label: 'Documents', target: { name: 'documents' } }
      default:
        return null
    }
  }

  const back = backAction()
  const coursesActive = !reviewState && activeSection === 'courses'
  const documentsActive = !reviewState && activeSection === 'documents'

  const hasTopbarContent = Boolean(back || (showCourseEnvSwitcher && activeCourseId))

  return (
    <div
      className="oc-root"
      data-pf-transparent-pane=""
      data-appearance={theme.effectiveAppearance}
    >
      {!reviewState && (
        <header className={`oc-topbar${hasTopbarContent ? '' : ' is-empty'}`}>
          <div className="oc-topbar-left">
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

          <div className="oc-topbar-right">
            {showCourseEnvSwitcher && activeCourseId && (
              <PythonEnvSwitcher
                client={client}
                courseId={activeCourseId}
                selection={envSelection}
                kernelStatus={kernelStatus}
                open={envPickerOpen}
                onOpenChange={setEnvPickerOpen}
                onSelected={(next) => setEnvSelection(next)}
              />
            )}
          </div>
        </header>
      )}

      <div className="oc-workspace-stage">
        <div
          className="oc-space-host"
          data-section="courses"
          data-active={String(coursesActive)}
          inert={!coursesActive}
          aria-hidden={!coursesActive}
        >
          {coursesScreen.name === 'library' && (
            <LibraryView
              client={client}
              navigate={navigate}
              coursesCount={coursesCount}
              documentsCount={documentsCount}
              onSelectTab={selectContentTab}
              onCountChange={setCoursesCount}
              services={ctx.services}
            />
          )}

          {coursesScreen.name === 'course' && (
            <CourseDetailView
              key={coursesScreen.courseId}
              courseId={coursesScreen.courseId}
              client={client}
              envSelection={envSelection}
              onOpenEnvPicker={() => setEnvPickerOpen(true)}
              onOpenExternal={ctx.onOpenExternal}
              navigate={navigate}
              services={ctx.services}
            />
          )}

          {coursesScreen.name === 'lesson' && (
            <LessonView
              courseId={coursesScreen.courseId}
              moduleId={coursesScreen.moduleId}
              lessonId={coursesScreen.lessonId}
              projectPath={ctx.projectPath}
              active={coursesActive}
              appearance={theme.effectiveAppearance}
              readingScale={textScale}
              client={client}
              envSelection={envSelection}
              onOpenEnvPicker={() => setEnvPickerOpen(true)}
              onAskAbout={ctx.chat.askAbout}
              onOpenExternal={ctx.onOpenExternal}
              onExerciseOpenChange={setActiveExerciseBlockId}
              navigate={navigate}
            />
          )}

          {coursesScreen.name === 'notebook' && (
            <NotebookView
              key={coursesScreen.courseId}
              courseId={coursesScreen.courseId}
              projectPath={ctx.projectPath}
              active={coursesActive}
              appearance={theme.effectiveAppearance}
              readingScale={textScale}
              client={client}
              envSelection={envSelection}
              onOpenEnvPicker={() => setEnvPickerOpen(true)}
              onAskAbout={ctx.chat.askAbout}
              navigate={navigate}
            />
          )}

          {coursesScreen.name === 'project' && (
            <ProjectView
              key={`${coursesScreen.courseId}:${coursesScreen.moduleId}`}
              courseId={coursesScreen.courseId}
              moduleId={coursesScreen.moduleId}
              client={client}
              onRevealInFinder={ctx.onRevealInFinder}
              onOpenExternal={ctx.onOpenExternal}
              navigate={navigate}
            />
          )}
        </div>

        {visitedDocuments && (
          <div
            className="oc-space-host"
            data-section="documents"
            data-active={String(documentsActive)}
            inert={!documentsActive}
            aria-hidden={!documentsActive}
          >
            {documentsScreen.name === 'documents' && (
              <DocumentsView
                client={client}
                navigate={navigate}
                coursesCount={coursesCount}
                documentsCount={documentsCount}
                onSelectTab={selectContentTab}
                onCountChange={setDocumentsCount}
                services={ctx.services}
              />
            )}

            {documentsScreen.name === 'documentOverview' && (
              <DocumentOverviewView
                key={documentsScreen.documentId}
                documentId={documentsScreen.documentId}
                client={client}
                onOpenExternal={ctx.onOpenExternal}
                navigate={navigate}
                services={ctx.services}
              />
            )}

            {documentsScreen.name === 'document' && (
              <DocumentReaderView
                key={documentsScreen.documentId}
                documentId={documentsScreen.documentId}
                initialPage={documentsScreen.initialPage}
                pageJumpRequest={
                  pageJumpState?.documentId === documentsScreen.documentId
                    ? pageJumpState.request
                    : null
                }
                projectPath={ctx.projectPath}
                active={documentsActive}
                client={client}
                onPageChange={setActiveDocPage}
                onAskAbout={ctx.chat.askAbout}
                navigate={navigate}
              />
            )}
          </div>
        )}

        {reviewState && (
          <div className="oc-space-host" data-section="review" data-active="true">
            <ReviewView
              key={reviewState.session.id}
              initialSession={reviewState.session}
              from={reviewState.from}
              client={client}
              navigate={navigate}
            />
          </div>
        )}
      </div>
    </div>
  )
}
