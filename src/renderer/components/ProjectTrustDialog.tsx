import { useEffect, useRef, type JSX } from 'react'
import { Button, Dialog } from '@piframe/ui/react'

export interface ProjectTrustDialogProps {
  projectName: string
  projectPath: string
  detectedPaths?: string[]
  busy?: boolean
  onTrust: () => void
  onDecline: () => void
}

/**
 * First-time project trust prompt shown when a project has no saved trust decision yet.
 * Focus starts on "Don't trust" so a stray Enter does not accidentally grant trust.
 */
export default function ProjectTrustDialog({
  projectName,
  projectPath,
  detectedPaths = [],
  busy = false,
  onTrust,
  onDecline
}: ProjectTrustDialogProps): JSX.Element {
  const declineRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    declineRef.current?.focus()
  }, [])

  return (
    <Dialog
      role="alertdialog"
      className="project-trust-dialog"
      ariaLabelledBy="piframe-project-trust-title"
      ariaDescribedBy="piframe-project-trust-detail"
      dismissible={!busy}
      onClose={onDecline}
    >
      <h2 id="piframe-project-trust-title" className="pf-dialog-title">
        Trust this project?
      </h2>
      <div className="project-trust-path" title={projectPath}>
        <strong>{projectName}</strong>
        <span>{projectPath}</span>
      </div>
      <p id="piframe-project-trust-detail" className="pf-dialog-detail">
        Existing Pi extensions in this project will be loaded, and files in this folder can be
        accessed by the agent and by installed extensions.
      </p>
      {detectedPaths.length > 0 && (
        <p className="project-trust-detected">
          Detected in this project:{' '}
          {detectedPaths.map((rel, index) => (
            <span key={rel}>
              {index > 0 ? ', ' : ''}
              <code>{rel}</code>
            </span>
          ))}
        </p>
      )}
      <div className="pf-dialog-actions actions">
        <Button
          ref={declineRef}
          variant="secondary"
          icon="close"
          className="dialog-cancel"
          disabled={busy}
          onClick={onDecline}
        >
          Don&apos;t trust
        </Button>
        <Button icon="check" disabled={busy} onClick={onTrust}>
          Trust project
        </Button>
      </div>
    </Dialog>
  )
}
