/**
 * Per-vault `<vault>/.piframe/models.json` reader/writer and local endpoint model discovery
 * for compatible local servers (Ollama, LM Studio, vLLM, SGLang, and custom endpoints).
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type {
  CustomModelConfig,
  CustomProviderApi,
  CustomProviderConfig,
  DiscoveredEndpointModel,
  PiModelInputModality
} from '../../shared/types'
import { LLAMA_PROVIDER_ID } from './llama'

const MODELS_SCHEMA_URL = 'https://pi.dev/schemas/models.schema.json'
const PROVIDER_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

export const SUPPORTED_CUSTOM_APIS: ReadonlySet<CustomProviderApi> = new Set([
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai'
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

function parseInputModalities(value: unknown, videoFlag?: unknown): PiModelInputModality[] | undefined {
  const valid: PiModelInputModality[] = []
  if (Array.isArray(value)) {
    for (const item of value) {
      if ((item === 'text' || item === 'image' || item === 'video') && !valid.includes(item)) {
        valid.push(item)
      }
    }
  }
  if (videoFlag === true && !valid.includes('video')) {
    if (!valid.includes('text')) valid.unshift('text')
    valid.push('video')
  }
  return valid.length > 0 ? valid : undefined
}

function parseCustomModel(raw: unknown): CustomModelConfig | null {
  if (!isRecord(raw)) return null
  if (typeof raw.type === 'string' && raw.type !== 'chat') return null
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null

  const model: CustomModelConfig = { id: raw.id.trim() }
  if (typeof raw.name === 'string' && raw.name.trim()) model.name = raw.name.trim()
  if (typeof raw.reasoning === 'boolean') model.reasoning = raw.reasoning
  const input = parseInputModalities(raw.input, raw.video)
  if (input) model.input = input
  if (typeof raw.contextWindow === 'number' && Number.isFinite(raw.contextWindow) && raw.contextWindow > 0) {
    model.contextWindow = Math.round(raw.contextWindow)
  }
  if (typeof raw.maxTokens === 'number' && Number.isFinite(raw.maxTokens) && raw.maxTokens > 0) {
    model.maxTokens = Math.round(raw.maxTokens)
  }
  return model
}

/**
 * List custom providers configured in `<vault>/.piframe/models.json`.
 * Only returns full custom endpoint entries (those with `baseUrl` and `api` or `models`),
 * leaving built-in provider proxy/override-only entries untouched.
 */
export function listCustomProviders(modelsPath: string): CustomProviderConfig[] {
  const doc = readRawModelsFile(modelsPath)
  if (!isRecord(doc.providers)) return []

  const result: CustomProviderConfig[] = []
  for (const [id, rawProvider] of Object.entries(doc.providers)) {
    if (!isRecord(rawProvider)) continue
    if (typeof rawProvider.baseUrl !== 'string' || !rawProvider.baseUrl.trim()) continue

    const rawModels = Array.isArray(rawProvider.models) ? rawProvider.models : []
    const parsedModels = rawModels
      .map(parseCustomModel)
      .filter((m): m is CustomModelConfig => m !== null)

    const api = isSupportedApi(rawProvider.api) ? rawProvider.api : null
    if (!api && parsedModels.length === 0) continue

    result.push({
      id,
      ...(typeof rawProvider.name === 'string' && rawProvider.name.trim()
        ? { name: rawProvider.name.trim() }
        : {}),
      baseUrl: rawProvider.baseUrl.trim(),
      api: api ?? 'openai-completions',
      ...(typeof rawProvider.apiKey === 'string' && rawProvider.apiKey.trim()
        ? { apiKey: rawProvider.apiKey.trim() }
        : {}),
      models: parsedModels
    })
  }

  return result
}

export function getCustomProviderIds(modelsPath: string): Set<string> {
  return new Set(listCustomProviders(modelsPath).map((p) => p.id))
}

/**
 * Returns explicit video-input capability flags (`"providerId/modelId" -> boolean`)
 * configured on custom models in `<vault>/.piframe/models.json`.
 */
export function getCustomModelVideoSupportMap(modelsPath: string): Map<string, boolean> {
  const map = new Map<string, boolean>()
  const doc = readRawModelsFile(modelsPath)
  if (!isRecord(doc.providers)) return map
  for (const [providerId, rawProvider] of Object.entries(doc.providers)) {
    if (!isRecord(rawProvider) || !Array.isArray(rawProvider.models)) continue
    for (const rawModel of rawProvider.models) {
      if (!isRecord(rawModel) || typeof rawModel.id !== 'string' || !rawModel.id.trim()) continue
      if (typeof rawModel.video === 'boolean') {
        map.set(`${providerId}/${rawModel.id.trim()}`, rawModel.video)
      }
    }
  }
  return map
}

