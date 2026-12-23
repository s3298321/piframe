import type { DocumentHit, DocumentSearch } from '../../shared/types'
import { extractQueryWords } from './text'

/**
 * Pure file-backed full-text search over extracted PDF pages (`pages.json`).
 * Zero SQLite/FTS5 required: matches all query words (prefix/substring), ranks by
 * frequency + page order, and returns clean bounded excerpts.
 */
export function searchDocumentPages(
  pagesMap: Record<string, string>,
  query: string,
  meta: { indexedPages: number; pages: number; complete: boolean },
  cursor = 0,
  pageSize = 10
): DocumentSearch {
  const words = extractQueryWords(query)
  if (!words.length) {
    return {
      hits: [],
      indexedPages: meta.indexedPages,
      pages: meta.pages,
      complete: meta.complete,
      more: false
    }
  }

  const scored: Array<{ page: number; score: number; excerpt: string }> = []
  const pageNumbers = Object.keys(pagesMap)
    .map((k) => Number(k))
    .filter((n) => Number.isSafeInteger(n) && n >= 1)
    .sort((a, b) => a - b)

  for (const page of pageNumbers) {
    const text = pagesMap[String(page)] ?? ''
    if (!text) continue
    const lower = text.toLocaleLowerCase()
    if (!words.every((word) => lower.includes(word))) continue

    let score = 0
    let firstHit = Number.MAX_SAFE_INTEGER
    for (const word of words) {
      let idx = lower.indexOf(word)
      if (idx >= 0 && idx < firstHit) firstHit = idx
      let count = 0
      while (idx >= 0 && count < 20) {
        count += 1
        idx = lower.indexOf(word, idx + word.length)
      }
      score += count
    }

    const start = Math.max(0, firstHit - 120)
    const end = Math.min(text.length, start + 360)
    const prefix = start > 0 ? '…' : ''
    const suffix = end < text.length ? '…' : ''
    const excerpt = `${prefix}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`
    scored.push({ page, score, excerpt: excerpt.slice(0, 800) })
  }

  scored.sort((a, b) => b.score - a.score || a.page - b.page)
  const slice = scored.slice(cursor, cursor + pageSize + 1)
  const hits: DocumentHit[] = slice.slice(0, pageSize).map(({ page, excerpt }) => ({ page, excerpt }))

  return {
    hits,
    indexedPages: meta.indexedPages,
    pages: meta.pages,
    complete: meta.complete,
    more: slice.length > pageSize
  }
}
