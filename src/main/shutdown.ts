export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 1500

export interface ShutdownControllerOptions {
  shutdown: () => Promise<void>
  quit: () => void
  exit: (code: number) => void
  timeoutMs?: number
}

export interface WindowAllClosedContext {
  isDev: boolean
  isPackaged: boolean
}

export interface ShutdownController {
  onBeforeQuit: (event: { preventDefault: () => void }) => void
  onWindowAllClosed: (platform: NodeJS.Platform, context: WindowAllClosedContext) => void
  onTerminationSignal: () => void
}

/**
 * Coordinates graceful async service shutdown with bounded timeouts and
 * deterministic process termination on OS signals (SIGTERM/SIGINT/SIGHUP).
 */
export function createShutdownController(options: ShutdownControllerOptions): ShutdownController {
  const timeoutMs = options.timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS
  let isQuitting = false
  let isSignalExiting = false
  let boundedShutdownPromise: Promise<void> | null = null

  const runShutdownBounded = (): Promise<void> => {
    if (boundedShutdownPromise) return boundedShutdownPromise

    let cleanup: Promise<void>
    try {
      cleanup = Promise.resolve(options.shutdown()).catch(() => {
        // Best-effort cleanup during shutdown.
      })
    } catch {
      cleanup = Promise.resolve()
    }

    let timer: ReturnType<typeof setTimeout> | null = null
    boundedShutdownPromise = Promise.race([
      cleanup,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs)
      })
    ]).finally(() => {
      if (timer !== null) {
        clearTimeout(timer)
      }
    })

    return boundedShutdownPromise
  }

  return {
    onBeforeQuit(event) {
      if (isQuitting) return
      event.preventDefault()
      isQuitting = true
      void runShutdownBounded().finally(() => {
        options.quit()
      })
    },

    onWindowAllClosed(platform, { isDev, isPackaged }) {
      if (platform !== 'darwin' || isDev || !isPackaged) {
        options.quit()
      }
    },

    onTerminationSignal() {
      if (isSignalExiting) {
        options.exit(0)
        return
      }
      isSignalExiting = true
      isQuitting = true
      void runShutdownBounded().finally(() => {
        options.exit(0)
      })
    }
  }
}
