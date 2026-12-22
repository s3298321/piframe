/**
 * Zero-dependency Excel number, date, time, and text format engine.
 * Implements Excel custom format codes (multi-section pos;neg;zero;text, currency,
 * percentages, thousands separators, scientific notation, fractions, 1900/1904 dates & times,
 * elapsed time brackets, quoted literals, escapes, and color/locale bracket tags).
 */

export interface NumberFormatOptions {
  date1904?: boolean
}

export interface ExcelDateParts {
  year: number
  month: number
  day: number
  dayOfWeek: number // 0 = Sunday .. 6 = Saturday
  hours: number
  minutes: number
  seconds: number
  milliseconds: number
}

const MS_PER_DAY = 86_400_000
const EXCEL_1900_EPOCH_POST_FEB29 = Date.UTC(1899, 11, 30)
const EXCEL_1900_EPOCH_PRE_FEB29 = Date.UTC(1899, 11, 31)
const EXCEL_1904_EPOCH = Date.UTC(1904, 0, 1)

const MONTH_NAMES_FULL = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
] as const

const MONTH_NAMES_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
] as const

const DAY_NAMES_FULL = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday'
] as const

const DAY_NAMES_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

const CONDITION_RE = /^(<=|>=|<>|=|<|>)(-?(?:\d+\.?\d*|\.\d+))$/
const ELAPSED_BRACKET_RE = /^\[(h+|m+|s+)\]$/i
const COLOR_TAG_RE =
  /^(?:black|blue|cyan|green|magenta|red|white|yellow|color\s*(?:[1-9]|[1-4]\d|5[0-6]))$/i

/** Convert calendar date parts (and optional time) to an Excel serial number. */
export function datePartsToExcelSerial(
  year: number,
  month: number,
  day: number,
  hours = 0,
  minutes = 0,
  seconds = 0,
  date1904 = false
): number | null {
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null
  const timeFrac = (hours * 3600 + minutes * 60 + seconds) / 86_400

  if (date1904) {
    const utcMs = Date.UTC(year, month - 1, day)
    if (!Number.isFinite(utcMs)) return null
    const days = Math.round((utcMs - EXCEL_1904_EPOCH) / MS_PER_DAY)
    return days + timeFrac
  }

  // Handle Excel's 1900-02-29 Lotus 1-2-3 leap-year bug explicitly.
  if (year === 1900 && month === 2 && day === 29) {
    return 60 + timeFrac
  }

  const utcMs = Date.UTC(year, month - 1, day)
  if (!Number.isFinite(utcMs)) return null
  const feb28_1900 = Date.UTC(1900, 1, 28)
  const epoch = utcMs <= feb28_1900 ? EXCEL_1900_EPOCH_PRE_FEB29 : EXCEL_1900_EPOCH_POST_FEB29
  const days = Math.round((utcMs - epoch) / MS_PER_DAY)
  return days + timeFrac
}

/** Convert an Excel serial date/time number into calendar date and time parts. */
export function excelSerialToDateParts(
  serial: number,
  date1904 = false,
  subSecondDigits = 0
): ExcelDateParts {
  const safeSerial = Number.isFinite(serial) ? serial : 0
  let daySerial = Math.floor(safeSerial)
  const frac = safeSerial - daySerial

  const scale = Math.pow(10, Math.min(3, Math.max(0, subSecondDigits)))
  let totalScaledSecs = Math.round(frac * 86_400 * scale)
  const scaledDay = 86_400 * scale
  if (totalScaledSecs >= scaledDay) {
    daySerial += Math.floor(totalScaledSecs / scaledDay)
    totalScaledSecs = totalScaledSecs % scaledDay
  }

  const wholeSeconds = Math.floor(totalScaledSecs / scale)
  const subUnit = totalScaledSecs - wholeSeconds * scale
  const milliseconds = Math.round((subUnit / scale) * 1000)

  const hours = Math.floor(wholeSeconds / 3600)
  const minutes = Math.floor((wholeSeconds % 3600) / 60)
  const seconds = wholeSeconds % 60

  if (!date1904 && daySerial === 60) {
    return {
      year: 1900,
      month: 2,
      day: 29,
      dayOfWeek: 3, // Excel considers 1900-02-29 Wednesday
      hours,
      minutes,
      seconds,
      milliseconds
    }
  }

  let utcMs: number
  if (date1904) {
    utcMs = EXCEL_1904_EPOCH + daySerial * MS_PER_DAY
  } else if (daySerial < 60) {
    utcMs = EXCEL_1900_EPOCH_PRE_FEB29 + daySerial * MS_PER_DAY
  } else {
    utcMs = EXCEL_1900_EPOCH_POST_FEB29 + daySerial * MS_PER_DAY
  }

  const d = new Date(utcMs)
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    dayOfWeek: d.getUTCDay(),
    hours,
    minutes,
    seconds,
    milliseconds
  }
}

