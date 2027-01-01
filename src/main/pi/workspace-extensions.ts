/**
 * Core built-in Pi extensions for piframe workspace awareness and UI navigation:
 *
 * - `builtin:awareness`: read-only awareness tools (`get_active_file`, `get_navigation_history`,
 *   `get_active_workspace`) and `/awareness` command. Preserves standalone `pi` CLI fallback
 *   against `<cwd>/.piframe/state.json` when no matching host bridge is present.
 * - `builtin:navigation`: UI navigation tools (`list_workspaces`, `open_file`, `open_workspace`)
 *   backed by `globalThis.__PIFRAME__.navigation`.
 *
 * Registered separately with `{ builtin: true, replaceable: true }` so a third-party extension
 * replacing `get_active_file` replaces only `builtin:awareness` while `builtin:navigation`
 * stays active.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import type {
  ExtensionAPI,
  ExtensionFactory,
  ToolDefinition
} from '@earendil-works/pi-coding-agent'
import {
  getHostNavigationBridge,
  resolveSessionId,
  unavailableNavigationResult,
  type HostNavigationBridge,
  type NavigationToolContext
} from '@piframe/navigation'
import type { NavigationEntry, PiframeWorkspaceSummary } from '../../shared/types'

export const GET_ACTIVE_FILE_TOOL_NAME = 'get_active_file'
export const GET_NAVIGATION_HISTORY_TOOL_NAME = 'get_navigation_history'
export const GET_ACTIVE_WORKSPACE_TOOL_NAME = 'get_active_workspace'
export const LIST_WORKSPACES_TOOL_NAME = 'list_workspaces'
export const OPEN_FILE_TOOL_NAME = 'open_file'
export const OPEN_WORKSPACE_TOOL_NAME = 'open_workspace'

export const MAX_NAVIGATION_TURNS = 15
export const DEFAULT_NAVIGATION_TURNS = 15

export type AwarenessSource = 'piframe-host' | 'workspace-state' | 'unavailable'

export interface FormattedNavigationEntry extends NavigationEntry {
  openedAtIso: string
}

export interface ActiveFileToolDetails {
  activeFilePath: string | null
  exists?: boolean
  source: AwarenessSource
}

export interface NavigationHistoryParams {
  limit?: number
}

export interface NavigationHistoryToolDetails {
  entries: FormattedNavigationEntry[]
  count: number
  limit: number
  source: AwarenessSource
}

export interface ActiveWorkspaceToolDetails {
  kind?: 'files' | 'extension'
  workspaceId: string | null
  extensionId: string | null
  label: string | null
  activeFilePath: string | null
  source: AwarenessSource
}

export interface ListWorkspacesToolDetails {
  workspaces: PiframeWorkspaceSummary[]
  count: number
}

export interface OpenFileParams {
  path: string
}

export interface OpenWorkspaceParams {
  workspaceId: string
}

type ToolParameters = Parameters<ExtensionAPI['registerTool']>[0]['parameters']

export const GET_ACTIVE_FILE_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  properties: {},
  additionalProperties: false
}

export const GET_NAVIGATION_HISTORY_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  properties: {
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: MAX_NAVIGATION_TURNS,
      description: `Maximum number of recent navigation turns to return (default: ${DEFAULT_NAVIGATION_TURNS}, max: ${MAX_NAVIGATION_TURNS}).`
    }
  },
  additionalProperties: false
}

export const GET_ACTIVE_WORKSPACE_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  properties: {},
  additionalProperties: false
}

export const LIST_WORKSPACES_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  properties: {},
  additionalProperties: false
}

export const OPEN_FILE_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  properties: {
    path: {
      type: 'string',
      minLength: 1,
      description:
        'Project-relative path of the file or folder to open or reveal in the Files workspace.'
    }
  },
  required: ['path'],
  additionalProperties: false
}

export const OPEN_WORKSPACE_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  properties: {
    workspaceId: {
      type: 'string',
      minLength: 1,
      description:
        'Workspace ID (for example "files" or an extension workspace ID) or canonical "<extensionId>:<workspaceId>" key to switch to.'
    }
  },
  required: ['workspaceId'],
  additionalProperties: false
}

function safeRealpath(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

function normalizeLimit(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_NAVIGATION_TURNS
  }
  return Math.max(1, Math.min(Math.floor(raw), MAX_NAVIGATION_TURNS))
}

function normalizeActivePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

function normalizeNavigationEntries(raw: unknown, limit: number): FormattedNavigationEntry[] {
  if (!Array.isArray(raw)) return []
  const out: FormattedNavigationEntry[] = []
  for (const item of raw) {
    if (out.length >= limit) break
    if (!item || typeof item !== 'object') continue
    const rec = item as { path?: unknown; openedAt?: unknown }
    const relPath = normalizeActivePath(rec.path)
    const openedAt =
      typeof rec.openedAt === 'number' && Number.isFinite(rec.openedAt) ? rec.openedAt : 0
    if (!relPath) continue
    const date = new Date(openedAt)
    const openedAtIso = Number.isNaN(date.getTime()) ? '' : date.toISOString()
    out.push({ path: relPath, openedAt, openedAtIso })
  }
  return out
}

function resolveCwd(ctx?: NavigationToolContext): string | null {
  if (typeof ctx?.cwd === 'string' && ctx.cwd.trim().length > 0) {
    return ctx.cwd.trim()
  }
  return null
}

function getMatchingAwarenessBridge(
  ctx?: NavigationToolContext
): { bridge: HostNavigationBridge; projectPath: string } | null {
  const navHost = getHostNavigationBridge(ctx)
  if (navHost) {
    return navHost
  }

  const bridge = globalThis.__PIFRAME__
  if (!bridge || typeof bridge.getProjectPath !== 'function') return null
  const hostProject = bridge.getProjectPath()
  if (typeof hostProject !== 'string' || !hostProject.trim()) return null

  const cwd = resolveCwd(ctx)
  if (cwd !== null && safeRealpath(cwd) !== safeRealpath(hostProject)) {
    return null
  }
  return { bridge, projectPath: hostProject }
}

export function resolveWorkspaceStatePath(projectPath: string): string {
  return path.join(path.resolve(projectPath), '.piframe', 'state.json')
}

interface PersistedWorkspaceState {
  activeFilePath?: unknown
  navigationHistory?: unknown
}

function readWorkspaceStateJson(projectPath: string): PersistedWorkspaceState | null {
  const statePath = resolveWorkspaceStatePath(projectPath)
  if (!existsSync(statePath)) return null
  try {
    const parsed: unknown = JSON.parse(readFileSync(statePath, 'utf8'))
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as PersistedWorkspaceState
    }
    return null
  } catch {
    return null
  }
}

function readVisibleWorkspaces(bridge: HostNavigationBridge): PiframeWorkspaceSummary[] {
  if (typeof bridge.navigation?.listWorkspaces !== 'function') return []
  try {
    const raw = bridge.navigation.listWorkspaces()
    if (!Array.isArray(raw)) return []
    return raw.filter((ws) => ws && ws.hidden !== true)
  } catch {
    return []
  }
}

function formatWorkspaceHint(workspaces: readonly PiframeWorkspaceSummary[]): string {
  if (workspaces.length === 0) return ''
  const entries = workspaces.map((ws) =>
    ws.kind === 'extension' && ws.extensionId
      ? `${ws.workspaceId} (${ws.label}, ${ws.extensionId}:${ws.workspaceId})`
      : `${ws.workspaceId} (${ws.label})`
  )
  return ` Available workspaces: ${entries.join(', ')}.`
}

export async function readActiveFileState(
  ctx?: NavigationToolContext
): Promise<ActiveFileToolDetails> {
  const host = getMatchingAwarenessBridge(ctx)

  if (host && typeof host.bridge.getActiveFile === 'function') {
    const sessionId = resolveSessionId(ctx)
    const active = host.bridge.getActiveFile(sessionId !== undefined ? { sessionId } : undefined)
    const activeFilePath = normalizeActivePath(active?.path)
    const exists = activeFilePath
      ? existsSync(path.resolve(host.projectPath, activeFilePath))
      : undefined
    return {
      activeFilePath,
      ...(exists !== undefined ? { exists } : {}),
      source: 'piframe-host'
    }
  }

  const fallbackProjectPath = resolveCwd(ctx) ?? process.cwd()
  const state = readWorkspaceStateJson(fallbackProjectPath)
  if (!state) {
    return { activeFilePath: null, source: 'unavailable' }
  }

  const activeFilePath = normalizeActivePath(state.activeFilePath)
  const exists = activeFilePath
    ? existsSync(path.resolve(fallbackProjectPath, activeFilePath))
    : undefined
  return {
    activeFilePath,
    ...(exists !== undefined ? { exists } : {}),
    source: 'workspace-state'
  }
}

export async function readNavigationHistoryState(
  rawLimit: unknown,
  ctx?: NavigationToolContext
): Promise<NavigationHistoryToolDetails> {
  const limit = normalizeLimit(rawLimit)
  const host = getMatchingAwarenessBridge(ctx)

  if (host && typeof host.bridge.getNavigationHistory === 'function') {
    const entries = normalizeNavigationEntries(host.bridge.getNavigationHistory(limit), limit)
    return {
      entries,
      count: entries.length,
      limit,
      source: 'piframe-host'
    }
  }

  const fallbackProjectPath = resolveCwd(ctx) ?? process.cwd()
  const state = readWorkspaceStateJson(fallbackProjectPath)
  if (!state) {
    return {
      entries: [],
      count: 0,
      limit,
      source: 'unavailable'
    }
  }

  const entries = normalizeNavigationEntries(state.navigationHistory, limit)
  return {
    entries,
    count: entries.length,
    limit,
    source: 'workspace-state'
  }
}

export async function readActiveWorkspaceState(
  ctx?: NavigationToolContext
): Promise<ActiveWorkspaceToolDetails> {
  const host = getHostNavigationBridge(ctx)
  if (!host?.bridge.navigation || typeof host.bridge.navigation.getActiveWorkspace !== 'function') {
    return {
      workspaceId: null,
      extensionId: null,
      label: null,
      activeFilePath: null,
      source: 'unavailable'
    }
  }

  const sessionId = resolveSessionId(ctx)
  let ws: Awaited<ReturnType<NonNullable<HostNavigationBridge['navigation']>['getActiveWorkspace']>>
  try {
    ws = await host.bridge.navigation.getActiveWorkspace(
      sessionId !== undefined ? { sessionId } : undefined
    )
  } catch {
    return {
      workspaceId: null,
      extensionId: null,
      label: null,
      activeFilePath: null,
      source: 'unavailable'
    }
  }
  if (!ws) {
    return {
      workspaceId: null,
      extensionId: null,
      label: null,
      activeFilePath: null,
      source: 'piframe-host'
    }
  }

  const workspaceId =
    typeof ws.workspaceId === 'string' && ws.workspaceId.trim().length > 0
      ? ws.workspaceId.trim()
      : 'files'
  const extensionId =
    typeof ws.extensionId === 'string' && ws.extensionId.trim().length > 0
      ? ws.extensionId.trim()
      : null
  const label =
    typeof ws.label === 'string' && ws.label.trim().length > 0 ? ws.label.trim() : workspaceId
  const activeFilePath = normalizeActivePath(ws.activeFilePath)

  return {
    kind: ws.kind,
    workspaceId,
    extensionId,
    label,
    activeFilePath,
    source: 'piframe-host'
  }
}

function createGetActiveFileTool(): ToolDefinition<ToolParameters, ActiveFileToolDetails> {
  return {
    name: GET_ACTIVE_FILE_TOOL_NAME,
    label: 'Active File',
    description:
      'Check which file the user currently has open in the piframe workspace. Returns the project-relative path of the active file, or states that no file is currently open.',
    promptSnippet: "Check which file is currently open in the user's piframe workspace",
    promptGuidelines: [
      'Call get_active_file when the user refers to "this file", "the current file", "what I have open", or asks about the document they are viewing without naming it.',
      'After retrieving the active file path, use read (or a specialized format tool provided by an installed extension) if you need its contents.'
    ],
    parameters: GET_ACTIVE_FILE_PARAMETERS as unknown as ToolParameters,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    executionMode: 'parallel',
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      const details = await readActiveFileState(ctx as NavigationToolContext)
      if (details.source === 'unavailable') {
        return {
          content: [
            {
              type: 'text',
              text: 'No piframe workspace state is available for this directory (cannot determine the currently open file).'
            }
          ],
          details
        }
      }

      if (!details.activeFilePath) {
        return {
          content: [{ type: 'text', text: 'No file is currently open in the workspace.' }],
          details
        }
      }

      const suffix = details.exists === false ? ' (file no longer exists on disk)' : ''
      return {
        content: [
          {
            type: 'text',
            text: `Currently open file: ${details.activeFilePath}${suffix}`
          }
        ],
        details
      }
    }
  }
}

function createGetNavigationHistoryTool(): ToolDefinition<
  ToolParameters,
  NavigationHistoryToolDetails
> {
  return {
    name: GET_NAVIGATION_HISTORY_TOOL_NAME,
    label: 'Navigation History',
    description:
      "Get the user's recent file navigation history in the piframe workspace (up to the last 15 navigation turns / files opened, ordered most-recent first with timestamps).",
    promptSnippet: 'Inspect up to the last 15 files the user recently opened in the workspace',
    promptGuidelines: [
      'Call get_navigation_history when the user asks about recently opened files, previous files they were viewing, or recent workspace navigation context.'
    ],
    parameters: GET_NAVIGATION_HISTORY_PARAMETERS as unknown as ToolParameters,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    executionMode: 'parallel',
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const typedParams = params as NavigationHistoryParams | undefined
      const details = await readNavigationHistoryState(
        typedParams?.limit,
        ctx as NavigationToolContext
      )
      if (details.source === 'unavailable') {
        return {
          content: [
            {
              type: 'text',
              text: 'No piframe workspace state is available for this directory (cannot retrieve navigation history).'
            }
          ],
          details
        }
      }

      if (details.entries.length === 0) {
        return {
          content: [
            { type: 'text', text: 'No recent navigation history recorded for this workspace.' }
          ],
          details
        }
      }

      const turnLabel = details.entries.length === 1 ? 'turn' : 'turns'
      const lines = [
        `Recent navigation history (${details.entries.length} ${turnLabel}, most recent first):`,
        ...details.entries.map((entry, idx) =>
          entry.openedAtIso
            ? `${idx + 1}. ${entry.path} (${entry.openedAtIso})`
            : `${idx + 1}. ${entry.path}`
        )
      ]

      return {
        content: [{ type: 'text', text: lines.join('\n') }],
        details
      }
    }
  }
}

function createGetActiveWorkspaceTool(): ToolDefinition<
  ToolParameters,
  ActiveWorkspaceToolDetails
> {
  return {
    name: GET_ACTIVE_WORKSPACE_TOOL_NAME,
    label: 'Active Workspace',
    description:
      'Check which left-ribbon workspace the user currently has active in piframe (Files or an installed extension workspace) along with the active file path if any.',
    promptSnippet: "Check which left-ribbon workspace is currently active in piframe",
    promptGuidelines: [
      'Call get_active_workspace when the user asks which workspace or view they are currently in, or when you need to know the active left-ribbon workspace.'
    ],
    parameters: GET_ACTIVE_WORKSPACE_PARAMETERS as unknown as ToolParameters,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    executionMode: 'parallel',
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      const details = await readActiveWorkspaceState(ctx as NavigationToolContext)
      if (details.source === 'unavailable') {
        return {
          content: [
            {
              type: 'text',
              text: 'No piframe host workspace state is available for this directory (cannot determine the active workspace).'
            }
          ],
          details
        }
      }

      if (!details.workspaceId) {
        return {
          content: [{ type: 'text', text: 'No active workspace window is currently open.' }],
          details
        }
      }

      const qualifiedId = details.extensionId
        ? `${details.extensionId}:${details.workspaceId}`
        : details.workspaceId
      const filePart = details.activeFilePath ? `; active file: ${details.activeFilePath}` : ''
      return {
        content: [
          {
            type: 'text',
            text: `Active workspace: ${details.label} (${qualifiedId})${filePart}`
          }
        ],
        details
      }
    }
  }
}

function createListWorkspacesTool(): ToolDefinition<ToolParameters, ListWorkspacesToolDetails> {
  return {
    name: LIST_WORKSPACES_TOOL_NAME,
    label: 'List Workspaces',
    description:
      'List all available workspaces in the piframe left ribbon (the built-in Files workspace plus all currently visible extension workspaces).',
    promptSnippet: 'List available workspaces in the piframe left ribbon',
    promptGuidelines: [
      'Call list_workspaces before calling open_workspace when you are unsure of the exact workspaceId.'
    ],
    parameters: LIST_WORKSPACES_PARAMETERS as unknown as ToolParameters,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    executionMode: 'parallel',
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      const host = getHostNavigationBridge(ctx as NavigationToolContext)
      if (!host?.bridge.navigation) {
        return unavailableNavigationResult() as unknown as {
          content: Array<{ type: 'text'; text: string }>
          details: ListWorkspacesToolDetails
          isError: true
        }
      }

      const workspaces = readVisibleWorkspaces(host.bridge)
      const lines = [
        `Available workspaces (${workspaces.length}):`,
        ...workspaces.map((ws) =>
          ws.kind === 'extension' && ws.extensionId
            ? `- ${ws.label} (workspaceId: "${ws.workspaceId}", key: "${ws.extensionId}:${ws.workspaceId}")`
            : `- ${ws.label} (workspaceId: "${ws.workspaceId}")`
        )
      ]

      return {
        content: [{ type: 'text', text: lines.join('\n') }],
        details: { workspaces, count: workspaces.length }
      }
    }
  }
}

function createOpenFileTool(): ToolDefinition<ToolParameters, Record<string, unknown>> {
  return {
    name: OPEN_FILE_TOOL_NAME,
    label: 'Open File',
    description:
      'Open a file (or reveal a folder) in the piframe Files workspace for the user to view.',
    promptSnippet: 'Open a file or reveal a folder in the piframe workspace',
    promptGuidelines: [
      'Call open_file when the user asks to open, show, view, or navigate to a specific file or folder in the project.'
    ],
    parameters: OPEN_FILE_PARAMETERS as unknown as ToolParameters,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    executionMode: 'sequential',
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const navCtx = ctx as NavigationToolContext
      const host = getHostNavigationBridge(navCtx)
      if (!host?.bridge.navigation) {
        return unavailableNavigationResult()
      }

      const rawPath = (params as OpenFileParams | undefined)?.path
      const targetPath = typeof rawPath === 'string' ? rawPath.trim() : ''
      if (!targetPath) {
        const error = 'A non-empty project-relative file path is required.'
        return {
          content: [{ type: 'text', text: error }],
          details: { error },
          isError: true
        }
      }

      const sessionId = resolveSessionId(navCtx)
      let result: Awaited<ReturnType<NonNullable<HostNavigationBridge['navigation']>['openFile']>>
      try {
        result = await host.bridge.navigation.openFile(
          targetPath,
          sessionId !== undefined ? { sessionId } : undefined
        )
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err)
        return {
          content: [{ type: 'text', text: error }],
          details: { path: targetPath, error },
          isError: true
        }
      }

      if (!result.ok) {
        const error = result.error || result.message || `Failed to open "${targetPath}".`
        return {
          content: [{ type: 'text', text: error }],
          details: {
            path: targetPath,
            error,
            ...(result.state !== undefined ? { state: result.state } : {})
          },
          isError: true
        }
      }

      const openedPath = result.state?.path ?? targetPath
      const kind = result.state?.kind
      const text =
        result.message ||
        (kind === 'folder' ? `Revealed folder: ${openedPath}` : `Opened file: ${openedPath}`)
      return {
        content: [{ type: 'text', text }],
        details: {
          path: openedPath,
          ...(kind ? { kind } : {}),
          ...(result.state !== undefined ? { state: result.state } : {})
        }
      }
    }
  }
}

function createOpenWorkspaceTool(): ToolDefinition<ToolParameters, Record<string, unknown>> {
  return {
    name: OPEN_WORKSPACE_TOOL_NAME,
    label: 'Open Workspace',
    description:
      'Switch the piframe left ribbon to the Files workspace or an installed visible extension workspace.',
    promptSnippet: 'Switch the active workspace in the piframe left ribbon',
    promptGuidelines: [
      'Call open_workspace when the user asks to switch to Files or another left-ribbon workspace. Use list_workspaces first if you need to discover available workspace IDs.'
    ],
    parameters: OPEN_WORKSPACE_PARAMETERS as unknown as ToolParameters,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    executionMode: 'sequential',
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const navCtx = ctx as NavigationToolContext
      const host = getHostNavigationBridge(navCtx)
      if (!host?.bridge.navigation) {
        return unavailableNavigationResult()
      }

      const rawWorkspaceId = (params as OpenWorkspaceParams | undefined)?.workspaceId
      const targetWorkspaceId = typeof rawWorkspaceId === 'string' ? rawWorkspaceId.trim() : ''
      if (!targetWorkspaceId) {
        const available = readVisibleWorkspaces(host.bridge)
        const baseError = 'A non-empty workspaceId is required.'
        return {
          content: [{ type: 'text', text: `${baseError}${formatWorkspaceHint(available)}` }],
          details: { error: baseError, availableWorkspaces: available },
          isError: true
        }
      }

      const sessionId = resolveSessionId(navCtx)
      let result: Awaited<
        ReturnType<NonNullable<HostNavigationBridge['navigation']>['openWorkspace']>
      >
      try {
        result = await host.bridge.navigation.openWorkspace(
          targetWorkspaceId,
          sessionId !== undefined ? { sessionId } : undefined
        )
      } catch (err) {
        const available = readVisibleWorkspaces(host.bridge)
        const baseError = err instanceof Error ? err.message : String(err)
        return {
          content: [{ type: 'text', text: `${baseError}${formatWorkspaceHint(available)}` }],
          details: {
            workspaceId: targetWorkspaceId,
            error: baseError,
            availableWorkspaces: available
          },
          isError: true
        }
      }

      if (!result.ok) {
        const available = readVisibleWorkspaces(host.bridge)
        const baseError =
          result.error || result.message || `Failed to open workspace "${targetWorkspaceId}".`
        return {
          content: [{ type: 'text', text: `${baseError}${formatWorkspaceHint(available)}` }],
          details: {
            workspaceId: targetWorkspaceId,
            error: baseError,
            availableWorkspaces: available,
            ...(result.state !== undefined ? { state: result.state } : {})
          },
          isError: true
        }
      }

      const workspaceId = result.state?.workspaceId ?? targetWorkspaceId
      const label = result.state?.label ?? workspaceId
      const extensionId = result.state?.extensionId
      const text = result.message || `Switched to workspace: ${label} (${workspaceId})`

      return {
        content: [{ type: 'text', text }],
        details: {
          workspaceId,
          label,
          ...(extensionId ? { extensionId } : {}),
          ...(result.state !== undefined ? { state: result.state } : {})
        }
      }
    }
  }
}

/**
 * Creates the built-in `builtin:awareness` extension registering read-only workspace awareness
 * tools (`get_active_file`, `get_navigation_history`, `get_active_workspace`) and `/awareness`.
 */
