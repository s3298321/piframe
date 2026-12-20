/**
 * In-memory cached full-text search across chat session titles and visible message contents.
 * Uses leafId validation for mounted sessions and mtime/size validation for JSONL files.
 */

import { readFile, stat } from 'node:fs/promises'
import { stripVideoMarkers } from './media-attachments'
import { parseSessionEntries, type SessionEntry, SessionManager } from '@earendil-works/pi-coding-agent'
import type {
  PiSessionSearchMatch,
  PiSessionSearchMatchSource,
  PiSessionSummary
} from '../../shared/types'

interface IndexedMessage {
  text: string
  lower: string
}

type CachedSessionContent =
  | {
      kind: 'live'
      leafId: string | null
      messages: IndexedMessage[]
      combinedLower: string
    }
  | {
      kind: 'disk'
      sessionFile: string
      mtimeMs: number
      size: number
      messages: IndexedMessage[]
      combinedLower: string
    }

const SNIPPET_MAX_LEN = 120
const SNIPPET_LEAD_CHARS = 36

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const typed = block as { type?: unknown; text?: unknown }
    if (typed.type === 'text' && typeof typed.text === 'string') {
      parts.push(typed.text)
    }
  }
  return parts.join('')
}

function indexBranchMessages(branch: SessionEntry[]): {
  messages: IndexedMessage[]
  combinedLower: string
} {
  const messages: IndexedMessage[] = []
  for (const entry of branch) {
    if (entry.type !== 'message') continue
    const raw = entry.message as unknown as Record<string, unknown>
    if (raw.role !== 'user' && raw.role !== 'assistant') continue
    const collapsed = stripVideoMarkers(extractMessageText(raw.content)).replace(/\s+/g, ' ').trim()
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
  private readonly cache = new Map<string, CachedSessionContent>()

  /** Removes a single session from the in-memory search cache. */
  invalidate(sessionId: string): void {
    this.cache.delete(sessionId)
  }

  /** Clears all cached session content (e.g. on vault switch or dispose). */
  clear(): void {
    this.cache.clear()
  }

  /** Searches the given ordered sessions by title and visible message contents. */
  async search(
    rawQuery: string,
    sessions: readonly PiSessionSummary[],
    liveManagers: ReadonlyMap<string, SessionManager>,
    vaultPath: string
  ): Promise<PiSessionSearchMatch[]> {
    const normalized = rawQuery.replace(/\s+/g, ' ').trim().toLowerCase()
    if (!normalized) return []
    const terms = normalized.split(' ').filter(Boolean)
    if (terms.length === 0) return []

    const matches: PiSessionSearchMatch[] = []

    for (const session of sessions) {
      const lowerTitle = session.title.toLowerCase()
      const titleMatchesAll = terms.every((term) => lowerTitle.includes(term))

      const content = await this.getSessionContent(session, liveManagers.get(session.id), vaultPath)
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
    liveManager: SessionManager | undefined,
    vaultPath: string
  ): Promise<{ messages: IndexedMessage[]; combinedLower: string }> {
    const cached = this.cache.get(session.id)

    if (liveManager) {
      const leafId = liveManager.getLeafId()
      if (cached?.kind === 'live' && cached.leafId === leafId) {
        return cached
      }
      const indexed = indexBranchMessages(liveManager.getBranch())
      const entry: CachedSessionContent = {
        kind: 'live',
        leafId,
        ...indexed
      }
      this.cache.set(session.id, entry)
      return entry
    }

    if (!session.sessionFile) {
      return { messages: [], combinedLower: '' }
    }

    try {
      const fileStat = await stat(session.sessionFile)
      if (
        cached?.kind === 'disk' &&
        cached.sessionFile === session.sessionFile &&
        cached.mtimeMs === fileStat.mtimeMs &&
        cached.size === fileStat.size
      ) {
        return cached
      }
      const raw = await readFile(session.sessionFile, 'utf-8')
      const entries = parseSessionEntries(raw)
      const branch =
        entries.length > 0 ? SessionManager.inMemory(vaultPath, undefined, entries).getBranch() : []
      const indexed = indexBranchMessages(branch)
      const entry: CachedSessionContent = {
        kind: 'disk',
        sessionFile: session.sessionFile,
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
