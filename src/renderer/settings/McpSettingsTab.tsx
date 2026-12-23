import { useCallback, useEffect, useMemo, useState } from 'react'
import type { JSX } from 'react'
import type {
  PiEnvironmentInfo,
  PiMcpAuthFlowEvent,
  PiMcpExposure,
  PiMcpOAuthClientRegistration,
  PiMcpProtocol,
  PiMcpServerConfigInput,
  PiMcpServerStatus,
  PiMcpState,
  PiPackageScope,
  PiProviderInfo,
  SettingsTabId
} from '@shared/types'
import ActionButton, { Icon } from '../components/ActionButton'

const EXPOSURES: ReadonlyArray<{ value: PiMcpExposure; label: string; hint: string }> = [
  { value: 'codemode', label: 'codemode', hint: 'Callable from codemode scripts (default)' },
  { value: 'deferred', label: 'deferred', hint: 'Loaded on demand via tool_search' },
  { value: 'direct', label: 'direct', hint: 'Declared directly like built-in tools' },
  { value: 'hidden', label: 'hidden', hint: 'Registered but unreachable' }
]

interface KeyValueRow {
  key: string
  value: string
}

interface ToolExposureRow {
  pattern: string
  exposure: PiMcpExposure
}

interface ServerFormDraft {
  editingName: string | null
  scope: PiPackageScope
  name: string
  transport: 'stdio' | 'http'
  command: string
  argsText: string
  cwd: string
  envRows: KeyValueRow[]
  url: string
  headerRows: KeyValueRow[]
  authMode: 'oauth' | 'headers' | 'provider'
  authProvider: string
  oauthClientId: string
  oauthClientSecret: string
  oauthCallbackPort: string
  oauthCallbackUrl: string
  oauthScope: string
  oauthClientName: string
  oauthClientRegistration: PiMcpOAuthClientRegistration
  oauthAuthServerMetadataUrl: string
  description: string
  exposure: PiMcpExposure
  timeout: string
  protocol: PiMcpProtocol
  toolExposureRows: ToolExposureRow[]
  showAdvanced: boolean
}

function createEmptyDraft(scope: PiPackageScope): ServerFormDraft {
  return {
    editingName: null,
    scope,
    name: '',
    transport: 'stdio',
    command: '',
    argsText: '',
    cwd: '',
    envRows: [],
    url: '',
    headerRows: [],
    authMode: 'oauth',
    authProvider: '',
    oauthClientId: '',
    oauthClientSecret: '',
    oauthCallbackPort: '',
    oauthCallbackUrl: '',
    oauthScope: '',
    oauthClientName: '',
    oauthClientRegistration: 'auto',
    oauthAuthServerMetadataUrl: '',
    description: '',
    exposure: 'codemode',
    timeout: '',
    protocol: 'auto',
    toolExposureRows: [],
    showAdvanced: false
  }
}

function draftFromServer(server: PiMcpServerStatus): ServerFormDraft {
  const cfg = server.config
  const scope: PiPackageScope = server.scope === 'project' ? 'project' : 'user'
  const toolExposureRows: ToolExposureRow[] = Object.entries(cfg.toolExposure ?? {}).map(
    ([pattern, exposure]) => ({ pattern, exposure })
  )

  if (cfg.transport === 'http') {
    const headerRows: KeyValueRow[] = Object.entries(cfg.headers ?? {}).map(([key, value]) => ({
      key,
      value
    }))
    const hasAuthHeader = headerRows.some((r) => r.key.toLowerCase() === 'authorization')
    const authMode: 'oauth' | 'headers' | 'provider' = cfg.authProvider
      ? 'provider'
      : hasAuthHeader
        ? 'headers'
        : 'oauth'

    return {
      editingName: server.name,
      scope,
      name: server.name,
      transport: 'http',
      command: '',
      argsText: '',
      cwd: '',
      envRows: [],
      url: cfg.url,
      headerRows,
      authMode,
      authProvider: cfg.authProvider ?? '',
      oauthClientId: cfg.oauth?.clientId ?? '',
      oauthClientSecret: cfg.oauth?.clientSecret ?? '',
      oauthCallbackPort:
        cfg.oauth?.callbackPort !== undefined ? String(cfg.oauth.callbackPort) : '',
      oauthCallbackUrl: cfg.oauth?.callbackUrl ?? '',
      oauthScope: cfg.oauth?.scope ?? '',
      oauthClientName: cfg.oauth?.clientName ?? '',
      oauthClientRegistration: cfg.oauth?.clientRegistration ?? 'auto',
      oauthAuthServerMetadataUrl: cfg.oauth?.authServerMetadataUrl ?? '',
      description: cfg.description ?? '',
      exposure: cfg.exposure ?? 'codemode',
      timeout: cfg.timeout !== undefined ? String(cfg.timeout) : '',
      protocol: cfg.protocol ?? 'auto',
      toolExposureRows,
      showAdvanced: Boolean(cfg.oauth || cfg.timeout !== undefined || cfg.protocol === '2026-07-28')
    }
  }

  return {
    editingName: server.name,
    scope,
    name: server.name,
    transport: 'stdio',
    command: cfg.command,
    argsText: (cfg.args ?? []).join('\n'),
    cwd: cfg.cwd ?? '',
    envRows: Object.entries(cfg.env ?? {}).map(([key, value]) => ({ key, value })),
    url: '',
    headerRows: [],
    authMode: 'oauth',
    authProvider: '',
    oauthClientId: '',
    oauthClientSecret: '',
    oauthCallbackPort: '',
    oauthCallbackUrl: '',
    oauthScope: '',
    oauthClientName: '',
    oauthClientRegistration: 'auto',
    oauthAuthServerMetadataUrl: '',
    description: cfg.description ?? '',
    exposure: cfg.exposure ?? 'codemode',
    timeout: cfg.timeout !== undefined ? String(cfg.timeout) : '',
    protocol: cfg.protocol ?? 'auto',
    toolExposureRows,
    showAdvanced: Boolean(cfg.timeout !== undefined || cfg.protocol === '2026-07-28')
  }
}

