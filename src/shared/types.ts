/**
 * Authoritative shared domain types for piframe.
 * Consumed by main, preload, renderer, and tests.
 */

import { DEFAULT_SYSTEM_PROMPTS } from './prompts'

export type ThemeId = 'bond' | 'panda' | 'system'
export type EffectiveAppearance = 'dark' | 'light'
export type TextLayout = 'thin' | 'wide'

export interface ThemeState {
  theme: ThemeId
  effectiveAppearance: EffectiveAppearance
  reducedTransparency: boolean
}

export interface SketchSettings {
  width: number
  height: number
  shortcut: string
}

export type SketchPoint = [number, number]
export type SketchMarkKind = 'brush' | 'rectangle' | 'circle' | 'arrow'

export interface SketchMark {
  kind: SketchMarkKind
  width: number
  points: SketchPoint[]
}

export interface SketchData {
  version: 1
  width: number
  height: number
  marks: SketchMark[]
}

export interface SketchColors {
  background: string
  brush: string
}

export type PiThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'

export type DictationModel = 'gpt-live-transcribe' | 'gpt-realtime-whisper'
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

export interface VoiceConnectArgs {
  sessionId: string
  providerId?: string
  model?: string
  voice?: string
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
  timestamp?: number
}

export interface MicPermissionResult {
  granted: boolean
  status: string
  error?: string
}

export interface VaultInfo {
  path: string
  name: string
  lastOpenedAt: number
}

export interface SystemPrompts {
  chat: string
  voice: string
  title: string
}

export interface VaultSettings {
  /** Vault-relative folder for sketches and pasted images. Defaults to ".assets". */
  assetsDir: string
  theme: ThemeId
  textScale: number
  textLayout: TextLayout
  showLineNumbers: boolean
  chatOpen: boolean
  chatWidth: number
  sidebarWidth: number
  sketch: SketchSettings
  defaultProvider: string | null
  defaultModel: string | null
  defaultThinkingLevel: PiThinkingLevel
  titleProvider: string | null
  titleModel: string | null
  titleThinkingLevel: PiThinkingLevel
  voiceProvider: string | null
  voiceModel: string | null
  voiceId: string | null
  dictationModel: DictationModel
  systemPrompts: SystemPrompts
  activeFilePath: string | null
}

export const DEFAULT_SKETCH_SETTINGS: SketchSettings = {
  width: 450,
  height: 300,
  shortcut: 'Mod-e'
}

export const DEFAULT_VAULT_SETTINGS: VaultSettings = {
  assetsDir: '.assets',
  theme: 'bond',
  textScale: 1,
  textLayout: 'thin',
  showLineNumbers: false,
  chatOpen: false,
  chatWidth: 380,
  sidebarWidth: 220,
  sketch: DEFAULT_SKETCH_SETTINGS,
  defaultProvider: null,
  defaultModel: null,
  defaultThinkingLevel: 'medium',
  titleProvider: null,
  titleModel: null,
  titleThinkingLevel: 'off',
  voiceProvider: null,
  voiceModel: null,
  voiceId: null,
  dictationModel: 'gpt-live-transcribe',
  systemPrompts: { ...DEFAULT_SYSTEM_PROMPTS },
  activeFilePath: null
}

export interface VaultTreeNode {
  /** Vault-relative POSIX path (e.g. "notes/intro.md"). */
  path: string
  /** File or folder basename. */
  name: string
  kind: 'file' | 'folder'
  /** Lowercase extension without leading dot, or "" if none / folder. */
  extension: string
  size?: number
  mtimeMs?: number
  /** True if directly allowlisted or inherited from an allowlisted ancestor folder. */
  inContext: boolean
  /** True if explicitly allowlisted itself. */
  directInContext: boolean
  children?: VaultTreeNode[]
}

export interface ContextScopeEntry {
  /** Vault-relative POSIX path. */
  path: string
  kind: 'file' | 'folder'
  addedAt: number
}

export interface ContextScopeState {
  entries: ContextScopeEntry[]
  /** Vault-relative POSIX paths of all concrete files currently visible to AI. */
  resolvedFiles: string[]
}

export interface VaultState {
  vault: VaultInfo
  settings: VaultSettings
  tree: VaultTreeNode[]
  contextScope: ContextScopeState
}

export interface VaultWatchEvent {
  type: 'tree-changed' | 'file-changed' | 'file-removed'
  /** Vault-relative POSIX path when applicable. */
  path?: string
  mtimeMs?: number
}

