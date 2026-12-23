import { useEffect, useRef, type JSX } from 'react'
import { Button, Dialog } from '@piframe/ui/react'

export interface VaultTrustDialogProps {
  vaultName: string
  vaultPath: string
  detectedPaths?: string[]
  busy?: boolean
  onTrust: () => void
  onDecline: () => void
}

/**
 * First-time vault trust prompt shown when a vault has no saved trust decision yet.
 * Focus starts on "Don't trust" so a stray Enter does not accidentally grant trust.
 */
export default function VaultTrustDialog({
  vaultName,
  vaultPath,
  detectedPaths = [],
  busy = false,
  onTrust,
  onDecline
}: VaultTrustDialogProps): JSX.Element {
  const declineRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    declineRef.current?.focus()
  }, [])

  return (
    <Dialog
      role="alertdialog"
      className="vault-trust-dialog"
      ariaLabelledBy="piframe-vault-trust-title"
      ariaDescribedBy="piframe-vault-trust-detail"
      dismissible={!busy}
      onClose={onDecline}
    >
      <h2 id="piframe-vault-trust-title" className="pf-dialog-title">
        Trust this vault?
      </h2>
      <div className="vault-trust-path" title={vaultPath}>
        <strong>{vaultName}</strong>
        <span>{vaultPath}</span>
      </div>
      <p id="piframe-vault-trust-detail" className="pf-dialog-detail">
        Existing Pi extensions in this vault will be loaded, and files in this folder can be
        accessed by the agent and by installed extensions.
      </p>
      {detectedPaths.length > 0 && (
        <p className="vault-trust-detected">
          Detected in this vault:{' '}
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
          Trust vault
        </Button>
      </div>
    </Dialog>
  )
}
