import { useEffect, useState, type JSX } from 'react'
import { Badge, Banner, Button, ConfirmDialog, LoadingState, PillBar } from '@piframe/ui/react'
import { runtimeLabel } from '../../core/toolchains/python'
import type { CreatorCourseOverview } from '../../shared/types'
import CourseDescription from '../components/CourseDescription'
import CoursePrerequisites from '../components/CoursePrerequisites'
import OverviewTags from '../components/OverviewTags'
import type { CreatorScreen } from '../routes'
import type { CreatorClient } from '../rpc-client'

function triggerBrowserDownload(filename: string, bytes: Uint8Array): void {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const blob = new Blob([copy.buffer], { type: 'application/zip' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function CreatorOverviewView({
  courseId,
  client,
  navigate
}: {
  courseId: string
  client: CreatorClient
  navigate: (screen: CreatorScreen) => void
}): JSX.Element {
  const [course, setCourse] = useState<CreatorCourseOverview | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [exportBusy, setExportBusy] = useState(false)
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [note, setNote] = useState<{ text: string; tone: 'info' | 'ok' | 'err' } | null>(null)

  useEffect(() => {
    let alive = true
    const refresh = (): void => {
      void client
        .getCourse(courseId)
        .then((next) => {
          if (!alive) return
          setCourse(next)
          if (!next) navigate({ name: 'library' })
        })
        .catch((err: Error) => {
          if (alive) setNote({ text: err.message, tone: 'err' })
        })
    }
    refresh()
    const off = client.onCoursesChanged(refresh)
    window.addEventListener('focus', refresh)
    return () => {
      alive = false
      off()
      window.removeEventListener('focus', refresh)
    }
  }, [client, courseId, navigate])

  const handleDelete = async (): Promise<void> => {
    if (!course || deleteBusy) return
    setDeleteBusy(true)
    setNote(null)
    try {
      await client.deleteCourse(courseId)
      navigate({ name: 'library' })
    } catch (err) {
      setNote({ text: (err as Error).message, tone: 'err' })
    } finally {
      setDeleteBusy(false)
    }
  }

  const handleExport = async (): Promise<void> => {
    if (!course || exportBusy) return
    setExportBusy(true)
    setNote(null)
    try {
      const res = await client.exportCourseZip(courseId)
      if (res.saved) {
        setNote({ text: `Exported to ${res.saved}`, tone: 'ok' })
      } else if (res.bytes && res.filename) {
        triggerBrowserDownload(res.filename, res.bytes)
        setNote({ text: `Downloaded ${res.filename}`, tone: 'ok' })
      }
    } catch (err) {
      setNote({ text: (err as Error).message, tone: 'err' })
    } finally {
      setExportBusy(false)
    }
  }

  if (!course) {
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

  const runtime = runtimeLabel(course)

  return (
    <div className="body">
      <div className="content content-glass scroll">
        <div className="detail">
          <div className="course-server-toolbar">
            <div className="course-card-origin course-origin-line">
              <Badge>Created</Badge>
              <Badge mono>v{course.version ?? '0.1.0'}</Badge>
              {course.hasUnsavedDraft && <Badge tone="warn">Unsaved draft</Badge>}
            </div>
            <PillBar className="actions course-server-actions">
              <Button
                icon="edit"
                variant="primary"
                onClick={() => navigate({ name: 'editor', courseId })}
              >
                Edit course
              </Button>
              <Button
                icon="download"
                variant="secondary"
                disabled={exportBusy}
                onClick={() => void handleExport()}
              >
                {exportBusy ? 'Exporting…' : 'Export ZIP'}
              </Button>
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

          {course.coverUrl && (
            <img className="overview-cover" src={course.coverUrl} alt="Course cover" />
          )}

          <h1>{course.title}</h1>
          <div className="meta">
            {course.subject ? `${course.subject} · ` : ''}
            {course.difficulty ?? 'beginner'} · {course.lessonCount} lessons
            {course.projectCount > 0 ? ` · ${course.projectCount} projects` : ''}
            {course.flashcardCount > 0 ? ` · ${course.flashcardCount} flashcards` : ''}
            {course.totalMinutes
              ? ` · ~${Math.max(1, Math.round(course.totalMinutes / 60))}h`
              : ''}
            {course.author ? ` · ${course.author}` : ''}
            {runtime ? ` · ${runtime}` : ''}
          </div>
          <OverviewTags tags={course.tags} />

          {course.description && <CourseDescription key={courseId} source={course.description} />}

          {note && (
            <Banner tone={note.tone} onDismiss={() => setNote(null)}>
              {note.text}
            </Banner>
          )}

          <CoursePrerequisites items={course.prerequisites} />

          <div className="panel">
            <h2>Contents</h2>
            {course.modules.length === 0 ? (
              <p className="meta">No modules yet. Click Edit course to start adding lessons.</p>
            ) : (
              course.modules.map((mod, modIdx) => (
                <div className="module-block" key={mod.nodeId ?? mod.slug}>
                  <h3>
                    {modIdx + 1}. {mod.title}
                  </h3>
                  {mod.type === 'project' ? (
                    <div
                      className="lesson-row project-row"
                      role="button"
                      tabIndex={0}
                      title="Edit project in Course Editor"
                      onClick={() =>
                        navigate({
                          name: 'editor',
                          courseId: course.courseId,
                          initialSelected: mod.nodeId ?? null
                        })
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          navigate({
                            name: 'editor',
                            courseId: course.courseId,
                            initialSelected: mod.nodeId ?? null
                          })
                        }
                      }}
                    >
                      <span className="num">◇</span>
                      <span>Project · {mod.project.deliverables.length} deliverables</span>
                      {mod.project.estimated_minutes && (
                        <span className="mins">{mod.project.estimated_minutes} min</span>
                      )}
                    </div>
                  ) : (
                    mod.lessons.map((lesson) => {
                      const ref = course.flatLessons.find(
                        (l) => l.lessonId === (lesson.nodeId ?? lesson.slug)
                      )
                      return (
                        <div
                          className="lesson-row"
                          role="button"
                          tabIndex={0}
                          key={lesson.nodeId ?? lesson.slug}
                          title="Edit lesson in Course Editor"
                          onClick={() =>
                            navigate({
                              name: 'editor',
                              courseId: course.courseId,
                              initialSelected: lesson.nodeId ?? null
                            })
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              navigate({
                                name: 'editor',
                                courseId: course.courseId,
                                initialSelected: lesson.nodeId ?? null
                              })
                            }
                          }}
                        >
                          <span className="num">{(ref?.index ?? 0) + 1}</span>
                          <span>{lesson.title}</span>
                          {lesson.estimated_minutes && (
                            <span className="mins">{lesson.estimated_minutes} min</span>
                          )}
                        </div>
                      )
                    })
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {confirmDeleteOpen && (
        <ConfirmDialog
          request={{
            title: `Delete “${course.title}”?`,
            detail:
              'This permanently deletes the course and any associated learner progress, flashcards, notebook cells, exercise files, and project folders from this project.',
            confirmLabel: 'Delete course',
            cancelLabel: 'Cancel',
            confirmIcon: 'trash',
            danger: true
          }}
          onResult={(confirmed) => {
            setConfirmDeleteOpen(false)
            if (confirmed) void handleDelete()
          }}
        />
      )}
    </div>
  )
}