export interface TextFileContentResult {
  kind: 'markdown' | 'text'
  path: string
  name: string
  content: string
  language: string
  mtimeMs: number
  hash: string
  size: number
  forcedUtf8?: boolean
}

export interface PdfFileContentResult {
  kind: 'pdf'
  path: string
  name: string
  url: string
  size: number
  mtimeMs: number
}

export interface MediaFileContentResult {
  kind: 'image' | 'video'
  path: string
  name: string
  url: string
  mimeType: string
  size: number
  mtimeMs: number
}

export interface BinaryWarningResult {
  kind: 'binary'
  path: string
  name: string
  size: number
  mtimeMs: number
  reason: 'binary' | 'too-large' | 'invalid-utf8'
}

export interface OfficeFormatWarning {
  code: string
  message: string
}

/** Page margins in twips (1 inch = 1440 twips, 1 pt = 20 twips). */
export interface DocumentPageMargins {
  top: number
  right: number
  bottom: number
  left: number
}

export interface DocumentWritePayload {
  html: string
  pageMargins?: DocumentPageMargins
}

export interface SpreadsheetCellStyle {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  color?: string
  fill?: string
  align?: 'left' | 'center' | 'right'
  wrap?: boolean
  numFmt?: string
}

export type SpreadsheetCellValue = string | number | boolean | null

export interface SpreadsheetCellData {
  value?: SpreadsheetCellValue
  /** Formula string starting with "=". */
  formula?: string
  /** Computed or formatted display text for the cell. */
  display?: string
  style?: SpreadsheetCellStyle
}

/** 0-based inclusive cell merge range. */
export interface SpreadsheetMergeRange {
  startRow: number
  startCol: number
  endRow: number
  endCol: number
}

export interface SpreadsheetSheetData {
  name: string
  /** Cells keyed by A1 address (e.g. "A1"). */
  cells: Record<string, SpreadsheetCellData>
  merges: SpreadsheetMergeRange[]
  colWidths: Record<number, number>
  rowHeights: Record<number, number>
  rowCount: number
  colCount: number
}

export interface SpreadsheetWorkbookData {
  sheets: SpreadsheetSheetData[]
  activeSheetIndex?: number
}

export interface DocumentFileContentResult {
  kind: 'document'
  format: 'docx' | 'doc'
  path: string
  name: string
  html: string
  hash: string
  size: number
  mtimeMs: number
  pageMargins?: DocumentPageMargins
  warnings: OfficeFormatWarning[]
  readOnly: boolean
  readOnlyReason?: string
}

export interface SpreadsheetFileContentResult {
  kind: 'spreadsheet'
  format: 'xlsx' | 'xls'
  path: string
  name: string
  workbook: SpreadsheetWorkbookData
  hash: string
  size: number
  mtimeMs: number
  warnings: OfficeFormatWarning[]
}

export interface NotebookFileContentResult {
  kind: 'notebook'
  path: string
  name: string
  content: string
  hash: string
  mtimeMs: number
  size: number
}

export type FileContentResult =
  | TextFileContentResult
  | PdfFileContentResult
  | MediaFileContentResult
  | BinaryWarningResult
  | DocumentFileContentResult
  | SpreadsheetFileContentResult
  | NotebookFileContentResult

export type OfficeWriteResult =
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

export type OfficeCopyOrConvertResult = VaultTreeNode

export type OfficeSaveCopyPayload =
  | {
      kind: 'document'
      payload: DocumentWritePayload
    }
  | {
      kind: 'spreadsheet'
      workbook: SpreadsheetWorkbookData
    }

