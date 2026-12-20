import { useCallback, useEffect, useState } from 'react'
import type { JSX } from 'react'
import type {
  CustomModelConfig,
  CustomProviderApi,
  CustomProviderConfig,
  DiscoveredEndpointModel,
  LlamaRouterModelInfo,
  LlamaRouterState
} from '@shared/types'
import ActionButton from '../components/ActionButton'

export interface LocalModelsTabProps {
  vaultPath: string | null
  onCatalogChanged: () => Promise<void> | void
}

const DEFAULT_LLAMA_URL = 'http://127.0.0.1:9931'

const API_OPTIONS: ReadonlyArray<{ value: CustomProviderApi; label: string }> = [
  { value: 'openai-completions', label: 'OpenAI Completions (openai-completions)' },
  { value: 'openai-responses', label: 'OpenAI Responses (openai-responses)' },
  { value: 'anthropic-messages', label: 'Anthropic Messages (anthropic-messages)' },
  { value: 'google-generative-ai', label: 'Google Generative AI (google-generative-ai)' }
]

interface LocalServerPreset {
  key: string
  label: string
  id: string
  name: string
  baseUrl: string
  api: CustomProviderApi
  apiKey: string
  sampleModel: string
}

const LOCAL_SERVER_PRESETS: readonly LocalServerPreset[] = [
  {
    key: 'ollama',
    label: 'Ollama',
    id: 'ollama',
    name: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
    api: 'openai-completions',
    apiKey: 'ollama',
    sampleModel: 'qwen2.5-coder:7b'
  },
  {
    key: 'lmstudio',
    label: 'LM Studio',
    id: 'lmstudio',
    name: 'LM Studio',
    baseUrl: 'http://localhost:1234/v1',
    api: 'openai-completions',
    apiKey: 'lmstudio',
    sampleModel: ''
  },
  {
    key: 'vllm',
    label: 'vLLM',
    id: 'vllm',
    name: 'vLLM',
    baseUrl: 'http://localhost:8000/v1',
    api: 'openai-completions',
    apiKey: 'vllm',
    sampleModel: ''
  },
  {
    key: 'sglang',
    label: 'SGLang',
    id: 'sglang',
    name: 'SGLang',
    baseUrl: 'http://localhost:30000/v1',
    api: 'openai-completions',
    apiKey: 'sglang',
    sampleModel: ''
  },
  {
    key: 'custom',
    label: 'Custom',
    id: '',
    name: '',
    baseUrl: 'http://localhost:8080/v1',
    api: 'openai-completions',
    apiKey: '',
    sampleModel: ''
  }
]

interface EditableModelRow {
  key: string
  id: string
  name: string
  reasoning: boolean
  vision: boolean
  contextWindow: string
  maxTokens: string
}

interface CustomServerFormState {
  editingId: string | null
  presetKey: string
  id: string
  name: string
  baseUrl: string
  api: CustomProviderApi
  apiKey: string
  models: EditableModelRow[]
}

let rowSeq = 0
function nextRowKey(): string {
  rowSeq += 1
  return `model-row-${rowSeq}`
}

function createEmptyModelRow(initialId = '', initialName = ''): EditableModelRow {
  return {
    key: nextRowKey(),
    id: initialId,
    name: initialName,
    reasoning: false,
    vision: false,
    contextWindow: '',
    maxTokens: ''
  }
}

function formFromPreset(preset: LocalServerPreset): CustomServerFormState {
  return {
    editingId: null,
    presetKey: preset.key,
    id: preset.id,
    name: preset.name,
    baseUrl: preset.baseUrl,
    api: preset.api,
    apiKey: preset.apiKey,
    models: [createEmptyModelRow(preset.sampleModel)]
  }
}

function formFromConfig(config: CustomProviderConfig): CustomServerFormState {
  return {
    editingId: config.id,
    presetKey: 'custom',
    id: config.id,
    name: config.name ?? '',
    baseUrl: config.baseUrl,
    api: config.api,
    apiKey: config.apiKey ?? '',
    models:
      config.models.length > 0
        ? config.models.map((m) => ({
            key: nextRowKey(),
            id: m.id,
            name: m.name ?? '',
            reasoning: Boolean(m.reasoning),
            vision: Boolean(m.input?.includes('image')),
            contextWindow: m.contextWindow ? String(m.contextWindow) : '',
            maxTokens: m.maxTokens ? String(m.maxTokens) : ''
          }))
        : [createEmptyModelRow()]
  }
}

