/**
 * Renderer UI module (`prompt.mjs`) for `piframe-private`.
 *
 * Mounted inline in `WorkspaceView` when clicking a locked private file, or inside
 * a modal dialog when setting a vault password for the first time or unlocking
 * before a context action / private-folder write.
 */

import { createStyleManager } from '@piframe/ui/core'
import { createBanner, createButton, createIcon, createPasswordInput } from '@piframe/ui/dom'
import type { FileLayerPromptContext, PrivateActionRpcResult } from '../shared/types'

const STYLE_ID = 'piframe-private-prompt-style'

const STYLES = `
.pf-priv-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px 22px;
  background: var(--card);
  color: var(--fg);
  border: 1px solid var(--border);
  border-radius: var(--pf-radius-xl, 12px);
  font-family: inherit;
  box-sizing: border-box;
}
.pf-priv-card--modal {
  background: transparent;
  border: 0;
  border-radius: 0;
}
.pf-priv-header {
  display: flex;
  align-items: center;
  gap: 10px;
}
.pf-priv-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: var(--pf-radius-md, 8px);
  background: var(--hover-bg);
  color: var(--fg);
  flex: none;
}
.pf-priv-title {
  margin: 0;
  font-size: 1rem;
  font-weight: 650;
  line-height: 1.3;
}
.pf-priv-subtitle {
  margin: 0;
  font-size: 0.82rem;
  line-height: 1.45;
  color: var(--muted);
}
.pf-priv-target {
  font-family: var(--font-mono);
  font-size: 0.76rem;
  padding: 0.08rem 0.3rem;
  border-radius: var(--pf-radius-xs, 4px);
  background: var(--chip-bg);
  color: var(--fg);
}
.pf-priv-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pf-priv-error-slot:empty {
  display: none;
}
.pf-priv-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}
`

const styleManager = createStyleManager(STYLE_ID, STYLES)

function basenameOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  return idx >= 0 ? relPath.slice(idx + 1) : relPath
}

function isInsideModalDialog(container: HTMLElement): boolean {
  return (
    container.closest(
      '.pf-dialog--flush, .file-layer-prompt-dialog, .file-layer-prompt-modal-mount'
    ) !== null
  )
}

