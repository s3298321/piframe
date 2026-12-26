import { useCallback, useEffect, useState, type JSX } from 'react'
import {
  Banner,
  Button,
  Dialog,
  IconButton,
  LoadingState,
  Select,
  Textarea
} from '@piframe/ui/react'
import type { PersonalCard, ReviewCount, ReviewSummary, ReviewTarget } from '../../shared/types'
import type { Screen } from '../routes'
import type { OpenCourseClient } from '../rpc-client'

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
      <Dialog
        open={open}
        size="md"
        ariaLabel="Personal flashcards"
        className="oc-personal-cards-dialog"
        onClose={() => setOpen(false)}
      >
        <div className="oc-dialog-head">
          <h2 className="pf-dialog-title">Personal flashcards</h2>
          <IconButton
            icon="close"
            size="sm"
            aria-label="Close personal flashcards"
            onClick={() => setOpen(false)}
          />
        </div>

        {error && (
          <Banner tone="err" onDismiss={() => setError(null)}>
            {error}
          </Banner>
        )}

        <div className="oc-personal-card-form">
          <Textarea
            rows={2}
            placeholder="Question…"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <Textarea
            rows={2}
            placeholder="Answer…"
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
          />
          <div>
            <Button
              variant="primary"
              icon="plus"
              disabled={busy || !question.trim() || !answer.trim()}
              onClick={() => void create()}
            >
              Add flashcard
            </Button>
          </div>
        </div>

        <div className="oc-personal-cards-scroll">
          {cards === null ? (
            <LoadingState label="Loading flashcards…" />
          ) : cards.length === 0 ? (
            <p className="pf-meta">
              No personal flashcards yet. Add one above or ask Pi chat to propose some.
            </p>
          ) : (
            <ul className="oc-personal-cards-list">
              {cards.map((card) => (
                <li key={card.id}>
                  <span className="oc-personal-card-text">{card.question}</span>
                  <IconButton
                    icon="trash"
                    variant="danger"
                    size="sm"
                    disabled={busy}
                    aria-label={`Delete card: ${card.question}`}
                    onClick={() => void remove(card.id)}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      </Dialog>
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
      <Button
        icon="review"
        variant="secondary"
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
      </Button>
      <Select
        controlSize="sm"
        surface="control"
        autoWidth
        aria-label="Number of flashcards"
        value={count}
        onChange={(e) => setCount(Number(e.target.value) as ReviewCount)}
      >
        {[10, 15, 20].map((n) => (
          <option key={n} value={n}>
            {n} cards
          </option>
        ))}
      </Select>
      <PersonalCardManager
        client={client}
        target={{ kind: 'document', id: documentId }}
        count={summary.personalCount}
      />
      {summary.personalCount > 0 && (
        <span className="pf-meta">
          {summary.due} due · {summary.new} new
        </span>
      )}
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </div>
  )
}
