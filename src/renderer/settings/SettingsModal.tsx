import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import {
  BUILTIN_SETTINGS_TAB_IDS,
  DEFAULT_THREAD_TITLE_GENERATION_SETTINGS,
  type AppRuntimeInfo,
  type BuiltinSettingsTab,
  type ChatAttachmentStorageStats,
  type CustomProviderApi,
  type CustomProviderConfig,
  type DictationProviderInfo,
  type DiscoveredEndpointModel,
  type ExtensionCommandInfo,
  type PiAuthFlowEvent,
  type PiBuiltinExtensionId,
  type PiBuiltinExtensionStatus,
  type PiEnvironmentInfo,
  type PiExtensionOverrideState,
  type PiModelInfo,
  type PiPackageInfo,
  type PiPackageScope,
  type PiProviderInfo,
  type PiSkillDescriptor,
  type PiThinkingLevel,
  type PiframeExtensionDescriptor,
  type PiframeSettingKey,
  type PiframeSettingsScope,
  type ResolvedPiframeSettings,
  type SettingsTabId,
  type ThemeId,
  type ThemeState,
  type ThreadTitleGenerationSettings,
  type ProjectSettings,
  type VoiceProviderInfo
} from '@shared/types'
import { createPortal } from 'react-dom'
import {
  canStepReadingScale,
  clampReadingScale,
  formatReadingScale,
  parseReadingPercent,
  stepReadingScale
} from '../../core'
import { Button, IconButton, SettingsHeader, SettingsScopeSwitch, Switch } from '@piframe/ui/react'
import ActionButton, { Icon, type ActionIcon } from '../components/ActionButton'
import ConfirmDialog from '../components/ConfirmDialog'
import PiframeLogo from '../components/PiframeLogo'
import { ProviderLogo } from '../components/ProviderLogo'
import { formatDownloadSize, useAppUpdate } from '../components/useAppUpdate'
import {
  createExtensionRpcApi,
  createExtensionSettingsApi,
  ExtensionMount,
  type ExtensionModuleLoader,
  type SettingsTabExtensionContext
} from '../extensions/ExtensionHost'
import { collectSortedExtensionSettingsTabs } from '../extensions/useExtensions'
import CodemodeSettingsTab from './CodemodeSettingsTab'
import DictionarySettingsTab from './DictionarySettingsTab'
import McpSettingsTab from './McpSettingsTab'

export type SettingsTab = SettingsTabId

const PIFRAME_VERSION = '0.1.1'
const PIFRAME_REPOSITORY_URL = 'https://github.com/s3298321/piframe'

function formatOperatingSystem(platform: string): string {
  switch (platform) {
    case 'darwin':
      return 'macOS'
    case 'win32':
      return 'Windows'
    case 'linux':
      return 'Linux'
    default:
      return platform
  }
}

