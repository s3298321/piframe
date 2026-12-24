import { useCallback, useEffect, useState, type JSX } from 'react'
import { Badge, Banner, Button, IconButton, LoadingState, SearchInput } from '@piframe/ui/react'
import type { CreatorCourseSummary } from '../../shared/types'
import CourseCardMedia from '../components/CourseCardMedia'
import { Html } from '../components/Html'
import type { CreatorScreen } from '../routes'
import type { CreatorClient } from '../rpc-client'

export function CreatorLibraryView({
  client,
  navigate
}: {
  client: CreatorClient
  navigate: (screen: CreatorScreen) => void
}): JSX.Element {
  const [courses, setCourses] = useState<CreatorCourseSummary[] | null>(null)
  const [query, setQuery] = useState('')
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(() => {
    void client
      .listCourses()
      .then((list) => setCourses(list))
      .catch((error: Error) =>
        setNote({
          text: `Could not load created courses: ${error.message}`,
          error: true
        })
      )
  }, [client])

  useEffect(() => {
    refresh()
    const off = client.onCoursesChanged(refresh)
    window.addEventListener('focus', refresh)
    return () => {
      off()
      window.removeEventListener('focus', refresh)
    }
  }, [client, refresh])

  const handleCreateCourse = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setNote(null)
    try {
      const created = await client.createCourse()
      navigate({ name: 'editor', courseId: created.document.courseId })
    } catch (err) {
      setNote({ text: (err as Error).message, error: true })
    } finally {
      setBusy(false)
    }
  }

  const allCourses = courses ?? []
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const visibleCourses = allCourses.filter((course) => {
    if (!normalizedQuery) return true
    const haystack = [
      course.title,
      course.description ?? '',
      course.subject ?? '',
      course.author ?? '',
      ...(course.tags ?? [])
    ]
      .join(' ')
      .toLocaleLowerCase()
    return haystack.includes(normalizedQuery)
  })
  const empty = courses !== null && allCourses.length === 0

  return (
    <div className="body">
      <div className="content content-glass scroll courses-library">
        <div className="library">
          <div className="library-head">
            <div>
              <h1>Course Creator</h1>
            </div>
          </div>

          <div className="library-search">
            <SearchInput
              surface="card"
              aria-label="Search created courses"
              placeholder="Search courses…"
              value={query}
              onValueChange={setQuery}
            />
          </div>

          {note && (
            <Banner tone={note.error ? 'err' : 'ok'} onDismiss={() => setNote(null)}>
              {note.text}
            </Banner>
          )}

          {courses === null &&
            (note?.error ? (
              <Button icon="refresh" variant="secondary" onClick={refresh}>
                Retry loading courses
              </Button>
            ) : (
              <LoadingState label="Loading courses…" />
            ))}

          <div className="course-library-list">
            <div className="course-library-cards">
              {empty && (
                <div className="empty-library">
                  <h3>No created courses yet</h3>
                  <p>
                    Click <strong>Create course</strong> to author a course manually or with Pi in
                    AI mode, or ask Pi in chat to create a course for you.
                  </p>
                  <Button icon="plus" disabled={busy} onClick={() => void handleCreateCourse()}>
                    Create course
                  </Button>
                </div>
              )}

              {courses !== null && allCourses.length > 0 && visibleCourses.length === 0 && (
                <div className="empty-library">
                  <h3>No courses matching “{query.trim()}”</h3>
                  <Button icon="book" variant="secondary" onClick={() => setQuery('')}>
                    Show all courses
                  </Button>
                </div>
              )}

              {visibleCourses.map((course) =>
                course.error ? (
                  <div key={course.courseId} className="course-card broken">
                    <div className="course-card-content">
                      <h3 title={course.title}>{course.title}</h3>
                      <p>This course could not be loaded: {course.error}</p>
                    </div>
                  </div>
                ) : (
                  <div
                    key={course.courseId}
                    role="button"
                    tabIndex={0}
                    className="course-card"
                    onClick={() => navigate({ name: 'overview', courseId: course.courseId })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        navigate({ name: 'overview', courseId: course.courseId })
                      }
                    }}
                  >
                    <CourseCardMedia coverUrl={course.coverUrl} tags={course.tags} />
                    <div className="course-card-content">
                      <div className="course-card-top-row">
                        <h3 title={course.title}>{course.title}</h3>
                        <Button
                          icon="edit"
                          variant="ghost"
                          size="sm"
                          className="course-card-edit-btn"
                          onClick={(e) => {
                            e.stopPropagation()
                            navigate({
                              name: 'editor',
                              courseId: course.courseId,
                              from: 'library'
                            })
                          }}
                        >
                          Edit
                        </Button>
                      </div>
                      <div className="meta course-card-meta">
                        {course.subject ? `${course.subject} · ` : ''}
                        {course.difficulty ?? 'beginner'} · {course.lessonCount} lessons
                        {course.projectCount ? ` · ${course.projectCount} projects` : ''}
                        {course.estimated_hours ? ` · ~${course.estimated_hours}h` : ''}
                        {course.author ? ` · ${course.author}` : ''}
                      </div>
                      <div className="course-card-origin">
                        <Badge>Created</Badge>
                        {course.version && <Badge mono>v{course.version}</Badge>}
                        {course.hasUnsavedDraft && <Badge tone="warn">Unsaved draft</Badge>}
                      </div>
                      {course.description && (
                        <Html
                          as="p"
                          className="course-card-description"
                          inline
                          source={course.description}
                        />
                      )}
                    </div>
                  </div>
                )
              )}
            </div>

            <div className="library-add-rail">
              <div className="library-add-sticky">
                <IconButton
                  icon="plus"
                  iconSize={16}
                  pill
                  className="library-add-button"
                  disabled={busy}
                  aria-label="Create course"
                  tooltip="Create course"
                  onClick={() => void handleCreateCourse()}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
