import type { EffectiveAppearance, ThemeId } from '@shared/types'

export interface ThemeDefinition {
  id: 'bond' | 'panda'
  name: string
  appearance: EffectiveAppearance
  tokens: Record<string, string>
  reducedTransparency: Record<string, string>
}

/** OpenCourse Bond (default dark) palette + piframe purple AI-context tokens. */
export const BOND_THEME: ThemeDefinition = {
  id: 'bond',
  name: 'Bond',
  appearance: 'dark',
  tokens: {
    '--fg': '#dedee3',
    '--muted': '#a5a5af',
    '--bg': '#111110',
    '--card': '#232323',
    '--accent': '#e4e4e8',
    '--accent-fg': '#202024',
    '--border': '#393940',
    '--selected': 'linear-gradient(160deg, #38383f 0%, #2c2c32 100%)',
    '--selected-edge': 'rgba(222, 222, 227, 0.10)',
    '--check-accent': '#565660',
    '--ok': '#78bd91',
    '--err': '#ee9292',
    '--err-fg': '#ffffff',
    '--chip-bg': '#2b2b30',
    '--chip-fg': '#c5c5cd',
    '--ok-bg': '#13231a',
    '--ok-border': '#2b4b35',
    '--err-bg': '#2b1719',
    '--err-border': '#563036',
    '--accent-ring': 'rgba(196, 196, 205, 0.15)',
    '--code-bg': '#1d1d21',
    '--bubble': '#232323',
    '--bubble-border': '#42424a',
    '--composer-bg': '#232323',
    '--scrollbar': 'rgba(222, 222, 227, 0.18)',
    '--scrollbar-hover': 'rgba(222, 222, 227, 0.36)',
    '--chrome': 'rgba(0, 0, 0, 0.36)',
    '--glass': 'rgba(0, 0, 0, 0.17)',
    '--popover': 'rgba(0, 0, 0, 0.65)',
    '--overlay': 'rgba(0, 0, 0, 0.62)',
    '--shadow-rgb': '0 0 0',
    '--hover-ring': 'rgba(238, 238, 239, 0.12)',
    '--editor-active-line': 'rgba(255, 255, 255, 0.04)',
    '--sketch-background': '#252525',
    '--sketch-brush': '#ffffff',
    '--sketch-cursor-border': '#929298',
    '--sketch-cursor-shadow': 'rgba(0, 0, 0, 0.32)',
    '--terminal-selection': 'rgba(196, 196, 205, 0.18)',
    '--context-bg': 'rgba(154, 114, 245, 0.16)',
    '--context-bg-hover': 'rgba(154, 114, 245, 0.24)',
    '--context-bg-active': 'rgba(154, 114, 245, 0.30)',
    '--context-accent': '#b898ff',
    '--context-border': 'rgba(168, 132, 255, 0.32)',
    '--logo-coral': '#f08f88',
    '--logo-blue': '#4d9abf',
    '--logo-yellow': '#f1be58',
    '--color-scheme': 'dark'
  },
  reducedTransparency: {
    '--chrome': '#1c1c20',
    '--glass': '#111110',
    '--popover': '#232323',
    '--glass-grain': 'none'
  }
}