function formatResourceCount(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`
}
const MASKED_API_KEY_VALUE = '•'.repeat(24)

export interface SettingsModalProps {
  initialTab?: SettingsTab
  projectPath: string | null
  settings: ProjectSettings | null
  theme: ThemeId
  themeState?: ThemeState
  onThemeChange: (theme: ThemeId, scope?: PiframeSettingsScope) => Promise<void>
  onUpdateSettings: (patch: Partial<ProjectSettings>, scope?: PiframeSettingsScope) => Promise<void>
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
  { id: 'chat', label: 'Chat', icon: 'sparkles' },
  { id: 'appearance', label: 'Appearance', icon: 'palette' },
  { id: 'dictionary', label: 'Dictionary', icon: 'book' },
  { id: 'extensions', label: 'Extensions', icon: 'puzzle' },
  { id: 'mcp', label: 'MCP', icon: 'server' },
  { id: 'codemode', label: 'Codemode', icon: 'terminal' }
]

const THINKING_LEVEL_LABELS: Record<PiThinkingLevel, string> = {
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max'
}

const DEFAULT_REASONING_LEVELS: PiThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high']
const FAST_MODEL_HINT_RE = /\b(haiku|mini|flash|nano|small|lite)\b/i

function getModelThinkingLevels(model: PiModelInfo | undefined): PiThinkingLevel[] {
  if (!model) return ['off']
  if (model.supportedThinkingLevels && model.supportedThinkingLevels.length > 0) {
    return model.supportedThinkingLevels
  }
  return model.reasoning ? DEFAULT_REASONING_LEVELS : ['off']
}

function pickDefaultTitleModel(modelsForProvider: readonly PiModelInfo[]): PiModelInfo | undefined {
  if (modelsForProvider.length === 0) return undefined
  return (
    modelsForProvider.find(
      (m) => FAST_MODEL_HINT_RE.test(m.id) || FAST_MODEL_HINT_RE.test(m.name)
    ) ?? modelsForProvider[0]
  )
}

function pickDefaultThinkingLevel(
  model: PiModelInfo | undefined,
  preferred?: PiThinkingLevel
): PiThinkingLevel {
  const levels = getModelThinkingLevels(model)
  if (preferred && levels.includes(preferred)) return preferred
  if (levels.includes('off')) return 'off'
  return levels[0] ?? 'off'
}

const TRAILING_BUILTIN_TABS: ReadonlyArray<{
  id: BuiltinSettingsTab
  label: string
  icon: ActionIcon
}> = [
  { id: 'updates', label: 'Updates', icon: 'download' },
  { id: 'about', label: 'About', icon: 'info' }
]

const ALL_BUILTIN_TABS = [...LEADING_BUILTIN_TABS, ...TRAILING_BUILTIN_TABS]

interface InstallFeedbackState {
  id: number
  kind: 'success' | 'error'
  message: string
  phase: 'visible' | 'leaving'
}

const INSTALL_SUCCESS_TTL_MS = 3000
const INSTALL_DRAWER_EXIT_MS = 260

function isRemotePackageSource(source: string): boolean {
  return /^(npm:|git:|https?:\/\/|ssh:\/\/|git@)/iu.test(source.trim())
}

function getExtensionPackagePath(ext: PiframeExtensionDescriptor): string {
  const normalizedRoot = ext.rootDir.replace(/[/\\]+$/u, '')
  if (
    ext.source &&
    normalizedRoot &&
    (ext.source.startsWith(`${normalizedRoot}/`) || ext.source.startsWith(`${normalizedRoot}\\`))
  ) {
    return ext.source
  }
  return ext.rootDir || ext.source
}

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
  projectPath,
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
  const appUpdate = useAppUpdate()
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
  const [models, setModels] = useState<PiModelInfo[]>([])
  const [voiceProviders, setVoiceProviders] = useState<VoiceProviderInfo[]>([])
  const [dictationProviders, setDictationProviders] = useState<DictationProviderInfo[]>([])
  const [attachmentStats, setAttachmentStats] = useState<ChatAttachmentStorageStats | null>(null)
  const [cleaningAttachments, setCleaningAttachments] = useState(false)
  const [confirmCleanAllAttachments, setConfirmCleanAllAttachments] = useState(false)
  const [customProviders, setCustomProviders] = useState<CustomProviderConfig[]>([])
  const [apiKeyDrafts, setApiKeyDrafts] = useState<Record<string, string>>({})
  const [activeOAuth, setActiveOAuth] = useState<ActiveOAuthUi | null>(null)
  const settledOAuthFlowsRef = useRef<Set<string>>(new Set())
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

  // Extensions, Packages & Skills state
  const [packages, setPackages] = useState<PiPackageInfo[]>([])
  const [extensions, setExtensions] = useState<PiframeExtensionDescriptor[]>([])
  const [extensionsLoaded, setExtensionsLoaded] = useState(false)
  const [builtinExtensions, setBuiltinExtensions] = useState<PiBuiltinExtensionStatus[]>([])
  const [skills, setSkills] = useState<PiSkillDescriptor[]>([])
  const [installSource, setInstallSource] = useState('')
  const [extensionsScope, setExtensionsScope] = useState<PiPackageScope>(() =>
    projectPath ? 'project' : 'user'
  )
  const [installFeedback, setInstallFeedback] = useState<InstallFeedbackState | null>(null)
  const installFeedbackSeqRef = useRef(0)
  const installFeedbackTimersRef = useRef<{
    hide?: ReturnType<typeof setTimeout>
    remove?: ReturnType<typeof setTimeout>
  }>({})

  const formatAttachmentBytes = useCallback((bytes: number): string => {
    if (bytes >= 1024 * 1024) {
      const mb = bytes / (1024 * 1024)
      return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`
    }
    if (bytes >= 1024) {
      return `${Math.max(1, Math.round(bytes / 1024))} KB`
    }
    return `${bytes} B`
  }, [])

  useEffect(() => {
    if (tab !== 'chat') return
    let cancelled = false
    const refresh = (): void => {
      const getter = window.piframe?.pi?.getAllAttachmentStats
      if (typeof getter !== 'function') {
        setAttachmentStats({ fileCount: 0, totalBytes: 0, sessionCount: 0 })
        return
      }
      void getter()
        .then((stats) => {
          if (!cancelled) setAttachmentStats(stats)
        })
        .catch(() => undefined)
    }
    refresh()
    const unsub =
      typeof window.piframe?.pi?.onEvent === 'function'
        ? window.piframe.pi.onEvent((event) => {
            if (event.type === 'attachments_cleaned') {
              refresh()
            }
          })
        : null
    return () => {
      cancelled = true
      unsub?.()
    }
  }, [tab])

  const handleConfirmCleanAllAttachments = useCallback(async (): Promise<void> => {
    setConfirmCleanAllAttachments(false)
    const cleaner = window.piframe?.pi?.cleanupAllAttachments
    if (typeof cleaner !== 'function') return
    setCleaningAttachments(true)
    setError(null)
    setNotice(null)
    try {
      const res = await cleaner()
      setAttachmentStats({ fileCount: 0, totalBytes: 0, sessionCount: 0 })
      setNotice(
        res.removedFiles > 0
          ? `Cleaned up ${res.removedFiles} attached ${res.removedFiles === 1 ? 'file' : 'files'} across ${res.removedSessions} ${res.removedSessions === 1 ? 'session' : 'sessions'} (${formatAttachmentBytes(res.freedBytes)}).`
          : 'No stored chat attachments to clean up.'
      )
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setCleaningAttachments(false)
    }
  }, [formatAttachmentBytes])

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
    if (!projectPath && extensionsScope === 'project') {
      setExtensionsScope('user')
    }
  }, [projectPath, extensionsScope])

  const handleSelectExtensionsScope = useCallback(
    (nextScope: PiPackageScope) => {
      setExtensionsScope(nextScope)
      clearInstallFeedbackTimers()
      setInstallFeedback(null)
    },
    [clearInstallFeedbackTimers]
  )

  useEffect(() => {
    return () => {
      clearInstallFeedbackTimers()
    }
  }, [clearInstallFeedbackTimers])

  // Pi environment & runtime info (shown on About & Providers/Extensions)
  const [envInfo, setEnvInfo] = useState<PiEnvironmentInfo | null>(null)
  const [runtimeInfo, setRuntimeInfo] = useState<AppRuntimeInfo | null>(null)
  const [commands, setCommands] = useState<ExtensionCommandInfo[]>([])

  // Shared modal status
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Piframe settings scope (Global ~/.piframe/settings.json vs This Project <project>/.piframe/settings.json)
  const [piframeScope, setPiframeScope] = useState<PiframeSettingsScope>('global')
  const activePiframeScope: PiframeSettingsScope = projectPath ? piframeScope : 'global'
  const [scopedSettings, setScopedSettings] = useState<ResolvedPiframeSettings | null>(null)

  useEffect(() => {
    if (!projectPath && piframeScope === 'project') {
      setPiframeScope('global')
    }
  }, [projectPath, piframeScope])

  const displayedSettings: ProjectSettings | null = useMemo(() => {
    if (!settings && !scopedSettings) return null
    if (activePiframeScope === 'global' && scopedSettings) {
      const base = settings ?? scopedSettings.settings
      return { ...base, ...scopedSettings.globalSettings }
    }
    if (scopedSettings) {
      return { ...(settings ?? scopedSettings.settings), ...scopedSettings.settings }
    }
    return settings
  }, [settings, scopedSettings, activePiframeScope])

  const providerOverridesBlocked =
    activePiframeScope === 'project' &&
    scopedSettings?.providerOverridesAllowed === false &&
    (envInfo?.trust.state === 'pending' || envInfo?.trust.state === 'denied')
  const displayedTheme: ThemeId = displayedSettings?.theme ?? theme

  const overriddenKeySet = useMemo(
    () => new Set<PiframeSettingKey>(scopedSettings?.overriddenKeys ?? []),
    [scopedSettings]
  )

  const settingsRequest = useRef(0)
  const refreshScopedSettings = useCallback(async (): Promise<void> => {
    const request = ++settingsRequest.current
    if (typeof window.piframe?.project?.getScopedSettings !== 'function') return
    try {
      const resolved = await window.piframe.project.getScopedSettings()
      if (resolved && request === settingsRequest.current) setScopedSettings(resolved)
    } catch {
      // Non-fatal in mock/test environments.
    }
  }, [])

  useEffect(() => {
    void refreshScopedSettings()
    const off = window.piframe.project?.onSettingsChanged?.(() => void refreshScopedSettings())
    return () => {
      settingsRequest.current++
      off?.()
    }
  }, [projectPath, refreshScopedSettings])

  const applyPiframeSettingPatch = useCallback(
    async (patch: Partial<ProjectSettings>): Promise<void> => {
      await onUpdateSettings(patch, activePiframeScope)
      await refreshScopedSettings()
    },
    [onUpdateSettings, activePiframeScope, refreshScopedSettings]
  )

  const applyPiframeThemeChange = useCallback(
    async (nextTheme: ThemeId): Promise<void> => {
      try {
        await onThemeChange(nextTheme, activePiframeScope)
      } catch (err) {
        setError((err as Error).message)
      }
      await refreshScopedSettings()
    },
    [onThemeChange, activePiframeScope, refreshScopedSettings]
  )

  const handleResetProjectOverride = useCallback(
    async (keys: PiframeSettingKey[]): Promise<void> => {
      if (typeof window.piframe?.project?.resetProjectSettingOverride !== 'function') return
      try {
        const next = await window.piframe.project.resetProjectSettingOverride(keys)
        if (next) {
          settingsRequest.current++
          setScopedSettings(next)
        }
      } catch (err) {
        setError((err as Error).message)
      }
    },
    []
  )

  // Editable text size percentage input
  const [textSizeDraft, setTextSizeDraft] = useState(() =>
    formatReadingScale(displayedSettings?.textScale ?? 1)
  )

  useEffect(() => {
    setTextSizeDraft(formatReadingScale(displayedSettings?.textScale ?? 1))
  }, [displayedSettings?.textScale])

  const handleStepTextSize = (direction: 1 | -1): void => {
    if (!displayedSettings) return
    const next = stepReadingScale(displayedSettings.textScale, direction)
    if (next === clampReadingScale(displayedSettings.textScale)) return
    setTextSizeDraft(formatReadingScale(next))
    void applyPiframeSettingPatch({ textScale: next })
  }

  const handleCommitTextSize = (): void => {
    if (!displayedSettings) return
    const parsed = parseReadingPercent(textSizeDraft)
    if (parsed === null) {
      setTextSizeDraft(formatReadingScale(displayedSettings.textScale))
      return
    }
    setTextSizeDraft(formatReadingScale(parsed))
    if (parsed !== clampReadingScale(displayedSettings.textScale)) {
      void applyPiframeSettingPatch({ textScale: parsed })
    }
  }

  const refreshAll = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const [
        env,
        runtime,
        provList,
        modelList,
        voiceList,
        dictationList,
        customList,
        pkgList,
        extList,
        builtinList,
        skillList
      ] = await Promise.all([
        window.piframe.pi.getEnvironment().catch(() => null),
        typeof window.piframe.app?.getRuntimeInfo === 'function'
          ? window.piframe.app.getRuntimeInfo().catch(() => null)
          : Promise.resolve(null),
        window.piframe.pi.listProviders().catch(() => [] as PiProviderInfo[]),
        typeof window.piframe.pi.listModels === 'function'
          ? window.piframe.pi.listModels().catch(() => [] as PiModelInfo[])
          : Promise.resolve([] as PiModelInfo[]),
        typeof window.piframe.voice?.listProviders === 'function'
          ? window.piframe.voice.listProviders().catch(() => [] as VoiceProviderInfo[])
          : Promise.resolve([] as VoiceProviderInfo[]),
        typeof window.piframe.dictation?.listProviders === 'function'
          ? window.piframe.dictation.listProviders().catch(() => [] as DictationProviderInfo[])
          : Promise.resolve([] as DictationProviderInfo[]),
        window.piframe.pi.listCustomProviders().catch(() => [] as CustomProviderConfig[]),
        window.piframe.pi.listPackages().catch(() => [] as PiPackageInfo[]),
        window.piframe.extensions.list().catch(() => [] as PiframeExtensionDescriptor[]),
        typeof window.piframe.pi.listBuiltinExtensions === 'function'
          ? window.piframe.pi.listBuiltinExtensions().catch(() => [] as PiBuiltinExtensionStatus[])
          : Promise.resolve([] as PiBuiltinExtensionStatus[]),
        typeof window.piframe.pi.listSkills === 'function'
          ? window.piframe.pi.listSkills().catch(() => [] as PiSkillDescriptor[])
          : Promise.resolve([] as PiSkillDescriptor[])
      ])
      setEnvInfo(env)
      setRuntimeInfo(runtime)
      setProviders(provList)
      setModels(modelList)
      setVoiceProviders(voiceList)
      setDictationProviders(dictationList)
      setCustomProviders(customList)
      setPackages(pkgList)
      setExtensions(extList)
      setBuiltinExtensions(builtinList)
      setSkills(skillList)

      if (projectPath) {
        const cmdList = await window.piframe.pi.listCommands().catch(() => [] as ExtensionCommandInfo[])
        setCommands(cmdList)
      } else {
        setCommands([])
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setExtensionsLoaded(true)
      setLoading(false)
    }
  }, [projectPath])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  // Subscribe to OAuth flow events
  useEffect(() => {
    const off = window.piframe.pi.onAuthFlowEvent((event: PiAuthFlowEvent) => {
      if (event.type === 'success') {
        settledOAuthFlowsRef.current.add(event.flowId)
        setActiveOAuth(null)
        setOauthPromptInput('')
        setNotice(`Signed in to ${event.providerId}.`)
        void refreshAll()
        onPiStateChanged?.()
        return
      }
      if (event.type === 'error') {
        settledOAuthFlowsRef.current.add(event.flowId)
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

  // Close on Escape (ignore when a nested confirmation dialog handled it)
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented && !confirmCleanAllAttachments) {
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, confirmCleanAllAttachments])

  // --- Provider Actions ---

  const handleSaveApiKey = async (providerId: string): Promise<void> => {
    const key = (apiKeyDrafts[providerId] ?? '').trim()
    if (!key) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await window.piframe.pi.setApiKey(providerId, key)
      setApiKeyDrafts((cur) => {
        if (!Object.prototype.hasOwnProperty.call(cur, providerId)) return cur
        const next = { ...cur }
        delete next[providerId]
        return next
      })
      setNotice(`Saved API key for ${providerId} in ~/.pi/agent/auth.json.`)
      await refreshAll()
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const handleLogout = async (providerId: string, isApiKey = false): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await window.piframe.pi.logoutProvider(providerId)
      if (isApiKey) {
        setApiKeyDrafts((cur) => {
          if (!Object.prototype.hasOwnProperty.call(cur, providerId)) return cur
          const next = { ...cur }
          delete next[providerId]
          return next
        })
      }
      setNotice(isApiKey ? `Removed API key for ${providerId}.` : `Signed out of ${providerId}.`)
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
      if (settledOAuthFlowsRef.current.has(flowId)) return
      setActiveOAuth((prev) =>
        prev && prev.flowId === flowId
          ? prev
          : { flowId, providerId, statusText: 'Starting sign-in…' }
      )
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
    const targetScope: PiPackageScope = projectPath ? extensionsScope : 'user'
    setBusy(true)
    setError(null)
    setNotice(null)
    clearInstallFeedbackTimers()
    setInstallFeedback(null)
    try {
      await window.piframe.pi.installPackage(src, targetScope)
      setInstallSource('')
      showInstallFeedback(
        'success',
        `Installed ${src} (${targetScope === 'project' ? 'this project' : 'global ~/.pi/agent'}).`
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
      await window.piframe.pi.setProjectTrust(decision)
      await refreshAll()
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const handleSetBuiltinExtensionState = async (
    id: PiBuiltinExtensionId,
    scope: PiPackageScope,
    state: PiExtensionOverrideState
  ): Promise<void> => {
    if (typeof window.piframe.pi.setBuiltinExtensionState !== 'function') return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const next = await window.piframe.pi.setBuiltinExtensionState(id, scope, state)
      setBuiltinExtensions(next)
      await refreshAll()
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const handleSetExtensionEnabled = async (
    ext: PiframeExtensionDescriptor,
    nextEnabled: boolean
  ): Promise<void> => {
    if (typeof window.piframe.pi.setExtensionEnabled !== 'function') return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const next = await window.piframe.pi.setExtensionEnabled(ext.id, ext.scope, nextEnabled)
      setExtensions(next)
      await refreshAll()
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const handleSetSkillEnabled = async (
    skill: PiSkillDescriptor,
    nextEnabled: boolean
  ): Promise<void> => {
    if (typeof window.piframe.pi.setSkillEnabled !== 'function') return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const next = await window.piframe.pi.setSkillEnabled(skill.filePath, skill.scope, nextEnabled)
      setSkills(next)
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

  type ProviderCardEntry = {
    provider: PiProviderInfo
    mode: 'oauth' | 'apikey' | 'none'
    split: boolean
    configured: boolean
  }

  const providerCards = filteredProviders.flatMap((provider): ProviderCardEntry[] => {
    const hasOAuth = provider.supportsOAuth
    const hasApiKey = provider.supportsApiKey && !provider.isCustom
    if (hasOAuth && hasApiKey) {
      return [
        {
          provider,
          mode: 'oauth',
          split: true,
          configured: provider.configured && provider.usingOAuth
        },
        {
          provider,
          mode: 'apikey',
          split: true,
          configured: provider.configured && !provider.usingOAuth
        }
      ]
    }
    if (hasOAuth) {
      return [{ provider, mode: 'oauth', split: false, configured: provider.configured }]
    }
    if (hasApiKey) {
      return [{ provider, mode: 'apikey', split: false, configured: provider.configured }]
    }
    return [{ provider, mode: 'none', split: false, configured: provider.configured }]
  })

  const connectedProviderCards = providerCards.filter((card) => card.configured)
  const availableProviderCards = providerCards.filter((card) => !card.configured)

  // Title generation provider/model/reasoning resolution (only connected providers with models)
  const availableModelsByProvider = useMemo(() => {
    const map = new Map<string, PiModelInfo[]>()
    for (const model of models) {
      if (!model.available) continue
      const bucket = map.get(model.provider) ?? []
      bucket.push(model)
      map.set(model.provider, bucket)
    }
    return map
  }, [models])

  const connectedTitleProviders = useMemo(() => {
    const seen = new Set<string>()
    const list: Array<{ id: string; name: string }> = []
    for (const p of providers) {
      if (!p.configured) continue
      if (!availableModelsByProvider.has(p.id)) continue
      seen.add(p.id)
      list.push({ id: p.id, name: p.name })
    }
    for (const providerId of availableModelsByProvider.keys()) {
      if (seen.has(providerId)) continue
      const match = providers.find((p) => p.id === providerId)
      list.push({ id: providerId, name: match?.name ?? providerId })
    }
    return list
  }, [providers, availableModelsByProvider])

  const hasConnectedTitleProvider = connectedTitleProviders.length > 0
  const titleGen: ThreadTitleGenerationSettings =
    displayedSettings?.threadTitleGeneration ?? DEFAULT_THREAD_TITLE_GENERATION_SETTINGS

  const selectedTitleProviderId =
    titleGen.provider && availableModelsByProvider.has(titleGen.provider)
      ? titleGen.provider
      : null
  const titleProviderDisconnected = Boolean(
    titleGen.enabled && titleGen.provider && !selectedTitleProviderId
  )
  const titleModelsForProvider = useMemo(
    () => (selectedTitleProviderId ? availableModelsByProvider.get(selectedTitleProviderId) ?? [] : []),
    [availableModelsByProvider, selectedTitleProviderId]
  )
  const selectedTitleModel = useMemo(
    () => titleModelsForProvider.find((m) => m.id === titleGen.modelId),
    [titleModelsForProvider, titleGen.modelId]
  )
  const titleThinkingLevels = useMemo(
    () => getModelThinkingLevels(selectedTitleModel),
    [selectedTitleModel]
  )
  const effectiveTitleThinkingLevel: PiThinkingLevel = titleThinkingLevels.includes(
    titleGen.thinkingLevel
  )
    ? titleGen.thinkingLevel
    : pickDefaultThinkingLevel(selectedTitleModel)

  const handleToggleTitleGeneration = (): void => {
    if (!displayedSettings) return
    if (titleGen.enabled) {
      void applyPiframeSettingPatch({
        threadTitleGeneration: { ...titleGen, enabled: false }
      })
      return
    }
    if (!hasConnectedTitleProvider) return
    const nextProvider =
      titleGen.provider && availableModelsByProvider.has(titleGen.provider)
        ? titleGen.provider
        : connectedTitleProviders[0]!.id
    const providerModels = availableModelsByProvider.get(nextProvider) ?? []
    const nextModel =
      providerModels.find((m) => m.id === titleGen.modelId) ??
      pickDefaultTitleModel(providerModels)
    const nextThinkingLevel = pickDefaultThinkingLevel(nextModel, titleGen.thinkingLevel)
    void applyPiframeSettingPatch({
      threadTitleGeneration: {
        enabled: true,
        provider: nextProvider,
        modelId: nextModel?.id ?? null,
        thinkingLevel: nextThinkingLevel
      }
    })
  }

  const handleTitleProviderChange = (nextProvider: string): void => {
    if (!displayedSettings) return
    const providerModels = availableModelsByProvider.get(nextProvider) ?? []
    const nextModel = pickDefaultTitleModel(providerModels)
    const nextThinkingLevel = pickDefaultThinkingLevel(nextModel, titleGen.thinkingLevel)
    void applyPiframeSettingPatch({
      threadTitleGeneration: {
        ...titleGen,
        provider: nextProvider,
        modelId: nextModel?.id ?? null,
        thinkingLevel: nextThinkingLevel
      }
    })
  }

  const handleTitleModelChange = (nextModelId: string): void => {
    if (!displayedSettings) return
    const nextModel = titleModelsForProvider.find((m) => m.id === nextModelId)
    const nextThinkingLevel = pickDefaultThinkingLevel(nextModel, titleGen.thinkingLevel)
    void applyPiframeSettingPatch({
      threadTitleGeneration: {
        ...titleGen,
        provider: selectedTitleProviderId ?? titleGen.provider,
        modelId: nextModelId,
        thinkingLevel: nextThinkingLevel
      }
    })
  }

  const handleTitleThinkingLevelChange = (nextLevel: PiThinkingLevel): void => {
    if (!displayedSettings) return
    void applyPiframeSettingPatch({
      threadTitleGeneration: {
        ...titleGen,
        thinkingLevel: nextLevel
      }
    })
  }

  const renderPiframeSettingsHeader = (title: string): JSX.Element => (
    <SettingsHeader
      title={title}
      lead={
        <>
          From{' '}
          <code>
            {activePiframeScope === 'project' ? '.piframe/settings.json' : '~/.piframe/settings.json'}
          </code>
          .
        </>
      }
      actions={
        <SettingsScopeSwitch
          value={activePiframeScope}
          onChange={setPiframeScope}
          projectScopeValue="project"
          globalScopeValue="global"
          disabled={!projectPath}
          projectDisabled={!projectPath}
          ariaLabel="Settings scope"
        />
      }
    />
  )

  const renderOverrideControls = (keys: PiframeSettingKey[], label: string): JSX.Element | null => {
    if (activePiframeScope !== 'project') return null
    const isOverridden = keys.some((k) => overriddenKeySet.has(k))
    if (!isOverridden) return null
    return (
      <span className="settings-override-meta">
        <span className="settings-override-badge">Overridden</span>
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Reset ${label} to global`}
          onClick={() => void handleResetProjectOverride(keys)}
        >
          Reset to global
        </Button>
      </span>
    )
  }

  const activeExtensionsScope: PiPackageScope = projectPath ? extensionsScope : 'user'
  const scopedPackages = useMemo(
    () => packages.filter((pkg) => pkg.scope === activeExtensionsScope),
    [packages, activeExtensionsScope]
  )
  const scopedExtensions = useMemo(
    () => extensions.filter((ext) => ext.scope === activeExtensionsScope),
    [extensions, activeExtensionsScope]
  )
  const scopedSkills = useMemo(
    () => skills.filter((skill) => skill.scope === activeExtensionsScope),
    [skills, activeExtensionsScope]
  )

  const extensionSettingsTabs = useMemo(
    () => collectSortedExtensionSettingsTabs(extensions),
    [extensions]
  )

  const activeExtensionTab = useMemo(() => {
    if (BUILTIN_TAB_SET.has(tab)) return null
    return extensionSettingsTabs.find((item) => item.tabKey === tab) ?? null
  }, [tab, extensionSettingsTabs])

  useEffect(() => {
    if (extensionsLoaded && !loading && !BUILTIN_TAB_SET.has(tab) && !activeExtensionTab) {
      setTab('extensions')
    }
  }, [extensionsLoaded, loading, tab, activeExtensionTab])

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
      projectPath,
      projectTrusted:
        envInfo?.trust.state === 'approved' || envInfo?.trust.state === 'not_needed',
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
    projectPath,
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
          <IconButton
            icon="close"
            className="sidechat-close"
            aria-label="Close settings"
            onClick={onClose}
          />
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
            {activeBuiltinTab &&
              tab !== 'chat' &&
              tab !== 'appearance' &&
              tab !== 'dictionary' &&
              tab !== 'extensions' &&
              tab !== 'mcp' &&
              tab !== 'codemode' &&
              tab !== 'about' && <h3>{activeBuiltinTab.label}</h3>}
            {(tab === 'chat' || tab === 'appearance') &&
              activeBuiltinTab &&
              renderPiframeSettingsHeader(activeBuiltinTab.label)}
            {tab === 'extensions' && (
              <SettingsHeader
                title="Extensions"
                lead={
                  <>
                    Install standard Pi extensions globally (<code>~/.pi/agent/</code>) or for this
                    project (<code>.pi/</code>). Extensions declaring a <code>&quot;piframe&quot;</code>{' '}
                    manifest unlock file viewers, ribbon workspaces, and custom chat blocks while
                    staying compatible with vanilla <code>pi</code> TUI.
                  </>
                }
                actions={
                  projectPath ? (
                    <SettingsScopeSwitch
                      value={activeExtensionsScope}
                      ariaLabel="Extensions scope"
                      onChange={handleSelectExtensionsScope}
                    />
                  ) : undefined
                }
              />
            )}
            {activeBuiltinTab && scopedSettings?.settingsWarnings?.map(warning => (
              <div className="sidechat-error" role="alert" key={warning}>{warning}</div>
            ))}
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
                  Providers and logins are stored in{' '}
                  <code>{envInfo?.agentDir || '~/.pi/agent'}</code> and shared between pi and
                  piframe.
                </p>

                <input
                  type="search"
                  className="settings-search"
                  placeholder="Filter providers…"
                  value={providerSearch}
                  onChange={(e) => setProviderSearch(e.target.value)}
                />

                {(() => {
                  const renderOAuthFlowBody = (oauth: ActiveOAuthUi): JSX.Element => {
                    const showStatusLine =
                      !oauth.prompt && !oauth.deviceCode && !oauth.authUrl
                    return (
                      <div className="settings-oauth-flow">
                        {oauth.authUrl && (
                          <div className="settings-oauth-status-row">
                            <span className="meta">
                              {oauth.statusText || 'Complete sign-in in your browser.'}
                            </span>
                            <ActionButton
                              icon="externalLink"
                              className="secondary"
                              onClick={() =>
                                void window.piframe.app.openExternal(oauth.authUrl!)
                              }
                            >
                              Open Sign-in Page
                            </ActionButton>
                          </div>
                        )}

                        {oauth.deviceCode && (
                          <div className="settings-oauth-device-row">
                            <span className="meta">
                              {oauth.deviceCode.verificationUri
                                ? `Enter code at ${oauth.deviceCode.verificationUri}`
                                : oauth.statusText}
                            </span>
                            <div className="settings-oauth-device-actions">
                              <code className="settings-device-code">
                                {oauth.deviceCode.userCode}
                              </code>
                              <ActionButton
                                icon="copy"
                                className="secondary"
                                onClick={() =>
                                  void navigator.clipboard?.writeText(
                                    oauth.deviceCode!.userCode
                                  )
                                }
                              >
                                Copy
                              </ActionButton>
                              {!oauth.authUrl && oauth.deviceCode.verificationUri && (
                                <ActionButton
                                  icon="externalLink"
                                  className="secondary"
                                  onClick={() =>
                                    void window.piframe.app.openExternal(
                                      oauth.deviceCode!.verificationUri
                                    )
                                  }
                                >
                                  Open Page
                                </ActionButton>
                              )}
                            </div>
                          </div>
                        )}

                        {oauth.prompt && (
                          <div className="settings-oauth-prompt">
                            <span className="settings-oauth-prompt-label">
                              {oauth.prompt.message}
                            </span>
                            {oauth.prompt.options ? (
                              <div className="settings-oauth-options">
                                {oauth.prompt.options.map((opt, idx) => (
                                  <Button
                                    key={opt.id}
                                    variant={idx === 0 ? 'primary' : 'secondary'}
                                    onClick={() => void handleSubmitOAuthPrompt(opt.id)}
                                  >
                                    {opt.label}
                                  </Button>
                                ))}
                              </div>
                            ) : (
                              <form
                                className="settings-inline-form"
                                onSubmit={(e) => {
                                  e.preventDefault()
                                  void handleSubmitOAuthPrompt()
                                }}
                              >
                                <input
                                  type="text"
                                  value={oauthPromptInput}
                                  placeholder={oauth.prompt.placeholder ?? 'Paste code…'}
                                  onChange={(e) => setOauthPromptInput(e.target.value)}
                                />
                                <ActionButton type="submit" icon="check">
                                  Submit
                                </ActionButton>
                              </form>
                            )}
                          </div>
                        )}

                        {showStatusLine && (
                          <div className="settings-oauth-status-row">
                            <span className="settings-oauth-spinner" aria-hidden="true" />
                            <span className="meta">{oauth.statusText}</span>
                          </div>
                        )}
                      </div>
                    )
                  }

                  const activeOAuthVisibleInCards = Boolean(
                    activeOAuth &&
                      [...connectedProviderCards, ...availableProviderCards].some(
                        (entry) =>
                          entry.mode === 'oauth' &&
                          entry.provider.id === activeOAuth.providerId
                      )
                  )

                  const renderProviderCard = ({
                    provider,
                    mode,
                    split,
                    configured: cardConfigured
                  }: ProviderCardEntry) => {
                    const isApiKeyCard = mode === 'apikey'
                    const isOAuthActive =
                      mode === 'oauth' && activeOAuth?.providerId === provider.id
                    const hasApiKeyDraft = Object.prototype.hasOwnProperty.call(
                      apiKeyDrafts,
                      provider.id
                    )
                    const showMaskedApiKey = isApiKeyCard && cardConfigured && !hasApiKeyDraft
                    const apiKeyInputValue = showMaskedApiKey
                      ? MASKED_API_KEY_VALUE
                      : (apiKeyDrafts[provider.id] ?? '')
                    const canSaveApiKey =
                      !busy &&
                      !showMaskedApiKey &&
                      Boolean((apiKeyDrafts[provider.id] ?? '').trim())
                    return (
                      <div
                        key={`${provider.id}:${mode}`}
                        className={`settings-card${isOAuthActive ? ' settings-card-oauth-active' : ''}`}
                      >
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
                            {isOAuthActive ? (
                              <>
                                <span className="meta">Signing in…</span>
                                <ActionButton
                                  icon="close"
                                  className="ghost"
                                  onClick={() => void handleCancelOAuth()}
                                >
                                  Cancel
                                </ActionButton>
                              </>
                            ) : cardConfigured ? (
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
                                    icon={isApiKeyCard ? 'close' : 'signOut'}
                                    className="ghost"
                                    disabled={busy}
                                    onClick={() => void handleLogout(provider.id, isApiKeyCard)}
                                  >
                                    {isApiKeyCard ? 'Remove' : 'Sign out'}
                                  </ActionButton>
                                )}
                              </>
                            ) : (
                              <span className="meta">Not configured</span>
                            )}
                          </div>
                        </div>

                        {isOAuthActive && activeOAuth ? (
                          renderOAuthFlowBody(activeOAuth)
                        ) : (
                          mode !== 'none' && (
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
                                    value={apiKeyInputValue}
                                    disabled={busy}
                                    onFocus={() => {
                                      if (showMaskedApiKey) {
                                        setApiKeyDrafts((cur) => ({ ...cur, [provider.id]: '' }))
                                      }
                                    }}
                                    onBlur={() => {
                                      if (
                                        hasApiKeyDraft &&
                                        !(apiKeyDrafts[provider.id] ?? '').trim()
                                      ) {
                                        setApiKeyDrafts((cur) => {
                                          if (
                                            !Object.prototype.hasOwnProperty.call(cur, provider.id)
                                          ) {
                                            return cur
                                          }
                                          const next = { ...cur }
                                          delete next[provider.id]
                                          return next
                                        })
                                      }
                                    }}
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
                                    disabled={!canSaveApiKey}
                                  >
                                    Save
                                  </ActionButton>
                                </form>
                              )}
                            </div>
                          )
                        )}
                      </div>
                    )
                  }

                  return (
                    <>
                      {activeOAuth && !activeOAuthVisibleInCards && (
                        <div className="settings-card settings-card-oauth-active">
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
                          {renderOAuthFlowBody(activeOAuth)}
                        </div>
                      )}

                      {loading && providers.length === 0 ? (
                        <p className="meta">Loading providers…</p>
                      ) : connectedProviderCards.length === 0 &&
                        availableProviderCards.length === 0 ? (
                        providerSearch.trim() ? (
                          <p className="meta">
                            No providers match &ldquo;{providerSearch.trim()}&rdquo;.
                          </p>
                        ) : null
                      ) : (
                        <>
                          {connectedProviderCards.length > 0 && (
                            <div className="settings-block" data-provider-section="connected">
                              <strong>Connected ({connectedProviderCards.length})</strong>
                              <div className="settings-card-list">
                                {connectedProviderCards.map(renderProviderCard)}
                              </div>
                            </div>
                          )}
                          {availableProviderCards.length > 0 && (
                            <div className="settings-block" data-provider-section="available">
                              <strong>Available ({availableProviderCards.length})</strong>
                              <div className="settings-card-list">
                                {availableProviderCards.map(renderProviderCard)}
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </>
                  )
                })()}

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
              <div className="settings-section-stack settings-extensions-stack">
                {activeExtensionsScope === 'project' && projectPath && envInfo && (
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
                          ? 'Project is trusted'
                          : 'Project is not trusted'}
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
                  <div className="settings-install-section">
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
                      <ActionButton
                        type="submit"
                        icon="download"
                        disabled={busy || !installSource.trim()}
                      >
                        Install
                      </ActionButton>
                    </form>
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

                <div className="settings-block">
                  <div className="settings-row-between">
                    <strong>Installed Packages ({scopedPackages.length})</strong>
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

                  {scopedPackages.length === 0 ? (
                    <p className="meta">
                      {activeExtensionsScope === 'project'
                        ? 'No installed packages for this project yet.'
                        : 'No global installed packages yet.'}
                    </p>
                  ) : (
                    <div className="settings-card-list">
                      {scopedPackages.map((pkg) => {
                        const remote = isRemotePackageSource(pkg.source)
                        const absPath = pkg.installedPath ?? pkg.resolvedPath
                        const primaryLabel = remote ? pkg.source : absPath ?? pkg.source
                        return (
                          <div key={`${pkg.scope}:${pkg.source}`} className="settings-card">
                            <div className="settings-row-between settings-pkg-row">
                              <div className="settings-pkg-main">
                                <div className="settings-pkg-title-row">
                                  <strong
                                    className={remote ? undefined : 'settings-path-title'}
                                    title={primaryLabel}
                                  >
                                    {primaryLabel}
                                  </strong>
                                  {pkg.version && <span className="meta">v{pkg.version}</span>}
                                </div>
                                {remote && absPath && (
                                  <div className="settings-ext-path" title={absPath}>
                                    {absPath}
                                  </div>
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
                        )
                      })}
                    </div>
                  )}
                </div>

                <div className="settings-divider" />

                <div className="settings-block">
                  <strong>Extensions ({builtinExtensions.length + scopedExtensions.length})</strong>

                  {builtinExtensions.length === 0 && scopedExtensions.length === 0 ? (
                    <p className="meta">
                      {activeExtensionsScope === 'project' ? (
                        <>
                          No extensions found in trusted <code>.pi/extensions/</code> or project
                          packages.
                        </>
                      ) : (
                        <>
                          No extensions found in <code>~/.pi/agent/extensions/</code> or global
                          packages.
                        </>
                      )}
                    </p>
                  ) : (
                    <div className="settings-card-list">
                      {builtinExtensions.map((builtin) => {
                        const isProjectScope = activeExtensionsScope === 'project'
                        const projectUntrusted =
                          isProjectScope &&
                          Boolean(projectPath) &&
                          (envInfo?.trust.state === 'pending' || envInfo?.trust.state === 'denied')
                        const isEnabled = isProjectScope
                          ? builtin.effectiveEnabled
                          : builtin.globalEnabled
                        return (
                          <div
                            key={`builtin:${builtin.id}`}
                            className={`settings-card${!isEnabled ? ' settings-card-disabled' : ''}`}
                          >
                            <div className="settings-row-between" style={{ alignItems: 'flex-start' }}>
                              <div style={{ flex: '1 1 0', minWidth: 0 }}>
                                <div className="settings-ext-title-row">
                                  <strong>{builtin.name}</strong>
                                  <span className="plugin-chip plugin-chip-builtin">Built-in</span>
                                  {!isEnabled && <span className="plugin-chip">Disabled</span>}
                                  {builtin.replacedBy && (
                                    <span
                                      className="plugin-chip plugin-chip-warning"
                                      title={builtin.replacedBy}
                                    >
                                      Replaced
                                    </span>
                                  )}
                                </div>
                                <p className="settings-ext-description">{builtin.description}</p>
                                <div className="settings-ext-path">builtin:{builtin.id}</div>
                                <div className="settings-ext-chips">
                                  <span className="plugin-chip">Pi Extension</span>
                                  {builtin.settingsTabId && (
                                    <button
                                      type="button"
                                      className="plugin-chip plugin-chip-link"
                                      onClick={() => selectSettingsTab(builtin.settingsTabId!)}
                                    >
                                      Settings: {builtin.name}
                                    </button>
                                  )}
                                </div>
                              </div>

                              {isProjectScope ? (
                                <select
                                  className="settings-override-select"
                                  aria-label={`Project override for built-in ${builtin.name}`}
                                  disabled={busy || projectUntrusted}
                                  value={builtin.projectOverride}
                                  onChange={(e) =>
                                    void handleSetBuiltinExtensionState(
                                      builtin.id,
                                      'project',
                                      e.target.value as PiExtensionOverrideState
                                    )
                                  }
                                >
                                  <option value="inherit">
                                    Inherit ({builtin.globalEnabled ? 'On' : 'Off'})
                                  </option>
                                  <option value="enabled">Enabled</option>
                                  <option value="disabled">Disabled</option>
                                </select>
                              ) : (
                                <Switch
                                  checked={builtin.globalEnabled}
                                  aria-label={`${builtin.globalEnabled ? 'Disable' : 'Enable'} built-in extension ${builtin.name}`}
                                  disabled={busy}
                                  onCheckedChange={(checked) =>
                                    void handleSetBuiltinExtensionState(
                                      builtin.id,
                                      'user',
                                      checked ? 'enabled' : 'disabled'
                                    )
                                  }
                                />
                              )}
                            </div>
                          </div>
                        )
                      })}

                      {scopedExtensions.map((ext) => {
                        const packagePath = getExtensionPackagePath(ext)
                        const isEnabled = ext.enabled !== false
                        const projectUntrusted =
                          ext.scope === 'project' &&
                          Boolean(projectPath) &&
                          (envInfo?.trust.state === 'pending' || envInfo?.trust.state === 'denied')
                        const hasChips =
                          ext.hasPiExtension ||
                          ext.fileHandlers.length > 0 ||
                          ext.workspaces.length > 0 ||
                          ext.chatBlocks.length > 0 ||
                          (ext.settingsTabs ?? []).length > 0 ||
                          (ext.titleBarItems ?? []).length > 0
                        return (
                          <div
                            key={`${ext.scope}:${ext.id}`}
                            className={`settings-card${!isEnabled ? ' settings-card-disabled' : ''}`}
                          >
                            <div className="settings-row-between" style={{ alignItems: 'flex-start' }}>
                              <div style={{ flex: '1 1 0', minWidth: 0 }}>
                                <div className="settings-ext-title-row">
                                  <strong>{ext.name}</strong>
                                  {ext.version && <span className="meta">v{ext.version}</span>}
                                  {!isEnabled && <span className="plugin-chip">Disabled</span>}
                                </div>
                                {ext.description && (
                                  <p className="settings-ext-description">{ext.description}</p>
                                )}
                                {packagePath && (
                                  <div className="settings-ext-path" title={packagePath}>
                                    {packagePath}
                                  </div>
                                )}
                                {hasChips && (
                                  <div className="settings-ext-chips">
                                    {ext.hasPiExtension && (
                                      <span className="plugin-chip">Pi Extension</span>
                                    )}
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
                                    {(ext.settingsTabs ?? []).map((st) =>
                                      isEnabled ? (
                                        <button
                                          key={st.tabKey}
                                          type="button"
                                          className="plugin-chip plugin-chip-link"
                                          onClick={() => selectSettingsTab(st.tabKey)}
                                        >
                                          Settings: {st.label}
                                        </button>
                                      ) : (
                                        <span key={st.tabKey} className="plugin-chip">
                                          Settings: {st.label}
                                        </span>
                                      )
                                    )}
                                    {(ext.titleBarItems ?? []).map((tb) => (
                                      <span key={tb.itemKey} className="plugin-chip">
                                        Title Bar: {tb.label}
                                      </span>
                                    ))}
                                  </div>
                                )}
                                {ext.error && <p className="settings-ext-error">{ext.error}</p>}
                              </div>

                              <Switch
                                checked={isEnabled}
                                aria-label={`${isEnabled ? 'Disable' : 'Enable'} extension ${ext.name}`}
                                disabled={busy || projectUntrusted}
                                onCheckedChange={(checked) =>
                                  void handleSetExtensionEnabled(ext, checked)
                                }
                              />
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>

                <div className="settings-divider" />

                <div className="settings-block">
                  <strong>Skills ({scopedSkills.length})</strong>

                  {scopedSkills.length === 0 ? (
                    <p className="meta">
                      {activeExtensionsScope === 'project' ? (
                        <>
                          No skills found in trusted <code>.pi/skills/</code>,{' '}
                          <code>.agents/skills/</code>, or project packages.
                        </>
                      ) : (
                        <>
                          No skills found in <code>~/.pi/agent/skills/</code>,{' '}
                          <code>~/.agents/skills/</code>, or global packages.
                        </>
                      )}
                    </p>
                  ) : (
                    <div className="settings-card-list">
                      {scopedSkills.map((skill) => {
                        const isEnabled = skill.enabled !== false
                        const projectUntrusted =
                          skill.scope === 'project' &&
                          Boolean(projectPath) &&
                          (envInfo?.trust.state === 'pending' || envInfo?.trust.state === 'denied')
                        return (
                          <div
                            key={skill.id}
                            className={`settings-card${!isEnabled ? ' settings-card-disabled' : ''}`}
                          >
                            <div
                              className="settings-row-between"
                              style={{ alignItems: 'flex-start' }}
                            >
                              <div style={{ flex: '1 1 0', minWidth: 0 }}>
                                <div className="settings-ext-title-row">
                                  <strong>{skill.name}</strong>
                                  {!isEnabled && <span className="plugin-chip">Disabled</span>}
                                  {skill.disableModelInvocation && (
                                    <span className="plugin-chip">Manual only</span>
                                  )}
                                </div>
                                {skill.description && (
                                  <p className="settings-ext-description">{skill.description}</p>
                                )}
                                <div className="settings-ext-path" title={skill.filePath}>
                                  {skill.filePath}
                                </div>
                                <div className="settings-ext-chips">
                                  <span className="plugin-chip">Pi Skill</span>
                                  {skill.origin === 'package' && skill.packageSource && (
                                    <span
                                      className="plugin-chip"
                                      title={`Bundled by ${skill.packageSource}`}
                                    >
                                      Package: {skill.packageSource}
                                    </span>
                                  )}
                                </div>
                              </div>

                              <Switch
                                checked={isEnabled}
                                aria-label={`${isEnabled ? 'Disable' : 'Enable'} skill ${skill.name}`}
                                disabled={busy || projectUntrusted}
                                onCheckedChange={(checked) =>
                                  void handleSetSkillEnabled(skill, checked)
                                }
                              />
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ==================== MCP TAB ==================== */}
            {tab === 'mcp' && (
              <McpSettingsTab
                projectPath={projectPath}
                envInfo={envInfo}
                providers={providers}
                busy={busy}
                onTrustChange={(decision) => handleTrustChange(decision)}
                onJumpToTab={selectSettingsTab}
                onPiStateChanged={() => {
                  void refreshAll()
                  onPiStateChanged?.()
                }}
              />
            )}

            {/* ==================== CODEMODE TAB ==================== */}
            {tab === 'codemode' && (
              <CodemodeSettingsTab
                projectPath={projectPath}
                envInfo={envInfo}
                builtinExtensions={builtinExtensions}
                busy={busy}
                onTrustChange={(decision) => handleTrustChange(decision)}
                onJumpToTab={selectSettingsTab}
                onPiStateChanged={() => {
                  void refreshAll()
                  onPiStateChanged?.()
                }}
              />
            )}

            {/* ==================== CHAT TAB ==================== */}
            {tab === 'chat' && (
              <div className="settings-section-stack">
                {providerOverridesBlocked && (
                  <p className="meta">This project uses global chat settings. Trust the project in Extensions to enable provider overrides.</p>
                )}
                {!providerOverridesBlocked && displayedSettings && (
                  <div className="settings-section settings-title-gen-section">
                    <div className="settings-row-between" style={{ flexWrap: 'nowrap' }}>
                      <div style={{ flex: '1 1 0', minWidth: 0 }}>
                        <div className="settings-card-title-row">
                          <strong>Automatic thread title generation</strong>
                          {renderOverrideControls(
                            ['threadTitleGeneration'],
                            'automatic thread title generation'
                          )}
                        </div>
                        <p className="meta" style={{ margin: '0.15rem 0 0' }}>
                          Start each thread with the trimmed initial message, then generate a
                          concise title automatically once the first response finishes.
                        </p>
                      </div>
                      <Switch
                        checked={titleGen.enabled}
                        aria-label="Automatic thread title generation"
                        disabled={!hasConnectedTitleProvider && !titleGen.enabled}
                        onCheckedChange={() => handleToggleTitleGeneration()}
                      />
                    </div>

                    {!hasConnectedTitleProvider && (
                      <div className="settings-title-gen-callout" role="status">
                        <span className="meta">
                          Connect at least one provider to enable automatic thread title generation.
                        </span>
                        <ActionButton
                          icon="key"
                          className="secondary"
                          onClick={() => selectSettingsTab('providers')}
                        >
                          Configure providers
                        </ActionButton>
                      </div>
                    )}

                    {titleGen.enabled && hasConnectedTitleProvider && (
                      <div className="settings-title-gen-fields">
                        {titleProviderDisconnected && (
                          <p className="settings-title-gen-warning" role="alert">
                            Previously selected provider <code>{titleGen.provider}</code> is not
                            connected. Choose a connected provider below.
                          </p>
                        )}
                        <div className="settings-form-grid">
                          <label>
                            <span>Provider</span>
                            <select
                              aria-label="Title generation provider"
                              value={selectedTitleProviderId ?? ''}
                              onChange={(e) => handleTitleProviderChange(e.target.value)}
                            >
                              {!selectedTitleProviderId && (
                                <option value="" disabled>
                                  Select provider…
                                </option>
                              )}
                              {connectedTitleProviders.map((prov) => (
                                <option key={prov.id} value={prov.id}>
                                  {prov.name}
                                </option>
                              ))}
                            </select>
                          </label>

                          <label>
                            <span>Model</span>
                            <select
                              aria-label="Title generation model"
                              value={selectedTitleModel?.id ?? ''}
                              disabled={titleModelsForProvider.length === 0}
                              onChange={(e) => handleTitleModelChange(e.target.value)}
                            >
                              {!selectedTitleModel && (
                                <option value="" disabled>
                                  Select model…
                                </option>
                              )}
                              {titleModelsForProvider.map((model) => (
                                <option key={model.id} value={model.id}>
                                  {model.name || model.id}
                                </option>
                              ))}
                            </select>
                          </label>

                          <label>
                            <span>Reasoning level</span>
                            <select
                              aria-label="Title generation reasoning level"
                              value={effectiveTitleThinkingLevel}
                              disabled={!selectedTitleModel || titleThinkingLevels.length <= 1}
                              onChange={(e) =>
                                handleTitleThinkingLevelChange(e.target.value as PiThinkingLevel)
                              }
                            >
                              {titleThinkingLevels.map((level) => (
                                <option key={level} value={level}>
                                  {THINKING_LEVEL_LABELS[level]}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {!providerOverridesBlocked && displayedSettings && (
                  <>
                    <div className="settings-divider" />
                    <div className="settings-section settings-voice-section">
                      {(() => {
                      const configuredVoiceProviders = voiceProviders.filter((p) => p.available)
                      const activeVoiceProvider =
                        (displayedSettings.voiceProvider
                          ? configuredVoiceProviders.find(
                              (p) => p.id === displayedSettings.voiceProvider
                            )
                          : null) ??
                        configuredVoiceProviders[0] ??
                        null
                      const voiceModels = activeVoiceProvider?.models ?? []
                      const voiceOptions = activeVoiceProvider?.voices ?? []
                      const activeVoiceModel = activeVoiceProvider
                        ? displayedSettings.voiceModel &&
                          voiceModels.some((m) => m.id === displayedSettings.voiceModel)
                          ? displayedSettings.voiceModel
                          : activeVoiceProvider.defaultModel
                        : ''
                      const activeVoiceId = activeVoiceProvider
                        ? displayedSettings.voiceId &&
                          voiceOptions.some((v) => v.id === displayedSettings.voiceId)
                          ? displayedSettings.voiceId
                          : activeVoiceProvider.defaultVoice
                        : ''

                      return (
                        <>
                          <div className="settings-row-between" style={{ flexWrap: 'nowrap' }}>
                            <div style={{ flex: '1 1 0', minWidth: 0 }}>
                              <div className="settings-card-title-row">
                                <strong>Voice Mode</strong>
                                {renderOverrideControls(
                                  ['voiceProvider', 'voiceModel', 'voiceId'],
                                  'voice mode'
                                )}
                              </div>
                              <p className="meta" style={{ margin: '0.15rem 0 0' }}>
                                Full-duplex speech-to-speech conversations delegating workspace
                                tools to your pi session. Supported providers: OpenAI GPT-Live (API
                                key) and Google Gemini Live (API key).
                              </p>
                            </div>
                          </div>

                          {configuredVoiceProviders.length === 0 ? (
                            <div className="settings-title-gen-callout" role="status">
                              <span className="meta">
                                Configure an API key for a voice-capable provider to enable voice
                                mode.
                              </span>
                              <ActionButton
                                icon="key"
                                className="secondary"
                                onClick={() => selectSettingsTab('providers')}
                              >
                                Configure providers
                              </ActionButton>
                            </div>
                          ) : (
                            <div className="settings-title-gen-fields">
                              <div className="settings-form-grid">
                                <label>
                                  <span>Provider</span>
                                  <select
                                    aria-label="Voice mode provider"
                                    value={activeVoiceProvider?.id ?? ''}
                                    onChange={(e) => {
                                      const nextProviderId = e.target.value || null
                                      const nextProvider = nextProviderId
                                        ? configuredVoiceProviders.find(
                                            (p) => p.id === nextProviderId
                                          ) ?? null
                                        : null
                                      void applyPiframeSettingPatch({
                                        voiceProvider: nextProvider?.id ?? null,
                                        voiceModel: nextProvider ? nextProvider.defaultModel : null,
                                        voiceId: nextProvider ? nextProvider.defaultVoice : null
                                      })
                                    }}
                                  >
                                    {configuredVoiceProviders.map((prov) => (
                                      <option key={prov.id} value={prov.id}>
                                        {prov.name}
                                      </option>
                                    ))}
                                  </select>
                                </label>

                                <label>
                                  <span>Model</span>
                                  <select
                                    aria-label="Voice mode model"
                                    value={activeVoiceModel}
                                    disabled={!activeVoiceProvider || voiceModels.length === 0}
                                    onChange={(e) => {
                                      const nextModel = e.target.value || null
                                      void applyPiframeSettingPatch({
                                        ...(activeVoiceProvider
                                          ? { voiceProvider: activeVoiceProvider.id }
                                          : {}),
                                        voiceModel: nextModel
                                      })
                                    }}
                                  >
                                    {voiceModels.map((model) => (
                                      <option key={model.id} value={model.id}>
                                        {model.name || model.id}
                                      </option>
                                    ))}
                                  </select>
                                </label>

                                <label>
                                  <span>Voice</span>
                                  <select
                                    aria-label="Voice mode persona"
                                    value={activeVoiceId}
                                    disabled={!activeVoiceProvider || voiceOptions.length === 0}
                                    onChange={(e) => {
                                      const nextVoice = e.target.value || null
                                      void applyPiframeSettingPatch({
                                        ...(activeVoiceProvider
                                          ? { voiceProvider: activeVoiceProvider.id }
                                          : {}),
                                        voiceId: nextVoice
                                      })
                                    }}
                                  >
                                    {voiceOptions.map((voiceOpt) => (
                                      <option key={voiceOpt.id} value={voiceOpt.id}>
                                        {voiceOpt.name}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              </div>
                            </div>
                          )}
                        </>
                      )
                    })()}
                    </div>
                  </>
                )}

                {!providerOverridesBlocked && displayedSettings && (
                  <>
                    <div className="settings-divider" />
                    <div className="settings-section settings-dictation-section">
                      {(() => {
                      const configuredDictationProviders = dictationProviders.filter(
                        (p) => p.available
                      )
                      const activeDictationProvider =
                        (displayedSettings.dictationProvider
                          ? configuredDictationProviders.find(
                              (p) => p.id === displayedSettings.dictationProvider
                            )
                          : null) ??
                        configuredDictationProviders[0] ??
                        null
                      const dictationModels = activeDictationProvider?.models ?? []
                      const activeDictationModel = activeDictationProvider
                        ? displayedSettings.dictationModel &&
                          dictationModels.some((m) => m.id === displayedSettings.dictationModel)
                          ? displayedSettings.dictationModel
                          : activeDictationProvider.defaultModel
                        : ''

                      return (
                        <>
                          <div className="settings-row-between" style={{ flexWrap: 'nowrap' }}>
                            <div style={{ flex: '1 1 0', minWidth: 0 }}>
                              <div className="settings-card-title-row">
                                <strong>Dictation</strong>
                                {renderOverrideControls(
                                  ['dictationProvider', 'dictationModel'],
                                  'dictation'
                                )}
                              </div>
                              <p className="meta" style={{ margin: '0.15rem 0 0' }}>
                                Speech-to-text dictation in the chat composer. Live streaming with
                                OpenAI and Mistral; fast clip transcription with Google, Groq,
                                Fireworks, xAI, Together, OpenRouter, Hugging Face, Cloudflare,
                                Azure, Z.AI, and MiniMax.
                              </p>
                            </div>
                          </div>

                          {configuredDictationProviders.length === 0 ? (
                            <div className="settings-title-gen-callout" role="status">
                              <span className="meta">
                                Configure an API key for a transcription-capable provider to enable
                                dictation.
                              </span>
                              <ActionButton
                                icon="key"
                                className="secondary"
                                onClick={() => selectSettingsTab('providers')}
                              >
                                Configure providers
                              </ActionButton>
                            </div>
                          ) : (
                            <div className="settings-title-gen-fields">
                              <div
                                className="settings-form-grid"
                                style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}
                              >
                                <label>
                                  <span>Provider</span>
                                  <select
                                    aria-label="Dictation provider"
                                    value={activeDictationProvider?.id ?? ''}
                                    onChange={(e) => {
                                      const nextProviderId = e.target.value || null
                                      const nextProvider = nextProviderId
                                        ? configuredDictationProviders.find(
                                            (p) => p.id === nextProviderId
                                          ) ?? null
                                        : null
                                      void applyPiframeSettingPatch({
                                        dictationProvider: nextProvider?.id ?? null,
                                        dictationModel: nextProvider
                                          ? nextProvider.defaultModel
                                          : null
                                      })
                                    }}
                                  >
                                    {configuredDictationProviders.map((prov) => (
                                      <option key={prov.id} value={prov.id}>
                                        {prov.name}
                                        {prov.transport !== 'batch-audio' ? ' (Live)' : ''}
                                      </option>
                                    ))}
                                  </select>
                                </label>

                                <label>
                                  <span>Model</span>
                                  <select
                                    aria-label="Dictation model"
                                    value={activeDictationModel}
                                    disabled={
                                      !activeDictationProvider || dictationModels.length === 0
                                    }
                                    onChange={(e) => {
                                      const nextModel = e.target.value || null
                                      void applyPiframeSettingPatch({
                                        ...(activeDictationProvider
                                          ? { dictationProvider: activeDictationProvider.id }
                                          : {}),
                                        dictationModel: nextModel
                                      })
                                    }}
                                  >
                                    {dictationModels.map((model) => (
                                      <option key={model.id} value={model.id}>
                                        {model.name || model.id}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              </div>
                            </div>
                          )}
                        </>
                      )
                    })()}
                    </div>
                  </>
                )}

                <div className="settings-divider" />
                <div className="settings-section settings-chat-attachments-section">
                  <div className="settings-row-between" style={{ flexWrap: 'nowrap' }}>
                    <div style={{ flex: '1 1 0', minWidth: 0 }}>
                      <div className="settings-card-title-row">
                        <strong>Chat Attachments</strong>
                      </div>
                      <p className="meta" style={{ margin: '0.15rem 0 0' }}>
                        External files attached to chats are copied globally to{' '}
                        <code>~/.piframe/chat-attachments/</code>. Cleaning them up frees disk space
                        without touching project files or chat transcripts.
                      </p>
                      <p className="meta" style={{ margin: '0.35rem 0 0' }}>
                        {attachmentStats && attachmentStats.fileCount > 0
                          ? `${attachmentStats.fileCount} ${attachmentStats.fileCount === 1 ? 'file' : 'files'} across ${attachmentStats.sessionCount} ${attachmentStats.sessionCount === 1 ? 'session' : 'sessions'} · ${formatAttachmentBytes(attachmentStats.totalBytes)}`
                          : 'No stored chat attachments'}
                      </p>
                    </div>
                    <ActionButton
                      icon="trash"
                      className="secondary"
                      disabled={
                        cleaningAttachments ||
                        !attachmentStats ||
                        attachmentStats.fileCount === 0
                      }
                      onClick={() => setConfirmCleanAllAttachments(true)}
                    >
                      Clean up all
                    </ActionButton>
                  </div>
                </div>
              </div>
            )}

            {/* ==================== APPEARANCE TAB ==================== */}
            {tab === 'appearance' && (
              <div className="settings-section-stack">
                <div className="settings-section">
                  <div className="settings-card-title-row">
                    <strong>Theme</strong>
                    {renderOverrideControls(['theme'], 'theme')}
                  </div>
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
                        className={`theme-option${displayedTheme === opt.id ? ' active' : ''}`}
                        onClick={() => void applyPiframeThemeChange(opt.id)}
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

                {displayedSettings && (
                  <>
                    <div className="settings-divider" />
                    <div className="settings-section">
                      <div className="settings-row-between">
                        <div className="settings-card-title-row">
                          <strong>Text Size</strong>
                        {renderOverrideControls(['textScale'], 'text size')}
                      </div>
                      <div className="settings-text-size-control">
                        <Button
                          variant="secondary"
                          className="settings-text-size-btn"
                          aria-label="Decrease text size"
                          title="Decrease text size"
                          disabled={!canStepReadingScale(displayedSettings.textScale, -1)}
                          onClick={() => handleStepTextSize(-1)}
                        >
                          −
                        </Button>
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
                              setTextSizeDraft(formatReadingScale(displayedSettings.textScale))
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
                        <Button
                          variant="secondary"
                          className="settings-text-size-btn"
                          aria-label="Increase text size"
                          title="Increase text size"
                          disabled={!canStepReadingScale(displayedSettings.textScale, 1)}
                          onClick={() => handleStepTextSize(1)}
                        >
                          +
                        </Button>
                      </div>
                    </div>
                    </div>
                  </>
                )}

                {displayedSettings && (
                  <>
                    <div className="settings-divider" />
                    <div className="settings-section">
                      <div className="settings-row-between" style={{ flexWrap: 'nowrap' }}>
                        <div style={{ flex: '1 1 0', minWidth: 0 }}>
                          <div className="settings-card-title-row">
                            <strong>Show hidden files</strong>
                          {renderOverrideControls(['showHiddenFiles'], 'show hidden files')}
                        </div>
                        <p className="meta" style={{ margin: '0.15rem 0 0' }}>
                          Display files and folders starting with a dot (e.g. <code>.pi</code>,{' '}
                          <code>.gitignore</code>) in the file tree.
                        </p>
                      </div>
                      <Switch
                        checked={displayedSettings.showHiddenFiles}
                        aria-label="Show hidden files"
                        onCheckedChange={(checked) =>
                          void applyPiframeSettingPatch({ showHiddenFiles: checked })
                        }
                      />
                    </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* ==================== DICTIONARY TAB ==================== */}
            {tab === 'dictionary' && <DictionarySettingsTab />}

            {/* ==================== UPDATES TAB ==================== */}
            {tab === 'updates' && (
              <div className="settings-section-stack">
                {!appUpdate ? (
                  <p className="meta" style={{ margin: 0 }}>
                    Loading…
                  </p>
                ) : (
                  (() => {
                    const status = appUpdate.status
                    const busy =
                      status.state === 'checking' ||
                      status.state === 'downloading' ||
                      status.state === 'verifying'
                    const notesUrl = 'notesUrl' in status ? status.notesUrl : undefined
                    return (
                      <>
                        <div className="settings-section">
                          <div className="settings-row-between" style={{ flexWrap: 'nowrap' }}>
                            <div style={{ flex: '1 1 0', minWidth: 0 }}>
                              <strong>Check for updates automatically</strong>
                              <p className="meta" style={{ margin: '0.15rem 0 0' }}>
                                Periodically asks GitHub, where piframe is published, for the latest
                                version. While this is off, piframe never contacts GitHub on its own
                                — only when you press Check for updates.
                              </p>
                            </div>
                            <Switch
                              checked={appUpdate.automatic}
                              aria-label="Check for updates automatically"
                              onCheckedChange={(checked) =>
                                void window.piframe.app.setUpdateAutomatic(checked)
                              }
                            />
                          </div>
                        </div>

                        <div className="settings-divider" />

                        <div className="settings-section">
                          <p className="meta" style={{ margin: 0 }}>
                            This is piframe <code>v{appUpdate.currentVersion}</code>.
                            {appUpdate.checkedAt !== null &&
                              ` Last checked ${new Date(appUpdate.checkedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.`}
                          </p>

                          <div className="settings-update-status" role="status">
                            {status.state === 'current' && <p>You have the latest version.</p>}
                            {status.state === 'available' && (
                              <p>
                                <strong>piframe {status.version} is available</strong> ·{' '}
                                {formatDownloadSize(status.size)}
                                {notesUrl && (
                                  <>
                                    {' '}
                                    ·{' '}
                                    <a
                                      href={notesUrl}
                                      onClick={(e) => {
                                        e.preventDefault()
                                        void window.piframe.app.openExternal(notesUrl)
                                      }}
                                    >
                                      What’s new
                                    </a>
                                  </>
                                )}
                                {!status.installable && status.reason && (
                                  <span className="meta settings-update-reason">
                                    {status.reason}
                                  </span>
                                )}
                              </p>
                            )}
                            {status.state === 'blocked' && (
                              <p>
                                <strong>piframe {status.version} is waiting</strong>
                                {notesUrl && (
                                  <>
                                    {' '}
                                    ·{' '}
                                    <a
                                      href={notesUrl}
                                      onClick={(e) => {
                                        e.preventDefault()
                                        void window.piframe.app.openExternal(notesUrl)
                                      }}
                                    >
                                      What’s new
                                    </a>
                                  </>
                                )}
                                <span className="meta settings-update-reason">{status.reason}</span>
                              </p>
                            )}
                            {status.state === 'downloading' && (
                              <>
                                <p>Downloading piframe {status.version}…</p>
                                <progress
                                  className="settings-update-progress"
                                  value={status.received}
                                  max={status.total}
                                />
                              </>
                            )}
                            {status.state === 'verifying' && <p>Checking the download…</p>}
                            {status.state === 'ready' && (
                              <p>
                                <strong>piframe {status.version} is ready.</strong> It is installed
                                when piframe restarts.
                              </p>
                            )}
                            {status.state === 'error' && (
                              <p className="settings-update-error">{status.message}</p>
                            )}
                          </div>

                          <div className="settings-update-actions">
                            {(status.state === 'available' && status.installable) ||
                            status.state === 'blocked' ? (
                              <ActionButton
                                icon="refresh"
                                className="settings-update-install"
                                onClick={() => void window.piframe.app.installUpdate()}
                              >
                                Install and restart
                              </ActionButton>
                            ) : null}
                            {status.state === 'ready' && (
                              <ActionButton
                                icon="refresh"
                                className="settings-update-install"
                                onClick={() => void window.piframe.app.installUpdate()}
                              >
                                Restart to update
                              </ActionButton>
                            )}
                            {((status.state === 'available' && !status.installable) ||
                              (status.state === 'error' && status.version)) && (
                              <ActionButton
                                icon="download"
                                onClick={() =>
                                  void window.piframe.app.openExternal(appUpdate.downloadUrl)
                                }
                              >
                                Download piframe {status.version}
                              </ActionButton>
                            )}
                            <ActionButton
                              icon="refresh"
                              className="secondary settings-update-check"
                              disabled={busy || status.state === 'ready'}
                              onClick={() => void window.piframe.app.checkUpdate()}
                            >
                              {status.state === 'checking' ? 'Checking' : 'Check for updates'}
                            </ActionButton>
                          </div>
                        </div>
                      </>
                    )
                  })()
                )}
              </div>
            )}

            {/* ==================== ABOUT TAB ==================== */}
            {tab === 'about' && (() => {
              const displayVersion = (
                appUpdate?.currentVersion ??
                runtimeInfo?.appVersion ??
                PIFRAME_VERSION
              ).replace(/^v/, '')
              const repoUrl = runtimeInfo?.repositoryUrl || PIFRAME_REPOSITORY_URL
              const repoDisplay = repoUrl.replace(/^https?:\/\//, '')
              const loadedSummary = [
                formatResourceCount(envInfo?.loadedExtensionCount ?? 0, 'extension'),
                formatResourceCount(envInfo?.loadedSkillCount ?? 0, 'skill'),
                formatResourceCount(envInfo?.loadedPromptCount ?? 0, 'prompt'),
                formatResourceCount(commands.length, 'slash command')
              ].join(', ')

              return (
                <div className="settings-section-stack settings-about-stack">
                  <div className="settings-about-head">
                    <div className="settings-about-brand">
                      <PiframeLogo size={22} decorative />
                      <h3>piframe</h3>
                    </div>
                    <p className="settings-about-tagline">
                      Minimal local Electron workspace and extension platform powered by pi.
                    </p>
                  </div>

                  <dl className="settings-about-list">
                    <dt>App version</dt>
                    <dd>{displayVersion}</dd>

                    <dt>Pi SDK</dt>
                    <dd>{envInfo?.sdkVersion || 'embedded'}</dd>

                    {runtimeInfo?.electronVersion && (
                      <>
                        <dt>Electron</dt>
                        <dd>{runtimeInfo.electronVersion}</dd>
                      </>
                    )}

                    {runtimeInfo?.chromeVersion && (
                      <>
                        <dt>Chromium</dt>
                        <dd>{runtimeInfo.chromeVersion}</dd>
                      </>
                    )}

                    {runtimeInfo?.nodeVersion && (
                      <>
                        <dt>Node.js</dt>
                        <dd>{runtimeInfo.nodeVersion}</dd>
                      </>
                    )}

                    {runtimeInfo?.platform && (
                      <>
                        <dt>Operating system</dt>
                        <dd>{formatOperatingSystem(runtimeInfo.platform)}</dd>
                      </>
                    )}

                    {runtimeInfo?.arch && (
                      <>
                        <dt>Architecture</dt>
                        <dd>{runtimeInfo.arch}</dd>
                      </>
                    )}

                    <dt>Global agent dir</dt>
                    <dd className="settings-about-mono">{envInfo?.agentDir || '~/.pi/agent'}</dd>

                    {projectPath && (
                      <>
                        <dt>Active project</dt>
                        <dd className="settings-about-mono">{projectPath}</dd>
                      </>
                    )}

                    <dt>Loaded</dt>
                    <dd>{loadedSummary}</dd>

                    <dt>License</dt>
                    <dd>{runtimeInfo?.license || 'MIT'}</dd>

                    <dt>Repository</dt>
                    <dd>
                      <a
                        href={repoUrl}
                        className="settings-about-link"
                        onClick={(e) => {
                          e.preventDefault()
                          void window.piframe.app.openExternal(repoUrl)
                        }}
                      >
                        {repoDisplay}
                      </a>
                    </dd>
                  </dl>

                  {envInfo && envInfo.diagnostics.length > 0 && (
                    <>
                      <div className="settings-divider" />
                      <div className="settings-section">
                        <strong>Resource Diagnostics</strong>
                        <ul
                          style={{
                            margin: '0.4rem 0 0',
                            paddingLeft: '1.1rem',
                            fontSize: '0.82rem'
                          }}
                        >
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
                    </>
                  )}
                </div>
              )
            })()}

            {/* ==================== EXTENSION SETTINGS TAB ==================== */}
            {activeExtensionTab && activeExtensionTabContext && (
              <ExtensionMount
                key={activeExtensionTab.tabKey}
                entryUrl={activeExtensionTab.entryUrl}
                label={activeExtensionTab.label}
                context={activeExtensionTabContext}
                mountKey={`${activeExtensionTab.tabKey}:${projectPath ?? ''}:${envInfo?.trust.state ?? ''}`}
                className="settings-extension-mount"
                moduleLoader={moduleLoader}
              />
            )}
          </div>
        </div>
      </div>
      {confirmCleanAllAttachments && (
        <ConfirmDialog
          request={{
            title: 'Clean up all chat attachments?',
            detail:
              'All copied external files attached across every chat session will be permanently removed from disk. Project files and chat transcripts will not be affected.',
            confirmLabel: 'Clean up all',
            cancelLabel: 'Cancel',
            danger: true
          }}
          onResult={(confirmed) => {
            setConfirmCleanAllAttachments(false)
            if (confirmed) void handleConfirmCleanAllAttachments()
          }}
        />
      )}
    </div>
  )

  return createPortal(modal, document.body)
}
