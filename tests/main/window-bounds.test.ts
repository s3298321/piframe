import { describe, expect, it } from 'vitest'
import {
  computeOnboardingMinimumSize,
  computeOnboardingWindowBounds,
  computeWelcomeMinimumSize,
  computeWelcomeWindowBounds,
  computeWorkspaceMinimumSize,
  ONBOARDING_MIN_HEIGHT,
  ONBOARDING_MIN_WIDTH,
  ONBOARDING_WINDOW_HEIGHT,
  ONBOARDING_WINDOW_WIDTH,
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

  it('grows welcome window height for recent projects up to max height', () => {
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

  it('centers onboarding window on normal displays and clamps on small displays', () => {
    const workArea = { x: 100, y: 25, width: 1440, height: 875 }
    expect(ONBOARDING_WINDOW_WIDTH).toBe(700)
    expect(ONBOARDING_WINDOW_HEIGHT).toBe(680)
    expect(ONBOARDING_MIN_WIDTH).toBe(560)
    expect(ONBOARDING_MIN_HEIGHT).toBe(480)

    expect(computeOnboardingWindowBounds(workArea)).toEqual({
      x: 470,
      y: 123,
      width: 700,
      height: 680
    })

    // Fits custom measured content height (clamped to min height and display work area)
    expect(computeOnboardingWindowBounds(workArea, 742)).toEqual({
      x: 470,
      y: 92,
      width: 700,
      height: 742
    })
    expect(computeOnboardingWindowBounds(workArea, 300)).toEqual({
      x: 470,
      y: 223,
      width: 700,
      height: 480
    })
    expect(computeOnboardingWindowBounds(workArea, 1200)).toEqual({
      x: 470,
      y: 25,
      width: 700,
      height: 875
    })
    expect(computeOnboardingMinimumSize(workArea)).toEqual({
      width: 560,
      height: 480
    })

    const small = { x: 0, y: 0, width: 600, height: 500 }
    expect(computeOnboardingWindowBounds(small)).toEqual({
      x: 0,
      y: 0,
      width: 600,
      height: 500
    })
    expect(computeOnboardingMinimumSize(small)).toEqual({
      width: 560,
      height: 480
    })

    const tiny = { x: 0, y: 0, width: 480, height: 400 }
    expect(computeOnboardingMinimumSize(tiny)).toEqual({
      width: 480,
      height: 400
    })
  })
})
