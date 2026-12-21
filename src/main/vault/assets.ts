/**
 * Vault asset management for pasted images and inline vector sketches stored inside
 * `<vault>/<settings.assetsDir>/` (default `.assets/`).
 * Sketches are serialized as self-contained SVGs embedding `<metadata id="piframe-sketch">`
 * (and reading `<metadata id="opencourse-sketch">` for compatibility) with immutable versioning.
 */

import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync
} from 'node:fs'
import path from 'node:path'
import type { SketchColors, SketchData, SketchMark, SketchPoint } from '../../shared/types'
import { atomicWriteBytes } from './files'
import {
  fromAssetUrl,
  getRealVaultRoot,
  isInsidePiframeDir,
  isSymlinkEscapingVault,
  normalizeAssetsDir,
  normalizeRelPath,
  resolveVaultPath,
  VaultPathError
} from './paths'

const MARKDOWN_IMAGE_RE = /!\[[^\]]*\]\(([^)\n]+)\)/g

function resolveMarkdownAssetTarget(
  rawInside: string,
  noteDir: string,
  assetsPrefix: string
): string | null {
  if (rawInside.length === 0) return null

  let target: string
  if (rawInside.startsWith('<')) {
    const closeIdx = rawInside.indexOf('>')
    if (closeIdx <= 1) return null
    target = rawInside.slice(1, closeIdx).trim()
  } else {
    target = rawInside.split(/\s+/)[0] ?? ''
  }
  if (target.length === 0) return null

  if (target.startsWith('piframe-asset://')) {
    const parsed = fromAssetUrl(target)
    if (parsed !== null && parsed.startsWith(assetsPrefix) && !isInsidePiframeDir(parsed)) {
      return parsed
    }
    return null
  }

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) return null

  const withoutHash = target.split('#')[0] ?? ''
  const withoutQuery = withoutHash.split('?')[0] ?? ''
  if (withoutQuery.length === 0) return null

  let decoded: string
  try {
    decoded = decodeURIComponent(withoutQuery)
  } catch {
    decoded = withoutQuery
  }

  const posixTarget = decoded.replaceAll('\\', '/')

  const joined = noteDir === '.' ? posixTarget : path.posix.join(noteDir, posixTarget)
  const normalizedFromNote = path.posix.normalize(joined).replace(/^\.\//, '')
  if (
    !normalizedFromNote.startsWith('..') &&
    !normalizedFromNote.startsWith('/') &&
    normalizedFromNote.startsWith(assetsPrefix) &&
    !isInsidePiframeDir(normalizedFromNote)
  ) {
    try {
      return normalizeRelPath(normalizedFromNote)
    } catch {
      return null
    }
  }

  const trimmedLeadingDot = posixTarget.replace(/^\.\//, '')
  if (
    !trimmedLeadingDot.startsWith('..') &&
    !trimmedLeadingDot.startsWith('/') &&
    trimmedLeadingDot.startsWith(assetsPrefix) &&
    !isInsidePiframeDir(trimmedLeadingDot)
  ) {
    try {
      return normalizeRelPath(trimmedLeadingDot)
    } catch {
      return null
    }
  }

  return null
}

/**
 * Extracts vault-relative asset paths inside `assetsDir` referenced by markdown image links
 * `![...](...)` in `markdown`, resolving both note-relative and vault-relative targets.
 */
export function extractReferencedAssetsFromMarkdown(
  markdown: string,
  noteRelPath: string,
  assetsDir: string
): Set<string> {
  let normalizedAssetsDir: string
  try {
    normalizedAssetsDir = normalizeAssetsDir(assetsDir)
  } catch {
    return new Set()
  }

  const assetsPrefix = `${normalizedAssetsDir}/`
  const noteDir = path.posix.dirname(noteRelPath)
  const refs = new Set<string>()

  MARKDOWN_IMAGE_RE.lastIndex = 0
  let match: RegExpExecArray | null = MARKDOWN_IMAGE_RE.exec(markdown)
  while (match !== null) {
    const rawInside = match[1]?.trim() ?? ''
    const resolved = resolveMarkdownAssetTarget(rawInside, noteDir, assetsPrefix)
    if (resolved !== null) {
      refs.add(resolved)
    }
    match = MARKDOWN_IMAGE_RE.exec(markdown)
  }

  return refs
}

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024
export const MAX_SKETCH_BYTES = 8 * 1024 * 1024
export const MIN_SKETCH_SIZE = 96
export const MAX_SKETCH_SIZE = 4096
export const ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000

const MAX_MARKDOWN_SCAN_BYTES = 5 * 1024 * 1024

const EXT_BY_IMAGE_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif'
}

