/**
 * Extensible registry of main-process true voice-to-voice providers (OpenAI GPT-Live & Google Gemini Live).
 */

import type { VoiceProviderInfo } from '../../shared/types'
import { GoogleLiveVoiceProvider } from './google-live'
import { OpenAiLiveVoiceProvider } from './openai-live'
import type { FetchLike, VoiceAuthResolver, VoiceProvider } from './provider'

export class VoiceProviderRegistry {
  private readonly providers = new Map<string, VoiceProvider>()

  constructor(initialProviders?: VoiceProvider[], request?: FetchLike) {
    const list = initialProviders ?? [
      new OpenAiLiveVoiceProvider(request),
      new GoogleLiveVoiceProvider(request)
    ]
    for (const provider of list) {
      this.register(provider)
    }
  }

  register(provider: VoiceProvider): void {
    this.providers.set(provider.id, provider)
  }

  get(id: string): VoiceProvider | undefined {
    return this.providers.get(id)
  }

  list(): VoiceProvider[] {
    return [...this.providers.values()]
  }

  async listInfo(auth: VoiceAuthResolver | null): Promise<VoiceProviderInfo[]> {
    const results: VoiceProviderInfo[] = []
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
        defaultVoice: provider.defaultVoice,
        models: [...provider.models],
        voices: [...provider.voices]
      })
    }
    return results
  }

  async resolveAvailable(
    auth: VoiceAuthResolver,
    preferredId?: string | null
  ): Promise<{ provider: VoiceProvider } | { provider: null; reason: string }> {
    if (preferredId) {
      const preferred = this.providers.get(preferredId)
      if (!preferred) {
        return { provider: null, reason: `Unknown voice provider: ${preferredId}` }
      }
      const availability = await preferred.checkAvailability(auth)
      if (!availability.available) {
        return {
          provider: null,
          reason: availability.reason ?? `Voice provider '${preferred.name}' is not available.`
        }
      }
      return { provider: preferred }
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
      reason: firstReason ?? 'No voice provider is currently configured.'
    }
  }
}
