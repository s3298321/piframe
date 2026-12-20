import type { CSSProperties } from 'react'

export interface AnsiSegment {
  text: string
  className?: string
  style?: CSSProperties
}

interface AnsiState {
  bold: boolean
  dim: boolean
  italic: boolean
  underline: boolean
  fgClass?: string
  bgClass?: string
  fgColor?: string
  bgColor?: string
}

const STANDARD_COLORS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white'
] as const

const BRIGHT_COLORS = [
  'bright-black',
  'bright-red',
  'bright-green',
  'bright-yellow',
  'bright-blue',
  'bright-magenta',
  'bright-cyan',
  'bright-white'
] as const

const ANSI_256_BASE = [
  '#1e1e22', '#e06c75', '#78bd91', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#dcdfe4',
  '#5c6370', '#ff7b72', '#8fd1a6', '#f2d08b', '#79c0ff', '#d2a8ff', '#76d4df', '#ffffff'
] as const

// Matches SGR CSI (\x1b[...m), other CSI sequences, and OSC sequences (\x1b]...\x07 or \x1b\\).
const ANSI_TOKEN_RE = /\u001b(?:\[([0-9;]*)([A-Za-z])|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g

function ansi256ToHex(index: number): string | undefined {
  if (index < 0 || index > 255 || !Number.isInteger(index)) return undefined
  if (index < 16) return ANSI_256_BASE[index]
  if (index >= 232) {
    const shade = 8 + (index - 232) * 10
    return `rgb(${shade}, ${shade}, ${shade})`
  }
  const offset = index - 16
  const r = Math.floor(offset / 36)
  const g = Math.floor((offset % 36) / 6)
  const b = offset % 6
  const channel = (v: number): number => (v === 0 ? 0 : 55 + v * 40)
  return `rgb(${channel(r)}, ${channel(g)}, ${channel(b)})`
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)))
}

function resetState(state: AnsiState): void {
  state.bold = false
  state.dim = false
  state.italic = false
  state.underline = false
  state.fgClass = undefined
  state.bgClass = undefined
  state.fgColor = undefined
  state.bgColor = undefined
}

function applySgrCodes(state: AnsiState, rawParams: string): void {
  const codes = rawParams === '' ? [0] : rawParams.split(';').map((part) => (part === '' ? 0 : Number.parseInt(part, 10)))
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i]
    if (code === undefined || Number.isNaN(code)) continue
    if (code === 0) {
      resetState(state)
    } else if (code === 1) {
      state.bold = true
    } else if (code === 2) {
      state.dim = true
    } else if (code === 3) {
      state.italic = true
    } else if (code === 4) {
      state.underline = true
    } else if (code === 22) {
      state.bold = false
      state.dim = false
    } else if (code === 23) {
      state.italic = false
    } else if (code === 24) {
      state.underline = false
    } else if (code >= 30 && code <= 37) {
      state.fgClass = `ansi-fg-${STANDARD_COLORS[code - 30]}`
      state.fgColor = undefined
    } else if (code === 39) {
      state.fgClass = undefined
      state.fgColor = undefined
    } else if (code >= 40 && code <= 47) {
      state.bgClass = `ansi-bg-${STANDARD_COLORS[code - 40]}`
      state.bgColor = undefined
    } else if (code === 49) {
      state.bgClass = undefined
      state.bgColor = undefined
    } else if (code >= 90 && code <= 97) {
      state.fgClass = `ansi-fg-${BRIGHT_COLORS[code - 90]}`
      state.fgColor = undefined
    } else if (code >= 100 && code <= 107) {
      state.bgClass = `ansi-bg-${BRIGHT_COLORS[code - 100]}`
      state.bgColor = undefined
    } else if (code === 38 || code === 48) {
      const isFg = code === 38
      const mode = codes[i + 1]
      if (mode === 5 && codes[i + 2] !== undefined) {
        const color = ansi256ToHex(codes[i + 2]!)
        if (color) {
          if (isFg) {
            state.fgClass = undefined
            state.fgColor = color
          } else {
            state.bgClass = undefined
            state.bgColor = color
          }
        }
        i += 2
      } else if (mode === 2 && codes[i + 4] !== undefined) {
        const color = `rgb(${clampByte(codes[i + 2]!)}, ${clampByte(codes[i + 3]!)}, ${clampByte(codes[i + 4]!)})`
        if (isFg) {
          state.fgClass = undefined
          state.fgColor = color
        } else {
          state.bgClass = undefined
          state.bgColor = color
        }
        i += 4
      }
    }
  }
}

function buildSegment(text: string, state: AnsiState): AnsiSegment {
  const classes: string[] = []
  if (state.bold) classes.push('ansi-bold')
  if (state.dim) classes.push('ansi-dim')
  if (state.italic) classes.push('ansi-italic')
  if (state.underline) classes.push('ansi-underline')
  if (state.fgClass) classes.push(state.fgClass)
  if (state.bgClass) classes.push(state.bgClass)

  const style: CSSProperties = {}
  if (state.fgColor) style.color = state.fgColor
  if (state.bgColor) style.backgroundColor = state.bgColor

  const segment: AnsiSegment = { text }
  if (classes.length > 0) segment.className = classes.join(' ')
  if (state.fgColor || state.bgColor) segment.style = style
  return segment
}

/** Parse ANSI SGR escape sequences into safe React-renderable styled segments. */
export function parseAnsi(input: string): AnsiSegment[] {
  const normalized = input.replace(/\r\n/g, '\n')
  if (!normalized.includes('\u001b')) {
    return normalized ? [{ text: normalized }] : []
  }

  const state: AnsiState = {
    bold: false,
    dim: false,
    italic: false,
    underline: false
  }
  const segments: AnsiSegment[] = []
  let lastIndex = 0
  ANSI_TOKEN_RE.lastIndex = 0

  for (let match = ANSI_TOKEN_RE.exec(normalized); match !== null; match = ANSI_TOKEN_RE.exec(normalized)) {
    if (match.index > lastIndex) {
      segments.push(buildSegment(normalized.slice(lastIndex, match.index), state))
    }
    const params = match[1]
    const finalChar = match[2]
    if (finalChar === 'm' && params !== undefined) {
      applySgrCodes(state, params)
    }
    lastIndex = match.index + match[0].length
  }

  if (lastIndex < normalized.length) {
    segments.push(buildSegment(normalized.slice(lastIndex), state))
  }

  return segments
}

/** Strip all ANSI escape sequences from text for plain display or accessibility labels. */
export function stripAnsi(input: string): string {
  return input.replace(/\r\n/g, '\n').replace(ANSI_TOKEN_RE, '')
}
