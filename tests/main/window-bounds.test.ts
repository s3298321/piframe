import { describe, expect, it } from 'vitest'
import {
  computeWelcomeMinimumSize,
  computeWelcomeWindowBounds,
  computeWorkspaceMinimumSize,
  WELCOME_BASE_HEIGHT,
  WELCOME_MAX_HEIGHT,
  WELCOME_MIN_HEIGHT,
  WELCOME_MIN_WIDTH,
  WELCOME_WINDOW_WIDTH,
  WORKSPACE_MIN_HEIGHT,
  WORKSPACE_MIN_WIDTH
} from '../../src/main/window-bounds'

describe('window bounds helpers', () => {
  it('centers compact welcome window on the active display work area', () => {
    const workArea = { x: 100, y: 25, width: 1440, height: 875 }

    expect(computeWelcomeWindowBounds(workArea, 0)).toEqual({
      x: 580,
      y: 363,
      width: WELCOME_WINDOW_WIDTH,
      height: WELCOME_BASE_HEIGHT
    })
  })

  it('grows welcome window height for recent vaults up to max height', () => {
    const workArea = { x: 0, y: 25, width: 1728, height: 1055 }

    const oneRecent = computeWelcomeWindowBounds(workArea, 1)
    const threeRecent = computeWelcomeWindowBounds(workArea, 3)
    const manyRecent = computeWelcomeWindowBounds(workArea, 12)

    expect(oneRecent.width).toBe(WELCOME_WINDOW_WIDTH)
    expect(oneRecent.height).toBeGreaterThan(WELCOME_BASE_HEIGHT)
    expect(threeRecent.height).toBeGreaterThan(oneRecent.height)
    expect(manyRecent.height).toBe(WELCOME_MAX_HEIGHT)
  })

  it('supports negative coordinates on secondary displays and clamps to small screens', () => {
    const secondary = { x: -1920, y: 0, width: 1920, height: 1080 }
    const bounds = computeWelcomeWindowBounds(secondary, 1)
    expect(bounds.x).toBe(-1920 + Math.round((1920 - WELCOME_WINDOW_WIDTH) / 2))

    const tiny = { x: 0, y: 0, width: 360, height: 260 }
    expect(computeWelcomeWindowBounds(tiny, 5)).toEqual({
      x: 0,
      y: 0,
      width: 360,
      height: 260
    })
    expect(computeWelcomeMinimumSize(tiny)).toEqual({ width: 360, height: WELCOME_MIN_HEIGHT })
    expect(computeWorkspaceMinimumSize(tiny)).toEqual({ width: 360, height: 260 })
  })

  it('returns standard minimum sizes on normal displays', () => {
    const workArea = { x: 0, y: 25, width: 1440, height: 875 }
    expect(computeWelcomeMinimumSize(workArea)).toEqual({
      width: WELCOME_MIN_WIDTH,
      height: WELCOME_MIN_HEIGHT
    })
    expect(computeWorkspaceMinimumSize(workArea)).toEqual({
      width: WORKSPACE_MIN_WIDTH,
      height: WORKSPACE_MIN_HEIGHT
    })
  })
})
