import { describe, expect, it } from 'vitest'
import { renderFormula } from '../src/core/formula'
import { renderMarkdown } from '../src/core/markdown'

describe('markdown and KaTeX formula rendering', () => {
  it('renders inline and display LaTeX to native MathML', () => {
    const inlineHtml = renderFormula('x^2 + y^2', 'inline')
    expect(inlineHtml).toContain('course-inline-formula')
    expect(inlineHtml).toContain('<math')

    const blockHtml = renderFormula('$$\\int_0^1 x\\,dx$$', 'display')
    expect(blockHtml).toContain('course-formula')
    expect(blockHtml).toContain('<math')
  })

  it('renders GFM tables with protected pipes inside inline math', () => {
    const md = [
      '| Expr | Meaning |',
      '| --- | --- |',
      '| $|x|$ | Absolute value |'
    ].join('\n')
    const html = renderMarkdown(md)
    expect(html).toContain('<table>')
    expect(html).toContain('<math')
    expect(html).toContain('Absolute value')
  })

  it('preserves currency amounts instead of treating them as math', () => {
    const html = renderMarkdown('Cost is $5 or $10 total.')
    expect(html).toContain('$5')
    expect(html).toContain('$10')
    expect(html).not.toContain('<math')
  })
})
