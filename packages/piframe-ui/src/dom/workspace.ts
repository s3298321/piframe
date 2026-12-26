import { attachOptionsMenu, type DomMenuHandle, type DomMenuItem } from './overlays.js'
import { createBadge, createIconButton, createInput } from './primitives.js'

export interface FilePaneHeaderHandle {
  element: HTMLElement
  titleEl: HTMLHeadingElement
  statusEl: HTMLSpanElement
  actionsEl: HTMLDivElement
  menuTrigger: HTMLButtonElement | null
  menuHandle: DomMenuHandle | null
  setTitle: (title: string, tooltip?: string) => void
  setStatus: (text: string, tone?: 'muted' | 'dirty' | 'err') => void
  setBadge: (label: string | null) => void
  destroy: () => void
}

export function createFilePaneHeader(options: {
  title: string
  titleTooltip?: string
  badge?: string
  center?: HTMLElement
  getMenuItems?: () => DomMenuItem[]
  menuHeading?: string
  menuLabel?: string
  borderless?: boolean
  className?: string
}): FilePaneHeaderHandle {
  const header = document.createElement('header')
  header.className = [
    'pf-pane-header',
    options.borderless ? 'pf-pane-header--borderless' : '',
    options.className ?? ''
  ]
    .filter(Boolean)
    .join(' ')

  const titleGroup = document.createElement('div')
  titleGroup.className = 'pf-pane-title-group'

  const titleEl = document.createElement('h1')
  titleEl.className = 'pf-pane-title'
  titleEl.textContent = options.title
  titleEl.title = options.titleTooltip ?? options.title
  titleGroup.appendChild(titleEl)

  let badgeEl: HTMLSpanElement | null = null
  const setBadge = (label: string | null): void => {
    if (!label) {
      badgeEl?.remove()
      badgeEl = null
      return
    }
    if (!badgeEl) {
      badgeEl = createBadge({ label, mono: true })
      titleGroup.appendChild(badgeEl)
    } else {
      badgeEl.textContent = label
    }
  }
  if (options.badge) setBadge(options.badge)

  header.appendChild(titleGroup)
  if (options.center) header.appendChild(options.center)

  const actionsEl = document.createElement('div')
  actionsEl.className = 'pf-pane-actions'

  const statusEl = document.createElement('span')
  statusEl.className = 'pf-pane-status'
  statusEl.hidden = true
  actionsEl.appendChild(statusEl)

  let menuTrigger: HTMLButtonElement | null = null
  let menuHandle: DomMenuHandle | null = null
  if (options.getMenuItems) {
    menuTrigger = createIconButton({
      icon: 'moreHorizontal',
      iconSize: 16,
      ariaLabel: options.menuLabel ?? 'File options',
      className: 'workspace-menu-trigger'
    })
    menuHandle = attachOptionsMenu({
      trigger: menuTrigger,
      getItems: options.getMenuItems,
      heading: options.menuHeading,
      align: 'right'
    })
    actionsEl.appendChild(menuTrigger)
  }

  header.appendChild(actionsEl)

  return {
    element: header,
    titleEl,
    statusEl,
    actionsEl,
    menuTrigger,
    menuHandle,
    setTitle: (title, tooltip) => {
      titleEl.textContent = title
      titleEl.title = tooltip ?? title
    },
    setStatus: (text, tone = 'muted') => {
      statusEl.textContent = text
      statusEl.hidden = !text
      statusEl.className = `pf-pane-status${tone !== 'muted' ? ` pf-pane-status--${tone}` : ''}`
    },
    setBadge,
    destroy: () => {
      menuHandle?.destroy()
    }
  }
}

export function createToolbar(options: {
  nowrap?: boolean
  ariaLabel?: string
  className?: string
} = {}): HTMLDivElement {
  const bar = document.createElement('div')
  bar.setAttribute('role', 'toolbar')
  if (options.ariaLabel) bar.setAttribute('aria-label', options.ariaLabel)
  bar.className = ['pf-toolbar', options.nowrap ? 'pf-toolbar--nowrap' : '', options.className ?? '']
    .filter(Boolean)
    .join(' ')
  return bar
}

export function createToolbarGroup(className = ''): HTMLDivElement {
  const g = document.createElement('div')
  g.className = className ? `pf-toolbar-group ${className}` : 'pf-toolbar-group'
  return g
}

export function createToolbarSeparator(): HTMLSpanElement {
  const sep = document.createElement('span')
  sep.className = 'pf-toolbar-sep'
  sep.setAttribute('aria-hidden', 'true')
  return sep
}

export interface FindBarHandle {
  element: HTMLDivElement
  input: HTMLInputElement
  countEl: HTMLSpanElement
  setCount: (text: string) => void
  focus: () => void
}

export function createFindBar(options: {
  variant?: 'inline' | 'floating'
  placeholder?: string
  className?: string
  onInput: (value: string) => void
  onNext: () => void
  onPrev: () => void
  onClose: () => void
}): FindBarHandle {
  const root = document.createElement('div')
  root.setAttribute('role', 'search')
  root.setAttribute('aria-label', 'Find in document')
  root.className = [
    'pf-find-bar',
    options.variant === 'floating' ? 'pf-find-bar--floating' : '',
    options.className ?? ''
  ]
    .filter(Boolean)
    .join(' ')

  const row = document.createElement('div')
  row.className = 'pf-find-bar-row'

  const input = createInput({
    type: 'search',
    size: 'sm',
    placeholder: options.placeholder ?? 'Find…'
  })
  input.addEventListener('input', () => options.onInput(input.value))
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      if (event.shiftKey) options.onPrev()
      else options.onNext()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      options.onClose()
    }
  })

  const countEl = document.createElement('span')
  countEl.className = 'pf-find-bar-count'

  const prevBtn = createIconButton({
    icon: 'chevronUp',
    size: 'sm',
    ariaLabel: 'Previous match',
    tooltip: 'Previous match (Shift+Enter)',
    onClick: options.onPrev
  })
  const nextBtn = createIconButton({
    icon: 'chevronDown',
    size: 'sm',
    ariaLabel: 'Next match',
    tooltip: 'Next match (Enter)',
    onClick: options.onNext
  })
  const closeBtn = createIconButton({
    icon: 'close',
    size: 'sm',
    ariaLabel: 'Close find',
    tooltip: 'Close (Esc)',
    onClick: options.onClose
  })

  row.append(input, countEl, prevBtn, nextBtn, closeBtn)
  root.appendChild(row)

  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      options.onClose()
    }
  })

  return {
    element: root,
    input,
    countEl,
    setCount: (text) => {
      countEl.textContent = text
    },
    focus: () => {
      input.focus()
      input.select()
    }
  }
}

export interface AskAboutPillHandle {
  element: HTMLButtonElement
  show: (x: number, y: number) => void
  hide: () => void
}

export function createAskAboutPill(options: {
  label?: string
  onAsk: () => void
  className?: string
}): AskAboutPillHandle {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = options.className
    ? `pf-ask-about ask-about ${options.className}`
    : 'pf-ask-about ask-about'
  btn.textContent = options.label ?? 'Ask about this'
  btn.hidden = true
  btn.addEventListener('mousedown', (event) => event.preventDefault())
  btn.addEventListener('click', options.onAsk)

  return {
    element: btn,
    show: (x, y) => {
      btn.style.left = `${x}px`
      btn.style.top = `${y}px`
      btn.hidden = false
    },
    hide: () => {
      btn.hidden = true
    }
  }
}
