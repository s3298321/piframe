/**
 * Exact integer-cent monetary arithmetic, 1e8 nanounit quantity math,
 * Python-compatible JSON array serialization, and flexible calendar/date helpers.
 */

const NANO_SCALE = 100_000_000n

const FRENCH_MONTHS: Record<string, number> = {
  janv: 1,
  jan: 1,
  fevr: 2,
  févr: 2,
  feb: 2,
  mars: 3,
  mar: 3,
  avr: 4,
  apr: 4,
  mai: 5,
  may: 5,
  juin: 6,
  jun: 6,
  juil: 7,
  jul: 7,
  aout: 8,
  août: 8,
  aug: 8,
  sept: 9,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
  déc: 12
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  EUR: '€',
  USD: '$',
  GBP: '£',
  CHF: 'CHF ',
  JPY: '¥',
  CAD: 'CA$',
  AUD: 'A$'
}

function normalizeDecimalString(raw: string, decimalSep?: '.' | ','): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  // Parenthesized accounting negative e.g. "(123.45)"
  const parenNeg = trimmed.startsWith('(') && trimmed.endsWith(')')
  const unwrapped = parenNeg ? trimmed.slice(1, -1).trim() : trimmed
  // Strip known currency symbols/codes and spaces (including NBSP / French narrow NBSP \u202f)
  const withoutCurrency = unwrapped
    .replace(/(?:EUR|USD|GBP|CHF|JPY|CAD|AUD)/gi, '')
    .replace(/[€$£¥\s\u00a0\u202f]/g, '')

  // Reject any unexpected non-numeric characters (e.g. "N/A", "abc", "12abc34")
  if (!withoutCurrency || !/^[+\-]?\d[\d.,]*$|^[+\-]?[.,]\d+$/.test(withoutCurrency)) {
    throw new Error(`Invalid numeric value: "${raw}"`)
  }

  let cleaned = withoutCurrency
  const hasUsdOrAngloSymbol = /[$£¥]/.test(unwrapped) || /\b(?:USD|GBP|CAD|AUD)\b/i.test(unwrapped)

  if (decimalSep === ',') {
    cleaned = cleaned.replaceAll('.', '').replace(',', '.')
  } else if (decimalSep === '.') {
    cleaned = cleaned.replaceAll(',', '')
  } else {
    if (cleaned.includes(',') && cleaned.includes('.')) {
      if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
        cleaned = cleaned.replaceAll('.', '').replace(',', '.')
      } else {
        cleaned = cleaned.replaceAll(',', '')
      }
    } else if (cleaned.includes(',')) {
      const parts = cleaned.split(',')
      if (parts.length === 2 && parts[1].length === 3 && hasUsdOrAngloSymbol) {
        // e.g. "$1,531" -> thousands separator
        cleaned = cleaned.replaceAll(',', '')
      } else if (parts.length === 2 && parts[1].length <= 8) {
        cleaned = `${parts[0]}.${parts[1]}`
      } else {
        cleaned = cleaned.replaceAll(',', '')
      }
    }
  }

  if (parenNeg && !cleaned.startsWith('-')) {
    cleaned = `-${cleaned.replace(/^\+/, '')}`
  }
  return cleaned
}

/**
 * Parses a formatted currency string into signed integer minor units (cents)
 * using exact decimal string arithmetic (zero floating-point drift).
 */
export function parseSignedMinor(raw: string, decimalSep?: '.' | ','): number {
  const norm = normalizeDecimalString(raw, decimalSep)
  if (!norm) return 0

  let sign = 1
  let body = norm
  if (body.startsWith('-')) {
    sign = -1
    body = body.slice(1)
  } else if (body.startsWith('+')) {
    body = body.slice(1)
  }

  const [wholeRaw, fracRaw = ''] = body.split('.')
  const whole = wholeRaw ? Number.parseInt(wholeRaw, 10) : 0
  if (!Number.isFinite(whole)) {
    throw new Error(`Invalid monetary number: "${raw}"`)
  }
  const padded = fracRaw.padEnd(3, '0')
  let cents = Number.parseInt(padded.slice(0, 2), 10)
  const thirdDigit = Number.parseInt(padded[2] ?? '0', 10)
  if (thirdDigit >= 5) {
    cents += 1
  }
  const total = whole * 100 + cents
  return total === 0 ? 0 : sign * total
}

export function parseNumberFlexible(raw: string, decimalSep?: '.' | ','): number {
  const norm = normalizeDecimalString(raw, decimalSep)
  if (!norm) return 0
  const val = Number(norm)
  if (!Number.isFinite(val)) {
    throw new Error(`Invalid numeric value: "${raw}"`)
  }
  return val
}

/**
 * Parses a decimal string into signed BigInt nanounits (1e8 scale) for exact
 * investment quantity summation.
 */
export function parseDecimalNano(raw: string, decimalSep?: '.' | ','): bigint {
  const norm = normalizeDecimalString(raw, decimalSep)
  if (!norm) return 0n

  let sign = 1n
  let body = norm
  if (body.startsWith('-')) {
    sign = -1n
    body = body.slice(1)
  } else if (body.startsWith('+')) {
    body = body.slice(1)
  }

  // Handle scientific notation if ever encountered
  if (/[eE]/.test(body)) {
    const asNum = Number(norm)
    if (!Number.isFinite(asNum)) throw new Error(`Invalid quantity: "${raw}"`)
    return BigInt(Math.round(asNum * 1e8))
  }

  const [wholeRaw, fracRaw = ''] = body.split('.')
  const whole = wholeRaw ? BigInt(wholeRaw) : 0n
  const padded = fracRaw.padEnd(9, '0')
  let frac = BigInt(padded.slice(0, 8))
  if (Number(padded[8] ?? '0') >= 5) {
    frac += 1n
  }
  return sign * (whole * NANO_SCALE + frac)
}

