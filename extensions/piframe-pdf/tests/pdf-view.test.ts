import { describe, expect, it, vi } from 'vitest'
import piframePdfExtension from '../index'
import {
  anchoredScrollTop,
  clampZoom,
  computePageOffsets,
  computePageWidth,
  formatZoomPercent,
  getFileBasename,
  PAGE_GAP,
  pageAt,
  parsePageNumber,
  parseZoomPercent,
  stepZoom,
  wheelZoom
} from '../src/pdf-view'
import { resolvePdfWorkerUrl } from '../src/worker'

describe('pdf-view arithmetic and helpers', () => {
  it('steps zoom finely below 50%, by 25% above 50%, and caps at 300%', () => {
    expect(stepZoom(1, 'in')).toBe(1.25)
    expect(stepZoom(1.25, 'in')).toBe(1.5)
    expect(stepZoom(2.9, 'in')).toBe(3)
    expect(stepZoom(3, 'in')).toBe(3)

    expect(stepZoom(1, 'out')).toBe(0.75)
    expect(stepZoom(0.75, 'out')).toBe(0.5)
    expect(stepZoom(0.5, 'out')).toBe(0.4)
    expect(stepZoom(0.4, 'out')).toBe(0.3)
    expect(stepZoom(0.3, 'out')).toBe(0.25)
    expect(stepZoom(0.05, 'out')).toBe(0.025)
    expect(stepZoom(0.025, 'in')).toBe(0.05)
    expect(stepZoom(0.25, 'in')).toBe(0.3)
    expect(stepZoom(0.4, 'in')).toBe(0.5)
  })

  it('computes smooth wheel zoom clamped within [5%, 300%]', () => {
    expect(wheelZoom(1, -100)).toBeGreaterThan(1)
    expect(wheelZoom(1, 100)).toBeLessThan(1)
    expect(wheelZoom(1, 0)).toBe(1)
    expect(wheelZoom(3, -120)).toBe(3)
    expect(wheelZoom(0.05, 120)).toBe(0.05)
    expect(clampZoom(10)).toBe(3)
    expect(clampZoom(0.01)).toBe(0.05)
    expect(clampZoom(Number.NaN)).toBe(1)
  })

  it('parses zoom percentages and rejects invalid inputs', () => {
    expect(parseZoomPercent('125')).toBe(1.25)
    expect(parseZoomPercent('125 %')).toBe(1.25)
    expect(parseZoomPercent('50.5%')).toBeCloseTo(0.505)
    expect(parseZoomPercent('.5')).toBeCloseTo(0.005)
    expect(parseZoomPercent('300')).toBe(3)
    expect(parseZoomPercent('0')).toBeNull()
    expect(parseZoomPercent('-25')).toBeNull()
    expect(parseZoomPercent('301')).toBeNull()
    expect(parseZoomPercent('abc')).toBeNull()
    expect(formatZoomPercent(1.254)).toBe('125%')
  })

  it('parses valid 1-based page numbers within bounds', () => {
    expect(parsePageNumber('1', 10)).toBe(1)
    expect(parsePageNumber(' 10 ', 10)).toBe(10)
    expect(parsePageNumber('0', 10)).toBeNull()
    expect(parsePageNumber('11', 10)).toBeNull()
    expect(parsePageNumber('2.5', 10)).toBeNull()
    expect(parsePageNumber('-1', 10)).toBeNull()
    expect(parsePageNumber('abc', 10)).toBeNull()
  })

  it('computes page width, offsets, pageAt, and anchoredScrollTop across zoom changes', () => {
    expect(computePageWidth(800, 1)).toBe(800 - PAGE_GAP * 2)
    expect(computePageWidth(1400, 1)).toBe(920)
    expect(computePageWidth(100, 1)).toBe(160)
    expect(computePageWidth(800, 1.5)).toBe((800 - PAGE_GAP * 2) * 1.5)

    const offsets1 = computePageOffsets(3, {}, 600, { width: 600, height: 800 }, 24)
    expect(offsets1).toEqual([24, 848, 1672, 2496])

    expect(pageAt(offsets1, 0)).toBe(1)
    expect(pageAt(offsets1, 24)).toBe(1)
    expect(pageAt(offsets1, 847)).toBe(1)
    expect(pageAt(offsets1, 848)).toBe(2)
    expect(pageAt(offsets1, 1672)).toBe(3)
    expect(pageAt(offsets1, 5000)).toBe(3)

    // Scroll halfway down page 2 at 100% zoom, then double zoom to 200%
    const offsets2 = computePageOffsets(3, {}, 1200, { width: 600, height: 800 }, 24)
    // Midpoint of page 2 in offsets1: top = 848, height = 800 -> mid scrollTop = 848 + 400 - 24 = 1224
    const anchored = anchoredScrollTop(offsets1, offsets2, 1224, 24)
    // In offsets2: page 2 top = 24 + 1600 + 24 = 1648, height = 1600 -> mid = 1648 + 800 - 24 = 2424
    expect(anchored).toBeCloseTo(2424, 3)
  })

  it('extracts file basenames and resolves sibling worker URLs over piframe-ext://', () => {
    expect(getFileBasename('papers/2026/attention.pdf')).toBe('attention.pdf')
    expect(getFileBasename('standalone.pdf')).toBe('standalone.pdf')
    expect(getFileBasename('nested\\win\\doc.pdf')).toBe('doc.pdf')

    expect(
      resolvePdfWorkerUrl('piframe-ext://piframe-pdf/dist/piframe/pdf-viewer.mjs?v=3')
    ).toBe('piframe-ext://piframe-pdf/dist/piframe/pdf.worker.mjs')
  })
})

describe('piframe-pdf vanilla Pi extension entry', () => {
  it('registers the /pdf command with zero runtime dependencies', () => {
    const commands = new Map<
      string,
      {
        description?: string
        handler: (args: string, ctx: { ui?: { notify?: (m: string, t?: string) => void } }) => void
      }
    >()

    piframePdfExtension({
      registerCommand: (name, opts) => {
        commands.set(name, opts)
      }
    })

    expect(commands.has('pdf')).toBe(true)
    const notify = vi.fn()
    commands.get('pdf')!.handler('', { ui: { notify } })
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('piframe-pdf'), 'info')
  })
})
