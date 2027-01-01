import { describe, expect, it } from 'vitest'
import { renderFormula } from '../../src/core/formula'
import { renderMarkdown, renderMarkdownInline } from '../../src/core/markdown'

describe('formula rendering (KaTeX MathML)', () => {
  it('renders valid inline and display LaTeX to MathML with TeX annotation', () => {
    const inline = renderFormula('E = mc^2', 'inline')
    expect(inline).toContain('course-inline-formula')
    expect(inline).toContain('<math')
    expect(inline).toContain('encoding="application/x-tex"')

    const display = renderFormula('$$\\frac{a}{b}$$', 'display')
    expect(display).toContain('course-formula')
    expect(display).toContain('<mfrac>')
  })

  it('renders graceful error markup for invalid LaTeX without throwing', () => {
    const html = renderFormula('\\frac{1}', 'inline')
    expect(html).toContain('formula-error')
    expect(html).toContain('Invalid LaTeX')
  })
})

describe('markdown rendering with GFM and math', () => {
  it('renders headings, GFM tables, strikethrough, and inline/display math', () => {
    const md = [
      '# Title',
      '',
      'Inline math $x^2 + y^2$ and ~~old~~ text.',
      '',
      '| Expr | Value |',
      '| --- | --- |',
      '| $|a| + |b|$ | 2 |',
      '',
      '$$',
      '\\int_0^1 x\\,dx = \\frac{1}{2}',
      '$$'
    ].join('\n')

    const html = renderMarkdown(md)
    expect(html).toContain('<h1>Title</h1>')
    expect(html).toContain('<s>old</s>')
    expect(html).toContain('<table>')
    expect(html).toContain('course-inline-formula')
    expect(html).toContain('course-formula')
  })

  it('does not treat currency amounts as inline math', () => {
    const html = renderMarkdownInline('Costs $5 or $10 today')
    expect(html).not.toContain('<math')
    expect(html).toContain('$5')
  })

  it('escapes raw HTML tags (html: false)', () => {
    const html = renderMarkdown('<script>alert(1)</script>')
    expect(html).not.toContain('<script>')
  })

  it('preserves project link hrefs, rewrites in-project file:// URLs safely, and blocks outside file:// and local images', () => {
    const html = renderMarkdown(
      [
        '[BNP-Form.pdf](BNP-Form.pdf)',
        '[Relative](./docs/a.md)',
        '[Absolute](/Users/dev/project/BNP-Form.pdf)',
        '[FileUrl](file:///Users/dev/project/BNP-Form.pdf)',
        '[OutsideFile](file:///etc/passwd)',
        '[Asset](piframe-asset://project/BNP-Form.pdf)',
        '[Web](https://example.com)',
        '[XSS](javascript:alert(1))',
        '![LocalImg](file:///etc/passwd)',
        '![AbsImg](/etc/passwd)',
        '![AssetImg](piframe-asset://project/pic.png)'
      ].join(' '),
      { projectPath: '/Users/dev/project' }
    )

    expect(html).toContain('<a href="BNP-Form.pdf">BNP-Form.pdf</a>')
    expect(html).toContain('<a href="./docs/a.md">Relative</a>')
    expect(html).toContain('<a href="/Users/dev/project/BNP-Form.pdf">Absolute</a>')
    expect(html).toContain('<a href="piframe-asset://project/BNP-Form.pdf">FileUrl</a>')
    expect(html).not.toContain('href="file:')
    expect(html).not.toContain('/etc/passwd')
    expect(html).toContain('OutsideFile')
    expect(html).toContain('<a href="piframe-asset://project/BNP-Form.pdf">Asset</a>')
    expect(html).toContain('<a href="https://example.com">Web</a>')
    expect(html).not.toContain('href="javascript:')
    expect(html).not.toContain('src="file:///etc/passwd"')
    expect(html).not.toContain('src="/etc/passwd"')
    expect(html).toContain('src="piframe-asset://project/pic.png"')
  })
})
