import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync
} from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_ACTIVITY_LOG_FILENAME,
  type ActivityLogEntry,
  type ActivityLogEntryInput,
  type ActivityLogSearchOptions,
  type ActivityLogSearchResult,
  type ActivityLogSummaryOptions,
  type ActivityLogSummaryResult
} from './types.js'
import { searchActivityLog, summarizeActivityLog } from './query.js'

const DEFAULT_SUMMARY_SNIPPET_MAX = 80

function getNodeErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

function isPathInsideRoot(realRoot: string, candidate: string): boolean {
  const relative = path.relative(realRoot, candidate)
  if (relative === '') return true
  return !relative.startsWith('..') && !path.isAbsolute(relative)
}

function normalizeRelSegments(relRoot: string): string[] {
  const segments = relRoot
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
  if (segments.length === 0) {
    throw new Error('Activity log relRoot must not be empty.')
  }
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || seg.includes('\0')) {
      throw new Error(`Invalid activity log relRoot segment: ${seg}`)
    }
  }
  return segments
}

function assertSafeFilename(filename: string): string {
  const trimmed = filename.trim()
  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0')
  ) {
    throw new Error(`Invalid activity log filename: ${filename}`)
  }
  return trimmed
}

/**
 * Resolves `<vault>/<relRoot>/<filename>` while strictly rejecting symlinks
 * and any path escaping the canonical vault or extension data root.
 */
export function resolveContainedLogPath(
  vaultPath: string,
  relRoot: string,
  filename: string = DEFAULT_ACTIVITY_LOG_FILENAME
): string {
  const segments = normalizeRelSegments(relRoot)
  const safeFilename = assertSafeFilename(filename)
  const realVaultRoot = realpathSync(vaultPath)
  const expectedRoot = path.resolve(realVaultRoot, ...segments)

  let prefixPath = realVaultRoot
  for (const seg of segments) {
    prefixPath = path.join(prefixPath, seg)
    let st
    try {
      st = lstatSync(prefixPath)
    } catch (err) {
      if (getNodeErrorCode(err) === 'ENOENT') break
      throw err
    }
    if (st.isSymbolicLink()) {
      throw new Error(`Activity log storage path must not be a symlink: ${prefixPath}`)
    }
    const realPrefix = realpathSync(prefixPath)
    if (realPrefix !== prefixPath) {
      throw new Error(`Activity log storage path escapes canonical root: ${prefixPath}`)
    }
  }

  const candidate = path.join(expectedRoot, safeFilename)
  if (!isPathInsideRoot(expectedRoot, candidate)) {
    throw new Error('Activity log path escapes storage root.')
  }

  try {
    const st = lstatSync(candidate)
    if (st.isSymbolicLink()) {
      throw new Error('Activity log file must not be a symlink.')
    }
    const realCandidate = realpathSync(candidate)
    if (realCandidate !== candidate) {
      throw new Error('Activity log path escapes canonical storage root.')
    }
  } catch (err) {
    if (getNodeErrorCode(err) !== 'ENOENT') throw err
  }

  return candidate
}

export function appendActivityLog<
  TAction extends string = string,
  TEntityType extends string = string
>(
  vaultPath: string,
  relRoot: string,
  entries: readonly ActivityLogEntry<TAction, TEntityType>[],
  filename: string = DEFAULT_ACTIVITY_LOG_FILENAME
): void {
  if (entries.length === 0) return
  const logPath = resolveContainedLogPath(vaultPath, relRoot, filename)
  mkdirSync(path.dirname(logPath), { recursive: true })
  const payload = `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`
  appendFileSync(logPath, payload, 'utf8')
}

export function readActivityLog<
  TAction extends string = string,
  TEntityType extends string = string
