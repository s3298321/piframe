/**
 * Filesystem memory store for `piframe-memory`.
 *
 * Stores structured plaintext Markdown entries under `<rootDir>/<category>/<slug>.md`
 * with strict path containment, symlink escape protection, lazy directory creation,
 * and atomic writes.
 */

import { randomBytes } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import {
  normalizeLineEndings,
  normalizeTags,
  parseMemoryDocument,
  sanitizeSingleLine,
  serializeMemoryDocument
} from './frontmatter'
import {
  DEFAULT_SEARCH_LIMIT,
  MAX_CONTENT_BYTES,
  MAX_SEARCH_LIMIT,
  MAX_SUMMARY_LENGTH,
  MAX_TITLE_LENGTH,
  MEMORY_CATEGORIES,
  MEMORY_STATUSES,
  type MemoryCategory,
  type MemoryEntry,
  type MemoryIndexEntry,
  type MemoryMetadata,
  type MemorySearchMatch,
  type MemoryStats,
  type MemoryStatus
} from './types'

const CATEGORY_ORDER = new Map<MemoryCategory, number>(
  MEMORY_CATEGORIES.map((category, idx) => [category, idx])
)
const CATEGORY_SET = new Set<string>(MEMORY_CATEGORIES)
const STATUS_SET = new Set<string>(MEMORY_STATUSES)
const VALID_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/

export interface ListMemoriesOptions {
  category?: MemoryCategory
  tag?: string
  includeArchived?: boolean
}

export interface SearchMemoriesOptions {
  query: string
  category?: MemoryCategory
  tag?: string
  includeArchived?: boolean
  limit?: number
}

export interface WriteMemoryInput {
  category: string
  slug: string
  content: string
  title?: string
  summary?: string
  tags?: string[]
  status?: string
  mode?: 'replace' | 'append'
  now?: () => Date
}

export interface WriteMemoryResult {
  action: 'created' | 'updated' | 'appended'
  entry: MemoryEntry
}

export interface EditMemoryInput {
  id: string
  oldText?: string
  newText?: string
  title?: string
  summary?: string
  tags?: string[]
  status?: string
  now?: () => Date
}

export interface DeleteMemoryResult {
  deleted: boolean
  id: string
  filePath: string
}

export function validateCategory(raw: unknown): MemoryCategory {
  if (typeof raw !== 'string') {
    throw new Error(`Invalid category. Must be one of: ${MEMORY_CATEGORIES.join(', ')}.`)
  }
  const normalized = raw.trim().toLowerCase()
  if (!CATEGORY_SET.has(normalized)) {
    throw new Error(
      `Invalid category '${raw}'. Must be one of: ${MEMORY_CATEGORIES.join(', ')}.`
    )
  }
  return normalized as MemoryCategory
}

export function validateStatus(raw: unknown): MemoryStatus {
  if (typeof raw !== 'string') {
    throw new Error(`Invalid status. Must be one of: ${MEMORY_STATUSES.join(', ')}.`)
  }
  const normalized = raw.trim().toLowerCase()
  if (!STATUS_SET.has(normalized)) {
    throw new Error(`Invalid status '${raw}'. Must be one of: ${MEMORY_STATUSES.join(', ')}.`)
  }
  return normalized as MemoryStatus
}

export function validateSlug(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new Error('Invalid slug. Expected a lowercase kebab-case identifier (e.g. "profile").')
  }
  const trimmed = raw.trim().replace(/\.md$/i, '')
  if (!VALID_SLUG_RE.test(trimmed)) {
    throw new Error(
      `Invalid slug '${raw}'. Use lowercase letters, digits, and hyphens only (1-80 chars, starting with a letter or digit).`
    )
  }
  return trimmed
}

export function parseMemoryId(rawId: unknown): {
  id: string
  category: MemoryCategory
  slug: string
} {
  if (typeof rawId !== 'string' || rawId.trim().length === 0) {
    throw new Error('Memory id must be a non-empty string in "<category>/<slug>" format.')
  }
  const trimmed = rawId.trim().replace(/^\/+/, '').replace(/\.md$/i, '')
  const parts = trimmed.split('/')
  if (parts.length !== 2) {
    throw new Error(
      `Invalid memory id '${rawId}'. Expected "<category>/<slug>" (e.g. "user/profile" or "projects/piframe").`
    )
  }
  const category = validateCategory(parts[0])
  const slug = validateSlug(parts[1])
  return { id: `${category}/${slug}`, category, slug }
}

