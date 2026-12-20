/**
 * Scroll-following helper ported from opencourse-notebook.
 * Fractional line heights and DPR rounding often leave 1-2px of slack at the bottom.
 */
export const NEAR_BOTTOM_PX = 24

export interface ScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

/** True when the scroll container is within `threshold` pixels of the bottom. */
export function atBottom(el: ScrollMetrics, threshold: number = NEAR_BOTTOM_PX): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold
}
