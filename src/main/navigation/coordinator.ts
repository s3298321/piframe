/**
 * Window-targeted navigation coordinator for Electron Main.
 *
 * Tracks per-window active file & workspace state, resolves which workspace window
 * should receive host-initiated navigation commands (with fail-closed semantics when a
 * session's originating window has closed), validates project paths & workspace visibility
 * prior to IPC dispatch, and manages in-flight command timeouts and lifecycle cancellation.
 */

import { randomUUID } from 'node:crypto'
import type {
  HostNavigationCommand,
  PiframeActiveWorkspaceState,
  PiframeNavigationOptions,
  PiframeNavigationResult,
  PiframeWorkspaceNavigationRequest,
  PiframeWorkspaceSummary,
  PiframeWorkspaceTarget
} from '../../shared/types'

const DEFAULT_COMMAND_TIMEOUT_MS = 8000
const CLOSED_SESSION_WINDOW_ERROR = 'The window that started this session is no longer open.'

export interface InstalledWorkspaceDescriptor {
  extensionId: string
  workspaceId: string
  label: string
  icon?: string
  extensionName?: string
  order?: number
}

export interface NavigationCoordinatorPorts {
  isWindowOpen: (windowId: number) => boolean
  getFocusedWindowId: () => number | null
  sendCommand: (windowId: number, command: HostNavigationCommand) => void
  getSessionTargetWindowId: (sessionId: string) => { windowId: number | null; wasBound: boolean }
  getProjectPath: () => string | null
  resolveExistingProjectEntry: (relPath: string) => { path: string; kind: 'file' | 'folder' }
  getInstalledWorkspaces: () => InstalledWorkspaceDescriptor[]
  getHiddenRibbonWorkspaces: () => readonly string[]
  getFallbackActiveFile: () => { path: string } | null
  defaultTimeoutMs?: number
}

interface PendingNavigationCommand {
  requestId: string
  windowId: number
  timer: ReturnType<typeof setTimeout>
  resolve: (result: PiframeNavigationResult) => void
}

type TargetWindowResolution =
  | { ok: true; windowId: number; wasBound: boolean }
  | { ok: false; error: string; wasBound: boolean }

type ResolvedWorkspaceTarget =
  | {
      ok: true
      kind: 'files'
      workspaceId: 'files'
      label: 'Files'
    }
  | {
      ok: true
      kind: 'extension'
      extensionId: string
      workspaceId: string
      label: string
    }
  | {
      ok: false
      error: string
    }

export class NavigationCoordinator {
  private readonly ports: NavigationCoordinatorPorts
  private readonly defaultTimeoutMs: number
  private readonly activeFileByWindow = new Map<number, string | null>()
  private readonly activeWorkspaceByWindow = new Map<number, string>()
  private readonly recentWindowIds: number[] = []
  private readonly pendingCommands = new Map<string, PendingNavigationCommand>()

  constructor(ports: NavigationCoordinatorPorts) {
    this.ports = ports
    this.defaultTimeoutMs =
      typeof ports.defaultTimeoutMs === 'number' &&
      Number.isFinite(ports.defaultTimeoutMs) &&
      ports.defaultTimeoutMs > 0
        ? ports.defaultTimeoutMs
        : DEFAULT_COMMAND_TIMEOUT_MS
  }

  setWindowActiveFile(windowId: number, relPath: string | null): void {
    this.activeFileByWindow.set(windowId, relPath)
    this.touchWindow(windowId)
  }

  setWindowActiveWorkspace(windowId: number, workspaceId: string): void {
    const trimmed = workspaceId.trim()
    if (!trimmed) return
    this.activeWorkspaceByWindow.set(windowId, trimmed)
    this.touchWindow(windowId)
  }

  markWindowFocused(windowId: number): void {
    this.touchWindow(windowId)
  }

