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

  it('excludes .titlebar and tooltips from Panda dark-chrome overrides while keeping floating dark controls', () => {
    const css = buildPandaDarkChromeCss()
    expect(css).not.toContain('.titlebar')
    expect(css).not.toContain('.pf-tooltip')
    expect(css).not.toContain('.tooltip')
    expect(css).not.toContain('.pf-reading-size')
    expect(css).toContain('.sidechat-send')
  })

  it('defines tinted glass pill & popover tokens for Bond (dark), lighter glass for Panda (light), and solid reduced-transparency fallbacks', () => {
    expect(BOND_THEME.tokens['--pill-bg']).toMatch(/^rgba\(/)
    expect(BOND_THEME.tokens['--popover-glass-bg']).toBe('#111111')
    expect(BOND_THEME.tokens['--popover-glass-border']).toBe('#282828')
    expect(BOND_THEME.tokens['--popover-glass-shadow']).toBeTruthy()
    expect(BOND_THEME.tokens['--pill-border']).toMatch(/^rgba\(/)
    expect(BOND_THEME.tokens['--pill-highlight']).toBeTruthy()
    expect(BOND_THEME.tokens['--pill-shadow']).toBeTruthy()
    expect(BOND_THEME.tokens['--glass-blur']).toBe('16px')
    expect(BOND_THEME.tokens['--glass-saturation']).toBe('1.08')

    expect(PANDA_THEME.tokens['--pill-bg']).toMatch(/^rgba\(255,\s*255,\s*255,/)
    expect(PANDA_THEME.tokens['--popover-glass-bg']).toBe('#ffffff')
    expect(PANDA_THEME.tokens['--popover-glass-border']).toBe('#e4e4e7')
    expect(PANDA_THEME.tokens['--popover-glass-shadow']).toBeTruthy()
    expect(PANDA_THEME.tokens['--pill-border']).toMatch(/^rgba\(/)
    expect(PANDA_THEME.tokens['--pill-highlight']).toBeTruthy()
    expect(PANDA_THEME.tokens['--pill-shadow']).toBeTruthy()
    expect(PANDA_THEME.tokens['--glass-blur']).toBe('12px')
    expect(PANDA_THEME.tokens['--glass-saturation']).toBe('1.14')

    expect(BOND_THEME.reducedTransparency['--pill-bg']).toMatch(/^#/)
    expect(BOND_THEME.reducedTransparency['--popover-glass-bg']).toMatch(/^#/)
    expect(PANDA_THEME.reducedTransparency['--pill-bg']).toMatch(/^#/)
    expect(PANDA_THEME.reducedTransparency['--popover-glass-bg']).toMatch(/^#/)
  })

  it('aligns --pane-heading-height with 40px pill headers and uses a compact 14px pane title', () => {
    const workspaceCss = readFileSync(
      resolve(import.meta.dirname, '../src/styles/workspace.css'),
      'utf8'
    )
    expect(tokensCss).toMatch(
      /--pane-heading-padding-top:\s*6px;[\s\S]*--pane-heading-padding-bottom:\s*6px;[\s\S]*--pane-heading-height:\s*calc\([\s\S]*16px \* 1\.3[\s\S]*\);[\s\S]*--pill-header-height:\s*var\(--pane-heading-height\);/
    )
    expect(workspaceCss).toMatch(
      /\.pf-pane-header\s*\{[^}]*box-sizing:\s*border-box;[^}]*min-height:\s*var\(--pane-heading-height,\s*40px\);[^}]*height:\s*var\(--pane-heading-height,\s*40px\);[^}]*padding:\s*var\(--pane-heading-padding-top,\s*6px\)\s+20px\s+var\(--pane-heading-padding-bottom,\s*6px\);/
    )
    expect(workspaceCss).toMatch(
      /\.pf-pane-title\s*\{[^}]*font-size:\s*clamp\(13px,\s*calc\(14px \* var\(--reading-scale,\s*1\)\),\s*20px\);[^}]*font-weight:\s*600;/
    )
  })

  it('defines translucent glass card, elevated sheet, and settings-style control tokens with reduced-transparency fallbacks', () => {
    const workspaceCss = readFileSync(
      resolve(import.meta.dirname, '../src/styles/workspace.css'),
      'utf8'
    )
    expect(BOND_THEME.tokens['--glass-card-bg']).toContain('color-mix(')
    expect(BOND_THEME.tokens['--glass-card-border']).toContain('color-mix(')
    expect(BOND_THEME.tokens['--control-bg']).toBe('#101010')
    expect(BOND_THEME.tokens['--control-border']).toBe('#2a2a2a')
    expect(BOND_THEME.tokens['--sheet-bg']).toBe('#151517')
    expect(BOND_THEME.tokens['--sheet-editor-bg']).toBe('#111113')
    expect(BOND_THEME.tokens['--sheet-backdrop']).toContain('55%')

    expect(PANDA_THEME.tokens['--glass-card-bg']).toContain('color-mix(')
    expect(PANDA_THEME.tokens['--control-bg']).toBe('#ffffff')
    expect(PANDA_THEME.tokens['--control-border']).toBe('#e2e2e2')
    expect(PANDA_THEME.tokens['--sheet-bg']).toBe('#f2f0ec')
    expect(PANDA_THEME.tokens['--sheet-editor-bg']).toBe('#ffffff')

    expect(BOND_THEME.reducedTransparency['--glass-card-bg']).toBe('var(--card)')
    expect(PANDA_THEME.reducedTransparency['--glass-card-bg']).toBe('var(--card)')

    expect(workspaceCss).toContain('.pf-pill-bar')
    expect(workspaceCss).toContain('.pf-glass-card')
    expect(workspaceCss).toContain('.pf-inset-divider')
    expect(workspaceCss).toContain('.pf-collapsible')
  })

  it('keeps .pf-icon-btn and .pf-btn menu triggers centered without .pf-menu-trigger padding/display overrides', () => {
    const buttonsCss = readFileSync(
      resolve(import.meta.dirname, '../src/styles/buttons.css'),
      'utf8'
    )
    const overlaysCss = readFileSync(
      resolve(import.meta.dirname, '../src/styles/overlays.css'),
      'utf8'
    )

    const style = document.createElement('style')
    style.textContent = `${tokensCss}\n${buttonsCss}\n${overlaysCss}\n.custom-menu-trigger { padding: 0 4px; }`
    document.head.appendChild(style)

    const iconTrigger = document.createElement('button')
    iconTrigger.className = 'pf-menu-trigger menu-trigger shared-menu pf-icon-btn workspace-menu-trigger'
    const btnTrigger = document.createElement('button')
    btnTrigger.className = 'pf-menu-trigger menu-trigger shared-menu pf-btn pf-btn--secondary'
    const plainTrigger = document.createElement('button')
    plainTrigger.className = 'pf-menu-trigger menu-trigger shared-menu'
    const customTrigger = document.createElement('button')
    customTrigger.className = 'pf-menu-trigger custom-menu-trigger'

    document.body.append(iconTrigger, btnTrigger, plainTrigger, customTrigger)
    try {
      const iconStyle = getComputedStyle(iconTrigger)
      expect(iconStyle.display).toBe('inline-grid')
      expect(iconStyle.paddingTop).toBe('0px')
      expect(iconStyle.paddingRight).toBe('0px')
      expect(iconStyle.paddingBottom).toBe('0px')
      expect(iconStyle.paddingLeft).toBe('0px')

      const btnStyle = getComputedStyle(btnTrigger)
      expect(btnStyle.paddingLeft).toBe('10.4px')
      expect(btnStyle.paddingRight).toBe('10.4px')

      const plainStyle = getComputedStyle(plainTrigger)
      expect(plainStyle.display).toBe('inline-flex')
      expect(plainStyle.paddingLeft).toBe('8px')

      const customStyle = getComputedStyle(customTrigger)
      expect(customStyle.paddingLeft).toBe('4px')

      iconTrigger.classList.add('open')
      plainTrigger.classList.add('open')
      expect(getComputedStyle(iconTrigger).backgroundImage).toContain('linear-gradient')
      expect(getComputedStyle(plainTrigger).backgroundImage).toBe('none')
      expect(getComputedStyle(plainTrigger).backgroundColor).toBe('rgb(43, 43, 48)')
    } finally {
      iconTrigger.remove()
      btnTrigger.remove()
      plainTrigger.remove()
      customTrigger.remove()
      style.remove()
    }
  })
})
