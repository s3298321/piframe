import type { JSX } from 'react'
import { Badge, Icon, IconButton, Switch } from '@piframe/ui/react'
import type {
  OrganizerPurpose,
  OrganizerStrategicGoal,
  OrganizerTactical
} from '../../shared/types'

export type PurposeFilter = 'all' | 'standalone' | string

export interface HierarchyStripProps {
  purposes: OrganizerPurpose[]
  goals: OrganizerStrategicGoal[]
  tacticals: OrganizerTactical[]
  purposeFilter: PurposeFilter
  goalFilter: string | null
  showArchived: boolean
  onSelectPurposeFilter: (next: PurposeFilter) => void
  onSelectGoalFilter: (goalId: string | null) => void
  onToggleShowArchived: (next: boolean) => void
  onOpenPurpose: (purposeId: string) => void
  onOpenGoal: (goalId: string) => void
}

export function HierarchyStrip({
  purposes,
  goals,
  tacticals,
  purposeFilter,
  goalFilter,
  showArchived,
  onSelectPurposeFilter,
  onSelectGoalFilter,
  onToggleShowArchived,
  onOpenPurpose,
  onOpenGoal
}: HierarchyStripProps): JSX.Element {
  const progressByGoal = new Map<string, { done: number; total: number }>()
  for (const tactical of tacticals) {
    if (!tactical.strategicGoalId) continue
    const current = progressByGoal.get(tactical.strategicGoalId) ?? { done: 0, total: 0 }
    current.total += 1
    if (tactical.state === 'done') current.done += 1
    progressByGoal.set(tactical.strategicGoalId, current)
  }

  const goalsInPurpose =
    purposeFilter === 'all'
      ? goals
      : purposeFilter === 'standalone'
        ? []
        : goals.filter((goal) => goal.purposeId === purposeFilter)

  const hasArchivedGoals =
    goalsInPurpose.some((goal) => goal.status === 'archived') ||
    (showArchived && goals.some((goal) => goal.status === 'archived'))

  const visibleGoals = showArchived
    ? goalsInPurpose
    : goalsInPurpose.filter((goal) => goal.status !== 'archived')

  return (
    <div className="org-hierarchy">
      <div className="org-purpose-row" role="navigation" aria-label="Purposes">
        <span className="org-strip-label">Purposes</span>
        <div className="org-purpose-pills">
          <div className={`org-purpose-pill${purposeFilter === 'all' ? ' is-active' : ''}`}>
            <button
              type="button"
              className="org-purpose-filter-btn"
              aria-pressed={purposeFilter === 'all'}
              onClick={() => onSelectPurposeFilter('all')}
            >
              All
            </button>
          </div>

          {purposes.map((purpose) => {
            const active = purposeFilter === purpose.id
            return (
              <div
                key={purpose.id}
                className={`org-purpose-pill org-purpose-pill--with-open${active ? ' is-active' : ''}`}
              >
                <button
                  type="button"
                  className="org-purpose-filter-btn"
                  aria-pressed={active}
                  onClick={() => onSelectPurposeFilter(active ? 'all' : purpose.id)}
                >
                  {purpose.private && <Icon name="lock" size={12} />}
                  <span>{purpose.title}</span>
                </button>
                <IconButton
                  icon="diagonalArrow"
                  iconSize={12}
                  size="sm"
                  className="org-purpose-open-btn"
                  aria-label={`Open ${purpose.title}`}
                  onClick={() => onOpenPurpose(purpose.id)}
                />
              </div>
            )
          })}

          <div className={`org-purpose-pill${purposeFilter === 'standalone' ? ' is-active' : ''}`}>
            <button
              type="button"
              className="org-purpose-filter-btn"
              aria-pressed={purposeFilter === 'standalone'}
              onClick={() => onSelectPurposeFilter('standalone')}
            >
              Standalone
            </button>
          </div>
        </div>
      </div>

      {purposeFilter !== 'standalone' && (
        <div className="org-goals-row" role="navigation" aria-label="Strategic goals">
          <div className="org-goals-row-head">
            <span className="org-strip-label">Strategic Goals</span>
            {hasArchivedGoals && (
              <div className="org-archived-toggle">
                <span>Show archived</span>
                <Switch
                  checked={showArchived}
                  aria-label="Show archived"
                  onCheckedChange={onToggleShowArchived}
                />
              </div>
            )}
          </div>

          {visibleGoals.length === 0 ? (
            <div className="org-goals-empty">No strategic goals in this view.</div>
          ) : (
            <div className="org-goals-scroll">
              {visibleGoals.map((goal) => {
                const active = goalFilter === goal.id
                const progress = progressByGoal.get(goal.id) ?? { done: 0, total: 0 }
                return (
                  <div
                    key={goal.id}
                    className={`org-goal-card${active ? ' is-active' : ''}${goal.status === 'archived' ? ' is-archived' : ''}`}
                  >
                    <button
                      type="button"
                      className="org-goal-filter-btn"
                      aria-pressed={active}
                      onClick={() => onSelectGoalFilter(active ? null : goal.id)}
                    >
                      <div className="org-goal-title-row">
                        {goal.private && <Icon name="lock" size={12} />}
                        <span className="org-goal-title">{goal.title}</span>
                      </div>
                      <div className="org-goal-meta">
                        <span className="org-goal-progress">
                          {progress.done}/{progress.total}
                        </span>
                        {goal.targetDate && <span>{goal.targetDate}</span>}
                        {goal.status === 'archived' && <Badge variant="tag">Archived</Badge>}
                      </div>
                    </button>
                    <IconButton
                      icon="diagonalArrow"
                      iconSize={12}
                      size="sm"
                      className="org-goal-open-btn"
                      aria-label={`Open ${goal.title}`}
                      onClick={() => onOpenGoal(goal.id)}
                    />
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
