export const DEFAULT_READING_SCALE = 1
export const MIN_READING_SCALE = 0.5
export const MAX_READING_SCALE = 2
export const READING_SCALE_STEP = 0.1

export function clampReadingScale(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(numeric)) return DEFAULT_READING_SCALE
  const clamped = Math.min(MAX_READING_SCALE, Math.max(MIN_READING_SCALE, numeric))
  return Math.round(clamped * 100) / 100
}

export function stepReadingScale(current: number, direction: 1 | -1): number {
  const base = clampReadingScale(current)
  const target =
    direction > 0
      ? Math.floor(base * 10 + 1e-6) / 10 + READING_SCALE_STEP
      : Math.ceil(base * 10 - 1e-6) / 10 - READING_SCALE_STEP
  return clampReadingScale(target)
}

export function canStepReadingScale(current: number, direction: 1 | -1): boolean {
  const base = clampReadingScale(current)
  return direction > 0 ? base < MAX_READING_SCALE - 1e-6 : base > MIN_READING_SCALE + 1e-6
}

export function formatReadingScale(scale: number): string {
  return `${Math.round(clampReadingScale(scale) * 100)}%`
}

export function parseReadingPercent(input: string): number | null {
  const cleaned = input.trim().replace(/%$/, '').trim()
  if (!cleaned || !/^\d+(?:\.\d+)?$/.test(cleaned)) return null
  const percent = Number(cleaned)
  if (!Number.isFinite(percent)) return null
  return clampReadingScale(percent / 100)
}
