export const DEFAULT_ACTIVITY_LOG_FILENAME = 'activity.jsonl'

export type ActivityLogActor = 'user' | 'agent'

export interface ActivityLogFieldChange {
  field: string
  from: unknown
  to: unknown
}

export interface ActivityLogEntry<
  TAction extends string = string,
  TEntityType extends string = string
> {
  id: string
  timestamp: string
  actor: ActivityLogActor
  action: TAction
  entityType: TEntityType
  entityId: string
  entityTitle: string
  summary: string
  changes?: ActivityLogFieldChange[]
  details?: Record<string, unknown>
}

export interface ActivityLogEntryInput<
  TAction extends string = string,
  TEntityType extends string = string
> {
  timestamp?: string
  actor: ActivityLogActor
  action: TAction
  entityType: TEntityType
  entityId: string
  entityTitle: string
  summary: string
  changes?: ActivityLogFieldChange[]
  details?: Record<string, unknown>
}

export interface ActivityLogFilter<
  TAction extends string = string,
  TEntityType extends string = string
> {
  actor?: ActivityLogActor
  actions?: ReadonlySet<TAction>
  entityType?: TEntityType
  entityId?: string
  query?: string
  sinceMs?: number
  untilMs?: number
}

export interface ActivityLogSearchOptions<
  TAction extends string = string,
  TEntityType extends string = string
> extends ActivityLogFilter<TAction, TEntityType> {
  order?: 'desc' | 'asc'
  limit?: number
  offset?: number
  compact?: boolean
}

export interface ActivityLogCompactEntry<
  TAction extends string = string,
  TEntityType extends string = string
> {
  id: string
  timestamp: string
  actor: ActivityLogActor
  action: TAction
  entityType: TEntityType
  entityId: string
  entityTitle: string
  summary: string
}

export interface ActivityLogSearchResult<
  TAction extends string = string,
  TEntityType extends string = string
> {
  totalMatched: number
  returned: number
  offset: number
  limit: number
  hasMore: boolean
  entries: Array<ActivityLogEntry<TAction, TEntityType> | ActivityLogCompactEntry<TAction, TEntityType>>
}

export interface ActivityLogDayBucket {
  date: string
  count: number
  user: number
  agent: number
}

export interface ActivityLogTopEntity<TEntityType extends string = string> {
  entityType: TEntityType
  entityId: string
  entityTitle: string
  count: number
  lastTimestamp: string
}

export interface ActivityLogSummaryOptions<
  TAction extends string = string,
  TEntityType extends string = string
> extends ActivityLogFilter<TAction, TEntityType> {
  topEntitiesLimit?: number
  seedEntityTypes?: readonly TEntityType[]
}

export interface ActivityLogSummaryResult<TEntityType extends string = string> {
  totalEntries: number
  firstTimestamp: string | null
  lastTimestamp: string | null
  byActor: Record<ActivityLogActor, number>
  byAction: Record<string, number>
  byEntityType: Record<string, number>
  byDay: ActivityLogDayBucket[]
  topEntities: Array<ActivityLogTopEntity<TEntityType>>
}

export interface PiActivityToolTextContent {
  type: 'text'
  text: string
}

export interface PiActivityToolResult<TDetails = unknown> {
  content: PiActivityToolTextContent[]
  details: TDetails
  isError?: boolean
}

export interface PiActivityToolContext {
  cwd?: string
}

export interface PiActivityToolDefinition<TParams = unknown, TDetails = unknown> {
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
    onUpdate: ((partialResult: PiActivityToolResult<TDetails>) => void) | undefined,
    ctx: PiActivityToolContext
  ) => Promise<PiActivityToolResult<TDetails>>
}
