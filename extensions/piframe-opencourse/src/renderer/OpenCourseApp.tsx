import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react'
import { clampReadingScale } from '../core/reading-scale'
import type {
  ActiveOpenCourseView,
  NotebookStatus,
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

  const switchSection = useCallback((section: 'courses' | 'documents'): void => {
    setReviewState(null)
    if (section === 'documents') {
      setEnvPickerOpen(false)
      setVisitedDocuments(true)
    }
    setActiveSection(section)
  }, [])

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

  // Report live active view to backend `state.json` for Pi awareness tools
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

  const switchRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const workspaceSwitch = switchRef.current
    if (!workspaceSwitch) return
    const measure = (): void => {
      const button = workspaceSwitch.querySelector<HTMLButtonElement>('[aria-checked="true"]')
      if (!button) return
      const bounds = button.getBoundingClientRect()
      const switchBounds = workspaceSwitch.getBoundingClientRect()
      workspaceSwitch.style.setProperty(
        '--section-thumb-x',
        `${bounds.left - switchBounds.left - 2}px`
      )
      workspaceSwitch.style.setProperty('--section-thumb-width', `${bounds.width}px`)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(workspaceSwitch)
    workspaceSwitch.querySelectorAll('button').forEach((button) => observer.observe(button))
    return () => observer.disconnect()
  }, [activeSection, reviewState])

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
    <div className="oc-root" data-appearance={theme.effectiveAppearance}>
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

          <div className="oc-topbar-center">
            <div
              className="section-switch"
              ref={switchRef}
              data-at={activeSection}
              role="radiogroup"
              aria-label="Workspace"
              onKeyDown={(event) => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                event.preventDefault()
                const sections: Array<'courses' | 'documents'> = ['courses', 'documents']
                const current = sections.indexOf(activeSection)
                const next =
                  event.key === 'Home'
                    ? sections[0]!
                    : event.key === 'End'
                      ? sections[sections.length - 1]!
                      : sections[
                          (current + (event.key === 'ArrowLeft' ? -1 : 1) + sections.length) %
                            sections.length
                        ]!
                switchSection(next)
                const button = event.currentTarget.querySelector<HTMLButtonElement>(
                  `[data-section="${next}"]`
                )
                requestAnimationFrame(() => button?.focus())
              }}
            >
              <span className="section-switch-thumb" aria-hidden="true" />
              <button
                type="button"
                data-section="courses"
                role="radio"
                aria-checked={activeSection === 'courses'}
                tabIndex={activeSection === 'courses' ? 0 : -1}
                onClick={() => switchSection('courses')}
              >
                Courses
              </button>
              <button
                type="button"
                data-section="documents"
                role="radio"
                aria-checked={activeSection === 'documents'}
                tabIndex={activeSection === 'documents' ? 0 : -1}
                onClick={() => switchSection('documents')}
              >
                Documents
              </button>
            </div>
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
          {coursesScreen.name === 'library' && <LibraryView client={client} navigate={navigate} />}

          {coursesScreen.name === 'course' && (
            <CourseDetailView
              courseId={coursesScreen.courseId}
              client={client}
              envSelection={envSelection}
              onOpenEnvPicker={() => setEnvPickerOpen(true)}
              onOpenExternal={ctx.onOpenExternal}
              navigate={navigate}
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
              <DocumentsView client={client} navigate={navigate} />
            )}

            {documentsScreen.name === 'documentOverview' && (
              <DocumentOverviewView
                documentId={documentsScreen.documentId}
                client={client}
                onOpenExternal={ctx.onOpenExternal}
                navigate={navigate}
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
