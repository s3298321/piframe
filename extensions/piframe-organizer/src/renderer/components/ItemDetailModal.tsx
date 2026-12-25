import { useCallback, useEffect, useRef, useState, type FormEvent, type JSX, type RefObject } from 'react'
import {
  Banner,
  Button,
  ConfirmDialog,
  Icon,
  IconButton,
  Input,
  Menu,
  Select,
  type ConfirmRequest,
  type MenuItem
} from '@piframe/ui/react'
import type {
  AddAssociationInput,
  OrganizerActiveItem,
  OrganizerLockedNames,
  OrganizerPurpose,
  OrganizerStrategicGoal,
  OrganizerTactical,
  StrategicGoalStatus,
  TacticalAssociation,
  TacticalState,
  UpdateGoalInput,
  UpdatePurposeInput,
  UpdateTacticalInput,
  VaultFileLayerStatus
} from '../../shared/types'
import { InlinePlainText } from './InlinePlainText'
import { JournalTimeline } from './JournalTimeline'
import { KANBAN_COLUMNS, getAssociationIcon } from './KanbanBoard'

export interface ItemDetailModalProps {
  hostRef: RefObject<HTMLElement | null>
  activeItem: OrganizerActiveItem
  purposes: OrganizerPurpose[]
  goals: OrganizerStrategicGoal[]
  tacticals: OrganizerTactical[]
  lockedNameById: OrganizerLockedNames
  fileLayerStatus: VaultFileLayerStatus
  notice?: { tone: 'info' | 'warn' | 'err'; text: string } | null
  onDismissNotice?: () => void
  onClose: () => void
  onTogglePrivate: (item: OrganizerActiveItem, nextPrivate: boolean) => Promise<void>
  onDeleteItem: (item: OrganizerActiveItem) => Promise<void>
  onUpdatePurpose: (id: string, patch: UpdatePurposeInput) => Promise<boolean | void>
  onUpdateGoal: (id: string, patch: UpdateGoalInput) => Promise<boolean | void>
  onUpdateTactical: (id: string, patch: UpdateTacticalInput) => Promise<boolean | void>
  onAddJournalEntry: (item: OrganizerActiveItem, text: string) => Promise<boolean | void>
  onUpdateJournalEntry: (
    item: OrganizerActiveItem,
    entryId: string,
    text: string
  ) => Promise<boolean | void>
  onDeleteJournalEntry: (item: OrganizerActiveItem, entryId: string) => Promise<boolean | void>
  onAddAssociation: (tacticalId: string, input: AddAssociationInput) => Promise<boolean | void>
  onRemoveAssociation: (tacticalId: string, associationId: string) => Promise<boolean | void>
  onOpenAssociation: (assoc: TacticalAssociation) => void
}

function normalizeManualPath(raw: string): string {
  return raw.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
}

function basenameOfPath(normalized: string): string {
  const parts = normalized.split('/')
  return parts[parts.length - 1] || normalized
}

