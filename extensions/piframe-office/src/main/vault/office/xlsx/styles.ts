/**
 * Native OOXML `xl/styles.xml` and `xl/theme/theme1.xml` parser, serializer,
 * and in-place style patcher.
 */

import type {
  SpreadsheetBorderSide,
  SpreadsheetBorderStyle,
  SpreadsheetCellBorders,
  SpreadsheetCellStyle,
  SpreadsheetDifferentialStyle,
  SpreadsheetVerticalAlign
} from '../../../../shared/types'
import {
  type XmlElement,
  el,
  getLocalName,
  serializeXml
} from '../ooxml'
import {
  BUILTIN_NUMFMTS,
  DEFAULT_INDEXED_COLORS,
  DEFAULT_THEME_COLORS,
  NS_SPREADSHEETML,
  applyColorTint,
  argbToHex,
  findChildLocal,
  findChildrenLocal,
  getAttrLocal,
  hexToArgb,
  parseOoxmlBool
} from './types'

export interface ParsedFontInfo {
  name?: string
  size?: number
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  color?: string
  /** True when the font's color is an un-tinted default dark1 theme color (`theme="1"`). */
  isDefaultThemeColor: boolean
}

export interface ParsedFillInfo {
  patternType: string
  fgColor?: string
  bgColor?: string
}

export interface ParsedBorderSide {
  style: string
  color?: string
  /** True when the side color is absent, automatic (`auto="1"` / `indexed="64"`), or un-tinted `theme="1"`. */
  isDefaultThemeColor: boolean
}

export interface ParsedBorderInfo {
  left?: ParsedBorderSide
  right?: ParsedBorderSide
  top?: ParsedBorderSide
  bottom?: ParsedBorderSide
  diagonal?: ParsedBorderSide
}

export interface ParsedAlignmentInfo {
  horizontal?: string
  vertical?: string
  wrapText: boolean
  indent?: number
}

export interface ParsedCellXfInfo {
  numFmtId: number
  fontId: number
  fillId: number
  borderId: number
  xfId: number
  applyFont?: boolean
  applyFill?: boolean
  applyBorder?: boolean
  applyAlignment?: boolean
  applyNumberFormat?: boolean
  alignment?: ParsedAlignmentInfo
}

// Canonical child order inside <font> per ECMA-376 CT_Font.
const FONT_CHILD_ORDER: Readonly<Record<string, number>> = {
  b: 1,
  i: 2,
  strike: 3,
  condense: 4,
  extend: 5,
  outline: 6,
  shadow: 7,
  u: 8,
  vertAlign: 9,
  sz: 10,
  color: 11,
  name: 12,
  family: 13,
  charset: 14,
  scheme: 15
}

// Canonical child order inside <styleSheet> per ECMA-376 CT_Stylesheet.
const STYLESHEET_CHILD_ORDER: Readonly<Record<string, number>> = {
  numFmts: 1,
  fonts: 2,
  fills: 3,
  borders: 4,
  cellStyleXfs: 5,
  cellXfs: 6,
  cellStyles: 7,
  dxfs: 8,
  tableStyles: 9,
  colors: 10,
  extLst: 11
}

// SpreadsheetML theme index -> DrawingML <a:clrScheme> element name.
const THEME_INDEX_TO_SCHEME_NAME: readonly string[] = [
  'lt1',
  'dk1',
  'lt2',
  'dk2',
  'accent1',
  'accent2',
  'accent3',
  'accent4',
  'accent5',
  'accent6',
  'hlink',
  'folHlink'
]

/** Parses `xl/theme/theme1.xml` into a 12-color palette in SpreadsheetML theme index order. */
export function parseThemeColors(themeRoot: XmlElement | null): string[] {
  const palette = [...DEFAULT_THEME_COLORS]
  if (themeRoot === null) {
    return palette
  }

  const themeElements = findChildLocal(themeRoot, 'themeElements')
  const clrScheme = findChildLocal(themeElements, 'clrScheme')
  if (clrScheme === undefined) {
    return palette
  }

  for (let idx = 0; idx < THEME_INDEX_TO_SCHEME_NAME.length; idx += 1) {
    const schemeName = THEME_INDEX_TO_SCHEME_NAME[idx]!
    const slot = findChildLocal(clrScheme, schemeName)
    if (slot === undefined) {
      continue
    }
    const srgb = findChildLocal(slot, 'srgbClr')
    const sysClr = findChildLocal(slot, 'sysClr')
    const rawHex = getAttrLocal(srgb, 'val') ?? getAttrLocal(sysClr, 'lastClr')
    const resolved = argbToHex(rawHex)
    if (resolved !== undefined) {
      palette[idx] = resolved
    }
  }

  return palette
}

function cloneElement(node: XmlElement): XmlElement {
  return {
    type: 'element',
    name: node.name,
    attrs: { ...node.attrs },
    children: node.children.map((child) =>
      child.type === 'text' ? { type: 'text', text: child.text } : cloneElement(child)
    )
  }
}

function canonicalXmlKey(node: XmlElement): string {
  const sortedAttrs: Record<string, string> = {}
  for (const key of Object.keys(node.attrs).sort()) {
    sortedAttrs[key] = node.attrs[key]!
  }
  const normalized: XmlElement = {
    type: 'element',
    name: node.name,
    attrs: sortedAttrs,
    children: node.children.map((c) =>
      c.type === 'element' ? normalizeForKey(c) : { type: 'text', text: c.text }
    )
  }
  return serializeXml(normalized)
}

function normalizeForKey(node: XmlElement): XmlElement {
  const sortedAttrs: Record<string, string> = {}
  for (const key of Object.keys(node.attrs).sort()) {
    sortedAttrs[key] = node.attrs[key]!
  }
  return {
    type: 'element',
    name: node.name,
    attrs: sortedAttrs,
    children: node.children.map((c) =>
      c.type === 'element' ? normalizeForKey(c) : { type: 'text', text: c.text }
    )
  }
}

