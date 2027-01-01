/**
 * Zero-dependency email parsing, sanitization-prep, normalization, and formatting helpers.
 * Portable across Node.js 22 and Chromium renderer bundles.
 */

import type { EmailAddress } from './types'

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+$/
const NAME_ADDR_RE = /^(.*)<([^>]+)>\s*$/
const REPLY_PREFIX_RE = /^(?:re|fwd?|aw|wg|sv|vs|odp|rif)(?:\[\d+\]|\^\d+)?\s*:\s*/i
const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  mdash: '—',
  ndash: '–',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“'
}
const ENTITY_RE = /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g
const utf8Decoder = new TextDecoder('utf-8', { fatal: false })

function unquoteDisplayName(rawName: string): string {
  const trimmed = rawName.trim()
  if (trimmed.length >= 2 && trimmed[0] === '"' && trimmed[trimmed.length - 1] === '"') {
    return trimmed
      .slice(1, -1)
      .replace(/\\(["\\])/g, '$1')
      .trim()
  }
  return trimmed
}

export function parseEmailAddress(raw: string): EmailAddress | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  const angleMatch = NAME_ADDR_RE.exec(trimmed)
  if (angleMatch) {
    const email = angleMatch[2].trim().toLowerCase()
    if (!EMAIL_RE.test(email)) return null
    const name = unquoteDisplayName(angleMatch[1])
    return name ? { name, email } : { email }
  }

  const email = trimmed.toLowerCase()
  if (!EMAIL_RE.test(email)) return null
  return { email }
}

function splitAddressTokens(raw: string): string[] {
  const parts: string[] = []
  let current = ''
  let inDoubleQuote = false
  let angleDepth = 0
  let escaped = false

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (escaped) {
      current += ch
      escaped = false
      continue
    }
    if (inDoubleQuote) {
      current += ch
      if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inDoubleQuote = false
      }
      continue
    }
    if (ch === '"') {
      inDoubleQuote = true
      current += ch
      continue
    }
    if (ch === '<') {
      angleDepth++
      current += ch
      continue
    }
    if (ch === '>' && angleDepth > 0) {
      angleDepth--
      current += ch
      continue
    }
    if ((ch === ',' || ch === ';') && angleDepth === 0) {
      parts.push(current)
      current = ''
      continue
    }
    current += ch
  }

  if (current) {
    parts.push(current)
  }
  return parts
}

export function parseAddressList(raw: string | EmailAddress[] | undefined): EmailAddress[] {
  if (!raw) return []

  if (Array.isArray(raw)) {
    const normalized: EmailAddress[] = []
    for (const item of raw) {
      if (!item || typeof item.email !== 'string') continue
      const email = item.email.trim().toLowerCase()
      if (!EMAIL_RE.test(email)) continue
      const name = typeof item.name === 'string' ? item.name.trim() : ''
      normalized.push(name ? { name, email } : { email })
    }
    return normalized
  }

  if (typeof raw !== 'string') return []
  const result: EmailAddress[] = []
  for (const token of splitAddressTokens(raw)) {
    const parsed = parseEmailAddress(token)
    if (parsed) result.push(parsed)
  }
  return result
}

export function formatEmailAddress(addr: EmailAddress): string {
  const email = addr.email.trim()
  const name = addr.name?.trim()
  if (!name) return email
  if (/[,;"<>\\]/.test(name)) {
    const escaped = name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    return `"${escaped}" <${email}>`
  }
  return `${name} <${email}>`
}

export function formatAddressList(list: EmailAddress[]): string {
  return list.map(formatEmailAddress).filter(Boolean).join(', ')
}

export function decodeBase64Url(input: string): string {
  if (!input || typeof input !== 'string') return ''
  const cleaned = input.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  if (!cleaned) return ''
  const remainder = cleaned.length % 4
  if (remainder === 1) return ''
  const padded = remainder === 0 ? cleaned : cleaned + '='.repeat(4 - remainder)

  try {
    if (typeof atob === 'function') {
      const binary = atob(padded)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i)
      }
      return utf8Decoder.decode(bytes)
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(padded, 'base64').toString('utf8')
    }
    return ''
  } catch {
    return ''
  }
}

function decodeHtmlEntities(input: string): string {
  return input.replace(ENTITY_RE, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16)
      if (Number.isInteger(code) && code >= 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code)
      }
      return match
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10)
      if (Number.isInteger(code) && code >= 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code)
      }
      return match
    }
    const lower = entity.toLowerCase()
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower)
      ? NAMED_ENTITIES[lower]
      : match
  })
}

const INVISIBLE_PREHEADER_RE = /[\u00ad\u034f\u200b-\u200f\u2060\ufeff]+/g

export function htmlToPlainText(html: string): string {
  if (!html || typeof html !== 'string') return ''
  const withoutHidden = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '')

  const withBreaks = withoutHidden
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(
      /<\/?(?:p|div|li|tr|h[1-6]|blockquote|section|article|header|footer|table|ul|ol|pre|hr)\b[^>]*>/gi,
      '\n'
    )
    .replace(/<[^>]+>/g, '')

  const decoded = decodeHtmlEntities(withBreaks).replace(INVISIBLE_PREHEADER_RE, '')
  return decoded
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

export function makeSnippet(text: string, maxLen = 140): string {
  if (!text || typeof text !== 'string') return ''
  const normalized = decodeHtmlEntities(text)
    .replace(INVISIBLE_PREHEADER_RE, '')
    .replace(/[\s\u00a0]+/g, ' ')
    .trim()
  if (normalized.length <= maxLen) return normalized
  if (maxLen <= 1) return '…'.slice(0, Math.max(0, maxLen))
  return `${normalized.slice(0, maxLen - 1).trimEnd()}…`
}

export function normalizeSubjectForThread(subject: string): string {
  if (!subject || typeof subject !== 'string') return ''
  let current = subject.trim()
  while (REPLY_PREFIX_RE.test(current)) {
    current = current.replace(REPLY_PREFIX_RE, '').trim()
  }
  return current.replace(/\s+/g, ' ').trim().toLowerCase()
}

export function isSafeExternalUrl(url: string | null | undefined): boolean {
  if (!url || typeof url !== 'string') return false
  const trimmed = url.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    return (
      parsed.protocol === 'https:' ||
      parsed.protocol === 'http:' ||
      parsed.protocol === 'mailto:'
    )
  } catch {
    return false
  }
}

export function formatMessageTimestamp(iso: string, now: Date = new Date()): string {
  if (!iso || typeof iso !== 'string') return ''
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''

  const sameYear = date.getFullYear() === now.getFullYear()
  const sameMonth = sameYear && date.getMonth() === now.getMonth()
  const sameDay = sameMonth && date.getDate() === now.getDate()

  if (sameDay) {
    return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  }
  if (sameYear) {
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  }
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

export function formatRelativeTimestamp(
  iso: string | null | undefined,
  now: number = Date.now()
): string {
  if (!iso || typeof iso !== 'string') return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''

  const diff = Math.max(0, now - ms)
  if (diff < 60_000) return 'Just now'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d ago`

  const date = new Date(ms)
  const nowDate = new Date(now)
  if (date.getFullYear() === nowDate.getFullYear()) {
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  }
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}
