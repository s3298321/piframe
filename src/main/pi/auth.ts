/**
 * Global Pi authentication and model runtime manager backed directly by
 * upstream `ModelRuntime` pointing at standard `<agentDir>/auth.json` and `<agentDir>/models.json`.
 */

import { randomUUID } from 'node:crypto'
import {
  type AuthEvent,
  type AuthInteraction,
  type AuthPrompt,
  getSupportedThinkingLevels
} from '@earendil-works/pi-ai'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import type {
  CustomProviderApi,
  CustomProviderConfig,
  DiscoveredEndpointModel,
  PiAuthFlowEvent,
  PiModelInfo,
  PiModelInputModality,
  PiProviderInfo
} from '../../shared/types'
import { ensurePiAgentPaths, type PiAgentPaths } from './agent-dir'
import {
  deleteCustomProvider,
  discoverEndpointModels,
  getCustomProviderIds,
  listCustomProviders,
  saveCustomProvider
} from './custom-providers'

interface ActiveOAuthFlow {
  flowId: string
  providerId: string
  controller: AbortController
  pendingPrompts: Map<string, { resolve: (value: string) => void; reject: (err: Error) => void }>
}

export interface PiAuthManagerOptions {
  agentDir?: string
  onAuthFlowEvent?: (event: PiAuthFlowEvent) => void
  openExternal?: (url: string) => Promise<void> | void
  fetchImpl?: typeof fetch
}

export interface ProviderAuthCredentials {
  apiKey: string | null
  env: Record<string, string>
  usingOAuth: boolean
}

const PROVIDER_API_KEY_ENV_FALLBACKS: Readonly<Record<string, readonly string[]>> = {
  openai: ['OPENAI_API_KEY'],
  google: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  'google-vertex': ['GOOGLE_CLOUD_API_KEY'],
  groq: ['GROQ_API_KEY'],
  mistral: ['MISTRAL_API_KEY'],
  fireworks: ['FIREWORKS_API_KEY'],
  together: ['TOGETHER_API_KEY'],
  xai: ['XAI_API_KEY'],
  huggingface: ['HF_TOKEN'],
  openrouter: ['OPENROUTER_API_KEY'],
  'cloudflare-workers-ai': ['CLOUDFLARE_API_KEY'],
  azure: ['AZURE_OPENAI_API_KEY'],
  zai: ['ZAI_API_KEY'],
  'zai-coding-cn': ['ZAI_CODING_CN_API_KEY'],
  minimax: ['MINIMAX_API_KEY'],
  'minimax-cn': ['MINIMAX_CN_API_KEY']
}

const PROVIDER_EXTRA_ENV_KEYS: Readonly<Record<string, readonly string[]>> = {
  'cloudflare-workers-ai': ['CLOUDFLARE_ACCOUNT_ID'],
  azure: [
    'AZURE_OPENAI_BASE_URL',
    'AZURE_OPENAI_RESOURCE_NAME',
    'AZURE_OPENAI_API_VERSION',
    'AZURE_OPENAI_DEPLOYMENT_NAME_MAP'
  ],
  'google-vertex': ['GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION']
}

export function normalizeModelModalities(raw?: readonly string[]): PiModelInputModality[] {
  const out: PiModelInputModality[] = ['text']
  if (Array.isArray(raw) && raw.includes('image')) {
    out.push('image')
  }
  return out
}

export class PiAuthManager {
  readonly paths: PiAgentPaths
  private readonly options: PiAuthManagerOptions
  private runtime: ModelRuntime | null = null
  private runtimeInitPromise: Promise<ModelRuntime> | null = null
  private activeFlows = new Map<string, ActiveOAuthFlow>()

  constructor(options: PiAuthManagerOptions = {}) {
    this.options = options
    this.paths = ensurePiAgentPaths(options.agentDir)
  }

  async getRuntime(): Promise<ModelRuntime> {
    if (this.runtime) return this.runtime
    if (!this.runtimeInitPromise) {
      this.runtimeInitPromise = ModelRuntime.create({
        authPath: this.paths.authPath,
        modelsPath: this.paths.modelsPath,
        modelsStorePath: this.paths.modelsStorePath,
        allowModelNetwork: false
      }).then((rt) => {
        this.runtime = rt
        return rt
      })
    }
    return this.runtimeInitPromise
  }

  async refreshRuntime(allowNetwork = false): Promise<void> {
    const rt = await this.getRuntime()
    await rt.refresh({ allowNetwork })
  }

  async listProviders(): Promise<PiProviderInfo[]> {
    const rt = await this.getRuntime()
    const customIds = getCustomProviderIds(this.paths.modelsPath)
    return rt
      .getProviders()
      .map((provider) => this.mapProviderInfo(rt, provider.id, customIds))
      .filter((info): info is PiProviderInfo => info !== null)
  }

  async listModels(providerId?: string): Promise<PiModelInfo[]> {
    const rt = await this.getRuntime()
    return rt.getModels(providerId).map((model) => ({
      provider: model.provider,
      id: model.id,
      name: model.name,
      reasoning: Boolean(model.reasoning),
      supportedThinkingLevels: getSupportedThinkingLevels(model),
      input: normalizeModelModalities(model.input),
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      available: rt.hasConfiguredAuth(model.provider)
    }))
  }