function resolveColorElement(
  colorEl: XmlElement | undefined,
  themeColors: readonly string[],
  indexedColors: readonly string[]
): { hex?: string; isDefaultDarkTheme: boolean } {
  if (colorEl === undefined) {
    return { isDefaultDarkTheme: false }
  }
  const autoAttr = getAttrLocal(colorEl, 'auto')
  if (autoAttr !== undefined && parseOoxmlBool(autoAttr, false)) {
    return { isDefaultDarkTheme: false }
  }

  const tintRaw = getAttrLocal(colorEl, 'tint')
  const tint = tintRaw !== undefined ? Number.parseFloat(tintRaw) : 0
  const hasTint = tintRaw !== undefined && Number.isFinite(tint) && tint !== 0

  const rgbAttr = getAttrLocal(colorEl, 'rgb')
  if (rgbAttr !== undefined) {
    const hex = argbToHex(rgbAttr)
    return {
      hex: hex !== undefined && hasTint ? applyColorTint(hex, tint) : hex,
      isDefaultDarkTheme: false
    }
  }

  const themeAttr = getAttrLocal(colorEl, 'theme')
  if (themeAttr !== undefined) {
    const themeIdx = Number.parseInt(themeAttr, 10)
    if (Number.isInteger(themeIdx) && themeIdx >= 0 && themeIdx < themeColors.length) {
      const base = themeColors[themeIdx]!
      const hex = hasTint ? applyColorTint(base, tint) : base
      return {
        hex,
        isDefaultDarkTheme: themeIdx === 1 && !hasTint
      }
    }
  }

  const indexedAttr = getAttrLocal(colorEl, 'indexed')
  if (indexedAttr !== undefined) {
    const idx = Number.parseInt(indexedAttr, 10)
    // Indices 64 (system foreground) and 65 (system background) are automatic.
    if (Number.isInteger(idx) && idx >= 0 && idx < indexedColors.length) {
      const base = indexedColors[idx]!
      const hex = hasTint ? applyColorTint(base, tint) : base
      return { hex, isDefaultDarkTheme: false }
    }
  }

  return { isDefaultDarkTheme: false }
}

function parseFontElement(
  fontEl: XmlElement,
  themeColors: readonly string[],
  indexedColors: readonly string[]
): ParsedFontInfo {
  const bEl = findChildLocal(fontEl, 'b')
  const iEl = findChildLocal(fontEl, 'i')
  const uEl = findChildLocal(fontEl, 'u')
  const strikeEl = findChildLocal(fontEl, 'strike')
  const szEl = findChildLocal(fontEl, 'sz')
  const nameEl = findChildLocal(fontEl, 'name')
  const colorEl = findChildLocal(fontEl, 'color')

  const bold = bEl !== undefined && parseOoxmlBool(getAttrLocal(bEl, 'val'), true)
  const italic = iEl !== undefined && parseOoxmlBool(getAttrLocal(iEl, 'val'), true)
  const uVal = getAttrLocal(uEl, 'val')
  const underline =
    uEl !== undefined &&
    (uVal === undefined || (uVal.toLowerCase() !== 'none' && uVal !== '0' && uVal.toLowerCase() !== 'false'))
  const strike = strikeEl !== undefined && parseOoxmlBool(getAttrLocal(strikeEl, 'val'), true)

  const szRaw = getAttrLocal(szEl, 'val')
  const size = szRaw !== undefined && Number.isFinite(Number.parseFloat(szRaw))
    ? Number.parseFloat(szRaw)
    : undefined
  const name = getAttrLocal(nameEl, 'val')

  const resolvedColor = resolveColorElement(colorEl, themeColors, indexedColors)

  return {
    name,
    size,
    bold,
    italic,
    underline,
    strike,
    color: resolvedColor.hex,
    isDefaultThemeColor: resolvedColor.isDefaultDarkTheme
  }
}

function parseFillElement(
  fillEl: XmlElement,
  themeColors: readonly string[],
  indexedColors: readonly string[]
): ParsedFillInfo {
  const patternFill = findChildLocal(fillEl, 'patternFill')
  if (patternFill === undefined) {
    return { patternType: 'none' }
  }
  const patternType = getAttrLocal(patternFill, 'patternType') ?? 'none'
  const fg = resolveColorElement(findChildLocal(patternFill, 'fgColor'), themeColors, indexedColors)
  const bg = resolveColorElement(findChildLocal(patternFill, 'bgColor'), themeColors, indexedColors)
  return {
    patternType,
    fgColor: fg.hex,
    bgColor: bg.hex
  }
}

function parseBorderElement(
  borderEl: XmlElement,
  themeColors: readonly string[],
  indexedColors: readonly string[]
): ParsedBorderInfo {
  const readSide = (sideName: string): ParsedBorderSide | undefined => {
    const sideEl = findChildLocal(borderEl, sideName)
    if (sideEl === undefined) return undefined
    const style = getAttrLocal(sideEl, 'style')
    if (style === undefined || style === 'none' || style.length === 0) return undefined
    const colorEl = findChildLocal(sideEl, 'color')
    const resolved = resolveColorElement(colorEl, themeColors, indexedColors)
    const autoAttr = getAttrLocal(colorEl, 'auto')
    const indexedAttr = getAttrLocal(colorEl, 'indexed')
    const isDefaultThemeColor =
      colorEl === undefined ||
      (autoAttr !== undefined && parseOoxmlBool(autoAttr, false)) ||
      indexedAttr === '64' ||
      resolved.isDefaultDarkTheme
    return { style, color: resolved.hex, isDefaultThemeColor }
  }

  return {
    left: readSide('left'),
    right: readSide('right'),
    top: readSide('top'),
    bottom: readSide('bottom'),
    diagonal: readSide('diagonal')
  }
}

function parseCellXfElement(xfEl: XmlElement): ParsedCellXfInfo {
  const parseIntAttr = (name: string, fallback = 0): number => {
    const raw = getAttrLocal(xfEl, name)
    if (raw === undefined) return fallback
    const parsed = Number.parseInt(raw, 10)
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback
  }
  const parseOptionalBool = (name: string): boolean | undefined => {
    const raw = getAttrLocal(xfEl, name)
    return raw !== undefined ? parseOoxmlBool(raw, true) : undefined
  }

  const alignEl = findChildLocal(xfEl, 'alignment')
  let alignment: ParsedAlignmentInfo | undefined
  if (alignEl !== undefined) {
    const indentRaw = getAttrLocal(alignEl, 'indent')
    const indentParsed = indentRaw !== undefined ? Number.parseInt(indentRaw, 10) : NaN
    alignment = {
      horizontal: getAttrLocal(alignEl, 'horizontal'),
      vertical: getAttrLocal(alignEl, 'vertical'),
      wrapText: parseOoxmlBool(getAttrLocal(alignEl, 'wrapText'), false),
      indent:
        Number.isInteger(indentParsed) && indentParsed > 0
          ? Math.min(15, indentParsed)
          : undefined
    }
  }

  return {
    numFmtId: parseIntAttr('numFmtId', 0),
    fontId: parseIntAttr('fontId', 0),
    fillId: parseIntAttr('fillId', 0),
    borderId: parseIntAttr('borderId', 0),
    xfId: parseIntAttr('xfId', 0),
    applyFont: parseOptionalBool('applyFont'),
    applyFill: parseOptionalBool('applyFill'),
    applyBorder: parseOptionalBool('applyBorder'),
    applyAlignment: parseOptionalBool('applyAlignment'),
    applyNumberFormat: parseOptionalBool('applyNumberFormat'),
    alignment
  }
}

const VALID_BORDER_STYLE_SET = new Set<SpreadsheetBorderStyle>([
  'thin',
  'medium',
  'thick',
  'dashed',
  'dotted',
  'double'
])

