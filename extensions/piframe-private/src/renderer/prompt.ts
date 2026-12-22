/**
 * Renderer UI module (`prompt.mjs`) for `piframe-private`.
 *
 * Mounted inline in `WorkspaceView` when clicking a locked private file, or inside
 * a modal dialog when setting a vault password for the first time or unlocking
 * before a context action / private-folder write.
 */

import type { FileLayerPromptContext, PrivateActionRpcResult } from '../shared/types'

const STYLE_ID = 'piframe-private-prompt-style'

const STYLES = `
.pf-priv-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px 22px;
  background: var(--card, #181818);
  color: var(--fg, #ececec);
  border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
  border-radius: 12px;
  font-family: inherit;
  box-sizing: border-box;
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
  border-radius: 8px;
  background: var(--hover, rgba(255, 255, 255, 0.06));
  color: var(--fg, #ececec);
  flex: none;
}
.pf-priv-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.3;
}
.pf-priv-subtitle {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--muted, #9a9a9a);
}
.pf-priv-target {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--hover, rgba(255, 255, 255, 0.06));
  color: var(--fg, #ececec);
}
.pf-priv-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pf-priv-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.pf-priv-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--muted, #9a9a9a);
}
.pf-priv-input-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
}
input.pf-priv-input {
  flex: 1;
  min-width: 0;
  width: 100%;
  height: 28px;
  box-sizing: border-box;
  padding: 0 9px;
  border-radius: 5px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.14));
  background: var(--bg, #111110);
  color: var(--fg, #ececec);
  font-size: 12.5px;
  line-height: 28px;
  outline: none;
}
input.pf-priv-input:focus {
  border-color: var(--accent, #5b8def);
}
button.pf-priv-toggle {
  flex: none;
  height: 28px;
  min-height: 28px;
  padding: 0 9px;
}
.pf-priv-warn {
  margin: 0;
  padding: 8px 10px;
  border-radius: 7px;
  background: rgba(234, 179, 8, 0.1);
  border: 1px solid rgba(234, 179, 8, 0.25);
  font-size: 12px;
  line-height: 1.45;
  color: var(--fg, #ececec);
}
.pf-priv-error {
  margin: 0;
  font-size: 12.5px;
  color: var(--err, #ef4444);
}
.pf-priv-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}
`

function ensureStyles(): void {
  const existing = document.getElementById(STYLE_ID)
  if (existing) {
    existing.textContent = STYLES
    return
  }
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = STYLES
  document.head.appendChild(style)
}

function createButtonIcon(kind: 'lock' | 'unlock' | 'key' | 'close'): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('class', 'action-button-icon')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.7')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')

  if (kind === 'close') {
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('d', 'm6 6 12 12M6 18 18 6')
    svg.appendChild(path)
    return svg
  }
  if (kind === 'key') {
    const circle = document.createElementNS(ns, 'circle')
    circle.setAttribute('cx', '8')
    circle.setAttribute('cy', '8')
    circle.setAttribute('r', '5')
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('d', 'm12 12 9 9m-3-3 3-3m-6 0 3-3')
    svg.append(circle, path)
    return svg
  }
  const rect = document.createElementNS(ns, 'rect')
  rect.setAttribute('x', '4')
  rect.setAttribute('y', '10')
  rect.setAttribute('width', '16')
  rect.setAttribute('height', '11')
  rect.setAttribute('rx', '2')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute(
    'd',
    kind === 'lock' ? 'M8 10V7a4 4 0 0 1 8 0v3M12 14v3' : 'M8 10V7a4 4 0 0 1 7.4-2.1M12 14v3'
  )
  svg.append(rect, path)
  return svg
}

function basenameOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  return idx >= 0 ? relPath.slice(idx + 1) : relPath
}

function lockIconSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '16')
  svg.setAttribute('height', '16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.8')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')

  const rect = document.createElementNS(ns, 'rect')
  rect.setAttribute('x', '4')
  rect.setAttribute('y', '10')
  rect.setAttribute('width', '16')
  rect.setAttribute('height', '11')
  rect.setAttribute('rx', '2')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', 'M8 10V7a4 4 0 0 1 8 0v3M12 14v3')
  svg.append(rect, path)
  return svg
}

