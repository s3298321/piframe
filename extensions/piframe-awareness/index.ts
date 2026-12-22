/**
 * Standard Pi extension entry for `piframe-awareness`.
 *
 * Registers two zero-dependency read-only workspace awareness tools:
 * - `get_active_file`: checks which file the user currently has open in piframe.
 * - `get_navigation_history`: returns up to the last 15 navigation turns (files opened).
 *
 * Works both inside the piframe desktop app (via `globalThis.__PIFRAME__`) and in
 * standalone `pi` CLI sessions opened in a piframe vault (via read-only fallback
 * against `<cwd>/.piframe/piframe.db`).
 */

import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'

export const GET_ACTIVE_FILE_TOOL_NAME = 'get_active_file'
export const GET_NAVIGATION_HISTORY_TOOL_NAME = 'get_navigation_history'
export const MAX_NAVIGATION_TURNS = 15
export const DEFAULT_NAVIGATION_TURNS = 15

export type AwarenessSource = 'piframe-host' | 'vault-db' | 'unavailable'

export interface NavigationEntry {
  path: string
  openedAt: number
}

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

export interface PiToolTextContent {
  type: 'text'
  text: string
}

export interface PiToolResult<TDetails = unknown> {
  content: PiToolTextContent[]
  details: TDetails
  isError?: boolean
}

export interface PiToolExecutionContext {
  cwd?: string
  hasUI?: boolean
  mode?: string
  ui?: {
    notify?: (message: string, type?: 'info' | 'warning' | 'error') => void
  }
}

export interface PiToolDefinition<TParams = unknown, TDetails = unknown> {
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
    onUpdate: ((partialResult: PiToolResult<TDetails>) => void) | undefined,
    ctx: PiToolExecutionContext
  ) => Promise<PiToolResult<TDetails>>
}

export interface PiExtensionAPI {
  registerTool?: (tool: PiToolDefinition<any, any>) => void
  registerCommand?: (
    name: string,
    options: {
      description?: string
      handler: (args: string, ctx: PiToolExecutionContext) => Promise<void> | void
    }
  ) => void
}

interface PiframeAwarenessHostBridge {
  readonly apiVersion?: number
  getVaultPath?: () => string | null
  getActiveFile?: () => { path: string } | null
  getNavigationHistory?: (limit?: number) => NavigationEntry[]
}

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

function resolveCwd(ctx?: PiToolExecutionContext): string | null {
  if (typeof ctx?.cwd === 'string' && ctx.cwd.trim().length > 0) {
    return ctx.cwd.trim()
  }
  return null
}

function getMatchingHostBridge(cwd: string | null): {
  bridge: PiframeAwarenessHostBridge
  vaultPath: string
} | null {
  const bridge = (globalThis as { __PIFRAME__?: PiframeAwarenessHostBridge }).__PIFRAME__
  if (!bridge) return null
  const hostVault = typeof bridge.getVaultPath === 'function' ? bridge.getVaultPath() : null
  if (!hostVault) return null
  if (cwd !== null && safeRealpath(cwd) !== safeRealpath(hostVault)) {
    return null
  }
  return { bridge, vaultPath: hostVault }
}

async function openReadOnlyVaultDb(vaultPath: string) {
  const dbPath = path.join(vaultPath, '.piframe', 'piframe.db')
  if (!existsSync(dbPath)) return null
  try {
    const { DatabaseSync } = await import('node:sqlite')
    return new DatabaseSync(dbPath, { readOnly: true, timeout: 2000 })
  } catch {
    return null
  }
}

export async function readActiveFileState(
  ctx?: PiToolExecutionContext
): Promise<ActiveFileToolDetails> {
  const cwd = resolveCwd(ctx)
  const host = getMatchingHostBridge(cwd)

  if (host && typeof host.bridge.getActiveFile === 'function') {
    const active = host.bridge.getActiveFile()
    const activeFilePath = normalizeActivePath(active?.path)
    const exists = activeFilePath
      ? existsSync(path.resolve(host.vaultPath, activeFilePath))
      : undefined
    return {
      activeFilePath,
      ...(exists !== undefined ? { exists } : {}),
      source: 'piframe-host'
    }
  }

  const fallbackVaultPath = cwd ?? process.cwd()
  const db = await openReadOnlyVaultDb(fallbackVaultPath)
  if (!db) {
    return { activeFilePath: null, source: 'unavailable' }
  }

  try {
    const row = db
      .prepare("SELECT value FROM settings WHERE key = 'activeFilePath'")
      .get() as { value?: string } | undefined
    let activeFilePath: string | null = null
    if (typeof row?.value === 'string') {
      try {
        activeFilePath = normalizeActivePath(JSON.parse(row.value))
      } catch {
        activeFilePath = null
      }
    }
    const exists = activeFilePath
      ? existsSync(path.resolve(fallbackVaultPath, activeFilePath))
      : undefined
    return {
      activeFilePath,
      ...(exists !== undefined ? { exists } : {}),
      source: 'vault-db'
    }
  } catch {
    return { activeFilePath: null, source: 'vault-db' }
  } finally {
    db.close()
  }
}

