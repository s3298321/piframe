/**
 * `piframe` Settings tab for `piframe-opencourse`.
 * Lets the user inspect and select the vault-default existing Python 3 environment,
 * add/remove custom interpreter paths, and see the file-backed storage path.
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent, type JSX } from 'react'
import { createRoot } from 'react-dom/client'
import { createStyleManager } from '@piframe/ui/core'
import {
  Badge,
  Banner,
  Button,
  Input,
  LoadingState,
  SettingsDivider,
  SettingsHeader,
  SettingsRow,
  SettingsSection,
  SettingsStack
} from '@piframe/ui/react'
import {
  OPENCOURSE_REL_ROOT,
  type PythonEnvironment,
  type PythonEnvSelection,
  type SettingsTabExtensionContext
} from '../shared/types'
import { createOpenCourseClient } from '../renderer/rpc-client'

const SETTINGS_STYLE_ID = 'piframe-opencourse-settings-styles'
const SETTINGS_CSS = `
.oc-settings-env-list {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  margin-top: 0.7rem;
}

.oc-settings-env-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.55rem 0.75rem;
  border-radius: var(--pf-radius-md);
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--fg);
  cursor: pointer;
  transition: background-color var(--pf-dur-fast) ease, border-color var(--pf-dur-fast) ease;
}

.oc-settings-env-option:hover:not([aria-disabled='true']) {
  background: color-mix(in srgb, var(--fg) 5%, var(--card));
  border-color: color-mix(in srgb, var(--border) 70%, var(--fg));
}

.oc-settings-env-option[aria-checked='true'] {
  background: color-mix(in srgb, var(--fg) 6%, var(--card));
  border-color: color-mix(in srgb, var(--border) 60%, var(--fg));
}

.oc-settings-env-option[aria-checked='true']:hover:not([aria-disabled='true']) {
  background: color-mix(in srgb, var(--fg) 8%, var(--card));
  border-color: color-mix(in srgb, var(--border) 50%, var(--fg));
}

.oc-settings-env-option[aria-disabled='true'] {
  opacity: 0.55;
  cursor: not-allowed;
}

.oc-settings-env-option:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.oc-settings-env-info {
  min-width: 0;
  flex: 1 1 0;
  display: flex;
  flex-direction: column;
  gap: 0.12rem;
}

.oc-settings-env-title {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-weight: 600;
  font-size: 0.85rem;
  flex-wrap: wrap;
}

.oc-settings-env-path {
  color: var(--muted);
  font-family: var(--font-mono);
  font-size: 0.75rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.oc-settings-env-right {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex: none;
}

.oc-settings-radio-dot {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 1.5px solid var(--muted);
  background: transparent;
  flex: none;
  transition: border-color var(--pf-dur-fast) ease, background-color var(--pf-dur-fast) ease;
}

.oc-settings-env-option[aria-checked='true'] .oc-settings-radio-dot {
  border-color: var(--accent);
  background: var(--accent);
  box-shadow: inset 0 0 0 2.5px var(--bg);
}

.oc-settings-custom-form {
  display: flex;
  gap: 0.45rem;
  flex-wrap: wrap;
  align-items: center;
  margin-top: 0.45rem;
}

.oc-settings-custom-path {
  flex: 2 1 200px;
}

.oc-settings-custom-label {
  flex: 1 1 110px;
}
`

const settingsStyles = createStyleManager(SETTINGS_STYLE_ID, SETTINGS_CSS)

function OpenCourseSettingsView({ ctx }: { ctx: SettingsTabExtensionContext }): JSX.Element {
  const client = useMemo(() => createOpenCourseClient(ctx.rpc), [ctx.rpc])
  const [envs, setEnvs] = useState<PythonEnvironment[] | null>(null)
  const [selection, setSelection] = useState<PythonEnvSelection | null>(null)
  const [customPath, setCustomPath] = useState('')
  const [customLabel, setCustomLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setError(null)
    try {
      const [discovered, sel] = await Promise.all([
        client.discoverEnvs(),
        client.getEnvSelection(null)
      ])
      setEnvs(discovered)
      setSelection(sel)
    } catch (err) {
      setError((err as Error).message)
    }
  }, [client])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const selectDefault = async (pythonPath: string | null): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const next = await client.selectEnv(null, pythonPath, true)
      setSelection(next)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const addCustom = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!customPath.trim()) return
    setBusy(true)
    setError(null)
    try {
      const { environment } = await client.addCustomEnv(
        customPath.trim(),
        customLabel.trim() || undefined
      )
      setCustomPath('')
      setCustomLabel('')
      await selectDefault(environment.pythonPath)
      await refresh()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const displayEnvs = useMemo<PythonEnvironment[] | null>(() => {
    if (envs === null) return null
    const selectedPath = selection?.pythonPath
    if (!selectedPath || envs.some((env) => env.pythonPath === selectedPath)) {
      return envs
    }
    const fallback: PythonEnvironment = selection.environment ?? {
      pythonPath: selectedPath,
      name: selectedPath,
      pythonVersion: '',
      kind: 'custom',
      status: 'missing',
      statusMessage: 'Configured interpreter was not found on disk.',
      isVenv: false,
      isCustom: true
    }
    return [fallback, ...envs]
  }, [envs, selection])

  return (
    <SettingsStack>
      <SettingsHeader
        title="OpenCourse"
        lead={
          <>
            Local-only courses, PDFs, flashcards, Python notebooks, and exercises stored as plain
            files in <code>{OPENCOURSE_REL_ROOT}/</code> inside the active vault.
          </>
        }
      />

      {error && (
        <Banner tone="err" onDismiss={() => setError(null)}>
          {error}
        </Banner>
      )}

      <SettingsSection>
        <SettingsRow
          align="top"
          title="Default Existing Python 3 Environment"
          description="OpenCourse never bundles or provisions Python. Select an existing interpreter below to run Python notebooks, lesson cells, and exercises (click the selected row again to unselect)."
        >
          <Button
            variant="secondary"
            size="sm"
            icon="refresh"
            disabled={busy}
            onClick={() => void refresh()}
          >
            Rescan
          </Button>
        </SettingsRow>

        <div
          className="oc-settings-env-list"
          role="radiogroup"
          aria-label="Default Python 3 environments"
        >
          {displayEnvs === null ? (
            <LoadingState label="Discovering Python 3…" />
          ) : displayEnvs.length === 0 ? (
            <p className="pf-meta">
              No Python 3 interpreters detected automatically. Add a custom path below.
            </p>
          ) : (
            displayEnvs.map((env) => {
              const active = selection?.pythonPath === env.pythonPath
              const disabled = busy || (!active && env.status !== 'ready')
              const toggle = (): void => {
                if (disabled) return
                void selectDefault(active ? null : env.pythonPath)
              }
              return (
                <div
                  key={env.pythonPath}
                  className="oc-settings-env-option"
                  role="radio"
                  aria-checked={active}
                  aria-disabled={disabled}
                  title={active ? 'Click to unselect' : undefined}
                  tabIndex={disabled ? -1 : 0}
                  onClick={toggle}
                  onKeyDown={(e) => {
                    if (!disabled && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault()
                      toggle()
                    }
                  }}
                >
                  <div className="oc-settings-env-info">
                    <div className="oc-settings-env-title">
                      <span>{env.name}</span>
                      {env.pythonVersion && <Badge mono>Py {env.pythonVersion}</Badge>}
                      <Badge tone={env.status === 'ready' ? 'ok' : 'err'}>{env.status}</Badge>
                    </div>
                    <div className="oc-settings-env-path" title={env.pythonPath}>
                      {env.pythonPath}
                    </div>
                  </div>
                  <div className="oc-settings-env-right">
                    {env.isCustom && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation()
                          void client.removeCustomEnv(env.pythonPath).then(() => refresh())
                        }}
                      >
                        Remove
                      </Button>
                    )}
                    <span className="oc-settings-radio-dot" aria-hidden="true" />
                  </div>
                </div>
              )
            })
          )}
        </div>

        <SettingsDivider />

        <SettingsRow
          title="Add custom Python executable or virtualenv folder"
          description="Provide an existing interpreter path or virtual environment directory."
        />
        <form className="oc-settings-custom-form" onSubmit={(e) => void addCustom(e)}>
          <Input
            className="oc-settings-custom-path"
            mono
            aria-label="Custom Python path"
            placeholder="/path/to/.venv or /opt/homebrew/bin/python3"
            value={customPath}
            onChange={(e) => setCustomPath(e.target.value)}
            disabled={busy}
          />
          <Input
            className="oc-settings-custom-label"
            aria-label="Custom environment label"
            placeholder="Label (optional)"
            value={customLabel}
            onChange={(e) => setCustomLabel(e.target.value)}
            disabled={busy}
          />
          <Button type="submit" variant="primary" disabled={busy || !customPath.trim()}>
            Add &amp; Select
          </Button>
        </form>
      </SettingsSection>
    </SettingsStack>
  )
}

export default function mount(
  container: HTMLElement,
  ctx: SettingsTabExtensionContext
): () => void {
  const removeStyles = settingsStyles.acquire()
  const root = createRoot(container)
  root.render(<OpenCourseSettingsView ctx={ctx} />)
  return () => {
    root.unmount()
    removeStyles()
  }
}
