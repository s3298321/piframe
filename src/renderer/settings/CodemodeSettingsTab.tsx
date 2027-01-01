import { useCallback, useEffect, useState, type JSX } from 'react'
import type {
  PiBuiltinExtensionStatus,
  PiCodemodeMode,
  PiCodemodeSettingsPatch,
  PiCodemodeSettingsState,
  PiEnvironmentInfo,
  PiPackageScope,
  SettingsTabId
} from '@shared/types'
import {
  Badge,
  Banner,
  Button,
  Input,
  Select,
  SettingsDivider,
  SettingsHeader,
  SettingsRow,
  SettingsScopeSwitch,
  SettingsSection,
  SettingsStack,
  Switch
} from '@piframe/ui/react'

export interface CodemodeSettingsTabProps {
  projectPath: string | null
  envInfo: PiEnvironmentInfo | null
  builtinExtensions: PiBuiltinExtensionStatus[]
  busy: boolean
  onTrustChange: (decision: 'approved' | 'denied') => Promise<void>
  onJumpToTab: (tab: SettingsTabId) => void
  onPiStateChanged?: () => void
}

export default function CodemodeSettingsTab({
  projectPath,
  envInfo,
  builtinExtensions,
  busy: parentBusy,
  onTrustChange,
  onJumpToTab,
  onPiStateChanged
}: CodemodeSettingsTabProps): JSX.Element {
  const [scope, setScope] = useState<PiPackageScope>(() => (projectPath ? 'project' : 'user'))
  const [state, setState] = useState<PiCodemodeSettingsState | null>(null)
  const [budgetDraft, setBudgetDraft] = useState('')
  const [loading, setLoading] = useState(true)
  const [localBusy, setLocalBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const activeScope: PiPackageScope = projectPath ? scope : 'user'
  const isBusy = parentBusy || localBusy
  const trustState = envInfo?.trust.state ?? 'not_needed'
  const projectBlockedByTrust =
    activeScope === 'project' &&
    Boolean(projectPath) &&
    (trustState === 'pending' || trustState === 'denied')

  const codemodeBuiltin = builtinExtensions.find((b) => b.id === 'codemode')
  const toolSearchBuiltin = builtinExtensions.find((b) => b.id === 'tool-search')

  useEffect(() => {
    if (!projectPath && scope === 'project') {
      setScope('user')
    }
  }, [projectPath, scope])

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
  }, [loadSettings, projectPath, envInfo?.trust.state])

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
          ? 'Reset project inline budget to inherit global.'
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
    <SettingsStack>
      <SettingsHeader
        title="Codemode"
        lead={
          <>
            Configure sandboxed JavaScript tool scripting and startup tool activation in{' '}
            <code>
              {activeScope === 'project' ? '.pi/settings.json' : '~/.pi/agent/settings.json'}
            </code>
            .
          </>
        }
        actions={
          projectPath ? (
            <SettingsScopeSwitch
              value={activeScope}
              onChange={setScope}
              ariaLabel="Codemode scope"
            />
          ) : undefined
        }
      />

      {projectBlockedByTrust && (
        <Banner
          tone="err"
          actions={
            <Button
              size="sm"
              variant="danger-subtle"
              disabled={isBusy}
              onClick={() => void onTrustChange('approved')}
            >
              Trust
            </Button>
          }
        >
          Project is not trusted — trust it to read or edit .pi/settings.json
        </Banner>
      )}

      {codemodeBuiltin && (!codemodeBuiltin.effectiveEnabled || codemodeBuiltin.replacedBy) && (
        <Banner
          tone="info"
          actions={
            <Button
              icon="puzzle"
              variant="secondary"
              onClick={() => onJumpToTab('extensions')}
            >
              Open Extensions
            </Button>
          }
        >
          {codemodeBuiltin.replacedBy
            ? `Built-in Codemode is replaced by ${codemodeBuiltin.replacedBy}.`
            : 'Built-in Codemode extension is currently disabled in Extensions.'}
        </Banner>
      )}

      {error && <Banner tone="err">{error}</Banner>}
      {notice && <Banner tone="ok">{notice}</Banner>}

      {loading && !state ? (
        <p className="pf-meta">Loading Codemode settings…</p>
      ) : state && scoped ? (
        <>
          <SettingsSection>
            <SettingsRow
              align="top"
              title={
                <>
                  Tool presentation mode (<code>codemode.mode</code>)
                </>
              }
              description={
                <>
                  <code>on</code> keeps built-in and direct tools callable alongside scripts.{' '}
                  <code>only</code> hides direct tools from declarations so the model calls them
                  through <code>codemode</code>.
                </>
              }
            >
              <Select
                autoWidth
                aria-label="Codemode mode"
                disabled={isBusy || projectBlockedByTrust}
                value={
                  activeScope === 'project'
                    ? (scoped.mode ?? 'inherit')
                    : (scoped.mode ?? 'on')
                }
                onChange={(e) => {
                  const next = e.target.value as 'inherit' | PiCodemodeMode
                  if (next === 'inherit') {
                    void applyPatch({ mode: null }, 'Reset project codemode.mode to inherit global.')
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
              </Select>
            </SettingsRow>
          </SettingsSection>

          <SettingsDivider />

          <SettingsSection>
            <SettingsRow
              align="top"
              title={
                <>
                  Inline declaration budget (<code>codemode.inlineBudget</code>)
                </>
              }
              description={
                <>
                  Estimated tokens the <code>codemode</code> prompt section may spend on inline tool
                  declarations (default <code>0</code>; scripts look up signatures with{' '}
                  <code>api()</code>).
                </>
              }
            >
              <form
                className="pf-inline-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  void handleCommitBudget()
                }}
              >
                <Input
                  type="number"
                  min={0}
                  step={100}
                  aria-label="Inline declaration budget"
                  style={{ width: '96px' }}
                  placeholder={activeScope === 'project' ? `${globalBudget}` : '0'}
                  value={budgetDraft}
                  disabled={isBusy || projectBlockedByTrust}
                  onChange={(e) => setBudgetDraft(e.target.value)}
                />
                <Button
                  type="submit"
                  icon="save"
                  variant="secondary"
                  disabled={isBusy || projectBlockedByTrust}
                >
                  Save
                </Button>
              </form>
            </SettingsRow>
          </SettingsSection>

          <SettingsDivider />

          <SettingsSection>
            <h4>
              Startup tool activation (<code>defaultTools</code>)
            </h4>
            <p className="pf-settings-row-desc" style={{ marginBottom: '0.5rem' }}>
              By default, <code>codemode</code> and <code>tool_search</code> activate automatically
              when MCP servers need them. Enable them here to keep them active at startup even
              without MCP servers.
            </p>

            <SettingsStack>
              <SettingsRow
                title={
                  <>
                    Always activate <code>codemode</code> at startup
                  </>
                }
                description={
                  <>
                    Writes <code>+codemode</code> in <code>defaultTools</code>.
                  </>
                }
              >
                {activeScope === 'user' ? (
                  <Switch
                    checked={state.global.defaultActiveCodemode === true}
                    aria-label="Always activate codemode at startup"
                    disabled={isBusy}
                    onCheckedChange={() =>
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
                  />
                ) : (
                  <Select
                    autoWidth
                    aria-label="Project codemode startup"
                    disabled={isBusy || projectBlockedByTrust}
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
                        `Updated project codemode startup activation (${opt}).`
                      )
                    }}
                  >
                    <option value="inherit">
                      Inherit ({state.global.defaultActiveCodemode === true ? 'On' : 'Off'})
                    </option>
                    <option value="enabled">Enabled</option>
                    <option value="disabled">Disabled</option>
                  </Select>
                )}
              </SettingsRow>

              <SettingsRow
                title={
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                    <span>
                      Always activate <code>tool_search</code> at startup
                    </span>
                    {toolSearchBuiltin && !toolSearchBuiltin.effectiveEnabled && (
                      <Badge mono>Extension disabled</Badge>
                    )}
                  </span>
                }
                description={
                  <>
                    Writes <code>+tool_search</code> in <code>defaultTools</code>.
                  </>
                }
              >
                {activeScope === 'user' ? (
                  <Switch
                    checked={state.global.defaultActiveToolSearch === true}
                    aria-label="Always activate tool_search at startup"
                    disabled={isBusy}
                    onCheckedChange={() =>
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
                  />
                ) : (
                  <Select
                    autoWidth
                    aria-label="Project tool_search startup"
                    disabled={isBusy || projectBlockedByTrust}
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
                        `Updated project tool_search startup activation (${opt}).`
                      )
                    }}
                  >
                    <option value="inherit">
                      Inherit ({state.global.defaultActiveToolSearch === true ? 'On' : 'Off'})
                    </option>
                    <option value="enabled">Enabled</option>
                    <option value="disabled">Disabled</option>
                  </Select>
                )}
              </SettingsRow>

              <div className="settings-ext-chips" style={{ marginTop: '0.2rem' }}>
                <span className="pf-meta">Effective startup tools:</span>
                {state.effective.defaultToolsConfigured.map((tool) => (
                  <Badge key={tool} mono>
                    {tool}
                  </Badge>
                ))}
              </div>
            </SettingsStack>
          </SettingsSection>
        </>
      ) : null}
    </SettingsStack>
  )
}
