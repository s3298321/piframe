export interface NavigationEntry {
  path: string
  openedAt: number
}

export interface HostWorkspaceSummary {
  kind: 'files' | 'extension'
  key: string
  extensionId: string
  workspaceId: string
  label: string
  icon?: string
  extensionName?: string
  hidden: boolean
  order?: number
}

export interface HostActiveWorkspaceState {
  kind: 'files' | 'extension'
  workspaceId: string
  extensionId?: string | null
  label: string
  activeFilePath?: string | null
}

export interface HostNavigationOptions {
  sessionId?: string
  timeoutMs?: number
}

export interface HostNavigationResult<TState = unknown> {
  ok: boolean
  state?: TState
  message?: string
  error?: string
}

export type HostWorkspaceTarget = string | { extensionId?: string; workspaceId: string }

export interface HostWorkspaceNavigationRequest<
  TAction extends string = string,
  TPayload = unknown
> {
  extensionId: string
  workspaceId: string
  action?: TAction
  payload?: TPayload
}

export interface HostNavigationApi {
  listWorkspaces: (options?: { includeHidden?: boolean }) => HostWorkspaceSummary[]
  getActiveWorkspace: (
    options?: HostNavigationOptions
  ) => Promise<HostActiveWorkspaceState | null> | HostActiveWorkspaceState | null
  openFile: (
    relPath: string,
    options?: HostNavigationOptions
  ) => Promise<HostNavigationResult<{ path: string; kind: 'file' | 'folder' }>>
  openWorkspace: (
    target: HostWorkspaceTarget,
    options?: HostNavigationOptions
  ) => Promise<
    HostNavigationResult<{ workspaceId: string; extensionId?: string | null; label: string }>
  >
  navigateWorkspace: <TState = unknown>(
    request: HostWorkspaceNavigationRequest,
    options?: HostNavigationOptions
  ) => Promise<HostNavigationResult<TState>>
}

export interface HostNavigationBridge {
  readonly apiVersion: number
  getProjectPath: () => string | null
  getActiveFile?: (options?: { sessionId?: string }) => { path: string } | null
  getNavigationHistory?: (limit?: number) => NavigationEntry[]
  navigation?: HostNavigationApi
}

export interface NavigationToolContext {
  cwd?: string
  ui?: {
    piframe?: {
      sessionId?: string
    }
  }
}

export interface NavigationToolTextContent {
  type: 'text'
  text: string
}

export interface NavigationToolResult<TDetails = unknown> {
  content: NavigationToolTextContent[]
  details: TDetails
  isError?: boolean
}

export interface NavigationToolDefinition<TParams = unknown, TDetails = unknown> {
  name: string
  label: string
  description: string
  promptSnippet?: string
  promptGuidelines?: string[]
  parameters: Record<string, unknown>
  annotations?: {
    readOnlyHint?: boolean
    destructiveHint?: boolean
    idempotentHint?: boolean
    openWorldHint?: boolean
  }
  executionMode?: 'sequential' | 'parallel'
  execute: (
    toolCallId: string,
    params: TParams,
    signal: AbortSignal | undefined,
    onUpdate: ((partialResult: NavigationToolResult<TDetails>) => void) | undefined,
    ctx: NavigationToolContext
  ) => Promise<NavigationToolResult<TDetails>>
}

export interface WorkspaceNavigationCommand<
  TAction extends string = string,
  TPayload = unknown
> {
  action: TAction
  payload?: TPayload
}

export type WorkspaceNavigationHandler<TState = unknown> = (
  command: WorkspaceNavigationCommand
) => HostNavigationResult<TState> | void | Promise<HostNavigationResult<TState> | void>

export interface ExtensionNavigationApi {
  onNavigate: (handler: WorkspaceNavigationHandler) => () => void
}

export type WorkspaceNavigationPrepared<
  TAction extends string = string,
  TPayload = unknown,
  TDetails = unknown
> =
  | {
      action: TAction
      payload?: TPayload
      summary?: string
      details?: TDetails
    }
  | {
      error: string
      details?: TDetails
    }

export interface WorkspaceNavigationToolConfig<
  TParams = unknown,
  TAction extends string = string,
  TPayload = unknown,
  TDetails = unknown
> {
  name: string
  label: string
  description: string
  promptSnippet?: string
  promptGuidelines?: string[]
  parameters: Record<string, unknown>
  annotations?: NavigationToolDefinition['annotations']
  executionMode?: 'sequential' | 'parallel'
  extensionId: string
  workspaceId: string
  extensionLabel?: string
  timeoutMs?: number
  prepare: (
    params: TParams,
    ctx: NavigationToolContext
  ) =>
    | WorkspaceNavigationPrepared<TAction, TPayload, TDetails>
    | Promise<WorkspaceNavigationPrepared<TAction, TPayload, TDetails>>
  formatSuccess?: (
    result: HostNavigationResult,
    prepared: Extract<WorkspaceNavigationPrepared<TAction, TPayload, TDetails>, { action: TAction }>
  ) => string
}
