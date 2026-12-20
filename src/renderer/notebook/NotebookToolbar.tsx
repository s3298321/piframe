import { useEffect, useRef, type JSX } from 'react'
import type {
  BundledPythonStatus,
  NotebookCellType,
  NotebookKernelStatus,
  VenvHealthStatus,
  VenvRecord
} from '@shared/types'
import ActionButton from '../components/ActionButton'
import { WorkspaceIcon } from '../workspace/icons'

function statusBadgeLabel(status: VenvHealthStatus): string {
  switch (status) {
    case 'ready':
      return 'ready'
    case 'needs-repair':
      return 'needs-repair'
    case 'missing':
      return 'missing'
    case 'invalid':
      return 'invalid'
  }
}

function kernelDotClass(boundVenv: VenvRecord | null, kernelStatus: NotebookKernelStatus | null): string {
  if (!boundVenv) return 'none'
  if (boundVenv.status !== 'ready') return 'error'
  return kernelStatus?.state ?? 'stopped'
}

export interface NotebookToolbarProps {
  venvs: VenvRecord[]
  boundVenv: VenvRecord | null
  bundledStatus: BundledPythonStatus | null
  kernelStatus: NotebookKernelStatus | null
  pickerOpen: boolean
  gateMessage: string | null
  busyAction: string | null
  hasOutputs: boolean
  onTogglePicker: () => void
  onClosePicker: () => void
  onSelectVenv: (venvPath: string) => void
  onOpenCreateVenv: () => void
  onLocateExistingVenv: () => void
  onRepairVenv: (venvPath: string) => void
  onRemoveVenv: (venvPath: string) => void
  onRunAll: () => void
  onInterrupt: () => void
  onRestart: () => void
  onClearOutputs: () => void
  onAddCell: (cellType: NotebookCellType) => void
}

/** Sticky Jupyter notebook toolbar with venv switcher pill/popover, kernel controls, and cell creation actions. */
export function NotebookToolbar({
  venvs,
  boundVenv,
  bundledStatus,
  kernelStatus,
  pickerOpen,
  gateMessage,
  busyAction,
  hasOutputs,
  onTogglePicker,
  onClosePicker,
  onSelectVenv,
  onOpenCreateVenv,
  onLocateExistingVenv,
  onRepairVenv,
  onRemoveVenv,
  onRunAll,
  onInterrupt,
  onRestart,
  onClearOutputs,
  onAddCell
}: NotebookToolbarProps): JSX.Element {
  const switcherRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!pickerOpen) return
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
  const readyBound = boundVenv !== null && boundVenv.status === 'ready'
  const dotClass = kernelDotClass(boundVenv, kernelStatus)

  return (
    <div className="nb-toolbar" role="toolbar" aria-label="Notebook controls">
      <div className="nb-venv-switcher" ref={switcherRef}>
        <button
          type="button"
          className={`nb-venv-pill${pickerOpen ? ' open' : ''}${
            !boundVenv ? ' unconfigured' : boundVenv.status !== 'ready' ? ' has-issue' : ''
          }`}
          aria-expanded={pickerOpen}
          aria-haspopup="dialog"
          aria-label="Python environment"
          onClick={onTogglePicker}
        >
          <span className={`nb-venv-dot ${dotClass}`} aria-hidden="true" />
          <span className="nb-venv-pill-name">
            {boundVenv ? boundVenv.name : 'Select Environment'}
          </span>
          {boundVenv?.pythonVersion && (
            <span className="nb-venv-pill-version">Py {boundVenv.pythonVersion}</span>
          )}
          <WorkspaceIcon name="chevronDown" size={12} />
        </button>

        {pickerOpen && (
          <div className="nb-venv-popover" role="dialog" aria-label="Python virtual environments">
            <div className="nb-venv-popover-head">
              <span className="nb-venv-popover-title">Virtual Environments</span>
              {bundledStatus?.available && (
                <span className="meta">Bundled Py {bundledStatus.version}</span>
              )}
            </div>

            {gateMessage && (
              <div className="nb-venv-popover-alert" role="alert">
                {gateMessage}
              </div>
            )}

            <div className="nb-venv-popover-list">
              {venvs.length === 0 ? (
                <div className="nb-venv-popover-empty">
                  No virtual environments registered in this vault yet. Create a new venv or add an existing one from disk.
                </div>
              ) : (
                venvs.map((venv) => {
                  const selected = boundVenv?.path === venv.path
                  const disabledBusy = busyAction !== null
                  return (
                    <div
                      key={venv.path}
                      className={`nb-venv-item${selected ? ' selected' : ''}`}
                      data-venv-path={venv.path}
                    >
                      <button
                        type="button"
                        className="nb-venv-item-select"
                        disabled={disabledBusy}
                        onClick={() => onSelectVenv(venv.path)}
                      >
                        <span className="nb-venv-item-top">
                          <span className="nb-venv-item-name">{venv.name}</span>
                          {venv.pythonVersion && (
                            <span className="nb-venv-item-version">Py {venv.pythonVersion}</span>
                          )}
                          <span className={`nb-venv-badge ${venv.status}`}>
                            {statusBadgeLabel(venv.status)}
                          </span>
                        </span>
                        <span className="nb-venv-item-path" title={venv.path}>
                          {venv.path}
                        </span>
                      </button>

                      <div className="nb-venv-item-actions">
                        {venv.status === 'needs-repair' && (
                          <button
                            type="button"
                            className="action-button secondary"
                            disabled={disabledBusy}
                            onClick={() => onRepairVenv(venv.path)}
                          >
                            Repair
                          </button>
                        )}
                        <button
                          type="button"
                          className="nb-cell-icon-btn danger"
                          aria-label={`Remove ${venv.name} from list`}
                          title="Remove from vault list (keeps files on disk)"
                          disabled={disabledBusy}
                          onClick={() => onRemoveVenv(venv.path)}
                        >
                          <WorkspaceIcon name="close" size={13} />
                        </button>
                      </div>
                    </div>
                  )
                })
              )}
            </div>

            <div className="nb-venv-popover-foot">
              <ActionButton
                icon="plus"
                disabled={busyAction !== null}
                onClick={onOpenCreateVenv}
              >
                New venv
              </ActionButton>
              <ActionButton
                icon="folderOpen"
                className="secondary"
                disabled={busyAction !== null}
                onClick={onLocateExistingVenv}
              >
                Add venv
              </ActionButton>
            </div>
          </div>
        )}
      </div>

      <span className="nb-toolbar-sep" aria-hidden="true" />

      <div className="nb-toolbar-group">
        <ActionButton icon="play" className="secondary" onClick={onRunAll}>
          Run All
        </ActionButton>
        {isBusy && (
          <ActionButton icon="stop" className="secondary danger" onClick={onInterrupt}>
            Interrupt
          </ActionButton>
        )}
        <ActionButton
          icon="restart"
          className="ghost"
          disabled={!readyBound}
          onClick={onRestart}
        >
          Restart Kernel
        </ActionButton>
        <ActionButton
          icon="eraser"
          className="ghost"
          disabled={!hasOutputs}
          onClick={onClearOutputs}
        >
          Clear Outputs
        </ActionButton>
      </div>

      <span className="nb-toolbar-spacer" />

      <div className="nb-toolbar-group">
        <ActionButton icon="plus" className="ghost nb-toolbar-add" onClick={() => onAddCell('code')}>
          Code
        </ActionButton>
        <ActionButton icon="plus" className="ghost nb-toolbar-add" onClick={() => onAddCell('markdown')}>
          Markdown
        </ActionButton>
      </div>
    </div>
  )
}