export function nanoToNumber(nano: bigint): number {
  return Number(nano) / 1e8
}

export function numberToNano(n: number): bigint {
  if (!Number.isFinite(n)) return 0n
  return BigInt(Math.round(n * 1e8))
}

export function roundMoney(n: number): number {
  if (!Number.isFinite(n)) return 0
  const rounded = Math.round((n + Number.EPSILON * Math.sign(n)) * 100) / 100
  return Object.is(rounded, -0) ? 0 : rounded
}

export function round1(n: number): number {
  if (!Number.isFinite(n)) return 0
  const rounded = Math.round((n + Number.EPSILON * Math.sign(n)) * 10) / 10
  return Object.is(rounded, -0) ? 0 : rounded
}

export function minorToMajor(minor: number): number {
  return minor / 100
}

export function majorToMinor(major: number): number {
  return Math.round(major * 100)
}

export function formatMajor(value: number | null | undefined, currency = 'EUR'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })
  const sym = CURRENCY_SYMBOLS[currency.toUpperCase()] ?? `${currency.toUpperCase()} `
  const prefix = value < 0 ? '-' : ''
  return `${prefix}${sym}${formatted}`
}

export function formatMinor(minor: number | null | undefined, currency = 'EUR'): string {
  if (minor === null || minor === undefined || !Number.isFinite(minor)) return '—'
  return formatMajor(minor / 100, currency)
}

/**
 * Formats a flat array of strings/numbers identically to Python's
 * `json.dumps(items, ensure_ascii=False)` (using `", "` separator)
 * so legacy `finance-tracker` SHA-256 transaction IDs match byte-for-byte.
 */
export function pythonJsonArray(items: Array<string | number>): string {
  return `[${items.map((item) => JSON.stringify(item)).join(', ')}]`
}

export function isValidIsoDate(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

export function formatIsoDate(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function parseFlexibleDate(
  raw: string,
  hint: 'auto' | 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'DD.MM.YYYY' | 'DD.MM.YY' = 'auto'
): string {
  const s = raw.trim()
  if (!s) throw new Error('Empty date string')

  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const iso = s.slice(0, 10)
    if (isValidIsoDate(iso)) return iso
  }

  if (hint === 'MM/DD/YYYY') {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s)
    if (m) {
      const iso = `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`
      if (isValidIsoDate(iso)) return iso
    }
  }

  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s)
  if (slash) {
    const iso = `${slash[3]}-${slash[2].padStart(2, '0')}-${slash[1].padStart(2, '0')}`
    if (isValidIsoDate(iso)) return iso
  }

  const dot4 = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s)
  if (dot4) {
    const iso = `${dot4[3]}-${dot4[2].padStart(2, '0')}-${dot4[1].padStart(2, '0')}`
    if (isValidIsoDate(iso)) return iso
  }

  const dot2 = /^(\d{1,2})\.(\d{1,2})\.(\d{2})$/.exec(s)
  if (dot2) {
    const year = 2000 + Number(dot2[3])
    const iso = `${year}-${dot2[2].padStart(2, '0')}-${dot2[1].padStart(2, '0')}`
    if (isValidIsoDate(iso)) return iso
  }

  // French / English textual day-month-year e.g. "30 juil. 2024", "4 août 2024"
  const parts = s.split(/\s+/)
  if (parts.length === 3) {
    const dayNum = Number.parseInt(parts[0], 10)
    const monthKeyStr = parts[1].replace(/\.$/, '').toLowerCase()
    const yearNum = Number.parseInt(parts[2], 10)
    const monthNum = FRENCH_MONTHS[monthKeyStr]
    if (Number.isInteger(dayNum) && monthNum && Number.isInteger(yearNum)) {
      const iso = `${String(yearNum).padStart(4, '0')}-${String(monthNum).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`
      if (isValidIsoDate(iso)) return iso
    }
  }

  throw new Error(`Unrecognized date format: "${raw}"`)
}

export function monthKey(isoDate: string): string {
  return isoDate.slice(0, 7)
}

export function daysBetweenIso(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number)
  const [by, bm, bd] = b.split('-').map(Number)
  const utcA = Date.UTC(ay, am - 1, ad)
  const utcB = Date.UTC(by, bm - 1, bd)
  return Math.round((utcB - utcA) / 86_400_000)
}

export function addMonthsIso(monthStartIso: string, delta: number): string {
  const [y, m, d] = monthStartIso.split('-').map(Number)
  const totalMonths = y * 12 + (m - 1) + delta
  const nextY = Math.floor(totalMonths / 12)
  const nextM = (totalMonths % 12 + 12) % 12
  const maxDay = new Date(Date.UTC(nextY, nextM + 1, 0)).getUTCDate()
  const clampedDay = Math.min(d || 1, maxDay)
  return `${String(nextY).padStart(4, '0')}-${String(nextM + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`
}

export function endOfMonthIso(isoDate: string): string {
  const [y, m] = isoDate.split('-').map(Number)
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
}

export function daysInMonth(monthYm: string): number {
  const [y, m] = monthYm.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

export function enumerateMonths(startIso: string, endIso: string): string[] {
  if (!startIso || !endIso || startIso > endIso) return []
  const out: string[] = []
  let cur = `${startIso.slice(0, 7)}-01`
  const limit = `${endIso.slice(0, 7)}-01`
  while (cur <= limit) {
    out.push(cur.slice(0, 7))
    cur = addMonthsIso(cur, 1)
  }
  return out
}
