import { realpathSync } from 'node:fs'
import path from 'node:path'
import { parseTimeBound, searchActivityLog, summarizeActivityLog } from './query.js'
import { readActivityLog } from './store.js'
import {
  DEFAULT_ACTIVITY_LOG_FILENAME,
  type ActivityLogActor,
  type PiActivityToolContext,
  type PiActivityToolDefinition,
  type PiActivityToolResult
} from './types.js'

const VALID_ACTORS = new Set<ActivityLogActor>(['user', 'agent'])

function safeRealpath(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

export function defaultResolveProjectPath(ctx?: PiActivityToolContext): string | null {
  const cwd = typeof ctx?.cwd === 'string' && ctx.cwd.trim() ? ctx.cwd.trim() : null
  const host = (globalThis as { __PIFRAME__?: { getProjectPath?: () => string | null } }).__PIFRAME__
  const hostProject = typeof host?.getProjectPath === 'function' ? host.getProjectPath() : null
  if (hostProject && (!cwd || safeRealpath(cwd) === safeRealpath(hostProject))) {
    return hostProject
  }
  return cwd ?? process.cwd()
}

function asRecord(params: unknown): Record<string, unknown> {
  if (typeof params === 'object' && params !== null && !Array.isArray(params)) {
    return params as Record<string, unknown>
  }
  return {}
}

function optionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const val = obj[field]
  if (val === undefined) return undefined
  if (typeof val !== 'string') {
    throw new Error(`Invalid '${field}' parameter: expected a string.`)
  }
  return val
}

function optionalNonEmptyString(obj: Record<string, unknown>, field: string): string | undefined {
  const val = optionalString(obj, field)
  if (val === undefined) return undefined
  const trimmed = val.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function optionalBoolean(obj: Record<string, unknown>, field: string): boolean | undefined {
  const val = obj[field]
  if (val === undefined) return undefined
  if (typeof val !== 'boolean') {
    throw new Error(`Invalid '${field}' parameter: expected a boolean.`)
  }
  return val
}

function optionalPositiveInt(
  obj: Record<string, unknown>,
  field: string,
  fallback: number,
  min: number,
  max: number
): number {
  const raw = obj[field]
  if (raw === undefined) return fallback
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    throw new Error(`Invalid '${field}' parameter: expected an integer.`)
  }
  return Math.min(max, Math.max(min, raw))
}

function optionalActor(obj: Record<string, unknown>, field: string): ActivityLogActor | undefined {
  const val = optionalNonEmptyString(obj, field)
  if (val === undefined) return undefined
  if (!VALID_ACTORS.has(val as ActivityLogActor)) {
    throw new Error(`Invalid '${field}' parameter: expected 'user' or 'agent'.`)
  }
  return val as ActivityLogActor
}

function optionalEnum<T extends string>(
  obj: Record<string, unknown>,
  field: string,
  allowed: ReadonlySet<T>,
  allowedList: readonly T[]
): T | undefined {
  const val = optionalNonEmptyString(obj, field)
  if (val === undefined) return undefined
  if (!allowed.has(val as T)) {
    throw new Error(`Invalid '${field}' parameter: expected one of ${allowedList.join(', ')}.`)
  }
  return val as T
}

function optionalActions<TAction extends string>(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<TAction>,
  allowedList: readonly TAction[]
): Set<TAction> | undefined {
  const result = new Set<TAction>()
  const single = optionalNonEmptyString(obj, 'action')
  if (single !== undefined) {
    if (!allowed.has(single as TAction)) {
      throw new Error(`Invalid 'action' parameter: expected one of ${allowedList.join(', ')}.`)
    }
    result.add(single as TAction)
  }
  const many = obj.actions
  if (many !== undefined) {
    if (!Array.isArray(many)) {
      throw new Error("Invalid 'actions' parameter: expected an array of action names.")
    }
    for (const item of many) {
      if (typeof item !== 'string' || !allowed.has(item as TAction)) {
        throw new Error(`Invalid action '${String(item)}' in 'actions'.`)
      }
      result.add(item as TAction)
    }
  }
  return result.size > 0 ? result : undefined
}

function okJson(payload: unknown): PiActivityToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    details: payload
  }
}

function errResult(message: string): PiActivityToolResult {
  return {
    content: [{ type: 'text', text: message }],
    details: { error: message },
    isError: true
  }
}

export interface ActivityLogToolsConfig<
  TAction extends string = string,
  TEntityType extends string = string
