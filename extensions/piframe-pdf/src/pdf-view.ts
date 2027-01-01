/**
 * PDF viewer zoom, page tracking, and scroll anchoring arithmetic
 * recovered from piframe commit 2017510 (originally ported from opencourse-notebook).
 */

export const MIN_ZOOM = 0.05
export const MAX_ZOOM = 3
export const PAGE_GAP = 24
export const MAX_FIT_PAGE_WIDTH = 920
export const MIN_FIT_PAGE_WIDTH = 160

/** Clamp a zoom factor to the supported PDF viewer range (5% to 300%). */
export function clampZoom(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value))
}

/** The next zoom step: finer below 50%, 25 points at a time above, capped at 300%. */
export function stepZoom(value: number, direction: 'in' | 'out'): number {
  const percent = Number((value * 100).toPrecision(12))
  const next =
    direction === 'out'
      ? percent > 50
        ? Math.max(50, percent - 25)
        : percent > 30
          ? Math.max(30, percent - 10)
          : percent > 5
            ? Math.max(5, percent - 5)
            : percent / 2
      : percent < 5
        ? Math.min(5, percent * 2)
        : percent < 30
          ? Math.min(30, percent + 5)
          : percent < 50
            ? Math.min(50, percent + 10)
            : Math.min(300, percent + 25)
  return Math.max(Number.MIN_VALUE, next / 100)
}

/** Compute a smooth wheel-zoom factor from a Ctrl/Cmd+wheel deltaY value. */
export function wheelZoom(currentZoom: number, deltaY: number): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return currentZoom
  const clampedDelta = Math.max(-120, Math.min(120, deltaY))
  const factor = Math.exp(-clampedDelta * 0.0025)
  const next = clampZoom(currentZoom * factor)
  return Math.round(next * 1000) / 1000
}

/** A typed zoom percentage ("125", "125 %") as a factor, or null if invalid. */
export function parseZoomPercent(input: string): number | null {
  const text = input.trim().replace(/%$/, '').trim()
  const percent = Number(text)
  return /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) &&
    Number.isFinite(percent) &&
    percent > 0 &&
    percent <= 300 &&
    percent / 100 > 0
    ? percent / 100
    : null
}

/** Format a zoom factor as a rounded percentage string (e.g. "100%"). */
export function formatZoomPercent(zoom: number): string {
  return `${Math.round(zoom * 100)}%`
}

/** A typed page number (whole, 1 to `count`), or null if invalid. */
export function parsePageNumber(input: string, count: number): number | null {
  const text = input.trim()
  const page = Number(text)
  return /^\d+$/.test(text) && Number.isSafeInteger(page) && page >= 1 && page <= count
    ? page
    : null
}

/** Compute the base fit-width page width in CSS pixels for a given pane width and zoom factor. */
export function computePageWidth(paneWidth: number, zoom: number, gap = PAGE_GAP): number {
  const effectivePane = Number.isFinite(paneWidth) && paneWidth > 0 ? paneWidth : 640
  const fitWidth = Math.max(MIN_FIT_PAGE_WIDTH, Math.min(effectivePane - gap * 2, MAX_FIT_PAGE_WIDTH))
  return fitWidth * zoom
}

/** Compute the 1-based page top offset array (length `count + 1` with final total-height sentinel). */
export function computePageOffsets(
  count: number,
  sizes: Readonly<Record<number, { width: number; height: number }>>,
  pageWidth: number,
  fallbackSize: { width: number; height: number } = { width: 612, height: 792 },
  gap = PAGE_GAP
): number[] {
  const safeCount = Math.max(0, Math.floor(count))
  const positions = [gap]
  for (let number = 1; number <= safeCount; number += 1) {
    const dim = sizes[number] ?? fallbackSize
    const safeWidth = dim.width > 0 ? dim.width : fallbackSize.width
    const safeHeight = dim.height > 0 ? dim.height : fallbackSize.height
    const scale = pageWidth / safeWidth
    positions.push(positions[positions.length - 1]! + safeHeight * scale + gap)
  }
  return positions
}

/** The 1-based page whose slot contains `top`, given each page's top offset plus final sentinel. */
export function pageAt(offsets: number[], top: number): number {
  if (offsets.length <= 2) return 1
  let low = 0
  let high = offsets.length - 2
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (offsets[middle]! <= top) low = middle
    else high = middle - 1
  }
  return low + 1
}

/** Preserve reading position when page sizes change during zoom or late page measurement. */
export function anchoredScrollTop(
  previous: number[],
  next: number[],
  scrollTop: number,
  gap: number
): number {
  const anchor = pageAt(previous, scrollTop + gap + 1) - 1
  if (
    next[anchor] === undefined ||
    next[anchor + 1] === undefined ||
    previous[anchor + 1] === undefined
  ) {
    return scrollTop
  }
  const before = previous[anchor + 1]! - previous[anchor]! - gap
  const after = next[anchor + 1]! - next[anchor]! - gap
  const within = scrollTop + gap - previous[anchor]!
  return Math.max(0, next[anchor]! + (before > 0 ? (within * after) / before : within) - gap)
}

/** Extract the file basename from a project-relative POSIX (or Windows) path. */
export function getFileBasename(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}
