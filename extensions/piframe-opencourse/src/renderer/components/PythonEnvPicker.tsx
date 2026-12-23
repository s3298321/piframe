import { useCallback, useEffect, useRef, useState, type FormEvent, type JSX } from 'react'
import type {
  NotebookStatus,
  PythonEnvironment,
  PythonEnvSelection,
  PythonEnvStatus
} from '../../shared/types'
import type { OpenCourseClient } from '../rpc-client'

function statusBadgeLabel(status: PythonEnvStatus): string {
  switch (status) {
    case 'ready':
      return 'ready'
    case 'missing':
      return 'missing'
    case 'invalid':
      return 'invalid'
  }
}

function kernelDotClass(
  selectedEnv: PythonEnvironment | null,
  kernelStatus: NotebookStatus | null
): string {
  if (!selectedEnv) return 'none'
  if (selectedEnv.status !== 'ready') return 'error'
  if (!kernelStatus) return 'idle'
  switch (kernelStatus.kernel) {
    case 'busy':
      return 'busy'
    case 'starting':
      return 'starting'
    case 'idle':
      return 'idle'
    case 'stopped':
    case 'stopping':
      return 'stopped'
  }
}

function ChevronDownIcon(): JSX.Element {
  return (
    <svg
      width={12}
      height={12}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  )
}

function RefreshIcon(): JSX.Element {
  return (
    <svg
      width={13}
      height={13}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <polyline points="21 3 21 9 15 9" />
    </svg>
  )
}

function CloseIcon(): JSX.Element {
  return (
    <svg
      width={13}
      height={13}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  )
}

/**
 * Global course Python environment switcher matching `piframe-notebook`'s exact
 * pill + dropdown popover UI/UX.
 */
