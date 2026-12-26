// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  POPUP_FALLBACK_SCALE,
  captureElementOrigin,
  computeOriginTransform,
  isUsableRect,
  prefersReducedMotion,
  resolvePopupOriginRect
} from '../src/renderer/popup-motion'

describe('popup-motion helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('computes center-to-center delta and clamped uniform area scale', () => {
    const dialog = { left: 100, top: 80, width: 1000, height: 640 }
    const card = { left: 120, top: 100, width: 240, height: 100 }
    const result = computeOriginTransform(card, dialog)
    expect(result.isFallback).toBe(false)
    expect(result.dx).toBe(240 - 600)
    expect(result.dy).toBe(150 - 400)
    expect(result.scale).toBeGreaterThanOrEqual(0.42)
    expect(result.scale).toBeLessThanOrEqual(0.86)
  })

  it('clamps scale floor to 0.42 for tiny trigger buttons and ceiling to 0.86 for large triggers', () => {
    const dialog = { left: 100, top: 100, width: 1200, height: 800 }
    const tinyButton = { left: 20, top: 20, width: 24, height: 24 }
    const hugeTrigger = { left: 100, top: 100, width: 1100, height: 760 }
    expect(computeOriginTransform(tinyButton, dialog).scale).toBe(0.42)
    expect(computeOriginTransform(hugeTrigger, dialog).scale).toBe(0.86)
  })

  it('falls back to centered scale 0.95 for missing or zero-sized rects', () => {
    const dialog = { left: 100, top: 100, width: 500, height: 400 }
    expect(computeOriginTransform(null, dialog)).toEqual({
      dx: 0,
      dy: 0,
      scale: POPUP_FALLBACK_SCALE,
      isFallback: true
    })
    expect(computeOriginTransform({ left: 0, top: 0, width: 0, height: 0 }, dialog)).toEqual({
      dx: 0,
      dy: 0,
      scale: POPUP_FALLBACK_SCALE,
      isFallback: true
    })
    expect(isUsableRect({ left: 0, top: 0, width: 0, height: 20 })).toBe(false)
  })

  it('resolves live entity rect on close when card moved and returns null when card disappeared', () => {
    const host = document.createElement('div')
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 1200,
      height: 800,
      right: 1200,
      bottom: 800,
      x: 0,
      y: 0,
      toJSON: () => ({})
    })
    const card = document.createElement('article')
    card.setAttribute('data-tactical-id', 'tac-1')
    vi.spyOn(card, 'getBoundingClientRect').mockReturnValue({
      left: 600,
      top: 200,
      width: 240,
      height: 90,
      right: 840,
      bottom: 290,
      x: 600,
      y: 200,
      toJSON: () => ({})
    })
    host.appendChild(card)
    document.body.appendChild(host)

    const origin = {
      rect: { left: 100, top: 200, width: 240, height: 90 },
      entityAttr: { attr: 'data-tactical-id' as const, value: 'tac-1' }
    }

    // Open prefers captured rect
    expect(resolvePopupOriginRect(origin, host)).toEqual(origin.rect)
    // Close re-queries live card position
    expect(resolvePopupOriginRect(origin, host, { liveOnly: true })).toEqual({
      left: 600,
      top: 200,
      width: 240,
      height: 90
    })

    // Removing the card causes liveOnly lookup to return null (fallback)
    card.remove()
    expect(resolvePopupOriginRect(origin, host, { liveOnly: true })).toBeNull()
  })

  it('returns null when live origin is scrolled completely outside the host viewport', () => {
    const host = document.createElement('div')
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 1000,
      height: 600,
      right: 1000,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({})
    })
    const btn = document.createElement('button')
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue({
      left: 50,
      top: 900,
      width: 80,
      height: 30,
      right: 130,
      bottom: 930,
      x: 50,
      y: 900,
      toJSON: () => ({})
    })
    host.appendChild(btn)
    document.body.appendChild(host)

    const origin = captureElementOrigin(btn)
    expect(resolvePopupOriginRect(origin, host, { liveOnly: true })).toBeNull()
  })

  it('detects prefers-reduced-motion safely', () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: true
    } as MediaQueryList)
    expect(prefersReducedMotion()).toBe(true)
  })
})
