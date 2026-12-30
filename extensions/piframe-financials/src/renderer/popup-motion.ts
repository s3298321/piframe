/**
 * Origin-animated pop-up sheet transitions matching piframe-organizer / piframe-diet.
 */

import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'

export interface PopupRect {
  left: number
  top: number
  width: number
  height: number
}

export interface PopupOrigin {
  rect?: PopupRect
  element?: HTMLElement | null
}

const POPUP_OPEN_DURATION_MS = 160
const POPUP_OPEN_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'
const POPUP_BACKDROP_OPEN_DURATION_MS = 140
const POPUP_CLOSE_DURATION_MS = 120
const POPUP_CLOSE_EASING = 'cubic-bezier(0.4, 0, 1, 1)'
const POPUP_FALLBACK_SCALE = 0.95

function isUsableRect(rect: PopupRect | null | undefined): rect is PopupRect {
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

function readRect(el: HTMLElement | null | undefined): PopupRect | null {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null
  const r = el.getBoundingClientRect()
  const rect = { left: r.left, top: r.top, width: r.width, height: r.height }
  return isUsableRect(rect) ? rect : null
}

export function captureElementOrigin(element: HTMLElement | null | undefined): PopupOrigin | null {
  if (!element) return null
  return { rect: readRect(element) ?? undefined, element }
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function canAnimate(el: HTMLElement | null): el is HTMLElement {
  return el !== null && typeof el.animate === 'function' && !prefersReducedMotion()
}

function computeDelta(originRect: PopupRect | null, dialogRect: PopupRect) {
  if (!isUsableRect(originRect) || !isUsableRect(dialogRect)) {
    return { dx: 0, dy: 0, scale: POPUP_FALLBACK_SCALE }
  }
  const ox = originRect.left + originRect.width / 2
  const oy = originRect.top + originRect.height / 2
  const dx = ox - (dialogRect.left + dialogRect.width / 2)
  const dy = oy - (dialogRect.top + dialogRect.height / 2)
  const area = Math.sqrt((originRect.width * originRect.height) / (dialogRect.width * dialogRect.height))
  const scale = Math.min(0.86, Math.max(0.42, area * 1.15))
  return { dx, dy, scale }
}

export function usePopupOriginMotion(params: {
  backdropRef: RefObject<HTMLElement | null>
  dialogRef: RefObject<HTMLElement | null>
  origin: PopupOrigin | null | undefined
  openKey: string
}): { isClosing: boolean; animateClose: (onComplete: () => void) => void } {
  const { backdropRef, dialogRef, origin, openKey } = params
  const [isClosing, setIsClosing] = useState(false)
  const originRef = useRef(origin)
  originRef.current = origin
  const closingRef = useRef(false)
  const animsRef = useRef<Animation[]>([])

  const cancelAll = useCallback(() => {
    for (const a of animsRef.current) {
      try {
        a.cancel()
      } catch {
        // ignore
      }
    }
    animsRef.current = []
  }, [])

  useLayoutEffect(() => {
    closingRef.current = false
    setIsClosing(false)
    cancelAll()

    const dialog = dialogRef.current
    const backdrop = backdropRef.current
    if (canAnimate(dialog)) {
      const dialogRect = readRect(dialog)
      const originRect = originRef.current?.rect ?? readRect(originRef.current?.element)
      if (dialogRect) {
        const { dx, dy, scale } = computeDelta(originRect, dialogRect)
        animsRef.current.push(
          dialog.animate(
            [
              { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, opacity: 0 },
              { transform: 'translate(0px, 0px) scale(1)', opacity: 1 }
            ],
            { duration: POPUP_OPEN_DURATION_MS, easing: POPUP_OPEN_EASING }
          )
        )
      }
      if (canAnimate(backdrop)) {
        animsRef.current.push(
          backdrop.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: POPUP_BACKDROP_OPEN_DURATION_MS,
            easing: 'ease-out'
          })
        )
      }
    }
    return () => {
      closingRef.current = false
      cancelAll()
    }
  }, [openKey, backdropRef, dialogRef, cancelAll])

  const animateClose = useCallback(
    (onComplete: () => void) => {
      if (closingRef.current) return
      const dialog = dialogRef.current
      const backdrop = backdropRef.current
      if (!canAnimate(dialog)) {
        cancelAll()
        onComplete()
        return
      }
      closingRef.current = true
      setIsClosing(true)
      cancelAll()
      const dialogRect = readRect(dialog)
      const originRect = readRect(originRef.current?.element) ?? originRef.current?.rect ?? null
      const { dx, dy, scale } = dialogRect
        ? computeDelta(originRect, dialogRect)
        : { dx: 0, dy: 0, scale: POPUP_FALLBACK_SCALE }

      const anim = dialog.animate(
        [
          { transform: 'translate(0px, 0px) scale(1)', opacity: 1 },
          { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, opacity: 0 }
        ],
        { duration: POPUP_CLOSE_DURATION_MS, easing: POPUP_CLOSE_EASING, fill: 'forwards' }
      )
      animsRef.current.push(anim)
      if (canAnimate(backdrop)) {
        animsRef.current.push(
          backdrop.animate([{ opacity: 1 }, { opacity: 0 }], {
            duration: POPUP_CLOSE_DURATION_MS,
            easing: 'ease-in',
            fill: 'forwards'
          })
        )
      }
      void Promise.resolve(anim.finished).then(
        () => {
          closingRef.current = false
          onComplete()
        },
        () => {}
      )
    },
    [backdropRef, dialogRef, cancelAll]
  )

  return { isClosing, animateClose }
}