interface RgbaColor {
  r: number
  g: number
  b: number
  a: number
}

const NAMED_COLORS: Record<string, RgbaColor> = {
  transparent: { r: 0, g: 0, b: 0, a: 0 },
  black: { r: 0, g: 0, b: 0, a: 1 },
  white: { r: 255, g: 255, b: 255, a: 1 }
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value))
}

function parseColorChannel(raw: string, scale: number): number | null {
  const text = raw.trim()
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)%$/.test(text)) {
    return clamp((parseFloat(text) / 100) * scale, 0, scale)
  }
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(text)) {
    return clamp(parseFloat(text), 0, scale)
  }
  return null
}

function parseAlpha(raw: string | undefined): number | null {
  if (raw === undefined) {
    return 1
  }
  const text = raw.trim()
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)%$/.test(text)) {
    return clamp(parseFloat(text) / 100, 0, 1)
  }
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(text)) {
    return clamp(parseFloat(text), 0, 1)
  }
  return null
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = l - c / 2
  const [r, g, b] =
    hue < 60
      ? [c, x, 0]
      : hue < 120
        ? [x, c, 0]
        : hue < 180
          ? [0, c, x]
          : hue < 240
            ? [0, x, c]
            : hue < 300
              ? [x, 0, c]
              : [c, 0, x]
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255]
}

function splitColorFunctionParts(body: string): { values: string[]; alpha?: string } | null {
  if (body.includes(',')) {
    const values = body.split(',').map((part) => part.trim())
    if (values.length !== 3 && values.length !== 4) {
      return null
    }
    return { values: values.slice(0, 3), alpha: values[3] }
  }
  const [main, alpha, ...rest] = body.split('/')
  if (rest.length > 0 || main === undefined) {
    return null
  }
  const values = main.trim().split(/\s+/)
  return values.length === 3 ? { values, alpha } : null
}

function parseColor(input: unknown): RgbaColor | null {
  if (typeof input !== 'string' || input.length > 64) {
    return null
  }
  const text = input.trim().toLowerCase()
  const named = NAMED_COLORS[text]
  if (named !== undefined) {
    return { ...named }
  }

  const hex = /^#([0-9a-f]{3,8})$/.exec(text)
  if (hex) {
    const digits = hex[1]!
    if (digits.length !== 3 && digits.length !== 4 && digits.length !== 6 && digits.length !== 8) {
      return null
    }
    const full = digits.length <= 4 ? [...digits].map((d) => d + d).join('') : digits
    const byte = (i: number): number => parseInt(full.slice(i * 2, i * 2 + 2), 16)
    return {
      r: byte(0),
      g: byte(1),
      b: byte(2),
      a: full.length === 8 ? Math.round((byte(3) / 255) * 1000) / 1000 : 1
    }
  }

  const fn = /^(rgba?|hsla?)\(([^()]*)\)$/.exec(text)
  if (!fn) {
    return null
  }
  const split = splitColorFunctionParts(fn[2]!)
  if (!split) {
    return null
  }
  const a = parseAlpha(split.alpha)
  if (a === null) {
    return null
  }
  if (fn[1]!.startsWith('rgb')) {
    const r = parseColorChannel(split.values[0]!, 255)
    const g = parseColorChannel(split.values[1]!, 255)
    const b = parseColorChannel(split.values[2]!, 255)
    if (r === null || g === null || b === null) {
      return null
    }
    return { r, g, b, a }
  }

  const hue = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:deg)?$/.test(split.values[0]!)
    ? parseFloat(split.values[0]!)
    : null
  const s = parseColorChannel(split.values[1]!, 100)
  const l = parseColorChannel(split.values[2]!, 100)
  if (
    hue === null ||
    s === null ||
    l === null ||
    !split.values[1]!.endsWith('%') ||
    !split.values[2]!.endsWith('%')
  ) {
    return null
  }
  const [r, g, b] = hslToRgb(hue, s / 100, l / 100)
  return { r, g, b, a }
}

