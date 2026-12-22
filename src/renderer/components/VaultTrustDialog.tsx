import { useEffect, useRef } from 'react'
import type { JSX } from 'react'
import { createPortal } from 'react-dom'
import ActionButton from './ActionButton'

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
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault()
        onDecline()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [busy, onDecline])

  return createPortal(
    <div className="dialog-backdrop" role="presentation">
      <div
        className="dialog vault-trust-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="piframe-vault-trust-title"
        aria-describedby="piframe-vault-trust-detail"
      >
        <h2 id="piframe-vault-trust-title">Trust this vault?</h2>
        <div className="vault-trust-path" title={vaultPath}>
          <strong>{vaultName}</strong>
          <span>{vaultPath}</span>
        </div>
        <p id="piframe-vault-trust-detail">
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
        <div className="actions">
          <ActionButton
            ref={declineRef}
            icon="close"
            className="secondary dialog-cancel"
            disabled={busy}
            onClick={onDecline}
          >
            Don&apos;t trust
          </ActionButton>
          <ActionButton icon="check" disabled={busy} onClick={onTrust}>
            Trust vault
          </ActionButton>
        </div>
      </div>
    </div>,
    document.body
  )
}
