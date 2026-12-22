/**
 * Shared pre-rendered GPU sprite atlas for monochrome dot-matrix voice animations.
 * Packs 64 quadratically spaced alpha levels for crisp dots and 24 levels for bloom
 * halos into a single small offscreen canvas so Canvas2D draws an entire frame with
 * constant globalAlpha = 1 as one batched GPU textured-quad pass instead of thousands
 * of per-dot arc() + fill() path tessellations.
 */

const TAU = Math.PI * 2

export const DOT_ALPHA_LEVELS = 64
export const BLOOM_ALPHA_LEVELS = 24

const DOT_CELL = 16
const DOT_RADIUS = 6
/** Multiplier converting visual dot radius to sprite draw half-width (CELL / (2 * R)). */
const DOT_HALF_SCALE = DOT_CELL / (2 * DOT_RADIUS)

const BLOOM_CELL = 32
const BLOOM_RADIUS = 12
/** Multiplier converting visual bloom radius to sprite draw half-width (CELL / (2 * R)). */
const BLOOM_HALF_SCALE = BLOOM_CELL / (2 * BLOOM_RADIUS)

const ATLAS_WIDTH = Math.max(DOT_ALPHA_LEVELS * DOT_CELL, BLOOM_ALPHA_LEVELS * BLOOM_CELL)
const ATLAS_HEIGHT = DOT_CELL + BLOOM_CELL

/** Maximum alpha representable by the bloom row ((24 / 64)^2 = 0.140625). */
export const MAX_BLOOM_ATLAS_ALPHA = (BLOOM_ALPHA_LEVELS / DOT_ALPHA_LEVELS) ** 2

export interface DotPalette {
  fill: string
  isLight: boolean
}

export interface DotSpriteAtlas {
  readonly fill: string
  readonly canvas: HTMLCanvasElement
}

const atlasCache = new Map<string, DotSpriteAtlas>()
let gpuPipelineWarmed = false

/** Resolves the monochrome dot palette from the active Bond dark / Panda light theme. */
export function resolveDotPalette(): DotPalette {
  if (typeof document === 'undefined') {
    return { fill: 'rgb(255, 255, 255)', isLight: false }
  }
  const root = document.documentElement
  const isLight = root.dataset['appearance'] === 'light' || root.dataset['theme'] === 'panda'
  if (isLight) {
    return { fill: 'rgb(28, 28, 32)', isLight: true }
  }
  return { fill: 'rgb(255, 255, 255)', isLight: false }
}

/** Maps alpha in [0, 1] onto the nearest quadratic sprite level in [0, maxLevels - 1]. */
export function alphaToAtlasLevel(alpha: number, maxLevels = DOT_ALPHA_LEVELS): number {
  if (alpha <= 0) return -1
  const clamped = alpha >= 1 ? 1 : alpha
  const level = Math.round(Math.sqrt(clamped) * DOT_ALPHA_LEVELS) - 1
  if (level < 0) return 0
  return level >= maxLevels ? maxLevels - 1 : level
}

/** Returns a cached offscreen sprite atlas for the given fill color, or null if 2D canvas is unavailable. */
export function getDotSpriteAtlas(fill: string): DotSpriteAtlas | null {
  const cached = atlasCache.get(fill)
  if (cached) return cached
  if (typeof document === 'undefined') return null

  const canvas = document.createElement('canvas')
  canvas.width = ATLAS_WIDTH
  canvas.height = ATLAS_HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  ctx.fillStyle = fill

  // Row 0: crisp main dot sprites across 64 quadratically spaced alphas.
  const dotCenter = DOT_CELL * 0.5
  for (let i = 0; i < DOT_ALPHA_LEVELS; i += 1) {
    const u = (i + 1) / DOT_ALPHA_LEVELS
    ctx.globalAlpha = u * u
    ctx.beginPath()
    ctx.arc(i * DOT_CELL + dotCenter, dotCenter, DOT_RADIUS, 0, TAU)
    ctx.fill()
  }

  // Row 1: larger bloom halo sprites across the lowest 24 quadratic alphas (0..0.141).
  const bloomCenter = BLOOM_CELL * 0.5
  for (let i = 0; i < BLOOM_ALPHA_LEVELS; i += 1) {
    const u = (i + 1) / DOT_ALPHA_LEVELS
    ctx.globalAlpha = u * u
    ctx.beginPath()
    ctx.arc(i * BLOOM_CELL + bloomCenter, DOT_CELL + bloomCenter, BLOOM_RADIUS, 0, TAU)
    ctx.fill()
  }

  ctx.globalAlpha = 1
  const atlas: DotSpriteAtlas = { fill, canvas }
  atlasCache.set(fill, atlas)
  return atlas
}

/** Stamps a single main dot from the sprite atlas onto ctx at (x, y) with visual radius. */
export function stampAtlasDot(
  ctx: CanvasRenderingContext2D,
  atlas: DotSpriteAtlas,
  level: number,
  x: number,
  y: number,
  radius: number
): void {
  const half = radius * DOT_HALF_SCALE
  const size = half * 2
  ctx.drawImage(atlas.canvas, level * DOT_CELL, 0, DOT_CELL, DOT_CELL, x - half, y - half, size, size)
}

/** Stamps a single bloom halo dot from the sprite atlas onto ctx at (x, y) with visual radius. */
export function stampAtlasBloom(
  ctx: CanvasRenderingContext2D,
  atlas: DotSpriteAtlas,
  level: number,
  x: number,
  y: number,
  radius: number
): void {
  const half = radius * BLOOM_HALF_SCALE
  const size = half * 2
  ctx.drawImage(
    atlas.canvas,
    level * BLOOM_CELL,
    DOT_CELL,
    BLOOM_CELL,
    BLOOM_CELL,
    x - half,
    y - half,
    size,
    size
  )
}

/**
 * Pre-builds the current theme's dot atlas and issues a tiny scratch draw so Chromium's
 * Canvas2D GPU surface and textured-quad pipeline are warm before the first click.
 */
export function warmDotAtlas(): void {
  const palette = resolveDotPalette()
  const atlas = getDotSpriteAtlas(palette.fill)
  if (!atlas || gpuPipelineWarmed || typeof document === 'undefined') return
  gpuPipelineWarmed = true

  const scratch = document.createElement('canvas')
  scratch.width = 8
  scratch.height = 8
  const ctx = scratch.getContext('2d')
  if (!ctx) return
  stampAtlasDot(ctx, atlas, DOT_ALPHA_LEVELS - 1, 4, 4, 2)
}
