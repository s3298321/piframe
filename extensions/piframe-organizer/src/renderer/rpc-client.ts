import {
  EVENT_ORGANIZER_CHANGED,
  type AddAssociationInput,
  type AddTacticalActionInput,
  type AssociationRepertoireItem,
  type AssociationSourceDescriptor,
  type CreateGoalInput,
  type CreatePurposeInput,
  type CreateTacticalInput,
  type ExtensionRpcApi,
  type JournalEntry,
  type OrganizerActiveItem,
  type OrganizerEntityKind,
  type OrganizerPrivacyStatus,
  type OrganizerPurpose,
  type OrganizerSnapshot,
  type OrganizerStrategicGoal,
  type OrganizerTactical,
  type RemoveAssociationSelector,
  type TacticalAction,
  type TacticalAssociation,
  type UpdateGoalInput,
  type UpdatePurposeInput,
  type UpdateTacticalActionInput,
  type UpdateTacticalInput
} from '../shared/types'

export interface OpenAssociationResult {
  handled: boolean
  workspace?: { extensionId: string; workspaceId: string }
  reason?: string
}

export interface OrganizerRpcClient {
  getPrivacyStatus: () => Promise<OrganizerPrivacyStatus>
  lockPrivacy: () => Promise<OrganizerPrivacyStatus>
  getSnapshot: () => Promise<OrganizerSnapshot>
  createPurpose: (input: CreatePurposeInput) => Promise<OrganizerPurpose>
  updatePurpose: (id: string, patch: UpdatePurposeInput) => Promise<OrganizerPurpose>
  deletePurpose: (id: string) => Promise<{ ok: true }>
  setPurposePrivate: (id: string, isPrivate: boolean) => Promise<OrganizerPurpose>
  createGoal: (input: CreateGoalInput) => Promise<OrganizerStrategicGoal>
  updateGoal: (id: string, patch: UpdateGoalInput) => Promise<OrganizerStrategicGoal>
  deleteGoal: (id: string) => Promise<{ ok: true }>
  setGoalPrivate: (id: string, isPrivate: boolean) => Promise<OrganizerStrategicGoal>
  createTactical: (input: CreateTacticalInput) => Promise<OrganizerTactical>
  updateTactical: (id: string, patch: UpdateTacticalInput) => Promise<OrganizerTactical>
  deleteTactical: (id: string) => Promise<{ ok: true }>
  setTacticalPrivate: (id: string, isPrivate: boolean) => Promise<OrganizerTactical>
  addJournalEntry: (
    entityType: OrganizerEntityKind,
    entityId: string,
    text: string
  ) => Promise<JournalEntry>
  updateJournalEntry: (
    entityType: OrganizerEntityKind,
    entityId: string,
    entryId: string,
    text: string
  ) => Promise<JournalEntry>
  deleteJournalEntry: (
    entityType: OrganizerEntityKind,
    entityId: string,
    entryId: string
  ) => Promise<{ ok: true }>
  addAssociation: (tacticalId: string, input: AddAssociationInput) => Promise<TacticalAssociation>
  removeAssociation: (
    tacticalId: string,
    selector: RemoveAssociationSelector
  ) => Promise<{ removed: boolean }>
  addAction: (tacticalId: string, input: AddTacticalActionInput) => Promise<TacticalAction>
  updateAction: (
    tacticalId: string,
    actionId: string,
    patch: UpdateTacticalActionInput
  ) => Promise<TacticalAction>
  deleteAction: (tacticalId: string, actionId: string) => Promise<{ deleted: boolean }>
  setActiveItem: (item: OrganizerActiveItem | null) => Promise<OrganizerActiveItem | null>
  openAssociation: (association: {
    source: string
    kind: string
    name?: string
    reference: string
  }) => Promise<OpenAssociationResult>
  listAssociationSources: () => Promise<AssociationSourceDescriptor[]>
  listAssociationRepertoire: (source: string) => Promise<AssociationRepertoireItem[]>
  onChanged: (handler: () => void) => () => void
}

