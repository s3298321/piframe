import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type JSX
} from 'react'
import {
  Banner,
  Button,
  Checkbox,
  DatePicker,
  Field,
  Input,
  LoadingState,
  Select
} from '@piframe/ui/react'
import {
  SERVICE_PRIVACY,
  SETTING_PURPOSES_ENABLED,
  SETTING_STRATEGIC_GOALS_ENABLED,
  type AddAssociationInput,
  type AssociationRepertoireItem,
  type AssociationSourceDescriptor,
  type OrganizerActiveItem,
  type OrganizerEntityKind,
  type OrganizerPrivacyStatus,
  type OrganizerSnapshot,
  type TacticalAssociation,
  type TacticalState,
  type UpdateGoalInput,
  type UpdatePurposeInput,
  type UpdateTacticalInput,
  type VaultTreeNode,
  type WorkspaceExtensionContext
} from '../shared/types'
import { HierarchyStrip, type PurposeFilter } from './components/HierarchyStrip'
import { ItemDetailModal } from './components/ItemDetailModal'
import { KANBAN_COLUMNS, KanbanBoard } from './components/KanbanBoard'
import { buildGoalColorMap } from './goal-colors'
import { createOrganizerRpcClient } from './rpc-client'

const EMPTY_SNAPSHOT: OrganizerSnapshot = {
  purposes: [],
  goals: [],
  tacticals: [],
  lockedPrivateCount: 0,
  lockedNameById: {
    purposes: {},
    goals: {}
  }
}

function isInternalVaultPath(relPath: string): boolean {
  return (
    relPath === '.pi' ||
    relPath.startsWith('.pi/') ||
    relPath === '.piframe' ||
    relPath.startsWith('.piframe/')
  )
}

function flattenVaultTreeForAssociations(nodes: VaultTreeNode[]): AssociationRepertoireItem[] {
  const out: AssociationRepertoireItem[] = []
  const visit = (list: VaultTreeNode[]): void => {
    for (const node of list) {
      if (isInternalVaultPath(node.path)) continue
      out.push({
        source: 'filesystem',
        kind: node.kind,
        name: node.name,
        reference: node.path
      })
      if (node.kind === 'folder' && Array.isArray(node.children) && node.children.length > 0) {
        visit(node.children)
      }
    }
  }
  visit(nodes)
  return out
}

const DEFAULT_PRIVACY_STATUS: OrganizerPrivacyStatus = {
  available: false,
  initialized: false,
  locked: true
}

function isPrivacyLocked(status: OrganizerPrivacyStatus): boolean {
  return !status.available || !status.initialized || status.locked
}

/**
 * Strips all decrypted `private: true` entities from an in-memory snapshot immediately
 * when the vault locks or privacy becomes unavailable, preserving only non-private
 * parent display names in `lockedNameById`. Idempotent when no private entities remain.
 */
export function purgePrivateFromSnapshot(prev: OrganizerSnapshot): OrganizerSnapshot {
  const lockedPurposes = { ...prev.lockedNameById.purposes }
  const lockedGoals = { ...prev.lockedNameById.goals }
  let purgedCount = 0

  const purposes = prev.purposes.filter((purpose) => {
    if (purpose.private) {
      lockedPurposes[purpose.id] = purpose.title
      purgedCount += 1
      return false
    }
    return true
  })

  const goals = prev.goals.filter((goal) => {
    if (goal.private) {
      lockedGoals[goal.id] = goal.title
      purgedCount += 1
      return false
    }
    return true
  })

  const tacticals = prev.tacticals.filter((tactical) => {
    if (tactical.private) {
      purgedCount += 1
      return false
    }
    return true
  })

  if (purgedCount === 0) return prev

  return {
    purposes,
    goals,
    tacticals,
    lockedPrivateCount: prev.lockedPrivateCount + purgedCount,
    lockedNameById: {
      purposes: lockedPurposes,
      goals: lockedGoals
    }
  }
}

function findItemInSnapshot(
  snapshot: OrganizerSnapshot,
  item: OrganizerActiveItem
): { private: boolean } | null {
  if (item.kind === 'purpose') {
    return snapshot.purposes.find((p) => p.id === item.id) ?? null
  }
  if (item.kind === 'goal') {
    return snapshot.goals.find((g) => g.id === item.id) ?? null
  }
  return snapshot.tacticals.find((t) => t.id === item.id) ?? null
}

