/**
 * Authoritative shared domain types for piframe.
 * Consumed by main, preload, renderer, and tests.
 */

export type ThemeId = 'bond' | 'panda' | 'system'
export type EffectiveAppearance = 'dark' | 'light'

export interface ThemeState {
  theme: ThemeId
  effectiveAppearance: EffectiveAppearance
  reducedTransparency: boolean
}

export type PiThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type PiTrustState = 'not_needed' | 'pending' | 'approved' | 'denied'
export type PiQueueMode = 'all' | 'one-at-a-time'
export type PiStreamingBehavior = 'steer' | 'followUp'
export type PiPackageScope = 'user' | 'project'

export interface ProjectInfo {
  path: string
  name: string
  lastOpenedAt: number
}

export interface ThreadTitleGenerationSettings {
  enabled: boolean
  provider: string | null
  modelId: string | null
  thinkingLevel: PiThinkingLevel
}

export const DEFAULT_THREAD_TITLE_GENERATION_SETTINGS: ThreadTitleGenerationSettings = {
  enabled: false,
  provider: null,
  modelId: null,
  thinkingLevel: 'off'
}

export interface ProjectSettings {
  theme: ThemeId
  textScale: number
  chatOpen: boolean
  chatWidth: number
  sessionsWidth: number
  sidebarWidth: number
  terminalOpen: boolean
  terminalHeight: number
  activeFilePath: string | null
  /** Active left-ribbon workspace ID ('files' by default, or an extension workspace ID). */
  activeWorkspaceId: string
  /** Extension workspace keys (`<extensionId>:<workspaceId>`) hidden from the left ribbon. */
  hiddenRibbonWorkspaces: string[]
  /** Ordered left-ribbon workspace keys (`'files'` and `<extensionId>:<workspaceId>`). */
  ribbonWorkspaceOrder: string[]
  /** Whether dotfiles and dot-directories (e.g. `.pi`, `.gitignore`) are shown in the file tree. */
  showHiddenFiles: boolean
  /** Project-relative paths of folders currently expanded in the file tree sidebar. */
  expandedFolders: string[]
  /**
   * Per-project default file handler overrides mapping format key
   * (e.g. ".md", "name:makefile", "extensionless") to "<extensionId>:<handlerId>".
   */
  fileHandlerOverrides: Record<string, string>
  /** Optional automatic AI-generated thread titles after the first assistant response. */
  threadTitleGeneration: ThreadTitleGenerationSettings
  /** Preferred voice-to-voice provider ID ('openai' | 'google'), or null for auto. */
  voiceProvider: string | null
  /** Preferred voice-to-voice model ID for the active provider, or null for provider default. */
  voiceModel: string | null
  /** Preferred voice persona ID for the active provider, or null for provider default. */
  voiceId: string | null
  /** Preferred speech-to-text dictation provider ID, or null for auto. */
  dictationProvider: string | null
  /** Preferred dictation model ID for the active provider, or null for provider default. */
  dictationModel: string | null
  /** Global-only flag tracking whether the user has completed or dismissed first-run onboarding. */
  onboardingCompleted: boolean
  /** Global-only flag controlling Electron's built-in spellchecker across all windows. */
  spellcheckEnabled: boolean
}

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  theme: 'bond',
  textScale: 1,
  chatOpen: true,
  chatWidth: 420,
  sessionsWidth: 280,
  sidebarWidth: 230,
  terminalOpen: false,
  terminalHeight: 260,
  activeFilePath: null,
  activeWorkspaceId: 'files',
  hiddenRibbonWorkspaces: [],
  ribbonWorkspaceOrder: [],
  showHiddenFiles: false,
  expandedFolders: [],
  fileHandlerOverrides: {},
  threadTitleGeneration: { ...DEFAULT_THREAD_TITLE_GENERATION_SETTINGS },
  voiceProvider: null,
  voiceModel: null,
  voiceId: null,
  dictationProvider: null,
  dictationModel: null,
  onboardingCompleted: false,
  spellcheckEnabled: true
}

// Persistence and window broadcasts are different policies. Folder provider
// preferences can affect where user content is sent and require project trust.
export const PROVIDER_SETTING_KEYS = [
  'threadTitleGeneration',
  'voiceProvider',
  'voiceModel',
  'voiceId',
  'dictationProvider',
  'dictationModel'
] as const satisfies ReadonlyArray<keyof ProjectSettings>

