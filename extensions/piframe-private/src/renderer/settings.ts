/**
 * Renderer Settings tab (`settings.mjs`) for `piframe-private`.
 *
 * Shows current vault privacy status, post-quantum encryption algorithm summary,
 * Lock/Unlock controls, and Change Vault Password flow (re-wraps `.piflock-vault`
 * without rewriting individual `.pifenc` files).
 */

import type {
  PrivateActionRpcResult,
  PrivateRpcStatus,
  SettingsTabExtensionContext
} from '../shared/types'

const STYLE_ID = 'piframe-private-settings-style'

const STYLES = `
.pf-priv-settings {
  display: flex;
  flex-direction: column;
  gap: 18px;
  color: var(--fg, #ececec);
  font-family: inherit;
}
.pf-priv-settings h3 {
  margin: 0 0 4px;
  font-size: 14px;
  font-weight: 600;
}
.pf-priv-settings p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--muted, #9a9a9a);
}
.pf-priv-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-radius: 10px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
  background: var(--card, rgba(255, 255, 255, 0.02));
}
.pf-priv-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
}
.pf-priv-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  background: var(--hover, rgba(255, 255, 255, 0.08));
}
.pf-priv-badge.unlocked {
  color: #22c55e;
  background: rgba(34, 197, 94, 0.14);
}
.pf-priv-badge.locked {
  color: #f59e0b;
  background: rgba(245, 158, 11, 0.14);
}
.pf-priv-form-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
input.pf-priv-input {
  width: 100%;
  height: 28px;
  padding: 0 9px;
  box-sizing: border-box;
  border-radius: 5px;
  border: 1px solid var(--border, rgba(255, 255, 255, 0.14));
  background: var(--bg, #111110);
  color: var(--fg, #ececec);
  font-size: 12.5px;
  line-height: 28px;
}
.pf-priv-actions-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}
.pf-priv-msg {
  font-size: 12px;
}
.pf-priv-msg.error { color: var(--err, #ef4444); }
.pf-priv-msg.ok { color: #22c55e; }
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

function createIconSvg(kind: 'lock' | 'unlock' | 'key'): SVGSVGElement {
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

function createActionButton(options: {
  type: 'button' | 'submit'
  variant: 'primary' | 'secondary'
  icon: 'lock' | 'unlock' | 'key'
  label: string
}): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = options.type
  btn.className = options.variant === 'secondary' ? 'action-button secondary' : 'action-button'
  const span = document.createElement('span')
  span.className = 'action-button-label'
  span.textContent = options.label
  btn.append(createIconSvg(options.icon), span)
  return btn
}

export default function mount(
  container: HTMLElement,
  ctx: SettingsTabExtensionContext
): () => void {
  ensureStyles()
  let disposed = false
  let status: PrivateRpcStatus | null = null

  const root = document.createElement('div')
  root.className = 'pf-priv-settings'
  container.innerHTML = ''
  container.appendChild(root)

  const render = (): void => {
    if (disposed) return
    root.innerHTML = ''

    const intro = document.createElement('div')
    const heading = document.createElement('h3')
    heading.textContent = 'Private Files'
    const desc = document.createElement('p')
    desc.textContent =
      'Encrypt individual files or folders in place (.pifenc) so they stay unreadable to Pi sessions and external apps while opening seamlessly in piframe.'
    intro.append(heading, desc)
    root.appendChild(intro)

    if (!status) {
      const loading = document.createElement('p')
      loading.textContent = 'Loading vault privacy status…'
      root.appendChild(loading)
      return
    }

    const statusPanel = document.createElement('div')
    statusPanel.className = 'pf-priv-panel'

    const stateRow = document.createElement('div')
    stateRow.className = 'pf-priv-row'
    const stateLabel = document.createElement('span')
    stateLabel.textContent = 'Vault status'
    const badge = document.createElement('span')
    badge.className = `pf-priv-badge${
      !status.initialized ? '' : status.locked ? ' locked' : ' unlocked'
    }`
    badge.textContent = !status.initialized
      ? 'Not initialized'
      : status.locked
        ? 'Locked'
        : 'Unlocked'
    stateRow.append(stateLabel, badge)

    const countRow = document.createElement('div')
    countRow.className = 'pf-priv-row'
    const countLabel = document.createElement('span')
    countLabel.textContent = 'Private files in vault'
    const countVal = document.createElement('strong')
    countVal.textContent = String(status.protectedFileCount)
    countRow.append(countLabel, countVal)

    const algRow = document.createElement('div')
    algRow.className = 'pf-priv-row'
    const algLabel = document.createElement('span')
    algLabel.textContent = 'Encryption'
    const algVal = document.createElement('span')
    algVal.style.fontSize = '12px'
    algVal.style.color = 'var(--muted, #9a9a9a)'
    algVal.textContent = status.algorithmSummary
    algRow.append(algLabel, algVal)

    statusPanel.append(stateRow, countRow, algRow)

    if (status.initialized && !status.locked) {
      const lockRow = document.createElement('div')
      lockRow.className = 'pf-priv-actions-row'
      const lockBtn = createActionButton({
        type: 'button',
        variant: 'secondary',
        icon: 'lock',
        label: 'Lock Private Files Now'
      })
      lockBtn.addEventListener('click', () => {
        lockBtn.disabled = true
        void ctx.rpc.call<PrivateActionRpcResult>('private.lock').then((res) => {
          if (res?.status) status = res.status
          render()
        })
      })
      lockRow.appendChild(lockBtn)
      statusPanel.appendChild(lockRow)
    }

    root.appendChild(statusPanel)

    if (!status.initialized) {
      const hint = document.createElement('p')
      hint.textContent =
        'Right-click any file or folder in the sidebar and choose “Make Private” to set a vault password and start encrypting files.'
      root.appendChild(hint)
      return
    }

    if (status.locked) {
      const unlockPanel = document.createElement('div')
      unlockPanel.className = 'pf-priv-panel'
      const unlockTitle = document.createElement('h3')
      unlockTitle.textContent = 'Unlock Vault'
      const unlockForm = document.createElement('form')
      unlockForm.className = 'pf-priv-form-grid'
      const pw = document.createElement('input')
      pw.className = 'pf-priv-input'
      pw.type = 'password'
      pw.placeholder = 'Enter vault password'
      const msg = document.createElement('div')
      msg.className = 'pf-priv-msg'
      const actions = document.createElement('div')
      actions.className = 'pf-priv-actions-row'
      const btn = createActionButton({
        type: 'submit',
        variant: 'primary',
        icon: 'unlock',
        label: 'Unlock'
      })
      actions.appendChild(btn)
      unlockForm.append(pw, actions, msg)
      unlockForm.addEventListener('submit', (e) => {
        e.preventDefault()
        if (!pw.value) return
        btn.disabled = true
        msg.textContent = ''
        void ctx.rpc
          .call<PrivateActionRpcResult>('private.unlock', { password: pw.value })
          .then((res) => {
            btn.disabled = false
            if (!res?.ok) {
              msg.className = 'pf-priv-msg error'
              msg.textContent = res?.error || 'Incorrect vault password.'
              return
            }
            if (res.status) status = res.status
            render()
          })
      })
      unlockPanel.append(unlockTitle, unlockForm)
      root.appendChild(unlockPanel)
    }

    const changePanel = document.createElement('div')
    changePanel.className = 'pf-priv-panel'
    const changeTitle = document.createElement('h3')
    changeTitle.textContent = 'Change Vault Password'
    const changeDesc = document.createElement('p')
    changeDesc.textContent =
      'Re-wraps the vault master key in .piflock-vault without needing to re-encrypt existing private files.'

    const form = document.createElement('form')
    form.className = 'pf-priv-form-grid'

    const currentInput = document.createElement('input')
    currentInput.className = 'pf-priv-input'
    currentInput.type = 'password'
    currentInput.placeholder = 'Current password'

    const nextInput = document.createElement('input')
    nextInput.className = 'pf-priv-input'
    nextInput.type = 'password'
    nextInput.placeholder = 'New password (at least 4 characters)'

    const confirmInput = document.createElement('input')
    confirmInput.className = 'pf-priv-input'
    confirmInput.type = 'password'
    confirmInput.placeholder = 'Confirm new password'

    const msg = document.createElement('div')
    msg.className = 'pf-priv-msg'

    const actions = document.createElement('div')
    actions.className = 'pf-priv-actions-row'
    const submitBtn = createActionButton({
      type: 'submit',
      variant: 'primary',
      icon: 'key',
      label: 'Update Password'
    })
    actions.appendChild(submitBtn)

    form.append(currentInput, nextInput, confirmInput, actions, msg)
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      if (!currentInput.value || !nextInput.value) {
        msg.className = 'pf-priv-msg error'
        msg.textContent = 'Please fill in all password fields.'
        return
      }
      if (nextInput.value.length < 4) {
        msg.className = 'pf-priv-msg error'
        msg.textContent = 'New password must be at least 4 characters.'
        return
      }
      if (nextInput.value !== confirmInput.value) {
        msg.className = 'pf-priv-msg error'
        msg.textContent = 'New passwords do not match.'
        return
      }
      submitBtn.disabled = true
      msg.textContent = ''
      void ctx.rpc
        .call<PrivateActionRpcResult>('private.changePassword', {
          currentPassword: currentInput.value,
          newPassword: nextInput.value
        })
        .then((res) => {
          submitBtn.disabled = false
          if (!res?.ok) {
            msg.className = 'pf-priv-msg error'
            msg.textContent = res?.error || 'Failed to change password.'
            return
          }
          if (res.status) status = res.status
          currentInput.value = ''
          nextInput.value = ''
          confirmInput.value = ''
          msg.className = 'pf-priv-msg ok'
          msg.textContent = 'Vault password updated.'
        })
        .catch((err: unknown) => {
          submitBtn.disabled = false
          msg.className = 'pf-priv-msg error'
          msg.textContent = err instanceof Error ? err.message : String(err)
        })
    })

    changePanel.append(changeTitle, changeDesc, form)
    root.appendChild(changePanel)
  }

  const refresh = (): void => {
    void ctx.rpc
      .call<PrivateRpcStatus>('private.getStatus')
      .then((res) => {
        status = res
        render()
      })
      .catch(() => {
        render()
      })
  }

  const offEvent = ctx.rpc.onEvent?.((event) => {
    if (event.event === 'private.statusChanged' && event.payload) {
      status = event.payload as PrivateRpcStatus
      render()
    }
  })

  render()
  refresh()

  return () => {
    disposed = true
    offEvent?.()
    container.innerHTML = ''
  }
}
