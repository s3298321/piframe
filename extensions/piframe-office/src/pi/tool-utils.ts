/**
 * Shared Pi tool contracts, workspace path validation, per-file serialization lock,
 * and output truncation helpers for `piframe-office`.
 * Zero runtime npm dependencies.
 */

import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { getFileExtension } from '../main/project/files'
import { normalizeRelPath, resolveProjectPath, ProjectPathError } from '../main/project/paths'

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
    piframe?: {
      sessionId?: string
    }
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

export interface ResolvedToolFile {
  projectPath: string
  relPath: string
  absPath: string
  ext: string
}

export const DEFAULT_MAX_TOOL_OUTPUT_CHARS = 24_000

const activeFileLocks = new Map<string, Promise<unknown>>()

/**
 * Serialize async operations targeting the same canonical file path so concurrent
 * edits never race or overwrite each other.
 */
export async function withFileLock<T>(absPath: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(absPath)
  const prev = activeFileLocks.get(key) ?? Promise.resolve()
  let release!: () => void
  const next = new Promise<void>((resolve) => {
    release = resolve
  })
  const chained = prev.then(() => next)
  activeFileLocks.set(key, chained)

  await prev
  try {
    return await fn()
  } finally {
    release()
    if (activeFileLocks.get(key) === chained) {
      activeFileLocks.delete(key)
    }
  }
}

/**
 * Resolve a tool's `path` argument safely inside `ctx.cwd` (the project / workspace root).
 * Accepts relative paths and absolute paths that reside inside `cwd`; rejects escapes
 * and unsupported file extensions.
 */
export function resolveToolFilePath(
  ctx: PiToolExecutionContext,
  rawPath: unknown,
  allowedExtensions: readonly string[],
  options: { mustExist?: boolean } = {}
): ResolvedToolFile {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
    throw new ProjectPathError('EINVAL', '"path" must be a non-empty file path string.')
  }

  const rawCwd =
    typeof ctx?.cwd === 'string' && ctx.cwd.trim().length > 0 ? ctx.cwd.trim() : process.cwd()
  const projectPath = existsSync(rawCwd) ? realpathSync(rawCwd) : path.resolve(rawCwd)

  let candidateRel = rawPath.trim()
  if (path.isAbsolute(candidateRel)) {
    const resolvedInput = existsSync(candidateRel)
      ? realpathSync(candidateRel)
      : path.resolve(candidateRel)
    const relative = path.relative(projectPath, resolvedInput)
    if (
      relative === '' ||
      relative.startsWith('..') ||
      path.isAbsolute(relative)
    ) {
      throw new ProjectPathError(
        'EACCES',
        `Path "${rawPath}" is outside the workspace root "${projectPath}".`
      )
    }
    candidateRel = relative.split(path.sep).join('/')
  } else {
    candidateRel = candidateRel.replace(/\\/g, '/').replace(/^\.\//, '')
  }

  const relPath = normalizeRelPath(candidateRel)
  const absPath = resolveProjectPath(projectPath, relPath, { mustExist: options.mustExist })
  const ext = getFileExtension(path.posix.basename(relPath))

  if (!allowedExtensions.includes(ext)) {
    throw new ProjectPathError(
      'EINVAL',
      `Unsupported file extension ".${ext || '(none)'}" for "${relPath}". Expected one of: ${allowedExtensions.map((e) => `.${e}`).join(', ')}.`
    )
  }

  return { projectPath, relPath, absPath, ext }
}

/** Truncate large tool output cleanly with a continuation notice. */
export function truncateToolText(
  text: string,
  maxChars = DEFAULT_MAX_TOOL_OUTPUT_CHARS,
  hint = 'Use range, offset/limit, or search parameters to narrow the output.'
): { text: string; truncated: boolean } {
  if (text.length <= maxChars) {
    return { text, truncated: false }
  }
  const slice = text.slice(0, Math.max(200, maxChars - 180)).trimEnd()
  return {
    text: `${slice}\n\n... [output truncated at ${maxChars} chars — ${hint}]`,
    truncated: true
  }
}

export function okResult<TDetails>(text: string, details: TDetails): PiToolResult<TDetails> {
  return {
    content: [{ type: 'text', text }],
    details
  }
}

export function errorResult(message: string, details: Record<string, unknown> = {}): PiToolResult<Record<string, unknown>> {
  return {
    content: [{ type: 'text', text: `Error: ${message}` }],
    details: { error: message, ...details },
    isError: true
  }
}

export function formatErrorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
