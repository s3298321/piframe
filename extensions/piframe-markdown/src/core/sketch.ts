import {
  DEFAULT_SKETCH_SETTINGS,
  type SketchColors,
  type SketchData,
  type SketchMark,
  type SketchPoint,
  type SketchSettings
} from '../shared/types'

export const MIN_SKETCH_SIZE = 96
export const MAX_SKETCH_SIZE = 4096
export const MAX_SKETCH_BYTES = 8 * 1024 * 1024

export const darkSketchColors: SketchColors = {
  background: '#252525',
  brush: '#ffffff'
}

const RESERVED_SHORTCUTS = new Set(
  'a c f h i l m n q r s u v w x y z 0 Shift-d Shift-i Shift-k Shift-u Shift-z Alt-i Alt-h'
    .split(' ')
    .map((key) => `Mod-${key}`)
)

/** Validate a CodeMirror-style shortcut string for sketch insertion. */
export function validShortcut(key: unknown): key is string {
  return (
    typeof key === 'string' &&
    /^Mod-(?:Alt-)?(?:Shift-)?[a-z0-9]$/.test(key) &&
    !RESERVED_SHORTCUTS.has(key)
  )
}

/** Validate an integer sketch canvas dimension within supported bounds. */
export function validSketchSize(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_SKETCH_SIZE && n <= MAX_SKETCH_SIZE
}

/** Normalize partial or untrusted sketch settings against safe defaults. */
export function normalizeSketchSettings(raw?: Partial<SketchSettings> | null): SketchSettings {
  return {
    width: validSketchSize(raw?.width) ? raw.width : DEFAULT_SKETCH_SETTINGS.width,
    height: validSketchSize(raw?.height) ? raw.height : DEFAULT_SKETCH_SETTINGS.height,
    shortcut: validShortcut(raw?.shortcut) ? raw.shortcut : DEFAULT_SKETCH_SETTINGS.shortcut
  }
}

/** Normalize a project-relative assets folder path, defaulting to `.assets`. */
export function normalizeAssetsDir(dir: unknown): string {
  if (typeof dir !== 'string') return '.assets'
  const segments = dir
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter((part) => part && part !== '.' && part !== '..')
  if (segments.length === 0 || segments[0] === '.pi' || segments[0] === '.piframe') return '.assets'
  return segments.join('/')
}

const SKETCH_LINE_RE = /^!\[[^\]\n]*\]\(([^)\n]+?\.sketch\.svg)(?:\s+"[^"\n]*")?\)$/i
const SKETCH_REF_RE = /!\[[^\]\n]*\]\(([^)\n]+?\.sketch\.svg)(?:\s+"[^"\n]*")?\)/gi

/** True when a single Markdown line is a standalone sketch image reference. */
export function isSketchLine(line: string): boolean {
  const target = extractSketchPath(line)
  return target !== null
}

/** Extract the raw link target from a standalone sketch image line, or null if not a sketch line. */
export function extractSketchPath(line: string): string | null {
  const match = SKETCH_LINE_RE.exec(line)
  if (!match) return null
  const target = match[1]!.trim()
  if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('/') || target.includes('\0')) {
    return null
  }
  return target
}

/** Extract every unique sketch link target referenced in a Markdown document. */
export function sketchReferences(markdown: string): Set<string> {
  const refs = new Set<string>()
  SKETCH_REF_RE.lastIndex = 0
  for (let match = SKETCH_REF_RE.exec(markdown); match !== null; match = SKETCH_REF_RE.exec(markdown)) {
    const target = match[1]!.trim()
    if (target && !/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith('/') && !target.includes('\0')) {
      refs.add(target)
    }
  }
  return refs
}

function normalizePosixSegments(relPath: string): string[] {
  const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
  const segments: string[] = []
  for (const part of cleaned.split('/')) {
    if (!part || part === '.') continue
    segments.push(part)
  }
  return segments
}

/**
 * Compute a clean standard Markdown relative link from a markdown file's project-relative path
 * to a project-relative asset path (e.g. `notes/sub/page.md` + `.assets/x.sketch.svg` -> `../../.assets/x.sketch.svg`).
 */