  async setApiKey(providerId: string, apiKey: string): Promise<PiProviderInfo> {
    const rt = await this.getRuntime()
    const trimmed = apiKey.trim()
    if (!trimmed) {
      throw new Error('API key must not be empty.')
    }
    const provider = rt.getProvider(providerId)
    if (!provider) {
      throw new Error(`Unknown provider: ${providerId}`)
    }
    await rt.login(providerId, 'api_key', {
      notify: () => {},
      prompt: async () => trimmed
    })
    const info = this.mapProviderInfo(rt, providerId, getCustomProviderIds(this.paths.modelsPath))
    if (!info) {
      throw new Error(`Unknown provider: ${providerId}`)
    }
    return info
  }

  async logoutProvider(providerId: string): Promise<PiProviderInfo> {
    const rt = await this.getRuntime()
    await rt.logout(providerId)
    const info = this.mapProviderInfo(rt, providerId, getCustomProviderIds(this.paths.modelsPath))
    if (!info) {
      throw new Error(`Unknown provider: ${providerId}`)
    }
    return info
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
              links: event.links
                ? event.links.map((l) => ({ url: l.url, label: l.label }))
                : undefined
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

    setImmediate(() => {
      if (controller.signal.aborted || !this.activeFlows.has(flowId)) return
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

  async listCustomProviders(): Promise<CustomProviderConfig[]> {
    return listCustomProviders(this.paths.modelsPath)
  }

  async saveCustomProvider(config: CustomProviderConfig): Promise<CustomProviderConfig> {
    const saved = saveCustomProvider(this.paths.modelsPath, config)
    const rt = await this.getRuntime()
    await rt.refresh({ allowNetwork: false })
    return saved
  }

  async deleteCustomProvider(providerId: string): Promise<void> {
    deleteCustomProvider(this.paths.modelsPath, providerId)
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

  /**
   * Resolves credentials (API key + provider-specific env metadata) for any Pi provider
   * from `ModelRuntime` (`~/.pi/agent/auth.json` or environment variables).
   * Rejects OAuth tokens by default unless `allowOAuthApiKey` is explicitly enabled
   * (e.g. OpenRouter OAuth PKCE, which mints a permanent API key).
   */
  async resolveProviderCredentials(
    providerId: string,
    options?: { allowOAuthApiKey?: boolean }
  ): Promise<ProviderAuthCredentials> {
    const rt = await this.getRuntime()
    const usingOAuth = rt.isUsingOAuth(providerId)
    const check = await rt.checkAuth(providerId).catch(() => undefined)
    const isOAuth = check?.type === 'oauth' || usingOAuth

    const env: Record<string, string> = {}
    const extraKeys = PROVIDER_EXTRA_ENV_KEYS[providerId] ?? []
    for (const key of extraKeys) {
      const val = process.env[key]?.trim()
      if (val) env[key] = val
    }

    if (isOAuth && !options?.allowOAuthApiKey) {
      return { apiKey: null, env, usingOAuth: true }
    }

    if (check?.type === 'api_key' || (isOAuth && options?.allowOAuthApiKey)) {
      const resolved = await rt.getAuth(providerId).catch(() => undefined)
      if (resolved?.env) {
        for (const [k, v] of Object.entries(resolved.env)) {
          if (typeof v === 'string' && v.trim().length > 0) {
            env[k] = v.trim()
          }
        }
      }
      const key = resolved?.auth.apiKey?.trim()
      if (key && key.length > 0) {
        return { apiKey: key, env, usingOAuth: isOAuth }
      }
    }

    const fallbackEnvNames = PROVIDER_API_KEY_ENV_FALLBACKS[providerId] ?? []
    for (const envName of fallbackEnvNames) {
      const val = process.env[envName]?.trim()
      if (val && val.length > 0) {
        return { apiKey: val, env, usingOAuth: false }
      }
    }

    return { apiKey: null, env, usingOAuth: isOAuth }
  }

  /**
   * Resolves a real API key (`type === 'api_key'`) for a provider from `ModelRuntime`
   * (`~/.pi/agent/auth.json` or provider environment variables). Never returns an OAuth token.
   */
  async resolveApiKey(providerId: 'openai' | 'google'): Promise<string | null> {
    const creds = await this.resolveProviderCredentials(providerId)
    return creds.apiKey
  }

  /** Returns true if the given provider is currently authenticated via OAuth. */
  async isUsingOAuth(providerId: string): Promise<boolean> {
    const rt = await this.getRuntime()
    return rt.isUsingOAuth(providerId)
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

    return {
      id: provider.id,
      name: provider.name,
      configured: status.configured,
      authSource,
      authLabel,
      usingOAuth: rt.isUsingOAuth(providerId),
      supportsOAuth: Boolean(provider.auth.oauth),
      supportsApiKey: Boolean(provider.auth.apiKey),
      isSubscription:
        rt.isUsingSubscription(providerId) || Boolean(provider.auth.oauth?.isSubscription),
      isCustom: customIds.has(providerId)
    }
  }
}
