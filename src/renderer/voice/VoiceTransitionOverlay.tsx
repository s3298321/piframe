import { memo, useEffect, useRef } from 'react'
import type { JSX } from 'react'
import { onThemeApplied } from '../../core'
import {
  alphaToAtlasLevel,
  BLOOM_ALPHA_LEVELS,
  DOT_ALPHA_LEVELS,
  getDotSpriteAtlas,
  resolveDotPalette,
  stampAtlasBloom,
  stampAtlasDot,
  warmDotAtlas
} from './dotAtlas'
import { VoiceModeIcon } from './VoiceIcons'

export interface VoiceOriginRect {
  left: number
  top: number
  width: number
  height: number
  paneWidth?: number
  paneHeight?: number
}

export interface VoiceTransitionOverlayProps {
  active: boolean
  originRect: VoiceOriginRect | null
  onWaveComplete: () => void
}

const FLOAT_DURATION_MS = 340
const PULSE_DURATION_MS = 280
const WAVE_DURATION_MS = 820
const ORB_FADE_START_MS = FLOAT_DURATION_MS + WAVE_DURATION_MS - 60
const ORB_FADE_DURATION_MS = 220
const TOTAL_DURATION_MS = ORB_FADE_START_MS + ORB_FADE_DURATION_MS
const REDUCED_MOTION_MS = 120

const ORB_TARGET_SIZE = 40
const HALO_BASE_SIZE = 120
const DOT_PITCH = 6.5
const TAU = Math.PI * 2
const CENTER_GLOW_RADIUS = 120
const INV_TWO_CENTER_SIGMA_SQ = 1 / (2 * 52 * 52)

const LUT_SIZE = 256
const RADIUS_LUT = new Float32Array(LUT_SIZE)
const ALPHA_LUT = new Float32Array(LUT_SIZE)
const DOT_LEVEL_LUT = new Int8Array(LUT_SIZE)
const BLOOM_DARK_LEVEL_LUT = new Int8Array(LUT_SIZE)
const BLOOM_LIGHT_LEVEL_LUT = new Int8Array(LUT_SIZE)

for (let i = 0; i < LUT_SIZE; i += 1) {
  const intensity = i / (LUT_SIZE - 1)
  RADIUS_LUT[i] = 0.6 + Math.pow(intensity, 0.85) * 1.7
  const alpha = Math.min(0.98, Math.pow(intensity, 0.88) * 0.98)
  ALPHA_LUT[i] = alpha
  DOT_LEVEL_LUT[i] = alphaToAtlasLevel(alpha, DOT_ALPHA_LEVELS)
  if (intensity > 0.56) {
    const excess = intensity - 0.56
    BLOOM_DARK_LEVEL_LUT[i] = alphaToAtlasLevel(excess * 0.22, BLOOM_ALPHA_LEVELS)
    BLOOM_LIGHT_LEVEL_LUT[i] = alphaToAtlasLevel(excess * 0.14, BLOOM_ALPHA_LEVELS)
  } else {
    BLOOM_DARK_LEVEL_LUT[i] = -1
    BLOOM_LIGHT_LEVEL_LUT[i] = -1
  }
}

interface TransitionDotGrid {
  readonly count: number
  readonly maxDist: number
  readonly x: Float32Array
  readonly y: Float32Array
  readonly dist: Float32Array
  readonly radialDecay: Float32Array
  readonly centerExp: Float32Array
  readonly sinA: Float32Array
  readonly cosA: Float32Array
  readonly sinB: Float32Array
  readonly cosB: Float32Array
  readonly sinC: Float32Array
  readonly cosC: Float32Array
}

let cachedGrid: { keyW: number; keyH: number; grid: TransitionDotGrid } | null = null

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

function easeOutQuart(t: number): number {
  const inv = 1 - clamp(t, 0, 1)
  return 1 - inv * inv * inv * inv
}

