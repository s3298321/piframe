/**
 * Native zero-dependency OOXML `.docx` writer: converts TipTap-compatible HTML
 * + page margins into a valid `.docx` buffer using `./ooxml` (`el`, `serializeXml`,
 * `ZipArchive`).
 */

import type { DocumentPageMargins, DocumentWritePayload } from '../../../shared/types'
import {
  BULLET_NUM_ID,
  buildContentTypesXml,
  buildDocumentRelsXml,
  buildDocumentXml,
  buildInlineImageRun,
  buildNumberingXml,
  buildRootRelsXml,
  buildStylesXml,
  type DocxImageExtension,
  type DocxRelationshipSpec,
  PAGE_WIDTH_TWIPS,
  REL_HYPERLINK,
  REL_IMAGE,
  REL_NUMBERING,
  REL_STYLES
} from './docx/ooxml-parts'
import { type HtmlElementNode, type HtmlNode, parseHtmlFragment } from './docx-reader'
import {
  el,
  type XmlElement,
  ZIP_COMPRESSION_DEFLATE,
  ZIP_COMPRESSION_STORE,
  ZipArchive
} from './ooxml'

const DEFAULT_PAGE_MARGINS: DocumentPageMargins = {
  top: 1440,
  right: 1440,
  bottom: 1440,
  left: 1440
}

const MAX_IMAGE_WIDTH_PX = 600
const DEFAULT_IMAGE_WIDTH_PX = 320
const DEFAULT_IMAGE_HEIGHT_PX = 200

type WordAlignmentValue = 'left' | 'center' | 'right' | 'both'

type WordHighlightValue =
  | 'yellow'
  | 'green'
  | 'cyan'
  | 'magenta'
  | 'blue'
  | 'red'
  | 'darkBlue'
  | 'darkCyan'
  | 'darkGreen'
  | 'darkMagenta'
  | 'darkRed'
  | 'darkYellow'
  | 'darkGray'
  | 'lightGray'
  | 'black'
  | 'white'

interface InlineFormat {
  bold?: boolean
  italics?: boolean
  underline?: boolean
  strike?: boolean
  subScript?: boolean
  superScript?: boolean
  code?: boolean
  color?: string
  highlight?: string
}

interface MediaAsset {
  zipPath: string
  data: Buffer
  ext: DocxImageExtension
}

interface DocxWriteContext {
  rels: DocxRelationshipSpec[]
  hyperlinkRelIds: Map<string, string>
  media: MediaAsset[]
  imageExtensions: Set<DocxImageExtension>
  orderedNumIds: string[]
  nextRelNum: number
  nextImageNum: number
  nextDocPrId: number
  nextOrderedNumId: number
  contentWidthTwips: number
}

const HEADING_STYLE_MAP: Record<string, string> = {
  h1: 'Heading1',
  h2: 'Heading2',
  h3: 'Heading3',
  h4: 'Heading4',
  h5: 'Heading5',
  h6: 'Heading6'
}

const HEX_TO_WORD_HIGHLIGHT: Record<string, WordHighlightValue> = {
  FFFF00: 'yellow',
  '00FF00': 'green',
  '00FFFF': 'cyan',
  FF00FF: 'magenta',
  '0000FF': 'blue',
  FF0000: 'red',
  '000080': 'darkBlue',
  '008080': 'darkCyan',
  '008000': 'darkGreen',
  '800080': 'darkMagenta',
  '800000': 'darkRed',
  '808000': 'darkYellow',
  '808080': 'darkGray',
  D3D3D3: 'lightGray',
  '000000': 'black',
  FFFFFF: 'white'
}

const NAMED_CSS_COLOR_HEX: Record<string, string> = {
  black: '000000',
  white: 'FFFFFF',
  red: 'FF0000',
  green: '008000',
  blue: '0000FF',
  yellow: 'FFFF00',
  cyan: '00FFFF',
  magenta: 'FF00FF',
  gray: '808080',
  grey: '808080',
  orange: 'FFA500',
  purple: '800080',
  pink: 'FFC0CB',
  brown: 'A52A2A',
  navy: '000080',
  teal: '008080',
  lime: '00FF00',
  maroon: '800000',
  olive: '808000',
  silver: 'C0C0C0'
}

function createWriteContext(margins: DocumentPageMargins): DocxWriteContext {
  return {
    rels: [
      { id: 'rId1', type: REL_STYLES, target: 'styles.xml' },
      { id: 'rId2', type: REL_NUMBERING, target: 'numbering.xml' }
    ],
    hyperlinkRelIds: new Map<string, string>(),
    media: [],
    imageExtensions: new Set<DocxImageExtension>(),
    orderedNumIds: [],
    nextRelNum: 3,
    nextImageNum: 1,
    nextDocPrId: 1,
    nextOrderedNumId: 2,
    contentWidthTwips: Math.max(2880, PAGE_WIDTH_TWIPS - margins.left - margins.right)
  }
}

function allocateHyperlinkRelId(ctx: DocxWriteContext, href: string): string {
  const existing = ctx.hyperlinkRelIds.get(href)
  if (existing !== undefined) {
    return existing
  }
  const id = `rId${ctx.nextRelNum}`
  ctx.nextRelNum += 1
  ctx.rels.push({
    id,
    type: REL_HYPERLINK,
    target: href,
    targetMode: 'External'
  })
  ctx.hyperlinkRelIds.set(href, id)
  return id
}

