/**
 * Authoritative shared types and host contracts for `piframe-calendar`
 * (main backend, sync engine, Pi tools, workspace renderer, and settings tab).
 */

import type { ExtensionNavigationApi } from '@piframe/navigation'

export const EXTENSION_ID = 'piframe-calendar'
export const EVENT_CALENDAR_CHANGED = 'calendar.changed'
export const EVENT_CALENDAR_SYNC_STATUS = 'calendar.syncStatus'

// =============================================================================
// Calendar Domain Types
// =============================================================================

export type CalendarEventStatus = 'confirmed' | 'tentative' | 'cancelled'

export interface CalendarAttendee {
  email: string
  name?: string
  responseStatus?: 'needsAction' | 'declined' | 'tentative' | 'accepted' | string
  organizer?: boolean
  self?: boolean
  optional?: boolean
}

export interface CalendarRecurrence {
  rrule: string
  exdates?: string[]
  rdates?: string[]
  timezone?: string
}

export interface CalendarEventRemoteMeta {
  provider?: string
  serverName?: string
  calendarId?: string
  eventId?: string
  iCalUid?: string
  etag?: string
  htmlLink?: string
  recurringEventId?: string
  updatedAt?: string
  syncedAt?: string
}

export interface CalendarRemoteLink {
  serverName: string
  remoteCalendarId: string
  remoteCalendarName?: string
  syncDirection?: CalendarSyncDirection
  syncToken?: string
  lastSyncedAt?: string
}

export interface CalendarRecord {
  id: string
  name: string
  color: string
  description?: string
  timezone?: string
  visible?: boolean
  isDefault?: boolean
  remote?: CalendarRemoteLink
  createdAt: string
  updatedAt: string
}

export interface CalendarEvent {
  id: string
  calendarId: string
  title: string
  /** `YYYY-MM-DD` for all-day events, ISO 8601 date-time for timed events. */
  start: string
  /** Exclusive `YYYY-MM-DD` for all-day events, ISO 8601 date-time for timed events. */
  end: string
  allDay: boolean
  timezone?: string
  location?: string
  status?: CalendarEventStatus
  attendees?: CalendarAttendee[]
  recurrence?: CalendarRecurrence
  recurringEventId?: string
  remoteRecurringEventId?: string
  originalStartTime?: string
  remote?: CalendarEventRemoteMeta
  createdAt?: string
  updatedAt?: string
  /** Markdown body stored below YAML frontmatter. */
  description: string
  /** Runtime path metadata (never serialized into frontmatter). */
  filePath?: string
}

export interface CalendarOccurrence {
  occurrenceId: string
  eventId: string
  masterEventId: string
  calendarId: string
  start: string
  end: string
  startMs: number
  endMs: number
  originalStart: string
  allDay: boolean
  isRecurring: boolean
  isException: boolean
  event: CalendarEvent
}

export interface CalendarTombstone {
  id: string
  calendarId: string
  deletedAt: string
  remote?: CalendarEventRemoteMeta
}

export interface CreateCalendarInput {
  id?: string
  name: string
  color?: string
  description?: string
  timezone?: string
  visible?: boolean
  isDefault?: boolean
  remote?: CalendarRemoteLink
}

export interface UpdateCalendarInput {
  name?: string
  color?: string
  description?: string | null
  timezone?: string | null
  visible?: boolean
  isDefault?: boolean
  remote?: CalendarRemoteLink | null
}

export interface CreateEventInput {
  id?: string
  calendarId: string
  title: string
  start: string
  end: string
  allDay?: boolean
  timezone?: string
  location?: string
  status?: CalendarEventStatus
  attendees?: CalendarAttendee[]
  recurrence?: CalendarRecurrence
  recurringEventId?: string
  remoteRecurringEventId?: string
  originalStartTime?: string
  remote?: CalendarEventRemoteMeta
  description?: string
  extraFrontmatter?: Record<string, unknown>
}

export interface UpdateEventInput {
  calendarId?: string
  title?: string
  start?: string
  end?: string
  allDay?: boolean
  timezone?: string | null
  location?: string | null
  status?: CalendarEventStatus
  attendees?: CalendarAttendee[] | null
  recurrence?: CalendarRecurrence | null
  recurringEventId?: string | null
  remoteRecurringEventId?: string | null
  originalStartTime?: string | null
  remote?: CalendarEventRemoteMeta | null
  description?: string
  extraFrontmatter?: Record<string, unknown>
  expectedUpdatedAt?: string
}

// =============================================================================
// Sync & Settings Types
// =============================================================================

export type McpCalendarPresetId = 'composio-google-calendar' | 'composio-tool-router' | 'custom'
export type McpCalendarPresetSetting = 'auto' | McpCalendarPresetId