/** Check whether an Excel number format string represents a date or time format. */
export function isExcelDateFormat(numFmt: string): boolean {
  if (!numFmt) return false
  const sections = splitFormatSections(numFmt)
  const first = sections[0]
  if (!first) return false
  return sectionIsDateTime(first)
}

/** Format a numeric or string value using an Excel number format code. */
export function formatExcelValue(
  value: number | string,
  fmt: string,
  options?: NumberFormatOptions
): string {
  const trimmed = fmt.trim()
  if (!trimmed || trimmed.toLowerCase() === 'general') {
    if (typeof value === 'number') {
      return formatGeneralNumber(value)
    }
    return value
  }

  const sections = splitFormatSections(trimmed)
  if (sections.length === 0) {
    return typeof value === 'number' ? formatGeneralNumber(value) : value
  }

  if (typeof value === 'string') {
    if (sections.length >= 4) {
      return formatTextSection(sections[3]!, value)
    }
    if (sections.length === 1 && sectionHasAtPlaceholder(sections[0]!)) {
      return formatTextSection(sections[0]!, value)
    }
    return value
  }

  if (!Number.isFinite(value)) {
    return String(value)
  }

  const num = Object.is(value, -0) ? 0 : value
  const selected = selectNumericSection(sections, num)
  const section = selected.section
  const effectiveNum = selected.useAbs ? Math.abs(num) : num

  if (section.trim() === '') {
    return ''
  }

  if (stripFormatDecorations(section).trim().toLowerCase() === 'general') {
    const formatted = formatGeneralNumber(effectiveNum)
    return selected.prependMinus && effectiveNum !== 0 ? `-${formatted}` : formatted
  }

  if (sectionIsDateTime(section)) {
    if (num < 0 && !options?.date1904) {
      return '###'
    }
    return formatDateTimeSection(section, num, options?.date1904 ?? false)
  }

  return formatNumericSection(section, effectiveNum, selected.prependMinus)
}

/** Format a number using Excel General formatting. */
export function formatGeneralNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value)
  const normalized = Object.is(value, -0) ? 0 : value
  return String(normalized)
}

interface ParsedSectionCondition {
  op: '<=' | '>=' | '<>' | '=' | '<' | '>'
  threshold: number
}

interface SelectedSection {
  section: string
  useAbs: boolean
  prependMinus: boolean
}

function splitFormatSections(fmt: string): string[] {
  const sections: string[] = []
  let current = ''
  let i = 0
  while (i < fmt.length) {
    const ch = fmt[i]!
    if (ch === '"') {
      current += ch
      i++
      while (i < fmt.length) {
        const c = fmt[i]!
        current += c
        i++
        if (c === '"') break
      }
      continue
    }
    if (ch === '\\' || ch === '_' || ch === '*') {
      current += ch
      if (i + 1 < fmt.length) {
        current += fmt[i + 1]!
        i += 2
      } else {
        i++
      }
      continue
    }
    if (ch === '[') {
      current += ch
      i++
      while (i < fmt.length) {
        const c = fmt[i]!
        current += c
        i++
        if (c === ']') break
      }
      continue
    }
    if (ch === ';') {
      sections.push(current)
      current = ''
      i++
      continue
    }
    current += ch
    i++
  }
  sections.push(current)
  return sections
}

function extractSectionCondition(section: string): ParsedSectionCondition | null {
  let i = 0
  while (i < section.length) {
    const ch = section[i]!
    if (ch === '"') {
      i++
      while (i < section.length && section[i] !== '"') i++
      i++
      continue
    }
    if (ch === '\\' || ch === '_' || ch === '*') {
      i += 2
      continue
    }
    if (ch === '[') {
      const close = section.indexOf(']', i + 1)
      if (close < 0) break
      const inner = section.slice(i + 1, close).trim()
      const m = CONDITION_RE.exec(inner)
      if (m) {
        return {
          op: m[1] as ParsedSectionCondition['op'],
          threshold: Number(m[2])
        }
      }
      i = close + 1
      continue
    }
    i++
  }
  return null
}

function matchesCondition(value: number, cond: ParsedSectionCondition): boolean {
  switch (cond.op) {
    case '=':
      return value === cond.threshold
    case '<>':
      return value !== cond.threshold
    case '<':
      return value < cond.threshold
    case '<=':
      return value <= cond.threshold
    case '>':
      return value > cond.threshold
    case '>=':
      return value >= cond.threshold
  }
}

function isExplicitNegativeCondition(cond: ParsedSectionCondition | null): boolean {
  return cond !== null && (cond.op === '<' || cond.op === '<=') && cond.threshold <= 0
}

function makeConditionalSelection(
  section: string,
  value: number,
  cond: ParsedSectionCondition | null
): SelectedSection {
  const isNeg = value < 0
  return {
    section,
    useAbs: isNeg,
    prependMinus: isNeg && !isExplicitNegativeCondition(cond)
  }
}

