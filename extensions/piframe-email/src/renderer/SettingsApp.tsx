import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  Disclosure,
  Field,
  Input,
  LoadingState,
  Select,
  SettingsHeader,
  SettingsScopeSwitch,
  SettingsSection,
  SettingsStack,
  SettingsToggleRow,
  Switch,
  Textarea
} from '@piframe/ui/react'
import { formatRelativeTimestamp } from '../shared/email-utils'
import {
  ACCOUNT_COLORS,
  EVENT_EMAIL_CHANGED,
  EVENT_EMAIL_SYNC_STATUS,
  type CustomEmailMcpToolMapping,
  type DiscoveredToolkitInfo,
  type EmailAccountSyncBinding,
  type EmailAccountView,
  type EmailProbeResult,
  type EmailSnapshot,
  type EmailSyncLogEntry,
  type EmailSyncState,
  type EmailSyncStatusSnapshot,
  type EmailUiSettings,
  type ExtensionMcpServerSummary,
  type McpEmailPresetId,
  type McpEmailPresetSetting,
  type SettingsTabExtensionContext
} from '../shared/types'

const CUSTOM_TOOL_FIELDS = [
  ['listMessages', 'List messages tool'],
  ['searchMessages', 'Search messages tool'],
  ['getMessage', 'Get message tool'],
  ['sendEmail', 'Send email tool'],
  ['replyEmail', 'Reply email tool'],
  ['modifyMessage', 'Modify message tool'],
  ['moveMessage', 'Move message tool'],
  ['trashMessage', 'Trash (soft delete) tool'],
  ['getProfile', 'Get profile tool']
] as const

type CustomToolFieldKey = (typeof CUSTOM_TOOL_FIELDS)[number][0]

const VALID_PRESETS = new Set<McpEmailPresetSetting>([
  'auto',
  'composio-gmail',
  'composio-outlook',
  'composio-tool-router',
  'custom'
])

const VALID_DEFAULT_VIEWS = new Set<EmailUiSettings['defaultView']>([
  'inbox',
  'unread',
  'starred',
  'sent',
  'drafts',
  'archive'
])

function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url || typeof url !== 'string') return false
  const trimmed = url.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

function normalizePreset(value: unknown): McpEmailPresetSetting {
  if (typeof value === 'string' && VALID_PRESETS.has(value as McpEmailPresetSetting)) {
    return value as McpEmailPresetSetting
  }
  return 'auto'
}

function normalizeAccountBindings(value: unknown): EmailAccountSyncBinding[] {
  if (!Array.isArray(value)) return []
  const bindings: EmailAccountSyncBinding[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    if (typeof rec.accountId !== 'string' || !rec.accountId.trim()) continue
    const serverName = typeof rec.serverName === 'string' ? rec.serverName.trim() : ''
    const customTools =
      rec.customTools && typeof rec.customTools === 'object' && !Array.isArray(rec.customTools)
        ? (rec.customTools as CustomEmailMcpToolMapping)
        : undefined
    bindings.push({
      accountId: rec.accountId.trim(),
      enabled: rec.enabled === true,
      serverName,
      preset: normalizePreset(rec.preset),
      ...(typeof rec.toolkit === 'string' && rec.toolkit.trim()
        ? { toolkit: rec.toolkit.trim().toLowerCase() }
        : {}),
      ...(typeof rec.connectedAccountId === 'string' && rec.connectedAccountId.trim()
        ? { connectedAccountId: rec.connectedAccountId.trim() }
        : {}),
      ...(customTools ? { customTools } : {})
    })
  }
  return bindings
}

function cleanCustomTools(mapping: CustomEmailMcpToolMapping): CustomEmailMcpToolMapping | undefined {
  const result: CustomEmailMcpToolMapping = {}
  let hasAny = false
  for (const [key] of CUSTOM_TOOL_FIELDS) {
    const raw = mapping[key]
    if (typeof raw === 'string' && raw.trim()) {
      result[key] = raw.trim()
      hasAny = true
    }
  }
  if (mapping.argMap && typeof mapping.argMap === 'object') {
    result.argMap = mapping.argMap
    hasAny = true
  }
  return hasAny ? result : undefined
}

function formatSyncStateTone(
  state: EmailSyncState | undefined
): 'neutral' | 'ok' | 'warn' | 'err' | 'accent' {
  switch (state) {
    case 'idle':
      return 'ok'
    case 'syncing':
      return 'accent'
    case 'auth_required':
      return 'warn'
    case 'error':
      return 'err'
    case 'disabled':
    default:
      return 'neutral'
  }
}

function formatSyncStateLabel(state: EmailSyncState | undefined): string {
  switch (state) {
    case 'idle':
      return 'Synced'
    case 'syncing':
      return 'Syncing…'
    case 'auth_required':
      return 'Auth required'
    case 'error':
      return 'Error'
    case 'disabled':
    default:
      return 'Disabled'
  }
}

function humanizeSlug(slug: string): string {
  const words = slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
  return words.length > 0 ? words.join(' ') : slug
}

function getProjectOnlyHint(projectPath: string | null, projectTrusted: boolean): string {
  if (!projectPath) {
    return 'Email sync enablement and connected accounts are project-only. Open a trusted project to configure them.'
  }
  if (!projectTrusted) {
    return 'Trust this project in Settings → Extensions before enabling email sync or adding connected accounts.'
  }
  return 'Email sync enablement and connected accounts are project-only. Switch to This Project to configure them.'
}

function resolveBindingPreset(
  selectedPreset: McpEmailPresetSetting,
  detectedPreset: McpEmailPresetId | null | undefined,
  fromDiscoveredToolkit: boolean
): McpEmailPresetSetting {
  if (selectedPreset === 'custom') return 'custom'
  if (fromDiscoveredToolkit) {
    return detectedPreset === 'composio-tool-router' || selectedPreset === 'composio-tool-router'
      ? 'composio-tool-router'
      : selectedPreset !== 'auto'
        ? selectedPreset
        : (detectedPreset ?? 'auto')
  }
  if (selectedPreset !== 'auto') return selectedPreset
  return detectedPreset ?? 'auto'
}