function mapOoxmlBorderStyle(raw: string | undefined): SpreadsheetBorderStyle | undefined {
  if (!raw || raw === 'none') return undefined
  if (VALID_BORDER_STYLE_SET.has(raw as SpreadsheetBorderStyle)) {
    return raw as SpreadsheetBorderStyle
  }
  if (raw === 'hair') return 'thin'
  if (
    raw === 'mediumDashed' ||
    raw === 'dashDot' ||
    raw === 'mediumDashDot' ||
    raw === 'dashDotDot' ||
    raw === 'mediumDashDotDot' ||
    raw === 'slantDashDot'
  ) {
    return 'dashed'
  }
  return undefined
}

function mapOoxmlVerticalAlign(raw: string | undefined): SpreadsheetVerticalAlign | undefined {
  if (raw === 'top') return 'top'
  if (raw === 'center') return 'middle'
  if (raw === 'bottom') return 'bottom'
  return undefined
}

function normalizeBorderSide(
  side: SpreadsheetBorderSide | undefined
): SpreadsheetBorderSide | undefined {
  if (!side || !VALID_BORDER_STYLE_SET.has(side.style)) return undefined
  const argb = hexToArgb(side.color)
  const hex = argbToHex(argb)
  return hex !== undefined ? { style: side.style, color: hex } : { style: side.style }
}

function borderSidesEqual(
  a: SpreadsheetBorderSide | undefined,
  b: SpreadsheetBorderSide | undefined
): boolean {
  if (a === undefined && b === undefined) return true
  if (a === undefined || b === undefined) return false
  return a.style === b.style && a.color === b.color
}

function bordersEqual(
  a: SpreadsheetCellBorders | undefined,
  b: SpreadsheetCellBorders | undefined
): boolean {
  if (a === undefined && b === undefined) return true
  if (a === undefined || b === undefined) return false
  return (
    borderSidesEqual(a.top, b.top) &&
    borderSidesEqual(a.right, b.right) &&
    borderSidesEqual(a.bottom, b.bottom) &&
    borderSidesEqual(a.left, b.left)
  )
}

function normalizeModeledStyle(style: SpreadsheetCellStyle | undefined): SpreadsheetCellStyle | undefined {
  if (style === undefined) {
    return undefined
  }
  const out: SpreadsheetCellStyle = {}
  let hasAny = false

  if (style.bold === true) {
    out.bold = true
    hasAny = true
  }
  if (style.italic === true) {
    out.italic = true
    hasAny = true
  }
  if (style.underline === true) {
    out.underline = true
    hasAny = true
  }
  if (style.strike === true) {
    out.strike = true
    hasAny = true
  }
  if (typeof style.fontSize === 'number' && Number.isFinite(style.fontSize) && style.fontSize > 0) {
    out.fontSize = Math.round(Math.min(72, Math.max(6, style.fontSize)) * 2) / 2
    hasAny = true
  }
  if (typeof style.fontFamily === 'string' && style.fontFamily.trim().length > 0) {
    out.fontFamily = style.fontFamily.trim().slice(0, 80)
    hasAny = true
  }
  const colorArgb = hexToArgb(style.color)
  const colorHex = argbToHex(colorArgb)
  if (colorHex !== undefined) {
    out.color = colorHex
    hasAny = true
  }
  const fillArgb = hexToArgb(style.fill)
  const fillHex = argbToHex(fillArgb)
  if (fillHex !== undefined) {
    out.fill = fillHex
    hasAny = true
  }
  if (style.align === 'left' || style.align === 'center' || style.align === 'right') {
    out.align = style.align
    hasAny = true
  }
  if (style.valign === 'top' || style.valign === 'middle' || style.valign === 'bottom') {
    out.valign = style.valign
    hasAny = true
  }
  if (typeof style.indent === 'number' && Number.isFinite(style.indent)) {
    const clamped = Math.min(15, Math.max(0, Math.floor(style.indent)))
    if (clamped > 0) {
      out.indent = clamped
      hasAny = true
    }
  }
  if (style.wrap === true) {
    out.wrap = true
    hasAny = true
  }
  if (typeof style.numFmt === 'string' && style.numFmt.length > 0 && style.numFmt !== 'General') {
    out.numFmt = style.numFmt
    hasAny = true
  }
  if (style.borders !== undefined) {
    const b: SpreadsheetCellBorders = {}
    const top = normalizeBorderSide(style.borders.top)
    const right = normalizeBorderSide(style.borders.right)
    const bottom = normalizeBorderSide(style.borders.bottom)
    const left = normalizeBorderSide(style.borders.left)
    if (top) b.top = top
    if (right) b.right = right
    if (bottom) b.bottom = bottom
    if (left) b.left = left
    if (Object.keys(b).length > 0) {
      out.borders = b
      hasAny = true
    }
  }

  return hasAny ? out : undefined
}

function modeledStylesEqual(
  a: SpreadsheetCellStyle | undefined,
  b: SpreadsheetCellStyle | undefined
): boolean {
  if (a === undefined && b === undefined) return true
  if (a === undefined || b === undefined) return false
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strike === b.strike &&
    a.fontSize === b.fontSize &&
    a.fontFamily === b.fontFamily &&
    a.color === b.color &&
    a.fill === b.fill &&
    a.align === b.align &&
    a.valign === b.valign &&
    a.indent === b.indent &&
    a.wrap === b.wrap &&
    a.numFmt === b.numFmt &&
    bordersEqual(a.borders, b.borders)
  )
}

function sortFontChildren(fontEl: XmlElement): void {
  fontEl.children.sort((a, b) => {
    const aOrder = a.type === 'element' ? (FONT_CHILD_ORDER[getLocalName(a.name)] ?? 99) : 100
    const bOrder = b.type === 'element' ? (FONT_CHILD_ORDER[getLocalName(b.name)] ?? 99) : 100
    return aOrder - bOrder
  })
}

/**
 * Stateful OOXML `xl/styles.xml` model supporting high-fidelity reading,
 * clean creation from scratch, and non-destructive in-place style patching.
 */
export class StyleBook {
  private readonly rootAttrs: Record<string, string>
  private readonly extraChildren: XmlElement[]
  private readonly themeColors: string[]
  private readonly indexedColors: string[]

  private readonly numFmtsMap = new Map<number, string>()
  private readonly customNumFmts = new Map<number, string>()
  private readonly formatCodeToId = new Map<string, number>()

  private readonly fontElements: XmlElement[] = []
  private readonly parsedFonts: ParsedFontInfo[] = []
  private readonly fontKeyToIndex = new Map<string, number>()

  private readonly fillElements: XmlElement[] = []
  private readonly parsedFills: ParsedFillInfo[] = []
  private readonly fillKeyToIndex = new Map<string, number>()

  private readonly borderElements: XmlElement[] = []
  private readonly parsedBorders: ParsedBorderInfo[] = []
  private readonly borderKeyToIndex = new Map<string, number>()

  private readonly cellXfElements: XmlElement[] = []
  private readonly parsedCellXfs: ParsedCellXfInfo[] = []
  private readonly cellXfKeyToIndex = new Map<string, number>()

  private readonly dxfElements: XmlElement[] = []
  private readonly parsedDxfs: SpreadsheetDifferentialStyle[] = []
  private readonly dxfKeyToIndex = new Map<string, number>()

