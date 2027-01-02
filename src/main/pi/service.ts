/**
 * PiSdkService — manages embedded `@earendil-works/pi-coding-agent` AgentSession instances
 * directly in Electron Main, sharing standard `~/.pi/agent/` and `<project>/.pi/` state
 * with regular `pi` CLI installations while providing `piframe` extension hooks.
 */

import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { ThinkingLevel } from '@earendil-works/pi-agent-core'
import {
  type AssistantMessage,
  getSupportedThinkingLevels,
  type ImageContent,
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
  ChatAttachmentCleanupResult,
  ChatAttachmentStorageStats,
  ChatBlockResponse,
  ChatQuote,
  ExtensionCommandInfo,
  ExtensionDialogResponse,
  OfficialExtensionCatalogResult,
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
  PiQueueMutationResult,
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
  ProviderSubscriptionLimits,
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
import { fetchOfficialExtensionCatalog } from './catalog'
import {
  bumpPiExtensionReloadGeneration,
  ensurePiExtensionReloadHookInstalled,
  registerPiExtensionReloadRoots
} from './extension-reload-hook'
import { ChatMediaStore, type MediaStagingInput } from './media-attachments'
import { PiMcpService } from './mcp-service'
import { PiPackageService, resolveHostPath } from './packages'
import { SessionRepository } from './session-repository'
import { SessionRegistry } from './session-registry'
import { SessionSearchIndex } from './session-search'
import {
  buildMessagesFromBranch,
  convertRawAgentMessage,
  type ExtractInlineAttachmentsOptions,
  extractFullToolResultText,
  findToolResultOutputInBranch,
  formatAttachmentsPrefix,
  type RawSessionEntry,
  readSessionMessagesFromDisk,
  readToolResultOutputFromDisk
} from './session-store'
import {
  createSubscriptionLimitsObserverExtension,
  SubscriptionLimitsTracker
} from './subscription-limits'
import { generateThreadTitle } from './title-generator'
import { evaluateProjectTrust, setProjectTrustDecision } from './trust'
import type { PiImageNormalizer, ProjectAccessPort } from './types'

export interface PiframeSessionUiHook {
  readonly apiVersion: 2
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
  /** Optional override for ephemeral chat-media temp directory. */
  chatMediaDir?: string
  /** Optional override for `~/.piframe` root (used for persisted chat attachments). */
  piframeHomeDir?: string
  /** Optional debounce interval (ms) for watching Pi's sessions directory. */
  sessionsWatchDebounceMs?: number
  /** Optional fetch implementation override (used by subscription limits refresh tests). */
  fetchImpl?: typeof fetch
}

export interface PiVoiceContext {
  projectName: string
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
  resourceEpoch: number
  activePrompts: number
  busy: boolean
  isCompacting: boolean
  isRetrying: boolean
  thinkingStartedAt: number | null
  thinkingDurationMs: number
  activeTools: Map<string, PiToolActivity>
  toolOutputs: Map<string, string>
  pendingDialog: PendingDialogHandle | null
  pendingChatBlock: PendingChatBlockHandle | null
  composerEditorText: string
  toolsExpanded: boolean
  title: string
  createdAt: number
  lastUserMessageAt: number | null
  persisted: boolean
  pendingAutoTitle: PendingAutoTitle | null
  hasAutoTitled: boolean
  userRenamed: boolean
  titleAbortController: AbortController | null
  suppressQueueUpdates: boolean
  queueMutationChain: Promise<void>
  queuedImages: Map<string, Array<{ images: ImageContent[]; storageNames: string[] }>>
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

function extractToolResultOutput(result: unknown): {
  fullText?: string
  preview?: string
  truncated: boolean
} {
  if (!isRecord(result)) return { truncated: false }
  const fullText = extractFullToolResultText(result.content)
  if (!fullText) return { truncated: false }
  if (fullText.length > 600) {
    return { fullText, preview: `${fullText.slice(0, 600)}…`, truncated: true }
  }
  return { fullText, preview: fullText, truncated: false }
}

function previewToolResult(result: unknown): string | undefined {
  return extractToolResultOutput(result).preview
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
            : {}),
          ...(live.outputTruncated ?? (typeof item.outputTruncated === 'boolean' ? item.outputTruncated : undefined)
            ? { outputTruncated: true }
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
          ...(item.outputTruncated === true ? { outputTruncated: true } : {}),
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
  activeTools?: ReadonlyMap<string, PiToolActivity>,
  attachmentOptions?: ExtractInlineAttachmentsOptions
): PiChatMessage | null {
  if (!isRecord(raw) || typeof raw.role !== 'string') return null
  const role = raw.role
  if (role !== 'user' && role !== 'assistant' && role !== 'toolResult' && role !== 'custom') {
    return null
  }
  const timestamp = typeof raw.timestamp === 'number' ? raw.timestamp : Date.now()
  const id = typeof raw.id === 'string' ? raw.id : `live-${role}-${timestamp}-${randomUUID().slice(0, 6)}`
  if (role === 'user') return convertRawAgentMessage(raw, id, timestamp, attachmentOptions)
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
  private readonly project: ProjectAccessPort
  private readonly authManager: PiAuthManager
  private readonly extensionManager: PiframeExtensionManager
  private readonly agentDir: string
  private readonly piframeHomeDir?: string
  private readonly openExternal?: (url: string) => Promise<void> | void
  private readonly generateTitleOverride?: PiThreadTitleGenerator
  private readonly media: ChatMediaStore
  private readonly repository: SessionRepository
  private readonly mcpService: PiMcpService
  private readonly subscriptionLimits: SubscriptionLimitsTracker

  private packageService: PiPackageService | null = null
  private resourceLoader: DefaultResourceLoader | null = null
  private resourceLoaderProjectPath: string | null = null
  private pendingExtensionCacheReset = false
  private resourceEpoch = 0
  private resourcesReadyPromise: Promise<void> | null = null
  private unsubPkgProgress: (() => void) | null = null

  private readonly registry = new SessionRegistry<ManagedSession>()
  private readonly sessions = this.registry.live
  private readonly recyclingSessions = new Map<string, Promise<void>>()
  private readonly sessionLastWindow = new Map<string, number>()
  private readonly activeVoiceDelegations = new Map<string, ActiveVoiceDelegation>()
  private readonly thinkingDurations = new Map<string, number>()
  private readonly searchIndex = new SessionSearchIndex()
  private readonly listeners = new Set<(event: PiStreamEvent) => void>()
  private readonly pkgProgressListeners = new Set<(event: PiPackageProgressEvent) => void>()
  private readonly mcpAuthListeners = new Set<(event: PiMcpAuthFlowEvent) => void>()
  private packageMutationQueue: Promise<unknown> = Promise.resolve()
  private disposed = false

  constructor(project: ProjectAccessPort, options: PiSdkServiceOptions) {
    this.project = project
    this.authManager = options.authManager
    this.extensionManager = options.extensionManager
    this.agentDir = ensurePiAgentPaths(options.agentDir).agentDir
    this.piframeHomeDir = options.piframeHomeDir
    this.openExternal = options.openExternal
    this.generateTitleOverride = options.generateTitle
    this.media = new ChatMediaStore(
      options.chatMediaDir,
      options.normalizeImage,
      options.piframeHomeDir
    )
    this.subscriptionLimits = new SubscriptionLimitsTracker({
      fetchImpl: options.fetchImpl
    })
    this.repository = new SessionRepository(
      this.agentDir, () => this.ensurePackageService().getSettingsManager(),
      () => this.handleExternalSessionsChange(), options.sessionsWatchDebounceMs
    )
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
    const resolveMcpCallContext = (): { projectPath: string | null; projectTrusted: boolean } => {
      const projectPath = this.project.getProjectPath()
      const projectTrusted =
        evaluateProjectTrust(projectPath, { piAgentDir: this.agentDir }).state === 'approved'
      return { projectPath, projectTrusted }
    }
    this.extensionManager.setMcpPort({
      listServers: () => this.mcpService.listConfiguredServers(resolveMcpCallContext()),
      listTools: (serverName, options) =>
        this.mcpService.listToolsForServer(resolveMcpCallContext(), serverName, options),
      callTool: (serverName, toolName, args, options) =>
        this.mcpService.callToolOnServer(resolveMcpCallContext(), serverName, toolName, args, options)
    })
    this.extensionManager.getSettingsStore().setProjectTrustEnsurer((projectPath) => {
      if (this.project.getProjectPath() !== projectPath) return false
      return this.ensureProjectTrustForExplicitWrite('project')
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

  private requireProjectPath(): string {
    const projectPath = this.project.getProjectPath()
    if (!projectPath) {
      throw new Error('No project is currently open.')
    }
    return projectPath
  }

  private ensurePackageService(): PiPackageService {
    const cwd = this.project.getProjectPath() ?? this.agentDir
    if (this.packageService && this.packageService.cwd === cwd) {
      return this.packageService
    }
    this.unsubPkgProgress?.()
    const trust = evaluateProjectTrust(this.project.getProjectPath(), { piAgentDir: this.agentDir })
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
      this.resourceEpoch += 1
      this.pendingExtensionCacheReset = true
      bumpPiExtensionReloadGeneration()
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
    projectPath: string,
    settingsManager: SettingsManager
  ): DefaultResourceLoader {
    this.ensureHostPath()
    return new DefaultResourceLoader({
      cwd: projectPath,
      agentDir: this.agentDir,
      settingsManager,
      packageCommandOutput: 'capture',
      extensionFactories: [
        ...createPiBuiltInExtensions({
          agentDir: this.agentDir,
          openExternal: this.openExternal
        }),
        createSubscriptionLimitsObserverExtension(this.subscriptionLimits, (limits) => {
          this.handleSubscriptionLimitsUpdated(limits)
        })
      ]
    })
  }

  private async loadResourcesInternal(): Promise<void> {
    if (this.disposed) return
    const projectPath = this.project.getProjectPath()
    const trust = evaluateProjectTrust(projectPath, { piAgentDir: this.agentDir })
    const projectTrusted = trust.state === 'approved'
    if (projectPath) this.project.setProjectTrusted?.(projectPath, projectTrusted)

    const pkgSvc = this.ensurePackageService()
    pkgSvc.setProjectTrusted(projectTrusted)
    await pkgSvc.getSettingsManager().reload()
    if (this.disposed) return

    const resolvedPaths = await pkgSvc.resolveResources().catch(() => null)
    if (this.disposed) return
    const configuredPackages = pkgSvc.listConfiguredPackages()

    ensurePiExtensionReloadHookInstalled()
    registerPiExtensionReloadRoots([
      this.agentDir,
      projectPath ? path.join(projectPath, '.pi') : null,
      ...configuredPackages.flatMap((pkg) => [pkg.installedPath, pkg.resolvedPath]),
      ...(resolvedPaths?.extensions.map((res) => res.path) ?? [])
    ])

    const extensions = await this.extensionManager.reload({
      agentDir: this.agentDir,
      projectPath,
      projectTrusted,
      configuredPackages,
      resolvedPaths
    })
    if (this.disposed) return

    if (projectPath) {
      const canReuseLoader =
        this.resourceLoader !== null && this.resourceLoaderProjectPath === projectPath
      if (canReuseLoader && this.resourceLoader) {
        // Reusing the loaded DefaultResourceLoader ensures `reload()` invokes Pi SDK's
        // `clearExtensionCache()` (which only runs when `this.loaded === true`), so updated
        // extensions are re-imported through our cache-busting ESM hook instead of returning
        // stale factories from Pi's module-level extensionCache.
        await this.resourceLoader.reload()
        if (this.disposed) return
        this.pendingExtensionCacheReset = false
      } else {
        const loader = this.createResourceLoader(projectPath, pkgSvc.getSettingsManager())
        await loader.reload()
        if (this.disposed) return
        if (this.pendingExtensionCacheReset) {
          // A global package may have been updated while no project was open; a second reload
          // now that `loader.loaded === true` guarantees Pi SDK's `extensionCache` is flushed.
          await loader.reload()
          if (this.disposed) return
          this.pendingExtensionCacheReset = false
        }
        this.resourceLoader = loader
        this.resourceLoaderProjectPath = projectPath
      }
      this.repository.configure(projectPath)
    } else {
      this.resourceLoader = null
      this.resourceLoaderProjectPath = null
      this.repository.stop()
    }

    this.emit({ sessionId: '', type: 'extensions_changed', extensions })
  }

  async getEnvironment(): Promise<PiEnvironmentInfo> {
    await this.ensureResourcesLoaded()
    const projectPath = this.project.getProjectPath()
    const trust = evaluateProjectTrust(projectPath, { piAgentDir: this.agentDir })
    if (projectPath) this.project.setProjectTrusted?.(projectPath, trust.state === 'approved')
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

  async setProjectTrust(decision: 'approved' | 'denied' | null): Promise<PiEnvironmentInfo> {
    const projectPath = this.requireProjectPath()
    setProjectTrustDecision(projectPath, decision, { piAgentDir: this.agentDir })
    this.project.setProjectTrusted?.(projectPath, decision === 'approved')
    return this.reloadResources({ forceDisposeBusySessions: decision !== 'approved' })
  }

  async reloadResources(options?: {
    forceDisposeBusySessions?: boolean
  }): Promise<PiEnvironmentInfo> {
    if (options?.forceDisposeBusySessions) {
      await this.disposeActiveSessions()
      await this.ensureResourcesLoaded(true)
    } else {
      await this.disposeIdleSessions()
      await this.ensureResourcesLoaded(true)
      await this.disposeIdleSessions(this.resourceEpoch)
    }
    const env = await this.getEnvironment()
    this.emit({ sessionId: '', type: 'environment_changed', environment: env })
    return env
  }

  // ===========================================================================
  // Packages & Extensions (Global ~/.pi/agent + Project-local <project>/.pi)
  // ===========================================================================

  private enqueuePackageMutation<T>(task: () => Promise<T>): Promise<T> {
    const run = this.packageMutationQueue.then(task, task)
    this.packageMutationQueue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  async waitForPackageMutations(): Promise<void> {
    await this.packageMutationQueue
  }

  async getOfficialCatalog(): Promise<OfficialExtensionCatalogResult> {
    return fetchOfficialExtensionCatalog()
  }

  async listPackages(): Promise<PiPackageInfo[]> {
    const pkgSvc = this.ensurePackageService()
    await pkgSvc.getSettingsManager().reload()
    return pkgSvc.listConfiguredPackages()
  }

  async installPackage(source: string, scope: PiPackageScope): Promise<PiPackageInfo[]> {
    return this.enqueuePackageMutation(async () => {
      if (this.disposed) return []
      const pkgSvc = this.ensurePackageService()
      if (scope === 'project') {
        const projectPath = this.requireProjectPath()
        const trust = evaluateProjectTrust(projectPath, { piAgentDir: this.agentDir })
        if (trust.state === 'not_needed') {
          // Clean project with no pre-existing untrusted .pi/ resources: installing into
          // "This Project (.pi/)" explicitly initializes and trusts this project's .pi/ folder.
          setProjectTrustDecision(projectPath, 'approved', { piAgentDir: this.agentDir })
          pkgSvc.setProjectTrusted(true)
        }
      }
      const list = await pkgSvc.install(source, scope)
      if (this.disposed) return list
      await this.reloadResources()
      return list
    })
  }

  async removePackage(source: string, scope: PiPackageScope): Promise<PiPackageInfo[]> {
    return this.enqueuePackageMutation(async () => {
      if (this.disposed) return []
      const pkgSvc = this.ensurePackageService()
      const list = await pkgSvc.remove(source, scope)
      if (this.disposed) return list
      await this.reloadResources()
      return list
    })
  }

  async updatePackages(source?: string): Promise<PiPackageInfo[]> {
    return this.enqueuePackageMutation(async () => {
      if (this.disposed) return []
      const pkgSvc = this.ensurePackageService()
      const list = await pkgSvc.update(source)
      if (this.disposed) return list
      await this.reloadResources()
      return list
    })
  }

  ensureProjectTrustForExplicitWrite(scope: PiPackageScope): boolean {
    const projectPath = this.project.getProjectPath()
    if (!projectPath) {
      if (scope === 'project') {
        throw new Error('No project is currently open.')
      }
      return false
    }
    const trust = evaluateProjectTrust(projectPath, { piAgentDir: this.agentDir })
    if (scope === 'project' && trust.state === 'not_needed') {
      setProjectTrustDecision(projectPath, 'approved', { piAgentDir: this.agentDir })
      this.ensurePackageService().setProjectTrusted(true)
      this.project.setProjectTrusted?.(projectPath, true)
      this.extensionManager.getSettingsStore().updateContext({
        agentDir: this.agentDir,
        projectPath,
        projectTrusted: true
      })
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
    this.ensureProjectTrustForExplicitWrite(scope)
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
    this.ensureProjectTrustForExplicitWrite(scope)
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
    const projectPath = this.project.getProjectPath()
    const projectTrusted =
      evaluateProjectTrust(projectPath, { piAgentDir: this.agentDir }).state === 'approved'
    return listDiscoveredSkills(resolvedPaths, projectTrusted)
  }

  async setSkillEnabled(
    filePath: string,
    scope: PiPackageScope,
    enabled: boolean
  ): Promise<PiSkillDescriptor[]> {
    this.ensureProjectTrustForExplicitWrite(scope)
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
    return getCodemodeSettings(pkgSvc.getSettingsManager(), this.project.getProjectPath() !== null)
  }

  async updateCodemodeSettings(
    scope: PiPackageScope,
    patch: PiCodemodeSettingsPatch
  ): Promise<PiCodemodeSettingsState> {
    this.ensureProjectTrustForExplicitWrite(scope)
    const pkgSvc = this.ensurePackageService()
    await pkgSvc.getSettingsManager().reload()
    const next = await updateCodemodeSettings({
      settingsManager: pkgSvc.getSettingsManager(),
      agentDir: this.agentDir,
      projectPath: this.project.getProjectPath(),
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
    projectPath: string | null
    projectTrusted: boolean
    builtinMcpEnabled: boolean
    replacedBy?: string
  }> {
    await this.ensureResourcesLoaded()
    const projectPath = this.project.getProjectPath()
    const trust = evaluateProjectTrust(projectPath, { piAgentDir: this.agentDir })
    const pkgSvc = this.ensurePackageService()
    await pkgSvc.getSettingsManager().reload()
    const builtins = listBuiltinExtensions(pkgSvc.getSettingsManager(), this.resourceLoader)
    const mcp = builtins.find((b) => b.id === 'mcp')
    return {
      projectPath,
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
    const projectTrusted = this.ensureProjectTrustForExplicitWrite(scope)
    this.mcpService.saveServer({
      projectPath: this.project.getProjectPath(),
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
    const projectTrusted = this.ensureProjectTrustForExplicitWrite(scope)
    this.mcpService.removeServer({
      projectPath: this.project.getProjectPath(),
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
      ? this.ensureProjectTrustForExplicitWrite('project')
      : evaluateProjectTrust(this.project.getProjectPath(), { piAgentDir: this.agentDir }).state ===
        'approved'
    this.mcpService.patchServer({
      projectPath: this.project.getProjectPath(),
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
    const projectTrusted = this.ensureProjectTrustForExplicitWrite(scope)
    this.mcpService.setAutoEnableCodemode({
      projectPath: this.project.getProjectPath(),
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
      projectPath: context.projectPath,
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
      projectPath: context.projectPath,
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
    if (!this.project.getProjectPath()) return []
    const unreadSet = new Set(this.project.getUnreadSessionIds())
    const { summaries: scanned, incomplete } = this.scanSessions(unreadSet, false)
    const result: PiSessionSummary[] = []
    const validSessionIds = new Set<string>()

    for (const disk of scanned) {
      validSessionIds.add(disk.id)
      const managed = this.sessions.get(disk.id)
      let status: PiSessionStatus = unreadSet.has(disk.id) ? 'unread' : 'idle'
      if (managed) {
        if (managed.pendingDialog || managed.pendingChatBlock) {
          status = 'awaiting_input'
        } else if (managed.busy || this.hasActiveVoiceDelegation(disk.id)) {
          status = 'working'
        }
      }
      const title =
        managed?.title && managed.title !== 'New chat' ? managed.title : disk.title

      const summary: PiSessionSummary = {
        ...disk,
        title,
        status,
        ownerWindowId: this.registry.owner(disk.id)
      }
      result.push(summary)
    }

    // Include newly created in-memory sessions not yet flushed to disk by Pi.
    for (const managed of this.sessions.values()) {
      validSessionIds.add(managed.id)
      if (result.some((item) => item.id === managed.id)) continue
      result.unshift(this.buildInMemorySessionSummary(managed))
    }

    // Prune stale unread ids that are neither on disk nor active in memory (I1).
    if (!incomplete) this.project.pruneUnreadSessions(validSessionIds)

    return result
  }

  getSessionOwner(sessionId: string): number | null {
    return this.registry.owner(sessionId)
  }

  getSessionTargetWindowId(sessionId: string): { windowId: number | null; wasBound: boolean } {
    const owner = this.registry.owner(sessionId)
    if (owner !== null) {
      return { windowId: owner, wasBound: true }
    }
    const last = this.sessionLastWindow.get(sessionId)
    if (last !== undefined) {
      return { windowId: last, wasBound: true }
    }
    return { windowId: null, wasBound: false }
  }

  private isSessionViewed(id: string): boolean {
    return this.registry.isViewed(id)
  }

  private assertSessionAccessible(id: string, windowId?: number): void {
    this.registry.assertAccessible(id, windowId)
  }

  private ownershipChanged(id: string): void {
    const managed = this.sessions.get(id)
    if (!this.resolveSessionFile(id)) return
    const session = this.refreshSessionSummary(id)
    this.emit({ sessionId: id, type: 'session_updated', session })
    // Closing a persisted, idle chat ends this view of the branch. Keep
    // unflushed drafts and background work alive until they can be reopened.
    if (managed?.persisted && this.registry.owner(id) === null && !this.isManagedSessionActive(managed)
      && !managed.titleAbortController) {
      void this.recycleManagedSession(managed)
    }
  }

  claimSession(windowId: number, sessionId: string | null): SessionClaimResult {
    if (sessionId && this.registry.owner(sessionId) === null) {
      const file = this.resolveSessionFile(sessionId)
      if (!file) return { claimed: false, ownerWindowId: null }
      // A turn that was running when the window closed may have since settled.
      const managed = this.sessions.get(sessionId)
      if (managed?.persisted && !this.isManagedSessionActive(managed) && !managed.titleAbortController) {
        void this.recycleManagedSession(managed)
      }
      if (!this.sessions.has(sessionId)) {
        this.registry.opened.set(sessionId, this.repository.open(sessionId, file))
      }
    }
    const result = this.registry.claim(windowId, sessionId, id => this.ownershipChanged(id))
    if (result.claimed && sessionId !== null && windowId > 0) {
      this.sessionLastWindow.set(sessionId, windowId)
    }
    return result
  }

  releaseWindow(windowId: number): void {
    this.registry.view(windowId, null)
    this.claimSession(windowId, null)
  }

  async createSession(title?: string, ownerWindowId?: number): Promise<PiSessionSummary> {
    const projectPath = this.requireProjectPath()
    const sessionsDir = this.repository.configure(projectPath, true)
    const sessionManager = SessionManager.create(projectPath, sessionsDir)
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
      this.registry.claim(ownerWindowId, sessionId, id => {
        if (id !== sessionId) this.ownershipChanged(id)
      })
      if (ownerWindowId > 0) {
        this.sessionLastWindow.set(sessionId, ownerWindowId)
      }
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

    const explicitTitle = Boolean(title?.trim())
    const managed = await this.openManagedSession(
      sessionId,
      sessionFile,
      sessionManager,
      cleanTitle,
      explicitTitle
    )
    managed.createdAt = now
    this.emit({ sessionId, type: 'session_updated', session: summary })
    return summary
  }

  async getSessionMessages(sessionId: string, windowId?: number): Promise<PiChatMessage[]> {
    this.assertSessionAccessible(sessionId, windowId)
    const file = this.resolveSessionFile(sessionId)
    if (!file) return []
    const projectPath = this.requireProjectPath()
    const manager = this.sessions.get(sessionId)?.sessionManager ?? this.registry.opened.get(sessionId)
    const messages = manager
      ? buildMessagesFromBranch(manager.getBranch() as unknown as RawSessionEntry[], {
          projectPath,
          piframeHomeDir: this.piframeHomeDir,
          checkDisk: true
        })
      : readSessionMessagesFromDisk(file, {
          id: sessionId,
          project: projectPath,
          piframeHomeDir: this.piframeHomeDir
        })
    if (this.thinkingDurations.size === 0) return messages
    return messages.map((msg) => {
      if (msg.role !== 'assistant' || !msg.thinking || msg.thinkingDurationMs !== undefined) {
        return msg
      }
      const durationMs = this.thinkingDurations.get(
        `${sessionId}:${msg.timestamp}:${msg.thinking}`
      )
      return durationMs !== undefined ? { ...msg, thinkingDurationMs: durationMs } : msg
    })
  }

  async getToolResultOutput(
    sessionId: string,
    toolCallId: string,
    windowId?: number
  ): Promise<string | null> {
    this.assertSessionAccessible(sessionId, windowId)
    if (!toolCallId) return null
    const managed = this.sessions.get(sessionId)
    const manager = managed?.sessionManager ?? this.registry.opened.get(sessionId)
    if (manager) {
      const fromBranch = findToolResultOutputInBranch(
        manager.getBranch() as unknown as RawSessionEntry[],
        toolCallId
      )
      if (fromBranch !== null) return fromBranch
    }
    const liveOutput = managed?.toolOutputs.get(toolCallId)
    if (liveOutput !== undefined) return liveOutput
    const file = this.resolveSessionFile(sessionId)
    if (!file) return null
    return readToolResultOutputFromDisk(file, toolCallId, {
      id: sessionId,
      project: this.requireProjectPath()
    })
  }

  private forgetSession(id: string): void {
    const managed = this.sessions.get(id)
    if (managed) void this.disposeManagedSession(managed)
    this.registry.forget(id)
    this.sessionLastWindow.delete(id)
    this.repository.forget(id)
    this.searchIndex.invalidate(id)
    this.project.setSessionUnread(id, false)
    this.emit({ sessionId: id, type: 'session_deleted' })
  }

  async deleteSession(sessionId: string, windowId?: number): Promise<void> {
    this.assertSessionAccessible(sessionId, windowId)
    await this.cancelVoiceDelegation(sessionId)
    const pendingRecycle = this.recyclingSessions.get(sessionId)
    if (pendingRecycle) await pendingRecycle
    const file = this.requireSessionFile(sessionId)
    const managed = this.sessions.get(sessionId)
    if (managed) await this.disposeManagedSession(managed)
    this.assertSessionAccessible(sessionId, windowId)
    if (!managed || managed.persisted || this.repository.inspect(sessionId, file) !== 'missing') {
      this.repository.delete(sessionId, file)
    }
    try {
      this.media.cleanupSession(sessionId)
    } catch {
      // Best-effort cleanup of persisted session attachments.
    }
    this.forgetSession(sessionId)
  }

  async renameSession(sessionId: string, title: string, windowId?: number): Promise<PiSessionSummary> {
    this.assertSessionAccessible(sessionId, windowId)
    const sessionFile = this.requireSessionFile(sessionId)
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
      const sm = this.registry.opened.get(sessionId) ?? this.repository.open(sessionId, sessionFile)
      sm.appendSessionInfo(cleanTitle)
    }

    const updated = this.refreshSessionSummary(sessionId, { title: cleanTitle })
    this.emit({ sessionId, type: 'session_updated', session: updated })
    return updated
  }

  async searchSessions(query: string): Promise<PiSessionSearchMatch[]> {
    const projectPath = this.project.getProjectPath()
    if (!projectPath) return []
    const sessions = await this.listSessions()
    return this.searchIndex.search(query, sessions, projectPath)
  }

  async setViewedSession(sessionId: string | null, windowId = 0): Promise<void> {
    if (!this.registry.view(windowId, sessionId) || !sessionId) return
    if (windowId > 0) {
      this.sessionLastWindow.set(sessionId, windowId)
    }
    if (this.project.isSessionUnread(sessionId)) {
      this.project.setSessionUnread(sessionId, false)
      const updated = this.refreshSessionSummary(sessionId, { status: 'idle' })
      this.emit({ sessionId, type: 'session_updated', session: updated })
    }
  }

  // ===========================================================================
  // Chat Media & File Attachment Staging / Cleanup
  // ===========================================================================

  private getAttachmentProjectContext(): {
    projectPath: string | null
    isProtectedProjectPath: (relPath: string) => boolean
  } {
    return {
      projectPath: this.project.getProjectPath(),
      isProtectedProjectPath: (relPath: string) =>
        Boolean(this.project.isProtectedDiskPath?.(relPath) || this.project.isProtectedPath?.(relPath))
    }
  }

  async stageChatMedia(entries: MediaStagingInput[]): Promise<StagedChatMediaResult> {
    return this.media.stage(entries, this.getAttachmentProjectContext())
  }

  async stageProjectChatMedia(relPath: string): Promise<StagedChatMediaResult> {
    const projectPath = this.requireProjectPath()
    return this.media.stageProject(projectPath, relPath, (rel) =>
      Boolean(this.project.isProtectedPath?.(rel) || this.project.isProtectedDiskPath?.(rel))
    )
  }

  async discardChatMedia(storageName: string): Promise<void> {
    this.media.discard(storageName)
  }

  getSessionAttachmentStats(sessionId: string): ChatAttachmentStorageStats {
    return this.media.getSessionStats(sessionId)
  }

  cleanupSessionAttachments(sessionId: string): ChatAttachmentCleanupResult {
    const result = this.media.cleanupSession(sessionId)
    if (result.removedFiles > 0 || result.removedSessions > 0) {
      this.emit({ sessionId, type: 'attachments_cleaned', scope: 'session' })
    }
    return result
  }

  getAllAttachmentStats(): ChatAttachmentStorageStats {
    return this.media.getAllStats()
  }

  cleanupAllAttachments(): ChatAttachmentCleanupResult {
    const result = this.media.cleanupAll()
    if (result.removedFiles > 0 || result.removedSessions > 0) {
      this.emit({ sessionId: '', type: 'attachments_cleaned', scope: 'all' })
    }
    return result
  }

  revealAttachment(filePath: string): string | null {
    return this.media.resolveRevealablePath(filePath)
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
    if (windowId !== undefined && windowId > 0 && this.resolveSessionFile(sessionId)) {
      this.sessionLastWindow.set(sessionId, windowId)
    }
    if (windowId !== undefined && this.registry.owner(sessionId) === null) {
      this.claimSession(windowId, sessionId)
    }
    this.requireProjectPath()
    const managed = await this.ensureManagedSession(sessionId)

    this.assertSessionAccessible(sessionId, windowId)
    this.requireSessionFile(sessionId)

    // If the session's model is missing or belongs to an unconfigured provider
    // (e.g. a session created before switching providers), switch to a configured model.
    const rt = await this.authManager.getRuntime()
    if (!managed.session.model || !rt.hasConfiguredAuth(managed.session.model.provider)) {
      const pkgSvc = this.ensurePackageService()
      const fallback = this.resolveConfiguredFallbackModel(rt, pkgSvc.getSettingsManager())
      if (fallback) {
        await managed.session.setModel(fallback)
        const updated = this.refreshSessionSummary(sessionId, {
          provider: fallback.provider,
          modelId: fallback.id
        })
        this.emit({ sessionId, type: 'session_updated', session: updated })
        this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
      }
    }

    const imageAttachments = attachments?.filter((att) => att.kind === 'image') ?? []
    const fileAttachments = attachments?.filter((att) => att.kind === 'file') ?? []
    const images = imageAttachments.length > 0 ? this.media.prepare(imageAttachments) : undefined
    const preparedFiles =
      fileAttachments.length > 0
        ? this.media.commitFiles(sessionId, fileAttachments, this.getAttachmentProjectContext())
        : null

    const filesPrefix =
      preparedFiles && preparedFiles.files.length > 0
        ? formatAttachmentsPrefix(
            preparedFiles.files.map((item) => ({ source: item.source, path: item.path }))
          )
        : ''
    const bodyWithQuote = quote ? `${formatQuotePrefix(quote)}${text}` : text
    const composed = filesPrefix
      ? bodyWithQuote
        ? `${filesPrefix}\n\n${bodyWithQuote}`
        : filesPrefix
      : bodyWithQuote

    const isInitialTurn =
      !managed.hasAutoTitled &&
      !managed.userRenamed &&
      !managed.pendingAutoTitle &&
      managed.session.messages.length === 0

    if (managed.title === 'New chat') {
      if (text.trim().length > 0) {
        const nextTitle = deriveTitleFromPrompt(text)
        managed.title = nextTitle
        managed.session.setSessionName(nextTitle)
      } else if (preparedFiles && preparedFiles.files.length > 0) {
        const nextTitle =
          preparedFiles.files.length === 1
            ? deriveTitleFromPrompt(preparedFiles.files[0]!.name)
            : `[Attached ${preparedFiles.files.length} files]`
        managed.title = nextTitle
        managed.session.setSessionName(nextTitle)
      }
    }

    if (isInitialTurn) {
      let initialUserMessage = ''
      if (text.trim().length > 0 || quote) {
        initialUserMessage = composed.trim()
      } else if (preparedFiles && preparedFiles.files.length > 0 && imageAttachments.length > 0) {
        initialUserMessage = `[Attached ${imageAttachments.length} image${imageAttachments.length === 1 ? '' : 's'} and ${preparedFiles.files.length} file${preparedFiles.files.length === 1 ? '' : 's'}: ${preparedFiles.files.map((f) => f.name).join(', ')}]`
      } else if (preparedFiles && preparedFiles.files.length > 0) {
        initialUserMessage =
          preparedFiles.files.length === 1
            ? `[Attached file: ${preparedFiles.files[0]!.name}]`
            : `[Attached ${preparedFiles.files.length} files: ${preparedFiles.files.map((f) => f.name).join(', ')}]`
      } else if (imageAttachments.length > 0) {
        initialUserMessage = `[Attached ${imageAttachments.length} image${imageAttachments.length === 1 ? '' : 's'}]`
      }
      if (initialUserMessage) {
        managed.pendingAutoTitle = {
          initialUserMessage,
          initialFallbackTitle: managed.title,
          assistantResponseParts: [],
          errorMessages: []
        }
      }
    }

    const now = Date.now()
    managed.lastUserMessageAt = now
    const updated = this.refreshSessionSummary(sessionId, {
      title: managed.title,
      lastUserMessageAt: now,
      status: 'working'
    })
    this.emit({ sessionId, type: 'session_updated', session: updated })

    // Wait only for Pi's preflight when a failed send needs its staged images or files back.
    // Once started, the rest of the turn is reported through stream events.
    const waitForPreflight = Boolean(images || preparedFiles)
    let preflightSettled = false
    managed.activePrompts += 1
    let promptDone = false
    const finishPrompt = (): void => {
      if (promptDone) return
      promptDone = true
      managed.activePrompts = Math.max(0, managed.activePrompts - 1)
      this.maybeRecycleStaleSession(managed)
    }
    return new Promise<void>((resolve, reject) => {
      void managed.session.prompt(composed, {
        ...(images ? { images } : {}),
        ...(streamingBehavior ? { streamingBehavior } : {}),
        preflightResult: disposition => {
          preflightSettled = true
          preparedFiles?.finalize()
          if (images && imageAttachments.length > 0) {
            if (disposition === 'handled') {
              for (const item of imageAttachments) this.media.discard(item.storageName)
            } else {
              this.media.accept(sessionId, imageAttachments, images)
              if (
                disposition === 'queued' &&
                (streamingBehavior === 'steer' || streamingBehavior === 'followUp')
              ) {
                const actualText =
                  streamingBehavior === 'steer'
                    ? managed.session.getSteeringMessages().at(-1) ?? composed
                    : managed.session.getFollowUpMessages().at(-1) ?? composed
                const key = `${streamingBehavior}:${actualText}`
                const bucket = managed.queuedImages.get(key) ?? []
                bucket.push({
                  images,
                  storageNames: imageAttachments.map((item) => item.storageName)
                })
                managed.queuedImages.set(key, bucket)
              }
            }
          }
          if (
            (streamingBehavior === 'steer' || streamingBehavior === 'followUp') &&
            disposition !== 'queued'
          ) {
            this.emit({
              sessionId,
              type: 'queue_update',
              steering: [...managed.session.getSteeringMessages()],
              followUp: [...managed.session.getFollowUpMessages()]
            })
          }
          resolve()
        }
      }).then(
        () => {
          finishPrompt()
          resolve()
        },
        (err: unknown) => {
          if (!preflightSettled) {
            preparedFiles?.rollback()
          }
          const message = err instanceof Error ? err.message : String(err)
          this.emit({ sessionId, type: 'error', message })
          if (this.sessions.get(sessionId) === managed) {
            this.emitSessionStatus(managed)
            this.finalizePendingAutoTitle(managed, message)
          }
          finishPrompt()
          reject(err)
        }
      )
      if (!waitForPreflight) resolve()
    })
  }

  async abort(sessionId: string, windowId?: number): Promise<void> {
    this.assertSessionAccessible(sessionId, windowId)
    const managed = this.sessions.get(sessionId)
    if (!managed) return
    this.cancelPendingPrompts(managed)
    await managed.session.abort()
    if (managed.session.pendingMessageCount > 0) {
      managed.session.clearQueue()
    }
    managed.queuedImages.clear()
    this.media.releaseSession(sessionId)
    this.maybeRecycleStaleSession(managed)
  }

  async clearQueue(
    sessionId: string,
    windowId?: number
  ): Promise<{ steering: string[]; followUp: string[] }> {
    this.assertSessionAccessible(sessionId, windowId)
    const managed = this.sessions.get(sessionId)
    if (!managed) return { steering: [], followUp: [] }
    const cleared = managed.session.clearQueue()
    managed.queuedImages.clear()
    this.media.releaseSession(sessionId)
    this.emit({ sessionId, type: 'queue_update', steering: [], followUp: [] })
    this.maybeRecycleStaleSession(managed)
    return cleared
  }

  async updateQueuedFollowUp(
    sessionId: string,
    index: number,
    action: 'remove' | 'steer',
    windowId?: number
  ): Promise<PiQueueMutationResult> {
    this.assertSessionAccessible(sessionId, windowId)
    const managed = this.sessions.get(sessionId)
    if (!managed) return { removedText: null, steering: [], followUp: [] }

    let result: PiQueueMutationResult = { removedText: null, steering: [], followUp: [] }
    const next = managed.queueMutationChain.then(async () => {
      result = await this.runUpdateQueuedFollowUp(managed, sessionId, index, action)
    })
    managed.queueMutationChain = next.catch(() => undefined)
    await next
    return result
  }

  private async runUpdateQueuedFollowUp(
    managed: ManagedSession,
    sessionId: string,
    index: number,
    action: 'remove' | 'steer'
  ): Promise<PiQueueMutationResult> {
    const currentFollowUp = [...managed.session.getFollowUpMessages()]
    const currentSteering = [...managed.session.getSteeringMessages()]
    if (!Number.isInteger(index) || index < 0 || index >= currentFollowUp.length) {
      return {
        removedText: null,
        steering: currentSteering,
        followUp: currentFollowUp
      }
    }

    type QueuedImageEntry = { images: ImageContent[]; storageNames: string[] }
    const takeQueuedEntry = (kind: 'steer' | 'followUp', text: string): QueuedImageEntry | undefined => {
      const key = `${kind}:${text}`
      const bucket = managed.queuedImages.get(key)
      if (!bucket || bucket.length === 0) return undefined
      const entry = bucket.shift()
      if (bucket.length === 0) managed.queuedImages.delete(key)
      return entry
    }

    const putQueuedEntry = (
      kind: 'steer' | 'followUp',
      text: string,
      entry: QueuedImageEntry | undefined
    ): void => {
      if (!entry || entry.images.length === 0) return
      const key = `${kind}:${text}`
      const bucket = managed.queuedImages.get(key) ?? []
      bucket.push(entry)
      managed.queuedImages.set(key, bucket)
    }

    const requeueItem = async (
      kind: 'steer' | 'followUp',
      text: string,
      entry: QueuedImageEntry | undefined
    ): Promise<void> => {
      putQueuedEntry(kind, text, entry)
      if (managed.session.isStreaming) {
        await managed.session.prompt(text, {
          ...(entry?.images ? { images: entry.images } : {}),
          streamingBehavior: kind,
          expandPromptTemplates: false
        })
      } else if (kind === 'steer') {
        await managed.session.steer(text, entry?.images)
      } else {
        await managed.session.followUp(text, entry?.images)
      }
    }

    let removedText: string | null = null
    let promotedIdleTarget: { text: string; entry?: QueuedImageEntry } | null = null
    managed.suppressQueueUpdates = true
    try {
      const cleared = managed.session.clearQueue()
      const steeringWithMeta = cleared.steering.map((text) => ({
        text,
        entry: takeQueuedEntry('steer', text)
      }))
      const followUpWithMeta = cleared.followUp.map((text) => ({
        text,
        entry: takeQueuedEntry('followUp', text)
      }))

      if (index >= followUpWithMeta.length) {
        for (const item of steeringWithMeta) {
          await requeueItem('steer', item.text, item.entry)
        }
        for (const item of followUpWithMeta) {
          await requeueItem('followUp', item.text, item.entry)
        }
      } else {
        const [target] = followUpWithMeta.splice(index, 1)
        removedText = target!.text

        for (const item of steeringWithMeta) {
          await requeueItem('steer', item.text, item.entry)
        }
        if (action === 'steer') {
          if (managed.session.isStreaming) {
            await requeueItem('steer', target!.text, target!.entry)
          } else {
            promotedIdleTarget = { text: target!.text, entry: target!.entry }
          }
        } else if (target!.entry) {
          for (const storageName of target!.entry.storageNames) {
            this.media.discard(storageName)
          }
        }
        for (const item of followUpWithMeta) {
          await requeueItem('followUp', item.text, item.entry)
        }
      }
    } finally {
      managed.suppressQueueUpdates = false
      const steering = [...managed.session.getSteeringMessages()]
      const followUp = [...managed.session.getFollowUpMessages()]
      this.emit({ sessionId, type: 'queue_update', steering, followUp })
    }

    if (promotedIdleTarget) {
      const { text, entry } = promotedIdleTarget as { text: string; entry?: QueuedImageEntry }
      void managed.session
        .prompt(text, {
          ...(entry?.images ? { images: entry.images } : {}),
          expandPromptTemplates: false
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err)
          this.emit({ sessionId, type: 'error', message })
        })
    }

    const steering = [...managed.session.getSteeringMessages()]
    const followUp = [...managed.session.getFollowUpMessages()]
    this.maybeRecycleStaleSession(managed)
    return { removedText, steering, followUp }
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
    this.maybeRecycleStaleSession(managed)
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
    this.maybeRecycleStaleSession(managed)
    return true
  }

  private resolveConfiguredFallbackModel(
    rt: Awaited<ReturnType<PiAuthManager['getRuntime']>>,
    settings: ReturnType<PiPackageService['getSettingsManager']>
  ) {
    const defProvider = settings.getDefaultProvider()
    const defModelId = settings.getDefaultModel()
    if (defProvider && defModelId && rt.hasConfiguredAuth(defProvider)) {
      const defModel = rt.getModel(defProvider, defModelId)
      if (defModel) return defModel
    }
    return rt.getModels().find((m) => rt.hasConfiguredAuth(m.provider))
  }

  async getLiveState(sessionId?: string): Promise<PiLiveState | null> {
    if (!this.project.getProjectPath()) return null
    const pkgSvc = this.ensurePackageService()
    const settings = pkgSvc.getSettingsManager()
    const rt = await this.authManager.getRuntime()

    if (sessionId) {
      const managed = this.sessions.get(sessionId)
      if (managed) {
        if (
          !managed.busy &&
          !managed.session.isStreaming &&
          (!managed.session.model || !rt.hasConfiguredAuth(managed.session.model.provider))
        ) {
          const fallback = this.resolveConfiguredFallbackModel(rt, settings)
          if (fallback) {
            await managed.session.setModel(fallback)
            const updated = this.refreshSessionSummary(sessionId, {
              provider: fallback.provider,
              modelId: fallback.id
            })
            this.emit({ sessionId, type: 'session_updated', session: updated })
          }
        }
        return this.buildLiveState(managed)
      }
    }

    const defModel = this.resolveConfiguredFallbackModel(rt, settings)
    const providerId = defModel?.provider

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
            available: true
          }
        : null,
      thinkingLevel: asThinkingLevel(settings.getDefaultThinkingLevel() ?? 'medium'),
      availableThinkingLevels: ALL_THINKING_LEVELS,
      isStreaming: false,
      isCompacting: false,
      steeringMode: settings.getSteeringMode(),
      followUpMode: settings.getFollowUpMode(),
      autoCompactionEnabled: settings.getCompactionEnabled(),
      pendingMessageCount: 0,
      queuedSteering: [],
      queuedFollowUp: [],
      subscriptionLimits: providerId ? this.subscriptionLimits.get(providerId) : null,
      canRefreshSubscriptionLimits: providerId
        ? this.subscriptionLimits.canRefresh(providerId, rt.isUsingOAuth(providerId))
        : false
    }
  }

  async refreshSubscriptionLimits(
    providerId?: string,
    force = false
  ): Promise<ProviderSubscriptionLimits | null> {
    const rt = await this.authManager.getRuntime()
    let targetProvider = providerId?.trim() || undefined
    if (!targetProvider) {
      const pkgSvc = this.ensurePackageService()
      const defModel = this.resolveConfiguredFallbackModel(rt, pkgSvc.getSettingsManager())
      targetProvider = defModel?.provider
    }
    if (!targetProvider) return null

    const isUsingOAuth = rt.isUsingOAuth(targetProvider)
    if (!this.subscriptionLimits.canRefresh(targetProvider, isUsingOAuth)) {
      return this.subscriptionLimits.get(targetProvider)
    }

    return this.subscriptionLimits.refresh(
      targetProvider,
      {
        isUsingOAuth,
        getAccessToken: async () => {
          const resolved = await rt.getAuth(targetProvider).catch(() => undefined)
          return resolved?.auth.apiKey?.trim() || null
        }
      },
      {
        force,
        onFresh: (limits) => this.handleSubscriptionLimitsUpdated(limits)
      }
    )
  }

  clearSubscriptionLimits(providerId?: string): void {
    this.subscriptionLimits.clear(providerId)
    for (const managed of this.sessions.values()) {
      if (!providerId || managed.session.model?.provider === providerId) {
        this.emit({
          sessionId: managed.id,
          type: 'state_changed',
          state: this.buildLiveState(managed)
        })
      }
    }
  }

  private handleSubscriptionLimitsUpdated(limits: ProviderSubscriptionLimits): void {
    for (const managed of this.sessions.values()) {
      if (managed.session.model?.provider === limits.providerId) {
        this.emit({
          sessionId: managed.id,
          type: 'state_changed',
          state: this.buildLiveState(managed)
        })
      }
    }
  }

  async listModels(): Promise<PiModelInfo[]> {
    return this.authManager.listModels()
  }

  private assertSessionNotWorking(
    sessionId: string,
    managed: ManagedSession | undefined,
    what: 'model' | 'thinking level'
  ): void {
    if (
      managed?.busy ||
      managed?.session.isStreaming ||
      this.hasActiveVoiceDelegation(sessionId)
    ) {
      throw new Error(`Cannot change ${what} while the assistant is working.`)
    }
  }

  async setModel(
    sessionId: string,
    provider: string,
    modelId: string,
    windowId?: number
  ): Promise<PiSessionSummary> {
    this.assertSessionAccessible(sessionId, windowId)
    this.requireSessionFile(sessionId)
    this.assertSessionNotWorking(sessionId, this.sessions.get(sessionId), 'model')
    const rt = await this.authManager.getRuntime()
    const model = rt.getModel(provider, modelId)
    if (!model) {
      throw new Error(`Unknown model: ${provider}/${modelId}`)
    }

    const managed = await this.ensureManagedSession(sessionId)
    this.assertSessionAccessible(sessionId, windowId)
    this.requireSessionFile(sessionId)
    this.assertSessionNotWorking(sessionId, managed, 'model')

    const pkgSvc = this.ensurePackageService()
    pkgSvc.getSettingsManager().setDefaultModelAndProvider(provider, modelId)
    await pkgSvc.getSettingsManager().flush()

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
    this.requireSessionFile(sessionId)
    this.assertSessionNotWorking(sessionId, this.sessions.get(sessionId), 'thinking level')

    const managed = await this.ensureManagedSession(sessionId)
    this.assertSessionAccessible(sessionId, windowId)
    this.requireSessionFile(sessionId)
    this.assertSessionNotWorking(sessionId, managed, 'thinking level')

    const pkgSvc = this.ensurePackageService()
    pkgSvc.getSettingsManager().setDefaultThinkingLevel(level as ThinkingLevel)
    await pkgSvc.getSettingsManager().flush()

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
    this.requireSessionFile(sessionId)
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
    this.requireSessionFile(sessionId)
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
    this.requireSessionFile(sessionId)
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
    this.assertSessionAccessible(sessionId, windowId)
    this.requireSessionFile(sessionId)
    await managed.session.compact(customInstructions)
    this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
    this.maybeRecycleStaleSession(managed)
  }

  async listCommands(sessionId?: string): Promise<ExtensionCommandInfo[]> {
    await this.ensureResourcesLoaded()
    const commands: ExtensionCommandInfo[] = []
    const seen = new Set<string>()

    const managed = sessionId ? this.sessions.get(sessionId) : undefined
    const extRunner =
      managed && managed.resourceEpoch >= this.resourceEpoch
        ? managed.session.extensionRunner
        : undefined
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

  hasActiveTurn(): boolean {
    if (this.activeVoiceDelegations.size > 0) return true
    for (const managed of this.sessions.values()) {
      if (managed.busy || managed.session.isStreaming) return true
    }
    return false
  }

  async getVoiceContext(sessionId: string, windowId?: number): Promise<PiVoiceContext> {
    this.assertSessionAccessible(sessionId, windowId)
    if (windowId !== undefined && windowId > 0 && this.resolveSessionFile(sessionId)) {
      this.sessionLastWindow.set(sessionId, windowId)
    }
    const projectPath = this.requireProjectPath()
    const managed = await this.ensureManagedSession(sessionId)
    this.assertSessionAccessible(sessionId, windowId)
    this.requireSessionFile(sessionId)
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
      projectName: path.basename(projectPath) || projectPath,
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
    const projectPath = this.requireProjectPath()
    const managed = await this.ensureManagedSession(sessionId)
    await this.ensureResourcesLoaded()

    const pkgSvc = this.ensurePackageService()
    const settingsManager = pkgSvc.getSettingsManager()
    const modelRuntime = await this.authManager.getRuntime()

    const childSessionManager = SessionManager.inMemory(projectPath)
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

    const childResourceLoader = this.createResourceLoader(projectPath, settingsManager)
    await childResourceLoader.reload()

    const { session: childSession } = await createAgentSession({
      cwd: projectPath,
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
      this.maybeRecycleStaleSession(managed)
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
    this.requireSessionFile(sessionId)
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
    this.project.setSessionUnread(sessionId, unread === 'unread')
    if (userText) {
      managed.lastUserMessageAt = baseTs
    }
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
    this.repository.dispose()
    this.media.dispose()
    this.registry.clear()
    this.sessionLastWindow.clear()
    this.thinkingDurations.clear()
    for (const delegation of [...this.activeVoiceDelegations.values()]) {
      delegation.aborted = true
      await delegation.abort().catch(() => undefined)
    }
    this.activeVoiceDelegations.clear()
    this.extensionManager.setMcpPort(null)
    this.extensionManager.getSettingsStore().setProjectTrustEnsurer(undefined)
    this.unsubPkgProgress?.()
    this.unsubPkgProgress = null
    this.mcpAuthListeners.clear()
    await this.mcpService.dispose()
    await this.disposeActiveSessions()
    await Promise.allSettled([...this.recyclingSessions.values()])
    this.recyclingSessions.clear()
    this.resourceLoader = null
    this.resourceLoaderProjectPath = null
    this.pendingExtensionCacheReset = false
    this.packageService = null
    this.resourcesReadyPromise = null
  }

  // ===========================================================================
  // Internals: AgentSession creation, UIContext binding & event mapping
  // ===========================================================================

  private resolveSessionFile(id: string): string | null {
    const project = this.project.getProjectPath()
    if (!project) return null
    this.repository.configure(project)
    const managed = this.sessions.get(id)
    const file = managed?.sessionFile ?? this.registry.opened.get(id)?.getSessionFile()
    if (!file) return this.repository.find(id)
    const status = this.repository.inspect(id, file)
    if (status === 'valid') {
      if (managed) managed.persisted = true
      return file
    }
    if (status === 'unavailable') return null
    if (status === 'missing' && managed && !managed.persisted &&
        !managed.sessionManager.getEntries().some(entry => entry.type === 'message' &&
          (entry.message.role === 'user' || entry.message.role === 'assistant'))) return file
    this.forgetSession(id)
    return null
  }

  private requireSessionFile(id: string): string {
    const file = this.resolveSessionFile(id)
    if (!file) throw new Error('Session is missing or does not belong to this project.')
    return file
  }

  private async ensureManagedSession(id: string): Promise<ManagedSession> {
    const pendingRecycle = this.recyclingSessions.get(id)
    if (pendingRecycle) await pendingRecycle
    const file = this.requireSessionFile(id)
    const existing = this.sessions.get(id)
    if (existing) {
      if (
        existing.resourceEpoch < this.resourceEpoch &&
        !this.isManagedSessionActive(existing)
      ) {
        if (existing.persisted) {
          await this.recycleManagedSession(existing, { preserveOpened: true })
        } else {
          const { sessionFile, sessionManager, title, userRenamed } = existing
          await this.recycleManagedSession(existing)
          return this.registry.load(id, () =>
            this.openManagedSession(id, sessionFile, sessionManager, title, userRenamed, false)
          )
        }
      } else {
        return existing
      }
    }
    return this.registry.load(id, async () => {
      const manager = this.registry.opened.get(id) ?? this.repository.open(id, file)
      const disk = this.repository.summary(id, file)
      if (!disk || manager.getSessionId() !== id) throw new Error('Session changed while opening.')
      return this.openManagedSession(id, file, manager, manager.getSessionName() ?? disk.title, false, true)
    })
  }

  private async openManagedSession(
    sessionId: string,
    sessionFile: string,
    sessionManager: SessionManager,
    title: string,
    explicitTitle = false,
    persisted = false
  ): Promise<ManagedSession> {
    await this.ensureResourcesLoaded()
    const resourceEpoch = this.resourceEpoch
    const projectPath = this.requireProjectPath()
    const pkgSvc = this.ensurePackageService()
    const settingsManager = pkgSvc.getSettingsManager()
    const modelRuntime = await this.authManager.getRuntime()

    const sessionResourceLoader = this.createResourceLoader(projectPath, settingsManager)
    await sessionResourceLoader.reload()

    const sessionChanged = (): boolean => {
      const current = this.registry.opened.get(sessionId)
      return this.disposed || (persisted && (
        (current !== undefined && current !== sessionManager) ||
        this.repository.inspect(sessionId, sessionFile) !== 'valid'
      ))
    }
    if (sessionChanged()) {
      throw new Error('Session changed while loading resources.')
    }
    const { session } = await createAgentSession({
      cwd: projectPath,
      agentDir: this.agentDir,
      modelRuntime,
      resourceLoader: sessionResourceLoader,
      sessionManager,
      settingsManager
    })

    if (!session.model || !modelRuntime.hasConfiguredAuth(session.model.provider)) {
      const fallback = this.resolveConfiguredFallbackModel(modelRuntime, settingsManager)
      if (fallback) {
        await session.setModel(fallback)
      }
    }

    const hasPriorMessages = session.messages.length > 0

    const managed: ManagedSession = {
      id: sessionId,
      sessionFile,
      session,
      sessionManager,
      unsubscribe: () => {},
      resourceEpoch,
      activePrompts: 0,
      busy: false,
      isCompacting: false,
      isRetrying: false,
      thinkingStartedAt: null,
      thinkingDurationMs: 0,
      activeTools: new Map(),
      toolOutputs: new Map(),
      pendingDialog: null,
      pendingChatBlock: null,
      composerEditorText: '',
      toolsExpanded: false,
      title,
      createdAt: Date.now(),
      lastUserMessageAt: null,
      persisted,
      pendingAutoTitle: null,
      hasAutoTitled: hasPriorMessages,
      userRenamed: explicitTitle,
      titleAbortController: null,
      suppressQueueUpdates: false,
      queueMutationChain: Promise.resolve(),
      queuedImages: new Map()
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

    if (sessionChanged()) {
      managed.unsubscribe()
      await this.shutdownAndDisposeSession(session)
      throw new Error('Session changed while opening.')
    }
    this.registry.opened.delete(sessionId)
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
      apiVersion: 2,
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
      case 'entry_appended': {
        if (event.entry.type === 'message') {
          if (event.entry.message.role === 'user' || event.entry.message.role === 'assistant') {
            managed.persisted = true
          }
          if (!managed.busy) this.emit({ sessionId, type: 'transcript_changed' })
        }
        break
      }

      case 'agent_start': {
        managed.busy = true
        managed.activeTools.clear()
        managed.toolOutputs.clear()
        this.emit({ sessionId, type: 'agent_start' })
        this.emitSessionStatus(managed)
        this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
        break
      }

      case 'agent_end': {
        managed.busy = false
        if (!this.resolveSessionFile(sessionId)) return
        if (managed.session.pendingMessageCount > 0) {
          managed.session.clearQueue()
          managed.queuedImages.clear()
          this.media.releaseSession(sessionId)
        }
        this.cancelPendingPrompts(managed)
        this.emit({ sessionId, type: 'agent_end' })
        const unread = !this.isSessionViewed(sessionId) ? 'unread' : 'idle'
        this.project.setSessionUnread(sessionId, unread === 'unread')
        const updated = this.refreshSessionSummary(sessionId, { status: unread })
        this.emit({ sessionId, type: 'session_updated', session: updated })
        this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
        this.finalizePendingAutoTitle(managed)
        this.maybeRecycleStaleSession(managed)
        break
      }

      case 'message_start': {
        const mapped = this.mapAgentMessage(event.message, managed.activeTools)
        if (mapped?.role === 'assistant') {
          managed.thinkingStartedAt = null
          managed.thinkingDurationMs = 0
        }
        if (mapped) {
          this.emit({ sessionId, type: 'message_start', message: mapped })
        }
        break
      }

      case 'message_update': {
        const sub = event.assistantMessageEvent
        if (sub.type === 'thinking_start') {
          managed.thinkingStartedAt ??= Date.now()
        } else if (sub.type === 'thinking_delta') {
          managed.thinkingStartedAt ??= Date.now()
          this.emit({ sessionId, type: 'thinking_delta', delta: sub.delta })
        } else if (sub.type === 'thinking_end') {
          if (managed.thinkingStartedAt !== null) {
            managed.thinkingDurationMs += Math.max(0, Date.now() - managed.thinkingStartedAt)
            managed.thinkingStartedAt = null
          }
        } else if (sub.type === 'text_delta') {
          if (managed.thinkingStartedAt !== null) {
            managed.thinkingDurationMs += Math.max(0, Date.now() - managed.thinkingStartedAt)
            managed.thinkingStartedAt = null
          }
          this.emit({ sessionId, type: 'text_delta', delta: sub.delta })
        } else if (sub.type === 'toolcall_start' || sub.type === 'toolcall_delta') {
          if (managed.thinkingStartedAt !== null) {
            managed.thinkingDurationMs += Math.max(0, Date.now() - managed.thinkingStartedAt)
            managed.thinkingStartedAt = null
          }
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
          const out = extractToolResultOutput(event.message)
          if (out.fullText !== undefined) managed.toolOutputs.set(toolCallId, out.fullText)
          const outputTruncated = out.preview !== undefined ? out.truncated : prev?.outputTruncated
          const nextActivity: PiToolActivity = {
            toolCallId,
            toolName:
              typeof event.message.toolName === 'string'
                ? event.message.toolName
                : prev?.toolName ?? '',
            args: prev?.args,
            status: isError ? 'error' : 'done',
            isError,
            outputPreview: out.preview ?? prev?.outputPreview,
            ...(outputTruncated ? { outputTruncated: true } : {}),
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
          if (mapped.role === 'assistant') {
            if (managed.thinkingStartedAt !== null) {
              managed.thinkingDurationMs += Math.max(0, Date.now() - managed.thinkingStartedAt)
              managed.thinkingStartedAt = null
            }
            if (mapped.thinking && managed.thinkingDurationMs > 0) {
              mapped.thinkingDurationMs = managed.thinkingDurationMs
              if (this.thinkingDurations.size > 2000) {
                const oldest = this.thinkingDurations.keys().next().value
                if (oldest !== undefined) this.thinkingDurations.delete(oldest)
              }
              this.thinkingDurations.set(
                `${sessionId}:${mapped.timestamp}:${mapped.thinking}`,
                managed.thinkingDurationMs
              )
            }
            managed.thinkingDurationMs = 0
          }
          if (managed.pendingAutoTitle && mapped.role === 'assistant') {
            if (mapped.text.trim().length > 0) {
              managed.pendingAutoTitle.assistantResponseParts.push(mapped.text)
            }
            if (mapped.errorMessage && mapped.errorMessage.trim().length > 0) {
              managed.pendingAutoTitle.errorMessages.push(mapped.errorMessage)
            }
          }
          this.emit({ sessionId, type: 'message_end', message: mapped })
          if (event.message.role === 'user') this.media.previewReady(sessionId, event.message.content)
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
        const out = extractToolResultOutput(event.partialResult)
        if (out.fullText !== undefined) managed.toolOutputs.set(event.toolCallId, out.fullText)
        const outputTruncated = out.preview !== undefined ? out.truncated : prev?.outputTruncated
        const activity: PiToolActivity = {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: prev?.args ?? (isRecord(event.args) ? event.args : undefined),
          status: 'running',
          outputPreview: out.preview ?? prev?.outputPreview,
          ...(outputTruncated ? { outputTruncated: true } : {}),
          details: isRecord(event.partialResult) ? event.partialResult.details : prev?.details,
          startedAt: prev?.startedAt ?? Date.now()
        }
        managed.activeTools.set(event.toolCallId, activity)
        this.emit({ sessionId, type: 'tool_update', activity })
        break
      }

      case 'tool_execution_end': {
        const prev = managed.activeTools.get(event.toolCallId)
        const out = extractToolResultOutput(event.result)
        if (out.fullText !== undefined) managed.toolOutputs.set(event.toolCallId, out.fullText)
        const outputTruncated = out.preview !== undefined ? out.truncated : prev?.outputTruncated
        const activity: PiToolActivity = {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: prev?.args,
          status: event.isError ? 'error' : 'done',
          isError: Boolean(event.isError),
          outputPreview: out.preview ?? prev?.outputPreview,
          ...(outputTruncated ? { outputTruncated: true } : {}),
          details: isRecord(event.result) ? event.result.details : prev?.details,
          startedAt: prev?.startedAt ?? Date.now(),
          endedAt: Date.now()
        }
        managed.activeTools.set(event.toolCallId, activity)
        this.emit({ sessionId, type: 'tool_end', activity })
        break
      }

      case 'queue_update': {
        if (managed.suppressQueueUpdates) break
        // Prune tracked queued images for drained items so stale images never leak onto later messages.
        const activeCounts = new Map<string, number>()
        for (const text of event.steering) {
          const k = `steer:${text}`
          activeCounts.set(k, (activeCounts.get(k) ?? 0) + 1)
        }
        for (const text of event.followUp) {
          const k = `followUp:${text}`
          activeCounts.set(k, (activeCounts.get(k) ?? 0) + 1)
        }
        for (const [key, bucket] of managed.queuedImages.entries()) {
          const keep = activeCounts.get(key) ?? 0
          if (keep <= 0) {
            managed.queuedImages.delete(key)
          } else if (bucket.length > keep) {
            bucket.splice(0, bucket.length - keep)
          }
        }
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
        if (!event.aborted) this.emit({ sessionId, type: 'transcript_changed' })
        this.emit({
          sessionId,
          type: 'compaction_end',
          aborted: event.aborted,
          errorMessage: event.errorMessage
        })
        this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
        this.maybeRecycleStaleSession(managed)
        break
      }

      case 'auto_retry_start': {
        managed.isRetrying = true
        this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
        break
      }

      case 'auto_retry_end': {
        managed.isRetrying = false
        this.emit({ sessionId, type: 'state_changed', state: this.buildLiveState(managed) })
        this.maybeRecycleStaleSession(managed)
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
    return mapAgentMessage(raw, activeTools, {
      projectPath: this.project.getProjectPath(),
      piframeHomeDir: this.piframeHomeDir,
      checkDisk: true
    })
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
      queuedSteering: [...s.getSteeringMessages()],
      queuedFollowUp: [...s.getFollowUpMessages()],
      stats,
      subscriptionLimits: m?.provider ? this.subscriptionLimits.get(m.provider) : null,
      canRefreshSubscriptionLimits: m?.provider
        ? this.subscriptionLimits.canRefresh(
            m.provider,
            s.modelRuntime.isUsingOAuth(m.provider)
          )
        : false
    }
  }

  private buildInMemorySessionSummary(managed: ManagedSession): PiSessionSummary {
    const status: PiSessionStatus =
      managed.pendingDialog || managed.pendingChatBlock
        ? 'awaiting_input'
        : managed.busy || this.hasActiveVoiceDelegation(managed.id)
          ? 'working'
          : this.project.isSessionUnread(managed.id)
            ? 'unread'
            : 'idle'
    return {
      id: managed.id,
      sessionFile: managed.sessionFile,
      title: managed.title,
      createdAt: managed.createdAt,
      updatedAt: managed.lastUserMessageAt ?? managed.createdAt,
      lastUserMessageAt: managed.lastUserMessageAt,
      messageCount: managed.session.messages.length,
      provider: managed.session.model?.provider ?? null,
      modelId: managed.session.model?.id ?? null,
      thinkingLevel: asThinkingLevel(managed.session.thinkingLevel ?? 'medium'),
      status,
      ownerWindowId: this.registry.owner(managed.id)
    }
  }

  private isManagedSessionActive(managed: ManagedSession): boolean {
    return (
      managed.busy ||
      managed.activePrompts > 0 ||
      !managed.session.isIdle ||
      Boolean(managed.session.isStreaming) ||
      managed.session.pendingMessageCount > 0 ||
      managed.isCompacting ||
      managed.isRetrying ||
      Boolean(managed.session.isCompacting) ||
      Boolean(managed.session.isRetrying) ||
      (typeof managed.session.retryAttempt === 'number' && managed.session.retryAttempt > 0) ||
      managed.pendingDialog !== null ||
      managed.pendingChatBlock !== null ||
      this.hasActiveVoiceDelegation(managed.id)
    )
  }

  private scanSessions(unread: ReadonlySet<string>, fromWatcher: boolean) {
    this.repository.configure(this.requireProjectPath())
    const scan = this.repository.scan(unread)
    const seen = new Set(scan.summaries.map(item => item.id))
    this.registry.reconcile(seen, scan.missing, (id, previousFile) => {
      if (!previousFile) {
        this.resolveSessionFile(id)
        return
      }
      const status = this.repository.inspect(id, previousFile)
      if (status === 'missing' || status === 'invalid') this.forgetSession(id)
    })
    // A window can request the list before the debounced watcher runs. Forward
    // those changes too, without broadcasting the entire initial catalog.
    if (!fromWatcher && scan.initial) return scan
    for (const disk of scan.changed) {
      this.searchIndex.invalidate(disk.id)
      const managed = this.sessions.get(disk.id)
      if (managed && this.isManagedSessionActive(managed)) continue
      this.emit({
        sessionId: disk.id, type: 'session_updated',
        session: { ...disk, ownerWindowId: this.registry.owner(disk.id) }
      })
    }
    return scan
  }

  private handleExternalSessionsChange(): void {
    if (this.disposed || !this.project.getProjectPath()) return
    this.scanSessions(new Set(this.project.getUnreadSessionIds()), true)
  }

  private refreshSessionSummary(
    sessionId: string,
    overrides: Partial<PiSessionSummary> = {}
  ): PiSessionSummary {
    const managed = this.sessions.get(sessionId)
    const sessionFile = this.resolveSessionFile(sessionId)
    const disk = sessionFile ? this.repository.summary(sessionId, sessionFile) : null
    const now = Date.now()

    const unreadStatus: PiSessionStatus = this.project.isSessionUnread(sessionId) ? 'unread' : 'idle'
    const liveStatus: PiSessionStatus = managed
      ? managed.pendingDialog || managed.pendingChatBlock
        ? 'awaiting_input'
        : managed.busy || this.hasActiveVoiceDelegation(sessionId)
          ? 'working'
          : unreadStatus
      : unreadStatus

    const base: PiSessionSummary = disk
      ? { ...disk, status: liveStatus }
      : managed
        ? this.buildInMemorySessionSummary(managed)
        : {
            id: sessionId,
            sessionFile: sessionFile ?? '',
            title: 'New chat',
            createdAt: now,
            updatedAt: now,
            lastUserMessageAt: null,
            messageCount: 0,
            provider: null,
            modelId: null,
            thinkingLevel: 'medium',
            status: unreadStatus
          }

    // Never write window or streaming state back into the disk cache.
    return {
      ...base,
      ...overrides,
      updatedAt: now,
      ownerWindowId: this.registry.owner(sessionId)
    }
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

    const projectPath = this.project.getProjectPath()
    if (projectPath && this.project.setProjectTrusted) {
      const trust = evaluateProjectTrust(projectPath, { piAgentDir: this.agentDir })
      this.project.setProjectTrusted(projectPath, trust.state === 'approved')
    }
    const config = this.project.getSettings().threadTitleGeneration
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

      this.requireSessionFile(sessionId)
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
        this.maybeRecycleStaleSession(managed)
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

  private async disposeManagedSession(
    managed: ManagedSession,
    options?: { emitEndedIfBusy?: boolean }
  ): Promise<void> {
    const wasBusy = managed.busy || managed.session.isStreaming
    managed.busy = false
    this.sessions.delete(managed.id)
    this.media.releaseSession(managed.id)
    managed.pendingAutoTitle = null
    managed.titleAbortController?.abort()
    managed.titleAbortController = null
    this.cancelPendingPrompts(managed)
    managed.unsubscribe()
    await this.shutdownAndDisposeSession(managed.session)

    if (options?.emitEndedIfBusy && wasBusy && !this.disposed) {
      const sessionFile = this.resolveSessionFile(managed.id)
      if (
        sessionFile &&
        this.registry.owner(managed.id) !== null &&
        !this.registry.opened.has(managed.id)
      ) {
        this.registry.opened.set(managed.id, managed.sessionManager)
      }
      this.emit({ sessionId: managed.id, type: 'agent_end' })
      if (sessionFile) {
        const unread = !this.isSessionViewed(managed.id) ? 'unread' : 'idle'
        this.project.setSessionUnread(managed.id, unread === 'unread')
        const updated = this.refreshSessionSummary(managed.id, { status: unread })
        this.emit({ sessionId: managed.id, type: 'session_updated', session: updated })
        const live = await this.getLiveState(managed.id).catch(() => null)
        if (live) {
          this.emit({ sessionId: managed.id, type: 'state_changed', state: live })
        }
      }
    }
  }

  private async recycleManagedSession(
    managed: ManagedSession,
    options?: { preserveOpened?: boolean }
  ): Promise<void> {
    if (this.sessions.get(managed.id) !== managed) {
      const pending = this.recyclingSessions.get(managed.id)
      if (pending) await pending
      return
    }
    if (
      !this.disposed &&
      managed.persisted &&
      (options?.preserveOpened || this.registry.owner(managed.id) !== null)
    ) {
      this.registry.opened.set(managed.id, managed.sessionManager)
    }
    const pending = this.disposeManagedSession(managed)
    this.recyclingSessions.set(managed.id, pending)
    try {
      await pending
    } finally {
      if (this.recyclingSessions.get(managed.id) === pending) {
        this.recyclingSessions.delete(managed.id)
      }
    }
  }

  private maybeRecycleStaleSession(managed: ManagedSession): void {
    if (this.disposed) return
    if (this.sessions.get(managed.id) !== managed) return
    if (managed.resourceEpoch >= this.resourceEpoch) return
    if (!managed.persisted) return
    if (this.isManagedSessionActive(managed) || managed.titleAbortController) return
    void this.recycleManagedSession(managed)
  }

  private async disposeIdleSessions(staleBeforeEpoch?: number): Promise<void> {
    const all = [...this.sessions.values()]
    for (const managed of all) {
      if (!managed.persisted) continue
      if (this.isManagedSessionActive(managed) || managed.titleAbortController) continue
      if (staleBeforeEpoch !== undefined && managed.resourceEpoch >= staleBeforeEpoch) continue
      await this.recycleManagedSession(managed)
    }
  }

  private async disposeActiveSessions(): Promise<void> {
    const all = [...this.sessions.values()]
    for (const managed of all) {
      if (!this.disposed && managed.persisted && this.registry.owner(managed.id) !== null) {
        this.registry.opened.set(managed.id, managed.sessionManager)
      }
      await this.disposeManagedSession(managed, { emitEndedIfBusy: !this.disposed })
    }
  }
}
