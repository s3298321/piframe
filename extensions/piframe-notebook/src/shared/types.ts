/**
 * Shared types for `piframe-notebook` (main backend, renderer UI, core parser, and tests).
 */

export type ThemeId = 'bond' | 'panda' | 'system'
export type EffectiveAppearance = 'dark' | 'light'

export interface ThemeState {
  theme: ThemeId
  effectiveAppearance: EffectiveAppearance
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

export interface PiframeExtensionEvent {
  extensionId: string
  event: string
  payload?: unknown
}

export interface ExtensionFilesApi {
  stat?: (relPath: string) => Promise<FileStatResult>
  readText: (relPath: string) => Promise<FileTextResult>
  writeText: (
    relPath: string,
    content: string,
    expectedHash?: string | null
  ) => Promise<FileWriteResult>
}

export interface ExtensionRpcApi {
  call: <T = unknown>(method: string, params?: unknown) => Promise<T>
  onEvent: (handler: (event: PiframeExtensionEvent) => void) => () => void
}

export interface FileHandlerHeaderMenuItem {
  id: string
  label: string
  icon?: string
  hint?: string
  checked?: boolean
  checkType?: 'checkbox' | 'radio'
  hideCheck?: boolean
  closeOnSelect?: boolean
  disabled?: boolean
  danger?: boolean
  separatorBefore?: boolean
  className?: string
  onSelect: () => void
}

export interface FileHandlerHeaderApi {
  readonly actionsEl: HTMLDivElement
  setBadge: (label: string | null) => void
  setStatus: (text: string | null, tone?: 'muted' | 'dirty' | 'err') => void
  setMenuItems: (
    items: FileHandlerHeaderMenuItem[] | (() => FileHandlerHeaderMenuItem[])
  ) => void
}

export interface FileHandlerContext {
  readonly kind: 'fileHandler'
  readonly extensionId: string
  readonly projectPath: string
  readonly filePath: string
  readonly externalChangeVersion: number
  readonly theme: ThemeState
  readonly textScale?: number
  readonly files: ExtensionFilesApi
  readonly rpc: ExtensionRpcApi
  readonly header?: FileHandlerHeaderApi
  readonly chat: {
    askAbout: (quote: ChatQuote) => void
  }
  readonly onExternalChange?: (handler: () => void) => () => void
  readonly onThemeChange?: (handler: (theme: ThemeState) => void) => () => void
  readonly onTextScaleChange?: (handler: (scale: number) => void) => () => void
  readonly onUpdateTextScale?: (scale: number) => void
  readonly onRevealInFinder?: () => void
  readonly onOpenSettings: (tab?: 'providers' | 'extensions' | 'appearance' | 'about') => void
}

export type BackendRpcHandler = (params: unknown) => Promise<unknown> | unknown

export interface ExtensionBackendSettingsApi {
  getAll: (scope?: 'user' | 'project' | 'effective') => Record<string, unknown>
  get: (key: string, scope?: 'user' | 'project' | 'effective') => unknown
  set: (key: string, value: unknown, scope?: 'user' | 'project') => void
  delete: (key: string, scope?: 'user' | 'project') => void
  reset: (scope?: 'user' | 'project') => void
}

export interface PiframeMainContext {
  extensionId: string
  extensionDir: string
  projectPath: string | null
  registerRpc: (method: string, handler: BackendRpcHandler) => void
  emit: (event: string, payload?: unknown) => void
  settings?: ExtensionBackendSettingsApi
}

export interface FloatingAskOffer {
  quote: ChatQuote
  x: number
  y: number
  onAttach?: () => void
}

// =============================================================================
// Jupyter Notebook (nbformat v4) Types
// =============================================================================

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

// =============================================================================
// Existing Python Environment Discovery & Kernel Types (NO bundled Python)
// =============================================================================

export type PythonEnvKind = 'venv' | 'conda' | 'pyenv' | 'homebrew' | 'system' | 'custom'
export type PythonEnvStatus = 'ready' | 'missing' | 'invalid'

export interface PythonEnvironment {
  /** Absolute path to the Python interpreter executable (symlinks preserved for venvs). */
  pythonPath: string
  /** Friendly display name (e.g. ".venv (Project)", "conda: ml", "Homebrew Python"). */
  name: string
  /** Detected Python version string (e.g. "3.11.6"), or "" if unavailable. */
  pythonVersion: string
  /** Origin category of this existing environment. */
  kind: PythonEnvKind
  /** Validation status of this interpreter. */
  status: PythonEnvStatus
  /** Human-readable diagnostic when status !== 'ready'. */
  statusMessage?: string
  /** Whether the interpreter is inside a virtual environment or conda prefix. */
  isVenv: boolean
  /** Root directory of the virtual/conda environment when `isVenv` is true. */
  venvDir?: string
  /** Whether this interpreter was added manually by the user as a custom path. */
  isCustom?: boolean
}

export interface NotebookEnvDiscoveryResult {
  environments: PythonEnvironment[]
  projectDefaultPath: string | null
}

export interface NotebookEnvSelection {
  pythonPath: string | null
  source: 'notebook' | 'project' | 'none'
  environment: PythonEnvironment | null
  projectDefaultPath: string | null
}

export type NotebookKernelState = 'stopped' | 'starting' | 'idle' | 'busy' | 'error'

export interface NotebookKernelStatus {
  notebookPath: string
  pythonPath: string | null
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

export const NOTEBOOK_EVENT_NAME = 'notebook-event'
