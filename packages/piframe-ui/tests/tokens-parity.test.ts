import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BOND_THEME, PANDA_THEME, applyThemeVariables, buildPandaDarkChromeCss } from '../src/core/theme'

function parseCssBlockVars(css: string, selectorRegex: RegExp): Record<string, string> {
  const match = selectorRegex.exec(css)
  if (!match) return {}
  const body = match[1] ?? ''
  const vars: Record<string, string> = {}
  for (const line of body.split('\n')) {
    const m = /^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/.exec(line)
    if (m) {
      vars[m[1]!] = m[2]!.trim()
    }
  }
  return vars
}

describe('design token parity between tokens.css and theme.ts', () => {
  const tokensCss = readFileSync(resolve(import.meta.dirname, '../src/styles/tokens.css'), 'utf8')

  it('matches every Bond (dark) token in theme.ts against :root in tokens.css', () => {
    const cssVars = parseCssBlockVars(tokensCss, /:root\s*\{([\s\S]*?)\n\}/)
    for (const [token, value] of Object.entries(BOND_THEME.tokens)) {
      expect(cssVars[token], `Bond token ${token} in tokens.css`).toBe(value)
    }
  })

  it('matches every Panda (light) token in theme.ts against light selector in tokens.css', () => {
    const cssVars = parseCssBlockVars(
      tokensCss,
      /:root\[data-appearance='light'\],\s*:root\[data-theme='panda'\]\s*\{([\s\S]*?)\n\}/
    )
    for (const [token, value] of Object.entries(PANDA_THEME.tokens)) {
      expect(cssVars[token], `Panda token ${token} in tokens.css`).toBe(value)
    }
  })

  it('applies Bond and Panda themes and toggles dark-chrome style element cleanly', () => {
    applyThemeVariables('panda', 'light', false)
    expect(document.documentElement.dataset.appearance).toBe('light')
    expect(document.documentElement.style.getPropertyValue('--bg')).toBe('#faf8f5')
    expect(document.getElementById('piframe-panda-dark-chrome')).not.toBeNull()

    applyThemeVariables('bond', 'dark', true)
    expect(document.documentElement.dataset.appearance).toBe('dark')
    expect(document.documentElement.dataset.reducedTransparency).toBe('true')
    expect(document.documentElement.style.getPropertyValue('--chrome')).toBe('#1c1c20')
    expect(document.getElementById('piframe-panda-dark-chrome')).toBeNull()
  })

  it('excludes .titlebar from Panda dark-chrome overrides while keeping floating dark controls', () => {
    const css = buildPandaDarkChromeCss()
    expect(css).not.toContain('.titlebar')
    expect(css).toContain('.pf-tooltip')
    expect(css).toContain('.sidechat-send')
    expect(css).toContain('.pf-reading-size')
  })
})
