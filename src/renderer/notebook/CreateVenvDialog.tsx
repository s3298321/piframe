import { useEffect, useRef, useState, type FormEvent, type JSX } from 'react'
import { createPortal } from 'react-dom'
import type { BundledPythonStatus, VenvProgressEvent, VenvRecord } from '@shared/types'
import ActionButton from '../components/ActionButton'

function joinPreviewPath(parentDir: string, name: string): string {
  const cleanParent = parentDir.trim().replace(/\/+$/, '')
  const cleanName = name.trim()
  if (!cleanParent) return cleanName
  if (!cleanName) return cleanParent
  return `${cleanParent}/${cleanName}`
}

function validateVenvName(name: string): string | null {
  const trimmed = name.trim()
  if (!trimmed) return 'Environment folder name cannot be empty.'
  if (trimmed === '.' || trimmed === '..') return 'Environment folder name cannot be "." or "..".'
  if (/[\\/\u0000-\u001f]/.test(trimmed)) return 'Environment folder name cannot contain path separators.'
  return null
}

export interface CreateVenvDialogProps {
  open: boolean
  vaultPath: string
  bundledStatus: BundledPythonStatus | null
  onCreated: (venv: VenvRecord) => void
  onClose: () => void
}

/** Portal modal dialog to create a Python virtual environment at a Finder-chosen location (defaulting to vault root). */
export function CreateVenvDialog({
  open,
  vaultPath,
  bundledStatus,
  onCreated,
  onClose
}: CreateVenvDialogProps): JSX.Element | null {
  const [parentDir, setParentDir] = useState(vaultPath)
  const [name, setName] = useState('.venv')
  const [creating, setCreating] = useState(false)
  const [progress, setProgress] = useState<VenvProgressEvent | null>(null)
  const [error, setError] = useState<string | null>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setParentDir(vaultPath)
    setName('.venv')
    setCreating(false)
    setProgress(null)
    setError(null)
    const timer = setTimeout(() => nameInputRef.current?.select(), 0)
    return () => clearTimeout(timer)
  }, [open, vaultPath])

  useEffect(() => {
    if (!open) return
    const offProgress = window.piframe.venvs.onProgress((event) => {
      setProgress(event)
    })
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !creating) {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      offProgress()
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, creating, onClose])

  if (!open) return null

  const previewPath = joinPreviewPath(parentDir, name)
  const nameError = validateVenvName(name)
  const bundledUnavailable = bundledStatus !== null && !bundledStatus.available

  const handlePickLocation = async (): Promise<void> => {
    if (creating) return
    setError(null)
    try {
      const picked = await window.piframe.venvs.pickLocation(parentDir.trim() || vaultPath)
      if (picked) setParentDir(picked)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (creating) return
    const trimmedParent = parentDir.trim()
    const trimmedName = name.trim()
    if (!trimmedParent) {
      setError('Choose a parent directory for the virtual environment.')
      return
    }
    const validationError = validateVenvName(trimmedName)
    if (validationError) {
      setError(validationError)
      return
    }

    setCreating(true)
    setError(null)
    setProgress({
      targetPath: joinPreviewPath(trimmedParent, trimmedName),
      stage: 'creating',
      message: 'Creating virtual environment…'
    })

    try {
      const created = await window.piframe.venvs.create({
        parentDir: trimmedParent,
        name: trimmedName
      })
      onCreated(created)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setProgress(null)
      setCreating(false)
    }
  }

  return createPortal(
    <div
      className="dialog-backdrop"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && !creating) {
          event.preventDefault()
          onClose()
        }
      }}
    >
      <div
        className="dialog nb-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="piframe-create-venv-title"
      >
        <h2 id="piframe-create-venv-title">Create Python Virtual Environment</h2>
        <p>
          {bundledStatus?.available
            ? `Creates an isolated virtual environment using bundled Python ${bundledStatus.version}.`
            : 'Creates an isolated Python virtual environment and binds it to this notebook.'}
        </p>

        {bundledUnavailable && (
          <div className="nb-dialog-error" role="alert">
            {bundledStatus.error || 'Bundled Python runtime is unavailable.'}
          </div>
        )}

        <form onSubmit={(event) => void handleSubmit(event)}>
          <div className="nb-dialog-field">
            <label className="nb-dialog-label" htmlFor="nb-venv-location">
              Location
            </label>
            <div className="nb-dialog-location-row">
              <input
                id="nb-venv-location"
                type="text"
                value={parentDir}
                disabled={creating}
                onChange={(event) => setParentDir(event.target.value)}
                aria-label="Virtual environment parent folder"
              />
              <ActionButton
                icon="folderOpen"
                className="secondary"
                disabled={creating}
                onClick={() => void handlePickLocation()}
              >
                Choose in Finder…
              </ActionButton>
            </div>
          </div>

          <div className="nb-dialog-field">
            <label className="nb-dialog-label" htmlFor="nb-venv-name">
              Environment folder name
            </label>
            <input
              ref={nameInputRef}
              id="nb-venv-name"
              type="text"
              value={name}
              disabled={creating}
              placeholder=".venv"
              onChange={(event) => {
                setName(event.target.value)
                setError(null)
              }}
            />
          </div>

          <div className="nb-dialog-preview">
            <span className="nb-dialog-preview-label">Full path</span>
            <code data-testid="create-venv-preview">{previewPath}</code>
          </div>

          {creating && progress && (
            <div className="nb-dialog-progress" role="status">
              <span className="nb-venv-dot starting" aria-hidden="true" />
              <span>{progress.message}</span>
            </div>
          )}

          {error && (
            <div className="nb-dialog-error" role="alert">
              {error}
            </div>
          )}

          <div className="actions">
            <ActionButton
              icon="close"
              className="secondary"
              disabled={creating}
              onClick={onClose}
            >
              Cancel
            </ActionButton>
            <ActionButton
              type="submit"
              icon="plus"
              disabled={creating || bundledUnavailable || Boolean(nameError) || !parentDir.trim()}
            >
              {creating ? 'Creating…' : 'Create Venv'}
            </ActionButton>
          </div>
        </form>
      </div>
    </div>,
    document.body
  )
}
