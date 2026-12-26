export type ThemeId = 'system' | 'bond' | 'panda'
export type EffectiveAppearance = 'dark' | 'light'

export interface ThemeDefinition {
  id: 'bond' | 'panda'
  name: string
  appearance: EffectiveAppearance
  tokens: Record<string, string>
  reducedTransparency: Record<string, string>
}

/** OpenCourse Bond (default dark) palette + piframe semantic & context tokens. */
export const BOND_THEME: ThemeDefinition = {
  id: 'bond',
  name: 'Bond',
  appearance: 'dark',
  tokens: {
    '--fg': '#dedee3',
    '--muted': '#a5a5af',
    '--bg': '#111110',
    '--card': '#232323',
    '--code-bg': '#1d1d21',
    '--text-editor-bg': '#131313',
    '--accent': '#e4e4e8',
    '--accent-fg': '#202024',
    '--accent-ring': 'rgba(196, 196, 205, 0.15)',
    '--border': '#393940',
    '--border-strong': '#4e4e58',
    '--pane-divider': '#242424',
    '--selected': 'linear-gradient(160deg, #38383f 0%, #2c2c32 100%)',
    '--selected-edge': 'rgba(222, 222, 227, 0.10)',
    '--hover-bg': 'rgba(222, 222, 227, 0.07)',
    '--hover-ring': 'rgba(238, 238, 239, 0.12)',
    '--check-accent': '#565660',
    '--chip-bg': '#2b2b30',
    '--chip-fg': '#c5c5cd',
    '--ok': '#78bd91',
    '--ok-bg': '#13231a',
    '--ok-border': '#2b4b35',
    '--warn': '#f1be58',
    '--warn-bg': '#292112',
    '--warn-border': '#59441e',
    '--err': '#ee9292',
    '--err-fg': '#ffffff',
    '--err-bg': '#2b1719',
    '--err-border': '#563036',
    '--danger-solid-bg': '#6b2430',
    '--danger-solid-fg': '#fff0f1',
    '--danger-solid-border': '#8c3341',
    '--bubble': '#232323',
    '--bubble-border': '#42424a',
    '--composer-bg': '#232323',
    '--scrollbar': 'rgba(222, 222, 227, 0.18)',
    '--scrollbar-hover': 'rgba(222, 222, 227, 0.36)',
    '--chrome': 'rgba(0, 0, 0, 0.36)',
    '--glass': 'rgba(0, 0, 0, 0.48)',
    '--pill-bg': 'rgba(34, 34, 40, 0.46)',
    '--popover-glass-bg': '#111111',
    '--popover-glass-border': '#282828',
    '--popover-glass-shadow': '0 18px 44px -18px rgba(0, 0, 0, 0.80)',
    '--pill-border': 'rgba(255, 255, 255, 0.11)',
    '--pill-highlight': 'rgba(255, 255, 255, 0.08)',
    '--pill-shadow': '0 2px 10px rgba(0, 0, 0, 0.18)',
    '--glass-blur': '16px',
    '--glass-saturation': '1.08',
    '--glass-card-bg': 'color-mix(in srgb, var(--card) 34%, transparent)',
    '--glass-card-bg-hover': 'color-mix(in srgb, var(--card) 48%, transparent)',
    '--glass-card-bg-active': 'color-mix(in srgb, var(--card) 56%, transparent)',
    '--glass-card-border':
      'color-mix(in srgb, color-mix(in srgb, var(--card) 88%, var(--fg) 12%) 42%, transparent)',
    '--glass-card-border-hover':
      'color-mix(in srgb, color-mix(in srgb, var(--card) 84%, var(--fg) 16%) 56%, transparent)',
    '--glass-card-highlight': 'color-mix(in srgb, var(--pill-highlight) 32%, transparent)',
    '--control-bg': '#101010',
    '--control-border': '#2a2a2a',
    '--control-shadow': 'inset 0 1px 0 rgba(255, 255, 255, 0.06)',
    '--sheet-bg': '#151517',
    '--sheet-editor-bg': '#111113',
    '--sheet-surface': '#1b1b1e',
    '--sheet-label-fg': '#ffffff',
    '--sheet-backdrop': 'color-mix(in srgb, var(--overlay) 55%, transparent)',
    '--popover': 'rgba(0, 0, 0, 0.65)',
    '--overlay': 'rgba(0, 0, 0, 0.64)',
    '--shadow-rgb': '0 0 0',
    '--editor-active-line': 'rgba(255, 255, 255, 0.04)',
    '--terminal-selection': 'rgba(196, 196, 205, 0.18)',
    '--sketch-background': '#252525',
    '--sketch-brush': '#ffffff',
    '--sketch-cursor-border': '#929298',
    '--sketch-cursor-shadow': 'rgba(0, 0, 0, 0.32)',
    '--context-bg': 'rgba(154, 114, 245, 0.16)',
    '--context-bg-hover': 'rgba(154, 114, 245, 0.24)',
    '--context-bg-active': 'rgba(154, 114, 245, 0.30)',
    '--context-accent': '#b898ff',
    '--context-border': 'rgba(168, 132, 255, 0.32)',
    '--status-awaiting': '#f1be58',
    '--status-awaiting-ring': 'rgba(241, 190, 88, 0.25)',
    '--status-unread': '#5ea8ff',
    '--logo-coral': '#f08f88',
    '--logo-blue': '#4d9abf',
    '--logo-yellow': '#f1be58',
    '--color-scheme': 'dark'
  },
  reducedTransparency: {
    '--chrome': '#1c1c20',
    '--glass': '#0a0a0c',
    '--pill-bg': '#232327',
    '--popover-glass-bg': '#111111',
    '--popover-glass-border': '#282828',
    '--pill-border': '#393940',
    '--pill-highlight': 'rgba(255, 255, 255, 0.05)',
    '--pill-shadow': 'none',
    '--glass-card-bg': 'var(--card)',
    '--glass-card-bg-hover': 'color-mix(in srgb, var(--card) 92%, var(--fg) 8%)',
    '--glass-card-bg-active': 'color-mix(in srgb, var(--card) 86%, var(--fg) 14%)',
    '--glass-card-border': 'color-mix(in srgb, var(--card) 92%, var(--fg) 8%)',
    '--glass-card-border-hover': 'color-mix(in srgb, var(--card) 84%, var(--fg) 16%)',
    '--glass-card-highlight': 'transparent',
    '--popover': '#232323',
    '--glass-grain': 'none'
  }
}

