/**
 * Pure SVG inspection, XML normalization, and image zoom/fit helpers.
 */

export const MIN_ZOOM = 0.1
export const MAX_ZOOM = 16
export const MAX_FIT_ZOOM = 8
export const STAGE_PADDING = 48
export const DEFAULT_SVG_FALLBACK_WIDTH = 300
export const DEFAULT_SVG_FALLBACK_HEIGHT = 300

export const ZOOM_STOPS = [
  0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16
] as const

export interface SvgViewBox {
  minX: number
  minY: number
  width: number
  height: number
}

export interface SvgMetadata {
  width: number
  height: number
  hasIntrinsicSize: boolean
  viewBox: SvgViewBox | null
}

export type SvgInspectionResult =
  | { kind: 'empty' }
  | { kind: 'invalid'; message: string }
  | { kind: 'valid'; metadata: SvgMetadata; renderableSource: string }

const UNIT_TO_PX: Record<string, number> = {
  '': 1,
  px: 1,
  pt: 96 / 72,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  q: 96 / 101.6
}

/** Extract the file basename from a project-relative POSIX (or Windows) path. */
export function getFileBasename(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

/** Format a byte length for human display. */
export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Parse a concrete CSS/SVG length attribute (ignoring relative units like % or em). */
export function parseSvgLength(raw: string | null | undefined): number | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const match = /^([+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*([a-z%]*)$/i.exec(trimmed)
  if (!match) return null
  const value = Number(match[1])
  const unit = match[2]!.toLowerCase()
  const multiplier = UNIT_TO_PX[unit]
  if (multiplier === undefined || !Number.isFinite(value) || value <= 0) {
    return null
  }
  return value * multiplier
}

/** Parse an SVG viewBox attribute ("minX minY width height"). */
export function parseViewBox(raw: string | null | undefined): SvgViewBox | null {
  if (!raw) return null
  const parts = raw
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean)
  if (parts.length !== 4) return null
  const nums = parts.map((part) => Number(part))
  if (nums.some((n) => !Number.isFinite(n))) return null
  const [minX, minY, width, height] = nums as [number, number, number, number]
  if (width <= 0 || height <= 0) return null
  return { minX, minY, width, height }
}

/**
 * Ensure the opening `<svg>` tag declares `xmlns="http://www.w3.org/2000/svg"` so browsers
 * render it reliably when loaded via `<img src="blob:...">`. Does not modify user source on disk.
 */
export function ensureSvgXmlns(source: string): string {
  return source.replace(/<svg\b([^>]*)>/i, (fullMatch, attrs: string) => {
    if (/\bxmlns\s*=/i.test(attrs)) {
      return fullMatch
    }
    const selfClosing = /\/\s*$/.test(attrs)
    if (selfClosing) {
      const beforeSlash = attrs.replace(/\/\s*$/, '')
      return `<svg${beforeSlash} xmlns="http://www.w3.org/2000/svg"/>`
    }
    return `<svg${attrs} xmlns="http://www.w3.org/2000/svg">`
  })
}

function extractParserErrorMessage(doc: Document): string | null {
  const byTag = doc.getElementsByTagName('parsererror')
  const node = byTag[0] ?? doc.querySelector('parsererror')
  if (!node) return null
  const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim()
  return text || 'Invalid XML syntax in SVG file.'
}

/**
 * Inspect and validate an SVG source string using DOMParser.
 * Returns metadata (intrinsic width/height, viewBox) and a safe blob-renderable SVG string.
 */
export function inspectSvgDocument(source: string): SvgInspectionResult {
  if (!source || !source.trim()) {
    return { kind: 'empty' }
  }

  if (typeof DOMParser === 'undefined') {
    const hasSvgTag = /<svg\b/i.test(source)
    if (!hasSvgTag) {
      return { kind: 'invalid', message: 'Expected an <svg> root element.' }
    }
    return {
      kind: 'valid',
      metadata: {
        width: DEFAULT_SVG_FALLBACK_WIDTH,
        height: DEFAULT_SVG_FALLBACK_HEIGHT,
        hasIntrinsicSize: false,
        viewBox: null
      },
      renderableSource: ensureSvgXmlns(source)
    }
  }

  const parser = new DOMParser()
  const doc = parser.parseFromString(source, 'image/svg+xml')
  const parseError = extractParserErrorMessage(doc)
  if (parseError) {
    return { kind: 'invalid', message: parseError }
  }

  const root = doc.documentElement
  if (!root || root.localName.toLowerCase() !== 'svg') {
    const found = root?.tagName ? `<${root.tagName}>` : 'none'
    return {
      kind: 'invalid',
      message: `Expected an <svg> root element, but found ${found}.`
    }
  }

  const widthAttr = parseSvgLength(root.getAttribute('width'))
  const heightAttr = parseSvgLength(root.getAttribute('height'))
  const viewBox = parseViewBox(root.getAttribute('viewBox') ?? root.getAttribute('viewbox'))

  let width: number
  let height: number
  let hasIntrinsicSize = true

  if (widthAttr !== null && heightAttr !== null) {
    width = widthAttr
    height = heightAttr
  } else if (widthAttr !== null && viewBox !== null) {
    width = widthAttr
    height = widthAttr * (viewBox.height / viewBox.width)
  } else if (heightAttr !== null && viewBox !== null) {
    height = heightAttr
    width = heightAttr * (viewBox.width / viewBox.height)
  } else if (viewBox !== null) {
    width = viewBox.width
    height = viewBox.height
  } else if (widthAttr !== null) {
    width = widthAttr
    height = widthAttr
    hasIntrinsicSize = false
  } else if (heightAttr !== null) {
    width = heightAttr
    height = heightAttr
    hasIntrinsicSize = false
  } else {
    width = DEFAULT_SVG_FALLBACK_WIDTH
    height = DEFAULT_SVG_FALLBACK_HEIGHT
    hasIntrinsicSize = false
  }

  return {
    kind: 'valid',
    metadata: {
      width,
      height,
      hasIntrinsicSize,
      viewBox
    },
    renderableSource: ensureSvgXmlns(source)
  }
}

/** Format SVG dimensions concisely for the viewer toolbar (e.g. "512 × 512"). */
export function formatSvgDimensions(metadata: SvgMetadata): string {
  const fmt = (n: number): string => {
    const rounded = Math.round(n * 100) / 100
    return Number.isInteger(rounded) ? String(rounded) : String(rounded)
  }
  return `${fmt(metadata.width)} × ${fmt(metadata.height)}`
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
 * Compute the zoom factor that fits an SVG cleanly within the viewport with padding.
 * Caps auto-fit magnification at `MAX_FIT_ZOOM` so tiny icons remain crisp and comfortable.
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
  const safeCw = Number.isFinite(contentWidth) && contentWidth > 0 ? contentWidth : DEFAULT_SVG_FALLBACK_WIDTH
  const safeCh = Number.isFinite(contentHeight) && contentHeight > 0 ? contentHeight : DEFAULT_SVG_FALLBACK_HEIGHT

  const availW = Math.max(64, safeVw - padding * 2)
  const availH = Math.max(64, safeVh - padding * 2)
  const rawScale = Math.min(availW / safeCw, availH / safeCh)
  const capped = Math.min(MAX_FIT_ZOOM, rawScale)
  return Math.round(clampZoom(capped) * 1000) / 1000
}