export interface CustomMcpToolMapping {
  listCalendars?: string
  listEvents?: string
  createEvent?: string
  updateEvent?: string
  deleteEvent?: string
  metaSearchTool?: string
  metaExecuteTool?: string
  argMap?: Record<string, Record<string, string>>
}

export type CalendarSyncDirection = 'two-way' | 'pull-only' | 'push-only'
export type CalendarConflictPolicy = 'last-write-wins' | 'prefer-remote' | 'prefer-local'

export interface CalendarLinkedCalendar {
  localCalendarId: string
  remoteCalendarId: string
  remoteCalendarName?: string
  enabled: boolean
  direction?: CalendarSyncDirection
}

export interface CalendarSyncSettings {
  enabled: boolean
  serverName: string | null
  preset: McpCalendarPresetSetting
  customMapping?: CustomMcpToolMapping
  direction: CalendarSyncDirection
  conflictPolicy: CalendarConflictPolicy
  intervalMinutes: number
  lookbackDays: number
  lookaheadDays: number
  linkedCalendars: CalendarLinkedCalendar[]
}

export type CalendarViewMode = 'month' | 'week' | 'day' | 'agenda'

export interface CalendarUiSettings {
  defaultView: CalendarViewMode
  weekStartsOn: 0 | 1 | 2 | 3 | 4 | 5 | 6
  defaultTimezone: string
  workingHoursStart: number
  workingHoursEnd: number
  showWeekNumbers: boolean
  defaultEventDurationMinutes: number
  timeFormat?: '12h' | '24h'
}

export interface RemoteCalendarInfo {
  id: string
  name: string
  color?: string
  timezone?: string
  primary?: boolean
  accessRole?: string
  description?: string
}

export interface RemoteEventRecord {
  remoteId: string
  calendarId: string
  title: string
  start: string
  end: string
  allDay: boolean
  timezone?: string
  location?: string
  description?: string
  status?: CalendarEventStatus
  attendees?: CalendarAttendee[]
  recurrence?: CalendarRecurrence
  recurringEventId?: string
  originalStartTime?: string
  iCalUid?: string
  etag?: string
  htmlLink?: string
  updatedAt?: string
  deleted?: boolean
  raw?: unknown
}

export type OutboxOperationKind = 'create' | 'update' | 'delete'

export interface OutboxOperation {
  id: string
  kind: OutboxOperationKind
  eventId: string
  calendarId: string
  remoteCalendarId?: string
  remoteEventId?: string
  payload?: Partial<CalendarEvent>
  attempts: number
  lastError?: string
  createdAt: string
  updatedAt: string
}

export type SyncLogLevel = 'info' | 'warning' | 'error' | 'conflict'

export interface SyncLogEntry {
  id: string
  timestamp: string
  level: SyncLogLevel
  action: string
  message: string
  calendarId?: string
  eventId?: string
  details?: Record<string, unknown>
}

export interface CalendarSyncStateFile {
  version: 1
  syncTokens: Record<string, string>
  lastSyncedAtByCalendar: Record<string, string>
  syncedEventHashes?: Record<string, string>
  outbox: OutboxOperation[]
  tombstones: CalendarTombstone[]
  log: SyncLogEntry[]
}

export type CalendarSyncState = 'disabled' | 'idle' | 'syncing' | 'auth_required' | 'error'

export interface CalendarSyncSummary {
  pulled: number
  pushed: number
  deleted: number
  conflicts: number
  errors: number
  startedAt: string
  finishedAt: string
  durationMs: number
}

export interface CalendarSyncStatusSnapshot {
  state: CalendarSyncState
  enabled: boolean
  serverName: string | null
  resolvedPreset: McpCalendarPresetId | null
  lastSyncedAt: string | null
  lastError: string | null
  authLayer?: 'mcp' | 'toolkit' | null
  connectUrl?: string | null
  nextRetryAt?: string | null
  pendingOutboxCount: number
  linkedCalendarCount?: number
  lastSummary: CalendarSyncSummary | null
}

export interface CalendarProbeResult {
  ok: boolean
  serverName: string
  detectedPreset: McpCalendarPresetId | null
  toolCount: number
  toolsFound?: string[]
  matchedTools: Record<string, string | null>
  calendars: RemoteCalendarInfo[]
  needsAuth?: boolean
  authLayer?: 'mcp' | 'toolkit'
  connectUrl?: string
  error?: string
}

export interface CalendarSnapshot {
  calendars: CalendarRecord[]
  occurrences: CalendarOccurrence[]
  events: CalendarEvent[]
  syncStatus: CalendarSyncStatusSnapshot
  uiSettings: CalendarUiSettings
  syncSettings: CalendarSyncSettings
  generatedAt: string
}