>(
  vaultPath: string,
  relRoot: string,
  filename: string = DEFAULT_ACTIVITY_LOG_FILENAME
): Array<ActivityLogEntry<TAction, TEntityType>> {
  const logPath = resolveContainedLogPath(vaultPath, relRoot, filename)
  if (!existsSync(logPath)) return []
  const raw = readFileSync(logPath, 'utf8')
  const entries: Array<ActivityLogEntry<TAction, TEntityType>> = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        typeof (parsed as { id?: unknown }).id === 'string' &&
        typeof (parsed as { timestamp?: unknown }).timestamp === 'string' &&
        typeof (parsed as { actor?: unknown }).actor === 'string' &&
        typeof (parsed as { action?: unknown }).action === 'string' &&
        typeof (parsed as { entityType?: unknown }).entityType === 'string' &&
        typeof (parsed as { entityId?: unknown }).entityId === 'string'
      ) {
        entries.push(parsed as ActivityLogEntry<TAction, TEntityType>)
      }
    } catch {
      // Ignore malformed or partial lines so log inspection remains resilient.
    }
  }
  return entries
}

export function snippetForSummary(text: string, maxLen: number = DEFAULT_SUMMARY_SNIPPET_MAX): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= maxLen) return oneLine
  return `${oneLine.slice(0, Math.max(1, maxLen - 1))}…`
}

export function makeActivityLogEntry<
  TAction extends string = string,
  TEntityType extends string = string
>(
  input: ActivityLogEntryInput<TAction, TEntityType>
): ActivityLogEntry<TAction, TEntityType> {
  return {
    id: randomUUID(),
    timestamp: input.timestamp ?? new Date().toISOString(),
    actor: input.actor,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    entityTitle: input.entityTitle,
    summary: input.summary,
    ...(input.changes && input.changes.length > 0 ? { changes: input.changes } : {}),
    ...(input.details && Object.keys(input.details).length > 0 ? { details: input.details } : {})
  }
}

export interface ActivityLoggerConfig<TEntityType extends string = string> {
  relRoot: string
  filename?: string
  seedEntityTypes?: readonly TEntityType[]
}

export interface ActivityLogger<
  TAction extends string = string,
  TEntityType extends string = string
> {
  readonly relRoot: string
  readonly filename: string
  resolvePath(vaultPath: string): string
  append(vaultPath: string, entries: readonly ActivityLogEntry<TAction, TEntityType>[]): void
  log(
    vaultPath: string,
    input: ActivityLogEntryInput<TAction, TEntityType>
  ): ActivityLogEntry<TAction, TEntityType>
  read(vaultPath: string): Array<ActivityLogEntry<TAction, TEntityType>>
  search(
    vaultPath: string,
    options?: ActivityLogSearchOptions<TAction, TEntityType>
  ): ActivityLogSearchResult<TAction, TEntityType>
  summarize(
    vaultPath: string,
    options?: ActivityLogSummaryOptions<TAction, TEntityType>
  ): ActivityLogSummaryResult<TEntityType>
}

export function createActivityLogger<
  TAction extends string = string,
  TEntityType extends string = string
>(config: ActivityLoggerConfig<TEntityType>): ActivityLogger<TAction, TEntityType> {
  const filename = config.filename ?? DEFAULT_ACTIVITY_LOG_FILENAME
  const relRoot = config.relRoot
  const seedEntityTypes = config.seedEntityTypes

  return {
    relRoot,
    filename,
    resolvePath: (vaultPath) => resolveContainedLogPath(vaultPath, relRoot, filename),
    append: (vaultPath, entries) => appendActivityLog(vaultPath, relRoot, entries, filename),
    log: (vaultPath, input) => {
      const entry = makeActivityLogEntry(input)
      appendActivityLog(vaultPath, relRoot, [entry], filename)
      return entry
    },
    read: (vaultPath) => readActivityLog<TAction, TEntityType>(vaultPath, relRoot, filename),
    search: (vaultPath, options = {}) =>
      searchActivityLog(readActivityLog<TAction, TEntityType>(vaultPath, relRoot, filename), options),
    summarize: (vaultPath, options = {}) =>
      summarizeActivityLog(readActivityLog<TAction, TEntityType>(vaultPath, relRoot, filename), {
        seedEntityTypes,
        ...options
      })
  }
}
