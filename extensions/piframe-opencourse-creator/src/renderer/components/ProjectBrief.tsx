import type { JSX } from 'react'
import type { ProjectDefinition } from '../../shared/types'
import { Html } from './Html'
import Objectives from './Objectives'

export default function ProjectBrief({ project }: { project: ProjectDefinition }): JSX.Element {
  return (
    <div className="project-brief">
      <Objectives title="Project objectives" objectives={project.objectives} />
      {project.definition && <Html className="prose" source={project.definition} />}
      {project.requirements.length > 0 && (
        <section className="panel">
          <h2>Requirements</h2>
          <ol className="project-requirements">
            {project.requirements.map((req) => (
              <li key={req.nodeId ?? req.id}>
                <Html className="prose" source={req.description} />
              </li>
            ))}
          </ol>
        </section>
      )}
      {project.deliverables.length > 0 && (
        <section className="panel">
          <h2>Deliverables</h2>
          {project.deliverables.map((del) => (
            <div className="project-deliverable" key={del.nodeId ?? del.id}>
              <h3>{del.title || del.id}</h3>
              {del.description && <Html className="prose" source={del.description} />}
              {del.paths && del.paths.length > 0 && (
                <div className="meta">
                  Paths: {del.paths.map((p) => <code key={p}>{p}</code>)}
                </div>
              )}
              {del.acceptance_criteria.length > 0 && (
                <ul>
                  {del.acceptance_criteria.map((c, idx) => (
                    <li key={idx}>
                      <Html as="span" inline source={c} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
