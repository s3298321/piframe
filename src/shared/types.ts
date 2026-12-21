/**
 * Authoritative shared domain types for piframe.
 * Consumed by main, preload, renderer, and tests.
 */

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

export type PiThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type PiTrustState = 'not_needed' | 'pending' | 'approved' | 'denied'
export type PiQueueMode = 'all' | 'one-at-a-time'
export type PiStreamingBehavior = 'steer' | 'followUp'

export interface VaultInfo {
  path: string
  name: string
  lastOpenedAt: number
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
  children?: VaultTreeNode[]
}

export interface VaultState {
  vault: VaultInfo
  settings: VaultSettings
  tree: VaultTreeNode[]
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
}

export interface ChatQuote {
  text: string
  source: 'editor' | 'pdf' | 'answer' | 'code' | 'document'
  filePath?: string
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
  /** Structured tool result details preserved for future extension chat block renderers. */
  details?: unknown
  isError?: boolean
  startedAt: number
  endedAt?: number
  childTools?: PiToolActivity[]
}

export type ChatAttachmentKind = 'image'

export interface ChatAttachment {
  /** Unique attachment ID (also filename stem in `.piframe/chat-media/`). */
  id: string
  kind: ChatAttachmentKind
  /** Display filename shown in composer previews and sent messages. */
  name: string
  /** Normalized MIME type (e.g. "image/png"). */
  mimeType: string
  /** File size in bytes. */
  size: number
  /** Stored filename inside `.piframe/chat-media/` (e.g. "<uuid>.png"). */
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
  /** Structured payload for custom entries, preserved for future extension chat renderers. */
  customData?: unknown
  text: string
  thinking?: string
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
}

export type PiModelInputModality = 'text' | 'image'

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

export interface PiInstallStatus {
  installed: boolean
  binaryPath: string | null
  configuredPath: string | null
  version: string | null
  source: 'configured' | 'path' | 'login-shell' | 'common-path' | 'none'
  error?: string
}

export interface PiVaultTrustStatus {
  state: PiTrustState
  detectedPaths: string[]
  source?: 'piframe' | 'pi-cli'
}

export interface PiStatusSnapshot {
  install: PiInstallStatus
  trust: PiVaultTrustStatus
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
  stats?: PiSessionStats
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
  | { sessionId: string; type: 'extension_notify'; notification: ExtensionNotification }
  | { sessionId: string; type: 'extension_ui_state'; patch: ExtensionUiStatePatch }
  | { sessionId: string; type: 'queue_update'; steering: string[]; followUp: string[] }
  | { sessionId: string; type: 'compaction_start'; reason: string }
  | { sessionId: string; type: 'compaction_end'; aborted?: boolean; errorMessage?: string }
  | { sessionId: string; type: 'session_updated'; session: PiSessionSummary }
  | { sessionId: string; type: 'state_changed'; state: PiLiveState }
  | { sessionId: string; type: 'status_changed'; status: PiStatusSnapshot }
  | { sessionId: string; type: 'error'; message: string }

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
