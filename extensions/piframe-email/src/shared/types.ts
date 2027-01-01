/**
 * Authoritative shared types and host contracts for `piframe-email`
 * (main backend, sync engine, Pi tools, workspace renderer, settings tab, and chat block).
 */

import type { ExtensionNavigationApi } from '@piframe/navigation'

export const EXTENSION_ID = 'piframe-email'
export const EVENT_EMAIL_CHANGED = 'email.changed'
export const EVENT_EMAIL_DRAFT_CHANGED = 'email.draftChanged'
export const EVENT_EMAIL_SYNC_STATUS = 'email.syncStatus'

export const ACCOUNT_COLORS = [
  '#5ea8ff',
  '#78bd91',
  '#f1be58',
  '#f08f88',
  '#b898ff',
  '#4d9abf',
  '#d489c8',
  '#8fa3ad'
] as const

// =============================================================================
// Email Domain Types
// =============================================================================

export type EmailFolder = 'inbox' | 'sent' | 'archive' | 'trash'
export type EmailViewFilter = 'inbox' | 'unread' | 'starred' | 'sent' | 'drafts' | 'archive' | 'trash'

export interface EmailAddress {
  email: string
  name?: string
}

export interface EmailAttachmentMeta {
  id?: string
  filename: string
  mimeType?: string
  size?: number
}

export type McpEmailPresetId =
  | 'composio-gmail'
  | 'composio-outlook'
  | 'composio-tool-router'
  | 'custom'

export type McpEmailPresetSetting = 'auto' | McpEmailPresetId

export interface CustomEmailMcpToolMapping {
  getProfile?: string
  listMessages?: string
  searchMessages?: string
  getMessage?: string
  sendEmail?: string
  replyEmail?: string
  modifyMessage?: string
  moveMessage?: string
  trashMessage?: string
  argMap?: Record<string, Record<string, string>>
}

export interface EmailAccountSyncBinding {
  accountId: string
  enabled: boolean
  serverName: string
  preset: McpEmailPresetSetting
  toolkit?: string
  connectedAccountId?: string
  customTools?: CustomEmailMcpToolMapping
}

export interface EmailAccountRecord {
  id: string
  name: string
  email: string
  color: string
  visible: boolean
  isDefault: boolean
  signature?: string
  resolvedPreset?: McpEmailPresetId
  lastSyncedAt?: string
  createdAt: string
  updatedAt: string
}

export interface EmailAccountView extends EmailAccountRecord {
  binding?: EmailAccountSyncBinding
  syncStatus?: AccountSyncStatus
  unreadCount: number
}

export interface EmailMessageSummary {
  id: string
  accountId: string
  threadId: string
  remoteId?: string
  remoteThreadId?: string
  folder: EmailFolder
  labels: string[]
  from: EmailAddress
  to: EmailAddress[]
  cc?: EmailAddress[]
  bcc?: EmailAddress[]
  replyTo?: EmailAddress[]
  subject: string
  snippet: string
  date: string
  isRead: boolean
  isStarred: boolean
  hasAttachments: boolean
  attachments?: EmailAttachmentMeta[]
  syncedAt?: string
  updatedAt: string
}

export interface EmailMessageDetail extends EmailMessageSummary {
  textBody: string
  htmlBody?: string
  messageIdHeader?: string
  inReplyTo?: string
  references?: string[]
}

export interface EmailThreadSummary {
  threadId: string
  accountId: string
  subject: string
  participants: EmailAddress[]
  snippet: string
  latestDate: string
  messageCount: number
  unreadCount: number
  isStarred: boolean
  hasAttachments: boolean
  folder: EmailFolder
  labels: string[]
  messageIds: string[]
}

export type EmailDraftStatus = 'draft' | 'sending' | 'sent' | 'discarded' | 'failed'

export interface EmailDraft {
  id: string
  accountId: string
  to: EmailAddress[]
  cc: EmailAddress[]
  bcc: EmailAddress[]
  subject: string
  body: string
  replyToMessageId?: string
  threadId?: string
  remoteThreadId?: string
  status: EmailDraftStatus
  lastError?: string
  sentAt?: string
  sentMessageId?: string
  createdAt: string
  updatedAt: string
}

export interface CreateDraftInput {
  accountId?: string
  to: EmailAddress[] | string
  cc?: EmailAddress[] | string
  bcc?: EmailAddress[] | string
  subject: string
  body: string
  replyToMessageId?: string
  threadId?: string
  remoteThreadId?: string
}

export interface UpdateDraftInput {
  id: string
  accountId?: string
  to?: EmailAddress[] | string
  cc?: EmailAddress[] | string
  bcc?: EmailAddress[] | string
  subject?: string
  body?: string
  replyToMessageId?: string | null
  threadId?: string | null
  remoteThreadId?: string | null
}

export interface SendDirectEmailInput {
  accountId?: string
  to: EmailAddress[] | string
  cc?: EmailAddress[] | string
  bcc?: EmailAddress[] | string
  subject: string
  body: string
  replyToMessageId?: string
  threadId?: string
  remoteThreadId?: string
}

// =============================================================================
// Sync, Settings & Probe Types
// =============================================================================

export type EmailSyncState = 'disabled' | 'idle' | 'syncing' | 'auth_required' | 'error'

export interface AccountSyncStatus {
  accountId: string
  state: EmailSyncState
  enabled: boolean
  serverName: string | null
  resolvedPreset: McpEmailPresetId | null
  toolkit?: string | null
  lastSyncedAt: string | null
  lastError: string | null
  authLayer?: 'mcp' | 'toolkit' | null
  connectUrl?: string | null
  nextRetryAt?: string | null
  pendingOutboxCount: number
}

