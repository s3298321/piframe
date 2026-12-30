import type { IconName } from '../icons/registry.js'
import { createIcon } from './icons.js'
import { attachTooltip } from './overlays.js'

export type DomButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-subtle'
export type DomButtonSize = 'sm' | 'md' | 'lg'

export interface CreateButtonOptions {
  label?: string
  icon?: IconName
  iconRight?: IconName
  iconSize?: number
  variant?: DomButtonVariant
  size?: DomButtonSize
  active?: boolean
  block?: boolean
  disabled?: boolean
  type?: 'button' | 'submit' | 'reset'
  className?: string
  ariaLabel?: string
  title?: string
  onClick?: (event: MouseEvent) => void
}

export function createButton(options: CreateButtonOptions): HTMLButtonElement {
  const {
    label,
    icon,
    iconRight,
    iconSize,
    variant = 'primary',
    size = 'md',
    active = false,
    block = false,
    disabled = false,
    type = 'button',
    className = '',
    ariaLabel,
    title,
    onClick
  } = options

  const btn = document.createElement('button')
  btn.type = type
  btn.disabled = disabled
  btn.className = [
    'pf-btn',
    `pf-btn--${variant}`,
    size !== 'md' ? `pf-btn--${size}` : '',
    active ? 'is-active' : '',
    block ? 'pf-btn--block' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  if (ariaLabel) btn.setAttribute('aria-label', ariaLabel)
  if (title) btn.title = title

  const resolvedIconSize = iconSize ?? (size === 'sm' ? 13 : size === 'lg' ? 16 : 14)
  if (icon) btn.appendChild(createIcon(icon, { size: resolvedIconSize }))
  if (label !== undefined) {
    const span = document.createElement('span')
    span.className = 'pf-btn-label'
    span.textContent = label
    btn.appendChild(span)
  }
  if (iconRight) btn.appendChild(createIcon(iconRight, { size: resolvedIconSize }))
  if (onClick) btn.addEventListener('click', onClick)

  return btn
}

export interface CreateIconButtonOptions {
  icon: IconName
  iconSize?: number
  variant?: 'ghost' | 'secondary' | 'danger'
  size?: 'sm' | 'md' | 'lg'
  pill?: boolean
  active?: boolean
  disabled?: boolean
  ariaLabel: string
  tooltip?: string
  className?: string
  onClick?: (event: MouseEvent) => void
}

export function createIconButton(options: CreateIconButtonOptions): HTMLButtonElement {
  const {
    icon,
    iconSize,
    variant = 'ghost',
    size = 'md',
    pill = false,
    active = false,
    disabled = false,
    ariaLabel,
    tooltip,
    className = '',
    onClick
  } = options

  const btn = document.createElement('button')
  btn.type = 'button'
  btn.disabled = disabled
  btn.setAttribute('aria-label', ariaLabel)
  btn.className = [
    'pf-icon-btn',
    variant !== 'ghost' ? `pf-icon-btn--${variant}` : '',
    size !== 'md' ? `pf-icon-btn--${size}` : '',
    pill ? 'pf-icon-btn--pill' : '',
    active ? 'is-active' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  const resolvedIconSize = iconSize ?? (size === 'sm' ? 14 : size === 'lg' ? 17 : 15)
  btn.appendChild(createIcon(icon, { size: resolvedIconSize }))
  if (onClick) btn.addEventListener('click', onClick)
  if (tooltip) attachTooltip(btn, tooltip)
  return btn
}

export interface CreateInputOptions {
  type?: string
  value?: string
  placeholder?: string
  ariaLabel?: string
  size?: 'sm' | 'md' | 'lg'
  surface?: 'bg' | 'card'
  mono?: boolean
  disabled?: boolean
  autocomplete?: string
  className?: string
}

export function createInput(options: CreateInputOptions = {}): HTMLInputElement {
  const {
    type = 'text',
    value = '',
    placeholder,
    ariaLabel,
    size = 'md',
    surface = 'bg',
    mono = false,
    disabled = false,
    autocomplete,
    className = ''
  } = options

  const input = document.createElement('input')
  input.type = type
  input.value = value
  input.disabled = disabled
  if (placeholder !== undefined) input.placeholder = placeholder
  if (ariaLabel) input.setAttribute('aria-label', ariaLabel)
  if (autocomplete) input.setAttribute('autocomplete', autocomplete)
  input.className = [
    'pf-input',
    size !== 'md' ? `pf-input--${size}` : '',
    surface === 'card' ? 'pf-input--surface-card' : '',
    mono ? 'pf-input--mono' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  return input
}

export interface PasswordInputHandle {
  element: HTMLDivElement
  input: HTMLInputElement
  toggleButton: HTMLButtonElement
}

export function createPasswordInput(
  options: Omit<CreateInputOptions, 'type'> = {}
): PasswordInputHandle {
  const wrap = document.createElement('div')
  wrap.className = 'pf-password'
  const input = createInput({ ...options, type: 'password' })

  let visible = false
  const toggleButton = createIconButton({
    icon: 'eye',
    variant: 'secondary',
    ariaLabel: 'Show password',
    disabled: options.disabled
  })
  toggleButton.setAttribute('aria-pressed', 'false')

  const syncIcon = (): void => {
    toggleButton.replaceChildren(createIcon(visible ? 'eyeOff' : 'eye', { size: 15 }))
    toggleButton.setAttribute('aria-label', visible ? 'Hide password' : 'Show password')
    toggleButton.setAttribute('aria-pressed', String(visible))
  }

  toggleButton.addEventListener('click', () => {
    visible = !visible
    input.type = visible ? 'text' : 'password'
    syncIcon()
    input.focus()
  })

  wrap.append(input, toggleButton)
  return { element: wrap, input, toggleButton }
}

export function createTextarea(options: {
  value?: string
  placeholder?: string
  rows?: number
  ariaLabel?: string
  mono?: boolean
  className?: string
} = {}): HTMLTextAreaElement {
  const ta = document.createElement('textarea')
  ta.value = options.value ?? ''
  if (options.placeholder !== undefined) ta.placeholder = options.placeholder
  if (options.rows !== undefined) ta.rows = options.rows
  if (options.ariaLabel) ta.setAttribute('aria-label', options.ariaLabel)
  ta.className = ['pf-textarea', options.mono ? 'pf-textarea--mono' : '', options.className ?? '']
    .filter(Boolean)
    .join(' ')
  return ta
}

export type DomBadgeTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'err' | 'context'

export function createBadge(options: {
  label: string
  tone?: DomBadgeTone
  variant?: 'pill' | 'tag'
  mono?: boolean
  className?: string
  title?: string
}): HTMLSpanElement {
  const span = document.createElement('span')
  span.textContent = options.label
  if (options.title) span.title = options.title
  span.className = [
    'pf-badge',
    options.tone && options.tone !== 'neutral' ? `pf-badge--${options.tone}` : '',
    options.variant === 'tag' ? 'pf-badge--tag' : '',
    options.mono ? 'pf-badge--mono' : '',
    options.className ?? ''
  ]
    .filter(Boolean)
    .join(' ')
  return span
}

export type DomBannerTone = 'info' | 'ok' | 'warn' | 'err'

export interface CreateBannerOptions {
  message: string
  tone?: DomBannerTone
  variant?: 'card' | 'bar'
  icon?: IconName | false
  actions?: HTMLElement[]
  className?: string
}

const DEFAULT_BANNER_ICON: Record<DomBannerTone, IconName> = {
  info: 'info',
  ok: 'check',
  warn: 'warning',
  err: 'warning'
}

export function createBanner(options: CreateBannerOptions): HTMLDivElement {
  const {
    message,
    tone = 'info',
    variant = 'card',
    icon,
    actions,
    className = ''
  } = options

  const root = document.createElement('div')
  root.setAttribute('role', tone === 'err' ? 'alert' : 'status')
  root.className = [
    'pf-banner',
    `pf-banner--${tone}`,
    variant === 'bar' ? 'pf-banner--bar' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  const main = document.createElement('div')
  main.className = 'pf-banner-main'
  const iconName = icon === false ? null : (icon ?? DEFAULT_BANNER_ICON[tone])
  if (iconName) main.appendChild(createIcon(iconName, { size: 14 }))
  const text = document.createElement('span')
  text.textContent = message
  main.appendChild(text)
  root.appendChild(main)

  if (actions && actions.length > 0) {
    const actionsEl = document.createElement('div')
    actionsEl.className = 'pf-banner-actions'
    for (const action of actions) actionsEl.appendChild(action)
    root.appendChild(actionsEl)
  }

  return root
}

export function createSpinner(size = 15): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('class', 'pf-spinner')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('aria-hidden', 'true')

  const track = document.createElementNS(ns, 'circle')
  track.setAttribute('class', 'pf-spinner-track')
  track.setAttribute('cx', '8')
  track.setAttribute('cy', '8')
  track.setAttribute('r', '6')
  track.setAttribute('stroke-width', '1.75')
  svg.appendChild(track)

  const arc = document.createElementNS(ns, 'path')
  arc.setAttribute('class', 'pf-spinner-arc')
  arc.setAttribute('d', 'M8 2a6 6 0 0 1 6 6')
  arc.setAttribute('stroke-width', '1.75')
  arc.setAttribute('stroke-linecap', 'round')
  svg.appendChild(arc)
  return svg
}

export function createLoadingState(label = 'Loading…', className = ''): HTMLDivElement {
  const el = document.createElement('div')
  el.className = className ? `pf-loading ${className}` : 'pf-loading'
  el.setAttribute('role', 'status')
  el.append(createSpinner(15))
  const span = document.createElement('span')
  span.textContent = label
  el.append(span)
  return el
}

export function createStateCard(options: {
  icon?: IconName
  title: string
  description?: string
  actions?: HTMLElement[]
  centered?: boolean
  className?: string
}): HTMLDivElement {
  const card = document.createElement('div')
  card.className = options.className ? `pf-state-card ${options.className}` : 'pf-state-card'
  if (options.icon) {
    card.appendChild(createIcon(options.icon, { size: 28, className: 'pf-state-card-icon' }))
  }
  const h2 = document.createElement('h2')
  h2.className = 'pf-state-card-title'
  h2.textContent = options.title
  card.appendChild(h2)

  if (options.description) {
    const p = document.createElement('p')
    p.className = 'pf-state-card-body'
    p.textContent = options.description
    card.appendChild(p)
  }

  if (options.actions && options.actions.length > 0) {
    const row = document.createElement('div')
    row.className = 'pf-state-card-actions'
    for (const act of options.actions) row.appendChild(act)
    card.appendChild(row)
  }

  if (!options.centered) return card
  const wrap = document.createElement('div')
  wrap.className = 'pf-state-wrap'
  wrap.appendChild(card)
  return wrap
}

export interface DomSegmentedOption<T extends string = string> {
  value: T
  label: string
  icon?: IconName
  ariaLabel?: string
}

export interface SegmentedControlHandle<T extends string = string> {
  element: HTMLDivElement
  setValue: (value: T) => void
  destroy: () => void
}

export function createSegmentedControl<T extends string = string>(options: {
  ariaLabel: string
  value: T
  items: ReadonlyArray<DomSegmentedOption<T>>
  variant?: 'pill' | 'rect'
  className?: string
  onChange: (value: T) => void
}): SegmentedControlHandle<T> {
  const root = document.createElement('div')
  root.setAttribute('role', 'radiogroup')
  root.setAttribute('aria-label', options.ariaLabel)
  root.className = [
    'pf-segmented',
    options.variant === 'rect' ? 'pf-segmented--rect' : '',
    options.className ?? ''
  ]
    .filter(Boolean)
    .join(' ')

  const thumb = document.createElement('span')
  thumb.className = 'pf-segmented-thumb'
  thumb.setAttribute('aria-hidden', 'true')
  root.appendChild(thumb)

  let current = options.value
  const buttons = new Map<T, HTMLButtonElement>()

  const positionThumb = (): void => {
    const btn = buttons.get(current)
    if (!btn) return
    const rootRect = root.getBoundingClientRect()
    const btnRect = btn.getBoundingClientRect()
    const useRect = btnRect.width > 0 && rootRect.width > 0
    const rawScaleX = useRect && root.offsetWidth > 0 ? rootRect.width / root.offsetWidth : 1
    const scaleX = Number.isFinite(rawScaleX) && rawScaleX > 0 ? rawScaleX : 1
    const x = Math.max(
      0,
      useRect ? (btnRect.left - rootRect.left) / scaleX - root.clientLeft - 2 : btn.offsetLeft - 2
    )
    const width = Math.max(0, useRect ? btnRect.width / scaleX : btn.offsetWidth)
    root.style.setProperty('--pf-seg-x', `${x}px`)
    root.style.setProperty('--pf-seg-width', `${width}px`)
  }

  const updateState = (): void => {
    for (const [val, btn] of buttons) {
      const selected = val === current
      btn.setAttribute('aria-checked', String(selected))
      btn.classList.toggle('is-active', selected)
    }
    positionThumb()
  }

  for (const item of options.items) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.setAttribute('role', 'radio')
    if (item.ariaLabel) btn.setAttribute('aria-label', item.ariaLabel)
    btn.className = 'pf-segmented-option'
    if (item.icon) btn.appendChild(createIcon(item.icon, { size: 13 }))
    const label = document.createElement('span')
    label.textContent = item.label
    btn.appendChild(label)
    btn.addEventListener('click', () => {
      if (item.value !== current) {
        current = item.value
        updateState()
        options.onChange(current)
      }
    })
    buttons.set(item.value, btn)
    root.appendChild(btn)
  }

  let observer: ResizeObserver | null = null
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(positionThumb)
    observer.observe(root)
  }

  updateState()
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(positionThumb)
  }

  return {
    element: root,
    setValue: (next: T) => {
      current = next
      updateState()
    },
    destroy: () => {
      observer?.disconnect()
    }
  }
}
