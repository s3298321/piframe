/**
 * OOXML `.docx` reader: parses WordprocessingML using our zero-dependency native
 * ZIP + XML layer (`./ooxml`) into sanitized TipTap-compatible HTML, page margins,
 * and structured format warnings.
 * Also provides the strict HTML allowlist sanitizer and lightweight HTML AST parser
 * shared by `docx-writer.ts` and `extract-text.ts`.
 */

import type { DocumentPageMargins, OfficeFormatWarning } from '../../../shared/types'
import {
  childElements,
  findChild,
  findChildren,
  findDescendant,
  getAttr,
  getText,
  parseXml,
  type XmlElement,
  ZipArchive
} from './ooxml'

export const MAX_EMBEDDED_IMAGE_BYTES = 10 * 1024 * 1024

export interface DocxReadResult {
  html: string
  pageMargins?: DocumentPageMargins
  warnings: OfficeFormatWarning[]
}

export interface HtmlTextNode {
  kind: 'text'
  text: string
}

export interface HtmlElementNode {
  kind: 'element'
  tag: string
  attrs: Record<string, string>
  children: HtmlNode[]
}

export type HtmlNode = HtmlTextNode | HtmlElementNode

// --- OOXML XML helpers ---

function isOnOffEnabled(el: XmlElement | undefined): boolean | undefined {
  if (el === undefined) {
    return undefined
  }
  const val = getAttr(el, 'w:val')
  if (val === undefined) {
    return true
  }
  const lower = val.toLowerCase()
  return lower !== '0' && lower !== 'false' && lower !== 'off' && lower !== 'none'
}

// --- Styles, numbering, relationships ---

interface RunStyleInfo {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  subscript?: boolean
  superscript?: boolean
  color?: string
  highlight?: string
  code?: boolean
}

interface RawStyleDef {
  styleId: string
  type: string
  name?: string
  basedOn?: string
  outlineLvl?: number
  alignment?: 'left' | 'center' | 'right' | 'justify'
  numId?: string
  ilvl?: number
  runStyle: RunStyleInfo
}

interface ResolvedParagraphStyle {
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6
  isQuote: boolean
  isListParagraph: boolean
  alignment?: 'left' | 'center' | 'right' | 'justify'
  numId?: string
  ilvl?: number
  runStyle: RunStyleInfo
}

interface RelEntry {
  id: string
  target: string
  targetMode?: string
  type?: string
}

type ListKind = 'ul' | 'ol'

interface NumberingMap {
  /** abstractNumId -> (ilvl -> ListKind) */
  abstractLevels: Map<string, Map<number, ListKind>>
  /** numId -> abstractNumId */
  numToAbstract: Map<string, string>
  /** numId -> (ilvl -> ListKind override) */
  numOverrides: Map<string, Map<number, ListKind>>
}

const WORD_HIGHLIGHT_HEX: Record<string, string> = {
  yellow: '#ffff00',
  green: '#00ff00',
  cyan: '#00ffff',
  magenta: '#ff00ff',
  blue: '#0000ff',
  red: '#ff0000',
  darkblue: '#000080',
  darkcyan: '#008080',
  darkgreen: '#008000',
  darkmagenta: '#800080',
  darkred: '#800000',
  darkyellow: '#808000',
  darkgray: '#808080',
  lightgray: '#d3d3d3',
  black: '#000000',
  white: '#ffffff'
}

const MONOSPACE_FONT_PATTERNS = [
  'courier',
  'consolas',
  'menlo',
  'monaco',
  'monospace',
  'dejavu sans mono',
  'liberation mono',
  'fira code',
  'jetbrains mono',
  'sf mono',
  'lucida console'
]

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp'
}

function isMonospaceFont(fontName: string | undefined): boolean {
  if (fontName === undefined) {
    return false
  }
  const lower = fontName.toLowerCase()
  return MONOSPACE_FONT_PATTERNS.some((pat) => lower.includes(pat))
}

function normalizeWordHexColor(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined
  }
  const trimmed = raw.trim().replace(/^#/, '')
  if (trimmed.toLowerCase() === 'auto' || trimmed.length === 0) {
    return undefined
  }
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) {
    return `#${trimmed.toLowerCase()}`
  }
  if (/^[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [r, g, b] = trimmed.toLowerCase().split('')
    return `#${r}${r}${g}${g}${b}${b}`
  }
  return undefined
}

function mapWordHighlight(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined
  }
  const lower = raw.trim().toLowerCase()
  if (lower === 'none' || lower.length === 0) {
    return undefined
  }
  return WORD_HIGHLIGHT_HEX[lower]
}

function mapWordAlignment(raw: string | undefined): 'left' | 'center' | 'right' | 'justify' | undefined {
  if (raw === undefined) {
    return undefined
  }
  const lower = raw.trim().toLowerCase()
  if (lower === 'left' || lower === 'start') {
    return 'left'
  }
  if (lower === 'center') {
    return 'center'
  }
  if (lower === 'right' || lower === 'end') {
    return 'right'
  }
  if (lower === 'both' || lower === 'distribute' || lower === 'justify') {
    return 'justify'
  }
  return undefined
}

function extractRunStyle(rPr: XmlElement | undefined): RunStyleInfo {
  if (rPr === undefined) {
    return {}
  }
  const info: RunStyleInfo = {}

  const bold = isOnOffEnabled(findChild(rPr, 'w:b'))
  if (bold !== undefined) {
    info.bold = bold
  }
  const italic = isOnOffEnabled(findChild(rPr, 'w:i'))
  if (italic !== undefined) {
    info.italic = italic
  }
  const uEl = findChild(rPr, 'w:u')
  if (uEl !== undefined) {
    const uVal = getAttr(uEl, 'w:val')?.toLowerCase()
    info.underline = uVal !== 'none'
  }
  const strike =
    isOnOffEnabled(findChild(rPr, 'w:strike')) ?? isOnOffEnabled(findChild(rPr, 'w:dstrike'))
  if (strike !== undefined) {
    info.strike = strike
  }

  const vertAlignEl = findChild(rPr, 'w:vertAlign')
  if (vertAlignEl !== undefined) {
    const vVal = getAttr(vertAlignEl, 'w:val')?.toLowerCase()
    if (vVal === 'subscript') {
      info.subscript = true
    } else if (vVal === 'superscript') {
      info.superscript = true
    }
  }

  const colorEl = findChild(rPr, 'w:color')
  if (colorEl !== undefined) {
    const hex = normalizeWordHexColor(getAttr(colorEl, 'w:val'))
    if (hex !== undefined) {
      info.color = hex
    }
  }

  const highlightEl = findChild(rPr, 'w:highlight')
  if (highlightEl !== undefined) {
    const hi = mapWordHighlight(getAttr(highlightEl, 'w:val'))
    if (hi !== undefined) {
      info.highlight = hi
    }
  }

  if (info.highlight === undefined) {
    const shdEl = findChild(rPr, 'w:shd')
    if (shdEl !== undefined) {
      const fillHex = normalizeWordHexColor(getAttr(shdEl, 'w:fill'))
      if (fillHex !== undefined && fillHex !== '#ffffff') {
        info.highlight = fillHex
      }
    }
  }

  const rFontsEl = findChild(rPr, 'w:rFonts')
  if (rFontsEl !== undefined) {
    const fontName =
      getAttr(rFontsEl, 'w:ascii') ?? getAttr(rFontsEl, 'w:hAnsi') ?? getAttr(rFontsEl, 'w:cs')
    if (isMonospaceFont(fontName)) {
      info.code = true
    }
  }

  const rStyleEl = findChild(rPr, 'w:rStyle')
  if (rStyleEl !== undefined) {
    const styleVal = getAttr(rStyleEl, 'w:val')?.toLowerCase()
    if (styleVal !== undefined && (styleVal.includes('code') || styleVal.includes('mono'))) {
      info.code = true
    }
  }

  return info
}

