/**
 * Native llama.cpp router client and Pi Provider adapter for piframe.
 * Talks directly to a local llama.cpp router server (`llama serve`), discovers
 * GGUF models and thinking capabilities, and supports loading/unloading models.
 */

import {
  type ApiKeyCredential,
  type AuthContext,
  type AuthResult,
  isModelType,
  type Model,
  type OpenAICompletionsCompat,
  type Provider,
  type ProviderStreamOptions,
  type RefreshModelsContext,
  type ThinkingLevelMap
} from '@earendil-works/pi-ai'
import { stream, streamSimple } from '@earendil-works/pi-ai/compat'
import type { LlamaRouterModelInfo, LlamaRouterModelStatus } from '../../shared/types'

export const LLAMA_PROVIDER_ID = 'llama.cpp'
export const DEFAULT_LLAMA_SERVER_URL = 'http://127.0.0.1:9931'

export interface LlamaModelInfo {
  id: string
  aliases?: string[]
  status: {
    value: LlamaRouterModelStatus
    args?: string[]
    failed?: boolean
    exit_code?: number
  }
  architecture?: {
    input_modalities?: string[]
    output_modalities?: string[]
  }
  context_length?: number
  meta?: {
    n_ctx?: number
    n_ctx_train?: number
    size?: number
    ftype?: string
  }
}

export interface LlamaServerProps {
  models_autoload?: boolean
  chat_template?: string
  chat_template_caps?: {
    reasoning_effort_levels?: string[]
  }
}

const VALID_STATUSES: ReadonlySet<string> = new Set([
  'unloaded',
  'loading',
  'loaded',
  'downloading',
  'sleeping'
])

function isLlamaModelInfo(value: unknown): value is LlamaModelInfo {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { id?: unknown; status?: { value?: unknown } }
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.status?.value === 'string' &&
    VALID_STATUSES.has(candidate.status.value)
  )
}

function errorMessageFromPayload(payload: unknown, fallback: string): string {
  if (typeof payload !== 'object' || payload === null) return fallback
  const error = (payload as { error?: unknown }).error
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message.trim()
  }
  if (typeof error === 'string' && error.trim()) return error.trim()
  return fallback
}