function normalizeModelInput(raw: CustomModelConfig): CustomModelConfig {
  const id = raw.id.trim()
  if (!id) {
    throw new Error('Model ID must not be empty.')
  }
  const normalized: CustomModelConfig = { id }
  if (raw.name?.trim()) normalized.name = raw.name.trim()
  if (raw.reasoning !== undefined) normalized.reasoning = Boolean(raw.reasoning)
  if (raw.input && raw.input.length > 0) {
    const modalities = Array.from(
      new Set(
        raw.input.filter(
          (m): m is PiModelInputModality => m === 'text' || m === 'image' || m === 'video'
        )
      )
    )
    if (modalities.length > 0) normalized.input = modalities
  }
  if (raw.contextWindow !== undefined) {
    if (!Number.isFinite(raw.contextWindow) || raw.contextWindow <= 0) {
      throw new Error(`Model '${id}' contextWindow must be a positive number.`)
    }
    normalized.contextWindow = Math.round(raw.contextWindow)
  }
  if (raw.maxTokens !== undefined) {
    if (!Number.isFinite(raw.maxTokens) || raw.maxTokens <= 0) {
      throw new Error(`Model '${id}' maxTokens must be a positive number.`)
    }
    normalized.maxTokens = Math.round(raw.maxTokens)
  }
  return normalized
}

/**
 * Validate and persist a custom local/compatible provider entry into `<vault>/.piframe/models.json`.
 * Preserves any hand-edited extra fields (e.g. `compat`, `headers`, `samplingParams`) on existing entries.
 */
export function saveCustomProvider(
  modelsPath: string,
  input: CustomProviderConfig
): CustomProviderConfig {
  const id = input.id.trim()
  if (!id || !PROVIDER_ID_PATTERN.test(id)) {
    throw new Error(
      'Provider ID must start with a letter or digit and use only letters, digits, ".", "_", or "-".'
    )
  }
  if (id === LLAMA_PROVIDER_ID) {
    throw new Error(`Provider ID '${LLAMA_PROVIDER_ID}' is reserved for the built-in llama.cpp router.`)
  }
  if (!isSupportedApi(input.api)) {
    throw new Error(`Unsupported API type: ${String(input.api)}`)
  }
  const baseUrl = normalizeEndpointBaseUrl(input.baseUrl)
  const seenIds = new Set<string>()
  const models: CustomModelConfig[] = []
  for (const entry of input.models) {
    const normalized = normalizeModelInput(entry)
    if (seenIds.has(normalized.id)) continue
    seenIds.add(normalized.id)
    models.push(normalized)
  }
  if (models.length === 0) {
    throw new Error('Add at least one model ID for this provider.')
  }

  // Pi requires a non-empty apiKey for custom endpoints to mark them as authenticated.
  const apiKey = input.apiKey?.trim() || id
  const name = input.name?.trim() || undefined

  const doc = readRawModelsFile(modelsPath)
  const providers: Record<string, Record<string, unknown>> = isRecord(doc.providers)
    ? { ...(doc.providers as Record<string, Record<string, unknown>>) }
    : {}

  const existingProvider = isRecord(providers[id]) ? providers[id] : {}
  const existingModelsRaw = Array.isArray(existingProvider.models) ? existingProvider.models : []
  const existingModelsById = new Map<string, Record<string, unknown>>()
  const nonChatModels: unknown[] = []
  for (const item of existingModelsRaw) {
    if (!isRecord(item)) continue
    if (typeof item.type === 'string' && item.type !== 'chat') {
      nonChatModels.push(item)
      continue
    }
    if (typeof item.id === 'string') {
      existingModelsById.set(item.id, item)
    }
  }

  const serializedModels = [
    ...models.map((model) => {
      const prev = existingModelsById.get(model.id) ?? {}
      const next: Record<string, unknown> = { ...prev, id: model.id }
      if (model.name) next.name = model.name
      else delete next.name
      if (model.reasoning !== undefined) next.reasoning = model.reasoning
      else delete next.reasoning
      if (model.input) {
        // Keep `input` restricted to pi-coding-agent's schema ("text" | "image") and persist video separately.
        const piInput = model.input.filter((m): m is 'text' | 'image' => m === 'text' || m === 'image')
        if (piInput.length > 0) next.input = piInput
        else delete next.input
        if (model.input.includes('video')) next.video = true
        else delete next.video
      } else {
        delete next.input
        delete next.video
      }
      if (model.contextWindow !== undefined) next.contextWindow = model.contextWindow
      else delete next.contextWindow
      if (model.maxTokens !== undefined) next.maxTokens = model.maxTokens
      else delete next.maxTokens
      return next
    }),
    ...nonChatModels
  ]

  const nextProvider: Record<string, unknown> = {
    ...existingProvider,
    baseUrl,
    api: input.api,
    apiKey,
    models: serializedModels
  }
  if (name) nextProvider.name = name
  else delete nextProvider.name

  providers[id] = nextProvider
  const nextDoc: RawModelsFile = {
    $schema: typeof doc.$schema === 'string' ? doc.$schema : MODELS_SCHEMA_URL,
    ...doc,
    providers
  }
  writeRawModelsFile(modelsPath, nextDoc)

  return {
    id,
    ...(name ? { name } : {}),
    baseUrl,
    api: input.api,
    apiKey,
    models
  }
}

