import { useCallback, useEffect, useRef, useState, type JSX, type RefObject } from 'react'
import {
  Banner,
  ConfirmDialog,
  DatePicker,
  Icon,
  IconButton,
  Menu,
  Select,
  type ConfirmRequest,
  type MenuItem
} from '@piframe/ui/react'
import type {
  AddAssociationInput,
  AddTacticalActionInput,
  AssociationRepertoireItem,
  AssociationSourceDescriptor,
  JournalEntry,
  OrganizerActiveItem,
  OrganizerEntityStatus,
  OrganizerLockedNames,
  OrganizerPrivacyStatus,
  OrganizerPurpose,
  OrganizerStrategicGoal,
  OrganizerTactical,
  TacticalAssociation,
  TacticalState,
  UpdateGoalInput,
  UpdatePurposeInput,
  UpdateTacticalActionInput,
  UpdateTacticalInput
} from '../../shared/types'
import { ActionsSection } from './ActionsSection'
import { AssociationPicker } from './AssociationPicker'
import { InlinePlainText } from './InlinePlainText'
import { JournalEditor, JournalHistory } from './JournalTimeline'
import { KANBAN_COLUMNS } from './KanbanBoard'
import { usePopupOriginMotion, type PopupOrigin } from '../popup-motion'

export interface ItemDetailModalProps {
  hostRef: RefObject<HTMLElement | null>
  activeItem: OrganizerActiveItem
  openKey?: string
  origin?: PopupOrigin | null
  purposesEnabled: boolean
  strategicGoalsEnabled: boolean
  purposes: OrganizerPurpose[]
  goals: OrganizerStrategicGoal[]
  tacticals: OrganizerTactical[]
  lockedNameById: OrganizerLockedNames
  privacyStatus: OrganizerPrivacyStatus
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
  onAddAction: (tacticalId: string, input: AddTacticalActionInput) => Promise<boolean | void>
  onUpdateAction: (
    tacticalId: string,
    actionId: string,
    patch: UpdateTacticalActionInput
  ) => Promise<boolean | void>
  onDeleteAction: (tacticalId: string, actionId: string) => Promise<boolean | void>
  listAssociationSources: () => Promise<AssociationSourceDescriptor[]>
  listAssociationRepertoire: (source: string) => Promise<AssociationRepertoireItem[]>
  onAssociationSourcesChanged?: (handler: () => void) => () => void
  onOpenAssociation: (assoc: TacticalAssociation) => void
}