export function SettingsApp({ ctx }: { ctx: SettingsTabExtensionContext }): JSX.Element {
  const canUseProjectScope = Boolean(ctx.projectPath && ctx.projectTrusted)
  const [scope, setScope] = useState<'project' | 'user'>(() =>
    canUseProjectScope ? 'project' : 'user'
  )
  const isProjectScopeActive = canUseProjectScope && scope === 'project'

  const mountedRef = useRef(true)
  const settingsSeqRef = useRef(0)
  const runtimeSeqRef = useRef(0)
  const syncStatusVersionRef = useRef(0)
  const syncLogsVersionRef = useRef(0)
  const bindingMutationInFlightRef = useRef(false)

  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  // Static discovery data (never auto-probes MCP servers on open!)
  const [mcpServers, setMcpServers] = useState<ExtensionMcpServerSummary[]>([])
  const [accounts, setAccounts] = useState<EmailAccountView[]>([])
  const accountsRef = useRef<EmailAccountView[]>([])
  accountsRef.current = accounts
  const [syncStatus, setSyncStatus] = useState<EmailSyncStatusSnapshot | null>(null)
  const [syncLogs, setSyncLogs] = useState<EmailSyncLogEntry[]>([])

  // Project-only sync settings (`'project'` scope strictly)
  const [syncEnabled, setSyncEnabled] = useState(false)
  const [syncAccounts, setSyncAccounts] = useState<EmailAccountSyncBinding[]>([])
  const syncAccountsRef = useRef<EmailAccountSyncBinding[]>([])
  syncAccountsRef.current = syncAccounts

  // Add Account form state
  const [addServerName, setAddServerName] = useState('')
  const [addPreset, setAddPreset] = useState<McpEmailPresetSetting>('auto')
  const [addDisplayName, setAddDisplayName] = useState('')
  const [addToolkit, setAddToolkit] = useState('')
  const [addConnectedAccountId, setAddConnectedAccountId] = useState('')
  const [addCustomTools, setAddCustomTools] = useState<CustomEmailMcpToolMapping>({})
  const [probing, setProbing] = useState(false)
  const [probeResult, setProbeResult] = useState<EmailProbeResult | null>(null)
  const [addingAccountKey, setAddingAccountKey] = useState<string | null>(null)

  // Per-account on-demand test state, inline rename, & removal confirmation
  const [testingAccountId, setTestingAccountId] = useState<string | null>(null)
  const [accountProbeResults, setAccountProbeResults] = useState<Record<string, EmailProbeResult>>(
    {}
  )
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null)
  const [editingAccountName, setEditingAccountName] = useState('')
  const [renamingAccountId, setRenamingAccountId] = useState<string | null>(null)
  const [pendingRemoveAccount, setPendingRemoveAccount] = useState<EmailAccountView | null>(null)

  // Inheritable sync behavior settings
  const [pollIntervalSeconds, setPollIntervalSeconds] = useState('120')
  const [autoPushOnChange, setAutoPushOnChange] = useState(true)
  const [lookbackDays, setLookbackDays] = useState('30')
  const [maxMessagesPerAccount, setMaxMessagesPerAccount] = useState('100')
  const [syncingNow, setSyncingNow] = useState(false)

  // Inheritable reading & compose UI preferences
  const [defaultView, setDefaultView] = useState<EmailUiSettings['defaultView']>('inbox')
  const [density, setDensity] = useState<EmailUiSettings['density']>('comfortable')
  const [readingPaneLayout, setReadingPaneLayout] =
    useState<EmailUiSettings['readingPaneLayout']>('right')
  const [blockRemoteImages, setBlockRemoteImages] = useState(true)
  const [markReadOnOpen, setMarkReadOnOpen] = useState(true)
  const [defaultSignature, setDefaultSignature] = useState('')

  const loadedValuesRef = useRef({
    pollIntervalSeconds: 120,
    lookbackDays: 30,
    maxMessagesPerAccount: 100,
    defaultSignature: ''
  })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadSettings = useCallback(async (): Promise<void> => {
    const seq = ++settingsSeqRef.current
    try {
      const readScope = isProjectScopeActive ? 'effective' : 'user'
      const [all, projectEnabled, projectAccounts] = await Promise.all([
        ctx.settings.getAll(readScope),
        canUseProjectScope
          ? ctx.settings.get<unknown>('sync.enabled', 'project')
          : Promise.resolve(false),
        canUseProjectScope
          ? ctx.settings.get<unknown>('sync.accounts', 'project')
          : Promise.resolve([])
      ])
      if (!mountedRef.current || seq !== settingsSeqRef.current) return

      setSyncEnabled(canUseProjectScope ? projectEnabled === true : false)
      const normalizedBindings = canUseProjectScope
        ? normalizeAccountBindings(projectAccounts)
        : []
      syncAccountsRef.current = normalizedBindings
      setSyncAccounts(normalizedBindings)

      const loadedPoll =
        typeof all['sync.pollIntervalSeconds'] === 'number' &&
        Number.isFinite(all['sync.pollIntervalSeconds']) &&
        all['sync.pollIntervalSeconds'] >= 0
          ? all['sync.pollIntervalSeconds']
          : 120
      const loadedLookback =
        typeof all['sync.lookbackDays'] === 'number' &&
        Number.isFinite(all['sync.lookbackDays']) &&
        all['sync.lookbackDays'] >= 0
          ? all['sync.lookbackDays']
          : 30
      const loadedMaxMessages =
        typeof all['sync.maxMessagesPerAccount'] === 'number' &&
        Number.isFinite(all['sync.maxMessagesPerAccount']) &&
        all['sync.maxMessagesPerAccount'] > 0
          ? Math.floor(all['sync.maxMessagesPerAccount'])
          : 100
      const loadedSignature =
        typeof all['ui.defaultSignature'] === 'string' ? all['ui.defaultSignature'] : ''

      loadedValuesRef.current = {
        pollIntervalSeconds: loadedPoll,
        lookbackDays: loadedLookback,
        maxMessagesPerAccount: loadedMaxMessages,
        defaultSignature: loadedSignature
      }

      setPollIntervalSeconds(String(loadedPoll))
      setAutoPushOnChange(
        typeof all['sync.autoPushOnChange'] === 'boolean' ? all['sync.autoPushOnChange'] : true
      )
      setLookbackDays(String(loadedLookback))
      setMaxMessagesPerAccount(String(loadedMaxMessages))

      const rawView = all['ui.defaultView']
      setDefaultView(
        typeof rawView === 'string' && VALID_DEFAULT_VIEWS.has(rawView as EmailUiSettings['defaultView'])
          ? (rawView as EmailUiSettings['defaultView'])
          : 'inbox'
      )
      setDensity(all['ui.density'] === 'compact' ? 'compact' : 'comfortable')
      setReadingPaneLayout(all['ui.readingPaneLayout'] === 'bottom' ? 'bottom' : 'right')
      setBlockRemoteImages(all['ui.blockRemoteImages'] !== false)
      setMarkReadOnOpen(all['ui.markReadOnOpen'] !== false)
      setDefaultSignature(loadedSignature)
    } catch (err: unknown) {
      if (!mountedRef.current || seq !== settingsSeqRef.current) return
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current && seq === settingsSeqRef.current) {
        setLoaded(true)
      }
    }
  }, [canUseProjectScope, ctx.settings, isProjectScopeActive])

  const loadStaticRuntimeData = useCallback(async (): Promise<void> => {
    const seq = ++runtimeSeqRef.current
    const statusVersionAtStart = syncStatusVersionRef.current
    const logsVersionAtStart = syncLogsVersionRef.current
    try {
      const [servers, snapshot, status, logs] = await Promise.all([
        ctx.rpc.call<ExtensionMcpServerSummary[]>('email.listMcpServers'),
        ctx.rpc.call<EmailSnapshot | null>('email.getSnapshot', {}),
        ctx.rpc.call<EmailSyncStatusSnapshot | null>('email.getSyncStatus'),
        ctx.rpc.call<EmailSyncLogEntry[] | null>('email.getSyncLogs')
      ])
      if (!mountedRef.current || seq !== runtimeSeqRef.current) return

      setMcpServers(Array.isArray(servers) ? servers : [])
      if (snapshot?.accounts) {
        accountsRef.current = snapshot.accounts
        setAccounts(snapshot.accounts)
      }
      if (syncStatusVersionRef.current === statusVersionAtStart) {
        setSyncStatus(status ?? snapshot?.syncStatus ?? null)
      }
      if (syncLogsVersionRef.current === logsVersionAtStart) {
        setSyncLogs(Array.isArray(logs) ? logs : [])
      }
    } catch (err: unknown) {
      if (!mountedRef.current || seq !== runtimeSeqRef.current) return
      setErrorMsg(err instanceof Error ? err.message : String(err))
    }
  }, [ctx.rpc])

  useEffect(() => {
    void loadSettings()
  }, [loadSettings])

  useEffect(() => {
    void loadStaticRuntimeData()
    const offSettings = ctx.settings.onChange?.(() => {
      void loadSettings()
    })
    const offRpcEvent = ctx.rpc.onEvent?.((evt) => {
      if (evt.event === EVENT_EMAIL_SYNC_STATUS && evt.payload && typeof evt.payload === 'object') {
        syncStatusVersionRef.current += 1
        setSyncStatus(evt.payload as EmailSyncStatusSnapshot)
        return
      }
      if (evt.event === EVENT_EMAIL_CHANGED) {
        void loadStaticRuntimeData()
      }
    })
    return () => {
      offSettings?.()
      offRpcEvent?.()
    }
  }, [ctx.rpc, ctx.settings, loadSettings, loadStaticRuntimeData])

  const writeInheritable = async (key: string, value: unknown): Promise<void> => {
    const targetScope: 'project' | 'user' = isProjectScopeActive ? 'project' : 'user'
    setSaving(true)
    setErrorMsg(null)
    try {
      await ctx.settings.set(key, value, targetScope)
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const writeProjectOnly = async (
    key: 'sync.enabled' | 'sync.accounts',
    value: unknown
  ): Promise<boolean> => {
    if (!isProjectScopeActive) return false
    setSaving(true)
    setErrorMsg(null)
    try {
      await ctx.settings.set(key, value, 'project')
      return true
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const handleProbeAddForm = async (): Promise<void> => {
    if (!isProjectScopeActive) return
    const serverName = addServerName.trim()
    if (!serverName) {
      setErrorMsg('Select an MCP server before testing.')
      return
    }
    setProbing(true)
    setErrorMsg(null)
    const customMapping = addPreset === 'custom' ? cleanCustomTools(addCustomTools) : undefined
    try {
      const result = await ctx.rpc.call<EmailProbeResult>('email.probeSync', {
        serverName,
        preset: addPreset,
        ...(addToolkit.trim() ? { toolkit: addToolkit.trim().toLowerCase() } : {}),
        ...(addConnectedAccountId.trim()
          ? { connectedAccountId: addConnectedAccountId.trim() }
          : {}),
        ...(customMapping ? { customTools: customMapping } : {})
      })
      if (mountedRef.current) {
        setProbeResult(result)
      }
    } catch (err: unknown) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (mountedRef.current) setProbing(false)
    }
  }

  const createAndBindAccount = async (input: {
    key: string
    name: string
    email: string
    serverName: string
    preset: McpEmailPresetSetting
    toolkit?: string
    connectedAccountId?: string
    customTools?: CustomEmailMcpToolMapping
  }): Promise<void> => {
    if (!isProjectScopeActive || bindingMutationInFlightRef.current) return
    if (!input.serverName.trim()) {
      setErrorMsg('Select an MCP server before adding an account.')
      return
    }

    bindingMutationInFlightRef.current = true
    setAddingAccountKey(input.key)
    setErrorMsg(null)
    let createdId: string | null = null
    try {
      const color = ACCOUNT_COLORS[accountsRef.current.length % ACCOUNT_COLORS.length]
      const created = await ctx.rpc.call<EmailAccountView>('email.createAccount', {
        name: input.name.trim() || input.serverName.trim(),
        ...(input.email.trim() ? { email: input.email.trim() } : {}),
        color
      })
      createdId = created.id

      const binding: EmailAccountSyncBinding = {
        accountId: created.id,
        enabled: true,
        serverName: input.serverName.trim(),
        preset: input.preset,
        ...(input.toolkit?.trim() ? { toolkit: input.toolkit.trim().toLowerCase() } : {}),
        ...(input.connectedAccountId?.trim()
          ? { connectedAccountId: input.connectedAccountId.trim() }
          : {}),
        ...(input.preset === 'custom' && input.customTools
          ? { customTools: input.customTools }
          : {})
      }

      const nextBindings = [
        ...syncAccountsRef.current.filter((entry) => entry.accountId !== created.id),
        binding
      ]
      const saved = await writeProjectOnly('sync.accounts', nextBindings)
      if (!saved) {
        try {
          await ctx.rpc.call('email.removeAccount', { id: created.id })
        } catch {
          // Best-effort cleanup if binding save fails.
        }
        return
      }
      syncAccountsRef.current = nextBindings
      setSyncAccounts(nextBindings)
      setAddDisplayName('')
      await loadStaticRuntimeData()
    } catch (err: unknown) {
      if (createdId) {
        try {
          await ctx.rpc.call('email.removeAccount', { id: createdId })
        } catch {
          // Best-effort rollback.
        }
      }
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err))
      }
    } finally {
      bindingMutationInFlightRef.current = false
      if (mountedRef.current) setAddingAccountKey(null)
    }
  }

  const handleAddDiscoveredToolkit = async (tk: DiscoveredToolkitInfo): Promise<void> => {
    const serverName = probeResult?.serverName || addServerName.trim()
    const toolkit = tk.toolkit.trim().toLowerCase()
    const displayName =
      addDisplayName.trim() ||
      tk.displayName?.trim() ||
      (tk.email ? tk.email.trim() : humanizeSlug(toolkit))
    const bindingPreset = resolveBindingPreset(addPreset, probeResult?.detectedPreset, true)

    await createAndBindAccount({
      key: `tk:${toolkit}`,
      name: displayName,
      email: tk.email?.trim() ?? '',
      serverName,
      preset: bindingPreset,
      toolkit,
      ...(addConnectedAccountId.trim()
        ? { connectedAccountId: addConnectedAccountId.trim() }
        : {})
    })
  }

  const handleAddDirectAccount = async (): Promise<void> => {
    const serverName = probeResult?.serverName || addServerName.trim()
    const toolkit = addToolkit.trim().toLowerCase() || probeResult?.toolkit?.trim().toLowerCase()
    const email = probeResult?.profileEmail?.trim() ?? ''
    const name =
      addDisplayName.trim() ||
      probeResult?.profileName?.trim() ||
      email ||
      (toolkit ? humanizeSlug(toolkit) : serverName)
    const bindingPreset = resolveBindingPreset(addPreset, probeResult?.detectedPreset, false)
    const customMapping = bindingPreset === 'custom' ? cleanCustomTools(addCustomTools) : undefined

    await createAndBindAccount({
      key: 'direct',
      name,
      email,
      serverName,
      preset: bindingPreset,
      ...(toolkit ? { toolkit } : {}),
      ...(addConnectedAccountId.trim()
        ? { connectedAccountId: addConnectedAccountId.trim() }
        : {}),
      ...(customMapping ? { customTools: customMapping } : {})
    })
  }

  const startRenameAccount = (account: EmailAccountView): void => {
    if (!isProjectScopeActive) return
    setEditingAccountId(account.id)
    setEditingAccountName(account.name || '')
    setErrorMsg(null)
  }

  const cancelRenameAccount = (): void => {
    setEditingAccountId(null)
    setEditingAccountName('')
  }

  const handleSaveRenameAccount = async (account: EmailAccountView): Promise<void> => {
    if (!isProjectScopeActive || renamingAccountId !== null) return
    const trimmed = editingAccountName.trim()
    if (!trimmed) {
      setErrorMsg('Account name cannot be empty.')
      return
    }
    if (trimmed === account.name) {
      cancelRenameAccount()
      return
    }
    setRenamingAccountId(account.id)
    setErrorMsg(null)
    try {
      const updated = await ctx.rpc.call<EmailAccountView>('email.updateAccount', {
        id: account.id,
        name: trimmed
      })
      if (mountedRef.current) {
        setAccounts((prev) =>
          prev.map((acc) => (acc.id === account.id ? { ...acc, name: updated?.name ?? trimmed } : acc))
        )
        cancelRenameAccount()
      }
    } catch (err: unknown) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (mountedRef.current) setRenamingAccountId(null)
    }
  }

  const handleToggleAccountEnabled = async (
    account: EmailAccountView,
    enabled: boolean
  ): Promise<void> => {
    if (!isProjectScopeActive || bindingMutationInFlightRef.current) return
    const existing = syncAccountsRef.current.find((b) => b.accountId === account.id) ?? account.binding
    if (!existing || !existing.serverName) return
    const nextBindings = syncAccountsRef.current.some((b) => b.accountId === account.id)
      ? syncAccountsRef.current.map((b) => (b.accountId === account.id ? { ...b, enabled } : b))
      : [...syncAccountsRef.current, { ...existing, enabled }]

    bindingMutationInFlightRef.current = true
    try {
      const saved = await writeProjectOnly('sync.accounts', nextBindings)
      if (saved) {
        syncAccountsRef.current = nextBindings
        setSyncAccounts(nextBindings)
      }
    } finally {
      bindingMutationInFlightRef.current = false
    }
  }

  const handleTestAccount = async (account: EmailAccountView): Promise<void> => {
    const binding = syncAccountsRef.current.find((b) => b.accountId === account.id) ?? account.binding
    if (!binding?.serverName) {
      setErrorMsg(`No MCP server is bound to "${account.name}".`)
      return
    }
    setTestingAccountId(account.id)
    setErrorMsg(null)
    try {
      const result = await ctx.rpc.call<EmailProbeResult>('email.probeSync', {
        serverName: binding.serverName,
        preset: binding.preset,
        ...(binding.toolkit ? { toolkit: binding.toolkit } : {}),
        ...(binding.connectedAccountId
          ? { connectedAccountId: binding.connectedAccountId }
          : {}),
        ...(binding.preset === 'custom' && binding.customTools
          ? { customTools: binding.customTools }
          : {})
      })
      if (mountedRef.current) {
        setAccountProbeResults((prev) => ({ ...prev, [account.id]: result }))
      }
    } catch (err: unknown) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (mountedRef.current) setTestingAccountId(null)
    }
  }

  const handleConfirmRemoveAccount = async (confirmed: boolean): Promise<void> => {
    const target = pendingRemoveAccount
    setPendingRemoveAccount(null)
    if (!confirmed || !target || !isProjectScopeActive || bindingMutationInFlightRef.current) return

    bindingMutationInFlightRef.current = true
    setSaving(true)
    setErrorMsg(null)
    try {
      await ctx.rpc.call('email.removeAccount', { id: target.id })
      setAccountProbeResults((prev) => {
        if (!(target.id in prev)) return prev
        const next = { ...prev }
        delete next[target.id]
        return next
      })
      const nextBindings = syncAccountsRef.current.filter((b) => b.accountId !== target.id)
      syncAccountsRef.current = nextBindings
      setSyncAccounts(nextBindings)
      setAddDisplayName('')
      await loadStaticRuntimeData()
    } catch (err: unknown) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err))
      }
    } finally {
      bindingMutationInFlightRef.current = false
      if (mountedRef.current) setSaving(false)
    }
  }

  const handleSyncNow = async (): Promise<void> => {
    if (!isProjectScopeActive || !syncEnabled) return
    setSyncingNow(true)
    setErrorMsg(null)
    try {
      const status = await ctx.rpc.call<EmailSyncStatusSnapshot>('email.syncNow')
      if (!mountedRef.current) return
      syncStatusVersionRef.current += 1
      setSyncStatus(status)
      const logsVersionAtStart = syncLogsVersionRef.current
      const logs = await ctx.rpc.call<EmailSyncLogEntry[]>('email.getSyncLogs')
      if (mountedRef.current && syncLogsVersionRef.current === logsVersionAtStart) {
        syncLogsVersionRef.current += 1
        setSyncLogs(Array.isArray(logs) ? logs : [])
      }
    } catch (err: unknown) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (mountedRef.current) setSyncingNow(false)
    }
  }

  const handleClearLogs = async (): Promise<void> => {
    try {
      await ctx.rpc.call('email.clearSyncLogs')
      syncLogsVersionRef.current += 1
      if (mountedRef.current) setSyncLogs([])
    } catch (err: unknown) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err))
      }
    }
  }

  if (!loaded) {
    return <LoadingState label="Loading Email settings…" />
  }

  const projectOnlyHint = getProjectOnlyHint(ctx.projectPath, ctx.projectTrusted)
  const discoveredToolkits = probeResult?.discoveredToolkits ?? []
  const bindingByAccountId = new Map(syncAccounts.map((b) => [b.accountId, b]))
  const isBindingBusy = saving || addingAccountKey !== null

  return (
    <div className="mail-settings">
      <SettingsStack>
        <SettingsHeader
          title="Email"
          lead="Connect project-scoped email accounts via your Pi MCP servers and configure reading and compose preferences."
          actions={
            <SettingsScopeSwitch
              value={scope}
              projectDisabled={!canUseProjectScope}
              onChange={setScope}
            />
          }
        />

        {errorMsg && (
          <Banner tone="err" onDismiss={() => setErrorMsg(null)}>
            {errorMsg}
          </Banner>
        )}

        <SettingsSection>
          <h4>Accounts &amp; Sync</h4>
          {!isProjectScopeActive && <Banner tone="info">{projectOnlyHint}</Banner>}

          <SettingsToggleRow
            title="Enable email sync"
            description={
              isProjectScopeActive
                ? 'Sync this project’s enabled email accounts using your existing Pi MCP logins.'
                : projectOnlyHint
            }
            ariaLabel="Enable email sync"
            checked={isProjectScopeActive ? syncEnabled : false}
            disabled={saving || !isProjectScopeActive}
            onCheckedChange={(checked) => {
              setSyncEnabled(checked)
              void writeProjectOnly('sync.enabled', checked)
            }}
          />

          <div className="mail-link-table">
            {accounts.length === 0 ? (
              <div className="mail-empty-inline">
                No email accounts configured in this project yet. Add one below using an MCP server.
              </div>
            ) : (
              accounts.map((account) => {
                const binding = bindingByAccountId.get(account.id) ?? account.binding
                const status = syncStatus?.accounts[account.id] ?? account.syncStatus
                const probe = accountProbeResults[account.id]
                const authUrl = isSafeHttpUrl(status?.connectUrl)
                  ? status.connectUrl.trim()
                  : isSafeHttpUrl(probe?.connectUrl)
                    ? probe.connectUrl.trim()
                    : null
                const presetLabel =
                  account.resolvedPreset ??
                  (binding && binding.preset !== 'auto' ? binding.preset : null) ??
                  status?.resolvedPreset ??
                  'auto'
                const toolkitLabel = binding?.toolkit ?? status?.toolkit ?? null
                const displayName = account.name || account.email || account.id

                return (
                  <div key={account.id} className="mail-account-card">
                    <div className="mail-popover-account-head">
                      <div className="mail-thread-sender-wrap">
                        <span
                          className="mail-thread-account-dot"
                          style={{ backgroundColor: account.color }}
                          aria-hidden="true"
                        />
                        <div className="mail-nav-text">
                          {editingAccountId === account.id ? (
                            <form
                              className="mail-rename-row"
                              onSubmit={(e) => {
                                e.preventDefault()
                                void handleSaveRenameAccount(account)
                              }}
                            >
                              <Input
                                aria-label="Rename connection"
                                value={editingAccountName}
                                disabled={renamingAccountId === account.id}
                                autoFocus
                                onChange={(e) => setEditingAccountName(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Escape') {
                                    e.preventDefault()
                                    cancelRenameAccount()
                                  }
                                }}
                              />
                              <Button
                                type="submit"
                                variant="primary"
                                size="sm"
                                disabled={
                                  renamingAccountId === account.id || !editingAccountName.trim()
                                }
                              >
                                {renamingAccountId === account.id ? 'Saving…' : 'Save'}
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={renamingAccountId === account.id}
                                onClick={cancelRenameAccount}
                              >
                                Cancel
                              </Button>
                            </form>
                          ) : (
                            <span className="mail-link-remote-name">{displayName}</span>
                          )}
                          {account.email && (
                            <span className="mail-link-remote-id">{account.email}</span>
                          )}
                        </div>
                      </div>
                      <div className="mail-settings-actions">
                        <Badge tone={formatSyncStateTone(status?.state)}>
                          {formatSyncStateLabel(status?.state)}
                        </Badge>
                        <Switch
                          checked={binding?.enabled === true}
                          disabled={!isProjectScopeActive || isBindingBusy || !binding?.serverName}
                          aria-label={`Enable ${displayName}`}
                          onCheckedChange={(checked) => {
                            void handleToggleAccountEnabled(account, checked)
                          }}
                        />
                      </div>
                    </div>

                    <div className="mail-settings-actions">
                      {binding?.serverName && <Badge>{binding.serverName}</Badge>}
                      <Badge>{presetLabel}</Badge>
                      {toolkitLabel && <Badge>{toolkitLabel}</Badge>}
                      {status?.lastSyncedAt && (
                        <span className="mail-log-time">
                          Last sync {formatRelativeTimestamp(status.lastSyncedAt)}
                        </span>
                      )}
                      {status && status.pendingOutboxCount > 0 && (
                        <Badge tone="warn">{status.pendingOutboxCount} pending</Badge>
                      )}
                    </div>

                    {status?.lastError && (
                      <div className="mail-inline-hint">{status.lastError}</div>
                    )}

                    {probe && (
                      <Banner
                        tone={probe.ok ? 'ok' : probe.needsAuth ? 'warn' : 'err'}
                      >
                        {probe.ok
                          ? `Connected to ${probe.serverName} (${probe.detectedPreset ?? 'custom'}, ${probe.toolCount} tools).`
                          : probe.error ?? 'Connection test failed.'}
                      </Banner>
                    )}

                    <div className="mail-settings-actions">
                      <Button
                        variant="secondary"
                        size="sm"
                        icon="connect"
                        disabled={!isProjectScopeActive || !binding?.serverName || testingAccountId === account.id}
                        aria-label={`Test ${displayName}`}
                        onClick={() => void handleTestAccount(account)}
                      >
                        {testingAccountId === account.id ? 'Testing…' : 'Test'}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon="edit"
                        disabled={
                          !isProjectScopeActive ||
                          isBindingBusy ||
                          renamingAccountId === account.id
                        }
                        aria-label={`Rename ${displayName}`}
                        onClick={() => startRenameAccount(account)}
                      >
                        Rename
                      </Button>
                      {authUrl && (
                        <a
                          className="mail-connect-link"
                          href={authUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Authorize
                        </a>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        icon="trash"
                        className="mail-btn-danger-ghost"
                        disabled={!isProjectScopeActive || isBindingBusy}
                        aria-label={`Remove ${displayName}`}
                        onClick={() => setPendingRemoveAccount(account)}
                      >
                        Remove
                      </Button>
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </SettingsSection>

        <SettingsSection>
          <h4>Add Account</h4>
          <div className="mail-settings-grid">
            <Field label="MCP Server">
              <Select
                aria-label="MCP Server"
                disabled={!isProjectScopeActive}
                value={addServerName}
                onChange={(e) => {
                  setAddServerName(e.target.value)
                  setProbeResult(null)
                }}
              >
                <option value="">Select server…</option>
                {mcpServers.map((srv) => (
                  <option key={`${srv.scope}:${srv.name}`} value={srv.name}>
                    {srv.name} ({srv.scope}, {srv.transport})
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="Preset">
              <Select
                aria-label="Preset"
                disabled={!isProjectScopeActive}
                value={addPreset}
                onChange={(e) => {
                  setAddPreset(e.target.value as McpEmailPresetSetting)
                  setProbeResult(null)
                }}
              >
                <option value="auto">Auto-detect</option>
                <option value="composio-gmail">Composio Gmail</option>
                <option value="composio-outlook">Composio Outlook</option>
                <option value="composio-tool-router">Composio Tool Router</option>
                <option value="custom">Custom MCP</option>
              </Select>
            </Field>

            <Field label="Display name (optional)">
              <Input
                aria-label="Account name"
                disabled={!isProjectScopeActive}
                placeholder="e.g. Personal, Work"
                value={addDisplayName}
                onChange={(e) => setAddDisplayName(e.target.value)}
              />
            </Field>

            <Field label="Toolkit slug (optional)">
              <Input
                aria-label="Toolkit slug"
                disabled={!isProjectScopeActive}
                placeholder="e.g. gmail, outlook, zohomail"
                value={addToolkit}
                onChange={(e) => setAddToolkit(e.target.value)}
              />
            </Field>

            <Field label="Connected Account ID / Alias (optional)">
              <Input
                aria-label="Connected Account ID / Alias"
                disabled={!isProjectScopeActive}
                placeholder="Optional Composio account ID"
                value={addConnectedAccountId}
                onChange={(e) => setAddConnectedAccountId(e.target.value)}
              />
            </Field>
          </div>

          {addPreset === 'custom' && (
            <Disclosure title="Custom MCP tool mapping" defaultExpanded>
              <div className="mail-settings-grid">
                {CUSTOM_TOOL_FIELDS.map(([field, label]: readonly [CustomToolFieldKey, string]) => (
                  <Field key={field} label={label}>
                    <Input
                      aria-label={label}
                      disabled={!isProjectScopeActive}
                      value={addCustomTools[field] ?? ''}
                      onChange={(e) =>
                        setAddCustomTools((prev) => ({ ...prev, [field]: e.target.value }))
                      }
                    />
                  </Field>
                ))}
              </div>
            </Disclosure>
          )}

          <div className="mail-settings-actions">
            <Button
              variant="secondary"
              size="sm"
              icon="connect"
              disabled={!isProjectScopeActive || probing || !addServerName.trim()}
              onClick={() => void handleProbeAddForm()}
            >
              {probing ? 'Testing…' : 'Test & Discover'}
            </Button>
            {discoveredToolkits.length === 0 && (
              <Button
                variant="primary"
                size="sm"
                icon="plus"
                disabled={
                  !isProjectScopeActive ||
                  !addServerName.trim() ||
                  isBindingBusy
                }
                onClick={() => void handleAddDirectAccount()}
              >
                {addingAccountKey === 'direct' ? 'Adding…' : 'Add Account'}
              </Button>
            )}
          </div>

          {probeResult && (
            <Banner tone={probeResult.ok ? 'ok' : probeResult.needsAuth ? 'warn' : 'err'}>
              <div>
                {probeResult.ok
                  ? `Connected to ${probeResult.serverName} (${probeResult.detectedPreset ?? 'custom'}, ${probeResult.toolCount} tools).`
                  : probeResult.error ?? 'Probe failed.'}
                {isSafeHttpUrl(probeResult.connectUrl) && (
                  <>
                    {' '}
                    <a
                      className="mail-connect-link"
                      href={probeResult.connectUrl.trim()}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Authorize
                    </a>
                  </>
                )}
              </div>
            </Banner>
          )}

          {discoveredToolkits.length > 0 && (
            <div className="mail-link-table">
              {discoveredToolkits.map((tk) => {
                const tkAuthUrl = isSafeHttpUrl(tk.connectUrl) ? tk.connectUrl.trim() : null
                const toolkitKey = `tk:${tk.toolkit.toLowerCase()}`
                return (
                  <div key={tk.toolkit} className="mail-link-row">
                    <div>
                      <div className="mail-link-remote-name">
                        {tk.displayName ? `${tk.displayName} (${tk.toolkit})` : tk.toolkit}
                      </div>
                      {tk.email && <div className="mail-link-remote-id">{tk.email}</div>}
                    </div>
                    <div>
                      <Badge tone={tk.connected ? 'ok' : 'warn'}>
                        {tk.connected ? 'Connected' : tk.status || 'Not connected'}
                      </Badge>
                    </div>
                    <div>
                      {tkAuthUrl && (
                        <a
                          className="mail-connect-link"
                          href={tkAuthUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Authorize
                        </a>
                      )}
                    </div>
                    <Button
                      variant="primary"
                      size="sm"
                      icon="plus"
                      disabled={!isProjectScopeActive || isBindingBusy}
                      aria-label={`Add ${tk.toolkit} account`}
                      onClick={() => void handleAddDiscoveredToolkit(tk)}
                    >
                      {addingAccountKey === toolkitKey ? 'Adding…' : 'Add Account'}
                    </Button>
                  </div>
                )
              })}
            </div>
          )}

          {probeResult && Object.keys(probeResult.matchedTools).length > 0 && (
            <div className="mail-tool-list">
              {Object.entries(probeResult.matchedTools).map(([op, toolName]) => (
                <div key={op} className="mail-tool-item">
                  <span>{op}</span>
                  <Badge tone={toolName ? 'ok' : 'neutral'}>{toolName ?? 'Missing'}</Badge>
                </div>
              ))}
            </div>
          )}
        </SettingsSection>

        <SettingsSection>
          <h4>Sync Behavior</h4>
          <div className="mail-settings-grid">
            <Field label="Poll interval (seconds, 0 = manual)">
              <Input
                type="number"
                min={0}
                aria-label="Poll interval"
                value={pollIntervalSeconds}
                onChange={(e) => setPollIntervalSeconds(e.target.value)}
                onBlur={() => {
                  const raw = Number.parseInt(pollIntervalSeconds, 10)
                  const parsed = Math.max(0, Number.isNaN(raw) ? 0 : raw)
                  setPollIntervalSeconds(String(parsed))
                  if (parsed === loadedValuesRef.current.pollIntervalSeconds) return
                  loadedValuesRef.current.pollIntervalSeconds = parsed
                  void writeInheritable('sync.pollIntervalSeconds', parsed)
                }}
              />
            </Field>

            <Field label="Lookback days">
              <Input
                type="number"
                min={0}
                aria-label="Lookback days"
                value={lookbackDays}
                onChange={(e) => setLookbackDays(e.target.value)}
                onBlur={() => {
                  const raw = Number.parseInt(lookbackDays, 10)
                  const parsed = Math.max(0, Number.isNaN(raw) ? 0 : raw)
                  setLookbackDays(String(parsed))
                  if (parsed === loadedValuesRef.current.lookbackDays) return
                  loadedValuesRef.current.lookbackDays = parsed
                  void writeInheritable('sync.lookbackDays', parsed)
                }}
              />
            </Field>

            <Field label="Max messages per account">
              <Input
                type="number"
                min={1}
                aria-label="Max messages per account"
                value={maxMessagesPerAccount}
                onChange={(e) => setMaxMessagesPerAccount(e.target.value)}
                onBlur={() => {
                  const raw = Number.parseInt(maxMessagesPerAccount, 10)
                  const parsed = Math.max(1, Number.isNaN(raw) ? 100 : raw)
                  setMaxMessagesPerAccount(String(parsed))
                  if (parsed === loadedValuesRef.current.maxMessagesPerAccount) return
                  loadedValuesRef.current.maxMessagesPerAccount = parsed
                  void writeInheritable('sync.maxMessagesPerAccount', parsed)
                }}
              />
            </Field>
          </div>

          <SettingsToggleRow
            title="Auto-push local mutations"
            description="Queue remote pushes immediately when you archive, star, trash, or mark messages read."
            ariaLabel="Auto-push local mutations"
            checked={autoPushOnChange}
            disabled={saving}
            onCheckedChange={(checked) => {
              setAutoPushOnChange(checked)
              void writeInheritable('sync.autoPushOnChange', checked)
            }}
          />

          <div className="mail-settings-actions">
            <Button
              variant="primary"
              size="sm"
              icon="refresh"
              disabled={syncingNow || !isProjectScopeActive || !syncEnabled}
              onClick={() => void handleSyncNow()}
            >
              {syncingNow ? 'Syncing…' : 'Sync Now'}
            </Button>
            {syncStatus && (
              <Badge tone={formatSyncStateTone(syncStatus.state)}>
                {formatSyncStateLabel(syncStatus.state)}
                {syncStatus.lastSyncedAt
                  ? ` · ${formatRelativeTimestamp(syncStatus.lastSyncedAt)}`
                  : ''}
              </Badge>
            )}
          </div>

          <Disclosure title="Sync Logs">
            <div className="mail-settings-actions">
              <Button
                variant="secondary"
                size="sm"
                icon="refresh"
                onClick={() => void loadStaticRuntimeData()}
              >
                Refresh
              </Button>
              <Button
                variant="ghost"
                size="sm"
                icon="trash"
                disabled={syncLogs.length === 0}
                onClick={() => void handleClearLogs()}
              >
                Clear Logs
              </Button>
            </div>
            {syncLogs.length === 0 ? (
              <div className="mail-empty-inline">No sync activity recorded yet.</div>
            ) : (
              <div className="mail-log-list">
                {syncLogs
                  .slice(-40)
                  .reverse()
                  .map((entry) => (
                    <div key={entry.id} className="mail-log-row">
                      <div className="mail-log-head">
                        <Badge
                          tone={
                            entry.level === 'error'
                              ? 'err'
                              : entry.level === 'warning' || entry.level === 'conflict'
                                ? 'warn'
                                : 'neutral'
                          }
                        >
                          {entry.level}
                        </Badge>
                        <span className="mail-log-time">
                          {formatRelativeTimestamp(entry.timestamp)}
                        </span>
                      </div>
                      <div>{entry.message}</div>
                    </div>
                  ))}
              </div>
            )}
          </Disclosure>
        </SettingsSection>

        <SettingsSection>
          <h4>Reading &amp; Compose Preferences</h4>
          <div className="mail-settings-grid">
            <Field label="Default view">
              <Select
                aria-label="Default view"
                value={defaultView}
                onChange={(e) => {
                  const val = e.target.value as EmailUiSettings['defaultView']
                  setDefaultView(val)
                  void writeInheritable('ui.defaultView', val)
                }}
              >
                <option value="inbox">Inbox</option>
                <option value="unread">Unread</option>
                <option value="starred">Starred</option>
                <option value="sent">Sent</option>
                <option value="drafts">Drafts</option>
                <option value="archive">Archive</option>
              </Select>
            </Field>

            <Field label="List density">
              <Select
                aria-label="List density"
                value={density}
                onChange={(e) => {
                  const val = e.target.value as EmailUiSettings['density']
                  setDensity(val)
                  void writeInheritable('ui.density', val)
                }}
              >
                <option value="comfortable">Comfortable</option>
                <option value="compact">Compact</option>
              </Select>
            </Field>

            <Field label="Reading pane layout">
              <Select
                aria-label="Reading pane layout"
                value={readingPaneLayout}
                onChange={(e) => {
                  const val = e.target.value as EmailUiSettings['readingPaneLayout']
                  setReadingPaneLayout(val)
                  void writeInheritable('ui.readingPaneLayout', val)
                }}
              >
                <option value="right">Right</option>
                <option value="bottom">Bottom</option>
              </Select>
            </Field>
          </div>

          <SettingsToggleRow
            title="Block remote images"
            description="Hide external images and tracking pixels in HTML messages until you allow them."
            ariaLabel="Block remote images"
            checked={blockRemoteImages}
            disabled={saving}
            onCheckedChange={(checked) => {
              setBlockRemoteImages(checked)
              void writeInheritable('ui.blockRemoteImages', checked)
            }}
          />

          <SettingsToggleRow
            title="Mark read on open"
            description="Automatically mark unread threads as read when opened in the reading pane."
            ariaLabel="Mark read on open"
            checked={markReadOnOpen}
            disabled={saving}
            onCheckedChange={(checked) => {
              setMarkReadOnOpen(checked)
              void writeInheritable('ui.markReadOnOpen', checked)
            }}
          />

          <Field label="Default signature">
            <Textarea
              aria-label="Default signature"
              rows={3}
              placeholder="Optional plain-text signature appended to new drafts"
              value={defaultSignature}
              onChange={(e) => setDefaultSignature(e.target.value)}
              onBlur={() => {
                if (defaultSignature === loadedValuesRef.current.defaultSignature) return
                loadedValuesRef.current.defaultSignature = defaultSignature
                void writeInheritable('ui.defaultSignature', defaultSignature)
              }}
            />
          </Field>
        </SettingsSection>
      </SettingsStack>

      {pendingRemoveAccount && (
        <ConfirmDialog
          request={{
            title: 'Remove account',
            detail: `Remove "${pendingRemoveAccount.name || pendingRemoveAccount.email || pendingRemoveAccount.id}" and its cached messages and drafts from this project? Remote emails are not affected.`,
            confirmLabel: 'Remove',
            cancelLabel: 'Cancel',
            confirmIcon: 'trash',
            danger: true
          }}
          onResult={(confirmed) => {
            void handleConfirmRemoveAccount(confirmed)
          }}
        />
      )}
    </div>
  )
}
