import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type JSX
} from 'react'
import { Badge, ContextMenu, Icon, IconButton, Menu, SearchInput, Switch, type IconName, type MenuItem } from '@piframe/ui/react'
import type {
  OrganizerEntityStatus,
  OrganizerLockedNames,
  OrganizerStrategicGoal,
  OrganizerTactical,
  TacticalAssociation,
  TacticalState
} from '../../shared/types'
import { computeVisibleAssociationCount, getGoalColorIndex } from '../goal-colors'
import { evaluateTacticalActionUrgency, urgencyLabel } from '../tactical-actions'

export const KANBAN_COLUMNS: readonly { state: TacticalState; label: string }[] = [
  { state: 'requires_action', label: 'Requires action' },
  { state: 'action_planned', label: 'Action planned' },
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

/**
 * Case-insensitive substring search across a tactical's title, objective (definition),
 * result, and journal entry texts.
 */
export function matchesTacticalSearch(tactical: OrganizerTactical, query: string): boolean {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return true
  if (tactical.title.toLowerCase().includes(normalized)) return true
  if (tactical.objective.toLowerCase().includes(normalized)) return true
  if (tactical.result.toLowerCase().includes(normalized)) return true
  return tactical.journal.some((entry) => entry.text.toLowerCase().includes(normalized))
}

/**
 * Comparator ordering tacticals within a column by nearest (lowest) target date ascending.
 * Items with a target date come before items without one; ties break deterministically.
 */
export function compareTacticalsByTargetDate(
  a: OrganizerTactical,
  b: OrganizerTactical
): number {
  const aDate = a.targetDate?.trim() || null
  const bDate = b.targetDate?.trim() || null
  if (aDate && bDate && aDate !== bDate) {
    return aDate.localeCompare(bDate)
  }
  if (aDate && !bDate) return -1
  if (!aDate && bDate) return 1
  return (
    a.createdAt.localeCompare(b.createdAt) ||
    a.title.localeCompare(b.title) ||
    a.id.localeCompare(b.id)
  )
}

/**
 * Sorts tacticals within a column by nearest (lowest) target date ascending.
 * Items with a target date come before items without one; ties break deterministically.
 */
export function sortTacticalsByTargetDate(
  tacticals: readonly OrganizerTactical[]
): OrganizerTactical[] {
  return [...tacticals].sort(compareTacticalsByTargetDate)
}

/**
 * Returns the 0-based insertion index where `incoming` will land within an
 * already-sorted `cards` array according to `compareTacticalsByTargetDate`.
 */
export function findTacticalInsertIndex(
  cards: readonly OrganizerTactical[],
  incoming: OrganizerTactical
): number {
  for (let i = 0; i < cards.length; i += 1) {
    if (compareTacticalsByTargetDate(incoming, cards[i]!) < 0) {
      return i
    }
  }
  return cards.length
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

interface KanbanColumnProps {
  column: { state: TacticalState; label: string }
  cards: OrganizerTactical[]
  nowMs: number
  strategicGoalsEnabled: boolean
  isDropTarget: boolean
  draggingId: string | null
  draggingCard: OrganizerTactical | null
  renderGoalPill: (tactical: OrganizerTactical) => JSX.Element
  onDragOverColumn: (state: TacticalState) => void
  onDragLeaveColumn: (state: TacticalState) => void
  onDropOnColumn: (state: TacticalState, droppedId: string | null) => void
  onDragStartCard: (id: string) => void
  onDragEndCard: () => void
  onOpenTactical: (tacticalId: string, originEl?: HTMLElement | null) => void
  onContextMenuTactical: (tacticalId: string, point: { x: number; y: number }) => void
  onQuickCreate: (state: TacticalState, originEl?: HTMLElement | null) => void
  onOpenAssociation: (assoc: TacticalAssociation) => void
}

function KanbanColumn({
  column,
  cards,
  nowMs,
  strategicGoalsEnabled,
  isDropTarget,
  draggingId,
  draggingCard,
  renderGoalPill,
  onDragOverColumn,
  onDragLeaveColumn,
  onDropOnColumn,
  onDragStartCard,
  onDragEndCard,
  onOpenTactical,
  onContextMenuTactical,
  onQuickCreate,
  onOpenAssociation
}: KanbanColumnProps): JSX.Element {
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const input = searchInputRef.current
    if (!input) return
    if (searchOpen) {
      input.focus()
      const end = input.value.length
      try {
        input.setSelectionRange(end, end)
      } catch {
        // Ignore selection errors on unsupported input environments.
      }
    } else if (document.activeElement === input) {
      input.blur()
    }
  }, [searchOpen])

  const trimmedQuery = searchQuery.trim()
  const isFiltering = searchOpen && trimmedQuery.length > 0
  const visibleCards = isFiltering
    ? cards.filter((card) => matchesTacticalSearch(card, trimmedQuery))
    : cards
  const dropInsertIndex =
    isDropTarget && draggingCard && draggingCard.state !== column.state
      ? findTacticalInsertIndex(visibleCards, draggingCard)
      : null

  return (
    <section
      className="org-column"
      data-state={column.state}
      onDragOver={(event) => {
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        onDragOverColumn(column.state)
      }}
      onDragLeave={(event) => {
        const next = event.relatedTarget as Node | null
        if (next && event.currentTarget.contains(next)) return
        onDragLeaveColumn(column.state)
      }}
      onDrop={(event) => {
        event.preventDefault()
        const id = event.dataTransfer.getData('text/plain') || draggingId
        onDropOnColumn(column.state, id || null)
      }}
    >
      <header className="org-column-header">
        <div className="org-column-heading">
          <h2 className="org-column-title">{column.label}</h2>
          <Badge>{visibleCards.length}</Badge>
        </div>
        <div className="org-column-actions">
          <IconButton
            icon="search"
            size="sm"
            active={searchOpen}
            aria-pressed={searchOpen}
            aria-expanded={searchOpen}
            aria-label={`Search ${column.label}`}
            tooltip={searchOpen ? 'Close search' : `Search ${column.label}`}
            onClick={() => setSearchOpen((open) => !open)}
          />
          <IconButton
            icon="plus"
            size="sm"
            aria-label={`Add tactical goal to ${column.label}`}
            onClick={(event) => onQuickCreate(column.state, event.currentTarget)}
          />
        </div>
      </header>

      <div
        className="org-column-search-shell"
        data-open={String(searchOpen)}
        aria-hidden={!searchOpen || undefined}
        inert={!searchOpen || undefined}
      >
        <div className="org-column-search-shell-inner">
          <SearchInput
            ref={searchInputRef}
            value={searchQuery}
            onValueChange={setSearchQuery}
            onClear={() => searchInputRef.current?.focus()}
            placeholder={`Search ${column.label.toLowerCase()}…`}
            aria-label={`Filter ${column.label}`}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                setSearchOpen(false)
              }
            }}
          />
        </div>
      </div>

      <div className="org-column-body">
        {visibleCards.length === 0 ? (
          <>
            {dropInsertIndex === 0 && (
              <div className="org-drop-indicator" data-drop-index={0} aria-hidden="true" />
            )}
            <div className="org-column-empty">
              {isFiltering ? 'No matching tactical goals' : 'No tactical goals'}
            </div>
          </>
        ) : (
          <>
            {visibleCards.map((tactical, index) => {
              const actionUrgency = evaluateTacticalActionUrgency(tactical.actions, nowMs)
              return (
              <Fragment key={tactical.id}>
                {dropInsertIndex === index && (
                  <div
                    className="org-drop-indicator"
                    data-drop-index={index}
                    aria-hidden="true"
                  />
                )}
                <article
                  className={`org-card${draggingId === tactical.id ? ' is-dragging' : ''}${tactical.status === 'archived' ? ' is-archived' : ''}`}
                  draggable
                  data-tactical-id={tactical.id}
                  onDragStart={(event) => {
                    onDragStartCard(tactical.id)
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData('text/plain', tactical.id)
                  }}
                  onDragEnd={onDragEndCard}
                  onClick={(event) => onOpenTactical(tactical.id, event.currentTarget)}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    onContextMenuTactical(tactical.id, { x: event.clientX, y: event.clientY })
                  }}
                >
                  <div className="org-card-top">
                    <button
                      type="button"
                      className="org-card-title-btn"
                      title={tactical.title}
                      onClick={(event) => {
                        event.stopPropagation()
                        onOpenTactical(
                          tactical.id,
                          event.currentTarget.closest<HTMLElement>('.org-card')
                        )
                      }}
                    >
                      {tactical.title}
                    </button>
                    {tactical.private && (
                      <span className="org-card-lock" title="Private">
                        <Icon name="lock" size={12} />
                      </span>
                    )}
                    {actionUrgency !== null && (
                      <span
                        className="org-card-action-dot"
                        data-urgency={actionUrgency}
                        role="img"
                        aria-label={urgencyLabel(actionUrgency)}
                        title={urgencyLabel(actionUrgency)}
                      />
                    )}
                  </div>

                  {(tactical.targetDate || tactical.status === 'archived') && (
                    <div className="org-card-date-row">
                      {tactical.targetDate && (
                        <span className="org-card-date">{tactical.targetDate}</span>
                      )}
                      {tactical.status === 'archived' && <Badge variant="tag">Archived</Badge>}
                    </div>
                  )}

                  {strategicGoalsEnabled && (
                    <div className="org-card-goal-row">{renderGoalPill(tactical)}</div>
                  )}

                  {tactical.associations.length > 0 && (
                    <TacticalAssociationRow
                      associations={tactical.associations}
                      onOpenAssociation={onOpenAssociation}
                    />
                  )}
                </article>
              </Fragment>
              )
            })}
            {dropInsertIndex === visibleCards.length && (
              <div
                className="org-drop-indicator"
                data-drop-index={visibleCards.length}
                aria-hidden="true"
              />
            )}
          </>
        )}
      </div>
    </section>
  )
}

