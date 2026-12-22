import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWindowRevealGate } from '../../src/main/window-transition'

describe('createWindowRevealGate', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('waits until both ready-to-show and renderer-ready fire (ready-to-show first)', () => {
    const onReveal = vi.fn()
    const gate = createWindowRevealGate({ onReveal })

    gate.markReadyToShow()
    expect(onReveal).not.toHaveBeenCalled()

    gate.markRendererReady()
    expect(onReveal).toHaveBeenCalledTimes(1)

    // Subsequent calls and timers must be no-ops.
    gate.markRendererReady()
    gate.markReadyToShow()
    vi.runAllTimers()
    expect(onReveal).toHaveBeenCalledTimes(1)
  })

  it('waits until both ready-to-show and renderer-ready fire (renderer-ready first)', () => {
    const onReveal = vi.fn()
    const gate = createWindowRevealGate({ onReveal })

    gate.markRendererReady()
    expect(onReveal).not.toHaveBeenCalled()

    gate.markReadyToShow()
    expect(onReveal).toHaveBeenCalledTimes(1)

    vi.runAllTimers()
    expect(onReveal).toHaveBeenCalledTimes(1)
  })

  it('reveals after readyToShowFallbackMs when renderer never signals ready', () => {
    const onReveal = vi.fn()
    const gate = createWindowRevealGate({
      onReveal,
      fallbackMs: 4000,
      readyToShowFallbackMs: 1200
    })

    gate.markReadyToShow()
    vi.advanceTimersByTime(1199)
    expect(onReveal).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(onReveal).toHaveBeenCalledTimes(1)
  })

  it('reveals after fallbackMs when neither event arrives', () => {
    const onReveal = vi.fn()
    createWindowRevealGate({
      onReveal,
      fallbackMs: 3000,
      readyToShowFallbackMs: 1000
    })

    vi.advanceTimersByTime(2999)
    expect(onReveal).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(onReveal).toHaveBeenCalledTimes(1)
  })

  it('reveals immediately on markFailed and never reveals after dispose', () => {
    const onRevealFailed = vi.fn()
    const failedGate = createWindowRevealGate({ onReveal: onRevealFailed })
    failedGate.markFailed()
    expect(onRevealFailed).toHaveBeenCalledTimes(1)

    const onRevealDisposed = vi.fn()
    const disposedGate = createWindowRevealGate({ onReveal: onRevealDisposed })
    disposedGate.dispose()
    disposedGate.markReadyToShow()
    disposedGate.markRendererReady()
    disposedGate.markFailed()
    vi.runAllTimers()
    expect(onRevealDisposed).not.toHaveBeenCalled()
  })
})
