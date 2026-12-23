import type { ReviewTarget } from '../shared/types'

export const MAX_CARD_TEXT = 4_000
export const MAX_PROPOSAL_CARDS = 10

export function normalizeReviewTarget(raw: unknown): ReviewTarget {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid review target.')
  }
  const rec = raw as { kind?: unknown; id?: unknown }
  if (rec.kind !== 'course' && rec.kind !== 'document') {
    throw new Error('Review target kind must be "course" or "document".')
  }
  if (typeof rec.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(rec.id)) {
    throw new Error('Invalid review target ID.')
  }
  return { kind: rec.kind, id: rec.id }
}

export function validateCardText(raw: unknown, label: string): string {
  if (typeof raw !== 'string') {
    throw new Error(`${label} must be a non-empty string.`)
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new Error(`${label} must not be empty.`)
  }
  if (trimmed.length > MAX_CARD_TEXT) {
    throw new Error(`${label} exceeds the ${MAX_CARD_TEXT} character limit.`)
  }
  return trimmed
}