export interface KanbanBoardProps {
  strategicGoalsEnabled: boolean
  tacticals: OrganizerTactical[]
  goals: OrganizerStrategicGoal[]
  goalColorById: ReadonlyMap<string, number>
  lockedNameById: OrganizerLockedNames
  showArchived: boolean
  showArchivedToggle: boolean
  onToggleShowArchived: (next: boolean) => void
  onOpenTactical: (tacticalId: string, originEl?: HTMLElement | null) => void
  onMoveTactical: (
    tacticalId: string,
    nextState: TacticalState
  ) => Promise<boolean | void> | boolean | void
  onSetTacticalStatus: (tacticalId: string, status: OrganizerEntityStatus) => void
  onQuickCreate: (state: TacticalState, originEl?: HTMLElement | null) => void
  onOpenAssociation: (assoc: TacticalAssociation) => void
}

export function KanbanBoard({
  strategicGoalsEnabled,
  tacticals,
  goals,
  goalColorById,
  lockedNameById,
  showArchived,
  showArchivedToggle,
  onToggleShowArchived,
  onOpenTactical,
  onMoveTactical,
  onSetTacticalStatus,
  onQuickCreate,
  onOpenAssociation
}: KanbanBoardProps): JSX.Element {
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropState, setDropState] = useState<TacticalState | null>(null)
  const [nowMs, setNowMs] = useState<number>(() => Date.now())
  const [showBenched, setShowBenched] = useState(false)
  const [showDone, setShowDone] = useState(false)

  useEffect(() => {
    setNowMs(Date.now())
  }, [tacticals])

  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now())
    }, 60_000)
    return () => clearInterval(timer)
  }, [])
  const [contextTarget, setContextTarget] = useState<{
    id: string
    point: { x: number; y: number }
  } | null>(null)

  const goalById = new Map<string, OrganizerStrategicGoal>()
  for (const goal of goals) {
    goalById.set(goal.id, goal)
  }

  const visibleColumns = KANBAN_COLUMNS.filter((col) => {
    if (col.state === 'benched') return showBenched
    if (col.state === 'done') return showDone
    return true
  })

  const benchedCount = tacticals.filter((t) => t.state === 'benched').length
  const doneCount = tacticals.filter((t) => t.state === 'done').length

  const columnMenuItems: MenuItem[] = [
    {
      id: 'show-benched',
      label: 'Show Benched',
      hint: String(benchedCount),
      checked: showBenched,
      checkType: 'checkbox',
      closeOnSelect: false,
      onSelect: () => setShowBenched((prev) => !prev)
    },
    {
      id: 'show-done',
      label: 'Show Done',
      hint: String(doneCount),
      checked: showDone,
      checkType: 'checkbox',
      closeOnSelect: false,
      onSelect: () => setShowDone((prev) => !prev)
    }
  ]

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

  const tacticalContextItems: MenuItem[] = (() => {
    if (!contextTarget) return []
    const target = tacticals.find((t) => t.id === contextTarget.id)
    const isArchived = target?.status === 'archived'
    return [
      {
        id: 'toggle-archive',
        label: isArchived ? 'Unarchive' : 'Archive',
        icon: <Icon name="archive" size={14} />,
        onSelect: () => onSetTacticalStatus(contextTarget.id, isArchived ? 'active' : 'archived')
      }
    ]
  })()

  const draggingCard = draggingId
    ? tacticals.find((t) => t.id === draggingId) ?? null
    : null

  const boardStyle = {
    '--org-col-count': String(visibleColumns.length)
  } as CSSProperties

  return (
    <div className="org-board-wrap">
      <div className="org-board-head">
        <span className="org-strip-label">Tactical Goals</span>
        <div className="org-board-head-actions">
          {showArchivedToggle && (
            <div className="org-archived-toggle">
              <span>Show archived</span>
              <Switch
                checked={showArchived}
                aria-label="Show archived"
                onCheckedChange={onToggleShowArchived}
              />
            </div>
          )}
          <div className="org-board-corner-menu">
            <Menu
              label={<Icon name="moreHorizontal" size={16} />}
              ariaLabel="Column options"
              title="Columns"
              className="org-board-menu-trigger"
              align="right"
              showCaret={false}
              closeOnSelect={false}
              items={columnMenuItems}
            />
          </div>
        </div>
      </div>

      <div className="org-board" style={boardStyle}>
        {visibleColumns.map((column) => (
          <KanbanColumn
            key={column.state}
            column={column}
            cards={sortTacticalsByTargetDate(tacticals.filter((t) => t.state === column.state))}
            nowMs={nowMs}
            strategicGoalsEnabled={strategicGoalsEnabled}
            isDropTarget={dropState === column.state}
            draggingId={draggingId}
            draggingCard={draggingCard}
            renderGoalPill={renderGoalPill}
            onDragOverColumn={(state) => {
              if (dropState !== state) setDropState(state)
            }}
            onDragLeaveColumn={(state) => {
              if (dropState === state) setDropState(null)
            }}
            onDropOnColumn={(state, id) => {
              setDropState(null)
              setDraggingId(null)
              if (!id) return
              const current = tacticals.find((t) => t.id === id)
              if (current && current.state !== state) {
                void onMoveTactical(id, state)
              }
            }}
            onDragStartCard={setDraggingId}
            onDragEndCard={() => {
              setDraggingId(null)
              setDropState(null)
            }}
            onOpenTactical={onOpenTactical}
            onContextMenuTactical={(id, point) => setContextTarget({ id, point })}
            onQuickCreate={onQuickCreate}
            onOpenAssociation={onOpenAssociation}
          />
        ))}
      </div>

      <ContextMenu
        point={contextTarget?.point ?? null}
        items={tacticalContextItems}
        onClose={() => setContextTarget(null)}
      />
    </div>
  )
}