function nearestExistingAncestor(targetPath: string): string {
  let current = path.resolve(targetPath)
  while (!existsSync(current)) {
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return current
}

function isContainedIn(rootPath: string, candidatePath: string): boolean {
  const rel = path.relative(rootPath, candidatePath)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function assertContainedPath(rootDir: string, targetPath: string): void {
  const resolvedRoot = path.resolve(rootDir)
  const resolvedTarget = path.resolve(targetPath)

  if (!isContainedIn(resolvedRoot, resolvedTarget)) {
    throw new Error(`Refusing to access path outside memory root: '${targetPath}'.`)
  }

  const existingRoot = nearestExistingAncestor(resolvedRoot)
  const existingTarget = nearestExistingAncestor(resolvedTarget)

  const realRoot = existsSync(resolvedRoot)
    ? realpathSync(resolvedRoot)
    : path.join(realpathSync(existingRoot), path.relative(existingRoot, resolvedRoot))

  const realTarget = existsSync(resolvedTarget)
    ? realpathSync(resolvedTarget)
    : path.join(realpathSync(existingTarget), path.relative(existingTarget, resolvedTarget))

  if (!isContainedIn(realRoot, realTarget)) {
    throw new Error(`Refusing to follow symlink outside memory root: '${targetPath}'.`)
  }
}

export function resolveEntryFilePath(
  rootDir: string,
  category: MemoryCategory,
  slug: string
): string {
  const filePath = path.join(path.resolve(rootDir), category, `${slug}.md`)
  assertContainedPath(rootDir, filePath)
  return filePath
}

function isSafeEntryFile(rootDir: string, filePath: string): boolean {
  try {
    const lstat = lstatSync(filePath)
    if (lstat.isSymbolicLink()) {
      assertContainedPath(rootDir, filePath)
    }
    const stat = statSync(filePath)
    if (!stat.isFile()) return false
    assertContainedPath(rootDir, filePath)
    return true
  } catch {
    return false
  }
}

function countLines(text: string): number {
  if (text.length === 0) return 0
  return text.split('\n').length
}

function loadEntryFromFile(
  rootDir: string,
  category: MemoryCategory,
  slug: string,
  filePath: string
): MemoryEntry | null {
  if (!existsSync(filePath) || !isSafeEntryFile(rootDir, filePath)) {
    return null
  }
  const stat = statSync(filePath)
  const raw = readFileSync(filePath, 'utf-8')
  const createdIso = (
    stat.birthtimeMs > 0 ? new Date(stat.birthtimeMs) : new Date(stat.mtimeMs)
  ).toISOString()
  const updatedIso = new Date(stat.mtimeMs).toISOString()

  const parsed = parseMemoryDocument(raw, {
    category,
    slug,
    createdIso,
    updatedIso
  })

  return {
    id: `${category}/${slug}`,
    slug,
    filePath,
    metadata: parsed.metadata,
    content: parsed.content,
    sizeBytes: Buffer.byteLength(raw, 'utf-8'),
    lineCount: countLines(parsed.content)
  }
}

function toIndexEntry(entry: MemoryEntry): MemoryIndexEntry {
  return {
    id: entry.id,
    slug: entry.slug,
    filePath: entry.filePath,
    metadata: entry.metadata,
    sizeBytes: entry.sizeBytes,
    lineCount: entry.lineCount
  }
}

function compareEntries(a: MemoryIndexEntry, b: MemoryIndexEntry): number {
  const catDiff =
    (CATEGORY_ORDER.get(a.metadata.category) ?? 99) -
    (CATEGORY_ORDER.get(b.metadata.category) ?? 99)
  if (catDiff !== 0) return catDiff

  const timeA = Date.parse(a.metadata.updated) || 0
  const timeB = Date.parse(b.metadata.updated) || 0
  if (timeA !== timeB) return timeB - timeA

  return a.id.localeCompare(b.id)
}

function scanAllEntries(rootDir: string, categoryFilter?: MemoryCategory): MemoryEntry[] {
  const resolvedRoot = path.resolve(rootDir)
  if (!existsSync(resolvedRoot)) return []

  const categories = categoryFilter ? [categoryFilter] : MEMORY_CATEGORIES
  const entries: MemoryEntry[] = []

  for (const category of categories) {
    const catDir = path.join(resolvedRoot, category)
    if (!existsSync(catDir)) continue
    try {
      assertContainedPath(resolvedRoot, catDir)
      if (!statSync(catDir).isDirectory()) continue
    } catch {
      continue
    }

    let dirEntries
    try {
      dirEntries = readdirSync(catDir, { withFileTypes: true })
    } catch {
      continue
    }

    for (const dirEntry of dirEntries) {
      if (dirEntry.name.startsWith('.')) continue
      if (!dirEntry.name.toLowerCase().endsWith('.md')) continue

      const stem = dirEntry.name.slice(0, -3)
      if (!VALID_SLUG_RE.test(stem)) continue

      const filePath = path.join(catDir, dirEntry.name)
      const loaded = loadEntryFromFile(resolvedRoot, category, stem, filePath)
      if (loaded) {
        entries.push(loaded)
      }
    }
  }

  entries.sort(compareEntries)
  return entries
}

function writeTextAtomically(rootDir: string, filePath: string, payload: string): void {
  const dir = path.dirname(filePath)
  mkdirSync(dir, { recursive: true })
  assertContainedPath(rootDir, filePath)

  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
  )
  try {
    writeFileSync(tmpPath, payload, { encoding: 'utf-8' })
    renameSync(tmpPath, filePath)
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath)
    } catch {
      // Best-effort cleanup.
    }
    throw err
  }
}