// =============================================================================
// piframe Host Context Contracts (mirrors src/main/extensions/manager.ts,
// src/shared/types.ts, and src/renderer/extensions/ExtensionHost.tsx)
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

export interface ProjectTreeNode {
  path: string
  name: string
  kind: 'file' | 'folder'
  extension: string
  size?: number
  mtimeMs?: number
  badge?: string
  protected?: boolean
  children?: ProjectTreeNode[]
}

export interface ProjectWatchEvent {
  type: 'tree-changed' | 'file-changed' | 'file-removed'
  path?: string
  mtimeMs?: number
}

export interface FileStatResult {
  path: string
  name: string
  extension: string
  size: number
  mtimeMs: number
  hash: string
}

export interface FileTextResult extends FileStatResult {
  content: string
}

export interface FileBytesResult extends FileStatResult {
  bytes: Uint8Array
}

export type FileWriteResult =
  | {
      status: 'ok'
      mtimeMs: number
      hash: string
    }
  | {
      status: 'conflict'
      diskContent: string
      diskMtimeMs: number
      diskHash: string
    }

export type FileBinaryWriteResult =
  | {
      status: 'ok'
      mtimeMs: number
      hash: string
    }
  | {
      status: 'conflict'
      diskMtimeMs: number
      diskHash: string
    }

export type ExtensionSettingsScope = 'user' | 'project'
export type ExtensionSettingsReadScope = ExtensionSettingsScope | 'effective'
export type ExtensionSettingsTarget = 'piframe' | 'pi'
export type ExtensionSecretSource = 'stored' | 'env' | 'command' | 'none'

export interface ExtensionSecretStatus {
  key: string
  configured: boolean
  source: ExtensionSecretSource
  envVar?: string
  maskedPreview?: string
}

export interface PiframeExtensionSettingsChangedEvent {
  extensionId: string
  target: ExtensionSettingsTarget
  scope: ExtensionSettingsScope | 'secret'
  key?: string
}

export type BackendRpcHandler = (params: unknown) => Promise<unknown> | unknown

export interface ExtensionBackendSettingsApi {
  getAll: (
    scope?: ExtensionSettingsReadScope,
    target?: ExtensionSettingsTarget
  ) => Record<string, unknown>
  get: (
    key: string,
    scope?: ExtensionSettingsReadScope,
    target?: ExtensionSettingsTarget
  ) => unknown
  set: (
    key: string,
    value: unknown,
    scope?: ExtensionSettingsScope,
    target?: ExtensionSettingsTarget
  ) => void
  delete: (
    key: string,
    scope?: ExtensionSettingsScope,
    target?: ExtensionSettingsTarget
  ) => void
  reset: (scope?: ExtensionSettingsScope, target?: ExtensionSettingsTarget) => void
  getSecretStatus: (
    key: string,
    envVar?: string,
    target?: ExtensionSettingsTarget
  ) => ExtensionSecretStatus
  listSecrets: (target?: ExtensionSettingsTarget) => ExtensionSecretStatus[]
  setSecret: (
    key: string,
    value: string,
    target?: ExtensionSettingsTarget
  ) => ExtensionSecretStatus
  deleteSecret: (key: string, target?: ExtensionSettingsTarget) => void
  resolveSecret: (
    key: string,
    envVar?: string,
    target?: ExtensionSettingsTarget
  ) => string | undefined
  onChange: (handler: (event: PiframeExtensionSettingsChangedEvent) => void) => () => void
}

export interface ExtensionBackendFilesApi {
  stat: (relPath: string) => FileStatResult
  readText: (relPath: string) => FileTextResult
  readBytes: (relPath: string) => FileBytesResult
  writeText: (relPath: string, content: string, expectedHash?: string | null) => FileWriteResult
  writeBytes: (
    relPath: string,
    bytes: Uint8Array,
    expectedHash?: string | null
  ) => FileBinaryWriteResult
}

export interface ExtensionMcpServerSummary {
  name: string
  scope: 'global' | 'project'
  enabled: boolean
  transport: 'stdio' | 'http'
  usesOAuth: boolean
  hasStoredOAuthCredentials: boolean
  description?: string
  authProvider?: string
}

export interface ExtensionMcpToolDescriptor {
  name: string
  title?: string
  description?: string
  inputSchema: Record<string, unknown>
}

export type ExtensionMcpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'audio'; data: string; mimeType: string }
  | {
      type: 'resource_link'
      uri: string
      name: string
      title?: string
      description?: string
      mimeType?: string
      size?: number
    }
  | {
      type: 'resource'
      resource:
        | { uri: string; mimeType?: string; text: string }
        | { uri: string; mimeType?: string; blob: string }
    }

