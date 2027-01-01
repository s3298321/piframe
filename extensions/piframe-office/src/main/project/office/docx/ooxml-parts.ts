/**
 * OOXML package part builders for native `.docx` serialization:
 * `[Content_Types].xml`, `_rels/.rels`, `word/_rels/document.xml.rels`,
 * `word/styles.xml`, `word/numbering.xml`, `word/document.xml`, and inline
 * DrawingML image runs (`w:drawing`).
 */

import type { DocumentPageMargins } from '../../../../shared/types'
import { el, serializeXml, type XmlElement } from '../ooxml'

export const NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
export const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
export const NS_WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
export const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
export const NS_PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture'
export const NS_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'
export const NS_CT = 'http://schemas.openxmlformats.org/package/2006/content-types'

export const REL_OFFICE_DOCUMENT =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument'
export const REL_STYLES =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles'
export const REL_NUMBERING =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering'
export const REL_HYPERLINK =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink'
export const REL_IMAGE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image'

const CT_RELS = 'application/vnd.openxmlformats-package.relationships+xml'
const CT_XML = 'application/xml'
const CT_DOCUMENT =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
const CT_STYLES = 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml'
const CT_NUMBERING = 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml'

export type DocxImageExtension = 'png' | 'jpeg' | 'gif' | 'bmp' | 'webp'

const IMAGE_CONTENT_TYPES: Record<DocxImageExtension, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  webp: 'image/webp'
}

export const BULLET_ABSTRACT_NUM_ID = '1'
export const ORDERED_ABSTRACT_NUM_ID = '2'
export const BULLET_NUM_ID = '1'
export const DEFAULT_ORDERED_NUM_ID = '2'

export const PAGE_WIDTH_TWIPS = 12240 // 8.5 in (US Letter)
export const PAGE_HEIGHT_TWIPS = 15840 // 11.0 in (US Letter)
export const EMU_PER_PX = 9525

export interface DocxRelationshipSpec {
  id: string
  type: string
  target: string
  targetMode?: 'External'
}

export interface InlineImageSpec {
  relId: string
  docPrId: number
  fileName: string
  widthPx: number
  heightPx: number
  alt?: string
}

/** Builds `[Content_Types].xml` declaring XML/rels defaults, image MIME extensions, and OOXML overrides. */
export function buildContentTypesXml(imageExtensions: ReadonlySet<DocxImageExtension>): string {
  const children: XmlElement[] = [
    el('Default', { Extension: 'rels', ContentType: CT_RELS }),
    el('Default', { Extension: 'xml', ContentType: CT_XML })
  ]

  const sortedExts = [...imageExtensions].sort()
  for (const ext of sortedExts) {
    children.push(el('Default', { Extension: ext, ContentType: IMAGE_CONTENT_TYPES[ext] }))
  }

  children.push(
    el('Override', { PartName: '/word/document.xml', ContentType: CT_DOCUMENT }),
    el('Override', { PartName: '/word/styles.xml', ContentType: CT_STYLES }),
    el('Override', { PartName: '/word/numbering.xml', ContentType: CT_NUMBERING })
  )

  return serializeXml(el('Types', { xmlns: NS_CT }, children), { declaration: true })
}

/** Builds package root `_rels/.rels` pointing to `word/document.xml`. */
export function buildRootRelsXml(): string {
  const root = el('Relationships', { xmlns: NS_RELS }, [
    el('Relationship', {
      Id: 'rId1',
      Type: REL_OFFICE_DOCUMENT,
      Target: 'word/document.xml'
    })
  ])
  return serializeXml(root, { declaration: true })
}

/** Builds `word/_rels/document.xml.rels` for styles, numbering, hyperlinks, and embedded media. */
export function buildDocumentRelsXml(rels: readonly DocxRelationshipSpec[]): string {
  const root = el(
    'Relationships',
    { xmlns: NS_RELS },
    rels.map((rel) =>
      el('Relationship', {
        Id: rel.id,
        Type: rel.type,
        Target: rel.target,
        TargetMode: rel.targetMode
      })
    )
  )
  return serializeXml(root, { declaration: true })
}

