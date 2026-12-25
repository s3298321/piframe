import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import { Badge, Banner, Button, IconButton, LoadingState, SearchInput, Tabs } from '@piframe/ui/react'
import type {
  CourseProgressStatus,
  CourseSummary,
  ExtensionServicesApi,
  ImportResult
} from '../../shared/types'
import {
  AssociateTacticalMenu,
  formatOpenCourseAssociationReference
} from '../components/AssociateTacticalMenu'
import CourseCardMedia from '../components/CourseCardMedia'
import { Html } from '../components/Html'
import { compareLibraryCourses, courseStatus } from '../library-courses'
import type { Screen } from '../routes'
import type { OpenCourseClient } from '../rpc-client'

const statusFilters: { id: CourseProgressStatus; label: string }[] = [
  { id: 'in-progress', label: 'In progress' },
  { id: 'not-started', label: 'Not started' },
  { id: 'completed', label: 'Completed' }
]

function describe(result: ImportResult): string | null {
  switch (result.status) {
    case 'ok':
      return `Imported “${result.title}”.`
    case 'invalid':
      return `That archive isn't a valid course: ${result.message}`
    case 'rejected':
      return `That archive was refused: ${result.message}`
  }
}

export function LibraryView({
  client,
  navigate,
  coursesCount,
  documentsCount,
  onSelectTab,
  onCountChange,
  services
}: {
  client: OpenCourseClient
  navigate: (screen: Screen) => void
  coursesCount?: number
  documentsCount?: number
  onSelectTab: (tab: 'courses' | 'documents') => void
  onCountChange?: (count: number) => void
  services?: ExtensionServicesApi
}): JSX.Element {
  const [courses, setCourses] = useState<CourseSummary[] | null>(null)
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<CourseProgressStatus | null>(null)
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const refresh = useCallback(() => {
    void client
      .listCourses()
      .then((list) => {
        setCourses(list)
        onCountChange?.(list.length)
      })
      .catch((error: Error) =>
        setNote({
          text: `The library could not be loaded. Your data is retained. ${error.message}`,
          error: true
        })
      )
  }, [client, onCountChange])

  useEffect(() => {
    refresh()
    const off = client.onCoursesChanged(refresh)
    window.addEventListener('focus', refresh)
    return () => {
      off()
      window.removeEventListener('focus', refresh)
    }
  }, [client, refresh])

  const handleFile = async (file: File): Promise<void> => {
    setBusy(true)
    setNote(null)
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const result = await client.importCourseBytes(bytes)
      const text = describe(result)
      if (text) setNote({ text, error: result.status !== 'ok' })
      if (result.status === 'ok') refresh()
    } catch (err) {
      setNote({ text: (err as Error).message, error: true })
    } finally {
      setBusy(false)
    }
  }

  const allCourses = courses ?? []
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const visibleCourses = allCourses
    .filter((course) => {
      if (status !== null && courseStatus(course) !== status) return false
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
    .sort(compareLibraryCourses)

  const empty = courses?.length === 0

  return (
    <div className="body">
      <div className="content content-glass scroll courses-library">
        <div className="library">
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip,application/zip"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void handleFile(file)
            }}
          />

          <div className="library-head">
            <div>
              <h1>Your content</h1>
            </div>
          </div>

          <div className="library-search">
            <SearchInput
              surface="card"
              aria-label="Search courses"
              placeholder="Search courses…"
              value={query}
              onValueChange={setQuery}
            />
          </div>

          <div className="course-source-bar">
            <Tabs
              value="courses"
              items={[
                { id: 'courses', label: 'Courses', count: courses !== null ? allCourses.length : coursesCount },
                { id: 'documents', label: 'Documents', count: documentsCount }
              ]}
              onChange={onSelectTab}
              ariaLabel="Your content"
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
                Retry loading library
              </Button>
            ) : (
              <LoadingState label="Loading courses…" />
            ))}

          <div className="course-library-list">
            <div className="course-status-filters" role="group" aria-label="Filter courses by status">
              {statusFilters.map((filter) => (
                <button
                  key={filter.id}
                  type="button"
                  className="course-status-filter"
                  aria-label={filter.label}
                  aria-pressed={status === filter.id}
                  title={
                    status === filter.id
                      ? `${filter.label} · Click to show all courses`
                      : filter.label
                  }
                  disabled={courses === null}
                  onClick={() => setStatus(status === filter.id ? null : filter.id)}
                >
                  <span className={`course-status-circle ${filter.id}`} aria-hidden="true">
                    {filter.id === 'completed' && (
                      <svg viewBox="0 0 16 16">
                        <path d="m4 8 3 3 5-6" />
                      </svg>
                    )}
                  </span>
                </button>
              ))}
            </div>

            <div className="course-library-cards">
              {empty && (
                <div className="empty-library">
                  <h3>No courses yet</h3>
                  <p>
                    Import a <code>.zip</code> course archive to add a local course.
                  </p>
                </div>
              )}

              {courses !== null && allCourses.length > 0 && visibleCourses.length === 0 && (
                <div className="empty-library">
                  <h3>
                    {normalizedQuery
                      ? `No courses matching “${query.trim()}”`
                      : `No ${statusFilters.find((filter) => filter.id === status)?.label.toLowerCase()} courses`}
                  </h3>
                  <Button
                    icon="book"
                    variant="secondary"
                    onClick={() => {
                      setQuery('')
                      setStatus(null)
                    }}
                  >
                    Show all courses
                  </Button>
                </div>
              )}

              {visibleCourses.map((course) =>
                course.error ? (
                  <div key={course.courseId} className="course-card broken">
                    <div className="course-card-content">
                      <div className="course-card-head">
                        <h3 title={course.title}>{course.title}</h3>
                        <AssociateTacticalMenu
                          services={services}
                          kind="course"
                          reference={formatOpenCourseAssociationReference('course', course.courseId)}
                          name={course.title}
                          variant="icon"
                        />
                      </div>
                      <p>This course could not be loaded: {course.error}</p>
                    </div>
                  </div>
                ) : (
                  <div
                    key={course.courseId}
                    role="button"
                    tabIndex={0}
                    className="course-card"
                    onClick={() => navigate({ name: 'course', courseId: course.courseId })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        navigate({ name: 'course', courseId: course.courseId })
                      }
                    }}
                  >
                    <CourseCardMedia coverUrl={course.coverUrl} tags={course.tags} />
                    <div className="course-card-content">
                      <div className="course-card-head">
                        <h3 title={course.title}>{course.title}</h3>
                        <AssociateTacticalMenu
                          services={services}
                          kind="course"
                          reference={formatOpenCourseAssociationReference('course', course.courseId)}
                          name={course.title}
                          variant="icon"
                        />
                      </div>
                      <div className="meta course-card-meta">
                        {course.subject ? `${course.subject} · ` : ''}
                        {course.difficulty ?? 'beginner'} · {course.lessonCount} lessons
                        {course.projectCount ? ` · ${course.projectCount} projects` : ''}
                        {course.estimated_hours ? ` · ~${course.estimated_hours}h` : ''}
                        {course.author ? ` · ${course.author}` : ''}
                      </div>
                      <div className="course-card-origin">
                        <Badge>{course.source === 'created' ? 'Created' : 'Imported'}</Badge>
                        {course.version && <Badge mono>v{course.version}</Badge>}
                      </div>
                      {course.description && (
                        <Html
                          as="p"
                          className="course-card-description"
                          inline
                          source={course.description}
                        />
                      )}
                      <div className="course-card-footer">
                        {course.progressPercent !== undefined && course.progressPercent > 0 && (
                          <div className="card-progress">
                            <div className="progress-bar">
                              <span style={{ width: `${course.progressPercent}%` }} />
                            </div>
                            <span className="meta">{course.progressPercent}%</span>
                          </div>
                        )}
                      </div>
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
                  aria-label={busy ? 'Importing course…' : 'Import course'}
                  tooltip={busy ? 'Importing course…' : 'Import course'}
                  onClick={() => fileInputRef.current?.click()}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
