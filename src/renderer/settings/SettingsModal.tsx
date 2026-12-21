import { useCallback, useEffect, useState } from 'react'
import type { JSX } from 'react'
import type {
  ExtensionCommandInfo,
  PiLiveState,
  PiModelInfo,
  PiQueueMode,
  PiStatusSnapshot,
  PiThinkingLevel,
  ThemeId,
  VaultSettings
} from '@shared/types'
import { createPortal } from 'react-dom'
import ActionButton, { Icon } from '../components/ActionButton'
import { isDraftSession } from '../sidechat/usePiChat'

export type SettingsTab = 'workspace' | 'pi'

const THINKING_LABELS: Record<PiThinkingLevel, string> = {
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max'
}

export interface SettingsModalProps {
  initialTab?: SettingsTab
  vaultPath: string | null
  settings: VaultSettings | null
  theme: ThemeId
  activeSessionId?: string | null
  onThemeChange: (theme: ThemeId) => Promise<void>
  onUpdateSettings: (patch: Partial<VaultSettings>) => Promise<void>
  onPiStateChanged?: () => void
  onClose: () => void
}

const SETTINGS_TABS: ReadonlyArray<{ id: SettingsTab; label: string; icon: 'settings' | 'sparkles' }> = [
  { id: 'workspace', label: 'Workspace', icon: 'settings' },
  { id: 'pi', label: 'Pi', icon: 'sparkles' }
]