export function ItemDetailModal({
  hostRef,
  activeItem,
  purposes,
  goals,
  tacticals,
  lockedNameById,
  fileLayerStatus,
  notice,
  onDismissNotice,
  onClose,
  onTogglePrivate,
  onDeleteItem,
  onUpdatePurpose,
  onUpdateGoal,
  onUpdateTactical,
  onAddJournalEntry,
  onUpdateJournalEntry,
  onDeleteJournalEntry,
  onAddAssociation,
  onRemoveAssociation,
  onOpenAssociation
}: ItemDetailModalProps): JSX.Element | null {
  const [confirmState, setConfirmState] = useState<{
    request: ConfirmRequest
    onConfirm: () => Promise<void> | void
  } | null>(null)
  const [manualPath, setManualPath] = useState('')
  const [togglingPrivate, setTogglingPrivate] = useState(false)
  const editingFieldsRef = useRef(new Set<string>())

  const handleFieldEditingChange = useCallback((field: string, isEditing: boolean): void => {
    if (isEditing) {
      editingFieldsRef.current.add(field)
    } else {
      editingFieldsRef.current.delete(field)
    }
  }, [])

  const requestClose = useCallback((): void => {
    if (editingFieldsRef.current.size > 0) {
      setConfirmState({
        request: {
          title: 'Discard unsaved changes?',
          detail:
            'You are still editing this card. Closing it will discard your unsaved changes.',
          confirmLabel: 'Discard',
          cancelLabel: 'Keep editing',
          danger: true
        },
        onConfirm: () => {
          editingFieldsRef.current.clear()
          onClose()
        }
      })
      return
    }
    onClose()
  }, [onClose])

  useEffect(() => {
    setManualPath('')
    setConfirmState(null)
    editingFieldsRef.current.clear()
  }, [activeItem.kind, activeItem.id])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (event.defaultPrevented) return
      if (confirmState !== null) return
      if (hostRef.current?.closest('[inert], [aria-hidden="true"]')) return
      if (hostRef.current?.querySelector('.org-create-dialog')) return
      event.preventDefault()
      requestClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [hostRef, confirmState, requestClose])

  const purpose =
    activeItem.kind === 'purpose'
      ? purposes.find((p) => p.id === activeItem.id) ?? null
      : null
  const goal =
    activeItem.kind === 'goal' ? goals.find((g) => g.id === activeItem.id) ?? null : null
  const tactical =
    activeItem.kind === 'tactical'
      ? tacticals.find((t) => t.id === activeItem.id) ?? null
      : null

  const currentItem = purpose ?? goal ?? tactical
  if (!currentItem) return null

  const breadcrumb = (() => {
    if (purpose) return 'Organizer / Purpose'
    if (goal) {
      const parentTitle =
        purposes.find((p) => p.id === goal.purposeId)?.title ??
        lockedNameById.purposes[goal.purposeId] ??
        'Private purpose'
      return `Organizer / ${parentTitle} / Strategic Goal`
    }
    if (tactical) {
      if (!tactical.strategicGoalId) return 'Organizer / Standalone / Tactical'
      const parentTitle =
        goals.find((g) => g.id === tactical.strategicGoalId)?.title ??
        lockedNameById.goals[tactical.strategicGoalId] ??
        'Private goal'
      return `Organizer / ${parentTitle} / Tactical`
    }
    return 'Organizer'
  })()

  const handleTogglePrivate = async (): Promise<void> => {
    if (togglingPrivate || !fileLayerStatus.registered) return
    setTogglingPrivate(true)
    try {
      await onTogglePrivate(activeItem, !currentItem.private)
    } finally {
      setTogglingPrivate(false)
    }
  }

  const requestDelete = (): void => {
    const label =
      activeItem.kind === 'purpose'
        ? 'purpose'
        : activeItem.kind === 'goal'
          ? 'strategic goal'
          : 'tactical'
    let detail = `Delete "${currentItem.title}" permanently?`
    if (activeItem.kind === 'goal') {
      detail = `Delete "${currentItem.title}"? Linked tacticals will remain as standalone items.`
    } else if (activeItem.kind === 'purpose') {
      const childGoals = goals.filter((g) => g.purposeId === activeItem.id)
      const childGoalIds = new Set(childGoals.map((g) => g.id))
      const linkedTacticalsCount = tacticals.filter(
        (t) => t.strategicGoalId !== null && childGoalIds.has(t.strategicGoalId)
      ).length
      if (childGoals.length > 0) {
        const goalLabel = childGoals.length === 1 ? 'strategic goal' : 'strategic goals'
        const tacticalClause =
          linkedTacticalsCount > 0
            ? ` and move ${linkedTacticalsCount} linked ${linkedTacticalsCount === 1 ? 'tactical' : 'tacticals'} to Standalone`
            : ''
        detail = `Delete "${currentItem.title}" permanently? This will also delete ${childGoals.length} ${goalLabel}${tacticalClause}.`
      }
    }
    setConfirmState({
      request: {
        title: `Delete ${label}?`,
        detail,
        confirmLabel: 'Delete',
        cancelLabel: 'Cancel',
        confirmIcon: 'trash',
        danger: true
      },
      onConfirm: async () => {
        await onDeleteItem(activeItem)
      }
    })
  }

  const handleGoalStatusChange = (nextStatus: StrategicGoalStatus): void => {
    if (!goal || nextStatus === goal.status) return
    if (nextStatus === 'archived') {
      const openCount = tacticals.filter(
        (t) => t.strategicGoalId === goal.id && t.state !== 'done'
      ).length
      if (openCount > 0) {
        setConfirmState({
          request: {
            title: 'Archive strategic goal?',
            detail: `Archiving "${goal.title}" will hide ${openCount} open tactical${openCount === 1 ? '' : 's'} until Show archived is turned on.`,
            confirmLabel: 'Archive',
            cancelLabel: 'Cancel',
            confirmIcon: 'archive',
            danger: false
          },
          onConfirm: async () => {
            await onUpdateGoal(goal.id, { status: 'archived' })
          }
        })
        return
      }
    }
    void onUpdateGoal(goal.id, { status: nextStatus })
  }

  const handleAttachPath = (event: FormEvent): void => {
    event.preventDefault()
    if (!tactical) return
    const trimmed = manualPath.trim()
    if (!trimmed) return
    const isFolder = trimmed.endsWith('/')
    const normalized = normalizeManualPath(trimmed)
    if (!normalized) return
    void onAddAssociation(tactical.id, {
      source: 'filesystem',
      kind: isFolder ? 'folder' : 'file',
      name: basenameOfPath(normalized),
      reference: normalized
    })
    setManualPath('')
  }

  const goalStats = goal
    ? (() => {
        const linked = tacticals.filter((t) => t.strategicGoalId === goal.id)
        const done = linked.filter((t) => t.state === 'done').length
        return { done, total: linked.length }
      })()
    : null

  const purposeStats = purpose
    ? (() => {
        const linked = goals.filter((g) => g.purposeId === purpose.id)
        const activeCount = linked.filter((g) => g.status === 'active').length
        const archivedCount = linked.length - activeCount
        return { total: linked.length, activeCount, archivedCount }
      })()
    : null

  const moreMenuItems: MenuItem[] = [
    {
      id: 'toggle-private',
      label: currentItem.private ? 'Make Non-Private' : 'Make Private',
      icon: <Icon name={currentItem.private ? 'unlock' : 'lock'} size={14} />,
      disabled: !fileLayerStatus.registered || togglingPrivate,
      onSelect: () => {
        void handleTogglePrivate()
      }
    },
    {
      id: 'delete',
      label: 'Delete',
      icon: <Icon name="trash" size={14} />,
      danger: true,
      separatorBefore: true,
      onSelect: requestDelete
    }
  ]

  return (
    <div
      className="org-modal-backdrop"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          event.preventDefault()
          requestClose()
        }
      }}
    >
      <div
        className="org-detail-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={currentItem.title}
      >
        <div className="org-detail-topbar">
          <div className="org-detail-breadcrumb">{breadcrumb}</div>
          <div className="org-detail-topbar-actions">
            <IconButton
              icon="close"
              size="sm"
              aria-label="Close"
              onClick={requestClose}
            />
          </div>
        </div>

        <div className="org-detail-body">
          {notice && (
            <Banner tone={notice.tone} onDismiss={onDismissNotice}>
              {notice.text}
            </Banner>
          )}
          <div className="org-detail-title-row">
            {currentItem.private && <Icon name="lock" size={16} />}
            <div style={{ flex: '1 1 auto', minWidth: 0 }}>
              <InlinePlainText
                value={currentItem.title}
                ariaLabel="Title"
                singleLine
                className="org-detail-title-text"
                inputClassName="org-detail-title-input"
                onSave={(next) => {
                  if (purpose) return onUpdatePurpose(purpose.id, { title: next })
                  if (goal) return onUpdateGoal(goal.id, { title: next })
                  if (tactical) return onUpdateTactical(tactical.id, { title: next })
                }}
              />
            </div>
            <Menu
              label={<Icon name="moreHorizontal" size={16} />}
              ariaLabel="More actions"
              title="More actions"
              className="org-detail-more-trigger"
              align="right"
              showCaret={false}
              resetKey={`${activeItem.kind}:${activeItem.id}`}
              items={moreMenuItems}
            />
          </div>

          {/* Properties Grid */}
          <div className="org-prop-grid">
            {tactical && (
              <>
                <span className="org-prop-label">State</span>
                <div className="org-prop-value">
                  <Select
                    controlSize="sm"
                    aria-label="State"
                    value={tactical.state}
                    onChange={(event) =>
                      void onUpdateTactical(tactical.id, {
                        state: event.target.value as TacticalState
                      })
                    }
                  >
                    {KANBAN_COLUMNS.map((col) => (
                      <option key={col.state} value={col.state}>
                        {col.label}
                      </option>
                    ))}
                  </Select>
                </div>

                <span className="org-prop-label">Strategic Goal</span>
                <div className="org-prop-value">
                  <Select
                    controlSize="sm"
                    aria-label="Strategic Goal"
                    value={tactical.strategicGoalId ?? ''}
                    onChange={(event) =>
                      void onUpdateTactical(tactical.id, {
                        strategicGoalId: event.target.value || null
                      })
                    }
                  >
                    <option value="">Standalone</option>
                    {goals.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.title}
                        {g.status === 'archived' ? ' (archived)' : ''}
                      </option>
                    ))}
                    {tactical.strategicGoalId &&
                      !goals.some((g) => g.id === tactical.strategicGoalId) && (
                        <option value={tactical.strategicGoalId}>
                          {lockedNameById.goals[tactical.strategicGoalId] ?? 'Private goal'}
                        </option>
                      )}
                  </Select>
                </div>

                <span className="org-prop-label">Target Date</span>
                <div className="org-prop-value">
                  <Input
                    type="date"
                    controlSize="sm"
                    aria-label="Target Date"
                    value={tactical.targetDate ?? ''}
                    onChange={(event) =>
                      void onUpdateTactical(tactical.id, {
                        targetDate: event.target.value || null
                      })
                    }
                  />
                </div>
              </>
            )}

            {goal && (
              <>
                <span className="org-prop-label">Purpose</span>
                <div className="org-prop-value">
                  <Select
                    controlSize="sm"
                    aria-label="Purpose"
                    value={goal.purposeId}
                    onChange={(event) =>
                      void onUpdateGoal(goal.id, { purposeId: event.target.value })
                    }
                  >
                    {purposes.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                    {!purposes.some((p) => p.id === goal.purposeId) && (
                      <option value={goal.purposeId}>
                        {lockedNameById.purposes[goal.purposeId] ?? 'Private purpose'}
                      </option>
                    )}
                  </Select>
                </div>

                <span className="org-prop-label">Status</span>
                <div className="org-prop-value">
                  <Select
                    controlSize="sm"
                    aria-label="Status"
                    value={goal.status}
                    onChange={(event) =>
                      handleGoalStatusChange(event.target.value as StrategicGoalStatus)
                    }
                  >
                    <option value="active">Active</option>
                    <option value="archived">Archived</option>
                  </Select>
                </div>

                <span className="org-prop-label">Target Date</span>
                <div className="org-prop-value">
                  <Input
                    type="date"
                    controlSize="sm"
                    aria-label="Target Date"
                    value={goal.targetDate ?? ''}
                    onChange={(event) =>
                      void onUpdateGoal(goal.id, {
                        targetDate: event.target.value || null
                      })
                    }
                  />
                </div>

                <span className="org-prop-label">Progress</span>
                <div className="org-prop-value">
                  <span>
                    {goalStats?.done ?? 0}/{goalStats?.total ?? 0} tacticals done
                  </span>
                </div>
              </>
            )}

            {purpose && (
              <>
                <span className="org-prop-label">Strategic Goals</span>
                <div className="org-prop-value">
                  <span>
                    {purposeStats?.total ?? 0} total ({purposeStats?.activeCount ?? 0} active,{' '}
                    {purposeStats?.archivedCount ?? 0} archived)
                  </span>
                </div>
              </>
            )}
          </div>

          {/* Plain-text Body Fields */}
          {purpose && (
            <section className="org-section" data-field="definition">
              <div className="org-section-label">Definition</div>
              <InlinePlainText
                key={`purpose-definition:${purpose.id}`}
                value={purpose.definition}
                placeholder="Click to describe this purpose..."
                ariaLabel="Definition"
                rows={4}
                onEditingChange={(editing) => handleFieldEditingChange('definition', editing)}
                onSave={(next) => onUpdatePurpose(purpose.id, { definition: next })}
              />
            </section>
          )}

          {goal && (
            <>
              <section className="org-section" data-field="definition">
                <div className="org-section-label">Definition</div>
                <InlinePlainText
                  key={`goal-definition:${goal.id}`}
                  value={goal.definition}
                  placeholder="Click to define this strategic goal..."
                  ariaLabel="Definition"
                  rows={4}
                  onEditingChange={(editing) => handleFieldEditingChange('definition', editing)}
                  onSave={(next) => onUpdateGoal(goal.id, { definition: next })}
                />
              </section>

              <section className="org-section" data-field="result">
                <div className="org-section-label">Result</div>
                <InlinePlainText
                  key={`goal-result:${goal.id}`}
                  value={goal.result}
                  placeholder="Click to capture expected or actual result..."
                  ariaLabel="Result"
                  rows={3}
                  onEditingChange={(editing) => handleFieldEditingChange('result', editing)}
                  onSave={(next) => onUpdateGoal(goal.id, { result: next })}
                />
              </section>
            </>
          )}

          {tactical && (
            <>
              <section className="org-section" data-field="objective">
                <div className="org-section-label">Objective</div>
                <InlinePlainText
                  key={`tactical-objective:${tactical.id}`}
                  value={tactical.objective}
                  placeholder="Click to describe the objective..."
                  ariaLabel="Objective"
                  rows={3}
                  onEditingChange={(editing) => handleFieldEditingChange('objective', editing)}
                  onSave={(next) => onUpdateTactical(tactical.id, { objective: next })}
                />
              </section>

              <section className="org-section" data-field="result">
                <div className="org-section-label">Result</div>
                <InlinePlainText
                  key={`tactical-result:${tactical.id}`}
                  value={tactical.result}
                  placeholder="Click to capture the result..."
                  ariaLabel="Result"
                  rows={3}
                  onEditingChange={(editing) => handleFieldEditingChange('result', editing)}
                  onSave={(next) => onUpdateTactical(tactical.id, { result: next })}
                />
              </section>

              <section className="org-section" data-field="associations">
                <div className="org-section-label">Associations</div>
                {tactical.associations.length === 0 ? (
                  <div className="org-muted-text">No linked files or resources yet.</div>
                ) : (
                  <div className="org-assoc-list">
                    {tactical.associations.map((assoc) => (
                      <div key={assoc.id} className="org-assoc-row">
                        <button
                          type="button"
                          className="org-assoc-chip"
                          title={assoc.reference}
                          onClick={() => onOpenAssociation(assoc)}
                        >
                          <Icon name={getAssociationIcon(assoc)} size={12} />
                          <span className="org-assoc-chip-label">{assoc.name}</span>
                        </button>
                        <IconButton
                          icon="close"
                          iconSize={11}
                          size="sm"
                          aria-label={`Remove ${assoc.name}`}
                          onClick={() => void onRemoveAssociation(tactical.id, assoc.id)}
                        />
                      </div>
                    ))}
                  </div>
                )}

                <form className="org-assoc-add-form" onSubmit={handleAttachPath}>
                  <Input
                    controlSize="sm"
                    placeholder="Attach vault path (e.g. notes/spec.md)"
                    aria-label="Attach vault path"
                    value={manualPath}
                    onChange={(event) => setManualPath(event.target.value)}
                  />
                  <Button
                    type="submit"
                    variant="secondary"
                    size="sm"
                    icon="plus"
                    disabled={!manualPath.trim()}
                  >
                    Attach
                  </Button>
                </form>
              </section>
            </>
          )}

          {/* Journal */}
          <JournalTimeline
            entries={currentItem.journal}
            onAdd={(text) => onAddJournalEntry(activeItem, text)}
            onUpdate={(entryId, text) => onUpdateJournalEntry(activeItem, entryId, text)}
            onDelete={(entryId) => onDeleteJournalEntry(activeItem, entryId)}
          />
        </div>
      </div>

      {confirmState && (
        <ConfirmDialog
          request={confirmState.request}
          onResult={(confirmed) => {
            const action = confirmState.onConfirm
            setConfirmState(null)
            if (confirmed) {
              void action()
            }
          }}
        />
      )}
    </div>
  )
}