export function deleteCustomProvider(modelsPath: string, providerId: string): boolean {
  const doc = readRawModelsFile(modelsPath)
  if (!isRecord(doc.providers) || !(providerId in doc.providers)) {
    return false
  }
  const providers = { ...(doc.providers as Record<string, Record<string, unknown>>) }
  delete providers[providerId]
  writeRawModelsFile(modelsPath, {
    ...doc,
    providers
  })
  return true
}

function parseDiscoveredModelsPayload(payload: unknown): DiscoveredEndpointModel[] {
  const out: DiscoveredEndpointModel[] = []
  const seen = new Set<string>()
  const push = (id: string, name?: string): void => {
    const cleanId = id.trim()
    if (!cleanId || seen.has(cleanId)) return
    seen.add(cleanId)
    const cleanName = name?.trim()
    out.push(cleanName && cleanName !== cleanId ? { id: cleanId, name: cleanName } : { id: cleanId })
  }

  if (Array.isArray(payload)) {
    for (const entry of payload) {
      if (typeof entry === 'string') push(entry)
      else if (isRecord(entry) && typeof entry.id === 'string') {
        push(entry.id, typeof entry.name === 'string' ? entry.name : undefined)
      }
    }
    return out
  }

  if (!isRecord(payload)) return out

  // OpenAI / Anthropic / LM Studio / vLLM / SGLang: { data: [{ id, display_name?, name? }] }
  if (Array.isArray(payload.data)) {
    for (const entry of payload.data) {
      if (!isRecord(entry) || typeof entry.id !== 'string') continue
      const label =
        typeof entry.display_name === 'string'
          ? entry.display_name
          : typeof entry.name === 'string'
            ? entry.name
            : undefined
      push(entry.id, label)
    }
  }

  // Ollama `/api/tags` or Google Generative AI `/models`: { models: [...] }
  if (out.length === 0 && Array.isArray(payload.models)) {
    for (const entry of payload.models) {
      if (!isRecord(entry)) continue
      if (typeof entry.model === 'string') {
        push(entry.model, typeof entry.name === 'string' ? entry.name : undefined)
      } else if (typeof entry.id === 'string') {
        push(entry.id, typeof entry.name === 'string' ? entry.name : undefined)
      } else if (typeof entry.name === 'string') {
        // Google returns "models/<id>"
        const stripped = entry.name.startsWith('models/')
          ? entry.name.slice('models/'.length)
          : entry.name
        push(
          stripped,
          typeof entry.displayName === 'string' ? entry.displayName : undefined
        )
      }
    }
  }

  return out
}

function formatFetchError(url: string, error: unknown): Error {
  const cause = error instanceof Error ? error.cause : undefined
  const detail =
    cause instanceof Error && cause.message
      ? cause.message
      : cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string'
        ? cause.code
        : error instanceof Error
          ? error.message
          : String(error)
  return new Error(`Could not reach ${url}: ${detail}`, { cause: error })
}

/**
 * Query a local/compatible endpoint's model list (`/models`, with Ollama `/api/tags` fallback)
 * so users can pick discovered models in the Settings UI without typing IDs by hand.
 */
export async function discoverEndpointModels(
  baseUrl: string,
  api: CustomProviderApi,
  apiKey?: string,
  fetchImpl: typeof fetch = fetch
): Promise<DiscoveredEndpointModel[]> {
  const normalizedBase = normalizeEndpointBaseUrl(baseUrl)
  const key = apiKey?.trim()

  const buildHeaders = (): Headers => {
    const headers = new Headers({ Accept: 'application/json' })
    if (api === 'anthropic-messages') {
      headers.set('anthropic-version', '2023-06-01')
      if (key) headers.set('x-api-key', key)
    } else if (key) {
      headers.set('Authorization', `Bearer ${key}`)
    }
    return headers
  }

  const candidateUrls: string[] = [`${normalizedBase}/models`]
  if (api === 'openai-completions' && normalizedBase.endsWith('/v1')) {
    candidateUrls.push(`${normalizedBase.slice(0, -3)}/api/tags`)
  }

  let lastError: Error | null = null
  for (const url of candidateUrls) {
    let response: Response
    try {
      response = await fetchImpl(url, {
        headers: buildHeaders(),
        signal: AbortSignal.timeout(10_000)
      })
    } catch (error) {
      lastError = formatFetchError(url, error)
      continue
    }

    if (!response.ok) {
      lastError = new Error(`Endpoint ${url} returned HTTP ${response.status}.`)
      continue
    }

    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      lastError = new Error(`Endpoint ${url} did not return valid JSON.`)
      continue
    }

    const models = parseDiscoveredModelsPayload(payload)
    if (models.length > 0 || url === candidateUrls[candidateUrls.length - 1]) {
      return models
    }
  }

  if (lastError) throw lastError
  return []
}
