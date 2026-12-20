/**
 * Pure, deterministic voice timeline builder for OpenAI Live sessions.
 * Groups deduplicated transcript deltas per speaker by startMs/endMs (independent of
 * network delivery order) and pairs delegations, preambles, and assistant replies
 * into chronological turns.
 */

import type { PiToolActivity, VoiceDelegationResult, VoiceTurnCommit } from '@shared/types'

export const PAUSE_GAP_MS = 1_000
export const PUNCTUATION_MERGE_GAP_MS = 2_000
export const DELEGATION_OFFSET_TOLERANCE_MS = 250

const MAX_CONTEXT_BUBBLES = 4
const MAX_CONTEXT_CHARS = 1_000
const LEADING_PUNCTUATION_RE = /^[.,;:?!]/

export interface TranscriptFragment {
  eventId: string
  role: 'user' | 'assistant'
  delta: string
  startMs: number
  endMs: number
  seq: number
}

export interface TimelineDelegation {
  callId: string
  offsetMs: number
  task: string
  createdWallMs: number
  seq: number
  status: 'running' | 'completed' | 'cancelled'
  completedDurationMs?: number
  /** Latest assistant fragment endMs observed before or while delegation was running. */
  preambleCutoffEndMs?: number
  result?: VoiceDelegationResult
  tools: PiToolActivity[]
}

export interface SpeakerBubble {
  id: string
  role: 'user' | 'assistant'
  text: string
  startMs: number
  endMs: number
  firstSeq: number
}

export interface TimelineTurn {
  id: string
  userItemId: string | null
  userText: string
  userStartMs: number | null
  userEndMs: number | null
  assistantItemId: string | null
  preambleText: string
  assistantText: string
  assistantStartMs: number | null
  assistantEndMs: number | null
  delegation?: TimelineDelegation
  tools: PiToolActivity[]
  delegating: boolean
  awaitingPostDelegationResponse: boolean
  earliestStartMs: number | null
  latestEndMs: number | null
}

interface DraftTurn {
  id: string
  idSeq: number
  anchorStartMs: number
  userBubble: SpeakerBubble | null
  delegation: TimelineDelegation | null
  preambleBubbles: SpeakerBubble[]
  assistantBubble: SpeakerBubble | null
}

/**
 * Deduplicates and groups transcript fragments per speaker in timeline order.
 * Mirrors opencourse's independent per-speaker bubble model so full-duplex overlap
 * and late-arriving deltas merge into their chronological speaker bubble.
 */
