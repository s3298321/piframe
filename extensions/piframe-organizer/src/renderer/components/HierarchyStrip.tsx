import { useState, type JSX } from 'react'
import { Badge, ContextMenu, Icon, Switch, type MenuItem } from '@piframe/ui/react'
import type {
  OrganizerEntityStatus,
  OrganizerPurpose,
  OrganizerStrategicGoal
} from '../../shared/types'
import { getGoalColorIndex } from '../goal-colors'

export type PurposeFilter = 'all' | 'standalone' | string

export interface HierarchyStripProps {
  purposesEnabled: boolean
  strategicGoalsEnabled: boolean
  purposes: OrganizerPurpose[]
  goals: OrganizerStrategicGoal[]
  goalColorById: ReadonlyMap<string, number>
  purposeFilter: PurposeFilter
  goalFilter: string | null
  showArchived: boolean
  onSelectPurposeFilter: (next: PurposeFilter) => void
  onSelectGoalFilter: (goalId: string | null) => void
  onToggleShowArchived: (next: boolean) => void
  onOpenPurpose: (purposeId: string, originEl?: HTMLElement | null) => void
  onOpenGoal: (goalId: string, originEl?: HTMLElement | null) => void
  onSetPurposeStatus: (purposeId: string, status: OrganizerEntityStatus) => void
  onSetGoalStatus: (goalId: string, status: OrganizerEntityStatus) => void
}

type CardContextTarget =
  | { kind: 'purpose'; id: string; point: { x: number; y: number } }
  | { kind: 'goal'; id: string; point: { x: number; y: number } }

