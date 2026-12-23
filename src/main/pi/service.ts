/**
 * PiSdkService — manages embedded `@earendil-works/pi-coding-agent` AgentSession instances
 * directly in Electron Main, sharing standard `~/.pi/agent/` and `<vault>/.pi/` state
 * with regular `pi` CLI installations while providing `piframe` extension hooks.
 */

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { ThinkingLevel } from '@earendil-works/pi-agent-core'
import {
  type AssistantMessage,
  getSupportedThinkingLevels,
  type Usage,
  type UserMessage
} from '@earendil-works/pi-ai'
import {
  type AgentSession,
  type AgentSessionEvent,
  createAgentSession,
  DefaultResourceLoader,
  type ExtensionUIContext,
  SessionManager,
  type SettingsManager,
  VERSION as PI_SDK_VERSION
} from '@earendil-works/pi-coding-agent'
import type {
  ChatAttachment,
  ChatBlockResponse,
  ChatQuote,
  ExtensionCommandInfo,
  ExtensionDialogResponse,
  PendingChatBlockRequest,
  PendingExtensionDialog,
  PiBuiltinExtensionId,
  PiBuiltinExtensionStatus,
  PiChatMessage,
  PiCodemodeSettingsPatch,
  PiCodemodeSettingsState,
  PiEnvironmentInfo,
  PiExtensionOverrideState,
  PiLiveState,
  PiMcpAuthFlowEvent,
  PiMcpServerConfigInput,
  PiMcpServerPatch,
  PiMcpState,
  PiModelInfo,
  PiPackageInfo,
  PiPackageProgressEvent,
  PiPackageScope,
  PiQueueMode,
  PiSessionSearchMatch,
  PiSessionStats,
  PiSessionStatus,
  PiSessionSummary,
  PiSkillDescriptor,
  PiStreamEvent,
  PiStreamingBehavior,
  PiThinkingLevel,
  PiToolActivity,
  PiframeExtensionDescriptor,
  SessionClaimResult,
  StagedChatMediaResult,
  ThreadTitleGenerationSettings,
  VoiceDelegationResult,
  VoiceTurnCommit
} from '../../shared/types'
import type { PiframeExtensionManager } from '../extensions/manager'
import { ensurePiAgentPaths } from './agent-dir'
import { normalizeModelModalities, type PiAuthManager } from './auth'
import { createPiBuiltInExtensions } from './builtin-extensions'
import {
  getCodemodeSettings,
  listBuiltinExtensions,
  listDiscoveredSkills,
  setBuiltinExtensionState,
  setExtensionEnabled,
  setSkillEnabled,
  updateCodemodeSettings
} from './builtin-settings'
import {
  discardChatMedia,
  type MediaStagingInput,
  readChatImageContents,
  stageChatMediaEntries,
  stageVaultChatMedia
} from './media-attachments'
import { PiMcpService } from './mcp-service'
import { PiPackageService, resolveHostPath } from './packages'
import { SessionSearchIndex } from './session-search'
import {
  deleteSessionFileOnDisk,
  ensureVaultSessionsDir,
  getVaultSessionsDir,
  readSessionMessagesFromDisk,
  scanVaultSessions,
  summarizeSessionFile
} from './session-store'
import { generateThreadTitle } from './title-generator'
import { evaluateVaultTrust, setVaultTrustDecision } from './trust'
import type { PiImageNormalizer, VaultAccessPort } from './types'

export interface PiframeSessionUiHook {
  readonly apiVersion: 1
  readonly sessionId: string
  requestChatBlock: <T = unknown>(options: {
    requestType: string
    toolCallId?: string
    payload?: unknown
    signal?: AbortSignal
  }) => Promise<{ cancelled?: boolean; value?: T }>
  emit: (extensionId: string, event: string, payload?: unknown) => void
}

export interface PiframeExtensionUIContext extends ExtensionUIContext {
  readonly piframe: PiframeSessionUiHook
}

export type PiThreadTitleGenerator = (input: {
  userMessage: string
  assistantResponse: string
  config: ThreadTitleGenerationSettings
  signal?: AbortSignal
}) => Promise<string | null>

export interface PiSdkServiceOptions {
  authManager: PiAuthManager
  extensionManager: PiframeExtensionManager
  agentDir?: string
  normalizeImage?: PiImageNormalizer
  /** Optional platform URL opener (used by built-in MCP OAuth sign-in). */
  openExternal?: (url: string) => Promise<void> | void
  /** Optional test seam overriding the default Pi ModelRuntime title generator. */
  generateTitle?: PiThreadTitleGenerator
}

export interface PiVoiceContext {
  vaultName: string
  loadedExtensions: string[]
  loadedSkills: string[]
  recentTurns: Array<{ role: 'user' | 'assistant'; text: string }>
  backgroundProvider: string | null
  backgroundModel: string | null
}

interface ActiveVoiceDelegation {
  sessionId: string
  callId: string
  abort: () => Promise<void>
  aborted: boolean
}

const VOICE_DELEGATION_OUTPUT_LIMIT = 1400
const VOICE_RECENT_TURNS_LIMIT = 12
const VOICE_RECENT_CHARS_LIMIT = 8000

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0
  }
}

function clipForVoice(text: string): string {
  return text.length > VOICE_DELEGATION_OUTPUT_LIMIT
    ? `${text.slice(0, VOICE_DELEGATION_OUTPUT_LIMIT - 1)}…`
    : text
}

function previewText(text: string): string | undefined {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  return trimmed.length > 600 ? `${trimmed.slice(0, 600)}…` : trimmed
}

function formatVoiceDelegationPrompt(task: string): string {
  return [
    '[Voice Mode Background Task]',
    'You are executing a background task on behalf of a live voice conversation in piframe.',
    '- Use workspace tools, extensions, and files as needed to complete the task accurately.',
    '- Keep your final answer concise, factual, and easy to summarize in natural speech.',
    '- Do not open multi-step interactive questionnaires; if clarification is needed, state the question concisely in your reply so the voice assistant can ask the user out loud.',
    '',
    `Task: ${task}`
  ].join('\n')
}

interface PendingAutoTitle {
  initialUserMessage: string
  initialFallbackTitle: string
  assistantResponseParts: string[]
  errorMessages: string[]
}

interface PendingDialogHandle {
  pending: PendingExtensionDialog
  resolve: (response: ExtensionDialogResponse) => void
}

interface PendingChatBlockHandle {
  pending: PendingChatBlockRequest
  resolve: (response: ChatBlockResponse) => void
}

interface ManagedSession {
  id: string
  sessionFile: string
  session: AgentSession
  sessionManager: SessionManager
  unsubscribe: () => void
  busy: boolean
  isCompacting: boolean
  activeTools: Map<string, PiToolActivity>
  pendingDialog: PendingDialogHandle | null
  pendingChatBlock: PendingChatBlockHandle | null
  composerEditorText: string
  toolsExpanded: boolean
  title: string
  pendingAutoTitle: PendingAutoTitle | null
  hasAutoTitled: boolean
  userRenamed: boolean
  titleAbortController: AbortController | null
}

const ALL_THINKING_LEVELS: PiThinkingLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asThinkingLevel(value: unknown): PiThinkingLevel {
  return typeof value === 'string' && ALL_THINKING_LEVELS.includes(value as PiThinkingLevel)
    ? (value as PiThinkingLevel)
    : 'medium'
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block)
    } else if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    }
  }
  return parts.join('')
}

function extractThinkingFromContent(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined
  const parts: string[] = []
  for (const block of content) {
    if (isRecord(block) && block.type === 'thinking' && typeof block.thinking === 'string') {
      parts.push(block.thinking)
    }
  }
  const joined = parts.join('\n').trim()
  return joined.length > 0 ? joined : undefined
}

function previewToolResult(result: unknown): string | undefined {
  if (!isRecord(result)) return undefined
  const text = extractTextFromContent(result.content).trim()
  if (!text) return undefined
  return text.length > 600 ? `${text.slice(0, 600)}…` : text
}

function asToolActivityStatus(value: unknown): PiToolActivity['status'] | null {
  if (value === 'running' || value === 'done' || value === 'error' || value === 'blocked') {
    return value
  }
  return null
}

function extractToolCallsFromAssistantMessage(
  raw: Record<string, unknown>,
  timestamp: number,
  activeTools?: ReadonlyMap<string, PiToolActivity>
): PiToolActivity[] {
  const toolCalls: PiToolActivity[] = []
  const seenIds = new Set<string>()
  const defaultStatus: PiToolActivity['status'] =
    raw.stopReason === 'toolUse' ? 'running' : raw.stopReason === 'error' ? 'error' : 'done'

  if (Array.isArray(raw.content)) {
    for (const block of raw.content) {
      if (!isRecord(block)) continue
      if (block.type !== 'toolCall' || typeof block.id !== 'string' || typeof block.name !== 'string') {
        continue
      }
      seenIds.add(block.id)
      const blockArgs = isRecord(block.arguments) ? block.arguments : undefined
      const live = activeTools?.get(block.id)
      if (live) {
        toolCalls.push({
          ...live,
          toolCallId: block.id,
          toolName: live.toolName || block.name,
          ...(live.args ?? blockArgs ? { args: live.args ?? blockArgs } : {})
        })
      } else {
        toolCalls.push({
          toolCallId: block.id,
          toolName: block.name,
          ...(blockArgs ? { args: blockArgs } : {}),
          status: defaultStatus,
          startedAt: timestamp
        })
      }
    }
  }

  if (Array.isArray(raw.toolCalls)) {
    for (const item of raw.toolCalls) {
      if (!isRecord(item)) continue
      if (typeof item.toolCallId !== 'string' || typeof item.toolName !== 'string') continue
      if (seenIds.has(item.toolCallId)) continue
      seenIds.add(item.toolCallId)
      const itemArgs = isRecord(item.args) ? item.args : undefined
      const live = activeTools?.get(item.toolCallId)
      const fallbackStatus = asToolActivityStatus(item.status) ?? defaultStatus
      if (live) {
        toolCalls.push({
          ...live,
          toolCallId: item.toolCallId,
          toolName: live.toolName || item.toolName,
          ...(live.args ?? itemArgs ? { args: live.args ?? itemArgs } : {}),
          ...(live.details !== undefined
            ? { details: live.details }
            : item.details !== undefined
              ? { details: item.details }
              : {}),
          ...(live.outputPreview ?? (typeof item.outputPreview === 'string' ? item.outputPreview : undefined)
            ? {
                outputPreview:
                  live.outputPreview ??
                  (typeof item.outputPreview === 'string' ? item.outputPreview : undefined)
              }
            : {})
        })
      } else {
        toolCalls.push({
          toolCallId: item.toolCallId,
          toolName: item.toolName,
          ...(typeof item.label === 'string' ? { label: item.label } : {}),
          ...(itemArgs ? { args: itemArgs } : {}),
          status: fallbackStatus,
          ...(typeof item.outputPreview === 'string' ? { outputPreview: item.outputPreview } : {}),
          ...(item.details !== undefined ? { details: item.details } : {}),
          ...(typeof item.isError === 'boolean' ? { isError: item.isError } : {}),
          startedAt: typeof item.startedAt === 'number' ? item.startedAt : timestamp,
          ...(typeof item.endedAt === 'number' ? { endedAt: item.endedAt } : {})
        })
      }
    }
  }

  return toolCalls
}

