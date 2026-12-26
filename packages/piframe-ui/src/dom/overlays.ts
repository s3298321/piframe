import type { IconName } from '../icons/registry.js'
import { createIcon } from './icons.js'

const TOOLTIP_EVENT = 'piframe:tooltip'
let tooltipSeq = 0

/**
 * Attach a singleton app-rendered tooltip to any DOM element.
 * Shares the `piframe:tooltip` event protocol with React `<Tooltip />`.
 */
export function attachTooltip(
  target: HTMLElement,
  initialLabel: string,
  delayMs = 150
): { update: (label: string) => void; destroy: () => void } {
  const id = `pf-dom-tip-${++tooltipSeq}`
  let label = initialLabel
  let timer: ReturnType<typeof setTimeout> | undefined
  let bubble: HTMLDivElement | null = null
  let focused = false

  const hide = (): void => {
    clearTimeout(timer)
    if (bubble) {
      bubble.remove()
      bubble = null
    }
    if (target.getAttribute('aria-describedby') === id) {
      target.removeAttribute('aria-describedby')
    }
  }

  const show = (): void => {
    if (!label || !target.isConnected) return
    document.dispatchEvent(new CustomEvent(TOOLTIP_EVENT, { detail: id }))
    if (!bubble) {
      bubble = document.createElement('div')
      bubble.id = id
      bubble.className = 'pf-tooltip tooltip'
      bubble.setAttribute('role', 'tooltip')
      document.body.appendChild(bubble)
    }
    bubble.textContent = label
    target.setAttribute('aria-describedby', id)

    const box = target.getBoundingClientRect()
    const tip = bubble.getBoundingClientRect()
    const above = box.top - tip.height - 8
    const top = Math.max(
      8,
      Math.min(above >= 8 ? above : box.bottom + 8, window.innerHeight - tip.height - 8)
    )
    const left = Math.max(
      8,
      Math.min(box.left + (box.width - tip.width) / 2, window.innerWidth - tip.width - 8)
    )
    bubble.style.top = `${top}px`
    bubble.style.left = `${left}px`
  }

  const onOtherTooltip = (event: Event): void => {
    if ((event as CustomEvent<string>).detail !== id) hide()
  }
  const onPointerEnter = (): void => {
    clearTimeout(timer)
    timer = setTimeout(show, delayMs)
  }
  const onPointerLeave = (): void => {
    clearTimeout(timer)
    if (!focused) hide()
  }
  const onFocus = (): void => {
    clearTimeout(timer)
    focused = true
    show()
  }
  const onBlur = (): void => {
    focused = false
    hide()
  }
  const onClick = (): void => hide()
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') hide()
  }
  const onDismiss = (): void => hide()

  target.addEventListener('pointerenter', onPointerEnter)
  target.addEventListener('pointerleave', onPointerLeave)
  target.addEventListener('focus', onFocus)
  target.addEventListener('blur', onBlur)
  target.addEventListener('click', onClick)
  document.addEventListener(TOOLTIP_EVENT, onOtherTooltip)
  document.addEventListener('keydown', onKeyDown)
  window.addEventListener('resize', onDismiss)
  window.addEventListener('scroll', onDismiss, true)

  return {
    update: (nextLabel: string) => {
      label = nextLabel
      if (bubble) bubble.textContent = label
    },
    destroy: () => {
      hide()
      target.removeEventListener('pointerenter', onPointerEnter)
      target.removeEventListener('pointerleave', onPointerLeave)
      target.removeEventListener('focus', onFocus)
      target.removeEventListener('blur', onBlur)
      target.removeEventListener('click', onClick)
      document.removeEventListener(TOOLTIP_EVENT, onOtherTooltip)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onDismiss)
      window.removeEventListener('scroll', onDismiss, true)
    }
  }
}

export interface DomMenuItem {
  id: string
  label: string
  icon?: IconName
  hint?: string
  checked?: boolean
  checkType?: 'checkbox' | 'radio'
  hideCheck?: boolean
  closeOnSelect?: boolean
  danger?: boolean
  disabled?: boolean
  separatorBefore?: boolean
  headingBefore?: string
  onSelect: () => void
}

