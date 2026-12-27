// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  alphaToAtlasLevel,
  BLOOM_ALPHA_LEVELS,
  DOT_ALPHA_LEVELS,
  getDotSpriteAtlas
} from '../../src/renderer/voice/dotAtlas'
import {
  VoiceTransitionOverlay,
  warmVoiceTransition
} from '../../src/renderer/voice/VoiceTransitionOverlay'
import { VoiceBottomBar } from '../../src/renderer/voice/VoiceBottomBar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface MockCanvas2D {
  fillStyle: string
  globalAlpha: number
  setTransform: ReturnType<typeof vi.fn>
  clearRect: ReturnType<typeof vi.fn>
  beginPath: ReturnType<typeof vi.fn>
  arc: ReturnType<typeof vi.fn>
  fill: ReturnType<typeof vi.fn>
  drawImage: ReturnType<typeof vi.fn>
}

function createMockCanvasContext(): MockCanvas2D {
  return {
    fillStyle: '',
    globalAlpha: 1,
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    drawImage: vi.fn()
  }
}

describe('dotAtlas and VoiceTransitionOverlay optimizations', () => {
  let container: HTMLDivElement
  let root: Root
  let contextsByCanvas: WeakMap<HTMLCanvasElement, MockCanvas2D>

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    contextsByCanvas = new WeakMap()

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      kind: string
    ) {
      if (kind !== '2d') return null
      let ctx = contextsByCanvas.get(this)
      if (!ctx) {
        ctx = createMockCanvasContext()
        contextsByCanvas.set(this, ctx)
      }
      return ctx as unknown as CanvasRenderingContext2D
    } as unknown as typeof HTMLCanvasElement.prototype.getContext)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('maps low and high alpha values smoothly onto quadratic sprite atlas levels', () => {
    expect(alphaToAtlasLevel(0)).toBe(-1)
    expect(alphaToAtlasLevel(-0.1)).toBe(-1)
    expect(alphaToAtlasLevel(0.012)).toBeGreaterThanOrEqual(5)
    expect(alphaToAtlasLevel(0.012)).toBeLessThanOrEqual(8)
    expect(alphaToAtlasLevel(0.097, BLOOM_ALPHA_LEVELS)).toBeGreaterThanOrEqual(18)
    expect(alphaToAtlasLevel(0.097, BLOOM_ALPHA_LEVELS)).toBeLessThan(BLOOM_ALPHA_LEVELS)
    expect(alphaToAtlasLevel(1)).toBe(DOT_ALPHA_LEVELS - 1)
    expect(alphaToAtlasLevel(2)).toBe(DOT_ALPHA_LEVELS - 1)
  })

  it('caches the sprite atlas per fill color and builds both dot and bloom rows once', () => {
    const uniqueFill = 'rgb(254, 254, 254)'
    const first = getDotSpriteAtlas(uniqueFill)
    const second = getDotSpriteAtlas(uniqueFill)
    expect(first).not.toBeNull()
    expect(second).toBe(first)

    const ctx = contextsByCanvas.get(first!.canvas)
    expect(ctx).toBeDefined()
    expect(ctx!.arc).toHaveBeenCalledTimes(DOT_ALPHA_LEVELS + BLOOM_ALPHA_LEVELS)
    expect(ctx!.fill).toHaveBeenCalledTimes(DOT_ALPHA_LEVELS + BLOOM_ALPHA_LEVELS)
  })

  it('animates orb and halo on compositor-only WAAPI properties and renders wave frames via drawImage without per-dot arc() calls', () => {
    const rafQueue: Array<(now: number) => void> = []
    let nextRafId = 1
    vi.stubGlobal('requestAnimationFrame', (cb: (now: number) => void) => {
      rafQueue.push(cb)
      return nextRafId++
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())

    const animateCalls: Array<{ el: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions }> = []
    const fakeAnimations: Array<{ currentTime: number | null; cancel: ReturnType<typeof vi.fn> }> = []

    const originalAnimate = HTMLElement.prototype.animate
    HTMLElement.prototype.animate = vi.fn(function (
      this: HTMLElement,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions
    ) {
      const anim = { currentTime: 0 as number | null, cancel: vi.fn() }
      animateCalls.push({
        el: this,
        keyframes: Array.isArray(keyframes) ? keyframes : [],
        options: typeof options === 'object' && options !== null ? options : {}
      })
      fakeAnimations.push(anim)
      return anim as unknown as Animation
    }) as typeof HTMLElement.prototype.animate

    try {
      const onWaveComplete = vi.fn()
      warmVoiceTransition(380, 640)

      act(() => {
        root.render(
          <VoiceTransitionOverlay
            active={true}
            originRect={{ left: 330, top: 590, width: 30, height: 30, paneWidth: 380, paneHeight: 640 }}
            onWaveComplete={onWaveComplete}
          />
        )
      })

      const canvas = container.querySelector('canvas.voice-transition-canvas') as HTMLCanvasElement
      const orb = container.querySelector('.voice-transition-orb') as HTMLDivElement
      const halo = container.querySelector('.voice-transition-orb-halo') as HTMLDivElement
      expect(canvas).not.toBeNull()
      expect(orb).not.toBeNull()
      expect(halo).not.toBeNull()

      const canvasCtx = contextsByCanvas.get(canvas)!
      expect(canvasCtx).toBeDefined()

      // Frame 1 at t = 5000ms (simulates any mount delay before first paint): anchored cleanly to 0ms.
      expect(rafQueue).toHaveLength(1)
      act(() => {
        rafQueue.shift()!(5000)
      })

      // Both orb and halo started compositor-only WAAPI animations (transform + opacity only).
      expect(animateCalls).toHaveLength(2)
      for (const call of animateCalls) {
        expect(call.options.duration).toBe(1320)
        for (const frame of call.keyframes) {
          expect(Object.keys(frame).every((k) => k === 'offset' || k === 'transform' || k === 'opacity')).toBe(
            true
          )
        }
      }
      // Never mutates box-shadow during animation.
      expect(orb.style.boxShadow).toBe('')
      // During orb float (0..340ms), canvas is not needlessly cleared or drawn.
      expect(canvasCtx.clearRect).not.toHaveBeenCalled()
      expect(canvasCtx.drawImage).not.toHaveBeenCalled()

      // Frame during orb float (t = 180ms): still zero canvas draws.
      fakeAnimations[0]!.currentTime = 180
      act(() => {
        rafQueue.shift()!(5180)
      })
      expect(canvasCtx.clearRect).not.toHaveBeenCalled()
      expect(canvasCtx.drawImage).not.toHaveBeenCalled()

      // Frame during wave expansion (t = 580ms): renders dots via batched atlas drawImage, zero arc/fill on main canvas.
      fakeAnimations[0]!.currentTime = 580
      act(() => {
        rafQueue.shift()!(5580)
      })
      expect(canvasCtx.clearRect).toHaveBeenCalledTimes(1)
      expect(canvasCtx.drawImage).toHaveBeenCalled()
      expect(canvasCtx.arc).not.toHaveBeenCalled()
      expect(canvasCtx.fill).not.toHaveBeenCalled()
      expect(canvasCtx.globalAlpha).toBe(1)
      expect(orb.style.boxShadow).toBe('')

      // Frame after wave ends (t = 1200ms): clears canvas once, does not draw more dots.
      const drawCountAfterWave = canvasCtx.drawImage.mock.calls.length
      fakeAnimations[0]!.currentTime = 1200
      act(() => {
        rafQueue.shift()!(6200)
      })
      expect(canvasCtx.clearRect).toHaveBeenCalledTimes(2)
      expect(canvasCtx.drawImage.mock.calls.length).toBe(drawCountAfterWave)

      // Next post-wave frame (t = 1260ms): skips redundant clearRect.
      fakeAnimations[0]!.currentTime = 1260
      act(() => {
        rafQueue.shift()!(6260)
      })
      expect(canvasCtx.clearRect).toHaveBeenCalledTimes(2)
      expect(onWaveComplete).not.toHaveBeenCalled()

      // Final frame (t = 1320ms): completes transition exactly once.
      fakeAnimations[0]!.currentTime = 1320
      act(() => {
        rafQueue.shift()!(6320)
      })
      expect(onWaveComplete).toHaveBeenCalledTimes(1)
    } finally {
      HTMLElement.prototype.animate = originalAnimate
    }
  })

  it('completes promptly under prefers-reduced-motion without mounting canvas or orb', () => {
    vi.useFakeTimers()
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }))

    const onWaveComplete = vi.fn()
    act(() => {
      root.render(
        <VoiceTransitionOverlay active={true} originRect={null} onWaveComplete={onWaveComplete} />
      )
    })

    expect(container.querySelector('canvas')).toBeNull()
    expect(container.querySelector('.voice-transition-orb')).toBeNull()

    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(onWaveComplete).toHaveBeenCalledTimes(1)
  })

  it('renders VoiceBottomBar waveform via sprite atlas drawImage without per-dot arc() calls', () => {
    const rafQueue: Array<(now: number) => void> = []
    vi.stubGlobal('requestAnimationFrame', (cb: (now: number) => void) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      }
    )

    act(() => {
      root.render(
        <VoiceBottomBar
          visualState="speaking"
          muted={false}
          getLevels={() => ({ input: 0, output: 0.7 })}
          onToggleMute={() => undefined}
          onHangUp={() => undefined}
        />
      )
    })

    const canvas = container.querySelector('canvas.voice-wave-canvas') as HTMLCanvasElement
    expect(canvas).not.toBeNull()
    const ctx = contextsByCanvas.get(canvas)!

    expect(rafQueue).toHaveLength(1)
    act(() => {
      rafQueue.shift()!(performance.now() + 16)
    })

    expect(ctx.drawImage).toHaveBeenCalled()
    expect(ctx.arc).not.toHaveBeenCalled()
    expect(ctx.fill).not.toHaveBeenCalled()
  })

  it('portals the wave canvas onto .app.writing-window behind opaque workspaces and skips occluded interior dots', () => {
    const rafQueue: Array<(now: number) => void> = []
    vi.stubGlobal('requestAnimationFrame', (cb: (now: number) => void) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal('devicePixelRatio', 1)

    const onWaveComplete = vi.fn()
    const renderTree = (active: boolean) => (
      <div className="app writing-window">
        <div className="titlebar" />
        <div className="body">
          <div className="piframe-center-column">
            <div className="piframe-space-host" data-active="true">
              <main className="workspace-pane workspace-extension-pane">
                <div className="extension-mount-canvas">
                  <div className="pf-pane" style={{ backgroundColor: 'rgb(17, 17, 16)' }} />
                </div>
              </main>
            </div>
          </div>
          <div className="sidechat">
            <VoiceTransitionOverlay
              active={active}
              originRect={
                active
                  ? {
                      left: 330,
                      top: 590,
                      width: 30,
                      height: 30,
                      paneWidth: 380,
                      paneHeight: 640,
                      paneLeft: 1020,
                      paneTop: 38
                    }
                  : null
              }
              onWaveComplete={onWaveComplete}
            />
          </div>
        </div>
      </div>
    )

    // Mount the app shell first (as in the real app), then enter voice mode.
    act(() => {
      root.render(renderTree(false))
    })

    const shell = container.querySelector('.app.writing-window') as HTMLElement
    const center = container.querySelector('.piframe-center-column') as HTMLElement
    shell.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 1400, bottom: 678, width: 1400, height: 678 } as DOMRect)
    center.getBoundingClientRect = () =>
      ({ left: 260, top: 38, right: 1020, bottom: 668, width: 760, height: 630 } as DOMRect)

    act(() => {
      root.render(renderTree(true))
    })

    const overlay = container.querySelector('.voice-transition-overlay') as HTMLElement
    const shellLayer = shell.querySelector(':scope > .voice-transition-shell-layer') as HTMLElement
    expect(shellLayer).not.toBeNull()
    expect(overlay.querySelector('canvas')).toBeNull()

    const canvas = shellLayer.querySelector('canvas.voice-transition-canvas') as HTMLCanvasElement
    expect(canvas).not.toBeNull()
    expect(canvas.width).toBe(1400)
    expect(canvas.height).toBe(678)

    const ctx = contextsByCanvas.get(canvas)!
    // Frame 1 anchors t=0, Frame 2 renders wave peak sweeping across the shell.
    act(() => {
      rafQueue.shift()!(1000)
    })
    act(() => {
      rafQueue.shift()!(1000 + 620)
    })

    expect(ctx.drawImage).toHaveBeenCalled()
    // Verify no dot centers are stamped strictly inside the occluded center workspace card interior.
    for (const call of ctx.drawImage.mock.calls) {
      const dx = call[5] as number
      const dy = call[6] as number
      const dw = call[7] as number
      const dh = call[8] as number
      const dotX = dx + dw * 0.5
      const dotY = dy + dh * 0.5
      const insideOccludedInterior = dotX > 274 && dotX < 1006 && dotY > 52 && dotY < 654
      expect(insideOccludedInterior).toBe(false)
    }
  })

  it('propagates wave dots across .piframe-center-column when the active extension has no background', () => {
    const rafQueue: Array<(now: number) => void> = []
    vi.stubGlobal('requestAnimationFrame', (cb: (now: number) => void) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal('devicePixelRatio', 1)

    const onWaveComplete = vi.fn()
    const renderTree = (active: boolean) => (
      <div className="app writing-window">
        <div className="titlebar" />
        <div className="body">
          <div className="piframe-center-column">
            <div className="piframe-space-host" data-active="false">
              <main className="workspace-pane workspace-extension-pane">
                <div className="extension-mount-canvas">
                  <div className="pf-pane" style={{ backgroundColor: 'rgb(17, 17, 16)' }} />
                </div>
              </main>
            </div>
            <div className="piframe-space-host" data-active="true">
              <main className="workspace-pane workspace-extension-pane">
                <div className="extension-mount-canvas">
                  <div className="org-root" style={{ backgroundColor: 'transparent' }} />
                </div>
              </main>
            </div>
          </div>
          <div className="sidechat">
            <VoiceTransitionOverlay
              active={active}
              originRect={
                active
                  ? {
                      left: 330,
                      top: 590,
                      width: 30,
                      height: 30,
                      paneWidth: 380,
                      paneHeight: 640,
                      paneLeft: 1020,
                      paneTop: 38
                    }
                  : null
              }
              onWaveComplete={onWaveComplete}
            />
          </div>
        </div>
      </div>
    )

    act(() => {
      root.render(renderTree(false))
    })

    const shell = container.querySelector('.app.writing-window') as HTMLElement
    const center = container.querySelector('.piframe-center-column') as HTMLElement
    shell.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 1400, bottom: 678, width: 1400, height: 678 } as DOMRect)
    center.getBoundingClientRect = () =>
      ({ left: 260, top: 38, right: 1020, bottom: 668, width: 760, height: 630 } as DOMRect)

    act(() => {
      root.render(renderTree(true))
    })

    const shellLayer = shell.querySelector(':scope > .voice-transition-shell-layer') as HTMLElement
    const canvas = shellLayer.querySelector('canvas.voice-transition-canvas') as HTMLCanvasElement
    const ctx = contextsByCanvas.get(canvas)!

    act(() => {
      rafQueue.shift()!(1000)
    })
    act(() => {
      rafQueue.shift()!(1000 + 620)
    })

    expect(ctx.drawImage).toHaveBeenCalled()
    const interiorDots = ctx.drawImage.mock.calls.filter((call) => {
      const dx = call[5] as number
      const dy = call[6] as number
      const dw = call[7] as number
      const dh = call[8] as number
      const dotX = dx + dw * 0.5
      const dotY = dy + dh * 0.5
      return dotX > 274 && dotX < 1006 && dotY > 52 && dotY < 654
    })
    expect(interiorDots.length).toBeGreaterThan(20)
  })

  it('renders a radially symmetric circular wave without angular lobe modulation', () => {
    const rafQueue: Array<(now: number) => void> = []
    vi.stubGlobal('requestAnimationFrame', (cb: (now: number) => void) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal('devicePixelRatio', 1)

    const onWaveComplete = vi.fn()
    act(() => {
      root.render(
        <VoiceTransitionOverlay
          active={true}
          originRect={{ left: 175, top: 175, width: 30, height: 30, paneWidth: 380, paneHeight: 380 }}
          onWaveComplete={onWaveComplete}
        />
      )
    })

    const canvas = container.querySelector('canvas.voice-transition-canvas') as HTMLCanvasElement
    const ctx = contextsByCanvas.get(canvas)!

    // Frame 1 anchors t=0, Frame 2 renders mid-wave expansion (t = 580ms).
    act(() => {
      rafQueue.shift()!(1000)
    })
    act(() => {
      rafQueue.shift()!(1580)
    })

    const cx = 190
    const cy = 190
    // Collect main dot stamps (atlas row 0: sy === 0) keyed by quantized radial distance from epicenter.
    const byRadius = new Map<string, Array<{ level: number; size: number }>>()
    for (const call of ctx.drawImage.mock.calls) {
      const sx = call[1] as number
      const sy = call[2] as number
      if (sy !== 0) continue
      const dx = call[5] as number
      const dy = call[6] as number
      const dw = call[7] as number
      const dh = call[8] as number
      const dotX = dx + dw * 0.5
      const dotY = dy + dh * 0.5
      const dist = Math.hypot(dotX - cx, dotY - cy)
      if (dist < 20) continue
      const bucket = dist.toFixed(2)
      const list = byRadius.get(bucket) ?? []
      list.push({ level: sx, size: Number(dw.toFixed(4)) })
      byRadius.set(bucket, list)
    }

    // Verify we inspected many multi-angle rings and every equidistant dot matches identically.
    const multiPointRings = [...byRadius.values()].filter((points) => points.length >= 4)
    expect(multiPointRings.length).toBeGreaterThan(20)
    for (const points of multiPointRings) {
      const first = points[0]!
      for (const point of points) {
        expect(point.level).toBe(first.level)
        expect(point.size).toBe(first.size)
      }
    }
  })
})