export const PIFRAME_SETTING_KEYS = [
  'theme',
  'textScale',
  'hiddenRibbonWorkspaces',
  'ribbonWorkspaceOrder',
  'showHiddenFiles',
  'fileHandlerOverrides',
  'onboardingCompleted',
  'spellcheckEnabled',
  ...PROVIDER_SETTING_KEYS
] as const satisfies ReadonlyArray<keyof ProjectSettings>

/**
 * Project-wide settings synchronized across all open windows in the same project.
 * Per-window layout/navigation fields (`activeWorkspaceId`, `activeFilePath`, `chatOpen`,
 * `chatWidth`, `sidebarWidth`, `expandedFolders`) remain independent per open window.
 */
export const SHARED_PROJECT_SETTING_KEYS = [
  'theme', 'textScale', 'showHiddenFiles', 'hiddenRibbonWorkspaces', 'ribbonWorkspaceOrder', 'fileHandlerOverrides', 'spellcheckEnabled',
  ...PROVIDER_SETTING_KEYS
] as const satisfies ReadonlyArray<keyof ProjectSettings>

export type PiframeSettingsScope = 'global' | 'project'

export type PiframeSettingKey = (typeof PIFRAME_SETTING_KEYS)[number]

export interface ResolvedPiframeSettings {
  settings: ProjectSettings
  globalSettings: Pick<ProjectSettings, PiframeSettingKey>
  overriddenKeys: PiframeSettingKey[]
  settingsWarnings?: string[]
  providerOverridesAllowed?: boolean
}

export interface WindowContextInfo {
  windowId: number
  initialWorkspaceId: string | null
  isSecondaryWindow: boolean
  /** True when PIFRAME_SHOW_ONBOARDING=1 forces the first-run onboarding flow on the welcome window. */
  forceOnboarding?: boolean
}

export interface OfficialExtensionCatalogEntry {
  name: string
  version: string
  description: string
  installSpec: string
  topics: string[]
  surfaces: string[]
}

export interface OfficialExtensionCatalogResult {
  entries: OfficialExtensionCatalogEntry[]
  topics: string[]
}

export interface SessionClaimResult {
  claimed: boolean
  ownerWindowId: number | null
}

