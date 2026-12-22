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
  type DotPalette,
  type DotSpriteAtlas
} from './dotAtlas'
import { HangUpIcon, MicIcon, MicOffIcon } from './VoiceIcons'

export type VoiceVisualState = 'connecting' | 'listening' | 'speaking' | 'thinking' | 'error'

export interface VoiceBottomBarProps {
  visualState: VoiceVisualState
  muted: boolean
  getLevels: () => { input: number; output: number }
  statusText?: string | null
  errorText?: string | null
  onToggleMute: () => void
  onHangUp: () => void
}

const TAU = Math.PI * 2
const WAVE_HEIGHT = 44
const INV_TWO_S1_SQ = 1 / (2 * 0.145 * 0.145)
const INV_TWO_S2_SQ = 1 / (2 * 0.2 * 0.2)
const INV_TWO_S3_SQ = 1 / (2 * 0.24 * 0.24)
const INV_TWO_CENTER_SQ = 1 / (2 * 0.16 * 0.16)

const LUT_SIZE = 256
const WAVE_RADIUS_LUT = new Float32Array(LUT_SIZE)
for (let i = 0; i < LUT_SIZE; i += 1) {
  WAVE_RADIUS_LUT[i] = 0.72 + Math.pow(i / (LUT_SIZE - 1), 1.15) * 0.66
}

interface WaveformGridLayout {
  readonly width: number
  readonly height: number
  readonly cols: number
  readonly rows: number
  readonly colX: Float32Array
  readonly colU: Float32Array
  readonly colEdgeX: Float32Array
  readonly colEnv: Float32Array
  readonly rowY: Float32Array
  readonly rowV: Float32Array
  readonly rowEdgeY: Float32Array
  readonly rowYScale: Float32Array
  readonly rowGCenter: Float32Array
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function buildWaveformGridLayout(width: number, height: number): WaveformGridLayout {
  const rows = clamp(Math.round(height / 3.8), 9, 13)
  const cols = clamp(Math.floor(width / 4), 24, 68)
  const pitchX = width / cols
  const pitchY = height / rows
  const offsetX = pitchX * 0.5
  const offsetY = pitchY * 0.5

  const colX = new Float32Array(cols)
  const colU = new Float32Array(cols)
  const colEdgeX = new Float32Array(cols)
  const colEnv = new Float32Array(cols)
  for (let col = 0; col < cols; col += 1) {
    const u = cols > 1 ? col / (cols - 1) : 0.5
    const sinPiU = Math.sin(Math.PI * u)
    colX[col] = offsetX + col * pitchX
    colU[col] = u
    colEdgeX[col] = Math.pow(sinPiU, 1.35)
    colEnv[col] = Math.pow(sinPiU, 1.55)
  }

  const rowY = new Float32Array(rows)
  const rowV = new Float32Array(rows)
  const rowEdgeY = new Float32Array(rows)
  const rowYScale = new Float32Array(rows)
  const rowGCenter = new Float32Array(rows)
  for (let row = 0; row < rows; row += 1) {
    const v = rows > 1 ? (row / (rows - 1)) * 2 - 1 : 0
    const edgeY = Math.pow(Math.max(0, 1 - v * v), 1.1)
    rowY[row] = offsetY + row * pitchY
    rowV[row] = v
    rowEdgeY[row] = edgeY
    rowYScale[row] = 0.28 + 0.72 * edgeY
    rowGCenter[row] = 0.14 * Math.exp(-(v * v) * INV_TWO_CENTER_SQ)
  }

  return {
    width,
    height,
    cols,
    rows,
    colX,
    colU,
    colEdgeX,
    colEnv,
    rowY,
    rowV,
    rowEdgeY,
    rowYScale,
    rowGCenter
  }
}

interface WaveformRenderParams {
  ctx: CanvasRenderingContext2D
  layout: WaveformGridLayout
  dpr: number
  phase: number
  amplitude: number
  visualState: VoiceVisualState
  muted: boolean
  palette: DotPalette
  atlas: DotSpriteAtlas | null
}

function drawWaveformGrid({
  ctx,
  layout,
  dpr,
  phase,
  amplitude,
  visualState,
  muted,
  palette,
  atlas
}: WaveformRenderParams): void {
  const {
    width,
    height,
    cols,
    rows,
    colX,
    colU,
    colEdgeX,
    colEnv,
    rowY,
    rowV,
    rowEdgeY,
    rowYScale,
    rowGCenter
  } = layout

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)
  if (width < 12 || height < 12) return

  const maxAmp = amplitude * 0.78
  const baseGridPeak = palette.isLight ? 0.065 : 0.08
  const bloomFactor = palette.isLight ? 0.14 : 0.24