function allocateImageAsset(
  ctx: DocxWriteContext,
  data: Buffer,
  ext: DocxImageExtension
): { relId: string; docPrId: number; fileName: string } {
  const imageIndex = ctx.nextImageNum
  ctx.nextImageNum += 1
  const fileName = `image${imageIndex}.${ext}`
  const target = `media/${fileName}`
  const zipPath = `word/${target}`

  const relId = `rId${ctx.nextRelNum}`
  ctx.nextRelNum += 1
  const docPrId = ctx.nextDocPrId
  ctx.nextDocPrId += 1

  ctx.rels.push({
    id: relId,
    type: REL_IMAGE,
    target
  })
  ctx.media.push({ zipPath, data, ext })
  ctx.imageExtensions.add(ext)

  return { relId, docPrId, fileName }
}

function allocateOrderedNumId(ctx: DocxWriteContext): string {
  const id = String(ctx.nextOrderedNumId)
  ctx.nextOrderedNumId += 1
  ctx.orderedNumIds.push(id)
  return id
}

function parseStyleMap(styleAttr: string | undefined): Record<string, string> {
  if (styleAttr === undefined || styleAttr.length === 0) {
    return {}
  }
  const map: Record<string, string> = {}
  for (const part of styleAttr.split(';')) {
    const colon = part.indexOf(':')
    if (colon === -1) {
      continue
    }
    const key = part.slice(0, colon).trim().toLowerCase()
    const val = part.slice(colon + 1).trim()
    if (key.length > 0 && val.length > 0) {
      map[key] = val
    }
  }
  return map
}

function cssColorToHex6(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined
  }
  const trimmed = raw.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(trimmed)) {
    return trimmed.slice(1).toUpperCase()
  }
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    const r = trimmed[1]!
    const g = trimmed[2]!
    const b = trimmed[3]!
    return `${r}${r}${g}${g}${b}${b}`.toUpperCase()
  }
  const rgbMatch = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/.exec(trimmed)
  if (rgbMatch !== null) {
    const clampHex = (s: string): string => {
      const n = Math.max(0, Math.min(255, Number.parseInt(s, 10)))
      return n.toString(16).padStart(2, '0').toUpperCase()
    }
    return `${clampHex(rgbMatch[1]!)}${clampHex(rgbMatch[2]!)}${clampHex(rgbMatch[3]!)}`
  }
  const rgbaMatch =
    /^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(0|1|0?\.\d+|1\.0+)\s*\)$/.exec(
      trimmed
    )
  if (rgbaMatch !== null) {
    const alpha = Math.max(0, Math.min(1, Number.parseFloat(rgbaMatch[4]!)))
    if (alpha <= 0) {
      return undefined
    }
    // Composite translucent CSS highlights over white for OOXML solid shading.
    const blendHex = (s: string): string => {
      const channel = Math.max(0, Math.min(255, Number.parseInt(s, 10)))
      const blended = Math.round(channel * alpha + 255 * (1 - alpha))
      return Math.max(0, Math.min(255, blended)).toString(16).padStart(2, '0').toUpperCase()
    }
    return `${blendHex(rgbaMatch[1]!)}${blendHex(rgbaMatch[2]!)}${blendHex(rgbaMatch[3]!)}`
  }
  return NAMED_CSS_COLOR_HEX[trimmed]
}

function parseAlignment(styleMap: Record<string, string>): WordAlignmentValue | undefined {
  const align = styleMap['text-align']?.toLowerCase()
  if (align === 'left') {
    return 'left'
  }
  if (align === 'center') {
    return 'center'
  }
  if (align === 'right') {
    return 'right'
  }
  if (align === 'justify') {
    return 'both'
  }
  return undefined
}

function parseCssWidth(
  raw: string | undefined
): { w: number; type: 'dxa' | 'pct' } | undefined {
  if (raw === undefined) {
    return undefined
  }
  const trimmed = raw.trim().toLowerCase()
  const pctMatch = /^(\d+(?:\.\d+)?)%$/.exec(trimmed)
  if (pctMatch !== null) {
    const pct = Number.parseFloat(pctMatch[1]!)
    if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
      return { w: Math.round(pct * 50), type: 'pct' }
    }
  }
  const pxMatch = /^(\d+(?:\.\d+)?)(?:px)?$/.exec(trimmed)
  if (pxMatch !== null) {
    const px = Number.parseFloat(pxMatch[1]!)
    if (Number.isFinite(px) && px > 0) {
      return { w: Math.round(px * 15), type: 'dxa' }
    }
  }
  const ptMatch = /^(\d+(?:\.\d+)?)pt$/.exec(trimmed)
  if (ptMatch !== null) {
    const pt = Number.parseFloat(ptMatch[1]!)
    if (Number.isFinite(pt) && pt > 0) {
      return { w: Math.round(pt * 20), type: 'dxa' }
    }
  }
  const inMatch = /^(\d+(?:\.\d+)?)in$/.exec(trimmed)
  if (inMatch !== null) {
    const inches = Number.parseFloat(inMatch[1]!)
    if (Number.isFinite(inches) && inches > 0) {
      return { w: Math.round(inches * 1440), type: 'dxa' }
    }
  }
  return undefined
}

