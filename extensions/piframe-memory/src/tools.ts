/**
 * Pi tool definitions and `/memory` slash command for `piframe-memory`.
 */

import { type ResolveMemoryLocationOptions, resolveMemoryLocation } from './scope'
import {
  deleteMemory,
  editMemory,
  getMemoryStats,
  listMemories,
  readMemory,
  searchMemories,
  validateCategory,
  writeMemory
} from './store'
import {
  DEFAULT_SEARCH_LIMIT,
  MAX_SEARCH_LIMIT,
  MEMORY_CATEGORIES,
  MEMORY_DELETE_TOOL_NAME,
  MEMORY_EDIT_TOOL_NAME,
  MEMORY_LIST_TOOL_NAME,
  MEMORY_READ_TOOL_NAME,
  MEMORY_SEARCH_TOOL_NAME,
  MEMORY_STATUSES,
  MEMORY_WRITE_TOOL_NAME,
  type MemoryCategory,
  type MemoryEntry,
  type MemoryIndexEntry,
  type MemoryScope,
  type MemorySearchMatch,
  type MemoryStatus,
  type PiAutocompleteItem,
  type PiExtensionAPI,
  type PiExtensionContext,
  type PiToolDefinition,
  type PiToolResult,
  type ResolvedMemoryLocation
} from './types'

export interface MemoryToolRuntimeOptions extends ResolveMemoryLocationOptions {
  now?: () => Date
}

export type LocationResolver = (ctx?: PiExtensionContext) => ResolvedMemoryLocation

export function createLocationResolver(
  pi?: PiExtensionAPI,
  options?: ResolveMemoryLocationOptions
): LocationResolver {
  return (ctx?: PiExtensionContext) => resolveMemoryLocation(pi, ctx, options)
}

function errorResult<TDetails>(message: string, details: TDetails): PiToolResult<TDetails> {
  return {
    content: [{ type: 'text', text: message }],
    details,
    isError: true
  }
}

function formatScopeLabel(scope: MemoryScope): string {
  return scope === 'project' ? 'project/vault' : 'global'
}

function formatShortDate(iso: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(iso)
  return match?.[1] ?? iso
}

function formatEntrySummaryLine(entry: MemoryIndexEntry): string {
  const datePart = formatShortDate(entry.metadata.updated)
  const statusPart =
    entry.metadata.status !== 'active' ? ` [${entry.metadata.status}]` : ''
  const tagsPart =
    entry.metadata.tags.length > 0 ? ` [${entry.metadata.tags.join(', ')}]` : ''
  return `- ${entry.id} — ${entry.metadata.title}${statusPart} (updated ${datePart})${tagsPart}: ${entry.metadata.summary}`
}

// ---------------------------------------------------------------------------
// JSON Schemas (Draft 2020-12 / Draft 7 compatible, zero runtime deps)
// ---------------------------------------------------------------------------

export const MEMORY_LIST_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  properties: {
    category: {
      type: 'string',
      enum: [...MEMORY_CATEGORIES],
      description: 'Optional category filter: user, projects, knowledge, or events.'
    },
    tag: {
      type: 'string',
      description: 'Optional case-insensitive tag filter.'
    },
    includeArchived: {
      type: 'boolean',
      description: 'Include archived and superseded entries (default: false).'
    }
  },
  additionalProperties: false
}

export const MEMORY_READ_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  required: ['id'],
  properties: {
    id: {
      type: 'string',
      description:
        'Memory entry ID in "<category>/<slug>" format (e.g. "user/profile" or "projects/piframe").'
    }
  },
  additionalProperties: false
}

export const MEMORY_SEARCH_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  required: ['query'],
  properties: {
    query: {
      type: 'string',
      description: 'Case-insensitive search query matched across titles, tags, summaries, and content.'
    },
    category: {
      type: 'string',
      enum: [...MEMORY_CATEGORIES],
      description: 'Optional category filter: user, projects, knowledge, or events.'
    },
    tag: {
      type: 'string',
      description: 'Optional case-insensitive tag filter.'
    },
    includeArchived: {
      type: 'boolean',
      description: 'Include archived and superseded entries in search results (default: false).'
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: MAX_SEARCH_LIMIT,
      description: `Maximum number of matches to return (default: ${DEFAULT_SEARCH_LIMIT}, max: ${MAX_SEARCH_LIMIT}).`
    }
  },
  additionalProperties: false
}

