import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'

export interface PopupRect {
  left: number
  top: number
  width: number
  height: number
}

export interface PopupEntityAttr {
  attr: 'data-purpose-id' | 'data-goal-id' | 'data-tactical-id'
  value: string
}

export interface PopupOrigin {
  rect?: PopupRect
  entityAttr?: PopupEntityAttr
  element?: HTMLElement | null
}

export interface OriginTransform {
  dx: number
  dy: number
  scale: number
  isFallback: boolean
}

export const POPUP_OPEN_DURATION_MS = 160
export const POPUP_OPEN_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'
export const POPUP_BACKDROP_OPEN_DURATION_MS = 140
export const POPUP_CLOSE_DURATION_MS = 120
export const POPUP_CLOSE_EASING = 'cubic-bezier(0.4, 0, 1, 1)'
export const POPUP_FALLBACK_SCALE = 0.95

const SCALE_MIN = 0.42
const SCALE_MAX = 0.86
const SCALE_AREA_FACTOR = 1.15

export function isUsableRect(rect: PopupRect | null | undefined): rect is PopupRect {
  return (
    rect != null &&
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  )
}

function readElementRect(el: HTMLElement | null | undefined): PopupRect | null {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null
  const r = el.getBoundingClientRect()
  const rect: PopupRect = {
    left: r.left,
    top: r.top,
    width: r.width,
    height: r.height
  }
  return isUsableRect(rect) ? rect : null
}

function intersectsHost(rect: PopupRect, hostEl: HTMLElement | null): boolean {
  const hostRect = readElementRect(hostEl)
  if (!hostRect) return true
  return (
    rect.left + rect.width > hostRect.left &&
    rect.left < hostRect.left + hostRect.width &&
    rect.top + rect.height > hostRect.top &&
    rect.top < hostRect.top + hostRect.height
  )
}

function findEntityElement(
  hostEl: HTMLElement,
  entityAttr: PopupEntityAttr
): HTMLElement | null {
  const candidates = hostEl.querySelectorAll<HTMLElement>(`[${entityAttr.attr}]`)
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i]
    if (candidate && candidate.getAttribute(entityAttr.attr) === entityAttr.value) {
      return candidate
    }
  }
  return null
}

export function captureElementOrigin(
  element: HTMLElement | null | undefined,
  entityAttr?: PopupEntityAttr
): PopupOrigin | null {
  if (!element && !entityAttr) return null
  const rect = readElementRect(element) ?? undefined
  return {
    rect,
    entityAttr,
    element: element ?? null
  }
}

export function resolvePopupOriginRect(
  origin: PopupOrigin | null | undefined,
  hostEl: HTMLElement | null,
  options?: { liveOnly?: boolean }
): PopupRect | null {
  if (!origin) return null
  const liveOnly = options?.liveOnly === true

  if (!liveOnly && isUsableRect(origin.rect) && intersectsHost(origin.rect, hostEl)) {
    return origin.rect
  }

  if (origin.entityAttr && hostEl) {
    const entityEl = findEntityElement(hostEl, origin.entityAttr)
    const liveRect = readElementRect(entityEl)
    return liveRect && intersectsHost(liveRect, hostEl) ? liveRect : null
  }

  if (origin.element && origin.element.isConnected) {
    const liveRect = readElementRect(origin.element)
    return liveRect && intersectsHost(liveRect, hostEl) ? liveRect : null
  }

  return null
}

