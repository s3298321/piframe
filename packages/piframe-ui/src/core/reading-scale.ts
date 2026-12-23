/**
 * Reading text scale utilities aligned with OpenCourse.
 * Supports whole percent values from 50% to 200%, stepped across browser zoom stops.
 */
export const READING_SCALE_MIN = 0.5
export const READING_SCALE_MAX = 2
export const READING_SCALE_STEP = 0.1
export const DEFAULT_READING_SCALE = 1

export const READING_SCALES = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const

/** Clamp and round a reading scale to whole-percent precision within [0.5, 2]. */
export function clampReadingScale(scale: number): number {
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) {
    return DEFAULT_READING_SCALE
  }
  const clamped = Math.min(READING_SCALE_MAX, Math.max(READING_SCALE_MIN, scale))
  return Math.round(clamped * 100) / 100
}

/** Step to the next reading scale stop up (+1) or down (-1). */
export function stepReadingScale(current: number, direction: 1 | -1): number {
  const at = clampReadingScale(current)
  const next =
    direction > 0
      ? READING_SCALES.find((step) => step > at + 0.001)
      : [...READING_SCALES].reverse().find((step) => step < at - 0.001)
  return next ?? at
}

/** Whether the scale can step further in the given direction. */
export function canStepReadingScale(current: number, direction: 1 | -1): boolean {
  return stepReadingScale(current, direction) !== clampReadingScale(current)
}

/** Format a scale factor as a percentage label, e.g. "125%". */
export function formatReadingScale(scale: number): string {
  return `${Math.round(clampReadingScale(scale) * 100)}%`
}

/** Parse a typed percentage string ("130", "130%", " 112.5 % ") into a scale factor, or null if invalid. */
export function parseReadingPercent(text: string): number | null {
  const match = /^\s*(\d{1,3}(?:[.,]\d+)?)\s*%?\s*$/.exec(text)
  if (!match) return null
  const percent = Math.round(Number(match[1]!.replace(',', '.')))
  if (
    !Number.isFinite(percent) ||
    percent < READING_SCALE_MIN * 100 ||
    percent > READING_SCALE_MAX * 100
  ) {
    return null
  }
  return percent / 100
}
