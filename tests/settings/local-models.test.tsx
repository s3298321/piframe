// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_VAULT_SETTINGS,
  type CustomProviderConfig,
  type LlamaRouterState,
  type PiModelInfo,
  type PiProviderInfo
} from '../../src/shared/types'
import SettingsModal from '../../src/renderer/settings/SettingsModal'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('SettingsModal inline llama.cpp & Custom server cards', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    document.body.innerHTML = ''
    delete (window as unknown as { piframe?: unknown }).piframe
  })

  it('has no Local Models tab, expands llama.cpp inline, adds a Custom server while keeping the Custom card, and removes it', async () => {
    const customServers: CustomProviderConfig[] = []
    let llamaState: LlamaRouterState = {
      connected: false,
      serverUrl: 'http://127.0.0.1:9931',
      hasApiKey: false,
      authSource: 'none',
      routerAutoload: false,
      models: []
    }

    const providers: PiProviderInfo[] = [
      {
        id: 'llama.cpp',
        name: 'llama.cpp',
        configured: false,
        usingOAuth: false,
        supportsOAuth: false,
        supportsApiKey: false,
        isLocal: true
      }
    ]
    const models: PiModelInfo[] = []

    const connectLlama = vi.fn(async ({ serverUrl }: { serverUrl: string }) => {
      llamaState = {
        connected: true,
        serverUrl,
        hasApiKey: false,
        authSource: 'stored',
        routerAutoload: false,
        models: [
          {
            id: 'ggml-org/gemma-4:Q4_K_M',
            status: 'unloaded',
            contextWindow: 32768,
            vision: true,
            selectable: false
          }
        ]
      }
      providers[0] = { ...providers[0], configured: true }
      return llamaState
    })

    const loadLlamaModel = vi.fn(async (modelId: string) => {
      llamaState = {
        ...llamaState,
        models: llamaState.models.map((m) =>
          m.id === modelId ? { ...m, status: 'loaded', selectable: true } : m
        )
      }
      return llamaState
    })

    const discoverEndpointModels = vi.fn(async () => [
      { id: 'qwen2.5-coder:7b' },
      { id: 'llama3.2:latest' }
    ])

    const saveCustomProvider = vi.fn(async (config: CustomProviderConfig) => {
      const idx = customServers.findIndex((s) => s.id === config.id)
      const saved = { ...config, apiKey: config.apiKey || config.id }
      if (idx >= 0) customServers[idx] = saved
      else customServers.push(saved)

      const providerIdx = providers.findIndex((p) => p.id === config.id)
      const providerInfo: PiProviderInfo = {
        id: config.id,
        name: config.name || config.id,
        configured: true,
        usingOAuth: false,
        supportsOAuth: false,
        supportsApiKey: true,
        isCustom: true,
        isLocal: true
      }
      if (providerIdx >= 0) providers[providerIdx] = providerInfo
      else providers.push(providerInfo)

      return saved
    })

    const deleteCustomProvider = vi.fn(async (providerId: string) => {
      const idx = customServers.findIndex((s) => s.id === providerId)
      if (idx >= 0) customServers.splice(idx, 1)
      const pIdx = providers.findIndex((p) => p.id === providerId)
      if (pIdx >= 0) providers.splice(pIdx, 1)
    })

    const onProvidersChanged = vi.fn()

    ;(window as unknown as { piframe: unknown }).piframe = {
      pi: {
        listProviders: vi.fn(async () => [...providers]),
        listModels: vi.fn(async () => [...models]),
        onEvent: vi.fn(() => () => undefined),
        listCustomProviders: vi.fn(async () => [...customServers]),
        saveCustomProvider,
        deleteCustomProvider,
        discoverEndpointModels,
        getLlamaState: vi.fn(async () => llamaState),
        connectLlama,
        disconnectLlama: vi.fn(async () => {
          llamaState = {
            connected: false,
            serverUrl: 'http://127.0.0.1:9931',
            hasApiKey: false,
            authSource: 'none',
            routerAutoload: false,
            models: []
          }
          providers[0] = { ...providers[0], configured: false }
          return llamaState
        }),
        loadLlamaModel,
        unloadLlamaModel: vi.fn(async () => llamaState)
      },
      voice: {
        listProviders: vi.fn(async () => [])
      },
      plugins: {
        list: vi.fn(async () => []),
        reload: vi.fn(async () => [])
      },
      app: {
        openExternal: vi.fn(async () => undefined)
      }
    }

    await act(async () => {
      root.render(
        <SettingsModal
          initialTab="providers"
          vaultPath="/tmp/test-vault"
          settings={{ ...DEFAULT_VAULT_SETTINGS }}
          theme="bond"
          onThemeChange={async () => undefined}
          onUpdateSettings={async () => undefined}
          onProvidersChanged={onProvidersChanged}
          onClose={() => undefined}
        />
      )
    })
    await flush()

    // Local Models tab is removed from the sidebar nav.
    const tabs = Array.from(document.body.querySelectorAll('[role="tab"]')).map((el) =>
      el.textContent?.trim()
    )
    expect(tabs).not.toContain('Local Models')

    // 1. Expand llama.cpp inline via Configure, connect, and load discovered GGUF model.
    const configureBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Configure'
    )
    expect(configureBtn).toBeDefined()
    await act(async () => {
      configureBtn!.click()
    })
    await flush()

    const connectBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Connect'
    )
    expect(connectBtn).toBeDefined()
    await act(async () => {
      connectBtn!.click()
    })
    await flush()

    expect(connectLlama).toHaveBeenCalledWith({
      serverUrl: 'http://127.0.0.1:9931',
      apiKey: undefined
    })
    expect(document.body.textContent).toContain('ggml-org/gemma-4:Q4_K_M')

    const loadBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Load'
    )
    expect(loadBtn).toBeDefined()
    await act(async () => {
      loadBtn!.click()
    })
    await flush()
    expect(loadLlamaModel).toHaveBeenCalledWith('ggml-org/gemma-4:Q4_K_M')

    // 2. Expand Custom card inline via Add server, configure, fetch models, and save.
    const addServerBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Add server'
    )
    expect(addServerBtn).toBeDefined()
    await act(async () => {
      addServerBtn!.click()
    })
    await flush()

    const providerIdInput = document.body.querySelector(
      'input[aria-label="Provider ID"]'
    ) as HTMLInputElement
    const displayNameInput = document.body.querySelector(
      'input[aria-label="Display name"]'
    ) as HTMLInputElement
    const baseUrlInput = document.body.querySelector(
      'input[aria-label="Base URL"]'
    ) as HTMLInputElement
    expect(providerIdInput).not.toBeNull()
    expect(displayNameInput).not.toBeNull()
    expect(baseUrlInput).not.toBeNull()

    await act(async () => {
      setInputValue(providerIdInput, 'ollama')
      setInputValue(displayNameInput, 'My Ollama')
      setInputValue(baseUrlInput, 'http://localhost:11434/v1')
    })

    const fetchBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Fetch models')
    )
    expect(fetchBtn).toBeDefined()
    await act(async () => {
      fetchBtn!.click()
    })
    await flush()
    expect(discoverEndpointModels).toHaveBeenCalledWith({
      baseUrl: 'http://localhost:11434/v1',
      api: 'openai-completions',
      apiKey: undefined
    })

    // Click discovered model chips to populate models.
    const chip1 = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('qwen2.5-coder:7b')
    )
    const chip2 = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('llama3.2:latest')
    )
    expect(chip1).toBeDefined()
    expect(chip2).toBeDefined()
    await act(async () => {
      chip1!.click()
      chip2!.click()
    })
    await flush()

    const saveServerBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Save server')
    )
    expect(saveServerBtn).toBeDefined()
    await act(async () => {
      saveServerBtn!.click()
    })
    await flush()

    expect(saveCustomProvider).toHaveBeenCalledWith({
      id: 'ollama',
      name: 'My Ollama',
      baseUrl: 'http://localhost:11434/v1',
      api: 'openai-completions',
      apiKey: undefined,
      models: [{ id: 'qwen2.5-coder:7b' }, { id: 'llama3.2:latest' }]
    })
    expect(document.body.textContent).toContain('My Ollama')
    expect(onProvidersChanged).toHaveBeenCalled()

    // The Custom card remains available to add more servers.
    const addServerBtnAfterSave = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Add server'
    )
    expect(addServerBtnAfterSave).toBeDefined()

    // Remove the configured custom server from its inline card.
    const removeBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Remove'
    )
    expect(removeBtn).toBeDefined()
    await act(async () => {
      removeBtn!.click()
    })
    await flush()
    expect(deleteCustomProvider).toHaveBeenCalledWith('ollama')
    expect(document.body.textContent).not.toContain('My Ollama')
    // Custom card is still present.
    expect(
      Array.from(document.body.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Add server'
      )
    ).toBeDefined()
  })
})
