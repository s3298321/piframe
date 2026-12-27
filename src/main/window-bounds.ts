export interface WindowRect {
  x: number
  y: number
  width: number
  height: number
}

export interface WindowSize {
  width: number
  height: number
}

export const WELCOME_WINDOW_WIDTH = 480
export const WELCOME_MIN_WIDTH = 420
export const WELCOME_MIN_HEIGHT = 180
export const WELCOME_BASE_HEIGHT = 200
export const WELCOME_MAX_HEIGHT = 520

export const ONBOARDING_WINDOW_WIDTH = 700
export const ONBOARDING_WINDOW_HEIGHT = 680
export const ONBOARDING_MIN_WIDTH = 560
export const ONBOARDING_MIN_HEIGHT = 480

export const WORKSPACE_MIN_WIDTH = 760
export const WORKSPACE_MIN_HEIGHT = 520

// Natural heights of the welcome layout in styles.css (.welcome-*), so the list ends one content padding above the window edge.
const WELCOME_RECENT_HEADER_AND_BASE_HEIGHT = 226
const WELCOME_RECENT_ROW_HEIGHT = 61

export function computeWelcomeWindowBounds(workArea: WindowRect, recentCount: number): WindowRect {
  const targetHeight =
    recentCount <= 0
      ? WELCOME_BASE_HEIGHT
      : Math.min(WELCOME_MAX_HEIGHT, WELCOME_RECENT_HEADER_AND_BASE_HEIGHT + recentCount * WELCOME_RECENT_ROW_HEIGHT)

  const width = Math.min(WELCOME_WINDOW_WIDTH, workArea.width)
  const height = Math.min(targetHeight, workArea.height)
  const x = Math.round(workArea.x + (workArea.width - width) / 2)
  const y = Math.round(workArea.y + (workArea.height - height) / 2)

  return { x, y, width, height }
}

export function computeWelcomeMinimumSize(workArea: WindowRect): WindowSize {
  return {
    width: Math.min(WELCOME_MIN_WIDTH, workArea.width),
    height: Math.min(WELCOME_MIN_HEIGHT, workArea.height)
  }
}

export function computeOnboardingWindowBounds(
  workArea: WindowRect,
  desiredHeight?: number
): WindowRect {
  const rawHeight =
    typeof desiredHeight === 'number' && Number.isFinite(desiredHeight) && desiredHeight > 0
      ? Math.max(ONBOARDING_MIN_HEIGHT, Math.ceil(desiredHeight))
      : ONBOARDING_WINDOW_HEIGHT
  const width = Math.min(ONBOARDING_WINDOW_WIDTH, workArea.width)
  const height = Math.min(rawHeight, workArea.height)
  const x = Math.round(workArea.x + (workArea.width - width) / 2)
  const y = Math.round(workArea.y + (workArea.height - height) / 2)

  return { x, y, width, height }
}

export function computeOnboardingMinimumSize(workArea: WindowRect): WindowSize {
  return {
    width: Math.min(ONBOARDING_MIN_WIDTH, workArea.width),
    height: Math.min(ONBOARDING_MIN_HEIGHT, workArea.height)
  }
}

export function computeWorkspaceMinimumSize(workArea: WindowRect): WindowSize {
  return {
    width: Math.min(WORKSPACE_MIN_WIDTH, workArea.width),
    height: Math.min(WORKSPACE_MIN_HEIGHT, workArea.height)
  }
}