function mergeRunStyles(base: RunStyleInfo, override: RunStyleInfo): RunStyleInfo {
  return {
    bold: override.bold ?? base.bold,
    italic: override.italic ?? base.italic,
    underline: override.underline ?? base.underline,
    strike: override.strike ?? base.strike,
    subscript: override.subscript ?? base.subscript,
    superscript: override.superscript ?? base.superscript,
    color: override.color ?? base.color,
    highlight: override.highlight ?? base.highlight,
    code: override.code ?? base.code
  }
}

function parseStylesXml(xml: string | null): Map<string, RawStyleDef> {
  const styles = new Map<string, RawStyleDef>()
  if (xml === null || xml.trim().length === 0) {
    return styles
  }

  const stylesNode = parseXml(xml)
  if (stylesNode.name !== 'w:styles') {
    return styles
  }

  for (const styleNode of findChildren(stylesNode, 'w:style')) {
    const styleId = getAttr(styleNode, 'w:styleId')
    if (styleId === undefined || styleId.length === 0) {
      continue
    }
    const type = getAttr(styleNode, 'w:type') ?? 'paragraph'

    const nameEl = findChild(styleNode, 'w:name')
    const basedOnEl = findChild(styleNode, 'w:basedOn')
    const pPr = findChild(styleNode, 'w:pPr')
    const rPr = findChild(styleNode, 'w:rPr')

    let outlineLvl: number | undefined
    let alignment: 'left' | 'center' | 'right' | 'justify' | undefined
    let numId: string | undefined
    let ilvl: number | undefined

    if (pPr !== undefined) {
      const outlineEl = findChild(pPr, 'w:outlineLvl')
      if (outlineEl !== undefined) {
        const parsed = Number.parseInt(getAttr(outlineEl, 'w:val') ?? '', 10)
        if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 5) {
          outlineLvl = parsed
        }
      }
      const jcEl = findChild(pPr, 'w:jc')
      if (jcEl !== undefined) {
        alignment = mapWordAlignment(getAttr(jcEl, 'w:val'))
      }
      const numPr = findChild(pPr, 'w:numPr')
      if (numPr !== undefined) {
        const numIdEl = findChild(numPr, 'w:numId')
        const ilvlEl = findChild(numPr, 'w:ilvl')
        numId = getAttr(numIdEl, 'w:val')
        if (ilvlEl !== undefined) {
          const parsedIlvl = Number.parseInt(getAttr(ilvlEl, 'w:val') ?? '', 10)
          if (Number.isInteger(parsedIlvl) && parsedIlvl >= 0) {
            ilvl = parsedIlvl
          }
        }
      }
    }

    styles.set(styleId, {
      styleId,
      type,
      name: getAttr(nameEl, 'w:val'),
      basedOn: getAttr(basedOnEl, 'w:val'),
      outlineLvl,
      alignment,
      numId,
      ilvl,
      runStyle: extractRunStyle(rPr)
    })
  }

  return styles
}

function classifyHeadingFromName(idOrName: string): 1 | 2 | 3 | 4 | 5 | 6 | undefined {
  const normalized = idOrName.trim().toLowerCase().replaceAll(' ', '')
  if (normalized === 'heading1' || normalized === 'title') {
    return 1
  }
  if (normalized === 'heading2' || normalized === 'subtitle') {
    return 2
  }
  if (normalized === 'heading3') {
    return 3
  }
  if (normalized === 'heading4') {
    return 4
  }
  if (normalized === 'heading5') {
    return 5
  }
  if (normalized === 'heading6') {
    return 6
  }
  return undefined
}

function resolveParagraphStyle(
  styleId: string | undefined,
  styles: Map<string, RawStyleDef>
): ResolvedParagraphStyle {
  if (styleId === undefined) {
    return { isQuote: false, isListParagraph: false, runStyle: {} }
  }

  // Collect inheritance chain from root ancestor down to target style.
  const chain: RawStyleDef[] = []
  const visited = new Set<string>()
  let cursor: string | undefined = styleId
  while (cursor !== undefined && !visited.has(cursor)) {
    visited.add(cursor)
    const def = styles.get(cursor)
    if (def === undefined) {
      break
    }
    chain.push(def)
    cursor = def.basedOn
  }
  chain.reverse()

  let headingLevel: 1 | 2 | 3 | 4 | 5 | 6 | undefined
  let isQuote = false
  let isListParagraph = false
  let alignment: 'left' | 'center' | 'right' | 'justify' | undefined
  let numId: string | undefined
  let ilvl: number | undefined
  let runStyle: RunStyleInfo = {}

  // Also check raw styleId directly in case word/styles.xml omits built-in definitions.
  const directHeading = classifyHeadingFromName(styleId)
  if (directHeading !== undefined) {
    headingLevel = directHeading
  }
  const lowerStyleId = styleId.toLowerCase()
  if (lowerStyleId === 'quote' || lowerStyleId === 'intensequote' || lowerStyleId === 'blockquote') {
    isQuote = true
  }
  if (lowerStyleId === 'listparagraph') {
    isListParagraph = true
  }

  for (const def of chain) {
    const byId = classifyHeadingFromName(def.styleId)
    const byName = def.name !== undefined ? classifyHeadingFromName(def.name) : undefined
    if (byId !== undefined) {
      headingLevel = byId
    } else if (byName !== undefined) {
      headingLevel = byName
    } else if (def.outlineLvl !== undefined && def.outlineLvl >= 0 && def.outlineLvl <= 5) {
      headingLevel = (def.outlineLvl + 1) as 1 | 2 | 3 | 4 | 5 | 6
    }

    const defKey = (def.name ?? def.styleId).toLowerCase().replaceAll(' ', '')
    if (defKey === 'quote' || defKey === 'intensequote' || defKey === 'blockquote') {
      isQuote = true
    }
    if (defKey === 'listparagraph') {
      isListParagraph = true
    }
    if (def.alignment !== undefined) {
      alignment = def.alignment
    }
    if (def.numId !== undefined) {
      numId = def.numId
    }
    if (def.ilvl !== undefined) {
      ilvl = def.ilvl
    }
    runStyle = mergeRunStyles(runStyle, def.runStyle)
  }

  return {
    headingLevel,
    isQuote,
    isListParagraph,
    alignment,
    numId,
    ilvl,
    runStyle
  }
}