export function buildSpeakerBubbles(
  fragments: readonly TranscriptFragment[]
): SpeakerBubble[] {
  const seen = new Map<string, TranscriptFragment>()
  for (const fragment of fragments) {
    if (!fragment.eventId || !fragment.delta) continue
    if (!Number.isFinite(fragment.startMs) || !Number.isFinite(fragment.endMs)) continue
    if (fragment.startMs < 0 || fragment.endMs < fragment.startMs) continue
    if (!seen.has(fragment.eventId)) {
      seen.set(fragment.eventId, fragment)
    }
  }

  const sorted = [...seen.values()].sort(
    (a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.seq - b.seq
  )

  const bubbles: SpeakerBubble[] = []
  const lastByRole: Partial<Record<'user' | 'assistant', SpeakerBubble>> = {}

  for (const fragment of sorted) {
    const prev = lastByRole[fragment.role]
    const maxGap = LEADING_PUNCTUATION_RE.test(fragment.delta)
      ? PUNCTUATION_MERGE_GAP_MS
      : PAUSE_GAP_MS

    if (!prev || fragment.startMs - prev.endMs > maxGap) {
      // Never spawn a new bubble from a standalone whitespace delta.
      if (fragment.delta.trim().length === 0) continue
      const bubble: SpeakerBubble = {
        id: fragment.eventId,
        role: fragment.role,
        text: fragment.delta,
        startMs: fragment.startMs,
        endMs: fragment.endMs,
        firstSeq: fragment.seq
      }
      bubbles.push(bubble)
      lastByRole[fragment.role] = bubble
      continue
    }

    prev.text += fragment.delta
    prev.endMs = Math.max(prev.endMs, fragment.endMs)
    if (fragment.seq < prev.firstSeq) {
      prev.firstSeq = fragment.seq
      prev.id = fragment.eventId
    }
  }

  return bubbles
    .filter((bubble) => bubble.text.trim().length > 0)
    .sort(
      (a, b) =>
        a.startMs - b.startMs ||
        a.endMs - b.endMs ||
        (a.role === b.role ? 0 : a.role === 'user' ? -1 : 1) ||
        a.firstSeq - b.firstSeq
    )
}

/** Synthesizes the background agent delegation task from recent timeline bubbles up to offsetMs. */
export function synthesizeDelegationTask(
  fragments: readonly TranscriptFragment[],
  offsetMs: number
): string {
  const upToOffset =
    offsetMs > 0
      ? fragments.filter((fragment) => fragment.startMs <= offsetMs + DELEGATION_OFFSET_TOLERANCE_MS)
      : [...fragments]
  const bubbles = buildSpeakerBubbles(upToOffset.length > 0 ? upToOffset : fragments).map(
    (bubble) => ({ ...bubble, text: bubble.text.trim() })
  )

  let lastUserIdx = -1
  for (let i = bubbles.length - 1; i >= 0; i--) {
    if (bubbles[i]!.role === 'user') {
      lastUserIdx = i
      break
    }
  }

  if (lastUserIdx < 0) {
    if (bubbles.length > 0) {
      const recent = bubbles
        .slice(-2)
        .map((bubble) => bubble.text)
        .join(' ')
        .slice(0, MAX_CONTEXT_CHARS)
      return `Handle the user request based on recent voice context: ${recent}`
    }
    return 'Handle the user request from the current voice conversation.'
  }

  const latestUserRequest = bubbles[lastUserIdx]!.text
  const preceding = bubbles.slice(Math.max(0, lastUserIdx - MAX_CONTEXT_BUBBLES), lastUserIdx)
  if (preceding.length === 0) {
    return latestUserRequest
  }

  const contextLines: string[] = []
  let usedChars = 0
  for (let i = preceding.length - 1; i >= 0; i--) {
    const entry = preceding[i]!
    const line = `${entry.role === 'user' ? 'User' : 'Assistant'}: ${entry.text}`
    if (usedChars + line.length > MAX_CONTEXT_CHARS && contextLines.length > 0) break
    contextLines.unshift(line)
    usedChars += line.length + 1
  }

  return `Recent voice context:\n${contextLines.join('\n')}\n\nLatest user request: ${latestUserRequest}`
}

function isPreDelegationBubble(delegation: TimelineDelegation, bubble: SpeakerBubble): boolean {
  if (delegation.status === 'running') {
    return true
  }
  if (
    delegation.preambleCutoffEndMs !== undefined &&
    bubble.startMs <= delegation.preambleCutoffEndMs
  ) {
    return true
  }
  if (
    delegation.offsetMs > 0 &&
    bubble.startMs <= delegation.offsetMs + DELEGATION_OFFSET_TOLERANCE_MS
  ) {
    return true
  }
  if (
    delegation.offsetMs > 0 &&
    delegation.completedDurationMs !== undefined &&
    delegation.completedDurationMs >= PAUSE_GAP_MS &&
    bubble.endMs <= delegation.offsetMs + delegation.completedDurationMs - 500
  ) {
    return true
  }
  return false
}

function minNonNull(values: Array<number | null | undefined>): number | null {
  let result: number | null = null
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      if (result === null || value < result) result = value
    }
  }
  return result
}

function maxNonNull(values: Array<number | null | undefined>): number | null {
  let result: number | null = null
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      if (result === null || value > result) result = value
    }
  }
  return result
}

/**
 * Derives the ordered list of voice turns deterministically from raw fragments and delegations.
 * Any late-arriving user delta contiguous with an earlier user bubble merges back into that
 * earlier turn instead of creating a trailing user bubble after the assistant response.
 */