interface HeadingStyleSpec {
  level: 1 | 2 | 3 | 4 | 5 | 6
  sizeHalfPt: number
  color: string
  bold: boolean
  italic?: boolean
  before: number
  after: number
}

const HEADING_STYLE_SPECS: readonly HeadingStyleSpec[] = [
  { level: 1, sizeHalfPt: 32, color: '2F5496', bold: true, before: 240, after: 120 },
  { level: 2, sizeHalfPt: 26, color: '2F5496', bold: true, before: 200, after: 80 },
  { level: 3, sizeHalfPt: 24, color: '1F3763', bold: true, before: 160, after: 80 },
  { level: 4, sizeHalfPt: 22, color: '2F5496', bold: true, italic: true, before: 120, after: 40 },
  { level: 5, sizeHalfPt: 22, color: '2F5496', bold: false, before: 120, after: 40 },
  { level: 6, sizeHalfPt: 20, color: '1F3763', bold: false, before: 120, after: 40 }
]

/** Builds `word/styles.xml` with Normal, Heading1-6, Quote, ListParagraph, Hyperlink, and TableGrid styles. */
export function buildStylesXml(): string {
  const docDefaults = el('w:docDefaults', null, [
    el('w:rPrDefault', null, [
      el('w:rPr', null, [
        el('w:rFonts', {
          'w:ascii': 'Calibri',
          'w:hAnsi': 'Calibri',
          'w:cs': 'Calibri'
        }),
        el('w:sz', { 'w:val': '22' }),
        el('w:szCs', { 'w:val': '22' })
      ])
    ]),
    el('w:pPrDefault', null, [
      el('w:pPr', null, [
        el('w:spacing', { 'w:after': '160', 'w:line': '259', 'w:lineRule': 'auto' })
      ])
    ])
  ])

  const normalStyle = el('w:style', { 'w:type': 'paragraph', 'w:default': '1', 'w:styleId': 'Normal' }, [
    el('w:name', { 'w:val': 'Normal' }),
    el('w:qFormat')
  ])

  const headingStyles = HEADING_STYLE_SPECS.map((h) =>
    el('w:style', { 'w:type': 'paragraph', 'w:styleId': `Heading${h.level}` }, [
      el('w:name', { 'w:val': `heading ${h.level}` }),
      el('w:basedOn', { 'w:val': 'Normal' }),
      el('w:next', { 'w:val': 'Normal' }),
      el('w:qFormat'),
      el('w:pPr', null, [
        el('w:keepNext'),
        el('w:keepLines'),
        el('w:spacing', { 'w:before': String(h.before), 'w:after': String(h.after) }),
        el('w:outlineLvl', { 'w:val': String(h.level - 1) })
      ]),
      el('w:rPr', null, [
        h.bold ? el('w:b') : null,
        h.bold ? el('w:bCs') : null,
        h.italic ? el('w:i') : null,
        h.italic ? el('w:iCs') : null,
        el('w:color', { 'w:val': h.color }),
        el('w:sz', { 'w:val': String(h.sizeHalfPt) }),
        el('w:szCs', { 'w:val': String(h.sizeHalfPt) })
      ])
    ])
  )

  const quoteStyle = el('w:style', { 'w:type': 'paragraph', 'w:styleId': 'Quote' }, [
    el('w:name', { 'w:val': 'Quote' }),
    el('w:basedOn', { 'w:val': 'Normal' }),
    el('w:next', { 'w:val': 'Normal' }),
    el('w:qFormat'),
    el('w:pPr', null, [
      el('w:pBdr', null, [
        el('w:left', {
          'w:val': 'single',
          'w:sz': '12',
          'w:space': '8',
          'w:color': 'CCCCCC'
        })
      ]),
      el('w:ind', { 'w:left': '720' })
    ]),
    el('w:rPr', null, [
      el('w:i'),
      el('w:iCs'),
      el('w:color', { 'w:val': '555555' })
    ])
  ])

  const listParagraphStyle = el('w:style', { 'w:type': 'paragraph', 'w:styleId': 'ListParagraph' }, [
    el('w:name', { 'w:val': 'List Paragraph' }),
    el('w:basedOn', { 'w:val': 'Normal' }),
    el('w:qFormat'),
    el('w:pPr', null, [
      el('w:ind', { 'w:left': '720' }),
      el('w:contextualSpacing')
    ])
  ])

  const hyperlinkStyle = el('w:style', { 'w:type': 'character', 'w:styleId': 'Hyperlink' }, [
    el('w:name', { 'w:val': 'Hyperlink' }),
    el('w:rPr', null, [
      el('w:color', { 'w:val': '0563C1' }),
      el('w:u', { 'w:val': 'single' })
    ])
  ])

  const tableBorderAttrs = {
    'w:val': 'single',
    'w:sz': '4',
    'w:space': '0',
    'w:color': 'D0D7DE'
  }
  const tableGridStyle = el('w:style', { 'w:type': 'table', 'w:styleId': 'TableGrid' }, [
    el('w:name', { 'w:val': 'Table Grid' }),
    el('w:tblPr', null, [
      el('w:tblBorders', null, [
        el('w:top', tableBorderAttrs),
        el('w:left', tableBorderAttrs),
        el('w:bottom', tableBorderAttrs),
        el('w:right', tableBorderAttrs),
        el('w:insideH', tableBorderAttrs),
        el('w:insideV', tableBorderAttrs)
      ])
    ])
  ])

  const root = el('w:styles', { 'xmlns:w': NS_W, 'xmlns:r': NS_R }, [
    docDefaults,
    normalStyle,
    ...headingStyles,
    quoteStyle,
    listParagraphStyle,
    hyperlinkStyle,
    tableGridStyle
  ])

  return serializeXml(root, { declaration: true })
}