export function toRelativeAssetLink(fromMdRelPath: string, assetRelPath: string): string {
  const mdSegments = normalizePosixSegments(fromMdRelPath)
  const fromDir = mdSegments.slice(0, -1)
  const targetSegments = normalizePosixSegments(assetRelPath)

  let common = 0
  while (common < fromDir.length && common < targetSegments.length && fromDir[common] === targetSegments[common]) {
    common++
  }

  const up = Array.from({ length: fromDir.length - common }, () => '..')
  const down = targetSegments.slice(common)
  const joined = [...up, ...down].join('/')
  return joined || targetSegments.at(-1) || ''
}

/**
 * Resolve a relative Markdown image/sketch link from `fromMdRelPath` to a normalized project-relative POSIX path.
 * Returns null for external URLs, absolute paths, NUL bytes, or paths that escape the project root.
 */
export function resolveRelativeAssetPath(fromMdRelPath: string, linkTarget: string): string | null {
  if (typeof linkTarget !== 'string') return null
  let raw = linkTarget.trim()
  if (!raw || raw.includes('\0')) return null
  if (raw.startsWith('<') && raw.endsWith('>')) raw = raw.slice(1, -1).trim()
  if (!raw) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//') || raw.startsWith('/')) {
    return null
  }

  // Strip query/hash fragments before resolving the file path on disk.
  const stripped = raw.split(/[?#]/, 1)[0] ?? ''
  if (!stripped) return null

  let decoded = stripped
  try {
    decoded = decodeURIComponent(stripped)
  } catch {
    decoded = stripped
  }
  if (decoded.includes('\0') || decoded.startsWith('/')) return null

  const baseDir = normalizePosixSegments(fromMdRelPath).slice(0, -1)
  const stack = [...baseDir]

  for (const part of decoded.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length === 0) return null
      stack.pop()
      continue
    }
    stack.push(part)
  }

  return stack.length > 0 ? stack.join('/') : null
}

/** Build the Electron custom protocol URL for a project-relative asset path. */
export function piframeAssetUrl(projectRelPath: string): string {
  const encoded = normalizePosixSegments(projectRelPath).map(encodeURIComponent).join('/')
  return `piframe-asset://project/${encoded}`
}

