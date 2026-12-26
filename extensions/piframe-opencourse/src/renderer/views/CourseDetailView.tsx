import { useEffect, useMemo, useState, type JSX } from 'react'
import { Badge, Banner, Button, ConfirmDialog, LoadingState, PillBar, Select } from '@piframe/ui/react'
import { lessonKey } from '../../core/manifest'
import { summarizeProgress } from '../../core/progress'
import { runtimeLabel } from '../../core/toolchains/python'
import type {
  CourseProgress,
  CourseView,
  ExtensionServicesApi,
  PythonEnvSelection,
  ReviewCount,
  ReviewSummary
} from '../../shared/types'
import {
  AssociateTacticalMenu,
  formatOpenCourseAssociationReference
} from '../components/AssociateTacticalMenu'
import CompletionMark from '../components/CompletionMark'
import CourseDescription from '../components/CourseDescription'
import CoursePrerequisites from '../components/CoursePrerequisites'
import OverviewTags from '../components/OverviewTags'
import { PersonalCardManager } from '../components/PersonalCardsModal'
import { reviewRecommendation } from '../review-display'
import { itemRoute, type Screen } from '../routes'
import type { OpenCourseClient } from '../rpc-client'

export function CourseDetailView({
  courseId,
  client,
  navigate,
  services
}: {
  courseId: string
  client: OpenCourseClient
  envSelection: PythonEnvSelection | null
  onOpenEnvPicker: () => void
  onOpenExternal?: (url: string) => Promise<void>
  navigate: (screen: Screen) => void
  services?: ExtensionServicesApi
}): JSX.Element {
  const [course, setCourse] = useState<CourseView | null>(null)
  const [progress, setProgress] = useState<CourseProgress | null>(null)
  const [review, setReview] = useState<ReviewSummary | null>(null)
  const [reviewCount, setReviewCount] = useState<ReviewCount>(10)
  const [reviewBusy, setReviewBusy] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    void client.touchCourse(courseId).catch((err: Error) => setNote(err.message))
  }, [client, courseId])

  useEffect(() => {
    let alive = true
    const refresh = (): void => {
      void client.getCourse(courseId).then((next) => {
        if (!alive) return
        setCourse(next)
        if (!next) navigate({ name: 'library' })
      })
      void client.getProgress(courseId).then((p) => {
        if (alive) setProgress(p)
      })
      void client
        .getReviewSummary({ kind: 'course', id: courseId })
        .then((s) => {
          if (alive) setReview(s)
        })
        .catch((err: Error) => {
          if (alive) setNote(err.message)
        })
    }
    refresh()
    const offCourses = client.onCoursesChanged(refresh)
    const offReview = client.onReviewChanged((target) => {
      if (target && target.kind === 'course' && target.id === courseId) refresh()
    })
    const timer = window.setInterval(refresh, 60000)
    window.addEventListener('focus', refresh)
    return () => {
      alive = false
      offCourses()
      offReview()
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [client, courseId, navigate])

  const summary = useMemo(
    () => (course && progress ? summarizeProgress(course, progress) : null),
    [course, progress]
  )

  const performDeleteCourse = async (): Promise<void> => {
    if (!course || deleteBusy) return
    setDeleteBusy(true)
    setNote(null)
    try {
      await client.removeCourse(courseId)
      navigate({ name: 'library' })
    } catch (err) {
      setNote((err as Error).message)
    } finally {
      setDeleteBusy(false)
    }
  }

  if (!course || !progress) {
    return (
      <div className="body">
        <div className="content content-glass scroll">
          <div className="detail">
            <LoadingState label="Loading course…" />
          </div>
        </div>
      </div>
    )
  }

  const done = new Set(progress.completedLessons)
  const resume =
    course.flatItems.find(
      (item) =>
        item.moduleId === progress.lastItem?.moduleId &&
        (item.kind === 'project'
          ? progress.lastItem.kind === 'project'
          : progress.lastItem.kind === 'lesson' && item.lessonId === progress.lastItem.lessonId)
    ) ?? course.flatItems[0]

  const projectCount = course.flatItems.length - course.flatLessons.length

  return (
    <div className="body">
      <div className="content content-glass scroll">
        <div className="detail">
          <div className="course-server-toolbar">
            <div className="course-card-origin course-origin-line">
              <Badge>{course.source === 'created' ? 'Created' : 'Imported'}</Badge>
              {course.version && <Badge mono>v{course.version}</Badge>}
            </div>
            <PillBar className="actions course-server-actions">
              <AssociateTacticalMenu
                services={services}
                kind="course"
                reference={formatOpenCourseAssociationReference('course', course.courseId)}
                name={course.title}
                variant="button"
              />
              <Button
                icon="trash"
                variant="danger"
                disabled={deleteBusy}
                onClick={() => setConfirmDeleteOpen(true)}
              >
                Delete course
              </Button>
            </PillBar>
          </div>

          <h1>{course.title}</h1>
          <div className="meta">
            {course.subject ? `${course.subject} · ` : ''}
            {course.difficulty ?? 'beginner'} · {course.flatLessons.length} lessons
            {projectCount > 0 ? ` · ${projectCount} projects` : ''}
            {course.totalMinutes ? ` · ~${Math.max(1, Math.round(course.totalMinutes / 60))}h` : ''}
            {course.author ? ` · ${course.author}` : ''}
            {runtimeLabel(course) ? ` · ${runtimeLabel(course)}` : ''}
          </div>
          <OverviewTags tags={course.tags} />

          {course.description && <CourseDescription key={courseId} source={course.description} />}

          {note && (
            <Banner tone="info" onDismiss={() => setNote(null)}>
              {note}
            </Banner>
          )}

          <div className="summary">
            <div className="course-progress">
              <div className="progress-bar">
                <span style={{ width: `${summary?.percent ?? 0}%` }} />
              </div>
              <div className="meta" style={{ marginTop: '0.35rem' }}>
                {summary?.lessonsDone}/{summary?.lessonsTotal} lessons · {summary?.quizzesCorrect}/
                {summary?.quizzesTotal} quizzes · {summary?.exercisesDone}/{summary?.exercisesTotal}{' '}
                exercises
                {summary?.projectsTotal
                  ? ` · ${summary.projectsDone}/${summary.projectsTotal} projects`
                  : ''}
              </div>
            </div>

            <div className="course-continue-row">
              <Button
                icon="play"
                variant="primary"
                className="course-continue"
                onClick={() => resume && navigate(itemRoute(course.courseId, resume))}
              >
                {progress.lastItem ? 'Continue' : 'Start course'}
              </Button>
              {course.hasNotebook && (
                <Button
                  icon="notebook"
                  variant="secondary"
                  onClick={() => navigate({ name: 'notebook', courseId })}
                >
                  Python notebook
                </Button>
              )}
            </div>

            <div className="course-review-row">
              <div className="course-review-control">
                <Button
                  icon="review"
                  variant="secondary"
                  disabled={reviewBusy || !review?.eligible}
                  onClick={() => {
                    setReviewBusy(true)
                    setNote(null)
                    void client
                      .startReview({ kind: 'course', id: courseId }, reviewCount)
                      .then((session) =>
                        navigate({ name: 'review', session, from: { name: 'course', courseId } })
                      )
                      .catch((err: Error) => setNote(err.message))
                      .finally(() => setReviewBusy(false))
                  }}
                >
                  {reviewBusy ? 'Starting' : 'Review'}
                </Button>
                <Select
                  controlSize="sm"
                  surface="control"
                  autoWidth
                  aria-label="Number of flashcards"
                  value={reviewCount}
                  disabled={reviewBusy}
                  onChange={(event) => setReviewCount(Number(event.target.value) as ReviewCount)}
                >
                  {[10, 15, 20].map((count) => (
                    <option key={count} value={count}>
                      {count} cards
                    </option>
                  ))}
                </Select>
              </div>
              {review && (
                <>
                  <span>
                    {review.defaultCount} default ·{' '}
                    <PersonalCardManager
                      client={client}
                      target={{ kind: 'course', id: courseId }}
                      count={review.personalCount}
                    />
                  </span>
                  <strong
                    className={`course-review-summary${review.total === 0 ? ' no-flashcards' : ''}`}
                    role="status"
                  >
                    {reviewRecommendation(review)}
                  </strong>
                  {!!review.eligible && (
                    <span className="meta course-review-counts">
                      {review.due} due · {review.new} new · {review.practiced}/{review.eligible}{' '}
                      practiced
                      {review.estimatedRecall !== null
                        ? ` · ${Math.round(review.estimatedRecall * 100)}% estimated recall`
                        : ''}
                      {review.eligible < review.total
                        ? ` · ${review.total - review.eligible} locked`
                        : ''}
                    </span>
                  )}
                </>
              )}
            </div>
          </div>

          <CoursePrerequisites items={course.prerequisites} />

          <div className="panel">
            <h2>Contents</h2>
            {course.modules.map((mod, modIdx) => (
              <div className="module-block" key={mod.slug}>
                <h3>
                  {modIdx + 1}. {mod.title}
                </h3>
                {mod.type === 'project' ? (
                  <div
                    className="lesson-row project-row"
                    onClick={() =>
                      navigate({ name: 'project', courseId: course.courseId, moduleId: mod.slug })
                    }
                  >
                    <CompletionMark done={!!progress.projects?.[mod.slug]?.completedAt} project />
                    <span>Project · {mod.project.deliverables.length} deliverables</span>
                    {mod.project.estimated_minutes && (
                      <span className="mins">{mod.project.estimated_minutes} min</span>
                    )}
                  </div>
                ) : (
                  mod.lessons.map((lesson) => {
                    const ref = course.flatLessons.find(
                      (l) => l.moduleId === mod.slug && l.lessonId === lesson.slug
                    )
                    return (
                      <div
                        className="lesson-row"
                        data-lesson-id={lesson.slug}
                        key={lesson.slug}
                        onClick={() =>
                          navigate({
                            name: 'lesson',
                            courseId: course.courseId,
                            moduleId: mod.slug,
                            lessonId: lesson.slug
                          })
                        }
                      >
                        <span className="num">{(ref?.index ?? 0) + 1}</span>
                        <CompletionMark done={done.has(lessonKey(mod.slug, lesson.slug))} />
                        <span>{lesson.title}</span>
                        {lesson.estimated_minutes && (
                          <span className="mins">{lesson.estimated_minutes} min</span>
                        )}
                      </div>
                    )
                  })
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {confirmDeleteOpen && (
        <ConfirmDialog
          request={{
            title: `Delete “${course.title}”?`,
            detail:
              'This permanently deletes all progress, flashcards, notebook cells, exercise files and project folders for this course. Importing it again will start fresh.',
            confirmLabel: 'Delete course',
            cancelLabel: 'Cancel',
            confirmIcon: 'trash',
            danger: true
          }}
          onResult={(confirmed) => {
            setConfirmDeleteOpen(false)
            if (confirmed) void performDeleteCourse()
          }}
        />
      )}
    </div>
  )
}