export type OfficeExportPdfResult =
  | {
      status: 'ok'
      filePath: string
    }
  | {
      status: 'canceled'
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

export interface NavigationEntry {
  path: string
  openedAt: number
  inContext: boolean
}

export interface ChatQuote {
  text: string
  source: 'editor' | 'pdf' | 'answer' | 'code' | 'document'
  /** Present only for UI display when in-context; never sent to the LLM if isPrivateFile is true. */
  filePath?: string
  /** True when the quote was taken from a file that is NOT in AI context. */
  isPrivateFile: boolean
  pageNumber?: number
  /** Notebook cell the quote was taken from. */
  cell?: ChatQuoteCell
  /** Line range; for a notebook cell source, lines count within that cell. */
  lineStart?: number
  lineEnd?: number
}

/** Where in a notebook a quote was taken from. */
export interface ChatQuoteCell {
  /** 1-based cell number. */
  number: number
  /** `source` is the cell's code or Markdown; `output` is what running the cell printed or displayed. */
  part: 'source' | 'output'
}

export interface PiToolActivity {
  toolCallId: string
  toolName: string
  label?: string
  args?: Record<string, unknown>
  status: 'running' | 'done' | 'error' | 'blocked'
  outputPreview?: string
  isError?: boolean
  startedAt: number
  endedAt?: number
  childTools?: PiToolActivity[]
}

export interface UserQuestionOption {
  id: string
  label: string
}

export type UserQuestionKind = 'text' | 'single' | 'multiple'

export interface UserQuestion {
  id: string
  prompt: string
  kind: UserQuestionKind
  options?: UserQuestionOption[]
}

export interface UserQuestionBatch {
  id: string
  questions: UserQuestion[]
}

export interface UserQuestionAnswer {
  id: string
  selected?: string[]
  text?: string
  skipped?: true
}

export interface UserQuestionAnswers {
  batchId: string
  skip?: boolean
  answers: UserQuestionAnswer[]
}

export interface UserQuestionProgress {
  revision: number
  answers: UserQuestionAnswer[]
}

export interface UserQuestionStep {
  batchId: string
  revision: number
  answer: UserQuestionAnswer
}

export interface PendingUserQuestions {
  batch: UserQuestionBatch
  progress: UserQuestionProgress
}

export interface UserQuestionRecord {
  batch: UserQuestionBatch
  saved?: UserQuestionAnswers
}

export type ChatAttachmentKind = 'image' | 'video'

export interface ChatAttachment {
  /** Unique attachment ID (also filename stem in `.piframe/chat-media/`). */
  id: string
  kind: ChatAttachmentKind
  /** Display filename shown in composer previews and sent messages. */
  name: string
  /** Normalized MIME type (e.g. "image/png", "video/mp4"). */
  mimeType: string
  /** File size in bytes. */
  size: number
  /** Stored filename inside `.piframe/chat-media/` (e.g. "<uuid>.mp4"). */
  storageName: string
  /** `piframe-asset://chat-media/<storageName>` URL (or data URL fallback) for UI display. */
  url: string
}

export interface StagedChatMediaResult {
  attachments: ChatAttachment[]
  rejected: Array<{ name: string; reason: string }>
}

export interface PiChatMessage {
  id: string
  role: 'user' | 'assistant' | 'toolResult' | 'custom'
  customType?: string
  text: string
  thinking?: string
  quote?: ChatQuote
  attachments?: ChatAttachment[]
  toolCalls?: PiToolActivity[]
  questions?: UserQuestionRecord[]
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
}

export interface PiProviderInfo {
  id: string
  name: string
  configured: boolean
  authSource?: 'runtime' | 'stored' | 'environment' | 'configured' | 'none'
  authLabel?: string
  usingOAuth: boolean
  supportsOAuth: boolean
  supportsApiKey: boolean
  isSubscription?: boolean
  isCustom?: boolean
  isLocal?: boolean
}

export type CustomProviderApi =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'google-generative-ai'

export type PiModelInputModality = 'text' | 'image' | 'video'

export interface CustomModelConfig {
  id: string
  name?: string
  reasoning?: boolean
  input?: PiModelInputModality[]
  contextWindow?: number
  maxTokens?: number
}

export interface CustomProviderConfig {
  id: string
  name?: string
  baseUrl: string
  api: CustomProviderApi
  apiKey?: string
  models: CustomModelConfig[]
}

export interface DiscoveredEndpointModel {
  id: string
  name?: string
}

export type LlamaRouterModelStatus =
  | 'unloaded'
  | 'loading'
  | 'loaded'
  | 'downloading'
  | 'sleeping'

export interface LlamaRouterModelInfo {
  id: string
  status: LlamaRouterModelStatus
  failed?: boolean
  contextWindow: number
  vision: boolean
  video?: boolean
  selectable: boolean
}

export interface LlamaRouterState {
  connected: boolean
  serverUrl: string
  hasApiKey: boolean
  authSource: 'stored' | 'environment' | 'none'
  routerAutoload: boolean
  models: LlamaRouterModelInfo[]
  error?: string
}

export interface PiModelInfo {
  provider: string
  id: string
  name: string
  reasoning: boolean
  input: PiModelInputModality[]
  contextWindow: number
  maxTokens: number
  available: boolean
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
      promptType: 'text' | 'secret' | 'select' | 'manual_code'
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

export interface ExtensionCommandInfo {
  name: string
  description?: string
  source?: string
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
  workingMessage?: string | null
  workingVisible?: boolean
  title?: string | null
  editorText?: string
  pasteToEditor?: string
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
  | { sessionId: string; type: 'questions_pending'; pending: PendingUserQuestions | null }
  | { sessionId: string; type: 'questions_answered'; toolCallId: string; record: UserQuestionRecord }
  | { sessionId: string; type: 'extension_dialog'; pending: PendingExtensionDialog | null }
  | { sessionId: string; type: 'extension_notify'; notification: ExtensionNotification }
  | { sessionId: string; type: 'extension_ui_state'; patch: ExtensionUiStatePatch }
  | { sessionId: string; type: 'session_updated'; session: PiSessionSummary }
  | { sessionId: string; type: 'error'; message: string }
  | { sessionId: string; type: 'auth_flow'; event: PiAuthFlowEvent }

export interface PiframePluginManifest {
  id: string
  name: string
  path: string
  source: 'vault' | 'package' | 'user' | 'builtin'
  packageSource?: string
  version?: string
  sandboxed?: boolean
  enabled: boolean
  tools: string[]
  commands: string[]
  warnings?: string[]
  error?: string
}

export interface PluginPackageInfo {
  source: string
  scope: 'user' | 'project'
  filtered: boolean
  installedPath?: string
  version?: string
  updateAvailable?: boolean
}

export interface PluginPackageProgressEvent {
  type: 'start' | 'progress' | 'complete' | 'error' | 'result'
  action: 'install' | 'remove' | 'update' | 'clone' | 'pull'
  source: string
  message?: string
}

export type VenvHealthStatus = 'ready' | 'missing' | 'needs-repair' | 'invalid'

export interface VenvRecord {
  path: string
  name: string
  pythonVersion: string
  createdAt: number
  lastUsedAt: number
  status: VenvHealthStatus
  statusMessage?: string
}

export interface BundledPythonStatus {
  available: boolean
  version: string
  pythonPath: string
  error?: string
}

export type VenvProgressStage = 'creating' | 'verifying' | 'ready' | 'error'

export interface VenvProgressEvent {
  targetPath: string
  stage: VenvProgressStage
  message: string
}

export type NotebookCellType = 'code' | 'markdown' | 'raw'

export type NotebookMimeBundle = Record<string, string | string[] | Record<string, unknown>>

export interface NotebookStreamOutput {
  output_type: 'stream'
  name: 'stdout' | 'stderr'
  text: string
}

export interface NotebookExecuteResultOutput {
  output_type: 'execute_result'
  execution_count: number | null
  data: NotebookMimeBundle
  metadata: Record<string, unknown>
}

export interface NotebookDisplayDataOutput {
  output_type: 'display_data'
  data: NotebookMimeBundle
  metadata: Record<string, unknown>
}

export interface NotebookErrorOutput {
  output_type: 'error'
  ename: string
  evalue: string
  traceback: string[]
}

export type NotebookOutput =
  | NotebookStreamOutput
  | NotebookExecuteResultOutput
  | NotebookDisplayDataOutput
  | NotebookErrorOutput

export interface NotebookCell {
  id: string
  cell_type: NotebookCellType
  source: string
  execution_count: number | null
  outputs: NotebookOutput[]
  metadata: Record<string, unknown>
  attachments?: Record<string, unknown>
}

export interface NotebookDocument {
  nbformat: number
  nbformat_minor: number
  metadata: Record<string, unknown>
  cells: NotebookCell[]
}

export type NotebookKernelState = 'idle' | 'starting' | 'busy' | 'error' | 'stopped'

export interface NotebookKernelStatus {
  notebookPath: string
  venvPath: string | null
  state: NotebookKernelState
  executionCount: number
  runningCellId: string | null
  queuedCellIds: string[]
  error?: string
}

export type NotebookRunEvent =
  | {
      kind: 'status'
      notebookPath: string
      status: NotebookKernelStatus
    }
  | {
      kind: 'cell-queued'
      notebookPath: string
      cellId: string
      status: NotebookKernelStatus
    }
  | {
      kind: 'cell-started'
      notebookPath: string
      cellId: string
      executionCount: number
      status: NotebookKernelStatus
    }
  | {
      kind: 'cell-output'
      notebookPath: string
      cellId: string
      output: NotebookOutput
    }
  | {
      kind: 'cell-done'
      notebookPath: string
      cellId: string
      executionCount: number
      ok: boolean
      interrupted?: boolean
      error?: string
      status: NotebookKernelStatus
    }
