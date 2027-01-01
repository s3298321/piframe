/**
 * Pure raster image formatting, cache-busting asset URL, and zoom/fit helpers.
 */

export const MIN_ZOOM = 0.1
export const MAX_ZOOM = 16
export const MAX_FIT_ZOOM = 1
export const STAGE_PADDING = 48

export const ZOOM_STOPS = [
  0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16
] as const

/** Extract the file basename from a project-relative POSIX (or Windows) path. */
export function getFileBasename(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

/** Derive a concise uppercase format badge for the pane header (e.g. "PNG", "JPG", "WEBP"). */
export function getFormatBadge(filePath: string): string {
  const base = getFileBasename(filePath)
  const dotIdx = base.lastIndexOf('.')
  if (dotIdx <= 0 || dotIdx === base.length - 1) {
    return 'IMG'
  }
  const ext = base.slice(dotIdx + 1).toLowerCase()
  if (ext === 'jpeg') return 'JPG'
  return ext.toUpperCase()
}

/** Format a byte length for human display. */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Format pixel dimensions concisely (e.g. "1920 × 1080"). */
export function formatImageDimensions(width: number, height: number): string {
  return `${Math.round(width)} × ${Math.round(height)}`
}

/** Format image dimensions and optional byte size (e.g. "1920 × 1080 · 1.5 MB"). */
export function formatImageMetaSummary(
  width: number,
  height: number,
  sizeBytes?: number | null
): string {
  const dims = formatImageDimensions(width, height)
  if (typeof sizeBytes === 'number' && Number.isFinite(sizeBytes) && sizeBytes >= 0) {
    return `${dims} · ${formatByteSize(sizeBytes)}`
  }
  return dims
}

/** Append a cache-busting `v` query parameter while preserving existing query params and fragments. */
export function buildVersionedAssetUrl(baseUrl: string, version?: string | null): string {
  if (!version) return baseUrl
  const hashIdx = baseUrl.indexOf('#')
  const beforeHash = hashIdx >= 0 ? baseUrl.slice(0, hashIdx) : baseUrl
  const fragment = hashIdx >= 0 ? baseUrl.slice(hashIdx) : ''
  const separator = beforeHash.includes('?') ? '&' : '?'
  return `${beforeHash}${separator}v=${encodeURIComponent(version)}${fragment}`
}

/** Clamp a zoom factor to the supported range (10% to 1600%). */
export function clampZoom(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value))
}

/** Step zoom to the next discrete stop in `ZOOM_STOPS`. */
export function stepZoom(current: number, direction: 'in' | 'out'): number {
  const safe = clampZoom(current)
  if (direction === 'in') {
    const next = ZOOM_STOPS.find((stop) => stop > safe + 0.005)
    return next ?? MAX_ZOOM
  }
  const prev = [...ZOOM_STOPS].reverse().find((stop) => stop < safe - 0.005)
  return prev ?? MIN_ZOOM
}

/** Smooth Ctrl/Cmd+wheel zoom arithmetic. */
export function wheelZoom(currentZoom: number, deltaY: number): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return clampZoom(currentZoom)
  const clampedDelta = Math.max(-120, Math.min(120, deltaY))
  const factor = Math.exp(-clampedDelta * 0.0025)
  const next = clampZoom(currentZoom * factor)
  return Math.round(next * 1000) / 1000
}

/** Parse a typed zoom percentage ("150", "150 %") as a factor, or null if invalid. */
export function parseZoomPercent(input: string): number | null {
  const text = input.trim().replace(/%$/, '').trim()
  const percent = Number(text)
  if (
    !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) ||
    !Number.isFinite(percent) ||
    percent < MIN_ZOOM * 100 ||
    percent > MAX_ZOOM * 100
  ) {
    return null
  }
  return percent / 100
}

/** Format a zoom factor as a rounded percentage string (e.g. "100%"). */
export function formatZoomPercent(zoom: number): string {
  return `${Math.round(clampZoom(zoom) * 100)}%`
}

/**
 * Compute the zoom factor that fits a raster image within the viewport with padding.
 * Caps auto-fit at `MAX_FIT_ZOOM` (100%) so small raster images stay sharp at actual size.
 */
export function computeFitZoom(
  viewportWidth: number,
  viewportHeight: number,
  contentWidth: number,
  contentHeight: number,
  padding = STAGE_PADDING
): number {
  const safeVw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 640
  const safeVh = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 480
  const safeCw = Number.isFinite(contentWidth) && contentWidth > 0 ? contentWidth : 1
  const safeCh = Number.isFinite(contentHeight) && contentHeight > 0 ? contentHeight : 1

  const availW = Math.max(64, safeVw - padding * 2)
  const availH = Math.max(64, safeVh - padding * 2)
  const rawScale = Math.min(availW / safeCw, availH / safeCh)
  const capped = Math.min(MAX_FIT_ZOOM, rawScale)
  return Math.round(clampZoom(capped) * 1000) / 1000
}