  handleWindowClosed(windowId: number): void {
    this.activeFileByWindow.delete(windowId)
    this.activeWorkspaceByWindow.delete(windowId)
    const idx = this.recentWindowIds.indexOf(windowId)
    if (idx >= 0) {
      this.recentWindowIds.splice(idx, 1)
    }

    for (const pending of [...this.pendingCommands.values()]) {
      if (pending.windowId !== windowId) continue
      clearTimeout(pending.timer)
      this.pendingCommands.delete(pending.requestId)
      pending.resolve({
        ok: false,
        error: 'Target window was closed before navigation completed.'
      })
    }
  }

  handleProjectChanged(): void {
    this.activeFileByWindow.clear()
    this.activeWorkspaceByWindow.clear()
    this.cancelAllPending('Navigation cancelled because the project changed.')
  }

  dispose(): void {
    this.activeFileByWindow.clear()
    this.activeWorkspaceByWindow.clear()
    this.recentWindowIds.length = 0
    this.cancelAllPending('Navigation cancelled because the host is shutting down.')
  }

  resolveCommand(
    requestId: string,
    result: PiframeNavigationResult,
    senderWindowId?: number
  ): void {
    const pending = this.pendingCommands.get(requestId)
    if (!pending) return
    if (senderWindowId !== undefined && pending.windowId !== senderWindowId) return
    clearTimeout(pending.timer)
    this.pendingCommands.delete(requestId)
    pending.resolve(result)
  }

  getActiveFile(options?: { sessionId?: string }): { path: string } | null {
    const target = this.resolveTargetWindow(options?.sessionId)
    if (!target.ok) {
      return target.wasBound ? null : this.ports.getFallbackActiveFile()
    }
    return this.getActiveFileForWindow(target.windowId)
  }

  getActiveWorkspace(options?: { sessionId?: string }): PiframeActiveWorkspaceState | null {
    if (!this.ports.getProjectPath()) return null
    const target = this.resolveTargetWindow(options?.sessionId)
    if (!target.ok) return null

    const rawWorkspaceId = this.activeWorkspaceByWindow.get(target.windowId) ?? 'files'
    const activeFilePath = this.getActiveFileForWindow(target.windowId)?.path ?? null

    if (rawWorkspaceId === 'files' || rawWorkspaceId === 'core:files') {
      return {
        kind: 'files',
        workspaceId: 'files',
        label: 'Files',
        activeFilePath
      }
    }

    const hiddenSet = new Set(this.ports.getHiddenRibbonWorkspaces())
    const matched = this.findInstalledWorkspaceByIdOrKey(rawWorkspaceId)
    if (!matched || hiddenSet.has(this.workspaceKey(matched))) {
      return {
        kind: 'files',
        workspaceId: 'files',
        label: 'Files',
        activeFilePath
      }
    }

    return {
      kind: 'extension',
      extensionId: matched.extensionId,
      workspaceId: matched.workspaceId,
      label: matched.label,
      activeFilePath
    }
  }

  listWorkspaces(options?: { includeHidden?: boolean }): PiframeWorkspaceSummary[] {
    const includeHidden = Boolean(options?.includeHidden)
    const hiddenSet = new Set(this.ports.getHiddenRibbonWorkspaces())
    const installed = [...this.ports.getInstalledWorkspaces()].sort((a, b) => {
      const orderDiff = (a.order ?? 100) - (b.order ?? 100)
      if (orderDiff !== 0) return orderDiff
      return a.label.localeCompare(b.label)
    })

    const summaries: PiframeWorkspaceSummary[] = [
      {
        kind: 'files',
        key: 'files',
        extensionId: 'core',
        workspaceId: 'files',
        label: 'Files',
        hidden: false
      }
    ]

    for (const ws of installed) {
      const key = this.workspaceKey(ws)
      const hidden = hiddenSet.has(key)
      if (hidden && !includeHidden) continue
      summaries.push({
        kind: 'extension',
        key,
        extensionId: ws.extensionId,
        workspaceId: ws.workspaceId,
        label: ws.label,
        ...(ws.icon ? { icon: ws.icon } : {}),
        ...(ws.extensionName ? { extensionName: ws.extensionName } : {}),
        hidden,
        ...(ws.order !== undefined ? { order: ws.order } : {})
      })
    }

    return summaries
  }