function classifyNumFmt(numFmt: string | undefined): ListKind {
  if (numFmt === undefined) {
    return 'ul'
  }
  const lower = numFmt.toLowerCase()
  if (lower === 'bullet' || lower === 'none') {
    return 'ul'
  }
  return 'ol'
}

function parseNumberingXml(xml: string | null): NumberingMap {
  const abstractLevels = new Map<string, Map<number, ListKind>>()
  const numToAbstract = new Map<string, string>()
  const numOverrides = new Map<string, Map<number, ListKind>>()

  if (xml === null || xml.trim().length === 0) {
    return { abstractLevels, numToAbstract, numOverrides }
  }

  const numberingNode = parseXml(xml)
  if (numberingNode.name !== 'w:numbering') {
    return { abstractLevels, numToAbstract, numOverrides }
  }

  for (const absNode of findChildren(numberingNode, 'w:abstractNum')) {
    const absId = getAttr(absNode, 'w:abstractNumId')
    if (absId === undefined) {
      continue
    }
    const levelMap = new Map<number, ListKind>()
    for (const lvlNode of findChildren(absNode, 'w:lvl')) {
      const ilvl = Number.parseInt(getAttr(lvlNode, 'w:ilvl') ?? '0', 10)
      const numFmtEl = findChild(lvlNode, 'w:numFmt')
      const fmt = getAttr(numFmtEl, 'w:val')
      levelMap.set(Number.isInteger(ilvl) && ilvl >= 0 ? ilvl : 0, classifyNumFmt(fmt))
    }
    abstractLevels.set(absId, levelMap)
  }

  for (const numNode of findChildren(numberingNode, 'w:num')) {
    const numId = getAttr(numNode, 'w:numId')
    if (numId === undefined) {
      continue
    }
    const absRef = findChild(numNode, 'w:abstractNumId')
    const absId = getAttr(absRef, 'w:val')
    if (absId !== undefined) {
      numToAbstract.set(numId, absId)
    }

    for (const overrideNode of findChildren(numNode, 'w:lvlOverride')) {
      const ilvl = Number.parseInt(getAttr(overrideNode, 'w:ilvl') ?? '0', 10)
      const lvlNode = findChild(overrideNode, 'w:lvl')
      if (lvlNode !== undefined) {
        const numFmtEl = findChild(lvlNode, 'w:numFmt')
        const fmt = getAttr(numFmtEl, 'w:val')
        let overrides = numOverrides.get(numId)
        if (overrides === undefined) {
          overrides = new Map<number, ListKind>()
          numOverrides.set(numId, overrides)
        }
        overrides.set(Number.isInteger(ilvl) && ilvl >= 0 ? ilvl : 0, classifyNumFmt(fmt))
      }
    }
  }

  return { abstractLevels, numToAbstract, numOverrides }
}

function resolveListKind(numbering: NumberingMap, numId: string, ilvl: number): ListKind {
  const override = numbering.numOverrides.get(numId)?.get(ilvl)
  if (override !== undefined) {
    return override
  }
  const absId = numbering.numToAbstract.get(numId)
  if (absId !== undefined) {
    const absMap = numbering.abstractLevels.get(absId)
    const exact = absMap?.get(ilvl)
    if (exact !== undefined) {
      return exact
    }
    const zero = absMap?.get(0)
    if (zero !== undefined) {
      return zero
    }
  }
  return 'ul'
}

function parseRelsXml(xml: string | null): Map<string, RelEntry> {
  const rels = new Map<string, RelEntry>()
  if (xml === null || xml.trim().length === 0) {
    return rels
  }
  const relsNode = parseXml(xml)
  if (relsNode.name !== 'Relationships') {
    return rels
  }
  for (const relNode of findChildren(relsNode, 'Relationship')) {
    const id = getAttr(relNode, 'Id')
    const target = getAttr(relNode, 'Target')
    if (id !== undefined && target !== undefined) {
      rels.set(id, {
        id,
        target,
        targetMode: getAttr(relNode, 'TargetMode'),
        type: getAttr(relNode, 'Type')
      })
    }
  }
  return rels
}

function resolveMediaZipPath(target: string): string | null {
  if (target.includes('\0')) {
    return null
  }
  const normalized = target.replaceAll('\\', '/').replace(/^\/+/, '')
  const joined = normalized.startsWith('word/') ? normalized : `word/${normalized}`
  const segments: string[] = []
  for (const seg of joined.split('/')) {
    if (seg === '' || seg === '.') {
      continue
    }
    if (seg === '..') {
      if (segments.length === 0) {
        return null
      }
      segments.pop()
      continue
    }
    segments.push(seg)
  }
  if (segments.length === 0 || /^[A-Za-z]:/.test(segments[0]!)) {
    return null
  }
  return segments.join('/')
}