function selectNumericSection(sections: string[], value: number): SelectedSection {
  // Check if any of the first 3 sections carry explicit numeric conditions.
  const cond0 = sections[0] !== undefined ? extractSectionCondition(sections[0]) : null
  const cond1 = sections[1] !== undefined ? extractSectionCondition(sections[1]) : null
  const cond2 = sections[2] !== undefined ? extractSectionCondition(sections[2]) : null

  if (cond0 || cond1 || cond2) {
    if (cond0 && matchesCondition(value, cond0)) {
      return makeConditionalSelection(sections[0]!, value, cond0)
    }
    if (cond1 && matchesCondition(value, cond1)) {
      return makeConditionalSelection(sections[1]!, value, cond1)
    }
    if (cond2 && matchesCondition(value, cond2)) {
      return makeConditionalSelection(sections[2]!, value, cond2)
    }
    // Fallback to the first unconditional section among numeric sections.
    if (!cond1 && sections[1] !== undefined) {
      return makeConditionalSelection(sections[1], value, null)
    }
    if (!cond2 && sections[2] !== undefined) {
      return makeConditionalSelection(sections[2], value, null)
    }
    return makeConditionalSelection(sections[0]!, value, cond0)
  }

  if (sections.length === 1) {
    return {
      section: sections[0]!,
      useAbs: value < 0,
      prependMinus: value < 0
    }
  }
  if (sections.length === 2) {
    if (value < 0) {
      return { section: sections[1]!, useAbs: true, prependMinus: false }
    }
    return { section: sections[0]!, useAbs: false, prependMinus: false }
  }
  // 3 or 4 sections: pos;neg;zero(;text)
  if (value > 0) {
    return { section: sections[0]!, useAbs: false, prependMinus: false }
  }
  if (value < 0) {
    return { section: sections[1]!, useAbs: true, prependMinus: false }
  }
  return { section: sections[2]!, useAbs: false, prependMinus: false }
}

function stripFormatDecorations(section: string): string {
  let out = ''
  let i = 0
  while (i < section.length) {
    const ch = section[i]!
    if (ch === '"') {
      i++
      while (i < section.length && section[i] !== '"') i++
      i++
      continue
    }
    if (ch === '\\' || ch === '_' || ch === '*') {
      i += 2
      continue
    }
    if (ch === '[') {
      const close = section.indexOf(']', i + 1)
      if (close < 0) break
      i = close + 1
      continue
    }
    out += ch
    i++
  }
  return out
}

function sectionHasAtPlaceholder(section: string): boolean {
  return stripFormatDecorations(section).includes('@')
}

function formatTextSection(section: string, text: string): string {
  let out = ''
  let i = 0
  while (i < section.length) {
    const ch = section[i]!
    if (ch === '"') {
      i++
      while (i < section.length && section[i] !== '"') {
        out += section[i]!
        i++
      }
      i++
      continue
    }
    if (ch === '\\') {
      if (i + 1 < section.length) out += section[i + 1]!
      i += 2
      continue
    }
    if (ch === '_') {
      out += ' '
      i += 2
      continue
    }
    if (ch === '*') {
      i += 2
      continue
    }
    if (ch === '[') {
      const close = section.indexOf(']', i + 1)
      if (close < 0) break
      const tag = section.slice(i + 1, close)
      out += extractBracketLiteral(tag)
      i = close + 1
      continue
    }
    if (ch === '@') {
      out += text
      i++
      continue
    }
    out += ch
    i++
  }
  return out
}

function extractBracketLiteral(tag: string): string {
  const trimmed = tag.trim()
  if (COLOR_TAG_RE.test(trimmed)) return ''
  if (CONDITION_RE.test(trimmed)) return ''
  if (trimmed.startsWith('$')) {
    // Currency / locale tag like [$€-407] or [$$-409] or [$-409]
    const dash = trimmed.indexOf('-')
    const symbol = dash >= 0 ? trimmed.slice(1, dash) : trimmed.slice(1)
    return symbol
  }
  return ''
}

function sectionIsDateTime(section: string): boolean {
  let i = 0
  while (i < section.length) {
    const ch = section[i]!
    if (ch === '"') {
      i++
      while (i < section.length && section[i] !== '"') i++
      i++
      continue
    }
    if (ch === '\\' || ch === '_' || ch === '*') {
      i += 2
      continue
    }
    if (ch === '[') {
      const close = section.indexOf(']', i + 1)
      if (close < 0) break
      const bracketToken = section.slice(i, close + 1)
      if (ELAPSED_BRACKET_RE.test(bracketToken)) return true
      i = close + 1
      continue
    }
    const lower = ch.toLowerCase()
    if (lower === 'y' || lower === 'm' || lower === 'd' || lower === 'h' || lower === 's') {
      return true
    }
    if (lower === 'a') {
      const rest = section.slice(i).toLowerCase()
      if (rest.startsWith('am/pm') || rest.startsWith('a/p')) return true
    }
    i++
  }
  return false
}

