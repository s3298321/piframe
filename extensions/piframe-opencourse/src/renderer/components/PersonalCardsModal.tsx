import { useCallback, useEffect, useState, type JSX } from 'react'
import type { PersonalCard, ReviewCount, ReviewSummary, ReviewTarget } from '../../shared/types'
import type { Screen } from '../routes'
import type { OpenCourseClient } from '../rpc-client'
import ActionButton from './ActionButton'

export function PersonalCardManager({
  client,
  target,
  count
}: {
  client: OpenCourseClient
  target: ReviewTarget
  count: number
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const [cards, setCards] = useState<PersonalCard[] | null>(null)
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    void client
      .listPersonalCards(target)
      .then(setCards)
      .catch((err: Error) => setError(err.message))
  }, [client, target.kind, target.id])

  useEffect(() => {
    if (open) load()
  }, [open, load])

  const create = async (): Promise<void> => {
    if (!question.trim() || !answer.trim()) return
    setBusy(true)
    setError(null)
    try {
      await client.createPersonalCard(target, question.trim(), answer.trim())
      setQuestion('')
      setAnswer('')
      load()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const remove = async (cardId: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await client.deletePersonalCard(target, cardId)
      load()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button type="button" className="personal-card-count" onClick={() => setOpen(true)}>
        {count} personal
      </button>
      {open && (
        <div
          className="oc-modal-backdrop"
          role="presentation"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) setOpen(false)
          }}
        >
          <div className="oc-modal" role="dialog" aria-modal="true" aria-label="Personal flashcards">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
              <h2>Personal flashcards</h2>
              <button
                type="button"
                className="ghost"
                aria-label="Close personal flashcards"
                onClick={() => setOpen(false)}
              >
                ✕
              </button>
            </div>
            {error && <p className="import-note error" role="alert">{error}</p>}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', marginBottom: '1rem' }}>
              <textarea
                rows={2}
                placeholder="Question…"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
              />
              <textarea
                rows={2}
                placeholder="Answer…"
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
              />
              <div>
                <ActionButton
                  icon="plus"
                  disabled={busy || !question.trim() || !answer.trim()}
                  onClick={() => void create()}
                >
                  Add flashcard
                </ActionButton>
              </div>
            </div>

            {cards === null ? (
              <p className="meta">Loading…</p>
            ) : cards.length === 0 ? (
              <p className="meta">No personal flashcards yet. Add one above or ask Pi chat to propose some.</p>
            ) : (
              <ul className="oc-modal-list">
                {cards.map((card) => (
                  <li key={card.id}>
                    <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                      {card.question}
                    </span>
                    <button
                      type="button"
                      className="ghost"
                      disabled={busy}
                      aria-label={`Delete card: ${card.question}`}
                      onClick={() => void remove(card.id)}
                    >
                      <svg
                        aria-hidden="true"
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                      >
                        <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7" />
                      </svg>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </>
  )
}

export function DocumentReviewControls({
  client,
  documentId,
  navigate,
  from
}: {
  client: OpenCourseClient
  documentId: string
  navigate: (screen: Screen) => void
  from: Screen
}): JSX.Element | null {
  const [summary, setSummary] = useState<ReviewSummary | null>(null)
  const [count, setCount] = useState<ReviewCount>(10)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(() => {
    void client
      .getReviewSummary({ kind: 'document', id: documentId })
      .then(setSummary)
      .catch(() => undefined)
  }, [client, documentId])

  useEffect(() => {
    refresh()
    const off = client.onReviewChanged((target) => {
      if (target && target.kind === 'document' && target.id === documentId) refresh()
    })
    window.addEventListener('focus', refresh)
    return () => {
      off()
      window.removeEventListener('focus', refresh)
    }
  }, [client, documentId, refresh])

  if (!summary) return null

  return (
    <div className="document-review-controls">
      <ActionButton
        icon="review"
        className="secondary"
        disabled={busy || summary.personalCount === 0}
        onClick={() => {
          setBusy(true)
          setError('')
          void client
            .startReview({ kind: 'document', id: documentId }, count)
            .then((session) => navigate({ name: 'review', session, from }))
            .catch((e: Error) => setError(e.message))
            .finally(() => setBusy(false))
        }}
      >
        Review
      </ActionButton>
      <select
        aria-label="Number of flashcards"
        value={count}
        onChange={(e) => setCount(Number(e.target.value) as ReviewCount)}
      >
        {[10, 15, 20].map((n) => (
          <option key={n} value={n}>
            {n} cards
          </option>
        ))}
      </select>
      <PersonalCardManager
        client={client}
        target={{ kind: 'document', id: documentId }}
        count={summary.personalCount}
      />
      {summary.personalCount > 0 && (
        <span className="meta">
          {summary.due} due · {summary.new} new
        </span>
      )}
      {error && <span className="error" role="alert">{error}</span>}
    </div>
  )
}
