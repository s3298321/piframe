/**
 * `piframe` Settings tab for `piframe-opencourse`.
 * Lets the user inspect and select the vault-default existing Python 3 environment,
 * add/remove custom interpreter paths, and see the file-backed storage path.
 */
import { useCallback, useEffect, useMemo, useState, type JSX } from 'react'
import { createRoot } from 'react-dom/client'
import {
  OPENCOURSE_REL_ROOT,
  type PythonEnvironment,
  type PythonEnvSelection,
  type SettingsTabExtensionContext
} from '../shared/types'
import { createOpenCourseClient } from '../renderer/rpc-client'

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

  const addCustom = async (): Promise<void> => {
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', color: 'var(--fg)' }}>
      <div>
        <h2 style={{ margin: '0 0 0.25rem', fontSize: '1.15rem' }}>OpenCourse</h2>
        <p style={{ margin: 0, color: 'var(--muted)', fontSize: '0.88rem' }}>
          Local-only courses, PDFs, flashcards, Python notebooks, and exercises stored as plain
          files in <code>{OPENCOURSE_REL_ROOT}/</code> inside the active vault.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          style={{
            padding: '0.6rem 0.75rem',
            borderRadius: 8,
            background: 'var(--err-bg)',
            border: '1px solid var(--err-border)',
            color: 'var(--err)',
            fontSize: '0.86rem'
          }}
        >
          {error}
        </div>
      )}

      <section
        style={{
          border: '1px solid var(--border)',
          borderRadius: 10,
          padding: '0.9rem 1rem',
          background: 'var(--card)'
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
          <strong style={{ fontSize: '0.95rem' }}>Default Existing Python 3 Environment</strong>
          <button
            type="button"
            disabled={busy}
            onClick={() => void refresh()}
            style={{
              border: '1px solid var(--border)',
              background: 'var(--bg)',
              color: 'var(--fg)',
              borderRadius: 6,
              padding: '0.25rem 0.6rem',
              cursor: 'pointer',
              fontSize: '0.8rem'
            }}
          >
            Rescan
          </button>
        </div>

        <p style={{ margin: '0 0 0.75rem', color: 'var(--muted)', fontSize: '0.84rem' }}>
          OpenCourse never bundles or provisions Python. Running Python notebooks, lesson cells, and
          Python exercises requires selecting an existing interpreter below.
        </p>

        {selection?.pythonPath ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', fontSize: '0.85rem' }}>
            <span>
              Selected:{' '}
              <strong>
                {selection.environment?.name ?? selection.pythonPath}
                {selection.environment?.pythonVersion
                  ? ` (${selection.environment.pythonVersion})`
                  : ''}
              </strong>
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void selectDefault(null)}
              style={{
                border: '1px solid var(--border)',
                background: 'transparent',
                color: 'var(--muted)',
                borderRadius: 6,
                padding: '0.2rem 0.55rem',
                cursor: 'pointer',
                fontSize: '0.78rem'
              }}
            >
              Clear default
            </button>
          </div>
        ) : (
          <div style={{ color: 'var(--muted)', fontSize: '0.84rem', marginBottom: '0.75rem' }}>
            No default Python environment selected — execution is disabled until one is chosen.
          </div>
        )}

        <div role="radiogroup" aria-label="Default Python 3 environments" style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
          {envs === null ? (
            <div style={{ color: 'var(--muted)', fontSize: '0.84rem' }}>Discovering Python 3…</div>
          ) : envs.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontSize: '0.84rem' }}>
              No Python 3 interpreters detected automatically. Add a custom path below.
            </div>
          ) : (
            envs.map((env) => {
              const active = selection?.pythonPath === env.pythonPath
              const disabled = busy || env.status !== 'ready'
              return (
                <div
                  key={env.pythonPath}
                  role="radio"
                  aria-checked={active}
                  aria-disabled={disabled}
                  tabIndex={disabled ? -1 : 0}
                  onClick={() => {
                    if (!disabled) void selectDefault(env.pythonPath)
                  }}
                  onKeyDown={(e) => {
                    if (!disabled && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault()
                      void selectDefault(env.pythonPath)
                    }
                  }}
                  onMouseEnter={(e) => {
                    if (!disabled && !active) {
                      e.currentTarget.style.background = 'var(--chip-bg)'
                      e.currentTarget.style.borderColor = 'color-mix(in srgb, var(--border) 60%, var(--fg))'
                    }
                  }}
                  onMouseLeave={(e) => {
                    if (!active) {
                      e.currentTarget.style.background = 'var(--bg)'
                      e.currentTarget.style.borderColor = 'var(--border)'
                    }
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.75rem',
                    padding: '0.55rem 0.75rem',
                    borderRadius: 8,
                    border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                    background: active ? 'var(--selected)' : 'var(--bg)',
                    cursor: disabled ? 'not-allowed' : 'pointer',
                    opacity: disabled ? 0.55 : 1,
                    transition: 'background-color 140ms ease, border-color 140ms ease'
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 600, fontSize: '0.86rem' }}>
                      {env.name} {env.pythonVersion ? `· Python ${env.pythonVersion}` : ''}
                    </div>
                    <div
                      style={{
                        color: 'var(--muted)',
                        fontFamily: 'var(--font-mono)',
                        fontSize: '0.76rem',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {env.pythonPath}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexShrink: 0 }}>
                    {env.isCustom && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation()
                          void client.removeCustomEnv(env.pythonPath).then(() => refresh())
                        }}
                        style={{
                          border: 'none',
                          background: 'transparent',
                          color: 'var(--muted)',
                          cursor: 'pointer',
                          fontSize: '0.78rem'
                        }}
                      >
                        Remove
                      </button>
                    )}
                    <span
                      aria-hidden="true"
                      style={{
                        width: 16,
                        height: 16,
                        borderRadius: '50%',
                        border: `1.5px solid ${active ? 'var(--accent)' : 'var(--muted)'}`,
                        background: active ? 'var(--accent)' : 'transparent',
                        boxShadow: active ? 'inset 0 0 0 2.5px var(--bg)' : 'none',
                        flexShrink: 0
                      }}
                    />
                  </div>
                </div>
              )
            })
          )}
        </div>

        <div style={{ marginTop: '0.85rem', paddingTop: '0.75rem', borderTop: '1px solid var(--border)' }}>
          <div style={{ fontWeight: 600, fontSize: '0.84rem', marginBottom: '0.4rem' }}>
            Add custom Python executable or virtualenv folder
          </div>
          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              placeholder="/path/to/.venv or /opt/homebrew/bin/python3"
              value={customPath}
              onChange={(e) => setCustomPath(e.target.value)}
              style={{
                flex: '2 1 200px',
                height: 32,
                boxSizing: 'border-box',
                background: 'var(--bg)',
                color: 'var(--fg)',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: '0 0.65rem',
                fontSize: '0.8rem'
              }}
            />
            <input
              placeholder="Label (optional)"
              value={customLabel}
              onChange={(e) => setCustomLabel(e.target.value)}
              style={{
                flex: '1 1 110px',
                height: 32,
                boxSizing: 'border-box',
                background: 'var(--bg)',
                color: 'var(--fg)',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: '0 0.65rem',
                fontSize: '0.8rem'
              }}
            />
            <button
              type="button"
              disabled={busy || !customPath.trim()}
              onClick={() => void addCustom()}
              style={{
                height: 32,
                boxSizing: 'border-box',
                border: 'none',
                background: 'var(--accent)',
                color: 'var(--accent-fg)',
                borderRadius: 6,
                padding: '0 0.75rem',
                cursor: busy || !customPath.trim() ? 'default' : 'pointer',
                opacity: busy || !customPath.trim() ? 0.55 : 1,
                fontSize: '0.78rem',
                fontWeight: 500,
                whiteSpace: 'nowrap'
              }}
            >
              Add & Select
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}

export default function mount(
  container: HTMLElement,
  ctx: SettingsTabExtensionContext
): () => void {
  const root = createRoot(container)
  root.render(<OpenCourseSettingsView ctx={ctx} />)
  return () => {
    root.unmount()
  }
}