interface CreateModalState {
  kind: OrganizerEntityKind
  defaultState?: TacticalState
}

export interface OrganizerAppProps {
  ctx: WorkspaceExtensionContext
}

export function OrganizerApp({ ctx }: OrganizerAppProps): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const rpc = useMemo(() => createOrganizerRpcClient(ctx.rpc), [ctx.rpc])

  const [snapshot, setSnapshot] = useState<OrganizerSnapshot>(EMPTY_SNAPSHOT)
  const [loading, setLoading] = useState(true)
  const [privacyStatus, setPrivacyStatus] = useState<OrganizerPrivacyStatus>(DEFAULT_PRIVACY_STATUS)
  const [strategicGoalsEnabled, setStrategicGoalsEnabled] = useState(false)
  const [purposesEnabled, setPurposesEnabled] = useState(false)
  const [purposeFilter, setPurposeFilter] = useState<PurposeFilter>('all')
  const [goalFilter, setGoalFilter] = useState<string | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const [activeItem, setActiveItemState] = useState<OrganizerActiveItem | null>(null)
  const [notice, setNotice] = useState<{ tone: 'info' | 'warn' | 'err'; text: string } | null>(
    null
  )
  const [createModal, setCreateModal] = useState<CreateModalState | null>(null)
  const [createTitle, setCreateTitle] = useState('')
  const [createParentId, setCreateParentId] = useState('')
  const [createState, setCreateState] = useState<TacticalState>('requires_action')
  const [createTargetDate, setCreateTargetDate] = useState('')
  const [createPrivate, setCreatePrivate] = useState(false)
  const [submittingCreate, setSubmittingCreate] = useState(false)

  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot
  const activeItemRef = useRef(activeItem)
  activeItemRef.current = activeItem
  const purposeFilterRef = useRef(purposeFilter)
  purposeFilterRef.current = purposeFilter
  const goalFilterRef = useRef(goalFilter)
  goalFilterRef.current = goalFilter
  const privacyStatusRef = useRef(privacyStatus)
  privacyStatusRef.current = privacyStatus

  // Monotonic guards to invalidate pre-lock async responses immediately on lock.
  const privacyEpochRef = useRef(0)
  const snapshotSeqRef = useRef(0)
  const privacyStatusSeqRef = useRef(0)
  const isLockedAuthoritativeRef = useRef(false)

  const setActiveItem = useCallback(
    (next: OrganizerActiveItem | null): void => {
      setActiveItemState(next)
      void rpc.setActiveItem(next).catch(() => {})
    },
    [rpc]
  )

  const reconcileSelectionWithSnapshot = useCallback(
    (next: OrganizerSnapshot): void => {
      const currentActive = activeItemRef.current
      if (currentActive && !findItemInSnapshot(next, currentActive)) {
        activeItemRef.current = null
        setActiveItemState(null)
        void rpc.setActiveItem(null).catch(() => {})
      }
      const currentPurposeFilter = purposeFilterRef.current
      if (
        currentPurposeFilter !== 'all' &&
        currentPurposeFilter !== 'standalone' &&
        !next.purposes.some((p) => p.id === currentPurposeFilter)
      ) {
        purposeFilterRef.current = 'all'
        setPurposeFilter('all')
      }
      const currentGoalFilter = goalFilterRef.current
      if (currentGoalFilter !== null && !next.goals.some((g) => g.id === currentGoalFilter)) {
        goalFilterRef.current = null
        setGoalFilter(null)
      }
    },
    [rpc]
  )

  const purgePrivateState = useCallback(
    (nextStatus?: OrganizerPrivacyStatus): void => {
      privacyEpochRef.current += 1
      snapshotSeqRef.current += 1
      privacyStatusSeqRef.current += 1
      isLockedAuthoritativeRef.current = true

      if (nextStatus) {
        privacyStatusRef.current = nextStatus
        setPrivacyStatus(nextStatus)
      }
      setCreatePrivate(false)

      const purgedNow = purgePrivateFromSnapshot(snapshotRef.current)
      snapshotRef.current = purgedNow
      setSnapshot((prev) => purgePrivateFromSnapshot(prev))
      reconcileSelectionWithSnapshot(purgedNow)
    },
    [reconcileSelectionWithSnapshot]
  )

  const refreshSnapshot = useCallback(async (): Promise<void> => {
    const reqEpoch = privacyEpochRef.current
    const reqSeq = ++snapshotSeqRef.current
    try {
      const rawNext = await rpc.getSnapshot()
      if (reqEpoch !== privacyEpochRef.current || reqSeq !== snapshotSeqRef.current) {
        return
      }
      const next = isLockedAuthoritativeRef.current ? purgePrivateFromSnapshot(rawNext) : rawNext
      snapshotRef.current = next
      setSnapshot(next)
      reconcileSelectionWithSnapshot(next)
    } catch (err) {
      if (reqEpoch !== privacyEpochRef.current || reqSeq !== snapshotSeqRef.current) {
        return
      }
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Failed to load organizer data.'
      })
    } finally {
      if (reqSeq === snapshotSeqRef.current) {
        setLoading(false)
      }
    }
  }, [rpc, reconcileSelectionWithSnapshot])

  const refreshPrivacyStatus = useCallback(async (): Promise<OrganizerPrivacyStatus> => {
    const reqEpoch = privacyEpochRef.current
    const reqSeq = ++privacyStatusSeqRef.current
    try {
      const next = await rpc.getPrivacyStatus()
      if (reqEpoch !== privacyEpochRef.current || reqSeq !== privacyStatusSeqRef.current) {
        return privacyStatusRef.current
      }
      if (isPrivacyLocked(next)) {
        purgePrivateState(next)
      } else {
        isLockedAuthoritativeRef.current = false
        privacyStatusRef.current = next
        setPrivacyStatus(next)
      }
      return next
    } catch {
      if (reqEpoch !== privacyEpochRef.current || reqSeq !== privacyStatusSeqRef.current) {
        return privacyStatusRef.current
      }
      purgePrivateState(DEFAULT_PRIVACY_STATUS)
      return DEFAULT_PRIVACY_STATUS
    }
  }, [rpc, purgePrivateState])

  useEffect(() => {
    void refreshSnapshot()
    void refreshPrivacyStatus()
    const unsubscribe = rpc.onChanged(() => {
      void refreshPrivacyStatus()
      void refreshSnapshot()
    })
    return unsubscribe
  }, [rpc, refreshSnapshot, refreshPrivacyStatus])

  useEffect(() => {
    const unsubFileLayer = ctx.fileLayer.onStatusChanged((status) => {
      if (!status.registered || !status.initialized || status.locked) {
        purgePrivateState({
          available: status.registered,
          initialized: status.initialized,
          locked: true
        })
      } else {
        isLockedAuthoritativeRef.current = false
      }
      void refreshPrivacyStatus()
      void refreshSnapshot()
    })
    const unsubServices = ctx.services?.onChanged
      ? ctx.services.onChanged((serviceNames) => {
          if (Array.isArray(serviceNames) && !serviceNames.includes(SERVICE_PRIVACY)) {
            purgePrivateState(DEFAULT_PRIVACY_STATUS)
          }
          void refreshPrivacyStatus()
          void refreshSnapshot()
        })
      : () => {}

    return () => {
      unsubFileLayer()
      unsubServices()
    }
  }, [ctx.fileLayer, ctx.services, purgePrivateState, refreshPrivacyStatus, refreshSnapshot])

  // Load and reactively track optional hierarchy settings (both default false).
  useEffect(() => {
    let active = true
    const loadHierarchySettings = async (): Promise<void> => {
      try {
        const [rawGoals, rawPurposes] = await Promise.all([
          ctx.settings.get<unknown>(SETTING_STRATEGIC_GOALS_ENABLED, 'effective'),
          ctx.settings.get<unknown>(SETTING_PURPOSES_ENABLED, 'effective')
        ])
        if (!active) return
        const nextGoalsEnabled = rawGoals === true
        const nextPurposesEnabled = nextGoalsEnabled && rawPurposes === true
        setStrategicGoalsEnabled(nextGoalsEnabled)
        setPurposesEnabled(nextPurposesEnabled)
        if (!nextGoalsEnabled) {
          goalFilterRef.current = null
          setGoalFilter(null)
          if (activeItemRef.current?.kind === 'goal') {
            setActiveItem(null)
          }
        }
        if (!nextPurposesEnabled) {
          purposeFilterRef.current = 'all'
          setPurposeFilter('all')
          if (activeItemRef.current?.kind === 'purpose') {
            setActiveItem(null)
          }
        }
      } catch {
        // Default to disabled if settings read fails.
      }
    }
    void loadHierarchySettings()
    const offSettings = ctx.settings.onChange?.(() => {
      void loadHierarchySettings()
    })
    return () => {
      active = false
      offSettings?.()
    }
  }, [ctx.settings, setActiveItem])

  useEffect(() => {
    if (!createModal) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (event.defaultPrevented) return
      if (rootRef.current?.closest('[inert], [aria-hidden="true"]')) return
      event.preventDefault()
      setCreateModal(null)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [createModal])

  const goalColorById = useMemo(
    () => buildGoalColorMap(snapshot.goals, Object.keys(snapshot.lockedNameById.goals)),
    [snapshot.goals, snapshot.lockedNameById.goals]
  )

  const filteredTacticals = useMemo(() => {
    const goalsForPurpose =
      purposeFilter !== 'all' && purposeFilter !== 'standalone'
        ? new Set(
            snapshot.goals
              .filter((goal) => goal.purposeId === purposeFilter)
              .map((goal) => goal.id)
          )
        : null

    return snapshot.tacticals.filter((tactical) => {
      if (!showArchived && tactical.status === 'archived') {
        return false
      }
      if (purposeFilter === 'standalone') {
        return tactical.strategicGoalId === null
      }
      if (goalFilter !== null) {
        return tactical.strategicGoalId === goalFilter
      }
      if (goalsForPurpose !== null) {
        return (
          tactical.strategicGoalId !== null &&
          goalsForPurpose.has(tactical.strategicGoalId)
        )
      }
      return true
    })
  }, [snapshot, purposeFilter, goalFilter, showArchived])

  const handleSelectPurposeFilter = (next: PurposeFilter): void => {
    setPurposeFilter(next)
    if (next === 'standalone') {
      setGoalFilter(null)
      return
    }
    if (goalFilter && next !== 'all') {
      const selectedGoal = snapshot.goals.find((goal) => goal.id === goalFilter)
      if (!selectedGoal || selectedGoal.purposeId !== next) {
        setGoalFilter(null)
      }
    }
  }

  const handleToggleShowArchived = (next: boolean): void => {
    setShowArchived(next)
    if (!next) {
      if (goalFilter) {
        const selectedGoal = snapshot.goals.find((goal) => goal.id === goalFilter)
        if (selectedGoal?.status === 'archived') {
          setGoalFilter(null)
        }
      }
      if (purposeFilter !== 'all' && purposeFilter !== 'standalone') {
        const selectedPurpose = snapshot.purposes.find((p) => p.id === purposeFilter)
        if (selectedPurpose?.status === 'archived') {
          setPurposeFilter('all')
        }
      }
    }
  }

  const openCreateModal = (kind: OrganizerEntityKind, defaultState?: TacticalState): void => {
    setCreateTitle('')
    setCreateTargetDate('')
    setCreatePrivate(false)
    setCreateState(defaultState ?? 'requires_action')
    if (kind === 'goal') {
      const defaultPurpose =
        purposesEnabled && purposeFilter !== 'all' && purposeFilter !== 'standalone'
          ? purposeFilter
          : ''
      setCreateParentId(defaultPurpose)
    } else if (kind === 'tactical') {
      setCreateParentId(strategicGoalsEnabled ? (goalFilter ?? '') : '')
    } else {
      setCreateParentId('')
    }
    setCreateModal({ kind, defaultState })
  }

  const handleSubmitCreate = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!createModal || submittingCreate) return
    const title = createTitle.trim()
    if (!title) return

    setSubmittingCreate(true)
    try {
      if (createPrivate && (privacyStatus.locked || !privacyStatus.initialized)) {
        const ok = await ctx.fileLayer.requestAuth({
          mode: privacyStatus.initialized ? 'unlock' : 'setup',
          reason: 'Unlock private storage to create a private item.'
        })
        if (!ok) {
          setSubmittingCreate(false)
          return
        }
        await refreshPrivacyStatus()
      }

      if (createModal.kind === 'purpose') {
        await rpc.createPurpose({ title, private: createPrivate })
      } else if (createModal.kind === 'goal') {
        await rpc.createGoal({
          purposeId: purposesEnabled && createParentId ? createParentId : null,
          title,
          targetDate: createTargetDate || null,
          private: createPrivate
        })
      } else {
        await rpc.createTactical({
          strategicGoalId: strategicGoalsEnabled && createParentId ? createParentId : null,
          title,
          state: createState,
          targetDate: createTargetDate || null,
          private: createPrivate
        })
      }

      setCreateModal(null)
      await refreshSnapshot()
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Failed to create item.'
      })
    } finally {
      setSubmittingCreate(false)
    }
  }

  const runMutation = async (fn: () => Promise<unknown>): Promise<boolean> => {
    try {
      await fn()
      await refreshSnapshot()
      return true
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Operation failed.'
      })
      return false
    }
  }

  const handleUpdatePurpose = async (id: string, patch: UpdatePurposeInput): Promise<boolean> => {
    const ok = await runMutation(() => rpc.updatePurpose(id, patch))
    if (ok && patch.status === 'archived' && !showArchived && purposeFilterRef.current === id) {
      setPurposeFilter('all')
    }
    return ok
  }

  const handleUpdateGoal = async (id: string, patch: UpdateGoalInput): Promise<boolean> => {
    const ok = await runMutation(() => rpc.updateGoal(id, patch))
    if (ok && patch.status === 'archived' && !showArchived && goalFilterRef.current === id) {
      setGoalFilter(null)
    }
    return ok
  }

  const handleUpdateTactical = async (id: string, patch: UpdateTacticalInput): Promise<boolean> =>
    runMutation(() => rpc.updateTactical(id, patch))

  const handleTogglePrivate = async (
    item: OrganizerActiveItem,
    nextPrivate: boolean
  ): Promise<void> => {
    if (!privacyStatus.available) return
    if (privacyStatus.locked || !privacyStatus.initialized) {
      const ok = await ctx.fileLayer.requestAuth({
        mode: privacyStatus.initialized ? 'unlock' : 'setup',
        reason: nextPrivate
          ? 'Unlock private storage to encrypt this item.'
          : 'Unlock private storage to decrypt this item.'
      })
      if (!ok) return
      await refreshPrivacyStatus()
    }

    await runMutation(async () => {
      if (item.kind === 'purpose') {
        await rpc.setPurposePrivate(item.id, nextPrivate)
      } else if (item.kind === 'goal') {
        await rpc.setGoalPrivate(item.id, nextPrivate)
      } else {
        await rpc.setTacticalPrivate(item.id, nextPrivate)
      }
    })
  }

  const handleDeleteItem = async (item: OrganizerActiveItem): Promise<void> => {
    const ownedGoalIds =
      item.kind === 'purpose'
        ? new Set(
            snapshotRef.current.goals
              .filter((g) => g.purposeId === item.id)
              .map((g) => g.id)
          )
        : null

    const ok = await runMutation(async () => {
      if (item.kind === 'purpose') {
        await rpc.deletePurpose(item.id)
      } else if (item.kind === 'goal') {
        await rpc.deleteGoal(item.id)
      } else {
        await rpc.deleteTactical(item.id)
      }
    })
    if (!ok) return

    if (item.kind === 'purpose') {
      if (purposeFilterRef.current === item.id) setPurposeFilter('all')
      if (goalFilterRef.current !== null && ownedGoalIds?.has(goalFilterRef.current)) {
        setGoalFilter(null)
      }
    } else if (item.kind === 'goal') {
      if (goalFilterRef.current === item.id) setGoalFilter(null)
    }
    setActiveItem(null)
  }

  const handleListAssociationSources = useCallback(async (): Promise<
    AssociationSourceDescriptor[]
  > => {
    try {
      const list = await rpc.listAssociationSources()
      if (Array.isArray(list) && list.length > 0) return list
    } catch {
      // Fall back to filesystem source when RPC unavailable.
    }
    return [{ source: 'filesystem', label: 'Filesystem' }]
  }, [rpc])

  const handleListAssociationRepertoire = useCallback(
    async (source: string): Promise<AssociationRepertoireItem[]> => {
      if (source === 'filesystem') {
        const tree = await ctx.vault.getTree()
        return flattenVaultTreeForAssociations(Array.isArray(tree) ? tree : [])
      }
      return rpc.listAssociationRepertoire(source)
    },
    [ctx.vault, rpc]
  )

  const handleSubscribeSourcesChanged = useCallback(
    (handler: () => void): (() => void) => {
      if (!ctx.services?.onChanged) return () => {}
      return ctx.services.onChanged(() => handler())
    },
    [ctx.services]
  )

  const handleOpenAssociation = (assoc: TacticalAssociation): void => {
    if (assoc.source === 'filesystem') {
      ctx.onSelectFile(assoc.reference)
      return
    }
    void rpc
      .openAssociation(assoc)
      .then((result) => {
        if (result.handled) {
          if (result.workspace) {
            ctx.onOpenWorkspace(result.workspace.extensionId, result.workspace.workspaceId)
          }
          return
        }
        setNotice({
          tone: 'info',
          text:
            result.reason ??
            `No opener is available for '${assoc.source}' resources right now.`
        })
      })
      .catch((err) => {
        setNotice({
          tone: 'warn',
          text: err instanceof Error ? err.message : 'Unable to open linked resource.'
        })
      })
  }

  return (
    <div ref={rootRef} className="org-root">
      <header className="org-header">
        <div className="org-header-left">
          <h1 className="org-header-title">Organizer</h1>
        </div>
        <div className="org-header-actions">
          {purposesEnabled && (
            <Button
              variant="ghost"
              icon="plus"
              onClick={() => openCreateModal('purpose')}
            >
              Purpose
            </Button>
          )}
          {strategicGoalsEnabled && (
            <Button
              variant="ghost"
              icon="plus"
              onClick={() => openCreateModal('goal')}
            >
              Strategic Goal
            </Button>
          )}
          <Button
            variant="ghost"
            icon="plus"
            onClick={() => openCreateModal('tactical', 'requires_action')}
          >
            Tactical Goal
          </Button>
        </div>
      </header>

      {notice && !activeItem && !createModal && (
        <div className="org-banner-bar">
          <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>
            {notice.text}
          </Banner>
        </div>
      )}

      {loading ? (
        <div className="org-loading-wrap">
          <LoadingState label="Loading organizer…" />
        </div>
      ) : (
        <>
          <HierarchyStrip
            purposesEnabled={purposesEnabled}
            strategicGoalsEnabled={strategicGoalsEnabled}
            purposes={snapshot.purposes}
            goals={snapshot.goals}
            goalColorById={goalColorById}
            purposeFilter={purposeFilter}
            goalFilter={goalFilter}
            showArchived={showArchived}
            onSelectPurposeFilter={handleSelectPurposeFilter}
            onSelectGoalFilter={setGoalFilter}
            onToggleShowArchived={handleToggleShowArchived}
            onOpenPurpose={(id) => setActiveItem({ kind: 'purpose', id })}
            onOpenGoal={(id) => setActiveItem({ kind: 'goal', id })}
            onSetPurposeStatus={(id, status) => void handleUpdatePurpose(id, { status })}
            onSetGoalStatus={(id, status) => void handleUpdateGoal(id, { status })}
          />

          <KanbanBoard
            strategicGoalsEnabled={strategicGoalsEnabled}
            tacticals={filteredTacticals}
            goals={snapshot.goals}
            goalColorById={goalColorById}
            lockedNameById={snapshot.lockedNameById}
            showArchived={showArchived}
            showArchivedToggle={!purposesEnabled && !strategicGoalsEnabled}
            onToggleShowArchived={handleToggleShowArchived}
            onOpenTactical={(id) => setActiveItem({ kind: 'tactical', id })}
            onMoveTactical={(id, nextState) => handleUpdateTactical(id, { state: nextState })}
            onSetTacticalStatus={(id, status) => void handleUpdateTactical(id, { status })}
            onQuickCreate={(state) => openCreateModal('tactical', state)}
            onOpenAssociation={handleOpenAssociation}
          />
        </>
      )}

      {activeItem && (
        <ItemDetailModal
          hostRef={rootRef}
          activeItem={activeItem}
          purposesEnabled={purposesEnabled}
          strategicGoalsEnabled={strategicGoalsEnabled}
          purposes={snapshot.purposes}
          goals={snapshot.goals}
          tacticals={snapshot.tacticals}
          lockedNameById={snapshot.lockedNameById}
          privacyStatus={privacyStatus}
          notice={createModal ? null : notice}
          onDismissNotice={() => setNotice(null)}
          onClose={() => setActiveItem(null)}
          onTogglePrivate={handleTogglePrivate}
          onDeleteItem={handleDeleteItem}
          onUpdatePurpose={handleUpdatePurpose}
          onUpdateGoal={handleUpdateGoal}
          onUpdateTactical={handleUpdateTactical}
          onAddJournalEntry={(item, text) =>
            runMutation(() => rpc.addJournalEntry(item.kind, item.id, text))
          }
          onUpdateJournalEntry={(item, entryId, text) =>
            runMutation(() => rpc.updateJournalEntry(item.kind, item.id, entryId, text))
          }
          onDeleteJournalEntry={(item, entryId) =>
            runMutation(() => rpc.deleteJournalEntry(item.kind, item.id, entryId))
          }
          onAddAssociation={(tacticalId, input: AddAssociationInput) =>
            runMutation(() => rpc.addAssociation(tacticalId, input))
          }
          onRemoveAssociation={(tacticalId, associationId) =>
            runMutation(() => rpc.removeAssociation(tacticalId, { associationId }))
          }
          listAssociationSources={handleListAssociationSources}
          listAssociationRepertoire={handleListAssociationRepertoire}
          onAssociationSourcesChanged={handleSubscribeSourcesChanged}
          onOpenAssociation={handleOpenAssociation}
        />
      )}

      {createModal && (
        <div
          className="org-modal-backdrop"
          role="presentation"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) {
              event.preventDefault()
              setCreateModal(null)
            }
          }}
        >
          <div
            className="org-create-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={`New ${createModal.kind}`}
          >
            <h2 className="org-create-title">
              {createModal.kind === 'purpose'
                ? 'New Purpose'
                : createModal.kind === 'goal'
                  ? 'New Strategic Goal'
                  : 'New Tactical Goal'}
            </h2>
            {notice && (
              <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>
                {notice.text}
              </Banner>
            )}
            <form className="org-create-form" onSubmit={(event) => void handleSubmitCreate(event)}>
              <Field label="Title">
                <Input
                  autoFocus
                  placeholder="Enter title..."
                  value={createTitle}
                  onChange={(event) => setCreateTitle(event.target.value)}
                />
              </Field>

              {createModal.kind === 'goal' && purposesEnabled && (
                <Field label="Purpose">
                  <Select
                    value={createParentId}
                    onChange={(event) => setCreateParentId(event.target.value)}
                  >
                    <option value="">None (optional)</option>
                    {snapshot.purposes
                      .filter((purpose) => purpose.status === 'active' || showArchived)
                      .map((purpose) => (
                        <option key={purpose.id} value={purpose.id}>
                          {purpose.title}
                          {purpose.status === 'archived' ? ' (archived)' : ''}
                        </option>
                      ))}
                  </Select>
                </Field>
              )}

              {createModal.kind === 'tactical' && (
                <>
                  {strategicGoalsEnabled && (
                    <Field label="Strategic Goal">
                      <Select
                        value={createParentId}
                        onChange={(event) => setCreateParentId(event.target.value)}
                      >
                        <option value="">Standalone</option>
                        {snapshot.goals
                          .filter((goal) => goal.status === 'active' || showArchived)
                          .map((goal) => (
                            <option key={goal.id} value={goal.id}>
                              {goal.title}
                              {goal.status === 'archived' ? ' (archived)' : ''}
                            </option>
                          ))}
                      </Select>
                    </Field>
                  )}

                  <Field label="State">
                    <Select
                      value={createState}
                      onChange={(event) =>
                        setCreateState(event.target.value as TacticalState)
                      }
                    >
                      {KANBAN_COLUMNS.map((col) => (
                        <option key={col.state} value={col.state}>
                          {col.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </>
              )}

              {createModal.kind !== 'purpose' && (
                <Field label="Target Date">
                  <DatePicker
                    aria-label="Target Date"
                    value={createTargetDate}
                    onChange={setCreateTargetDate}
                  />
                </Field>
              )}

              {privacyStatus.available && (
                <Checkbox
                  label="Private"
                  checked={createPrivate}
                  onChange={(event) => setCreatePrivate(event.target.checked)}
                />
              )}

              <div className="org-create-actions">
                <Button
                  variant="secondary"
                  onClick={() => setCreateModal(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={!createTitle.trim() || submittingCreate}
                >
                  Create
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