export default function mount(container: HTMLElement, ctx: FileLayerPromptContext): () => void {
  ensureStyles()
  container.innerHTML = ''

  const isSetup = ctx.mode === 'setup'
  let busy = false
  let showPassword = false

  const card = document.createElement('div')
  card.className = 'pf-priv-card'

  const header = document.createElement('div')
  header.className = 'pf-priv-header'

  const iconWrap = document.createElement('span')
  iconWrap.className = 'pf-priv-icon'
  iconWrap.appendChild(lockIconSvg())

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
  pwField.className = 'pf-priv-field'
  const pwLabel = document.createElement('label')
  pwLabel.className = 'pf-priv-label'
  pwLabel.textContent = isSetup ? 'Vault password' : 'Password'
  const pwWrap = document.createElement('div')
  pwWrap.className = 'pf-priv-input-wrap'

  const pwInput = document.createElement('input')
  pwInput.className = 'pf-priv-input'
  pwInput.type = 'password'
  pwInput.autocomplete = isSetup ? 'new-password' : 'current-password'
  pwInput.placeholder = isSetup ? 'At least 4 characters' : 'Enter vault password'
  pwInput.setAttribute('aria-label', pwLabel.textContent)

  const toggleBtn = document.createElement('button')
  toggleBtn.type = 'button'
  toggleBtn.className = 'action-button secondary pf-priv-toggle'
  toggleBtn.textContent = 'Show'
  toggleBtn.addEventListener('click', () => {
    showPassword = !showPassword
    const nextType = showPassword ? 'text' : 'password'
    pwInput.type = nextType
    if (confirmInput) confirmInput.type = nextType
    toggleBtn.textContent = showPassword ? 'Hide' : 'Show'
  })

  pwWrap.append(pwInput, toggleBtn)
  pwField.append(pwLabel, pwWrap)
  form.appendChild(pwField)

  let confirmInput: HTMLInputElement | null = null
  if (isSetup) {
    const confirmField = document.createElement('div')
    confirmField.className = 'pf-priv-field'
    const confirmLabel = document.createElement('label')
    confirmLabel.className = 'pf-priv-label'
    confirmLabel.textContent = 'Confirm password'
    confirmInput = document.createElement('input')
    confirmInput.className = 'pf-priv-input'
    confirmInput.type = 'password'
    confirmInput.autocomplete = 'new-password'
    confirmInput.placeholder = 'Re-enter vault password'
    confirmInput.setAttribute('aria-label', 'Confirm password')
    confirmField.append(confirmLabel, confirmInput)
    form.appendChild(confirmField)

    const warn = document.createElement('p')
    warn.className = 'pf-priv-warn'
    warn.textContent =
      'There is no password recovery. If you forget this password, private files cannot be decrypted.'
    form.appendChild(warn)
  }

  const errorEl = document.createElement('p')
  errorEl.className = 'pf-priv-error'
  errorEl.setAttribute('role', 'alert')
  errorEl.style.display = 'none'
  form.appendChild(errorEl)

  const actions = document.createElement('div')
  actions.className = 'pf-priv-actions'

  let cancelBtn: HTMLButtonElement | null = null
  if (ctx.onCancel) {
    cancelBtn = document.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.className = 'action-button secondary'
    const cancelLabel = document.createElement('span')
    cancelLabel.className = 'action-button-label'
    cancelLabel.textContent = 'Cancel'
    cancelBtn.append(createButtonIcon('close'), cancelLabel)
    cancelBtn.addEventListener('click', () => {
      if (!busy) ctx.onCancel?.()
    })
    actions.appendChild(cancelBtn)
  }

  const submitBtn = document.createElement('button')
  submitBtn.type = 'submit'
  submitBtn.className = 'action-button'
  const submitLabel = document.createElement('span')
  submitLabel.className = 'action-button-label'
  submitLabel.textContent = isSetup ? 'Set Password & Encrypt' : 'Unlock'
  submitBtn.append(createButtonIcon(isSetup ? 'key' : 'unlock'), submitLabel)
  actions.appendChild(submitBtn)
  form.appendChild(actions)

  const setError = (msg: string | null): void => {
    if (msg) {
      errorEl.textContent = msg
      errorEl.style.display = 'block'
    } else {
      errorEl.textContent = ''
      errorEl.style.display = 'none'
    }
  }

  const setBusy = (next: boolean): void => {
    busy = next
    pwInput.disabled = next
    if (confirmInput) confirmInput.disabled = next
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
    const password = pwInput.value
    if (!password) {
      setError('Please enter a password.')
      pwInput.focus()
      return
    }
    if (isSetup) {
      if (password.length < 4) {
        setError('Password must be at least 4 characters.')
        pwInput.focus()
        return
      }
      if (confirmInput && password !== confirmInput.value) {
        setError('Passwords do not match.')
        confirmInput.focus()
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
          setError(res?.error || (isSetup ? 'Failed to set password.' : 'Incorrect vault password.'))
          pwInput.select()
          pwInput.focus()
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
  window.setTimeout(() => pwInput.focus(), 0)

  return () => {
    document.removeEventListener('keydown', onKeyDown)
    container.innerHTML = ''
  }
}
