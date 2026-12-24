import type { ITheme } from '@xterm/xterm'
import type { ThemeState } from '@shared/types'

export const TERMINAL_FONT_FAMILY =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, "Courier New", monospace'

const BASE_FONT_SIZE = 13
const MIN_FONT_SIZE = 10
const MAX_FONT_SIZE = 24

export const BOND_XTERM_THEME: ITheme = {
  background: '#111110',
  foreground: '#dedee3',
  cursor: '#e4e4e8',
  cursorAccent: '#111110',
  selectionBackground: 'rgba(196, 196, 205, 0.22)',
  black: '#232326',
  red: '#ee9292',
  green: '#78bd91',
  yellow: '#f1be58',
  blue: '#6ba8e5',
  magenta: '#b898ff',
  cyan: '#6bc4c4',
  white: '#dedee3',
  brightBlack: '#6b6b76',
  brightRed: '#f5adad',
  brightGreen: '#95d4ab',
  brightYellow: '#f7d27e',
  brightBlue: '#8cc0f2',
  brightMagenta: '#cfb8ff',
  brightCyan: '#8cd9d9',
  brightWhite: '#ffffff'
}

export const PANDA_XTERM_THEME: ITheme = {
  background: '#faf8f5',
  foreground: '#252529',
  cursor: '#35353c',
  cursorAccent: '#faf8f5',
  selectionBackground: 'rgba(53, 53, 60, 0.16)',
  black: '#252529',
  red: '#b73542',
  green: '#287345',
  yellow: '#a15c07',
  blue: '#2a62a8',
  magenta: '#6b3fd4',
  cyan: '#1b7a7a',
  white: '#e8e6e2',
  brightBlack: '#686873',
  brightRed: '#cf4856',
  brightGreen: '#338d56',
  brightYellow: '#be700e',
  brightBlue: '#3b79c4',
  brightMagenta: '#8258e5',
  brightCyan: '#239494',
  brightWhite: '#faf8f5'
}

export function buildXtermTheme(themeState: ThemeState): ITheme {
  return themeState.effectiveAppearance === 'light'
    ? { ...PANDA_XTERM_THEME }
    : { ...BOND_XTERM_THEME }
}

export function computeTerminalFontSize(textScale: number): number {
  const safeScale = Number.isFinite(textScale) && textScale > 0 ? textScale : 1
  return Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round(BASE_FONT_SIZE * safeScale)))
}