> {
  /** Prefix used to form `<toolPrefix>_log_search` and `<toolPrefix>_log_summary`. */
  toolPrefix: string
  /** Optional explicit search tool name override. */
  searchToolName?: string
  /** Optional explicit summary tool name override. */
  summaryToolName?: string
  /** Human-readable extension label used in tool labels & descriptions (e.g. "OpenCourse"). */
  extensionLabel: string
  /** Project-relative extension data directory (e.g. `.pi/piframe-extension-data/piframe-opencourse`). */
  relRoot: string
  /** Log filename inside `relRoot` (default `activity.jsonl`). */
  filename?: string
  /** Allowed action names exposed in JSON Schema & validated at runtime. */
  actions: readonly TAction[]
  /** Allowed entity types exposed in JSON Schema & validated at runtime. */
  entityTypes: readonly TEntityType[]
  /** Optional custom search tool description. */
  searchDescription?: string
  /** Optional custom summary tool description. */
  summaryDescription?: string
  /** Optional promptSnippet override for the search tool. */
  searchPromptSnippet?: string
  /** Optional promptSnippet override for the summary tool. */
  summaryPromptSnippet?: string
  /** Optional custom project path resolver. */
  resolveProjectPath?: (ctx?: PiActivityToolContext) => string | null
  /** Optional custom project path resolver (alias for `resolveProjectPath`). */
  resolveProject?: (ctx?: PiActivityToolContext) => string | null
  /** Optional seed entity types included with count 0 in summary `byEntityType`. */
  seedEntityTypes?: readonly TEntityType[]
}

/**
 * Creates the standardized `<prefix>_log_search` and `<prefix>_log_summary` Pi tools
 * for any piframe extension using `@piframe/activity-log`.
 */
export function createActivityLogTools<
  TAction extends string = string,
  TEntityType extends string = string
