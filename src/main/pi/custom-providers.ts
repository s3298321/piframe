/**
 * Reader/writer and model discovery for custom OpenAI/Anthropic-compatible providers
 * stored in standard `<agentDir>/models.json`.
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type {
  CustomProviderApi,
  CustomProviderConfig,
  CustomProviderModelConfig,
  DiscoveredEndpointModel,
  PiModelInputModality
} from '../../shared/types'

const MODELS_SCHEMA_URL = 'https://pi.dev/schemas/models.schema.json'
const PROVIDER_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

export const SUPPORTED_CUSTOM_APIS: ReadonlySet<CustomProviderApi> = new Set([
  'openai-completions',
  'openai-responses',
  'anthropic-messages'
])

interface RawModelsFile {
  $schema?: string
  providers?: Record<string, Record<string, unknown>>
  [key: string]: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readRawModelsFile(modelsPath: string): RawModelsFile {
  if (!existsSync(modelsPath)) return {}
  try {
    const raw = readFileSync(modelsPath, 'utf-8').trim()
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? (parsed as RawModelsFile) : {}
  } catch {
    return {}
  }
}

function writeRawModelsFile(modelsPath: string, doc: RawModelsFile): void {
  mkdirSync(dirname(modelsPath), { recursive: true, mode: 0o700 })
  const tmp = `${modelsPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { encoding: 'utf-8', mode: 0o600 })
  renameSync(tmp, modelsPath)
}

export function normalizeEndpointBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    throw new Error('Base URL must not be empty.')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid Base URL: ${trimmed}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Base URL must use http:// or https://.')
  }
  parsed.hash = ''
  parsed.search = ''
  return parsed.toString().replace(/\/+$/u, '')
}

function isSupportedApi(value: unknown): value is CustomProviderApi {
  return typeof value === 'string' && SUPPORTED_CUSTOM_APIS.has(value as CustomProviderApi)
}

function parseInputModalities(value: unknown): PiModelInputModality[] | undefined {
  const valid: PiModelInputModality[] = []
  if (Array.isArray(value)) {
    for (const item of value) {
      if ((item === 'text' || item === 'image') && !valid.includes(item)) {
        valid.push(item)
      }
    }
  }
  return valid.length > 0 ? valid : undefined
}

function parseCustomModel(raw: unknown): CustomProviderModelConfig | null {
  if (!isRecord(raw)) return null
  if (typeof raw.type === 'string' && raw.type !== 'chat') return null
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null

  const model: CustomProviderModelConfig = { id: raw.id.trim() }
  if (typeof raw.name === 'string' && raw.name.trim()) model.name = raw.name.trim()
  if (typeof raw.reasoning === 'boolean') model.reasoning = raw.reasoning
  const input = parseInputModalities(raw.input)
  if (input) model.input = input
  if (
    typeof raw.contextWindow === 'number' &&
    Number.isFinite(raw.contextWindow) &&
    raw.contextWindow > 0
  ) {
    model.contextWindow = Math.round(raw.contextWindow)
  }
  if (typeof raw.maxTokens === 'number' && Number.isFinite(raw.maxTokens) && raw.maxTokens > 0) {
    model.maxTokens = Math.round(raw.maxTokens)
  }
  return model
}

export function listCustomProviders(modelsPath: string): CustomProviderConfig[] {
  const doc = readRawModelsFile(modelsPath)
  if (!isRecord(doc.providers)) return []

  const result: CustomProviderConfig[] = []
  for (const [id, entry] of Object.entries(doc.providers)) {
    if (!isRecord(entry)) continue
    if (typeof entry.baseUrl !== 'string' || !entry.baseUrl.trim()) continue
    const api = isSupportedApi(entry.api) ? entry.api : 'openai-completions'
    const models = Array.isArray(entry.models)
      ? entry.models
          .map((item) => parseCustomModel(item))
          .filter((item): item is CustomProviderModelConfig => item !== null)
      : []

    result.push({
      id,
      baseUrl: entry.baseUrl.trim(),
      api,
      ...(typeof entry.apiKey === 'string' && entry.apiKey.trim()
        ? { apiKey: entry.apiKey.trim() }
        : {}),
      models
    })
  }
  return result
}

export function getCustomProviderIds(modelsPath: string): Set<string> {
  return new Set(listCustomProviders(modelsPath).map((p) => p.id))
}

export function saveCustomProvider(
  modelsPath: string,
  config: CustomProviderConfig
): CustomProviderConfig {
  const id = config.id.trim()
  if (!PROVIDER_ID_PATTERN.test(id)) {
    throw new Error(
      'Provider ID must start with a letter or digit and contain only letters, digits, ".", "_", or "-".'
    )
  }
  const baseUrl = normalizeEndpointBaseUrl(config.baseUrl)
  if (!isSupportedApi(config.api)) {
    throw new Error(`Unsupported API type: ${String(config.api)}`)
  }
  if (!Array.isArray(config.models) || config.models.length === 0) {
    throw new Error('At least one model is required for a custom provider.')
  }

  const seenIds = new Set<string>()
  const normalizedModels: CustomProviderModelConfig[] = []
  for (const rawModel of config.models) {
    const modelId = rawModel.id.trim()
    if (!modelId) continue
    if (seenIds.has(modelId)) continue
    seenIds.add(modelId)
    normalizedModels.push({
      id: modelId,
      ...(rawModel.name?.trim() ? { name: rawModel.name.trim() } : {}),
      ...(typeof rawModel.reasoning === 'boolean' ? { reasoning: rawModel.reasoning } : {}),
      ...(rawModel.input && rawModel.input.length > 0 ? { input: [...rawModel.input] } : {}),
      ...(typeof rawModel.contextWindow === 'number' && rawModel.contextWindow > 0
        ? { contextWindow: Math.round(rawModel.contextWindow) }
        : {}),
      ...(typeof rawModel.maxTokens === 'number' && rawModel.maxTokens > 0
        ? { maxTokens: Math.round(rawModel.maxTokens) }
        : {})
    })
  }

  if (normalizedModels.length === 0) {
    throw new Error('At least one model with a non-empty ID is required.')
  }

  const apiKey = config.apiKey?.trim() || undefined

  const doc = readRawModelsFile(modelsPath)
  const providers: Record<string, Record<string, unknown>> = isRecord(doc.providers)
    ? { ...doc.providers }
    : {}

  const entry: Record<string, unknown> = {
    baseUrl,
    api: config.api,
    ...(apiKey ? { apiKey } : {}),
    models: normalizedModels.map((m) => ({
      id: m.id,
      ...(m.name ? { name: m.name } : {}),
      ...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
      ...(m.input ? { input: m.input } : {}),
      ...(m.contextWindow !== undefined ? { contextWindow: m.contextWindow } : {}),
      ...(m.maxTokens !== undefined ? { maxTokens: m.maxTokens } : {})
    }))
  }

  providers[id] = entry
  writeRawModelsFile(modelsPath, {
    $schema: doc.$schema ?? MODELS_SCHEMA_URL,
    ...doc,
    providers
  })

  return {
    id,
    baseUrl,
    api: config.api,
    ...(apiKey ? { apiKey } : {}),
    models: normalizedModels
  }
}

export function deleteCustomProvider(modelsPath: string, providerId: string): void {
  const id = providerId.trim()
  if (!id || !existsSync(modelsPath)) return
  const doc = readRawModelsFile(modelsPath)
  if (!isRecord(doc.providers) || !(id in doc.providers)) return
  const providers = { ...doc.providers }
  delete providers[id]
  writeRawModelsFile(modelsPath, {
    ...doc,
    providers
  })
}

export async function discoverEndpointModels(
  rawBaseUrl: string,
  api: CustomProviderApi,
  apiKey?: string,
  fetchImpl: typeof fetch = fetch
): Promise<DiscoveredEndpointModel[]> {
  const baseUrl = normalizeEndpointBaseUrl(rawBaseUrl)
  const headers: Record<string, string> = { Accept: 'application/json' }
  const trimmedKey = apiKey?.trim()
  if (trimmedKey) {
    if (api === 'anthropic-messages') {
      headers['x-api-key'] = trimmedKey
      headers['anthropic-version'] = '2023-06-01'
    } else {
      headers.Authorization = `Bearer ${trimmedKey}`
    }
  }

  const candidateUrls = baseUrl.endsWith('/v1')
    ? [`${baseUrl}/models`]
    : [`${baseUrl}/models`, `${baseUrl}/v1/models`]

  let lastError: Error | null = null
  for (const url of candidateUrls) {
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(8000)
      })
      if (!response.ok) {
        lastError = new Error(`HTTP ${response.status} from ${url}`)
        continue
      }
      const payload = (await response.json()) as unknown
      const rawItems = Array.isArray(payload)
        ? payload
        : isRecord(payload) && Array.isArray(payload.data)
          ? payload.data
          : isRecord(payload) && Array.isArray(payload.models)
            ? payload.models
            : []

      const discovered: DiscoveredEndpointModel[] = []
      const seen = new Set<string>()
      for (const item of rawItems) {
        if (!isRecord(item)) continue
        const id =
          typeof item.id === 'string'
            ? item.id.trim()
            : typeof item.name === 'string'
              ? item.name.trim()
              : ''
        if (!id || seen.has(id)) continue
        seen.add(id)
        const displayName =
          typeof item.display_name === 'string' && item.display_name.trim()
            ? item.display_name.trim()
            : typeof item.name === 'string' && item.name.trim() && item.name.trim() !== id
              ? item.name.trim()
              : undefined
        discovered.push(displayName ? { id, name: displayName } : { id })
      }
      return discovered
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err))
    }
  }

  throw lastError ?? new Error('Failed to discover models from endpoint.')
}