export function buildVoiceTimeline(
  fragments: readonly TranscriptFragment[],
  delegations: readonly TimelineDelegation[]
): TimelineTurn[] {
  const bubbles = buildSpeakerBubbles(fragments)
  const userBubbles = bubbles.filter((bubble) => bubble.role === 'user')
  const assistantBubbles = bubbles.filter((bubble) => bubble.role === 'assistant')

  const activeDelegations = delegations
    .filter((delegation) => delegation.status !== 'cancelled')
    .sort((a, b) => a.offsetMs - b.offsetMs || a.seq - b.seq)

  const drafts: DraftTurn[] = userBubbles.map((userBubble) => ({
    id: userBubble.id,
    idSeq: userBubble.firstSeq,
    anchorStartMs: userBubble.startMs,
    userBubble,
    delegation: null,
    preambleBubbles: [],
    assistantBubble: null
  }))

  // Pair each non-cancelled delegation with the latest eligible preceding user bubble,
  // or give it a standalone turn when no preceding user bubble matches yet.
  for (const delegation of activeDelegations) {
    let matched: DraftTurn | null = null
    for (let i = drafts.length - 1; i >= 0; i--) {
      const candidate = drafts[i]!
      if (!candidate.userBubble || candidate.delegation) continue

      const precedesDelegation =
        delegation.offsetMs > 0
          ? candidate.userBubble.startMs <= delegation.offsetMs + DELEGATION_OFFSET_TOLERANCE_MS
          : candidate.userBubble.firstSeq < delegation.seq
      if (!precedesDelegation) continue

      // Do not hijack a prior turn that already had a completed non-preamble assistant reply
      // well before this delegation fired.
      if (delegation.offsetMs > 0) {
        const hadEarlierReply = assistantBubbles.some(
          (assistant) =>
            assistant.startMs >= candidate.userBubble!.startMs &&
            assistant.endMs < delegation.offsetMs - PAUSE_GAP_MS
        )
        if (hadEarlierReply) continue
      }

      matched = candidate
      break
    }

    if (matched) {
      matched.delegation = delegation
      if (delegation.seq < matched.idSeq) {
        matched.idSeq = delegation.seq
        matched.id = delegation.callId
      }
    } else {
      drafts.push({
        id: delegation.callId,
        idSeq: delegation.seq,
        anchorStartMs: delegation.offsetMs,
        userBubble: null,
        delegation,
        preambleBubbles: [],
        assistantBubble: null
      })
    }
  }

  drafts.sort((a, b) => a.anchorStartMs - b.anchorStartMs || a.idSeq - b.idSeq)

  // Assign assistant bubbles chronologically to their owning turn (preamble vs final answer).
  for (const assistant of assistantBubbles) {
    let prevIdx = -1
    for (let i = drafts.length - 1; i >= 0; i--) {
      if (drafts[i]!.anchorStartMs <= assistant.startMs) {
        prevIdx = i
        break
      }
    }

    let claimedByDelegation = false
    for (let i = prevIdx; i >= 0; i--) {
      const candidate = drafts[i]!
      if (!candidate.delegation) continue
      const delegation = candidate.delegation

      if (delegation.status === 'running') {
        candidate.preambleBubbles.push(assistant)
        claimedByDelegation = true
      } else if (isPreDelegationBubble(delegation, assistant)) {
        candidate.preambleBubbles.push(assistant)
        claimedByDelegation = true
      } else if (candidate.assistantBubble === null) {
        candidate.assistantBubble = assistant
        claimedByDelegation = true
      } else if (
        candidate.preambleBubbles.length === 0 &&
        i === prevIdx &&
        delegation.offsetMs > 0 &&
        candidate.assistantBubble.startMs <= delegation.offsetMs + PAUSE_GAP_MS
      ) {
        candidate.preambleBubbles.push(candidate.assistantBubble)
        candidate.assistantBubble = assistant
        claimedByDelegation = true
      }
      // Never route past a newer delegated turn to an older delegated turn.
      break
    }

    if (claimedByDelegation) continue

    const target = prevIdx >= 0 ? drafts[prevIdx] : undefined
    const supersededByEarlierReply =
      target !== undefined &&
      drafts
        .slice(0, prevIdx)
        .some(
          (earlier) =>
            earlier.assistantBubble !== null &&
            earlier.assistantBubble.startMs >= target.anchorStartMs
        )
    if (target && !target.delegation && target.assistantBubble === null && !supersededByEarlierReply) {
      target.assistantBubble = assistant
    } else {
      drafts.splice(prevIdx + 1, 0, {
        id: assistant.id,
        idSeq: assistant.firstSeq,
        anchorStartMs: assistant.startMs,
        userBubble: null,
        delegation: null,
        preambleBubbles: [],
        assistantBubble: assistant
      })
    }
  }

  let lastDelegationIdx = -1
  for (let i = drafts.length - 1; i >= 0; i--) {
    if (drafts[i]!.delegation) {
      lastDelegationIdx = i
      break
    }
  }

  return drafts.map((draft, index): TimelineTurn => {
    const userText = draft.userBubble ? draft.userBubble.text : ''
    const preambleText =
      draft.preambleBubbles.length === 1
        ? draft.preambleBubbles[0]!.text
        : draft.preambleBubbles
            .map((bubble) => bubble.text.trim())
            .filter(Boolean)
            .join(' ')
    const assistantText = draft.assistantBubble ? draft.assistantBubble.text : ''
    const preambleStartMs = draft.preambleBubbles[0]?.startMs ?? null
    const preambleEndMs =
      draft.preambleBubbles.length > 0
        ? draft.preambleBubbles[draft.preambleBubbles.length - 1]!.endMs
        : null
    const hasLaterDelegation = index < lastDelegationIdx
    const delegating = draft.delegation?.status === 'running'
    const awaitingPostDelegationResponse =
      draft.delegation?.status === 'completed' &&
      assistantText.trim().length === 0 &&
      !hasLaterDelegation

    return {
      id: draft.id,
      userItemId: draft.userBubble?.id ?? null,
      userText,
      userStartMs: draft.userBubble?.startMs ?? null,
      userEndMs: draft.userBubble?.endMs ?? null,
      assistantItemId: draft.assistantBubble?.id ?? draft.preambleBubbles[0]?.id ?? null,
      preambleText,
      assistantText,
      assistantStartMs: draft.assistantBubble?.startMs ?? null,
      assistantEndMs: draft.assistantBubble?.endMs ?? null,
      delegation: draft.delegation ?? undefined,
      tools: draft.delegation ? [...draft.delegation.tools] : [],
      delegating,
      awaitingPostDelegationResponse,
      earliestStartMs: minNonNull([
        draft.userBubble?.startMs,
        preambleStartMs,
        draft.assistantBubble?.startMs,
        draft.delegation && draft.delegation.offsetMs > 0 ? draft.delegation.offsetMs : null
      ]),
      latestEndMs: maxNonNull([
        draft.userBubble?.endMs,
        preambleEndMs,
        draft.assistantBubble?.endMs
      ])
    }
  })
}