export function HierarchyStrip({
  purposesEnabled,
  strategicGoalsEnabled,
  purposes,
  goals,
  goalColorById,
  purposeFilter,
  goalFilter,
  showArchived,
  onSelectPurposeFilter,
  onSelectGoalFilter,
  onToggleShowArchived,
  onOpenPurpose,
  onOpenGoal,
  onSetPurposeStatus,
  onSetGoalStatus
}: HierarchyStripProps): JSX.Element | null {
  const [contextTarget, setContextTarget] = useState<CardContextTarget | null>(null)

  if (!purposesEnabled && !strategicGoalsEnabled) {
    return null
  }

  const visiblePurposes = showArchived
    ? purposes
    : purposes.filter((purpose) => purpose.status !== 'archived')

  const goalsInPurpose =
    !purposesEnabled || purposeFilter === 'all'
      ? goals
      : purposeFilter === 'standalone'
        ? []
        : goals.filter((goal) => goal.purposeId === purposeFilter)

  const visibleGoals = showArchived
    ? goalsInPurpose
    : goalsInPurpose.filter((goal) => goal.status !== 'archived')

  const contextMenuItems: MenuItem[] = (() => {
    if (!contextTarget) return []
    if (contextTarget.kind === 'purpose') {
      const targetPurpose = purposes.find((p) => p.id === contextTarget.id)
      const isArchived = targetPurpose?.status === 'archived'
      return [
        {
          id: 'use-as-filter',
          label: 'Use as filter',
          checked: purposeFilter === contextTarget.id,
          checkType: 'checkbox',
          onSelect: () =>
            onSelectPurposeFilter(purposeFilter === contextTarget.id ? 'all' : contextTarget.id)
        },
        {
          id: 'toggle-archive',
          label: isArchived ? 'Unarchive' : 'Archive',
          icon: <Icon name="archive" size={14} />,
          separatorBefore: true,
          onSelect: () => onSetPurposeStatus(contextTarget.id, isArchived ? 'active' : 'archived')
        }
      ]
    }
    const targetGoal = goals.find((g) => g.id === contextTarget.id)
    const isArchived = targetGoal?.status === 'archived'
    return [
      {
        id: 'use-as-filter',
        label: 'Use as filter',
        checked: goalFilter === contextTarget.id,
        checkType: 'checkbox',
        onSelect: () =>
          onSelectGoalFilter(goalFilter === contextTarget.id ? null : contextTarget.id)
      },
      {
        id: 'toggle-archive',
        label: isArchived ? 'Unarchive' : 'Archive',
        icon: <Icon name="archive" size={14} />,
        separatorBefore: true,
        onSelect: () => onSetGoalStatus(contextTarget.id, isArchived ? 'active' : 'archived')
      }
    ]
  })()

  const archivedToggle = (
    <div className="org-archived-toggle">
      <span>Show archived</span>
      <Switch
        checked={showArchived}
        aria-label="Show archived"
        onCheckedChange={onToggleShowArchived}
      />
    </div>
  )

  return (
    <div className="org-hierarchy">
      {purposesEnabled && (
        <div className="org-purpose-row" role="navigation" aria-label="Purposes">
          <div className="org-shelf-row-head">
            <div className="org-section-head">
              <span className="org-strip-label">Purposes</span>
              {purposeFilter !== 'all' && (
                <button
                  type="button"
                  className="org-filter-clear-btn"
                  onClick={() => onSelectPurposeFilter('all')}
                >
                  Clear filter
                </button>
              )}
            </div>
            {archivedToggle}
          </div>

          {visiblePurposes.length === 0 ? (
            <div className="org-goals-empty">
              {purposes.length === 0 ? 'No purposes yet.' : 'No purposes in this view.'}
            </div>
          ) : (
            <div className="org-purpose-cards">
              {visiblePurposes.map((purpose) => {
                const active = purposeFilter === purpose.id
                return (
                  <button
                    key={purpose.id}
                    type="button"
                    className={`org-purpose-card${active ? ' is-active' : ''}${purpose.status === 'archived' ? ' is-archived' : ''}`}
                    data-purpose-id={purpose.id}
                    aria-label={`Open ${purpose.title}`}
                    title={purpose.title}
                    onClick={(event) => onOpenPurpose(purpose.id, event.currentTarget)}
                    onContextMenu={(event) => {
                      event.preventDefault()
                      setContextTarget({
                        kind: 'purpose',
                        id: purpose.id,
                        point: { x: event.clientX, y: event.clientY }
                      })
                    }}
                  >
                    <div className="org-purpose-title-row">
                      {purpose.private && <Icon name="lock" size={12} />}
                      <span className="org-purpose-title">{purpose.title}</span>
                    </div>
                    {purpose.status === 'archived' && (
                      <div className="org-purpose-meta">
                        <Badge variant="tag">Archived</Badge>
                      </div>
                    )}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}

      {strategicGoalsEnabled && (!purposesEnabled || purposeFilter !== 'standalone') && (
        <div
          className={`org-goals-row${purposesEnabled ? ' org-goals-row--with-divider' : ''}`}
          role="navigation"
          aria-label="Strategic goals"
        >
          <div className="org-shelf-row-head org-goals-row-head">
            <div className="org-section-head">
              <span className="org-strip-label">Strategic Goals</span>
              {goalFilter !== null && (
                <button
                  type="button"
                  className="org-filter-clear-btn"
                  onClick={() => onSelectGoalFilter(null)}
                >
                  Clear filter
                </button>
              )}
            </div>
            {!purposesEnabled && archivedToggle}
          </div>

          {visibleGoals.length === 0 ? (
            <div className="org-goals-empty">No strategic goals in this view.</div>
          ) : (
            <div className="org-goals-scroll">
              {visibleGoals.map((goal) => {
                const active = goalFilter === goal.id
                const colorIdx = getGoalColorIndex(goal.id, goalColorById)
                return (
                  <button
                    key={goal.id}
                    type="button"
                    className={`org-goal-card${active ? ' is-active' : ''}${goal.status === 'archived' ? ' is-archived' : ''}`}
                    data-goal-id={goal.id}
                    data-goal-color={String(colorIdx)}
                    aria-label={`Open ${goal.title}`}
                    title={goal.title}
                    onClick={(event) => onOpenGoal(goal.id, event.currentTarget)}
                    onContextMenu={(event) => {
                      event.preventDefault()
                      setContextTarget({
                        kind: 'goal',
                        id: goal.id,
                        point: { x: event.clientX, y: event.clientY }
                      })
                    }}
                  >
                    <div className="org-goal-title-row">
                      {goal.private && <Icon name="lock" size={12} />}
                      <span className="org-goal-title">{goal.title}</span>
                    </div>
                    {(goal.targetDate || goal.status === 'archived') && (
                      <div className="org-goal-meta">
                        {goal.targetDate && <span>{goal.targetDate}</span>}
                        {goal.status === 'archived' && <Badge variant="tag">Archived</Badge>}
                      </div>
                    )}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}

      <ContextMenu
        point={contextTarget?.point ?? null}
        items={contextMenuItems}
        onClose={() => setContextTarget(null)}
      />
    </div>
  )
}