function isSafeLinkHref(rawHref: string): boolean {
  const trimmed = rawHref.trim()
  if (trimmed.length === 0) {
    return false
  }
  if (trimmed.startsWith('#')) {
    return true
  }
  // Strip control characters and whitespace when checking scheme to defeat obfuscated `java\tscript:`.
  const schemeProbe = trimmed.replace(/[\u0000-\u0020]+/g, '').toLowerCase()
  if (
    schemeProbe.startsWith('javascript:') ||
    schemeProbe.startsWith('vbscript:') ||
    schemeProbe.startsWith('data:') ||
    schemeProbe.startsWith('file:')
  ) {
    return false
  }
  const colonIdx = schemeProbe.indexOf(':')
  if (colonIdx !== -1) {
    const scheme = schemeProbe.slice(0, colonIdx)
    return scheme === 'http' || scheme === 'https' || scheme === 'mailto'
  }
  return true
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function escapeAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

// --- Docx rendering context ---

interface DocxRenderContext {
  zip: ZipArchive
  styles: Map<string, RawStyleDef>
  numbering: NumberingMap
  rels: Map<string, RelEntry>
  imageDataCache: Map<string, string | null>
  warningsByCode: Map<string, OfficeFormatWarning>
}

function addWarning(ctx: DocxRenderContext, code: string, message: string): void {
  if (!ctx.warningsByCode.has(code)) {
    ctx.warningsByCode.set(code, { code, message })
  }
}

function resolveImageDataUri(ctx: DocxRenderContext, relId: string): string | null {
  if (ctx.imageDataCache.has(relId)) {
    return ctx.imageDataCache.get(relId) ?? null
  }
  const rel = ctx.rels.get(relId)
  if (rel === undefined || rel.targetMode === 'External') {
    ctx.imageDataCache.set(relId, null)
    return null
  }

  const zipPath = resolveMediaZipPath(rel.target)
  if (zipPath === null) {
    ctx.imageDataCache.set(relId, null)
    return null
  }

  const dotIdx = zipPath.lastIndexOf('.')
  const ext = dotIdx >= 0 ? zipPath.slice(dotIdx + 1).toLowerCase() : ''
  const mime = IMAGE_MIME_BY_EXT[ext]
  if (mime === undefined) {
    addWarning(
      ctx,
      'unsupported-image',
      `Document contains an unsupported embedded image format (.${ext || 'unknown'}) that was omitted.`
    )
    ctx.imageDataCache.set(relId, null)
    return null
  }

  const entryInfo = ctx.zip.getEntryInfo(zipPath)
  if (entryInfo === undefined) {
    ctx.imageDataCache.set(relId, null)
    return null
  }

  if (entryInfo.uncompressedSize > MAX_EMBEDDED_IMAGE_BYTES) {
    addWarning(
      ctx,
      'image-too-large',
      'Document contains an embedded image exceeding 10 MiB that was omitted.'
    )
    ctx.imageDataCache.set(relId, null)
    return null
  }

  const bytes = ctx.zip.readBuffer(zipPath)
  if (bytes === null) {
    ctx.imageDataCache.set(relId, null)
    return null
  }

  if (bytes.byteLength > MAX_EMBEDDED_IMAGE_BYTES) {
    addWarning(
      ctx,
      'image-too-large',
      'Document contains an embedded image exceeding 10 MiB that was omitted.'
    )
    ctx.imageDataCache.set(relId, null)
    return null
  }

  const uri = `data:${mime};base64,${bytes.toString('base64')}`
  ctx.imageDataCache.set(relId, uri)
  return uri
}

function renderDrawingOrPict(ctx: DocxRenderContext, node: XmlElement): string {
  if (findDescendant(node, 'w:txbxContent') !== undefined) {
    addWarning(
      ctx,
      'text-boxes',
      'Document contains text boxes that may not preserve layout.'
    )
  }

  const blip = findDescendant(node, 'a:blip')
  const imagedata = blip === undefined ? findDescendant(node, 'v:imagedata') : undefined
  const relId =
    blip !== undefined
      ? getAttr(blip, 'r:embed')
      : imagedata !== undefined
        ? getAttr(imagedata, 'r:id')
        : undefined

  if (relId === undefined) {
    return ''
  }

  const dataUri = resolveImageDataUri(ctx, relId)
  if (dataUri === null) {
    return ''
  }

  let widthAttr = ''
  let heightAttr = ''
  const extent = findDescendant(node, 'wp:extent')
  if (extent !== undefined) {
    const cx = Number.parseInt(getAttr(extent, 'cx') ?? '', 10)
    const cy = Number.parseInt(getAttr(extent, 'cy') ?? '', 10)
    if (Number.isFinite(cx) && cx > 0) {
      widthAttr = ` width="${Math.max(1, Math.round(cx / 9525))}"`
    }
    if (Number.isFinite(cy) && cy > 0) {
      heightAttr = ` height="${Math.max(1, Math.round(cy / 9525))}"`
    }
  }

  const docPr = findDescendant(node, 'wp:docPr')
  const alt = (getAttr(docPr, 'descr') ?? getAttr(docPr, 'name')) ?? ''
  const altAttr = alt.length > 0 ? ` alt="${escapeAttr(alt)}"` : ''

  return `<img src="${escapeAttr(dataUri)}"${widthAttr}${heightAttr}${altAttr}>`
}

function wrapWithInlineMarks(innerHtml: string, style: RunStyleInfo): string {
  if (innerHtml.length === 0) {
    return ''
  }
  let out = innerHtml
  if (style.code) {
    out = `<code>${out}</code>`
  }
  if (style.subscript) {
    out = `<sub>${out}</sub>`
  } else if (style.superscript) {
    out = `<sup>${out}</sup>`
  }
  if (style.strike) {
    out = `<s>${out}</s>`
  }
  if (style.underline) {
    out = `<u>${out}</u>`
  }
  if (style.italic) {
    out = `<em>${out}</em>`
  }
  if (style.bold) {
    out = `<strong>${out}</strong>`
  }
  if (style.color !== undefined) {
    out = `<span style="color: ${escapeAttr(style.color)}">${out}</span>`
  }
  if (style.highlight !== undefined) {
    out = `<mark data-color="${escapeAttr(style.highlight)}" style="background-color: ${escapeAttr(style.highlight)}">${out}</mark>`
  }
  return out
}

function renderRunNode(
  ctx: DocxRenderContext,
  runNode: XmlElement,
  inheritedStyle: RunStyleInfo
): string {
  const rPr = findChild(runNode, 'w:rPr')
  const effectiveStyle = mergeRunStyles(inheritedStyle, extractRunStyle(rPr))

  let textPart = ''
  let htmlOut = ''

  const flushText = (): void => {
    if (textPart.length > 0) {
      htmlOut += wrapWithInlineMarks(textPart, effectiveStyle)
      textPart = ''
    }
  }

  for (const child of childElements(runNode)) {
    const tag = child.name
    if (tag === 'w:t' || tag === 'w:delText') {
      textPart += escapeHtml(getText(child))
    } else if (tag === 'w:br' || tag === 'w:cr') {
      textPart += '<br>'
    } else if (tag === 'w:tab') {
      textPart += '    '
    } else if (tag === 'w:drawing' || tag === 'w:pict') {
      flushText()
      htmlOut += renderDrawingOrPict(ctx, child)
    }
  }

  flushText()
  return htmlOut
}

function renderInlineChildren(
  ctx: DocxRenderContext,
  container: XmlElement,
  inheritedStyle: RunStyleInfo
): string {
  let out = ''
  for (const child of childElements(container)) {
    const tag = child.name
    if (tag === 'w:r') {
      out += renderRunNode(ctx, child, inheritedStyle)
    } else if (tag === 'w:hyperlink') {
      const relId = getAttr(child, 'r:id')
      const anchor = getAttr(child, 'w:anchor')
      const inner = renderInlineChildren(ctx, child, inheritedStyle)
      const rel = relId !== undefined ? ctx.rels.get(relId) : undefined
      const href = rel !== undefined ? rel.target : anchor !== undefined ? `#${anchor}` : undefined
      if (href !== undefined && isSafeLinkHref(href)) {
        out += `<a href="${escapeAttr(href)}" rel="noopener noreferrer">${inner}</a>`
      } else {
        out += inner
      }
    } else if (tag === 'w:ins') {
      addWarning(
        ctx,
        'tracked-changes',
        'Document contains tracked changes (insertions/deletions).'
      )
      out += renderInlineChildren(ctx, child, inheritedStyle)
    } else if (tag === 'w:del') {
      addWarning(
        ctx,
        'tracked-changes',
        'Document contains tracked changes (insertions/deletions).'
      )
    } else if (tag === 'w:sdt') {
      const sdtContent = findChild(child, 'w:sdtContent')
      if (sdtContent !== undefined) {
        out += renderInlineChildren(ctx, sdtContent, inheritedStyle)
      }
    } else if (tag === 'w:smartTag') {
      out += renderInlineChildren(ctx, child, inheritedStyle)
    }
  }
  return out
}

interface ParsedParagraphBlock {
  kind: 'paragraph' | 'list-item' | 'blockquote' | 'hr'
  tag: string
  innerHtml: string
  alignment?: 'left' | 'center' | 'right' | 'justify'
  listKind?: ListKind
  listLevel?: number
}

function hasBottomHorizontalRuleBorder(pPr: XmlElement | undefined): boolean {
  const pBdr = findChild(pPr, 'w:pBdr')
  const bottom = findChild(pBdr, 'w:bottom')
  if (bottom === undefined) {
    return false
  }
  const val = getAttr(bottom, 'w:val')?.toLowerCase()
  return val !== undefined && val !== 'none' && val !== 'nil'
}

function hasLeftQuoteBorder(pPr: XmlElement | undefined): boolean {
  const pBdr = findChild(pPr, 'w:pBdr')
  const left = findChild(pBdr, 'w:left')
  if (left === undefined) {
    return false
  }
  const val = getAttr(left, 'w:val')?.toLowerCase()
  return val !== undefined && val !== 'none' && val !== 'nil'
}

function parseParagraphBlock(ctx: DocxRenderContext, pNode: XmlElement): ParsedParagraphBlock {
  const pPr = findChild(pNode, 'w:pPr')

  const pStyleEl = findChild(pPr, 'w:pStyle')
  const styleId = getAttr(pStyleEl, 'w:val')
  const resolved = resolveParagraphStyle(styleId, ctx.styles)

  const jcEl = findChild(pPr, 'w:jc')
  const alignment = mapWordAlignment(getAttr(jcEl, 'w:val')) ?? resolved.alignment

  let numId = resolved.numId
  let ilvl = resolved.ilvl ?? 0
  const numPr = findChild(pPr, 'w:numPr')
  if (numPr !== undefined) {
    const numIdEl = findChild(numPr, 'w:numId')
    const ilvlEl = findChild(numPr, 'w:ilvl')
    const directNumId = getAttr(numIdEl, 'w:val')
    if (directNumId !== undefined) {
      numId = directNumId
    }
    if (ilvlEl !== undefined) {
      const parsed = Number.parseInt(getAttr(ilvlEl, 'w:val') ?? '0', 10)
      if (Number.isInteger(parsed) && parsed >= 0) {
        ilvl = parsed
      }
    }
  }

  // Built-in heading and quote styles carry their own theme typography in the editor,
  // so only explicit run properties (`w:rPr`) should be emitted inside them.
  const inheritedRunStyle =
    resolved.headingLevel !== undefined || resolved.isQuote ? {} : resolved.runStyle
  const innerHtml = renderInlineChildren(ctx, pNode, inheritedRunStyle)

  if (innerHtml.trim().length === 0 && hasBottomHorizontalRuleBorder(pPr)) {
    return { kind: 'hr', tag: 'hr', innerHtml: '' }
  }

  if (numId !== undefined && numId !== '0') {
    return {
      kind: 'list-item',
      tag: 'li',
      innerHtml,
      alignment,
      listKind: resolveListKind(ctx.numbering, numId, ilvl),
      listLevel: Math.min(ilvl, 8)
    }
  }

  if (resolved.isListParagraph && resolved.headingLevel === undefined) {
    return {
      kind: 'list-item',
      tag: 'li',
      innerHtml,
      alignment,
      listKind: 'ul',
      listLevel: 0
    }
  }

  if (resolved.headingLevel !== undefined) {
    return {
      kind: 'paragraph',
      tag: `h${resolved.headingLevel}`,
      innerHtml,
      alignment
    }
  }

  if (resolved.isQuote || hasLeftQuoteBorder(pPr)) {
    return {
      kind: 'blockquote',
      tag: 'p',
      innerHtml,
      alignment
    }
  }

  return {
    kind: 'paragraph',
    tag: 'p',
    innerHtml,
    alignment
  }
}

function renderParagraphTag(tag: string, innerHtml: string, alignment?: string): string {
  const styleAttr =
    alignment !== undefined && alignment !== 'left'
      ? ` style="text-align: ${alignment}"`
      : alignment === 'left'
        ? ' style="text-align: left"'
        : ''
  return `<${tag}${styleAttr}>${innerHtml}</${tag}>`
}

interface TableCellGridEntry {
  isHeader: boolean
  colspan: number
  rowspan: number
  bgColor?: string
  contentHtml: string
  skip: boolean
}

function renderTableNode(ctx: DocxRenderContext, tblNode: XmlElement): string {
  const rowNodes = findChildren(tblNode, 'w:tr')
  if (rowNodes.length === 0) {
    return ''
  }

  const gridRows: TableCellGridEntry[][] = []
  // Track active vertical-merge anchor cell per logical column index.
  const activeVMerge = new Map<number, TableCellGridEntry>()

  for (const rowNode of rowNodes) {
    const trPr = findChild(rowNode, 'w:trPr')
    const isHeaderRow = isOnOffEnabled(findChild(trPr, 'w:tblHeader')) === true

    const cellNodes = findChildren(rowNode, 'w:tc')
    const rowEntries: TableCellGridEntry[] = []
    let colCursor = 0

    for (const tcNode of cellNodes) {
      const tcPr = findChild(tcNode, 'w:tcPr')

      const gridSpanEl = findChild(tcPr, 'w:gridSpan')
      const rawSpan =
        gridSpanEl !== undefined ? Number.parseInt(getAttr(gridSpanEl, 'w:val') ?? '1', 10) : 1
      const colspan = Number.isInteger(rawSpan) && rawSpan > 1 ? rawSpan : 1

      const shdEl = findChild(tcPr, 'w:shd')
      const bgColor = normalizeWordHexColor(getAttr(shdEl, 'w:fill'))

      const vMergeEl = findChild(tcPr, 'w:vMerge')
      const vMergeVal = getAttr(vMergeEl, 'w:val')?.toLowerCase()

      if (vMergeEl !== undefined && vMergeVal !== 'restart') {
        // Continuation of vertical merge from an earlier row at this logical column.
        const anchor = activeVMerge.get(colCursor)
        if (anchor !== undefined) {
          anchor.rowspan += 1
        }
        rowEntries.push({
          isHeader: isHeaderRow,
          colspan,
          rowspan: 1,
          bgColor,
          contentHtml: '',
          skip: true
        })
      } else {
        const contentHtml = renderBlockNodes(ctx, tcNode)
        const entry: TableCellGridEntry = {
          isHeader: isHeaderRow,
          colspan,
          rowspan: 1,
          bgColor,
          contentHtml: contentHtml.length > 0 ? contentHtml : '<p></p>',
          skip: false
        }
        rowEntries.push(entry)
        if (vMergeEl !== undefined && vMergeVal === 'restart') {
          for (let c = colCursor; c < colCursor + colspan; c += 1) {
            activeVMerge.set(c, entry)
          }
        } else {
          for (let c = colCursor; c < colCursor + colspan; c += 1) {
            activeVMerge.delete(c)
          }
        }
      }

      colCursor += colspan
    }

    gridRows.push(rowEntries)
  }

  let html = '<table><tbody>'
  for (const row of gridRows) {
    html += '<tr>'
    for (const cell of row) {
      if (cell.skip) {
        continue
      }
      const tag = cell.isHeader ? 'th' : 'td'
      const attrs: string[] = []
      if (cell.colspan > 1) {
        attrs.push(`colspan="${cell.colspan}"`)
      }
      if (cell.rowspan > 1) {
        attrs.push(`rowspan="${cell.rowspan}"`)
      }
      if (cell.bgColor !== undefined) {
        attrs.push(`style="background-color: ${escapeAttr(cell.bgColor)}"`)
      }
      const attrStr = attrs.length > 0 ? ` ${attrs.join(' ')}` : ''
      html += `<${tag}${attrStr}>${cell.contentHtml}</${tag}>`
    }
    html += '</tr>'
  }
  html += '</tbody></table>'
  return html
}

interface OpenListLevel {
  kind: ListKind
  hasOpenLi: boolean
}

function renderBlockNodes(ctx: DocxRenderContext, container: XmlElement): string {
  let out = ''
  const listStack: OpenListLevel[] = []
  let inBlockquote = false

  const closeListsTo = (targetDepth: number): void => {
    while (listStack.length > targetDepth) {
      const top = listStack.pop()!
      if (top.hasOpenLi) {
        out += '</li>'
      }
      out += `</${top.kind}>`
    }
  }

  const closeBlockquote = (): void => {
    if (inBlockquote) {
      out += '</blockquote>'
      inBlockquote = false
    }
  }

  for (const node of childElements(container)) {
    const tag = node.name
    if (tag === 'w:p') {
      const block = parseParagraphBlock(ctx, node)

      if (block.kind === 'list-item') {
        closeBlockquote()
        const targetDepth = (block.listLevel ?? 0) + 1
        const listKind = block.listKind ?? 'ul'

        if (listStack.length > targetDepth) {
          closeListsTo(targetDepth)
        }

        if (listStack.length === targetDepth) {
          const top = listStack[listStack.length - 1]!
          if (top.kind !== listKind) {
            closeListsTo(targetDepth - 1)
          } else if (top.hasOpenLi) {
            out += '</li>'
            top.hasOpenLi = false
          }
        }

        while (listStack.length < targetDepth) {
          // If opening a nested list under an existing level that hasn't opened an <li> yet, open one.
          if (listStack.length > 0 && !listStack[listStack.length - 1]!.hasOpenLi) {
            out += '<li>'
            listStack[listStack.length - 1]!.hasOpenLi = true
          }
          out += `<${listKind}>`
          listStack.push({ kind: listKind, hasOpenLi: false })
        }

        const current = listStack[listStack.length - 1]!
        out += `<li>${renderParagraphTag('p', block.innerHtml, block.alignment)}`
        current.hasOpenLi = true
      } else if (block.kind === 'blockquote') {
        closeListsTo(0)
        if (!inBlockquote) {
          out += '<blockquote>'
          inBlockquote = true
        }
        out += renderParagraphTag('p', block.innerHtml, block.alignment)
      } else if (block.kind === 'hr') {
        closeListsTo(0)
        closeBlockquote()
        out += '<hr>'
      } else {
        closeListsTo(0)
        closeBlockquote()
        out += renderParagraphTag(block.tag, block.innerHtml, block.alignment)
      }
    } else if (tag === 'w:tbl') {
      closeListsTo(0)
      closeBlockquote()
      out += renderTableNode(ctx, node)
    } else if (tag === 'w:sdt') {
      closeListsTo(0)
      closeBlockquote()
      const sdtContent = findChild(node, 'w:sdtContent')
      if (sdtContent !== undefined) {
        out += renderBlockNodes(ctx, sdtContent)
      }
    }
  }

  closeListsTo(0)
  closeBlockquote()
  return out
}

function extractPageMargins(bodyNode: XmlElement): DocumentPageMargins | undefined {
  const sectPr = findChild(bodyNode, 'w:sectPr')
  const pgMar = findChild(sectPr, 'w:pgMar')
  if (pgMar === undefined) {
    return undefined
  }
  const parseTwip = (attr: string, fallback: number): number => {
    const parsed = Number.parseInt(getAttr(pgMar, attr) ?? '', 10)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
  }
  return {
    top: parseTwip('w:top', 1440),
    right: parseTwip('w:right', 1440),
    bottom: parseTwip('w:bottom', 1440),
    left: parseTwip('w:left', 1440)
  }
}

function hasUserNotesXml(
  zip: ZipArchive,
  entryPath: string,
  rootTag: string,
  itemTag: string
): boolean {
  try {
    const xml = zip.readText(entryPath)
    if (xml === null) {
      return false
    }
    const container = parseXml(xml)
    if (container.name !== rootTag) {
      return false
    }
    const items = findChildren(container, itemTag)
    for (const item of items) {
      const noteType = getAttr(item, 'w:type')?.toLowerCase()
      if (
        noteType === 'separator' ||
        noteType === 'continuationseparator' ||
        noteType === 'continuationnotice'
      ) {
        continue
      }
      const rawId = getAttr(item, 'w:id')
      if (rawId !== undefined) {
        const parsedId = Number.parseInt(rawId, 10)
        if (Number.isInteger(parsedId) && parsedId <= 0) {
          continue
        }
      }
      return true
    }
  } catch {
    return true
  }
  return false
}

function detectUnsupportedZipParts(ctx: DocxRenderContext): void {
  const fileNames = ctx.zip.list()
  for (const name of fileNames) {
    const lower = name.toLowerCase()
    if (/^word\/header\d*\.xml$/.test(lower)) {
      addWarning(ctx, 'headers', 'Document contains headers that are not shown in the editor.')
    } else if (/^word\/footer\d*\.xml$/.test(lower)) {
      addWarning(ctx, 'footers', 'Document contains footers that are not shown in the editor.')
    } else if (lower === 'word/comments.xml') {
      if (hasUserNotesXml(ctx.zip, name, 'w:comments', 'w:comment')) {
        addWarning(ctx, 'comments', 'Document contains comments that are not shown in the editor.')
      }
    } else if (lower === 'word/footnotes.xml') {
      if (hasUserNotesXml(ctx.zip, name, 'w:footnotes', 'w:footnote')) {
        addWarning(ctx, 'footnotes', 'Document contains footnotes that are not shown in the editor.')
      }
    } else if (lower === 'word/endnotes.xml') {
      if (hasUserNotesXml(ctx.zip, name, 'w:endnotes', 'w:endnote')) {
        addWarning(ctx, 'endnotes', 'Document contains endnotes that are not shown in the editor.')
      }
    } else if (lower.startsWith('word/charts/')) {
      addWarning(ctx, 'charts', 'Document contains charts that cannot be edited.')
    }
  }
}

/**
 * Parses a `.docx` buffer into sanitized TipTap-compatible HTML, page margins,
 * and structured format warnings for unsupported OOXML features.
 */
export async function readDocxBuffer(buf: Buffer): Promise<DocxReadResult> {
  const zip = ZipArchive.fromBuffer(buf)
  const documentXml = zip.readText('word/document.xml')
  if (documentXml === null) {
    throw new Error('Invalid .docx file: missing word/document.xml.')
  }

  const stylesXml = zip.readText('word/styles.xml')
  const numberingXml = zip.readText('word/numbering.xml')
  const relsXml = zip.readText('word/_rels/document.xml.rels')

  const ctx: DocxRenderContext = {
    zip,
    styles: parseStylesXml(stylesXml),
    numbering: parseNumberingXml(numberingXml),
    rels: parseRelsXml(relsXml),
    imageDataCache: new Map<string, string | null>(),
    warningsByCode: new Map<string, OfficeFormatWarning>()
  }

  detectUnsupportedZipParts(ctx)

  const documentNode = parseXml(documentXml)
  const bodyNode =
    documentNode.name === 'w:document' ? findChild(documentNode, 'w:body') : undefined

  if (bodyNode === undefined) {
    return {
      html: '<p></p>',
      warnings: [...ctx.warningsByCode.values()]
    }
  }

  const pageMargins = extractPageMargins(bodyNode)
  const rawHtml = renderBlockNodes(ctx, bodyNode)
  const sanitized = sanitizeOfficeHtml(rawHtml)

  return {
    html: sanitized.length > 0 ? sanitized : '<p></p>',
    pageMargins,
    warnings: [...ctx.warningsByCode.values()]
  }
}

// --- Shared lightweight HTML parser & strict allowlist sanitizer ---

const VOID_HTML_TAGS = new Set<string>([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr'
])

const RAW_TEXT_DROP_TAGS = new Set<string>([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'applet',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'svg',
  'math',
  'template',
  'noscript',
  'head',
  'meta',
  'link',
  'base'
])

const ALLOWED_HTML_TAGS = new Set<string>([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'br',
  'hr',
  'blockquote',
  'pre',
  'code',
  'ul',
  'ol',
  'li',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'sub',
  'sup',
  'span',
  'mark',
  'a',
  'img',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'colgroup',
  'col'
])

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  ndash: '\u2013',
  mdash: '\u2014',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  hellip: '\u2026',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  emsp: '\u2003',
  ensp: '\u2002'
}

