/**
 * Per-vault pi authentication and model runtime manager.
 * Stores all credentials strictly in `<vault>/.piframe/auth.json` and drives
 * upstream `ModelRuntime` for API keys, OAuth browser/device flows, and model discovery.
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  AuthEvent,
  AuthInteraction,
  AuthPrompt,
  Credential,
  CredentialInfo,
  CredentialStore
} from '@earendil-works/pi-ai'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import type {
  CustomProviderApi,
  CustomProviderConfig,
  DiscoveredEndpointModel,
  LlamaRouterState,
  PiAuthFlowEvent,
  PiModelInfo,
  PiProviderInfo
} from '../../shared/types'
import {
  deleteCustomProvider,
  discoverEndpointModels,
  getCustomModelVideoSupportMap,
  getCustomProviderIds,
  listCustomProviders,
  saveCustomProvider
} from './custom-providers'
import { getModelInputModalities } from './media-attachments'
import {
  createPiframeLlamaProvider,
  credentialLlamaServerUrl,
  DEFAULT_LLAMA_SERVER_URL,
  LLAMA_PROVIDER_ID,
  LlamaRouterClient,
  normalizeLlamaServerUrl,
  type PiframeLlamaProviderController,
  resolveConfiguredLlamaServerUrl,
  toLlamaRouterModelInfos
} from './llama'

/**
 * Simple, serialized per-vault JSON CredentialStore writing `<vault>/.piframe/auth.json`
 * with 0600 permissions so each vault has completely isolated credentials.
 */
class VaultFileCredentialStore implements CredentialStore {
  private readonly filePath: string
  private readonly queues = new Map<string, Promise<unknown>>()

  constructor(filePath: string) {
    this.filePath = filePath
  }