function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M ctx`
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k ctx`
  return `${tokens} ctx`
}

function llamaStatusLabel(model: LlamaRouterModelInfo): { text: string; ok: boolean } {
  if (model.failed) return { text: 'Failed', ok: false }
  switch (model.status) {
    case 'loaded':
      return { text: 'Loaded', ok: true }
    case 'sleeping':
      return { text: 'Sleeping', ok: true }
    case 'loading':
      return { text: 'Loading…', ok: false }
    case 'downloading':
      return { text: 'Downloading…', ok: false }
    case 'unloaded':
      return { text: 'Unloaded', ok: false }
  }
}

export default function LocalModelsTab({
  vaultPath,
  onCatalogChanged
}: LocalModelsTabProps): JSX.Element {
  // --- llama.cpp router state ---
  const [llamaState, setLlamaState] = useState<LlamaRouterState | null>(null)
  const [loadingLlama, setLoadingLlama] = useState(true)
  const [llamaUrl, setLlamaUrl] = useState(DEFAULT_LLAMA_URL)
  const [llamaApiKey, setLlamaApiKey] = useState('')
  const [llamaBusy, setLlamaBusy] = useState(false)
  const [llamaModelBusy, setLlamaModelBusy] = useState<string | null>(null)
  const [llamaError, setLlamaError] = useState<string | null>(null)
  const [llamaNotice, setLlamaNotice] = useState<string | null>(null)

  // --- Compatible local servers (`models.json`) state ---
  const [customProviders, setCustomProviders] = useState<CustomProviderConfig[]>([])
  const [loadingCustom, setLoadingCustom] = useState(true)
  const [serverForm, setServerForm] = useState<CustomServerFormState | null>(null)
  const [customBusy, setCustomBusy] = useState(false)
  const [customError, setCustomError] = useState<string | null>(null)
  const [discovering, setDiscovering] = useState(false)
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredEndpointModel[] | null>(null)
  const [discoverError, setDiscoverError] = useState<string | null>(null)

  const loadLlamaState = useCallback(async (): Promise<void> => {
    if (!window.piframe.pi.getLlamaState) {
      setLoadingLlama(false)
      return
    }
    setLoadingLlama(true)
    try {
      const state = await window.piframe.pi.getLlamaState()
      setLlamaState(state)
      setLlamaUrl(state.serverUrl || DEFAULT_LLAMA_URL)
      setLlamaError(state.error ?? null)
    } catch (err) {
      setLlamaError((err as Error).message)
    } finally {
      setLoadingLlama(false)
    }
  }, [])

  const loadCustomProviders = useCallback(async (): Promise<void> => {
    if (!window.piframe.pi.listCustomProviders) {
      setLoadingCustom(false)
      return
    }
    setLoadingCustom(true)
    try {
      const list = await window.piframe.pi.listCustomProviders()
      setCustomProviders(list)
    } catch (err) {
      setCustomError((err as Error).message)
    } finally {
      setLoadingCustom(false)
    }
  }, [])

  useEffect(() => {
    if (!vaultPath) {
      setLoadingLlama(false)
      setLoadingCustom(false)
      return
    }
    void loadLlamaState()
    void loadCustomProviders()
  }, [vaultPath, loadLlamaState, loadCustomProviders])

  const handleConnectLlama = async (): Promise<void> => {
    setLlamaError(null)
    setLlamaNotice(null)
    setLlamaBusy(true)
    try {
      const next = await window.piframe.pi.connectLlama({
        serverUrl: llamaUrl.trim() || DEFAULT_LLAMA_URL,
        apiKey: llamaApiKey.trim() || undefined
      })
      setLlamaState(next)
      setLlamaUrl(next.serverUrl)
      setLlamaApiKey('')
      setLlamaNotice(
        next.models.length > 0
          ? `Connected. Found ${next.models.length} model${next.models.length === 1 ? '' : 's'}.`
          : 'Connected to llama.cpp router.'
      )
      await onCatalogChanged()
    } catch (err) {
      setLlamaError((err as Error).message)
    } finally {
      setLlamaBusy(false)
    }
  }

  const handleDisconnectLlama = async (): Promise<void> => {
    setLlamaError(null)
    setLlamaNotice(null)
    setLlamaBusy(true)
    try {
      const next = await window.piframe.pi.disconnectLlama()
      setLlamaState(next)
      setLlamaUrl(next.serverUrl || DEFAULT_LLAMA_URL)
      setLlamaApiKey('')
      await onCatalogChanged()
    } catch (err) {
      setLlamaError((err as Error).message)
    } finally {
      setLlamaBusy(false)
    }
  }

  const handleRefreshLlama = async (): Promise<void> => {
    setLlamaError(null)
    setLlamaNotice(null)
    setLlamaBusy(true)
    try {
      const next = await window.piframe.pi.getLlamaState()
      setLlamaState(next)
      setLlamaError(next.error ?? null)
      await onCatalogChanged()
    } catch (err) {
      setLlamaError((err as Error).message)
    } finally {
      setLlamaBusy(false)
    }
  }

  const handleToggleLlamaModel = async (model: LlamaRouterModelInfo): Promise<void> => {
    setLlamaError(null)
    setLlamaNotice(null)
    setLlamaModelBusy(model.id)
    try {
      const next =
        model.status === 'loaded' || model.status === 'sleeping'
          ? await window.piframe.pi.unloadLlamaModel(model.id)
          : await window.piframe.pi.loadLlamaModel(model.id)
      setLlamaState(next)
      setLlamaError(next.error ?? null)
      await onCatalogChanged()
    } catch (err) {
      setLlamaError((err as Error).message)
    } finally {
      setLlamaModelBusy(null)
    }
  }

  const openNewServerForm = (preset: LocalServerPreset = LOCAL_SERVER_PRESETS[0]): void => {
    setCustomError(null)
    setDiscoverError(null)
    setDiscoveredModels(null)
    setServerForm(formFromPreset(preset))
  }

  const openEditServerForm = (config: CustomProviderConfig): void => {
    setCustomError(null)
    setDiscoverError(null)
    setDiscoveredModels(null)
    setServerForm(formFromConfig(config))
  }

  const applyPreset = (preset: LocalServerPreset): void => {
    setDiscoverError(null)
    setDiscoveredModels(null)
    setServerForm(formFromPreset(preset))
  }

  const updateModelRow = (rowKey: string, patch: Partial<EditableModelRow>): void => {
    setServerForm((current) =>
      current
        ? {
            ...current,
            models: current.models.map((row) => (row.key === rowKey ? { ...row, ...patch } : row))
          }
        : current
    )
  }

  const addModelRow = (initialId = '', initialName = ''): void => {
    setServerForm((current) => {
      if (!current) return current
      // Fill the first empty row instead of leaving a blank row above it.
      const trimmedId = initialId.trim()
      if (trimmedId) {
        if (current.models.some((row) => row.id.trim() === trimmedId)) return current
        const emptyIdx = current.models.findIndex((row) => row.id.trim() === '')
        if (emptyIdx >= 0) {
          const updated = [...current.models]
          updated[emptyIdx] = {
            ...updated[emptyIdx],
            id: trimmedId,
            name: initialName
          }
          return { ...current, models: updated }
        }
      }
      return {
        ...current,
        models: [...current.models, createEmptyModelRow(trimmedId, initialName)]
      }
    })
  }

  const removeModelRow = (rowKey: string): void => {
    setServerForm((current) => {
      if (!current) return current
      const remaining = current.models.filter((row) => row.key !== rowKey)
      return {
        ...current,
        models: remaining.length > 0 ? remaining : [createEmptyModelRow()]
      }
    })
  }

  const handleDiscoverModels = async (): Promise<void> => {
    if (!serverForm) return
    setDiscoverError(null)
    setDiscoveredModels(null)
    setDiscovering(true)
    try {
      const found = await window.piframe.pi.discoverEndpointModels({
        baseUrl: serverForm.baseUrl.trim(),
        api: serverForm.api,
        apiKey: serverForm.apiKey.trim() || undefined
      })
      setDiscoveredModels(found)
      if (found.length === 0) {
        setDiscoverError('Connected, but the server reported no models.')
      }
    } catch (err) {
      setDiscoverError((err as Error).message)
    } finally {
      setDiscovering(false)
    }
  }

  const handleSaveServer = async (): Promise<void> => {
    if (!serverForm) return
    setCustomError(null)
    const parsedModels: CustomModelConfig[] = []
    for (const row of serverForm.models) {
      const id = row.id.trim()
      if (!id) continue
      const contextWindow = row.contextWindow.trim() ? Number(row.contextWindow.trim()) : undefined
      const maxTokens = row.maxTokens.trim() ? Number(row.maxTokens.trim()) : undefined
      if (contextWindow !== undefined && (!Number.isFinite(contextWindow) || contextWindow <= 0)) {
        setCustomError(`Invalid context window for model '${id}'.`)
        return
      }
      if (maxTokens !== undefined && (!Number.isFinite(maxTokens) || maxTokens <= 0)) {
        setCustomError(`Invalid max tokens for model '${id}'.`)
        return
      }
      parsedModels.push({
        id,
        ...(row.name.trim() ? { name: row.name.trim() } : {}),
        ...(row.reasoning ? { reasoning: true } : {}),
        ...(row.vision ? { input: ['text', 'image'] } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        ...(maxTokens !== undefined ? { maxTokens } : {})
      })
    }

    if (!serverForm.id.trim()) {
      setCustomError('Enter a provider ID (e.g. ollama, lmstudio, vllm).')
      return
    }
    if (!serverForm.baseUrl.trim()) {
      setCustomError('Enter the server Base URL.')
      return
    }
    if (parsedModels.length === 0) {
      setCustomError('Add at least one model ID before saving.')
      return
    }

    setCustomBusy(true)
    try {
      await window.piframe.pi.saveCustomProvider({
        id: serverForm.id.trim(),
        ...(serverForm.name.trim() ? { name: serverForm.name.trim() } : {}),
        baseUrl: serverForm.baseUrl.trim(),
        api: serverForm.api,
        apiKey: serverForm.apiKey.trim() || undefined,
        models: parsedModels
      })
      setServerForm(null)
      setDiscoveredModels(null)
      setDiscoverError(null)
      await loadCustomProviders()
      await onCatalogChanged()
    } catch (err) {
      setCustomError((err as Error).message)
    } finally {
      setCustomBusy(false)
    }
  }

  const handleDeleteServer = async (providerId: string): Promise<void> => {
    setCustomError(null)
    setCustomBusy(true)
    try {
      await window.piframe.pi.deleteCustomProvider(providerId)
      if (serverForm?.editingId === providerId) {
        setServerForm(null)
      }
      await loadCustomProviders()
      await onCatalogChanged()
    } catch (err) {
      setCustomError((err as Error).message)
    } finally {
      setCustomBusy(false)
    }
  }

  if (!vaultPath) {
    return (
      <div>
        <h3>Local Models</h3>
        <div className="settings-card">
          <p className="meta" style={{ margin: 0 }}>
            Open a vault to configure local models and servers.
          </p>
        </div>
      </div>
    )
  }

  const llamaConfigured = Boolean(llamaState && llamaState.authSource !== 'none')
  const llamaConnected = Boolean(llamaState?.connected)

  return (
    <div>
      <h3>Local Models</h3>
      <p className="settings-modal-lead">
        Run models locally with the built-in <code>llama.cpp</code> router or any OpenAI-, Anthropic-, or Google-compatible server such as Ollama, LM Studio, vLLM, or SGLang.
      </p>

      {/* Option 1: Built-in llama.cpp router */}
      <div className="settings-card local-section-card">
        <div className="local-section-head">
          <div>
            <div className="provider-row-name">
              <h4>llama.cpp Router</h4>
              <span className={`provider-status-pill${llamaConnected ? ' ok' : ''}`}>
                {loadingLlama
                  ? 'Checking…'
                  : llamaConnected
                    ? 'Connected'
                    : llamaConfigured
                      ? 'Unreachable'
                      : 'Not connected'}
              </span>
            </div>
            <p className="meta" style={{ margin: '0.2rem 0 0' }}>
              Connect to <code>llama serve</code> (router mode) to discover and load local GGUF models on demand.
            </p>
          </div>
          {llamaConfigured && (
            <div className="provider-row-actions">
              <ActionButton
                icon="refresh"
                className="secondary"
                disabled={llamaBusy || loadingLlama}
                onClick={() => void handleRefreshLlama()}
              >
                Refresh
              </ActionButton>
              {llamaState?.authSource === 'stored' && (
                <ActionButton
                  icon="signOut"
                  className="ghost"
                  disabled={llamaBusy}
                  onClick={() => void handleDisconnectLlama()}
                >
                  Disconnect
                </ActionButton>
              )}
            </div>
          )}
        </div>

        <form
          className="local-llama-form"
          onSubmit={(event) => {
            event.preventDefault()
            void handleConnectLlama()
          }}
        >
          <div className="local-form-grid">
            <label className="settings-field">
              <span>Server URL</span>
              <input
                type="text"
                aria-label="llama.cpp server URL"
                placeholder={DEFAULT_LLAMA_URL}
                value={llamaUrl}
                onChange={(event) => setLlamaUrl(event.target.value)}
              />
            </label>
            <label className="settings-field">
              <span>API Key (optional)</span>
              <input
                type="password"
                aria-label="llama.cpp API key"
                placeholder={llamaState?.hasApiKey ? 'Saved (leave blank to keep)' : 'Optional secret'}
                value={llamaApiKey}
                onChange={(event) => setLlamaApiKey(event.target.value)}
              />
            </label>
          </div>
          <div className="settings-field-row" style={{ marginTop: '0.65rem' }}>
            <ActionButton icon="connect" type="submit" disabled={llamaBusy || !llamaUrl.trim()}>
              {llamaBusy ? 'Connecting…' : llamaConfigured ? 'Save & Reconnect' : 'Connect'}
            </ActionButton>
            {llamaConnected && llamaState && (
              <span className="meta">
                {llamaState.routerAutoload
                  ? 'Autoload enabled — unloaded models load on demand'
                  : 'Manual loading — load a model below to use it in chat'}
              </span>
            )}
            {llamaNotice && (
              <span className="meta" role="status" style={{ color: 'var(--ok)' }}>
                {llamaNotice}
              </span>
            )}
          </div>
        </form>

        {llamaError && (
          <div className="sidechat-error" role="alert" style={{ marginTop: '0.7rem', marginBottom: 0 }}>
            {llamaError}
          </div>
        )}

        {llamaConnected && llamaState && (
          <div className="local-llama-models">
            {llamaState.models.length === 0 ? (
              <p className="meta" style={{ margin: '0.75rem 0 0' }}>
                No GGUF chat models found on the router. Add models to your Hugging Face cache or start{' '}
                <code>llama serve --models-dir ~/models</code>.
              </p>
            ) : (
              <div className="local-model-list">
                {llamaState.models.map((model) => {
                  const status = llamaStatusLabel(model)
                  const isBusy = llamaModelBusy === model.id
                  const isLoaded = model.status === 'loaded' || model.status === 'sleeping'
                  const isTransitioning = model.status === 'loading' || model.status === 'downloading'
                  return (
                    <div key={model.id} className="local-model-row">
                      <div className="local-model-info">
                        <div className="local-model-id">{model.id}</div>
                        <div className="local-model-meta">
                          <span className={`provider-status-pill${status.ok ? ' ok' : ''}`}>
                            {status.text}
                          </span>
                          <span className="meta">{formatContextWindow(model.contextWindow)}</span>
                          {model.vision && <span className="plugin-chip">vision</span>}
                        </div>
                      </div>
                      <ActionButton
                        icon={isLoaded ? 'stop' : 'play'}
                        className="secondary"
                        disabled={isBusy || isTransitioning || llamaBusy}
                        onClick={() => void handleToggleLlamaModel(model)}
                      >
                        {isBusy ? (isLoaded ? 'Unloading…' : 'Loading…') : isLoaded ? 'Unload' : 'Load'}
                      </ActionButton>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Option 2: Compatible local servers (`models.json`) */}
      <div className="settings-card local-section-card">
        <div className="local-section-head">
          <div>
            <h4>Compatible Local Servers</h4>
            <p className="meta" style={{ margin: '0.2rem 0 0' }}>
              Saved to <code>{vaultPath}/.piframe/models.json</code>. Works with Ollama, LM Studio, vLLM, SGLang, and custom endpoints.
            </p>
          </div>
          {!serverForm && (
            <ActionButton icon="plus" onClick={() => openNewServerForm()}>
              Add server
            </ActionButton>
          )}
        </div>

        {customError && (
          <div className="sidechat-error" role="alert" style={{ marginTop: '0.7rem', marginBottom: 0 }}>
            {customError}
          </div>
        )}

        {serverForm && (
          <form
            className="local-server-editor"
            onSubmit={(event) => {
              event.preventDefault()
              void handleSaveServer()
            }}
          >
            {!serverForm.editingId && (
              <div className="local-preset-bar" role="group" aria-label="Server presets">
                {LOCAL_SERVER_PRESETS.map((preset) => (
                  <button
                    key={preset.key}
                    type="button"
                    className={`local-preset-pill${serverForm.presetKey === preset.key ? ' active' : ''}`}
                    onClick={() => applyPreset(preset)}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}

            <div className="local-form-grid">
              <label className="settings-field">
                <span>Provider ID</span>
                <input
                  type="text"
                  aria-label="Provider ID"
                  placeholder="ollama"
                  value={serverForm.id}
                  disabled={Boolean(serverForm.editingId)}
                  onChange={(event) =>
                    setServerForm((current) => (current ? { ...current, id: event.target.value } : current))
                  }
                />
              </label>

              <label className="settings-field">
                <span>Display Name (optional)</span>
                <input
                  type="text"
                  aria-label="Display name"
                  placeholder="Ollama"
                  value={serverForm.name}
                  onChange={(event) =>
                    setServerForm((current) => (current ? { ...current, name: event.target.value } : current))
                  }
                />
              </label>

              <label className="settings-field">
                <span>Base URL</span>
                <input
                  type="text"
                  aria-label="Base URL"
                  placeholder="http://localhost:11434/v1"
                  value={serverForm.baseUrl}
                  onChange={(event) =>
                    setServerForm((current) =>
                      current ? { ...current, baseUrl: event.target.value } : current
                    )
                  }
                />
              </label>

              <label className="settings-field">
                <span>API Protocol</span>
                <select
                  aria-label="API protocol"
                  value={serverForm.api}
                  onChange={(event) =>
                    setServerForm((current) =>
                      current ? { ...current, api: event.target.value as CustomProviderApi } : current
                    )
                  }
                >
                  {API_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="settings-field local-form-span">
                <span>API Key (optional for local servers)</span>
                <input
                  type="password"
                  aria-label="Server API key"
                  placeholder="Defaults to provider ID (e.g. ollama) if left blank"
                  value={serverForm.apiKey}
                  onChange={(event) =>
                    setServerForm((current) =>
                      current ? { ...current, apiKey: event.target.value } : current
                    )
                  }
                />
              </label>
            </div>

            <div className="local-models-subhead">
              <div>
                <strong>Models</strong>
                <span className="meta" style={{ marginLeft: '0.45rem' }}>
                  Add model IDs manually or fetch them from the running server.
                </span>
              </div>
              <div className="provider-row-actions">
                <ActionButton
                  icon="refresh"
                  className="secondary"
                  disabled={discovering || !serverForm.baseUrl.trim()}
                  onClick={() => void handleDiscoverModels()}
                >
                  {discovering ? 'Fetching…' : 'Fetch models'}
                </ActionButton>
                <ActionButton icon="plus" className="secondary" onClick={() => addModelRow()}>
                  Add model
                </ActionButton>
              </div>
            </div>

            {discoverError && (
              <div className="sidechat-error" role="alert" style={{ marginTop: '0.5rem', marginBottom: 0 }}>
                {discoverError}
              </div>
            )}

            {discoveredModels && discoveredModels.length > 0 && (
              <div className="local-discovered-box">
                <div className="meta" style={{ marginBottom: '0.35rem' }}>
                  Found {discoveredModels.length} model{discoveredModels.length === 1 ? '' : 's'} — click to add:
                </div>
                <div className="local-discovered-chips">
                  {discoveredModels.map((item) => {
                    const alreadyAdded = serverForm.models.some((row) => row.id.trim() === item.id)
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`local-discovered-chip${alreadyAdded ? ' added' : ''}`}
                        disabled={alreadyAdded}
                        onClick={() => addModelRow(item.id, item.name ?? '')}
                      >
                        <span>{item.id}</span>
                        <span>{alreadyAdded ? '✓' : '+'}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            <div className="local-editable-models">
              {serverForm.models.map((row, index) => (
                <div key={row.key} className="local-editable-model-row">
                  <div className="local-editable-model-inputs">
                    <input
                      type="text"
                      aria-label={`Model ${index + 1} ID`}
                      placeholder="Model ID (e.g. qwen2.5-coder:7b)"
                      value={row.id}
                      onChange={(event) => updateModelRow(row.key, { id: event.target.value })}
                    />
                    <input
                      type="text"
                      aria-label={`Model ${index + 1} name`}
                      placeholder="Display name (optional)"
                      value={row.name}
                      onChange={(event) => updateModelRow(row.key, { name: event.target.value })}
                    />
                    <input
                      type="number"
                      min={1}
                      aria-label={`Model ${index + 1} context window`}
                      placeholder="Context (128000)"
                      value={row.contextWindow}
                      onChange={(event) => updateModelRow(row.key, { contextWindow: event.target.value })}
                    />
                    <input
                      type="number"
                      min={1}
                      aria-label={`Model ${index + 1} max tokens`}
                      placeholder="Max tokens (16384)"
                      value={row.maxTokens}
                      onChange={(event) => updateModelRow(row.key, { maxTokens: event.target.value })}
                    />
                  </div>
                  <div className="local-editable-model-flags">
                    <label className="local-checkbox">
                      <input
                        type="checkbox"
                        checked={row.reasoning}
                        onChange={(event) => updateModelRow(row.key, { reasoning: event.target.checked })}
                      />
                      <span>Reasoning</span>
                    </label>
                    <label className="local-checkbox">
                      <input
                        type="checkbox"
                        checked={row.vision}
                        onChange={(event) => updateModelRow(row.key, { vision: event.target.checked })}
                      />
                      <span>Vision</span>
                    </label>
                    <button
                      type="button"
                      className="ghost local-remove-row-btn"
                      aria-label={`Remove model ${index + 1}`}
                      onClick={() => removeModelRow(row.key)}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="settings-field-row" style={{ marginTop: '0.8rem' }}>
              <ActionButton icon="save" type="submit" disabled={customBusy}>
                {customBusy ? 'Saving…' : serverForm.editingId ? 'Save changes' : 'Save server'}
              </ActionButton>
              <ActionButton
                icon="close"
                className="secondary"
                disabled={customBusy}
                onClick={() => {
                  setServerForm(null)
                  setCustomError(null)
                  setDiscoverError(null)
                  setDiscoveredModels(null)
                }}
              >
                Cancel
              </ActionButton>
            </div>
          </form>
        )}

        {loadingCustom ? (
          <p className="meta" style={{ margin: '0.75rem 0 0' }}>
            Loading local servers…
          </p>
        ) : customProviders.length === 0 ? (
          !serverForm && (
            <p className="meta" style={{ margin: '0.75rem 0 0' }}>
              No compatible local servers configured yet. Click <strong>Add server</strong> to set up Ollama, LM Studio, vLLM, SGLang, or another endpoint.
            </p>
          )
        ) : (
          <div className="local-server-list">
            {customProviders.map((provider) => (
              <div key={provider.id} className="local-server-row">
                <div className="local-server-row-head">
                  <div className="provider-row-info">
                    <div className="provider-row-name">
                      <span>{provider.name || provider.id}</span>
                      <span className="provider-status-pill ok">{provider.api}</span>
                    </div>
                    <span className="meta" style={{ fontFamily: 'var(--font-mono)' }}>
                      {provider.id} · {provider.baseUrl}
                    </span>
                  </div>
                  <div className="provider-row-actions">
                    <ActionButton
                      icon="edit"
                      className="secondary"
                      disabled={customBusy}
                      onClick={() => openEditServerForm(provider)}
                    >
                      Edit
                    </ActionButton>
                    <ActionButton
                      icon="trash"
                      className="ghost"
                      disabled={customBusy}
                      onClick={() => void handleDeleteServer(provider.id)}
                    >
                      Remove
                    </ActionButton>
                  </div>
                </div>
                {provider.models.length > 0 && (
                  <div className="plugin-chips">
                    {provider.models.map((model) => (
                      <span key={model.id} className="plugin-chip">
                        {model.id}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