function connectionErrorDetail(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined
  if (cause instanceof Error && cause.message) return cause.message
  if (cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string') {
    return cause.code
  }
  return error instanceof Error ? error.message : String(error)
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Cancelled'))
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('Cancelled'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function normalizeLlamaServerUrl(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) {
    throw new Error('llama.cpp server URL must not be empty.')
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error(`Invalid llama.cpp server URL: ${trimmed}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('llama.cpp server URL must use http:// or https://.')
  }
  url.hash = ''
  url.search = ''
  url.pathname = url.pathname.replace(/\/+$/u, '').replace(/\/v1$/u, '') || '/'
  return url.toString().replace(/\/$/u, '')
}

export function llamaInferenceUrl(serverUrl: string): string {
  return `${normalizeLlamaServerUrl(serverUrl)}/v1`
}

export function credentialLlamaServerUrl(credential: ApiKeyCredential | undefined): string | undefined {
  const value = credential?.env?.LLAMA_BASE_URL
  return typeof value === 'string' && value.trim() ? normalizeLlamaServerUrl(value) : undefined
}

export function resolveConfiguredLlamaServerUrl(
  credential: ApiKeyCredential | undefined,
  envServerUrl: string | undefined
): string | undefined {
  const raw = credentialLlamaServerUrl(credential) ?? envServerUrl?.trim()
  return raw ? normalizeLlamaServerUrl(raw) : undefined
}

function isDecisionModel(model: LlamaModelInfo): boolean {
  return model.architecture?.output_modalities?.includes('decisions') === true
}

function isChatModel(model: LlamaModelInfo): boolean {
  return !isDecisionModel(model) || model.architecture?.output_modalities?.includes('text') === true
}

function modelIsSelectable(model: LlamaModelInfo, routerAutoload: boolean): boolean {
  if (model.status.value === 'loaded' || model.status.value === 'sleeping') return true
  return routerAutoload && model.status.value === 'unloaded' && !model.status.failed
}

function configuredContextWindow(model: LlamaModelInfo): number | undefined {
  const args = model.status.args ?? []
  for (let i = 0; i < args.length - 1; i += 1) {
    const flag = args[i]
    if (flag !== '--ctx-size' && flag !== '-c' && flag !== '-ctx') continue
    const value = Number(args[i + 1])
    if (Number.isSafeInteger(value) && value > 0) return value
  }
  return undefined
}

function contextWindowOf(model: LlamaModelInfo, cachedContextWindow?: number): number {
  const runtimeCtx = model.meta?.n_ctx
  if (runtimeCtx && runtimeCtx > 0) return runtimeCtx
  const configured = configuredContextWindow(model)
  if (configured) return configured
  if (cachedContextWindow && cachedContextWindow > 0) return cachedContextWindow
  const training = model.meta?.n_ctx_train ?? model.context_length
  return training && training > 0 ? training : 128000
}

interface LlamaThinking {
  reasoning: boolean
  thinkingLevelMap?: ThinkingLevelMap
  compat: Pick<OpenAICompletionsCompat, 'supportsReasoningEffort' | 'thinkingFormat' | 'chatTemplateKwargs'>
}

const NO_THINKING: LlamaThinking = {
  reasoning: false,
  compat: { supportsReasoningEffort: false }
}

const EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

const EFFORT_KWARGS: OpenAICompletionsCompat['chatTemplateKwargs'] = {
  enable_thinking: { $var: 'thinking.enabled' },
  reasoning_effort: { $var: 'thinking.effort' }
}

function thinkingFromProps(props: LlamaServerProps): LlamaThinking {
  const levels = props.chat_template_caps?.reasoning_effort_levels ?? []
  if (EFFORT_LEVELS.some((level) => levels.includes(level))) {
    const thinkingLevelMap: ThinkingLevelMap = levels.includes('none') ? { off: 'none' } : {}
    for (const level of EFFORT_LEVELS) {
      thinkingLevelMap[level] = levels.includes(level) ? level : null
    }
    return {
      reasoning: true,
      thinkingLevelMap,
      compat: {
        supportsReasoningEffort: false,
        thinkingFormat: 'chat-template',
        chatTemplateKwargs: EFFORT_KWARGS
      }
    }
  }
  if (props.chat_template?.includes('enable_thinking')) {
    return {
      reasoning: true,
      thinkingLevelMap: {
        off: 'off',
        minimal: null,
        low: null,
        medium: 'medium',
        high: null,
        xhigh: null
      },
      compat: {
        supportsReasoningEffort: false,
        thinkingFormat: 'qwen-chat-template'
      }
    }
  }
  return NO_THINKING
}

function storedThinking(model: Model<'openai-completions'>): LlamaThinking {
  return {
    reasoning: model.reasoning,
    ...(model.thinkingLevelMap && { thinkingLevelMap: model.thinkingLevelMap }),
    compat: {
      supportsReasoningEffort: model.compat?.supportsReasoningEffort ?? false,
      ...(model.compat?.thinkingFormat && { thinkingFormat: model.compat.thinkingFormat }),
      ...(model.compat?.chatTemplateKwargs && { chatTemplateKwargs: model.compat.chatTemplateKwargs })
    }
  }
}

function toPiModel(
  model: LlamaModelInfo,
  serverUrl: string,
  thinking: LlamaThinking = NO_THINKING,
  cachedContextWindow?: number
): Model<'openai-completions'> {
  const contextWindow = contextWindowOf(model, cachedContextWindow)
  return {
    id: model.id,
    name: model.id,
    api: 'openai-completions',
    provider: LLAMA_PROVIDER_ID,
    baseUrl: llamaInferenceUrl(serverUrl),
    reasoning: thinking.reasoning,
    ...(thinking.thinkingLevelMap && { thinkingLevelMap: thinking.thinkingLevelMap }),
    input: model.architecture?.input_modalities?.includes('image') ? ['text', 'image'] : ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
    maxTokens: contextWindow,
    compat: {
      supportsStore: false,
      supportsUsageInStreaming: true,
      supportsStrictMode: false,
      maxTokensField: 'max_tokens',
      ...thinking.compat
    }
  }
}

export function toLlamaRouterModelInfos(
  catalog: readonly LlamaModelInfo[],
  routerAutoload: boolean
): LlamaRouterModelInfo[] {
  const statusOrder: Record<LlamaRouterModelStatus, number> = {
    loaded: 0,
    loading: 1,
    sleeping: 2,
    downloading: 3,
    unloaded: 4
  }
  return catalog
    .filter(isChatModel)
    .map((model) => ({
      id: model.id,
      status: model.status.value,
      failed: Boolean(model.status.failed),
      contextWindow: contextWindowOf(model),
      vision: model.architecture?.input_modalities?.includes('image') === true,
      video: model.architecture?.input_modalities?.includes('video') === true,
      selectable: modelIsSelectable(model, routerAutoload)
    }))
    .sort((a, b) => {
      const byStatus = statusOrder[a.status] - statusOrder[b.status]
      return byStatus !== 0 ? byStatus : a.id.localeCompare(b.id)
    })
}

export class LlamaRouterClient {
  readonly serverUrl: string
  private readonly apiKey: string | undefined
  private readonly fetchImpl: typeof fetch

  constructor(serverUrl: string, apiKey?: string, fetchImpl: typeof fetch = fetch) {
    this.serverUrl = normalizeLlamaServerUrl(serverUrl)
    this.apiKey = apiKey?.trim() || undefined
    this.fetchImpl = fetchImpl
  }

  private async request(path: string, init: RequestInit = {}): Promise<unknown> {
    const headers = new Headers(init.headers)
    if (init.body !== undefined) headers.set('Content-Type', 'application/json')
    if (this.apiKey) headers.set('Authorization', `Bearer ${this.apiKey}`)

    const timeout = AbortSignal.timeout(15_000)
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout

    let response: Response
    try {
      response = await this.fetchImpl(`${this.serverUrl}${path}`, { ...init, headers, signal })
    } catch (error) {
      if (init.signal?.aborted) throw error
      throw new Error(
        `Could not reach llama.cpp server at ${this.serverUrl}: ${connectionErrorDetail(error)}`,
        { cause: error }
      )
    }

    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      payload = undefined
    }
    if (!response.ok) {
      throw new Error(errorMessageFromPayload(payload, `llama.cpp returned HTTP ${response.status}`))
    }
    return payload
  }

  async list(options: { reload?: boolean; signal?: AbortSignal } = {}): Promise<LlamaModelInfo[]> {
    const payload = await this.request(`/models${options.reload ? '?reload=1' : ''}`, {
      signal: options.signal
    })
    if (
      typeof payload !== 'object' ||
      payload === null ||
      !Array.isArray((payload as { data?: unknown }).data)
    ) {
      throw new Error('llama.cpp returned an invalid model catalog.')
    }
    const data = (payload as { data: unknown[] }).data
    if (!data.every(isLlamaModelInfo)) {
      throw new Error(
        'Server is not running in llama.cpp router mode. Start `llama serve` without -m / --model.'
      )
    }
    return data
  }

  async props(options: { model?: string; signal?: AbortSignal } = {}): Promise<LlamaServerProps> {
    const query = options.model
      ? `?${new URLSearchParams({ model: options.model, autoload: 'false' })}`
      : ''
    const payload = await this.request(`/props${query}`, { signal: options.signal })
    if (typeof payload !== 'object' || payload === null) return {}
    const record = payload as Record<string, unknown>
    const caps = record.chat_template_caps
    const levels =
      typeof caps === 'object' && caps !== null
        ? (caps as { reasoning_effort_levels?: unknown }).reasoning_effort_levels
        : undefined
    return {
      ...(typeof record.models_autoload === 'boolean'
        ? { models_autoload: record.models_autoload }
        : {}),
      ...(typeof record.chat_template === 'string' ? { chat_template: record.chat_template } : {}),
      ...(Array.isArray(levels)
        ? {
            chat_template_caps: {
              reasoning_effort_levels: levels.filter(
                (level): level is string => typeof level === 'string'
              )
            }
          }
        : {})
    }
  }

  async isAutoloadEnabled(catalog: readonly LlamaModelInfo[], signal?: AbortSignal): Promise<boolean> {
    if (!catalog.some((model) => model.status.value === 'unloaded')) return false
    try {
      return (await this.props({ signal })).models_autoload === true
    } catch {
      return false
    }
  }

  async loadAndWait(modelId: string, signal?: AbortSignal): Promise<LlamaModelInfo> {
    await this.request('/models/load', {
      method: 'POST',
      body: JSON.stringify({ model: modelId }),
      signal
    })
    const deadline = Date.now() + 180_000
    while (Date.now() < deadline) {
      if (signal?.aborted) throw signal.reason ?? new Error('Cancelled')
      const entry = (await this.list({ signal })).find((candidate) => candidate.id === modelId)
      if (entry?.status.value === 'loaded') return entry
      if (entry?.status.failed) {
        throw new Error(
          entry.status.exit_code === undefined
            ? `Failed to load model '${modelId}'.`
            : `Model '${modelId}' exited with code ${entry.status.exit_code}.`
        )
      }
      await sleep(250, signal)
    }
    throw new Error(`Timed out waiting for llama.cpp model '${modelId}' to load.`)
  }

  async unloadAndWait(modelId: string, signal?: AbortSignal): Promise<void> {
    await this.request('/models/unload', {
      method: 'POST',
      body: JSON.stringify({ model: modelId }),
      signal
    })
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      if (signal?.aborted) throw signal.reason ?? new Error('Cancelled')
      const entry = (await this.list({ signal })).find((candidate) => candidate.id === modelId)
      if (!entry || entry.status.value === 'unloaded') return
      await sleep(150, signal)
    }
    throw new Error(`Timed out waiting for llama.cpp model '${modelId}' to unload.`)
  }
}

export interface PiframeLlamaProviderController {
  provider: Provider<'openai-completions'>
  getLastRouterSnapshot(): { catalog: readonly LlamaModelInfo[]; routerAutoload: boolean } | null
  modelSupportsVideo(modelId: string): boolean
  clearSnapshot(): void
}

export function createPiframeLlamaProvider(
  fetchImpl: typeof fetch = fetch
): PiframeLlamaProviderController {
  let models: readonly Model<'openai-completions'>[] = []
  let lastSnapshot: { catalog: readonly LlamaModelInfo[]; routerAutoload: boolean } | null = null
  const videoModels = new Set<string>()

  const resolveServerUrl = async (
    ctx: AuthContext,
    credential: ApiKeyCredential | undefined
  ): Promise<string | undefined> => {
    return resolveConfiguredLlamaServerUrl(credential, await ctx.env('LLAMA_BASE_URL'))
  }

  const provider: Provider<'openai-completions'> = {
    id: LLAMA_PROVIDER_ID,
    name: 'llama.cpp',
    baseUrl: llamaInferenceUrl(DEFAULT_LLAMA_SERVER_URL),
    auth: {
      apiKey: {
        name: 'llama.cpp server',
        check: async ({ ctx, credential }) => {
          const serverUrl = await resolveServerUrl(ctx, credential)
          return serverUrl
            ? { type: 'api_key', source: credential ? 'stored credential' : 'LLAMA_BASE_URL' }
            : undefined
        },
        resolve: async ({ ctx, credential }): Promise<AuthResult | undefined> => {
          const serverUrl = await resolveServerUrl(ctx, credential)
          if (!serverUrl) return undefined
          const apiKey = credential?.key ?? (await ctx.env('LLAMA_API_KEY')) ?? 'local'
          return {
            auth: { apiKey, baseUrl: llamaInferenceUrl(serverUrl) },
            env: { ...credential?.env, LLAMA_BASE_URL: serverUrl },
            source: credential ? 'stored credential' : 'LLAMA_BASE_URL'
          }
        }
      }
    },
    getModels: () => models,
    refreshModels: async (context: RefreshModelsContext): Promise<void> => {
      const credential = context.credential?.type === 'api_key' ? context.credential : undefined
      const serverUrl = resolveConfiguredLlamaServerUrl(credential, process.env.LLAMA_BASE_URL)
      if (!serverUrl) {
        await context.publish({
          persist: { models: [], checkedAt: Date.now() },
          update: () => {
            models = []
            lastSnapshot = null
            videoModels.clear()
          }
        })
        return
      }

      const cachedContextWindows = new Map<string, number>()
      const cachedThinking = new Map<string, LlamaThinking>()

      if (context.stored) {
        const restored = context.stored.models.filter(
          (model): model is Model<'openai-completions'> =>
            model.provider === LLAMA_PROVIDER_ID &&
            isModelType(model, 'chat') &&
            model.api === 'openai-completions'
        )
        for (const model of restored) {
          cachedContextWindows.set(model.id, model.contextWindow)
          cachedThinking.set(model.id, storedThinking(model))
        }
        if (
          !(await context.publish({
            update: () => {
              models = restored
            }
          }))
        ) {
          return
        }
      }

      if (!context.allowNetwork || context.signal.aborted) return

      const client = new LlamaRouterClient(
        serverUrl,
        credential?.key ?? process.env.LLAMA_API_KEY,
        fetchImpl
      )
      const catalog = await client.list({ signal: context.signal })
      if (context.signal.aborted) return
      const routerAutoload = await client.isAutoloadEnabled(catalog, context.signal)
      if (context.signal.aborted) return

      const selectable = catalog.filter(
        (entry) => isChatModel(entry) && modelIsSelectable(entry, routerAutoload)
      )
      const refreshed = await Promise.all(
        selectable.map(async (entry) => {
          const cachedCtx = cachedContextWindows.get(entry.id)
          if (entry.status.value !== 'loaded' && entry.status.value !== 'sleeping') {
            return toPiModel(entry, serverUrl, cachedThinking.get(entry.id), cachedCtx)
          }
          try {
            const props = await client.props({ model: entry.id, signal: context.signal })
            return toPiModel(entry, serverUrl, thinkingFromProps(props), cachedCtx)
          } catch {
            return toPiModel(entry, serverUrl, cachedThinking.get(entry.id), cachedCtx)
          }
        })
      )
      if (context.signal.aborted) return

      await context.publish({
        persist: { models: refreshed, checkedAt: Date.now() },
        update: () => {
          models = refreshed
          lastSnapshot = { catalog, routerAutoload }
          videoModels.clear()
          for (const entry of catalog) {
            if (entry.architecture?.input_modalities?.includes('video')) {
              videoModels.add(entry.id)
            }
          }
        }
      })
    },
    stream: (model, context, options) =>
      stream(model, context, options as ProviderStreamOptions | undefined),
    streamSimple: (model, context, options) => streamSimple(model, context, options)
  }

  return {
    provider,
    getLastRouterSnapshot: () => lastSnapshot,
    modelSupportsVideo: (modelId: string) => videoModels.has(modelId),
    clearSnapshot: () => {
      models = []
      lastSnapshot = null
      videoModels.clear()
    }
  }
}
