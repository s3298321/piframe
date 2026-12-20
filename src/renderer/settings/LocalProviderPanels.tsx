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

const DEFAULT_LLAMA_URL = 'http://127.0.0.1:9931'
const DEFAULT_CUSTOM_URL = 'http://localhost:8080/v1'

const API_OPTIONS: ReadonlyArray<{ value: CustomProviderApi; label: string }> = [
  { value: 'openai-completions', label: 'OpenAI Completions (openai-completions)' },
  { value: 'openai-responses', label: 'OpenAI Responses (openai-responses)' },
  { value: 'anthropic-messages', label: 'Anthropic Messages (anthropic-messages)' },
  { value: 'google-generative-ai', label: 'Google Generative AI (google-generative-ai)' }
]

interface EditableModelRow {
  key: string
  id: string
  name: string
  reasoning: boolean
  vision: boolean
  video: boolean
  contextWindow: string
  maxTokens: string
}

interface CustomServerFormState {
  editingId: string | null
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
    video: false,
    contextWindow: '',
    maxTokens: ''
  }
}

function createNewServerForm(): CustomServerFormState {
  return {
    editingId: null,
    id: '',
    name: '',
    baseUrl: DEFAULT_CUSTOM_URL,
    api: 'openai-completions',
    apiKey: '',
    models: [createEmptyModelRow()]
  }
}

