import { useEffect, useRef, useState, type FormEvent, type JSX } from 'react'
import type {
  NotebookCellType,
  NotebookKernelStatus,
  PythonEnvStatus,
  PythonEnvironment
} from '../shared/types'
import { Icon } from './icons'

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
  kernelStatus: NotebookKernelStatus | null
): string {
  if (!selectedEnv) return 'none'
  if (selectedEnv.status !== 'ready') return 'error'
  return kernelStatus?.state ?? 'stopped'
}

export interface NotebookToolbarProps {
  environments: PythonEnvironment[]
  selectedEnv: PythonEnvironment | null
  kernelStatus: NotebookKernelStatus | null
  pickerOpen: boolean
  gateMessage: string | null
  busyAction: string | null
  hasOutputs: boolean
  onTogglePicker: () => void
  onClosePicker: () => void
  onRefreshEnvs: () => void
  onSelectEnv: (pythonPath: string) => void
  onAddCustomPath: (pythonPath: string) => Promise<void>
  onRemoveCustomEnv: (pythonPath: string) => void
  onRunAll: () => void
  onInterrupt: () => void
  onRestart: () => void
  onShutdown: () => void
  onClearOutputs: () => void
  onAddCell: (cellType: NotebookCellType) => void
}

/**
 * Sticky Jupyter notebook toolbar with existing Python environment picker,
 * custom interpreter path input, kernel controls, and cell actions.
 */
export function NotebookToolbar({
  environments,
  selectedEnv,
  kernelStatus,
  pickerOpen,
  gateMessage,
  busyAction,
  hasOutputs,
  onTogglePicker,
  onClosePicker,
  onRefreshEnvs,
  onSelectEnv,
  onAddCustomPath,
  onRemoveCustomEnv,
  onRunAll,
  onInterrupt,
  onRestart,
  onShutdown,
  onClearOutputs,
  onAddCell
}: NotebookToolbarProps): JSX.Element {
  const switcherRef = useRef<HTMLDivElement>(null)
  const [customPath, setCustomPath] = useState('')
  const [customError, setCustomError] = useState<string | null>(null)
  const [submittingCustom, setSubmittingCustom] = useState(false)

  useEffect(() => {
    if (!pickerOpen) {
      setCustomError(null)
      return
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (switcherRef.current && !switcherRef.current.contains(event.target as Node)) {
        onClosePicker()
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClosePicker()
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [pickerOpen, onClosePicker])

  const isBusy = kernelStatus?.state === 'busy' || kernelStatus?.state === 'starting'
  const readySelected = selectedEnv !== null && selectedEnv.status === 'ready'
  const dotClass = kernelDotClass(selectedEnv, kernelStatus)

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
      await onAddCustomPath(trimmed)
      setCustomPath('')
    } catch (cause: unknown) {
      setCustomError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSubmittingCustom(false)
    }
  }

  return (
    <div className="nb-toolbar" role="toolbar" aria-label="Notebook controls">
      <div className="nb-venv-switcher" ref={switcherRef}>
        <button
          type="button"
          className={`nb-venv-pill${pickerOpen ? ' open' : ''}${
            !selectedEnv ? ' unconfigured' : selectedEnv.status !== 'ready' ? ' has-issue' : ''
          }`}
          aria-expanded={pickerOpen}
          aria-haspopup="dialog"
          aria-label="Python environment"
          onClick={onTogglePicker}
        >
          <span className={`nb-venv-dot ${dotClass}`} aria-hidden="true" />
          <span className="nb-venv-pill-name">
            {selectedEnv ? selectedEnv.name : 'Select Python Environment'}
          </span>
          {selectedEnv?.pythonVersion && (
            <span className="nb-venv-pill-version">Py {selectedEnv.pythonVersion}</span>
          )}
          <Icon name="chevronDown" size={12} />
        </button>

        {pickerOpen && (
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
                disabled={busyAction !== null}
                onClick={onRefreshEnvs}
              >
                <Icon name="refresh" size={13} />
              </button>
            </div>

            {gateMessage && (
              <div className="nb-venv-popover-alert" role="alert">
                {gateMessage}
              </div>
            )}

            <div className="nb-venv-popover-list">
              {environments.length === 0 ? (
                <div className="nb-venv-popover-empty">
                  No existing Python 3 interpreters were auto-detected. Enter the path to an
                  existing Python 3 executable or virtual environment below.
                </div>
              ) : (
                environments.map((env) => {
                  const selected = selectedEnv?.pythonPath === env.pythonPath
                  const disabledBusy = busyAction !== null || submittingCustom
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
                        onClick={() => onSelectEnv(env.pythonPath)}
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
                            onClick={() => onRemoveCustomEnv(env.pythonPath)}
                          >
                            <Icon name="close" size={13} />
                          </button>
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </div>

            <form className="nb-custom-env-form" onSubmit={(e) => void handleCustomSubmit(e)}>
              <label className="nb-custom-env-label" htmlFor="pnb-custom-python-path">
                Custom existing Python path (executable or venv folder)
              </label>
              <div className="nb-custom-env-row">
                <input
                  id="pnb-custom-python-path"
                  type="text"
                  className="nb-custom-env-input"
                  value={customPath}
                  onChange={(e) => {
                    setCustomPath(e.target.value)
                    if (customError) setCustomError(null)
                  }}
                  placeholder="/path/to/python3 or /path/to/.venv"
                  disabled={submittingCustom || busyAction !== null}
                />
                <button
                  type="submit"
                  className="pnb-btn"
                  disabled={submittingCustom || busyAction !== null}
                >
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

      <span className="nb-toolbar-sep" aria-hidden="true" />

      <div className="nb-toolbar-group">
        <button
          type="button"
          className="pnb-btn secondary"
          disabled={!readySelected}
          title={readySelected ? 'Run all code cells' : 'Select a Python environment first'}
          onClick={onRunAll}
        >
          <Icon name="play" size={12} />
          <span>Run All</span>
        </button>
        {isBusy && (
          <button type="button" className="pnb-btn danger" onClick={onInterrupt}>
            <Icon name="stop" size={12} />
            <span>Interrupt</span>
          </button>
        )}
        <button
          type="button"
          className="pnb-btn ghost"
          disabled={!readySelected}
          onClick={onRestart}
        >
          <Icon name="restart" size={13} />
          <span>Restart Kernel</span>
        </button>
        <button
          type="button"
          className="pnb-btn ghost"
          disabled={!kernelStatus || kernelStatus.state === 'stopped'}
          onClick={onShutdown}
        >
          <Icon name="power" size={13} />
          <span>Shutdown Kernel</span>
        </button>
        <button
          type="button"
          className="pnb-btn ghost"
          disabled={!hasOutputs}
          onClick={onClearOutputs}
        >
          <Icon name="eraser" size={13} />
          <span>Clear Outputs</span>
        </button>
      </div>

      <span className="nb-toolbar-spacer" />

      <div className="nb-toolbar-group">
        <button type="button" className="pnb-btn ghost" onClick={() => onAddCell('code')}>
          <Icon name="plus" size={13} />
          <span>Code</span>
        </button>
        <button type="button" className="pnb-btn ghost" onClick={() => onAddCell('markdown')}>
          <Icon name="plus" size={13} />
          <span>Markdown</span>
        </button>
      </div>
    </div>
  )
}