export function listMemories(
  rootDir: string,
  options: ListMemoriesOptions = {}
): MemoryIndexEntry[] {
  const category = options.category ? validateCategory(options.category) : undefined
  const tagFilter = options.tag?.trim().toLowerCase()
  const includeArchived = options.includeArchived === true

  return scanAllEntries(rootDir, category)
    .filter((entry) => {
      if (!includeArchived && entry.metadata.status !== 'active') return false
      if (tagFilter && !entry.metadata.tags.includes(tagFilter)) return false
      return true
    })
    .map(toIndexEntry)
}

export function readMemory(rootDir: string, rawId: string): MemoryEntry | null {
  const { category, slug } = parseMemoryId(rawId)
  const filePath = resolveEntryFilePath(rootDir, category, slug)
  return loadEntryFromFile(rootDir, category, slug, filePath)
}

export function getMemoryStats(rootDir: string): MemoryStats {
  const byCategory: Record<MemoryCategory, { active: number; total: number }> = {
    user: { active: 0, total: 0 },
    projects: { active: 0, total: 0 },
    knowledge: { active: 0, total: 0 },
    events: { active: 0, total: 0 }
  }

  let active = 0
  let archived = 0
  let superseded = 0

  const entries = scanAllEntries(rootDir)
  for (const entry of entries) {
    const cat = entry.metadata.category
    byCategory[cat].total += 1
    if (entry.metadata.status === 'active') {
      active += 1
      byCategory[cat].active += 1
    } else if (entry.metadata.status === 'archived') {
      archived += 1
    } else if (entry.metadata.status === 'superseded') {
      superseded += 1
    }
  }

  return {
    total: entries.length,
    active,
    archived,
    superseded,
    byCategory
  }
}

export function searchMemories(
  rootDir: string,
  options: SearchMemoriesOptions
): MemorySearchMatch[] {
  const rawQuery = typeof options.query === 'string' ? options.query.trim() : ''
  if (!rawQuery) {
    throw new Error('Search query cannot be empty.')
  }

  const category = options.category ? validateCategory(options.category) : undefined
  const tagFilter = options.tag?.trim().toLowerCase()
  const includeArchived = options.includeArchived === true
  const rawLimit =
    typeof options.limit === 'number' && Number.isFinite(options.limit)
      ? Math.floor(options.limit)
      : DEFAULT_SEARCH_LIMIT
  const limit = Math.max(1, Math.min(rawLimit, MAX_SEARCH_LIMIT))

  const phrase = rawQuery.toLowerCase()
  const terms = [...new Set(phrase.split(/\s+/).filter(Boolean))]

  const candidates = scanAllEntries(rootDir, category).filter((entry) => {
    if (!includeArchived && entry.metadata.status !== 'active') return false
    if (tagFilter && !entry.metadata.tags.includes(tagFilter)) return false
    return true
  })

  const matches: MemorySearchMatch[] = []

  for (const entry of candidates) {
    const titleLower = entry.metadata.title.toLowerCase()
    const summaryLower = entry.metadata.summary.toLowerCase()
    const idLower = entry.id.toLowerCase()
    const tagsLower = entry.metadata.tags.map((t) => t.toLowerCase())
    const contentLower = entry.content.toLowerCase()

    let score = 0
    const matchedFields = new Set<'title' | 'summary' | 'tags' | 'content'>()
    let matchedTerms = 0

    if (terms.length > 1) {
      if (titleLower.includes(phrase)) {
        score += 20
        matchedFields.add('title')
      }
      if (summaryLower.includes(phrase)) {
        score += 12
        matchedFields.add('summary')
      }
      if (tagsLower.some((t) => t.includes(phrase))) {
        score += 15
        matchedFields.add('tags')
      }
      if (contentLower.includes(phrase)) {
        score += 8
        matchedFields.add('content')
      }
    }

    for (const term of terms) {
      let termHit = false
      if (titleLower.includes(term)) {
        score += 10
        matchedFields.add('title')
        termHit = true
      }
      if (idLower.includes(term)) {
        score += 6
        matchedFields.add('title')
        termHit = true
      }
      if (tagsLower.some((t) => t.includes(term))) {
        score += 8
        matchedFields.add('tags')
        termHit = true
      }
      if (summaryLower.includes(term)) {
        score += 6
        matchedFields.add('summary')
        termHit = true
      }
      if (contentLower.includes(term)) {
        score += 3
        matchedFields.add('content')
        termHit = true
      }
      if (termHit) matchedTerms += 1
    }

    if (score === 0) continue
    if (matchedTerms === terms.length) {
      score += 15
    }

    const excerpts: string[] = []
    if (matchedFields.has('content')) {
      for (const line of entry.content.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed) continue
        const lower = trimmed.toLowerCase()
        if (lower.includes(phrase) || terms.some((t) => lower.includes(t))) {
          excerpts.push(trimmed.length > 180 ? `${trimmed.slice(0, 179).trimEnd()}…` : trimmed)
          if (excerpts.length >= 3) break
        }
      }
    }

    matches.push({
      entry: toIndexEntry(entry),
      score,
      matchedIn: [...matchedFields],
      excerpts
    })
  }

  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    const timeA = Date.parse(a.entry.metadata.updated) || 0
    const timeB = Date.parse(b.entry.metadata.updated) || 0
    if (timeA !== timeB) return timeB - timeA
    return a.entry.id.localeCompare(b.entry.id)
  })

  return matches.slice(0, limit)
}