  private constructor(
    rootAttrs: Record<string, string>,
    extraChildren: XmlElement[],
    themeColors: string[],
    indexedColors: string[]
  ) {
    this.rootAttrs = rootAttrs
    this.extraChildren = extraChildren
    this.themeColors = themeColors
    this.indexedColors = indexedColors

    for (const [idStr, code] of Object.entries(BUILTIN_NUMFMTS)) {
      const id = Number.parseInt(idStr, 10)
      this.numFmtsMap.set(id, code)
      if (!this.formatCodeToId.has(code)) {
        this.formatCodeToId.set(code, id)
      }
    }
  }

  /** Creates a valid minimal OOXML StyleBook suitable for a brand-new `.xlsx` file. */
  static createEmpty(themeColors?: string[]): StyleBook {
    const book = new StyleBook(
      { xmlns: NS_SPREADSHEETML },
      [
        el('cellStyleXfs', { count: 1 }, [
          el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0 })
        ]),
        el('cellStyles', { count: 1 }, [
          el('cellStyle', { name: 'Normal', xfId: 0, builtinId: 0 })
        ])
      ],
      themeColors ? [...themeColors] : [...DEFAULT_THEME_COLORS],
      [...DEFAULT_INDEXED_COLORS]
    )

    // Default font (index 0)
    book.registerFontElement(
      el('font', null, [el('sz', { val: 11 }), el('name', { val: 'Calibri' })])
    )

    // Required Excel default fills: index 0 = none, index 1 = gray125
    book.registerFillElement(el('fill', null, [el('patternFill', { patternType: 'none' })]))
    book.registerFillElement(el('fill', null, [el('patternFill', { patternType: 'gray125' })]))

    // Default empty border (index 0)
    book.registerBorderElement(
      el('border', null, [
        el('left'),
        el('right'),
        el('top'),
        el('bottom'),
        el('diagonal')
      ])
    )

    // Default cellXf (index 0)
    book.registerCellXfElement(
      el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0, xfId: 0 })
    )

    return book
  }

  /** Parses an existing `xl/styles.xml` root element into a `StyleBook`. */
  static fromXml(stylesRoot: XmlElement | null, themeColors?: string[]): StyleBook {
    if (stylesRoot === null) {
      return StyleBook.createEmpty(themeColors)
    }

    const resolvedTheme = themeColors ? [...themeColors] : [...DEFAULT_THEME_COLORS]
    const indexedColors = [...DEFAULT_INDEXED_COLORS]

    const colorsEl = findChildLocal(stylesRoot, 'colors')
    const indexedEl = findChildLocal(colorsEl, 'indexedColors')
    if (indexedEl !== undefined) {
      const rgbEls = findChildrenLocal(indexedEl, 'rgbColor')
      for (let i = 0; i < rgbEls.length && i < 64; i += 1) {
        const hex = argbToHex(getAttrLocal(rgbEls[i], 'rgb'))
        if (hex !== undefined) {
          indexedColors[i] = hex
        }
      }
    }

    const managedNames = new Set(['numFmts', 'fonts', 'fills', 'borders', 'cellXfs', 'dxfs'])
    const extraChildren: XmlElement[] = []
    for (const child of stylesRoot.children) {
      if (child.type === 'element' && !managedNames.has(getLocalName(child.name))) {
        extraChildren.push(cloneElement(child))
      }
    }

    const book = new StyleBook(
      { ...stylesRoot.attrs },
      extraChildren,
      resolvedTheme,
      indexedColors
    )

    // Custom number formats
    const numFmtsEl = findChildLocal(stylesRoot, 'numFmts')
    if (numFmtsEl !== undefined) {
      for (const nfEl of findChildrenLocal(numFmtsEl, 'numFmt')) {
        const idRaw = getAttrLocal(nfEl, 'numFmtId')
        const code = getAttrLocal(nfEl, 'formatCode')
        if (idRaw !== undefined && code !== undefined) {
          const id = Number.parseInt(idRaw, 10)
          if (Number.isInteger(id) && id >= 0) {
            book.numFmtsMap.set(id, code)
            book.customNumFmts.set(id, code)
            book.formatCodeToId.set(code, id)
          }
        }
      }
    }

    // Fonts
    const fontsEl = findChildLocal(stylesRoot, 'fonts')
    if (fontsEl !== undefined) {
      for (const fEl of findChildrenLocal(fontsEl, 'font')) {
        book.registerFontElement(cloneElement(fEl))
      }
    }
    if (book.fontElements.length === 0) {
      book.registerFontElement(
        el('font', null, [el('sz', { val: 11 }), el('name', { val: 'Calibri' })])
      )
    }

    // Fills
    const fillsEl = findChildLocal(stylesRoot, 'fills')
    if (fillsEl !== undefined) {
      for (const fillEl of findChildrenLocal(fillsEl, 'fill')) {
        book.registerFillElement(cloneElement(fillEl))
      }
    }
    if (book.fillElements.length === 0) {
      book.registerFillElement(el('fill', null, [el('patternFill', { patternType: 'none' })]))
    }
    if (book.fillElements.length === 1) {
      book.registerFillElement(el('fill', null, [el('patternFill', { patternType: 'gray125' })]))
    }

    // Borders
    const bordersEl = findChildLocal(stylesRoot, 'borders')
    if (bordersEl !== undefined) {
      for (const bEl of findChildrenLocal(bordersEl, 'border')) {
        book.registerBorderElement(cloneElement(bEl))
      }
    }
    if (book.borderElements.length === 0) {
      book.registerBorderElement(
        el('border', null, [el('left'), el('right'), el('top'), el('bottom'), el('diagonal')])
      )
    }

    // CellXfs
    const cellXfsEl = findChildLocal(stylesRoot, 'cellXfs')
    if (cellXfsEl !== undefined) {
      for (const xfEl of findChildrenLocal(cellXfsEl, 'xf')) {
        book.registerCellXfElement(cloneElement(xfEl))
      }
    }
    if (book.cellXfElements.length === 0) {
      book.registerCellXfElement(
        el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0, xfId: 0 })
      )
    }

    // Differential formats (<dxfs>) for conditional formatting / tables
    const dxfsEl = findChildLocal(stylesRoot, 'dxfs')
    if (dxfsEl !== undefined) {
      for (const dxfEl of findChildrenLocal(dxfsEl, 'dxf')) {
        book.registerDxfElement(cloneElement(dxfEl))
      }
    }

    return book
  }

  private registerFontElement(fontEl: XmlElement): number {
    const idx = this.fontElements.length
    this.fontElements.push(fontEl)
    this.parsedFonts.push(parseFontElement(fontEl, this.themeColors, this.indexedColors))
    const key = canonicalXmlKey(fontEl)
    if (!this.fontKeyToIndex.has(key)) {
      this.fontKeyToIndex.set(key, idx)
    }
    return idx
  }

  private registerFillElement(fillEl: XmlElement): number {
    const idx = this.fillElements.length
    this.fillElements.push(fillEl)
    this.parsedFills.push(parseFillElement(fillEl, this.themeColors, this.indexedColors))
    const key = canonicalXmlKey(fillEl)
    if (!this.fillKeyToIndex.has(key)) {
      this.fillKeyToIndex.set(key, idx)
    }
    return idx
  }

  private registerBorderElement(borderEl: XmlElement): number {
    const idx = this.borderElements.length
    this.borderElements.push(borderEl)
    this.parsedBorders.push(parseBorderElement(borderEl, this.themeColors, this.indexedColors))
    const key = canonicalXmlKey(borderEl)
    if (!this.borderKeyToIndex.has(key)) {
      this.borderKeyToIndex.set(key, idx)
    }
    return idx
  }

  private registerCellXfElement(xfEl: XmlElement): number {
    const idx = this.cellXfElements.length
    this.cellXfElements.push(xfEl)
    this.parsedCellXfs.push(parseCellXfElement(xfEl))
    const key = canonicalXmlKey(xfEl)
    if (!this.cellXfKeyToIndex.has(key)) {
      this.cellXfKeyToIndex.set(key, idx)
    }
    return idx
  }

  private registerDxfElement(dxfEl: XmlElement): number {
    const idx = this.dxfElements.length
    this.dxfElements.push(dxfEl)
    this.parsedDxfs.push(parseDxfElement(dxfEl, this.themeColors, this.indexedColors))
    const key = canonicalXmlKey(dxfEl)
    if (!this.dxfKeyToIndex.has(key)) {
      this.dxfKeyToIndex.set(key, idx)
    }
    return idx
  }

  /** Resolves an OOXML `<color>` element (`rgb`, `theme`+`tint`, or `indexed`) to `#RRGGBB`. */
  resolveColor(colorEl: XmlElement | undefined): string | undefined {
    return resolveColorElement(colorEl, this.themeColors, this.indexedColors).hex
  }

  /** Extracts the modeled differential format style for `dxfId`, or `undefined` if empty/invalid. */
  extractDxfStyle(dxfId: number | undefined): SpreadsheetDifferentialStyle | undefined {
    if (dxfId === undefined || !Number.isInteger(dxfId) || dxfId < 0 || dxfId >= this.parsedDxfs.length) {
      return undefined
    }
    const parsed = this.parsedDxfs[dxfId]!
    if (Object.keys(parsed).length === 0) return undefined
    const copy: SpreadsheetDifferentialStyle = { ...parsed }
    if (parsed.borders) {
      const b: SpreadsheetCellBorders = {}
      if (parsed.borders.top) b.top = { ...parsed.borders.top }
      if (parsed.borders.right) b.right = { ...parsed.borders.right }
      if (parsed.borders.bottom) b.bottom = { ...parsed.borders.bottom }
      if (parsed.borders.left) b.left = { ...parsed.borders.left }
      copy.borders = b
    }
    return copy
  }

  /** Ensures a `<dxf>` matching `style` exists in `<dxfs>`, preserving all existing `dxfId` indices. */
  ensureDxf(style: SpreadsheetDifferentialStyle | undefined): number {
    const dxfEl = buildDxfElement(style)
    const key = canonicalXmlKey(dxfEl)
    const existing = this.dxfKeyToIndex.get(key)
    if (existing !== undefined) {
      return existing
    }
    return this.registerDxfElement(dxfEl)
  }

  /** Returns the resolved number format string for `xfIdx` (including built-in Excel formats). */
  getNumFmt(xfIdx: number | undefined): string | undefined {
    if (xfIdx === undefined || xfIdx < 0 || xfIdx >= this.parsedCellXfs.length) {
      return undefined
    }
    const xf = this.parsedCellXfs[xfIdx]!
    if (xf.applyNumberFormat === false && xf.numFmtId === 0) {
      return undefined
    }
    return this.numFmtsMap.get(xf.numFmtId)
  }

  /** Returns full parsed font/fill/border/alignment metadata for inspection or testing. */
  inspectCellXf(xfIdx: number): {
    xf: ParsedCellXfInfo
    font: ParsedFontInfo | undefined
    fill: ParsedFillInfo | undefined
    border: ParsedBorderInfo | undefined
    numFmt: string | undefined
  } | undefined {
    if (xfIdx < 0 || xfIdx >= this.parsedCellXfs.length) {
      return undefined
    }
    const xf = this.parsedCellXfs[xfIdx]!
    return {
      xf,
      font: this.parsedFonts[xf.fontId],
      fill: this.parsedFills[xf.fillId],
      border: this.parsedBorders[xf.borderId],
      numFmt: this.numFmtsMap.get(xf.numFmtId)
    }
  }

  /** Extracts the modeled `SpreadsheetCellStyle` for `xfIdx`, or `undefined` if none are set. */
  extractCellStyle(xfIdx: number | undefined): SpreadsheetCellStyle | undefined {
    if (xfIdx === undefined || xfIdx < 0 || xfIdx >= this.parsedCellXfs.length) {
      return undefined
    }
    const xf = this.parsedCellXfs[xfIdx]!
    const style: SpreadsheetCellStyle = {}
    let hasAny = false

    const fill = this.parsedFills[xf.fillId]
    if (fill !== undefined && xf.applyFill !== false && fill.patternType !== 'none') {
      const fillHex = fill.fgColor ?? fill.bgColor
      if (fillHex !== undefined) {
        style.fill = fillHex
        hasAny = true
      }
    }

    const defaultFont = this.parsedFonts[0]
    const defaultFontSize = defaultFont?.size ?? 11
    const defaultFontName = (defaultFont?.name ?? 'Calibri').toLowerCase()

    const font = this.parsedFonts[xf.fontId]
    if (font !== undefined && xf.applyFont !== false) {
      if (font.bold) {
        style.bold = true
        hasAny = true
      }
      if (font.italic) {
        style.italic = true
        hasAny = true
      }
      if (font.underline) {
        style.underline = true
        hasAny = true
      }
      if (font.strike) {
        style.strike = true
        hasAny = true
      }
      if (font.size !== undefined && Math.abs(font.size - defaultFontSize) > 0.01) {
        style.fontSize = Math.round(Math.min(72, Math.max(6, font.size)) * 2) / 2
        hasAny = true
      }
      if (
        font.name !== undefined &&
        font.name.trim().length > 0 &&
        font.name.trim().toLowerCase() !== defaultFontName
      ) {
        style.fontFamily = font.name.trim().slice(0, 80)
        hasAny = true
      }
      // On unfilled cells, treat automatic dark1 theme (`theme="1"`) and default black
      // (`#000000` exported by Google Sheets / LibreOffice / Excel) as theme-default text
      // so cells render white in Bond (dark) and black in Panda (light). Preserve explicit
      // black text when a cell has a custom background fill so contrast is maintained.
      const isDefaultUnfilledBlack =
        style.fill === undefined && (font.isDefaultThemeColor || font.color === '#000000')
      if (font.color !== undefined && !isDefaultUnfilledBlack) {
        style.color = font.color
        hasAny = true
      }
    }

    if (xf.alignment !== undefined && xf.applyAlignment !== false) {
      const horiz = xf.alignment.horizontal
      if (horiz === 'left' || horiz === 'center' || horiz === 'right') {
        style.align = horiz
        hasAny = true
      }
      const valign = mapOoxmlVerticalAlign(xf.alignment.vertical)
      if (valign !== undefined) {
        style.valign = valign
        hasAny = true
      }
      if (xf.alignment.indent !== undefined && xf.alignment.indent > 0) {
        style.indent = xf.alignment.indent
        hasAny = true
      }
      if (xf.alignment.wrapText) {
        style.wrap = true
        hasAny = true
      }
    }

    const border = this.parsedBorders[xf.borderId]
    if (border !== undefined && xf.applyBorder !== false) {
      const extractedBorders: SpreadsheetCellBorders = {}
      const extractSide = (
        parsed: ParsedBorderSide | undefined
      ): SpreadsheetBorderSide | undefined => {
        if (!parsed) return undefined
        const mappedStyle = mapOoxmlBorderStyle(parsed.style)
        if (!mappedStyle) return undefined
        const isAutoInk =
          parsed.color === undefined ||
          (style.fill === undefined && (parsed.isDefaultThemeColor || parsed.color === '#000000'))
        return !isAutoInk ? { style: mappedStyle, color: parsed.color } : { style: mappedStyle }
      }
      const top = extractSide(border.top)
      const right = extractSide(border.right)
      const bottom = extractSide(border.bottom)
      const left = extractSide(border.left)
      if (top) extractedBorders.top = top
      if (right) extractedBorders.right = right
      if (bottom) extractedBorders.bottom = bottom
      if (left) extractedBorders.left = left
      if (Object.keys(extractedBorders).length > 0) {
        style.borders = extractedBorders
        hasAny = true
      }
    }

    const numFmt = this.numFmtsMap.get(xf.numFmtId)
    if (
      xf.applyNumberFormat !== false &&
      numFmt !== undefined &&
      numFmt.length > 0 &&
      numFmt !== 'General'
    ) {
      style.numFmt = numFmt
      hasAny = true
    }

    return hasAny ? style : undefined
  }

  private ensureNumFmtId(numFmt: string | undefined): number {
    if (numFmt === undefined || numFmt.length === 0 || numFmt === 'General') {
      return 0
    }
    const existing = this.formatCodeToId.get(numFmt)
    if (existing !== undefined) {
      return existing
    }
    let nextId = 164
    while (this.numFmtsMap.has(nextId)) {
      nextId += 1
    }
    this.numFmtsMap.set(nextId, numFmt)
    this.customNumFmts.set(nextId, numFmt)
    this.formatCodeToId.set(numFmt, nextId)
    return nextId
  }

  private ensureFont(baseFontId: number, target: SpreadsheetCellStyle | undefined): number {
    const baseEl = this.fontElements[baseFontId] ?? this.fontElements[0]!
    const defaultFontEl = this.fontElements[0]!
    const cloned = cloneElement(baseEl)

    // Remove modeled font properties while preserving unmodeled ones (family, charset, scheme, vertAlign, etc.).
    const hasExplicitFamily = target?.fontFamily !== undefined
    cloned.children = cloned.children.filter((c) => {
      if (c.type !== 'element') return true
      const ln = getLocalName(c.name)
      if (hasExplicitFamily && ln === 'scheme') return false
      return ln !== 'b' && ln !== 'i' && ln !== 'u' && ln !== 'strike' && ln !== 'sz' && ln !== 'name' && ln !== 'color'
    })

    if (target?.bold === true) {
      cloned.children.push(el('b'))
    }
    if (target?.italic === true) {
      cloned.children.push(el('i'))
    }
    if (target?.underline === true) {
      cloned.children.push(el('u'))
    }
    if (target?.strike === true) {
      cloned.children.push(el('strike'))
    }
    if (target?.fontSize !== undefined) {
      cloned.children.push(el('sz', { val: target.fontSize }))
    } else {
      const defaultSz = findChildLocal(defaultFontEl, 'sz')
      if (defaultSz) cloned.children.push(cloneElement(defaultSz))
    }
    if (target?.fontFamily !== undefined) {
      cloned.children.push(el('name', { val: target.fontFamily }))
    } else {
      const defaultName = findChildLocal(defaultFontEl, 'name')
      if (defaultName) cloned.children.push(cloneElement(defaultName))
    }
    const argb = hexToArgb(target?.color)
    if (argb !== undefined) {
      cloned.children.push(el('color', { rgb: argb }))
    }

    sortFontChildren(cloned)

    const key = canonicalXmlKey(cloned)
    const existing = this.fontKeyToIndex.get(key)
    if (existing !== undefined) {
      return existing
    }
    return this.registerFontElement(cloned)
  }

  private ensureBorder(
    baseBorderId: number,
    currentModeledBorders: SpreadsheetCellBorders | undefined,
    targetBorders: SpreadsheetCellBorders | undefined
  ): number {
    if (bordersEqual(currentModeledBorders, targetBorders)) {
      return baseBorderId
    }

    const baseEl = this.borderElements[baseBorderId] ?? this.borderElements[0]!
    const buildSideEl = (sideName: 'left' | 'right' | 'top' | 'bottom'): XmlElement => {
      const curSide = currentModeledBorders?.[sideName]
      const targetSide = targetBorders?.[sideName]
      if (borderSidesEqual(curSide, targetSide)) {
        const existingEl = findChildLocal(baseEl, sideName)
        return existingEl ? cloneElement(existingEl) : el(sideName)
      }
      if (!targetSide) {
        return el(sideName)
      }
      const argb = hexToArgb(targetSide.color)
      const colorEl = argb !== undefined ? el('color', { rgb: argb }) : el('color', { auto: 1 })
      return el(sideName, { style: targetSide.style }, [colorEl])
    }

    const existingDiag = findChildLocal(baseEl, 'diagonal')
    const diagEl = existingDiag ? cloneElement(existingDiag) : el('diagonal')

    // Canonical ECMA-376 CT_Border order: left -> right -> top -> bottom -> diagonal
    const children: XmlElement[] = [
      buildSideEl('left'),
      buildSideEl('right'),
      buildSideEl('top'),
      buildSideEl('bottom'),
      diagEl
    ]

    const attrs: Record<string, string> = { ...baseEl.attrs }
    const hasAnyStyledSide = children.some((c) => {
      const st = getAttrLocal(c, 'style')
      return st !== undefined && st !== 'none' && st.length > 0
    })
    const hasDiagAttr =
      attrs.diagonalUp === '1' ||
      attrs.diagonalUp === 'true' ||
      attrs.diagonalDown === '1' ||
      attrs.diagonalDown === 'true'

    if (!hasAnyStyledSide && !hasDiagAttr) {
      const b0 = this.parsedBorders[0]
      if (b0 && !b0.left && !b0.right && !b0.top && !b0.bottom && !b0.diagonal) {
        return 0
      }
    }

    const borderEl = el('border', attrs, children)
    const key = canonicalXmlKey(borderEl)
    const existing = this.borderKeyToIndex.get(key)
    if (existing !== undefined) {
      return existing
    }
    return this.registerBorderElement(borderEl)
  }

  private ensureFill(baseFillId: number, targetFillHex: string | undefined): number {
    const argb = hexToArgb(targetFillHex)
    if (argb !== undefined) {
      const fillEl = el('fill', null, [
        el('patternFill', { patternType: 'solid' }, [
          el('fgColor', { rgb: argb }),
          el('bgColor', { indexed: 64 })
        ])
      ])
      const key = canonicalXmlKey(fillEl)
      const existing = this.fillKeyToIndex.get(key)
      if (existing !== undefined) {
        return existing
      }
      return this.registerFillElement(fillEl)
    }

    const baseFill = this.parsedFills[baseFillId]
    if (baseFill !== undefined && baseFill.patternType !== 'none') {
      return 0
    }
    return baseFillId
  }

  /**
   * Computes the target `cellXfs` index when patching a cell from `existingXfIdx`
   * to `targetStyle`. Preserves unmodeled font/border/alignment properties on the
   * existing XF while updating or clearing modeled properties cleanly.
   */
  patchStyleIndex(
    existingXfIdx: number,
    targetStyle: SpreadsheetCellStyle | undefined
  ): number {
    const safeBaseIdx =
      existingXfIdx >= 0 && existingXfIdx < this.parsedCellXfs.length ? existingXfIdx : 0
    const normalizedTarget = normalizeModeledStyle(targetStyle)
    const currentModeled = this.extractCellStyle(safeBaseIdx)

    if (modeledStylesEqual(currentModeled, normalizedTarget)) {
      return safeBaseIdx
    }

    const baseXfInfo = this.parsedCellXfs[safeBaseIdx]!
    const baseXfEl = this.cellXfElements[safeBaseIdx]!

    const nextNumFmtId = this.ensureNumFmtId(normalizedTarget?.numFmt)
    const effectiveFontId = baseXfInfo.applyFont === false ? 0 : baseXfInfo.fontId
    const effectiveFillId = baseXfInfo.applyFill === false ? 0 : baseXfInfo.fillId
    const effectiveBorderId = baseXfInfo.applyBorder === false ? 0 : baseXfInfo.borderId
    const nextFontId = this.ensureFont(effectiveFontId, normalizedTarget)
    const nextFillId = this.ensureFill(effectiveFillId, normalizedTarget?.fill)
    const nextBorderId = this.ensureBorder(
      effectiveBorderId,
      currentModeled?.borders,
      normalizedTarget?.borders
    )

    const clonedXf = cloneElement(baseXfEl)
    clonedXf.attrs.numFmtId = String(nextNumFmtId)
    clonedXf.attrs.fontId = String(nextFontId)
    clonedXf.attrs.fillId = String(nextFillId)
    clonedXf.attrs.borderId = String(nextBorderId)
    if (clonedXf.attrs.xfId === undefined) {
      clonedXf.attrs.xfId = String(baseXfInfo.xfId)
    }

    if (nextNumFmtId !== 0) {
      clonedXf.attrs.applyNumberFormat = '1'
    } else {
      delete clonedXf.attrs.applyNumberFormat
    }

    if (nextFontId !== 0) {
      clonedXf.attrs.applyFont = '1'
    } else {
      delete clonedXf.attrs.applyFont
    }

    if (nextFillId !== 0) {
      clonedXf.attrs.applyFill = '1'
    } else {
      delete clonedXf.attrs.applyFill
    }

    if (nextBorderId !== 0) {
      clonedXf.attrs.applyBorder = '1'
    } else {
      delete clonedXf.attrs.applyBorder
    }

    // Patch <alignment> while preserving unmodeled attributes (textRotation, shrinkToFit, readingOrder, etc.).
    const existingAlignEl = findChildLocal(clonedXf, 'alignment')
    const nextAlignAttrs: Record<string, string> = existingAlignEl
      ? { ...existingAlignEl.attrs }
      : {}

    if (normalizedTarget?.align !== undefined) {
      nextAlignAttrs.horizontal = normalizedTarget.align
    } else {
      delete nextAlignAttrs.horizontal
    }

    if (normalizedTarget?.valign !== undefined) {
      nextAlignAttrs.vertical = normalizedTarget.valign === 'middle' ? 'center' : normalizedTarget.valign
    } else if (
      nextAlignAttrs.vertical === 'top' ||
      nextAlignAttrs.vertical === 'center' ||
      nextAlignAttrs.vertical === 'bottom'
    ) {
      delete nextAlignAttrs.vertical
    }

    if (normalizedTarget?.indent !== undefined && normalizedTarget.indent > 0) {
      nextAlignAttrs.indent = String(normalizedTarget.indent)
    } else {
      delete nextAlignAttrs.indent
    }

    if (normalizedTarget?.wrap === true) {
      nextAlignAttrs.wrapText = '1'
    } else {
      delete nextAlignAttrs.wrapText
    }

    clonedXf.children = clonedXf.children.filter(
      (c) => !(c.type === 'element' && getLocalName(c.name) === 'alignment')
    )

    if (Object.keys(nextAlignAttrs).length > 0) {
      clonedXf.children.unshift(el('alignment', nextAlignAttrs))
      clonedXf.attrs.applyAlignment = '1'
    } else {
      delete clonedXf.attrs.applyAlignment
    }

    // If completely default (matches xf[0] semantics), check canonical key and xf[0].
    if (
      nextNumFmtId === 0 &&
      nextFontId === 0 &&
      nextFillId === 0 &&
      nextBorderId === 0 &&
      clonedXf.children.length === 0
    ) {
      const xf0 = this.parsedCellXfs[0]
      if (
        xf0 !== undefined &&
        xf0.numFmtId === 0 &&
        xf0.fontId === 0 &&
        xf0.fillId === 0 &&
        xf0.borderId === 0 &&
        xf0.alignment === undefined
      ) {
        return 0
      }
    }

    const key = canonicalXmlKey(clonedXf)
    const existingIdx = this.cellXfKeyToIndex.get(key)
    if (existingIdx !== undefined) {
      return existingIdx
    }
    return this.registerCellXfElement(clonedXf)
  }

  /** Serializes the updated `StyleBook` back into a valid `<styleSheet>` AST root. */
  toXml(): XmlElement {
    const sections: XmlElement[] = []

    if (this.customNumFmts.size > 0) {
      const sortedIds = [...this.customNumFmts.keys()].sort((a, b) => a - b)
      sections.push(
        el(
          'numFmts',
          { count: sortedIds.length },
          sortedIds.map((id) =>
            el('numFmt', { numFmtId: id, formatCode: this.customNumFmts.get(id)! })
          )
        )
      )
    }

    sections.push(el('fonts', { count: this.fontElements.length }, this.fontElements))
    sections.push(el('fills', { count: this.fillElements.length }, this.fillElements))
    sections.push(el('borders', { count: this.borderElements.length }, this.borderElements))
    sections.push(el('cellXfs', { count: this.cellXfElements.length }, this.cellXfElements))
    if (this.dxfElements.length > 0) {
      sections.push(el('dxfs', { count: this.dxfElements.length }, this.dxfElements))
    }

    for (const extra of this.extraChildren) {
      sections.push(extra)
    }

    sections.sort((a, b) => {
      const aOrd = STYLESHEET_CHILD_ORDER[getLocalName(a.name)] ?? 99
      const bOrd = STYLESHEET_CHILD_ORDER[getLocalName(b.name)] ?? 99
      return aOrd - bOrd
    })

    const attrs = { ...this.rootAttrs }
    if (attrs.xmlns === undefined) {
      attrs.xmlns = NS_SPREADSHEETML
    }

    return el('styleSheet', attrs, sections)
  }
}

