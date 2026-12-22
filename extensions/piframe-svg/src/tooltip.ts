/**
 * Lightweight app-rendered hover & focus tooltip controller matching piframe's
 * built-in Tooltip component (150ms hover delay, viewport clamping, keyboard focus,
 * and `piframe:tooltip` cross-app coordination).
 */

const TOOLTIP_EVENT = 'piframe:tooltip'
const HOVER_DELAY_MS = 150
const VIEWPORT_MARGIN = 8
const OFFSET_PX = 8

let tooltipCounter = 0

export interface TooltipBinding {
  setLabel: (label: string) => void
  destroy: () => void
}

export interface TooltipController {
  attach: (target: HTMLElement, initialLabel: string) => TooltipBinding
  hide: () => void
  destroy: () => void
}

export function createTooltipController(): TooltipController {
  const controllerId = `piframe-svg-tooltip-${++tooltipCounter}`
  let bubble: HTMLDivElement | null = null
  let activeTarget: HTMLElement | null = null
  let activeLabel = ''
  let hoverTimer: ReturnType<typeof setTimeout> | null = null
  let focusedTarget: HTMLElement | null = null
  let destroyed = false
  const cleanups = new Set<() => void>()

  const clearTimer = (): void => {
    if (hoverTimer !== null) {
      clearTimeout(hoverTimer)
      hoverTimer = null
    }
  }

  const ensureBubble = (): HTMLDivElement => {
    if (bubble) return bubble
    const el = document.createElement('div')
    el.className = 'tooltip piframe-svg-tooltip'
    el.setAttribute('role', 'tooltip')
    el.id = controllerId
    el.style.display = 'none'
    document.body.appendChild(el)
    bubble = el
    return el
  }

  const positionBubble = (target: HTMLElement, el: HTMLDivElement): void => {
    const box = target.getBoundingClientRect()
    const rect = el.getBoundingClientRect()
    const width = rect.width || 120
    const height = rect.height || 28
    const winW = typeof window !== 'undefined' ? window.innerWidth : 800
    const winH = typeof window !== 'undefined' ? window.innerHeight : 600

    const above = box.top - height - OFFSET_PX
    const preferredTop = above >= VIEWPORT_MARGIN ? above : box.bottom + OFFSET_PX
    const top = Math.max(VIEWPORT_MARGIN, Math.min(preferredTop, winH - height - VIEWPORT_MARGIN))
    const preferredLeft = box.left + (box.width - width) / 2
    const left = Math.max(VIEWPORT_MARGIN, Math.min(preferredLeft, winW - width - VIEWPORT_MARGIN))

    el.style.top = `${Math.round(top)}px`
    el.style.left = `${Math.round(left)}px`
    el.style.visibility = 'visible'
  }

  const hide = (): void => {
    clearTimer()
    if (activeTarget && activeTarget.getAttribute('aria-describedby') === controllerId) {
      activeTarget.removeAttribute('aria-describedby')
    }
    activeTarget = null
    activeLabel = ''
    if (bubble) {
      bubble.style.display = 'none'
      bubble.style.visibility = 'hidden'
    }
  }

  const show = (target: HTMLElement, label: string): void => {
    if (destroyed) return
    const trimmed = label.trim()
    if (!trimmed) {
      hide()
      return
    }
    if (target instanceof HTMLButtonElement && target.disabled) {
      hide()
      return
    }

    document.dispatchEvent(new CustomEvent(TOOLTIP_EVENT, { detail: controllerId }))

    if (activeTarget && activeTarget !== target) {
      if (activeTarget.getAttribute('aria-describedby') === controllerId) {
        activeTarget.removeAttribute('aria-describedby')
      }
    }

    activeTarget = target
    activeLabel = trimmed
    target.setAttribute('aria-describedby', controllerId)

    const el = ensureBubble()
    el.textContent = trimmed
    el.style.visibility = 'hidden'
    el.style.display = ''
    positionBubble(target, el)
  }

  const onOtherTooltip = (event: Event): void => {
    const detail = (event as CustomEvent<string>).detail
    if (detail !== controllerId) {
      hide()
    }
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && activeTarget) {
      hide()
    }
  }

  const onViewportChange = (): void => {
    if (activeTarget) hide()
  }

  document.addEventListener(TOOLTIP_EVENT, onOtherTooltip)
  document.addEventListener('keydown', onKeyDown)
  window.addEventListener('resize', onViewportChange)
  window.addEventListener('scroll', onViewportChange, true)

  const attach = (target: HTMLElement, initialLabel: string): TooltipBinding => {
    let label = initialLabel
    // Remove native title to avoid duplicate browser tooltips.
    target.removeAttribute('title')

    const onPointerEnter = (): void => {
      if (destroyed || !label.trim()) return
      clearTimer()
      hoverTimer = setTimeout(() => {
        hoverTimer = null
        show(target, label)
      }, HOVER_DELAY_MS)
    }

    const onPointerLeave = (): void => {
      clearTimer()
      if (focusedTarget !== target && activeTarget === target) {
        hide()
      }
    }

    const onFocus = (): void => {
      if (destroyed || !label.trim()) return
      clearTimer()
      focusedTarget = target
      show(target, label)
    }

    const onBlur = (): void => {
      if (focusedTarget === target) {
        focusedTarget = null
      }
      if (activeTarget === target) {
        hide()
      }
    }

    const onClick = (): void => {
      clearTimer()
      if (activeTarget === target) {
        hide()
      }
    }

    target.addEventListener('pointerenter', onPointerEnter)
    target.addEventListener('pointerleave', onPointerLeave)
    target.addEventListener('focus', onFocus)
    target.addEventListener('blur', onBlur)
    target.addEventListener('click', onClick)

    const unbind = (): void => {
      target.removeEventListener('pointerenter', onPointerEnter)
      target.removeEventListener('pointerleave', onPointerLeave)
      target.removeEventListener('focus', onFocus)
      target.removeEventListener('blur', onBlur)
      target.removeEventListener('click', onClick)
      if (focusedTarget === target) focusedTarget = null
      if (activeTarget === target) hide()
      cleanups.delete(unbind)
    }

    cleanups.add(unbind)

    return {
      setLabel: (nextLabel: string) => {
        label = nextLabel
        if (activeTarget === target) {
          if (label.trim()) {
            activeLabel = label.trim()
            if (bubble) {
              bubble.textContent = activeLabel
              positionBubble(target, bubble)
            }
          } else {
            hide()
          }
        }
      },
      destroy: unbind
    }
  }

  const destroy = (): void => {
    if (destroyed) return
    destroyed = true
    hide()
    for (const unbind of Array.from(cleanups)) {
      unbind()
    }
    cleanups.clear()
    document.removeEventListener(TOOLTIP_EVENT, onOtherTooltip)
    document.removeEventListener('keydown', onKeyDown)
    window.removeEventListener('resize', onViewportChange)
    window.removeEventListener('scroll', onViewportChange, true)
    bubble?.remove()
    bubble = null
  }

  return { attach, hide, destroy }
}