export default function SettingsModal({
  initialTab = 'workspace',
  vaultPath,
  settings,
  theme,
  activeSessionId = null,
  onThemeChange,
  onUpdateSettings,
  onPiStateChanged,
  onClose
}: SettingsModalProps): JSX.Element {
  const [tab, setTab] = useState<SettingsTab>(initialTab)

  // Workspace settings state
  const [assetsDir, setAssetsDir] = useState(settings?.assetsDir ?? '.assets')
  const [sketchWidth, setSketchWidth] = useState(settings?.sketch.width ?? 450)
  const [sketchHeight, setSketchHeight] = useState(settings?.sketch.height ?? 300)
  const [sketchShortcut, setSketchShortcut] = useState(settings?.sketch.shortcut ?? 'Mod-e')
  const [recordingShortcut, setRecordingShortcut] = useState(false)
  const [vaultMessage, setVaultMessage] = useState<string | null>(null)

  // Pi status & live RPC state
  const [piStatus, setPiStatus] = useState<PiStatusSnapshot | null>(null)
  const [binaryPathInput, setBinaryPathInput] = useState('')
  const [liveState, setLiveState] = useState<PiLiveState | null>(null)
  const [models, setModels] = useState<PiModelInfo[]>([])
  const [commands, setCommands] = useState<ExtensionCommandInfo[]>([])
  const [piLoading, setPiLoading] = useState(false)
  const [piBusy, setPiBusy] = useState(false)
  const [piError, setPiError] = useState<string | null>(null)
  const [piNotice, setPiNotice] = useState<string | null>(null)

  const targetSessionId =
    activeSessionId && !isDraftSession(activeSessionId) ? activeSessionId : undefined

  useEffect(() => {
    if (!settings) return
    setAssetsDir(settings.assetsDir)
    setSketchWidth(settings.sketch.width)
    setSketchHeight(settings.sketch.height)
    setSketchShortcut(settings.sketch.shortcut)
  }, [settings])

  const loadPiInfo = useCallback(
    async (forceRecheck = false): Promise<void> => {
      setPiLoading(true)
      setPiError(null)
      try {
        const status = forceRecheck
          ? await window.piframe.pi.recheckInstall()
          : await window.piframe.pi.getStatus()
        setPiStatus(status)
        setBinaryPathInput(status.install.configuredPath ?? '')

        if (vaultPath && status.install.installed && status.trust.state !== 'pending') {
          const [live, modelList, cmdList] = await Promise.all([
            window.piframe.pi.getLiveState(targetSessionId).catch(() => null),
            window.piframe.pi.listModels(targetSessionId).catch(() => [] as PiModelInfo[]),
            window.piframe.pi.listCommands(targetSessionId).catch(() => [] as ExtensionCommandInfo[])
          ])
          setLiveState(live)
          setModels(modelList)
          setCommands(cmdList)
        } else {
          setLiveState(null)
          setModels([])
          setCommands([])
        }
      } catch (err) {
        setPiError((err as Error).message)
      } finally {
        setPiLoading(false)
      }
    },
    [vaultPath, targetSessionId]
  )

  useEffect(() => {
    if (tab === 'pi') {
      void loadPiInfo(false)
    }
  }, [tab, loadPiInfo])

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

  const saveVaultSettings = async (): Promise<void> => {
    setVaultMessage(null)
    try {
      await onUpdateSettings({
        assetsDir: assetsDir.trim() || '.assets',
        sketch: {
          width: Math.max(96, Math.min(4096, Math.round(sketchWidth) || 450)),
          height: Math.max(96, Math.min(4096, Math.round(sketchHeight) || 300)),
          shortcut: sketchShortcut.trim() || 'Mod-e'
        }
      })
      setVaultMessage('Saved')
    } catch (err) {
      setVaultMessage((err as Error).message)
    }
  }

  const handleSaveBinaryPath = async (overridePath: string | null): Promise<void> => {
    setPiBusy(true)
    setPiError(null)
    setPiNotice(null)
    try {
      const status = await window.piframe.pi.setBinaryPath(overridePath)
      setPiStatus(status)
      setBinaryPathInput(status.install.configuredPath ?? '')
      onPiStateChanged?.()
      await loadPiInfo(false)
      setPiNotice(overridePath ? 'Updated pi binary path.' : 'Reset to auto-detect.')
    } catch (err) {
      setPiError((err as Error).message)
    } finally {
      setPiBusy(false)
    }
  }

  const handleBrowseBinary = async (): Promise<void> => {
    const picked = await window.piframe.pi.pickBinaryPath()
    if (!picked) return
    await handleSaveBinaryPath(picked)
  }

  const handleTrustDecision = async (decision: 'approved' | 'denied' | null): Promise<void> => {
    setPiBusy(true)
    setPiError(null)
    setPiNotice(null)
    try {
      await window.piframe.pi.setVaultTrust(decision)
      onPiStateChanged?.()
      await loadPiInfo(false)
    } catch (err) {
      setPiError((err as Error).message)
    } finally {
      setPiBusy(false)
    }
  }

  const activeSessionKey = liveState?.sessionId ?? targetSessionId ?? ''

  const handleLiveModelChange = async (value: string): Promise<void> => {
    if (!activeSessionKey || !value) return
    const sep = value.indexOf('::')
    if (sep < 0) return
    const provider = value.slice(0, sep)
    const modelId = value.slice(sep + 2)
    setPiBusy(true)
    setPiError(null)
    try {
      await window.piframe.pi.setModel(activeSessionKey, provider, modelId)
      onPiStateChanged?.()
      await loadPiInfo(false)
    } catch (err) {
      setPiError((err as Error).message)
    } finally {
      setPiBusy(false)
    }
  }

  const handleLiveThinkingChange = async (level: PiThinkingLevel): Promise<void> => {
    if (!activeSessionKey) return
    setPiBusy(true)
    setPiError(null)
    try {
      await window.piframe.pi.setThinkingLevel(activeSessionKey, level)
      onPiStateChanged?.()
      await loadPiInfo(false)
    } catch (err) {
      setPiError((err as Error).message)
    } finally {
      setPiBusy(false)
    }
  }

  const handleSteeringModeChange = async (mode: PiQueueMode): Promise<void> => {
    if (!activeSessionKey) return
    setPiBusy(true)
    setPiError(null)
    try {
      const next = await window.piframe.pi.setSteeringMode(activeSessionKey, mode)
      if (next) setLiveState(next)
    } catch (err) {
      setPiError((err as Error).message)
    } finally {
      setPiBusy(false)
    }
  }

  const handleFollowUpModeChange = async (mode: PiQueueMode): Promise<void> => {
    if (!activeSessionKey) return
    setPiBusy(true)
    setPiError(null)
    try {
      const next = await window.piframe.pi.setFollowUpMode(activeSessionKey, mode)
      if (next) setLiveState(next)
    } catch (err) {
      setPiError((err as Error).message)
    } finally {
      setPiBusy(false)
    }
  }

  const handleAutoCompactionChange = async (enabled: boolean): Promise<void> => {
    if (!activeSessionKey) return
    setPiBusy(true)
    setPiError(null)
    try {
      const next = await window.piframe.pi.setAutoCompaction(activeSessionKey, enabled)
      if (next) setLiveState(next)
    } catch (err) {
      setPiError((err as Error).message)
    } finally {
      setPiBusy(false)
    }
  }

  const handleCompactNow = async (): Promise<void> => {
    if (!activeSessionKey) return
    setPiBusy(true)
    setPiError(null)
    setPiNotice(null)
    try {
      await window.piframe.pi.compact(activeSessionKey)
      await loadPiInfo(false)
      setPiNotice('Compacted session context.')
    } catch (err) {
      setPiError((err as Error).message)
    } finally {
      setPiBusy(false)
    }
  }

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
          <button
            type="button"
            className="ghost sidechat-close"
            aria-label="Close settings"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className="settings-modal-body">
          <nav className="settings-modal-nav" role="tablist" aria-label="Settings sections">
            {SETTINGS_TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                className="settings-modal-tab"
                onClick={() => setTab(item.id)}
              >
                <Icon name={item.icon} />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>

          <div className="settings-modal-content">
            {tab === 'workspace' && (
              <div>
                <h3>Workspace &amp; Appearance</h3>
                <p className="settings-modal-lead">
                  Configure appearance, assets, and editor defaults for{' '}
                  {vaultPath ? <code>{vaultPath}</code> : 'piframe'}.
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
                      <h4>Editor &amp; Sketches</h4>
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

            {tab === 'pi' && (
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', marginBottom: '0.4rem' }}>
                  <h3 style={{ margin: 0 }}>Pi CLI Integration</h3>
                  <ActionButton
                    icon="refresh"
                    className="secondary"
                    disabled={piLoading || piBusy}
                    onClick={() => void loadPiInfo(true)}
                  >
                    {piLoading ? 'Checking…' : 'Re-check'}
                  </ActionButton>
                </div>
                <p className="settings-modal-lead">
                  piframe connects to your independently installed <code>pi</code> CLI via headless RPC mode.
                  Global logins, models, extensions, and prompts stay in <code>~/.pi/agent/</code> and are managed directly by <code>pi</code>.
                </p>

                {piError && (
                  <div className="sidechat-error" role="alert" style={{ marginBottom: '0.75rem' }}>
                    {piError}
                  </div>
                )}
                {piNotice && (
                  <div className="meta" role="status" style={{ marginBottom: '0.75rem' }}>
                    {piNotice}
                  </div>
                )}

                <div className="settings-card">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                    <h4 style={{ margin: 0 }}>Installation</h4>
                    <span className={`provider-status-pill${piStatus?.install.installed ? ' ok' : ''}`}>
                      {piStatus?.install.installed
                        ? `Connected${piStatus.install.version ? ` · v${piStatus.install.version}` : ''}`
                        : 'Not found'}
                    </span>
                  </div>
                  {piStatus?.install.binaryPath && (
                    <p className="meta" style={{ margin: '0.35rem 0 0', wordBreak: 'break-all' }}>
                      Resolved binary: <code>{piStatus.install.binaryPath}</code> ({piStatus.install.source})
                    </p>
                  )}
                  {!piStatus?.install.installed && (
                    <p className="meta" style={{ margin: '0.35rem 0 0' }}>
                      Install with <code>npm install -g @earendil-works/pi-coding-agent</code>, or select the executable manually below.
                    </p>
                  )}
                  <div className="settings-field-row" style={{ marginTop: '0.65rem' }}>
                    <input
                      type="text"
                      aria-label="Custom pi binary path"
                      value={binaryPathInput}
                      placeholder="Auto-detect from PATH"
                      disabled={piBusy}
                      onChange={(event) => setBinaryPathInput(event.target.value)}
                    />
                    <ActionButton
                      icon="save"
                      disabled={piBusy}
                      onClick={() => void handleSaveBinaryPath(binaryPathInput.trim() || null)}
                    >
                      Save
                    </ActionButton>
                    <ActionButton
                      icon="folderOpen"
                      className="secondary"
                      disabled={piBusy}
                      onClick={() => void handleBrowseBinary()}
                    >
                      Browse…
                    </ActionButton>
                    {piStatus?.install.configuredPath && (
                      <ActionButton
                        icon="close"
                        className="secondary"
                        disabled={piBusy}
                        onClick={() => void handleSaveBinaryPath(null)}
                      >
                        Reset
                      </ActionButton>
                    )}
                  </div>
                </div>

                {vaultPath && piStatus && (
                  <div className="settings-card">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                      <h4 style={{ margin: 0 }}>Vault Project Trust</h4>
                      <span className={`provider-status-pill${piStatus.trust.state === 'approved' ? ' ok' : ''}`}>
                        {piStatus.trust.state === 'not_needed'
                          ? 'No .pi/ config'
                          : piStatus.trust.state === 'approved'
                            ? 'Trusted'
                            : piStatus.trust.state === 'denied'
                              ? 'Ignored'
                              : 'Pending decision'}
                      </span>
                    </div>
                    {piStatus.trust.detectedPaths.length > 0 ? (
                      <>
                        <p className="meta" style={{ margin: '0.35rem 0 0' }}>
                          Found in vault: <code>{piStatus.trust.detectedPaths.join(', ')}</code>
                        </p>
                        <div style={{ display: 'flex', gap: '0.45rem', marginTop: '0.65rem', flexWrap: 'wrap' }}>
                          <ActionButton
                            icon="check"
                            className={piStatus.trust.state === 'approved' ? undefined : 'secondary'}
                            disabled={piBusy}
                            onClick={() => void handleTrustDecision('approved')}
                          >
                            Trust .pi/ config
                          </ActionButton>
                          <ActionButton
                            icon="close"
                            className={piStatus.trust.state === 'denied' ? undefined : 'secondary'}
                            disabled={piBusy}
                            onClick={() => void handleTrustDecision('denied')}
                          >
                            Ignore .pi/ config
                          </ActionButton>
                        </div>
                      </>
                    ) : (
                      <p className="meta" style={{ margin: '0.35rem 0 0' }}>
                        This vault has no project-local <code>.pi/</code> extensions or settings.
                      </p>
                    )}
                  </div>
                )}

                {liveState && (
                  <div className="settings-card">
                    <h4>Active Session Controls (RPC)</h4>
                    <div className="settings-toggle-row">
                      <div>
                        <div style={{ fontSize: '0.86rem', fontWeight: 500 }}>Model</div>
                        <div className="meta">Active model for the current pi session</div>
                      </div>
                      <select
                        aria-label="Active pi model"
                        disabled={piBusy || models.length === 0}
                        value={liveState.model ? `${liveState.model.provider}::${liveState.model.id}` : ''}
                        onChange={(event) => void handleLiveModelChange(event.target.value)}
                      >
                        {models.map((m) => (
                          <option key={`${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>
                            {m.provider} / {m.name || m.id}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="settings-toggle-row">
                      <div>
                        <div style={{ fontSize: '0.86rem', fontWeight: 500 }}>Thinking level</div>
                        <div className="meta">Reasoning effort for the active session</div>
                      </div>
                      <select
                        aria-label="Active thinking level"
                        disabled={piBusy}
                        value={liveState.thinkingLevel}
                        onChange={(event) =>
                          void handleLiveThinkingChange(event.target.value as PiThinkingLevel)
                        }
                      >
                        {liveState.availableThinkingLevels.map((level) => (
                          <option key={level} value={level}>
                            {THINKING_LABELS[level]}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="settings-toggle-row">
                      <div>
                        <div style={{ fontSize: '0.86rem', fontWeight: 500 }}>Steering mode</div>
                        <div className="meta">How queued steering messages are delivered mid-run</div>
                      </div>
                      <select
                        aria-label="Steering mode"
                        disabled={piBusy}
                        value={liveState.steeringMode}
                        onChange={(event) =>
                          void handleSteeringModeChange(event.target.value as PiQueueMode)
                        }
                      >
                        <option value="one-at-a-time">One at a time</option>
                        <option value="all">All</option>
                      </select>
                    </div>

                    <div className="settings-toggle-row">
                      <div>
                        <div style={{ fontSize: '0.86rem', fontWeight: 500 }}>Follow-up mode</div>
                        <div className="meta">How queued follow-up messages are delivered after a run</div>
                      </div>
                      <select
                        aria-label="Follow-up mode"
                        disabled={piBusy}
                        value={liveState.followUpMode}
                        onChange={(event) =>
                          void handleFollowUpModeChange(event.target.value as PiQueueMode)
                        }
                      >
                        <option value="one-at-a-time">One at a time</option>
                        <option value="all">All</option>
                      </select>
                    </div>

                    <div className="settings-toggle-row">
                      <div>
                        <div style={{ fontSize: '0.86rem', fontWeight: 500 }}>Auto-compaction</div>
                        <div className="meta">Automatically summarize older context near model limits</div>
                      </div>
                      <input
                        type="checkbox"
                        aria-label="Auto-compaction"
                        disabled={piBusy}
                        checked={liveState.autoCompactionEnabled}
                        onChange={(event) => void handleAutoCompactionChange(event.target.checked)}
                      />
                    </div>

                    <div className="settings-field-row" style={{ marginTop: '0.65rem', justifyContent: 'space-between' }}>
                      {liveState.stats ? (
                        <span className="meta">
                          Tokens: {liveState.stats.tokens.total.toLocaleString()} · Cost: $
                          {liveState.stats.cost.toFixed(4)}
                          {liveState.stats.contextUsage?.percent != null
                            ? ` · Context: ${Math.round(liveState.stats.contextUsage.percent)}%`
                            : ''}
                        </span>
                      ) : (
                        <span className="meta">Session idle</span>
                      )}
                      <ActionButton
                        icon="refresh"
                        className="secondary"
                        disabled={piBusy || liveState.isCompacting}
                        onClick={() => void handleCompactNow()}
                      >
                        {liveState.isCompacting ? 'Compacting…' : 'Compact now'}
                      </ActionButton>
                    </div>
                  </div>
                )}

                {piStatus?.install.installed && vaultPath && piStatus.trust.state !== 'pending' && (
                  <div className="settings-card">
                    <h4>Discovered Pi Capabilities (Read-Only)</h4>
                    <p className="meta" style={{ margin: '0.2rem 0 0.5rem' }}>
                      {models.length} available model{models.length === 1 ? '' : 's'} · {commands.length}{' '}
                      discoverable command{commands.length === 1 ? '' : 's'} / skill
                      {commands.length === 1 ? '' : 's'}
                    </p>
                    {commands.length > 0 && (
                      <div className="plugin-chips">
                        {commands.map((cmd) => (
                          <span
                            key={`${cmd.source ?? 'cmd'}:${cmd.name}`}
                            className="plugin-chip"
                            title={cmd.description || cmd.name}
                          >
                            /{cmd.name}
                            {cmd.scope ? ` (${cmd.scope})` : ''}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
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