  async openFile(
    relPath: string,
    options?: PiframeNavigationOptions
  ): Promise<PiframeNavigationResult<{ path: string; kind: 'file' | 'folder' }>> {
    if (!this.ports.getProjectPath()) {
      return { ok: false, error: 'No project is currently open.' }
    }

    let entry: { path: string; kind: 'file' | 'folder' }
    try {
      entry = this.ports.resolveExistingProjectEntry(relPath)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }

    const target = this.resolveTargetWindow(options?.sessionId)
    if (!target.ok) {
      return { ok: false, error: target.error }
    }

    const result = await this.dispatchCommand<{ path: string; kind: 'file' | 'folder' }>(
      target.windowId,
      (requestId) => ({
        requestId,
        kind: 'openFile',
        relPath: entry.path
      }),
      options?.timeoutMs
    )

    if (result.ok && result.state === undefined) {
      return { ...result, state: entry }
    }
    return result
  }

  async openWorkspace(
    target: PiframeWorkspaceTarget,
    options?: PiframeNavigationOptions
  ): Promise<PiframeNavigationResult<{ workspaceId: string; label: string; extensionId?: string }>> {
    if (!this.ports.getProjectPath()) {
      return { ok: false, error: 'No project is currently open.' }
    }

    const resolved = this.resolveWorkspaceTarget(target)
    if (!resolved.ok) {
      return { ok: false, error: resolved.error }
    }

    const targetWindow = this.resolveTargetWindow(options?.sessionId)
    if (!targetWindow.ok) {
      return { ok: false, error: targetWindow.error }
    }

    const result = await this.dispatchCommand<{
      workspaceId: string
      label: string
      extensionId?: string
    }>(
      targetWindow.windowId,
      (requestId) => ({
        requestId,
        kind: 'openWorkspace',
        workspaceId: resolved.workspaceId
      }),
      options?.timeoutMs
    )

    if (result.ok && result.state === undefined) {
      return {
        ...result,
        state: {
          workspaceId: resolved.workspaceId,
          label: resolved.label,
          ...(resolved.kind === 'extension' ? { extensionId: resolved.extensionId } : {})
        }
      }
    }
    return result
  }

  async navigateWorkspace<TState = unknown>(
    req: PiframeWorkspaceNavigationRequest,
    options?: PiframeNavigationOptions
  ): Promise<PiframeNavigationResult<TState>> {
    if (!this.ports.getProjectPath()) {
      return { ok: false, error: 'No project is currently open.' }
    }

    const extensionId = typeof req?.extensionId === 'string' ? req.extensionId.trim() : ''
    const workspaceId = typeof req?.workspaceId === 'string' ? req.workspaceId.trim() : ''
    if (!extensionId || !workspaceId) {
      return { ok: false, error: 'Both extensionId and workspaceId are required.' }
    }

    const resolved = this.resolveWorkspaceTarget({ extensionId, workspaceId })
    if (!resolved.ok) {
      return { ok: false, error: resolved.error }
    }

    const targetWindow = this.resolveTargetWindow(options?.sessionId)
    if (!targetWindow.ok) {
      return { ok: false, error: targetWindow.error }
    }

    const action = typeof req.action === 'string' ? req.action.trim() : ''
    if (!action) {
      return this.dispatchCommand<TState>(
        targetWindow.windowId,
        (requestId) => ({
          requestId,
          kind: 'openWorkspace',
          workspaceId: resolved.workspaceId
        }),
        options?.timeoutMs
      )
    }

    if (resolved.kind !== 'extension') {
      return {
        ok: false,
        error: `Workspace '${resolved.label}' does not support extension navigation actions.`
      }
    }

    return this.dispatchCommand<TState>(
      targetWindow.windowId,
      (requestId) => ({
        requestId,
        kind: 'workspaceAction',
        extensionId,
        workspaceId: resolved.workspaceId,
        action,
        ...(req.payload !== undefined ? { payload: req.payload } : {})
      }),
      options?.timeoutMs
    )
  }