type DateToken =
  | { kind: 'literal'; text: string }
  | { kind: 'year'; len: number }
  | { kind: 'month_or_min'; len: number }
  | { kind: 'day'; len: number }
  | { kind: 'hour'; len: number }
  | { kind: 'second'; len: number }
  | { kind: 'subsecond'; len: number }
  | { kind: 'ampm'; raw: string }
  | { kind: 'elapsed'; unit: 'h' | 'm' | 's'; len: number }

function formatDateTimeSection(section: string, serial: number, date1904: boolean): string {
  const tokens: DateToken[] = []
  let hasAmPm = false
  let subSecondDigits = 0
  let i = 0

  while (i < section.length) {
    const ch = section[i]!
    if (ch === '"') {
      i++
      let lit = ''
      while (i < section.length && section[i] !== '"') {
        lit += section[i]!
        i++
      }
      i++
      tokens.push({ kind: 'literal', text: lit })
      continue
    }
    if (ch === '\\') {
      tokens.push({ kind: 'literal', text: i + 1 < section.length ? section[i + 1]! : '' })
      i += 2
      continue
    }
    if (ch === '_') {
      tokens.push({ kind: 'literal', text: ' ' })
      i += 2
      continue
    }
    if (ch === '*') {
      i += 2
      continue
    }
    if (ch === '[') {
      const close = section.indexOf(']', i + 1)
      if (close < 0) break
      const full = section.slice(i, close + 1)
      const elapsedMatch = ELAPSED_BRACKET_RE.exec(full)
      if (elapsedMatch) {
        const inner = elapsedMatch[1]!
        tokens.push({
          kind: 'elapsed',
          unit: inner[0]!.toLowerCase() as 'h' | 'm' | 's',
          len: inner.length
        })
      } else {
        const lit = extractBracketLiteral(section.slice(i + 1, close))
        if (lit) tokens.push({ kind: 'literal', text: lit })
      }
      i = close + 1
      continue
    }

    const restLower = section.slice(i).toLowerCase()
    if (restLower.startsWith('am/pm')) {
      hasAmPm = true
      tokens.push({ kind: 'ampm', raw: section.slice(i, i + 5) })
      i += 5
      continue
    }
    if (restLower.startsWith('a/p')) {
      hasAmPm = true
      tokens.push({ kind: 'ampm', raw: section.slice(i, i + 3) })
      i += 3
      continue
    }

    const lower = ch.toLowerCase()
    if (lower === 'y' || lower === 'm' || lower === 'd' || lower === 'h' || lower === 's') {
      let end = i + 1
      while (end < section.length && section[end]!.toLowerCase() === lower) end++
      const len = end - i
      if (lower === 'y') tokens.push({ kind: 'year', len })
      else if (lower === 'm') tokens.push({ kind: 'month_or_min', len })
      else if (lower === 'd') tokens.push({ kind: 'day', len })
      else if (lower === 'h') tokens.push({ kind: 'hour', len })
      else tokens.push({ kind: 'second', len })
      i = end
      continue
    }

    if (ch === '.' && i + 1 < section.length && section[i + 1] === '0') {
      // Sub-second fractional part like ss.0 or ss.000
      const prevNonLit = findPrevDateToken(tokens)
      if (prevNonLit && (prevNonLit.kind === 'second' || (prevNonLit.kind === 'elapsed' && prevNonLit.unit === 's'))) {
        let end = i + 1
        while (end < section.length && section[end] === '0') end++
        const digits = end - (i + 1)
        subSecondDigits = Math.max(subSecondDigits, digits)
        tokens.push({ kind: 'subsecond', len: digits })
        i = end
        continue
      }
    }

    tokens.push({ kind: 'literal', text: ch })
    i++
  }

  // Disambiguate `m` / `mm` between month and minute using neighboring hour/second tokens.
  const isMinuteToken = new Array<boolean>(tokens.length).fill(false)
  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx]!
    if (tok.kind !== 'month_or_min' || tok.len > 2) continue
    // Look backward for hour (ignoring literals)
    let prev: DateToken | null = null
    for (let j = idx - 1; j >= 0; j--) {
      if (tokens[j]!.kind !== 'literal') {
        prev = tokens[j]!
        break
      }
    }
    // Look forward for second (ignoring literals)
    let next: DateToken | null = null
    for (let j = idx + 1; j < tokens.length; j++) {
      if (tokens[j]!.kind !== 'literal') {
        next = tokens[j]!
        break
      }
    }
    if (
      (prev && (prev.kind === 'hour' || (prev.kind === 'elapsed' && prev.unit === 'h'))) ||
      (next && (next.kind === 'second' || (next.kind === 'elapsed' && next.unit === 's')))
    ) {
      isMinuteToken[idx] = true
    }
  }

  const parts = excelSerialToDateParts(serial, date1904, subSecondDigits)
  const totalSeconds = Math.round(serial * 86_400)
  const totalMinutes = Math.floor(totalSeconds / 60)
  const totalHours = Math.floor(totalSeconds / 3600)

  let out = ''
  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx]!
    switch (tok.kind) {
      case 'literal':
        out += tok.text
        break
      case 'year':
        if (tok.len <= 2) {
          out += String(parts.year % 100).padStart(2, '0')
        } else {
          out += String(parts.year).padStart(4, '0')
        }
        break
      case 'month_or_min':
        if (isMinuteToken[idx]) {
          out += tok.len >= 2 ? String(parts.minutes).padStart(2, '0') : String(parts.minutes)
        } else if (tok.len === 1) {
          out += String(parts.month)
        } else if (tok.len === 2) {
          out += String(parts.month).padStart(2, '0')
        } else if (tok.len === 3) {
          out += MONTH_NAMES_SHORT[parts.month - 1] ?? ''
        } else if (tok.len === 4) {
          out += MONTH_NAMES_FULL[parts.month - 1] ?? ''
        } else {
          out += (MONTH_NAMES_FULL[parts.month - 1] ?? '').slice(0, 1)
        }
        break
      case 'day':
        if (tok.len === 1) {
          out += String(parts.day)
        } else if (tok.len === 2) {
          out += String(parts.day).padStart(2, '0')
        } else if (tok.len === 3) {
          out += DAY_NAMES_SHORT[parts.dayOfWeek] ?? ''
        } else {
          out += DAY_NAMES_FULL[parts.dayOfWeek] ?? ''
        }
        break
      case 'hour': {
        const hr = hasAmPm ? parts.hours % 12 || 12 : parts.hours
        out += tok.len >= 2 ? String(hr).padStart(2, '0') : String(hr)
        break
      }
      case 'second':
        out += tok.len >= 2 ? String(parts.seconds).padStart(2, '0') : String(parts.seconds)
        break
      case 'subsecond': {
        const fracStr = String(parts.milliseconds).padStart(3, '0').slice(0, tok.len)
        out += `.${fracStr.padEnd(tok.len, '0')}`
        break
      }
      case 'ampm': {
        const isPm = parts.hours >= 12
        if (tok.raw.length === 5) {
          const isLower = tok.raw[0] === 'a'
          out += isPm ? (isLower ? 'pm' : 'PM') : isLower ? 'am' : 'AM'
        } else {
          const isLower = tok.raw[0] === 'a'
          out += isPm ? (isLower ? 'p' : 'P') : isLower ? 'a' : 'A'
        }
        break
      }
      case 'elapsed': {
        const val = tok.unit === 'h' ? totalHours : tok.unit === 'm' ? totalMinutes : totalSeconds
        out += String(val).padStart(tok.len, '0')
        break
      }
    }
  }

  return out
}