function isSafeExternalHref(href: string): boolean {
  const trimmed = href.trim()
  if (trimmed.length === 0) {
    return false
  }
  const probe = trimmed.replace(/[\u0000-\u0020]+/g, '').toLowerCase()
  return probe.startsWith('http://') || probe.startsWith('https://') || probe.startsWith('mailto:')
}

function parseImageDimensions(
  buf: Buffer,
  ext: DocxImageExtension
): { width: number; height: number } | null {
  try {
    if (ext === 'png' && buf.length >= 24) {
      const width = buf.readUInt32BE(16)
      const height = buf.readUInt32BE(20)
      if (width > 0 && height > 0) {
        return { width, height }
      }
    } else if (ext === 'gif' && buf.length >= 10) {
      const width = buf.readUInt16LE(6)
      const height = buf.readUInt16LE(8)
      if (width > 0 && height > 0) {
        return { width, height }
      }
    } else if (ext === 'bmp' && buf.length >= 26) {
      const width = Math.abs(buf.readInt32LE(18))
      const height = Math.abs(buf.readInt32LE(22))
      if (width > 0 && height > 0) {
        return { width, height }
      }
    } else if (ext === 'jpeg' && buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let offset = 2
      while (offset + 9 < buf.length) {
        if (buf[offset] !== 0xff) {
          offset += 1
          continue
        }
        const marker = buf[offset + 1]!
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          const height = buf.readUInt16BE(offset + 5)
          const width = buf.readUInt16BE(offset + 7)
          if (width > 0 && height > 0) {
            return { width, height }
          }
          break
        }
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          offset += 2
          continue
        }
        const segmentLength = buf.readUInt16BE(offset + 2)
        if (segmentLength < 2) {
          break
        }
        offset += 2 + segmentLength
      }
    } else if (
      ext === 'webp' &&
      buf.length >= 30 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      const chunk = buf.subarray(12, 16).toString('ascii')
      if (chunk === 'VP8X' && buf.length >= 30) {
        const width = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16))
        const height = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16))
        if (width > 0 && height > 0) {
          return { width, height }
        }
      } else if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
        const bits = buf.readUInt32LE(21)
        const width = (bits & 0x3fff) + 1
        const height = ((bits >> 14) & 0x3fff) + 1
        if (width > 0 && height > 0) {
          return { width, height }
        }
      } else if (chunk === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
        const width = buf.readUInt16LE(26) & 0x3fff
        const height = buf.readUInt16LE(28) & 0x3fff
        if (width > 0 && height > 0) {
          return { width, height }
        }
      }
    }
  } catch {
    return null
  }
  return null
}