/** Strict CSS color validation to prevent markup injection into generated SVG attributes. */
function safeSvgColor(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid sketch colors.')
  const trimmed = value.trim()
  if (
    /^#[0-9a-f]{3,8}$/i.test(trimmed) ||
    /^rgba?\(\s*\d{1,3}(?:\.\d+)?(?:\s*,\s*|\s+)\d{1,3}(?:\.\d+)?(?:\s*,\s*|\s+)\d{1,3}(?:\.\d+)?(?:\s*(?:,|\/)\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\)$/i.test(
      trimmed
    ) ||
    /^[a-z]{3,20}$/i.test(trimmed)
  ) {
    return trimmed
  }
  throw new Error('Invalid sketch colors.')
}

/** Validate and reconstruct only supported numeric sketch geometry before generating markup. */
export function validateSketch(value: unknown): SketchData {
  const invalid = (): never => {
    throw new Error('Invalid or oversized notebook sketch.')
  }
  const model = value as Partial<SketchData> | null
  if (
    !model ||
    model.version !== 1 ||
    !validSketchSize(model.width) ||
    !validSketchSize(model.height) ||
    !Array.isArray(model.marks) ||
    model.marks.length > 10000
  ) {
    return invalid()
  }

  let count = 0
  const marks = model.marks.map((mark) => {
    if (
      !mark ||
      !['brush', 'rectangle', 'circle', 'arrow'].includes(mark.kind) ||
      !Number.isInteger(mark.width) ||
      mark.width < 1 ||
      mark.width > 32 ||
      !Array.isArray(mark.points) ||
      !mark.points.length ||
      (mark.kind !== 'brush' && mark.points.length !== 2)
    ) {
      return invalid()
    }
    count += mark.points.length
    if (count > 100000) return invalid()

    const points = mark.points.map((point): SketchPoint => {
      if (
        !Array.isArray(point) ||
        point.length !== 2 ||
        !point.every((n) => Number.isFinite(n) && n >= 0 && n <= MAX_SKETCH_SIZE)
      ) {
        return invalid()
      }
      return [point[0], point[1]]
    })
    return { kind: mark.kind, width: mark.width, points }
  })

  return { version: 1, width: model.width, height: model.height, marks }
}

/** Compute circle center and radius from two bounding diagonal endpoints. */
export function sketchCircle([x, y]: SketchPoint, [endX, endY]: SketchPoint) {
  return {
    cx: (x + endX) / 2,
    cy: (y + endY) / 2,
    r: Math.hypot(endX - x, endY - y) / 2
  }
}

/** Compute arrowhead wing tip coordinates for a directed segment. */
export function arrowHead([x, y]: SketchPoint, [endX, endY]: SketchPoint, width: number): [SketchPoint, SketchPoint] {
  const dx = endX - x
  const dy = endY - y
  const angle = Math.atan2(dy, dx)
  const length = Math.min(Math.hypot(dx, dy) * 0.55, 7 + width * 2)
  const tip = (offset: number): SketchPoint => [
    endX - length * Math.cos(angle + offset),
    endY - length * Math.sin(angle + offset)
  ]
  return [tip(-0.5), tip(0.5)]
}

/** Convert a SketchMark into SVG primitive element type and attributes. */
export function markGeometry(mark: SketchMark): {
  element: 'rect' | 'circle' | 'path'
  attributes: Record<string, number | string>
} {
  const [x, y] = mark.points[0]!
  const [endX, endY] = mark.points.at(-1)!
  const dx = endX - x
  const dy = endY - y

  if (mark.kind === 'rectangle') {
    return {
      element: 'rect',
      attributes: {
        x: Math.min(x, endX),
        y: Math.min(y, endY),
        width: Math.abs(dx),
        height: Math.abs(dy)
      }
    }
  }
  if (mark.kind === 'circle') {
    return {
      element: 'circle',
      attributes: sketchCircle(mark.points[0]!, mark.points[1]!)
    }
  }
  if (mark.kind === 'arrow') {
    const [left, right] = arrowHead(mark.points[0]!, mark.points[1]!, mark.width)
    return {
      element: 'path',
      attributes: {
        d: `M${x},${y} L${endX},${endY} M${left} L${endX},${endY} ${right}`
      }
    }
  }
  const points = mark.points.length === 1 ? [mark.points[0]!, mark.points[0]!] : mark.points
  return {
    element: 'path',
    attributes: { d: `M${points.join(' L')}` }
  }
}

function markedSvg(mark: SketchMark): string {
  const { element, attributes } = markGeometry(mark)
  const geometry = Object.entries(attributes)
    .map(([name, value]) => `${name}="${value}"`)
    .join(' ')
  return `<${element} ${geometry} stroke-width="${mark.width}"/>`
}

/** Serialize a SketchData model to a self-contained SVG with embedded `<metadata id="piframe-sketch">`. */
export function sketchSvg(model: SketchData, colors: SketchColors, metadata = true): string {
  const validated = validateSketch(model)
  const background = safeSvgColor(colors?.background)
  const brush = safeSvgColor(colors?.brush)
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${validated.width}" height="${validated.height}" viewBox="0 0 ${validated.width} ${validated.height}">` +
    (metadata ? `<metadata id="piframe-sketch">${JSON.stringify(validated)}</metadata>` : '') +
    `<rect width="100%" height="100%" fill="${background}"/>` +
    `<g fill="none" stroke="${brush}" stroke-linecap="round" stroke-linejoin="round">${validated.marks.map(markedSvg).join('')}</g></svg>`
  )
}

/** Decode a SketchData model from either piframe-sketch or legacy opencourse-sketch SVG metadata. */
export function decodeSketch(svg: string): SketchData {
  const metadata = /<metadata id="(?:piframe-sketch|opencourse-sketch)">([^<]*)<\/metadata>/.exec(svg)
  if (!metadata) throw new Error('Missing sketch metadata.')
  return validateSketch(JSON.parse(metadata[1]!))
}

/** Format a CodeMirror shortcut string (e.g. `Mod-e`) for display in menus and settings. */
export function formatShortcutLabel(shortcut: string): string {
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)
  if (isMac) {
    return shortcut
      .replace('Mod-', '⌘')
      .replace('Alt-', '⌥')
      .replace('Shift-', '⇧')
      .toUpperCase()
  }
  return shortcut
    .replace('Mod-', 'Ctrl+')
    .replace('Alt-', 'Alt+')
    .replace('Shift-', 'Shift+')
    .replace(/\+([a-z0-9])$/, (_m, k: string) => `+${k.toUpperCase()}`)
}