function formatColorCss(color: RgbaColor): string {
  const hex2 = (value: number): string =>
    Math.round(clamp(value, 0, 255))
      .toString(16)
      .padStart(2, '0')
  const r = Math.round(clamp(color.r, 0, 255))
  const g = Math.round(clamp(color.g, 0, 255))
  const b = Math.round(clamp(color.b, 0, 255))
  if (color.a >= 1) {
    return `#${hex2(r)}${hex2(g)}${hex2(b)}`
  }
  const alpha = Math.round(clamp(color.a, 0, 1) * 1000) / 1000
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function isValidSketchDimension(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_SKETCH_SIZE &&
    value <= MAX_SKETCH_SIZE
  )
}

/** Validates untrusted SketchData JSON before rendering or returning to renderer. */
export function validateSketchData(value: unknown): SketchData {
  const fail = (): never => {
    throw new Error('Invalid or oversized sketch data.')
  }

  if (typeof value !== 'object' || value === null) {
    return fail()
  }

  const model = value as Partial<SketchData>
  if (
    model.version !== 1 ||
    !isValidSketchDimension(model.width) ||
    !isValidSketchDimension(model.height) ||
    !Array.isArray(model.marks) ||
    model.marks.length > 10_000
  ) {
    return fail()
  }

  let totalPoints = 0
  const marks: SketchMark[] = model.marks.map((mark) => {
    if (
      typeof mark !== 'object' ||
      mark === null ||
      (mark.kind !== 'brush' &&
        mark.kind !== 'rectangle' &&
        mark.kind !== 'circle' &&
        mark.kind !== 'arrow') ||
      !Number.isInteger(mark.width) ||
      mark.width < 1 ||
      mark.width > 32 ||
      !Array.isArray(mark.points) ||
      mark.points.length === 0 ||
      (mark.kind !== 'brush' && mark.points.length !== 2)
    ) {
      return fail()
    }

    totalPoints += mark.points.length
    if (totalPoints > 100_000) {
      return fail()
    }

    const points: SketchPoint[] = mark.points.map((pt) => {
      if (
        !Array.isArray(pt) ||
        pt.length !== 2 ||
        typeof pt[0] !== 'number' ||
        typeof pt[1] !== 'number' ||
        !Number.isFinite(pt[0]) ||
        !Number.isFinite(pt[1]) ||
        pt[0] < 0 ||
        pt[0] > MAX_SKETCH_SIZE ||
        pt[1] < 0 ||
        pt[1] > MAX_SKETCH_SIZE
      ) {
        return fail()
      }
      return [pt[0], pt[1]]
    })

    return { kind: mark.kind, width: mark.width, points }
  })

  return {
    version: 1,
    width: model.width,
    height: model.height,
    marks
  }
}

function arrowHead(
  [x, y]: SketchPoint,
  [endX, endY]: SketchPoint,
  width: number
): [SketchPoint, SketchPoint] {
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

function renderMarkSvg(mark: SketchMark): string {
  const [x, y] = mark.points[0]!
  const [endX, endY] = mark.points[mark.points.length - 1]!

  if (mark.kind === 'rectangle') {
    const rx = Math.min(x, endX)
    const ry = Math.min(y, endY)
    const width = Math.abs(endX - x)
    const height = Math.abs(endY - y)
    return `<rect x="${rx}" y="${ry}" width="${width}" height="${height}" stroke-width="${mark.width}"/>`
  }

  if (mark.kind === 'circle') {
    const cx = (x + endX) / 2
    const cy = (y + endY) / 2
    const r = Math.hypot(endX - x, endY - y) / 2
    return `<circle cx="${cx}" cy="${cy}" r="${r}" stroke-width="${mark.width}"/>`
  }

  if (mark.kind === 'arrow') {
    const [left, right] = arrowHead(mark.points[0]!, mark.points[1]!, mark.width)
    const d = `M${x},${y} L${endX},${endY} M${left[0]},${left[1]} L${endX},${endY} ${right[0]},${right[1]}`
    return `<path d="${d}" stroke-width="${mark.width}"/>`
  }

  const pts = mark.points.length === 1 ? [mark.points[0]!, mark.points[0]!] : mark.points
  const d = `M${pts.map(([px, py]) => `${px},${py}`).join(' L')}`
  return `<path d="${d}" stroke-width="${mark.width}"/>`
}

/**
 * Generates a self-contained SVG string matching opencourse-notebook's sketch format
 * with `<metadata id="piframe-sketch">...</metadata>`.
 */
export function renderSketchSvg(data: SketchData, colors: SketchColors): string {
  const validated = validateSketchData(data)
  const background = parseColor(colors.background)
  const brush = parseColor(colors.brush)
  if (background === null || brush === null) {
    throw new Error('Invalid sketch colors.')
  }

  const marksMarkup = validated.marks.map(renderMarkSvg).join('')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${validated.width}" height="${validated.height}" viewBox="0 0 ${validated.width} ${validated.height}">` +
    `<metadata id="piframe-sketch">${JSON.stringify(validated)}</metadata>` +
    `<rect width="100%" height="100%" fill="${formatColorCss(background)}"/>` +
    `<g fill="none" stroke="${formatColorCss(brush)}" stroke-linecap="round" stroke-linejoin="round">${marksMarkup}</g>` +
    `</svg>`
  )
}