function findPrevDateToken(tokens: DateToken[]): DateToken | null {
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (tokens[i]!.kind !== 'literal') return tokens[i]!
  }
  return null
}

type NumToken =
  | { kind: 'literal'; text: string }
  | { kind: 'digit'; ch: '0' | '#' | '?' }
  | { kind: 'dot' }
  | { kind: 'comma' }
  | { kind: 'percent' }
  | { kind: 'exp'; ch: 'E' | 'e'; sign: '+' | '-' }
  | { kind: 'slash' }

function tokenizeNumericSection(section: string): NumToken[] {
  const tokens: NumToken[] = []
  let i = 0
  while (i < section.length) {
    const ch = section[i]!
    if (ch === '"') {
      i++
      let lit = ''
      while (i < section.length && section[i] !== '"') {
        lit += section[i]!
        i++
      }
      i++
      tokens.push({ kind: 'literal', text: lit })
      continue
    }
    if (ch === '\\') {
      tokens.push({ kind: 'literal', text: i + 1 < section.length ? section[i + 1]! : '' })
      i += 2
      continue
    }
    if (ch === '_') {
      tokens.push({ kind: 'literal', text: ' ' })
      i += 2
      continue
    }
    if (ch === '*') {
      i += 2
      continue
    }
    if (ch === '[') {
      const close = section.indexOf(']', i + 1)
      if (close < 0) break
      const lit = extractBracketLiteral(section.slice(i + 1, close))
      if (lit) tokens.push({ kind: 'literal', text: lit })
      i = close + 1
      continue
    }
    if (ch === '0' || ch === '#' || ch === '?') {
      tokens.push({ kind: 'digit', ch })
      i++
      continue
    }
    if (ch === '.') {
      tokens.push({ kind: 'dot' })
      i++
      continue
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma' })
      i++
      continue
    }
    if (ch === '%') {
      tokens.push({ kind: 'percent' })
      i++
      continue
    }
    if ((ch === 'E' || ch === 'e') && (section[i + 1] === '+' || section[i + 1] === '-')) {
      tokens.push({ kind: 'exp', ch, sign: section[i + 1] as '+' | '-' })
      i += 2
      continue
    }
    if (ch === '/') {
      tokens.push({ kind: 'slash' })
      i++
      continue
    }
    tokens.push({ kind: 'literal', text: ch })
    i++
  }
  return tokens
}