export const MEMORY_WRITE_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  required: ['category', 'slug', 'content'],
  properties: {
    category: {
      type: 'string',
      enum: [...MEMORY_CATEGORIES],
      description: 'Memory category: user, projects, knowledge, or events.'
    },
    slug: {
      type: 'string',
      description:
        'Lowercase kebab-case filename stem without extension (e.g. "profile", "piframe-architecture", "2026-12-release").'
    },
    title: {
      type: 'string',
      description: 'Concise human-readable title (required when creating a new entry; optional when updating).'
    },
    summary: {
      type: 'string',
      description:
        'Concise one-line summary shown in the system prompt index (required when creating a new entry; optional when updating).'
    },
    content: {
      type: 'string',
      description: 'Markdown body content to write or append.'
    },
    tags: {
      type: 'array',
      items: { type: 'string' },
      description: 'Optional list of short lowercase tags.'
    },
    status: {
      type: 'string',
      enum: [...MEMORY_STATUSES],
      description: 'Entry lifecycle status: active (default), archived, or superseded.'
    },
    mode: {
      type: 'string',
      enum: ['replace', 'append'],
      description:
        'Write mode: "replace" overwrites the body (default); "append" adds content to the end of an existing entry.'
    }
  },
  additionalProperties: false
}

export const MEMORY_EDIT_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  required: ['id'],
  properties: {
    id: {
      type: 'string',
      description: 'Existing memory entry ID in "<category>/<slug>" format.'
    },
    oldText: {
      type: 'string',
      description: 'Exact unique substring in the entry body to replace (requires `newText`).'
    },
    newText: {
      type: 'string',
      description: 'Replacement text for `oldText` (may be empty string to delete the matched text).'
    },
    title: {
      type: 'string',
      description: 'Optional updated title.'
    },
    summary: {
      type: 'string',
      description: 'Optional updated one-line summary.'
    },
    tags: {
      type: 'array',
      items: { type: 'string' },
      description: 'Optional replacement list of tags.'
    },
    status: {
      type: 'string',
      enum: [...MEMORY_STATUSES],
      description: 'Optional updated status: active, archived, or superseded.'
    }
  },
  additionalProperties: false
}

export const MEMORY_DELETE_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  required: ['id'],
  properties: {
    id: {
      type: 'string',
      description: 'Memory entry ID in "<category>/<slug>" format to permanently delete.'
    }
  },
  additionalProperties: false
}

// ---------------------------------------------------------------------------
// Tool Params & Details Types
// ---------------------------------------------------------------------------

export interface MemoryListParams {
  category?: MemoryCategory
  tag?: string
  includeArchived?: boolean
}

export interface MemoryListToolDetails {
  scope: MemoryScope
  rootDir: string
  count: number
  entries: MemoryIndexEntry[]
}

export interface MemoryReadParams {
  id: string
}

export interface MemoryReadToolDetails {
  scope: MemoryScope
  rootDir: string
  id: string
  found: boolean
  entry?: MemoryEntry
}

export interface MemorySearchParams {
  query: string
  category?: MemoryCategory
  tag?: string
  includeArchived?: boolean
  limit?: number
}

export interface MemorySearchToolDetails {
  scope: MemoryScope
  rootDir: string
  query: string
  count: number
  matches: MemorySearchMatch[]
}

export interface MemoryWriteParams {
  category: MemoryCategory
  slug: string
  content: string
  title?: string
  summary?: string
  tags?: string[]
  status?: MemoryStatus
  mode?: 'replace' | 'append'
}

export interface MemoryWriteToolDetails {
  scope: MemoryScope
  rootDir: string
  action?: 'created' | 'updated' | 'appended'
  entry?: MemoryEntry
}

export interface MemoryEditParams {
  id: string
  oldText?: string
  newText?: string
  title?: string
  summary?: string
  tags?: string[]
  status?: MemoryStatus
}

export interface MemoryEditToolDetails {
  scope: MemoryScope
  rootDir: string
  id: string
  entry?: MemoryEntry
}

export interface MemoryDeleteParams {
  id: string
}

export interface MemoryDeleteToolDetails {
  scope: MemoryScope
  rootDir: string
  id: string
  deleted: boolean
}

// ---------------------------------------------------------------------------
// Tool Factories
// ---------------------------------------------------------------------------