/**
 * Extracts and validates `SketchData` from an SVG containing `<metadata id="piframe-sketch">`
 * (or legacy `<metadata id="opencourse-sketch">` for compatibility).
 */
export function decodeSketchSvg(svg: string): SketchData {
  const match =
    /<metadata id="(?:piframe-sketch|opencourse-sketch)">([^<]*)<\/metadata>/.exec(svg)
  if (!match || match[1] === undefined) {
    throw new Error('Missing sketch metadata in SVG.')
  }
  const parsed: unknown = JSON.parse(match[1])
  return validateSketchData(parsed)
}

function sniffImageExtension(bytes: Uint8Array): string | null {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'png'
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpg'
  }
  if (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return 'gif'
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp'
  }
  return null
}

/**
 * Saves raw image bytes atomically into `<vault>/<assetsDir>/<uuid>.(png|jpg|webp|gif)`
 * (validating size <= 20 MiB) and returns the vault-relative POSIX path.
 */
export function saveVaultImage(
  vaultPath: string,
  assetsDir: string,
  bytes: Uint8Array,
  mimeType?: string
): string {
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('Image payload must be a Uint8Array.')
  }
  if (bytes.byteLength === 0) {
    throw new Error('Image payload must not be empty.')
  }
  if (bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new Error(`Image exceeds maximum size of ${MAX_IMAGE_BYTES} bytes.`)
  }

  let ext: string | undefined
  if (mimeType !== undefined && mimeType.trim().length > 0) {
    const normalizedMime = mimeType.split(';')[0]!.trim().toLowerCase()
    ext = EXT_BY_IMAGE_MIME[normalizedMime]
    if (ext === undefined) {
      throw new Error(`Unsupported image MIME type: ${mimeType}`)
    }
  } else {
    ext = sniffImageExtension(bytes) ?? 'png'
  }

  const normalizedAssetsDir = normalizeAssetsDir(assetsDir)
  const assetsDirAbs = resolveVaultPath(vaultPath, normalizedAssetsDir)
  mkdirSync(assetsDirAbs, { recursive: true })

  const relAssetPath = `${normalizedAssetsDir}/${randomUUID()}.${ext}`
  const targetAbs = resolveVaultPath(vaultPath, relAssetPath)
  atomicWriteBytes(targetAbs, bytes)
  return relAssetPath
}

/** Reads and decodes a sketch SVG file inside the vault. */
export function readVaultSketch(vaultPath: string, relAssetPath: string): SketchData {
  const normalized = normalizeRelPath(relAssetPath)
  const absPath = resolveVaultPath(vaultPath, normalized, { mustExist: true })
  const stat = lstatSync(absPath)
  const effectiveStat = stat.isSymbolicLink() ? statSync(absPath) : stat
  if (!effectiveStat.isFile() || effectiveStat.size > MAX_SKETCH_BYTES) {
    throw new VaultPathError('EINVAL', `Invalid or oversized sketch file: ${normalized}`)
  }
  const svg = readFileSync(absPath, 'utf8')
  return decodeSketchSvg(svg)
}

const STAGED_SKETCH_FILENAME_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.sketch\.svg$/i

function pathExists(absPath: string): boolean {
  try {
    lstatSync(absPath)
    return true
  } catch {
    return false
  }
}

/**
 * Serializes `SketchData` into a self-contained SVG and writes an immutable
 * `<uuid>.sketch.svg` atomically inside `assetsDir`, returning the vault-relative path.
 * When `relAssetPath` is a valid non-existent `<assetsDir>/<uuid>.sketch.svg` staged by the
 * renderer, writes directly to that path so the document does not need to be rewritten on save.
 */
