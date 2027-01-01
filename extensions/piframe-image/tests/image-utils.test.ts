import { describe, expect, it } from 'vitest'
import {
  buildVersionedAssetUrl,
  clampZoom,
  computeFitZoom,
  formatByteSize,
  formatImageDimensions,
  formatImageMetaSummary,
  formatZoomPercent,
  getFileBasename,
  getFormatBadge,
  MAX_FIT_ZOOM,
  MAX_ZOOM,
  MIN_ZOOM,
  parseZoomPercent,
  STAGE_PADDING,
  stepZoom,
  wheelZoom,
  ZOOM_STOPS
} from '../src/image-utils'

describe('image-utils', () => {
  it('extracts file basenames from POSIX, Windows, and bare paths', () => {
    expect(getFileBasename('images/photos/sunset.png')).toBe('sunset.png')
    expect(getFileBasename('images\\photos\\sunset.png')).toBe('sunset.png')
    expect(getFileBasename('sunset.png')).toBe('sunset.png')
  })

  it('derives uppercase format badges and normalizes jpeg to JPG', () => {
    expect(getFormatBadge('a/photo.png')).toBe('PNG')
    expect(getFormatBadge('a/photo.jpg')).toBe('JPG')
    expect(getFormatBadge('a/photo.jpeg')).toBe('JPG')
    expect(getFormatBadge('a/PHOTO.JPEG')).toBe('JPG')
    expect(getFormatBadge('a/photo.webp')).toBe('WEBP')
    expect(getFormatBadge('a/anim.gif')).toBe('GIF')
    expect(getFormatBadge('a/pic.avif')).toBe('AVIF')
    expect(getFormatBadge('a/bitmap.bmp')).toBe('BMP')
    expect(getFormatBadge('a/favicon.ico')).toBe('ICO')
    expect(getFormatBadge('a/anim.apng')).toBe('APNG')
    expect(getFormatBadge('a/camera.jfif')).toBe('JFIF')
    expect(getFormatBadge('a/no-extension')).toBe('IMG')
    expect(getFormatBadge('.hidden')).toBe('IMG')
  })

  it('formats byte sizes cleanly across B, KB, and MB', () => {
    expect(formatByteSize(0)).toBe('0 B')
    expect(formatByteSize(512)).toBe('512 B')
    expect(formatByteSize(1536)).toBe('1.5 KB')
    expect(formatByteSize(1_572_864)).toBe('1.5 MB')
  })

  it('formats image dimensions and metadata summaries', () => {
    expect(formatImageDimensions(1920, 1080)).toBe('1920 × 1080')
    expect(formatImageMetaSummary(1920, 1080, 1_572_864)).toBe('1920 × 1080 · 1.5 MB')
    expect(formatImageMetaSummary(640, 480, null)).toBe('640 × 480')
    expect(formatImageMetaSummary(640, 480, undefined)).toBe('640 × 480')
  })

  it('appends cache-busting version query parameter without corrupting existing queries or fragments', () => {
    expect(buildVersionedAssetUrl('piframe-asset://project/a.png', 'abc123')).toBe(
      'piframe-asset://project/a.png?v=abc123'
    )
    expect(buildVersionedAssetUrl('piframe-asset://project/a.png?foo=1', 'abc123')).toBe(
      'piframe-asset://project/a.png?foo=1&v=abc123'
    )
    expect(buildVersionedAssetUrl('piframe-asset://project/a.png#frag', 'abc123')).toBe(
      'piframe-asset://project/a.png?v=abc123#frag'
    )
    expect(buildVersionedAssetUrl('piframe-asset://project/a.png?foo=1#frag', 'abc123')).toBe(
      'piframe-asset://project/a.png?foo=1&v=abc123#frag'
    )
    expect(buildVersionedAssetUrl('piframe-asset://project/a.png', '')).toBe(
      'piframe-asset://project/a.png'
    )
    expect(buildVersionedAssetUrl('piframe-asset://project/a.png', null)).toBe(
      'piframe-asset://project/a.png'
    )
    expect(buildVersionedAssetUrl('piframe-asset://project/a.png', 'a/b c?d')).toBe(
      'piframe-asset://project/a.png?v=a%2Fb%20c%3Fd'
    )
  })

  it('clamps, steps, wheel-scales, parses, and formats zoom factors', () => {
    expect(MIN_ZOOM).toBe(0.1)
    expect(MAX_ZOOM).toBe(16)
    expect(MAX_FIT_ZOOM).toBe(1)
    expect(STAGE_PADDING).toBe(48)
    expect(ZOOM_STOPS[0]).toBe(0.1)
    expect(ZOOM_STOPS[ZOOM_STOPS.length - 1]).toBe(16)

    expect(clampZoom(0.01)).toBe(MIN_ZOOM)
    expect(clampZoom(50)).toBe(MAX_ZOOM)
    expect(clampZoom(Number.NaN)).toBe(1)
    expect(clampZoom(-2)).toBe(1)

    expect(stepZoom(1, 'in')).toBe(1.25)
    expect(stepZoom(1, 'out')).toBe(0.75)
    expect(stepZoom(MAX_ZOOM, 'in')).toBe(MAX_ZOOM)
    expect(stepZoom(MIN_ZOOM, 'out')).toBe(MIN_ZOOM)

    expect(wheelZoom(1, -100)).toBeGreaterThan(1)
    expect(wheelZoom(1, 100)).toBeLessThan(1)
    expect(wheelZoom(1, 0)).toBe(1)

    expect(parseZoomPercent('150')).toBe(1.5)
    expect(parseZoomPercent('150 %')).toBe(1.5)
    expect(parseZoomPercent('10')).toBe(0.1)
    expect(parseZoomPercent('1600')).toBe(16)
    expect(parseZoomPercent('5')).toBeNull()
    expect(parseZoomPercent('2000')).toBeNull()
    expect(parseZoomPercent('abc')).toBeNull()
    expect(parseZoomPercent('')).toBeNull()

    expect(formatZoomPercent(1)).toBe('100%')
    expect(formatZoomPercent(0.333)).toBe('33%')
  })

  it('scales large images down to fit while capping small raster images at 100%', () => {
    // Viewport 800x600 with 48px padding -> avail 704x504.
    // 4000x3000 -> min(704/4000=0.176, 504/3000=0.168) = 0.168
    expect(computeFitZoom(800, 600, 4000, 3000)).toBe(0.168)

    // Small raster icon (32x32) must NOT upscale beyond 100%
    expect(computeFitZoom(800, 600, 32, 32)).toBe(1)

    // Zero or non-finite inputs fall back safely without NaN
    expect(Number.isFinite(computeFitZoom(0, 0, 0, 0))).toBe(true)
    expect(computeFitZoom(Number.NaN, Number.NaN, 100, 100)).toBe(1)
  })
})