function formFromConfig(config: CustomProviderConfig): CustomServerFormState {
  return {
    editingId: config.id,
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
            video: Boolean(m.input?.includes('video')),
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

export interface LlamaRouterPanelProps {
  vaultPath: string | null
  refreshToken?: number
  onCatalogChanged: () => Promise<void> | void
  onStateChange?: (state: LlamaRouterState | null) => void
}

export function LlamaRouterPanel({
  vaultPath,
  refreshToken = 0,
  onCatalogChanged,
  onStateChange
}: LlamaRouterPanelProps): JSX.Element {
  const [llamaState, setLlamaState] = useState<LlamaRouterState | null>(null)
  const [loadingLlama, setLoadingLlama] = useState(true)
  const [llamaUrl, setLlamaUrl] = useState(DEFAULT_LLAMA_URL)
  const [llamaApiKey, setLlamaApiKey] = useState('')
  const [llamaBusy, setLlamaBusy] = useState(false)
  const [llamaModelBusy, setLlamaModelBusy] = useState<string | null>(null)
  const [llamaError, setLlamaError] = useState<string | null>(null)
  const [llamaNotice, setLlamaNotice] = useState<string | null>(null)

  const loadLlamaState = useCallback(async (): Promise<void> => {
    if (!vaultPath || !window.piframe.pi.getLlamaState) {
      setLoadingLlama(false)
      return
    }
    setLoadingLlama(true)
    try {
      const state = await window.piframe.pi.getLlamaState()
      setLlamaState(state)
      onStateChange?.(state)
      setLlamaUrl(state.serverUrl || DEFAULT_LLAMA_URL)
      setLlamaError(state.error ?? null)
    } catch (err) {
      setLlamaError((err as Error).message)
    } finally {
      setLoadingLlama(false)
    }
  }, [vaultPath, onStateChange])

  useEffect(() => {
    void loadLlamaState()
  }, [loadLlamaState, refreshToken])

  if (!vaultPath) {
    return (
      <div className="local-inline-panel">
        <p className="meta" style={{ margin: 0 }}>
          Open a vault to configure <code>llama.cpp</code>.
        </p>
      </div>
    )
  }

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
      onStateChange?.(next)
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

  const handleRefreshLlama = async (): Promise<void> => {
    setLlamaError(null)
    setLlamaNotice(null)
    setLlamaBusy(true)
    try {
      const next = await window.piframe.pi.getLlamaState()
      setLlamaState(next)
      onStateChange?.(next)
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
      onStateChange?.(next)
      setLlamaError(next.error ?? null)
      await onCatalogChanged()
    } catch (err) {
      setLlamaError((err as Error).message)
    } finally {
      setLlamaModelBusy(null)
    }
  }

  const llamaConfigured = Boolean(llamaState && llamaState.authSource !== 'none')
  const llamaConnected = Boolean(llamaState?.connected)

  return (
    <div className="local-inline-panel">
      <p className="meta" style={{ margin: '0 0 0.65rem' }}>
        Connect to <code>llama serve</code> (router mode) to discover and load local GGUF models on demand.
      </p>

      <form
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
          {llamaConfigured && (
            <ActionButton
              icon="refresh"
              className="secondary"
              disabled={llamaBusy || loadingLlama}
              onClick={() => void handleRefreshLlama()}
            >
              Refresh
            </ActionButton>
          )}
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
            <p className="meta" style={{ margin: 0 }}>
              No GGUF chat models found on the router. Download one with{' '}
              <code>llama download -hf &lt;repo&gt;</code> or start{' '}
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
                        {model.video && <span className="plugin-chip">video</span>}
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
  )
}

export interface CustomServerEditorProps {
  vaultPath: string | null
  initialConfig?: CustomProviderConfig
  onSaved: () => Promise<void> | void
  onCancel: () => void
}

export function CustomServerEditor({
  vaultPath,
  initialConfig,
  onSaved,
  onCancel
}: CustomServerEditorProps): JSX.Element {
  const [serverForm, setServerForm] = useState<CustomServerFormState>(() =>
    initialConfig ? formFromConfig(initialConfig) : createNewServerForm()
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [discovering, setDiscovering] = useState(false)
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredEndpointModel[] | null>(null)
  const [discoverError, setDiscoverError] = useState<string | null>(null)

  if (!vaultPath) {
    return (
      <div className="local-inline-panel">
        <p className="meta" style={{ margin: 0 }}>
          Open a vault to configure custom servers.
        </p>
      </div>
    )
  }

  const updateModelRow = (rowKey: string, patch: Partial<EditableModelRow>): void => {
    setServerForm((current) => ({
      ...current,
      models: current.models.map((row) => (row.key === rowKey ? { ...row, ...patch } : row))
    }))
  }

  const addModelRow = (initialId = '', initialName = ''): void => {
    setServerForm((current) => {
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
      const remaining = current.models.filter((row) => row.key !== rowKey)
      return {
        ...current,
        models: remaining.length > 0 ? remaining : [createEmptyModelRow()]
      }
    })
  }

  const handleDiscoverModels = async (): Promise<void> => {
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
    setError(null)
    const parsedModels: CustomModelConfig[] = []
    for (const row of serverForm.models) {
      const id = row.id.trim()
      if (!id) continue
      const contextWindow = row.contextWindow.trim() ? Number(row.contextWindow.trim()) : undefined
      const maxTokens = row.maxTokens.trim() ? Number(row.maxTokens.trim()) : undefined
      if (contextWindow !== undefined && (!Number.isFinite(contextWindow) || contextWindow <= 0)) {
        setError(`Invalid context window for model '${id}'.`)
        return
      }
      if (maxTokens !== undefined && (!Number.isFinite(maxTokens) || maxTokens <= 0)) {
        setError(`Invalid max tokens for model '${id}'.`)
        return
      }
      const inputModalities: Array<'text' | 'image' | 'video'> = ['text']
      if (row.vision) inputModalities.push('image')
      if (row.video && serverForm.api !== 'anthropic-messages') inputModalities.push('video')
      parsedModels.push({
        id,
        ...(row.name.trim() ? { name: row.name.trim() } : {}),
        ...(row.reasoning ? { reasoning: true } : {}),
        ...(inputModalities.length > 1 ? { input: inputModalities } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        ...(maxTokens !== undefined ? { maxTokens } : {})
      })
    }

    if (!serverForm.id.trim()) {
      setError('Enter a provider ID (e.g. ollama, lmstudio, local).')
      return
    }
    if (!serverForm.baseUrl.trim()) {
      setError('Enter the server Base URL.')
      return
    }
    if (parsedModels.length === 0) {
      setError('Add at least one model ID before saving.')
      return
    }

    setBusy(true)
    try {
      await window.piframe.pi.saveCustomProvider({
        id: serverForm.id.trim(),
        ...(serverForm.name.trim() ? { name: serverForm.name.trim() } : {}),
        baseUrl: serverForm.baseUrl.trim(),
        api: serverForm.api,
        apiKey: serverForm.apiKey.trim() || undefined,
        models: parsedModels
      })
      await onSaved()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="local-inline-panel"
      onSubmit={(event) => {
        event.preventDefault()
        void handleSaveServer()
      }}
    >
      <p className="meta" style={{ margin: '0 0 0.65rem' }}>
        Saved to <code>{vaultPath}/.piframe/models.json</code>. Works with Ollama, LM Studio, vLLM, SGLang, or any compatible endpoint.
      </p>

      {error && (
        <div className="sidechat-error" role="alert" style={{ marginBottom: '0.65rem' }}>
          {error}
        </div>
      )}

      <div className="local-form-grid">
        <label className="settings-field">
          <span>Provider ID</span>
          <input
            type="text"
            aria-label="Provider ID"
            placeholder="e.g. ollama, lmstudio, local"
            value={serverForm.id}
            disabled={Boolean(serverForm.editingId)}
            onChange={(event) => setServerForm((current) => ({ ...current, id: event.target.value }))}
          />
        </label>

        <label className="settings-field">
          <span>Display Name (optional)</span>
          <input
            type="text"
            aria-label="Display name"
            placeholder="e.g. Local Ollama"
            value={serverForm.name}
            onChange={(event) => setServerForm((current) => ({ ...current, name: event.target.value }))}
          />
        </label>

        <label className="settings-field">
          <span>Base URL</span>
          <input
            type="text"
            aria-label="Base URL"
            placeholder="http://localhost:11434/v1"
            value={serverForm.baseUrl}
            onChange={(event) => setServerForm((current) => ({ ...current, baseUrl: event.target.value }))}
          />
        </label>

        <label className="settings-field">
          <span>API Protocol</span>
          <select
            aria-label="API protocol"
            value={serverForm.api}
            onChange={(event) =>
              setServerForm((current) => ({ ...current, api: event.target.value as CustomProviderApi }))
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
            placeholder="Defaults to provider ID if left blank"
            value={serverForm.apiKey}
            onChange={(event) => setServerForm((current) => ({ ...current, apiKey: event.target.value }))}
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
                placeholder="Model ID (e.g. qwen3:4b)"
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
                placeholder="Context (e.g. 32768)"
                value={row.contextWindow}
                onChange={(event) => updateModelRow(row.key, { contextWindow: event.target.value })}
              />
              <input
                type="number"
                min={1}
                aria-label={`Model ${index + 1} max tokens`}
                placeholder="Max tokens (e.g. 8192)"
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
              {serverForm.api !== 'anthropic-messages' && (
                <label className="local-checkbox">
                  <input
                    type="checkbox"
                    checked={row.video}
                    onChange={(event) =>
                      updateModelRow(row.key, {
                        video: event.target.checked,
                        ...(event.target.checked ? { vision: true } : {})
                      })
                    }
                  />
                  <span>Video</span>
                </label>
              )}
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
        <ActionButton icon="save" type="submit" disabled={busy}>
          {busy ? 'Saving…' : serverForm.editingId ? 'Save changes' : 'Save server'}
        </ActionButton>
        <ActionButton icon="close" className="secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </ActionButton>
      </div>
    </form>
  )
}
