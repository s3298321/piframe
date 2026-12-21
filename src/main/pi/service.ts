/**
 * `PiRpcService` — high-level coordinator connecting Electron IPC to the external
 * `pi --mode rpc` hybrid process pool, vault-local JSONL sessions, discovery, and trust.
 */

import type {
  ChatAttachment,
  ChatQuote,
  ExtensionCommandInfo,
  ExtensionDialogResponse,
  PendingExtensionDialog,
  PiChatMessage,
  PiLiveState,
  PiModelInfo,
  PiQueueMode,
  PiSessionSearchMatch,
  PiSessionSummary,
  PiStatusSnapshot,
  PiStreamEvent,
  PiStreamingBehavior,
  PiThinkingLevel,
  StagedChatMediaResult
} from '../../shared/types'
import type { AppConfigStore, StoredVaultTrustDecision } from '../app-config'
import { discoverPiBinary, type DiscoverPiOptions, type PiDiscoveryResult } from './discovery'
import {
  discardChatMedia,
  type MediaStagingInput,
  readChatImageContents,
  stageChatMediaEntries,
  stageVaultChatMedia
} from './media-attachments'
import { PiProcessPool, type PiProcessPoolOptions } from './rpc-pool'
import { SessionSearchIndex } from './session-search'
import {
  deleteSessionFileOnDisk,
  deriveFallbackTitleFromText,
  ensureVaultSessionsDir,
  readSessionMessagesFromDisk,
  scanVaultSessions,
  summarizeSessionFile
} from './session-store'
import { evaluateVaultTrust, trustFlagsForStatus } from './trust'
import type { PiImageNormalizer, VaultAccessPort } from './types'

export interface PiRpcServiceOptions {
  appConfig: AppConfigStore
  normalizeImage?: PiImageNormalizer
  discoverOptions?: Omit<DiscoverPiOptions, 'configuredPath'>
  piAgentDir?: string
  idleReapMs?: number
  createProcess?: PiProcessPoolOptions['createProcess']
  /** Phase 2 extension hook: extra `-e <path>` extensions to forward to `pi --mode rpc`. */
  getExtensionPaths?: () => string[]
}

/** Formats a user message with an optional workspace or answer selection quote. */
export function formatUserPromptWithQuote(userText: string, quote: ChatQuote | undefined): string {
  if (!quote || !quote.text.trim()) {
    return userText
  }

  const blockquote = quote.text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')

  if (quote.source === 'answer') {
    return `[Quoted from an earlier assistant reply]\n\n${blockquote}\n\n${userText}`
  }

  const locationParts: string[] = []
  if (quote.filePath) {
    locationParts.push(`file: ${quote.filePath}`)
  }
  if (typeof quote.pageNumber === 'number') {
    locationParts.push(`page ${quote.pageNumber}`)
  }
  if (quote.cell) {
    locationParts.push(`cell ${quote.cell.number}${quote.cell.part === 'output' ? ' output' : ''}`)
  }
  if (typeof quote.lineStart === 'number') {
    const lineRange =
      typeof quote.lineEnd === 'number' && quote.lineEnd !== quote.lineStart
        ? `lines ${quote.lineStart}-${quote.lineEnd}`
        : `line ${quote.lineStart}`
    locationParts.push(lineRange)
  }

  const header =
    locationParts.length > 0
      ? `[Selected excerpt from ${locationParts.join(', ')}]`
      : '[Selected excerpt]'

  return `${header}\n\n${blockquote}\n\n${userText}`
}

export class PiRpcService {
  private readonly vault: VaultAccessPort
  private readonly appConfig: AppConfigStore
  private readonly opts: PiRpcServiceOptions
  private readonly listeners = new Set<(event: PiStreamEvent) => void>()
  private readonly searchIndex = new SessionSearchIndex()

  private discovery: PiDiscoveryResult | null = null
  private pool: PiProcessPool | null = null
  private viewedSessionId: string | null = null
  /**
   * Sessions created via `createSession()` whose `.jsonl` file has not yet been flushed
   * to disk by `pi` (real `pi --mode rpc` creates session files lazily on the first message).
   */
  private readonly pendingSessions = new Map<string, PiSessionSummary>()

