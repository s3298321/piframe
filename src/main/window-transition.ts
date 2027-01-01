export const DEFAULT_WINDOW_REVEAL_FALLBACK_MS = 4000
export const DEFAULT_READY_TO_SHOW_FALLBACK_MS = 1500

export type WindowMode = 'welcome' | 'workspace'

export interface WindowSurfaceInput {
  mode: WindowMode
  platform: NodeJS.Platform
  solidBackgroundColor: string
  reducedTransparency: boolean
}

export interface WindowSurfaceOptions {
  backgroundColor: string
  vibrancy?: 'under-window'
  visualEffectState?: 'followWindow'
}

/**
 * Computes native window surface options.
 * The welcome window stays solid-opaque so macOS vibrancy/appearance updates
 * while opening a project cannot flash the little window transparent.
 */
export function resolveWindowSurfaceOptions(input: WindowSurfaceInput): WindowSurfaceOptions {
  if (input.platform === 'darwin' && input.mode === 'workspace' && !input.reducedTransparency) {
    return {
      vibrancy: 'under-window',
      visualEffectState: 'followWindow',
      backgroundColor: '#00000000'
    }
  }
  return {
    backgroundColor: input.solidBackgroundColor
  }
}

export interface WindowRevealGateOptions {
  onReveal: () => void
  fallbackMs?: number
  readyToShowFallbackMs?: number
}

export interface WindowRevealGate {
  markReadyToShow: () => void
  markRendererReady: () => void
  markFailed: () => void
  dispose: () => void
}

/**
 * Coordinates showing a hidden BrowserWindow only after BOTH Electron's
 * `ready-to-show` and the renderer's post-mount paint signal have arrived,
 * with bounded fallbacks so a window can never stay invisible indefinitely.
 */
export function createWindowRevealGate(options: WindowRevealGateOptions): WindowRevealGate {
  const fallbackMs = options.fallbackMs ?? DEFAULT_WINDOW_REVEAL_FALLBACK_MS
  const readyToShowFallbackMs =
    options.readyToShowFallbackMs ?? DEFAULT_READY_TO_SHOW_FALLBACK_MS

  let readyToShow = false
  let rendererReady = false
  let settled = false
  let readyToShowTimer: ReturnType<typeof setTimeout> | null = null
  let hardFallbackTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimers = (): void => {
    if (readyToShowTimer !== null) {
      clearTimeout(readyToShowTimer)
      readyToShowTimer = null
    }
    if (hardFallbackTimer !== null) {
      clearTimeout(hardFallbackTimer)
      hardFallbackTimer = null
    }
  }

  const reveal = (): void => {
    if (settled) return
    settled = true
    clearTimers()
    options.onReveal()
  }

  hardFallbackTimer = setTimeout(reveal, fallbackMs)

  return {
    markReadyToShow() {
      if (settled || readyToShow) return
      readyToShow = true
      if (rendererReady) {
        reveal()
        return
      }
      readyToShowTimer = setTimeout(reveal, readyToShowFallbackMs)
    },

    markRendererReady() {
      if (settled || rendererReady) return
      rendererReady = true
      if (readyToShow) {
        reveal()
      }
    },

    markFailed() {
      reveal()
    },

    dispose() {
      if (settled) return
      settled = true
      clearTimers()
    }
  }
}