function buildImageRunElement(ctx: DocxWriteContext, imgEl: HtmlElementNode): XmlElement | null {
  const src = imgEl.attrs.src?.trim()
  if (src === undefined) {
    return null
  }

  const match = /^data:image\/(png|jpeg|jpg|gif|bmp|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(src)
  if (match === null) {
    return null
  }

  const rawMime = match[1]!.toLowerCase()
  const ext: DocxImageExtension =
    rawMime === 'jpeg' || rawMime === 'jpg'
      ? 'jpeg'
      : rawMime === 'png'
        ? 'png'
        : rawMime === 'gif'
          ? 'gif'
          : rawMime === 'webp'
            ? 'webp'
            : 'bmp'

  const data = Buffer.from(match[2]!.replace(/\s+/g, ''), 'base64')
  if (data.byteLength === 0) {
    return null
  }

  const attrWidth = Number.parseInt(imgEl.attrs.width ?? '', 10)
  const attrHeight = Number.parseInt(imgEl.attrs.height ?? '', 10)
  const natural = parseImageDimensions(data, ext)

  let width =
    Number.isFinite(attrWidth) && attrWidth > 0
      ? attrWidth
      : (natural?.width ?? DEFAULT_IMAGE_WIDTH_PX)
  let height =
    Number.isFinite(attrHeight) && attrHeight > 0
      ? attrHeight
      : (natural?.height ?? DEFAULT_IMAGE_HEIGHT_PX)

  if (width > MAX_IMAGE_WIDTH_PX) {
    const scale = MAX_IMAGE_WIDTH_PX / width
    width = MAX_IMAGE_WIDTH_PX
    height = Math.max(1, Math.round(height * scale))
  }

  const { relId, docPrId, fileName } = allocateImageAsset(ctx, data, ext)
  const alt = imgEl.attrs.alt?.trim()

  return buildInlineImageRun({
    relId,
    docPrId,
    fileName,
    widthPx: width,
    heightPx: height,
    alt: alt !== undefined && alt.length > 0 ? alt : undefined
  })
}

function buildRunProperties(fmt: InlineFormat): XmlElement | null {
  const highlightWord =
    fmt.highlight !== undefined ? HEX_TO_WORD_HIGHLIGHT[fmt.highlight] : undefined

  // Children strictly follow ECMA-376 CT_RPr sequence order.
  const rPrChildren: XmlElement[] = []

  if (fmt.code) {
    rPrChildren.push(
      el('w:rFonts', {
        'w:ascii': 'Courier New',
        'w:hAnsi': 'Courier New',
        'w:cs': 'Courier New'
      })
    )
  }
  if (fmt.bold) {
    rPrChildren.push(el('w:b'), el('w:bCs'))
  }
  if (fmt.italics) {
    rPrChildren.push(el('w:i'), el('w:iCs'))
  }
  if (fmt.strike) {
    rPrChildren.push(el('w:strike'))
  }
  if (fmt.color !== undefined) {
    rPrChildren.push(el('w:color', { 'w:val': fmt.color }))
  }
  if (highlightWord !== undefined) {
    rPrChildren.push(el('w:highlight', { 'w:val': highlightWord }))
  }
  if (fmt.underline) {
    rPrChildren.push(el('w:u', { 'w:val': 'single' }))
  }
  if (fmt.highlight !== undefined && highlightWord === undefined) {
    rPrChildren.push(
      el('w:shd', {
        'w:val': 'clear',
        'w:color': 'auto',
        'w:fill': fmt.highlight
      })
    )
  }
  if (fmt.subScript) {
    rPrChildren.push(el('w:vertAlign', { 'w:val': 'subscript' }))
  } else if (fmt.superScript) {
    rPrChildren.push(el('w:vertAlign', { 'w:val': 'superscript' }))
  }

  return rPrChildren.length > 0 ? el('w:rPr', null, rPrChildren) : null
}

function createTextRun(text: string, fmt: InlineFormat): XmlElement {
  const rPr = buildRunProperties(fmt)
  const needsSpacePreserve =
    text.length > 0 && (text !== text.trim() || text.includes('  ') || text.includes('\t'))
  const tEl = el('w:t', needsSpacePreserve ? { 'xml:space': 'preserve' } : null, text)
  return el('w:r', null, [rPr, tEl])
}

function createLineBreakRun(): XmlElement {
  return el('w:r', null, [el('w:br')])
}

interface ParagraphSpec {
  children: XmlElement[]
  styleId?: string
  alignment?: WordAlignmentValue
  numbering?: { numId: string; level: number }
  bottomBorder?: { style: string; size: number; space: number; color: string }
  shadingFill?: string
}

function createParagraph(spec: ParagraphSpec): XmlElement {
  // Children strictly follow ECMA-376 CT_PPrBase sequence order.
  const pPrChildren: XmlElement[] = []

  if (spec.styleId !== undefined) {
    pPrChildren.push(el('w:pStyle', { 'w:val': spec.styleId }))
  }
  if (spec.numbering !== undefined) {
    pPrChildren.push(
      el('w:numPr', null, [
        el('w:ilvl', { 'w:val': String(spec.numbering.level) }),
        el('w:numId', { 'w:val': spec.numbering.numId })
      ])
    )
  }
  if (spec.bottomBorder !== undefined) {
    pPrChildren.push(
      el('w:pBdr', null, [
        el('w:bottom', {
          'w:val': spec.bottomBorder.style,
          'w:sz': String(spec.bottomBorder.size),
          'w:space': String(spec.bottomBorder.space),
          'w:color': spec.bottomBorder.color
        })
      ])
    )
  }
  if (spec.shadingFill !== undefined) {
    pPrChildren.push(
      el('w:shd', {
        'w:val': 'clear',
        'w:color': 'auto',
        'w:fill': spec.shadingFill
      })
    )
  }
  if (spec.alignment !== undefined) {
    pPrChildren.push(el('w:jc', { 'w:val': spec.alignment }))
  }

  const pPr = pPrChildren.length > 0 ? el('w:pPr', null, pPrChildren) : null
  return el('w:p', null, [pPr, ...spec.children])
}

function collectInlineChildren(
  ctx: DocxWriteContext,
  nodes: HtmlNode[],
  fmt: InlineFormat
): XmlElement[] {
  const runs: XmlElement[] = []

  for (const node of nodes) {
    if (node.kind === 'text') {
      if (node.text.length > 0) {
        runs.push(createTextRun(node.text, fmt))
      }
      continue
    }

    const tag = node.tag.toLowerCase()
    if (tag === 'br') {
      runs.push(createLineBreakRun())
      continue
    }

    if (tag === 'img') {
      const imgRun = buildImageRunElement(ctx, node)
      if (imgRun !== null) {
        runs.push(imgRun)
      }
      continue
    }

    if (tag === 'a') {
      const href = node.attrs.href?.trim() ?? ''
      const linkFmt: InlineFormat = {
        ...fmt,
        color: fmt.color ?? '0563C1',
        underline: true
      }
      const linkChildren = collectInlineChildren(ctx, node.children, linkFmt)
      if (isSafeExternalHref(href) && linkChildren.length > 0) {
        const relId = allocateHyperlinkRelId(ctx, href)
        runs.push(el('w:hyperlink', { 'r:id': relId, 'w:history': '1' }, linkChildren))
      } else {
        runs.push(...linkChildren)
      }
      continue
    }

    const nextFmt: InlineFormat = { ...fmt }
    const styleMap = parseStyleMap(node.attrs.style)

    if (tag === 'strong' || tag === 'b') {
      nextFmt.bold = true
    } else if (tag === 'em' || tag === 'i') {
      nextFmt.italics = true
    } else if (tag === 'u') {
      nextFmt.underline = true
    } else if (tag === 's' || tag === 'del') {
      nextFmt.strike = true
    } else if (tag === 'sub') {
      nextFmt.subScript = true
    } else if (tag === 'sup') {
      nextFmt.superScript = true
    } else if (tag === 'code') {
      nextFmt.code = true
    }

    const textColor = cssColorToHex6(styleMap.color)
    if (textColor !== undefined) {
      nextFmt.color = textColor
    }

    if (tag === 'mark') {
      const markColor =
        cssColorToHex6(node.attrs['data-color']) ??
        cssColorToHex6(styleMap['background-color']) ??
        'FFFF00'
      nextFmt.highlight = markColor
    } else {
      const bgHex = cssColorToHex6(styleMap['background-color'])
      if (bgHex !== undefined) {
        nextFmt.highlight = bgHex
      }
    }

    runs.push(...collectInlineChildren(ctx, node.children, nextFmt))
  }

  return runs
}

function collectPlainText(nodes: HtmlNode[]): string {
  let out = ''
  for (const node of nodes) {
    if (node.kind === 'text') {
      out += node.text
    } else if (node.tag === 'br') {
      out += '\n'
    } else {
      out += collectPlainText(node.children)
    }
  }
  return out
}

function buildDefaultCellBorders(): XmlElement {
  const borderAttrs = {
    'w:val': 'single',
    'w:sz': '4',
    'w:space': '0',
    'w:color': 'D0D7DE'
  }
  return el('w:tcBorders', null, [
    el('w:top', borderAttrs),
    el('w:left', borderAttrs),
    el('w:bottom', borderAttrs),
    el('w:right', borderAttrs)
  ])
}

function buildDefaultTableBorders(): XmlElement {
  const borderAttrs = {
    'w:val': 'single',
    'w:sz': '4',
    'w:space': '0',
    'w:color': 'D0D7DE'
  }
  return el('w:tblBorders', null, [
    el('w:top', borderAttrs),
    el('w:left', borderAttrs),
    el('w:bottom', borderAttrs),
    el('w:right', borderAttrs),
    el('w:insideH', borderAttrs),
    el('w:insideV', borderAttrs)
  ])
}

function collectTableRows(
  tableNode: HtmlElementNode
): { el: HtmlElementNode; inThead: boolean }[] {
  const rows: { el: HtmlElementNode; inThead: boolean }[] = []
  for (const child of tableNode.children) {
    if (child.kind !== 'element') {
      continue
    }
    const tag = child.tag.toLowerCase()
    if (tag === 'tr') {
      rows.push({ el: child, inThead: false })
    } else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
      const inThead = tag === 'thead'
      for (const grandChild of child.children) {
        if (grandChild.kind === 'element' && grandChild.tag.toLowerCase() === 'tr') {
          rows.push({ el: grandChild, inThead })
        }
      }
    }
  }
  return rows
}

