import type { JSX } from 'react'
import type { BinaryWarningResult } from '@shared/types'
import { WorkspaceIcon } from './icons'

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MiB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`
  return `${bytes} B`
}

function reasonDescription(file: BinaryWarningResult): string {
  const size = formatBytes(file.size)
  switch (file.reason) {
    case 'too-large':
      return `File is large (${size}) and was not opened as text automatically.`
    case 'invalid-utf8':
      return `Invalid UTF-8 encoding (${size}). Opening as UTF-8 may display replacement characters.`
    default:
      return `Binary file detected (${size}). Opening as UTF-8 may display unreadable characters.`
  }
}

/** Warning card for binary / oversized / invalid-UTF-8 files with explicit UTF-8 override. */
export function BinaryWarningView({
  file,
  loading,
  onForceOpenUtf8
}: {
  file: BinaryWarningResult
  loading?: boolean
  onForceOpenUtf8: () => void
}): JSX.Element {
  return (
    <div className="writing-file-view">
      <div className="writing-file-card" role="alert">
        <WorkspaceIcon name="warning" className="writing-file-card-icon" size={28} />
        <h2>{file.name}</h2>
        <p>{reasonDescription(file)}</p>
        <div className="writing-file-card-actions">
          <button
            type="button"
            className="action-button secondary"
            disabled={loading}
            onClick={onForceOpenUtf8}
          >
            {loading ? 'Opening…' : 'Still open as UTF-8'}
          </button>
        </div>
      </div>
    </div>
  )
}