export function createOrganizerRpcClient(rpc: ExtensionRpcApi): OrganizerRpcClient {
  return {
    getPrivacyStatus: () => rpc.call<OrganizerPrivacyStatus>('organizer.getPrivacyStatus'),
    lockPrivacy: () => rpc.call<OrganizerPrivacyStatus>('organizer.lockPrivacy'),
    getSnapshot: () => rpc.call<OrganizerSnapshot>('organizer.getSnapshot'),
    createPurpose: (input) => rpc.call<OrganizerPurpose>('organizer.createPurpose', input),
    updatePurpose: (id, patch) =>
      rpc.call<OrganizerPurpose>('organizer.updatePurpose', { id, ...patch }),
    deletePurpose: (id) => rpc.call<{ ok: true }>('organizer.deletePurpose', { id }),
    setPurposePrivate: (id, isPrivate) =>
      rpc.call<OrganizerPurpose>('organizer.setPurposePrivate', { id, private: isPrivate }),
    createGoal: (input) => rpc.call<OrganizerStrategicGoal>('organizer.createGoal', input),
    updateGoal: (id, patch) =>
      rpc.call<OrganizerStrategicGoal>('organizer.updateGoal', { id, ...patch }),
    deleteGoal: (id) => rpc.call<{ ok: true }>('organizer.deleteGoal', { id }),
    setGoalPrivate: (id, isPrivate) =>
      rpc.call<OrganizerStrategicGoal>('organizer.setGoalPrivate', { id, private: isPrivate }),
    createTactical: (input) => rpc.call<OrganizerTactical>('organizer.createTactical', input),
    updateTactical: (id, patch) =>
      rpc.call<OrganizerTactical>('organizer.updateTactical', { id, ...patch }),
    deleteTactical: (id) => rpc.call<{ ok: true }>('organizer.deleteTactical', { id }),
    setTacticalPrivate: (id, isPrivate) =>
      rpc.call<OrganizerTactical>('organizer.setTacticalPrivate', { id, private: isPrivate }),
    addJournalEntry: (entityType, entityId, text) =>
      rpc.call<JournalEntry>('organizer.addJournalEntry', { entityType, entityId, text }),
    updateJournalEntry: (entityType, entityId, entryId, text) =>
      rpc.call<JournalEntry>('organizer.updateJournalEntry', {
        entityType,
        entityId,
        entryId,
        text
      }),
    deleteJournalEntry: (entityType, entityId, entryId) =>
      rpc.call<{ ok: true }>('organizer.deleteJournalEntry', {
        entityType,
        entityId,
        entryId
      }),
    addAssociation: (tacticalId, input) =>
      rpc.call<TacticalAssociation>('organizer.addAssociation', { tacticalId, ...input }),
    removeAssociation: (tacticalId, selector) =>
      rpc.call<{ removed: boolean }>('organizer.removeAssociation', { tacticalId, ...selector }),
    addAction: (tacticalId, input) =>
      rpc.call<TacticalAction>('organizer.addAction', { tacticalId, ...input }),
    updateAction: (tacticalId, actionId, patch) =>
      rpc.call<TacticalAction>('organizer.updateAction', { tacticalId, actionId, ...patch }),
    deleteAction: (tacticalId, actionId) =>
      rpc.call<{ deleted: boolean }>('organizer.deleteAction', { tacticalId, actionId }),
    setActiveItem: (item) => rpc.call<OrganizerActiveItem | null>('organizer.setActiveItem', item),
    openAssociation: (association) =>
      rpc.call<OpenAssociationResult>('organizer.openAssociation', association),
    listAssociationSources: () =>
      rpc.call<AssociationSourceDescriptor[]>('organizer.listAssociationSources'),
    listAssociationRepertoire: (source) =>
      rpc.call<AssociationRepertoireItem[]>('organizer.listAssociationRepertoire', { source }),
    onChanged: (handler) =>
      rpc.onEvent((event) => {
        if (event.event === EVENT_ORGANIZER_CHANGED) {
          handler()
        }
      })
  }
}
