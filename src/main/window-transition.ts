export const DEFAULT_WINDOW_REVEAL_FALLBACK_MS = 4000
export const DEFAULT_READY_TO_SHOW_FALLBACK_MS = 1500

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
