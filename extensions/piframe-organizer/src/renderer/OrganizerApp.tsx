import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX
} from 'react'
import {
  Banner,
  Button,
  LoadingState,
  PillBar
} from '@piframe/ui/react'
import { subscribeWorkspaceNavigation } from '@piframe/navigation'
import {
  SERVICE_PRIVACY,
  SETTING_PURPOSES_ENABLED,
  SETTING_STRATEGIC_GOALS_ENABLED,
  type AddAssociationInput,
  type AddTacticalActionInput,
  type AssociationRepertoireItem,
  type AssociationSourceDescriptor,
  type OrganizerActiveItem,
  type OrganizerEntityKind,
  type OrganizerPrivacyStatus,
  type OrganizerPurpose,
  type OrganizerSnapshot,
  type OrganizerStrategicGoal,
  type TacticalAssociation,
  type TacticalState,
  type UpdateGoalInput,
  type UpdatePurposeInput,
  type UpdateTacticalActionInput,
  type UpdateTacticalInput,
  type VaultTreeNode,
  type WorkspaceExtensionContext
} from '../shared/types'
import { CreateItemModal } from './components/CreateItemModal'
import { HierarchyStrip, type PurposeFilter } from './components/HierarchyStrip'
import { ItemDetailModal } from './components/ItemDetailModal'
import { KanbanBoard } from './components/KanbanBoard'
import { buildGoalColorMap } from './goal-colors'
import { captureElementOrigin, type PopupOrigin } from './popup-motion'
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
  origin?: PopupOrigin | null
  openId: number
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
  const [activeItemOrigin, setActiveItemOrigin] = useState<PopupOrigin | null>(null)
  const [activeItemOpenId, setActiveItemOpenId] = useState(0)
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
  const showArchivedRef = useRef(showArchived)
  showArchivedRef.current = showArchived
  const strategicGoalsEnabledRef = useRef(strategicGoalsEnabled)
  strategicGoalsEnabledRef.current = strategicGoalsEnabled
  const purposesEnabledRef = useRef(purposesEnabled)
  purposesEnabledRef.current = purposesEnabled
  const hierarchyLoadedRef = useRef(false)
  const mountedRef = useRef(true)
  const privacyStatusRef = useRef(privacyStatus)
  privacyStatusRef.current = privacyStatus

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Monotonic guards to invalidate pre-lock async responses immediately on lock.
  const privacyEpochRef = useRef(0)
  const snapshotSeqRef = useRef(0)
  const privacyStatusSeqRef = useRef(0)
  const isLockedAuthoritativeRef = useRef(false)
  const activeItemOpenIdRef = useRef(0)
  const createOpenIdRef = useRef(0)

  const setActiveItem = useCallback(
    (next: OrganizerActiveItem | null, originEl?: HTMLElement | null): void => {
      if (next === null) {
        setActiveItemOrigin(null)
      } else {
        const attr =
          next.kind === 'purpose'
            ? 'data-purpose-id'
            : next.kind === 'goal'
              ? 'data-goal-id'
              : 'data-tactical-id'
        activeItemOpenIdRef.current += 1
        setActiveItemOpenId(activeItemOpenIdRef.current)
        setActiveItemOrigin(captureElementOrigin(originEl, { attr, value: next.id }))
      }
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
        setActiveItemOrigin(null)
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
        const wasUnlocked = !isPrivacyLocked(privacyStatusRef.current)
        if (wasUnlocked) {
          purgePrivateState(next)
        } else {
          isLockedAuthoritativeRef.current = true
          const prev = privacyStatusRef.current
          if (
            prev.available !== next.available ||
            prev.initialized !== next.initialized ||
            prev.locked !== next.locked
          ) {
            privacyStatusRef.current = next
            setPrivacyStatus(next)
          }
        }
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
      const wasUnlocked = !isPrivacyLocked(privacyStatusRef.current)
      if (wasUnlocked) {
        purgePrivateState(DEFAULT_PRIVACY_STATUS)
      } else {
        isLockedAuthoritativeRef.current = true
        const prev = privacyStatusRef.current
        if (
          prev.available !== DEFAULT_PRIVACY_STATUS.available ||
          prev.initialized !== DEFAULT_PRIVACY_STATUS.initialized ||
          prev.locked !== DEFAULT_PRIVACY_STATUS.locked
        ) {
          privacyStatusRef.current = DEFAULT_PRIVACY_STATUS
          setPrivacyStatus(DEFAULT_PRIVACY_STATUS)
        }
      }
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
  const loadHierarchySettings = useCallback(async (): Promise<{
    strategicGoalsEnabled: boolean
    purposesEnabled: boolean
  }> => {
    try {
      const [rawGoals, rawPurposes] = await Promise.all([
        ctx.settings.get<unknown>(SETTING_STRATEGIC_GOALS_ENABLED, 'effective'),
        ctx.settings.get<unknown>(SETTING_PURPOSES_ENABLED, 'effective')
      ])
      if (!mountedRef.current) {
        return {
          strategicGoalsEnabled: rawGoals === true,
          purposesEnabled: rawGoals === true && rawPurposes === true
        }
      }
      const nextGoalsEnabled = rawGoals === true
      const nextPurposesEnabled = nextGoalsEnabled && rawPurposes === true
      hierarchyLoadedRef.current = true
      strategicGoalsEnabledRef.current = nextGoalsEnabled
      purposesEnabledRef.current = nextPurposesEnabled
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
      return {
        strategicGoalsEnabled: nextGoalsEnabled,
        purposesEnabled: nextPurposesEnabled
      }
    } catch {
      hierarchyLoadedRef.current = true
      return {
        strategicGoalsEnabled: strategicGoalsEnabledRef.current,
        purposesEnabled: purposesEnabledRef.current
      }
    }
  }, [ctx.settings, setActiveItem])

  useEffect(() => {
    void loadHierarchySettings()
    const offSettings = ctx.settings.onChange?.(() => {
      void loadHierarchySettings()
    })
    return () => {
      offSettings?.()
    }
  }, [ctx.settings, loadHierarchySettings])

  useEffect(() => {
    return subscribeWorkspaceNavigation(ctx.navigation, () => ({
      open_item: async (payload: unknown) => {
        const rec =
          typeof payload === 'object' && payload !== null && !Array.isArray(payload)
            ? (payload as Record<string, unknown>)
            : {}
        const entityType = rec.entityType
        const id = typeof rec.id === 'string' ? rec.id.trim() : ''
        if (
          (entityType !== 'purpose' && entityType !== 'goal' && entityType !== 'tactical') ||
          !id
        ) {
          return { ok: false, error: 'Invalid open_item payload.' }
        }

        const hierarchy = hierarchyLoadedRef.current
          ? {
              strategicGoalsEnabled: strategicGoalsEnabledRef.current,
              purposesEnabled: purposesEnabledRef.current
            }
          : await loadHierarchySettings()

        if (entityType === 'purpose' && !hierarchy.purposesEnabled) {
          return { ok: false, error: 'Purposes are disabled in Organizer settings.' }
        }
        if (entityType === 'goal' && !hierarchy.strategicGoalsEnabled) {
          return { ok: false, error: 'Strategic Goals are disabled in Organizer settings.' }
        }

        const target: OrganizerActiveItem = { kind: entityType, id }
        let found = findItemInSnapshot(snapshotRef.current, target)
        if (!found) {
          await refreshSnapshot()
          found = findItemInSnapshot(snapshotRef.current, target)
        }

        if (!found || found.private) {
          return { ok: false, error: 'Item not found.' }
        }

        setCreateModal(null)
        setActiveItem(target)
        return {
          ok: true,
          state: { activeItem: target }
        }
      },

      close_item: () => {
        setCreateModal(null)
        setActiveItem(null)
        return {
          ok: true,
          state: { activeItem: null }
        }
      },

      set_filters: async (payload: unknown) => {
        const rec =
          typeof payload === 'object' && payload !== null && !Array.isArray(payload)
            ? (payload as Record<string, unknown>)
            : {}

        const clearAll = rec.clearAll === true
        const hasPurposeFilter =
          typeof rec.purposeFilter === 'string' && rec.purposeFilter.trim().length > 0
        const hasGoalFilter = rec.goalFilter !== undefined
        const hasShowArchived = typeof rec.showArchived === 'boolean'

        if (!clearAll && !hasPurposeFilter && !hasGoalFilter && !hasShowArchived) {
          return { ok: false, error: 'At least one filter parameter must be provided.' }
        }

        const hierarchy = hierarchyLoadedRef.current
          ? {
              strategicGoalsEnabled: strategicGoalsEnabledRef.current,
              purposesEnabled: purposesEnabledRef.current
            }
          : await loadHierarchySettings()

        let nextPurposeFilter: PurposeFilter = clearAll ? 'all' : purposeFilterRef.current
        let nextGoalFilter: string | null = clearAll ? null : goalFilterRef.current
        let nextShowArchived: boolean = clearAll ? false : showArchivedRef.current

        const requestedPurpose = hasPurposeFilter ? (rec.purposeFilter as string).trim() : undefined
        const requestedGoal =
          rec.goalFilter === null
            ? null
            : typeof rec.goalFilter === 'string' && rec.goalFilter.trim().length > 0
              ? rec.goalFilter.trim()
              : undefined
        const requestedShowArchived = hasShowArchived ? (rec.showArchived as boolean) : undefined

        if (requestedPurpose !== undefined && !hierarchy.purposesEnabled) {
          return { ok: false, error: 'Purposes are disabled in Organizer settings.' }
        }
        if (hasGoalFilter && !hierarchy.strategicGoalsEnabled) {
          return { ok: false, error: 'Strategic Goals are disabled in Organizer settings.' }
        }
        if (hasGoalFilter && rec.goalFilter !== null && requestedGoal === undefined) {
          return { ok: false, error: "Invalid 'goalFilter' parameter." }
        }

        const needsPurposeLookup =
          requestedPurpose !== undefined &&
          requestedPurpose !== 'all' &&
          requestedPurpose !== 'standalone'
        const needsGoalLookup = typeof requestedGoal === 'string'

        if (
          (needsPurposeLookup &&
            !snapshotRef.current.purposes.some((p) => p.id === requestedPurpose)) ||
          (needsGoalLookup && !snapshotRef.current.goals.some((g) => g.id === requestedGoal))
        ) {
          await refreshSnapshot()
        }

        let resolvedPurpose: OrganizerPurpose | undefined
        if (needsPurposeLookup) {
          resolvedPurpose = snapshotRef.current.purposes.find((p) => p.id === requestedPurpose)
          if (!resolvedPurpose || resolvedPurpose.private) {
            return { ok: false, error: 'Purpose not found.' }
          }
        }

        let resolvedGoal: OrganizerStrategicGoal | undefined
        if (needsGoalLookup) {
          resolvedGoal = snapshotRef.current.goals.find((g) => g.id === requestedGoal)
          if (!resolvedGoal || resolvedGoal.private) {
            return { ok: false, error: 'Strategic Goal not found.' }
          }
        }

        if (requestedPurpose === 'standalone' && resolvedGoal) {
          return {
            ok: false,
            error: "Cannot combine 'goalFilter' with purposeFilter 'standalone'."
          }
        }

        if (requestedPurpose !== undefined) {
          nextPurposeFilter = requestedPurpose
          if (requestedPurpose === 'standalone') {
            nextGoalFilter = null
          } else if (!hasGoalFilter && nextGoalFilter !== null && requestedPurpose !== 'all') {
            const existingGoal = snapshotRef.current.goals.find((g) => g.id === nextGoalFilter)
            if (!existingGoal || existingGoal.purposeId !== requestedPurpose) {
              nextGoalFilter = null
            }
          }
        }

        if (hasGoalFilter) {
          nextGoalFilter = requestedGoal ?? null
          if (resolvedGoal && hierarchy.purposesEnabled) {
            if (requestedPurpose !== undefined && requestedPurpose !== 'all') {
              if (resolvedGoal.purposeId !== requestedPurpose) {
                return {
                  ok: false,
                  error: 'Strategic Goal does not belong to the specified Purpose.'
                }
              }
            } else if (requestedPurpose === undefined) {
              const parentPurpose = resolvedGoal.purposeId
                ? snapshotRef.current.purposes.find(
                    (p) => p.id === resolvedGoal.purposeId && !p.private
                  )
                : undefined
              nextPurposeFilter = parentPurpose ? parentPurpose.id : 'all'
            }
          }
        }

        if (requestedShowArchived !== undefined) {
          nextShowArchived = requestedShowArchived
          if (!nextShowArchived) {
            if (!hasGoalFilter && nextGoalFilter !== null) {
              const selectedGoal = snapshotRef.current.goals.find((g) => g.id === nextGoalFilter)
              if (selectedGoal?.status === 'archived') {
                nextGoalFilter = null
              }
            }
            if (
              !hasPurposeFilter &&
              nextPurposeFilter !== 'all' &&
              nextPurposeFilter !== 'standalone'
            ) {
              const selectedPurpose = snapshotRef.current.purposes.find(
                (p) => p.id === nextPurposeFilter
              )
              if (selectedPurpose?.status === 'archived') {
                nextPurposeFilter = 'all'
              }
            }
          }
        } else {
          const parentOfGoal = resolvedGoal?.purposeId
            ? snapshotRef.current.purposes.find(
                (p) => p.id === resolvedGoal.purposeId && !p.private
              )
            : undefined
          if (
            resolvedPurpose?.status === 'archived' ||
            resolvedGoal?.status === 'archived' ||
            parentOfGoal?.status === 'archived'
          ) {
            nextShowArchived = true
          }
        }

        purposeFilterRef.current = nextPurposeFilter
        goalFilterRef.current = nextGoalFilter
        showArchivedRef.current = nextShowArchived
        setPurposeFilter(nextPurposeFilter)
        setGoalFilter(nextGoalFilter)
        setShowArchived(nextShowArchived)

        // Never leak private Purpose/Goal IDs back to Pi tool results if the user had
        // manually filtered the UI to an unlocked private item.
        const reportedPurposeFilter =
          nextPurposeFilter === 'all' || nextPurposeFilter === 'standalone'
            ? nextPurposeFilter
            : snapshotRef.current.purposes.some((p) => p.id === nextPurposeFilter && !p.private)
              ? nextPurposeFilter
              : 'all'
        const reportedGoalFilter =
          nextGoalFilter === null
            ? null
            : snapshotRef.current.goals.some((g) => g.id === nextGoalFilter && !g.private)
              ? nextGoalFilter
              : null

        return {
          ok: true,
          state: {
            purposeFilter: reportedPurposeFilter,
            goalFilter: reportedGoalFilter,
            showArchived: nextShowArchived
          }
        }
      }
    }))
  }, [ctx.navigation, loadHierarchySettings, refreshSnapshot, setActiveItem])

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

  const openCreateModal = (
    kind: OrganizerEntityKind,
    defaultState?: TacticalState,
    originEl?: HTMLElement | null
  ): void => {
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
    createOpenIdRef.current += 1
    setCreateModal({
      kind,
      defaultState,
      origin: captureElementOrigin(originEl),
      openId: createOpenIdRef.current
    })
  }

  const handleSubmitCreate = async (): Promise<boolean> => {
    if (!createModal || submittingCreate) return false
    const title = createTitle.trim()
    if (!title) return false

    setSubmittingCreate(true)
    try {
      if (createPrivate && (privacyStatus.locked || !privacyStatus.initialized)) {
        const ok = await ctx.fileLayer.requestAuth({
          mode: privacyStatus.initialized ? 'unlock' : 'setup',
          reason: 'Unlock private storage to create a private item.'
        })
        if (!ok) {
          setSubmittingCreate(false)
          return false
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

      await refreshSnapshot()
      return true
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Failed to create item.'
      })
      return false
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
        <PillBar className="org-header-actions">
          {purposesEnabled && (
            <Button
              variant="ghost"
              icon="plus"
              onClick={(event) => openCreateModal('purpose', undefined, event.currentTarget)}
            >
              Purpose
            </Button>
          )}
          {strategicGoalsEnabled && (
            <Button
              variant="ghost"
              icon="plus"
              onClick={(event) => openCreateModal('goal', undefined, event.currentTarget)}
            >
              Strategic Goal
            </Button>
          )}
          <Button
            variant="ghost"
            icon="plus"
            onClick={(event) => openCreateModal('tactical', 'requires_action', event.currentTarget)}
          >
            Tactical Goal
          </Button>
        </PillBar>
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
            onOpenPurpose={(id, originEl) => setActiveItem({ kind: 'purpose', id }, originEl)}
            onOpenGoal={(id, originEl) => setActiveItem({ kind: 'goal', id }, originEl)}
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
            onOpenTactical={(id, originEl) => setActiveItem({ kind: 'tactical', id }, originEl)}
            onMoveTactical={(id, nextState) => handleUpdateTactical(id, { state: nextState })}
            onSetTacticalStatus={(id, status) => void handleUpdateTactical(id, { status })}
            onQuickCreate={(state, originEl) => openCreateModal('tactical', state, originEl)}
            onOpenAssociation={handleOpenAssociation}
          />
        </>
      )}

      {activeItem && (
        <ItemDetailModal
          hostRef={rootRef}
          activeItem={activeItem}
          openKey={`${activeItem.kind}:${activeItem.id}:${activeItemOpenId}`}
          origin={activeItemOrigin}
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
          onAddAction={(tacticalId, input: AddTacticalActionInput) =>
            runMutation(() => rpc.addAction(tacticalId, input))
          }
          onUpdateAction={(tacticalId, actionId, patch: UpdateTacticalActionInput) =>
            runMutation(() => rpc.updateAction(tacticalId, actionId, patch))
          }
          onDeleteAction={(tacticalId, actionId) =>
            runMutation(() => rpc.deleteAction(tacticalId, actionId))
          }
          listAssociationSources={handleListAssociationSources}
          listAssociationRepertoire={handleListAssociationRepertoire}
          onAssociationSourcesChanged={handleSubscribeSourcesChanged}
          onOpenAssociation={handleOpenAssociation}
        />
      )}

      {createModal && (
        <CreateItemModal
          hostRef={rootRef}
          kind={createModal.kind}
          openKey={`create:${createModal.openId}`}
          origin={createModal.origin}
          purposesEnabled={purposesEnabled}
          strategicGoalsEnabled={strategicGoalsEnabled}
          purposes={snapshot.purposes}
          goals={snapshot.goals}
          showArchived={showArchived}
          privacyAvailable={privacyStatus.available}
          notice={notice}
          onDismissNotice={() => setNotice(null)}
          title={createTitle}
          onTitleChange={setCreateTitle}
          parentId={createParentId}
          onParentIdChange={setCreateParentId}
          state={createState}
          onStateChange={setCreateState}
          targetDate={createTargetDate}
          onTargetDateChange={setCreateTargetDate}
          isPrivate={createPrivate}
          onPrivateChange={setCreatePrivate}
          submitting={submittingCreate}
          onSubmit={handleSubmitCreate}
          onClose={() => setCreateModal(null)}
        />
      )}
    </div>
  )
}