function collectColgroupWidths(tableNode: HtmlElementNode): Array<number | undefined> {
  const widths: Array<number | undefined> = []
  for (const child of tableNode.children) {
    if (child.kind !== 'element') {
      continue
    }
    const tag = child.tag.toLowerCase()
    if (tag === 'col') {
      const styleMap = parseStyleMap(child.attrs.style)
      const parsed = parseCssWidth(styleMap.width ?? child.attrs.width)
      widths.push(parsed?.type === 'dxa' ? parsed.w : undefined)
    } else if (tag === 'colgroup') {
      for (const col of child.children) {
        if (col.kind === 'element' && col.tag.toLowerCase() === 'col') {
          const styleMap = parseStyleMap(col.attrs.style)
          const parsed = parseCssWidth(styleMap.width ?? col.attrs.width)
          widths.push(parsed?.type === 'dxa' ? parsed.w : undefined)
        }
      }
    }
  }
  return widths
}

interface ActiveVerticalSpan {
  colspan: number
  remaining: number
  bgHex?: string
  cellWidth?: { w: number; type: 'dxa' | 'pct' }
}

function buildTableCellProperties(opts: {
  cellWidth?: { w: number; type: 'dxa' | 'pct' }
  colspan: number
  vMerge?: 'restart' | 'continue'
  bgHex?: string
}): XmlElement {
  // Children strictly follow ECMA-376 CT_TcPr sequence order.
  const tcPrChildren: XmlElement[] = []

  if (opts.cellWidth !== undefined) {
    tcPrChildren.push(
      el('w:tcW', { 'w:w': String(opts.cellWidth.w), 'w:type': opts.cellWidth.type })
    )
  }
  if (opts.colspan > 1) {
    tcPrChildren.push(el('w:gridSpan', { 'w:val': String(opts.colspan) }))
  }
  if (opts.vMerge === 'restart') {
    tcPrChildren.push(el('w:vMerge', { 'w:val': 'restart' }))
  } else if (opts.vMerge === 'continue') {
    tcPrChildren.push(el('w:vMerge'))
  }
  tcPrChildren.push(buildDefaultCellBorders())
  if (opts.bgHex !== undefined) {
    tcPrChildren.push(
      el('w:shd', {
        'w:val': 'clear',
        'w:color': 'auto',
        'w:fill': opts.bgHex
      })
    )
  }

  return el('w:tcPr', null, tcPrChildren)
}