  constructor(vault: VaultAccessPort, opts: PiRpcServiceOptions) {
    this.vault = vault
    this.appConfig = opts.appConfig
    this.opts = opts
  }

  onEvent(listener: (event: PiStreamEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  // --- Installation discovery & Vault trust ---

  async getStatus(): Promise<PiStatusSnapshot> {
    if (!this.discovery) {
      await this.recheckInstall(false)
    }
    const vaultPath = this.vault.getVaultPath()
    return {
      install: this.discovery!.status,
      trust: evaluateVaultTrust(vaultPath, this.appConfig, { piAgentDir: this.opts.piAgentDir })
    }
  }

  async recheckInstall(emitEvent = true): Promise<PiStatusSnapshot> {
    const configuredPath = this.appConfig.getPiBinaryPath()
    this.discovery = await discoverPiBinary({
      ...this.opts.discoverOptions,
      configuredPath
    })
    const snapshot = {
      install: this.discovery.status,
      trust: evaluateVaultTrust(this.vault.getVaultPath(), this.appConfig, {
        piAgentDir: this.opts.piAgentDir
      })
    }
    if (emitEvent) {
      this.emit({ sessionId: '', type: 'status_changed', status: snapshot })
    }
    return snapshot
  }

  async setBinaryPath(binaryPath: string | null): Promise<PiStatusSnapshot> {
    this.appConfig.setPiBinaryPath(binaryPath)
    await this.disposePool()
    return this.recheckInstall(true)
  }

  async setVaultTrust(decision: StoredVaultTrustDecision | null): Promise<PiStatusSnapshot> {
    const vaultPath = this.requireVaultPath()
    this.appConfig.setVaultTrust(vaultPath, decision)
    // Restart live pi processes so the new --approve / --no-approve flag takes effect cleanly.
    await this.disposePool()
    const snapshot = await this.getStatus()
    this.emit({ sessionId: '', type: 'status_changed', status: snapshot })
    return snapshot
  }

  // --- Session listing, reading, search, rename, delete (no pi spawn needed for read/list/search) ---

  async listSessions(): Promise<PiSessionSummary[]> {
    const vaultPath = this.vault.getVaultPath()
    if (!vaultPath) return []

    const stored = this.vault.listSessionMeta()
    const scanned = scanVaultSessions(vaultPath, stored)
    const scannedIds = new Set(scanned.map((s) => s.id))

    // Evict any pending session once its `.jsonl` file appears on disk, and merge still-unflushed ones.
    const merged: PiSessionSummary[] = [...scanned]
    for (const [id, pending] of this.pendingSessions) {
      if (scannedIds.has(id)) {
        this.pendingSessions.delete(id)
      } else {
        merged.push(pending)
      }
    }

    merged.sort((a, b) => {
      const aOrder = a.lastUserMessageAt ?? a.createdAt
      const bOrder = b.lastUserMessageAt ?? b.createdAt
      if (bOrder !== aOrder) return bOrder - aOrder
      return b.createdAt - a.createdAt
    })

    const busyIds = this.pool?.getBusySessionIds() ?? new Set<string>()

    return merged.map((session) => {
      const proc = this.pool?.getProcessForSession(session.id)
      if (proc?.hasPendingDialog) {
        return { ...session, status: 'awaiting_input' }
      }
      if (busyIds.has(session.id)) {
        return { ...session, status: 'working' }
      }
      return session
    })
  }

  async createSession(title?: string): Promise<PiSessionSummary> {
    this.requireVaultPath()
    const pool = await this.ensureReadyPool()
    const { proc, sessionId, sessionFile } = await pool.acquireForNewSession()

    const cleanTitle = title?.trim() || 'New chat'
    if (cleanTitle !== 'New chat') {
      await proc.setSessionName(cleanTitle).catch(() => {})
    }

    const state = await proc.getState().catch(() => null)
    const now = Date.now()
    const summary: PiSessionSummary = {
      id: sessionId,
      sessionFile,
      title: cleanTitle,
      createdAt: now,
      updatedAt: now,
      lastUserMessageAt: null,
      messageCount: 0,
      provider: state?.model?.provider ?? null,
      modelId: state?.model?.id ?? null,
      thinkingLevel: state?.thinkingLevel ?? 'medium',
      status: 'idle'
    }

    this.pendingSessions.set(sessionId, summary)
    this.persistSummary(summary)
    this.emit({ sessionId, type: 'session_updated', session: summary })
    return summary
  }

  async getSessionMessages(sessionId: string): Promise<PiChatMessage[]> {
    const session = await this.findSessionSummary(sessionId)
    if (!session || !session.sessionFile) return []
    return readSessionMessagesFromDisk(session.sessionFile)
  }

  async renameSession(sessionId: string, title: string): Promise<PiSessionSummary> {
    const cleanTitle = title.trim()
    if (!cleanTitle) {
      throw new Error('Session title cannot be empty.')
    }
    const existing = await this.requireSessionSummary(sessionId)

    // If pi is installed and trust is resolved (or this session is mounted), propagate via RPC `set_session_name`.
    const liveProc = this.pool?.getProcessForSession(sessionId)
    if (liveProc) {
      await liveProc.setSessionName(cleanTitle)
    } else {
      const status = await this.getStatus()
      if (status.install.installed && status.trust.state !== 'pending') {
        try {
          const pool = await this.ensureReadyPool()
          const proc = await pool.acquireForSession(existing.id, existing.sessionFile)
          await proc.setSessionName(cleanTitle)
        } catch {
          // Fall back to SQLite metadata update if pi cannot start right now.
        }
      }
    }

    const updated: PiSessionSummary = {
      ...existing,
      title: cleanTitle,
      updatedAt: Date.now()
    }
    this.persistSummary(updated)
    this.searchIndex.invalidate(sessionId)
    this.emit({ sessionId, type: 'session_updated', session: updated })
    return updated
  }

  async deleteSession(sessionId: string): Promise<void> {
    const vaultPath = this.requireVaultPath()
    const existing = await this.findSessionSummary(sessionId)
    await this.pool?.releaseSession(sessionId)
    if (existing?.sessionFile) {
      deleteSessionFileOnDisk(vaultPath, existing.sessionFile)
    }
    this.pendingSessions.delete(sessionId)
    this.vault.deleteSessionMeta(sessionId)
    this.searchIndex.invalidate(sessionId)
    if (this.viewedSessionId === sessionId) {
      this.viewedSessionId = null
    }
  }

  async searchSessions(query: string): Promise<PiSessionSearchMatch[]> {
    const sessions = await this.listSessions()
    return this.searchIndex.search(query, sessions)
  }

  async setViewedSession(sessionId: string | null): Promise<void> {
    this.viewedSessionId = sessionId
    if (!sessionId) return
    const existing = await this.findSessionSummary(sessionId)
    if (existing && existing.status === 'unread') {
      const cleared: PiSessionSummary = { ...existing, status: 'idle' }
      this.persistSummary(cleared)
      this.emit({ sessionId, type: 'session_updated', session: cleared })
    }
  }

  // --- Image attachment staging ---

  stageChatMedia(entries: readonly MediaStagingInput[]): StagedChatMediaResult {
    const vaultPath = this.requireVaultPath()
    return stageChatMediaEntries(vaultPath, entries)
  }

  stageVaultChatMedia(relPath: string): StagedChatMediaResult {
    const vaultPath = this.requireVaultPath()
    return stageVaultChatMedia(vaultPath, relPath)
  }

  discardChatMedia(storageName: string): void {
    const vaultPath = this.vault.getVaultPath()
    if (!vaultPath) return
    discardChatMedia(vaultPath, storageName)
  }

  // --- Prompting, Streaming & Live RPC Controls ---

  async sendMessage(
    sessionId: string,
    text: string,
    quote?: ChatQuote,
    attachments?: ChatAttachment[],
    streamingBehavior?: PiStreamingBehavior
  ): Promise<void> {
    const vaultPath = this.requireVaultPath()
    const session = await this.requireSessionSummary(sessionId)
    const pool = await this.ensureReadyPool()
    const proc = await pool.acquireForSession(session.id, session.sessionFile)

    const promptText = formatUserPromptWithQuote(text, quote)
    const images =
      attachments && attachments.length > 0
        ? readChatImageContents(vaultPath, attachments, this.opts.normalizeImage)
        : undefined

    const effectiveBehavior: PiStreamingBehavior | undefined =
      streamingBehavior ?? (proc.isStreaming ? 'steer' : undefined)

    // Auto-assign a clean fallback title from the first user prompt if still "New chat".
    const now = Date.now()
    const derivedTitle =
      session.title === 'New chat' && text.trim().length > 0
        ? deriveFallbackTitleFromText(text)
        : session.title

    if (derivedTitle !== session.title) {
      void proc.setSessionName(derivedTitle).catch(() => {})
    }

    const updatedSummary: PiSessionSummary = {
      ...session,
      title: derivedTitle,
      updatedAt: now,
      lastUserMessageAt: now,
      messageCount: session.messageCount + 1,
      status: 'working'
    }
    this.persistSummary(updatedSummary)
    this.searchIndex.invalidate(sessionId)
    this.emit({ sessionId, type: 'session_updated', session: updatedSummary })

    const promptRes = await proc.prompt(promptText, {
      ...(images && images.length > 0 ? { images } : {}),
      ...(effectiveBehavior ? { streamingBehavior: effectiveBehavior } : {})
    })

    if (promptRes?.disposition === 'handled') {
      await this.refreshSessionSummaryAfterSettle(sessionId, false)
      this.emit({ sessionId, type: 'agent_end' })
    }
  }

  async abort(sessionId: string): Promise<void> {
    const proc = this.pool?.getProcessForSession(sessionId)
    if (!proc) return
    await proc.abort()
    await this.refreshSessionSummaryAfterSettle(sessionId, false)
  }

  async clearQueue(sessionId: string): Promise<{ steering: string[]; followUp: string[] }> {
    const proc = this.pool?.getProcessForSession(sessionId)
    if (!proc) return { steering: [], followUp: [] }
    return proc.clearQueue()
  }

  getPendingExtensionDialog(sessionId: string): PendingExtensionDialog | null {
    return this.pool?.getProcessForSession(sessionId)?.getPendingExtensionDialog() ?? null
  }

  respondExtensionDialog(
    sessionId: string,
    requestId: string,
    response: ExtensionDialogResponse
  ): boolean {
    const proc = this.pool?.getProcessForSession(sessionId)
    if (!proc) return false
    return proc.respondExtensionDialog(requestId, response)
  }

  async getLiveState(sessionId?: string): Promise<PiLiveState | null> {
    const status = await this.getStatus()
    if (!status.install.installed || !this.vault.getVaultPath() || status.trust.state === 'pending') {
      return null
    }
    const proc = await this.acquireTargetOrAnyProcess(sessionId)
    if (!proc) return null
    return proc.getLiveState()
  }

  async listModels(sessionId?: string): Promise<PiModelInfo[]> {
    const status = await this.getStatus()
    if (!status.install.installed || !this.vault.getVaultPath() || status.trust.state === 'pending') {
      return []
    }
    const proc = await this.acquireTargetOrAnyProcess(sessionId)
    if (!proc) return []
    return proc.getAvailableModels()
  }

  async setModel(sessionId: string, provider: string, modelId: string): Promise<PiSessionSummary> {
    const session = await this.requireSessionSummary(sessionId)
    const pool = await this.ensureReadyPool()
    const proc = await pool.acquireForSession(session.id, session.sessionFile)
    const model = await proc.setModel(provider, modelId)

    const updated: PiSessionSummary = {
      ...session,
      provider: model.provider,
      modelId: model.id,
      updatedAt: Date.now()
    }
    this.persistSummary(updated)
    this.emit({ sessionId, type: 'session_updated', session: updated })
    void this.emitLiveState(sessionId, proc)
    return updated
  }

  async setThinkingLevel(sessionId: string, level: PiThinkingLevel): Promise<PiSessionSummary> {
    const session = await this.requireSessionSummary(sessionId)
    const pool = await this.ensureReadyPool()
    const proc = await pool.acquireForSession(session.id, session.sessionFile)
    await proc.setThinkingLevel(level)

    const updated: PiSessionSummary = {
      ...session,
      thinkingLevel: level,
      updatedAt: Date.now()
    }
    this.persistSummary(updated)
    this.emit({ sessionId, type: 'session_updated', session: updated })
    void this.emitLiveState(sessionId, proc)
    return updated
  }

  async setSteeringMode(sessionId: string, mode: PiQueueMode): Promise<PiLiveState | null> {
    const proc = await this.acquireTargetOrAnyProcess(sessionId)
    if (!proc) return null
    await proc.setSteeringMode(mode)
    const live = await proc.getLiveState()
    this.emit({ sessionId: live.sessionId ?? sessionId, type: 'state_changed', state: live })
    return live
  }

  async setFollowUpMode(sessionId: string, mode: PiQueueMode): Promise<PiLiveState | null> {
    const proc = await this.acquireTargetOrAnyProcess(sessionId)
    if (!proc) return null
    await proc.setFollowUpMode(mode)
    const live = await proc.getLiveState()
    this.emit({ sessionId: live.sessionId ?? sessionId, type: 'state_changed', state: live })
    return live
  }

  async setAutoCompaction(sessionId: string, enabled: boolean): Promise<PiLiveState | null> {
    const proc = await this.acquireTargetOrAnyProcess(sessionId)
    if (!proc) return null
    await proc.setAutoCompaction(enabled)
    const live = await proc.getLiveState()
    this.emit({ sessionId: live.sessionId ?? sessionId, type: 'state_changed', state: live })
    return live
  }

  async compact(sessionId: string, customInstructions?: string): Promise<void> {
    const proc = await this.acquireTargetOrAnyProcess(sessionId)
    if (!proc) {
      throw new Error('No active pi session to compact.')
    }
    await proc.compact(customInstructions)
    void this.emitLiveState(sessionId, proc)
  }

  async listCommands(sessionId?: string): Promise<ExtensionCommandInfo[]> {
    const status = await this.getStatus()
    if (!status.install.installed || !this.vault.getVaultPath() || status.trust.state === 'pending') {
      return []
    }
    const proc = await this.acquireTargetOrAnyProcess(sessionId)
    if (!proc) return []
    return proc.getCommands()
  }

  /** Disposes all spawned pi processes and clears in-memory caches (called on vault close/switch or app quit). */
  async dispose(): Promise<void> {
    await this.disposePool()
    this.pendingSessions.clear()
    this.searchIndex.clear()
    this.viewedSessionId = null
  }

  // --- Internals ---

  private requireVaultPath(): string {
    const vaultPath = this.vault.getVaultPath()
    if (!vaultPath) {
      throw new Error('No vault is currently open.')
    }
    return vaultPath
  }

  private async ensureReadyPool(): Promise<PiProcessPool> {
    const vaultPath = this.requireVaultPath()
    const status = await this.getStatus()
    if (!status.install.installed || !status.install.binaryPath) {
      throw new Error(
        status.install.error ||
          'pi CLI is not installed. Install @earendil-works/pi-coding-agent or set the pi binary path in Settings.'
      )
    }
    if (status.trust.state === 'pending') {
      throw new Error(
        'This vault contains .pi/ configuration. Choose whether to trust or ignore it before starting pi.'
      )
    }

    if (!this.pool) {
      const sessionsDir = ensureVaultSessionsDir(vaultPath)
      const binaryPath = status.install.binaryPath
      const trustFlags = trustFlagsForStatus(status.trust)
      const pathEnv = this.discovery?.resolvedPathEnv

      this.pool = new PiProcessPool({
        getSpawnConfig: () => ({
          binaryPath,
          cwd: vaultPath,
          sessionsDir,
          trustFlags,
          ...(pathEnv ? { env: { PATH: pathEnv } } : {}),
          ...(this.opts.getExtensionPaths ? { extensionPaths: this.opts.getExtensionPaths() } : {})
        }),
        createProcess: this.opts.createProcess,
        idleReapMs: this.opts.idleReapMs,
        onEvent: (event) => {
          this.handlePoolEvent(event)
        },
        onProcessSettled: (sessionId) => {
          void this.refreshSessionSummaryAfterSettle(sessionId, true)
        }
      })
    }

    return this.pool
  }

  private async acquireTargetOrAnyProcess(sessionId?: string) {
    const pool = await this.ensureReadyPool()
    if (sessionId) {
      const existing = await this.findSessionSummary(sessionId)
      if (existing?.sessionFile) {
        return pool.acquireForSession(existing.id, existing.sessionFile)
      }
    }
    return pool.getAnyProcess()
  }

  private async disposePool(): Promise<void> {
    if (this.pool) {
      const current = this.pool
      this.pool = null
      await current.disposeAll()
    }
  }

  private handlePoolEvent(event: PiStreamEvent): void {
    this.emit(event)
    if (event.type === 'extension_dialog' && event.sessionId) {
      void this.updateSessionStatusFromDialog(event.sessionId, event.pending !== null)
    }
  }

  private async updateSessionStatusFromDialog(sessionId: string, awaiting: boolean): Promise<void> {
    const existing = await this.findSessionSummary(sessionId)
    if (!existing) return
    const nextStatus = awaiting
      ? 'awaiting_input'
      : this.pool?.getProcessForSession(sessionId)?.isStreaming
        ? 'working'
        : 'idle'
    const updated: PiSessionSummary = { ...existing, status: nextStatus }
    this.emit({ sessionId, type: 'session_updated', session: updated })
  }

  private async refreshSessionSummaryAfterSettle(
    sessionId: string,
    markUnreadIfUnviewed: boolean
  ): Promise<void> {
    const existing = await this.findSessionSummary(sessionId)
    if (!existing || !existing.sessionFile) return

    const refreshed = summarizeSessionFile(existing.sessionFile, existing) ?? existing
    const shouldMarkUnread = markUnreadIfUnviewed && this.viewedSessionId !== sessionId
    const next: PiSessionSummary = {
      ...refreshed,
      status: shouldMarkUnread ? 'unread' : 'idle'
    }
    this.persistSummary(next)
    this.searchIndex.invalidate(sessionId)
    this.emit({ sessionId, type: 'session_updated', session: next })

    const proc = this.pool?.getProcessForSession(sessionId)
    if (proc) {
      void this.emitLiveState(sessionId, proc)
    }
  }

  private async emitLiveState(sessionId: string, proc: { getLiveState: () => Promise<PiLiveState> }): Promise<void> {
    try {
      const state = await proc.getLiveState()
      this.emit({ sessionId, type: 'state_changed', state })
    } catch {
      // Best-effort state sync.
    }
  }

  private async findSessionSummary(sessionId: string): Promise<PiSessionSummary | null> {
    const all = await this.listSessions()
    return all.find((s) => s.id === sessionId) ?? null
  }

  private async requireSessionSummary(sessionId: string): Promise<PiSessionSummary> {
    const found = await this.findSessionSummary(sessionId)
    if (!found) {
      throw new Error(`Chat session not found: ${sessionId}`)
    }
    return found
  }

  private persistSummary(summary: PiSessionSummary): void {
    if (this.pendingSessions.has(summary.id)) {
      this.pendingSessions.set(summary.id, summary)
    }
    try {
      this.vault.upsertSessionMeta({
        id: summary.id,
        sessionFile: summary.sessionFile,
        title: summary.title,
        createdAt: summary.createdAt,
        updatedAt: summary.updatedAt,
        lastUserMessageAt: summary.lastUserMessageAt,
        provider: summary.provider,
        modelId: summary.modelId,
        thinkingLevel: summary.thinkingLevel,
        messageCount: summary.messageCount,
        status: summary.status
      })
    } catch {
      // Non-fatal if vault closed concurrently.
    }
  }

  private emit(event: PiStreamEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // Isolate listener errors.
      }
    }
  }
}