export async function readNavigationHistoryState(
  rawLimit: unknown,
  ctx?: PiToolExecutionContext
): Promise<NavigationHistoryToolDetails> {
  const limit = normalizeLimit(rawLimit)
  const cwd = resolveCwd(ctx)
  const host = getMatchingHostBridge(cwd)

  if (host && typeof host.bridge.getNavigationHistory === 'function') {
    const entries = normalizeNavigationEntries(host.bridge.getNavigationHistory(limit), limit)
    return {
      entries,
      count: entries.length,
      limit,
      source: 'piframe-host'
    }
  }

  const fallbackVaultPath = cwd ?? process.cwd()
  const db = await openReadOnlyVaultDb(fallbackVaultPath)
  if (!db) {
    return {
      entries: [],
      count: 0,
      limit,
      source: 'unavailable'
    }
  }

  try {
    const rows = db
      .prepare(
        'SELECT path, opened_at FROM navigation_history ORDER BY opened_at DESC, id DESC LIMIT ?'
      )
      .all(limit) as Array<{ path: string; opened_at: number }>
    const entries = normalizeNavigationEntries(
      rows.map((row) => ({ path: row.path, openedAt: row.opened_at })),
      limit
    )
    return {
      entries,
      count: entries.length,
      limit,
      source: 'vault-db'
    }
  } catch {
    return {
      entries: [],
      count: 0,
      limit,
      source: 'vault-db'
    }
  } finally {
    db.close()
  }
}

export function createGetActiveFileTool(): PiToolDefinition<
  Record<string, never>,
  ActiveFileToolDetails
> {
  return {
    name: GET_ACTIVE_FILE_TOOL_NAME,
    label: 'Active File',
    description:
      'Check which file the user currently has open in the piframe workspace. Returns the vault-relative path of the active file, or states that no file is currently open.',
    promptSnippet: "Check which file is currently open in the user's piframe workspace",
    promptGuidelines: [
      'Call get_active_file when the user refers to "this file", "the current file", "what I have open", or asks about the document they are viewing without naming it.',
      'After retrieving the active file path, use read (or a specialized format tool such as word_read or excel_read) if you need its contents.'
    ],
    parameters: GET_ACTIVE_FILE_PARAMETERS,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    executionMode: 'parallel',
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      const details = await readActiveFileState(ctx)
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

export function createGetNavigationHistoryTool(): PiToolDefinition<
  NavigationHistoryParams,
  NavigationHistoryToolDetails
> {
  return {
    name: GET_NAVIGATION_HISTORY_TOOL_NAME,
    label: 'Navigation History',
    description:
      'Get the user\'s recent file navigation history in the piframe workspace (up to the last 15 navigation turns / files opened, ordered most-recent first with timestamps).',
    promptSnippet: 'Inspect up to the last 15 files the user recently opened in the workspace',
    promptGuidelines: [
      'Call get_navigation_history when the user asks about recently opened files, previous files they were viewing, or recent workspace navigation context.'
    ],
    parameters: GET_NAVIGATION_HISTORY_PARAMETERS,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    executionMode: 'parallel',
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const details = await readNavigationHistoryState(params?.limit, ctx)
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
          content: [{ type: 'text', text: 'No recent navigation history recorded for this workspace.' }],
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

export default function piframeAwarenessExtension(pi: PiExtensionAPI): void {
  if (typeof pi?.registerTool === 'function') {
    pi.registerTool(createGetActiveFileTool())
    pi.registerTool(createGetNavigationHistoryTool())
  }

  if (typeof pi?.registerCommand === 'function') {
    pi.registerCommand('awareness', {
      description: 'Show the currently open file and recent navigation turn count in piframe',
      handler: async (_args, ctx) => {
        const [active, history] = await Promise.all([
          readActiveFileState(ctx),
          readNavigationHistoryState(DEFAULT_NAVIGATION_TURNS, ctx)
        ])
        const activeText = active.activeFilePath ?? 'none'
        ctx.ui?.notify?.(
          `piframe-awareness: active file = ${activeText} · recent navigation turns = ${history.count}/${MAX_NAVIGATION_TURNS}`,
          'info'
        )
      }
    })
  }
}