function buildTable(ctx: DocxWriteContext, tableNode: HtmlElementNode): XmlElement | null {
  const rowSpecs = collectTableRows(tableNode)
  if (rowSpecs.length === 0) {
    return null
  }

  const tableStyleMap = parseStyleMap(tableNode.attrs.style)
  const tableAlignment = parseAlignment(tableStyleMap)
  const colgroupWidths = collectColgroupWidths(tableNode)

  const docxRows: XmlElement[] = []
  let maxGridCols = 0

  // Map from logical column index -> active rowspan anchor covering that column.
  // All columns covered by a rowspan share the same ActiveVerticalSpan object.
  const activeSpans = new Map<number, ActiveVerticalSpan>()

  for (const { el: rowEl, inThead } of rowSpecs) {
    const cellNodes = rowEl.children.filter(
      (c): c is HtmlElementNode =>
        c.kind === 'element' && (c.tag.toLowerCase() === 'td' || c.tag.toLowerCase() === 'th')
    )
    if (cellNodes.length === 0 && activeSpans.size === 0) {
      continue
    }

    const allHeaderCells =
      cellNodes.length > 0 && (inThead || cellNodes.every((c) => c.tag.toLowerCase() === 'th'))
    const rowCells: XmlElement[] = []
    let colCursor = 0

    const emitOccupiedContinuations = (): void => {
      while (activeSpans.has(colCursor)) {
        const span = activeSpans.get(colCursor)!
        const tcPr = buildTableCellProperties({
          cellWidth: span.cellWidth,
          colspan: span.colspan,
          vMerge: 'continue',
          bgHex: span.bgHex
        })
        rowCells.push(el('w:tc', null, [tcPr, createParagraph({ children: [] })]))

        span.remaining -= 1
        for (let c = colCursor; c < colCursor + span.colspan; c += 1) {
          if (span.remaining <= 0) {
            activeSpans.delete(c)
          }
        }
        colCursor += span.colspan
      }
    }

    for (const cellEl of cellNodes) {
      emitOccupiedContinuations()

      const isTh = cellEl.tag.toLowerCase() === 'th'
      const styleMap = parseStyleMap(cellEl.attrs.style)
      const bgHex = cssColorToHex6(styleMap['background-color'])
      const cellAlign = parseAlignment(styleMap)
      const cellWidth = parseCssWidth(styleMap.width ?? cellEl.attrs.width)

      const rawColSpan = Number.parseInt(cellEl.attrs.colspan ?? '1', 10)
      const colspan = Number.isInteger(rawColSpan) && rawColSpan > 1 ? rawColSpan : 1

      const rawRowSpan = Number.parseInt(cellEl.attrs.rowspan ?? '1', 10)
      const rowspan = Number.isInteger(rawRowSpan) && rawRowSpan > 1 ? rawRowSpan : 1

      const baseFmt: InlineFormat = isTh ? { bold: true } : {}
      const cellBlocks = buildBlockChildren(ctx, cellEl.children, {
        defaultInlineFmt: baseFmt,
        defaultAlignment: cellAlign
      })
      const validBlocks = cellBlocks.filter(
        (node) => node.name === 'w:p' || node.name === 'w:tbl'
      )
      // OOXML requires every <w:tc> to contain at least one block and end with a <w:p>.
      if (validBlocks.length === 0 || validBlocks[validBlocks.length - 1]!.name !== 'w:p') {
        validBlocks.push(createParagraph({ children: [] }))
      }

      const tcPr = buildTableCellProperties({
        cellWidth,
        colspan,
        vMerge: rowspan > 1 ? 'restart' : undefined,
        bgHex
      })

      rowCells.push(el('w:tc', null, [tcPr, ...validBlocks]))

      if (rowspan > 1) {
        const span: ActiveVerticalSpan = {
          colspan,
          remaining: rowspan - 1,
          bgHex,
          cellWidth
        }
        for (let c = colCursor; c < colCursor + colspan; c += 1) {
          activeSpans.set(c, span)
        }
      } else {
        for (let c = colCursor; c < colCursor + colspan; c += 1) {
          activeSpans.delete(c)
        }
      }

      colCursor += colspan
    }

    // Emit any trailing vertically-merged continuation cells (including after ragged row gaps).
    emitOccupiedContinuations()
    const trailingCols = [...activeSpans.keys()]
      .filter((c) => c >= colCursor)
      .sort((a, b) => a - b)
    for (const targetCol of trailingCols) {
      if (!activeSpans.has(targetCol)) {
        continue
      }
      while (colCursor < targetCol) {
        rowCells.push(
          el('w:tc', null, [
            buildTableCellProperties({ colspan: 1 }),
            createParagraph({ children: [] })
          ])
        )
        colCursor += 1
      }
      emitOccupiedContinuations()
    }

    if (rowCells.length === 0) {
      continue
    }

    maxGridCols = Math.max(maxGridCols, colCursor)
    const trPr = allHeaderCells ? el('w:trPr', null, [el('w:tblHeader')]) : null
    docxRows.push(el('w:tr', null, [trPr, ...rowCells]))
  }

  if (docxRows.length === 0) {
    return null
  }

  const colCount = Math.max(1, maxGridCols)
  const defaultColTwips = Math.max(720, Math.floor(ctx.contentWidthTwips / colCount))
  const gridCols = Array.from({ length: colCount }, (_, idx) =>
    el('w:gridCol', { 'w:w': String(colgroupWidths[idx] ?? defaultColTwips) })
  )

  const tblWidthSpec = parseCssWidth(tableStyleMap.width ?? tableNode.attrs.width) ?? {
    w: 5000,
    type: 'pct' as const
  }

  // Children strictly follow ECMA-376 CT_TblPr sequence order.
  const tblPr = el('w:tblPr', null, [
    el('w:tblStyle', { 'w:val': 'TableGrid' }),
    el('w:tblW', { 'w:w': String(tblWidthSpec.w), 'w:type': tblWidthSpec.type }),
    tableAlignment !== undefined ? el('w:jc', { 'w:val': tableAlignment }) : null,
    buildDefaultTableBorders(),
    el('w:tblCellMar', null, [
      el('w:top', { 'w:w': '60', 'w:type': 'dxa' }),
      el('w:left', { 'w:w': '100', 'w:type': 'dxa' }),
      el('w:bottom', { 'w:w': '60', 'w:type': 'dxa' }),
      el('w:right', { 'w:w': '100', 'w:type': 'dxa' })
    ])
  ])

  return el('w:tbl', null, [tblPr, el('w:tblGrid', null, gridCols), ...docxRows])
}