  let waveBoost = 0.36 + 0.64 * Math.min(1, amplitude * 1.35)
  if (visualState === 'error') {
    waveBoost = 0.24
  } else if (muted && visualState === 'listening') {
    waveBoost = 0.34
  }

  if (atlas) {
    ctx.globalAlpha = 1
  } else {
    ctx.fillStyle = palette.fill
  }

  for (let col = 0; col < cols; col += 1) {
    const edgeX = colEdgeX[col]!
    if (edgeX < 0.015) continue

    const u = colU[col]!
    const env = colEnv[col]!
    const x = colX[col]!
    const envAmp = env * maxAmp

    // Multi-harmonic continuous primary wave crest + two softer trailing ribbons.
    const y1 =
      envAmp *
      (0.62 * Math.sin(u * Math.PI * 2.6 - phase) +
        0.28 * Math.sin(u * Math.PI * 4.8 + phase * 1.35 + 0.8) +
        0.14 * Math.cos(u * Math.PI * 1.7 - phase * 0.65))

    const y2 =
      envAmp *
      0.62 *
      (0.65 * Math.sin(u * Math.PI * 3.1 - phase * 0.82 + 1.35) +
        0.35 * Math.cos(u * Math.PI * 5.2 + phase * 1.1))

    const y3 = envAmp * 0.38 * Math.sin(u * Math.PI * 2.1 + phase * 0.72 + 2.4)
    const boostX = waveBoost * edgeX

    for (let row = 0; row < rows; row += 1) {
      const edgeY = rowEdgeY[row]!
      const vignette = edgeX * edgeY
      if (vignette < 0.01) continue

      const y = rowY[row]!
      const v = rowV[row]!

      const d1 = v - y1
      let peak = Math.exp(-(d1 * d1) * INV_TWO_S1_SQ)

      const d2 = v - y2
      const g2 = 0.48 * Math.exp(-(d2 * d2) * INV_TWO_S2_SQ)
      if (g2 > peak) peak = g2

      const d3 = v - y3
      const g3 = 0.26 * Math.exp(-(d3 * d3) * INV_TWO_S3_SQ)
      if (g3 > peak) peak = g3

      const gCenter = rowGCenter[row]!
      if (gCenter > peak) peak = gCenter

      const crest = peak * boostX < 1 ? peak * boostX : 1
      const baseAlpha = baseGridPeak * vignette
      const rawAlpha = baseAlpha + crest * (0.96 - baseAlpha)
      const alpha = (rawAlpha > 0.98 ? 0.98 : rawAlpha) * rowYScale[row]!
      if (alpha < 0.012) continue

      const radius = WAVE_RADIUS_LUT[(crest * (LUT_SIZE - 1) + 0.5) | 0]!

      if (atlas) {
        if (crest > 0.62) {
          const bloomLevel = alphaToAtlasLevel((crest - 0.62) * bloomFactor * edgeY, BLOOM_ALPHA_LEVELS)
          if (bloomLevel >= 0) {
            stampAtlasBloom(ctx, atlas, bloomLevel, x, y, radius * 2.15)
          }
        }
        const dotLevel = alphaToAtlasLevel(alpha, DOT_ALPHA_LEVELS)
        if (dotLevel >= 0) {
          stampAtlasDot(ctx, atlas, dotLevel, x, y, radius)
        }
      } else {
        if (crest > 0.62) {
          ctx.globalAlpha = (crest - 0.62) * bloomFactor * edgeY
          ctx.beginPath()
          ctx.arc(x, y, radius * 2.15, 0, TAU)
          ctx.fill()
        }
        ctx.globalAlpha = alpha
        ctx.beginPath()
        ctx.arc(x, y, radius, 0, TAU)
        ctx.fill()
      }
    }
  }

  if (!atlas) {
    ctx.globalAlpha = 1
  }
}

/**
 * Bottom voice control bar with mute toggle, live monochrome dot-matrix waveform,
 * and crimson hang-up button.
 */