/** OpenCourse Panda (warm off-white light) palette + piframe purple AI-context tokens. */
export const PANDA_THEME: ThemeDefinition = {
  id: 'panda',
  name: 'Panda',
  appearance: 'light',
  tokens: {
    '--fg': '#252529',
    '--muted': '#686873',
    '--bg': '#faf8f5',
    '--card': '#f2f0ec',
    '--accent': '#35353c',
    '--accent-fg': '#ffffff',
    '--border': '#d9d7d3',
    '--selected': 'linear-gradient(160deg, #e8e6e2 0%, #f0eeea 100%)',
    '--selected-edge': 'rgba(53, 53, 60, 0.10)',
    '--check-accent': '#565660',
    '--ok': '#287345',
    '--err': '#b73542',
    '--err-fg': '#ffffff',
    '--chip-bg': '#eceae6',
    '--chip-fg': '#53535e',
    '--ok-bg': '#edf7f0',
    '--ok-border': '#c3dfcb',
    '--err-bg': '#fff0f1',
    '--err-border': '#ebc4ca',
    '--accent-ring': 'rgba(53, 53, 60, 0.12)',
    '--code-bg': '#f6f4f0',
    '--bubble': '#f2f0ec',
    '--bubble-border': '#d9d7d3',
    '--composer-bg': '#faf8f5',
    '--scrollbar': 'rgba(53, 53, 60, 0.20)',
    '--scrollbar-hover': 'rgba(53, 53, 60, 0.38)',
    '--chrome': 'rgba(250, 248, 245, 0.72)',
    '--glass': 'rgba(250, 248, 245, 0.55)',
    '--popover': 'rgba(250, 248, 245, 0.88)',
    '--overlay': 'rgba(25, 25, 30, 0.48)',
    '--shadow-rgb': '53 53 60',
    '--hover-ring': 'rgba(53, 53, 60, 0.12)',
    '--editor-active-line': 'rgba(53, 53, 60, 0.04)',
    '--sketch-background': '#eeeeee',
    '--sketch-brush': '#242428',
    '--sketch-cursor-border': '#87878e',
    '--sketch-cursor-shadow': 'rgba(53, 53, 60, 0.16)',
    '--terminal-selection': 'rgba(53, 53, 60, 0.16)',
    '--context-bg': 'rgba(124, 77, 232, 0.11)',
    '--context-bg-hover': 'rgba(124, 77, 232, 0.17)',
    '--context-bg-active': 'rgba(124, 77, 232, 0.22)',
    '--context-accent': '#6b3fd4',
    '--context-border': 'rgba(124, 77, 232, 0.28)',
    '--logo-coral': '#e48a7a',
    '--logo-blue': '#4f8eb3',
    '--logo-yellow': '#eab65d',
    '--color-scheme': 'light'
  },
  reducedTransparency: {
    '--chrome': '#f2f0ec',
    '--glass': '#f6f4f0',
    '--popover': '#faf8f5',
    '--glass-grain': 'none'
  }
}

const DARK_CHROME_STYLE_ID = 'piframe-panda-dark-chrome'

/**
 * Matches opencourse-notebook's `core/theme/dark-chrome.ts`:
 * On Panda light theme, select chrome controls (titlebar, reading-size pill, send button,
 * tooltips, table headers) retain Bond's crisp dark contrast chrome.
 */
function buildPandaDarkChromeCss(): string {
  const surfaces = [
    '.titlebar[data-dark-chrome]',
    '.reading-size',
    '.prose th',
    '.writing-preview th',
    '.tooltip',
    '.cm-tooltip',
    '.sidechat-latest',
    '.sidechat-send'
  ].join(', ')

  const bondVars = Object.entries(BOND_THEME.tokens)
    .map(([key, value]) => `  ${key}: ${value};`)
    .join('\n')

  return `${surfaces} {\n${bondVars}\n  color: var(--fg);\n  color-scheme: dark;\n}\n.sidechat-send:enabled {\n  background-color: var(--chip-bg);\n  color: var(--fg);\n}\n.titlebar[data-dark-chrome] {\n  --chrome: #181818;\n  color-scheme: dark;\n}\n@media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {\n  .titlebar[data-dark-chrome] { --chrome: #1c1c20; }\n}\n`
}

const THEME_APPLIED_EVENT = 'piframe:theme-applied'

/** Subscribe to theme variable updates (for CodeMirror and SketchCanvas live refresh). */
export function onThemeApplied(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener(THEME_APPLIED_EVENT, listener)
  return () => window.removeEventListener(THEME_APPLIED_EVENT, listener)
}

/**
 * Apply Bond dark or Panda light CSS variables onto `document.documentElement`,
 * including reduced-transparency overrides and Panda's dark-chrome accents.
 */
export function applyThemeVariables(
  themeId: ThemeId,
  effectiveAppearance: EffectiveAppearance,
  reducedTransparency: boolean
): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const definition = effectiveAppearance === 'light' ? PANDA_THEME : BOND_THEME

  // Reset any previous reduced-transparency grain override before applying tokens.
  root.style.removeProperty('--glass-grain')

  for (const [key, value] of Object.entries(definition.tokens)) {
    root.style.setProperty(key, value)
  }

  if (reducedTransparency) {
    for (const [key, value] of Object.entries(definition.reducedTransparency)) {
      root.style.setProperty(key, value)
    }
  }

  root.dataset.theme = themeId
  root.dataset.appearance = effectiveAppearance
  root.dataset.reducedTransparency = reducedTransparency ? 'true' : 'false'
  root.style.colorScheme = effectiveAppearance

  const existingStyle = document.getElementById(DARK_CHROME_STYLE_ID)
  if (definition.id === 'panda') {
    const style = existingStyle ?? document.createElement('style')
    style.id = DARK_CHROME_STYLE_ID
    style.textContent = buildPandaDarkChromeCss()
    if (!style.isConnected) document.head.append(style)
  } else {
    existingStyle?.remove()
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(THEME_APPLIED_EVENT))
  }
}