export interface EmailSyncStatusSnapshot {
  state: EmailSyncState
  enabled: boolean
  lastSyncedAt: string | null
  lastError: string | null
  pendingOutboxCount: number
  accounts: Record<string, AccountSyncStatus>
}

export interface EmailSyncSettings {
  enabled: boolean
  accounts: EmailAccountSyncBinding[]
  pollIntervalSeconds: number
  autoPushOnChange: boolean
  lookbackDays: number
  maxMessagesPerAccount: number
}

export interface EmailUiSettings {
  defaultView: Exclude<EmailViewFilter, 'trash'>
  density: 'comfortable' | 'compact'
  readingPaneLayout: 'right' | 'bottom'
  blockRemoteImages: boolean
  markReadOnOpen: boolean
  defaultSignature: string
}

export interface EmailSnapshot {
  accounts: EmailAccountView[]
  threads: EmailThreadSummary[]
  drafts: EmailDraft[]
  folderCounts: Record<EmailViewFilter, number>
  syncStatus: EmailSyncStatusSnapshot
  uiSettings: EmailUiSettings
  syncSettings: EmailSyncSettings
  generatedAt: string
}

export interface DiscoveredToolkitInfo {
  toolkit: string
  connected: boolean
  status?: string
  connectUrl?: string
  email?: string
  displayName?: string
  matchedTools: Record<string, string | null>
}

export interface EmailProbeResult {
  ok: boolean
  serverName: string
  detectedPreset: McpEmailPresetId | null
  toolkit?: string | null
  profileEmail?: string | null
  profileName?: string | null
  toolCount: number
  toolsFound?: string[]
  matchedTools: Record<string, string | null>
  discoveredToolkits?: DiscoveredToolkitInfo[]
  supportsConnectedAccountRouting?: boolean
  needsAuth?: boolean
  authLayer?: 'mcp' | 'toolkit'
  connectUrl?: string
  error?: string
}

export type EmailSyncLogLevel = 'info' | 'warning' | 'error' | 'conflict'

export interface EmailSyncLogEntry {
  id: string
  timestamp: string
  level: EmailSyncLogLevel
  action: string
  message: string
  accountId?: string
  messageId?: string
  details?: Record<string, unknown>
}

export type EmailOutboxOpKind = 'markRead' | 'toggleStar' | 'moveFolder' | 'trash'

export interface EmailOutboxOp {
  id: string
  kind: EmailOutboxOpKind
  accountId: string
  messageId: string
  remoteId?: string
  remoteThreadId?: string
  payload?: {
    isRead?: boolean
    isStarred?: boolean
    folder?: EmailFolder
    previousFolder?: EmailFolder
    labels?: string[]
  }
  attempts: number
  lastError?: string
  createdAt: string
  updatedAt: string
}

export interface EmailTombstone {
  id: string
  accountId: string
  remoteId?: string
  deletedAt: string
}

export interface AccountSyncCursor {
  accountId: string
  cursor?: string
  historyId?: string
  deltaLink?: string
  lastSyncedAt?: string
  sessionId?: string
}

export interface EmailSyncStateFile {
  version: 1
  accounts: Record<string, AccountSyncCursor>
  outbox: EmailOutboxOp[]
  tombstones: EmailTombstone[]
  log: EmailSyncLogEntry[]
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

export interface PendingChatBlockRequest {
  requestId: string
  sessionId: string
  requestType: string
  toolCallId?: string
  payload: unknown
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

export interface ChatBlockExtensionContext {
  readonly kind: 'chatBlock'
  readonly extensionId: string
  readonly mode: 'pending' | 'tool' | 'custom'
  readonly sessionId: string | null
  readonly toolCallId?: string
  readonly toolName?: string
  readonly args?: Record<string, unknown>
  readonly details?: unknown
  readonly status?: 'running' | 'done' | 'error' | 'blocked'
  readonly customType?: string
  readonly customData?: unknown
  readonly text?: string
  readonly request?: PendingChatBlockRequest
  readonly theme?: ThemeState
  readonly rpc: ExtensionRpcApi
  readonly settings: ExtensionSettingsApi
  readonly respond?: (value: unknown) => Promise<boolean>
  readonly cancel?: () => Promise<boolean>
}

// =============================================================================
// Cross-Surface Awareness & Navigation Bridge
// =============================================================================

export interface EmailActiveContext {
  folder: EmailViewFilter
  selectedAccountIds: string[]
  selectedThreadId: string | null
  selectedMessageId: string | null
  selectedDraftId: string | null
  activeSubject?: string
  activeSender?: string
  searchQuery?: string
}

export interface EmailNavigationPayload {
  folder?: EmailViewFilter
  accountId?: string
  threadId?: string
  messageId?: string
  draftId?: string
  searchQuery?: string
  action?: 'open_thread' | 'open_draft' | 'compose' | 'set_folder' | 'search'
  prefill?: Partial<CreateDraftInput>
}

export interface EmailGlobalBridge {
  projectPath?: string | null
  getActiveContext: () => EmailActiveContext | null
  listAccounts?: () => EmailAccountView[]
  notifyChanged?: () => void
  notifyDraftChanged?: (draftId?: string) => void
  notifyMutation?: (
    op: Omit<EmailOutboxOp, 'id' | 'createdAt' | 'updatedAt' | 'attempts'> & { updatedAt?: string }
  ) => void
  syncNow?: (accountId?: string) => Promise<EmailSyncStatusSnapshot>
  sendDraft?: (draftId: string) => Promise<EmailDraft>
  sendDirect?: (input: SendDirectEmailInput) => Promise<EmailMessageDetail | EmailDraft>
  searchRemote?: (params: {
    query: string
    accountId?: string
    limit?: number
  }) => Promise<EmailMessageSummary[]>
  navigate?: (payload: EmailNavigationPayload) => Promise<void> | void
}