  private workspaceKey(ws: Pick<InstalledWorkspaceDescriptor, 'extensionId' | 'workspaceId'>): string {
    return `${ws.extensionId}:${ws.workspaceId}`
  }

  private touchWindow(windowId: number): void {
    const idx = this.recentWindowIds.indexOf(windowId)
    if (idx >= 0) {
      this.recentWindowIds.splice(idx, 1)
    }
    this.recentWindowIds.unshift(windowId)
  }

  private getActiveFileForWindow(windowId: number): { path: string } | null {
    if (this.activeFileByWindow.has(windowId)) {
      const value = this.activeFileByWindow.get(windowId) ?? null
      return value === null ? null : { path: value }
    }
    if (this.activeFileByWindow.size === 0) {
      return this.ports.getFallbackActiveFile()
    }
    return null
  }

  private resolveTargetWindow(sessionId?: string): TargetWindowResolution {
    const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : ''
    if (trimmedSessionId.length > 0) {
      const bound = this.ports.getSessionTargetWindowId(trimmedSessionId)
      if (bound.wasBound) {
        if (bound.windowId !== null && this.ports.isWindowOpen(bound.windowId)) {
          return { ok: true, windowId: bound.windowId, wasBound: true }
        }
        return { ok: false, error: CLOSED_SESSION_WINDOW_ERROR, wasBound: true }
      }
    }

    const focused = this.ports.getFocusedWindowId()
    if (focused !== null && this.ports.isWindowOpen(focused)) {
      return { ok: true, windowId: focused, wasBound: false }
    }

    for (const id of this.recentWindowIds) {
      if (this.ports.isWindowOpen(id)) {
        return { ok: true, windowId: id, wasBound: false }
      }
    }

    for (const id of this.activeWorkspaceByWindow.keys()) {
      if (this.ports.isWindowOpen(id)) {
        return { ok: true, windowId: id, wasBound: false }
      }
    }

    for (const id of this.activeFileByWindow.keys()) {
      if (this.ports.isWindowOpen(id)) {
        return { ok: true, windowId: id, wasBound: false }
      }
    }

    return { ok: false, error: 'No workspace window is currently open.', wasBound: false }
  }

  private findInstalledWorkspaceByIdOrKey(idOrKey: string): InstalledWorkspaceDescriptor | null {
    const installed = this.ports.getInstalledWorkspaces()
    const sepIdx = idOrKey.indexOf(':')
    if (sepIdx > 0) {
      const extId = idOrKey.slice(0, sepIdx)
      const wsId = idOrKey.slice(sepIdx + 1)
      return (
        installed.find((ws) => ws.extensionId === extId && ws.workspaceId === wsId) ?? null
      )
    }
    return installed.find((ws) => ws.workspaceId === idOrKey) ?? null
  }