/** Decodes common named and numeric HTML entities. */
export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16)
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code)
      }
      return full
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10)
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code)
      }
      return full
    }
    return NAMED_HTML_ENTITIES[body.toLowerCase()] ?? full
  })
}

function parseAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  let i = 0
  const len = attrSource.length

  while (i < len) {
    while (i < len && /[\s/]/.test(attrSource[i]!)) {
      i += 1
    }
    if (i >= len) {
      break
    }

    const nameStart = i
    while (i < len && !/[\s=/>]/.test(attrSource[i]!)) {
      i += 1
    }
    const name = attrSource.slice(nameStart, i).toLowerCase()
    if (name.length === 0) {
      i += 1
      continue
    }

    while (i < len && /\s/.test(attrSource[i]!)) {
      i += 1
    }

    let value = ''
    if (i < len && attrSource[i] === '=') {
      i += 1
      while (i < len && /\s/.test(attrSource[i]!)) {
        i += 1
      }
      if (i < len && (attrSource[i] === '"' || attrSource[i] === "'")) {
        const quote = attrSource[i]!
        i += 1
        const valStart = i
        while (i < len && attrSource[i] !== quote) {
          i += 1
        }
        value = decodeHtmlEntities(attrSource.slice(valStart, i))
        if (i < len && attrSource[i] === quote) {
          i += 1
        }
      } else {
        const valStart = i
        while (i < len && !/[\s>]/.test(attrSource[i]!)) {
          i += 1
        }
        value = decodeHtmlEntities(attrSource.slice(valStart, i))
      }
    }

    attrs[name] = value
  }

  return attrs
}

