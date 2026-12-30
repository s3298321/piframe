/**
 * Authoritative shared types for `piframe-organizer` (main backend,
 * Pi extension tools, and workspace renderer).
 */

import type { ExtensionNavigationApi } from '@piframe/navigation'

export const EXTENSION_ID = 'piframe-organizer'
export const ORGANIZER_REL_ROOT = '.pi/piframe-extension-data/piframe-organizer'
export const ORGANIZER_LOG_FILENAME = 'activity.jsonl'
export const EVENT_ORGANIZER_CHANGED = 'organizer.changed'
export const SERVICE_ASSOCIATIONS = 'organizer.associations'
export const SERVICE_PROVIDER_PREFIX = 'organizer.provider.'
export const SERVICE_OPENER_PREFIX = 'organizer.opener.'
export const SERVICE_PRIVACY = 'vault.privacy'

// =============================================================================
// piframe Host Context Contracts (mirrors src/main/extensions/manager.ts,
// src/main/vault/manager.ts, src/shared/types.ts, and ExtensionHost.tsx)
// =============================================================================

export interface ThemeState {
  theme: 'bond' | 'panda' | 'system'
  effectiveAppearance: 'dark' | 'light'
  reducedTransparency: boolean
}

export interface ChatQuote {
  text: string
  source: 'editor' | 'answer' | 'extension' | string
  filePath?: string
  lineStart?: number
  lineEnd?: number
  meta?: Record<string, unknown>
}

export interface FileTreeContextAction {
  id: string
  label: string
  icon?: string
  separatorBefore?: boolean
  checked?: boolean
  disabled?: boolean
  children?: FileTreeContextAction[]
}

export type FileLayerActionResult =
  | { status: 'ok' }
  | { status: 'needs_auth'; mode: 'setup' | 'unlock'; reason?: string }
  | { status: 'error'; message: string }

export interface VaultFileLayerStatus {
  registered: boolean
  extensionId: string | null
  label: string | null
  initialized: boolean
  locked: boolean
  promptEntryUrl: string | null
  protectedFileCount: number
}

export interface VaultTreeNode {
  path: string
  name: string
  kind: 'file' | 'folder'
  extension: string
  size?: number
  mtimeMs?: number
  badge?: string
  protected?: boolean
  contextActions?: FileTreeContextAction[]
  children?: VaultTreeNode[]
}

export interface VaultWatchEvent {
  type: 'tree-changed' | 'file-changed' | 'file-removed'
  path?: string
  mtimeMs?: number
}

export type BackendRpcHandler = (params: unknown) => Promise<unknown> | unknown

export interface FileTreeContextActionProvider {
  getContextActions: (
    vaultPath: string,
    node: VaultTreeNode
  ) => FileTreeContextAction[] | Promise<FileTreeContextAction[]>
  runContextAction: (
    vaultPath: string,
    actionId: string,
    logicalRelPath: string
  ) => Promise<FileLayerActionResult> | FileLayerActionResult
}

export interface ExtensionBackendServicesApi {
  register: (name: string, handlers: Record<string, BackendRpcHandler>) => () => void
  has: (name: string) => boolean
  list: () => string[]
  call: <T = unknown>(name: string, method: string, params?: unknown) => Promise<T>
  onChanged: (cb: (services: string[]) => void) => () => void
}

export interface ExtensionBackendFileLayerApi {
  getStatus: () => VaultFileLayerStatus
  onStatusChanged: (cb: (status: VaultFileLayerStatus) => void) => () => void
  lock: () => void
}

export interface OrganizerPrivacyStatus {
  available: boolean
  initialized: boolean
  locked: boolean
}

export interface OrganizerPrivacyClient {
  getStatus: () => Promise<OrganizerPrivacyStatus>
  lock: () => Promise<OrganizerPrivacyStatus>
  makeFilePrivate: (logicalRelPath: string) => Promise<{ encryptedRelPath: string }>
  makeFilePublic: (logicalRelPath: string) => Promise<{ relPath: string }>
  readPrivateText: (logicalRelPath: string) => Promise<string>
  writePrivateText: (
    logicalRelPath: string,
    content: string
  ) => Promise<{ encryptedRelPath: string }>
  renamePrivateFile: (
    oldLogicalRelPath: string,
    newLogicalRelPath: string
  ) => Promise<{ encryptedRelPath: string }>
  deletePrivateFile: (logicalRelPath: string) => Promise<{ deleted: boolean }>
}