function parseDxfElement(
  dxfEl: XmlElement,
  themeColors: readonly string[],
  indexedColors: readonly string[]
): SpreadsheetDifferentialStyle {
  const out: SpreadsheetDifferentialStyle = {}

  const fontEl = findChildLocal(dxfEl, 'font')
  if (fontEl !== undefined) {
    const bEl = findChildLocal(fontEl, 'b')
    if (bEl !== undefined) {
      out.bold = parseOoxmlBool(getAttrLocal(bEl, 'val'), true)
    }
    const iEl = findChildLocal(fontEl, 'i')
    if (iEl !== undefined) {
      out.italic = parseOoxmlBool(getAttrLocal(iEl, 'val'), true)
    }
    const strikeEl = findChildLocal(fontEl, 'strike')
    if (strikeEl !== undefined) {
      out.strike = parseOoxmlBool(getAttrLocal(strikeEl, 'val'), true)
    }
    const uEl = findChildLocal(fontEl, 'u')
    if (uEl !== undefined) {
      const uVal = getAttrLocal(uEl, 'val')?.toLowerCase()
      out.underline = uVal === undefined ? true : uVal !== 'none' && uVal !== '0' && uVal !== 'false'
    }
    const colorEl = findChildLocal(fontEl, 'color')
    const resolvedColor = resolveColorElement(colorEl, themeColors, indexedColors)
    if (resolvedColor.hex !== undefined) {
      out.color = resolvedColor.hex
    }
  }

  const numFmtEl = findChildLocal(dxfEl, 'numFmt')
  const formatCode = getAttrLocal(numFmtEl, 'formatCode')
  if (formatCode !== undefined && formatCode.trim().length > 0) {
    out.numFmt = formatCode.trim()
  }

  const fillEl = findChildLocal(dxfEl, 'fill')
  if (fillEl !== undefined) {
    const patternFill = findChildLocal(fillEl, 'patternFill')
    if (patternFill !== undefined) {
      const patternType = (getAttrLocal(patternFill, 'patternType') ?? '').toLowerCase()
      if (patternType !== 'none') {
        const bgHex = resolveColorElement(
          findChildLocal(patternFill, 'bgColor'),
          themeColors,
          indexedColors
        ).hex
        const fgHex = resolveColorElement(
          findChildLocal(patternFill, 'fgColor'),
          themeColors,
          indexedColors
        ).hex
        // Excel writes solid differential fills in <bgColor> (often omitting patternType).
        const fillHex =
          patternType === '' || patternType === 'solid' ? bgHex ?? fgHex : fgHex ?? bgHex
        if (fillHex !== undefined) {
          out.fill = fillHex
        }
      }
    }
  }

  const borderEl = findChildLocal(dxfEl, 'border')
  if (borderEl !== undefined) {
    const parsed = parseBorderElement(borderEl, themeColors, indexedColors)
    const borders: SpreadsheetCellBorders = {}
    const assignSide = (
      side: keyof SpreadsheetCellBorders,
      raw: ParsedBorderSide | undefined
    ): void => {
      if (!raw) return
      const mappedStyle = mapOoxmlBorderStyle(raw.style)
      if (!mappedStyle) return
      borders[side] = raw.color ? { style: mappedStyle, color: raw.color } : { style: mappedStyle }
    }
    assignSide('top', parsed.top)
    assignSide('right', parsed.right)
    assignSide('bottom', parsed.bottom)
    assignSide('left', parsed.left)
    if (Object.keys(borders).length > 0) {
      out.borders = borders
    }
  }

  return out
}

