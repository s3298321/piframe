import { useEffect, useState, type JSX } from 'react'
import { Banner, Button, Select } from '@piframe/ui/react'
import { findProject, itemSiblings } from '../../core/manifest'
import type { CourseProgress, CourseView, ProjectWorkspace } from '../../shared/types'
import { CourseSidebar } from '../components/CourseSidebar'
import { Html } from '../components/Html'
import Objectives from '../components/Objectives'
import { itemRoute, type Screen } from '../routes'
import type { OpenCourseClient } from '../rpc-client'

export function ProjectView({
  courseId,
  moduleId,
  client,
  onRevealInFinder,
  onOpenExternal,
  navigate
}: {
  courseId: string
  moduleId: string
  client: OpenCourseClient
  onRevealInFinder?: (absPath: string) => void | Promise<void>
  onOpenExternal?: (url: string) => Promise<void>
  navigate: (screen: Screen) => void
}): JSX.Element {
  const [course, setCourse] = useState<CourseView | null>(null)
  const [progress, setProgress] = useState<CourseProgress | null>(null)
  const [workspace, setWorkspace] = useState<ProjectWorkspace | null>(null)
  const [editorId, setEditorId] = useState('')
  const [openingEditor, setOpeningEditor] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let alive = true
    setError(null)
    void (async () => {
      try {
        const [nextCourse, opened, nextProgress] = await Promise.all([
          client.getCourse(courseId),
          client.openProject({ courseId, moduleId }),
          client.getProgress(courseId)
        ])
        if (!alive) return
        setCourse(nextCourse)
        setWorkspace(opened)
        setProgress(nextProgress)
        setEditorId(
          opened.editors.some((e) => e.id === opened.preferredEditor)
            ? opened.preferredEditor!
            : (opened.editors[0]?.id ?? '')
        )
      } catch (err) {
        if (alive) setError((err as Error).message)
      }
    })()
    const offCourses = client.onCoursesChanged(() => {
      void client
        .getCourse(courseId)
        .then((nextCourse) => {
          if (!alive) return
          if (!nextCourse || !findProject(nextCourse, moduleId)) {
            navigate({ name: 'library' })
            return
          }
          setCourse(nextCourse)
        })
        .catch(() => undefined)
    })
    return () => {
      alive = false
      offCourses()
    }
  }, [client, courseId, moduleId, attempt, navigate])

  const projectMod = course && findProject(course, moduleId)
  const neighbours = course ? itemSiblings(course, moduleId) : {}
  const completed = Boolean(progress?.projects[moduleId]?.completedAt)

  const openEditor = async (): Promise<void> => {
    setOpeningEditor(true)
    setError(null)
    try {
      await client.openProjectEditor({ courseId, moduleId }, editorId)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setOpeningEditor(false)
    }
  }

  const recreate = async (): Promise<void> => {
    try {
      setWorkspace(await client.openProject({ courseId, moduleId }, true))
      setError(null)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <div className="body project-body">
      {course && progress && (
        <CourseSidebar
          course={course}
          progress={progress}
          current={{ moduleId }}
          navigate={navigate}
        />
      )}

      <div className="content project-brief scroll">
        <div className="content-inner">
          {error && (
            <Banner
              tone="err"
              actions={
                <Button
                  icon="refresh"
                  variant="secondary"
                  size="sm"
                  onClick={() => setAttempt((n) => n + 1)}
                >
                  Retry
                </Button>
              }
            >
              {error}
            </Banner>
          )}

          {!projectMod ? (
            <p className="meta">{error ? 'The project could not be opened.' : 'Loading project…'}</p>
          ) : (
            <>
              <div className="meta">
                Course project
                {projectMod.project.estimated_minutes
                  ? ` · about ${projectMod.project.estimated_minutes} minutes`
                  : ''}
              </div>
              <h1>{projectMod.title}</h1>

              <Objectives
                title="What you will practice"
                objectives={projectMod.project.objectives}
              />

              <Html
                className="project-definition prose"
                lesson
                source={projectMod.project.definition}
                onOpenExternal={onOpenExternal}
              />

              {projectMod.project.requirements.length > 0 && (
                <section className="project-requirements">
                  <h2>Requirements</h2>
                  <ol>
                    {projectMod.project.requirements.map((r) => (
                      <li key={r.nodeId ?? r.id}>
                        <Html
                          className="prose"
                          lesson
                          source={r.description}
                          onOpenExternal={onOpenExternal}
                        />
                      </li>
                    ))}
                  </ol>
                </section>
              )}

              {projectMod.project.deliverables.length > 0 && (
                <section className="project-deliverables">
                  <h2>Deliverables</h2>
                  {projectMod.project.deliverables.map((d) => (
                    <div className="panel" key={d.nodeId ?? d.id}>
                      <h3>
                        <Html
                          as="span"
                          inline
                          lesson
                          source={d.title}
                          onOpenExternal={onOpenExternal}
                        />
                      </h3>
                      <Html
                        className="prose"
                        lesson
                        source={d.description}
                        onOpenExternal={onOpenExternal}
                      />
                      {!!d.paths?.length && (
                        <div className="project-paths">
                          {d.paths.map((p) => (
                            <code key={p}>{p}</code>
                          ))}
                        </div>
                      )}
                      <ul>
                        {d.acceptance_criteria.map((c, idx) => (
                          <li key={idx}>
                            <Html
                              className="prose"
                              lesson
                              source={c}
                              onOpenExternal={onOpenExternal}
                            />
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </section>
              )}

              <section className="project-location panel">
                <h2>Your workspace</h2>
                {workspace ? (
                  <>
                    <code className="project-directory">{workspace.directory}</code>
                    {workspace.missing ? (
                      <>
                        <p>
                          The project folder is missing. Recreate it to start again from the course
                          files.
                        </p>
                        <Button icon="refresh" variant="primary" onClick={() => void recreate()}>
                          Recreate workspace
                        </Button>
                      </>
                    ) : (
                      <>
                        <div className="project-editor-actions">
                          {!!workspace.editors.length && (
                            <>
                              <Select
                                autoWidth
                                className="project-editor-select"
                                aria-label="Project editor"
                                value={editorId}
                                onChange={(e) => setEditorId(e.target.value)}
                              >
                                {workspace.editors.map((ed) => (
                                  <option key={ed.id} value={ed.id}>
                                    {ed.label}
                                  </option>
                                ))}
                              </Select>
                              <Button
                                icon="terminal"
                                variant="primary"
                                disabled={openingEditor || !editorId}
                                onClick={() => void openEditor()}
                              >
                                {openingEditor
                                  ? 'Opening'
                                  : `Open in ${workspace.editors.find((e) => e.id === editorId)?.label ?? 'editor'}`}
                              </Button>
                            </>
                          )}
                          {onRevealInFinder && (
                            <Button
                              icon="folder"
                              variant="secondary"
                              onClick={() =>
                                void Promise.resolve(onRevealInFinder(workspace.directory)).catch(
                                  (err: Error) => setError(err.message)
                                )
                              }
                            >
                              Reveal in Finder
                            </Button>
                          )}
                          <Button
                            icon="refresh"
                            variant="secondary"
                            onClick={() => void recreate()}
                          >
                            Recreate workspace
                          </Button>
                        </div>
                        {!workspace.editors.length && (
                          <p className="meta">
                            Install Zed, Visual Studio Code, Cursor or Sublime Text to open the
                            folder directly.
                          </p>
                        )}
                      </>
                    )}
                  </>
                ) : (
                  <p className="meta">Creating your workspace…</p>
                )}
              </section>

              <div className="project-review-actions">
                <Button
                  icon="check"
                  variant={completed ? 'secondary' : 'primary'}
                  onClick={() =>
                    void client
                      .setProjectDone({ courseId, moduleId }, !completed)
                      .then(setProgress)
                      .catch((err: Error) => setError(err.message))
                  }
                >
                  {completed ? 'Project completed · Reopen' : 'Mark project complete'}
                </Button>
              </div>

              <div className="lesson-nav">
                {neighbours.prev ? (
                  <Button
                    icon="left"
                    variant="secondary"
                    onClick={() => navigate(itemRoute(courseId, neighbours.prev!))}
                  >
                    {neighbours.prev.title}
                  </Button>
                ) : (
                  <span />
                )}
                <span className="spacer" />
                {neighbours.next && (
                  <Button
                    icon="right"
                    variant="primary"
                    onClick={() => navigate(itemRoute(courseId, neighbours.next!))}
                  >
                    {neighbours.next.title}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