export interface DomMenuHandle {
  open: () => void
  close: (restoreFocus?: boolean) => void
  isOpen: () => boolean
  destroy: () => void
}

/**
 * Attach a portal dropdown menu to a trigger button, matching React `<Menu />`
 * classes, positioning, keyboard navigation, and click-outside dismissal.
 */
export function attachOptionsMenu(options: {
  trigger: HTMLButtonElement
  getItems: () => DomMenuItem[]
  heading?: string
  align?: 'left' | 'right'
  panelClassName?: string
}): DomMenuHandle {
  const { trigger, getItems, heading, align = 'right', panelClassName } = options
  let panel: HTMLDivElement | null = null
  let itemButtons: HTMLButtonElement[] = []
  let activeIndex = -1
  let currentItems: DomMenuItem[] = []

  trigger.setAttribute('aria-haspopup', 'menu')
  trigger.setAttribute('aria-expanded', 'false')

  const syncActive = (): void => {
    itemButtons.forEach((btn, idx) => {
      btn.classList.toggle('active', idx === activeIndex)
    })
  }

  const close = (restoreFocus = false): void => {
    if (!panel) return
    panel.remove()
    panel = null
    itemButtons = []
    currentItems = []
    trigger.classList.remove('open')
    trigger.setAttribute('aria-expanded', 'false')
    document.removeEventListener('mousedown', onDocDown)
    window.removeEventListener('resize', onWindowDismiss)
    window.removeEventListener('scroll', onWindowScroll, true)
    if (restoreFocus) trigger.focus()
  }

  const onDocDown = (event: MouseEvent): void => {
    const target = event.target as Node
    if (panel?.contains(target) || trigger.contains(target)) return
    close(false)
  }

  const onWindowDismiss = (): void => close(false)

  const onWindowScroll = (event: Event): void => {
    const target = event.target as Node | null
    if (target && panel?.contains(target)) return
    close(false)
  }

  const refreshItemsInPlace = (): void => {
    if (!panel) return
    currentItems = getItems()
    currentItems.forEach((nextItem, idx) => {
      const btn = itemButtons[idx]
      if (!btn) return
      btn.disabled = Boolean(nextItem.disabled)
      if (nextItem.checked !== undefined) {
        btn.setAttribute('aria-checked', String(nextItem.checked))
      } else {
        btn.removeAttribute('aria-checked')
      }
      btn.classList.toggle('checked', Boolean(nextItem.checked))
      btn.classList.toggle('pf-menu-item--no-check', Boolean(nextItem.hideCheck))
      const hintEl = btn.querySelector<HTMLElement>('.pf-menu-item-hint')
      if (nextItem.hint) {
        if (hintEl) {
          hintEl.textContent = nextItem.hint
        } else {
          const created = document.createElement('span')
          created.className = 'pf-menu-item-hint menu-item-hint'
          created.textContent = nextItem.hint
          btn.appendChild(created)
        }
      } else if (hintEl) {
        hintEl.remove()
      }
    })
  }

  const choose = (item: DomMenuItem): void => {
    if (item.disabled) return
    const shouldClose = item.closeOnSelect ?? true
    if (shouldClose) {
      close(true)
      item.onSelect()
    } else {
      item.onSelect()
      refreshItemsInPlace()
      panel?.focus({ preventScroll: true })
    }
  }

  const open = (): void => {
    close(false)
    currentItems = getItems()
    if (currentItems.length === 0) return

    panel = document.createElement('div')
    panel.className = `pf-menu-panel menu-panel shared-menu${
      panelClassName ? ` ${panelClassName}` : ''
    }`
    panel.setAttribute('role', 'menu')
    panel.tabIndex = -1

    if (heading) {
      const h = document.createElement('div')
      h.className = 'pf-menu-heading menu-heading'
      h.setAttribute('role', 'presentation')
      h.textContent = heading
      panel.appendChild(h)
    }

    itemButtons = []
    currentItems.forEach((item, index) => {
      if (index > 0 && item.separatorBefore) {
        const sep = document.createElement('div')
        sep.className = 'pf-menu-separator menu-separator'
        sep.setAttribute('role', 'separator')
        panel!.appendChild(sep)
      }
      if (item.headingBefore) {
        const gh = document.createElement('div')
        gh.className = 'pf-menu-heading menu-heading'
        gh.setAttribute('role', 'presentation')
        gh.textContent = item.headingBefore
        panel!.appendChild(gh)
      }

      const btn = document.createElement('button')
      btn.type = 'button'
      btn.disabled = Boolean(item.disabled)
      btn.setAttribute(
        'role',
        item.checked === undefined
          ? 'menuitem'
          : item.checkType === 'checkbox'
            ? 'menuitemcheckbox'
            : 'menuitemradio'
      )
      if (item.checked !== undefined) {
        btn.setAttribute('aria-checked', String(item.checked))
      }
      btn.className = `pf-menu-item menu-item${item.danger ? ' danger' : ''}${
        item.checked ? ' checked' : ''
      }${item.hideCheck ? ' pf-menu-item--no-check' : ''}`

      if (item.icon) {
        const iconWrap = document.createElement('span')
        iconWrap.className = 'pf-menu-item-icon menu-item-icon'
        iconWrap.setAttribute('aria-hidden', 'true')
        iconWrap.appendChild(createIcon(item.icon, { size: 14 }))
        btn.appendChild(iconWrap)
      }

      const lbl = document.createElement('span')
      lbl.className = 'pf-menu-item-label menu-item-label'
      lbl.textContent = item.label
      btn.appendChild(lbl)

      if (item.hint) {
        const hint = document.createElement('span')
        hint.className = 'pf-menu-item-hint menu-item-hint'
        hint.textContent = item.hint
        btn.appendChild(hint)
      }

      btn.addEventListener('mouseenter', () => {
        if (currentItems[index]?.disabled) {
          activeIndex = -1
        } else {
          activeIndex = index
        }
        syncActive()
      })
      btn.addEventListener('click', () => {
        const latest = currentItems[index] ?? item
        choose(latest)
      })
      itemButtons.push(btn)
      panel!.appendChild(btn)
    })

    panel.addEventListener('mouseleave', () => {
      activeIndex = -1
      syncActive()
    })

    document.body.appendChild(panel)
    const box = trigger.getBoundingClientRect()
    const width = panel.offsetWidth || 184
    const height = panel.offsetHeight || 100
    const rawLeft = align === 'right' ? box.right - width : box.left
    const below = box.bottom + 4
    const flip = below + height > window.innerHeight - 8 && box.top > window.innerHeight - box.bottom
    const top = flip ? Math.max(8, box.top - 4 - height) : below
    const left = Math.max(8, Math.min(rawLeft, window.innerWidth - width - 8))
    panel.style.top = `${top}px`
    panel.style.left = `${left}px`

    activeIndex = -1
    syncActive()

    panel.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        close(true)
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (!currentItems.length) return
        const step = event.key === 'ArrowDown' ? 1 : -1
        activeIndex =
          activeIndex < 0
            ? step > 0
              ? 0
              : currentItems.length - 1
            : (activeIndex + step + currentItems.length) % currentItems.length
        syncActive()
      } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        if (!currentItems.length) return
        activeIndex = event.key === 'Home' ? 0 : currentItems.length - 1
        syncActive()
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        const selected = activeIndex >= 0 ? currentItems[activeIndex] : undefined
        if (selected) choose(selected)
      }
    })

    trigger.classList.add('open')
    trigger.setAttribute('aria-expanded', 'true')
    panel.focus()

    document.addEventListener('mousedown', onDocDown)
    window.addEventListener('resize', onWindowDismiss)
    window.addEventListener('scroll', onWindowScroll, true)
  }

  const onTriggerClick = (): void => {
    if (panel) close(true)
    else open()
  }

  const onTriggerKeyDown = (event: KeyboardEvent): void => {
    if (!panel && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      open()
    }
  }

  trigger.addEventListener('click', onTriggerClick)
  trigger.addEventListener('keydown', onTriggerKeyDown)

  return {
    open,
    close,
    isOpen: () => panel !== null,
    destroy: () => {
      close(false)
      trigger.removeEventListener('click', onTriggerClick)
      trigger.removeEventListener('keydown', onTriggerKeyDown)
    }
  }
}