function formatNumericSection(section: string, rawValue: number, prependMinus: boolean): string {
  const tokens = tokenizeNumericSection(section)
  const hasAnyDigit = tokens.some((t) => t.kind === 'digit')
  if (!hasAnyDigit) {
    // Pure literal section (e.g. zero section `"-"`, `"Zero"`, `_(* "-"_)`).
    let out = ''
    for (const t of tokens) {
      if (t.kind === 'literal') out += t.text
      else if (t.kind === 'percent') out += '%'
      else if (t.kind === 'dot') out += '.'
      else if (t.kind === 'comma') out += ','
      else if (t.kind === 'slash') out += '/'
    }
    return out
  }

  // Check for scientific notation.
  const expIdx = tokens.findIndex((t) => t.kind === 'exp')
  if (expIdx >= 0) {
    return formatScientificSection(tokens, expIdx, rawValue, prependMinus)
  }

  // Check for fraction notation (e.g. `# ?/?`, `# ??/??`).
  const slashIdx = tokens.findIndex((t) => t.kind === 'slash')
  if (slashIdx >= 0) {
    return formatFractionSection(tokens, slashIdx, rawValue, prependMinus)
  }

  // Apply percent scaling and trailing comma (thousands) scaling.
  let value = rawValue
  for (const t of tokens) {
    if (t.kind === 'percent') value *= 100
  }

  const dotIdx = tokens.findIndex((t) => t.kind === 'dot')
  const intEndIdx = dotIdx >= 0 ? dotIdx : tokens.length

  // Separate integer part tokens and fractional part tokens.
  const intTokens = tokens.slice(0, intEndIdx)
  const fracTokens = dotIdx >= 0 ? tokens.slice(dotIdx + 1) : []

  // Determine thousands grouping vs trailing scaling commas in intTokens.
  let lastIntDigitIdx = -1
  let firstIntDigitIdx = -1
  for (let i = 0; i < intTokens.length; i++) {
    if (intTokens[i]!.kind === 'digit') {
      if (firstIntDigitIdx < 0) firstIntDigitIdx = i
      lastIntDigitIdx = i
    }
  }

  let useThousands = false
  let scaleCommaCount = 0
  const activeCommas = new Set<number>()
  for (let i = 0; i < intTokens.length; i++) {
    if (intTokens[i]!.kind !== 'comma') continue
    if (lastIntDigitIdx >= 0 && i > lastIntDigitIdx) {
      scaleCommaCount++
      activeCommas.add(i)
    } else if (firstIntDigitIdx >= 0 && i > firstIntDigitIdx && i < lastIntDigitIdx) {
      useThousands = true
      activeCommas.add(i)
    }
  }

  if (scaleCommaCount > 0) {
    value /= Math.pow(1000, scaleCommaCount)
  }

  const fracDigitTokens = fracTokens.filter((t): t is Extract<NumToken, { kind: 'digit' }> => t.kind === 'digit')
  const fracDigitsCount = fracDigitTokens.length

  // Round value cleanly to fracDigitsCount decimal places.
  const rounded = roundHalfAwayFromZero(Math.abs(value), fracDigitsCount)
  const fixedStr = fracDigitsCount > 0 ? rounded.toFixed(fracDigitsCount) : String(Math.round(rounded))
  const [rawIntStr, rawFracStr = ''] = fixedStr.split('.')

  const isEffectiveZero = rounded === 0
  const showMinus = prependMinus && !isEffectiveZero

  // Format integer digits.
  const intDigitSlots: Array<{ tokenIdx: number; ch: '0' | '#' | '?' }> = []
  for (let i = 0; i < intTokens.length; i++) {
    const t = intTokens[i]!
    if (t.kind === 'digit') {
      intDigitSlots.push({ tokenIdx: i, ch: t.ch })
    }
  }

  const hasRequiredZeroInInt = intDigitSlots.some((s) => s.ch === '0')
  const intDigits = rawIntStr === '0' && !hasRequiredZeroInInt ? '' : rawIntStr!
  const formattedIntString = buildIntegerDigitString(intDigits, intDigitSlots, useThousands)

  // Format fractional digits.
  const formattedFracDigits = buildFractionDigitChars(rawFracStr, fracDigitTokens)

  // Reassemble output preserving literals in their exact token positions.
  let out = ''
  let placedInt = false
  let placedMinus = false
  const emitMinusIfNeeded = (): void => {
    if (showMinus && !placedMinus) {
      out += '-'
      placedMinus = true
    }
  }

  if (intDigitSlots.length === 0) {
    emitMinusIfNeeded()
  }

  for (let i = 0; i < intTokens.length; i++) {
    const t = intTokens[i]!
    if (t.kind === 'comma' && activeCommas.has(i)) {
      continue
    }
    if (t.kind === 'digit') {
      if (!placedInt) {
        emitMinusIfNeeded()
        out += formattedIntString
        placedInt = true
      }
      continue
    }
    if (t.kind === 'literal') {
      // Place minus before leading currency symbol if value is negative in 1-section format
      // (e.g. `-$1,234.50` matching Excel/SSF behavior for `$#,##0.00`).
      if (showMinus && !placedMinus && !placedInt) {
        emitMinusIfNeeded()
      }
      out += t.text
    } else if (t.kind === 'percent') {
      out += '%'
    } else if (t.kind === 'comma') {
      out += ','
    }
  }

  if (dotIdx >= 0) {
    if (!placedInt) emitMinusIfNeeded()
    const hasAnyFracOutput = formattedFracDigits.some((c) => c !== '')
    const hasForcedDot = fracDigitTokens.some((d) => d.ch === '0' || d.ch === '?')
    if (hasAnyFracOutput || hasForcedDot || fracDigitTokens.length === 0) {
      out += '.'
    }
    let fracPos = 0
    for (const t of fracTokens) {
      if (t.kind === 'digit') {
        out += formattedFracDigits[fracPos] ?? ''
        fracPos++
      } else if (t.kind === 'literal') {
        out += t.text
      } else if (t.kind === 'percent') {
        out += '%'
      } else if (t.kind === 'comma') {
        out += ','
      } else if (t.kind === 'dot') {
        out += '.'
      }
    }
  }

  return out
}

