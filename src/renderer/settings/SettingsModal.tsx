import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import {
  BUILTIN_SETTINGS_TAB_IDS,
  type BuiltinSettingsTab,
  type CustomProviderApi,
  type CustomProviderConfig,
  type DiscoveredEndpointModel,
  type ExtensionCommandInfo,
  type PiAuthFlowEvent,
  type PiEnvironmentInfo,
  type PiPackageInfo,
  type PiPackageProgressEvent,
  type PiPackageScope,
  type PiProviderInfo,
  type PiframeExtensionDescriptor,
  type SettingsTabId,
  type ThemeId,
  type ThemeState,
  type VaultSettings
} from '@shared/types'
import { createPortal } from 'react-dom'
import {
  canStepReadingScale,
  clampReadingScale,
  formatReadingScale,
  parseReadingPercent,
  stepReadingScale
} from '../../core'
import ActionButton, { Icon, type ActionIcon } from '../components/ActionButton'
import PiframeLogo from '../components/PiframeLogo'
import { ProviderLogo } from '../components/ProviderLogo'
import {
  createExtensionRpcApi,
  createExtensionSettingsApi,
  ExtensionMount,
  type ExtensionModuleLoader,
  type SettingsTabExtensionContext
} from '../extensions/ExtensionHost'
import { collectSortedExtensionSettingsTabs } from '../extensions/useExtensions'

export type SettingsTab = SettingsTabId

const PIFRAME_VERSION = '0.1.0'

export interface SettingsModalProps {
  initialTab?: SettingsTab
  vaultPath: string | null
  settings: VaultSettings | null
  theme: ThemeId
  themeState?: ThemeState
  onThemeChange: (theme: ThemeId) => Promise<void>
  onUpdateSettings: (patch: Partial<VaultSettings>) => Promise<void>
  onPiStateChanged?: () => void
  onClose: () => void
  /** Test seam for injecting a module loader in JSDOM/Vitest. */
  moduleLoader?: ExtensionModuleLoader
}

const BUILTIN_TAB_SET = new Set<string>(BUILTIN_SETTINGS_TAB_IDS)

const LEADING_BUILTIN_TABS: ReadonlyArray<{
  id: BuiltinSettingsTab
  label: string
  icon: ActionIcon
}> = [
  { id: 'providers', label: 'Providers', icon: 'key' },
  { id: 'appearance', label: 'Appearance', icon: 'palette' },
  { id: 'extensions', label: 'Extensions', icon: 'puzzle' }
]

const TRAILING_BUILTIN_TABS: ReadonlyArray<{
  id: BuiltinSettingsTab
  label: string
  icon: ActionIcon
}> = [{ id: 'about', label: 'About', icon: 'info' }]

const ALL_BUILTIN_TABS = [...LEADING_BUILTIN_TABS, ...TRAILING_BUILTIN_TABS]

interface InstallFeedbackState {
  id: number
  kind: 'success' | 'error'
  message: string
  phase: 'visible' | 'leaving'
}

const INSTALL_SUCCESS_TTL_MS = 3000
const INSTALL_DRAWER_EXIT_MS = 260

interface ActiveOAuthUi {
  flowId: string
  providerId: string
  statusText: string
  authUrl?: string
  deviceCode?: { userCode: string; verificationUri: string }
  prompt?: {
    promptId: string
    message: string
    placeholder?: string
    options?: Array<{ id: string; label: string; description?: string }>
  }
}