export interface ExtensionBackendSettingsApi {
  getAll: (
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Record<string, unknown>
  get: (
    key: string,
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => unknown
  set: (
    key: string,
    value: unknown,
    scope?: 'user' | 'project',
    target?: 'piframe' | 'pi'
  ) => void
  delete: (key: string, scope?: 'user' | 'project', target?: 'piframe' | 'pi') => void
  reset: (scope?: 'user' | 'project', target?: 'piframe' | 'pi') => void
}

export interface PiframeMainContext {
  extensionId: string
  extensionDir: string
  vaultPath: string | null
  registerRpc: (method: string, handler: BackendRpcHandler) => void
  emit: (event: string, payload?: unknown) => void
  settings: ExtensionBackendSettingsApi
  services: ExtensionBackendServicesApi
  fileLayer: ExtensionBackendFileLayerApi
  registerFileTreeContextActions: (provider: FileTreeContextActionProvider) => () => void
}

export interface ExtensionRpcApi {
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  onEvent: (handler: (event: { extensionId: string; event: string; payload?: unknown }) => void) => () => void
}

export interface ExtensionSettingsApi {
  getAll: (
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Promise<Record<string, unknown>>
  get: <T = unknown>(
    key: string,
    scope?: 'user' | 'project' | 'effective',
    target?: 'piframe' | 'pi'
  ) => Promise<T | undefined>
  set: (
    key: string,
    value: unknown,
    scope?: 'user' | 'project',
    target?: 'piframe' | 'pi'
  ) => Promise<void>
  delete: (key: string, scope?: 'user' | 'project', target?: 'piframe' | 'pi') => Promise<void>
  reset: (scope?: 'user' | 'project', target?: 'piframe' | 'pi') => Promise<void>
  onChange?: (handler: (event: { extensionId: string; scope: 'user' | 'project' }) => void) => () => void
}

export interface SettingsTabExtensionContext {
  readonly kind: 'settingsTab'
  readonly extensionId: string
  readonly tabId: string
  readonly tabKey: `ext:${string}:${string}`
  readonly vaultPath: string | null
  readonly projectTrusted: boolean
  readonly theme: ThemeState
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly onThemeChange: (handler: (theme: ThemeState) => void) => () => void
  readonly onOpenSettings: (tab?: string) => void
  readonly onClose: () => void
}

export const SETTING_STRATEGIC_GOALS_ENABLED = 'strategicGoalsEnabled'
export const SETTING_PURPOSES_ENABLED = 'purposesEnabled'

export interface ExtensionServicesApi {
  has: (name: string) => Promise<boolean>
  list: () => Promise<string[]>
  call: <T = unknown>(name: string, method: string, params?: unknown) => Promise<T>
  onChanged: (cb: (services: string[]) => void) => () => void
}

export interface ExtensionFileLayerApi {
  getStatus: () => Promise<VaultFileLayerStatus>
  onStatusChanged: (cb: (status: VaultFileLayerStatus) => void) => () => void
  requestAuth: (opts?: { mode?: 'unlock' | 'setup'; reason?: string }) => Promise<boolean>
  lock: () => Promise<void>
}

export interface WorkspaceExtensionContext {
  readonly kind: 'workspace'
  readonly extensionId: string
  readonly workspaceId: string
  readonly vaultPath: string
  readonly theme: ThemeState
  readonly textScale: number
  readonly vault: {
    getTree: () => Promise<VaultTreeNode[]>
    watch: (handler: (event: VaultWatchEvent) => void) => () => void
  }
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly services: ExtensionServicesApi
  readonly fileLayer: ExtensionFileLayerApi
  readonly navigation?: ExtensionNavigationApi
  readonly chat: {
    askAbout: (quote: ChatQuote) => void
    openChat: () => void
  }
  readonly onThemeChange: (handler: (theme: ThemeState) => void) => () => void
  readonly onTextScaleChange: (handler: (scale: number) => void) => () => void
  readonly onUpdateTextScale: (scale: number) => void
  readonly onRevealInFinder: (relPath: string) => void
  readonly onOpenExternal: (url: string) => Promise<void>
  readonly onSelectFile: (relPath: string) => void
  readonly onOpenWorkspace: (extensionId: string, workspaceId: string) => void
  readonly onOpenSettings: (tab?: string) => void
}

// =============================================================================
// Organizer Domain Types
// =============================================================================

export type OrganizerCollection = 'purposes' | 'goals' | 'tacticals'
export type OrganizerEntityKind = 'purpose' | 'goal' | 'tactical'

export type TacticalState =
  | 'requires_action'
  | 'action_planned'
  | 'requires_routine'
  | 'waiting'
  | 'benched'
  | 'done'

export type TacticalActionStatus = 'planned' | 'done' | 'cancelled'

export interface TacticalAction {
  id: string
  label: string
  /** null, date-only 'YYYY-MM-DD', or local datetime 'YYYY-MM-DDTHH:mm' */
  dueAt: string | null
  status: TacticalActionStatus
  createdAt: string
  updatedAt: string
}

export type OrganizerEntityStatus = 'active' | 'archived'
export type StrategicGoalStatus = OrganizerEntityStatus

export interface JournalEntry {
  id: string
  timestamp: string
  text: string
  updatedAt?: string
}

export interface TacticalAssociation {
  id: string
  source: string
  kind: string
  name: string
  reference: string
  addedAt: string
}

export interface AssociationSourceDescriptor {
  source: string
  label: string
}

export interface AssociationRepertoireItem {
  source: string
  kind: string
  name: string
  reference: string
}

export interface OrganizerPurpose {
  id: string
  title: string
  definition: string
  status: OrganizerEntityStatus
  journal: JournalEntry[]
  private: boolean
  createdAt: string
  updatedAt: string
}

export interface OrganizerStrategicGoal {
  id: string
  purposeId: string | null
  title: string
  definition: string
  result: string
  targetDate: string | null
  status: StrategicGoalStatus
  journal: JournalEntry[]
  private: boolean
  createdAt: string
  updatedAt: string
}

export interface OrganizerTactical {
  id: string
  strategicGoalId: string | null
  title: string
  objective: string
  result: string
  targetDate: string | null
  state: TacticalState
  status: OrganizerEntityStatus
  associations: TacticalAssociation[]
  actions: TacticalAction[]
  journal: JournalEntry[]
  private: boolean
  createdAt: string
  updatedAt: string
}

export interface OrganizerLockedNames {
  purposes: Record<string, string>
  goals: Record<string, string>
}

export interface OrganizerSnapshot {
  purposes: OrganizerPurpose[]
  goals: OrganizerStrategicGoal[]
  tacticals: OrganizerTactical[]
  lockedPrivateCount: number
  lockedNameById: OrganizerLockedNames
}

export interface OrganizerActiveItem {
  kind: OrganizerEntityKind
  id: string
}

export type OrganizerNavigationAction = 'open_item' | 'close_item' | 'set_filters'

export interface OrganizerOpenItemPayload {
  entityType: OrganizerEntityKind
  id: string
}

export interface OrganizerSetFiltersPayload {
  purposeFilter?: string
  goalFilter?: string | null
  showArchived?: boolean
  clearAll?: boolean
}

export interface OrganizerFilterState {
  purposeFilter: string
  goalFilter: string | null
  showArchived: boolean
}

export interface CreatePurposeInput {
  title: string
  definition?: string
  status?: OrganizerEntityStatus
  private?: boolean
}

export interface UpdatePurposeInput {
  title?: string
  definition?: string
  status?: OrganizerEntityStatus
  expectedUpdatedAt?: string
}

export interface CreateGoalInput {
  purposeId?: string | null
  title: string
  definition?: string
  result?: string
  targetDate?: string | null
  status?: StrategicGoalStatus
  private?: boolean
}

export interface UpdateGoalInput {
  purposeId?: string | null
  title?: string
  definition?: string
  result?: string
  targetDate?: string | null
  status?: StrategicGoalStatus
  expectedUpdatedAt?: string
}

export interface CreateTacticalInput {
  strategicGoalId?: string | null
  title: string
  objective?: string
  result?: string
  targetDate?: string | null
  state?: TacticalState
  status?: OrganizerEntityStatus
  private?: boolean
}

export interface UpdateTacticalInput {
  strategicGoalId?: string | null
  title?: string
  objective?: string
  result?: string
  targetDate?: string | null
  state?: TacticalState
  status?: OrganizerEntityStatus
  expectedUpdatedAt?: string
}

export interface AddAssociationInput {
  source: string
  kind: string
  name: string
  reference: string
}

export interface RemoveAssociationSelector {
  associationId?: string
  source?: string
  kind?: string
  reference?: string
}

export interface AddTacticalActionInput {
  label: string
  dueAt?: string | null
  status?: TacticalActionStatus
}

export interface UpdateTacticalActionInput {
  label?: string
  dueAt?: string | null
  status?: TacticalActionStatus
}

export interface SourceAssociationMatch {
  tacticalId: string
  title: string
  state: TacticalState
  strategicGoalId: string | null
  private: boolean
  associations: TacticalAssociation[]
}

// =============================================================================
// Activity Log Types
// =============================================================================

export type OrganizerLogActor = 'user' | 'agent'

export type OrganizerLogAction =
  | 'created'
  | 'updated'
  | 'archived'
  | 'unarchived'
  | 'state_changed'
  | 'target_date_added'
  | 'target_date_changed'
  | 'target_date_removed'
  | 'reparented'
  | 'deleted'
  | 'journal_added'
  | 'journal_updated'
  | 'journal_deleted'
  | 'association_added'
  | 'association_removed'
  | 'action_added'
  | 'action_updated'
  | 'action_deleted'

export interface OrganizerLogFieldChange {
  field: string
  from: unknown
  to: unknown
}

export interface OrganizerLogEntry {
  id: string
  timestamp: string
  actor: OrganizerLogActor
  action: OrganizerLogAction
  entityType: OrganizerEntityKind
  entityId: string
  entityTitle: string
  summary: string
  changes?: OrganizerLogFieldChange[]
  details?: Record<string, unknown>
}