function buildIntegerDigitString(
  digits: string,
  slots: ReadonlyArray<{ ch: '0' | '#' | '?' }>,
  useThousands: boolean
): string {
  // Count minimum width from rightmost '0' or '?'.
  const totalSlots = slots.length
  let minZeroDigits = 0
  let minQuestionDigits = 0
  for (let i = 0; i < totalSlots; i++) {
    const fromRight = totalSlots - i
    if (slots[i]!.ch === '0' && fromRight > minZeroDigits) {
      minZeroDigits = fromRight
    }
    if (slots[i]!.ch === '?' && fromRight > minQuestionDigits) {
      minQuestionDigits = fromRight
    }
  }

  let padded = digits
  if (padded.length < minZeroDigits) {
    padded = padded.padStart(minZeroDigits, '0')
  }

  let result = useThousands ? insertThousandsCommas(padded) : padded
  if (padded.length < minQuestionDigits) {
    const padSpaces = minQuestionDigits - padded.length
    result = ' '.repeat(padSpaces) + result
  }
  return result
}

function insertThousandsCommas(digits: string): string {
  if (digits.length <= 3) return digits
  let out = ''
  const rem = digits.length % 3
  if (rem > 0) {
    out = digits.slice(0, rem)
  }
  for (let i = rem; i < digits.length; i += 3) {
    if (out.length > 0) out += ','
    out += digits.slice(i, i + 3)
  }
  return out
}

function buildFractionDigitChars(
  fracDigits: string,
  slots: ReadonlyArray<{ ch: '0' | '#' | '?' }>
): string[] {
  // Find last non-zero digit in fracDigits.
  let lastNonZero = -1
  for (let i = fracDigits.length - 1; i >= 0; i--) {
    if (fracDigits[i] !== '0') {
      lastNonZero = i
      break
    }
  }

  const out: string[] = []
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i]!
    const ch = fracDigits[i] ?? '0'
    if (slot.ch === '0') {
      out.push(ch)
    } else if (slot.ch === '#') {
      out.push(i <= lastNonZero ? ch : '')
    } else {
      // '?'
      out.push(i <= lastNonZero ? ch : ' ')
    }
  }
  return out
}

