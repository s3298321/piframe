import { useCallback, useEffect, useRef, useState, type FormEvent, type JSX } from 'react'
import {
  Badge,
  Banner,
  Button,
  Icon,
  IconButton,
  Input,
  StatusDot,
  type StatusDotProps
} from '@piframe/ui/react'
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

function kernelDotProps(
  selectedEnv: PythonEnvironment | null,
  kernelStatus: NotebookStatus | null
): StatusDotProps {
  if (!selectedEnv) return { tone: 'warn', outline: true }
  if (selectedEnv.status !== 'ready') return { tone: 'err' }
  if (!kernelStatus) return { tone: 'ok' }
  switch (kernelStatus.kernel) {
    case 'busy':
      return { tone: 'warn', pulse: true }
    case 'starting':
      return { tone: 'warn', pulse: true }
    case 'idle':
      return { tone: 'ok' }
    case 'stopped':
    case 'stopping':
      return { tone: 'muted' }
  }
}

/**
 * Global course Python environment switcher pill + dropdown popover.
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

  const dotProps = kernelDotProps(selectedEnv, kernelStatus)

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
        <StatusDot {...dotProps} />
        <span className="nb-venv-pill-name">
          {selectedEnv ? selectedEnv.name : 'Select Python Environment'}
        </span>
        {selectedEnv?.pythonVersion && (
          <span className="nb-venv-pill-version">Py {selectedEnv.pythonVersion}</span>
        )}
        <Icon name="chevronDown" size={12} />
      </button>

      {open && (
        <div
          className="nb-venv-popover"
          role="dialog"
          aria-label="Existing Python environments"
        >
          <div className="nb-venv-popover-head">
            <span className="nb-venv-popover-title">Existing Python Environments</span>
            <IconButton
              icon="refresh"
              size="sm"
              aria-label="Rescan Python environments"
              tooltip="Rescan existing Python environments"
              disabled={busy || loading}
              onClick={() => void refreshEnvs()}
            />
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
                        <Badge variant="tag" mono>
                          {env.kind}
                        </Badge>
                        {env.pythonVersion && (
                          <span className="nb-venv-item-version">Py {env.pythonVersion}</span>
                        )}
                        <Badge tone={env.status === 'ready' ? 'ok' : 'err'}>
                          {statusBadgeLabel(env.status)}
                        </Badge>
                      </span>
                      <span className="nb-venv-item-path" title={env.pythonPath}>
                        {env.pythonPath}
                      </span>
                    </button>

                    {env.isCustom && (
                      <div className="nb-venv-item-actions">
                        <IconButton
                          icon="close"
                          variant="danger"
                          size="sm"
                          aria-label={`Remove ${env.name}`}
                          tooltip="Remove custom interpreter from list"
                          disabled={disabledBusy}
                          onClick={() => void handleRemoveCustomEnv(env.pythonPath)}
                        />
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
              <Input
                id="oc-custom-python-path"
                type="text"
                controlSize="sm"
                mono
                value={customPath}
                onChange={(e) => {
                  setCustomPath(e.target.value)
                  if (customError) setCustomError(null)
                }}
                placeholder="/path/to/python3 or /path/to/.venv"
                disabled={submittingCustom || busy}
              />
              <Button type="submit" variant="primary" size="sm" disabled={submittingCustom || busy}>
                {submittingCustom ? 'Checking…' : 'Use path'}
              </Button>
            </div>
            {customError && <Banner tone="err">{customError}</Banner>}
          </form>
        </div>
      )}
    </div>
  )
}