export function saveVaultSketch(
  vaultPath: string,
  assetsDir: string,
  relAssetPath: string,
  data: SketchData,
  colors: SketchColors
): string {
  let normalizedRequested: string | null = null
  if (relAssetPath.trim().length > 0) {
    // Reject path traversal if caller passed an existing or staged sketch reference.
    normalizedRequested = normalizeRelPath(relAssetPath)
    if (isInsidePiframeDir(normalizedRequested)) {
      throw new VaultPathError('EACCES', `Invalid sketch path: ${relAssetPath}`)
    }
  }

  const svg = renderSketchSvg(data, colors)
  if (Buffer.byteLength(svg, 'utf8') > MAX_SKETCH_BYTES) {
    throw new Error('Serialized sketch exceeds maximum allowed size.')
  }

  const normalizedAssetsDir = normalizeAssetsDir(assetsDir)
  const assetsDirAbs = resolveVaultPath(vaultPath, normalizedAssetsDir)
  mkdirSync(assetsDirAbs, { recursive: true })

  let targetRelPath: string | null = null
  const assetsPrefix = `${normalizedAssetsDir}/`
  if (normalizedRequested !== null && normalizedRequested.startsWith(assetsPrefix)) {
    const fileName = normalizedRequested.slice(assetsPrefix.length)
    if (STAGED_SKETCH_FILENAME_RE.test(fileName)) {
      const candidateAbs = resolveVaultPath(vaultPath, normalizedRequested)
      if (!pathExists(candidateAbs)) {
        targetRelPath = normalizedRequested
      }
    }
  }

  if (targetRelPath === null) {
    targetRelPath = `${normalizedAssetsDir}/${randomUUID()}.sketch.svg`
  }

  const targetAbs = resolveVaultPath(vaultPath, targetRelPath)
  atomicWriteBytes(targetAbs, svg)
  return targetRelPath
}

const MARKDOWN_LINK_RE = /\[[^\]]*\]\(([^)\n]+)\)/g
const HTML_SRC_RE = /\bsrc\s*=\s*["']([^"']+)["']/gi

