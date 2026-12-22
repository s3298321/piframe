// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { detectIndentUnit } from '../src/indent'
import {
  clampZoom,
  computeFitZoom,
  ensureSvgXmlns,
  formatSvgDimensions,
  formatZoomPercent,
  getFileBasename,
  inspectSvgDocument,
  MAX_FIT_ZOOM,
  MAX_ZOOM,
  MIN_ZOOM,
  parseSvgLength,
  parseViewBox,
  parseZoomPercent,
  stepZoom,
  wheelZoom
} from '../src/svg-utils'

describe('svg-utils', () => {
  it('parses concrete SVG length units and rejects relative or invalid values', () => {
    expect(parseSvgLength('240')).toBe(240)
    expect(parseSvgLength('128px')).toBe(128)
    expect(parseSvgLength('1in')).toBe(96)
    expect(parseSvgLength('72pt')).toBeCloseTo(96, 5)
    expect(parseSvgLength('2.54cm')).toBeCloseTo(96, 5)
    expect(parseSvgLength('25.4mm')).toBeCloseTo(96, 5)
    expect(parseSvgLength('100%')).toBeNull()
    expect(parseSvgLength('2em')).toBeNull()
    expect(parseSvgLength('0')).toBeNull()
    expect(parseSvgLength('-10px')).toBeNull()
    expect(parseSvgLength('auto')).toBeNull()
    expect(parseSvgLength(null)).toBeNull()
  })

  it('parses viewBox strings with whitespace or commas', () => {
    expect(parseViewBox('0 0 24 24')).toEqual({ minX: 0, minY: 0, width: 24, height: 24 })
    expect(parseViewBox('-10, -5, 200.5, 100.25')).toEqual({
      minX: -10,
      minY: -5,
      width: 200.5,
      height: 100.25
    })
    expect(parseViewBox('0 0 0 24')).toBeNull()
    expect(parseViewBox('0 0 24')).toBeNull()
    expect(parseViewBox('')).toBeNull()
  })

  it('injects xmlns="http://www.w3.org/2000/svg" only when missing', () => {
    const withoutNs = '<svg width="24" height="24"><circle cx="12" cy="12" r="10"/></svg>'
    expect(ensureSvgXmlns(withoutNs)).toContain('xmlns="http://www.w3.org/2000/svg"')

    const selfClosing = '<svg width="24" height="24"/>'
    expect(ensureSvgXmlns(selfClosing)).toBe(
      '<svg width="24" height="24" xmlns="http://www.w3.org/2000/svg"/>'
    )

    const withNs = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"></svg>'
    expect(ensureSvgXmlns(withNs)).toBe(withNs)
  })

  it('inspects valid SVGs and derives dimensions from width, height, and viewBox', () => {
    const explicit = inspectSvgDocument(
      '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 160 90"><rect width="160" height="90"/></svg>'
    )
    expect(explicit.kind).toBe('valid')
    if (explicit.kind === 'valid') {
      expect(explicit.metadata.width).toBe(320)
      expect(explicit.metadata.height).toBe(180)
      expect(explicit.metadata.hasIntrinsicSize).toBe(true)
      expect(formatSvgDimensions(explicit.metadata)).toBe('320 × 180')
    }

    const viewBoxOnly = inspectSvgDocument(
      '<svg viewBox="0 0 48 24"><path d="M0 0h48v24H0z"/></svg>'
    )
    expect(viewBoxOnly.kind).toBe('valid')
    if (viewBoxOnly.kind === 'valid') {
      expect(viewBoxOnly.metadata.width).toBe(48)
      expect(viewBoxOnly.metadata.height).toBe(24)
      expect(viewBoxOnly.renderableSource).toContain('xmlns="http://www.w3.org/2000/svg"')
    }

    const widthWithViewBox = inspectSvgDocument(
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" viewBox="0 0 100 50"></svg>'
    )
    expect(widthWithViewBox.kind).toBe('valid')
    if (widthWithViewBox.kind === 'valid') {
      expect(widthWithViewBox.metadata.width).toBe(200)
      expect(widthWithViewBox.metadata.height).toBe(100)
    }
  })

  it('reports empty and invalid SVG documents cleanly', () => {
    expect(inspectSvgDocument('')).toEqual({ kind: 'empty' })
    expect(inspectSvgDocument('   \n\t  ')).toEqual({ kind: 'empty' })

    const notSvg = inspectSvgDocument('<html><body>hello</body></html>')
    expect(notSvg.kind).toBe('invalid')

    const brokenXml = inspectSvgDocument('<svg><rect></svg>')
    expect(brokenXml.kind).toBe('invalid')
  })

  it('computes zoom stepping, clamping, parsing, wheel zoom, and fit scale', () => {
    expect(clampZoom(0)).toBe(1)
    expect(clampZoom(0.01)).toBe(MIN_ZOOM)
    expect(clampZoom(99)).toBe(MAX_ZOOM)

    expect(stepZoom(1, 'in')).toBe(1.25)
    expect(stepZoom(1, 'out')).toBe(0.75)
    expect(stepZoom(MAX_ZOOM, 'in')).toBe(MAX_ZOOM)
    expect(stepZoom(MIN_ZOOM, 'out')).toBe(MIN_ZOOM)

    expect(wheelZoom(1, -100)).toBeGreaterThan(1)
    expect(wheelZoom(1, 100)).toBeLessThan(1)

    expect(parseZoomPercent('150%')).toBe(1.5)
    expect(parseZoomPercent('25')).toBe(0.25)
    expect(parseZoomPercent('1600')).toBe(16)
    expect(parseZoomPercent('5')).toBeNull()
    expect(parseZoomPercent('2000')).toBeNull()
    expect(parseZoomPercent('abc')).toBeNull()

    expect(formatZoomPercent(1.25)).toBe('125%')

    // Large SVG shrinks to fit viewport
    const shrinkFit = computeFitZoom(600, 400, 1200, 800, 50)
    expect(shrinkFit).toBeCloseTo(0.375, 3)

    // Tiny icon caps fit zoom at MAX_FIT_ZOOM
    const tinyFit = computeFitZoom(1000, 800, 16, 16, 48)
    expect(tinyFit).toBe(MAX_FIT_ZOOM)
  })

  it('extracts file basenames and detects indentation units', () => {
    expect(getFileBasename('assets/icons/logo.svg')).toBe('logo.svg')
    expect(getFileBasename('assets\\logo.svg')).toBe('logo.svg')
    expect(detectIndentUnit('<svg>\n  <g>\n    <rect/>\n  </g>\n</svg>')).toBe('  ')
    expect(detectIndentUnit('<svg>\n\t<rect/>\n</svg>')).toBe('\t')
  })
})