interface BlockBuildOptions {
  defaultInlineFmt?: InlineFormat
  defaultAlignment?: WordAlignmentValue
  inBlockquote?: boolean
}

function buildListItems(
  ctx: DocxWriteContext,
  listEl: HtmlElementNode,
  numId: string,
  isOrdered: boolean,
  depth: number,
  baseFmt: InlineFormat
): XmlElement[] {
  const out: XmlElement[] = []
  const clampedDepth = Math.min(depth, 8)

  for (const child of listEl.children) {
    if (child.kind !== 'element' || child.tag.toLowerCase() !== 'li') {
      continue
    }

    const inlineBuffer: HtmlNode[] = []
    let emittedItemParagraph = false

    const flushInlineAsListParagraph = (alignment?: WordAlignmentValue): void => {
      if (inlineBuffer.length === 0) {
        return
      }
      const runs = collectInlineChildren(ctx, inlineBuffer, baseFmt)
      inlineBuffer.length = 0
      out.push(
        createParagraph({
          children: runs,
          alignment,
          numbering: { numId, level: clampedDepth }
        })
      )
      emittedItemParagraph = true
    }

    for (const liChild of child.children) {
      if (liChild.kind === 'element') {
        const subTag = liChild.tag.toLowerCase()
        if (subTag === 'ul' || subTag === 'ol') {
          flushInlineAsListParagraph()
          const nestedOrdered = subTag === 'ol'
          const nestedNumId = nestedOrdered
            ? isOrdered
              ? numId
              : allocateOrderedNumId(ctx)
            : BULLET_NUM_ID
          out.push(
            ...buildListItems(ctx, liChild, nestedNumId, nestedOrdered, depth + 1, baseFmt)
          )
          continue
        }
        if (subTag === 'p') {
          flushInlineAsListParagraph()
          const styleMap = parseStyleMap(liChild.attrs.style)
          const alignment = parseAlignment(styleMap)
          const runs = collectInlineChildren(ctx, liChild.children, baseFmt)
          out.push(
            createParagraph({
              children: runs,
              alignment,
              numbering: { numId, level: clampedDepth }
            })
          )
          emittedItemParagraph = true
          continue
        }
      }
      inlineBuffer.push(liChild)
    }

    flushInlineAsListParagraph()
    if (!emittedItemParagraph) {
      out.push(
        createParagraph({
          children: [],
          numbering: { numId, level: clampedDepth }
        })
      )
    }
  }

  return out
}

function isBlockTag(tag: string): boolean {
  return (
    tag === 'p' ||
    tag === 'h1' ||
    tag === 'h2' ||
    tag === 'h3' ||
    tag === 'h4' ||
    tag === 'h5' ||
    tag === 'h6' ||
    tag === 'blockquote' ||
    tag === 'ul' ||
    tag === 'ol' ||
    tag === 'table' ||
    tag === 'hr' ||
    tag === 'pre' ||
    tag === 'div'
  )
}