/** Maps a raw live `AgentMessage` into a UI `PiChatMessage`, preserving assistant `toolCalls` and live tool results/details. */
export function mapAgentMessage(
  raw: unknown,
  activeTools?: ReadonlyMap<string, PiToolActivity>
): PiChatMessage | null {
  if (!isRecord(raw) || typeof raw.role !== 'string') return null
  const role = raw.role
  if (role !== 'user' && role !== 'assistant' && role !== 'toolResult' && role !== 'custom') {
    return null
  }
  const timestamp = typeof raw.timestamp === 'number' ? raw.timestamp : Date.now()
  const id = typeof raw.id === 'string' ? raw.id : `live-${role}-${timestamp}-${randomUUID().slice(0, 6)}`
  const text = extractTextFromContent(raw.content)
  const thinking = role === 'assistant' ? extractThinkingFromContent(raw.content) : undefined
  const toolCalls =
    role === 'assistant' ? extractToolCallsFromAssistantMessage(raw, timestamp, activeTools) : []
  const thinkingLevel =
    role === 'assistant' &&
    typeof raw.thinkingLevel === 'string' &&
    ALL_THINKING_LEVELS.includes(raw.thinkingLevel as PiThinkingLevel)
      ? (raw.thinkingLevel as PiThinkingLevel)
      : undefined

  return {
    id,
    role,
    ...(role === 'custom' && typeof raw.customType === 'string'
      ? { customType: raw.customType }
      : {}),
    ...(role === 'custom' && raw.details !== undefined ? { customData: raw.details } : {}),
    text,
    ...(thinking ? { thinking } : {}),
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    ...(typeof raw.provider === 'string' ? { provider: raw.provider } : {}),
    ...(typeof raw.model === 'string' ? { modelId: raw.model } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(typeof raw.stopReason === 'string' ? { stopReason: raw.stopReason } : {}),
    ...(typeof raw.errorMessage === 'string' ? { errorMessage: raw.errorMessage } : {}),
    timestamp
  }
}

export function formatQuotePrefix(quote: ChatQuote): string {
  const headerParts: string[] = []
  const metaLabel = typeof quote.meta?.['label'] === 'string' ? quote.meta['label'].trim() : ''
  const metaContext =
    typeof quote.meta?.['context'] === 'string' ? quote.meta['context'].trim() : ''

  if (quote.filePath) {
    headerParts.push(quote.filePath)
  } else if (quote.source === 'answer') {
    headerParts.push('previous assistant answer')
  } else if (metaLabel) {
    headerParts.push(metaLabel)
  }
  if (typeof quote.lineStart === 'number') {
    headerParts.push(
      typeof quote.lineEnd === 'number' && quote.lineEnd !== quote.lineStart
        ? `lines ${quote.lineStart}-${quote.lineEnd}`
        : `line ${quote.lineStart}`
    )
  }
  const label = headerParts.length > 0 ? `Regarding (${headerParts.join(', ')}):` : 'Regarding:'
  const contextLine = metaContext ? `[Context: ${metaContext}]\n` : ''
  const quotedLines = quote.text
    .trim()
    .split(/\r?\n/u)
    .map((line) => `> ${line}`)
    .join('\n')
  return `${label}\n${contextLine}${quotedLines}\n\n`
}

function deriveTitleFromPrompt(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  if (!cleaned) return 'New chat'
  if (cleaned.length <= 52) return cleaned
  const sliced = cleaned.slice(0, 52)
  const lastSpace = sliced.lastIndexOf(' ')
  return (lastSpace > 20 ? sliced.slice(0, lastSpace) : sliced).trim()
}

function formatAssistantResponseForTitle(pending: PendingAutoTitle): string {
  const text = pending.assistantResponseParts.join('\n\n').trim()
  const err = pending.errorMessages
    .map((msg) => msg.trim())
    .filter(Boolean)
    .join('\n')
  if (text && err) {
    return `${text}\n\n[Model error: ${err}]`
  }
  if (text) return text
  if (err) return `[Model error: ${err}]`
  return '[No assistant response]'
}

export class PiSdkService {
  private readonly vault: VaultAccessPort
  private readonly authManager: PiAuthManager
  private readonly extensionManager: PiframeExtensionManager
  private readonly agentDir: string
  private readonly normalizeImage?: PiImageNormalizer
  private readonly openExternal?: (url: string) => Promise<void> | void
  private readonly generateTitleOverride?: PiThreadTitleGenerator
  private readonly mcpService: PiMcpService

  private packageService: PiPackageService | null = null
  private resourceLoader: DefaultResourceLoader | null = null
  private resourcesReadyPromise: Promise<void> | null = null
  private unsubPkgProgress: (() => void) | null = null

  private readonly sessions = new Map<string, ManagedSession>()
  private readonly sessionLoading = new Map<string, Promise<ManagedSession>>()
  private readonly activeVoiceDelegations = new Map<string, ActiveVoiceDelegation>()
  private readonly searchIndex = new SessionSearchIndex()
  private readonly listeners = new Set<(event: PiStreamEvent) => void>()
  private readonly pkgProgressListeners = new Set<(event: PiPackageProgressEvent) => void>()
  private readonly mcpAuthListeners = new Set<(event: PiMcpAuthFlowEvent) => void>()
  private readonly sessionOwners = new Map<string, number>()
  private readonly windowOwnedSession = new Map<number, string>()
  private readonly viewedSessionByWindow = new Map<number, string | null>()
  private disposed = false

  constructor(vault: VaultAccessPort, options: PiSdkServiceOptions) {
    this.vault = vault
    this.authManager = options.authManager
    this.extensionManager = options.extensionManager
    this.agentDir = ensurePiAgentPaths(options.agentDir).agentDir
    this.normalizeImage = options.normalizeImage
    this.openExternal = options.openExternal
    this.generateTitleOverride = options.generateTitle
    this.mcpService = new PiMcpService({
      agentDir: this.agentDir,
      authManager: this.authManager,
      openExternal: this.openExternal,
      onAuthFlowEvent: (event) => {
        for (const listener of this.mcpAuthListeners) {
          try {
            listener(event)
          } catch {
            // Isolate listener errors.
          }
        }
      }
    })
  }

  onMcpAuthFlowEvent(handler: (event: PiMcpAuthFlowEvent) => void): () => void {
    this.mcpAuthListeners.add(handler)
    return () => {
      this.mcpAuthListeners.delete(handler)
    }
  }

  onEvent(handler: (event: PiStreamEvent) => void): () => void {
    this.listeners.add(handler)
    return () => {
      this.listeners.delete(handler)
    }
  }

  onPackageProgress(handler: (event: PiPackageProgressEvent) => void): () => void {
    this.pkgProgressListeners.add(handler)
    return () => {
      this.pkgProgressListeners.delete(handler)
    }
  }

  private emit(event: PiStreamEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // Isolate listener failures.
      }
    }
  }

  private requireVaultPath(): string {
    const vaultPath = this.vault.getVaultPath()
    if (!vaultPath) {
      throw new Error('No vault is currently open.')
    }
    return vaultPath
  }

  private ensurePackageService(): PiPackageService {
    const cwd = this.vault.getVaultPath() ?? this.agentDir
    if (this.packageService && this.packageService.cwd === cwd) {
      return this.packageService
    }
    this.unsubPkgProgress?.()
    const trust = evaluateVaultTrust(this.vault.getVaultPath(), { piAgentDir: this.agentDir })
    const svc = new PiPackageService({
      cwd,
      agentDir: this.agentDir,
      projectTrusted: trust.state === 'approved'
    })
    this.unsubPkgProgress = svc.onProgress((event) => {
      for (const listener of this.pkgProgressListeners) {
        try {
          listener(event)
        } catch {
          // Isolate listener errors.
        }
      }
    })
    this.packageService = svc
    return svc
  }

  /** Initializes or refreshes `DefaultResourceLoader` and `PiframeExtensionManager`. */
  async ensureResourcesLoaded(forceReload = false): Promise<void> {
    if (forceReload) {
      this.resourcesReadyPromise = null
    }
    if (!this.resourcesReadyPromise) {
      this.resourcesReadyPromise = this.loadResourcesInternal()
    }
    return this.resourcesReadyPromise
  }

  private ensureHostPath(): void {
    const hostPath = resolveHostPath()
    if (hostPath && hostPath !== process.env.PATH) {
      process.env.PATH = hostPath
    }
  }

  private createResourceLoader(
    vaultPath: string,
    settingsManager: SettingsManager
  ): DefaultResourceLoader {
    this.ensureHostPath()
    return new DefaultResourceLoader({
      cwd: vaultPath,
      agentDir: this.agentDir,
      settingsManager,
      packageCommandOutput: 'capture',
      extensionFactories: createPiBuiltInExtensions({
        agentDir: this.agentDir,
        openExternal: this.openExternal
      })
    })
  }

  private async loadResourcesInternal(): Promise<void> {
    const vaultPath = this.vault.getVaultPath()
    const trust = evaluateVaultTrust(vaultPath, { piAgentDir: this.agentDir })
    const projectTrusted = trust.state === 'approved'

    const pkgSvc = this.ensurePackageService()
    pkgSvc.setProjectTrusted(projectTrusted)

    const resolvedPaths = await pkgSvc.resolveResources().catch(() => null)
    const configuredPackages = pkgSvc.listConfiguredPackages()

    const extensions = await this.extensionManager.reload({
      agentDir: this.agentDir,
      vaultPath,
      projectTrusted,
      configuredPackages,
      resolvedPaths
    })

    if (vaultPath) {
      const loader = this.createResourceLoader(vaultPath, pkgSvc.getSettingsManager())
      await loader.reload()
      this.resourceLoader = loader
    } else {
      this.resourceLoader = null
    }

    this.emit({ sessionId: '', type: 'extensions_changed', extensions })
  }

  async getEnvironment(): Promise<PiEnvironmentInfo> {
    await this.ensureResourcesLoaded()
    const vaultPath = this.vault.getVaultPath()
    const trust = evaluateVaultTrust(vaultPath, { piAgentDir: this.agentDir })
    const loader = this.resourceLoader
    const extRes = loader?.getExtensions()
    const skillsRes = loader?.getSkills()
    const promptsRes = loader?.getPrompts()

    const diagnostics: PiEnvironmentInfo['diagnostics'] = []
    for (const err of extRes?.errors ?? []) {
      diagnostics.push({ level: 'error', message: err.error, path: err.path })
    }
    for (const warn of extRes?.warnings ?? []) {
      diagnostics.push({ level: 'warning', message: warn.warning, path: warn.path })
    }
    for (const diag of [...(skillsRes?.diagnostics ?? []), ...(promptsRes?.diagnostics ?? [])]) {
      diagnostics.push({
        level: diag.type === 'collision' ? 'warning' : 'error',
        message: diag.message,
        path: diag.path
      })
    }

    return {
      agentDir: this.agentDir,
      sdkVersion: PI_SDK_VERSION,
      trust,
      loadedExtensionCount:
        extRes?.extensions.filter((extension) => !extension.hidden).length ?? 0,
      loadedSkillCount: skillsRes?.skills.length ?? 0,
      loadedPromptCount: promptsRes?.prompts.length ?? 0,
      diagnostics
    }
  }

  async setVaultTrust(decision: 'approved' | 'denied' | null): Promise<PiEnvironmentInfo> {
    const vaultPath = this.requireVaultPath()
    setVaultTrustDecision(vaultPath, decision, { piAgentDir: this.agentDir })
    return this.reloadResources()
  }

  async reloadResources(): Promise<PiEnvironmentInfo> {
    await this.disposeActiveSessions()
    await this.ensureResourcesLoaded(true)
    const env = await this.getEnvironment()
    this.emit({ sessionId: '', type: 'environment_changed', environment: env })
    return env
  }

  // ===========================================================================
  // Packages & Extensions (Global ~/.pi/agent + Vault-local <vault>/.pi)
  // ===========================================================================

  async listPackages(): Promise<PiPackageInfo[]> {
    const pkgSvc = this.ensurePackageService()
    await pkgSvc.getSettingsManager().reload()
    return pkgSvc.listConfiguredPackages()
  }

  async installPackage(source: string, scope: PiPackageScope): Promise<PiPackageInfo[]> {
    const pkgSvc = this.ensurePackageService()
    if (scope === 'project') {
      const vaultPath = this.requireVaultPath()
      const trust = evaluateVaultTrust(vaultPath, { piAgentDir: this.agentDir })
      if (trust.state === 'not_needed') {
        // Clean vault with no pre-existing untrusted .pi/ resources: installing into
        // "This Vault (.pi/)" explicitly initializes and trusts this vault's .pi/ folder.
        setVaultTrustDecision(vaultPath, 'approved', { piAgentDir: this.agentDir })
        pkgSvc.setProjectTrusted(true)
      }
    }
    const list = await pkgSvc.install(source, scope)
    await this.reloadResources()
    return list
  }

  async removePackage(source: string, scope: PiPackageScope): Promise<PiPackageInfo[]> {
    const pkgSvc = this.ensurePackageService()
    const list = await pkgSvc.remove(source, scope)
    await this.reloadResources()
    return list
  }

  async updatePackages(source?: string): Promise<PiPackageInfo[]> {
    const pkgSvc = this.ensurePackageService()
    const list = await pkgSvc.update(source)
    await this.reloadResources()
    return list
  }

  private ensureVaultTrustForExplicitWrite(scope: PiPackageScope): boolean {
    const vaultPath = this.vault.getVaultPath()
    if (!vaultPath) {
      if (scope === 'project') {
        throw new Error('No vault is currently open.')
      }
      return false
    }
    const trust = evaluateVaultTrust(vaultPath, { piAgentDir: this.agentDir })
    if (scope === 'project' && trust.state === 'not_needed') {
      setVaultTrustDecision(vaultPath, 'approved', { piAgentDir: this.agentDir })
      this.ensurePackageService().setProjectTrusted(true)
      return true
    }
    return trust.state === 'approved'
  }

  // ===========================================================================
  // Built-in Extensions, Extension Enablement & Codemode Settings
  // ===========================================================================

  async listBuiltinExtensions(): Promise<PiBuiltinExtensionStatus[]> {
    await this.ensureResourcesLoaded()
    const pkgSvc = this.ensurePackageService()
    await pkgSvc.getSettingsManager().reload()
    return listBuiltinExtensions(pkgSvc.getSettingsManager(), this.resourceLoader)
  }

  async setBuiltinExtensionState(
    id: PiBuiltinExtensionId,
    scope: PiPackageScope,
    state: PiExtensionOverrideState
  ): Promise<PiBuiltinExtensionStatus[]> {
    this.ensureVaultTrustForExplicitWrite(scope)
    const pkgSvc = this.ensurePackageService()
    await pkgSvc.getSettingsManager().reload()
    await setBuiltinExtensionState(pkgSvc.getSettingsManager(), id, scope, state)
    await this.reloadResources()
    return listBuiltinExtensions(pkgSvc.getSettingsManager(), this.resourceLoader)
  }

  async setExtensionEnabled(
    extensionId: string,
    scope: PiPackageScope,
    enabled: boolean
  ): Promise<PiframeExtensionDescriptor[]> {
    this.ensureVaultTrustForExplicitWrite(scope)
    await this.ensureResourcesLoaded()
    const pkgSvc = this.ensurePackageService()
    await pkgSvc.getSettingsManager().reload()
    const descriptor = this.extensionManager
      .getExtensions()
      .find((ext) => ext.id === extensionId && ext.scope === scope)
    if (!descriptor) {
      throw new Error(`Extension "${extensionId}" not found in ${scope} scope.`)
    }
    const resolvedPaths = await pkgSvc.resolveResources().catch(() => null)
    await setExtensionEnabled({
      settingsManager: pkgSvc.getSettingsManager(),
      descriptor,
      resolvedPaths,
      cwd: pkgSvc.cwd,
      agentDir: this.agentDir,
      enabled
    })
    await this.reloadResources()
    return this.extensionManager.getExtensions()
  }

  async listSkills(): Promise<PiSkillDescriptor[]> {
    await this.ensureResourcesLoaded()
    const pkgSvc = this.ensurePackageService()
    const resolvedPaths = await pkgSvc.resolveResources().catch(() => null)
    const vaultPath = this.vault.getVaultPath()
    const projectTrusted =
      evaluateVaultTrust(vaultPath, { piAgentDir: this.agentDir }).state === 'approved'
    return listDiscoveredSkills(resolvedPaths, projectTrusted)
  }

  async setSkillEnabled(
    filePath: string,
    scope: PiPackageScope,
    enabled: boolean
  ): Promise<PiSkillDescriptor[]> {
    this.ensureVaultTrustForExplicitWrite(scope)
    await this.ensureResourcesLoaded()
    const pkgSvc = this.ensurePackageService()
    await pkgSvc.getSettingsManager().reload()
    const resolvedPaths = await pkgSvc.resolveResources().catch(() => null)
    await setSkillEnabled({
      settingsManager: pkgSvc.getSettingsManager(),
      filePath,
      scope,
      resolvedPaths,
      cwd: pkgSvc.cwd,
      agentDir: this.agentDir,
      enabled
    })
    await this.reloadResources()
    return this.listSkills()
  }

  async getCodemodeSettings(): Promise<PiCodemodeSettingsState> {
    await this.ensureResourcesLoaded()
    const pkgSvc = this.ensurePackageService()
    await pkgSvc.getSettingsManager().reload()
    return getCodemodeSettings(pkgSvc.getSettingsManager(), this.vault.getVaultPath() !== null)
  }

  async updateCodemodeSettings(
    scope: PiPackageScope,
    patch: PiCodemodeSettingsPatch
  ): Promise<PiCodemodeSettingsState> {
    this.ensureVaultTrustForExplicitWrite(scope)
    const pkgSvc = this.ensurePackageService()
    await pkgSvc.getSettingsManager().reload()
    const next = await updateCodemodeSettings({
      settingsManager: pkgSvc.getSettingsManager(),
      agentDir: this.agentDir,
      vaultPath: this.vault.getVaultPath(),
      scope,
      patch
    })
    await this.reloadResources()
    return next
  }

  // ===========================================================================
  // MCP Configuration, On-Demand Inspection & OAuth
  // ===========================================================================

  private async getMcpContext(): Promise<{
    vaultPath: string | null
    projectTrusted: boolean
    builtinMcpEnabled: boolean
    replacedBy?: string
  }> {
    await this.ensureResourcesLoaded()
    const vaultPath = this.vault.getVaultPath()
    const trust = evaluateVaultTrust(vaultPath, { piAgentDir: this.agentDir })
    const pkgSvc = this.ensurePackageService()
    await pkgSvc.getSettingsManager().reload()
    const builtins = listBuiltinExtensions(pkgSvc.getSettingsManager(), this.resourceLoader)
    const mcp = builtins.find((b) => b.id === 'mcp')
    return {
      vaultPath,
      projectTrusted: trust.state === 'approved',
      builtinMcpEnabled: mcp?.effectiveEnabled ?? true,
      ...(mcp?.replacedBy ? { replacedBy: mcp.replacedBy } : {})
    }
  }

  async getMcpState(): Promise<PiMcpState> {
    const context = await this.getMcpContext()
    return this.mcpService.getState(context)
  }

  async probeMcpServers(serverName?: string): Promise<PiMcpState> {
    const context = await this.getMcpContext()
    return this.mcpService.probeServers({ ...context, ...(serverName ? { serverName } : {}) })
  }

  async closeMcpProbes(): Promise<void> {
    await this.mcpService.closeProbes()
  }

  async saveMcpServer(
    name: string,
    scope: PiPackageScope,
    config: PiMcpServerConfigInput,
    previousName?: string
  ): Promise<PiMcpState> {
    const projectTrusted = this.ensureVaultTrustForExplicitWrite(scope)
    this.mcpService.saveServer({
      vaultPath: this.vault.getVaultPath(),
      projectTrusted,
      name,
      scope,
      config,
      previousName
    })
    await this.reloadResources()
    return this.getMcpState()
  }

  async removeMcpServer(name: string, scope: PiPackageScope): Promise<PiMcpState> {
    const projectTrusted = this.ensureVaultTrustForExplicitWrite(scope)
    this.mcpService.removeServer({
      vaultPath: this.vault.getVaultPath(),
      projectTrusted,
      name,
      scope
    })
    await this.reloadResources()
    return this.getMcpState()
  }

  async updateMcpServerPatch(
    name: string,
    patch: PiMcpServerPatch,
    asProjectOverride = false
  ): Promise<PiMcpState> {
    const projectTrusted = asProjectOverride
      ? this.ensureVaultTrustForExplicitWrite('project')
      : evaluateVaultTrust(this.vault.getVaultPath(), { piAgentDir: this.agentDir }).state ===
        'approved'
    this.mcpService.patchServer({
      vaultPath: this.vault.getVaultPath(),
      projectTrusted,
      name,
      patch,
      asProjectOverride
    })
    await this.reloadResources()
    return this.getMcpState()
  }

  async setMcpAutoEnableCodemode(
    scope: PiPackageScope,
    value: boolean | null
  ): Promise<PiMcpState> {
    const projectTrusted = this.ensureVaultTrustForExplicitWrite(scope)
    this.mcpService.setAutoEnableCodemode({
      vaultPath: this.vault.getVaultPath(),
      projectTrusted,
      scope,
      value
    })
    await this.reloadResources()
    return this.getMcpState()
  }

  async startMcpOAuthLogin(serverName: string): Promise<{ flowId: string }> {
    const context = await this.getMcpContext()
    return this.mcpService.startOAuthLogin({
      vaultPath: context.vaultPath,
      projectTrusted: context.projectTrusted,
      serverName
    })
  }

  submitMcpOAuthRedirect(flowId: string, redirectUrl: string): void {
    this.mcpService.submitOAuthRedirect(flowId, redirectUrl)
  }

  cancelMcpOAuthLogin(flowId: string): void {
    this.mcpService.cancelOAuthLogin(flowId)
  }

  async logoutMcpServer(serverName: string): Promise<PiMcpState> {
    const context = await this.getMcpContext()
    this.mcpService.logoutServer({
      vaultPath: context.vaultPath,
      projectTrusted: context.projectTrusted,
      serverName
    })
    await this.reloadResources()
    return this.getMcpState()
  }

  getDiscoveredExtensions(): PiframeExtensionDescriptor[] {
    return this.extensionManager.getExtensions()
  }

  // ===========================================================================
  // Sessions Management
  // ===========================================================================

  async listSessions(): Promise<PiSessionSummary[]> {
    const vaultPath = this.vault.getVaultPath()
    if (!vaultPath) return []

    const storedMeta = this.vault.listSessionMeta()
    const scanned = scanVaultSessions(vaultPath, storedMeta)
    const dbById = new Map(storedMeta.map((m) => [m.id, m]))
    const result: PiSessionSummary[] = []

    for (const disk of scanned) {
      const cached = dbById.get(disk.id)
      const managed = this.sessions.get(disk.id)
      let status: PiSessionStatus = cached?.status === 'unread' ? 'unread' : 'idle'
      if (managed) {
        if (managed.pendingDialog || managed.pendingChatBlock) {
          status = 'awaiting_input'
        } else if (managed.busy || this.hasActiveVoiceDelegation(disk.id)) {
          status = 'working'
        }
      }
      const title =
        managed?.title && managed.title !== 'New chat'
          ? managed.title
          : cached?.title && cached.title !== 'New chat' && disk.title === 'New chat'
            ? cached.title
            : disk.title

      const summary: PiSessionSummary = {
        ...disk,
        title,
        status,
        ownerWindowId: this.sessionOwners.get(disk.id) ?? null
      }
      this.vault.upsertSessionMeta(summary)
      result.push(summary)
    }

    // Include newly created in-memory sessions not yet written with messages.
    for (const managed of this.sessions.values()) {
      if (result.some((item) => item.id === managed.id)) continue
      const cached = dbById.get(managed.id)
      if (cached) {
        result.unshift({
          ...cached,
          status:
            managed.pendingDialog || managed.pendingChatBlock
              ? 'awaiting_input'
              : managed.busy || this.hasActiveVoiceDelegation(managed.id)
                ? 'working'
                : cached.status,
          ownerWindowId: this.sessionOwners.get(managed.id) ?? null
        })
      }
    }

    return result
  }

  getSessionOwner(sessionId: string): number | null {
    return this.sessionOwners.get(sessionId) ?? null
  }

  private isSessionViewed(sessionId: string): boolean {
    for (const viewed of this.viewedSessionByWindow.values()) {
      if (viewed === sessionId) return true
    }
    return false
  }

  private assertSessionAccessible(sessionId: string, windowId?: number): void {
    if (windowId === undefined) return
    const owner = this.sessionOwners.get(sessionId)
    if (owner !== undefined && owner !== windowId) {
      throw new Error('This session is currently open in another window.')
    }
  }

  private emitOwnershipUpdateIfExists(sessionId: string): void {
    if (
      !this.sessions.has(sessionId) &&
      !this.vault.getSessionMeta(sessionId) &&
      !this.resolveSessionFile(sessionId)
    ) {
      return
    }
    const updated = this.refreshSessionSummary(sessionId)
    this.emit({ sessionId, type: 'session_updated', session: updated })
  }

  claimSession(windowId: number, sessionId: string | null): SessionClaimResult {
    const previousId = this.windowOwnedSession.get(windowId) ?? null

    if (sessionId === null) {
      if (previousId) {
        this.windowOwnedSession.delete(windowId)
        if (this.sessionOwners.get(previousId) === windowId) {
          this.sessionOwners.delete(previousId)
          this.emitOwnershipUpdateIfExists(previousId)
        }
      }
      return { claimed: true, ownerWindowId: null }
    }

    const existingOwner = this.sessionOwners.get(sessionId)
    if (existingOwner !== undefined && existingOwner !== windowId) {
      return { claimed: false, ownerWindowId: existingOwner }
    }

    if (previousId && previousId !== sessionId) {
      this.windowOwnedSession.delete(windowId)
      if (this.sessionOwners.get(previousId) === windowId) {
        this.sessionOwners.delete(previousId)
        this.emitOwnershipUpdateIfExists(previousId)
      }
    }

    this.windowOwnedSession.set(windowId, sessionId)
    this.sessionOwners.set(sessionId, windowId)
    if (existingOwner !== windowId) {
      this.emitOwnershipUpdateIfExists(sessionId)
    }
    return { claimed: true, ownerWindowId: windowId }
  }

  releaseWindow(windowId: number): void {
    this.viewedSessionByWindow.delete(windowId)
    this.claimSession(windowId, null)
  }

  async createSession(title?: string, ownerWindowId?: number): Promise<PiSessionSummary> {
    const vaultPath = this.requireVaultPath()
    const sessionsDir = ensureVaultSessionsDir(vaultPath)
    const sessionManager = SessionManager.create(vaultPath, sessionsDir)
    const sessionId = sessionManager.getSessionId()
    const sessionFile = sessionManager.getSessionFile()
    if (!sessionFile) {
      throw new Error('Failed to create persisted session file.')
    }

    const cleanTitle = title?.trim() || 'New chat'
    if (title?.trim()) {
      sessionManager.appendSessionInfo(cleanTitle)
    }

    if (ownerWindowId !== undefined) {
      const previousId = this.windowOwnedSession.get(ownerWindowId)
      if (previousId && previousId !== sessionId) {
        this.windowOwnedSession.delete(ownerWindowId)
        if (this.sessionOwners.get(previousId) === ownerWindowId) {
          this.sessionOwners.delete(previousId)
          this.emitOwnershipUpdateIfExists(previousId)
        }
      }
      this.windowOwnedSession.set(ownerWindowId, sessionId)
      this.sessionOwners.set(sessionId, ownerWindowId)
    }

    const now = Date.now()
    const pkgSvc = this.ensurePackageService()
    const settings = pkgSvc.getSettingsManager()
    const summary: PiSessionSummary = {
      id: sessionId,
      sessionFile,
      title: cleanTitle,
      createdAt: now,
      updatedAt: now,
      lastUserMessageAt: null,
      messageCount: 0,
      provider: settings.getDefaultProvider() ?? null,
      modelId: settings.getDefaultModel() ?? null,
      thinkingLevel: asThinkingLevel(settings.getDefaultThinkingLevel() ?? 'medium'),
      status: 'idle',
      ownerWindowId: ownerWindowId ?? null
    }
    this.vault.upsertSessionMeta(summary)

    const explicitTitle = Boolean(title?.trim())
    await this.openManagedSession(sessionId, sessionFile, sessionManager, cleanTitle, explicitTitle)
    this.emit({ sessionId, type: 'session_updated', session: summary })
    return summary
  }

  async getSessionMessages(sessionId: string): Promise<PiChatMessage[]> {
    const sessionFile = this.resolveSessionFile(sessionId)
    if (!sessionFile || !existsSync(sessionFile)) return []
    return readSessionMessagesFromDisk(sessionFile)
  }

  async deleteSession(sessionId: string, windowId?: number): Promise<void> {
    this.assertSessionAccessible(sessionId, windowId)
    await this.cancelVoiceDelegation(sessionId)
    const managed = this.sessions.get(sessionId)
    if (managed) {
      await this.disposeManagedSession(managed)
    }
    const sessionFile = this.resolveSessionFile(sessionId)
    const vaultPath = this.vault.getVaultPath()
    if (sessionFile && vaultPath) {
      deleteSessionFileOnDisk(vaultPath, sessionFile)
    }
    this.searchIndex.invalidate(sessionId)
    this.vault.deleteSessionMeta(sessionId)
    const owner = this.sessionOwners.get(sessionId)
    if (owner !== undefined) {
      this.sessionOwners.delete(sessionId)
      if (this.windowOwnedSession.get(owner) === sessionId) {
        this.windowOwnedSession.delete(owner)
      }
    }
    for (const [winId, viewedId] of this.viewedSessionByWindow.entries()) {
      if (viewedId === sessionId) {
        this.viewedSessionByWindow.delete(winId)
      }
    }
    this.emit({ sessionId, type: 'session_deleted' })
  }

  async renameSession(sessionId: string, title: string, windowId?: number): Promise<PiSessionSummary> {
    this.assertSessionAccessible(sessionId, windowId)
    const cleanTitle = title.trim() || 'New chat'
    const managed = this.sessions.get(sessionId)
    if (managed) {
      managed.userRenamed = true
      managed.pendingAutoTitle = null
      managed.titleAbortController?.abort()
      managed.titleAbortController = null
      managed.title = cleanTitle
      managed.session.setSessionName(cleanTitle)
    } else {
      const sessionFile = this.resolveSessionFile(sessionId)
      if (sessionFile && existsSync(sessionFile)) {
        const sm = SessionManager.open(sessionFile, getVaultSessionsDir(this.requireVaultPath()))
        sm.appendSessionInfo(cleanTitle)
      }
    }

    const updated = this.refreshSessionSummary(sessionId, { title: cleanTitle })
    this.emit({ sessionId, type: 'session_updated', session: updated })
    return updated
  }

  async searchSessions(query: string): Promise<PiSessionSearchMatch[]> {
    const vaultPath = this.vault.getVaultPath()
    if (!vaultPath) return []
    const sessions = await this.listSessions()
    return this.searchIndex.search(query, sessions)
  }

  async setViewedSession(sessionId: string | null, windowId = 0): Promise<void> {
    if (sessionId === null) {
      this.viewedSessionByWindow.delete(windowId)
      return
    }
    const owner = this.sessionOwners.get(sessionId)
    if (owner !== undefined && owner !== windowId) {
      this.viewedSessionByWindow.delete(windowId)
      return
    }
    this.viewedSessionByWindow.set(windowId, sessionId)
    const cached = this.vault.getSessionMeta(sessionId)
    if (cached && cached.status === 'unread') {
      const updated: PiSessionSummary = {
        ...cached,
        status: 'idle',
        ownerWindowId: this.sessionOwners.get(sessionId) ?? null
      }
      this.vault.upsertSessionMeta(updated)
      this.emit({ sessionId, type: 'session_updated', session: updated })
    }
  }

  // ===========================================================================
  // Chat Media Staging
  // ===========================================================================

  async stageChatMedia(entries: MediaStagingInput[]): Promise<StagedChatMediaResult> {
    const vaultPath = this.requireVaultPath()
    return stageChatMediaEntries(vaultPath, entries)
  }

  async stageVaultChatMedia(relPath: string): Promise<StagedChatMediaResult> {
    const vaultPath = this.requireVaultPath()
    return stageVaultChatMedia(vaultPath, relPath)
  }

  async discardChatMedia(storageName: string): Promise<void> {
    const vaultPath = this.requireVaultPath()
    discardChatMedia(vaultPath, storageName)
  }

  // ===========================================================================
  // Live Messaging, Controls & Extension UI
  // ===========================================================================

  async sendMessage(
    sessionId: string,
    text: string,
    quote?: ChatQuote,
    attachments?: ChatAttachment[],
    streamingBehavior?: PiStreamingBehavior,
    windowId?: number
  ): Promise<void> {
    this.assertSessionAccessible(sessionId, windowId)
    if (windowId !== undefined && !this.sessionOwners.has(sessionId)) {
      this.claimSession(windowId, sessionId)
    }
    const vaultPath = this.requireVaultPath()
    const managed = await this.ensureManagedSession(sessionId)

    const composed = quote ? `${formatQuotePrefix(quote)}${text}` : text
    const images =
      attachments && attachments.length > 0
        ? readChatImageContents(vaultPath, attachments, this.normalizeImage)
        : undefined

    const isInitialTurn =
      !managed.hasAutoTitled &&
      !managed.userRenamed &&
      !managed.pendingAutoTitle &&
      managed.session.messages.length === 0

    if (managed.title === 'New chat' && text.trim().length > 0) {
      const nextTitle = deriveTitleFromPrompt(text)
      managed.title = nextTitle
      managed.session.setSessionName(nextTitle)
    }

    if (isInitialTurn) {
      const initialUserMessage =
        composed.trim() ||
        (attachments && attachments.length > 0
          ? `[Attached ${attachments.length} image${attachments.length === 1 ? '' : 's'}]`
          : '')
      if (initialUserMessage) {
        managed.pendingAutoTitle = {
          initialUserMessage,
          initialFallbackTitle: managed.title,
          assistantResponseParts: [],
          errorMessages: []
        }
      }
    }

    const updated = this.refreshSessionSummary(sessionId, {
      title: managed.title,
      lastUserMessageAt: Date.now(),
      status: 'working'
    })
    this.emit({ sessionId, type: 'session_updated', session: updated })

    // Run prompt asynchronously so IPC returns immediately while stream events flow.
    void managed.session
      .prompt(composed, {
        ...(images && images.length > 0 ? { images } : {}),
        ...(streamingBehavior ? { streamingBehavior } : {})
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)
        this.emit({ sessionId, type: 'error', message })
        this.finalizePendingAutoTitle(managed, message)
      })
  }

  async abort(sessionId: string, windowId?: number): Promise<void> {
    this.assertSessionAccessible(sessionId, windowId)
    const managed = this.sessions.get(sessionId)
    if (!managed) return
    this.cancelPendingPrompts(managed)
    await managed.session.abort()
  }

  async clearQueue(
    sessionId: string,
    windowId?: number
  ): Promise<{ steering: string[]; followUp: string[] }> {
    this.assertSessionAccessible(sessionId, windowId)
    const managed = this.sessions.get(sessionId)
    if (!managed) return { steering: [], followUp: [] }
    const cleared = managed.session.clearQueue()
    this.emit({ sessionId, type: 'queue_update', steering: [], followUp: [] })
    return cleared
  }

  getPendingExtensionDialog(sessionId: string): PendingExtensionDialog | null {
    return this.sessions.get(sessionId)?.pendingDialog?.pending ?? null
  }

  async respondExtensionDialog(
    sessionId: string,
    requestId: string,
    response: ExtensionDialogResponse,
    windowId?: number
  ): Promise<boolean> {
    this.assertSessionAccessible(sessionId, windowId)
    const managed = this.sessions.get(sessionId)
    if (!managed?.pendingDialog || managed.pendingDialog.pending.requestId !== requestId) {
      return false
    }
    const handle = managed.pendingDialog
    managed.pendingDialog = null
    this.emit({ sessionId, type: 'extension_dialog', pending: null })
    handle.resolve(response)
    this.emitSessionStatus(managed)
    return true
  }

  getPendingChatBlockRequest(sessionId: string): PendingChatBlockRequest | null {
    return this.sessions.get(sessionId)?.pendingChatBlock?.pending ?? null
  }

  async respondChatBlockRequest(
    sessionId: string,
    requestId: string,
    response: ChatBlockResponse,
    windowId?: number
  ): Promise<boolean> {
    this.assertSessionAccessible(sessionId, windowId)
    const managed = this.sessions.get(sessionId)
    if (!managed?.pendingChatBlock || managed.pendingChatBlock.pending.requestId !== requestId) {
      return false
    }
    const handle = managed.pendingChatBlock
    managed.pendingChatBlock = null
    this.emit({ sessionId, type: 'extension_chat_block_request', pending: null })
    handle.resolve(response)
    this.emitSessionStatus(managed)
    return true
  }

  async getLiveState(sessionId?: string): Promise<PiLiveState | null> {
    if (!this.vault.getVaultPath()) return null
    if (sessionId) {
      const managed = this.sessions.get(sessionId)
      if (managed) return this.buildLiveState(managed)
    }

    const pkgSvc = this.ensurePackageService()
    const settings = pkgSvc.getSettingsManager()
    const rt = await this.authManager.getRuntime()
    const defProvider = settings.getDefaultProvider()
    const defModelId = settings.getDefaultModel()
    const defModel = defProvider && defModelId ? rt.getModel(defProvider, defModelId) : undefined

    return {
      sessionId: sessionId ?? null,
      sessionFile: sessionId ? this.resolveSessionFile(sessionId) : null,
      model: defModel
        ? {
            provider: defModel.provider,
            id: defModel.id,
            name: defModel.name,
            reasoning: Boolean(defModel.reasoning),
            supportedThinkingLevels: getSupportedThinkingLevels(defModel),
            input: normalizeModelModalities(defModel.input),
            contextWindow: defModel.contextWindow,
            maxTokens: defModel.maxTokens,
            available: rt.hasConfiguredAuth(defModel.provider)
          }
        : null,
      thinkingLevel: asThinkingLevel(settings.getDefaultThinkingLevel() ?? 'medium'),
      availableThinkingLevels: ALL_THINKING_LEVELS,
      isStreaming: false,
      isCompacting: false,
      steeringMode: settings.getSteeringMode(),
      followUpMode: settings.getFollowUpMode(),
      autoCompactionEnabled: settings.getCompactionEnabled(),
      pendingMessageCount: 0
    }
  }

  async listModels(): Promise<PiModelInfo[]> {
    return this.authManager.listModels()
  }

  async setModel(
    sessionId: string,
    provider: string,
    modelId: string,
    windowId?: number
  ): Promise<PiSessionSummary> {
    this.assertSessionAccessible(sessionId, windowId)
    const rt = await this.authManager.getRuntime()
    const model = rt.getModel(provider, modelId)
    if (!model) {
      throw new Error(`Unknown model: ${provider}/${modelId}`)
    }
    const pkgSvc = this.ensurePackageService()
    pkgSvc.getSettingsManager().setDefaultModelAndProvider(provider, modelId)
    await pkgSvc.getSettingsManager().flush()

    const managed = await this.ensureManagedSession(sessionId)
    await managed.session.setModel(model)

    const updated = this.refreshSessionSummary(sessionId, {
      provider: model.provider,
      modelId: model.id
    })
    this.emit({ sessionId, type: 'session_updated', session: updated })
    this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
    return updated
  }

  async setThinkingLevel(
    sessionId: string,
    level: PiThinkingLevel,
    windowId?: number
  ): Promise<PiSessionSummary> {
    this.assertSessionAccessible(sessionId, windowId)
    const pkgSvc = this.ensurePackageService()
    pkgSvc.getSettingsManager().setDefaultThinkingLevel(level as ThinkingLevel)
    await pkgSvc.getSettingsManager().flush()

    const managed = await this.ensureManagedSession(sessionId)
    managed.session.setThinkingLevel(level as ThinkingLevel)

    const updated = this.refreshSessionSummary(sessionId, { thinkingLevel: level })
    this.emit({ sessionId, type: 'session_updated', session: updated })
    this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
    return updated
  }

  async setSteeringMode(
    sessionId: string,
    mode: PiQueueMode,
    windowId?: number
  ): Promise<PiLiveState | null> {
    this.assertSessionAccessible(sessionId, windowId)
    const pkgSvc = this.ensurePackageService()
    pkgSvc.getSettingsManager().setSteeringMode(mode)
    await pkgSvc.getSettingsManager().flush()

    const managed = this.sessions.get(sessionId)
    if (managed) {
      managed.session.setSteeringMode(mode)
      const state = this.buildLiveState(managed)
      this.emit({ sessionId, type: 'state_changed', state })
      return state
    }
    return this.getLiveState(sessionId)
  }

  async setFollowUpMode(
    sessionId: string,
    mode: PiQueueMode,
    windowId?: number
  ): Promise<PiLiveState | null> {
    this.assertSessionAccessible(sessionId, windowId)
    const pkgSvc = this.ensurePackageService()
    pkgSvc.getSettingsManager().setFollowUpMode(mode)
    await pkgSvc.getSettingsManager().flush()

    const managed = this.sessions.get(sessionId)
    if (managed) {
      managed.session.setFollowUpMode(mode)
      const state = this.buildLiveState(managed)
      this.emit({ sessionId, type: 'state_changed', state })
      return state
    }
    return this.getLiveState(sessionId)
  }

  async setAutoCompaction(
    sessionId: string,
    enabled: boolean,
    windowId?: number
  ): Promise<PiLiveState | null> {
    this.assertSessionAccessible(sessionId, windowId)
    const pkgSvc = this.ensurePackageService()
    pkgSvc.getSettingsManager().setCompactionEnabled(enabled)
    await pkgSvc.getSettingsManager().flush()

    const managed = this.sessions.get(sessionId)
    if (managed) {
      managed.session.setAutoCompactionEnabled(enabled)
      const state = this.buildLiveState(managed)
      this.emit({ sessionId, type: 'state_changed', state })
      return state
    }
    return this.getLiveState(sessionId)
  }

  async compact(
    sessionId: string,
    customInstructions?: string,
    windowId?: number
  ): Promise<void> {
    this.assertSessionAccessible(sessionId, windowId)
    const managed = await this.ensureManagedSession(sessionId)
    await managed.session.compact(customInstructions)
    this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
  }

  async listCommands(sessionId?: string): Promise<ExtensionCommandInfo[]> {
    await this.ensureResourcesLoaded()
    const commands: ExtensionCommandInfo[] = []
    const seen = new Set<string>()

    const managed = sessionId ? this.sessions.get(sessionId) : undefined
    const extRunner = managed?.session.extensionRunner
    if (extRunner) {
      for (const cmd of extRunner.getRegisteredCommands()) {
        if (seen.has(cmd.name)) continue
        seen.add(cmd.name)
        commands.push({
          name: cmd.name,
          description: cmd.description,
          source: 'extension',
          scope: cmd.sourceInfo?.scope
        })
      }
    } else if (this.resourceLoader) {
      for (const ext of this.resourceLoader.getExtensions().extensions) {
        for (const [name, cmd] of ext.commands.entries()) {
          if (seen.has(name)) continue
          seen.add(name)
          commands.push({
            name,
            description: cmd.description,
            source: 'extension'
          })
        }
      }
    }

    if (this.resourceLoader) {
      for (const prompt of this.resourceLoader.getPrompts().prompts) {
        if (seen.has(prompt.name)) continue
        seen.add(prompt.name)
        commands.push({
          name: prompt.name,
          description: prompt.description,
          source: 'prompt',
          scope: prompt.sourceInfo?.scope
        })
      }
      for (const skill of this.resourceLoader.getSkills().skills) {
        const name = `skill:${skill.name}`
        if (seen.has(name)) continue
        seen.add(name)
        commands.push({
          name,
          description: skill.description,
          source: 'skill',
          scope: skill.sourceInfo?.scope
        })
      }
    }

    commands.sort((a, b) => a.name.localeCompare(b.name))
    return commands
  }

  // ===========================================================================
  // Voice Mode Coexistence (Context, Ephemeral Child Delegation & Persistence)
  // ===========================================================================

  private hasActiveVoiceDelegation(sessionId: string): boolean {
    for (const delegation of this.activeVoiceDelegations.values()) {
      if (delegation.sessionId === sessionId) return true
    }
    return false
  }

  async getVoiceContext(sessionId: string, windowId?: number): Promise<PiVoiceContext> {
    this.assertSessionAccessible(sessionId, windowId)
    const vaultPath = this.requireVaultPath()
    const managed = await this.ensureManagedSession(sessionId)
    if (managed.busy || managed.session.isStreaming) {
      throw new Error('Wait for the current chat response to finish before starting voice mode.')
    }

    const rawMessages = managed.sessionManager.buildSessionContext().messages
    const extracted: Array<{ role: 'user' | 'assistant'; text: string }> = []
    for (const msg of rawMessages) {
      const raw = msg as unknown as Record<string, unknown>
      if (raw.role !== 'user' && raw.role !== 'assistant') continue
      const text = extractTextFromContent(raw.content).trim()
      if (!text) continue
      extracted.push({ role: raw.role, text })
    }

    const recentTurns: Array<{ role: 'user' | 'assistant'; text: string }> = []
    let remainingChars = VOICE_RECENT_CHARS_LIMIT
    for (
      let i = extracted.length - 1;
      i >= 0 && recentTurns.length < VOICE_RECENT_TURNS_LIMIT && remainingChars > 0;
      i -= 1
    ) {
      const turn = extracted[i]!
      const clipped =
        turn.text.length > remainingChars
          ? `${turn.text.slice(0, remainingChars)}…`
          : turn.text
      remainingChars -= clipped.length
      recentTurns.unshift({ role: turn.role, text: clipped })
    }

    const loadedExtensions = this.extensionManager
      .getExtensions()
      .map((ext) => ext.name || ext.id)
      .filter(Boolean)
    const loadedSkills = (this.resourceLoader?.getSkills().skills ?? [])
      .map((skill) => skill.name)
      .filter(Boolean)

    return {
      vaultName: path.basename(vaultPath) || vaultPath,
      loadedExtensions,
      loadedSkills,
      recentTurns,
      backgroundProvider: managed.session.model?.provider ?? null,
      backgroundModel: managed.session.model?.id ?? null
    }
  }

  async runVoiceDelegation(
    sessionId: string,
    callId: string,
    task: string
  ): Promise<VoiceDelegationResult> {
    const vaultPath = this.requireVaultPath()
    const managed = await this.ensureManagedSession(sessionId)
    await this.ensureResourcesLoaded()

    const pkgSvc = this.ensurePackageService()
    const settingsManager = pkgSvc.getSettingsManager()
    const modelRuntime = await this.authManager.getRuntime()

    const childSessionManager = SessionManager.inMemory(vaultPath)
    const seedMessages = managed.sessionManager.buildSessionContext().messages
    for (const msg of seedMessages) {
      const raw = msg as unknown as { role?: unknown }
      if (
        raw.role === 'user' ||
        raw.role === 'assistant' ||
        raw.role === 'toolResult' ||
        raw.role === 'custom' ||
        raw.role === 'bashExecution'
      ) {
        childSessionManager.appendMessage(
          msg as Parameters<SessionManager['appendMessage']>[0]
        )
      }
    }

    const childResourceLoader = this.createResourceLoader(vaultPath, settingsManager)
    await childResourceLoader.reload()

    const { session: childSession } = await createAgentSession({
      cwd: vaultPath,
      agentDir: this.agentDir,
      modelRuntime,
      model: managed.session.model,
      thinkingLevel: managed.session.thinkingLevel,
      resourceLoader: childResourceLoader,
      sessionManager: childSessionManager,
      settingsManager
    })

    const uiContext = this.createSessionUiContext(managed)
    await childSession.bindExtensions({
      mode: 'rpc',
      uiContext,
      commandContextActions: {
        waitForIdle: async () => {
          await childSession.agent.waitForIdle()
        },
        newSession: async () => ({ cancelled: true }),
        fork: async () => ({ cancelled: true }),
        navigateTree: async () => ({ cancelled: true }),
        switchSession: async () => ({ cancelled: true }),
        reload: async () => {}
      },
      onError: () => {}
    })

    const backgroundProvider =
      childSession.model?.provider ?? managed.session.model?.provider ?? null
    const backgroundModel = childSession.model?.id ?? managed.session.model?.id ?? null

    const outerStartedAt = Date.now()
    const outerLabel = backgroundModel ? `Background agent · ${backgroundModel}` : 'Background agent'
    const outerTool: PiToolActivity = {
      toolCallId: callId,
      toolName: 'delegate_to_agent',
      label: outerLabel,
      args: { task },
      status: 'running',
      startedAt: outerStartedAt
    }
    this.emit({ sessionId, type: 'tool_start', activity: outerTool })

    const childActiveTools = new Map<string, PiToolActivity>()
    const childTools: PiToolActivity[] = []

    const unsubChild = childSession.subscribe((event: AgentSessionEvent) => {
      switch (event.type) {
        case 'tool_execution_start': {
          const activity: PiToolActivity = {
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            args: isRecord(event.args) ? event.args : undefined,
            status: 'running',
            startedAt: Date.now()
          }
          childActiveTools.set(event.toolCallId, activity)
          this.emit({ sessionId, type: 'tool_start', activity })
          break
        }
        case 'tool_execution_update': {
          const current = childActiveTools.get(event.toolCallId)
          const updated: PiToolActivity = {
            ...(current ?? {
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              status: 'running' as const,
              startedAt: Date.now()
            }),
            outputPreview: previewToolResult(event.partialResult) ?? current?.outputPreview,
            details: isRecord(event.partialResult) ? event.partialResult.details : current?.details
          }
          childActiveTools.set(event.toolCallId, updated)
          this.emit({ sessionId, type: 'tool_update', activity: updated })
          break
        }
        case 'tool_execution_end': {
          const current = childActiveTools.get(event.toolCallId)
          const ended: PiToolActivity = {
            ...(current ?? {
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              startedAt: Date.now()
            }),
            status: event.isError ? 'error' : 'done',
            isError: Boolean(event.isError),
            outputPreview: previewToolResult(event.result) ?? current?.outputPreview,
            details: isRecord(event.result) ? event.result.details : current?.details,
            endedAt: Date.now()
          }
          childActiveTools.delete(event.toolCallId)
          childTools.push(ended)
          this.emit({ sessionId, type: 'tool_end', activity: ended })
          break
        }
        default:
          break
      }
    })

    const delegationKey = `${sessionId}:${callId}`
    const handle: ActiveVoiceDelegation = {
      sessionId,
      callId,
      abort: () => childSession.abort(),
      aborted: false
    }
    this.activeVoiceDelegations.set(delegationKey, handle)
    this.emitSessionStatus(managed)

    try {
      await childSession.prompt(formatVoiceDelegationPrompt(task), {
        expandPromptTemplates: false
      })

      const lastMsg = [...childSession.state.messages]
        .reverse()
        .find((m) => (m as { role?: unknown }).role === 'assistant') as
        | { stopReason?: string; errorMessage?: string }
        | undefined
      const fullOutput = (childSession.getLastAssistantText() ?? '').trim()

      if (handle.aborted || lastMsg?.stopReason === 'aborted') {
        const error = 'Background task was cancelled.'
        this.emit({
          sessionId,
          type: 'tool_end',
          activity: {
            ...outerTool,
            status: 'error',
            isError: true,
            outputPreview: error,
            endedAt: Date.now(),
            childTools
          }
        })
        return {
          ok: false,
          cancelled: true,
          outputForVoice: error,
          fullOutput,
          childTools,
          backgroundProvider,
          backgroundModel,
          error
        }
      }

      if (lastMsg?.stopReason === 'error') {
        const error = lastMsg.errorMessage || 'Background agent failed to complete the task.'
        this.emit({
          sessionId,
          type: 'tool_end',
          activity: {
            ...outerTool,
            status: 'error',
            isError: true,
            outputPreview: previewText(error),
            endedAt: Date.now(),
            childTools
          }
        })
        return {
          ok: false,
          outputForVoice: clipForVoice(error),
          fullOutput: fullOutput || error,
          childTools,
          backgroundProvider,
          backgroundModel,
          error
        }
      }

      const outputForVoice = fullOutput ? clipForVoice(fullOutput) : 'Done.'
      this.emit({
        sessionId,
        type: 'tool_end',
        activity: {
          ...outerTool,
          status: 'done',
          isError: false,
          outputPreview: previewText(fullOutput || outputForVoice),
          endedAt: Date.now(),
          childTools
        }
      })

      return {
        ok: true,
        outputForVoice,
        fullOutput: fullOutput || outputForVoice,
        childTools,
        backgroundProvider,
        backgroundModel
      }
    } catch (err: unknown) {
      const error = handle.aborted
        ? 'Background task was cancelled.'
        : err instanceof Error
          ? err.message
          : String(err)
      this.emit({
        sessionId,
        type: 'tool_end',
        activity: {
          ...outerTool,
          status: 'error',
          isError: true,
          outputPreview: previewText(error),
          endedAt: Date.now(),
          childTools
        }
      })
      return {
        ok: false,
        ...(handle.aborted ? { cancelled: true } : {}),
        outputForVoice: clipForVoice(error),
        fullOutput: error,
        childTools,
        backgroundProvider,
        backgroundModel,
        error
      }
    } finally {
      if (this.activeVoiceDelegations.get(delegationKey) === handle) {
        this.activeVoiceDelegations.delete(delegationKey)
      }
      this.cancelPendingPrompts(managed)
      this.emitSessionStatus(managed)
      unsubChild()
      await this.shutdownAndDisposeSession(childSession)
    }
  }

  async cancelVoiceDelegation(sessionId: string, callId?: string): Promise<void> {
    const targets: ActiveVoiceDelegation[] = []
    if (callId) {
      const target = this.activeVoiceDelegations.get(`${sessionId}:${callId}`)
      if (target) targets.push(target)
    } else {
      for (const delegation of this.activeVoiceDelegations.values()) {
        if (delegation.sessionId === sessionId) {
          targets.push(delegation)
        }
      }
    }

    for (const target of targets) {
      target.aborted = true
      try {
        await target.abort()
      } catch {
        // Ignore abort errors during cancellation.
      }
    }
  }

  /**
   * Commits a settled voice turn to the active Pi session's SessionManager without injecting
   * undeclared `toolCall` entries or mutating the session's active chat model.
   */
  async commitVoiceTurn(sessionId: string, turn: VoiceTurnCommit): Promise<PiChatMessage[]> {
    const managed = await this.ensureManagedSession(sessionId)
    const hadPriorMessages = managed.sessionManager
      .getBranch()
      .some((entry) => entry.type === 'message')

    const baseTs =
      typeof turn.timestamp === 'number' && Number.isFinite(turn.timestamp)
        ? turn.timestamp
        : Date.now()
    const userText = turn.userText.trim()
    const assistantText = turn.assistantText.trim()
    const preambleText = turn.preambleText?.trim() || ''
    const provider = turn.voiceProvider.trim() || 'openai'
    const model = turn.voiceModel.trim() || 'gpt-live-1.2'
    const api = provider === 'openai' ? 'openai-live' : `${provider}-live`

    if (!userText && !preambleText && !assistantText && !turn.delegation) {
      return this.getSessionMessages(sessionId)
    }

    let offset = 0
    if (userText) {
      const userMsg: UserMessage = {
        role: 'user',
        content: userText,
        timestamp: baseTs + offset++
      }
      managed.sessionManager.appendMessage(userMsg)
    }

    if (turn.delegation) {
      const delegationResultText =
        turn.delegation.result.fullOutput ||
        turn.delegation.result.outputForVoice ||
        turn.delegation.result.error ||
        ''
      const contextSummary = [
        `[Background agent delegated during voice conversation]`,
        `Task: ${turn.delegation.task}`,
        delegationResultText ? `Result:\n${delegationResultText}` : ''
      ]
        .filter(Boolean)
        .join('\n')

      // Hidden context-bearing entry so subsequent text/voice turns see what Pi did,
      // without declaring a synthetic `delegate_to_agent` toolCall in LLM history.
      managed.sessionManager.appendCustomMessageEntry(
        'piframe.voice-delegation',
        contextSummary,
        false,
        {
          callId: turn.delegation.callId,
          ok: turn.delegation.result.ok,
          backgroundProvider: turn.delegation.result.backgroundProvider,
          backgroundModel: turn.delegation.result.backgroundModel
        }
      )

      // Non-LLM UI display entry hydrated by session-store.ts for ToolActivityCard + childTools.
      managed.sessionManager.appendCustomEntry('piframe.voice-turn', {
        voiceProvider: provider,
        voiceModel: model,
        ...(preambleText ? { preambleText } : {}),
        delegation: {
          callId: turn.delegation.callId,
          task: turn.delegation.task,
          ok: turn.delegation.result.ok,
          outputPreview: previewText(delegationResultText),
          backgroundProvider: turn.delegation.result.backgroundProvider,
          backgroundModel: turn.delegation.result.backgroundModel,
          childTools: turn.delegation.result.childTools,
          timestamp: baseTs + offset
        }
      })
    }

    const finalReplyText =
      assistantText ||
      preambleText ||
      turn.delegation?.result.outputForVoice ||
      turn.delegation?.result.error ||
      ''
    const composedAssistantText =
      !turn.delegation && preambleText && assistantText && preambleText !== assistantText
        ? `${preambleText}\n\n${assistantText}`
        : finalReplyText

    if (composedAssistantText) {
      const replyMsg: AssistantMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: composedAssistantText }],
        api,
        provider,
        model,
        usage: ZERO_USAGE,
        stopReason: 'stop',
        timestamp: baseTs + offset++
      }
      managed.sessionManager.appendMessage(replyMsg)
    }

    // Sync in-memory AgentSession context from SessionManager so follow-up text/voice turns see these messages.
    managed.session.refreshContext()

    const isInitialTurn =
      !hadPriorMessages && !managed.hasAutoTitled && !managed.userRenamed && userText.length > 0
    if (managed.title === 'New chat' && userText.length > 0) {
      const nextTitle = deriveTitleFromPrompt(userText)
      managed.title = nextTitle
      managed.session.setSessionName(nextTitle)
    }

    if (isInitialTurn) {
      managed.pendingAutoTitle = {
        initialUserMessage: userText,
        initialFallbackTitle: managed.title,
        assistantResponseParts: composedAssistantText ? [composedAssistantText] : [],
        errorMessages: []
      }
      this.finalizePendingAutoTitle(managed)
    }

    const unread = !this.isSessionViewed(sessionId) ? 'unread' : 'idle'
    const updated = this.refreshSessionSummary(sessionId, {
      title: managed.title,
      ...(userText ? { lastUserMessageAt: baseTs } : {}),
      status: unread
    })
    this.emit({ sessionId, type: 'session_updated', session: updated })
    this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })

    return this.getSessionMessages(sessionId)
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.sessionOwners.clear()
    this.windowOwnedSession.clear()
    this.viewedSessionByWindow.clear()
    for (const delegation of [...this.activeVoiceDelegations.values()]) {
      delegation.aborted = true
      await delegation.abort().catch(() => undefined)
    }
    this.activeVoiceDelegations.clear()
    this.unsubPkgProgress?.()
    this.unsubPkgProgress = null
    this.mcpAuthListeners.clear()
    await this.mcpService.dispose()
    await this.disposeActiveSessions()
    this.resourceLoader = null
    this.packageService = null
    this.resourcesReadyPromise = null
  }

  // ===========================================================================
  // Internals: AgentSession creation, UIContext binding & event mapping
  // ===========================================================================

  private resolveSessionFile(sessionId: string): string | null {
    const managed = this.sessions.get(sessionId)
    if (managed) return managed.sessionFile
    const meta = this.vault.getSessionMeta(sessionId)
    if (meta?.sessionFile) return meta.sessionFile
    const vaultPath = this.vault.getVaultPath()
    if (!vaultPath) return null
    const found = scanVaultSessions(vaultPath, this.vault.listSessionMeta()).find(
      (s) => s.id === sessionId
    )
    return found?.sessionFile ?? null
  }

  private async ensureManagedSession(sessionId: string): Promise<ManagedSession> {
    const existing = this.sessions.get(sessionId)
    if (existing) return existing

    const inflight = this.sessionLoading.get(sessionId)
    if (inflight) return inflight

    const promise = (async () => {
      const vaultPath = this.requireVaultPath()
      const sessionsDir = ensureVaultSessionsDir(vaultPath)
      const sessionFile = this.resolveSessionFile(sessionId)
      const sessionManager =
        sessionFile && existsSync(sessionFile)
          ? SessionManager.open(sessionFile, sessionsDir)
          : SessionManager.create(vaultPath, sessionsDir)
      const resolvedFile = sessionManager.getSessionFile()
      if (!resolvedFile) {
        throw new Error('Session manager did not produce a session file.')
      }
      const existingMeta = this.vault.getSessionMeta(sessionId)
      return this.openManagedSession(
        sessionId,
        resolvedFile,
        sessionManager,
        existingMeta?.title ?? 'New chat'
      )
    })()

    this.sessionLoading.set(sessionId, promise)
    try {
      return await promise
    } finally {
      this.sessionLoading.delete(sessionId)
    }
  }

  private async openManagedSession(
    sessionId: string,
    sessionFile: string,
    sessionManager: SessionManager,
    title: string,
    explicitTitle = false
  ): Promise<ManagedSession> {
    await this.ensureResourcesLoaded()
    const vaultPath = this.requireVaultPath()
    const pkgSvc = this.ensurePackageService()
    const settingsManager = pkgSvc.getSettingsManager()
    const modelRuntime = await this.authManager.getRuntime()

    const sessionResourceLoader = this.createResourceLoader(vaultPath, settingsManager)
    await sessionResourceLoader.reload()

    const { session } = await createAgentSession({
      cwd: vaultPath,
      agentDir: this.agentDir,
      modelRuntime,
      resourceLoader: sessionResourceLoader,
      sessionManager,
      settingsManager
    })

    const hasPriorMessages = session.messages.length > 0

    const managed: ManagedSession = {
      id: sessionId,
      sessionFile,
      session,
      sessionManager,
      unsubscribe: () => {},
      busy: false,
      isCompacting: false,
      activeTools: new Map(),
      pendingDialog: null,
      pendingChatBlock: null,
      composerEditorText: '',
      toolsExpanded: false,
      title,
      pendingAutoTitle: null,
      hasAutoTitled: hasPriorMessages,
      userRenamed: explicitTitle,
      titleAbortController: null
    }

    const uiContext = this.createSessionUiContext(managed)

    await session.bindExtensions({
      mode: 'rpc',
      uiContext,
      commandContextActions: {
        waitForIdle: async () => {
          await session.agent.waitForIdle()
        },
        newSession: async () => {
          await this.createSession()
          return { cancelled: false }
        },
        fork: async () => ({ cancelled: true }),
        navigateTree: async () => ({ cancelled: true }),
        switchSession: async () => ({ cancelled: true }),
        reload: async () => {
          await this.reloadResources()
        }
      },
      onError: (err) => {
        this.emit({
          sessionId,
          type: 'extension_notify',
          notification: {
            id: randomUUID(),
            message: `Extension error (${err.extensionPath}): ${err.error}`,
            level: 'error',
            timestamp: Date.now()
          }
        })
      }
    })

    managed.unsubscribe = session.subscribe((event) => {
      this.handleAgentEvent(managed, event)
    })

    this.sessions.set(sessionId, managed)
    this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
    return managed
  }

  private createSessionUiContext(managed: ManagedSession): PiframeExtensionUIContext {
    const sessionId = managed.id

    const requestDialog = (
      pending: Omit<PendingExtensionDialog, 'requestId' | 'sessionId'>,
      signal?: AbortSignal
    ): Promise<ExtensionDialogResponse> => {
      if (signal?.aborted) {
        return Promise.resolve({ cancelled: true })
      }
      return new Promise<ExtensionDialogResponse>((resolve) => {
        const requestId = randomUUID()
        const full: PendingExtensionDialog = { ...pending, requestId, sessionId }
        const onAbort = (): void => {
          if (managed.pendingDialog?.pending.requestId === requestId) {
            managed.pendingDialog = null
            this.emit({ sessionId, type: 'extension_dialog', pending: null })
            this.emitSessionStatus(managed)
          }
          resolve({ cancelled: true })
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        managed.pendingDialog = {
          pending: full,
          resolve: (res) => {
            signal?.removeEventListener('abort', onAbort)
            resolve(res)
          }
        }
        this.emit({ sessionId, type: 'extension_dialog', pending: full })
        this.emitSessionStatus(managed)
      })
    }

    const piframeHook: PiframeSessionUiHook = {
      apiVersion: 1,
      sessionId,
      requestChatBlock: async <T = unknown>(options: {
        requestType: string
        toolCallId?: string
        payload?: unknown
        signal?: AbortSignal
      }): Promise<{ cancelled?: boolean; value?: T }> => {
        if (options.signal?.aborted) {
          return { cancelled: true }
        }
        return new Promise<{ cancelled?: boolean; value?: T }>((resolve) => {
          const requestId = randomUUID()
          const full: PendingChatBlockRequest = {
            requestId,
            sessionId,
            requestType: options.requestType,
            ...(options.toolCallId ? { toolCallId: options.toolCallId } : {}),
            payload: options.payload ?? null
          }
          const onAbort = (): void => {
            if (managed.pendingChatBlock?.pending.requestId === requestId) {
              managed.pendingChatBlock = null
              this.emit({ sessionId, type: 'extension_chat_block_request', pending: null })
              this.emitSessionStatus(managed)
            }
            resolve({ cancelled: true })
          }
          options.signal?.addEventListener('abort', onAbort, { once: true })
          managed.pendingChatBlock = {
            pending: full,
            resolve: (res) => {
              options.signal?.removeEventListener('abort', onAbort)
              resolve(res as { cancelled?: boolean; value?: T })
            }
          }
          this.emit({ sessionId, type: 'extension_chat_block_request', pending: full })
          this.emitSessionStatus(managed)
        })
      },
      emit: (extensionId, event, payload) => {
        globalThis.__PIFRAME__?.emit(extensionId, event, payload)
      }
    }

    return {
      select: async (title, options, opts) => {
        const res = await requestDialog(
          { kind: 'select', title, options, timeoutMs: opts?.timeout },
          opts?.signal
        )
        return res.cancelled ? undefined : res.value
      },
      confirm: async (title, message, opts) => {
        const res = await requestDialog(
          { kind: 'confirm', title, message, timeoutMs: opts?.timeout },
          opts?.signal
        )
        return Boolean(!res.cancelled && res.confirmed)
      },
      input: async (title, placeholder, opts) => {
        const res = await requestDialog(
          { kind: 'input', title, placeholder, timeoutMs: opts?.timeout },
          opts?.signal
        )
        return res.cancelled ? undefined : res.value
      },
      editor: async (title, prefill) => {
        const res = await requestDialog({ kind: 'editor', title, prefill })
        return res.cancelled ? undefined : res.value
      },
      notify: (message, type) => {
        this.emit({
          sessionId,
          type: 'extension_notify',
          notification: {
            id: randomUUID(),
            message,
            level: type ?? 'info',
            timestamp: Date.now()
          }
        })
      },
      onTerminalInput: () => () => {},
      setStatus: (key, text) => {
        this.emit({
          sessionId,
          type: 'extension_ui_state',
          patch: { statuses: { [key]: text ?? null } }
        })
      },
      setWorkingMessage: () => {},
      setWorkingVisible: () => {},
      setWorkingIndicator: () => {},
      setHiddenThinkingLabel: () => {},
      setWidget: (key, content, options) => {
        if (content === undefined) {
          this.emit({
            sessionId,
            type: 'extension_ui_state',
            patch: { widgets: { [key]: null } }
          })
          return
        }
        if (Array.isArray(content)) {
          this.emit({
            sessionId,
            type: 'extension_ui_state',
            patch: {
              widgets: {
                [key]: { lines: content, placement: options?.placement }
              }
            }
          })
        }
      },
      setFooter: () => {},
      setHeader: () => {},
      setTitle: (nextTitle) => {
        this.emit({
          sessionId,
          type: 'extension_ui_state',
          patch: { title: nextTitle }
        })
      },
      custom: async () => undefined as never,
      pasteToEditor: (text) => {
        managed.composerEditorText = text
        this.emit({
          sessionId,
          type: 'extension_ui_state',
          patch: { editorText: text }
        })
      },
      setEditorText: (text) => {
        managed.composerEditorText = text
        this.emit({
          sessionId,
          type: 'extension_ui_state',
          patch: { editorText: text }
        })
      },
      getEditorText: () => managed.composerEditorText,
      addAutocompleteProvider: () => {},
      setEditorComponent: () => {},
      getEditorComponent: () => undefined,
      theme: {} as ExtensionUIContext['theme'],
      getAllThemes: () => [],
      getTheme: () => undefined,
      setTheme: () => ({
        success: false,
        error: 'TUI themes are not supported in piframe.'
      }),
      getToolsExpanded: () => managed.toolsExpanded,
      setToolsExpanded: (expanded) => {
        managed.toolsExpanded = expanded
      },
      piframe: piframeHook
    }
  }

  private handleAgentEvent(managed: ManagedSession, event: AgentSessionEvent): void {
    const sessionId = managed.id

    switch (event.type) {
      case 'agent_start': {
        managed.busy = true
        managed.activeTools.clear()
        this.emit({ sessionId, type: 'agent_start' })
        this.emitSessionStatus(managed)
        this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
        break
      }

      case 'agent_end': {
        managed.busy = false
        this.cancelPendingPrompts(managed)
        this.emit({ sessionId, type: 'agent_end' })
        const unread = !this.isSessionViewed(sessionId) ? 'unread' : 'idle'
        const updated = this.refreshSessionSummary(sessionId, { status: unread })
        this.emit({ sessionId, type: 'session_updated', session: updated })
        this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
        this.finalizePendingAutoTitle(managed)
        break
      }

      case 'message_start': {
        const mapped = this.mapAgentMessage(event.message, managed.activeTools)
        if (mapped) {
          this.emit({ sessionId, type: 'message_start', message: mapped })
        }
        break
      }

      case 'message_update': {
        const sub = event.assistantMessageEvent
        if (sub.type === 'text_delta') {
          this.emit({ sessionId, type: 'text_delta', delta: sub.delta })
        } else if (sub.type === 'thinking_delta') {
          this.emit({ sessionId, type: 'thinking_delta', delta: sub.delta })
        }
        break
      }

      case 'message_end': {
        if (
          isRecord(event.message) &&
          event.message.role === 'toolResult' &&
          typeof event.message.toolCallId === 'string'
        ) {
          const toolCallId = event.message.toolCallId
          const prev = managed.activeTools.get(toolCallId)
          const isError = Boolean(event.message.isError)
          const now =
            typeof event.message.timestamp === 'number' ? event.message.timestamp : Date.now()
          const nextActivity: PiToolActivity = {
            toolCallId,
            toolName:
              typeof event.message.toolName === 'string'
                ? event.message.toolName
                : prev?.toolName ?? '',
            args: prev?.args,
            status: isError ? 'error' : 'done',
            isError,
            outputPreview: previewToolResult(event.message) ?? prev?.outputPreview,
            details:
              event.message.details !== undefined ? event.message.details : prev?.details,
            startedAt: prev?.startedAt ?? now,
            endedAt: prev?.endedAt ?? now
          }
          managed.activeTools.set(toolCallId, nextActivity)
          if (
            !prev ||
            prev.status === 'running' ||
            (event.message.details !== undefined && prev.details !== event.message.details)
          ) {
            this.emit({ sessionId, type: 'tool_end', activity: nextActivity })
          }
        }
        const mapped = this.mapAgentMessage(event.message, managed.activeTools)
        if (mapped) {
          if (managed.pendingAutoTitle && mapped.role === 'assistant') {
            if (mapped.text.trim().length > 0) {
              managed.pendingAutoTitle.assistantResponseParts.push(mapped.text)
            }
            if (mapped.errorMessage && mapped.errorMessage.trim().length > 0) {
              managed.pendingAutoTitle.errorMessages.push(mapped.errorMessage)
            }
          }
          this.emit({ sessionId, type: 'message_end', message: mapped })
        }
        break
      }

      case 'tool_execution_start': {
        const activity: PiToolActivity = {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: isRecord(event.args) ? event.args : undefined,
          status: 'running',
          startedAt: Date.now()
        }
        managed.activeTools.set(event.toolCallId, activity)
        this.emit({ sessionId, type: 'tool_start', activity })
        break
      }

      case 'tool_execution_update': {
        const prev = managed.activeTools.get(event.toolCallId)
        const activity: PiToolActivity = {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: prev?.args ?? (isRecord(event.args) ? event.args : undefined),
          status: 'running',
          outputPreview: previewToolResult(event.partialResult) ?? prev?.outputPreview,
          details: isRecord(event.partialResult) ? event.partialResult.details : prev?.details,
          startedAt: prev?.startedAt ?? Date.now()
        }
        managed.activeTools.set(event.toolCallId, activity)
        this.emit({ sessionId, type: 'tool_update', activity })
        break
      }

      case 'tool_execution_end': {
        const prev = managed.activeTools.get(event.toolCallId)
        const activity: PiToolActivity = {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: prev?.args,
          status: event.isError ? 'error' : 'done',
          isError: Boolean(event.isError),
          outputPreview: previewToolResult(event.result) ?? prev?.outputPreview,
          details: isRecord(event.result) ? event.result.details : prev?.details,
          startedAt: prev?.startedAt ?? Date.now(),
          endedAt: Date.now()
        }
        managed.activeTools.set(event.toolCallId, activity)
        this.emit({ sessionId, type: 'tool_end', activity })
        break
      }

      case 'queue_update': {
        this.emit({
          sessionId,
          type: 'queue_update',
          steering: [...event.steering],
          followUp: [...event.followUp]
        })
        break
      }

      case 'compaction_start': {
        managed.isCompacting = true
        this.emit({ sessionId, type: 'compaction_start', reason: event.reason })
        this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
        break
      }

      case 'compaction_end': {
        managed.isCompacting = false
        this.emit({
          sessionId,
          type: 'compaction_end',
          aborted: event.aborted,
          errorMessage: event.errorMessage
        })
        this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
        break
      }

      case 'session_info_changed': {
        if (event.name) {
          managed.title = event.name
          const updated = this.refreshSessionSummary(sessionId, { title: event.name })
          this.emit({ sessionId, type: 'session_updated', session: updated })
        }
        break
      }

      case 'thinking_level_changed': {
        const level = asThinkingLevel(event.level)
        const updated = this.refreshSessionSummary(sessionId, { thinkingLevel: level })
        this.emit({ sessionId, type: 'session_updated', session: updated })
        this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
        break
      }

      default:
        break
    }
  }

  private mapAgentMessage(
    raw: unknown,
    activeTools?: ReadonlyMap<string, PiToolActivity>
  ): PiChatMessage | null {
    return mapAgentMessage(raw, activeTools)
  }

  private buildLiveState(managed: ManagedSession): PiLiveState {
    const s = managed.session
    const m = s.model
    const rawStats = s.getSessionStats()
    const ctxUsage = s.getContextUsage()
    const stats: PiSessionStats = {
      userMessages: rawStats.userMessages,
      assistantMessages: rawStats.assistantMessages,
      toolCalls: rawStats.toolCalls,
      totalMessages: rawStats.totalMessages,
      tokens: {
        input: rawStats.tokens.input,
        output: rawStats.tokens.output,
        cacheRead: rawStats.tokens.cacheRead,
        cacheWrite: rawStats.tokens.cacheWrite,
        total: rawStats.tokens.total
      },
      cost: rawStats.cost,
      ...(ctxUsage
        ? {
            contextUsage: {
              tokens: ctxUsage.tokens,
              contextWindow: ctxUsage.contextWindow,
              percent: ctxUsage.percent
            }
          }
        : {})
    }

    return {
      sessionId: managed.id,
      sessionFile: managed.sessionFile,
      sessionName: managed.title,
      model: m
        ? {
            provider: m.provider,
            id: m.id,
            name: m.name,
            reasoning: Boolean(m.reasoning),
            supportedThinkingLevels: getSupportedThinkingLevels(m),
            input: normalizeModelModalities(m.input),
            contextWindow: m.contextWindow,
            maxTokens: m.maxTokens,
            available: true
          }
        : null,
      thinkingLevel: asThinkingLevel(s.thinkingLevel),
      availableThinkingLevels: s.getAvailableThinkingLevels().map((lvl) => asThinkingLevel(lvl)),
      isStreaming: managed.busy || s.isStreaming,
      isCompacting: managed.isCompacting,
      steeringMode: s.steeringMode,
      followUpMode: s.followUpMode,
      autoCompactionEnabled: s.autoCompactionEnabled,
      pendingMessageCount: s.pendingMessageCount,
      stats
    }
  }

  private refreshSessionSummary(
    sessionId: string,
    overrides: Partial<PiSessionSummary> = {}
  ): PiSessionSummary {
    const managed = this.sessions.get(sessionId)
    const sessionFile = this.resolveSessionFile(sessionId)
    const cached = this.vault.getSessionMeta(sessionId)
    const disk =
      sessionFile && existsSync(sessionFile)
        ? summarizeSessionFile(sessionFile, cached ?? undefined)
        : null
    const now = Date.now()

    const base: PiSessionSummary = disk ??
      cached ?? {
        id: sessionId,
        sessionFile: sessionFile ?? '',
        title: managed?.title ?? 'New chat',
        createdAt: now,
        updatedAt: now,
        lastUserMessageAt: null,
        messageCount: 0,
        provider: managed?.session.model?.provider ?? null,
        modelId: managed?.session.model?.id ?? null,
        thinkingLevel: asThinkingLevel(managed?.session.thinkingLevel ?? 'medium'),
        status: 'idle'
      }

    const merged: PiSessionSummary = {
      ...base,
      ...overrides,
      updatedAt: now,
      ownerWindowId: this.sessionOwners.get(sessionId) ?? null
    }
    this.vault.upsertSessionMeta(merged)
    return merged
  }

  private emitSessionStatus(managed: ManagedSession): void {
    const status: PiSessionStatus =
      managed.pendingDialog || managed.pendingChatBlock
        ? 'awaiting_input'
        : managed.busy || this.hasActiveVoiceDelegation(managed.id)
          ? 'working'
          : 'idle'
    const updated = this.refreshSessionSummary(managed.id, { status })
    this.emit({ sessionId: managed.id, type: 'session_updated', session: updated })
  }

  private cancelPendingPrompts(managed: ManagedSession): void {
    if (managed.pendingDialog) {
      const handle = managed.pendingDialog
      managed.pendingDialog = null
      this.emit({ sessionId: managed.id, type: 'extension_dialog', pending: null })
      handle.resolve({ cancelled: true })
    }
    if (managed.pendingChatBlock) {
      const handle = managed.pendingChatBlock
      managed.pendingChatBlock = null
      this.emit({ sessionId: managed.id, type: 'extension_chat_block_request', pending: null })
      handle.resolve({ cancelled: true })
    }
  }

  private finalizePendingAutoTitle(managed: ManagedSession, promptError?: string): void {
    const pending = managed.pendingAutoTitle
    if (!pending) return
    managed.pendingAutoTitle = null
    managed.hasAutoTitled = true

    if (this.disposed || managed.userRenamed) return

    const config = this.vault.getSettings().threadTitleGeneration
    if (!config?.enabled || !config.provider || !config.modelId) return

    if (promptError && promptError.trim().length > 0) {
      pending.errorMessages.push(promptError.trim())
    }

    const assistantResponse = formatAssistantResponseForTitle(pending)
    const sessionId = managed.id
    const expectedTitle = pending.initialFallbackTitle

    managed.titleAbortController?.abort()
    const controller = new AbortController()
    managed.titleAbortController = controller

    void this.runThreadTitleGeneration(
      managed,
      sessionId,
      expectedTitle,
      pending.initialUserMessage,
      assistantResponse,
      config,
      controller
    )
  }

  private async runThreadTitleGeneration(
    managed: ManagedSession,
    sessionId: string,
    expectedTitle: string,
    userMessage: string,
    assistantResponse: string,
    config: ThreadTitleGenerationSettings,
    controller: AbortController
  ): Promise<void> {
    try {
      let generated: string | null = null
      if (this.generateTitleOverride) {
        generated = await this.generateTitleOverride({
          userMessage,
          assistantResponse,
          config,
          signal: controller.signal
        })
      } else {
        const runtime = await this.authManager.getRuntime()
        generated = await generateThreadTitle({
          userMessage,
          assistantResponse,
          config,
          runtime,
          signal: controller.signal
        })
      }

      if (
        !generated ||
        this.disposed ||
        controller.signal.aborted ||
        managed.userRenamed ||
        this.sessions.get(sessionId) !== managed ||
        managed.title !== expectedTitle
      ) {
        return
      }

      managed.title = generated
      managed.session.setSessionName(generated)
      const updated = this.refreshSessionSummary(sessionId, { title: generated })
      this.emit({ sessionId, type: 'session_updated', session: updated })
      this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
    } catch {
      // Title generation is strictly best-effort and must never surface errors to chat.
    } finally {
      if (managed.titleAbortController === controller) {
        managed.titleAbortController = null
      }
    }
  }

  private async shutdownAndDisposeSession(session: AgentSession): Promise<void> {
    try {
      await session.abort()
    } catch {
      // Best-effort abort before extension shutdown.
    }
    try {
      const runner = session.extensionRunner
      if (runner?.hasHandlers('session_shutdown')) {
        await runner.emit({ type: 'session_shutdown', reason: 'quit' })
      }
    } catch {
      // Best-effort extension shutdown (e.g. closing MCP server connections).
    }
    try {
      session.dispose()
    } catch {
      // Best-effort cleanup.
    }
  }

  private async disposeManagedSession(managed: ManagedSession): Promise<void> {
    this.sessions.delete(managed.id)
    managed.pendingAutoTitle = null
    managed.titleAbortController?.abort()
    managed.titleAbortController = null
    this.cancelPendingPrompts(managed)
    managed.unsubscribe()
    await this.shutdownAndDisposeSession(managed.session)
  }

  private async disposeActiveSessions(): Promise<void> {
    const all = [...this.sessions.values()]
    for (const managed of all) {
      await this.disposeManagedSession(managed)
    }
  }
}