export default function SettingsModal({
  initialTab = 'providers',
  vaultPath,
  settings,
  theme,
  themeState,
  onThemeChange,
  onUpdateSettings,
  onPiStateChanged,
  onClose,
  moduleLoader
}: SettingsModalProps): JSX.Element {
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const themeListenersRef = useRef(new Set<(nextTheme: ThemeState) => void>())
  const effectiveThemeState = useMemo<ThemeState>(
    () =>
      themeState ?? {
        theme,
        effectiveAppearance: theme === 'panda' ? 'light' : 'dark',
        reducedTransparency: false
      },
    [themeState, theme]
  )

  useEffect(() => {
    for (const listener of themeListenersRef.current) {
      try {
        listener(effectiveThemeState)
      } catch {
        // Isolate listener failures.
      }
    }
  }, [effectiveThemeState])

  // Providers & Auth state (global ~/.pi/agent/)
  const [providers, setProviders] = useState<PiProviderInfo[]>([])
  const [customProviders, setCustomProviders] = useState<CustomProviderConfig[]>([])
  const [apiKeyDrafts, setApiKeyDrafts] = useState<Record<string, string>>({})
  const [activeOAuth, setActiveOAuth] = useState<ActiveOAuthUi | null>(null)
  const [oauthPromptInput, setOauthPromptInput] = useState('')
  const [providerSearch, setProviderSearch] = useState('')

  // Custom provider editor form
  const [showCustomForm, setShowCustomForm] = useState(false)
  const [customId, setCustomId] = useState('')
  const [customBaseUrl, setCustomBaseUrl] = useState('')
  const [customApi, setCustomApi] = useState<CustomProviderApi>('openai-completions')
  const [customApiKey, setCustomApiKey] = useState('')
  const [customModelsText, setCustomModelsText] = useState('')
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredEndpointModel[]>([])

  // Extensions & Packages state
  const [packages, setPackages] = useState<PiPackageInfo[]>([])
  const [extensions, setExtensions] = useState<PiframeExtensionDescriptor[]>([])
  const [installSource, setInstallSource] = useState('')
  const [installScope, setInstallScope] = useState<PiPackageScope>(() =>
    vaultPath ? 'project' : 'user'
  )
  const [pkgProgress, setPkgProgress] = useState<string | null>(null)
  const [installFeedback, setInstallFeedback] = useState<InstallFeedbackState | null>(null)
  const installFeedbackSeqRef = useRef(0)
  const installFeedbackTimersRef = useRef<{
    hide?: ReturnType<typeof setTimeout>
    remove?: ReturnType<typeof setTimeout>
  }>({})

  const clearInstallFeedbackTimers = useCallback(() => {
    if (installFeedbackTimersRef.current.hide) {
      clearTimeout(installFeedbackTimersRef.current.hide)
      installFeedbackTimersRef.current.hide = undefined
    }
    if (installFeedbackTimersRef.current.remove) {
      clearTimeout(installFeedbackTimersRef.current.remove)
      installFeedbackTimersRef.current.remove = undefined
    }
  }, [])

  const showInstallFeedback = useCallback(
    (kind: 'success' | 'error', message: string) => {
      clearInstallFeedbackTimers()
      const id = ++installFeedbackSeqRef.current
      setInstallFeedback({ id, kind, message, phase: 'visible' })
      if (kind === 'success') {
        installFeedbackTimersRef.current.hide = setTimeout(() => {
          setInstallFeedback((prev) =>
            prev && prev.id === id ? { ...prev, phase: 'leaving' } : prev
          )
          installFeedbackTimersRef.current.remove = setTimeout(() => {
            setInstallFeedback((prev) => (prev && prev.id === id ? null : prev))
          }, INSTALL_DRAWER_EXIT_MS)
        }, INSTALL_SUCCESS_TTL_MS)
      }
    },
    [clearInstallFeedbackTimers]
  )

  useEffect(() => {
    return () => {
      clearInstallFeedbackTimers()
    }
  }, [clearInstallFeedbackTimers])

  // Pi environment info (shown on About & Providers/Extensions)
  const [envInfo, setEnvInfo] = useState<PiEnvironmentInfo | null>(null)
  const [commands, setCommands] = useState<ExtensionCommandInfo[]>([])

  // Shared modal status
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Editable text size percentage input
  const [textSizeDraft, setTextSizeDraft] = useState(() =>
    formatReadingScale(settings?.textScale ?? 1)
  )

  useEffect(() => {
    setTextSizeDraft(formatReadingScale(settings?.textScale ?? 1))
  }, [settings?.textScale])

  const handleStepTextSize = (direction: 1 | -1): void => {
    if (!settings) return
    const next = stepReadingScale(settings.textScale, direction)
    if (next === clampReadingScale(settings.textScale)) return
    setTextSizeDraft(formatReadingScale(next))
    void onUpdateSettings({ textScale: next })
  }

  const handleCommitTextSize = (): void => {
    if (!settings) return
    const parsed = parseReadingPercent(textSizeDraft)
    if (parsed === null) {
      setTextSizeDraft(formatReadingScale(settings.textScale))
      return
    }
    setTextSizeDraft(formatReadingScale(parsed))
    if (parsed !== clampReadingScale(settings.textScale)) {
      void onUpdateSettings({ textScale: parsed })
    }
  }

  const refreshAll = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const [env, provList, customList, pkgList, extList] = await Promise.all([
        window.piframe.pi.getEnvironment().catch(() => null),
        window.piframe.pi.listProviders().catch(() => [] as PiProviderInfo[]),
        window.piframe.pi.listCustomProviders().catch(() => [] as CustomProviderConfig[]),
        window.piframe.pi.listPackages().catch(() => [] as PiPackageInfo[]),
        window.piframe.extensions.list().catch(() => [] as PiframeExtensionDescriptor[])
      ])
      setEnvInfo(env)
      setProviders(provList)
      setCustomProviders(customList)
      setPackages(pkgList)
      setExtensions(extList)

      if (vaultPath) {
        const cmdList = await window.piframe.pi.listCommands().catch(() => [] as ExtensionCommandInfo[])
        setCommands(cmdList)
      } else {
        setCommands([])
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [vaultPath])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  // Subscribe to OAuth flow events
  useEffect(() => {
    const off = window.piframe.pi.onAuthFlowEvent((event: PiAuthFlowEvent) => {
      if (event.type === 'success') {
        setActiveOAuth(null)
        setOauthPromptInput('')
        setNotice(`Signed in to ${event.providerId}.`)
        void refreshAll()
        onPiStateChanged?.()
        return
      }
      if (event.type === 'error') {
        setActiveOAuth(null)
        setOauthPromptInput('')
        setError(event.message)
        return
      }
      setActiveOAuth((prev) => {
        const base: ActiveOAuthUi =
          prev && prev.flowId === event.flowId
            ? { ...prev }
            : { flowId: event.flowId, providerId: event.providerId, statusText: 'Signing in…' }
        if (event.type === 'info' || event.type === 'progress') {
          base.statusText = event.message
        } else if (event.type === 'auth_url') {
          base.authUrl = event.url
          base.statusText = event.instructions ?? 'Complete sign-in in your browser.'
        } else if (event.type === 'device_code') {
          base.deviceCode = {
            userCode: event.userCode,
            verificationUri: event.verificationUri
          }
          base.statusText = `Enter code ${event.userCode} at ${event.verificationUri}`
        } else if (event.type === 'prompt') {
          base.prompt = {
            promptId: event.promptId,
            message: event.message,
            placeholder: event.placeholder,
            options: event.options
          }
        }
        return base
      })
    })
    return off
  }, [refreshAll, onPiStateChanged])

  // Subscribe to package progress events
  useEffect(() => {
    const off = window.piframe.pi.onPackageProgress((event: PiPackageProgressEvent) => {
      setPkgProgress(event.message ? `${event.action} ${event.source}: ${event.message}` : `${event.action} ${event.source} (${event.type})`)
      if (event.type === 'complete' || event.type === 'error') {
        window.setTimeout(() => setPkgProgress(null), 4000)
      }
    })
    return off
  }, [])

  // Close on Escape
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // --- Provider Actions ---

  const handleSaveApiKey = async (providerId: string): Promise<void> => {
    const key = (apiKeyDrafts[providerId] ?? '').trim()
    if (!key) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await window.piframe.pi.setApiKey(providerId, key)
      setApiKeyDrafts((cur) => ({ ...cur, [providerId]: '' }))
      setNotice(`Saved API key for ${providerId} in ~/.pi/agent/auth.json.`)
      await refreshAll()
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const handleLogout = async (providerId: string): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await window.piframe.pi.logoutProvider(providerId)
      setNotice(`Signed out of ${providerId}.`)
      await refreshAll()
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const handleStartOAuth = async (providerId: string): Promise<void> => {
    setError(null)
    setNotice(null)
    try {
      const { flowId } = await window.piframe.pi.startOAuthLogin(providerId)
      setActiveOAuth({ flowId, providerId, statusText: 'Starting browser sign-in…' })
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const handleSubmitOAuthPrompt = async (value?: string): Promise<void> => {
    if (!activeOAuth?.prompt) return
    const payload = value ?? oauthPromptInput.trim()
    if (!payload) return
    try {
      await window.piframe.pi.submitOAuthCode(
        activeOAuth.flowId,
        activeOAuth.prompt.promptId,
        payload
      )
      setOauthPromptInput('')
      setActiveOAuth((prev) => (prev ? { ...prev, prompt: undefined, statusText: 'Verifying…' } : null))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const handleCancelOAuth = async (): Promise<void> => {
    if (!activeOAuth) return
    await window.piframe.pi.cancelOAuthFlow(activeOAuth.flowId).catch(() => undefined)
    setActiveOAuth(null)
    setOauthPromptInput('')
  }

  const handleDiscoverEndpoint = async (): Promise<void> => {
    if (!customBaseUrl.trim()) return
    setBusy(true)
    setError(null)
    try {
      const found = await window.piframe.pi.discoverEndpointModels(
        customBaseUrl.trim(),
        customApi,
        customApiKey.trim() || undefined
      )
      setDiscoveredModels(found)
      if (found.length > 0 && !customModelsText.trim()) {
        setCustomModelsText(found.map((m) => m.id).join('\n'))
      }
      setNotice(`Discovered ${found.length} model(s) from endpoint.`)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const handleSaveCustomProvider = async (): Promise<void> => {
    const modelLines = customModelsText
      .split(/\r?\n|,/u)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!customId.trim() || !customBaseUrl.trim() || modelLines.length === 0) {
      setError('Provider ID, Base URL, and at least one Model ID are required.')
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await window.piframe.pi.saveCustomProvider({
        id: customId.trim(),
        baseUrl: customBaseUrl.trim(),
        api: customApi,
        ...(customApiKey.trim() ? { apiKey: customApiKey.trim() } : {}),
        models: modelLines.map((id) => ({ id }))
      })
      setShowCustomForm(false)
      setCustomId('')
      setCustomBaseUrl('')
      setCustomApiKey('')
      setCustomModelsText('')
      setDiscoveredModels([])
      setNotice('Saved custom provider to ~/.pi/agent/models.json.')
      await refreshAll()
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteCustomProvider = async (providerId: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await window.piframe.pi.deleteCustomProvider(providerId)
      setNotice(`Removed custom provider '${providerId}'.`)
      await refreshAll()
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  // --- Package & Extension Actions ---

  const handleInstallPackage = async (): Promise<void> => {
    const src = installSource.trim()
    if (!src) return
    setBusy(true)
    setError(null)
    setNotice(null)
    clearInstallFeedbackTimers()
    setInstallFeedback(null)
    try {
      await window.piframe.pi.installPackage(src, installScope)
      setInstallSource('')
      showInstallFeedback(
        'success',
        `Installed ${src} (${installScope === 'project' ? 'this vault' : 'global ~/.pi/agent'}).`
      )
      await refreshAll()
      onPiStateChanged?.()
    } catch (err) {
      showInstallFeedback('error', (err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const handleRemovePackage = async (source: string, scope: PiPackageScope): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await window.piframe.pi.removePackage(source, scope)
      setNotice(`Removed ${source}.`)
      await refreshAll()
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const handleUpdatePackages = async (source?: string): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await window.piframe.pi.updatePackages(source)
      setNotice(source ? `Updated ${source}.` : 'Updated installed Pi packages.')
      await refreshAll()
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const handleReloadResources = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await window.piframe.pi.reloadResources()
      setNotice('Reloaded Pi extensions, skills, and prompts.')
      await refreshAll()
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const handleTrustChange = async (decision: 'approved' | 'denied' | null): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await window.piframe.pi.setVaultTrust(decision)
      await refreshAll()
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const filteredProviders = providers.filter((p) => {
    const q = providerSearch.trim().toLowerCase()
    if (!q) return true
    return p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q)
  })

  const configuredProviders = filteredProviders.filter((p) => p.configured)
  const unconfiguredProviders = filteredProviders.filter((p) => !p.configured)

  const extensionSettingsTabs = useMemo(
    () => collectSortedExtensionSettingsTabs(extensions),
    [extensions]
  )

  const activeExtensionTab = useMemo(() => {
    if (BUILTIN_TAB_SET.has(tab)) return null
    return extensionSettingsTabs.find((item) => item.tabKey === tab) ?? null
  }, [tab, extensionSettingsTabs])

  useEffect(() => {
    if (!loading && !BUILTIN_TAB_SET.has(tab) && !activeExtensionTab) {
      setTab('extensions')
    }
  }, [loading, tab, activeExtensionTab])

  const selectSettingsTab = useCallback(
    (nextTab: SettingsTab) => {
      setTab(nextTab)
      setError(null)
      setNotice(null)
      clearInstallFeedbackTimers()
      setInstallFeedback(null)
    },
    [clearInstallFeedbackTimers]
  )

  const activeExtensionTabContext = useMemo<SettingsTabExtensionContext | null>(() => {
    if (!activeExtensionTab) return null
    return {
      kind: 'settingsTab',
      extensionId: activeExtensionTab.extensionId,
      tabId: activeExtensionTab.id,
      tabKey: activeExtensionTab.tabKey,
      vaultPath,
      projectTrusted: envInfo?.trust.state === 'approved',
      theme: effectiveThemeState,
      rpc: createExtensionRpcApi(activeExtensionTab.extensionId),
      settings: createExtensionSettingsApi(activeExtensionTab.extensionId),
      onThemeChange: (handler) => {
        themeListenersRef.current.add(handler)
        return () => {
          themeListenersRef.current.delete(handler)
        }
      },
      onOpenSettings: (nextTab = 'extensions') => {
        selectSettingsTab(nextTab)
      },
      onClose
    }
  }, [
    activeExtensionTab,
    vaultPath,
    envInfo?.trust.state,
    effectiveThemeState,
    selectSettingsTab,
    onClose
  ])

  const activeBuiltinTab = ALL_BUILTIN_TABS.find((t) => t.id === tab) ?? null

  const modal = (
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="settings-modal" role="dialog" aria-modal="true" aria-label="Settings">
        <div className="settings-modal-head">
          <h2>Settings</h2>
          <button
            type="button"
            className="ghost sidechat-close"
            aria-label="Close settings"
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </div>

        <div className="settings-modal-body">
          <nav className="settings-modal-nav" role="tablist" aria-label="Settings sections">
            {LEADING_BUILTIN_TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                className="settings-modal-tab"
                onClick={() => selectSettingsTab(item.id)}
              >
                <Icon name={item.icon} />
                <span>{item.label}</span>
              </button>
            ))}

            {extensionSettingsTabs.map((extTab) => (
              <button
                key={extTab.tabKey}
                type="button"
                role="tab"
                aria-selected={tab === extTab.tabKey}
                className="settings-modal-tab settings-modal-ext-tab"
                data-extension-id={extTab.extensionId}
                data-extension-tab-id={extTab.id}
                onClick={() => selectSettingsTab(extTab.tabKey)}
              >
                {extTab.iconUrl ? (
                  <img
                    src={extTab.iconUrl}
                    alt=""
                    aria-hidden="true"
                    className="settings-modal-tab-icon"
                  />
                ) : (
                  <Icon name="settings" />
                )}
                <span className="settings-modal-tab-label">{extTab.label}</span>
              </button>
            ))}

            {TRAILING_BUILTIN_TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                className="settings-modal-tab"
                onClick={() => selectSettingsTab(item.id)}
              >
                <Icon name={item.icon} />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>

          <div className="settings-modal-content">
            {activeBuiltinTab && <h3>{activeBuiltinTab.label}</h3>}
            {activeBuiltinTab && error && (
              <div className="sidechat-error" role="alert" style={{ marginBottom: '0.85rem' }}>
                {error}
              </div>
            )}
            {activeBuiltinTab && notice && (
              <div
                className="sidechat-dictation-notice"
                role="status"
                style={{ marginBottom: '0.85rem', textAlign: 'left' }}
              >
                {notice}
              </div>
            )}

            {/* ==================== PROVIDERS TAB ==================== */}
            {tab === 'providers' && (
              <div className="settings-section-stack">
                <p className="meta" style={{ marginTop: 0 }}>
                  Providers and logins are stored globally in{' '}
                  <code>{envInfo?.agentDir || '~/.pi/agent'}</code> and shared automatically with
                  the <code>pi</code> CLI.
                </p>

                {activeOAuth && (
                  <div className="settings-card settings-oauth-card">
                    <div className="settings-row-between">
                      <strong>Signing in to {activeOAuth.providerId}</strong>
                      <ActionButton
                        icon="close"
                        className="ghost"
                        onClick={() => void handleCancelOAuth()}
                      >
                        Cancel
                      </ActionButton>
                    </div>
                    <p className="meta">{activeOAuth.statusText}</p>
                    {activeOAuth.authUrl && (
                      <ActionButton
                        icon="externalLink"
                        className="secondary"
                        onClick={() => void window.piframe.app.openExternal(activeOAuth.authUrl!)}
                      >
                        Open Sign-in Page
                      </ActionButton>
                    )}
                    {activeOAuth.deviceCode && (
                      <div className="settings-device-code">
                        <code>{activeOAuth.deviceCode.userCode}</code>
                      </div>
                    )}
                    {activeOAuth.prompt && (
                      <div className="settings-oauth-prompt">
                        <label>{activeOAuth.prompt.message}</label>
                        {activeOAuth.prompt.options ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                            {activeOAuth.prompt.options.map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                className="secondary"
                                onClick={() => void handleSubmitOAuthPrompt(opt.id)}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        ) : (
                          <form
                            style={{ display: 'flex', gap: '0.45rem' }}
                            onSubmit={(e) => {
                              e.preventDefault()
                              void handleSubmitOAuthPrompt()
                            }}
                          >
                            <input
                              type="text"
                              value={oauthPromptInput}
                              placeholder={activeOAuth.prompt.placeholder ?? 'Paste code…'}
                              onChange={(e) => setOauthPromptInput(e.target.value)}
                            />
                            <ActionButton type="submit" icon="check">
                              Submit
                            </ActionButton>
                          </form>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <input
                  type="search"
                  className="settings-search"
                  placeholder="Filter providers…"
                  value={providerSearch}
                  onChange={(e) => setProviderSearch(e.target.value)}
                />

                {loading && providers.length === 0 ? (
                  <p className="meta">Loading providers…</p>
                ) : (
                  <>
                    {[...configuredProviders, ...unconfiguredProviders]
                      .flatMap(
                        (
                          provider
                        ): Array<{
                          provider: PiProviderInfo
                          mode: 'oauth' | 'apikey' | 'none'
                          split: boolean
                        }> => {
                          const hasOAuth = provider.supportsOAuth
                          const hasApiKey = provider.supportsApiKey && !provider.isCustom
                          if (hasOAuth && hasApiKey) {
                            return [
                              { provider, mode: 'oauth', split: true },
                              { provider, mode: 'apikey', split: true }
                            ]
                          }
                          if (hasOAuth) return [{ provider, mode: 'oauth', split: false }]
                          if (hasApiKey) return [{ provider, mode: 'apikey', split: false }]
                          return [{ provider, mode: 'none', split: false }]
                        }
                      )
                      .sort((a, b) => {
                        const aActive =
                          a.provider.configured &&
                          (!a.split ||
                            (a.mode === 'oauth' ? a.provider.usingOAuth : !a.provider.usingOAuth))
                        const bActive =
                          b.provider.configured &&
                          (!b.split ||
                            (b.mode === 'oauth' ? b.provider.usingOAuth : !b.provider.usingOAuth))
                        return Number(bActive) - Number(aActive)
                      })
                      .map(({ provider, mode, split }) => {
                        const cardConfigured =
                          provider.configured &&
                          (!split || (mode === 'oauth' ? provider.usingOAuth : !provider.usingOAuth))
                        return (
                          <div key={`${provider.id}:${mode}`} className="settings-card">
                            <div className="settings-row-between">
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                <ProviderLogo
                                  providerId={provider.id}
                                  name={provider.name}
                                  size={18}
                                />
                                <div>
                                  <strong>{provider.name}</strong>
                                  <span className="meta" style={{ marginLeft: '0.45rem' }}>
                                    {provider.id}
                                    {split
                                      ? mode === 'oauth'
                                        ? ' · OAuth'
                                        : ' · API Key'
                                      : ''}
                                  </span>
                                </div>
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                                {cardConfigured ? (
                                  <>
                                    <span className="plugin-chip">
                                      {provider.usingOAuth
                                        ? 'OAuth'
                                        : provider.authSource === 'environment'
                                          ? 'Env'
                                          : 'Connected'}
                                    </span>
                                    {provider.authSource === 'stored' && (
                                      <ActionButton
                                        icon="signOut"
                                        className="ghost"
                                        disabled={busy}
                                        onClick={() => void handleLogout(provider.id)}
                                      >
                                        Sign out
                                      </ActionButton>
                                    )}
                                  </>
                                ) : (
                                  <span className="meta">Not configured</span>
                                )}
                              </div>
                            </div>

                            {mode !== 'none' && (
                              <div className="settings-provider-controls">
                                {mode === 'oauth' && (
                                  <ActionButton
                                    icon="signIn"
                                    className="secondary"
                                    disabled={busy || Boolean(activeOAuth)}
                                    onClick={() => void handleStartOAuth(provider.id)}
                                  >
                                    {provider.usingOAuth
                                      ? 'Reconnect OAuth'
                                      : 'Sign in with OAuth'}
                                  </ActionButton>
                                )}
                                {mode === 'apikey' && (
                                  <form
                                    className="settings-inline-form"
                                    onSubmit={(e) => {
                                      e.preventDefault()
                                      void handleSaveApiKey(provider.id)
                                    }}
                                  >
                                    <input
                                      type="password"
                                      placeholder={`Enter ${provider.name} API key…`}
                                      value={apiKeyDrafts[provider.id] ?? ''}
                                      disabled={busy}
                                      onChange={(e) =>
                                        setApiKeyDrafts((cur) => ({
                                          ...cur,
                                          [provider.id]: e.target.value
                                        }))
                                      }
                                    />
                                    <ActionButton
                                      type="submit"
                                      icon="save"
                                      className="secondary"
                                      disabled={busy || !(apiKeyDrafts[provider.id] ?? '').trim()}
                                    >
                                      Save
                                    </ActionButton>
                                  </form>
                                )}
                              </div>
                            )}
                          </div>
                        )
                      })}
                  </>
                )}

                <div className="settings-divider" />
                <div className="settings-row-between">
                  <div>
                    <strong>Custom Endpoints</strong>
                    <p className="meta" style={{ margin: '0.15rem 0 0' }}>
                      OpenAI or Anthropic-compatible servers saved to <code>models.json</code>.
                    </p>
                  </div>
                  <ActionButton
                    icon={showCustomForm ? 'close' : 'plus'}
                    className="secondary"
                    onClick={() => setShowCustomForm((v) => !v)}
                  >
                    {showCustomForm ? 'Close' : 'Add endpoint'}
                  </ActionButton>
                </div>

                {showCustomForm && (
                  <div className="settings-card settings-custom-form">
                    <label>
                      <span>Provider ID</span>
                      <input
                        type="text"
                        placeholder="e.g. ollama"
                        value={customId}
                        onChange={(e) => setCustomId(e.target.value)}
                      />
                    </label>
                    <label>
                      <span>Base URL</span>
                      <input
                        type="text"
                        placeholder="http://127.0.0.1:11434/v1"
                        value={customBaseUrl}
                        onChange={(e) => setCustomBaseUrl(e.target.value)}
                      />
                    </label>
                    <label>
                      <span>API Protocol</span>
                      <select
                        value={customApi}
                        onChange={(e) => setCustomApi(e.target.value as CustomProviderApi)}
                      >
                        <option value="openai-completions">OpenAI Chat Completions</option>
                        <option value="openai-responses">OpenAI Responses</option>
                        <option value="anthropic-messages">Anthropic Messages</option>
                      </select>
                    </label>
                    <label>
                      <span>API Key (optional)</span>
                      <input
                        type="password"
                        placeholder="Optional bearer or x-api-key"
                        value={customApiKey}
                        onChange={(e) => setCustomApiKey(e.target.value)}
                      />
                    </label>
                    <div className="settings-custom-form-discover">
                      <ActionButton
                        icon="search"
                        className="secondary"
                        disabled={busy || !customBaseUrl.trim()}
                        onClick={() => void handleDiscoverEndpoint()}
                      >
                        Discover models
                      </ActionButton>
                      {discoveredModels.length > 0 && (
                        <span className="meta">Found {discoveredModels.length}</span>
                      )}
                    </div>
                    <label>
                      <span>Model IDs (one per line)</span>
                      <textarea
                        rows={3}
                        placeholder="qwen2.5-coder:32b"
                        value={customModelsText}
                        onChange={(e) => setCustomModelsText(e.target.value)}
                      />
                    </label>
                    <div className="settings-custom-form-actions">
                      <ActionButton
                        icon="save"
                        disabled={busy}
                        onClick={() => void handleSaveCustomProvider()}
                      >
                        Save
                      </ActionButton>
                    </div>
                  </div>
                )}

                {customProviders.map((cp) => (
                  <div key={cp.id} className="settings-card">
                    <div className="settings-row-between">
                      <div>
                        <strong>{cp.id}</strong>
                        <p className="meta" style={{ margin: '0.15rem 0 0' }}>
                          {cp.baseUrl} · {cp.api} · {cp.models.length} model(s)
                        </p>
                      </div>
                      <ActionButton
                        icon="trash"
                        className="ghost"
                        disabled={busy}
                        onClick={() => void handleDeleteCustomProvider(cp.id)}
                      >
                        Remove
                      </ActionButton>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* ==================== EXTENSIONS TAB ==================== */}
            {tab === 'extensions' && (
              <div className="settings-section-stack">
                <p className="meta" style={{ marginTop: 0 }}>
                  Install standard Pi extensions globally (<code>~/.pi/agent/</code>) or for this
                  vault (<code>.pi/</code>). Extensions declaring a <code>&quot;piframe&quot;</code>{' '}
                  manifest unlock file viewers, ribbon workspaces, and custom chat blocks while
                  staying compatible with vanilla <code>pi</code> TUI.
                </p>

                {vaultPath && envInfo && (
                  <div
                    className={`settings-trust-banner ${
                      envInfo.trust.state === 'approved' ? 'trusted' : 'untrusted'
                    }`}
                    role="status"
                  >
                    <div className="settings-trust-banner-label">
                      <Icon name={envInfo.trust.state === 'approved' ? 'check' : 'warning'} />
                      <span>
                        {envInfo.trust.state === 'approved'
                          ? 'Vault is trusted'
                          : 'Vault is not trusted'}
                      </span>
                    </div>
                    {envInfo.trust.state === 'approved' ? (
                      <button
                        type="button"
                        className="settings-trust-banner-btn"
                        disabled={busy}
                        onClick={() => void handleTrustChange('denied')}
                      >
                        Revoke trust
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="settings-trust-banner-btn"
                        disabled={busy}
                        onClick={() => void handleTrustChange('approved')}
                      >
                        Trust
                      </button>
                    )}
                  </div>
                )}

                <div className="settings-install-block">
                  <div className="settings-card settings-install-card">
                    <strong>Install Pi Package / Extension</strong>
                    <form
                      className="settings-inline-form"
                      style={{ marginTop: '0.5rem' }}
                      onSubmit={(e) => {
                        e.preventDefault()
                        void handleInstallPackage()
                      }}
                    >
                      <input
                        type="text"
                        placeholder="npm:pkg, git:github.com/user/repo, or /local/path"
                        value={installSource}
                        disabled={busy}
                        onChange={(e) => setInstallSource(e.target.value)}
                      />
                      <select
                        aria-label="Install scope"
                        value={installScope}
                        disabled={busy}
                        onChange={(e) => setInstallScope(e.target.value as PiPackageScope)}
                      >
                        {vaultPath && <option value="project">This Vault (.pi/)</option>}
                        <option value="user">Global (~/.pi/agent)</option>
                      </select>
                      <ActionButton
                        type="submit"
                        icon="download"
                        disabled={busy || !installSource.trim()}
                      >
                        Install
                      </ActionButton>
                    </form>
                    {pkgProgress && (
                      <p className="meta" style={{ margin: '0.45rem 0 0' }}>
                        {pkgProgress}
                      </p>
                    )}
                  </div>

                  {installFeedback && (
                    <div
                      key={installFeedback.id}
                      className={`settings-install-drawer ${installFeedback.phase}`}
                    >
                      <div className="settings-install-drawer-inner">
                        <div
                          className={`settings-install-feedback ${installFeedback.kind}`}
                          role={installFeedback.kind === 'error' ? 'alert' : 'status'}
                        >
                          <Icon name={installFeedback.kind === 'error' ? 'warning' : 'check'} />
                          <span>{installFeedback.message}</span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="settings-row-between">
                  <strong>Installed Packages ({packages.length})</strong>
                  <div style={{ display: 'flex', gap: '0.4rem' }}>
                    <ActionButton
                      icon="refresh"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void handleUpdatePackages()}
                    >
                      Update all
                    </ActionButton>
                    <ActionButton
                      icon="restart"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void handleReloadResources()}
                    >
                      Reload
                    </ActionButton>
                  </div>
                </div>

                {packages.length === 0 ? (
                  <p className="meta">No Pi packages configured yet.</p>
                ) : (
                  packages.map((pkg) => (
                    <div key={`${pkg.scope}:${pkg.source}`} className="settings-card">
                      <div className="settings-row-between">
                        <div>
                          <strong>{pkg.source}</strong>
                          <span className="plugin-chip" style={{ marginLeft: '0.45rem' }}>
                            {pkg.scope === 'project' ? 'Vault' : 'Global'}
                          </span>
                          {pkg.version && (
                            <span className="meta" style={{ marginLeft: '0.45rem' }}>
                              v{pkg.version}
                            </span>
                          )}
                        </div>
                        <ActionButton
                          icon="trash"
                          className="ghost"
                          disabled={busy}
                          onClick={() => void handleRemovePackage(pkg.source, pkg.scope)}
                        >
                          Remove
                        </ActionButton>
                      </div>
                    </div>
                  ))
                )}

                <div className="settings-divider" />
                <strong>Discovered Extensions ({extensions.length})</strong>

                {extensions.length === 0 ? (
                  <p className="meta">
                    No extensions found in <code>~/.pi/agent/extensions/</code>
                    {vaultPath ? (
                      <>
                        {' '}
                        or trusted <code>.pi/extensions/</code>
                      </>
                    ) : null}
                    .
                  </p>
                ) : (
                  extensions.map((ext) => (
                    <div key={ext.id} className="settings-card">
                      <div className="settings-row-between">
                        <div>
                          <strong>{ext.name}</strong>
                          {ext.version && (
                            <span className="meta" style={{ marginLeft: '0.4rem' }}>
                              v{ext.version}
                            </span>
                          )}
                        </div>
                        <span className="plugin-chip">
                          {ext.scope === 'project' ? 'Vault' : 'Global'}
                        </span>
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: '0.35rem',
                          marginTop: '0.4rem'
                        }}
                      >
                        {ext.hasPiExtension && <span className="plugin-chip">Pi Extension</span>}
                        {ext.fileHandlers.map((fh) => {
                          const allTargets = [
                            ...fh.extensions,
                            ...(fh.filenames ?? []),
                            ...(fh.extensionless ? ['no extension'] : [])
                          ]
                          const preview =
                            allTargets.length <= 6
                              ? allTargets.join(', ')
                              : `${allTargets.slice(0, 6).join(', ')} +${allTargets.length - 6} more`
                          return (
                            <span
                              key={fh.id}
                              className="plugin-chip"
                              title={`${fh.label}: ${allTargets.join(', ')}`}
                            >
                              Files: {preview}
                            </span>
                          )
                        })}
                        {ext.workspaces.map((ws) => (
                          <span key={ws.id} className="plugin-chip">
                            Workspace: {ws.label}
                          </span>
                        ))}
                        {ext.chatBlocks.map((cb) => (
                          <span key={cb.id} className="plugin-chip">
                            Chat Block: {cb.id}
                          </span>
                        ))}
                        {(ext.settingsTabs ?? []).map((st) => (
                          <button
                            key={st.tabKey}
                            type="button"
                            className="plugin-chip plugin-chip-link"
                            onClick={() => selectSettingsTab(st.tabKey)}
                          >
                            Settings: {st.label}
                          </button>
                        ))}
                      </div>
                      {ext.error && (
                        <p style={{ margin: '0.35rem 0 0', fontSize: '0.78rem', color: 'var(--err)' }}>
                          {ext.error}
                        </p>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}

            {/* ==================== APPEARANCE TAB ==================== */}
            {tab === 'appearance' && (
              <div className="settings-section-stack">
                <div className="settings-card">
                  <strong>Theme</strong>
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
                  <div className="settings-card">
                    <div className="settings-row-between">
                      <strong>Text Size</strong>
                      <div className="settings-text-size-control">
                        <button
                          type="button"
                          className="secondary settings-text-size-btn"
                          aria-label="Decrease text size"
                          title="Decrease text size"
                          disabled={!canStepReadingScale(settings.textScale, -1)}
                          onClick={() => handleStepTextSize(-1)}
                        >
                          −
                        </button>
                        <input
                          type="text"
                          inputMode="numeric"
                          aria-label="Text size percentage"
                          className="settings-text-size-input"
                          value={textSizeDraft}
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => setTextSizeDraft(e.target.value)}
                          onBlur={() => handleCommitTextSize()}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              handleCommitTextSize()
                              e.currentTarget.blur()
                            } else if (e.key === 'Escape') {
                              e.preventDefault()
                              setTextSizeDraft(formatReadingScale(settings.textScale))
                              e.currentTarget.blur()
                            } else if (e.key === 'ArrowUp') {
                              e.preventDefault()
                              handleStepTextSize(1)
                            } else if (e.key === 'ArrowDown') {
                              e.preventDefault()
                              handleStepTextSize(-1)
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="secondary settings-text-size-btn"
                          aria-label="Increase text size"
                          title="Increase text size"
                          disabled={!canStepReadingScale(settings.textScale, 1)}
                          onClick={() => handleStepTextSize(1)}
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {settings && (
                  <div className="settings-card">
                    <div className="settings-row-between" style={{ flexWrap: 'nowrap' }}>
                      <div style={{ flex: '1 1 0', minWidth: 0 }}>
                        <strong>Show hidden files</strong>
                        <p className="meta" style={{ margin: '0.15rem 0 0' }}>
                          Display files and folders starting with a dot (e.g. <code>.pi</code>,{' '}
                          <code>.gitignore</code>) in the file tree.
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={settings.showHiddenFiles}
                        aria-label="Show hidden files"
                        className={`settings-switch${settings.showHiddenFiles ? ' checked' : ''}`}
                        onClick={() =>
                          void onUpdateSettings({ showHiddenFiles: !settings.showHiddenFiles })
                        }
                      >
                        <span className="settings-switch-thumb" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ==================== ABOUT TAB ==================== */}
            {tab === 'about' && (
              <div className="settings-section-stack">
                <div className="settings-card">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                    <PiframeLogo size={24} decorative />
                    <div>
                      <strong>piframe</strong>
                      <span className="meta" style={{ marginLeft: '0.45rem' }}>
                        v{PIFRAME_VERSION}
                      </span>
                    </div>
                  </div>
                  <p className="meta" style={{ margin: '0.45rem 0 0' }}>
                    Minimal local-first Electron workspace and extension platform powered by pi.
                    {vaultPath ? (
                      <>
                        <br />
                        Active vault: <code>{vaultPath}</code>
                      </>
                    ) : null}
                  </p>
                </div>

                <div className="settings-card">
                  <strong>Pi SDK Environment</strong>
                  <p className="meta" style={{ margin: '0.35rem 0 0' }}>
                    SDK version: <code>{envInfo?.sdkVersion || 'embedded'}</code>
                    <br />
                    Global agent dir: <code>{envInfo?.agentDir || '~/.pi/agent'}</code>
                    <br />
                    Loaded: {envInfo?.loadedExtensionCount ?? 0} extension(s),{' '}
                    {envInfo?.loadedSkillCount ?? 0} skill(s), {envInfo?.loadedPromptCount ?? 0}{' '}
                    prompt(s), {commands.length} slash command(s)
                  </p>
                </div>

                {envInfo && envInfo.diagnostics.length > 0 && (
                  <div className="settings-card">
                    <strong>Resource Diagnostics</strong>
                    <ul style={{ margin: '0.4rem 0 0', paddingLeft: '1.1rem', fontSize: '0.82rem' }}>
                      {envInfo.diagnostics.map((d, i) => (
                        <li
                          key={i}
                          style={{ color: d.level === 'error' ? 'var(--err)' : undefined }}
                        >
                          {d.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {/* ==================== EXTENSION SETTINGS TAB ==================== */}
            {activeExtensionTab && activeExtensionTabContext && (
              <ExtensionMount
                key={activeExtensionTab.tabKey}
                entryUrl={activeExtensionTab.entryUrl}
                label={activeExtensionTab.label}
                context={activeExtensionTabContext}
                mountKey={`${activeExtensionTab.tabKey}:${vaultPath ?? ''}:${envInfo?.trust.state ?? ''}`}
                className="settings-extension-mount"
                moduleLoader={moduleLoader}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  )

  return createPortal(modal, document.body)
}