export function ItemDetailModal({
  hostRef,
  activeItem,
  openKey,
  origin,
  purposesEnabled,
  strategicGoalsEnabled,
  purposes,
  goals,
  tacticals,
  lockedNameById,
  privacyStatus,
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
  onAddAction,
  onUpdateAction,
  onDeleteAction,
  listAssociationSources,
  listAssociationRepertoire,
  onAssociationSourcesChanged,
  onOpenAssociation
}: ItemDetailModalProps): JSX.Element | null {
  const [confirmState, setConfirmState] = useState<{
    request: ConfirmRequest
    onConfirm: () => Promise<void> | void
  } | null>(null)
  const [togglingPrivate, setTogglingPrivate] = useState(false)
  const [journalEditingId, setJournalEditingId] = useState<string | null>(null)
  const [journalEditDraft, setJournalEditDraft] = useState('')
  const [journalNewDraft, setJournalNewDraft] = useState('')
  const [journalSaving, setJournalSaving] = useState(false)
  const [journalFocusSignal, setJournalFocusSignal] = useState(0)
  const backdropRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const editingFieldsRef = useRef(new Set<string>())

  const { isClosing, animateClose } = usePopupOriginMotion({
    hostRef,
    backdropRef,
    dialogRef,
    origin,
    openKey: openKey ?? `${activeItem.kind}:${activeItem.id}`
  })
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const activeItemRef = useRef(activeItem)
  activeItemRef.current = activeItem
  const journalEditIdRef = useRef<string | null>(null)
  const journalEditDraftRef = useRef('')
  const journalLastSavedRef = useRef('')
  const onUpdateJournalEntryRef = useRef(onUpdateJournalEntry)
  onUpdateJournalEntryRef.current = onUpdateJournalEntry

  const clearAutosaveTimer = useCallback((): void => {
    if (autosaveTimerRef.current !== null) {
      clearTimeout(autosaveTimerRef.current)
      autosaveTimerRef.current = null
    }
  }, [])

  const flushJournalAutoSave = useCallback(async (): Promise<void> => {
    clearAutosaveTimer()
    const entryId = journalEditIdRef.current
    if (!entryId) return
    const trimmed = journalEditDraftRef.current.trim()
    if (!trimmed || trimmed === journalLastSavedRef.current) return

    const previousSaved = journalLastSavedRef.current
    journalLastSavedRef.current = trimmed
    setJournalSaving(true)
    try {
      const result = await onUpdateJournalEntryRef.current(activeItemRef.current, entryId, trimmed)
      if (result === false) {
        journalLastSavedRef.current = previousSaved
      }
    } catch {
      journalLastSavedRef.current = previousSaved
    } finally {
      setJournalSaving(false)
    }
  }, [clearAutosaveTimer])

  const handleFieldEditingChange = useCallback((field: string, isEditing: boolean): void => {
    if (isEditing) {
      editingFieldsRef.current.add(field)
    } else {
      editingFieldsRef.current.delete(field)
    }
  }, [])

  useEffect(() => {
    const hasUnsavedNewJournal = journalEditingId === null && journalNewDraft.trim().length > 0
    handleFieldEditingChange('journal', hasUnsavedNewJournal)
  }, [journalEditingId, journalNewDraft, handleFieldEditingChange])

  const requestClose = useCallback((): void => {
    if (isClosing) return
    void flushJournalAutoSave()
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
          animateClose(onClose)
        }
      })
      return
    }
    animateClose(onClose)
  }, [isClosing, flushJournalAutoSave, animateClose, onClose])

  useEffect(() => {
    clearAutosaveTimer()
    journalEditIdRef.current = null
    journalEditDraftRef.current = ''
    journalLastSavedRef.current = ''
    setConfirmState(null)
    setJournalEditingId(null)
    setJournalEditDraft('')
    setJournalNewDraft('')
    setJournalSaving(false)
    editingFieldsRef.current.clear()
  }, [activeItem.kind, activeItem.id, clearAutosaveTimer])

  useEffect(() => {
    return () => {
      clearAutosaveTimer()
    }
  }, [clearAutosaveTimer])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (event.defaultPrevented) return
      if (isClosing) return
      if (confirmState !== null) return
      if (hostRef.current?.closest('[inert], [aria-hidden="true"]')) return
      if (hostRef.current?.querySelector('.org-create-dialog')) return
      if (document.querySelector('.pf-popover, .pf-menu-panel')) return
      event.preventDefault()
      requestClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [hostRef, isClosing, confirmState, requestClose])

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

  const editingJournalEntry: JournalEntry | null =
    journalEditingId !== null
      ? currentItem.journal.find((entry) => entry.id === journalEditingId) ?? null
      : null

  const handleSelectJournalEntry = (entry: JournalEntry): void => {
    if (journalEditIdRef.current === entry.id) return
    void flushJournalAutoSave()
    journalEditIdRef.current = entry.id
    journalEditDraftRef.current = entry.text
    journalLastSavedRef.current = entry.text.trim()
    setJournalEditingId(entry.id)
    setJournalEditDraft(entry.text)
  }

  const handleNewJournalEntry = (): void => {
    void flushJournalAutoSave()
    journalEditIdRef.current = null
    journalEditDraftRef.current = ''
    journalLastSavedRef.current = ''
    setJournalEditingId(null)
    setJournalEditDraft('')
    setJournalNewDraft('')
    setJournalFocusSignal((n) => n + 1)
  }

  const handleJournalEditorChange = (next: string): void => {
    if (editingJournalEntry) {
      journalEditDraftRef.current = next
      setJournalEditDraft(next)
      clearAutosaveTimer()
      autosaveTimerRef.current = setTimeout(() => {
        void flushJournalAutoSave()
      }, 450)
      return
    }
    setJournalNewDraft(next)
  }

  const handleSaveNewJournal = async (): Promise<void> => {
    if (journalSaving || editingJournalEntry) return
    const trimmed = journalNewDraft.trim()
    if (!trimmed) return
    setJournalSaving(true)
    try {
      const result = await onAddJournalEntry(activeItem, trimmed)
      if (result !== false) {
        setJournalNewDraft('')
      }
    } catch {
      // Preserve draft when save fails.
    } finally {
      setJournalSaving(false)
    }
  }

  const handleDeleteJournal = async (entryId: string): Promise<boolean | void> => {
    if (journalEditIdRef.current === entryId) {
      clearAutosaveTimer()
      journalEditIdRef.current = null
      journalEditDraftRef.current = ''
      journalLastSavedRef.current = ''
    }
    const res = await onDeleteJournalEntry(activeItem, entryId)
    if (res !== false && journalEditingId === entryId) {
      setJournalEditingId(null)
      setJournalEditDraft('')
    }
    return res
  }

  const handleTogglePrivate = async (): Promise<void> => {
    if (togglingPrivate || !privacyStatus.available) return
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
          : 'tactical goal'
    let detail = `Delete "${currentItem.title}" permanently?`
    if (activeItem.kind === 'goal') {
      detail = `Delete "${currentItem.title}"? Linked tactical goals will remain as standalone items.`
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
            ? ` and move ${linkedTacticalsCount} linked ${linkedTacticalsCount === 1 ? 'tactical goal' : 'tactical goals'} to Standalone`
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

  const handleStatusChange = (nextStatus: OrganizerEntityStatus): void => {
    if (nextStatus === currentItem.status) return
    if (purpose) {
      void onUpdatePurpose(purpose.id, { status: nextStatus })
    } else if (goal) {
      void onUpdateGoal(goal.id, { status: nextStatus })
    } else if (tactical) {
      void onUpdateTactical(tactical.id, { status: nextStatus })
    }
  }

  const isArchived = currentItem.status === 'archived'

  const moreMenuItems: MenuItem[] = [
    {
      id: 'toggle-archive',
      label: isArchived ? 'Unarchive' : 'Archive',
      icon: <Icon name="archive" size={14} />,
      onSelect: () => {
        handleStatusChange(isArchived ? 'active' : 'archived')
      }
    },
    {
      id: 'toggle-private',
      label: currentItem.private ? 'Make Non-Private' : 'Make Private',
      icon: <Icon name={currentItem.private ? 'unlock' : 'lock'} size={14} />,
      disabled: !privacyStatus.available || togglingPrivate,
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
      ref={backdropRef}
      className={`org-modal-backdrop${isClosing ? ' is-closing' : ''}`}
      role="presentation"
      onPointerDown={(event) => {
        if (isClosing) return
        if (event.target === event.currentTarget) {
          event.preventDefault()
          requestClose()
        }
      }}
    >
      <div
        ref={dialogRef}
        className="org-detail-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={currentItem.title}
        inert={isClosing || undefined}
      >
        <div className="org-detail-header">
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
            <div className="org-detail-header-actions">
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
              <IconButton
                icon="close"
                size="md"
                aria-label="Close"
                className="org-detail-close-btn"
                onClick={requestClose}
              />
            </div>
          </div>
        </div>

        <div className="org-detail-columns">
          {/* Left Column: Metadata, Definition/Objective, Result, Associations */}
          <div className="org-detail-col org-detail-col--left">
            {(tactical || goal) && (
              <>
                <div className="org-prop-grid">
                  {tactical && (
                    <>
                      <span className="org-prop-label">State</span>
                      <div className="org-prop-value">
                        <Select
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

                      {strategicGoalsEnabled && (
                        <>
                          <span className="org-prop-label">Strategic Goal</span>
                          <div className="org-prop-value">
                            <Select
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
                        </>
                      )}

                      <span className="org-prop-label">Target Date</span>
                      <div className="org-prop-value">
                        <DatePicker
                          aria-label="Target Date"
                          value={tactical.targetDate ?? ''}
                          onChange={(next) =>
                            void onUpdateTactical(tactical.id, {
                              targetDate: next || null
                            })
                          }
                        />
                      </div>
                    </>
                  )}

                  {goal && (
                    <>
                      {purposesEnabled && (
                        <>
                          <span className="org-prop-label">Purpose</span>
                          <div className="org-prop-value">
                            <Select
                              aria-label="Purpose"
                              value={goal.purposeId ?? ''}
                              onChange={(event) =>
                                void onUpdateGoal(goal.id, {
                                  purposeId: event.target.value || null
                                })
                              }
                            >
                              <option value="">None</option>
                              {purposes.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.title}
                                  {p.status === 'archived' ? ' (archived)' : ''}
                                </option>
                              ))}
                              {goal.purposeId &&
                                !purposes.some((p) => p.id === goal.purposeId) && (
                                  <option value={goal.purposeId}>
                                    {lockedNameById.purposes[goal.purposeId] ?? 'Private purpose'}
                                  </option>
                                )}
                            </Select>
                          </div>
                        </>
                      )}

                      <span className="org-prop-label">Target Date</span>
                      <div className="org-prop-value">
                        <DatePicker
                          aria-label="Target Date"
                          value={goal.targetDate ?? ''}
                          onChange={(next) =>
                            void onUpdateGoal(goal.id, {
                              targetDate: next || null
                            })
                          }
                        />
                      </div>
                    </>
                  )}
                </div>

                <div className="org-left-divider" role="separator" />
              </>
            )}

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

                <div className="org-left-divider" role="separator" />

                <AssociationPicker
                  key={`assoc-picker:${tactical.id}`}
                  existingAssociations={tactical.associations}
                  listSources={listAssociationSources}
                  listRepertoire={listAssociationRepertoire}
                  onSourcesChanged={onAssociationSourcesChanged}
                  onAttach={(input) => onAddAssociation(tactical.id, input)}
                  onRemove={(associationId) => onRemoveAssociation(tactical.id, associationId)}
                  onOpenAssociation={onOpenAssociation}
                />

                <div className="org-left-divider" role="separator" />

                <ActionsSection
                  key={`actions-section:${tactical.id}`}
                  actions={tactical.actions ?? []}
                  onAdd={(input) => onAddAction(tactical.id, input)}
                  onUpdate={(actionId, patch) => onUpdateAction(tactical.id, actionId, patch)}
                  onDelete={(actionId) => onDeleteAction(tactical.id, actionId)}
                />
              </>
            )}
          </div>

          {/* Center Column: Full-height Journal Writing Editor (largest section) */}
          <div className="org-detail-col org-detail-col--center">
            <JournalEditor
              editingEntry={editingJournalEntry}
              value={editingJournalEntry ? journalEditDraft : journalNewDraft}
              saving={journalSaving}
              focusSignal={journalFocusSignal}
              onChange={handleJournalEditorChange}
              onSaveNew={handleSaveNewJournal}
            />
          </div>

          {/* Right Column: Scrollable Journal Entries (all entries, newest on top) */}
          <div className="org-detail-col org-detail-col--right">
            <JournalHistory
              key={`${activeItem.kind}:${activeItem.id}`}
              entries={currentItem.journal}
              editingId={editingJournalEntry?.id ?? null}
              onSelect={handleSelectJournalEntry}
              onNewEntry={handleNewJournalEntry}
              onDelete={handleDeleteJournal}
            />
          </div>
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
