/**
 * Zero-dependency YAML frontmatter serializer and hand-edit-resilient parser
 * for `piframe-memory` Markdown entries.
 */

import {
  MAX_SUMMARY_LENGTH,
  MAX_TAG_LENGTH,
  MAX_TAGS_COUNT,
  MAX_TITLE_LENGTH,
  MEMORY_CATEGORIES,
  MEMORY_STATUSES,
  type MemoryCategory,
  type MemoryMetadata,
  type MemoryStatus
} from './types'

const CATEGORY_SET = new Set<string>(MEMORY_CATEGORIES)
const STATUS_SET = new Set<string>(MEMORY_STATUSES)

const YAML_SPECIAL_PLAIN_RE =
  /^(?:true|false|yes|no|on|off|null|~|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i
const YAML_UNSAFE_START_RE = /^[-?:,\[\]{}#&*!|>'"%@`]/
const YAML_UNSAFE_INLINE_RE = /(?::\s|\s#|[\r\n\t\\"'{}[\]])/

export interface ParseFallbackContext {
  category: MemoryCategory
  slug: string
  createdIso: string
  updatedIso: string
}

export interface ParsedMemoryDocument {
  metadata: MemoryMetadata
  content: string
}

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

export function sanitizeSingleLine(value: string, maxLen: number): string {
  const collapsed = value.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (collapsed.length <= maxLen) return collapsed
  return `${collapsed.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`
}

export function normalizeTags(rawTags: unknown): string[] {
  if (!Array.isArray(rawTags)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of rawTags) {
    if (typeof raw !== 'string') continue
    const clean = raw
      .replace(/[\r\n]+/g, ' ')
      .trim()
      .toLowerCase()
    if (!clean) continue
    const bounded = clean.slice(0, MAX_TAG_LENGTH)
    if (seen.has(bounded)) continue
    seen.add(bounded)
    out.push(bounded)
    if (out.length >= MAX_TAGS_COUNT) break
  }
  return out
}

export function formatYamlScalar(value: string): string {
  const clean = value.replace(/\r\n?/g, '\n')
  if (
    clean.length === 0 ||
    clean !== clean.trim() ||
    YAML_SPECIAL_PLAIN_RE.test(clean) ||
    YAML_UNSAFE_START_RE.test(clean) ||
    YAML_UNSAFE_INLINE_RE.test(clean) ||
    clean.endsWith(':')
  ) {
    return JSON.stringify(clean)
  }
  return clean
}

export function parseYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return ''

  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (typeof parsed === 'string') return parsed
    } catch {
      return trimmed.slice(1, -1)
    }
  }

  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'")
  }

  return trimmed
}

function parseInlineYamlList(raw: string): string[] {
  const inner = raw.trim().slice(1, -1).trim()
  if (!inner) return []

  const items: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!
    if (quote) {
      if (quote === '"' && ch === '\\' && i + 1 < inner.length) {
        current += ch + inner[i + 1]!
        i += 1
        continue
      }
      if (quote === "'" && ch === "'" && inner[i + 1] === "'") {
        current += "''"
        i += 1
        continue
      }
      if (ch === quote) {
        quote = null
      }
      current += ch
      continue
    }

    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }

    if (ch === ',') {
      items.push(parseYamlScalar(current))
      current = ''
      continue
    }

    current += ch
  }

  if (current.trim().length > 0) {
    items.push(parseYamlScalar(current))
  }
  return items
}

function humanizeSlug(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function deriveTitleFromBody(body: string, slug: string): string {
  for (const line of body.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const headingMatch = /^#{1,6}\s+(.+)$/.exec(trimmed)
    if (headingMatch?.[1]) {
      return sanitizeSingleLine(headingMatch[1], MAX_TITLE_LENGTH)
    }
    break
  }
  return sanitizeSingleLine(humanizeSlug(slug) || slug, MAX_TITLE_LENGTH)
}

function deriveSummaryFromBody(body: string, title: string): string {
  for (const line of body.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    if (/^#{1,6}\s+/.test(trimmed)) continue
    if (/^[-*_]{3,}$/.test(trimmed)) continue
    const cleaned = trimmed.replace(/^[-*+]\s+/, '').replace(/^\d+\.\s+/, '')
    if (cleaned.length > 0) {
      return sanitizeSingleLine(cleaned, Math.min(160, MAX_SUMMARY_LENGTH))
    }
  }
  return sanitizeSingleLine(title, MAX_SUMMARY_LENGTH)
}

function normalizeIsoTimestamp(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) return fallback
  const trimmed = raw.trim()
  const parsed = Date.parse(trimmed)
  if (Number.isNaN(parsed)) return fallback
  return trimmed
}

function parseFrontmatterBlock(yamlBlock: string): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {}
  const lines = yamlBlock.split('\n')

  let activeListKey: string | null = null
  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    if (activeListKey && /^\s*-\s+/.test(rawLine)) {
      const itemText = rawLine.replace(/^\s*-\s+/, '')
      const existing = result[activeListKey]
      if (Array.isArray(existing)) {
        existing.push(parseYamlScalar(itemText))
      }
      continue
    }

    const kvMatch = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(rawLine)
    if (!kvMatch) {
      activeListKey = null
      continue
    }

    const key = kvMatch[1]!.toLowerCase()
    const rawVal = kvMatch[2]!.trim()

    if (rawVal === '') {
      result[key] = []
      activeListKey = key
      continue
    }

    activeListKey = null
    if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      result[key] = parseInlineYamlList(rawVal)
    } else {
      result[key] = parseYamlScalar(rawVal)
    }
  }

  return result
}