function draftToConfigInput(draft: ServerFormDraft): PiMcpServerConfigInput {
  const toolExposureEntries = draft.toolExposureRows
    .map((row) => [row.pattern.trim(), row.exposure] as const)
    .filter(([pattern]) => pattern.length > 0)
  const toolExposure =
    toolExposureEntries.length > 0 ? Object.fromEntries(toolExposureEntries) : undefined
  const parsedTimeout = draft.timeout.trim() ? Number(draft.timeout.trim()) : undefined

  const base = {
    exposure: draft.exposure,
    ...(toolExposure ? { toolExposure } : {}),
    ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
    ...(parsedTimeout !== undefined && Number.isFinite(parsedTimeout)
      ? { timeout: parsedTimeout }
      : {}),
    ...(draft.protocol !== 'auto' ? { protocol: draft.protocol } : {})
  }

  if (draft.transport === 'http') {
    const headerEntries = draft.headerRows
      .map((row) => [row.key.trim(), row.value] as const)
      .filter(([key]) => key.length > 0)
    const headers = headerEntries.length > 0 ? Object.fromEntries(headerEntries) : undefined

    const oauthPort = draft.oauthCallbackPort.trim()
      ? Number.parseInt(draft.oauthCallbackPort.trim(), 10)
      : undefined
    const oauth =
      draft.authMode === 'oauth'
        ? {
            ...(draft.oauthClientId.trim() ? { clientId: draft.oauthClientId.trim() } : {}),
            ...(draft.oauthClientSecret.trim()
              ? { clientSecret: draft.oauthClientSecret.trim() }
              : {}),
            ...(oauthPort !== undefined && Number.isInteger(oauthPort)
              ? { callbackPort: oauthPort }
              : {}),
            ...(draft.oauthCallbackUrl.trim()
              ? { callbackUrl: draft.oauthCallbackUrl.trim() }
              : {}),
            ...(draft.oauthScope.trim() ? { scope: draft.oauthScope.trim() } : {}),
            ...(draft.oauthClientName.trim() ? { clientName: draft.oauthClientName.trim() } : {}),
            ...(draft.oauthClientRegistration !== 'auto'
              ? { clientRegistration: draft.oauthClientRegistration }
              : {}),
            ...(draft.oauthAuthServerMetadataUrl.trim()
              ? { authServerMetadataUrl: draft.oauthAuthServerMetadataUrl.trim() }
              : {})
          }
        : undefined

    return {
      transport: 'http',
      url: draft.url.trim(),
      ...(headers ? { headers } : {}),
      ...(draft.authMode === 'provider' && draft.authProvider.trim()
        ? { authProvider: draft.authProvider.trim() }
        : {}),
      ...(oauth && Object.keys(oauth).length > 0 ? { oauth } : {}),
      ...base
    }
  }

  const args = draft.argsText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const envEntries = draft.envRows
    .map((row) => [row.key.trim(), row.value] as const)
    .filter(([key]) => key.length > 0)
  const env = envEntries.length > 0 ? Object.fromEntries(envEntries) : undefined

  return {
    transport: 'stdio',
    command: draft.command.trim(),
    ...(args.length > 0 ? { args } : {}),
    ...(env ? { env } : {}),
    ...(draft.cwd.trim() ? { cwd: draft.cwd.trim() } : {}),
    ...base
  }
}

interface ActiveMcpOAuthUi {
  flowId: string
  serverName: string
  statusText: string
  authUrl?: string
}

export interface McpSettingsTabProps {
  vaultPath: string | null
  envInfo: PiEnvironmentInfo | null
  providers: PiProviderInfo[]
  busy: boolean
  onTrustChange: (decision: 'approved' | 'denied') => Promise<void>
  onJumpToTab: (tab: SettingsTabId) => void
  onPiStateChanged?: () => void
}