export interface ProjectTreeNode {
  /** Project-relative POSIX path (e.g. "notes/intro.md"). */
  path: string
  /** File or folder basename. */
  name: string
  kind: 'file' | 'folder'
  /** Lowercase extension without leading dot, or "" if none / folder. */
  extension: string
  size?: number
  mtimeMs?: number
  /** Optional icon badge rendered beside the filetype/folder icon (contributed by a file layer). */
  badge?: string
  /** Whether this node is managed/protected by an active file layer. */
  protected?: boolean
  /** Whether this node is matched by a `.gitignore` file (or inside an ignored folder). */
  ignored?: boolean
  /** Optional context-menu actions contributed by an active file layer. */
  contextActions?: FileTreeContextAction[]
  children?: ProjectTreeNode[]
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
  | { status: 'ok'; openPath?: string; renamePath?: string }
  | { status: 'needs_auth'; mode: 'setup' | 'unlock'; reason?: string }
  | { status: 'error'; message: string }

export interface ProjectFileLayerStatus {
  registered: boolean
  extensionId: string | null
  label: string | null
  initialized: boolean
  locked: boolean
  promptEntryUrl: string | null
  protectedFileCount: number
}

export interface ProjectState {
  project: ProjectInfo
  settings: ProjectSettings
  tree: ProjectTreeNode[]
}

export interface ProjectWatchEvent {
  type: 'tree-changed' | 'file-changed' | 'file-removed'
  /** Project-relative POSIX path when applicable. */
  path?: string
  mtimeMs?: number
}

// =============================================================================
// Format-agnostic project file primitives (consumed by piframe extensions)
// =============================================================================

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

export interface FileWriteContext {
  /** Optional project-relative path of the active file whose handler initiated this write. */
  sourceFilePath?: string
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

export interface NavigationEntry {
  path: string
  openedAt: number
}

export interface PiframeWorkspaceSummary {
  kind: 'files' | 'extension'
  /** Canonical ribbon key: `'files'` or `'<extensionId>:<workspaceId>'`. */
  key: string
  extensionId: string
  workspaceId: string
  label: string
  icon?: string
  extensionName?: string
  hidden: boolean
  order?: number
}

export interface PiframeActiveWorkspaceState {
  kind: 'files' | 'extension'
  workspaceId: string
  extensionId?: string
  label: string
  activeFilePath?: string | null
}

export interface PiframeNavigationOptions {
  sessionId?: string
  timeoutMs?: number
}

export interface PiframeNavigationResult<TState = unknown> {
  ok: boolean
  state?: TState
  message?: string
  error?: string
}

export type PiframeWorkspaceTarget = string | { extensionId?: string; workspaceId: string }

export interface PiframeWorkspaceNavigationRequest<
  TAction extends string = string,
  TPayload = unknown
> {
  extensionId: string
  workspaceId: string
  action?: TAction
  payload?: TPayload
}

export type HostNavigationCommand =
  | { requestId: string; kind: 'openFile'; relPath: string }
  | { requestId: string; kind: 'openWorkspace'; workspaceId: string }
  | {
      requestId: string
      kind: 'workspaceAction'
      extensionId: string
      workspaceId: string
      action: string
      payload?: unknown
    }

// =============================================================================
// Chat, Sessions & Pi SDK Types
// =============================================================================

export interface ChatQuote {
  text: string
  source: 'editor' | 'answer' | 'extension' | string
  filePath?: string
  lineStart?: number
  lineEnd?: number
  meta?: Record<string, unknown>
}

export interface PiToolActivity {
  toolCallId: string
  toolName: string
  label?: string
  args?: Record<string, unknown>
  status: 'running' | 'done' | 'error' | 'blocked'
  outputPreview?: string
  /** True when `outputPreview` was truncated from a longer tool output. */
  outputTruncated?: boolean
  /** Structured tool result details preserved for extension chat block renderers. */
  details?: unknown
  isError?: boolean
  startedAt: number
  endedAt?: number
  childTools?: PiToolActivity[]
}

export type ChatAttachmentKind = 'image' | 'file'
export type ChatAttachmentSource = 'staged' | 'project'

export interface ChatAttachment {
  /** Unique attachment ID (also filename stem in the ephemeral chat-media temp dir). */
  id: string
  kind: ChatAttachmentKind
  /** Display filename shown in composer previews and sent messages. */
  name: string
  /** Normalized MIME type (e.g. "image/png" or "" when unknown). */
  mimeType: string
  /** File size in bytes. */
  size: number
  /** Ephemeral draft key (`<id>.<ext>` for images or `<id>/<name>` for staged file drafts), or `""` for project/history items. */
  storageName: string
  /** `piframe-asset://chat-media/<storageName>` (or data URL) for images; `""` for `kind: 'file'`. */
  url: string
  /** Present on `kind: 'file'`: `'staged'` (copied into `~/.piframe/chat-attachments/`) or `'project'` (referenced in place). */
  source?: ChatAttachmentSource
  /** Present on `kind: 'file'`: absolute path for committed staged files, or project-relative POSIX path for project files. */
  filePath?: string
  /** Present on historical `kind: 'file'` items when the file has been cleaned up or removed from disk. */
  missing?: boolean
}

export interface ChatAttachmentStorageStats {
  fileCount: number
  totalBytes: number
  sessionCount: number
}

export interface ChatAttachmentCleanupResult {
  removedFiles: number
  freedBytes: number
  removedSessions: number
}

export interface StagedChatMediaResult {
  attachments: ChatAttachment[]
  rejected: Array<{ name: string; reason: string }>
}

export interface PiChatMessage {
  id: string
  role: 'user' | 'assistant' | 'toolResult' | 'custom'
  customType?: string
  /** Structured payload for custom entries, preserved for extension chat renderers. */
  customData?: unknown
  text: string
  thinking?: string
  /** Elapsed thinking duration in milliseconds (populated for turns recorded in this session). */
  thinkingDurationMs?: number
  quote?: ChatQuote
  attachments?: ChatAttachment[]
  toolCalls?: PiToolActivity[]
  provider?: string
  modelId?: string
  thinkingLevel?: PiThinkingLevel
  timestamp: number
  stopReason?: string
  errorMessage?: string
}

export type PiSessionStatus = 'idle' | 'working' | 'awaiting_input' | 'unread'

export type PiSessionSearchMatchSource = 'title' | 'content' | 'both'

export interface PiSessionSearchMatch {
  sessionId: string
  matchedIn: PiSessionSearchMatchSource
  snippet?: string
}

export interface PiSessionSummary {
  id: string
  sessionFile: string
  title: string
  createdAt: number
  updatedAt: number
  lastUserMessageAt: number | null
  messageCount: number
  provider: string | null
  modelId: string | null
  thinkingLevel: PiThinkingLevel
  status: PiSessionStatus
  /** WebContents ID of the window that currently owns this session, or null if unowned. */
  ownerWindowId?: number | null
}

export type PiModelInputModality = 'text' | 'image'

export interface PiModelInfo {
  provider: string
  id: string
  name: string
  reasoning: boolean
  /** Supported thinking/reasoning levels for this model (from Pi SDK). */
  supportedThinkingLevels?: PiThinkingLevel[]
  input: PiModelInputModality[]
  contextWindow: number
  maxTokens: number
  available: boolean
}

export interface PiProviderInfo {
  id: string
  name: string
  configured: boolean
  authSource: 'runtime' | 'stored' | 'environment' | 'configured' | 'none'
  authLabel?: string
  usingOAuth: boolean
  supportsOAuth: boolean
  supportsApiKey: boolean
  isSubscription: boolean
  isCustom: boolean
}

export type CustomProviderApi = 'openai-completions' | 'openai-responses' | 'anthropic-messages'

export interface CustomProviderModelConfig {
  id: string
  name?: string
  reasoning?: boolean
  input?: PiModelInputModality[]
  contextWindow?: number
  maxTokens?: number
}

export interface CustomProviderConfig {
  id: string
  baseUrl: string
  api: CustomProviderApi
  apiKey?: string
  models: CustomProviderModelConfig[]
}

export interface DiscoveredEndpointModel {
  id: string
  name?: string
}

export type PiAuthFlowEvent =
  | {
      flowId: string
      providerId: string
      type: 'info'
      message: string
      links?: Array<{ url: string; label?: string }>
    }
  | {
      flowId: string
      providerId: string
      type: 'auth_url'
      url: string
      instructions?: string
    }
  | {
      flowId: string
      providerId: string
      type: 'device_code'
      userCode: string
      verificationUri: string
      expiresInSeconds?: number
    }
  | {
      flowId: string
      providerId: string
      type: 'progress'
      message: string
    }
  | {
      flowId: string
      providerId: string
      type: 'prompt'
      promptId: string
      promptType: 'text' | 'code' | 'select' | string
      message: string
      placeholder?: string
      options?: Array<{ id: string; label: string; description?: string }>
    }
  | {
      flowId: string
      providerId: string
      type: 'success'
    }
  | {
      flowId: string
      providerId: string
      type: 'error'
      message: string
    }

export interface PiPackageInfo {
  source: string
  scope: PiPackageScope
  filtered: boolean
  installedPath?: string
  /** Absolute path resolved from scope base dir for local packages (even when not present on disk). */
  resolvedPath?: string
  version?: string
}

export interface PiSkillDescriptor {
  /** Stable identifier scoped to filePath (`<scope>:<realPath>`). */
  id: string
  /** Skill name from frontmatter or parent directory / filename. */
  name: string
  /** Skill description from frontmatter. */
  description: string
  /** Absolute path to the SKILL.md or .md file. */
  filePath: string
  /** Directory containing the skill file. */
  baseDir: string
  scope: PiPackageScope
  origin: 'package' | 'top-level'
  packageSource?: string
  enabled: boolean
  disableModelInvocation: boolean
}

export interface PiPackageProgressEvent {
  type: 'start' | 'progress' | 'complete' | 'error' | 'result'
  action: 'install' | 'remove' | 'update' | 'clone' | 'pull'
  source: string
  message?: string
}

export interface PiProjectTrustStatus {
  state: PiTrustState
  detectedPaths: string[]
  source?: 'pi-trust-store'
}

export interface PiEnvironmentInfo {
  agentDir: string
  sdkVersion: string
  trust: PiProjectTrustStatus
  loadedExtensionCount: number
  loadedSkillCount: number
  loadedPromptCount: number
  diagnostics: Array<{ level: 'warning' | 'error'; message: string; path?: string }>
}

export interface PiSessionStats {
  userMessages: number
  assistantMessages: number
  toolCalls: number
  totalMessages: number
  tokens: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    total: number
  }
  cost: number
  contextUsage?: {
    tokens: number | null
    contextWindow: number
    percent: number | null
  }
}

export interface SubscriptionLimitWindow {
  id: string
  label: string
  /** Percentage of the window quota used, clamped to 0..100. */
  usedPercent: number
  /** Epoch milliseconds when this window resets, if reported by the provider. */
  resetAt?: number
  /** Duration of the rolling window in seconds, if reported by the provider. */
  windowSeconds?: number
  status?: 'ok' | 'warning' | 'exceeded'
}

export interface SubscriptionCreditsInfo {
  hasCredits: boolean
  unlimited?: boolean
  balance?: string
}

export interface ProviderSubscriptionLimits {
  providerId: string
  planLabel?: string
  windows: SubscriptionLimitWindow[]
  credits?: SubscriptionCreditsInfo
  source: 'headers' | 'stream' | 'api'
  updatedAt: number
}

export interface PiLiveState {
  sessionId: string | null
  sessionFile: string | null
  sessionName?: string
  model: PiModelInfo | null
  thinkingLevel: PiThinkingLevel
  availableThinkingLevels: PiThinkingLevel[]
  isStreaming: boolean
  isCompacting: boolean
  steeringMode: PiQueueMode
  followUpMode: PiQueueMode
  autoCompactionEnabled: boolean
  pendingMessageCount: number
  queuedSteering?: string[]
  queuedFollowUp?: string[]
  stats?: PiSessionStats
  subscriptionLimits?: ProviderSubscriptionLimits | null
  canRefreshSubscriptionLimits?: boolean
}

export interface PiQueueMutationResult {
  removedText: string | null
  steering: string[]
  followUp: string[]
}

export type ExtensionDialogKind = 'select' | 'confirm' | 'input' | 'editor'

export interface PendingExtensionDialog {
  requestId: string
  sessionId: string
  kind: ExtensionDialogKind
  title: string
  message?: string
  options?: string[]
  placeholder?: string
  prefill?: string
  timeoutMs?: number
}

export interface ExtensionDialogResponse {
  cancelled?: boolean
  confirmed?: boolean
  value?: string
}

export interface PendingChatBlockRequest {
  requestId: string
  sessionId: string
  requestType: string
  toolCallId?: string
  payload: unknown
}

export interface ChatBlockResponse {
  cancelled?: boolean
  value?: unknown
}

export interface ExtensionCommandInfo {
  name: string
  description?: string
  source?: 'extension' | 'prompt' | 'skill' | string
  scope?: 'user' | 'project' | 'temporary' | string
}

export interface ExtensionNotification {
  id: string
  message: string
  level: 'info' | 'warning' | 'error'
  timestamp: number
}

export interface ExtensionUiStatePatch {
  statuses?: Record<string, string | null>
  widgets?: Record<string, { lines: string[]; placement?: 'aboveEditor' | 'belowEditor' } | null>
  title?: string | null
  editorText?: string
}

// =============================================================================
// Unified Pi + piframe Extension Contributions
// =============================================================================

export type PiframeFileHandlerPriority = 'default' | 'fallback'

export interface PiframeFileHandlerContribution {
  extensionId: string
  id: string
  label: string
  /** Lowercase extensions with leading dot, e.g. [".md", ".markdown"]. */
  extensions: string[]
  /** Optional lowercase exact basenames (e.g. ["dockerfile", "makefile", ".gitignore"]). */
  filenames?: string[]
  /** When true, claims files that have no extension (e.g. "README", "notes"). */
  extensionless?: boolean
  /** Optional precedence tier: `'default'` (specialized, implicit) or `'fallback'` (generic editor). */
  priority?: PiframeFileHandlerPriority
  /** Resolved `piframe-ext://<extensionId>/<entry>?v=<rev>` URL. */
  entryUrl: string
}

export interface PiframeWorkspaceContribution {
  extensionId: string
  id: string
  label: string
  /** Optional resolved `piframe-ext://` SVG/image URL. */
  iconUrl?: string
  entryUrl: string
  order?: number
}

export interface PiframeChatBlockContribution {
  extensionId: string
  id: string
  toolNames?: string[]
  customTypes?: string[]
  requestTypes?: string[]
  entryUrl: string
}

export const BUILTIN_SETTINGS_TAB_IDS = [
  'providers',
  'chat',
  'appearance',
  'dictionary',
  'extensions',
  'mcp',
  'codemode',
  'updates',
  'about'
] as const
export type BuiltinSettingsTab = (typeof BUILTIN_SETTINGS_TAB_IDS)[number]
export type SettingsTabId = BuiltinSettingsTab | `ext:${string}:${string}`

export interface PiframeSettingsTabContribution {
  extensionId: string
  id: string
  /** Unique namespaced settings tab key: `ext:<extensionId>:<id>`. */
  tabKey: `ext:${string}:${string}`
  label: string
  /** Optional resolved `piframe-ext://` SVG/image URL. */
  iconUrl?: string
  entryUrl: string
}

export type PiframeTitleBarWindowScope = 'main' | 'all'

export interface PiframeTitleBarItemContribution {
  extensionId: string
  id: string
  /** Unique namespaced item key: `<extensionId>:<id>`. */
  itemKey: string
  label: string
  /** Resolved `piframe-ext://<extensionId>/<entry>?v=<rev>` URL. */
  entryUrl: string
  windows: PiframeTitleBarWindowScope
  order?: number
}

export interface PiframeFileLayerContribution {
  extensionId: string
  id: string
  label: string
  /** Resolved `piframe-ext://<extensionId>/<promptEntry>?v=<rev>` URL for unlock/setup prompts. */
  promptEntryUrl: string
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

export interface PiframeExtensionDescriptor {
  id: string
  name: string
  description?: string
  version?: string
  scope: PiPackageScope
  source: string
  rootDir: string
  /** Whether the extension is currently enabled (defaults to true when omitted). */
  enabled?: boolean
  /** Resolved Pi extension entry paths owned by this extension (for pi config toggle parity). */
  piResourcePaths?: string[]
  /** Discovery origin for pi config persistence. */
  origin?: 'package' | 'top-level'
  /** Package source string when `origin === 'package'`. */
  packageSource?: string
  hasPiExtension: boolean
  hasPiframeManifest: boolean
  hasBackend: boolean
  fileHandlers: PiframeFileHandlerContribution[]
  workspaces: PiframeWorkspaceContribution[]
  chatBlocks: PiframeChatBlockContribution[]
  settingsTabs: PiframeSettingsTabContribution[]
  titleBarItems?: PiframeTitleBarItemContribution[]
  fileLayer?: PiframeFileLayerContribution
  error?: string
}

// =============================================================================
// Pi Built-in Extensions, Codemode & MCP Configuration
// =============================================================================

export type PiBuiltinExtensionId = 'mcp' | 'codemode' | 'tool-search' | 'awareness' | 'navigation'
export type PiExtensionOverrideState = 'inherit' | 'enabled' | 'disabled'

export interface PiBuiltinExtensionStatus {
  id: PiBuiltinExtensionId
  name: string
  description: string
  globalEnabled: boolean
  projectOverride: PiExtensionOverrideState
  effectiveEnabled: boolean
  replacedBy?: string
  settingsTabId?: 'mcp' | 'codemode'
}

export type PiCodemodeMode = 'on' | 'only'

export interface PiCodemodeScopeSettings {
  mode?: PiCodemodeMode
  inlineBudget?: number
  /** `true` = `+codemode`, `false` = `-codemode`, `null` = unset/inherit. */
  defaultActiveCodemode: boolean | null
  /** `true` = `+tool_search`, `false` = `-tool_search`, `null` = unset/inherit. */
  defaultActiveToolSearch: boolean | null
}

export interface PiCodemodeSettingsState {
  hasProject: boolean
  projectTrusted: boolean
  global: PiCodemodeScopeSettings
  project: PiCodemodeScopeSettings
  effective: {
    mode: PiCodemodeMode
    inlineBudget: number
    defaultActiveCodemode: boolean
    defaultActiveToolSearch: boolean
    defaultToolsConfigured: string[]
  }
}

export interface PiCodemodeSettingsPatch {
  mode?: PiCodemodeMode | null
  inlineBudget?: number | null
  defaultActiveCodemode?: boolean | null
  defaultActiveToolSearch?: boolean | null
}

export type PiMcpExposure = 'codemode' | 'deferred' | 'direct' | 'hidden'
export type PiMcpProtocol = 'auto' | '2026-07-28'
export type PiMcpOAuthClientRegistration = 'auto' | 'cimd' | 'dcr'

export interface PiMcpOAuthConfig {
  clientId?: string
  clientSecret?: string
  callbackPort?: number
  callbackUrl?: string
  scope?: string
  clientName?: string
  clientRegistration?: PiMcpOAuthClientRegistration
  authServerMetadataUrl?: string
}

export interface PiMcpServerBaseInput {
  enabled?: boolean
  exposure?: PiMcpExposure
  toolExposure?: Record<string, PiMcpExposure>
  description?: string
  timeout?: number
  protocol?: PiMcpProtocol
}

export interface PiMcpStdioServerInput extends PiMcpServerBaseInput {
  transport: 'stdio'
  command: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
}

export interface PiMcpHttpServerInput extends PiMcpServerBaseInput {
  transport: 'http'
  url: string
  headers?: Record<string, string>
  authProvider?: string
  oauth?: PiMcpOAuthConfig
}

export type PiMcpServerConfigInput = PiMcpStdioServerInput | PiMcpHttpServerInput

export interface PiMcpToolInfo {
  name: string
  description?: string
  effectiveExposure: PiMcpExposure
  overridden: boolean
}

export type PiMcpConnectionState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'needs-auth'
  | 'failed'
  | 'disabled'

export interface PiMcpServerStatus {
  name: string
  scope: 'global' | 'project'
  source: string
  overridePath?: string
  enabled: boolean
  exposure: PiMcpExposure
  toolExposure?: Record<string, PiMcpExposure>
  description?: string
  transportSummary: string
  config: PiMcpServerConfigInput
  connectionState: PiMcpConnectionState
  error?: string
  stderrTail?: string
  tools: PiMcpToolInfo[]
  hasResources: boolean
  usesOAuth: boolean
  hasStoredOAuthCredentials: boolean
  authProvider?: string
}

export interface PiMcpServerPatch {
  enabled?: boolean
  exposure?: PiMcpExposure
  toolExposure?: Record<string, PiMcpExposure>
}

export interface PiMcpState {
  globalConfigPath: string
  projectConfigPath?: string
  hasProject: boolean
  projectTrusted: boolean
  builtinMcpEnabled: boolean
  replacedBy?: string
  autoEnableCodemode: {
    global?: boolean
    project?: boolean
    effective: boolean
  }
  servers: PiMcpServerStatus[]
  errors: string[]
}

export interface PiMcpAuthFlowEvent {
  flowId: string
  serverName: string
  type: 'status' | 'auth_url' | 'done' | 'error' | 'cancelled'
  message?: string
  url?: string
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

export interface PiframeExtensionEvent {
  extensionId: string
  event: string
  payload?: unknown
}

export type PiStreamEvent =
  | { sessionId: string; type: 'agent_start' }
  | { sessionId: string; type: 'agent_end' }
  | { sessionId: string; type: 'text_delta'; delta: string }
  | { sessionId: string; type: 'thinking_delta'; delta: string }
  | { sessionId: string; type: 'message_start'; message: PiChatMessage }
  | { sessionId: string; type: 'message_end'; message: PiChatMessage }
  | { sessionId: string; type: 'tool_start'; activity: PiToolActivity }
  | { sessionId: string; type: 'tool_update'; activity: PiToolActivity }
  | { sessionId: string; type: 'tool_end'; activity: PiToolActivity }
  | { sessionId: string; type: 'extension_dialog'; pending: PendingExtensionDialog | null }
  | {
      sessionId: string
      type: 'extension_chat_block_request'
      pending: PendingChatBlockRequest | null
    }
  | { sessionId: string; type: 'extension_notify'; notification: ExtensionNotification }
  | { sessionId: string; type: 'extension_ui_state'; patch: ExtensionUiStatePatch }
  | { sessionId: string; type: 'queue_update'; steering: string[]; followUp: string[] }
  | { sessionId: string; type: 'compaction_start'; reason: string }
  | { sessionId: string; type: 'compaction_end'; aborted?: boolean; errorMessage?: string }
  | { sessionId: string; type: 'transcript_changed' }
  | { sessionId: string; type: 'session_updated'; session: PiSessionSummary }
  | { sessionId: string; type: 'session_deleted' }
  | { sessionId: string; type: 'state_changed'; state: PiLiveState }
  | { sessionId: string; type: 'environment_changed'; environment: PiEnvironmentInfo }
  | { sessionId: string; type: 'extensions_changed'; extensions: PiframeExtensionDescriptor[] }
  | { sessionId: string; type: 'attachments_cleaned'; scope: 'session' | 'all' }
  | { sessionId: string; type: 'error'; message: string }

// =============================================================================
// Voice-to-Voice Mode Contracts
// =============================================================================

export type VoiceTransportKind = 'webrtc-sdp' | 'websocket'

export interface VoiceModelOption {
  id: string
  name: string
  description?: string
}

export interface VoicePersonaOption {
  id: string
  name: string
}

export interface VoiceProviderInfo {
  id: string
  name: string
  transport: VoiceTransportKind
  available: boolean
  unavailableReason?: string
  defaultModel: string
  defaultVoice: string
  models: VoiceModelOption[]
  voices: VoicePersonaOption[]
}

export interface MicPermissionResult {
  granted: boolean
  status: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'busy' | 'unsupported'
  error?: string
}

export interface VoiceConnectArgs {
  sessionId: string
  providerId?: string | null
  model?: string | null
  voice?: string | null
  offerSdp?: string
}

export type VoiceConnectResult =
  | {
      transport: 'webrtc-sdp'
      answerSdp: string
      remoteSessionId?: string
      providerId: string
      model: string
      voice: string
    }
  | {
      transport: 'websocket'
      url: string
      protocols?: string[]
      ephemeralToken: string
      setupPayload?: Record<string, unknown>
      providerId: string
      model: string
      voice: string
    }

export interface VoiceDelegationResult {
  ok: boolean
  outputForVoice: string
  fullOutput: string
  childTools: PiToolActivity[]
  backgroundProvider: string | null
  backgroundModel: string | null
  error?: string
  cancelled?: boolean
}

export interface VoiceTurnCommit {
  userText: string
  assistantText: string
  preambleText?: string
  delegation?: {
    callId: string
    task: string
    result: VoiceDelegationResult
  }
  voiceProvider: string
  voiceModel: string
  timestamp: number
}

// =============================================================================
// Speech-to-Text Dictation Contracts
// =============================================================================

export type DictationTransportKind = 'webrtc-sdp' | 'websocket-pcm' | 'batch-audio'

export interface DictationModelOption {
  id: string
  name: string
  description?: string
  /** Transport protocol used by this dictation model. */
  transport: DictationTransportKind
}

export interface DictationProviderInfo {
  id: string
  name: string
  transport: DictationTransportKind
  available: boolean
  unavailableReason?: string
  defaultModel: string
  models: DictationModelOption[]
}

export interface DictationBeginResult {
  ok: true
  providerId: string
  model: string
  transport: DictationTransportKind
}

export interface DictationConnectArgs {
  offerSdp?: string
}

export type DictationConnectResult =
  | {
      transport: 'webrtc-sdp'
      answerSdp: string
      providerId: string
      model: string
    }
  | {
      transport: 'websocket-pcm'
      url: string
      protocols?: string[]
      protocol: 'mistral-realtime'
      sampleRate: number
      providerId: string
      model: string
    }

export interface DictationTranscribeArgs {
  audio: Uint8Array
  mimeType: string
  filename?: string
}

export interface DictationTranscribeResult {
  text: string
  providerId: string
  model: string
}

// =============================================================================
// Integrated Project Terminal Contracts
// =============================================================================

export interface TerminalSessionInfo {
  id: string
  title: string
  shell: string
  cwd: string
  pid: number
}

export interface TerminalCreateOptions {
  cols?: number
  rows?: number
  /** Optional project-relative directory; defaults to project root. */
  cwdRelPath?: string
}

export interface TerminalDataEvent {
  id: string
  data: string
}

export interface TerminalExitEvent {
  id: string
  exitCode: number
  signal?: number
}

// =============================================================================
// App Auto-Update Contracts
// =============================================================================

export type AppUpdateStatus =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'current' }
  | {
      state: 'available'
      version: string
      size: number
      notesUrl: string
      installable: boolean
      reason?: string
    }
  | { state: 'downloading'; version: string; received: number; total: number }
  | { state: 'verifying'; version: string }
  | { state: 'ready'; version: string }
  | { state: 'blocked'; version: string; size: number; notesUrl: string; reason: string }
  | { state: 'error'; message: string; version?: string; notesUrl?: string }

export interface AppUpdateInfo {
  status: AppUpdateStatus
  /** Off unless turned on: while false, piframe never contacts GitHub automatically. */
  automatic: boolean
  currentVersion: string
  /** Timestamp (ms) when the last check finished, or null before any check. */
  checkedAt: number | null
  /** GitHub Releases URL for manual download when in-place replacement is unavailable. */
  downloadUrl: string
}

export interface AppRuntimeInfo {
  appVersion: string
  electronVersion: string
  chromeVersion: string
  nodeVersion: string
  platform: string
  arch: string
  license: string
  repositoryUrl: string
}

// =============================================================================
// Spellcheck & Custom Dictionary
// =============================================================================

export interface SpellcheckState {
  enabled: boolean
  words: string[]
}

export interface SpellcheckAddWordResult {
  ok: boolean
  added: boolean
  word?: string
  error?: string
  state: SpellcheckState
}

export interface EditorContextMenuEditFlags {
  canCut: boolean
  canCopy: boolean
  canPaste: boolean
  canSelectAll: boolean
}

export interface EditorContextMenuPayload {
  x: number
  y: number
  isEditable: boolean
  misspelledWord: string
  dictionarySuggestions: string[]
  selectionText: string
  editFlags: EditorContextMenuEditFlags
}

export type EditorContextMenuAction =
  | { type: 'replaceMisspelling'; suggestion: string }
  | { type: 'addWord'; word: string }
  | { type: 'cut' }
  | { type: 'copy' }
  | { type: 'paste' }
  | { type: 'selectAll' }
