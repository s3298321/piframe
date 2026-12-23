/**
 * Shared types, constants, and structural Pi SDK interfaces for `piframe-memory`.
 * Zero runtime npm dependencies so the extension loads cleanly in both `piframe` and `pi` CLI.
 */

export const EXTENSION_ID = 'piframe-memory'

export const MEMORY_CATEGORIES = ['user', 'projects', 'knowledge', 'events'] as const
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number]

export const MEMORY_STATUSES = ['active', 'archived', 'superseded'] as const
export type MemoryStatus = (typeof MEMORY_STATUSES)[number]

export type MemoryScope = 'user' | 'project'

export interface ResolvedMemoryLocation {
  scope: MemoryScope
  rootDir: string
  reason: 'tool-source-info' | 'module-path' | 'default'
}

export interface MemoryMetadata {
  title: string
  category: MemoryCategory
  summary: string
  tags: string[]
  status: MemoryStatus
  created: string
  updated: string
}

export interface MemoryIndexEntry {
  id: string
  slug: string
  filePath: string
  metadata: MemoryMetadata
  sizeBytes: number
  lineCount: number
}

export interface MemoryEntry extends MemoryIndexEntry {
  content: string
}

export interface MemorySearchMatch {
  entry: MemoryIndexEntry
  score: number
  matchedIn: Array<'title' | 'summary' | 'tags' | 'content'>
  excerpts: string[]
}

export interface MemoryCategoryStats {
  active: number
  total: number
}

export interface MemoryStats {
  total: number
  active: number
  archived: number
  superseded: number
  byCategory: Record<MemoryCategory, MemoryCategoryStats>
}

export const MEMORY_LIST_TOOL_NAME = 'memory_list'
export const MEMORY_READ_TOOL_NAME = 'memory_read'
export const MEMORY_SEARCH_TOOL_NAME = 'memory_search'
export const MEMORY_WRITE_TOOL_NAME = 'memory_write'
export const MEMORY_EDIT_TOOL_NAME = 'memory_edit'
export const MEMORY_DELETE_TOOL_NAME = 'memory_delete'

export const MEMORY_TOOL_NAMES = [
  MEMORY_LIST_TOOL_NAME,
  MEMORY_READ_TOOL_NAME,
  MEMORY_SEARCH_TOOL_NAME,
  MEMORY_WRITE_TOOL_NAME,
  MEMORY_EDIT_TOOL_NAME,
  MEMORY_DELETE_TOOL_NAME
] as const

export const MEMORY_PROMPT_SECTION_NAME = 'piframe_memory'

export const MAX_TITLE_LENGTH = 200
export const MAX_SUMMARY_LENGTH = 280
export const MAX_TAG_LENGTH = 48
export const MAX_TAGS_COUNT = 20
export const MAX_CONTENT_BYTES = 64 * 1024
export const MAX_INDEX_ENTRIES = 60
export const DEFAULT_SEARCH_LIMIT = 10
export const MAX_SEARCH_LIMIT = 50

// ---------------------------------------------------------------------------
// Minimal structural Pi SDK interfaces (zero runtime SDK import required)
// ---------------------------------------------------------------------------

export interface PiSourceInfo {
  path?: string
  source?: string
  scope?: 'user' | 'project' | 'temporary'
  origin?: 'package' | 'top-level'
  baseDir?: string
}

export interface PiToolInfo {
  name: string
  sourceInfo?: PiSourceInfo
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

export interface PiExtensionContext {
  cwd?: string
  hasUI?: boolean
  mode?: string
  ui?: {
    notify?: (message: string, type?: 'info' | 'warning' | 'error') => void
  }
}

export interface PiBeforeAgentStartEvent {
  type: 'before_agent_start'
  systemPrompt?: string
  systemPromptOptions?: {
    sections?: Record<string, string>
  }
}

export interface PiAutocompleteItem {
  value: string
  label: string
  description?: string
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
    ctx: PiExtensionContext
  ) => Promise<PiToolResult<TDetails>>
}

export interface PiExtensionAPI {
  registerTool?: (tool: PiToolDefinition<any, any>) => void
  registerCommand?: (
    name: string,
    options: {
      description?: string
      getArgumentCompletions?: (
        argumentPrefix: string
      ) => PiAutocompleteItem[] | null | Promise<PiAutocompleteItem[] | null>
      handler: (args: string, ctx: PiExtensionContext) => Promise<void> | void
    }
  ) => void
  on?: (
    event: string,
    handler: (event: any, ctx: PiExtensionContext) => Promise<any> | any
  ) => (() => void) | void
  getAllTools?: () => PiToolInfo[]
}
