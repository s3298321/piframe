import type { JSX } from 'react'
import { Icon } from '@piframe/ui/react'
import { lessonKey } from '../../core/manifest'
import type { CourseProgress, CourseView } from '../../shared/types'
import type { Screen } from '../routes'
import CompletionMark from './CompletionMark'

export function CourseSidebar({
  course,
  progress,
  current,
  navigate
}: {
  course: CourseView
  progress: CourseProgress
  current: { moduleId?: string; lessonId?: string; notebook?: boolean }
  navigate: (screen: Screen) => void
}): JSX.Element {
  const done = new Set(progress.completedLessons)

  return (
    <nav className="sidebar scroll" aria-label="Course contents">
      <div className="course-title">
        <a
          role="button"
          tabIndex={0}
          onClick={() => navigate({ name: 'course', courseId: course.courseId })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              navigate({ name: 'course', courseId: course.courseId })
            }
          }}
        >
          {course.title}
        </a>
      </div>

      {course.hasNotebook && (
        <div className="sidebar-notebook">
          <button
            type="button"
            className={`sidebar-notebook-link${current.notebook ? ' current' : ''}`}
            aria-current={current.notebook ? 'page' : undefined}
            onClick={() => navigate({ name: 'notebook', courseId: course.courseId })}
          >
            <span className="check">
              <Icon name="notebook" />
            </span>
            <span>Python notebook</span>
          </button>
        </div>
      )}

      {course.modules.map((mod) => (
        <div key={mod.slug}>
          <div className="module-title">{mod.title}</div>
          <ol>
            {mod.type === 'project' ? (
              <li>
                <a
                  role="button"
                  tabIndex={0}
                  className={current.moduleId === mod.slug ? 'current' : undefined}
                  onClick={() =>
                    navigate({ name: 'project', courseId: course.courseId, moduleId: mod.slug })
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      navigate({ name: 'project', courseId: course.courseId, moduleId: mod.slug })
                    }
                  }}
                >
                  <CompletionMark done={!!progress.projects?.[mod.slug]?.completedAt} project />
                  <span>Project workspace</span>
                </a>
              </li>
            ) : (
              mod.lessons.map((lesson) => {
                const isCurrent =
                  current.moduleId === mod.slug && current.lessonId === lesson.slug
                return (
                  <li key={lesson.slug}>
                    <a
                      role="button"
                      tabIndex={0}
                      className={isCurrent ? 'current' : undefined}
                      onClick={() =>
                        navigate({
                          name: 'lesson',
                          courseId: course.courseId,
                          moduleId: mod.slug,
                          lessonId: lesson.slug
                        })
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          navigate({
                            name: 'lesson',
                            courseId: course.courseId,
                            moduleId: mod.slug,
                            lessonId: lesson.slug
                          })
                        }
                      }}
                    >
                      <CompletionMark done={done.has(lessonKey(mod.slug, lesson.slug))} />
                      <span>{lesson.title}</span>
                    </a>
                  </li>
                )
              })
            )}
          </ol>
        </div>
      ))}
    </nav>
  )
}
