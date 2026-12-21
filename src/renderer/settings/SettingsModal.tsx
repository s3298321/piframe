import { useCallback, useEffect, useMemo, useState } from 'react'
import type { JSX } from 'react'
import type {
  CustomProviderConfig,
  DictationModel,
  LlamaRouterState,
  PiAuthFlowEvent,
  PiModelInfo,
  PiProviderInfo,
  PiThinkingLevel,
  PiframePluginManifest,
  PluginPackageInfo,
  PluginPackageProgressEvent,
  ThemeId,
  VaultSettings,
  VoiceProviderInfo
} from '@shared/types'
import { createPortal } from 'react-dom'
import ActionButton, { Icon } from '../components/ActionButton'
import { ProviderLogo } from '../components/ProviderLogo'
import { CustomServerEditor, LlamaRouterPanel } from './LocalProviderPanels'
import SystemPromptsTab from './SystemPromptsTab'

export type SettingsTab = 'providers' | 'models' | 'prompts' | 'vault' | 'plugins'

const THINKING_LEVEL_OPTIONS: ReadonlyArray<{ value: PiThinkingLevel; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' }
]

const DICTATION_MODEL_OPTIONS: ReadonlyArray<{ value: DictationModel; label: string }> = [
  { value: 'gpt-live-transcribe', label: 'GPT Live Transcribe' },
  { value: 'gpt-realtime-whisper', label: 'GPT Realtime Whisper' }
]

export interface SettingsModalProps {
  initialTab?: SettingsTab
  vaultPath: string | null
  settings: VaultSettings | null
  theme: ThemeId
  onThemeChange: (theme: ThemeId) => Promise<void>
  onUpdateSettings: (patch: Partial<VaultSettings>) => Promise<void>
  onProvidersChanged: () => void
  onClose: () => void
}

interface ActiveAuthFlow {
  flowId: string
  providerId: string
  info?: { message: string; links?: Array<{ url: string; label?: string }> }
  authUrl?: { url: string; instructions?: string }
  deviceCode?: { userCode: string; verificationUri: string; expiresInSeconds?: number }
  progress?: string
  prompt?: {
    promptId: string
    promptType: 'text' | 'secret' | 'select' | 'manual_code'
    message: string
    placeholder?: string
    options?: Array<{ id: string; label: string; description?: string }>
  }
  status: 'active' | 'success' | 'error'
  error?: string
}

function authStatusLabel(provider: PiProviderInfo): { text: string; connected: boolean } {
  if (!provider.configured) return { text: 'Not connected', connected: false }
  if (provider.authLabel) return { text: provider.authLabel, connected: true }
  if (provider.usingOAuth) return { text: 'Connected via OAuth', connected: true }
  if (provider.authSource === 'environment') return { text: 'Environment', connected: true }
  return { text: 'API Key configured', connected: true }
}