/** OpenCourse Panda (warm off-white light) palette + piframe semantic & context tokens. */
export const PANDA_THEME: ThemeDefinition = {
  id: 'panda',
  name: 'Panda',
  appearance: 'light',
  tokens: {
    '--fg': '#252529',
    '--muted': '#686873',
    '--bg': '#faf8f5',
    '--card': '#f2f0ec',
    '--code-bg': '#f6f4f0',
    '--text-editor-bg': '#f6f4f0',
    '--accent': '#35353c',
    '--accent-fg': '#ffffff',
    '--accent-ring': 'rgba(53, 53, 60, 0.12)',
    '--border': '#d9d7d3',
    '--border-strong': '#bebcb6',
    '--pane-divider': '#dedede',
    '--selected': 'linear-gradient(160deg, #e8e6e2 0%, #f0eeea 100%)',
    '--selected-edge': 'rgba(53, 53, 60, 0.10)',
    '--hover-bg': 'rgba(53, 53, 60, 0.06)',
    '--hover-ring': 'rgba(53, 53, 60, 0.12)',
    '--check-accent': '#565660',
    '--chip-bg': '#eceae6',
    '--chip-fg': '#53535e',
    '--ok': '#287345',
    '--ok-bg': '#edf7f0',
    '--ok-border': '#c3dfcb',
    '--warn': '#b45309',
    '--warn-bg': '#fef7eb',
    '--warn-border': '#ebd1a0',
    '--err': '#b73542',
    '--err-fg': '#ffffff',
    '--err-bg': '#fff0f1',
    '--err-border': '#ebc4ca',
    '--danger-solid-bg': '#6b2430',
    '--danger-solid-fg': '#fff0f1',
    '--danger-solid-border': '#8c3341',
    '--bubble': '#f2f0ec',
    '--bubble-border': '#d9d7d3',
    '--composer-bg': '#faf8f5',
    '--scrollbar': 'rgba(53, 53, 60, 0.20)',
    '--scrollbar-hover': 'rgba(53, 53, 60, 0.38)',
    '--chrome': 'rgba(250, 248, 245, 0.72)',
    '--glass': 'rgba(250, 248, 245, 0.55)',
    '--pill-bg': 'rgba(255, 255, 255, 0.64)',
    '--popover-glass-bg': '#ffffff',
    '--popover-glass-border': '#e4e4e7',
    '--popover-glass-shadow': '0 16px 40px -18px rgba(0, 0, 0, 0.22)',
    '--pill-border': 'rgba(53, 53, 60, 0.11)',
    '--pill-highlight': 'rgba(255, 255, 255, 0.82)',
    '--pill-shadow': '0 2px 10px rgba(53, 53, 60, 0.07)',
    '--glass-blur': '12px',
    '--glass-saturation': '1.14',
    '--glass-card-bg': 'color-mix(in srgb, var(--card) 42%, transparent)',
    '--glass-card-bg-hover': 'color-mix(in srgb, var(--card) 58%, transparent)',
    '--glass-card-bg-active': 'color-mix(in srgb, var(--card) 68%, transparent)',
    '--glass-card-border':
      'color-mix(in srgb, color-mix(in srgb, var(--card) 88%, var(--fg) 12%) 46%, transparent)',
    '--glass-card-border-hover':
      'color-mix(in srgb, color-mix(in srgb, var(--card) 84%, var(--fg) 16%) 60%, transparent)',
    '--glass-card-highlight': 'color-mix(in srgb, var(--pill-highlight) 60%, transparent)',
    '--control-bg': '#ffffff',
    '--control-border': '#e2e2e2',
    '--control-shadow': '0 1px 2px rgba(0, 0, 0, 0.04)',
    '--sheet-bg': '#f2f0ec',
    '--sheet-editor-bg': '#ffffff',
    '--sheet-surface': '#f4f3ef',
    '--sheet-label-fg': '#252529',
    '--sheet-backdrop': 'color-mix(in srgb, var(--overlay) 55%, transparent)',
    '--popover': 'rgba(250, 248, 245, 0.92)',
    '--overlay': 'rgba(250, 248, 245, 0.60)',
    '--shadow-rgb': '53 53 60',
    '--editor-active-line': 'rgba(53, 53, 60, 0.04)',
    '--terminal-selection': 'rgba(53, 53, 60, 0.16)',
    '--sketch-background': '#eeeeee',
    '--sketch-brush': '#242428',
    '--sketch-cursor-border': '#87878e',
    '--sketch-cursor-shadow': 'rgba(53, 53, 60, 0.16)',
    '--context-bg': 'rgba(124, 77, 232, 0.11)',
    '--context-bg-hover': 'rgba(124, 77, 232, 0.17)',
    '--context-bg-active': 'rgba(124, 77, 232, 0.22)',
    '--context-accent': '#6b3fd4',
    '--context-border': 'rgba(124, 77, 232, 0.28)',
    '--status-awaiting': '#c9881c',
    '--status-awaiting-ring': 'rgba(201, 136, 28, 0.22)',
    '--status-unread': '#2f78c4',
    '--logo-coral': '#e48a7a',
    '--logo-blue': '#4f8eb3',
    '--logo-yellow': '#eab65d',
    '--color-scheme': 'light'
  },
  reducedTransparency: {
    '--chrome': '#f2f0ec',
    '--glass': '#f6f4f0',
    '--pill-bg': '#ffffff',
    '--popover-glass-bg': '#ffffff',
    '--popover-glass-border': '#e4e4e7',
    '--pill-border': '#d9d7d3',
    '--pill-highlight': 'transparent',
    '--pill-shadow': '0 1px 4px rgba(53, 53, 60, 0.06)',
    '--glass-card-bg': 'var(--card)',
    '--glass-card-bg-hover': 'color-mix(in srgb, var(--card) 92%, var(--fg) 8%)',
    '--glass-card-bg-active': 'color-mix(in srgb, var(--card) 86%, var(--fg) 14%)',
    '--glass-card-border': 'color-mix(in srgb, var(--card) 92%, var(--fg) 8%)',
    '--glass-card-border-hover': 'color-mix(in srgb, var(--card) 84%, var(--fg) 16%)',
    '--glass-card-highlight': 'transparent',
    '--popover': '#faf8f5',
    '--glass-grain': 'none'
  }
}

const DARK_CHROME_STYLE_ID = 'piframe-panda-dark-chrome'

/**
 * Matches OpenCourse's `core/theme/dark-chrome.ts`:
 * On Panda light theme, select floating chrome surfaces (send button,
 * table headers) retain Bond's crisp dark contrast chrome.
 */
export function buildPandaDarkChromeCss(): string {
  const surfaces = [
    '.prose th',
    '.pf-prose th',
    '.writing-preview th',
    '.cm-tooltip',
    '.sidechat-latest',
    '.sidechat-send'
  ].join(', ')

  const bondVars = Object.entries(BOND_THEME.tokens)
    .map(([key, value]) => `  ${key}: ${value};`)
    .join('\n')

  return `${surfaces} {\n${bondVars}\n  color: var(--fg);\n  color-scheme: dark;\n}\n.sidechat-send:enabled {\n  background-color: var(--chip-bg);\n  color: var(--fg);\n}\n`
}

const THEME_APPLIED_EVENT = 'piframe:theme-applied'

/** Subscribe to theme variable updates (for CodeMirror and canvas views). */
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
