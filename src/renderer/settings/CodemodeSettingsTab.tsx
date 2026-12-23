import { useCallback, useEffect, useState } from 'react'
import type { JSX } from 'react'
import type {
  PiBuiltinExtensionStatus,
  PiCodemodeMode,
  PiCodemodeSettingsPatch,
  PiCodemodeSettingsState,
  PiEnvironmentInfo,
  PiPackageScope,
  SettingsTabId
} from '@shared/types'
import ActionButton, { Icon } from '../components/ActionButton'

export interface CodemodeSettingsTabProps {
  vaultPath: string | null
  envInfo: PiEnvironmentInfo | null
  builtinExtensions: PiBuiltinExtensionStatus[]
  busy: boolean
  onTrustChange: (decision: 'approved' | 'denied') => Promise<void>
  onJumpToTab: (tab: SettingsTabId) => void
  onPiStateChanged?: () => void
}

export default function CodemodeSettingsTab({
  vaultPath,
  envInfo,
  builtinExtensions,
  busy: parentBusy,
  onTrustChange,
  onJumpToTab,
  onPiStateChanged
}: CodemodeSettingsTabProps): JSX.Element {
  const [scope, setScope] = useState<PiPackageScope>(() => (vaultPath ? 'project' : 'user'))
  const [state, setState] = useState<PiCodemodeSettingsState | null>(null)
  const [budgetDraft, setBudgetDraft] = useState('')
  const [loading, setLoading] = useState(true)
  const [localBusy, setLocalBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const activeScope: PiPackageScope = vaultPath ? scope : 'user'
  const isBusy = parentBusy || localBusy
  const trustState = envInfo?.trust.state ?? 'not_needed'
  const vaultBlockedByTrust =
    activeScope === 'project' &&
    Boolean(vaultPath) &&
    (trustState === 'pending' || trustState === 'denied')

  const codemodeBuiltin = builtinExtensions.find((b) => b.id === 'codemode')
  const toolSearchBuiltin = builtinExtensions.find((b) => b.id === 'tool-search')

  useEffect(() => {
    if (!vaultPath && scope === 'project') {
      setScope('user')
    }
  }, [vaultPath, scope])

  const loadSettings = useCallback(async (): Promise<void> => {
    if (typeof window.piframe?.pi?.getCodemodeSettings !== 'function') {
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const next = await window.piframe.pi.getCodemodeSettings()
      setState(next)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadSettings()
  }, [loadSettings, vaultPath, envInfo?.trust.state])

  useEffect(() => {
    if (!state) return
    const scoped = activeScope === 'project' ? state.project : state.global
    setBudgetDraft(scoped.inlineBudget !== undefined ? String(scoped.inlineBudget) : '')
  }, [state, activeScope])

  const applyPatch = async (patch: PiCodemodeSettingsPatch, successMsg: string): Promise<void> => {
    if (typeof window.piframe?.pi?.updateCodemodeSettings !== 'function') return
    setError(null)
    setNotice(null)
    setLocalBusy(true)
    try {
      const next = await window.piframe.pi.updateCodemodeSettings(activeScope, patch)
      setState(next)
      setNotice(successMsg)
      onPiStateChanged?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLocalBusy(false)
    }
  }

  const handleCommitBudget = async (): Promise<void> => {
    const trimmed = budgetDraft.trim()
    if (!trimmed) {
      await applyPatch(
        { inlineBudget: null },
        activeScope === 'project'
          ? 'Reset vault inline budget to inherit global.'
          : 'Reset inline budget to default (0).'
      )
      return
    }
    const parsed = Number.parseInt(trimmed, 10)
    if (!Number.isFinite(parsed) || parsed < 0 || String(parsed) !== trimmed) {
      setError('Inline declaration budget must be a non-negative integer.')
      return
    }
    await applyPatch({ inlineBudget: parsed }, `Saved inline declaration budget (${parsed} tokens).`)
  }

  const scoped = state ? (activeScope === 'project' ? state.project : state.global) : null
  const globalMode: PiCodemodeMode = state?.global.mode ?? 'on'
  const globalBudget = state?.global.inlineBudget ?? 0

  return (
    <div className="settings-section-stack">
      <div className="settings-tab-header">
        <div>
          <h3>Codemode</h3>
          <p className="settings-modal-lead">
            Configure sandboxed JavaScript tool scripting and startup tool activation in{' '}
            <code>
              {activeScope === 'project' ? '.pi/settings.json' : '~/.pi/agent/settings.json'}
            </code>
            .
          </p>
        </div>
        {vaultPath && (
          <div className="settings-scope-switch" role="group" aria-label="Codemode scope">
            <ActionButton
              icon="folder"
              className={activeScope === 'project' ? '' : 'secondary'}
              aria-pressed={activeScope === 'project'}
              onClick={() => setScope('project')}
            >
              This Vault
            </ActionButton>
            <ActionButton
              icon="globe"
              className={activeScope === 'user' ? '' : 'secondary'}
              aria-pressed={activeScope === 'user'}
              onClick={() => setScope('user')}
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
            <span>Vault is not trusted — trust it to read or edit .pi/settings.json</span>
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

      {codemodeBuiltin && (!codemodeBuiltin.effectiveEnabled || codemodeBuiltin.replacedBy) && (
        <div className="settings-banner settings-banner-notice" role="status">
          <span>
            {codemodeBuiltin.replacedBy
              ? `Built-in Codemode is replaced by ${codemodeBuiltin.replacedBy}.`
              : 'Built-in Codemode extension is currently disabled in Extensions.'}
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

      {loading && !state ? (
        <p className="meta">Loading Codemode settings…</p>
      ) : state && scoped ? (
        <>
          <div className="settings-card">
            <div className="settings-row-between" style={{ alignItems: 'flex-start' }}>
              <div style={{ flex: '1 1 0', minWidth: 0 }}>
                <strong>Tool presentation mode (<code>codemode.mode</code>)</strong>
                <p className="meta" style={{ margin: '0.15rem 0 0' }}>
                  <code>on</code> keeps built-in and direct tools callable alongside scripts.{' '}
                  <code>only</code> hides direct tools from declarations so the model calls them
                  through <code>codemode</code>.
                </p>
              </div>
              <select
                className="settings-override-select"
                aria-label="Codemode mode"
                disabled={isBusy || vaultBlockedByTrust}
                value={
                  activeScope === 'project'
                    ? (scoped.mode ?? 'inherit')
                    : (scoped.mode ?? 'on')
                }
                onChange={(e) => {
                  const next = e.target.value as 'inherit' | PiCodemodeMode
                  if (next === 'inherit') {
                    void applyPatch({ mode: null }, 'Reset vault codemode.mode to inherit global.')
                  } else {
                    void applyPatch(
                      { mode: activeScope === 'user' && next === 'on' ? null : next },
                      `Saved codemode.mode = "${next}".`
                    )
                  }
                }}
              >
                {activeScope === 'project' && (
                  <option value="inherit">Inherit ({globalMode})</option>
                )}
                <option value="on">on</option>
                <option value="only">only</option>
              </select>
            </div>
          </div>

          <div className="settings-card">
            <div className="settings-row-between" style={{ alignItems: 'flex-start' }}>
              <div style={{ flex: '1 1 0', minWidth: 0 }}>
                <strong>Inline declaration budget (<code>codemode.inlineBudget</code>)</strong>
                <p className="meta" style={{ margin: '0.15rem 0 0' }}>
                  Estimated tokens the <code>codemode</code> prompt section may spend on inline tool
                  declarations (default <code>0</code>; scripts look up signatures with{' '}
                  <code>api()</code>).
                </p>
              </div>
              <form
                className="settings-inline-form"
                style={{ flex: '0 0 auto' }}
                onSubmit={(e) => {
                  e.preventDefault()
                  void handleCommitBudget()
                }}
              >
                <input
                  type="number"
                  min={0}
                  step={100}
                  aria-label="Inline declaration budget"
                  style={{ width: '96px' }}
                  placeholder={activeScope === 'project' ? `${globalBudget}` : '0'}
                  value={budgetDraft}
                  disabled={isBusy || vaultBlockedByTrust}
                  onChange={(e) => setBudgetDraft(e.target.value)}
                />
                <ActionButton
                  type="submit"
                  icon="save"
                  className="secondary"
                  disabled={isBusy || vaultBlockedByTrust}
                >
                  Save
                </ActionButton>
              </form>
            </div>
          </div>

          <div className="settings-card">
            <strong>Startup tool activation (<code>defaultTools</code>)</strong>
            <p className="meta" style={{ margin: '0.2rem 0 0.65rem' }}>
              By default, <code>codemode</code> and <code>tool_search</code> activate automatically
              when MCP servers need them. Enable them here to keep them active at startup even
              without MCP servers.
            </p>

            <div className="settings-section-stack" style={{ gap: '0.65rem' }}>
              <div className="settings-row-between">
                <div>
                  <div>
                    <strong>Always activate <code>codemode</code> at startup</strong>
                  </div>
                  <div className="meta">Writes <code>+codemode</code> in <code>defaultTools</code>.</div>
                </div>
                {activeScope === 'user' ? (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={state.global.defaultActiveCodemode === true}
                    aria-label="Always activate codemode at startup"
                    disabled={isBusy}
                    className={`settings-switch${state.global.defaultActiveCodemode === true ? ' checked' : ''}`}
                    onClick={() =>
                      void applyPatch(
                        {
                          defaultActiveCodemode:
                            state.global.defaultActiveCodemode === true ? null : true
                        },
                        state.global.defaultActiveCodemode === true
                          ? 'Removed +codemode from global defaultTools.'
                          : 'Added +codemode to global defaultTools.'
                      )
                    }
                  >
                    <span className="settings-switch-thumb" />
                  </button>
                ) : (
                  <select
                    className="settings-override-select"
                    aria-label="Vault codemode startup"
                    disabled={isBusy || vaultBlockedByTrust}
                    value={
                      scoped.defaultActiveCodemode === null
                        ? 'inherit'
                        : scoped.defaultActiveCodemode
                          ? 'enabled'
                          : 'disabled'
                    }
                    onChange={(e) => {
                      const opt = e.target.value as 'inherit' | 'enabled' | 'disabled'
                      void applyPatch(
                        {
                          defaultActiveCodemode: opt === 'inherit' ? null : opt === 'enabled'
                        },
                        `Updated vault codemode startup activation (${opt}).`
                      )
                    }}
                  >
                    <option value="inherit">
                      Inherit ({state.global.defaultActiveCodemode === true ? 'On' : 'Off'})
                    </option>
                    <option value="enabled">Enabled</option>
                    <option value="disabled">Disabled</option>
                  </select>
                )}
              </div>

              <div className="settings-divider" />

              <div className="settings-row-between">
                <div>
                  <div>
                    <strong>Always activate <code>tool_search</code> at startup</strong>
                    {toolSearchBuiltin && !toolSearchBuiltin.effectiveEnabled && (
                      <span className="plugin-chip" style={{ marginLeft: '0.4rem' }}>
                        Extension disabled
                      </span>
                    )}
                  </div>
                  <div className="meta">
                    Writes <code>+tool_search</code> in <code>defaultTools</code>.
                  </div>
                </div>
                {activeScope === 'user' ? (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={state.global.defaultActiveToolSearch === true}
                    aria-label="Always activate tool_search at startup"
                    disabled={isBusy}
                    className={`settings-switch${state.global.defaultActiveToolSearch === true ? ' checked' : ''}`}
                    onClick={() =>
                      void applyPatch(
                        {
                          defaultActiveToolSearch:
                            state.global.defaultActiveToolSearch === true ? null : true
                        },
                        state.global.defaultActiveToolSearch === true
                          ? 'Removed +tool_search from global defaultTools.'
                          : 'Added +tool_search to global defaultTools.'
                      )
                    }
                  >
                    <span className="settings-switch-thumb" />
                  </button>
                ) : (
                  <select
                    className="settings-override-select"
                    aria-label="Vault tool_search startup"
                    disabled={isBusy || vaultBlockedByTrust}
                    value={
                      scoped.defaultActiveToolSearch === null
                        ? 'inherit'
                        : scoped.defaultActiveToolSearch
                          ? 'enabled'
                          : 'disabled'
                    }
                    onChange={(e) => {
                      const opt = e.target.value as 'inherit' | 'enabled' | 'disabled'
                      void applyPatch(
                        {
                          defaultActiveToolSearch: opt === 'inherit' ? null : opt === 'enabled'
                        },
                        `Updated vault tool_search startup activation (${opt}).`
                      )
                    }}
                  >
                    <option value="inherit">
                      Inherit ({state.global.defaultActiveToolSearch === true ? 'On' : 'Off'})
                    </option>
                    <option value="enabled">Enabled</option>
                    <option value="disabled">Disabled</option>
                  </select>
                )}
              </div>

              <div className="settings-ext-chips" style={{ marginTop: '0.2rem' }}>
                <span className="meta">Effective startup tools:</span>
                {state.effective.defaultToolsConfigured.map((tool) => (
                  <span key={tool} className="plugin-chip">
                    {tool}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </>
      ) : null}
    </div>
  )
}