function collectAllMarkdownAssetReferences(
  markdown: string,
  noteRelPath: string,
  normalizedAssetsDir: string
): Set<string> {
  const refs = extractReferencedAssetsFromMarkdown(markdown, noteRelPath, normalizedAssetsDir)
  const assetsPrefix = `${normalizedAssetsDir}/`
  const noteDir = path.posix.dirname(noteRelPath)

  const tryAddTarget = (rawTarget: string): void => {
    const trimmed = rawTarget.trim()
    if (trimmed.length === 0) {
      return
    }
    const token = trimmed.startsWith('<')
      ? trimmed.slice(1, trimmed.indexOf('>'))
      : (trimmed.split(/\s+/)[0] ?? '')

    if (token.startsWith('piframe-asset://')) {
      const parsed = fromAssetUrl(token)
      if (parsed !== null && parsed.startsWith(assetsPrefix)) {
        refs.add(parsed)
      }
      return
    }

    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(token)) {
      return
    }

    const clean = (token.split('#')[0] ?? '').split('?')[0] ?? ''
    if (clean.length === 0) {
      return
    }

    let decoded: string
    try {
      decoded = decodeURIComponent(clean)
    } catch {
      decoded = clean
    }

    const posixTarget = decoded.replaceAll('\\', '/')

    const fromNote = path.posix
      .normalize(noteDir === '.' ? posixTarget : path.posix.join(noteDir, posixTarget))
      .replace(/^\.\//, '')
    if (!fromNote.startsWith('..') && fromNote.startsWith(assetsPrefix)) {
      try {
        refs.add(normalizeRelPath(fromNote))
        return
      } catch {
        // Fall through.
      }
    }

    const vaultRel = posixTarget.replace(/^\.\//, '')
    if (!vaultRel.startsWith('..') && vaultRel.startsWith(assetsPrefix)) {
      try {
        refs.add(normalizeRelPath(vaultRel))
      } catch {
        // Ignore malformed targets.
      }
    }
  }

  MARKDOWN_LINK_RE.lastIndex = 0
  let linkMatch: RegExpExecArray | null = MARKDOWN_LINK_RE.exec(markdown)
  while (linkMatch !== null) {
    if (linkMatch[1] !== undefined) {
      tryAddTarget(linkMatch[1])
    }
    linkMatch = MARKDOWN_LINK_RE.exec(markdown)
  }

  HTML_SRC_RE.lastIndex = 0
  let srcMatch: RegExpExecArray | null = HTML_SRC_RE.exec(markdown)
  while (srcMatch !== null) {
    if (srcMatch[1] !== undefined) {
      tryAddTarget(srcMatch[1])
    }
    srcMatch = HTML_SRC_RE.exec(markdown)
  }

  return refs
}

function scanAllVaultMarkdownReferences(
  realRoot: string,
  dirAbs: string,
  parentRel: string,
  normalizedAssetsDir: string,
  referenced: Set<string>
): void {
  let entries
  try {
    entries = readdirSync(dirAbs, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    if (entry.name === '.piframe' || entry.name === '.git' || entry.name === '.DS_Store') {
      continue
    }
    const relPath = parentRel.length > 0 ? `${parentRel}/${entry.name}` : entry.name
    if (isInsidePiframeDir(relPath)) {
      continue
    }

    const absPath = path.join(dirAbs, entry.name)
    if (isSymlinkEscapingVault(realRoot, absPath)) {
      continue
    }

    let stat
    try {
      stat = statSync(absPath)
    } catch {
      continue
    }

    if (stat.isDirectory()) {
      scanAllVaultMarkdownReferences(realRoot, absPath, relPath, normalizedAssetsDir, referenced)
    } else if (
      stat.isFile() &&
      stat.size <= MAX_MARKDOWN_SCAN_BYTES &&
      (entry.name.toLowerCase().endsWith('.md') || entry.name.toLowerCase().endsWith('.markdown'))
    ) {
      try {
        const content = readFileSync(absPath, 'utf8')
        const fileRefs = collectAllMarkdownAssetReferences(content, relPath, normalizedAssetsDir)
        for (const ref of fileRefs) {
          referenced.add(ref)
        }
      } catch {
        // Ignore unreadable markdown files during pruning.
      }
    }
  }
}

export interface PruneOrphansOptions {
  graceMs?: number
  nowMs?: number
}

/**
 * Scans all `.md` files in the vault for references to files in `assetsDir` and deletes
 * unreferenced asset files older than `graceMs` (default 24 hours).
 */
export function pruneVaultOrphanAssets(
  vaultPath: string,
  assetsDir: string,
  options?: PruneOrphansOptions
): { removedCount: number } {
  const normalizedAssetsDir = normalizeAssetsDir(assetsDir)
  const realRoot = getRealVaultRoot(vaultPath)
  const assetsDirAbs = resolveVaultPath(vaultPath, normalizedAssetsDir)

  if (!existsSync(assetsDirAbs)) {
    return { removedCount: 0 }
  }
  const assetsStat = lstatSync(assetsDirAbs)
  if (!assetsStat.isDirectory()) {
    return { removedCount: 0 }
  }

  const referenced = new Set<string>()
  scanAllVaultMarkdownReferences(realRoot, realRoot, '', normalizedAssetsDir, referenced)

  const graceMs = options?.graceMs ?? ORPHAN_GRACE_MS
  const nowMs = options?.nowMs ?? Date.now()
  let removedCount = 0

  const pruneDir = (dirAbs: string, relPrefix: string): void => {
    let entries
    try {
      entries = readdirSync(dirAbs, { withFileTypes: true })
    } catch {
      return
    }

    for (const entry of entries) {
      const childAbs = path.join(dirAbs, entry.name)
      const childRel = `${relPrefix}/${entry.name}`
      if (isSymlinkEscapingVault(realRoot, childAbs)) {
        continue
      }

      let childStat
      try {
        childStat = lstatSync(childAbs)
      } catch {
        continue
      }

      if (childStat.isSymbolicLink()) {
        continue
      }

      if (childStat.isDirectory()) {
        pruneDir(childAbs, childRel)
        continue
      }

      if (!childStat.isFile()) {
        continue
      }

      if (referenced.has(childRel)) {
        continue
      }

      if (nowMs - childStat.mtimeMs < graceMs) {
        continue
      }

      try {
        unlinkSync(childAbs)
        removedCount += 1
      } catch {
        // Ignore concurrent deletion errors.
      }
    }
  }

  pruneDir(assetsDirAbs, normalizedAssetsDir)
  return { removedCount }
}