export function serializeMemoryDocument(metadata: MemoryMetadata, content: string): string {
  const lines: string[] = [
    '---',
    `title: ${formatYamlScalar(sanitizeSingleLine(metadata.title, MAX_TITLE_LENGTH))}`,
    `category: ${metadata.category}`,
    `summary: ${formatYamlScalar(sanitizeSingleLine(metadata.summary, MAX_SUMMARY_LENGTH))}`
  ]

  const tags = normalizeTags(metadata.tags)
  if (tags.length === 0) {
    lines.push('tags: []')
  } else {
    lines.push('tags:')
    for (const tag of tags) {
      lines.push(`  - ${formatYamlScalar(tag)}`)
    }
  }

  lines.push(`status: ${metadata.status}`)
  lines.push(`created: ${formatYamlScalar(metadata.created)}`)
  lines.push(`updated: ${formatYamlScalar(metadata.updated)}`)
  lines.push('---')

  const normalizedBody = normalizeLineEndings(content).trim()
  if (normalizedBody.length === 0) {
    return `${lines.join('\n')}\n`
  }
  return `${lines.join('\n')}\n\n${normalizedBody}\n`
}

export function parseMemoryDocument(
  rawText: string,
  fallback: ParseFallbackContext
): ParsedMemoryDocument {
  const normalized = normalizeLineEndings(rawText)
  let fields: Record<string, string | string[]> = {}
  let body = normalized

  if (normalized.startsWith('---\n') || normalized === '---') {
    const closeMatch = /\n---(?:\n|$)/.exec(normalized.slice(3))
    if (closeMatch) {
      const yamlBlock = normalized.slice(4, 3 + closeMatch.index)
      const afterClose = 3 + closeMatch.index + closeMatch[0].length
      fields = parseFrontmatterBlock(yamlBlock)
      body = normalized.slice(afterClose).replace(/^\n+/, '')
    }
  }

  const trimmedBody = body.replace(/\s+$/, '')

  const rawTitle = typeof fields.title === 'string' ? fields.title.trim() : ''
  const title = rawTitle
    ? sanitizeSingleLine(rawTitle, MAX_TITLE_LENGTH)
    : deriveTitleFromBody(trimmedBody, fallback.slug)

  const rawSummary = typeof fields.summary === 'string' ? fields.summary.trim() : ''
  const summary = rawSummary
    ? sanitizeSingleLine(rawSummary, MAX_SUMMARY_LENGTH)
    : deriveSummaryFromBody(trimmedBody, title)

  // Directory location is authoritative for category, though valid frontmatter is accepted if matching.
  const rawCategory = typeof fields.category === 'string' ? fields.category.trim().toLowerCase() : ''
  const category: MemoryCategory =
    CATEGORY_SET.has(rawCategory) && rawCategory === fallback.category
      ? (rawCategory as MemoryCategory)
      : fallback.category

  const rawStatus = typeof fields.status === 'string' ? fields.status.trim().toLowerCase() : ''
  const status: MemoryStatus = STATUS_SET.has(rawStatus) ? (rawStatus as MemoryStatus) : 'active'

  const tags = Array.isArray(fields.tags)
    ? normalizeTags(fields.tags)
    : typeof fields.tags === 'string' && fields.tags.trim().length > 0
      ? normalizeTags(fields.tags.split(','))
      : []

  const created = normalizeIsoTimestamp(fields.created, fallback.createdIso)
  const updated = normalizeIsoTimestamp(fields.updated, fallback.updatedIso)

  return {
    metadata: {
      title,
      category,
      summary,
      tags,
      status,
      created,
      updated
    },
    content: trimmedBody
  }
}
