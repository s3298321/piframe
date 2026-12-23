import { useEffect, useRef, useState, type FormEvent, type JSX } from 'react'
import {
  Badge,
  Banner,
  Button,
  Icon,
  IconButton,
  Input,
  StatusDot,
  Toolbar,
  ToolbarGroup,
  ToolbarSeparator,
  type StatusDotTone
} from '@piframe/ui/react'
import type {
  NotebookCellType,
  NotebookKernelStatus,
  PythonEnvStatus,
  PythonEnvironment
} from '../shared/types'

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
  kernelStatus: NotebookKernelStatus | null
): { tone: StatusDotTone; outline?: boolean; pulse?: boolean } {
  if (!selectedEnv) return { tone: 'warn', outline: true }
  if (selectedEnv.status !== 'ready') return { tone: 'err' }
  switch (kernelStatus?.state) {
    case 'idle':
      return { tone: 'ok' }
    case 'starting':
    case 'busy':
      return { tone: 'warn', pulse: true }
    case 'error':
      return { tone: 'err' }
    default:
      return { tone: 'muted' }
  }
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
  const dot = kernelDotProps(selectedEnv, kernelStatus)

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
    <Toolbar className="nb-toolbar" ariaLabel="Notebook controls">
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
          <StatusDot tone={dot.tone} outline={dot.outline} pulse={dot.pulse} />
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
              <IconButton
                icon="refresh"
                size="sm"
                aria-label="Rescan Python environments"
                tooltip="Rescan existing Python environments"
                disabled={busyAction !== null}
                onClick={onRefreshEnvs}
              />
            </div>

            {gateMessage && (
              <Banner tone="warn" role="alert" className="nb-venv-popover-alert">
                {gateMessage}
              </Banner>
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
                            onClick={() => onRemoveCustomEnv(env.pythonPath)}
                          />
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
                <Input
                  id="pnb-custom-python-path"
                  type="text"
                  mono
                  value={customPath}
                  onChange={(e) => {
                    setCustomPath(e.target.value)
                    if (customError) setCustomError(null)
                  }}
                  placeholder="/path/to/python3 or /path/to/.venv"
                  disabled={submittingCustom || busyAction !== null}
                />
                <Button
                  type="submit"
                  variant="primary"
                  disabled={submittingCustom || busyAction !== null}
                >
                  {submittingCustom ? 'Checking…' : 'Use path'}
                </Button>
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

      <ToolbarSeparator />

      <ToolbarGroup>
        <Button
          variant="secondary"
          size="sm"
          icon="playFilled"
          iconSize={12}
          disabled={!readySelected}
          tooltip={readySelected ? 'Run all code cells' : 'Select a Python environment first'}
          onClick={onRunAll}
        >
          Run All
        </Button>
        {isBusy && (
          <Button
            variant="danger-subtle"
            size="sm"
            icon="stopFilled"
            iconSize={12}
            onClick={onInterrupt}
          >
            Interrupt
          </Button>
        )}
        <Button
          variant="ghost"
          ink
          size="sm"
          icon="restart"
          disabled={!readySelected}
          onClick={onRestart}
        >
          Restart Kernel
        </Button>
        <Button
          variant="ghost"
          ink
          size="sm"
          icon="power"
          disabled={!kernelStatus || kernelStatus.state === 'stopped'}
          onClick={onShutdown}
        >
          Shutdown Kernel
        </Button>
        <Button
          variant="ghost"
          ink
          size="sm"
          icon="eraser"
          disabled={!hasOutputs}
          onClick={onClearOutputs}
        >
          Clear Outputs
        </Button>
      </ToolbarGroup>

      <span className="pf-toolbar-spacer" />

      <ToolbarGroup>
        <Button variant="ghost" ink size="sm" icon="plus" onClick={() => onAddCell('code')}>
          Code
        </Button>
        <Button variant="ghost" ink size="sm" icon="plus" onClick={() => onAddCell('markdown')}>
          Markdown
        </Button>
      </ToolbarGroup>
    </Toolbar>
  )
}