export interface ExtensionMcpToolCallResult {
  content: ExtensionMcpContentBlock[]
  structuredContent?: unknown
  isError?: boolean
}

export interface ExtensionMcpCallOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

export interface ExtensionBackendMcpApi {
  listServers: () => ExtensionMcpServerSummary[]
  listTools: (
    serverName: string,
    options?: ExtensionMcpCallOptions
  ) => Promise<ExtensionMcpToolDescriptor[]>
  callTool: (
    serverName: string,
    toolName: string,
    args?: Record<string, unknown>,
    options?: ExtensionMcpCallOptions
  ) => Promise<ExtensionMcpToolCallResult>
}

export interface PiframeMainContext {
  extensionId: string
  extensionDir: string
  projectPath: string | null
  registerRpc: (method: string, handler: BackendRpcHandler) => void
  emit: (event: string, payload?: unknown) => void
  settings: ExtensionBackendSettingsApi
  files: ExtensionBackendFilesApi
  mcp: ExtensionBackendMcpApi
  onSystemResume: (handler: () => void) => () => void
}

export interface ExtensionRpcApi {
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  onEvent: (
    handler: (event: { extensionId: string; event: string; payload?: unknown }) => void
  ) => () => void
}

export interface ExtensionSettingsApi {
  getAll: (
    scope?: ExtensionSettingsReadScope,
    target?: ExtensionSettingsTarget
  ) => Promise<Record<string, unknown>>
  get: <T = unknown>(
    key: string,
    scope?: ExtensionSettingsReadScope,
    target?: ExtensionSettingsTarget
  ) => Promise<T | undefined>
  set: (
    key: string,
    value: unknown,
    scope?: ExtensionSettingsScope,
    target?: ExtensionSettingsTarget
  ) => Promise<void>
  delete: (
    key: string,
    scope?: ExtensionSettingsScope,
    target?: ExtensionSettingsTarget
  ) => Promise<void>
  reset: (scope?: ExtensionSettingsScope, target?: ExtensionSettingsTarget) => Promise<void>
  getSecretStatus?: (
    key: string,
    envVar?: string,
    target?: ExtensionSettingsTarget
  ) => Promise<ExtensionSecretStatus>
  listSecrets?: (target?: ExtensionSettingsTarget) => Promise<ExtensionSecretStatus[]>
  setSecret?: (
    key: string,
    value: string,
    target?: ExtensionSettingsTarget
  ) => Promise<ExtensionSecretStatus>
  deleteSecret?: (key: string, target?: ExtensionSettingsTarget) => Promise<void>
  onChange?: (handler: (event: PiframeExtensionSettingsChangedEvent) => void) => () => void
}

export interface WorkspaceExtensionContext {
  readonly kind: 'workspace'
  readonly extensionId: string
  readonly workspaceId: string
  readonly projectPath: string
  readonly theme: ThemeState
  readonly textScale: number
  readonly project: {
    getTree: () => Promise<ProjectTreeNode[]>
    watch: (handler: (event: ProjectWatchEvent) => void) => () => void
  }
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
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

export interface SettingsTabExtensionContext {
  readonly kind: 'settingsTab'
  readonly extensionId: string
  readonly tabId: string
  readonly tabKey: `ext:${string}:${string}`
  readonly projectPath: string | null
  readonly projectTrusted: boolean
  readonly theme: ThemeState
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly onThemeChange: (handler: (theme: ThemeState) => void) => () => void
  readonly onOpenSettings: (tab?: string) => void
  readonly onClose: () => void
}

// =============================================================================
// Cross-Surface Awareness & Navigation Bridge
// =============================================================================

export interface CalendarActiveContext {
  view: CalendarViewMode
  anchorDate: string
  selectedEventId: string | null
  selectedCalendarIds: string[]
  activeEventTitle?: string
}

export interface CalendarNavigationPayload {
  view?: CalendarViewMode
  date?: string
  eventId?: string
  calendarId?: string
  action?: 'open_event' | 'create_event' | 'set_view' | 'go_to_date'
  prefill?: Partial<CreateEventInput>
}

export interface CalendarMutationEvent {
  localCalendarId: string
  localEventId: string
  action: 'create' | 'update' | 'delete'
  remoteCalendarId?: string
  remoteEventId?: string
}

export interface CalendarGlobalBridge {
  projectPath?: string | null
  getActiveContext: () => CalendarActiveContext | null
  notifyChanged?: () => void
  notifyMutation?: (mutation: CalendarMutationEvent) => void
  syncNow?: () => Promise<CalendarSyncStatusSnapshot>
  navigate?: (payload: CalendarNavigationPayload) => Promise<void> | void
}
