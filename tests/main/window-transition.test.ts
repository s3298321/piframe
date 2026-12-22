import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createWindowRevealGate,
  resolveWindowSurfaceOptions
} from '../../src/main/window-transition'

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

describe('resolveWindowSurfaceOptions', () => {
  it('keeps the welcome window solid-opaque on macOS to prevent vibrancy transparency flicker', () => {
    expect(
      resolveWindowSurfaceOptions({
        mode: 'welcome',
        platform: 'darwin',
        solidBackgroundColor: '#111110',
        reducedTransparency: false
      })
    ).toEqual({
      backgroundColor: '#111110'
    })
  })

  it('enables macOS vibrancy on the workspace window when reduced transparency is off', () => {
    expect(
      resolveWindowSurfaceOptions({
        mode: 'workspace',
        platform: 'darwin',
        solidBackgroundColor: '#111110',
        reducedTransparency: false
      })
    ).toEqual({
      vibrancy: 'under-window',
      visualEffectState: 'followWindow',
      backgroundColor: '#00000000'
    })
  })

  it('falls back to solid background when reduced transparency is enabled or off macOS', () => {
    expect(
      resolveWindowSurfaceOptions({
        mode: 'workspace',
        platform: 'darwin',
        solidBackgroundColor: '#faf8f5',
        reducedTransparency: true
      })
    ).toEqual({
      backgroundColor: '#faf8f5'
    })

    expect(
      resolveWindowSurfaceOptions({
        mode: 'workspace',
        platform: 'linux',
        solidBackgroundColor: '#111110',
        reducedTransparency: false
      })
    ).toEqual({
      backgroundColor: '#111110'
    })
  })
})