/** Builds `word/numbering.xml` supporting 9 levels of bullet and ordered lists. */
export function buildNumberingXml(orderedNumIds: readonly string[]): string {
  const bulletChars = ['\u2022', '\u25e6', '\u25aa']
  const orderedFormats = ['decimal', 'lowerLetter', 'lowerRoman']

  const bulletLevels = Array.from({ length: 9 }, (_, level) =>
    el('w:lvl', { 'w:ilvl': String(level) }, [
      el('w:start', { 'w:val': '1' }),
      el('w:numFmt', { 'w:val': 'bullet' }),
      el('w:lvlText', { 'w:val': bulletChars[level % bulletChars.length]! }),
      el('w:lvlJc', { 'w:val': 'left' }),
      el('w:pPr', null, [
        el('w:ind', { 'w:left': String(720 * (level + 1)), 'w:hanging': '360' })
      ])
    ])
  )

  const orderedLevels = Array.from({ length: 9 }, (_, level) =>
    el('w:lvl', { 'w:ilvl': String(level) }, [
      el('w:start', { 'w:val': '1' }),
      el('w:numFmt', { 'w:val': orderedFormats[level % orderedFormats.length]! }),
      el('w:lvlText', { 'w:val': `%${level + 1}.` }),
      el('w:lvlJc', { 'w:val': 'left' }),
      el('w:pPr', null, [
        el('w:ind', { 'w:left': String(720 * (level + 1)), 'w:hanging': '360' })
      ])
    ])
  )

  const bulletAbstract = el(
    'w:abstractNum',
    { 'w:abstractNumId': BULLET_ABSTRACT_NUM_ID },
    bulletLevels
  )
  const orderedAbstract = el(
    'w:abstractNum',
    { 'w:abstractNumId': ORDERED_ABSTRACT_NUM_ID },
    orderedLevels
  )

  const bulletNum = el('w:num', { 'w:numId': BULLET_NUM_ID }, [
    el('w:abstractNumId', { 'w:val': BULLET_ABSTRACT_NUM_ID })
  ])

  const effectiveOrderedIds =
    orderedNumIds.length > 0 ? orderedNumIds : [DEFAULT_ORDERED_NUM_ID]

  const orderedNums = effectiveOrderedIds.map((numId) =>
    el('w:num', { 'w:numId': numId }, [
      el('w:abstractNumId', { 'w:val': ORDERED_ABSTRACT_NUM_ID }),
      el('w:lvlOverride', { 'w:ilvl': '0' }, [
        el('w:startOverride', { 'w:val': '1' })
      ])
    ])
  )

  const root = el('w:numbering', { 'xmlns:w': NS_W, 'xmlns:r': NS_R }, [
    bulletAbstract,
    orderedAbstract,
    bulletNum,
    ...orderedNums
  ])

  return serializeXml(root, { declaration: true })
}