export function createMemoryListTool(
  resolveLocation: LocationResolver
): PiToolDefinition<MemoryListParams, MemoryListToolDetails> {
  return {
    name: MEMORY_LIST_TOOL_NAME,
    label: 'List Memory',
    description:
      'List stored plaintext memory entries in the active scope, with optional category, tag, and archived filters.',
    promptSnippet: 'List persistent memory entries by category, tag, or status',
    parameters: MEMORY_LIST_PARAMETERS,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    executionMode: 'parallel',
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const location = resolveLocation(ctx)
      try {
        const entries = listMemories(location.rootDir, {
          category: params?.category,
          tag: params?.tag,
          includeArchived: params?.includeArchived
        })

        const scopeLabel = formatScopeLabel(location.scope)
        if (entries.length === 0) {
          return {
            content: [
              {
                type: 'text',
                text: `No matching memory entries found (scope: ${scopeLabel}).`
              }
            ],
            details: {
              scope: location.scope,
              rootDir: location.rootDir,
              count: 0,
              entries: []
            }
          }
        }

        const lines = [
          `Memory entries (scope: ${scopeLabel}, ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}):`,
          ...entries.map(formatEntrySummaryLine)
        ]

        return {
          content: [{ type: 'text', text: lines.join('\n') }],
          details: {
            scope: location.scope,
            rootDir: location.rootDir,
            count: entries.length,
            entries
          }
        }
      } catch (err) {
        return errorResult(`memory_list error: ${(err as Error).message}`, {
          scope: location.scope,
          rootDir: location.rootDir,
          count: 0,
          entries: []
        })
      }
    }
  }
}

export function createMemoryReadTool(
  resolveLocation: LocationResolver
): PiToolDefinition<MemoryReadParams, MemoryReadToolDetails> {
  return {
    name: MEMORY_READ_TOOL_NAME,
    label: 'Read Memory',
    description:
      'Read the full metadata and Markdown content of a memory entry by its "<category>/<slug>" ID.',
    promptSnippet: 'Read a specific memory entry by "<category>/<slug>" ID',
    parameters: MEMORY_READ_PARAMETERS,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    executionMode: 'parallel',
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const location = resolveLocation(ctx)
      const rawId = typeof params?.id === 'string' ? params.id : ''
      try {
        const entry = readMemory(location.rootDir, rawId)
        if (!entry) {
          return errorResult(
            `Memory entry '${rawId}' not found (scope: ${formatScopeLabel(location.scope)}). Use memory_list or memory_search to inspect available entries.`,
            {
              scope: location.scope,
              rootDir: location.rootDir,
              id: rawId,
              found: false
            }
          )
        }

        const metaLines = [
          `ID: ${entry.id}`,
          `Scope: ${formatScopeLabel(location.scope)}`,
          `Title: ${entry.metadata.title}`,
          `Summary: ${entry.metadata.summary}`,
          `Status: ${entry.metadata.status}`,
          `Tags: ${entry.metadata.tags.length > 0 ? entry.metadata.tags.join(', ') : '(none)'}`,
          `Created: ${entry.metadata.created}`,
          `Updated: ${entry.metadata.updated}`
        ]
        const text = `${metaLines.join('\n')}\n\n${entry.content}`

        return {
          content: [{ type: 'text', text }],
          details: {
            scope: location.scope,
            rootDir: location.rootDir,
            id: entry.id,
            found: true,
            entry
          }
        }
      } catch (err) {
        return errorResult(`memory_read error: ${(err as Error).message}`, {
          scope: location.scope,
          rootDir: location.rootDir,
          id: rawId,
          found: false
        })
      }
    }
  }
}

export function createMemorySearchTool(
  resolveLocation: LocationResolver
): PiToolDefinition<MemorySearchParams, MemorySearchToolDetails> {
  return {
    name: MEMORY_SEARCH_TOOL_NAME,
    label: 'Search Memory',
    description:
      'Search persistent memory entries across titles, tags, summaries, and Markdown body text. Returns ranked matches with matching excerpts.',
    promptSnippet: 'Search persistent memory entries by keywords across titles, tags, summaries, and body text',
    parameters: MEMORY_SEARCH_PARAMETERS,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    executionMode: 'parallel',
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const location = resolveLocation(ctx)
      const query = typeof params?.query === 'string' ? params.query : ''
      try {
        const matches = searchMemories(location.rootDir, {
          query,
          category: params?.category,
          tag: params?.tag,
          includeArchived: params?.includeArchived,
          limit: params?.limit
        })

        const scopeLabel = formatScopeLabel(location.scope)
        if (matches.length === 0) {
          return {
            content: [
              {
                type: 'text',
                text: `No memory entries matched "${query}" (scope: ${scopeLabel}).`
              }
            ],
            details: {
              scope: location.scope,
              rootDir: location.rootDir,
              query,
              count: 0,
              matches: []
            }
          }
        }

        const lines: string[] = [
          `Memory search results for "${query}" (scope: ${scopeLabel}, ${matches.length} ${matches.length === 1 ? 'match' : 'matches'}):`
        ]
        for (const match of matches) {
          lines.push(formatEntrySummaryLine(match.entry))
          if (match.excerpts.length > 0) {
            for (const excerpt of match.excerpts) {
              lines.push(`    > ${excerpt}`)
            }
          }
        }

        return {
          content: [{ type: 'text', text: lines.join('\n') }],
          details: {
            scope: location.scope,
            rootDir: location.rootDir,
            query,
            count: matches.length,
            matches
          }
        }
      } catch (err) {
        return errorResult(`memory_search error: ${(err as Error).message}`, {
          scope: location.scope,
          rootDir: location.rootDir,
          query,
          count: 0,
          matches: []
        })
      }
    }
  }
}