function hasLaterTurnAtOrAfter(
  turns: readonly TimelineTurn[],
  index: number,
  boundaryMs: number
): boolean {
  for (let j = index + 1; j < turns.length; j++) {
    const later = turns[j]!
    if (later.earliestStartMs !== null && later.earliestStartMs >= boundaryMs) {
      return true
    }
  }
  return false
}

/**
 * Selects the strict chronological prefix of turns that are safe to commit to SessionManager.
 * Never skips an uncommitted earlier turn, never commits an active/awaiting delegation turn,
 * and during live speech waits until a subsequent turn starts after this turn's latest speech.
 */
export function selectSettledPrefix(
  turns: readonly TimelineTurn[],
  alreadyHandledIds: ReadonlySet<string>,
  options?: { beforeTurnId?: string; flushAll?: boolean }
): TimelineTurn[] {
  const ready: TimelineTurn[] = []

  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]!
    if (!options?.flushAll && options?.beforeTurnId && turn.id === options.beforeTurnId) {
      break
    }
    if (alreadyHandledIds.has(turn.id)) {
      continue
    }

    if (!options?.flushAll) {
      if (i === turns.length - 1) break
      if (turn.delegating || turn.awaitingPostDelegationResponse) break

      if (!options?.beforeTurnId) {
        if (turn.assistantEndMs !== null) {
          if (!hasLaterTurnAtOrAfter(turns, i, turn.assistantEndMs)) break
        } else {
          const boundary = (turn.latestEndMs ?? 0) + PAUSE_GAP_MS
          if (!hasLaterTurnAtOrAfter(turns, i, boundary)) break
        }
      }
    }

    ready.push(turn)
  }

  return ready
}

/** Converts a timeline turn into a SessionManager persistence payload, or null if empty. */
export function toVoiceTurnCommit(
  turn: TimelineTurn,
  voiceProvider: string,
  voiceModel: string,
  timestamp: number
): VoiceTurnCommit | null {
  const spokenText = turn.assistantText.trim()
  const preamble = turn.preambleText.trim()
  const hasDelegation = Boolean(turn.delegation?.result)
  const rawUserText = turn.userText.trim()

  if (!rawUserText && !spokenText && !preamble && !hasDelegation) {
    return null
  }

  const userText = rawUserText || (hasDelegation ? '[Voice message]' : '')
  const assistantText = spokenText || preamble || turn.delegation?.result?.outputForVoice || ''

  return {
    userText,
    assistantText,
    preambleText: preamble && spokenText ? preamble : undefined,
    delegation: turn.delegation?.result
      ? {
          callId: turn.delegation.callId,
          task: turn.delegation.task,
          result: turn.delegation.result
        }
      : undefined,
    voiceProvider,
    voiceModel,
    timestamp
  }
}