/** Builds a `<w:r><w:drawing>...</w:drawing></w:r>` element for an inline embedded image. */
export function buildInlineImageRun(spec: InlineImageSpec): XmlElement {
  const cx = String(Math.max(1, Math.round(spec.widthPx * EMU_PER_PX)))
  const cy = String(Math.max(1, Math.round(spec.heightPx * EMU_PER_PX)))
  const docPrName = spec.alt && spec.alt.length > 0 ? spec.alt : spec.fileName
  const descrAttr = spec.alt && spec.alt.length > 0 ? spec.alt : undefined

  return el('w:r', null, [
    el('w:drawing', null, [
      el('wp:inline', { distT: '0', distB: '0', distL: '0', distR: '0' }, [
        el('wp:extent', { cx, cy }),
        el('wp:effectExtent', { l: '0', t: '0', r: '0', b: '0' }),
        el('wp:docPr', {
          id: String(spec.docPrId),
          name: docPrName,
          descr: descrAttr,
          title: descrAttr
        }),
        el('wp:cNvGraphicFramePr', null, [
          el('a:graphicFrameLocks', { 'xmlns:a': NS_A, noChangeAspect: '1' })
        ]),
        el('a:graphic', { 'xmlns:a': NS_A }, [
          el(
            'a:graphicData',
            { uri: NS_PIC },
            [
              el('pic:pic', { 'xmlns:pic': NS_PIC }, [
                el('pic:nvPicPr', null, [
                  el('pic:cNvPr', {
                    id: String(spec.docPrId),
                    name: spec.fileName,
                    descr: descrAttr
                  }),
                  el('pic:cNvPicPr')
                ]),
                el('pic:blipFill', null, [
                  el('a:blip', { 'r:embed': spec.relId }),
                  el('a:stretch', null, [el('a:fillRect')])
                ]),
                el('pic:spPr', null, [
                  el('a:xfrm', null, [
                    el('a:off', { x: '0', y: '0' }),
                    el('a:ext', { cx, cy })
                  ]),
                  el('a:prstGeom', { prst: 'rect' }, [el('a:avLst')])
                ])
              ])
            ]
          )
        ])
      ])
    ])
  ])
}

/** Wraps body elements and section page margins into a complete `word/document.xml` string. */
export function buildDocumentXml(
  bodyChildren: readonly XmlElement[],
  margins: DocumentPageMargins
): string {
  const sectPr = el('w:sectPr', null, [
    el('w:pgSz', {
      'w:w': String(PAGE_WIDTH_TWIPS),
      'w:h': String(PAGE_HEIGHT_TWIPS)
    }),
    el('w:pgMar', {
      'w:top': String(margins.top),
      'w:right': String(margins.right),
      'w:bottom': String(margins.bottom),
      'w:left': String(margins.left),
      'w:header': '720',
      'w:footer': '720',
      'w:gutter': '0'
    })
  ])

  const doc = el(
    'w:document',
    {
      'xmlns:w': NS_W,
      'xmlns:r': NS_R,
      'xmlns:wp': NS_WP,
      'xmlns:a': NS_A,
      'xmlns:pic': NS_PIC
    },
    [el('w:body', null, [...bodyChildren, sectPr])]
  )

  return serializeXml(doc, { declaration: true })
}
