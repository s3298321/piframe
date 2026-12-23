import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type JSX } from 'react'
import { findLesson, itemSiblings, lessonKey } from '../../core/manifest'
import { quoteSelectionText } from '../../core/quote-selection'
import { QUOTE_HIGHLIGHT } from '../../core/vizbridge'
import type {
  ChatQuote,
  CourseProgress,
  CourseView,
  ExerciseBlock,
  PythonEnvSelection,
  QuizAttempt
} from '../../shared/types'
import { ExerciseBlockView, renderLessonBlock, type VizSelectionOffer } from '../blocks/LessonBlocks'
import ActionButton from '../components/ActionButton'
import { CourseSidebar } from '../components/CourseSidebar'
import LessonHeader from '../components/LessonHeader'
import ReadingSize from '../components/ReadingSize'
import { isElementActive, loadViewState, saveViewState } from '../nav-state'
import { itemRoute, type Screen } from '../routes'
import type { OpenCourseClient } from '../rpc-client'
import { WorkbenchView } from './WorkbenchView'

interface LessonViewSavedState extends Record<string, unknown> {
  scrollTop?: number
  openExerciseId?: string | null
}

interface AskOffer {
  text: string
  x: number
  y: number
  mark: () => void
  unmark: () => void
}

function markPassage(range: Range | null): void {
  if (typeof CSS === 'undefined' || !('highlights' in CSS) || typeof Highlight === 'undefined') {
    return
  }
  if (range) CSS.highlights.set(QUOTE_HIGHLIGHT, new Highlight(range))
  else CSS.highlights.delete(QUOTE_HIGHLIGHT)
}