function buildBlockChildren(
  ctx: DocxWriteContext,
  nodes: HtmlNode[],
  opts?: BlockBuildOptions
): XmlElement[] {
  const out: XmlElement[] = []
  const baseFmt = opts?.defaultInlineFmt ?? {}
  const defaultAlignment = opts?.defaultAlignment
  const inBlockquote = opts?.inBlockquote ?? false
  let pendingInline: HtmlNode[] = []

  const flushPendingInline = (): void => {
    if (pendingInline.length === 0) {
      return
    }
    const runs = collectInlineChildren(ctx, pendingInline, baseFmt)
    pendingInline = []
    if (runs.length > 0) {
      out.push(
        createParagraph({
          children: runs,
          alignment: defaultAlignment,
          styleId: inBlockquote ? 'Quote' : undefined
        })
      )
    }
  }

  for (const node of nodes) {
    if (node.kind === 'text') {
      if (node.text.trim().length > 0 || pendingInline.length > 0) {
        pendingInline.push(node)
      }
      continue
    }

    const tag = node.tag.toLowerCase()
    if (!isBlockTag(tag)) {
      pendingInline.push(node)
      continue
    }

    flushPendingInline()

    const styleMap = parseStyleMap(node.attrs.style)
    const alignment = parseAlignment(styleMap) ?? defaultAlignment

    const headingStyleId = HEADING_STYLE_MAP[tag]
    if (headingStyleId !== undefined) {
      out.push(
        createParagraph({
          styleId: headingStyleId,
          alignment,
          children: collectInlineChildren(ctx, node.children, baseFmt)
        })
      )
    } else if (tag === 'p') {
      out.push(
        createParagraph({
          alignment,
          styleId: inBlockquote ? 'Quote' : undefined,
          children: collectInlineChildren(ctx, node.children, baseFmt)
        })
      )
    } else if (tag === 'blockquote') {
      out.push(
        ...buildBlockChildren(ctx, node.children, {
          defaultInlineFmt: baseFmt,
          defaultAlignment: alignment,
          inBlockquote: true
        })
      )
    } else if (tag === 'hr') {
      out.push(
        createParagraph({
          children: [],
          bottomBorder: {
            style: 'single',
            size: 6,
            space: 1,
            color: 'CCCCCC'
          }
        })
      )
    } else if (tag === 'ul') {
      out.push(...buildListItems(ctx, node, BULLET_NUM_ID, false, 0, baseFmt))
    } else if (tag === 'ol') {
      const orderedNumId = allocateOrderedNumId(ctx)
      out.push(...buildListItems(ctx, node, orderedNumId, true, 0, baseFmt))
    } else if (tag === 'table') {
      const table = buildTable(ctx, node)
      if (table !== null) {
        out.push(table)
      }
    } else if (tag === 'pre') {
      const rawCode = collectPlainText(node.children).replace(/\r\n?/g, '\n')
      const lines = rawCode.split('\n')
      for (const line of lines) {
        out.push(
          createParagraph({
            shadingFill: 'F6F8FA',
            children: [createTextRun(line, { ...baseFmt, code: true })]
          })
        )
      }
    } else if (tag === 'div') {
      out.push(
        ...buildBlockChildren(ctx, node.children, {
          defaultInlineFmt: baseFmt,
          defaultAlignment: alignment,
          inBlockquote
        })
      )
    }
  }

  flushPendingInline()
  return out
}

function normalizePageMargins(raw?: DocumentPageMargins): DocumentPageMargins {
  if (raw === undefined) {
    return DEFAULT_PAGE_MARGINS
  }
  const sanitize = (v: number, fallback: number): number =>
    Number.isFinite(v) && v >= 0 ? Math.round(v) : fallback
  return {
    top: sanitize(raw.top, DEFAULT_PAGE_MARGINS.top),
    right: sanitize(raw.right, DEFAULT_PAGE_MARGINS.right),
    bottom: sanitize(raw.bottom, DEFAULT_PAGE_MARGINS.bottom),
    left: sanitize(raw.left, DEFAULT_PAGE_MARGINS.left)
  }
}

/** Converts a `DocumentWritePayload` (TipTap HTML + optional page margins) into a `.docx` buffer. */
export async function writeDocxBuffer(payload: DocumentWritePayload): Promise<Buffer> {
  const margins = normalizePageMargins(payload.pageMargins)
  const ctx = createWriteContext(margins)
  const nodes = parseHtmlFragment(payload.html)
  const bodyChildren = buildBlockChildren(ctx, nodes)

  if (bodyChildren.length === 0) {
    bodyChildren.push(createParagraph({ children: [] }))
  }

  const zip = ZipArchive.create()
  zip.set('[Content_Types].xml', buildContentTypesXml(ctx.imageExtensions))
  zip.set('_rels/.rels', buildRootRelsXml())
  zip.set('word/_rels/document.xml.rels', buildDocumentRelsXml(ctx.rels))
  zip.set('word/styles.xml', buildStylesXml())
  zip.set('word/numbering.xml', buildNumberingXml(ctx.orderedNumIds))
  zip.set('word/document.xml', buildDocumentXml(bodyChildren, margins))

  for (const asset of ctx.media) {
    const compression =
      asset.ext === 'bmp' ? ZIP_COMPRESSION_DEFLATE : ZIP_COMPRESSION_STORE
    zip.set(asset.zipPath, asset.data, { compression })
  }

  return zip.toBuffer()
}

/** Creates a valid, minimal empty `.docx` buffer with a single blank paragraph. */
export async function createEmptyDocxBuffer(): Promise<Buffer> {
  return writeDocxBuffer({ html: '<p></p>', pageMargins: DEFAULT_PAGE_MARGINS })
}