export function writeMemory(rootDir: string, input: WriteMemoryInput): WriteMemoryResult {
  const category = validateCategory(input.category)
  const slug = validateSlug(input.slug)
  const mode = input.mode ?? 'replace'
  if (mode !== 'replace' && mode !== 'append') {
    throw new Error(`Invalid write mode '${String(mode)}'. Expected 'replace' or 'append'.`)
  }
  if (typeof input.content !== 'string') {
    throw new Error('Memory content must be a string.')
  }

  const filePath = resolveEntryFilePath(rootDir, category, slug)
  const existing = loadEntryFromFile(rootDir, category, slug, filePath)
  const nowIso = (input.now ? input.now() : new Date()).toISOString()

  const rawTitle = typeof input.title === 'string' ? input.title.trim() : ''
  const rawSummary = typeof input.summary === 'string' ? input.summary.trim() : ''

  if (!existing) {
    if (!rawTitle) {
      throw new Error('Creating a new memory entry requires a non-empty `title`.')
    }
    if (!rawSummary) {
      throw new Error('Creating a new memory entry requires a non-empty `summary`.')
    }
  }

  const title = rawTitle
    ? sanitizeSingleLine(rawTitle, MAX_TITLE_LENGTH)
    : existing!.metadata.title
  const summary = rawSummary
    ? sanitizeSingleLine(rawSummary, MAX_SUMMARY_LENGTH)
    : existing!.metadata.summary

  const tags =
    input.tags !== undefined ? normalizeTags(input.tags) : existing?.metadata.tags ?? []
  const status: MemoryStatus =
    input.status !== undefined
      ? validateStatus(input.status)
      : existing?.metadata.status ?? 'active'

  const incomingBody = normalizeLineEndings(input.content).trim()
  let nextContent: string
  let action: WriteMemoryResult['action']

  if (!existing) {
    nextContent = incomingBody
    action = 'created'
  } else if (mode === 'append') {
    nextContent =
      existing.content.length > 0 && incomingBody.length > 0
        ? `${existing.content}\n\n${incomingBody}`
        : existing.content.length > 0
          ? existing.content
          : incomingBody
    action = 'appended'
  } else {
    nextContent = incomingBody
    action = 'updated'
  }

  if (Buffer.byteLength(nextContent, 'utf-8') > MAX_CONTENT_BYTES) {
    throw new Error(
      `Memory content exceeds the ${MAX_CONTENT_BYTES}-byte limit. Split large notes into focused entries.`
    )
  }

  const metadata: MemoryMetadata = {
    title,
    category,
    summary,
    tags,
    status,
    created: existing?.metadata.created ?? nowIso,
    updated: nowIso
  }

  const serialized = serializeMemoryDocument(metadata, nextContent)
  writeTextAtomically(rootDir, filePath, serialized)

  const entry: MemoryEntry = {
    id: `${category}/${slug}`,
    slug,
    filePath,
    metadata,
    content: nextContent,
    sizeBytes: Buffer.byteLength(serialized, 'utf-8'),
    lineCount: countLines(nextContent)
  }

  return { action, entry }
}