/** Parses an HTML fragment string into a lightweight AST. */
export function parseHtmlFragment(html: string): HtmlNode[] {
  const root: HtmlElementNode = { kind: 'element', tag: '#root', attrs: {}, children: [] }
  const stack: HtmlElementNode[] = [root]

  let i = 0
  const len = html.length

  const appendText = (raw: string): void => {
    if (raw.length === 0) {
      return
    }
    stack[stack.length - 1]!.children.push({
      kind: 'text',
      text: decodeHtmlEntities(raw)
    })
  }

  while (i < len) {
    const lt = html.indexOf('<', i)
    if (lt === -1) {
      appendText(html.slice(i))
      break
    }
    if (lt > i) {
      appendText(html.slice(i, lt))
    }

    // HTML comment <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4)
      i = endComment === -1 ? len : endComment + 3
      continue
    }

    // Declaration / doctype <! ... > or processing instruction <? ... >
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const gt = html.indexOf('>', lt + 2)
      i = gt === -1 ? len : gt + 1
      continue
    }

    // Find closing '>' respecting quoted attribute values.
    let gt = -1
    let quote: string | null = null
    for (let j = lt + 1; j < len; j += 1) {
      const ch = html[j]!
      if (quote !== null) {
        if (ch === quote) {
          quote = null
        }
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        gt = j
        break
      }
    }

    if (gt === -1) {
      appendText(html.slice(lt))
      break
    }

    const inside = html.slice(lt + 1, gt).trim()
    i = gt + 1

    if (inside.length === 0) {
      continue
    }

    if (inside.startsWith('/')) {
      const closeTag = inside.slice(1).trim().split(/\s/)[0]?.toLowerCase() ?? ''
      if (closeTag.length > 0) {
        for (let s = stack.length - 1; s >= 1; s -= 1) {
          if (stack[s]!.tag === closeTag) {
            stack.length = s
            break
          }
        }
      }
      continue
    }

    const selfClosing = inside.endsWith('/')
    const cleaned = selfClosing ? inside.slice(0, -1).trim() : inside
    const spaceIdx = cleaned.search(/\s/)
    const tag = (spaceIdx === -1 ? cleaned : cleaned.slice(0, spaceIdx)).toLowerCase()
    if (!/^[a-z][a-z0-9:-]*$/.test(tag)) {
      continue
    }

    const attrPart = spaceIdx === -1 ? '' : cleaned.slice(spaceIdx + 1)
    const attrs = parseAttributes(attrPart)
    const el: HtmlElementNode = { kind: 'element', tag, attrs, children: [] }

    // Skip raw text inside <script> and <style> up to their closing tag.
    if (tag === 'script' || tag === 'style') {
      const closeRe = new RegExp(`</${tag}\\s*>`, 'i')
      const rest = html.slice(i)
      const match = closeRe.exec(rest)
      i = match !== null ? i + match.index + match[0].length : len
      stack[stack.length - 1]!.children.push(el)
      continue
    }

    stack[stack.length - 1]!.children.push(el)
    if (!selfClosing && !VOID_HTML_TAGS.has(tag)) {
      stack.push(el)
    }
  }

  return root.children
}

