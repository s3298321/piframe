/**
 * In-memory cached full-text search across chat session titles and visible message contents.
 * Uses pure JSONL parsing (`session-store.ts`) with mtime/size cache validation.
 */

import { readFile, lstat } from 'node:fs/promises'
import type {
  PiSessionSearchMatch,
  PiSessionSearchMatchSource,
  PiSessionSummary
} from '../../shared/types'
import {
  cwdMatches,
  extractInlineAttachmentsFromPrompt,
  extractTextFromContent,
  parseSessionJsonl,
  type RawSessionEntry
} from './session-store'

interface IndexedMessage {
  text: string
  lower: string
}

interface CachedDiskContent {
  sessionFile: string
  mtimeMs: number
  ctimeMs: number
  project?: string
  size: number
  messages: IndexedMessage[]
  combinedLower: string
}

const SNIPPET_MAX_LEN = 120
const SNIPPET_LEAD_CHARS = 36

function indexBranchMessages(branch: readonly RawSessionEntry[]): {
  messages: IndexedMessage[]
  combinedLower: string
} {
  const messages: IndexedMessage[] = []
  for (const entry of branch) {
    if (entry.type !== 'message') continue
    const raw = entry.message as Record<string, unknown> | undefined
    if (!raw || (raw.role !== 'user' && raw.role !== 'assistant')) continue
    const rawText = extractTextFromContent(raw.content)
    const stripped =
      raw.role === 'user' ? extractInlineAttachmentsFromPrompt(rawText).text : rawText
    const collapsed = stripped.replace(/\s+/g, ' ').trim()
    if (!collapsed) continue
    messages.push({
      text: collapsed,
      lower: collapsed.toLowerCase()
    })
  }
  return {
    messages,
    combinedLower: messages.map((m) => m.lower).join('\n')
  }
}

function buildSnippet(messages: IndexedMessage[], phraseLower: string, terms: string[]): string | undefined {
  let bestMessage: IndexedMessage | null = null
  let bestHitIndex = -1
  let bestScore = -1

  for (const msg of messages) {
    const phraseIdx = msg.lower.indexOf(phraseLower)
    if (phraseIdx >= 0) {
      bestMessage = msg
      bestHitIndex = phraseIdx
      break
    }

    let matchedTerms = 0
    let firstIdx = -1
    for (const term of terms) {
      const idx = msg.lower.indexOf(term)
      if (idx >= 0) {
        matchedTerms += 1
        if (firstIdx === -1 || idx < firstIdx) {
          firstIdx = idx
        }
      }
    }

    if (matchedTerms > bestScore && firstIdx >= 0) {
      bestScore = matchedTerms
      bestMessage = msg
      bestHitIndex = firstIdx
    }
  }

  if (!bestMessage || bestHitIndex < 0) return undefined

  const text = bestMessage.text
  if (text.length <= SNIPPET_MAX_LEN) return text

  let start = Math.max(0, bestHitIndex - SNIPPET_LEAD_CHARS)
  if (start > 0) {
    const nextSpace = text.indexOf(' ', start)
    if (nextSpace >= 0 && nextSpace < bestHitIndex && nextSpace - start <= 16) {
      start = nextSpace + 1
    }
  }

  let end = Math.min(text.length, start + SNIPPET_MAX_LEN)
  if (end < text.length) {
    const lastSpace = text.lastIndexOf(' ', end)
    if (lastSpace > bestHitIndex && end - lastSpace <= 16) {
      end = lastSpace
    }
  }

  const prefix = start > 0 ? '…' : ''
  const suffix = end < text.length ? '…' : ''
  return `${prefix}${text.slice(start, end).trim()}${suffix}`
}

export class SessionSearchIndex {
  private readonly cache = new Map<string, CachedDiskContent>()

  invalidate(sessionId: string): void {
    this.cache.delete(sessionId)
  }

  clear(): void {
    this.cache.clear()
  }

  async search(
    rawQuery: string,
    sessions: readonly PiSessionSummary[],
    project?: string
  ): Promise<PiSessionSearchMatch[]> {
    const normalized = rawQuery.replace(/\s+/g, ' ').trim().toLowerCase()
    if (!normalized) return []
    const terms = normalized.split(' ').filter(Boolean)
    if (terms.length === 0) return []

    const matches: PiSessionSearchMatch[] = []

    for (const session of sessions) {
      const lowerTitle = session.title.toLowerCase()
      const titleMatchesAll = terms.every((term) => lowerTitle.includes(term))

      const content = await this.getSessionContent(session, project)
      const contentMatchesAll =
        content.combinedLower.length > 0 && terms.every((term) => content.combinedLower.includes(term))

      let matchedIn: PiSessionSearchMatchSource | null = null
      if (titleMatchesAll && contentMatchesAll) {
        matchedIn = 'both'
      } else if (titleMatchesAll) {
        matchedIn = 'title'
      } else if (contentMatchesAll) {
        matchedIn = 'content'
      } else if (
        content.combinedLower.length > 0 &&
        terms.every((term) => lowerTitle.includes(term) || content.combinedLower.includes(term))
      ) {
        matchedIn = 'both'
      }

      if (!matchedIn) continue

      const snippet =
        matchedIn === 'title' ? undefined : buildSnippet(content.messages, normalized, terms)
      matches.push(snippet ? { sessionId: session.id, matchedIn, snippet } : { sessionId: session.id, matchedIn })
    }

    return matches
  }

  private async getSessionContent(
    session: PiSessionSummary,
    project?: string
  ): Promise<{ messages: IndexedMessage[]; combinedLower: string }> {
    if (!session.sessionFile) {
      return { messages: [], combinedLower: '' }
    }

    const cached = this.cache.get(session.id)
    try {
      const fileStat = await lstat(session.sessionFile)
      if (!fileStat.isFile()) return { messages: [], combinedLower: '' }
      if (
        cached &&
        cached.sessionFile === session.sessionFile &&
        cached.project === project &&
        cached.ctimeMs === fileStat.ctimeMs &&
        cached.mtimeMs === fileStat.mtimeMs &&
        cached.size === fileStat.size
      ) {
        return cached
      }
      const raw = await readFile(session.sessionFile, 'utf-8')
      const parsed = parseSessionJsonl(raw)
      if (project && (parsed.header?.id !== session.id || !cwdMatches(parsed.header.cwd, project))) {
        this.invalidate(session.id)
        return { messages: [], combinedLower: '' }
      }
      const indexed = indexBranchMessages(parsed.branch)
      const entry: CachedDiskContent = {
        sessionFile: session.sessionFile,
        project,
        ctimeMs: fileStat.ctimeMs,
        mtimeMs: fileStat.mtimeMs,
        size: fileStat.size,
        ...indexed
      }
      this.cache.set(session.id, entry)
      return entry
    } catch {
      return { messages: [], combinedLower: '' }
    }
  }
}