function easeOutCubic(t: number): number {
  const inv = 1 - clamp(t, 0, 1)
  return 1 - inv * inv * inv
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Precomputes the static dot-matrix grid sorted by radial distance from pane center,
 * with static trigonometric factors pre-split for angle-addition evaluation per frame.
 */
function getTransitionDotGrid(width: number, height: number): TransitionDotGrid {
  const keyW = Math.max(1, Math.round(width))
  const keyH = Math.max(1, Math.round(height))
  if (cachedGrid && cachedGrid.keyW === keyW && cachedGrid.keyH === keyH) {
    return cachedGrid.grid
  }

  const cx = width * 0.5
  const cy = height * 0.5
  const maxDist = Math.hypot(cx, cy) + 84
  const startCol = cx - Math.ceil(cx / DOT_PITCH) * DOT_PITCH
  const startRow = cy - Math.ceil(cy / DOT_PITCH) * DOT_PITCH

  const rawX: number[] = []
  const rawY: number[] = []
  const rawDist: number[] = []

  for (let y = startRow; y <= height + DOT_PITCH; y += DOT_PITCH) {
    const dy = y - cy
    const dySq = dy * dy
    for (let x = startCol; x <= width + DOT_PITCH; x += DOT_PITCH) {
      const dx = x - cx
      rawX.push(x)
      rawY.push(y)
      rawDist.push(Math.sqrt(dx * dx + dySq))
    }
  }

  const count = rawX.length
  const order = new Uint32Array(count)
  for (let i = 0; i < count; i += 1) order[i] = i
  order.sort((a, b) => rawDist[a]! - rawDist[b]!)

  const xArr = new Float32Array(count)
  const yArr = new Float32Array(count)
  const distArr = new Float32Array(count)
  const radialDecayArr = new Float32Array(count)
  const centerExpArr = new Float32Array(count)
  const sinAArr = new Float32Array(count)
  const cosAArr = new Float32Array(count)
  const sinBArr = new Float32Array(count)
  const cosBArr = new Float32Array(count)
  const sinCArr = new Float32Array(count)
  const cosCArr = new Float32Array(count)

  for (let i = 0; i < count; i += 1) {
    const src = order[i]!
    const px = rawX[src]!
    const py = rawY[src]!
    const dist = rawDist[src]!
    const dx = px - cx
    const dy = py - cy
    const theta = Math.atan2(dy, dx)

    xArr[i] = px
    yArr[i] = py
    distArr[i] = dist
    radialDecayArr[i] = 1 - 0.22 * clamp(dist / maxDist, 0, 1)
    centerExpArr[i] = Math.exp(-(dist * dist) * INV_TWO_CENTER_SIGMA_SQ)

    const a0 = 3 * theta + dist * 0.022
    const b0 = 2 * theta
    const c0 = 5 * theta - dist * 0.015
    sinAArr[i] = Math.sin(a0)
    cosAArr[i] = Math.cos(a0)
    sinBArr[i] = Math.sin(b0)
    cosBArr[i] = Math.cos(b0)
    sinCArr[i] = Math.sin(c0)
    cosCArr[i] = Math.cos(c0)
  }

  const grid: TransitionDotGrid = {
    count,
    maxDist,
    x: xArr,
    y: yArr,
    dist: distArr,
    radialDecay: radialDecayArr,
    centerExp: centerExpArr,
    sinA: sinAArr,
    cosA: cosAArr,
    sinB: sinBArr,
    cosB: cosBArr,
    sinC: sinCArr,
    cosC: cosCArr
  }
  cachedGrid = { keyW, keyH, grid }
  return grid
}

function lowerBound(arr: Float32Array, value: number): number {
  let lo = 0
  let hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (arr[mid]! < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

function upperBound(arr: Float32Array, value: number): number {
  let lo = 0
  let hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (arr[mid]! <= value) lo = mid + 1
    else hi = mid
  }
  return lo
}

function formatOrbTransform(x: number, y: number, scale: number): string {
  const halfOrb = ORB_TARGET_SIZE * 0.5
  return `translate3d(${(x - halfOrb).toFixed(2)}px, ${(y - halfOrb).toFixed(2)}px, 0) scale(${scale.toFixed(4)})`
}

function formatHaloTransform(cx: number, cy: number, scale: number): string {
  const halfHalo = HALO_BASE_SIZE * 0.5
  return `translate3d(${(cx - halfHalo).toFixed(2)}px, ${(cy - halfHalo).toFixed(2)}px, 0) scale(${scale.toFixed(4)})`
}

function buildOrbKeyframes(
  startX: number,
  startY: number,
  startScale: number,
  cx: number,
  cy: number
): Keyframe[] {
  const frames: Keyframe[] = []

  // Phase 1: Float & expand from origin button to pane center (0..FLOAT_DURATION_MS).
  const floatSteps = 16
  for (let i = 0; i <= floatSteps; i += 1) {
    const t = i / floatSteps
    const travelT = easeOutQuart(t)
    const x = startX + (cx - startX) * travelT
    const y = startY + (cy - startY) * travelT
    const scale = startScale + (1 - startScale) * travelT
    frames.push({
      offset: (t * FLOAT_DURATION_MS) / TOTAL_DURATION_MS,
      transform: formatOrbTransform(x, y, scale),
      opacity: 1
    })
  }

  // Phase 2: Pulse once at pane center (FLOAT_DURATION_MS..FLOAT_DURATION_MS + PULSE_DURATION_MS).
  const pulseSteps = 14
  for (let i = 1; i <= pulseSteps; i += 1) {
    const t = i / pulseSteps
    const scale = 1 + 0.22 * Math.sin(t * Math.PI)
    frames.push({
      offset: (FLOAT_DURATION_MS + t * PULSE_DURATION_MS) / TOTAL_DURATION_MS,
      transform: formatOrbTransform(cx, cy, scale),
      opacity: 1
    })
  }

  // Hold stationary at pane center until fade-out begins.
  frames.push({
    offset: ORB_FADE_START_MS / TOTAL_DURATION_MS,
    transform: formatOrbTransform(cx, cy, 1),
    opacity: 1
  })

  // Phase 3: Smooth fade-out and slight scale-down (ORB_FADE_START_MS..TOTAL_DURATION_MS).
  const fadeSteps = 10
  for (let i = 1; i <= fadeSteps; i += 1) {
    const t = i / fadeSteps
    const easedFade = easeOutCubic(t)
    const opacity = 1 - easedFade
    const scale = 1 - 0.14 * easedFade
    frames.push({
      offset: i === fadeSteps ? 1 : (ORB_FADE_START_MS + t * ORB_FADE_DURATION_MS) / TOTAL_DURATION_MS,
      transform: formatOrbTransform(cx, cy, scale),
      opacity
    })
  }

  return frames
}

function buildHaloKeyframes(cx: number, cy: number): Keyframe[] {
  const restTransform = formatHaloTransform(cx, cy, 0.72)
  const frames: Keyframe[] = [
    { offset: 0, transform: restTransform, opacity: 0 },
    { offset: FLOAT_DURATION_MS / TOTAL_DURATION_MS, transform: restTransform, opacity: 0 }
  ]

  const pulseSteps = 14
  for (let i = 1; i <= pulseSteps; i += 1) {
    const t = i / pulseSteps
    const wave = Math.sin(t * Math.PI)
    frames.push({
      offset: (FLOAT_DURATION_MS + t * PULSE_DURATION_MS) / TOTAL_DURATION_MS,
      transform: formatHaloTransform(cx, cy, 0.72 + 0.36 * wave),
      opacity: wave
    })
  }

  frames.push({ offset: 1, transform: restTransform, opacity: 0 })
  return frames
}

/**
 * Warms the dot-matrix sprite atlas, GPU Canvas2D pipeline, and pane dot grid during idle
 * time so the very first click into voice mode starts with zero cold-start jank.
 */
export function warmVoiceTransition(width?: number, height?: number): void {
  warmDotAtlas()
  if (width && width > 0 && height && height > 0) {
    getTransitionDotGrid(width, height)
  }
}

/**
 * Full-pane entry transition overlay for voice mode:
 * 1. Floats & expands the circular voice button from originRect to pane center (40px).
 * 2. Pulses the orb once while emitting a propagating monochrome dot-matrix wave.
 * 3. Smoothly fades out the orb and signals onWaveComplete so the bottom bar fades in.
 */
export const VoiceTransitionOverlay = memo(function VoiceTransitionOverlay({
  active,
  originRect,
  onWaveComplete
}: VoiceTransitionOverlayProps): JSX.Element | null {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const orbRef = useRef<HTMLDivElement | null>(null)
  const haloRef = useRef<HTMLDivElement | null>(null)

  const onWaveCompleteRef = useRef(onWaveComplete)
  onWaveCompleteRef.current = onWaveComplete

  const originRectRef = useRef(originRect)
  originRectRef.current = originRect

  useEffect(() => {
    if (!active) return

    let cancelled = false
    let completed = false
    let rafId: number | null = null
    let timerId: number | null = null
    let orbAnim: Animation | null = null
    let haloAnim: Animation | null = null

    const finish = (): void => {
      if (cancelled || completed) return
      completed = true
      onWaveCompleteRef.current()
    }

    if (prefersReducedMotion()) {
      timerId = window.setTimeout(finish, REDUCED_MOTION_MS)
      return () => {
        cancelled = true
        if (timerId !== null) window.clearTimeout(timerId)
      }
    }

    const host = hostRef.current
    const canvas = canvasRef.current
    const orb = orbRef.current
    const halo = haloRef.current
    if (!host || !canvas || !orb || !halo) {
      timerId = window.setTimeout(finish, REDUCED_MOTION_MS)
      return () => {
        cancelled = true
        if (timerId !== null) window.clearTimeout(timerId)
      }
    }

    let palette = resolveDotPalette()
    let atlas = getDotSpriteAtlas(palette.fill)
    const unsubscribeTheme = onThemeApplied(() => {
      palette = resolveDotPalette()
      atlas = getDotSpriteAtlas(palette.fill)
    })

    const startRect = originRectRef.current
    let width = startRect?.paneWidth ?? 0
    let height = startRect?.paneHeight ?? 0
    if (width <= 0 || height <= 0) {
      const rect = host.getBoundingClientRect()
      width = Math.max(1, rect.width || host.clientWidth || 360)
      height = Math.max(1, rect.height || host.clientHeight || 640)
    }

    const cx = width * 0.5
    const cy = height * 0.5
    const grid = getTransitionDotGrid(width, height)
    const maxDist = grid.maxDist

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const targetCanvasW = Math.max(1, Math.round(width * dpr))
    const targetCanvasH = Math.max(1, Math.round(height * dpr))
    if (canvas.width !== targetCanvasW) canvas.width = targetCanvasW
    if (canvas.height !== targetCanvasH) canvas.height = targetCanvasH
    const ctx = canvas.getContext('2d')

    const startX = startRect ? startRect.left + startRect.width * 0.5 : width - 32
    const startY = startRect ? startRect.top + startRect.height * 0.5 : height - 34
    const startSize = startRect ? Math.max(24, Math.min(40, startRect.width || 30)) : 30
    const startScale = startSize / ORB_TARGET_SIZE

    // Place orb and halo immediately to prevent any first-frame flash at (0, 0).
    orb.style.transform = formatOrbTransform(startX, startY, startScale)
    orb.style.opacity = '1'
    halo.style.transform = formatHaloTransform(cx, cy, 0.72)
    halo.style.opacity = '0'

    const supportsWaapi = typeof orb.animate === 'function' && typeof halo.animate === 'function'
    const orbKeyframes = supportsWaapi
      ? buildOrbKeyframes(startX, startY, startScale, cx, cy)
      : null
    const haloKeyframes = supportsWaapi ? buildHaloKeyframes(cx, cy) : null

    const {
      x: xArr,
      y: yArr,
      dist: distArr,
      radialDecay: radialDecayArr,
      centerExp: centerExpArr,
      sinA: sinAArr,
      cosA: cosAArr,
      sinB: sinBArr,
      cosB: cosBArr,
      sinC: sinCArr,
      cosC: cosCArr
    } = grid

    let startTime: number | null = null
    let canvasDirty = false

    const drawFrame = (now: number): void => {
      if (cancelled) return

      // Anchor timeline to the first painted rAF frame so mount/layout latency never skips frames.
      if (startTime === null) {
        startTime = now
        if (supportsWaapi && orbKeyframes && haloKeyframes) {
          orbAnim = orb.animate(orbKeyframes, { duration: TOTAL_DURATION_MS, fill: 'forwards' })
          haloAnim = halo.animate(haloKeyframes, { duration: TOTAL_DURATION_MS, fill: 'forwards' })
        }
      }

      const animTime = orbAnim?.currentTime
      const wallElapsed = Math.max(0, now - startTime)
      const elapsed =
        typeof animTime === 'number' && Number.isFinite(animTime)
          ? Math.max(0, animTime)
          : wallElapsed

      // Fallback path for environments without Web Animations API (e.g. jsdom).
      if (!supportsWaapi) {
        let orbX = cx
        let orbY = cy
        let orbScale = 1
        let orbOpacity = 1
        let haloStrength = 0

        if (elapsed < FLOAT_DURATION_MS) {
          const travelT = easeOutQuart(elapsed / FLOAT_DURATION_MS)
          orbX = startX + (cx - startX) * travelT
          orbY = startY + (cy - startY) * travelT
          orbScale = startScale + (1 - startScale) * travelT
        } else {
          const pulseElapsed = elapsed - FLOAT_DURATION_MS
          if (pulseElapsed < PULSE_DURATION_MS) {
            const pulseWave = Math.sin((pulseElapsed / PULSE_DURATION_MS) * Math.PI)
            orbScale = 1 + 0.22 * pulseWave
            haloStrength = pulseWave
          }
          if (elapsed >= ORB_FADE_START_MS) {
            const fadeT = clamp((elapsed - ORB_FADE_START_MS) / ORB_FADE_DURATION_MS, 0, 1)
            const easedFade = easeOutCubic(fadeT)
            orbOpacity = 1 - easedFade
            orbScale *= 1 - 0.14 * easedFade
          }
        }

        orb.style.transform = formatOrbTransform(orbX, orbY, orbScale)
        orb.style.opacity = orbOpacity.toFixed(3)
        halo.style.transform = formatHaloTransform(cx, cy, 0.72 + 0.36 * haloStrength)
        halo.style.opacity = haloStrength.toFixed(3)
      }

      // 2. Monochrome dual-channel halftone wave propagation on canvas.
      if (ctx) {
        if (elapsed >= FLOAT_DURATION_MS && elapsed <= FLOAT_DURATION_MS + WAVE_DURATION_MS) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          ctx.clearRect(0, 0, width, height)
          canvasDirty = true

          const waveT = clamp((elapsed - FLOAT_DURATION_MS) / WAVE_DURATION_MS, 0, 1)
          const fadeIn = smoothstep(0, 0.08, waveT)
          const fadeOut = 1 - smoothstep(0.68, 1, waveT)
          const globalEnv = fadeIn * fadeOut

          if (globalEnv > 0.005) {
            const r1 = (1 - Math.pow(1 - waveT, 2.35)) * maxDist * 1.12
            const sigma1 = 56 + waveT * 28

            const t2 = clamp((waveT - 0.14) / 0.86, 0, 1)
            const r2 = (1 - Math.pow(1 - t2, 2.05)) * maxDist * 0.9
            const sigma2 = 44 + t2 * 22

            const centerEnv = waveT < 0.34 ? Math.sin((waveT / 0.34) * Math.PI) : 0
            const outerCull = r1 + sigma1 * 3.1
            const innerCull = t2 > 0 && centerEnv < 0.01 ? Math.max(0, r2 - sigma2 * 3.1) : 0
            const invTwoSigma1Sq = 1 / (2 * sigma1 * sigma1)
            const invTwoSigma2Sq = 1 / (2 * sigma2 * sigma2)

            const w1 = waveT * 5.2
            const s1 = Math.sin(w1)
            const c1 = Math.cos(w1)
            const w2 = waveT * 3.6
            const s2 = Math.sin(w2)
            const c2 = Math.cos(w2)
            const w3 = waveT * 3.8
            const s3 = Math.sin(w3)
            const c3 = Math.cos(w3)

            const startIdx = innerCull > 0 ? lowerBound(distArr, innerCull) : 0
            const endIdx = upperBound(distArr, outerCull > CENTER_GLOW_RADIUS ? outerCull : CENTER_GLOW_RADIUS)

            if (atlas) {
              const bloomLut = palette.isLight ? BLOOM_LIGHT_LEVEL_LUT : BLOOM_DARK_LEVEL_LUT
              ctx.globalAlpha = 1

              for (let i = startIdx; i < endIdx; i += 1) {
                const dist = distArr[i]!
                const diff1 = dist - r1
                let rawRing = Math.exp(-(diff1 * diff1) * invTwoSigma1Sq)

                if (t2 > 0) {
                  const diff2 = dist - r2
                  const ring2 = 0.48 * Math.exp(-(diff2 * diff2) * invTwoSigma2Sq)
                  if (ring2 > rawRing) rawRing = ring2
                }
                if (centerEnv > 0) {
                  const centerGlow = 0.65 * centerEnv * centerExpArr[i]!
                  if (centerGlow > rawRing) rawRing = centerGlow
                }
                if (rawRing < 0.016) continue

                const sinAW1 = sinAArr[i]! * c1 - cosAArr[i]! * s1
                const cosBW2 = cosBArr[i]! * c2 + sinBArr[i]! * s2
                const sinCW3 = sinCArr[i]! * c3 + cosCArr[i]! * s3
                const lobe = 0.72 + 0.28 * (0.65 * (sinAW1 * cosBW2) + 0.35 * sinCW3)

                let intensity = rawRing * lobe * radialDecayArr[i]! * globalEnv
                if (intensity < 0.02) continue
                if (intensity > 1) intensity = 1

                const lutIdx = (intensity * (LUT_SIZE - 1) + 0.5) | 0
                const radius = RADIUS_LUT[lutIdx]!
                const x = xArr[i]!
                const y = yArr[i]!

                const bloomLevel = bloomLut[lutIdx]!
                if (bloomLevel >= 0) {
                  stampAtlasBloom(ctx, atlas, bloomLevel, x, y, radius * 2.3)
                }

                const dotLevel = DOT_LEVEL_LUT[lutIdx]!
                if (dotLevel >= 0) {
                  stampAtlasDot(ctx, atlas, dotLevel, x, y, radius)
                }
              }
            } else {
              const bloomFactor = palette.isLight ? 0.14 : 0.22
              ctx.fillStyle = palette.fill
              for (let i = startIdx; i < endIdx; i += 1) {
                const dist = distArr[i]!
                const diff1 = dist - r1
                let rawRing = Math.exp(-(diff1 * diff1) * invTwoSigma1Sq)

                if (t2 > 0) {
                  const diff2 = dist - r2
                  const ring2 = 0.48 * Math.exp(-(diff2 * diff2) * invTwoSigma2Sq)
                  if (ring2 > rawRing) rawRing = ring2
                }
                if (centerEnv > 0) {
                  const centerGlow = 0.65 * centerEnv * centerExpArr[i]!
                  if (centerGlow > rawRing) rawRing = centerGlow
                }
                if (rawRing < 0.016) continue

                const sinAW1 = sinAArr[i]! * c1 - cosAArr[i]! * s1
                const cosBW2 = cosBArr[i]! * c2 + sinBArr[i]! * s2
                const sinCW3 = sinCArr[i]! * c3 + cosCArr[i]! * s3
                const lobe = 0.72 + 0.28 * (0.65 * (sinAW1 * cosBW2) + 0.35 * sinCW3)

                let intensity = rawRing * lobe * radialDecayArr[i]! * globalEnv
                if (intensity < 0.02) continue
                if (intensity > 1) intensity = 1

                const lutIdx = (intensity * (LUT_SIZE - 1) + 0.5) | 0
                const radius = RADIUS_LUT[lutIdx]!
                const x = xArr[i]!
                const y = yArr[i]!

                if (intensity > 0.56) {
                  ctx.globalAlpha = (intensity - 0.56) * bloomFactor
                  ctx.beginPath()
                  ctx.arc(x, y, radius * 2.3, 0, TAU)
                  ctx.fill()
                }
                ctx.globalAlpha = ALPHA_LUT[lutIdx]!
                ctx.beginPath()
                ctx.arc(x, y, radius, 0, TAU)
                ctx.fill()
              }
              ctx.globalAlpha = 1
            }
          }
        } else if (canvasDirty) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          ctx.clearRect(0, 0, width, height)
          canvasDirty = false
        }
      }

      if (elapsed >= TOTAL_DURATION_MS || wallElapsed >= TOTAL_DURATION_MS + 500) {
        finish()
        return
      }
      rafId = window.requestAnimationFrame(drawFrame)
    }

    rafId = window.requestAnimationFrame(drawFrame)

    return () => {
      cancelled = true
      orbAnim?.cancel()
      haloAnim?.cancel()
      unsubscribeTheme()
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      if (timerId !== null) window.clearTimeout(timerId)
    }
  }, [active])

  if (!active) return null

  const reduced = prefersReducedMotion()
  const initialOrbStyle = originRect
    ? {
        transform: formatOrbTransform(
          originRect.left + originRect.width * 0.5,
          originRect.top + originRect.height * 0.5,
          Math.max(24, Math.min(40, originRect.width || 30)) / ORB_TARGET_SIZE
        ),
        opacity: 1
      }
    : { opacity: 0 }

  return (
    <div className="voice-transition-overlay" ref={hostRef} aria-hidden="true">
      {!reduced && (
        <>
          <canvas className="voice-transition-canvas" ref={canvasRef} />
          <div className="voice-transition-orb-halo" ref={haloRef} />
          <div className="voice-transition-orb" ref={orbRef} style={initialOrbStyle}>
            <VoiceModeIcon size={20} />
          </div>
        </>
      )}
    </div>
  )
})
