import { useState, type JSX } from 'react'
import { Badge, Icon, IconButton, type IconName } from '@piframe/ui/react'
import type {
  OrganizerLockedNames,
  OrganizerStrategicGoal,
  OrganizerTactical,
  TacticalAssociation,
  TacticalState
} from '../../shared/types'

export const KANBAN_COLUMNS: readonly { state: TacticalState; label: string }[] = [
  { state: 'requires_action', label: 'Requires action' },
  { state: 'requires_routine', label: 'Requires routine' },
  { state: 'waiting', label: 'Waiting' },
  { state: 'benched', label: 'Benched' },
  { state: 'done', label: 'Done' }
] as const

export function getAssociationIcon(assoc: Pick<TacticalAssociation, 'source' | 'kind'>): IconName {
  if (assoc.source === 'filesystem') {
    return assoc.kind === 'folder' ? 'folder' : 'file'
  }
  if (
    assoc.source === 'opencourse' ||
    assoc.kind === 'course' ||
    assoc.kind === 'document' ||
    assoc.kind === 'lesson'
  ) {
    return 'book'
  }
  return 'connect'
}

export interface KanbanBoardProps {
  tacticals: OrganizerTactical[]
  goals: OrganizerStrategicGoal[]
  lockedNameById: OrganizerLockedNames
  onOpenTactical: (tacticalId: string) => void
  onMoveTactical: (tacticalId: string, nextState: TacticalState) => Promise<boolean | void> | boolean | void
  onQuickCreate: (state: TacticalState) => void
  onOpenAssociation: (assoc: TacticalAssociation) => void
}

export function KanbanBoard({
  tacticals,
  goals,
  lockedNameById,
  onOpenTactical,
  onMoveTactical,
  onQuickCreate,
  onOpenAssociation
}: KanbanBoardProps): JSX.Element {
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropState, setDropState] = useState<TacticalState | null>(null)

  const goalById = new Map<string, OrganizerStrategicGoal>()
  for (const goal of goals) {
    goalById.set(goal.id, goal)
  }

  const renderGoalBadge = (tactical: OrganizerTactical): JSX.Element => {
    if (!tactical.strategicGoalId) {
      return <Badge variant="tag">Standalone</Badge>
    }
    const unlockedGoal = goalById.get(tactical.strategicGoalId)
    if (unlockedGoal) {
      return (
        <Badge variant="tag" title={unlockedGoal.title}>
          <span className="org-card-badge-inner">
            {unlockedGoal.private && <Icon name="lock" size={11} />}
            <span>{unlockedGoal.title}</span>
          </span>
        </Badge>
      )
    }
    const lockedTitle = lockedNameById.goals[tactical.strategicGoalId]
    return (
      <Badge variant="tag" title={lockedTitle ?? 'Private goal'}>
        <span className="org-card-badge-inner">
          <Icon name="lock" size={11} />
          <span>{lockedTitle ?? 'Private goal'}</span>
        </span>
      </Badge>
    )
  }

  return (
    <div className="org-board-wrap">
      <div className="org-board">
        {KANBAN_COLUMNS.map((column) => {
          const cards = tacticals.filter((t) => t.state === column.state)
          const isDropTarget = dropState === column.state

          return (
            <section
              key={column.state}
              className={`org-column${isDropTarget ? ' is-drop-target' : ''}`}
              data-state={column.state}
              onDragOver={(event) => {
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                if (dropState !== column.state) {
                  setDropState(column.state)
                }
              }}
              onDragLeave={(event) => {
                const next = event.relatedTarget as Node | null
                if (next && event.currentTarget.contains(next)) return
                if (dropState === column.state) {
                  setDropState(null)
                }
              }}
              onDrop={(event) => {
                event.preventDefault()
                const id = event.dataTransfer.getData('text/plain') || draggingId
                setDropState(null)
                setDraggingId(null)
                if (!id) return
                const current = tacticals.find((t) => t.id === id)
                if (current && current.state !== column.state) {
                  void onMoveTactical(id, column.state)
                }
              }}
            >
              <header className="org-column-header">
                <div className="org-column-heading">
                  <h2 className="org-column-title">{column.label}</h2>
                  <Badge>{cards.length}</Badge>
                </div>
                <IconButton
                  icon="plus"
                  size="sm"
                  aria-label={`Add tactical to ${column.label}`}
                  onClick={() => onQuickCreate(column.state)}
                />
              </header>

              <div className="org-column-body">
                {cards.length === 0 ? (
                  <div className="org-column-empty">No tacticals</div>
                ) : (
                  cards.map((tactical) => (
                    <article
                      key={tactical.id}
                      className={`org-card${draggingId === tactical.id ? ' is-dragging' : ''}`}
                      draggable
                      data-tactical-id={tactical.id}
                      onDragStart={(event) => {
                        setDraggingId(tactical.id)
                        event.dataTransfer.effectAllowed = 'move'
                        event.dataTransfer.setData('text/plain', tactical.id)
                      }}
                      onDragEnd={() => {
                        setDraggingId(null)
                        setDropState(null)
                      }}
                      onClick={() => onOpenTactical(tactical.id)}
                    >
                      <div className="org-card-top">
                        <button
                          type="button"
                          className="org-card-title-btn"
                          onClick={(event) => {
                            event.stopPropagation()
                            onOpenTactical(tactical.id)
                          }}
                        >
                          {tactical.title}
                        </button>
                        {tactical.private && (
                          <span className="org-card-lock" title="Private">
                            <Icon name="lock" size={12} />
                          </span>
                        )}
                      </div>

                      <div className="org-card-meta">
                        {renderGoalBadge(tactical)}
                        {tactical.targetDate && (
                          <span className="org-card-date">{tactical.targetDate}</span>
                        )}
                      </div>

                      {tactical.associations.length > 0 && (
                        <div className="org-card-assocs">
                          {tactical.associations.map((assoc) => (
                            <button
                              key={assoc.id}
                              type="button"
                              className="org-assoc-chip"
                              title={assoc.reference}
                              onClick={(event) => {
                                event.stopPropagation()
                                onOpenAssociation(assoc)
                              }}
                            >
                              <Icon name={getAssociationIcon(assoc)} size={12} />
                              <span className="org-assoc-chip-label">{assoc.name}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </article>
                  ))
                )}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}