function formatScientificSection(
  tokens: NumToken[],
  expIdx: number,
  rawValue: number,
  prependMinus: boolean
): string {
  const mantissaTokens = tokens.slice(0, expIdx)
  const expToken = tokens[expIdx]! as Extract<NumToken, { kind: 'exp' }>
  const expTokens = tokens.slice(expIdx + 1)

  const dotIdx = mantissaTokens.findIndex((t) => t.kind === 'dot')
  const intSlots = (dotIdx >= 0 ? mantissaTokens.slice(0, dotIdx) : mantissaTokens).filter(
    (t): t is Extract<NumToken, { kind: 'digit' }> => t.kind === 'digit'
  )
  const fracSlots = (dotIdx >= 0 ? mantissaTokens.slice(dotIdx + 1) : []).filter(
    (t): t is Extract<NumToken, { kind: 'digit' }> => t.kind === 'digit'
  )
  const expSlots = expTokens.filter(
    (t): t is Extract<NumToken, { kind: 'digit' }> => t.kind === 'digit'
  )

  const absVal = Math.abs(rawValue)
  const isEngineering = intSlots.length >= 3 && intSlots.some((s) => s.ch === '#')
  let exponent = 0
  let mantissa = 0

  if (absVal !== 0) {
    exponent = Math.floor(Math.log10(absVal))
    if (isEngineering) {
      exponent = Math.floor(exponent / 3) * 3
    } else if (intSlots.length > 1 && intSlots.every((s) => s.ch === '0')) {
      exponent -= intSlots.length - 1
    }
    mantissa = absVal / Math.pow(10, exponent)
    // Round mantissa and handle carry (e.g. 9.999 -> 10.00 -> 1.00E+01).
    const roundedMantissa = roundHalfAwayFromZero(mantissa, fracSlots.length)
    const maxMantissa = isEngineering ? 1000 : Math.pow(10, Math.max(1, intSlots.length))
    if (roundedMantissa >= maxMantissa) {
      const step = isEngineering ? 3 : 1
      exponent += step
      mantissa = roundedMantissa / Math.pow(10, step)
    } else {
      mantissa = roundedMantissa
    }
  }

  const fixedMantissa =
    fracSlots.length > 0 ? mantissa.toFixed(fracSlots.length) : String(Math.round(mantissa))
  const [mInt = '0', mFrac = ''] = fixedMantissa.split('.')

  const formattedInt = buildIntegerDigitString(mInt, intSlots, false)
  const formattedFrac = buildFractionDigitChars(mFrac, fracSlots).join('')

  // Prefix literals before first digit in mantissa.
  let prefix = ''
  for (const t of mantissaTokens) {
    if (t.kind === 'digit' || t.kind === 'dot') break
    if (t.kind === 'literal') prefix += t.text
  }

  // Exponent formatting.
  const expSign = exponent < 0 ? '-' : expToken.sign === '+' ? '+' : ''
  const expMinZeros = expSlots.filter((s) => s.ch === '0').length
  const expStr = String(Math.abs(exponent)).padStart(Math.max(1, expMinZeros), '0')

  // Suffix literals after exponent digits.
  let suffix = ''
  let seenExpDigit = false
  for (const t of expTokens) {
    if (t.kind === 'digit') {
      seenExpDigit = true
      continue
    }
    if (seenExpDigit && t.kind === 'literal') suffix += t.text
  }

  const minus = prependMinus && absVal !== 0 ? '-' : ''
  const dotPart = dotIdx >= 0 && (formattedFrac.length > 0 || fracSlots.some((s) => s.ch === '0'))
    ? `.${formattedFrac}`
    : ''

  return `${minus}${prefix}${formattedInt}${dotPart}${expToken.ch}${expSign}${expStr}${suffix}`
}

function formatFractionSection(
  tokens: NumToken[],
  slashIdx: number,
  rawValue: number,
  prependMinus: boolean
): string {
  const beforeSlash = tokens.slice(0, slashIdx)
  const afterSlash = tokens.slice(slashIdx + 1)

  // Count denominator digit placeholders to set max denominator (e.g. ? -> 9, ?? -> 99, ??? -> 999).
  let denomDigits = 0
  for (const t of afterSlash) {
    if (t.kind === 'digit') denomDigits++
  }
  const maxDenom = Math.max(9, Math.pow(10, Math.min(4, denomDigits)) - 1)

  // Check if there is a whole-number part before the numerator (separated by literal space).
  const hasWholePart = beforeSlash.some((t, idx) => {
    if (t.kind !== 'literal' || !t.text.includes(' ')) return false
    const hasDigitBefore = beforeSlash.slice(0, idx).some((x) => x.kind === 'digit')
    const hasDigitAfter = beforeSlash.slice(idx + 1).some((x) => x.kind === 'digit')
    return hasDigitBefore && hasDigitAfter
  })

  const absVal = Math.abs(rawValue)
  const whole = hasWholePart ? Math.floor(absVal) : 0
  const fracPart = absVal - whole

  // Best rational approximation with denominator <= maxDenom.
  let bestNum = 0
  let bestDen = 1
  let bestErr = Math.abs(fracPart)
  for (let d = 1; d <= maxDenom; d++) {
    const n = Math.round(fracPart * d)
    const err = Math.abs(fracPart - n / d)
    if (err < bestErr - 1e-12) {
      bestErr = err
      bestNum = n
      bestDen = d
      if (err < 1e-10) break
    }
  }

  let adjWhole = whole
  if (hasWholePart && bestNum === bestDen) {
    adjWhole += 1
    bestNum = 0
  }

  const minus = prependMinus && absVal !== 0 ? '-' : ''
  if (hasWholePart) {
    if (bestNum === 0) {
      return `${minus}${adjWhole}`
    }
    return adjWhole === 0
      ? `${minus}${bestNum}/${bestDen}`
      : `${minus}${adjWhole} ${bestNum}/${bestDen}`
  }
  return `${minus}${bestNum}/${bestDen}`
}

function roundHalfAwayFromZero(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return value
  const factor = Math.pow(10, decimals)
  // Epsilon mitigates binary float representation artifacts like 1.005 * 100 = 100.49999999999999
  const scaled = value * factor
  const rounded = Math.floor(scaled + 0.5 + 1e-12)
  return rounded / factor
}