export function computeOriginTransform(
  originRect: PopupRect | null,
  dialogRect: PopupRect
): OriginTransform {
  if (!isUsableRect(originRect) || !isUsableRect(dialogRect)) {
    return {
      dx: 0,
      dy: 0,
      scale: POPUP_FALLBACK_SCALE,
      isFallback: true
    }
  }

  const originCx = originRect.left + originRect.width / 2
  const originCy = originRect.top + originRect.height / 2
  const dialogCx = dialogRect.left + dialogRect.width / 2
  const dialogCy = dialogRect.top + dialogRect.height / 2

  const areaRatio = Math.sqrt(
    (originRect.width * originRect.height) / (dialogRect.width * dialogRect.height)
  )
  const scale = Math.min(SCALE_MAX, Math.max(SCALE_MIN, areaRatio * SCALE_AREA_FACTOR))

  return {
    dx: originCx - dialogCx,
    dy: originCy - dialogCy,
    scale,
    isFallback: false
  }
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function canAnimateElement(el: HTMLElement | null): el is HTMLElement {
  return el !== null && typeof el.animate === 'function' && !prefersReducedMotion()
}

function safeCancel(anim: Animation | null): void {
  if (!anim) return
  try {
    anim.cancel()
  } catch {
    // Ignore cancellation errors on detached nodes or mocked animations.
  }
}

export interface UsePopupOriginMotionParams {
  hostRef: RefObject<HTMLElement | null>
  backdropRef: RefObject<HTMLElement | null>
  dialogRef: RefObject<HTMLElement | null>
  origin: PopupOrigin | null | undefined
  openKey: string
}

export interface PopupOriginMotionResult {
  isClosing: boolean
  animateClose: (onComplete: () => void) => void
}

export function usePopupOriginMotion({
  hostRef,
  backdropRef,
  dialogRef,
  origin,
  openKey
}: UsePopupOriginMotionParams): PopupOriginMotionResult {
  const [isClosing, setIsClosing] = useState(false)
  const originRef = useRef(origin)
  originRef.current = origin
  const closingRef = useRef(false)
  const closeTokenRef = useRef(0)
  const dialogAnimRef = useRef<Animation | null>(null)
  const backdropAnimRef = useRef<Animation | null>(null)

  const cancelAnimations = useCallback((): void => {
    safeCancel(dialogAnimRef.current)
    safeCancel(backdropAnimRef.current)
    dialogAnimRef.current = null
    backdropAnimRef.current = null
  }, [])

  useLayoutEffect(() => {
    closeTokenRef.current += 1
    closingRef.current = false
    setIsClosing(false)
    cancelAnimations()

    const dialog = dialogRef.current
    const backdrop = backdropRef.current

    if (canAnimateElement(dialog)) {
      const dialogRect = dialog.getBoundingClientRect()
      const originRect = resolvePopupOriginRect(originRef.current, hostRef.current)
      const { dx, dy, scale } = computeOriginTransform(originRect, {
        left: dialogRect.left,
        top: dialogRect.top,
        width: dialogRect.width,
        height: dialogRect.height
      })

      dialogAnimRef.current = dialog.animate(
        [
          {
            transform: `translate(${dx}px, ${dy}px) scale(${scale})`,
            opacity: 0
          },
          {
            transform: 'translate(0px, 0px) scale(1)',
            opacity: 1
          }
        ],
        {
          duration: POPUP_OPEN_DURATION_MS,
          easing: POPUP_OPEN_EASING
        }
      )

      if (canAnimateElement(backdrop)) {
        backdropAnimRef.current = backdrop.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: POPUP_BACKDROP_OPEN_DURATION_MS,
          easing: 'ease-out'
        })
      }
    }

    return () => {
      closeTokenRef.current += 1
      closingRef.current = false
      cancelAnimations()
    }
  }, [openKey, hostRef, backdropRef, dialogRef, cancelAnimations])

  const animateClose = useCallback(
    (onComplete: () => void): void => {
      if (closingRef.current) return

      const dialog = dialogRef.current
      const backdrop = backdropRef.current

      if (!canAnimateElement(dialog)) {
        cancelAnimations()
        onComplete()
        return
      }

      closingRef.current = true
      setIsClosing(true)
      const token = ++closeTokenRef.current
      cancelAnimations()

      const dialogRect = dialog.getBoundingClientRect()
      const closeOriginRect = resolvePopupOriginRect(originRef.current, hostRef.current, {
        liveOnly: true
      })
      const { dx, dy, scale } = computeOriginTransform(closeOriginRect, {
        left: dialogRect.left,
        top: dialogRect.top,
        width: dialogRect.width,
        height: dialogRect.height
      })

      const dialogAnim = dialog.animate(
        [
          {
            transform: 'translate(0px, 0px) scale(1)',
            opacity: 1
          },
          {
            transform: `translate(${dx}px, ${dy}px) scale(${scale})`,
            opacity: 0
          }
        ],
        {
          duration: POPUP_CLOSE_DURATION_MS,
          easing: POPUP_CLOSE_EASING,
          fill: 'forwards'
        }
      )
      dialogAnimRef.current = dialogAnim

      if (canAnimateElement(backdrop)) {
        backdropAnimRef.current = backdrop.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: POPUP_CLOSE_DURATION_MS,
          easing: 'ease-in',
          fill: 'forwards'
        })
      }

      void Promise.resolve(dialogAnim.finished).then(
        () => {
          if (token !== closeTokenRef.current) return
          closingRef.current = false
          onComplete()
        },
        () => {
          // Animation was cancelled (e.g. privacy lock unmount or modal switch).
        }
      )
    },
    [hostRef, backdropRef, dialogRef, cancelAnimations]
  )

  return { isClosing, animateClose }
}
