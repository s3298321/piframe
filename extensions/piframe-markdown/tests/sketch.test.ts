import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { SketchData } from '../src/shared/types'
import {
  darkSketchColors,
  decodeSketch,
  extractSketchPath,
  isSketchLine,
  normalizeAssetsDir,
  piframeAssetUrl,
  resolveRelativeAssetPath,
  sketchReferences,
  sketchSvg,
  toRelativeAssetLink,
  validateSketch,
  validShortcut
} from '../src/core/sketch'
import { eraseMarksAtPoint, eraseSketchMarks } from '../src/core/sketch-eraser'

describe('sketch serialization and validation', () => {
  const sample: SketchData = {
    version: 1,
    width: 450,
    height: 300,
    marks: [
      { kind: 'brush', width: 3, points: [[10, 20], [50, 60], [100, 80]] },
      { kind: 'rectangle', width: 2, points: [[20, 30], [120, 140]] },
      { kind: 'circle', width: 4, points: [[200, 100], [260, 160]] },
      { kind: 'arrow', width: 3, points: [[30, 200], [180, 220]] }
    ]
  }

  it('round-trips SketchData through SVG with piframe-sketch metadata', () => {
    const svg = sketchSvg(sample, darkSketchColors, true)
    expect(svg).toContain('<metadata id="piframe-sketch">')
    expect(svg).toContain('fill="#252525"')
    expect(svg).toContain('stroke="#ffffff"')

    const decoded = decodeSketch(svg)
    expect(decoded).toEqual(sample)
  })

  it('decodes legacy opencourse-sketch SVG metadata for backward compatibility', () => {
    const legacySvg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="450" height="300" viewBox="0 0 450 300">` +
      `<metadata id="opencourse-sketch">${JSON.stringify(sample)}</metadata>` +
      `<rect width="100%" height="100%" fill="#252525"/></svg>`

    expect(decodeSketch(legacySvg)).toEqual(sample)
  })

  it('rejects invalid dimensions, out-of-bounds points, and unsafe SVG colors', () => {
    expect(() => validateSketch({ ...sample, width: 10 })).toThrow()
    expect(() => validateSketch({ ...sample, height: 9999 })).toThrow()
    expect(() =>
      sketchSvg(sample, { background: '" onload="alert(1)', brush: '#ffffff' })
    ).toThrow()
  })

  it('validates sketch shortcuts against reserved keys', () => {
    expect(validShortcut('Mod-e')).toBe(true)
    expect(validShortcut('Mod-Shift-e')).toBe(true)
    expect(validShortcut('Mod-s')).toBe(false)
    expect(validShortcut('Mod-z')).toBe(false)
    expect(validShortcut('Ctrl-e')).toBe(false)
  })

  it('normalizes assetsDir safely', () => {
    expect(normalizeAssetsDir('')).toBe('.assets')
    expect(normalizeAssetsDir('/media/images/')).toBe('media/images')
    expect(normalizeAssetsDir('.pi/assets')).toBe('.assets')
    expect(normalizeAssetsDir('.piframe/assets')).toBe('.assets')
  })
})

describe('sketch eraser hit-testing', () => {
  const sketch: SketchData = {
    version: 1,
    width: 400,
    height: 300,
    marks: [
      { kind: 'brush', width: 4, points: [[20, 20], [120, 20]] },
      { kind: 'rectangle', width: 3, points: [[200, 100], [280, 180]] },
      { kind: 'circle', width: 3, points: [[40, 200], [100, 260]] },
      { kind: 'arrow', width: 3, points: [[300, 20], [360, 80]] }
    ]
  }

  it('erases a brush stroke crossed by a drag trace while preserving distant marks', () => {
    const next = eraseSketchMarks(sketch, [[70, 5], [70, 40]], 4)
    expect(next.marks).toHaveLength(3)
    expect(next.marks.some((mark) => mark.kind === 'brush')).toBe(false)
  })

  it('erases marks touched by eraseMarksAtPoint with a single point', () => {
    const next = eraseMarksAtPoint(sketch, [240, 100], 6)
    expect(next.marks).toHaveLength(3)
    expect(next.marks.some((mark) => mark.kind === 'rectangle')).toBe(false)
  })

  it('returns the original object reference when nothing was hit', () => {
    const next = eraseMarksAtPoint(sketch, [390, 290], 4)
    expect(next).toBe(sketch)
  })
})

describe('relative .assets path resolution and sketch link detection', () => {
  it('detects standalone sketch lines and extracts relative targets', () => {
    expect(isSketchLine('![Sketch](.assets/abc.sketch.svg)')).toBe(true)
    expect(isSketchLine('![Diagram](../../.assets/abc.sketch.svg)')).toBe(true)
    expect(isSketchLine('![Photo](.assets/photo.png)')).toBe(false)
    expect(isSketchLine('![Evil](https://example.com/a.sketch.svg)')).toBe(false)

    expect(extractSketchPath('![Sketch](../../.assets/abc.sketch.svg)')).toBe(
      '../../.assets/abc.sketch.svg'
    )
  })

  it('extracts all sketch references from markdown text', () => {
    const md = [
      '# Notes',
      '![Sketch](.assets/one.sketch.svg)',
      'Text ![Other](../.assets/two.sketch.svg)',
      '![Img](.assets/pic.png)'
    ].join('\n')
    expect([...sketchReferences(md)]).toEqual(['.assets/one.sketch.svg', '../.assets/two.sketch.svg'])
  })

  it('computes standard relative markdown links from nested markdown files', () => {
    expect(toRelativeAssetLink('page.md', '.assets/id.sketch.svg')).toBe('.assets/id.sketch.svg')
    expect(toRelativeAssetLink('notes/sub/page.md', '.assets/id.sketch.svg')).toBe(
      '../../.assets/id.sketch.svg'
    )
    expect(toRelativeAssetLink('notes/page.md', 'notes/assets/pic.png')).toBe('assets/pic.png')
  })

  it('resolves relative asset links back to project-relative paths and rejects escapes', () => {
    expect(resolveRelativeAssetPath('notes/sub/page.md', '../../.assets/id.sketch.svg')).toBe(
      '.assets/id.sketch.svg'
    )
    expect(resolveRelativeAssetPath('page.md', './.assets/pic.png')).toBe('.assets/pic.png')
    expect(resolveRelativeAssetPath('notes/page.md', '../../outside.png')).toBeNull()
    expect(resolveRelativeAssetPath('page.md', 'https://example.com/a.png')).toBeNull()
    expect(resolveRelativeAssetPath('page.md', '/etc/passwd')).toBeNull()
  })

  it('builds encoded piframe-asset:// URLs', () => {
    expect(piframeAssetUrl('.assets/my file.png')).toBe('piframe-asset://project/.assets/my%20file.png')
  })

  it('ships a valid editable inline sketch in the sample architecture-notes.md dev fixture', () => {
    const fixtureProject = resolve(import.meta.dirname, '../dev-fixtures/project')
    const md = readFileSync(resolve(fixtureProject, 'notes/architecture-notes.md'), 'utf8')
    const refs = [...sketchReferences(md)]
    expect(refs).toEqual(['../.assets/architecture-flow.sketch.svg'])

    const resolved = resolveRelativeAssetPath('notes/architecture-notes.md', refs[0]!)
    expect(resolved).toBe('.assets/architecture-flow.sketch.svg')

    const svg = readFileSync(resolve(fixtureProject, resolved!), 'utf8').trim()
    const model = decodeSketch(svg)
    expect(model.width).toBe(640)
    expect(model.height).toBe(240)
    expect(model.marks.length).toBeGreaterThan(10)
    expect(svg).toBe(sketchSvg(model, darkSketchColors, true))
  })
})