export function createMemoryWriteTool(
  resolveLocation: LocationResolver,
  options?: MemoryToolRuntimeOptions
): PiToolDefinition<MemoryWriteParams, MemoryWriteToolDetails> {
  return {
    name: MEMORY_WRITE_TOOL_NAME,
    label: 'Write Memory',
    description:
      'Create, replace, or append to a structured plaintext memory entry under user, projects, knowledge, or events.',
    promptSnippet: 'Create, replace, or append to a structured memory entry',
    parameters: MEMORY_WRITE_PARAMETERS,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    },
    executionMode: 'sequential',
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const location = resolveLocation(ctx)
      try {
        const result = writeMemory(location.rootDir, {
          category: params?.category,
          slug: params?.slug,
          content: params?.content,
          title: params?.title,
          summary: params?.summary,
          tags: params?.tags,
          status: params?.status,
          mode: params?.mode,
          now: options?.now
        })

        const verb =
          result.action === 'created'
            ? 'Created'
            : result.action === 'appended'
              ? 'Appended to'
              : 'Updated'

        return {
          content: [
            {
              type: 'text',
              text: `${verb} memory entry ${result.entry.id} (${result.entry.metadata.title}) in ${formatScopeLabel(location.scope)} scope.`
            }
          ],
          details: {
            scope: location.scope,
            rootDir: location.rootDir,
            action: result.action,
            entry: result.entry
          }
        }
      } catch (err) {
        return errorResult(`memory_write error: ${(err as Error).message}`, {
          scope: location.scope,
          rootDir: location.rootDir
        })
      }
    }
  }
}

export function createMemoryEditTool(
  resolveLocation: LocationResolver,
  options?: MemoryToolRuntimeOptions
): PiToolDefinition<MemoryEditParams, MemoryEditToolDetails> {
  return {
    name: MEMORY_EDIT_TOOL_NAME,
    label: 'Edit Memory',
    description:
      'Make a targeted find-and-replace edit in an existing memory entry body and/or update its title, summary, tags, or status.',
    promptSnippet: 'Edit an existing memory entry in place or update its metadata/status',
    parameters: MEMORY_EDIT_PARAMETERS,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    },
    executionMode: 'sequential',
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const location = resolveLocation(ctx)
      const rawId = typeof params?.id === 'string' ? params.id : ''
      try {
        const entry = editMemory(location.rootDir, {
          id: rawId,
          oldText: params?.oldText,
          newText: params?.newText,
          title: params?.title,
          summary: params?.summary,
          tags: params?.tags,
          status: params?.status,
          now: options?.now
        })

        return {
          content: [
            {
              type: 'text',
              text: `Updated memory entry ${entry.id} (${entry.metadata.title}, status: ${entry.metadata.status}) in ${formatScopeLabel(location.scope)} scope.`
            }
          ],
          details: {
            scope: location.scope,
            rootDir: location.rootDir,
            id: entry.id,
            entry
          }
        }
      } catch (err) {
        return errorResult(`memory_edit error: ${(err as Error).message}`, {
          scope: location.scope,
          rootDir: location.rootDir,
          id: rawId
        })
      }
    }
  }
}

