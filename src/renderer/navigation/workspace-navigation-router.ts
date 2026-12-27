/**
 * Transactional renderer-side navigation router for extension workspaces.
 *
 * Coordinates Main-initiated `workspaceAction` commands with mounted or lazily
 * mounted extension workspaces:
 * - Already-mounted (active or parked): invokes the workspace handler first and
 *   only switches the active workspace if the handler accepts (`ok: true`).
 * - Cold-start (not yet mounted): switches immediately to mount the workspace,
 *   buffers the command until `registerHandler` drains it, supersedes any older
 *   buffered request for the same workspace, and rolls back to the previous
 *   workspace if the handler rejects or module loading fails (unless the user
 *   manually switched elsewhere in the meantime).
 */

import type { HostNavigationCommand, PiframeNavigationResult } from '@shared/types'

export interface WorkspaceNavigationCommand<
  TAction extends string = string,
  TPayload = unknown
> {
  action: TAction
  payload?: TPayload
}

export type WorkspaceNavigationHandler<TState = unknown> = (
  command: WorkspaceNavigationCommand
) => PiframeNavigationResult<TState> | void | Promise<PiframeNavigationResult<TState> | void>

export interface ExtensionNavigationApi {
  onNavigate: (handler: WorkspaceNavigationHandler) => () => void
}

export interface WorkspaceNavigationRouterDeps {
  getCurrentWorkspaceId: () => string
  switchWorkspace: (workspaceId: string) => void
  resolveCommand: (requestId: string, result: PiframeNavigationResult) => void
}

type WorkspaceActionCommand = Extract<HostNavigationCommand, { kind: 'workspaceAction' }>

interface PendingColdStartEntry {
  cmd: WorkspaceActionCommand
  previousWorkspaceId: string
  deps: WorkspaceNavigationRouterDeps
}

const SUPERSEDED_ERROR = 'Superseded by a newer navigation request.'
const DEFAULT_CANCEL_REASON = 'Navigation cancelled.'
const DEFAULT_LOAD_ERROR = 'Failed to load extension workspace.'

function workspaceKey(extensionId: string, workspaceId: string): string {
  return `${extensionId}:${workspaceId}`
}

function toWorkspaceCommand(cmd: WorkspaceActionCommand): WorkspaceNavigationCommand {
  return cmd.payload !== undefined
    ? { action: cmd.action, payload: cmd.payload }
    : { action: cmd.action }
}

function normalizeResult(result: PiframeNavigationResult | void): PiframeNavigationResult {
  if (result === undefined || result === null) {
    return { ok: true }
  }
  return result
}

async function invokeHandler(
  handler: WorkspaceNavigationHandler,
  command: WorkspaceNavigationCommand
): Promise<PiframeNavigationResult> {
  try {
    const raw = await handler(command)
    return normalizeResult(raw)
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export class WorkspaceNavigationRouter {
  private readonly handlers = new Map<string, WorkspaceNavigationHandler>()
  private readonly pending = new Map<string, PendingColdStartEntry>()
  private readonly loadErrors = new Map<string, string>()
  private generation = 0
  private lastClearReason = DEFAULT_CANCEL_REASON

  registerHandler(
    extensionId: string,
    workspaceId: string,
    handler: WorkspaceNavigationHandler
  ): () => void {
    const key = workspaceKey(extensionId, workspaceId)
    this.loadErrors.delete(key)
    this.handlers.set(key, handler)

    const buffered = this.pending.get(key)
    if (buffered) {
      this.pending.delete(key)
      void this.drainColdStart(buffered, handler)
    }

    return () => {
      if (this.handlers.get(key) === handler) {
        this.handlers.delete(key)
      }
    }
  }

  async dispatchWorkspaceAction(
    cmd: WorkspaceActionCommand,
    deps: WorkspaceNavigationRouterDeps
  ): Promise<void> {
    const key = workspaceKey(cmd.extensionId, cmd.workspaceId)
    const handler = this.handlers.get(key)

    if (handler) {
      const startGeneration = this.generation
      const result = await invokeHandler(handler, toWorkspaceCommand(cmd))
      if (this.generation !== startGeneration) {
        deps.resolveCommand(cmd.requestId, { ok: false, error: this.lastClearReason })
        return
      }
      if (result.ok && deps.getCurrentWorkspaceId() !== cmd.workspaceId) {
        deps.switchWorkspace(cmd.workspaceId)
      }
      deps.resolveCommand(cmd.requestId, result)
      return
    }

    const loadError = this.loadErrors.get(key)
    if (loadError !== undefined) {
      deps.resolveCommand(cmd.requestId, { ok: false, error: loadError })
      return
    }

    const currentWorkspaceId = deps.getCurrentWorkspaceId()
    let previousWorkspaceId = currentWorkspaceId
    const existing = this.pending.get(key)
    if (existing) {
      this.pending.delete(key)
      if (currentWorkspaceId === cmd.workspaceId) {
        previousWorkspaceId = existing.previousWorkspaceId
      }
      existing.deps.resolveCommand(existing.cmd.requestId, {
        ok: false,
        error: SUPERSEDED_ERROR
      })
    }

    this.pending.set(key, {
      cmd,
      previousWorkspaceId,
      deps
    })

    if (currentWorkspaceId !== cmd.workspaceId) {
      deps.switchWorkspace(cmd.workspaceId)
    }
  }

  notifyLoadError(
    extensionId: string,
    workspaceId: string,
    errorMessage: string,
    deps: WorkspaceNavigationRouterDeps
  ): void {
    const key = workspaceKey(extensionId, workspaceId)
    const error = errorMessage.trim().length > 0 ? errorMessage : DEFAULT_LOAD_ERROR
    this.loadErrors.set(key, error)

    const buffered = this.pending.get(key)
    if (!buffered) return

    this.pending.delete(key)
    if (
      buffered.previousWorkspaceId !== workspaceId &&
      deps.getCurrentWorkspaceId() === workspaceId
    ) {
      deps.switchWorkspace(buffered.previousWorkspaceId)
    }
    deps.resolveCommand(buffered.cmd.requestId, { ok: false, error })
  }

  clear(
    resolveCommand: (requestId: string, result: PiframeNavigationResult) => void,
    reason?: string
  ): void {
    this.generation += 1
    const error = reason ?? DEFAULT_CANCEL_REASON
    this.lastClearReason = error

    const entries = [...this.pending.values()]
    this.pending.clear()
    this.handlers.clear()
    this.loadErrors.clear()

    for (const entry of entries) {
      resolveCommand(entry.cmd.requestId, { ok: false, error })
    }
  }

  private async drainColdStart(
    entry: PendingColdStartEntry,
    handler: WorkspaceNavigationHandler
  ): Promise<void> {
    const startGeneration = this.generation
    const result = await invokeHandler(handler, toWorkspaceCommand(entry.cmd))

    if (this.generation !== startGeneration) {
      entry.deps.resolveCommand(entry.cmd.requestId, { ok: false, error: this.lastClearReason })
      return
    }

    if (
      !result.ok &&
      entry.previousWorkspaceId !== entry.cmd.workspaceId &&
      entry.deps.getCurrentWorkspaceId() === entry.cmd.workspaceId
    ) {
      entry.deps.switchWorkspace(entry.previousWorkspaceId)
    }

    entry.deps.resolveCommand(entry.cmd.requestId, result)
  }
}