  private readAll(): Record<string, Credential> {
    if (!existsSync(this.filePath)) return {}
    try {
      const raw = readFileSync(this.filePath, 'utf-8').trim()
      if (!raw) return {}
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, Credential>
      }
      return {}
    } catch {
      return {}
    }
  }

  private writeAll(data: Record<string, Credential>): void {
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 })
    const tmp = `${this.filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf-8', mode: 0o600 })
    renameSync(tmp, this.filePath)
  }

  private enqueue<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve()
    const run = prev.catch(() => {}).then(fn)
    const tail = run.catch(() => {})
    this.queues.set(key, tail)
    void tail.then(() => {
      if (this.queues.get(key) === tail) this.queues.delete(key)
    })
    return run
  }

  async read(providerId: string): Promise<Credential | undefined> {
    return this.readAll()[providerId]
  }

  async list(): Promise<readonly CredentialInfo[]> {
    const data = this.readAll()
    return Object.entries(data).map(([providerId, cred]) => ({
      providerId,
      type: cred.type
    }))
  }

  modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>
  ): Promise<Credential | undefined> {
    return this.enqueue(providerId, async () => {
      const data = this.readAll()
      const current = data[providerId]
      const next = await fn(current)
      if (next === undefined) {
        return current
      }
      data[providerId] = next
      this.writeAll(data)
      return next
    })
  }

  delete(providerId: string): Promise<void> {
    return this.enqueue(providerId, async () => {
      const data = this.readAll()
      if (providerId in data) {
        delete data[providerId]
        this.writeAll(data)
      }
    })
  }
}

interface ActiveOAuthFlow {
  flowId: string
  providerId: string
  controller: AbortController
  pendingPrompts: Map<
    string,
    { resolve: (value: string) => void; reject: (err: Error) => void }
  >
}

export interface PiAuthManagerOptions {
  onAuthFlowEvent?: (event: PiAuthFlowEvent) => void
  openExternal?: (url: string) => Promise<void> | void
  fetchImpl?: typeof fetch
}

export class PiAuthManager {
  private readonly vaultPath: string
  private readonly modelsPath: string
  private readonly store: VaultFileCredentialStore
  private readonly options: PiAuthManagerOptions
  private readonly llamaController: PiframeLlamaProviderController
  private runtime: ModelRuntime | null = null
  private runtimeInitPromise: Promise<ModelRuntime> | null = null
  private activeFlows = new Map<string, ActiveOAuthFlow>()

  constructor(vaultPath: string, options: PiAuthManagerOptions = {}) {
    this.vaultPath = vaultPath
    this.options = options
    const piframeDir = join(vaultPath, '.piframe')
    mkdirSync(piframeDir, { recursive: true, mode: 0o700 })
    this.modelsPath = join(piframeDir, 'models.json')
    this.store = new VaultFileCredentialStore(join(piframeDir, 'auth.json'))
    this.llamaController = createPiframeLlamaProvider(options.fetchImpl ?? fetch)
  }

  async getRuntime(): Promise<ModelRuntime> {
    if (this.runtime) return this.runtime
    if (!this.runtimeInitPromise) {
      const piframeDir = join(this.vaultPath, '.piframe')
      this.runtimeInitPromise = ModelRuntime.create({
        credentials: this.store,
        authPath: join(piframeDir, 'auth.json'),
        modelsPath: this.modelsPath,
        modelsStorePath: join(piframeDir, 'models-store.json'),
        allowModelNetwork: false
      }).then(async (rt) => {
        rt.registerNativeProvider(this.llamaController.provider)
        await rt.refresh({ allowNetwork: false, providers: [LLAMA_PROVIDER_ID] })
        this.runtime = rt
        return rt
      })
    }
    return this.runtimeInitPromise
  }

  async listProviders(): Promise<PiProviderInfo[]> {
    const rt = await this.getRuntime()
    const customIds = getCustomProviderIds(this.modelsPath)
    return rt
      .getProviders()
      .map((provider) => this.mapProviderInfo(rt, provider.id, customIds))
      .filter((info): info is PiProviderInfo => info !== null)
  }

  getExplicitVideoSupport(providerId: string, modelId: string): boolean | undefined {
    if (providerId === LLAMA_PROVIDER_ID) {
      return this.llamaController.modelSupportsVideo(modelId)
    }
    const customMap = getCustomModelVideoSupportMap(this.modelsPath)
    return customMap.get(`${providerId}/${modelId}`)
  }

  async listModels(providerId?: string): Promise<PiModelInfo[]> {
    const rt = await this.getRuntime()
    const customVideoMap = getCustomModelVideoSupportMap(this.modelsPath)
    const models = rt.getModels(providerId)
    return models.map((model) => {
      const explicitVideo =
        model.provider === LLAMA_PROVIDER_ID
          ? this.llamaController.modelSupportsVideo(model.id)
          : customVideoMap.get(`${model.provider}/${model.id}`)
      return {
        provider: model.provider,
        id: model.id,
        name: model.name,
        reasoning: Boolean(model.reasoning),
        input: getModelInputModalities(model, explicitVideo),
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
        available: rt.hasConfiguredAuth(model.provider)
      }
    })
  }

  async setApiKey(providerId: string, apiKey: string): Promise<PiProviderInfo> {
    const rt = await this.getRuntime()
    const trimmed = apiKey.trim()
    if (!trimmed) {
      throw new Error('API key must not be empty.')
    }
    await this.store.modify(providerId, async () => ({
      type: 'api_key',
      key: trimmed
    }))
    await rt.refresh({ allowNetwork: false, providers: [providerId] })
    const info = this.mapProviderInfo(rt, providerId, getCustomProviderIds(this.modelsPath))
    if (!info) {
      throw new Error(`Unknown provider: ${providerId}`)
    }
    return info
  }

  async logoutProvider(providerId: string): Promise<PiProviderInfo> {
    const rt = await this.getRuntime()
    await rt.logout(providerId)
    if (providerId === LLAMA_PROVIDER_ID) {
      this.llamaController.clearSnapshot()
      await rt.refresh({ allowNetwork: false, providers: [LLAMA_PROVIDER_ID] })
    }
    const info = this.mapProviderInfo(rt, providerId, getCustomProviderIds(this.modelsPath))
    if (!info) {
      throw new Error(`Unknown provider: ${providerId}`)
    }
    return info
  }

  // ===========================================================================
  // Custom local / compatible endpoints (`<vault>/.piframe/models.json`)
  // ===========================================================================

  async listCustomProviders(): Promise<CustomProviderConfig[]> {
    return listCustomProviders(this.modelsPath)
  }

  async saveCustomProvider(config: CustomProviderConfig): Promise<CustomProviderConfig> {
    const saved = saveCustomProvider(this.modelsPath, config)
    const rt = await this.getRuntime()
    await rt.refresh({ allowNetwork: false })
    return saved
  }

  async deleteCustomProvider(providerId: string): Promise<void> {
    deleteCustomProvider(this.modelsPath, providerId)
    const rt = await this.getRuntime()
    await rt.refresh({ allowNetwork: false })
  }

  async discoverEndpointModels(
    baseUrl: string,
    api: CustomProviderApi,
    apiKey?: string
  ): Promise<DiscoveredEndpointModel[]> {
    return discoverEndpointModels(baseUrl, api, apiKey, this.options.fetchImpl ?? fetch)
  }

  // ===========================================================================
  // Built-in llama.cpp router integration
  // ===========================================================================

  private async readLlamaAuth(): Promise<{
    serverUrl: string | undefined
    apiKey: string | undefined
    authSource: 'stored' | 'environment' | 'none'
  }> {
    const rawCred = await this.store.read(LLAMA_PROVIDER_ID)
    const storedCred = rawCred?.type === 'api_key' ? rawCred : undefined
    const storedUrl = credentialLlamaServerUrl(storedCred)
    if (storedUrl) {
      return {
        serverUrl: storedUrl,
        apiKey: storedCred?.key ?? process.env.LLAMA_API_KEY?.trim() ?? undefined,
        authSource: 'stored'
      }
    }
    const envUrl = resolveConfiguredLlamaServerUrl(undefined, process.env.LLAMA_BASE_URL)
    if (envUrl) {
      return {
        serverUrl: envUrl,
        apiKey: process.env.LLAMA_API_KEY?.trim() || undefined,
        authSource: 'environment'
      }
    }
    return { serverUrl: undefined, apiKey: undefined, authSource: 'none' }
  }

  async getLlamaState(): Promise<LlamaRouterState> {
    const rt = await this.getRuntime()
    const { serverUrl, apiKey, authSource } = await this.readLlamaAuth()
    if (!serverUrl) {
      return {
        connected: false,
        serverUrl: DEFAULT_LLAMA_SERVER_URL,
        hasApiKey: false,
        authSource: 'none',
        routerAutoload: false,
        models: []
      }
    }

    const result = await rt.refresh({ allowNetwork: true, providers: [LLAMA_PROVIDER_ID] })
    const refreshError = result.errors.get(LLAMA_PROVIDER_ID)
    if (refreshError) {
      return {
        connected: false,
        serverUrl,
        hasApiKey: Boolean(apiKey),
        authSource,
        routerAutoload: false,
        models: [],
        error: refreshError.message
      }
    }

    const snapshot = this.llamaController.getLastRouterSnapshot()
    if (snapshot) {
      return {
        connected: true,
        serverUrl,
        hasApiKey: Boolean(apiKey),
        authSource,
        routerAutoload: snapshot.routerAutoload,
        models: toLlamaRouterModelInfos(snapshot.catalog, snapshot.routerAutoload)
      }
    }

    // Fallback: query router directly when runtime refresh did not populate snapshot (e.g. PI_OFFLINE).
    try {
      const client = new LlamaRouterClient(serverUrl, apiKey, this.options.fetchImpl ?? fetch)
      const catalog = await client.list()
      const routerAutoload = await client.isAutoloadEnabled(catalog)
      return {
        connected: true,
        serverUrl,
        hasApiKey: Boolean(apiKey),
        authSource,
        routerAutoload,
        models: toLlamaRouterModelInfos(catalog, routerAutoload)
      }
    } catch (error) {
      return {
        connected: false,
        serverUrl,
        hasApiKey: Boolean(apiKey),
        authSource,
        routerAutoload: false,
        models: [],
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  async connectLlama(serverUrl: string, apiKey?: string): Promise<LlamaRouterState> {
    const normalizedUrl = normalizeLlamaServerUrl(serverUrl)
    const existing = await this.readLlamaAuth()
    const effectiveKey =
      apiKey !== undefined
        ? apiKey.trim() || undefined
        : existing.serverUrl === normalizedUrl
          ? existing.apiKey
          : undefined

    // Verify router reachability and router-mode catalog before persisting credentials.
    const client = new LlamaRouterClient(normalizedUrl, effectiveKey, this.options.fetchImpl ?? fetch)
    await client.list()

    await this.store.modify(LLAMA_PROVIDER_ID, async () => ({
      type: 'api_key',
      ...(effectiveKey ? { key: effectiveKey } : {}),
      env: { LLAMA_BASE_URL: normalizedUrl }
    }))

    return this.getLlamaState()
  }

  async disconnectLlama(): Promise<LlamaRouterState> {
    const rt = await this.getRuntime()
    await rt.logout(LLAMA_PROVIDER_ID)
    this.llamaController.clearSnapshot()
    await rt.refresh({ allowNetwork: false, providers: [LLAMA_PROVIDER_ID] })
    return this.getLlamaState()
  }

  async loadLlamaModel(modelId: string): Promise<LlamaRouterState> {
    const trimmed = modelId.trim()
    if (!trimmed) throw new Error('Model ID must not be empty.')
    const { serverUrl, apiKey } = await this.readLlamaAuth()
    if (!serverUrl) {
      throw new Error('llama.cpp router is not configured.')
    }
    const client = new LlamaRouterClient(serverUrl, apiKey, this.options.fetchImpl ?? fetch)
    await client.loadAndWait(trimmed)
    return this.getLlamaState()
  }

  async unloadLlamaModel(modelId: string): Promise<LlamaRouterState> {
    const trimmed = modelId.trim()
    if (!trimmed) throw new Error('Model ID must not be empty.')
    const { serverUrl, apiKey } = await this.readLlamaAuth()
    if (!serverUrl) {
      throw new Error('llama.cpp router is not configured.')
    }
    const client = new LlamaRouterClient(serverUrl, apiKey, this.options.fetchImpl ?? fetch)
    await client.unloadAndWait(trimmed)
    return this.getLlamaState()
  }

  /**
   * Resolve a real OpenAI API key (stored `type === 'api_key'` in `<vault>/.piframe/auth.json`
   * or `process.env.OPENAI_API_KEY`). Never returns a ChatGPT OAuth token.
   */
  async resolveOpenAiApiKey(): Promise<string | null> {
    const cred = await this.store.read('openai')
    if (cred?.type === 'api_key' && typeof cred.key === 'string') {
      const trimmed = cred.key.trim()
      if (trimmed.length > 0) {
        return trimmed
      }
    }
    const envKey = process.env.OPENAI_API_KEY?.trim()
    return envKey && envKey.length > 0 ? envKey : null
  }

  /** Returns true if OpenAI is currently authenticated via ChatGPT OAuth. */
  async hasOpenAiOAuth(): Promise<boolean> {
    const cred = await this.store.read('openai')
    if (cred?.type === 'oauth') {
      return true
    }
    const rt = await this.getRuntime()
    return rt.isUsingOAuth('openai')
  }

  async startOAuthLogin(providerId: string): Promise<{ flowId: string }> {
    const rt = await this.getRuntime()
    const provider = rt.getProvider(providerId)
    if (!provider) {
      throw new Error(`Unknown provider: ${providerId}`)
    }
    if (!provider.auth.oauth) {
      throw new Error(`Provider '${providerId}' does not support OAuth sign-in.`)
    }

    const flowId = randomUUID()
    const controller = new AbortController()
    const flow: ActiveOAuthFlow = {
      flowId,
      providerId,
      controller,
      pendingPrompts: new Map()
    }
    this.activeFlows.set(flowId, flow)

    const emit = (event: PiAuthFlowEvent): void => {
      this.options.onAuthFlowEvent?.(event)
    }

    const interaction: AuthInteraction = {
      signal: controller.signal,
      notify: (event: AuthEvent) => {
        switch (event.type) {
          case 'info':
            emit({
              flowId,
              providerId,
              type: 'info',
              message: event.message,
              links: event.links ? event.links.map((l) => ({ url: l.url, label: l.label })) : undefined
            })
            break
          case 'auth_url':
            emit({
              flowId,
              providerId,
              type: 'auth_url',
              url: event.url,
              instructions: event.instructions
            })
            if (this.options.openExternal) {
              void Promise.resolve(this.options.openExternal(event.url)).catch(() => {})
            }
            break
          case 'device_code':
            emit({
              flowId,
              providerId,
              type: 'device_code',
              userCode: event.userCode,
              verificationUri: event.verificationUri,
              expiresInSeconds: event.expiresInSeconds
            })
            if (event.openBrowserOnConfirm !== false && this.options.openExternal) {
              void Promise.resolve(this.options.openExternal(event.verificationUri)).catch(() => {})
            }
            break
          case 'progress':
            emit({
              flowId,
              providerId,
              type: 'progress',
              message: event.message
            })
            break
        }
      },
      prompt: (prompt: AuthPrompt): Promise<string> => {
        const promptId = randomUUID()
        return new Promise<string>((resolvePromise, rejectPromise) => {
          const cleanup = (): void => {
            flow.pendingPrompts.delete(promptId)
          }
          const onAbort = (): void => {
            cleanup()
            rejectPromise(new Error('OAuth prompt cancelled'))
          }
          if (prompt.signal?.aborted || controller.signal.aborted) {
            rejectPromise(new Error('OAuth prompt cancelled'))
            return
          }
          prompt.signal?.addEventListener('abort', onAbort, { once: true })
          controller.signal.addEventListener('abort', onAbort, { once: true })

          flow.pendingPrompts.set(promptId, {
            resolve: (val) => {
              cleanup()
              prompt.signal?.removeEventListener('abort', onAbort)
              controller.signal.removeEventListener('abort', onAbort)
              resolvePromise(val)
            },
            reject: (err) => {
              cleanup()
              prompt.signal?.removeEventListener('abort', onAbort)
              controller.signal.removeEventListener('abort', onAbort)
              rejectPromise(err)
            }
          })

          emit({
            flowId,
            providerId,
            type: 'prompt',
            promptId,
            promptType: prompt.type,
            message: prompt.message,
            placeholder: 'placeholder' in prompt ? prompt.placeholder : undefined,
            options:
              prompt.type === 'select'
                ? prompt.options.map((opt) => ({
                    id: opt.id,
                    label: opt.label,
                    description: opt.description
                  }))
                : undefined
          })
        })
      }
    }

    // Run login asynchronously so IPC call returns flowId immediately while events stream
    void rt
      .login(providerId, 'oauth', interaction)
      .then(() => {
        emit({ flowId, providerId, type: 'success' })
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        emit({ flowId, providerId, type: 'error', message })
      })
      .finally(() => {
        this.activeFlows.delete(flowId)
      })

    return { flowId }
  }

  submitOAuthCode(flowId: string, promptId: string, value: string): void {
    const flow = this.activeFlows.get(flowId)
    if (!flow) {
      throw new Error(`No active OAuth flow found for id '${flowId}'.`)
    }
    const pending = flow.pendingPrompts.get(promptId)
    if (!pending) {
      throw new Error(`No pending prompt '${promptId}' for OAuth flow '${flowId}'.`)
    }
    pending.resolve(value)
  }

  cancelOAuthFlow(flowId: string): void {
    const flow = this.activeFlows.get(flowId)
    if (!flow) return
    flow.controller.abort()
    for (const pending of flow.pendingPrompts.values()) {
      pending.reject(new Error('OAuth flow cancelled'))
    }
    flow.pendingPrompts.clear()
    this.activeFlows.delete(flowId)
  }

  async dispose(): Promise<void> {
    for (const flowId of [...this.activeFlows.keys()]) {
      this.cancelOAuthFlow(flowId)
    }
    if (this.runtime) {
      await this.runtime.settleCredentialWrites()
      this.runtime = null
      this.runtimeInitPromise = null
    }
  }

  private mapProviderInfo(
    rt: ModelRuntime,
    providerId: string,
    customIds: ReadonlySet<string>
  ): PiProviderInfo | null {
    const provider = rt.getProvider(providerId)
    if (!provider) return null
    const status = rt.getProviderAuthStatus(providerId)
    const rawSource = 'source' in status ? status.source : undefined
    const authSource: PiProviderInfo['authSource'] =
      rawSource === 'runtime' || rawSource === 'stored' || rawSource === 'environment'
        ? rawSource
        : status.configured
          ? 'configured'
          : 'none'
    const authLabel = 'label' in status ? status.label : undefined
    const isCustom = customIds.has(providerId)
    const isLlama = providerId === LLAMA_PROVIDER_ID

    return {
      id: provider.id,
      name: provider.name,
      configured: status.configured,
      authSource,
      authLabel,
      usingOAuth: rt.isUsingOAuth(providerId),
      supportsOAuth: Boolean(provider.auth.oauth),
      supportsApiKey: Boolean(provider.auth.apiKey) && !isLlama,
      isSubscription: rt.isUsingSubscription(providerId) || Boolean(provider.auth.oauth?.isSubscription),
      isCustom,
      isLocal: isLlama || isCustom
    }
  }
}