  private resolveWorkspaceTarget(target: PiframeWorkspaceTarget): ResolvedWorkspaceTarget {
    const installed = this.ports.getInstalledWorkspaces()
    const hiddenSet = new Set(this.ports.getHiddenRibbonWorkspaces())

    let matched: InstalledWorkspaceDescriptor | undefined

    if (typeof target === 'string') {
      const trimmed = target.trim()
      if (!trimmed) {
        return { ok: false, error: 'Workspace ID must not be empty.' }
      }
      if (trimmed === 'files' || trimmed === 'core:files') {
        return { ok: true, kind: 'files', workspaceId: 'files', label: 'Files' }
      }
      const sepIdx = trimmed.indexOf(':')
      if (sepIdx > 0) {
        const extId = trimmed.slice(0, sepIdx)
        const wsId = trimmed.slice(sepIdx + 1)
        matched = installed.find((ws) => ws.extensionId === extId && ws.workspaceId === wsId)
        if (!matched) {
          return { ok: false, error: `Workspace '${trimmed}' is not installed.` }
        }
      } else {
        const matches = installed.filter((ws) => ws.workspaceId === trimmed)
        if (matches.length === 0) {
          return { ok: false, error: `Workspace '${trimmed}' is not installed.` }
        }
        if (matches.length > 1) {
          return {
            ok: false,
            error: `Workspace '${trimmed}' is ambiguous; specify '<extensionId>:<workspaceId>'.`
          }
        }
        matched = matches[0]
      }
    } else if (target && typeof target === 'object') {
      const wsId = typeof target.workspaceId === 'string' ? target.workspaceId.trim() : ''
      const extId = typeof target.extensionId === 'string' ? target.extensionId.trim() : ''
      if (!wsId) {
        return { ok: false, error: 'Workspace ID must not be empty.' }
      }
      if (wsId === 'files' && (!extId || extId === 'core')) {
        return { ok: true, kind: 'files', workspaceId: 'files', label: 'Files' }
      }
      if (extId) {
        matched = installed.find((ws) => ws.extensionId === extId && ws.workspaceId === wsId)
        if (!matched) {
          return { ok: false, error: `Workspace '${extId}:${wsId}' is not installed.` }
        }
      } else {
        const matches = installed.filter((ws) => ws.workspaceId === wsId)
        if (matches.length === 0) {
          return { ok: false, error: `Workspace '${wsId}' is not installed.` }
        }
        if (matches.length > 1) {
          return {
            ok: false,
            error: `Workspace '${wsId}' is ambiguous; specify '<extensionId>:<workspaceId>'.`
          }
        }
        matched = matches[0]
      }
    } else {
      return { ok: false, error: 'Workspace target must be a string or object.' }
    }

    if (!matched) {
      return { ok: false, error: 'Workspace is not installed.' }
    }

    if (hiddenSet.has(this.workspaceKey(matched))) {
      return {
        ok: false,
        error: `Workspace '${matched.label}' is hidden from the ribbon.`
      }
    }

    return {
      ok: true,
      kind: 'extension',
      extensionId: matched.extensionId,
      workspaceId: matched.workspaceId,
      label: matched.label
    }
  }

  private dispatchCommand<TState>(
    windowId: number,
    buildCommand: (requestId: string) => HostNavigationCommand,
    timeoutMs?: number
  ): Promise<PiframeNavigationResult<TState>> {
    const requestId = randomUUID()
    const effectiveTimeout =
      typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? timeoutMs
        : this.defaultTimeoutMs

    return new Promise<PiframeNavigationResult<TState>>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingCommands.delete(requestId)
        resolve({
          ok: false,
          error: `Navigation command timed out after ${effectiveTimeout}ms.`
        })
      }, effectiveTimeout)
      if (typeof (timer as { unref?: () => void }).unref === 'function') {
        ;(timer as { unref: () => void }).unref()
      }

      this.pendingCommands.set(requestId, {
        requestId,
        windowId,
        timer,
        resolve: resolve as (result: PiframeNavigationResult) => void
      })

      try {
        this.ports.sendCommand(windowId, buildCommand(requestId))
      } catch (err) {
        clearTimeout(timer)
        this.pendingCommands.delete(requestId)
        resolve({
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
  }

  private cancelAllPending(error: string): void {
    for (const pending of [...this.pendingCommands.values()]) {
      clearTimeout(pending.timer)
      this.pendingCommands.delete(pending.requestId)
      pending.resolve({ ok: false, error })
    }
  }
}