export function createMemoryDeleteTool(
  resolveLocation: LocationResolver
): PiToolDefinition<MemoryDeleteParams, MemoryDeleteToolDetails> {
  return {
    name: MEMORY_DELETE_TOOL_NAME,
    label: 'Delete Memory',
    description: 'Permanently delete a memory entry by its "<category>/<slug>" ID.',
    promptSnippet: 'Delete an obsolete memory entry by ID',
    parameters: MEMORY_DELETE_PARAMETERS,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false
    },
    executionMode: 'sequential',
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const location = resolveLocation(ctx)
      const rawId = typeof params?.id === 'string' ? params.id : ''
      try {
        const res = deleteMemory(location.rootDir, rawId)
        if (!res.deleted) {
          return errorResult(
            `Memory entry '${res.id}' was not found (scope: ${formatScopeLabel(location.scope)}).`,
            {
              scope: location.scope,
              rootDir: location.rootDir,
              id: res.id,
              deleted: false
            }
          )
        }

        return {
          content: [
            {
              type: 'text',
              text: `Deleted memory entry ${res.id} from ${formatScopeLabel(location.scope)} scope.`
            }
          ],
          details: {
            scope: location.scope,
            rootDir: location.rootDir,
            id: res.id,
            deleted: true
          }
        }
      } catch (err) {
        return errorResult(`memory_delete error: ${(err as Error).message}`, {
          scope: location.scope,
          rootDir: location.rootDir,
          id: rawId,
          deleted: false
        })
      }
    }
  }
}

// ---------------------------------------------------------------------------
// `/memory` Slash Command
// ---------------------------------------------------------------------------

const SUBCOMMANDS: readonly PiAutocompleteItem[] = [
  { value: 'status', label: 'status', description: 'Show active scope, path, and entry counts' },
  { value: 'list', label: 'list', description: 'List stored memory entries (optional category)' },
  { value: 'path', label: 'path', description: 'Show resolved memory storage directory' }
]

export function getMemoryCommandCompletions(argumentPrefix: string): PiAutocompleteItem[] | null {
  const trimmedStart = argumentPrefix.trimStart()
  if (trimmedStart.startsWith('list ')) {
    const catPrefix = trimmedStart.slice(5).trim().toLowerCase()
    const matches = MEMORY_CATEGORIES.filter((cat) => cat.startsWith(catPrefix)).map((cat) => ({
      value: `list ${cat}`,
      label: `list ${cat}`,
      description: `List entries in ${cat}`
    }))
    return matches.length > 0 ? matches : null
  }

  const lower = trimmedStart.toLowerCase()
  const matches = SUBCOMMANDS.filter((item) => item.value.startsWith(lower))
  return matches.length > 0 ? matches : null
}

export function createMemoryCommandHandler(
  resolveLocation: LocationResolver
): (args: string, ctx: PiExtensionContext) => void {
  return (rawArgs, ctx) => {
    const location = resolveLocation(ctx)
    const scopeLabel = formatScopeLabel(location.scope)
    const tokens = rawArgs.trim().split(/\s+/).filter(Boolean)
    const sub = (tokens[0] ?? 'status').toLowerCase()

    if (sub === 'path') {
      ctx.ui?.notify?.(`piframe-memory (${scopeLabel}): ${location.rootDir}`, 'info')
      return
    }

    if (sub === 'status') {
      const stats = getMemoryStats(location.rootDir)
      const catSummary = MEMORY_CATEGORIES.map(
        (cat) => `${cat}=${stats.byCategory[cat].active}`
      ).join(', ')
      const inactive = stats.archived + stats.superseded
      const inactiveSuffix = inactive > 0 ? ` · archived/superseded=${inactive}` : ''
      ctx.ui?.notify?.(
        `piframe-memory (${scopeLabel}): ${stats.active} active (${catSummary})${inactiveSuffix} · path: ${location.rootDir}`,
        'info'
      )
      return
    }

    if (sub === 'list') {
      let category: MemoryCategory | undefined
      if (tokens[1]) {
        try {
          category = validateCategory(tokens[1])
        } catch (err) {
          ctx.ui?.notify?.(`piframe-memory: ${(err as Error).message}`, 'warning')
          return
        }
      }

      const entries = listMemories(location.rootDir, { category, includeArchived: true })
      if (entries.length === 0) {
        const filterLabel = category ? ` in '${category}'` : ''
        ctx.ui?.notify?.(
          `piframe-memory (${scopeLabel}): no entries stored${filterLabel}.`,
          'info'
        )
        return
      }

      const preview = entries
        .slice(0, 12)
        .map((e) => {
          const badge = e.metadata.status !== 'active' ? ` [${e.metadata.status}]` : ''
          return `${e.id}${badge} (${e.metadata.title})`
        })
        .join(', ')
      const more = entries.length > 12 ? ` … +${entries.length - 12} more` : ''
      ctx.ui?.notify?.(
        `piframe-memory (${scopeLabel}, ${entries.length}): ${preview}${more}`,
        'info'
      )
      return
    }

    ctx.ui?.notify?.(
      'piframe-memory usage: /memory [status | list [user|projects|knowledge|events] | path]',
      'warning'
    )
  }
}