function buildDxfElement(style: SpreadsheetDifferentialStyle | undefined): XmlElement {
  const children: XmlElement[] = []
  if (!style) return el('dxf')

  // 1. <font>
  const fontChildren: XmlElement[] = []
  if (style.bold === true) fontChildren.push(el('b'))
  else if (style.bold === false) fontChildren.push(el('b', { val: 0 }))
  if (style.italic === true) fontChildren.push(el('i'))
  else if (style.italic === false) fontChildren.push(el('i', { val: 0 }))
  if (style.strike === true) fontChildren.push(el('strike'))
  else if (style.strike === false) fontChildren.push(el('strike', { val: 0 }))
  if (style.underline === true) fontChildren.push(el('u'))
  else if (style.underline === false) fontChildren.push(el('u', { val: 'none' }))
  if (style.color) {
    const argb = hexToArgb(style.color)
    if (argb) fontChildren.push(el('color', { rgb: argb }))
  }
  if (fontChildren.length > 0) {
    children.push(el('font', null, fontChildren))
  }

  // 2. <numFmt>
  if (style.numFmt && style.numFmt.trim().length > 0) {
    children.push(el('numFmt', { numFmtId: 0, formatCode: style.numFmt.trim() }))
  }

  // 3. <fill> (Excel <dxf> solid fill convention: <patternFill><bgColor rgb="..."/></patternFill>)
  if (style.fill) {
    const argb = hexToArgb(style.fill)
    if (argb) {
      children.push(el('fill', null, [el('patternFill', null, [el('bgColor', { rgb: argb })])]))
    }
  }

  // 4. <border> (CT_Border child order: left, right, top, bottom)
  if (style.borders) {
    const makeSide = (name: 'left' | 'right' | 'top' | 'bottom', side: SpreadsheetBorderSide | undefined): XmlElement | null => {
      if (!side) return null
      const argb = side.color ? hexToArgb(side.color) : undefined
      return el(name, { style: side.style }, argb ? [el('color', { rgb: argb })] : [el('color', { auto: 1 })])
    }
    const borderChildren = [
      makeSide('left', style.borders.left),
      makeSide('right', style.borders.right),
      makeSide('top', style.borders.top),
      makeSide('bottom', style.borders.bottom)
    ].filter((c): c is XmlElement => c !== null)
    if (borderChildren.length > 0) {
      children.push(el('border', null, borderChildren))
    }
  }

  return el('dxf', null, children)
}