export function createAwarenessExtension(): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    pi.registerTool(createGetActiveFileTool())
    pi.registerTool(createGetNavigationHistoryTool())
    pi.registerTool(createGetActiveWorkspaceTool())

    pi.registerCommand('awareness', {
      description:
        'Show the active workspace, currently open file, and recent navigation turn count in piframe',
      handler: async (_args, ctx) => {
        const navCtx = ctx as unknown as NavigationToolContext
        const [workspace, active, history] = await Promise.all([
          readActiveWorkspaceState(navCtx),
          readActiveFileState(navCtx),
          readNavigationHistoryState(DEFAULT_NAVIGATION_TURNS, navCtx)
        ])
        const workspaceText = workspace.label
          ? `${workspace.label} (${workspace.workspaceId})`
          : 'unavailable'
        const activeText = active.activeFilePath ?? 'none'
        ctx.ui?.notify?.(
          `awareness: workspace = ${workspaceText} · active file = ${activeText} · recent navigation turns = ${history.count}/${MAX_NAVIGATION_TURNS}`,
          'info'
        )
      }
    })
  }
}

/**
 * Creates the built-in `builtin:navigation` extension registering UI navigation tools
 * (`list_workspaces`, `open_file`, `open_workspace`).
 */
export function createNavigationExtension(): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    pi.registerTool(createListWorkspacesTool())
    pi.registerTool(createOpenFileTool())
    pi.registerTool(createOpenWorkspaceTool())
  }
}
