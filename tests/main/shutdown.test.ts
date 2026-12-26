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
