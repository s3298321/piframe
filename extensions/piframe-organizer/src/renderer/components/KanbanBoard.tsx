import { useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react'
import { Badge, Icon, IconButton, type IconName } from '@piframe/ui/react'
import type {
  OrganizerLockedNames,
  OrganizerStrategicGoal,
  OrganizerTactical,
  TacticalAssociation,
  TacticalState
} from '../../shared/types'
import { computeVisibleAssociationCount, getGoalColorIndex } from '../goal-colors'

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

const ASSOC_GAP_PX = 5
const ASSOC_MORE_WIDTH_PX = 24

function TacticalAssociationRow({
  associations,
  onOpenAssociation
}: {
  associations: TacticalAssociation[]
  onOpenAssociation: (assoc: TacticalAssociation) => void
}): JSX.Element {
  const rowRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLDivElement>(null)
  const [visibleCount, setVisibleCount] = useState(associations.length)

  const recalc = (): void => {
    const row = rowRef.current
    const measure = measureRef.current
    if (!row || !measure) return
    const containerWidth = row.clientWidth
    if (containerWidth <= 0) {
      setVisibleCount(associations.length)
      return
    }
    const items = measure.querySelectorAll<HTMLElement>('[data-assoc-measure-item]')
    const widths: number[] = []
    for (let i = 0; i < items.length; i += 1) {
      widths.push(items[i]!.offsetWidth)
    }
    const moreEl = measure.querySelector<HTMLElement>('[data-assoc-measure-more]')
    const moreWidth = moreEl && moreEl.offsetWidth > 0 ? moreEl.offsetWidth : ASSOC_MORE_WIDTH_PX
    const nextCount = computeVisibleAssociationCount(widths, containerWidth, ASSOC_GAP_PX, moreWidth)
    setVisibleCount((prev) => (prev === nextCount ? prev : nextCount))
  }

  useLayoutEffect(() => {
    setVisibleCount(associations.length)
    recalc()
  }, [associations])

  useEffect(() => {
    const row = rowRef.current
    if (!row || associations.length === 0) return
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      recalc()
    })
    observer.observe(row)
    return () => observer.disconnect()
  }, [associations])

  const shown = associations.slice(0, visibleCount)
  const hidden = associations.slice(visibleCount)

  return (
    <div ref={rowRef} className="org-card-assocs">
      {associations.length > 0 && (
        <div ref={measureRef} className="org-card-assocs-measure" aria-hidden="true">
          {associations.map((assoc) => (
            <span key={assoc.id} className="org-assoc-chip-measure" data-assoc-measure-item="">
              <Icon name={getAssociationIcon(assoc)} size={12} />
              <span className="org-assoc-chip-label">{assoc.name}</span>
            </span>
          ))}
          <span className="org-assoc-more-measure" data-assoc-measure-more="">
            ...
          </span>
        </div>
      )}

      {shown.map((assoc) => (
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

      {hidden.length > 0 && (
        <span
          className="org-assoc-more"
          title={hidden.map((assoc) => assoc.name).join(', ')}
        >
          ...
        </span>
      )}
    </div>
  )
}

export interface KanbanBoardProps {
  tacticals: OrganizerTactical[]
  goals: OrganizerStrategicGoal[]
  goalColorById: ReadonlyMap<string, number>
  lockedNameById: OrganizerLockedNames
  onOpenTactical: (tacticalId: string) => void
  onMoveTactical: (
    tacticalId: string,
    nextState: TacticalState
  ) => Promise<boolean | void> | boolean | void
  onQuickCreate: (state: TacticalState) => void
  onOpenAssociation: (assoc: TacticalAssociation) => void
}

export function KanbanBoard({
  tacticals,
  goals,
  goalColorById,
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

  const renderGoalPill = (tactical: OrganizerTactical): JSX.Element => {
    if (!tactical.strategicGoalId) {
      return <span className="org-goal-pill org-goal-pill--standalone">Standalone</span>
    }
    const colorIdx = getGoalColorIndex(tactical.strategicGoalId, goalColorById)
    const unlockedGoal = goalById.get(tactical.strategicGoalId)
    if (unlockedGoal) {
      return (
        <span
          className="org-goal-pill"
          data-goal-color={String(colorIdx)}
          title={unlockedGoal.title}
        >
          {unlockedGoal.private && <Icon name="lock" size={11} />}
          <span className="org-goal-pill-label">{unlockedGoal.title}</span>
        </span>
      )
    }
    const lockedTitle = lockedNameById.goals[tactical.strategicGoalId]
    return (
      <span
        className="org-goal-pill"
        data-goal-color={String(colorIdx)}
        title={lockedTitle ?? 'Private goal'}
      >
        <Icon name="lock" size={11} />
        <span className="org-goal-pill-label">{lockedTitle ?? 'Private goal'}</span>
      </span>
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
                          title={tactical.title}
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

                      <div className="org-card-date-row">
                        {tactical.targetDate && (
                          <span className="org-card-date">{tactical.targetDate}</span>
                        )}
                      </div>

                      <div className="org-card-goal-row">{renderGoalPill(tactical)}</div>

                      <TacticalAssociationRow
                        associations={tactical.associations}
                        onOpenAssociation={onOpenAssociation}
                      />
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
