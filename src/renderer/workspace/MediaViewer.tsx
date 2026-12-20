import { useState, type JSX } from 'react'
import type { MediaFileContentResult } from '@shared/types'
import { WorkspaceIcon } from './icons'

/** Standalone image and video viewer served via `piframe-asset://`. */
export function MediaViewer({ file }: { file: MediaFileContentResult }): JSX.Element {
  const [broken, setBroken] = useState(false)

  if (broken) {
    return (
      <div className="writing-file-view">
        <div className="writing-file-card" role="alert">
          <WorkspaceIcon name="warning" className="writing-file-card-icon" size={28} />
          <h2>{file.name}</h2>
          <p>This media file could not be displayed.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="writing-file-view">
      {file.kind === 'image' ? (
        <img src={file.url} alt={file.name} onError={() => setBroken(true)} />
      ) : (
        <video src={file.url} controls onError={() => setBroken(true)} />
      )}
    </div>
  )
}
