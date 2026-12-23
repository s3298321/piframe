export const MIN_READING_SCALE = 0.5
export const MAX_READING_SCALE = 2.0
export const READING_STEPS = [0.5, 0.75, 0.85, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const

export function clampReadingScale(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.max(MIN_READING_SCALE, Math.min(MAX_READING_SCALE, Math.round(value * 100) / 100))
}

export function stepReadingScale(current: number, direction: 'up' | 'down'): number {
  const clamped = clampReadingScale(current)
  if (direction === 'up') {
    const next = READING_STEPS.find((s) => s > clamped + 0.001)
    return next ?? MAX_READING_SCALE
  }
  const prev = [...READING_STEPS].reverse().find((s) => s < clamped - 0.001)
  return prev ?? MIN_READING_SCALE
}

export function parseReadingScalePercent(input: string): number | null {
  const cleaned = input.trim().replace(/%$/, '').trim()
  if (!/^\d+$/.test(cleaned)) return null
  const pct = Number(cleaned)
  if (!Number.isFinite(pct) || pct < 50 || pct > 200) return null
  return pct / 100
}