export function LessonView({
  courseId,
  moduleId,
  lessonId,
  vaultPath,
  active = true,
  appearance,
  readingScale,
  onReadingScaleChange,
  client,
  envSelection,
  onOpenEnvPicker,
  onAskAbout,
  onOpenExternal,
  onExerciseOpenChange,
  navigate
}: {
  courseId: string
  moduleId: string
  lessonId: string
  vaultPath?: string
  active?: boolean
  appearance: 'dark' | 'light'
  readingScale: number
  onReadingScaleChange: (scale: number) => void
  client: OpenCourseClient
  envSelection: PythonEnvSelection | null
  onOpenEnvPicker: () => void
  onAskAbout: (quote: ChatQuote) => void
  onOpenExternal?: (url: string) => Promise<void>
  onExerciseOpenChange: (blockId: string | null) => void
  navigate: (screen: Screen) => void
}): JSX.Element {
  const routeKey = `lesson:${courseId}:${moduleId}:${lessonId}`
  const [course, setCourse] = useState<CourseView | null>(null)
  const [progress, setProgress] = useState<CourseProgress | null>(null)
  const [openExerciseId, setOpenExerciseId] = useState<string | null>(() => {
    const saved = loadViewState<LessonViewSavedState>(vaultPath, routeKey)
    return typeof saved.openExerciseId === 'string' ? saved.openExerciseId : null
  })
  const [offer, setOffer] = useState<AskOffer | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const savedScroll = useRef<number>(
    loadViewState<LessonViewSavedState>(vaultPath, routeKey).scrollTop ?? 0
  )
  const restoredForRouteRef = useRef<string | null>(null)
  const scrollSaveTimer = useRef<number | undefined>(undefined)

  useEffect(() => {
    onExerciseOpenChange(openExerciseId)
  }, [openExerciseId, onExerciseOpenChange])

  useEffect(() => {
    if (!active) {
      setOffer(null)
      markPassage(null)
    }
  }, [active])

  useEffect(() => {
    let alive = true
    const refresh = (): void => {
      void client.getCourse(courseId).then((next) => {
        if (!alive) return
        setCourse(next)
        if (!next || !findLesson(next, moduleId, lessonId)) {
          navigate({ name: 'library' })
        }
      })
    }
    refresh()
    const off = client.onCoursesChanged(refresh)
    return () => {
      alive = false
      off()
    }
  }, [client, courseId, moduleId, lessonId, navigate])

  useEffect(() => {
    const saved = loadViewState<LessonViewSavedState>(vaultPath, routeKey)
    setOpenExerciseId(typeof saved.openExerciseId === 'string' ? saved.openExerciseId : null)
    setOffer(null)
    savedScroll.current = typeof saved.scrollTop === 'number' ? saved.scrollTop : 0
    restoredForRouteRef.current = null
    void client.touchLesson(courseId, moduleId, lessonId).then(setProgress)
  }, [client, courseId, moduleId, lessonId, vaultPath, routeKey])

  useEffect(() => {
    saveViewState<LessonViewSavedState>(vaultPath, routeKey, { openExerciseId })
  }, [vaultPath, routeKey, openExerciseId])

  useEffect(() => {
    return () => {
      window.clearTimeout(scrollSaveTimer.current)
    }
  }, [])

  useEffect(() => {
    const onUp = (event: MouseEvent): void => {
      if (!active || !isElementActive(bodyRef.current)) return
      if ((event.target as Element | null)?.closest('.ask-about')) return
      const sel = window.getSelection()
      const text = quoteSelectionText(sel).trim()
      if (!sel || !text || sel.rangeCount === 0) {
        setOffer(null)
        return
      }
      const range = sel.getRangeAt(0)
      const node = range.commonAncestorContainer
      const el = node instanceof Element ? node : node.parentElement
      if (el?.closest('.python-cell .cm-editor')) return
      if (!el?.closest('[data-ask="lesson"]') || !bodyRef.current?.contains(el)) {
        setOffer(null)
        return
      }
      const box = range.getBoundingClientRect()
      if (!box.width && !box.height) return
      const kept = range.cloneRange()
      setOffer({
        text,
        x: box.left + box.width / 2,
        y: box.top,
        mark: () => markPassage(kept),
        unmark: () => markPassage(null)
      })
    }
    document.addEventListener('mouseup', onUp)
    return () => {
      document.removeEventListener('mouseup', onUp)
      markPassage(null)
    }
  }, [active])

  const found = useMemo(
    () => (course ? findLesson(course, moduleId, lessonId) : undefined),
    [course, moduleId, lessonId]
  )
  const neighbours = useMemo(
    () => (course && found ? itemSiblings(course, moduleId, lessonId) : {}),
    [course, found, moduleId, lessonId]
  )

  const openExercise = useMemo<ExerciseBlock | undefined>(() => {
    if (!openExerciseId || !found) return undefined
    return found.lesson.blocks.find(
      (b): b is ExerciseBlock => b.type === 'exercise' && b.id === openExerciseId
    )
  }, [openExerciseId, found])

  useLayoutEffect(() => {
    if (!course || !progress || !found || openExercise) return
    if (restoredForRouteRef.current === routeKey) return
    restoredForRouteRef.current = routeKey
    if (contentRef.current && savedScroll.current > 0) {
      contentRef.current.scrollTop = savedScroll.current
    }
  }, [course, progress, found, openExercise, routeKey])

  const handleVizSelection = useCallback((vizOffer: VizSelectionOffer | null) => {
    setOffer(vizOffer)
  }, [])

  const askNow = (text: string): void => {
    const courseTitle = course?.title ?? courseId
    const moduleTitle = found?.ref.moduleTitle ?? moduleId
    const lessonTitle = found?.lesson.title ?? lessonId
    const label = openExercise
      ? `${courseTitle} — ${lessonTitle} (${openExercise.title})`
      : `${courseTitle} — ${lessonTitle}`
    const exerciseDetail = openExercise
      ? `, exercise_block_id="${openExercise.id}" ("${openExercise.title}")`
      : ''
    onAskAbout({
      text,
      source: 'extension',
      meta: {
        courseId,
        moduleId,
        lessonId,
        ...(openExercise ? { exerciseBlockId: openExercise.id } : {}),
        label,
        context:
          `OpenCourse lesson in "${courseTitle}" (course_id="${courseId}"), module "${moduleTitle}" (module_id="${moduleId}"), lesson "${lessonTitle}" (lesson_id="${lessonId}"${exerciseDetail}). ` +
          `To read more of this lesson or course, call opencourse_read_course_section(course_id="${courseId}", module_id="${moduleId}", lesson_id="${lessonId}") or opencourse_search_course(course_id="${courseId}", query=...).`
      }
    })
  }

  const handleQuizAnswered = useCallback((blockId: string, attempt: QuizAttempt) => {
    setProgress((p) =>
      p ? { ...p, quizAttempts: { ...p.quizAttempts, [blockId]: attempt } } : p
    )
  }, [])

  const handleExerciseToggled = useCallback(
    (blockId: string, done: boolean) => {
      void client.setExerciseDone(courseId, blockId, done).then(setProgress)
    },
    [client, courseId]
  )

  if (!course || !progress || !found) {
    return (
      <div className="body">
        <div className="content scroll">
          <div className="content-inner">
            <p className="meta">Loading lesson…</p>
          </div>
        </div>
      </div>
    )
  }

  const { lesson, ref } = found
  const completed = progress.completedLessons.includes(lessonKey(moduleId, lessonId))
  const editorOpen = openExercise !== undefined

  return (
    <div
      ref={bodyRef}
      className={`body lesson-body${editorOpen ? ' exercise-editor-open' : ''}`}
      style={{ '--reading-scale': readingScale } as CSSProperties}
    >
      <CourseSidebar
        course={course}
        progress={progress}
        current={{ moduleId, lessonId }}
        navigate={navigate}
      />

      <div
        className="content scroll"
        hidden={editorOpen}
        ref={contentRef}
        onScroll={(e) => {
          if (editorOpen) return
          const top = e.currentTarget.scrollTop
          savedScroll.current = top
          window.clearTimeout(scrollSaveTimer.current)
          scrollSaveTimer.current = window.setTimeout(() => {
            saveViewState<LessonViewSavedState>(vaultPath, routeKey, { scrollTop: top })
          }, 150)
        }}
      >
        <div className="content-inner lesson-inner" data-ask="lesson">
          <LessonHeader lesson={lesson} index={ref.index} total={course.flatLessons.length} />

          {lesson.blocks.map((block, idx) =>
            renderLessonBlock(block, idx, {
              courseId,
              appearance,
              progress,
              client,
              envSelection,
              onOpenEnvPicker,
              onQuizAnswered: handleQuizAnswered,
              onExerciseToggled: handleExerciseToggled,
              onOpenWorkbench: (blockId) => {
                savedScroll.current = contentRef.current?.scrollTop ?? 0
                setOffer(null)
                setOpenExerciseId(blockId)
              },
              openExerciseId,
              onVizSelection: handleVizSelection,
              onAskDirect: askNow,
              onOpenExternal
            })
          )}

          <div className="lesson-nav">
            <ActionButton
              icon="check"
              className={completed ? 'secondary' : ''}
              onClick={() =>
                void client.toggleLesson(courseId, moduleId, lessonId).then(setProgress)
              }
            >
              {completed ? 'Lesson completed' : 'Mark lesson completed'}
            </ActionButton>
          </div>

          <div className="lesson-nav">
            {neighbours.prev ? (
              <ActionButton
                icon="left"
                className="secondary"
                aria-label={`Previous: ${neighbours.prev.title}`}
                onClick={() => navigate(itemRoute(courseId, neighbours.prev!))}
              >
                {neighbours.prev.title}
              </ActionButton>
            ) : (
              <span />
            )}
            <span className="spacer" />
            {neighbours.next && (
              <ActionButton
                icon="right"
                aria-label={`Next: ${neighbours.next.title}`}
                onClick={() => navigate(itemRoute(courseId, neighbours.next!))}
              >
                {neighbours.next.title}
              </ActionButton>
            )}
          </div>
        </div>
        <ReadingSize scale={readingScale} onChange={onReadingScaleChange} />
      </div>

      {editorOpen && openExercise && (
        <WorkbenchView
          key={`${courseId}/${openExercise.id}`}
          target={{ courseId, blockId: openExercise.id }}
          title={openExercise.title}
          starterCode={openExercise.starter_code ?? '# your code here\n'}
          lastRun={progress.exercises[openExercise.id]?.lastRun}
          appearance={appearance}
          readingScale={readingScale}
          onReadingScaleChange={onReadingScaleChange}
          client={client}
          envSelection={envSelection}
          onOpenEnvPicker={onOpenEnvPicker}
          brief={
            <div data-ask="lesson">
              <ExerciseBlockView
                mode="brief"
                courseId={courseId}
                block={openExercise}
                done={Boolean(progress.exercises[openExercise.id]?.completedAt)}
                client={client}
                onToggleDone={handleExerciseToggled}
                onOpenExternal={onOpenExternal}
              />
            </div>
          }
          onClose={() => {
            setOpenExerciseId(null)
            requestAnimationFrame(() => {
              if (contentRef.current) contentRef.current.scrollTop = savedScroll.current
            })
          }}
          onProgress={setProgress}
        />
      )}

      {offer && (
        <button
          type="button"
          className="ask-about"
          style={{
            left: Math.min(Math.max(offer.x, 64), window.innerWidth - 64),
            top: offer.y
          }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            offer.mark()
            askNow(offer.text)
            setOffer(null)
          }}
        >
          Ask about this
        </button>
      )}
    </div>
  )
}