export const VoiceBottomBar = memo(function VoiceBottomBar({
  visualState,
  muted,
  getLevels,
  statusText,
  errorText,
  onToggleMute,
  onHangUp
}: VoiceBottomBarProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  const stateRef = useRef(visualState)
  stateRef.current = visualState

  const mutedRef = useRef(muted)
  mutedRef.current = muted

  const getLevelsRef = useRef(getLevels)
  getLevelsRef.current = getLevels

  const redrawStaticRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    redrawStaticRef.current?.()
  }, [visualState, muted])

  useEffect(() => {
    const host = hostRef.current
    const canvas = canvasRef.current
    if (!host || !canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let width = Math.max(1, host.clientWidth || 180)
    let height = WAVE_HEIGHT
    let dpr = Math.min(window.devicePixelRatio || 1, 2)
    let layout = buildWaveformGridLayout(width, height)
    let palette = resolveDotPalette()
    let atlas = getDotSpriteAtlas(palette.fill)

    const syncCanvasSize = (): void => {
      const rect = host.getBoundingClientRect()
      width = Math.max(1, rect.width || host.clientWidth || 180)
      height = Math.max(24, Math.round(rect.height || WAVE_HEIGHT))
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      const nextW = Math.max(1, Math.round(width * dpr))
      const nextH = Math.max(1, Math.round(height * dpr))
      if (canvas.width !== nextW) canvas.width = nextW
      if (canvas.height !== nextH) canvas.height = nextH
      layout = buildWaveformGridLayout(width, height)
    }

    syncCanvasSize()

    const reducedMotion = prefersReducedMotion()
    let phase = 0.6
    let smoothAmp = reducedMotion ? 0.26 : 0.14
    let lastTime = performance.now()
    let rafId: number | null = null

    const renderStatic = (): void => {
      drawWaveformGrid({
        ctx,
        layout,
        dpr,
        phase: 0.75,
        amplitude: stateRef.current === 'error' ? 0.06 : 0.28,
        visualState: stateRef.current,
        muted: mutedRef.current,
        palette,
        atlas
      })
    }

    const unsubscribeTheme = onThemeApplied(() => {
      palette = resolveDotPalette()
      atlas = getDotSpriteAtlas(palette.fill)
      if (reducedMotion) renderStatic()
    })

    let resizeObserver: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        syncCanvasSize()
        if (reducedMotion) renderStatic()
      })
      resizeObserver.observe(host)
    }

    if (reducedMotion) {
      redrawStaticRef.current = renderStatic
      renderStatic()
      return () => {
        redrawStaticRef.current = null
        unsubscribeTheme()
        resizeObserver?.disconnect()
      }
    }

    const tick = (now: number): void => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000))
      lastTime = now

      const currentState = stateRef.current
      const isMuted = mutedRef.current
      const levels = getLevelsRef.current()
      const input = isMuted ? 0 : clamp(levels.input || 0, 0, 1)
      const output = clamp(levels.output || 0, 0, 1)

      let targetAmp = 0.14
      let speed = 1.4

      switch (currentState) {
        case 'speaking':
          targetAmp = clamp(0.24 + output * 0.95, 0.24, 1)
          speed = 2.6 + output * 2.4
          break
        case 'listening':
          if (isMuted) {
            targetAmp = 0.08
            speed = 0.75
          } else {
            targetAmp = clamp(0.13 + input * 1.05, 0.13, 1)
            speed = 1.35 + input * 2.6
          }
          break
        case 'connecting':
          targetAmp = 0.22 + 0.09 * Math.sin(now * 0.0032)
          speed = 2.2
          break
        case 'thinking':
          targetAmp = 0.25 + 0.11 * Math.sin(now * 0.0024)
          speed = 1.85
          break
        case 'error':
          targetAmp = 0.04
          speed = 0.35
          break
      }

      const blendRate = targetAmp > smoothAmp ? 12 : 4.8
      const blend = 1 - Math.exp(-blendRate * dt)
      smoothAmp += (targetAmp - smoothAmp) * blend
      phase += speed * dt

      drawWaveformGrid({
        ctx,
        layout,
        dpr,
        phase,
        amplitude: smoothAmp,
        visualState: currentState,
        muted: isMuted,
        palette,
        atlas
      })

      rafId = window.requestAnimationFrame(tick)
    }

    rafId = window.requestAnimationFrame(tick)

    return () => {
      unsubscribeTheme()
      resizeObserver?.disconnect()
      if (rafId !== null) window.cancelAnimationFrame(rafId)
    }
  }, [])

  const showNotice = Boolean(errorText || statusText)

  return (
    <div className="voice-bottom-bar-wrap" data-state={visualState}>
      {showNotice && (
        <div
          className={`voice-bar-status${errorText ? ' error' : ''}`}
          role={errorText ? 'alert' : 'status'}
        >
          {errorText || statusText}
        </div>
      )}

      <div className="voice-bottom-bar" role="region" aria-label="Voice controls">
        <button
          type="button"
          className={`voice-bar-btn voice-bar-mute${muted ? ' muted' : ''}`}
          aria-pressed={muted}
          aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
          title={muted ? 'Unmute microphone' : 'Mute microphone'}
          onClick={onToggleMute}
        >
          {muted ? <MicOffIcon size={20} filled /> : <MicIcon size={20} filled />}
        </button>

        <div className="voice-wave-host" ref={hostRef} aria-hidden="true">
          <canvas className="voice-wave-canvas" ref={canvasRef} />
        </div>

        <button
          type="button"
          className="voice-bar-btn voice-bar-hangup"
          aria-label="End voice mode"
          title="End voice mode"
          onClick={onHangUp}
        >
          <HangUpIcon size={20} />
        </button>
      </div>
    </div>
  )
})