export default function mount(container: HTMLElement, ctx: FileLayerPromptContext): () => void {
  const releaseStyles = styleManager.acquire()
  container.innerHTML = ''

  const isSetup = ctx.mode === 'setup'
  const inModal = isInsideModalDialog(container)
  let busy = false

  const card = document.createElement('div')
  card.className = inModal ? 'pf-priv-card pf-priv-card--modal' : 'pf-priv-card'

  const header = document.createElement('div')
  header.className = 'pf-priv-header'

  const iconWrap = document.createElement('span')
  iconWrap.className = 'pf-priv-icon'
  iconWrap.appendChild(createIcon('lock', { size: 16 }))

  const title = document.createElement('h2')
  title.className = 'pf-priv-title'
  title.textContent = isSetup ? 'Set Vault Password' : 'Unlock Private Files'

  header.append(iconWrap, title)

  const subtitle = document.createElement('p')
  subtitle.className = 'pf-priv-subtitle'
  if (ctx.reason) {
    subtitle.textContent = ctx.reason
  } else if (isSetup) {
    subtitle.textContent =
      'Choose a password to encrypt private files in this vault. Only piframe can decrypt them while unlocked.'
  } else if (ctx.targetPath) {
    subtitle.append('Enter your vault password to open ')
    const code = document.createElement('code')
    code.className = 'pf-priv-target'
    code.textContent = basenameOf(ctx.targetPath)
    subtitle.append(code, '.')
  } else {
    subtitle.textContent = 'Enter your vault password to unlock private files for this session.'
  }

  const form = document.createElement('form')
  form.className = 'pf-priv-form'

  const pwField = document.createElement('div')
  pwField.className = 'pf-field'
  const pwLabel = document.createElement('label')
  pwLabel.className = 'pf-field-label'
  pwLabel.textContent = isSetup ? 'Vault password' : 'Password'

  const pwHandle = createPasswordInput({
    autocomplete: isSetup ? 'new-password' : 'current-password',
    placeholder: isSetup ? 'At least 4 characters' : 'Enter vault password',
    ariaLabel: pwLabel.textContent
  })

  pwField.append(pwLabel, pwHandle.element)
  form.appendChild(pwField)

  let confirmHandle: ReturnType<typeof createPasswordInput> | null = null
  if (isSetup) {
    const confirmField = document.createElement('div')
    confirmField.className = 'pf-field'
    const confirmLabel = document.createElement('label')
    confirmLabel.className = 'pf-field-label'
    confirmLabel.textContent = 'Confirm password'
    confirmHandle = createPasswordInput({
      autocomplete: 'new-password',
      placeholder: 'Re-enter vault password',
      ariaLabel: 'Confirm password'
    })
    confirmField.append(confirmLabel, confirmHandle.element)
    form.appendChild(confirmField)

    const warnBanner = createBanner({
      tone: 'warn',
      message:
        'There is no password recovery. If you forget this password, private files cannot be decrypted.'
    })
    form.appendChild(warnBanner)
  }

  const errorSlot = document.createElement('div')
  errorSlot.className = 'pf-priv-error-slot'
  form.appendChild(errorSlot)

  const actions = document.createElement('div')
  actions.className = 'pf-priv-actions'

  let cancelBtn: HTMLButtonElement | null = null
  if (ctx.onCancel) {
    cancelBtn = createButton({
      label: 'Cancel',
      icon: 'close',
      variant: 'secondary',
      onClick: () => {
        if (!busy) ctx.onCancel?.()
      }
    })
    actions.appendChild(cancelBtn)
  }

  const submitBtn = createButton({
    type: 'submit',
    label: isSetup ? 'Set Password & Encrypt' : 'Unlock',
    icon: isSetup ? 'key' : 'unlock',
    variant: 'primary'
  })
  const submitLabel = submitBtn.querySelector<HTMLSpanElement>('.pf-btn-label')!
  actions.appendChild(submitBtn)
  form.appendChild(actions)

  const setError = (msg: string | null): void => {
    if (msg) {
      errorSlot.replaceChildren(createBanner({ tone: 'err', message: msg }))
    } else {
      errorSlot.replaceChildren()
    }
  }

  const setBusy = (next: boolean): void => {
    busy = next
    pwHandle.input.disabled = next
    pwHandle.toggleButton.disabled = next
    if (confirmHandle) {
      confirmHandle.input.disabled = next
      confirmHandle.toggleButton.disabled = next
    }
    submitBtn.disabled = next
    if (cancelBtn) cancelBtn.disabled = next
    submitLabel.textContent = next
      ? isSetup
        ? 'Encrypting…'
        : 'Unlocking…'
      : isSetup
        ? 'Set Password & Encrypt'
        : 'Unlock'
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (busy) return
    const password = pwHandle.input.value
    if (!password) {
      setError('Please enter a password.')
      pwHandle.input.focus()
      return
    }
    if (isSetup) {
      if (password.length < 4) {
        setError('Password must be at least 4 characters.')
        pwHandle.input.focus()
        return
      }
      if (confirmHandle && password !== confirmHandle.input.value) {
        setError('Passwords do not match.')
        confirmHandle.input.focus()
        return
      }
    }

    setError(null)
    setBusy(true)

    const method = isSetup ? 'private.setupPassword' : 'private.unlock'
    void ctx.rpc
      .call<PrivateActionRpcResult>(method, { password })
      .then((res) => {
        if (!res?.ok) {
          setBusy(false)
          setError(
            res?.error || (isSetup ? 'Failed to set password.' : 'Incorrect vault password.')
          )
          pwHandle.input.select()
          pwHandle.input.focus()
          return
        }
        ctx.onComplete()
      })
      .catch((err: unknown) => {
        setBusy(false)
        setError(err instanceof Error ? err.message : String(err))
      })
  })

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && ctx.onCancel && !busy) {
      event.preventDefault()
      ctx.onCancel()
    }
  }
  document.addEventListener('keydown', onKeyDown)

  card.append(header, subtitle, form)
  container.appendChild(card)
  const focusTimer = window.setTimeout(() => pwHandle.input.focus(), 0)

  return () => {
    window.clearTimeout(focusTimer)
    document.removeEventListener('keydown', onKeyDown)
    container.innerHTML = ''
    releaseStyles()
  }
}