function isValidRgbByte(raw: string): boolean {
  const n = Number.parseInt(raw, 10)
  return Number.isInteger(n) && n >= 0 && n <= 255
}

function isSafeCssColor(value: string): boolean {
  const trimmed = value.trim().toLowerCase()
  if (/^#[0-9a-f]{3}$/.test(trimmed) || /^#[0-9a-f]{6}$/.test(trimmed)) {
    return true
  }
  const rgbMatch = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/.exec(trimmed)
  if (rgbMatch !== null) {
    return (
      isValidRgbByte(rgbMatch[1]!) &&
      isValidRgbByte(rgbMatch[2]!) &&
      isValidRgbByte(rgbMatch[3]!)
    )
  }
  const rgbaMatch =
    /^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(0|1|0?\.\d+|1\.0+)\s*\)$/.exec(
      trimmed
    )
  if (rgbaMatch !== null) {
    const alpha = Number.parseFloat(rgbaMatch[4]!)
    return (
      isValidRgbByte(rgbaMatch[1]!) &&
      isValidRgbByte(rgbaMatch[2]!) &&
      isValidRgbByte(rgbaMatch[3]!) &&
      Number.isFinite(alpha) &&
      alpha >= 0 &&
      alpha <= 1
    )
  }
  if (/^[a-z]{3,20}$/.test(trimmed)) {
    return true
  }
  return false
}