export default function McpSettingsTab({
  vaultPath,
  envInfo,
  providers,
  busy: parentBusy,
  onTrustChange,
  onJumpToTab,
  onPiStateChanged
}: McpSettingsTabProps): JSX.Element {
  const [scope, setScope] = useState<PiPackageScope>(() => (vaultPath ? 'project' : 'user'))
  const [state, setState] = useState<PiMcpState | null>(null)
  const [loading, setLoading] = useState(true)
  const [localBusy, setLocalBusy] = useState(false)
  const [probingServer, setProbingServer] = useState<string | 'all' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [draft, setDraft] = useState<ServerFormDraft | null>(null)
  const [expandedToolsServer, setExpandedToolsServer] = useState<string | null>(null)
  const [activeOAuth, setActiveOAuth] = useState<ActiveMcpOAuthUi | null>(null)
  const [redirectUrlInput, setRedirectUrlInput] = useState('')

  const activeScope: PiPackageScope = vaultPath ? scope : 'user'
  const isBusy = parentBusy || localBusy
  const trustState = envInfo?.trust.state ?? 'not_needed'
  const vaultBlockedByTrust =
    activeScope === 'project' &&
    Boolean(vaultPath) &&
    (trustState === 'pending' || trustState === 'denied')

  useEffect(() => {
    if (!vaultPath && scope === 'project') {
      setScope('user')
    }
  }, [vaultPath, scope])

  const loadStaticState = useCallback(async (): Promise<void> => {
    if (typeof window.piframe?.pi?.getMcpState !== 'function') {
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const next = await window.piframe.pi.getMcpState()
      setState(next)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  // Strictly static load on mount / vault or trust change (never auto-probes servers).
  useEffect(() => {
    void loadStaticState()
  }, [loadStaticState, vaultPath, envInfo?.trust.state])

  // Close any in-flight probes when leaving the MCP tab.
  useEffect(() => {
    return () => {
      if (typeof window.piframe?.pi?.closeMcpProbes === 'function') {
        void window.piframe.pi.closeMcpProbes().catch(() => undefined)
      }
    }
  }, [])

  // Subscribe to MCP OAuth sign-in flow events.
  useEffect(() => {
    if (typeof window.piframe?.pi?.onMcpAuthFlowEvent !== 'function') return
    return window.piframe.pi.onMcpAuthFlowEvent((event: PiMcpAuthFlowEvent) => {
      if (event.type === 'done') {
        setActiveOAuth(null)
        setRedirectUrlInput('')
        setNotice(event.message ?? `Signed in to "${event.serverName}".`)
        void loadStaticState()
        onPiStateChanged?.()
        return
      }
      if (event.type === 'cancelled') {
        setActiveOAuth(null)
        setRedirectUrlInput('')
        setNotice('MCP sign-in cancelled.')
        return
      }
      if (event.type === 'error') {
        setActiveOAuth(null)
        setRedirectUrlInput('')
        setError(event.message ?? `Sign-in failed for "${event.serverName}".`)
        return
      }
      if (event.type === 'auth_url') {
        setActiveOAuth({
          flowId: event.flowId,
          serverName: event.serverName,
          statusText: event.message ?? 'Approve access in your browser.',
          authUrl: event.url
        })
        return
      }
      if (event.type === 'status') {
        setActiveOAuth((prev) => ({
          flowId: event.flowId,
          serverName: event.serverName,
          statusText: event.message ?? 'Signing in…',
          authUrl: prev?.flowId === event.flowId ? prev.authUrl : undefined
        }))
      }
    })
  }, [loadStaticState, onPiStateChanged])

  const visibleServers = useMemo(() => {
    const all = state?.servers ?? []
    if (activeScope === 'user') {
      return all.filter((s) => s.scope === 'global')
    }
    // In This Vault view: show vault-defined servers first, then global servers (which can be overridden per-vault).
    return [...all].sort((a, b) => {
      if (a.scope !== b.scope) return a.scope === 'project' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
  }, [state?.servers, activeScope])

  const handleProbe = async (serverName?: string): Promise<void> => {
    if (typeof window.piframe?.pi?.probeMcpServers !== 'function') return
    setError(null)
    setNotice(null)
    setProbingServer(serverName ?? 'all')
    try {
      const next = await window.piframe.pi.probeMcpServers(serverName)
      setState(next)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setProbingServer(null)
    }
  }

  const handleSaveDraft = async (): Promise<void> => {
    if (!draft) return
    setError(null)
    setNotice(null)
    setLocalBusy(true)
    try {
      const config = draftToConfigInput(draft)
      const next = await window.piframe.pi.saveMcpServer(
        draft.name.trim(),
        draft.scope,
        config,
        draft.editingName ?? undefined
      )
      setState(next)
      setDraft(null)
      setNotice(
        `Saved MCP server "${draft.name.trim()}" in ${draft.scope === 'project' ? '.pi/mcp.json' : '~/.pi/agent/mcp.json'}.`
      )
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLocalBusy(false)
    }
  }

  const handleRemoveServer = async (server: PiMcpServerStatus, targetScope: PiPackageScope): Promise<void> => {
    setError(null)
    setNotice(null)
    setLocalBusy(true)
    try {
      const next = await window.piframe.pi.removeMcpServer(server.name, targetScope)
      setState(next)
      setNotice(
        targetScope === 'project' && server.scope === 'global'
          ? `Removed vault override for "${server.name}".`
          : `Removed MCP server "${server.name}".`
      )
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLocalBusy(false)
    }
  }

  const handlePatchServer = async (
    server: PiMcpServerStatus,
    patch: {
      enabled?: boolean
      exposure?: PiMcpExposure
      toolExposure?: Record<string, PiMcpExposure>
    },
    asProjectOverride = false
  ): Promise<void> => {
    setError(null)
    setNotice(null)
    setLocalBusy(true)
    try {
      const next = await window.piframe.pi.updateMcpServerPatch(
        server.name,
        patch,
        asProjectOverride
      )
      setState(next)
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLocalBusy(false)
    }
  }

  const handleSetAutoEnableCodemode = async (value: boolean | null): Promise<void> => {
    setError(null)
    setNotice(null)
    setLocalBusy(true)
    try {
      const next = await window.piframe.pi.setMcpAutoEnableCodemode(activeScope, value)
      setState(next)
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLocalBusy(false)
    }
  }

  const handleStartOAuth = async (serverName: string): Promise<void> => {
    setError(null)
    setNotice(null)
    setLocalBusy(true)
    try {
      const { flowId } = await window.piframe.pi.startMcpOAuthLogin(serverName)
      setActiveOAuth({
        flowId,
        serverName,
        statusText: 'Contacting authorization server…'
      })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLocalBusy(false)
    }
  }

  const handleSubmitRedirect = async (): Promise<void> => {
    if (!activeOAuth || !redirectUrlInput.trim()) return
    await window.piframe.pi.submitMcpOAuthRedirect(activeOAuth.flowId, redirectUrlInput.trim())
    setRedirectUrlInput('')
  }

  const handleCancelOAuth = async (): Promise<void> => {
    if (!activeOAuth) return
    await window.piframe.pi.cancelMcpOAuthLogin(activeOAuth.flowId).catch(() => undefined)
    setActiveOAuth(null)
    setRedirectUrlInput('')
  }

  const handleLogoutOAuth = async (serverName: string): Promise<void> => {
    setError(null)
    setNotice(null)
    setLocalBusy(true)
    try {
      const next = await window.piframe.pi.logoutMcpServer(serverName)
      setState(next)
      setNotice(`Signed out of MCP server "${serverName}".`)
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLocalBusy(false)
    }
  }

  const statusLabelFor = (server: PiMcpServerStatus): { text: string; tone: string } => {
    if (probingServer === 'all' || probingServer === server.name) {
      return { text: 'Checking…', tone: 'idle' }
    }
    switch (server.connectionState) {
      case 'disabled':
        return { text: 'Disabled', tone: 'disabled' }
      case 'connected':
        return {
          text: `Connected · ${server.tools.length} tool${server.tools.length === 1 ? '' : 's'}${server.hasResources ? ' · resources' : ''}`,
          tone: 'connected'
        }
      case 'needs-auth':
        return { text: 'Needs sign-in', tone: 'warning' }
      case 'failed':
        return { text: 'Failed', tone: 'error' }
      case 'connecting':
        return { text: 'Connecting…', tone: 'idle' }
      default:
        return {
          text: server.hasStoredOAuthCredentials ? 'Not checked · Signed in' : 'Not checked',
          tone: 'idle'
        }
    }
  }

  const autoEnableGlobal = state?.autoEnableCodemode.global ?? true
  const autoEnableProject = state?.autoEnableCodemode.project

  return (
    <div className="settings-section-stack">
      <div className="settings-tab-header">
        <div>
          <h3>MCP</h3>
          <p className="settings-modal-lead">
            Configure Model Context Protocol servers in{' '}
            <code>{activeScope === 'project' ? '.pi/mcp.json' : '~/.pi/agent/mcp.json'}</code>.
            Servers are read statically until you click <strong>Check</strong>.
          </p>
        </div>
        {vaultPath && (
          <div className="settings-scope-switch" role="group" aria-label="MCP scope">
            <ActionButton
              icon="folder"
              className={activeScope === 'project' ? '' : 'secondary'}
              aria-pressed={activeScope === 'project'}
              onClick={() => {
                setScope('project')
                setDraft(null)
              }}
            >
              This Vault
            </ActionButton>
            <ActionButton
              icon="globe"
              className={activeScope === 'user' ? '' : 'secondary'}
              aria-pressed={activeScope === 'user'}
              onClick={() => {
                setScope('user')
                setDraft(null)
              }}
            >
              Global
            </ActionButton>
          </div>
        )}
      </div>

      {vaultBlockedByTrust && (
        <div className="settings-trust-banner untrusted" role="status">
          <div className="settings-trust-banner-label">
            <Icon name="warning" />
            <span>Vault is not trusted — trust it to read or edit .pi/mcp.json</span>
          </div>
          <button
            type="button"
            className="settings-trust-banner-btn"
            disabled={isBusy}
            onClick={() => void onTrustChange('approved')}
          >
            Trust
          </button>
        </div>
      )}

      {state && (!state.builtinMcpEnabled || state.replacedBy) && (
        <div className="settings-banner settings-banner-notice" role="status">
          <span>
            {state.replacedBy
              ? `Built-in MCP is replaced by ${state.replacedBy}.`
              : 'Built-in MCP extension is currently disabled in Extensions.'}
          </span>
          <ActionButton
            icon="puzzle"
            className="secondary"
            onClick={() => onJumpToTab('extensions')}
          >
            Open Extensions
          </ActionButton>
        </div>
      )}

      {error && (
        <div className="settings-banner settings-banner-error" role="alert">
          <Icon name="warning" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="settings-banner settings-banner-notice" role="status">
          <Icon name="check" />
          <span>{notice}</span>
        </div>
      )}

      {state && state.errors.length > 0 && (
        <div className="settings-banner settings-banner-error" role="alert">
          <Icon name="warning" />
          <div>
            <strong>mcp.json warnings</strong>
            {state.errors.map((errLine, idx) => (
              <div key={idx} className="meta">
                {errLine}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="settings-card">
        <div className="settings-row-between" style={{ flexWrap: 'nowrap' }}>
          <div style={{ flex: '1 1 0', minWidth: 0 }}>
            <strong>Auto-enable Codemode for MCP</strong>
            <p className="meta" style={{ margin: '0.15rem 0 0' }}>
              Automatically activate <code>codemode</code> when an enabled MCP server uses{' '}
              <code>codemode</code> exposure.
            </p>
          </div>
          {activeScope === 'user' ? (
            <button
              type="button"
              role="switch"
              aria-checked={autoEnableGlobal}
              aria-label="Auto-enable Codemode for MCP"
              disabled={isBusy}
              className={`settings-switch${autoEnableGlobal ? ' checked' : ''}`}
              onClick={() => void handleSetAutoEnableCodemode(!autoEnableGlobal)}
            >
              <span className="settings-switch-thumb" />
            </button>
          ) : (
            <select
              className="settings-override-select"
              aria-label="Vault autoEnableCodemode"
              disabled={isBusy || vaultBlockedByTrust}
              value={
                autoEnableProject === undefined
                  ? 'inherit'
                  : autoEnableProject
                    ? 'on'
                    : 'off'
              }
              onChange={(e) => {
                const mode = e.target.value as 'inherit' | 'on' | 'off'
                void handleSetAutoEnableCodemode(mode === 'inherit' ? null : mode === 'on')
              }}
            >
              <option value="inherit">Inherit ({autoEnableGlobal ? 'On' : 'Off'})</option>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          )}
        </div>
      </div>

      <div className="settings-row-between">
        <strong>Servers ({visibleServers.length})</strong>
        <div style={{ display: 'flex', gap: '0.4rem' }}>
          <ActionButton
            icon="refresh"
            className="secondary"
            disabled={isBusy || probingServer !== null || visibleServers.length === 0}
            onClick={() => void handleProbe()}
          >
            {probingServer === 'all' ? 'Checking…' : 'Check all'}
          </ActionButton>
          <ActionButton
            icon="plus"
            disabled={isBusy || vaultBlockedByTrust}
            onClick={() => setDraft(createEmptyDraft(activeScope))}
          >
            Add server
          </ActionButton>
        </div>
      </div>

      {draft && (
        <div className="settings-card settings-mcp-form">
          <div className="settings-row-between">
            <strong>
              {draft.editingName ? `Edit "${draft.editingName}"` : 'Add MCP Server'} (
              {draft.scope === 'project' ? '.pi/mcp.json' : '~/.pi/agent/mcp.json'})
            </strong>
            <button
              type="button"
              className="ghost"
              aria-label="Cancel server form"
              onClick={() => setDraft(null)}
            >
              <Icon name="close" />
            </button>
          </div>

          <div className="settings-form-grid">
            <label>
              <span>Server name</span>
              <input
                type="text"
                placeholder="e.g. filesystem, github, sentry"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label>
              <span>Transport</span>
              <select
                value={draft.transport}
                onChange={(e) =>
                  setDraft({ ...draft, transport: e.target.value as 'stdio' | 'http' })
                }
              >
                <option value="stdio">Stdio (local command)</option>
                <option value="http">Streamable HTTP (remote URL)</option>
              </select>
            </label>
          </div>

          {draft.transport === 'stdio' ? (
            <>
              <div className="settings-form-grid">
                <label>
                  <span>Command</span>
                  <input
                    type="text"
                    placeholder="e.g. npx, uvx, node"
                    value={draft.command}
                    onChange={(e) => setDraft({ ...draft, command: e.target.value })}
                  />
                </label>
                <label>
                  <span>Working directory (optional)</span>
                  <input
                    type="text"
                    placeholder="Relative to vault or absolute path"
                    value={draft.cwd}
                    onChange={(e) => setDraft({ ...draft, cwd: e.target.value })}
                  />
                </label>
              </div>
              <label className="settings-mcp-field">
                <span>Arguments (one per line)</span>
                <textarea
                  rows={3}
                  placeholder={'-y\n@modelcontextprotocol/server-filesystem\n.'}
                  value={draft.argsText}
                  onChange={(e) => setDraft({ ...draft, argsText: e.target.value })}
                />
              </label>
              <div className="settings-mcp-kv-block">
                <div className="settings-row-between">
                  <span className="meta">Environment variables (supports ${'{VAR}'} or !command)</span>
                  <ActionButton
                    icon="plus"
                    className="ghost"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        envRows: [...draft.envRows, { key: '', value: '' }]
                      })
                    }
                  >
                    Add env
                  </ActionButton>
                </div>
                {draft.envRows.map((row, idx) => (
                  <div key={idx} className="settings-mcp-kv-row">
                    <input
                      type="text"
                      placeholder="KEY"
                      value={row.key}
                      onChange={(e) => {
                        const next = [...draft.envRows]
                        next[idx] = { ...row, key: e.target.value }
                        setDraft({ ...draft, envRows: next })
                      }}
                    />
                    <input
                      type="text"
                      placeholder="VALUE or ${ENV_VAR}"
                      value={row.value}
                      onChange={(e) => {
                        const next = [...draft.envRows]
                        next[idx] = { ...row, value: e.target.value }
                        setDraft({ ...draft, envRows: next })
                      }}
                    />
                    <button
                      type="button"
                      className="ghost"
                      aria-label="Remove env variable"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          envRows: draft.envRows.filter((_, i) => i !== idx)
                        })
                      }
                    >
                      <Icon name="trash" />
                    </button>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="settings-form-grid">
                <label>
                  <span>Server URL</span>
                  <input
                    type="url"
                    placeholder="https://mcp.example.com/mcp"
                    value={draft.url}
                    onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                  />
                </label>
                <label>
                  <span>Authentication</span>
                  <select
                    value={draft.authMode}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        authMode: e.target.value as 'oauth' | 'headers' | 'provider'
                      })
                    }
                  >
                    <option value="oauth">OAuth (automatic)</option>
                    <option value="headers">Custom Authorization header</option>
                    {draft.scope === 'user' && (
                      <option value="provider">Pi provider token (auth.provider)</option>
                    )}
                  </select>
                </label>
              </div>

              {draft.authMode === 'provider' && draft.scope === 'user' && (
                <label className="settings-mcp-field">
                  <span>Pi provider</span>
                  <select
                    value={draft.authProvider}
                    onChange={(e) => setDraft({ ...draft, authProvider: e.target.value })}
                  >
                    <option value="">Select a provider…</option>
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.id})
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div className="settings-mcp-kv-block">
                <div className="settings-row-between">
                  <span className="meta">HTTP headers (supports ${'{VAR}'} or !command)</span>
                  <ActionButton
                    icon="plus"
                    className="ghost"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        headerRows: [...draft.headerRows, { key: '', value: '' }]
                      })
                    }
                  >
                    Add header
                  </ActionButton>
                </div>
                {draft.headerRows.map((row, idx) => (
                  <div key={idx} className="settings-mcp-kv-row">
                    <input
                      type="text"
                      placeholder="Authorization"
                      value={row.key}
                      onChange={(e) => {
                        const next = [...draft.headerRows]
                        next[idx] = { ...row, key: e.target.value }
                        setDraft({ ...draft, headerRows: next })
                      }}
                    />
                    <input
                      type="text"
                      placeholder="Bearer ${DOCS_TOKEN}"
                      value={row.value}
                      onChange={(e) => {
                        const next = [...draft.headerRows]
                        next[idx] = { ...row, value: e.target.value }
                        setDraft({ ...draft, headerRows: next })
                      }}
                    />
                    <button
                      type="button"
                      className="ghost"
                      aria-label="Remove header"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          headerRows: draft.headerRows.filter((_, i) => i !== idx)
                        })
                      }
                    >
                      <Icon name="trash" />
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}

          <div className="settings-form-grid">
            <label>
              <span>Exposure</span>
              <select
                value={draft.exposure}
                onChange={(e) =>
                  setDraft({ ...draft, exposure: e.target.value as PiMcpExposure })
                }
              >
                {EXPOSURES.map((ex) => (
                  <option key={ex.value} value={ex.value}>
                    {ex.label} — {ex.hint}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Description (optional)</span>
              <input
                type="text"
                placeholder="Shown in system prompt & tool search"
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
            </label>
          </div>

          <div className="settings-mcp-kv-block">
            <div className="settings-row-between">
              <span className="meta">Per-tool exposure overrides (exact tool name or * glob)</span>
              <ActionButton
                icon="plus"
                className="ghost"
                onClick={() =>
                  setDraft({
                    ...draft,
                    toolExposureRows: [
                      ...draft.toolExposureRows,
                      { pattern: '', exposure: 'direct' }
                    ]
                  })
                }
              >
                Add rule
              </ActionButton>
            </div>
            {draft.toolExposureRows.map((row, idx) => (
              <div key={idx} className="settings-mcp-kv-row">
                <input
                  type="text"
                  placeholder="e.g. search_* or delete_issue"
                  value={row.pattern}
                  onChange={(e) => {
                    const next = [...draft.toolExposureRows]
                    next[idx] = { ...row, pattern: e.target.value }
                    setDraft({ ...draft, toolExposureRows: next })
                  }}
                />
                <select
                  value={row.exposure}
                  onChange={(e) => {
                    const next = [...draft.toolExposureRows]
                    next[idx] = { ...row, exposure: e.target.value as PiMcpExposure }
                    setDraft({ ...draft, toolExposureRows: next })
                  }}
                >
                  {EXPOSURES.map((ex) => (
                    <option key={ex.value} value={ex.value}>
                      {ex.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="ghost"
                  aria-label="Remove tool exposure rule"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      toolExposureRows: draft.toolExposureRows.filter((_, i) => i !== idx)
                    })
                  }
                >
                  <Icon name="trash" />
                </button>
              </div>
            ))}
          </div>

          <div>
            <button
              type="button"
              className="ghost"
              style={{ fontSize: '0.78rem', padding: '0.2rem 0.4rem' }}
              onClick={() => setDraft({ ...draft, showAdvanced: !draft.showAdvanced })}
            >
              {draft.showAdvanced ? 'Hide advanced options' : 'Show advanced OAuth & protocol options'}
            </button>
          </div>

          {draft.showAdvanced && (
            <div className="settings-mcp-advanced">
              <div className="settings-form-grid">
                <label>
                  <span>Timeout (seconds)</span>
                  <input
                    type="number"
                    min={1}
                    placeholder="60"
                    value={draft.timeout}
                    onChange={(e) => setDraft({ ...draft, timeout: e.target.value })}
                  />
                </label>
                <label>
                  <span>MCP protocol</span>
                  <select
                    value={draft.protocol}
                    onChange={(e) =>
                      setDraft({ ...draft, protocol: e.target.value as PiMcpProtocol })
                    }
                  >
                    <option value="auto">auto (default)</option>
                    <option value="2026-07-28">2026-07-28 (stateless)</option>
                  </select>
                </label>
              </div>

              {draft.transport === 'http' && draft.authMode === 'oauth' && (
                <div className="settings-form-grid">
                  <label>
                    <span>OAuth clientId</span>
                    <input
                      type="text"
                      value={draft.oauthClientId}
                      onChange={(e) => setDraft({ ...draft, oauthClientId: e.target.value })}
                    />
                  </label>
                  <label>
                    <span>OAuth clientSecret</span>
                    <input
                      type="text"
                      placeholder="${SECRET} or !command"
                      value={draft.oauthClientSecret}
                      onChange={(e) => setDraft({ ...draft, oauthClientSecret: e.target.value })}
                    />
                  </label>
                  <label>
                    <span>OAuth callbackPort</span>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={draft.oauthCallbackPort}
                      onChange={(e) => setDraft({ ...draft, oauthCallbackPort: e.target.value })}
                    />
                  </label>
                  <label>
                    <span>OAuth callbackUrl</span>
                    <input
                      type="text"
                      placeholder="http://127.0.0.1:8765/callback"
                      value={draft.oauthCallbackUrl}
                      onChange={(e) => setDraft({ ...draft, oauthCallbackUrl: e.target.value })}
                    />
                  </label>
                  <label>
                    <span>OAuth scope</span>
                    <input
                      type="text"
                      value={draft.oauthScope}
                      onChange={(e) => setDraft({ ...draft, oauthScope: e.target.value })}
                    />
                  </label>
                  <label>
                    <span>OAuth clientName</span>
                    <input
                      type="text"
                      placeholder="pi"
                      value={draft.oauthClientName}
                      onChange={(e) => setDraft({ ...draft, oauthClientName: e.target.value })}
                    />
                  </label>
                  <label>
                    <span>Client registration</span>
                    <select
                      value={draft.oauthClientRegistration}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          oauthClientRegistration: e.target.value as PiMcpOAuthClientRegistration
                        })
                      }
                    >
                      <option value="auto">auto (default)</option>
                      <option value="cimd">cimd</option>
                      <option value="dcr">dcr</option>
                    </select>
                  </label>
                  <label>
                    <span>Auth server metadata URL</span>
                    <input
                      type="url"
                      value={draft.oauthAuthServerMetadataUrl}
                      onChange={(e) =>
                        setDraft({ ...draft, oauthAuthServerMetadataUrl: e.target.value })
                      }
                    />
                  </label>
                </div>
              )}
            </div>
          )}

          <div className="settings-row-between" style={{ justifyContent: 'flex-end', gap: '0.45rem' }}>
            <ActionButton
              icon="close"
              className="secondary"
              disabled={isBusy}
              onClick={() => setDraft(null)}
            >
              Cancel
            </ActionButton>
            <ActionButton
              icon="save"
              disabled={
                isBusy ||
                !draft.name.trim() ||
                (draft.transport === 'stdio' ? !draft.command.trim() : !draft.url.trim())
              }
              onClick={() => void handleSaveDraft()}
            >
              Save server
            </ActionButton>
          </div>
        </div>
      )}

      {loading && !state ? (
        <p className="meta">Loading MCP configuration…</p>
      ) : visibleServers.length === 0 ? (
        <p className="meta">
          {activeScope === 'project' ? (
            <>
              No MCP servers configured yet. Add one to <code>.pi/mcp.json</code> or{' '}
              <code>~/.pi/agent/mcp.json</code>.
            </>
          ) : (
            <>
              No global MCP servers configured in <code>~/.pi/agent/mcp.json</code> yet.
            </>
          )}
        </p>
      ) : (
        <div className="settings-card-list">
          {visibleServers.map((server) => {
            const status = statusLabelFor(server)
            const isVaultOverrideContext = activeScope === 'project' && server.scope === 'global'
            const toolsOpen = expandedToolsServer === server.name
            const oauthRunning = activeOAuth?.serverName === server.name

            return (
              <div
                key={`${server.scope}:${server.name}`}
                className={`settings-card${!server.enabled ? ' settings-card-disabled' : ''}`}
              >
                <div className="settings-row-between" style={{ alignItems: 'flex-start' }}>
                  <div style={{ flex: '1 1 0', minWidth: 0 }}>
                    <div className="settings-ext-title-row">
                      <strong>{server.name}</strong>
                      <span className={`settings-status-pill tone-${status.tone}`}>
                        {status.text}
                      </span>
                      <span className="plugin-chip">
                        {server.overridePath
                          ? 'Global · Vault override'
                          : server.scope === 'project'
                            ? 'This Vault'
                            : 'Global'}
                      </span>
                    </div>
                    <div className="settings-ext-path" title={server.transportSummary}>
                      {server.transportSummary}
                    </div>
                    {server.description && (
                      <p className="settings-ext-description">{server.description}</p>
                    )}
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={server.enabled}
                    aria-label={`${server.enabled ? 'Disable' : 'Enable'} MCP server ${server.name}`}
                    disabled={isBusy || (activeScope === 'project' && vaultBlockedByTrust)}
                    className={`settings-switch${server.enabled ? ' checked' : ''}`}
                    onClick={() =>
                      void handlePatchServer(
                        server,
                        { enabled: !server.enabled },
                        isVaultOverrideContext
                      )
                    }
                  >
                    <span className="settings-switch-thumb" />
                  </button>
                </div>

                <div className="settings-mcp-controls">
                  <label className="settings-mcp-exposure-select">
                    <span className="meta">Exposure</span>
                    <select
                      aria-label={`Exposure for ${server.name}`}
                      value={server.exposure}
                      disabled={isBusy || (activeScope === 'project' && vaultBlockedByTrust)}
                      onChange={(e) =>
                        void handlePatchServer(
                          server,
                          { exposure: e.target.value as PiMcpExposure },
                          isVaultOverrideContext
                        )
                      }
                    >
                      {EXPOSURES.map((ex) => (
                        <option key={ex.value} value={ex.value}>
                          {ex.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="settings-mcp-actions">
                    {server.enabled && (
                      <ActionButton
                        icon="refresh"
                        className="secondary"
                        disabled={isBusy || probingServer !== null}
                        onClick={() => void handleProbe(server.name)}
                      >
                        {server.connectionState === 'idle' ? 'Check' : 'Reconnect'}
                      </ActionButton>
                    )}

                    {server.usesOAuth && (
                      <ActionButton
                        icon="signIn"
                        className="secondary"
                        disabled={isBusy || oauthRunning}
                        onClick={() => void handleStartOAuth(server.name)}
                      >
                        {server.hasStoredOAuthCredentials ? 'Re-authenticate' : 'Sign in'}
                      </ActionButton>
                    )}

                    {server.usesOAuth && server.hasStoredOAuthCredentials && (
                      <ActionButton
                        icon="signOut"
                        className="ghost"
                        disabled={isBusy}
                        onClick={() => void handleLogoutOAuth(server.name)}
                      >
                        Sign out
                      </ActionButton>
                    )}

                    {server.tools.length > 0 && (
                      <ActionButton
                        icon="terminal"
                        className="secondary"
                        onClick={() => setExpandedToolsServer(toolsOpen ? null : server.name)}
                      >
                        Tools ({server.tools.length})
                      </ActionButton>
                    )}

                    {!isVaultOverrideContext && (
                      <ActionButton
                        icon="edit"
                        className="ghost"
                        disabled={isBusy || (activeScope === 'project' && vaultBlockedByTrust)}
                        onClick={() => setDraft(draftFromServer(server))}
                      >
                        Edit
                      </ActionButton>
                    )}

                    {isVaultOverrideContext && server.overridePath ? (
                      <ActionButton
                        icon="reset"
                        className="ghost"
                        disabled={isBusy || vaultBlockedByTrust}
                        onClick={() => void handleRemoveServer(server, 'project')}
                      >
                        Reset override
                      </ActionButton>
                    ) : !isVaultOverrideContext ? (
                      <ActionButton
                        icon="trash"
                        className="ghost"
                        disabled={isBusy || (activeScope === 'project' && vaultBlockedByTrust)}
                        onClick={() =>
                          void handleRemoveServer(
                            server,
                            server.scope === 'project' ? 'project' : 'user'
                          )
                        }
                      >
                        Remove
                      </ActionButton>
                    ) : null}
                  </div>
                </div>

                {oauthRunning && activeOAuth && (
                  <div className="settings-mcp-oauth-box">
                    <div className="settings-row-between">
                      <span className="meta">{activeOAuth.statusText}</span>
                      <ActionButton
                        icon="close"
                        className="ghost"
                        onClick={() => void handleCancelOAuth()}
                      >
                        Cancel
                      </ActionButton>
                    </div>
                    {activeOAuth.authUrl && (
                      <>
                        <div className="settings-ext-path" title={activeOAuth.authUrl}>
                          {activeOAuth.authUrl}
                        </div>
                        <form
                          className="settings-inline-form"
                          onSubmit={(e) => {
                            e.preventDefault()
                            void handleSubmitRedirect()
                          }}
                        >
                          <input
                            type="text"
                            placeholder="Optional: paste redirected callback URL if browser is remote"
                            value={redirectUrlInput}
                            onChange={(e) => setRedirectUrlInput(e.target.value)}
                          />
                          <ActionButton
                            type="submit"
                            icon="check"
                            disabled={!redirectUrlInput.trim()}
                          >
                            Submit URL
                          </ActionButton>
                        </form>
                      </>
                    )}
                  </div>
                )}

                {server.error && (
                  <div className="settings-mcp-error-box">
                    <div className="settings-ext-error">{server.error}</div>
                    {server.stderrTail && (
                      <pre className="settings-mcp-stderr">{server.stderrTail}</pre>
                    )}
                  </div>
                )}

                {toolsOpen && server.tools.length > 0 && (
                  <div className="settings-mcp-tools-list">
                    {server.tools.map((tool) => (
                      <div key={tool.name} className="settings-mcp-tool-row">
                        <div style={{ flex: '1 1 0', minWidth: 0 }}>
                          <code>{tool.name}</code>
                          {tool.description && <div className="meta">{tool.description}</div>}
                        </div>
                        <select
                          aria-label={`Tool exposure for ${tool.name}`}
                          value={tool.effectiveExposure}
                          disabled={isBusy || (activeScope === 'project' && vaultBlockedByTrust)}
                          onChange={(e) => {
                            const nextExposure = e.target.value as PiMcpExposure
                            const nextMap: Record<string, PiMcpExposure> = {
                              ...(server.toolExposure ?? {})
                            }
                            if (nextExposure === server.exposure) {
                              delete nextMap[tool.name]
                            } else {
                              nextMap[tool.name] = nextExposure
                            }
                            void handlePatchServer(
                              server,
                              { toolExposure: nextMap },
                              isVaultOverrideContext
                            )
                          }}
                        >
                          {EXPOSURES.map((ex) => (
                            <option key={ex.value} value={ex.value}>
                              {ex.label}
                              {ex.value === server.exposure ? ' (default)' : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
