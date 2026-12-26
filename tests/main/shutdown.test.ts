import { afterEach, describe, expect, it, vi } from 'vitest'
import { createShutdownController } from '../../src/main/shutdown'

describe('createShutdownController', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps macOS packaged app alive on window-all-closed, but quits unpackaged, dev, or non-macOS runs', () => {
    const quit = vi.fn()
    const controller = createShutdownController({
      shutdown: async () => undefined,
      quit,
      exit: vi.fn()
    })

    controller.onWindowAllClosed('darwin', { isDev: false, isPackaged: true })
    expect(quit).not.toHaveBeenCalled()

    controller.onWindowAllClosed('darwin', { isDev: false, isPackaged: false })
    expect(quit).toHaveBeenCalledTimes(1)

    controller.onWindowAllClosed('darwin', { isDev: true, isPackaged: false })
    expect(quit).toHaveBeenCalledTimes(2)

    controller.onWindowAllClosed('linux', { isDev: false, isPackaged: true })
    expect(quit).toHaveBeenCalledTimes(3)
  })

  it('intercepts before-quit once, runs shutdown, and then re-invokes quit', async () => {
    let resolveShutdown!: () => void
    const shutdown = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveShutdown = resolve
        })
    )
    const quit = vi.fn()
    const controller = createShutdownController({
      shutdown,
      quit,
      exit: vi.fn(),
      timeoutMs: 1000
    })

    const firstEvent = { preventDefault: vi.fn() }
    controller.onBeforeQuit(firstEvent)
    expect(firstEvent.preventDefault).toHaveBeenCalledTimes(1)
    expect(shutdown).toHaveBeenCalledTimes(1)
    expect(quit).not.toHaveBeenCalled()

    const secondEvent = { preventDefault: vi.fn() }
    controller.onBeforeQuit(secondEvent)
    expect(secondEvent.preventDefault).not.toHaveBeenCalled()

    resolveShutdown()
    await vi.waitFor(() => {
      expect(quit).toHaveBeenCalledTimes(1)
    })
  })

  it('defers re-invoking quit out of the before-quit microtask turn when shutdown resolves immediately', async () => {
    vi.useFakeTimers()
    const shutdown = vi.fn(async () => undefined)
    const quit = vi.fn()
    const controller = createShutdownController({
      shutdown,
      quit,
      exit: vi.fn(),
      timeoutMs: 1000
    })

    const event = { preventDefault: vi.fn() }
    controller.onBeforeQuit(event)
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(controller.isQuitting()).toBe(true)

    // Flush all microtasks without advancing macrotask timers: Electron's outer
    // before-quit C++ frame has not unwound yet, so quit() must NOT fire here.
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(quit).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(0)
    expect(quit).toHaveBeenCalledTimes(1)
  })

  it('still completes quit on window-all-closed for packaged macOS if quit is already in progress', async () => {
    vi.useFakeTimers()
    let resolveShutdown!: () => void
    const shutdown = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveShutdown = resolve
        })
    )
    const quit = vi.fn()
    const controller = createShutdownController({
      shutdown,
      quit,
      exit: vi.fn(),
      timeoutMs: 1000
    })

    expect(controller.isQuitting()).toBe(false)
    controller.onBeforeQuit({ preventDefault: vi.fn() })
    expect(controller.isQuitting()).toBe(true)

    // Window closes while shutdown is still running: must wait for shutdown, not quit early.
    controller.onWindowAllClosed('darwin', { isDev: false, isPackaged: true })
    await Promise.resolve()
    expect(quit).not.toHaveBeenCalled()

    resolveShutdown()
    await vi.advanceTimersByTimeAsync(0)
    expect(quit).toHaveBeenCalledTimes(1)

    // Even if window-all-closed fires after the initial quit was dropped, it retries quit.
    controller.onWindowAllClosed('darwin', { isDev: false, isPackaged: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(quit).toHaveBeenCalledTimes(2)
  })

  it('exits via app.exit(0) after bounded timeout if shutdown hangs on SIGTERM', async () => {
    vi.useFakeTimers()
    const shutdown = vi.fn(() => new Promise<void>(() => undefined))
    const exit = vi.fn()
    const controller = createShutdownController({
      shutdown,
      quit: vi.fn(),
      exit,
      timeoutMs: 500
    })

    controller.onTerminationSignal()
    expect(shutdown).toHaveBeenCalledTimes(1)
    expect(exit).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(500)
    expect(exit).toHaveBeenCalledTimes(1)
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('forces immediate exit if a second termination signal arrives during shutdown', () => {
    const shutdown = vi.fn(() => new Promise<void>(() => undefined))
    const exit = vi.fn()
    const controller = createShutdownController({
      shutdown,
      quit: vi.fn(),
      exit,
      timeoutMs: 1500
    })

    controller.onTerminationSignal()
    expect(exit).not.toHaveBeenCalled()

    controller.onTerminationSignal()
    expect(exit).toHaveBeenCalledTimes(1)
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('still quits cleanly if shutdown throws an error', async () => {
    const shutdown = vi.fn(async () => {
      throw new Error('dispose failed')
    })
    const exit = vi.fn()
    const controller = createShutdownController({
      shutdown,
      quit: vi.fn(),
      exit,
      timeoutMs: 1500
    })

    controller.onTerminationSignal()
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledWith(0)
    })
  })
})