>(
  config: ActivityLogToolsConfig<TAction, TEntityType>
): [PiActivityToolDefinition<any, any>, PiActivityToolDefinition<any, any>] {
  const filename = config.filename ?? DEFAULT_ACTIVITY_LOG_FILENAME
  const searchToolName = config.searchToolName ?? `${config.toolPrefix}_log_search`
  const summaryToolName = config.summaryToolName ?? `${config.toolPrefix}_log_summary`
  const resolveProject =
    config.resolveProjectPath ?? config.resolveProject ?? defaultResolveProjectPath
  const allowedActions = new Set<TAction>(config.actions)
  const allowedEntityTypes = new Set<TEntityType>(config.entityTypes)

  const searchTool: PiActivityToolDefinition = {
    name: searchToolName,
    label: `Search ${config.extensionLabel} Activity Log`,
    description:
      config.searchDescription ??
      `Search and filter the ${config.extensionLabel} activity log (${filename}) across user and agent actions. Supports actor, action(s), entityType, entityId, text query, date range, order, pagination, and compact output.`,
    promptSnippet:
      config.searchPromptSnippet ??
      `Search and inspect ${config.extensionLabel} user/agent activity history`,
    parameters: {
      type: 'object',
      properties: {
        actor: {
          type: 'string',
          enum: ['user', 'agent'],
          description: "Filter by who performed the action ('user' in UI or 'agent' via Pi tools)."
        },
        action: {
          type: 'string',
          enum: [...config.actions],
          description: 'Optional single action filter.'
        },
        actions: {
          type: 'array',
          items: { type: 'string', enum: [...config.actions] },
          description: 'Optional list of actions to match (OR).'
        },
        entityType: {
          type: 'string',
          enum: [...config.entityTypes],
          description: 'Optional entity type filter.'
        },
        entityId: {
          type: 'string',
          description: 'Optional exact entity ID to trace one item history.'
        },
        query: {
          type: 'string',
          description: 'Case-insensitive substring search across title, summary, changes, and details.'
        },
        since: {
          type: 'string',
          description: 'Inclusive lower bound (YYYY-MM-DD or ISO timestamp).'
        },
        until: {
          type: 'string',
          description: 'Inclusive upper bound (YYYY-MM-DD or ISO timestamp).'
        },
        order: {
          type: 'string',
          enum: ['desc', 'asc'],
          description: "Sort order by timestamp: 'desc' (newest first, default) or 'asc' (oldest first)."
        },
        limit: {
          type: 'integer',
          description: 'Maximum number of entries to return (default 50, max 200).'
        },
        offset: {
          type: 'integer',
          description: 'Number of matching entries to skip for pagination (default 0).'
        },
        compact: {
          type: 'boolean',
          description: 'When true, omits verbose changes/details payloads for token-efficient scanning.'
        }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
    executionMode: 'parallel',
    async execute(_id, params, _sig, _onUpdate, ctx) {
      const projectPath = resolveProject(ctx)
      if (!projectPath) return errResult('No active project found.')
      try {
        const rec = asRecord(params)
        const actor = optionalActor(rec, 'actor')
        const actions = optionalActions(rec, allowedActions, config.actions)
        const entityType = optionalEnum(rec, 'entityType', allowedEntityTypes, config.entityTypes)
        const entityId = optionalNonEmptyString(rec, 'entityId')
        const query = optionalString(rec, 'query')
        const sinceMs = parseTimeBound(optionalNonEmptyString(rec, 'since'), 'since')
        const untilMs = parseTimeBound(optionalNonEmptyString(rec, 'until'), 'until')
        const orderRaw = optionalNonEmptyString(rec, 'order') ?? 'desc'
        if (orderRaw !== 'desc' && orderRaw !== 'asc') {
          return errResult("Invalid 'order' parameter: expected 'desc' or 'asc'.")
        }
        const limit = optionalPositiveInt(rec, 'limit', 50, 1, 200)
        const offset = optionalPositiveInt(rec, 'offset', 0, 0, 100_000)
        const compact = optionalBoolean(rec, 'compact') ?? false

        const allEntries = readActivityLog<TAction, TEntityType>(
          projectPath,
          config.relRoot,
          filename
        )
        return okJson(
          searchActivityLog(allEntries, {
            actor,
            actions,
            entityType,
            entityId,
            query,
            sinceMs,
            untilMs,
            order: orderRaw,
            limit,
            offset,
            compact
          })
        )
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err))
      }
    }
  }

  const summaryTool: PiActivityToolDefinition = {
    name: summaryToolName,
    label: `Summarize ${config.extensionLabel} Activity Log`,
    description:
      config.summaryDescription ??
      `Return a compact statistical overview of ${config.extensionLabel} activity (counts by actor, action, entity type, daily breakdown, and most active entities) over an optional date range or filter, without dumping raw log entries.`,
    promptSnippet:
      config.summaryPromptSnippet ??
      `Get high-level summary stats of ${config.extensionLabel} activity log`,
    parameters: {
      type: 'object',
      properties: {
        actor: {
          type: 'string',
          enum: ['user', 'agent'],
          description: "Optional actor filter ('user' or 'agent')."
        },
        entityType: {
          type: 'string',
          enum: [...config.entityTypes],
          description: 'Optional entity type filter.'
        },
        entityId: {
          type: 'string',
          description: 'Optional exact entity ID filter.'
        },
        since: {
          type: 'string',
          description: 'Inclusive lower bound (YYYY-MM-DD or ISO timestamp).'
        },
        until: {
          type: 'string',
          description: 'Inclusive upper bound (YYYY-MM-DD or ISO timestamp).'
        },
        topEntitiesLimit: {
          type: 'integer',
          description: 'Maximum number of top active entities to return (default 10, max 50).'
        }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false },
    executionMode: 'parallel',
    async execute(_id, params, _sig, _onUpdate, ctx) {
      const projectPath = resolveProject(ctx)
      if (!projectPath) return errResult('No active project found.')
      try {
        const rec = asRecord(params)
        const actor = optionalActor(rec, 'actor')
        const entityType = optionalEnum(rec, 'entityType', allowedEntityTypes, config.entityTypes)
        const entityId = optionalNonEmptyString(rec, 'entityId')
        const sinceMs = parseTimeBound(optionalNonEmptyString(rec, 'since'), 'since')
        const untilMs = parseTimeBound(optionalNonEmptyString(rec, 'until'), 'until')
        const topEntitiesLimit = optionalPositiveInt(rec, 'topEntitiesLimit', 10, 1, 50)

        const allEntries = readActivityLog<TAction, TEntityType>(
          projectPath,
          config.relRoot,
          filename
        )
        return okJson(
          summarizeActivityLog(allEntries, {
            actor,
            entityType,
            entityId,
            sinceMs,
            untilMs,
            topEntitiesLimit,
            seedEntityTypes: config.seedEntityTypes
          })
        )
      } catch (err) {
        return errResult(err instanceof Error ? err.message : String(err))
      }
    }
  }

  return [searchTool, summaryTool]
}
