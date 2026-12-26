// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BOND_THEME,
  PANDA_THEME,
  applyThemeVariables,
  highlightCodeBlocks,
  quoteSelectionText,
  renderMarkdown
} from '../../src/core/index'

describe('DOM core utilities (DOMPurify, Shiki, MathML quoting, Themes)', () => {
  it('sanitizes dangerous URIs and preserves strikethrough + piframe-asset in renderMarkdown under jsdom', () => {
    const html = renderMarkdown(
      '[click](javascript:alert(1)) [local](file:///etc/passwd) ~~strike~~ ![ok](piframe-asset://vault/a.png)'
    )
    expect(html).not.toContain('href="javascript:')
    expect(html).not.toContain('href="file:')
    expect(html).toContain('<s>strike</s>')
    expect(html).toContain('<img src="piframe-asset://vault/a.png" alt="ok">')
  })

  it('highlights fenced code blocks via Shiki dual themes', async () => {
    const container = document.createElement('div')
    container.innerHTML = renderMarkdown('```ts\nconst answer: number = 42\n```')
    document.body.append(container)

    await highlightCodeBlocks(container)

    const pre = container.querySelector('pre.shiki')
    expect(pre).not.toBeNull()
    expect(pre?.getAttribute('data-shiki-highlighted')).toBe('true')
    expect(pre?.innerHTML).toContain('--shiki-dark')
    expect(pre?.innerHTML).toContain('--shiki-light')

    container.remove()
  })

  it('extracts original TeX source when quoting a rendered MathML formula', () => {
    const host = document.createElement('div')
    host.innerHTML = renderMarkdown('Formula: $\\frac{1}{2}$')
    document.body.append(host)

    const math = host.querySelector('math')
    expect(math).not.toBeNull()

    const range = document.createRange()
    range.selectNodeContents(math!)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)

    expect(quoteSelectionText(selection)).toBe('\\frac{1}{2}')

    selection.removeAllRanges()
    host.remove()
  })

  it('applies Bond dark and Panda light theme CSS variables and dark-chrome sheet', () => {
    applyThemeVariables('bond', 'dark', false)
    expect(document.documentElement.style.getPropertyValue('--bg')).toBe(BOND_THEME.tokens['--bg'])
    expect(document.documentElement.dataset.appearance).toBe('dark')
    expect(document.getElementById('piframe-panda-dark-chrome')).toBeNull()

    applyThemeVariables('panda', 'light', true)
    expect(document.documentElement.style.getPropertyValue('--bg')).toBe(PANDA_THEME.tokens['--bg'])
    expect(document.documentElement.style.getPropertyValue('--chrome')).toBe(
      PANDA_THEME.reducedTransparency['--chrome']
    )
    expect(document.documentElement.dataset.appearance).toBe('light')
    expect(document.getElementById('piframe-panda-dark-chrome')).not.toBeNull()
  })

  it('keeps TitleBar on the unified frosted canvas without Panda dark-chrome overrides', () => {
    const stylesCss = readFileSync(
      path.resolve(process.cwd(), 'src/renderer/styles/styles.css'),
      'utf8'
    )
    expect(stylesCss).not.toMatch(/:root\[data-appearance='light'\]\s+\.titlebar\b/)
    const titleBarSource = readFileSync(
      path.resolve(process.cwd(), 'src/renderer/components/TitleBar.tsx'),
      'utf8'
    )
    expect(titleBarSource).not.toContain('data-dark-chrome')
  })
})
