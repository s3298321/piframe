/** Vanilla DOM Settings builders matching `@piframe/ui/react` Settings components. */

export function createSettingsStack(className = ''): HTMLDivElement {
  const el = document.createElement('div')
  el.className = className ? `pf-settings-stack ${className}` : 'pf-settings-stack'
  return el
}

export function createSettingsHeader(options: {
  title: string
  lead?: string
  actions?: HTMLElement
  className?: string
}): HTMLDivElement {
  const header = document.createElement('div')
  header.className = options.className
    ? `pf-settings-header ${options.className}`
    : 'pf-settings-header'

  const text = document.createElement('div')
  text.className = 'pf-settings-header-text'

  const h3 = document.createElement('h3')
  h3.textContent = options.title
  text.appendChild(h3)

  if (options.lead) {
    const p = document.createElement('p')
    p.className = 'pf-settings-lead'
    p.textContent = options.lead
    text.appendChild(p)
  }

  header.appendChild(text)
  if (options.actions) header.appendChild(options.actions)
  return header
}

export function createSettingsCard(options: {
  tone?: 'default' | 'ok' | 'err'
  disabled?: boolean
  className?: string
} = {}): HTMLDivElement {
  const card = document.createElement('div')
  card.className = [
    'pf-settings-card',
    'settings-card',
    options.tone === 'ok' ? 'pf-settings-card--ok' : '',
    options.tone === 'err' ? 'pf-settings-card--err' : '',
    options.disabled ? 'pf-settings-card--disabled' : '',
    options.className ?? ''
  ]
    .filter(Boolean)
    .join(' ')
  return card
}

export function createSettingsRow(options: {
  title: string
  description?: string
  align?: 'center' | 'top'
  actions?: HTMLElement[]
  className?: string
}): HTMLDivElement {
  const row = document.createElement('div')
  row.className = [
    'pf-settings-row',
    options.align === 'top' ? 'pf-settings-row--top' : '',
    options.className ?? ''
  ]
    .filter(Boolean)
    .join(' ')

  const info = document.createElement('div')
  info.className = 'pf-settings-row-info'

  const titleEl = document.createElement('div')
  titleEl.className = 'pf-settings-row-title'
  titleEl.textContent = options.title
  info.appendChild(titleEl)

  if (options.description) {
    const desc = document.createElement('p')
    desc.className = 'pf-settings-row-desc'
    desc.textContent = options.description
    info.appendChild(desc)
  }

  row.appendChild(info)

  if (options.actions && options.actions.length > 0) {
    const actWrap = document.createElement('div')
    actWrap.className = 'pf-settings-row-actions'
    for (const act of options.actions) actWrap.appendChild(act)
    row.appendChild(actWrap)
  }

  return row
}

export function createSettingsSection(className = ''): HTMLDivElement {
  const section = document.createElement('div')
  section.className = className ? `pf-settings-section ${className}` : 'pf-settings-section'
  return section
}

export function createSettingsDivider(): HTMLDivElement {
  const div = document.createElement('div')
  div.className = 'pf-settings-divider'
  return div
}
