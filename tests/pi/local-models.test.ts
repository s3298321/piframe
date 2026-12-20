import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  discoverEndpointModels,
  LLAMA_PROVIDER_ID,
  normalizeLlamaServerUrl,
  PiAuthManager,
  saveCustomProvider
} from '../../src/main/pi'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

describe('Local models support (llama.cpp router & models.json compatible endpoints)', () => {
  let vaultRoot: string

  beforeEach(() => {
    vaultRoot = mkdtempSync(join(tmpdir(), 'piframe-local-models-'))
  })

  afterEach(() => {
    rmSync(vaultRoot, { recursive: true, force: true })
  })

  it('saves, updates, preserves extra fields, refreshes ModelRuntime, and deletes custom providers in models.json', async () => {
    const modelsFile = join(vaultRoot, '.piframe', 'models.json')
    mkdirSync(join(vaultRoot, '.piframe'), { recursive: true })
    // Seed a hand-edited provider with compat/headers to verify they survive UI updates.
    writeFileSync(
      modelsFile,
      JSON.stringify(
        {
          providers: {
            ollama: {
              baseUrl: 'http://localhost:11434/v1',
              api: 'openai-completions',
              apiKey: 'ollama',
              headers: { 'X-Custom': 'keep-me' },
              models: [
                {
                  id: 'qwen2.5-coder:7b',
                  compat: { supportsStore: false }
                }
              ]
            }
          }
        },
        null,
        2
      ),
      'utf-8'
    )

    const auth = new PiAuthManager(vaultRoot)
    try {
      const saved = await auth.saveCustomProvider({
        id: 'ollama',
        name: 'Local Ollama',
        baseUrl: 'http://localhost:11434/v1/',
        api: 'openai-completions',
        models: [
          {
            id: 'qwen2.5-coder:7b',
            name: 'Qwen 2.5 Coder 7B',
            reasoning: true,
            input: ['text', 'image'],
            contextWindow: 32768,
            maxTokens: 4096
          },
          { id: 'llama3.2:latest' }
        ]
      })

      expect(saved.baseUrl).toBe('http://localhost:11434/v1')
      expect(saved.apiKey).toBe('ollama')

      const raw = JSON.parse(readFileSync(modelsFile, 'utf-8')) as {
        $schema?: string
        providers: Record<string, Record<string, unknown>>
      }
      expect(raw.$schema).toBe('https://pi.dev/schemas/models.schema.json')
      expect(raw.providers.ollama.headers).toEqual({ 'X-Custom': 'keep-me' })
      const rawModels = raw.providers.ollama.models as Array<Record<string, unknown>>
      expect(rawModels[0].compat).toEqual({ supportsStore: false })

      const listed = await auth.listCustomProviders()
      expect(listed).toHaveLength(1)
      expect(listed[0].models.map((m) => m.id)).toEqual(['qwen2.5-coder:7b', 'llama3.2:latest'])

      const providers = await auth.listProviders()
      const ollama = providers.find((p) => p.id === 'ollama')
      expect(ollama).toBeDefined()
      expect(ollama?.configured).toBe(true)
      expect(ollama?.isCustom).toBe(true)
      expect(ollama?.isLocal).toBe(true)

      const models = await auth.listModels('ollama')
      expect(models.map((m) => m.id)).toEqual(['qwen2.5-coder:7b', 'llama3.2:latest'])
      expect(models[0].available).toBe(true)
      expect(models[0].reasoning).toBe(true)
      expect(models[0].input).toEqual(['text', 'image'])
      expect(models[0].contextWindow).toBe(32768)

      await auth.deleteCustomProvider('ollama')
      expect(await auth.listCustomProviders()).toEqual([])
      expect(await auth.listModels('ollama')).toEqual([])
    } finally {
      await auth.dispose()
    }
  })

  it('rejects invalid custom provider configurations', () => {
    const modelsFile = join(vaultRoot, '.piframe', 'models.json')
    expect(() =>
      saveCustomProvider(modelsFile, {
        id: 'llama.cpp',
        baseUrl: 'http://localhost:9931/v1',
        api: 'openai-completions',
        models: [{ id: 'gemma' }]
      })
    ).toThrow(/reserved/i)

    expect(() =>
      saveCustomProvider(modelsFile, {
        id: 'bad id!',
        baseUrl: 'http://localhost:11434/v1',
        api: 'openai-completions',
        models: [{ id: 'gemma' }]
      })
    ).toThrow(/Provider ID/i)

    expect(() =>
      saveCustomProvider(modelsFile, {
        id: 'ollama',
        baseUrl: 'file:///etc/passwd',
        api: 'openai-completions',
        models: [{ id: 'gemma' }]
      })
    ).toThrow(/http:\/\/ or https:\/\//i)

    expect(() =>
      saveCustomProvider(modelsFile, {
        id: 'ollama',
        baseUrl: 'http://localhost:11434/v1',
        api: 'openai-completions',
        models: []
      })
    ).toThrow(/at least one model/i)
  })

  it('discovers models from OpenAI /models, Ollama /api/tags fallback, and Anthropic endpoints', async () => {
    const openaiFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      expect(url).toBe('http://localhost:1234/v1/models')
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer secret-key')
      return jsonResponse({
        data: [
          { id: 'qwen2.5-coder-14b' },
          { id: 'deepseek-r1-distill', display_name: 'DeepSeek R1 Distill' }
        ]
      })
    })
    const lmStudioModels = await discoverEndpointModels(
      'http://localhost:1234/v1',
      'openai-completions',
      'secret-key',
      openaiFetch
    )
    expect(lmStudioModels).toEqual([
      { id: 'qwen2.5-coder-14b' },
      { id: 'deepseek-r1-distill', name: 'DeepSeek R1 Distill' }
    ])

    const ollamaFallbackFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/v1/models')) return new Response('Not found', { status: 404 })
      expect(url).toBe('http://localhost:11434/api/tags')
      return jsonResponse({
        models: [{ model: 'qwen3:8b', name: 'qwen3:8b' }]
      })
    })
    const ollamaModels = await discoverEndpointModels(
      'http://localhost:11434/v1',
      'openai-completions',
      undefined,
      ollamaFallbackFetch
    )
    expect(ollamaModels).toEqual([{ id: 'qwen3:8b' }])

    const anthropicFetch = vi.fn<typeof fetch>(async (input, init) => {
      const headers = new Headers(init?.headers)
      expect(String(input)).toBe('http://localhost:4000/v1/models')
      expect(headers.get('x-api-key')).toBe('anth-key')
      expect(headers.get('anthropic-version')).toBe('2023-06-01')
      return jsonResponse({ data: [{ id: 'local-claude' }] })
    })
    const anthropicModels = await discoverEndpointModels(
      'http://localhost:4000/v1',
      'anthropic-messages',
      'anth-key',
      anthropicFetch
    )
    expect(anthropicModels).toEqual([{ id: 'local-claude' }])
  })

  it('connects to llama.cpp router, discovers models & thinking caps, loads/unloads, and disconnects', async () => {
    const modelStatuses: Record<string, 'loaded' | 'unloaded'> = {
      'ggml-org/gemma-4:Q4_K_M': 'loaded',
      'ggml-org/qwen3-coder:Q8_0': 'unloaded'
    }

    const fakeFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname === '/models' && (!init?.method || init.method === 'GET')) {
        return jsonResponse({
          data: [
            {
              id: 'ggml-org/gemma-4:Q4_K_M',
              status: { value: modelStatuses['ggml-org/gemma-4:Q4_K_M'] },
              architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
              meta: { n_ctx: 32768 }
            },
            {
              id: 'ggml-org/qwen3-coder:Q8_0',
              status: { value: modelStatuses['ggml-org/qwen3-coder:Q8_0'] },
              context_length: 65536
            }
          ]
        })
      }
      if (url.pathname === '/props') {
        const model = url.searchParams.get('model')
        if (!model) {
          return jsonResponse({ models_autoload: false })
        }
        if (model === 'ggml-org/gemma-4:Q4_K_M') {
          return jsonResponse({
            chat_template_caps: { reasoning_effort_levels: ['low', 'medium', 'high'] }
          })
        }
        return jsonResponse({ chat_template: '{% if enable_thinking %}' })
      }
      if (url.pathname === '/models/load' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { model: string }
        modelStatuses[body.model] = 'loaded'
        return jsonResponse({ ok: true })
      }
      if (url.pathname === '/models/unload' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { model: string }
        modelStatuses[body.model] = 'unloaded'
        return jsonResponse({ ok: true })
      }
      return new Response('Not found', { status: 404 })
    })

    const auth = new PiAuthManager(vaultRoot, { fetchImpl: fakeFetch })
    try {
      const initial = await auth.getLlamaState()
      expect(initial.connected).toBe(false)
      expect(initial.authSource).toBe('none')

      const connected = await auth.connectLlama('http://127.0.0.1:9931/v1/', 'router-secret')
      expect(connected.connected).toBe(true)
      expect(connected.serverUrl).toBe('http://127.0.0.1:9931')
      expect(connected.hasApiKey).toBe(true)
      expect(connected.routerAutoload).toBe(false)
      expect(connected.models.map((m) => [m.id, m.status, m.selectable])).toEqual([
        ['ggml-org/gemma-4:Q4_K_M', 'loaded', true],
        ['ggml-org/qwen3-coder:Q8_0', 'unloaded', false]
      ])

      const authFile = join(vaultRoot, '.piframe', 'auth.json')
      expect(existsSync(authFile)).toBe(true)
      const stored = JSON.parse(readFileSync(authFile, 'utf-8')) as Record<
        string,
        { key?: string; env?: Record<string, string> }
      >
      expect(stored[LLAMA_PROVIDER_ID]?.env?.LLAMA_BASE_URL).toBe('http://127.0.0.1:9931')
      expect(stored[LLAMA_PROVIDER_ID]?.key).toBe('router-secret')

      const providers = await auth.listProviders()
      const llamaProvider = providers.find((p) => p.id === LLAMA_PROVIDER_ID)
      expect(llamaProvider?.configured).toBe(true)
      expect(llamaProvider?.isLocal).toBe(true)
      expect(llamaProvider?.supportsApiKey).toBe(false)

      // Only the loaded model is selectable when routerAutoload is false.
      const modelsBeforeLoad = await auth.listModels(LLAMA_PROVIDER_ID)
      expect(modelsBeforeLoad).toHaveLength(1)
      expect(modelsBeforeLoad[0].id).toBe('ggml-org/gemma-4:Q4_K_M')
      expect(modelsBeforeLoad[0].reasoning).toBe(true)
      expect(modelsBeforeLoad[0].input).toEqual(['text', 'image'])
      expect(modelsBeforeLoad[0].available).toBe(true)

      // Load the second model and confirm it becomes available in ModelRuntime.
      const afterLoad = await auth.loadLlamaModel('ggml-org/qwen3-coder:Q8_0')
      expect(afterLoad.models.every((m) => m.status === 'loaded')).toBe(true)
      const modelsAfterLoad = await auth.listModels(LLAMA_PROVIDER_ID)
      expect(modelsAfterLoad.map((m) => m.id).sort()).toEqual([
        'ggml-org/gemma-4:Q4_K_M',
        'ggml-org/qwen3-coder:Q8_0'
      ])

      // Unload the first model.
      const afterUnload = await auth.unloadLlamaModel('ggml-org/gemma-4:Q4_K_M')
      expect(afterUnload.models.find((m) => m.id === 'ggml-org/gemma-4:Q4_K_M')?.status).toBe(
        'unloaded'
      )

      // Disconnect clears credential and models.
      const afterDisconnect = await auth.disconnectLlama()
      expect(afterDisconnect.connected).toBe(false)
      expect(afterDisconnect.authSource).toBe('none')
      expect(await auth.listModels(LLAMA_PROVIDER_ID)).toEqual([])
    } finally {
      await auth.dispose()
    }
  })

  it('rejects single-model llama.cpp server without saving credentials', async () => {
    expect(normalizeLlamaServerUrl('http://127.0.0.1:9931/v1/')).toBe('http://127.0.0.1:9931')

    const nonRouterFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        data: [{ id: 'single-model.gguf', object: 'model' }]
      })
    )

    const auth = new PiAuthManager(vaultRoot, { fetchImpl: nonRouterFetch })
    try {
      await expect(auth.connectLlama('http://127.0.0.1:9931')).rejects.toThrow(/router mode/i)
      const state = await auth.getLlamaState()
      expect(state.connected).toBe(false)
      expect(state.authSource).toBe('none')
    } finally {
      await auth.dispose()
    }
  })
})