export default function SettingsModal({
  initialTab = 'providers',
  vaultPath,
  settings,
  theme,
  onThemeChange,
  onUpdateSettings,
  onProvidersChanged,
  onClose
}: SettingsModalProps): JSX.Element {
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const [providers, setProviders] = useState<PiProviderInfo[]>([])
  const [customProviders, setCustomProviders] = useState<CustomProviderConfig[]>([])
  const [models, setModels] = useState<PiModelInfo[]>([])
  const [voiceProviders, setVoiceProviders] = useState<VoiceProviderInfo[]>([])
  const [plugins, setPlugins] = useState<PiframePluginManifest[]>([])
  const [pluginPackages, setPluginPackages] = useState<PluginPackageInfo[]>([])
  const [installSpec, setInstallSpec] = useState('')
  const [packageBusy, setPackageBusy] = useState(false)
  const [checkingUpdates, setCheckingUpdates] = useState(false)
  const [packageProgress, setPackageProgress] = useState<string | null>(null)
  const [pluginError, setPluginError] = useState<string | null>(null)
  const [loadingProviders, setLoadingProviders] = useState(true)
  const [loadingPlugins, setLoadingPlugins] = useState(false)
  const [busyProvider, setBusyProvider] = useState<string | null>(null)
  const [apiKeyOpenFor, setApiKeyOpenFor] = useState<string | null>(null)
  const [apiKeyValue, setApiKeyValue] = useState('')
  const [llamaConfigOpen, setLlamaConfigOpen] = useState(false)
  const [llamaRefreshToken, setLlamaRefreshToken] = useState(0)
  const [llamaState, setLlamaState] = useState<LlamaRouterState | null>(null)
  const [editingCustomId, setEditingCustomId] = useState<string | null>(null)
  const [addCustomOpen, setAddCustomOpen] = useState(false)
  const [authFlow, setAuthFlow] = useState<ActiveAuthFlow | null>(null)
  const [promptInput, setPromptInput] = useState('')
  const [copiedCode, setCopiedCode] = useState(false)
  const [providerError, setProviderError] = useState<string | null>(null)
  const [providerQuery, setProviderQuery] = useState('')

  // Local editable vault settings
  const [assetsDir, setAssetsDir] = useState(settings?.assetsDir ?? '.assets')
  const [sketchWidth, setSketchWidth] = useState(settings?.sketch.width ?? 450)
  const [sketchHeight, setSketchHeight] = useState(settings?.sketch.height ?? 300)
  const [sketchShortcut, setSketchShortcut] = useState(settings?.sketch.shortcut ?? 'Mod-e')
  const [recordingShortcut, setRecordingShortcut] = useState(false)
  const [vaultMessage, setVaultMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!settings) return
    setAssetsDir(settings.assetsDir)
    setSketchWidth(settings.sketch.width)
    setSketchHeight(settings.sketch.height)
    setSketchShortcut(settings.sketch.shortcut)
  }, [settings])

  const loadProviders = useCallback(async (): Promise<void> => {
    setLoadingProviders(true)
    try {
      const [list, modelList, voiceList, customList] = await Promise.all([
        window.piframe.pi.listProviders(),
        window.piframe.pi.listModels(),
        window.piframe.voice?.listProviders
          ? window.piframe.voice.listProviders().catch(() => [] as VoiceProviderInfo[])
          : Promise.resolve([] as VoiceProviderInfo[]),
        window.piframe.pi.listCustomProviders
          ? window.piframe.pi.listCustomProviders().catch(() => [] as CustomProviderConfig[])
          : Promise.resolve([] as CustomProviderConfig[])
      ])
      setProviders(list)
      setModels(modelList)
      setVoiceProviders(voiceList)
      setCustomProviders(customList)
    } catch (err) {
      setProviderError((err as Error).message)
    } finally {
      setLoadingProviders(false)
    }
  }, [])

  const loadPlugins = useCallback(async (reload = false): Promise<void> => {
    setLoadingPlugins(true)
    setPluginError(null)
    try {
      const [list, pkgs] = await Promise.all([
        reload ? window.piframe.plugins.reload() : window.piframe.plugins.list(),
        typeof window.piframe.plugins.listPackages === 'function'
          ? window.piframe.plugins.listPackages().catch(() => [] as PluginPackageInfo[])
          : Promise.resolve([] as PluginPackageInfo[])
      ])
      setPlugins(list)
      setPluginPackages(pkgs)
    } catch (err) {
      setPluginError((err as Error).message)
    } finally {
      setLoadingPlugins(false)
    }
  }, [])

  useEffect(() => {
    if (typeof window.piframe.plugins.onProgress !== 'function') return
    return window.piframe.plugins.onProgress((ev: PluginPackageProgressEvent) => {
      if (ev.type === 'complete' || ev.type === 'result') {
        setPackageProgress(ev.message ?? `${ev.action} finished for ${ev.source}`)
      } else if (ev.type === 'error') {
        setPackageProgress(null)
        setPluginError(ev.message ?? `Failed to ${ev.action} ${ev.source}`)
      } else {
        setPackageProgress(ev.message ?? `${ev.action} ${ev.source}…`)
      }
    })
  }, [])

  const handleInstallPackage = async (): Promise<void> => {
    const spec = installSpec.trim()
    if (!spec || packageBusy || typeof window.piframe.plugins.installPackage !== 'function') return
    setPackageBusy(true)
    setPluginError(null)
    setPackageProgress(`Installing ${spec}…`)
    try {
      const result = await window.piframe.plugins.installPackage(spec)
      setPluginPackages(result.packages)
      setPlugins(result.plugins)
      setInstallSpec('')
      setPackageProgress(`Installed ${spec}`)
    } catch (err) {
      setPluginError((err as Error).message)
      setPackageProgress(null)
    } finally {
      setPackageBusy(false)
    }
  }

  const handleRemovePackage = async (source: string): Promise<void> => {
    if (packageBusy || typeof window.piframe.plugins.removePackage !== 'function') return
    setPackageBusy(true)
    setPluginError(null)
    setPackageProgress(`Removing ${source}…`)
    try {
      const result = await window.piframe.plugins.removePackage(source)
      setPluginPackages(result.packages)
      setPlugins(result.plugins)
      setPackageProgress(null)
    } catch (err) {
      setPluginError((err as Error).message)
      setPackageProgress(null)
    } finally {
      setPackageBusy(false)
    }
  }

  const handleUpdatePackages = async (source?: string): Promise<void> => {
    if (packageBusy || typeof window.piframe.plugins.updatePackages !== 'function') return
    setPackageBusy(true)
    setPluginError(null)
    setPackageProgress(source ? `Updating ${source}…` : 'Updating packages…')
    try {
      const result = await window.piframe.plugins.updatePackages(source)
      setPluginPackages(result.packages)
      setPlugins(result.plugins)
      setPackageProgress(source ? `Updated ${source}` : 'Packages up to date')
    } catch (err) {
      setPluginError((err as Error).message)
      setPackageProgress(null)
    } finally {
      setPackageBusy(false)
    }
  }

  const handleCheckUpdates = async (): Promise<void> => {
    if (checkingUpdates || typeof window.piframe.plugins.checkUpdates !== 'function') return
    setCheckingUpdates(true)
    setPluginError(null)
    try {
      const updated = await window.piframe.plugins.checkUpdates()
      setPluginPackages(updated)
    } catch (err) {
      setPluginError((err as Error).message)
    } finally {
      setCheckingUpdates(false)
    }
  }

  const handleTogglePlugin = async (plugin: PiframePluginManifest): Promise<void> => {
    if (loadingPlugins || typeof window.piframe.plugins.setEnabled !== 'function') return
    setLoadingPlugins(true)
    setPluginError(null)
    try {
      const next = await window.piframe.plugins.setEnabled(plugin.id, !plugin.enabled)
      setPlugins(next)
    } catch (err) {
      setPluginError((err as Error).message)
    } finally {
      setLoadingPlugins(false)
    }
  }

  useEffect(() => {
    void loadProviders()
    void loadPlugins(false)
  }, [loadProviders, loadPlugins])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !recordingShortcut && !event.defaultPrevented) {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose, recordingShortcut])

  // Subscribe to OAuth flow events from pi main process.
  useEffect(() => {
    const unsubscribe = window.piframe.pi.onEvent((event) => {
      if (event.type !== 'auth_flow') return
      const flowEvent: PiAuthFlowEvent = event.event
      setAuthFlow((current) => {
        if (current && current.flowId !== flowEvent.flowId) return current
        const base: ActiveAuthFlow = current ?? {
          flowId: flowEvent.flowId,
          providerId: flowEvent.providerId,
          status: 'active'
        }
        switch (flowEvent.type) {
          case 'info':
            return { ...base, info: { message: flowEvent.message, links: flowEvent.links } }
          case 'auth_url':
            return { ...base, authUrl: { url: flowEvent.url, instructions: flowEvent.instructions } }
          case 'device_code':
            return {
              ...base,
              deviceCode: {
                userCode: flowEvent.userCode,
                verificationUri: flowEvent.verificationUri,
                expiresInSeconds: flowEvent.expiresInSeconds
              }
            }
          case 'progress':
            return { ...base, progress: flowEvent.message }
          case 'prompt':
            setPromptInput('')
            return {
              ...base,
              prompt: {
                promptId: flowEvent.promptId,
                promptType: flowEvent.promptType,
                message: flowEvent.message,
                placeholder: flowEvent.placeholder,
                options: flowEvent.options
              }
            }
          case 'success':
            void loadProviders()
            onProvidersChanged()
            return { ...base, prompt: undefined, progress: 'Connected successfully.', status: 'success' }
          case 'error':
            return { ...base, prompt: undefined, status: 'error', error: flowEvent.message }
        }
      })
    })
    return unsubscribe
  }, [loadProviders, onProvidersChanged])

  const startOAuth = async (providerId: string): Promise<void> => {
    setProviderError(null)
    setBusyProvider(providerId)
    try {
      const { flowId } = await window.piframe.pi.startOAuthLogin(providerId)
      setAuthFlow({ flowId, providerId, progress: 'Starting OAuth flow…', status: 'active' })
    } catch (err) {
      setProviderError((err as Error).message)
    } finally {
      setBusyProvider(null)
    }
  }

  const submitPrompt = async (value: string): Promise<void> => {
    if (!authFlow?.prompt) return
    const { flowId, prompt } = authFlow
    try {
      await window.piframe.pi.submitOAuthCode(flowId, prompt.promptId, value)
      setAuthFlow((current) =>
        current && current.flowId === flowId ? { ...current, prompt: undefined, progress: 'Verifying…' } : current
      )
      setPromptInput('')
    } catch (err) {
      setProviderError((err as Error).message)
    }
  }

  const saveApiKey = async (providerId: string): Promise<void> => {
    const trimmed = apiKeyValue.trim()
    if (!trimmed) return
    setProviderError(null)
    setBusyProvider(providerId)
    try {
      const updated = await window.piframe.pi.setApiKey(providerId, trimmed)
      setProviders((current) => current.map((p) => (p.id === updated.id ? updated : p)))
      const [refreshedModels, refreshedVoice] = await Promise.all([
        window.piframe.pi.listModels().catch(() => null),
        window.piframe.voice?.listProviders
          ? window.piframe.voice.listProviders().catch(() => null)
          : Promise.resolve(null)
      ])
      if (refreshedModels) setModels(refreshedModels)
      if (refreshedVoice) setVoiceProviders(refreshedVoice)
      setApiKeyOpenFor(null)
      setApiKeyValue('')
      onProvidersChanged()
    } catch (err) {
      setProviderError((err as Error).message)
    } finally {
      setBusyProvider(null)
    }
  }

  const logoutProvider = async (providerId: string): Promise<void> => {
    setProviderError(null)
    setBusyProvider(providerId)
    try {
      const updated = await window.piframe.pi.logoutProvider(providerId)
      setProviders((current) => current.map((p) => (p.id === updated.id ? updated : p)))
      const [refreshedModels, refreshedVoice] = await Promise.all([
        window.piframe.pi.listModels().catch(() => null),
        window.piframe.voice?.listProviders
          ? window.piframe.voice.listProviders().catch(() => null)
          : Promise.resolve(null)
      ])
      if (refreshedModels) setModels(refreshedModels)
      if (refreshedVoice) setVoiceProviders(refreshedVoice)
      if (authFlow?.providerId === providerId) setAuthFlow(null)
      if (providerId === 'llama.cpp') {
        setLlamaState(null)
        setLlamaRefreshToken((n) => n + 1)
      }
      onProvidersChanged()
    } catch (err) {
      setProviderError((err as Error).message)
    } finally {
      setBusyProvider(null)
    }
  }

  const removeCustomProvider = async (providerId: string): Promise<void> => {
    setProviderError(null)
    setBusyProvider(providerId)
    try {
      await window.piframe.pi.deleteCustomProvider(providerId)
      if (editingCustomId === providerId) {
        setEditingCustomId(null)
      }
      await loadProviders()
      onProvidersChanged()
    } catch (err) {
      setProviderError((err as Error).message)
    } finally {
      setBusyProvider(null)
    }
  }

  const saveVaultSettings = async (): Promise<void> => {
    if (!settings) return
    const cleanAssets = assetsDir.trim().replace(/^\/+|\/+$/g, '') || '.assets'
    const width = Math.max(96, Math.min(4096, Math.round(Number(sketchWidth) || 450)))
    const height = Math.max(96, Math.min(4096, Math.round(Number(sketchHeight) || 300)))
    const shortcut = sketchShortcut.trim() || 'Mod-e'
    try {
      await onUpdateSettings({
        assetsDir: cleanAssets,
        sketch: { width, height, shortcut }
      })
      setVaultMessage('Saved.')
      setTimeout(() => setVaultMessage(null), 2000)
    } catch (err) {
      setVaultMessage((err as Error).message)
    }
  }

  const handleLocalCatalogChanged = useCallback(async (): Promise<void> => {
    await loadProviders()
    onProvidersChanged()
  }, [loadProviders, onProvidersChanged])

  const configuredProviderIds = useMemo(
    () => new Set(providers.filter((p) => p.configured).map((p) => p.id)),
    [providers]
  )

  const modelsByProvider = useMemo(() => {
    const map = new Map<string, PiModelInfo[]>()
    for (const model of models) {
      if (!model.available && !configuredProviderIds.has(model.provider)) continue
      const bucket = map.get(model.provider) ?? []
      bucket.push(model)
      map.set(model.provider, bucket)
    }
    return map
  }, [models, configuredProviderIds])

  const configuredModelProviders = useMemo(() => {
    const byId = new Map(providers.map((p) => [p.id, p]))
    return Array.from(modelsByProvider.keys()).map((id) => ({
      id,
      name: byId.get(id)?.name ?? id
    }))
  }, [modelsByProvider, providers])

  const customProviderById = useMemo(
    () => new Map(customProviders.map((provider) => [provider.id, provider])),
    [customProviders]
  )

  const normalizedProviderQuery = providerQuery.trim().toLowerCase()
  const filteredProviders = normalizedProviderQuery
    ? providers.filter(
        (provider) =>
          provider.name.toLowerCase().includes(normalizedProviderQuery) ||
          provider.id.toLowerCase().includes(normalizedProviderQuery)
      )
    : providers

  const showCustomCard =
    !normalizedProviderQuery ||
    'custom local server compatible ollama lm studio lmstudio vllm sglang openai anthropic'.includes(
      normalizedProviderQuery
    )

  return createPortal(
    <div
      className="dialog-backdrop"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          event.preventDefault()
          onClose()
        }
      }}
    >
      <div className="settings-modal" role="dialog" aria-modal="true" aria-label="Settings">
        <div className="settings-modal-head">
          <h2>Settings</h2>
          <button type="button" className="ghost sidechat-close" aria-label="Close settings" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="settings-modal-body">
          <nav className="settings-modal-nav" role="tablist" aria-label="Settings sections">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'providers'}
              className="settings-modal-tab"
              onClick={() => setTab('providers')}
            >
              <Icon name="key" />
              <span>Providers & Auth</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'models'}
              className="settings-modal-tab"
              onClick={() => setTab('models')}
            >
              <Icon name="sparkles" />
              <span>Default Models</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'prompts'}
              className="settings-modal-tab"
              onClick={() => setTab('prompts')}
            >
              <Icon name="fileText" />
              <span>System Prompts</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'vault'}
              className="settings-modal-tab"
              onClick={() => setTab('vault')}
            >
              <Icon name="settings" />
              <span>Vault & Appearance</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'plugins'}
              className="settings-modal-tab"
              onClick={() => setTab('plugins')}
            >
              <Icon name="puzzle" />
              <span>Plugins & Extensions</span>
            </button>
          </nav>

          <div className="settings-modal-content" role="tabpanel">
            {tab === 'providers' && (
              <div>
                <h3>Providers & Authentication</h3>
                <p className="settings-modal-lead">
                  Connect your pi providers via OAuth, API keys, llama.cpp, or custom compatible servers. Credentials stay in pi’s local auth store and never leave the main process.
                </p>

                {providerError && (
                  <div className="sidechat-error" role="alert" style={{ marginBottom: '0.85rem' }}>
                    {providerError}
                  </div>
                )}

                <div className="provider-search" role="search">
                  <Icon name="search" className="provider-search-icon" />
                  <input
                    type="search"
                    aria-label="Search providers"
                    placeholder="Search providers…"
                    value={providerQuery}
                    onChange={(event) => setProviderQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape' && providerQuery) {
                        event.preventDefault()
                        event.stopPropagation()
                        setProviderQuery('')
                      }
                    }}
                  />
                  {providerQuery && (
                    <button
                      type="button"
                      className="provider-search-clear"
                      aria-label="Clear provider search"
                      onClick={() => setProviderQuery('')}
                    >
                      <Icon name="close" />
                    </button>
                  )}
                </div>

                {loadingProviders ? (
                  <p className="meta">Loading providers…</p>
                ) : filteredProviders.length === 0 && !showCustomCard ? (
                  <div className="settings-card">
                    <p className="meta" style={{ margin: 0 }}>
                      {normalizedProviderQuery
                        ? `No providers match “${providerQuery.trim()}”.`
                        : 'No providers available.'}
                    </p>
                  </div>
                ) : (
                  <div className="provider-list">
                    {filteredProviders.map((provider) => {
                      const isLlama = provider.id === 'llama.cpp'
                      const customConfig = provider.isCustom ? customProviderById.get(provider.id) : undefined
                      const status = isLlama && llamaState
                        ? llamaState.connected
                          ? { text: 'Connected', connected: true }
                          : llamaState.authSource !== 'none'
                            ? { text: 'Unreachable', connected: false }
                            : { text: 'Not connected', connected: false }
                        : customConfig
                          ? { text: customConfig.api, connected: true }
                          : authStatusLabel(provider)
                      const isFlowTarget = authFlow?.providerId === provider.id
                      const isKeyOpen = apiKeyOpenFor === provider.id
                      const isCustomOpen = Boolean(provider.isCustom && editingCustomId === provider.id)
                      const busy = busyProvider === provider.id
                      return (
                        <div
                          key={provider.id}
                          className={`provider-row${provider.configured ? ' configured' : ''}`}
                        >
                          <div className="provider-row-head">
                            <div className="provider-row-info">
                              <div className="provider-row-name">
                                <span>{provider.name}</span>
                                <span className={`provider-status-pill${status.connected ? ' ok' : ''}`}>
                                  {status.text}
                                </span>
                              </div>
                              <span
                                className="meta"
                                style={customConfig ? { fontFamily: 'var(--font-mono)' } : undefined}
                              >
                                {customConfig ? `${provider.id} · ${customConfig.baseUrl}` : provider.id}
                              </span>
                            </div>
                            <div className="provider-row-actions">
                              {isLlama && (
                                <ActionButton
                                  icon="server"
                                  className="secondary"
                                  disabled={busy}
                                  onClick={() => setLlamaConfigOpen((open) => !open)}
                                >
                                  Configure
                                </ActionButton>
                              )}
                              {provider.isCustom && (
                                <>
                                  <ActionButton
                                    icon="server"
                                    className="secondary"
                                    disabled={busy}
                                    onClick={() =>
                                      setEditingCustomId((current) =>
                                        current === provider.id ? null : provider.id
                                      )
                                    }
                                  >
                                    Configure
                                  </ActionButton>
                                  <ActionButton
                                    icon="trash"
                                    className="ghost"
                                    disabled={busy}
                                    onClick={() => void removeCustomProvider(provider.id)}
                                  >
                                    Remove
                                  </ActionButton>
                                </>
                              )}
                              {provider.supportsOAuth && (
                                <ActionButton
                                  icon="signIn"
                                  className={provider.configured ? 'secondary' : ''}
                                  disabled={busy}
                                  onClick={() => void startOAuth(provider.id)}
                                >
                                  Sign in with OAuth
                                </ActionButton>
                              )}
                              {provider.supportsApiKey && !provider.isLocal && (
                                <ActionButton
                                  icon="key"
                                  className="secondary"
                                  disabled={busy}
                                  onClick={() => {
                                    setApiKeyOpenFor(isKeyOpen ? null : provider.id)
                                    setApiKeyValue('')
                                  }}
                                >
                                  Set API Key
                                </ActionButton>
                              )}
                              {provider.configured &&
                                provider.authSource !== 'environment' &&
                                !provider.isCustom && (
                                  <ActionButton
                                    icon="signOut"
                                    className="ghost"
                                    disabled={busy}
                                    onClick={() => void logoutProvider(provider.id)}
                                  >
                                    Disconnect
                                  </ActionButton>
                                )}
                            </div>
                          </div>

                          {provider.isCustom && !isCustomOpen && customConfig && customConfig.models.length > 0 && (
                            <div className="plugin-chips">
                              {customConfig.models.map((model) => (
                                <span key={model.id} className="plugin-chip">
                                  {model.id}
                                </span>
                              ))}
                            </div>
                          )}

                          {isLlama && llamaConfigOpen && (
                            <LlamaRouterPanel
                              vaultPath={vaultPath}
                              refreshToken={llamaRefreshToken}
                              onCatalogChanged={handleLocalCatalogChanged}
                              onStateChange={setLlamaState}
                            />
                          )}

                          {isCustomOpen && customConfig && (
                            <CustomServerEditor
                              key={customConfig.id}
                              vaultPath={vaultPath}
                              initialConfig={customConfig}
                              onSaved={async () => {
                                setEditingCustomId(null)
                                await handleLocalCatalogChanged()
                              }}
                              onCancel={() => setEditingCustomId(null)}
                            />
                          )}

                          {isKeyOpen && (
                            <form
                              className="provider-apikey-form"
                              onSubmit={(event) => {
                                event.preventDefault()
                                void saveApiKey(provider.id)
                              }}
                            >
                              <input
                                autoFocus
                                type="password"
                                placeholder={`Enter ${provider.name} API key…`}
                                value={apiKeyValue}
                                onChange={(event) => setApiKeyValue(event.target.value)}
                              />
                              <ActionButton icon="save" type="submit" disabled={!apiKeyValue.trim() || busy}>
                                Save
                              </ActionButton>
                              <ActionButton
                                icon="close"
                                className="secondary"
                                onClick={() => {
                                  setApiKeyOpenFor(null)
                                  setApiKeyValue('')
                                }}
                              >
                                Cancel
                              </ActionButton>
                            </form>
                          )}

                          {isFlowTarget && authFlow && (
                            <div className="oauth-flow-box">
                              {authFlow.info && (
                                <div>
                                  <div>{authFlow.info.message}</div>
                                  {authFlow.info.links?.map((link) => (
                                    <button
                                      key={link.url}
                                      type="button"
                                      className="ghost"
                                      onClick={() => void window.piframe.app.openExternal(link.url)}
                                    >
                                      {link.label || link.url} ↗
                                    </button>
                                  ))}
                                </div>
                              )}

                              {authFlow.authUrl && (
                                <div>
                                  {authFlow.authUrl.instructions && (
                                    <p style={{ margin: '0 0 0.4rem' }}>{authFlow.authUrl.instructions}</p>
                                  )}
                                  <ActionButton
                                    icon="externalLink"
                                    onClick={() => void window.piframe.app.openExternal(authFlow.authUrl!.url)}
                                  >
                                    Open sign-in page in browser
                                  </ActionButton>
                                </div>
                              )}

                              {authFlow.deviceCode && (
                                <div className="oauth-device-code">
                                  <code>{authFlow.deviceCode.userCode}</code>
                                  <ActionButton
                                    icon="copy"
                                    className="secondary"
                                    onClick={() => {
                                      void navigator.clipboard.writeText(authFlow.deviceCode!.userCode)
                                      setCopiedCode(true)
                                      setTimeout(() => setCopiedCode(false), 1800)
                                    }}
                                  >
                                    {copiedCode ? 'Copied' : 'Copy code'}
                                  </ActionButton>
                                  <ActionButton
                                    icon="externalLink"
                                    onClick={() =>
                                      void window.piframe.app.openExternal(authFlow.deviceCode!.verificationUri)
                                    }
                                  >
                                    Open verification URL
                                  </ActionButton>
                                </div>
                              )}

                              {authFlow.prompt && (
                                <div>
                                  <p style={{ margin: '0 0 0.4rem' }}>{authFlow.prompt.message}</p>
                                  {authFlow.prompt.promptType === 'select' && authFlow.prompt.options ? (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                                      {authFlow.prompt.options.map((opt) => (
                                        <button
                                          key={opt.id}
                                          type="button"
                                          className="secondary"
                                          style={{ textAlign: 'left', padding: '0.45rem 0.65rem' }}
                                          onClick={() => void submitPrompt(opt.id)}
                                        >
                                          <strong>{opt.label}</strong>
                                          {opt.description && (
                                            <span className="meta" style={{ display: 'block' }}>
                                              {opt.description}
                                            </span>
                                          )}
                                        </button>
                                      ))}
                                    </div>
                                  ) : (
                                    <form
                                      className="oauth-prompt-form"
                                      onSubmit={(event) => {
                                        event.preventDefault()
                                        if (promptInput.trim()) void submitPrompt(promptInput.trim())
                                      }}
                                    >
                                      <input
                                        autoFocus
                                        type={authFlow.prompt.promptType === 'secret' ? 'password' : 'text'}
                                        placeholder={authFlow.prompt.placeholder || 'Paste code or response…'}
                                        value={promptInput}
                                        onChange={(event) => setPromptInput(event.target.value)}
                                      />
                                      <ActionButton icon="check" type="submit" disabled={!promptInput.trim()}>
                                        Submit
                                      </ActionButton>
                                    </form>
                                  )}
                                </div>
                              )}

                              {authFlow.progress && (
                                <div className="meta" style={{ color: authFlow.status === 'success' ? 'var(--ok)' : undefined }}>
                                  {authFlow.progress}
                                </div>
                              )}
                              {authFlow.error && (
                                <div className="sidechat-error" role="alert" style={{ margin: 0 }}>
                                  {authFlow.error}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}

                    {showCustomCard && (
                      <div className="provider-row">
                        <div className="provider-row-head">
                          <div className="provider-row-info">
                            <div className="provider-row-name">
                              <span>Custom</span>
                            </div>
                            <span className="meta">OpenAI-, Anthropic-, or Google-compatible server</span>
                          </div>
                          <div className="provider-row-actions">
                            <ActionButton
                              icon="plus"
                              className="secondary"
                              onClick={() => setAddCustomOpen((open) => !open)}
                            >
                              Add server
                            </ActionButton>
                          </div>
                        </div>

                        {addCustomOpen && (
                          <CustomServerEditor
                            vaultPath={vaultPath}
                            onSaved={async () => {
                              setAddCustomOpen(false)
                              await handleLocalCatalogChanged()
                            }}
                            onCancel={() => setAddCustomOpen(false)}
                          />
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {tab === 'models' && (
              <div>
                <h3>Default Models</h3>
                <p className="settings-modal-lead">
                  Configure the default provider, model, and reasoning level used in different places across this vault.
                </p>

                {!settings ? (
                  <div className="settings-card">
                    <p className="meta" style={{ margin: 0 }}>
                      Open a vault to configure default model selections.
                    </p>
                  </div>
                ) : loadingProviders ? (
                  <p className="meta">Loading providers and models…</p>
                ) : (
                  <>
                    {configuredModelProviders.length === 0 && (
                      <div className="settings-card settings-models-empty">
                        <p className="meta" style={{ margin: 0 }}>
                          Connect at least one provider to choose default models for this vault.
                        </p>
                        <ActionButton icon="key" onClick={() => setTab('providers')}>
                          Configure providers
                        </ActionButton>
                      </div>
                    )}

                    {(
                      [
                        {
                          key: 'chat',
                          title: 'Chat',
                          description: 'Used when starting a new chat tab in this vault.',
                          emptyLabel: 'Automatic',
                          provider: settings.defaultProvider,
                          model: settings.defaultModel,
                          thinking: settings.defaultThinkingLevel,
                          onProviderChange: (nextProvider: string | null, nextModel: string | null) =>
                            void onUpdateSettings({
                              defaultProvider: nextProvider,
                              defaultModel: nextModel
                            }),
                          onModelChange: (nextModel: string | null) =>
                            void onUpdateSettings({ defaultModel: nextModel }),
                          onThinkingChange: (nextThinking: PiThinkingLevel) =>
                            void onUpdateSettings({ defaultThinkingLevel: nextThinking })
                        },
                        {
                          key: 'tab-title',
                          title: 'Tab Title Generation',
                          description: 'Generates short titles for new chat tabs after the first message.',
                          emptyLabel: 'Same as chat',
                          provider: settings.titleProvider,
                          model: settings.titleModel,
                          thinking: settings.titleThinkingLevel,
                          onProviderChange: (nextProvider: string | null, nextModel: string | null) =>
                            void onUpdateSettings({
                              titleProvider: nextProvider,
                              titleModel: nextModel
                            }),
                          onModelChange: (nextModel: string | null) =>
                            void onUpdateSettings({ titleModel: nextModel }),
                          onThinkingChange: (nextThinking: PiThinkingLevel) =>
                            void onUpdateSettings({ titleThinkingLevel: nextThinking })
                        }
                      ] as const
                    ).map((slot) => {
                      const providerModels = slot.provider
                        ? modelsByProvider.get(slot.provider) ?? []
                        : []
                      const providerConnected = Boolean(
                        slot.provider &&
                          configuredModelProviders.some((p) => p.id === slot.provider)
                      )
                      const providerDisplayName =
                        providers.find((p) => p.id === slot.provider)?.name ?? slot.provider ?? ''
                      const hasStoredModel = Boolean(
                        slot.model && providerModels.some((m) => m.id === slot.model)
                      )

                      return (
                        <div key={slot.key} className="settings-card settings-model-card">
                          <div className="settings-model-card-head">
                            <h4>{slot.title}</h4>
                            {slot.provider && (
                              <span className="settings-model-provider-badge">
                                <ProviderLogo
                                  providerId={slot.provider}
                                  name={providerDisplayName}
                                  size={13}
                                />
                                <span>{providerDisplayName}</span>
                              </span>
                            )}
                          </div>
                          <p className="meta" style={{ margin: '0.15rem 0 0' }}>
                            {slot.description}
                          </p>

                          <div className="settings-model-grid">
                            <label className="settings-field">
                              <span>Provider</span>
                              <select
                                aria-label={`${slot.title} provider`}
                                value={slot.provider ?? ''}
                                onChange={(event) => {
                                  const nextProvider = event.target.value || null
                                  if (!nextProvider) {
                                    slot.onProviderChange(null, null)
                                    return
                                  }
                                  const firstModel = modelsByProvider.get(nextProvider)?.[0]?.id ?? null
                                  slot.onProviderChange(nextProvider, firstModel)
                                }}
                              >
                                <option value="">{slot.emptyLabel}</option>
                                {slot.provider && !providerConnected && (
                                  <option value={slot.provider}>
                                    {providerDisplayName} (not connected)
                                  </option>
                                )}
                                {configuredModelProviders.map((provider) => (
                                  <option key={provider.id} value={provider.id}>
                                    {provider.name}
                                  </option>
                                ))}
                              </select>
                            </label>

                            <label className="settings-field">
                              <span>Model</span>
                              <select
                                aria-label={`${slot.title} model`}
                                value={slot.provider ? slot.model ?? '' : ''}
                                disabled={!slot.provider || (providerModels.length === 0 && !slot.model)}
                                onChange={(event) => slot.onModelChange(event.target.value || null)}
                              >
                                {!slot.provider ? (
                                  <option value="">{slot.emptyLabel}</option>
                                ) : (
                                  <>
                                    {slot.model && !hasStoredModel && (
                                      <option value={slot.model}>{slot.model}</option>
                                    )}
                                    {providerModels.map((model) => (
                                      <option key={model.id} value={model.id}>
                                        {model.name || model.id}
                                      </option>
                                    ))}
                                  </>
                                )}
                              </select>
                            </label>

                            <label className="settings-field">
                              <span>Reasoning</span>
                              <select
                                aria-label={`${slot.title} reasoning level`}
                                value={slot.thinking}
                                onChange={(event) =>
                                  slot.onThinkingChange(event.target.value as PiThinkingLevel)
                                }
                              >
                                {THINKING_LEVEL_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>
                        </div>
                      )
                    })}

                    {(() => {
                      const selectedVoiceProvider = settings.voiceProvider
                        ? voiceProviders.find((p) => p.id === settings.voiceProvider) ?? null
                        : voiceProviders.find((p) => p.available) ?? voiceProviders[0] ?? null
                      const voiceModels = selectedVoiceProvider?.models ?? []
                      const voicePersonas = selectedVoiceProvider?.voices ?? []
                      const hasStoredVoiceModel = Boolean(
                        settings.voiceModel &&
                          voiceModels.some((m) => m.id === settings.voiceModel)
                      )
                      const effectiveVoiceModel = hasStoredVoiceModel
                        ? settings.voiceModel!
                        : (selectedVoiceProvider?.defaultModel ?? settings.voiceModel ?? '')
                      const effectiveVoiceId =
                        settings.voiceId ?? selectedVoiceProvider?.defaultVoice ?? ''
                      const hasEffectiveVoiceModel = Boolean(
                        effectiveVoiceModel &&
                          voiceModels.some((m) => m.id === effectiveVoiceModel)
                      )
                      const hasStoredVoicePersona = Boolean(
                        effectiveVoiceId && voicePersonas.some((v) => v.id === effectiveVoiceId)
                      )
                      const hasUnknownVoiceProvider = Boolean(
                        settings.voiceProvider &&
                          !voiceProviders.some((p) => p.id === settings.voiceProvider)
                      )
                      const voiceUnavailable =
                        selectedVoiceProvider !== null
                          ? !selectedVoiceProvider.available
                          : voiceProviders.length > 0 && !voiceProviders.some((p) => p.available)
                      const unavailableReason =
                        selectedVoiceProvider?.unavailableReason ??
                        voiceProviders.find((p) => !p.available && p.unavailableReason)
                          ?.unavailableReason ??
                        'Add an OpenAI API key in Providers & Auth to enable Voice Mode.'

                      return (
                        <div className="settings-card settings-model-card">
                          <div className="settings-model-card-head">
                            <h4>Voice Mode</h4>
                            {selectedVoiceProvider && (
                              <span className="settings-model-provider-badge">
                                <ProviderLogo
                                  providerId={selectedVoiceProvider.id}
                                  name={selectedVoiceProvider.name}
                                  size={13}
                                />
                                <span>{selectedVoiceProvider.name}</span>
                              </span>
                            )}
                          </div>
                          <p className="meta" style={{ margin: '0.15rem 0 0' }}>
                            Live full-duplex voice-to-voice conversation.
                          </p>

                          {voiceUnavailable && (
                            <div
                              className="settings-models-empty"
                              role="status"
                              style={{
                                marginTop: '0.65rem',
                                padding: '0.55rem 0.7rem',
                                borderRadius: '8px',
                                background: 'var(--chip-bg)',
                                border: '1px solid var(--border)'
                              }}
                            >
                              <span className="meta" style={{ margin: 0, flex: '1 1 220px' }}>
                                {unavailableReason}
                              </span>
                              <ActionButton
                                icon="key"
                                className="secondary"
                                onClick={() => setTab('providers')}
                              >
                                Configure providers
                              </ActionButton>
                            </div>
                          )}

                          <div className="settings-model-grid">
                            <label className="settings-field">
                              <span>Provider</span>
                              <select
                                aria-label="Voice Mode provider"
                                value={settings.voiceProvider ?? ''}
                                onChange={(event) => {
                                  const nextProvider = event.target.value || null
                                  void onUpdateSettings({
                                    voiceProvider: nextProvider,
                                    voiceModel: null,
                                    voiceId: null
                                  })
                                }}
                              >
                                <option value="">Automatic</option>
                                {hasUnknownVoiceProvider && settings.voiceProvider && (
                                  <option value={settings.voiceProvider}>
                                    {settings.voiceProvider} (unavailable)
                                  </option>
                                )}
                                {voiceProviders.map((provider) => (
                                  <option key={provider.id} value={provider.id}>
                                    {provider.name}
                                    {provider.available ? '' : ' (API key required)'}
                                  </option>
                                ))}
                              </select>
                            </label>

                            <label className="settings-field">
                              <span>Model</span>
                              <select
                                aria-label="Voice Mode model"
                                value={effectiveVoiceModel}
                                disabled={voiceModels.length === 0 && !effectiveVoiceModel}
                                onChange={(event) =>
                                  void onUpdateSettings({ voiceModel: event.target.value || null })
                                }
                              >
                                {effectiveVoiceModel && !hasEffectiveVoiceModel && (
                                  <option value={effectiveVoiceModel}>{effectiveVoiceModel}</option>
                                )}
                                {voiceModels.map((model) => (
                                  <option key={model.id} value={model.id}>
                                    {model.name || model.id}
                                  </option>
                                ))}
                              </select>
                            </label>

                            <label className="settings-field">
                              <span>Voice</span>
                              <select
                                aria-label="Voice Mode voice"
                                value={effectiveVoiceId}
                                disabled={voicePersonas.length === 0 && !effectiveVoiceId}
                                onChange={(event) =>
                                  void onUpdateSettings({ voiceId: event.target.value || null })
                                }
                              >
                                {effectiveVoiceId && !hasStoredVoicePersona && (
                                  <option value={effectiveVoiceId}>{effectiveVoiceId}</option>
                                )}
                                {voicePersonas.map((persona) => (
                                  <option key={persona.id} value={persona.id}>
                                    {persona.name}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>
                        </div>
                      )
                    })()}

                    {(() => {
                      const openAiVoiceProvider =
                        voiceProviders.find((p) => p.id === 'openai') ?? null
                      const openAiPiProvider = providers.find((p) => p.id === 'openai') ?? null
                      const dictationAvailable = openAiVoiceProvider
                        ? openAiVoiceProvider.available
                        : Boolean(openAiPiProvider?.configured && !openAiPiProvider.usingOAuth)
                      const dictationUsingOAuth = Boolean(
                        openAiPiProvider?.usingOAuth ||
                          openAiVoiceProvider?.unavailableReason?.includes('OAuth')
                      )
                      const dictationUnavailableReason = dictationUsingOAuth
                        ? 'Add an OpenAI API key in Providers & Auth to use dictation (ChatGPT OAuth is not supported).'
                        : 'Add an OpenAI API key in Providers & Auth to enable dictation.'

                      return (
                        <div className="settings-card settings-model-card">
                          <div className="settings-model-card-head">
                            <h4>Dictation</h4>
                            <span className="settings-model-provider-badge">
                              <ProviderLogo providerId="openai" name="OpenAI" size={13} />
                              <span>OpenAI</span>
                            </span>
                          </div>
                          <p className="meta" style={{ margin: '0.15rem 0 0' }}>
                            Live speech-to-text dictation in the chat composer.
                          </p>

                          {!dictationAvailable && (
                            <div
                              className="settings-models-empty"
                              role="status"
                              style={{
                                marginTop: '0.65rem',
                                padding: '0.55rem 0.7rem',
                                borderRadius: '8px',
                                background: 'var(--chip-bg)',
                                border: '1px solid var(--border)'
                              }}
                            >
                              <span className="meta" style={{ margin: 0, flex: '1 1 220px' }}>
                                {dictationUnavailableReason}
                              </span>
                              <ActionButton
                                icon="key"
                                className="secondary"
                                onClick={() => setTab('providers')}
                              >
                                Configure providers
                              </ActionButton>
                            </div>
                          )}

                          <div className="settings-model-grid two-col">
                            <label className="settings-field">
                              <span>Provider</span>
                              <select
                                aria-label="Dictation provider"
                                value="openai"
                                onChange={() => undefined}
                              >
                                <option value="openai">
                                  OpenAI{dictationAvailable ? '' : ' (API key required)'}
                                </option>
                              </select>
                            </label>

                            <label className="settings-field">
                              <span>Model</span>
                              <select
                                aria-label="Dictation model"
                                value={settings.dictationModel}
                                onChange={(event) =>
                                  void onUpdateSettings({
                                    dictationModel: event.target.value as DictationModel
                                  })
                                }
                              >
                                {DICTATION_MODEL_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>
                        </div>
                      )
                    })()}
                  </>
                )}
              </div>
            )}

            {tab === 'prompts' && (
              <SystemPromptsTab
                vaultPath={vaultPath}
                settings={settings}
                onUpdateSettings={onUpdateSettings}
              />
            )}

            {tab === 'vault' && (
              <div>
                <h3>Vault & Appearance</h3>
                <p className="settings-modal-lead">
                  Customize piframe’s visual theme, vault assets folder, and Markdown editor defaults.
                </p>

                <div className="settings-card">
                  <h4>Theme</h4>
                  <div className="theme-picker-grid">
                    {(
                      [
                        {
                          id: 'bond' as const,
                          name: 'Bond',
                          sub: 'Near-black dark',
                          side: '#1c1c20',
                          main: '#111110',
                          bar: '#dedee3'
                        },
                        {
                          id: 'panda' as const,
                          name: 'Panda',
                          sub: 'Warm off-white',
                          side: '#eceae6',
                          main: '#faf8f5',
                          bar: '#252529'
                        },
                        {
                          id: 'system' as const,
                          name: 'System',
                          sub: 'Match macOS',
                          side: '#232327',
                          main: 'linear-gradient(135deg, #111110 50%, #faf8f5 50%)',
                          bar: '#a5a5af'
                        }
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`theme-option${theme === opt.id ? ' active' : ''}`}
                        onClick={() => void onThemeChange(opt.id)}
                      >
                        <div className="theme-swatch-box">
                          <div className="swatch-side" style={{ background: opt.side }} />
                          <div className="swatch-main" style={{ background: opt.main }}>
                            <div className="swatch-bar" style={{ background: opt.bar }} />
                            <div className="swatch-bar short" style={{ background: opt.bar }} />
                          </div>
                        </div>
                        <span className="theme-option-name">{opt.name}</span>
                        <span className="theme-option-sub">{opt.sub}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {settings && (
                  <>
                    <div className="settings-card">
                      <h4>Vault Assets Folder</h4>
                      <p className="meta" style={{ margin: '0.2rem 0 0' }}>
                        Vault-relative folder where pasted images and inline sketches (.sketch.svg) are saved.
                      </p>
                      <div className="settings-field-row">
                        <input
                          type="text"
                          aria-label="Assets folder path"
                          value={assetsDir}
                          placeholder=".assets"
                          onChange={(event) => setAssetsDir(event.target.value)}
                        />
                        <ActionButton icon="save" onClick={() => void saveVaultSettings()}>
                          Save
                        </ActionButton>
                      </div>
                    </div>

                    <div className="settings-card">
                      <h4>Editor & Sketches</h4>
                      <div className="settings-toggle-row">
                        <div>
                          <div style={{ fontSize: '0.86rem', fontWeight: 500 }}>Text layout</div>
                          <div className="meta">Centered 660px column (Thin) or full pane width (Wide)</div>
                        </div>
                        <select
                          aria-label="Text layout"
                          value={settings.textLayout}
                          onChange={(event) =>
                            void onUpdateSettings({ textLayout: event.target.value as VaultSettings['textLayout'] })
                          }
                        >
                          <option value="thin">Thin (centered)</option>
                          <option value="wide">Wide (full width)</option>
                        </select>
                      </div>

                      <div className="settings-toggle-row">
                        <div>
                          <div style={{ fontSize: '0.86rem', fontWeight: 500 }}>Line numbers</div>
                          <div className="meta">Show line numbers in the Markdown editor gutter</div>
                        </div>
                        <input
                          type="checkbox"
                          aria-label="Show line numbers"
                          checked={settings.showLineNumbers}
                          onChange={(event) =>
                            void onUpdateSettings({ showLineNumbers: event.target.checked })
                          }
                        />
                      </div>

                      <div className="settings-grid-2">
                        <label className="settings-field">
                          <span>Sketch default width (px)</span>
                          <input
                            type="number"
                            min={96}
                            max={4096}
                            value={sketchWidth}
                            onChange={(event) => setSketchWidth(Number(event.target.value))}
                          />
                        </label>
                        <label className="settings-field">
                          <span>Sketch default height (px)</span>
                          <input
                            type="number"
                            min={96}
                            max={4096}
                            value={sketchHeight}
                            onChange={(event) => setSketchHeight(Number(event.target.value))}
                          />
                        </label>
                        <div className="settings-field">
                          <span>Insert sketch shortcut</span>
                          <button
                            type="button"
                            className="secondary"
                            aria-pressed={recordingShortcut}
                            style={{ textAlign: 'left', padding: '0.42rem 0.65rem', fontSize: '0.84rem' }}
                            onClick={() => setRecordingShortcut((r) => !r)}
                            onBlur={() => setRecordingShortcut(false)}
                            onKeyDown={(event) => {
                              if (!recordingShortcut || event.key === 'Tab') return
                              event.preventDefault()
                              event.stopPropagation()
                              if (event.key === 'Escape') {
                                setRecordingShortcut(false)
                                return
                              }
                              if (['Meta', 'Control', 'Shift', 'Alt'].includes(event.key)) return
                              const key = event.code.replace(/^(Key|Digit)/, '').toLowerCase()
                              const combo = [
                                event.metaKey || event.ctrlKey ? 'Mod' : '',
                                event.altKey ? 'Alt' : '',
                                event.shiftKey ? 'Shift' : '',
                                key
                              ]
                                .filter(Boolean)
                                .join('-')
                              if (combo.startsWith('Mod-')) {
                                setSketchShortcut(combo)
                                setRecordingShortcut(false)
                              }
                            }}
                          >
                            {recordingShortcut
                              ? 'Press shortcut…'
                              : sketchShortcut
                                  .replace('Mod-', '⌘')
                                  .replace('Alt-', '⌥')
                                  .replace('Shift-', '⇧')
                                  .toUpperCase()}
                          </button>
                        </div>
                      </div>

                      <div className="settings-field-row" style={{ marginTop: '0.85rem' }}>
                        <ActionButton icon="save" onClick={() => void saveVaultSettings()}>
                          Save editor defaults
                        </ActionButton>
                        {vaultMessage && <span className="meta" role="status">{vaultMessage}</span>}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {tab === 'plugins' && (
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', marginBottom: '0.4rem' }}>
                  <h3 style={{ margin: 0 }}>Plugins & Extensions</h3>
                  <div style={{ display: 'flex', gap: '0.45rem' }}>
                    {pluginPackages.length > 0 && (
                      <ActionButton
                        icon="refresh"
                        className="secondary"
                        disabled={checkingUpdates || packageBusy}
                        onClick={() => void handleCheckUpdates()}
                      >
                        {checkingUpdates ? 'Checking…' : 'Check updates'}
                      </ActionButton>
                    )}
                    <ActionButton
                      icon="refresh"
                      className="secondary"
                      disabled={loadingPlugins || packageBusy}
                      onClick={() => void loadPlugins(true)}
                    >
                      {loadingPlugins ? 'Reloading…' : 'Reload plugins'}
                    </ActionButton>
                  </div>
                </div>
                <p className="settings-modal-lead">
                  Install regular pi extension packages (<code>npm:…</code>, <code>git:…</code>, GitHub URL, or local path) or drop modules into{' '}
                  <code>{vaultPath ? `${vaultPath}/.piframe/plugins/` : '<vault>/.piframe/plugins/'}</code>.
                  All extensions run in a macOS Seatbelt sandbox confined to your in-context files.
                </p>

                <div className="settings-card" style={{ marginBottom: '0.85rem' }}>
                  <div style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.45rem' }}>
                    Install pi package
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      void handleInstallPackage()
                    }}
                    style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}
                  >
                    <input
                      type="text"
                      value={installSpec}
                      disabled={packageBusy}
                      placeholder="npm:pi-package, https://github.com/user/repo, or /path/to/ext"
                      aria-label="Pi package source"
                      onChange={(e) => setInstallSpec(e.target.value)}
                      style={{
                        flex: 1,
                        height: '28px',
                        boxSizing: 'border-box',
                        padding: '0 0.55rem',
                        borderRadius: '5px',
                        border: '1px solid var(--border)',
                        background: 'var(--bg)',
                        color: 'var(--text)',
                        fontSize: '0.78rem',
                        lineHeight: 1.25
                      }}
                    />
                    <button
                      type="submit"
                      className="action-button"
                      disabled={packageBusy || !installSpec.trim()}
                    >
                      <span className="action-button-label">
                        {packageBusy ? 'Installing…' : 'Install'}
                      </span>
                    </button>
                  </form>
                  {packageProgress && (
                    <p className="meta" style={{ margin: '0.45rem 0 0', fontSize: '0.76rem' }}>
                      {packageProgress}
                    </p>
                  )}
                  {pluginError && (
                    <p style={{ margin: '0.45rem 0 0', fontSize: '0.78rem', color: 'var(--err)' }} role="alert">
                      {pluginError}
                    </p>
                  )}
                </div>

                {pluginPackages.length > 0 && (
                  <div style={{ marginBottom: '0.9rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.4rem' }}>
                      <strong style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                        Installed Packages ({pluginPackages.length})
                      </strong>
                      {pluginPackages.some((p) => p.updateAvailable) && (
                        <button
                          type="button"
                          className="action-button secondary"
                          disabled={packageBusy}
                          onClick={() => void handleUpdatePackages()}
                        >
                          <span className="action-button-label">Update all</span>
                        </button>
                      )}
                    </div>
                    {pluginPackages.map((pkg) => (
                      <div key={pkg.source} className="plugin-card">
                        <div className="plugin-card-head">
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                            <strong style={{ fontSize: '0.86rem' }}>{pkg.source}</strong>
                            {pkg.version && <span className="plugin-chip">v{pkg.version}</span>}
                            {pkg.updateAvailable && (
                              <span className="provider-status-pill ok">Update available</span>
                            )}
                          </div>
                          <div style={{ display: 'flex', gap: '0.35rem' }}>
                            <button
                              type="button"
                              className="action-button secondary"
                              disabled={packageBusy}
                              onClick={() => void handleUpdatePackages(pkg.source)}
                            >
                              <span className="action-button-label">Update</span>
                            </button>
                            <button
                              type="button"
                              className="action-button secondary"
                              disabled={packageBusy}
                              onClick={() => void handleRemovePackage(pkg.source)}
                            >
                              <span className="action-button-label">Remove</span>
                            </button>
                          </div>
                        </div>
                        {pkg.installedPath && <div className="plugin-card-path">{pkg.installedPath}</div>}
                      </div>
                    ))}
                  </div>
                )}

                <div style={{ marginBottom: '0.4rem' }}>
                  <strong style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                    Discovered Extensions ({plugins.length})
                  </strong>
                </div>

                {plugins.length === 0 ? (
                  <div className="settings-card">
                    <p className="meta" style={{ margin: 0 }}>
                      No custom plugins loaded yet.
                    </p>
                  </div>
                ) : (
                  plugins.map((plugin) => (
                    <div key={plugin.id} className={`plugin-card${plugin.error ? ' has-error' : ''}`}>
                      <div className="plugin-card-head">
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                          <strong style={{ fontSize: '0.88rem' }}>{plugin.name}</strong>
                          {plugin.version && <span className="plugin-chip">v{plugin.version}</span>}
                          {plugin.sandboxed !== false && (
                            <span className="plugin-chip" title="Isolated in macOS Seatbelt shadow workspace">
                              Sandboxed
                            </span>
                          )}
                          <span className={`provider-status-pill${plugin.enabled && !plugin.error ? ' ok' : ''}`}>
                            {plugin.error ? 'Error' : plugin.enabled ? plugin.source : 'Disabled'}
                          </span>
                        </div>
                        {!plugin.error && typeof window.piframe.plugins.setEnabled === 'function' && (
                          <button
                            type="button"
                            className="action-button secondary"
                            disabled={loadingPlugins || packageBusy}
                            onClick={() => void handleTogglePlugin(plugin)}
                          >
                            <span className="action-button-label">
                              {plugin.enabled ? 'Disable' : 'Enable'}
                            </span>
                          </button>
                        )}
                      </div>
                      <div className="plugin-card-path">{plugin.path}</div>
                      {plugin.error && (
                        <p style={{ margin: '0.4rem 0 0', fontSize: '0.78rem', color: 'var(--err)' }}>
                          {plugin.error}
                        </p>
                      )}
                      {plugin.warnings && plugin.warnings.length > 0 && (
                        <div style={{ marginTop: '0.35rem', fontSize: '0.76rem', color: 'var(--warn, #d97706)' }}>
                          {plugin.warnings.map((w, idx) => (
                            <div key={idx}>{w}</div>
                          ))}
                        </div>
                      )}
                      {(plugin.tools.length > 0 || plugin.commands.length > 0) && (
                        <div className="plugin-chips">
                          {plugin.tools.map((tool) => (
                            <span key={`tool:${tool}`} className="plugin-chip">
                              tool:{tool}
                            </span>
                          ))}
                          {plugin.commands.map((cmd) => (
                            <span key={`cmd:${cmd}`} className="plugin-chip">
                              /{cmd}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
