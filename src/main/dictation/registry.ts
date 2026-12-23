/**
 * Extensible registry of all built-in Pi providers that support speech-to-text dictation.
 * Priority order favors low-latency live streaming providers (OpenAI, Mistral) before
 * fast clip-transcription providers (Groq, Google, Fireworks, xAI, Together, etc.).
 */

import type { DictationProviderInfo } from '../../shared/types'
import { AzureOpenAiDictationProvider } from './adapters/azure'
import { CloudflareWorkersAiDictationProvider } from './adapters/cloudflare'
import {
  GoogleGeminiDictationProvider,
  GoogleVertexDictationProvider
} from './adapters/google'
import {
  createMiniMaxCnDictationProvider,
  createMiniMaxDictationProvider
} from './adapters/minimax'
import { MistralDictationProvider } from './adapters/mistral'
import { OpenAiDictationProvider } from './adapters/openai'
import {
  createFireworksDictationProvider,
  createGroqDictationProvider,
  createHuggingFaceDictationProvider,
  createTogetherDictationProvider,
  createZaiCodingCnDictationProvider,
  createZaiDictationProvider
} from './adapters/openai-compatible'
import { OpenRouterDictationProvider } from './adapters/openrouter'
import { XaiDictationProvider } from './adapters/xai'
import type {
  DictationAuthResolver,
  DictationFetchLike,
  DictationProvider
} from './provider'

export function createBuiltinDictationProviders(
  request?: DictationFetchLike
): DictationProvider[] {
  return [
    new OpenAiDictationProvider(request),
    new MistralDictationProvider(request),
    createGroqDictationProvider(request),
    new GoogleGeminiDictationProvider(request),
    createFireworksDictationProvider(request),
    new XaiDictationProvider(request),
    createTogetherDictationProvider(request),
    new OpenRouterDictationProvider(request),
    createHuggingFaceDictationProvider(request),
    new CloudflareWorkersAiDictationProvider(request),
    new AzureOpenAiDictationProvider(request),
    createZaiDictationProvider(request),
    createZaiCodingCnDictationProvider(request),
    createMiniMaxDictationProvider(request),
    createMiniMaxCnDictationProvider(request),
    new GoogleVertexDictationProvider(request)
  ]
}

export class DictationProviderRegistry {
  private readonly providers = new Map<string, DictationProvider>()

  constructor(initialProviders?: DictationProvider[], request?: DictationFetchLike) {
    const list = initialProviders ?? createBuiltinDictationProviders(request)
    for (const provider of list) {
      this.register(provider)
    }
  }

  register(provider: DictationProvider): void {
    this.providers.set(provider.id, provider)
  }

  get(id: string): DictationProvider | undefined {
    return this.providers.get(id)
  }

  list(): DictationProvider[] {
    return [...this.providers.values()]
  }

  async listInfo(auth: DictationAuthResolver | null): Promise<DictationProviderInfo[]> {
    const results: DictationProviderInfo[] = []
    for (const provider of this.providers.values()) {
      const availability = auth
        ? await provider.checkAvailability(auth)
        : { available: false, reason: 'Configure an API key in Settings.' }
      results.push({
        id: provider.id,
        name: provider.name,
        transport: provider.transport,
        available: availability.available,
        unavailableReason: availability.available ? undefined : availability.reason,
        defaultModel: provider.defaultModel,
        models: [...provider.models]
      })
    }
    return results
  }

  async resolveAvailable(
    auth: DictationAuthResolver,
    preferredId?: string | null,
    options?: { fallbackOnUnavailable?: boolean }
  ): Promise<{ provider: DictationProvider } | { provider: null; reason: string }> {
    let preferredReason: string | undefined
    if (preferredId) {
      const preferred = this.providers.get(preferredId)
      if (!preferred) {
        if (!options?.fallbackOnUnavailable) {
          return { provider: null, reason: `Unknown dictation provider: ${preferredId}` }
        }
      } else {
        const availability = await preferred.checkAvailability(auth)
        if (availability.available) {
          return { provider: preferred }
        }
        preferredReason =
          availability.reason ?? `Dictation provider '${preferred.name}' is not available.`
        if (!options?.fallbackOnUnavailable) {
          return { provider: null, reason: preferredReason }
        }
      }
    }

    let firstReason: string | undefined
    for (const provider of this.providers.values()) {
      const availability = await provider.checkAvailability(auth)
      if (availability.available) {
        return { provider }
      }
      if (!firstReason && availability.reason) {
        firstReason = availability.reason
      }
    }

    return {
      provider: null,
      reason:
        preferredReason ??
        firstReason ??
        'Add a transcription-capable provider API key in Settings to dictate.'
    }
  }
}
