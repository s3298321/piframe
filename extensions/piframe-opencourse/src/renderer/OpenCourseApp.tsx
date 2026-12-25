import { useCallback, useEffect, useMemo, useState, type JSX } from 'react'
import { clampReadingScale } from '@piframe/ui/core'
import type {
  ActiveOpenCourseView,
  NotebookStatus,
  OpenCourseNavigationTarget,
  PythonEnvSelection,
  ReviewSession,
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
import type { Screen } from './routes'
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
  const initialNav = useMemo(() => loadNavState(ctx.vaultPath), [ctx.vaultPath])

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

  // Persist navigation state per vault so reloads/restarts land in the exact same place.
  useEffect(() => {
    saveNavState(ctx.vaultPath, {
      activeSection,
      coursesScreen,
      documentsScreen
    })
  }, [ctx.vaultPath, activeSection, coursesScreen, documentsScreen])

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

  const updateScale = useCallback(
    (next: number): void => {
      const clamped = clampReadingScale(next)
      setTextScale(clamped)
      ctx.onUpdateTextScale?.(clamped)
    },
    [ctx]
  )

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

  return (
    <div
      className="oc-root"
      data-pf-transparent-pane=""
      data-appearance={theme.effectiveAppearance}
    >
      {!reviewState && (
        <header className="oc-topbar">
          <div className="oc-topbar-left">
            {back && (
              <div className="crumbs">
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
              </div>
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
              vaultPath={ctx.vaultPath}
              active={coursesActive}
              appearance={theme.effectiveAppearance}
              readingScale={textScale}
              onReadingScaleChange={updateScale}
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
              courseId={coursesScreen.courseId}
              vaultPath={ctx.vaultPath}
              active={coursesActive}
              appearance={theme.effectiveAppearance}
              readingScale={textScale}
              onReadingScaleChange={updateScale}
              client={client}
              envSelection={envSelection}
              onOpenEnvPicker={() => setEnvPickerOpen(true)}
              onAskAbout={ctx.chat.askAbout}
              navigate={navigate}
            />
          )}

          {coursesScreen.name === 'project' && (
            <ProjectView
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
                documentId={documentsScreen.documentId}
                client={client}
                onOpenExternal={ctx.onOpenExternal}
                navigate={navigate}
                services={ctx.services}
              />
            )}

            {documentsScreen.name === 'document' && (
              <DocumentReaderView
                documentId={documentsScreen.documentId}
                initialPage={documentsScreen.initialPage}
                vaultPath={ctx.vaultPath}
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