export function editMemory(rootDir: string, input: EditMemoryInput): MemoryEntry {
  const { id, category, slug } = parseMemoryId(input.id)
  const filePath = resolveEntryFilePath(rootDir, category, slug)
  const existing = loadEntryFromFile(rootDir, category, slug, filePath)

  if (!existing) {
    throw new Error(`Memory entry '${id}' does not exist.`)
  }

  const hasTextEdit = input.oldText !== undefined || input.newText !== undefined
  const hasMetadataEdit =
    input.title !== undefined ||
    input.summary !== undefined ||
    input.tags !== undefined ||
    input.status !== undefined

  if (!hasTextEdit && !hasMetadataEdit) {
    throw new Error(
      'Specify either `oldText` and `newText` to edit the body, or at least one metadata field (`title`, `summary`, `tags`, `status`).'
    )
  }

  let nextContent = existing.content

  if (hasTextEdit) {
    if (typeof input.oldText !== 'string' || input.oldText.length === 0) {
      throw new Error('`oldText` must be a non-empty string when editing entry content.')
    }
    if (typeof input.newText !== 'string') {
      throw new Error('`newText` must be a string when `oldText` is provided.')
    }

    const needle = normalizeLineEndings(input.oldText)
    const replacement = normalizeLineEndings(input.newText)
    const normalizedExisting = normalizeLineEndings(existing.content)

    const firstIndex = normalizedExisting.indexOf(needle)
    if (firstIndex === -1) {
      throw new Error(
        `Could not find \`oldText\` in '${id}'. Read the entry first with memory_read to verify exact text.`
      )
    }

    const secondIndex = normalizedExisting.indexOf(needle, firstIndex + needle.length)
    if (secondIndex !== -1) {
      throw new Error(
        `Found multiple occurrences of \`oldText\` in '${id}'. Provide more surrounding context so the match is unique.`
      )
    }

    nextContent = (
      normalizedExisting.slice(0, firstIndex) +
      replacement +
      normalizedExisting.slice(firstIndex + needle.length)
    ).trim()

    if (Buffer.byteLength(nextContent, 'utf-8') > MAX_CONTENT_BYTES) {
      throw new Error(
        `Edited memory content exceeds the ${MAX_CONTENT_BYTES}-byte limit. Split large notes into focused entries.`
      )
    }
  }

  const nextTitle =
    input.title !== undefined
      ? (() => {
          if (typeof input.title !== 'string' || input.title.trim().length === 0) {
            throw new Error('`title` must be a non-empty string.')
          }
          return sanitizeSingleLine(input.title, MAX_TITLE_LENGTH)
        })()
      : existing.metadata.title

  const nextSummary =
    input.summary !== undefined
      ? (() => {
          if (typeof input.summary !== 'string' || input.summary.trim().length === 0) {
            throw new Error('`summary` must be a non-empty string.')
          }
          return sanitizeSingleLine(input.summary, MAX_SUMMARY_LENGTH)
        })()
      : existing.metadata.summary

  const nextTags =
    input.tags !== undefined ? normalizeTags(input.tags) : existing.metadata.tags

  const nextStatus =
    input.status !== undefined ? validateStatus(input.status) : existing.metadata.status

  const nowIso = (input.now ? input.now() : new Date()).toISOString()

  const metadata: MemoryMetadata = {
    title: nextTitle,
    category,
    summary: nextSummary,
    tags: nextTags,
    status: nextStatus,
    created: existing.metadata.created,
    updated: nowIso
  }

  const serialized = serializeMemoryDocument(metadata, nextContent)
  writeTextAtomically(rootDir, filePath, serialized)

  return {
    id,
    slug,
    filePath,
    metadata,
    content: nextContent,
    sizeBytes: Buffer.byteLength(serialized, 'utf-8'),
    lineCount: countLines(nextContent)
  }
}

export function deleteMemory(rootDir: string, rawId: string): DeleteMemoryResult {
  const { id, category, slug } = parseMemoryId(rawId)
  const filePath = resolveEntryFilePath(rootDir, category, slug)

  if (!existsSync(filePath)) {
    return { deleted: false, id, filePath }
  }

  assertContainedPath(rootDir, filePath)
  unlinkSync(filePath)
  return { deleted: true, id, filePath }
}