export function PythonEnvSwitcher({
  client,
  courseId,
  selection,
  kernelStatus,
  open,
  onOpenChange,
  onSelected
}: {
  client: OpenCourseClient
  courseId: string
  selection: PythonEnvSelection | null
  kernelStatus: NotebookStatus | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelected: (selection: PythonEnvSelection) => void
}): JSX.Element {
  const switcherRef = useRef<HTMLDivElement>(null)
  const [environments, setEnvironments] = useState<PythonEnvironment[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [customPath, setCustomPath] = useState('')
  const [customError, setCustomError] = useState<string | null>(null)
  const [submittingCustom, setSubmittingCustom] = useState(false)

  const refreshEnvs = useCallback(async () => {
    setLoading(true)
    try {
      const discovered = await client.discoverEnvs()
      setEnvironments(discovered)
    } catch {
      // Keep current list on discovery error.
    } finally {
      setLoading(false)
    }
  }, [client])

  useEffect(() => {
    if (!open) {
      setCustomError(null)
      return
    }
    void refreshEnvs()

    const onPointerDown = (event: PointerEvent): void => {
      if (switcherRef.current && !switcherRef.current.contains(event.target as Node)) {
        onOpenChange(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onOpenChange(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onOpenChange, refreshEnvs])

  const selectedEnv: PythonEnvironment | null = selection?.environment
    ? (environments.find((e) => e.pythonPath === selection.environment?.pythonPath) ??
      selection.environment)
    : null

  const dotClass = kernelDotClass(selectedEnv, kernelStatus)

  const handleSelectEnv = async (pythonPath: string): Promise<void> => {
    setBusy(true)
    setCustomError(null)
    try {
      const next = await client.selectEnv(courseId, pythonPath, false)
      onSelected(next)
      onOpenChange(false)
    } catch (cause) {
      setCustomError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const handleRemoveCustomEnv = async (pythonPath: string): Promise<void> => {
    setBusy(true)
    setCustomError(null)
    try {
      await client.removeCustomEnv(pythonPath)
      const [discovered, sel] = await Promise.all([
        client.discoverEnvs(),
        client.getEnvSelection(courseId)
      ])
      setEnvironments(discovered)
      onSelected(sel)
    } catch (cause) {
      setCustomError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const handleCustomSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmed = customPath.trim()
    if (!trimmed) {
      setCustomError('Enter an existing Python 3 executable or venv folder path.')
      return
    }
    setCustomError(null)
    setSubmittingCustom(true)
    try {
      const { environment } = await client.addCustomEnv(trimmed)
      const next = await client.selectEnv(courseId, environment.pythonPath, false)
      const discovered = await client.discoverEnvs()
      setEnvironments(discovered)
      onSelected(next)
      setCustomPath('')
      onOpenChange(false)
    } catch (cause) {
      setCustomError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSubmittingCustom(false)
    }
  }

  return (
    <div className="nb-venv-switcher" ref={switcherRef}>
      <button
        type="button"
        className={`nb-venv-pill${open ? ' open' : ''}${
          !selectedEnv ? ' unconfigured' : selectedEnv.status !== 'ready' ? ' has-issue' : ''
        }`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Python environment"
        onClick={() => onOpenChange(!open)}
      >
        <span className={`nb-venv-dot ${dotClass}`} aria-hidden="true" />
        <span className="nb-venv-pill-name">
          {selectedEnv ? selectedEnv.name : 'Select Python Environment'}
        </span>
        {selectedEnv?.pythonVersion && (
          <span className="nb-venv-pill-version">Py {selectedEnv.pythonVersion}</span>
        )}
        <ChevronDownIcon />
      </button>

      {open && (
        <div
          className="nb-venv-popover"
          role="dialog"
          aria-label="Existing Python environments"
        >
          <div className="nb-venv-popover-head">
            <span className="nb-venv-popover-title">Existing Python Environments</span>
            <button
              type="button"
              className="nb-cell-icon-btn"
              aria-label="Rescan Python environments"
              title="Rescan existing Python environments"
              disabled={busy || loading}
              onClick={() => void refreshEnvs()}
            >
              <RefreshIcon />
            </button>
          </div>

          <div className="nb-venv-popover-list">
            {loading && environments.length === 0 ? (
              <div className="nb-venv-popover-empty">Scanning for Python 3 environments…</div>
            ) : environments.length === 0 ? (
              <div className="nb-venv-popover-empty">
                No existing Python 3 interpreters were auto-detected. Enter the path to an existing
                Python 3 executable or virtual environment below.
              </div>
            ) : (
              environments.map((env) => {
                const selected = selectedEnv?.pythonPath === env.pythonPath
                const disabledBusy = busy || submittingCustom
                return (
                  <div
                    key={env.pythonPath}
                    className={`nb-venv-item${selected ? ' selected' : ''}`}
                    data-python-path={env.pythonPath}
                  >
                    <button
                      type="button"
                      className="nb-venv-item-select"
                      disabled={disabledBusy || env.status !== 'ready'}
                      onClick={() => void handleSelectEnv(env.pythonPath)}
                    >
                      <span className="nb-venv-item-top">
                        <span className="nb-venv-item-name">{env.name}</span>
                        <span className="nb-env-kind-tag">{env.kind}</span>
                        {env.pythonVersion && (
                          <span className="nb-venv-item-version">Py {env.pythonVersion}</span>
                        )}
                        <span className={`nb-venv-badge ${env.status}`}>
                          {statusBadgeLabel(env.status)}
                        </span>
                      </span>
                      <span className="nb-venv-item-path" title={env.pythonPath}>
                        {env.pythonPath}
                      </span>
                    </button>

                    {env.isCustom && (
                      <div className="nb-venv-item-actions">
                        <button
                          type="button"
                          className="nb-cell-icon-btn danger"
                          aria-label={`Remove ${env.name}`}
                          title="Remove custom interpreter from list"
                          disabled={disabledBusy}
                          onClick={() => void handleRemoveCustomEnv(env.pythonPath)}
                        >
                          <CloseIcon />
                        </button>
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>

          <form className="nb-custom-env-form" onSubmit={(e) => void handleCustomSubmit(e)}>
            <label className="nb-custom-env-label" htmlFor="oc-custom-python-path">
              Custom existing Python path (executable or venv folder)
            </label>
            <div className="nb-custom-env-row">
              <input
                id="oc-custom-python-path"
                type="text"
                className="nb-custom-env-input"
                value={customPath}
                onChange={(e) => {
                  setCustomPath(e.target.value)
                  if (customError) setCustomError(null)
                }}
                placeholder="/path/to/python3 or /path/to/.venv"
                disabled={submittingCustom || busy}
              />
              <button type="submit" className="pnb-btn" disabled={submittingCustom || busy}>
                {submittingCustom ? 'Checking…' : 'Use path'}
              </button>
            </div>
            {customError && (
              <div className="nb-custom-env-error" role="alert">
                {customError}
              </div>
            )}
          </form>
        </div>
      )}
    </div>
  )
}