function sanitizeInlineStyle(rawStyle: string): string {
  const declarations: string[] = []
  for (const part of rawStyle.split(';')) {
    const colon = part.indexOf(':')
    if (colon === -1) {
      continue
    }
    const prop = part.slice(0, colon).trim().toLowerCase()
    const val = part.slice(colon + 1).trim()
    if (val.length === 0 || /url\s*\(|expression\s*\(|javascript:/i.test(val)) {
      continue
    }
    if (prop === 'color' || prop === 'background-color') {
      if (isSafeCssColor(val)) {
        declarations.push(`${prop}: ${val}`)
      }
    } else if (prop === 'text-align') {
      const lowerVal = val.toLowerCase()
      if (
        lowerVal === 'left' ||
        lowerVal === 'center' ||
        lowerVal === 'right' ||
        lowerVal === 'justify'
      ) {
        declarations.push(`text-align: ${lowerVal}`)
      }
    }
  }
  return declarations.join('; ')
}

function isSafeImageDataUri(src: string): boolean {
  return /^data:image\/(png|jpeg|jpg|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/i.test(src.trim())
}

function sanitizeNode(node: HtmlNode): string {
  if (node.kind === 'text') {
    return escapeHtml(node.text)
  }

  const tag = node.tag.toLowerCase()
  if (RAW_TEXT_DROP_TAGS.has(tag)) {
    return ''
  }

  const sanitizedChildren = node.children.map(sanitizeNode).join('')

  if (!ALLOWED_HTML_TAGS.has(tag)) {
    return sanitizedChildren
  }

  const safeAttrs: string[] = []

  if (node.attrs.style !== undefined) {
    const cleanStyle = sanitizeInlineStyle(node.attrs.style)
    if (cleanStyle.length > 0) {
      safeAttrs.push(`style="${escapeAttr(cleanStyle)}"`)
    }
  }

  if (tag === 'a') {
    const href = node.attrs.href
    if (href !== undefined && isSafeLinkHref(href)) {
      safeAttrs.push(`href="${escapeAttr(href.trim())}"`)
      safeAttrs.push('rel="noopener noreferrer"')
      if (node.attrs.title !== undefined && node.attrs.title.length > 0) {
        safeAttrs.push(`title="${escapeAttr(node.attrs.title)}"`)
      }
    } else {
      return sanitizedChildren
    }
  } else if (tag === 'img') {
    const src = node.attrs.src
    if (src === undefined || !isSafeImageDataUri(src)) {
      return ''
    }
    safeAttrs.push(`src="${escapeAttr(src.trim())}"`)
    if (node.attrs.width !== undefined && /^\d{1,5}$/.test(node.attrs.width.trim())) {
      safeAttrs.push(`width="${node.attrs.width.trim()}"`)
    }
    if (node.attrs.height !== undefined && /^\d{1,5}$/.test(node.attrs.height.trim())) {
      safeAttrs.push(`height="${node.attrs.height.trim()}"`)
    }
    if (node.attrs.alt !== undefined && node.attrs.alt.length > 0) {
      safeAttrs.push(`alt="${escapeAttr(node.attrs.alt)}"`)
    }
  } else if (tag === 'td' || tag === 'th') {
    if (node.attrs.colspan !== undefined && /^[1-9]\d{0,3}$/.test(node.attrs.colspan.trim())) {
      safeAttrs.push(`colspan="${node.attrs.colspan.trim()}"`)
    }
    if (node.attrs.rowspan !== undefined && /^[1-9]\d{0,3}$/.test(node.attrs.rowspan.trim())) {
      safeAttrs.push(`rowspan="${node.attrs.rowspan.trim()}"`)
    }
  } else if (tag === 'mark') {
    const dataColor = node.attrs['data-color']
    if (dataColor !== undefined && isSafeCssColor(dataColor)) {
      safeAttrs.push(`data-color="${escapeAttr(dataColor.trim())}"`)
    }
  }

  const attrStr = safeAttrs.length > 0 ? ` ${safeAttrs.join(' ')}` : ''
  if (VOID_HTML_TAGS.has(tag)) {
    return `<${tag}${attrStr}>`
  }
  return `<${tag}${attrStr}>${sanitizedChildren}</${tag}>`
}

/**
 * Sanitizes HTML using a strict tag, attribute, URI protocol, and CSS property allowlist
 * so untrusted Office documents cannot execute scripts or inject unsafe markup.
 */
export function sanitizeOfficeHtml(html: string): string {
  const nodes = parseHtmlFragment(html)
  return nodes.map(sanitizeNode).join('')
}
